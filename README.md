<div align="center">

<img src="icons/icon128.png" alt="B站8K HDR画质增强器" width="112" height="112" />

# B站8K HDR画质增强器（Bilibili 8K HDR Enhancer）

**WebGL2 两遍渲染 · 4×4 小数相位 Lanczos · 真 ST.2084 杜比视界 PQ · 本地卷积残差超分降噪**

[![Release v2.1.1](https://img.shields.io/badge/Release-v2.1.1-1A73E8.svg?logo=github)](https://github.com/mooncancer0721-max/bilibili-8k-hdr-enhancer/releases/tag/v2.1.1)
[![License: MITNC-1.1](https://img.shields.io/badge/License-MITNC--1.1-EA4335.svg)](LICENSE)
![Chrome MV3](https://img.shields.io/badge/Chrome-Manifest%20V3-4285F4.svg?logo=googlechrome&logoColor=white)
![Tech: WebGL2 + PyTorch](https://img.shields.io/badge/Stack-WebGL2%20%7C%20FP16%20CNN-FBBC05.svg)
![Tests: Passing](https://img.shields.io/badge/Tests-Unit%20%7C%20DL%20%7C%20i18n-34A853.svg)

[快速安装](#安装方法) · [多语言](#language--语言--言語) · [渲染管线](#架构与渲染管线) · [图标与界面](#google-material-design-3-界面与图标) · [核心功能](#核心功能详解) · [深度学习超分](#深度学习逐帧超分降噪) · [仓库结构](#仓库结构) · [开发与测试](#运行测试与本地打包) · [常见问题](#常见问题faq) · [许可协议](#许可协议mitnc-11)

</div>

---

## 简介

**B站8K HDR画质增强器** 是一款基于 **WebGL / WebGL2 着色器** 的 B 站视频实时画质增强 Chrome 扩展（作者：**斧乃木余接**）。它采用「**源分辨率修复 → 可选本地卷积残差超分 → 放大与 HDR/PQ 调色**」多遍管线，在不增加任何网络流量、不依赖 WebGPU 或外部推理框架的前提下，直接在你的本地 GPU 上修复低码率压缩块效应、噪点与暗部色带。

## Language / 语言 / 言語

扩展界面支持 **简体中文 (`zh-CN`)**、**繁體中文 (`zh-TW`)**、**English (`en`)**、**日本語 (`ja`)** 即时切换（默认跟随浏览器语言，设置仅写入 `chrome.storage.local` 的 `uiLang` 键）：

- **弹窗 (`popup.html`)**：状态行内置语言下拉框（跟随浏览器 / 简体中文 / 繁體中文 / English / 日本語）。
- **设置页 (`options.html`)**：顶部搜索栏旁提供语言下拉框，切换后全部标签、说明、导航与状态栏实时更新。
- **视频浮层面板 (`content.js`)**：面板内提供紧凑分段胶囊按钮 `中 / EN / 日`，不触发拖拽，跨标签页同步生效。
- **扩展元数据 (`_locales/`)**：`manifest.json` 使用 `default_locale: "zh_CN"` 与 `__MSG_*__`，在 Chrome 扩展页和工具栏自动显示对应语言名称与简介。

### 为什么选择它？

| 对比维度 | 常规单遍滤镜 / 简单 sharpen | 本插件（Bilibili 8K HDR Enhancer） |
| --- | --- | --- |
| **放大算法** | 双线性插值（或错误整数偏移核） | **真 4×4 小数相位 Lanczos** 放大，清晰不过冲 |
| **修复顺序** | 放大后再降噪，伪影一起被放大 | **两遍渲染**：先在源分辨率做 8×8 去块与保边降噪，再放大调色 |
| **时域降噪防残影** | 简单帧平均，画面平移拖影严重 | **±1px 块匹配运动估计 + 有界时域累积**，静止更净、运动不糊 |
| **HDR / 杜比视界** | 简单的 gamma / 饱和度拉高 | **真 SMPTE ST.2084 PQ 管线** + **逐场景直方图峰值元数据** + qn 126 片源探测 |
| **AI 超分降噪** | 依赖重型 WebGPU 或云端上传 | 内置 **4 层 3×3 fp16 卷积网络（3.3 KB）**，片元着色器本地分块推理，**零联网** |
| **性能与省电** | 暂停仍空转 GPU，掉帧无保护 | **rVFC 帧去重** + **暂停跳过管线** + **自适应降档** + 不支持时无感降级 |
| **开源与透明度** | 闭源或仅截图宣传 | 源码公开，采用 [`MITNC-1.1`](LICENSE) 协议，附 **单元测试 + i18n 契约测试 + 真 Chromium Shader E2E 数值证明** |

---

## 架构与渲染管线

```mermaid
flowchart LR
    A["B站源视频帧<br/>(rVFC 真实帧号去重)"] --> B["Pass 1 · 源分辨率修复<br/>(8×8 去块 + 9 抽头双边降噪 + 运动估计时域累积)"]
    B --> C{"是否启用 AI 超分<br/>(支持 WebGL2 浮点纹理)"}
    C -->|"是 (隔帧 / 每帧)"| D["Pass 1.5 · 本地卷积残差超分<br/>(512×512 分块 + 8px halo + RGBA32F 权重)"]
    C -->|"否 / 自动降级"| E["Pass 2 · 放大与调色 (最高 8K)"]
    D --> E
    E --> F["4×4 小数相位 Lanczos + CAS 锐化<br/>+ 动态色阶 + ACES / ST.2084 PQ + 去色带抖动"]
    F --> G["Canvas 实时输出<br/>(暂停省电 / 自适应性能梯子)"]
```

- **算力开销**：`Pass 1` 约 12 次采样/像素（源分辨率），`Pass 2` 约 17 次/像素（输出分辨率）；`Pass 1.5` 默认隔帧推理，在 `1440p` 输出下约 **3–5 ms/帧**（RTX 5070 Ti 笔记本参考值）。

---

## Google Material Design 3 界面与图标

UI 已全面升级为 **Google Material Design 3 浅色毛玻璃**风格（`#F0F4F9` 画布、`#0B57D0` Google Blue、`#C2E7FF` 容器、M3 对勾开关、Outlined 控件、Extended FAB 主按钮与反色 Snackbar 提示），悬浮控制面板默认贴右下角，避免与 **B站优化助手** 面板重叠：

| 图标预览 | 设计语言与尺寸 |
| :---: | --- |
| <img src="icons/icon128.png" alt="B站8K HDR画质增强器图标" width="72" /> | **Google Calendar 同源无边框四色折角方块 `8K`**：纯平蓝/黄/绿边框 + 右下红 45° 折角 + 几何谷歌蓝 `#1A73E8` 复合遮罩 `8K`；导出 `16 / 48 / 128 px` 纯透明 RGBA，兼顾深浅色 Chrome 工具栏 |

---

## 安装方法

### 方式一：下载开箱即用版本（推荐）

1. 前往 **[GitHub Releases（v2.1.1）](https://github.com/mooncancer0721-max/bilibili-8k-hdr-enhancer/releases/tag/v2.1.1)** 下载压缩包（`B.8K-HDR.-v2.1.1.zip`）。
2. 解压至任意固定文件夹（确保根目录直接包含 `manifest.json`）。
3. 打开 Chrome 访问 `chrome://extensions/`，开启右上角 **「开发者模式」**。
4. 点击 **「加载已解压的扩展程序」**，选择解压后的文件夹。
5. 打开任意 B 站视频页面，通过弹窗或右下角控制面板选择预设即可生效。

> **提示**：GitHub Release 附件名会自动过滤中文字符显示为 `B.8K-HDR.-v2.1.1.zip`，包内文件完整无损。

### 方式二：从源码克隆与本地打包

```powershell
# 1. 克隆仓库
git clone https://github.com/mooncancer0721-max/bilibili-8k-hdr-enhancer.git
cd bilibili-8k-hdr-enhancer

# 2. 打包生成 dist/B站8K-HDR画质增强器-v2.1.1.zip（自动校验 manifest 无 BOM 且排除测试与训练集）
powershell -NoProfile -ExecutionPolicy Bypass -File build.ps1
```

---

## 核心功能详解

### 1. 八档画质预设与性能建议
- **关闭**：完全跳过增强管线，零额外开销。
- **修复（1×）**：低码率/老番专用，**色彩中性**（对比度/饱和度/亮度全为 `0`），只做去块/降噪/锐化，不偏色、肤色不发白。
- **均衡（1×）**：画质与性能平衡，适合多数电脑。
- **影院（1×）**：强化色彩与 HDR 观感，适合电影/番剧。
- **HDR（1×）**：PQ 风格调色，适合 HDR 片源与暗场画面。
- **杜比视界（1×）**：完整 **ST.2084 PQ 管线**（强度 `1.0`）+ 逐场景动态峰值；可配合一键切换 `qn 126` 杜比视界片源（需大会员 + HEVC 解码，切完 `2.6s` 自动验尸，失败自动回退原档位）。
- **AI 超分（1×，隔帧）**：启用本地卷积网络修复低码率模糊与块噪声，并压低解析式锐化避免二次过锐。
- **极致8K（2.5×）**：最高支持 `4×` 渲染倍率（缓冲区上限 `7680×4320`），推荐独立显卡使用。

### 2. 参数说明一览

| 参数 | 范围 | 说明 |
| --- | :---: | --- |
| 锐化强度 | `0–1` | 对比度自适应锐化（CAS），高反差边缘自动收敛防白边光晕 |
| 对比度 | `0–1` | S 曲线明暗对比，端点固定在 `0 / 1`，不推爆高光 |
| 饱和度 | `0–1` | 全局色彩鲜艳度调整 |
| 自然饱和度 | `0–1` | 智能增强低饱和区域，肤色更自然 |
| 亮度 | `-0.3–0.3` | 整体亮度微调（仅在显示空间加一次） |
| HDR 色调映射 | `0–1` | ACES 近似曲线 + 高光肩部，高光不溢出 |
| 色调曲线 | `0–1` | 暗部幂函数提亮 + 高光肩部，连续无台阶 |
| 降噪 | `0–1` | 9 抽头双边保边滤波 |
| 修复强度 | `0–1` | 修复档核心：保边去块/去噪 |
| 细节增强 | `0–1` | 仅作用于中间调的局部对比，不放大暗部噪点 |
| 去色带抖动 | 开关 | 三角分布 8bit 抖动，消除暗部渐变台阶 |
| 去块效应 | `0–1` | 8×8 压缩块边界 ±1px 智能平滑，真实边缘不动 |
| AI 降噪 | `0–1` | ±1px 块匹配运动估计的有界时域累积（默认 `0.22`），防拖影残影 |
| 杜比视界（PQ 管线） | 开关 | 真 SMPTE ST.2084 绝对亮度管线 + 每 20 帧直方图 99.5% 分位动态峰值 |
| 杜比视界强度 | `0–1` | PQ 管线混合比例（默认 `0.85`） |
| 杜比视界片源 | 按钮 | 探测并切换 `qn 126` 杜比视界 / `125` HDR（排除「杜比全景声」音频档） |
| 动态色阶（去灰雾） | 开关 | 每 20 帧按 `1.5% / 98%` 分位估黑白点做色阶拉伸，黑场自动跳过 |
| 自适应亮度 | 自动 | 仅统计视频内容区（排除黑边），在基准亮度上有界微调（`-0.06 ~ +0.10`） |
| 自适应性能 | 开关 | 掉帧自动降档（`×0.85 → ×0.75 → 关修复 pass`），恢复后自动升回 |
| AI 超分降噪 | 关 / 每帧 / 隔帧 | 本地卷积网络逐帧推理；不支持浮点纹理时自动退回解析式管线 |
| AI 超分强度 | `0–1` | 残差加回比例（默认 `0.6`） |
| AI 超分上限 | `640–3840` | 推理宽度上限（默认 `1440`），避免 4K 原片直接铺满吃爆算力 |
| 渲染倍率 | `1–4×` | 内部渲染倍率，`4× ≈ 8K` |

---

## 深度学习逐帧超分降噪

- **网络结构**：`conv3x3(3→8) + ReLU` → `conv3x3(8→8) + ReLU` → `conv3x3(8→8) + ReLU` → `conv3x3(8→3)`（无激活，输出残差），`clamp01(bicubic基线 + 残差 × 强度)`；感受野为 `9`，分块 `512×512` 配合 `8px` halo 消除块缝暗线。
- **随包权重**：`dl/weights/sr2x.bin`（`3.3 KB` fp16）+ `sr2x.json`。在 DIV2K 高清集（780 训练 / 20 验证）上模拟 B 站退化链（bicubic 2× 下采样 + 高斯模糊 + 8×8 网格量化 + 高斯噪声）训练，验证集 PSNR 实测 **`30.73 dB` vs bicubic `28.96 dB`（`+1.77 dB`）**。
- **数值对齐证明**：`tests/dl-gpu-test.js` 在真实 Chromium 里通过 `strength=1 - strength=0` 提取纯 GPU 网络残差并与 CPU 参考实现逐通道比对——`1280×640`（3×2 分块）实测 `26508` 个通道值最大偏差 **`1/255`**、平均 **`0.41/255`**、块缝跳变 **`0/255`**。

### 支持条件与自动降级

| 环境条件 | 运行行为 |
| --- | --- |
| WebGL2 + `EXT_color_buffer_float` / half_float | 正常执行本地卷积超分降噪 |
| 仅 WebGL1 / 无浮点渲染目标 | `createSRPass()` 返回 `null`，面板显示「不可用」，自动走解析式两遍渲染 |
| 权重加载失败 | 标记不可用并关闭开关，不反复重试刷屏 |
| 自适应性能降到末档 | 临时挂起 DL（保留参数不落盘），帧率恢复后自动开启 |

### 重新训练（可选）

> 注：约 3.8 GB 的 `dl/data/DIV2K*` 训练集已通过 `.gitignore` 排除，如需自行重训请按如下步骤准备数据：

```bash
python dl/train/pipeline.py --iters 12000
node tests/dl-test.js       # CPU 与 PyTorch 对齐（|diff| <= 2e-3）
node tests/dl-gpu-test.js   # GPU 着色器与 CPU 逐通道对齐
```

---

## 仓库结构

```text
.
├── manifest.json                  # MV3 清单（v2.1.1，无 UTF-8 BOM，default_locale: zh_CN）
├── i18n.js                        # 共享多语言词典与 DOM/存储同步（zh-CN / en / ja）
├── _locales/                      # Chrome 扩展名称与简介多语言清单（zh_CN / en / ja）
├── background.js                  # 后台服务与弹窗/标签页消息转发
├── content.js / content.css       # WebGL 渲染核心与 Google M3 浮层控制面板
├── popup.html / .css / .js        # 360px Google M3 浅色毛玻璃弹窗
├── options.html / .css / .js      # 侧栏分组设置页
├── options-nav.js                 # 设置页导航、高亮与搜索
├── dl/
│   ├── srnet.js                   # 权重解析与 CPU 参考实现
│   ├── dl-pass.js                 # WebGL2 分块推理管线
│   ├── weights/                   # sr2x.bin / sr2x.json（随包发布）+ sr2x.pt
│   ├── train/                     # PyTorch 训练与导出脚本（不进发布包）
│   └── tests/fixture.json         # PyTorch 与 JS 数值对齐样本
├── tests/
│   ├── unit-test.js               # 逻辑与回归测试
│   ├── dl-test.js                 # 深度学习管线测试
│   ├── i18n-test.js               # 多语言契约、词典一致性与清单校验测试
│   ├── shader-test.js             # 真实 Chromium 着色器与像素测试
│   └── dl-gpu-test.js             # GPU 卷积推理数学对齐测试
├── icons/                         # 无边框四色折角 8K 图标（SVG + 16/48/128 PNG）
├── assets/                        # 背景光斑静态资源
├── build.ps1                      # 打包与完整性校验脚本
├── CHANGELOG.md                   # 完整版本更新日志
├── LICENSE                        # MITNC-1.1 完整协议文本
└── README.md                      # 本自述文件
```

---

## 运行测试与本地打包

```powershell
# 逻辑、深度学习与多语言单元测试
node tests/unit-test.js
node tests/dl-test.js
node tests/i18n-test.js

# 真实 Chromium 着色器与 GPU 对齐测试
node tests/shader-test.js
node tests/dl-gpu-test.js

# 打包发布 ZIP（输出 dist/B站8K-HDR画质增强器-v2.1.1.zip）
powershell -NoProfile -ExecutionPolicy Bypass -File build.ps1
```

---

## 常见问题（FAQ）

<details>
<summary><b>1. 这是真正的 AI 超分吗？</b></summary>

是——`v1.6.0` 起内置自训练的 4 层 3×3 卷积残差网络（fp16 权重 `3.3 KB`），由片元着色器在本地 GPU 推理，零联网、不依赖 WebGPU。它专注在 3–5 ms 内压掉低码率块效应和噪点并补回细节，其余放大工作交给 4×4 Lanczos。
</details>

<details>
<summary><b>2. 会增加 B 站播放流量吗？</b></summary>

不会。全部计算都在本地 GPU 完成，不下载任何额外视频数据（除非你手动点击切换 `qn 126` 杜比视界原片档位）。
</details>

<details>
<summary><b>3. 播放卡顿怎么调整？</b></summary>

优先把「渲染倍率」降回 `1×`，或将「AI 超分降噪」切至「隔帧」/「关闭」、把「AI 降噪」与「修复强度」设为 `0`（自动退回轻量单遍渲染）。
</details>

<details>
<summary><b>4. 为什么刚切换视频时控制面板没立刻出来？</b></summary>

B 站为单页应用（SPA），切页后通常需要 1–2 秒完成重新挂载；若长时间未出现，刷新页面即可。
</details>

<details>
<summary><b>5. 为什么 GitHub 右侧栏把许可协议显示为 Other？</b></summary>

本仓库采用的 `MITNC-1.1` 属于 **Source-Available（源码可用）** 自定义许可协议，并非 OSI 认证的官方开源协议，因此 GitHub 统一显示为 `Other`。但对普通个人与正常商业企业，它的使用与商用权限与标准 MIT 基本一致。
</details>

---

## 近期更新日志（Changelog）

- **`v2.1.1`**：新增繁體中文（`zh-TW`）界面支持与 `_locales/zh_TW/messages.json`（自动识别 `zh-TW`/`zh-HK`/`zh-MO`/`zh-Hant`），悬浮面板语言胶囊升级为 `简 / 繁 / EN / 日`。
- **`v2.1.0`**：新增简体中文 / English / 日本語三语界面实时切换（`i18n.js` + `_locales/`），并修复悬浮面板预设按钮绑定。
- **`v2.0.2`**：UI 全面升级为 Google Material Design 3 浅色毛玻璃 + 无边框四色折角 `8K` 新图标。
- **`v2.0.1`**：移除 `manifest.json` UTF-8 BOM 与历史字幕残留，补全 `toggle / dvStatus / dvSwitch` 消息转发。
- **`v2.0.0`**：版本号满十进位，恢复署名「斧乃木余接」。
- **`v1.9.8`**：修复分块越界与边缘块 UV 错位，新增 `requestVideoFrameCallback` 真实帧去重。

完整记录见 [CHANGELOG.md](CHANGELOG.md)。

---

## 许可协议（`MITNC-1.1`）

本仓库采用 **[MIT + No Capture License (`MITNC-1.1`)](LICENSE)**（SPDX 标识：`LicenseRef-MITNC-1.1`）。

> **重要说明：`NC` 代表的是 `No Capture`（反圈占），而不是知识共享协议里的 `NonCommercial`（非商用）。**

- **对于普通个人、开发者、科研人员、中小团队及正常商业公司**：你可以免费使用、复制、修改、合并、发布、分发、再许可并**用于商业用途**（含闭源商用与转售），只需保留版权声明、SPDX 标识与完整 `LICENSE` 文本即可。
- **排除对象（Excluded Parties）**：仅排除符合协议第 2(a) 条定义的“Controlled Group”——即利用公开第三方作品训练通用 AI 模型，同时对其模型实施**不对称研究限制**或**不对称 VIP 封闭门控**的 AI 实验室及其受控关联方（以及相关抓取、训练与托管链路）。
- **关于用户自用 AI 工具**：非排除用户仍可出于自身目的将本仓库代码粘贴至任何 AI 服务中辅助阅读或开发，但该服务仅获准进行临时会话推理，不享有保留、训练、评估、基准测试或蒸馏的权利。
- **开源属性声明**：`MITNC-1.1` 为 **Source-Available（源码可用）** 协议，非 OSI 认证的官方开源协议；完整条款以根目录 [LICENSE](LICENSE) 为准，本说明不构成法律意见。
