// test/bel407-409-listen-subtitles-fixes.test.js — Strict TDD regression suite for
// BEL-407 (PROD-R2-01, PROD-R2-02, PROD-R2-04, PROD-R2-05, PROD-R2-06, PROD-LISTEN-02)
// and BEL-409 (PROD-LISTEN-01 / BEL-366 space-less Thai/CJK boundary overlap & combining marks).
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { describe, test, ok, eq, deepEq, run, loadSrc } = require('./harness');

const ROOT = path.join(__dirname, '..');
const CORE_SRC = fs.readFileSync(path.join(ROOT, 'app', 'listen-core.js'), 'utf8');
const T0 = 1_700_000_000_000;

function fakeClock() {
  let t0 = T0;
  let seq = 1;
  const timers = new Map();
  let intervalsScheduled = 0;
  let intervalsCleared = 0;
  let timeoutsScheduled = 0;
  let timeoutsCleared = 0;
  let intervalTicks = 0;

  const flush = async () => {
    for (let i = 0; i < 60; i++) await Promise.resolve();
  };

  return {
    now: () => t0,
    setT(fn, ms) {
      const id = seq++;
      timeoutsScheduled++;
      timers.set(id, { fn, at: t0 + Math.max(0, Number(ms) || 0), interval: null });
      return id;
    },
    clearT(id) {
      if (timers.delete(id)) timeoutsCleared++;
    },
    setI(fn, ms) {
      const id = seq++;
      const step = Math.max(1, Number(ms) || 1);
      intervalsScheduled++;
      timers.set(id, { fn, at: t0 + step, interval: step });
      return id;
    },
    clearI(id) {
      if (timers.delete(id)) intervalsCleared++;
    },
    activeCount: () => timers.size,
    activeIntervals: () => [...timers.values()].filter((x) => x.interval != null).length,
    activeTimeouts: () => [...timers.values()].filter((x) => x.interval == null).length,
    intervalTicks: () => intervalTicks,
    resetIntervalTicks: () => { intervalTicks = 0; },
    stats: () => ({
      active: timers.size,
      intervalsScheduled,
      intervalsCleared,
      timeoutsScheduled,
      timeoutsCleared,
      intervalTicks,
    }),
    async runTo(deltaMs) {
      const end = t0 + deltaMs;
      for (;;) {
        let next = null;
        for (const [id, x] of timers) {
          if (x.at <= end && (!next || x.at < next.x.at)) next = { id, x };
        }
        if (!next) break;
        t0 = Math.max(t0, next.x.at);
        if (next.x.interval != null) {
          next.x.at = t0 + next.x.interval;
          intervalTicks++;
        } else {
          timers.delete(next.id);
        }
        next.x.fn();
        await flush();
      }
      t0 = end;
      await flush();
    },
    flush,
  };
}

function loadCore(clk) {
  const ctx = {
    module: { exports: {} },
    exports: {},
    Date: { now: () => clk.now() },
    setTimeout: (fn, ms) => clk.setT(fn, ms),
    clearTimeout: (id) => clk.clearT(id),
    console,
  };
  vm.runInNewContext(CORE_SRC, ctx, { filename: 'app/listen-core.js' });
  return ctx.module.exports;
}

function mkEl() {
  return {
    hidden: false, disabled: false, textContent: '', value: '', style: {},
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
    addEventListener() {}, setAttribute() {}, removeAttribute() {}, appendChild() {},
    querySelector() { return mkEl(); }, querySelectorAll() { return []; }, getAttribute() { return ''; },
  };
}

