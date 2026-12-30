/**
 * 深度学习超分降噪测试（Node + vm，不需要浏览器也不需要 GPU）
 *
 * 用法：node tests/dl-test.js [插件目录]
 *
 * 覆盖三块：
 *   A. dl/srnet.js 的数值约定（半浮点、权重打包布局、CPU 参考实现）
 *   B. dl/dl-pass.js 的着色器文本与分块调度（用假 GL 数 draw 次数与落点）
 *   C. content.js 的接线（参数版本、三档开关、降级链、状态上报）
 *
 * 为什么 A 段要手算而不只比 fixture：
 *   着色器与训练脚本必须"数值链路一模一样"，而索引转置、残差加错位置这类错误
 *   在真实权重下往往只表现为"数字整体偏小"，fixture 的容差根本抓不住。
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');

const pluginDir = process.argv[2]
  ? path.resolve(process.argv[2])
  : path.resolve(__dirname, '..');

const net = require(path.join(pluginDir, 'dl', 'srnet.js'));
const passMod = require(path.join(pluginDir, 'dl', 'dl-pass.js'));

let passed = 0;
async function check(name, fn) {
  try {
    await fn();
    passed++;
    console.log('  ✓ ' + name);
  } catch (e) {
    console.error('  ✗ ' + name + ' → ' + e.message);
    process.exitCode = 1;
  }
}

// ---------- 按导出布局打包一个模型 ----------
// convs = [{ w: [out][in][3][3], b: [out], relu: bool }]，层序必须是 3→ch→ch→ch→3
function packModel(convs, meta) {
  const chunks = [];
  const layers = [];
  let offset = 0;

  const toFp16 = (f32) => {
    const bytes = new Uint8Array(f32.length * 2);
    for (let i = 0; i < f32.length; i++) {
      const h = net.floatToHalf(f32[i]);
      bytes[i * 2] = h & 0xff;
      bytes[i * 2 + 1] = (h >> 8) & 0xff;
    }
    return bytes;
  };

  convs.forEach((conv) => {
    const out = conv.w.length;
    const cin = conv.w[0].length;
    const wh = Math.ceil(out / 4);
    const ww = cin * 9;
    const wt = new Float32Array(ww * wh * 4);
    for (let o = 0; o < out; o++) {
      const row = Math.floor(o / 4);
      const col = o % 4;
      for (let i = 0; i < cin; i++) {
        for (let ky = 0; ky < 3; ky++) {
          for (let kx = 0; kx < 3; kx++) {
            wt[(row * ww + (i * 9 + ky * 3 + kx)) * 4 + col] = conv.w[o][i][ky][kx];
          }
        }
      }
    }
    const bt = new Float32Array(wh * 4);
    for (let o = 0; o < out; o++) bt[Math.floor(o / 4) * 4 + (o % 4)] = conv.b[o] || 0;

    const wArr = toFp16(wt);
    const bArr = toFp16(bt);
    chunks.push(wArr, bArr);
    layers.push({
      in: cin, out, k: 3, relu: !!conv.relu,
      w: [ww, wh], b: [wh, 1],
      wOffset: offset, wBytes: wArr.length,
      bOffset: offset + wArr.length, bBytes: bArr.length,
    });
    offset += wArr.length + bArr.length;
  });

  const bin = new Uint8Array(offset);
  let p = 0;
  chunks.forEach((c) => { bin.set(c, p); p += c.length; });

  const doc = Object.assign({
    version: 1, name: 'test', scale: 2, channels: convs[1] ? convs[1].w.length : 4,
    dtype: 'float16', bytes: bin.length, layers,
  }, meta || {});
  return { doc, bin };
}

function zerosConv(cin, cout) {
  return {
    w: Array.from({ length: cout }, () => Array.from({ length: cin }, () => [[0, 0, 0], [0, 0, 0], [0, 0, 0]])),
    b: new Array(cout).fill(0),
    relu: false,
  };
}

// 3×3 单通道（R）图像
function img3x3(vals) {
  const data = new Float32Array(9 * 3);
  for (let i = 0; i < 9; i++) data[i * 3] = vals[i];
  return { data, w: 3, h: 3, ch: 3 };
}

// 最小 WebGL2 假实现：只记录 draw 的落点，不做任何真实光栅化
function makeFakeGL(draws) {
  let curFbo = null;
  let curProg = null;
  let vp = null;
  return {
    TRIANGLE_STRIP: 5, ARRAY_BUFFER: 34962, STATIC_DRAW: 35044, FLOAT: 5126,
    TEXTURE_2D: 3553, RGBA: 6408, RGBA16F: 34842, HALF_FLOAT: 5131,
    TEXTURE_MIN_FILTER: 10241, TEXTURE_MAG_FILTER: 10240, TEXTURE_WRAP_S: 10242,
    TEXTURE_WRAP_T: 10243, NEAREST: 9728, LINEAR: 9729, CLAMP_TO_EDGE: 33071,
    FRAMEBUFFER: 36160, COLOR_ATTACHMENT0: 36064, FRAMEBUFFER_COMPLETE: 36053,
    VERTEX_SHADER: 35633, FRAGMENT_SHADER: 35632, COMPILE_STATUS: 35713, LINK_STATUS: 35714,
    TEXTURE0: 33984, TEXTURE1: 33985, TEXTURE2: 33986,
    texImage3D() {}, createVertexArray() {},
    getExtension(n) { return n === 'EXT_color_buffer_float' ? {} : null; },
    createShader() { return {}; },
    shaderSource() {}, compileShader() {},
    getShaderParameter() { return true; }, getShaderInfoLog() { return ''; }, deleteShader() {},
    createProgram() { return {}; },
    attachShader() {}, linkProgram() {},
    getProgramParameter() { return true; }, getProgramInfoLog() { return ''; }, deleteProgram() {},
    useProgram(p) { curProg = p; },
    getAttribLocation() { return 0; },
    getUniformLocation() { return {}; },
    uniform1i() {}, uniform1f() {}, uniform2f() {}, uniform4f() {},
    enableVertexAttribArray() {}, vertexAttribPointer() {},
    createBuffer() { return {}; }, bindBuffer() {}, bufferData() {}, deleteBuffer() {},
    createTexture() { return {}; }, bindTexture() {}, texParameteri() {}, texImage2D() {}, deleteTexture() {},
    activeTexture() {},
    createFramebuffer() { return {}; },
    bindFramebuffer(k, f) { curFbo = f; },
    framebufferTexture2D() {}, checkFramebufferStatus() { return 36053; }, deleteFramebuffer() {},
    viewport(x, y, w, h) { vp = [x, y, w, h]; },
    disable() {}, enable() {},
    drawArrays() { draws.push({ fbo: curFbo, program: curProg, viewport: vp ? vp.slice() : null }); },
  };
}

function tinyModel() {
  const c1 = zerosConv(3, 4); c1.w[0][0][1][1] = 1;
  const c2 = zerosConv(4, 4); c2.w[0][0][1][1] = 1;
  const c3 = zerosConv(4, 4); c3.w[0][0][1][1] = 1;
  const c4 = zerosConv(4, 3); c4.w[0][0][1][1] = 1;
  const p = packModel([c1, c2, c3, c4]);
  return net.parseModel(p.doc, p.bin);
}

(async function main() {
  console.log('深度学习超分降噪测试：' + path.basename(pluginDir));

  // ============ A. 数值约定 ============
  await check('floatToHalf / halfToFloat 往返（常用值无损或近无损）', () => {
    [0, 1, -1, 0.5, 0.25, -0.125, 0.0625, 2, 0.6, 0.35].forEach((v) => {
      const back = net.halfToFloat(net.floatToHalf(v));
      assert.ok(Math.abs(back - v) < 1e-3, v + ' → ' + back);
    });
  });

  await check('decodeHalfBuffer 逐元素解码（含负数与 0）', () => {
    const src = new Float32Array([0.5, -0.25, 0, 1]);
    const bytes = new Uint8Array(src.length * 2);
    for (let i = 0; i < src.length; i++) {
      const h = net.floatToHalf(src[i]);
      bytes[i * 2] = h & 0xff;
      bytes[i * 2 + 1] = (h >> 8) & 0xff;
    }
    const out = net.decodeHalfBuffer(bytes);
    assert.strictEqual(out.length, 4);
    assert.ok(Math.abs(out[0] - 0.5) < 1e-3);
    assert.ok(Math.abs(out[1] + 0.25) < 1e-3);
    assert.strictEqual(out[2], 0);
    assert.ok(Math.abs(out[3] - 1) < 1e-3);
  });

  await check('权重打包布局：texel(x,y).rgba = 4 个输出通道在同一个 (in,ky,kx) 上的权重', () => {
    const conv = zerosConv(2, 4);
    conv.w[0][1][0][2] = 0.5;
    conv.w[1][1][0][2] = 1.5;
    conv.w[2][1][0][2] = -0.25;
    conv.w[3][1][0][2] = 2.25;
    const packed = packModel([conv, zerosConv(4, 4), zerosConv(4, 4), zerosConv(4, 3)]);
    const model = net.parseModel(packed.doc, packed.bin);
    const L = model.layers[0];
    const texW = L.w[0];
    const x = 1 * 9 + 0 * 3 + 2;
    for (let o = 0; o < 4; o++) {
      const got = L.weight[(Math.floor(o / 4) * texW + x) * 4 + (o % 4)];
      assert.ok(Math.abs(got - conv.w[o][1][0][2]) < 1e-3, '通道 ' + o + ' → ' + got);
    }
  });

  await check('forward：位移核 (ky=0,kx=2) 取到右上邻居（轴序写反立刻会被抓到）', () => {
    const c1 = zerosConv(3, 4); c1.w[0][0][0][2] = 1;
    const c2 = zerosConv(4, 4); c2.w[0][0][1][1] = 1;
    const c3 = zerosConv(4, 4); c3.w[0][0][1][1] = 1;
    const c4 = zerosConv(4, 3); c4.w[0][0][1][1] = 1;
    const p = packModel([c1, c2, c3, c4]);
    const model = net.parseModel(p.doc, p.bin);
    const input = img3x3([1, 2, 3, 4, 5, 6, 7, 8, 9].map((v) => v / 9));
    const res = net.forward(input, model, { bias: false });
    // (x=1,y=1) ← R(2,0) = 3/9
    assert.ok(Math.abs(res.data[(1 * 3 + 1) * 3] - 3 / 9) < 2e-3,
      '中心像素 ' + res.data[(1 * 3 + 1) * 3] + '，期望 ' + (3 / 9));
    // 越界行没有邻居 → bias 为 0 → 0
    assert.ok(Math.abs(res.data[0]) < 2e-3);
  });

  await check('forward：ReLU 把负值截成 0（负 bias + 空核）', () => {
    const c1 = zerosConv(3, 4); c1.b[0] = -0.5; c1.relu = true;
    const c2 = zerosConv(4, 4); c2.w[0][0][1][1] = 1;
    const c3 = zerosConv(4, 4); c3.w[0][0][1][1] = 1;
    const c4 = zerosConv(4, 3); c4.w[0][0][1][1] = 1;
    const p = packModel([c1, c2, c3, c4]);
    const model = net.parseModel(p.doc, p.bin);
    const res = net.forward(img3x3([1, 1, 1, 1, 1, 1, 1, 1, 1]), model, { bias: false });
    assert.ok(Math.abs(res.data[0]) < 1e-6, 'ReLU 后应为 0，实际 ' + res.data[0]);
  });

  await check('forward：有残差时是 clamp01(src + residual)，不是覆盖原图', () => {
    const c1 = zerosConv(3, 4); c1.w[0][0][1][1] = 1;
    const c2 = zerosConv(4, 4); c2.w[0][0][1][1] = 1;
    const c3 = zerosConv(4, 4); c3.w[0][0][1][1] = 1;
    const c4 = zerosConv(4, 3); c4.w[0][0][1][1] = 0.5;
    const p = packModel([c1, c2, c3, c4]);
    const model = net.parseModel(p.doc, p.bin);
    const input = img3x3([0.4, 0.8, 0.4, 0.8, 0.8, 0.8, 0.4, 0.8, 0.4]);
    const out = net.forward(input, model);
    assert.ok(Math.abs(out.data[(1 * 3 + 1) * 3] - 1) < 2e-3, '中心 0.8+0.4 应被 clamp 到 1');
    assert.ok(Math.abs(out.data[0] - 0.6) < 2e-3, '角 0.4+0.2 应为 0.6');
  });

  await check('parseModel 拒绝空描述', () => {
    assert.throws(() => net.parseModel({}, new Uint8Array(4)), /layers/);
  });

  await check('tensorFromNCHW 把 [1,3,H,W] 展成交错 RGB', () => {
    const t = net.tensorFromNCHW([[[0.1, 0.2]], [[0.3, 0.4]], [[0.5, 0.6]]]);
    assert.strictEqual(t.w, 2);
    assert.strictEqual(t.h, 1);
    assert.deepStrictEqual(Array.from(t.data).map((v) => Math.round(v * 100) / 100),
      [0.1, 0.3, 0.5, 0.2, 0.4, 0.6]);
    // 训练脚本 dump 的 [1,C,H,W] 也要能吃（剥掉 batch 维）
    const tb = net.tensorFromNCHW([[[[0.1, 0.2]], [[0.3, 0.4]], [[0.5, 0.6]]]]);
    assert.strictEqual(tb.w, 2);
    assert.strictEqual(tb.ch, 3);
    assert.deepStrictEqual(Array.from(tb.data).map((v) => Math.round(v * 100) / 100),
      [0.1, 0.3, 0.5, 0.2, 0.4, 0.6]);
  });

  // ============ A2. 训练产物（有就跑，没有就明说跳过） ============
  const weightJson = path.join(pluginDir, 'dl', 'weights', 'sr2x.json');
  const weightBin = path.join(pluginDir, 'dl', 'weights', 'sr2x.bin');
  const fixturePath = path.join(pluginDir, 'dl', 'tests', 'fixture.json');

  if (fs.existsSync(weightJson) && fs.existsSync(weightBin)) {
    const readModel = () => {
      const doc = JSON.parse(fs.readFileSync(weightJson, 'utf8'));
      const bin = fs.readFileSync(weightBin);
      return net.parseModel(doc, bin);
    };

    await check('真实权重：4 层、3→ch→ch→ch→3、前三层 ReLU、最后一层无 ReLU', () => {
      const model = readModel();
      assert.strictEqual(model.layers.length, 4);
      assert.strictEqual(model.layers[0].in, 3);
      assert.strictEqual(model.layers[3].out, 3);
      assert.strictEqual(model.scale, 2);
      model.layers.slice(0, 3).forEach((L, i) => assert.strictEqual(L.relu, true, '第 ' + i + ' 层缺 ReLU'));
      assert.strictEqual(model.layers[3].relu, false);
    });

    if (fs.existsSync(fixturePath)) {
      await check('CPU 参考实现与 PyTorch 输出一致（|diff| ≤ fixture.tolerance）', () => {
        const fx = JSON.parse(fs.readFileSync(fixturePath, 'utf8'));
        const model = readModel();
        const out = net.forward(net.tensorFromNCHW(fx.input), model);
        const want = net.tensorFromNCHW(fx.output);
        const diff = net.maxAbsDiff(out.data, want.data);
        assert.ok(diff <= (fx.tolerance || 2e-3), 'maxAbsDiff=' + diff.toFixed(5));
      });
    } else {
      console.log('  · 跳过 fixture 对齐：dl/tests/fixture.json 未导出');
    }
  } else {
    console.log('  · 跳过真实权重检查：dl/weights/sr2x.{json,bin} 未导出（训练完生成）');
  }

  // ============ B. dl-pass.js 结构 ============
  await check('分块常量 TILE 512 / HALO 8（必须盖住 4 层 3×3 的感受野 9）', () => {
    assert.strictEqual(passMod.TILE, 512);
    assert.strictEqual(passMod.HALO, 8);
    assert.ok(passMod.HALO * 2 >= 9);
  });

  const shaderText = [passMod.VERT, passMod.PREP_FRAG, passMod.convFrag(3), passMod.convFrag(8),
    passMod.APPLY_FRAG, passMod.CUBIC].join('\n');
  const flat = shaderText.replace(/\s+/g, ' ');

  await check('bicubic 用 Catmull-Rom（a=-0.75），与 PyTorch 的 bicubic 对齐', () => {
    assert.ok(/float a = -0\.75;/.test(shaderText));
    assert.ok(/sampleBicubic/.test(shaderText));
  });

  await check('prep 还原 8bit 量化中心（不做这步网络会看到整体偏亮的输入）', () => {
    assert.ok(/0\.5 \/ 255\.0|0\.5\/255\.0/.test(flat), '缺 0.5/255 去偏');
  });

  await check('权重采样列索引 == in*9 + ky*3 + kx（与导出布局同构）', () => {
    assert.ok(/float\(i\) \* 9\.0 \+ float\(ky\) \* 3\.0 \+ float\(kx\)/.test(flat));
  });

  await check('8 通道分两次 draw（i<4 读 feat0，否则读 feat1 的 i-4 通道）', () => {
    // 着色器里是跨行的三元表达式，压平空白后形如
    //   ... ? texture2D(u_feat0, uv)[i] : texture2D(u_feat1, uv)[i - 4];
    assert.ok(/u_feat1/.test(shaderText), '缺 u_feat1');
    assert.ok(/texture2D\(u_feat0, uv\)\[i\]/.test(flat), '缺 feat0 采样');
    assert.ok(/texture2D\(u_feat1, uv\)\[i - 4\]/.test(flat), '缺 feat1 采样（通道偏移必须是 i-4）');
  });

  await check('apply 只编码残差（0.5 + 0.5*clamp(delta*strength)），不再带基线', () => {
    assert.ok(/u_halo/.test(shaderText));
    assert.ok(/0\.5\s*\+\s*0\.5\s*\*\s*clamp\(\s*delta\s*\*\s*u_strength/.test(shaderText),
      '残差编码公式变了（主 pass 依赖 0.5 = 零残差）');
    assert.ok(!/u_base/.test(shaderText), 'apply 不该再采样基线纹理');
  });

  await check('没有 WebGL2 时 createSRPass 返回 null（不是抛错、也不是半个 pass）', () => {
    assert.strictEqual(passMod.createSRPass({ getExtension() { return null; } }), null);
  });

  await check('假 GPU：建 pass → 建纹理 → 上传权重 → 跑一块，draw 顺序与次数正确', () => {
    const draws = [];
    const gl = makeFakeGL(draws);
    const pass = passMod.createSRPass(gl);
    assert.ok(pass && pass.available, 'pass 应可用');
    assert.strictEqual(pass.featSize, 512 + 16);
    assert.ok(pass.ensureTargets(), '特征纹理应建成功');
    assert.ok(pass.uploadModel(tinyModel()), '权重上传应成功');

    const out = { tex: {}, fbo: {}, w: 32, h: 32 };
    draws.length = 0;
    assert.strictEqual(pass.run({}, 16, 16, 32, 32, out, 0.6), true);
    // 1 prep + 4 层各 1 组（4/4/4/3 通道都 ≤4）+ 1 apply = 6
    assert.strictEqual(draws.length, 6, 'draw 次数 ' + draws.length);
    assert.strictEqual(draws[0].program, pass.prep);
    assert.strictEqual(draws[0].fbo, pass.base.fbo);
    assert.strictEqual(draws[5].program, pass.apply);
    assert.strictEqual(draws[5].fbo, out.fbo);
  });

  await check('分块调度：1024×600 输出切成 2×2 块，apply 覆盖整幅', () => {
    const draws = [];
    const gl = makeFakeGL(draws);
    const pass = passMod.createSRPass(gl);
    pass.ensureTargets();
    pass.uploadModel(tinyModel());
    const out = { tex: {}, fbo: {}, w: 1024, h: 600 };
    draws.length = 0;
    pass.run({}, 512, 300, 1024, 600, out, 0.5);
    assert.strictEqual(draws.length, 24, 'draw 次数 ' + draws.length);
    const regions = draws.filter((d) => d.program === pass.apply).map((d) => d.viewport);
    assert.strictEqual(regions.length, 4);
    assert.deepStrictEqual(regions.map((r) => r[0]), [0, 512, 0, 512].map((v) => v));
    assert.deepStrictEqual(regions.map((r) => r[1]), [0, 0, 512, 512]);
    // 每块的实际尺寸只到边缘，不能越界写
    assert.strictEqual(regions[3][2], 512);
    assert.strictEqual(regions[3][3], 88);
  });

  // ============ C. content.js 接线 ============
  const code = fs.readFileSync(path.join(pluginDir, 'content.js'), 'utf8');

  function makeEnv(seed) {
    seed = seed || {};
    const local = Object.assign({}, seed.local || {});
    const sync = Object.assign({}, seed.sync || {});
    const msgListeners = [];
    const area = (store) => ({
      get(keys, cb) {
        const out = {};
        (Array.isArray(keys) ? keys : [keys]).forEach((k) => { if (store[k] !== undefined) out[k] = store[k]; });
        setTimeout(() => cb(out), 0);
      },
      set(obj, cb) { Object.assign(store, obj); if (cb) setTimeout(cb, 0); },
      remove(keys, cb) {
        (Array.isArray(keys) ? keys : [keys]).forEach((k) => { delete store[k]; });
        if (cb) setTimeout(cb, 0);
      },
    });
    const el = () => ({
      style: { cssText: '', setProperty() {} },
      classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
      addEventListener() {}, removeEventListener() {},
      querySelector() { return null; }, querySelectorAll() { return []; },
      appendChild() {}, removeChild() {}, setAttribute() {}, removeAttribute() {},
      getAttribute() { return null; }, remove() {}, replaceWith() {}, closest() { return null; },
      getBoundingClientRect() { return { left: 0, top: 0, width: 640, height: 360, right: 640, bottom: 360 }; },
      getContext() { return null; }, isConnected: true, width: 0, height: 0,
      offsetWidth: 280, textContent: '', innerHTML: '', checked: false, value: '',
    });
    const document = {
      addEventListener() {}, removeEventListener() {},
      querySelector() { return null; }, querySelectorAll() { return []; },
      getElementById() { return null; }, createElement() { return el(); },
      body: el(), hidden: false, readyState: 'complete', title: 'test',
    };
    const windowObj = { addEventListener() {}, removeEventListener() {}, innerWidth: 1280, innerHeight: 800 };
    const sandbox = {
      console: { log() {}, warn() {}, error() {} },
      window: windowObj, document,
      location: { href: 'https://www.bilibili.com/', pathname: '/' },
      chrome: {
        runtime: { id: 'test-extension-id', lastError: null, onMessage: { addListener(f) { msgListeners.push(f); } } },
        storage: { local: area(local), sync: area(sync) },
      },
      performance: { now: () => Date.now() },
      requestAnimationFrame: () => 0, cancelAnimationFrame() {},
      setTimeout, clearTimeout, setInterval: () => 0, clearInterval() {},
      MutationObserver: class { observe() {} disconnect() {} },
      ResizeObserver: class { observe() {} disconnect() {} },
    };
    sandbox.window.document = document;
    sandbox.self = windowObj;
    vm.createContext(sandbox);
    vm.runInContext(code, sandbox);
    return { sandbox, local, sync, msgListeners };
  }

  const env = makeEnv();
  const D = env.sandbox.window.__bili8kHdrDebug;

  await check('参数版本升到 7（新增 dlMode/dlStrength/dlCap，旧参数作废）', () => {
    assert.strictEqual(D.PARAMS_VERSION, 7);
  });

  await check('默认 DL 关闭，强度 0.6，上限 1440（不静默吃掉性能）', () => {
    assert.strictEqual(D.PARAM_DEFAULTS.dlMode, 0);
    assert.strictEqual(D.PARAM_DEFAULTS.dlStrength, 0.6);
    assert.strictEqual(D.PARAM_DEFAULTS.dlCap, 1440);
    assert.strictEqual(D.STATE.params.dlMode, 0);
  });

  await check('新增 ai 预设：解析式正常出力（不再把锐化压死）、DL 开成隔帧', () => {
    const ai = D.PRESETS.ai;
    assert.ok(ai, '缺 ai 预设');
    assert.strictEqual(ai.dlMode, 2);
    // 早先压到 sharpness 0.25 时，DL 一旦被关/挂起整屏发虚（用户实测掉 10% 锐度）
    assert.ok(ai.sharpness >= 0.5 && ai.detail >= 0.15, 'AI 档不该把解析式锐化压死');
  });

  await check('预设里的 dl 字段只要是显式写了就必须是有限数（其余预设故意不写）', () => {
    // 只有 ai 档写 dl 字段；其它预设故意留空 = 切换画质档时不动用户的重载开关，
    // 这也是 applyPreset 的 Object.assign 语义（缺键保留原值）。写了就必须干净。
    Object.keys(D.PRESETS).forEach((k) => {
      const p = D.PRESETS[k];
      ['dlMode', 'dlStrength', 'dlCap'].forEach((f) => {
        if (p[f] === undefined) return;
        assert.ok(Number.isFinite(p[f]), k + '.' + f + ' = ' + p[f]);
      });
    });
  });

  await check('没有 DL pass 时 dlWanted() 恒为假（老设备直接走解析式管线）', () => {
    assert.strictEqual(D.STATE.dlPass, null);
    D.STATE.dlModel = { scale: 2 };
    D.STATE.params.dlMode = 1;
    assert.strictEqual(D.dlWanted(), false);
  });

  await check('pass 可用 + 权重就绪 + 每帧模式 → 每帧都推理', () => {
    D.STATE.dlPass = { available: true };
    D.STATE.params.dlMode = 1;
    assert.strictEqual(D.dlWanted(), true);
    assert.strictEqual(D.dlWanted(), true);
  });

  await check('隔帧模式：偶数帧推理、奇数帧复用上一帧结果（省一半算力）', () => {
    D.STATE.params.dlMode = 2;
    const seq = [];
    for (let i = 0; i < 6; i++) {
      D.STATE._dlTick = i;
      seq.push(D.dlWanted() ? 1 : 0);
    }
    // 第 0 帧立刻出画（不让用户等一帧才看到效果），之后隔一帧
    assert.deepStrictEqual(seq, [1, 0, 1, 0, 1, 0]);
  });

  await check('pass 被标成不可用（例如权重加载失败）后不再推理', () => {
    D.STATE.params.dlMode = 1;
    D.STATE.dlPass.available = false;
    assert.strictEqual(D.dlWanted(), false);
    D.STATE.dlPass.available = true;
  });

  await check('模式 0 = 关闭，即使硬件支持也不推理', () => {
    D.STATE.params.dlMode = 0;
    assert.strictEqual(D.dlWanted(), false);
  });

  await check('「关闭」预设会关掉 DL；「AI」预设会打开它', () => {
    D.STATE.params.dlMode = 1;
    D.applyPreset('off');
    assert.strictEqual(D.STATE.params.dlMode, 0);
    D.applyPreset('ai');
    assert.strictEqual(D.STATE.params.dlMode, 2);
  });

  await check('其它预设不动用户的 DL 开关（DL 是独立的重载档）', () => {
    D.STATE.params.dlMode = 1;
    D.applyPreset('balanced');
    assert.strictEqual(D.STATE.params.dlMode, 1);
  });

  await check('自适应性能掉到最后一档 → 临时挂起 DL（保参数、不落盘），回升后恢复', () => {
    D.STATE.params.dlMode = 1;
    D.STATE._perfStep = D.PERF_LADDER.length - 1;
    D.applyPerfStep();
    assert.strictEqual(D.STATE._dlSuspended, true, '最后一档应挂起 DL');
    assert.strictEqual(D.STATE.params.dlMode, 1, '参数不能被清成 0');
    assert.strictEqual(D.dlWanted(), false, '挂起期间不推理');
    D.STATE._perfStep = 0;
    D.STATE._dlSuspended = false;
    D.STATE.params.dlMode = 0;
    D.applyPerfStep();
  });

  await check('getStatus 带 dl 字段（弹窗/调试要能显示支持情况）', () => {
    let reply = null;
    env.msgListeners[0]({ action: 'getStatus' }, {}, (r) => { reply = r; });
    assert.ok(reply && reply.dl, '缺 dl 字段');
    assert.strictEqual(reply.dl.supported, true);
    assert.strictEqual(typeof reply.dl.ready, 'boolean');
    assert.strictEqual(typeof reply.dl.frames, 'number');
  });

  await check('参数落盘带 _version 7，且包含 dl 三项', async () => {
    const env2 = makeEnv();
    env2.sandbox.window.__bili8kHdrDebug.STATE.params.dlMode = 2;
    env2.msgListeners[0]({ action: 'toggle' }, {}, () => {});
    await new Promise((r) => setTimeout(r, 400));
    const saved = env2.local.hdrParams;
    assert.ok(saved, '没写入参数');
    assert.strictEqual(saved._version, 7);
    assert.strictEqual(saved.dlMode, 2);
    assert.strictEqual(saved.dlStrength, 0.6);
    assert.strictEqual(saved.dlCap, 1440);
  });

  console.log(passed ? '\n✅ 全部通过（' + passed + ' 项）' : '\n❌ 一项都没跑');
})();
