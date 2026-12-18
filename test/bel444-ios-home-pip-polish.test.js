// test/bel444-ios-home-pip-polish.test.js — BEL-444 regression guards (red-first TDD):
//   1. Cold-launch Home Hero cards (#app-listen-entry / #app-subs-entry) hydrated via AppListen.readyEntry()
//      BEFORE #signed-in reveal (zero 0.3-0.5s async insertion jump, zero duplicate probe/telemetry)
//   2. Background PiP short-word partial (e.g. U6 "Sure." -> "当然。") committed in chronological rid order
//      on ECAPA LID language switch ONLY when stale-stable (>= 1800ms), while strictly rejecting fresh
//      wrong-language hallucinations ("eating...", "Jug bali"), 3rd-language LID noise, and duplicates
//   3. Conversation empty-state idle card uses dedicated listen_idle_tap across all 13 locales
//      (no false "下好了，点下面的键开始" when packs were already installed)
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { describe, test, ok, eq, run, loadSrc } = require('./harness');

const ROOT = path.join(__dirname, '..');
const LOCALES = ['ar', 'de', 'en', 'es', 'fr', 'hi', 'ja', 'ko', 'pt_BR', 'ru', 'th', 'zh_CN', 'zh_TW'];
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

function fakeClock(start = 100000) {
  let t = start;
  let seq = 1;
  const timers = new Map();
  const intervals = new Map();
  const api = {
    now: () => t,
    setT(fn, ms) {
      const id = seq++;
      timers.set(id, { at: t + Math.max(0, Number(ms) || 0), fn });
      return id;
    },
    clearT(id) { timers.delete(id); },
    setI(fn, ms) {
      const id = seq++;
      intervals.set(id, { every: Math.max(1, Number(ms) || 1), next: t + Math.max(1, Number(ms) || 1), fn });
      return id;
    },
    clearI(id) { intervals.delete(id); },
    async flush() {
      for (let i = 0; i < 16; i++) await Promise.resolve();
    },
    async runTo(dt) {
      const end = t + dt;
      while (true) {
        await api.flush();
        let best = null;
        for (const [id, x] of timers) {
          if (x.at <= end && (!best || x.at < best.at)) best = { kind: 't', id, at: x.at, fn: x.fn };
        }
        for (const [id, x] of intervals) {
          if (x.next <= end && (!best || x.next < best.at)) best = { kind: 'i', id, at: x.next, fn: x.fn, x };
        }
        if (!best) break;
        t = best.at;
        if (best.kind === 't') timers.delete(best.id);
        else best.x.next = t + best.x.every;
        try { best.fn(); } catch (e) { throw e; }
      }
      t = end;
      await api.flush();
    },
  };
  return api;
}

