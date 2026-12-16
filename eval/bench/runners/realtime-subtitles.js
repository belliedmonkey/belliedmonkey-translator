#!/usr/bin/env node
'use strict';
// eval/bench/runners/realtime-subtitles.js — BM-Realtime R2 Full-Stack Realtime Subtitles Benchmark (BEL-397)
//
// Exercises REAL unmodified BelliedMonkey production modules end-to-end:
//   - Apple SpeechAnalyzer on-device streaming replay (eval/bench/runners/sa-batch-mac.swift --stream-bridge --include-events)
//   - Real src/app/listen-model.js in mode:'subtitle' (segRouteMode:'legacy', T/X correction path, NEVER copying R1 model-seg)
//   - Real app/listen-core.js (makeStreamCutter, makeIncremental, makeFinalGate, parseListenReply, acceptCorrection, silenceCheck)
//   - Real src/app/layout-caption.js (captionChromeForSubtitle, captionDeskBand, CAPTION_DESK_WIDE_MIN_PT=520)
//   - Static/structural display contract verification of app/native/subtitle-bar.swift & app/native/subtitle-pip.swift
//   - Real live BYOK MT (deepseek-v4-flash) + docs/qa/checks/entity-check.js + calibrated dual blind LLM judges (unified-v1)
//
// Conditions (strictly separate from BM-Realtime R1, compositeScore: null):
//   1. Clean speech (en->zh-CN, zh-CN->en real human FLEURS + ja->zh-CN deterministic-tts-to-sa)
//   2. Background music (music_bed) & film/podcast dialogue noise (babble_cafe) at RMS-verified SNR 15 dB & 8 dB (±0.25 dB)
//   3. >15-minute (>= 900s) continuous long-stream endurance (Track-S, real SA + real listen-model, $0 deterministic mock MT)
//
// Hard governance:
//   - 100% SILENT execution (zero speaker playback, zero microphone capture)
//   - $0.00 free-credit spend (hard-blocks bmg_ / grant / bt-relay via eval/bench/lib/byok.js)
//   - Strict BYOK budget cap (combined R2 + M2b v2 <= $0.25 USD)
//   - Zero large WAV files in git; zero secrets or private host paths persisted
//   - semanticHumanReview: 0 (exports >=20-sentence blind human review sheet)
//
// Usage:
//   node eval/bench/runners/realtime-subtitles.js --dry-run
//   node eval/bench/runners/realtime-subtitles.js --offline
//   node eval/bench/runners/realtime-subtitles.js --run --cap=0.25 [--corpus-dir <dir>] [--scratch <dir>]

const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..', '..', '..');
const DEFAULT_OUT = path.join(ROOT, 'bench', 'results', 'realtime-subtitles-v1.json');
const DEFAULT_CHART = path.join(ROOT, 'bench', 'results', 'charts', 'bm-realtime-r2-subtitles.svg');
const M2B_V1_PATH = path.join(ROOT, 'bench', 'results', 'models', 'model-mt-nonfleurs-v1.json');
const M2B_V2_PATH = path.join(ROOT, 'bench', 'results', 'models', 'model-mt-nonfleurs-v2.json');
const SA_SWIFT_PATH = path.join(__dirname, 'sa-batch-mac.swift');

const Byok = require(path.join(ROOT, 'eval', 'bench', 'lib', 'byok.js'));
const ModelMt = require(path.join(ROOT, 'eval', 'bench', 'runners', 'model-mt.js'));
const CorpusBuilder = require(path.join(ROOT, 'eval', 'bench', 'runners', 'build-asr-corpus.js'));
const ModelAsr = require(path.join(ROOT, 'eval', 'bench', 'runners', 'model-asr.js'));
const ListenCore = require(path.join(ROOT, 'app', 'listen-core.js'));
const LearnRules = require(path.join(ROOT, 'extension', 'content', 'learn-rules.js'));
const EntityCheck = require(path.join(ROOT, 'docs', 'qa', 'checks', 'entity-check.js'));
const ReproAgg = require(path.join(ROOT, 'docs', 'qa', 'checks', 'repro-aggregate.js'));
const { buildOptions } = require(path.join(ROOT, 'build', 'run-esbuild.js'));

const SAMPLE_RATE = 16000;
const SEED_R2 = 202612169;
const DEFAULT_CAP_USD = 0.25;
const OPENROUTER_URL = 'https://openrouter.ai/api/v1/chat/completions';
const LIVE_MT_CANDIDATE_ID = 'deepseek-v4-flash';

// ─── Frozen Clip & Condition Specification ────────────────────────────────────
// 20 E2E live clips (10 Clean + 5 SNR 15 dB + 5 SNR 8 dB) + 1 >= 900s Endurance stream.

const CLIP_SPECS = [
  // Clean Speech (10 clips: 4 EN->ZH, 4 ZH->EN, 2 JA->ZH)
  { id: 'r2-clean-en-1660', condition: 'clean', anchorId: 'b1-en-1660', srcLang: 'en', dstLang: 'zh-CN', locale: 'en-US', noiseProfile: 'clean', targetSnrDb: null, track: 'Track-P', originClass: 'real-human-fleurs' },
  { id: 'r2-clean-en-1661', condition: 'clean', anchorId: 'b1-en-1661', srcLang: 'en', dstLang: 'zh-CN', locale: 'en-US', noiseProfile: 'clean', targetSnrDb: null, track: 'Track-P', originClass: 'real-human-fleurs' },
  { id: 'r2-clean-en-1662', condition: 'clean', anchorId: 'b1-en-1662', srcLang: 'en', dstLang: 'zh-CN', locale: 'en-US', noiseProfile: 'clean', targetSnrDb: null, track: 'Track-P', originClass: 'real-human-fleurs' },
  { id: 'r2-clean-en-1665', condition: 'clean', anchorId: 'b1-en-1665', srcLang: 'en', dstLang: 'zh-CN', locale: 'en-US', noiseProfile: 'clean', targetSnrDb: null, track: 'Track-P', originClass: 'real-human-fleurs' },
  { id: 'r2-clean-zh-1660', condition: 'clean', anchorId: 'b1-zh-1660', srcLang: 'zh', dstLang: 'en',    locale: 'zh-CN', noiseProfile: 'clean', targetSnrDb: null, track: 'Track-P', originClass: 'real-human-fleurs' },
  { id: 'r2-clean-zh-1661', condition: 'clean', anchorId: 'b1-zh-1661', srcLang: 'zh', dstLang: 'en',    locale: 'zh-CN', noiseProfile: 'clean', targetSnrDb: null, track: 'Track-P', originClass: 'real-human-fleurs' },
  { id: 'r2-clean-zh-1662', condition: 'clean', anchorId: 'b1-zh-1662', srcLang: 'zh', dstLang: 'en',    locale: 'zh-CN', noiseProfile: 'clean', targetSnrDb: null, track: 'Track-P', originClass: 'real-human-fleurs' },
  { id: 'r2-clean-zh-1665', condition: 'clean', anchorId: 'b1-zh-1665', srcLang: 'zh', dstLang: 'en',    locale: 'zh-CN', noiseProfile: 'clean', targetSnrDb: null, track: 'Track-P', originClass: 'real-human-fleurs' },
  { id: 'r2-clean-ja-01',   condition: 'clean', anchorId: 'b1-ja-01',   srcLang: 'ja', dstLang: 'zh-CN', locale: 'ja-JP', noiseProfile: 'clean', targetSnrDb: null, track: 'Track-P', originClass: 'deterministic-tts-to-sa' },
  { id: 'r2-clean-ja-02',   condition: 'clean', anchorId: 'b1-ja-02',   srcLang: 'ja', dstLang: 'zh-CN', locale: 'ja-JP', noiseProfile: 'clean', targetSnrDb: null, track: 'Track-P', originClass: 'deterministic-tts-to-sa' },

  // SNR 15 dB: Background Music (music_bed) & Film/Podcast Dialogue Noise (babble_cafe)
  { id: 'r2-snr15-en-1660-music',  condition: 'snr15', anchorId: 'b1-en-1660', srcLang: 'en', dstLang: 'zh-CN', locale: 'en-US', noiseProfile: 'music_bed',   targetSnrDb: 15, track: 'Track-P', originClass: 'real-human-fleurs+deterministic-music_bed' },
  { id: 'r2-snr15-en-1665-babble', condition: 'snr15', anchorId: 'b1-en-1665', srcLang: 'en', dstLang: 'zh-CN', locale: 'en-US', noiseProfile: 'babble_cafe', targetSnrDb: 15, track: 'Track-P', originClass: 'real-human-fleurs+deterministic-babble_cafe' },
  { id: 'r2-snr15-zh-1660-music',  condition: 'snr15', anchorId: 'b1-zh-1660', srcLang: 'zh', dstLang: 'en',    locale: 'zh-CN', noiseProfile: 'music_bed',   targetSnrDb: 15, track: 'Track-P', originClass: 'real-human-fleurs+deterministic-music_bed' },
  { id: 'r2-snr15-zh-1665-babble', condition: 'snr15', anchorId: 'b1-zh-1665', srcLang: 'zh', dstLang: 'en',    locale: 'zh-CN', noiseProfile: 'babble_cafe', targetSnrDb: 15, track: 'Track-P', originClass: 'real-human-fleurs+deterministic-babble_cafe' },
  { id: 'r2-snr15-ja-01-music',    condition: 'snr15', anchorId: 'b1-ja-01',   srcLang: 'ja', dstLang: 'zh-CN', locale: 'ja-JP', noiseProfile: 'music_bed',   targetSnrDb: 15, track: 'Track-P', originClass: 'deterministic-tts-to-sa+deterministic-music_bed' },

  // SNR 8 dB: Heavy Background Music & Film/Podcast Dialogue Noise
  { id: 'r2-snr8-en-1660-music',   condition: 'snr8',  anchorId: 'b1-en-1660', srcLang: 'en', dstLang: 'zh-CN', locale: 'en-US', noiseProfile: 'music_bed',   targetSnrDb: 8,  track: 'Track-P', originClass: 'real-human-fleurs+deterministic-music_bed' },
  { id: 'r2-snr8-en-1665-babble',  condition: 'snr8',  anchorId: 'b1-en-1665', srcLang: 'en', dstLang: 'zh-CN', locale: 'en-US', noiseProfile: 'babble_cafe', targetSnrDb: 8,  track: 'Track-P', originClass: 'real-human-fleurs+deterministic-babble_cafe' },
  { id: 'r2-snr8-zh-1660-music',   condition: 'snr8',  anchorId: 'b1-zh-1660', srcLang: 'zh', dstLang: 'en',    locale: 'zh-CN', noiseProfile: 'music_bed',   targetSnrDb: 8,  track: 'Track-P', originClass: 'real-human-fleurs+deterministic-music_bed' },
  { id: 'r2-snr8-zh-1665-babble',  condition: 'snr8',  anchorId: 'b1-zh-1665', srcLang: 'zh', dstLang: 'en',    locale: 'zh-CN', noiseProfile: 'babble_cafe', targetSnrDb: 8,  track: 'Track-P', originClass: 'real-human-fleurs+deterministic-babble_cafe' },
  { id: 'r2-snr8-ja-01-music',     condition: 'snr8',  anchorId: 'b1-ja-01',   srcLang: 'ja', dstLang: 'zh-CN', locale: 'ja-JP', noiseProfile: 'music_bed',   targetSnrDb: 8,  track: 'Track-P', originClass: 'deterministic-tts-to-sa+deterministic-music_bed' },
];

const ENDURANCE_MIN_SEC = 900;

function sha256(s) {
  return crypto.createHash('sha256').update(String(s)).digest('hex');
}

function readJsonSafe(p) {
  if (!fs.existsSync(p)) return null;
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch (_) { return null; }
}

function writeJsonAtomic(p, obj) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const tmp = p + '.tmp.' + process.pid;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, p);
}

function round2(v) { return v == null ? null : Math.round(v * 100) / 100; }
function round4(v) { return v == null ? null : Math.round(v * 10000) / 10000; }
function round6(v) { return v == null ? null : Math.round(v * 1e6) / 1e6; }

function statsSummary(nums) {
  const arr = (nums || []).filter((x) => typeof x === 'number' && Number.isFinite(x)).sort((a, b) => a - b);
  if (!arr.length) return { n: 0, mean: null, p50: null, p90: null, max: null };
  const mean = arr.reduce((a, b) => a + b, 0) / arr.length;
  return {
    n: arr.length,
    mean: round2(mean),
    p50: Byok.percentile(arr, 0.5),
    p90: Byok.percentile(arr, 0.9),
    max: round2(arr[arr.length - 1]),
  };
}

function statsFloatSummary(nums) {
  const arr = (nums || []).filter((x) => typeof x === 'number' && Number.isFinite(x)).sort((a, b) => a - b);
  if (!arr.length) return { n: 0, mean: null, p50: null, p90: null, max: null };
  const mean = arr.reduce((a, b) => a + b, 0) / arr.length;
  const q = (p) => round2(arr[Math.min(arr.length - 1, Math.floor((arr.length - 1) * p))]);
  return {
    n: arr.length,
    mean: round2(mean),
    p50: q(0.5),
    p90: q(0.9),
    max: round2(arr[arr.length - 1]),
  };
}

// ─── Virtual Clock (deterministic timers + zero-leak check) ───────────────────

function createVirtualClock(startMs = 1_700_000_000_000) {
  let now = startMs;
  let seq = 1;
  const timers = new Map();

  const api = {
    get now() { return now; },
    DateNow() { return now; },
    activeTimerCount() { return timers.size; },
    setTimeout(fn, delay = 0) {
      const id = seq++;
      timers.set(id, { id, fn, at: now + Math.max(0, Number(delay) || 0), interval: null });
      return id;
    },
    clearTimeout(id) { timers.delete(id); },
    setInterval(fn, delay = 0) {
      const id = seq++;
      const step = Math.max(1, Number(delay) || 1);
      timers.set(id, { id, fn, at: now + step, interval: step });
      return id;
    },
    clearInterval(id) { timers.delete(id); },
    async flushMicrotasks(rounds = 24) {
      for (let i = 0; i < rounds; i++) await Promise.resolve();
    },
    async advanceTo(targetMs, onBeforeTick = null) {
      const target = Math.max(now, Math.round(targetMs));
      while (true) {
        if (onBeforeTick) await onBeforeTick();
        let earliest = null;
        for (const t of timers.values()) {
          if (t.at <= target && (!earliest || t.at < earliest.at || (t.at === earliest.at && t.id < earliest.id))) {
            earliest = t;
          }
        }
        if (!earliest) break;
        now = earliest.at;
        if (earliest.interval != null) {
          earliest.at = now + earliest.interval;
        } else {
          timers.delete(earliest.id);
        }
        try { earliest.fn(); } catch (_) {}
        await api.flushMicrotasks(20);
      }
      now = target;
      await api.flushMicrotasks(20);
      if (onBeforeTick) await onBeforeTick();
    },
    async advanceBy(ms, onBeforeTick = null) {
      return api.advanceTo(now + Math.max(0, ms), onBeforeTick);
    },
    clearAll() { timers.clear(); },
  };
  return api;
}

// ─── Real Production Module Loaders (esbuild IIFE -> isolated VM) ─────────────

let cachedBundles = null;
function getProductionBundles() {
  if (cachedBundles) return cachedBundles;
  const es = require('esbuild');
  const listenRes = es.buildSync(buildOptions({
    entryPoints: [path.join(ROOT, 'src', 'app', 'listen-model.js')],
    write: false,
    globalName: 'AppListen',
    sourcemap: false,
  }));
  const layoutRes = es.buildSync(buildOptions({
    entryPoints: [path.join(ROOT, 'src', 'app', 'layout-caption.js')],
    write: false,
    globalName: 'LayoutCaption',
    sourcemap: false,
  }));
  cachedBundles = {
    listenModelCode: listenRes.outputFiles[0].text,
    layoutCaptionCode: layoutRes.outputFiles[0].text,
    listenCoreCode: fs.readFileSync(path.join(ROOT, 'app', 'listen-core.js'), 'utf8') + '\nglobalThis.ListenCore = ListenCore;\n',
    learnRulesCode: fs.readFileSync(path.join(ROOT, 'extension', 'content', 'learn-rules.js'), 'utf8') + '\nglobalThis.LearnRules = LearnRules;\n',
  };
  return cachedBundles;
}