function bootListenModel(opts = {}) {
  const clk = fakeClock();
  const C = loadCore(clk);
  const shows = [];
  const states = [];
  const configs = [];
  const spoken = [];
  const passCalls = [];
  const translateCalls = [];
  const els = {};
  const getEl = (id) => { if (!els[id]) els[id] = mkEl(); return els[id]; };
  getEl('signed-in').hidden = false;
  getEl('signed-out').hidden = true;

  const stored = Object.assign({
    listenMyLang: 'zh',
    listenOtherLang: 'en',
    subtitleVideoLang: 'en',
    subtitleVideoLangPicked: true,
    listenAutoSpeak: !!opts.autoSpeak,
    listenCapture: false,
    subtitleCapture: false,
    provider: 'custom_chat',
    apiKey: 'test-key',
    apiKeyOwner: 'custom_chat',
    apiBaseUrl: 'https://api.example.test/v1/chat/completions',
    apiModel: 'm',
  }, opts.stored || {});

  const sb = {
    window: {
      addEventListener() {}, removeEventListener() {},
      AudioContext: function () {}, webkitAudioContext: function () {},
      MT_FLAVOR: 'global',
      MT_LANGS: [
        { code: 'en', label: 'English' },
        { code: 'zh', label: '中文' },
        { code: 'ja', label: '日本語' },
        { code: 'th', label: 'ไทย' },
      ],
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
          remove: (k, cb) => { delete stored[k]; if (cb) cb(); },
        },
        onChanged: { addListener() {} },
      },
      runtime: { getURL: (u) => u },
    },
    ListenCore: C,
    NativeAudio: {
      available: () => true,
      suspends: () => false,
      audioCaps: () => ({ system: 'ok' }),
      micStart: (rate, h) => { sb.__mic = h; return true; },
      micStop: () => {},
      recordMode: () => {},
      sessionStart: () => {},
      sessionStop: () => {},
      onEvent: () => {},
      onTick: () => {},
      playingState: () => {},
      nowPlaying: () => {},
      micPermRead: () => {},
      subtitleShow: (p) => { shows.push(Object.assign({ at: clk.now() }, p)); },
      subtitleState: (st, pct) => { states.push({ at: clk.now(), state: st, pct }); },
      subtitleConfig: (cfg) => { configs.push(cfg); },
      subtitleHide: () => {},
      subtitleFloat: () => {},
      capsProbe: async () => ({ system: 'ok' }),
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
      supportedLocales: () => ['en', 'zh', 'ja', 'th'],
      lidPause: () => {},
      diagAudio: () => {},
      onLid: (fn) => { sb.__onLid = fn; return () => {}; },
      sttOpen: (x) => { sb.__onEvent = x.onEvent; return { sendPcm: () => true, close() {}, cut() {} }; },
    },
    LearnTTS: opts.tts || (opts.autoSpeak ? {
      engine: () => ({ id: 'test_tts' }),
      configure: () => {},
      speak: (text, lang) => {
        spoken.push({ text, lang });
        return new Promise((res) => clk.setT(() => res({ ok: true, done: Promise.resolve() }), 30));
      },
      stop: () => {},
    } : { engine: () => null, configure: () => {}, speak: async () => ({ ok: false }), stop: () => {} }),
    DiagLog: { push: () => {} },
    MTTelemetry: { track: () => {}, once: () => {} },
    MTFeedback: { noteValueMoment: () => Promise.resolve() },
    LearnNotes: {
      resolveConfig: (s) => ({
        provider: (s && s.provider) || 'custom_chat',
        apiKey: (s && s.apiKey) || '',
        baseUrl: (s && s.apiBaseUrl) || '',
        model: (s && s.apiModel) || 'm',
      }),
      shouldCapture: () => false,
      langAllowed: () => true,
    },
    LearnRules: require('../extension/content/learn-rules.js'),
    LearnDialog: { confirm: async () => true },
    LearnGrant: { activeIn: () => false },
    TranslationAPI: {
      LANG_NAMES: { en: 'English', zh: 'Simplified Chinese', 'zh-CN': 'Simplified Chinese', ja: 'Japanese', th: 'Thai' },
      resolveProvider: (id) => id || 'custom_chat',
      listenPass: async (prompt) => {
        passCalls.push(prompt);
        if (opts.listenPass) return opts.listenPass(prompt, passCalls.length, clk);
        const sys = String((prompt && prompt.system) || '');
        const user = String((prompt && prompt.user) || '');
        if (/"segments"\s*:\s*\[/.test(sys)) {
          const m = user.match(/(?:待处理文本：|Text to process:)\n([\s\S]*?)\n\n/);
          const buf = (m ? m[1] : user).trim();
          return JSON.stringify({ segments: [{ source: buf, translation: 'TR:' + buf }], remainder: '' });
        }
        const m = user.split('Transcript sentence:\n');
        const sent = (m[1] || user).trim();
        return 'T: ' + sent + '\nX: 译：' + sent;
      },
      translate: async (text, toLang) => {
        translateCalls.push({ text, toLang, at: clk.now() });
        if (opts.translate) return opts.translate(text, toLang, translateCalls.length, clk);
        return 'INC:' + text;
      },
    },
    EngineState: { byId: () => ({ id: 'custom_chat', type: 'chat-compat', defaultModel: 'm' }) },
    WireFormat: {
      formatFor: () => 'chat-compat',
      resolveEndpoint: () => 'https://api.example.test/v1/chat/completions',
      translationModelName: () => false,
    },
    Date: { now: () => clk.now() },
    setTimeout: (fn, ms) => clk.setT(fn, ms),
    clearTimeout: (id) => clk.clearT(id),
    setInterval: (fn, ms) => clk.setI(fn, ms),
    clearInterval: (id) => clk.clearI(id),
    console,
    URL,
  };

  const ctx = loadSrc('src/app/listen-model.js', 'AppListen', sb);
  const A = ctx.AppListen;
  A.wire({ session: () => ({ userId: 'u1' }), openSettings: () => {} });
  return { A, C, sb, clk, shows, states, configs, spoken, passCalls, translateCalls, stored };
}

async function startSubtitleSession(box) {
  box.A.open('subtitle');
  await box.clk.runTo(50);
  await box.A.start();
  await box.clk.runTo(50);
  if (box.sb.__mic && box.sb.__mic.onState) box.sb.__mic.onState('granted', '', 'system');
  if (box.sb.__onEvent) box.sb.__onEvent('ready', {});
  await box.clk.runTo(20);
}

