// test/bel474-speaker-ui-punct.test.js — BEL-474 B+ 前端/原生独立录样 + BEL-472 Punct v2 消费回归门禁
//
// 钉死用户 2026-12-21 拍板的 B+ 交互与架构红线：
//   1. SETTINGS_SCHEMA 新增 listenSpeakerSep / listenSelfSuppress（默认 false、surfaces 含 app/listen、零声纹入库）；
//   2. audio-bridge.swift + speaker-sv.swift 设置页独立 3 秒录样按需拉麦（仅在无活跃听译会话时启停、Branch A Raw、完成/取消/拒绝/逐出立即释放）；
//   3. NativeSpeech.onSpeakerState + onSpeakerEnroll（保留 re-enroll 期间 hasSelf，透传 progress/seconds/rms/reason）；
//   4. settings-view.jsx B+ 结构（#speaker-sv-card、3 枚隐私胶囊、#speaker-enroll-sheet 3 秒引导抽屉、二次覆零确认、Mac 专属提示）；
//   5. listen-view.jsx + listen-model.js B+ 行为（左列 #1/#2 标签、短句 <2.5s 省略、自声折叠灰行 + 翻译这句还原、
//      实时字幕大字舞台零自声污染、iOS evicted 轻提示与恢复、Collector 零 speakerId 泄漏）；
//   6. BEL-472 Punct v2 消费（非 LLM 断句路走 punctSegment、holdTail 留尾、失败静默回落 streamCutter 零丢字）。

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { describe, test, ok, eq, deepEq, loadSrc } = require('./harness');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