function loadLayoutCaptionModule() {
  const { layoutCaptionCode } = getProductionBundles();
  const ctx = vm.createContext({ console, globalThis: {} });
  vm.runInContext(layoutCaptionCode, ctx, { filename: 'src/app/layout-caption.js' });
  return ctx.LayoutCaption;
}

function mkFakeEl() {
  return {
    hidden: false, disabled: false, textContent: '', value: '', style: {},
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
    addEventListener() {}, setAttribute() {}, removeAttribute() {}, appendChild() {},
    querySelector() { return mkFakeEl(); }, querySelectorAll() { return []; }, getAttribute() { return ''; },
  };
}

function bootRealSubtitleModel({
  srcLang = 'en',
  dstLang = 'zh-CN',
  platform = 'MacIntel',
  maxTouchPoints = 0,
  audioCaps = { system: 'ok', sources: ['mic', 'system'] },
  translateImpl,
  listenPassImpl,
  clock,
} = {}) {
  const clk = clock || createVirtualClock();
  const { listenModelCode, listenCoreCode, learnRulesCode } = getProductionBundles();

  const events = {
    subtitleConfig: [],
    subtitleShow: [],
    subtitleState: [],
    subtitleFloat: [],
    subtitleHide: 0,
    sttOpens: [],
    translateCalls: [],
    listenPassCalls: [],
  };
  let onStt = null;
  let onMic = null;

  const RealDate = Date;
  const FakeDate = function (...args) {
    if (args.length === 0) return new RealDate(clk.DateNow());
    return new RealDate(...args);
  };
  FakeDate.now = () => clk.DateNow();
  FakeDate.UTC = RealDate.UTC;
  FakeDate.parse = RealDate.parse;
  FakeDate.prototype = RealDate.prototype;

  const storeData = {
    subtitleVideoLang: srcLang,
    subtitleVideoLangPicked: true,
    listenMyLang: dstLang,
    listenOtherLang: srcLang,
    listenAutoSpeak: false,
    listenCapture: false,
    subtitleCapture: false,
    subtitleFontScale: 1,
    provider: 'deepseek',
    apiKey: 'byok-in-memory',
    model: 'deepseek-v4-flash',
    baseUrl: 'https://api.deepseek.com/v1/chat/completions',
  };

  const NativeAudio = {
    available: () => true,
    suspends: () => false,
    audioCaps: () => audioCaps,
    capsProbe: async () => audioCaps,
    micStart: (_rate, h) => { onMic = h; return true; },
    micStop: () => {},
    recordMode: () => {},
    sessionStart: () => {},
    sessionStop: () => {},
    onEvent: () => {},
    onTick: () => {},
    micPermRead: () => true,
    playingState: () => {},
    nowPlaying: () => {},
    subtitleConfig: (cfgObj) => { events.subtitleConfig.push({ at: clk.now, cfg: cfgObj }); },
    subtitleShow: (payload) => { events.subtitleShow.push({ at: clk.now, orig: payload.orig || '', tr: payload.tr || '', partial: !!payload.partial }); },
    subtitleState: (st, pct) => { events.subtitleState.push({ at: clk.now, state: st, pct: pct || 0 }); },
    subtitleFloat: (rect) => { events.subtitleFloat.push({ at: clk.now, rect }); },
    subtitleHide: () => { events.subtitleHide += 1; },
  };

  const probe = { ok: true, reason: '', assets: 'installed', locales: ['en-US', 'zh-CN', 'ja-JP'] };
  const NativeSpeech = {
    available: () => true,
    probeResult: () => probe,
    probe: async () => probe,
    ensureAssets: async () => ({ ok: true }),
    ensureLid: async () => ({ ok: true }),
    ensureVad: async () => ({ ok: true }),
    lidPause: () => {},
    diagAudio: () => {},
    onLid: () => () => {},
    sttOpen: (x) => {
      events.sttOpens.push(x);
      onStt = x.onEvent;
      return { sendPcm: () => true, close() {}, cut() {} };
    },
    quota: () => ({ max: 5, reserved: ['en-US', 'zh-CN', 'ja-JP'] }),
  };

  const TranslationAPI = {
    LANG_NAMES: Object.assign({ zh: '简体中文', 'zh-CN': '简体中文', en: 'English', ja: '日本語' }, ModelMt.LANG_NAMES),
    resolveProvider: (id) => id || 'deepseek',
    translate: async (text, toLang) => {
      events.translateCalls.push({ at: clk.now, text, toLang });
      return translateImpl ? translateImpl(text, toLang) : `[tr:${text}]`;
    },
    listenPass: async (prompt) => {
      events.listenPassCalls.push({ at: clk.now, prompt });
      return listenPassImpl ? listenPassImpl(prompt) : `T: ${prompt.user}\nX: [tr]`;
    },
  };

  const win = {
    addEventListener() {},
    removeEventListener() {},
    MT_FLAVOR: 'global',
    MT_LANGS: require(path.join(ROOT, 'build', 'langs.config.js')),
    MT_TELEMETRY: { events: {} },
  };

  const sb = {
    window: win,
    document: {
      getElementById: () => mkFakeEl(),
      querySelector: () => mkFakeEl(),
      querySelectorAll: () => [],
      addEventListener() {},
      createElement: () => mkFakeEl(),
      body: mkFakeEl(),
      documentElement: mkFakeEl(),
      hidden: false,
      visibilityState: 'visible',
    },
    navigator: { platform, maxTouchPoints, language: dstLang === 'en' ? 'en-US' : 'zh-CN', userAgent: 'BM-Bench-R2' },
    btoa: (s) => Buffer.from(s, 'binary').toString('base64'),
    atob: (s) => Buffer.from(s, 'base64').toString('binary'),
    chrome: {
      storage: {
        local: {
          get: (_k, cb) => cb(Object.assign({}, storeData)),
          set: (patch, cb) => { Object.assign(storeData, patch); if (cb) cb(); },
          remove: (k, cb) => { delete storeData[k]; if (cb) cb(); },
        },
        onChanged: { addListener() {} },
      },
      runtime: { getURL: (u) => u },
    },
    ListenCore: null,
    NativeAudio,
    NativeSpeech,
    DiagLog: { push: () => {} },
    MTTelemetry: { track: () => {}, once: () => {}, flush: () => Promise.resolve(true) },
    MTFeedback: {},
    LearnNotes: {
      resolveConfig: () => ({
        provider: 'deepseek',
        apiKey: 'byok-in-memory',
        baseUrl: 'https://api.deepseek.com/v1/chat/completions',
        model: 'deepseek-v4-flash',
      }),
      shouldCapture: () => false,
      langAllowed: () => true,
    },
    LearnRules: null,
    LearnDialog: { confirm: async () => true },
    TranslationAPI,
    EngineState: { byId: () => ({ id: 'deepseek', type: 'chat-compat', defaultModel: 'deepseek-v4-flash' }) },
    WireFormat: {
      formatFor: () => 'chat-compat',
      resolveEndpoint: () => 'https://api.deepseek.com/v1/chat/completions',
      translationModelName: () => false,
    },
    Date: FakeDate,
    setTimeout: (fn, ms) => clk.setTimeout(fn, ms),
    clearTimeout: (id) => clk.clearTimeout(id),
    setInterval: (fn, ms) => clk.setInterval(fn, ms),
    clearInterval: (id) => clk.clearInterval(id),
    console,
    URL,
  };

  const ctx = vm.createContext(sb);
  // Load app/listen-core.js and extension/content/learn-rules.js INSIDE the same virtual-clock VM
  // so makeStreamCutter (STREAM_FLUSH_MS=1200ms) and makeIncremental (INC_WAIT_MS=500ms) share FakeDate + clk timers!
  vm.runInContext(learnRulesCode, ctx, { filename: 'extension/content/learn-rules.js' });
  vm.runInContext(listenCoreCode, ctx, { filename: 'app/listen-core.js' });
  ctx.window.LearnRules = ctx.LearnRules;
  ctx.window.ListenCore = ctx.ListenCore;
  vm.runInContext(listenModelCode, ctx, { filename: 'src/app/listen-model.js' });
  const A = ctx.AppListen && ctx.AppListen.default ? ctx.AppListen.default : ctx.AppListen;

  return {
    A,
    clk,
    events,
    get onStt() { return onStt; },
    get onMic() { return onMic; },
  };
}

// ─── Revision Churn & Visual Regression Analyzer ──────────────────────────────

function isMeaningful(s) {
  return /[\p{L}\p{N}]/u.test(String(s || ''));
}

function computeRevisionChurn(subtitleShowLog, finalRows) {
  const showEvents = subtitleShowLog || [];
  let visibleUpdates = 0;
  let partialUpdates = 0;
  let finalUpdates = 0;
  let trWipedToEmptyFlashes = 0;
  let blankBarFlashes = 0;
  let outOfOrderRegressions = 0;

  let prevSig = null;
  let prevHadTr = false;
  let prevHadVisible = false;
  let prevPartial = false;

  // Map finalized (orig, tr) -> FIFO queue of rids so repeated texts (e.g. stitched 15m endurance)
  // never collide and falsely inflate out-of-order regression counts.
  const rowRidsByKey = new Map();
  for (const r of finalRows || []) {
    const k = `${r.text}\0${r.tr}`;
    if (!rowRidsByKey.has(k)) rowRidsByKey.set(k, []);
    rowRidsByKey.get(k).push(r.rid);
  }
  let maxFinalRidShown = 0;

  for (const ev of showEvents) {
    const orig = String(ev.orig || '').trim();
    const tr = String(ev.tr || '').trim();
    const meaningfulOrig = isMeaningful(orig);
    const meaningfulTr = isMeaningful(tr);
    const hasVisible = meaningfulOrig || meaningfulTr;
    const sig = `${orig}\0${tr}\0${ev.partial ? 'P' : 'F'}`;

    if (prevHadVisible && !hasVisible && ev.partial) {
      blankBarFlashes += 1;
    }
    if (prevHadTr && prevPartial && ev.partial && hasVisible && !meaningfulTr) {
      trWipedToEmptyFlashes += 1;
    }

    if (hasVisible && sig !== prevSig) {
      visibleUpdates += 1;
      if (ev.partial) partialUpdates += 1;
      else {
        finalUpdates += 1;
        const q = rowRidsByKey.get(`${orig}\0${tr}`);
        const rid = (q && q.length) ? q.shift() : 0;
        if (rid > 0) {
          if (rid < maxFinalRidShown) outOfOrderRegressions += 1;
          else maxFinalRidShown = rid;
        }
      }
      prevSig = sig;
    } else if (!hasVisible) {
      prevSig = sig;
    }

    prevHadVisible = hasVisible;
    prevHadTr = meaningfulTr;
    prevPartial = !!ev.partial;
  }

  const utteranceCount = Math.max(1, (finalRows || []).length);
  return {
    utteranceCount,
    totalSubtitleShowCalls: showEvents.length,
    visibleUpdates,
    partialUpdates,
    finalUpdates,
    rewritesPerUtterance: round2(visibleUpdates / utteranceCount),
    trWipedToEmptyFlashes,
    blankBarFlashes,
    outOfOrderRegressions,
  };
}

// ─── Display Contract & Native Surface Verification ───────────────────────────
// Exercises real src/app/layout-caption.js + models Mac subtitle-bar.swift char/line budget
// + statically audits app/native/subtitle-bar.swift & app/native/subtitle-pip.swift.

function charWidthPt(ch, fontPt) {
  if (ch === ' ' || ch === '\t') return fontPt * 0.28;
  if (/[\u3000-\u9fff\uff00-\uffef\uac00-\ud7af]/.test(ch)) return fontPt * 1.0;
  if (/[A-Z0-9WM]/.test(ch)) return fontPt * 0.64;
  return fontPt * 0.54;
}

function estimateLineCount(text, fontPt, maxWidthPt) {
  const s = String(text || '').trim();
  if (!s) return 0;
  const w = Math.max(fontPt * 2, Number(maxWidthPt) || 716);
  const tokens = s.match(/(\s+|[\u3000-\u9fff\uff00-\uffef\uac00-\ud7af]|[^\s\u3000-\u9fff\uff00-\uffef\uac00-\ud7af]+)/g) || [s];
  let lines = 1;
  let cur = 0;
  for (const tok of tokens) {
    let tw = 0;
    for (const ch of tok) tw += charWidthPt(ch, fontPt);
    if (cur > 0 && cur + tw > w) {
      lines += 1;
      cur = /^\s+$/.test(tok) ? 0 : tw;
    } else {
      cur += tw;
    }
    while (cur > w) {
      lines += 1;
      cur -= w;
    }
  }
  return lines;
}

function evaluateMacBarLineBudget(rows) {
  // Exact geometry from app/native/subtitle-bar.swift:
  //   default panel width = 760pt (stack insets 22+22=44pt -> inner maxW = 716pt)
  //   min panel width     = 320pt (inner maxW = 276pt)
  //   trLabel: 26 * fontScale, maximumNumberOfLines = 2 (truncatesLastVisibleLine = true)
  //   origLabel: 16 * fontScale, maximumNumberOfLines = 1 (byTruncatingHead)
  const configs = [
    { id: 'mac_default_760_1.0x', panelW: 760, fontScale: 1.0 },
    { id: 'mac_default_760_0.85x', panelW: 760, fontScale: 0.85 },
    { id: 'mac_default_760_1.2x', panelW: 760, fontScale: 1.2 },
    { id: 'mac_min_320_1.0x', panelW: 320, fontScale: 1.0 },
  ];
  const validRows = (rows || []).filter((r) => r && (r.tr || r.text));
  const out = {};
  for (const cfg of configs) {
    const innerW = Math.max(200, cfg.panelW - 44);
    const trFont = 26 * cfg.fontScale;
    const origFont = 16 * cfg.fontScale;
    let trWithin2Lines = 0;
    let origWithin1Line = 0;
    let maxTrLines = 0;
    let maxOrigLines = 0;
    for (const r of validRows) {
      const trText = r.tr || r.text || '';
      const origText = r.tr ? (r.text || '') : '';
      const trL = estimateLineCount(trText, trFont, innerW);
      const origL = origText ? estimateLineCount(origText, origFont, innerW) : 1;
      if (trL <= 2) trWithin2Lines += 1;
      if (origL <= 1) origWithin1Line += 1;
      if (trL > maxTrLines) maxTrLines = trL;
      if (origL > maxOrigLines) maxOrigLines = origL;
    }
    const n = validRows.length;
    out[cfg.id] = {
      panelWidthPt: cfg.panelW,
      innerMaxWidthPt: innerW,
      fontScale: cfg.fontScale,
      checkedLines: n,
      trWithin2LinesCount: trWithin2Lines,
      trWithin2LinesPct: n ? round2((trWithin2Lines / n) * 100) : 100,
      trTruncatedCount: n - trWithin2Lines,
      maxTrWrappedLines: maxTrLines,
      origWithin1LineCount: origWithin1Line,
      origWithin1LinePct: n ? round2((origWithin1Line / n) * 100) : 100,
      maxOrigWrappedLines: maxOrigLines,
      origTruncationMode: 'byTruncatingHead',
    };
  }
  return out;
}

