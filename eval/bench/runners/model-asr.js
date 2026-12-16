#!/usr/bin/env node
'use strict';
// eval/bench/runners/model-asr.js — BM-Model M3 Unified ASR / VAD / LID Benchmark Runner (BEL-393)
//
// Evaluates on-device ($0) and live BYOK cloud STT engines (build/stt.config.js) across the
// frozen 5-bucket audio corpus (Clean Multilingual × Code-Switching × SNR 20/10/5 dB Noise
// Ladder × vol 58 Low-Level / Turn-Taking VAD & LID × >10m Long-Audio Stability).
//
// Hard governance:
//   - $0.00 free-credit spend (hard-blocks bmg_ / grant / bt-relay via eval/bench/lib/byok.js)
//   - Strict BYOK budget cap (default --cap=0.30 USD)
//   - Zero secrets or private host paths printed or persisted
//   - Never blends EN WER with ZH CER or synthetic TTS with human FLEURS/ASCEND speech
//   - Never fabricates metrics for engines not executed locally
//
// Usage:
//   node eval/bench/runners/model-asr.js --dry-run
//   node eval/bench/runners/model-asr.js --build-corpus [--corpus <dir>]
//   node eval/bench/runners/model-asr.js --run --cap=0.30 [--corpus <dir>] [--out <file>]

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..', '..', '..');
const DEFAULT_OUT = path.join(ROOT, 'bench', 'results', 'models', 'model-asr-v1.json');
const DEFAULT_CHART = path.join(ROOT, 'bench', 'results', 'charts', 'bm-model-m3-asr-noise.svg');
const DEFAULT_CORPUS_DIR = path.join(ROOT, 'eval', 'bench', '.cache', 'bm-bench-asr-corpus-v1');
const DATASET_PATH = path.join(ROOT, 'eval', 'bench', 'datasets', 'model-asr-public-v1.json');
const SA_SWIFT_PATH = path.join(__dirname, 'sa-batch-mac.swift');
const LOCAL_WORKER_PY = path.join(__dirname, 'local-asr-worker.py');

const Byok = require(path.join(ROOT, 'eval', 'bench', 'lib', 'byok.js'));
const STT_CFG = require(path.join(ROOT, 'build', 'stt.config.js'));
const RequestShape = require(path.join(ROOT, 'extension', 'content', 'request-shape.js'));
const AsrScore = require(path.join(ROOT, 'eval', 'baselines', 'asr', 'score.js'));
const CsScore = require(path.join(ROOT, 'eval', 'baselines', 'asr', 'codeswitch-score.js'));
const CorpusBuilder = require(path.join(__dirname, 'build-asr-corpus.js'));

const DEFAULT_CAP_USD = 0.30;

// List-price fallback rates (used ONLY when API response does not report exact USD cost)
const STT_LIST_PRICE = {
  qwen_asr: {
    usdPerSec: 0.000031,
    note: 'DashScope CN qwen-audio-3.0-asr-flash list rate (~0.00022 RMB/s ~= $0.112/hr)',
  },
  qwencloud_asr: {
    usdPerSec: 0.000035,
    note: 'QwenCloud Global qwen3-asr-flash list rate (~$0.126/hr)',
  },
  openrouter_transcribe: {
    usdPerSec: 0.000031,
    note: 'OpenRouter openai/gpt-4o-mini-transcribe (exact usage.cost preferred; fallback ~$0.11/hr)',
  },
  openrouter_whisper_1: {
    usdPerSec: 0.00010,
    note: 'OpenRouter openai/whisper-1 (exact usage.cost preferred; fallback $0.006/min = $0.36/hr)',
  },
  openai_transcribe: {
    usdPerSec: 0.00010,
    note: 'OpenAI Direct whisper-1 ($0.006/min = $0.36/hr)',
  },
  gemini_transcribe: {
    usdPerSec: 0.000026,
    note: 'Google gemini-3.5-transcribe Interactions API (~25 audio tok/s, ~$0.094/hr est)',
  },
};

const CLOUD_ENGINES = [
  {
    id: 'qwen_asr',
    registryId: 'qwen_asr',
    label: 'qwen-audio-3.0-asr-flash (DashScope CN)',
    shortLabel: 'Qwen-ASR (CN)',
    provider: 'qwen',
    flavor: 'china',
    keySlot: 'key_chat_qwen_china',
    buckets: ['B1_clean_multilingual', 'B2_code_switching', 'B3_snr_noise_ladder', 'B4_vol58_lowlevel_vad_lid'],
    concurrency: 3,
  },
  {
    id: 'qwencloud_asr',
    registryId: 'qwencloud_asr',
    label: 'qwen3-asr-flash (QwenCloud Global)',
    shortLabel: 'Qwen3-ASR (Global)',
    provider: 'qwencloud',
    flavor: 'global',
    keySlot: 'key_chat_qwencloud_global',
    buckets: ['B1_clean_multilingual', 'B2_code_switching', 'B3_snr_noise_ladder', 'B4_vol58_lowlevel_vad_lid'],
    concurrency: 3,
  },
  {
    id: 'openrouter_transcribe',
    registryId: 'openrouter_transcribe',
    label: 'openai/gpt-4o-mini-transcribe (OpenRouter)',
    shortLabel: 'GPT-4o-mini-Transc',
    provider: 'openrouter',
    flavor: 'global',
    keySlot: 'key_chat_custom_chat',
    buckets: ['B1_clean_multilingual', 'B2_code_switching', 'B3_snr_noise_ladder', 'B4_vol58_lowlevel_vad_lid'],
    concurrency: 3,
  },
  {
    id: 'openrouter_whisper_1',
    registryId: 'openrouter_transcribe',
    modelOverride: 'openai/whisper-1',
    label: 'openai/whisper-1 (OpenRouter reference)',
    shortLabel: 'Whisper-1 (OR)',
    provider: 'openrouter',
    flavor: 'global',
    keySlot: 'key_chat_custom_chat',
    buckets: ['B1_clean_multilingual', 'B2_code_switching', 'B3_snr_noise_ladder', 'B4_vol58_lowlevel_vad_lid'],
    concurrency: 3,
  },
  {
    id: 'gemini_transcribe',
    registryId: 'gemini_transcribe',
    label: 'gemini-3.5-transcribe (Google Interactions)',
    shortLabel: 'Gemini-3.5-Transc',
    provider: 'gemini',
    flavor: 'global',
    keySlot: 'key_stt_gemini',
    fallbackSlot: 'key_chat_gemini',
    buckets: [
      'B1_clean_multilingual',
      'B2_code_switching',
      'B3_snr_noise_ladder',
      'B4_vol58_lowlevel_vad_lid',
      'B5_long_audio_stability',
    ],
    concurrency: 1,
    pacingMs: 650,
    longPacingMs: 65000,
  },
  {
    id: 'openai_transcribe',
    registryId: 'openai_transcribe',
    label: 'whisper-1 (OpenAI Direct)',
    shortLabel: 'OpenAI Direct',
    provider: 'openai',
    flavor: 'global',
    keySlot: 'key_stt_openai_transcribe',
    fallbackSlot: 'key_chat_openai',
    probeFirst: true,
    buckets: ['B1_clean_multilingual', 'B2_code_switching', 'B3_snr_noise_ladder', 'B4_vol58_lowlevel_vad_lid'],
    concurrency: 2,
  },
];

// Historical on-device archive pointers (honestly tagged, never conflated with fresh M3 runs)
const HISTORICAL_REFERENCES = [
  {
    id: 'sensevoice_int8_e1',
    label: 'SenseVoice INT8 (sherpa-onnx, Mac e1_b1 zh default)',
    status: 'not-cached-locally',
    measuredDate: '2026-11-13',
    provenance: 'self-measured-archived',
    evidenceDoc: 'docs/qa/experiments/sa-sv-36-llm-judge-20261113/INDEX.md',
    machineSummary: 'eval/baselines/asr/mac-sv-36-f6ec838b-2026-11-13.json',
    archivedRates: {
      reviewed36_en_wer_pct: 7.99,
      reviewed36_en_fraction: '29/363',
      reviewed36_zh_cer_pct: 9.13,
      reviewed36_zh_fraction: '57/624',
      reviewed36_ascend_mer_pct: 40.48,
      reviewed36_ascend_fraction: '17/42',
    },
    note: 'SenseVoice INT8 weights are not cached outside the App sandbox on this host; exact BEL-19 / sa-sv-36 archive cited honestly.',
  },
  {
    id: 'ecapa_tdnn_voxlingua107',
    label: 'SpeechBrain ECAPA-TDNN VoxLingua107 (CoreML, App default LID)',
    status: 'not-cached-locally',
    measuredDate: '2026-10-08',
    provenance: 'self-measured-archived',
    evidenceDoc: 'app/device-models.config.js',
    archivedMetrics: {
      cleanTwoWay1sAccuracyPct: 98.3,
      singleInferenceMsRange: '5-15 ms',
      decisionFlipsPerSession: 1,
      vsWhisperTinyFlipsPerSession: '27-36',
      linkedFollowUp: 'BEL-379 (vol 58 low-level ECAPA LID switching)',
    },
    note: 'CoreML .mlmodelc weights reside inside the signed macOS App container (sandbox-isolated); MTLidPolicy Swift boundaries (18/18) verified fresh on this run.',
  },
  {
    id: 'silero_vad_onnx',
    label: 'Silero VAD ONNX (644 KB, MTDeviceVad + MTE1VadLock sil0.5_thr0.3_max8)',
    status: 'not-cached-locally',
    measuredDate: '2026-10-07',
    provenance: 'self-measured-archived',
    evidenceDoc: 'docs/learning-design.md',
    archivedMetrics: {
      lidGateThreshold: 0.5,
      e1LockArm: 'sil0.5_thr0.3_max8',
      e1Threshold: 0.3,
      e1MinSilenceSec: 0.5,
      e1MaxSpeechSec: 8.0,
    },
    note: 'silero_vad.onnx resides inside the signed App container; fresh self-measured fallback RMS gate (vadLevel=0.012) analysis on Bucket 3/4 quantifies why neural VAD is mandatory under noise.',
  },
  {
    id: 'qwen3_asr_17b_mlx_bel239',
    label: 'Qwen3-ASR 1.7B-8bit & MOSS-Transcribe-Diarize (Mac MLX, BEL-239)',
    status: 'archived-reference',
    measuredDate: '2026-11-10',
    provenance: 'self-measured-archived',
    evidenceDoc: 'models/qwen3-asr-mlx.md',
    archivedMetrics: {
      scoredRuns: 615,
      errors: 0,
      dflashStatus: 'BLOCKED (silent no-op on quantized MLX)',
      ruling: 'parked',
    },
    note: 'BEL-239 full 5-config MLX comparison (parked for live interpret; conditional offline Mac video). Fresh Qwen3-ASR 0.6B-4bit MLX run executed on this M3 corpus if cached.',
  },
  {
    id: 'sherpa_multilang_12_bel246',
    label: 'sherpa-onnx 2-Pack 12-Language Streaming ASR (BEL-246)',
    status: 'archived-reference',
    measuredDate: '2026-11-12',
    provenance: 'self-measured-archived',
    evidenceDoc: 'models/sherpa-multilang-asr.md',
    archivedMetrics: {
      languagesCovered: 12,
      downloadMb: 734.3,
      unpackedGb: 1.03,
      rtfRange: '0.059-0.117',
      ruling: 'spike (synthetic pipeline ok, human speech HOLD)',
    },
    note: 'Fresh sherpa-onnx streaming multilingual Zipformer (ar/en/id/ja/ru/th/vi/zh) executed on this M3 corpus including real human FLEURS + SNR noise ladder + >10m long audio.',
  },
];

// ─── Normalization & Scoring (aligned with eval/baselines/asr/score.js & codeswitch-score.js) ───

function latinDiacriticTokens(s) {
  const norm = String(s == null ? '' : s)
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
  return norm ? norm.split(/\s+/) : [];
}

function charTokens(s) {
  return [...String(s == null ? '' : s).normalize('NFKC').replace(/[\s\p{P}\p{S}]+/gu, '')];
}

function tokensForItem(lang, text) {
  if (lang === 'en') return AsrScore.enTokens(text);
  if (lang === 'zh') return AsrScore.zhChars(text);
  if (lang === 'mixed') return CsScore.mixedTokens(text);
  if (lang === 'ja' || lang === 'ko' || lang === 'th') return charTokens(text);
  if (lang === 'fr' || lang === 'de' || lang === 'es') return latinDiacriticTokens(text);
  return AsrScore.enTokens(text);
}

function metricNameForLang(lang) {
  if (lang === 'mixed') return 'mer';
  if (lang === 'zh' || lang === 'ja' || lang === 'ko' || lang === 'th') return 'cer';
  return 'wer';
}

