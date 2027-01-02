/* Bilibili 8K HDR Enhancer - UI i18n (zh-CN / zh-TW / en / ja)
 * Plain IIFE script; exposes globalThis.XI18N and CommonJS export for Node tests.
 * Never uses innerHTML; persists user choice in chrome.storage.local only.
 */
(function () {
  'use strict';

  var STORAGE_KEY = 'uiLang';
  var LANGS = ['zh-CN', 'zh-TW', 'en', 'ja'];
  var SETTING_VALUES = ['auto', 'zh-CN', 'zh-TW', 'en', 'ja'];

  var DICTS = {
    'zh-CN': {
      'lang.label': '界面语言',
      'lang.auto': '跟随浏览器',

      'common.on': '开启',
      'common.off': '关闭',
      'common.close': '关闭',
      'common.reset': '重置',
      'common.switch': '切换',
      'common.detecting': '检测中…',
      'common.unavailable': '不可用',
      'common.waitingVideo': '等待视频加载',

      'brand.popupTitle': 'B站 8K HDR',
      'brand.popupSubtitle': '画质增强器',
      'brand.optionsPageTitle': 'B站8K HDR 画质增强器 · 设置',
      'brand.optionsBrandSubtitle': '画质增强器',
      'brand.panelTitle': '8K HDR 画质增强',

      'popup.pageTitle': 'B站8K HDR画质增强器',
      'popup.liveOn': '增强中',
      'popup.liveOff': '已关闭',
      'popup.sourceLabel': '源',
      'popup.quickPresets': '快速预设',
      'popup.openBiliPage': '请打开B站视频页',
      'popup.waitingVideoLoading': '等待视频加载…',
      'popup.scaleUpscale': '{scale}x 超分',
      'popup.rowAi': 'AI 超分降噪',
      'popup.rowDvSource': '杜比视界片源',
      'popup.dlUnsupported': '显卡不支持',
      'popup.dlNotReady': '权重未加载',
      'popup.dlIdle': '可用 · 未开启',
      'popup.dlSuspended': '暂停（性能不足）',
      'popup.dlEveryFrame': '每帧',
      'popup.dlSkipFrame': '隔帧',
      'popup.dvActive': '已启用',
      'popup.dvAvailable': '有杜比视界版本',
      'popup.dvNone': '无此片源',
      'popup.dvSwitching': '切换中…',
      'popup.openOptions': '打开完整设置',
      'popup.footer': '极致 8K 需要高性能显卡 · 参数自动保存',

      'preset.off': '关闭',
      'preset.repair': '修复',
      'preset.balanced': '均衡',
      'preset.cinema': '影院',
      'preset.hdr': 'HDR',
      'preset.dolby': '杜比视界',
      'preset.extreme': '极致',
      'preset.extreme8k': '极致8K',
      'preset.ai': 'AI 超分',
      'preset.desc.repair': '去块降噪 + 去色带，低码率片源首选',
      'preset.desc.ai': '本地卷积网络逐帧补细节，需要 WebGL2 浮点纹理',
      'preset.desc.hdr': '杜比风格色调映射 + 动态曝光',
      'preset.desc.dolby': '真 PQ（ST.2084）管线，逐场景算峰值，SDR 片源也能用',
      'preset.desc.cinema': '电影感 HDR 色调，暗部更沉',
      'preset.desc.balanced': '画质与性能平衡，日常挂机档',
      'preset.desc.extreme': '4 倍超分 + 全增强，需要高性能显卡',
      'preset.desc.off': '完全旁路，输出原始画质',

      'param.sharpness': '锐化强度',
      'param.contrast': '对比度',
      'param.saturation': '饱和度',
      'param.vibrance': '自然饱和度',
      'param.brightness': '亮度',
      'param.toneCurve': '色调曲线',
      'param.detail': '细节增强',
      'param.dither': '去色带抖动',
      'param.ditherHint': '低码率片源渐变色带明显时开启',
      'param.denoise': '降噪',
      'param.repair': '修复强度（保边去块）',
      'param.deblock': '去块效应（8×8）',
      'param.temporal': 'AI 降噪（时域）',
      'param.hdrStrength': 'HDR 色调映射',
      'param.dvMode': '杜比视界（PQ 管线）',
      'param.dvStrength': '杜比视界强度',
      'param.dynLevels': '动态色阶（拉黑白点）',
      'param.dlMode': '推理模式',
      'param.dlModeEvery': '每帧',
      'param.dlModeSkip': '隔帧（省一半算力）',
      'param.dlStrength': '超分细节强度',
      'param.dlCap': '超分上限（像素宽）',
      'param.renderScale': '渲染倍率',
      'param.autoPerf': '自适应性能（掉帧自动降档）',

      'options.navGroupQuality': '画质',
      'options.navGroupAdvanced': '进阶',
      'options.navGroupOther': '其他',
      'options.navPreset': '预设',
      'options.navPicture': '画面',
      'options.navRepair': '修复与降噪',
      'options.navHdr': 'HDR 与杜比',
      'options.navAi': 'AI 超分',
      'options.navPerf': '性能',
      'options.navHelp': '使用提示',
      'options.sideFoot1': '全部在本机 GPU 计算',
      'options.sideFoot2': '不上传任何画面',
      'options.searchPlaceholder': '搜索设置项',
      'options.card.preset.desc': '点一下换成整套参数，之后可在下面微调，改动即时生效。',
      'options.card.hdr.title': 'HDR 与杜比视界',
      'options.card.hdr.desc': 'PQ 管线把 SDR 亮度重映射到 ST.2084，并逐场景跟峰值；片源本身带杜比视界时可直接切换原片。',
      'options.card.ai.title': 'AI 超分降噪（深度学习）',
      'options.card.ai.desc': '本地卷积网络逐帧补细节并压噪点，需要 WebGL2 浮点纹理；跑不动会自动退回普通管线。',
      'options.card.perf.desc': '帧率不够时先降内部渲染倍率，再考虑关掉修复 pass；AI 超分在最低档会被临时挂起（参数保留）。',
      'options.presetSub.off': '原始画质',
      'options.presetSub.repair': '去块+降噪',
      'options.presetSub.balanced': '画质与性能平衡',
      'options.presetSub.cinema': '电影感色调',
      'options.presetSub.hdr': '杜比风格+动态曝光',
      'options.presetSub.dolby': '真 PQ 管线',
      'options.presetSub.extreme': '4倍超分+全增强',
      'options.presetSub.ai': '卷积网络补细节',
      'options.meta.preset.title': '预设',
      'options.meta.preset.sub': '点一下就把整套参数换成该风格，之后还可以在下面微调。',
      'options.meta.picture.title': '画面',
      'options.meta.picture.sub': '主 pass 里的解析式增强：锐化、色彩与色调曲线。',
      'options.meta.repair.title': '修复与降噪',
      'options.meta.repair.sub': '修复 pass：去块、时域降噪、保边。低码率片源主要靠这一组。',
      'options.meta.hdr.title': 'HDR 与杜比视界',
      'options.meta.hdr.sub': 'PQ 管线把 SDR 亮度重映射到 ST.2084，并逐场景跟峰值。',
      'options.meta.ai.title': 'AI 超分降噪',
      'options.meta.ai.sub': '本地卷积网络逐帧补细节并压噪点，需要 WebGL2 浮点纹理。',
      'options.meta.perf.title': '性能',
      'options.meta.perf.sub': '帧率不够时先降内部渲染倍率，再考虑关掉修复 pass。',
      'options.meta.help.title': '使用提示',
      'options.meta.help.sub': '常见问题与使用建议。',
      'options.tip1': '在B站视频页面右上角可打开详细控制面板',
      'options.tip2': '「杜比视界」预设把画面按 PQ（ST.2084）重新调光，逐场景算峰值，SDR 片源也能用',
      'options.tip3': '片源有杜比视界版本时，弹窗状态栏会显示「可用」，点「切换」可直接换过去；播不出来会自动退回原清晰度',
      'options.tip4': '「极致8K」模式需要高性能显卡，低配电脑可能卡顿',
      'options.tip5': '「AI 超分」用本地卷积网络逐帧补细节、压噪点，需要支持 WebGL2 浮点纹理的显卡；跑不动会自动退回普通管线',
      'options.tip6': 'AI 超分默认隔帧推理（省一半算力），这里可切「每帧」或调低上限宽度',
      'options.tip7': '如遇画面异常，切换「关闭」预设再重新开启',
      'options.tip8': '参数会自动保存，下次打开自动恢复',
      'options.statusDefault': '改动即时生效，无需刷新页面',
      'options.statusSaved': '已保存 · {time}',
      'options.statusReset': '已恢复默认参数',
      'options.resetBtn': '恢复默认',
      'options.saveBtn': '保存所有设置',

      'panel.collapse': '折叠',
      'panel.expand': '展开',
      'panel.language': '语言',
      'panel.masterSwitch': '总开关',
      'panel.dlModeLabel': '逐帧超分降噪（DL）',
      'panel.dlCapLabel': '推理分辨率上限',
      'panel.dlSuspended': '暂停（性能不足）',
      'panel.dlEveryFrame': '每帧',
      'panel.dlSkipFrame': '隔帧',
      'panel.dvSourceLabel': '杜比视界片源',
      'panel.dvActiveWithQn': '已启用 {qn}P',
      'panel.dvAvailableSwitch': '可用 · 点击切换',
      'panel.dvNone': '无此片源',
      'panel.autoBrightness': '自适应亮度',
      'panel.dynLevels': '动态色阶（去灰雾）',
      'panel.autoPerf': '自适应性能',
      'panel.openFullSettings': '⚙ 打开完整设置（全部参数）',
      'panel.danmakuColor': '弹幕颜色',
      'panel.pickerBtn': '🎨 取色',
      'panel.pickerBtnActive': '🎯 点击画面取色...',
      'panel.pickerTitle': '从视频画面取色',
      'panel.pickerFloatTitle': '点击取色（Alt+C）',
      'panel.pickerHint': '🎯 点击视频画面取色 | 右键/ESC取消',
      'panel.colorPreviewTitle': '当前颜色',
      'panel.colorOriginal': '原始颜色',
      'panel.colorResetTitle': '恢复原始颜色',
      'panel.rendering': '渲染中...',
      'panel.infoRender': '渲染 {w}×{h}',
      'panel.infoSource': '源 {w}×{h}',
      'panel.infoLevels': '色阶 {b}/{w}',
      'panel.infoPerfDrop': '性能降级 ×{scale}{suffix}',
      'panel.infoSinglePass': '单pass',
      'panel.infoPq': 'PQ {peak}nit{suffix}',
      'panel.infoSceneCut': '切镜',
      'panel.infoPaused': '已暂停',
      'panel.infoPlaying': '播放中',

      'toast.dvAlready': '当前已是杜比视界片源',
      'toast.dvUnavailable': '这个视频没有杜比视界版本',
      'toast.dvNoHevc': '浏览器不支持 HEVC 解码，无法播放杜比视界',
      'toast.dvNoVideo': '还没找到播放器',
      'toast.dvSwitching': '正在切换到杜比视界…',
      'toast.dvSwitchFail': '切换失败：没找到杜比视界清晰度',
      'toast.dvSwitched': '已切换到杜比视界',
      'toast.dvRevert': '杜比视界片源播不出来，已恢复原清晰度',
      'toast.dvPlayFail': '杜比视界片源播不出来',

      'overlay.openInTab': '在新标签页打开',
      'overlay.copyLink': '复制链接',
      'overlay.copied': '已复制'
    },

    'zh-TW': {
      'lang.label': '介面語言',
      'lang.auto': '跟隨瀏覽器',
      'common.on': '開啟',
      'common.off': '關閉',
      'common.close': '關閉',
      'common.reset': '重置',
      'common.switch': '切換',
      'common.detecting': '檢測中…',
      'common.unavailable': '不可用',
      'common.waitingVideo': '等待影片載入',
      'brand.popupTitle': 'B站 8K HDR',
      'brand.popupSubtitle': '畫質增強器',
      'brand.optionsPageTitle': 'B站8K HDR 畫質增強器 · 設定',
      'brand.optionsBrandSubtitle': '畫質增強器',
      'brand.panelTitle': '8K HDR 畫質增強',
      'popup.pageTitle': 'B站8K HDR畫質增強器',
      'popup.liveOn': '增強中',
      'popup.liveOff': '已關閉',
      'popup.sourceLabel': '源',
      'popup.quickPresets': '快速預設',
      'popup.openBiliPage': '請開啟B站影片頁',
      'popup.waitingVideoLoading': '等待影片載入…',
      'popup.scaleUpscale': '{scale}x 超分',
      'popup.rowAi': 'AI 超分降噪',
      'popup.rowDvSource': '杜比視界片源',
      'popup.dlUnsupported': '顯示卡不支援',
      'popup.dlNotReady': '權重未載入',
      'popup.dlIdle': '可用 · 未開啟',
      'popup.dlSuspended': '暫停（效能不足）',
      'popup.dlEveryFrame': '每幀',
      'popup.dlSkipFrame': '隔幀',
      'popup.dvActive': '已啟用',
      'popup.dvAvailable': '有杜比視界版本',
      'popup.dvNone': '無此片源',
      'popup.dvSwitching': '切換中…',
      'popup.openOptions': '開啟完整設定',
      'popup.footer': '極致 8K 需要高效能顯示卡 · 引數自動儲存',
      'preset.off': '關閉',
      'preset.repair': '修復',
      'preset.balanced': '均衡',
      'preset.cinema': '影院',
      'preset.hdr': 'HDR',
      'preset.dolby': '杜比視界',
      'preset.extreme': '極致',
      'preset.extreme8k': '極致8K',
      'preset.ai': 'AI 超分',
      'preset.desc.repair': '去塊降噪 + 去色帶，低位元速率片源首選',
      'preset.desc.ai': '本地卷積網路逐幀補細節，需要 WebGL2 浮點紋理',
      'preset.desc.hdr': '杜比風格色調對映 + 動態曝光',
      'preset.desc.dolby': '真 PQ（ST.2084）管線，逐場景算峰值，SDR 片源也能用',
      'preset.desc.cinema': '電影感 HDR 色調，暗部更沉',
      'preset.desc.balanced': '畫質與效能平衡，日常掛機檔',
      'preset.desc.extreme': '4 倍超分 + 全增強，需要高效能顯示卡',
      'preset.desc.off': '完全旁路，輸出原始畫質',
      'param.sharpness': '銳化強度',
      'param.contrast': '對比度',
      'param.saturation': '飽和度',
      'param.vibrance': '自然飽和度',
      'param.brightness': '亮度',
      'param.toneCurve': '色調曲線',
      'param.detail': '細節增強',
      'param.dither': '去色帶抖動',
      'param.ditherHint': '低位元速率片源漸變色帶明顯時開啟',
      'param.denoise': '降噪',
      'param.repair': '修復強度（保邊去塊）',
      'param.deblock': '去塊效應（8×8）',
      'param.temporal': 'AI 降噪（時域）',
      'param.hdrStrength': 'HDR 色調對映',
      'param.dvMode': '杜比視界（PQ 管線）',
      'param.dvStrength': '杜比視界強度',
      'param.dynLevels': '動態色階（拉黑白點）',
      'param.dlMode': '推理模式',
      'param.dlModeEvery': '每幀',
      'param.dlModeSkip': '隔幀（省一半算力）',
      'param.dlStrength': '超分細節強度',
      'param.dlCap': '超分上限（畫素寬）',
      'param.renderScale': '渲染倍率',
      'param.autoPerf': '自適應效能（掉幀自動降檔）',
      'options.navGroupQuality': '畫質',
      'options.navGroupAdvanced': '進階',
      'options.navGroupOther': '其他',
      'options.navPreset': '預設',
      'options.navPicture': '畫面',
      'options.navRepair': '修復與降噪',
      'options.navHdr': 'HDR 與杜比',
      'options.navAi': 'AI 超分',
      'options.navPerf': '效能',
      'options.navHelp': '使用提示',
      'options.sideFoot1': '全部在本機 GPU 計算',
      'options.sideFoot2': '不上傳任何畫面',
      'options.searchPlaceholder': '搜尋設定項',
      'options.card.preset.desc': '點一下換成整套引數，之後可在下面微調，改動即時生效。',
      'options.card.hdr.title': 'HDR 與杜比視界',
      'options.card.hdr.desc': 'PQ 管線把 SDR 亮度重對映到 ST.2084，並逐場景跟峰值；片源本身帶杜比視界時可直接切換原片。',
      'options.card.ai.title': 'AI 超分降噪（深度學習）',
      'options.card.ai.desc': '本地卷積網路逐幀補細節並壓噪點，需要 WebGL2 浮點紋理；跑不動會自動退回普通管線。',
      'options.card.perf.desc': '幀率不夠時先降內部渲染倍率，再考慮關掉修復 pass；AI 超分在最低檔會被臨時掛起（引數保留）。',
      'options.presetSub.off': '原始畫質',
      'options.presetSub.repair': '去塊+降噪',
      'options.presetSub.balanced': '畫質與效能平衡',
      'options.presetSub.cinema': '電影感色調',
      'options.presetSub.hdr': '杜比風格+動態曝光',
      'options.presetSub.dolby': '真 PQ 管線',
      'options.presetSub.extreme': '4倍超分+全增強',
      'options.presetSub.ai': '卷積網路補細節',
      'options.meta.preset.title': '預設',
      'options.meta.preset.sub': '點一下就把整套引數換成該風格，之後還可以在下面微調。',
      'options.meta.picture.title': '畫面',
      'options.meta.picture.sub': '主 pass 裡的解析式增強：銳化、色彩與色調曲線。',
      'options.meta.repair.title': '修復與降噪',
      'options.meta.repair.sub': '修復 pass：去塊、時域降噪、保邊。低位元速率片源主要靠這一組。',
      'options.meta.hdr.title': 'HDR 與杜比視界',
      'options.meta.hdr.sub': 'PQ 管線把 SDR 亮度重對映到 ST.2084，並逐場景跟峰值。',
      'options.meta.ai.title': 'AI 超分降噪',
      'options.meta.ai.sub': '本地卷積網路逐幀補細節並壓噪點，需要 WebGL2 浮點紋理。',
      'options.meta.perf.title': '效能',
      'options.meta.perf.sub': '幀率不夠時先降內部渲染倍率，再考慮關掉修復 pass。',
      'options.meta.help.title': '使用提示',
      'options.meta.help.sub': '常見問題與使用建議。',
      'options.tip1': '在B站影片頁面右上角可開啟詳細控制面板',
      'options.tip2': '「杜比視界」預設把畫面按 PQ（ST.2084）重新調光，逐場景算峰值，SDR 片源也能用',
      'options.tip3': '片源有杜比視界版本時，彈窗狀態列會顯示「可用」，點「切換」可直接換過去；播不出來會自動退回原清晰度',
      'options.tip4': '「極致8K」模式需要高效能顯示卡，低配電腦可能卡頓',
      'options.tip5': '「AI 超分」用本地卷積網路逐幀補細節、壓噪點，需要支援 WebGL2 浮點紋理的顯示卡；跑不動會自動退回普通管線',
      'options.tip6': 'AI 超分預設隔幀推理（省一半算力），這裡可切「每幀」或調低上限寬度',
      'options.tip7': '如遇畫面異常，切換「關閉」預設再重新開啟',
      'options.tip8': '引數會自動儲存，下次開啟自動恢復',
      'options.statusDefault': '改動即時生效，無需重新整理頁面',
      'options.statusSaved': '已儲存 · {time}',
      'options.statusReset': '已恢復預設引數',
      'options.resetBtn': '恢復預設',
      'options.saveBtn': '儲存所有設定',
      'panel.collapse': '摺疊',
      'panel.expand': '展開',
      'panel.language': '語言',
      'panel.masterSwitch': '總開關',
      'panel.dlModeLabel': '逐幀超分降噪（DL）',
      'panel.dlCapLabel': '推理解析度上限',
      'panel.dlSuspended': '暫停（效能不足）',
      'panel.dlEveryFrame': '每幀',
      'panel.dlSkipFrame': '隔幀',
      'panel.dvSourceLabel': '杜比視界片源',
      'panel.dvActiveWithQn': '已啟用 {qn}P',
      'panel.dvAvailableSwitch': '可用 · 點擊切換',
      'panel.dvNone': '無此片源',
      'panel.autoBrightness': '自適應亮度',
      'panel.dynLevels': '動態色階（去灰霧）',
      'panel.autoPerf': '自適應效能',
      'panel.openFullSettings': '⚙ 開啟完整設定（全部引數）',
      'panel.danmakuColor': '彈幕顏色',
      'panel.pickerBtn': '🎨 取色',
      'panel.pickerBtnActive': '🎯 點擊畫面取色...',
      'panel.pickerTitle': '從影片畫面取色',
      'panel.pickerFloatTitle': '點擊取色（Alt+C）',
      'panel.pickerHint': '🎯 點擊影片畫面取色 | 右鍵/ESC取消',
      'panel.colorPreviewTitle': '當前顏色',
      'panel.colorOriginal': '原始顏色',
      'panel.colorResetTitle': '恢復原始顏色',
      'panel.rendering': '渲染中...',
      'panel.infoRender': '渲染 {w}×{h}',
      'panel.infoSource': '源 {w}×{h}',
      'panel.infoLevels': '色階 {b}/{w}',
      'panel.infoPerfDrop': '效能降級 ×{scale}{suffix}',
      'panel.infoSinglePass': '單pass',
      'panel.infoPq': 'PQ {peak}nit{suffix}',
      'panel.infoSceneCut': '切鏡',
      'panel.infoPaused': '已暫停',
      'panel.infoPlaying': '播放中',
      'toast.dvAlready': '當前已是杜比視界片源',
      'toast.dvUnavailable': '這個影片沒有杜比視界版本',
      'toast.dvNoHevc': '瀏覽器不支援 HEVC 解碼，無法播放杜比視界',
      'toast.dvNoVideo': '還沒找到播放器',
      'toast.dvSwitching': '正在切換到杜比視界…',
      'toast.dvSwitchFail': '切換失敗：沒找到杜比視界清晰度',
      'toast.dvSwitched': '已切換到杜比視界',
      'toast.dvRevert': '杜比視界片源播不出來，已恢復原清晰度',
      'toast.dvPlayFail': '杜比視界片源播不出來',
      'overlay.openInTab': '在新標籤頁開啟',
      'overlay.copyLink': '複製連結',
      'overlay.copied': '已複製'
    },

    'en': {
      'lang.label': 'Language',
      'lang.auto': 'Follow browser',

      'common.on': 'On',
      'common.off': 'Off',
      'common.close': 'Close',
      'common.reset': 'Reset',
      'common.switch': 'Switch',
      'common.detecting': 'Checking…',
      'common.unavailable': 'Unavailable',
      'common.waitingVideo': 'Waiting for video',

      'brand.popupTitle': 'Bilibili 8K HDR',
      'brand.popupSubtitle': 'Video Enhancer',
      'brand.optionsPageTitle': 'Bilibili 8K HDR Enhancer · Settings',
      'brand.optionsBrandSubtitle': 'Video Enhancer',
      'brand.panelTitle': '8K HDR Enhancer',

      'popup.pageTitle': 'Bilibili 8K HDR Enhancer',
      'popup.liveOn': 'Enhancing',
      'popup.liveOff': 'Off',
      'popup.sourceLabel': 'Src',
      'popup.quickPresets': 'Quick presets',
      'popup.openBiliPage': 'Open a Bilibili video page',
      'popup.waitingVideoLoading': 'Waiting for video…',
      'popup.scaleUpscale': '{scale}x upscale',
      'popup.rowAi': 'AI SR & Denoise',
      'popup.rowDvSource': 'Dolby Vision source',
      'popup.dlUnsupported': 'GPU unsupported',
      'popup.dlNotReady': 'Weights not loaded',
      'popup.dlIdle': 'Ready · Off',
      'popup.dlSuspended': 'Paused (low FPS)',
      'popup.dlEveryFrame': 'Every frame',
      'popup.dlSkipFrame': 'Every other',
      'popup.dvActive': 'Active',
      'popup.dvAvailable': 'Dolby Vision available',
      'popup.dvNone': 'Unavailable',
      'popup.dvSwitching': 'Switching…',
      'popup.openOptions': 'Open full settings',
      'popup.footer': 'Extreme 8K needs a strong GPU · Auto-saved',

      'preset.off': 'Off',
      'preset.repair': 'Repair',
      'preset.balanced': 'Balanced',
      'preset.cinema': 'Cinema',
      'preset.hdr': 'HDR',
      'preset.dolby': 'Dolby Vision',
      'preset.extreme': 'Extreme',
      'preset.extreme8k': 'Extreme 8K',
      'preset.ai': 'AI SR',
      'preset.desc.repair': 'Deblock, denoise & deband — best for low-bitrate video',
      'preset.desc.ai': 'Local CNN restores per-frame detail (WebGL2 float textures)',
      'preset.desc.hdr': 'Dolby-style tone mapping with dynamic exposure',
      'preset.desc.dolby': 'True PQ (ST.2084) pipeline with per-scene peaks — works on SDR',
      'preset.desc.cinema': 'Cinematic HDR grading with deeper shadows',
      'preset.desc.balanced': 'Balanced quality & speed for everyday viewing',
      'preset.desc.extreme': '4x upscale with full enhancements (strong GPU needed)',
      'preset.desc.off': 'Full bypass, original video output',

      'param.sharpness': 'Sharpness',
      'param.contrast': 'Contrast',
      'param.saturation': 'Saturation',
      'param.vibrance': 'Vibrance',
      'param.brightness': 'Brightness',
      'param.toneCurve': 'Tone curve',
      'param.detail': 'Detail',
      'param.dither': 'Debanding dither',
      'param.ditherHint': 'Enable when gradients show banding on low-bitrate video',
      'param.denoise': 'Denoise',
      'param.repair': 'Repair (edge-aware deblock)',
      'param.deblock': 'Deblock (8×8)',
      'param.temporal': 'AI denoise (temporal)',
      'param.hdrStrength': 'HDR tone mapping',
      'param.dvMode': 'Dolby Vision (PQ pipeline)',
      'param.dvStrength': 'Dolby Vision strength',
      'param.dynLevels': 'Dynamic levels (B/W point)',
      'param.dlMode': 'Inference mode',
      'param.dlModeEvery': 'Every frame',
      'param.dlModeSkip': 'Every other frame (half cost)',
      'param.dlStrength': 'SR detail strength',
      'param.dlCap': 'SR width cap (px)',
      'param.renderScale': 'Render scale',
      'param.autoPerf': 'Auto performance (step down on drops)',

      'options.navGroupQuality': 'Picture',
      'options.navGroupAdvanced': 'Advanced',
      'options.navGroupOther': 'Other',
      'options.navPreset': 'Presets',
      'options.navPicture': 'Picture',
      'options.navRepair': 'Repair & Denoise',
      'options.navHdr': 'HDR & Dolby',
      'options.navAi': 'AI Upscale',
      'options.navPerf': 'Performance',
      'options.navHelp': 'Tips',
      'options.sideFoot1': 'All computed on local GPU',
      'options.sideFoot2': 'No video frames uploaded',
      'options.searchPlaceholder': 'Search settings',
      'options.card.preset.desc': 'Apply a full parameter set in one click; tweaks apply immediately.',
      'options.card.hdr.title': 'HDR & Dolby Vision',
      'options.card.hdr.desc': 'The PQ pipeline remaps SDR luminance to ST.2084 with per-scene peak tracking; switch directly when a Dolby Vision stream exists.',
      'options.card.ai.title': 'AI SR & Denoise (Deep Learning)',
      'options.card.ai.desc': 'Local CNN restores detail and reduces noise per frame (WebGL2 float textures); falls back automatically if unsupported.',
      'options.card.perf.desc': 'When FPS drops, lower render scale first, then disable the repair pass; AI SR pauses temporarily at the lowest step (settings kept).',
      'options.presetSub.off': 'Original',
      'options.presetSub.repair': 'Deblock + Denoise',
      'options.presetSub.balanced': 'Quality & speed',
      'options.presetSub.cinema': 'Film tone',
      'options.presetSub.hdr': 'Dolby-style + exposure',
      'options.presetSub.dolby': 'True PQ pipeline',
      'options.presetSub.extreme': '4x + all effects',
      'options.presetSub.ai': 'CNN detail restore',
      'options.meta.preset.title': 'Presets',
      'options.meta.preset.sub': 'Switch all parameters to a style in one click, then fine-tune below.',
      'options.meta.picture.title': 'Picture',
      'options.meta.picture.sub': 'Analytical enhancements in the main pass: sharpness, color & tone curve.',
      'options.meta.repair.title': 'Repair & Denoise',
      'options.meta.repair.sub': 'Repair pass: deblocking, temporal denoise & edge preservation for low-bitrate video.',
      'options.meta.hdr.title': 'HDR & Dolby Vision',
      'options.meta.hdr.sub': 'PQ pipeline remaps SDR luminance to ST.2084 with per-scene peak tracking.',
      'options.meta.ai.title': 'AI SR & Denoise',
      'options.meta.ai.sub': 'Local CNN restores detail and reduces noise per frame (WebGL2 float textures required).',
      'options.meta.perf.title': 'Performance',
      'options.meta.perf.sub': 'If FPS drops, lower internal render scale first, then disable the repair pass.',
      'options.meta.help.title': 'Tips',
      'options.meta.help.sub': 'Common questions and usage tips.',
      'options.tip1': 'Open the detailed control panel in the corner of any Bilibili video page.',
      'options.tip2': 'The Dolby Vision preset re-grades video in PQ (ST.2084) with per-scene peaks, working on SDR sources too.',
      'options.tip3': 'When a Dolby Vision stream exists, the popup shows Available and Switch jumps to it (auto-reverts if playback fails).',
      'options.tip4': 'Extreme 8K requires a powerful GPU and may stutter on low-end hardware.',
      'options.tip5': 'AI Upscale runs a local CNN per frame for detail and denoising (WebGL2 float textures required; falls back automatically).',
      'options.tip6': 'AI Upscale defaults to every-other-frame inference (half GPU cost); switch to Every frame or lower the width cap here.',
      'options.tip7': 'If the image looks abnormal, select the Off preset and re-enable it.',
      'options.tip8': 'Settings are saved automatically and restored next time.',
      'options.statusDefault': 'Changes apply immediately, no reload needed',
      'options.statusSaved': 'Saved · {time}',
      'options.statusReset': 'Defaults restored',
      'options.resetBtn': 'Reset defaults',
      'options.saveBtn': 'Save all settings',

      'panel.collapse': 'Collapse',
      'panel.expand': 'Expand',
      'panel.language': 'Language',
      'panel.masterSwitch': 'Master switch',
      'panel.dlModeLabel': 'Per-frame SR/Denoise (DL)',
      'panel.dlCapLabel': 'Inference width cap',
      'panel.dlSuspended': 'Paused (low FPS)',
      'panel.dlEveryFrame': 'Every frame',
      'panel.dlSkipFrame': 'Every other',
      'panel.dvSourceLabel': 'Dolby Vision source',
      'panel.dvActiveWithQn': 'Active {qn}P',
      'panel.dvAvailableSwitch': 'Available · Click to switch',
      'panel.dvNone': 'Unavailable',
      'panel.autoBrightness': 'Auto brightness',
      'panel.dynLevels': 'Dynamic levels (dehaze)',
      'panel.autoPerf': 'Auto performance',
      'panel.openFullSettings': '⚙ Full settings (all options)',
      'panel.danmakuColor': 'Danmaku color',
      'panel.pickerBtn': '🎨 Pick',
      'panel.pickerBtnActive': '🎯 Click video…',
      'panel.pickerTitle': 'Pick color from video',
      'panel.pickerFloatTitle': 'Pick color (Alt+C)',
      'panel.pickerHint': '🎯 Click video to pick | Right-click / ESC to cancel',
      'panel.colorPreviewTitle': 'Current color',
      'panel.colorOriginal': 'Original',
      'panel.colorResetTitle': 'Restore original color',
      'panel.rendering': 'Rendering…',
      'panel.infoRender': 'Render {w}×{h}',
      'panel.infoSource': 'Src {w}×{h}',
      'panel.infoLevels': 'Levels {b}/{w}',
      'panel.infoPerfDrop': 'Auto-scaled ×{scale}{suffix}',
      'panel.infoSinglePass': '1-pass',
      'panel.infoPq': 'PQ {peak}nit{suffix}',
      'panel.infoSceneCut': 'cut',
      'panel.infoPaused': 'Paused',
      'panel.infoPlaying': 'Playing',

      'toast.dvAlready': 'Already playing Dolby Vision',
      'toast.dvUnavailable': 'No Dolby Vision stream for this video',
      'toast.dvNoHevc': 'Browser lacks HEVC decoding for Dolby Vision',
      'toast.dvNoVideo': 'Video player not found yet',
      'toast.dvSwitching': 'Switching to Dolby Vision…',
      'toast.dvSwitchFail': 'Switch failed: Dolby Vision option not found',
      'toast.dvSwitched': 'Switched to Dolby Vision',
      'toast.dvRevert': 'Dolby Vision failed to play; reverted quality',
      'toast.dvPlayFail': 'Dolby Vision failed to play',

      'overlay.openInTab': 'Open in new tab',
      'overlay.copyLink': 'Copy link',
      'overlay.copied': 'Copied'
    },

    'ja': {
      'lang.label': '表示言語',
      'lang.auto': 'ブラウザに従う',

      'common.on': 'オン',
      'common.off': 'オフ',
      'common.close': '閉じる',
      'common.reset': 'リセット',
      'common.switch': '切替',
      'common.detecting': '確認中…',
      'common.unavailable': '利用不可',
      'common.waitingVideo': '動画の読み込み待ち',

      'brand.popupTitle': 'Bilibili 8K HDR',
      'brand.popupSubtitle': '画質エンハンサー',
      'brand.optionsPageTitle': 'Bilibili 8K HDR 画質エンハンサー · 設定',
      'brand.optionsBrandSubtitle': '画質エンハンサー',
      'brand.panelTitle': '8K HDR 画質強化',

      'popup.pageTitle': 'Bilibili 8K HDR 画質エンハンサー',
      'popup.liveOn': '強化中',
      'popup.liveOff': 'オフ',
      'popup.sourceLabel': '元',
      'popup.quickPresets': 'クイックプリセット',
      'popup.openBiliPage': 'Bilibili の動画ページを開いてください',
      'popup.waitingVideoLoading': '動画の読み込み待ち…',
      'popup.scaleUpscale': '{scale}x 超解像',
      'popup.rowAi': 'AI 超解像・ノイズ低減',
      'popup.rowDvSource': 'Dolby Vision ソース',
      'popup.dlUnsupported': 'GPU 非対応',
      'popup.dlNotReady': '重み未読み込み',
      'popup.dlIdle': '利用可・オフ',
      'popup.dlSuspended': '一時停止（性能不足）',
      'popup.dlEveryFrame': '毎フレーム',
      'popup.dlSkipFrame': '隔フレーム',
      'popup.dvActive': '有効',
      'popup.dvAvailable': 'Dolby Vision 版あり',
      'popup.dvNone': 'ソースなし',
      'popup.dvSwitching': '切替中…',
      'popup.openOptions': '詳細設定を開く',
      'popup.footer': '極限 8K は高性能 GPU が必要・自動保存',

      'preset.off': 'オフ',
      'preset.repair': '修復',
      'preset.balanced': 'バランス',
      'preset.cinema': 'シネマ',
      'preset.hdr': 'HDR',
      'preset.dolby': 'Dolby Vision',
      'preset.extreme': '極限',
      'preset.extreme8k': '極限 8K',
      'preset.ai': 'AI 超解像',
      'preset.desc.repair': 'デブロック＋ノイズ・バンディング低減、低ビットレート向け',
      'preset.desc.ai': 'ローカル CNN が毎フレーム細部を復元（WebGL2 浮動小数点必要）',
      'preset.desc.hdr': 'Dolby 風トーンマッピング＋動的露出',
      'preset.desc.dolby': '真 PQ（ST.2084）でシーン別ピーク追従（SDR でも利用可）',
      'preset.desc.cinema': '映画調 HDR トーン、暗部を引き締め',
      'preset.desc.balanced': '画質と性能のバランス、普段使い向け',
      'preset.desc.extreme': '4 倍超解像＋全機能強化（高性能 GPU 必要）',
      'preset.desc.off': '完全バイパス、元の画質で出力',

      'param.sharpness': 'シャープネス',
      'param.contrast': 'コントラスト',
      'param.saturation': '彩度',
      'param.vibrance': '自然な彩度',
      'param.brightness': '明るさ',
      'param.toneCurve': 'トーンカーブ',
      'param.detail': 'ディテール',
      'param.dither': 'バンディング低減ディザ',
      'param.ditherHint': '低ビットレート動画で階調縞が目立つ時にオン',
      'param.denoise': 'ノイズ低減',
      'param.repair': '修復強度（エッジ保持デブロック）',
      'param.deblock': 'デブロック（8×8）',
      'param.temporal': 'AI ノイズ低減（時間軸）',
      'param.hdrStrength': 'HDR トーンマッピング',
      'param.dvMode': 'Dolby Vision（PQ パイプライン）',
      'param.dvStrength': 'Dolby Vision 強度',
      'param.dynLevels': 'ダイナミックレベル（黒白点）',
      'param.dlMode': '推論モード',
      'param.dlModeEvery': '毎フレーム',
      'param.dlModeSkip': '隔フレーム（負荷半分）',
      'param.dlStrength': '超解像ディテール強度',
      'param.dlCap': '超解像上限（幅 px）',
      'param.renderScale': 'レンダリング倍率',
      'param.autoPerf': '自動パフォーマンス（低下時に調整）',

      'options.navGroupQuality': '画質',
      'options.navGroupAdvanced': '詳細',
      'options.navGroupOther': 'その他',
      'options.navPreset': 'プリセット',
      'options.navPicture': '画面',
      'options.navRepair': '修復・ノイズ低減',
      'options.navHdr': 'HDR・Dolby',
      'options.navAi': 'AI 超解像',
      'options.navPerf': 'パフォーマンス',
      'options.navHelp': 'ヒント',
      'options.sideFoot1': 'すべてローカル GPU で処理',
      'options.sideFoot2': '映像データは送信されません',
      'options.searchPlaceholder': '設定を検索',
      'options.card.preset.desc': 'ワンクリックで全パラメータを切替。変更は即座に反映されます。',
      'options.card.hdr.title': 'HDR・Dolby Vision',
      'options.card.hdr.desc': 'PQ パイプラインで SDR 輝度を ST.2084 に再マップしシーン別ピークを追従。Dolby Vision ソースがある場合は原画へ切替可能。',
      'options.card.ai.title': 'AI 超解像・ノイズ低減（ディープラーニング）',
      'options.card.ai.desc': 'ローカル CNN が毎フレーム細部を復元しノイズを抑制（WebGL2 浮動小数点必要）。非対応時は通常パイプラインへ自動復帰。',
      'options.card.perf.desc': 'FPS 不足時は先に倍率を下げ、次に修復 pass をオフに。最低段では AI 超解像が一時停止します（設定は保持）。',
      'options.presetSub.off': '元の画質',
      'options.presetSub.repair': 'デブロック＋ノイズ低減',
      'options.presetSub.balanced': '画質と性能の均衡',
      'options.presetSub.cinema': '映画調の色調',
      'options.presetSub.hdr': 'Dolby 風＋動的露出',
      'options.presetSub.dolby': '真 PQ パイプライン',
      'options.presetSub.extreme': '4 倍＋全強化',
      'options.presetSub.ai': 'CNN 細部復元',
      'options.meta.preset.title': 'プリセット',
      'options.meta.preset.sub': 'ワンクリックでスタイルを切替。その後、下で微調整できます。',
      'options.meta.picture.title': '画面',
      'options.meta.picture.sub': 'メイン pass の解析的強化：シャープネス・色調・トーンカーブ。',
      'options.meta.repair.title': '修復・ノイズ低減',
      'options.meta.repair.sub': '修復 pass：デブロック・時間的ノイズ低減・エッジ保持。低ビットレート動画向け。',
      'options.meta.hdr.title': 'HDR・Dolby Vision',
      'options.meta.hdr.sub': 'PQ パイプラインで SDR 輝度を ST.2084 へ再マップし、シーン別ピークを追従。',
      'options.meta.ai.title': 'AI 超解像・ノイズ低減',
      'options.meta.ai.sub': 'ローカル CNN が毎フレーム細部を復元しノイズを抑制（WebGL2 浮動小数点テクスチャ必要）。',
      'options.meta.perf.title': 'パフォーマンス',
      'options.meta.perf.sub': 'FPS が不足する場合は先に内部レンダリング倍率を下げ、次に修復 pass をオフにしてください。',
      'options.meta.help.title': 'ヒント',
      'options.meta.help.sub': 'よくある質問とおすすめの使い方。',
      'options.tip1': 'Bilibili の動画ページ上で詳細コントロールパネルを開けます。',
      'options.tip2': '「Dolby Vision」プリセットは PQ（ST.2084）でシーン別ピークを追従し、SDR 映像にも対応します。',
      'options.tip3': 'Dolby Vision 版がある場合、ポップアップの「切替」で変更できます（再生不可なら元の画質へ自動復帰）。',
      'options.tip4': '「極限 8K」は高性能 GPU が必要で、低スペック環境ではカクつく場合があります。',
      'options.tip5': '「AI 超解像」はローカル CNN で細部復元とノイズ低減を行います（WebGL2 浮動小数点テクスチャ必要、非対応時は自動復帰）。',
      'options.tip6': 'AI 超解像は既定で隔フレーム推論（負荷半分）です。ここで「毎フレーム」や上限幅を変更できます。',
      'options.tip7': '表示に異常がある場合は一度「オフ」プリセットに切り替えてから再度オンにしてください。',
      'options.tip8': 'パラメータは自動保存され、次回起動時に復元されます。',
      'options.statusDefault': '変更は即座に反映されます（再読み込み不要）',
      'options.statusSaved': '保存済み · {time}',
      'options.statusReset': '既定値に戻しました',
      'options.resetBtn': '既定値に戻す',
      'options.saveBtn': 'すべての設定を保存',

      'panel.collapse': '折りたたむ',
      'panel.expand': '展開',
      'panel.language': '言語',
      'panel.masterSwitch': 'マスタースイッチ',
      'panel.dlModeLabel': 'フレーム超解像・ノイズ低減（DL）',
      'panel.dlCapLabel': '推論解像度上限',
      'panel.dlSuspended': '一時停止（性能不足）',
      'panel.dlEveryFrame': '毎フレーム',
      'panel.dlSkipFrame': '隔フレーム',
      'panel.dvSourceLabel': 'Dolby Vision ソース',
      'panel.dvActiveWithQn': '有効 {qn}P',
      'panel.dvAvailableSwitch': '利用可・クリックで切替',
      'panel.dvNone': 'ソースなし',
      'panel.autoBrightness': '自動明るさ',
      'panel.dynLevels': 'ダイナミックレベル（霞除去）',
      'panel.autoPerf': '自動パフォーマンス',
      'panel.openFullSettings': '⚙ 詳細設定を開く（全項目）',
      'panel.danmakuColor': '弾幕カラー',
      'panel.pickerBtn': '🎨 スポイト',
      'panel.pickerBtnActive': '🎯 動画をクリック…',
      'panel.pickerTitle': '動画画面から色を取得',
      'panel.pickerFloatTitle': '色を取得（Alt+C）',
      'panel.pickerHint': '🎯 動画をクリックして色を取得 | 右クリック/ESCでキャンセル',
      'panel.colorPreviewTitle': '現在の色',
      'panel.colorOriginal': '元の色',
      'panel.colorResetTitle': '元の色に戻す',
      'panel.rendering': 'レンダリング中…',
      'panel.infoRender': '描画 {w}×{h}',
      'panel.infoSource': '元 {w}×{h}',
      'panel.infoLevels': 'レベル {b}/{w}',
      'panel.infoPerfDrop': '性能低下時 ×{scale}{suffix}',
      'panel.infoSinglePass': '単pass',
      'panel.infoPq': 'PQ {peak}nit{suffix}',
      'panel.infoSceneCut': 'カット',
      'panel.infoPaused': '一時停止',
      'panel.infoPlaying': '再生中',

      'toast.dvAlready': 'すでに Dolby Vision ソースです',
      'toast.dvUnavailable': 'この動画には Dolby Vision 版がありません',
      'toast.dvNoHevc': 'ブラウザが HEVC デコードに非対応のため Dolby Vision を再生できません',
      'toast.dvNoVideo': 'プレーヤーが見つかりません',
      'toast.dvSwitching': 'Dolby Vision に切替中…',
      'toast.dvSwitchFail': '切替失敗：Dolby Vision 画質が見つかりません',
      'toast.dvSwitched': 'Dolby Vision に切り替えました',
      'toast.dvRevert': 'Dolby Vision を再生できなかったため元の画質に戻しました',
      'toast.dvPlayFail': 'Dolby Vision を再生できませんでした',

      'overlay.openInTab': '新しいタブで開く',
      'overlay.copyLink': 'リンクをコピー',
      'overlay.copied': 'コピーしました'
    }
  };

  function detectBrowserLang() {
    var raw = '';
    try {
      if (typeof chrome !== 'undefined' && chrome && chrome.i18n && typeof chrome.i18n.getUILanguage === 'function') {
        raw = chrome.i18n.getUILanguage() || '';
      }
    } catch (e) { /* ignore */ }
    if (!raw) {
      try {
        if (typeof navigator !== 'undefined' && navigator && navigator.language) {
          raw = navigator.language || '';
        }
      } catch (e) { /* ignore */ }
    }
    raw = String(raw || '').trim();
    if (!raw) return 'zh-CN';
    var lower = raw.toLowerCase();
    if (lower.indexOf('zh') === 0) {
      if (/^zh[-_](tw|hk|mo|hant)\b/i.test(lower)) return 'zh-TW';
      return 'zh-CN';
    }
    if (lower.indexOf('ja') === 0) return 'ja';
    return 'en';
  }

  function normalizeSetting(setting) {
    if (SETTING_VALUES.indexOf(setting) >= 0) return setting;
    return 'auto';
  }

  function resolveLang(setting) {
    if (LANGS.indexOf(setting) >= 0) return setting;
    return detectBrowserLang();
  }

  var state = {
    setting: 'auto',
    lang: resolveLang('auto')
  };
  var listeners = [];
  var storageListenerAttached = false;

  function notify() {
    var snapshot = listeners.slice();
    for (var i = 0; i < snapshot.length; i++) {
      try {
        snapshot[i](state.lang, state.setting);
      } catch (e) { /* isolate listener errors */ }
    }
  }

  function getSetting() {
    return state.setting;
  }

  function getLang() {
    return state.lang;
  }

  function t(key, params) {
    var dict = DICTS[state.lang] || DICTS['zh-CN'];
    var has = Object.prototype.hasOwnProperty;
    var val = has.call(dict, key) ? dict[key] : undefined;
    if (val === undefined && has.call(DICTS['zh-CN'], key)) {
      val = DICTS['zh-CN'][key];
    }
    if (val === undefined) return String(key);
    if (!params) return val;
    return val.replace(/\{([a-zA-Z0-9_]+)\}/g, function (match, name) {
      if (has.call(params, name) && params[name] !== undefined && params[name] !== null) {
        return String(params[name]);
      }
      return match;
    });
  }

  function onStorageChanged(changes, area) {
    if (area !== 'local' || !changes || !changes[STORAGE_KEY]) return;
    var nextSetting = normalizeSetting(changes[STORAGE_KEY].newValue);
    var nextLang = resolveLang(nextSetting);
    var changed = nextSetting !== state.setting || nextLang !== state.lang;
    state.setting = nextSetting;
    state.lang = nextLang;
    if (changed) notify();
  }

  function ensureStorageListener() {
    if (storageListenerAttached) return;
    try {
      if (typeof chrome !== 'undefined' && chrome && chrome.storage && chrome.storage.onChanged &&
          typeof chrome.storage.onChanged.addListener === 'function') {
        chrome.storage.onChanged.addListener(onStorageChanged);
        storageListenerAttached = true;
      }
    } catch (e) { /* ignore */ }
  }

  function setLang(setting) {
    var nextSetting = normalizeSetting(setting);
    var nextLang = resolveLang(nextSetting);
    state.setting = nextSetting;
    state.lang = nextLang;
    notify();

    return new Promise(function (resolve) {
      try {
        if (typeof chrome !== 'undefined' && chrome && chrome.storage && chrome.storage.local &&
            typeof chrome.storage.local.set === 'function') {
          var payload = {};
          payload[STORAGE_KEY] = nextSetting;
          chrome.storage.local.set(payload, function () {
            try { void (chrome.runtime && chrome.runtime.lastError); } catch (e) { /* ignore */ }
            resolve(state.lang);
          });
          return;
        }
      } catch (e) { /* ignore */ }
      resolve(state.lang);
    });
  }

  function init() {
    ensureStorageListener();
    return new Promise(function (resolve) {
      try {
        if (typeof chrome !== 'undefined' && chrome && chrome.storage && chrome.storage.local &&
            typeof chrome.storage.local.get === 'function') {
          chrome.storage.local.get([STORAGE_KEY], function (data) {
            try { void (chrome.runtime && chrome.runtime.lastError); } catch (e) { /* ignore */ }
            var saved = data && data[STORAGE_KEY];
            state.setting = normalizeSetting(saved);
            state.lang = resolveLang(state.setting);
            resolve(state.lang);
          });
          return;
        }
      } catch (e) { /* ignore */ }
      state.lang = resolveLang(state.setting);
      resolve(state.lang);
    });
  }

  function onChange(cb) {
    if (typeof cb !== 'function') return function () {};
    listeners.push(cb);
    return function () {
      var idx = listeners.indexOf(cb);
      if (idx >= 0) listeners.splice(idx, 1);
    };
  }

  function applyDom(root) {
    var doc = typeof document !== 'undefined' ? document : null;
    var scope = root || doc;
    if (!scope || typeof scope.querySelectorAll !== 'function') return;

    if (doc && scope === doc && doc.documentElement) {
      doc.documentElement.lang = getLang();
    }

    var textNodes = scope.querySelectorAll('[data-i18n]');
    for (var i = 0; i < textNodes.length; i++) {
      var el = textNodes[i];
      var key = el.getAttribute('data-i18n');
      if (!key) continue;
      var translated = t(key);
      el.textContent = translated;
      if (doc && el.tagName && el.tagName.toUpperCase() === 'TITLE') {
        doc.title = translated;
      }
    }

    var titleNodes = scope.querySelectorAll('[data-i18n-title]');
    for (var j = 0; j < titleNodes.length; j++) {
      var tel = titleNodes[j];
      var tkey = tel.getAttribute('data-i18n-title');
      if (tkey) tel.title = t(tkey);
    }

    var phNodes = scope.querySelectorAll('[data-i18n-placeholder]');
    for (var k = 0; k < phNodes.length; k++) {
      var pel = phNodes[k];
      var pkey = pel.getAttribute('data-i18n-placeholder');
      if (pkey) pel.placeholder = t(pkey);
    }

    var ariaNodes = scope.querySelectorAll('[data-i18n-aria-label]');
    for (var m = 0; m < ariaNodes.length; m++) {
      var ael = ariaNodes[m];
      var akey = ael.getAttribute('data-i18n-aria-label');
      if (akey) ael.setAttribute('aria-label', t(akey));
    }
  }

  function langOptions() {
    return [
      { value: 'auto', label: t('lang.auto') },
      { value: 'zh-CN', label: '简体中文' },
      { value: 'zh-TW', label: '繁體中文' },
      { value: 'en', label: 'English' },
      { value: 'ja', label: '日本語' }
    ];
  }

  function syncLangSelect(selectEl) {
    if (!selectEl) return;
    var opts = langOptions();
    var existing = selectEl.options || selectEl.children || [];
    var needsBuild = existing.length !== opts.length;
    if (!needsBuild) {
      for (var i = 0; i < opts.length; i++) {
        if (existing[i].value !== opts[i].value) {
          needsBuild = true;
          break;
        }
      }
    }
    if (needsBuild) {
      while (selectEl.firstChild) selectEl.removeChild(selectEl.firstChild);
      for (var j = 0; j < opts.length; j++) {
        var opt = document.createElement('option');
        opt.value = opts[j].value;
        opt.textContent = opts[j].label;
        selectEl.appendChild(opt);
      }
    } else {
      for (var k = 0; k < opts.length; k++) {
        existing[k].textContent = opts[k].label;
      }
    }
    selectEl.value = getSetting();
  }

  function bindLangSelect(selectEl) {
    if (!selectEl) return function () {};
    syncLangSelect(selectEl);
    var handler = function () {
      setLang(selectEl.value);
    };
    selectEl.addEventListener('change', handler);
    var unsub = onChange(function () {
      syncLangSelect(selectEl);
    });
    return function () {
      selectEl.removeEventListener('change', handler);
      unsub();
    };
  }

  function buildLangPills(extraClass) {
    var wrap = document.createElement('div');
    wrap.className = 'xi18n-lang-pills' + (extraClass ? ' ' + extraClass : '');
    wrap.setAttribute('role', 'group');
    wrap.setAttribute('aria-label', t('lang.label'));
    wrap.addEventListener('mousedown', function (e) { e.stopPropagation(); });

    var items = [
      { code: 'zh-CN', shortLabel: '简', title: '简体中文' },
      { code: 'zh-TW', shortLabel: '繁', title: '繁體中文' },
      { code: 'en', shortLabel: 'EN', title: 'English' },
      { code: 'ja', shortLabel: '日', title: '日本語' }
    ];
    var buttons = [];

    for (var i = 0; i < items.length; i++) {
      (function (item) {
        var btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'xi18n-lang-pill';
        btn.setAttribute('data-lang', item.code);
        btn.title = item.title;
        btn.setAttribute('aria-label', item.title);
        btn.textContent = item.shortLabel;
        btn.addEventListener('mousedown', function (e) { e.stopPropagation(); });
        btn.addEventListener('click', function (e) {
          e.stopPropagation();
          setLang(item.code);
        });
        wrap.appendChild(btn);
        buttons.push({ code: item.code, el: btn });
      })(items[i]);
    }

    function sync() {
      var active = getLang();
      wrap.setAttribute('aria-label', t('lang.label'));
      for (var i = 0; i < buttons.length; i++) {
        var isOn = buttons[i].code === active;
        buttons[i].el.classList.toggle('active', isOn);
        buttons[i].el.setAttribute('aria-pressed', isOn ? 'true' : 'false');
      }
    }

    sync();
    wrap._xi18nUnsub = onChange(sync);
    return wrap;
  }

  var api = {
    STORAGE_KEY: STORAGE_KEY,
    LANGS: LANGS,
    SETTING_VALUES: SETTING_VALUES,
    DICTS: DICTS,
    detectBrowserLang: detectBrowserLang,
    resolveLang: resolveLang,
    getSetting: getSetting,
    getLang: getLang,
    t: t,
    setLang: setLang,
    init: init,
    onChange: onChange,
    applyDom: applyDom,
    syncLangSelect: syncLangSelect,
    bindLangSelect: bindLangSelect,
    buildLangPills: buildLangPills
  };

  if (typeof globalThis !== 'undefined') {
    globalThis.XI18N = api;
  }
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
})();
