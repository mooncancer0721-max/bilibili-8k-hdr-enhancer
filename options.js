/* B站8K HDR 画质增强器 · 完整设置页
 * 与 content.js 共用同一份存储：chrome.storage.local.hdrParams（_version 必须一致）
 * 参数键与 PARAM_DEFAULTS 保持同步；内容脚本监听 storage.onChanged，改完即生效。 */
(function () {
  'use strict';

  const PARAMS_VERSION = 7;
  const DEFAULTS = {
    sharpness: 0.6, contrast: 0.04, saturation: 0.05, brightness: 0.02,
    hdrStrength: 0, denoise: 0.2, repair: 0.35, detail: 0.12, dither: 1,
    deblock: 0.45, temporal: 0.22, dvMode: 0, renderScale: 1.0, vibrance: 0.08,
    toneCurve: 0.03, dynLevels: 1, autoPerf: 1, dvStrength: 0.85,
    dlMode: 0, dlStrength: 0.6, dlCap: 1440
  };

  const PRESETS = {
    off:      { sharpness: 0, contrast: 0, saturation: 0, vibrance: 0, brightness: 0, hdrStrength: 0, toneCurve: 0, denoise: 0, repair: 0, detail: 0, dither: 0, deblock: 0, temporal: 0, dvMode: 0, dvStrength: 0, renderScale: 1 },
    repair:   { sharpness: 0.30, contrast: 0, saturation: 0, vibrance: 0, brightness: 0, hdrStrength: 0, toneCurve: 0, denoise: 0.30, repair: 0.70, detail: 0.12, dither: 1, deblock: 0.75, temporal: 0.26, dvMode: 0, dvStrength: 0, renderScale: 1.0 },
    balanced: { sharpness: 0.60, contrast: 0.04, saturation: 0.05, vibrance: 0.08, brightness: 0.02, hdrStrength: 0, toneCurve: 0.03, denoise: 0.20, repair: 0.35, detail: 0.12, dither: 1, deblock: 0.45, temporal: 0.22, dvMode: 0, dvStrength: 0, renderScale: 1.0 },
    cinema:   { sharpness: 0.40, contrast: 0.10, saturation: 0.12, vibrance: 0.18, brightness: 0.03, hdrStrength: 0.15, toneCurve: 0.06, denoise: 0.15, repair: 0.30, detail: 0.10, dither: 1, deblock: 0.35, temporal: 0.24, dvMode: 0, dvStrength: 0, renderScale: 1.0 },
    hdr:      { sharpness: 0.55, contrast: 0.10, saturation: 0.14, vibrance: 0.20, brightness: 0.02, hdrStrength: 0.55, toneCurve: 0.06, denoise: 0.15, repair: 0.30, detail: 0.12, dither: 1, deblock: 0.40, temporal: 0.24, dvMode: 1, dvStrength: 0.75, renderScale: 1.0 },
    dolby:    { sharpness: 0.45, contrast: 0.02, saturation: 0.10, vibrance: 0.24, brightness: 0.0, hdrStrength: 0.20, toneCurve: 0.02, denoise: 0.12, repair: 0.26, detail: 0.10, dither: 1, deblock: 0.32, temporal: 0.22, dvMode: 1, dvStrength: 1.0, renderScale: 1.0 },
    extreme:  { sharpness: 0.85, contrast: 0.14, saturation: 0.18, vibrance: 0.22, brightness: 0.03, hdrStrength: 0.35, toneCurve: 0.05, denoise: 0.28, repair: 0.55, detail: 0.22, dither: 1, deblock: 0.60, temporal: 0.28, dvMode: 0, dvStrength: 0, renderScale: 1.0 },
    ai:       { sharpness: 0.55, contrast: 0.06, saturation: 0.10, vibrance: 0.16, brightness: 0.02, hdrStrength: 0.15, toneCurve: 0.04, denoise: 0.12, repair: 0.25, detail: 0.18, dither: 1, deblock: 0.30, temporal: 0.12, dvMode: 0, dvStrength: 0, renderScale: 1.0, dlMode: 2, dlStrength: 0.6, dlCap: 1440 }
  };

  const I18N = globalThis.XI18N;
  const _t = (key, params) => (I18N && typeof I18N.t === 'function' ? I18N.t(key, params) : key);

  const $ = (s) => document.querySelector(s);
  const STATE = { params: Object.assign({}, DEFAULTS), timer: 0, statusKind: 'default', statusTime: '' };

  const SLIDERS = [
    ['sharpness', 2], ['contrast', 2], ['saturation', 2], ['vibrance', 2],
    ['brightness', 2], ['toneCurve', 2], ['detail', 2],
    ['denoise', 2], ['repair', 2], ['deblock', 2], ['temporal', 2],
    ['hdrStrength', 2], ['dvStrength', 2], ['dlStrength', 2], ['dlCap', 0]
  ];
  const SWITCHES = ['dither', 'dynLevels', 'autoPerf'];
  const SELECTS = ['dvMode', 'dlMode', 'renderScale'];

  function fmt(key, v) {
    if (key === 'dlCap') return String(Math.round(v));
    return Number(v).toFixed(2);
  }

  function renderStatus() {
    const el = $('#status');
    if (!el) return;
    if (STATE.statusKind === 'saved') {
      el.textContent = _t('options.statusSaved', { time: STATE.statusTime });
      el.classList.add('ok');
    } else if (STATE.statusKind === 'reset') {
      el.textContent = _t('options.statusReset');
      el.classList.add('ok');
    } else {
      el.textContent = _t('options.statusDefault');
      el.classList.remove('ok');
    }
  }

  function paint() {
    for (const [key, digits] of SLIDERS) {
      const input = document.getElementById('p-' + key);
      const label = document.getElementById('val-' + key);
      if (!input || !label) continue;
      input.value = STATE.params[key];
      label.textContent = digits === 0 ? fmt(key, STATE.params[key]) : fmt(key, STATE.params[key]);
    }
    for (const key of SWITCHES) {
      const input = document.getElementById('p-' + key);
      const label = document.getElementById('val-' + key);
      if (!input) continue;
      input.checked = !!Number(STATE.params[key]);
      if (label) label.textContent = input.checked ? _t('common.on') : _t('common.off');
    }
    for (const key of SELECTS) {
      const el = document.getElementById('p-' + key);
      if (el) el.value = String(STATE.params[key]);
    }
    const ver = chrome.runtime.getManifest ? chrome.runtime.getManifest().version : '';
    const verEl = $('#ext-version');
    if (ver && verEl) verEl.textContent = 'v' + ver;
    renderStatus();
  }

  function flush(nextStatus) {
    const payload = Object.assign({}, STATE.params);
    payload._version = PARAMS_VERSION;
    const targetStatus = typeof nextStatus === 'string' ? nextStatus : 'saved';
    try {
      chrome.storage.local.set({ hdrParams: payload }, () => {
        STATE.statusKind = targetStatus;
        if (targetStatus === 'saved') STATE.statusTime = new Date().toLocaleTimeString();
        renderStatus();
      });
    } catch (e) { /* ignore */ }
  }

  function scheduleSave() {
    clearTimeout(STATE.timer);
    STATE.timer = setTimeout(flush, 200);
  }

  function load() {
    try {
      chrome.storage.local.get(['hdrParams'], (data) => {
        const saved = (data && data.hdrParams) || {};
        STATE.params = Object.assign({}, DEFAULTS, saved._version === PARAMS_VERSION ? saved : {});
        paint();
      });
    } catch (e) { paint(); }
  }

  function bind() {
    for (const [key] of SLIDERS) {
      const input = document.getElementById('p-' + key);
      if (!input) continue;
      input.addEventListener('input', () => {
        STATE.params[key] = Number(input.value);
        const label = document.getElementById('val-' + key);
        if (label) label.textContent = fmt(key, STATE.params[key]);
        scheduleSave();
      });
    }
    for (const key of SWITCHES) {
      const input = document.getElementById('p-' + key);
      if (!input) continue;
      input.addEventListener('change', () => {
        STATE.params[key] = input.checked ? 1 : 0;
        const label = document.getElementById('val-' + key);
        if (label) label.textContent = input.checked ? _t('common.on') : _t('common.off');
        scheduleSave();
      });
    }
    for (const key of SELECTS) {
      const el = document.getElementById('p-' + key);
      if (!el) continue;
      el.addEventListener('change', () => {
        STATE.params[key] = Number(el.value);
        scheduleSave();
      });
    }
    const row = $('#preset-row');
    if (row) {
      row.addEventListener('click', (ev) => {
        const btn = ev.target.closest('.preset');
        if (!btn) return;
        const preset = PRESETS[btn.dataset.preset];
        if (!preset) return;
        STATE.params = Object.assign({}, STATE.params, preset);
        if (btn.dataset.preset === 'off') STATE.params.dlMode = 0;
        paint();
        flush();
        for (const b of row.querySelectorAll('.preset')) b.classList.toggle('active', b === btn);
      });
    }
    const save = $('#save-btn');
    if (save) save.addEventListener('click', () => flush('saved'));
    const reset = $('#reset-btn');
    if (reset) {
      reset.addEventListener('click', () => {
        STATE.params = Object.assign({}, DEFAULTS);
        STATE.statusKind = 'reset';
        paint();
        flush('reset');
      });
    }
  }

  document.addEventListener('DOMContentLoaded', async () => {
    if (I18N && typeof I18N.init === 'function') {
      await I18N.init();
      I18N.applyDom(document);
      I18N.bindLangSelect(document.getElementById('ui-lang'));
      I18N.onChange(() => {
        I18N.applyDom(document);
        paint();
      });
    }
    bind();
    load();
  });
})();

// ---- v1.8.7：点击波纹（0.6s ease-out，裁在按钮内）----
function attachRipple() {
  document.addEventListener('click', (e) => {
    const host = e.target && e.target.closest ? e.target.closest('.preset, .preset-card, .btn, button') : null;
    if (!host || host.disabled) return;
    const rect = host.getBoundingClientRect();
    // 基准直径取较短边（约 0.9×），配合 scale 0→4 才能看到“圆在长”，
    // 若用长边作基准，scale≈1.2 就已铺满按钮，看起来只是一次闪白。
    const size = Math.min(rect.width, rect.height) * 0.9;
    const dot = document.createElement('span');
    dot.className = 'ripple';
    dot.style.width = size + 'px';
    dot.style.height = size + 'px';
    dot.style.left = (e.clientX - rect.left) + 'px';
    dot.style.top = (e.clientY - rect.top) + 'px';
    host.appendChild(dot);
    // v1.8.8：用 animationend 回收（固定 620ms 定时器会在慢帧/慢帧截图上先删掉元素）
    dot.addEventListener('animationend', () => dot.remove(), { once: true });
    setTimeout(() => dot.remove(), 900);
  });
}
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', attachRipple);
else attachRipple();
