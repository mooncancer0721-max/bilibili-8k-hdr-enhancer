/**
 * B站8K HDR画质增强器 - Popup逻辑
 * 作者：斧乃木余接
 */

document.addEventListener('DOMContentLoaded', async () => {
  const I18N = globalThis.XI18N;
  const _t = (key, params) => (I18N && typeof I18N.t === 'function' ? I18N.t(key, params) : key);

  // 版本号始终以 manifest 为唯一来源，避免页面徽标停留在旧版本
  try {
    const verEl = document.querySelector('.ver');
    if (verEl && chrome.runtime && chrome.runtime.getManifest) verEl.textContent = 'v' + chrome.runtime.getManifest().version;
  } catch (e) {}

  if (I18N && typeof I18N.init === 'function') {
    await I18N.init();
    I18N.applyDom(document);
    I18N.bindLangSelect(document.getElementById('ui-lang'));
  }

  const mainToggle = document.getElementById('main-toggle');
  const renderRes = document.getElementById('render-res');
  const sourceRes = document.getElementById('source-res');
  const dvStatus = document.getElementById('dv-status');
  const dlStatus = document.getElementById('dl-status');
  const dvSwitch = document.getElementById('dv-switch');
  const hint = document.getElementById('hintline');
  let activePreset = 'dolby';

  // 安全发送消息（自动检查lastError）
  function sendMessage(msg, callback) {
    chrome.runtime.sendMessage(msg, (response) => {
      if (chrome.runtime.lastError) {
        // 静默处理，不抛出Unchecked错误
        if (callback) callback(null);
        return;
      }
      if (callback) callback(response);
    });
  }

  // 渲染分辨率：长句（如「请打开B站视频页」）降级显示，别把状态条撑爆
  function setRes(text) {
    if (!renderRes) return;
    renderRes.textContent = text;
    renderRes.classList.toggle('msg', String(text).length > 6 && !/^\d+×\d+$/.test(String(text)));
  }

  // 预设说明：安全 DOM API 渲染，避免 innerHTML
  function renderHint(preset) {
    if (!hint) return;
    const titleKey = preset === 'extreme' ? 'preset.extreme8k' : ('preset.' + preset);
    const descKey = 'preset.desc.' + preset;
    while (hint.firstChild) hint.removeChild(hint.firstChild);
    const b = document.createElement('b');
    b.textContent = _t(titleKey);
    hint.appendChild(b);
    hint.appendChild(document.createTextNode(' · ' + _t(descKey)));
  }

  // 获取当前状态
  function refreshStatus() {
    sendMessage({ action: 'getStatus' }, (response) => {
      if (!response || response.error) {
        setRes(_t('popup.openBiliPage'));
        sourceRes.textContent = '--';
        syncLive();
        return;
      }
      mainToggle.checked = response.enabled;
      syncLive();
      renderDlStatus(response.dl);
      if (response.isVideoPage === false) {
        setRes(_t('popup.openBiliPage'));
        sourceRes.textContent = '--';
      } else if (response.hasVideo === false) {
        setRes(_t('popup.waitingVideoLoading'));
        sourceRes.textContent = response.params ? _t('popup.scaleUpscale', { scale: response.params.renderScale }) : '--';
      } else {
        const resStr = response.resolution && /\d+×\d+/.test(response.resolution)
          ? response.resolution
          : _t('common.waitingVideo');
        setRes(resStr);
        sourceRes.textContent = response.params ? _t('popup.scaleUpscale', { scale: response.params.renderScale }) : '--';
      }
    });
  }

  // AI 超分降噪状态：先说"能不能用"，再说"现在怎么跑"
  function renderDlStatus(dl) {
    if (!dlStatus) return;
    if (!dl) {
      dlStatus.textContent = '--';
      dlStatus.style.color = '#747775';
      return;
    }
    if (!dl.supported) {
      dlStatus.textContent = _t('popup.dlUnsupported');
      dlStatus.style.color = '#747775';
      return;
    }
    if (!dl.ready) {
      dlStatus.textContent = _t('popup.dlNotReady');
      dlStatus.style.color = '#b06000';
      return;
    }
    if (!dl.mode) {
      dlStatus.textContent = _t('popup.dlIdle');
      dlStatus.style.color = '#747775';
      return;
    }
    if (dl.suspended) {
      dlStatus.textContent = _t('popup.dlSuspended');
      dlStatus.style.color = '#b06000';
      return;
    }
    const modeText = dl.mode === 2 ? _t('popup.dlSkipFrame') : _t('popup.dlEveryFrame');
    const res = dl.resolution ? ' · ' + dl.resolution : '';
    dlStatus.textContent = modeText + res;
    dlStatus.style.color = '#0b57d0';
  }

  // 状态条：总开关关闭时整条变灰，文案变「已关闭」
  const liveEl = document.getElementById('live');
  const liveText = document.getElementById('live-text');
  function syncLive() {
    if (!liveEl) return;
    const on = mainToggle.checked;
    liveEl.classList.toggle('off', !on);
    if (liveText) liveText.textContent = on ? _t('popup.liveOn') : _t('popup.liveOff');
  }

  // 总开关
  const openOptions = document.getElementById('open-options');
  if (openOptions) {
    openOptions.addEventListener('click', () => {
      try { chrome.runtime.openOptionsPage(); } catch (e) { chrome.tabs.create({ url: chrome.runtime.getURL('options.html') }); }
      window.close();
    });
  }

  mainToggle.addEventListener('change', () => {
    syncLive();
    // 内容脚本监听的是 action:'toggle'（会翻转当前状态并回传新状态）
    sendMessage({ action: 'toggle' }, (response) => {
      if (response && response.enabled !== undefined) {
        mainToggle.checked = response.enabled;
      } else {
        // 没有页面在跑（比如当前不在B站视频页）时请求失败，把开关拨回去
        mainToggle.checked = !mainToggle.checked;
      }
      syncLive();
    });
  });

  // 杜比视界片源状态
  function refreshDvStatus() {
    if (!dvStatus) return;
    sendMessage({ action: 'dvStatus' }, (res) => {
      if (!res) {
        dvStatus.textContent = '--';
        if (dvSwitch) {
          dvSwitch.disabled = true;
          dvSwitch.textContent = _t('common.switch');
        }
        return;
      }
      if (res.active) {
        dvStatus.textContent = _t('popup.dvActive');
        dvStatus.style.color = '#146c2e';
      } else if (res.available) {
        dvStatus.textContent = _t('popup.dvAvailable');
        dvStatus.style.color = '#b06000';
      } else {
        dvStatus.textContent = _t('popup.dvNone');
        dvStatus.style.color = '#747775';
      }
      if (dvSwitch) {
        // 浏览器解不了 HEVC 时切过去只会黑屏，按钮直接禁掉
        const usable = !!res.available && !res.active && res.canDecodeHevc !== false;
        dvSwitch.disabled = !usable;
        dvSwitch.textContent = res.active ? _t('popup.dvActive') : _t('common.switch');
      }
    });
  }

  // 一键切杜比视界
  if (dvSwitch) {
    dvSwitch.addEventListener('click', () => {
      dvSwitch.disabled = true;
      dvSwitch.textContent = _t('popup.dvSwitching');
      sendMessage({ action: 'dvSwitch' }, () => {
        // 切换要 2.6 秒后才知道成没成功，等一会儿再刷新
        setTimeout(refreshDvStatus, 3000);
        setTimeout(refreshStatus, 3000);
      });
    });
  }

  // 预设按钮
  document.querySelectorAll('.preset-card').forEach(btn => {
    btn.addEventListener('click', () => {
      const preset = btn.dataset.preset;
      activePreset = preset;
      sendMessage({ action: 'applyPreset', preset: preset }, () => {
        setTimeout(refreshStatus, 300);
      });
      // 选中态 + 下方说明
      document.querySelectorAll('.preset-card').forEach(b => b.classList.toggle('active', b === btn));
      renderHint(preset);
    });
  });

  if (I18N && typeof I18N.onChange === 'function') {
    I18N.onChange(() => {
      I18N.applyDom(document);
      renderHint(activePreset);
      syncLive();
      refreshStatus();
      refreshDvStatus();
    });
  }

  // Google Material ink ripple (respects prefers-reduced-motion)
  const reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (!reduceMotion) {
    document.addEventListener('pointerdown', (e) => {
      const host = e.target && e.target.closest ? e.target.closest('.preset-card, .mini, .main-btn') : null;
      if (!host || host.disabled) return;
      host.classList.add('md-ripple-host');
      const rect = host.getBoundingClientRect();
      const size = Math.max(rect.width, rect.height);
      const r = document.createElement('span');
      r.className = 'md-ripple';
      r.style.width = r.style.height = size + 'px';
      r.style.left = (e.clientX - rect.left - size / 2) + 'px';
      r.style.top = (e.clientY - rect.top - size / 2) + 'px';
      host.appendChild(r);
      r.addEventListener('animationend', () => r.remove(), { once: true });
      setTimeout(() => { if (r.parentNode) r.remove(); }, 700);
    });
  }

  // 初始刷新
  renderHint(activePreset);
  refreshStatus();
  refreshDvStatus();
  syncLive();

  // 定期刷新状态
  setInterval(refreshStatus, 3000);
});