// ─── 1. PROD-R2-02: Subtitle blank-bar flashes ──────────────────────────────

describe('BEL-407 · PROD-R2-02: subtitle bar never flashes blank while buffered or awaiting translation', () => {
  test('makeStreamCutter.pending() supports zero-arg lookup across active buffered streams', () => {
    const clk = fakeClock();
    const C = loadCore(clk);
    const out = [];
    const sc = C.makeStreamCutter((l, s) => out.push({ l, s }), {
      now: () => clk.now(),
      setTimeout: (fn, ms) => clk.setT(fn, ms),
      clearTimeout: (id) => clk.clearT(id),
      flushMs: 1200,
      maxAgeMs: 4000,
    });
    eq(sc.pending(), '');
    sc.add('en-US', 'Alloys are basically a mixture');
    eq(sc.pending('en-US'), 'Alloys are basically a mixture');
    eq(sc.pending(), 'Alloys are basically a mixture');
    sc.add('en-US', 'of two or more metals.');
    eq(out.length, 1);
    eq(sc.pending(), '');
  });

  test('non-terminal final, terminal commit, and punct-only partial produce 0 blank-bar flashes', async () => {
    let resolvePass = null;
    const box = bootListenModel({
      listenPass: () => new Promise((res) => { resolvePass = res; }),
    });
    await startSubtitleSession(box);

    box.sb.__onEvent('partial', { locale: 'en-US', text: 'Alloys are', conf: -1 });
    await box.clk.runTo(50);
    box.sb.__onEvent('partial', { locale: 'en-US', text: 'Alloys are basically a mixture', conf: -1 });
    await box.clk.runTo(50);

    // Non-terminal final enters cutter.pending()
    box.sb.__onEvent('final', { locale: 'en-US', text: 'Alloys are basically a mixture', conf: 0.91, t0: 200, t1: 2200 });
    await box.clk.runTo(50);
    eq(box.A._debug().partial, 'Alloys are basically a mixture', 'buffered non-terminal final must stay visible in partial');

    // Punctuation-only volatile blip must NOT blank the floating bar
    box.sb.__onEvent('partial', { locale: 'en-US', text: '...', conf: -1 });
    await box.clk.runTo(50);

    // Continuation partial + terminal final (commits onFinal while passRow is still in-flight)
    box.sb.__onEvent('partial', { locale: 'en-US', text: 'of two or more metals.', conf: -1 });
    await box.clk.runTo(50);
    box.sb.__onEvent('final', { locale: 'en-US', text: 'of two or more metals.', conf: 0.94, t0: 2300, t1: 3800 });
    await box.clk.runTo(50);

    // While passRow is still pending, the last subtitleShow MUST still hold the sentence (not blank!)
    const lastBeforePass = box.shows[box.shows.length - 1];
    ok(lastBeforePass && /Alloys are basically a mixture/.test(lastBeforePass.orig),
      `bar flashed blank while passRow was in-flight: ${JSON.stringify(lastBeforePass)}`);

    // Now resolve passRow
    resolvePass('T: Alloys are basically a mixture of two or more metals.\nX: 合金基本上是两种或更多金属的混合物。');
    await box.clk.runTo(50);

    const hasMeaningful = (s) => /[\p{L}\p{N}]/u.test(String(s || ''));
    let seenVisible = false;
    let blankFlashes = 0;
    for (const ev of box.shows) {
      const vis = hasMeaningful(ev.orig) || hasMeaningful(ev.tr);
      if (seenVisible && !vis && ev.partial) blankFlashes++;
      if (vis) seenVisible = true;
    }
    eq(blankFlashes, 0, `expected 0 blank-bar flashes, got ${blankFlashes}: ${JSON.stringify(box.shows)}`);
    await box.A.end();
  });
});

// ─── 2. PROD-R2-01: Incremental translation preserved & epoch-guarded ───────

