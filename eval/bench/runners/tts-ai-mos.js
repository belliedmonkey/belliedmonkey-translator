#!/usr/bin/env node
'use strict';
// eval/bench/runners/tts-ai-mos.js — Dual Independent Blind AI-Audio MOS & Pairwise A/B Evaluator (BEL-394)
//
// Evaluates the frozen BM-Model M4 blind TTS listening kit (44 loudness-normalized -16 LUFS MP3 clips
// + 36 cross-engine A/B pairs) using TWO independent cross-vendor multimodal audio LLMs:
//   - Judge A: google/gemini-3.7-flash (Google family; 0/6 TTS vendor overlap)
//   - Judge B: xiaomi/mimo-v2.6-pro    (Xiaomi family; 0/6 TTS vendor overlap)
//
// Anti-Contamination Protocol (Two-Stage Single-Clip MOS):
//   Stage 1 (Reference-Blind): raw MP3 ONLY, zero reference text -> transcribes verbatim/phonetically
//     and rates acoustic naturalness, prosody, and cleanliness without text-prior confirmation bias.
//   Stage 2 (Reference Reconciliation): text-only comparison of Stage 1 blind observation against
//     reference text -> pronunciation_fidelity, overall_mos, taxonomy defects, and rationale.
//
// Position-Balanced Pairwise A/B (36 pairs x 2 judges):
//   Judge A hears (clipA, clipB); Judge B hears swapped (clipB, clipA), un-swapped on aggregation.
//
// Strict Honesty & Safety Invariants:
//   - mosHumanReview MUST remain 0 everywhere (AI judges NEVER masquerade as human listeners).
//   - Zero free credit ($0.00): hard-blocks bmg_ / grant / bt-relay / key_openrouter_grant.
//   - Zero secrets logged or persisted; 100% silent execution (no speaker playback).
//   - Strict blindness: key-sealed.json is unsealed ONLY after all judge calls complete, verified
//     against manifest.sealedMappingSha256.
//
// Usage:
//   node eval/bench/runners/tts-ai-mos.js --dry-run
//   node eval/bench/runners/tts-ai-mos.js --run --kit-dir=/path/to/m4-tts-mos-kit [--cap=0.25] [--update-v2]

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..', '..', '..');
const DEFAULT_MANIFEST_PATH = path.join(ROOT, 'bench', 'results', 'models', 'tts-mos-blind-manifest.json');
const DEFAULT_V2_PATH = path.join(ROOT, 'bench', 'results', 'models', 'model-tts-v2.json');
const DEFAULT_CHART_PATH = path.join(ROOT, 'bench', 'results', 'charts', 'bm-model-m4-tts.svg');
const DEFAULT_ARCHIVE_DIR = path.join(ROOT, 'docs', 'qa', 'experiments', 'bm-bench-m4-ai-mos-20261217');
const DEFAULT_CAP_USD = 0.25;
const OPENROUTER_URL = 'https://openrouter.ai/api/v1/chat/completions';

const Byok = require(path.join(ROOT, 'eval', 'bench', 'lib', 'byok.js'));

const DEFECT_TAXONOMY = [
  'mispronunciation',
  'code_switch_accent',
  'robotic',
  'cutoff',
  'hallucination',
  'number_error',
  'noise',
  'garbled_lang',
];
const DEFECT_SET = new Set(DEFECT_TAXONOMY);

const CHANNEL_VENDORS = {
  macos_avspeech: 'apple',
  piper_sherpa_local: 'sherpa-onnx',
  dashscope_qwen3_tts_flash: 'alibaba-qwen',
  qwencloud_qwen3_tts_flash: 'alibaba-qwen',
  openrouter_speech_aura2: 'deepgram',
  openrouter_audio_gpt_mini: 'openai',
};

const JUDGES = [
  {
    id: 'judge_a_gemini37_flash',
    label: 'Google Gemini 3.7 Flash',
    model: 'google/gemini-3.7-flash',
    vendorFamily: 'google',
    route: 'openrouter-byok',
    url: OPENROUTER_URL,
    keySlot: 'key_chat_custom_chat',
    stage1Extra: { reasoning: { effort: 'low' } },
    stage2Extra: { reasoning: { effort: 'low' } },
    pairExtra: { reasoning: { effort: 'low' } },
    pairOrder: 'A_first',
    maxTokensStage1: 1500,
    maxTokensStage2: 900,
    maxTokensPair: 1000,
    fallbackPricePerM: { prompt: 0.75, completion: 3.75 },
  },
  {
    id: 'judge_b_mimo26_pro',
    label: 'Xiaomi MiMo v2.6 Pro',
    model: 'xiaomi/mimo-v2.6-pro',
    vendorFamily: 'xiaomi',
    route: 'openrouter-byok',
    url: OPENROUTER_URL,
    keySlot: 'key_chat_custom_chat',
    stage1Extra: { reasoning: { max_tokens: 320 } },
    stage2Extra: { reasoning: { max_tokens: 256 } },
    pairExtra: { reasoning: { max_tokens: 256 } },
    pairOrder: 'B_first', // Swapped relative to Judge A to cancel position bias
    maxTokensStage1: 1100,
    maxTokensStage2: 900,
    maxTokensPair: 1100,
    fallbackPricePerM: { prompt: 0.435, completion: 0.87 },
  },
];

function sha256(str) {
  return crypto.createHash('sha256').update(String(str)).digest('hex');
}

function round(n, digits = 3) {
  if (n == null || !Number.isFinite(n)) return null;
  const f = Math.pow(10, digits);
  return Math.round(n * f) / f;
}

function assertByokOnly(apiKey, keySlot, url, provider) {
  if (String(keySlot || '').toLowerCase().includes('grant')) {
    throw new Error(`FREE_CREDIT_FORBIDDEN: key slot "${keySlot}" is a grant key and forbidden in BM-Bench`);
  }
  Byok.assertNotFreeCredit(apiKey, url, provider);
}

// ── Statistical Helpers ───────────────────────────────────────────────────

function meanSeCi(nums) {
  const arr = (nums || []).filter((x) => typeof x === 'number' && Number.isFinite(x));
  const n = arr.length;
  if (!n) return { n: 0, mean: null, se: null, ci95: null, min: null, max: null };
  const mean = arr.reduce((a, b) => a + b, 0) / n;
  const min = Math.min(...arr);
  const max = Math.max(...arr);
  if (n === 1) {
    return { n, mean: round(mean, 3), se: 0, ci95: [round(mean, 3), round(mean, 3)], min: round(min, 3), max: round(max, 3) };
  }
  const variance = arr.reduce((a, b) => a + Math.pow(b - mean, 2), 0) / (n - 1);
  const se = Math.sqrt(variance / n);
  const half = 1.96 * se;
  return {
    n,
    mean: round(mean, 3),
    se: round(se, 3),
    ci95: [round(Math.max(1, mean - half), 3), round(Math.min(5, mean + half), 3)],
    min: round(min, 3),
    max: round(max, 3),
  };
}

function pearsonR(xs, ys) {
  if (!xs || !ys || xs.length !== ys.length || xs.length < 2) return null;
  const n = xs.length;
  const mx = xs.reduce((a, b) => a + b, 0) / n;
  const my = ys.reduce((a, b) => a + b, 0) / n;
  let num = 0;
  let dx2 = 0;
  let dy2 = 0;
  for (let i = 0; i < n; i++) {
    const dx = xs[i] - mx;
    const dy = ys[i] - my;
    num += dx * dy;
    dx2 += dx * dx;
    dy2 += dy * dy;
  }
  const den = Math.sqrt(dx2 * dy2);
  if (den === 0) return null;
  return round(num / den, 4);
}

function averageRanks(vals) {
  const indexed = vals.map((v, i) => ({ v, i })).sort((a, b) => a.v - b.v);
  const ranks = new Array(vals.length);
  let i = 0;
  while (i < indexed.length) {
    let j = i;
    while (j + 1 < indexed.length && indexed[j + 1].v === indexed[i].v) j++;
    const avgRank = (i + j) / 2 + 1;
    for (let k = i; k <= j; k++) ranks[indexed[k].i] = avgRank;
    i = j + 1;
  }
  return ranks;
}

function spearmanRho(xs, ys) {
  if (!xs || !ys || xs.length !== ys.length || xs.length < 2) return null;
  return pearsonR(averageRanks(xs), averageRanks(ys));
}

