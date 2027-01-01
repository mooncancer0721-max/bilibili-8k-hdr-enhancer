/* B站8K HDR 画质增强器 · 设置页交互 v1.9.5
   侧栏锚点跳转 + 滚动高亮 + 设置项搜索。
   只做导航层，不碰 options.js 里的参数读写。 */
(function () {
  'use strict';

  const content = document.getElementById('content');
  const searchInput = document.getElementById('search-input');
  const titleEl = document.getElementById('page-title');
  const subEl = document.getElementById('page-sub');
  const navItems = Array.prototype.slice.call(document.querySelectorAll('.nav-item'));

  const I18N = globalThis.XI18N;
  const _t = (key, params) => (I18N && typeof I18N.t === 'function' ? I18N.t(key, params) : key);

  const META_KEYS = {
    'sec-preset': ['options.meta.preset.title', 'options.meta.preset.sub'],
    'sec-picture': ['options.meta.picture.title', 'options.meta.picture.sub'],
    'sec-repair': ['options.meta.repair.title', 'options.meta.repair.sub'],
    'sec-hdr': ['options.meta.hdr.title', 'options.meta.hdr.sub'],
    'sec-ai': ['options.meta.ai.title', 'options.meta.ai.sub'],
    'sec-perf': ['options.meta.perf.title', 'options.meta.perf.sub'],
    'sec-help': ['options.meta.help.title', 'options.meta.help.sub']
  };
  let activeId = 'sec-preset';

  function cards() {
    return Array.prototype.slice.call(document.querySelectorAll('.content .card'));
  }

  // 卡片相对滚动容器的顶部偏移（offsetTop 会受 offsetParent 影响，用 rect 更稳）
  function relTop(el) {
    return el.getBoundingClientRect().top - content.getBoundingClientRect().top + content.scrollTop;
  }

  function setActive(id) {
    activeId = id;
    navItems.forEach(function (n) {
      n.classList.toggle('active', n.dataset.target === id);
    });
    const keys = META_KEYS[id];
    if (keys && titleEl && subEl) {
      titleEl.textContent = _t(keys[0]);
      subEl.textContent = _t(keys[1]);
    }
  }

  if (I18N && typeof I18N.onChange === 'function') {
    I18N.onChange(function () {
      setActive(activeId);
    });
  }
  if (I18N && typeof I18N.init === 'function') {
    Promise.resolve(I18N.init()).then(function () {
      setActive(activeId);
    }).catch(function () {});
  }

  navItems.forEach(function (btn) {
    btn.addEventListener('click', function () {
      const sec = document.getElementById(btn.dataset.target);
      if (!sec) return;
      setActive(btn.dataset.target);
      content.scrollTo({ top: Math.max(0, relTop(sec) - 8), behavior: 'smooth' });
    });
  });

  // 滚动时同步高亮
  let ticking = false;
  content.addEventListener('scroll', function () {
    if (ticking) return;
    ticking = true;
    requestAnimationFrame(function () {
      ticking = false;
      const probe = content.scrollTop + 80;
      let current = null;
      cards().forEach(function (card) {
        if (card.classList.contains('hide')) return;
        if (relTop(card) <= probe) current = card;
      });
      if (current) setActive(current.id);
    });
  });

  // 设置项搜索
  if (searchInput) {
    searchInput.addEventListener('input', function () {
      const q = searchInput.value.trim().toLowerCase();
      cards().forEach(function (card) {
        if (!q) {
          card.classList.remove('hide');
          return;
        }
        card.classList.toggle('hide', card.textContent.toLowerCase().indexOf(q) === -1);
      });
      if (q) content.scrollTo({ top: 0, behavior: 'smooth' });
    });

    document.addEventListener('keydown', function (e) {
      const tag = document.activeElement ? document.activeElement.tagName : '';
      if (e.key === '/' && document.activeElement !== searchInput && !/^(INPUT|TEXTAREA|SELECT)$/.test(tag)) {
        e.preventDefault();
        searchInput.focus();
        searchInput.select();
      }
      if (e.key === 'Escape' && document.activeElement === searchInput) {
        searchInput.value = '';
        searchInput.dispatchEvent(new Event('input'));
        searchInput.blur();
      }
    });
  }
})();