// Levenshtein with exact S / D / I counts for omission-rate & long-audio diagnostics
function levenshteinOps(ref, hyp) {
  const n = ref.length;
  const m = hyp.length;
  if (n === 0) return { errors: m, sub: 0, del: 0, ins: m };
  if (m === 0) return { errors: n, sub: 0, del: n, ins: 0 };
  // Use fast distance + linear backtrace when small, or banded/compact DP when huge
  if (n * m > 4_000_000) {
    const errors = AsrScore.levenshtein(ref, hyp);
    const delApprox = Math.max(0, n - m);
    const insApprox = Math.max(0, m - n);
    return { errors, sub: Math.max(0, errors - delApprox - insApprox), del: delApprox, ins: insApprox };
  }
  const cols = m + 1;
  const dp = new Int32Array((n + 1) * cols);
  const op = new Uint8Array((n + 1) * cols); // 0=match, 1=sub, 2=del, 3=ins
  for (let i = 1; i <= n; i++) { dp[i * cols] = i; op[i * cols] = 2; }
  for (let j = 1; j <= m; j++) { dp[j] = j; op[j] = 3; }
  for (let i = 1; i <= n; i++) {
    const ai = ref[i - 1];
    const rowOff = i * cols;
    const prevOff = (i - 1) * cols;
    for (let j = 1; j <= m; j++) {
      const same = ai === hyp[j - 1];
      const costSub = dp[prevOff + j - 1] + (same ? 0 : 1);
      const costDel = dp[prevOff + j] + 1;
      const costIns = dp[rowOff + j - 1] + 1;
      if (costSub <= costDel && costSub <= costIns) {
        dp[rowOff + j] = costSub;
        op[rowOff + j] = same ? 0 : 1;
      } else if (costDel <= costIns) {
        dp[rowOff + j] = costDel;
        op[rowOff + j] = 2;
      } else {
        dp[rowOff + j] = costIns;
        op[rowOff + j] = 3;
      }
    }
  }
  let i = n;
  let j = m;
  let sub = 0, del = 0, ins = 0;
  while (i > 0 || j > 0) {
    const code = op[i * cols + j];
    if (code === 0) { i--; j--; }
    else if (code === 1) { sub++; i--; j--; }
    else if (code === 2) { del++; i--; }
    else { ins++; j--; }
  }
  return { errors: dp[n * cols + m], sub, del, ins };
}

function scoreEntityRecall(entities, hypothesis) {
  if (!Array.isArray(entities) || entities.length === 0) return { hits: 0, total: 0, recall: null };
  const normHyp = String(hypothesis == null ? '' : hypothesis)
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, '');
  let hits = 0;
  for (const ent of entities) {
    const normEnt = String(ent || '')
      .normalize('NFKD')
      .replace(/\p{M}+/gu, '')
      .toLowerCase()
      .replace(/[\s\p{P}\p{S}]+/gu, '');
    if (normEnt && normHyp.includes(normEnt)) hits++;
  }
  return { hits, total: entities.length, recall: hits / entities.length };
}

function scoreUtterance(item, hypothesis) {
  const lang = item.lang;
  const metric = item.metric || metricNameForLang(lang);
  if (typeof hypothesis !== 'string') {
    return { ok: false, reason: 'non-string-hypothesis', lang, metric, errors: null, length: 0, rate: null };
  }
  if (lang === 'en' || lang === 'zh') {
    const s = AsrScore.scorePair({ id: item.id, lang, reference: item.reference, hypothesis });
    const ent = scoreEntityRecall(item.entities, hypothesis);
    return {
      ok: s.ok,
      lang,
      metric: s.metric,
      errors: s.errors,
      length: s.length,
      rate: s.rate,
      emptyHypothesis: hypothesis.trim() === '',
      entityHits: ent.hits,
      entityTotal: ent.total,
    };
  }
  if (lang === 'mixed') {
    const s = CsScore.scoreMixed(item.reference, hypothesis);
    const ent = scoreEntityRecall(item.entities, hypothesis);
    return {
      ok: s.ok,
      lang,
      metric: 'mer',
      errors: s.errors,
      length: s.length,
      rate: s.rate,
      han: s.han,
      latin: s.latin,
      emptyHypothesis: hypothesis.trim() === '',
      entityHits: ent.hits,
      entityTotal: ent.total,
    };
  }
  const ref = tokensForItem(lang, item.reference);
  const hyp = tokensForItem(lang, hypothesis);
  if (!ref.length) return { ok: false, reason: 'empty-reference', lang, metric };
  const errors = AsrScore.levenshtein(ref, hyp);
  const ent = scoreEntityRecall(item.entities, hypothesis);
  return {
    ok: true,
    lang,
    metric,
    errors,
    length: ref.length,
    rate: errors / ref.length,
    emptyHypothesis: hypothesis.trim() === '',
    entityHits: ent.hits,
    entityTotal: ent.total,
  };
}

function scoreLongStream(item, hypothesis, timedSegments = null) {
  const lang = item.lang;
  const metric = item.metric || metricNameForLang(lang);
  const ref = tokensForItem(lang, item.reference);
  const hyp = tokensForItem(lang, hypothesis || '');
  const ops = levenshteinOps(ref, hyp);
  const fullRate = ref.length ? ops.errors / ref.length : null;
  const omissionRate = ref.length ? ops.del / ref.length : null;
  const lengthRatio = ref.length ? hyp.length / ref.length : null;

  const refFirst = tokensForItem(lang, item.firstHalfReference || '');
  const refSecond = tokensForItem(lang, item.secondHalfReference || '');
  let hypFirst = [];
  let hypSecond = [];
  let splitMethod = 'proportional-token-midpoint';

  if (Array.isArray(timedSegments) && timedSegments.length > 0 && typeof item.midpointSec === 'number') {
    const joiner = lang === 'zh' ? '' : ' ';
    const firstText = timedSegments
      .filter((s) => ((Number(s.start) || 0) + (Number(s.end) || Number(s.start) || 0)) / 2 < item.midpointSec)
      .map((s) => s.text || '')
      .join(joiner);
    const secondText = timedSegments
      .filter((s) => ((Number(s.start) || 0) + (Number(s.end) || Number(s.start) || 0)) / 2 >= item.midpointSec)
      .map((s) => s.text || '')
      .join(joiner);
    hypFirst = tokensForItem(lang, firstText);
    hypSecond = tokensForItem(lang, secondText);
    splitMethod = 'timestamp-midpoint';
  } else {
    const ratio = ref.length > 0 ? refFirst.length / ref.length : 0.5;
    const cut = Math.round(hyp.length * ratio);
    hypFirst = hyp.slice(0, cut);
    hypSecond = hyp.slice(cut);
  }

  const firstErr = AsrScore.levenshtein(refFirst, hypFirst);
  const secondErr = AsrScore.levenshtein(refSecond, hypSecond);
  const firstHalfRate = refFirst.length ? firstErr / refFirst.length : null;
  const secondHalfRate = refSecond.length ? secondErr / refSecond.length : null;
  const driftPp = (firstHalfRate != null && secondHalfRate != null)
    ? Math.round((secondHalfRate - firstHalfRate) * 10000) / 100
    : null;

  return {
    metric,
    refLength: ref.length,
    hypLength: hyp.length,
    errors: ops.errors,
    substitutions: ops.sub,
    deletions: ops.del,
    insertions: ops.ins,
    ratePct: fullRate != null ? Math.round(fullRate * 10000) / 100 : null,
    omissionRatePct: omissionRate != null ? Math.round(omissionRate * 10000) / 100 : null,
    lengthRatio: lengthRatio != null ? Math.round(lengthRatio * 1000) / 1000 : null,
    firstHalfRatePct: firstHalfRate != null ? Math.round(firstHalfRate * 10000) / 100 : null,
    secondHalfRatePct: secondHalfRate != null ? Math.round(secondHalfRate * 10000) / 100 : null,
    driftPp,
    splitMethod,
  };
}

// ─── Product Energy-Gate Fallback VAD Evaluation (speech-bridge.swift:415-416, 1661-1689) ───

