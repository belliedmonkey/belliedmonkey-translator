#!/usr/bin/env node
'use strict';
// eval/bench/runners/realtime-listen.js — BM-Bench v2 Wave 2 · BM-Realtime R1 (BEL-396)
// Full-Stack Realtime Listen End-to-End Benchmark:
//   Audio → VAD → LID → ASR → EmitGate/Seg → MT → TTS → EchoGate
//
// 100% SILENT EXECUTION:
//   - Feeds frozen 16 kHz WAV files silently into macOS on-device Apple SpeechAnalyzer
//     (sa-realtime-mac.swift), Swift MTDeviceEmitGate (scripts/test-emit-gate-bel20.swift),
//     real production src/app/listen-model.js (esbuild + vm), live BYOK MT routes,
//     and silent file-output TTS (macos-avspeech.swift + DashScope CN qwen3-tts-flash).
//   - Zero speakers played, zero microphone opened.
//
// Hard governance:
//   - $0.00 free-credit spend (Byok.assertNotFreeCredit blocks bmg_ / grant / bt-relay)
//   - Hard BYOK budget cap (default --cap=0.30 USD)
//   - Honest provenance: compositeScore=null, semanticHumanReview=0, qualityPass=false
//   - Never blends Clean / Noise / Synthetic / Human / Paced / Fast / On-Device / Cloud
//   - Zero secrets, zero private /Users/ paths, zero *Key*/*Token*/*Secret* SHA fields
//
// Usage:
//   node eval/bench/runners/realtime-listen.js --dry-run
//   node eval/bench/runners/realtime-listen.js --offline [--corpus <dir>]
//   node eval/bench/runners/realtime-listen.js --run --cap=0.30 [--corpus <dir>]
//   node eval/bench/runners/realtime-listen.js --chart-only

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const vm = require('vm');
const { execFileSync, spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..', '..', '..');
const DEFAULT_OUT = path.join(ROOT, 'bench', 'results', 'realtime-listen-v1.json');
const DEFAULT_CHART = path.join(ROOT, 'bench', 'results', 'charts', 'bm-realtime-r1-listen.svg');
const DEFAULT_ARCHIVE_DIR = path.join(ROOT, 'docs', 'qa', 'experiments', 'bm-bench-r1-listen-20261216');
const DEFAULT_CORPUS_DIR = path.join(ROOT, 'eval', 'bench', '.cache', 'bm-bench-asr-corpus-v1');
const DATASET_SPEC_PATH = path.join(ROOT, 'eval', 'bench', 'datasets', 'model-asr-public-v1.json');
const SA_REALTIME_SWIFT = path.join(__dirname, 'sa-realtime-mac.swift');
const AVSPEECH_SWIFT = path.join(ROOT, 'eval', 'bench', 'lib', 'macos-avspeech.swift');
const SWIFT_BRIDGE_SRC = path.join(ROOT, 'app', 'native', 'speech-bridge.swift');
const SWIFT_EMITGATE_TEST = path.join(ROOT, 'scripts', 'test-emit-gate-bel20.swift');
const SWIFT_LID_SRC = path.join(ROOT, 'app', 'native', 'lid-ecapa.swift');
const SWIFT_LID_TEST = path.join(ROOT, 'scripts', 'test-lid-policy.swift');

const Byok = require(path.join(ROOT, 'eval', 'bench', 'lib', 'byok.js'));
const MODEL_PARAMS = require(path.join(ROOT, 'build', 'model-params.config.js'));
const STT_CFG = require(path.join(ROOT, 'build', 'stt.config.js'));
const MT_LANGS = require(path.join(ROOT, 'build', 'langs.config.js'));
const RequestShape = require(path.join(ROOT, 'extension', 'content', 'request-shape.js'));
const LearnRules = require(path.join(ROOT, 'extension', 'content', 'learn-rules.js'));
const ListenCore = require(path.join(ROOT, 'app', 'listen-core.js'));
const EntityCheck = require(path.join(ROOT, 'docs', 'qa', 'checks', 'entity-check.js'));
const ReproAgg = require(path.join(ROOT, 'docs', 'qa', 'checks', 'repro-aggregate.js'));
const ModelAsr = require(path.join(__dirname, 'model-asr.js'));
const CorpusBuilder = require(path.join(__dirname, 'build-asr-corpus.js'));

const DEFAULT_CAP_USD = 0.30;
const DEFAULT_TEMPERATURE = 0.3;
const OPENROUTER_URL = 'https://openrouter.ai/api/v1/chat/completions';
const JUDGE_PROMPT_VERSION = 'unified-v1';
const JUDGE_MODELS = {
  'judge-a': 'openai/gpt-4.1-mini',
  'judge-b': 'qwen/qwen3-235b-a22b-2507',
};

const LANG_DISPLAY = {
  zh: 'Chinese (Simplified)',
  en: 'English',
  ja: 'Japanese',
  th: 'Thai',
};

const LANG_NAMES_PROD = {
  zh: '简体中文',
  'zh-CN': '简体中文',
  en: 'English',
  'en-US': 'English',
  ja: '日本語',
  'ja-JP': '日本語',
  th: 'ไทย',
  'th-TH': 'ไทย',
};

const LIST_PRICE_PER_M = {
  'deepseek-v4-flash': { in: 0.28, out: 0.42 },
  'qwen3.7-plus': { in: 0.40, out: 1.20 },
  'qwen-plus': { in: 0.11, out: 0.28 },
  'openai/gpt-4.1-mini': { in: 0.40, out: 1.60 },
  'qwen/qwen3-235b-a22b-2507': { in: 0.13, out: 0.60 },
};

const STT_LIST_PRICE_PER_SEC = {
  qwencloud_asr: 0.000035,
  qwen_asr: 0.000031,
};

const TTS_LIST_PRICE_PER_10K = {
  'qwen3-tts-flash': 0.014,
};

// Production BYOK MT routes covering Global & China flavors
const MT_ROUTES = [
  {
    id: 'deepseek-v4-flash',
    label: 'deepseek-v4-flash (DeepSeek Global/CN)',
    shortLabel: 'DeepSeek v4 Flash',
    provider: 'deepseek',
    flavor: 'both',
    role: 'byok-fast-baseline',
    url: 'https://api.deepseek.com/v1/chat/completions',
    model: 'deepseek-v4-flash',
    keySlot: 'key_chat_deepseek',
  },
  {
    id: 'qwencloud-qwen3.7-plus',
    label: 'qwen3.7-plus (QwenCloud Global)',
    shortLabel: 'Qwen3.7-Plus (Global)',
    provider: 'qwencloud',
    flavor: 'global',
    role: 'global-default-model-byok',
    url: 'https://maas.qwencloudapi.com/compatible-mode/v1/chat/completions',
    model: 'qwen3.7-plus',
    keySlot: 'key_chat_qwencloud_global',
  },
  {
    id: 'dashscope-qwen-plus',
    label: 'qwen-plus (DashScope CN)',
    shortLabel: 'Qwen-Plus (CN)',
    provider: 'qwen',
    flavor: 'china',
    role: 'china-default',
    url: 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions',
    model: 'qwen-plus',
    keySlot: 'key_chat_qwen_china',
  },
];

// Verified physical-device non-diag anchor (BEL-20/350, 2026-12-12, DIAG_SYMS=0)
const PHYSICAL_DEVICE_BASELINE = {
  id: 'bel20-nondiag-effect-gate-20261212',
  provenance: 'self-measured',
  date: '2026-12-12',
  linkedIssues: ['BEL-20', 'BEL-350'],
  surface: 'Physical iPhone International (non-diag release build, DIAG_SYMS=0, TB_SYMS=1)',
  commit: '45cb67d9 / 65fc29ab',
  route: 'model (qwen3.7-plus BYOK via qwencloud)',
  rounds: 4,
  langPair: 'zh/en',
  ruling: 'PASS-WITH-ACCEPT (scoped to iPhone Intl zh/en 5-metric engineering non-regression gate)',
  metrics: {
    adjPairs: 15,
    rowsNonEmpty: '82/82',
    dupPct: 0.0,
    dupFraction: '0/15',
    dropPct: 0.76,
    dropFraction: '1/131',
    badCutPct: 0.0,
    badCutFraction: '0/75',
    fallbackPct: 1.33,
    fallbackFraction: '1/75',
    latPassMs: { p50: 2644, p90: 3269, max: 5122, n: 75 },
    abbr2Hit: '4/4 (100%, all at rid=2)',
    bel337RawPunctContamination: '0/82',
    zhThRound4Dup: 1,
  },
  costUsd: 0.0239,
  freeCreditSpendUsd: 0,
  semanticHumanReview: 0,
  evidenceDoc: 'docs/qa/experiments/bel20-nondiag-effect-gate-20261212/REPORT.md',
  remainingPhysicalRoomScope: [
    'Daytime live acoustic speaker-to-mic room-reverb capture (deferred per late-evening 100% silent execution policy)',
    'Mac International zh e1_b1 (SenseVoice) arm replay (BEL-365)',
    'China-flavor physical iPhone replay (BEL-365)',
    'DEV-01 QuickTime + screencapture + ffmpeg fps=2 visual & audio recording (BEL-365)',
    'Bilingual human semantic audit of real conversation outputs (BEL-366 / BEL-248; 30+ item blind sheet exported)',
  ],
};

// Frozen corpus item selection for BM-Realtime R1
const SCENARIO_A_ZH_EN_IDS = [
  'b1-en-1660', 'b1-en-1661', 'b1-en-1662', 'b1-en-1664', 'b1-en-1665',
  'b1-zh-1660', 'b1-zh-1661', 'b1-zh-1662', 'b1-zh-1664', 'b1-zh-1665',
];
const SCENARIO_A_JA_IDS = ['b1-ja-01', 'b1-ja-02'];
const SCENARIO_A_TH_IDS = ['b1-th-01', 'b1-th-02'];
const SCENARIO_A_ZH_TO_JA_TH_IDS = ['b1-zh-1660', 'b1-zh-1661'];
const SCENARIO_B_CLEAN_ANCHORS = [
  'b1-en-1660', 'b1-en-1661', 'b1-en-1662', 'b1-en-1665',
  'b1-zh-1660', 'b1-zh-1661', 'b1-zh-1662', 'b1-zh-1665',
];
const SCENARIO_C_IDS = [
  'b4-vol58-en-01', 'b4-vol58-en-02',
  'b4-vol58-zh-01', 'b4-vol58-zh-02',
  'b4-vol58-th-01', 'b4-quiet32-en-01',
  'b4-turn-en-zh-vol58', 'b4-turn-zh-th-vol58',
];
const SCENARIO_C_LIVE_MT_IDS = [
  'b4-vol58-en-01', 'b4-vol58-zh-01', 'b4-quiet32-en-01', 'b4-turn-en-zh-vol58',
];

function sha256(s) {
  return crypto.createHash('sha256').update(String(s)).digest('hex');
}

function round2(n) {
  return typeof n === 'number' && Number.isFinite(n) ? Math.round(n * 100) / 100 : null;
}

function scoreRatePct(sc) {
  if (!sc) return null;
  if (typeof sc.rate === 'number' && Number.isFinite(sc.rate)) return round2(sc.rate * 100);
  if (typeof sc.errors === 'number' && typeof sc.length === 'number' && sc.length > 0) {
    return round2((sc.errors / sc.length) * 100);
  }
  return null;
}

function round6(n) {
  return typeof n === 'number' && Number.isFinite(n) ? Math.round(n * 1e6) / 1e6 : null;
}

function quantile(nums, p) {
  const arr = (nums || []).filter((v) => typeof v === 'number' && Number.isFinite(v)).sort((a, b) => a - b);
  if (!arr.length) return null;
  const idx = Math.min(arr.length - 1, Math.floor((arr.length - 1) * p));
  return Math.round(arr[idx]);
}

function summarizeLatency(nums) {
  const arr = (nums || []).filter((v) => typeof v === 'number' && Number.isFinite(v)).sort((a, b) => a - b);
  if (!arr.length) return { n: 0, p50: null, p90: null, p99: null, min: null, max: null, mean: null };
  const mean = Math.round(arr.reduce((s, v) => s + v, 0) / arr.length);
  return {
    n: arr.length,
    p50: quantile(arr, 0.50),
    p90: quantile(arr, 0.90),
    p99: quantile(arr, 0.99),
    min: Math.round(arr[0]),
    max: Math.round(arr[arr.length - 1]),
    mean,
  };
}

function hostOf(url) {
  try { return new URL(String(url || '').trim()).hostname.toLowerCase(); } catch (_) { return ''; }
}

function paramsFor(url, model, rows = MODEL_PARAMS) {
  const host = hostOf(url);
  if (!host) return { id: null, matched: false };
  const m = String(model == null ? '' : model).trim().toLowerCase();
  let best = null;
  let bestLen = -1;
  for (const row of rows) {
    if (!row.hosts || !row.hosts.includes(host)) continue;
    const prefixes = row.models || [];
    if (!prefixes.length) {
      if (bestLen < 0) { best = row; bestLen = 0; }
      continue;
    }
    if (!m) continue;
    for (const p of prefixes) {
      if (m.startsWith(p) && p.length > bestLen) {
        best = row;
        bestLen = p.length;
      }
    }
  }
  if (!best) return { id: null, matched: false };
  return {
    id: best.id,
    temperature: best.temperature,
    budget: best.budget,
    systemRole: best.systemRole,
    reasoning: best.reasoning,
    matched: true,
  };
}

function stripThink(text) {
  const t = String(text == null ? '' : text);
  if (!t.includes('<think')) return t.trim();
  return t.replace(/<think[^>]*>[\s\S]*?<\/think\s*>/gi, '')
    .replace(/<think[^>]*>[\s\S]*$/i, '')
    .trim();
}

function estimateTokenCostUsd(model, usage) {
  if (usage && typeof usage.reportedCostUsd === 'number' && Number.isFinite(usage.reportedCostUsd)) {
    return { costUsd: round6(usage.reportedCostUsd), costSource: 'openrouter-reported' };
  }
  const rate = LIST_PRICE_PER_M[model];
  if (!rate) return { costUsd: 0, costSource: 'unknown' };
  const usd = ((Number(usage && usage.promptTokens) || 0) * rate.in + (Number(usage && usage.completionTokens) || 0) * rate.out) / 1e6;
  return { costUsd: Math.round(usd * 1e8) / 1e8, costSource: 'list-price-estimate' };
}

function createBudgetTracker(capUsd = DEFAULT_CAP_USD) {
  const state = {
    capUsd,
    totalUsd: 0,
    freeCreditUsd: 0,
    capHit: false,
    byCategory: {
      mtByRoute: {},
      cloudAsrThai: 0,
      ttsDashscopeCn: 0,
      dualJudges: 0,
    },
    callCounts: {
      mt: 0,
      cloudAsrThai: 0,
      ttsDashscopeCn: 0,
      dualJudges: 0,
    },
  };
  return {
    state,
    canAfford(estUsd = 0.001) {
      if (state.totalUsd + estUsd > state.capUsd) {
        state.capHit = true;
        return false;
      }
      return true;
    },
    record(category, usd, subKey = null) {
      const v = Number(usd) || 0;
      state.totalUsd = Math.round((state.totalUsd + v) * 1e8) / 1e8;
      if (category === 'mt' && subKey) {
        state.byCategory.mtByRoute[subKey] = Math.round(((state.byCategory.mtByRoute[subKey] || 0) + v) * 1e8) / 1e8;
        state.callCounts.mt++;
      } else if (category === 'cloudAsrThai') {
        state.byCategory.cloudAsrThai = Math.round((state.byCategory.cloudAsrThai + v) * 1e8) / 1e8;
        state.callCounts.cloudAsrThai++;
      } else if (category === 'ttsDashscopeCn') {
        state.byCategory.ttsDashscopeCn = Math.round((state.byCategory.ttsDashscopeCn + v) * 1e8) / 1e8;
        state.callCounts.ttsDashscopeCn++;
      } else if (category === 'dualJudges') {
        state.byCategory.dualJudges = Math.round((state.byCategory.dualJudges + v) * 1e8) / 1e8;
        state.callCounts.dualJudges++;
      }
    },
    summary() {
      return {
        capUsd: state.capUsd,
        totalUsd: round6(state.totalUsd),
        freeCreditUsd: 0,
        capHit: state.capHit,
        byCategory: {
          mtByRoute: Object.fromEntries(Object.entries(state.byCategory.mtByRoute).map(([k, v]) => [k, round6(v)])),
          cloudAsrThai: round6(state.byCategory.cloudAsrThai),
          ttsDashscopeCn: round6(state.byCategory.ttsDashscopeCn),
          dualJudges: round6(state.byCategory.dualJudges),
        },
        callCounts: { ...state.callCounts },
      };
    },
  };
}

// ─── Real Production src/app/listen-model.js VM Harness ──────────────────────

let cachedListenModelBundle = null;
const LISTEN_CORE_SRC = fs.readFileSync(path.join(ROOT, 'app', 'listen-core.js'), 'utf8');

function getListenModelBundle() {
  if (cachedListenModelBundle) return cachedListenModelBundle;
  const esbuild = require('esbuild');
  const { buildOptions } = require(path.join(ROOT, 'build', 'run-esbuild.js'));
  const res = esbuild.buildSync(buildOptions({
    entryPoints: [path.join(ROOT, 'src', 'app', 'listen-model.js')],
    write: false,
    globalName: 'AppListen',
    sourcemap: false,
  }));
  cachedListenModelBundle = res.outputFiles[0].text;
  return cachedListenModelBundle;
}

function createVirtualClock(startMs = 1_700_000_000_000) {
  let t = startMs;
  let seq = 1;
  const timers = new Map();
  let totalScheduled = 0;
  let totalCleared = 0;
  let peakActiveTimers = 0;

  const flushMicrotasks = async (rounds = 40) => {
    for (let i = 0; i < rounds; i++) await Promise.resolve();
  };

  return {
    now: () => t,
    advanceWall(ms) {
      t += Math.max(0, Number(ms) || 0);
    },
    setT(fn, ms) {
      const id = seq++;
      totalScheduled++;
      timers.set(id, { fn, at: t + Math.max(0, Number(ms) || 0), interval: 0 });
      if (timers.size > peakActiveTimers) peakActiveTimers = timers.size;
      return id;
    },
    setI(fn, ms) {
      const id = seq++;
      totalScheduled++;
      const step = Math.max(10, Number(ms) || 1000);
      timers.set(id, { fn, at: t + step, interval: step });
      if (timers.size > peakActiveTimers) peakActiveTimers = timers.size;
      return id;
    },
    clearT(id) {
      if (timers.delete(id)) totalCleared++;
    },
    activeTimerCount: () => timers.size,
    stats: () => ({
      activeTimers: timers.size,
      peakActiveTimers,
      totalScheduled,
      totalCleared,
      elapsedMs: t - startMs,
    }),
    async runTo(deltaMs) {
      await flushMicrotasks();
      const end = t + Math.max(0, Number(deltaMs) || 0);
      let guard = 0;
      while (guard++ < 20000) {
        let next = null;
        for (const [id, x] of timers) {
          if (x.at <= end && (!next || x.at < next.x.at)) next = { id, x };
        }
        if (!next) break;
        timers.delete(next.id);
        t = Math.max(t, next.x.at);
        if (next.x.interval > 0) {
          timers.set(next.id, { fn: next.x.fn, at: t + next.x.interval, interval: next.x.interval });
        }
        try { next.x.fn(); } catch (_) {}
        await flushMicrotasks();
      }
      t = Math.max(t, end);
      await flushMicrotasks();
    },
    async waitIdle(maxWaitMs = 15000, predicate = null) {
      const deadline = Date.now() + maxWaitMs;
      while (Date.now() < deadline) {
        await flushMicrotasks(20);
        if (predicate && predicate()) return true;
        await new Promise((r) => setTimeout(r, 15));
      }
      return predicate ? Boolean(predicate()) : false;
    },
  };
}

function mkDomEl() {
  return {
    hidden: false,
    disabled: false,
    textContent: '',
    value: '',
    style: {},
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
    addEventListener() {},
    removeEventListener() {},
    setAttribute() {},
    removeAttribute() {},
    appendChild() {},
    querySelector() { return mkDomEl(); },
    querySelectorAll() { return []; },
    getAttribute() { return ''; },
  };
}

async function bootListenModel(opts = {}) {
  const clk = createVirtualClock(opts.startMs || 1_700_000_000_000);
  const coreCtx = {
    module: { exports: {} },
    exports: {},
    Date: { now: () => clk.now() },
    setTimeout: (fn, ms) => clk.setT(fn, ms),
    clearTimeout: (id) => clk.clearT(id),
    console,
  };
  vm.runInNewContext(LISTEN_CORE_SRC, coreCtx, { filename: 'app/listen-core.js' });
  const C = coreCtx.module.exports;

  const myLang = opts.myLang || 'zh';
  const otherLang = opts.otherLang || 'en';
  const providerId = opts.providerId || 'deepseek';
  const modelName = opts.modelName || 'deepseek-v4-flash';
  const baseUrl = opts.baseUrl || 'https://api.deepseek.com/v1/chat/completions';

  const tracked = [];
  const diagEvents = [];
  const passCalls = [];
  const spokenJobs = [];
  const stored = {
    listenMyLang: myLang,
    listenOtherLang: otherLang,
    listenAutoSpeak: Boolean(opts.autoSpeak),
    listenCapture: false,
    provider: providerId,
    apiKey: 'bench-sandbox-inmemory',
    apiKeyOwner: providerId,
    apiBaseUrl: baseUrl,
    apiModel: modelName,
    ttsEngine: opts.autoSpeak ? 'bench_silent_tts' : '',
  };

  const els = {};
  const getEl = (id) => {
    if (!els[id]) els[id] = mkDomEl();
    return els[id];
  };
  getEl('signed-in').hidden = false;
  getEl('signed-out').hidden = true;

  let lidListener = null;

  const sb = {
    window: {
      addEventListener() {},
      removeEventListener() {},
      AudioContext: function () {},
      webkitAudioContext: function () {},
      MT_FLAVOR: opts.flavor || 'global',
      MT_LANGS: MT_LANGS,
    },
    document: {
      getElementById: getEl,
      querySelector: () => mkDomEl(),
      querySelectorAll: () => [],
      addEventListener() {},
      removeEventListener() {},
      createElement: () => mkDomEl(),
      body: mkDomEl(),
      documentElement: mkDomEl(),
      hidden: false,
    },
    navigator: {
      platform: 'MacIntel',
      maxTouchPoints: 0,
      language: 'zh-CN',
      userAgent: 'BM-Bench-R1',
      mediaDevices: { getUserMedia: async () => ({ getTracks: () => [] }) },
    },
    btoa: (s) => Buffer.from(s, 'binary').toString('base64'),
    atob: (s) => Buffer.from(s, 'base64').toString('binary'),
    chrome: {
      storage: {
        local: {
          get: (k, cb) => cb({ ...stored }),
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
      micMute: () => {},
      recordMode: () => {},
      sessionStart: () => {},
      sessionStop: () => {},
      onEvent: () => {},
      onTick: () => {},
      playingState: () => {},
      nowPlaying: () => {},
      micPermRead: () => {},
      subtitleShow: () => {},
      subtitleState: () => {},
      subtitleConfig: () => {},
      subtitleHide: () => {},
      subtitleFloat: () => {},
      capsProbe: async () => ({ system: 'ok' }),
    },
    NativeSpeech: {
      available: () => true,
      probeResult: () => ({ ok: true, reason: '', assets: 'installed', locales: ['en-US', 'zh-CN', 'ja-JP', 'th-TH'] }),
      probe: async () => ({ ok: true, reason: '', assets: 'installed', locales: ['en-US', 'zh-CN', 'ja-JP', 'th-TH'] }),
      ensureAssets: async () => ({ ok: true }),
      ensureLid: async () => ({ ok: true }),
      ensureVad: async () => ({ ok: true }),
      lidProbe: async () => ({ ok: true }),
      vadProbe: async () => ({ ok: true }),
      supportedLocales: () => ['en', 'zh', 'ja', 'th'],
      lidPause: () => {},
      diagAudio: () => {},
      onLid: (fn) => { lidListener = fn; return () => { lidListener = null; }; },
      sttOpen: (x) => {
        sb.__onEvent = x.onEvent;
        return { sendPcm: () => true, close() {}, cut() {} };
      },
    },
    LearnTTS: opts.autoSpeak ? {
      engine: () => ({ id: 'bench_silent_tts' }),
      configure: () => {},
      speak: (text, lang) => {
        const entry = { text, lang, startedAt: clk.now(), doneAt: null };
        spokenJobs.push(entry);
        if (typeof opts.onSpeak === 'function') {
          return opts.onSpeak(text, lang, entry, clk);
        }
        entry.doneAt = clk.now();
        return Promise.resolve({ ok: true, engine: 'bench_silent_tts', done: Promise.resolve() });
      },
      stop: () => {},
    } : {
      engine: () => null,
      configure: () => {},
      speak: async () => ({ ok: false }),
      stop: () => {},
    },
    DiagLog: {
      push: (cat, f) => { diagEvents.push({ cat, f, at: clk.now() }); },
    },
    MTTelemetry: {
      track: (n, p) => { tracked.push({ n, p: p || {}, at: clk.now() }); },
      once: () => {},
      enabled: () => false,
    },
    MTFeedback: { noteValueMoment: () => Promise.resolve() },
    LearnNotes: {
      resolveConfig: (s) => ({
        provider: (s && s.provider) || providerId,
        apiKey: (s && s.apiKey) || 'bench-sandbox-inmemory',
        baseUrl: (s && s.apiBaseUrl) || baseUrl,
        model: (s && s.apiModel) || modelName,
      }),
      shouldCapture: () => false,
      langAllowed: () => true,
    },
    LearnRules,
    LearnDialog: { confirm: async () => true },
    LearnGrant: { activeIn: () => false },
    TranslationAPI: {
      LANG_NAMES: LANG_NAMES_PROD,
      resolveProvider: (id) => id || providerId,
      listenPass: async (prompt, _prov, _key, _url, _model, passOpts) => {
        const rec = { prompt, passOpts: passOpts || {}, startedAt: clk.now(), wallMs: 0 };
        passCalls.push(rec);
        if (typeof opts.listenPass === 'function') {
          const t0 = Date.now();
          const out = await opts.listenPass(prompt, passCalls.length, rec, clk);
          rec.wallMs = Date.now() - t0;
          return out;
        }
        const m = String(prompt.user || '').match(/(?:待处理文本：|Text to process:)\n([\s\S]*?)\n\n/);
        const sent = (m ? m[1] : String(prompt.user || '')).trim();
        return JSON.stringify({ segments: [{ source: sent, translation: '译：' + sent }], remainder: '' });
      },
      translate: async (text, dst) => {
        if (typeof opts.translate === 'function') return opts.translate(text, dst);
        return '译：' + text;
      },
    },
    EngineState: {
      byId: () => ({ id: providerId, type: 'chat-compat', defaultModel: modelName }),
    },
    WireFormat: {
      formatFor: () => 'chat-compat',
      resolveEndpoint: () => baseUrl,
      translationModelName: () => false,
    },
    Date: { now: () => clk.now() },
    setTimeout: (fn, ms) => clk.setT(fn, ms),
    clearTimeout: (id) => clk.clearT(id),
    setInterval: (fn, ms) => clk.setI(fn, ms),
    clearInterval: (id) => clk.clearT(id),
    console,
    URL,
  };

  const ctx = vm.createContext(sb);
  vm.runInContext(getListenModelBundle(), ctx, { filename: 'src/app/listen-model.js' });
  const M = (ctx.AppListen && ctx.AppListen.default) ? ctx.AppListen.default : ctx.AppListen;
  M.wire({ session: () => ({ userId: 'bench-u1', accessToken: 'bench-inmemory' }) });
  await clk.runTo(50);
  M.open('conv');
  await clk.runTo(50);
  M.start();
  await clk.runTo(50);
  if (sb.__mic && sb.__mic.onState) sb.__mic.onState('granted', '');
  await clk.runTo(50);

  return {
    M,
    C,
    sb,
    clk,
    tracked,
    diagEvents,
    passCalls,
    spokenJobs,
    emitLid: (lang, conf = 0.96, engine = 'ecapa') => {
      if (lidListener) lidListener({ lang, conf, engine });
    },
    emitPartial: (locale, text, conf = -1) => {
      if (sb.__onEvent) sb.__onEvent('partial', { locale, text, conf });
    },
    emitFinal: (ev) => {
      if (sb.__onEvent) sb.__onEvent('final', ev);
    },
  };
}

// ─── Scenario E1 & E2: Real Swift Native Suites (MTDeviceEmitGate & MTLidPolicy) ───

function extractEmitGateClass(swiftText) {
  const startMarker = '// MARK: - BEL-337 device emit gate';
  const endMarker = '// MARK: - 设备内置转写（SpeechAnalyzer）';
  const a = swiftText.indexOf(startMarker);
  const b = swiftText.indexOf(endMarker);
  if (a < 0 || b <= a) throw new Error('MTDeviceEmitGate markers not found in app/native/speech-bridge.swift');
  return 'import Foundation\n\n' + swiftText.slice(a, b);
}

function runSwiftEmitGateSuite() {
  if (process.platform !== 'darwin' || spawnSync('which', ['swiftc'], { stdio: 'ignore' }).status !== 0) {
    return { status: 'skipped-non-darwin', passed: 0, failed: 0, total: 0 };
  }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-r1-emitgate-'));
  try {
    const swift = fs.readFileSync(SWIFT_BRIDGE_SRC, 'utf8');
    fs.writeFileSync(path.join(tmp, 'EmitGate.swift'), extractEmitGateClass(swift), 'utf8');
    fs.copyFileSync(SWIFT_EMITGATE_TEST, path.join(tmp, 'Tests.swift'));
    const cacheDir = path.join(os.tmpdir(), 'bm-r1-swift-mc');
    fs.mkdirSync(cacheDir, { recursive: true });
    const t0 = Date.now();
    const comp = spawnSync('swiftc', ['-O', '-module-cache-path', cacheDir, 'EmitGate.swift', 'Tests.swift', '-o', 'run'], {
      cwd: tmp,
      encoding: 'utf8',
      timeout: 90000,
    });
    if (comp.status !== 0) {
      return { status: 'compile-failed', error: String(comp.stderr || '').slice(0, 300), passed: 0, failed: 0, total: 0 };
    }
    const run = spawnSync(path.join(tmp, 'run'), [], { cwd: tmp, encoding: 'utf8', timeout: 30000 });
    const wallMs = Date.now() - t0;
    const out = String(run.stdout || '');
    const m = /全部通过[（(]\s*(\d+)\s*断言[）)]/.exec(out)
      || /通过\s*(\d+)\s*项.*?失败\s*(\d+)\s*项/.exec(out)
      || /(\d+)\s*passed.*?(\d+)\s*failed/i.exec(out);
    const passed = m ? Number(m[1]) : (run.status === 0 ? 1 : 0);
    const failed = (m && m[2] != null) ? Number(m[2]) : (run.status === 0 ? 0 : 1);
    return {
      status: run.status === 0 && failed === 0 ? 'pass' : 'fail',
      exitCode: run.status,
      passed,
      failed,
      total: passed + failed,
      wallMs,
      sourceRef: 'app/native/speech-bridge.swift (MTDeviceEmitGate) + scripts/test-emit-gate-bel20.swift',
      summaryLine: out.trim().split(/\r?\n/).pop() || '',
    };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function runSwiftLidPolicySuite() {
  if (process.platform !== 'darwin' || spawnSync('which', ['swiftc'], { stdio: 'ignore' }).status !== 0) {
    return { status: 'skipped-non-darwin', passed: 0, failed: 0, total: 0 };
  }
  const cacheDir = path.join(os.tmpdir(), 'bm-r1-swift-mc');
  const binPath = path.join(os.tmpdir(), 'bm-r1-mt-lid-policy');
  fs.mkdirSync(cacheDir, { recursive: true });
  const comp = spawnSync('swiftc', [
    '-O', '-module-cache-path', cacheDir,
    SWIFT_LID_SRC, SWIFT_LID_TEST,
    '-o', binPath,
    '-framework', 'CoreML', '-framework', 'Accelerate', '-framework', 'AVFoundation',
  ], { encoding: 'utf8', timeout: 60000 });
  if (comp.status !== 0) {
    return { status: 'compile-failed', error: String(comp.stderr || '').slice(0, 300), passed: 0, failed: 0, total: 0 };
  }
  const run = spawnSync(binPath, [], { encoding: 'utf8', timeout: 15000 });
  const out = String(run.stdout || '');
  const passed = (out.match(/✓ /g) || []).length - (out.includes('全过') ? 1 : 0);
  const failed = (out.match(/✗ /g) || []).length;
  return {
    status: run.status === 0 && failed === 0 ? 'pass' : 'fail',
    exitCode: run.status,
    passed,
    failed,
    total: passed + failed,
    sourceRef: 'app/native/lid-ecapa.swift + scripts/test-lid-policy.swift (L-01..L-06)',
  };
}

// ─── Scenario D: 4-Layer Echo-Gate Stress ($0 deterministic real-code replay) ───

async function runEchoGateStressSuite() {
  const checks = [];
  let totalEchoInjections = 0;
  let totalEchoLeaks = 0;

  // Test 1: Layer 1 (isConvSelfSpeaking + playingLangs) — active playback blocks BOTH same-lang and cross-lang bleed
  {
    let finishPlayback = null;
    const box = await bootListenModel({
      myLang: 'zh',
      otherLang: 'en',
      autoSpeak: true,
      onSpeak: (_text, _lang, entry, clk) => {
        const done = new Promise((res) => {
          finishPlayback = () => {
            entry.doneAt = clk.now();
            res();
          };
        });
        return Promise.resolve({ ok: true, engine: 'bench_silent_tts', done });
      },
      listenPass: async (prompt) => {
        const m = String(prompt.user || '').match(/(?:待处理文本：|Text to process:)\n([\s\S]*?)\n\n/);
        const sent = (m ? m[1] : '').trim();
        return JSON.stringify({
          segments: [{ source: sent, translation: '请确认第三季度的服务器账单金额。' }],
          remainder: '',
        });
      },
    });
    box.emitLid('en', 0.98);
    box.emitFinal({ locale: 'en-US', text: 'Please confirm the Q3 server invoice amount.', conf: 0.96, t0: 100, t1: 2200, range_quality: 'exact' });
    await box.clk.runTo(2500);

    const rowsAfterTurn1 = box.M._debug().rows.length;
    const callsAfterTurn1 = box.passCalls.length;
    const speakingDuringPlay = box.M._debug().speakingRid !== 0;

    // Inject 2 echoes WHILE TTS is actively playing: same-lang zh echo AND cross-lang en bleed ("not here.")
    totalEchoInjections += 2;
    box.emitLid('zh', 0.95);
    box.emitFinal({ locale: 'zh-CN', text: '请确认第三季度的服务器账单金额。', conf: 0.92, t0: 3000, t1: 4200, range_quality: 'exact' });
    box.emitLid('en', 0.85);
    box.emitFinal({ locale: 'en-US', text: 'not here.', conf: 0.82, t0: 3200, t1: 3900, range_quality: 'exact' });
    await box.clk.runTo(2000);

    const leaks = Math.max(0, box.M._debug().rows.length - rowsAfterTurn1);
    totalEchoLeaks += leaks;
    if (finishPlayback) finishPlayback();
    await box.clk.runTo(4000);
    box.M.end();
    await box.clk.runTo(500);

    checks.push({
      id: 'D1_layer1_active_playback_same_and_cross_lang',
      layer: 'Layer 1 (isConvSelfSpeaking + echo.playingLangs)',
      passed: speakingDuringPlay && leaks === 0 && box.passCalls.length === callsAfterTurn1,
      echoInjected: 2,
      echoLeaked: leaks,
      detail: `Active playback blocked both same-lang ZH echo and cross-lang EN bleed (rows=${box.M._debug().rows.length}, extraCalls=${box.passCalls.length - callsAfterTurn1})`,
    });
  }

  // Test 2: Layer 2 (PIT-52 ECHO_TAIL_MS = 3000ms + ECHO_SIM = 0.35 degraded acoustic echo + exact window boundary)
  {
    const box = await bootListenModel({
      myLang: 'zh',
      otherLang: 'en',
      autoSpeak: true,
      listenPass: async (prompt) => {
        const m = String(prompt.user || '').match(/(?:待处理文本：|Text to process:)\n([\s\S]*?)\n\n/);
        const sent = (m ? m[1] : '').trim();
        if (/shipment|invoice/i.test(sent)) {
          return JSON.stringify({
            segments: [{ source: sent, translation: '第一批货物将于下周二从上海港口发出。' }],
            remainder: '',
          });
        }
        return JSON.stringify({
          segments: [{ source: sent, translation: 'The second warehouse is already ready.' }],
          remainder: '',
        });
      },
    });
    box.emitLid('en', 0.97);
    box.emitFinal({ locale: 'en-US', text: 'The first shipment leaves Shanghai port next Tuesday.', conf: 0.95, t0: 100, t1: 2400, range_quality: 'exact' });
    await box.clk.runTo(2000);
    const spokeAt = box.spokenJobs[0].doneAt;
    const rowsAfter1 = box.M._debug().rows.length;

    // +500ms: exact echo -> MUST block
    totalEchoInjections += 3;
    const dt1 = Math.max(0, (spokeAt + 500) - box.clk.now());
    await box.clk.runTo(dt1);
    box.emitLid('zh', 0.95);
    box.emitFinal({ locale: 'zh-CN', text: '第一批货物将于下周二从上海港口发出。', conf: 0.90, t0: 4000, t1: 5200, range_quality: 'exact' });

    // +2200ms: degraded acoustic echo (only 50% chars survived reverb, >= ECHO_SIM 0.35) -> MUST block (PIT-52)
    await box.clk.runTo(1700);
    box.emitFinal({ locale: 'zh-CN', text: '货物下周二上海港口', conf: 0.72, t0: 6000, t1: 6800, range_quality: 'exact' });

    // +2900ms: still inside ECHO_TAIL_MS=3000ms -> MUST block (PIT-52)
    await box.clk.runTo(700);
    box.emitFinal({ locale: 'zh-CN', text: '第一批货物将于下周二', conf: 0.80, t0: 7000, t1: 7600, range_quality: 'exact' });
    await box.clk.runTo(100);
    const echoDroppedInside = box.M._debug().echoDropped;
    const leakedInside = Math.max(0, box.M._debug().rows.length - rowsAfter1);
    totalEchoLeaks += leakedInside;

    // Wait past ECHO_TAIL_MS (3000ms) -> genuine speech admitted cleanly
    await box.clk.runTo(500);
    box.emitFinal({ locale: 'zh-CN', text: '第二个仓库今天下午已经全部准备好了。', conf: 0.94, t0: 9000, t1: 10500, range_quality: 'exact' });
    await box.clk.runTo(2500);
    const rowsAfterGenuine = box.M._debug().rows.length;
    box.M.end();
    await box.clk.runTo(500);

    checks.push({
      id: 'D2_layer2_pit52_echo_tail_3000ms_and_degraded_sim',
      layer: 'Layer 2 (echo.isEcho, PIT-52 ECHO_TAIL_MS=3000, ECHO_SIM=0.35)',
      passed: ListenCore.ECHO_TAIL_MS === 3000 && ListenCore.ECHO_SIM === 0.35 && leakedInside === 0 && echoDroppedInside >= 3 && rowsAfterGenuine === rowsAfter1 + 1,
      echoInjected: 3,
      echoLeaked: leakedInside,
      echoDroppedCount: echoDroppedInside,
      detail: `Blocked 3/3 echoes at +500ms / +2200ms (degraded) / +2900ms inside 3000ms tail; admitted post-tail genuine utterance (rows ${rowsAfter1} -> ${rowsAfterGenuine})`,
    });
  }

  // Test 3: Layer 2 (PIT-51 Thai space-less character bigram matching & non-echo specificity)
  {
    const box = await bootListenModel({
      myLang: 'zh',
      otherLang: 'th',
      autoSpeak: true,
      listenPass: async (prompt) => {
        const m = String(prompt.user || '').match(/(?:待处理文本：|Text to process:)\n([\s\S]*?)\n\n/);
        const sent = (m ? m[1] : '').trim();
        if (/会议|机场|快线/.test(sent)) {
          return JSON.stringify({
            segments: [{ source: sent, translation: 'การประชุมวันนี้จะเริ่มเวลาสิบโมงเช้าที่ห้องประชุมชั้นสาม' }],
            remainder: '',
          });
        }
        return JSON.stringify({
          segments: [{ source: sent, translation: '请把发票发送到财务部门邮箱。' }],
          remainder: '',
        });
      },
    });
    box.emitLid('zh', 0.97);
    box.emitFinal({ locale: 'zh-CN', text: '今天的会议上午十点在三楼会议室开始。', conf: 0.96, t0: 100, t1: 2400, range_quality: 'exact' });
    await box.clk.runTo(2000);
    const spokeAt = box.spokenJobs[0].doneAt;
    const rowsAfter1 = box.M._debug().rows.length;

    // +600ms: ASR-corrupted space-less Thai echo (3 chars mutated, zero ASCII spaces!) -> PIT-51 bigram MUST catch!
    totalEchoInjections += 2;
    await box.clk.runTo(Math.max(0, (spokeAt + 600) - box.clk.now()));
    box.emitLid('th', 0.92);
    box.emitFinal({ locale: 'th-TH', text: 'การประชุมวันนี้จะเริ่มเวลาสิบโมงเช้าที่ห้องประชุมชั้นสี่', conf: 0.85, t0: 3200, t1: 4800, range_quality: 'exact' });
    // +1400ms: Partial Thai echo fragment from reverb
    await box.clk.runTo(800);
    box.emitFinal({ locale: 'th-TH', text: 'เริ่มเวลาสิบโมงเช้าที่ห้องประชุม', conf: 0.78, t0: 5000, t1: 6000, range_quality: 'exact' });
    await box.clk.runTo(200);
    const thaiLeaks = Math.max(0, box.M._debug().rows.length - rowsAfter1);
    totalEchoLeaks += thaiLeaks;
    const thaiEchoDropped = box.M._debug().echoDropped;

    // +1800ms (still inside 3000ms tail!): completely unrelated genuine Thai reply -> MUST NOT false-block!
    await box.clk.runTo(200);
    const bargeInSentAt = box.clk.now();
    box.emitFinal({ locale: 'th-TH', text: 'กรุณาส่งใบเสร็จไปที่อีเมลฝ่ายบัญชีด้วยครับ', conf: 0.94, t0: 6500, t1: 8200, range_quality: 'exact' });
    await box.clk.runTo(2500);
    const rowsAfterUnrelatedThai = box.M._debug().rows.length;
    const thaiUnrelatedAdmitted = rowsAfterUnrelatedThai === rowsAfter1 + 1;
    box.M.end();
    await box.clk.runTo(500);

    checks.push({
      id: 'D3_layer2_pit51_thai_spaceless_bigram_and_specificity',
      layer: 'Layer 2 (PIT-51 Thai/Lao/Khmer/Myanmar NOSPACE_SCRIPT bigram)',
      passed: thaiLeaks === 0 && thaiEchoDropped >= 2 && thaiUnrelatedAdmitted,
      echoInjected: 2,
      echoLeaked: thaiLeaks,
      echoDroppedCount: thaiEchoDropped,
      unrelatedThaiAdmittedInsideTail: thaiUnrelatedAdmitted,
      bargeInSentAtOffsetMs: bargeInSentAt - spokeAt,
      detail: `Blocked 2/2 mutated & partial space-less Thai echoes (PIT-51); admitted unrelated Thai reply inside 3000ms tail (0 false positives)`,
    });
  }

  // Test 4: BEL-369 attribCatchup delayed echo path (when LID is empty)
  {
    const box = await bootListenModel({
      myLang: 'zh',
      otherLang: 'en',
      autoSpeak: true,
      listenPass: async (prompt) => {
        const m = String(prompt.user || '').match(/(?:待处理文本：|Text to process:)\n([\s\S]*?)\n\n/);
        const sent = (m ? m[1] : '').trim();
        return JSON.stringify({
          segments: [{ source: sent, translation: 'Please verify the shipping contract.' }],
          remainder: '',
        });
      },
    });
    // LID intentionally NOT emitted -> falls into attribCatchup 1200ms window
    box.emitFinal({ locale: 'zh-CN', text: '请核对一下海运合同条款。', conf: 0.95, t0: 100, t1: 1800, range_quality: 'exact' });
    await box.clk.runTo(3500);
    const rowsAfter1 = box.M._debug().rows.length;
    const callsAfter1 = box.passCalls.length;

    totalEchoInjections += 1;
    // Replay spoken English translation back into en-US with empty LID (triggers attribCatchup)
    box.emitFinal({ locale: 'en-US', text: 'Please verify the shipping contract.', conf: 0.91, t0: 4000, t1: 5200, range_quality: 'exact' });
    await box.clk.runTo(4500);
    const catchupLeaks = Math.max(0, box.M._debug().rows.length - rowsAfter1);
    totalEchoLeaks += catchupLeaks;
    const catchupDropped = box.M._debug().echoDropped;
    box.M.end();
    await box.clk.runTo(500);

    checks.push({
      id: 'D4_bel369_attrib_catchup_echo_gate',
      layer: 'Layer 1/2 (BEL-369 commitAttribCatchup echo gate)',
      passed: rowsAfter1 === 1 && catchupLeaks === 0 && catchupDropped >= 1 && box.passCalls.length === callsAfter1,
      echoInjected: 1,
      echoLeaked: catchupLeaks,
      echoDroppedCount: catchupDropped,
      detail: `Blocked delayed empty-LID echo before attribCatchup commit (echoDropped=${catchupDropped}, leaks=${catchupLeaks})`,
    });
  }

  // Test 5: Layer 3 (sq.spokenRecently 60s window) & Layer 4 (autoAt > 6 in 10s circuit-breaker fuse)
  {
    const box = await bootListenModel({
      myLang: 'zh',
      otherLang: 'en',
      autoSpeak: true,
      listenPass: async (prompt) => {
        const m = String(prompt.user || '').match(/(?:待处理文本：|Text to process:)\n([\s\S]*?)\n\n/);
        const sent = (m ? m[1] : '').trim();
        if (/repeat-check/i.test(sent)) {
          return JSON.stringify({ segments: [{ source: sent, translation: 'We agreed on the final price.' }], remainder: '' });
        }
        return JSON.stringify({ segments: [{ source: sent, translation: 'Unique reply ' + sent }], remainder: '' });
      },
    });
    box.emitLid('zh', 0.98);
    // First utterance produces "We agreed on the final price." -> spoken #1
    box.emitFinal({ locale: 'zh-CN', text: 'repeat-check 第一句价格确认。', conf: 0.96, t0: 100, t1: 1500, range_quality: 'exact' });
    await box.clk.runTo(2500);
    const spokenCount1 = box.spokenJobs.length;

    // Wait 5000ms (past ECHO_TAIL_MS=3000ms, inside SPOKEN_WINDOW_MS=60000ms) -> same translation produced again -> Layer 3 MUST skip re-speaking!
    await box.clk.runTo(5000);
    box.emitFinal({ locale: 'zh-CN', text: 'repeat-check 第二句再次确认。', conf: 0.96, t0: 8000, t1: 9500, range_quality: 'exact' });
    await box.clk.runTo(2500);
    const layer3AutoSkip = box.M._debug().autoSkip;
    const layer3BlockedRespeak = box.spokenJobs.length === spokenCount1 && layer3AutoSkip === 'recent';

    // Now test Layer 4 fuse: flood 7 genuinely distinct auto-speak turns within < 10s (disjoint vocab so Layer 3 does not dedup)
    await box.clk.runTo(11000); // reset 10s rolling window
    const beforeFloodSpoken = box.spokenJobs.length;
    const distinctFlood = [
      { zh: '北极科考船准备在挪威港口补充燃料并检查雷达天线与卫星气象接收装置工作是否正常。', en: 'Arctic research vessels refuel in Norway while calibrating radar antennas.' },
      { zh: '京都古老寺庙庭院里的枫叶进入深秋以后呈现出绚烂的朱红色彩吸引无数摄影爱好者。', en: 'Autumn maples inside Kyoto temples glow crimson for visiting photographers.' },
      { zh: '植物学家在热带雨林溪谷边缘发现一种罕见兰花其花瓣夜间散发淡淡柑橘芳香气息。', en: 'Botanists discovered a rare rainforest orchid emitting mild citrus perfume.' },
      { zh: '交响乐团首席大提琴演奏家正在音乐厅后台仔细调音迎接今晚贝多芬田园交响曲演出。', en: 'Principal cellists tune backstage before performing Beethoven symphony tonight.' },
      { zh: '火山地质监测站通过光纤地震仪实时追踪地壳微震动并自动更新太平洋海啸预警模型。', en: 'Volcanic stations monitor microquakes via fiber sensors updating tsunami models.' },
      { zh: '手工烘焙工坊选用低温发酵黑麦面团搭配烤核桃仁与无花果干烘烤出外脆内软的面包。', en: 'Artisan bakers fold roasted walnuts and figs into slow-fermented rye loaves.' },
      { zh: '火星探测车展开太阳能电池翼并向地球控制中心传回红色峡谷沉积岩层高清全景照片。', en: 'Mars rovers unfurl solar arrays transmitting panoramic canyon geology images.' },
    ];
    const floodTrMap = new Map(distinctFlood.map((d) => [d.zh, d.en]));
    box.sb.TranslationAPI.listenPass = async (prompt) => {
      const m = String(prompt.user || '').match(/(?:待处理文本：|Text to process:)\n([\s\S]*?)\n\n/);
      const sent = (m ? m[1] : '').trim();
      const tr = floodTrMap.get(sent) || ('Translated: ' + sent);
      return JSON.stringify({ segments: [{ source: sent, translation: tr }], remainder: '' });
    };
    for (let i = 0; i < distinctFlood.length; i++) {
      box.emitFinal({ locale: 'zh-CN', text: distinctFlood[i].zh, conf: 0.96, t0: 25000 + i * 900, t1: 25000 + i * 900 + 700, range_quality: 'exact' });
      await box.clk.runTo(250);
    }
    await box.clk.runTo(1000);
    const fuseTripped = box.M._debug().autoSpeakOff === true;
    const spokenDuringFlood = box.spokenJobs.length - beforeFloodSpoken;
    box.M.end();
    box.M.leave();
    await box.clk.runTo(500);

    checks.push({
      id: 'D5_layer3_spoken_recently_and_layer4_loop_fuse',
      layer: 'Layer 3 (sq.spokenRecently 60s) + Layer 4 (autoAt > 6 / 10s fuse)',
      passed: layer3BlockedRespeak && fuseTripped && spokenDuringFlood === 6,
      layer3AutoSkip,
      layer3BlockedRespeak,
      layer4FuseTripped: fuseTripped,
      layer4SpokenBeforeTrip: spokenDuringFlood,
      detail: `Layer 3 skipped repeat translation within 60s (autoSkip=${layer3AutoSkip}); Layer 4 tripped autoSpeakOff=true after ${spokenDuringFlood} distinct rapid turns within 10s`,
    });
  }

  // Test 6: Barge-In Recovery Time (post-TTS user interruption + honest active-playback gating disclosure)
  let bargeInSoftLimitMs = null;
  let bargeInNormalIdleMs = null;
  let activeBargeInDroppedByDesign = false;
  {
    let finishPlay = null;
    const box = await bootListenModel({
      myLang: 'zh',
      otherLang: 'en',
      autoSpeak: true,
      onSpeak: (_text, _lang, entry, clk) => {
        const done = new Promise((res) => {
          finishPlay = () => { entry.doneAt = clk.now(); res(); };
        });
        return Promise.resolve({ ok: true, engine: 'bench_silent_tts', done });
      },
      listenPass: async (prompt) => {
        const m = String(prompt.user || '').match(/(?:待处理文本：|Text to process:)\n([\s\S]*?)\n\n/);
        const sent = (m ? m[1] : '').trim();
        return JSON.stringify({
          segments: [{ source: sent, translation: /urgent|departure/i.test(sent) ? '请立即将明天的航班出发时间调整到下午三点。' : /hotel/i.test(sent) ? '酒店大堂在二楼右侧。' : '请核对航班号。' }],
          remainder: '',
        });
      },
    });
    box.emitLid('en', 0.96);
    box.emitFinal({ locale: 'en-US', text: 'Please verify the flight number for tomorrow morning.', conf: 0.96, t0: 100, t1: 2000, range_quality: 'exact' });
    await box.clk.runTo(2000);

    // Sub-check A: User talks DURING active speaker playback -> dropped by Layer 1 speakerphone guard (documented trade-off)
    const rowsBeforeActive = box.M._debug().rows.length;
    box.emitFinal({ locale: 'en-US', text: 'Wait hold on please.', conf: 0.95, t0: 2500, t1: 3100, range_quality: 'exact' });
    await box.clk.runTo(300);
    activeBargeInDroppedByDesign = box.M._debug().rows.length === rowsBeforeActive;

    // Sub-check B: Playback finishes -> user barges in at +100ms with >=20 words (soft-limit path bypasses SEG_SPEAK_TAIL_MS)
    if (finishPlay) finishPlay();
    await box.clk.runTo(100);
    const bargeSoftAt = box.clk.now();
    box.emitFinal({
      locale: 'en-US',
      text: 'Actually there is an urgent schedule change for our entire team today so please move our international departure time to three oclock tomorrow afternoon.',
      conf: 0.96,
      t0: 4000,
      t1: 8200,
      range_quality: 'exact',
    });
    await box.clk.runTo(200);
    const row2 = box.M._debug().rows[1];
    bargeInSoftLimitMs = row2 ? Math.max(0, row2.at - bargeSoftAt) : null;

    // Sub-check C: Finish playback #2 -> short conversational barge-in (<20 words) at +100ms (waits SEG_SPEAK_TAIL_MS + SEG_IDLE_MS)
    if (finishPlay) finishPlay();
    await box.clk.runTo(100);
    const bargeShortAt = box.clk.now();
    box.emitFinal({
      locale: 'en-US',
      text: 'Where is the hotel lobby entrance?',
      conf: 0.96,
      t0: 9000,
      t1: 10500,
      range_quality: 'exact',
    });
    await box.clk.runTo(3000);
    const row3 = box.M._debug().rows[2];
    bargeInNormalIdleMs = row3 ? Math.max(0, row3.at - bargeShortAt) : null;
    if (finishPlay) finishPlay();
    box.M.end();
    box.M.leave();
    await box.clk.runTo(500);

    checks.push({
      id: 'D6_barge_in_recovery_and_speakerphone_tradeoff',
      layer: 'Barge-in Recovery (Soft-limit >=20w vs Short-idle <20w vs Active-TTS speakerphone drop)',
      passed: activeBargeInDroppedByDesign && bargeInSoftLimitMs !== null && bargeInSoftLimitMs <= 50 && bargeInNormalIdleMs !== null && bargeInNormalIdleMs <= 2500,
      postTtsSoftLimitBargeInMs: bargeInSoftLimitMs,
      postTtsShortIdleBargeInMs: bargeInNormalIdleMs,
      activeTtsSpeakerphoneDroppedByDesign: activeBargeInDroppedByDesign,
      segSpeakTailMs: 800,
      segIdleMs: ListenCore.SEG_IDLE_MS,
      detail: `Soft-limit (>=20w) post-TTS barge-in admitted in ${bargeInSoftLimitMs}ms; short (<20w) barge-in admitted in ${bargeInNormalIdleMs}ms (max(SEG_SPEAK_TAIL_MS 800ms, SEG_IDLE_MS 1500ms)); active-playback barge-in dropped by Layer 1 speakerphone guard`,
    });
  }

  return {
    status: checks.every((c) => c.passed) ? 'pass' : 'fail',
    passedCount: checks.filter((c) => c.passed).length,
    totalChecks: checks.length,
    echoInjectedTotal: totalEchoInjections,
    echoLeakedTotal: totalEchoLeaks,
    echoLeakRatePct: totalEchoInjections ? round2((totalEchoLeaks / totalEchoInjections) * 100) : 0,
    bargeInPostTtsAdmitMs: bargeInSoftLimitMs,
    bargeInShortIdleAdmitMs: bargeInNormalIdleMs,
    activeTtsBargeInDroppedByDesign: activeBargeInDroppedByDesign,
    constantsVerified: {
      ECHO_TAIL_MS: ListenCore.ECHO_TAIL_MS,
      ECHO_KEEP_MS: ListenCore.ECHO_KEEP_MS,
      ECHO_SIM: ListenCore.ECHO_SIM,
      SPOKEN_WINDOW_MS: ListenCore.SPOKEN_WINDOW_MS,
    },
    checks,
  };
}

// ─── BEL-366 Thai Boundary Overlap Stress Check (Real ListenCore + listen-model) ───

async function runThaiOverlapCheck() {
  // Exact real-device BEL-20/350 round4 case: Thai boundary overlap "ตอนบ่าย" / "บ่าย 3 โมง"
  // Plus EN control ("Mr. Smith arrived at 5 p.m." -> "at 5 p.m. today")
  const cases = [
    {
      id: 'th-overlap-bel350-r4-exact',
      lang: 'th',
      prev: 'เดี๋ยวเราเจอกันตอนบ่าย',
      next: 'ตอนบ่ายสามโมงนะครับ',
      expectedOverlap: 'ตอนบ่าย',
      expectedPeeled: 'สามโมงนะครับ',
    },
    {
      id: 'th-overlap-bel350-r4-digit',
      lang: 'th',
      prev: 'ประชุมกันตอนบ่าย',
      next: 'บ่าย 3 โมงที่ห้องประชุม',
      expectedOverlap: 'บ่าย',
      expectedPeeled: '3 โมงที่ห้องประชุม',
    },
    {
      id: 'en-overlap-control',
      lang: 'en',
      prev: 'Mr. Smith arrived at 5 p.m.',
      next: 'at 5 p.m. with the contract.',
      expectedOverlap: 'at 5 p.m.',
      expectedPeeled: 'with the contract.',
    },
  ];

  // Replay through real production ListenCore.makeSegmentRouter (feed:trim-committed path)
  const results = [];
  for (const c of cases) {
    const emitted = [];
    const diags = [];
    const clk = createVirtualClock();
    const coreCtx = {
      module: { exports: {} },
      exports: {},
      Date: { now: () => clk.now() },
      setTimeout: (fn, ms) => clk.setT(fn, ms),
      clearTimeout: (id) => clk.clearT(id),
      console,
    };
    vm.runInNewContext(LISTEN_CORE_SRC, coreCtx, { filename: 'app/listen-core.js' });
    const C = coreCtx.module.exports;
    const router = C.makeSegmentRouter({
      now: () => clk.now(),
      setTimeout: (fn, ms) => clk.setT(fn, ms),
      clearTimeout: (id) => clk.clearT(id),
      call: async (prompt) => {
        const m = String(prompt.user || '').match(/(?:待处理文本：|Text to process:)\n([\s\S]*?)\n\n/);
        const buf = (m ? m[1] : '').trim();
        return JSON.stringify({ segments: [{ source: buf, translation: 'TR:' + buf }], remainder: '' });
      },
      emit: (list) => { for (const x of list) emitted.push(x.source); },
      fallback: (txt) => emitted.push(txt),
      onDiag: (kind, extra) => diags.push({ kind, extra }),
    });
    const locale = c.lang === 'th' ? 'th-TH' : 'en-US';
    router.feed(locale, c.prev, { t0: 0, t1: 2000, force: true });
    await clk.runTo(500);
    router.feed(locale, c.next, { t0: 2000, t1: 4000, force: true });
    await clk.runTo(500);
    await router.settle('end');
    router.dispose();

    const trimmed = diags.some((d) => d.kind === 'feed:trim-committed');
    const secondOut = emitted[1] || '';
    const stillContainsOverlap = secondOut.startsWith(c.expectedOverlap);
    const normStrippedThaiToneMark = c.lang === 'th' && ListenCore.normDupText(c.prev).indexOf('่') < 0 && c.prev.includes('่');

    results.push({
      id: c.id,
      lang: c.lang,
      prev: c.prev,
      next: c.next,
      emittedSecond: secondOut,
      trimmedByRouter: trimmed,
      overlapSurvived: stillContainsOverlap,
      normStrippedThaiCombiningMarks: normStrippedThaiToneMark,
    });
  }

  const thCases = results.filter((r) => r.lang === 'th');
  const enCase = results.find((r) => r.lang === 'en');
  const bugReproduced = thCases.every((r) => r.overlapSurvived && !r.trimmedByRouter) && Boolean(enCase && enCase.trimmedByRouter && !enCase.overlapSurvived);

  return {
    linkedIssue: 'BEL-366',
    enControlTrimmed: Boolean(enCase && enCase.trimmedByRouter),
    thaiOverlapsTrimmed: thCases.filter((r) => r.trimmedByRouter).length,
    thaiOverlapsTotal: thCases.length,
    prodBugReproduced: bugReproduced,
    rootCauseRef: bugReproduced
      ? 'app/listen-core.js:1990,2030-2038,2112-2130 — normDupText strips Unicode \\p{M} Thai tone/vowel marks, committedPrefixNormLen requires non-letter word boundaries on both sides, and alignTokens omits NOSPACE_SCRIPT (Thai), causing 0/2 space-less Thai overlaps to trim while EN control trims 1/1.'
      : null,
    cases: results,
  };
}

// ─── Scenario C (Offline): Low-Volume VAD/SilenceGate & Short Utterance Survival ───

async function runLowVolumeAndShortTurnOffline(corpusDir, manifest) {
  // 1. Evaluate ListenCore.silenceCheck() adaptive noise gate + native RMS fallback (vadLevel=0.012) on B4 WAV clips
  const wavAudits = [];
  if (corpusDir && manifest && Array.isArray(manifest.items)) {
    const b4Items = manifest.items.filter((it) => it.bucket === 'B4_vol58_lowlevel_vad_lid');
    for (const it of b4Items) {
      const wavPath = path.join(corpusDir, it.wavRel);
      if (!fs.existsSync(wavPath)) continue;
      const { samples, sampleRate } = CorpusBuilder.readWavFloat(wavPath);
      const frameN = Math.round(sampleRate * 0.256); // 256ms frames matching listen-model PROCESSOR_FRAMES=4096 @ 16kHz
      const s = ListenCore.newSession(0, 0.1, 'conv');
      let heardFrames = 0;
      let speechFrames = 0;
      let rms012SpeechHits = 0;
      let silencePauseTriggered = false;
      const intervals = Array.isArray(it.speechIntervals) ? it.speechIntervals : [];
      let totalFrames = Math.floor(samples.length / frameN);
      for (let f = 0; f < totalFrames; f++) {
        const tSec = (f * frameN) / sampleRate;
        const inSpeech = intervals.some((iv) => tSec >= iv.startSec && tSec <= iv.endSec);
        let acc = 0;
        const off = f * frameN;
        for (let j = 0; j < frameN; j++) {
          const v = samples[off + j];
          acc += v * v;
        }
        const rms = Math.sqrt(acc / frameN);
        const paused = ListenCore.silenceCheck(s, rms, Math.round(tSec * 1000));
        if (paused) silencePauseTriggered = true;
        if (inSpeech) {
          speechFrames++;
          if (rms >= ListenCore.noiseGate(s)) heardFrames++;
          if (rms > 0.012) rms012SpeechHits++;
        }
      }
      wavAudits.push({
        id: it.id,
        kind: it.kind,
        lang: it.lang,
        targetActiveDbfs: it.targetActiveDbfs,
        measuredActiveDbfs: it.activeRmsDbfs,
        heardAny: s.heardAny,
        adaptiveSilenceGateRecallPct: speechFrames ? round2((heardFrames / speechFrames) * 100) : null,
        prodRms012VadRecallPct: speechFrames ? round2((rms012SpeechHits / speechFrames) * 100) : null,
        falseSilencePause: silencePauseTriggered,
      });
    }
  }

  // 2. Short-utterance survival through real listen-model (makeFinalGate low-conf hold + segShortPiece shortForce)
  const shortCases = [
    { id: 'short-en-yes', locale: 'en-US', lang: 'en', text: 'Yes, please.', conf: 0.31, t0: 100, t1: 900 },
    { id: 'short-en-ok', locale: 'en-US', lang: 'en', text: 'Got it.', conf: 0.28, t0: 5000, t1: 5600 },
    { id: 'short-zh-ok', locale: 'zh-CN', lang: 'zh', text: '好的。', conf: 0.42, t0: 10000, t1: 10700 },
    { id: 'short-zh-thanks', locale: 'zh-CN', lang: 'zh', text: '谢谢。', conf: 0.35, t0: 15000, t1: 15650 },
    { id: 'short-en-punct-rescue', locale: 'en-US', lang: 'en', partial: 'Dr. Lee will call at 9 AM.', text: '......', conf: 0.12, t0: 20000, t1: 21400 },
  ];
  const box = await bootListenModel({
    myLang: 'zh',
    otherLang: 'en',
    autoSpeak: false,
    listenPass: async (prompt) => {
      const m = String(prompt.user || '').match(/(?:待处理文本：|Text to process:)\n([\s\S]*?)\n\n/);
      const sent = (m ? m[1] : '').trim();
      return JSON.stringify({ segments: [{ source: sent, translation: 'TR:' + sent }], remainder: '' });
    },
  });
  const shortResults = [];
  for (const sc of shortCases) {
    const before = box.M._debug().rows.length;
    box.emitLid(sc.lang, 0.94);
    if (sc.partial) {
      box.emitPartial(sc.locale, sc.partial, -1);
      await box.clk.runTo(100);
    }
    box.emitFinal({ locale: sc.locale, text: sc.text, conf: sc.conf, t0: sc.t0, t1: sc.t1, range_quality: 'exact' });
    // Advance enough for finalGate 1500ms hold + segRouter shortForce
    await box.clk.runTo(4000);
    const rows = box.M._debug().rows;
    const survived = rows.length === before + 1;
    const emittedRow = survived ? rows[rows.length - 1] : null;
    shortResults.push({
      id: sc.id,
      lang: sc.lang,
      inputText: sc.text,
      partialRescue: Boolean(sc.partial),
      conf: sc.conf,
      survived,
      emittedText: emittedRow ? emittedRow.text : null,
      emittedTranslation: emittedRow ? emittedRow.tr : null,
    });
  }
  box.M.end();
  await box.clk.runTo(500);

  return {
    wavAudits,
    shortUtteranceReplay: {
      total: shortResults.length,
      survived: shortResults.filter((r) => r.survived).length,
      survivalRatePct: round2((shortResults.filter((r) => r.survived).length / shortResults.length) * 100),
      cases: shortResults,
    },
  };
}

// ─── Scenario E3: 15-Minute Continuous Endurance (900s, 150 utterances) ──────

async function runEndurance15MinSuite() {
  const TOTAL_UTTERANCES = 150;
  const TARGET_DURATION_SEC = 900; // 15 minutes
  const STEP_MS = Math.floor((TARGET_DURATION_SEC * 1000) / TOTAL_UTTERANCES); // 6000 ms / turn

  const rssStartMb = round2(process.memoryUsage().rss / (1024 * 1024));
  const heapStartMb = round2(process.memoryUsage().heapUsed / (1024 * 1024));
  let rssPeakMb = rssStartMb;

  const sampleRss = () => {
    const r = round2(process.memoryUsage().rss / (1024 * 1024));
    if (r > rssPeakMb) rssPeakMb = r;
    return r;
  };

  let simulatedEchoInjected = 0;
  let simulatedCrosstalkInjected = 0;
  let simulatedPartialCollapseInjected = 0;
  let totalEmittedRowsObserved = 0;
  const seenRowIds = new Set();
  const seenSources = [];
  let badCutCount = 0;
  const firstHalfPassMs = [];
  const secondHalfPassMs = [];

  // 16 disjoint bilingual conversation topic pairs so Layer 3 spokenRecently (60s) never suppresses genuine turns
  const EN_TOPICS = [
    ['Mr. Smith reviewed the Oslo ferry manifest', ' at 9 a.m. for Dr. Lee.'],
    ['The botany lab cataloged alpine moss samples', ' near Zurich yesterday.'],
    ['Our acoustic engineer calibrated studio monitors', ' inside hallway four.'],
    ['Cargo pallets from Rotterdam cleared customs', ' before midnight Friday.'],
    ['Violinists rehearsed Brahms chamber sonatas', ' across the sunny courtyard.'],
    ['Solar microgrids stabilized coastal clinics', ' during monsoon squalls.'],
    ['Ceramic artisans glazed cobalt porcelain bowls', ' inside kiln number six.'],
    ['Astronomers spotted faint comet dust trails', ' above Atacama peaks.'],
  ];
  const ZH_TOPICS = [
    ['请核对北欧渡轮航班清单，', '明天上午准时通知港口调度员。'],
    ['植物标本馆已登记高山苔藓样本，', '并整理成双语目录归档保存。'],
    ['声学团队完成了录音棚监听音箱校准，', '低频混响指标全部达标。'],
    ['鹿特丹发出的冷链集装箱已通过海关，', '预计周五午夜前送达仓库。'],
    ['弦乐四重奏正在阳光庭院排练勃拉姆斯，', '今晚八点正式对外公演。'],
    ['沿海诊所的光伏微电网运行非常稳定，', '台风过境期间未出现断电。'],
    ['景德镇匠人给青花瓷碗施釉完毕，', '准备放进六号电窑高温烧制。'],
    ['天文台在高海拔沙漠观测到微弱彗尾，', '光学光谱数据已传回北京。'],
  ];
  const EN_TR_MAP = [
    '史密斯先生已核对奥斯陆渡轮清单并同步李博士。',
    '植物实验室昨天在苏黎世整理了高山苔藓标本。',
    '声学工程师已在四号走廊校准完监听音箱。',
    '鹿特丹货盘已在周五午夜前顺利清关放行。',
    '小提琴手在阳光庭院排练了勃拉姆斯奏鸣曲。',
    '季风期间太阳能微电网稳住了沿海诊所供电。',
    '陶瓷匠人在六号窑炉完成了钴蓝瓷碗施釉。',
    '天文学家在阿塔卡马峰顶观测到暗弱彗尘尾。',
  ];
  const ZH_TR_MAP = [
    'Please verify the Nordic ferry schedule and notify dispatch tomorrow.',
    'The herbarium archived alpine moss specimens in a bilingual catalog.',
    'The acoustics team finished calibrating studio monitors with clean reverb.',
    'Cold-chain containers from Rotterdam cleared customs ahead of midnight.',
    'The string quartet rehearsed Brahms outdoors before tonight concert.',
    'Coastal clinic solar microgrids stayed online throughout the typhoon.',
    'Ceramic craftsmen glazed blue porcelain bowls ready for kiln firing.',
    'Observatories captured faint comet spectra above the desert plateau.',
  ];

  let curTurnIdx = 0;
  const box = await bootListenModel({
    myLang: 'zh',
    otherLang: 'en',
    autoSpeak: true,
    onSpeak: (_text, _lang, entry, clk) => {
      // Simulate 350ms TTS playback cleanly
      const done = new Promise((res) => {
        clk.setT(() => { entry.doneAt = clk.now(); res(); }, 350);
      });
      return Promise.resolve({ ok: true, engine: 'bench_silent_tts', done });
    },
    listenPass: async (prompt, callIdx, _rec, clk) => {
      const m = String(prompt.user || '').match(/(?:待处理文本：|Text to process:)\n([\s\S]*?)\n\n/);
      const sent = (m ? m[1] : '').trim();
      const simMs = 420 + ((callIdx * 53) % 260);
      clk.advanceWall(simMs);
      const isEn = /[A-Za-z]{3,}/.test(sent);
      const slot = Math.floor((Math.max(1, curTurnIdx) - 1) / 2) % 8;
      const tr = isEn
        ? `${EN_TR_MAP[slot]}（第${curTurnIdx}段）`
        : `${ZH_TR_MAP[slot]} [Turn ${curTurnIdx}]`;
      return JSON.stringify({ segments: [{ source: sent, translation: tr }], remainder: '' });
    },
  });

  const wallT0 = Date.now();
  let audioCursorMs = 0;

  for (let i = 1; i <= TOTAL_UTTERANCES; i++) {
    curTurnIdx = i;
    const isEn = i % 2 === 1;
    const locale = isEn ? 'en-US' : 'zh-CN';
    const base = isEn ? 'en' : 'zh';
    const slot = Math.floor((i - 1) / 2) % 8;
    box.emitLid(base, 0.96);

    const fragA = isEn ? EN_TOPICS[slot][0] : ZH_TOPICS[slot][0];
    const fragB = isEn ? EN_TOPICS[slot][1] : ZH_TOPICS[slot][1];
    const expectedSrc = fragA + fragB;

    const t0 = audioCursorMs;
    const tMid = t0 + 1100;
    const t1 = t0 + 2300;
    if (isEn && i % 10 === 1) {
      simulatedPartialCollapseInjected++;
      box.emitPartial(locale, expectedSrc, -1);
      await box.clk.runTo(150);
      box.emitFinal({ locale, text: '......', conf: 0.14, t0, t1, range_quality: 'exact' });
    } else {
      box.emitPartial(locale, fragA, -1);
      box.emitFinal({ locale, text: fragA, conf: 0.94, t0, t1: tMid, range_quality: 'exact' });
      await box.clk.runTo(120);
      box.emitFinal({ locale, text: fragB, conf: 0.92, t0: tMid, t1, range_quality: 'exact' });
    }

    // Every 15th turn: inject a simultaneous cross-lane gibberish rival on the opposite recognizer
    if (i % 15 === 0) {
      simulatedCrosstalkInjected++;
      const oppLocale = isEn ? 'zh-CN' : 'en-US';
      const garbage = isEn ? 'Rugua Ting Cho' : 'Rugua Ting Xing Cho';
      box.emitFinal({ locale: oppLocale, text: garbage, conf: 0.55, t0, t1, range_quality: 'exact' });
    }

    // Wait for idle (1500ms) + MT (~550ms) + TTS playback (350ms) -> TTS finishes cleanly before echo check
    const spokenBefore = box.spokenJobs.length;
    await box.clk.runTo(2700);

    // Every 12th turn: inject a post-TTS acoustic echo (+200ms after TTS finished, inside ECHO_TAIL_MS=3000ms)
    if (i % 12 === 0 && box.spokenJobs.length > spokenBefore) {
      simulatedEchoInjected++;
      const lastSpoken = box.spokenJobs[box.spokenJobs.length - 1];
      const echoLocale = lastSpoken.lang === 'zh' ? 'zh-CN' : 'en-US';
      box.emitLid(lastSpoken.lang, 0.90);
      box.emitFinal({ locale: echoLocale, text: lastSpoken.text, conf: 0.88, t0: t1 + 300, t1: t1 + 1100, range_quality: 'exact' });
      await box.clk.runTo(300);
    }

    const elapsedTurn = 2700 + (isEn && i % 10 === 1 ? 150 : 120) + (i % 12 === 0 ? 300 : 0);
    await box.clk.runTo(Math.max(100, STEP_MS - elapsedTurn));
    audioCursorMs += STEP_MS;

    for (const r of box.M._debug().rows) {
      if (!seenRowIds.has(r.rid)) {
        seenRowIds.add(r.rid);
        totalEmittedRowsObserved++;
        seenSources.push(r.text);
        if (/\b(?:Mr|Dr|a\.m|p\.m)\.$/i.test(String(r.text || '').trim())) badCutCount++;
        const pMs = r.lat && typeof r.lat.pass === 'number' ? r.lat.pass : null;
        if (pMs != null) {
          if (i <= TOTAL_UTTERANCES / 2) firstHalfPassMs.push(pMs);
          else secondHalfPassMs.push(pMs);
        }
      }
    }
    if (i % 25 === 0) sampleRss();
  }

  // Verify session teardown & timer hygiene across end() -> leave() -> 31s drain
  const dbgBeforeEnd = box.M._debug();
  box.M.end();
  await box.clk.runTo(4000);
  const dbgAfterEnd = box.M._debug();
  const activeTimersAfterEnd4s = box.clk.activeTimerCount();

  box.M.leave();
  await box.clk.runTo(1000);
  const activeTimersAfterLeave1s = box.clk.activeTimerCount();

  await box.clk.runTo(31000);
  const timerStats = box.clk.stats();
  const rssEndMb = sampleRss();
  const heapEndMb = round2(process.memoryUsage().heapUsed / (1024 * 1024));
  const wallElapsedMs = Date.now() - wallT0;

  // Duplicate check across consecutive emitted rows
  let dupPairs = 0;
  for (let k = 1; k < seenSources.length; k++) {
    if (ListenCore.normDupText(seenSources[k]) === ListenCore.normDupText(seenSources[k - 1])) dupPairs++;
  }
  const droppedCount = Math.max(0, TOTAL_UTTERANCES - totalEmittedRowsObserved);
  const echoLeaked = Math.max(0, totalEmittedRowsObserved - TOTAL_UTTERANCES);
  const fallbackCount = (dbgBeforeEnd.seg && dbgBeforeEnd.seg.fallbacks) || 0;
  const p50First = quantile(firstHalfPassMs, 0.50);
  const p50Second = quantile(secondHalfPassMs, 0.50);

  return {
    status: droppedCount === 0 && dupPairs === 0 && badCutCount === 0 && echoLeaked === 0 && fallbackCount === 0 && timerStats.activeTimers === 0 ? 'pass' : 'warn',
    simulatedDurationSec: Math.round((timerStats.elapsedMs - 32000) / 1000),
    targetDurationSec: TARGET_DURATION_SEC,
    wallExecutionMs: wallElapsedMs,
    utterancesFed: TOTAL_UTTERANCES,
    rowsEmittedTotal: totalEmittedRowsObserved,
    rowsRetainedInUiBuffer: dbgBeforeEnd.rows.length,
    historyCapMax: 200,
    historyCapHeld: dbgBeforeEnd.rows.length <= 200,
    stressInjections: {
      partialCollapses: simulatedPartialCollapseInjected,
      dualLaneCrosstalkRivals: simulatedCrosstalkInjected,
      postTtsEchoes: simulatedEchoInjected,
    },
    engineeringRates: {
      dupCount: dupPairs,
      dupPct: round2((dupPairs / Math.max(1, seenSources.length - 1)) * 100),
      dropCount: droppedCount,
      dropPct: round2((droppedCount / TOTAL_UTTERANCES) * 100),
      badCutCount,
      badCutPct: round2((badCutCount / Math.max(1, totalEmittedRowsObserved)) * 100),
      fallbackCount,
      fallbackPct: round2((fallbackCount / Math.max(1, totalEmittedRowsObserved)) * 100),
      echoLeakedCount: echoLeaked,
      echoDroppedCount: dbgBeforeEnd.echoDropped,
    },
    latencyDrift: {
      firstHalfP50Ms: p50First,
      secondHalfP50Ms: p50Second,
      driftMs: (p50First != null && p50Second != null) ? (p50Second - p50First) : null,
    },
    resources: {
      rssStartMb,
      rssPeakMb,
      rssEndMb,
      rssGrowthMb: round2(rssEndMb - rssStartMb),
      heapStartMb,
      heapEndMb,
      heapGrowthMb: round2(heapEndMb - heapStartMb),
      activeTimersAfterEnd4s,
      activeTimersAfterLeave1s,
      leakedActiveTimersAfterEnd: timerStats.activeTimers,
      peakActiveTimers: timerStats.peakActiveTimers,
      totalTimersScheduled: timerStats.totalScheduled,
      totalTimersCleared: timerStats.totalCleared,
      segPhaseAfterEnd: dbgAfterEnd.seg ? dbgAfterEnd.seg.phase : null,
      segPendingBufsAfterEnd: dbgAfterEnd.seg ? (dbgAfterEnd.seg.bufs || []).reduce((s, b) => s + b.len, 0) : 0,
    },
  };
}

// ─── Live Helpers: Silent Apple SA, Cloud Thai ASR, BYOK MT, Dual Judge, Silent TTS ───

function runSaRealtimeBatch(corpusDir, manifestPath, ids, paceIds, dualIds) {
  if (process.platform !== 'darwin') {
    return { status: 'not-darwin', ok: false, fastResults: [], pacedResults: [], localeReadiness: {}, peakRssMb: null };
  }
  const cacheDir = path.join(os.tmpdir(), 'bm-r1-swift-mc');
  const binPath = path.join(os.tmpdir(), 'bm-r1-sa-realtime');
  const outPath = path.join(os.tmpdir(), 'bm-r1-sa-realtime-out.json');
  fs.mkdirSync(cacheDir, { recursive: true });
  try { fs.unlinkSync(outPath); } catch (_) {}

  const comp = spawnSync('swiftc', [
    '-O', '-module-cache-path', cacheDir,
    SA_REALTIME_SWIFT, '-o', binPath,
    '-framework', 'Speech', '-framework', 'AVFoundation', '-framework', 'CoreMedia',
  ], { encoding: 'utf8', timeout: 90000 });
  if (comp.status !== 0) {
    return { status: 'compile-failed', ok: false, error: String(comp.stderr || '').slice(0, 400), fastResults: [], pacedResults: [] };
  }
  const args = [
    '--manifest', manifestPath,
    '--corpus-dir', corpusDir,
    '--out', outPath,
    '--ids', ids.join(','),
  ];
  if (paceIds && paceIds.length) args.push('--pace-ids', paceIds.join(','));
  if (dualIds && dualIds.length) args.push('--dual-ids', dualIds.join(','));

  const run = spawnSync(binPath, args, { encoding: 'utf8', timeout: 300000 });
  if (run.status !== 0 || !fs.existsSync(outPath)) {
    return { status: 'run-failed', ok: false, exitCode: run.status, error: String(run.stderr || '').slice(0, 400), fastResults: [], pacedResults: [] };
  }
  return Object.assign({ status: 'measured' }, JSON.parse(fs.readFileSync(outPath, 'utf8')));
}

async function callCloudAsrFallback(engineId, keySlot, keys, item, wavPath, budget) {
  const cfg = STT_CFG.find((x) => x.id === engineId);
  if (!cfg) return { status: 'missing-config', hypothesis: '' };
  const apiKey = keys[keySlot];
  if (!apiKey) return { status: 'missing-key', hypothesis: '' };
  Byok.assertNotFreeCredit(apiKey, cfg.defaultEndpoint, cfg.id);
  const estUsd = (item.durationSec || 6) * (STT_LIST_PRICE_PER_SEC[engineId] || 0.000035);
  if (!budget.canAfford(estUsd)) return { status: 'budget-cap', hypothesis: '' };

  const audioBuf = fs.readFileSync(wavPath);
  const b64 = audioBuf.toString('base64');
  const dataUri = `data:audio/wav;base64,${b64}`;
  const req = RequestShape.build(cfg.type, {
    url: cfg.defaultEndpoint,
    apiKey,
    providerId: cfg.id,
    needsKey: cfg.needsKey,
    keyOwner: cfg.id,
    model: cfg.defaultModel,
    audioDataUri: dataUri,
    audioBase64: b64,
    audioMime: 'audio/wav',
    audioFormat: 'wav',
    language: item.lang === 'mixed' ? '' : item.lang,
  });
  if (req.error) return { status: 'preflight-error', error: req.error, hypothesis: '' };

  const t0 = Date.now();
  const payload = typeof req.body === 'string' ? JSON.parse(req.body) : req.body;
  const res = await Byok.postJsonWithRetry(cfg.defaultEndpoint, req.headers, payload, { timeoutMs: 45000, maxRetries: 2 });
  const wallMs = Date.now() - t0;
  if (!res.ok) return { status: 'http-error', http: res.status, wallMs, error: res.error, hypothesis: '' };
  const text = req.extract ? req.extract(res.json) : '';
  const costUsd = Math.round(estUsd * 1e7) / 1e7;
  budget.record('cloudAsrThai', costUsd);
  return {
    status: 'ok',
    engine: engineId,
    model: cfg.defaultModel,
    wallMs,
    hypothesis: String(text || '').trim(),
    costUsd,
    costSource: 'list-price-estimate',
  };
}

function buildMtRequestBody(route, prompt, budgetTokens = 1536) {
  const caps = paramsFor(route.url, route.model);
  const sysRole = caps.systemRole || 'system';
  const body = {
    model: route.model,
    messages: [
      { role: sysRole, content: prompt.system },
      { role: 'user', content: prompt.user },
    ],
  };
  if (caps.temperature === true) body.temperature = DEFAULT_TEMPERATURE;
  if (caps.budget === 'max_completion_tokens') body.max_completion_tokens = budgetTokens;
  else if (caps.budget === true) body.max_tokens = budgetTokens;
  if (caps.reasoning && typeof caps.reasoning === 'object') {
    for (const [k, v] of Object.entries(caps.reasoning)) body[k] = v;
  }
  return { body, caps };
}

async function callByokMtRoute(route, prompt, apiKey, budget, passOpts = {}) {
  Byok.assertNotFreeCredit(apiKey, route.url, route.provider);
  if (!budget.canAfford(0.0015)) {
    throw new Error('BUDGET_CAP_REACHED');
  }
  const budgetTokens = Number(passOpts.budget) > 0 ? Number(passOpts.budget) : 1536;
  const { body } = buildMtRequestBody(route, prompt, budgetTokens);
  const headers = {
    'Content-Type': 'application/json',
    Authorization: 'Bearer ' + apiKey,
  };
  const res = await Byok.postJsonWithRetry(route.url, headers, body, {
    timeoutMs: Number(passOpts.timeoutMs) > 0 ? Math.max(20000, Number(passOpts.timeoutMs)) : 35000,
    maxRetries: 2,
  });
  if (!res.ok) {
    const err = new Error(res.error || `HTTP ${res.status}`);
    err.status = res.status;
    err.ms = res.latencyMs;
    throw err;
  }
  const raw = stripThink(res.json && res.json.choices && res.json.choices[0] && res.json.choices[0].message && res.json.choices[0].message.content);
  const u = (res.json && res.json.usage) || {};
  const usage = {
    promptTokens: Number(u.prompt_tokens || 0),
    completionTokens: Number(u.completion_tokens || 0),
    reasoningTokens: Number((u.completion_tokens_details && u.completion_tokens_details.reasoning_tokens) || u.reasoning_tokens || 0),
    reportedCostUsd: typeof u.cost === 'number' && Number.isFinite(u.cost) ? u.cost : null,
  };
  const cost = estimateTokenCostUsd(route.model, usage);
  budget.record('mt', cost.costUsd, route.id);
  return { raw, latencyMs: res.latencyMs, usage, costUsd: cost.costUsd, costSource: cost.costSource };
}

// Execute a single utterance (either Gold text or real SA finals[]) through real production src/app/listen-model.js
async function runUtteranceThroughListenModel({
  route, apiKey, budget, myLang, otherLang, spokenLang, spokenLocale, finals,
}) {
  const nonEmptyFinals = (Array.isArray(finals) ? finals : []).filter((f) => f && String(f.text || '').trim().length > 0);
  if (!nonEmptyFinals.length) {
    return {
      ok: false,
      emptyAsr: true,
      routeId: route.id,
      segRoute: 'empty-asr',
      segDegraded: false,
      fallbackCount: 0,
      rowCount: 0,
      correctedSource: '',
      translation: '',
      latPassMs: null,
      apiCallCount: 0,
      promptTokens: 0,
      completionTokens: 0,
      reasoningTokens: 0,
      costUsd: 0,
    };
  }
  const callMeta = [];
  const box = await bootListenModel({
    myLang,
    otherLang,
    providerId: route.provider,
    modelName: route.model,
    baseUrl: route.url,
    flavor: route.flavor === 'china' ? 'china' : 'global',
    autoSpeak: false,
    listenPass: async (prompt, _n, rec, clk) => {
      const r = await callByokMtRoute(route, prompt, apiKey, budget, rec.passOpts);
      clk.advanceWall(r.latencyMs);
      callMeta.push(r);
      return r.raw;
    },
  });

  try {
    box.emitLid(spokenLang, 0.97);
    const list = nonEmptyFinals;
    for (let i = 0; i < list.length; i++) {
      const f = list[i];
      box.emitFinal({
        locale: f.locale || spokenLocale,
        text: f.text,
        conf: typeof f.conf === 'number' ? f.conf : 0.95,
        t0: typeof f.t0 === 'number' ? f.t0 : i * 1500,
        t1: typeof f.t1 === 'number' ? f.t1 : (i + 1) * 1500,
        range_quality: f.range_quality || 'exact',
      });
      await box.clk.runTo(50);
    }
    // Trigger idle flush + await live HTTP completion
    await box.clk.runTo(1800);
    await box.clk.waitIdle(25000, () => {
      const d = box.M._debug();
      return !d.seg.busy && d.rows.length > 0 && d.rows.every((r) => !r.trBusy);
    });
    // Force finalize any remainder via pause/stop settle if router held a remainder
    if (box.M._debug().seg && box.M._debug().seg.bufs && box.M._debug().seg.bufs.some((b) => b.len > 0)) {
      await box.clk.runTo(2000);
      await box.clk.waitIdle(20000, () => {
        const d = box.M._debug();
        return !d.seg.busy && d.rows.every((r) => !r.trBusy);
      });
    }
    const dbg = box.M._debug();
    const rows = dbg.rows || [];
    const targetLang = spokenLang === myLang ? otherLang : myLang;
    const sep = targetLang === 'en' ? ' ' : '';
    const srcSep = spokenLang === 'en' ? ' ' : '';
    const translation = rows.map((r) => r.tr || '').filter(Boolean).join(sep).trim();
    const correctedSource = rows.map((r) => r.text || '').filter(Boolean).join(srcSep).trim();
    const passLatencies = rows.map((r) => r.lat && typeof r.lat.pass === 'number' ? r.lat.pass : null).filter((v) => v != null && v > 0);
    const totalPromptTok = callMeta.reduce((s, c) => s + (c.usage ? c.usage.promptTokens : 0), 0);
    const totalCompTok = callMeta.reduce((s, c) => s + (c.usage ? c.usage.completionTokens : 0), 0);
    const totalReasonTok = callMeta.reduce((s, c) => s + (c.usage ? c.usage.reasoningTokens : 0), 0);
    const totalCostUsd = callMeta.reduce((s, c) => s + (c.costUsd || 0), 0);
    const apiLatMs = callMeta.reduce((s, c) => s + (c.latencyMs || 0), 0);

    box.M.end();
    await box.clk.runTo(500);

    return {
      ok: Boolean(translation),
      routeId: route.id,
      segRoute: dbg.seg ? dbg.seg.route : 'unknown',
      segDegraded: Boolean(dbg.seg && dbg.seg.degraded),
      fallbackCount: (dbg.seg && dbg.seg.fallbacks) || 0,
      rowCount: rows.length,
      correctedSource,
      translation,
      latPassMs: passLatencies.length ? Math.round(passLatencies.reduce((a, b) => a + b, 0)) : apiLatMs,
      apiCallCount: callMeta.length,
      promptTokens: totalPromptTok,
      completionTokens: totalCompTok,
      reasoningTokens: totalReasonTok,
      costUsd: round6(totalCostUsd),
    };
  } catch (e) {
    try { box.M.end(); } catch (_) {}
    return {
      ok: false,
      routeId: route.id,
      error: String((e && e.message) || e).slice(0, 220),
      translation: '',
      correctedSource: '',
      latPassMs: null,
      apiCallCount: callMeta.length,
      promptTokens: 0,
      completionTokens: 0,
      reasoningTokens: 0,
      costUsd: 0,
    };
  }
}

// Dual-lane bilingual turn-taking (b4-turn-en-zh-vol58) through real production listen-model.js
async function runDualLaneTurnStream({ route, apiKey, budget, saDualRow, manifestItem }) {
  const callMeta = [];
  const box = await bootListenModel({
    myLang: 'zh',
    otherLang: 'en',
    providerId: route.provider,
    modelName: route.model,
    baseUrl: route.url,
    flavor: route.flavor === 'china' ? 'china' : 'global',
    autoSpeak: false,
    listenPass: async (prompt, _n, rec, clk) => {
      const r = await callByokMtRoute(route, prompt, apiKey, budget, rec.passOpts);
      clk.advanceWall(r.latencyMs);
      callMeta.push(r);
      return r.raw;
    },
  });

  try {
    const intervals = manifestItem.speechIntervals || [];
    const finals = (saDualRow && Array.isArray(saDualRow.finals) ? saDualRow.finals : [])
      .slice()
      .sort((a, b) => (a.t0 - b.t0) || (a.t1 - b.t1));

    const lidForTime = (tMs) => {
      const sec = tMs / 1000;
      for (const iv of intervals) {
        if (sec >= iv.startSec - 0.5 && sec <= iv.endSec + 0.5) return iv.lang;
      }
      return '';
    };

    let lastT = 0;
    for (const f of finals) {
      const dt = Math.max(50, Math.min(2000, (f.t0 || 0) - lastT));
      await box.clk.runTo(dt);
      const mid = ((f.t0 || 0) + (f.t1 || 0)) / 2;
      const lid = lidForTime(mid);
      if (lid) box.emitLid(lid, 0.95);
      box.emitFinal({
        locale: f.locale,
        text: f.text,
        conf: f.conf,
        t0: f.t0,
        t1: f.t1,
        range_quality: f.range_quality || 'exact',
      });
      lastT = f.t1 || f.t0 || lastT;
    }
    await box.clk.runTo(2500);
    await box.clk.waitIdle(30000, () => {
      const d = box.M._debug();
      return !d.seg.busy && d.rows.every((r) => !r.trBusy);
    });
    const dbg = box.M._debug();
    const rows = (dbg.rows || []).map((r) => ({
      rid: r.rid,
      who: r.who,
      text: r.text,
      tr: r.tr,
      latPassMs: r.lat && typeof r.lat.pass === 'number' ? r.lat.pass : null,
    }));
    box.M.end();
    await box.clk.runTo(500);

    return {
      ok: rows.length > 0 && rows.every((r) => Boolean(r.tr)),
      expectedTurns: intervals.length,
      emittedRows: rows.length,
      enRows: rows.filter((r) => r.who === 'them').length,
      zhRows: rows.filter((r) => r.who === 'me').length,
      fallbackCount: (dbg.seg && dbg.seg.fallbacks) || 0,
      apiCallCount: callMeta.length,
      rows,
    };
  } catch (e) {
    try { box.M.end(); } catch (_) {}
    return { ok: false, error: String((e && e.message) || e).slice(0, 200), emittedRows: 0, rows: [] };
  }
}

// ─── Symmetric Dual Blind LLM Judge (unified-v1) ─────────────────────────────

function buildJudgePrompt(sourceLang, targetLang, authoritativeSource, candidateTranslation) {
  const srcLabel = LANG_DISPLAY[sourceLang] || sourceLang;
  const tgtLabel = LANG_DISPLAY[targetLang] || targetLang;
  return [
    'You are a bilingual translation reviewer. Judge whether the candidate translation delivers the meaning of the AUTHORITATIVE SOURCE.',
    'Answer only with JSON, no prose.',
    '',
    `AUTHORITATIVE SOURCE (${srcLabel}):`,
    authoritativeSource,
    '',
    `CANDIDATE TRANSLATION (${tgtLabel}):`,
    candidateTranslation,
    '',
    'Return exactly this JSON shape:',
    '{"schema":"belliedmonkey.llm-judge.mt.v1","dimensions":{'
      + ReproAgg.DIMS.map((d) => `"${d}":{"pass":true,"note":"short"}`).join(',')
      + '},"findings":[{"dimension":"meaning","sourceQuote":"...","targetQuote":"...","reason":"..."}]}',
    '',
    'Rules:',
    '- meaning: the authoritative message survives; no added or dropped proposition.',
    '- entities_numbers: names, places, brands and numbers from the authoritative source are preserved or correctly rendered.',
    '- negation: polarity of the authoritative source is preserved.',
    '- omission: nothing material from the authoritative source is left out.',
    '- hallucination: nothing is invented that the authoritative source does not support.',
    '- terminology: domain terms are translated consistently and sensibly.',
    '- fluency: the target reads naturally to a native reader.',
    '- A dimension passes only when you find no real defect in it. Formatting-only differences pass.',
    '- findings: at most 3, each quoting the exact source and target span. Empty array if all pass.',
    '- Do not judge style preference and do not compare against any reference translation.',
  ].join('\n');
}

function parseJudgeJson(raw) {
  const s = String(raw || '').trim().replace(/^```[a-z]*\s*/i, '').replace(/```\s*$/i, '');
  const a = s.indexOf('{');
  const b = s.lastIndexOf('}');
  if (a < 0 || b <= a) return null;
  let obj;
  try { obj = JSON.parse(s.slice(a, b + 1)); } catch (_) { return null; }
  if (!obj || typeof obj !== 'object' || !obj.dimensions || typeof obj.dimensions !== 'object') return null;
  for (const dim of ReproAgg.DIMS) {
    if (!obj.dimensions[dim] || typeof obj.dimensions[dim].pass !== 'boolean') return null;
  }
  return obj;
}

async function runDualJudgeBatch(records, orKey, budget, concurrency = 4) {
  Byok.assertNotFreeCredit(orKey, OPENROUTER_URL, 'openrouter');
  // Deduplicate exact (sourceLang, targetLang, authoritativeSource, candidateTranslation)
  const uniqueMap = new Map();
  for (const r of records) {
    if (!r.ok || !r.translation) continue;
    const dedupHash = sha256(`${r.sourceLang}|${r.targetLang}|${r.authoritativeSource}|${r.translation}`);
    r._judgeDedupSha256 = dedupHash;
    if (!uniqueMap.has(dedupHash)) {
      uniqueMap.set(dedupHash, {
        dedupHash,
        sourceLang: r.sourceLang,
        targetLang: r.targetLang,
        authoritativeSource: r.authoritativeSource,
        translation: r.translation,
      });
    }
  }
  const uniqueList = [...uniqueMap.values()];
  const tasks = [];
  for (const u of uniqueList) {
    for (const [judgeId, judgeModel] of Object.entries(JUDGE_MODELS)) {
      tasks.push({ ...u, judgeId, judgeModel });
    }
  }

  const verdictsByHash = new Map();
  await Byok.runPool(tasks, concurrency, async (t) => {
    if (!budget.canAfford(0.0006)) return;
    const prompt = buildJudgePrompt(t.sourceLang, t.targetLang, t.authoritativeSource, t.translation);
    const body = {
      model: t.judgeModel,
      temperature: 0,
      max_tokens: 700,
      messages: [{ role: 'user', content: prompt }],
    };
    const res = await Byok.postJsonWithRetry(
      OPENROUTER_URL,
      { 'Content-Type': 'application/json', Authorization: 'Bearer ' + orKey },
      body,
      { timeoutMs: 40000, maxRetries: 2 },
    );
    if (!res.ok) return;
    const raw = stripThink(res.json && res.json.choices && res.json.choices[0] && res.json.choices[0].message && res.json.choices[0].message.content);
    const parsed = parseJudgeJson(raw);
    const u = (res.json && res.json.usage) || {};
    const usage = {
      promptTokens: Number(u.prompt_tokens || 0),
      completionTokens: Number(u.completion_tokens || 0),
      reportedCostUsd: typeof u.cost === 'number' && Number.isFinite(u.cost) ? u.cost : null,
    };
    const cost = estimateTokenCostUsd(t.judgeModel, usage);
    budget.record('dualJudges', cost.costUsd);
    if (parsed) {
      if (!verdictsByHash.has(t.dedupHash)) verdictsByHash.set(t.dedupHash, {});
      verdictsByHash.get(t.dedupHash)[t.judgeId] = parsed;
    }
  });

  for (const r of records) {
    if (!r._judgeDedupSha256) continue;
    const judges = verdictsByHash.get(r._judgeDedupSha256) || {};
    const sample = ReproAgg.judgeSample(judges);
    r.judgeComplete = sample.complete;
    r.judgePass = sample.pass;
    r.judgeFailedDims = sample.failed;
  }

  return {
    uniqueTranslations: uniqueList.length,
    totalJudgeTasks: tasks.length,
    completedBothJudges: [...verdictsByHash.values()].filter((v) => v['judge-a'] && v['judge-b']).length,
  };
}

// ─── Live Silent TTS TTFA (On-Device AVSpeechSynthesizer + DashScope CN qwen3-tts-flash) ───

function runSilentAvSpeech(ttsItems) {
  if (process.platform !== 'darwin' || !ttsItems.length) {
    return { status: 'skipped-non-darwin', items: [], ttfaMs: summarizeLatency([]), totalMs: summarizeLatency([]) };
  }
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-r1-avspeech-'));
  const cacheDir = path.join(os.tmpdir(), 'bm-r1-swift-mc');
  const binPath = path.join(os.tmpdir(), 'bm-r1-macos-avspeech');
  fs.mkdirSync(cacheDir, { recursive: true });
  try {
    const comp = spawnSync('swiftc', ['-O', '-module-cache-path', cacheDir, AVSPEECH_SWIFT, '-o', binPath, '-framework', 'AVFoundation'], {
      encoding: 'utf8',
      timeout: 60000,
    });
    if (comp.status !== 0) {
      return { status: 'compile-failed', error: String(comp.stderr || '').slice(0, 300), items: [], ttfaMs: summarizeLatency([]) };
    }
    const manifestPath = path.join(tmpDir, 'manifest.tsv');
    const lines = ttsItems.map((it) => {
      const wavPath = path.join(tmpDir, `${it.id}.wav`);
      return `${it.id}\t${it.lang}\t\t${wavPath}\t${String(it.text || '').replace(/[\t\r\n]+/g, ' ')}`;
    });
    fs.writeFileSync(manifestPath, lines.join('\n') + '\n', 'utf8');
    const stdout = execFileSync(binPath, [manifestPath], { encoding: 'utf8', timeout: 180000 });
    const byId = new Map();
    for (const ln of stdout.split(/\r?\n/)) {
      const t = ln.trim();
      if (!t.startsWith('{')) continue;
      try {
        const obj = JSON.parse(t);
        if (obj.event === 'item' && obj.id) byId.set(obj.id, obj);
      } catch (_) {}
    }
    const rows = ttsItems.map((it) => {
      const r = byId.get(it.id) || { ok: false, error: 'missing_output' };
      return {
        id: it.id,
        lang: it.lang,
        chars: it.text.length,
        ok: Boolean(r.ok),
        voice: r.voice || null,
        ttfaMs: r.ttfaMs != null ? Math.round(r.ttfaMs) : null,
        totalMs: r.totalMs != null ? Math.round(r.totalMs) : null,
        durationSec: r.durationSec || null,
        ban23Pass: Boolean(r.ok && r.ttfaMs != null && r.ttfaMs <= 3000),
        costUsd: 0,
      };
    });
    const okRows = rows.filter((r) => r.ok);
    return {
      status: 'measured',
      engine: 'macos_avspeech',
      deployment: 'on-device-silent-file-callback',
      okCount: okRows.length,
      totalCount: rows.length,
      ban23PassPct: rows.length ? round2((rows.filter((r) => r.ban23Pass).length / rows.length) * 100) : 0,
      ttfaMs: summarizeLatency(okRows.map((r) => r.ttfaMs)),
      totalMs: summarizeLatency(okRows.map((r) => r.totalMs)),
      costUsd: 0,
      items: rows,
    };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function runSilentDashScopeTts(ttsItems, qwenCnKey, budget) {
  const url = 'https://dashscope.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation';
  Byok.assertNotFreeCredit(qwenCnKey, url, 'qwen');
  const voiceByLang = { zh: 'Cherry', en: 'Jennifer', ja: 'Ono Anna', th: 'Cherry' };
  const rows = [];
  for (const it of ttsItems) {
    const estCost = (it.text.length / 10000) * TTS_LIST_PRICE_PER_10K['qwen3-tts-flash'];
    if (!budget.canAfford(estCost)) break;
    const req = RequestShape.build('speech-dashscope', {
      url,
      apiKey: qwenCnKey,
      providerId: 'qwen_tts',
      needsKey: true,
      keyOwner: 'qwen_tts',
      model: 'qwen3-tts-flash',
      input: it.text,
      voice: voiceByLang[it.lang] || 'Cherry',
    });
    const t0 = Date.now();
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 35000);
      const res = await fetch(url, {
        method: 'POST',
        headers: req.headers,
        body: JSON.stringify(req.body),
        signal: ctrl.signal,
      });
      const apiMs = Date.now() - t0;
      const bodyText = await res.text();
      if (!res.ok) {
        clearTimeout(timer);
        rows.push({ id: it.id, lang: it.lang, chars: it.text.length, ok: false, status: res.status, apiMs, ttfaMs: null, totalMs: apiMs, error: bodyText.slice(0, 160), costUsd: 0 });
        continue;
      }
      const json = JSON.parse(bodyText);
      const audioUrl = req.audioUrlFrom ? req.audioUrlFrom(json) : (json && json.output && json.output.audio && json.output.audio.url);
      if (!audioUrl) {
        clearTimeout(timer);
        rows.push({ id: it.id, lang: it.lang, chars: it.text.length, ok: false, status: res.status, apiMs, ttfaMs: null, totalMs: apiMs, error: 'no_audio_url', costUsd: 0 });
        continue;
      }
      const mRes = await fetch(audioUrl, { signal: ctrl.signal });
      let ttfaMs = null;
      let bytes = 0;
      if (mRes.ok && mRes.body) {
        const reader = mRes.body.getReader();
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value && value.byteLength > 0) {
            if (ttfaMs == null) ttfaMs = Date.now() - t0;
            bytes += value.byteLength;
          }
        }
      }
      clearTimeout(timer);
      const totalMs = Date.now() - t0;
      const costUsd = Math.round(estCost * 1e7) / 1e7;
      budget.record('ttsDashscopeCn', costUsd);
      const ok = mRes.ok && bytes > 44;
      rows.push({
        id: it.id,
        lang: it.lang,
        chars: it.text.length,
        voice: voiceByLang[it.lang] || 'Cherry',
        ok,
        status: mRes.status,
        apiMs,
        ttfaMs: ttfaMs ?? totalMs,
        totalMs,
        bytes,
        ban23Pass: ok && (ttfaMs ?? totalMs) <= 3000,
        costUsd,
      });
    } catch (e) {
      rows.push({ id: it.id, lang: it.lang, chars: it.text.length, ok: false, ttfaMs: null, totalMs: Date.now() - t0, error: String((e && e.message) || e).slice(0, 160), costUsd: 0 });
    }
  }
  const okRows = rows.filter((r) => r.ok);
  return {
    status: 'measured',
    engine: 'dashscope_qwen3_tts_flash',
    model: 'qwen3-tts-flash',
    deployment: 'cloud-china-https',
    okCount: okRows.length,
    totalCount: rows.length,
    ban23PassPct: rows.length ? round2((rows.filter((r) => r.ban23Pass).length / rows.length) * 100) : 0,
    apiMs: summarizeLatency(okRows.map((r) => r.apiMs)),
    ttfaMs: summarizeLatency(okRows.map((r) => r.ttfaMs)),
    totalMs: summarizeLatency(okRows.map((r) => r.totalMs)),
    costUsd: round6(rows.reduce((s, r) => s + (r.costUsd || 0), 0)),
    items: rows,
  };
}

// ─── Latency Waterfall & Hourly Cost Math (Pure, Unit-Tested) ─────────────────

function computeLatencyWaterfall({ firstVisiblePaced, firstVisibleWordPaced, finalizePaced, mtPassByRoute, ttsAvSpeech, ttsDashscopeCn }) {
  const routes = {};
  for (const [routeId, passStats] of Object.entries(mtPassByRoute || {})) {
    const add = (a, b) => (typeof a === 'number' && typeof b === 'number' ? Math.round(a + b) : null);
    const avTtfa = ttsAvSpeech && ttsAvSpeech.ttfaMs ? ttsAvSpeech.ttfaMs : {};
    const cnTtfa = ttsDashscopeCn && ttsDashscopeCn.ttfaMs ? ttsDashscopeCn.ttfaMs : {};
    routes[routeId] = {
      latPassMs: passStats,
      e2eSpeechOnDeviceAvSpeechMs: {
        p50: add(passStats.p50, avTtfa.p50),
        p90: add(passStats.p90, avTtfa.p90),
        p99: add(passStats.p99, avTtfa.p99),
      },
      e2eSpeechDashScopeCnTtsMs: {
        p50: add(passStats.p50, cnTtfa.p50),
        p90: add(passStats.p90, cnTtfa.p90),
        p99: add(passStats.p99, cnTtfa.p99),
      },
      withSegIdleTriggerOnDeviceAvSpeechMs: {
        p50: add(add(passStats.p50, avTtfa.p50), ListenCore.SEG_IDLE_MS),
        p90: add(add(passStats.p90, avTtfa.p90), ListenCore.SEG_IDLE_MS),
      },
    };
  }
  return {
    clockOrigin: 'Monotonic uptimeNanoseconds for 16 kHz real-time paced SA; wall-clock ms for live BYOK MT & silent TTS file callbacks. Never claims screen-paint or physical speaker acoustic onset.',
    segIdleTriggerMs: ListenCore.SEG_IDLE_MS,
    firstVisibleFromWordOnsetPacedMs: firstVisibleWordPaced,
    firstVisibleFromAudioStartPacedMs: firstVisiblePaced,
    finalizePacedMs: finalizePaced,
    ttsTtfaOnDeviceAvSpeechMs: ttsAvSpeech ? ttsAvSpeech.ttfaMs : null,
    ttsTtfaDashScopeCnMs: ttsDashscopeCn ? ttsDashscopeCn.ttfaMs : null,
    byRoute: routes,
  };
}

function computeHourlyCostEstimates(mtRecordsByRoute) {
  // Standard conversational density: 180 turns/hr (1 turn / 20s) and dense 300 turns/hr (1 turn / 12s)
  const out = {};
  for (const [routeId, recs] of Object.entries(mtRecordsByRoute || {})) {
    const valid = recs.filter((r) => r.ok && r.apiCallCount > 0);
    if (!valid.length) continue;
    const avgCostPerTurn = valid.reduce((s, r) => s + (r.costUsd || 0), 0) / valid.length;
    const avgPromptTok = Math.round(valid.reduce((s, r) => s + (r.promptTokens || 0), 0) / valid.length);
    const avgCompTok = Math.round(valid.reduce((s, r) => s + (r.completionTokens || 0), 0) / valid.length);
    const avgTtsCharsPerTurn = Math.round(valid.reduce((s, r) => s + (r.translation ? r.translation.length : 0), 0) / valid.length);
    const cnTtsPerTurn = (avgTtsCharsPerTurn / 10000) * TTS_LIST_PRICE_PER_10K['qwen3-tts-flash'];
    out[routeId] = {
      sampleTurns: valid.length,
      avgPromptTokensPerTurn: avgPromptTok,
      avgCompletionTokensPerTurn: avgCompTok,
      avgTtsCharsPerTurn,
      avgMtCostPerTurnUsd: round6(avgCostPerTurn),
      onDeviceAsrAndTtsUsdPerHr180Turns: round6(avgCostPerTurn * 180),
      onDeviceAsrAndTtsUsdPerHr300Turns: round6(avgCostPerTurn * 300),
      onDeviceAsrPlusCnTtsUsdPerHr180Turns: round6((avgCostPerTurn + cnTtsPerTurn) * 180),
      onDeviceAsrPlusCnTtsUsdPerHr300Turns: round6((avgCostPerTurn + cnTtsPerTurn) * 300),
      cloudThaiAsrPlusMtPlusOnDeviceTtsUsdPerHr180Turns: round6(avgCostPerTurn * 180 + 0.126), // QwenCloud ASR ~$0.126/hr
    };
  }
  return out;
}

// ─── Stage Attribution Calculator (Pure, Unit-Tested) ────────────────────────

function computeStageAttribution(records, routes = MT_ROUTES) {
  const byRoute = {};
  for (const rt of routes) {
    const rRecs = records.filter((x) => x.routeId === rt.id && x.scenario === 'B_stage_attribution');
    const stageStats = (stage) => {
      const sub = rRecs.filter((x) => x.stage === stage);
      const judged = sub.filter((x) => x.judgeComplete);
      const passed = judged.filter((x) => x.judgePass === true);
      const entOk = sub.filter((x) => x.entityCheck && x.entityCheck.status === 'ok');
      const entNoFail = sub.filter((x) => x.entityCheck && x.entityCheck.status !== 'fail');
      const asrErrorful = judged.filter((x) => x.asrErrorCount > 0);
      const asrErrorfulRepaired = asrErrorful.filter((x) => x.judgePass === true);
      return {
        n: sub.length,
        judged: judged.length,
        judgePassCount: passed.length,
        judgePassPct: judged.length ? round2((passed.length / judged.length) * 100) : null,
        entityStrictOkPct: sub.length ? round2((entOk.length / sub.length) * 100) : null,
        entityNoFailPct: sub.length ? round2((entNoFail.length / sub.length) * 100) : null,
        asrErrorfulCount: asrErrorful.length,
        mtRepairRecoveryCount: asrErrorfulRepaired.length,
        mtRepairRecoveryPct: asrErrorful.length ? round2((asrErrorfulRepaired.length / asrErrorful.length) * 100) : null,
        latPassMs: summarizeLatency(sub.map((x) => x.latPassMs)),
      };
    };

    const gold = stageStats('gold');
    const asrClean = stageStats('asr_clean');
    const asrSnr20 = stageStats('asr_snr20');
    const asrSnr10 = stageStats('asr_snr10');
    const asrSnr5 = stageStats('asr_snr5');

    const allAsr = rRecs.filter((x) => x.stage !== 'gold' && x.judgeComplete);
    const allErr = allAsr.filter((x) => x.asrErrorCount > 0);
    const allRep = allErr.filter((x) => x.judgePass === true);

    const diff = (a, b) => (typeof a === 'number' && typeof b === 'number' ? round2(a - b) : null);

    // Per noise profile at SNR 5 dB
    const byProfileSnr5 = {};
    for (const prof of ['babble_cafe', 'road_car', 'room_reverb', 'music_bed']) {
      const sub = rRecs.filter((x) => x.stage === 'asr_snr5' && x.noiseProfile === prof && x.judgeComplete);
      byProfileSnr5[prof] = {
        n: sub.length,
        passCount: sub.filter((x) => x.judgePass === true).length,
        passPct: sub.length ? round2((sub.filter((x) => x.judgePass === true).length / sub.length) * 100) : null,
      };
    }

    byRoute[rt.id] = {
      label: rt.label,
      shortLabel: rt.shortLabel,
      flavor: rt.flavor,
      gold,
      asrClean,
      asrSnr20,
      asrSnr10,
      asrSnr5,
      upstreamAsrLossPp: {
        cleanVsGold: diff(gold.judgePassPct, asrClean.judgePassPct),
        snr20VsGold: diff(gold.judgePassPct, asrSnr20.judgePassPct),
        snr10VsGold: diff(gold.judgePassPct, asrSnr10.judgePassPct),
        snr5VsGold: diff(gold.judgePassPct, asrSnr5.judgePassPct),
        snr5VsClean: diff(asrClean.judgePassPct, asrSnr5.judgePassPct),
      },
      overallMtRepairOnErrorfulAsr: {
        errorfulCount: allErr.length,
        repairedPassCount: allRep.length,
        recoveryRatePct: allErr.length ? round2((allRep.length / allErr.length) * 100) : null,
      },
      byProfileSnr5,
    };
  }
  return byRoute;
}

// ─── Blind >=30-Item Bilingual Human-Review Worksheet Export ─────────────────

function buildHumanReviewSheet(records, targetCount = 36) {
  const eligible = records.filter((r) => r.ok && r.translation && r.authoritativeSource);
  // Deterministic stratified selection across routes, stages, and directions
  const sorted = eligible.slice().sort((a, b) => {
    const ha = parseInt(sha256(`bm-r1-human-v1:${a.routeId}:${a.stage}:${a.itemId}`).slice(0, 8), 16);
    const hb = parseInt(sha256(`bm-r1-human-v1:${b.routeId}:${b.stage}:${b.itemId}`).slice(0, 8), 16);
    return ha - hb;
  });
  const byBucket = new Map();
  for (const r of sorted) {
    const key = `${r.routeId}|${r.stage}`;
    if (!byBucket.has(key)) byBucket.set(key, []);
    byBucket.get(key).push(r);
  }
  const picked = [];
  const buckets = [...byBucket.keys()].sort();
  let round = 0;
  while (picked.length < targetCount) {
    let added = 0;
    for (const bk of buckets) {
      const list = byBucket.get(bk);
      if (round < list.length && picked.length < targetCount) {
        picked.push(list[round]);
        added++;
      }
    }
    if (!added) break;
    round++;
  }
  const blinded = picked
    .sort((a, b) => {
      const ha = parseInt(sha256(`bm-r1-blind-order:${a.itemId}:${a.routeId}:${a.stage}`).slice(0, 8), 16);
      const hb = parseInt(sha256(`bm-r1-blind-order:${b.itemId}:${b.routeId}:${b.stage}`).slice(0, 8), 16);
      return ha - hb;
    })
    .map((r, idx) => ({
      auditId: `R1-AUD-${String(idx + 1).padStart(2, '0')}`,
      direction: `${r.sourceLang}->${r.targetLang}`,
      authoritativeSource: r.authoritativeSource,
      candidateTranslation: r.translation,
      // Sealed mapping metadata (omitted from blinded markdown worksheet!)
      _sealed: {
        itemId: r.itemId,
        routeId: r.routeId,
        stage: r.stage,
        asrInputText: r.asrInputText || '',
        entityCheckStatus: r.entityCheck ? r.entityCheck.status : null,
        judgePass: r.judgePass,
      },
    }));

  const sealedMapping = blinded.map((x) => ({ auditId: x.auditId, ...x._sealed }));
  const sealedMappingSha256 = sha256(JSON.stringify(sealedMapping));

  const lines = [
    '# BM-Realtime R1 · Blind Bilingual Human-Review Worksheet (`semanticHumanReview = 0`)',
    '',
    `- **Experiment**: \`bm-bench-r1-listen-20261216\` (Linear \`BEL-396\`)`,
    `- **Items Ready for Audit**: **${blinded.length}** real E2E outputs (stratified across routes, Clean / 20 dB / 10 dB / 5 dB SNR, Gold vs. SA ASR, and \`zh↔en / zh↔ja / zh↔th\`)`,
    `- **Blinding**: Model route, ASR stage, noise level, and automated judge verdicts are stripped from this sheet. Sealed mapping SHA-256: \`${sealedMappingSha256}\``,
    `- **Honest Status**: \`semanticHumanReview = 0\` (unreviewed; no human score has been fabricated).`,
    '',
    '## Reviewer Scoring Instructions',
    '',
    'For each item below, judge ONLY whether the **Candidate Translation** accurately and fluently delivers the **Authoritative Source** (not style preference):',
    '- `Meaning` (Pass / Fail) · `Entities & Numbers` (Pass / Fail) · `Polarity / Negation` (Pass / Fail) · `No Omission / Hallucination` (Pass / Fail) · `Overall Usability` (1–5)',
    '',
    '---',
    '',
  ];

  for (const item of blinded) {
    lines.push(`### ${item.auditId} (\`${item.direction}\`)`);
    lines.push('');
    lines.push(`- **Authoritative Source**: ${item.authoritativeSource}`);
    lines.push(`- **Candidate Translation**: ${item.candidateTranslation}`);
    lines.push('- **Human Verdict**: `[ ] PASS  [ ] FAIL` | **Usability (1–5)**: `___` | **Notes**: `____________________`');
    lines.push('');
  }

  return {
    count: blinded.length,
    sealedMappingSha256,
    markdown: lines.join('\n'),
  };
}

// ─── Crisp 2-Panel SVG Chart Renderer (Zero Overlap, Deterministic) ──────────

function escXml(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function renderRealtimeChartSvg(result) {
  const W = 1120;
  const H = 624;
  const FONT = '-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif';
  const MONO = 'ui-monospace,SFMono-Regular,Menlo,monospace';
  const parts = [];

  parts.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="BelliedMonkey BM-Realtime R1 Full-Stack Latency Waterfall and Stage Attribution">`);
  parts.push(`<rect width="${W}" height="${H}" rx="14" fill="#161311" stroke="#2E2723" stroke-width="1.2"/>`);

  // Header badge & title
  parts.push(`<rect x="28" y="20" width="128" height="22" rx="11" fill="#2F1F16" stroke="#C67139" stroke-width="1"/>`);
  parts.push(`<text x="92" y="35" text-anchor="middle" fill="#E89B63" font-size="11" font-weight="700" font-family="${FONT}">BM-REALTIME R1</text>`);
  parts.push(`<text x="168" y="36" fill="#F4EFEA" font-size="17" font-weight="700" font-family="${FONT}">Full-Stack Live Listen: E2E Latency Waterfall &amp; Noise Stage Attribution</text>`);
  parts.push(`<text x="28" y="61" fill="#A89E96" font-size="11" font-family="${FONT}">Silent WAV → Apple SA (macOS 27) → real src/app/listen-model.js → live BYOK MT → silent TTS · compositeScore=null · semanticHumanReview=0 · Free Credit $0.00</text>`);

  const wf = result.latencyWaterfall || {};
  const byRoute = wf.byRoute || {};
  const avP50 = (wf.ttsTtfaOnDeviceAvSpeechMs && wf.ttsTtfaOnDeviceAvSpeechMs.p50) || 0;
  const cnP50 = (wf.ttsTtfaDashScopeCnMs && wf.ttsTtfaDashScopeCnMs.p50) || 0;
  const fvWordP50 = (wf.firstVisibleFromWordOnsetPacedMs && wf.firstVisibleFromWordOnsetPacedMs.p50) || 0;
  const fvWordP90 = (wf.firstVisibleFromWordOnsetPacedMs && wf.firstVisibleFromWordOnsetPacedMs.p90) || 0;
  const finP50 = (wf.finalizePacedMs && wf.finalizePacedMs.p50) || 0;
  const phys = result.physicalDeviceBaseline && result.physicalDeviceBaseline.metrics && result.physicalDeviceBaseline.metrics.latPassMs;

  // ── LEFT PANEL: Latency Waterfall (P50 & P90 exact match to JSON) ─────────
  const lx = 28, ly = 80, lw = 524, lh = 408;
  parts.push(`<rect x="${lx}" y="${ly}" width="${lw}" height="${lh}" rx="10" fill="#1C1815" stroke="#2B2420" stroke-width="1"/>`);
  parts.push(`<text x="${lx + 16}" y="${ly + 23}" fill="#F4EFEA" font-size="12.5" font-weight="700" font-family="${FONT}">E2E Speech Latency Waterfall: lat.pass + TTS TTFA (ms)</text>`);
  parts.push(`<text x="${lx + 16}" y="${ly + 39}" fill="#8E847C" font-size="9.8" font-family="${FONT}">16kHz paced SA finalize p50=${finP50}ms · lower ↓ better · P50 bar &amp; P90 right</text>`);

  const mtP50 = (id) => (byRoute[id] && byRoute[id].latPassMs && byRoute[id].latPassMs.p50) || 0;
  const e2eAv = (id) => (byRoute[id] && byRoute[id].e2eSpeechOnDeviceAvSpeechMs) || {};
  const e2eCn = (id) => (byRoute[id] && byRoute[id].e2eSpeechDashScopeCnTtsMs) || {};

  const bars = [
    {
      label: 'Apple SA 1st Volatile',
      sub: '16kHz paced word onset',
      segs: [{ ms: fvWordP50, color: '#38BDF8' }],
      totalP50: fvWordP50,
      p90: fvWordP90,
    },
    {
      label: 'DeepSeek v4 + AVSpeech',
      sub: 'Global/CN · $0 TTS',
      segs: [
        { ms: mtP50('deepseek-v4-flash'), color: '#4ADE80' },
        { ms: avP50, color: '#A78BFA' },
      ],
      totalP50: e2eAv('deepseek-v4-flash').p50 || (mtP50('deepseek-v4-flash') + avP50),
      p90: e2eAv('deepseek-v4-flash').p90 || 0,
    },
    {
      label: 'Qwen-Plus + AVSpeech',
      sub: 'China · $0 TTS',
      segs: [
        { ms: mtP50('dashscope-qwen-plus'), color: '#FB923C' },
        { ms: avP50, color: '#A78BFA' },
      ],
      totalP50: e2eAv('dashscope-qwen-plus').p50 || (mtP50('dashscope-qwen-plus') + avP50),
      p90: e2eAv('dashscope-qwen-plus').p90 || 0,
    },
    {
      label: 'Qwen3.7-Plus + AVSpeech',
      sub: 'Global · $0 TTS',
      segs: [
        { ms: mtP50('qwencloud-qwen3.7-plus'), color: '#FBBF24' },
        { ms: avP50, color: '#A78BFA' },
      ],
      totalP50: e2eAv('qwencloud-qwen3.7-plus').p50 || (mtP50('qwencloud-qwen3.7-plus') + avP50),
      p90: e2eAv('qwencloud-qwen3.7-plus').p90 || 0,
    },
    {
      label: 'Qwen-Plus + Qwen3-TTS',
      sub: 'China · Cloud TTS',
      segs: [
        { ms: mtP50('dashscope-qwen-plus'), color: '#FB923C' },
        { ms: cnP50, color: '#F472B6' },
      ],
      totalP50: e2eCn('dashscope-qwen-plus').p50 || (mtP50('dashscope-qwen-plus') + cnP50),
      p90: e2eCn('dashscope-qwen-plus').p90 || 0,
    },
    {
      label: 'iPhone Non-Diag Anchor',
      sub: 'BEL-20/350 lat.pass',
      segs: [{ ms: (phys && phys.p50) || 2644, color: '#94A3B8' }],
      totalP50: (phys && phys.p50) || 2644,
      p90: (phys && phys.p90) || 3269,
    },
  ];

  const maxBarMs = Math.max(4000, ...bars.map((b) => b.totalP50)) * 1.15;
  const chartX0 = lx + 164;
  const chartW = 244;
  const barTop = ly + 58;
  const rowPitch = 50;

  // Grid ticks
  const tickStep = maxBarMs > 5000 ? 2000 : 1000;
  for (let ms = 0; ms <= maxBarMs; ms += tickStep) {
    const gx = chartX0 + (ms / maxBarMs) * chartW;
    parts.push(`<line x1="${gx.toFixed(1)}" y1="${barTop - 6}" x2="${gx.toFixed(1)}" y2="${barTop + bars.length * rowPitch - 8}" stroke="#26211E" stroke-width="1"/>`);
    parts.push(`<text x="${gx.toFixed(1)}" y="${barTop + bars.length * rowPitch + 8}" text-anchor="middle" fill="#8E847C" font-size="9.5" font-family="${MONO}">${ms}ms</text>`);
  }

  bars.forEach((b, idx) => {
    const y = barTop + idx * rowPitch;
    parts.push(`<text x="${chartX0 - 10}" y="${y + 13}" text-anchor="end" fill="#F4EFEA" font-size="10.5" font-weight="600" font-family="${FONT}">${escXml(b.label)}</text>`);
    parts.push(`<text x="${chartX0 - 10}" y="${y + 26}" text-anchor="end" fill="#8E847C" font-size="9" font-family="${FONT}">${escXml(b.sub)}</text>`);
    parts.push(`<rect x="${chartX0}" y="${y + 3}" width="${chartW}" height="22" rx="4" fill="#231E1B"/>`);
    let cx = chartX0;
    for (const seg of b.segs) {
      const sw = Math.max(seg.ms > 0 ? 3 : 0, (seg.ms / maxBarMs) * chartW);
      if (sw > 0) {
        parts.push(`<rect x="${cx.toFixed(1)}" y="${y + 3}" width="${sw.toFixed(1)}" height="22" rx="3" fill="${seg.color}"/>`);
        cx += sw;
      }
    }
    const rightX = chartX0 + chartW + 10;
    parts.push(`<text x="${rightX}" y="${y + 13}" fill="#EFE8E2" font-size="10" font-weight="700" font-family="${MONO}">${b.totalP50}ms</text>`);
    parts.push(`<text x="${rightX}" y="${y + 26}" fill="#8E847C" font-size="9" font-family="${MONO}">p90 ${b.p90 || '—'}ms</text>`);
  });

  // Legend inside left panel bottom (optically balanced widths)
  const legY = ly + lh - 18;
  const legItems = [
    { c: '#38BDF8', t: 'SA 1st Vol', w: 80 },
    { c: '#4ADE80', t: 'DeepSeek', w: 78 },
    { c: '#FB923C', t: 'Qwen+ CN', w: 82 },
    { c: '#FBBF24', t: 'Qwen3.7+', w: 78 },
    { c: '#A78BFA', t: 'AVSpeech', w: 80 },
    { c: '#F472B6', t: 'Qwen3-TTS', w: 84 },
  ];
  let legX = lx + 16;
  for (const li of legItems) {
    parts.push(`<rect x="${legX}" y="${legY - 8}" width="9" height="9" rx="2" fill="${li.c}"/>`);
    parts.push(`<text x="${legX + 13}" y="${legY}" fill="#A89E96" font-size="9" font-family="${FONT}">${escXml(li.t)}</text>`);
    legX += li.w;
  }

  // ── RIGHT PANEL: Stage Attribution (Gold → Clean SA → 20 dB → 10 dB → 5 dB) ──
  const rx = 568, ry = 80, rw = 524, rh = 408;
  parts.push(`<rect x="${rx}" y="${ry}" width="${rw}" height="${rh}" rx="10" fill="#1C1815" stroke="#2B2420" stroke-width="1"/>`);
  parts.push(`<text x="${rx + 16}" y="${ry + 23}" fill="#F4EFEA" font-size="12.5" font-weight="700" font-family="${FONT}">Stage Attribution: Dual-Judge Pass % (Gold → 5 dB)</text>`);
  parts.push(`<text x="${rx + 16}" y="${ry + 39}" fill="#8E847C" font-size="9.8" font-family="${FONT}">8 paired FLEURS anchors · real SA → listen-model.js → BYOK MT (higher ↑ better)</text>`);

  const px0 = rx + 50;
  const py0 = ry + 62;
  const pw = 316;
  const ph = 266;
  const xLabels = ['Gold Text', 'SA Clean', 'SNR 20 dB', 'SNR 10 dB', 'SNR 5 dB'];
  const stageKeys = ['gold', 'asrClean', 'asrSnr20', 'asrSnr10', 'asrSnr5'];

  // Y grid 0..100%
  for (let pct = 0; pct <= 100; pct += 25) {
    const gy = py0 + ph - (pct / 100) * ph;
    parts.push(`<line x1="${px0}" y1="${gy.toFixed(1)}" x2="${px0 + pw}" y2="${gy.toFixed(1)}" stroke="#26211E" stroke-width="1"/>`);
    parts.push(`<text x="${px0 - 8}" y="${(gy + 3.5).toFixed(1)}" text-anchor="end" fill="#8E847C" font-size="9.5" font-family="${MONO}">${pct}%</text>`);
  }
  const xCoords = xLabels.map((_, i) => px0 + (i / (xLabels.length - 1)) * pw);
  xLabels.forEach((lbl, i) => {
    const gx = xCoords[i];
    parts.push(`<line x1="${gx.toFixed(1)}" y1="${py0}" x2="${gx.toFixed(1)}" y2="${py0 + ph}" stroke="#241F1C" stroke-width="1"/>`);
    parts.push(`<text x="${gx.toFixed(1)}" y="${py0 + ph + 18}" text-anchor="middle" fill="#A89E96" font-size="9.5" font-family="${MONO}">${lbl}</text>`);
  });
  parts.push(`<rect x="${px0}" y="${py0}" width="${pw}" height="${ph}" fill="none" stroke="#3A312C" stroke-width="1"/>`);

  const routeStyles = [
    { id: 'deepseek-v4-flash', name: 'DeepSeek v4', short: 'DeepSeek v4', color: '#4ADE80', dash: '' },
    { id: 'qwencloud-qwen3.7-plus', name: 'Qwen3.7-Plus', short: 'Qwen3.7+', color: '#FBBF24', dash: '6,3' },
    { id: 'dashscope-qwen-plus', name: 'Qwen-Plus CN', short: 'Qwen+ CN', color: '#FB923C', dash: '3,3' },
  ];

  const saAttr = result.stageAttribution || {};
  const endLabels = [];
  for (const rs of routeStyles) {
    const st = saAttr[rs.id];
    if (!st) continue;
    const pts = [];
    for (let i = 0; i < stageKeys.length; i++) {
      const val = st[stageKeys[i]] && typeof st[stageKeys[i]].judgePassPct === 'number' ? st[stageKeys[i]].judgePassPct : null;
      if (val == null) continue;
      const x = xCoords[i];
      const y = py0 + ph - (val / 100) * ph;
      pts.push({ x, y, val });
    }
    if (pts.length >= 2) {
      const d = pts.map((p, idx) => `${idx === 0 ? 'M' : 'L'}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
      parts.push(`<path d="${d}" fill="none" stroke="${rs.color}" stroke-width="2.4"${rs.dash ? ` stroke-dasharray="${rs.dash}"` : ''}/>`);
      for (const p of pts) {
        parts.push(`<circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="3.6" fill="${rs.color}" stroke="#161311" stroke-width="1.2"/>`);
      }
      const last = pts[pts.length - 1];
      endLabels.push({ name: rs.name, color: rs.color, rawY: last.y, val: last.val });
    }
  }

  // Spread right-hand end labels cleanly so they NEVER overlap!
  endLabels.sort((a, b) => a.rawY - b.rawY);
  const minGap = 32;
  for (let i = 0; i < endLabels.length; i++) {
    let y = Math.max(py0 + 12, Math.min(py0 + ph - 14, endLabels[i].rawY));
    if (i > 0 && y < endLabels[i - 1].placedY + minGap) {
      y = endLabels[i - 1].placedY + minGap;
    }
    endLabels[i].placedY = y;
  }
  const lblX = px0 + pw + 14;
  for (const el of endLabels) {
    parts.push(`<line x1="${(px0 + pw + 3).toFixed(1)}" y1="${el.rawY.toFixed(1)}" x2="${(lblX - 4).toFixed(1)}" y2="${el.placedY.toFixed(1)}" stroke="${el.color}" stroke-width="1" opacity="0.75"/>`);
    parts.push(`<text x="${lblX}" y="${(el.placedY - 2).toFixed(1)}" fill="${el.color}" font-size="9.5" font-weight="700" font-family="${FONT}">${escXml(el.name)}</text>`);
    parts.push(`<text x="${lblX}" y="${(el.placedY + 10).toFixed(1)}" fill="#EFE8E2" font-size="9.5" font-weight="600" font-family="${MONO}">5dB ${el.val.toFixed(1)}%</text>`);
  }

  // Right panel bottom legend note (compact so it never overflows right border)
  const repParts = routeStyles.map((rs) => {
    const st = saAttr[rs.id];
    const rec = st && st.overallMtRepairOnErrorfulAsr ? st.overallMtRepairOnErrorfulAsr.recoveryRatePct : null;
    return `${rs.short}: ${rec != null ? rec.toFixed(1) + '%' : '—'}`;
  });
  parts.push(`<text x="${rx + 16}" y="${ry + rh - 18}" fill="#A89E96" font-size="9.5" font-family="${FONT}">MT Repair on Errorful SA → ${escXml(repParts.join('  ·  '))}</text>`);

  // ── BOTTOM SUMMARY STRIP (4 Key Engineering Gate Cards) ───────────────────
  const sy = 504;
  const sh = 96;
  const cardW = 256;
  const gap = 13;
  const eg = result.scenarioD_echoGate || {};
  const endu = result.scenarioE_endurance || {};
  const swEmit = (result.scenarioE_swiftEmitGate && result.scenarioE_swiftEmitGate.passed) || 0;
  const swEmitTot = (result.scenarioE_swiftEmitGate && result.scenarioE_swiftEmitGate.total) || 0;
  const cards = [
    {
      k: '4-LAYER ECHO GATE (SCENARIO D)',
      v: `${eg.echoLeakRatePct != null ? eg.echoLeakRatePct.toFixed(2) : '0.00'}% Leak`,
      s: `${eg.passedCount || 0}/${eg.totalChecks || 0} checks · PIT-51 Thai · PIT-52 3s`,
      c: '#4ADE80',
    },
    {
      k: 'SWIFT EMITGATE + 15-MIN ENDURANCE',
      v: `${swEmit}/${swEmitTot} Swift · 0 Leak`,
      s: `150 turns / 900s · dup ${endu.engineeringRates ? endu.engineeringRates.dupPct : 0}% · RSS ${endu.resources ? endu.resources.rssPeakMb : '—'} MB`,
      c: '#38BDF8',
    },
    {
      k: 'BYOK SPEND & HOURLY ESTIMATE',
      v: `$${(result.costUsd != null ? result.costUsd : 0).toFixed(4)} / $0.30 Cap`,
      s: `Free credit $0.00 · ~$${((result.hourlyCostUsd && result.hourlyCostUsd['deepseek-v4-flash'] && result.hourlyCostUsd['deepseek-v4-flash'].onDeviceAsrAndTtsUsdPerHr180Turns) || 0).toFixed(3)}/hr (180 turns)`,
      c: '#FBBF24',
    },
    {
      k: 'PROD BUGS & HONEST PROVENANCE',
      v: `${(result.productionBugsUncovered || []).length} Prod Gap(s) Logged`,
      s: `BEL-366 Thai peel blind · humanReview=0`,
      c: '#F472B6',
    },
  ];
  cards.forEach((cd, i) => {
    const cx = 28 + i * (cardW + gap);
    parts.push(`<rect x="${cx}" y="${sy}" width="${cardW}" height="${sh}" rx="10" fill="#1C1815" stroke="#2B2420" stroke-width="1"/>`);
    parts.push(`<text x="${cx + 14}" y="${sy + 24}" fill="#8E847C" font-size="9.5" font-weight="700" font-family="${FONT}">${escXml(cd.k)}</text>`);
    parts.push(`<text x="${cx + 14}" y="${sy + 54}" fill="${cd.c}" font-size="16" font-weight="700" font-family="${MONO}">${escXml(cd.v)}</text>`);
    parts.push(`<text x="${cx + 14}" y="${sy + 78}" fill="#A89E96" font-size="9.5" font-family="${FONT}">${escXml(cd.s)}</text>`);
  });

  parts.push('</svg>');
  return parts.join('\n') + '\n';
}

// ─── CLI Dry-Run, Offline, and Full Live Run Orchestrators ───────────────────

function dryRunPlan(opts = {}) {
  const capUsd = typeof opts.capUsd === 'number' && opts.capUsd > 0 ? opts.capUsd : DEFAULT_CAP_USD;
  const dsSpec = JSON.parse(fs.readFileSync(DATASET_SPEC_PATH, 'utf8'));
  return {
    ok: true,
    mode: 'dry-run',
    schema: 'belliedmonkey.bm-bench-realtime-listen.v1',
    suite: 'BM-Realtime',
    subSuite: 'R1_fullStackListen',
    linear: 'BEL-396',
    silentExecution: true,
    freeCreditSpendUsd: 0,
    budgetCapUsd: capUsd,
    estimatedCostUsd: 0.145,
    datasetId: dsSpec.id || 'model-asr-public-v1',
    mtRoutes: MT_ROUTES.map((r) => ({ id: r.id, provider: r.provider, model: r.model, flavor: r.flavor })),
    scenarios: {
      A_cleanBilingualTurns: { zhEnHuman: SCENARIO_A_ZH_EN_IDS.length, zhJa: 4, zhThCloudFallback: 4 },
      B_gradedNoiseLadder: { pairedAnchors: SCENARIO_B_CLEAN_ANCHORS.length, snrRungsDb: [20, 10, 5], noisyClips: 24 },
      C_lowVolumeVol58AndShort: { bucket4Clips: SCENARIO_C_IDS.length, shortUtteranceCases: 5 },
      D_echoGate4LayerStress: { layers: 4, checks: 6, costUsd: 0 },
      E_swiftEmitGateAndEndurance15m: { swiftSuites: 2, simulatedDurationSec: 900, utterances: 150, costUsd: 0 },
    },
    ttsChannels: ['macos_avspeech ($0 silent file callback)', 'dashscope_qwen3_tts_flash (CN BYOK)'],
    dualJudges: Object.values(JUDGE_MODELS),
    physicalDeviceBaseline: PHYSICAL_DEVICE_BASELINE.id,
  };
}

async function runOfflineSuite(opts = {}) {
  const corpusDir = opts.corpusDir || (fs.existsSync(DEFAULT_CORPUS_DIR) ? DEFAULT_CORPUS_DIR : null);
  let manifest = null;
  if (corpusDir && fs.existsSync(path.join(corpusDir, 'MANIFEST.json'))) {
    manifest = JSON.parse(fs.readFileSync(path.join(corpusDir, 'MANIFEST.json'), 'utf8'));
  }
  const swiftEmitGate = runSwiftEmitGateSuite();
  const swiftLidPolicy = runSwiftLidPolicySuite();
  const echoGate = await runEchoGateStressSuite();
  const thaiOverlap = await runThaiOverlapCheck();
  const lowVolOffline = await runLowVolumeAndShortTurnOffline(corpusDir, manifest);
  const endurance = await runEndurance15MinSuite();
  return {
    ok: true,
    mode: 'offline',
    costUsd: 0,
    freeCreditSpendUsd: 0,
    swiftEmitGate,
    swiftLidPolicy,
    echoGate,
    thaiOverlap,
    lowVolOffline,
    endurance,
  };
}

async function runFullLiveBenchmark(opts = {}) {
  const capUsd = typeof opts.capUsd === 'number' && opts.capUsd > 0 ? opts.capUsd : DEFAULT_CAP_USD;
  const corpusDir = opts.corpusDir || process.env.BM_ASR_CORPUS_DIR || DEFAULT_CORPUS_DIR;
  const manifestPath = path.join(corpusDir, 'MANIFEST.json');
  if (!fs.existsSync(manifestPath)) {
    throw new Error(`Shared Wave 1 corpus MANIFEST.json not found at ${corpusDir}. Pass --corpus <dir>.`);
  }
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const itemById = new Map(manifest.items.map((it) => [it.id, it]));
  const keys = Byok.loadKeysFromDisk(ROOT);
  const budget = createBudgetTracker(capUsd);

  console.log(`[BM-Realtime R1] Starting 100% SILENT full-stack benchmark | cap=$${capUsd.toFixed(2)} | freeCredit=$0.00`);

  // 1. Offline deterministic & native Swift gates ($0)
  console.log('[1/7] Running Swift MTDeviceEmitGate, Swift MTLidPolicy, 4-Layer Echo-Gate, Thai BEL-366 check & 15-min Endurance ($0)...');
  const offline = await runOfflineSuite({ corpusDir });
  console.log(`      Swift EmitGate: ${offline.swiftEmitGate.passed}/${offline.swiftEmitGate.total} | Swift LID: ${offline.swiftLidPolicy.passed}/${offline.swiftLidPolicy.total} | EchoGate: ${offline.echoGate.passedCount}/${offline.echoGate.totalChecks} (${offline.echoGate.echoLeakRatePct}% leak) | Endurance: ${offline.endurance.rowsEmittedTotal}/${offline.endurance.utterancesFed} rows, ${offline.endurance.resources.leakedActiveTimersAfterEnd} leaked timers`);

  // 2. Silent Apple on-device SpeechAnalyzer (fast batch + 16 kHz real-time paced + dual-lane bilingual turns)
  const b3NoisyIds = manifest.items.filter((x) => x.bucket === 'B3_snr_noise_ladder').map((x) => x.id);
  const allSaIds = [...new Set([
    ...SCENARIO_A_ZH_EN_IDS,
    ...SCENARIO_A_JA_IDS,
    ...SCENARIO_A_TH_IDS,
    ...b3NoisyIds,
    ...SCENARIO_C_IDS,
  ])];
  console.log(`[2/7] Running SILENT Apple SpeechAnalyzer on ${allSaIds.length} clips + 16kHz real-time pacing on ${SCENARIO_B_CLEAN_ANCHORS.length} real-human anchors...`);
  const saRun = runSaRealtimeBatch(corpusDir, manifestPath, allSaIds, SCENARIO_B_CLEAN_ANCHORS, ['b4-turn-en-zh-vol58']);
  if (!saRun.ok) {
    throw new Error(`Silent SpeechAnalyzer harness failed: ${saRun.error || saRun.status}`);
  }
  const saFastById = new Map((saRun.fastResults || []).map((r) => [r.id, r]));
  const saPacedById = new Map((saRun.pacedResults || []).map((r) => [r.id, r]));
  const firstVisibleWordStats = summarizeLatency((saRun.pacedResults || []).map((r) => r.firstVisibleFromWordMs));
  const firstVisibleAudioStats = summarizeLatency((saRun.pacedResults || []).map((r) => r.firstVisiblePacedMs));
  const finalizePacedStats = summarizeLatency((saRun.pacedResults || []).map((r) => r.finalizePacedMs));
  console.log(`      SA Paced 16kHz firstVisible (word onset): p50=${firstVisibleWordStats.p50}ms p90=${firstVisibleWordStats.p90}ms | finalize: p50=${finalizePacedStats.p50}ms | peakRSS=${saRun.peakRssMb} MB`);

  // 3. Live Cloud BYOK ASR fallback for Thai (honestly covering Apple SA unsupported th-TH)
  console.log('[3/7] Running live Cloud BYOK ASR fallback for Thai (qwencloud_asr Global + qwen_asr CN)...');
  const thaiAsrFallback = {};
  for (const tid of ['b1-th-01', 'b1-th-02', 'b4-vol58-th-01']) {
    const it = itemById.get(tid);
    const wavPath = path.join(corpusDir, it.wavRel);
    const g = await callCloudAsrFallback('qwencloud_asr', 'key_chat_qwencloud_global', keys, it, wavPath, budget);
    const c = await callCloudAsrFallback('qwen_asr', 'key_chat_qwen_china', keys, it, wavPath, budget);
    const gScore = g.status === 'ok' ? ModelAsr.scoreUtterance(it, g.hypothesis) : null;
    const cScore = c.status === 'ok' ? ModelAsr.scoreUtterance(it, c.hypothesis) : null;
    thaiAsrFallback[tid] = {
      itemId: tid,
      reference: it.raw,
      qwencloud_asr: { ...g, cerPct: scoreRatePct(gScore), errors: gScore ? gScore.errors : null },
      qwen_asr: { ...c, cerPct: scoreRatePct(cScore), errors: cScore ? cScore.errors : null },
    };
  }

  // 4. Full-Stack Live E2E Cascade through real production src/app/listen-model.js across 3 BYOK MT routes
  console.log('[4/7] Driving real src/app/listen-model.js across 3 live BYOK MT routes (Gold vs SA Clean/20/10/5 dB + JA/TH/vol58)...');
  const allE2eRecords = [];

  const runEvalJob = async ({ scenario, stage, route, itemId, sourceLang, targetLang, authoritativeSource, asrInputText, finals, asrErrors, asrLen, asrRatePct, noiseProfile, snrDb, audioOrigin }) => {
    const apiKey = keys[route.keySlot];
    if (!apiKey) return null;
    const myLang = sourceLang === 'zh' ? 'zh' : targetLang;
    const otherLang = sourceLang === 'zh' ? targetLang : sourceLang;
    const spokenLocale = ListenCore.toLocale(sourceLang);
    const res = await runUtteranceThroughListenModel({
      route,
      apiKey,
      budget,
      myLang,
      otherLang,
      spokenLang: sourceLang,
      spokenLocale,
      finals,
    });
    const ent = res.ok
      ? EntityCheck.checkPair({ source: authoritativeSource, translation: res.translation, targetLang })
      : (res.emptyAsr ? { status: 'fail', missingNumbers: [], missingTerms: ['empty_asr'] } : null);
    const rec = {
      scenario,
      stage,
      routeId: route.id,
      itemId,
      sourceLang,
      targetLang,
      audioOrigin: audioOrigin || 'fleurs-public',
      noiseProfile: noiseProfile || 'clean',
      snrDb: snrDb != null ? snrDb : null,
      authoritativeSource,
      asrInputText,
      asrErrorCount: asrErrors || 0,
      asrLength: asrLen || 0,
      asrRatePct: asrRatePct != null ? asrRatePct : 0,
      ...res,
      entityCheck: ent ? { status: ent.status, missingNumbers: ent.missingNumbers, missingTerms: ent.missingTerms } : null,
      judgeComplete: Boolean(res.emptyAsr),
      judgePass: res.emptyAsr ? false : null,
      judgeFailedDims: res.emptyAsr ? { meaning: 'empty_asr_drop', omission: 'empty_asr_drop' } : {},
    };
    allE2eRecords.push(rec);
    return rec;
  };

  // Build ordered job list per route and run with mild concurrency=2 to avoid rate limits
  const jobSpecs = [];

  // Scenario B Stage Attribution + Scenario A zh<->en (all 3 routes)
  for (const route of MT_ROUTES) {
    // Gold + SA Clean on all 10 clean human zh<->en clips (8 of which are the B3 paired anchors!)
    for (const id of SCENARIO_A_ZH_EN_IDS) {
      const it = itemById.get(id);
      const isB3Anchor = SCENARIO_B_CLEAN_ANCHORS.includes(id);
      const srcLang = it.lang;
      const tgtLang = srcLang === 'en' ? 'zh' : 'en';
      const sa = saFastById.get(id);
      const saHyp = (sa && sa.hypothesis) || '';
      const saScore = ModelAsr.scoreUtterance(it, saHyp);

      // Gold -> listen-model -> MT (for B3 paired anchors)
      if (isB3Anchor) {
        jobSpecs.push({
          scenario: 'B_stage_attribution',
          stage: 'gold',
          route,
          itemId: id,
          sourceLang: srcLang,
          targetLang: tgtLang,
          authoritativeSource: it.raw,
          asrInputText: it.raw,
          finals: [{ locale: it.locale, text: it.raw, conf: 0.99, t0: 0, t1: Math.round(it.durationSec * 1000), range_quality: 'exact' }],
          asrErrors: 0,
          asrLen: saScore.length,
          asrRatePct: 0,
          noiseProfile: 'clean',
          snrDb: null,
          audioOrigin: it.audioOrigin,
        });
      }

      // Real SA finals -> listen-model -> MT
      jobSpecs.push({
        scenario: isB3Anchor ? 'B_stage_attribution' : 'A_clean_extra',
        stage: 'asr_clean',
        route,
        itemId: id,
        sourceLang: srcLang,
        targetLang: tgtLang,
        authoritativeSource: it.raw,
        asrInputText: saHyp,
        finals: (sa && sa.finals && sa.finals.length) ? sa.finals : [{ locale: it.locale, text: saHyp, conf: 0.9, t0: 0, t1: 3000, range_quality: 'exact' }],
        asrErrors: saScore.errors,
        asrLen: saScore.length,
        asrRatePct: scoreRatePct(saScore),
        noiseProfile: 'clean',
        snrDb: null,
        audioOrigin: it.audioOrigin,
      });
    }

    // Scenario B paired 20 / 10 / 5 dB noisy clips (24 clips × 3 routes)
    for (const nid of b3NoisyIds) {
      const it = itemById.get(nid);
      const srcLang = it.lang;
      const tgtLang = srcLang === 'en' ? 'zh' : 'en';
      const sa = saFastById.get(nid);
      const saHyp = (sa && sa.hypothesis) || '';
      const saScore = ModelAsr.scoreUtterance(it, saHyp);
      jobSpecs.push({
        scenario: 'B_stage_attribution',
        stage: `asr_snr${it.targetSnrDb}`,
        route,
        itemId: nid,
        sourceLang: srcLang,
        targetLang: tgtLang,
        authoritativeSource: it.raw,
        asrInputText: saHyp,
        finals: (sa && sa.finals && sa.finals.length) ? sa.finals : [{ locale: it.locale, text: saHyp, conf: 0.85, t0: 0, t1: 3000, range_quality: 'exact' }],
        asrErrors: saScore.errors,
        asrLen: saScore.length,
        asrRatePct: scoreRatePct(saScore),
        noiseProfile: it.noiseProfile,
        snrDb: it.targetSnrDb,
        audioOrigin: it.audioOrigin,
      });
    }
  }

  // Scenario A zh<->ja & zh<->th (cloud ASR fallback) + Scenario C vol58/quiet32 on primary Global & CN routes (deepseek-v4-flash + dashscope-qwen-plus)
  const primaryPairRoutes = MT_ROUTES.filter((r) => r.id === 'deepseek-v4-flash' || r.id === 'dashscope-qwen-plus');
  for (const route of primaryPairRoutes) {
    // JA -> ZH via Apple SA ja-JP
    for (const jid of SCENARIO_A_JA_IDS) {
      const it = itemById.get(jid);
      const sa = saFastById.get(jid);
      const saHyp = (sa && sa.hypothesis) || '';
      const saScore = ModelAsr.scoreUtterance(it, saHyp);
      jobSpecs.push({
        scenario: 'A_zh_ja',
        stage: 'asr_clean',
        route,
        itemId: jid,
        sourceLang: 'ja',
        targetLang: 'zh',
        authoritativeSource: it.raw,
        asrInputText: saHyp,
        finals: (sa && sa.finals && sa.finals.length) ? sa.finals : [{ locale: 'ja-JP', text: saHyp, conf: 0.9, t0: 0, t1: 3000, range_quality: 'exact' }],
        asrErrors: saScore.errors,
        asrLen: saScore.length,
        asrRatePct: scoreRatePct(saScore),
        audioOrigin: it.audioOrigin,
      });
    }
    // ZH -> JA via Apple SA zh-CN
    for (const zid of SCENARIO_A_ZH_TO_JA_TH_IDS) {
      const it = itemById.get(zid);
      const sa = saFastById.get(zid);
      const saHyp = (sa && sa.hypothesis) || '';
      const saScore = ModelAsr.scoreUtterance(it, saHyp);
      jobSpecs.push({
        scenario: 'A_zh_ja',
        stage: 'asr_clean',
        route,
        itemId: `${zid}__to_ja`,
        sourceLang: 'zh',
        targetLang: 'ja',
        authoritativeSource: it.raw,
        asrInputText: saHyp,
        finals: (sa && sa.finals && sa.finals.length) ? sa.finals : [{ locale: 'zh-CN', text: saHyp, conf: 0.9, t0: 0, t1: 3000, range_quality: 'exact' }],
        asrErrors: saScore.errors,
        asrLen: saScore.length,
        asrRatePct: scoreRatePct(saScore),
        audioOrigin: it.audioOrigin,
      });
    }
    // TH -> ZH via Cloud BYOK ASR fallback (since Apple SA lacks th-TH)
    for (const tid of SCENARIO_A_TH_IDS) {
      const it = itemById.get(tid);
      const fb = thaiAsrFallback[tid];
      const useEng = route.flavor === 'china' ? fb.qwen_asr : fb.qwencloud_asr;
      const hyp = (useEng && useEng.hypothesis) || '';
      const score = ModelAsr.scoreUtterance(it, hyp);
      jobSpecs.push({
        scenario: 'A_zh_th_cloud_fallback',
        stage: 'cloud_asr_fallback',
        route,
        itemId: tid,
        sourceLang: 'th',
        targetLang: 'zh',
        authoritativeSource: it.raw,
        asrInputText: hyp,
        finals: [{ locale: 'th-TH', text: hyp, conf: 0.95, t0: 0, t1: Math.round(it.durationSec * 1000), range_quality: 'exact' }],
        asrErrors: score.errors,
        asrLen: score.length,
        asrRatePct: scoreRatePct(score),
        audioOrigin: it.audioOrigin,
      });
    }
    // ZH -> TH via Apple SA zh-CN
    for (const zid of SCENARIO_A_ZH_TO_JA_TH_IDS) {
      const it = itemById.get(zid);
      const sa = saFastById.get(zid);
      const saHyp = (sa && sa.hypothesis) || '';
      const saScore = ModelAsr.scoreUtterance(it, saHyp);
      jobSpecs.push({
        scenario: 'A_zh_th_cloud_fallback',
        stage: 'asr_clean',
        route,
        itemId: `${zid}__to_th`,
        sourceLang: 'zh',
        targetLang: 'th',
        authoritativeSource: it.raw,
        asrInputText: saHyp,
        finals: (sa && sa.finals && sa.finals.length) ? sa.finals : [{ locale: 'zh-CN', text: saHyp, conf: 0.9, t0: 0, t1: 3000, range_quality: 'exact' }],
        asrErrors: saScore.errors,
        asrLen: saScore.length,
        asrRatePct: scoreRatePct(saScore),
        audioOrigin: it.audioOrigin,
      });
    }
    // Scenario C low-volume vol58 (-16 dBFS) & quiet (-32 dBFS)
    for (const cid of ['b4-vol58-en-01', 'b4-vol58-zh-01', 'b4-quiet32-en-01']) {
      const it = itemById.get(cid);
      const srcLang = it.lang;
      const tgtLang = srcLang === 'en' ? 'zh' : 'en';
      const sa = saFastById.get(cid);
      const saHyp = (sa && sa.hypothesis) || '';
      const saScore = ModelAsr.scoreUtterance(it, saHyp);
      jobSpecs.push({
        scenario: 'C_low_volume',
        stage: it.kind,
        route,
        itemId: cid,
        sourceLang: srcLang,
        targetLang: tgtLang,
        authoritativeSource: it.raw,
        asrInputText: saHyp,
        finals: (sa && sa.finals && sa.finals.length) ? sa.finals : [{ locale: it.locale, text: saHyp, conf: 0.85, t0: 0, t1: 3000, range_quality: 'exact' }],
        asrErrors: saScore.errors,
        asrLen: saScore.length,
        asrRatePct: scoreRatePct(saScore),
        audioOrigin: it.audioOrigin,
      });
    }
  }

  // Execute MT cascade jobs with concurrency=3
  await Byok.runPool(jobSpecs, 3, async (spec) => {
    await runEvalJob(spec);
  });

  // Dual-lane bilingual turn-taking (b4-turn-en-zh-vol58) on deepseek-v4-flash
  const dualLaneTurnResult = await runDualLaneTurnStream({
    route: MT_ROUTES[0],
    apiKey: keys[MT_ROUTES[0].keySlot],
    budget,
    saDualRow: saFastById.get('b4-turn-en-zh-vol58'),
    manifestItem: itemById.get('b4-turn-en-zh-vol58'),
  });

  console.log(`      MT Cascade done: ${allE2eRecords.filter((r) => r.ok).length}/${allE2eRecords.length} ok | spent so far=$${budget.state.totalUsd.toFixed(4)}`);

  // 5. Dual Blind LLM Judges (OpenRouter, exact-text deduplicated, strictly <= capUsd)
  console.log('[5/7] Running Dual Blind LLM Judges (openai/gpt-4.1-mini + qwen/qwen3-235b-a22b-2507)...');
  const judgeStats = await runDualJudgeBatch(allE2eRecords, keys.key_chat_custom_chat, budget, 4);
  console.log(`      Judges done: ${judgeStats.completedBothJudges}/${judgeStats.uniqueTranslations} unique translations judged by both | total spent=$${budget.state.totalUsd.toFixed(4)}`);

  // 6. Live Silent TTS TTFA (On-Device AVSpeechSynthesizer $0 + DashScope CN qwen3-tts-flash)
  console.log('[6/7] Measuring Silent TTS TTFA (macOS AVSpeechSynthesizer file-callback + DashScope CN qwen3-tts-flash)...');
  const dsCleanEnToZh = allE2eRecords.filter((r) => r.routeId === 'deepseek-v4-flash' && r.stage === 'asr_clean' && r.targetLang === 'zh' && r.ok).slice(0, 6);
  const dsCleanZhToEn = allE2eRecords.filter((r) => r.routeId === 'deepseek-v4-flash' && r.stage === 'asr_clean' && r.targetLang === 'en' && r.ok).slice(0, 6);
  const dsCleanJa = allE2eRecords.filter((r) => r.routeId === 'deepseek-v4-flash' && r.scenario === 'A_zh_ja' && r.targetLang === 'ja' && r.ok).slice(0, 2);
  const dsCleanTh = allE2eRecords.filter((r) => r.routeId === 'deepseek-v4-flash' && r.scenario === 'A_zh_th_cloud_fallback' && r.targetLang === 'th' && r.ok).slice(0, 2);

  const avSpeechItems = [...dsCleanEnToZh, ...dsCleanZhToEn, ...dsCleanJa, ...dsCleanTh].map((r, idx) => ({
    id: `av-${idx + 1}-${r.itemId}`,
    lang: r.targetLang,
    text: r.translation,
  }));
  const dashscopeTtsItems = [...dsCleanEnToZh, ...dsCleanZhToEn].map((r, idx) => ({
    id: `cn-${idx + 1}-${r.itemId}`,
    lang: r.targetLang,
    text: r.translation,
  }));

  const ttsAvSpeech = runSilentAvSpeech(avSpeechItems);
  const ttsDashscopeCn = await runSilentDashScopeTts(dashscopeTtsItems, keys.key_chat_qwen_china, budget);
  console.log(`      TTS TTFA: AVSpeech p50=${ttsAvSpeech.ttfaMs.p50}ms p90=${ttsAvSpeech.ttfaMs.p90}ms ($0) | DashScope CN p50=${ttsDashscopeCn.ttfaMs.p50}ms p90=${ttsDashscopeCn.ttfaMs.p90}ms ($${ttsDashscopeCn.costUsd})`);

  // 7. Aggregate metrics, latency waterfall, stage attribution, hourly cost, bugs, SVG chart & human review sheet
  console.log('[7/7] Aggregating full-stack metrics, latency waterfall, chart SVG & blind human-review sheet...');

  const stageAttribution = computeStageAttribution(allE2eRecords, MT_ROUTES);
  const mtRecordsByRoute = {};
  const mtPassByRoute = {};
  for (const rt of MT_ROUTES) {
    const recs = allE2eRecords.filter((r) => r.routeId === rt.id && r.ok);
    mtRecordsByRoute[rt.id] = recs;
    mtPassByRoute[rt.id] = summarizeLatency(recs.map((r) => r.latPassMs));
  }

  const latencyWaterfall = computeLatencyWaterfall({
    firstVisiblePaced: firstVisibleAudioStats,
    firstVisibleWordPaced: firstVisibleWordStats,
    finalizePaced: finalizePacedStats,
    mtPassByRoute,
    ttsAvSpeech,
    ttsDashscopeCn,
  });
  const hourlyCostUsd = computeHourlyCostEstimates(mtRecordsByRoute);

  // Scenario A summaries (Clean zh<->en, zh<->ja, zh<->th)
  const summarizeGroup = (sub) => {
    const judged = sub.filter((r) => r.judgeComplete);
    const passed = judged.filter((r) => r.judgePass === true);
    const entNoFail = sub.filter((r) => r.entityCheck && r.entityCheck.status !== 'fail');
    const entOk = sub.filter((r) => r.entityCheck && r.entityCheck.status === 'ok');
    return {
      n: sub.length,
      ok: sub.filter((r) => r.ok).length,
      judged: judged.length,
      judgePassCount: passed.length,
      judgePassPct: judged.length ? round2((passed.length / judged.length) * 100) : null,
      entityStrictOkPct: sub.length ? round2((entOk.length / sub.length) * 100) : null,
      entityNoFailPct: sub.length ? round2((entNoFail.length / sub.length) * 100) : null,
      fallbackCount: sub.reduce((s, r) => s + (r.fallbackCount || 0), 0),
      latPassMs: summarizeLatency(sub.map((r) => r.latPassMs)),
    };
  };

  const scenarioA = {
    track: 'Track-P',
    zhEnHumanCleanByRoute: Object.fromEntries(MT_ROUTES.map((rt) => [
      rt.id,
      summarizeGroup(allE2eRecords.filter((r) => r.routeId === rt.id && r.stage === 'asr_clean' && (r.scenario === 'B_stage_attribution' || r.scenario === 'A_clean_extra'))),
    ])),
    zhJaByRoute: Object.fromEntries(primaryPairRoutes.map((rt) => [
      rt.id,
      summarizeGroup(allE2eRecords.filter((r) => r.routeId === rt.id && r.scenario === 'A_zh_ja')),
    ])),
    zhThCloudFallbackByRoute: Object.fromEntries(primaryPairRoutes.map((rt) => [
      rt.id,
      summarizeGroup(allE2eRecords.filter((r) => r.routeId === rt.id && r.scenario === 'A_zh_th_cloud_fallback')),
    ])),
    appleSaThaiStatus: saRun.localeReadiness['th-TH'] || { status: 'unsupported' },
    thaiCloudAsrFallback: thaiAsrFallback,
    bel366ThaiOverlapCheck: offline.thaiOverlap,
  };

  // Scenario C summary (vol 58 & quiet -32 dBFS)
  const scenarioC = {
    track: 'Track-R',
    linkedIssue: 'BEL-379',
    wavVadAndSilenceAudits: offline.lowVolOffline.wavAudits,
    swiftLidPolicyGate: offline.swiftLidPolicy,
    shortUtteranceSurvival: offline.lowVolOffline.shortUtteranceReplay,
    saLowVolumeClips: ['b4-vol58-en-01', 'b4-vol58-en-02', 'b4-vol58-zh-01', 'b4-vol58-zh-02', 'b4-quiet32-en-01'].map((id) => {
      const it = itemById.get(id);
      const sa = saFastById.get(id);
      const hyp = (sa && sa.hypothesis) || '';
      const sc = ModelAsr.scoreUtterance(it, hyp);
      return {
        id,
        lang: it.lang,
        targetActiveDbfs: it.targetActiveDbfs,
        status: sa ? sa.status : 'missing',
        metric: sc.metric,
        ratePct: scoreRatePct(sc),
        errors: sc.errors,
        length: sc.length,
        finalsCount: sa && sa.finals ? sa.finals.length : 0,
      };
    }),
    liveMtLowVolumeByRoute: Object.fromEntries(primaryPairRoutes.map((rt) => [
      rt.id,
      summarizeGroup(allE2eRecords.filter((r) => r.routeId === rt.id && r.scenario === 'C_low_volume')),
    ])),
    dualLaneTurnTakingVol58: dualLaneTurnResult,
  };

  // Collect any real production bugs/gaps uncovered during this R1 run
  const productionBugsUncovered = [];
  if (offline.thaiOverlap.prodBugReproduced) {
    productionBugsUncovered.push({
      id: 'PROD-LISTEN-01',
      severity: 'high',
      linkedIssue: 'BEL-366',
      component: 'app/listen-core.js:1990,2030-2038,2112-2130',
      title: 'Space-less Thai boundary overlap blind spot in peelCommittedPrefix / committedPrefixNormLen / normDupText',
      evidence: `0/${offline.thaiOverlap.thaiOverlapsTotal} Thai boundary overlaps trimmed (BEL-20/350 round4 case เจอกันตอนบ่าย -> ตอนบ่ายสามโมง / บ่าย 3 โมง survived verbatim), while EN control trimmed 1/1. Root cause: normDupText strips Unicode \\p{M} Thai tone/vowel marks, committedPrefixNormLen enforces non-letter boundaries on both sides, and alignTokens omits NOSPACE_SCRIPT.`,
    });
  }
  if (offline.endurance && offline.endurance.resources && (offline.endurance.resources.activeTimersAfterEnd4s > 0 || offline.endurance.resources.activeTimersAfterLeave1s > 0)) {
    productionBugsUncovered.push({
      id: 'PROD-LISTEN-02',
      severity: 'medium',
      linkedIssue: 'BEL-396',
      component: 'src/app/listen-model.js:3539,3975 (clockTimer) & src/app/listen-model.js:4409 (speakPump Promise.race timeout)',
      title: 'Uncancelled timers after end()/leave(): clockTimer interval continues on ended summary screen & speakPump 30s timeout is never cleared when speakOut wins',
      evidence: `15-min endurance teardown observed activeTimersAfterEnd4s=${offline.endurance.resources.activeTimersAfterEnd4s} (1s clockTimer interval + uncancelled 30s speakPump timeouts) and activeTimersAfterLeave1s=${offline.endurance.resources.activeTimersAfterLeave1s} (clockTimer cleared on leave(), dangling 30s speakPump timeouts remain until 31s expiry, where leakedActiveTimersAfterEnd=0).`,
    });
  }
  const quiet32Audit = offline.lowVolOffline.wavAudits.find((a) => a.id === 'b4-quiet32-en-01');
  if (quiet32Audit && quiet32Audit.prodRms012VadRecallPct < 60) {
    productionBugsUncovered.push({
      id: 'PROD-LISTEN-03',
      severity: 'medium',
      linkedIssue: 'BEL-379',
      component: 'app/native/speech-bridge.swift:416 (vadLevel=0.012) vs app/listen-core.js:413-417 (adaptive noiseGate)',
      title: 'Native fallback RMS VAD (0.012 = -38.4 dBFS) misses half of quiet -32 dBFS speech while ListenCore adaptive gate retains higher recall',
      evidence: `On b4-quiet32-en-01 (-32 dBFS active speech), native fallback RMS vadLevel=0.012 recalled ${quiet32Audit.prodRms012VadRecallPct}% of active speech frames vs ListenCore adaptive noiseGate ${quiet32Audit.adaptiveSilenceGateRecallPct}%.`,
    });
  }
  if (dualLaneTurnResult && dualLaneTurnResult.emittedRows < dualLaneTurnResult.expectedTurns) {
    productionBugsUncovered.push({
      id: 'PROD-LISTEN-04',
      severity: 'medium',
      linkedIssue: 'BEL-379',
      component: 'Dual-lane SpeechAnalyzer + listen-model.js turn attribution',
      title: `Dual-lane vol 58 bilingual stream emitted ${dualLaneTurnResult.emittedRows}/${dualLaneTurnResult.expectedTurns} expected turns`,
      evidence: JSON.stringify(dualLaneTurnResult.rows.map((r) => ({ who: r.who, text: r.text }))),
    });
  }

  // Build blind >=30 human-review sheet
  const humanSheet = buildHumanReviewSheet(allE2eRecords, 36);

  const result = {
    schema: 'belliedmonkey.bm-bench-realtime-listen.v1',
    suite: 'BM-Realtime',
    subSuite: 'R1_fullStackListen',
    linear: 'BEL-396',
    generatedOn: new Date().toISOString().slice(0, 10),
    provenance: 'self-measured',
    silentExecution: true,
    compositeScore: null,
    semanticHumanReview: 0,
    qualityPass: false,
    freeCreditSpendUsd: 0,
    budgetCapUsd: capUsd,
    budgetCapHit: budget.state.capHit,
    costUsd: round6(budget.state.totalUsd),
    costLedgerUsd: budget.summary(),
    hostPlatform: {
      os: process.platform,
      arch: process.arch,
      node: process.version,
    },
    corpus: {
      datasetId: manifest.datasetId,
      datasetVersion: manifest.datasetVersion,
      datasetSha256: manifest.datasetSha256,
      manifestRef: 'eval/bench/datasets/model-asr-public-v1.json',
      saPeakRssMb: saRun.peakRssMb,
      saLocaleReadiness: saRun.localeReadiness,
      saFastClipCount: (saRun.fastResults || []).length,
      saPacedClipCount: (saRun.pacedResults || []).length,
      saFastFirstVolatileComputeMs: summarizeLatency((saRun.fastResults || []).map((r) => r.firstVolatileComputeMs)),
    },
    scenarioA_cleanBilingual: scenarioA,
    scenarioB_gradedNoiseAndAttribution: {
      track: 'Track-P',
      pairedCleanAnchors: SCENARIO_B_CLEAN_ANCHORS,
      snrLevelsDb: [20, 10, 5],
      noiseProfiles: ['babble_cafe', 'road_car', 'room_reverb', 'music_bed'],
      stageAttribution,
    },
    stageAttribution,
    scenarioC_lowVolumeVol58: scenarioC,
    scenarioD_echoGate: offline.echoGate,
    scenarioE_swiftEmitGate: offline.swiftEmitGate,
    scenarioE_endurance: offline.endurance,
    ttsMeasurement: {
      onDeviceAvSpeech: {
        status: ttsAvSpeech.status,
        engine: ttsAvSpeech.engine,
        okCount: ttsAvSpeech.okCount,
        totalCount: ttsAvSpeech.totalCount,
        ban23PassPct: ttsAvSpeech.ban23PassPct,
        ttfaMs: ttsAvSpeech.ttfaMs,
        totalMs: ttsAvSpeech.totalMs,
        costUsd: 0,
      },
      cloudDashScopeCn: {
        status: ttsDashscopeCn.status,
        engine: ttsDashscopeCn.engine,
        model: ttsDashscopeCn.model,
        okCount: ttsDashscopeCn.okCount,
        totalCount: ttsDashscopeCn.totalCount,
        ban23PassPct: ttsDashscopeCn.ban23PassPct,
        apiMs: ttsDashscopeCn.apiMs,
        ttfaMs: ttsDashscopeCn.ttfaMs,
        totalMs: ttsDashscopeCn.totalMs,
        costUsd: ttsDashscopeCn.costUsd,
      },
    },
    latencyWaterfall,
    hourlyCostUsd,
    dualJudgeAudit: {
      promptVersion: JUDGE_PROMPT_VERSION,
      judges: JUDGE_MODELS,
      ...judgeStats,
      blindHumanReviewSheet: {
        path: 'docs/qa/experiments/bm-bench-r1-listen-20261216/human-review-sheet-30.md',
        itemCount: humanSheet.count,
        sealedMappingSha256: humanSheet.sealedMappingSha256,
        semanticHumanReview: 0,
      },
    },
    physicalDeviceBaseline: PHYSICAL_DEVICE_BASELINE,
    productionBugsUncovered,
    limitations: [
      '100% silent execution: WAV files fed directly into Apple SpeechAnalyzer and AVSpeechSynthesizer file callbacks (zero speakers, zero microphone); live acoustic speaker-to-mic room reverb is deferred to daytime sound-on verification.',
      'semanticHumanReview = 0 and qualityPass = false: automated dual LLM judges + deterministic entity-check.js are not a substitute for bilingual human review; 36-item blind worksheet exported.',
      'Apple SpeechTranscriber does not support th-TH (status=unsupported); zh<->th evaluates live cloud BYOK ASR fallback (qwencloud_asr / qwen_asr) and deterministic BEL-366 Thai boundary overlap replay.',
      'Mac e1_b1 (SenseVoice) arm, China-flavor physical iPhone, and DEV-01 video/audio recording remain tracked under BEL-365.',
      '15-minute endurance uses real unmodified src/app/listen-model.js with a deterministic virtual clock and simulated LLM/TTS delays rather than 900s live wall-clock audio streaming.',
    ],
    sampleRecords: allE2eRecords.map((r) => ({
      scenario: r.scenario,
      stage: r.stage,
      routeId: r.routeId,
      itemId: r.itemId,
      direction: `${r.sourceLang}->${r.targetLang}`,
      audioOrigin: r.audioOrigin,
      noiseProfile: r.noiseProfile,
      snrDb: r.snrDb,
      asrErrorCount: r.asrErrorCount,
      asrRatePct: r.asrRatePct,
      ok: r.ok,
      segRoute: r.segRoute,
      fallbackCount: r.fallbackCount,
      latPassMs: r.latPassMs,
      entityStatus: r.entityCheck ? r.entityCheck.status : null,
      judgeComplete: r.judgeComplete,
      judgePass: r.judgePass,
      judgeFailedDims: r.judgeFailedDims,
      costUsd: r.costUsd,
    })),
  };

  // Write ledger, SVG chart, and blind human-review sheet
  const outPath = opts.outPath || DEFAULT_OUT;
  const chartPath = opts.chartPath || DEFAULT_CHART;
  const archiveDir = opts.archiveDir || DEFAULT_ARCHIVE_DIR;
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.mkdirSync(path.dirname(chartPath), { recursive: true });
  fs.mkdirSync(archiveDir, { recursive: true });

  fs.writeFileSync(outPath, JSON.stringify(result, null, 2) + '\n', 'utf8');
  const svg = renderRealtimeChartSvg(result);
  fs.writeFileSync(chartPath, svg, 'utf8');
  fs.writeFileSync(path.join(archiveDir, 'human-review-sheet-30.md'), humanSheet.markdown + '\n', 'utf8');

  console.log(`\n✓ BM-Realtime R1 complete!`);
  console.log(`  Result ledger: ${path.relative(ROOT, outPath)}`);
  console.log(`  SVG chart:     ${path.relative(ROOT, chartPath)}`);
  console.log(`  Blind sheet:   ${path.relative(ROOT, path.join(archiveDir, 'human-review-sheet-30.md'))} (${humanSheet.count} items)`);
  console.log(`  Total BYOK:    $${result.costUsd.toFixed(6)} USD (cap $${capUsd.toFixed(2)}) | Free credit: $0.00`);
  return result;
}

function parseArgs(argv) {
  const opts = {
    mode: 'dry-run',
    capUsd: DEFAULT_CAP_USD,
    corpusDir: null,
    outPath: DEFAULT_OUT,
    chartPath: DEFAULT_CHART,
    archiveDir: DEFAULT_ARCHIVE_DIR,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--dry-run') opts.mode = 'dry-run';
    else if (a === '--offline') opts.mode = 'offline';
    else if (a === '--run') opts.mode = 'run';
    else if (a === '--chart-only') opts.mode = 'chart-only';
    else if (a === '--cap') opts.capUsd = Number(argv[++i]);
    else if (a.startsWith('--cap=')) opts.capUsd = Number(a.slice(6));
    else if (a === '--corpus') opts.corpusDir = path.resolve(argv[++i]);
    else if (a.startsWith('--corpus=')) opts.corpusDir = path.resolve(a.slice(9));
    else if (a === '--out') opts.outPath = path.resolve(argv[++i]);
    else if (a.startsWith('--out=')) opts.outPath = path.resolve(a.slice(6));
    else if (a === '--chart') opts.chartPath = path.resolve(argv[++i]);
    else if (a.startsWith('--chart=')) opts.chartPath = path.resolve(a.slice(8));
    else if (a === '--archive-dir') opts.archiveDir = path.resolve(argv[++i]);
    else if (a.startsWith('--archive-dir=')) opts.archiveDir = path.resolve(a.slice(14));
  }
  return opts;
}

async function main(argv = process.argv.slice(2)) {
  const opts = parseArgs(argv);
  if (opts.mode === 'dry-run') {
    const plan = dryRunPlan(opts);
    console.log(JSON.stringify(plan, null, 2));
    return plan;
  }
  if (opts.mode === 'offline') {
    const res = await runOfflineSuite(opts);
    console.log(JSON.stringify(res, null, 2));
    return res;
  }
  if (opts.mode === 'chart-only') {
    const data = JSON.parse(fs.readFileSync(opts.outPath, 'utf8'));
    const svg = renderRealtimeChartSvg(data);
    fs.writeFileSync(opts.chartPath, svg, 'utf8');
    console.log(`✓ Re-rendered ${path.relative(ROOT, opts.chartPath)}`);
    return svg;
  }
  return runFullLiveBenchmark(opts);
}

if (require.main === module) {
  main().catch((e) => {
    console.error('✗ realtime-listen failed:', e && e.stack ? e.stack : e);
    process.exit(1);
  });
}

module.exports = {
  DEFAULT_OUT,
  DEFAULT_CHART,
  DEFAULT_ARCHIVE_DIR,
  DEFAULT_CAP_USD,
  MT_ROUTES,
  PHYSICAL_DEVICE_BASELINE,
  createBudgetTracker,
  summarizeLatency,
  computeLatencyWaterfall,
  computeHourlyCostEstimates,
  computeStageAttribution,
  buildJudgePrompt,
  parseJudgeJson,
  buildHumanReviewSheet,
  renderRealtimeChartSvg,
  dryRunPlan,
  runSwiftEmitGateSuite,
  runSwiftLidPolicySuite,
  runEchoGateStressSuite,
  runThaiOverlapCheck,
  runLowVolumeAndShortTurnOffline,
  runEndurance15MinSuite,
  runOfflineSuite,
  runFullLiveBenchmark,
};