describe('BEL-407 · PROD-R2-01: paid incremental translation is preserved across partial growth and guarded by epoch', () => {
  test('in-flight inc translation applies when partial extends orig and survives subsequent partials without wiping to empty', async () => {
    let resolveInc = null;
    let resolvePass = null;
    const box = bootListenModel({
      translate: () => new Promise((res) => { resolveInc = res; }),
      listenPass: () => new Promise((res) => { resolvePass = res; }),
    });
    await startSubtitleSession(box);

    // 1. First partial -> after 900ms debounce, inc translates "Alloys are"
    box.sb.__onEvent('partial', { locale: 'en-US', text: 'Alloys are', conf: -1 });
    await box.clk.runTo(950);
    eq(box.translateCalls.length, 1, 'inc should have dispatched 1 incremental translate');

    // 2. BEFORE inc resolves, ASR advances partial!
    box.sb.__onEvent('partial', { locale: 'en-US', text: 'Alloys are basically a mixture', conf: -1 });
    await box.clk.runTo(100);

    // 3. Now paid inc translation resolves -> MUST NOT be discarded!
    resolveInc('合金是');
    await box.clk.flush();

    eq(box.A._debug().partialTr, '合金是', 'paid incremental translation must apply to extended partial');
    const afterInc = box.shows[box.shows.length - 1];
    eq(afterInc.tr, '合金是', 'subtitleShow must display paid incremental translation');
    eq(afterInc.partial, true);

    // 4. Next volatile token arrives -> refreshPartial MUST preserve partialTr (NOT wipe to '')!
    box.sb.__onEvent('partial', { locale: 'en-US', text: 'Alloys are basically a mixture of two', conf: -1 });
    await box.clk.runTo(50);
    const afterNextPartial = box.shows[box.shows.length - 1];
    eq(afterNextPartial.tr, '合金是', `refreshPartial wiped partialTr to empty: ${JSON.stringify(afterNextPartial)}`);

    // 5. Non-terminal final enters cutter -> partialTr still preserved!
    box.sb.__onEvent('final', { locale: 'en-US', text: 'Alloys are basically a mixture of two', conf: 0.9, t0: 0, t1: 2000 });
    await box.clk.runTo(50);
    eq(box.shows[box.shows.length - 1].tr, '合金是', 'non-terminal final must preserve active partialTr');

    // 6. Terminal final commits -> keeps tempTr until passRow finishes (no tr-wiped flash)
    box.sb.__onEvent('final', { locale: 'en-US', text: 'or more metals.', conf: 0.94, t0: 2000, t1: 3200 });
    await box.clk.runTo(50);
    eq(box.shows[box.shows.length - 1].tr, '合金是', 'in-flight passRow bar preview must keep tempTr instead of flashing empty');

    resolvePass('T: Alloys are basically a mixture of two or more metals.\nX: 合金基本上是两种或更多金属的混合物。');
    await box.clk.runTo(50);
    eq(box.shows[box.shows.length - 1].partial, false);
    eq(box.shows[box.shows.length - 1].tr, '合金基本上是两种或更多金属的混合物。');
    await box.A.end();
  });

  test('negative control: stale inc translation from a committed utterance NEVER overwrites a new utterance', async () => {
    const incResolvers = [];
    const box = bootListenModel({
      translate: () => new Promise((res) => { incResolvers.push(res); }),
    });
    await startSubtitleSession(box);

    // Utterance 1 starts inc
    box.sb.__onEvent('partial', { locale: 'en-US', text: 'Hello world', conf: -1 });
    await box.clk.runTo(950);
    eq(incResolvers.length, 1);

    // Utterance 1 finalizes BEFORE inc resolves!
    box.sb.__onEvent('final', { locale: 'en-US', text: 'Hello world.', conf: 0.95, t0: 0, t1: 1200 });
    await box.clk.runTo(50);

    // Utterance 2 starts even with the SAME prefix!
    box.sb.__onEvent('partial', { locale: 'en-US', text: 'Hello world again', conf: -1 });
    await box.clk.runTo(50);

    // Stale Utterance 1 inc resolves late -> MUST be rejected by epoch guard!
    incResolvers[0]('旧句误覆盖译文');
    await box.clk.flush();

    eq(box.A._debug().partialTr, '', 'stale inc from prior utterance must NEVER overwrite new utterance');
    ok(!box.shows.some((s) => s.tr === '旧句误覆盖译文'), 'stale inc must never reach subtitleShow');
    await box.A.end();
  });

  test('negative control: unrelated partial replacement clears stale partialTr', async () => {
    let resolveInc = null;
    const box = bootListenModel({
      translate: () => new Promise((res) => { resolveInc = res; }),
    });
    await startSubtitleSession(box);

    box.sb.__onEvent('partial', { locale: 'en-US', text: 'Good morning', conf: -1 });
    await box.clk.runTo(950);
    resolveInc('早上好');
    await box.clk.flush();
    eq(box.A._debug().partialTr, '早上好');

    // Completely unrelated new partial replaces it without finalizing
    box.sb.__onEvent('partial', { locale: 'en-US', text: 'Thank you very much', conf: -1 });
    await box.clk.runTo(50);
    eq(box.A._debug().partialTr, '', 'unrelated partial replacement must clear old partialTr');
    await box.A.end();
  });
});

// ─── 3. PROD-R2-04: subFinal monotonic rid guard ────────────────────────────