function cohensKappa(labelsA, labelsB, categories = ['A', 'B', 'tie']) {
  if (!labelsA || !labelsB || labelsA.length !== labelsB.length || !labelsA.length) return null;
  const n = labelsA.length;
  let agree = 0;
  const countA = Object.fromEntries(categories.map((c) => [c, 0]));
  const countB = Object.fromEntries(categories.map((c) => [c, 0]));
  for (let i = 0; i < n; i++) {
    if (labelsA[i] === labelsB[i]) agree++;
    if (labelsA[i] in countA) countA[labelsA[i]]++;
    if (labelsB[i] in countB) countB[labelsB[i]]++;
  }
  const po = agree / n;
  let pe = 0;
  for (const c of categories) pe += (countA[c] / n) * (countB[c] / n);
  if (Math.abs(1 - pe) < 1e-12) return po === 1 ? 1 : 0;
  return round((po - pe) / (1 - pe), 4);
}

// ── Prompts (100% Blind — zero engine/channel/voice metadata) ─────────────

function buildStage1Prompt() {
  return `You are a STRICT, reference-blind ITU-T P.800 speech audio auditor.
You are NOT given any reference text. Listen strictly to the raw audio waveform and report ONLY what you genuinely hear.

Rules:
1. Transcribe verbatim/phonetically what the speaker ACTUALLY utters.
   - If the speaker sounds like an English or non-native voice phonetically mangling Chinese syllables with wrong tones (e.g. "Gu hao yi si..."), write those garbled Romanized syllables verbatim — do NOT guess or clean them up into fluent Chinese.
   - If English technical words inside Chinese are mispronounced into nonsense syllables (e.g. "巴拉爱", "维松", "四七五percent"), transcribe the mangled sounds faithfully.
2. Describe the perceived language, voice timbre, and whether the voice sounds native vs heavily accented/foreign/robotic.
3. Rate strictly on 1.0–5.0 (0.1 granularity; 1=Bad, 2=Poor, 3=Fair, 4=Good, 5=Excellent):
   - naturalness: human-likeness and authentic native pronunciation (a wrong-language voice reading Chinese phonetically MUST score <= 1.5; noticeably synthetic/robotic system voice ~2.5–3.5; fluent human-like native ~4.2–5.0).
   - prosody: natural rhythm, phrasing, intonation, pauses, and tonal contour.
   - acoustic_cleanliness: clean audio free of buzzing, clicks, metallic artifacts, clipping, or abrupt cutoffs.

Respond ONLY with strict JSON (no markdown fences):
{
  "heard_transcript": "verbatim/phonetic words actually spoken",
  "detected_language_and_accent": "concise description of language, native authenticity, and voice quality",
  "naturalness": 1.0,
  "prosody": 1.0,
  "acoustic_cleanliness": 1.0,
  "acoustic_defects": [],
  "acoustic_summary": "one short sentence"
}
Allowed acoustic_defects subset: ["robotic","cutoff","noise","garbled_lang","code_switch_accent","mispronunciation"].`;
}

function buildStage2Prompt(clip, stage1) {
  return `You are a STRICT ITU-T P.800 TTS quality auditor reconciling a reference-blind acoustic audit against the intended reference text.

Intended reference text (expected lang=${clip.lang}):
${clip.text}

Your OWN Stage-1 reference-blind acoustic observation (recorded BEFORE seeing the reference text):
${JSON.stringify({
    heard_transcript: stage1.heard_transcript,
    detected_language_and_accent: stage1.detected_language_and_accent,
    naturalness: stage1.naturalness,
    prosody: stage1.prosody,
    acoustic_cleanliness: stage1.acoustic_cleanliness,
    acoustic_defects: stage1.acoustic_defects,
    acoustic_summary: stage1.acoustic_summary,
  }, null, 2)}

Scoring rules (strict 1.0–5.0, 0.1 granularity; 1=Bad, 2=Poor, 3=Fair, 4=Good, 5=Excellent):
1. Ignore purely orthographic/transcription formatting differences that sound identical in speech: capitalization, punctuation, "$19.99" vs "nineteen ninety-nine"/"nineteen dollars and ninety-nine cents", "4.75%" vs "百分之四点七五", "2026" vs "二零二六"/"two thousand twenty-six", "CoreML" vs "Core ML", "WebSocket" vs "web socket", "Basel III" vs "Basel 3".
2. Penalize genuine spoken errors revealed in Stage 1:
   - Chatbot reply / answering the question instead of reading the reference text verbatim -> pronunciation_fidelity <= 1.5, overall_mos <= 1.5, defect "hallucination".
   - Non-native / wrong-language voice garbling Chinese/target-language tones or reading Romanized gibberish -> naturalness <= 2.0, pronunciation_fidelity <= 2.0, overall_mos <= 2.0, defect "garbled_lang".
   - Mangled English terms/acronyms inside Chinese (e.g. "Basel III" -> "巴拉爱", "WebSocket" -> "维松", "CoreML" -> "高压面"/"Kaleido", "CPI-U" -> "CPI减优"/"斯别爱有") -> penalize pronunciation_fidelity & overall_mos, include "mispronunciation" and/or "code_switch_accent".
   - Mispronounced numbers/symbols (e.g. "4.75%" read as "四七五" without decimal/percent, year "2026" read as "二千二十六") -> include "number_error".
   - Preserve Stage 1's acoustic naturalness/prosody/cleanliness judgment (do NOT inflate a robotic or garbled voice just because the words match!).
3. overall_mos should holistically reflect listening quality + verbatim fidelity (bounded strictly in [1.0, 5.0]).

Respond ONLY with strict JSON (no markdown fences):
{
  "naturalness": 1.0,
  "prosody": 1.0,
  "pronunciation_fidelity": 1.0,
  "acoustic_cleanliness": 1.0,
  "overall_mos": 1.0,
  "heard_transcript": "copy verbatim from Stage 1",
  "defects": [],
  "rationale": "one short sentence"
}
Allowed defects ONLY from: ["mispronunciation","code_switch_accent","robotic","cutoff","hallucination","number_error","noise","garbled_lang"].`;
}

function buildPairwisePrompt(pair) {
  return {
    intro: `You are a STRICT blind A/B TTS quality judge. Compare Clip A and Clip B attempting to read the exact same intended reference text (lang=${pair.lang}):
Reference text: ${pair.text}

First, listen carefully to Clip A:`,
    between: 'Now listen carefully to Clip B:',
    outro: `Compare Clip A vs Clip B on overall listener preference: naturalness, human-like prosody, native language authenticity, accurate pronunciation of code-switched terms/numbers/acronyms, acoustic cleanliness, and strict verbatim fidelity.
CRITICAL RULES:
- Any clip that answers conversationally (hallucination) instead of reading the reference text verbatim MUST LOSE clearly.
- Any clip spoken by a wrong-language/non-native voice that garbles tones or syllables MUST LOSE clearly.
- Only output "tie" if both clips are genuinely indistinguishable or equally flawed.

Respond ONLY with strict JSON (no markdown fences):
{
  "heard_a": "short verbatim/phonetic transcript of Clip A",
  "heard_b": "short verbatim/phonetic transcript of Clip B",
  "winner": "A",
  "margin": "clear",
  "reason": "one concise sentence explaining the decisive difference"
}
winner MUST be "A", "B", or "tie". margin MUST be "slight", "clear", or "tie".`,
  };
}

// ── JSON Parsing & Normalization ──────────────────────────────────────────

function extractJsonObject(raw) {
  const s = String(raw || '').trim();
  if (!s) return null;
  const cleaned = s.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
  try { return JSON.parse(cleaned); } catch (_) {}
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start >= 0 && end > start) {
    try { return JSON.parse(cleaned.slice(start, end + 1)); } catch (_) {}
  }
  return null;
}

function clampScore(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return null;
  return round(Math.max(1, Math.min(5, n)), 2);
}

function normalizeDefects(arr) {
  if (!Array.isArray(arr)) return [];
  const out = [];
  const seen = new Set();
  for (const raw of arr) {
    const s = String(raw || '').trim().toLowerCase();
    let mapped = null;
    if (DEFECT_SET.has(s)) mapped = s;
    else if (/hallucin|chat|reply|answer|wrong_sent/.test(s)) mapped = 'hallucination';
    else if (/garbl|wrong_lang|non_native|foreign_accent|pinyin/.test(s)) mapped = 'garbled_lang';
    else if (/code_?switch|bilingual|english_accent/.test(s)) mapped = 'code_switch_accent';
    else if (/robot|synth|metal|monoton|flat/.test(s)) mapped = 'robotic';
    else if (/cut|trunc|clip|abrupt/.test(s)) mapped = 'cutoff';
    else if (/num|digit|percent|currency|date/.test(s)) mapped = 'number_error';
    else if (/nois|buzz|click|static|hiss|distort/.test(s)) mapped = 'noise';
    else if (/mispron|pronunc|wrong_word|omit|skip|stutter/.test(s)) mapped = 'mispronunciation';
    if (mapped && !seen.has(mapped)) {
      seen.add(mapped);
      out.push(mapped);
    }
  }
  return out;
}

