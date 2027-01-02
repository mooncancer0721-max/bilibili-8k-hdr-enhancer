/**
 * B站8K HDR画质增强器 - 后台服务脚本
 * 作者：斧乃木余接
 */

const BILIBILI_PATTERN = /^https?:\/\/([a-z0-9-]+\.)?bilibili\.(com|tv)\//i;

function isBilibiliUrl(url) {
  return url && BILIBILI_PATTERN.test(url);
}

// 主动注入content script
// 同一个标签页的并发请求要合并：onUpdated 和 popup 的 getStatus 会同时触发，
// 各自 ping 超时后都去 executeScript，页面里就会跑两份内容脚本。
const injecting = new Map(); // tabId -> Promise<boolean>

async function ensureInjected(tabId) {
  const pending = injecting.get(tabId);
  if (pending) return pending;
  const job = (async () => {
    try {
      await chrome.tabs.sendMessage(tabId, { action: 'ping' });
      return true;
    } catch (e) { /* 没注入，继续往下走 */ }
    try {
      await chrome.scripting.executeScript({
        target: { tabId: tabId, allFrames: true },
        files: ['i18n.js', 'dl/srnet.js', 'dl/dl-pass.js', 'content.js']
      });
      // content.js 自己也有幂等守卫，重复注入会直接 return，
      // 所以这里多插一次样式最多是同样的规则多一份，不会出问题
      await chrome.scripting.insertCSS({
        target: { tabId: tabId, allFrames: true },
        files: ['content.css']
      });
      return true;
    } catch (err) {
      return false;
    }
  })();
  injecting.set(tabId, job);
  try {
    return await job;
  } finally {
    injecting.delete(tabId);
  }
}

// 向标签页发送消息（带错误处理）
function sendToTab(tabId, message, callback) {
  try {
    chrome.tabs.sendMessage(tabId, message, (response) => {
      if (chrome.runtime.lastError) {
        callback(null, chrome.runtime.lastError.message);
      } else {
        callback(response, null);
      }
    });
  } catch (e) {
    callback(null, e.message);
  }
}

// 安装时初始化
chrome.runtime.onInstalled.addListener((details) => {
  if (details.reason === 'install') {
    // 具体画质参数的默认值由 content.js 统一管理（带 PARAMS_VERSION 版本校验）。
    // 存储用 local：参数写入频繁，sync 有每分钟 120 次的写入配额。
    chrome.storage.local.set({ hdrEnabled: true });
  }
});

// 标签页更新时主动注入
chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.status === 'complete' && isBilibiliUrl(tab.url)) {
    setTimeout(() => { ensureInjected(tabId); }, 500);
  }
});

// 消息监听 —— 每个分支都必须调用sendResponse
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {

  // 内容脚本不能直接调 openOptionsPage（受限 API），由后台代开
  if (msg.action === 'openOptions') {
    // 直接开标签页最稳：后台发起的导航不受 web_accessible_resources 限制，
    // 也不依赖 openOptionsPage（部分环境里它对未打包扩展会失败）。
    const url = chrome.runtime.getURL('options.html');
    try {
      chrome.tabs.query({ url: url }, (tabs) => {
        if (chrome.runtime.lastError) { /* 忽略：没有 tabs 权限时 query 仍可用 */ }
        if (tabs && tabs.length) {
          chrome.tabs.update(tabs[0].id, { active: true }, () => {
            const err = chrome.runtime.lastError;
            sendResponse(err ? { ok: false, error: err.message } : { ok: true, reused: true });
          });
        } else {
          chrome.tabs.create({ url: url }, (tab) => {
            const err = chrome.runtime.lastError;
            sendResponse(tab ? { ok: true } : { ok: false, error: err ? err.message : 'create failed' });
          });
        }
      });
    } catch (e) {
      sendResponse({ ok: false, error: e.message });
    }
    return true;
  }

  if (msg.action === 'getStatus') {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      const tab = tabs[0];
      if (!tab || !isBilibiliUrl(tab.url)) {
        sendResponse({ error: '非B站页面', isVideoPage: false });
        return;
      }
      ensureInjected(tab.id).then(() => {
        sendToTab(tab.id, { action: 'getStatus' }, (response, err) => {
          if (err) {
            sendResponse({ error: err, isVideoPage: false });
          } else {
            sendResponse(response || { error: '无响应', isVideoPage: false });
          }
        });
      }).catch((e) => {
        sendResponse({ error: e.message, isVideoPage: false });
      });
    });
    return true;
  }

  if (msg.action === 'toggle' || msg.action === 'toggleEnhancer') {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      const tab = tabs[0];
      if (!tab || !isBilibiliUrl(tab.url)) {
        sendResponse({ error: '非B站页面', isVideoPage: false });
        return;
      }
      ensureInjected(tab.id).then(() => {
        sendToTab(tab.id, { action: 'toggle' }, (response, err) => {
          if (err) {
            sendResponse({ error: err });
          } else {
            sendResponse(response || { error: '无响应' });
          }
        });
      }).catch((e) => {
        sendResponse({ error: e.message });
      });
    });
    return true;
  }

  if (msg.action === 'dvStatus' || msg.action === 'dvSwitch') {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      const tab = tabs[0];
      if (!tab || !isBilibiliUrl(tab.url)) {
        sendResponse({ error: '非B站页面' });
        return;
      }
      ensureInjected(tab.id).then(() => {
        sendToTab(tab.id, { action: msg.action }, (response, err) => {
          if (err) {
            sendResponse({ error: err });
          } else {
            sendResponse(response || { error: '无响应' });
          }
        });
      }).catch((e) => {
        sendResponse({ error: e.message });
      });
    });
    return true;
  }

  if (msg.action === 'applyPreset') {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      const tab = tabs[0];
      if (!tab || !isBilibiliUrl(tab.url)) {
        sendResponse({ error: '非B站页面' });
        return;
      }
      ensureInjected(tab.id).then(() => {
        sendToTab(tab.id, { action: 'applyPreset', preset: msg.preset }, (response, err) => {
          if (err) {
            sendResponse({ error: err });
          } else {
            sendResponse(response || { success: true });
          }
        });
      }).catch((e) => {
        sendResponse({ error: e.message });
      });
    });
    return true;
  }

  // 未知消息，也必须响应
  sendResponse({ error: '未知操作' });
  return false;
});

// 徽章
chrome.action.setBadgeBackgroundColor({ color: '#fb7299' });
chrome.action.setBadgeText({ text: '8K' });