describe('BEL-407 · PROD-R2-04: subFinal prevents out-of-order late translations from overwriting newer rows', () => {
  test('slow rid=1 resolving after rid=2 updates history but does NOT overwrite floating bar backwards', async () => {
    const pendingPass = [];
    const box = bootListenModel({
      listenPass: (prompt) => new Promise((res) => { pendingPass.push({ prompt, res }); }),
    });
    await startSubtitleSession(box);

    box.sb.__onEvent('final', { locale: 'en-US', text: 'First sentence.', conf: 0.95, t0: 0, t1: 1000 });
    await box.clk.runTo(50);
    box.sb.__onEvent('final', { locale: 'en-US', text: 'Second sentence.', conf: 0.95, t0: 1200, t1: 2200 });
    await box.clk.runTo(50);
    eq(pendingPass.length, 2);

    // Resolve rid=2 FIRST
    pendingPass[1].res('T: Second sentence.\nX: 第二句。');
    await box.clk.runTo(20);
    const finalsAfter2 = box.shows.filter((s) => !s.partial && s.tr);
    eq(finalsAfter2.length, 1);
    eq(finalsAfter2[0].tr, '第二句。');

    // Resolve rid=1 LATE
    pendingPass[0].res('T: First sentence.\nX: 第一句。');
    await box.clk.runTo(20);

    // Both rows exist in session history with full translations
    const rows = box.A._debug().rows;
    eq(rows.length, 2);
    eq(rows[0].tr, '第一句。');
    eq(rows[1].tr, '第二句。');

    // Floating bar MUST NOT regress backwards to rid=1
    const finalsAfter1 = box.shows.filter((s) => !s.partial && s.tr);
    eq(finalsAfter1.length, 1, `out-of-order rid=1 overwrote rid=2 on bar: ${JSON.stringify(finalsAfter1)}`);
    eq(finalsAfter1[finalsAfter1.length - 1].tr, '第二句。');
    await box.A.end();
  });

  test('retrying latest row (rid === subLastFinalRid) still updates bar, and new session resets guard', async () => {
    let callN = 0;
    const box = bootListenModel({
      listenPass: async () => {
        callN++;
        if (callN === 1) throw new Error('net');
        return 'T: Hello world.\nX: 你好世界。';
      },
    });
    await startSubtitleSession(box);

    box.sb.__onEvent('final', { locale: 'en-US', text: 'Hello world.', conf: 0.95, t0: 0, t1: 1000 });
    await box.clk.runTo(50);
    const row1 = box.A._debug().rows[0];
    eq(row1.trErr, true);

    // Retry the latest row (rid=1 === subLastFinalRid=1) -> must update floating bar!
    await box.A.retranslate(row1, true);
    await box.clk.runTo(50);
    const lastFinal = box.shows.filter((s) => !s.partial).pop();
    eq(lastFinal.tr, '你好世界。', 'retry of latest row must update bar');

    // End + start a brand new session -> rid=1 in session 2 must NOT be blocked by session 1!
    await box.A.end();
    await box.clk.runTo(50);
    await box.A.start();
    await box.clk.runTo(50);
    if (box.sb.__mic && box.sb.__mic.onState) box.sb.__mic.onState('granted', '', 'system');
    if (box.sb.__onEvent) box.sb.__onEvent('ready', {});
    await box.clk.runTo(20);
    const countBefore = box.shows.filter((s) => !s.partial && s.tr === '你好世界。').length;
    box.sb.__onEvent('final', { locale: 'en-US', text: 'Hello world.', conf: 0.95, t0: 0, t1: 1000 });
    await box.clk.runTo(50);
    const countAfter = box.shows.filter((s) => !s.partial && s.tr === '你好世界。').length;
    eq(countAfter, countBefore + 1, 'new session must reset subLastFinalRid');
    await box.A.end();
  });
});

// ─── 4. PROD-R2-05: subtitleLabels() downloading copy language ──────────────

describe('BEL-407 · PROD-R2-05: subtitleLabels() uses video ASR language (cfg.myLang), not target language', () => {
  test('EN -> ZH subtitle session shows English in downloading label, not 中文', async () => {
    const box = bootListenModel({
      stored: { subtitleVideoLang: 'en', subtitleVideoLangPicked: true, listenMyLang: 'zh' },
    });
    await startSubtitleSession(box);
    const dl = box.configs[0] && box.configs[0].labels && box.configs[0].labels.state && box.configs[0].labels.state.downloading;
    ok(dl && dl.includes('English'), `expected English in downloading label, got ${JSON.stringify(dl)}`);
    ok(!dl.includes('中文'), `downloading label must not show target language 中文: ${JSON.stringify(dl)}`);
    await box.A.end();
  });

  test('JA -> ZH subtitle session shows 日本語 in downloading label, not 中文', async () => {
    const box = bootListenModel({
      stored: { subtitleVideoLang: 'ja', subtitleVideoLangPicked: true, listenMyLang: 'zh' },
    });
    await startSubtitleSession(box);
    const dl = box.configs[0] && box.configs[0].labels && box.configs[0].labels.state && box.configs[0].labels.state.downloading;
    ok(dl && dl.includes('日本語'), `expected 日本語 in downloading label, got ${JSON.stringify(dl)}`);
    ok(!dl.includes('中文'), `downloading label must not show target language 中文: ${JSON.stringify(dl)}`);
    await box.A.end();
  });

  test('auto -> ZH subtitle session does not render raw "auto" in downloading label', async () => {
    const box = bootListenModel({
      stored: { subtitleVideoLang: 'auto', subtitleVideoLangPicked: true, listenMyLang: 'zh' },
    });
    await startSubtitleSession(box);
    const dl = box.configs[0] && box.configs[0].labels && box.configs[0].labels.state && box.configs[0].labels.state.downloading;
    ok(dl && !/\bauto\b/i.test(dl), `downloading label must not contain raw "auto": ${JSON.stringify(dl)}`);
    ok(dl.includes('English'), `auto mode default candidate should resolve to English, got ${JSON.stringify(dl)}`);
    await box.A.end();
  });
});