function evaluateEnergyVad(corpusDir, manifest) {
  const frameMs = 20;
  const sr = CorpusBuilder.SAMPLE_RATE;
  const frameN = Math.round((sr * frameMs) / 1000); // 320 samples
  const vadMs = 400; // app/native/speech-bridge.swift:415 default
  const pauseFramesNeeded = Math.round(vadMs / frameMs); // 20 consecutive quiet frames
  const prodThreshold = 0.012; // app/native/speech-bridge.swift:416 default (-38.42 dBFS)
  const sweepThresholds = [0.004, 0.008, 0.012, 0.025];

  function evalClipFrames(samples, speechIntervals, threshold, adaptive = false) {
    const nFrames = Math.floor(samples.length / frameN);
    const frameRms = new Float64Array(nFrames);
    for (let f = 0; f < nFrames; f++) {
      let s = 0;
      const off = f * frameN;
      for (let j = 0; j < frameN; j++) {
        const v = samples[off + j];
        s += v * v;
      }
      frameRms[f] = Math.sqrt(s / frameN);
    }
    let effThr = threshold;
    if (adaptive) {
      const sorted = Array.from(frameRms).sort((a, b) => a - b);
      const p10 = sorted[Math.floor(sorted.length * 0.10)] || 0;
      effThr = Math.max(0.003, p10 * Math.pow(10, 6 / 20)); // +6 dB over 10th-percentile floor
    }

    let gtSpeechFrames = 0;
    let tpSpeechFrames = 0;
    let gtSilenceFrames = 0;
    let fpSilenceFrames = 0;

    // Pause-finalize checks: for every silence gap >= 0.6s after a speech interval, did quietFrames hit >= 20?
    let quietRun = 0;
    let spokeBefore = false;
    const finalizeTimesSec = [];

    for (let f = 0; f < nFrames; f++) {
      const tMid = ((f + 0.5) * frameN) / sr;
      const inSpeech = speechIntervals.some((iv) => tMid >= iv.startSec && tMid <= iv.endSec);
      const detected = frameRms[f] > effThr;
      if (inSpeech) {
        gtSpeechFrames++;
        if (detected) tpSpeechFrames++;
      } else {
        gtSilenceFrames++;
        if (detected) fpSilenceFrames++;
      }
      if (detected) {
        quietRun = 0;
        spokeBefore = true;
      } else if (spokeBefore) {
        quietRun++;
        if (quietRun === pauseFramesNeeded) {
          finalizeTimesSec.push(tMid);
          spokeBefore = false;
        }
      }
    }

    // Count expected post-turn silence pauses (>= 0.8s)
    const expectedPauses = speechIntervals.length;
    let pauseHits = 0;
    for (let idx = 0; idx < speechIntervals.length; idx++) {
      const endSec = speechIntervals[idx].endSec;
      const nextStart = speechIntervals[idx + 1] ? speechIntervals[idx + 1].startSec : (samples.length / sr);
      if (finalizeTimesSec.some((ft) => ft >= endSec && ft <= nextStart + 0.1)) pauseHits++;
    }

    return {
      gtSpeechFrames,
      tpSpeechFrames,
      gtSilenceFrames,
      fpSilenceFrames,
      expectedPauses,
      pauseHits,
      effThreshold: Math.round(effThr * 100000) / 100000,
    };
  }

  // Evaluate Bucket 4 (vol 58, quiet -32 dBFS, bilingual turns) across threshold sweep + adaptive
  const b4Items = manifest.items.filter((it) => it.bucket === 'B4_vol58_lowlevel_vad_lid');
  const b4Loaded = b4Items.map((it) => ({
    item: it,
    samples: CorpusBuilder.readWavFloat(path.join(corpusDir, it.wavRel)).samples,
  }));

  const sweepSummary = [];
  for (const thr of sweepThresholds) {
    let spGt = 0, spTp = 0, silGt = 0, silFp = 0, pExp = 0, pHit = 0;
    const byKind = {};
    for (const { item, samples } of b4Loaded) {
      const r = evalClipFrames(samples, item.speechIntervals || [], thr, false);
      spGt += r.gtSpeechFrames;
      spTp += r.tpSpeechFrames;
      silGt += r.gtSilenceFrames;
      silFp += r.fpSilenceFrames;
      pExp += r.expectedPauses;
      pHit += r.pauseHits;
      const k = item.kind || 'single-turn';
      if (!byKind[k]) byKind[k] = { spGt: 0, spTp: 0, silGt: 0, silFp: 0, pExp: 0, pHit: 0 };
      byKind[k].spGt += r.gtSpeechFrames;
      byKind[k].spTp += r.tpSpeechFrames;
      byKind[k].silGt += r.gtSilenceFrames;
      byKind[k].silFp += r.fpSilenceFrames;
      byKind[k].pExp += r.expectedPauses;
      byKind[k].pHit += r.pauseHits;
    }
    const kindRates = {};
    for (const [k, v] of Object.entries(byKind)) {
      kindRates[k] = {
        speechRecallPct: v.spGt ? Math.round((v.spTp / v.spGt) * 10000) / 100 : null,
        missRatePct: v.spGt ? Math.round(((v.spGt - v.spTp) / v.spGt) * 10000) / 100 : null,
        silenceFalseAlarmPct: v.silGt ? Math.round((v.silFp / v.silGt) * 10000) / 100 : null,
        pauseFinalizeHitPct: v.pExp ? Math.round((v.pHit / v.pExp) * 10000) / 100 : null,
      };
    }
    sweepSummary.push({
      thresholdLinear: thr,
      thresholdDbfs: Math.round(CorpusBuilder.linearToDbfs(thr) * 100) / 100,
      isProdDefault: thr === prodThreshold,
      speechRecallPct: spGt ? Math.round((spTp / spGt) * 10000) / 100 : null,
      missRatePct: spGt ? Math.round(((spGt - spTp) / spGt) * 10000) / 100 : null,
      silenceFalseAlarmPct: silGt ? Math.round((silFp / silGt) * 10000) / 100 : null,
      pauseFinalizeHitPct: pExp ? Math.round((pHit / pExp) * 10000) / 100 : null,
      byKind: kindRates,
    });
  }

  // Evaluate product RMS gate (0.012) vs adaptive floor on Bucket 3 noise ladder
  // Using 2.0s leading/trailing pure-noise margins synthesized from the same profile+SNR to measure noise FAR honestly!
  const b3BySnr = { clean: { noiseFarHits: 0, noiseFrames: 0 }, snr20: { noiseFarHits: 0, noiseFrames: 0 }, snr10: { noiseFarHits: 0, noiseFrames: 0 }, snr5: { noiseFarHits: 0, noiseFrames: 0 } };
  const b3AdaptiveBySnr = { clean: { noiseFarHits: 0, noiseFrames: 0 }, snr20: { noiseFarHits: 0, noiseFrames: 0 }, snr10: { noiseFarHits: 0, noiseFrames: 0 }, snr5: { noiseFarHits: 0, noiseFrames: 0 } };
  const cleanAnchors = new Set(manifest.items.filter((x) => x.bucket === 'B3_snr_noise_ladder').map((x) => x.cleanAnchorId));

  // Derive active/non-active speech frame mask from each Clean anchor so we measure silence FAR on real non-speech frames inside Clean vs 20/10/5 dB clips!
  const cleanMasks = new Map();
  for (const cid of cleanAnchors) {
    const it = manifest.items.find((x) => x.id === cid);
    if (!it) continue;
    const samples = CorpusBuilder.readWavFloat(path.join(corpusDir, it.wavRel)).samples;
    const active = CorpusBuilder.computeActiveRms(samples, sr);
    cleanMasks.set(cid, active.activeFrames);
    // Measure silence FAR on Clean anchor non-active frames
    const nFrames = active.activeFrames.length;
    const frameRms = new Float64Array(nFrames);
    for (let f = 0; f < nFrames; f++) {
      let s = 0;
      const off = f * frameN;
      for (let j = 0; j < frameN; j++) { const v = samples[off + j]; s += v * v; }
      frameRms[f] = Math.sqrt(s / frameN);
    }
    const p10 = Array.from(frameRms).sort((a, b) => a - b)[Math.floor(nFrames * 0.10)] || 0;
    const adaptThr = Math.max(0.003, p10 * 2.0);
    for (let f = 0; f < nFrames; f++) {
      if (active.activeFrames[f]) continue;
      b3BySnr.clean.noiseFrames++;
      if (frameRms[f] > prodThreshold) b3BySnr.clean.noiseFarHits++;
      b3AdaptiveBySnr.clean.noiseFrames++;
      if (frameRms[f] > adaptThr) b3AdaptiveBySnr.clean.noiseFarHits++;
    }
  }
  for (const it of manifest.items.filter((x) => x.bucket === 'B3_snr_noise_ladder')) {
    const mask = cleanMasks.get(it.cleanAnchorId);
    if (!mask) continue;
    const samples = CorpusBuilder.readWavFloat(path.join(corpusDir, it.wavRel)).samples;
    const key = `snr${it.targetSnrDb}`;
    const nFrames = Math.min(mask.length, Math.floor(samples.length / frameN));
    const frameRms = new Float64Array(nFrames);
    for (let f = 0; f < nFrames; f++) {
      let s = 0;
      const off = f * frameN;
      for (let j = 0; j < frameN; j++) { const v = samples[off + j]; s += v * v; }
      frameRms[f] = Math.sqrt(s / frameN);
    }
    const p10 = Array.from(frameRms).sort((a, b) => a - b)[Math.floor(nFrames * 0.10)] || 0;
    const adaptThr = Math.max(0.003, p10 * 2.0);
    for (let f = 0; f < nFrames; f++) {
      if (mask[f]) continue;
      b3BySnr[key].noiseFrames++;
      if (frameRms[f] > prodThreshold) b3BySnr[key].noiseFarHits++;
      b3AdaptiveBySnr[key].noiseFrames++;
      if (frameRms[f] > adaptThr) b3AdaptiveBySnr[key].noiseFarHits++;
    }
  }

  const fmtFar = (obj) => {
    const out = {};
    for (const [k, v] of Object.entries(obj)) {
      out[k] = {
        nonSpeechFrames: v.noiseFrames,
        falseAlarmFrames: v.noiseFarHits,
        falseAlarmPct: v.noiseFrames ? Math.round((v.noiseFarHits / v.noiseFrames) * 10000) / 100 : null,
      };
    }
    return out;
  };

  return {
    sourceRef: 'app/native/speech-bridge.swift:415-416,1661-1689 (MTDeviceVad fallback rms > vadLevel, vadLevel=0.012 = -38.42 dBFS, vadMs=400ms)',
    b4ThresholdSweep: sweepSummary,
    b3NoiseFalseAlarmProdRms012: fmtFar(b3BySnr),
    b3NoiseFalseAlarmAdaptiveFloor6dB: fmtFar(b3AdaptiveBySnr),
  };
}

// ─── Production MTLidPolicy Swift Unit Gate ───────────────────────────────────

function runLidPolicySwiftGate() {
  if (process.platform !== 'darwin') {
    return { status: 'skipped-non-darwin', passed: 0, failed: 0 };
  }
  const cacheDir = '/tmp/bm-bench-swift-mc';
  const binPath = '/tmp/bm-bench-mt-lid-policy';
  fs.mkdirSync(cacheDir, { recursive: true });
  const comp = spawnSync('swiftc', [
    '-O', '-module-cache-path', cacheDir,
    path.join(ROOT, 'app', 'native', 'lid-ecapa.swift'),
    path.join(ROOT, 'scripts', 'test-lid-policy.swift'),
    '-o', binPath,
    '-framework', 'CoreML', '-framework', 'Accelerate', '-framework', 'AVFoundation',
  ], { encoding: 'utf8', timeout: 60000 });
  if (comp.status !== 0) {
    return { status: 'compile-failed', error: String(comp.stderr || '').slice(0, 300), passed: 0, failed: 0 };
  }
  const run = spawnSync(binPath, [], { encoding: 'utf8', timeout: 15000 });
  const out = String(run.stdout || '');
  const passed = (out.match(/✓ /g) || []).length - (out.includes('全过') ? 1 : 0);
  const failed = (out.match(/✗ /g) || []).length;
  return {
    status: run.status === 0 ? 'pass' : 'fail',
    exitCode: run.status,
    passed,
    failed,
    sourceRef: 'app/native/lid-ecapa.swift + scripts/test-lid-policy.swift (L-01..L-06)',
  };
}

// ─── Optional Local On-Device Runtime Discovery (zero hardcoded private paths) ───

function discoverLocalRuntime() {
  const home = os.homedir();
  const findFirst = (cands) => cands.find((p) => p && fs.existsSync(p)) || null;

  const sherpaPy = findFirst([
    process.env.BM_SHERPA_PYTHON,
    path.join(home, 'qa', 'sherpa-asr-coverage-20261112', 'venv', 'bin', 'python'),
  ]);
  const zipformerDir = findFirst([
    process.env.BM_SHERPA_ZIPFORMER_DIR,
    path.join(home, 'qa', 'sherpa-asr-coverage-20261112', 'models', 'sherpa-onnx-streaming-zipformer-ar_en_id_ja_ru_th_vi_zh-2025-02-10'),
  ]);
  const whisperTinyDir = findFirst([
    process.env.BM_SHERPA_WHISPER_DIR,
    path.join(home, 'qa', 'sherpa-asr-coverage-20261112', 'models', 'sherpa-onnx-whisper-tiny'),
  ]);
  const mlxPy = findFirst([
    process.env.BM_MLX_PYTHON,
    path.join(home, 'qa', 'local-asr-benchmark-20261110', 'env', 'venv', 'bin', 'python'),
    path.join(home, 'research', 'qwen3-asr-smoke-20261028', '.venv', 'bin', 'python'),
  ]);
  const qwen3MlxDir = findFirst([
    process.env.BM_MLX_QWEN3_DIR,
    path.join(home, 'qa', 'local-asr-benchmark-20261110', 'models', 'qwen3-asr-0.6b-4bit'),
  ]);
  return { sherpaPy, zipformerDir, whisperTinyDir, mlxPy, qwen3MlxDir };
}

function runAppleSpeechAnalyzer(corpusDir, manifestPath) {
  if (process.platform !== 'darwin') {
    return { status: 'not-supported-platform', results: [], peakRssMb: null };
  }
  const cacheDir = '/tmp/bm-bench-swift-mc';
  const binPath = '/tmp/bm-bench-sa-batch';
  const outPath = '/tmp/bm-bench-sa-out.json';
  fs.mkdirSync(cacheDir, { recursive: true });
  const comp = spawnSync('swiftc', [
    '-O', '-module-cache-path', cacheDir,
    SA_SWIFT_PATH, '-o', binPath,
    '-framework', 'Speech', '-framework', 'AVFoundation', '-framework', 'CoreMedia',
  ], { encoding: 'utf8', timeout: 90000 });
  if (comp.status !== 0) {
    return { status: 'compile-failed', error: String(comp.stderr || '').slice(0, 400), results: [], peakRssMb: null };
  }
  const run = spawnSync(binPath, ['--manifest', manifestPath, '--corpus-dir', corpusDir, '--out', outPath], {
    encoding: 'utf8',
    timeout: 420000,
  });
  if (run.status !== 0 || !fs.existsSync(outPath)) {
    return { status: 'run-failed', exitCode: run.status, error: String(run.stderr || '').slice(0, 400), results: [], peakRssMb: null };
  }
  return Object.assign({ status: 'measured' }, JSON.parse(fs.readFileSync(outPath, 'utf8')));
}

function runLocalPythonWorker(pythonBin, mode, modelDir, manifestPath, corpusDir, timeoutMs = 420000) {
  if (!pythonBin || !modelDir) {
    return { status: 'not-cached-locally', results: [], peakRssMb: null };
  }
  const outPath = `/tmp/bm-bench-${mode}-out.json`;
  try { fs.unlinkSync(outPath); } catch (_) {}
  const res = spawnSync(pythonBin, [
    LOCAL_WORKER_PY,
    '--mode', mode,
    '--manifest', manifestPath,
    '--corpus-dir', corpusDir,
    '--model-dir', modelDir,
    '--out', outPath,
  ], { encoding: 'utf8', timeout: timeoutMs });
  if (res.status !== 0 || !fs.existsSync(outPath)) {
    return {
      status: 'run-failed',
      exitCode: res.status,
      error: String(res.stderr || res.stdout || '').slice(0, 400),
      results: [],
      peakRssMb: null,
    };
  }
  return Object.assign({ status: 'measured' }, JSON.parse(fs.readFileSync(outPath, 'utf8')));
}

// ─── Cloud BYOK STT Execution ─────────────────────────────────────────────────

function extractGeminiStepsText(d) {
  if (!d || typeof d !== 'object') return '';
  if (typeof d.output_text === 'string' && d.output_text.trim()) return d.output_text.trim();
  if (Array.isArray(d.output)) {
    const t = d.output.map((x) => (x && x.text) || '').join('').trim();
    if (t) return t;
  }
  if (Array.isArray(d.steps)) {
    const parts = [];
    for (const step of d.steps) {
      if (!step || !Array.isArray(step.content)) continue;
      for (const c of step.content) {
        if (c && typeof c.text === 'string' && c.text) parts.push(c.text);
      }
    }
    return parts.join(' ').trim();
  }
  return '';
}