function evaluateDisplayContract(rows) {
  const LC = loadLayoutCaptionModule();
  // Verify all 3 mandatory form factors (AGENTS.md 720px breakpoint + layout-caption.js 520pt deskWide threshold)
  const formFactorChecks = [
    {
      variant: 'narrow_iphone_lt720',
      input: { subtitle: true, macLike: false, ctx: { presentationMode: 'compact', captionChrome: 'compactPipPath', sceneGeometry: { width: 393, height: 852 } } },
      expectedChrome: 'compactPipPath',
      expectedBand: '',
    },
    {
      variant: 'wide_ipad_split_deskNarrow_lt520',
      input: { subtitle: true, macLike: false, ctx: { presentationMode: 'dualRegular', captionChrome: 'captionDesk', sceneGeometry: { width: 438, height: 1024 } } },
      expectedChrome: 'captionDesk',
      expectedBand: 'deskNarrow',
    },
    {
      variant: 'wide_ipad_full_deskWide_ge520',
      input: { subtitle: true, macLike: false, ctx: { presentationMode: 'dualRegular', captionChrome: 'captionDesk', sceneGeometry: { width: 768, height: 1024 } } },
      expectedChrome: 'captionDesk',
      expectedBand: 'deskWide',
    },
    {
      variant: 'wide_ipad_boundary_520pt',
      input: { subtitle: true, macLike: false, ctx: { presentationMode: 'dualRegular', sceneGeometry: { width: 520, height: 1024 } } },
      expectedChrome: 'captionDesk',
      expectedBand: 'deskWide',
    },
    {
      variant: 'wide_mac_ge720_floating_bar',
      input: { subtitle: true, macLike: true, ctx: { presentationMode: 'dualRegular', captionChrome: 'captionDesk', sceneGeometry: { width: 1280, height: 800 } } },
      expectedChrome: 'compactPipPath',
      expectedBand: '',
    },
    {
      variant: 'non_subtitle_conv_fallback',
      input: { subtitle: false, macLike: false, ctx: { presentationMode: 'dualRegular', captionChrome: 'captionDesk', sceneGeometry: { width: 1024, height: 768 } } },
      expectedChrome: 'compactPipPath',
      expectedBand: '',
    },
  ];
  const layoutResults = formFactorChecks.map((c) => {
    const chrome = LC.captionChromeForSubtitle(c.input);
    const band = LC.captionDeskBand(c.input.ctx, chrome);
    return {
      variant: c.variant,
      chrome,
      band,
      pass: chrome === c.expectedChrome && band === c.expectedBand,
    };
  });

  // Static/unit verification of native Swift subtitle surfaces
  const barSrc = fs.readFileSync(path.join(ROOT, 'app', 'native', 'subtitle-bar.swift'), 'utf8');
  const pipSrc = fs.readFileSync(path.join(ROOT, 'app', 'native', 'subtitle-pip.swift'), 'utf8');
  const macBarContract = {
    file: 'app/native/subtitle-bar.swift',
    nonActivatingFloatingPanel: /\.nonactivatingPanel/.test(barSrc) && /p\.level\s*=\s*\.floating/.test(barSrc) && /\.fullScreenAuxiliary/.test(barSrc),
    trMaxTwoLinesAndTailTruncate: /trLabel\.maximumNumberOfLines\s*=\s*2/.test(barSrc) && /truncatesLastVisibleLine\s*=\s*true/.test(barSrc),
    origMaxOneLineHeadTruncate: /origLabel\.maximumNumberOfLines\s*=\s*1/.test(barSrc) && /lineBreakMode\s*=\s*\.byTruncatingHead/.test(barSrc),
    preferredMaxLayoutWidthLocked: /trLabel\.preferredMaxLayoutWidth\s*=\s*maxW/.test(barSrc),
    meaningfulAlphanumericFilter: /rangeOfCharacter\(from:\s*\.alphanumerics\)/.test(barSrc),
    clickThroughEscapeMenu: /cancelClickThrough/.test(barSrc) && /ignoresMouseEvents\s*=\s*clickThrough/.test(barSrc),
    zeroHardcodedCopy: /stateLabels\s*=\s*labels\["state"\]/.test(barSrc) && /controlLabels\s*=\s*labels\["controls"\]/.test(barSrc),
  };
  macBarContract.allPass = Object.entries(macBarContract)
    .filter(([k]) => k !== 'file')
    .every(([, v]) => v === true);

  const iosPipContract = {
    file: 'app/native/subtitle-pip.swift',
    autoPipFromInline: /canStartPictureInPictureAutomaticallyFromInline\s*=\s*true/.test(pipSrc),
    aspect4by5Default: /CGSize\(width:\s*640,\s*height:\s*800\)/.test(pipSrc),
    finalsRingCap12: /finals\.count\s*>\s*12/.test(pipSrc),
    historyPaginationPageSize3: /pageSize\s*=\s*3/.test(pipSrc) && /skipByInterval/.test(pipSrc),
    meaningfulAlphanumericFilter: /rangeOfCharacter\(from:\s*\.alphanumerics\)/.test(pipSrc),
    emptyOnboardingGuard: /if lines\.isEmpty && partial == nil/.test(pipSrc),
    hiDpi2xRedrawOnResize: /didTransitionToRenderSize/.test(pipSrc) && /\*\s*2/.test(pipSrc),
    liveCoreAudioAndPipRecordingScopeNote: 'Static/unit contract verified; live Mac Core Audio tap and physical iPhone PiP screen recording belong to daytime verify-app visual session (DEV-01).',
  };
  iosPipContract.allPass = Object.entries(iosPipContract)
    .filter(([k]) => k !== 'file' && k !== 'liveCoreAudioAndPipRecordingScopeNote')
    .every(([, v]) => v === true);

  const macBarLineBudget = evaluateMacBarLineBudget(rows);

  return {
    layoutCaptionModule: {
      file: 'src/app/layout-caption.js',
      deskWideThresholdPt: LC.CAPTION_DESK_WIDE_MIN_PT,
      passed: layoutResults.filter((x) => x.pass).length,
      total: layoutResults.length,
      compliancePct: round2((layoutResults.filter((x) => x.pass).length / layoutResults.length) * 100),
      checks: layoutResults,
    },
    macBarLineBudget,
    nativeSurfaces: {
      macSubtitleBar: macBarContract,
      iosSubtitlePip: iosPipContract,
    },
  };
}

// ─── Audio Corpus Materialization (Clean + SNR 15/8 dB + >=15m Endurance) ─────

function resolveWave1CorpusDir(explicitDir) {
  const candidates = [
    explicitDir,
    process.env.BM_BENCH_CORPUS_DIR,
    path.join(ROOT, 'eval', 'bench', '.cache', 'bm-bench-asr-corpus-v1'),
    path.join(os.homedir(), '.gemini', 'antigravity', 'brain', '246265a4-5457-4495-85f0-737174a57c27', 'scratch', 'bm-bench-asr-corpus-v1'),
  ].filter(Boolean);
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, 'MANIFEST.json'))) return dir;
  }
  return null;
}

function materializeR2Audio({ corpusDir, scratchDir }) {
  const wave1Manifest = JSON.parse(fs.readFileSync(path.join(corpusDir, 'MANIFEST.json'), 'utf8'));
  const wave1ById = new Map((wave1Manifest.items || []).map((x) => [x.id, x]));

  const wavOutDir = path.join(scratchDir, 'wavs');
  fs.mkdirSync(wavOutDir, { recursive: true });

  const shortManifestItems = [];
  const clipRecords = [];
  let maxSnrErr = 0;

  for (const spec of CLIP_SPECS) {
    const anchor = wave1ById.get(spec.anchorId);
    if (!anchor) throw new Error(`Missing Wave 1 anchor ${spec.anchorId}`);
    const srcWavPath = path.join(corpusDir, anchor.wavRel);
    const { samples: cleanSamples } = CorpusBuilder.readWavFloat(srcWavPath);

    let wavRel;
    let measuredSnrDb = null;
    let snrErrorDb = 0;
    let noiseSeed = null;
    let wavSha256;
    let durationSec = anchor.durationSec;

    if (spec.targetSnrDb == null) {
      wavRel = `wavs/${spec.id}.wav`;
      const info = CorpusBuilder.writeWavPcm16(path.join(scratchDir, wavRel), cleanSamples, SAMPLE_RATE);
      wavSha256 = info.sha256;
      durationSec = info.durationSec;
    } else {
      noiseSeed = CorpusBuilder.hashSeed(SEED_R2, spec.id, spec.noiseProfile, spec.targetSnrDb);
      const noise = CorpusBuilder.generateNoiseProfile(spec.noiseProfile, cleanSamples.length, noiseSeed, cleanSamples, SAMPLE_RATE);
      const mix = CorpusBuilder.mixAtSnr(cleanSamples, noise, spec.targetSnrDb, SAMPLE_RATE);
      if (mix.snrErrorDb > 0.25) {
        throw new Error(`SNR error ${mix.snrErrorDb} dB > 0.25 dB on ${spec.id}`);
      }
      measuredSnrDb = mix.measuredSnrDb;
      snrErrorDb = mix.snrErrorDb;
      if (snrErrorDb > maxSnrErr) maxSnrErr = snrErrorDb;
      wavRel = `wavs/${spec.id}.wav`;
      fs.writeFileSync(path.join(scratchDir, wavRel), mix.wavBuffer);
      wavSha256 = sha256(mix.wavBuffer);
      durationSec = round4(mix.mixed.length / SAMPLE_RATE);
    }

    shortManifestItems.push({
      id: spec.id,
      bucket: spec.condition,
      lang: spec.srcLang,
      locale: spec.locale,
      wavRel,
      durationSec,
    });
    clipRecords.push({
      id: spec.id,
      condition: spec.condition,
      anchorId: spec.anchorId,
      track: spec.track,
      srcLang: spec.srcLang,
      dstLang: spec.dstLang,
      locale: spec.locale,
      audioOrigin: spec.originClass,
      noiseProfile: spec.noiseProfile,
      noiseSeed,
      targetSnrDb: spec.targetSnrDb,
      measuredSnrDb,
      snrErrorDb,
      durationSec,
      wavRel,
      wavSha256,
      reference: anchor.reference,
      raw: anchor.raw,
      entities: anchor.entities || [],
    });
  }

  // Materialize >15-minute (>= 900s) continuous lecture/podcast stream in scratch (zero WAVs in git)
  const b5En = wave1ById.get('b5-long-en-10m');
  if (!b5En) throw new Error('Missing b5-long-en-10m in Wave 1 corpus');
  const { samples: en10m } = CorpusBuilder.readWavFloat(path.join(corpusDir, b5En.wavRel));
  const pauseGap = new Float64Array(Math.round(1.2 * SAMPLE_RATE));
  const extraSamplesLen = Math.min(en10m.length, Math.round(306.0 * SAMPLE_RATE));
  const en15m = new Float64Array(en10m.length + pauseGap.length + extraSamplesLen);
  en15m.set(en10m, 0);
  en15m.set(pauseGap, en10m.length);
  en15m.set(en10m.subarray(0, extraSamplesLen), en10m.length + pauseGap.length);

  const enduranceWavRel = 'wavs/r2-endurance-en-15m.wav';
  const endInfo = CorpusBuilder.writeWavPcm16(path.join(scratchDir, enduranceWavRel), en15m, SAMPLE_RATE);
  if (endInfo.durationSec < ENDURANCE_MIN_SEC) {
    throw new Error(`Endurance stream duration ${endInfo.durationSec}s < ${ENDURANCE_MIN_SEC}s`);
  }

  const enduranceItem = {
    id: 'r2-endurance-en-15m',
    bucket: 'endurance_15m',
    track: 'Track-S',
    lang: 'en',
    locale: 'en-US',
    dstLang: 'zh-CN',
    audioOrigin: 'real-human-fleurs-stitched',
    wavRel: enduranceWavRel,
    durationSec: endInfo.durationSec,
    wavSha256: endInfo.sha256,
    sourceStreamId: 'b5-long-en-10m',
    referenceCuesApprox: Math.round((b5En.cues ? b5En.cues.length : 60) * 1.5),
  };

  const shortManifestPath = path.join(scratchDir, 'r2-short-manifest.json');
  const enduranceManifestPath = path.join(scratchDir, 'r2-endurance-manifest.json');
  writeJsonAtomic(shortManifestPath, { items: shortManifestItems });
  writeJsonAtomic(enduranceManifestPath, { items: [enduranceItem] });

  return {
    clipRecords,
    enduranceItem,
    shortManifestPath,
    enduranceManifestPath,
    snrVerification: {
      noisyClipCount: clipRecords.filter((x) => x.targetSnrDb != null).length,
      targetSnrLevelsDb: [15, 8],
      noiseProfiles: ['music_bed', 'babble_cafe'],
      maxAbsSnrErrorDb: maxSnrErr,
      toleranceDb: 0.25,
    },
  };
}

function compileSaBinary() {
  const cacheDir = '/tmp/bm-bench-swift-mc';
  const binPath = '/tmp/bm-bench-sa-batch-r2';
  fs.mkdirSync(cacheDir, { recursive: true });
  const comp = spawnSync('swiftc', [
    '-O', '-module-cache-path', cacheDir,
    SA_SWIFT_PATH, '-o', binPath,
    '-framework', 'Speech', '-framework', 'AVFoundation', '-framework', 'CoreMedia',
  ], { encoding: 'utf8', timeout: 90000 });
  if (comp.status !== 0) {
    throw new Error(`sa-batch-mac.swift compile failed: ${String(comp.stderr || '').slice(0, 400)}`);
  }
  return binPath;
}

function runSaStreaming({ manifestPath, corpusDir, outPath, paceMs = 15, trailSilenceMs = 0, streamBridge = true, timeoutMs = 360000 }) {
  const binPath = compileSaBinary();
  const args = ['--manifest', manifestPath, '--corpus-dir', corpusDir, '--out', outPath, '--include-events'];
  if (streamBridge) {
    args.push('--stream-bridge', '--pace-ms', String(paceMs));
    if (trailSilenceMs > 0) args.push('--trail-silence-ms', String(trailSilenceMs));
  }
  const run = spawnSync(binPath, args, { encoding: 'utf8', timeout: timeoutMs });
  if (run.status !== 0 || !fs.existsSync(outPath)) {
    throw new Error(`sa-batch-mac streaming run failed (exit=${run.status}): ${String(run.stderr || '').slice(0, 400)}`);
  }
  return JSON.parse(fs.readFileSync(outPath, 'utf8'));
}

// ─── Replay Real SA Events Through Real src/app/listen-model.js (mode:subtitle) ─

function makeDeterministicMockMt(dstLang) {
  return (text) => {
    const clean = String(text || '').trim();
    if (!clean) return '';
    if (dstLang === 'en') {
      return `Translated English subtitle for: ${clean.slice(0, 48)}.`;
    }
    return `字幕译文：${clean.slice(0, 32)}。`;
  };
}

