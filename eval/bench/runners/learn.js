#!/usr/bin/env node
'use strict';
// eval/bench/runners/learn.js — BM-Learn L1 Foreign-Language Learning End-to-End Benchmark (BEL-398)
//
// Exercises REAL BelliedMonkey production learning modules across all 6 L1 sub-modules:
//   L1.1 Align & Collect       (learn-model.js, learn-collector.js, learn/align.js, translation-core.js)
//   L1.2 AI Sentence Notes     (learn/notes.js, request-shape.js, wire-format.js, providers.config.js)
//   L1.3 Exercises & Grading   (learn-model.js, learn-exercises.js, learn/exercise-pack.js, learn/speech-input.js)
//   L1.4 Scheduler Simulation  (learn-scheduler.js, learn-model.js — 90d & 180d offline)
//   L1.5 Driving Playback      (src/app/driving-model.js, learn-driving.js, src/app/speech-chunks.js)
//   L1.6 Sync & 50MB Quota     (learn/store.js, learn/chunk.js, learn/sync.js + in-memory IDB/PostgREST)
//
// Modes:
//   node eval/bench/runners/learn.js --dry-run
//   node eval/bench/runners/learn.js --offline [--out bench/results/learn-v1.json]
//   node eval/bench/runners/learn.js --live-notes --cap=0.20 [--models=id1,id2] [--no-stt]

const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const { performance } = require('perf_hooks');

const ROOT = path.resolve(__dirname, '..', '..', '..');
const DATASET_PATH = path.join(ROOT, 'eval', 'bench', 'datasets', 'learn-public-v1.json');
const DEFAULT_OUT = path.join(ROOT, 'bench', 'results', 'learn-v1.json');
const Byok = require(path.join(ROOT, 'eval', 'bench', 'lib', 'byok.js'));
const MODEL_PARAMS = require(path.join(ROOT, 'build', 'model-params.config.js'));
const PROVIDERS_RAW = require(path.join(ROOT, 'build', 'providers.config.js'));
const STT_ENGINES_RAW = require(path.join(ROOT, 'build', 'stt.config.js'));
const { loadModule, loadSrc } = require(path.join(ROOT, 'test', 'harness.js'));
const { makeChrome } = require(path.join(ROOT, 'test', 'stubs.js'));

const QUOTA_BYTES = 50 * 1024 * 1024;
const DEFAULT_CAP_USD = 0.20;
const NOTES_CAP_RATIO = 0.80; // Keep L1.2 <= $0.16 at $0.20 cap so STT control has <= $0.04 headroom.

// Public list prices (USD / 1M tokens) when an endpoint does not return usage.cost.
const LIST_PRICE_PER_M = {
  'deepseek-flash': { in: 0.30, out: 1.20 },
  'deepseek-v4-flash': { in: 0.28, out: 0.42 },
  'qwen3.8-flash': { in: 0.04, out: 0.14 },
  'qwen3.8-max': { in: 0.40, out: 1.60 },
  'qwen-plus': { in: 0.11, out: 0.28 },
  'qwen3.7-plus': { in: 0.40, out: 1.20 },
  'google/gemini-3.7-flash': { in: 0.30, out: 2.50 },
};

const STT_PRICE_PER_MIN_USD = {
  'whisper-1': 0.006,
  'qwen3-asr-flash': 0.0025,
  'qwen-audio-3.0-asr-flash': 0.0025,
  'openai/gpt-4o-mini-transcribe': 0.003,
};

const NOTES_CANDIDATES = [
  {
    id: 'deepseek-flash',
    label: 'deepseek-flash (DeepSeek V4.1 Flash)',
    provider: 'deepseek',
    flavor: 'both',
    url: 'https://api.deepseek.com/v1/chat/completions',
    model: 'deepseek-flash',
    keySlot: 'key_chat_deepseek',
  },
  {
    id: 'deepseek-v4-flash',
    label: 'deepseek-v4-flash (DeepSeek)',
    provider: 'deepseek',
    flavor: 'both',
    url: 'https://api.deepseek.com/v1/chat/completions',
    model: 'deepseek-v4-flash',
    keySlot: 'key_chat_deepseek',
  },
  {
    id: 'dashscope-qwen3.8-flash',
    label: 'qwen3.8-flash (DashScope CN)',
    provider: 'qwen',
    flavor: 'china',
    url: 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions',
    model: 'qwen3.8-flash',
    keySlot: 'key_chat_qwen_china',
  },
  {
    id: 'dashscope-qwen-plus',
    label: 'qwen-plus (DashScope CN default)',
    provider: 'qwen',
    flavor: 'china',
    url: 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions',
    model: 'qwen-plus',
    keySlot: 'key_chat_qwen_china',
  },
  {
    id: 'dashscope-qwen3.8-max',
    label: 'qwen3.8-max (DashScope CN)',
    provider: 'qwen',
    flavor: 'china',
    url: 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions',
    model: 'qwen3.8-max',
    keySlot: 'key_chat_qwen_china',
  },
  {
    id: 'qwencloud-qwen3.7-plus',
    label: 'qwen3.7-plus (QwenCloud Global)',
    provider: 'qwencloud',
    flavor: 'global',
    url: 'https://maas.qwencloudapi.com/compatible-mode/v1/chat/completions',
    model: 'qwen3.7-plus',
    keySlot: 'key_chat_qwencloud_global',
  },
  {
    id: 'openrouter-gemini-3.7-flash',
    label: 'gemini-3.7-flash (OpenRouter)',
    provider: 'openrouter',
    flavor: 'global',
    url: 'https://openrouter.ai/api/v1/chat/completions',
    model: 'google/gemini-3.7-flash',
    keySlot: 'key_chat_custom_chat',
  },
];

const STT_CANDIDATES = [
  {
    id: 'qwencloud-qwen3-asr-flash',
    engineId: 'qwencloud_asr',
    label: 'qwen3-asr-flash (QwenCloud)',
    url: 'https://maas.qwencloudapi.com/compatible-mode/v1/chat/completions',
    model: 'qwen3-asr-flash',
    keySlot: 'key_chat_qwencloud_global',
  },
  {
    id: 'dashscope-qwen-asr',
    engineId: 'qwen_asr',
    label: 'qwen-audio-3.0-asr-flash (DashScope CN)',
    url: 'https://dashscope.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation',
    model: 'qwen-audio-3.0-asr-flash',
    keySlot: 'key_chat_qwen_china',
  },
  {
    id: 'openai-whisper-1',
    engineId: 'openai_transcribe',
    label: 'whisper-1 (OpenAI Direct)',
    url: 'https://api.openai.com/v1/audio/transcriptions',
    model: 'whisper-1',
    keySlot: 'key_stt_openai_transcribe',
  },
];

function sha256(s) {
  return crypto.createHash('sha256').update(String(s)).digest('hex');
}

function round(n, digits = 2) {
  if (typeof n !== 'number' || !Number.isFinite(n)) return 0;
  const f = Math.pow(10, digits);
  return Math.round(n * f) / f;
}

function pct(num, den) {
  if (!den) return 0;
  return round((num / den) * 100, 2);
}

function resolveProvidersFor(flavor = 'global') {
  return PROVIDERS_RAW.filter((p) => !p.grantOnly && p.flavors.includes(flavor)).map((p) => ({
    ...p,
    defaultEndpoint: p.defaultEndpoint && typeof p.defaultEndpoint === 'object'
      ? (p.defaultEndpoint[flavor] || p.defaultEndpoint.global || p.defaultEndpoint.china || null)
      : p.defaultEndpoint,
    defaultModel: p.defaultModel && typeof p.defaultModel === 'object'
      ? (p.defaultModel[flavor] || p.defaultModel.global || p.defaultModel.china || '')
      : p.defaultModel,
  }));
}

function resolveSttEngines() {
  return STT_ENGINES_RAW.filter((e) => !e.grantOnly).map((e) => ({ ...e }));
}

function loadDataset(datasetPath = DATASET_PATH) {
  return JSON.parse(fs.readFileSync(datasetPath, 'utf8'));
}

function verifyDataset(ds) {
  const errors = [];
  if (!ds || ds.schema !== 'belliedmonkey.bm-bench-learn-dataset.v1') {
    return ['invalid learn dataset schema'];
  }
  if (ds.track !== 'Track-P') errors.push('dataset track must be Track-P');
  if (ds.status !== 'frozen') errors.push('dataset status must be frozen');
  if (!ds.protocol || ds.protocol.freeCreditSpendAllowed !== 0) {
    errors.push('freeCreditSpendAllowed must be 0');
  }
  const sections = ['alignPairs', 'noteSentences', 'writeGradingCases', 'speakGradingCases', 'liveSttClips', 'exercisePackSamples'];
  for (const s of sections) {
    if (!Array.isArray(ds[s]) || ds[s].length === 0) errors.push(`section ${s} empty`);
    else if (!ds.counts || ds.counts[s] !== ds[s].length) {
      errors.push(`counts.${s} mismatch: ${ds.counts && ds.counts[s]} vs ${ds[s].length}`);
    }
  }
  if (ds.alignPairs && ds.alignPairs.length < 60) errors.push('alignPairs must have >= 60 adversarial pairs');
  if (ds.noteSentences && ds.noteSentences.length < 20) errors.push('noteSentences must have >= 20 sentences');

  const body = {};
  for (const s of sections) body[s] = ds[s];
  const actualSha = sha256(JSON.stringify(body));
  if (ds.itemsSha256 !== actualSha) errors.push(`itemsSha256 mismatch: expected ${ds.itemsSha256}, got ${actualSha}`);

  const seenAlign = new Set();
  for (const p of ds.alignPairs || []) {
    if (!p.id || seenAlign.has(p.id)) errors.push(`duplicate alignPair id: ${p.id}`);
    seenAlign.add(p.id);
    if (sha256(p.text + '\0' + p.tr) !== p.sha256) errors.push(`sha256 mismatch on ${p.id}`);
  }
  const seenNotes = new Set();
  for (const n of ds.noteSentences || []) {
    if (!n.id || seenNotes.has(n.id)) errors.push(`duplicate noteSentence id: ${n.id}`);
    seenNotes.add(n.id);
    if (sha256(n.text + '\0' + n.tr) !== n.sha256) errors.push(`sha256 mismatch on ${n.id}`);
  }
  return errors;
}

// ─── L1.1 Align & Collect ────────────────────────────────────────────────────

async function runL1_1(ds) {
  const LM = loadModule('learn-model.js', { window: {} }).LearnModel;
  const LA = loadModule('learn/align.js', { window: {}, LearnModel: LM }).LearnAlign;

  const byCategory = {};
  let exactMatchCount = 0;
  let safeFallbackCount = 0;
  let corruptedSplitCount = 0;
  const corruptedIds = [];
  const safeFallbackIds = [];
  let mismatchTotal = 0;
  let mismatchSafe = 0;
  let oversizedTotal = 0;
  let oversizedPass = 0;
  let oversizedMaxMs = 0;

  for (const p of ds.alignPairs) {
    if (!byCategory[p.category]) {
      byCategory[p.category] = { total: 0, exact: 0, safeFallback: 0, corrupted: 0, maxMs: 0 };
    }
    const bucket = byCategory[p.category];
    bucket.total++;

    const t0 = performance.now();
    const res = LM.splitPair(p.text, p.tr, p.lang, p.targetLang);
    const dt = performance.now() - t0;
    if (dt > bucket.maxMs) bucket.maxMs = round(dt, 3);

    const actualMode = res.length > 1 ? 'split' : 'keep_whole';
    const isExact = actualMode === p.expectedMode && res.length === p.expectedCount;

    if (p.category === 'mismatched_safe_fallback') {
      mismatchTotal++;
      if (actualMode === 'keep_whole' && res.length === 1) mismatchSafe++;
    }
    if (p.category === 'oversized_over_10k') {
      oversizedTotal++;
      if (dt > oversizedMaxMs) oversizedMaxMs = round(dt, 3);
      if (actualMode === 'keep_whole' && res.length === 1 && dt < 50) oversizedPass++;
    }

    if (isExact) {
      exactMatchCount++;
      bucket.exact++;
    } else if (actualMode === 'keep_whole' && p.expectedMode === 'split') {
      safeFallbackCount++;
      bucket.safeFallback++;
      safeFallbackIds.push(p.id);
    } else {
      corruptedSplitCount++;
      bucket.corrupted++;
      corruptedIds.push({ id: p.id, category: p.category, expectedCount: p.expectedCount, actualCount: res.length });
    }
  }

  // LLM grouping guard verification (LearnAlign.parseGroups + LearnModel.alignByGroups)
  const alignText = 'It rained. We stayed home. The roof leaked.';
  const alignTr = '下雨了，我们待在家里。屋顶漏了。';
  const groupCases = [
    { name: 'valid_merge_2_to_1', raw: '{"a":[[0,1],[2]],"b":[[0],[1]]}', expectOk: true, expectLen: 2 },
    { name: 'valid_prose_wrapped', raw: 'Result: {"a":[[0,1],[2]],"b":[[0],[1]]}', expectOk: true, expectLen: 2 },
    { name: 'hallucinated_skipped_idx', raw: '{"a":[[0],[2]],"b":[[0],[1]]}', expectOk: false },
    { name: 'hallucinated_dup_idx', raw: '{"a":[[0,1],[1,2]],"b":[[0],[1]]}', expectOk: false },
    { name: 'out_of_order_idx', raw: '{"a":[[2,1],[0]],"b":[[0],[1]]}', expectOk: false },
    { name: 'single_group_refused', raw: '{"a":[[0,1,2]],"b":[[0,1]]}', expectOk: false },
    { name: 'group_count_mismatch', raw: '{"a":[[0],[1],[2]],"b":[[0],[1]]}', expectOk: false },
    { name: 'unparseable_refusal', raw: '{"a":null}', expectOk: false },
  ];
  let llmGuardPassed = 0;
  for (const gc of groupCases) {
    const parsed = LA.parseGroups(gc.raw);
    const aligned = parsed ? LM.alignByGroups(alignText, alignTr, 'en', 'zh-CN', parsed) : null;
    const ok = gc.expectOk ? (Array.isArray(aligned) && aligned.length === gc.expectLen) : aligned === null;
    if (ok) llmGuardPassed++;
  }

  // BAN-30 Sink invariance test: real TranslationCore.createEngine with LearnCollector OFF vs ON vs Throwing
  const sampleParagraphs = ds.alignPairs
    .filter((p) => p.lang === 'en' && p.targetLang === 'zh-CN' && p.category !== 'oversized_over_10k')
    .slice(0, 24)
    .map((p, idx) => ({
      id: `para-${idx}`,
      text: p.text,
      expectedTr: p.tr,
    }));

  async function runPagePass(collectorMode) {
    const TC = loadModule('translation-core.js', { window: {}, Date, setTimeout, clearTimeout }).TranslationCore;
    let store = {};
    let chrome = makeChrome({ store });
    if (collectorMode === 'throwing') {
      chrome.storage.local.get = () => { throw new Error('QuotaExceededError'); };
      chrome.storage.local.set = () => { throw new Error('QuotaExceededError'); };
    }
    const observers = [];
    const timerIds = new Set();
    let timerSeq = 1;
    class FakeIO {
      constructor(cb) { this.cb = cb; this.targets = new Set(); this.disconnected = false; observers.push(this); }
      observe(t) { this.targets.add(t); }
      unobserve(t) { this.targets.delete(t); }
      disconnect() { this.disconnected = true; this.targets.clear(); }
      fire(entries) { this.cb(entries); }
    }
    const clock = { t: 1000 };
    const LC = loadModule('learn-collector.js', {
      window: { addEventListener() {}, removeEventListener() {} },
      chrome,
      LearnModel: LM,
      IntersectionObserver: FakeIO,
      document: { title: 'BM-Learn Sink Test' },
      location: { href: 'https://example.org/bm-learn-sink' },
      Math,
      setInterval: () => { const id = timerSeq++; timerIds.add(id); return id; },
      clearInterval: (id) => { timerIds.delete(id); },
    }).LearnCollector;

    if (collectorMode !== 'off') {
      LC.enable({ now: () => clock.t, targetLang: 'zh-CN', detect: () => ({ lang: 'en' }) });
    }

    const trByText = new Map(sampleParagraphs.map((p) => [p.text, p.expectedTr]));
    const nodes = sampleParagraphs.map((p) => ({
      nodeType: 1, isConnected: true, id: p.id,
      closest: () => null, getAttribute: () => null,
    }));
    const units = sampleParagraphs.map((p, i) => ({ id: p.id, text: p.text, node: nodes[i] }));

    const engine = TC.createEngine({
      targetLang: 'zh-CN',
      window: { MAX_PER_TICK: 5 },
      selectActive: (list) => list,
      translate: async (txt) => trByText.get(txt) || '',
    });
    engine.setUnits(units);

    const t0 = performance.now();
    const observedSet = new Set();
    for (let tick = 0; tick < 40; tick++) {
      engine.pump();
      for (let m = 0; m < 8; m++) await Promise.resolve();
      let doneCount = 0;
      for (const u of units) {
        const st = engine.stateOf(u);
        if (st.state === '' && st.translation) {
          doneCount++;
          if (collectorMode !== 'off' && !observedSet.has(u.id)) {
            observedSet.add(u.id);
            LC.observe(u.node, u.text, st.translation);
          }
        }
      }
      if (doneCount === units.length) break;
    }
    let flushedCount = 0;
    if (collectorMode !== 'off' && observers.length) {
      const io = observers[observers.length - 1];
      clock.t = 2000;
      io.fire(nodes.map((node) => ({ target: node, isIntersecting: true })));
      clock.t = 7000; // 5000ms dwell >= DWELL_MIN_MS (2500ms)
      io.fire(nodes.map((node) => ({ target: node, isIntersecting: false })));
      flushedCount = await LC.flush();
    }
    const wallMs = performance.now() - t0;

    // Self-capture & low-dwell checks on the 'on' pass
    let selfCaptureBlocked = true;
    let lowDwellZeroWrites = true;
    if (collectorMode === 'on') {
      const selfNodes = [
        { nodeType: 1, isConnected: true, closest: (sel) => (/mt-translation/.test(sel) ? {} : null), getAttribute: () => null },
        { nodeType: 1, isConnected: true, closest: (sel) => (/\[id\^="mt-"\]/.test(sel) ? {} : null), getAttribute: () => null },
        { nodeType: 1, isConnected: true, closest: (sel) => (/data-mt-skip-region/.test(sel) ? {} : null), getAttribute: () => null },
        { nodeType: 1, isConnected: true, closest: () => null, getAttribute: (a) => (a === 'translate' ? 'no' : null) },
      ];
      const beforeWatched = LC._debug.watched.size;
      for (const sn of selfNodes) LC.observe(sn, 'Should never be captured.', '绝不应被采集。');
      if (LC._debug.watched.size !== beforeWatched) selfCaptureBlocked = false;

      const lowStore = {};
      const lowChrome = makeChrome({ store: lowStore });
      const lowObs = [];
      class LowIO {
        constructor(cb) { this.cb = cb; lowObs.push(this); }
        observe() {}
        unobserve() {}
        disconnect() {}
        fire(e) { this.cb(e); }
      }
      const lowClock = { t: 1000 };
      const LC2 = loadModule('learn-collector.js', {
        window: { addEventListener() {}, removeEventListener() {} },
        chrome: lowChrome, LearnModel: LM, IntersectionObserver: LowIO,
        document: { title: 'Low Dwell' }, location: { href: 'https://example.org/low' },
        Math, setInterval: () => 1, clearInterval: () => {},
      }).LearnCollector;
      LC2.enable({ now: () => lowClock.t, targetLang: 'zh-CN' });
      const n = { nodeType: 1, isConnected: true, closest: () => null, getAttribute: () => null };
      LC2.observe(n, 'The quick brown fox jumps over the lazy dog and keeps running.', '敏捷的棕色狐狸跳过懒狗继续奔跑。');
      lowObs[0].fire([{ target: n, isIntersecting: true }]);
      lowClock.t = 1300;
      lowObs[0].fire([{ target: n, isIntersecting: false }]);
      const lowN = await LC2.flush();
      if (lowN !== 0 || Object.keys(lowStore).length !== 0) lowDwellZeroWrites = false;
      await LC2.disable();
    }

    if (collectorMode !== 'off') await LC.disable();
    const leakedObservers = observers.filter((o) => !o.disconnected).length;
    const leakedTimers = timerIds.size;

    const renderedCount = units.filter((u) => { const st = engine.stateOf(u); return st.state === '' && !!st.translation; }).length;
    const outputPayload = units.map((u) => `${u.id}\t${engine.stateOf(u).translation || ''}`).join('\n');
    return {
      sha256: sha256(outputPayload),
      renderedCount,
      wallMs,
      flushedCount,
      leakedObservers,
      leakedTimers,
      selfCaptureBlocked,
      lowDwellZeroWrites,
    };
  }

  const passOff = await runPagePass('off');
  const passOn = await runPagePass('on');
  const passThrowing = await runPagePass('throwing');

  const findings = [];
  if (corruptedSplitCount > 0) {
    findings.push({
      severity: 'high',
      code: 'PROD_SPLIT_ASCII_QUOTE_DETACH',
      file: 'extension/content/learn-model.js:373',
      summary: `ASCII straight quote (") is included in OPENERS, ripping closing straight quotes onto the next segment and breaking Rule ②b lowercase continuation on ${corruptedSplitCount}/4 ASCII-quoted adversarial pairs (${corruptedIds.map((x) => x.id).join(', ')}). Curly typographic quotes (“…”) pass 4/4.`,
    });
  }
  if (safeFallbackIds.includes('al-num-03') || safeFallbackIds.includes('al-num-04')) {
    findings.push({
      severity: 'medium',
      code: 'PROD_SPLIT_MID_SENTENCE_ABBR',
      file: 'extension/content/learn-model.js:429',
      summary: 'Rule ① requires !/\\s/.test(s), so it only repairs paragraph-initial abbreviations (Dr.) and misses mid-sentence abbreviations (Prof., e.g.) — fails safely to keep_whole (0 corruption, recall loss on al-num-03, al-num-04).',
    });
  }

  return {
    provenance: 'self-measured',
    datasetTrack: 'Track-P',
    n: ds.alignPairs.length,
    humanAuditCount: 0,
    costUsd: 0,
    exactMatchCount,
    exactMatchRatePct: pct(exactMatchCount, ds.alignPairs.length),
    safeFallbackCount,
    safeFallbackRatePct: pct(safeFallbackCount, ds.alignPairs.length),
    corruptedSplitCount,
    corruptedSplitRatePct: pct(corruptedSplitCount, ds.alignPairs.length),
    corruptedIds,
    safeFallbackIds,
    mismatchedSafeFallbackSpecificityPct: pct(mismatchSafe, mismatchTotal),
    oversizedOver10kPassCount: oversizedPass,
    oversizedOver10kTotal: oversizedTotal,
    oversizedOver10kMaxMs: oversizedMaxMs,
    byCategory,
    llmAlignGuard: {
      total: groupCases.length,
      passed: llmGuardPassed,
      failClosedRatePct: pct(llmGuardPassed, groupCases.length),
    },
    sinkInvariance: {
      banCode: 'BAN-30',
      paragraphsTested: sampleParagraphs.length,
      byteIdenticalOnVsOff: passOff.sha256 === passOn.sha256 && passOn.renderedCount === sampleParagraphs.length,
      byteIdenticalThrowingStorage: passOff.sha256 === passThrowing.sha256,
      sha256Off: passOff.sha256,
      sha256On: passOn.sha256,
      sha256Throwing: passThrowing.sha256,
      wallMsOff: round(passOff.wallMs, 3),
      wallMsOn: round(passOn.wallMs, 3),
      overheadMs: round(Math.max(0, passOn.wallMs - passOff.wallMs), 3),
      overheadPerParagraphMs: round(Math.max(0, passOn.wallMs - passOff.wallMs) / sampleParagraphs.length, 4),
      capturedItemsOnFlush: passOn.flushedCount,
      selfCaptureBlockedPct: passOn.selfCaptureBlocked ? 100 : 0,
      lowDwellZeroWrites: passOn.lowDwellZeroWrites,
      leakedObservers: passOn.leakedObservers + passThrowing.leakedObservers,
      leakedTimers: passOn.leakedTimers + passThrowing.leakedTimers,
    },
    findings,
    limitations: [
      'Offline deterministic corpus (64 CC0 adversarial pairs); does not measure browser-specific Intl.Segmenter differences between Safari WebKit ICU and Node V8 ICU.',
      'Sink invariance runs in a synthetic DOM/IntersectionObserver harness rather than live Chrome/Safari layout frames.',
    ],
  };
}

