// test/bel369-listen-e2e-bugs.test.js — BEL-369 端到端回归发现的 listen-model 两处真缺陷：
//
// 1. segCall 在模型断句路（segRoute === 'model'）遇到 401/402/403 硬停机错误时：
//    notePumpFailure 先触发 trHalt 停泵，随后 segFallback 看到 trHalt.blocksPump() 提前返回、
//    不进 passRow —— 而 segCall 自己从未调 tmFail(err)，导致 translate_fail 遥测整条丢失。
// 2. BEL-337 attribCatchup（LID 尚空时的短窗补收）在 commitAttribCatchup 提交前漏过回声闸
//    （echo.playingLangs / echo.isEcho）：自己朗读出去的话被录回后被 attrib 拦下、1.2s 后被
//    catchup 直接喂进 seg，触发重复翻译与无限回声循环。
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { describe, test, ok, eq, loadSrc } = require('./harness');
const CORE_SRC = fs.readFileSync(path.join(__dirname, '..', 'app', 'listen-core.js'), 'utf8');

function loadCore(clk) {
  const ctx = {
    module: { exports: {} }, exports: {},
    Date: { now: () => clk.now() },
    setTimeout: (fn, ms) => clk.setT(fn, ms),
    clearTimeout: (id) => clk.clearT(id),
    console,
  };
  vm.runInNewContext(CORE_SRC, ctx, { filename: 'listen-core.js' });
  return ctx.module.exports;
}

const T0 = 1_700_000_000_000;

function fakeClock() {
  let t0 = T0, seq = 1;
  const timers = new Map();
  const flush = async () => { for (let i = 0; i < 80; i++) await Promise.resolve(); };
  return {
    now: () => t0,
    setT: (fn, ms) => { const id = seq++; timers.set(id, { fn, at: t0 + (Number(ms) || 0) }); return id; },
    clearT: (id) => { timers.delete(id); },
    async runTo(ms) {
      const end = t0 + ms;
      for (;;) {
        let n = null;
        for (const [id, x] of timers) if (x.at <= end && (!n || x.at < n.x.at)) n = { id, x };
        if (!n) break;
        timers.delete(n.id);
        t0 = Math.max(t0, n.x.at);
        n.x.fn();
        await flush();
      }
      t0 = end;
      await flush();
    },
  };
}

function mkEl() {
  return {
    hidden: false, disabled: false, textContent: '', value: '', style: {},
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
    addEventListener() {}, setAttribute() {}, removeAttribute() {}, appendChild() {},
    querySelector() { return mkEl(); }, querySelectorAll() { return []; }, getAttribute() { return ''; },
  };
}