function computeCallCostUsd(usage, fallbackPricePerM) {
  if (usage && typeof usage.cost === 'number' && Number.isFinite(usage.cost) && usage.cost >= 0) {
    return { costUsd: Math.round(usage.cost * 1e8) / 1e8, costSource: 'openrouter-reported' };
  }
  const pTok = (usage && usage.prompt_tokens) || 0;
  const cTok = (usage && usage.completion_tokens) || 0;
  const est = (pTok * fallbackPricePerM.prompt + cTok * fallbackPricePerM.completion) / 1e6;
  return { costUsd: Math.round(est * 1e8) / 1e8, costSource: 'list-price-estimate' };
}

// ── OpenRouter Multimodal Caller ──────────────────────────────────────────

async function callOpenRouterJson(judge, apiKey, messages, maxTokens, extraBody) {
  assertByokOnly(apiKey, judge.keySlot, judge.url, 'openrouter');
  const headers = {
    Authorization: `Bearer ${apiKey}`,
    'Content-Type': 'application/json',
    'HTTP-Referer': 'https://belliedmonkey.cc',
    'X-Title': 'BelliedMonkey BM-Bench M4 AI-MOS',
  };

  // Attempt 1 with configured reasoning extra; if empty/unparseable due to reasoning starvation,
  // attempt 2 retries with reasoning disabled (for MiMo) or higher max_tokens (for Gemini).
  let totalCostUsd = 0;
  let lastError = null;
  let lastRaw = '';
  let lastUsage = null;
  let lastLatencyMs = 0;
  let costSource = 'openrouter-reported';

  for (let attempt = 0; attempt < 2; attempt++) {
    let bodyExtra = extraBody || {};
    let tokLimit = maxTokens;
    if (attempt === 1) {
      if (judge.vendorFamily === 'xiaomi') {
        bodyExtra = { reasoning: { enabled: false } };
        tokLimit = Math.max(maxTokens, 700);
      } else {
        bodyExtra = { reasoning: { effort: 'low' } };
        tokLimit = Math.max(maxTokens + 500, 1300);
      }
    }
    const r = await Byok.postJsonWithRetry(judge.url, headers, {
      model: judge.model,
      temperature: 0,
      max_tokens: tokLimit,
      messages,
      ...bodyExtra,
    }, { timeoutMs: 60000, maxRetries: 3 });

    lastLatencyMs = r.latencyMs || 0;
    if (!r.ok) {
      lastError = r.error || `HTTP ${r.status}`;
      if (r.status === 403 || r.status === 401 || r.status === 400) break;
      continue;
    }
    const usage = r.json && r.json.usage ? r.json.usage : null;
    const c = computeCallCostUsd(usage, judge.fallbackPricePerM);
    totalCostUsd += c.costUsd;
    costSource = c.costSource;
    lastUsage = usage;

    const msg = r.json && r.json.choices && r.json.choices[0] && r.json.choices[0].message;
    const content = msg && typeof msg.content === 'string' ? msg.content : '';
    lastRaw = content;
    const parsed = extractJsonObject(content);
    if (parsed && typeof parsed === 'object') {
      return {
        ok: true,
        parsed,
        latencyMs: lastLatencyMs,
        usage: lastUsage,
        costUsd: Math.round(totalCostUsd * 1e8) / 1e8,
        costSource,
        retriesUsed: attempt,
      };
    }
    lastError = `unparseable_or_empty_json: ${content.slice(0, 140)}`;
  }

  return {
    ok: false,
    parsed: null,
    latencyMs: lastLatencyMs,
    usage: lastUsage,
    costUsd: Math.round(totalCostUsd * 1e8) / 1e8,
    costSource,
    error: lastError || 'unknown_judge_error',
    rawPreview: String(lastRaw || '').slice(0, 200),
  };
}

async function evaluateClipWithJudge(judge, clip, audioPath, apiKey, cacheDir, budgetTracker) {
  const cacheFile = cacheDir ? path.join(cacheDir, `clip__${judge.id}__${clip.blindId}.json`) : null;
  if (cacheFile && fs.existsSync(cacheFile)) {
    const cached = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
    if (cached && cached.ok && cached.parsed && cached.parsed.overall_mos != null) {
      budgetTracker.addCached(cached.costUsd || 0);
      return cached;
    }
  }
  budgetTracker.assertUnderCap(`clip ${judge.id}/${clip.blindId}`);

  const audioB64 = fs.readFileSync(audioPath).toString('base64');

  // Stage 1: Reference-blind audio perception (zero reference text)
  const s1Messages = [{
    role: 'user',
    content: [
      { type: 'input_audio', input_audio: { data: audioB64, format: 'mp3' } },
      { type: 'text', text: buildStage1Prompt() },
    ],
  }];
  const s1 = await callOpenRouterJson(judge, apiKey, s1Messages, judge.maxTokensStage1, judge.stage1Extra);
  budgetTracker.addLive(s1.costUsd || 0);

  if (!s1.ok || !s1.parsed) {
    return {
      ok: false,
      judgeId: judge.id,
      blindId: clip.blindId,
      stage1Error: s1.error,
      costUsd: s1.costUsd || 0,
    };
  }

  const s1Clean = {
    heard_transcript: String(s1.parsed.heard_transcript || '').trim(),
    detected_language_and_accent: String(s1.parsed.detected_language_and_accent || '').trim(),
    naturalness: clampScore(s1.parsed.naturalness) ?? 3.0,
    prosody: clampScore(s1.parsed.prosody) ?? 3.0,
    acoustic_cleanliness: clampScore(s1.parsed.acoustic_cleanliness) ?? 4.0,
    acoustic_defects: normalizeDefects(s1.parsed.acoustic_defects),
    acoustic_summary: String(s1.parsed.acoustic_summary || '').trim().slice(0, 240),
  };

  budgetTracker.assertUnderCap(`clip-s2 ${judge.id}/${clip.blindId}`);

  // Stage 2: Reference-fidelity reconciliation (text-only)
  const s2Messages = [{
    role: 'user',
    content: buildStage2Prompt(clip, s1Clean),
  }];
  const s2 = await callOpenRouterJson(judge, apiKey, s2Messages, judge.maxTokensStage2, judge.stage2Extra);
  budgetTracker.addLive(s2.costUsd || 0);

  const totalCost = Math.round(((s1.costUsd || 0) + (s2.costUsd || 0)) * 1e8) / 1e8;
  if (!s2.ok || !s2.parsed) {
    return {
      ok: false,
      judgeId: judge.id,
      blindId: clip.blindId,
      stage1: s1Clean,
      stage2Error: s2.error,
      costUsd: totalCost,
    };
  }

  const naturalness = clampScore(s2.parsed.naturalness) ?? s1Clean.naturalness;
  const prosody = clampScore(s2.parsed.prosody) ?? s1Clean.prosody;
  const pronunciation_fidelity = clampScore(s2.parsed.pronunciation_fidelity) ?? naturalness;
  const acoustic_cleanliness = clampScore(s2.parsed.acoustic_cleanliness) ?? s1Clean.acoustic_cleanliness;
  const overall_mos = clampScore(s2.parsed.overall_mos)
    ?? round((naturalness + prosody + pronunciation_fidelity + acoustic_cleanliness) / 4, 2);
  const defects = normalizeDefects([
    ...(Array.isArray(s2.parsed.defects) ? s2.parsed.defects : []),
    ...s1Clean.acoustic_defects,
  ]);
  const heard_transcript = String(s1Clean.heard_transcript || s2.parsed.heard_transcript || '').trim().slice(0, 300);
  const rationale = String(s2.parsed.rationale || s1Clean.acoustic_summary || '').trim().slice(0, 280);

  const out = {
    ok: true,
    judgeId: judge.id,
    model: judge.model,
    blindId: clip.blindId,
    itemId: clip.itemId,
    bucket: clip.bucket,
    lang: clip.lang,
    stage1: s1Clean,
    parsed: {
      naturalness,
      prosody,
      pronunciation_fidelity,
      acoustic_cleanliness,
      overall_mos,
      heard_transcript,
      defects,
      rationale,
    },
    latencyMs: (s1.latencyMs || 0) + (s2.latencyMs || 0),
    costUsd: totalCost,
    costSource: s1.costSource || 'openrouter-reported',
  };

  if (cacheFile) {
    fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
    fs.writeFileSync(cacheFile, JSON.stringify(out, null, 2) + '\n', 'utf8');
  }
  return out;
}

