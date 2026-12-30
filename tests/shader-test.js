/**
 * WebGL 着色器回归测试（真实 Chromium + SwiftShader）
 *
 * 用法：node tests/shader-test.js [插件目录]（默认取本文件的上一级目录）
 * 做的事：
 *   1. 从 content.js 里抽出 VERTEX_SHADER / FRAGMENT_SHADER / REPAIR_SHADER
 *   2. 在 headless Chrome 里编译、链接、跑两遍渲染
 *   3. 检查：编译错误、gl.getError、输出是否是纯色/全黑、动态色阶是否真的改变了输出
 *
 * 之所以要真机跑：GLSL 的编译期错误（未用 uniform、精度问题、分支里的纹理采样）
 * 用静态检查抓不到，而这两种 pass 一旦编译失败整屏会直接黑掉。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';

const pluginDir = process.argv[2]
  ? path.resolve(process.argv[2])
  : path.resolve(__dirname, '..');
const contentPath = path.join(pluginDir, 'content.js');
const src = fs.readFileSync(contentPath, 'utf8');

function extractShader(name) {
  const re = new RegExp('const\\s+' + name + '\\s*=\\s*`([\\s\\S]*?)`;');
  const m = src.match(re);
  if (!m) throw new Error('找不到着色器: ' + name);
  return m[1];
}

const VERTEX_SHADER = extractShader('VERTEX_SHADER');
const FRAGMENT_SHADER = extractShader('FRAGMENT_SHADER');
const REPAIR_SHADER = extractShader('REPAIR_SHADER');

const html = `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>running</title></head>
<body><pre id="out">pending</pre>
<script>
const VERTEX_SHADER = ${JSON.stringify(VERTEX_SHADER)};
const FRAGMENT_SHADER = ${JSON.stringify(FRAGMENT_SHADER)};
const REPAIR_SHADER = ${JSON.stringify(REPAIR_SHADER)};

const report = { compile: {}, link: {}, errors: [], pixels: {}, levels: {}, uniforms: {}, dv: {} };

function log(msg) { report.errors.push(msg); }

const canvas = document.createElement('canvas');
canvas.width = 320; canvas.height = 180;
const gl = canvas.getContext('webgl', { preserveDrawingBuffer: true, alpha: false });

function compile(type, source, label) {
  const sh = gl.createShader(type);
  gl.shaderSource(sh, source);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    report.compile[label] = gl.getShaderInfoLog(sh) || 'unknown';
    return null;
  }
  report.compile[label] = 'ok';
  return sh;
}

function link(vs, fs, label) {
  const p = gl.createProgram();
  gl.attachShader(p, vs); gl.attachShader(p, fs);
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
    report.link[label] = gl.getProgramInfoLog(p) || 'unknown';
    return null;
  }
  report.link[label] = 'ok';
  return p;
}

const vs = compile(gl.VERTEX_SHADER, VERTEX_SHADER, 'vs');
const fsMain = compile(gl.FRAGMENT_SHADER, FRAGMENT_SHADER, 'fragment');
const fsRepair = compile(gl.FRAGMENT_SHADER, REPAIR_SHADER, 'repair');
const progMain = vs && fsMain ? link(vs, fsMain, 'main') : null;
const progRepair = vs && fsRepair ? link(vs, fsRepair, 'repair') : null;

// 源纹理：一张带渐变 + 边缘的图，避免"纯色图看不出滤波问题"
const srcCanvas = document.createElement('canvas');
srcCanvas.width = 160; srcCanvas.height = 90;
const ctx = srcCanvas.getContext('2d');
const g = ctx.createLinearGradient(0, 0, 160, 90);
g.addColorStop(0, '#050505');
g.addColorStop(0.5, '#7f7f7f');
g.addColorStop(1, '#f0f0f0');
ctx.fillStyle = g; ctx.fillRect(0, 0, 160, 90);
ctx.fillStyle = '#ff2040'; ctx.fillRect(40, 20, 40, 30);

const tex = gl.createTexture();
gl.bindTexture(gl.TEXTURE_2D, tex);
gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, srcCanvas);
gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);

const buf = gl.createBuffer();
gl.bindBuffer(gl.ARRAY_BUFFER, buf);
gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([
  -1,-1, 0,1,  1,-1, 1,1,  -1,1, 0,0,  1,1, 1,0
]), gl.STATIC_DRAW);

function bindQuad(p) {
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  const a = gl.getAttribLocation(p, 'a_position');
  const t = gl.getAttribLocation(p, 'a_texCoord');
  if (a >= 0) { gl.enableVertexAttribArray(a); gl.vertexAttribPointer(a, 2, gl.FLOAT, false, 16, 0); }
  if (t >= 0) { gl.enableVertexAttribArray(t); gl.vertexAttribPointer(t, 2, gl.FLOAT, false, 16, 8); }
}

function makeTarget(w, h) {
  const t = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, t);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  const f = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, f);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
  const ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  return ok ? { tex: t, fbo: f, w, h } : null;
}

function readStats() {
  const out = new Uint8Array(320 * 180 * 4);
  gl.readPixels(0, 0, 320, 180, gl.RGBA, gl.UNSIGNED_BYTE, out);
  let sum = 0, min = 255, max = 0;
  for (let i = 0; i < out.length; i += 4) {
    const y = 0.299 * out[i] + 0.587 * out[i+1] + 0.114 * out[i+2];
    sum += y;
    if (y < min) min = y;
    if (y > max) max = y;
  }
  const n = out.length / 4;
  const mean = sum / n;
  let sq = 0;
  for (let i = 0; i < out.length; i += 4) {
    const y = 0.299 * out[i] + 0.587 * out[i+1] + 0.114 * out[i+2];
    sq += (y - mean) * (y - mean);
  }
  return { avg: sum / n, min, max, variance: max - min, std: Math.sqrt(sq / n) };
}

// 读某个 FBO 里一小块的平均亮度（0-255）。残影检查要按区域看，
// 整屏统计会把"旧位置上多出来的那点亮度"平均掉，根本看不见。
function readRectAvgFbo(target, x0, y0, w, h) {
  gl.bindFramebuffer(gl.FRAMEBUFFER, target.fbo);
  const out = new Uint8Array(target.w * target.h * 4);
  gl.readPixels(0, 0, target.w, target.h, gl.RGBA, gl.UNSIGNED_BYTE, out);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  let sum = 0, n = 0;
  for (let y = y0; y < y0 + h; y++) {
    for (let x = x0; x < x0 + w; x++) {
      const i = (y * target.w + x) * 4;
      sum += 0.299 * out[i] + 0.587 * out[i+1] + 0.114 * out[i+2];
      n++;
    }
  }
  return n ? sum / n : 0;
}

// ---- pass1：修复 pass 写进 FBO ----
const tA = makeTarget(320, 180);
const tB = makeTarget(320, 180);
if (!tA || !tB) log('FBO 创建失败');

// 修复 pass：srcTex 为当前帧，prevTarget 为历史帧，写到 dst
function drawRepair(srcTex, prevTarget, dst, opts) {
  opts = opts || {};
  gl.bindFramebuffer(gl.FRAMEBUFFER, dst.fbo);
  gl.viewport(0, 0, dst.w, dst.h);
  gl.useProgram(progRepair);
  bindQuad(progRepair);
  gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, srcTex);
  gl.uniform1i(gl.getUniformLocation(progRepair, 'u_texture'), 0);
  gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, (prevTarget || tB).tex);
  gl.uniform1i(gl.getUniformLocation(progRepair, 'u_prev'), 1);
  gl.uniform2f(gl.getUniformLocation(progRepair, 'u_srcSize'), 160, 90);
  gl.uniform2f(gl.getUniformLocation(progRepair, 'u_srcTexel'), 1/160, 1/90);
  gl.uniform2f(gl.getUniformLocation(progRepair, 'u_resolution'), dst.w, dst.h);
  gl.uniform1f(gl.getUniformLocation(progRepair, 'u_videoAspect'), 160/90);
  gl.uniform1f(gl.getUniformLocation(progRepair, 'u_repair'), 0.35);
  gl.uniform1f(gl.getUniformLocation(progRepair, 'u_denoise'), 0.2);
  gl.uniform1f(gl.getUniformLocation(progRepair, 'u_deblock'), 0.45);
  gl.uniform1f(gl.getUniformLocation(progRepair, 'u_temporal'), opts.temporal === undefined ? 0.3 : opts.temporal);
  gl.uniform1f(gl.getUniformLocation(progRepair, 'u_hasPrev'), opts.hasPrev ? 1 : 0);
  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  const err = gl.getError();
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  return err;
}

// 第一帧：无历史，写入 tA
if (progRepair && tA) {
  report.pixels.repairPassError = drawRepair(tex, null, tA, { hasPrev: false });
}

// 一块与首帧相同内容的"运动帧"：整体右移 3 像素，超出 ±1 的检索窗口，
// 运动估计应当判定为"不可匹配"并放弃累积，而不是把两帧糊在一起
const moveCanvas = document.createElement('canvas');
moveCanvas.width = 160; moveCanvas.height = 90;
const mctx = moveCanvas.getContext('2d');
mctx.fillStyle = '#000'; mctx.fillRect(0, 0, 160, 90);
mctx.drawImage(srcCanvas, 3, 0);

const texMove = gl.createTexture();
gl.bindTexture(gl.TEXTURE_2D, texMove);
gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, moveCanvas);
gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);

// 时域路径：静止帧（有历史）与运动帧（有历史），都跑最高累积强度
const tTemporal = makeTarget(320, 180);
const tMotion = makeTarget(320, 180);
if (progRepair && tTemporal && tMotion) {
  report.pixels.stillErr = drawRepair(tex, tA, tTemporal, { hasPrev: true, temporal: 1.0 });
  report.pixels.motionErr = drawRepair(texMove, tA, tMotion, { hasPrev: true, temporal: 1.0 });
  report.temporal = { ok: true };
}

// ---- pass2：主 pass → canvas ----
const REQUIRED_UNIFORMS = [
  'u_texture', 'u_resolution', 'u_texelSize', 'u_srcSize', 'u_sharpness', 'u_contrast',
  'u_saturation', 'u_brightness', 'u_hdrStrength', 'u_denoise', 'u_vibrance', 'u_toneCurve',
  'u_repair', 'u_detail', 'u_dither', 'u_dvMode', 'u_dvExposure', 'u_forceWhite',
  'u_blackPoint', 'u_whitePoint', 'u_levels', 'u_flipY',
  // v1.5.0 真·PQ 管线
  'u_dvStrength', 'u_dvPeakNits', 'u_dvRolloff', 'u_dvGamut', 'u_dvContrast'
];

function drawMain(opts) {
  opts = opts || {};
  gl.viewport(0, 0, 320, 180);
  gl.useProgram(progMain);
  bindQuad(progMain);
  gl.activeTexture(gl.TEXTURE0);
  // 两遍链路：源图 → 修复 FBO → 主 pass
  const src = opts.src || (opts.fromRepair && tA ? tA.tex : tex);
  gl.bindTexture(gl.TEXTURE_2D, src);
  gl.uniform1i(gl.getUniformLocation(progMain, 'u_texture'), 0);
  const set1 = (n, v) => { const l = gl.getUniformLocation(progMain, n); if (l) gl.uniform1f(l, v); };
  const set2 = (n, a, b) => { const l = gl.getUniformLocation(progMain, n); if (l) gl.uniform2f(l, a, b); };
  set1('u_sharpness', 0.6); set1('u_contrast', 0.15); set1('u_saturation', 0.25);
  set1('u_brightness', 0.12); set1('u_hdrStrength', opts.hdr || 0);
  set1('u_denoise', 0.2); set1('u_repair', 0.35); set1('u_detail', 0.15);
  set1('u_dither', 0); set1('u_vibrance', 0.35); set1('u_toneCurve', 0.15);
  set1('u_dvMode', opts.dv ? 1 : 0); set1('u_dvExposure', 1.0);
  // PQ 管线参数：dvStrength=0 时这一段应当完全等价于不走杜比分支
  set1('u_dvStrength', opts.dv ? (opts.dvStrength !== undefined ? opts.dvStrength : 1.0) : 0);
  set1('u_dvPeakNits', opts.peakNits !== undefined ? opts.peakNits : 160);
  set1('u_dvRolloff', opts.rolloff !== undefined ? opts.rolloff : 0.80);
  set1('u_dvGamut', opts.gamut !== undefined ? opts.gamut : 0.18);
  set1('u_dvContrast', opts.dvContrast !== undefined ? opts.dvContrast : 0.34);
  set1('u_forceWhite', 0);
  set1('u_blackPoint', opts.black || 0.0);
  set1('u_whitePoint', opts.white || 1.0);
  set1('u_levels', opts.levels || 0.0);
  // 采样 FBO 时（两遍链路）需要翻 Y；采样视频纹理时不用
  const flip = opts.flipY !== undefined ? (opts.flipY ? 1 : 0) : ((opts.src || opts.fromRepair) ? 1 : 0);
  set1('u_flipY', flip);
  set2('u_texelSize', 1/320, 1/180);
  set2('u_srcSize', 320, 180);
  set2('u_resolution', 320, 180);
  set1('u_videoAspect', opts.aspect || 160/90);
  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  return gl.getError();
}

if (progMain) {
  REQUIRED_UNIFORMS.forEach(n => {
    report.uniforms[n] = gl.getUniformLocation(progMain, n) ? 'ok' : 'MISSING';
  });

  report.pixels.mainErr1 = drawMain({ fromRepair: true });
  report.pixels.twoPass = readStats();

  report.pixels.mainErr2 = drawMain({ fromRepair: false });
  report.pixels.singlePass = readStats();

  // 动态色阶必须真的改变输出，而且不能把画面压成纯黑
  report.pixels.mainErr3 = drawMain({ fromRepair: false, black: 0.06, white: 0.92, levels: 1.0 });
  report.levels.on = readStats();
  report.pixels.mainErr4 = drawMain({ fromRepair: false, black: 0.0, white: 1.0, levels: 0.0 });
  report.levels.off = readStats();
  report.levels.changed = Math.abs(report.levels.on.avg - report.levels.off.avg) > 0.5 ||
                         Math.abs(report.levels.on.variance - report.levels.off.variance) > 2;

  // HDR / DV 分支也要能跑
  report.pixels.dvErr = drawMain({ fromRepair: true, dv: true, hdr: 0.5 });
  report.pixels.dv = readStats();

  // PQ 管线专项：同一帧、只改杜比参数，输出必须跟着动
  // ① 强度 0 应当和最普通的单遍输出几乎一样（mix(color, pqColor, 0) === color）
  report.pixels.mainErrDvOff = drawMain({ fromRepair: false, dv: true, dvStrength: 0 });
  report.dv.off = readStats();
  // ② 强度 1 必须真的改画面
  report.pixels.mainErrDvOn = drawMain({ fromRepair: false, dv: true, dvStrength: 1.0 });
  report.dv.on = readStats();
  report.dv.strengthChanged = Math.abs(report.dv.on.avg - report.dv.off.avg) > 0.4 ||
                              Math.abs(report.dv.on.variance - report.dv.off.variance) > 1.5;
  // ③ 峰值元数据抬高（160 → 900 nit）应当把高光往外推，画面整体变亮
  report.pixels.mainErrDvPeak = drawMain({ fromRepair: false, dv: true, dvStrength: 1.0, peakNits: 900 });
  report.dv.peakHigh = readStats();
  report.dv.peakBrightens = report.dv.peakHigh.avg >= report.dv.on.avg;
  // ④ 极端参数组合（gamut 0、contrast 0、rolloff 1）不能产出 NaN/黑屏
  report.pixels.mainErrDvEdge = drawMain({
    fromRepair: false, dv: true, dvStrength: 1.0, gamut: 0, dvContrast: 0, rolloff: 1.0, peakNits: 1000
  });
  report.dv.edge = readStats();

  // ---- 时域降噪是否真的降噪 ----
  // 场景：当前帧是"平坦灰底 + 噪声"，上一帧是已经累积干净的干净灰底。
  // 块匹配应当判定为同一像素（SAD 小），于是大量往上一帧靠拢 → 噪声被平均掉。
  // 注意要给这个用例单独分配目标，不能复用 tTemporal（它装着静止帧用例的数据）。
  (function () {
    function grayTex(noisy) {
      const cv = document.createElement('canvas');
      cv.width = 160; cv.height = 90;
      const c2 = cv.getContext('2d');
      c2.fillStyle = '#808080'; c2.fillRect(0, 0, 160, 90);
      if (noisy) {
        const img = c2.getImageData(0, 0, 160, 90);
        for (let i = 0; i < img.data.length; i += 4) {
          const n = (Math.random() - 0.5) * 24;
          img.data[i] += n; img.data[i+1] += n; img.data[i+2] += n;
        }
        c2.putImageData(img, 0, 0);
      }
      const t = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, cv);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      return t;
    }

    const noisyTex = grayTex(true);
    const cleanTex = grayTex(false);
    const tPrev = makeTarget(320, 180);   // 上一帧（干净）
    const tPlain = makeTarget(320, 180);  // 本帧，只做空域降噪
    const tAvg = makeTarget(320, 180);    // 本帧，开启时域累积
    report.noise = {};

    // 上一帧：干净灰底过一遍（相当于之前的累积结果）
    drawRepair(cleanTex, null, tPrev, { hasPrev: false, temporal: 0 });
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);

    // 不累积
    drawRepair(noisyTex, null, tPlain, { hasPrev: false, temporal: 0 });
    drawMain({ src: tPlain.tex });
    report.noise.withoutTemporal = readStats();

    // 开启累积：向干净的上一帧靠拢
    drawRepair(noisyTex, tPrev, tAvg, { hasPrev: true, temporal: 1.0 });
    drawMain({ src: tAvg.tex });
    report.noise.withTemporal = readStats();
  })();

  // ---- 残影（重影）检查 ----
  // 场景：低对比竖条每帧平移 3 像素（超出 ±1 的检索窗口，慢速平移/摇镜就是这样），
  // 条纹走过的地方必须逐帧回到干净背景。老实现是「上一帧输出」做反馈，
  // 每帧都往历史拉一部分，走过之后会留下一条衰减很慢、只有 2-3 级的淡淡痕迹 —— 
  // 也就是「很浅的残影」。这里把时域强度拉到滑块上限 0.9（最容易暴露问题的用法），
  // 连跑 4 帧再回看第一帧条纹的位置。
  (function () {
    function barTex(shift) {
      const cv = document.createElement('canvas');
      cv.width = 160; cv.height = 90;
      const c2 = cv.getContext('2d');
      c2.fillStyle = '#808080'; c2.fillRect(0, 0, 160, 90);
      c2.fillStyle = '#8a8a8a'; c2.fillRect(40 + shift, 0, 16, 90);
      const t = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, cv);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      return t;
    }
    function runChain(temporal, chain) {
      let prev = null;
      let last = null;
      for (let i = 0; i < chain; i++) {
        const dst = makeTarget(320, 180);
        const tex = barTex(i * 4);
        drawRepair(tex, prev, dst, { hasPrev: i > 0 && temporal > 0, temporal: temporal });
        prev = dst;
        last = dst;
      }
      return last;
    }
    const tGhost = runChain(0.4, 4);
    const tGhostMax = runChain(0.9, 4);
    // 对照：同样 4 帧但完全关掉时域累积（空域滤波/deblock 自己也会让旧位置略微偏离，
    // 那部分不算残影，必须减掉再判）
    const tBase = runChain(0, 4);
    // 目标 320x180 = 源 160x90 的两倍：第一帧条纹在源 x40..56，取内部 x47..49 → 94..98
    const oldX = 94, oldW = 4, bgX = 20, bgW = 8;
    const baseOld = readRectAvgFbo(tBase, oldX, 20, oldW, 140);
    const baseBg = readRectAvgFbo(tBase, bgX, 20, bgW, 140);
    const baseDelta = baseOld - baseBg;
    function ghostOf(target) {
      const old = readRectAvgFbo(target, oldX, 20, oldW, 140);
      const bg = readRectAvgFbo(target, bgX, 20, bgW, 140);
      return { old: old, bg: bg, bar: readRectAvgFbo(target, 120, 20, 12, 140),
               baseOld: baseOld, baseBg: baseBg, residual: (old - bg) - baseDelta };
    }
    report.ghost = ghostOf(tGhost);
    report.ghostMax = ghostOf(tGhostMax);
  })();

  // 时域路径：静止帧应当保持清晰（累积不能把画面抹平），
  // 运动帧超出检索窗口时应当放弃累积（不能糊成一团）
  if (tTemporal && tMotion) {
    report.pixels.mainErrStill = drawMain({ src: tTemporal.tex });
    report.pixels.stillTemporal = readStats();
    report.pixels.mainErrMotion = drawMain({ src: tMotion.tex });
    report.pixels.motionTemporal = readStats();
  }
}

  // ---- 方向检查：两遍链路（修复 pass → 主 pass）不能把画面翻转 ----
  // 源图：顶部一条白条 + 左侧一条红条。
  //   上下翻转 → 白条跑到底部，红条仍在左边；
  //   180° 旋转 → 白条到底部且红条到右边。
  (function () {
    const orient = document.createElement('canvas');
    orient.width = 160; orient.height = 90;
    const octx = orient.getContext('2d');
    octx.fillStyle = '#000'; octx.fillRect(0, 0, 160, 90);
    octx.fillStyle = '#fff'; octx.fillRect(0, 0, 160, 14);
    octx.fillStyle = '#ff0000'; octx.fillRect(0, 0, 14, 90);

    const texOrient = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, texOrient);
    gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, orient);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);

    function measureOrient() {
      const buf = new Uint8Array(320 * 180 * 4);
      gl.readPixels(0, 0, 320, 180, gl.RGBA, gl.UNSIGNED_BYTE, buf);
      // readPixels 原点在左下角：y 越大越靠上
      let topL = 0, botL = 0, leftR = 0, rightR = 0;
      let nTop = 0, nBot = 0, nLeft = 0, nRight = 0;
      for (let y = 0; y < 180; y++) {
        for (let x = 0; x < 320; x++) {
          const i = (y * 320 + x) * 4;
          const l = 0.299 * buf[i] + 0.587 * buf[i + 1] + 0.114 * buf[i + 2];
          if (y >= 155) { topL += l; nTop++; }
          if (y < 25) { botL += l; nBot++; }
          if (x < 28) { leftR += buf[i]; nLeft++; }
          if (x >= 292) { rightR += buf[i]; nRight++; }
        }
      }
      return { topL: topL / nTop, botL: botL / nBot, leftR: leftR / nLeft, rightR: rightR / nRight };
    }

    const tOrient = makeTarget(320, 180);
    report.orientation = {};
    if (progRepair && progMain && tOrient) {
      drawMain({ src: texOrient, flipY: false });
      report.orientation.single = measureOrient();
      drawRepair(texOrient, null, tOrient, { temporal: 0 });
      drawMain({ src: tOrient.tex });
      report.orientation.twoPass = measureOrient();
    }
  })();

  // ---- 宽高比：非 16:9 的片源必须留黑边，不能拉伸铺满 ----
  // 源图左右各一条白边、中间中灰。4:3 画面放进 320×180 画布时，
  // 内容应占 240×180（左右各 40px 黑边），白边应落在内容区边缘而不是画布边缘。
  (function () {
    const src43 = document.createElement('canvas');
    src43.width = 160; src43.height = 120;
    const sctx = src43.getContext('2d');
    sctx.fillStyle = '#808080'; sctx.fillRect(0, 0, 160, 120);
    sctx.fillStyle = '#ffffff'; sctx.fillRect(0, 0, 6, 120); sctx.fillRect(154, 0, 6, 120);

    const tex43 = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex43);
    gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, src43);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);

    const buf = new Uint8Array(320 * 180 * 4);
    function colAvg(x) {
      let s = 0;
      for (let y = 0; y < 180; y++) { s += buf[(y * 320 + x) * 4]; }
      return s / 180;
    }
    function rowAvg(y) {
      let s = 0;
      for (let x = 0; x < 320; x++) { s += buf[(y * 320 + x) * 4]; }
      return s / 320;
    }

    report.aspect = {};

    // 4:3 → 左右黑边
    if (progMain) {
      drawMain({ src: tex43, flipY: false, aspect: 4 / 3 });
      gl.readPixels(0, 0, 320, 180, gl.RGBA, gl.UNSIGNED_BYTE, buf);
      report.aspect.pillarbox = {
        leftBar: colAvg(6),
        rightBar: colAvg(313),
        leftEdge: colAvg(42),
        center: colAvg(160),
        rightEdge: colAvg(277)
      };

      // 21:9 → 上下黑边（readPixels 原点在左下角，y 越大越靠上）
      drawMain({ src: tex43, flipY: false, aspect: 21 / 9 });
      gl.readPixels(0, 0, 320, 180, gl.RGBA, gl.UNSIGNED_BYTE, buf);
      report.aspect.letterbox = {
        topBar: rowAvg(174),
        bottomBar: rowAvg(5),
        center: rowAvg(90)
      };
    }
  })();

  document.getElementById('out').textContent = JSON.stringify(report);
document.title = 'done';
</script></body></html>`;

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hdr-shader-'));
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
    '--virtual-time-budget=8000',
    '--dump-dom',
    'file:///' + htmlPath.replace(/\\/g, '/')
  ], { encoding: 'utf8', timeout: 120000, stdio: ['ignore', 'pipe', 'pipe'] });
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

const fails = [];
Object.entries(report.compile).forEach(([k, v]) => { if (v !== 'ok') fails.push('编译失败 ' + k + ': ' + v); });
Object.entries(report.link).forEach(([k, v]) => { if (v !== 'ok') fails.push('链接失败 ' + k + ': ' + v); });
Object.entries(report.uniforms).forEach(([k, v]) => { if (v !== 'ok') fails.push('uniform 缺失: ' + k); });
Object.entries(report.pixels).forEach(([k, v]) => {
  if (k.endsWith('Err') && v !== 0) fails.push('gl.getError ' + k + ' = ' + v);
});
['twoPass', 'singlePass', 'dv'].forEach((k) => {
  const s = report.pixels[k];
  if (!s) return;
  if (s.avg < 1) fails.push(k + ' 输出全黑');
  if (s.variance < 5) fails.push(k + ' 输出几乎是纯色（variance=' + s.variance + '）');
  if (s.max < 30) fails.push(k + ' 高光被压死（max=' + s.max + '）');
});
if (!report.levels.changed) fails.push('动态色阶没有改变输出（uniform 没生效）');
// PQ 管线专项
if (report.dv.on && report.dv.off) {
  if (!report.dv.strengthChanged) {
    fails.push('u_dvStrength 没有改变输出（off avg=' + report.dv.off.avg.toFixed(1) +
      ' on avg=' + report.dv.on.avg.toFixed(1) + '）');
  }
  if (report.dv.on.max < 30) fails.push('PQ 管线把高光压死了（max=' + report.dv.on.max + '）');
  if (report.dv.on.avg < 1) fails.push('PQ 管线输出全黑');
}
if (report.dv.peakBrightens === false) {
  fails.push('抬高 u_dvPeakNits 反而让画面变暗（峰值元数据方向错了）');
}
if (report.dv.edge && report.dv.edge.avg < 1) fails.push('PQ 极端参数下输出全黑（数值不稳）');
// 时域累积的功能性检查：静止帧不该被抹平，运动帧不该被糊成一片
const baseVar = report.pixels.singlePass ? report.pixels.singlePass.variance : 0;
if (report.pixels.stillTemporal) {
  const v = report.pixels.stillTemporal.variance;
  if (v < baseVar * 0.85) fails.push('时域累积把静止画面抹平了（variance ' + v + ' vs ' + baseVar + '）');
}
if (report.pixels.motionTemporal) {
  const v = report.pixels.motionTemporal.variance;
  if (v < baseVar * 0.60) fails.push('运动帧被错误累积、画面糊成一片（variance ' + v + ' vs ' + baseVar + '）');
}
// 时域降噪必须真的降噪：开累积前后的噪声标准差要有明显下降
if (report.noise && report.noise.withoutTemporal && report.noise.withTemporal) {
  const a = report.noise.withoutTemporal.std;
  const b = report.noise.withTemporal.std;
  if (!(b < a * 0.9)) {
    fails.push('时域累积没有降噪（std ' + a.toFixed(2) + ' → ' + b.toFixed(2) + '）');
  }
}
// 残影：条纹离开的位置必须回到背景，且不能是靠"关掉整个时域累积"作弊
if (report.ghost) {
  if (!(report.ghost.residual < 0.8)) {
    fails.push('时域累积留残影（条纹旧位置比背景亮 ' + report.ghost.residual.toFixed(2) + ' 级）');
  }
  if (report.ghostMax && !(report.ghostMax.residual < 1.6)) {
    fails.push('时域拉满时残影过大（' + report.ghostMax.residual.toFixed(2) + ' 级）');
  }
  if (!(report.ghost.bar - report.ghost.bg > 8)) {
    fails.push('残影检查无效：平移后的条纹本身没画出来（' +
      (report.ghost.bar - report.ghost.bg).toFixed(2) + ' 级）');
  }
}
if (report.levels.on && report.levels.on.variance < 5) fails.push('动态色阶把画面压成了纯色');

// 方向：两遍链路必须和单遍链路看到的是同一个朝向
if (report.orientation && report.orientation.single && report.orientation.twoPass) {
  const s = report.orientation.single;
  const t = report.orientation.twoPass;
  if (!(s.topL > s.botL + 20)) {
    fails.push('单遍链路方向就异常（top=' + s.topL.toFixed(1) + ' bottom=' + s.botL.toFixed(1) + '）');
  }
  if (!(t.topL > t.botL + 20)) {
    fails.push('两遍链路画面上下翻转了（顶部亮度 ' + t.topL.toFixed(1) +
      ' vs 底部 ' + t.botL.toFixed(1) + '，正确应顶部白条）');
  }
  if (!(Math.abs(t.leftR - s.leftR) < 40)) {
    fails.push('两遍链路左右也反了（左红 ' + t.leftR.toFixed(1) + ' vs 单遍 ' + s.leftR.toFixed(1) + '）');
  }
}

if (report.aspect && report.aspect.pillarbox) {
  const p = report.aspect.pillarbox;
  if (!(p.leftBar < 10 && p.rightBar < 10)) {
    fails.push('4:3 片源被拉伸铺满了整块画布（左侧 ' + p.leftBar.toFixed(1) +
      ' 右侧 ' + p.rightBar.toFixed(1) + '，应该 <10 的黑边）');
  }
  if (!(p.leftEdge > 200 && p.rightEdge > 200)) {
    fails.push('4:3 片源的左右白边没有落在内容区边缘（' + p.leftEdge.toFixed(1) +
      ' / ' + p.rightEdge.toFixed(1) + '，画面被裁切或错位）');
  }
  if (!(p.center > 80 && p.center < 200)) {
    fails.push('4:3 片源中间区域亮度异常（' + p.center.toFixed(1) + '）');
  }
}
if (report.aspect && report.aspect.letterbox) {
  const l = report.aspect.letterbox;
  if (!(l.topBar < 10 && l.bottomBar < 10)) {
    fails.push('21:9 片源被拉伸铺满了整块画布（顶部 ' + l.topBar.toFixed(1) +
      ' 底部 ' + l.bottomBar.toFixed(1) + '，应该 <10 的黑边）');
  }
  if (!(l.center > 60)) {
    fails.push('21:9 片源的中间区域没有画面（' + l.center.toFixed(1) + '）');
  }
}

if (fails.length) {
  console.error('❌ 着色器测试失败:');
  fails.forEach(f => console.error('  - ' + f));
  console.error('\n完整报告:\n' + JSON.stringify(report, null, 2));
  process.exit(1);
}

console.log('✅ 着色器测试通过');
console.log('  两遍链路  avg=' + report.pixels.twoPass.avg.toFixed(1) +
            ' variance=' + report.pixels.twoPass.variance);
console.log('  单遍链路  avg=' + report.pixels.singlePass.avg.toFixed(1) +
            ' variance=' + report.pixels.singlePass.variance);
console.log('  DV 分支   avg=' + report.pixels.dv.avg.toFixed(1) +
            ' variance=' + report.pixels.dv.variance);
if (report.dv.on) {
  console.log('  PQ 管线   strength0 avg=' + report.dv.off.avg.toFixed(1) +
              ' → strength1 avg=' + report.dv.on.avg.toFixed(1) +
              ' · peak160 avg=' + report.dv.on.avg.toFixed(1) +
              ' → peak900 avg=' + report.dv.peakHigh.avg.toFixed(1));
}
console.log('  动态色阶  off avg=' + report.levels.off.avg.toFixed(1) +
            ' → on avg=' + report.levels.on.avg.toFixed(1));
console.log('  uniform 检查 ' + Object.keys(report.uniforms).length + ' 项全部存在');
if (report.noise && report.noise.withTemporal) {
  console.log('  时域降噪  噪声std ' + report.noise.withoutTemporal.std.toFixed(2) +
              ' → ' + report.noise.withTemporal.std.toFixed(2));
}
if (report.ghost) {
  console.log('  残影检查  旧位置残留 ' + report.ghost.residual.toFixed(2) + ' 级 / 时域拉满 ' + (report.ghostMax ? report.ghostMax.residual.toFixed(2) : '-') + ' 级（背景 ' +
              report.ghost.bg.toFixed(1) + '，条纹 ' + report.ghost.bar.toFixed(1) + '）');
}
if (report.pixels.stillTemporal) {
  console.log('  时域-静止 variance=' + report.pixels.stillTemporal.variance +
              '  时域-运动 variance=' + report.pixels.motionTemporal.variance +
              '（单帧基准 ' + report.pixels.singlePass.variance + '）');
}
if (report.orientation && report.orientation.single && report.orientation.twoPass) {
  const s = report.orientation.single;
  const t = report.orientation.twoPass;
  console.log('  方向检查  单遍 顶部亮度=' + s.topL.toFixed(1) + ' 底部=' + s.botL.toFixed(1) +
              '  两遍 顶部=' + t.topL.toFixed(1) + ' 底部=' + t.botL.toFixed(1));
}
if (report.aspect && report.aspect.pillarbox) {
  const p = report.aspect.pillarbox;
  console.log('  宽高比    4:3 左黑边=' + p.leftBar.toFixed(1) + ' 左白边=' + p.leftEdge.toFixed(1) +
              ' 中灰=' + p.center.toFixed(1) + ' 右白边=' + p.rightEdge.toFixed(1) +
              ' 右黑边=' + p.rightBar.toFixed(1));
}
if (report.aspect && report.aspect.letterbox) {
  const l = report.aspect.letterbox;
  console.log('  宽高比    21:9 上黑边=' + l.topBar.toFixed(1) + ' 下黑边=' + l.bottomBar.toFixed(1) +
              ' 中间=' + l.center.toFixed(1));
}
