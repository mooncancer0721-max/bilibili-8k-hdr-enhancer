/**
 * i18n contract & coverage tests (Node, no browser required).
 * Usage: node tests/i18n-test.js [pluginDir]
 */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');

const pluginDir = process.argv[2]
  ? path.resolve(process.argv[2])
  : path.resolve(__dirname, '..');

const i18nPath = path.join(pluginDir, 'i18n.js');
const i18nSrc = fs.readFileSync(i18nPath, 'utf8');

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

async function checkAsync(name, fn) {
  try {
    await fn();
    passed++;
    console.log('  ✓ ' + name);
  } catch (e) {
    console.error('  ✗ ' + name + ' → ' + e.message);
    process.exitCode = 1;
  }
}

function loadFreshXI18N(opts) {
  opts = opts || {};
  const localStore = Object.assign({}, opts.local || {});
  const syncWrites = [];
  const localWrites = [];
  const changeListeners = [];
  const chromeObj = {
    runtime: { lastError: null },
    storage: {
      local: {
        get(keys, cb) {
          const out = {};
          (Array.isArray(keys) ? keys : [keys]).forEach((k) => {
            if (localStore[k] !== undefined) out[k] = localStore[k];
          });
          setTimeout(() => cb(out), 0);
        },
        set(obj, cb) {
          Object.assign(localStore, obj);
          localWrites.push(Object.assign({}, obj));
          if (cb) setTimeout(cb, 0);
        }
      },
      sync: {
        set(obj) {
          syncWrites.push(Object.assign({}, obj));
          throw new Error('chrome.storage.sync.set must NEVER be called by i18n.js');
        }
      },
      onChanged: {
        addListener(fn) {
          changeListeners.push(fn);
        }
      }
    }
  };
  if (opts.uiLanguage !== undefined) {
    chromeObj.i18n = { getUILanguage: () => opts.uiLanguage };
  }
  const navObj = opts.navLanguage !== undefined ? { language: opts.navLanguage } : {};
  const sandbox = {
    chrome: chromeObj,
    navigator: navObj,
    document: opts.document || undefined,
    console,
    Promise,
    setTimeout,
    clearTimeout,
    module: { exports: {} }
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(i18nSrc, sandbox, { filename: 'i18n.js' });
  return {
    api: sandbox.XI18N,
    exports: sandbox.module.exports,
    localStore,
    localWrites,
    syncWrites,
    changeListeners
  };
}

function placeholdersOf(str) {
  const re = /\{([a-zA-Z0-9_]+)\}/g;
  const set = new Set();
  let m;
  while ((m = re.exec(str)) !== null) set.add(m[1]);
  return Array.from(set).sort();
}

(async function main() {
  console.log('i18n 测试：' + path.basename(pluginDir));
  const { api: I18N, exports: modExports } = loadFreshXI18N();

  // 1. Exports contract
  check('1. Exports LANGS, DICTS, t, resolveLang, getLang, setLang, init, onChange, applyDom', () => {
    assert.ok(I18N && typeof I18N === 'object', 'globalThis.XI18N missing');
    assert.strictEqual(I18N, modExports, 'CommonJS export should match globalThis.XI18N');
    assert.deepStrictEqual(Array.from(I18N.LANGS), ['zh-CN', 'zh-TW', 'en', 'ja']);
    assert.deepStrictEqual(Array.from(I18N.SETTING_VALUES), ['auto', 'zh-CN', 'zh-TW', 'en', 'ja']);
    assert.strictEqual(I18N.STORAGE_KEY, 'uiLang');
    ['DICTS', 't', 'resolveLang', 'getLang', 'getSetting', 'setLang', 'init', 'onChange', 'applyDom', 'detectBrowserLang', 'syncLangSelect', 'bindLangSelect', 'buildLangPills'].forEach((k) => {
      assert.ok(k in I18N, 'missing export: ' + k);
    });
  });

  // 2. Key parity & non-empty strings
  check('2. Exact key parity across zh-CN / en / ja with zero empty values', () => {
    const baseKeys = Object.keys(I18N.DICTS['zh-CN']).sort();
    assert.ok(baseKeys.length > 0, 'DICTS[zh-CN] should not be empty');
    I18N.LANGS.forEach((lang) => {
      const dict = I18N.DICTS[lang];
      assert.ok(dict && typeof dict === 'object', 'missing dict for ' + lang);
      const keys = Object.keys(dict).sort();
      assert.deepStrictEqual(keys, baseKeys, 'key mismatch in ' + lang);
      keys.forEach((k) => {
        assert.strictEqual(typeof dict[k], 'string', lang + '.' + k + ' is not string');
        assert.ok(dict[k].trim().length > 0, lang + '.' + k + ' is empty or whitespace');
      });
    });
  });

  // 3. Placeholder parity
  check('3. Identical {placeholder} sets across all 3 languages', () => {
    Object.keys(I18N.DICTS['zh-CN']).forEach((k) => {
      const base = placeholdersOf(I18N.DICTS['zh-CN'][k]);
      I18N.LANGS.forEach((lang) => {
        const cur = placeholdersOf(I18N.DICTS[lang][k]);
        assert.deepStrictEqual(cur, base, 'placeholder mismatch for ' + k + ' in ' + lang);
      });
    });
  });

  // 4. Interpolation & fallback
  await checkAsync('4. t() interpolation and fallbacks (missing key -> key, zh-CN fallback)', async () => {
    const env = loadFreshXI18N();
    await env.api.setLang('en');
    assert.strictEqual(env.api.t('popup.scaleUpscale', { scale: 2 }), '2x upscale');
    assert.strictEqual(env.api.t('does.not.exist'), 'does.not.exist');
    // Remove a key from en to verify zh-CN fallback
    const saved = env.api.DICTS.en['common.on'];
    delete env.api.DICTS.en['common.on'];
    assert.strictEqual(env.api.t('common.on'), env.api.DICTS['zh-CN']['common.on']);
    env.api.DICTS.en['common.on'] = saved;
    assert.strictEqual(env.api.t('popup.scaleUpscale'), '{scale}x upscale');
  });

  // 5. resolveLang() / detectBrowserLang() mapping
  check('5. resolveLang() mapping for zh-CN, zh-SG, zh-TW, zh-HK, zh-Hant, ja-JP, en-US, fr-FR, and headless empty', () => {
    assert.strictEqual(loadFreshXI18N().api.resolveLang('auto'), 'zh-CN');
    assert.strictEqual(loadFreshXI18N({ uiLanguage: '' }).api.resolveLang('auto'), 'zh-CN');
    assert.strictEqual(loadFreshXI18N({ uiLanguage: 'zh-CN' }).api.resolveLang('auto'), 'zh-CN');
    assert.strictEqual(loadFreshXI18N({ uiLanguage: 'zh-SG' }).api.resolveLang('auto'), 'zh-CN');
    assert.strictEqual(loadFreshXI18N({ uiLanguage: 'zh-TW' }).api.resolveLang('auto'), 'zh-TW');
    assert.strictEqual(loadFreshXI18N({ uiLanguage: 'zh-HK' }).api.resolveLang('auto'), 'zh-TW');
    assert.strictEqual(loadFreshXI18N({ uiLanguage: 'zh-Hant' }).api.resolveLang('auto'), 'zh-TW');
    assert.strictEqual(loadFreshXI18N({ uiLanguage: 'ja-JP' }).api.resolveLang('auto'), 'ja');
    assert.strictEqual(loadFreshXI18N({ uiLanguage: 'en-US' }).api.resolveLang('auto'), 'en');
    assert.strictEqual(loadFreshXI18N({ uiLanguage: 'fr-FR' }).api.resolveLang('auto'), 'en');
    assert.strictEqual(loadFreshXI18N({ navLanguage: 'ja-JP' }).api.resolveLang('auto'), 'ja');
    assert.strictEqual(loadFreshXI18N({ navLanguage: 'en-US' }).api.resolveLang('auto'), 'en');
    const explicit = loadFreshXI18N({ uiLanguage: 'fr-FR' });
    assert.strictEqual(explicit.api.resolveLang('zh-CN'), 'zh-CN');
    assert.strictEqual(explicit.api.resolveLang('ja'), 'ja');
    assert.strictEqual(explicit.api.resolveLang('en'), 'en');
  });

  // Storage local-only & single guarded onChanged listener
  await checkAsync('5b. setLang writes only to chrome.storage.local and init attaches single listener', async () => {
    const env = loadFreshXI18N({ local: { uiLang: 'en' } });
    let seen = [];
    const unsub = env.api.onChange((lang, setting) => seen.push(lang + ':' + setting));
    const resolved = await env.api.init();
    assert.strictEqual(resolved, 'en');
    await env.api.init();
    assert.strictEqual(env.changeListeners.length, 1, 'should attach exactly one onChanged listener');
    await env.api.setLang('ja');
    assert.strictEqual(env.api.getLang(), 'ja');
    assert.strictEqual(env.localStore.uiLang, 'ja');
    assert.strictEqual(env.syncWrites.length, 0);
    assert.ok(seen.includes('ja:ja'));
    env.changeListeners[0]({ uiLang: { newValue: 'zh-CN' } }, 'local');
    assert.strictEqual(env.api.getLang(), 'zh-CN');
    assert.ok(seen.includes('zh-CN:zh-CN'));
    // ignore sync area
    env.changeListeners[0]({ uiLang: { newValue: 'ja' } }, 'sync');
    assert.strictEqual(env.api.getLang(), 'zh-CN');
    unsub();
  });

  // 6. HTML data-i18n* keys exist in DICTS['zh-CN']
  check('6. All data-i18n* keys in popup.html, options.html, and content.js exist in DICTS[zh-CN]', () => {
    const zh = I18N.DICTS['zh-CN'];
    const attrRe = /data-i18n(?:-(?:title|placeholder|aria-label))?="([^"]+)"/g;
    ['popup.html', 'options.html', 'content.js'].forEach((rel) => {
      const text = fs.readFileSync(path.join(pluginDir, rel), 'utf8');
      let m;
      let count = 0;
      while ((m = attrRe.exec(text)) !== null) {
        count++;
        assert.ok(Object.prototype.hasOwnProperty.call(zh, m[1]), rel + ' references missing key: ' + m[1]);
      }
      assert.ok(count > 0, rel + ' should contain data-i18n attributes');
    });
  });

  // 7. Literal t('...') / _t('...') / XI18N.t('...') keys in UI JS files exist
  check('7. All literal t() / _t() / XI18N.t() keys (and options-nav META_KEYS) exist in DICTS[zh-CN]', () => {
    const zh = I18N.DICTS['zh-CN'];
    const callRe = /\b(?:XI18N\.t|_t|t)\(\s*'([a-zA-Z0-9_.-]+)'/g;
    ['content.js', 'popup.js', 'options.js', 'options-nav.js'].forEach((rel) => {
      const text = fs.readFileSync(path.join(pluginDir, rel), 'utf8');
      let m;
      let count = 0;
      while ((m = callRe.exec(text)) !== null) {
        count++;
        assert.ok(Object.prototype.hasOwnProperty.call(zh, m[1]), rel + ' references missing key: ' + m[1]);
      }
      if (rel === 'options-nav.js') {
        const metaRe = /'(options\.meta\.[a-zA-Z0-9_.-]+)'/g;
        while ((m = metaRe.exec(text)) !== null) {
          count++;
          assert.ok(Object.prototype.hasOwnProperty.call(zh, m[1]), rel + ' META_KEYS missing key: ' + m[1]);
        }
      }
      assert.ok(count > 0, rel + ' should reference i18n keys');
    });
  });

  // 7b. applyDom() updates documentElement.lang, textContent, title, placeholder, aria-label
  await checkAsync('7b. applyDom() translates DOM attributes and document.title', async () => {
    const titleEl = { tagName: 'TITLE', textContent: '', getAttribute: () => 'popup.pageTitle' };
    const textEl = { tagName: 'SPAN', textContent: '', getAttribute: () => 'lang.label' };
    const tipEl = { tagName: 'BUTTON', title: '', getAttribute: () => 'panel.collapse' };
    const inputEl = { tagName: 'INPUT', placeholder: '', getAttribute: () => 'options.searchPlaceholder' };
    const ariaEl = {
      tagName: 'SELECT',
      attrs: {},
      setAttribute(k, v) { this.attrs[k] = v; },
      getAttribute: () => 'lang.label'
    };
    const fakeDoc = {
      documentElement: { lang: 'zh-CN' },
      title: '',
      querySelectorAll(sel) {
        if (sel === '[data-i18n]') return [titleEl, textEl];
        if (sel === '[data-i18n-title]') return [tipEl];
        if (sel === '[data-i18n-placeholder]') return [inputEl];
        if (sel === '[data-i18n-aria-label]') return [ariaEl];
        return [];
      }
    };
    const env = loadFreshXI18N({ document: fakeDoc });
    await env.api.setLang('ja');
    env.api.applyDom(fakeDoc);
    assert.strictEqual(fakeDoc.documentElement.lang, 'ja');
    assert.strictEqual(fakeDoc.title, env.api.DICTS.ja['popup.pageTitle']);
    assert.strictEqual(textEl.textContent, env.api.DICTS.ja['lang.label']);
    assert.strictEqual(tipEl.title, env.api.DICTS.ja['panel.collapse']);
    assert.strictEqual(inputEl.placeholder, env.api.DICTS.ja['options.searchPlaceholder']);
    assert.strictEqual(ariaEl.attrs['aria-label'], env.api.DICTS.ja['lang.label']);
  });

  // 8. _locales/{zh_CN,zh_TW,en,ja}/messages.json parity and manifest coverage
  check('8. _locales/{zh_CN,zh_TW,en,ja}/messages.json valid, matching keys, cover manifest __MSG_*__', () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(pluginDir, 'manifest.json'), 'utf8'));
    const locales = ['zh_CN', 'zh_TW', 'en', 'ja'];
    const loaded = {};
    locales.forEach((loc) => {
      const p = path.join(pluginDir, '_locales', loc, 'messages.json');
      assert.ok(fs.existsSync(p), 'missing ' + p);
      loaded[loc] = JSON.parse(fs.readFileSync(p, 'utf8'));
    });
    const baseKeys = Object.keys(loaded.zh_CN).sort();
    assert.ok(baseKeys.length > 0, 'messages.json should not be empty');
    locales.forEach((loc) => {
      assert.deepStrictEqual(Object.keys(loaded[loc]).sort(), baseKeys, 'key mismatch in _locales/' + loc);
      baseKeys.forEach((k) => {
        const msg = loaded[loc][k] && loaded[loc][k].message;
        assert.strictEqual(typeof msg, 'string', loc + '.' + k + '.message must be string');
        assert.ok(msg.trim().length > 0, loc + '.' + k + '.message is empty');
      });
    });
    const manifestStr = JSON.stringify(manifest);
    const msgRe = /__MSG_([a-zA-Z0-9_]+)__/g;
    let m;
    let count = 0;
    while ((m = msgRe.exec(manifestStr)) !== null) {
      count++;
      assert.ok(baseKeys.includes(m[1]), 'manifest references missing _locales key: ' + m[1]);
    }
    assert.ok(count >= 3, 'manifest should reference extName, extDescription, actionTitle');
  });

  // 9. manifest.json checks
  check('9. manifest.json has no UTF-8 BOM, default_locale=zh_CN, and i18n.js first in content_scripts[0].js', () => {
    const buf = fs.readFileSync(path.join(pluginDir, 'manifest.json'));
    assert.ok(!(buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf), 'manifest.json must not have UTF-8 BOM');
    const manifest = JSON.parse(buf.toString('utf8'));
    assert.strictEqual(manifest.default_locale, 'zh_CN');
    assert.strictEqual(manifest.content_scripts[0].js[0], 'i18n.js');
    assert.strictEqual(manifest.name, '__MSG_extName__');
    assert.strictEqual(manifest.description, '__MSG_extDescription__');
    assert.strictEqual(manifest.action.default_title, '__MSG_actionTitle__');
  });

  // 10. No .innerHTML in i18n.js
  check('10. i18n.js contains zero .innerHTML references', () => {
    assert.ok(!/\.innerHTML\b/.test(i18nSrc), 'i18n.js must never use .innerHTML');
  });

  console.log('\n' + (process.exitCode ? '❌ i18n 测试失败' : '✅ i18n 测试全部通过') + '（' + passed + ' 项）');
})();