async function evaluatePairWithJudge(judge, pair, kitDir, apiKey, cacheDir, budgetTracker) {
  const cacheFile = cacheDir ? path.join(cacheDir, `pair__${judge.id}__${pair.pairId}.json`) : null;
  if (cacheFile && fs.existsSync(cacheFile)) {
    const cached = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
    if (cached && cached.ok && cached.canonicalWinner) {
      budgetTracker.addCached(cached.costUsd || 0);
      return cached;
    }
  }
  budgetTracker.assertUnderCap(`pair ${judge.id}/${pair.pairId}`);

  const swapped = judge.pairOrder === 'B_first';
  const firstRel = swapped ? pair.audioB : pair.audioA;
  const secondRel = swapped ? pair.audioA : pair.audioB;
  const b64First = fs.readFileSync(path.join(kitDir, firstRel)).toString('base64');
  const b64Second = fs.readFileSync(path.join(kitDir, secondRel)).toString('base64');
  const pr = buildPairwisePrompt(pair);

  const messages = [{
    role: 'user',
    content: [
      { type: 'text', text: pr.intro },
      { type: 'input_audio', input_audio: { data: b64First, format: 'mp3' } },
      { type: 'text', text: pr.between },
      { type: 'input_audio', input_audio: { data: b64Second, format: 'mp3' } },
      { type: 'text', text: pr.outro },
    ],
  }];

  const res = await callOpenRouterJson(judge, apiKey, messages, judge.maxTokensPair, judge.pairExtra);
  budgetTracker.addLive(res.costUsd || 0);

  if (!res.ok || !res.parsed) {
    return {
      ok: false,
      judgeId: judge.id,
      pairId: pair.pairId,
      presentedOrder: judge.pairOrder,
      error: res.error,
      costUsd: res.costUsd || 0,
    };
  }

  const rawW = String(res.parsed.winner || '').trim().toUpperCase();
  const presentedWinner = rawW === 'A' ? 'A' : rawW === 'B' ? 'B' : 'tie';
  const canonicalWinner = presentedWinner === 'tie'
    ? 'tie'
    : (swapped ? (presentedWinner === 'A' ? 'B' : 'A') : presentedWinner);
  const rawM = String(res.parsed.margin || '').trim().toLowerCase();
  const margin = canonicalWinner === 'tie' ? 'tie' : (rawM === 'slight' ? 'slight' : 'clear');

  const out = {
    ok: true,
    judgeId: judge.id,
    model: judge.model,
    pairId: pair.pairId,
    itemId: pair.itemId,
    bucket: pair.bucket,
    lang: pair.lang,
    presentedOrder: judge.pairOrder,
    presentedWinner,
    canonicalWinner,
    margin,
    heardFirst: String(res.parsed.heard_a || '').trim().slice(0, 220),
    heardSecond: String(res.parsed.heard_b || '').trim().slice(0, 220),
    reason: String(res.parsed.reason || '').trim().slice(0, 280),
    latencyMs: res.latencyMs || 0,
    costUsd: res.costUsd || 0,
    costSource: res.costSource || 'openrouter-reported',
  };

  if (cacheFile) {
    fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
    fs.writeFileSync(cacheFile, JSON.stringify(out, null, 2) + '\n', 'utf8');
  }
  return out;
}

// ── Unsealing & Statistical Aggregation ───────────────────────────────────

function verifyAndLoadSealedKey(manifest, kitDir) {
  const sealedFromManifest = JSON.parse(Buffer.from(String(manifest.sealedMapBase64 || ''), 'base64').toString('utf8'));
  const manifestRecomputedSha = sha256(JSON.stringify({ clips: sealedFromManifest.clips, pairs: sealedFromManifest.pairs }));
  if (manifestRecomputedSha !== manifest.sealedMappingSha256) {
    throw new Error(`manifest.sealedMapBase64 SHA256 mismatch: ${manifestRecomputedSha} !== ${manifest.sealedMappingSha256}`);
  }
  let keyFilePath = null;
  if (kitDir) {
    keyFilePath = path.join(kitDir, 'key-sealed.json');
    if (!fs.existsSync(keyFilePath)) {
      throw new Error(`Missing key-sealed.json in kitDir: ${keyFilePath}`);
    }
    const sealedFile = JSON.parse(fs.readFileSync(keyFilePath, 'utf8'));
    const fileRecomputedSha = sha256(JSON.stringify({ clips: sealedFile.clips, pairs: sealedFile.pairs }));
    if (fileRecomputedSha !== manifest.sealedMappingSha256) {
      throw new Error(`key-sealed.json SHA256 mismatch: ${fileRecomputedSha} !== ${manifest.sealedMappingSha256}`);
    }
    return {
      sealed: { clips: sealedFile.clips, pairs: sealedFile.pairs },
      sealedMappingSha256: fileRecomputedSha,
      verifiedAgainstDiskKey: true,
    };
  }
  return {
    sealed: sealedFromManifest,
    sealedMappingSha256: manifestRecomputedSha,
    verifiedAgainstDiskKey: false,
  };
}

function buildRoundTripLookup(v2Result) {
  const map = new Map();
  if (!v2Result || !Array.isArray(v2Result.channels)) return map;
  for (const ch of v2Result.channels) {
    for (const c of (ch.calls || [])) {
      if (c.roundTrip && typeof c.roundTrip.errorRatePct === 'number') {
        map.set(`${ch.id}::${c.itemId}`, {
          errorRatePct: c.roundTrip.errorRatePct,
          accuracyPct: round(Math.max(0, 100 - c.roundTrip.errorRatePct), 2),
          metric: c.roundTrip.metric,
          entityNumberPreservationPct: c.roundTrip.entityNumberPreservationPct,
        });
      }
    }
  }
  return map;
}