function loadCore(clk) {
  const sb = {
    module: { exports: {} },
    exports: {},
    Date: { now: () => clk.now() },
    setTimeout: (fn, ms) => clk.setT(fn, ms),
    clearTimeout: (id) => clk.clearT(id),
    console,
  };
  vm.runInNewContext(read('app/listen-core.js'), sb, { filename: 'app/listen-core.js' });
  return sb.module.exports;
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
  const zhMsgs = JSON.parse(read('extension/_locales/zh_CN/messages.json'));
  const shows = [];
  const states = [];
  const passCalls = [];
  const translateCalls = [];
  let probeCalls = 0;
  let capsCalls = 0;
  const els = {};
  const getEl = (id) => { if (!els[id]) els[id] = mkEl(); return els[id]; };
  getEl('signed-in').hidden = false;
  getEl('signed-out').hidden = true;

  const stored = Object.assign({
    listenMyLang: 'zh',
    listenOtherLang: 'en',
    subtitleVideoLang: 'auto',
    subtitleVideoLangPicked: true,
    listenAutoSpeak: false,
    listenCapture: false,
    subtitleCapture: false,
    provider: 'custom_chat',
    apiKey: 'test-key',
    apiKeyOwner: 'custom_chat',
    apiBaseUrl: 'https://api.example.test/v1/chat/completions',
    apiModel: 'm',
  }, opts.stored || {});

  const audioCapsObj = opts.audioCaps || { system: 'unsupported' };
  const sb = {
    window: {
      addEventListener() {}, removeEventListener() {},
      AudioContext: function () {}, webkitAudioContext: function () {},
      MT_FLAVOR: 'global',
      MT_I18N_MESSAGES: {
        zh_CN: Object.fromEntries(Object.entries(zhMsgs).map(([k, v]) => [k, v.message])),
      },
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
      platform: 'iPhone', maxTouchPoints: 5, language: 'zh-CN', userAgent: 'Mozilla/5.0 (iPhone)',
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
      audioCaps: () => audioCapsObj,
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
      subtitleConfig: () => {},
      subtitleHide: () => {},
      subtitleFloat: () => {},
      capsProbe: async () => {
        capsCalls++;
        if (opts.capsProbe) return opts.capsProbe(capsCalls);
        return audioCapsObj;
      },
    },
    NativeSpeech: {
      available: () => true,
      probeResult: () => ({ ok: true, reason: '', assets: 'installed', locales: ['en-US', 'zh-CN'] }),
      probe: async (locs) => {
        probeCalls++;
        if (opts.probe) return opts.probe(locs, probeCalls);
        return { ok: true, reason: '', assets: 'installed', locales: locs || ['en-US', 'zh-CN'] };
      },
      ensureAssets: async () => ({ ok: true }),
      ensureLid: async () => ({ ok: true }),
      ensureVad: async () => ({ ok: true }),
      lidResult: () => ({ ok: true }),
      vadResult: () => ({ ok: true }),
      lidProbe: async () => ({ ok: true }),
      vadProbe: async () => ({ ok: true }),
      supportedLocales: () => ['en', 'zh', 'ja', 'th'],
      lidPause: () => {},
      diagAudio: () => {},
      onLid: (fn) => { sb.__onLid = fn; return () => {}; },
      sttOpen: (x) => { sb.__onEvent = x.onEvent; return { sendPcm: () => true, close() {}, cut() {} }; },
    },
    LearnTTS: { engine: () => null, configure: () => {}, speak: async () => ({ ok: false }), stop: () => {} },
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
        const user = String((prompt && prompt.user) || '');
        const m = user.split('Transcript sentence:\n');
        const sent = (m[1] || user).trim();
        if (/^Sure\.?$/i.test(sent)) return 'T: Sure.\nX: 当然。';
        return 'T: ' + sent + '\nX: 译：' + sent;
      },
      translate: async (text, toLang) => {
        translateCalls.push({ text, toLang, at: clk.now() });
        if (opts.translate) return opts.translate(text, toLang, translateCalls.length, clk);
        if (/^Sure\.?$/i.test(String(text || '').trim())) return '当然。';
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
  return {
    A, C, sb, clk, shows, states, passCalls, translateCalls, stored,
    get probeCalls() { return probeCalls; },
    get capsCalls() { return capsCalls; },
  };
}

async function startAutoSubtitleSession(box) {
  box.A.open('subtitle');
  await box.clk.runTo(50);
  await box.A.start();
  await box.clk.runTo(50);
  if (box.sb.__mic && box.sb.__mic.onState) box.sb.__mic.onState('granted', '', 'mic');
  if (box.sb.__onEvent) box.sb.__onEvent('ready', {});
  await box.clk.runTo(20);
}

// ─── Item 1: Cold-launch Home Hero cards pre-reveal hydration ────────────────

describe('BEL-444 · Item 1: cold-launch Home Hero cards hydrate before #signed-in reveal', () => {
  test('AppListen.readyEntry() awaits the in-flight boot refreshEntry without duplicating probes', async () => {
    let resolveProbe = null;
    let resolveCaps = null;
    const box = bootListenModel({
      probe: () => new Promise((res) => { resolveProbe = res; }),
      capsProbe: () => new Promise((res) => { resolveCaps = res; }),
    });
    await box.clk.flush();
    eq(typeof box.A.readyEntry, 'function', 'AppListen must export readyEntry(timeoutMs)');
    eq(box.probeCalls, 1, 'wire() must trigger exactly one initial probe');
    eq(box.A.entryView('').listen, null, 'entryView.listen is null while probe is still pending');

    let settled = false;
    const waitP = box.A.readyEntry(1200).then(() => { settled = true; });
    await box.clk.runTo(100);
    eq(settled, false, 'readyEntry must stay pending until boot refreshEntry completes');
    eq(box.probeCalls, 1, 'readyEntry must reuse in-flight firstEntryP (zero duplicate probe)');

    resolveProbe({ ok: true, reason: '', assets: 'installed', locales: ['en-US', 'zh-CN'] });
    await box.clk.flush();
    eq(settled, false, 'readyEntry must also wait for refreshSubtitleEntry capsProbe');

    resolveCaps({ system: 'unsupported' });
    await waitP;
    eq(settled, true, 'readyEntry resolves once both listen and subs entry states are populated');
    eq(box.A.entryView('').listen.hidden, false, '#app-listen-entry must be ready before #signed-in reveal');
    eq(box.A.entryView('').subs.hidden, false, '#app-subs-entry must be ready before #signed-in reveal');
    eq(box.probeCalls, 1, 'still only 1 probe total after readyEntry');

    // Subsequent call after hydration resolves immediately with zero extra probe
    await box.A.readyEntry(1200);
    eq(box.probeCalls, 1, 'second readyEntry must be a 0ms no-op');
  });

  test('AppListen.readyEntry(timeoutMs) bounds wait so a stalled native probe never blocks cold launch', async () => {
    const box = bootListenModel({
      probe: () => new Promise(() => {}), // hangs forever
    });
    await box.clk.flush();
    let settled = false;
    const waitP = box.A.readyEntry(400).then(() => { settled = true; });
    await box.clk.runTo(350);
    eq(settled, false, 'readyEntry should not time out early');
    await box.clk.runTo(100);
    await waitP;
    eq(settled, true, 'readyEntry must resolve after timeoutMs even if native probe hangs');
  });

  test('hydrateSignedInHome awaits AppListen.readyEntry before showOnlySection(signed-in)', () => {
    const shell = read('src/app/shell-model.js');
    const hydStart = shell.indexOf('async function hydrateSignedInHome(session)');
    ok(hydStart > 0, 'hydrateSignedInHome missing');
    const hydEnd = shell.indexOf('async function show(session)', hydStart);
    const hydBody = shell.slice(hydStart, hydEnd);
    ok(/AppListen\.readyEntry/.test(hydBody),
      'hydrateSignedInHome must await AppListen.readyEntry(...) in Promise.all before #signed-in reveals');
  });
});

// ─── Item 2: Background PiP short-word partial commit on LID switch ──────────

describe('BEL-444 · Item 2: PiP commits stale-stable short partial on LID switch without hallucination leaks', () => {
  test('makeStreamCutter exposes flush(locale) to flush only the outgoing language buffer', () => {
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
    eq(typeof sc.flush, 'function', 'makeStreamCutter must expose flush(locale)');
    sc.add('en-US', 'Sure');
    sc.add('zh-CN', '明天上午');
    sc.flush('en-US');
    eq(out.length, 1, 'flush(en-US) should emit only en-US');
    eq(out[0].s, 'Sure');
    eq(sc.pending('en-US'), '');
    eq(sc.pending('zh-CN'), '明天上午', 'flush(en-US) must not disturb zh-CN buffer');
  });

  test('U6 "Sure." sitting stable >= 1800ms commits with rid before U7 zh when ECAPA switches en -> zh', async () => {
    let resolvePass = null;
    const box = bootListenModel({
      stored: { listenMyLang: 'zh', listenOtherLang: 'zh', subtitleVideoLang: 'auto' },
      listenPass: () => new Promise((res) => { resolvePass = res; }),
    });
    await startAutoSubtitleSession(box);

    // ECAPA locks on English for U6
    box.sb.__onLid({ lang: 'en', engine: 'ecapa' });
    await box.clk.runTo(20);

    // en-US emits partial "Sure." (never receives stt-final)
    box.sb.__onEvent('partial', { locale: 'en-US', text: 'Sure.', conf: -1 });
    await box.clk.runTo(950); // incremental translation produces "当然。"
    eq(box.A._debug().partial, 'Sure.');
    eq(box.A._debug().partialTr, '当然。');

    // Even if SpeechTranscriber re-emits the exact same text "Sure." unchanged at +1200ms,
    // changedAt must stay anchored at the original text-change timestamp!
    await box.clk.runTo(550);
    box.sb.__onEvent('partial', { locale: 'en-US', text: 'Sure.', conf: -1 });
    await box.clk.runTo(1000); // total stable time = 2500ms >= 1800ms

    // ECAPA switches en -> zh as U7 Chinese plays
    box.sb.__onLid({ lang: 'zh', engine: 'ecapa' });
    await box.clk.runTo(50);

    // U6 must already be committed as row 1 (rid = 1) with passRow in-flight!
    const rowsAfterFlip = box.A._debug().rows;
    eq(rowsAfterFlip.length, 1, 'stale-stable U6 "Sure." must commit on en -> zh LID switch');
    eq(rowsAfterFlip[0].text, 'Sure.');
    const u6Rid = rowsAfterFlip[0].rid;
    ok(u6Rid > 0, 'U6 must have a valid rid');

    // U7 zh arrives and commits immediately as sameLang row (rid = 2) BEFORE U6 passRow resolves!
    box.sb.__onEvent('final', { locale: 'zh-CN', text: '明天上午十点在三号会议室见。', conf: 0.95, t0: 5000, t1: 8000 });
    await box.clk.runTo(50);

    // Now U6 formal passRow resolves
    resolvePass('T: Sure.\nX: 当然。');
    await box.clk.runTo(50);

    const finals = box.shows.filter((s) => s.partial === false && s.rid > 0);
    const u6Show = finals.find((s) => s.rid === u6Rid);
    const u7Show = finals.find((s) => /三号会议室/.test(s.orig));
    ok(u6Show, `U6 final missing from subtitleShow: ${JSON.stringify(finals)}`);
    eq(u6Show.orig, 'Sure.');
    eq(u6Show.tr, '当然。');
    ok(u7Show, `U7 final missing from subtitleShow: ${JSON.stringify(finals)}`);
    ok(u6Show.rid < u7Show.rid, `U6 rid (${u6Show.rid}) must precede U7 rid (${u7Show.rid}) for chronological PiP order`);

    await box.A.end();
  });

  test('fresh wrong-language hallucinations (< 1800ms) and ellipsis tails are NEVER committed on LID switch', async () => {
    const box = bootListenModel({
      stored: { listenMyLang: 'zh', listenOtherLang: 'zh', subtitleVideoLang: 'auto' },
    });
    await startAutoSubtitleSession(box);

    box.sb.__onLid({ lang: 'en', engine: 'ecapa' });
    await box.clk.runTo(50);

    // Case A: fresh cross-language hallucination "Jug bali" generated during new zh speaker's 2s LID window
    box.sb.__onEvent('partial', { locale: 'en-US', text: 'Jug bali', conf: -1 });
    await box.clk.runTo(1200); // < 1800ms
    box.sb.__onLid({ lang: 'zh', engine: 'ecapa' });
    await box.clk.runTo(50);
    eq(box.A._debug().rows.length, 0, 'fresh wrong-language hallucination (< 1800ms) must NOT be committed');

    // Switch back to en for Case B: ellipsis-tail volatile collapse "eating..." even if >= 1800ms
    box.sb.__onLid({ lang: 'en', engine: 'ecapa' });
    await box.clk.runTo(50);
    box.sb.__onEvent('partial', { locale: 'en-US', text: 'eating...', conf: -1 });
    await box.clk.runTo(2500);
    box.sb.__onLid({ lang: 'zh', engine: 'ecapa' });
    await box.clk.runTo(50);
    eq(box.A._debug().rows.length, 0, 'ellipsis-tail volatile hallucination ("eating...") must NOT be committed');

    // Case C: unrelated 3rd-language LID noise must NOT flush active partial
    box.sb.__onLid({ lang: 'en', engine: 'ecapa' });
    await box.clk.runTo(50);
    box.sb.__onEvent('partial', { locale: 'en-US', text: 'Sure.', conf: -1 });
    await box.clk.runTo(2500);
    box.sb.__onLid({ lang: 'ms', engine: 'whisper' });
    await box.clk.runTo(50);
    eq(box.A._debug().rows.length, 0, '3rd-language LID noise must NOT prematurely commit en partial');

    await box.A.end();
  });

  test('duplicate of already-committed last row is NOT re-committed on LID switch', async () => {
    const box = bootListenModel({
      stored: { listenMyLang: 'zh', listenOtherLang: 'zh', subtitleVideoLang: 'auto' },
    });
    await startAutoSubtitleSession(box);

    box.sb.__onLid({ lang: 'en', engine: 'ecapa' });
    await box.clk.runTo(50);
    box.sb.__onEvent('final', { locale: 'en-US', text: 'Sure.', conf: 0.96, t0: 100, t1: 600 });
    await box.clk.runTo(100);
    eq(box.A._debug().rows.length, 1);

    // Stale duplicate partial sits >= 1800ms before LID switch
    box.sb.__onEvent('partial', { locale: 'en-US', text: 'Sure.', conf: -1 });
    await box.clk.runTo(2500);
    box.sb.__onLid({ lang: 'zh', engine: 'ecapa' });
    await box.clk.runTo(50);
    eq(box.A._debug().rows.length, 1, 'duplicate of last committed row must NOT be re-committed');

    await box.A.end();
  });
});

// ─── Item 3: Conversation empty-state idle card copy (no false "下好了") ─────

describe('BEL-444 · Item 3: Conversation idle card omits false download-finished copy when packs pre-installed', () => {
  test('opening Conversation with pre-installed packs renders listen_idle_tap (not "下好了，点下面的键开始")', async () => {
    const box = bootListenModel();
    await box.clk.runTo(100);
    box.A.open();
    await box.clk.runTo(100);

    const label = box.A.nowLabel();
    eq(label, '点下面的键开始', `idle Conversation card must not show false download-finished wording; got "${label}"`);
    ok(!label.includes('下好了'), 'idle Conversation card must never claim "下好了" when no download occurred');
    eq(box.A.nowView().readySub, '', 'readySub is reserved for genuine post-download ready-tap window');
    eq(box.A.pillView(), null, 'pre-installed packs must not flash post-download ✓ 已就绪 pill');
  });

  test('all 13 locales define listen_idle_tap without false download-completion prefixes, keeping listen_ready_tap intact', () => {
    const FORBIDDEN_DL = ['下好了', 'ダウンロード完了', '받았습니다', 'Загружено', 'โหลดแล้ว', 'اكتمل التنزيل'];
    for (const l of LOCALES) {
      const m = JSON.parse(read(`extension/_locales/${l}/messages.json`));
      const idle = m.listen_idle_tap && m.listen_idle_tap.message;
      const ready = m.listen_ready_tap && m.listen_ready_tap.message;
      ok(idle && idle.trim().length > 0, `${l} listen_idle_tap missing`);
      ok(ready && ready.trim().length > 0, `${l} listen_ready_tap missing`);
      for (const bad of FORBIDDEN_DL) {
        ok(!idle.includes(bad), `${l} listen_idle_tap must not include download-finished prefix "${bad}": ${idle}`);
      }
    }
    const zh = JSON.parse(read('extension/_locales/zh_CN/messages.json'));
    eq(zh.listen_idle_tap.message, '点下面的键开始');
    eq(zh.listen_ready_tap.message, '下好了，点下面的键开始');
  });
});

if (require.main === module) run();

