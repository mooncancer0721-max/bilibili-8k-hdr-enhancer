(() => {
  const lines = [];
  try { lines.push('版本: ' + chrome.runtime.getManifest().version); } catch (e) { lines.push('版本: n/a'); }
  const a = getComputedStyle(document.querySelector('.a'), '::before');
  lines.push('A 伪元素 filter: ' + a.filter);
  const b = getComputedStyle(document.querySelector('.b'));
  lines.push('B background-image: ' + b.backgroundImage.slice(0, 64));
  const img = new Image();
  img.onload = () => { lines.push('PNG 载入成功: ' + img.naturalWidth + '×' + img.naturalHeight); flush(); };
  img.onerror = () => { lines.push('PNG 载入失败（404 / 路径不对）'); flush(); };
  img.src = 'assets/blob-purple.png';
  function flush() { document.getElementById('out').textContent = lines.join('\n'); }
  setTimeout(flush, 700);
})();