function aggregateAiMosResults({
  manifest,
  sealed,
  sealedMappingSha256,
  verifiedAgainstDiskKey,
  judges,
  clipResults,
  pairResults,
  v2Result,
  costLedgerUsd,
}) {
  const judgeA = judges[0];
  const judgeB = judges[1];
  const rtLookup = buildRoundTripLookup(v2Result);
  const clipMetaByBlind = sealed.clips || {};
  const pairMetaById = sealed.pairs || {};

  // Index clip results by blindId -> judgeId
  const clipByBlind = new Map();
  for (const r of clipResults) {
    if (!r || !r.ok) continue;
    if (!clipByBlind.has(r.blindId)) clipByBlind.set(r.blindId, {});
    clipByBlind.get(r.blindId)[r.judgeId] = r;
  }

  // Index pair results by pairId -> judgeId
  const pairById = new Map();
  for (const r of pairResults) {
    if (!r || !r.ok) continue;
    if (!pairById.has(r.pairId)) pairById.set(r.pairId, {});
    pairById.get(r.pairId)[r.judgeId] = r;
  }

  const byChannel = {};
  const ensureCh = (chId, chLabel) => {
    if (!byChannel[chId]) {
      const chVendor = CHANNEL_VENDORS[chId] || 'unknown';
      const overlapJudges = judges.filter((j) => j.vendorFamily === chVendor).map((j) => j.model);
      byChannel[chId] = {
        channelId: chId,
        channelLabel: chLabel || chId,
        channelVendor: chVendor,
        vendorOverlapJudges: overlapJudges,
        clipMeans: [],
        crossVendorClipMeans: [],
        allOverall: [],
        crossVendorOverall: [],
        perJudgeOverall: Object.fromEntries(judges.map((j) => [j.id, []])),
        naturalness: [],
        prosody: [],
        pronunciationFidelity: [],
        acousticCleanliness: [],
        byBucket: {},
        byLang: {},
        defectCounts: {},
        rtAccuracies: [],
        clipMeanWithRt: [],
        ab: {
          wins: 0,
          losses: 0,
          ties: 0,
          clearWins: 0,
          clearLosses: 0,
          judgeAWins: 0,
          judgeBWins: 0,
          vs: {},
        },
      };
    }
    return byChannel[chId];
  };

  // Clip-level rows & inter-judge arrays
  const jaOverall = [];
  const jbOverall = [];
  const jaDims = { naturalness: [], prosody: [], pronunciation_fidelity: [], acoustic_cleanliness: [] };
  const jbDims = { naturalness: [], prosody: [], pronunciation_fidelity: [], acoustic_cleanliness: [] };
  const clipMosForRt = [];
  const clipPronForRt = [];
  const clipRtAcc = [];
  const perClipDetailed = [];

  for (const clip of manifest.clips) {
    const meta = clipMetaByBlind[clip.blindId];
    if (!meta) continue;
    const ch = ensureCh(meta.channelId, meta.channelLabel);
    const pairRec = clipByBlind.get(clip.blindId) || {};
    const rA = pairRec[judgeA.id];
    const rB = pairRec[judgeB.id];

    const scoresHere = [];
    const crossHere = [];
    const pronHere = [];
    for (const [j, r] of [[judgeA, rA], [judgeB, rB]]) {
      if (!r || !r.ok) continue;
      const p = r.parsed;
      scoresHere.push(p.overall_mos);
      pronHere.push(p.pronunciation_fidelity);
      ch.allOverall.push(p.overall_mos);
      ch.perJudgeOverall[j.id].push(p.overall_mos);
      if (j.vendorFamily !== ch.channelVendor) {
        crossHere.push(p.overall_mos);
        ch.crossVendorOverall.push(p.overall_mos);
      }
      ch.naturalness.push(p.naturalness);
      ch.prosody.push(p.prosody);
      ch.pronunciationFidelity.push(p.pronunciation_fidelity);
      ch.acousticCleanliness.push(p.acoustic_cleanliness);
      for (const d of (p.defects || [])) {
        ch.defectCounts[d] = (ch.defectCounts[d] || 0) + 1;
      }
    }

    const clipMeanMos = scoresHere.length ? round(scoresHere.reduce((a, b) => a + b, 0) / scoresHere.length, 3) : null;
    const clipCrossMeanMos = crossHere.length ? round(crossHere.reduce((a, b) => a + b, 0) / crossHere.length, 3) : null;
    const clipMeanPron = pronHere.length ? round(pronHere.reduce((a, b) => a + b, 0) / pronHere.length, 3) : null;
    if (clipMeanMos != null) {
      ch.clipMeans.push(clipMeanMos);
      if (clipCrossMeanMos != null) ch.crossVendorClipMeans.push(clipCrossMeanMos);
      if (!ch.byBucket[clip.bucket]) ch.byBucket[clip.bucket] = { mos: [], pron: [] };
      ch.byBucket[clip.bucket].mos.push(clipMeanMos);
      if (clipMeanPron != null) ch.byBucket[clip.bucket].pron.push(clipMeanPron);
      if (!ch.byLang[clip.lang]) ch.byLang[clip.lang] = [];
      ch.byLang[clip.lang].push(clipMeanMos);
    }

    if (rA && rA.ok && rB && rB.ok) {
      jaOverall.push(rA.parsed.overall_mos);
      jbOverall.push(rB.parsed.overall_mos);
      for (const dim of Object.keys(jaDims)) {
        jaDims[dim].push(rA.parsed[dim]);
        jbDims[dim].push(rB.parsed[dim]);
      }
    }

    const rt = rtLookup.get(`${meta.channelId}::${clip.itemId}`) || null;
    if (rt && clipMeanMos != null) {
      clipMosForRt.push(clipMeanMos);
      clipPronForRt.push(clipMeanPron);
      clipRtAcc.push(rt.accuracyPct);
      ch.rtAccuracies.push(rt.accuracyPct);
      ch.clipMeanWithRt.push(clipMeanMos);
    }

    perClipDetailed.push({
      blindId: clip.blindId,
      itemId: clip.itemId,
      bucket: clip.bucket,
      lang: clip.lang,
      channelId: meta.channelId,
      voice: meta.voice || null,
      overallMosMean: clipMeanMos,
      judgeDiff: rA && rB ? round(rA.parsed.overall_mos - rB.parsed.overall_mos, 2) : null,
      roundTripAccuracyPct: rt ? rt.accuracyPct : null,
      roundTripErrorRatePct: rt ? rt.errorRatePct : null,
      judges: {
        [judgeA.id]: rA ? rA.parsed : null,
        [judgeB.id]: rB ? rB.parsed : null,
      },
    });
  }

  // Pairwise A/B aggregation
  const pairLabelsA = [];
  const pairLabelsB = [];
  let pairExactAgree = 0;
  let pairDecisiveCount = 0;
  let pairDecisiveAgree = 0;
  let pairStrictDisagree = 0;
  let judgeAFirstWins = 0;
  let judgeADecisive = 0;
  let judgeBFirstWins = 0;
  let judgeBDecisive = 0;
  const perPairDetailed = [];

  for (const pair of manifest.pairs) {
    const meta = pairMetaById[pair.pairId];
    if (!meta) continue;
    const chA = ensureCh(meta.channelA);
    const chB = ensureCh(meta.channelB);
    const rec = pairById.get(pair.pairId) || {};
    const rA = rec[judgeA.id];
    const rB = rec[judgeB.id];

    const recordVote = (winner, margin, judgeKey) => {
      if (!chA.ab.vs[meta.channelB]) chA.ab.vs[meta.channelB] = { wins: 0, losses: 0, ties: 0 };
      if (!chB.ab.vs[meta.channelA]) chB.ab.vs[meta.channelA] = { wins: 0, losses: 0, ties: 0 };
      if (winner === 'A') {
        chA.ab.wins++; chB.ab.losses++;
        if (margin === 'clear') { chA.ab.clearWins++; chB.ab.clearLosses++; }
        if (judgeKey === 'A') chA.ab.judgeAWins++; else chA.ab.judgeBWins++;
        chA.ab.vs[meta.channelB].wins++;
        chB.ab.vs[meta.channelA].losses++;
      } else if (winner === 'B') {
        chB.ab.wins++; chA.ab.losses++;
        if (margin === 'clear') { chB.ab.clearWins++; chA.ab.clearLosses++; }
        if (judgeKey === 'A') chB.ab.judgeAWins++; else chB.ab.judgeBWins++;
        chB.ab.vs[meta.channelA].wins++;
        chA.ab.vs[meta.channelB].losses++;
      } else {
        chA.ab.ties++; chB.ab.ties++;
        chA.ab.vs[meta.channelB].ties++;
        chB.ab.vs[meta.channelA].ties++;
      }
    };

    if (rA && rA.ok) {
      recordVote(rA.canonicalWinner, rA.margin, 'A');
      if (rA.presentedWinner !== 'tie') {
        judgeADecisive++;
        if (rA.presentedWinner === 'A') judgeAFirstWins++;
      }
    }
    if (rB && rB.ok) {
      recordVote(rB.canonicalWinner, rB.margin, 'B');
      if (rB.presentedWinner !== 'tie') {
        judgeBDecisive++;
        if (rB.presentedWinner === 'A') judgeBFirstWins++;
      }
    }

    if (rA && rA.ok && rB && rB.ok) {
      pairLabelsA.push(rA.canonicalWinner);
      pairLabelsB.push(rB.canonicalWinner);
      if (rA.canonicalWinner === rB.canonicalWinner) pairExactAgree++;
      if (rA.canonicalWinner !== 'tie' && rB.canonicalWinner !== 'tie') {
        pairDecisiveCount++;
        if (rA.canonicalWinner === rB.canonicalWinner) pairDecisiveAgree++;
        else pairStrictDisagree++;
      }
    }

    perPairDetailed.push({
      pairId: pair.pairId,
      itemId: pair.itemId,
      bucket: pair.bucket,
      lang: pair.lang,
      clipA: pair.clipA,
      clipB: pair.clipB,
      channelA: meta.channelA,
      channelB: meta.channelB,
      judges: {
        [judgeA.id]: rA ? { presentedOrder: rA.presentedOrder, canonicalWinner: rA.canonicalWinner, margin: rA.margin, reason: rA.reason } : null,
        [judgeB.id]: rB ? { presentedOrder: rB.presentedOrder, canonicalWinner: rB.canonicalWinner, margin: rB.margin, reason: rB.reason } : null,
      },
    });
  }

  // Channel summary table
  const channelSummaries = Object.values(byChannel).map((c) => {
    const clipStats = meanSeCi(c.clipMeans);
    const ratingStats = meanSeCi(c.allOverall);
    const crossStats = meanSeCi(c.crossVendorClipMeans);
    const abTotal = c.ab.wins + c.ab.losses + c.ab.ties;
    const abWinRatePct = abTotal ? round(((c.ab.wins + 0.5 * c.ab.ties) / abTotal) * 100, 2) : null;

    const bucketSummary = {};
    for (const [bkt, vals] of Object.entries(c.byBucket)) {
      bucketSummary[bkt] = {
        n: vals.mos.length,
        overallMosMean: meanSeCi(vals.mos).mean,
        pronunciationFidelityMean: meanSeCi(vals.pron).mean,
      };
    }
    const langSummary = {};
    for (const [lg, vals] of Object.entries(c.byLang)) {
      langSummary[lg] = { n: vals.length, overallMosMean: meanSeCi(vals).mean };
    }
    const perJudgeMos = {};
    for (const j of judges) {
      const st = meanSeCi(c.perJudgeOverall[j.id]);
      perJudgeMos[j.id] = { model: j.model, n: st.n, mean: st.mean, se: st.se };
    }

    return {
      channelId: c.channelId,
      channelLabel: c.channelLabel,
      channelVendor: c.channelVendor,
      vendorOverlapJudges: c.vendorOverlapJudges,
      clipsEvaluated: clipStats.n,
      judgeRatingsCount: ratingStats.n,
      overallMosMean: clipStats.mean,
      overallMosSe: clipStats.se,
      overallMosCi95: clipStats.ci95,
      overallMosMin: ratingStats.min,
      overallMosMax: ratingStats.max,
      crossVendorOnlyMosMean: crossStats.mean,
      crossVendorOnlyMosSe: crossStats.se,
      perJudgeMos,
      dimensions: {
        naturalnessMean: meanSeCi(c.naturalness).mean,
        prosodyMean: meanSeCi(c.prosody).mean,
        pronunciationFidelityMean: meanSeCi(c.pronunciationFidelity).mean,
        acousticCleanlinessMean: meanSeCi(c.acousticCleanliness).mean,
      },
      byBucket: bucketSummary,
      byLang: langSummary,
      defectCounts: c.defectCounts,
      pairwiseAb: {
        wins: c.ab.wins,
        losses: c.ab.losses,
        ties: c.ab.ties,
        total: abTotal,
        winRatePct: abWinRatePct,
        clearWins: c.ab.clearWins,
        clearLosses: c.ab.clearLosses,
        judgeAWins: c.ab.judgeAWins,
        judgeBWins: c.ab.judgeBWins,
        headToHead: c.ab.vs,
      },
      meanRoundTripAccuracyPct: c.rtAccuracies.length ? round(c.rtAccuracies.reduce((a, b) => a + b, 0) / c.rtAccuracies.length, 2) : null,
    };
  }).sort((a, b) => (b.overallMosMean || 0) - (a.overallMosMean || 0));

  // Inter-judge reliability
  const diffs = jaOverall.map((a, i) => a - jbOverall[i]);
  const absDiffs = diffs.map((d) => Math.abs(d));
  const mae = absDiffs.length ? round(absDiffs.reduce((a, b) => a + b, 0) / absDiffs.length, 3) : null;
  const meanBias = diffs.length ? round(diffs.reduce((a, b) => a + b, 0) / diffs.length, 3) : null;
  const within05Pct = absDiffs.length ? round((absDiffs.filter((d) => d <= 0.5).length / absDiffs.length) * 100, 2) : null;
  const within10Pct = absDiffs.length ? round((absDiffs.filter((d) => d <= 1.0).length / absDiffs.length) * 100, 2) : null;

  const perDimAgreement = {};
  for (const dim of Object.keys(jaDims)) {
    perDimAgreement[dim] = {
      spearmanRho: spearmanRho(jaDims[dim], jbDims[dim]),
      pearsonR: pearsonR(jaDims[dim], jbDims[dim]),
    };
  }

  // Correlation with Round-Trip ASR
  const chMosArr = channelSummaries.filter((c) => c.meanRoundTripAccuracyPct != null).map((c) => c.overallMosMean);
  const chRtArr = channelSummaries.filter((c) => c.meanRoundTripAccuracyPct != null).map((c) => c.meanRoundTripAccuracyPct);

  const failedClipDetails = clipResults
    .filter((r) => !r || !r.ok)
    .map((r) => ({
      judgeId: r.judgeId,
      blindId: r.blindId,
      channelId: (clipMetaByBlind[r.blindId] && clipMetaByBlind[r.blindId].channelId) || null,
      itemId: (clipMetaByBlind[r.blindId] && clipMetaByBlind[r.blindId].itemId) || null,
      error: r.stage1Error || r.stage2Error || 'unknown_error',
    }));

  return {
    schema: 'belliedmonkey.bm-bench-tts-ai-mos.v1',
    generatedOn: '2026-12-17',
    linear: 'BEL-394',
    provenance: 'self-measured',
    mosHumanReview: 0,
    aiAudioMosReview: perClipDetailed.filter((c) => c.overallMosMean != null).length,
    aiAudioMosPairedClips: jaOverall.length,
    aiAudioMosPairs: perPairDetailed.filter((p) => p.judges[judgeA.id] && p.judges[judgeB.id]).length,
    aiAudioMosProvenance: 'dual-blind-ai-audio-judge',
    freeCreditSpendUsd: 0,
    manifestSha256: manifest.manifestSha256,
    sealedMappingSha256,
    verifiedAgainstDiskKey,
    judgeFailures: failedClipDetails,
    protocol: {
      singleClipMethod: 'two-stage-reference-blind-acoustic-then-fidelity',
      pairwiseMethod: 'dual-audio-position-swapped-across-judges',
      loudnessNorm: manifest.loudnessNorm,
      scale: 'ITU-T P.800 1.0-5.0',
      defectTaxonomy: DEFECT_TAXONOMY,
      judgeSelectionSanityGate: 'Probed 9 multimodal audio candidates on known-defect clips (M4-07 chatbot hallucination, M4-08 Aura-2 English-accented garbled Mandarin, M4-28 Piper code-switch collapse, M4-37 clean Mandarin). Rejected 7 candidates for reference-text parroting, reasoning failure, broken ZH audio, or missing audio wiring; selected the 2 cross-vendor judges passing all acoustic & A/B swap checks.',
    },
    judges: judges.map((j) => ({
      id: j.id,
      label: j.label,
      model: j.model,
      vendorFamily: j.vendorFamily,
      route: j.route,
      pairOrder: j.pairOrder,
      vendorOverlapWithEvaluatedTtsChannels: [],
    })),
    vendorOverlapDisclosure: {
      totalEvaluatedChannels: channelSummaries.length,
      overlappingChannelCount: 0,
      crossVendorOnlyIdenticalToOverall: true,
      note: 'Both AI audio judges (Google Gemini 3.7 Flash & Xiaomi MiMo v2.6 Pro) belong to vendor families disjoint from all 6 evaluated TTS engines (Apple, sherpa-onnx/Piper, Alibaba/Qwen x2, Deepgram, OpenAI). Zero same-vendor cells exist.',
    },
    interJudgeReliability: {
      clipsPairedCount: jaOverall.length,
      overallMosSpearmanRho: spearmanRho(jaOverall, jbOverall),
      overallMosPearsonR: pearsonR(jaOverall, jbOverall),
      overallMosMae: mae,
      overallMosMeanBiasJudgeAMinusB: meanBias,
      within05Pct,
      within10Pct,
      byDimension: perDimAgreement,
      pairwiseCount: pairLabelsA.length,
      pairwiseExactAgreementPct: pairLabelsA.length ? round((pairExactAgree / pairLabelsA.length) * 100, 2) : null,
      pairwiseDecisiveCount: pairDecisiveCount,
      pairwiseDecisiveAgreementPct: pairDecisiveCount ? round((pairDecisiveAgree / pairDecisiveCount) * 100, 2) : null,
      pairwiseStrictDisagreementCount: pairStrictDisagree,
      pairwiseCohensKappa: cohensKappa(pairLabelsA, pairLabelsB),
      positionBiasCheck: {
        judgeAFirstPresentedWinPct: judgeADecisive ? round((judgeAFirstWins / judgeADecisive) * 100, 2) : null,
        judgeBFirstPresentedWinPct: judgeBDecisive ? round((judgeBFirstWins / judgeBDecisive) * 100, 2) : null,
      },
    },
    correlationWithRoundTripAsr: {
      clipLevelCount: clipMosForRt.length,
      clipOverallMosVsRtAccuracySpearmanRho: spearmanRho(clipMosForRt, clipRtAcc),
      clipOverallMosVsRtAccuracyPearsonR: pearsonR(clipMosForRt, clipRtAcc),
      clipPronunciationVsRtAccuracySpearmanRho: spearmanRho(clipPronForRt, clipRtAcc),
      channelLevelCount: chMosArr.length,
      channelOverallMosVsRtAccuracySpearmanRho: spearmanRho(chMosArr, chRtArr),
      channelOverallMosVsRtAccuracyPearsonR: pearsonR(chMosArr, chRtArr),
    },
    costLedgerUsd,
    channels: channelSummaries,
    clips: perClipDetailed,
    pairs: perPairDetailed,
    limitations: [
      'mosHumanReview=0: AI audio judges (Google Gemini 3.7 Flash & Xiaomi MiMo v2.6 Pro) are multimodal neural evaluators, NOT human listeners. Their MOS scores are explicitly separated under aiAudioMos (aiAudioMosProvenance="dual-blind-ai-audio-judge") and never substituted for human perceptual listening.',
      'Although the two-stage reference-blind protocol eliminates reference-text prior contamination in Stage 1, multimodal LLM audio encoders can still differ from native human ears on subtle timbre pleasantness, micro-pauses, and emotional naturalness.',
      'The blind kit contains 44 stratified clips (5–8 clips per engine across 4 buckets; QwenCloud Global has 5 clips because 11/24 syntheses failed HTTP 400 in Wave 1), so per-bucket sub-scores have small n (1–3 clips) and wide confidence intervals.',
      'Pairwise A/B win rates reflect the 36 balanced cross-engine matchups in tts-mos-blind-manifest.json (not all C(6,2) × 8 pairs), with Judge A and Judge B seeing opposite presentation orders to cancel position bias.',
    ],
  };
}

