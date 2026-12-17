// test/bel380-iphone-settings-polish.test.js — BEL-380 iPhone 393px 设置页与首页 4 项微瑕回归门禁。
//
// 覆盖 4 项真机微瑕（global & china 双 flavor、三形态 <720 / 宽 iPad / 宽 Mac）：
//   1. 切换引擎下拉（#notes-provider / #provider / #explain-provider / #tts-engine / #stt-engine）
//      同步清空旧模型与旧端点（同引擎不变时保留用户自填模型），绝不破坏 BEL-352 *KeyOwner 隔离。
//   2. 393px 窄屏「一键 → 用自己的 key」竖排对齐与长 URL 占位符不裁切（input 保持 16px 防 iOS 缩放）。
//   3. 软键盘 / iOS 浮动工具栏（^ v ✓）避让纯函数与 SettingsShell 接线（桌面 / 实体键盘 iPad 零跳动）。
//   4. 4a 试听一句尾随静音剔除 + AudioContext 硬件时钟守卫与 Swift MTSpeechChunkBox 立即落定；
//      4b 窄屏下钻「返回」带 aria-hidden="true" 的 ‹ 箭头；
//      4c 393×852 首页「今天待复习」入首屏折叠线且保持 J15 等高常量与 ≥44pt 触控。
'use strict';

const fs = require('fs');
const path = require('path');
const { describe, test, ok, eq, deepEq, loadModule, loadSrc } = require('./harness');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

function makeFakeDoc() {
  const mk = (tag) => {
    const listeners = {};
    const attrs = {};
    const node = {
      tagName: String(tag || 'div').toUpperCase(),
      id: '',
      className: '',
      type: '',
      value: '',
      placeholder: '',
      textContent: '',
      title: '',
      hidden: false,
      disabled: false,
      dataset: {},
      children: [],
      options: [],
      style: {},
      parentNode: null,
      ownerDocument: null,
      appendChild(c) {
        c.parentNode = this;
        this.children.push(c);
        if (this.tagName === 'SELECT' && c.tagName === 'OPTION') this.options.push(c);
        return c;
      },
      append(...xs) { for (const x of xs) if (x && typeof x === 'object') this.appendChild(x); },
      setAttribute(k, v) { attrs[k] = String(v); },
      getAttribute(k) { return attrs[k]; },
      addEventListener(ev, fn) { (listeners[ev] = listeners[ev] || []).push(fn); },
      dispatchEvent(ev) {
        const list = listeners[ev.type] || [];
        for (const fn of list) fn(ev);
      },
      set innerHTML(v) {
        if (v === '') { this.children.length = 0; this.options.length = 0; }
      },
      get innerHTML() { return ''; },
    };
    return node;
  };
  const doc = {
    head: mk('head'),
    createElement: (t) => { const n = mk(t); n.ownerDocument = doc; return n; },
    createElementNS: (_ns, t) => { const n = mk(t); n.ownerDocument = doc; return n; },
  };
  doc.head.ownerDocument = doc;
  return doc;
}

