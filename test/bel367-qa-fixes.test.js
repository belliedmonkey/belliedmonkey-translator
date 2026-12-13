// test/bel367-qa-fixes.test.js — BEL-367 P1 regression tests (SUP-07 red-first):
//   1. Podcast preload vs playback TTS cache symmetry (notes lines unchunked, source/tr chunked
//      consistently across segmentsOf / preloadPlan / preloadRun / warmCard / warmNext / execSpeak).
//   2. #quick panel startup isolation (0 IDB opens, 0 network requests, no AppShell/SettingsView/Review boot).
'use strict';

const fs = require('fs');
const path = require('path');
const { describe, test, ok, eq, loadModule, loadSrc } = require('./harness');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:\\])\/\/.*$/gm, '$1');

function makeDrivingHarness(items, notesById) {
  const audioCache = new Map();
  const notesCache = new Map();
  const fillCache = new Map();
  const synthCalls = [];
  const spokenCalls = [];

  const LearnModel = loadModule('content/learn-model.js', { window: {} }).LearnModel;
  const LearnDriving = loadModule('content/learn-driving.js', { window: {}, LearnModel }).LearnDriving;
  const LearnScheduler = loadModule('content/learn-scheduler.js', { window: {}, LearnModel }).LearnScheduler;

  const cacheKeyOf = (text, lang) => {
    const base = String(lang || '').toLowerCase().split('-')[0];
    return base + '|' + LearnModel.normText(text);
  };

  const LearnTTS = {
    DEFAULTS: { engineId: '' },
    configure() {},
    engine: () => ({ id: 'local', type: 'speech-compat', returnsAudio: true }),
    available: async () => ({ ok: true }),
    cacheKey: cacheKeyOf,
    stop() {},
    async prefetch(text, lang) {
      const clean = LearnModel.normText(text);
      if (!clean) return { ok: false, reason: 'empty' };
      const k = cacheKeyOf(clean, lang);
      if (!audioCache.has(k)) {
        synthCalls.push({ via: 'prefetch', text: clean, lang, key: k });
        audioCache.set(k, { buf: new Uint8Array([1, 2, 3, 4]).buffer, type: 'audio/mpeg' });
      }
      return { ok: true, cached: true };
    },
    async speak(text, lang) {
      const clean = LearnModel.normText(text);
      if (!clean) return { ok: false, reason: 'empty' };
      const k = cacheKeyOf(clean, lang);
      spokenCalls.push({ text: clean, lang, key: k });
      if (!audioCache.has(k)) {
        synthCalls.push({ via: 'speak', text: clean, lang, key: k });
        audioCache.set(k, { buf: new Uint8Array([1, 2, 3, 4]).buffer, type: 'audio/mpeg' });
      }
      return { ok: true, engine: 'local', cached: true, done: Promise.resolve() };
    },
  };

  const LearnNotes = {
    configure() {},
    resolveConfig: () => ({ provider: 'openai', apiKey: 'k-test' }),
    capable: () => true,
    async cached(id) {
      return notesCache.has(id) ? { data: notesCache.get(id) } : null;
    },
    async get(item) {
      if (!notesCache.has(item.id)) notesCache.set(item.id, notesById[item.id]);
      return { data: notesCache.get(item.id) };
    },
  };

  const LearnTranslateFill = {
    configure() {},
    resolveConfig: () => ({ provider: 'openai', apiKey: 'k-test' }),
    capable: () => true,
    async cached(id) {
      return fillCache.has(id) ? { data: fillCache.get(id) } : null;
    },
    async get(item) {
      if (!fillCache.has(item.id)) fillCache.set(item.id, '【译】第一句。第二句。');
      return { tr: fillCache.get(item.id) };
    },
  };

  const LearnStore = {
    allItems: async () => items,
    allReviews: async () => [],
    audioKeys: async () => new Set(audioCache.keys()),
    getAudio: async (k) => audioCache.get(k) || null,
  };

  const sb = {
    window: {
      addEventListener() {},
      MT_PROVIDERS: [],
      MT_TTS_ENGINES: [{ id: 'local', type: 'speech-compat', returnsAudio: true }],
      MT_STT_ENGINES: [],
      LearnModel,
      LearnDriving,
      LearnScheduler,
    },
    document: { getElementById: () => null, addEventListener() {}, visibilityState: 'visible' },
    navigator: { language: 'zh-CN' },
    chrome: {
      storage: {
        onChanged: { addListener() {} },
        local: { get: (_, cb) => cb({}), set: (_, cb) => cb && cb() },
      },
      i18n: { getMessage: () => '', getUILanguage: () => 'zh-CN' },
    },
    PageSettings: {
      read: async () => ({
        ok: true,
        data: {
          uiLang: 'zh-CN',
          ttsEngine: 'local',
          ttsBaseUrl: 'http://127.0.0.1:9/v1/audio/speech',
          ttsApiKey: 'k-test',
          ttsVoice: 'alloy',
          drivePlaybackMode: 'sequential',
          drivePlayNotes: true,
          drivePreloadDays: 0,
          provider: 'openai',
          apiKey: 'k-test',
        },
      }),
      write: async () => {},
    },
    LearnModel,
    LearnDriving,
    LearnScheduler,
    LearnTTS,
    LearnNotes,
    LearnTranslateFill,
    LearnStore,
    NativeAudio: {
      available: () => false,
      ready: () => false,
      suspends: () => false,
      mediaAvailable: () => false,
      platform: () => '',
      artSizes: () => [],
      mediaActions: () => [],
      sessionStart() {},
      sessionStop() {},
      onEvent() {},
    },
    setTimeout: (fn) => { fn(); return 1; },
    clearTimeout() {},
  };

  const D = loadSrc('src/app/driving-model.js', 'AppDriving', sb).AppDriving;
  return { D, audioCache, synthCalls, spokenCalls, cacheKeyOf };
}