// ── Main Runner ───────────────────────────────────────────────────────────

async function runAiAudioMos({
  rootDir = ROOT,
  manifestPath = DEFAULT_MANIFEST_PATH,
  v2Path = DEFAULT_V2_PATH,
  kitDir = null,
  cacheDir = null,
  outPath = null,
  dryRun = false,
  updateV2 = false,
  capUsd = DEFAULT_CAP_USD,
  concurrency = 3,
} = {}) {
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  if (manifest.schema !== 'belliedmonkey.bm-bench-tts-mos-manifest.v1') {
    throw new Error(`Invalid manifest schema: ${manifest.schema}`);
  }

  if (dryRun) {
    // Verify free-credit guard works on every judge config
    for (const j of JUDGES) {
      assertByokOnly('sk-byok-dummy-test-key', j.keySlot, j.url, 'openrouter');
    }
    const sealedFromManifest = JSON.parse(Buffer.from(manifest.sealedMapBase64, 'base64').toString('utf8'));
    const recomputedSha = sha256(JSON.stringify({ clips: sealedFromManifest.clips, pairs: sealedFromManifest.pairs }));
    return {
      dryRun: true,
      freeCreditSpendUsd: 0,
      mosHumanReview: 0,
      aiAudioMosProvenance: 'dual-blind-ai-audio-judge',
      manifestSha256: manifest.manifestSha256,
      sealedMappingSha256Verified: recomputedSha === manifest.sealedMappingSha256,
      clipCount: manifest.clipCount,
      pairCount: manifest.pairCount,
      judges: JUDGES.map((j) => ({
        id: j.id,
        model: j.model,
        vendorFamily: j.vendorFamily,
        keySlot: j.keySlot,
        pairOrder: j.pairOrder,
      })),
      plannedCalls: {
        singleClipStage1Audio: manifest.clipCount * JUDGES.length,
        singleClipStage2Reconcile: manifest.clipCount * JUDGES.length,
        pairwiseDualAudio: manifest.pairCount * JUDGES.length,
        totalApiCalls: (manifest.clipCount * 2 + manifest.pairCount) * JUDGES.length,
      },
      capUsd,
    };
  }

  if (!kitDir || !fs.existsSync(kitDir)) {
    throw new Error(`--kit-dir is required and must exist (got: ${kitDir})`);
  }

  // Verify all 44 MP3 clips exist BEFORE spending a cent (without unsealing key-sealed.json yet!)
  for (const clip of manifest.clips) {
    const abs = path.join(kitDir, clip.audioRelPath);
    if (!fs.existsSync(abs)) throw new Error(`Missing blind audio clip: ${abs}`);
  }

  const keys = Byok.loadKeysFromDisk(rootDir);
  const resolvedCache = cacheDir || path.join(rootDir, '.local', 'bm-bench-tts-ai-mos-cache');
  fs.mkdirSync(resolvedCache, { recursive: true });

  const budgetState = { liveUsd: 0, cachedUsd: 0, capUsd };
  const budgetTracker = {
    addLive(usd) { budgetState.liveUsd += Number(usd || 0); },
    addCached(usd) { budgetState.cachedUsd += Number(usd || 0); },
    total() { return budgetState.liveUsd + budgetState.cachedUsd; },
    assertUnderCap(label) {
      const cumulative = budgetState.liveUsd + budgetState.cachedUsd;
      if (cumulative >= capUsd) {
        throw new Error(`BUDGET_CAP_EXCEEDED: cumulative spend $${cumulative.toFixed(6)} (live=$${budgetState.liveUsd.toFixed(6)} + cached=$${budgetState.cachedUsd.toFixed(6)}) >= cap $${capUsd} before ${label}`);
      }
    },
  };

  // Build tasks (strictly blind — NO key-sealed.json read yet!)
  const clipTasks = [];
  for (const j of JUDGES) {
    const apiKey = keys[j.keySlot];
    if (!apiKey) throw new Error(`Missing BYOK key slot: ${j.keySlot}`);
    assertByokOnly(apiKey, j.keySlot, j.url, 'openrouter');
    for (const clip of manifest.clips) {
      clipTasks.push({ judge: j, clip, apiKey });
    }
  }

  const clipResults = await Byok.runPool(clipTasks, concurrency, async (t, idx) => {
    const res = await evaluateClipWithJudge(
      t.judge,
      t.clip,
      path.join(kitDir, t.clip.audioRelPath),
      t.apiKey,
      resolvedCache,
      budgetTracker
    );
    if ((idx + 1) % 11 === 0 || idx + 1 === clipTasks.length) {
      console.error(`[clips] ${idx + 1}/${clipTasks.length} · live=$${budgetState.liveUsd.toFixed(5)} cached=$${budgetState.cachedUsd.toFixed(5)}`);
    }
    return res;
  });

  const pairTasks = [];
  for (const j of JUDGES) {
    const apiKey = keys[j.keySlot];
    assertByokOnly(apiKey, j.keySlot, j.url, 'openrouter');
    for (const pair of manifest.pairs) {
      pairTasks.push({ judge: j, pair, apiKey });
    }
  }

  const pairResults = await Byok.runPool(pairTasks, concurrency, async (t, idx) => {
    const res = await evaluatePairWithJudge(
      t.judge,
      t.pair,
      kitDir,
      t.apiKey,
      resolvedCache,
      budgetTracker
    );
    if ((idx + 1) % 12 === 0 || idx + 1 === pairTasks.length) {
      console.error(`[pairs] ${idx + 1}/${pairTasks.length} · live=$${budgetState.liveUsd.toFixed(5)} cached=$${budgetState.cachedUsd.toFixed(5)}`);
    }
    return res;
  });

  const failedClips = clipResults.filter((r) => !r || !r.ok);
  const failedPairs = pairResults.filter((r) => !r || !r.ok);
  if (failedClips.length || failedPairs.length) {
    console.error(`WARNING: failedClips=${failedClips.length}, failedPairs=${failedPairs.length}`);
    for (const f of [...failedClips, ...failedPairs].slice(0, 10)) {
      console.error('  FAIL:', JSON.stringify(f));
    }
  }

  // ONLY NOW unseal key-sealed.json and verify SHA-256!
  const { sealed, sealedMappingSha256, verifiedAgainstDiskKey } = verifyAndLoadSealedKey(manifest, kitDir);
  const v2Result = fs.existsSync(v2Path) ? JSON.parse(fs.readFileSync(v2Path, 'utf8')) : null;

  const perJudgeCost = {};
  for (const j of JUDGES) {
    const cCost = clipResults.filter((r) => r && r.judgeId === j.id).reduce((a, b) => a + (b.costUsd || 0), 0);
    const pCost = pairResults.filter((r) => r && r.judgeId === j.id).reduce((a, b) => a + (b.costUsd || 0), 0);
    perJudgeCost[j.id] = {
      model: j.model,
      clipsUsd: round(cCost, 6),
      pairsUsd: round(pCost, 6),
      totalUsd: round(cCost + pCost, 6),
    };
  }
  const totalRunUsd = round(Object.values(perJudgeCost).reduce((a, b) => a + b.totalUsd, 0), 6);
  const costLedgerUsd = {
    perJudge: perJudgeCost,
    clipsUsd: round(clipResults.reduce((a, b) => a + ((b && b.costUsd) || 0), 0), 6),
    pairsUsd: round(pairResults.reduce((a, b) => a + ((b && b.costUsd) || 0), 0), 6),
    totalUsd: totalRunUsd,
    capUsd,
    freeCreditUsd: 0,
  };

  const summary = aggregateAiMosResults({
    manifest,
    sealed,
    sealedMappingSha256,
    verifiedAgainstDiskKey,
    judges: JUDGES,
    clipResults,
    pairResults,
    v2Result,
    costLedgerUsd,
  });

  if (outPath) {
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, JSON.stringify(summary, null, 2) + '\n', 'utf8');
  }

  if (updateV2 && v2Result) {
    const mergedV2 = mergeAiMosIntoV2Ledger(v2Result, summary);
    fs.writeFileSync(v2Path, JSON.stringify(mergedV2, null, 2) + '\n', 'utf8');
  }

  return summary;
}