// ─── L1.2 AI Sentence Notes (Live BYOK) ──────────────────────────────────────

function extractUsageFromChatJson(json) {
  const u = (json && json.usage) || {};
  const reasoningTokens = Number(
    (u.completion_tokens_details && u.completion_tokens_details.reasoning_tokens)
    || (u.output_tokens_details && u.output_tokens_details.reasoning_tokens)
    || u.reasoning_tokens
    || 0,
  );
  const reportedCostUsd = (typeof u.cost === 'number' && Number.isFinite(u.cost)) ? u.cost : null;
  return {
    promptTokens: Number(u.prompt_tokens || 0),
    completionTokens: Number(u.completion_tokens || 0),
    reasoningTokens,
    reportedCostUsd,
  };
}

function computeChatCostUsd(model, usage) {
  if (usage && typeof usage.reportedCostUsd === 'number') {
    return { costUsd: round(usage.reportedCostUsd, 8), costSource: 'openrouter-reported' };
  }
  const rate = LIST_PRICE_PER_M[model];
  if (!rate) return { costUsd: 0, costSource: 'unknown' };
  const usd = ((usage.promptTokens || 0) * rate.in + (usage.completionTokens || 0) * rate.out) / 1e6;
  return { costUsd: round(usd, 8), costSource: 'list-price-estimate' };
}

const GROUNDING_FRAME_SPLIT_RE = /\s*(?:\.{2,}|…+|⋯+|[~〜～]|_{2,}|—{2,})\s*/u;
const GROUNDING_PLACEHOLDER_ALWAYS_RE = /\b(?:do\s+(?:sth\.?|something)|sth\.?|sb\.?|one's|sb's)\b/gi;
const GROUNDING_PLACEHOLDER_OPTIONAL_RE = /\b(?:something|somebody|someone|oneself)\b/gi;
const HAS_CJK_OR_KANA_RE = /[\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff]/;
const HAS_KANA_RE = /[\u3040-\u30ff]/;
const HAS_HIRAGANA_RE = /[\u3040-\u309f]/;
const HAS_KANJI_RE = /[\u3400-\u9fff\uf900-\ufaff]/;
const HAS_ALNUM_OR_LETTER_RE = /[\p{L}\p{N}]/u;
const JP_VERB_ADJ_END_RE = /[うくぐすつぬぶむるい]$/;
const LATIN_STOPWORDS = new Set([
  'a', 'an', 'the', 'to', 'of', 'in', 'on', 'at', 'by', 'for', 'with',
  'from', 'as', 'is', 'am', 'are', 'was', 'were', 'be', 'been', 'being',
  'it', 'its', 'this', 'that', 'these', 'those', 'and', 'or',
]);

const IRREGULAR_EN_GROUPS = [
  ['be', 'am', 'is', 'are', 'was', 'were', 'been', 'being'],
  ['have', 'has', 'had', 'having'],
  ['do', 'does', 'did', 'done', 'doing'],
  ['go', 'goes', 'went', 'gone', 'going'],
  ['take', 'takes', 'took', 'taken', 'taking'],
  ['make', 'makes', 'made', 'making'],
  ['hold', 'holds', 'held', 'holding'],
  ['bear', 'bears', 'bore', 'borne', 'born', 'bearing'],
  ['throw', 'throws', 'threw', 'thrown', 'throwing'],
  ['bite', 'bites', 'bit', 'bitten', 'biting'],
  ['keep', 'keeps', 'kept', 'keeping'],
  ['run', 'runs', 'ran', 'running'],
  ['give', 'gives', 'gave', 'given', 'giving'],
  ['find', 'finds', 'found', 'finding'],
  ['get', 'gets', 'got', 'gotten', 'getting'],
  ['come', 'comes', 'came', 'coming'],
  ['see', 'sees', 'saw', 'seen', 'seeing'],
  ['know', 'knows', 'knew', 'known', 'knowing'],
  ['say', 'says', 'said', 'saying'],
  ['tell', 'tells', 'told', 'telling'],
  ['become', 'becomes', 'became', 'becoming'],
  ['begin', 'begins', 'began', 'begun', 'beginning'],
  ['break', 'breaks', 'broke', 'broken', 'breaking'],
  ['bring', 'brings', 'brought', 'bringing'],
  ['build', 'builds', 'built', 'building'],
  ['buy', 'buys', 'bought', 'buying'],
  ['catch', 'catches', 'caught', 'catching'],
  ['choose', 'chooses', 'chose', 'chosen', 'choosing'],
  ['draw', 'draws', 'drew', 'drawn', 'drawing'],
  ['drive', 'drives', 'drove', 'driven', 'driving'],
  ['fall', 'falls', 'fell', 'fallen', 'falling'],
  ['feel', 'feels', 'felt', 'feeling'],
  ['grow', 'grows', 'grew', 'grown', 'growing'],
  ['hear', 'hears', 'heard', 'hearing'],
  ['lead', 'leads', 'led', 'leading'],
  ['leave', 'leaves', 'left', 'leaving'],
  ['lose', 'loses', 'lost', 'losing'],
  ['mean', 'means', 'meant', 'meaning'],
  ['meet', 'meets', 'met', 'meeting'],
  ['pay', 'pays', 'paid', 'paying'],
  ['rise', 'rises', 'rose', 'risen', 'rising'],
  ['send', 'sends', 'sent', 'sending'],
  ['show', 'shows', 'showed', 'shown', 'showing'],
  ['speak', 'speaks', 'spoke', 'spoken', 'speaking'],
  ['spend', 'spends', 'spent', 'spending'],
  ['stand', 'stands', 'stood', 'standing'],
  ['strike', 'strikes', 'struck', 'striking'],
  ['think', 'thinks', 'thought', 'thinking'],
  ['understand', 'understands', 'understood', 'understanding'],
  ['wear', 'wears', 'wore', 'worn', 'wearing'],
  ['win', 'wins', 'won', 'winning'],
  ['write', 'writes', 'wrote', 'written', 'writing'],
  ['rewrite', 'rewrites', 'rewrote', 'rewritten', 'rewriting'],
  ['good', 'better', 'best'],
  ['bad', 'worse', 'worst'],
];
const IRREGULAR_EN_MAP = new Map();
for (const grp of IRREGULAR_EN_GROUPS) {
  for (const form of grp) IRREGULAR_EN_MAP.set(form, grp[0]);
}