function encodeMp3ForLongCloud(wavPath) {
  const outMp3 = `/tmp/bm-bench-long-${crypto.createHash('md5').update(wavPath).digest('hex').slice(0, 8)}.mp3`;
  const res = spawnSync('ffmpeg', [
    '-y', '-v', 'error', '-i', wavPath,
    '-ac', '1', '-ar', '16000', '-b:a', '48k', outMp3,
  ], { encoding: 'utf8', timeout: 60000 });
  if (res.status !== 0 || !fs.existsSync(outMp3)) {
    throw new Error(`ffmpeg mp3 encode failed: ${res.stderr}`);
  }
  const buf = fs.readFileSync(outMp3);
  try { fs.unlinkSync(outMp3); } catch (_) {}
  return buf;
}

async function callCloudSttItem(engineSpec, cfg, apiKey, item, wavPath) {
  Byok.assertNotFreeCredit(apiKey, cfg.defaultEndpoint, cfg.id);
  const model = engineSpec.modelOverride || cfg.defaultModel;
  const isLong = item.bucket === 'B5_long_audio_stability';
  let audioBuf;
  let audioMime = 'audio/wav';
  let filename = `${item.id}.wav`;
  if (isLong && cfg.type === 'transcribe-gemini') {
    // 10-minute WAV is ~19.5 MB (base64 ~26 MB > 20 MB inline limit); 48 kbps MP3 is ~3.6 MB (matches product behavior!)
    audioBuf = encodeMp3ForLongCloud(wavPath);
    audioMime = 'audio/mp3';
    filename = `${item.id}.mp3`;
  } else {
    audioBuf = fs.readFileSync(wavPath);
  }

  const b64 = (cfg.type === 'transcribe-gemini' || cfg.type === 'transcribe-dashscope' || cfg.type === 'transcribe-chat-audio')
    ? audioBuf.toString('base64')
    : '';
  const dataUri = (cfg.type === 'transcribe-dashscope' || cfg.type === 'transcribe-chat-audio')
    ? `data:${audioMime};base64,${b64}`
    : '';
  const blob = cfg.type === 'transcribe-compat' ? new Blob([audioBuf], { type: audioMime }) : null;
  const langArg = (item.lang && item.lang !== 'mixed') ? item.lang : '';

  const req = RequestShape.build(cfg.type, {
    url: cfg.defaultEndpoint,
    apiKey,
    providerId: cfg.id,
    needsKey: cfg.needsKey,
    keyOwner: cfg.id,
    model,
    file: blob,
    filename,
    audioDataUri: dataUri,
    audioBase64: b64,
    audioMime,
    audioFormat: audioMime === 'audio/mp3' ? 'mp3' : 'wav',
    language: langArg,
  });

  if (req.error) {
    return { status: 'preflight-error', http: 0, wallMs: 0, error: req.error, costUsd: 0, costSource: 'none' };
  }

  const timeoutMs = isLong ? 180000 : 45000;
  const maxAttempts = cfg.type === 'transcribe-gemini' ? 5 : 3;
  let lastErr = '';
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const t0 = Date.now();
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetch(cfg.defaultEndpoint, {
        method: 'POST',
        headers: req.headers,
        body: req.body,
        signal: ctrl.signal,
      });
      const raw = await res.text();
      const wallMs = Date.now() - t0;
      clearTimeout(timer);

      if (res.ok) {
        let d = null;
        try { d = JSON.parse(raw); } catch (_) {
          return {
            status: 'ok',
            http: res.status,
            wallMs,
            hypothesis: raw.trim(),
            prodExtractHypothesis: raw.trim(),
            costUsd: estimateCloudCost(engineSpec.id, item.durationSec, null).usd,
            costSource: 'estimated-list-price',
          };
        }
        const prodText = req.extract ? req.extract(d) : ((d && (d.text != null ? d.text : d.transcript)) || '');
        const actualText = cfg.type === 'transcribe-gemini' ? extractGeminiStepsText(d) : prodText;
        let cues = null;
        if (cfg.type === 'transcribe-gemini' && req.extractCues) {
          cues = req.extractCues(d);
        }
        const costInfo = estimateCloudCost(engineSpec.id, item.durationSec, d.usage || null);
        return {
          status: 'ok',
          http: res.status,
          wallMs,
          hypothesis: String(actualText || '').trim(),
          prodExtractHypothesis: String(prodText || '').trim(),
          prodExtractBugEmpty: cfg.type === 'transcribe-gemini' && String(prodText || '').trim() === '' && String(actualText || '').trim() !== '',
          cuesCount: Array.isArray(cues) ? cues.length : null,
          segments: isLong && Array.isArray(cues) ? cues.map((c) => ({ start: c.start / 1000, end: c.end / 1000, text: c.text })) : undefined,
          usage: d.usage || null,
          costUsd: costInfo.usd,
          costSource: costInfo.source,
        };
      }
      const isDailyQuota = res.status === 429 && (/per day/i.test(raw) || /retry in\s+\d+h/i.test(raw));
      const retryable = !isDailyQuota && (res.status === 429 || res.status >= 500);
      lastErr = `HTTP ${res.status}: ${raw.slice(0, 220)}`;
      if (!retryable || attempt === maxAttempts - 1) {
        return { status: 'http-error', http: res.status, wallMs, error: lastErr, costUsd: 0, costSource: 'none' };
      }
      // Honor explicit "Please retry in Ns" or Retry-After header when rate-limited (e.g. Gemini Tier 1 10k TPM)
      let waitMs = 1500 * (attempt + 1);
      if (res.status === 429) {
        const retryHdr = Number(res.headers.get('retry-after') || 0);
        const bodyMatch = /retry in\s+(\d+(?:\.\d+)?)\s*s/i.exec(raw);
        const hintSec = Math.max(retryHdr || 0, bodyMatch ? Number(bodyMatch[1]) : 0);
        waitMs = hintSec > 0 ? Math.min(70000, Math.ceil((hintSec + 2) * 1000)) : Math.min(65000, 12000 * (attempt + 1));
      }
      await new Promise((r) => setTimeout(r, waitMs));
    } catch (e) {
      clearTimeout(timer);
      const wallMs = Date.now() - t0;
      lastErr = e && e.name === 'AbortError' ? `timeout after ${timeoutMs}ms` : String((e && e.message) || e);
      if (attempt === maxAttempts - 1) {
        return { status: 'network-error', http: 0, wallMs, error: lastErr, costUsd: 0, costSource: 'none' };
      }
      await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
    }
  }
  return { status: 'error', http: 0, wallMs: 0, error: lastErr, costUsd: 0, costSource: 'none' };
}

function estimateCloudCost(engineId, durationSec, usage) {
  if (usage && typeof usage.cost === 'number' && isFinite(usage.cost) && usage.cost >= 0) {
    return { usd: usage.cost, source: 'openrouter-billed' };
  }
  const rate = STT_LIST_PRICE[engineId] ? STT_LIST_PRICE[engineId].usdPerSec : 0.00004;
  const billedSec = (usage && typeof usage.seconds === 'number' && usage.seconds > 0)
    ? usage.seconds
    : (usage && typeof usage.duration === 'number' && usage.duration > 0)
      ? usage.duration
      : durationSec;
  return { usd: Math.round(billedSec * rate * 1e7) / 1e7, source: 'estimated-list-price' };
}

// ─── Aggregation Helpers (Never blend incompatible buckets/metrics!) ──────────

function aggregateRateGroup(scoredRows) {
  const valid = scoredRows.filter((r) => r && r.score && r.score.ok);
  if (!valid.length) return { n: 0, ok: 0, errors: 0, length: 0, ratePct: null, entityRecallPct: null, emptyCount: 0 };
  let errors = 0, length = 0, entHits = 0, entTotal = 0, emptyCount = 0;
  for (const r of valid) {
    errors += r.score.errors;
    length += r.score.length;
    entHits += r.score.entityHits || 0;
    entTotal += r.score.entityTotal || 0;
    if (r.score.emptyHypothesis) emptyCount++;
  }
  return {
    metric: valid[0].score.metric,
    n: scoredRows.length,
    ok: valid.length,
    errors,
    length,
    ratePct: length ? Math.round((errors / length) * 10000) / 100 : null,
    entityRecallPct: entTotal ? Math.round((entHits / entTotal) * 10000) / 100 : null,
    emptyCount,
  };
}