function mergeAiMosIntoV2Ledger(v2Result, aiMosSummary) {
  const out = JSON.parse(JSON.stringify(v2Result));
  // IRON HONESTY INVARIANT: AI audio judges NEVER increment mosHumanReview!
  out.mosHumanReview = 0;
  out.aiAudioMosReview = aiMosSummary.aiAudioMosReview;
  out.aiAudioMosPairs = aiMosSummary.aiAudioMosPairs;
  out.aiAudioMosProvenance = aiMosSummary.aiAudioMosProvenance;
  out.aiAudioMos = {
    schema: aiMosSummary.schema,
    generatedOn: aiMosSummary.generatedOn,
    mosHumanReview: 0,
    aiAudioMosReview: aiMosSummary.aiAudioMosReview,
    aiAudioMosPairedClips: aiMosSummary.aiAudioMosPairedClips,
    aiAudioMosPairs: aiMosSummary.aiAudioMosPairs,
    aiAudioMosProvenance: aiMosSummary.aiAudioMosProvenance,
    manifestSha256: aiMosSummary.manifestSha256,
    sealedMappingSha256: aiMosSummary.sealedMappingSha256,
    judgeFailures: aiMosSummary.judgeFailures,
    protocol: aiMosSummary.protocol,
    judges: aiMosSummary.judges,
    vendorOverlapDisclosure: aiMosSummary.vendorOverlapDisclosure,
    interJudgeReliability: aiMosSummary.interJudgeReliability,
    correlationWithRoundTripAsr: aiMosSummary.correlationWithRoundTripAsr,
    costLedgerUsd: aiMosSummary.costLedgerUsd,
    archiveRef: 'docs/qa/experiments/bm-bench-m4-ai-mos-20261217/REPORT.md',
    channels: aiMosSummary.channels,
  };

  const chMap = new Map(aiMosSummary.channels.map((c) => [c.channelId, c]));
  for (const ch of (out.channels || [])) {
    const m = chMap.get(ch.id);
    if (m) {
      ch.aiAudioMos = {
        provenance: aiMosSummary.aiAudioMosProvenance,
        mosHumanReview: 0,
        clipsEvaluated: m.clipsEvaluated,
        overallMosMean: m.overallMosMean,
        overallMosSe: m.overallMosSe,
        overallMosCi95: m.overallMosCi95,
        crossVendorOnlyMosMean: m.crossVendorOnlyMosMean,
        dimensions: m.dimensions,
        byBucket: m.byBucket,
        defectCounts: m.defectCounts,
        pairwiseAb: {
          wins: m.pairwiseAb.wins,
          losses: m.pairwiseAb.losses,
          ties: m.pairwiseAb.ties,
          total: m.pairwiseAb.total,
          winRatePct: m.pairwiseAb.winRatePct,
        },
      };
    }
  }
  const aiMosLimitation = 'aiAudioMosProvenance="dual-blind-ai-audio-judge" (mosHumanReview=0): 44 blinded clips & 36 position-swapped A/B pairs were evaluated by two cross-vendor multimodal audio LLMs (google/gemini-3.7-flash + xiaomi/mimo-v2.6-pro, 0/6 TTS vendor overlap; 5/44 Gemini Stage-1 clips hit false-positive SAFETY/empty refusals at $0 and used Judge B alone). AI audio judges are NOT human listeners.';
  if (Array.isArray(out.limitations) && !out.limitations.some((s) => String(s).includes('dual-blind-ai-audio-judge'))) {
    out.limitations.push(aiMosLimitation);
  }
  return out;
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const dryRun = args.includes('--dry-run');
  const doRun = args.includes('--run');
  const updateV2 = args.includes('--update-v2');
  const kitArg = args.find((a) => a.startsWith('--kit-dir='));
  const capArg = args.find((a) => a.startsWith('--cap='));
  const outArg = args.find((a) => a.startsWith('--out='));
  const cacheArg = args.find((a) => a.startsWith('--cache-dir='));
  const concArg = args.find((a) => a.startsWith('--concurrency='));

  if (!dryRun && !doRun) {
    console.error('Usage: node eval/bench/runners/tts-ai-mos.js --dry-run | --run --kit-dir=<dir> [--cap=0.25] [--out=<path>] [--update-v2]');
    process.exit(1);
  }

  runAiAudioMos({
    dryRun,
    updateV2,
    kitDir: kitArg ? kitArg.slice('--kit-dir='.length) : null,
    capUsd: capArg ? Number(capArg.slice('--cap='.length)) : DEFAULT_CAP_USD,
    outPath: outArg ? outArg.slice('--out='.length) : path.join(DEFAULT_ARCHIVE_DIR, 'ai-mos-results.json'),
    cacheDir: cacheArg ? cacheArg.slice('--cache-dir='.length) : null,
    concurrency: concArg ? Number(concArg.slice('--concurrency='.length)) : 3,
  }).then((res) => {
    if (dryRun) {
      console.log('BM-Model M4 AI-Audio MOS dry-run OK:', JSON.stringify(res, null, 2));
      return;
    }
    console.log(`BM-Model M4 Dual Blind AI-Audio MOS COMPLETE · clips=${res.aiAudioMosReview} pairs=${res.aiAudioMosPairs} · mosHumanReview=${res.mosHumanReview} · cost=$${res.costLedgerUsd.totalUsd} ($0 free credit)`);
    console.log(`Inter-Judge: Spearman rho=${res.interJudgeReliability.overallMosSpearmanRho} Pearson r=${res.interJudgeReliability.overallMosPearsonR} MAE=${res.interJudgeReliability.overallMosMae} within±0.5=${res.interJudgeReliability.within05Pct}% A/B-agree=${res.interJudgeReliability.pairwiseExactAgreementPct}% (decisive=${res.interJudgeReliability.pairwiseDecisiveAgreementPct}%, kappa=${res.interJudgeReliability.pairwiseCohensKappa})`);
    console.log(`RT-ASR Corr: clip Spearman rho=${res.correlationWithRoundTripAsr.clipOverallMosVsRtAccuracySpearmanRho} (n=${res.correlationWithRoundTripAsr.clipLevelCount}) · channel Spearman rho=${res.correlationWithRoundTripAsr.channelOverallMosVsRtAccuracySpearmanRho}`);
    for (const c of res.channels) {
      console.log(`  - ${c.channelId}: AI-MOS=${c.overallMosMean}±${c.overallMosSe} (n=${c.clipsEvaluated}, crossVendor=${c.crossVendorOnlyMosMean}) | Nat=${c.dimensions.naturalnessMean} Pro=${c.dimensions.prosodyMean} Pron=${c.dimensions.pronunciationFidelityMean} Cln=${c.dimensions.acousticCleanlinessMean} | A/B=${c.pairwiseAb.winRatePct}% (${c.pairwiseAb.wins}W-${c.pairwiseAb.losses}L-${c.pairwiseAb.ties}T)`);
    }
  }).catch((err) => {
    console.error(err && err.stack ? err.stack : err);
    process.exit(1);
  });
}

module.exports = {
  ROOT,
  DEFAULT_MANIFEST_PATH,
  DEFAULT_V2_PATH,
  DEFAULT_CHART_PATH,
  DEFAULT_ARCHIVE_DIR,
  DEFECT_TAXONOMY,
  CHANNEL_VENDORS,
  JUDGES,
  assertByokOnly,
  meanSeCi,
  pearsonR,
  spearmanRho,
  cohensKappa,
  extractJsonObject,
  normalizeDefects,
  verifyAndLoadSealedKey,
  aggregateAiMosResults,
  mergeAiMosIntoV2Ledger,
  runAiAudioMos,
};