async function replayClipThroughListenModel({
  clip,
  saResult,
  mtMode = 'offline', // 'offline' | 'live'
  liveCred = null,
  liveCand = null,
  mtCacheDir = null,
  spendState = null,
  capUsd = DEFAULT_CAP_USD,
  usePacedAudioClock = true,
}) {
  const clk = createVirtualClock(1_700_000_000_000);
  const tBase = clk.now;
  const mockTr = makeDeterministicMockMt(clip.dstLang);

  const pendingApiJobs = [];
  const callLedger = [];

  function scheduleApiCall(kind, payloadFn) {
    const sentAt = clk.now;
    let resolveFn, rejectFn;
    const p = new Promise((res, rej) => { resolveFn = res; rejectFn = rej; });
    pendingApiJobs.push({ kind, sentAt, payloadFn, resolveFn, rejectFn, scheduled: false });
    return p;
  }

  async function resolvePendingApiJobs() {
    while (true) {
      const batch = pendingApiJobs.filter((j) => !j.scheduled);
      if (!batch.length) break;
      for (const job of batch) {
        job.scheduled = true;
        const result = await job.payloadFn();
        callLedger.push(Object.assign({ kind: job.kind, sentAt: job.sentAt - tBase }, result.meta || {}));
        const deliverAt = job.sentAt + Math.max(1, Math.round(result.latencyMs || 400));
        clk.setTimeout(() => {
          if (result.error) job.rejectFn(result.error);
          else job.resolveFn(result.value);
        }, Math.max(1, deliverAt - clk.now));
      }
    }
  }

  async function callLiveChat(kind, messages, maxTokens) {
    const caps = ModelMt.paramsFor(liveCand.url, liveCand.model);
    const cacheDigest = sha256(JSON.stringify({ model: liveCand.model, kind, messages, reasoning: caps.reasoning || null }));
    const cacheFile = mtCacheDir ? path.join(mtCacheDir, 'r2-mt', `${kind}_${cacheDigest.slice(0, 20)}.json`) : null;
    const cached = cacheFile ? readJsonSafe(cacheFile) : null;
    if (cached && cached.ok) {
      return {
        value: cached.rawText,
        latencyMs: cached.latencyMs,
        meta: {
          ok: true,
          cached: true,
          latencyMs: cached.latencyMs,
          promptTokens: cached.promptTokens,
          completionTokens: cached.completionTokens,
          costUsd: cached.costUsd,
          costSource: cached.costSource,
        },
      };
    }

    if (spendState && spendState.totalUsd >= capUsd) {
      throw new Error(`R2 spend cap $${capUsd} reached`);
    }
    Byok.assertNotFreeCredit(liveCred, liveCand.url, liveCand.provider);
    const body = { model: liveCand.model, messages };
    if (caps.temperature === true) body.temperature = 0.3;
    if (caps.budget === 'max_completion_tokens') body.max_completion_tokens = maxTokens;
    else if (caps.budget === true) body.max_tokens = maxTokens;
    if (caps.reasoning) Object.assign(body, caps.reasoning);
    const headers = { 'Content-Type': 'application/json', Authorization: 'Bearer ' + liveCred };
    const res = await Byok.postJsonWithRetry(liveCand.url, headers, body, { timeoutMs: 45000, maxRetries: 3 });
    if (!res.ok) {
      return {
        error: new Error(res.error || `HTTP ${res.status}`),
        latencyMs: res.latencyMs || 500,
        meta: { ok: false, status: res.status, latencyMs: res.latencyMs || 500, costUsd: 0 },
      };
    }
    const rawText = ModelMt.extractResponseText(liveCand.format, res.json);
    const usage = ModelMt.extractUsage(liveCand.format, res.json);
    const cost = ModelMt.estimateCostUsd(liveCand.model, usage);
    if (spendState) {
      spendState.mtUsd = round6(spendState.mtUsd + cost.costUsd);
      spendState.totalUsd = round6(spendState.totalUsd + cost.costUsd);
    }
    const record = {
      ok: true,
      kind,
      model: liveCand.model,
      latencyMs: res.latencyMs,
      promptTokens: usage.promptTokens,
      completionTokens: usage.completionTokens,
      costUsd: cost.costUsd,
      costSource: cost.costSource,
      rawText,
    };
    if (cacheFile) writeJsonAtomic(cacheFile, record);
    return {
      value: rawText,
      latencyMs: res.latencyMs,
      meta: {
        ok: true,
        cached: false,
        latencyMs: res.latencyMs,
        promptTokens: usage.promptTokens,
        completionTokens: usage.completionTokens,
        costUsd: cost.costUsd,
        costSource: cost.costSource,
      },
    };
  }

  const translateImpl = (text, toLang) => {
    if (mtMode !== 'live') {
      return scheduleApiCall('inc_translate', async () => ({
        value: mockTr(text),
        latencyMs: 420,
        meta: { ok: true, latencyMs: 420, promptTokens: 0, completionTokens: 0, costUsd: 0 },
      }));
    }
    const dstName = ModelMt.LANG_NAMES[toLang] || toLang;
    const sys = `You are a professional translator. Translate the user's text into ${dstName}. Output ONLY the translation.`;
    return scheduleApiCall('inc_translate', () => callLiveChat('inc', [
      { role: 'system', content: sys },
      { role: 'user', content: String(text || '') },
    ], 512));
  };

  const listenPassImpl = (prompt) => {
    if (mtMode !== 'live') {
      const m = /Transcript sentence:\n([\s\S]+)$/.exec(String(prompt.user || ''));
      const rawLine = (m ? m[1] : String(prompt.user || '')).trim();
      return scheduleApiCall('pass_row', async () => ({
        value: `T: ${rawLine}\nX: ${mockTr(rawLine)}`,
        latencyMs: 450,
        meta: { ok: true, latencyMs: 450, promptTokens: 0, completionTokens: 0, costUsd: 0 },
      }));
    }
    return scheduleApiCall('pass_row', () => callLiveChat('pass', [
      { role: 'system', content: prompt.system },
      { role: 'user', content: prompt.user },
    ], 2000));
  };

  const boot = bootRealSubtitleModel({
    srcLang: clip.srcLang,
    dstLang: clip.dstLang,
    translateImpl,
    listenPassImpl,
    clock: clk,
  });

  boot.A.open('subtitle');
  await clk.advanceBy(50, resolvePendingApiJobs);
  await boot.A.start();
  await clk.advanceBy(50, resolvePendingApiJobs);

  if (boot.onMic && boot.onMic.onState) boot.onMic.onState('granted', '', 'system');
  if (boot.onStt) boot.onStt('ready', {});
  await clk.advanceBy(20, resolvePendingApiJobs);

  const dbgBefore = boot.A._debug();
  if (dbgBefore.mode !== 'subtitle') throw new Error(`Expected mode=subtitle, got ${dbgBefore.mode}`);
  if (dbgBefore.seg.route !== 'legacy') throw new Error(`Expected segRoute=legacy in subtitle mode, got ${dbgBefore.seg.route}`);

  // Inspect PROD-R2-05 directly from real NativeAudio.subtitleConfig output
  const subCfg = boot.events.subtitleConfig[0] && boot.events.subtitleConfig[0].cfg;
  const downloadingLabel = (subCfg && subCfg.labels && subCfg.labels.state && subCfg.labels.state.downloading) || '';

  const sessionStartMs = clk.now;
  const saEvents = Array.isArray(saResult.events) ? saResult.events : [];
  const speechOnsetSec = (saResult.finalizeStats && typeof saResult.finalizeStats.speechOnsetSec === 'number')
    ? saResult.finalizeStats.speechOnsetSec
    : (saEvents.length ? saEvents[0].start : 0);
  const speechOnsetMs = sessionStartMs + Math.round(speechOnsetSec * 1000);

  let prevEventTime = sessionStartMs;
  let lastAudioEndSec = 0;

  const allEmittedRowsByRid = new Map();
  const harvestRows = () => {
    const cur = (boot.A._debug() && boot.A._debug().rows) || [];
    for (const r of cur) {
      allEmittedRowsByRid.set(r.rid, { rid: r.rid, text: r.text || '', tr: r.tr || '' });
    }
  };

  for (const ev of saEvents) {
    const rawRelMs = usePacedAudioClock
      ? Math.round(Number(ev.fedAudioSec || ev.end || 0) * 1000)
      : Math.round((Math.max(Number(ev.end || 0), Number(ev.start || 0)) + 0.25) * 1000);
    const evTime = Math.max(prevEventTime + 1, sessionStartMs + rawRelMs);
    prevEventTime = evTime;
    if (Number(ev.end || 0) > lastAudioEndSec) lastAudioEndSec = Number(ev.end || 0);

    await clk.advanceTo(evTime, resolvePendingApiJobs);
    if (!boot.onStt) continue;
    if (ev.isFinal) {
      boot.onStt('final', {
        locale: clip.locale,
        text: ev.text,
        conf: ev.conf,
        alts: ev.alts || [],
        t0: Math.round(Number(ev.start || 0) * 1000),
        t1: Math.round(Number(ev.end || 0) * 1000),
        range_quality: 'exact',
      });
    } else {
      boot.onStt('partial', {
        locale: clip.locale,
        text: ev.text,
        conf: ev.conf,
      });
    }
    await clk.flushMicrotasks(20);
    await resolvePendingApiJobs();
    if (ev.isFinal) harvestRows();
  }

  // Advance past cutter STREAM_FLUSH_MS (1200ms) + STREAM_MAX_MS (4000ms) + in-flight MT RTTs
  await clk.advanceBy(8000, resolvePendingApiJobs);
  await resolvePendingApiJobs();
  await clk.advanceBy(4000, resolvePendingApiJobs);
  harvestRows();

  const dbgEnd = boot.A._debug();
  const rows = dbgEnd.rows || [];
  const allEmittedRows = [...allEmittedRowsByRid.values()].sort((a, b) => a.rid - b.rid);

  // End + leave session cleanly (matching production listen-model.js:4057-4060 teardown of clockTimer)
  boot.A.end();
  boot.A.leave();
  await clk.advanceBy(500);
  const leakedTimersAfterEnd = clk.activeTimerCount();
  clk.clearAll();

  // Compute real R2 user-facing latency metrics from NativeAudio.subtitleShow stream
  const showLog = boot.events.subtitleShow;
  const firstVisibleEv = showLog.find((e) => isMeaningful(e.orig) || isMeaningful(e.tr));
  const firstTranslatedEv = showLog.find((e) => isMeaningful(e.tr));
  const lastFinalEv = showLog.slice().reverse().find((e) => !e.partial && (isMeaningful(e.tr) || isMeaningful(e.orig)));

  const firstVisibleMs = firstVisibleEv ? Math.max(0, firstVisibleEv.at - speechOnsetMs) : null;
  const firstTranslatedMs = firstTranslatedEv ? Math.max(0, firstTranslatedEv.at - speechOnsetMs) : null;
  const passLatencies = rows.map((r) => r.lat && r.lat.pass).filter((v) => typeof v === 'number' && v >= 0);
  const e2eStableMs = lastFinalEv
    ? Math.max(0, lastFinalEv.at - (sessionStartMs + Math.round(lastAudioEndSec * 1000)))
    : null;

  const churn = computeRevisionChurn(showLog, allEmittedRows.length ? allEmittedRows : rows);
  const silentDroppedLines = rows.filter((r) => !r.tr && !r.trErr && !r.sameLang).length;
  const failedLines = rows.filter((r) => r.trErr).length;

  // Count paid incremental translations discarded by `if (text === partialRec)` (PROD-R2-01)
  const incCalls = callLedger.filter((c) => c.kind === 'inc_translate' && c.ok).length;
  const incShown = showLog.filter((e) => e.partial && isMeaningful(e.tr)).length;

  const sep = clip.dstLang === 'en' ? ' ' : '';
  const combinedDisplayedSource = rows.map((r) => r.text).join(clip.srcLang === 'en' ? ' ' : '').trim();
  const combinedDisplayedTranslation = rows.map((r) => r.tr).filter(Boolean).join(sep).trim();

  const totalPromptTok = callLedger.reduce((a, c) => a + (c.promptTokens || 0), 0);
  const totalCompTok = callLedger.reduce((a, c) => a + (c.completionTokens || 0), 0);
  const totalCostUsd = round6(callLedger.reduce((a, c) => a + (c.costUsd || 0), 0));

  return {
    clipId: clip.id,
    condition: clip.condition || 'endurance',
    segRoute: dbgBefore.seg.route,
    mode: dbgBefore.mode,
    downloadingLabel,
    saHypothesis: saResult.hypothesis || '',
    saWallMs: saResult.wallMs,
    saRtf: saResult.rtf,
    saPeakRssMb: saResult.rssMb,
    saEventsCount: saEvents.length,
    saVolatileCount: saEvents.filter((e) => !e.isFinal).length,
    saFinalCount: saEvents.filter((e) => e.isFinal).length,
    finalizeStats: saResult.finalizeStats || null,
    rowsCount: rows.length,
    rows: rows.map((r) => ({
      rid: r.rid,
      raw: r.raw || r.text,
      text: r.text,
      tr: r.tr || '',
      trErr: !!r.trErr,
      sameLang: !!r.sameLang,
      passMs: r.lat && typeof r.lat.pass === 'number' ? r.lat.pass : null,
    })),
    combinedDisplayedSource,
    combinedDisplayedTranslation,
    latencyMs: {
      firstVisible: firstVisibleMs,
      firstTranslated: firstTranslatedMs,
      passList: passLatencies,
      passP50: passLatencies.length ? Byok.percentile(passLatencies.slice().sort((a, b) => a - b), 0.5) : null,
      e2eStable: e2eStableMs,
    },
    revisionChurn: churn,
    incTelemetry: {
      incTranslateCalls: incCalls,
      incPartialTrShownOnBar: incShown,
      incDiscardedOrOverwritten: Math.max(0, incCalls - incShown),
    },
    silentDroppedLines,
    failedLines,
    leakedTimersAfterEnd,
    tokens: { prompt: totalPromptTok, completion: totalCompTok },
    mtCostUsd: totalCostUsd,
    mtCalls: callLedger.length,
  };
}

// ─── Calibrated Dual Blind LLM Judge (unified-v1, SHA 2fa67bbe) ───────────────

function buildJudgePromptMultiLang(srcLang, targetLang, authoritativeSource, candidateTranslation) {
  if (srcLang === 'en' || srcLang === 'zh') {
    // Exact unified-v1 SHA 2fa67bbe from eval/bench/runners/model-mt.js
    return ModelMt.buildJudgePrompt(targetLang, authoritativeSource, candidateTranslation);
  }
  // Identical unified-v1 template with accurate Japanese source label
  return ModelMt.buildJudgePrompt(targetLang, authoritativeSource, candidateTranslation)
    .replace('AUTHORITATIVE SOURCE (English):', 'AUTHORITATIVE SOURCE (Japanese):');
}

async function judgeDisplayedOutputs(clipOutputs, { rootDir = ROOT, spendState, capUsd = DEFAULT_CAP_USD, concurrency = 4 } = {}) {
  const keys = Byok.loadKeysFromDisk(rootDir);
  const orCred = keys.key_chat_custom_chat;
  if (!orCred) throw new Error('Missing OpenRouter BYOK key key_chat_custom_chat for dual blind judges');
  Byok.assertNotFreeCredit(orCred, OPENROUTER_URL, 'openrouter');

  const cacheDir = path.join(rootDir, '.local', 'bm-bench-r2-cache', 'judges');
  const tasks = [];
  for (const out of clipOutputs) {
    if (!out.combinedDisplayedTranslation) continue;
    const pairDigest = `${out.clipId}__${sha256(out.combinedDisplayedTranslation).slice(0, 16)}`;
    for (const [judgeId, judgeModel] of Object.entries(ModelMt.JUDGE_MODELS)) {
      tasks.push({ out, pairDigest, judgeId, judgeModel });
    }
  }

  let capHit = false;
  await Byok.runPool(tasks, concurrency, async ({ out, pairDigest, judgeId, judgeModel }) => {
    const outFile = path.join(cacheDir, judgeId, `${pairDigest}.json`);
    const existing = readJsonSafe(outFile);
    if (existing && existing.ok && existing.verdict) return;
    if (capHit) return;
    if (spendState.totalUsd >= capUsd) {
      capHit = true;
      return;
    }

    const prompt = buildJudgePromptMultiLang(out.srcLang, out.dstLang, out.authoritativeSource, out.combinedDisplayedTranslation);
    const body = {
      model: judgeModel,
      temperature: 0,
      max_tokens: 900,
      messages: [{ role: 'user', content: prompt }],
    };
    const headers = { 'Content-Type': 'application/json', Authorization: 'Bearer ' + orCred };
    let res = null;
    let verdict = null;
    let usage = { promptTokens: 0, completionTokens: 0 };
    let totalSlotCost = 0;
    let costSource = 'openrouter-reported';
    for (let attempt = 0; attempt < 2; attempt++) {
      res = await Byok.postJsonWithRetry(OPENROUTER_URL, headers, body, { timeoutMs: 60000, maxRetries: 3 });
      if (!res.ok) break;
      const raw = ModelMt.extractResponseText('chat-compat', res.json);
      usage = ModelMt.extractUsage('chat-compat', res.json);
      const cost = ModelMt.estimateCostUsd(judgeModel, usage);
      totalSlotCost = round6(totalSlotCost + cost.costUsd);
      costSource = cost.costSource;
      spendState.judgeUsd = round6(spendState.judgeUsd + cost.costUsd);
      spendState.totalUsd = round6(spendState.totalUsd + cost.costUsd);
      verdict = ModelMt.parseJudgeJson(raw);
      if (verdict) break;
    }
    if (!res || !res.ok) {
      writeJsonAtomic(outFile, { judgeId, judgeModel, pairDigest, clipId: out.clipId, ok: false, status: res ? res.status : 0, costUsd: totalSlotCost, verdict: null });
      return;
    }
    writeJsonAtomic(outFile, {
      judgeId,
      judgeModel,
      pairDigest,
      clipId: out.clipId,
      ok: Boolean(verdict),
      status: res.status,
      latencyMs: res.latencyMs,
      promptTokens: usage.promptTokens,
      completionTokens: usage.completionTokens,
      costUsd: totalSlotCost,
      costSource,
      verdict,
    });
  });

  if (capHit) throw new Error(`R2 spend cap $${capUsd} hit during judge phase`);

  // Attach verdicts + entity-check to each output
  let judgeCalls = 0;
  let judgeAgreeNum = 0;
  let judgeAgreeDen = 0;
  for (const out of clipOutputs) {
    const ent = EntityCheck.checkPair({
      source: out.authoritativeSource,
      translation: out.combinedDisplayedTranslation,
      targetLang: out.dstLang,
    });
    out.entityCheck = {
      status: ent.status,
      missingNumbers: ent.missingNumbers,
      missingTerms: ent.missingTerms,
    };
    if (!out.combinedDisplayedTranslation) {
      out.judge = { complete: true, pass: false, failed: { empty: ['no_displayed_translation'] } };
      continue;
    }
    const pairDigest = `${out.clipId}__${sha256(out.combinedDisplayedTranslation).slice(0, 16)}`;
    const ja = readJsonSafe(path.join(cacheDir, 'judge-a', `${pairDigest}.json`));
    const jb = readJsonSafe(path.join(cacheDir, 'judge-b', `${pairDigest}.json`));
    if (ja) judgeCalls++;
    if (jb) judgeCalls++;
    const sample = ReproAgg.judgeSample({
      'judge-a': ja && ja.verdict ? ja.verdict : null,
      'judge-b': jb && jb.verdict ? jb.verdict : null,
    });
    out.judge = sample;
    if (sample.complete) {
      const aPass = !(sample.failed && sample.failed['judge-a']);
      const bPass = !(sample.failed && sample.failed['judge-b']);
      judgeAgreeDen += 1;
      if (aPass === bPass) judgeAgreeNum += 1;
    }
  }
  return {
    judgeCalls,
    judgeAgreementPct: judgeAgreeDen ? round2((judgeAgreeNum / judgeAgreeDen) * 100) : null,
  };
}

