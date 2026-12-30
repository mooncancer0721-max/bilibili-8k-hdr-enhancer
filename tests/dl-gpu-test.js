/**
 * DL 超分降噪的真实 GPU 测试（Chromium + SwiftShader，无需真显卡也无需训练好的权重）
 *
 * 用法：node tests/dl-gpu-test.js [插件目录]
 *
 * 为什么需要它：
 *   tests/dl-test.js 用的是假 GL，只能证明"调用顺序对"，证明不了着色器真的能编译、
 *   权重纹理真的被采样到、分块的 halo 真的盖住了感受野。而这几样任何一处错了，
 *   画面会变成整屏偏色、块缝出现网格、或者直接黑屏——正是最需要提前抓的。
 *
 * 做法：
 *   1. 现场造一个"半恒等"网络：前三层把 3 通道原样搬到通道 0-2，最后一层取 0.5 倍，
 *      于是残差 = 0.5*输入。着色器把残差编码成 0.5 + 0.5*delta（0.5 = 零残差），
 *      所以 strength=0 时输出恒为 128，strength=1 时是 128 + 127*delta。
 *   2. 输入用 8bit 线性斜坡（R 沿 x、G 沿 y），Catmull-Rom 对线性函数是精确的，
 *      所以期望值可以算出来，容差 4/255 就能抓住转置、翻面、halo 错位、强度不生效。
 *   3. 输出 1280x640 => 2x2 分块（TILE=512），顺手验块缝：边界两侧的误差必须和
 *      块内部一样小。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';

const pluginDir = process.argv[2]
  ? path.resolve(process.argv[2])
  : path.resolve(__dirname, '..');

const srnetPath = path.join(pluginDir, 'dl', 'srnet.js').replace(/\\/g, '/');
const passPath = path.join(pluginDir, 'dl', 'dl-pass.js').replace(/\\/g, '/');

const html = `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>running</title></head>
<body><pre id="out">pending</pre>
<script src="file:///${srnetPath}"></script>
<script src="file:///${passPath}"></script>
<script>
(function () {
  const report = { available: false };

  function done() {
    document.getElementById('out').textContent = JSON.stringify(report);
    document.title = 'done';
  }

  function fail(msg) {
    report.error = String(msg);
    done();
  }

  try {
    const SRW = 1280, SRH = 640, SRCW = SRW / 2, SRCH = SRH / 2;

    const canvas = document.createElement('canvas');
    canvas.width = 16;
    canvas.height = 16;
    const gl = canvas.getContext('webgl2', { antialias: false, alpha: false, preserveDrawingBuffer: true });
    report.hasWebgl2 = !!gl;
    if (!gl) { fail('没有 webgl2 上下文（SwiftShader 未启用？）'); return; }

    report.extFloat = !!gl.getExtension('EXT_color_buffer_float');
    report.extHalf = !!gl.getExtension('EXT_color_buffer_half_float');

    const pass = window.BiliDLPass.createSRPass(gl);
    report.available = !!pass;
    if (!pass) { fail('createSRPass 返回 null（浮点渲染目标不可用）'); return; }
    report.featSize = pass.featSize;

    // ---- 现场打包"半恒等"网络：3->8->8->8->3 ----
    function conv(w, b, relu) { return { w: w, b: b, relu: relu }; }
    function zeros(cin, cout) {
      const w = [];
      for (let o = 0; o < cout; o++) {
        const plane = [];
        for (let i = 0; i < cin; i++) plane.push([[0,0,0],[0,0,0],[0,0,0]]);
        w.push(plane);
      }
      return { w: w, b: new Array(cout).fill(0), relu: false };
    }

    const c1 = zeros(3, 8);
    for (let i = 0; i < 3; i++) c1.w[i][i][1][1] = 1;
    c1.relu = true;
    const c2 = zeros(8, 8);
    for (let i = 0; i < 3; i++) c2.w[i][i][1][1] = 1;
    c2.relu = true;
    const c3 = zeros(8, 8);
    for (let i = 0; i < 3; i++) c3.w[i][i][1][1] = 1;
    c3.relu = true;
    const c4 = zeros(8, 3);
    for (let i = 0; i < 3; i++) c4.w[i][i][1][1] = 0.5;
    c4.relu = false;

    const convs = [c1, c2, c3, c4];
    const chunks = [];
    const layers = [];
    let offset = 0;

    convs.forEach(function (cv, li) {
      const out = cv.w.length, cin = cv.w[0].length;
      const wh = Math.ceil(out / 4), ww = cin * 9;
      const wt = new Float32Array(ww * wh * 4);
      for (let o = 0; o < out; o++) {
        const row = Math.floor(o / 4), col = o % 4;
        for (let i = 0; i < cin; i++)
          for (let ky = 0; ky < 3; ky++)
            for (let kx = 0; kx < 3; kx++)
              wt[(row * ww + (i * 9 + ky * 3 + kx)) * 4 + col] = cv.w[o][i][ky][kx];
      }
      const bt = new Float32Array(wh * 4);
      for (let o = 0; o < out; o++) bt[Math.floor(o / 4) * 4 + (o % 4)] = cv.b[o] || 0;

      const wArr = new Uint8Array(wt.length * 2);
      for (let i = 0; i < wt.length; i++) {
        const h = BiliDLNet.floatToHalf(wt[i]);
        wArr[i * 2] = h & 0xff; wArr[i * 2 + 1] = (h >> 8) & 0xff;
      }
      const bArr = new Uint8Array(bt.length * 2);
      for (let i = 0; i < bt.length; i++) {
        const h = BiliDLNet.floatToHalf(bt[i]);
        bArr[i * 2] = h & 0xff; bArr[i * 2 + 1] = (h >> 8) & 0xff;
      }
      chunks.push(wArr, bArr);
      layers.push({
        in: cin, out: out, k: 3, relu: !!cv.relu,
        w: [ww, wh], b: [wh, 1],
        wOffset: offset, wBytes: wArr.length,
        bOffset: offset + wArr.length, bBytes: bArr.length
      });
      offset += wArr.length + bArr.length;
    });

    const bin = new Uint8Array(offset);
    let p = 0;
    chunks.forEach(function (c) { bin.set(c, p); p += c.length; });
    const doc = { version: 1, name: 'identity', scale: 2, channels: 8, dtype: 'float16', bytes: bin.length, layers: layers };
    const model = BiliDLNet.parseModel(doc, bin);
    report.uploaded = !!pass.uploadModel(model);
    if (!pass.ensureTargets()) { fail('特征纹理创建失败'); return; }

    // ---- 输入：8bit 线性斜坡（R 沿 x，G 沿 y）----
    const src = new Uint8Array(SRCW * SRCH * 4);
    for (let y = 0; y < SRCH; y++) {
      for (let x = 0; x < SRCW; x++) {
        const i = (y * SRCW + x) * 4;
        src[i] = Math.round(x / (SRCW - 1) * 127);      // R: 0..127 → 0..0.498
        src[i + 1] = Math.round(y / (SRCH - 1) * 127);  // G
        src[i + 2] = 0;
        src[i + 3] = 255;
      }
    }
    const srcTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, srcTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, SRCW, SRCH, 0, gl.RGBA, gl.UNSIGNED_BYTE, src);

    // ---- 输出目标（RGBA8）----
    const outTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, outTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, SRW, SRH, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    const outFbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, outFbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, outTex, 0);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
      fail('输出 FBO 不完整'); return;
    }

    // ---- 判据不靠解析期望值，而是「GPU 对 GPU」+「GPU 对 CPU 参考实现」----
    // run(strength=0) 编码零残差（应当处处 128）；run(strength=1) 是 128 + 127*delta。
    // 两者相减再除以 127 就还原出网络残差，正好能和 BiliDLNet.forward(...,{bias:false}) 比。
    const target = { tex: outTex, fbo: outFbo, w: SRW, h: SRH };
    const px0 = new Uint8Array(SRW * SRH * 4);
    const px1 = new Uint8Array(SRW * SRH * 4);

    const t0 = performance.now();
    const ok0 = pass.run(srcTex, SRCW, SRCH, SRW, SRH, target, 0);
    gl.finish();
    report.ms0 = Math.round((performance.now() - t0) * 100) / 100;
    report.runOk0 = !!ok0;
    gl.bindFramebuffer(gl.FRAMEBUFFER, outFbo);
    gl.readPixels(0, 0, SRW, SRH, gl.RGBA, gl.UNSIGNED_BYTE, px0);
    report.glError0 = gl.getError();

    const t1 = performance.now();
    const ok1 = pass.run(srcTex, SRCW, SRCH, SRW, SRH, target, 1);
    gl.finish();
    report.ms1 = Math.round((performance.now() - t1) * 100) / 100;
    report.runOk = !!ok1;
    gl.bindFramebuffer(gl.FRAMEBUFFER, outFbo);
    gl.readPixels(0, 0, SRW, SRH, gl.RGBA, gl.UNSIGNED_BYTE, px1);
    report.glError = gl.getError();
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    if (!ok0 || !ok1) { fail('pass.run 返回 false'); return; }

    // strength=0 必须编码成"零残差"= 128（这一步坏掉就说明 apply 的偏置走了样）
    let zeroMaxDev = 0;
    for (let i = 0; i < px0.length; i += 4) {
      for (let c = 0; c < 3; c++) zeroMaxDev = Math.max(zeroMaxDev, Math.abs(px0[i + c] - 128));
    }
    report.zeroMaxDev = zeroMaxDev;
    report.zeroOk = zeroMaxDev <= 1;

    // CPU 参考残差：网络输入是 prep 里 bicubic 上采样得到的 base。
    // 源是 8bit 线性斜坡，Catmull-Rom 对线性函数精确，所以 base 可以直接解析算出来
    // （量化台阶被插值抹平，误差 ≤ ~1/255，容差用 4/255）。
    // 只取内部 96×96（网络感受野 9px，避开裁切边界），1280×640 全图跑 JS 太慢。
    const CROP = 96, OX = 256, OY = 128;
    const SCALE = SRW / SRCW;
    const img = { w: CROP, h: CROP, data: new Float32Array(CROP * CROP * 3) };
    const rampR = (sx) => Math.min(1, Math.max(0, sx / (SRCW - 1))) * (127 / 255);
    const rampG = (sy) => Math.min(1, Math.max(0, sy / (SRCH - 1))) * (127 / 255);
    for (let y = 0; y < CROP; y++) {
      for (let x = 0; x < CROP; x++) {
        const sx = (OX + x + 0.5) / SCALE - 0.5;
        const sy = (OY + y + 0.5) / SCALE - 0.5;
        const dp = (y * CROP + x) * 3;
        img.data[dp] = rampR(sx);
        img.data[dp + 1] = rampG(sy);
        img.data[dp + 2] = 0;
      }
    }
    const residOut = BiliDLNet.forward(img, model, { bias: false });
    if (!residOut || !residOut.data || residOut.ch !== 3) { fail('CPU 参考实现返回形状不对'); return; }

    let maxErr = 0, sumErr = 0, n = 0, bad = 0, worst = null;
    for (let y = 1; y < CROP - 1; y++) {
      for (let x = 1; x < CROP - 1; x++) {
        const sp = ((OY + y) * SRW + (OX + x)) * 4;
        const dp = (y * CROP + x) * 3;
        for (let c = 0; c < 3; c++) {
          const got = (px1[sp + c] - px0[sp + c]) / 127;   // 128→255 对应残差 0→1
          const want = residOut.data[dp + c];
          if (!Number.isFinite(got) || !Number.isFinite(want)) { bad++; continue; }
          const e = Math.abs(got - want) * 255;
          if (e > maxErr) { maxErr = e; worst = [OX + x, OY + y, c, Math.round(got * 255), Math.round(want * 255)]; }
          sumErr += e; n++;
        }
      }
    }
    report.compared = n;
    report.nonFinite = bad;
    report.maxErr = Math.round(maxErr * 100) / 100;
    report.meanErr = n ? Math.round(sumErr / n * 100) / 100 : null;
    report.worst = worst;

    // 块缝：基线（strength=0）在块边界处的跳变不该比其他位置更大
    const seamCols = [511, 512, 513, 1023, 1024, 1025];
    const seamRows = [511, 512, 513];
    const seamStep = { col: 0, row: 0 };
    const plainStep = { col: 0, row: 0 };
    for (let y = 0; y < SRH; y++) {
      for (let x = 1; x < SRW; x++) {
        const i = (y * SRW + x) * 4;
        const d = Math.abs(px1[i] - px1[i - 4]);
        if (seamCols.indexOf(x) >= 0) seamStep.col = Math.max(seamStep.col, d);
        else plainStep.col = Math.max(plainStep.col, d);
      }
    }
    for (let y = 1; y < SRH; y++) {
      for (let x = 0; x < SRW; x++) {
        const i = (y * SRW + x) * 4;
        const d = Math.abs(px1[i] - px1[((y - 1) * SRW + x) * 4]);
        if (seamRows.indexOf(y) >= 0) seamStep.row = Math.max(seamStep.row, d);
        else plainStep.row = Math.max(plainStep.row, d);
      }
    }
    report.seamStep = seamStep;
    report.plainStep = plainStep;
    report.seamMaxErr = Math.max(seamStep.col - plainStep.col, seamStep.row - plainStep.row);

    const samples = {};
    [[0, 0], [SRW - 1, SRH - 1], [SRW >> 1, SRH >> 1], [512, 256], [1024, 512]].forEach(function (pt) {
      const x = Math.min(SRW - 1, pt[0]), y = Math.min(SRH - 1, pt[1]);
      const i = (y * SRW + x) * 4;
      samples[x + ',' + y] = [px1[i], px1[i + 1], px1[i + 2], 'zero=' + px0[i]];
    });
    report.samples = samples;
    done();
  } catch (e) {
    fail((e && e.stack) || e);
  }
})();
</script></body></html>`;

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hdr-dl-gpu-'));
const htmlPath = path.join(tmpDir, 'test.html');
fs.writeFileSync(htmlPath, html, 'utf8');

let dom = '';
try {
  dom = execFileSync(CHROME, [
    '--headless=new',
    '--disable-gpu',
    '--enable-unsafe-swiftshader',
    '--no-sandbox',
    '--disable-dev-shm-usage',
    '--allow-file-access-from-files',
    '--virtual-time-budget=20000',
    '--dump-dom',
    'file:///' + htmlPath.replace(/\\/g, '/'),
  ], { encoding: 'utf8', timeout: 180000, stdio: ['ignore', 'pipe', 'pipe'] });
} catch (e) {
  console.error('启动 Chrome 失败:', e.message);
  process.exit(1);
}

const m = dom.match(/<pre id="out">([\s\S]*?)<\/pre>/);
if (!m) {
  console.error('页面没有输出结果，DOM 片段:\n' + dom.slice(0, 2000));
  process.exit(1);
}
const raw = m[1].replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>');

let report;
try {
  report = JSON.parse(raw);
} catch (e) {
  console.error('结果不是 JSON:\n' + raw.slice(0, 2000));
  process.exit(1);
}

console.log('GPU 报告：' + JSON.stringify(report, null, 0).slice(0, 900));

const fails = [];
if (report.error) fails.push('页面报错: ' + report.error);
if (!report.hasWebgl2) fails.push('没有 WebGL2 上下文');
if (!report.available) fails.push('createSRPass 不可用（浮点渲染目标缺失）');
if (report.available && report.uploaded === false) fails.push('权重上传失败');
if (report.runOk === false) fails.push('pass.run 返回 false');
if (report.glError) fails.push('gl.getError = ' + report.glError);
if (report.nonFinite) fails.push('CPU 参考比对出现 ' + report.nonFinite + ' 个非有限值');
if (!report.compared) fails.push('根本没有比对上任何像素（参考实现返回空？）');
if (typeof report.maxErr === 'number' && report.maxErr > 4) fails.push('最大误差 ' + report.maxErr + '/255 超过容差 4（转置/翻面/halo 错位都长这样）');
if (typeof report.meanErr === 'number' && report.meanErr > 1.5) fails.push('平均误差 ' + report.meanErr + '/255 偏大');
if (report.zeroOk === false) fails.push('strength=0 的零残差编码不是 128（实测最大偏差 ' + report.zeroMaxDev + '），apply 的偏置或强度通道接错了');
if (typeof report.seamMaxErr === 'number' && report.seamMaxErr > 4) fails.push('块缝误差 ' + report.seamMaxErr + '/255 超过容差（halo 不够或 viewport 写错）');

if (fails.length) {
  console.error('❌ ' + fails.join('\n❌ '));
  process.exitCode = 1;
} else {
  console.log('✅ GPU 推理链路通过（1280×640 两次推理 ' + report.ms0 + '+' + report.ms1 + ' ms，SwiftShader 软件渲染；'
    + '与 CPU 参考实现比对 ' + report.compared + ' 个通道，最大误差 ' + report.maxErr + '/255、平均 ' + report.meanErr + '/255，块缝 ' + report.seamMaxErr + '/255）');
}