// ─── 5. PROD-R2-06: makeStreamCutter SEG_ABBR handling ──────────────────────

describe('BEL-407 · PROD-R2-06: makeStreamCutter honors SEG_ABBR without breaking normal sentence ends', () => {
  test('abbreviations (Dr., Mr., Mrs., Ms., Prof., U.S., e.g., i.e., vs., etc., a.m., p.m.) do not split mid-sentence', () => {
    const clk = fakeClock();
    const C = loadCore(clk);
    const runCut = (text) => {
      const out = [];
      const sc = C.makeStreamCutter((l, s) => out.push(s), {
        now: () => clk.now(),
        setTimeout: (fn, ms) => clk.setT(fn, ms),
        clearTimeout: (id) => clk.clearT(id),
        flushMs: 1200,
        maxAgeMs: 4000,
      });
      sc.add('en-US', text);
      return { out, pending: sc.pending('en-US'), sc };
    };

    const s1 = 'Mr. Smith arrived at 5 p.m. yesterday.';
    deepEq(runCut(s1).out, [s1]);

    const s2 = 'Dr. Jones, Mrs. Lee, Ms. Wu, and Prof. Kim met in the U.S. at 9 a.m. to discuss e.g. AI vs. ML, i.e. LLMs, etc. today.';
    deepEq(runCut(s2).out, [s2]);

    // Abbreviation at the very end of stream flushes cleanly after flushMs
    const r3 = runCut('He arrived at 5 p.m.');
    deepEq(r3.out, []);
    eq(r3.pending, 'He arrived at 5 p.m.');
    r3.sc.flushAll();
    deepEq(r3.out, ['He arrived at 5 p.m.']);
  });

  test('negative controls: ordinary words ending in st/no/co/1st and numeric No. 5 split properly', () => {
    const clk = fakeClock();
    const C = loadCore(clk);
    const cut = (text) => {
      const out = [];
      const sc = C.makeStreamCutter((l, s) => out.push(s), {
        now: () => clk.now(),
        setTimeout: (fn, ms) => clk.setT(fn, ms),
        clearTimeout: (id) => clk.clearT(id),
        flushMs: 1200,
        maxAgeMs: 4000,
      });
      sc.add('en-US', text);
      sc.flushAll();
      return out;
    };
    deepEq(cut('This is the best. Next sentence.'), ['This is the best.', 'Next sentence.']);
    deepEq(cut('I said no. Let us go.'), ['I said no.', 'Let us go.']);
    deepEq(cut('I finished 1st. You finished 2nd.'), ['I finished 1st.', 'You finished 2nd.']);
    deepEq(cut('Room No. 5 is ready. Come in.'), ['Room No. 5 is ready.', 'Come in.']);
    deepEq(cut('It costs 3.5 yuan. Done.'), ['It costs 3.5 yuan.', 'Done.']);
  });
});

// ─── 6. PROD-LISTEN-02: Timer leaks in end() and speakPump() ────────────────