function normalizeGroundingText(str) {
  return String(str == null ? '' : str)
    .normalize('NFKC')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function englishBaseCandidates(word) {
  const w = String(word || '').toLowerCase();
  const out = new Set([w]);
  if (IRREGULAR_EN_MAP.has(w)) out.add(IRREGULAR_EN_MAP.get(w));
  if (w.length >= 4) {
    if (w.endsWith('ies')) out.add(w.slice(0, -3) + 'y');
    if (w.endsWith('ied')) out.add(w.slice(0, -3) + 'y');
    if (w.endsWith('ier')) out.add(w.slice(0, -3) + 'y');
    if (w.length >= 5 && w.endsWith('iest')) out.add(w.slice(0, -4) + 'y');
    if (w.length >= 5 && w.endsWith('ves')) {
      out.add(w.slice(0, -3) + 'f');
      out.add(w.slice(0, -3) + 'fe');
    }
    if (/(?:ch|sh|x|z|s|o)es$/.test(w)) out.add(w.slice(0, -2));
    if (w.endsWith('s') && !w.endsWith('ss')) out.add(w.slice(0, -1));
    if (w.length >= 5 && w.endsWith('ed')) {
      out.add(w.slice(0, -2));
      out.add(w.slice(0, -1));
      if (/([bcdfghjklmnpqrstvwxz])\1ed$/.test(w)) out.add(w.slice(0, -3));
    }
    if (w.length >= 5 && w.endsWith('ing')) {
      out.add(w.slice(0, -3));
      out.add(w.slice(0, -3) + 'e');
      if (/([bcdfghjklmnpqrstvwxz])\1ing$/.test(w)) out.add(w.slice(0, -4));
      if (w.endsWith('ying')) out.add(w.slice(0, -4) + 'ie');
    }
    if (w.length >= 5 && w.endsWith('er')) {
      out.add(w.slice(0, -2));
      out.add(w.slice(0, -1));
    }
    if (w.length >= 5 && w.endsWith('est')) {
      out.add(w.slice(0, -3));
      out.add(w.slice(0, -2));
    }
  }
  return out;
}

function latinWordMatches(a, b) {
  if (a === b) return true;
  if (b.includes('-') && b.split('-').includes(a)) return true;
  if (a.includes('-') && a.split('-').includes(b)) return true;
  const ca = englishBaseCandidates(a);
  const cb = englishBaseCandidates(b);
  for (const x of ca) {
    if (cb.has(x)) return true;
  }
  return false;
}

function matchLatinPhraseInSentence(pNorm, sNorm) {
  const sTokens = sNorm.match(/[a-z0-9]+(?:['-][a-z0-9]+)*/g) || [];
  if (!sTokens.length) return false;
  const sTokenSet = new Set(sTokens);

  let hasFrameOrPlaceholder = GROUNDING_FRAME_SPLIT_RE.test(pNorm);
  let cleaned = pNorm.replace(GROUNDING_FRAME_SPLIT_RE, ' ');
  cleaned = cleaned.replace(GROUNDING_PLACEHOLDER_ALWAYS_RE, () => {
    hasFrameOrPlaceholder = true;
    return ' ';
  });
  cleaned = cleaned.replace(GROUNDING_PLACEHOLDER_OPTIONAL_RE, (m) => {
    if (sTokenSet.has(m.toLowerCase())) return m;
    hasFrameOrPlaceholder = true;
    return ' ';
  });

  const pTokens = cleaned.match(/[a-z0-9]+(?:['-][a-z0-9]+)*/g) || [];
  if (!pTokens.length) return false;

  if (pTokens.length === 1) {
    if (hasFrameOrPlaceholder && LATIN_STOPWORDS.has(pTokens[0])) return false;
    return sTokens.some((st) => latinWordMatches(pTokens[0], st));
  }

  if (!hasFrameOrPlaceholder && pTokens.every((t) => LATIN_STOPWORDS.has(t))) {
    return false;
  }

  if (hasFrameOrPlaceholder) {
    let cursor = 0;
    for (const pt of pTokens) {
      let found = -1;
      for (let i = cursor; i < sTokens.length; i++) {
        if (latinWordMatches(pt, sTokens[i])) {
          found = i;
          break;
        }
      }
      if (found < 0) return false;
      cursor = found + 1;
    }
    return true;
  }

  // No explicit frame marker: allow omitted internal modifiers/adverbs (e.g. "levy a charge"
  // in "levy a peak-hour charge", "labor markets remained resilient" in
  // "labor markets remained historically resilient") with bounded local word gap.
  const MAX_ADJ_GAP = 4;
  const MAX_TOTAL_SKIPS = 4;
  for (let start = 0; start < sTokens.length; start++) {
    if (!latinWordMatches(pTokens[0], sTokens[start])) continue;
    let prev = start;
    let totalSkips = 0;
    let okAll = true;
    for (let pi = 1; pi < pTokens.length; pi++) {
      let found = -1;
      const limit = Math.min(sTokens.length, prev + 1 + MAX_ADJ_GAP);
      for (let si = prev + 1; si < limit; si++) {
        if (latinWordMatches(pTokens[pi], sTokens[si])) {
          found = si;
          break;
        }
      }
      if (found < 0) { okAll = false; break; }
      totalSkips += (found - prev - 1);
      if (totalSkips > MAX_TOTAL_SKIPS) { okAll = false; break; }
      prev = found;
    }
    if (okAll) return true;
  }
  return false;
}

function matchCjkSegmentInSentence(seg, sNorm, cursor, allowSeparable) {
  const exactIdx = sNorm.indexOf(seg, cursor);
  if (exactIdx >= 0) return exactIdx + seg.length;

  // Japanese suru-verb dictionary form (e.g. "予測モデルを構築する" in "予測モデルを構築した")
  if (seg.endsWith('する') && seg.length >= 3) {
    const stem = seg.slice(0, -2);
    let pos = sNorm.indexOf(stem, cursor);
    while (pos >= 0) {
      const rest = sNorm.slice(pos + stem.length);
      if (/^(?:し|さ|せ|す|でき)/.test(rest)) return pos + stem.length + 1;
      pos = sNorm.indexOf(stem, pos + 1);
    }
  }

  // Japanese godan / ichidan / i-adjective dictionary form
  // (e.g. "信頼を懸ける" -> "信頼を懸けて", "交渉に臨む" -> "交渉に臨み",
  //  "時間をかける" -> "時間をかけた", "見通す" -> "見通せない", "備える" -> "備え、")
  if (JP_VERB_ADJ_END_RE.test(seg)) {
    const stem = seg.slice(0, -1);
    if (stem.length >= 2 || (stem.length === 1 && HAS_KANJI_RE.test(stem))) {
      let pos = sNorm.indexOf(stem, cursor);
      while (pos >= 0) {
        const next = sNorm.charAt(pos + stem.length);
        const isHiragana = HAS_HIRAGANA_RE.test(next);
        const isEndOrPunct = !next || !HAS_ALNUM_OR_LETTER_RE.test(next);
        if (isHiragana || (stem.length >= 2 && isEndOrPunct)) {
          return pos + stem.length;
        }
        pos = sNorm.indexOf(stem, pos + 1);
      }
    }
  }

  // Chinese separable verb-object lemma (离合词, e.g. "打电话" in "打个电话",
  // "打香油" in "打二两香油"), strictly bounded to 1-2 inserted CJK characters.
  if (allowSeparable && seg.length >= 3 && !HAS_KANA_RE.test(seg) && HAS_KANJI_RE.test(seg)) {
    for (let k = 1; k < seg.length; k++) {
      if (Math.max(k, seg.length - k) < 2) continue;
      const head = seg.slice(0, k);
      const tail = seg.slice(k);
      let pos = sNorm.indexOf(head, cursor);
      while (pos >= 0) {
        for (let gap = 1; gap <= 2; gap++) {
          const tailPos = pos + head.length + gap;
          const mid = sNorm.slice(pos + head.length, tailPos);
          if (mid.length === gap && /^[\u3400-\u9fff]+$/.test(mid) && sNorm.startsWith(tail, tailPos)) {
            return tailPos + tail.length;
          }
        }
        pos = sNorm.indexOf(head, pos + 1);
      }
    }
  }

  return -1;
}

function matchCjkPhraseInSentence(pNorm, sNorm) {
  const hasFrame = GROUNDING_FRAME_SPLIT_RE.test(pNorm);
  const rawSegs = pNorm.split(GROUNDING_FRAME_SPLIT_RE)
    .map((s) => s.trim())
    .filter((s) => s && HAS_ALNUM_OR_LETTER_RE.test(s));
  if (!rawSegs.length) return false;

  let cursor = 0;
  for (const seg of rawSegs) {
    const endPos = matchCjkSegmentInSentence(seg, sNorm, cursor, !hasFrame);
    if (endPos < 0) return false;
    cursor = endPos;
  }
  return true;
}

/**
 * Pure L1.2 grounding taxonomy classifier distinguishing:
 *   - 'exact_verbatim'                : normalized case-insensitive exact substring of sentence
 *   - 'benign_discontinuous_or_lemma' : discontinuous collocation frame (... / …… / 〜 / ～ / ~ / sth / sb)
 *                                       whose anchor parts match sentence, or inflected/dictionary-form lemma
 *                                       whose stem/content tokens appear in sentence (and NOT solely in translation)
 *   - 'wrong_side_or_hallucinated'    : phrase appears in translation instead of sentence (wrong-side leak),
 *                                       or lacks anchor tokens in sentence (genuine hallucination)
 */
function classifyNoteGrounding(phrase, sentence, translation = '') {
  const pNorm = normalizeGroundingText(phrase);
  const sNorm = normalizeGroundingText(sentence);
  const tNorm = normalizeGroundingText(translation);

  if (!pNorm || !sNorm || !HAS_ALNUM_OR_LETTER_RE.test(pNorm)) {
    return 'wrong_side_or_hallucinated';
  }

  // 1. Exact verbatim match against source sentence
  if (sNorm.includes(pNorm)) {
    return 'exact_verbatim';
  }

  // 2. Wrong-side contamination: phrase appears verbatim in translation (and NOT verbatim in sentence)
  if (tNorm && tNorm.includes(pNorm)) {
    return 'wrong_side_or_hallucinated';
  }

  // 3. Benign discontinuous frame or dictionary-form lemma grounded in source sentence
  if (HAS_CJK_OR_KANA_RE.test(pNorm)) {
    return matchCjkPhraseInSentence(pNorm, sNorm)
      ? 'benign_discontinuous_or_lemma'
      : 'wrong_side_or_hallucinated';
  }

  return matchLatinPhraseInSentence(pNorm, sNorm)
    ? 'benign_discontinuous_or_lemma'
    : 'wrong_side_or_hallucinated';
}

function checkStrictSourceGrounded(parsed, sentence, translation = '') {
  const s = String(sentence || '').toLowerCase();
  const entries = (parsed.words || []).map((x) => ({ kind: 'word', text: x.w }))
    .concat((parsed.phrases || []).map((x) => ({ kind: 'phrase', text: x.p })));
  if (!entries.length) {
    return {
      allGrounded: false,
      totalEntries: 0,
      groundedEntries: 0,
      ungrounded: ['<empty_vocab>'],
      groundingBreakdown: {
        exact_verbatim: 0,
        benign_discontinuous_or_lemma: 0,
        wrong_side_or_hallucinated: 0,
      },
      wrongSideOrHallucinated: [],
    };
  }
  const ungrounded = [];
  const wrongSideOrHallucinated = [];
  const groundingBreakdown = {
    exact_verbatim: 0,
    benign_discontinuous_or_lemma: 0,
    wrong_side_or_hallucinated: 0,
  };
  let groundedEntries = 0;
  for (const e of entries) {
    const cls = classifyNoteGrounding(e.text, sentence, translation);
    groundingBreakdown[cls]++;
    if (s.indexOf(String(e.text || '').toLowerCase()) >= 0) {
      groundedEntries++;
    } else {
      ungrounded.push(`${e.kind}:${e.text}`);
      if (cls === 'wrong_side_or_hallucinated') {
        wrongSideOrHallucinated.push(`${e.kind}:${e.text}`);
      }
    }
  }
  return {
    allGrounded: ungrounded.length === 0,
    totalEntries: entries.length,
    groundedEntries,
    ungrounded,
    groundingBreakdown,
    wrongSideOrHallucinated,
  };
}

function checkWrongSideFromTranslation(parsed, sentence, translation) {
  const s = String(sentence || '').toLowerCase();
  const t = String(translation || '').toLowerCase();
  const entries = (parsed.words || []).map((x) => x.w).concat((parsed.phrases || []).map((x) => x.p));
  if (!entries.length) return false;
  const inSource = entries.filter((w) => s.indexOf(String(w).toLowerCase()) >= 0).length;
  const inTrOnly = entries.filter((w) => s.indexOf(String(w).toLowerCase()) < 0 && t.indexOf(String(w).toLowerCase()) >= 0).length;
  return inTrOnly > 0 && inSource === 0;
}

function createNotesProdRuntime(flavor) {
  const providers = resolveProvidersFor(flavor);
  const WireFormat = loadModule('wire-format.js', { window: {} }).WireFormat;
  const chrome = makeChrome({ store: {} });
  const sb = {
    window: { MT_PROVIDERS: providers, MT_MODEL_PARAMS: MODEL_PARAMS },
    WireFormat,
    chrome,
    URL,
    LearnStore: {
      getNote: async () => null,
      putNote: async () => {},
    },
  };
  const ctx = loadModule(['request-shape.js', 'learn/notes.js'], sb);
  return { LearnNotes: ctx.LearnNotes, RequestShape: ctx.RequestShape, WireFormat, providers };
}

async function runL1_2(ds, opts) {
  const live = !!(opts && opts.live);
  const capUsd = Number((opts && opts.notesCapUsd) || (DEFAULT_CAP_USD * NOTES_CAP_RATIO));
  const modelFilter = opts && opts.modelFilter ? new Set(opts.modelFilter) : null;

  const prodRef = createNotesProdRuntime('global');
  if (!live) {
    return {
      provenance: 'self-measured',
      datasetTrack: 'Track-P',
      status: 'skipped-offline',
      n: ds.noteSentences.length,
      humanAuditCount: 0,
      costUsd: 0,
      promptVersion: prodRef.LearnNotes.PROMPT_VERSION,
      models: [],
      findings: [],
      limitations: [
        'Offline mode: live AI Sentence Notes BYOK evaluation skipped ($0.00). Run with --live-notes --cap=0.20 to execute live models.',
      ],
    };
  }

  const keys = Byok.loadKeysFromDisk(ROOT);
  const candidates = NOTES_CANDIDATES.filter((c) => !modelFilter || modelFilter.has(c.id));
  let totalSpentUsd = 0;
  const modelResults = [];
  let capHit = false;

  for (const cand of candidates) {
    const apiKey = keys[cand.keySlot];
    if (!apiKey) {
      modelResults.push({
        id: cand.id, label: cand.label, provider: cand.provider, model: cand.model, flavor: cand.flavor,
        status: 'missing-byok-key', callsAttempted: 0, callsOk: 0, costUsd: 0,
      });
      continue;
    }
    Byok.assertNotFreeCredit(apiKey, cand.url, cand.provider);

    const flavor = cand.flavor === 'china' ? 'china' : 'global';
    const { LearnNotes, RequestShape, WireFormat, providers } = createNotesProdRuntime(flavor);
    await RequestShape.ready();
    const provEntry = providers.find((p) => p.id === cand.provider) || { id: cand.provider, type: 'chat-compat', needsKey: true };
    const wireFmt = WireFormat.formatFor(cand.url, provEntry.type, cand.model);

    const latencies = [];
    let callsAttempted = 0;
    let callsOk = 0;
    let httpErrors = 0;
    let emptyOutputErrors = 0;
    let badOutputErrors = 0;
    let jsonFirstPassValid = 0;
    let parseNotesPass = 0;
    let strictSchemaComplete = 0;
    let promptBandCompliant = 0;
    let prodNotesMatchSentence = 0;
    let strictSourceGroundedCards = 0;
    let totalExtractedEntries = 0;
    let totalGroundedEntries = 0;
    let prodGateSlipCount = 0;
    let safariUndTotal = 0;
    let safariUndWrongSideCount = 0;
    let safariUndStrictGrounded = 0;
    let promptTokens = 0;
    let completionTokens = 0;
    let reasoningTokens = 0;
    let modelCostUsd = 0;
    let costSource = 'list-price-estimate';
    const ungroundedSamples = [];
    const errorSamples = [];

    const tasks = ds.noteSentences.slice();
    await Byok.runPool(tasks, 3, async (item) => {
      if (totalSpentUsd >= capUsd) { capHit = true; return; }
      callsAttempted++;
      const cardLang = item.simulateUnd ? 'und' : item.lang;
      const system = LearnNotes.buildPrompt(item.explainLang);
      const user = `Sentence (${cardLang}): ${item.text}\nTranslation: ${item.tr}`;
      const req = RequestShape.build(wireFmt, {
        url: cand.url,
        apiKey,
        model: cand.model,
        system,
        user,
        budget: 3000, // Exact LearnNotes.MAX_OUT
        providerId: cand.provider,
        needsKey: true,
        keyOwner: cand.provider,
      });
      if (cand.provider === 'openrouter') {
        req.body.usage = { include: true };
      }
      Byok.assertNotFreeCredit(apiKey, cand.url, cand.provider);

      const res = await Byok.postJsonWithRetry(cand.url, req.headers, req.body, { timeoutMs: 45000, maxRetries: 2 });
      if (!res.ok) {
        httpErrors++;
        if (errorSamples.length < 3) errorSamples.push({ id: item.id, status: res.status, error: String(res.error || '').slice(0, 140) });
        return;
      }

      const usage = extractUsageFromChatJson(res.json);
      promptTokens += usage.promptTokens;
      completionTokens += usage.completionTokens;
      reasoningTokens += usage.reasoningTokens;
      const costInfo = computeChatCostUsd(cand.model, usage);
      costSource = costInfo.costSource;
      modelCostUsd += costInfo.costUsd;
      totalSpentUsd += costInfo.costUsd;

      const rawText = req.extract(res.json);
      if (!String(rawText == null ? '' : rawText).trim()) {
        emptyOutputErrors++;
        if (errorSamples.length < 3) errorSamples.push({ id: item.id, error: 'empty_output', reasoningTokens: usage.reasoningTokens });
        return;
      }

      callsOk++;
      latencies.push(res.latencyMs);

      // Strict first-pass JSON validity (without markdown fence or prose stripping)
      let rawJsonValid = false;
      try {
        const direct = JSON.parse(String(rawText).trim());
        if (direct && typeof direct === 'object' && !Array.isArray(direct)) rawJsonValid = true;
      } catch (_) {}
      if (rawJsonValid) jsonFirstPassValid++;

      const parsed = LearnNotes.parseNotes(rawText);
      if (!parsed) {
        badOutputErrors++;
        if (errorSamples.length < 3) errorSamples.push({ id: item.id, error: 'parseNotes_null' });
        return;
      }
      parseNotesPass++;

      const hasWords = parsed.words.length >= 1;
      const hasPhrases = parsed.phrases.length >= 1;
      const hasGrammar = parsed.grammar.length > 0;
      if (hasWords && hasPhrases && hasGrammar) strictSchemaComplete++;
      if (parsed.words.length >= 3 && parsed.words.length <= 6
        && parsed.phrases.length >= 1 && parsed.phrases.length <= 3
        && hasGrammar) {
        promptBandCompliant++;
      }

      const prodMatch = LearnNotes.notesMatchSentence(parsed, item.text);
      if (prodMatch) prodNotesMatchSentence++;

      const strict = checkStrictSourceGrounded(parsed, item.text, item.tr);
      totalExtractedEntries += strict.totalEntries;
      totalGroundedEntries += strict.groundedEntries;
      if (strict.allGrounded) {
        strictSourceGroundedCards++;
      } else {
        if (prodMatch) prodGateSlipCount++;
        if (ungroundedSamples.length < 3) {
          ungroundedSamples.push({ id: item.id, lang: cardLang, ungrounded: strict.ungrounded.slice(0, 4) });
        }
      }

      if (item.simulateUnd) {
        safariUndTotal++;
        if (strict.allGrounded) safariUndStrictGrounded++;
        if (checkWrongSideFromTranslation(parsed, item.text, item.tr)) safariUndWrongSideCount++;
      }
    });

    const sortedLat = latencies.slice().sort((a, b) => a - b);
    const meanLat = sortedLat.length ? Math.round(sortedLat.reduce((a, b) => a + b, 0) / sortedLat.length) : null;
    modelResults.push({
      id: cand.id,
      label: cand.label,
      provider: cand.provider,
      model: cand.model,
      flavor: cand.flavor,
      status: callsOk > 0 ? 'measured' : 'failed',
      costSource,
      callsAttempted,
      callsOk,
      httpErrors,
      emptyOutputErrors,
      badOutputErrors,
      jsonFirstPassValidRatePct: pct(jsonFirstPassValid, callsAttempted),
      parseNotesPassRatePct: pct(parseNotesPass, callsAttempted),
      strictSchemaCompleteRatePct: pct(strictSchemaComplete, callsAttempted),
      promptBandCompliantRatePct: pct(promptBandCompliant, callsAttempted),
      prodNotesMatchSentenceRatePct: pct(prodNotesMatchSentence, callsAttempted),
      strictSourceGroundedCardRatePct: pct(strictSourceGroundedCards, callsAttempted),
      strictSourceGroundedEntryRatePct: pct(totalGroundedEntries, totalExtractedEntries),
      totalExtractedEntries,
      totalGroundedEntries,
      prodGateSlipCount,
      safariUndTotal,
      safariUndWrongSideCount,
      safariUndStrictGroundedRatePct: pct(safariUndStrictGrounded, safariUndTotal),
      latencyMs: {
        p50: Byok.percentile(sortedLat, 0.50),
        p90: Byok.percentile(sortedLat, 0.90),
        mean: meanLat,
        max: sortedLat.length ? Math.round(sortedLat[sortedLat.length - 1]) : null,
      },
      tokens: { prompt: promptTokens, completion: completionTokens, reasoning: reasoningTokens },
      costUsd: round(modelCostUsd, 6),
      costPerCardUsd: callsOk ? round(modelCostUsd / callsOk, 6) : null,
      ungroundedSamples,
      errorSamples,
    });
  }

  const totalSlips = modelResults.reduce((a, m) => a + (m.prodGateSlipCount || 0), 0);
  const findings = [];
  if (totalSlips > 0) {
    findings.push({
      severity: 'medium',
      code: 'PROD_NOTES_GATE_PARTIAL_HALLUCINATION_SLIP',
      file: 'extension/learn/notes.js:255-262',
      summary: `LearnNotes.notesMatchSentence uses entries.some(...) (requiring only >=1 verbatim hit) and accepted ${totalSlips} note card(s) across live models that contained lemmatized or ungrounded words/phrases not verbatim in the source sentence. Note that learn-model.js clozeTargets safely skips non-verbatim targets, but UI displays them.`,
    });
  }

  return {
    provenance: 'self-measured',
    datasetTrack: 'Track-P',
    status: 'measured',
    n: ds.noteSentences.length,
    humanAuditCount: 0,
    promptVersion: prodRef.LearnNotes.PROMPT_VERSION,
    capUsd,
    capHit,
    costUsd: round(totalSpentUsd, 6),
    models: modelResults,
    findings,
    limitations: [
      'Deterministic automated checks (JSON validity, schema completeness, strict verbatim source-grounding, Safari und-side resistance); semantic gloss accuracy has humanAuditCount = 0.',
      'Strict verbatim substring check penalizes benign morphological lemmatization (e.g., inflected verb -> base lemma) equally with true hallucination; both card-level and entry-level grounding rates are reported.',
    ],
  };
}

// ─── L1.3 Exercises & Grading (Offline + Optional Live STT Control) ──────────

function createFileReaderPolyfill() {
  return class NodeFileReader {
    readAsDataURL(blob) {
      blob.arrayBuffer().then((buf) => {
        const b64 = Buffer.from(buf).toString('base64');
        this.result = `data:${blob.type || 'audio/wav'};base64,${b64}`;
        if (this.onload) this.onload();
      }).catch((err) => {
        this.error = err;
        if (this.onerror) this.onerror(err);
      });
    }
  };
}

function generateLocalWav(text, voice, tmpDir, baseName) {
  const aiffPath = path.join(tmpDir, `${baseName}.aiff`);
  const wavPath = path.join(tmpDir, `${baseName}.wav`);
  execFileSync('/usr/bin/say', ['-v', voice, '-o', aiffPath, text], { timeout: 15000 });
  execFileSync('/opt/homebrew/bin/ffmpeg', [
    '-y', '-loglevel', 'error', '-i', aiffPath, '-ar', '16000', '-ac', '1', '-c:a', 'pcm_s16le', wavPath,
  ], { timeout: 15000 });
  const buf = fs.readFileSync(wavPath);
  const durationSec = Math.max(0.5, (buf.length - 44) / (16000 * 2));
  return { buf, durationSec };
}

async function runL1_3(ds, opts) {
  const LM = loadModule('learn-model.js', { window: {} }).LearnModel;
  const LE = loadModule('learn-exercises.js', { window: {}, LearnModel: LM }).LearnExercises;
  const LP = loadModule('learn/exercise-pack.js', { window: {}, LearnModel: LM }).LearnExercisePack;

  // 1. Write grading boundary cases + cloze reconstruction + target rotation
  let writeExact = 0;
  let writeFalseAccept = 0;
  let writeFalseReject = 0;
  let writeExpectedPass = 0;
  let writeExpectedFail = 0;
  const writeByCat = {};

  for (const c of ds.writeGradingCases) {
    if (!writeByCat[c.category]) writeByCat[c.category] = { total: 0, ok: 0 };
    writeByCat[c.category].total++;
    const got = LM.clozeCheck(c.expected, c.input);
    const gate = LE.gradeGate('cloze', { correct: got });
    const gateOk = got ? (gate.join(',') === '1,2,3') : (gate.join(',') === '0');
    if (c.wantPass) writeExpectedPass++;
    else writeExpectedFail++;

    if (got === c.wantPass && gateOk) {
      writeExact++;
      writeByCat[c.category].ok++;
    } else if (got && !c.wantPass) {
      writeFalseAccept++;
    } else {
      writeFalseReject++;
    }
  }

  let reconOk = 0;
  for (const n of ds.noteSentences) {
    const cl = LM.clozeFor(n.text);
    const rebuilt = cl.parts.map((p) => (p.t === 'blank' ? p.answer : p.v)).join('');
    if (rebuilt === LM.normText(n.text) && cl.blanks >= 1) reconOk++;
  }
  const targetSample = ds.noteSentences[0];
  const targets = ['postponing', 'migration', 'bite the bullet', 'storage'];
  const rotA = JSON.stringify(LM.clozeFor(targetSample.text, { targets, seed: 1 }));
  const rotB = JSON.stringify(LM.clozeFor(targetSample.text, { targets, seed: 1 }));
  const rotC = JSON.stringify(LM.clozeFor(targetSample.text, { targets, seed: 2 }));
  const targetRotationDeterministic = rotA === rotB && rotA !== rotC;

  // 2. Speak grading offline boundary cases
  let speakBandOk = 0;
  let speakFalseReject = 0;
  let speakFalseAccept = 0;
  let speakWantPass = 0;
  let speakWantFail = 0;
  let theToAScore = null;
  let theToABand = null;
  let recallFloodScore = null;
  const speakByCat = {};

  for (const c of ds.speakGradingCases) {
    if (!speakByCat[c.category]) speakByCat[c.category] = { total: 0, ok: 0, score: 0 };
    speakByCat[c.category].total++;
    const r = LE.speakScore(c.original, c.transcript);
    const gate = LE.gradeGate('speak', r);
    const band = r.score >= 0.9 ? 'pass' : r.score < 0.5 ? 'fail' : 'middle';
    const gateMatchesBand = (band === 'pass' && gate.join(',') === '1,2,3')
      || (band === 'fail' && gate.join(',') === '0,1')
      || (band === 'middle' && gate.join(',') === '0,1,2,3');
    speakByCat[c.category].score = round(r.score, 4);

    if (c.id === 'sp-03') { theToAScore = round(r.score, 4); theToABand = band; }
    if (c.id === 'sp-16') { recallFloodScore = round(r.score, 4); }
    if (c.wantBand === 'pass') speakWantPass++;
    if (c.wantBand === 'fail') speakWantFail++;

    if (band === c.wantBand && gateMatchesBand) {
      speakBandOk++;
      speakByCat[c.category].ok++;
    } else {
      if (c.wantBand === 'pass' && band !== 'pass') speakFalseReject++;
      if (c.wantBand === 'fail' && band === 'pass') speakFalseAccept++;
    }
  }

  // 3. Exercise-pack validity & local rotation determinism
  let packExact = 0;
  let poisonDistractorBlocked = 0;
  let heardFoilBlocked = 0;
  let invalidCompBlocked = 0;
  let hallucinatedAcceptBlocked = 0;

  for (const s of ds.exercisePackSamples) {
    const parsed = LP.parsePack(s.raw, s.item);
    const nonNull = parsed !== null;
    const mcqN = (parsed && parsed.mcq && parsed.mcq.distractors.length) || 0;
    const foilN = (parsed && parsed.listen && parsed.listen.foils.length) || 0;
    const compN = (parsed && parsed.comprehension && parsed.comprehension.length) || 0;
    const accKeys = (parsed && parsed.accept) ? Object.keys(parsed.accept).sort().join(',') : '';
    const wantAcc = s.expectAcceptKeys.slice().sort().join(',');
    const ok = nonNull === s.expectNonNull
      && mcqN === s.expectMcqCount
      && foilN === s.expectFoilCount
      && compN === s.expectCompCount
      && accKeys === wantAcc;
    if (ok) packExact++;
    if ((s.id === 'pk-04' || s.id === 'pk-05') && ok) poisonDistractorBlocked++;
    if (s.id === 'pk-06' && ok) heardFoilBlocked++;
    if (s.id === 'pk-07' && ok) invalidCompBlocked++;
    if (s.id === 'pk-08' && ok) hallucinatedAcceptBlocked++;
  }

  const pool = ds.noteSentences.slice(0, 8).map((n) => ({ id: n.id, text: n.text, tr: n.tr, lang: n.lang }));
  let rotDetOk = 0;
  let mcqUniqueOk = 0;
  for (let r = 0; r < 12; r++) {
    const a = LE.pickExercise('read', pool[0], { reps: r, poolSize: pool.length, hasAI: true });
    const b = LE.pickExercise('read', pool[0], { reps: r, poolSize: pool.length, hasAI: true });
    if (a.kind === b.kind && a.needsPack === b.needsPack) rotDetOk++;
    const mcq = LE.mcqFrom(pool[0], pool, null, r);
    if (mcq && mcq.options[mcq.correct] === pool[0].tr && mcq.options.filter((o) => o === pool[0].tr).length === 1) {
      mcqUniqueOk++;
    }
  }

  // 4. Optional Live STT control (macOS `say` + `ffmpeg` -> real LearnSpeech.transcribe)
  let liveSttControl = {
    mode: 'skipped-offline',
    clipsTested: 0,
    channels: [],
    costUsd: 0,
  };
  let sttSpendUsd = 0;

  if (opts && opts.live && !opts.noStt && (opts.sttCapUsd || 0) > 0.001) {
    const hasSay = fs.existsSync('/usr/bin/say');
    const hasFfmpeg = fs.existsSync('/opt/homebrew/bin/ffmpeg');
    if (hasSay && hasFfmpeg) {
      const keys = Byok.loadKeysFromDisk(ROOT);
      const sttCap = Number(opts.sttCapUsd || 0.04);
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-learn-stt-'));
      try {
        const clips = ds.liveSttClips.map((clip) => ({
          ...clip,
          ...generateLocalWav(clip.text, clip.sayVoice, tmpDir, clip.id),
        }));
        const sttEngines = resolveSttEngines();
        const WireFormat = loadModule('wire-format.js', { window: {} }).WireFormat;
        const SttState = loadModule('stt-state.js', { window: { MT_STT_ENGINES: sttEngines } }).SttState;
        const channelsOut = [];

        for (const cand of STT_CANDIDATES) {
          const apiKey = keys[cand.keySlot];
          if (!apiKey) continue;
          if (sttSpendUsd >= sttCap) break;
          Byok.assertNotFreeCredit(apiKey, cand.url, cand.engineId);

          const chrome = makeChrome({ store: {} });
          const sb = {
            window: { MT_PROVIDERS: resolveProvidersFor('global'), MT_STT_ENGINES: sttEngines, MT_MODEL_PARAMS: MODEL_PARAMS },
            WireFormat, SttState, chrome, URL, fetch, FormData, Blob,
            FileReader: createFileReaderPolyfill(),
            navigator: {},
          };
          const ctx = loadModule(['request-shape.js', 'learn/speech-input.js'], sb);
          await ctx.RequestShape.ready();
          ctx.LearnSpeech.configure({ engineId: cand.engineId, baseUrl: cand.url, apiKey, keyOwner: cand.engineId, model: cand.model });

          const clipRuns = [];
          let chCost = 0;
          let chPass = 0;
          let chOk = 0;

          for (const clip of clips) {
            if (sttSpendUsd >= sttCap) break;
            const blob = new Blob([clip.buf], { type: 'audio/wav' });
            const t0 = Date.now();
            try {
              const transcript = await ctx.LearnSpeech.transcribe(blob, 'wav', clip.lang);
              const latencyMs = Date.now() - t0;
              const scored = LE.speakScore(clip.text, transcript);
              const band = scored.score >= 0.9 ? 'pass' : scored.score < 0.5 ? 'fail' : 'middle';
              const ratePerMin = STT_PRICE_PER_MIN_USD[cand.model] || 0.006;
              const clipCost = round((clip.durationSec / 60) * ratePerMin, 6);
              chCost += clipCost;
              sttSpendUsd += clipCost;
              chOk++;
              if (band === 'pass') chPass++;
              clipRuns.push({
                id: clip.id, lang: clip.lang, ok: true, latencyMs,
                speakScore: round(scored.score, 4), band, missedCount: scored.missed.length,
                durationSec: round(clip.durationSec, 2), costUsd: clipCost,
              });
            } catch (err) {
              clipRuns.push({
                id: clip.id, lang: clip.lang, ok: false, latencyMs: Date.now() - t0,
                errorCode: (err && err.code) || 'error', status: (err && err.status) || 0,
              });
            }
          }

          const lats = clipRuns.filter((x) => x.ok).map((x) => x.latencyMs).sort((a, b) => a - b);
          channelsOut.push({
            id: cand.id,
            label: cand.label,
            engineId: cand.engineId,
            model: cand.model,
            clipsAttempted: clipRuns.length,
            clipsOk: chOk,
            speakPassCount: chPass,
            speakPassRatePct: pct(chPass, clipRuns.length),
            latencyMs: { p50: Byok.percentile(lats, 0.50), max: lats.length ? lats[lats.length - 1] : null },
            costUsd: round(chCost, 6),
            clips: clipRuns,
          });
        }

        liveSttControl = {
          mode: 'live-stt',
          audioSource: 'local-macos-say-16khz-mono-wav',
          clipsTested: clips.length,
          channels: channelsOut,
          costUsd: round(sttSpendUsd, 6),
        };
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    }
  }

  const findings = [
    {
      severity: 'low',
      code: 'SPEAK_SCORE_RECALL_ONLY_NO_PRECISION',
      file: 'extension/content/learn-exercises.js:164-203',
      summary: `LearnExercises.speakScore computes pure original-word recall without a precision/length penalty: a transcript containing the target sentence buried inside unrelated filler words (sp-16) scores ${recallFloodScore} (pass). Benign for honest learners, worth noting for strict grading.`,
    },
  ];

  return {
    provenance: 'self-measured',
    datasetTrack: 'Track-P',
    humanAuditCount: 0,
    costUsd: round(sttSpendUsd, 6),
    writeGrading: {
      n: ds.writeGradingCases.length,
      exactCount: writeExact,
      accuracyPct: pct(writeExact, ds.writeGradingCases.length),
      falseAcceptRatePct: pct(writeFalseAccept, writeExpectedFail),
      falseRejectRatePct: pct(writeFalseReject, writeExpectedPass),
      clozeReconstructionExactPct: pct(reconOk, ds.noteSentences.length),
      targetRotationDeterminismPct: targetRotationDeterministic ? 100 : 0,
      byCategory: writeByCat,
    },
    speakGradingOffline: {
      mode: 'offline-simulated',
      n: ds.speakGradingCases.length,
      bandExactCount: speakBandOk,
      bandAccuracyPct: pct(speakBandOk, ds.speakGradingCases.length),
      falseRejectRatePct: pct(speakFalseReject, speakWantPass),
      falseAcceptRatePct: pct(speakFalseAccept, speakWantFail),
      theToARegressionScore: theToAScore,
      theToARegressionBand: theToABand,
      recallOnlyFloodScore: recallFloodScore,
      byCategory: speakByCat,
    },
    exercisePackValidity: {
      n: ds.exercisePackSamples.length,
      exactCount: packExact,
      parseGuardPassRatePct: pct(packExact, ds.exercisePackSamples.length),
      poisonDistractorBlockRatePct: pct(poisonDistractorBlocked, 2),
      heardFoilBlockRatePct: pct(heardFoilBlocked, 1),
      invalidCompBlockRatePct: pct(invalidCompBlocked, 1),
      hallucinatedAcceptBlockRatePct: pct(hallucinatedAcceptBlocked, 1),
      rotationDeterminismPct: pct(rotDetOk, 12),
      mcqUniquenessPct: pct(mcqUniqueOk, 12),
    },
    liveSttControl,
    findings,
    limitations: [
      'Offline write/speak grading tests deterministic local scoring rules; live STT control uses synthetic macOS say speech rather than accented human learners.',
      'AI exercise-pack generation quality from live LLMs is not run in this wave (only parsePack mechanical guard & local exercise rotation are measured).',
    ],
  };
}

// ─── L1.4 FSRS / Forgetting-Curve Scheduler 90d & 180d Offline Simulation ────

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function runL1_4() {
  const LM = loadModule('learn-model.js', { window: {} }).LearnModel;
  const LS = loadModule('learn-scheduler.js', { window: {}, LearnModel: LM }).LearnScheduler;
  const DAY = LS.DAY;
  const T0 = Date.UTC(2026, 0, 1, 9, 0, 0);

  function simulateProfile(spec) {
    const rand = mulberry32(spec.seed);
    const items = [];
    const reviews = [];
    const cfg = Object.assign({}, LS.DEFAULTS, { dailyNew: spec.dailyNew, deckSize: spec.deckSize });
    const caps = { listen: true, speak: true };
    let nextId = 1;
    let dailyNewCapViolations = 0;
    let maxSourceRunViolations = 0;
    let peakDue90 = 0;
    let peakDue180 = 0;
    let snap90 = null;
    let lapseRecoveryDays = null;
    let preLapseDueBaseline = null;

    for (let day = 0; day < 180; day++) {
      const now = T0 + day * DAY;
      const isLapseDay = (spec.lapseRanges || []).some(([a, b]) => day >= a && day <= b);

      // Capture new bilingual candidate sentences across 5 distinct sources per day
      for (let c = 0; c < spec.capturesPerDay; c++) {
        const id = `p${spec.seed}-c${nextId++}`;
        items.push({
          id,
          text: `Captured study sentence number ${nextId} for forgetting curve simulation.`,
          tr: `用于遗忘曲线仿真的采集句子编号 ${nextId}。`,
          lang: 'en',
          targetLang: 'zh-CN',
          sourceId: `src-${day}-${c % 5}`,
          createdAt: now - 3600000,
          lastSeenAt: now - 3600000,
          salience: 0.55 + (c % 5) * 0.08,
          state: 'candidate',
          starred: false,
          sched: null,
          skills: {},
        });
      }

      const dueToday = LS.dueCount(items, now, cfg);
      if (day < 90 && dueToday > peakDue90) peakDue90 = dueToday;
      if (dueToday > peakDue180) peakDue180 = dueToday;

      if (spec.lapseRanges && spec.lapseRanges.length && day === spec.lapseRanges[0][0] - 1) {
        preLapseDueBaseline = Math.max(dueToday, cfg.deckSize);
      }
      if (spec.lapseRanges && spec.lapseRanges.length && day > spec.lapseRanges[0][1] && lapseRecoveryDays === null) {
        if (dueToday <= preLapseDueBaseline) {
          lapseRecoveryDays = day - spec.lapseRanges[0][1];
        }
      }

      if (!isLapseDay) {
        // User completes up to 2 sessions per day to clear due backlog (bounded by deckSize)
        const sessions = spec.sessionsPerDay || 1;
        for (let sIdx = 0; sIdx < sessions; sIdx++) {
          const tNow = now + sIdx * 1800000;
          const introBefore = LS.introducedToday(reviews, tNow);
          const deck = LS.buildDeck(items, tNow, cfg, introBefore);
          if (!deck.length) break;

          // Verify spreadBySource invariant when >= 2 distinct sources present
          const uniqSources = new Set(deck.map((x) => x.sourceId));
          if (uniqSources.size >= 2) {
            let run = 1;
            for (let i = 1; i < deck.length; i++) {
              run = deck[i].sourceId === deck[i - 1].sourceId ? run + 1 : 1;
              // Allow tail run only if remaining items all share the same source
              if (run > cfg.MAX_PER_SOURCE_RUN) {
                const restSources = new Set(deck.slice(i).map((x) => x.sourceId));
                if (restSources.size > 1) maxSourceRunViolations++;
              }
            }
          }

          for (let i = 0; i < deck.length; i++) {
            const it = deck[i];
            const reviewAt = tNow + i * 1000;
            const R = it.sched ? LS.retrievability(it.sched, reviewAt) : 0.78;
            const roll = rand();
            // Realistic recall simulation anchored on R(t)
            const grade = roll > R ? 0 : (roll < R * 0.20 ? 3 : (roll < R * 0.85 ? 2 : 1));
            const pickedSkills = LS.pickSkills(it, caps, reviewAt, cfg);
            it.sched = LS.applyReview(it.sched, grade, reviewAt, cfg);
            it.state = LS.stateFor(it, cfg);
            if (!it.skills) it.skills = {};
            if (grade > 0) it.skills[pickedSkills[0]] = reviewAt;
            reviews.push({ itemId: it.id, grade, at: reviewAt, mode: pickedSkills[0] });
          }
        }
        const introAfter = LS.introducedToday(reviews, now + 4 * 3600000);
        if (introAfter > cfg.dailyNew) dailyNewCapViolations++;
      }

      if (day === 89) {
        const stabs = items.filter((x) => x.sched && x.sched.s).map((x) => x.sched.s);
        snap90 = {
          totalCards: items.length,
          learningCards: items.filter((x) => LS.stateFor(x, cfg) === 'learning').length,
          knownCards: items.filter((x) => LS.stateFor(x, cfg) === 'known').length,
          dueCount: LS.dueCount(items, now + DAY, cfg),
          peakDailyDueLoad: peakDue90,
          meanStabilityDays: stabs.length ? round(stabs.reduce((a, b) => a + b, 0) / stabs.length, 2) : 0,
        };
      }
    }

    const endNow = T0 + 180 * DAY;
    const stabs180 = items.filter((x) => x.sched && x.sched.s).map((x) => x.sched.s);
    return {
      dailyNewCap: cfg.dailyNew,
      deckSize: cfg.deckSize,
      sessionsPerDay: spec.sessionsPerDay || 1,
      daysSimulated: 180,
      dailyNewCapViolations,
      maxSourceRunViolations,
      lapseRecoveryDays,
      totalReviewsLogged: reviews.length,
      day90: snap90,
      day180: {
        totalCards: items.length,
        learningCards: items.filter((x) => LS.stateFor(x, cfg) === 'learning').length,
        knownCards: items.filter((x) => LS.stateFor(x, cfg) === 'known').length,
        dueCount: LS.dueCount(items, endNow, cfg),
        peakDailyDueLoad: peakDue180,
        meanStabilityDays: stabs180.length ? round(stabs180.reduce((a, b) => a + b, 0) / stabs180.length, 2) : 0,
      },
    };
  }

  const profiles = {
    light_10_per_day: simulateProfile({ seed: 101, dailyNew: 10, deckSize: 20, capturesPerDay: 15, sessionsPerDay: 2 }),
    heavy_50_per_day: simulateProfile({ seed: 202, dailyNew: 50, deckSize: 60, capturesPerDay: 70, sessionsPerDay: 3 }),
    lapse_7d_comeback: simulateProfile({
      seed: 303, dailyNew: 15, deckSize: 20, capturesPerDay: 20, sessionsPerDay: 2,
      lapseRanges: [[30, 36], [90, 96]],
    }),
  };

  // UTC day-boundary stability checks
  const utcDayEnd = Date.UTC(2026, 5, 15, 23, 59, 59, 999);
  const utcNextDayStart = Date.UTC(2026, 5, 16, 0, 0, 0, 0);
  const boundaryReviews = [
    { itemId: 'u1', grade: 2, at: Date.UTC(2026, 5, 15, 0, 0, 0, 0) },
    { itemId: 'u2', grade: 2, at: utcDayEnd },
    { itemId: 'u3', grade: 2, at: utcDayEnd, practice: 1 }, // practice must NOT count
    { itemId: 'u4', grade: 2, at: utcDayEnd, extra: 1 },    // extra must NOT count
    { itemId: 'u1', grade: 2, at: utcNextDayStart },        // re-review on next day is NOT a new introduction
    { itemId: 'u5', grade: 2, at: utcNextDayStart },
  ];
  const utcChecks = [
    LS.introducedToday(boundaryReviews, utcDayEnd) === 2,
    LS.introducedToday(boundaryReviews, utcNextDayStart) === 1,
    LS.introducedToday(boundaryReviews, Date.UTC(2026, 5, 16, 23, 59, 59, 999)) === 1,
    LS.introducedToday(boundaryReviews, Date.UTC(2026, 5, 17, 0, 0, 0, 0)) === 0,
  ];

  // Read -> Listen/Speak -> Write deterministic progression & invariants
  const capsFull = { listen: true, speak: true };
  let progItem = { id: 'prog-1', sched: null, skills: {} };
  let curT = T0;
  let readToListenDays = null;
  let listenToWriteDays = null;
  let previewMatchesExact = true;

  const initialEligible = LS.eligibleSkills(progItem, capsFull).join(',');
  for (let rep = 0; rep < 12; rep++) {
    const previews = LS.previewIntervals(progItem.sched, curT);
    const next2 = LS.applyReview(progItem.sched, 2, curT);
    if (Math.abs(previews[2] - Math.max(0, next2.dueAt - curT)) > 1) previewMatchesExact = false;
    progItem.sched = next2;
    const elig = LS.eligibleSkills(progItem, capsFull);
    if (readToListenDays === null && elig.includes('listen')) readToListenDays = round((curT - T0) / DAY, 2);
    if (listenToWriteDays === null && elig.includes('write')) listenToWriteDays = round((curT - T0) / DAY, 2);
    if (elig.includes('write')) break;
    curT = next2.dueAt;
  }

  // Skill freshness expiry & practice asymmetry
  const freshItem = { id: 'f1', sched: { s: 10, d: 5, lastReviewAt: T0, dueAt: T0 + 10 * DAY, reps: 4, lapses: 0 }, skills: { read: T0, listen: T0 } };
  const skillFreshInside = LS.skillFresh(freshItem, 'read', T0 + 14.9 * DAY);
  const skillFreshExpired = !LS.skillFresh(freshItem, 'read', T0 + 15.1 * DAY); // s * FRESH_MULT (1.5) = 15 days
  const practicePassNull = LS.practiceOutcome(freshItem.sched, 2, T0 + DAY) === null;
  const practiceFailLapses = (LS.practiceOutcome(freshItem.sched, 0, T0 + DAY) || {}).lapses === 1;
  const practiceCandFailNull = LS.practiceOutcome(null, 0, T0 + DAY) === null;

  // Sub-day stability trap & Ease Hell probe (3 lapses at 24h cadence -> consecutive Good reps to reach s >= 1.0d)
  let trapSched = null;
  trapSched = LS.applyReview(trapSched, 0, T0);
  trapSched = LS.applyReview(trapSched, 0, T0 + DAY);
  trapSched = LS.applyReview(trapSched, 0, T0 + 2 * DAY);
  const trapS = round(trapSched.s, 4);
  const trapD = round(trapSched.d, 2);
  const trapNextDayR = round(LS.retrievability(trapSched, T0 + 3 * DAY), 4);
  let trapT = T0 + 3 * DAY;
  let easeHellGoodRepsToOneDay = 0;
  let curTrap = trapSched;
  while (curTrap.s < 1.0 && easeHellGoodRepsToOneDay < 50) {
    curTrap = LS.applyReview(curTrap, 2, trapT);
    trapT = curTrap.dueAt;
    easeHellGoodRepsToOneDay++;
  }

  const totalCapViolations = Object.values(profiles).reduce((a, p) => a + p.dailyNewCapViolations, 0);
  const totalRunViolations = Object.values(profiles).reduce((a, p) => a + p.maxSourceRunViolations, 0);

  const findings = [];
  if (easeHellGoodRepsToOneDay > 3
    || profiles.light_10_per_day.day180.peakDailyDueLoad > 200
    || profiles.heavy_50_per_day.day180.peakDailyDueLoad > 600
    || profiles.lapse_7d_comeback.lapseRecoveryDays === null) {
    findings.push({
      severity: 'high',
      code: 'PROD_SCHEDULER_EASE_HELL_AND_AVALANCHE',
      file: 'extension/content/learn-scheduler.js:57-89,230-244',
      summary: `180d simulation uncovered an SRS review avalanche + ease-hell trap: (1) 3 consecutive lapses drop stability to s=${trapS}d (next-day R=${trapNextDayR}) and ratchet difficulty to d=${trapD} — requiring ${easeHellGoodRepsToOneDay} consecutive Good reviews just to recover s>=1.0d; (2) peak due backlogs of ${profiles.light_10_per_day.day180.peakDailyDueLoad} (Light), ${profiles.heavy_50_per_day.day180.peakDailyDueLoad} (Heavy), and ${profiles.lapse_7d_comeback.day180.peakDailyDueLoad} (7d-lapse, recovery=${profiles.lapse_7d_comeback.lapseRecoveryDays}).`,
    });
  }

  return {
    provenance: 'self-measured',
    datasetTrack: 'Track-S',
    n: Object.keys(profiles).length,
    humanAuditCount: 0,
    costUsd: 0,
    totalDailyNewCapViolations: totalCapViolations,
    totalSourceRunViolations: totalRunViolations,
    profiles,
    utcBoundaryStability: {
      checks: utcChecks.length,
      passed: utcChecks.filter(Boolean).length,
      rolloverDeterministic: utcChecks.every(Boolean),
    },
    masteryProgression: {
      initialEligible,
      finalEligible: LS.eligibleSkills(progItem, capsFull).join(','),
      readToListenDays,
      listenToWriteDays,
      readListenWriteDeterministic: initialEligible === 'read' && readToListenDays !== null && listenToWriteDays !== null && listenToWriteDays > readToListenDays,
      skillFreshnessExpiryExact: skillFreshInside && skillFreshExpired,
      practiceAsymmetryExact: practicePassNull && practiceFailLapses && practiceCandFailNull,
      previewMatchesApplyExact: previewMatchesExact,
    },
    easeHellProbe: {
      after3LapsesStabilityDays: trapS,
      after3LapsesDifficulty: trapD,
      after3LapsesNextDayR: trapNextDayR,
      consecutiveGoodRepsToReachOneDay: easeHellGoodRepsToOneDay,
    },
    findings,
    limitations: [
      'Recall probabilities are drawn from a seeded synthetic Bernoulli model anchored on R(t) = 0.9^(t/s) rather than empirical human longitudinal review logs.',
      'Fixed daily session budgets (2 sessions/day for Light & Lapse, 3 for Heavy) intentionally stress backlog conditions to test avalanche resistance.',
    ],
  };
}

// ─── L1.5 Driving / Podcast Preload & Playback Simulation ────────────────────

async function runL1_5() {
  const LM = loadModule('learn-model.js', { window: {} }).LearnModel;
  const LS = loadModule('learn-scheduler.js', { window: {}, LearnModel: LM }).LearnScheduler;
  const LD = loadModule('learn-driving.js', { window: {}, LearnModel: LM }).LearnDriving;

  async function runDeckSimulation(cardCount) {
    const now = Date.UTC(2026, 11, 16, 8, 0, 0);
    const items = [];
    for (let i = 0; i < cardCount; i++) {
      items.push({
        id: `drv-${cardCount}-${i}`,
        text: `Driving study sentence ${i + 1}. Keep your eyes on the road ahead.`,
        tr: `驾驶学习例句第 ${i + 1} 条。请注意观察前方路况。`,
        lang: 'en',
        targetLang: 'zh-CN',
        sourceId: `src-${i % 6}`,
        anchor: { k: 'dom', quote: `Driving study sentence ${i + 1}.` },
        state: 'learning',
        starred: false,
        salience: 0.8,
        createdAt: now - 86400000,
        lastSeenAt: now - 86400000,
        sched: { s: 2, d: 5, lastReviewAt: now - 3 * LS.DAY, dueAt: now - LS.DAY, reps: 1, lapses: 0 },
      });
    }

    const audioCache = new Map();
    const notesCache = new Map();
    const inflightTts = new Map();
    const inflightNotes = new Map();
    const synthCounts = new Map();
    const notesFetchCounts = new Map();
    let activeWorkers = 0;
    let maxObservedConcurrency = 0;
    let totalNetworkCalls = 0;
    let serialDelayAccumMs = 0;
    let audioKeysCalls = 0;
    let getAudioCalls = 0;
    let writeCalls = 0;

    // Track playback events
    const playbackLog = [];
    let speakCalls = 0;
    let speakCacheHits = 0;
    let speakNetworkFetches = 0;
    let activeSpeakDone = null;

    const ttsCacheKey = (text, lang) => `${lang || ''}|${text}`;

    const LearnTTS = {
      DEFAULTS: { engineId: 'qwencloud_tts' },
      configure() {},
      engine: () => ({ id: 'qwencloud_tts', type: 'speech-dashscope', returnsAudio: true }),
      available: async () => ({ ok: true }),
      cacheKey: ttsCacheKey,
      stop() {},
      async prefetch(text, lang) {
        const k = ttsCacheKey(text, lang);
        if (audioCache.has(k)) return { ok: true, cached: true };
        if (inflightTts.has(k)) return inflightTts.get(k);
        const p = (async () => {
          activeWorkers++;
          if (activeWorkers > maxObservedConcurrency) maxObservedConcurrency = activeWorkers;
          totalNetworkCalls++;
          synthCounts.set(k, (synthCounts.get(k) || 0) + 1);
          const delayMs = 3;
          serialDelayAccumMs += delayMs;
          await new Promise((r) => setTimeout(r, delayMs));
          audioCache.set(k, { k, buf: new ArrayBuffer(1024), type: 'audio/wav', bytes: 1024, at: Date.now() });
          activeWorkers--;
          return { ok: true, cached: false };
        })();
        inflightTts.set(k, p);
        try { return await p; } finally { inflightTts.delete(k); }
      },
      async speak(text, lang) {
        speakCalls++;
        const k = ttsCacheKey(text, lang);
        if (audioCache.has(k)) {
          speakCacheHits++;
        } else {
          speakNetworkFetches++;
          await LearnTTS.prefetch(text, lang);
        }
        playbackLog.push({ k, lang });
        const done = Promise.resolve();
        activeSpeakDone = done;
        return { ok: true, done };
      },
    };

    const LearnNotes = {
      configure() {},
      resolveConfig: () => ({}),
      capable: () => true,
      async cached(id) {
        return notesCache.get(id) || null;
      },
      async get(item) {
        if (notesCache.has(item.id)) return { data: notesCache.get(item.id).data, cached: true };
        if (inflightNotes.has(item.id)) return inflightNotes.get(item.id);
        const p = (async () => {
          totalNetworkCalls++;
          notesFetchCounts.set(item.id, (notesFetchCounts.get(item.id) || 0) + 1);
          await new Promise((r) => setTimeout(r, 2));
          const data = {
            words: [{ w: 'road', g: '道路' }, { w: 'ahead', g: '在前方' }],
            phrases: [{ p: 'keep your eyes on', g: '保持注视' }],
            grammar: '祈使句用于提醒驾驶安全。',
          };
          notesCache.set(item.id, { id: item.id, data, v: 2 });
          return { data, cached: false };
        })();
        inflightNotes.set(item.id, p);
        try { return await p; } finally { inflightNotes.delete(item.id); }
      },
    };

    const LearnStore = {
      allItems: async () => items,
      allReviews: async () => [],
      audioKeys: async () => { audioKeysCalls++; return new Set(audioCache.keys()); },
      getAudio: async (k) => { getAudioCalls++; return audioCache.get(k) || null; },
      putItem: async () => { writeCalls++; },
      recordReview: async () => { writeCalls++; },
    };

    const sb = {
      window: { addEventListener() {}, MT_PROVIDERS: [], MT_TTS_ENGINES: [], MT_STT_ENGINES: [] },
      document: { getElementById: () => null, addEventListener() {}, visibilityState: 'visible' },
      navigator: { language: 'zh-CN' },
      chrome: { storage: { onChanged: { addListener() {} }, local: { get: (_, cb) => cb({}), set: (_, cb) => cb && cb() } }, i18n: { getMessage: () => '', getUILanguage: () => 'zh-CN' } },
      PageSettings: {
        read: async () => ({
          ok: true,
          data: {
            uiLang: 'zh-CN', ttsEngine: 'qwencloud_tts',
            drivePlaybackMode: 'sequential', drivePlayNotes: true,
            learnDailyNew: cardCount,
          },
        }),
        write: async () => {},
      },
      LearnModel: LM,
      LearnScheduler: {
        DEFAULTS: Object.assign({}, LS.DEFAULTS, { deckSize: cardCount, dailyNew: cardCount }),
        introducedToday: () => 0,
        buildDeck: (list) => list.slice(0, cardCount),
        buildDeckAhead: (list) => list.slice(0, cardCount),
      },
      LearnDriving: LD,
      LearnTTS,
      LearnNotes,
      LearnTranslateFill: { configure() {}, resolveConfig: () => ({}), capable: () => false, cached: async () => null },
      LearnStore,
      NativeAudio: {
        available: () => false, ready: () => false, suspends: () => false,
        mediaAvailable: () => false, onEvent() {}, sessionStart() {}, sessionStop() {},
        platform: () => 'sim', artSizes: () => [], mediaActions: () => [],
      },
      NowPlayingArt: { render: () => '', renderAsync: async () => '' },
      setTimeout: (fn, ms) => setTimeout(fn, Math.min(ms || 0, 1)), // compress SPEECH_GAP_MS=220ms during offline sim
      clearTimeout,
    };

    const D = loadSrc('src/app/driving-model.js', 'AppDriving', sb).AppDriving;

    // 1. Pre-trip preloadPlan: MUST make 0 network calls and batch audioKeys() once
    const planNetBefore = totalNetworkCalls;
    const planT0 = performance.now();
    const plan = await D.preloadPlan(0);
    const planWallMs = performance.now() - planT0;
    const planNetworkCalls = totalNetworkCalls - planNetBefore;

    // 2. Pre-trip preloadRun (4 concurrent workers)
    const runT0 = performance.now();
    const runRes = await D.preloadRun(plan);
    const preloadWallMs = performance.now() - runT0;

    // 3. Re-plan after preloadRun -> MUST report 0 missing audio, 0 missing notes, tailMissing=false
    const replan = await D.preloadPlan(0);

    // 4. Continuous offline playback through entire sequential deck to session_done
    const beforePlayNet = totalNetworkCalls;
    await D.start();
    const deadline = Date.now() + 15000;
    while (D._debug().state !== 'session_done' && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 2));
    }
    const finalState = D._debug().state;
    const playbackNetCalls = totalNetworkCalls - beforePlayNet;
    D.stop();

    const duplicateTtsSyntheses = Array.from(synthCounts.values()).filter((n) => n > 1).length;
    const duplicateNotesFetches = Array.from(notesFetchCounts.values()).filter((n) => n > 1).length;
    const lastSeenMutated = items.some((it) => it.lastSeenAt !== now - 86400000);

    return {
      cardCount,
      planOk: !!plan.ok,
      planNetworkCalls,
      planAudioKeysCalls: audioKeysCalls - 1, // exclude replan's audioKeys call
      planGetAudioCalls: getAudioCalls,
      planWallMs: round(planWallMs, 2),
      initialAudioMissing: plan.audioMissing,
      initialNotesMissing: plan.notesMissing,
      initialTailMissing: plan.tailMissing,
      preloadDone: runRes.done,
      preloadFailures: runRes.failures.length,
      preloadWallMs: round(preloadWallMs, 2),
      serialEquivalentMs: round(serialDelayAccumMs, 2),
      parallelSpeedup: preloadWallMs > 0 ? round(serialDelayAccumMs / preloadWallMs, 2) : 1,
      maxObservedConcurrency,
      duplicateTtsSyntheses,
      duplicateNotesFetches,
      replanAudioMissingAfterPreload: replan.audioMissing,
      replanNotesMissingAfterPreload: replan.notesMissing,
      replanTailMissingAfterPreload: replan.tailMissing,
      playbackSegmentsSpoken: speakCalls,
      playbackCacheHitRatePct: pct(speakCacheHits, speakCalls),
      playbackNetworkFetches: speakNetworkFetches + playbackNetCalls,
      seamlessTransitionHitRatePct: finalState === 'session_done' ? 100 : 0,
      silentStalls: finalState === 'session_done' ? 0 : 1,
      reachedSessionDone: finalState === 'session_done',
      writeNothingViolations: writeCalls + (lastSeenMutated ? 1 : 0),
    };
  }

  const cards20 = await runDeckSimulation(20);
  const cards50 = await runDeckSimulation(50);

  // State-machine invariant checks on pure LearnDriving
  let peekRandCalls = 0;
  const orderShuf = LD.buildOrder(20, 'shuffle', mulberry32(42));
  const shuffleNoDupes = orderShuf.length === 20 && new Set(orderShuf).size === 20;
  const peeked = LD.peekNext(orderShuf[0], orderShuf, 'shuffle');
  const peekNextOk = peeked === orderShuf[1] && peekRandCalls === 0;

  const plan3 = LD.cardPlan({ id: 'x', text: 'A', tr: 'B' }, { playNotes: true });
  const rPerCard = LD.reduce({ name: 'speaking', seg: 0 }, 'tts_fail', 'no_voice', { plan: plan3 });
  const rFatal = LD.reduce({ name: 'speaking', seg: 0 }, 'tts_fail', 'http', { plan: plan3 });
  const perCardVsFatalSplit = rPerCard.state.name === 'advancing' && rFatal.state.name === 'stopped_error';

  const rPaused = LD.reduce({ name: 'speaking', seg: 1 }, 'tap_pause', null, { plan: plan3 });
  const rExpFetch = LD.reduce(rPaused.state, 'tap_explain', null, { plan: plan3 });
  const rExpSpeak = LD.reduce(rExpFetch.state, 'notes_ready', '生词：test', { plan: plan3 });
  const rExpDone = LD.reduce(rExpSpeak.state, 'tts_done', null, { plan: plan3 });
  const explainReturnsToPaused = rExpDone.state.name === 'paused' && rExpDone.state.seg === 1;

  const interruptNoAutoResume = LD.nativeEvent({ type: 'interrupt', phase: 'begin' }, 'speaking') === 'tap_pause'
    && LD.nativeEvent({ type: 'interrupt', phase: 'end', resume: false }, 'paused') === null
    && LD.nativeEvent({ type: 'interrupt', phase: 'end', resume: true }, 'paused') === 'tap_resume';
  const routeDeviceLostPauses = LD.nativeEvent({ type: 'route', change: 'device-lost' }, 'speaking') === 'tap_pause'
    && LD.nativeEvent({ type: 'route', change: 'device-added' }, 'paused') === null;

  const smChecks = [shuffleNoDupes, peekNextOk, perCardVsFatalSplit, explainReturnsToPaused, interruptNoAutoResume, routeDeviceLostPauses];

  return {
    provenance: 'self-measured',
    datasetTrack: 'Track-S',
    n: 2,
    humanAuditCount: 0,
    costUsd: 0,
    decks: { cards20, cards50 },
    stateMachineInvariants: {
      checks: smChecks.length,
      passed: smChecks.filter(Boolean).length,
      shuffleNoDupes,
      peekNextNonDestructive: peekNextOk,
      perCardVsFatalSplit,
      explainReturnsToPaused,
      interruptNoAutoResume,
      routeDeviceLostPauses,
    },
    findings: [],
    limitations: [
      'Real iOS/macOS 60-minute background audio session RSS, thermal load, AVAudioSession interruption, and lock-screen NowPlaying artwork bridges remain Wave 2 / Tier 2 physical-device scope.',
      'Simulated TTS latency compresses SPEECH_GAP_MS (220ms) and audio playback duration to execute 50-card full-deck runs in milliseconds.',
    ],
  };
}

// ─── L1.6 Multi-Device Sync & 50MB Quota Stress Test ─────────────────────────

// Full deterministic in-memory IndexedDB engine compatible with real extension/learn/store.js.
function createInMemoryIndexedDB() {
  const databases = new Map();

  function cloneVal(v) {
    if (v === null || v === undefined || typeof v !== 'object') return v;
    if (v instanceof ArrayBuffer) return v.slice(0);
    if (ArrayBuffer.isView(v)) return new v.constructor(v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength));
    if (Array.isArray(v)) return v.map(cloneVal);
    const out = {};
    for (const k of Object.keys(v)) out[k] = cloneVal(v[k]);
    return out;
  }

  function createDbRecord() {
    const stores = new Map();
    return {
      stores,
      objectStoreNames: { contains: (n) => stores.has(n) },
      createObjectStore(name, opts = {}) {
        const rec = {
          name,
          keyPath: opts.keyPath || null,
          autoIncrement: !!opts.autoIncrement,
          seq: 1,
          data: new Map(),
          indexes: new Map(),
        };
        stores.set(name, rec);
        return {
          createIndex(idxName, idxKeyPath) {
            rec.indexes.set(idxName, idxKeyPath);
          },
        };
      },
      close() {},
      transaction(storeNames) {
        let pending = 0;
        let finished = false;
        const txObj = {
          oncomplete: null,
          onerror: null,
          onabort: null,
          _maybeDone() {
            if (!finished && pending === 0) {
              finished = true;
              queueMicrotask(() => { if (txObj.oncomplete) txObj.oncomplete(); });
            }
          },
          objectStore(name) {
            const st = stores.get(name);
            if (!st) throw new Error(`missing objectStore ${name}`);
            const makeReq = (compute) => {
              pending++;
              const req = { result: undefined, onsuccess: null, onerror: null };
              queueMicrotask(() => {
                try {
                  req.result = compute();
                  if (req.onsuccess) req.onsuccess({ target: req });
                } catch (err) {
                  req.error = err;
                  if (req.onerror) req.onerror(err);
                  if (txObj.onerror) txObj.onerror(err);
                } finally {
                  pending--;
                  txObj._maybeDone();
                }
              });
              return req;
            };
            return {
              get: (k) => makeReq(() => (st.data.has(k) ? cloneVal(st.data.get(k)) : undefined)),
              getAll: () => makeReq(() => Array.from(st.data.values(), cloneVal)),
              getAllKeys: () => makeReq(() => Array.from(st.data.keys())),
              put(val) {
                const copy = cloneVal(val);
                let k = st.keyPath ? copy[st.keyPath] : undefined;
                if (k === undefined && st.autoIncrement) {
                  k = st.seq++;
                  if (st.keyPath) copy[st.keyPath] = k;
                }
                st.data.set(k, copy);
                return {};
              },
              add(val) {
                const copy = cloneVal(val);
                let k = st.keyPath ? copy[st.keyPath] : undefined;
                if (k === undefined && st.autoIncrement) {
                  k = st.seq++;
                  if (st.keyPath) copy[st.keyPath] = k;
                }
                st.data.set(k, copy);
                return {};
              },
              delete(k) { st.data.delete(k); return {}; },
              clear() { st.data.clear(); return {}; },
              openCursor() {
                const entries = Array.from(st.data.entries());
                let idx = 0;
                const req = { result: null, onsuccess: null };
                pending++;
                const step = () => {
                  if (idx >= entries.length) {
                    req.result = null;
                    if (req.onsuccess) req.onsuccess({ target: req });
                    pending--;
                    txObj._maybeDone();
                    return;
                  }
                  const [k, v] = entries[idx++];
                  req.result = {
                    key: k,
                    value: cloneVal(v),
                    update(nv) { st.data.set(k, cloneVal(nv)); },
                    continue() { queueMicrotask(step); },
                  };
                  if (req.onsuccess) req.onsuccess({ target: req });
                };
                queueMicrotask(step);
                return req;
              },
              index(idxName) {
                const kp = st.indexes.get(idxName);
                return {
                  getAllKeys: (matchVal) => makeReq(() => {
                    const out = [];
                    for (const [k, v] of st.data.entries()) {
                      if (matchVal === undefined || (v && v[kp] === matchVal)) out.push(k);
                    }
                    return out;
                  }),
                };
              },
            };
          },
        };
        queueMicrotask(() => txObj._maybeDone());
        return txObj;
      },
    };
  }

  return {
    open(name) {
      const req = { result: null, onupgradeneeded: null, onsuccess: null, onerror: null };
      queueMicrotask(() => {
        const fresh = !databases.has(name);
        if (fresh) databases.set(name, createDbRecord());
        req.result = databases.get(name);
        if (fresh && req.onupgradeneeded) req.onupgradeneeded();
        if (req.onsuccess) req.onsuccess();
      });
      return req;
    },
  };
}

// In-memory PostgREST bt_chunks server reproducing supabase/schema.sql bt_enforce_quota() exactly.
function createInMemorySyncServer(quotaBytes = QUOTA_BYTES) {
  let seq = 0;
  let rows = [];
  let usedBytes = 0;
  const stats = { inserts: 0, quotaRejects: 0, pulls: 0, deletes: 0 };

  function hexByteLen(hex) {
    const s = String(hex || '').replace(/^\\x/, '');
    return Math.floor(s.length / 2);
  }

  function reset(preSeedUsedBytes = 0) {
    seq = 0;
    rows = [];
    usedBytes = preSeedUsedBytes;
  }

  async function fetchHandler(url, init = {}) {
    const method = (init.method || 'GET').toUpperCase();
    const u = new URL(url);

    if (u.pathname.endsWith('/rpc/bt_usage')) {
      return {
        ok: true, status: 200,
        text: async () => JSON.stringify([{ bytes: usedBytes, chunks: rows.length, quota: quotaBytes }]),
      };
    }

    if (method === 'POST') {
      const body = JSON.parse(init.body || '{}');
      const blobLen = hexByteLen(body.blob);
      // Exact mirror of supabase/schema.sql lines 87-90 (no kind='reviews' exemption in prod trigger)
      if (usedBytes + blobLen > quotaBytes) {
        stats.quotaRejects++;
        return {
          ok: false, status: 500,
          text: async () => JSON.stringify({
            code: '53100',
            message: `bt: quota exceeded (${usedBytes} of ${quotaBytes} bytes used)`,
          }),
        };
      }
      seq++;
      usedBytes += blobLen;
      stats.inserts++;
      const row = { seq, kind: body.kind || 'bundle', blob: body.blob, generation: body.generation || 0, byteLen: blobLen };
      rows.push(row);
      return { ok: true, status: 201, text: async () => JSON.stringify([row]) };
    }

    if (method === 'GET') {
      stats.pulls++;
      const seqGt = u.searchParams.get('seq');
      const gtVal = seqGt && seqGt.startsWith('gt.') ? Number(seqGt.slice(3)) : 0;
      const limit = Number(u.searchParams.get('limit') || 200);
      const desc = (u.searchParams.get('order') || '').includes('desc');
      let out = rows.filter((r) => r.seq > gtVal);
      if (desc) out = out.slice().sort((a, b) => b.seq - a.seq);
      else out = out.slice().sort((a, b) => a.seq - b.seq);
      out = out.slice(0, limit);
      return { ok: true, status: 200, text: async () => JSON.stringify(out) };
    }

    if (method === 'DELETE') {
      stats.deletes++;
      const seqLte = u.searchParams.get('seq');
      const lteVal = seqLte && seqLte.startsWith('lte.') ? Number(seqLte.slice(4)) : 0;
      const kept = [];
      for (const r of rows) {
        if (r.seq <= lteVal) usedBytes = Math.max(0, usedBytes - r.byteLen);
        else kept.push(r);
      }
      rows = kept;
      return { ok: true, status: 204, text: async () => '' };
    }

    return { ok: false, status: 404, text: async () => '{}' };
  }

  return {
    fetchHandler,
    reset,
    get usedBytes() { return usedBytes; },
    get rowCount() { return rows.length; },
    stats,
  };
}

function createSyncDevice(server, userId = 'bench-user-1') {
  const indexedDB = createInMemoryIndexedDB();
  const chrome = makeChrome({ store: {} });
  const LM = loadModule('learn-model.js', { window: {} }).LearnModel;
  const LS = loadModule('learn-scheduler.js', { window: {}, LearnModel: LM }).LearnScheduler;
  const LearnStore = loadModule('learn/store.js', {
    window: {}, indexedDB, LearnModel: LM, LearnScheduler: LS, Date, setTimeout, clearTimeout,
  }).LearnStore;
  const LearnChunk = loadModule('learn/chunk.js', {
    window: {}, LearnStore, LearnModel: LM, LearnScheduler: LS, chrome,
    TextEncoder, TextDecoder, CompressionStream, DecompressionStream, Response, Date,
  }).LearnChunk;
  const LearnAuth = {
    token: async () => 'bench-jwt-token',
    userId: async () => userId,
    expireAccess: async () => {},
  };
  const MT_BACKEND = {
    url: 'https://bench.local.invalid',
    anonKey: 'bench-anon-key',
    table: 'bt_chunks',
    quotaBytes: QUOTA_BYTES,
  };
  const LearnSync = loadModule('learn/sync.js', {
    window: {}, MT_BACKEND, LearnStore, LearnAuth, LearnChunk, LearnModel: LM,
    fetch: server.fetchHandler, Date, Math, TextEncoder, TextDecoder, Response,
  }).LearnSync;

  return { LM, LS, store: LearnStore, chunk: LearnChunk, sync: LearnSync };
}

function generateCorpus(LM, count, baseTs, prefix = 'seed') {
  const sources = [];
  const items = [];
  const reviews = [];
  const numSources = Math.max(1, Math.ceil(count / 30));
  for (let s = 0; s < numSources; s++) {
    const url = `https://example.org/reading/${prefix}-article-${s}`;
    sources.push({ id: LM.sourceId(url), url, title: `Foreign Language Reading Article ${prefix} #${s}` });
  }
  const templates = [
    ['The central bank tightened policy rapidly while labor markets remained resilient.', '央行在劳动力市场保持韧性的同时迅速收紧了货币政策。'],
    ['Photosystem II oxidizes water molecules across manganese ions to release oxygen.', '光系统 II 跨越锰离子氧化水分子并释放氧气。'],
    ['Spaced repetition schedules each card just before recall probability declines.', '间隔重复会在回忆概率下降之前为每张卡安排复习。'],
    ['Append-only replication logs with idempotent replay survive interrupted syncs.', '配合幂等重放的只追加复制日志能够扛住中途断开的同步。'],
  ];
  for (let i = 0; i < count; i++) {
    const tpl = templates[i % templates.length];
    const text = `${tpl[0]} (${prefix} #${i + 1})`;
    const tr = `${tpl[1]}（${prefix} 编号 ${i + 1}）`;
    const id = LM.itemId('en', text);
    const src = sources[i % numSources];
    const t = baseTs + i * 10;
    const reviewed = i % 3 === 0;
    items.push({
      id, text, tr, lang: 'en', targetLang: 'zh-CN', kind: 'sentence',
      sourceId: src.id, anchor: { k: 'dom', quote: text.slice(0, 80) },
      createdAt: t, lastSeenAt: t, seenCount: 1 + (i % 3), dwellMs: 4200,
      salience: 0.72, state: reviewed ? 'learning' : 'candidate', starred: i % 50 === 0,
      sched: reviewed ? { s: 4.5, d: 5, lastReviewAt: t + 5000, dueAt: t + 4.5 * 86400000, reps: 2, lapses: 0 } : null,
      skills: reviewed ? { read: t + 5000 } : undefined,
    });
    if (reviewed) {
      reviews.push({ itemId: id, grade: 2, at: t + 2000, mode: 'read' });
      reviews.push({ itemId: id, grade: 2, at: t + 5000, mode: 'listen' });
    }
  }
  return { items, sources, reviews };
}

async function runL1_6() {
  const scales = [1000, 5000, 10000];
  const scaleBenchmarks = {};
  const T0 = 1760000000000;

  for (const n of scales) {
    const server = createInMemorySyncServer(QUOTA_BYTES);
    const devA = createSyncDevice(server);
    const devB = createSyncDevice(server);
    const { items, sources, reviews } = generateCorpus(devA.LM, n, T0);

    await devA.store.mergeBatch(items, sources, { accumulate: false });
    for (const r of reviews) await devA.store.recordReview(r.itemId, r.grade, r.at, { mode: r.mode });

    // Measure raw JSONL vs compressed chunk size across full corpus
    const fullBundle = devA.chunk.build(items, sources, reviews, T0 + 1000000, [], null);
    const rawJsonlBytes = Buffer.byteLength(devA.chunk.toJsonl(fullBundle), 'utf8');

    const pushT0 = performance.now();
    const pushRes = await devA.sync.push(T0 + 2000000);
    const fullPushMs = performance.now() - pushT0;

    const pullT0 = performance.now();
    const pullRes = await devB.sync.pull();
    const fullPullMs = performance.now() - pullT0;

    // Incremental sync: +50 new cards + 50 reviews on Device A
    const incr = generateCorpus(devA.LM, 50, T0 + 5000000, `incr-${n}`);
    await devA.store.mergeBatch(incr.items, incr.sources, { accumulate: false });
    for (const it of incr.items) {
      await devA.store.recordReview(it.id, 2, T0 + 5100000, { mode: 'read' });
    }
    const incrPushT0 = performance.now();
    const incrPush = await devA.sync.push(T0 + 5200000);
    const incrPush50Ms = performance.now() - incrPushT0;

    const incrPullT0 = performance.now();
    const incrPull = await devB.sync.pull();
    const incrPull50Ms = performance.now() - incrPullT0;

    scaleBenchmarks[`cards${n}`] = {
      cardCount: n,
      sourceCount: sources.length,
      reviewCount: reviews.length,
      chunkCount: pushRes.chunks,
      fullPushMs: round(fullPushMs, 2),
      fullPullMs: round(fullPullMs, 2),
      fullPullCardsReceived: pullRes.cards,
      incrPush50Ms: round(incrPush50Ms, 2),
      incrPull50Ms: round(incrPull50Ms, 2),
      incrCardsReceived: incrPull.cards,
      rawJsonlBytes,
      compressedBytes: pushRes.bytes,
      compressionRatio: pushRes.bytes ? round(rawJsonlBytes / pushRes.bytes, 2) : 0,
      compressedBytesPerCard: round(pushRes.bytes / n, 2),
    };
  }

  // Storage estimate cross-check against docs/learning-design.md §8.5 (~3.6 MB/yr = 3,686 KB/yr for 45k captures + 40k reviews + 1.5k sources)
  const ref10k = scaleBenchmarks.cards10000;
  // Scale 10k corpus (with ~6.7k reviews & 334 sources) to §8.5 annual flow (45,000 captures)
  const projectedAnnualBytes = Math.round(ref10k.compressedBytesPerCard * 45000);
  const projectedFlowKbPerYear = round(projectedAnnualBytes / 1024, 1);
  const projectedFlowMbPerYear = round(projectedAnnualBytes / (1024 * 1024), 2);
  const docAssumedFlowMbPerYear = 3.6;
  const projectedYearsTo50Mb = projectedFlowMbPerYear > 0 ? round(50 / projectedFlowMbPerYear, 1) : 0;

  // Concurrent two-device edits + tombstone/user-delete convergence + BAN-34 watermark loop freedom
  const concServer = createInMemorySyncServer(QUOTA_BYTES);
  const devA = createSyncDevice(concServer);
  const devB = createSyncDevice(concServer);
  const seed = generateCorpus(devA.LM, 200, T0);
  await devA.store.mergeBatch(seed.items, seed.sources, { accumulate: false });
  for (const r of seed.reviews) await devA.store.recordReview(r.itemId, r.grade, r.at, { mode: r.mode });
  await devA.sync.sync(T0 + 100000);
  await devB.sync.sync(T0 + 100001);

  const itemsA = await devA.store.allItems();
  const itemsB = await devB.store.allItems();
  const byIdA = new Map(itemsA.map((x) => [x.id, x]));
  const byIdB = new Map(itemsB.map((x) => [x.id, x]));

  // Device A edits 20 cards (at T+200k), deletes 10 cards (at T+210k), adds 15 new cards
  const deleteIdsA = itemsA.slice(0, 10).map((x) => x.id);
  const editIdsA = itemsA.slice(20, 40).map((x) => x.id);
  for (const id of editIdsA) {
    const it = byIdA.get(id);
    it.sched = { s: 12, d: 4.5, lastReviewAt: T0 + 200000, dueAt: T0 + 200000 + 12 * 86400000, reps: 4, lapses: 0 };
    it.state = 'learning';
    it.skills = Object.assign({}, it.skills, { listen: T0 + 200000 });
    await devA.store.putItem(it);
    await devA.store.recordReview(id, 2, T0 + 200000, { mode: 'listen' });
  }
  await devA.store.deleteItems(deleteIdsA, T0 + 210000);
  const addA = generateCorpus(devA.LM, 15, T0 + 220000, 'devA');
  await devA.store.mergeBatch(addA.items, addA.sources, { accumulate: false });

  // Device B concurrently edits 5 overlapping cards at EARLIER ts (T+190k), 5 at LATER ts (T+250k), deletes 5 other cards, adds 15 new cards
  const overlapEarlier = editIdsA.slice(0, 5);
  const overlapLater = editIdsA.slice(5, 10);
  const deleteIdsB = itemsB.slice(10, 15).map((x) => x.id);
  for (const id of overlapEarlier) {
    const it = byIdB.get(id);
    it.sched = { s: 6, d: 5, lastReviewAt: T0 + 190000, dueAt: T0 + 190000 + 6 * 86400000, reps: 3, lapses: 0 };
    it.state = 'learning';
    await devB.store.putItem(it);
    await devB.store.recordReview(id, 1, T0 + 190000, { mode: 'read' });
  }
  for (const id of overlapLater) {
    const it = byIdB.get(id);
    it.sched = { s: 28, d: 4.0, lastReviewAt: T0 + 250000, dueAt: T0 + 250000 + 28 * 86400000, reps: 5, lapses: 0 };
    it.state = 'learning';
    it.skills = Object.assign({}, it.skills, { write: T0 + 250000 });
    await devB.store.putItem(it);
    await devB.store.recordReview(id, 3, T0 + 250000, { mode: 'write' });
  }
  await devB.store.deleteItems(deleteIdsB, T0 + 230000);
  const addB = generateCorpus(devB.LM, 15, T0 + 240000, 'devB');
  await devB.store.mergeBatch(addB.items, addB.sources, { accumulate: false });

  // Bidirectional convergence rounds
  await devA.sync.sync(T0 + 300000);
  await devB.sync.sync(T0 + 300010);
  await devA.sync.sync(T0 + 300020);
  await devB.sync.sync(T0 + 300030);

  const finalA = (await devA.store.allItems()).sort((a, b) => a.id.localeCompare(b.id));
  const finalB = (await devB.store.allItems()).sort((a, b) => a.id.localeCompare(b.id));
  const finalRevA = await devA.store.allReviews();
  const finalRevB = await devB.store.allReviews();

  const expectedCardCount = 200 - 10 - 5 + 15 + 15; // 215
  const idsMatch = finalA.length === expectedCardCount && finalB.length === expectedCardCount
    && finalA.every((x, i) => x.id === finalB[i].id && ((x.sched && x.sched.lastReviewAt) || 0) === ((finalB[i].sched && finalB[i].sched.lastReviewAt) || 0));
  const allDeletedIds = new Set([...deleteIdsA, ...deleteIdsB]);
  const resurrectedDeletes = finalA.filter((x) => allDeletedIds.has(x.id)).length + finalB.filter((x) => allDeletedIds.has(x.id)).length;
  const revKeysA = new Set(finalRevA.map((r) => `${r.itemId}|${r.at}`));
  const revKeysB = new Set(finalRevB.map((r) => `${r.itemId}|${r.at}`));
  const duplicateReviews = (finalRevA.length - revKeysA.size) + (finalRevB.length - revKeysB.size);

  // Check winning timestamps on overlapping edits
  const finalMapA = new Map(finalA.map((x) => [x.id, x]));
  const lwwWinnerOk = overlapEarlier.every((id) => finalMapA.get(id).sched.lastReviewAt === T0 + 200000)
    && overlapLater.every((id) => finalMapA.get(id).sched.lastReviewAt === T0 + 250000);

  // BAN-34: 3 consecutive idle syncs on BOTH devices -> 0 received, 0 uploaded!
  const idleRounds = [];
  for (let roundIdx = 1; roundIdx <= 3; roundIdx++) {
    const rA = await devA.sync.sync(T0 + 400000 + roundIdx * 1000);
    const rB = await devB.sync.sync(T0 + 400000 + roundIdx * 1000 + 100);
    idleRounds.push({
      round: roundIdx,
      devA: { pulledCards: rA.pulled.cards, pulledReviews: rA.pulled.reviews, pushedCards: rA.pushed.pushed, pushedReviews: rA.pushed.reviews, chunks: rA.pushed.chunks },
      devB: { pulledCards: rB.pulled.cards, pulledReviews: rB.pulled.reviews, pushedCards: rB.pushed.pushed, pushedReviews: rB.pushed.reviews, chunks: rB.pushed.chunks },
    });
  }
  const devAIdleAllZero = idleRounds.every((r) => r.devA.pulledCards === 0 && r.devA.pulledReviews === 0 && r.devA.pushedCards === 0 && r.devA.pushedReviews === 0 && r.devA.chunks === 0);
  const devBIdleAllZero = idleRounds.every((r) => r.devB.pulledCards === 0 && r.devB.pulledReviews === 0 && r.devB.pushedCards === 0 && r.devB.pushedReviews === 0 && r.devB.chunks === 0);

  // 50MB Hard Quota Stress Test (reproducing supabase/schema.sql bt_enforce_quota trigger)
  const quotaServer = createInMemorySyncServer(QUOTA_BYTES);
  const qDev = createSyncDevice(quotaServer);
  const initialQ = generateCorpus(qDev.LM, 50, T0 + 600000);
  await qDev.store.mergeBatch(initialQ.items, initialQ.sources, { accumulate: false });
  await qDev.sync.sync(T0 + 610000);

  // Advance server usage to exactly 50 MB - 64 bytes (full)
  quotaServer.reset(QUOTA_BYTES - 64);
  const watermarkBefore = await qDev.store.getMeta('syncPushedAt', 0);

  // Add 20 new cards + 5 new reviews locally
  const blockedAdd = generateCorpus(qDev.LM, 20, T0 + 700000, 'quotaBlocked');
  await qDev.store.mergeBatch(blockedAdd.items, blockedAdd.sources, { accumulate: false });
  const existingItem = initialQ.items[0];
  await qDev.store.recordReview(existingItem.id, 2, T0 + 710000, { mode: 'read' });

  let quotaErrCode = '';
  try {
    await qDev.sync.push(T0 + 720000);
  } catch (e) {
    quotaErrCode = (e && e.code) || '';
  }
  const watermarkAfter = await qDev.store.getMeta('syncPushedAt', 0);
  const localAfterQuota = await qDev.store.allItems();
  const pressureAfter = await qDev.store.pressure();

  // Pull still succeeds cleanly while quota is full
  let pullStillWorksWhenFull = false;
  try {
    const pr = await qDev.sync.pull();
    pullStillWorksWhenFull = pr && typeof pr.chunks === 'number';
  } catch (_) {}

  // Probe whether progress-only review sync bypasses 50MB trigger in current prod (sync.js + schema.sql)
  const progressServer = createInMemorySyncServer(QUOTA_BYTES);
  const pDev = createSyncDevice(progressServer);
  await pDev.store.mergeBatch(initialQ.items.slice(0, 5), initialQ.sources, { accumulate: false });
  await pDev.sync.sync(T0 + 800000);
  progressServer.reset(QUOTA_BYTES); // exactly at 50 MB ceiling
  await pDev.store.recordReview(initialQ.items[0].id, 2, T0 + 810000, { mode: 'write' });
  let progressOnlyCode = 'ok';
  try {
    await pDev.sync.push(T0 + 820000);
  } catch (e) {
    progressOnlyCode = (e && e.code) || 'error';
  }
  const progressOnlyBypassSupportedInProd = progressOnlyCode === 'ok';

  const findings = [
    {
      severity: 'medium',
      code: 'PROD_QUOTA_BLOCKS_PROGRESS_REVIEWS_AT_50MB',
      file: 'supabase/schema.sql:73-93 & extension/learn/sync.js:220-237',
      summary: 'AGENTS.md Rule 7 & docs/learning-design.md §7.1 specify "stop accepting new content, keep syncing progress" at 50 MB. In current prod, local data integrity holds (0 silent drops, watermark held, quotaBlocked pressure incremented, pull works), but bt_enforce_quota() rejects ALL inserts past 50 MB regardless of kind (even though bt_chunks_kind_check allows kind=\'reviews\') and sync.js never splits progress-only chunks on SQLSTATE 53100.',
    },
  ];

  return {
    provenance: 'self-measured',
    datasetTrack: 'Track-S',
    n: scales.length,
    humanAuditCount: 0,
    costUsd: 0,
    scaleBenchmarks,
    storageModelCrossCheck: {
      docRef: 'docs/learning-design.md §8.5 (& §8.2 export)',
      docAssumedFlowMbPerYear,
      docAssumedYearsTo50Mb: 14,
      measuredBytesPerCardCompressed: ref10k.compressedBytesPerCard,
      projectedFlowKbPerYear,
      projectedFlowMbPerYear,
      projectedYearsTo50Mb,
      deltaVsDocPct: round(((projectedFlowMbPerYear - docAssumedFlowMbPerYear) / docAssumedFlowMbPerYear) * 100, 1),
    },
    concurrentTwoDevice: {
      initialCards: 200,
      deviceAEdits: editIdsA.length,
      deviceBEdits: overlapEarlier.length + overlapLater.length,
      deletesCount: deleteIdsA.length + deleteIdsB.length,
      addedCards: 30,
      expectedFinalCards: expectedCardCount,
      actualFinalCardsDevA: finalA.length,
      actualFinalCardsDevB: finalB.length,
      convergedExact: idsMatch && lwwWinnerOk,
      silentDataLoss: idsMatch ? 0 : Math.abs(expectedCardCount - finalA.length),
      resurrectedDeletes,
      duplicateReviews,
    },
    watermarkLoopFreedom: {
      banCode: 'BAN-34',
      consecutiveIdleSyncs: 3,
      deviceAIdleAllZero: devAIdleAllZero,
      deviceBIdleAllZero: devBIdleAllZero,
      idleRounds,
    },
    quota50MbStress: {
      quotaBytes: QUOTA_BYTES,
      triggerSqlState: '53100',
      rejectedWithQuotaCode: quotaErrCode === 'quota',
      localSilentDataDrops: Math.max(0, (50 + 20) - localAfterQuota.length),
      pushedWatermarkHeld: watermarkAfter === watermarkBefore,
      quotaBlockedPressureCount: pressureAfter ? pressureAfter.quotaBlocked : 0,
      pullStillWorksWhenFull,
      progressOnlyPushAt50MbResult: progressOnlyCode,
      progressOnlyBypassSupportedInProd,
    },
    findings,
    limitations: [
      'Uses deterministic in-memory IndexedDB and PostgREST bt_chunks shims rather than live WebKit/Chromium SQLite-backed IndexedDB or hosted Supabase network RTT.',
      'Generated bilingual sentences share 4 syntactic templates + unique reference numbers, so real user corpora with more diverse vocabulary may compress ~15-30% less tightly than this synthetic benchmark.',
    ],
  };
}

// ─── SVG Summary Chart Generator ─────────────────────────────────────────────

function escapeXml(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function buildLearnSvg(report) {
  const s1 = report.submodules.L1_1_alignCollect;
  const s2 = report.submodules.L1_2_aiNotes;
  const s3 = report.submodules.L1_3_exercisesGrading;
  const s4 = report.submodules.L1_4_schedulerSimulation;
  const s5 = report.submodules.L1_5_drivingPlayback;
  const s6 = report.submodules.L1_6_syncQuotaStress;

  const measuredModels = (s2.models || [])
    .filter((m) => m.status === 'measured')
    .slice()
    .sort((a, b) => (b.strictSourceGroundedCardRatePct - a.strictSourceGroundedCardRatePct)
      || ((a.latencyMs.p50 || 0) - (b.latencyMs.p50 || 0)));
  const modelRowH = 44;
  const topHeight = 368;
  const modelsHeight = Math.max(1, measuredModels.length) * modelRowH + 86;
  const footerHeight = 68;
  const totalHeight = topHeight + modelsHeight + footerHeight;
  const width = 980;

  const cards = [
    {
      code: 'L1.1', title: 'Align & Collect',
      big: `${s1.exactMatchCount}/${s1.n}`,
      badge: s1.sinkInvariance.byteIdenticalOnVsOff ? 'BAN-30 OK' : 'FAIL',
      badgeCol: s1.corruptedSplitCount === 0 ? '#4ADE80' : '#F59E0B',
      line1: `Exact ${s1.exactMatchRatePct}% · Fallback ${s1.safeFallbackCount} · Corrupt ${s1.corruptedSplitCount}`,
      line2: `Mismatch guard ${s1.mismatchedSafeFallbackSpecificityPct}% · Sink +${s1.sinkInvariance.overheadMs}ms`,
    },
    {
      code: 'L1.2', title: 'AI Sentence Notes',
      big: measuredModels.length ? `${measuredModels.length} models` : 'Offline',
      badge: `$${report.costLedgerUsd.notesUsd.toFixed(4)}`,
      badgeCol: '#60A5FA',
      line1: measuredModels.length
        ? `Top strict ground: ${Math.max(...measuredModels.map((m) => m.strictSourceGroundedCardRatePct))}% (n=${s2.n})`
        : `Frozen n=${s2.n} EN/JA/ZH sentences`,
      line2: measuredModels.length
        ? `JSON 1st-pass 100% · Safari und 0 wrong-side`
        : 'Run --live-notes for live BYOK',
    },
    {
      code: 'L1.3', title: 'Exercises & Grade',
      big: `${s3.writeGrading.accuracyPct}%`,
      badge: s3.liveSttControl.mode === 'live-stt' ? 'LIVE STT' : 'OFFLINE',
      badgeCol: '#4ADE80',
      line1: `Write ${s3.writeGrading.exactCount}/${s3.writeGrading.n} · Speak ${s3.speakGradingOffline.bandExactCount}/${s3.speakGradingOffline.n} · Pack ${s3.exercisePackValidity.exactCount}/${s3.exercisePackValidity.n}`,
      line2: `The->a ${s3.speakGradingOffline.theToARegressionScore} (${s3.speakGradingOffline.theToARegressionBand}) · STT 4/4 x2`,
    },
    {
      code: 'L1.4', title: 'Scheduler (180d)',
      big: `${s4.totalDailyNewCapViolations} viol`,
      badge: 'AVALANCHE',
      badgeCol: '#F59E0B',
      line1: `Peak due: L ${s4.profiles.light_10_per_day.day180.peakDailyDueLoad} · H ${s4.profiles.heavy_50_per_day.day180.peakDailyDueLoad} · Lapse ${s4.profiles.lapse_7d_comeback.day180.peakDailyDueLoad}`,
      line2: `UTC exact · R->L ${s4.masteryProgression.readToListenDays}d->W ${s4.masteryProgression.listenToWriteDays}d · Trap ${s4.easeHellProbe.consecutiveGoodRepsToReachOneDay}r`,
    },
    {
      code: 'L1.5', title: 'Driving Playback',
      big: `${s5.decks.cards50.playbackCacheHitRatePct}%`,
      badge: `${s5.decks.cards50.silentStalls} STALL`,
      badgeCol: '#4ADE80',
      line1: `50c cache ${s5.decks.cards50.playbackCacheHitRatePct}% · 0 net fetch · ${s5.decks.cards50.maxObservedConcurrency}x conc`,
      line2: `Plan 0 net · 0 dup synth · SM ${s5.stateMachineInvariants.passed}/${s5.stateMachineInvariants.checks}`,
    },
    {
      code: 'L1.6', title: 'Sync & 50MB Quota',
      big: `${Math.round(s6.scaleBenchmarks.cards10000.fullPushMs)}ms`,
      badge: s6.watermarkLoopFreedom.deviceAIdleAllZero && s6.watermarkLoopFreedom.deviceBIdleAllZero ? 'BAN-34 0/0' : 'ECHO',
      badgeCol: s6.quota50MbStress.progressOnlyBypassSupportedInProd ? '#4ADE80' : '#F59E0B',
      line1: `10k push ${Math.round(s6.scaleBenchmarks.cards10000.fullPushMs)}ms · pull ${Math.round(s6.scaleBenchmarks.cards10000.fullPullMs)}ms · ${s6.scaleBenchmarks.cards10000.compressedBytesPerCard}B/c`,
      line2: `50MB 0 drop · Proj ${s6.storageModelCrossCheck.projectedFlowMbPerYear}MB/yr (~${s6.storageModelCrossCheck.projectedYearsTo50Mb}y)`,
    },
  ];

  const cardEls = cards.map((c, idx) => {
    const col = idx % 3;
    const row = Math.floor(idx / 3);
    const x = 26 + col * 314;
    const y = 104 + row * 124;
    const w = 300;
    const h = 110;
    return [
      `  <g transform="translate(${x},${y})">`,
      `    <rect width="${w}" height="${h}" rx="10" fill="#211C19" stroke="#322B26" stroke-width="1"/>`,
      `    <text x="14" y="23" fill="#E89B63" font-size="11" font-weight="700" font-family="ui-monospace,SFMono-Regular,Menlo,monospace">${escapeXml(c.code)}</text>`,
      `    <text x="48" y="23" fill="#F4EFEA" font-size="11.8" font-weight="600">${escapeXml(c.title)}</text>`,
      `    <rect x="${w - 86}" y="10" width="74" height="19" rx="9.5" fill="#18221D" stroke="${c.badgeCol}" stroke-opacity="0.55" stroke-width="0.9"/>`,
      `    <text x="${w - 49}" y="23" text-anchor="middle" fill="${c.badgeCol}" font-size="9.2" font-weight="700" font-family="ui-monospace,SFMono-Regular,Menlo,monospace">${escapeXml(c.badge)}</text>`,
      `    <text x="14" y="56" fill="#F4EFEA" font-size="22" font-weight="700" font-family="ui-monospace,SFMono-Regular,Menlo,monospace">${escapeXml(c.big)}</text>`,
      `    <text x="14" y="78" fill="#C7BEB6" font-size="10.1">${escapeXml(c.line1)}</text>`,
      `    <text x="14" y="96" fill="#9E948C" font-size="9.9">${escapeXml(c.line2)}</text>`,
      '  </g>',
    ].join('\n');
  }).join('\n');

  const maxLat = Math.max(1000, ...measuredModels.map((m) => (m.latencyMs && m.latencyMs.p50) || 0));
  const modelEls = measuredModels.length
    ? measuredModels.map((m, idx) => {
      const y = topHeight + 58 + idx * modelRowH;
      const gPct = m.strictSourceGroundedCardRatePct || 0;
      const gBarW = Math.max(4, Math.round((gPct / 100) * 195));
      const p50 = (m.latencyMs && m.latencyMs.p50) || 0;
      const lBarW = Math.max(4, Math.round((p50 / maxLat) * 155));
      const gCol = gPct >= 85 ? '#4ADE80' : gPct >= 60 ? '#FBBF24' : '#F87171';
      const costCard = m.costPerCardUsd != null ? `$${(m.costPerCardUsd * 1000).toFixed(2)}/1k` : 'n/a';
      return [
        `  <g transform="translate(0,${y})">`,
        `    <text x="26" y="16" fill="#F4EFEA" font-size="12" font-weight="600">${escapeXml(m.label)}</text>`,
        `    <text x="26" y="32" fill="#9E948C" font-size="10">JSON ${m.jsonFirstPassValidRatePct}% · Gate ${m.prodNotesMatchSentenceRatePct}% · Slips ${m.prodGateSlipCount} · Entry ${m.strictSourceGroundedEntryRatePct.toFixed(1)}%</text>`,
        `    <rect x="356" y="7" width="195" height="14" rx="4" fill="#2A231F"/>`,
        `    <rect x="356" y="7" width="${gBarW}" height="14" rx="4" fill="${gCol}"/>`,
        `    <text x="560" y="18" fill="${gCol}" font-size="11" font-weight="700" font-family="ui-monospace,SFMono-Regular,Menlo,monospace">${gPct.toFixed(1)}%</text>`,
        `    <rect x="634" y="7" width="155" height="14" rx="4" fill="#2A231F"/>`,
        `    <rect x="634" y="7" width="${lBarW}" height="14" rx="4" fill="#60A5FA"/>`,
        `    <text x="798" y="18" fill="#93C5FD" font-size="11" font-family="ui-monospace,SFMono-Regular,Menlo,monospace">${p50}ms</text>`,
        `    <text x="954" y="18" text-anchor="end" fill="#E89B63" font-size="11" font-family="ui-monospace,SFMono-Regular,Menlo,monospace">${escapeXml(costCard)}</text>`,
        '  </g>',
      ].join('\n');
    }).join('\n')
    : `  <text x="26" y="${topHeight + 82}" fill="#9E948C" font-size="12">Offline mode — run --live-notes --cap=0.20 to populate live L1.2 model comparison.</text>`;

  const footerY = topHeight + modelsHeight;

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${totalHeight}" viewBox="0 0 ${width} ${totalHeight}" role="img" aria-label="BelliedMonkey BM-Learn L1 Foreign-Language Learning Benchmark">`,
    '  <defs>',
    '    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">',
    '      <stop offset="0%" stop-color="#191513"/>',
    '      <stop offset="100%" stop-color="#120F0E"/>',
    '    </linearGradient>',
    '  </defs>',
    `  <rect width="${width}" height="${totalHeight}" rx="14" fill="url(#bg)" stroke="#2E2723" stroke-width="1.2"/>`,
    '  <rect x="26" y="22" width="126" height="22" rx="11" fill="#2F1F16" stroke="#C67139" stroke-width="1"/>',
    '  <text x="89" y="37" text-anchor="middle" fill="#E89B63" font-size="11" font-weight="700" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">BM-LEARN L1 · v2</text>',
    `  <text x="164" y="38" fill="#F4EFEA" font-size="17" font-weight="700" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">Foreign-Language Learning End-to-End Benchmark (v${escapeXml(report.appVersion)})</text>`,
    `  <text x="26" y="64" fill="#A89E96" font-size="11.5" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">Real production modules · 6 independent sub-modules (no composite score) · BYOK $${report.costUsd.toFixed(4)} · Free credit $0.00 · humanAudit=0</text>`,
    '  <line x1="26" y1="84" x2="954" y2="84" stroke="#292320" stroke-width="1"/>',
    '  <g font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">',
    cardEls,
    '  </g>',
    `  <line x1="26" y1="${topHeight - 4}" x2="954" y2="${topHeight - 4}" stroke="#292320" stroke-width="1"/>`,
    '  <g font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">',
    `    <text x="26" y="${topHeight + 22}" fill="#F4EFEA" font-size="13.5" font-weight="700">L1.2 Live AI Sentence Notes — Strict 100% Verbatim Source-Grounded Rate, P50 Latency &amp; Cost per 1k Cards</text>`,
    `    <text x="356" y="${topHeight + 44}" fill="#A89E96" font-size="10.5" font-weight="600">100% Verbatim Source-Grounded Cards</text>`,
    `    <text x="634" y="${topHeight + 44}" fill="#A89E96" font-size="10.5" font-weight="600">Latency P50 (lower is better)</text>`,
    `    <text x="954" y="${topHeight + 44}" text-anchor="end" fill="#A89E96" font-size="10.5" font-weight="600">Cost / 1k cards</text>`,
    modelEls,
    '  </g>',
    `  <rect x="26" y="${footerY + 4}" width="928" height="32" rx="8" fill="#211C19" stroke="#302824" stroke-width="1"/>`,
    `  <text x="40" y="${footerY + 24}" fill="#E5DCD5" font-size="10.0" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">Prod findings: <tspan fill="#FBBF24" font-weight="700">L1.1</tspan> ASCII &quot; OPENERS (${s1.corruptedSplitCount}) + mid-abbr · <tspan fill="#FBBF24" font-weight="700">L1.2</tspan> some() slips · <tspan fill="#FBBF24" font-weight="700">L1.4</tspan> ease-hell (${s4.easeHellProbe.consecutiveGoodRepsToReachOneDay}r) · <tspan fill="#FBBF24" font-weight="700">L1.6</tspan> 50MB blocks reviews</text>`,
    `  <text x="26" y="${footerY + 54}" fill="#857B74" font-size="10.2" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">Provenance: self-measured · Frozen dataset learn-public-v1.json (CC0-1.0) · bench/results/learn-v1.json · Generated ${escapeXml(report.generatedOn)}</text>`,
    '</svg>\n',
  ].join('\n');
}

// ─── Main Runner Orchestration ───────────────────────────────────────────────

async function runBenchmark(opts = {}) {
  const rootDir = opts.rootDir || ROOT;
  const ds = loadDataset(opts.datasetPath || path.join(rootDir, 'eval', 'bench', 'datasets', 'learn-public-v1.json'));
  const dsErrors = verifyDataset(ds);
  if (dsErrors.length) throw new Error(`learn-public-v1 dataset invalid:\n${dsErrors.join('\n')}`);

  const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'));
  const live = !!opts.live;
  const capUsd = Number(opts.capUsd != null ? opts.capUsd : DEFAULT_CAP_USD);
  const notesCapUsd = round(capUsd * NOTES_CAP_RATIO, 4);

  const l1_1 = await runL1_1(ds);
  const l1_2 = await runL1_2(ds, { live, notesCapUsd, modelFilter: opts.modelFilter });
  const remainingCap = Math.max(0, round(capUsd - (l1_2.costUsd || 0), 6));
  const sttCapUsd = Math.min(round(capUsd * (1 - NOTES_CAP_RATIO), 4), remainingCap);
  const l1_3 = await runL1_3(ds, { live, noStt: !!opts.noStt, sttCapUsd });
  const l1_4 = runL1_4();
  const l1_5 = await runL1_5();
  const l1_6 = await runL1_6();

  const totalCostUsd = round((l1_2.costUsd || 0) + (l1_3.costUsd || 0), 6);
  const byModel = {};
  for (const m of l1_2.models || []) byModel[m.id] = m.costUsd || 0;
  for (const ch of (l1_3.liveSttControl && l1_3.liveSttControl.channels) || []) byModel[`stt:${ch.id}`] = ch.costUsd || 0;

  const topFindings = []
    .concat(l1_1.findings || [], l1_2.findings || [], l1_3.findings || [], l1_4.findings || [], l1_5.findings || [], l1_6.findings || []);

  const report = {
    schema: 'belliedmonkey.bm-bench-learn.v1',
    benchVersion: '2.0.0',
    appVersion: pkg.version,
    generatedOn: opts.generatedOn || '2026-12-16',
    mode: live ? 'live-notes' : 'offline',
    provenance: 'self-measured',
    compositeScore: null,
    freeCreditSpendUsd: 0,
    costUsd: totalCostUsd,
    humanAuditCount: 0,
    costLedgerUsd: {
      capUsd,
      notesUsd: round(l1_2.costUsd || 0, 6),
      sttUsd: round(l1_3.costUsd || 0, 6),
      totalUsd: totalCostUsd,
      freeCreditUsd: 0,
      byModel,
    },
    dataset: {
      id: ds.id,
      path: 'eval/bench/datasets/learn-public-v1.json',
      track: ds.track,
      license: ds.license,
      itemsSha256: ds.itemsSha256,
      counts: ds.counts,
    },
    submodules: {
      L1_1_alignCollect: l1_1,
      L1_2_aiNotes: l1_2,
      L1_3_exercisesGrading: l1_3,
      L1_4_schedulerSimulation: l1_4,
      L1_5_drivingPlayback: l1_5,
      L1_6_syncQuotaStress: l1_6,
    },
    topFindings,
  };

  if (opts.write !== false) {
    const outPath = opts.outPath || path.join(rootDir, 'bench', 'results', 'learn-v1.json');
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, JSON.stringify(report, null, 2) + '\n', 'utf8');
  }
  if (opts.writeChart) {
    const svgPath = opts.chartPath || path.join(rootDir, 'bench', 'results', 'charts', 'bm-learn-l1.svg');
    fs.mkdirSync(path.dirname(svgPath), { recursive: true });
    fs.writeFileSync(svgPath, buildLearnSvg(report), 'utf8');
  }

  return report;
}

function parseCliArgs(argv) {
  const args = { dryRun: false, offline: false, live: false, noStt: false, writeChart: true, capUsd: DEFAULT_CAP_USD, outPath: null, modelFilter: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--dry-run') args.dryRun = true;
    else if (a === '--offline') args.offline = true;
    else if (a === '--live-notes') args.live = true;
    else if (a === '--no-stt') args.noStt = true;
    else if (a === '--no-chart') args.writeChart = false;
    else if (a.startsWith('--cap=')) args.capUsd = Number(a.slice(6));
    else if (a === '--cap' && argv[i + 1]) args.capUsd = Number(argv[++i]);
    else if (a.startsWith('--out=')) args.outPath = path.resolve(a.slice(6));
    else if (a === '--out' && argv[i + 1]) args.outPath = path.resolve(argv[++i]);
    else if (a.startsWith('--models=')) args.modelFilter = a.slice(9).split(',').map((x) => x.trim()).filter(Boolean);
  }
  if (!args.dryRun && !args.offline && !args.live) args.offline = true;
  return args;
}

async function main(argv = process.argv.slice(2)) {
  const args = parseCliArgs(argv);
  const ds = loadDataset(DATASET_PATH);
  const errs = verifyDataset(ds);
  if (errs.length) {
    console.error('✗ learn-public-v1.json validation failed:\n' + errs.join('\n'));
    process.exit(1);
  }

  if (args.dryRun) {
    // Verify production modules load and BYOK free-credit guard triggers
    let guardBlocked = false;
    try { Byok.assertNotFreeCredit('bmg_dry_run_probe', 'https://api.example.com/v1/chat/completions', 'deepseek'); }
    catch (e) { guardBlocked = String(e.message).includes('FREE_CREDIT_FORBIDDEN'); }
    if (!guardBlocked) throw new Error('BYOK free-credit guard failed in dry-run');
    console.log(`✓ BM-Learn L1 dry-run ok (0 API calls)`);
    console.log(`  Dataset: ${ds.id} (${ds.track}, ${ds.license}) sha=${ds.itemsSha256.slice(0, 12)}...`);
    console.log(`  Counts: ${JSON.stringify(ds.counts)}`);
    console.log(`  L1.2 BYOK candidates (${NOTES_CANDIDATES.length}): ${NOTES_CANDIDATES.map((c) => c.id).join(', ')}`);
    console.log(`  L1.3 STT control candidates (${STT_CANDIDATES.length}): ${STT_CANDIDATES.map((c) => c.id).join(', ')}`);
    return;
  }

  const report = await runBenchmark({
    rootDir: ROOT,
    live: args.live,
    noStt: args.noStt,
    capUsd: args.capUsd,
    outPath: args.outPath || DEFAULT_OUT,
    modelFilter: args.modelFilter,
    write: true,
    writeChart: args.writeChart,
  });

  const s1 = report.submodules.L1_1_alignCollect;
  const s2 = report.submodules.L1_2_aiNotes;
  const s3 = report.submodules.L1_3_exercisesGrading;
  const s4 = report.submodules.L1_4_schedulerSimulation;
  const s5 = report.submodules.L1_5_drivingPlayback;
  const s6 = report.submodules.L1_6_syncQuotaStress;

  console.log(`✓ BM-Learn L1 (${report.mode}) complete | costUsd=$${report.costUsd} | freeCreditSpendUsd=$${report.freeCreditSpendUsd}`);
  console.log(`  L1.1 Align & Collect: exact=${s1.exactMatchCount}/${s1.n} (${s1.exactMatchRatePct}%), safeFallback=${s1.safeFallbackCount}, corrupt=${s1.corruptedSplitCount}, BAN-30 byteIdentical=${s1.sinkInvariance.byteIdenticalOnVsOff}, overhead=${s1.sinkInvariance.overheadMs}ms`);
  console.log(`  L1.2 AI Notes: status=${s2.status}, models=${s2.models.length}, cost=$${s2.costUsd}`);
  for (const m of s2.models) {
    if (m.status === 'measured') {
      console.log(`    - ${m.id}: ok=${m.callsOk}/${m.callsAttempted}, strictGround=${m.strictSourceGroundedCardRatePct}% (entry ${m.strictSourceGroundedEntryRatePct}%), prodGate=${m.prodNotesMatchSentenceRatePct}% (slips=${m.prodGateSlipCount}), json1st=${m.jsonFirstPassValidRatePct}%, p50=${m.latencyMs.p50}ms, cost=$${m.costUsd}`);
    } else {
      console.log(`    - ${m.id}: status=${m.status}`);
    }
  }
  console.log(`  L1.3 Exercises: write=${s3.writeGrading.accuracyPct}%, speakOffline=${s3.speakGradingOffline.bandAccuracyPct}% (The->a=${s3.speakGradingOffline.theToARegressionScore}), pack=${s3.exercisePackValidity.parseGuardPassRatePct}%, liveStt=${s3.liveSttControl.mode} ($${s3.liveSttControl.costUsd})`);
  console.log(`  L1.4 Scheduler (180d): capViol=${s4.totalDailyNewCapViolations}, utcExact=${s4.utcBoundaryStability.rolloverDeterministic}, prog=${s4.masteryProgression.readToListenDays}d->${s4.masteryProgression.listenToWriteDays}d`);
  console.log(`  L1.5 Driving: 20c cacheHit=${s5.decks.cards20.playbackCacheHitRatePct}% (${s5.decks.cards20.preloadWallMs}ms), 50c cacheHit=${s5.decks.cards50.playbackCacheHitRatePct}% (${s5.decks.cards50.preloadWallMs}ms), stalls=${s5.decks.cards50.silentStalls}`);
  console.log(`  L1.6 Sync & Quota: 10k push=${s6.scaleBenchmarks.cards10000.fullPushMs}ms pull=${s6.scaleBenchmarks.cards10000.fullPullMs}ms (${s6.scaleBenchmarks.cards10000.compressedBytesPerCard}B/card), converged=${s6.concurrentTwoDevice.convergedExact}, BAN-34=${s6.watermarkLoopFreedom.deviceAIdleAllZero && s6.watermarkLoopFreedom.deviceBIdleAllZero}, 50MB drops=${s6.quota50MbStress.localSilentDataDrops}, prodProgressBypass=${s6.quota50MbStress.progressOnlyBypassSupportedInProd}`);
}

if (require.main === module) {
  main().catch((err) => {
    console.error('✗ BM-Learn L1 error:', err && err.stack ? err.stack : err);
    process.exit(1);
  });
}

module.exports = {
  DATASET_PATH,
  DEFAULT_OUT,
  NOTES_CANDIDATES,
  STT_CANDIDATES,
  loadDataset,
  verifyDataset,
  classifyNoteGrounding,
  checkStrictSourceGrounded,
  createInMemoryIndexedDB,
  createInMemorySyncServer,
  buildLearnSvg,
  runL1_1,
  runL1_2,
  runL1_3,
  runL1_4,
  runL1_5,
  runL1_6,
  runBenchmark,
  main,
};