// ─── Hourly BYOK Cost Extrapolation ───────────────────────────────────────────

function estimateByokHourlyCosts(totalAudioSec, totalPromptTok, totalCompTok) {
  const models = [
    { id: 'dashscope-qwen3.8-flash', model: 'qwen3.8-flash', label: 'qwen3.8-flash (DashScope CN)' },
    { id: 'dashscope-qwen-plus', model: 'qwen-plus', label: 'qwen-plus (DashScope CN default)' },
    { id: 'deepseek-v4-flash', model: 'deepseek-v4-flash', label: 'deepseek-v4-flash (DeepSeek BYOK)' },
    { id: 'qwencloud-qwen3.7-plus', model: 'qwen3.7-plus', label: 'qwen3.7-plus (QwenCloud Global)' },
    { id: 'openrouter-gemini-3.7-flash', model: 'google/gemini-3.7-flash', label: 'gemini-3.7-flash (OpenRouter)' },
  ];
  const scaleToHour = totalAudioSec > 0 ? (3600 / totalAudioSec) : 0;
  const inPerHr = Math.round(totalPromptTok * scaleToHour);
  const outPerHr = Math.round(totalCompTok * scaleToHour);
  return {
    measuredAudioSec: round2(totalAudioSec),
    measuredPromptTokens: totalPromptTok,
    measuredCompletionTokens: totalCompTok,
    projectedPromptTokensPerHour: inPerHr,
    projectedCompletionTokensPerHour: outPerHr,
    byModel: models.map((m) => {
      const rate = ModelMt.LIST_PRICE_PER_M[m.model] || { in: 0, out: 0 };
      const usdPerHr = round4((inPerHr * rate.in + outPerHr * rate.out) / 1e6);
      return { id: m.id, model: m.model, label: m.label, estimatedUsdPerHour: usdPerHr };
    }),
  };
}

// ─── Crisp Multi-Panel SVG Chart (R2 Subtitles + M2b Real-SA v2) ──────────────

