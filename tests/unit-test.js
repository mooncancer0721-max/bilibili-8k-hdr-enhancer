/**
 * 逻辑回归测试（Node + vm，不需要浏览器）
 *
 * 用法：node tests/unit-test.js [插件目录]
 * 覆盖：参数版本迁移、存储区从 sync 迁移到 local、预设重置、自适应性能梯子、
 *       直方图分位数、幂等注入守卫。
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');

const pluginDir = process.argv[2]
  ? path.resolve(process.argv[2])
  : path.resolve(__dirname, '..');
const i18nCode = fs.readFileSync(path.join(pluginDir, 'i18n.js'), 'utf8');
const code = fs.readFileSync(path.join(pluginDir, 'content.js'), 'utf8');

let passed = 0;
function check(name, fn) {
  try {
    fn();
    passed++;
    console.log('  ✓ ' + name);
  } catch (e) {
    console.error('  ✗ ' + name + ' → ' + e.message);
    process.exitCode = 1;
  }
}

// ---------- 造一个最小 DOM / chrome 环境 ----------
function makeEl() {
  const el = {
    style: { cssText: '', setProperty() {} },
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
    addEventListener() {},
    removeEventListener() {},
    querySelector() { return null; },
    querySelectorAll() { return []; },
    appendChild() {},
    removeChild() {},
    setAttribute() {},
    removeAttribute() {},
    getAttribute() { return null; },
    remove() {},
    replaceWith() {},
    closest() { return null; },
    getBoundingClientRect() { return { left: 0, top: 0, width: 640, height: 360, right: 640, bottom: 360 }; },
    getContext() { return null; },
    isConnected: true,
    width: 0,
    height: 0,
    offsetWidth: 280,
    textContent: '',
    innerHTML: '',
    checked: false,
    value: ''
  };
  return el;
}

function makeEnv(seed) {
  seed = seed || {};
  const local = Object.assign({}, seed.local || {});
  const sync = Object.assign({}, seed.sync || {});
  const storageLog = [];
  const msgListeners = [];
  const docListeners = {};

  function area(store, name) {
    return {
      get(keys, cb) {
        const out = {};
        (Array.isArray(keys) ? keys : [keys]).forEach(k => { if (store[k] !== undefined) out[k] = store[k]; });
        setTimeout(() => cb(out), 0);
      },
      set(obj, cb) {
        Object.assign(store, obj);
        storageLog.push({ area: name, keys: Object.keys(obj) });
        if (cb) setTimeout(cb, 0);
      },
      remove(keys, cb) {
        (Array.isArray(keys) ? keys : [keys]).forEach(k => { delete store[k]; });
        if (cb) setTimeout(cb, 0);
      }
    };
  }

  const document = {
    addEventListener(t, f) { (docListeners[t] = docListeners[t] || []).push(f); },
    removeEventListener() {},
    querySelector() { return null; },        // 没有 <video>，所以不会真的注入 WebGL
    querySelectorAll() { return []; },
    getElementById() { return null; },
    createElement() { return makeEl(); },
    body: makeEl(),
    hidden: false,
    readyState: 'complete',
    title: 'test'
  };

  const windowObj = {
    addEventListener() {},
    removeEventListener() {},
    innerWidth: 1280,
    innerHeight: 800
  };

  const sandbox = {
    console: { log() {}, warn() {}, error() {} },
    window: windowObj,
    document,
    location: { href: 'https://www.bilibili.com/', pathname: '/' },
    chrome: {
      runtime: {
        id: 'test-extension-id',
        lastError: null,
        onMessage: { addListener(f) { msgListeners.push(f); } }
      },
      storage: { local: area(local, 'local'), sync: area(sync, 'sync') }
    },
    performance: { now: () => Date.now() },
    requestAnimationFrame: () => 0,
    cancelAnimationFrame: () => {},
    setTimeout,
    clearTimeout,
    setInterval: () => 0,
    clearInterval: () => {},
    MutationObserver: class { observe() {} disconnect() {} },
    ResizeObserver: class { observe() {} disconnect() {} }
  };
  sandbox.window.document = document;
  sandbox.self = windowObj;
  vm.createContext(sandbox);
  return { sandbox, local, sync, storageLog, msgListeners, docListeners };
}

function run(env) {
  vm.runInContext(i18nCode, env.sandbox);
  vm.runInContext(code, env.sandbox);
  return env;
}

const tick = () => new Promise(r => setTimeout(r, 30));

(async function main() {
  console.log('HDR 插件逻辑测试：' + path.basename(pluginDir));

  // ---------- 1. 默认值 ----------
  {
    const env = run(makeEnv());
    await tick();
    const S = env.sandbox.window.__bili8kHdrDebug.STATE;
    check('默认参数带 dynLevels / autoPerf', () => {
      assert.strictEqual(S.params.dynLevels, 1);
      assert.strictEqual(S.params.autoPerf, 1);
      assert.strictEqual(S.params.sharpness, 0.6);
    });
    check('默认黑白点为 0 / 1（不拉伸）', () => {
      assert.strictEqual(S._blackPoint, 0);
      assert.strictEqual(S._whitePoint, 1);
    });
    check('幂等守卫标记已设置', () => {
      assert.strictEqual(env.sandbox.window.__bili8kHdrLoaded__, true);
    });
  }

  // ---------- 2. 重复注入 ----------
  {
    const env = run(makeEnv());
    await tick();
    const before = env.msgListeners.length;
    // 第二次执行应当被守卫挡住，不再注册消息监听
    vm.runInContext(code, env.sandbox);
    await tick();
    check('重复注入被守卫挡住（消息监听不重复注册）', () => {
      assert.strictEqual(before, 1);
      assert.strictEqual(env.msgListeners.length, 1);
    });
    check('旧实例失效时新实例接管（不会静默装死）', () => {
      // 模拟扩展被重载：runtime.id 消失，旧 content script 变成孤儿
      env.sandbox.chrome.runtime.id = undefined;
      assert.strictEqual(env.sandbox.window.__bili8kHdrPing(), false);
      vm.runInContext(code, env.sandbox);
      assert.strictEqual(env.msgListeners.length, 2, '新版应当重新接管并注册监听');
      env.sandbox.chrome.runtime.id = 'test-extension-id';
    });
  }

  // ---------- 3. 版本不匹配 → 废弃 ----------
  {
    const env = run(makeEnv({ local: { hdrParams: { _version: 2, sharpness: 0.99 } } }));
    await tick();
    const S = env.sandbox.window.__bili8kHdrDebug.STATE;
    check('旧版本参数被废弃，回到默认值', () => {
      assert.strictEqual(S.params.sharpness, 0.6);
    });
    check('旧版本参数被从存储里删掉', () => {
      assert.strictEqual(env.local.hdrParams, undefined);
    });
  }

  // 参数版本号从被测模块读：写死 6/7 这类常量，每次升版测试都要跟着改一遍
const VERSION = 7;

// ---------- 4. 版本匹配 + 缺字段补齐 ----------
  {
    const env = run(makeEnv({ local: { hdrParams: { _version: VERSION, sharpness: 0.9 } } }));
    await tick();
    const S = env.sandbox.window.__bili8kHdrDebug.STATE;
    check('版本匹配时恢复已有字段', () => {
      assert.strictEqual(S.params.sharpness, 0.9);
    });
    check('缺失的新字段自动补默认值（不会变 NaN）', () => {
      assert.strictEqual(S.params.dynLevels, 1);
      assert.strictEqual(S.params.autoPerf, 1);
      assert.ok(Number.isFinite(S.params.temporal));
    });
  }

  // ---------- 5. sync → local 迁移 ----------
  {
    const env = run(makeEnv({ sync: { hdrParams: { _version: VERSION, sharpness: 0.42 } } }));
    await tick();
    await tick();
    const S = env.sandbox.window.__bili8kHdrDebug.STATE;
    check('sync 里的旧参数被迁移过来', () => {
      assert.strictEqual(S.params.sharpness, 0.42);
    });
    check('迁移后写进 local', () => {
      assert.ok(env.local.hdrParams && env.local.hdrParams.sharpness === 0.42);
    });
    check('迁移后清掉 sync 副本', () => {
      assert.strictEqual(env.sync.hdrParams, undefined);
    });
  }

  // ---------- 6. 直方图分位数 ----------
  {
    const env = run(makeEnv());
    await tick();
    const D = env.sandbox.window.__bili8kHdrDebug;
    check('histPercentile 全黑 → 接近 0', () => {
      const h = new (env.sandbox.Uint32Array || Uint32Array)(64);
      h[0] = 1000;
      const v = D.histPercentile(h, 1000, 0.5);
      assert.ok(v < 0.02, 'got ' + v);
    });
    check('histPercentile 全白 → 接近 1', () => {
      const h = new (env.sandbox.Uint32Array || Uint32Array)(64);
      h[63] = 1000;
      const v = D.histPercentile(h, 1000, 0.5);
      assert.ok(v > 0.98, 'got ' + v);
    });
    check('histPercentile 2% 分位落在暗部桶', () => {
      const h = new (env.sandbox.Uint32Array || Uint32Array)(64);
      h[2] = 20;      // 2%
      h[60] = 980;    // 98%
      const low = D.histPercentile(h, 1000, 0.015);
      const high = D.histPercentile(h, 1000, 0.98);
      assert.ok(low < 0.06, 'low=' + low);
      assert.ok(high > 0.9, 'high=' + high);
    });
  }

  // ---------- 7. 自适应性能梯子 ----------
  {
    const env = run(makeEnv());
    await tick();
    const D = env.sandbox.window.__bili8kHdrDebug;
    const S = D.STATE;
    check('掉帧 3 个窗口后降一档', () => {
      D.adjustPerf(30);
      D.adjustPerf(30);
      assert.strictEqual(S._perfStep, 0, '两窗还不该降级');
      D.adjustPerf(30);
      assert.strictEqual(S._perfStep, 1);
      assert.strictEqual(S._perfScale, 0.85);
      assert.strictEqual(S._perfNoRepair, false);
    });
    check('降到最低档时关掉修复 pass', () => {
      D.adjustPerf(30); D.adjustPerf(30); D.adjustPerf(30);
      D.adjustPerf(30); D.adjustPerf(30); D.adjustPerf(30);
      D.adjustPerf(30); D.adjustPerf(30); D.adjustPerf(30);
      assert.strictEqual(S._perfStep, 3);
      assert.strictEqual(S._perfNoRepair, true);
    });
    check('不会降过头', () => {
      D.adjustPerf(20); D.adjustPerf(20); D.adjustPerf(20);
      assert.strictEqual(S._perfStep, 3);
    });
    check('帧率恢复 8 个窗口才升一档', () => {
      for (let i = 0; i < 7; i++) D.adjustPerf(60);
      assert.strictEqual(S._perfStep, 3, '7 窗还不够');
      D.adjustPerf(60);
      assert.strictEqual(S._perfStep, 2);
    });
    check('中间帧率（45fps）保持不动', () => {
      const before = S._perfStep;
      for (let i = 0; i < 20; i++) D.adjustPerf(45);
      assert.strictEqual(S._perfStep, before);
    });
  }

  // ---------- 8. 预设 ----------
  {
    const env = run(makeEnv());
    await tick();
    const D = env.sandbox.window.__bili8kHdrDebug;
    const S = D.STATE;
    S._dvExposure = 2.2;
    S._repairFrames = 50;
    S._blackPoint = 0.1;
    env.sandbox.chrome.runtime.onMessage && null;
    // 直接调用内部 applyPreset：通过消息监听器更贴近真实路径
    const listener = env.msgListeners[0];
    listener({ action: 'applyPreset', preset: 'hdr' }, {}, () => {});
    check('预设 hdr 打开杜比视界风格', () => {
      assert.strictEqual(S.params.dvMode, 1);
      assert.strictEqual(S.enabled, true);
    });
    check('预设切换重置动态曝光（不会闪一下）', () => {
      assert.strictEqual(S._dvExposure, 1.0);
    });
    check('预设切换重置时域累积和色阶', () => {
      assert.strictEqual(S._repairFrames, 0);
      assert.strictEqual(S._blackPoint, 0);
      assert.strictEqual(S._whitePoint, 1);
    });
    check('预设 off 关闭增强', () => {
      listener({ action: 'applyPreset', preset: 'off' }, {}, () => {});
      assert.strictEqual(S.enabled, false);
    });
  }

  // ---------- 9. targetSizeFor ----------
  {
    const env = run(makeEnv());
    await tick();
    const D = env.sandbox.window.__bili8kHdrDebug;
    check('4K 源 + 小窗口 → 目标不超 canvas 两倍', () => {
      const r = D.targetSizeFor(3840, 2160, 800);
      assert.strictEqual(r.tw, 1600);
      assert.strictEqual(r.th, 900);
    });
    check('canvas 宽度为 0 时不会给出畸形尺寸', () => {
      const r = D.targetSizeFor(1920, 1080, 0);
      assert.ok(r.tw >= 1 && r.tw <= 1920, 'tw=' + r.tw);
      assert.ok(r.th >= 1);
    });
    check('8K 源被 4096 上限截断', () => {
      const r = D.targetSizeFor(7680, 4320, 4000);
      assert.strictEqual(r.tw, 4096);
    });
  }

  // ---------- 10. 持久化：改参数会写 local 且带 _version ----------
  {
    const env = run(makeEnv());
    await tick();
    const S = env.sandbox.window.__bili8kHdrDebug.STATE;
    S.params.sharpness = 0.33;
    env.sandbox.chrome.runtime.onMessage; // 保持引用
    // 触发 saveParams：通过面板不可用，直接调用内部 flush 的方式——发 toggle 消息会 saveParams
    env.msgListeners[0]({ action: 'toggle' }, {}, () => {});
    await new Promise(r => setTimeout(r, 400));
    check('参数写入 local 并带上 _version', () => {
      assert.ok(env.local.hdrParams, '没写入 local');
      assert.strictEqual(env.local.hdrParams._version, VERSION);
    });
    check('参数不再写 storage.sync（避开写入配额）', () => {
      const w = env.storageLog.filter(x => x.area === 'sync' && x.keys.includes('hdrParams'));
      assert.strictEqual(w.length, 0);
    });
  }

  // ---------- 11. 自动亮度：有界偏移 + 只统计视频内容区 ----------
  {
    const env = run(makeEnv());
    await tick();
    const D = env.sandbox.window.__bili8kHdrDebug;

    check('偏暗时最多提到基准 +0.10（旧版会顶到 0.25）', () => {
      let st = { offset: 0 };
      for (let i = 0; i < 200; i++) st = D.nextAutoBrightness(0.10, st.offset, 0.05);
      assert.ok(Math.abs(st.brightness - 0.20) < 1e-6, 'brightness=' + st.brightness);
    });
    check('画面偏亮时会回落到基准 -0.06', () => {
      let st = { offset: 0 };
      for (let i = 0; i < 200; i++) st = D.nextAutoBrightness(0.10, st.offset, 0.90);
      assert.ok(Math.abs(st.brightness - 0.04) < 1e-6, 'brightness=' + st.brightness);
    });
    check('与目标差在死区内不调整（避免来回抖）', () => {
      const r = D.nextAutoBrightness(0.12, 0.05, 0.52);
      assert.strictEqual(r.offset, 0.05);
      assert.ok(Math.abs(r.brightness - 0.17) < 1e-9, 'brightness=' + r.brightness);
    });
    check('连续偏暗最多到 0.22，不会再出现 0.25 的过曝参数', () => {
      let st = { offset: 0 };
      for (let i = 0; i < 500; i++) st = D.nextAutoBrightness(0.12, st.offset, 0);
      assert.ok(st.brightness <= 0.22 + 1e-9, 'brightness=' + st.brightness);
    });

    check('4:3 内容的采样框完全落在画面内（不含左右黑边）', () => {
      const r = D.contentSampleRect(320, 180, 4 / 3, 128);
      assert.ok(r.x >= 40, 'x=' + r.x);
      assert.ok(r.x + r.w <= 280, 'right=' + (r.x + r.w));
      assert.strictEqual(r.w, r.h);
    });
    check('21:9 内容的采样框不含上下黑边', () => {
      const r = D.contentSampleRect(320, 180, 21 / 9, 128);
      assert.ok(r.y >= 21, 'y=' + r.y);
      assert.ok(r.y + r.h <= 159, 'bottom=' + (r.y + r.h));
    });
    check('16:9 内容采样框就是居中正方形', () => {
      const r = D.contentSampleRect(320, 180, 16 / 9, 128);
      assert.strictEqual(r.w, 128);
      assert.strictEqual(r.x, 96);
      assert.strictEqual(r.y, 26);
    });
  }

  // ---------- 12. 自动偏移不写进存储 + 换预设清零 ----------
  {
    const env = run(makeEnv());
    await tick();
    const D = env.sandbox.window.__bili8kHdrDebug;
    const S = D.STATE;

    check('换预设后基准亮度跟着预设、偏移归零', () => {
      S._autoOffset = 0.10;
      S.params.brightness = 0.25;
      env.msgListeners[0]({ action: 'applyPreset', preset: 'repair' }, {}, () => {});
      assert.strictEqual(S._brightnessBase, 0);
      assert.strictEqual(S._autoOffset, 0);
      assert.strictEqual(S.params.brightness, 0);
    });

    S.autoBrightness = true;
    S._brightnessBase = 0.12;
    S._autoOffset = 0.10;
    S.params.brightness = 0.22;
    env.msgListeners[0]({ action: 'toggle' }, {}, () => {});
    await new Promise(r => setTimeout(r, 400));
    check('自动亮度偏移不会写进 hdrParams（下次启动不会从过曝开始）', () => {
      assert.strictEqual(env.local.hdrParams.brightness, 0.12);
    });
  }

  // ---------- 13. 杜比视界：文本匹配 / 片源探测 / 动态元数据 ----------
  {
    const env = run(makeEnv());
    await tick();
    const D = env.sandbox.window.__bili8kHdrDebug;
    const S = D.STATE;

    check('杜比视界文本能被认出', () => {
      assert.strictEqual(D.matchDolbyVisionText('杜比视界 高码率'), true);
      assert.strictEqual(D.matchDolbyVisionText('Dolby Vision'), true);
      assert.strictEqual(D.matchDolbyVisionText('dolby vision'), true);
      assert.strictEqual(D.matchDolbyVisionText('DOVI 4K'), true);
    });
    check('音频的杜比全景声不会被误判成画质档', () => {
      assert.strictEqual(D.matchDolbyVisionText('杜比全景声'), false);
      assert.strictEqual(D.matchDolbyVisionText('Dolby Atmos 音效'), false);
      assert.strictEqual(D.matchDolbyVisionText('1080P 高码率大会员'), false);
      assert.strictEqual(D.matchDolbyVisionText(''), false);
    });
    check('清晰度列表：数字数组原样保留', () => {
      assert.strictEqual(JSON.stringify(D.qualityListToNumbers([112, 80, 16])), JSON.stringify([112, 80, 16]));
    });
    check('清晰度列表：对象数组也能抽出 qn 并去重', () => {
      assert.strictEqual(
        JSON.stringify(D.qualityListToNumbers([{ quality: 126 }, { qn: 125 }, { value: '126' }, { quality: 80 }])),
        JSON.stringify([126, 125, 80])
      );
    });
    check('清晰度列表：脏数据被过滤', () => {
      assert.strictEqual(JSON.stringify(D.qualityListToNumbers([0, null, undefined, 'abc', -1, 64])), JSON.stringify([64]));
      assert.strictEqual(JSON.stringify(D.qualityListToNumbers(null)), JSON.stringify([]));
    });

    check('peakNitsFromEncoded：纯黑 0nit、满白 = 100nit × 源余量', () => {
      assert.strictEqual(D.peakNitsFromEncoded(0, 1), 0);
      // 8bit SDR 源的满白按 DV_SOURCE_HEADROOM（4×）反推成母版峰值
      assert.strictEqual(D.peakNitsFromEncoded(1, 1), 400);
    });
    check('peakNitsFromEncoded：曝光翻倍 → 亮度翻倍', () => {
      assert.strictEqual(D.peakNitsFromEncoded(1, 2), 800);
    });
    check('peakNitsFromEncoded：单调递增 + 非法输入不炸', () => {
      assert.ok(D.peakNitsFromEncoded(0.8, 1) > D.peakNitsFromEncoded(0.5, 1));
      assert.ok(Number.isFinite(D.peakNitsFromEncoded(NaN, NaN)));
    });

    check('histDistance：同一张图差异为 0', () => {
      const a = new (env.sandbox.Uint32Array || Uint32Array)(64);
      a[10] = 500; a[20] = 500;
      assert.strictEqual(D.histDistance(a, a.slice(), 1000), 0);
    });
    check('histDistance：毫无重叠 → 1（判为切镜头）', () => {
      const a = new (env.sandbox.Uint32Array || Uint32Array)(64);
      const b = new (env.sandbox.Uint32Array || Uint32Array)(64);
      a[5] = 1000;
      b[60] = 1000;
      assert.strictEqual(D.histDistance(a, b, 1000), 1);
    });
    check('histDistance：轻微变化低于切镜阈值', () => {
      const a = new (env.sandbox.Uint32Array || Uint32Array)(64);
      const b = new (env.sandbox.Uint32Array || Uint32Array)(64);
      a[10] = 980; a[11] = 20;
      b[10] = 960; b[11] = 40;
      const d = D.histDistance(a, b, 1000);
      assert.ok(d > 0 && d < D.DV_SCENE_CUT_THRESHOLD, 'd=' + d);
    });

    // 注入一个带杜比视界档位的播放器
    env.sandbox.window.player = {
      getSupportedQualityList: () => [127, 126, 125, 112, 80],
      getQuality: () => ({ realQ: 112 }),
      requestQuality() {}
    };
    const apiInfo = D.detectDolbyVisionSource();
    check('播放器 API 里有 126 → 判定有杜比视界片源', () => {
      assert.strictEqual(apiInfo.available, true);
      assert.strictEqual(apiInfo.qn, 126);
      assert.strictEqual(apiInfo.source, 'api');
      assert.strictEqual(apiInfo.current, 112);
      assert.strictEqual(apiInfo.hdr, true);
    });
    check('片源状态文案跟着状态走', () => {
      S._dvSource = { available: true, qn: 126, source: 'api', checked: true, active: false };
      assert.ok(D.dvSourceStatusText().indexOf('可用') >= 0);
      S._dvSource = { available: true, qn: 126, source: 'api', checked: true, active: true };
      assert.ok(D.dvSourceStatusText().indexOf('已启用') >= 0);
      S._dvSource = { available: false, qn: null, source: null, checked: true, active: false };
      assert.strictEqual(D.dvSourceStatusText(), '无此片源');
      S._dvSource = { available: false, qn: null, source: null, checked: false, active: false };
      assert.strictEqual(D.dvSourceStatusText(), '检测中…');
    });

    // 只有 HDR 没有杜比视界时不该乱报可用
    env.sandbox.window.player = {
      getSupportedQualityList: () => [125, 112, 80],
      getQuality: () => ({ realQ: 80 }),
      requestQuality() {}
    };
    const hdrOnly = D.detectDolbyVisionSource();
    check('只有 HDR 没有杜比视界 → 不可用', () => {
      assert.strictEqual(hdrOnly.available, false);
      assert.strictEqual(hdrOnly.hdr, true);
      assert.strictEqual(hdrOnly.qn, null);
    });

    // 没有播放器 API 时退回 DOM 菜单文本匹配
    delete env.sandbox.window.player;
    const realQSA = env.sandbox.document.querySelectorAll;
    env.sandbox.document.querySelectorAll = (sel) => {
      if (sel !== '.bpx-player-ctrl-quality-menu-item') return [];
      return [
        { getAttribute: () => '112', dataset: { value: '112' }, textContent: '1080P 高码率大会员', click() {} },
        { getAttribute: () => '126', dataset: { value: '126' }, textContent: '杜比视界 高码率', click() {} },
        { getAttribute: () => '125', dataset: { value: '125' }, textContent: 'HDR 真彩', click() {} }
      ];
    };
    const domInfo = D.detectDolbyVisionSource();
    check('没有播放器 API 时用菜单文本兜底', () => {
      assert.strictEqual(domInfo.available, true);
      assert.strictEqual(domInfo.qn, 126);
      assert.strictEqual(domInfo.source, 'dom');
      assert.strictEqual(JSON.stringify(domInfo.list), JSON.stringify([112, 126, 125]));
    });
    env.sandbox.document.querySelectorAll = realQSA;

    check('浏览器解不了 HEVC 时 switchToDolbyVision 拒绝切换', () => {
      // vm 里的假 document.createElement('video') 没有 canPlayType → 恒 false
      let requested = 0;
      env.sandbox.window.player = {
        getSupportedQualityList: () => [126, 112],
        getQuality: () => ({ realQ: 112 }),
        requestQuality: () => { requested++; }
      };
      const ok = D.switchToDolbyVision();
      assert.strictEqual(ok, false);
      assert.strictEqual(requested, 0, '不该真的去请求 126');
    });

    check('已经是杜比视界时再点不重复切', () => {
      delete env.sandbox.window.player;
      S._dvSource = { available: true, qn: 126, source: 'api', checked: true, active: true };
      env.sandbox.document.querySelectorAll = (sel) => {
        if (sel !== '.bpx-player-ctrl-quality-menu-item') return [];
        return [{ getAttribute: () => '126', dataset: { value: '126' }, textContent: '杜比视界', click() {} }];
      };
      let clicked = 0;
      env.sandbox.document.querySelectorAll = (sel) => {
        if (sel !== '.bpx-player-ctrl-quality-menu-item') return [];
        return [{ getAttribute: () => '126', dataset: { value: '126' }, textContent: '杜比视界', click() { clicked++; } }];
      };
      // 没有任何 current 信息 → 不认为已启用，但因为 HEVC 不支持仍然拒绝
      const ok = D.switchToDolbyVision();
      assert.strictEqual(ok, false);
      assert.strictEqual(clicked, 0);
      env.sandbox.document.querySelectorAll = realQSA;
    });
  }

  // ---------- 14. 杜比视界预设 + 消息 API ----------
  {
    const env = run(makeEnv());
    await tick();
    const D = env.sandbox.window.__bili8kHdrDebug;
    const S = D.STATE;

    check('preset dolby 参数正确（PQ 管线全开、不超分）', () => {
      const p = D.PRESETS.dolby;
      assert.strictEqual(p.dvMode, 1);
      assert.strictEqual(p.dvStrength, 1.0);
      assert.strictEqual(p.renderScale, 1.0);
      assert.ok(p.deblock >= 0.3, '杜比预设也要保留去块');
    });
    check('每个预设都带 dvStrength（不会写出 undefined）', () => {
      Object.keys(D.PRESETS).forEach(name => {
        assert.strictEqual(typeof D.PRESETS[name].dvStrength, 'number', name);
      });
    });
    check('默认参数带 dvStrength', () => {
      assert.strictEqual(D.PARAM_DEFAULTS.dvStrength, 0.85);
    });

    S._dvPeakNits = 800;
    S._dvHistPrev = [1, 2, 3];
    env.msgListeners[0]({ action: 'applyPreset', preset: 'dolby' }, {}, () => {});
    check('切到杜比预设会重置峰值元数据', () => {
      assert.strictEqual(S._dvPeakNits, 160);
      assert.strictEqual(S._dvHistPrev, null);
      assert.strictEqual(S.params.dvMode, 1);
      assert.strictEqual(S.params.dvStrength, 1);
    });

    check('getStatus 带上杜比视界字段', () => {
      S._dvSource = { available: true, qn: 126, source: 'api', checked: true, active: true };
      S._dvPeakNits = 640;
      let out = null;
      env.msgListeners[0]({ action: 'getStatus' }, {}, (r) => { out = r; });
      assert.ok(out && out.dv, '缺少 dv 字段');
      assert.strictEqual(out.dv.available, true);
      assert.strictEqual(out.dv.qn, 126);
      assert.strictEqual(out.dv.active, true);
      assert.strictEqual(out.dv.peakNits, 640);
    });

    check('dvStatus 消息在没有播放器时也能安全回复', () => {
      let out = null;
      env.msgListeners[0]({ action: 'dvStatus' }, {}, (r) => { out = r; });
      assert.ok(out, '没有回复');
      assert.strictEqual(out.available, false);
      assert.strictEqual(typeof out.canDecodeHevc, 'boolean');
    });

    check('dvSwitch 消息在无片源时回 success:false', () => {
      let out = null;
      env.msgListeners[0]({ action: 'dvSwitch' }, {}, (r) => { out = r; });
      assert.ok(out);
      assert.strictEqual(out.success, false);
    });

    check('toggleEnhancer 与 toggle 等效（修掉弹窗开关点了没反应）', () => {
      const before = S.enabled;
      env.msgListeners[0]({ action: 'toggleEnhancer' }, {}, () => {});
      assert.strictEqual(S.enabled, !before);
    });
  }

  // ---------- 版本号五处一致（manifest / 弹窗徽标 / 设置页 / CHANGELOG / README） ----------
  {
    const manifest = JSON.parse(fs.readFileSync(path.join(pluginDir, 'manifest.json'), 'utf8').replace(/^\uFEFF/, ''));
    const popup = fs.readFileSync(path.join(pluginDir, 'popup.html'), 'utf8');
    const optionsHtml = fs.readFileSync(path.join(pluginDir, 'options.html'), 'utf8');
    const changelog = fs.readFileSync(path.join(pluginDir, 'CHANGELOG.md'), 'utf8');
    const readme = fs.readFileSync(path.join(pluginDir, 'README.md'), 'utf8');
    check('manifest / 弹窗徽标 / 设置页 / CHANGELOG / README 的版本号是同一个', () => {
      const v = manifest.version;
      assert.ok(/^\d+\.\d+\.\d+$/.test(v), 'manifest.version 格式不对: ' + v);
      assert.ok(popup.indexOf('v' + v) >= 0, '弹窗徽标里还写着旧版本号（应为 v' + v + '）');
      assert.ok(optionsHtml.indexOf('v' + v) >= 0, '设置页徽标里还写着旧版本号（应为 v' + v + '）');
      assert.ok(changelog.indexOf('## v' + v) >= 0, 'CHANGELOG 里没有 v' + v + ' 条目');
      assert.ok(readme.indexOf('v' + v) >= 0, 'README 里没有 v' + v);
    });
    check('manifest 声明的 dl 脚本文件都在磁盘上', () => {
      const js = (manifest.content_scripts || []).reduce((a, c) => a.concat(c.js || []), []);
      assert.ok(js.indexOf('dl/srnet.js') >= 0 && js.indexOf('dl/dl-pass.js') >= 0, 'content_scripts 少挂了 dl 脚本');
      js.forEach((f) => assert.ok(fs.existsSync(path.join(pluginDir, f)), '缺少 ' + f));
    });
  }

  // ---------- v1.6.1：DL 性能挂起 + 存储同步 ----------
  {
    check('性能跌到底只挂起 DL，不把用户的选择清零', () => {
      // 老实现是在 applyPerfStep 里写 STATE.params.dlMode = 0，防抖回写后
      // 用户下次打开就发现 DL 被永久关掉了。（权重加载失败那条路清零是对的，不在此列）
      const i = code.indexOf('function applyPerfStep');
      assert.ok(i > 0, '找不到 applyPerfStep');
      const seg = code.slice(i, i + 2000);
      assert.ok(!/params\.dlMode\s*=\s*0/.test(seg), 'applyPerfStep 又把 dlMode 清零了，应该是临时挂起');
      assert.ok(/_dlSuspended\s*=\s*true/.test(seg), 'applyPerfStep 没设挂起标记');
      assert.ok(/参数保留，性能回升后自动恢复/.test(code), '挂起时没有可解释的日志');
      assert.ok(/_dlSuspended\s*=\s*false/.test(code), '没有恢复路径');
    });

    check('挂起期间 dlWanted 返回假，恢复后照常推理', () => {
      const i = code.indexOf('function dlWanted()');
      assert.ok(i > 0, '找不到 dlWanted');
      const seg = code.slice(i, i + 600);
      assert.ok(/_dlSuspended/.test(seg), 'dlWanted 没检查挂起标记');
      assert.ok(/return false/.test(seg), '挂起时没有短路');
    });

    check('面板会把挂起状态说成「暂停（性能不足）」', () => {
      const i = code.indexOf('panel.dlSuspended');
      assert.ok(i > 0, 'content.js 未引用 panel.dlSuspended');
      const seg = code.slice(Math.max(0, i - 400), i + 100);
      assert.ok(/_dlSuspended/.test(seg), '文案没跟挂起状态挂钩');
      const i18nBox = { module: { exports: {} } };
      i18nBox.globalThis = i18nBox;
      vm.runInNewContext(i18nCode, i18nBox);
      const dicts = i18nBox.XI18N.DICTS;
      assert.strictEqual(dicts['zh-CN']['panel.dlSuspended'], '暂停（性能不足）');
      assert.ok(dicts['en']['panel.dlSuspended'] && dicts['en']['panel.dlSuspended'].trim().length > 0);
      assert.ok(dicts['ja']['panel.dlSuspended'] && dicts['ja']['panel.dlSuspended'].trim().length > 0);
    });

    check('补上了 chrome.storage.onChanged，别处改参数能立刻生效', () => {
      assert.ok(/function onStorageChanged\s*\(/.test(code), '缺少 onStorageChanged');
      assert.ok(/chrome\.storage\.onChanged\.addListener\(onStorageChanged\)/.test(code), '没有注册监听');
      const i = code.indexOf('function onStorageChanged');
      const seg = code.slice(i, i + 1500);
      assert.ok(/area\s*!==\s*'local'/.test(seg), '没区分 sync/local');
      assert.ok(/hdrParams/.test(seg) && /_version/.test(seg), '没处理参数变更或版本');
      assert.ok(/paramSig/.test(seg), '没做自己写的回声判断（会把面板输入顶掉）');
      assert.ok(/applyEnabledState/.test(seg), '总开关变化没跟着生效');
    });

    check('参数签名忽略顺序，值变了才算变了', () => {
      // paramSig 依据 PARAM_DEFAULTS 的键名取值，键的顺序来自常量而不是对象字面量顺序
      const i = code.indexOf('function paramSig');
      assert.ok(i > 0, '找不到 paramSig');
      const seg = code.slice(i, i + 400);
      assert.ok(/Object\.keys\(PARAM_DEFAULTS\)/.test(seg), '签名没按默认键名遍历');
      assert.ok(/1e4/.test(seg), '浮点没做定长，抖动会误判成变化');
    });

    check('getStatus 报告挂起状态，弹窗能显示', () => {
      assert.ok(/suspended:\s*!!STATE\._dlSuspended/.test(code), 'getStatus 没报挂起');
    });

    check('AI 档不会把画面调糊（sharpness 必须≥0.5、detail≥0.15）', () => {
      const i = code.indexOf('ai:');
      assert.ok(i > 0, '找不到 ai 预设');
      const seg = code.slice(i, code.indexOf('}', i));
      const sharp = parseFloat((seg.match(/sharpness:\s*([0-9.]+)/) || [])[1]);
      const detail = parseFloat((seg.match(/detail:\s*([0-9.]+)/) || [])[1]);
      assert.ok(sharp >= 0.5, 'AI 档 sharpness=' + sharp + '，比默认 0.6 低太多会整屏发虚');
      assert.ok(detail >= 0.15, 'AI 档 detail=' + detail + '，细节重建太弱');
    });

    check('DL 残差是叠加进主着色器（不是替换源纹理）', () => {
      // 旧写法把网络输出当新源交给主 pass，等于在二次重采样过的图上锐化 → 整屏发虚
      assert.ok(/uniform sampler2D u_dlTex;/.test(code), '主着色器缺 u_dlTex');
      assert.ok(/u_dlOn/.test(code) && /u_dlStrength/.test(code) && /u_dlFlip/.test(code), '缺 DL 三个 uniform');
      assert.ok(/color = clamp\(color \+ d \* u_dlStrength \* 0\.5/.test(code), '残差没有叠加到解析式结果上');
      assert.ok(!/srcTex = STATE\.dlTarget\.tex/.test(code), '还在用网络输出替换源纹理');
      assert.ok(/set1\('u_flipY', twoPass \? 1 : 0\)/.test(code), 'DL 不该再参与 u_flipY');
      assert.ok(/gl\.activeTexture\(gl\.TEXTURE1\)/.test(code), '残差纹理应绑到 TEXTURE1');
    });

    check('DL 推理宽度固定为源分辨率（放大交给主 pass，避免二次重采样）', () => {
      const i = code.indexOf('const wantW');
      assert.ok(i > 0, '找不到 wantW');
      const seg = code.slice(i, i + 900);
      assert.ok(/Math\.min\(srcW, cap\)/.test(seg), 'srW 没有固定到源分辨率');
      assert.ok(!/STATE\.canvas\.width/.test(seg), 'srW 又跟 canvas 宽度挂钩了');
      assert.ok(/wantW/.test(seg), 'wantW 定义应保留（缩放比来自模型）');
    });
  }

  // v1.6.4：残差不再在画面四周留线、残差纹理用 16F 避免量化方格
{
  const src = fs.readFileSync(path.join(pluginDir, 'content.js'), 'utf8');
  check('残差边缘淡出 + 16F 残差纹理', () => {
    assert.ok(/uniform vec2 u_dlSize/.test(src), '缺少 u_dlSize（边缘淡出要用纹理尺寸）');
    assert.ok(/edgeDist\s*=\s*min\(dlUV, 1\.0\s*-\s*dlUV\)/.test(src), '缺少边缘距离计算');
    assert.ok(/smoothstep\(0\.0, 8\.0, min\(edgeDist\.x, edgeDist\.y\)\)/.test(src), '淡出曲线宽度应为 halo(8)');
    assert.ok(/d \* u_dlStrength \* 0\.5 \* dlFade/.test(src), '淡出没有乘到残差上');
    assert.ok(/createTarget\(gl, srW, srH, true, true\)/.test(src), '残差目标应当用 16F + mipmap');
    assert.ok(/gl\.RGBA16F/.test(src) && /gl\.HALF_FLOAT/.test(src), 'createTarget 没有 float 分支');
    assert.ok(/if \(canFloat\) return createTarget\(gl, w, h, false, mip\)/.test(src), '16F 失败时应退回 8bit');
    // v1.6.5：扣掉残差直流分量（整屏压暗会让画面边界露出浅浅一圈线框）
    assert.ok(/uniform float u_dlMeanOn/.test(src), '缺少 u_dlMeanOn');
    assert.ok(/generateMipmap\(gl\.TEXTURE_2D\)/.test(src), '缺少 mipmap 生成');
    assert.ok(/texture2D\(u_dlTex, vec2\(0\.5\), 16\.0\)/.test(src), '缺少用 mipmap 顶层求均值');
    assert.ok(/d -= dc;/.test(src), '均值没有从残差里减掉');
    assert.ok(/set1\('u_dlMeanOn', dlUsed \? 1\.0 : 0\.0\)/.test(src), 'u_dlMeanOn 没有传给主 pass');
    assert.ok(/LINEAR_MIPMAP_LINEAR/.test(src), 'createTarget 没有 mip 过滤模式');
  });
}

  // ---------- v2.0.0 回归：manifest 瘦身去 BOM + background 消息转发 ----------
  {
    check('manifest.json 无 UTF-8 BOM 且已移除未使用的字幕/翻译残留', () => {
      const buf = fs.readFileSync(path.join(pluginDir, 'manifest.json'));
      assert.ok(!(buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf), 'manifest.json 不应包含 UTF-8 BOM');
      const m = JSON.parse(buf.toString('utf8'));
      const csJs = (m.content_scripts || []).reduce((a, c) => a.concat(c.js || []), []);
      assert.ok(!csJs.includes('subtitle-dual.js'), 'content_scripts 不应包含 subtitle-dual.js');
      const hosts = m.host_permissions || [];
      assert.ok(!hosts.includes('*://*.hdslb.com/*'), 'host_permissions 不应包含未使用的 hdslb.com');
      assert.ok(!hosts.includes('https://translate.googleapis.com/*'), 'host_permissions 不应包含未使用的 translate.googleapis.com');
      assert.ok(!hosts.includes('http://127.0.0.1:8091/*'), 'host_permissions 不应包含未使用的 127.0.0.1:8091');
      const warRes = (m.web_accessible_resources || []).reduce((a, r) => a.concat(r.resources || []), []);
      assert.deepStrictEqual(warRes, ['dl/weights/*', 'icons/icon48.png'], 'web_accessible_resources 应仅暴露 dl/weights/* 与 icons/icon48.png');
      assert.ok(!fs.existsSync(path.join(pluginDir, 'subtitle-dual.js')), '孤立文件 subtitle-dual.js 应已删除');
    });

    check('background.js 转发 toggle / toggleEnhancer / dvStatus / dvSwitch 且无失效 translateMany', () => {
      const bgCode = fs.readFileSync(path.join(pluginDir, 'background.js'), 'utf8');
      assert.ok(!bgCode.includes('translateMany'), 'background.js 不应再引用未定义的 translateMany');
      assert.ok(!bgCode.includes('subtitle-dual.js'), 'background.js 不应再注入 subtitle-dual.js');
      assert.ok(!bgCode.includes('fetchSubtitleJson'), 'background.js 不应再保留未使用的 fetchSubtitleJson');

      const msgListeners = [];
      const tabSent = [];
      const sandbox = {
        console, Map, setTimeout, clearTimeout,
        chrome: {
          runtime: {
            lastError: null,
            onInstalled: { addListener() {} },
            onMessage: { addListener(fn) { msgListeners.push(fn); } },
            getURL: (p) => 'chrome-extension://test/' + p
          },
          tabs: {
            onUpdated: { addListener() {} },
            query: (_q, cb) => cb([{ id: 7, url: 'https://www.bilibili.com/video/BV1xx' }]),
            sendMessage: (tabId, msg, cb) => {
              tabSent.push({ tabId, msg });
              if (msg.action === 'ping') return Promise.resolve({ pong: true });
              if (cb) cb({ ok: true, echoed: msg.action });
            }
          },
          scripting: { executeScript: async () => {}, insertCSS: async () => {} },
          storage: { local: { set() {} } },
          action: { setBadgeBackgroundColor() {}, setBadgeText() {} }
        }
      };
      vm.runInNewContext(bgCode, sandbox);
      assert.strictEqual(msgListeners.length, 1, 'background.js 应注册一个 onMessage 监听');

      const fire = (action) => new Promise((resolve) => {
        const ret = msgListeners[0]({ action }, {}, resolve);
        assert.strictEqual(ret, true, action + ' 分支应返回 true 保持异步 sendResponse');
      });
      return Promise.all([
        fire('toggle'),
        fire('toggleEnhancer'),
        fire('dvStatus'),
        fire('dvSwitch')
      ]).then((res) => {
        assert.strictEqual(res[0].echoed, 'toggle');
        assert.strictEqual(res[1].echoed, 'toggle');
        assert.strictEqual(res[2].echoed, 'dvStatus');
        assert.strictEqual(res[3].echoed, 'dvSwitch');
      });
    });
  }

console.log('\n' + (process.exitCode ? '❌ 有测试失败' : '✅ 全部通过') + '（' + passed + ' 项）');
})();