function makeSandbox(opts) {
  const o = opts || {};
  const clk = fakeClock();
  const C = loadCore(clk);
  const tracked = [];
  const spoken = [];
  const passCalls = [];
  const stored = Object.assign({
    listenOtherLang: 'en', listenMyLang: 'zh',
    listenAutoSpeak: !!o.autoSpeak, listenCapture: false,
    provider: 'custom_chat', apiKey: 'test-key', apiKeyOwner: 'custom_chat',
    apiBaseUrl: 'https://api.example.test/v1/chat/completions', apiModel: 'm',
  }, o.stored || {});
  const els = {};
  const getEl = (id) => { if (!els[id]) els[id] = mkEl(); return els[id]; };
  getEl('signed-in').hidden = false; getEl('signed-out').hidden = true;

  const sb = {
    window: {
      addEventListener() {}, removeEventListener() {},
      AudioContext: function () {}, webkitAudioContext: function () {},
      MT_FLAVOR: 'global',
      MT_LANGS: [{ code: 'en', label: 'English' }, { code: 'zh', label: '中文' }],
    },
    document: {
      getElementById: getEl, querySelector: () => mkEl(), querySelectorAll: () => [],
      addEventListener() {}, createElement: () => mkEl(), body: mkEl(), documentElement: mkEl(), hidden: false,
    },
    navigator: {
      platform: 'MacIntel', maxTouchPoints: 0, language: 'zh-CN', userAgent: 'test',
      mediaDevices: { getUserMedia: async () => ({ getTracks: () => [] }) },
    },
    btoa: (s) => Buffer.from(s, 'binary').toString('base64'),
    atob: (s) => Buffer.from(s, 'base64').toString('binary'),
    chrome: {
      storage: {
        local: {
          get: (k, cb) => cb(Object.assign({}, stored)),
          set: (patch, cb) => { Object.assign(stored, patch); if (cb) cb(); },
        },
        onChanged: { addListener() {} },
      },
      runtime: { getURL: (u) => u },
    },
    ListenCore: C,
    NativeAudio: {
      available: () => true, suspends: () => false, audioCaps: () => ({ system: 'ok' }),
      micStart: (rate, h) => { sb.__mic = h; return true; }, micStop: () => {}, recordMode: () => {},
      sessionStart: () => {}, sessionStop: () => {}, onEvent: () => {}, onTick: () => {},
      playingState: () => {}, nowPlaying: () => {}, micPermRead: () => {},
      subtitleShow: () => {}, subtitleState: () => {}, subtitleConfig: () => {},
      subtitleHide: () => {}, subtitleFloat: () => {}, capsProbe: async () => ({ system: 'ok' }),
    },
    NativeSpeech: {
      available: () => true,
      probeResult: () => ({ ok: true, reason: '', assets: 'installed', locales: [] }),
      probe: async () => ({ ok: true, reason: '', assets: 'installed', locales: [] }),
      ensureAssets: async () => ({ ok: true }),
      ensureLid: async () => ({ ok: true }),
      ensureVad: async () => ({ ok: true }),
      lidProbe: async () => ({ ok: true }),
      vadProbe: async () => ({ ok: true }),
      supportedLocales: () => ['en', 'zh'],
      lidPause: () => {}, diagAudio: () => {},
      onLid: () => () => {},
      sttOpen: (x) => { sb.__onEvent = x.onEvent; return { sendPcm: () => true, close() {}, cut() {} }; },
    },
    LearnTTS: o.autoSpeak ? {
      engine: () => ({ id: 'e2e_tts' }),
      configure: () => {},
      speak: (text, lang) => { spoken.push({ text, lang }); return Promise.resolve({ ok: true, done: Promise.resolve() }); },
      stop: () => {},
    } : { engine: () => null, configure: () => {}, speak: async () => ({ ok: false }), stop: () => {} },
    DiagLog: { push: () => {} },
    MTTelemetry: { track: (n, p) => { tracked.push({ n, p: p || {} }); }, once: () => {} },
    MTFeedback: { noteValueMoment: () => Promise.resolve() },
    LearnNotes: {
      resolveConfig: (s) => ({ provider: (s && s.provider) || 'custom_chat', apiKey: (s && s.apiKey) || '', baseUrl: (s && s.apiBaseUrl) || '', model: (s && s.apiModel) || 'm' }),
      shouldCapture: () => false, langAllowed: () => true,
    },
    LearnRules: require('../extension/content/learn-rules.js'),
    LearnDialog: { confirm: async () => true },
    LearnGrant: { activeIn: () => false },
    TranslationAPI: {
      resolveProvider: (id) => id || 'custom_chat',
      listenPass: async (prompt) => {
        passCalls.push(prompt);
        if (o.listenPass) return o.listenPass(prompt, passCalls.length);
        const m = String(prompt.user || '').match(/(?:待处理文本：|Text to process:)\n([\s\S]*?)\n\n/);
        const sent = (m ? m[1] : String(prompt.user || '')).trim();
        return JSON.stringify({ segments: [{ source: sent, translation: '译：' + sent }], remainder: '' });
      },
      translate: async (text) => '译：' + text,
    },
    EngineState: { byId: () => ({ id: 'custom_chat', type: 'chat-compat', defaultModel: 'm' }) },
    WireFormat: {
      formatFor: () => 'chat-compat',
      resolveEndpoint: () => 'https://api.example.test/v1/chat/completions',
      translationModelName: () => false,
    },
    Date: { now: () => clk.now() },
    setTimeout: (fn, ms) => clk.setT(fn, ms), clearTimeout: (id) => clk.clearT(id),
    setInterval: (fn, ms) => clk.setT(fn, ms), clearInterval: (id) => clk.clearT(id),
    console, URL,
  };

  return { sb, clk, tracked, spoken, passCalls };
}