function escXml(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function renderR2AndM2bChartSvg(r2Report, m2bV2Report) {
  const W = 1140;
  const H = 690;
  const font = '-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif';
  const mono = 'ui-monospace,SFMono-Regular,Menlo,monospace';
  const lines = [];
  const push = (s) => lines.push(s);

  push(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="BelliedMonkey BM-Realtime R2 Subtitles and M2b Real-SA v2 Benchmark">`);
  push(`<rect width="${W}" height="${H}" rx="14" fill="#161311" stroke="#2E2723" stroke-width="1.2"/>`);

  // Header
  push(`<rect x="28" y="20" width="136" height="22" rx="11" fill="#2F1F16" stroke="#C67139" stroke-width="1"/>`);
  push(`<text x="96" y="35" text-anchor="middle" fill="#E89B63" font-size="11" font-weight="700" font-family="${font}">BM-REALTIME R2</text>`);
  push(`<text x="176" y="36" fill="#F4EFEA" font-size="17" font-weight="700" font-family="${font}">Realtime Subtitles Full-Stack Benchmark &amp; M2b Real-SA Non-FLEURS v2</text>`);
  push(`<text x="28" y="60" fill="#A89E96" font-size="11.2" font-family="${font}">Real on-device Apple SpeechAnalyzer → production listen-model (mode:subtitle, segRoute:legacy) → BYOK deepseek-v4-flash · Strictly separate from R1 (compositeScore=null) · $0 free credit</text>`);

  // ── Panel 1 (Top-Left): R2 Latency across Clean / SNR 15 dB / SNR 8 dB ──
  const p1x = 28, p1y = 78, p1w = 532, p1h = 264;
  push(`<rect x="${p1x}" y="${p1y}" width="${p1w}" height="${p1h}" rx="10" fill="#1C1815" stroke="#2B2420" stroke-width="1"/>`);
  push(`<text x="${p1x + 16}" y="${p1y + 24}" fill="#F4EFEA" font-size="12.5" font-weight="700" font-family="${font}">1. R2 Subtitles Latency Ladder (P50 / P90 ms)</text>`);
  push(`<text x="${p1x + p1w - 16}" y="${p1y + 24}" text-anchor="end" fill="#8E847C" font-size="10" font-family="${font}">lower ↓ better · real SA + live BYOK MT</text>`);

  const conds = [
    { key: 'clean', label: 'Clean (n=10)' },
    { key: 'snr15', label: 'SNR 15 dB (n=5)' },
    { key: 'snr8',  label: 'SNR 8 dB (n=5)' },
  ];
  const byCond = r2Report.byCondition || {};
  const maxLat = Math.max(
    2500,
    ...conds.flatMap((c) => {
      const m = byCond[c.key];
      if (!m) return [0];
      return [m.latencyMs.firstVisible.p90 || 0, m.latencyMs.pass.p90 || 0, m.latencyMs.e2eStable.p90 || 0];
    }),
  );
  const latCeiling = Math.ceil(maxLat / 500) * 500;

  // Legend for Panel 1
  const leg1 = [
    { label: 'lat.firstVisible P50', color: '#38BDF8' },
    { label: 'lat.pass P50 (MT RTT)', color: '#4ADE80' },
    { label: 'lat.pass P90', color: '#FBBF24' },
  ];
  leg1.forEach((lg, idx) => {
    const lx = p1x + 16 + idx * 165;
    push(`<rect x="${lx}" y="${p1y + 38}" width="10" height="10" rx="2" fill="${lg.color}"/>`);
    push(`<text x="${lx + 15}" y="${p1y + 47}" fill="#C8BEB6" font-size="10" font-family="${font}">${escXml(lg.label)}</text>`);
  });

  const barAreaX = p1x + 118;
  const barAreaW = 352;
  const rowStartY = p1y + 72;
  const rowStepY = 58;

  conds.forEach((c, ci) => {
    const m = byCond[c.key] || {};
    const fv = (m.latencyMs && m.latencyMs.firstVisible && m.latencyMs.firstVisible.p50) || 0;
    const p50 = (m.latencyMs && m.latencyMs.pass && m.latencyMs.pass.p50) || 0;
    const p90 = (m.latencyMs && m.latencyMs.pass && m.latencyMs.pass.p90) || 0;
    const ry = rowStartY + ci * rowStepY;

    push(`<text x="${barAreaX - 10}" y="${ry + 22}" text-anchor="end" fill="#E6DDD5" font-size="10.8" font-weight="600" font-family="${font}">${escXml(c.label)}</text>`);
    const bars = [
      { v: fv, color: '#38BDF8', dy: 0 },
      { v: p50, color: '#4ADE80', dy: 14 },
      { v: p90, color: '#FBBF24', dy: 28 },
    ];
    bars.forEach((b) => {
      const bw = Math.max(4, Math.round((b.v / latCeiling) * barAreaW));
      push(`<rect x="${barAreaX}" y="${ry + b.dy}" width="${bw}" height="11" rx="2.5" fill="${b.color}"/>`);
      push(`<text x="${barAreaX + bw + 6}" y="${ry + b.dy + 9.5}" fill="#D6CCC4" font-size="9.5" font-family="${mono}">${Math.round(b.v)} ms</text>`);
    });
  });
  push(`<line x1="${barAreaX}" y1="${p1y + 64}" x2="${barAreaX}" y2="${p1y + 242}" stroke="#3A312C" stroke-width="1"/>`);
  push(`<text x="${p1x + 16}" y="${p1y + 252}" fill="#8E847C" font-size="9.5" font-family="${font}">Endurance (${Math.round((r2Report.endurance15m && r2Report.endurance15m.audioDurationSec) || 0)}s): SA RTF ${(r2Report.endurance15m && r2Report.endurance15m.saRtf) || 0} · SA RSS ${(r2Report.endurance15m && r2Report.endurance15m.saPeakRssMb) || 0} MB · Drops ${(r2Report.endurance15m && r2Report.endurance15m.silentDroppedLines) || 0}</text>`);

  // ── Panel 2 (Top-Right): R2 E2E Accuracy, SA WER/CER & Revision Churn ──
  const p2x = 580, p2y = 78, p2w = 532, p2h = 264;
  push(`<rect x="${p2x}" y="${p2y}" width="${p2w}" height="${p2h}" rx="10" fill="#1C1815" stroke="#2B2420" stroke-width="1"/>`);
  push(`<text x="${p2x + 16}" y="${p2y + 24}" fill="#F4EFEA" font-size="12.5" font-weight="700" font-family="${font}">2. R2 E2E Accuracy, revisionChurn &amp; Noise Impact</text>`);
  push(`<text x="${p2x + p2w - 16}" y="${p2y + 24}" text-anchor="end" fill="#8E847C" font-size="10" font-family="${font}">dual blind judge + entity-check</text>`);

  // Clean table layout inside Panel 2 (zero overlap!)
  const cols = [
    { x: p2x + 16,  label: 'Condition',    align: 'start' },
    { x: p2x + 148, label: 'EN WER',       align: 'end' },
    { x: p2x + 216, label: 'ZH CER',       align: 'end' },
    { x: p2x + 292, label: 'E2E Pass',     align: 'end' },
    { x: p2x + 368, label: 'Churn Mean',   align: 'end' },
    { x: p2x + 440, label: 'BlankFlash',   align: 'end' },
    { x: p2x + 516, label: 'MaxUtter%',    align: 'end' },
  ];
  push(`<rect x="${p2x + 12}" y="${p2y + 38}" width="${p2w - 24}" height="24" rx="4" fill="#25201D"/>`);
  for (const col of cols) {
    push(`<text x="${col.x}" y="${p2y + 54}" text-anchor="${col.align}" fill="#C8BEB6" font-size="9.8" font-weight="700" font-family="${font}">${escXml(col.label)}</text>`);
  }

  conds.forEach((c, ci) => {
    const m = byCond[c.key] || {};
    const ry = p2y + 84 + ci * 36;
    if (ci > 0) push(`<line x1="${p2x + 14}" y1="${ry - 18}" x2="${p2x + p2w - 14}" y2="${ry - 18}" stroke="#2A231F" stroke-width="1"/>`);
    const enWer = m.asrErrorPct && m.asrErrorPct.enWerPct != null ? `${m.asrErrorPct.enWerPct.toFixed(1)}%` : 'n/a';
    const zhCer = m.asrErrorPct && m.asrErrorPct.zhCerPct != null ? `${m.asrErrorPct.zhCerPct.toFixed(1)}%` : 'n/a';
    const e2ePct = m.e2eAccuracy && m.e2eAccuracy.judgePassRatePct != null ? `${m.e2eAccuracy.judgePassRatePct.toFixed(1)}%` : 'n/a';
    const churnMean = m.revisionChurn && m.revisionChurn.mean != null ? `${m.revisionChurn.mean.toFixed(1)}×` : 'n/a';
    const blanks = m.revisionChurn ? String(m.revisionChurn.blankBarFlashesTotal || 0) : '0';
    const maxUPct = m.vadFinalization && m.vadFinalization.maxUtterCutSharePct != null ? `${m.vadFinalization.maxUtterCutSharePct.toFixed(0)}%` : '0%';
    const e2eColor = (m.e2eAccuracy && m.e2eAccuracy.judgePassRatePct >= 80) ? '#4ADE80' : (m.e2eAccuracy && m.e2eAccuracy.judgePassRatePct >= 50) ? '#FBBF24' : '#F87171';

    push(`<text x="${cols[0].x}" y="${ry}" fill="#F4EFEA" font-size="10.5" font-weight="600" font-family="${font}">${escXml(c.label)}</text>`);
    push(`<text x="${cols[1].x}" y="${ry}" text-anchor="end" fill="#38BDF8" font-size="10.3" font-family="${mono}">${enWer}</text>`);
    push(`<text x="${cols[2].x}" y="${ry}" text-anchor="end" fill="#A78BFA" font-size="10.3" font-family="${mono}">${zhCer}</text>`);
    push(`<text x="${cols[3].x}" y="${ry}" text-anchor="end" fill="${e2eColor}" font-size="10.5" font-weight="700" font-family="${mono}">${e2ePct}</text>`);
    push(`<text x="${cols[4].x}" y="${ry}" text-anchor="end" fill="#E89B63" font-size="10.3" font-family="${mono}">${churnMean}</text>`);
    push(`<text x="${cols[5].x}" y="${ry}" text-anchor="end" fill="${Number(blanks) > 0 ? '#F87171' : '#4ADE80'}" font-size="10.3" font-family="${mono}">${blanks}</text>`);
    push(`<text x="${cols[6].x}" y="${ry}" text-anchor="end" fill="${parseFloat(maxUPct) > 70 ? '#FB923C' : '#A89E96'}" font-size="10.3" font-family="${mono}">${maxUPct}</text>`);
  });

  // Summary callout strip inside Panel 2 (bounded strictly within p2w-28 = 504px)
  const sumR2 = r2Report.summary || {};
  const batchEn = byCond.clean && byCond.clean.batchControlAsrErrorPct && byCond.clean.batchControlAsrErrorPct.enWerPct;
  const streamEn = byCond.clean && byCond.clean.asrErrorPct && byCond.clean.asrErrorPct.enWerPct;
  push(`<rect x="${p2x + 14}" y="${p2y + 186}" width="${p2w - 28}" height="64" rx="7" fill="#231D19" stroke="#3B2E26" stroke-width="1"/>`);
  push(`<text x="${p2x + 24}" y="${p2y + 205}" fill="#E89B63" font-size="10.2" font-weight="700" font-family="${font}">Key R2 Findings (Production Subtitles · Unmodified Code)</text>`);
  push(`<text x="${p2x + 24}" y="${p2y + 223}" fill="#D6CCC4" font-size="9.5" font-family="${font}">• Display: layout-caption ${r2Report.displayContract.layoutCaptionModule.compliancePct}% · Mac 2-line ${r2Report.displayContract.macBarLineBudget['mac_default_760_1.0x'].trWithin2LinesPct}% · Drops ${sumR2.totalSilentDroppedLines || 0} · Leaks ${sumR2.totalLeakedTimersAfterEnd || 0}</text>`);
  push(`<text x="${p2x + 24}" y="${p2y + 240}" fill="#D6CCC4" font-size="9.5" font-family="${font}">• Prod bugs: Batch EN ${batchEn != null ? batchEn.toFixed(1) : '?'}% → Bridge ${streamEn != null ? streamEn.toFixed(1) : '?'}% (RMS VAD cut) · ${(sumR2.overallRevisionChurn && sumR2.overallRevisionChurn.blankBarFlashesTotal) || 0} blank flashes</text>`);

  // ── Panel 3 (Bottom Full-Width): M2b Real-SA Non-FLEURS v2 4-Model Comparison ──
  const p3x = 28, p3y = 358, p3w = 1084, p3h = 278;
  push(`<rect x="${p3x}" y="${p3y}" width="${p3w}" height="${p3h}" rx="10" fill="#1C1815" stroke="#2B2420" stroke-width="1"/>`);
  push(`<text x="${p3x + 16}" y="${p3y + 24}" fill="#F4EFEA" font-size="12.5" font-weight="700" font-family="${font}">3. M2b Non-FLEURS v2 (Real On-Device Apple SA · 16 Items × N=2) vs. v1 Synthetic &amp; Phase 1 FLEURS</text>`);
  const saSum = m2bV2Report && m2bV2Report.dataset && m2bV2Report.dataset.saBenchmarkSummary;
  const subNote = saSum
    ? `0 FLEURS · 0 ASCEND · Real SA EN WER ${saSum.en8NoisyWerPct}% / ZH CER ${saSum.zh8NoisyCerPct}%`
    : '0 FLEURS · 0 ASCEND · Real Apple SA';
  push(`<text x="${p3x + p3w - 16}" y="${p3y + 24}" text-anchor="end" fill="#8E847C" font-size="10" font-family="${font}">${escXml(subNote)}</text>`);

  // Legend for Panel 3
  const leg3 = [
    { label: 'M2b v2 Real Apple SA (16 non-FLEURS)', color: '#E89B63' },
    { label: 'M2b v1 Synthetic Ceiling (12 non-FLEURS)', color: '#64748B' },
    { label: 'Phase 1 FLEURS P_CORRECT (12 FLEURS)', color: '#38BDF8' },
  ];
  leg3.forEach((lg, idx) => {
    const lx = p3x + 16 + idx * 278;
    push(`<rect x="${lx}" y="${p3y + 38}" width="10" height="10" rx="2" fill="${lg.color}"/>`);
    push(`<text x="${lx + 15}" y="${p3y + 47}" fill="#C8BEB6" font-size="10" font-family="${font}">${escXml(lg.label)}</text>`);
  });

  const models = (m2bV2Report && m2bV2Report.models) || [];
  const mBarX = p3x + 216;
  const mBarW = 540;
  const mRowY0 = p3y + 68;
  const mRowStep = 49;

  // Gridlines 0%, 25%, 50%, 75%, 100%
  [0, 25, 50, 75, 100].forEach((pct) => {
    const gx = mBarX + Math.round((pct / 100) * mBarW);
    push(`<line x1="${gx}" y1="${p3y + 60}" x2="${gx}" y2="${p3y + 258}" stroke="#2A231F" stroke-width="1"/>`);
    push(`<text x="${gx}" y="${p3y + 270}" text-anchor="middle" fill="#8E847C" font-size="9.5" font-family="${mono}">${pct}%</text>`);
  });

  models.forEach((m, mi) => {
    const ry = mRowY0 + mi * mRowStep;
    const v2Pct = m.overall && m.overall.score != null ? m.overall.score * 100 : 0;
    const v2Se = m.overall && m.overall.se != null ? m.overall.se * 100 : 0;
    const v1Pct = m.crossVersionComparison && m.crossVersionComparison.m2bV1SyntheticScore != null
      ? m.crossVersionComparison.m2bV1SyntheticScore * 100 : 0;
    const p1Pct = m.crossVersionComparison && m.crossVersionComparison.phase1FleursScore != null
      ? m.crossVersionComparison.phase1FleursScore * 100 : 0;

    push(`<text x="${mBarX - 12}" y="${ry + 14}" text-anchor="end" fill="#F4EFEA" font-size="10.8" font-weight="700" font-family="${font}">${escXml(m.label)}</text>`);
    push(`<text x="${mBarX - 12}" y="${ry + 28}" text-anchor="end" fill="#8E847C" font-size="9.2" font-family="${mono}">P50 ${m.latencyMs.p50 || 0}ms · fmt ${m.formatOkPct}% · entFail ${m.entityCheck.failRatePct}%</text>`);

    const w2 = Math.max(3, Math.round((v2Pct / 100) * mBarW));
    const w1 = Math.max(3, Math.round((v1Pct / 100) * mBarW));
    const wp = Math.max(3, Math.round((p1Pct / 100) * mBarW));

    push(`<rect x="${mBarX}" y="${ry}" width="${w2}" height="12" rx="2.5" fill="#E89B63"/>`);
    push(`<text x="${mBarX + w2 + 7}" y="${ry + 10}" fill="#F4EFEA" font-size="10" font-weight="700" font-family="${mono}">${v2Pct.toFixed(1)}% ±${v2Se.toFixed(1)}pp</text>`);

    push(`<rect x="${mBarX}" y="${ry + 15}" width="${w1}" height="9" rx="2" fill="#64748B"/>`);
    push(`<text x="${mBarX + w1 + 7}" y="${ry + 23}" fill="#94A3B8" font-size="9" font-family="${mono}">${v1Pct.toFixed(1)}%</text>`);

    push(`<rect x="${mBarX}" y="${ry + 27}" width="${wp}" height="9" rx="2" fill="#38BDF8"/>`);
    push(`<text x="${mBarX + wp + 7}" y="${ry + 35}" fill="#7DD3FC" font-size="9" font-family="${mono}">${p1Pct.toFixed(1)}%</text>`);
  });

  // Right-side summary badge inside Panel 3
  const boxX = p3x + 876, boxY = p3y + 68, boxW = 192, boxH = 186;
  push(`<rect x="${boxX}" y="${boxY}" width="${boxW}" height="${boxH}" rx="8" fill="#231D19" stroke="#3B2E26" stroke-width="1"/>`);
  push(`<text x="${boxX + 12}" y="${boxY + 22}" fill="#E89B63" font-size="10.5" font-weight="700" font-family="${font}">Spend &amp; Provenance</text>`);
  const r2Usd = r2Report.costUsd || 0;
  const m2bUsd = (m2bV2Report && m2bV2Report.costLedgerUsd && m2bV2Report.costLedgerUsd.totalUsd) || 0;
  const totalUsd = round4(r2Usd + m2bUsd);
  const hourlyDs = r2Report.byokHourlyCost && r2Report.byokHourlyCost.byModel
    ? (r2Report.byokHourlyCost.byModel.find((x) => x.id === 'deepseek-v4-flash') || {}).estimatedUsdPerHour
    : null;
  const linesBox = [
    `R2 Live BYOK: $${r2Usd.toFixed(4)}`,
    `M2b v2 BYOK:  $${m2bUsd.toFixed(4)}`,
    `Combined:     $${totalUsd.toFixed(4)} / $0.25`,
    `Free Credit:  $0.00`,
    `Human Review: 0 (20 exported)`,
    `Composite:    null (unblended)`,
    `Est. $/hr DS: ${hourlyDs != null ? '$' + hourlyDs.toFixed(4) : 'n/a'}`,
  ];
  linesBox.forEach((txt, i) => {
    push(`<text x="${boxX + 12}" y="${boxY + 46 + i * 20}" fill="${i === 3 ? '#4ADE80' : '#D6CCC4'}" font-size="9.6" font-family="${mono}">${escXml(txt)}</text>`);
  });

  // Footer
  push(`<text x="28" y="${H - 18}" fill="#8E847C" font-size="9.8" font-family="${font}">BelliedMonkey BM-Bench v2 Wave 2 · BEL-397 (2026-12-16) · self-measured · semanticHumanReview=0 · qualityPass=false · R2 strictly separated from R1</text>`);
  push(`</svg>`);
  return lines.join('\n') + '\n';
}

// ─── Blind Human Review Sheet Export (>= 20 Real Subtitle Outputs) ────────────

function buildBlindHumanReviewSheet(clipOutputs) {
  const lines = [
    '# BM-Realtime R2 · Blind Human Review Sheet (20 Real Subtitle Outputs)',
    '',
    '> **Honest Provenance (`SUP-13`)**: `semanticHumanReview = 0`, `qualityPass = false`.',
    '> All 20 rows below are REAL final displayed subtitle outputs produced by unmodified `src/app/listen-model.js` (`mode: \'subtitle\'`, `segRouteMode: \'legacy\'`) fed with REAL on-device Apple `SpeechAnalyzer` streaming events and live BYOK `deepseek-v4-flash`.',
    '> Model names, noise labels, and automated judge verdicts are intentionally hidden below so a human reviewer can score strictly from Authoritative Source vs. Displayed Bilingual Subtitle.',
    '',
    '## Scoring Rubric',
    '- Mark each row `PASS` or `FAIL` across: `meaning`, `entities_numbers`, `negation`, `omission`, `hallucination`, `terminology`, `fluency`.',
    '- Also rate `viewing_comfort` (`1–5`): whether sentence splitting & wording are comfortable to read live.',
    '',
    '| Blind ID | Direction | Audio Origin | Authoritative Source | Displayed Source (Post-SA/T) | Displayed Subtitle Translation (X) | Human Pass (Y/N) | Comfort (1-5) | Notes |',
    '|---|---|---|---|---|---|---|---|---|',
  ];

  // Deterministic blind order (hashed by clipId so conditions are interleaved)
  const ordered = clipOutputs.slice().sort((a, b) => sha256('blind|' + a.clipId).localeCompare(sha256('blind|' + b.clipId)));
  ordered.forEach((item, idx) => {
    const bid = `R2-HR-${String(idx + 1).padStart(2, '0')}`;
    const esc = (s) => String(s || '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
    lines.push(
      `| ${bid} | \`${item.srcLang}→${item.dstLang}\` | \`${item.audioOrigin}\` | ${esc(item.authoritativeSource)} | ${esc(item.combinedDisplayedSource)} | ${esc(item.combinedDisplayedTranslation)} |  |  |  |`
    );
  });
  lines.push('');
  return lines.join('\n');
}

// ─── Dry-Run & Offline Deterministic Mode ─────────────────────────────────────

function dryRunPlan({ capUsd = DEFAULT_CAP_USD } = {}) {
  return {
    ok: true,
    mode: 'dry-run',
    schema: 'belliedmonkey.bm-bench-realtime-subtitles.v1',
    suite: 'BM-Realtime',
    subSuite: 'R2_realtimeSubtitles',
    linear: 'BEL-397',
    compositeScore: null,
    freeCreditSpendUsd: 0,
    budgetCapUsd: capUsd,
    semanticHumanReview: 0,
    segRouteExpected: 'legacy',
    productionModules: [
      'src/app/listen-model.js (mode:subtitle, segRouteMode:legacy)',
      'app/listen-core.js (makeStreamCutter, makeIncremental, buildListenPrompt, parseListenReply)',
      'src/app/layout-caption.js (captionChromeForSubtitle, captionDeskBand)',
      'app/native/subtitle-bar.swift',
      'app/native/subtitle-pip.swift',
      'eval/bench/runners/sa-batch-mac.swift (--stream-bridge --include-events)',
    ],
    conditions: {
      clean: CLIP_SPECS.filter((x) => x.condition === 'clean').length,
      snr15: CLIP_SPECS.filter((x) => x.condition === 'snr15').length,
      snr8: CLIP_SPECS.filter((x) => x.condition === 'snr8').length,
      endurance15mMinSec: ENDURANCE_MIN_SEC,
      totalE2eClips: CLIP_SPECS.length,
    },
    snrProtocol: {
      levelsDb: [15, 8],
      profiles: ['music_bed', 'babble_cafe'],
      toleranceDb: 0.25,
    },
  };
}

async function runOfflineSelfCheck() {
  // Runs real production listen-model.js (mode:subtitle) + layout-caption.js + SNR 15/8 dB math at $0.00 without network/audio files
  const syntheticSpeech = new Float64Array(SAMPLE_RATE * 3);
  for (let i = SAMPLE_RATE * 0.4; i < SAMPLE_RATE * 2.6; i++) {
    const t = i / SAMPLE_RATE;
    syntheticSpeech[i] = 0.22 * (0.5 * Math.sin(2 * Math.PI * 240 * t) + 0.3 * Math.sin(2 * Math.PI * 680 * t));
  }
  const norm = CorpusBuilder.normalizeActiveDbfs(syntheticSpeech, -20.0, SAMPLE_RATE, { softLimit: true });
  const snrChecks = [];
  for (const prof of ['music_bed', 'babble_cafe']) {
    for (const snrDb of [15, 8]) {
      const seed = CorpusBuilder.hashSeed(SEED_R2, 'offline', prof, snrDb);
      const noise = CorpusBuilder.generateNoiseProfile(prof, norm.length, seed, norm, SAMPLE_RATE);
      const mix = CorpusBuilder.mixAtSnr(norm, noise, snrDb, SAMPLE_RATE);
      snrChecks.push({ profile: prof, targetSnrDb: snrDb, measuredSnrDb: mix.measuredSnrDb, snrErrorDb: mix.snrErrorDb });
    }
  }

  // Simulate realistic streaming partials + non-terminal final + sentence-end final through REAL listen-model.js
  const sampleClip = {
    id: 'offline-sample-en-zh',
    condition: 'offline-sim',
    srcLang: 'en',
    dstLang: 'zh-CN',
    locale: 'en-US',
  };
  const sampleSaResult = {
    hypothesis: 'Alloys are basically a mixture of two or more metals.',
    wallMs: 180,
    rtf: 0.03,
    rssMb: 28.0,
    finalizeStats: { speechOnsetSec: 0.2, finalizeByPauseCount: 1, finalizeByMaxUtterCount: 0, chunksTotal: 60, chunksAboveVadLevel: 40, chunksAboveVadPct: 66.7 },
    events: [
      { isFinal: false, text: 'Alloys are', start: 0.2, end: 1.0, fedAudioSec: 1.1, conf: -1, alts: [] },
      { isFinal: false, text: 'Alloys are basically a mixture', start: 0.2, end: 2.2, fedAudioSec: 2.3, conf: -1, alts: [] },
      { isFinal: true,  text: 'Alloys are basically a mixture', start: 0.2, end: 2.2, fedAudioSec: 2.4, conf: 0.91, alts: [] },
      { isFinal: false, text: 'of two or more metals.', start: 2.3, end: 3.8, fedAudioSec: 3.9, conf: -1, alts: [] },
      { isFinal: true,  text: 'of two or more metals.', start: 2.3, end: 3.8, fedAudioSec: 4.1, conf: 0.94, alts: [] },
    ],
  };

  const replay = await replayClipThroughListenModel({
    clip: sampleClip,
    saResult: sampleSaResult,
    mtMode: 'offline',
    usePacedAudioClock: true,
  });
  const displayContract = evaluateDisplayContract(replay.rows);

  return {
    ok: replay.segRoute === 'legacy' && replay.silentDroppedLines === 0 && displayContract.layoutCaptionModule.compliancePct === 100,
    mode: 'offline',
    costUsd: 0,
    freeCreditSpendUsd: 0,
    snrChecks,
    maxSnrErrorDb: Math.max(...snrChecks.map((x) => x.snrErrorDb)),
    replay,
    displayContract,
  };
}

// ─── Full Live Benchmark Execution (--run --cap=0.25) ─────────────────────────

async function runFullBenchmark({
  rootDir = ROOT,
  corpusDir = null,
  scratchDir = path.join(os.tmpdir(), 'bm-bench-r2-subtitles-scratch'),
  outPath = DEFAULT_OUT,
  chartPath = DEFAULT_CHART,
  capUsd = DEFAULT_CAP_USD,
  reuseSa = false,
  write = true,
} = {}) {
  const resolvedCorpusDir = resolveWave1CorpusDir(corpusDir);
  if (!resolvedCorpusDir) {
    throw new Error('Could not locate Wave 1 shared ASR corpus (MANIFEST.json). Pass --corpus-dir <path>.');
  }

  // Enforce combined cap across M2b v2 + R2 <= capUsd
  const m2bV2 = readJsonSafe(M2B_V2_PATH);
  const m2bV2Spend = (m2bV2 && m2bV2.costLedgerUsd && m2bV2.costLedgerUsd.totalUsd) || 0;
  const r2CapUsd = Math.max(0.02, round6(capUsd - m2bV2Spend));

  const keys = Byok.loadKeysFromDisk(rootDir);
  const liveCand = ModelMt.CANDIDATES.find((c) => c.id === LIVE_MT_CANDIDATE_ID);
  if (!liveCand) throw new Error(`Missing candidate ${LIVE_MT_CANDIDATE_ID}`);
  const liveCred = keys[liveCand.keySlot];
  if (!liveCred) throw new Error(`Missing BYOK key slot ${liveCand.keySlot}`);
  Byok.assertNotFreeCredit(liveCred, liveCand.url, liveCand.provider);

  console.log(`[R2] Materializing 20 short clips (Clean / 15 dB / 8 dB) + >15m endurance stream in scratch...`);
  const mat = materializeR2Audio({ corpusDir: resolvedCorpusDir, scratchDir });
  console.log(`[R2] SNR verification max error: ${mat.snrVerification.maxAbsSnrErrorDb} dB (tol <= 0.25 dB) | Endurance: ${mat.enduranceItem.durationSec}s`);

  const shortSaOutPath = path.join(scratchDir, 'r2-short-sa-out.json');
  const shortBatchOutPath = path.join(scratchDir, 'r2-short-sa-batch-control.json');
  const enduranceSaOutPath = path.join(scratchDir, 'r2-endurance-sa-out.json');

  let shortBatchSa = reuseSa ? readJsonSafe(shortBatchOutPath) : null;
  if (!shortBatchSa || !shortBatchSa.ok || (shortBatchSa.results || []).length !== mat.clipRecords.length) {
    console.log(`[R2] Running NO-BRIDGE Batch Apple SA control on 20 short clips (isolates PROD-R2-03 mid-stream finalize penalty)...`);
    shortBatchSa = runSaStreaming({
      manifestPath: mat.shortManifestPath,
      corpusDir: scratchDir,
      outPath: shortBatchOutPath,
      streamBridge: false,
      timeoutMs: 180000,
    });
  }
  const shortBatchById = new Map((shortBatchSa.results || []).map((r) => [r.id, r]));

  let shortSa = reuseSa ? readJsonSafe(shortSaOutPath) : null;
  if (!shortSa || !shortSa.ok || (shortSa.results || []).length !== mat.clipRecords.length) {
    console.log(`[R2] Running REAL on-device Apple SpeechAnalyzer 1.0x realtime streaming replay on 20 short clips (--pace-ms 100 --trail-silence-ms 500)...`);
    shortSa = runSaStreaming({
      manifestPath: mat.shortManifestPath,
      corpusDir: scratchDir,
      outPath: shortSaOutPath,
      streamBridge: true,
      paceMs: 100,
      trailSilenceMs: 500,
      timeoutMs: 420000,
    });
  }
  const shortSaById = new Map((shortSa.results || []).map((r) => [r.id, r]));

  let endSa = reuseSa ? readJsonSafe(enduranceSaOutPath) : null;
  if (!endSa || !endSa.ok || !(endSa.results || []).length) {
    console.log(`[R2] Running REAL on-device Apple SpeechAnalyzer streaming replay on ${mat.enduranceItem.durationSec}s (>15m) endurance stream...`);
    endSa = runSaStreaming({
      manifestPath: mat.enduranceManifestPath,
      corpusDir: scratchDir,
      outPath: enduranceSaOutPath,
      streamBridge: true,
      paceMs: 0,
      trailSilenceMs: 500,
      timeoutMs: 360000,
    });
  }
  const endSaResult = (endSa.results || [])[0];
  if (!endSaResult || endSaResult.status !== 'ok') {
    throw new Error(`SA failed on endurance stream: ${endSaResult && endSaResult.error}`);
  }

  // Track live BYOK spend accurately
  const mtCacheDir = path.join(rootDir, '.local', 'bm-bench-r2-cache');
  const spendState = { mtUsd: 0, judgeUsd: 0, totalUsd: 0 };

  // Replay all 20 short clips through REAL unmodified src/app/listen-model.js (mode:subtitle) + live BYOK deepseek-v4-flash
  console.log(`[R2] Replaying 20 clips through REAL production listen-model.js (mode:subtitle, segRoute:legacy) + live ${liveCand.model}...`);
  const clipOutputs = [];
  for (const clip of mat.clipRecords) {
    const saRes = shortSaById.get(clip.id);
    if (!saRes || saRes.status !== 'ok') {
      throw new Error(`SA failed on ${clip.id}: ${saRes && saRes.error}`);
    }
    const asrScore = ModelAsr.scoreUtterance(
      { id: clip.id, lang: clip.srcLang, metric: clip.srcLang === 'en' ? 'wer' : 'cer', reference: clip.reference, entities: clip.entities },
      saRes.hypothesis || '',
    );
    const batchRes = shortBatchById.get(clip.id);
    const batchAsrScore = ModelAsr.scoreUtterance(
      { id: clip.id, lang: clip.srcLang, metric: clip.srcLang === 'en' ? 'wer' : 'cer', reference: clip.reference, entities: clip.entities },
      (batchRes && batchRes.hypothesis) || '',
    );
    const rep = await replayClipThroughListenModel({
      clip,
      saResult: saRes,
      mtMode: 'live',
      liveCred,
      liveCand,
      mtCacheDir,
      spendState,
      capUsd: r2CapUsd,
      usePacedAudioClock: true,
    });
    clipOutputs.push(Object.assign({}, clip, rep, {
      authoritativeSource: clip.raw,
      batchControlHypothesis: (batchRes && batchRes.hypothesis) || '',
      batchControlAsrScore: {
        metric: batchAsrScore.metric,
        errors: batchAsrScore.errors,
        length: batchAsrScore.length,
        ratePct: batchAsrScore.length ? round2((batchAsrScore.errors / batchAsrScore.length) * 100) : null,
      },
      asrScore: {
        metric: asrScore.metric,
        errors: asrScore.errors,
        length: asrScore.length,
        ratePct: asrScore.length ? round2((asrScore.errors / asrScore.length) * 100) : null,
        entityHits: asrScore.entityHits,
        entityTotal: asrScore.entityTotal,
      },
    }));
  }

  console.log(`[R2] Running calibrated dual blind LLM judges (unified-v1) + entity-check.js on 20 displayed subtitle outputs...`);
  const judgeMeta = await judgeDisplayedOutputs(clipOutputs, { rootDir, spendState, capUsd: r2CapUsd, concurrency: 4 });

  // Compute true cached + fresh spend from disk ledger so reruns stay honest
  let diskMtUsd = 0;
  let diskJudgeUsd = 0;
  const walkUsd = (dir, acc) => {
    if (!fs.existsSync(dir)) return;
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) walkUsd(full, acc);
      else if (ent.name.endsWith('.json')) {
        const d = readJsonSafe(full);
        if (d && typeof d.costUsd === 'number') acc(d.costUsd);
      }
    }
  };
  walkUsd(path.join(mtCacheDir, 'r2-mt'), (c) => { diskMtUsd += c; });
  walkUsd(path.join(mtCacheDir, 'judges'), (c) => { diskJudgeUsd += c; });
  diskMtUsd = round6(diskMtUsd);
  diskJudgeUsd = round6(diskJudgeUsd);
  const r2TotalUsd = round6(diskMtUsd + diskJudgeUsd);

  // Replay >15m endurance stream through REAL production listen-model.js (mode:subtitle) at $0 (deterministic mock MT)
  console.log(`[R2] Replaying ${mat.enduranceItem.durationSec}s endurance stream (${(endSaResult.events || []).length} real SA events) through REAL listen-model.js ($0 mock MT)...`);
  const rssBeforeNodeMb = round2(process.memoryUsage().rss / (1024 * 1024));
  const endWall0 = Date.now();
  const enduranceReplay = await replayClipThroughListenModel({
    clip: {
      id: mat.enduranceItem.id,
      condition: 'endurance_15m',
      srcLang: 'en',
      dstLang: 'zh-CN',
      locale: 'en-US',
    },
    saResult: endSaResult,
    mtMode: 'offline',
    usePacedAudioClock: false,
  });
  const endJsWallMs = Date.now() - endWall0;
  const rssAfterNodeMb = round2(process.memoryUsage().rss / (1024 * 1024));

  // Aggregate per-condition R2 metrics (Clean / SNR 15 dB / SNR 8 dB)
  const aggregateCondition = (condKey) => {
    const items = clipOutputs.filter((x) => x.condition === condKey);
    const enItems = items.filter((x) => x.srcLang === 'en');
    const zhItems = items.filter((x) => x.srcLang === 'zh');
    const jaItems = items.filter((x) => x.srcLang === 'ja');
    const sumRate = (arr, field = 'asrScore') => {
      const errs = arr.reduce((a, x) => a + ((x[field] && x[field].errors) || 0), 0);
      const len = arr.reduce((a, x) => a + ((x[field] && x[field].length) || 0), 0);
      return len ? round2((errs / len) * 100) : null;
    };
    const allPassLats = items.flatMap((x) => x.latencyMs.passList || []);
    const judgeComplete = items.filter((x) => x.judge && x.judge.complete);
    const judgePass = judgeComplete.filter((x) => x.judge.pass).length;
    const entOk = items.filter((x) => x.entityCheck && x.entityCheck.status === 'ok').length;
    const entFail = items.filter((x) => x.entityCheck && x.entityCheck.status === 'fail').length;
    const pauseCuts = items.reduce((a, x) => a + ((x.finalizeStats && x.finalizeStats.finalizeByPauseCount) || 0), 0);
    const maxUtterCuts = items.reduce((a, x) => a + ((x.finalizeStats && x.finalizeStats.finalizeByMaxUtterCount) || 0), 0);
    const totalCuts = pauseCuts + maxUtterCuts;
    const aboveVadSum = items.reduce((a, x) => a + ((x.finalizeStats && x.finalizeStats.chunksAboveVadLevel) || 0), 0);
    const chunksSum = items.reduce((a, x) => a + ((x.finalizeStats && x.finalizeStats.chunksTotal) || 0), 0);

    return {
      clipCount: items.length,
      utteranceRowsEmitted: items.reduce((a, x) => a + x.rowsCount, 0),
      asrErrorPct: {
        enWerPct: sumRate(enItems, 'asrScore'),
        zhCerPct: sumRate(zhItems, 'asrScore'),
        jaCerPct: sumRate(jaItems, 'asrScore'),
      },
      batchControlAsrErrorPct: {
        enWerPct: sumRate(enItems, 'batchControlAsrScore'),
        zhCerPct: sumRate(zhItems, 'batchControlAsrScore'),
        jaCerPct: sumRate(jaItems, 'batchControlAsrScore'),
      },
      latencyMs: {
        firstVisible: statsSummary(items.map((x) => x.latencyMs.firstVisible)),
        firstTranslated: statsSummary(items.map((x) => x.latencyMs.firstTranslated)),
        pass: statsSummary(allPassLats),
        e2eStable: statsSummary(items.map((x) => x.latencyMs.e2eStable)),
      },
      revisionChurn: {
        mean: statsFloatSummary(items.map((x) => x.revisionChurn.rewritesPerUtterance)).mean,
        p50: statsFloatSummary(items.map((x) => x.revisionChurn.rewritesPerUtterance)).p50,
        p90: statsFloatSummary(items.map((x) => x.revisionChurn.rewritesPerUtterance)).p90,
        max: statsFloatSummary(items.map((x) => x.revisionChurn.rewritesPerUtterance)).max,
        totalVisibleUpdates: items.reduce((a, x) => a + x.revisionChurn.visibleUpdates, 0),
        trWipedToEmptyFlashesTotal: items.reduce((a, x) => a + x.revisionChurn.trWipedToEmptyFlashes, 0),
        blankBarFlashesTotal: items.reduce((a, x) => a + x.revisionChurn.blankBarFlashes, 0),
        outOfOrderRegressionsTotal: items.reduce((a, x) => a + x.revisionChurn.outOfOrderRegressions, 0),
      },
      vadFinalization: {
        finalizeByPauseCount: pauseCuts,
        finalizeByMaxUtterCount: maxUtterCuts,
        maxUtterCutSharePct: totalCuts ? round2((maxUtterCuts / totalCuts) * 100) : 0,
        chunksAboveVad012Pct: chunksSum ? round2((aboveVadSum / chunksSum) * 100) : 0,
      },
      e2eAccuracy: {
        judgedCount: judgeComplete.length,
        judgePassCount: judgePass,
        judgePassRatePct: judgeComplete.length ? round2((judgePass / judgeComplete.length) * 100) : null,
        entityCheckOkCount: entOk,
        entityCheckFailCount: entFail,
        entityCheckNoFailPct: items.length ? round2(((items.length - entFail) / items.length) * 100) : null,
      },
      silentDroppedLines: items.reduce((a, x) => a + x.silentDroppedLines, 0),
      failedLines: items.reduce((a, x) => a + x.failedLines, 0),
    };
  };

  const byCondition = {
    clean: aggregateCondition('clean'),
    snr15: aggregateCondition('snr15'),
    snr8: aggregateCondition('snr8'),
  };

  const allDisplayedRows = clipOutputs.flatMap((x) => x.rows);
  const displayContract = evaluateDisplayContract(allDisplayedRows);

  // Hourly BYOK cost from measured live token consumption
  const totalLiveAudioSec = clipOutputs.reduce((a, x) => a + x.durationSec, 0);
  const totalLivePromptTok = clipOutputs.reduce((a, x) => a + x.tokens.prompt, 0);
  const totalLiveCompTok = clipOutputs.reduce((a, x) => a + x.tokens.completion, 0);
  const byokHourlyCost = estimateByokHourlyCosts(totalLiveAudioSec, totalLivePromptTok, totalLiveCompTok);

  // Empirically documented production subtitle bugs observed during this real run
  const totalBlankFlashesShort = clipOutputs.reduce((a, x) => a + x.revisionChurn.blankBarFlashes, 0);
  const totalTrWipesShort = clipOutputs.reduce((a, x) => a + x.revisionChurn.trWipedToEmptyFlashes, 0);
  const totalOutOfOrderShort = clipOutputs.reduce((a, x) => a + x.revisionChurn.outOfOrderRegressions, 0);
  const totalIncCalls = clipOutputs.reduce((a, x) => a + x.incTelemetry.incTranslateCalls, 0);
  const totalIncDiscarded = clipOutputs.reduce((a, x) => a + x.incTelemetry.incDiscardedOrOverwritten, 0);
  const sampleEnDownloadingLabel = (clipOutputs.find((x) => x.srcLang === 'en') || {}).downloadingLabel || '';
  const productionBugsUncovered = [
    {
      id: 'PROD-R2-01',
      severity: 'high',
      location: 'src/app/listen-model.js:2448,3526',
      title: 'refreshPartial() hardcodes subShow(partial, "", true) and inc.result discards paid incremental translation on any volatile token advance',
      observedInRun: {
        trWipedToEmptyFlashesShort20: totalTrWipesShort,
        trWipedToEmptyFlashesEndurance15m: enduranceReplay.revisionChurn.trWipedToEmptyFlashes,
        incCallsShort20: totalIncCalls,
        incDiscardedOrOverwrittenShort20: totalIncDiscarded,
      },
      impact: 'Causes floating subtitle bar to jump between 2-line bilingual and 1-line untranslated layout on partial updates, and wastes paid incremental translation calls whenever speech resumes within API RTT.',
    },
    {
      id: 'PROD-R2-02',
      severity: 'high',
      location: 'src/app/listen-model.js:2428-2448,2900-2919',
      title: 'segBufferedText() ignores cutter.pending() in mode:subtitle, blanking the floating subtitle bar for up to 1.2s on non-terminal finals',
      observedInRun: {
        blankBarFlashesShort20: totalBlankFlashesShort,
        blankBarFlashesEndurance15m: enduranceReplay.revisionChurn.blankBarFlashes,
      },
      impact: 'When Apple SA emits a non-terminal final chunk (no sentence-ending period yet), intakeFinal deletes partialBy[base] and calls refreshPartial(), which passes empty orig/tr to NativeAudio.subtitleShow and flashes the bar back to "正在听系统声音…".',
    },
    {
      id: 'PROD-R2-03',
      severity: 'high',
      location: 'app/native/speech-bridge.swift:1683-1699',
      title: 'SpeechAnalyzer mid-stream finalize(through:) on raw rms > 0.012 / maxUtterMs=5000 causes 100% 5.0s guillotine cuts under noise AND corrupts/truncates right-context decoding even on clean speech',
      observedInRun: {
        cleanChunksAboveVadPct: byCondition.clean.vadFinalization.chunksAboveVad012Pct,
        snr15ChunksAboveVadPct: byCondition.snr15.vadFinalization.chunksAboveVad012Pct,
        snr8ChunksAboveVadPct: byCondition.snr8.vadFinalization.chunksAboveVad012Pct,
        cleanMaxUtterCutSharePct: byCondition.clean.vadFinalization.maxUtterCutSharePct,
        snr15MaxUtterCutSharePct: byCondition.snr15.vadFinalization.maxUtterCutSharePct,
        snr8MaxUtterCutSharePct: byCondition.snr8.vadFinalization.maxUtterCutSharePct,
        cleanBatchControlEnWerPct: byCondition.clean.batchControlAsrErrorPct.enWerPct,
        cleanStreamBridgeEnWerPct: byCondition.clean.asrErrorPct.enWerPct,
        cleanBatchControlZhCerPct: byCondition.clean.batchControlAsrErrorPct.zhCerPct,
        cleanStreamBridgeZhCerPct: byCondition.clean.asrErrorPct.zhCerPct,
        cleanBatchControlJaCerPct: byCondition.clean.batchControlAsrErrorPct.jaCerPct,
        cleanStreamBridgeJaCerPct: byCondition.clean.asrErrorPct.jaCerPct,
      },
      impact: 'Background music or cafe/film noise at 15 dB and 8 dB keeps RMS continuously above 0.012, forcing 100% 5.0s mid-sentence guillotine cuts. Worse, A/B replay against zero-mid-cut Apple SA proves that mid-stream analyzer.finalize(through:) at 1.0x realtime degrades Apple SA right-context decoding across the cut boundary and injects spurious periods (e.g. "中。过", "京都へ向けて。出発します。"), splitting single sentences into broken subtitle rows.',
    },
    {
      id: 'PROD-R2-04',
      severity: 'medium',
      location: 'src/app/listen-model.js:3123-3136',
      title: 'subFinal(row) has no monotonic rid guard against out-of-order concurrent passRow completions',
      observedInRun: {
        outOfOrderRegressionsShort20: totalOutOfOrderShort,
        outOfOrderRegressionsEndurance15m: enduranceReplay.revisionChurn.outOfOrderRegressions,
      },
      impact: 'When sentence N LLM translation finishes slower than sentence N+1, subFinal(row_N) arrives late and overwrites Mac MTSubtitleBar backwards with the older sentence and appends out-of-order in iOS MTSubtitlePip.finals.',
    },
    {
      id: 'PROD-R2-05',
      severity: 'low',
      location: 'src/app/listen-model.js:3215',
      title: 'subtitleLabels() downloading copy substitutes cfg.otherLang (target translation language) instead of cfg.myLang (video ASR language)',
      observedInRun: {
        enToZhDownloadingLabelObserved: sampleEnDownloadingLabel,
      },
      impact: 'During English->Chinese subtitle ASR pack download, the subtitle bar says it is downloading Chinese ("简体中文") recognition assets instead of English.',
    },
    {
      id: 'PROD-R2-06',
      severity: 'low',
      location: 'app/listen-core.js:1552',
      title: 'makeStreamCutter TERM regex lacks SEG_ABBR whitelist used by hardCutSentences',
      observedInRun: {
        ruleConfirmed: 'Mr. / Dr. / p.m. / U.S. split mid-sentence in mode:subtitle legacy cutter',
      },
      impact: 'Abbreviations with periods in videos/lectures split into standalone micro-subtitle rows and extra MT calls.',
    },
  ];

  const allPassLats = clipOutputs.flatMap((x) => x.latencyMs.passList || []);
  const allJudgeComplete = clipOutputs.filter((x) => x.judge && x.judge.complete);
  const allJudgePass = allJudgeComplete.filter((x) => x.judge.pass).length;

  const report = {
    schema: 'belliedmonkey.bm-bench-realtime-subtitles.v1',
    generatedOn: '2026-12-16',
    benchVersion: '2.0.0-wave2',
    suite: 'BM-Realtime',
    subSuite: 'R2_realtimeSubtitles',
    linear: 'BEL-397',
    tracks: ['Track-P', 'Track-S'],
    provenance: 'self-measured',
    compositeScore: null,
    strictlySeparateFromR1: true,
    segRouteVerified: 'legacy',
    freeCreditSpendUsd: 0,
    semanticHumanReview: 0,
    qualityPass: false,
    budgetCapUsd: capUsd,
    costUsd: r2TotalUsd,
    combinedWave2Bel397CostUsd: round6(r2TotalUsd + m2bV2Spend),
    costLedgerUsd: {
      r2MtUsd: diskMtUsd,
      r2JudgeUsd: diskJudgeUsd,
      r2TotalUsd,
      m2bV2TotalUsd: m2bV2Spend,
      combinedBel397Usd: round6(r2TotalUsd + m2bV2Spend),
      combinedCapUsd: capUsd,
      freeCreditUsd: 0,
    },
    hostPlatform: {
      os: process.platform,
      arch: process.arch,
      node: process.version,
    },
    pipeline: {
      asrEngine: 'apple_speech_analyzer (on-device macOS SpeechTranscriber, sa-batch-mac.swift --stream-bridge)',
      subtitleStateMachine: 'src/app/listen-model.js (mode:subtitle, segRouteMode:legacy, T/X passRow)',
      layoutModule: 'src/app/layout-caption.js',
      mtModel: liveCand.model,
      mtProvider: liveCand.provider,
      judges: ModelMt.JUDGE_MODELS,
      judgePromptVersion: 'unified-v1',
      judgePromptSkeletonSha256: sha256(ModelMt.buildJudgePrompt('en', '{gold}', '{candidate}')),
      judgeCalls: judgeMeta.judgeCalls,
      judgeAgreementPct: judgeMeta.judgeAgreementPct,
    },
    snrVerification: mat.snrVerification,
    summary: {
      e2eClipsEvaluated: clipOutputs.length,
      utteranceRowsEmitted: allDisplayedRows.length,
      totalSilentDroppedLines: clipOutputs.reduce((a, x) => a + x.silentDroppedLines, 0) + enduranceReplay.silentDroppedLines,
      totalLeakedTimersAfterEnd: clipOutputs.reduce((a, x) => a + x.leakedTimersAfterEnd, 0) + enduranceReplay.leakedTimersAfterEnd,
      overallLatencyMs: {
        firstVisible: statsSummary(clipOutputs.map((x) => x.latencyMs.firstVisible)),
        firstTranslated: statsSummary(clipOutputs.map((x) => x.latencyMs.firstTranslated)),
        pass: statsSummary(allPassLats),
        e2eStable: statsSummary(clipOutputs.map((x) => x.latencyMs.e2eStable)),
      },
      overallRevisionChurn: {
        mean: statsFloatSummary(clipOutputs.map((x) => x.revisionChurn.rewritesPerUtterance)).mean,
        p50: statsFloatSummary(clipOutputs.map((x) => x.revisionChurn.rewritesPerUtterance)).p50,
        p90: statsFloatSummary(clipOutputs.map((x) => x.revisionChurn.rewritesPerUtterance)).p90,
        blankBarFlashesTotal: totalBlankFlashesShort,
        trWipedToEmptyFlashesTotal: totalTrWipesShort,
        outOfOrderRegressionsTotal: totalOutOfOrderShort,
      },
      overallE2eJudgePassPct: allJudgeComplete.length ? round2((allJudgePass / allJudgeComplete.length) * 100) : null,
      cleanE2eJudgePassPct: byCondition.clean.e2eAccuracy.judgePassRatePct,
      snr15E2eJudgePassPct: byCondition.snr15.e2eAccuracy.judgePassRatePct,
      snr8E2eJudgePassPct: byCondition.snr8.e2eAccuracy.judgePassRatePct,
    },
    byCondition,
    endurance15m: {
      id: mat.enduranceItem.id,
      track: 'Track-S',
      audioOrigin: mat.enduranceItem.audioOrigin,
      audioDurationSec: mat.enduranceItem.durationSec,
      meetsMin900s: mat.enduranceItem.durationSec >= ENDURANCE_MIN_SEC,
      mtMode: 'deterministic-offline-mock-zero-usd',
      mtCostUsd: 0,
      saWallSec: round2(endSaResult.wallMs / 1000),
      saRtf: endSaResult.rtf,
      saPeakRssMb: endSa.peakRssMb,
      saEventsTotal: (endSaResult.events || []).length,
      saVolatileEvents: (endSaResult.events || []).filter((e) => !e.isFinal).length,
      saFinalEvents: (endSaResult.events || []).filter((e) => e.isFinal).length,
      finalizeStats: endSaResult.finalizeStats,
      jsReplayWallMs: endJsWallMs,
      nodeRssBeforeMb: rssBeforeNodeMb,
      nodeRssAfterMb: rssAfterNodeMb,
      utteranceRowsEmitted: enduranceReplay.rowsCount,
      historyRollingCapVerified: enduranceReplay.rowsCount <= ListenCore.HISTORY_MAX,
      silentDroppedLines: enduranceReplay.silentDroppedLines,
      failedLines: enduranceReplay.failedLines,
      leakedTimersAfterEnd: enduranceReplay.leakedTimersAfterEnd,
      revisionChurn: enduranceReplay.revisionChurn,
      macBarLineBudgetDefault760: evaluateMacBarLineBudget(enduranceReplay.rows)['mac_default_760_1.0x'],
    },
    displayContract,
    byokHourlyCost,
    productionBugsUncovered,
    clips: clipOutputs.map((c) => ({
      id: c.clipId,
      condition: c.condition,
      track: c.track,
      srcLang: c.srcLang,
      dstLang: c.dstLang,
      audioOrigin: c.audioOrigin,
      noiseProfile: c.noiseProfile,
      targetSnrDb: c.targetSnrDb,
      measuredSnrDb: c.measuredSnrDb,
      snrErrorDb: c.snrErrorDb,
      durationSec: c.durationSec,
      asrScore: c.asrScore,
      saHypothesis: c.saHypothesis,
      saWallMs: c.saWallMs,
      saRtf: c.saRtf,
      saEventsCount: c.saEventsCount,
      finalizeStats: c.finalizeStats,
      rowsCount: c.rowsCount,
      displayedSource: c.combinedDisplayedSource,
      displayedTranslation: c.combinedDisplayedTranslation,
      latencyMs: {
        firstVisible: c.latencyMs.firstVisible,
        firstTranslated: c.latencyMs.firstTranslated,
        passP50: c.latencyMs.passP50,
        e2eStable: c.latencyMs.e2eStable,
      },
      revisionChurn: c.revisionChurn,
      entityCheck: c.entityCheck,
      judge: c.judge,
      silentDroppedLines: c.silentDroppedLines,
      mtCostUsd: c.mtCostUsd,
    })),
    limitations: [
      'Live Mac Core Audio system tap (CMSampleBuffer / ScreenCaptureKit permission) and physical iPhone AVPictureInPictureController visual rendering belong to daytime verify-app visual/audio sessions (DEV-01); this runner exercises real on-device Apple SpeechAnalyzer + real unmodified JS state machine + static Swift display contract.',
      'Japanese clean/noisy clips (b1-ja-01, b1-ja-02) from the shared Wave 1 corpus are honestly tagged audioOrigin=deterministic-tts-to-sa; EN and ZH clips use real human FLEURS recordings (audioOrigin=real-human-fleurs).',
      '15-minute endurance (Track-S) streams real Apple SpeechAnalyzer events through real listen-model.js using deterministic offline mock MT ($0.00) to isolate endurance stability, RSS, and drop rate without burning API spend.',
      'semanticHumanReview=0 and qualityPass=false: automated quality uses entity-check.js + calibrated dual blind LLM judges (unified-v1 SHA 2fa67bbe); a 20-sentence blind human review sheet is exported for manual verification.',
    ],
  };

  if (write) {
    writeJsonAtomic(outPath, report);
    if (chartPath && m2bV2) {
      fs.mkdirSync(path.dirname(chartPath), { recursive: true });
      fs.writeFileSync(chartPath, renderR2AndM2bChartSvg(report, m2bV2), 'utf8');
    }
  }
  return { report, clipOutputs };
}