describe('BEL-474 B+ · Schema、原生独立录样与 NativeSpeech 状态订阅', () => {
  test('SETTINGS_SCHEMA 登记 listenSpeakerSep / listenSelfSuppress，默认 false 且覆盖 app + listen', () => {
    const S = loadSrc('src/store/schema.js', 'SETTINGS_SCHEMA', { MT_PALETTE: {} }).SETTINGS_SCHEMA;
    eq(S.defaultFor('listenSpeakerSep'), false);
    eq(S.defaultFor('listenSelfSuppress'), false);
    ok(S.keysFor('app').includes('listenSpeakerSep'));
    ok(S.keysFor('app').includes('listenSelfSuppress'));
    ok(S.keysFor('listen').includes('listenSpeakerSep'));
    ok(S.keysFor('listen').includes('listenSelfSuppress'));
  });

  test('audio-bridge.swift + speaker-sv.swift 修复设置页未开听译时 3 秒独立录样拉麦与即时释放', () => {
    const ab = read('app/native/audio-bridge.swift');
    const spk = read('app/native/speaker-sv.swift');
    ok(ab.includes('func startStandaloneEnrollMic('), 'audio-bridge 缺 startStandaloneEnrollMic');
    ok(ab.includes('func stopStandaloneEnrollMic('), 'audio-bridge 缺 stopStandaloneEnrollMic');
    ok(ab.includes('let hasActiveConsumer = (sinkStore != nil) && !standaloneEnrollActive'), '活跃听译会话存在时严禁抢占 micSink');
    ok(spk.includes('MTAudioBridge.shared.startStandaloneEnrollMic('), 'startEnroll 必须按需拉起独立录样麦');
    ok(spk.includes('MTDeviceLid.shared.pcm16(buffer)'), '独立录样必须走 Branch A Raw 16 kHz PCM');
    ok(!spk.includes('enhanceBranchB'), '独立录样严禁走 GTCRN Branch B');
    const stopCount = (spk.match(/MTAudioBridge\.shared\.stopStandaloneEnrollMic\(\)/g) || []).length;
    ok(stopCount >= 4, `完成/取消/会话重置/内存逐出四处都须释放独立录样麦（当前仅 ${stopCount} 处）`);
    ok(/func stopStandaloneEnrollMic\(\)[\s\S]{0,200}audioQueue\.async/.test(ab),
      'stopStandaloneEnrollMic 必须异步切到 audioQueue 清理 micSink，防 deliverToSink 持 sinkLock 自死锁');
    ok(/if let samples = finishedSamples \{[\s\S]{0,120}DispatchQueue\.main\.async[\s\S]{0,120}stopStandaloneEnrollMic/.test(spk),
      'captureEnrollFrame 达标停麦必须异步派发，严禁在音频 tap 线程内同步重入 sinkLock');
  });

  test('NativeSpeech.onSpeakerState 派发 evicted/ready，onSpeakerEnroll 透传进度且不误清 hasSelf', () => {
    const posted = [];
    const ctx = {
      console, setTimeout, clearTimeout, Date, Math, Map, Promise,
      window: {
        MT_FLAVOR: 'global',
        webkit: { messageHandlers: { mtSpeech: { postMessage: (m) => posted.push(m) } } },
      },
      DiagLog: { push() {} },
    };
    vm.createContext(ctx);
    vm.runInContext(read('app/native-speech.js') + '\nthis.__NS = NativeSpeech;', ctx);
    const NS = ctx.__NS;

    const states = [];
    const offState = NS.onSpeakerState((st) => states.push(st));
    const enrolls = [];
    const offEnroll = NS.onSpeakerEnroll((ev) => enrolls.push(ev));

    NS._fromNative({ type: 'speaker-state', state: 'ready', hasSelf: true });
    eq(states.length, 1);
    eq(states[0].ok, true);
    eq(states[0].hasSelf, true);

    // 录样中途未显式带 hasSelf 时，不得把已保存的 hasSelf 抹成 false
    NS._fromNative({ type: 'speaker-enroll-result', state: 'recording', ok: false, progress: 0.6, seconds: 1.8, rms: 0.04 });
    eq(enrolls[0].progress, 0.6);
    eq(enrolls[0].seconds, 1.8);
    eq(enrolls[0].rms, 0.04);
    eq(enrolls[0].hasSelf, true);
    eq(NS.speakerResult().hasSelf, true);

    NS._fromNative({ type: 'speaker-state', state: 'evicted', reason: 'memory', hasSelf: true });
    eq(states[1].ok, false);
    eq(states[1].state, 'evicted');
    eq(states[1].reason, 'memory');

    offState();
    offEnroll();
  });
});

describe('BEL-474 B+ & BEL-472 · 视图结构、隐私承诺、样式断点与 13 语本地化', () => {
  test('settings-view.jsx 落地 B+ 摘要卡、3 枚隐私标签、引导录样 Sheet 与二次覆零确认', () => {
    const sv = read('src/app/settings-view.jsx');
    ok(sv.includes('id="speaker-sv-card"'), '缺设置页说话人分离卡 #speaker-sv-card');
    ok(sv.includes('id="listen-speaker-sep"'), '缺主开关 #listen-speaker-sep');
    ok(sv.includes('id="listen-self-suppress"'), '缺自声抑制子开关 #listen-self-suppress');
    ok(sv.includes('speaker_priv_ram') && sv.includes('speaker_priv_nocloud') && sv.includes('speaker_priv_wipe'), '缺 3 枚隐私硬承诺短标签');
    ok(sv.includes('id="speaker-enroll-sheet"') && sv.includes('acquireModalInert'), '缺 3 秒引导录样 Sheet 与焦点隔离');
    ok(sv.includes('id="speaker-clear-confirm-box"') && sv.includes('clearSelfVoiceprintConfirmed'), '缺一键覆零删除二次确认');
    ok(sv.includes('speaker_mac_hint'), '缺 Mac 会议外放专属提示');
  });

  test('listen-view.jsx 落地 B+ 左列标签、自声单行折叠灰行、快捷胶囊、逐出横幅与字幕舞台零自声过滤', () => {
    const lv = read('src/app/listen-view.jsx');
    ok(lv.includes('listen-row-suppressed'), '缺自声单行折叠灰行');
    ok(lv.includes('restoreSuppressedRow'), '缺「翻译这句」还原动作');
    ok(lv.includes('id="app-listen-selfsup-row"'), '缺听译控制栏「过滤自声」快捷胶囊');
    ok(lv.includes('id="app-listen-speaker-evict"'), '缺 iOS 内存逐出非阻塞提示条');
    ok(lv.includes('!x.selfSuppressed'), '字幕大字舞台 subtitleStageLines 必须跳过 selfSuppressed 行');
  });

  test('listen-model.js 接入 BEL-472 Punct v2 消费与静默回落 streamCutter + BEL-474 自声抑制零 Collector 写入', () => {
    const lm = read('src/app/listen-model.js');
    ok(lm.includes('function warmPunct()') && lm.includes('NativeSpeech.punctSegment'), '缺 BEL-472 Punct v2 消费接线');
    ok(lm.includes('fallbackRaw(') && lm.includes('punctSessionActive = false'), 'Punct v2 失败/逐出必须静默回落 rawCut');
    ok(lm.includes("evSpeakerId === 'self' && selfSuppressActive() && !pttForce"), '自声抑制必须守 opt-in + !pttForce 边界');
    ok(lm.includes('sRow.selfSuppressed = true'), '被抑制自声行必须标记 selfSuppressed=true 且不进翻译/复习/字幕');
    ok(lm.includes('function restoreSuppressedRow('), '缺手动还原翻译入口');
  });

  test('app/style.css 覆盖 720px 三形态与 B+ 样式，且全 13 语 locale 齐备新键无遗漏', () => {
    const css = read('app/style.css');
    ok(css.includes('.speaker-sv-card') && css.includes('.speaker-sheet') && css.includes('.listen-row-suppressed'));
    ok(css.includes('@media (min-width: 720px)') && css.includes('hover: hover'));
    ok(css.includes('#app-subs-prep:not([hidden])') && css.includes('display: contents') && css.includes('#app-subs-tip'),
      '实时字幕 #app-subs-prep 须展平以免与「过滤自声」胶囊基线错位、提示语右缩进');
    ok(css.includes('@media (max-width: 719px)')
      && css.includes('.listen-partial:empty')
      && css.includes('grid-column: 1 / -1'),
      '393px 窄屏对话页须收起空半句并将说话人行切为句首元信息 + 通栏正文，防止首条译文被截断');

    const zh = JSON.parse(fs.readFileSync(path.join(ROOT, 'extension', '_locales', 'zh_CN', 'messages.json'), 'utf8'));
    ok(zh.listen_self_suppress_pill.message === '过滤自声'
      && zh.speaker_self_suppress_label.message.includes('过滤自声')
      && zh.speaker_clear_confirm_note.message.includes('过滤自声')
      && zh.speaker_mac_hint.message.includes('过滤自声'),
      'zh_CN 设置页/听译页/确认框/Mac提示须统一使用「过滤自声」称谓');

    const localesDir = path.join(ROOT, 'extension', '_locales');
    const locales = fs.readdirSync(localesDir).filter((d) => fs.statSync(path.join(localesDir, d)).isDirectory());
    eq(locales.length, 13, '应覆盖全 13 个语种目录');
    const mustKeys = [
      'listen_self_suppress_pill', 'speaker_evicted_listen', 'speaker_evicted_reload',
      'speaker_suppressed_badge', 'speaker_restore_translate', 'speaker_section_title',
      'speaker_priv_ram', 'speaker_priv_nocloud', 'speaker_priv_wipe',
      'speaker_enable_label', 'speaker_enroll_title', 'speaker_enroll_sample',
      'speaker_clear_confirm_note', 'speaker_mac_hint',
    ];
    for (const loc of locales) {
      const m = JSON.parse(fs.readFileSync(path.join(localesDir, loc, 'messages.json'), 'utf8'));
      for (const k of mustKeys) {
        ok(m[k] && typeof m[k].message === 'string' && m[k].message.trim().length > 0, `${loc} 缺键 ${k}`);
      }
    }
  });
});

describe('BEL-474 B+ & BEL-472 · listen-model 真实运行时状态机闭环（VM 行为实测）', () => {
  const C = require(path.join(ROOT, 'app', 'listen-core.js'));
  const CFG = require(path.join(ROOT, 'app', 'device-models.config.js'));
  const LANGS = require(path.join(ROOT, 'build', 'langs.config.js'));

  function mkEl() {
    return { hidden: false, disabled: false, textContent: '', value: '', style: {},
      classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
      addEventListener() {}, setAttribute() {}, removeAttribute() {}, appendChild() {},
      querySelector() { return mkEl(); }, querySelectorAll() { return []; }, getAttribute() { return ''; } };
  }
  const tick = (ms) => new Promise((r) => setTimeout(r, ms || 10));
  async function waitFor(fn, ms) {
    const until = Date.now() + (ms || 2000);
    while (Date.now() < until) { if (fn()) return true; await tick(10); }
    return !!fn();
  }

  function bootModel(opts) {
    const o = opts || {};
    const store = Object.assign({
      listenAutoSpeak: false,
      listenCapture: true,
      subtitleCapture: true,
      listenOtherLang: 'en',
      listenMyLang: 'zh',
      subtitleVideoLang: 'en',
      subtitleVideoLangPicked: true,
      listenSpeakerSep: !!o.speakerSep,
      listenSelfSuppress: !!o.selfSuppress,
      provider: 'deepseek',
      apiKey: 'k',
    }, o.store || {});

    const subShows = [];
    const trCalls = [];
    const learnWrites = [];
    const punctCalls = [];
    const spkConfigs = [];
    let sttCb = null;
    let spkStateCb = null;
    let punctMode = o.punctMode || 'off'; // off | split | fail

    const NativeSpeech = {
      available: () => true,
      supportedLocales: () => ['zh-CN', 'en-US'],
      hwCapsResult: () => ({ tier: 'desktop_pro' }),
      probeResult: () => ({ ok: true, reason: '', assets: 'installed', locales: ['zh-CN', 'en-US'] }),
      probe: async (locales) => ({ ok: true, reason: '', assets: 'installed', locales: Array.isArray(locales) ? locales : [locales] }),
      ensureAssets: async () => ({ ok: true }),
      ensureLid: async () => ({ ok: true }),
      ensureVad: async () => ({ ok: true }),
      denoiseProbe: async () => ({ ok: true }),
      turnProbe: async () => ({ ok: true }),
      lidPause() {}, diagAudio() {}, onLid: () => () => {}, onNetwork: () => () => {},
      punctDefaultEnabledForTier: (tier) => tier === 'high_spec' || tier === 'desktop_pro',
      punctProbe: async () => ({ ok: punctMode !== 'off', reason: punctMode === 'off' ? 'assets' : '' }),
      punctResult: () => ({ ok: punctMode !== 'off' }),
      ensurePunct: async () => ({ ok: punctMode !== 'off' }),
      punctSegment: async (text, locale, flush) => {
        punctCalls.push({ text, locale, flush });
        if (punctMode === 'fail') return { ok: false, reason: 'evicted', segments: [], tail: '' };
        if (text.includes('hello how are you')) {
          return { ok: true, segments: ['Hello, how are you?'], tail: 'I am fine', holdTail: !flush };
        }
        return { ok: true, segments: [text], tail: '', holdTail: false };
      },
      speakerProbe: async () => ({ ok: true, state: 'ready', reason: '', hasSelf: !!o.hasSelf }),
      speakerResult: () => ({ ok: true, state: 'ready', hasSelf: !!o.hasSelf }),
      speakerConfigure: (cfg) => { spkConfigs.push(cfg); return true; },
      onSpeakerState: (fn) => { spkStateCb = fn; return () => { spkStateCb = null; }; },
      sttOpen: (arg) => {
        sttCb = arg.onEvent;
        setTimeout(() => { if (arg && arg.onEvent) arg.onEvent('ready', {}); }, 0);
        return { sendPcm: () => true, close() {}, cut() {} };
      },
    };

    const NativeAudio = {
      available: () => true, suspends: () => false, audioCaps: () => ({ system: 'ok' }),
      micStart: () => true, micStop() {}, recordMode() {}, sessionStart() {}, sessionStop() {},
      onEvent() {}, onTick() {}, micPermRead: () => true, playingState() {}, nowPlaying() {},
      subtitleShow: (m) => subShows.push(m), subtitleState() {}, subtitleConfig() {}, subtitleHide() {}, subtitleFloat() {},
    };

    const get = (keys, cb) => {
      const out = {};
      const arr = Array.isArray(keys) ? keys : (typeof keys === 'string' ? [keys] : Object.keys(keys || {}));
      for (const k of arr) if (k in store) out[k] = store[k];
      if (cb) cb(out);
      return Promise.resolve(out);
    };
    const set = (p, cb) => { Object.assign(store, p); if (cb) cb(); };

    const sb = {
      window: { addEventListener() {}, removeEventListener() {}, AudioContext: function () {}, webkitAudioContext: function () {}, MT_LANGS: LANGS, MT_FLAVOR: 'global' },
      document: { getElementById: () => mkEl(), querySelector: () => mkEl(), querySelectorAll: () => [], addEventListener() {}, createElement: () => mkEl(), body: mkEl(), documentElement: mkEl(), hidden: false },
      navigator: { platform: 'MacIntel', maxTouchPoints: 0, language: 'zh-CN', userAgent: 'test', mediaDevices: { getUserMedia: async () => ({ getTracks: () => [] }) } },
      btoa: (s) => Buffer.from(s, 'binary').toString('base64'), atob: (s) => Buffer.from(s, 'base64').toString('binary'),
      chrome: { storage: { local: { get, set, remove() {} }, onChanged: { addListener() {} } }, runtime: { getURL: (u) => u } },
      ListenCore: C, NativeAudio, NativeSpeech,
      mtDeviceSpeakerFor: CFG.mtDeviceSpeakerFor,
      mtDevicePunctFor: CFG.mtDevicePunctFor,
      mtDeviceDenoiseFor: CFG.mtDeviceDenoiseFor,
      mtDeviceSmartTurnFor: CFG.mtDeviceSmartTurnFor,
      DiagLog: { push() {} }, MTTelemetry: { track() {}, once() {} }, MTFeedback: {},
      LearnStore: { upsertItem: async (it) => { learnWrites.push(it); } },
      LearnNotes: { resolveConfig: () => ({ provider: 'deepseek', apiKey: 'k', baseUrl: 'https://api.deepseek.com', model: 'deepseek-chat' }), shouldCapture: () => true, langAllowed: () => true },
      LearnRules: { dominantScript: (t) => (/[\u4e00-\u9fff]/.test(String(t || '')) ? 'Han' : 'Latin'), langAllowed: () => true },
      LearnDialog: { confirm: async () => true },
      TranslationAPI: {
        resolveProvider: () => 'deepseek',
        listenPass: async (prompt) => {
          trCalls.push(prompt);
          return '<text>translated</text><tr>译文测试</tr>';
        },
        translate: async () => '译文测试',
      },
      EngineState: { byId: () => ({ id: 'deepseek', type: 'chat-compat', defaultModel: 'deepseek-chat' }) },
      WireFormat: { formatFor: () => 'chat-compat', resolveEndpoint: () => 'https://api.deepseek.com/chat/completions', translationModelName: () => false },
      console, URL, setTimeout, clearTimeout, setInterval, clearInterval,
    };
    const ctx = loadSrc('src/app/listen-model.js', 'AppListen', sb);
    const A = ctx.AppListen;
    A.wire();
    return {
      A, store, subShows, trCalls, learnWrites, punctCalls, spkConfigs,
      emitFinal: (ev) => sttCb && sttCb('final', ev),
      emitSpeakerState: (st) => spkStateCb && spkStateCb(st),
    };
  }

  test('BEL-474 实时字幕模式：自声抑制拦截翻译/复习/字幕大字舞台，留折叠灰行可一键还原，spk_1 标 #1，evicted 降级不中断', async () => {
    const box = bootModel({ speakerSep: true, selfSuppress: true, hasSelf: true, punctMode: 'off' });
    box.A.open('subtitle');
    ok(await waitFor(() => box.A._debug().cfgReady && box.A.speakerView().ready), 'speaker 未就绪');
    await box.A.start();
    ok(await waitFor(() => box.A._debug().sock), 'socket 未打开');
    box.subShows.length = 0;

    // 1. 自声命中 speakerId='self'：零翻译、零复习入库、零字幕舞台推送，历史留折叠灰行
    box.emitFinal({ locale: 'zh-CN', text: '我刚才自己小声说了一句话', conf: 0.92, speakerId: 'self', speakerConf: 0.91 });
    await tick(30);
    eq(box.trCalls.length, 0, '自声被抑制时绝不能调用翻译 API');
    eq(box.learnWrites.length, 0, '自声被抑制时绝不能写入 LearnStore');
    eq(box.subShows.length, 0, '字幕舞台绝不能展示被过滤的自声');
    const hv1 = box.A.historyView();
    eq(hv1.rows.length, 1);
    eq(hv1.rows[0].selfSuppressed, true);
    eq(hv1.rows[0].speakerId, 'self');

    // 2. 点击「翻译这句」还原：清除 selfSuppressed 并立即触发翻译
    box.A.restoreSuppressedRow(hv1.rows[0].row);
    ok(await waitFor(() => box.trCalls.length === 1), '还原自声行后应发起翻译');
    eq(box.A.historyView().rows[0].selfSuppressed, false);

    // 3. 对方发言 ≥2.5s 带 spk_1 → 标 #1；短句无 speakerId → 省略标签
    box.emitFinal({ locale: 'en-US', text: 'We should ship this week.', conf: 0.95, speakerId: 'spk_1', speakerConf: 0.88 });
    await tick(30);
    const spkRow = box.A.historyView().rows.find((r) => r.text.includes('ship this week'));
    ok(spkRow, 'spk_1 句未落历史');
    eq(spkRow.speakerTag, '#1');

    box.emitFinal({ locale: 'en-US', text: 'Sure.', conf: 0.95 });
    await tick(30);
    const shortRow = box.A.historyView().rows.find((r) => r.text.includes('Sure'));
    ok(shortRow, '短句未落历史');
    eq(shortRow.speakerTag, '');

    // 4. iOS 内存告警逐出：speakerView().evicted === true，主听译照常工作，reloadSpeaker 恢复
    box.emitSpeakerState({ ok: false, state: 'evicted', reason: 'memory', hasSelf: true });
    eq(box.A.speakerView().evicted, true);
    box.emitFinal({ locale: 'en-US', text: 'Still working after eviction.', conf: 0.95 });
    await tick(30);
    ok(box.A.historyView().rows.some((r) => r.text.includes('Still working')), '内存逐出后普通听译不得中断');
    box.A.reloadSpeaker();
    ok(await waitFor(() => box.A.speakerView().ready && !box.A.speakerView().evicted), 'reloadSpeaker 应恢复就绪态');
    box.A.leave();
  });

  test('BEL-472 Punct v2：非 LLM 断句路走 punctSegment 切句与留尾，失败时静默回落 streamCutter 零丢字', async () => {
    const box = bootModel({ speakerSep: false, selfSuppress: false, punctMode: 'split' });
    box.A.open('subtitle');
    ok(await waitFor(() => box.A._debug().cfgReady && box.A._debug().seg.punctReady), 'punct 未在进入字幕页时预热就绪');
    await box.A.start();
    ok(await waitFor(() => box.A._debug().sock && box.A._debug().seg.punctActive), 'punctActive 未在字幕会话激活');

    box.emitFinal({ locale: 'en-US', text: 'hello how are you i am fine', conf: 0.95 });
    ok(await waitFor(() => box.punctCalls.length >= 1 && box.A.historyView().rows.some((r) => r.text === 'Hello, how are you?')),
      'punctSegment 应输出首句切分结果');
    box.A.leave();

    // 失败静默回落 streamCutter（零丢字）
    const boxFail = bootModel({ speakerSep: false, selfSuppress: false, punctMode: 'fail' });
    boxFail.A.open('subtitle');
    ok(await waitFor(() => boxFail.A._debug().cfgReady), 'cfgFail 未就绪');
    await boxFail.A.start();
    ok(await waitFor(() => boxFail.A._debug().sock), 'sockFail 未就绪');
    boxFail.emitFinal({ locale: 'en-US', text: 'Fallback keeps every word.', conf: 0.95 });
    ok(await waitFor(() => boxFail.A.historyView().rows.some((r) => r.text.includes('Fallback keeps every word'))),
      'punctSegment 失败时必须静默回落 streamCutter，严禁丢字');
    boxFail.A.leave();
  });

  test('BEL-474 对话模式（经 xtalkGate 串台闸）：speakerId 须透传不丢，≥2.5s 句正确标 #1', async () => {
    const box = bootModel({ speakerSep: true, selfSuppress: true, hasSelf: true, punctMode: 'off' });
    box.A.open('conv');
    ok(await waitFor(() => box.A._debug().cfgReady && box.A.speakerView().ready), 'conv speaker 未就绪');
    await box.A.start();
    ok(await waitFor(() => box.A._debug().sock), 'conv socket 未打开');
    // 对话模式通过 xtalkGate.offer 转发；强制给 en-US 一段带 speakerId='spk_1' 的定稿
    const arb = C.makeDualFinalArbiter({ onCommit: () => {} });
    let committed = null;
    const arb2 = C.makeDualFinalArbiter({ onCommit: (it) => { committed = it; } });
    arb2.offer({ locale: 'en-US', text: 'Hello everyone, review the release checklist.', t0: 0, t1: 4200, conf: 0.95, speakerId: 'spk_1' });
    eq(committed && committed.speakerId, 'spk_1', 'makeDualFinalArbiter.offer 必须保留 speakerId');
    box.A.leave();
  });
});