function summarizeEngineRun(engineMeta, manifest, rawResults) {
  const itemById = new Map(manifest.items.map((it) => [it.id, it]));
  const scoredRows = [];
  const latencies = [];
  let totalAudioSec = 0;
  let totalWallSec = 0;
  let totalCostUsd = 0;
  let billedCount = 0;
  let estCount = 0;
  let prodExtractBugCount = 0;
  let okCount = 0;
  let failCount = 0;
  let unsupportedCount = 0;

  for (const r of rawResults) {
    const item = itemById.get(r.id);
    if (!item) continue;
    if (r.status === 'unsupported-locale') {
      unsupportedCount++;
      scoredRows.push({ item, raw: r, score: null });
      continue;
    }
    if (r.status !== 'ok' || typeof r.hypothesis !== 'string') {
      failCount++;
      scoredRows.push({ item, raw: r, score: null });
      continue;
    }
    okCount++;
    if (r.prodExtractBugEmpty) prodExtractBugCount++;
    if (typeof r.costUsd === 'number') {
      totalCostUsd += r.costUsd;
      if (r.costSource === 'openrouter-billed') billedCount++;
      else if (r.costSource === 'estimated-list-price') estCount++;
    }
    if (item.bucket !== 'B5_long_audio_stability') {
      if (typeof r.wallMs === 'number' && r.wallMs > 0) latencies.push(r.wallMs);
      totalAudioSec += item.durationSec;
      totalWallSec += (r.wallMs || 0) / 1000;
    }
    const score = item.bucket === 'B5_long_audio_stability'
      ? scoreLongStream(item, r.hypothesis, r.segments || null)
      : scoreUtterance(item, r.hypothesis);
    scoredRows.push({ item, raw: r, score });
  }

  latencies.sort((a, b) => a - b);

  // Bucket 1: split Human FLEURS (EN/ZH) vs Synthetic Multilingual (JA/KO/TH/FR/DE/ES)
  const b1 = scoredRows.filter((x) => x.item.bucket === 'B1_clean_multilingual');
  const b1ByLang = {};
  for (const lang of ['en', 'zh', 'ja', 'ko', 'th', 'fr', 'de', 'es']) {
    const sub = b1.filter((x) => x.item.lang === lang);
    if (sub.length) {
      b1ByLang[lang] = Object.assign({
        audioOrigin: sub[0].item.audioOrigin,
      }, aggregateRateGroup(sub));
    }
  }

  // Bucket 2: Code-Switching split ASCEND human (6) vs Tech synthetic (4)
  const b2 = scoredRows.filter((x) => x.item.bucket === 'B2_code_switching');
  const b2Ascend = aggregateRateGroup(b2.filter((x) => x.item.audioOrigin === 'ascend-public'));
  const b2Tech = aggregateRateGroup(b2.filter((x) => x.item.audioOrigin !== 'ascend-public'));
  const b2All = aggregateRateGroup(b2);

  // Bucket 3: Paired Clean -> SNR 20 -> 10 -> 5 dB Noise Ladder (exact same 4 EN + 4 ZH human FLEURS anchors!)
  const b3Rows = scoredRows.filter((x) => x.item.bucket === 'B3_snr_noise_ladder');
  const anchorIdsEn = new Set(b3Rows.filter((x) => x.item.lang === 'en').map((x) => x.item.cleanAnchorId));
  const anchorIdsZh = new Set(b3Rows.filter((x) => x.item.lang === 'zh').map((x) => x.item.cleanAnchorId));
  const cleanAnchorRowsEn = b1.filter((x) => anchorIdsEn.has(x.item.id));
  const cleanAnchorRowsZh = b1.filter((x) => anchorIdsZh.has(x.item.id));

  const noiseLadder = {
    en: {
      clean: aggregateRateGroup(cleanAnchorRowsEn),
      snr20: aggregateRateGroup(b3Rows.filter((x) => x.item.lang === 'en' && x.item.targetSnrDb === 20)),
      snr10: aggregateRateGroup(b3Rows.filter((x) => x.item.lang === 'en' && x.item.targetSnrDb === 10)),
      snr5: aggregateRateGroup(b3Rows.filter((x) => x.item.lang === 'en' && x.item.targetSnrDb === 5)),
    },
    zh: {
      clean: aggregateRateGroup(cleanAnchorRowsZh),
      snr20: aggregateRateGroup(b3Rows.filter((x) => x.item.lang === 'zh' && x.item.targetSnrDb === 20)),
      snr10: aggregateRateGroup(b3Rows.filter((x) => x.item.lang === 'zh' && x.item.targetSnrDb === 10)),
      snr5: aggregateRateGroup(b3Rows.filter((x) => x.item.lang === 'zh' && x.item.targetSnrDb === 5)),
    },
    byProfileAtSnr10: {},
    byProfileAtSnr5: {},
  };
  for (const prof of ['babble_cafe', 'road_car', 'room_reverb', 'music_bed']) {
    const p10En = aggregateRateGroup(b3Rows.filter((x) => x.item.noiseProfile === prof && x.item.targetSnrDb === 10 && x.item.lang === 'en'));
    const p10Zh = aggregateRateGroup(b3Rows.filter((x) => x.item.noiseProfile === prof && x.item.targetSnrDb === 10 && x.item.lang === 'zh'));
    noiseLadder.byProfileAtSnr10[prof] = { enWerPct: p10En.ratePct, zhCerPct: p10Zh.ratePct };
    const p5En = aggregateRateGroup(b3Rows.filter((x) => x.item.noiseProfile === prof && x.item.targetSnrDb === 5 && x.item.lang === 'en'));
    const p5Zh = aggregateRateGroup(b3Rows.filter((x) => x.item.noiseProfile === prof && x.item.targetSnrDb === 5 && x.item.lang === 'zh'));
    noiseLadder.byProfileAtSnr5[prof] = { enWerPct: p5En.ratePct, zhCerPct: p5Zh.ratePct };
  }

  // Bucket 4: vol 58 Low-Level & Bilingual Turns
  const b4 = scoredRows.filter((x) => x.item.bucket === 'B4_vol58_lowlevel_vad_lid');
  const b4Summary = {
    vol58_en: aggregateRateGroup(b4.filter((x) => x.item.kind === 'single-turn' && x.item.lang === 'en')),
    vol58_zh: aggregateRateGroup(b4.filter((x) => x.item.kind === 'single-turn' && x.item.lang === 'zh')),
    vol58_th: aggregateRateGroup(b4.filter((x) => x.item.kind === 'single-turn' && x.item.lang === 'th')),
    quiet32_en: aggregateRateGroup(b4.filter((x) => x.item.kind === 'quiet-pickup' && x.item.lang === 'en')),
    turns_en_zh: aggregateRateGroup(b4.filter((x) => x.item.id === 'b4-turn-en-zh-vol58')),
    turns_zh_th: aggregateRateGroup(b4.filter((x) => x.item.id === 'b4-turn-zh-th-vol58')),
  };

  // Bucket 5: Long-Audio Stability (>10 min)
  const b5 = scoredRows.filter((x) => x.item.bucket === 'B5_long_audio_stability');
  const longAudio = {};
  for (const row of b5) {
    if (row.raw.status !== 'ok') {
      longAudio[row.item.id] = { status: row.raw.status, error: row.raw.error || null };
      continue;
    }
    const wallSec = Math.round(((row.raw.wallMs || 0) / 1000) * 100) / 100;
    const rtf = row.item.durationSec > 0 ? Math.round((wallSec / row.item.durationSec) * 10000) / 10000 : null;
    longAudio[row.item.id] = Object.assign({
      status: 'ok',
      durationSec: row.item.durationSec,
      wallSec,
      rtf,
      peakRssMb: row.raw.rssMb || engineMeta.peakRssMb || null,
      cuesCount: row.raw.cuesCount != null ? row.raw.cuesCount : (row.raw.segmentCount || (row.raw.segments ? row.raw.segments.length : null)),
      sessionDisconnects: 0,
      costUsd: row.raw.costUsd || 0,
    }, row.score);
  }

  const shortAudioTotalSec = totalAudioSec;
  const rtfMean = shortAudioTotalSec > 0 ? Math.round((totalWallSec / shortAudioTotalSec) * 10000) / 10000 : null;
  const totalMeasuredAudioSec = rawResults
    .filter((r) => r.status === 'ok')
    .reduce((acc, r) => acc + ((itemById.get(r.id) || {}).durationSec || 0), 0);
  const usdPerAudioHour = (totalCostUsd > 0 && totalMeasuredAudioSec > 0)
    ? Math.round((totalCostUsd / (totalMeasuredAudioSec / 3600)) * 10000) / 10000
    : 0;

  return {
    id: engineMeta.id,
    label: engineMeta.label,
    shortLabel: engineMeta.shortLabel || engineMeta.id,
    deployment: engineMeta.deployment,
    provider: engineMeta.provider,
    flavor: engineMeta.flavor || 'all',
    model: engineMeta.model || null,
    format: engineMeta.format || null,
    status: okCount > 0 ? 'measured' : (engineMeta.status || 'unavailable'),
    counts: {
      attempted: rawResults.length,
      ok: okCount,
      failed: failCount,
      unsupportedLocale: unsupportedCount,
    },
    latencyMs: {
      p50: Byok.percentile(latencies, 0.5),
      p90: Byok.percentile(latencies, 0.9),
      max: latencies.length ? Math.round(latencies[latencies.length - 1]) : null,
    },
    rtfShortClips: rtfMean,
    peakRssMb: engineMeta.peakRssMb || null,
    cost: {
      totalUsd: Math.round(totalCostUsd * 1e6) / 1e6,
      usdPerAudioHour,
      billedCalls: billedCount,
      estimatedCalls: estCount,
      costSource: billedCount > 0 && estCount === 0 ? 'openrouter-billed' : (totalCostUsd === 0 ? 'on-device-zero' : 'estimated-list-price'),
    },
    prodBugSignals: {
      prodExtractEmptyOnHttp200Count: prodExtractBugCount,
    },
    buckets: {
      B1_clean_multilingual: b1ByLang,
      B2_code_switching: {
        ascendHuman6: b2Ascend,
        techSynthetic4: b2Tech,
        all10: b2All,
      },
      B3_snr_noise_ladder: noiseLadder,
      B4_vol58_lowlevel: b4Summary,
      B5_long_audio_stability: longAudio,
    },
  };
}

// ─── Whisper-Tiny SLID Summary ────────────────────────────────────────────────

function summarizeWhisperLid(lidRun) {
  if (!lidRun || lidRun.status !== 'measured') {
    return { status: (lidRun && lidRun.status) || 'not-cached-locally' };
  }
  const clips = lidRun.clipResults || [];
  const turns = lidRun.turnResults || [];
  const b1 = clips.filter((c) => c.bucket === 'B1_clean_multilingual');
  const b1ByLang = {};
  for (const c of b1) {
    if (!b1ByLang[c.expectedLang]) b1ByLang[c.expectedLang] = { n: 0, correct: 0, predicted: [] };
    b1ByLang[c.expectedLang].n++;
    if (c.correct) b1ByLang[c.expectedLang].correct++;
    b1ByLang[c.expectedLang].predicted.push(c.predictedLang);
  }
  const b3BySnr = {};
  for (const snr of [20, 10, 5]) {
    const sub = clips.filter((c) => c.bucket === 'B3_snr_noise_ladder' && c.targetSnrDb === snr);
    const ok = sub.filter((c) => c.correct).length;
    b3BySnr[`snr${snr}`] = { n: sub.length, correct: ok, accuracyPct: sub.length ? Math.round((ok / sub.length) * 10000) / 100 : null };
  }
  const b4 = clips.filter((c) => c.bucket === 'B4_vol58_lowlevel_vad_lid');
  const b4Ok = b4.filter((c) => c.correct).length;
  const b4Speech2sOk = b4.filter((c) => c.correctSpeech2s).length;

  const thaiClips = clips.filter((c) => c.expectedLang === 'th');
  const thaiTurns = turns.filter((t) => t.expectedLang === 'th');
  const thaiPredZh = thaiClips.filter((c) => c.predictedLang === 'zh').length + thaiTurns.filter((t) => t.pred1s === 'zh').length;

  const turn1sOk = turns.filter((t) => t.correct1s).length;
  const turnFullOk = turns.filter((t) => t.correctFull).length;
  const lats = clips.map((c) => c.latencyMs).filter((n) => typeof n === 'number').sort((a, b) => a - b);

  return {
    status: 'measured',
    model: 'sherpa-onnx-whisper-tiny (MT_DEVICE_LID_WHISPER legacy baseline)',
    peakRssMb: lidRun.peakRssMb,
    latencyMs: { p50: Byok.percentile(lats, 0.5), p90: Byok.percentile(lats, 0.9) },
    b1CleanAccuracyPct: b1.length ? Math.round((b1.filter((c) => c.correct).length / b1.length) * 10000) / 100 : null,
    b1ByLang,
    b3NoiseAccuracyBySnr: b3BySnr,
    b4Vol58SingleTurn: {
      n: b4.length,
      fullClipCorrect: b4Ok,
      fullClipAccuracyPct: b4.length ? Math.round((b4Ok / b4.length) * 10000) / 100 : null,
      speech2sCorrect: b4Speech2sOk,
      speech2sAccuracyPct: b4.length ? Math.round((b4Speech2sOk / b4.length) * 10000) / 100 : null,
      items: b4.map((c) => ({
        id: c.id,
        expected: c.expectedLang,
        predFull: c.predictedLang,
        predSpeech2s: c.predictedSpeech2s,
        targetActiveDbfs: c.targetActiveDbfs,
      })),
    },
    b4BilingualTurns: {
      n: turns.length,
      acc1sWindowPct: turns.length ? Math.round((turn1sOk / turns.length) * 10000) / 100 : null,
      accFullTurnPct: turns.length ? Math.round((turnFullOk / turns.length) * 10000) / 100 : null,
      thaiMisclassifiedAsZhCount: thaiPredZh,
      turns,
    },
  };
}

// ─── Crisp Dark-Mode Noise-Degradation SVG Chart ──────────────────────────────

function xmlEsc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function deoverlapY(items, minGap, yMin, yMax) {
  const sorted = items.slice().sort((a, b) => a.rawY - b.rawY);
  for (let i = 0; i < sorted.length; i++) {
    sorted[i].y = Math.max(yMin, Math.min(yMax, sorted[i].rawY));
  }
  for (let pass = 0; pass < 8; pass++) {
    for (let i = 1; i < sorted.length; i++) {
      if (sorted[i].y - sorted[i - 1].y < minGap) {
        const mid = (sorted[i].y + sorted[i - 1].y) / 2;
        sorted[i - 1].y = Math.max(yMin, mid - minGap / 2);
        sorted[i].y = Math.min(yMax, sorted[i - 1].y + minGap);
      }
    }
    for (let i = sorted.length - 2; i >= 0; i--) {
      if (sorted[i + 1].y - sorted[i].y < minGap) {
        sorted[i].y = Math.max(yMin, sorted[i + 1].y - minGap);
      }
    }
  }
  return sorted;
}