async function main() {
  const args = process.argv.slice(2);
  const dryRun = args.includes('--dry-run');
  const offline = args.includes('--offline');
  const doRun = args.includes('--run');
  const reuseSa = args.includes('--reuse-sa');
  const capArg = args.find((a) => a.startsWith('--cap='));
  const capUsd = capArg ? Number(capArg.slice(6)) : DEFAULT_CAP_USD;
  const corpusIdx = args.indexOf('--corpus-dir');
  const corpusDir = (corpusIdx >= 0 && args[corpusIdx + 1]) ? path.resolve(args[corpusIdx + 1]) : null;
  const scratchIdx = args.indexOf('--scratch');
  const scratchDir = (scratchIdx >= 0 && args[scratchIdx + 1]) ? path.resolve(args[scratchIdx + 1]) : undefined;

  if (dryRun || (!offline && !doRun)) {
    const plan = dryRunPlan({ capUsd });
    console.log(JSON.stringify(plan, null, 2));
    return;
  }

  if (offline) {
    const res = await runOfflineSelfCheck();
    console.log(`BM-Realtime R2 offline self-check: ok=${res.ok} | segRoute=${res.replay.segRoute} | maxSnrErr=${res.maxSnrErrorDb}dB | layoutCaption=${res.displayContract.layoutCaptionModule.compliancePct}% | silentDrops=${res.replay.silentDroppedLines} | churn=${res.replay.revisionChurn.rewritesPerUtterance}x | blankFlashes=${res.replay.revisionChurn.blankBarFlashes}`);
    if (!res.ok) process.exit(1);
    return;
  }

  const { report, clipOutputs } = await runFullBenchmark({ corpusDir, scratchDir, capUsd, reuseSa, write: true });
  // Also write blind human review sheet into experiment archive directory
  const expDir = path.join(ROOT, 'docs', 'qa', 'experiments', 'bm-bench-r2-subtitles-20261216');
  fs.mkdirSync(expDir, { recursive: true });
  fs.writeFileSync(path.join(expDir, 'human-review-sheet-20.md'), buildBlindHumanReviewSheet(clipOutputs), 'utf8');

  console.log(`\nBM-Realtime R2 complete -> ${path.relative(ROOT, DEFAULT_OUT)}`);
  console.log(`  Cost: R2=$${report.costUsd} + M2b_v2=$${report.costLedgerUsd.m2bV2TotalUsd} = Combined $${report.combinedWave2Bel397CostUsd} <= $${capUsd} ($0 free credit)`);
  console.log(`  Latency (overall): firstVisible P50=${report.summary.overallLatencyMs.firstVisible.p50}ms P90=${report.summary.overallLatencyMs.firstVisible.p90}ms | pass P50=${report.summary.overallLatencyMs.pass.p50}ms P90=${report.summary.overallLatencyMs.pass.p90}ms`);
  console.log(`  Churn: mean=${report.summary.overallRevisionChurn.mean}x P90=${report.summary.overallRevisionChurn.p90}x | blankBarFlashes=${report.summary.overallRevisionChurn.blankBarFlashesTotal} | trWipedFlashes=${report.summary.overallRevisionChurn.trWipedToEmptyFlashesTotal}`);
  console.log(`  E2E Judge Pass: Clean=${report.summary.cleanE2eJudgePassPct}% | 15dB=${report.summary.snr15E2eJudgePassPct}% | 8dB=${report.summary.snr8E2eJudgePassPct}%`);
  console.log(`  Endurance (${report.endurance15m.audioDurationSec}s): SA RTF=${report.endurance15m.saRtf} | SA RSS=${report.endurance15m.saPeakRssMb}MB | drops=${report.endurance15m.silentDroppedLines} | leakedTimers=${report.endurance15m.leakedTimersAfterEnd}`);
}

if (require.main === module) {
  main().catch((e) => {
    console.error(e && e.stack ? e.stack : String(e));
    process.exit(1);
  });
}

module.exports = {
  ROOT,
  DEFAULT_OUT,
  DEFAULT_CHART,
  CLIP_SPECS,
  ENDURANCE_MIN_SEC,
  createVirtualClock,
  bootRealSubtitleModel,
  computeRevisionChurn,
  estimateLineCount,
  evaluateMacBarLineBudget,
  evaluateDisplayContract,
  replayClipThroughListenModel,
  renderR2AndM2bChartSvg,
  buildBlindHumanReviewSheet,
  dryRunPlan,
  runOfflineSelfCheck,
  runFullBenchmark,
};
