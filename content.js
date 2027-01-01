/**
 * B站8K HDR画质增强器 - 内容脚本
 * 作者：斧乃木余接
 * 
 * 技术原理：
 * - 拦截 <video> 元素，通过 WebGL 实时后处理
 * - 着色器实现：Lanczos缩放、Unsharp Mask锐化、色彩增强、HDR色调映射
 * - 支持最高8K(7680x4320)渲染目标
 */

(function () {
  'use strict';

  // ============ 幂等守卫 ============
  // 这个文件有两条注入路径：manifest 的 content_scripts，以及 background 在
  // ping 超时后调用的 chrome.scripting.executeScript。页面加载慢时两条路径会同时
  // 命中，跑出两份实例：两个 canvas 叠着渲染（互相当成"上一帧"）、两个控制面板，
  // 总开关被翻转两次等于没点。同一个扩展在同一 frame 共享 isolated world，
  // 所以用一个 window 标记就能挡住第二次注入。
  if (window.__bili8kHdrLoaded__) {
    let alive = false;
    try {
      // 旧实例还在响应就让它继续跑；它要是已经失效（扩展被重载后会这样，
      // chrome.runtime 变成 undefined），就得让新实例接管，否则插件会静默装死
      alive = typeof window.__bili8kHdrPing === 'function' && window.__bili8kHdrPing() === true;
    } catch (e) { alive = false; }
    if (alive) {
      console.log('[B站8K HDR] 已注入过，跳过本次重复注入');
      return;
    }
    console.warn('[B站8K HDR] 上一份实例已失效（扩展可能被重载过），由本次注入接管');
  }
  try {
    Object.defineProperty(window, '__bili8kHdrLoaded__', {
      value: true, configurable: true, writable: true, enumerable: false
    });
  } catch (e) {
    window.__bili8kHdrLoaded__ = true;
  }
  // 供后续注入检测本实例是否还活着
  window.__bili8kHdrPing = function () {
    try {
      return !!(chrome && chrome.runtime && chrome.runtime.id);
    } catch (e) { return false; }
  };

  // ============ 国际化辅助（依赖 i18n.js，缺失时安全回退） ============
  const _i18n = () => (typeof globalThis !== 'undefined' ? globalThis.XI18N : null);
  function _t(key, params) {
    const api = _i18n();
    return api && typeof api.t === 'function' ? api.t(key, params) : key;
  }

  // ============ 全局状态 ============
  // 参数版本：大改参数默认值时递增，旧版本存储的参数自动作废
  // v6：杜比视界从"gamma 近似"换成真 PQ 管线，新增 dvStrength，旧参数一律作废
  // v7：新增深度学习超分降噪（dlMode/dlStrength/dlCap），旧参数作废
  const PARAMS_VERSION = 7;

  // 参数存在 local 而不是 sync：
  // 拖动滑块是连续事件，250ms 防抖后仍可能到 240 次/分钟，而 storage.sync 的
  // 写入配额是 120 次/分钟（每项 8KB），超了会静默失败，参数就丢了。
  // local 没有写入频率限制，容量也更大，代价是不跨设备同步——参数本来也不适合跨设备。
  const STORE = (chrome.storage && chrome.storage.local) ? chrome.storage.local : chrome.storage.sync;

  // 自适应亮度配置（只增不减模式：偏暗时提亮，偏亮时不降低）
  const AUTO_BRIGHTNESS_TARGET = 0.50;   // 目标平均亮度（0-1），适中
  const AUTO_BRIGHTNESS_SPEED = 0.04;    // 每次统计向目标靠拢的比例
  const AUTO_BRIGHTNESS_INTERVAL = 20;    // 每20帧计算一次
  // 自动亮度只调整"基准亮度之上的偏移"，而且两头都有上限：
  // 旧版是「只增不减 + 直接改 params.brightness 到 0.25」，遇到暗场面会一路顶到上限
  // 并写进存储，之后再看正常/明亮的画面就一片过曝（画质修复档尤其明显）。
  const AUTO_BRIGHTNESS_UP = 0.10;       // 最多比基准亮 0.10
  const AUTO_BRIGHTNESS_DOWN = -0.06;    // 最多比基准暗 0.06
  const AUTO_BRIGHTNESS_DEADBAND = 0.03; // 与目标差小于这个值就不动，避免来回抖

  // 杜比视界动态元数据（逐场景峰值）配置
  const DV_PEAK_PERCENTILE = 0.995;      // 用 99.5% 分位当峰值，避开孤立高光点
  const DV_PEAK_MIN_NITS = 120;          // 低于这个值等于没有 HDR 余量
  const DV_PEAK_MAX_NITS = 1000;         // 高于这个值压缩区间太长，中间调会发脏
  const DV_SOURCE_HEADROOM = 4.0;        // 假设 8bit SDR 源是被压下来的 ~400nit 母版
  const DV_SCENE_CUT_THRESHOLD = 0.28;   // 直方图差异超过它 → 判定为镜头切换
  const DV_FOLLOW_SMOOTH = 0.12;         // 同一镜头内的峰值跟随速度（慢跟随）
  const DV_FOLLOW_CUT = 1.0;             // 切镜头时直接跳过去

  // ============ 默认参数与预设 ============
  const PARAM_DEFAULTS = {
    sharpness: 0.6, contrast: 0.04, saturation: 0.05, brightness: 0.02,
    hdrStrength: 0, denoise: 0.2, repair: 0.35, detail: 0.12, dither: 1,
    deblock: 0.45, temporal: 0.22, dvMode: 0,
    renderScale: 1.0, vibrance: 0.08, toneCurve: 0.03,
    // 动态色阶：用画面直方图估黑白点做色阶拉伸，专治低码率片源发灰
    dynLevels: 1,
    // 自适应性能：掉帧时自动降分辨率/关修复 pass，避免低端机卡成幻灯片
    autoPerf: 1,
    // 杜比视界（PQ 管线）强度：0=关，1=满。dvMode 是总开关，这个是"做多浓"
    dvStrength: 0.85,
    // 深度学习逐帧超分降噪：
    //   dlMode 0=关 1=每帧推理 2=隔帧推理（省一半算力，影视内容几乎看不出差别）
    //   dlStrength 残差强度：网络只输出"该补的细节 + 该去的噪点"，0.6 是保守值；
    //     调高纹理更硬，但也会把压缩噪点当成细节一起放大
    //   dlCap 推理分辨率上限（像素宽）：超过它先按比例缩，再交给主 pass 放大
    dlMode: 0, dlStrength: 0.6, dlCap: 1440
  };

  // 预设：控制面板和商店弹窗共用同一份，避免两处各写一份导致漂移。
  // 「修复」档刻意保持色彩中性（对比度/饱和/亮度/色调全 0），只做去块/降噪/锐化，
  // 否则蓝底会变青、肤色会发白——用户要的是"修好"，不是"重新调色"。
  const PRESETS = {
    off:      { sharpness: 0,    contrast: 0,    saturation: 0,    vibrance: 0,    brightness: 0,    hdrStrength: 0,    toneCurve: 0,    denoise: 0,    repair: 0,    detail: 0,    dither: 0, deblock: 0,    temporal: 0,    dvMode: 0, dvStrength: 0,    renderScale: 1 },
    repair:   { sharpness: 0.30, contrast: 0,    saturation: 0,    vibrance: 0,    brightness: 0,    hdrStrength: 0,    toneCurve: 0,    denoise: 0.30, repair: 0.70, detail: 0.12, dither: 1, deblock: 0.75, temporal: 0.26, dvMode: 0, dvStrength: 0,    renderScale: 1.0 },
    balanced: { sharpness: 0.60, contrast: 0.04, saturation: 0.05, vibrance: 0.08, brightness: 0.02, hdrStrength: 0,    toneCurve: 0.03, denoise: 0.20, repair: 0.35, detail: 0.12, dither: 1, deblock: 0.45, temporal: 0.22, dvMode: 0, dvStrength: 0,    renderScale: 1.0 },
    cinema:   { sharpness: 0.40, contrast: 0.10, saturation: 0.12, vibrance: 0.18, brightness: 0.03, hdrStrength: 0.15, toneCurve: 0.06, denoise: 0.15, repair: 0.30, detail: 0.10, dither: 1, deblock: 0.35, temporal: 0.24, dvMode: 0, dvStrength: 0,    renderScale: 1.0 },
    hdr:      { sharpness: 0.55, contrast: 0.10, saturation: 0.14, vibrance: 0.20, brightness: 0.02, hdrStrength: 0.55, toneCurve: 0.06, denoise: 0.15, repair: 0.30, detail: 0.12, dither: 1, deblock: 0.40, temporal: 0.24, dvMode: 1, dvStrength: 0.75, renderScale: 1.0 },
    // 杜比视界档：对比度交给 PQ 管线（着色器里 ⑦ 那段），所以这里的
    // contrast/亮度都压到很低，否则「S 曲线 + PQ 域 S 曲线」叠两遍会把暗部压死。
    dolby:    { sharpness: 0.45, contrast: 0.02, saturation: 0.10, vibrance: 0.24, brightness: 0.0,  hdrStrength: 0.20, toneCurve: 0.02, denoise: 0.12, repair: 0.26, detail: 0.10, dither: 1, deblock: 0.32, temporal: 0.22, dvMode: 1, dvStrength: 1.0,  renderScale: 1.0 },
    extreme:  { sharpness: 0.70, contrast: 0.12, saturation: 0.14, vibrance: 0.20, brightness: 0.03, hdrStrength: 0.10, toneCurve: 0.08, denoise: 0.08, repair: 0.25, detail: 0.16, dither: 1, deblock: 0.30, temporal: 0.18, dvMode: 0, dvStrength: 0,    renderScale: 2.5 },
    // AI 档：解析式锐化/降噪压到很低，细节与噪点交给卷积网络。
    // 两套都开满会互相打架——网络刚修好的边缘又会被 unsharp 二次过冲。
    ai:       { sharpness: 0.55, contrast: 0.06, saturation: 0.10, vibrance: 0.16, brightness: 0.02, hdrStrength: 0.15, toneCurve: 0.04, denoise: 0.12, repair: 0.25, detail: 0.18, dither: 1, deblock: 0.30, temporal: 0.12, dvMode: 0, dvStrength: 0,    renderScale: 1.0, dlMode: 2, dlStrength: 0.6, dlCap: 1440 }
  };

  const STATE = {
    enabled: true,
    video: null,
    canvas: null,
    gl: null,
    program: null,
    programRepair: null,       // 修复 pass（去块/降噪/时域）
    dlPass: null,              // 深度学习超分降噪 pass（WebGL2 + 浮点目标，见 dl/dl-pass.js）
    _dlSuspended: false,       // 性能吃紧时的临时挂起（不改参数、不落盘，性能回升自动恢复）
    dlModel: null,             // 上传到 GPU 的权重集合
    dlTarget: null,            // DL 输出目标（RGBA8，尺寸 = 本次推理分辨率）
    _dlTargetW: 0,
    _dlTargetH: 0,
    _dlTick: 0,                // 帧计数，隔帧模式靠它的奇偶决定要不要推理
    _dlFrames: 0,              // 成功推理过的帧数（状态面板/日志用）
    quadBuffer: null,
    targetA: null,             // 修复 pass 的 ping-pong 目标
    targetB: null,
    lastWritten: null,         // 上一帧写的是 A 还是 B
    _repairFrames: 0,
    _dvExposure: 1.0,          // HDR 动态曝光（由实测亮度平滑得到）
    _dvPeakNits: 160,          // 动态元数据：本场景峰值亮度(nit)，由直方图 99.5% 分位换算
    _dvHistPrev: null,         // 上一帧直方图，用来做场景切换检测
    _dvSceneCut: false,        // 本帧是否判定为镜头切换
    _dvSource: { available: false, qn: null, source: null, checked: false, active: false },
    _dvSwitchToken: 0,
    // rVFC：真实新解码帧的序号；低帧率片源在被 60Hz 的 rAF 反复重跑时据此跳过上传与绘制
    _rvfcVideo: null,
    _rvfcHandle: null,
    _rvfcActive: false,
    _rvfcSeq: 0,
    _renderedSeq: -1,         // 切换令牌：连续点两次时以最后一次为准
    _toastEl: null,
    _toastTimer: null,
    _lastVideoW: 0,
    _lastVideoH: 0,
    texture: null,
    animationId: null,
    panel: null,
    danmakuColor: null,       // 弹幕自定义颜色（null=原始颜色）
    colorPickerActive: false, // 取色器是否激活
    forceWhite: false,        // 调试：强制输出纯白，测试canvas覆盖
    autoBrightness: true,      // 自适应亮度开关
    _frameCount: 0,            // 帧计数器
    // 需要在 SPA 切换视频时统一回收的句柄：
    // 不回收的话监听器 / 定时器 / WebGL 上下文会随着切换视频不断累积
    _panelTimer: null,
    _resizeObserver: null,
    _dmObserver: null,
    _fullscreenHandler: null,
    _panelKeyHandler: null,
    _measuredBrightness: 0.5,  // 实测平均亮度
    _brightnessBase: 0.12,     // 预设 / 亮度滑块给的基准亮度
    _autoOffset: 0,            // 自动亮度在基准之上的偏移（AUTO_BRIGHTNESS_DOWN ~ UP）
    _version: PARAMS_VERSION,  // 参数版本号，用于废弃旧存储
    // 动态色阶（直方图黑白点），由低分辨率采样平滑得到
    _blackPoint: 0.0,
    _whitePoint: 1.0,
    // 自适应性能
    _perfStep: 0,
    _perfScale: 1.0,
    _perfNoRepair: false,
    _perfLastTs: 0,
    _perfAcc: 0,
    _perfCount: 0,
    _perfBadWindows: 0,
    _perfGoodWindows: 0,
    // 暂停时跳过重绘：只在"暂停帧且画面/参数都没变"时省掉 GPU 开销
    _dirty: true,
    _lastDrawnTime: -1,
    _injectRetries: 0,
    params: Object.assign({}, PARAM_DEFAULTS)
  };

  // 自适应性能梯子：先降内部渲染分辨率，不够再关掉最贵的修复 pass
  const PERF_LADDER = [
    { scale: 1.00, repair: true },
    { scale: 0.85, repair: true },
    { scale: 0.75, repair: true },
    { scale: 0.75, repair: false }
  ];

  // ============ WebGL 着色器 ============
  const VERTEX_SHADER = `
    attribute vec2 a_position;
    attribute vec2 a_texCoord;
    varying vec2 v_texCoord;
    uniform float u_videoAspect;   // 视频原始宽高比
    uniform vec2 u_resolution;     // canvas绘图缓冲区尺寸
    void main() {
      gl_Position = vec4(a_position, 0.0, 1.0);
      // 调整纹理坐标，模拟 object-fit: contain（保持视频比例，多余区域留黑）
      // 注意这里是"除以内容占比"而不是乘：比如 4:3 的视频放进 16:9 的画布，
      // 内容只占宽度 75%，那么画布最左侧 12.5% 的像素要取到 uv.x < 0 的位置，
      // 由片元着色器涂黑；如果乘 0.75，uv 始终落在 [0,1] 内，等于把源画面
      // 中间 75% 横向拉伸铺满整个画布——就是"视频被强制拉伸"。
      float canvasAspect = u_resolution.x / u_resolution.y;
      vec2 adjustedUV = a_texCoord;
      if (u_videoAspect > canvasAspect) {
        // 视频更宽，上下留黑边
        float s = canvasAspect / u_videoAspect;
        adjustedUV.y = 0.5 + (a_texCoord.y - 0.5) / s;
      } else {
        // 视频更高，左右留黑边
        float s = u_videoAspect / canvasAspect;
        adjustedUV.x = 0.5 + (a_texCoord.x - 0.5) / s;
      }
      v_texCoord = adjustedUV;
    }
  `;

  const FRAGMENT_SHADER = `
    precision highp float;
    varying vec2 v_texCoord;
    uniform sampler2D u_texture;
    uniform vec2 u_resolution;
    uniform vec2 u_texelSize;
    uniform vec2 u_srcSize;       // 视频源尺寸（像素），用于计算小数相位
    uniform float u_sharpness;
    uniform float u_contrast;
    uniform float u_saturation;
    uniform float u_brightness;
    uniform float u_hdrStrength;
    uniform float u_denoise;
    uniform float u_vibrance;
    uniform float u_toneCurve;
    uniform float u_repair;       // 修复强度：保边降噪 / 去块
    uniform float u_detail;       // 细节增强：中间调局部对比
    uniform float u_dither;       // 去色带抖动（0/1）
    uniform sampler2D u_dlTex;    // 网络残差（0.5 = 零残差）
    uniform float u_dlOn;         // 1 = 把残差叠加到解析式结果上
    uniform float u_dlStrength;
    uniform float u_dlFlip;       // 残差纹理是 FBO 产物，Y 方向与视频纹理相反
    uniform vec2 u_dlSize;        // 残差纹理尺寸（用于边缘淡出）
    uniform float u_dlMeanOn;     // 残差直流分量是否可用
    uniform float u_dvMode;       // 杜比视界 PQ 管线（0/1，>0.5 走 PQ 而不是老式 gamma 近似）
    uniform float u_dvExposure;   // 动态曝光系数（按画面平均亮度平滑得到）
    uniform float u_dvStrength;   // PQ 管线强度 0~1
    uniform float u_dvPeakNits;   // 动态元数据：本场景实测峰值亮度(nit)
    uniform float u_dvRolloff;    // 高光压缩起点/上限比例
    uniform float u_dvGamut;      // 色域扩展量（Rec.2020 余量）
    uniform float u_dvContrast;   // PQ 域感知对比量
    uniform float u_forceWhite;   // 调试：1=输出纯白，测试canvas是否覆盖
    uniform float u_blackPoint;   // 动态色阶：黑点（直方图 1.5% 分位）
    uniform float u_whitePoint;   // 动态色阶：白点（直方图 98% 分位）
    uniform float u_levels;       // 动态色阶强度（0=关闭）
    uniform float u_flipY;        // 修复 pass 的 FBO 纹理 Y 反向（1=翻转）

    float luma(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }

    // ---- ST.2084 (PQ) 传输函数 ----
    // 杜比视界用的就是这条曲线：把 0.0001 ~ 10000 nit 的绝对亮度压进 0~1 的信号，
    // 常数取自 SMPTE ST 2084 原文（m1=0.1593017578125, m2=78.84375,
    // c1=0.8359375, c2=18.8515625, c3=18.6875）。
    // 老版本用 pow(x,2.2) + Reinhard 冒充 HDR，等于完全没碰这条曲线。
    float pqEncode(float nits) {
      float y = max(nits, 0.0) / 10000.0;
      float ym = pow(y, 0.1593017578125);
      return pow((0.8359375 + 18.8515625 * ym) / (1.0 + 18.6875 * ym), 78.84375);
    }
    float pqDecode(float sig) {
      float y = pow(clamp(sig, 0.0, 1.0), 1.0 / 78.84375);
      float num = max(y - 0.8359375, 0.0);
      float den = 18.8515625 - 18.6875 * y;
      return 10000.0 * pow(num / max(den, 0.00001), 1.0 / 0.1593017578125);
    }

    // 高光肩部：knee 以上用渐近曲线压向 1.0，保持单调且不硬切成纯白
    float softKnee(float c, float knee) {
      if (c <= knee) return c;
      float d = c - knee;
      return knee + (1.0 - knee) * (d / (d + (1.0 - knee)));
    }

    // 色调曲线：暗部幂函数提亮、高光肩部压缩，两段用 smoothstep 连续过渡。
    // 旧版按 <0.32 / <0.68 / >0.72 分三段，边界处会跳变，暗部会出现一条可见台阶。
    float toneCurveY(float y, float amount) {
      float v = clamp(y, 0.0, 1.0);
      float lifted = pow(v, 0.85);
      float shoulder = 1.0 - (1.0 - v) * 0.72;
      float t = smoothstep(0.55, 0.95, v);
      return mix(v, mix(lifted, shoulder, t), clamp(amount, 0.0, 1.0));
    }

    // Lanczos(a=2) 插值核
    float lanczos2(float x) {
      x = abs(x);
      if (x < 0.0001) return 1.0;
      if (x >= 2.0) return 0.0;
      float px = 3.14159265359 * x;
      return (sin(px) / px) * (sin(px * 0.5) / (px * 0.5));
    }

    // 三角分布抖动噪声：打散 8bit 输出的色带
    float hash12(vec2 p) {
      vec3 p3 = fract(vec3(p.xyx) * 0.1031);
      p3 += dot(p3, p3.yzx + 33.33);
      return fract((p3.x + p3.y) * p3.z);
    }

    void main() {
      // 0. 修复 pass 写进 FBO 后，纹理在 Y 方向是反的（帧缓冲原点在左下，
      //    视频纹理原点在左上），不翻回来画面就上下颠倒——「开画质修复后视频转 180 度」。
      vec2 uv = v_texCoord;
      if (u_flipY > 0.5) uv.y = 1.0 - uv.y;

      // 黑边检测：纹理坐标超出[0,1]时返回纯黑（模拟 object-fit 的黑边）
      if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) {
        gl_FragColor = vec4(0.0, 0.0, 0.0, 1.0);
        return;
      }

      vec3 center = texture2D(u_texture, uv).rgb;
      float lc = luma(center);

      // 边缘保留强度：修复/降噪越大，跨边缘的邻居权重越低
      // 这是"去块/去噪不糊边"的关键：平坦区做平均，边缘两侧互不污染
      float edgeK = 1.5 + 9.0 * max(u_denoise, u_repair);

      // 采样点落在源纹理上的位置（以"纹素中心为整数"的坐标系），
      // 并用小数部分算权重：Lanczos 核在整数偏移上恒为 0，
      // 只有按小数相位取权重才是真正的 Lanczos，否则退化成双线性。
      vec2 srcPos = uv * u_srcSize - 0.5;
      vec2 basePos = floor(srcPos);
      vec2 f = srcPos - basePos;

      vec3 sum = vec3(0.0);
      float wsum = 0.0;
      vec3 mn = center;
      vec3 mx = center;
      vec3 crossSum = vec3(0.0);

      // 4x4 Lanczos：一次采样同时完成"高质量放大"和"保边滤波"
      for (int y = -1; y <= 2; y++) {
        for (int x = -1; x <= 2; x++) {
          vec2 sampleUV = (basePos + vec2(float(x), float(y)) + 0.5) * u_texelSize;
          vec3 s = texture2D(u_texture, sampleUV).rgb;
          float w = lanczos2(f.x - float(x)) * lanczos2(f.y - float(y));
          float wb = exp(-abs(luma(s) - lc) * edgeK);
          sum += s * w * wb;
          wsum += w * wb;
          mn = min(mn, s);
          mx = max(mx, s);
          if ((x == 0 && (y == -1 || y == 1)) || (y == 0 && (x == -1 || x == 1))) {
            crossSum += s;
          }
        }
      }

      // wsum 异常（负瓣抵消）时退回中心采样，避免整块画面被放大成噪点
      vec3 up = wsum > 0.01 ? (sum / wsum) : center;
      vec3 hp = up - crossSum * 0.25;   // 高频细节 = 放大结果 - 邻域均值

      // 1. 细节增强：只作用于中间调，避免把暗部噪点一起放大
      float midMask = smoothstep(0.04, 0.30, lc) * (1.0 - smoothstep(0.70, 0.98, lc));
      up += clamp(hp, -0.2, 0.2) * (u_detail * 1.8) * midMask;

      // 2. 对比度自适应锐化（CAS 思路）：
      //    局部反差越大收敛越多，正好压在 B 站低码率最容易出白边的地方
      float contrastRange = clamp(luma(mx) - luma(mn), 0.0, 1.0);
      float casAmount = u_sharpness * (1.0 - clamp(contrastRange * 2.5, 0.0, 0.85));
      up += clamp(hp, -0.12, 0.12) * casAmount * 2.2;

      vec3 color = clamp(up, 0.0, 1.0);

      // 2.5 动态色阶：把实测的黑点/白点拉满。
      //     低码率片源常见"黑不下去、亮不起来"的灰雾感，这一步比提高对比度更有效，
      //     而且不会像线性对比度那样把高光推过 1.0 硬切成纯白。
      if (u_levels > 0.001) {
        vec3 lv = clamp((color - u_blackPoint) / max(u_whitePoint - u_blackPoint, 0.05), 0.0, 1.0);
        color = mix(color, lv, u_levels);
      }

      // 3. 对比度：smoothstep 型 S 曲线，端点仍固定在 0 / 1。
      //    线性拉伸会把 0.9 以上推到 1.0 以外再被硬切，这里不会。
      vec3 sCurve = clamp(color, 0.0, 1.0);
      sCurve = sCurve * sCurve * (3.0 - 2.0 * sCurve);
      color = mix(clamp(color, 0.0, 1.0), sCurve, clamp(u_contrast * 1.8, 0.0, 1.0));

      // 4. 饱和度
      float l = luma(color);
      color = mix(vec3(l), color, 1.0 + u_saturation);

      // 5. 自然饱和度：低饱和区域多给，已经很艳的地方少给
      {
        float lv = luma(color);
        float mx3 = max(color.r, max(color.g, color.b));
        float mn3 = min(color.r, min(color.g, color.b));
        float sat = (mx3 - mn3) / max(mx3, 0.001);
        color = mix(vec3(lv), color, 1.0 + u_vibrance * (1.0 - sat) * 0.5);
      }

      // 6. 色调曲线：暗部提亮 + 高光压缩（连续曲线，按亮度比例缩放避免偏色）
      if (u_toneCurve > 0.01) {
        float y = luma(color);
        float ny = toneCurveY(y, u_toneCurve);
        color *= ny / max(y, 0.0001);
        color = clamp(color, 0.0, 1.0);
      }

      // 7. HDR 色调映射（ACES 近似 + 高光恢复）
      if (u_hdrStrength > 0.01) {
        float a = 2.51;
        float b = 0.03;
        float c = 2.43;
        float d = 0.59;
        float e = 0.14;
        vec3 aces = clamp((color * (a * color + b)) / (color * (c * color + d) + e), 0.0, 1.0);
        aces = clamp(aces * 1.3, 0.0, 1.0);
        color = mix(color, aces, u_hdrStrength);
      }

      // 7.5 杜比视界（PQ / ST.2084）管线
      //     旧版这里是 pow(2.2) + Reinhard 近似——那只是"看着像 HDR"，和杜比视界
      //     没有任何数学关系。现在走的是真的 PQ 链路：
      //     ① BT.1886 反 EOTF（display gamma 2.4）还原场景线性
      //     ② 以 SDR 100nit 参考白为锚点换算成绝对亮度（nit）
      //     ③ 用逐帧动态元数据（实测峰值 u_dvPeakNits）决定高光从哪里开始压：
      //        只压 knee 以上的高光，中间调原样通过——这正是"动态"相对
      //        "一张固定对比度曲线"的价值。峰值高的镜头压得多，峰值低的几乎不动。
      //     ④ Rec.2020 余量内的受控色域扩展；越界时整体缩放而不是逐通道剪切，
      //        否则高饱和红/青会直接剪成纯色块、色相乱飞。
      //     ⑤ 回显示 gamma，再在 PQ 域做一次 S 曲线：PQ 把码值更多分给暗部，
      //        所以这一步是"暗部层次变细 + 高光更亮"，和线性域拉对比度
      //        （暗部发脏、高光切白）是两回事。
      if (u_dvMode > 0.5) {
        float S = clamp(u_dvStrength, 0.0, 1.0);
        // 场景峰值，单位"倍 SDR 参考白"：1.2 = 120nit（几乎没余量），10 = 1000nit
        float peakN = clamp(u_dvPeakNits / 100.0, 1.2, 10.0);
        vec3 lin = pow(clamp(color, 0.0, 1.0), vec3(2.4));

        // ② 中间调抬升。峰值越高 = 这个镜头的高光余量越大 = 观感越亮。
        //    用 pow(peakN, 0.12) 而不是线性系数：1000nit 片源只抬 32%，
        //    120nit 的暗场几乎不动，否则暗场会被抬成一层灰雾。
        float gain = pow(peakN, 0.12 * S) * u_dvExposure;
        vec3 nits = lin * 100.0 * gain;

        // ③ 限斜率高光肩。肩点压在显示参考白之下，斜率随峰值下降：
        //    峰值高的镜头亮部面积大，压得狠一点才能把层次分开；
        //    峰值低的镜头几乎线性通过，等于不改动。
        float knee = 80.0 + 14.0 * clamp(u_dvRolloff, 0.0, 1.0);
        float slope = 1.0 - 0.55 * clamp((peakN - 1.2) / 8.8, 0.0, 1.0) * S;
        float cap = max(100.0 - knee, 4.0);
        vec3 over = max(nits - vec3(knee), 0.0);
        // 有理软肩：过 knee 后斜率由 slope 平滑衰减，输出上界 = 100nit，单调不反转
        vec3 mapped = min(nits, vec3(knee)) + over * slope / (1.0 + over * slope / cap);

        // ④ 色域扩展 + 等比例软切（保持色相）
        float l0 = luma(mapped);
        vec3 wide = mix(vec3(l0), mapped, 1.0 + u_dvGamut * 1.4);
        float mx = max(max(wide.r, wide.g), wide.b);
        wide *= min(1.0, 100.0 / max(mx, 0.0001));

        // ⑤ 回显示 gamma（100nit 参考白 = 1.0）
        vec3 enc = pow(clamp(wide / 100.0, 0.0, 1.0), vec3(1.0 / 2.4));

        // ⑥ PQ 域感知对比：枢轴放在 SDR 参考白（pqEncode(100nit) ≈ 0.508）上，
        //    白点钉住不动，两端向外展开——显示空间直接拉对比度会把高光切白，
        //    而 PQ 域里白点以上的空间还很长，不会一压就成纯白。
        //    注意显示值 → nit 必须走 pow(y, 2.4)，直接用 y*100 会把 18% 灰当成
        //    50nit（实际是 19nit），对比量挂错位置，中间调会被压掉一截。
        float y0 = max(luma(enc), 0.0001);
        float pivot = pqEncode(100.0);
        float sig = pqEncode(100.0 * pow(y0, 2.4));
        sig = clamp(pivot + (sig - pivot) * (1.0 + 0.30 * clamp(u_dvContrast, 0.0, 1.0)), 0.0, 1.0);
        float y1 = pow(max(pqDecode(sig), 0.0) / 100.0, 1.0 / 2.4);
        // 比例夹在 0.65~1.9：暗部 y0 接近 0 时比例会掉到 0，
        // 不夹的话 SDR 片源的暗场量化噪声会被整块压死（实测平均亮度掉 10 级）
        enc *= clamp(y1 / y0, 0.65, 1.9);

        color = mix(color, clamp(enc, 0.0, 1.0), S);
      }

      // 8. 温和 gamma：已移除。
      //    以前的 pow(1/1.15) 是无条件的整体提亮（0.5 → 0.55），和亮度参数叠加后
      //    蓝底这类高饱和色被推到接近纯白，看起来就成了"蓝底变青、肤色发白"。
      //    现在只由参数（brightness / toneCurve）决定要不要提亮。

      // 9. 亮度：只在显示空间加一次。
      //     旧版在色调曲线前、曲线后各加一次 u_brightness，实测黑位被抬到 78/255，
      //     190 以上共有 77 个亮度档直接切平成纯白（详见 CHANGELOG 实测数据）。
      color += u_brightness * 0.7;

      // 10. 高光肩部：0.92 以上平滑压缩，保层次而不是硬切
      color = vec3(
        softKnee(color.r, 0.92),
        softKnee(color.g, 0.92),
        softKnee(color.b, 0.92)
      );

      // 11. 去色带抖动：三角分布噪声，只影响 8bit 量化，不改变整体亮度
      if (u_dither > 0.5) {
        float n1 = hash12(gl_FragCoord.xy) - 0.5;
        float n2 = hash12(gl_FragCoord.xy + 17.0) - 0.5;
        color += (n1 + n2) * (1.6 / 255.0);
      }

      // 11.5 深度学习残差：加在解析式结果之上，而不是替换整条链路。
      //     早先的写法是「网络输出（bicubic 基线 + 残差）当新源」交给这一段，
      //     等于在已经被重采样过的图上做 Lanczos+锐化——同一帧实测锐度掉 10%，
      //     也就是用户看到「点了 AI 超分整屏发虚」。现在网络只给增量，
      //     采样与锐化仍然直接作用在原始视频像素上。
      if (u_dlOn > 0.5) {
        vec2 dlUV = v_texCoord;
        if (u_dlFlip > 0.5) dlUV.y = 1.0 - dlUV.y;
        vec3 d = texture2D(u_dlTex, dlUV).rgb * 2.0 - 1.0;
        // v1.6.4：残差纹理最外圈是补边像素（bicubic clamp 出来的重复像素，网络在上面会振铃），
        // 直接叠加会在画面四周留一圈极淡的亮/暗线——用户看到的「浅浅的线框」。
        // 只在外沿 2 个纹素内把残差淡出到 0，画面主体完全不受影响。
        vec2 edgeDist = min(dlUV, 1.0 - dlUV) * u_dlSize;
        // 淡出宽度取 halo（8 纹素）：补边污染带正好这么宽（实测亮线出现在源像素 640-8 处）
        float dlFade = smoothstep(0.0, 8.0, min(edgeDist.x, edgeDist.y));
        // v1.6.5：残差带近似常数的直流分量（实测整屏压暗约 2%），整屏压暗后画面边界
        // 与周围黑边形成明暗分界，看起来就是「一圈浅浅的线框」。用 mipmap 顶层取均值扣掉。
        if (u_dlMeanOn > 0.5) {
          vec3 dc = texture2D(u_dlTex, vec2(0.5), 16.0).rgb * 2.0 - 1.0;
          d -= dc;
        }
        color = clamp(color + d * u_dlStrength * 0.5 * dlFade, 0.0, 1.0);
      }

      // 调试：强制纯白（测试canvas是否真正覆盖视频）
      if (u_forceWhite > 0.5) {
        color = vec3(1.0, 1.0, 1.0);
      }

      gl_FragColor = clamp(vec4(color, 1.0), 0.0, 1.0);
    }
  `;

  // 修复 pass：半分辨率/源分辨率下的去块 + 保边降噪 + 时域累积
  const REPAIR_SHADER = `
    precision highp float;
    varying vec2 v_texCoord;
    uniform sampler2D u_texture;
    uniform sampler2D u_prev;
    uniform vec2 u_srcSize;
    uniform vec2 u_srcTexel;
    uniform float u_repair;
    uniform float u_denoise;
    uniform float u_deblock;
    uniform float u_temporal;
    uniform float u_hasPrev;

    float luma(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }

    // 到最近 8 像素块边界的距离（单位：纹素）。0 = 正好落在块边界上
    float blockDist(float coord) {
      float m = fract(coord / 8.0 + 0.5) - 0.5;
      return abs(m) * 8.0;
    }

    vec3 blockFix(vec3 c, vec2 uv, vec2 srcPos) {
      vec3 outc = c;
      // 竖直块边界：跨边界做 1D 平滑，但阶跃很大的（真实边缘）不动
      float dx = blockDist(srcPos.x);
      if (dx < 1.0) {
        vec3 l = texture2D(u_texture, uv - vec2(1.5, 0.0) * u_srcTexel).rgb;
        vec3 r = texture2D(u_texture, uv + vec2(1.5, 0.0) * u_srcTexel).rgb;
        float stepSize = abs(luma(l) - luma(r));
        float w = (1.0 - dx) * u_deblock * (1.0 - smoothstep(0.06, 0.20, stepSize));
        outc = mix(outc, (l + r) * 0.5, clamp(w, 0.0, 0.85));
      }
      // 水平块边界
      float dy = blockDist(srcPos.y);
      if (dy < 1.0) {
        vec3 t = texture2D(u_texture, uv - vec2(0.0, 1.5) * u_srcTexel).rgb;
        vec3 b = texture2D(u_texture, uv + vec2(0.0, 1.5) * u_srcTexel).rgb;
        float stepSize2 = abs(luma(t) - luma(b));
        float w2 = (1.0 - dy) * u_deblock * (1.0 - smoothstep(0.06, 0.20, stepSize2));
        outc = mix(outc, (t + b) * 0.5, clamp(w2, 0.0, 0.85));
      }
      return outc;
    }

    // 9 抽头双边滤波：只对亮度接近的邻居取平均，边缘两侧互不污染
    vec3 bilateral(vec2 uv, vec3 center, float k) {
      vec3 sum = center;
      float wsum = 1.0;
      float lc = luma(center);
      for (int y = -1; y <= 1; y++) {
        for (int x = -1; x <= 1; x++) {
          if (x == 0 && y == 0) continue;
          vec3 s = texture2D(u_texture, uv + vec2(float(x), float(y)) * u_srcTexel).rgb;
          float w = exp(-abs(luma(s) - lc) * k);
          sum += s * w;
          wsum += w;
        }
      }
      return sum / wsum;
    }

    // 块匹配运动估计（两段式）：
    //   1) 在 ±1 像素的 9 个候选位移上，用中心像素亮度粗筛
    //   2) 在最优位移上用十字 4 邻居复核，避免单像素噪声造成假匹配
    // 为什么窗口只有 ±1：60fps 相邻两帧的平移量极少超过 1 像素，
    // 更大位移属于镜头切换/快速运动，那种情况下本来就应该放弃时域累积。
    // 返回最佳位移，sadOut = 平均亮度绝对差（越大说明没找到可信匹配）。
    vec2 motionEstimate(vec2 uv, float curL, out float sadOut) {
      vec2 bestOff = vec2(0.0);
      float best = 1e9;
      for (int oy = -1; oy <= 1; oy++) {
        for (int ox = -1; ox <= 1; ox++) {
          vec2 off = vec2(float(ox), float(oy));
          float d = abs(curL - luma(texture2D(u_prev, uv + off * u_srcTexel).rgb));
          if (d < best) { best = d; bestOff = off; }
        }
      }
      // 十字 4 邻居复核（手写展开，避免依赖数组索引的写法差异）
      float sadSum = abs(curL - luma(texture2D(u_prev, uv + bestOff * u_srcTexel).rgb));
      sadSum += abs(luma(texture2D(u_texture, uv + vec2(u_srcTexel.x, 0.0)).rgb)
                  - luma(texture2D(u_prev, uv + bestOff * u_srcTexel + vec2(u_srcTexel.x, 0.0)).rgb));
      sadSum += abs(luma(texture2D(u_texture, uv - vec2(u_srcTexel.x, 0.0)).rgb)
                  - luma(texture2D(u_prev, uv + bestOff * u_srcTexel - vec2(u_srcTexel.x, 0.0)).rgb));
      sadSum += abs(luma(texture2D(u_texture, uv + vec2(0.0, u_srcTexel.y)).rgb)
                  - luma(texture2D(u_prev, uv + bestOff * u_srcTexel + vec2(0.0, u_srcTexel.y)).rgb));
      sadSum += abs(luma(texture2D(u_texture, uv - vec2(0.0, u_srcTexel.y)).rgb)
                  - luma(texture2D(u_prev, uv + bestOff * u_srcTexel - vec2(0.0, u_srcTexel.y)).rgb));
      sadOut = sadSum / 5.0;
      return bestOff;
    }

    void main() {
      vec2 uv = v_texCoord;
      vec2 srcPos = uv * u_srcSize;
      vec3 c = texture2D(u_texture, uv).rgb;

      // 1. 8x8 去块（压缩块效应在 8 像素网格上）
      vec3 fixedC = u_deblock > 0.001 ? blockFix(c, uv, srcPos) : c;

      // 2. 保边空域降噪
      float k = 4.0 + 12.0 * max(u_repair, u_denoise);
      vec3 spatial = bilateral(uv, fixedC, k);
      vec3 outc = mix(fixedC, spatial, clamp(u_repair + u_denoise * 0.5, 0.0, 1.0));

      // 3. 带运动补偿的时域累积：
      //    先给上一帧找出最佳位移，再按匹配误差决定累积强度。
      //    旧版直接用"当前像素 vs 上一帧同一位置"的亮度差当运动判据，
      //    噪点会被当成运动 → 越噪越不累积；物体平移 1 像素也会被判成运动 → 拖影。
      //    块匹配同时解决了这两个问题：噪点匹配误差小仍然累积，平移则跟着位移取样本。
      //    这里的 prev 是"上一帧的累积结果"，也就是反馈回路：一帧 30% 以上的权重
      //    会让移动物体的旧位置连续衰减好几帧，肉眼就是"很浅的残影"。
      //    所以历史只能"往回收一点"，不能把上一帧的内容整块印过来：
      //    |prev - cur| 超过 lim 的那部分直接丢掉，只有 lim 以内的差异（噪点量级）
      //    才参与平均。lim 随运动量收紧，运动越明确允许的修正越小。
      if (u_hasPrev > 0.5 && u_temporal > 0.001) {
        float sad = 0.0;
        vec2 off = motionEstimate(uv, luma(outc), sad);
        vec3 prev = texture2D(u_prev, uv + off * u_srcTexel).rgb;
        float motion = smoothstep(0.004, 0.045, sad);
        float w = u_temporal * (1.0 - motion) * 0.9;
        float lim = mix(0.040, 0.005, motion) * (0.35 + 0.65 * u_temporal);
        vec3 delta = clamp(prev - outc, vec3(-lim), vec3(lim));
        outc = clamp(outc + delta * clamp(w, 0.0, 0.85), 0.0, 1.0);
      }

      gl_FragColor = vec4(clamp(outc, 0.0, 1.0), 1.0);
    }
  `;



  // ============ WebGL 初始化 ============
  function compileShader(gl, type, source) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      console.error('[B站8K HDR] 着色器编译失败:', gl.getShaderInfoLog(shader));
      return null;
    }
    return shader;
  }

  function createProgram(gl, vsSource, fsSource, label) {
    const vs = compileShader(gl, gl.VERTEX_SHADER, vsSource);
    const fs = compileShader(gl, gl.FRAGMENT_SHADER, fsSource);
    if (!vs || !fs) return null;
    const program = gl.createProgram();
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      console.error('[B站8K HDR] ' + label + ' 链接失败:', gl.getProgramInfoLog(program));
      return null;
    }
    return program;
  }

  // 修复 pass 的渲染目标；两张来回 ping-pong，用于拿到上一帧结果做时域累积
  function createTarget(gl, w, h, float, mip) {
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    const canFloat = !!float && (gl.RGBA16F !== undefined) && (gl.HALF_FLOAT !== undefined);
    if (canFloat) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, w, h, 0, gl.RGBA, gl.HALF_FLOAT, null);
    else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, mip ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    const fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    const ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    if (!ok) {
      gl.deleteFramebuffer(fbo);
      gl.deleteTexture(tex);
      // 16F 建不出来就退回 8bit（不因为量化精度丢掉整个 DL）
      if (canFloat) return createTarget(gl, w, h, false, mip);
      return null;
    }
    return { tex, fbo, w, h, float: canFloat, mip: !!mip };
  }

  function destroyTarget(t) {
    if (!t) return;
    const gl = STATE.gl;
    if (!gl) return;
    try { gl.deleteFramebuffer(t.fbo); gl.deleteTexture(t.tex); } catch (e) { /* ignore */ }
  }

  // 修复目标尽量取源分辨率（压缩伪影长在源分辨率上），
  // 但不允许超过 canvas 的两倍，避免 4K 源 + 小窗口时白烧算力
  function targetSizeFor(videoW, videoH, canvasW) {
    const cap = Math.min(videoW, 4096, Math.max(320, Math.round(canvasW * 2)));
    const scale = cap / videoW;
    return { tw: Math.max(1, cap), th: Math.max(1, Math.round(videoH * scale)) };
  }

  function ensureTargets(gl, videoW, videoH, canvasW) {
    const { tw, th } = targetSizeFor(videoW, videoH, canvasW);
    if (STATE.targetA && STATE.targetA.w === tw && STATE.targetA.h === th) return true;
    // 之前在同尺寸上创建失败过就别每帧重试（会在 GPU 上反复建/删纹理）
    if (STATE._targetsFailed && STATE._failedW === tw && STATE._failedH === th) return false;
    destroyTarget(STATE.targetA);
    destroyTarget(STATE.targetB);
    STATE.targetA = createTarget(gl, tw, th);
    STATE.targetB = createTarget(gl, tw, th);
    STATE.lastWritten = null;
    STATE._repairFrames = 0;
    if (!STATE.targetA || !STATE.targetB) {
      console.warn('[B站8K HDR] 帧缓冲创建失败，回退单 pass');
      destroyTarget(STATE.targetA);
      destroyTarget(STATE.targetB);
      STATE.targetA = null;
      STATE.targetB = null;
      STATE._targetsFailed = true;
      STATE._failedW = tw;
      STATE._failedH = th;
      return false;
    }
    STATE._targetsFailed = false;
    return true;
  }

  function initGL(canvas) {
    // 优先 WebGL2：深度学习 pass 需要浮点渲染目标（RGBA16F），WebGL1 拿不到；
    // 现有着色器都是 GLSL ES 1.00，在 WebGL2 上下文里照样能编译，两 pass 逻辑不用改。
    // 拿不到 WebGL2 就退回 WebGL1——此时 DL 自动不可用，其余功能一模一样。
    const ctxAttrs = {
      antialias: false,
      alpha: false,
      premultipliedAlpha: false,
      preserveDrawingBuffer: true  // 必须为true，否则渲染循环外readPixels读不到像素（取色功能需要）
    };
    const gl = canvas.getContext('webgl2', ctxAttrs)
      || canvas.getContext('webgl', ctxAttrs)
      || canvas.getContext('experimental-webgl', {preserveDrawingBuffer: true});

    if (!gl) {
      console.error('[B站8K HDR] WebGL不支持');
      return null;
    }

    const program = createProgram(gl, VERTEX_SHADER, FRAGMENT_SHADER, '主 pass');
    if (!program) return null;
    // 修复 pass 编译失败不影响主流程，只是退回单 pass
    const programRepair = createProgram(gl, VERTEX_SHADER, REPAIR_SHADER, '修复 pass');

    // 深度学习 pass：要 WebGL2 + 浮点渲染目标。拿不到就返回 available:false，
    // dlWanted() 永远为假，整条链路退化回原来的解析式两 pass（不报错、不影响画质档）。
    let dlPass = null;
    try {
      if (window.BiliDLPass && typeof window.BiliDLPass.createSRPass === 'function') {
        dlPass = window.BiliDLPass.createSRPass(gl);
        if (dlPass && !dlPass.available) {
          console.log('[B站8K HDR] DL：当前设备不支持浮点渲染目标，超分降噪不可用');
        }
      } else {
        console.log('[B站8K HDR] DL：未加载 dl/dl-pass.js，超分降噪不可用');
      }
    } catch (e) {
      dlPass = null;
      console.warn('[B站8K HDR] DL pass 初始化失败:', e && e.message);
    }

    // 顶点缓冲（两个 program 共用，绘制时按各自的 attribute 位置绑定）
    const positions = new Float32Array([
      -1, -1,  0, 1,
       1, -1,  1, 1,
      -1,  1,  0, 0,
       1,  1,  1, 0
    ]);
    const buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, positions, gl.STATIC_DRAW);

    // 视频纹理
    const texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    // 关键：禁用sRGB→线性颜色空间转换，否则视频上传时会被压暗
    gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    // 黑色背景清除
    gl.clearColor(0.0, 0.0, 0.0, 1.0);

    return { gl, program, programRepair, texture, buffer, dlPass };
  }

  // ============ 深度学习权重加载 ============
  // 只尝试一次：权重是几 MB 的二进制，失败了逐帧重试只会在控制台刷屏。
  let _dlLoadPromise = null;
  function loadDLWeights() {
    if (_dlLoadPromise) return _dlLoadPromise;
    const net = window.BiliDLNet;
    const pass = STATE.dlPass;
    if (!net || !pass || !pass.available) return Promise.resolve(false);
    const fetchImpl = (typeof window.fetch === 'function') ? window.fetch.bind(window) : null;
    if (!fetchImpl) return Promise.resolve(false);
    _dlLoadPromise = net.loadModel(fetchImpl)
      .then((model) => {
        if (!model) throw new Error('权重解析结果为空');
        if (!pass.uploadModel(model)) throw new Error('权重纹理上传失败');
        STATE.dlModel = model;
        STATE._dirty = true;
        console.log('[B站8K HDR] DL 权重就绪：' + model.channels + ' 通道 × ' +
          model.layers.length + ' 层，' + Math.round((model.bytes || 0) / 1024) + ' KB');
        if (STATE.panel) syncPanelFromParams();
        return true;
      })
      .catch((e) => {
        console.warn('[B站8K HDR] DL 权重加载失败，退回解析式管线:', e && e.message);
        // 标成不可用，面板文案也跟着变「不可用」，别让用户以为是自己没开对
        try { pass.available = false; } catch (_e) { /* ignore */ }
        STATE.params.dlMode = 0;
        if (STATE.panel) syncPanelFromParams();
        return false;
      });
    return _dlLoadPromise;
  }

  // 这一帧要不要跑网络：模式、权重、能力三者都得满足
  function dlWanted() {
    const pass = STATE.dlPass;
    if (!pass || !pass.available || !STATE.dlModel) return false;
    if (STATE._dlSuspended) return false;   // 临时挂起：参数保留，只是这一段时间不跑卷积
    const mode = Math.round(Number(STATE.params.dlMode) || 0);
    if (mode < 1) return false;
    if (mode === 2 && (STATE._dlTick & 1) === 1) return false;
    return true;
  }

  function bindQuad(gl, program) {
    gl.bindBuffer(gl.ARRAY_BUFFER, STATE.quadBuffer);
    const posLoc = gl.getAttribLocation(program, 'a_position');
    const texLoc = gl.getAttribLocation(program, 'a_texCoord');
    if (posLoc >= 0) {
      gl.enableVertexAttribArray(posLoc);
      gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, 16, 0);
    }
    if (texLoc >= 0) {
      gl.enableVertexAttribArray(texLoc);
      gl.vertexAttribPointer(texLoc, 2, gl.FLOAT, false, 16, 8);
    }
  }

  // ============ 直方图分位数 ============
  // q=0.015 → 黑点，q=0.98 → 白点。返回该桶对应的归一化亮度（0~1）
  function histPercentile(hist, total, q) {
    const target = total * q;
    let acc = 0;
    for (let i = 0; i < hist.length; i++) {
      acc += hist[i];
      if (acc >= target) return (i + 0.5) / hist.length;
    }
    return 1.0;
  }

  // 直方图分位数（显示域 0~1）→ 绝对亮度 nit。
  // 与着色器 ①② 同一套换算：显示值 = (nit/参考白)^(1/2.4) 的逆运算。
  // SDR 参考白取 100nit，再乘动态曝光——否则曝光抬高之后，同一个显示值的
  // 物理亮度其实是变了的，峰值元数据就会和画面脱节。
  // 还要乘 DV_SOURCE_HEADROOM：8bit SDR 片源的显示最高值就是"参考白"，
  // 不乘的话所有画面算出来都 ≤100nit，全被夹到 120nit 下限，动态元数据
  // 等于常量（实测：播放中的片子峰值一直贴着 120，gain 恒为 1.022）。
  // 这里假设源是被色调映射压下来的、原本有约 4 倍余量的母版——真实度量的
  // 只有画面相对亮度，绝对 nit 是我们的约定，不是读出来的元数据。
  function peakNitsFromEncoded(enc, exposure) {
    const e = Math.max(0, Math.min(1, Number(enc) || 0));
    const ex = (typeof exposure === 'number' && isFinite(exposure) && exposure > 0) ? exposure : 1;
    return Math.pow(e, 2.4) * 100 * ex * DV_SOURCE_HEADROOM;
  }

  // 两个直方图的差异度：0=完全一样，1=毫无重叠。
  // 用来做场景切换检测——镜头一切，直方图整块搬家，峰值元数据就该直接跳过去，
  // 慢慢跟随会让画面在两秒里持续变亮/变暗，观众看得出"画面在呼吸"。
  function histDistance(a, b, total) {
    if (!a || !b || a.length !== b.length || !total) return 1;
    let diff = 0;
    for (let i = 0; i < a.length; i++) diff += Math.abs(a[i] - b[i]);
    return Math.min(1, diff / (2 * total));
  }

  // 统计区域只取"视频内容"里的一个正方形：
  // 按 contain 算出内容区，避开上下/左右黑边。旧版直接取画布正中 128×128，
  // 一旦画面有黑边（4:3、竖屏、21:9），黑边会被算进平均亮度，
  // 自动亮度和动态色阶就会被黑边带偏（越黑 → 越提亮 → 过曝）。
  function contentSampleRect(canvasW, canvasH, videoAspect, maxSide) {
    const cw = Math.max(1, canvasW | 0);
    const ch = Math.max(1, canvasH | 0);
    const va = (videoAspect > 0 && isFinite(videoAspect)) ? videoAspect : cw / ch;
    const ca = cw / ch;
    let contentW = cw;
    let contentH = ch;
    if (va > ca) contentH = cw / va;   // 视频更宽 → 上下黑边
    else contentW = ch * va;            // 视频更高 → 左右黑边
    const limit = Math.max(16, maxSide || 128);
    const side = Math.max(8, Math.min(limit, Math.floor(Math.min(contentW, contentH))));
    return {
      x: Math.floor((cw - side) / 2),
      y: Math.floor((ch - side) / 2),
      w: side,
      h: side
    };
  }

  // 自动亮度的下一步：在基准亮度上做有界偏移，偏暗提亮、偏亮回落。
  // 纯函数，方便单测。
  function nextAutoBrightness(base, offset, avgLum) {
    const diff = AUTO_BRIGHTNESS_TARGET - avgLum;
    let next = offset;
    if (Math.abs(diff) > AUTO_BRIGHTNESS_DEADBAND) {
      next = offset + diff * AUTO_BRIGHTNESS_SPEED;
      next = Math.max(AUTO_BRIGHTNESS_DOWN, Math.min(AUTO_BRIGHTNESS_UP, next));
    }
    const brightness = Math.max(-0.3, Math.min(0.3, base + next));
    return { offset: next, brightness };
  }

  // ============ 自适应性能 ============
  // 用 rAF 间隔估计实际帧率：低于 38fps 连续 3 个窗口就降一档，
  // 高于 55fps 连续 8 个窗口才升回去（不对称的阈值 + 计数，避免在两档之间来回抖）
  function adjustPerf(fps) {
    if (fps < 38) {
      STATE._perfGoodWindows = 0;
      STATE._perfBadWindows++;
      if (STATE._perfBadWindows >= 3 && STATE._perfStep < PERF_LADDER.length - 1) {
        STATE._perfStep++;
        STATE._perfBadWindows = 0;
        applyPerfStep();
      }
    } else if (fps > 55) {
      STATE._perfBadWindows = 0;
      STATE._perfGoodWindows++;
      if (STATE._perfGoodWindows >= 8 && STATE._perfStep > 0) {
        STATE._perfStep--;
        STATE._perfGoodWindows = 0;
        if (STATE._dlSuspended && STATE._perfStep < PERF_LADDER.length - 1) {
          STATE._dlSuspended = false;
          STATE._dirty = true;
          console.log('[B站8K HDR] 自适应性能：性能恢复，DL 重新启用');
          syncPanelFromParams();
        }
        applyPerfStep();
      }
    } else {
      STATE._perfBadWindows = 0;
      STATE._perfGoodWindows = 0;
    }
  }

  function applyPerfStep() {
    const step = PERF_LADDER[STATE._perfStep];
    STATE._perfScale = step.scale;
    STATE._perfNoRepair = !step.repair;
    STATE._dirty = true;
    // 掉到最后一档还在卡，说明瓶颈就是卷积推理：直接关掉它，
    // 否则「降到 0.75 倍分辨率、修复也关了还是卡」会被当成参数没生效。
    // 掉到最后一档还在卡，说明瓶颈就是卷积推理。这里只**临时挂起**：
    // 早先是直接把 dlMode 清 0 并写回存储，用户的开关被永久吃掉，
    // 换台机器/换个视频不卡了也不会自己回来（v1.6.1 修正）。
    if (STATE._perfStep >= PERF_LADDER.length - 1 && STATE.params.dlMode > 0 && !STATE._dlSuspended) {
      STATE._dlSuspended = true;
      STATE._dirty = true;
      console.log('[B站8K HDR] 自适应性能：DL 已临时挂起（参数保留，性能回升后自动恢复）');
      syncPanelFromParams();
    }
    resizeCanvas();
    console.log('[B站8K HDR] 自适应性能：' + (STATE._perfStep === 0 ? '恢复满画质' :
      '降级到第 ' + STATE._perfStep + ' 档（渲染倍率×' + step.scale + (step.repair ? '' : '，已关修复 pass') + '）'));
  }

  function sampleFrameRate() {
    if (document.hidden || STATE.params.autoPerf < 0.5) {
      STATE._perfLastTs = 0;
      STATE._perfAcc = 0;
      STATE._perfCount = 0;
      return;
    }
    const ts = performance.now();
    if (STATE._perfLastTs > 0) {
      const dt = ts - STATE._perfLastTs;
      // dt 过大说明刚从后台/休眠回来，不能算进平均
      if (dt > 0 && dt < 500) {
        STATE._perfAcc += dt;
        STATE._perfCount++;
      }
    }
    STATE._perfLastTs = ts;
    if (STATE._perfCount >= 60) {
      const avgFps = 1000 / (STATE._perfAcc / STATE._perfCount);
      STATE._perfAcc = 0;
      STATE._perfCount = 0;
      adjustPerf(avgFps);
    }
  }

  // ============ 帧追踪（rVFC） ============
  // B站很多片源是 24/30fps，而 rAF 是 60Hz：不判断"这一帧是否真的换了"就会把同一张图上传+绘制两遍。
  function detachVideoFrameTracker() {
    const v = STATE._rvfcVideo;
    const h = STATE._rvfcHandle;
    STATE._rvfcVideo = null;
    STATE._rvfcHandle = null;
    STATE._rvfcActive = false;
    STATE._rvfcSeq = 0;
    STATE._renderedSeq = -1;
    if (v && h != null && typeof v.cancelVideoFrameCallback === 'function') {
      try { v.cancelVideoFrameCallback(h); } catch (e) { /* ignore */ }
    }
  }

  function attachVideoFrameTracker(video) {
    if (!video || typeof video.requestVideoFrameCallback !== 'function') return;
    if (STATE._rvfcVideo === video && STATE._rvfcHandle != null) return;
    detachVideoFrameTracker();
    STATE._rvfcVideo = video;
    const onFrame = () => {
      if (STATE._rvfcVideo !== video) return;
      STATE._rvfcActive = true;
      STATE._rvfcSeq++;
      try { STATE._rvfcHandle = video.requestVideoFrameCallback(onFrame); }
      catch (e) { STATE._rvfcHandle = null; }
    };
    try { STATE._rvfcHandle = video.requestVideoFrameCallback(onFrame); }
    catch (e) { STATE._rvfcHandle = null; }
  }

  // ============ 渲染循环 ============
  let _lastLog = 0;
  function render() {
    // 兜底：开关重新打开但 canvas 仍被隐藏时，自动恢复显示
    if (STATE.enabled && STATE.canvas && STATE.canvas.style.display === 'none') {
      STATE.canvas.style.display = 'block';
    }
    if (!STATE.enabled || !STATE.video || !STATE.gl || !STATE.program) {
      STATE.animationId = requestAnimationFrame(render);
      return;
    }
    // 上下文丢失时别再往里画（texImage2D 只会不停报错），交给 500ms 定时器重建
    if (typeof STATE.gl.isContextLost === 'function' && STATE.gl.isContextLost()) {
      STATE.animationId = requestAnimationFrame(render);
      return;
    }

    // 暂停/播完且画面没变时跳过整条管线：
    // 每帧上传 4K 纹理 + 两遍全屏绘制在暂停时完全是白烧的。
    // preserveDrawingBuffer 为 true，canvas 上那一帧会一直留着，不用重画。
    {
      const v = STATE.video;
      const paused = v.paused || v.ended;
      const sameFrame = Math.abs(v.currentTime - STATE._lastDrawnTime) < 0.002;
      if (paused && sameFrame && !STATE._dirty && v.readyState >= 2) {
        STATE.animationId = requestAnimationFrame(render);
        return;
      }
    }

    // 播放中但 rVFC 没报到新帧：这一帧已经画过，跳过整条管线（24/30fps 片源在 60Hz 下省一半以上）
    if (STATE._rvfcActive && STATE._rvfcSeq === STATE._renderedSeq && !STATE._dirty) {
      STATE.animationId = requestAnimationFrame(render);
      return;
    }

    sampleFrameRate();

    const now = Date.now();
    if (now - _lastLog > 5000) {
      _lastLog = now;
      console.log('[B站8K HDR] 渲染中 canvas:', STATE.canvas.width + 'x' + STATE.canvas.height,
        'video:', STATE.video.videoWidth + 'x' + STATE.video.videoHeight,
        'passes:', (STATE.programRepair && STATE.targetA && !STATE._perfNoRepair) ? 2 : 1,
        'perfStep:', STATE._perfStep,
        'readyState:', STATE.video.readyState);
    }

    const gl = STATE.gl;
    const video = STATE.video;

    if (video.readyState >= 2 && video.videoWidth > 0 && STATE.canvas.width > 0) {
      // 切换清晰度/换视频时重置时域累积，避免把上一段画面糊进来
      if (STATE._lastVideoW !== video.videoWidth || STATE._lastVideoH !== video.videoHeight) {
        STATE._lastVideoW = video.videoWidth;
        STATE._lastVideoH = video.videoHeight;
        STATE._repairFrames = 0;
      }

      // 更新纹理（每次上传前确认禁用颜色空间转换）
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, STATE.texture);
      gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
      let texOk = true;
      try {
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, video);
      } catch (e) {
        texOk = false;
        console.warn('[B站8K HDR] 纹理上传失败:', e.message);
      }

      if (texOk) {
        const p = STATE.params;
        const videoW = video.videoWidth;
        const videoH = video.videoHeight;
        STATE._dlTick++;

        if (STATE.programRepair) ensureTargets(gl, videoW, videoH, STATE.canvas.width);
        // 四个修复相关参数都关掉时没必要跑第一遍，直接采样视频
        const wantsRepair = p.repair > 0.001 || p.denoise > 0.001 ||
                            p.deblock > 0.001 || p.temporal > 0.001;
        if (!wantsRepair) STATE._repairFrames = 0;
        const twoPass = !!(STATE.programRepair && STATE.targetA && STATE.targetB &&
                           wantsRepair && !STATE._perfNoRepair);

        let srcTex = STATE.texture;
        let srcW = videoW;
        let srcH = videoH;

        // ---------- pass 1：去块 / 降噪 / 时域累积 ----------
        if (twoPass) {
          const havePrev = STATE._repairFrames > 0 && !!STATE.lastWritten;
          const write = STATE.lastWritten === 'A' ? STATE.targetB : STATE.targetA;
          const read = STATE.lastWritten === 'A' ? STATE.targetA : STATE.targetB;
          const rp = STATE.programRepair;

          gl.bindFramebuffer(gl.FRAMEBUFFER, write.fbo);
          gl.viewport(0, 0, write.w, write.h);
          gl.useProgram(rp);
          bindQuad(gl, rp);

          gl.activeTexture(gl.TEXTURE0);
          gl.bindTexture(gl.TEXTURE_2D, STATE.texture);
          gl.uniform1i(gl.getUniformLocation(rp, 'u_texture'), 0);
          gl.activeTexture(gl.TEXTURE1);
          gl.bindTexture(gl.TEXTURE_2D, read.tex);
          gl.uniform1i(gl.getUniformLocation(rp, 'u_prev'), 1);

          gl.uniform2f(gl.getUniformLocation(rp, 'u_srcSize'), videoW, videoH);
          gl.uniform2f(gl.getUniformLocation(rp, 'u_srcTexel'), 1 / videoW, 1 / videoH);
          // 顶点着色器也要用到这两个（每个 program 的 uniform 是独立的，
          // 不设置的话 canvasAspect 会变成 0/0，UV 直接算成 NaN）
          gl.uniform2f(gl.getUniformLocation(rp, 'u_resolution'), write.w, write.h);
          gl.uniform1f(gl.getUniformLocation(rp, 'u_videoAspect'), videoW / videoH);
          gl.uniform1f(gl.getUniformLocation(rp, 'u_repair'), p.repair);
          gl.uniform1f(gl.getUniformLocation(rp, 'u_denoise'), p.denoise);
          gl.uniform1f(gl.getUniformLocation(rp, 'u_deblock'), p.deblock);
          gl.uniform1f(gl.getUniformLocation(rp, 'u_temporal'), p.temporal);
          gl.uniform1f(gl.getUniformLocation(rp, 'u_hasPrev'), havePrev ? 1 : 0);
          gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

          gl.bindFramebuffer(gl.FRAMEBUFFER, null);
          gl.activeTexture(gl.TEXTURE0);
          STATE.lastWritten = STATE.lastWritten === 'A' ? 'B' : 'A';
          STATE._repairFrames++;

          srcTex = write.tex;
          srcW = write.w;
          srcH = write.h;
        }

        // ---------- pass 1.5：深度学习超分 + 降噪 ----------
        // 输入是上一段的产物（视频纹理，或修复 pass 的结果），输出写进 RGBA8 目标，
        // 再交给主 pass 做放大/调色。
        // 网络只做 2× 放大：它负责"补细节 + 压噪点"，把 1080p 拉到 4K 仍是主 pass 的
        // Lanczos——卷积网络在 4× 这种尺度上要么变糊，要么一顿一顿地掉帧。
        let dlUsed = false;
        if (dlWanted()) {
          const cap = Math.max(640, Math.min(4096, Number(p.dlCap) || PARAM_DEFAULTS.dlCap));
          const wantW = Math.round(srcW * (STATE.dlModel.scale || 2));
          // 不超过上限、也不超过 canvas 宽度（比窗口还宽的推理纯属白烧算力）
          // 网络不承担放大：推理宽度固定为源分辨率。
          // 实测只要 srW>srcW，主 pass 就是在"被重采样过的图"上锐化——同一帧
          // 锐度直接掉 13%（bicubic 基线 + 二次重采样把高频抹掉）。
          // 固定 1× 后 DL 输出≈原图 + 学到的残差，锐化仍由解析式那一段从原始像素做。
          const srW = Math.max(64, Math.min(srcW, cap));
          const srH = Math.max(36, Math.round(srW * srcH / Math.max(1, srcW)));
          // 1× 也要跑：网络在源分辨率上去噪/重建细节，不依赖放大
          if (srW >= 64 && srH >= 36) {
            if (!STATE.dlTarget || STATE._dlTargetW !== srW || STATE._dlTargetH !== srH) {
              destroyTarget(STATE.dlTarget);
              // 残差用 16F：8bit 编码在放大 1.25 倍后会在平坦渐变上留下淡淡方格
              STATE.dlTarget = createTarget(gl, srW, srH, true, true);
              STATE._dlTargetW = srW;
              STATE._dlTargetH = srH;
            }
            if (STATE.dlTarget) {
              const ok = STATE.dlPass.run(srcTex, srcW, srcH, srW, srH,
                STATE.dlTarget, Math.max(0, Math.min(1, Number(p.dlStrength))));
              if (ok) {
                // mip 链最顶层即整帧残差均值，主 pass 用它扣直流分量
                gl.bindTexture(gl.TEXTURE_2D, STATE.dlTarget.tex);
                gl.generateMipmap(gl.TEXTURE_2D);
                gl.bindTexture(gl.TEXTURE_2D, null);
                // 不替换 srcTex：残差由主 pass 叠加，源仍是原始视频纹理
                dlUsed = true;
                STATE._dlFrames++;
              }
            }
          }
        }

        // ---------- pass 2：放大 + 调色 + HDR ----------
        gl.viewport(0, 0, STATE.canvas.width, STATE.canvas.height);
        gl.useProgram(STATE.program);
        bindQuad(gl, STATE.program);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, srcTex);
        gl.uniform1i(gl.getUniformLocation(STATE.program, 'u_texture'), 0);

        const set1 = (n, v) => gl.uniform1f(gl.getUniformLocation(STATE.program, n), v);
        const set2 = (n, a, b) => gl.uniform2f(gl.getUniformLocation(STATE.program, n), a, b);

        set1('u_sharpness', p.sharpness);
        set1('u_contrast', p.contrast);
        set1('u_saturation', p.saturation);
        set1('u_brightness', p.brightness);
        set1('u_hdrStrength', p.hdrStrength);
        set1('u_denoise', p.denoise);
        set1('u_repair', p.repair);
        set1('u_detail', p.detail);
        set1('u_dither', p.dither);
        set1('u_vibrance', p.vibrance);
        set1('u_toneCurve', p.toneCurve);
        set1('u_dvMode', p.dvMode > 0.5 ? 1 : 0);
        set1('u_dvExposure', STATE._dvExposure);
        // 杜比视界 PQ 参数：强度一个滑块，其余三个由它派生，避免面板再堆三条滑杆
        const dvRaw = (typeof p.dvStrength === 'number' && isFinite(p.dvStrength))
          ? p.dvStrength : PARAM_DEFAULTS.dvStrength;
        const dvS = Math.max(0, Math.min(1, dvRaw));
        set1('u_dvStrength', dvS);
        set1('u_dvPeakNits', STATE._dvPeakNits);
        set1('u_dvRolloff', 0.35 + 0.45 * dvS);   // 高光压缩起点：越强压得越狠
        set1('u_dvGamut', 0.18 * dvS * dvS);      // 色域扩展：平方收敛，弱档几乎不动
        set1('u_dvContrast', 0.34 * dvS);         // PQ 域感知对比
        set2('u_texelSize', 1 / srcW, 1 / srcH);
        set2('u_srcSize', srcW, srcH);
        set2('u_resolution', STATE.canvas.width, STATE.canvas.height);
        set1('u_forceWhite', STATE.forceWhite ? 1.0 : 0.0);
        // 动态色阶：黑白点由直方图统计得到，未测量时是 0 / 1（等于不拉伸）
        set1('u_blackPoint', STATE._blackPoint);
        set1('u_whitePoint', STATE._whitePoint);
        set1('u_levels', p.dynLevels > 0.5 ? 0.6 : 0.0);
        // 走 FBO 的修复 pass 拿到的纹理 Y 方向与视频纹理相反，
        // 少翻这一次整屏就是上下颠倒的。DL 现在是"额外残差"，不再替换源纹理。
        set1('u_flipY', twoPass ? 1 : 0);
        // 深度学习残差纹理（源分辨率对齐，Y 需翻转，故单独给一个 u_dlFlip）
        set1('u_dlOn', dlUsed ? 1.0 : 0.0);
        set1('u_dlStrength', dlUsed ? Math.max(0, Math.min(1, Number(p.dlStrength))) : 0.0);
        set1('u_dlFlip', 1.0);
        set1('u_dlMeanOn', dlUsed ? 1.0 : 0.0);
        const dlSizeLoc = gl.getUniformLocation(STATE.program, 'u_dlSize');
        if (dlSizeLoc) gl.uniform2f(dlSizeLoc, dlUsed ? (STATE._dlTargetW || 1) : 1, dlUsed ? (STATE._dlTargetH || 1) : 1);
        if (dlUsed && STATE.dlTarget) {
          gl.activeTexture(gl.TEXTURE1);
          gl.bindTexture(gl.TEXTURE_2D, STATE.dlTarget.tex);
          gl.uniform1i(gl.getUniformLocation(STATE.program, 'u_dlTex'), 1);
          gl.activeTexture(gl.TEXTURE0);
        }
        // 视频原始宽高比（用于纹理坐标调整，保持视频比例不变形）
        set1('u_videoAspect', videoW / videoH);

        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        STATE._lastDrawnTime = video.currentTime;
        STATE._renderedSeq = STATE._rvfcSeq;
        STATE._dirty = false;

        // 第一帧成功渲染后显示canvas
        if (STATE.canvas.style.display === 'none') {
          STATE.canvas.style.display = 'block';
          // 显示后立即重算尺寸（display:none时getBoundingClientRect可能为0）
          setTimeout(resizeCanvas, 0);
        }

        // 自适应亮度 / HDR 动态曝光 / 动态色阶：每 20 帧读一次画面统计
        STATE._frameCount++;
        const needMeasure = STATE.autoBrightness || p.dvMode > 0.5 || p.dynLevels > 0.5;
        if (needMeasure && STATE._frameCount % AUTO_BRIGHTNESS_INTERVAL === 0) {
          try {
            const rect = contentSampleRect(
              STATE.canvas.width, STATE.canvas.height,
              (STATE.video.videoWidth / Math.max(1, STATE.video.videoHeight)), 128);
            const sw = rect.w;
            const sh = rect.h;
            const buf = new Uint8Array(sw * sh * 4);
            gl.readPixels(rect.x, rect.y, sw, sh, gl.RGBA, gl.UNSIGNED_BYTE, buf);

            // 一次遍历同时出平均亮度和 64 桶亮度直方图
            const BINS = 64;
            const hist = new Uint32Array(BINS);
            let lumSum = 0;
            for (let i = 0; i < buf.length; i += 4) {
              const y = 0.299 * buf[i] + 0.587 * buf[i+1] + 0.114 * buf[i+2];
              lumSum += y;
              hist[Math.min(BINS - 1, (y * BINS / 255) | 0)]++;
            }
            const total = sw * sh;
            const avgLum = lumSum / (total * 255);
            STATE._measuredBrightness = avgLum;

            // 动态色阶：取 1.5% / 98% 分位当黑白点。相比"单点平均亮度"，
            // 分位数不会被大面积高光或大面积暗部带偏，半屏亮半屏暗的镜头也不会判错。
            if (p.dynLevels > 0.5) {
              let bp = histPercentile(hist, total, 0.015);
              let wp = histPercentile(hist, total, 0.98);
              bp = Math.min(0.12, Math.max(0.0, bp));
              wp = Math.max(0.55, Math.min(1.0, wp));
              // 低反差/纯黑帧（淡入淡出、全黑过场）不拉伸，否则黑场会被提成灰雾
              if (wp - bp < 0.28) { bp = 0.0; wp = 1.0; }
              // 慢速跟随，避免镜头切换时亮度跳一下
              STATE._blackPoint += (bp - STATE._blackPoint) * 0.25;
              STATE._whitePoint += (wp - STATE._whitePoint) * 0.25;
            }

            if (STATE.autoBrightness) {
              // 在基准亮度上做有界偏移：偏暗提亮、偏亮回落，最多 ±0.10/-0.06，
              // 不再一路累积到 0.25（那样会让明亮画面过曝）
              const next = nextAutoBrightness(STATE._brightnessBase, STATE._autoOffset, avgLum);
              STATE._autoOffset = next.offset;
              STATE.params.brightness = next.brightness;
            }

            // HDR 动态曝光：按画面平均亮度平滑推一个曝光系数（模拟动态元数据）
            if (p.dvMode > 0.5) {
              const want = 0.95 + 1.15 * Math.max(0, Math.min(1, (0.5 - avgLum) / 0.45));
              STATE._dvExposure += (want - STATE._dvExposure) * 0.06;
              STATE._dvExposure = Math.max(0.7, Math.min(2.4, STATE._dvExposure));
            }

            // 场景切换检测：镜头一切直方图整块搬家。两个地方都要用：
            //   · 杜比视界峰值必须直接跳过去，否则会有两秒亮度慢慢爬的"呼吸感"
            //   · 时域降噪必须把历史帧作废，否则切镜后上一镜的画面会留在新镜头上
            if (STATE._dvHistPrev) {
              const cut = histDistance(hist, STATE._dvHistPrev, total) > DV_SCENE_CUT_THRESHOLD;
              STATE._dvSceneCut = cut;
              if (cut) STATE._repairFrames = 0;
            } else {
              STATE._dvSceneCut = false;
            }
            STATE._dvHistPrev = hist;

            // 杜比视界动态元数据：用 99.5% 分位当"本帧峰值"。
            // 不用最大亮度（单个高光点就能顶满，等于永远 1000nit），也不用平均
            // （大面积暗部会把峰值低估，霓虹灯牌就压不出来）。
            if (p.dvMode > 0.5) {
              const cut = STATE._dvSceneCut;
              const peakEnc = histPercentile(hist, total, DV_PEAK_PERCENTILE);
              let peakNits = peakNitsFromEncoded(peakEnc, STATE._dvExposure);
              // 夹在 120~1000nit：低于 120 等于没开 HDR，高于 1000 只会把
              // 压缩区间拉太长、中间调显脏
              peakNits = Math.max(DV_PEAK_MIN_NITS, Math.min(DV_PEAK_MAX_NITS, peakNits));
              const follow = cut ? DV_FOLLOW_CUT : DV_FOLLOW_SMOOTH;
              STATE._dvPeakNits += (peakNits - STATE._dvPeakNits) * follow;
            }

            // 调试日志（每10秒）
            if (!STATE._lastABLog || Date.now() - STATE._lastABLog > 10000) {
              STATE._lastABLog = Date.now();
              console.log('[B站8K HDR] 实测亮度=' + avgLum.toFixed(3) +
                ' 目标=' + AUTO_BRIGHTNESS_TARGET +
                ' brightness=' + STATE.params.brightness.toFixed(3) +
                ' dvExposure=' + STATE._dvExposure.toFixed(2) +
                ' 色阶=' + STATE._blackPoint.toFixed(2) + '/' + STATE._whitePoint.toFixed(2));
            }
            // 同步UI
            const bi = document.getElementById('ctrl-brightness');
            if (bi) bi.value = STATE.params.brightness;
            const bv = document.getElementById('val-brightness');
            if (bv) bv.textContent = STATE.params.brightness.toFixed(2);
          } catch (e) { /* readPixels失败时忽略 */ }
        }
      }
    }

    STATE.animationId = requestAnimationFrame(render);
  }

  // ============ 画布尺寸管理 ============
  function resizeCanvas() {
    if (!STATE.canvas || !STATE.video) return;
    const video = STATE.video;
    // 用户设的渲染倍率 × 自适应性能的降级系数
    const scale = STATE.params.renderScale * (STATE._perfScale || 1);
    const wrap = STATE.canvas.parentElement;
    if (!wrap || video.videoWidth <= 0 || video.videoHeight <= 0) return;

    // 1. 获取视频元素的实际显示尺寸和位置
    const videoRect = video.getBoundingClientRect();
    const wrapRect = wrap.getBoundingClientRect();
    const relX = videoRect.left - wrapRect.left;
    const relY = videoRect.top - wrapRect.top;

    // 2. 绘图缓冲区尺寸 = CSS显示尺寸 × 倍率（保持和CSS比例一致，避免拉伸）
    let targetW = Math.round(videoRect.width * scale);
    let targetH = Math.round(videoRect.height * scale);
    const MAX_W = 7680, MAX_H = 4320;
    if (targetW > MAX_W) { targetH = targetH * MAX_W / targetW; targetW = MAX_W; }
    if (targetH > MAX_H) { targetW = targetW * MAX_H / targetH; targetH = MAX_H; }
    targetW = Math.max(1, targetW);
    targetH = Math.max(1, targetH);

    if (STATE.canvas.width !== targetW || STATE.canvas.height !== targetH) {
      STATE.canvas.width = targetW;
      STATE.canvas.height = targetH;
      if (STATE.gl) {
        STATE.gl.viewport(0, 0, targetW, targetH);
      }
      // 改了绘图缓冲区后必须重画一帧，否则暂停状态下画面会停在旧尺寸
      STATE._dirty = true;
    }

    // 3. canvas CSS尺寸和位置精确匹配视频元素的实际显示区域
    STATE.canvas.style.setProperty('left', relX + 'px', 'important');
    STATE.canvas.style.setProperty('top', relY + 'px', 'important');
    STATE.canvas.style.setProperty('width', videoRect.width + 'px', 'important');
    STATE.canvas.style.setProperty('height', videoRect.height + 'px', 'important');

    // 调试日志（每10秒输出一次）
    if (!STATE._lastResizeLog || Date.now() - STATE._lastResizeLog > 10000) {
      STATE._lastResizeLog = Date.now();
      console.log('[B站8K HDR] canvas尺寸:', videoRect.width.toFixed(0) + 'x' + videoRect.height.toFixed(0),
        '缓冲区:', targetW + 'x' + targetH,
        '位置:', relX.toFixed(0) + ',' + relY.toFixed(0),
        'videoAttr:', video.videoWidth + 'x' + video.videoHeight,
        '视频比例:', (video.videoWidth / video.videoHeight).toFixed(2),
        'canvas比例:', (videoRect.width / videoRect.height).toFixed(2));
    }
  }

  // ============ 资源回收 ============
  // B 站是 SPA，切视频时同一个 document 会一直活着。
  // 浏览器同页最多允许约 16 个 WebGL 上下文，旧的不主动丢弃，
  // 切十几个视频后当前上下文就会被强制丢失，画面卡住或变黑。
  function releaseGL() {
    const gl = STATE.gl;
    STATE.gl = null;
    STATE.program = null;
    STATE.texture = null;
    // DL 的纹理/程序随上下文一起回收，重进视频页会重新建、重新加载权重
    STATE.dlPass = null;
    STATE.dlModel = null;
    STATE.dlTarget = null;
    STATE._dlTargetW = 0;
    STATE._dlTargetH = 0;
    STATE._dlFrames = 0;
    _dlLoadPromise = null;
    if (!gl) return;
    try {
      const ext = gl.getExtension('WEBGL_lose_context');
      if (ext) ext.loseContext();
    } catch (e) { /* ignore */ }
  }

  function disposePageResources() {
    if (STATE._resizeTimer) { clearInterval(STATE._resizeTimer); STATE._resizeTimer = null; }
    if (STATE._panelTimer) { clearInterval(STATE._panelTimer); STATE._panelTimer = null; }
    if (STATE._resizeObserver) { STATE._resizeObserver.disconnect(); STATE._resizeObserver = null; }
    if (STATE._dmObserver) { STATE._dmObserver.disconnect(); STATE._dmObserver = null; }
    if (STATE._fullscreenHandler) {
      document.removeEventListener('fullscreenchange', STATE._fullscreenHandler);
      STATE._fullscreenHandler = null;
    }
    if (STATE._panelKeyHandler) {
      document.removeEventListener('keydown', STATE._panelKeyHandler);
      STATE._panelKeyHandler = null;
    }
    // 面板拖拽的三个 document/window 级监听
    if (STATE._panelMoveHandler) {
      document.removeEventListener('mousemove', STATE._panelMoveHandler);
      STATE._panelMoveHandler = null;
    }
    if (STATE._panelUpHandler) {
      document.removeEventListener('mouseup', STATE._panelUpHandler);
      STATE._panelUpHandler = null;
    }
    if (STATE._panelResizeHandler) {
      window.removeEventListener('resize', STATE._panelResizeHandler);
      STATE._panelResizeHandler = null;
    }
    // 换视频页时把"上一帧"状态清干净，避免新视频第一帧被旧数据影响
    STATE._lastDrawnTime = -1;
    STATE._dirty = true;
    STATE._perfBadWindows = 0;
    STATE._perfGoodWindows = 0;
    STATE._blackPoint = 0.0;
    STATE._whitePoint = 1.0;
  }

  // ============ 注入增强层 ============
  const MAX_INJECT_RETRIES = 20;
  function injectEnhancer() {
    if (STATE.canvas) return; // 已注入

    // 查找视频元素
    const video = document.querySelector('video');
    if (!video) {
      // 只在视频页重试，并且设上限：
      // 原来是无条件 setTimeout 重试，SPA 切到非视频页后仍会一直每 1 秒空转，
      // 选择器失效时（B站改版）更会无限循环刷控制台。
      if (STATE._injectRetries >= MAX_INJECT_RETRIES) {
        if (!STATE._injectWarned) {
          STATE._injectWarned = true;
          console.warn('[B站8K HDR] 本页 ' + MAX_INJECT_RETRIES + ' 秒内没找到 <video>，已停止重试。' +
            '若视频能正常播放，说明站点结构变了，需要更新选择器。');
        }
        return;
      }
      STATE._injectRetries++;
      setTimeout(() => { if (isVideoPage()) injectEnhancer(); }, 1000);
      return;
    }
    STATE._injectRetries = 0;
    STATE.video = video;
    attachVideoFrameTracker(video);

    // 创建增强canvas —— 插入到video的直接父容器，位于弹幕层下方
    const canvas = document.createElement('canvas');
    canvas.className = 'bilibili-8k-hdr-canvas';
    canvas.style.cssText = `
      position: absolute !important;
      top: 0 !important; left: 0 !important;
      pointer-events: none !important;
      z-index: 1 !important;
      display: none;
      background: transparent !important;
      margin: 0 !important; padding: 0 !important;
      border: none !important;
    `;
    // z-index 必须低于弹幕层（.bpx-player-row-dm-wrap 是 2）：
    // 之前写 5，画布把整层弹幕盖住，表现为"开了增强器就看不见弹幕"（v1.4.5）。
    // 只想盖住 <video>，而 video 是普通文档流、画布是定位元素，1 就够。

    // 找到video的直接父容器（视频包装层），确保canvas在弹幕层下方
    const videoWrap = video.closest('.bpx-player-video-wrap, .bilibili-player-video, .bpx-player-video-area')
      || video.parentElement;
    if (videoWrap) {
      videoWrap.style.position = videoWrap.style.position || 'relative';
      videoWrap.appendChild(canvas);
    }

    STATE.canvas = canvas;

    // 初始化WebGL
    const glCtx = initGL(canvas);
    if (glCtx) {
      STATE.gl = glCtx.gl;
      STATE.program = glCtx.program;
      STATE.programRepair = glCtx.programRepair;
      STATE.quadBuffer = glCtx.buffer;
      STATE.texture = glCtx.texture;
      if (glCtx.dlPass) {
        STATE.dlPass = glCtx.dlPass;
        loadDLWeights();
      }
      // 修复 pass 的 ping-pong 目标：尺寸按源分辨率定（见 targetSizeFor）。
      // 这里不再急着创建——此刻 canvas 还没经过 resizeCanvas，width 是 0，
      // 会先按 320 宽建一套、紧接着又按真实尺寸重建一次，白做一遍分配。
      // render() 里有 STATE.canvas.width > 0 的前置判断，会自己补上。
      if (canvas.width > 1) {
        ensureTargets(STATE.gl, video.videoWidth || 1280, video.videoHeight || 720, canvas.width);
      }
    }

    // 注入成功日志（在initGL之后，才能正确读取颜色空间状态）
    const cs = STATE.gl ? STATE.gl.getParameter(STATE.gl.UNPACK_COLORSPACE_CONVERSION_WEBGL) : 'n/a';
    const csStr = cs === 0 ? 'NONE(0)=已禁用' : (cs === 1 ? 'BROWSER_DEFAULT(1)=未禁用!!' : String(cs));
    console.log('[B站8K HDR] 注入成功，video:', video.videoWidth + 'x' + video.videoHeight,
      'wrap:', videoWrap ? videoWrap.className : 'none',
      'colorspace:', csStr,
      '初始brightness:', STATE.params.brightness,
      'params:', JSON.stringify(STATE.params));
    if (STATE.gl && cs !== 0) {
      console.warn('[B站8K HDR] 警告：颜色空间转换未禁用！画面会偏暗。cs=', cs);
    }

    // 监听尺寸变化
    if (STATE._resizeObserver) STATE._resizeObserver.disconnect();
    STATE._resizeObserver = new ResizeObserver(() => resizeCanvas());
    STATE._resizeObserver.observe(video);
    if (videoWrap) STATE._resizeObserver.observe(videoWrap);

    // 视频元数据加载后调整
    video.addEventListener('loadedmetadata', resizeCanvas);
    // 拖动进度条 / 换集 / 调倍速后时域累积要清零，否则会把上一段画面糊进来
    if (STATE._seekHandler) video.removeEventListener('seeking', STATE._seekHandler);
    STATE._seekHandler = () => { STATE._repairFrames = 0; };
    video.addEventListener('seeking', STATE._seekHandler);
    video.addEventListener('seeked', STATE._seekHandler);
    video.addEventListener('ratechange', STATE._seekHandler);
    video.addEventListener('emptied', STATE._seekHandler);
    video.addEventListener('loadeddata', STATE._seekHandler);

    // 全屏变化时重新定位canvas（B站全屏会改变视频容器结构）
    if (STATE._fullscreenHandler) {
      document.removeEventListener('fullscreenchange', STATE._fullscreenHandler);
    }
    STATE._fullscreenHandler = () => {
      setTimeout(() => {
        if (!STATE.canvas || !STATE.video) return;
        const v = STATE.video;
        const newWrap = v.closest('.bpx-player-video-wrap, .bilibili-player-video, .bpx-player-video-area') || v.parentElement;
        if (newWrap && STATE.canvas.parentElement !== newWrap) {
          newWrap.style.position = newWrap.style.position || 'relative';
          newWrap.appendChild(STATE.canvas);
        }
        resizeCanvas();
      }, 100);
    };
    document.addEventListener('fullscreenchange', STATE._fullscreenHandler);

    if (STATE.animationId) {
      cancelAnimationFrame(STATE.animationId);
      STATE.animationId = null;
    }
    if (STATE._resizeTimer) {
      clearInterval(STATE._resizeTimer);
      STATE._resizeTimer = null;
    }
    resizeCanvas();
    render();
    createControlPanel();

    // 兜底：每500ms检查一次canvas尺寸，防止B站动态布局变化导致尺寸偏移
    if (STATE._resizeTimer) { clearInterval(STATE._resizeTimer); STATE._resizeTimer = null; }
    STATE._resizeTimer = setInterval(() => {
      if (!STATE.enabled || !STATE.canvas || !STATE.video) return;
      // 上下文被浏览器丢弃时重建（同一个 canvas 拿不回新上下文，见 ensurePipeline）
      if (STATE.gl && STATE.gl.isContextLost && STATE.gl.isContextLost()) {
        ensurePipeline();
        return;
      }
      resizeCanvas();
      // 弹幕层常常比面板晚挂载，观察器需要补挂
      if (STATE.danmakuColor && STATE._startDmObserver) STATE._startDmObserver();
    }, 500);
  }

  // ============ 杜比视界片源：探测与切换 ============
  // B站清晰度编号（qn）：127=8K, 126=杜比视界, 125=HDR, 120=4K, 112=1080P高码率
  const QN_DOLBY_VISION = 126;
  const QN_HDR = 125;

  // 轻提示：不用 alert（会打断播放），三秒后自己淡出
  function toast(msg) {
    try {
      const panel = STATE.panel;
      if (panel && panel.querySelector('.dv-toast')) {
        const old = panel.querySelector('.dv-toast');
        old.textContent = msg;
        old.classList.add('show');
        clearTimeout(STATE._toastTimer);
        STATE._toastTimer = setTimeout(() => old.classList.remove('show'), 2600);
        return;
      }
      if (!panel) { console.log('[B站8K HDR] ' + msg); return; }
      const el = document.createElement('div');
      el.className = 'dv-toast show';
      el.textContent = msg;
      panel.appendChild(el);
      STATE._toastTimer = setTimeout(() => el.classList.remove('show'), 2600);
    } catch (e) { /* ignore */ }
  }

  // 清晰度菜单的文本匹配：只认"杜比视界 / Dolby Vision"。
  // 必须排除音频那栏的"杜比全景声 / Dolby Atmos"——大会员看普通 1080P 也有全景声，
  // 误判会让插件去点一个不存在的画质项，然后静默什么都不发生。
  function matchDolbyVisionText(text) {
    const s = String(text || '');
    if (/全景声|atmos|音效|音频|audio/i.test(s)) return false;
    return /杜比视界|dolby\s*vision|dovi/i.test(s);
  }

  // getSupportedQualityList() 在不同版本里返回数字数组，也可能返回对象数组，统一成数字
  function qualityListToNumbers(list) {
    if (!Array.isArray(list)) return [];
    const out = [];
    for (let i = 0; i < list.length; i++) {
      const it = list[i];
      const raw = (typeof it === 'number') ? it
        : (it && (it.quality !== undefined ? it.quality : (it.qn !== undefined ? it.qn : it.value)));
      const n = (typeof raw === 'string') ? parseInt(raw, 10) : raw;
      if (typeof n === 'number' && isFinite(n) && n > 0 && out.indexOf(n) < 0) out.push(n);
    }
    return out;
  }

  // 页面上的播放器实例。注意 window.player 是 B站自己的全局，不是我们的；
  // 只认同时有 getSupportedQualityList 和 requestQuality 的实现。
  function getPlayerApi() {
    try {
      const p = window.player;
      if (p && typeof p.getSupportedQualityList === 'function' &&
          typeof p.requestQuality === 'function') return p;
    } catch (e) { /* ignore */ }
    return null;
  }

  // 读清晰度菜单里的条目。菜单收起来时条目节点通常还在 DOM 里（只是父级 display:none），
  // 所以不必先把菜单展开。
  function readQualityMenu() {
    const out = [];
    try {
      const items = document.querySelectorAll('.bpx-player-ctrl-quality-menu-item');
      if (!items || !items.length) return out;
      for (let i = 0; i < items.length; i++) {
        const el = items[i];
        const raw = el.getAttribute('data-value')
          || (el.dataset && el.dataset.value)
          || '';
        const qn = parseInt(raw, 10);
        out.push({ qn: isFinite(qn) ? qn : null, text: (el.textContent || '').trim(), el: el });
      }
    } catch (e) { /* ignore */ }
    return out;
  }

  // 杜比视界在 B站是 HEVC(hvc1/hev1) 片源。浏览器解不了 HEVC 时切过去就是
  // 一整块黑屏 + 一次无谓的重新加载，所以先问一句再切。
  function canDecodeHevc() {
    try {
      if (typeof MediaSource !== 'undefined' && typeof MediaSource.isTypeSupported === 'function') {
        if (MediaSource.isTypeSupported('video/mp4; codecs="hvc1.1.6.L120.90"')) return true;
        if (MediaSource.isTypeSupported('video/mp4; codecs="hev1.1.6.L120.90"')) return true;
      }
      const v = document.createElement('video');
      if (v && typeof v.canPlayType === 'function') {
        return v.canPlayType('video/mp4; codecs="hvc1.1.6.L120.90"') !== '';
      }
    } catch (e) { /* ignore */ }
    return false;
  }

  // 探测：返回 {available, qn, source, current, hdr, list}
  //   source='api' → 播放器给出的清晰度列表里有 126
  //   source='dom' → 从菜单文本里匹配到"杜比视界"
  function detectDolbyVisionSource() {
    const info = { available: false, qn: null, source: null, current: null, hdr: false, list: [] };
    const p = getPlayerApi();
    if (p) {
      try {
        info.list = qualityListToNumbers(p.getSupportedQualityList());
        if (info.list.indexOf(QN_HDR) >= 0) info.hdr = true;
        if (info.list.indexOf(QN_DOLBY_VISION) >= 0) {
          info.available = true;
          info.qn = QN_DOLBY_VISION;
          info.source = 'api';
        }
      } catch (e) { /* ignore */ }
      try {
        const q = p.getQuality();
        info.current = (q && (q.realQ || q.nowQ)) || null;
      } catch (e) { /* ignore */ }
    }
    if (!info.available) {
      const items = readQualityMenu();
      if (!info.list.length) {
        for (let i = 0; i < items.length; i++) {
          if (typeof items[i].qn === 'number') info.list.push(items[i].qn);
        }
      }
      for (let i = 0; i < items.length; i++) {
        if (matchDolbyVisionText(items[i].text)) {
          info.available = true;
          info.qn = (typeof items[i].qn === 'number') ? items[i].qn : QN_DOLBY_VISION;
          info.source = 'dom';
          break;
        }
      }
    }
    return info;
  }

  // 面板/弹窗上那行状态文字
  function dvSourceStatusText() {
    const s = STATE._dvSource;
    if (!s || !s.checked) return _t('common.detecting');
    if (!s.available) return _t('panel.dvNone');
    if (s.active) return _t('panel.dvActiveWithQn', { qn: s.qn });
    return _t('panel.dvAvailableSwitch');
  }

  // 切清晰度：优先走播放器 API；API 不认时退回"点菜单项"。
  function requestQuality(qn) {
    const p = getPlayerApi();
    if (p) {
      try {
        p.requestQuality(qn, true);
        return true;
      } catch (e) { /* 落到 DOM 分支 */ }
    }
    const items = readQualityMenu();
    for (let i = 0; i < items.length; i++) {
      if (items[i].qn === qn) {
        try { items[i].el.click(); return true; } catch (e) { /* ignore */ }
      }
    }
    return false;
  }

  function currentQuality() {
    const p = getPlayerApi();
    try {
      const q = p && p.getQuality();
      const v = q && (q.realQ || q.nowQ);
      if (typeof v === 'number' && v > 0) return v;
    } catch (e) { /* ignore */ }
    return null;
  }

  // 一键切杜比视界。切完 2.6 秒回去验尸：播放器没起来就自动退回原清晰度，
  // 否则用户会卡在黑屏上，还得自己去菜单里点回来。
  function switchToDolbyVision() {
    const info = detectDolbyVisionSource();
    STATE._dvSource = {
      available: info.available, qn: info.qn, source: info.source,
      checked: true, active: info.current === QN_DOLBY_VISION
    };

    if (info.current === QN_DOLBY_VISION) {
      toast(_t('toast.dvAlready'));
      syncPanelFromParams();
      return false;
    }
    if (!info.available) {
      toast(_t('toast.dvUnavailable'));
      syncPanelFromParams();
      return false;
    }
    if (!canDecodeHevc()) {
      toast(_t('toast.dvNoHevc'));
      syncPanelFromParams();
      return false;
    }

    const video = STATE.video || document.querySelector('video');
    if (!video) {
      toast(_t('toast.dvNoVideo'));
      return false;
    }

    const prevQn = info.current;
    const token = ++STATE._dvSwitchToken;
    const targetQn = info.qn;
    toast(_t('toast.dvSwitching'));
    if (!requestQuality(targetQn)) {
      toast(_t('toast.dvSwitchFail'));
      return false;
    }

    setTimeout(() => {
      // 期间又点了一次，以最新那次为准
      if (token !== STATE._dvSwitchToken) return;
      const ok = video.videoWidth > 0 && !video.error && video.readyState >= 1;
      if (ok) {
        STATE._dvSource.active = true;
        toast(_t('toast.dvSwitched'));
      } else {
        STATE._dvSource.active = false;
        if (prevQn && prevQn !== targetQn) {
          requestQuality(prevQn);
          toast(_t('toast.dvRevert'));
        } else {
          toast(_t('toast.dvPlayFail'));
        }
      }
      syncPanelFromParams();
    }, 2600);
    return true;
  }

  function syncOptionsOverlayText() {
    const refs = STATE._overlayRefs;
    if (!refs || !refs.box || !refs.box.isConnected) {
      STATE._overlayRefs = null;
      return;
    }
    refs.close.textContent = _t('common.close');
    refs.tabBtn.textContent = _t('overlay.openInTab');
    refs.urlBtn.textContent = refs.copied ? _t('overlay.copied') : _t('overlay.copyLink');
  }

  // 兜底方案：万一后台没响应/被浏览器拦，就在页面里用 iframe 打开设置页
  // （options.html 已登记进 manifest 的 web_accessible_resources，可被同扩展页面嵌入）
  function showOptionsOverlay() {
    let box = document.getElementById('bili8k-options-overlay');
    if (box) {
      STATE._overlayRefs = null;
      box.remove();
      return;
    }
    box = document.createElement('div');
    box.id = 'bili8k-options-overlay';
    box.style.cssText = 'position:fixed;inset:0;z-index:2147483647;background:rgba(8,6,12,.82);'
      + 'backdrop-filter:blur(6px);display:flex;align-items:center;justify-content:center;padding:24px';
    const card = document.createElement('div');
    card.style.cssText = 'position:relative;width:min(1080px,96vw);padding-top:0;height:min(88vh,900px);border-radius:14px;'
      + 'overflow:hidden;box-shadow:0 24px 80px rgba(0,0,0,.6);background:#15121b;border:1px solid rgba(251,114,153,.45)';
    const close = document.createElement('button');
    close.textContent = _t('common.close');
    close.style.cssText = 'position:absolute;right:10px;top:8px;z-index:2;padding:4px 10px;border-radius:8px;'
      + 'border:1px solid rgba(251,114,153,.5);background:#221a26;color:#ffd0df;cursor:pointer;font-size:12px';
    close.addEventListener('click', () => {
      STATE._overlayRefs = null;
      box.remove();
    });
    const BTN_STYLE = 'padding:4px 10px;border-radius:8px;border:1px solid rgba(251,114,153,.5);'
      + 'background:#221a26;color:#ffd0df;cursor:pointer;font-size:12px;line-height:1.4';
    const bar = document.createElement('div');
    bar.style.cssText = 'position:absolute;left:10px;top:8px;z-index:3;display:flex;gap:6px';
    const tabBtn = document.createElement('button');
    tabBtn.textContent = _t('overlay.openInTab');
    tabBtn.style.cssText = BTN_STYLE;
    tabBtn.addEventListener('click', () => {
      try {
        chrome.runtime.sendMessage({ action: 'openOptions' }, (resp) => {
          if (chrome.runtime.lastError || !resp || !resp.ok) {
            window.open(chrome.runtime.getURL('options.html'), '_blank', 'noopener');
          }
        });
      } catch (e) {
        window.open(chrome.runtime.getURL('options.html'), '_blank', 'noopener');
      }
    });
    const urlBtn = document.createElement('button');
    urlBtn.textContent = _t('overlay.copyLink');
    urlBtn.style.cssText = BTN_STYLE;
    const overlayRefs = { box, close, tabBtn, urlBtn, copied: false };
    urlBtn.addEventListener('click', () => {
      const url = chrome.runtime.getURL('options.html');
      try { navigator.clipboard.writeText(url); } catch (e) { /* ignore */ }
      overlayRefs.copied = true;
      urlBtn.textContent = _t('overlay.copied');
      setTimeout(() => {
        overlayRefs.copied = false;
        if (STATE._overlayRefs === overlayRefs) urlBtn.textContent = _t('overlay.copyLink');
      }, 1200);
    });
    const frame = document.createElement('iframe');
    frame.src = chrome.runtime.getURL('options.html');
    frame.style.cssText = 'width:100%;height:100%;border:0;background:#15121b';
    bar.appendChild(tabBtn);
    bar.appendChild(urlBtn);
    card.appendChild(bar);
    card.appendChild(close);
    card.appendChild(frame);
    box.appendChild(card);
    box.addEventListener('click', (e) => {
      if (e.target === box) {
        STATE._overlayRefs = null;
        box.remove();
      }
    });
    document.documentElement.appendChild(box);
    STATE._overlayRefs = overlayRefs;
  }

  // ============ 控制面板 ============
  function createControlPanel() {
    if (STATE.panel) return;

    const panel = document.createElement('div');
    let panelIconUrl = '';
    try {
      if (typeof chrome !== 'undefined' && chrome.runtime && typeof chrome.runtime.getURL === 'function') {
        panelIconUrl = chrome.runtime.getURL('icons/icon48.png');
      }
    } catch (_) {}
    panel.className = 'bilibili-8k-hdr-panel';
    panel.innerHTML = `
      <div class="panel-header">
        <span class="panel-title">${panelIconUrl ? `<img class="panel-icon" src="${panelIconUrl}" alt="">` : ''}<span data-i18n="brand.panelTitle">8K HDR 画质增强</span></span>
        <button class="panel-toggle" title="折叠" data-i18n-title="panel.collapse">—</button>
      </div>
      <div class="panel-body">
        <div class="control-row lang-row" id="row-lang">
          <label data-i18n="panel.language">语言</label>
        </div>
        <div class="control-row">
          <label data-i18n="panel.masterSwitch">总开关</label>
          <label class="switch">
            <input type="checkbox" id="hdr-enabled" checked>
            <span class="slider"></span>
          </label>
        </div>
        <div class="control-row">
          <label><span data-i18n="param.sharpness">锐化强度</span> <span class="val" id="val-sharpness">0.6</span></label>
          <input type="range" id="ctrl-sharpness" min="0" max="1" step="0.05" value="0.6">
        </div>
        <div class="control-row">
          <label><span data-i18n="param.contrast">对比度</span> <span class="val" id="val-contrast">0.15</span></label>
          <input type="range" id="ctrl-contrast" min="0" max="1" step="0.05" value="0.15">
        </div>
        <div class="control-row">
          <label><span data-i18n="param.saturation">饱和度</span> <span class="val" id="val-saturation">0.25</span></label>
          <input type="range" id="ctrl-saturation" min="0" max="1" step="0.05" value="0.25">
        </div>
        <div class="control-row">
          <label><span data-i18n="param.vibrance">自然饱和度</span> <span class="val" id="val-vibrance">0.35</span></label>
          <input type="range" id="ctrl-vibrance" min="0" max="1" step="0.05" value="0.35">
        </div>
        <div class="control-row">
          <label><span data-i18n="param.brightness">亮度</span> <span class="val" id="val-brightness">0.12</span></label>
          <input type="range" id="ctrl-brightness" min="-0.3" max="0.3" step="0.01" value="0.12">
        </div>
        <div class="control-row">
          <label><span data-i18n="param.hdrStrength">HDR色调映射</span> <span class="val" id="val-hdr">0.1</span></label>
          <input type="range" id="ctrl-hdr" min="0" max="1" step="0.05" value="0.1">
        </div>
        <div class="control-row">
          <label><span data-i18n="param.toneCurve">色调曲线</span> <span class="val" id="val-tone">0.4</span></label>
          <input type="range" id="ctrl-tone" min="0" max="1" step="0.05" value="0.4">
        </div>
        <div class="control-row">
          <label><span data-i18n="param.denoise">降噪</span> <span class="val" id="val-denoise">0.2</span></label>
          <input type="range" id="ctrl-denoise" min="0" max="1" step="0.05" value="0.2">
        </div>
        <div class="control-row">
          <label><span data-i18n="param.repair">修复强度（保边去块）</span> <span class="val" id="val-repair">0.35</span></label>
          <input type="range" id="ctrl-repair" min="0" max="1" step="0.05" value="0.35">
        </div>
        <div class="control-row">
          <label><span data-i18n="param.detail">细节增强</span> <span class="val" id="val-detail">0.15</span></label>
          <input type="range" id="ctrl-detail" min="0" max="1" step="0.05" value="0.15">
        </div>
        <div class="control-row">
          <label><span data-i18n="param.dither">去色带抖动</span> <span class="val" id="val-dither">开启</span></label>
          <input type="checkbox" id="ctrl-dither" checked>
        </div>
        <div class="control-row">
          <label><span data-i18n="param.deblock">去块效应（8×8）</span> <span class="val" id="val-deblock">0.45</span></label>
          <input type="range" id="ctrl-deblock" min="0" max="1" step="0.05" value="0.45">
        </div>
        <div class="control-row">
          <label><span data-i18n="param.temporal">AI 降噪（时域）</span> <span class="val" id="val-temporal">0.22</span></label>
          <input type="range" id="ctrl-temporal" min="0" max="1" step="0.01" value="0.22">
        </div>
        <div class="control-row">
          <label><span data-i18n="panel.dlModeLabel">逐帧超分降噪（DL）</span> <span class="val" id="val-dlmode">关闭</span></label>
          <input type="range" id="ctrl-dlmode" min="0" max="2" step="1" value="0">
        </div>
        <div class="control-row">
          <label><span data-i18n="param.dlStrength">超分细节强度</span> <span class="val" id="val-dlstrength">0.6</span></label>
          <input type="range" id="ctrl-dlstrength" min="0" max="1" step="0.05" value="0.6">
        </div>
        <div class="control-row">
          <label><span data-i18n="panel.dlCapLabel">推理分辨率上限</span> <span class="val" id="val-dlcap">1440</span></label>
          <input type="range" id="ctrl-dlcap" min="640" max="3840" step="120" value="1440">
        </div>
        <div class="control-row">
          <label><span data-i18n="param.dvMode">杜比视界（PQ 管线）</span> <span class="val" id="val-dv">关闭</span></label>
          <input type="checkbox" id="ctrl-dv">
        </div>
        <div class="control-row" id="row-dvstrength">
          <label><span data-i18n="param.dvStrength">杜比视界强度</span> <span class="val" id="val-dvstrength">0.85</span></label>
          <input type="range" id="ctrl-dvstrength" min="0" max="1" step="0.05" value="0.85">
        </div>
        <div class="control-row dv-source-row">
          <label><span data-i18n="panel.dvSourceLabel">杜比视界片源</span> <span class="val" id="val-dvsource">检测中…</span></label>
          <button class="dv-source-btn" id="btn-dvsource" type="button" data-i18n="common.switch">切换</button>
        </div>
        <div class="control-row">
          <label><span data-i18n="param.renderScale">渲染倍率</span> <span class="val" id="val-scale">1.0x</span></label>
          <input type="range" id="ctrl-scale" min="1" max="4" step="0.5" value="1">
        </div>
        <div class="control-row">
          <label><span data-i18n="panel.autoBrightness">自适应亮度</span> <span class="val" id="val-autobright"></span></label>
          <label class="switch"><input type="checkbox" id="ctrl-autobright" checked><span class="slider"></span></label>
        </div>
        <div class="control-row">
          <label><span data-i18n="panel.dynLevels">动态色阶（去灰雾）</span> <span class="val" id="val-levels"></span></label>
          <label class="switch"><input type="checkbox" id="ctrl-levels" checked><span class="slider"></span></label>
        </div>
        <div class="control-row">
          <label><span data-i18n="panel.autoPerf">自适应性能</span> <span class="val" id="val-autoperf"></span></label>
          <label class="switch"><input type="checkbox" id="ctrl-autoperf" checked><span class="slider"></span></label>
        </div>
        <div class="preset-row">
          <button class="preset-btn" data-preset="off" data-i18n="preset.off">关闭</button>
          <button class="preset-btn" data-preset="repair" data-i18n="preset.repair">修复</button>
          <button class="preset-btn" data-preset="balanced" data-i18n="preset.balanced">均衡</button>
          <button class="preset-btn" data-preset="cinema" data-i18n="preset.cinema">影院</button>
          <button class="preset-btn" data-preset="hdr" data-i18n="preset.hdr">HDR</button>
          <button class="preset-btn" data-preset="extreme" data-i18n="preset.extreme8k">极致8K</button>
          <button class="preset-btn" data-preset="dolby" data-i18n="preset.dolby">杜比视界</button>
        </div>
        <button class="panel-open-options" id="btn-open-options" type="button" data-i18n="panel.openFullSettings">⚙ 打开完整设置（全部参数）</button>
        <div class="danmaku-color-section">
          <div class="section-label" data-i18n="panel.danmakuColor">弹幕颜色</div>
          <div class="color-row">
            <button class="color-picker-btn" id="color-picker-btn" title="从视频画面取色" data-i18n="panel.pickerBtn" data-i18n-title="panel.pickerTitle">🎨 取色</button>
            <div class="color-preview" id="color-preview" title="当前颜色" data-i18n-title="panel.colorPreviewTitle"></div>
            <div class="color-hex" id="color-hex">原始颜色</div>
            <button class="color-reset-btn" id="color-reset-btn" title="恢复原始颜色" data-i18n="common.reset" data-i18n-title="panel.colorResetTitle">重置</button>
          </div>
          <div class="color-palette" id="color-palette">
            <div class="palette-color" data-color="#ffffff" style="background:#ffffff"></div>
            <div class="palette-color" data-color="#ff0000" style="background:#ff0000"></div>
            <div class="palette-color" data-color="#ff7f00" style="background:#ff7f00"></div>
            <div class="palette-color" data-color="#ffff00" style="background:#ffff00"></div>
            <div class="palette-color" data-color="#00ff00" style="background:#00ff00"></div>
            <div class="palette-color" data-color="#00ffff" style="background:#00ffff"></div>
            <div class="palette-color" data-color="#0000ff" style="background:#0000ff"></div>
            <div class="palette-color" data-color="#8b00ff" style="background:#8b00ff"></div>
            <div class="palette-color" data-color="#ff00ff" style="background:#ff00ff"></div>
            <div class="palette-color" data-color="#ff69b4" style="background:#ff69b4"></div>
            <div class="palette-color" data-color="#8b4513" style="background:#8b4513"></div>
            <div class="palette-color" data-color="#c0c0c0" style="background:#c0c0c0"></div>
          </div>
        </div>
        <div class="info-row">
          <span id="render-info" data-i18n="panel.rendering">渲染中...</span>
        </div>
      </div>
    `;

    const i18nApi = _i18n();
    const langRow = panel.querySelector('#row-lang');
    if (STATE._langPillsUnsub) {
      try { STATE._langPillsUnsub(); } catch (e) {}
      STATE._langPillsUnsub = null;
    }
    if (langRow && i18nApi && typeof i18nApi.buildLangPills === 'function') {
      const pills = i18nApi.buildLangPills('panel-lang-pills');
      langRow.appendChild(pills);
      STATE._langPillsUnsub = pills._xi18nUnsub || null;
    } else if (langRow) {
      langRow.style.display = 'none';
    }
    if (i18nApi && typeof i18nApi.applyDom === 'function') {
      i18nApi.applyDom(panel);
    }

    document.body.appendChild(panel);
    STATE.panel = panel;
    STATE._panelCollapsed = false;

    // 绑定控件
    const bindings = [
      ['sharpness', 'ctrl-sharpness', 'val-sharpness', v => v],
      ['contrast', 'ctrl-contrast', 'val-contrast', v => v],
      ['saturation', 'ctrl-saturation', 'val-saturation', v => v],
      ['vibrance', 'ctrl-vibrance', 'val-vibrance', v => v],
      ['brightness', 'ctrl-brightness', 'val-brightness', v => v],
      ['hdrStrength', 'ctrl-hdr', 'val-hdr', v => v],
      ['toneCurve', 'ctrl-tone', 'val-tone', v => v],
      ['denoise', 'ctrl-denoise', 'val-denoise', v => v],
      ['repair', 'ctrl-repair', 'val-repair', v => v],
      ['detail', 'ctrl-detail', 'val-detail', v => v],
      ['deblock', 'ctrl-deblock', 'val-deblock', v => v],
      ['temporal', 'ctrl-temporal', 'val-temporal', v => v],
    ];

    bindings.forEach(([key, inputId, valId, fmt]) => {
      const input = panel.querySelector('#' + inputId);
      const valEl = panel.querySelector('#' + valId);
      input.addEventListener('input', () => {
        STATE.params[key] = parseFloat(input.value);
        if (key === 'brightness') {
          // 手动拖亮度 = 改基准值，自动亮度的偏移清零重来
          STATE._brightnessBase = STATE.params.brightness;
          STATE._autoOffset = 0;
        }
        valEl.textContent = fmt(input.value);
        // 暂停时渲染会跳过重绘，改参数必须标脏，否则画面不动、看着像没生效
        STATE._dirty = true;
        saveParams();
      });
    });

    // 渲染倍率
    const scaleInput = panel.querySelector('#ctrl-scale');
    const scaleVal = panel.querySelector('#val-scale');
    scaleInput.addEventListener('input', () => {
      STATE.params.renderScale = parseFloat(scaleInput.value);
      scaleVal.textContent = scaleInput.value + 'x';
      resizeCanvas();
      STATE._dirty = true;
      saveParams();
    });

    // 逐帧超分降噪：模式是三档滑块（关 / 每帧 / 隔帧），文案跟着换
    const dlModeInput = panel.querySelector('#ctrl-dlmode');
    const dlModeVal = panel.querySelector('#val-dlmode');
    function dlModeText(v) {
      if (!STATE.dlPass || !STATE.dlPass.available) return _t('common.unavailable');
      const mode = Math.max(0, Math.min(2, Math.round(v)));
      if (mode > 0 && STATE._dlSuspended) return _t('panel.dlSuspended');
      return [_t('common.off'), _t('panel.dlEveryFrame'), _t('panel.dlSkipFrame')][mode] || _t('common.off');
    }
    if (dlModeInput) {
      dlModeInput.value = Math.round(Number(STATE.params.dlMode) || 0);
      if (dlModeVal) dlModeVal.textContent = dlModeText(STATE.params.dlMode);
      dlModeInput.addEventListener('input', () => {
        STATE.params.dlMode = Math.round(parseFloat(dlModeInput.value) || 0);
        if (STATE.params.dlMode > 0) STATE._dlSuspended = false;  // 手动开启即取消挂起
        if (dlModeVal) dlModeVal.textContent = dlModeText(STATE.params.dlMode);
        STATE._dirty = true;
        saveParams();
      });
    }

    const dlStrengthInput = panel.querySelector('#ctrl-dlstrength');
    const dlStrengthVal = panel.querySelector('#val-dlstrength');
    if (dlStrengthInput) {
      dlStrengthInput.addEventListener('input', () => {
        STATE.params.dlStrength = parseFloat(dlStrengthInput.value);
        if (dlStrengthVal) dlStrengthVal.textContent = STATE.params.dlStrength.toFixed(2);
        STATE._dirty = true;
        saveParams();
      });
    }

    // 改上限不用立刻重建目标：render() 下一帧发现尺寸不符会自己重建
    const dlCapInput = panel.querySelector('#ctrl-dlcap');
    const dlCapVal = panel.querySelector('#val-dlcap');
    if (dlCapInput) {
      dlCapInput.addEventListener('input', () => {
        STATE.params.dlCap = parseInt(dlCapInput.value, 10) || PARAM_DEFAULTS.dlCap;
        if (dlCapVal) dlCapVal.textContent = String(STATE.params.dlCap);
        STATE._dirty = true;
        saveParams();
      });
    }

    // 自适应亮度开关
    const autoBrightInput = panel.querySelector('#ctrl-autobright');
    const autoBrightVal = panel.querySelector('#val-autobright');
    if (autoBrightInput) {
      autoBrightInput.checked = STATE.autoBrightness;
      autoBrightInput.addEventListener('change', () => {
        STATE.autoBrightness = autoBrightInput.checked;
        // 重新开启时以当前亮度为基准、偏移归零，别沿用上一次的累积值
        STATE._brightnessBase = STATE.params.brightness;
        STATE._autoOffset = 0;
        autoBrightVal.textContent = autoBrightInput.checked ? _t('common.on') : _t('common.off');
        saveParams();
      });
    }

    // 动态色阶 / 自适应性能
    const levelsInput = panel.querySelector('#ctrl-levels');
    const levelsVal = panel.querySelector('#val-levels');
    if (levelsInput) {
      levelsInput.checked = STATE.params.dynLevels > 0.5;
      levelsInput.addEventListener('change', () => {
        STATE.params.dynLevels = levelsInput.checked ? 1 : 0;
        if (levelsVal) levelsVal.textContent = levelsInput.checked ? _t('common.on') : _t('common.off');
        STATE._dirty = true;
        saveParams();
      });
    }

    const autoPerfInput = panel.querySelector('#ctrl-autoperf');
    const autoPerfVal = panel.querySelector('#val-autoperf');
    if (autoPerfInput) {
      autoPerfInput.checked = STATE.params.autoPerf > 0.5;
      autoPerfInput.addEventListener('change', () => {
        STATE.params.autoPerf = autoPerfInput.checked ? 1 : 0;
        if (autoPerfVal) autoPerfVal.textContent = autoPerfInput.checked ? _t('common.on') : _t('common.off');
        if (!autoPerfInput.checked && STATE._perfStep > 0) {
          // 关掉自适应时要顺手恢复满画质，否则会一直卡在降级档上
          STATE._perfStep = 0;
          STATE._perfBadWindows = 0;
          STATE._perfGoodWindows = 0;
          applyPerfStep();
        }
        saveParams();
      });
    }

    // 去色带抖动
    const ditherInput = panel.querySelector('#ctrl-dither');
    const ditherVal = panel.querySelector('#val-dither');
    if (ditherInput) {
      ditherInput.checked = STATE.params.dither > 0.5;
      ditherInput.addEventListener('change', () => {
        STATE.params.dither = ditherInput.checked ? 1 : 0;
        if (ditherVal) ditherVal.textContent = ditherInput.checked ? _t('common.on') : _t('common.off');
        saveParams();
      });
    }

    // 杜比视界 PQ 管线
    const dvInput = panel.querySelector('#ctrl-dv');
    const dvVal = panel.querySelector('#val-dv');
    if (dvInput) {
      dvInput.checked = STATE.params.dvMode > 0.5;
      dvInput.addEventListener('change', () => {
        STATE.params.dvMode = dvInput.checked ? 1 : 0;
        STATE._dvExposure = 1.0;   // 重新起曝光，避免沿用上一段画面的系数
        STATE._dvPeakNits = 160;   // 峰值元数据同理，重新从保守值开始爬
        STATE._dvHistPrev = null;  // 丢掉旧直方图，否则第一帧会被误判成镜头切换
        if (dvVal) dvVal.textContent = dvInput.checked ? _t('common.on') : _t('common.off');
        STATE._dirty = true;
        saveParams();
      });
    }

    // 杜比视界强度（0 = 只做色彩/锐度，1 = 完整 PQ 管线）
    const dvStrengthInput = panel.querySelector('#ctrl-dvstrength');
    const dvStrengthVal = panel.querySelector('#val-dvstrength');
    if (dvStrengthInput) {
      dvStrengthInput.addEventListener('input', () => {
        STATE.params.dvStrength = parseFloat(dvStrengthInput.value) || 0;
        if (dvStrengthVal) dvStrengthVal.textContent = STATE.params.dvStrength.toFixed(2);
        STATE._dirty = true;
        saveParams();
      });
    }

    // 杜比视界片源切换
    const dvSourceBtn = panel.querySelector('#btn-dvsource');
    if (dvSourceBtn) {
      dvSourceBtn.addEventListener('click', () => {
        switchToDolbyVision();
      });
    }

    // 片源状态：页面刚打开时播放器还没就绪，隔一会儿再探一次（只探一次，不做轮询）
    setTimeout(() => {
      const info = detectDolbyVisionSource();
      STATE._dvSource = {
        available: info.available, qn: info.qn, source: info.source,
        checked: true, active: info.current === QN_DOLBY_VISION
      };
      syncPanelFromParams();
    }, 2500);

    // 总开关
    const enabledInput = panel.querySelector('#hdr-enabled');
    enabledInput.addEventListener('change', () => {
      STATE.enabled = enabledInput.checked;
      applyEnabledState();
      STATE._dirty = true;
      saveParams();
    });

    // 折叠
    const toggleBtn = panel.querySelector('.panel-toggle');
    const body = panel.querySelector('.panel-body');
    let collapsed = false;
    toggleBtn.addEventListener('click', () => {
      collapsed = !collapsed;
      STATE._panelCollapsed = collapsed;
      body.style.display = collapsed ? 'none' : 'block';
      toggleBtn.textContent = collapsed ? '+' : '—';
      toggleBtn.title = collapsed ? _t('panel.expand') : _t('panel.collapse');
    });

    // 预设
    const openOptionsBtn = panel.querySelector('#btn-open-options');
    if (openOptionsBtn) {
      openOptionsBtn.addEventListener('click', () => {
        // 优先让后台开一个真正的标签页（后台发起的导航不受 web_accessible_resources 限制）；
        // 后台不可用 / 没权限时，退回到页内浮层，保证按钮永远有反馈。
        let settled = false;
        const fallback = (why) => {
          if (settled) return;
          settled = true;
          console.log('[B站8K HDR] 打开设置页失败，改用页内浮层:', why || '(无响应)');
          showOptionsOverlay();
        };
        try {
          chrome.runtime.sendMessage({ action: 'openOptions' }, (resp) => {
            if (chrome.runtime.lastError || !resp || !resp.ok) {
              fallback((resp && resp.error) || (chrome.runtime.lastError && chrome.runtime.lastError.message));
            } else {
              settled = true;
              console.log('[B站8K HDR] 已在标签页打开设置:', resp.reused ? '复用已有标签' : '新建标签');
            }
          });
        } catch (e) {
          fallback(e && e.message);
        }
        setTimeout(() => fallback('timeout'), 1200);
      });
    }
    panel.querySelectorAll('.preset-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        const preset = PRESETS[btn.dataset.preset];
        if (!preset) return;
        rememberParams();
        Object.assign(STATE.params, preset);
        // 换预设 = 基准亮度重设，自动亮度的累积偏移清零
        STATE._brightnessBase = STATE.params.brightness;
        STATE._autoOffset = 0;
        STATE._dirty = true;
        // 更新UI
        bindings.forEach(([key, inputId, valId, fmt]) => {
          panel.querySelector('#' + inputId).value = preset[key];
          panel.querySelector('#' + valId).textContent = fmt(preset[key]);
        });
        scaleInput.value = preset.renderScale;
        scaleVal.textContent = preset.renderScale + 'x';
        enabledInput.checked = btn.dataset.preset !== 'off';
        STATE.enabled = btn.dataset.preset !== 'off';
        if (ditherInput) {
          ditherInput.checked = preset.dither > 0.5;
          if (ditherVal) ditherVal.textContent = ditherInput.checked ? _t('common.on') : _t('common.off');
        }
        if (dvInput) {
          dvInput.checked = preset.dvMode > 0.5;
          if (dvVal) dvVal.textContent = dvInput.checked ? _t('common.on') : _t('common.off');
        }
        if (dvStrengthInput) {
          const ds = typeof preset.dvStrength === 'number' ? preset.dvStrength : PARAM_DEFAULTS.dvStrength;
          dvStrengthInput.value = ds;
          if (dvStrengthVal) dvStrengthVal.textContent = ds.toFixed(2);
        }
        applyEnabledState();
        // 换预设等于换了一个场景：动态曝光和时域累积都要从头起，
        // 否则前几秒会沿用上一段画面的曝光和残帧（旧版没重置曝光，切到 HDR 预设会闪一下）
        STATE._dvExposure = 1.0;
        STATE._dvPeakNits = 160;
        STATE._dvHistPrev = null;
        STATE._repairFrames = 0;
        STATE._blackPoint = 0.0;
        STATE._whitePoint = 1.0;
        STATE._dirty = true;
        resizeCanvas();
        saveParams();
      });
    });

    // ============ 弹幕颜色功能 ============
    const colorPickerBtn = panel.querySelector('#color-picker-btn');
    const colorPreview = panel.querySelector('#color-preview');
    const colorResetBtn = panel.querySelector('#color-reset-btn');
    const colorHex = panel.querySelector('#color-hex');
    const paletteColors = panel.querySelectorAll('.palette-color');
    console.log('[B站8K HDR] 取色按钮元素:', colorPickerBtn ? '存在' : '不存在', '色号元素:', colorHex ? '存在' : '不存在');

    // 应用弹幕颜色到所有弹幕元素
    function applyDanmakuColor(color) {
      const dmWraps = document.querySelectorAll('.bpx-player-dm-wrap, .bilibili-player-video-danmaku, .bilibili-danmaku');
      dmWraps.forEach(wrap => {
        wrap.querySelectorAll('.bili-dm, .bilibili-danmaku-item, .danmaku-item, [class*="danmaku"], [class*="dm"]').forEach(el => {
          if (color) {
            el.style.color = color;
            el.style.textShadow = '0 0 2px rgba(0,0,0,0.8), 1px 1px 2px rgba(0,0,0,0.6)';
          } else {
            el.style.color = '';
            el.style.textShadow = '';
          }
        });
      });
    }

    // 监听弹幕层DOM变化，自动应用颜色
    // 观察器挂在 STATE 上，切页时由 disposePageResources 统一断开
    function startDanmakuObserver() {
      if (STATE._dmObserver) return;
      const dmWrap = document.querySelector('.bpx-player-dm-wrap, .bilibili-player-video-danmaku');
      if (!dmWrap) return;
      STATE._dmObserver = new MutationObserver(() => {
        if (STATE.danmakuColor) {
          applyDanmakuColor(STATE.danmakuColor);
        }
      });
      STATE._dmObserver.observe(dmWrap, { childList: true, subtree: true });
    }
    STATE._startDmObserver = startDanmakuObserver;

    // 设置弹幕颜色
    function setDanmakuColor(color) {
      console.log('[B站8K HDR] setDanmakuColor 被调用:', color, 'colorHex元素:', colorHex ? '存在' : '不存在');
      STATE.danmakuColor = color;
      if (color) {
        if (colorPreview) colorPreview.style.background = color;
        if (colorHex) colorHex.textContent = color.toUpperCase();
        applyDanmakuColor(color);
        startDanmakuObserver();
      } else {
        if (colorPreview) colorPreview.style.background = 'transparent';
        if (colorHex) colorHex.textContent = _t('panel.colorOriginal');
        applyDanmakuColor(null);
        if (STATE._dmObserver) { STATE._dmObserver.disconnect(); STATE._dmObserver = null; }
      }
      saveParams();
    }

    // 取色器：用全屏覆盖层方式，彻底避开事件冒泡问题
    let pickerOverlay = null;

    // 取色用的临时 1x1 2D canvas（复用，不每次新建）
    let pickCanvas = null;
    let pickCtx = null;
    function getPickCtx() {
      if (!pickCanvas) {
        pickCanvas = document.createElement('canvas');
        pickCanvas.width = 1;
        pickCanvas.height = 1;
        pickCtx = pickCanvas.getContext('2d', { willReadFrequently: true });
      }
      return pickCtx;
    }

    // 从任意可绘制源（video / WebGL canvas）取 1 个像素
    function samplePixel(source, sw, sh, nx, ny) {
      const ctx = getPickCtx();
      if (!ctx) throw new Error('2D context 不可用');
      const sx = Math.min(sw - 1, Math.max(0, Math.floor(nx * sw)));
      const sy = Math.min(sh - 1, Math.max(0, Math.floor(ny * sh)));
      ctx.clearRect(0, 0, 1, 1);
      ctx.drawImage(source, sx, sy, 1, 1, 0, 0, 1, 1);
      const p = ctx.getImageData(0, 0, 1, 1).data;
      return { r: p[0], g: p[1], b: p[2], a: p[3], sx: sx, sy: sy };
    }

    function pickColorAt(clientX, clientY) {
      if (!STATE.video) {
        console.warn('[B站8K HDR] 取色失败：video不存在');
        return;
      }
      const videoRect = STATE.video.getBoundingClientRect();
      const x = clientX - videoRect.left;
      const y = clientY - videoRect.top;
      console.log('[B站8K HDR] 取色坐标:',
        'click=(' + clientX + ',' + clientY + ')',
        'videoRect=(' + videoRect.left.toFixed(0) + ',' + videoRect.top.toFixed(0) + ' ' + videoRect.width.toFixed(0) + 'x' + videoRect.height.toFixed(0) + ')',
        'relative=(' + x.toFixed(0) + ',' + y.toFixed(0) + ')',
        'inRange=' + (x >= 0 && y >= 0 && x < videoRect.width && y < videoRect.height));
      if (x < 0 || y < 0 || x >= videoRect.width || y >= videoRect.height || videoRect.width <= 0) {
        console.log('[B站8K HDR] 点击不在视频范围内');
        return;
      }
      const nx = x / videoRect.width;
      const ny = y / videoRect.height;
      const vw = STATE.video.videoWidth;
      const vh = STATE.video.videoHeight;
      let pixel = null;
      let sourceUsed = '';
      let note = '';

      // 通道1：直接从 video 当前帧取色（blob/MSE 源的视频不会被跨域污染）
      if (vw > 0 && vh > 0 && STATE.video.readyState >= 2) {
        try {
          pixel = samplePixel(STATE.video, vw, vh, nx, ny);
          sourceUsed = 'video ' + vw + 'x' + vh;
        } catch (e1) {
          note += ' video取色失败(' + e1.message + ')';
        }
      } else {
        note += ' video未就绪(readyState=' + STATE.video.readyState + ', ' + vw + 'x' + vh + ')';
      }

      // 通道2：video 取不到或取到纯黑时，改从增强器自己的 WebGL canvas 取（它就是屏幕上的画面）
      const allBlack = !pixel || (pixel.r === 0 && pixel.g === 0 && pixel.b === 0);
      if (allBlack && STATE.canvas && STATE.canvas.width > 0 && STATE.canvas.height > 0) {
        try {
          const cp = samplePixel(STATE.canvas, STATE.canvas.width, STATE.canvas.height, nx, ny);
          if (!pixel || cp.r || cp.g || cp.b || cp.a) {
            pixel = cp;
            sourceUsed = 'canvas ' + STATE.canvas.width + 'x' + STATE.canvas.height;
          }
        } catch (e2) {
          note += ' canvas取色失败(' + e2.message + ')';
        }
      }

      if (!pixel) {
        console.warn('[B站8K HDR] 取色失败：两个通道都拿不到像素' + note);
        return;
      }
      const hex = '#' + [pixel.r, pixel.g, pixel.b].map(v => v.toString(16).padStart(2, '0')).join('');
      console.log('[B站8K HDR] 取色成功: ' + hex,
        '来源=' + (sourceUsed || '未知'),
        '像素坐标=(' + pixel.sx + ',' + pixel.sy + ')',
        'rgb=(' + pixel.r + ',' + pixel.g + ',' + pixel.b + ')',
        note ? ('备注:' + note) : '');
      setDanmakuColor(hex);
    }

    function activateColorPicker() {
      STATE.colorPickerActive = true;
      colorPickerBtn.classList.add('active');
      colorPickerBtn.textContent = _t('panel.pickerBtnActive');

      // 创建全屏覆盖层，z-index最高，点击事件完全不会传到下面的播放器
      pickerOverlay = document.createElement('div');
      pickerOverlay.style.cssText = `
        position: fixed; top: 0; left: 0; width: 100vw; height: 100vh;
        z-index: 2147483647; cursor: crosshair;
        background: rgba(0,0,0,0.08);
        box-shadow: inset 0 0 0 3px #ff00ff;
        display: flex; align-items: flex-start; justify-content: center;
      `;
      const hint = document.createElement('div');
      hint.textContent = _t('panel.pickerHint');
      hint.style.cssText = 'margin-top:20px; padding:8px 16px; background:#ff00ff; color:#fff; font-size:14px; border-radius:4px; font-family:sans-serif;';
      STATE._pickerHintEl = hint;
      pickerOverlay.appendChild(hint);
      pickerOverlay.addEventListener('mousedown', (e) => {
        e.preventDefault();
        e.stopPropagation();
        console.log('[B站8K HDR] 覆盖层被点击:', e.clientX, e.clientY);
        pickColorAt(e.clientX, e.clientY);
        deactivateColorPicker();
      });
      // 右键或ESC取消
      pickerOverlay.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        deactivateColorPicker();
      });
      document.body.appendChild(pickerOverlay);
      document.addEventListener('keydown', escCancelPicker);
      console.log('[B站8K HDR] 取色器已激活（覆盖层方式）');
    }

    function deactivateColorPicker() {
      STATE.colorPickerActive = false;
      colorPickerBtn.classList.remove('active');
      colorPickerBtn.textContent = _t('panel.pickerBtn');
      STATE._pickerHintEl = null;
      if (pickerOverlay && pickerOverlay.parentNode) {
        pickerOverlay.parentNode.removeChild(pickerOverlay);
      }
      pickerOverlay = null;
      document.removeEventListener('keydown', escCancelPicker);
      console.log('[B站8K HDR] 取色器已关闭');
    }

    function escCancelPicker(e) {
      if (e.key === 'Escape') deactivateColorPicker();
    }

    colorPickerBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      console.log('[B站8K HDR] 取色按钮被点击, 当前状态:', STATE.colorPickerActive);
      if (STATE.colorPickerActive) {
        deactivateColorPicker();
      } else {
        activateColorPicker();
      }
    });

    colorResetBtn.addEventListener('click', () => {
      setDanmakuColor(null);
    });

    // 快捷键 Alt+C 激活取色（不依赖面板按钮）
    if (STATE._panelKeyHandler) document.removeEventListener('keydown', STATE._panelKeyHandler);
    STATE._panelKeyHandler = (e) => {
      if (e.altKey && (e.key === 'c' || e.key === 'C')) {
        e.preventDefault();
        console.log('[B站8K HDR] 快捷键 Alt+C 触发取色');
        if (STATE.colorPickerActive) {
          deactivateColorPicker();
        } else {
          activateColorPicker();
        }
      }
    };
    document.addEventListener('keydown', STATE._panelKeyHandler);

    paletteColors.forEach(swatch => {
      swatch.addEventListener('click', () => {
        setDanmakuColor(swatch.dataset.color);
      });
    });

    // 恢复保存的弹幕颜色
    try {
      STORE.get(['danmakuColor'], (data) => {
        if (data.danmakuColor) {
          setDanmakuColor(data.danmakuColor);
        }
      });
    } catch (e) { /* ignore */ }

    // 渲染信息更新
    function updateRenderInfo() {
      const info = panel.querySelector('#render-info');
      if (!info || !STATE.canvas || !STATE.video) return;
      const parts = [
        _t('panel.infoRender', { w: STATE.canvas.width, h: STATE.canvas.height }),
        _t('panel.infoSource', { w: STATE.video.videoWidth, h: STATE.video.videoHeight })
      ];
      if (STATE.params.dynLevels > 0.5) {
        parts.push(_t('panel.infoLevels', {
          b: Math.round(STATE._blackPoint * 255),
          w: Math.round(STATE._whitePoint * 255)
        }));
      }
      if (STATE._perfStep > 0) {
        parts.push(_t('panel.infoPerfDrop', {
          scale: STATE._perfScale,
          suffix: STATE._perfNoRepair ? (' ' + _t('panel.infoSinglePass')) : ''
        }));
      }
      // 杜比视界开着时把当前峰值元数据露出来，方便判断动态元数据有没有在跟画面走
      if (STATE.params.dvMode > 0.5) {
        const peak = Math.round(STATE._dvPeakNits || 0);
        parts.push(_t('panel.infoPq', {
          peak,
          suffix: STATE._dvSceneCut ? (' ' + _t('panel.infoSceneCut')) : ''
        }));
      }
      parts.push(STATE.video.paused ? _t('panel.infoPaused') : _t('panel.infoPlaying'));
      info.textContent = parts.join(' · ');
      // 片源状态跟着播放器走（用户可能在菜单里自己换了清晰度）
      const dvSourceVal = panel.querySelector('#val-dvsource');
      if (dvSourceVal) dvSourceVal.textContent = dvSourceStatusText();
    }
    STATE._updateRenderInfo = updateRenderInfo;
    if (STATE._panelTimer) clearInterval(STATE._panelTimer);
    STATE._panelTimer = setInterval(updateRenderInfo, 1000);

    // 拖拽 + 位置记忆
    // mousemove/mouseup 挂在 document 上，切页时面板会被销毁重建，
    // 不注销就会越积越多（还握着已经脱离文档的面板）。句柄统一挂 STATE，由 dispose 回收。
    let isDragging = false, dragX = 0, dragY = 0;

    function clampPanelPosition() {
      if (!panel.style.left) return;
      const maxL = Math.max(0, window.innerWidth - panel.offsetWidth);
      const maxT = Math.max(0, window.innerHeight - 48);
      const l = Math.min(Math.max(0, parseInt(panel.style.left) || 0), maxL);
      const t = Math.min(Math.max(0, parseInt(panel.style.top) || 0), maxT);
      panel.style.left = l + 'px';
      panel.style.top = t + 'px';
      panel.style.right = 'auto';
    }

    try {
      STORE.get(['hdrPanelPos'], (r) => {
        const pos = r && r.hdrPanelPos;
        if (pos && typeof pos.left === 'number' && typeof pos.top === 'number') {
          panel.style.left = pos.left + 'px';
          panel.style.top = pos.top + 'px';
          panel.style.right = 'auto';
          panel.style.bottom = 'auto';
          clampPanelPosition();
        }
      });
    } catch (e) { /* ignore */ }

    // 窗口尺寸变化后，记住的位置可能跑到屏幕外
    STATE._panelResizeHandler = () => clampPanelPosition();
    window.addEventListener('resize', STATE._panelResizeHandler);

    panel.querySelector('.panel-header').addEventListener('mousedown', (e) => {
      if (e.target.classList.contains('panel-toggle')) return;
      isDragging = true;
      // 面板默认贴在右下角（bottom 定位），第一次拖动要把 bottom 换算成 top，
      // 否则同时有 top 和 bottom 时盒子会被拉伸
      const rect = panel.getBoundingClientRect();
      dragX = e.clientX - rect.left;
      dragY = e.clientY - rect.top;
      panel.style.left = rect.left + 'px';
      panel.style.top = rect.top + 'px';
      panel.style.right = 'auto';
      panel.style.bottom = 'auto';
      e.preventDefault();
    });

    STATE._panelMoveHandler = (e) => {
      if (!isDragging) return;
      panel.style.left = (e.clientX - dragX) + 'px';
      panel.style.top = (e.clientY - dragY) + 'px';
    };
    STATE._panelUpHandler = () => {
      if (!isDragging) return;
      isDragging = false;
      clampPanelPosition();
      try {
        STORE.set({
          hdrPanelPos: { left: parseInt(panel.style.left) || 0, top: parseInt(panel.style.top) || 0 }
        });
      } catch (e) { /* ignore */ }
    };
    document.addEventListener('mousemove', STATE._panelMoveHandler);
    document.addEventListener('mouseup', STATE._panelUpHandler);

    // 在视频画面右上角添加浮动取色按钮（始终可见，不依赖面板）
    const pickerWrap = STATE.canvas ? STATE.canvas.parentElement : null;
    if (pickerWrap && !pickerWrap.querySelector('.floating-picker-btn')) {
      const floatBtn = document.createElement('button');
      floatBtn.className = 'floating-picker-btn';
      floatBtn.textContent = '🎨';
      floatBtn.title = _t('panel.pickerFloatTitle');
      floatBtn.style.cssText = `
        position: absolute; top: 10px; right: 10px; z-index: 99999;
        width: 36px; height: 36px; border-radius: 50%; border: 2px solid #fff;
        background: rgba(0,0,0,0.6); color: #fff; font-size: 18px; cursor: pointer;
        display: flex; align-items: center; justify-content: center;
        box-shadow: 0 2px 8px rgba(0,0,0,0.5); transition: all 0.2s;
      `;
      floatBtn.addEventListener('mouseenter', () => { floatBtn.style.background = 'rgba(255,0,255,0.8)'; floatBtn.style.transform = 'scale(1.1)'; });
      floatBtn.addEventListener('mouseleave', () => { floatBtn.style.background = 'rgba(0,0,0,0.6)'; floatBtn.style.transform = 'scale(1)'; });
      floatBtn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        console.log('[B站8K HDR] 浮动取色按钮被点击');
        if (STATE.colorPickerActive) {
          deactivateColorPicker();
        } else {
          activateColorPicker();
        }
      });
      pickerWrap.appendChild(floatBtn);
      console.log('[B站8K HDR] 浮动取色按钮已添加到视频画面');
    }

    // 面板 HTML 里写的是默认值，必须用真实参数回填一次，
    // 否则从存储恢复参数后滑块显示的和实际生效的对不上
    syncPanelFromParams();
  }

  // ============ 参数持久化 ============
  let _saveTimer = null;

  function saveParams() {
    rememberParams();
    // 拖动滑块会连续触发 input 事件，合并成一次延迟写入，
    // 避免每移动一像素就写一次存储
    if (_saveTimer) clearTimeout(_saveTimer);
    _saveTimer = setTimeout(flushParams, 250);
  }

  function flushParams() {
    if (_saveTimer) { clearTimeout(_saveTimer); _saveTimer = null; }
    try {
      STORE.set({
        // _version 必须一起写：loadParams 靠它判断参数是否过期，
        // 之前没写，导致每次加载都被当成旧版本丢弃，参数根本存不下来
        hdrParams: Object.assign({}, STATE.params, {
          // 自动亮度只是当前画面的临时偏移，不写进存储：
          // 否则下次启动会从"被提亮过"的亮度开始，再叠一次就过曝
          brightness: STATE.autoBrightness ? STATE._brightnessBase : STATE.params.brightness,
          _version: PARAMS_VERSION
        }),
        hdrEnabled: STATE.enabled,
        autoBrightness: STATE.autoBrightness,
        danmakuColor: STATE.danmakuColor
      }, () => { void chrome.runtime.lastError; });
    } catch (e) { /* ignore */ }
  }

  // 页面隐藏 / 卸载前，把还没落盘的参数写掉
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) flushParams();
  });
  window.addEventListener('pagehide', flushParams);

  // 把读回来的值应用到 STATE / 面板
  function applyLoadedParams(data, fromArea) {
    if (data && data.hdrParams) {
      const savedVer = data.hdrParams._version || 0;
      if (savedVer === PARAMS_VERSION) {
        // 版本匹配，恢复参数（排除内部版本字段）
        const { _version, ...rest } = data.hdrParams;
        Object.assign(STATE.params, rest);
        // 老版本存下来的参数可能缺新字段，补齐默认值，
        // 否则 undefined 会以 NaN 传给 uniform，整屏直接变黑
        Object.keys(PARAM_DEFAULTS).forEach((k) => {
          const v = STATE.params[k];
          if (typeof v !== 'number' || !isFinite(v)) STATE.params[k] = PARAM_DEFAULTS[k];
        });
        // 读回来的 brightness 是基准值；自动亮度的偏移从 0 开始
        STATE._brightnessBase = STATE.params.brightness;
        STATE._autoOffset = 0;
        console.log('[B站8K HDR] 参数已从存储恢复 (' + fromArea + ', v' + savedVer + ')');
      } else {
        // 版本不匹配，废弃旧参数，使用新默认值，并清除旧存储
        console.log('[B站8K HDR] 旧参数版本 v' + savedVer + ' 已废弃，使用新默认值 v' + PARAMS_VERSION);
        try { STORE.remove(['hdrParams']); } catch (e) { /* ignore */ }
      }
    }
    if (data && typeof data.hdrEnabled === 'boolean') STATE.enabled = data.hdrEnabled;
    if (data && typeof data.autoBrightness === 'boolean') STATE.autoBrightness = data.autoBrightness;
    // 参数是异步读回来的，面板可能已经按默认值建好了，这里回填一次
    syncPanelFromParams();
    if (STATE.panel) {
      const ab = STATE.panel.querySelector('#ctrl-autobright');
      const abv = STATE.panel.querySelector('#val-autobright');
      if (ab) ab.checked = STATE.autoBrightness;
      if (abv) abv.textContent = STATE.autoBrightness ? _t('common.on') : _t('common.off');
    }
    STATE._dirty = true;
  }

  function loadParams() {
    try {
      STORE.get(['hdrParams', 'hdrEnabled', 'autoBrightness'], (data) => {
        applyLoadedParams(data, 'local');
        // 一次性迁移：1.2.x 之前参数存在 storage.sync 里，本地还没有就搬过来
        if (!data || !data.hdrParams) {
          try {
            chrome.storage.sync.get(['hdrParams', 'hdrEnabled', 'autoBrightness'], (old) => {
              if (!old || !old.hdrParams) return;
              applyLoadedParams(old, 'sync 迁移');
              flushParams();
              try { chrome.storage.sync.remove(['hdrParams']); } catch (e) { /* ignore */ }
            });
          } catch (e) { /* ignore */ }
        }
      });
    } catch (e) { /* ignore */ }
  }

  // ============ 跨上下文同步（v1.6.1 新增） ============
  // 弹窗/设置页/别的标签页改了参数，已经打开的视频页要立刻跟着变。
  // 之前没有这个监听，改完必须手动刷新页面，很容易被当成"设置不生效"。
  // 自己写存储时同样会触发事件，所以用签名比对挡掉回声，避免和正在拖的滑块打架。
  function paramSig(p) {
    if (!p) return '';
    return Object.keys(PARAM_DEFAULTS)
      .map((k) => k + '=' + (typeof p[k] === 'number' ? String(Math.round(p[k] * 1e4) / 1e4) : String(p[k])))
      .join('|');
  }

  function onStorageChanged(changes, area) {
    if (area !== 'local') return;
    let touched = false;
    if (changes.hdrEnabled && typeof changes.hdrEnabled.newValue === 'boolean' &&
        changes.hdrEnabled.newValue !== STATE.enabled) {
      STATE.enabled = changes.hdrEnabled.newValue;
      STATE._dirty = true;
      applyEnabledState();
      syncPanelFromParams();
      touched = true;
    }
    if (changes.autoBrightness && typeof changes.autoBrightness.newValue === 'boolean' &&
        changes.autoBrightness.newValue !== STATE.autoBrightness) {
      STATE.autoBrightness = changes.autoBrightness.newValue;
      STATE._dirty = true;
      syncPanelFromParams();
      touched = true;
    }
    if (changes.hdrParams && changes.hdrParams.newValue) {
      const incoming = changes.hdrParams.newValue;
      const sameAsMine = paramSig(incoming) === paramSig(STATE.params);
      const sameVersion = Number(incoming._version) === PARAMS_VERSION;
      if (!sameAsMine && sameVersion) {
        Object.assign(STATE.params, incoming);
        // 缺字段/坏值一律回默认，别让一半新一半旧的参数混着用
        Object.keys(PARAM_DEFAULTS).forEach((k) => {
          if (typeof STATE.params[k] !== 'number' || !Number.isFinite(STATE.params[k])) {
            STATE.params[k] = PARAM_DEFAULTS[k];
          }
        });
        STATE._dirty = true;
        syncPanelFromParams();
        console.log('[B站8K HDR] 参数已同步（storage.onChanged）');
        touched = true;
      }
    }
    if (touched) resizeCanvas();
  }

  try {
    if (chrome.storage && chrome.storage.onChanged) {
      chrome.storage.onChanged.addListener(onStorageChanged);
    }
  } catch (e) { /* ignore */ }

  // ============ 判断是否为视频页 ============
  function isVideoPage() {
    const url = location.href;
    // 活动页（/festival/xxx?bvid=BV...）里跑的是同一个 bpx 播放器，视频元素就在
    // .bpx-player-video-wrap 里；以前不在白名单里，用户看到的就是「未在本页面工作」。
    return /bilibili\.com\/video\//.test(url) ||
           /bilibili\.com\/bangumi\//.test(url) ||
           /bilibili\.com\/list\//.test(url) ||
           /bilibili\.com\/(festival|blackboard|opus)\/.*[?&]bvid=/.test(url) ||
           /bilibili\.com\/(festival|blackboard)\//.test(url) ||
           /bilibili\.tv\//.test(url);
  }

  // ============ 应用预设 ============
  // 是否存在“实际生效”的画质参数
  function hasEffectParams(p) {
    if (!p) return false;
    return (p.sharpness > 0 || p.contrast > 0 || p.saturation > 0 || p.vibrance > 0 ||
      p.hdrStrength > 0 || p.toneCurve > 0 || p.denoise > 0 || p.repair > 0 || p.detail > 0 ||
      p.deblock > 0 || p.temporal > 0 || p.dvMode > 0.5 || p.renderScale > 1);
  }

  // 记录最近一次“有效”的参数，关闭后重新打开时用来恢复
  function rememberParams() {
    if (STATE.enabled && hasEffectParams(STATE.params)) {
      STATE._lastGoodParams = Object.assign({}, STATE.params);
    }
  }

  // 把参数回写到控制面板
  function syncPanelFromParams() {
    if (!STATE.panel) return;
    const map = [
      ['sharpness', 'ctrl-sharpness', 'val-sharpness'],
      ['contrast', 'ctrl-contrast', 'val-contrast'],
      ['saturation', 'ctrl-saturation', 'val-saturation'],
      ['vibrance', 'ctrl-vibrance', 'val-vibrance'],
      ['brightness', 'ctrl-brightness', 'val-brightness'],
      ['hdrStrength', 'ctrl-hdr', 'val-hdr'],
      ['toneCurve', 'ctrl-tone', 'val-tone'],
      ['denoise', 'ctrl-denoise', 'val-denoise'],
      ['repair', 'ctrl-repair', 'val-repair'],
      ['detail', 'ctrl-detail', 'val-detail'],
      ['deblock', 'ctrl-deblock', 'val-deblock'],
      ['temporal', 'ctrl-temporal', 'val-temporal']
    ];
    map.forEach(([key, inputId, valId]) => {
      const input = STATE.panel.querySelector('#' + inputId);
      const val = STATE.panel.querySelector('#' + valId);
      const v = Number(STATE.params[key]);
      if (input) input.value = v;
      if (val) val.textContent = String(Math.round(v * 100) / 100);
    });
    const scaleInput = STATE.panel.querySelector('#ctrl-scale');
    const scaleVal = STATE.panel.querySelector('#val-scale');
    if (scaleInput) scaleInput.value = STATE.params.renderScale;
    if (scaleVal) scaleVal.textContent = STATE.params.renderScale + 'x';

    const dlReady = !!(STATE.dlPass && STATE.dlPass.available);
    const dlMode = Math.round(Number(STATE.params.dlMode) || 0);
    const dlModeInput = STATE.panel.querySelector('#ctrl-dlmode');
    const dlModeVal = STATE.panel.querySelector('#val-dlmode');
    if (dlModeInput) dlModeInput.value = dlMode;
    if (dlModeVal) {
      if (!dlReady) dlModeVal.textContent = _t('common.unavailable');
      else if (dlMode > 0 && STATE._dlSuspended) dlModeVal.textContent = _t('panel.dlSuspended');
      else dlModeVal.textContent = [_t('common.off'), _t('panel.dlEveryFrame'), _t('panel.dlSkipFrame')][Math.max(0, Math.min(2, dlMode))] || _t('common.off');
    }
    const dlStrengthInput = STATE.panel.querySelector('#ctrl-dlstrength');
    const dlStrengthVal = STATE.panel.querySelector('#val-dlstrength');
    if (dlStrengthInput) dlStrengthInput.value = STATE.params.dlStrength;
    if (dlStrengthVal) dlStrengthVal.textContent = (Number(STATE.params.dlStrength) || 0).toFixed(2);
    const dlCapInput = STATE.panel.querySelector('#ctrl-dlcap');
    const dlCapVal = STATE.panel.querySelector('#val-dlcap');
    if (dlCapInput) dlCapInput.value = STATE.params.dlCap;
    if (dlCapVal) dlCapVal.textContent = String(STATE.params.dlCap);
    const enabledInput = STATE.panel.querySelector('#hdr-enabled');
    if (enabledInput) enabledInput.checked = STATE.enabled;
    const ditherInput = STATE.panel.querySelector('#ctrl-dither');
    const ditherVal = STATE.panel.querySelector('#val-dither');
    if (ditherInput) ditherInput.checked = STATE.params.dither > 0.5;
    if (ditherVal) ditherVal.textContent = STATE.params.dither > 0.5 ? _t('common.on') : _t('common.off');
    const dvInput = STATE.panel.querySelector('#ctrl-dv');
    const dvVal = STATE.panel.querySelector('#val-dv');
    if (dvInput) dvInput.checked = STATE.params.dvMode > 0.5;
    if (dvVal) dvVal.textContent = STATE.params.dvMode > 0.5 ? _t('common.on') : _t('common.off');
    // 强度滑块只在 PQ 管线开着时有意义，关着就整行灰掉（pointer-events:none 由 CSS 给）
    const dvStrengthInput = STATE.panel.querySelector('#ctrl-dvstrength');
    const dvStrengthVal = STATE.panel.querySelector('#val-dvstrength');
    const dvStrength = Number(STATE.params.dvStrength);
    if (dvStrengthInput) dvStrengthInput.value = isFinite(dvStrength) ? dvStrength : PARAM_DEFAULTS.dvStrength;
    if (dvStrengthVal) {
      dvStrengthVal.textContent = (isFinite(dvStrength) ? dvStrength : PARAM_DEFAULTS.dvStrength).toFixed(2);
    }
    const dvRow = STATE.panel.querySelector('#row-dvstrength');
    if (dvRow) dvRow.classList.toggle('dv-disabled', STATE.params.dvMode <= 0.5);
    const dvSourceVal = STATE.panel.querySelector('#val-dvsource');
    if (dvSourceVal) dvSourceVal.textContent = dvSourceStatusText();
    const dvSourceBtn = STATE.panel.querySelector('#btn-dvsource');
    if (dvSourceBtn) {
      const avail = !!(STATE._dvSource && STATE._dvSource.available);
      dvSourceBtn.disabled = !avail;
      dvSourceBtn.textContent = _t('common.switch');
    }
    const abInput = STATE.panel.querySelector('#ctrl-autobright');
    const abVal = STATE.panel.querySelector('#val-autobright');
    if (abInput) abInput.checked = STATE.autoBrightness;
    if (abVal) abVal.textContent = STATE.autoBrightness ? _t('common.on') : _t('common.off');
    const levelsInput = STATE.panel.querySelector('#ctrl-levels');
    const levelsVal = STATE.panel.querySelector('#val-levels');
    if (levelsInput) levelsInput.checked = STATE.params.dynLevels > 0.5;
    if (levelsVal) levelsVal.textContent = STATE.params.dynLevels > 0.5 ? _t('common.on') : _t('common.off');
    const autoPerfInput = STATE.panel.querySelector('#ctrl-autoperf');
    const autoPerfVal = STATE.panel.querySelector('#val-autoperf');
    if (autoPerfInput) autoPerfInput.checked = STATE.params.autoPerf > 0.5;
    if (autoPerfVal) autoPerfVal.textContent = STATE.params.autoPerf > 0.5 ? _t('common.on') : _t('common.off');
  }

  // 保证 canvas 挂在当前视频容器上，WebGL 上下文失效时重建，然后按当前参数重算尺寸
  function ensurePipeline() {
    const liveVideo = document.querySelector('.bpx-player-video-wrap video, .bilibili-player-video video, .bpx-player-video-area video');
    if (liveVideo) STATE.video = liveVideo;
    if (!STATE.video) return;
    if (!STATE.canvas || !STATE.canvas.isConnected) {
      injectEnhancer();
      return;
    }
    const wrap = STATE.video.closest('.bpx-player-video-wrap, .bilibili-player-video, .bpx-player-video-area')
      || STATE.video.parentElement;
    if (wrap && STATE.canvas.parentElement !== wrap) {
      wrap.style.position = wrap.style.position || 'relative';
      wrap.appendChild(STATE.canvas);
    }
    const glLost = !!STATE.gl && typeof STATE.gl.isContextLost === 'function' && STATE.gl.isContextLost();
    if (glLost || !STATE.gl || !STATE.program) {
      // 对同一个 canvas 再调 getContext 只会拿回那个已丢失的上下文，
      // 必须换一个全新的 canvas 才能拿到新上下文
      let target = STATE.canvas;
      if (glLost && target && target.isConnected && target.replaceWith) {
        const fresh = document.createElement('canvas');
        fresh.className = 'bilibili-8k-hdr-canvas';
        fresh.style.cssText = target.style.cssText;
        fresh.style.display = 'none';
        target.replaceWith(fresh);
        target = fresh;
        STATE.canvas = fresh;
      }
      const rebuilt = initGL(target);
      if (rebuilt) {
        STATE.gl = rebuilt.gl;
        STATE.program = rebuilt.program;
        STATE.programRepair = rebuilt.programRepair;
        STATE.quadBuffer = rebuilt.buffer;
        STATE.texture = rebuilt.texture;
        // 老上下文已经废了，DL 的纹理/程序跟着一起换新的
        STATE.dlPass = rebuilt.dlPass || null;
        STATE.dlModel = null;
        STATE.dlTarget = null;
        STATE._dlTargetW = 0;
        STATE._dlTargetH = 0;
        _dlLoadPromise = null;
        if (STATE.dlPass) loadDLWeights();
        STATE.targetA = null;
        STATE.targetB = null;
        STATE.lastWritten = null;
        STATE._repairFrames = 0;
        console.log('[B站8K HDR] WebGL 上下文已重建');
      }
    }
  }

  // 开关状态同时作用于 canvas 显示、挂载位置、GL 上下文和尺寸
  function applyEnabledState() {
    // 重新打开时要强制画一帧：暂停状态下渲染会跳过重绘，
    // 不标脏的话 canvas 显示出来还是空的（或上一次的旧帧）
    STATE._dirty = true;
    if (!STATE.enabled) {
      if (STATE.canvas) STATE.canvas.style.display = 'none';
      return;
    }
    if (!hasEffectParams(STATE.params) && STATE._lastGoodParams) {
      Object.assign(STATE.params, STATE._lastGoodParams);
      syncPanelFromParams();
    }
    if (!STATE.canvas) {
      injectEnhancer();
      return;
    }
    STATE.canvas.style.display = 'block';
    ensurePipeline();
    resizeCanvas();
  }

  function applyPreset(presetName) {
    const preset = PRESETS[presetName];
    if (!preset) return;
    rememberParams();
    Object.assign(STATE.params, preset);
    // 预设只动解析式那一半：DL 是独立的重计算档，用户自己开的就别被预设改掉。
    // 例外是「关闭」（要真关）和「AI」（就是为它准备的）。
    if (presetName === 'off') STATE.params.dlMode = 0;
    else if (presetName === 'ai') { STATE.params.dlMode = 2; STATE._dlSuspended = false; }
    STATE._brightnessBase = STATE.params.brightness;
    STATE._autoOffset = 0;
    STATE.enabled = presetName !== 'off';
    // 换预设 = 换场景：曝光/时域累积/直方图统计都从头起，避免沿用上一段的数值
    STATE._dvExposure = 1.0;
    STATE._dvPeakNits = 160;
    STATE._dvHistPrev = null;
    STATE._repairFrames = 0;
    STATE._blackPoint = 0.0;
    STATE._whitePoint = 1.0;
    STATE._dirty = true;
    applyEnabledState();
    // 从商店弹窗点预设时，页面里的面板也要跟着变
    syncPanelFromParams();
    resizeCanvas();
    saveParams();
  }

  // ============ 监听消息 ============
  chrome.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
    if (msg.action === 'ping') {
      sendResponse({ pong: true });
    } else if (msg.action === 'toggle' || msg.action === 'toggleEnhancer') {
      STATE.enabled = !STATE.enabled;
      STATE._dirty = true;
      applyEnabledState();
      saveParams();
      sendResponse({ enabled: STATE.enabled, isVideoPage: isVideoPage() });
    } else if (msg.action === 'getStatus') {
      sendResponse({
        enabled: STATE.enabled,
        params: STATE.params,
        resolution: STATE.canvas ? STATE.canvas.width + '×' + STATE.canvas.height : _t('common.waitingVideo'),
        isVideoPage: isVideoPage(),
        hasVideo: !!STATE.video,
        dl: {
          supported: !!(STATE.dlPass && STATE.dlPass.available),
          ready: !!STATE.dlModel,
          mode: Math.round(Number(STATE.params.dlMode) || 0),
          suspended: !!STATE._dlSuspended,
          frames: STATE._dlFrames,
          resolution: STATE.dlTarget ? STATE.dlTarget.w + '×' + STATE.dlTarget.h : null
        },
        dv: {
          available: !!(STATE._dvSource && STATE._dvSource.available),
          qn: (STATE._dvSource && STATE._dvSource.qn) || null,
          active: !!(STATE._dvSource && STATE._dvSource.active),
          peakNits: Math.round(STATE._dvPeakNits || 0)
        }
      });
    } else if (msg.action === 'applyPreset') {
      applyPreset(msg.preset);
      sendResponse({ success: true, enabled: STATE.enabled });
    } else if (msg.action === 'dvStatus') {
      const info = detectDolbyVisionSource();
      STATE._dvSource = {
        available: info.available, qn: info.qn, source: info.source,
        checked: true, active: info.current === QN_DOLBY_VISION
      };
      sendResponse({
        available: info.available,
        qn: info.qn,
        source: info.source,
        current: info.current,
        hdr: info.hdr,
        active: info.current === QN_DOLBY_VISION,
        canDecodeHevc: canDecodeHevc()
      });
    } else if (msg.action === 'dvSwitch') {
      const ok = switchToDolbyVision();
      sendResponse({ success: ok, active: !!(STATE._dvSource && STATE._dvSource.active) });
    }
    return true;
  });

  // ============ 界面语言切换响应 ============
  function refreshI18nUI() {
    const api = _i18n();
    if (STATE.panel && api && typeof api.applyDom === 'function') {
      api.applyDom(STATE.panel);
    }
    syncPanelFromParams();
    if (STATE.panel) {
      const toggleBtn = STATE.panel.querySelector('.panel-toggle');
      if (toggleBtn) toggleBtn.title = STATE._panelCollapsed ? _t('panel.expand') : _t('panel.collapse');
      const pickerBtn = STATE.panel.querySelector('#color-picker-btn');
      if (pickerBtn) {
        pickerBtn.textContent = STATE.colorPickerActive ? _t('panel.pickerBtnActive') : _t('panel.pickerBtn');
      }
      const hexEl = STATE.panel.querySelector('#color-hex');
      if (hexEl && !STATE.danmakuColor) hexEl.textContent = _t('panel.colorOriginal');
    }
    const floatBtn = document.querySelector('.floating-picker-btn');
    if (floatBtn) floatBtn.title = _t('panel.pickerFloatTitle');
    if (STATE._pickerHintEl) STATE._pickerHintEl.textContent = _t('panel.pickerHint');
    syncOptionsOverlayText();
    if (typeof STATE._updateRenderInfo === 'function') STATE._updateRenderInfo();
  }

  try {
    const i18nBoot = _i18n();
    if (i18nBoot) {
      if (typeof i18nBoot.onChange === 'function') {
        i18nBoot.onChange(refreshI18nUI);
      }
      if (typeof i18nBoot.init === 'function') {
        Promise.resolve(i18nBoot.init()).then(refreshI18nUI).catch(() => {});
      }
    }
  } catch (e) { /* ignore */ }

  // ============ 启动 ============
  loadParams();

  // B站是SPA，需要监听路由变化
  let lastUrl = location.href;
  let injectTimer = null;
  const observer = new MutationObserver(function () {
    if (location.href !== lastUrl) {
      lastUrl = location.href;
      // 清理旧的 canvas、面板，以及挂在它们身上的监听器 / 定时器 / WebGL 上下文
      disposePageResources();
      releaseGL();
      if (STATE.canvas) {
        STATE.canvas.remove();
        STATE.canvas = null;
      }
      STATE.video = null;
      STATE._injectRetries = 0;
      STATE._injectWarned = false;
      if (STATE._langPillsUnsub) {
        try { STATE._langPillsUnsub(); } catch (e) {}
        STATE._langPillsUnsub = null;
      }
      if (STATE.panel) {
        STATE.panel.remove();
        STATE.panel = null;
      }
      STATE._updateRenderInfo = null;
      if (injectTimer) clearTimeout(injectTimer);
      // 只在视频页注入
      if (isVideoPage()) {
        injectTimer = setTimeout(injectEnhancer, 1500);
      }
    }
  });
  if (document.body) {
    observer.observe(document.body, { childList: true, subtree: true });
  } else {
    document.addEventListener('DOMContentLoaded', () => {
      observer.observe(document.body, { childList: true, subtree: true });
    });
  }

  // 初始注入（只在视频页）
  if (isVideoPage()) {
    if (document.readyState === 'complete') {
      setTimeout(injectEnhancer, 1000);
    } else {
      window.addEventListener('load', function () { setTimeout(injectEnhancer, 1000); });
    }
  }

  // 调试/自动化测试入口。
  // 内容脚本运行在 isolated world，页面控制台默认看不到；在 DevTools 右上角的
  // 执行上下文下拉框里切成"B站8K HDR画质增强器"就能访问。
  try {
    window.__bili8kHdrDebug = {
      STATE, PARAM_DEFAULTS, PRESETS, PERF_LADDER,
      // 版本号也导出：测试不该把 6/7 这种常量写死，否则每次升版都要改断言
      PARAMS_VERSION,
      // 深度学习：面板/状态与降级链要能被单独验证
      dlWanted, loadDLWeights, onStorageChanged, paramSig,
      histPercentile, adjustPerf, applyPerfStep, targetSizeFor,
      contentSampleRect, nextAutoBrightness, applyPreset,
      // 杜比视界：动态元数据 + 片源探测/切换
      peakNitsFromEncoded, histDistance, DV_PEAK_PERCENTILE, DV_PEAK_MIN_NITS, DV_PEAK_MAX_NITS,
      DV_SCENE_CUT_THRESHOLD, QN_DOLBY_VISION,
      matchDolbyVisionText, qualityListToNumbers, canDecodeHevc,
      detectDolbyVisionSource, dvSourceStatusText, switchToDolbyVision, currentQuality
    };
  } catch (e) { /* ignore */ }

  console.log('%c[B站8K HDR画质增强器] 已加载 - 作者：斧乃木余接', 'color: #fb7299; font-weight: bold;');
  console.log('[B站8K HDR] 取色模块: video + WebGL canvas 双通道 (build 2026-11-05)');
})();