async function bootListen(box) {
  const ctx = loadSrc('src/app/listen-model.js', 'AppListen', box.sb);
  const M = ctx.AppListen;
  M.wire({ session: () => ({ userId: 'u1', accessToken: 'tok' }) });
  await box.clk.runTo(50);
  M.open('conv');
  await box.clk.runTo(50);
  M.start();
  await box.clk.runTo(50);
  if (box.sb.__mic && box.sb.__mic.onState) box.sb.__mic.onState('granted', '');
  await box.clk.runTo(50);
  return M;
}

describe('BEL-369 — listen-model 模型断句 401 遥测与 catchup 回声闸', () => {
  test('segCall 遇 401 硬停机 ⇒ 恰好记 1 条 translate_fail{code:auth,status:401}，第二句不再发请求', async () => {
    const box = makeSandbox({
      listenPass: async () => {
        const err = new Error('bad key');
        err.code = 'auth';
        err.status = 401;
        err.route = 'direct';
        err.ms = 42;
        throw err;
      },
    });
    const M = await bootListen(box);
    eq(M._debug().phase, 'listening');
    eq(M._debug().seg.route, 'model');

    box.sb.__onEvent('final', { locale: 'en-US', text: 'Where is the ticket office?', conf: 0.95, alts: [], t0: 0, t1: 1000 });
    await box.clk.runTo(4000);
    box.sb.__onEvent('final', { locale: 'en-US', text: 'Is there a later train?', conf: 0.95, alts: [], t0: 5000, t1: 6000 });
    await box.clk.runTo(4000);

    const fails = box.tracked.filter((e) => e.n === 'translate_fail');
    eq(fails.length, 1, '401 硬停机后应恰好记 1 条 translate_fail，实际 ' + JSON.stringify(fails));
    eq(fails[0].p.provider, 'custom_chat');
    eq(fails[0].p.kind, 'subtitle');
    eq(fails[0].p.code, 'auth');
    eq(fails[0].p.status, 401);
    eq(fails[0].p.ms, 42);
    eq(M._debug().n26.halted, true);
    eq(box.passCalls.length, 1, '停泵后第二句不应再发翻译请求');
  });

  test('LID 尚空时，自己朗读的译文回流经 attribCatchup 必须被回声闸拦下（零重复翻译与零复读）', async () => {
    const box = makeSandbox({ autoSpeak: true, stored: { ttsEngine: 'e2e_tts' } });
    const M = await bootListen(box);
    eq(M._debug().phase, 'listening');

    // 第一句正常定稿 + 翻译 + 自动朗读
    box.sb.__onEvent('final', { locale: 'en-US', text: 'Please confirm the price.', conf: 0.95, alts: [], t0: 0, t1: 1000 });
    await box.clk.runTo(4000);
    eq(M._debug().rows.length, 1);
    eq(box.spoken.length, 1);
    eq(box.spoken[0].text, '译：Please confirm the price.');

    // 把刚读出去的译文原样回喂识别器（LID 仍为空 ⇒ 落进 attribCatchup 短窗）
    const callsBefore = box.passCalls.length;
    box.sb.__onEvent('final', { locale: 'en-US', text: box.spoken[0].text, conf: 0.9, alts: [], t0: 6000, t1: 7000 });
    await box.clk.runTo(5000);

    ok(M._debug().echoDropped > 0, '回声经 attribCatchup 也必须被回声闸计数并丢弃，实际 echoDropped=' + M._debug().echoDropped);
    eq(M._debug().rows.length, 1, '回声不得进入历史');
    eq(box.passCalls.length, callsBefore, '回声不得触发新的翻译请求');
    eq(box.spoken.length, 1, '回声不得再次触发自动朗读');
  });
});