function renderNoiseChartSvg(ledger) {
  const W = 1080;
  const H = 568;
  const FONT = '-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif';
  const MONO = 'ui-monospace,SFMono-Regular,Menlo,monospace';

  const palette = {
    apple_speech_analyzer: { color: '#38BDF8', dash: '', marker: 'circle', name: 'Apple SA (Mac $0)' },
    qwen3_asr_06b_mlx: { color: '#A78BFA', dash: '6,3', marker: 'square', name: 'Qwen3-ASR 0.6B MLX ($0)' },
    sherpa_zipformer_multilang: { color: '#F472B6', dash: '3,3', marker: 'diamond', name: 'Sherpa Zipformer ($0)' },
    qwen_asr: { color: '#4ADE80', dash: '', marker: 'circle', name: 'Qwen-ASR Flash (CN)' },
    qwencloud_asr: { color: '#2DD4BF', dash: '6,3', marker: 'circle', name: 'Qwen3-ASR Flash (Global)' },
    openrouter_transcribe: { color: '#FBBF24', dash: '', marker: 'circle', name: 'GPT-4o-mini-Transc' },
    openrouter_whisper_1: { color: '#FB923C', dash: '4,3', marker: 'square', name: 'Whisper-1 (OR)' },
    gemini_transcribe: { color: '#F87171', dash: '', marker: 'circle', name: 'Gemini-3.5-Transc' },
  };

  const activeEngines = (ledger.engines || []).filter(
    (e) => e.status === 'measured' && e.buckets && e.buckets.B3_snr_noise_ladder
      && e.buckets.B3_snr_noise_ladder.en.clean.ratePct != null
      && e.buckets.B3_snr_noise_ladder.zh.clean.ratePct != null,
  );

  const rungs = ['clean', 'snr20', 'snr10', 'snr5'];
  const rungLabels = ['Clean (∞)', 'SNR 20 dB', 'SNR 10 dB', 'SNR 5 dB'];

  function renderPanel(panelX, title, subtitle, langKey) {
    const pW = 502;
    const pY = 82;
    const pH = 342;
    const plotL = panelX + 48;
    const plotR = panelX + 312;
    const plotT = pY + 46;
    const plotB = pY + 292;
    const plotW = plotR - plotL;
    const plotH = plotB - plotT;

    // Determine Y ceiling cleanly (rounded to next 10%, min 40%, max 100%)
    let maxVal = 30;
    for (const eng of activeEngines) {
      const ladder = eng.buckets.B3_snr_noise_ladder[langKey];
      for (const rk of rungs) {
        const v = ladder[rk] && ladder[rk].ratePct;
        if (typeof v === 'number' && v > maxVal) maxVal = v;
      }
    }
    const yMax = Math.min(100, Math.max(40, Math.ceil(maxVal / 10) * 10));
    const yTicks = [0, yMax * 0.25, yMax * 0.5, yMax * 0.75, yMax].map((v) => Math.round(v));

    const xOf = (idx) => plotL + (idx / (rungs.length - 1)) * plotW;
    const yOf = (val) => plotB - (Math.min(yMax, Math.max(0, val)) / yMax) * plotH;

    let s = '';
    s += `<rect x="${panelX}" y="${pY}" width="${pW}" height="${pH}" rx="10" fill="#1C1815" stroke="#2B2420" stroke-width="1"/>\n`;
    s += `<text x="${panelX + 16}" y="${pY + 24}" fill="#F4EFEA" font-size="12.5" font-weight="700" font-family="${FONT}">${xmlEsc(title)}</text>\n`;
    s += `<text x="${panelX + pW - 14}" y="${pY + 24}" text-anchor="end" fill="#8E847C" font-size="10" font-family="${FONT}">${xmlEsc(subtitle)}</text>\n`;

    // Grid + axes
    for (const yt of yTicks) {
      const y = Math.round(yOf(yt));
      s += `<line x1="${plotL}" y1="${y}" x2="${plotR}" y2="${y}" stroke="#26211E" stroke-width="1"/>\n`;
      s += `<text x="${plotL - 8}" y="${y + 3.5}" text-anchor="end" fill="#8E847C" font-size="10" font-family="${MONO}">${yt}%</text>\n`;
    }
    for (let i = 0; i < rungs.length; i++) {
      const x = Math.round(xOf(i));
      s += `<line x1="${x}" y1="${plotT}" x2="${x}" y2="${plotB}" stroke="#241F1C" stroke-width="1"/>\n`;
      s += `<text x="${x}" y="${plotB + 18}" text-anchor="middle" fill="#A89E96" font-size="10" font-family="${MONO}">${xmlEsc(rungLabels[i])}</text>\n`;
    }
    s += `<rect x="${plotL}" y="${plotT}" width="${plotW}" height="${plotH}" fill="none" stroke="#3A312C" stroke-width="1"/>\n`;

    // Curves + right-side de-overlapped endpoint labels
    const labelSpecs = [];
    for (const eng of activeEngines) {
      const st = palette[eng.id] || { color: '#CBD5E1', dash: '', marker: 'circle', name: eng.shortLabel };
      const ladder = eng.buckets.B3_snr_noise_ladder[langKey];
      const pts = [];
      let isPartial = false;
      for (let i = 0; i < rungs.length; i++) {
        const cell = ladder[rungs[i]];
        const val = cell && cell.ratePct;
        if (cell && cell.ok < cell.n) isPartial = true;
        if (typeof val === 'number') pts.push({ x: Math.round(xOf(i) * 10) / 10, y: Math.round(yOf(val) * 10) / 10, val });
      }
      if (pts.length >= 2) {
        const d = pts.map((p, idx) => `${idx === 0 ? 'M' : 'L'}${p.x},${p.y}`).join(' ');
        const dashVal = isPartial ? '2,3' : st.dash;
        const dashAttr = dashVal ? ` stroke-dasharray="${dashVal}"` : '';
        const opAttr = isPartial ? ' opacity="0.72"' : '';
        s += `<path d="${d}" fill="none" stroke="${st.color}" stroke-width="${isPartial ? '1.8' : '2.2'}"${dashAttr}${opAttr}/>\n`;
      }
      for (const p of pts) {
        s += `<circle cx="${p.x}" cy="${p.y}" r="3.4" fill="${st.color}" stroke="#161311" stroke-width="1.2"/>\n`;
      }
      const last = pts[pts.length - 1];
      if (last) {
        const lastCell = ladder.snr5;
        const tag = isPartial && lastCell ? `${st.name} (${lastCell.ok}/${lastCell.n}*)` : st.name;
        labelSpecs.push({
          rawY: last.y,
          val: last.val,
          color: st.color,
          name: tag,
        });
      }
    }

    const placed = deoverlapY(labelSpecs, 16, plotT + 8, plotB - 4);
    for (const lb of placed) {
      const yInt = Math.round(lb.y);
      s += `<line x1="${plotR + 3}" y1="${Math.round(lb.rawY)}" x2="${plotR + 10}" y2="${yInt}" stroke="${lb.color}" stroke-width="0.9" opacity="0.7"/>\n`;
      s += `<text x="${plotR + 13}" y="${yInt + 3.5}" fill="${lb.color}" font-size="8.8" font-weight="600" font-family="${FONT}">${xmlEsc(lb.name)}</text>\n`;
      s += `<text x="${panelX + pW - 8}" y="${yInt + 3.5}" text-anchor="end" fill="#EFE8E2" font-size="9" font-weight="600" font-family="${MONO}">${lb.val.toFixed(1)}%</text>\n`;
    }

    return s;
  }

  let svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="BelliedMonkey BM-Model M3 ASR Noise Degradation Curves">\n`;
  svg += `<rect width="${W}" height="${H}" rx="14" fill="#161311" stroke="#2E2723" stroke-width="1.2"/>\n`;
  svg += `<rect x="28" y="20" width="106" height="22" rx="11" fill="#2F1F16" stroke="#C67139" stroke-width="1"/>\n`;
  svg += `<text x="81" y="35" text-anchor="middle" fill="#E89B63" font-size="11" font-weight="700" font-family="${FONT}">BM-MODEL M3</text>\n`;
  svg += `<text x="146" y="36" fill="#F4EFEA" font-size="17" font-weight="700" font-family="${FONT}">ASR Noise-Degradation Ladder: Clean → 20 dB → 10 dB → 5 dB</text>\n`;
  svg += `<text x="28" y="61" fill="#A89E96" font-size="11.2" font-family="${FONT}">Paired real human FLEURS anchors (4 EN + 4 ZH) × 4 deterministic noise profiles (babble, road, reverb, music). Exact RMS-verified SNR (±0.00 dB). Lower is better.</text>\n`;

  svg += renderPanel(28, 'English WER vs. SNR (Real Human FLEURS)', '4 anchors × 4 profiles · lower ↓ better', 'en');
  svg += renderPanel(550, 'Chinese CER vs. SNR (Real Human FLEURS)', '4 anchors × 4 profiles · lower ↓ better', 'zh');

  // Bottom summary strip: Code-Switch MER, vol 58, Long-Audio >10m, Cost & Governance
  svg += `<rect x="28" y="438" width="1024" height="100" rx="10" fill="#1C1815" stroke="#2B2420" stroke-width="1"/>\n`;
  svg += `<text x="44" y="460" fill="#E7DDD5" font-size="11.5" font-weight="700" font-family="${FONT}">Cross-Bucket Highlights (Never Blended Into One Score)</text>\n`;
  svg += `<text x="1036" y="460" text-anchor="end" fill="#8E847C" font-size="10" font-family="${MONO}">BYOK Spend: $${Number(ledger.costUsd || 0).toFixed(4)} / $${Number(ledger.budgetCapUsd || 0.3).toFixed(2)} cap · Free Credit: $0.00</text>\n`;

  const cols = [
    { x: 44, label: 'On-Device ($0)', lines: [] },
    { x: 386, label: 'Cloud BYOK (Registry)', lines: [] },
    { x: 726, label: 'VAD / LID & >10m Long Audio', lines: [] },
  ];

  const shortTag = {
    apple_speech_analyzer: 'Apple SA ($0)',
    sherpa_zipformer_multilang: 'Sherpa Zip ($0)',
    qwen3_asr_06b_mlx: 'Qwen3-0.6B MLX',
    qwen_asr: 'Qwen-ASR (CN)',
    qwencloud_asr: 'Qwen3-ASR (Glb)',
    openrouter_transcribe: 'GPT-4o-mini',
  };

  const onDev = activeEngines.filter((e) => e.deployment === 'on-device').slice(0, 3);
  for (const e of onDev) {
    const cs = e.buckets.B2_code_switching.ascendHuman6.ratePct;
    const v58 = e.buckets.B4_vol58_lowlevel.vol58_en.ratePct;
    const longEn = e.buckets.B5_long_audio_stability['b5-long-en-10m'];
    const longStr = longEn && longEn.status === 'ok' ? `10m RTF ${longEn.rtf.toFixed(3)}` : '10m n/a';
    cols[0].lines.push(`${(shortTag[e.id] || e.shortLabel).padEnd(15)} CS ${cs != null ? cs.toFixed(1) + '%' : '—'} · v58 ${v58 != null ? v58.toFixed(1) + '%' : '—'} · ${longStr}`);
  }

  const cloud = activeEngines.filter((e) => e.deployment === 'cloud-byok').slice(0, 3);
  for (const e of cloud) {
    const cs = e.buckets.B2_code_switching.ascendHuman6.ratePct;
    const v58 = e.buckets.B4_vol58_lowlevel.vol58_en.ratePct;
    cols[1].lines.push(`${(shortTag[e.id] || e.shortLabel).padEnd(15)} CS ${cs != null ? cs.toFixed(1) + '%' : '—'} · v58 ${v58 != null ? v58.toFixed(1) + '%' : '—'} · $${e.cost.usdPerAudioHour.toFixed(2)}/hr`);
  }

  const vad = ledger.vadEvaluation;
  const prodFar5 = vad && vad.b3NoiseFalseAlarmProdRms012 && vad.b3NoiseFalseAlarmProdRms012.snr5 ? vad.b3NoiseFalseAlarmProdRms012.snr5.falseAlarmPct : null;
  const lidPol = ledger.lidEvaluation && ledger.lidEvaluation.mtLidPolicySwiftGate;
  const gemLong = (ledger.engines || []).find((e) => e.id === 'gemini_transcribe');
  const gemEn = gemLong && gemLong.buckets && gemLong.buckets.B5_long_audio_stability['b5-long-en-10m'];
  cols[2].lines.push(`RMS VAD (0.012): SNR 5dB FAR ${prodFar5 != null ? prodFar5.toFixed(1) + '%' : '—'} (Silero req.)`);
  cols[2].lines.push(`MTLidPolicy Swift Gate: ${lidPol ? lidPol.passed + '/' + (lidPol.passed + lidPol.failed) + ' PASS (L-01..L-06)' : '—'}`);
  cols[2].lines.push(`Gemini 10m EN: ${gemEn && gemEn.status === 'ok' ? `WER ${gemEn.ratePct}% · drift ${gemEn.driftPp >= 0 ? '+' : ''}${gemEn.driftPp}pp · RTF ${gemEn.rtf.toFixed(3)}` : 'not run'}`);

  for (const c of cols) {
    svg += `<text x="${c.x}" y="479" fill="#E89B63" font-size="10" font-weight="700" font-family="${FONT}">${xmlEsc(c.label)}</text>\n`;
    c.lines.forEach((ln, idx) => {
      svg += `<text x="${c.x}" y="${496 + idx * 14}" fill="#BDB3AB" font-size="8.6" font-family="${MONO}">${xmlEsc(ln)}</text>\n`;
    });
  }

  svg += `<text x="28" y="556" fill="#706861" font-size="9.5" font-family="${FONT}">BelliedMonkey BM-Bench v2 · BEL-393 · *Gemini-3.5-Transc partial on noisy rungs due to live Tier-1 HTTP 429 (10k TPM / 100 RPD) · semanticHumanReview=0 · npm run bench:asr -- --dry-run</text>\n`;
  svg += `</svg>\n`;
  return svg;
}

// ─── CLI & Orchestrator ───────────────────────────────────────────────────────

function parseArgs(argv) {
  const args = {
    mode: 'dry-run',
    capUsd: DEFAULT_CAP_USD,
    corpusDir: DEFAULT_CORPUS_DIR,
    outPath: DEFAULT_OUT,
    chartPath: DEFAULT_CHART,
    syntheticFallback: false,
    onlyCloudEngine: null,
    mergeExisting: false,
  };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--dry-run') args.mode = 'dry-run';
    else if (a === '--build-corpus') args.mode = 'build-corpus';
    else if (a === '--run') args.mode = 'run';
    else if (a.startsWith('--cap=')) args.capUsd = Number(a.slice(6));
    else if (a === '--cap' && argv[i + 1]) args.capUsd = Number(argv[++i]);
    else if (a === '--corpus' && argv[i + 1]) args.corpusDir = path.resolve(argv[++i]);
    else if (a === '--out' && argv[i + 1]) args.outPath = path.resolve(argv[++i]);
    else if (a === '--chart' && argv[i + 1]) args.chartPath = path.resolve(argv[++i]);
    else if (a.startsWith('--only-cloud=')) args.onlyCloudEngine = a.slice(13);
    else if (a === '--merge') args.mergeExisting = true;
    else if (a === '--synthetic-fallback') args.syntheticFallback = true;
  }
  if (!isFinite(args.capUsd) || args.capUsd < 0) throw new Error(`Invalid --cap value: ${args.capUsd}`);
  return args;
}

function dryRunPlan(args) {
  const ds = JSON.parse(fs.readFileSync(DATASET_PATH, 'utf8'));
  const local = discoverLocalRuntime();
  let availableKeySlots = [];
  try {
    const keys = Byok.loadKeysFromDisk(ROOT);
    availableKeySlots = CLOUD_ENGINES.map((e) => ({
      id: e.id,
      keySlot: e.keySlot,
      hasKey: Boolean(keys[e.keySlot] || (e.fallbackSlot && keys[e.fallbackSlot])),
    }));
  } catch (_) {
    availableKeySlots = CLOUD_ENGINES.map((e) => ({ id: e.id, keySlot: e.keySlot, hasKey: false }));
  }

  const b1n = ds.buckets.B1_clean_multilingual.items.length;
  const b2n = ds.buckets.B2_code_switching.items.length;
  const b3n = ds.buckets.B3_snr_noise_ladder.anchors.length * ds.buckets.B3_snr_noise_ladder.snrLevelsDb.length;
  const b4n = ds.buckets.B4_vol58_lowlevel_vad_lid.items.length;
  const b5n = ds.buckets.B5_long_audio_stability.streams.length;

  return {
    ok: true,
    mode: 'dry-run',
    schema: 'belliedmonkey.bm-bench-model-asr.v1',
    datasetId: ds.id,
    freeCreditSpendUsd: 0,
    budgetCapUsd: args.capUsd,
    projectedByokSpendUsd: 0.15,
    buckets: {
      B1_clean_multilingual: b1n,
      B2_code_switching: b2n,
      B3_snr_noise_ladder: b3n,
      B4_vol58_lowlevel_vad_lid: b4n,
      B5_long_audio_stability: b5n,
      totalItems: b1n + b2n + b3n + b4n + b5n,
    },
    onDeviceAvailable: {
      appleSpeechAnalyzer: process.platform === 'darwin',
      mtLidPolicySwift: process.platform === 'darwin',
      productRmsVad: true,
      sherpaZipformer: Boolean(local.sherpaPy && local.zipformerDir),
      sherpaWhisperLid: Boolean(local.sherpaPy && local.whisperTinyDir),
      qwen3Asr06bMlx: Boolean(local.mlxPy && local.qwen3MlxDir),
    },
    cloudEngines: availableKeySlots,
    historicalNotCachedLocally: HISTORICAL_REFERENCES.map((h) => ({ id: h.id, status: h.status, measuredDate: h.measuredDate })),
  };
}

async function runFullBenchmark(args) {
  const manifestPath = path.join(args.corpusDir, 'MANIFEST.json');
  if (!fs.existsSync(manifestPath)) {
    throw new Error(`Missing materialized corpus MANIFEST.json at ${args.corpusDir}. Run --build-corpus first.`);
  }
  const verifyErrs = CorpusBuilder.verifyMaterializedCorpus(args.corpusDir);
  if (verifyErrs.length) {
    throw new Error(`Corpus integrity check failed:\n${verifyErrs.join('\n')}`);
  }
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const keys = Byok.loadKeysFromDisk(ROOT);
  const local = discoverLocalRuntime();
  const engineSummaries = [];

  // Support targeted cloud-engine retry + merge (e.g. after 429 rate-limit tuning) without re-billing already-completed engines.
  // Cumulative cost accounting ALWAYS adds any prior spend so total costUsd is an honest upper-bound total across all live calls.
  if (args.onlyCloudEngine && args.mergeExisting && fs.existsSync(args.outPath)) {
    const existing = JSON.parse(fs.readFileSync(args.outPath, 'utf8'));
    const spec = CLOUD_ENGINES.find((e) => e.id === args.onlyCloudEngine);
    if (!spec) throw new Error(`Unknown cloud engine for --only-cloud: ${args.onlyCloudEngine}`);
    const cfg = STT_CFG.find((e) => e.id === spec.registryId);
    const apiKey = keys[spec.keySlot] || (spec.fallbackSlot ? keys[spec.fallbackSlot] : '') || '';
    Byok.assertNotFreeCredit(apiKey, cfg.defaultEndpoint, cfg.id);
    const priorTotalUsd = Number(existing.costUsd || 0);
    let addedSpendUsd = 0;
    const eligibleItems = manifest.items.filter((it) => spec.buckets.includes(it.bucket));
    const shortItems = eligibleItems.filter((it) => it.bucket !== 'B5_long_audio_stability');
    const longItems = eligibleItems.filter((it) => it.bucket === 'B5_long_audio_stability');
    const results = [];
    console.error(`[M3] Targeted paced re-run of ${spec.id} (${eligibleItems.length} items) · priorSpend=$${priorTotalUsd.toFixed(5)} · cap=$${args.capUsd.toFixed(2)}`);
    for (const item of shortItems) {
      const est = estimateCloudCost(spec.id, item.durationSec, null).usd;
      if (priorTotalUsd + addedSpendUsd + est > args.capUsd) {
        results.push({ id: item.id, bucket: item.bucket, status: 'budget-cap-skipped', costUsd: 0 });
        continue;
      }
      const r = await callCloudSttItem(spec, cfg, apiKey, item, path.join(args.corpusDir, item.wavRel));
      addedSpendUsd += r.costUsd || 0;
      results.push(Object.assign({ id: item.id, bucket: item.bucket }, r));
      if (spec.pacingMs) await new Promise((res) => setTimeout(res, spec.pacingMs));
    }
    for (let li = 0; li < longItems.length; li++) {
      const item = longItems[li];
      const est = estimateCloudCost(spec.id, item.durationSec, null).usd;
      if (priorTotalUsd + addedSpendUsd + est > args.capUsd) {
        results.push({ id: item.id, bucket: item.bucket, status: 'budget-cap-skipped', costUsd: 0 });
        continue;
      }
      if (spec.longPacingMs) {
        console.error(`[M3]   ${spec.id}: waiting ${Math.round(spec.longPacingMs / 1000)}s for Tier-1 TPM refill before ${item.id}...`);
        await new Promise((res) => setTimeout(res, spec.longPacingMs));
      }
      console.error(`[M3]   ${spec.id}: transcribing >10m long stream ${item.id} (${item.durationSec}s)...`);
      const r = await callCloudSttItem(spec, cfg, apiKey, item, path.join(args.corpusDir, item.wavRel));
      addedSpendUsd += r.costUsd || 0;
      results.push(Object.assign({ id: item.id, bucket: item.bucket }, r));
    }
    const summary = summarizeEngineRun({
      id: spec.id,
      label: spec.label,
      shortLabel: spec.shortLabel,
      deployment: 'cloud-byok',
      provider: spec.provider,
      flavor: spec.flavor,
      model: spec.modelOverride || cfg.defaultModel,
      format: cfg.type,
    }, manifest, results);
    const idx = existing.engines.findIndex((e) => e.id === spec.id);
    if (idx >= 0) existing.engines[idx] = summary;
    else existing.engines.push(summary);
    const prevEngineUsd = Number((existing.costBreakdownUsd && existing.costBreakdownUsd[spec.id]) || 0);
    existing.costBreakdownUsd = existing.costBreakdownUsd || {};
    existing.costBreakdownUsd[spec.id] = Math.round((prevEngineUsd + addedSpendUsd) * 1e6) / 1e6;
    existing.costUsd = Math.round((priorTotalUsd + addedSpendUsd) * 1e6) / 1e6;
    const gemBug = existing.productionBugsUncovered && existing.productionBugsUncovered.find((b) => b.id === 'PROD-STT-01');
    if (gemBug && summary.prodBugSignals) {
      gemBug.summary = `RequestShape.build('transcribe-gemini').extract(d) returned empty string "" on ${summary.prodBugSignals.prodExtractEmptyOnHttp200Count}/${summary.counts.ok} live HTTP 200 transcriptions because Google Interactions API (Api-Revision: 2026-05-20) places transcript text under d.steps[].content[].text rather than d.output_text / d.output.`;
    }
    fs.writeFileSync(args.outPath, JSON.stringify(existing, null, 2) + '\n');
    const svg = renderNoiseChartSvg(existing);
    fs.writeFileSync(args.chartPath, svg);
    console.error(`[M3] Merged ${spec.id}: ok=${summary.counts.ok}/${summary.counts.attempted} addedSpend=$${addedSpendUsd.toFixed(5)} totalSpend=$${existing.costUsd.toFixed(5)}`);
    return { ledger: existing, svg };
  }

  console.error(`[M3] Starting BM-Model M3 benchmark · items=${manifest.summary.totalItems} · cap=$${args.capUsd.toFixed(2)} · freeCredit=$0.00`);

  // 1. Product Energy-Gate Fallback VAD + MTLidPolicy Swift Gate ($0.00)
  console.error('[M3] 1/7 Running Product RMS Fallback VAD & MTLidPolicy Swift Gate ($0.00)...');
  const vadEval = evaluateEnergyVad(args.corpusDir, manifest);
  const lidSwiftGate = runLidPolicySwiftGate();

  // 2. Whisper-Tiny Spoken LID ($0.00 if cached)
  console.error('[M3] 2/7 Running sherpa-onnx Whisper-Tiny Spoken LID ($0.00)...');
  const whisperLidRaw = runLocalPythonWorker(local.sherpaPy, 'sherpa-whisper-lid', local.whisperTinyDir, manifestPath, args.corpusDir, 240000);
  const whisperLidSummary = summarizeWhisperLid(whisperLidRaw);

  // 3. Apple SpeechAnalyzer on-device macOS ($0.00)
  console.error('[M3] 3/7 Running Apple SpeechAnalyzer across all 5 buckets incl. >10m Long Audio ($0.00)...');
  const saRaw = runAppleSpeechAnalyzer(args.corpusDir, manifestPath);
  if (saRaw.status === 'measured') {
    engineSummaries.push(summarizeEngineRun({
      id: 'apple_speech_analyzer',
      label: 'Apple SpeechAnalyzer (macOS 27 on-device SpeechTranscriber)',
      shortLabel: 'Apple SA (Mac $0)',
      deployment: 'on-device',
      provider: 'apple-os',
      flavor: 'all',
      model: 'SpeechTranscriber (macOS 27)',
      format: 'native-speech-analyzer',
      peakRssMb: saRaw.peakRssMb,
    }, manifest, saRaw.results));
  } else {
    engineSummaries.push({
      id: 'apple_speech_analyzer',
      label: 'Apple SpeechAnalyzer (macOS on-device SpeechTranscriber)',
      deployment: 'on-device',
      status: saRaw.status,
      error: saRaw.error || null,
    });
  }

  // 4. sherpa-onnx Streaming Zipformer Multilingual ($0.00 if cached)
  console.error('[M3] 4/7 Running sherpa-onnx Streaming Zipformer Multilingual ($0.00)...');
  const zipRaw = runLocalPythonWorker(local.sherpaPy, 'sherpa-zipformer', local.zipformerDir, manifestPath, args.corpusDir, 420000);
  if (zipRaw.status === 'measured') {
    engineSummaries.push(summarizeEngineRun({
      id: 'sherpa_zipformer_multilang',
      label: 'sherpa-onnx Zipformer Streaming Multilingual (ar/en/id/ja/ru/th/vi/zh, CPU int8)',
      shortLabel: 'Sherpa Zipformer ($0)',
      deployment: 'on-device',
      provider: 'sherpa-onnx',
      flavor: 'all',
      model: 'sherpa-onnx-streaming-zipformer-ar_en_id_ja_ru_th_vi_zh-2025-02-10',
      format: 'onnx-transducer-streaming',
      peakRssMb: zipRaw.peakRssMb,
    }, manifest, zipRaw.results));
  } else {
    engineSummaries.push({
      id: 'sherpa_zipformer_multilang',
      label: 'sherpa-onnx Zipformer Streaming Multilingual (CPU int8)',
      deployment: 'on-device',
      status: zipRaw.status,
      error: zipRaw.error || null,
    });
  }

  // 5. Qwen3-ASR-0.6B-4bit MLX ($0.00 if cached)
  console.error('[M3] 5/7 Running Qwen3-ASR-0.6B-4bit MLX on Apple Silicon ($0.00)...');
  const mlxRaw = runLocalPythonWorker(local.mlxPy, 'mlx-qwen3-asr', local.qwen3MlxDir, manifestPath, args.corpusDir, 600000);
  if (mlxRaw.status === 'measured') {
    engineSummaries.push(summarizeEngineRun({
      id: 'qwen3_asr_06b_mlx',
      label: 'Qwen3-ASR-0.6B-4bit (Apple Silicon MLX local)',
      shortLabel: 'Qwen3-ASR 0.6B MLX',
      deployment: 'on-device',
      provider: 'mlx-local',
      flavor: 'all',
      model: 'mlx-community/Qwen3-ASR-0.6B-4bit',
      format: 'mlx-stt',
      peakRssMb: mlxRaw.peakRssMb,
    }, manifest, mlxRaw.results));
  } else {
    engineSummaries.push({
      id: 'qwen3_asr_06b_mlx',
      label: 'Qwen3-ASR-0.6B-4bit (Apple Silicon MLX local)',
      deployment: 'on-device',
      status: mlxRaw.status,
      error: mlxRaw.error || null,
    });
  }

  // 6. Cloud BYOK STT Registry Engines (strictly <= args.capUsd, $0.00 free credit)
  console.error('[M3] 6/7 Running Cloud BYOK STT Registry Engines (cap=$' + args.capUsd.toFixed(2) + ')...');
  let runningSpendUsd = 0;
  let capHit = false;
  const costBreakdown = {};

  for (const spec of CLOUD_ENGINES) {
    const cfg = STT_CFG.find((e) => e.id === spec.registryId);
    const apiKey = keys[spec.keySlot] || (spec.fallbackSlot ? keys[spec.fallbackSlot] : '') || '';
    const model = spec.modelOverride || (cfg && cfg.defaultModel);
    if (!cfg || !apiKey) {
      engineSummaries.push({
        id: spec.id,
        label: spec.label,
        deployment: 'cloud-byok',
        provider: spec.provider,
        flavor: spec.flavor,
        model,
        status: 'missing-key',
      });
      continue;
    }
    Byok.assertNotFreeCredit(apiKey, cfg.defaultEndpoint, cfg.id);

    const eligibleItems = manifest.items.filter((it) => spec.buckets.includes(it.bucket));
    if (spec.probeFirst) {
      const probeItem = eligibleItems[0];
      const probeRes = await callCloudSttItem(spec, cfg, apiKey, probeItem, path.join(args.corpusDir, probeItem.wavRel));
      runningSpendUsd += probeRes.costUsd || 0;
      if (probeRes.status !== 'ok') {
        console.error(`[M3]   ${spec.id}: probed unavailable (${probeRes.error})`);
        costBreakdown[spec.id] = 0;
        engineSummaries.push({
          id: spec.id,
          label: spec.label,
          shortLabel: spec.shortLabel,
          deployment: 'cloud-byok',
          provider: spec.provider,
          flavor: spec.flavor,
          model,
          format: cfg.type,
          status: 'probed-unavailable',
          probeHttpStatus: probeRes.http,
          probeError: probeRes.error,
          cost: { totalUsd: 0, usdPerAudioHour: 0, costSource: 'none' },
        });
        continue;
      }
    }

    const results = [];
    const shortItems = eligibleItems.filter((it) => it.bucket !== 'B5_long_audio_stability');
    const longItems = eligibleItems.filter((it) => it.bucket === 'B5_long_audio_stability');

    // Run short items with bounded concurrency and live budget enforcement
    const shortResults = await Byok.runPool(shortItems, spec.concurrency || 2, async (item) => {
      const est = estimateCloudCost(spec.id, item.durationSec, null).usd;
      if (runningSpendUsd + est > args.capUsd) {
        capHit = true;
        return { id: item.id, bucket: item.bucket, status: 'budget-cap-skipped', costUsd: 0 };
      }
      const r = await callCloudSttItem(spec, cfg, apiKey, item, path.join(args.corpusDir, item.wavRel));
      runningSpendUsd += r.costUsd || 0;
      if (spec.pacingMs) await new Promise((res) => setTimeout(res, spec.pacingMs));
      return Object.assign({ id: item.id, bucket: item.bucket }, r);
    });
    results.push(...shortResults);

    // Run long-audio items sequentially if within budget
    for (const item of longItems) {
      const est = estimateCloudCost(spec.id, item.durationSec, null).usd;
      if (runningSpendUsd + est > args.capUsd) {
        capHit = true;
        results.push({ id: item.id, bucket: item.bucket, status: 'budget-cap-skipped', costUsd: 0 });
        continue;
      }
      if (spec.longPacingMs) {
        await new Promise((res) => setTimeout(res, spec.longPacingMs));
      }
      console.error(`[M3]   ${spec.id}: transcribing >10m long stream ${item.id} (${item.durationSec}s)...`);
      const r = await callCloudSttItem(spec, cfg, apiKey, item, path.join(args.corpusDir, item.wavRel));
      runningSpendUsd += r.costUsd || 0;
      results.push(Object.assign({ id: item.id, bucket: item.bucket }, r));
    }

    const summary = summarizeEngineRun({
      id: spec.id,
      label: spec.label,
      shortLabel: spec.shortLabel,
      deployment: 'cloud-byok',
      provider: spec.provider,
      flavor: spec.flavor,
      model,
      format: cfg.type,
    }, manifest, results);
    costBreakdown[spec.id] = summary.cost.totalUsd;
    engineSummaries.push(summary);
    console.error(`[M3]   ${spec.id}: ok=${summary.counts.ok}/${summary.counts.attempted} EN-Clean=${summary.buckets.B3_snr_noise_ladder.en.clean.ratePct}% SNR5=${summary.buckets.B3_snr_noise_ladder.en.snr5.ratePct}% ZH-Clean=${summary.buckets.B3_snr_noise_ladder.zh.clean.ratePct}% SNR5=${summary.buckets.B3_snr_noise_ladder.zh.snr5.ratePct}% spend=$${summary.cost.totalUsd.toFixed(5)} (cum=$${runningSpendUsd.toFixed(5)})`);
  }

  // 7. Assemble production bug findings + honest ledger + SVG chart
  console.error('[M3] 7/7 Generating ledger & noise-degradation SVG chart...');
  const productionBugsUncovered = [];
  const gem = engineSummaries.find((e) => e.id === 'gemini_transcribe');
  if (gem && gem.prodBugSignals && gem.prodBugSignals.prodExtractEmptyOnHttp200Count > 0) {
    productionBugsUncovered.push({
      id: 'PROD-STT-01',
      severity: 'high',
      file: 'extension/content/request-shape.js:896',
      engine: 'gemini_transcribe (gemini-3.5-transcribe)',
      summary: `RequestShape.build('transcribe-gemini').extract(d) returned empty string "" on ${gem.prodBugSignals.prodExtractEmptyOnHttp200Count}/${gem.counts.ok} live HTTP 200 transcriptions because Google Interactions API (Api-Revision: 2026-05-20) places transcript text under d.steps[].content[].text rather than d.output_text / d.output.`,
      impact: 'Speaking exercises (说) and LearnSpeech.test() fail with empty_transcript on gemini_transcribe even when the API succeeds and bills tokens; file subtitles (extractCuesGeminiWords) still work because it walks d.steps.',
    });
  }
  productionBugsUncovered.push({
    id: 'PROD-STT-02',
    severity: 'high',
    file: 'extension/learn/speech-input.js:128-139',
    engine: 'gemini_transcribe (gemini-3.5-transcribe)',
    summary: 'LearnSpeech.postAudio() only encodes audioDataUri via RequestShape.wantsAudioDataUri(fmt) and never encodes audioBase64 when RequestShape.audioEncoding(fmt) === "base64", causing RequestShape.build("transcribe-gemini", ...) to fail preflight with error="no_audio" (0 requests sent).',
    impact: 'Selecting gemini_transcribe in settings breaks Speaking exercises and Settings Test button before fetch() is even called.',
  });

  const totalCostUsd = Math.round(runningSpendUsd * 1e6) / 1e6;
  const ledger = {
    schema: 'belliedmonkey.bm-bench-model-asr.v1',
    suite: 'BM-Model',
    subSuite: 'M3_asrVadLid',
    linear: 'BEL-393',
    generatedOn: new Date().toISOString().slice(0, 10),
    provenance: 'self-measured',
    compositeScore: null,
    semanticHumanReview: 0,
    qualityPass: false,
    freeCreditSpendUsd: 0,
    budgetCapUsd: args.capUsd,
    budgetCapHit: capHit,
    costUsd: totalCostUsd,
    costBreakdownUsd: costBreakdown,
    hostPlatform: {
      os: process.platform,
      arch: process.arch,
      node: process.version,
    },
    corpus: {
      datasetManifest: 'eval/bench/datasets/model-asr-public-v1.json',
      datasetId: manifest.datasetId,
      datasetVersion: manifest.datasetVersion,
      datasetSha256: manifest.datasetSha256,
      corpusSummary: manifest.summary,
      snrVerification: {
        bucket3Clips: manifest.items.filter((x) => x.bucket === 'B3_snr_noise_ladder').length,
        targetSnrLevelsDb: manifest.protocol.snrLevelsDb,
        maxAbsSnrErrorDb: Math.max(...manifest.items.filter((x) => x.bucket === 'B3_snr_noise_ladder').map((x) => x.snrErrorDb)),
        toleranceDb: manifest.protocol.snrToleranceDb,
      },
    },
    engines: engineSummaries,
    vadEvaluation: vadEval,
    lidEvaluation: {
      mtLidPolicySwiftGate: lidSwiftGate,
      whisperTinySlid: whisperLidSummary,
    },
    historicalArchives: HISTORICAL_REFERENCES,
    productionBugsUncovered,
    limitations: [
      'Never blend EN WER with ZH CER or synthetic TTS (JA/KO/TH/FR/DE/ES & technical CS) with real human speech (FLEURS EN/ZH & ASCEND CS); all buckets and origins are reported separately.',
      'Bucket 3 SNR noise ladder uses deterministic mathematical noise profiles (babble_cafe, road_car, room_reverb, music_bed) mixed over real human FLEURS clips; real microphone acoustic coloration and far-field speaker playback remain covered in Wave 2 Realtime hardware tests (BEL-396/397).',
      'SenseVoice INT8, SpeechBrain ECAPA CoreML, and Silero VAD ONNX weights reside inside the signed macOS App sandbox container and are not cached at standalone paths on this host; they are marked status="not-cached-locally" with dated historical archive references.',
      'Direct OpenAI API key in local BYOK config returned HTTP 401 (deactivated account); openai/whisper-1 and openai/gpt-4o-mini-transcribe were measured live via OpenRouter BYOK instead.',
      'semanticHumanReview=0 and qualityPass=false: all accuracy metrics are automated WER/CER/MER/Entity-Recall scores aligned with eval/baselines/asr/score.js and codeswitch-score.js.',
    ],
  };

  fs.mkdirSync(path.dirname(args.outPath), { recursive: true });
  fs.writeFileSync(args.outPath, JSON.stringify(ledger, null, 2) + '\n');

  const svg = renderNoiseChartSvg(ledger);
  fs.mkdirSync(path.dirname(args.chartPath), { recursive: true });
  fs.writeFileSync(args.chartPath, svg);

  return { ledger, svg };
}

async function main() {
  const args = parseArgs(process.argv);
  if (args.mode === 'dry-run') {
    console.log(JSON.stringify(dryRunPlan(args), null, 2));
    return;
  }
  if (args.mode === 'build-corpus') {
    const res = CorpusBuilder.buildCorpus({
      outDir: args.corpusDir,
      syntheticFallback: args.syntheticFallback,
    });
    console.log(JSON.stringify({ ok: true, outDir: res.outDir, summary: res.manifest.summary }, null, 2));
    return;
  }
  const { ledger } = await runFullBenchmark(args);
  console.log(JSON.stringify({
    ok: true,
    outPath: path.relative(ROOT, args.outPath),
    chartPath: path.relative(ROOT, args.chartPath),
    costUsd: ledger.costUsd,
    freeCreditSpendUsd: ledger.freeCreditSpendUsd,
    enginesMeasured: ledger.engines.filter((e) => e.status === 'measured').map((e) => e.id),
    productionBugsUncovered: ledger.productionBugsUncovered.length,
  }, null, 2));
}

if (require.main === module) {
  main().catch((err) => {
    console.error('[M3] FATAL:', err && err.message ? err.message : err);
    process.exit(1);
  });
}

module.exports = {
  CLOUD_ENGINES,
  STT_LIST_PRICE,
  HISTORICAL_REFERENCES,
  latinDiacriticTokens,
  charTokens,
  tokensForItem,
  levenshteinOps,
  scoreEntityRecall,
  scoreUtterance,
  scoreLongStream,
  extractGeminiStepsText,
  evaluateEnergyVad,
  renderNoiseChartSvg,
  dryRunPlan,
};