describe('BEL-367 — App 播客预载与播放缓存键完全对齐', () => {
  test('★ 预载完成后跑完整轮播客（含多词解析行、单行解析、多句正文与补译文），播放阶段合成请求必须为 0', async () => {
    const now = Date.now();
    const day = 86400e3;
    const items = [
      {
        id: 'c1',
        text: 'The forgetting curve is steep at first.',
        tr: '', // 裸卡：走补译文（返回两句中文译文）
        lang: 'en',
        targetLang: 'zh-CN',
        sourceId: 's1',
        state: 'learning',
        createdAt: now - 9 * day,
        lastSeenAt: now - day,
        seenCount: 3,
        salience: 0.6,
        sched: { s: 1.5, d: 5, lastReviewAt: now - 2 * day, dueAt: now - 3600e3, reps: 2, lapses: 0 },
      },
      {
        id: 'c2',
        text: 'First sentence here. Second sentence here.',
        tr: '第一句。第二句。',
        lang: 'en',
        targetLang: 'zh-CN',
        sourceId: 's1',
        state: 'learning',
        createdAt: now - 9 * day,
        lastSeenAt: now - day,
        seenCount: 3,
        salience: 0.6,
        sched: { s: 1.5, d: 5, lastReviewAt: now - 2 * day, dueAt: now - 3600e3, reps: 2, lapses: 0 },
      },
    ];
    const notesById = {
      // 两行解析，其中生词行内含 `。`（`生词：first，首先。durable，持久的`）
      c1: {
        words: [{ w: 'first', g: '首先' }, { w: 'durable', g: '持久的' }],
        phrases: [],
        grammar: '一般现在时表普遍真理。',
      },
      // 仅一行解析且内含 `。`（测试 notesLines.length === 1 分支也不被二次切句）
      c2: {
        words: [{ w: 'First', g: '第一' }, { w: 'Second', g: '第二' }],
        phrases: [],
        grammar: '',
      },
    };

    const { D, synthCalls, spokenCalls } = makeDrivingHarness(items, notesById);

    const plan = await D.preloadPlan(0);
    eq(plan.ok, true);
    eq(plan.cards.length, 2);
    await D.preloadRun(plan);
    ok(synthCalls.length > 0, '预载阶段应真实合成音频并落缓存');

    // 复位计数器后跑一整轮播客：播放期（execSpeak + warmCard + warmNext + execDone）合成必须为 0
    synthCalls.length = 0;
    spokenCalls.length = 0;

    await D.start();
    const deadline = Date.now() + 5000;
    while (D._debug().state !== 'session_done' && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 10));
    }
    eq(D._debug().state, 'session_done', '整轮播客应走到 session_done');
    ok(spokenCalls.length > 0, '整轮播客应实际朗读过片段（不能是空跑得出的 0）');
    eq(synthCalls.length, 0,
      '预载之后播放期不得再发任何语音合成请求，实际发了：' + JSON.stringify(synthCalls));
  });

  test('★ preloadPlan 对多句正文/译文按 speechChunks 计段，命中全部句块缓存后 audioMissing === 0', async () => {
    const now = Date.now();
    const day = 86400e3;
    const items = [
      {
        id: 'm1',
        text: 'One sentence. Two sentences.',
        tr: '第一句。第二句。',
        lang: 'en',
        targetLang: 'zh-CN',
        sourceId: 's1',
        state: 'learning',
        createdAt: now - 9 * day,
        lastSeenAt: now - day,
        seenCount: 3,
        salience: 0.6,
        sched: { s: 1.5, d: 5, lastReviewAt: now - 2 * day, dueAt: now - 3600e3, reps: 2, lapses: 0 },
      },
    ];
    const notesById = {
      m1: { words: [{ w: 'One', g: '一' }, { w: 'Two', g: '二' }], phrases: [], grammar: '' },
    };
    const { D } = makeDrivingHarness(items, notesById);
    const before = await D.preloadPlan(0);
    // 2 source chunks + 2 tr chunks + 3 notes upper-bound + 1 tail = 8
    eq(before.audioMissing, 8, '多句正文与译文应按句块数计入待合成段数，实际 ' + before.audioMissing);
    await D.preloadRun(before);
    const after = await D.preloadPlan(0);
    eq(after.audioMissing, 0, '预载完成后再次算账 audioMissing 应归零，实际 ' + after.audioMissing);
    eq(after.tailMissing, false);
  });
});

