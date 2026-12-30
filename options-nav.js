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

  const META = {
    'sec-preset': ['预设', '点一下就把整套参数换成该风格，之后还可以在下面微调。'],
    'sec-picture': ['画面', '主 pass 里的解析式增强：锐化、色彩与色调曲线。'],
    'sec-repair': ['修复与降噪', '修复 pass：去块、时域降噪、保边。低码率片源主要靠这一组。'],
    'sec-hdr': ['HDR 与杜比视界', 'PQ 管线把 SDR 亮度重映射到 ST.2084，并逐场景跟峰值。'],
    'sec-ai': ['AI 超分降噪', '本地卷积网络逐帧补细节并压噪点，需要 WebGL2 浮点纹理。'],
    'sec-perf': ['性能', '帧率不够时先降内部渲染倍率，再考虑关掉修复 pass。'],
    'sec-help': ['使用提示', '常见问题与使用建议。']
  };

  function cards() {
    return Array.prototype.slice.call(document.querySelectorAll('.content .card'));
  }

  // 卡片相对滚动容器的顶部偏移（offsetTop 会受 offsetParent 影响，用 rect 更稳）
  function relTop(el) {
    return el.getBoundingClientRect().top - content.getBoundingClientRect().top + content.scrollTop;
  }

  function setActive(id) {
    navItems.forEach(function (n) {
      n.classList.toggle('active', n.dataset.target === id);
    });
    const meta = META[id];
    if (meta && titleEl && subEl) {
      titleEl.textContent = meta[0];
      subEl.textContent = meta[1];
    }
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