describe('BEL-380 Bug 1 — 切换引擎清空旧模型（双 flavor、不破 BEL-352 keyOwner 隔离）', () => {
  const EF = loadSrc('src/shared/engine-fields.js', 'EngineFields').EngineFields;

  test('modelOnEngineSwitch：切换不同引擎清空模型；同引擎不变时保留用户自填模型', () => {
    eq(typeof EF.modelOnEngineSwitch, 'function', 'engine-fields.js 必须导出 modelOnEngineSwitch');
    // global: grant → deepseek
    deepEq(EF.modelOnEngineSwitch('grant', 'deepseek', 'qwen3.7-plus'), { value: '', cleared: true });
    // china: grant → deepseek
    deepEq(EF.modelOnEngineSwitch('grant', 'deepseek', 'qwen-plus'), { value: '', cleared: true });
    // 任意两家切换
    deepEq(EF.modelOnEngineSwitch('openai', 'anthropic', 'gpt-4o-mini'), { value: '', cleared: true });
    // 旧模型本就为空时，value 仍为 ''，cleared 为 false
    deepEq(EF.modelOnEngineSwitch('deepseek', 'openai', ''), { value: '', cleared: false });
    // 同一引擎不变：保留用户自填自定义模型
    deepEq(EF.modelOnEngineSwitch('deepseek', 'deepseek', 'deepseek-reasoner'), { value: 'deepseek-reasoner', cleared: false });
    deepEq(EF.modelOnEngineSwitch('qwen', 'qwen', 'qwen-max-latest'), { value: 'qwen-max-latest', cleared: false });
  });

  test('renderEngineFields 运行时：#notes-provider 从 grant 切 deepseek 时同步清 #notes-model 与占位符（global & china）', () => {
    const viewMod = loadSrc('src/shared/engine-fields-view.jsx', 'EngineFieldsView', {
      window: {},
    }).EngineFieldsView;
    const render = viewMod.render || viewMod;

    for (const flavor of [
      { name: 'global', grantModel: 'qwen3.7-plus', dsDefault: 'deepseek-v4-flash' },
      { name: 'china', grantModel: 'qwen-plus', dsDefault: 'deepseek-chat' },
    ]) {
      const doc = makeFakeDoc();
      const box = doc.createElement('div');
      const emitted = [];
      const entries = [
        { id: 'grant', label: '免费额度', grantOnly: true, needsKey: false, supportsBaseUrl: false, supportsModel: false, defaultModel: flavor.grantModel },
        { id: 'deepseek', label: 'DeepSeek', needsKey: true, supportsBaseUrl: true, supportsModel: true, defaultEndpoint: 'https://api.deepseek.com/v1/chat/completions', defaultModel: flavor.dsDefault },
        { id: 'qwen', label: 'Qwen', needsKey: true, supportsBaseUrl: true, supportsModel: true, defaultEndpoint: 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions', defaultModel: 'qwen-plus' },
      ];
      const handle = render(box, {
        slot: 'notes',
        rowPrefix: 'notes',
        storageKeys: EF.SLOTS.chat.keys,
        entries,
        values: { provider: 'grant', apiKey: 'bmg_live', apiBaseUrl: 'https://old.example/v1', apiModel: flavor.grantModel },
        onChange: (p) => emitted.push(p),
      });

      eq(handle.select.value, 'grant', `${flavor.name} 初始应选中 grant`);
      eq(handle.rows.model.input.value, flavor.grantModel);

      // 切换到 DeepSeek
      handle.select.value = 'deepseek';
      handle.select.dispatchEvent({ type: 'change' });
      eq(handle.rows.model.input.value, '', `${flavor.name} 切到 deepseek 后 #notes-model 必须清空`);
      eq(handle.rows.baseUrl.input.value, '', `${flavor.name} 切到 deepseek 后 #notes-base-url 必须清空`);
      eq(handle.rows.model.input.placeholder, flavor.dsDefault, `${flavor.name} 占位符应切为 DeepSeek 默认模型`);
      eq(handle.rows.model.row.hidden, false, `${flavor.name} 模型行应露出`);
      const last = emitted[emitted.length - 1];
      eq(last.provider, 'deepseek');
      eq(last.apiModel, '');
      eq(last.apiBaseUrl, '');
      eq(last._clearedModel, true);
      eq(last._switchedEngine, true);

      // 用户在同一引擎 DeepSeek 下填自定义模型并触发未换引擎的 change：保留自定义模型
      handle.rows.model.input.value = 'deepseek-reasoner';
      handle.select.dispatchEvent({ type: 'change' });
      eq(handle.rows.model.input.value, 'deepseek-reasoner', `${flavor.name} 同一引擎不得清空自定义模型`);

      // syncValues 回填另一引擎后再切换，同样应清掉旧模型
      handle.syncValues({ provider: 'qwen', apiModel: 'qwen-max' });
      eq(handle.rows.model.input.value, 'qwen-max');
      handle.select.value = 'deepseek';
      handle.select.dispatchEvent({ type: 'change' });
      eq(handle.rows.model.input.value, '', `${flavor.name} syncValues 后换引擎必须清掉 qwen-max`);
    }
  });

  test('App 与 Extension 所有引擎切换落盘清模型且守 BEL-352（不覆写 *KeyOwner），onboard 过滤 _ 内部标记', () => {
    const appSrc = read('src/app/settings-view.jsx');
    const optSrc = read('src/pages/options.jsx');
    const obSrc = read('src/pages/onboard.jsx');

    // App tts-engine change: 写 ttsModel = '' 且不调 saveModelKey
    const ttsStart = appSrc.indexOf("$('tts-engine').addEventListener('change'");
    const ttsEnd = appSrc.indexOf("for (const id of ['tts-api-key'", ttsStart);
    const ttsBlock = appSrc.slice(ttsStart, ttsEnd);
    ok(/patch\.ttsModel\s*=\s*''/.test(ttsBlock), 'App tts-engine 切换漏清 patch.ttsModel');
    ok(!/saveModelKey\(/.test(ttsBlock), 'App tts-engine 切换禁止调 saveModelKey 覆写 ttsKeyOwner');

    // Extension options: provider / tts / notes / stt 四槽全部清 *Model 且不写 *KeyOwner
    const provBlock = optSrc.slice(optSrc.indexOf('const onProviderChange ='), optSrc.indexOf('const onTtsEngineChange ='));
    const optTtsBlock = optSrc.slice(optSrc.indexOf('const onTtsEngineChange ='), optSrc.indexOf('const onGroupEngineChange ='));
    const grpBlock = optSrc.slice(optSrc.indexOf('const onGroupEngineChange ='), optSrc.indexOf('const onIslChange ='));
    ok(/patch\.apiModel\s*=\s*''/.test(provBlock), 'Extension onProviderChange 漏清 apiModel');
    ok(/patch\.ttsModel\s*=\s*''/.test(optTtsBlock), 'Extension onTtsEngineChange 漏清 ttsModel');
    ok(/const modelKey = group === 'notes' \? 'notesModel' : 'sttModel'/.test(grpBlock)
      && /patch\[modelKey\]\s*=\s*''/.test(grpBlock), 'Extension onGroupEngineChange 漏清 notesModel/sttModel');
    ok(!/KeyOwner/.test(provBlock + optTtsBlock + grpBlock), 'Extension 切换引擎下拉不得覆写任何 *KeyOwner');

    // onboard writePatch 跳过 _ 内部标志位
    const wp = obSrc.slice(obSrc.indexOf('async function writePatch'), obSrc.indexOf('async function writePatch') + 220);
    ok(/charCodeAt\(0\)\s*===\s*95/.test(wp), 'onboard writePatch 必须跳过 _clearedBase / _clearedModel 内部键');
  });
});

describe('BEL-380 Bug 2 — 393px 窄屏一键卡竖排与长 URL 占位符防裁切（三形态守恒）', () => {
  const css = read('src/shared/settings/settings.css').replace(/\/\*[\s\S]*?\*\//g, '');

  test('settings.css 在基础 .qs-row 之后定义 <720px 竖排与 12px URL 占位符（输入保持 16px 防缩放）', () => {
    const baseIdx = css.indexOf('#app-settings .qs-row > input');
    const narrowQsIdx = css.indexOf('.options-shell .qs-row:not([hidden])');
    ok(baseIdx >= 0 && narrowQsIdx > baseIdx, '窄屏 .qs-row 覆写必须位于基础 .qs-row 规则之后以确保层叠胜出');

    const narrowBlock = css.slice(narrowQsIdx, css.indexOf('@media (min-width: 720px)', narrowQsIdx));
    ok(/flex-direction:\s*column/.test(narrowBlock), '窄屏 .qs-row 必须竖排释放 393px 横向空间');
    ok(/flex:\s*0\s+0\s+auto/.test(narrowBlock), '窄屏 .qs-row 控件必须覆写 flex:0 0 auto 避免竖排 128px 撑高');
    ok(/min-height:\s*44px/.test(narrowBlock), '窄屏 .qs-row 控件命中区必须 ≥44px');
    ok(/font-size:\s*max\(16px,\s*1rem\)/.test(narrowBlock), '窄屏 .qs-row input 保持 ≥16px 防止 iOS 聚焦缩放');
    ok(/input\[type="url"\]::placeholder\s*\{[^}]*font-size:\s*12px/.test(narrowBlock),
      '窄屏 URL 输入框占位符应收至 12px 避免长示例地址被裁成 .../comple');
    ok(/\.qs-row > select\s*\{[^}]*text-overflow:\s*ellipsis/.test(css),
      '一键平台 select 应带 text-overflow:ellipsis 兜底');
  });
});

describe('BEL-380 Bug 3 — 软键盘 / iOS 浮动工具栏避让（不遮挡 #btn-test-notes、桌面零跳动）', () => {
  const KB = loadSrc('src/shared/settings/keyboard-clearance.js', 'KB').KB;

  test('ACTION_FOR_INPUT 覆盖全部引擎槽与一键配置输入框', () => {
    eq(KB.actionIdForInput('notes-api-key'), 'btn-test-notes');
    eq(KB.actionIdForInput('notes-base-url'), 'btn-test-notes');
    eq(KB.actionIdForInput('notes-model'), 'btn-test-notes');
    eq(KB.actionIdForInput('api-key'), 'btn-test-provider');
    eq(KB.actionIdForInput('explain-model'), 'btn-test-explain');
    eq(KB.actionIdForInput('tts-api-key'), 'btn-tts-test');
    eq(KB.actionIdForInput('stt-model'), 'btn-test-stt');
    eq(KB.actionIdForInput('qs-key'), 'qs-apply');
    eq(KB.actionIdForInput('qs-base'), 'qs-apply');
  });

  test('effectiveKeyboardViewport：三形态判据（桌面/实体键盘 iPad 零操作；手机浮动栏/软键盘启用）', () => {
    // Mac 桌面指针
    const mac = KB.effectiveKeyboardViewport({ innerHeight: 900, visualHeight: 900, baselineHeight: 900, isNarrowTouch: false });
    eq(mac.active, false, 'Mac 桌面不得触发键盘避让');
    // 宽屏 iPad 外接实体键盘
    const ipadHw = KB.effectiveKeyboardViewport({ innerHeight: 1024, visualHeight: 1024, baselineHeight: 1024, isNarrowTouch: false });
    eq(ipadHw.active, false, '宽屏 iPad 外接实体键盘不得触发避让');
    // 宽屏 iPad 弹出屏幕软键盘
    const ipadKb = KB.effectiveKeyboardViewport({ innerHeight: 1024, visualHeight: 620, baselineHeight: 1024, isNarrowTouch: false });
    eq(ipadKb.active, true, '宽屏 iPad 软键盘弹出时应启用避让');
    eq(ipadKb.kbHeight, 404);
    // iPhone 393×852 密码框浮动 ^ v ✓ 工具栏（visualViewport 尚未缩小时的保守避让）
    const iphoneFloat = KB.effectiveKeyboardViewport({ innerHeight: 852, visualHeight: 852, baselineHeight: 852, isNarrowTouch: true });
    eq(iphoneFloat.active, true, 'iPhone 窄屏触控聚焦输入框必须启用保守避让防浮动工具栏遮挡');
    ok(iphoneFloat.viewportHeight - iphoneFloat.bottomMargin < 450, '保守安全底边必须高于 y≈54% (~460px)');
    // iPhone 全键盘弹出（含 iOS 27 WKWebView 在 scale===1 时把 scrollY 漏进 visualTop 的回归场景）
    const iphoneFull = KB.effectiveKeyboardViewport({
      innerHeight: 852, visualTop: 323, visualHeight: 455, visualScale: 1, baselineHeight: 852, isNarrowTouch: true,
    });
    eq(iphoneFull.active, true);
    eq(iphoneFull.kbHeight, 397);
    eq(iphoneFull.viewportTop, 0, 'scale===1 时不得把 iOS 27 漏入的 visualViewport.offsetTop 当作视口偏移');

    // 双指放大（scale > 1.01）时保留真实 visualTop 偏移
    const zoomed = KB.effectiveKeyboardViewport({
      innerHeight: 852, visualTop: 90, visualHeight: 455, visualScale: 1.5, baselineHeight: 852, isNarrowTouch: true,
    });
    eq(zoomed.viewportTop, 90, '双指放大时应保留真实 visualViewport.offsetTop');
  });

  test('attachKeyboardClearance：失焦收键盘期间触发 vv.resize 不得反向或重复滚动', () => {
    const listeners = {};
    const vvListeners = {};
    let scrollCalls = 0;
    const input = {
      nodeType: 1, tagName: 'INPUT', type: 'text', id: 'notes-model',
      getBoundingClientRect: () => ({ top: 627, bottom: 680, height: 53, width: 329 }),
    };
    const btn = {
      hidden: false,
      getBoundingClientRect: () => ({ top: 690, bottom: 738, height: 48, width: 329 }),
    };
    const doc = {
      activeElement: input,
      getElementById: (id) => (id === 'btn-test-notes' ? btn : null),
    };
    const root = {
      ownerDocument: doc,
      dataset: {},
      style: { props: {}, setProperty(k, v) { this.props[k] = v; }, removeProperty(k) { delete this.props[k]; } },
      contains: (el) => el === input,
      addEventListener: (ev, fn) => { listeners[ev] = fn; },
      removeEventListener: (ev) => { delete listeners[ev]; },
    };
    const vv = {
      height: 852, offsetTop: 0, scale: 1,
      addEventListener: (ev, fn) => { vvListeners[ev] = fn; },
      removeEventListener: (ev) => { delete vvListeners[ev]; },
    };
    const win = {
      document: doc,
      innerHeight: 852,
      visualViewport: vv,
      matchMedia: () => ({ matches: true }),
      scrollBy: () => { scrollCalls += 1; },
    };
    const KBwin = loadSrc('src/shared/settings/keyboard-clearance.js', 'KB', {
      window: { matchMedia: () => ({ matches: true }) },
    }).KB;
    const detach = KBwin.attachKeyboardClearance(root, win);
    try {
      listeners.focusin({ target: input });
      ok(scrollCalls >= 1, 'focusin 时应触发首次键盘避让滚动');
      const countAfterFocus = scrollCalls;
      // 模拟用户收起键盘：activeElement 已切走，随后 iOS 派发 vv.resize
      doc.activeElement = { tagName: 'BODY' };
      listeners.focusout({ target: input });
      vv.height = 852;
      vvListeners.resize();
      eq(scrollCalls, countAfterFocus, '失焦收键盘期间 vv.resize 不得再次触发 scrollBy');
    } finally {
      detach();
    }
  });

  test('computeKeyboardScrollDelta：将 #notes-api-key / #notes-model 与 #btn-test-notes 一起送出遮挡区且不顶出顶栏', () => {
    // 模拟 393×852 上聚焦 #notes-api-key，#btn-test-notes 落在 y=448..496（被 y≈54% 工具栏盖住）
    const d1 = KB.computeKeyboardScrollDelta({
      inputRect: { top: 180, bottom: 228, height: 48 },
      actionRect: { top: 448, bottom: 496, height: 48 },
      viewportTop: 0,
      viewportHeight: 443,
      topMargin: 64,
      bottomMargin: 28,
    });
    ok(d1 > 0, '按钮在安全底边下方时必须向下滚（托起按钮），实际 delta=' + d1);
    ok(496 - d1 <= 415, '滚完后 #btn-test-notes 底边应在安全底边 415 以上');
    ok(180 - d1 >= 64, '滚完后 #notes-api-key 顶边不得顶出顶栏安全区 64');

    // 已在安全区内：delta = 0 不抖动
    const d2 = KB.computeKeyboardScrollDelta({
      inputRect: { top: 120, bottom: 168, height: 48 },
      actionRect: { top: 320, bottom: 368, height: 48 },
      viewportTop: 0,
      viewportHeight: 443,
      topMargin: 64,
      bottomMargin: 28,
    });
    eq(d2, 0, '输入框与测试按钮已在安全区内时不得多余滚动');

    // 高级参数展开导致 input+button 总高超可见区：退回优先保证 focused input 可见
    const d3 = KB.computeKeyboardScrollDelta({
      inputRect: { top: 120, bottom: 168, height: 48 },
      actionRect: { top: 680, bottom: 728, height: 48 },
      viewportTop: 0,
      viewportHeight: 443,
      topMargin: 64,
      bottomMargin: 28,
    });
    eq(d3, 0, '组合跨度超可见区且输入框已在安全区内时，不得把输入框顶出屏幕顶部');
  });

  test('SettingsShell 统一挂载 attachKeyboardClearance 且 settings.css 声明 [data-kb-open="1"] 底部缓冲', () => {
    const shellSrc = read('src/shared/settings/SettingsShell.jsx');
    const css = read('src/shared/settings/settings.css');
    ok(/from\s+['"]\.\/keyboard-clearance\.js['"]/.test(shellSrc)
      && /attachKeyboardClearance\(/.test(shellSrc),
      'SettingsShell 必须统一挂载 attachKeyboardClearance（App + Extension 单源共享）');
    ok(/#app-settings\[data-kb-open="1"\][\s\S]{0,80}padding-bottom:\s*var\(--kb-pad/.test(css),
      'settings.css 必须提供 [data-kb-open="1"] 底部缓冲');
  });
});

describe('BEL-380 Bug 4 — 试听即清、返回 ‹ 箭头、首页复习卡首屏入视', () => {
  test('4a. LearnTTS.audibleDurationOf 准确剔除尾随静音并保留全静音夹具原长', () => {
    const ctx = loadModule(['content/wire-format.js', 'content/learn-model.js', 'learn/tts.js'], {
      window: { MT_TTS_ENGINES: [] },
    });
    const TTS = ctx.LearnTTS;
    eq(typeof TTS.audibleDurationOf, 'function', 'LearnTTS 必须导出 audibleDurationOf');

    // 3.0s 音频（1000Hz），实际声音到 1.5s，后 1.5s 全静音 → 应裁到 ~1.62s（1.5 + 0.12s 尾音）
    const sr = 1000;
    const pcm = new Float32Array(3000);
    for (let i = 0; i < 1500; i++) pcm[i] = 0.25;
    const trimmed = TTS.audibleDurationOf({
      duration: 3.0, sampleRate: sr, length: pcm.length, numberOfChannels: 1,
      getChannelData: () => pcm,
    });
    ok(trimmed >= 1.61 && trimmed <= 1.63, '3.0s 含 1.5s 尾静音应裁至 ~1.62s，实际=' + trimmed);

    // 全静音夹具：保留原长 2.0s，不裁成 0
    const silent = new Float32Array(2000);
    eq(TTS.audibleDurationOf({
      duration: 2.0, sampleRate: sr, length: silent.length, numberOfChannels: 1,
      getChannelData: () => silent,
    }), 2.0, '全静音单测夹具必须保留原长');

    // 无 getChannelData 的精简 mock：返回原 duration
    eq(TTS.audibleDurationOf({ duration: 1.8 }), 1.8);
  });

  test('4a. WebAudio 路径在 WKWebView 迟发 onended 时由 AudioContext.currentTime 守卫按时落定 done', async () => {
    const realNow = Date.now;
    let fakeAudioTime = 0;
    let startedArgs = null;
    let micMutes = [];
    const sr = 1000;
    const pcm = new Float32Array(2500); // 2.5s 总长，但仅前 0.08s 有声（含 0.12s 尾音 = 0.20s）
    for (let i = 0; i < 80; i++) pcm[i] = 0.3;

    function FakeAudioContext() {
      this.state = 'running';
      this.sampleRate = sr;
      this.destination = {};
      Object.defineProperty(this, 'currentTime', { get: () => fakeAudioTime });
      this.resume = async () => {};
      this.decodeAudioData = async () => ({
        duration: 2.5, sampleRate: sr, length: pcm.length, numberOfChannels: 1,
        getChannelData: () => pcm,
      });
      this.createBuffer = (c, l, r) => ({ numberOfChannels: c, length: l, sampleRate: r, duration: l / r });
      this.createBufferSource = () => ({
        buffer: null,
        playbackRate: { value: 1 },
        onended: null,
        connect() {},
        disconnect() {},
        start(...args) {
          // 仅记录主音轨 start（跳过 warm-up 静音缓冲）
          if (this.buffer && this.buffer.getChannelData) {
            startedArgs = args;
            // 模拟硬件时钟推进到 0.90s（跨过 startDelay 0.55 + playDur 0.20 = 0.75s），但故意永不派发 onended！
            setTimeout(() => { fakeAudioTime = 0.90; }, 30);
          }
        },
        stop() {},
      });
    }

    const ctx = loadModule(['content/wire-format.js', 'content/learn-model.js', 'learn/tts.js'], {
      window: {
        MT_TTS_ENGINES: [{
          id: 'grant_speech', type: 'speech-compat', returnsAudio: true,
          defaultEndpoint: 'https://relay.example/v1/audio/speech', needsKey: true,
        }],
      },
      AudioContext: FakeAudioContext,
      NativeAudio: { micMute: (on) => micMutes.push(!!on) },
      LearnStore: {
        getAudio: async () => ({ buf: new ArrayBuffer(32), type: 'audio/mpeg' }),
        putAudio: async () => {},
      },
      setTimeout,
      clearTimeout,
    });
    const TTS = ctx.LearnTTS;
    TTS.configure({ engineId: 'grant_speech', apiKey: 'bmg_test', rate: 1 });
    const t0 = realNow();
    const r = await TTS.speak('Hello world.', 'en');
    eq(r.ok, true, 'WebAudio speak 应返回 ok:true');
    ok(Array.isArray(startedArgs) && startedArgs.length === 3 && startedArgs[2] < 0.25,
      '含长尾静音的音频应带 trimmed playDur 调用 src.start(when, 0, playDur)，实际=' + JSON.stringify(startedArgs));

    // 等待 done 落定（若无时钟守卫则会永远挂死！）
    const settled = await Promise.race([
      r.done.then(() => 'done'),
      new Promise((res) => setTimeout(() => res('timeout'), 2000)),
    ]);
    eq(settled, 'done', 'WKWebView 不派发 onended 时，AudioContext.currentTime 守卫必须按时落定 r.done');
    ok(realNow() - t0 < 1500, '应在播完后迅速收尾而非滞留 2–2.5s');
    eq(micMutes[micMutes.length - 1], false, '收尾后必须解除原生 micMute');
  });

  test('4a. Swift MTSpeechChunkBox 追踪 audibleFrames、裁整句尾静音并在 pending<=0 时即刻 settle', () => {
    const swift = read('app/native/speech-bridge.swift');
    const start = swift.indexOf('final class MTSpeechChunkBox');
    const end = swift.indexOf('// MARK: - 最小 zip 解包', start);
    ok(start >= 0 && end > start, '找不到 MTSpeechChunkBox');
    const box = swift.slice(start, end);
    ok(/audibleFrames/.test(box), 'MTSpeechChunkBox 必须追踪 audibleFrames');
    ok(/chunks == 0 \|\| pending <= 0/.test(box), 'finish() 在 pending <= 0 时必须立即 settle()，不等延迟定时器');
    ok(/let keep:\s*Int/.test(box), '整句大块必须裁除尾随静音后再 scheduleBuffer');

    // App 与 Extension 的 btn-tts-test 清理 15s 兜底计时器
    ok(/clearTimeout\(guardTimer\)/.test(read('src/app/settings-view.jsx')), 'App btn-tts-test 必须清理 15s guardTimer');
    ok(/clearTimeout\(guardTimer\)/.test(read('src/pages/options.jsx')), 'Extension btn-tts-test 必须清理 15s guardTimer');
  });

  test('4b. 窄屏子页返回按钮带 aria-hidden="true" 的 ‹ 箭头且不改可访问名与光学门禁', () => {
    const shell = read('src/shared/settings/SettingsShell.jsx');
    const css = read('src/shared/settings/settings.css');
    ok(/id="settings-subpage-back"[^>]*><span className="back-chev" aria-hidden="true">‹<\/span>\{t\('settings_back', '返回'\)\}/.test(shell),
      '#settings-subpage-back 必须在返回文案前渲染 <span className="back-chev" aria-hidden="true">‹</span>');
    ok(/#settings-subpage-back \.back-chev/.test(css), 'settings.css 必须定义 #settings-subpage-back .back-chev 样式');
  });

  test('4c. 393×852 窄屏首页收紧纵向节奏让「今天待复习」入首屏，宽屏 ≥720px 220px 双列不受影响', () => {
    const css = read('app/style.css').replace(/\/\*[\s\S]*?\*\//g, '');
    ok(/\.heroes-need:not\(:has\(\*:not\(\[hidden\]\)\)\)\s*\{\s*margin:\s*0;?\s*\}/.test(css),
      '空 .heroes-need 不得占 10px 底部空距');
    ok(/\.today \.row #review[\s\S]{0,160}min-height:\s*44px/.test(css),
      '首页「开始复习」按钮命中区应收齐至 ≥44px');
    // 确认第二个窄屏块在 BEL-231 设置窄屏块之后，不破坏 bel231/bel335 对首块的正则匹配
    const blocks = [...css.matchAll(/@media \(max-width: 719\.98px\) \{([\s\S]*?)\n\}/g)].map((m) => m[1]);
    ok(blocks.length >= 2, 'app/style.css 应有独立的窄屏首页节奏 @media 块');
    const homeNarrow = blocks[blocks.length - 1];
    ok(/#app-listen-entry,\s*#app-subs-entry\s*\{[^}]*height:\s*204px/.test(homeNarrow),
      '窄屏主角卡保持 J15 等高常量 204px 以容纳「今天待复习」入首屏');
    ok(/\.status\[hidden\]\s*\+\s*#packs-pending\[hidden\]\s*\+\s*\.heroes\s*\{[^}]*margin-top:\s*10px/.test(homeNarrow),
      '状态行隐藏时主角卡顶部应保留 10px 呼吸间距不紧贴顶栏底线');
    ok(/\.today \.row button\s*\{[^}]*min-height:\s*44px/.test(homeNarrow),
      '窄屏 .today 按钮保持 ≥44px 触控命中区');
    // 宽屏 220px 双列保持原样
    ok(/@media \(min-width: 720px\) \{[\s\S]{0,400}#app-listen-entry,\s*#app-subs-entry\s*\{[^}]*height:\s*220px/.test(css),
      '宽屏（≥720px iPad/Mac）主角卡 220px 双列不得被改动');
  });
});