describe('BEL-367 — #quick 面板冷启隔离（0 IDB / 0 fetch / 不挂 AppShell）', () => {
  test('★ main.jsx 在 #quick 模式下跳过 AppShell、bootReview、bootShell 与 MTTelemetry.init', () => {
    const src = stripComments(read('src/app/main.jsx'));
    ok(/if\s*\(\s*!quickModel\.isQuickMode\(\)\s*\)\s*\{[\s\S]*?<AppShell\s*\/>/.test(src),
      'main.jsx 必须在 !quickModel.isQuickMode() 守卫下才挂 <AppShell />');
    ok(/if\s*\([^)]*AppQuick\.isQuickMode\(\)\s*\)\s*\{\s*AppQuick\.boot\(\);\s*\}\s*else\s*\{\s*bootReview\(\);\s*bootShell\(\);/.test(src),
      'main.jsx 在 #quick 分支只允许执行 AppQuick.boot()，禁止执行 bootReview()/bootShell()');
    ok(/MTTelemetry\.init\s*\(/.test(src) && /!\s*\([^)]*AppQuick\.isQuickMode\(\)\s*\)\s*\)\s*MTTelemetry\.init/.test(src),
      'main.jsx 在 #quick 模式下禁止调用 MTTelemetry.init');
  });

  test('★ AppQuick.boot() 冷启（即便存储为 openrouter）不打开 IndexedDB 且不发任何 fetch', async () => {
    let idbOpens = 0;
    const fetched = [];
    const posted = [];
    const els = {
      'quick-root': { hidden: true, getBoundingClientRect: () => ({ height: 160 }) },
      'qk-src': { value: '', hidden: false, style: {}, scrollHeight: 40, focus() {} },
      'qk-lang': { value: 'zh-CN', hidden: false, options: [], classList: { toggle() {} } },
    };
    const HandoffCore = require(path.join(ROOT, 'app', 'quick-core.js'));
    const sb = {
      window: {
        location: { hash: '#quick' },
        HandoffCore,
        webkit: { messageHandlers: { mtQuick: { postMessage: (m) => posted.push(m) } } },
      },
      document: {
        documentElement: { classList: { add() {}, remove() {} } },
        getElementById: (id) => els[id] || null,
        addEventListener() {},
      },
      navigator: { language: 'zh-CN' },
      indexedDB: { open: () => { idbOpens++; throw new Error('unexpected IDB open'); } },
      fetch: (u) => { fetched.push(String(u)); return Promise.reject(new Error('unexpected fetch')); },
      chrome: {
        storage: {
          local: {
            get: (k, cb) => cb({ provider: 'openrouter', apiKey: 'sk-or-test', uiLang: 'zh-CN', targetLang: 'zh-CN' }),
            set: (v, cb) => cb && cb(),
            remove: (k, cb) => cb && cb(),
          },
        },
        i18n: { getMessage: () => '', getUILanguage: () => 'zh-CN' },
      },
      requestAnimationFrame: (fn) => { fn(); return 1; },
      setTimeout, clearTimeout,
    };
    const Q = loadSrc('src/app/quick-model.js', 'AppQuick', sb).AppQuick;
    eq(Q.isQuickMode(), true);
    Q.boot();
    await new Promise((r) => setTimeout(r, 30));
    eq(idbOpens, 0, '#quick 启动不得打开任何 IndexedDB');
    eq(fetched.length, 0, '#quick 启动不得发起任何网络请求（含 openrouter/models）');
    ok(posted.some((m) => m.type === 'quick-ready'), '#quick 启动应回报 quick-ready');
  });
});