describe('BEL-407 · PROD-LISTEN-02: clockTimer cleared in end() and speakPump 30s timeout cleared on settle', () => {
  test('end() clears clockTimer immediately and speakPump clears 30s timeout when speakOut resolves', async () => {
    const box = bootListenModel({ autoSpeak: true });
    box.A.open('conv');
    await box.clk.runTo(50);
    await box.A.start();
    await box.clk.runTo(50);
    if (box.sb.__mic && box.sb.__mic.onState) box.sb.__mic.onState('granted', '');
    if (box.sb.__onEvent) box.sb.__onEvent('ready', {});
    if (box.sb.__onLid) box.sb.__onLid({ lang: 'en', engine: 'ecapa' });
    await box.clk.runTo(50);

    // Emit 2 distinct auto-spoken turns (spaced past 3s echo tail so both speak cleanly)
    box.sb.__onEvent('final', { locale: 'en-US', text: 'The train departs at nine.', conf: 0.95, t0: 0, t1: 1200 });
    await box.clk.runTo(5000);
    box.sb.__onEvent('final', { locale: 'en-US', text: 'Please reserve a window seat.', conf: 0.95, t0: 6000, t1: 7200 });
    await box.clk.runTo(5000);
    ok(box.spoken.length >= 2, `expected >=2 spoken turns, got ${box.spoken.length}`);

    // End session WITHOUT calling leave()
    await box.A.end();
    await box.clk.runTo(100);

    // Zero active intervals AND zero dangling 30s speakPump timeouts right after end()!
    eq(box.clk.activeIntervals(), 0, 'clockTimer interval must be cleared on end()');
    eq(box.clk.activeTimeouts(), 0, 'speakPump 30s timeouts must be cleared immediately when speakOut resolves');

    box.clk.resetIntervalTicks();
    await box.clk.runTo(5000);
    eq(box.clk.intervalTicks(), 0, 'paintClock must not tick on ended summary screen');
  });

  test('speakPump clears 30s timeout when speakOut rejects and still times out at 30s when speakOut hangs', async () => {
    // Rejection path
    const boxReject = bootListenModel({
      autoSpeak: true,
      tts: {
        engine: () => ({ id: 'reject_tts' }),
        configure: () => {},
        speak: () => Promise.reject(new Error('synth_err')),
        stop: () => {},
      },
    });
    boxReject.A.open('conv');
    await boxReject.clk.runTo(50);
    await boxReject.A.start();
    await boxReject.clk.runTo(50);
    if (boxReject.sb.__mic && boxReject.sb.__mic.onState) boxReject.sb.__mic.onState('granted', '');
    if (boxReject.sb.__onEvent) boxReject.sb.__onEvent('ready', {});
    if (boxReject.sb.__onLid) boxReject.sb.__onLid({ lang: 'en', engine: 'ecapa' });
    await boxReject.clk.runTo(50);
    boxReject.sb.__onEvent('final', { locale: 'en-US', text: 'Please check the arrival schedule.', conf: 0.95, t0: 0, t1: 1000 });
    await boxReject.clk.runTo(3000);
    await boxReject.A.end();
    await boxReject.clk.runTo(100);
    eq(boxReject.clk.activeCount(), 0, 'rejected speakOut must not leak 30s timer');

    // Genuine hang path: 30s timeout MUST still fire and unblock queue
    let hangCalls = 0;
    const boxHang = bootListenModel({
      autoSpeak: true,
      tts: {
        engine: () => ({ id: 'hang_tts' }),
        configure: () => {},
        speak: () => { hangCalls++; return new Promise(() => {}); },
        stop: () => {},
      },
    });
    boxHang.A.open('conv');
    await boxHang.clk.runTo(50);
    await boxHang.A.start();
    await boxHang.clk.runTo(50);
    if (boxHang.sb.__mic && boxHang.sb.__mic.onState) boxHang.sb.__mic.onState('granted', '');
    if (boxHang.sb.__onEvent) boxHang.sb.__onEvent('ready', {});
    if (boxHang.sb.__onLid) boxHang.sb.__onLid({ lang: 'en', engine: 'ecapa' });
    await boxHang.clk.runTo(50);
    boxHang.sb.__onEvent('final', { locale: 'en-US', text: 'Please confirm the departure gate.', conf: 0.95, t0: 0, t1: 1000 });
    await boxHang.clk.runTo(3000);
    eq(hangCalls, 1);
    await boxHang.clk.runTo(31000);
    // After 30s timeout fires, autoSpeakOff trips cleanly and pump exits
    await boxHang.A.end();
    await boxHang.clk.runTo(100);
    eq(boxHang.clk.activeCount(), 0, 'hung speakOut must clean up after 30s timeout and end()');
  });
});

// ─── 7. BEL-409 (PROD-LISTEN-01 / BEL-366): Thai space-less overlap ─────────

describe('BEL-409 · PROD-LISTEN-01 / BEL-366: space-less Thai/Lao/CJK overlap peel & combining-mark safety', () => {
  test('peels both real BEL-20/350 round-4 Thai overlaps cleanly (2/2) directly and via makeSegmentRouter', async () => {
    const clk = fakeClock();
    const C = loadCore(clk);

    // Direct peelCommittedPrefix checks
    eq(C.peelCommittedPrefix('เดี๋ยวเราเจอกันตอนบ่าย', 'ตอนบ่ายสามโมงนะครับ'), 'สามโมงนะครับ');
    eq(C.peelCommittedPrefix('ประชุมกันตอนบ่าย', 'บ่าย 3 โมงที่ห้องประชุม'), '3 โมงที่ห้องประชุม');

    // Router replay matching R1 BEL-366 diagnostic
    const cases = [
      { prev: 'เดี๋ยวเราเจอกันตอนบ่าย', next: 'ตอนบ่ายสามโมงนะครับ', want: 'สามโมงนะครับ' },
      { prev: 'ประชุมกันตอนบ่าย', next: 'บ่าย 3 โมงที่ห้องประชุม', want: '3 โมงที่ห้องประชุม' },
    ];
    for (const tc of cases) {
      const emitted = [];
      const diags = [];
      const r = C.makeSegmentRouter({
        now: () => clk.now(),
        setTimeout: (fn, ms) => clk.setT(fn, ms),
        clearTimeout: (id) => clk.clearT(id),
        call: async (prompt) => {
          const m = String(prompt.user || '').match(/(?:待处理文本：|Text to process:)\n([\s\S]*?)\n\n/);
          const buf = (m ? m[1] : '').trim();
          return JSON.stringify({ segments: [{ source: buf, translation: 'TR:' + buf }], remainder: '' });
        },
        emit: (list) => { for (const x of list) emitted.push(x.source); },
        fallback: (t) => emitted.push(t),
        onDiag: (kind, extra) => diags.push({ kind, extra }),
      });
      r.feed('th-TH', tc.prev, { t0: 0, t1: 2000, force: true });
      await clk.runTo(500);
      r.feed('th-TH', tc.next, { t0: 2000, t1: 4000, force: true });
      await clk.runTo(500);
      await r.settle('end');
      r.dispose();
      ok(diags.some((d) => d.kind === 'feed:trim-committed'), `expected feed:trim-committed for ${tc.prev} -> ${tc.next}`);
      eq(emitted[1], tc.want);
    }
  });

  test('preserves Thai combining vowel/tone marks (\\p{M}) in normDupText and alignWords without mid-cluster slicing', () => {
    const clk = fakeClock();
    const C = loadCore(clk);

    ok(C.normDupText('เดี๋ยวเราเจอกันตอนบ่าย').includes('่'), 'normDupText must preserve Thai tone mark ่');
    ok(C.normDupText('เดี๋ยวเราเจอกันตอนบ่าย').includes('ี'), 'normDupText must preserve Thai combining vowel ี');
    ok(C.normDupText('ข้าว') !== C.normDupText('ข่าว'), 'rice (ข้าว) and news (ข่าว) must never conflate');
    deepEq(C.alignWords('ตอนบ่าย'), ['ต', 'อ', 'น', 'บ่', 'า', 'ย']);
    deepEq(C.alignWords('ที่'), ['ที่']);
    // Must not peel across tone contrast or slice before combining mark
    eq(C.peelCommittedPrefix('ฉันอยากกินข้าว', 'ข่าววันนี้สำคัญมาก'), 'ข่าววันนี้สำคัญมาก');
    eq(C.peelCommittedPrefix('การทดสอบก', 'กัปตันมาแล้ว'), 'กัปตันมาแล้ว');
  });

  test('negative Thai non-overlap controls have 0 false cuts', () => {
    const clk = fakeClock();
    const C = loadCore(clk);

    const negatives = [
      ['วันนี้อากาศดีมาก', 'พรุ่งนี้เราจะไปเที่ยวทะเล'],
      ['นี่คือสถานที่', 'ที่ผมทำงานอยู่'],           // 1 base char / 3 code points ('ที่')
      ['เราไปด้วยกัน', 'กันแดดอยู่บนโต๊ะ'],            // 2 base chars / 3 code points ('กัน')
      ['ทำไม่ได้', 'ได้ยินไหมครับ'],                  // 2 base chars / 3 code points ('ได้')
      ['สวัสดีค่ะ', 'ค่ะเดี๋ยวผมไป'],                 // 2 base chars / 3 code points ('ค่ะ')
      ['ผมจะไปทำงาน', 'งานวันนี้เยอะมาก'],             // 3 base chars embedded ('งาน')
      ['ขอบคุณมากครับ', 'ครับเดี๋ยวผมส่งให้'],         // 3 base chars embedded ('ครับ')
      ['สวัสดีตอนเช้า', 'เช้านี้ฝนตกหนัก'],            // 3 base chars embedded ('เช้า')
      ['ขอบคุณมากครับ', 'ขอบคุณมากครับ'],              // exact full repeat preserved
    ];
    for (const [prev, next] of negatives) {
      eq(C.peelCommittedPrefix(prev, next), next, `false cut on Thai negative control: "${prev}" -> "${next}"`);
    }
  });

  test('EN / ZH / JA / KO / Lao regression cases hold cleanly', () => {
    const clk = fakeClock();
    const C = loadCore(clk);

    // EN positive & negative
    eq(C.peelCommittedPrefix('Mr. Smith arrived at 5 p.m.', 'at 5 p.m. with the contract.'), 'with the contract.');
    eq(C.committedPrefixNormLen('We finished yesterday.', 'daylight savings start tomorrow morning.'), 0);
    eq(C.committedPrefixNormLen('Yes, please.', 'please.'), 0);
    eq(C.committedPrefixNormLen('Please make 3 copies.', 'Please make 3 copies.'), 0);

    // ZH positive (>=4 chars) & negative (2-char noun / 3-char embedded)
    eq(C.peelCommittedPrefix('我们明天下午三点见面', '下午三点见面不要迟到'), '不要迟到');
    eq(C.peelCommittedPrefix('我昨天去了北京', '北京天气很好'), '北京天气很好');
    eq(C.peelCommittedPrefix('我们去图书馆', '图书馆今天关门'), '图书馆今天关门');

    // JA positive
    eq(C.peelCommittedPrefix('明日の午後三時に出発します', '午後三時に出発しますね'), 'ね');

    // KO positive (space-bounded) & negative (mid-word)
    eq(C.peelCommittedPrefix('내일 오후에 만나요', '오후에 만나요 감사합니다'), '감사합니다');
    eq(C.peelCommittedPrefix('안녕하세요', '세요 반갑습니다'), '세요 반갑습니다');

    // Lao space-less positive
    eq(C.peelCommittedPrefix('ພວກເຮົາຈະພົບກັນຕອນບ່າຍ', 'ຕອນບ່າຍສາມໂມງ'), 'ສາມໂມງ');
  });
});

if (require.main === module) {
  run().then((pass) => process.exit(pass ? 0 : 1));
}
