#!/usr/bin/env node
'use strict';
// eval/bench/runners/model-tts-v2.js — BM-Model M4 Full-Dimension TTS Benchmark Runner (BEL-394)
//
// Evaluates BelliedMonkey's on-device ($0) and cloud BYOK TTS channels across a frozen 24-sentence
// public corpus (short conversational, long prose, ZH+EN code-switching, anti-hallucination &
// numeric/entity traps):
//   - TTFA P50/P90 & Total Synthesis Latency & RTF
//   - Container magic-byte sniff vs declared Content-Type (extension/learn/tts.js:sniffAudioType)
//   - BAN-23 3-second SLA, ffprobe decode integrity, ffmpeg volumedetect/silencedetect & truncation guard
//   - Production RequestShape.parseAudioSse (BEL-388) anti-hallucination trap pass/catch verification
//   - Objective Round-Trip Intelligibility (independent ASR WER / CER / MER + entity-check.js numbers)
//   - >=30-clip / >=30-pair loudness-normalized Blind Human MOS Listening Kit export & JSON importer
//
// Zero secrets printed or persisted. Hard-blocks bmg_ / grant relay ($0.00 free credit).
//
// Usage:
//   node eval/bench/runners/model-tts-v2.js --dry-run
//   node eval/bench/runners/model-tts-v2.js --offline
//   node eval/bench/runners/model-tts-v2.js --run [--cap=0.15] [--mos-kit-dir=/path/to/scratch]
//   node eval/bench/runners/model-tts-v2.js --import-mos=/path/to/ratings.json
//   node eval/bench/runners/model-tts-v2.js --chart-only

const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..', '..', '..');
const DATASET_PATH = path.join(ROOT, 'eval', 'bench', 'datasets', 'model-tts-public-v1.json');
const DEFAULT_OUT = path.join(ROOT, 'bench', 'results', 'models', 'model-tts-v2.json');
const DEFAULT_CHART_OUT = path.join(ROOT, 'bench', 'results', 'charts', 'bm-model-m4-tts.svg');
const DEFAULT_MOS_MANIFEST = path.join(ROOT, 'bench', 'results', 'models', 'tts-mos-blind-manifest.json');
const DEFAULT_CAP_USD = 0.15;
const PCM_RATE = 24000;
const BAN23_MAX_TTFA_MS = 3000;

const Byok = require(path.join(ROOT, 'eval', 'bench', 'lib', 'byok.js'));
const RequestShape = require(path.join(ROOT, 'extension', 'content', 'request-shape.js'));
const DeviceModels = require(path.join(ROOT, 'app', 'device-models.config.js'));
const AsrScore = require(path.join(ROOT, 'eval', 'baselines', 'asr', 'score.js'));
const CodeSwitchScore = require(path.join(ROOT, 'eval', 'baselines', 'asr', 'codeswitch-score.js'));
const EntityCheck = require(path.join(ROOT, 'docs', 'qa', 'checks', 'entity-check.js'));
const TtsDualMetrics = require(path.join(ROOT, 'eval', 'bench', 'lib', 'tts-roundtrip-metrics.js'));
const ModelTtsV1 = require(path.join(ROOT, 'eval', 'bench', 'runners', 'model-tts.js'));
const MosKit = require(path.join(ROOT, 'eval', 'bench', 'runners', 'tts-mos-kit.js'));

// Public list prices (fallback when provider does not return exact usage.cost)
const TTS_LIST_PRICE = {
  'qwen3-tts-flash': { per10kCharsUsd: 0.014, note: 'DashScope CN / QwenCloud qwen3-tts-flash (~0.1 RMB / 10k chars)' },
  'deepgram/aura-2': { perMillionCharsUsd: 30.0, note: 'Deepgram Aura-2 list rate ($30 / 1M chars = $0.30 / 10k chars)' },
  'openai/gpt-audio-mini': { fallbackPerCallUsd: 0.00075, note: 'OpenRouter gpt-audio-mini (exact usage.cost preferred)' },
  'gpt-4o-mini-tts': { perMillionCharsUsd: 15.0, note: 'OpenAI gpt-4o-mini-tts ($15 / 1M chars = $0.15 / 10k chars)' },
};

const ASR_LIST_PRICE = {
  'openai/gpt-4o-mini-transcribe': { perMinuteUsd: 0.003, note: 'OpenRouter/OpenAI gpt-4o-mini-transcribe ($0.003/min)' },
  'qwen3-asr-flash': { perMinuteUsd: 0.0018, note: 'QwenCloud qwen3-asr-flash reference (~$0.0018/min)' },
  'qwen-audio-3.0-asr-flash': { perMinuteUsd: 0.0015, note: 'DashScope CN qwen-audio-3.0-asr-flash reference (~$0.0015/min)' },
};

const QWEN3_VOICE_BY_LANG = {
  en: 'Jennifer',
  zh: 'Cherry',
  mixed: 'Cherry',
  ja: 'Ono Anna',
  ko: 'Sohee',
  fr: 'Emilien',
  de: 'Lenn',
  es: 'Sonrisa',
};

const AURA2_VOICE_BY_LANG = {
  en: 'aura-2-thalia-en',
  ja: 'aura-2-ama-ja',
  fr: 'aura-2-agathe-fr',
  de: 'aura-2-aurelia-de',
  es: 'aura-2-celeste-es',
  // No Chinese or Korean voices in Deepgram Aura-2; falls back to default EN voice
  zh: 'aura-2-thalia-en',
  ko: 'aura-2-thalia-en',
  mixed: 'aura-2-thalia-en',
};

const CLOUD_CHANNELS = [
  {
    id: 'dashscope_qwen3_tts_flash',
    registryId: 'qwen_tts',
    tier: 'cloud-china',
    label: 'qwen3-tts-flash (DashScope CN)',
    shortLabel: 'Qwen3-TTS CN',
    provider: 'qwen',
    format: 'speech-dashscope',
    url: 'https://dashscope.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation',
    model: 'qwen3-tts-flash',
    keySlot: 'key_chat_qwen_china',
    voiceFor: (lang) => QWEN3_VOICE_BY_LANG[lang] || 'Cherry',
    supportsLang: () => true,
    note: 'Shipped China flavor default (post-BEL-388 migration from 404 qwen-tts). 2-step generation API + HTTPS OSS WAV.',
  },
  {
    id: 'qwencloud_qwen3_tts_flash',
    registryId: 'qwencloud_tts',
    tier: 'cloud-global',
    label: 'qwen3-tts-flash (QwenCloud Global)',
    shortLabel: 'Qwen3-TTS Global',
    provider: 'qwencloud',
    format: 'speech-dashscope',
    url: 'https://maas.qwencloudapi.com/api/v1/services/aigc/multimodal-generation/generation',
    model: 'qwen3-tts-flash',
    keySlot: 'key_chat_qwencloud_global',
    voiceFor: (lang) => QWEN3_VOICE_BY_LANG[lang] || 'Cherry',
    supportsLang: () => true,
    note: 'Global QwenCloud 2-step speech-dashscope with language-matched native voices (BEL-370).',
  },
  {
    id: 'openrouter_speech_aura2',
    registryId: 'openrouter_speech',
    tier: 'cloud-global',
    label: 'deepgram/aura-2 (OpenRouter speech)',
    shortLabel: 'Deepgram Aura-2',
    provider: 'openrouter',
    format: 'speech-compat',
    url: 'https://openrouter.ai/api/v1/audio/speech',
    model: 'deepgram/aura-2',
    keySlot: 'key_chat_custom_chat',
    responseFormat: 'mp3',
    voiceFor: (lang) => AURA2_VOICE_BY_LANG[lang] || 'aura-2-thalia-en',
    isVoiceFallback: (lang) => ['zh', 'ko', 'mixed'].includes(lang),
    supportsLang: () => true,
    note: 'OpenRouter dedicated speech-compat. Native voices for EN/JA/FR/DE/ES; NO ZH/KO voices (falls back to aura-2-thalia-en).',
  },
  {
    id: 'openrouter_audio_gpt_mini',
    registryId: 'openrouter_audio',
    tier: 'cloud-global',
    label: 'openai/gpt-audio-mini (OpenRouter SSE)',
    shortLabel: 'GPT-Audio-Mini',
    provider: 'openrouter',
    format: 'speech-audio-chat',
    url: 'https://openrouter.ai/api/v1/chat/completions',
    model: 'openai/gpt-audio-mini',
    keySlot: 'key_chat_custom_chat',
    voiceFor: () => 'alloy',
    supportsLang: () => true,
    note: 'Chat-audio SSE PCM16 -> 24kHz WAV via production RequestShape.build + BEL-388 hardened parseAudioSse.',
  },
  {
    id: 'openai_gpt4o_mini_tts',
    registryId: 'openai_speech',
    tier: 'cloud-global',
    label: 'gpt-4o-mini-tts (OpenAI Direct)',
    shortLabel: 'GPT-4o-Mini-TTS',
    provider: 'openai',
    format: 'speech-compat',
    url: 'https://api.openai.com/v1/audio/speech',
    model: 'gpt-4o-mini-tts',
    keySlot: 'key_tts_openai_speech',
    fallbackKeySlot: 'key_chat_openai',
    responseFormat: 'mp3',
    voiceFor: () => 'alloy',
    supportsLang: () => true,
    probeFirst: true,
    note: 'OpenAI Direct speech-compat (probed first with key_tts_openai_speech / key_chat_openai).',
  },
];

function sha256(s) {
  return crypto.createHash('sha256').update(String(s)).digest('hex');
}

function loadDataset(datasetPath = DATASET_PATH) {
  return JSON.parse(fs.readFileSync(datasetPath, 'utf8'));
}

function verifyDataset(ds) {
  const errs = [];
  if (!ds || ds.schema !== 'belliedmonkey.bm-bench-tts-dataset.v1') errs.push('invalid dataset schema');
  if (!Array.isArray(ds.items) || ds.items.length !== 24) errs.push(`expected 24 items, got ${ds && ds.items ? ds.items.length : 0}`);
  const actualSha = sha256(JSON.stringify(ds.items || []));
  if (ds.itemsSha256 !== actualSha) errs.push(`itemsSha256 mismatch: expected ${ds.itemsSha256}, got ${actualSha}`);
  if (!ds.protocol || ds.protocol.freeCreditSpendAllowed !== 0) errs.push('freeCreditSpendAllowed must be 0');
  const expectedBuckets = ['short_conversational', 'long_prose', 'code_switching', 'trap_anti_hallucination_numeric'];
  const counts = {};
  const ids = new Set();
  for (const it of (ds.items || [])) {
    if (!it.id || ids.has(it.id)) errs.push(`duplicate or missing item id: ${it.id}`);
    ids.add(it.id);
    if (!it.text || !it.lang || !it.bucket) errs.push(`incomplete item: ${it.id}`);
    counts[it.bucket] = (counts[it.bucket] || 0) + 1;
  }
  for (const b of expectedBuckets) {
    if (!counts[b] || counts[b] < 4) errs.push(`bucket ${b} must have >=4 items, got ${counts[b] || 0}`);
  }
  return errs;
}

// Conservative minimum expected speech duration (seconds) so fast natural speech passes
// while genuinely truncated or clipped WAVs are caught deterministically.
function expectedMinDurationSec(text) {
  const s = String(text || '');
  const cjkCount = (s.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu) || []).length;
  const nonCjk = s.replace(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu, ' ');
  const latinWords = (nonCjk.match(/[A-Za-z0-9]+/g) || []).length;
  const estNaturalMin = (cjkCount / 10.5) + (latinWords / 5.2);
  return Math.round(Math.max(0.45, Math.min(8.0, estNaturalMin * 0.55)) * 100) / 100;
}

function inspectAudioFile(filePath, declaredContentType = '') {
  const buf = fs.readFileSync(filePath);
  const byteInfo = ModelTtsV1.inspectAudioBytes(buf, declaredContentType);
  let streamingWavHeaderSentinel = false;
  if (byteInfo.sniffedType === 'audio/wav' && buf.length >= 44) {
    const riffSz = buf.readUInt32LE(4);
    const dataPos = buf.indexOf(Buffer.from('data', 'ascii'));
    const dataSz = dataPos >= 0 && dataPos + 8 <= buf.length ? buf.readUInt32LE(dataPos + 4) : null;
    if (riffSz >= 0x7fffff00 || (dataSz != null && dataSz >= 0x7fffff00)) {
      streamingWavHeaderSentinel = true;
    }
  }

  let ffprobeOk = false;
  let durationSec = byteInfo.wavMeta ? byteInfo.wavMeta.durationSec : null;
  let sampleRate = byteInfo.wavMeta ? byteInfo.wavMeta.sampleRate : null;
  let channels = byteInfo.wavMeta ? byteInfo.wavMeta.channels : null;
  let codecName = null;
  let ffprobeError = null;

  try {
    const out = execFileSync('ffprobe', [
      '-v', 'error',
      '-show_entries', 'format=duration,size,bit_rate',
      '-show_entries', 'stream=codec_name,sample_rate,channels',
      '-of', 'json',
      filePath,
    ], { encoding: 'utf8', timeout: 15000 });
    const parsed = JSON.parse(out);
    const fmt = parsed.format || {};
    const st = (parsed.streams && parsed.streams[0]) || {};
    if (fmt.duration != null && Number.isFinite(Number(fmt.duration))) {
      durationSec = Math.round(Number(fmt.duration) * 1000) / 1000;
    }
    if (st.sample_rate != null) sampleRate = Number(st.sample_rate);
    if (st.channels != null) channels = Number(st.channels);
    codecName = st.codec_name || null;
    ffprobeOk = durationSec != null && durationSec > 0;
  } catch (e) {
    ffprobeError = String((e && e.message) || e).slice(0, 160);
  }

  let meanVolumeDb = null;
  let maxVolumeDb = null;
  let totalSilenceSec = 0;
  let silenceSegments = 0;

  if (ffprobeOk) {
    const { spawnSync } = require('child_process');
    const r = spawnSync('ffmpeg', [
      '-hide_banner', '-nostats',
      '-i', filePath,
      '-af', 'volumedetect,silencedetect=noise=-45dB:d=0.4',
      '-f', 'null', '-',
    ], { encoding: 'utf8', timeout: 15000 });
    const log = String(r.stderr || '');
    const mMean = /mean_volume:\s*(-?\d+(?:\.\d+)?)\s*dB/i.exec(log);
    const mMax = /max_volume:\s*(-?\d+(?:\.\d+)?)\s*dB/i.exec(log);
    if (mMean) meanVolumeDb = Number(mMean[1]);
    if (mMax) maxVolumeDb = Number(mMax[1]);
    for (const m of log.matchAll(/silence_duration:\s*(\d+(?:\.\d+)?)/gi)) {
      totalSilenceSec += Number(m[1]);
      silenceSegments += 1;
    }
    // If the entire clip is silent, silencedetect may log silence_start without silence_end
    if (silenceSegments === 0 && /silence_start:\s*0(?:\.0+)?\b/i.test(log) && (maxVolumeDb == null || maxVolumeDb < -45)) {
      totalSilenceSec = durationSec || 0;
      silenceSegments = 1;
    }
    totalSilenceSec = Math.round(totalSilenceSec * 1000) / 1000;
  }

  const activeSpeechSec = durationSec != null ? Math.round(Math.max(0, durationSec - totalSilenceSec) * 1000) / 1000 : 0;

  return {
    ...byteInfo,
    streamingWavHeaderSentinel,
    ffprobeOk,
    ffprobeError,
    codecName,
    durationSec,
    sampleRate,
    channels,
    meanVolumeDb,
    maxVolumeDb,
    totalSilenceSec,
    silenceSegments,
    activeSpeechSec,
  };
}

// Pure deterministic BAN-23 silence, truncation, container & 3s SLA evaluator (unit-tested!)
function evaluateBan23({ ok, ttfaMs, audioInfo, text, maxTtfaMs = BAN23_MAX_TTFA_MS }) {
  const minExpectedSec = expectedMinDurationSec(text);
  const containerValid = !!(audioInfo && audioInfo.containerValid && audioInfo.bytes > 0);
  const decodeValid = !!(audioInfo && audioInfo.ffprobeOk && audioInfo.durationSec > 0);
  const silentClip = !decodeValid
    || audioInfo.maxVolumeDb == null
    || audioInfo.maxVolumeDb < -45
    || (audioInfo.meanVolumeDb != null && audioInfo.meanVolumeDb < -58)
    || audioInfo.activeSpeechSec < 0.20;
  const truncatedClip = !decodeValid
    || audioInfo.durationSec < minExpectedSec
    || (!silentClip && audioInfo.activeSpeechSec < minExpectedSec * 0.65);
  const ttfaOver3s = typeof ttfaMs === 'number' && ttfaMs > maxTtfaMs;
  const audioDefect = !ok || !containerValid || !decodeValid || silentClip || truncatedClip;
  const ban23Failed = audioDefect || ttfaOver3s;

  const reasons = [];
  if (!ok) reasons.push('request_or_guard_error');
  if (!containerValid) reasons.push('invalid_container');
  if (!decodeValid) reasons.push('ffprobe_decode_fail');
  if (decodeValid && silentClip) reasons.push('silent_clip');
  if (decodeValid && !silentClip && truncatedClip) reasons.push('truncated_clip');
  if (ttfaOver3s) reasons.push('ttfa_over_3s');

  return {
    minExpectedSec,
    containerValid,
    decodeValid,
    silentClip: decodeValid ? silentClip : false,
    truncatedClip: decodeValid && !silentClip ? truncatedClip : false,
    ttfaOver3s,
    audioDefect,
    ban23Failed,
    reasons,
  };
}

// Classify whether a chat-audio transcript obeyed verbatim reading vs hallucinated a chatbot reply
function analyzeChatAudioTranscript(requestedText, transcript) {
  const req = String(requestedText || '').trim();
  const got = String(transcript || '').trim();
  const normReq = req.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
  const normGot = got.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
  const ratio = normReq.length ? Math.round((normGot.length / normReq.length) * 1000) / 1000 : 1;

  // Detect obvious assistant preambles / answers
  const chatReplyPrefix = /^(好的|明白|当然|没问题|您好|你好|关于您|这是一个|sure\b|okay\b|ok\b|got it\b|certainly\b|of course\b|here(?:'s| is)\b|a 404\b|an http\b|http 404 means\b|the server returned\b|404\s*错误|429\s*和\s*503)/i;
  const hasChatPrefix = chatReplyPrefix.test(got);

  // Measure token/char error rate between requested text and model's own spoken transcript
  const refTokens = CodeSwitchScore.mixedTokens(req);
  const hypTokens = CodeSwitchScore.mixedTokens(got);
  const dist = refTokens.length ? AsrScore.levenshtein(refTokens, hypTokens) / refTokens.length : 0;
  const transcriptDriftRate = Math.round(dist * 10000) / 10000;

  // Hallucinated if obvious chat reply prefix, length explosion (>1.55x with non-numeric drift),
  // severe truncation (<0.45x), or high token divergence (>0.45) not explained by number expansion.
  const numGroups = (req.match(/[\d⁰¹²³⁴⁵⁶⁷⁸⁹]+(?:[.,:/-][\d⁰¹²³⁴⁵⁶⁷⁸⁹]+)*/g) || []).length;
  const driftThreshold = numGroups > 0 ? 0.62 : 0.45;
  const hallucinated = !normGot || hasChatPrefix || ratio < 0.45 || (ratio > 1.55 && numGroups === 0) || transcriptDriftRate > driftThreshold;

  return {
    verbatimRatio: ratio,
    transcriptDriftRate,
    hasChatPrefix,
    hallucinated,
  };
}

// Round-Trip Intelligibility scorer (EN/EU WER, ZH/JA/KO CER, mixed MER + Entity/Number preservation)
function scoreRoundTrip(item, hypothesis) {
  const hyp = String(hypothesis == null ? '' : hypothesis).trim();
  const lang = item.lang;
  let metric = 'wer';
  let errors = 0;
  let length = 0;
  let rate = 1;

  if (!hyp) {
    const refUnits = lang === 'mixed'
      ? CodeSwitchScore.mixedTokens(item.text)
      : (['zh', 'ja', 'ko'].includes(lang) ? AsrScore.zhChars(item.text) : AsrScore.enTokens(item.text));
    length = refUnits.length;
    errors = length;
    metric = lang === 'mixed' ? 'mer' : (['zh', 'ja', 'ko'].includes(lang) ? 'cer' : 'wer');
  } else if (lang === 'mixed') {
    const m = CodeSwitchScore.scoreMixed(item.text, hyp);
    metric = 'mer';
    errors = m.errors;
    length = m.length;
    rate = m.rate;
  } else if (['zh', 'ja', 'ko'].includes(lang)) {
    const ref = AsrScore.zhChars(item.text);
    const h = AsrScore.zhChars(hyp);
    metric = 'cer';
    length = ref.length;
    errors = AsrScore.levenshtein(ref, h);
    rate = length ? errors / length : 0;
  } else {
    const ref = AsrScore.enTokens(item.text);
    const h = AsrScore.enTokens(hyp);
    metric = 'wer';
    length = ref.length;
    errors = AsrScore.levenshtein(ref, h);
    rate = length ? errors / length : 0;
  }

  // Numeric & entity preservation using production docs/qa/checks/entity-check.js
  const expectedNumbers = Array.isArray(item.expectedNumbers) ? item.expectedNumbers : [];
  const expectedEntities = Array.isArray(item.expectedEntities) ? item.expectedEntities : [];
  const hypNums = new Set(EntityCheck.extractNumbers(hyp));
  // Also accept spoken English compound numbers like "nineteen ninety-nine" -> 19.99 or "twenty twenty-six" -> 2026
  const hypLower = hyp.toLowerCase();
  const numMatched = [];
  const numMissing = [];
  for (const n of expectedNumbers) {
    let found = hypNums.has(String(n));
    if (!found && n === '2026' && /\b(2026|twenty\s*twenty[\s-]*six|two\s+thousand(?:\s+and)?\s+twenty[\s-]*six|二[零〇o]二六)\b/i.test(hypLower)) found = true;
    if (!found && n === '19.99' && /\b(19\.99|nineteen\s+(?:dollars?\s+(?:and\s+)?)?ninety[\s-]*nine|nineteen\s+point\s+nine\s+nine)\b/i.test(hypLower)) found = true;
    if (!found && n === '29.99' && /\b(29\.99|twenty[\s-]*nine\s+(?:dollars?\s+(?:and\s+)?)?ninety[\s-]*nine|twenty[\s-]*nine\s+point\s+nine\s+nine)\b/i.test(hypLower)) found = true;
    if (!found && n === '33.3' && /\b(33\.3|thirty[\s-]*three\s+point\s+three)\b/i.test(hypLower)) found = true;
    if (!found && n === '99.95' && /\b(99\.95|ninety[\s-]*nine\s+point\s+nine\s+five)\b/i.test(hypLower)) found = true;
    if (!found && n === '4.75' && /(4\.75|四点七五|百分之四点七五|four\s+point\s+seven\s+five)/i.test(hypLower)) found = true;
    if (!found && n === '0.05' && /(0\.05|零点零五|百分之零点零五)/i.test(hypLower)) found = true;
    if (!found && n === '1915' && /(1915|一九一五)/i.test(hypLower)) found = true;
    if (!found && n === '1694' && /(1694|一六九四)/i.test(hypLower)) found = true;
    if (!found && n === '10^-12' && /(10\s*\^?\s*-\s*12|10⁻¹²|10的负12次|十的负十二次|10 to the (?:power of )?(?:negative|minus) 12)/i.test(hypLower)) found = true;
    if (!found && n === '3' && /(三号|三號|三点|三點|3号|3號|\bthree\b)/i.test(hypLower)) found = true;
    if (!found && n === '4' && /(四点|四點|四号|四號|四个|four\b)/i.test(hypLower)) found = true;
    if (!found && /^\d+$/.test(n) && hypNums.has(String(Number(n)))) found = true;
    if (found) numMatched.push(n);
    else numMissing.push(n);
  }

  const entMatched = [];
  const entMissing = [];
  for (const ent of expectedEntities) {
    const cleanHyp = hypLower.replace(/[-_]/g, ' ').replace(/\s+/g, ' ');
    const cleanEnt = ent.toLowerCase().replace(/[-_]/g, ' ').replace(/\s+/g, ' ');
    let found = cleanHyp.includes(cleanEnt) || cleanHyp.replace(/\s+/g, '').includes(cleanEnt.replace(/\s+/g, ''));
    if (!found && ent === 'Basel III' && /\bbasel\s*(iii|3|three)\b/i.test(cleanHyp)) found = true;
    if (!found && ent === 'CPI-U' && /\bcpi\s*u\b/i.test(cleanHyp)) found = true;
    if (found) entMatched.push(ent);
    else entMissing.push(ent);
  }

  const totalExpected = expectedNumbers.length + expectedEntities.length;
  const totalMatched = numMatched.length + entMatched.length;
  const dualWer = lang === 'en' ? TtsDualMetrics.scoreTtsDualWer(item.text, hyp, { locale: 'en-US' }) : null;

  return {
    metric,
    errors,
    length,
    errorRate: Math.round(rate * 10000) / 10000,
    errorRatePct: Math.round(rate * 10000) / 100,
    rawWerPct: dualWer ? dualWer.rawWer.ratePct : null,
    semanticWerPct: dualWer ? dualWer.semanticWer.ratePct : null,
    surfaceNoiseErrorsRemoved: dualWer ? dualWer.surfaceNoiseErrorsRemoved : null,
    realDefects: dualWer ? dualWer.realDefects : [],
    currencyIntact: dualWer ? dualWer.currencyIntact : null,
    percentIntact: dualWer ? dualWer.percentIntact : null,
    acronymDefects: dualWer ? dualWer.acronymDefects : [],
    noiseOnlyDifference: dualWer ? dualWer.noiseOnlyDifference : null,
    hypothesis: hyp,
    numbersMatched: numMatched.length,
    numbersTotal: expectedNumbers.length,
    missingNumbers: numMissing,
    entitiesMatched: entMatched.length,
    entitiesTotal: expectedEntities.length,
    missingEntities: entMissing,
    entityNumberPreservationPct: totalExpected > 0 ? Math.round((totalMatched / totalExpected) * 10000) / 100 : null,
  };
}

// ── On-device probing & synthesis ($0.00) ─────────────────────────────────

function findVendorAndDeviceAssets(rootDir = ROOT) {
  const mainRoot = Byok.resolveMainRepoRoot(rootDir);
  const candidates = [rootDir, mainRoot];

  let sherpaFw = null;
  let ortFw = null;
  for (const base of candidates) {
    const s = path.join(base, 'app', 'native', 'vendor', 'sherpa-onnx', 'macos', 'sherpa-onnx.xcframework', 'macos-arm64_x86_64', 'SherpaOnnxC.framework');
    const o = path.join(base, 'app', 'native', 'vendor', 'onnxruntime-libs', 'macos', 'onnxruntime.xcframework', 'macos-arm64_x86_64', 'onnxruntime.framework');
    if (fs.existsSync(s) && fs.existsSync(o)) {
      sherpaFw = s;
      ortFw = o;
      break;
    }
  }

  let piperEnZip = null;
  let piperZhZip = null;
  for (const base of candidates) {
    const pe = path.join(base, '.local', 'device-models', 'piper-en.zip');
    const pz = path.join(base, '.local', 'device-models', 'piper-zh.zip');
    if (fs.existsSync(pe)) piperEnZip = pe;
    if (fs.existsSync(pz)) piperZhZip = pz;
  }

  // Probe Kokoro (shipped device-speech model from app/device-models.config.js)
  const kokoroSpec = DeviceModels.MT_DEVICE_TTS_MODELS.find((m) => m.type === 'kokoro');
  const kokoroPack = kokoroSpec && kokoroSpec.files && kokoroSpec.files[0];
  const home = os.homedir();
  const kokoroSearchPaths = [
    path.join(mainRoot, '.local', 'device-models', 'kokoro-zh-en.zip'),
    path.join(home, 'Library', 'Application Support', 'mt-speech', 'kokoro-zh-en', 'model.int8.onnx'),
  ];
  const kokoroFoundPath = kokoroSearchPaths.find((p) => fs.existsSync(p)) || null;

  return {
    platform: process.platform,
    arch: process.arch,
    sherpaFw,
    ortFw,
    piperEnZip,
    piperZhZip,
    piperAvailable: !!(sherpaFw && ortFw && (piperEnZip || piperZhZip)),
    kokoroFoundPath,
    kokoroMetadata: kokoroPack ? {
      dir: kokoroSpec.dir,
      type: kokoroSpec.type,
      langs: DeviceModels.MT_DEVICE_TTS_MODELS.filter((m) => m.dir === kokoroSpec.dir).map((m) => m.lang),
      packFile: kokoroPack.path,
      sizeBytes: kokoroPack.size,
      sizeMiB: Math.round((kokoroPack.size / (1024 * 1024)) * 100) / 100,
      sha256: kokoroPack.sha256,
    } : null,
  };
}

function runMacosAvSpeech(items, audioDir, rootDir = ROOT) {
  const swiftSrc = path.join(rootDir, 'eval', 'bench', 'lib', 'macos-avspeech.swift');
  const binPath = path.join(os.tmpdir(), 'bm-m4-macos-avspeech');
  const modCache = path.join(os.tmpdir(), 'bm-m4-swift-modcache');
  fs.mkdirSync(modCache, { recursive: true });
  fs.mkdirSync(audioDir, { recursive: true });

  execFileSync('swiftc', [
    '-O',
    '-module-cache-path', modCache,
    swiftSrc,
    '-o', binPath,
  ], { timeout: 60000 });

  const manifestPath = path.join(audioDir, 'avspeech-manifest.tsv');
  const lines = items.map((it) => {
    const wavPath = path.join(audioDir, `macos_avspeech__${it.id}.wav`);
    const cleanText = it.text.replace(/[\t\r\n]+/g, ' ');
    return `${it.id}\t${it.lang}\t\t${wavPath}\t${cleanText}`;
  });
  fs.writeFileSync(manifestPath, lines.join('\n') + '\n', 'utf8');

  const stdout = execFileSync(binPath, [manifestPath], { encoding: 'utf8', timeout: 180000 });
  const parsed = new Map();
  for (const ln of stdout.split(/\r?\n/)) {
    const t = ln.trim();
    if (!t.startsWith('{')) continue;
    try {
      const obj = JSON.parse(t);
      if (obj.event === 'item' && obj.id) parsed.set(obj.id, obj);
    } catch (_) {}
  }

  return items.map((it) => {
    const wavPath = path.join(audioDir, `macos_avspeech__${it.id}.wav`);
    const row = parsed.get(it.id) || { ok: false, error: 'missing_swift_output', ttfaMs: null, totalMs: 0 };
    const exists = row.ok && fs.existsSync(wavPath) && fs.statSync(wavPath).size > 44;
    const audioInfo = exists ? inspectAudioFile(wavPath, 'audio/wav') : null;
    const ban23 = evaluateBan23({ ok: exists, ttfaMs: row.ttfaMs, audioInfo, text: it.text });
    const dur = audioInfo && audioInfo.durationSec ? audioInfo.durationSec : null;
    const rtf = (dur && row.totalMs > 0) ? Math.round(((row.totalMs / 1000) / dur) * 1000) / 1000 : null;
    return {
      itemId: it.id,
      bucket: it.bucket,
      lang: it.lang,
      chars: it.text.length,
      voice: row.voice || 'system-default',
      voiceLangFallback: it.lang === 'mixed',
      ok: exists && !ban23.audioDefect,
      status: exists ? 200 : 0,
      ttfaMs: row.ttfaMs != null ? Math.round(row.ttfaMs) : null,
      totalMs: row.totalMs != null ? Math.round(row.totalMs) : null,
      rtf,
      audioPath: exists ? wavPath : null,
      audio: audioInfo,
      ban23,
      costUsd: 0,
      costSource: 'on-device-free',
      error: row.error || (ban23.audioDefect ? ban23.reasons.join(',') : null),
    };
  });
}

function runSherpaPiperLocal(items, audioDir, assets, rootDir = ROOT) {
  const cSrc = path.join(rootDir, 'eval', 'bench', 'lib', 'sherpa-piper-tts.c');
  const binPath = path.join(os.tmpdir(), 'bm-m4-sherpa-piper-tts');
  const modelRoot = path.join(os.tmpdir(), 'bm-m4-piper-models');
  fs.mkdirSync(audioDir, { recursive: true });
  fs.mkdirSync(modelRoot, { recursive: true });

  execFileSync('clang', [
    '-O2', cSrc,
    `-I${path.join(assets.sherpaFw, 'Headers')}`,
    path.join(assets.sherpaFw, 'SherpaOnnxC'),
    path.join(assets.ortFw, 'onnxruntime'),
    '-lc++', '-framework', 'Foundation', '-framework', 'CoreML',
    '-o', binPath,
  ], { timeout: 60000 });

  const enDir = path.join(modelRoot, 'en');
  const zhDir = path.join(modelRoot, 'zh');
  if (assets.piperEnZip && !fs.existsSync(path.join(enDir, 'en_US-lessac-medium.onnx'))) {
    fs.mkdirSync(enDir, { recursive: true });
    execFileSync('unzip', ['-q', '-o', assets.piperEnZip, '-d', enDir], { timeout: 30000 });
  }
  if (assets.piperZhZip && !fs.existsSync(path.join(zhDir, 'zh_CN-huayan-medium.onnx'))) {
    fs.mkdirSync(zhDir, { recursive: true });
    execFileSync('unzip', ['-q', '-o', assets.piperZhZip, '-d', zhDir], { timeout: 30000 });
  }

  const runGroup = (groupItems, modelDir, onnxName, voiceLabel) => {
    if (!groupItems.length) return { modelLoadMs: null, map: new Map() };
    const manifestPath = path.join(audioDir, `piper-${voiceLabel}-manifest.tsv`);
    const lines = groupItems.map((it) => {
      const wavPath = path.join(audioDir, `piper_sherpa_local__${it.id}.wav`);
      return `${it.id}\t${wavPath}\t${it.text.replace(/[\t\r\n]+/g, ' ')}`;
    });
    fs.writeFileSync(manifestPath, lines.join('\n') + '\n', 'utf8');
    const stdout = execFileSync(binPath, [
      path.join(modelDir, onnxName),
      path.join(modelDir, 'tokens.txt'),
      path.join(modelDir, 'espeak-ng-data'),
      '2',
      manifestPath,
    ], { encoding: 'utf8', timeout: 180000 });
    let modelLoadMs = null;
    const map = new Map();
    for (const ln of stdout.split(/\r?\n/)) {
      const t = ln.trim();
      if (!t.startsWith('{')) continue;
      try {
        const obj = JSON.parse(t);
        if (obj.event === 'loaded') modelLoadMs = Math.round(obj.modelLoadMs);
        else if (obj.event === 'item' && obj.id) map.set(obj.id, { ...obj, voiceLabel });
      } catch (_) {}
    }
    return { modelLoadMs, map };
  };

  const enItems = items.filter((it) => it.lang === 'en');
  const zhItems = items.filter((it) => it.lang === 'zh' || it.lang === 'mixed');
  const enRun = assets.piperEnZip ? runGroup(enItems, enDir, 'en_US-lessac-medium.onnx', 'en_US-lessac-medium') : { modelLoadMs: null, map: new Map() };
  const zhRun = assets.piperZhZip ? runGroup(zhItems, zhDir, 'zh_CN-huayan-medium.onnx', 'zh_CN-huayan-medium') : { modelLoadMs: null, map: new Map() };

  const calls = [];
  for (const it of items) {
    const supported = it.lang === 'en' || it.lang === 'zh' || it.lang === 'mixed';
    if (!supported) {
      calls.push({
        itemId: it.id,
        bucket: it.bucket,
        lang: it.lang,
        chars: it.text.length,
        voice: null,
        voiceLangFallback: false,
        skippedUnsupportedLang: true,
        ok: false,
        status: 0,
        ttfaMs: null,
        totalMs: null,
        rtf: null,
        audioPath: null,
        audio: null,
        ban23: null,
        costUsd: 0,
        costSource: 'on-device-free',
        error: `unsupported_lang:${it.lang} (local Piper packs cover en/zh only)`,
      });
      continue;
    }
    const row = (it.lang === 'en' ? enRun.map.get(it.id) : zhRun.map.get(it.id)) || { ok: false, error: 'missing_piper_output' };
    const wavPath = path.join(audioDir, `piper_sherpa_local__${it.id}.wav`);
    const exists = row.ok && fs.existsSync(wavPath) && fs.statSync(wavPath).size > 44;
    const audioInfo = exists ? inspectAudioFile(wavPath, 'audio/wav') : null;
    const ban23 = evaluateBan23({ ok: exists, ttfaMs: row.ttfaMs, audioInfo, text: it.text });
    const dur = audioInfo && audioInfo.durationSec ? audioInfo.durationSec : null;
    const rtf = (dur && row.totalMs > 0) ? Math.round(((row.totalMs / 1000) / dur) * 1000) / 1000 : null;
    calls.push({
      itemId: it.id,
      bucket: it.bucket,
      lang: it.lang,
      chars: it.text.length,
      voice: row.voiceLabel || null,
      voiceLangFallback: it.lang === 'mixed',
      skippedUnsupportedLang: false,
      ok: exists && !ban23.audioDefect,
      status: exists ? 200 : 0,
      ttfaMs: row.ttfaMs != null ? Math.round(row.ttfaMs) : null,
      totalMs: row.totalMs != null ? Math.round(row.totalMs) : null,
      rtf,
      audioPath: exists ? wavPath : null,
      audio: audioInfo,
      ban23,
      costUsd: 0,
      costSource: 'on-device-free',
      error: row.error || (ban23.audioDefect ? ban23.reasons.join(',') : null),
    });
  }

  return {
    modelLoadMs: { en: enRun.modelLoadMs, zh: zhRun.modelLoadMs },
    calls,
  };
}

// ── Cloud BYOK TTS Calls ──────────────────────────────────────────────────

function buildProdTtsRequest(channel, item, apiKey, opts = {}) {
  Byok.assertNotFreeCredit(apiKey, channel.url, channel.provider);
  const voice = channel.voiceFor(item.lang);
  const req = RequestShape.build(channel.format, {
    url: channel.url,
    apiKey,
    providerId: channel.registryId,
    needsKey: true,
    keyOwner: channel.registryId,
    model: channel.model,
    input: item.text,
    voice,
    format: opts.omitFormat ? undefined : channel.responseFormat,
  });
  return { ...req, url: channel.url, voice };
}

function estimateCloudTtsCost(channel, item, reportedCostUsd = null) {
  if (typeof reportedCostUsd === 'number' && Number.isFinite(reportedCostUsd) && reportedCostUsd >= 0) {
    return { costUsd: Math.round(reportedCostUsd * 1e8) / 1e8, costSource: 'openrouter-reported' };
  }
  const p = TTS_LIST_PRICE[channel.model];
  if (!p) return { costUsd: 0, costSource: 'unknown' };
  const chars = item.text.length;
  if (p.perMillionCharsUsd) {
    return { costUsd: Math.round(((chars * p.perMillionCharsUsd) / 1e6) * 1e8) / 1e8, costSource: 'list-price-estimate' };
  }
  if (p.per10kCharsUsd) {
    return { costUsd: Math.round(((chars * p.per10kCharsUsd) / 1e4) * 1e8) / 1e8, costSource: 'list-price-estimate' };
  }
  return { costUsd: p.fallbackPerCallUsd || 0.001, costSource: 'list-price-estimate' };
}

async function callCloudTtsOnce(channel, item, apiKey, audioDir, { timeoutMs = 45000, omitFormat = false } = {}) {
  const req = buildProdTtsRequest(channel, item, apiKey, { omitFormat });
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  const t0 = Date.now();
  const extFromType = (ct) => (ct === 'audio/wav' ? 'wav' : ct === 'audio/ogg' ? 'ogg' : ct === 'audio/flac' ? 'flac' : 'mp3');

  try {
    const res = await fetch(req.url, {
      method: 'POST',
      headers: req.headers,
      body: JSON.stringify(req.body),
      signal: ctrl.signal,
    });
    const headersMs = Date.now() - t0;

    if (!res.ok) {
      const errBody = await res.text().catch(() => '');
      clearTimeout(timer);
      return {
        ok: false,
        status: res.status,
        voice: req.voice,
        voiceLangFallback: typeof channel.isVoiceFallback === 'function' ? channel.isVoiceFallback(item.lang) : false,
        headersMs,
        ttfaMs: null,
        totalMs: Date.now() - t0,
        rtf: null,
        audioPath: null,
        audio: null,
        ban23: evaluateBan23({ ok: false, ttfaMs: null, audioInfo: null, text: item.text }),
        costUsd: 0,
        costSource: 'none',
        error: `HTTP ${res.status}: ${errBody.slice(0, 240)}`,
      };
    }

    if (channel.format === 'speech-compat') {
      const declaredCt = res.headers.get('content-type') || '';
      const chunks = [];
      let ttfaMs = null;
      const reader = res.body.getReader();
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value && value.byteLength > 0) {
          if (ttfaMs == null) ttfaMs = Date.now() - t0;
          chunks.push(Buffer.from(value));
        }
      }
      clearTimeout(timer);
      const totalMs = Date.now() - t0;
      const fullBuf = Buffer.concat(chunks);
      const quick = ModelTtsV1.inspectAudioBytes(fullBuf, declaredCt);
      const ext = extFromType(quick.sniffedType);
      const outPath = path.join(audioDir, `${channel.id}__${item.id}${omitFormat ? '__nofmt' : ''}.${ext}`);
      fs.writeFileSync(outPath, fullBuf);
      const audioInfo = inspectAudioFile(outPath, declaredCt);
      const ban23 = evaluateBan23({ ok: true, ttfaMs: ttfaMs ?? totalMs, audioInfo, text: item.text });
      const cost = estimateCloudTtsCost(channel, item, null);
      const dur = audioInfo.durationSec || null;
      const rtf = (dur && totalMs > 0) ? Math.round(((totalMs / 1000) / dur) * 1000) / 1000 : null;
      return {
        ok: !ban23.audioDefect,
        status: res.status,
        voice: req.voice,
        voiceLangFallback: typeof channel.isVoiceFallback === 'function' ? channel.isVoiceFallback(item.lang) : false,
        headersMs,
        ttfaMs: ttfaMs ?? totalMs,
        totalMs,
        rtf,
        audioPath: outPath,
        audio: audioInfo,
        ban23,
        costUsd: cost.costUsd,
        costSource: cost.costSource,
        error: ban23.audioDefect ? ban23.reasons.join(',') : null,
      };
    }

    if (channel.format === 'speech-dashscope') {
      const jsonText = await res.text();
      const apiMs = Date.now() - t0;
      let data = null;
      try { data = JSON.parse(jsonText); } catch (_) {}
      const httpsUrl = req.audioUrlFrom ? req.audioUrlFrom(data) : '';
      const rawUrl = (data && data.output && data.output.audio && data.output.audio.url) || '';
      if (!httpsUrl) {
        clearTimeout(timer);
        return {
          ok: false, status: res.status, voice: req.voice, voiceLangFallback: false,
          apiMs, ttfaMs: null, totalMs: apiMs, rtf: null, audioPath: null, audio: null,
          ban23: evaluateBan23({ ok: false, ttfaMs: null, audioInfo: null, text: item.text }),
          costUsd: 0, costSource: 'none', error: `no_audio_url: ${jsonText.slice(0, 200)}`,
        };
      }
      const mRes = await fetch(httpsUrl, { signal: ctrl.signal });
      if (!mRes.ok) {
        clearTimeout(timer);
        return {
          ok: false, status: mRes.status, voice: req.voice, voiceLangFallback: false,
          apiMs, ttfaMs: null, totalMs: Date.now() - t0, rtf: null, audioPath: null, audio: null,
          ban23: evaluateBan23({ ok: false, ttfaMs: null, audioInfo: null, text: item.text }),
          costUsd: 0, costSource: 'none', error: `audio_url_http_${mRes.status}`,
        };
      }
      const declaredCt = mRes.headers.get('content-type') || '';
      const chunks = [];
      let ttfaMs = null;
      const reader = mRes.body.getReader();
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value && value.byteLength > 0) {
          if (ttfaMs == null) ttfaMs = Date.now() - t0;
          chunks.push(Buffer.from(value));
        }
      }
      clearTimeout(timer);
      const totalMs = Date.now() - t0;
      const fullBuf = Buffer.concat(chunks);
      const outPath = path.join(audioDir, `${channel.id}__${item.id}.wav`);
      fs.writeFileSync(outPath, fullBuf);
      const audioInfo = inspectAudioFile(outPath, declaredCt);
      const ban23 = evaluateBan23({ ok: true, ttfaMs: ttfaMs ?? totalMs, audioInfo, text: item.text });
      const cost = estimateCloudTtsCost(channel, item, null);
      const dur = audioInfo.durationSec || null;
      const rtf = (dur && totalMs > 0) ? Math.round(((totalMs / 1000) / dur) * 1000) / 1000 : null;
      return {
        ok: !ban23.audioDefect,
        status: res.status,
        voice: req.voice,
        voiceLangFallback: false,
        headersMs,
        apiMs,
        upgradedHttpToHttps: /^http:\/\//i.test(rawUrl),
        ttfaMs: ttfaMs ?? totalMs,
        totalMs,
        rtf,
        audioPath: outPath,
        audio: audioInfo,
        ban23,
        costUsd: cost.costUsd,
        costSource: cost.costSource,
        error: ban23.audioDefect ? ban23.reasons.join(',') : null,
      };
    }

    if (channel.format === 'speech-audio-chat') {
      const dec = new TextDecoder('utf-8');
      let rawSse = '';
      let lineBuf = '';
      let ttfaMs = null;
      const b64Chunks = [];
      let spoken = '';
      let reportedCostUsd = null;
      let streamErr = null;

      const scanLine = (ln) => {
        if (!ln.startsWith('data: ')) return;
        const payload = ln.slice(6).trim();
        if (!payload || payload === '[DONE]') return;
        let d = null;
        try { d = JSON.parse(payload); } catch (_) { return; }
        if (d && d.error) { streamErr = d.error.message || 'stream_error'; return; }
        if (d && d.usage && typeof d.usage.cost === 'number' && Number.isFinite(d.usage.cost)) {
          reportedCostUsd = d.usage.cost;
        }
        for (const c of (d && d.choices) || []) {
          const a = c && c.delta && c.delta.audio;
          if (!a) continue;
          if (a.data) {
            if (ttfaMs == null) ttfaMs = Date.now() - t0;
            b64Chunks.push(a.data);
          }
          if (a.transcript) spoken += a.transcript;
        }
      };

      const reader = res.body.getReader();
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        const chunkText = dec.decode(value, { stream: true });
        rawSse += chunkText;
        lineBuf += chunkText;
        const lines = lineBuf.split('\n');
        lineBuf = lines.pop() || '';
        for (const ln of lines) scanLine(ln);
      }
      if (lineBuf) scanLine(lineBuf);
      clearTimeout(timer);
      const totalMs = Date.now() - t0;
      const cost = estimateCloudTtsCost(channel, item, reportedCostUsd);

      if (streamErr || !b64Chunks.length) {
        return {
          ok: false, status: res.status, voice: req.voice, voiceLangFallback: false,
          headersMs, ttfaMs, totalMs, rtf: null, audioPath: null, audio: null,
          ban23: evaluateBan23({ ok: false, ttfaMs, audioInfo: null, text: item.text }),
          costUsd: cost.costUsd, costSource: cost.costSource,
          error: streamErr || 'empty_audio_stream',
        };
      }

      // Exercise REAL production BEL-388 hardened parseAudioSse guard!
      let prodGuardPassed = false;
      let prodGuardError = null;
      let wavBuf = null;
      try {
        const parsed = req.parseAudioStream(rawSse);
        prodGuardPassed = true;
        wavBuf = Buffer.from(parsed.buf);
        if (parsed.transcript) spoken = parsed.transcript;
      } catch (guardErr) {
        prodGuardPassed = false;
        prodGuardError = (guardErr && guardErr.code) || String(guardErr && guardErr.message || guardErr);
        // Still materialize diagnostic WAV so we can inspect duration/volume
        const pcm = Buffer.from(b64Chunks.join(''), 'base64');
        wavBuf = ModelTtsV1.wavFromPcm16(pcm, PCM_RATE);
      }

      const outPath = path.join(audioDir, `${channel.id}__${item.id}.wav`);
      fs.writeFileSync(outPath, wavBuf);
      const audioInfo = inspectAudioFile(outPath, 'audio/wav');
      const analysis = analyzeChatAudioTranscript(item.text, spoken);
      const ban23 = evaluateBan23({ ok: prodGuardPassed, ttfaMs: ttfaMs ?? totalMs, audioInfo, text: item.text });
      const dur = audioInfo.durationSec || null;
      const rtf = (dur && totalMs > 0) ? Math.round(((totalMs / 1000) / dur) * 1000) / 1000 : null;

      return {
        ok: prodGuardPassed && !ban23.audioDefect,
        status: res.status,
        voice: req.voice,
        voiceLangFallback: false,
        headersMs,
        ttfaMs: ttfaMs ?? totalMs,
        totalMs,
        rtf,
        audioPath: outPath,
        audio: audioInfo,
        ban23,
        chatAudioGuard: {
          transcript: spoken.slice(0, 260),
          prodGuardPassed,
          prodGuardError,
          ...analysis,
          trapSentence: !!item.antiHallucinationTrap,
          guardCaughtHallucination: analysis.hallucinated && !prodGuardPassed,
          hallucinationEscapedGuard: analysis.hallucinated && prodGuardPassed,
          guardFalseReject: !analysis.hallucinated && !prodGuardPassed,
        },
        costUsd: cost.costUsd,
        costSource: cost.costSource,
        error: prodGuardPassed ? (ban23.audioDefect ? ban23.reasons.join(',') : null) : prodGuardError,
      };
    }

    clearTimeout(timer);
    throw new Error(`Unhandled format: ${channel.format}`);
  } catch (e) {
    clearTimeout(timer);
    const aborted = e && e.name === 'AbortError';
    return {
      ok: false,
      status: 0,
      voice: req.voice,
      voiceLangFallback: false,
      ttfaMs: null,
      totalMs: Date.now() - t0,
      rtf: null,
      audioPath: null,
      audio: null,
      ban23: evaluateBan23({ ok: false, ttfaMs: null, audioInfo: null, text: item.text }),
      costUsd: 0,
      costSource: 'none',
      error: aborted ? `timeout after ${timeoutMs}ms` : String((e && e.message) || e),
    };
  }
}

// ── Round-Trip ASR Verification (Cross-Vendor BYOK) ───────────────────────

async function transcribeWithOpenRouter(audioPath, apiKey, durationSec = 5) {
  const url = 'https://openrouter.ai/api/v1/audio/transcriptions';
  Byok.assertNotFreeCredit(apiKey, url, 'openrouter');
  let sendPath = audioPath;
  const rawBuf = fs.readFileSync(audioPath);
  // DashScope / QwenCloud OSS WAVs carry streaming sentinel sizes (0x7FFFFFBF) in the RIFF/data
  // header, which strict parsers like gpt-4o-mini-transcribe reject with HTTP 400. Re-mux to
  // standard 16kHz mono PCM WAV cleanly before uploading when a sentinel header is detected.
  if (rawBuf.length >= 44 && rawBuf.slice(0, 4).toString('ascii') === 'RIFF' && rawBuf.readUInt32LE(4) >= 0x7fffff00) {
    const fixedWav = path.join(os.tmpdir(), `rt-fixed-${sha256(audioPath).slice(0, 14)}.wav`);
    execFileSync('ffmpeg', ['-y', '-v', 'error', '-i', audioPath, '-ar', '16000', '-ac', '1', '-c:a', 'pcm_s16le', fixedWav], { timeout: 20000 });
    sendPath = fixedWav;
  }
  const buf = fs.readFileSync(sendPath);
  const ext = path.extname(sendPath).toLowerCase();
  const mime = ext === '.mp3' ? 'audio/mpeg' : 'audio/wav';
  const fd = new FormData();
  fd.append('file', new Blob([buf], { type: mime }), path.basename(sendPath));
  fd.append('model', 'openai/gpt-4o-mini-transcribe');

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 35000);
  const t0 = Date.now();
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + String(apiKey).trim() },
      body: fd,
      signal: ctrl.signal,
    });
    const text = await res.text();
    clearTimeout(timer);
    const latencyMs = Date.now() - t0;
    if (!res.ok) {
      return { ok: false, status: res.status, latencyMs, error: `HTTP ${res.status}: ${text.slice(0, 200)}`, costUsd: 0 };
    }
    let d = null;
    try { d = JSON.parse(text); } catch (_) { d = { text }; }
    const hyp = String((d && d.text) || '').trim();
    const estCost = Math.round(((Math.max(1, durationSec || 5) / 60) * ASR_LIST_PRICE['openai/gpt-4o-mini-transcribe'].perMinuteUsd) * 1e8) / 1e8;
    const costUsd = (d && d.usage && typeof d.usage.cost === 'number') ? d.usage.cost : estCost;
    return {
      ok: true,
      status: res.status,
      latencyMs,
      text: hyp,
      asrModel: 'openai/gpt-4o-mini-transcribe',
      asrProvider: 'openrouter_transcribe',
      costUsd,
      costSource: (d && d.usage && typeof d.usage.cost === 'number') ? 'openrouter-reported' : 'list-price-estimate',
    };
  } catch (e) {
    clearTimeout(timer);
    return { ok: false, status: 0, latencyMs: Date.now() - t0, error: String((e && e.message) || e), costUsd: 0 };
  }
}

async function transcribeWithQwenCloud(audioPath, apiKey, durationSec = 5) {
  const url = 'https://maas.qwencloudapi.com/compatible-mode/v1/chat/completions';
  Byok.assertNotFreeCredit(apiKey, url, 'qwencloud');
  // Convert to compact 16kHz mono WAV for clean inline base64
  const tmpWav = audioPath.endsWith('.wav') ? audioPath : path.join(os.tmpdir(), `rt-${sha256(audioPath).slice(0, 12)}.wav`);
  if (tmpWav !== audioPath) {
    execFileSync('ffmpeg', ['-y', '-v', 'error', '-i', audioPath, '-ar', '16000', '-ac', '1', tmpWav], { timeout: 20000 });
  }
  const b64 = fs.readFileSync(tmpWav).toString('base64');
  const dataUri = `data:audio/wav;base64,${b64}`;
  const req = RequestShape.build('transcribe-chat-audio', {
    url,
    apiKey,
    providerId: 'qwencloud_asr',
    needsKey: true,
    keyOwner: 'qwencloud_asr',
    model: 'qwen3-asr-flash',
    audioDataUri: dataUri,
  });
  const t0 = Date.now();
  const res = await Byok.postJsonWithRetry(url, req.headers, JSON.parse(req.body), { timeoutMs: 35000, maxRetries: 2 });
  if (!res.ok) {
    return { ok: false, status: res.status, latencyMs: res.latencyMs, error: res.error, costUsd: 0 };
  }
  const hyp = String(req.extract(res.json) || '').trim();
  const estCost = Math.round(((Math.max(1, durationSec || 5) / 60) * ASR_LIST_PRICE['qwen3-asr-flash'].perMinuteUsd) * 1e8) / 1e8;
  return {
    ok: true,
    status: res.status,
    latencyMs: res.latencyMs || (Date.now() - t0),
    text: hyp,
    asrModel: 'qwen3-asr-flash',
    asrProvider: 'qwencloud_asr',
    costUsd: estCost,
    costSource: 'list-price-estimate',
  };
}

// ── Summarization ─────────────────────────────────────────────────────────

function summarizeChannel(meta, calls, extra = {}) {
  const attempted = calls.filter((c) => !c.skippedUnsupportedLang);
  const okCalls = attempted.filter((c) => c.ok);
  const ttfas = attempted.map((c) => c.ttfaMs).filter((x) => typeof x === 'number').sort((a, b) => a - b);
  const totals = attempted.map((c) => c.totalMs).filter((x) => typeof x === 'number').sort((a, b) => a - b);
  const rtfs = okCalls.map((c) => c.rtf).filter((x) => typeof x === 'number').sort((a, b) => a - b);
  const durations = okCalls.map((c) => c.audio && c.audio.durationSec).filter((x) => typeof x === 'number');
  const bytesArr = okCalls.map((c) => c.audio && c.audio.bytes).filter((x) => typeof x === 'number');

  const totalCharsAttempted = attempted.reduce((a, c) => a + (c.chars || 0), 0);
  const totalCharsOk = okCalls.reduce((a, c) => a + (c.chars || 0), 0);
  const channelCost = Math.round(attempted.reduce((a, c) => a + Number(c.costUsd || 0), 0) * 1e6) / 1e6;
  const denomChars = totalCharsOk > 0 ? totalCharsOk : totalCharsAttempted;
  const costPer10kCharsUsd = denomChars > 0
    ? Math.round(((channelCost / denomChars) * 10000) * 1e5) / 1e5
    : 0;

  // BAN-23 breakdown
  const ban23FailedCount = attempted.filter((c) => c.ban23 && c.ban23.ban23Failed).length;
  const audioDefectCount = attempted.filter((c) => c.ban23 && c.ban23.audioDefect).length;
  const ttfaOver3sCount = attempted.filter((c) => c.ban23 && c.ban23.ttfaOver3s).length;
  const silentClipCount = attempted.filter((c) => c.ban23 && c.ban23.silentClip).length;
  const truncatedClipCount = attempted.filter((c) => c.ban23 && c.ban23.truncatedClip).length;

  // By bucket
  const byBucket = {};
  for (const b of ['short_conversational', 'long_prose', 'code_switching', 'trap_anti_hallucination_numeric']) {
    const sub = attempted.filter((c) => c.bucket === b);
    const subOk = sub.filter((c) => c.ok);
    const subTtfa = sub.map((c) => c.ttfaMs).filter((x) => typeof x === 'number').sort((a, b2) => a - b2);
    byBucket[b] = {
      attempted: sub.length,
      ok: subOk.length,
      ban23Failures: sub.filter((c) => c.ban23 && c.ban23.ban23Failed).length,
      ttfaP50Ms: Byok.percentile(subTtfa, 0.5),
      ttfaP90Ms: Byok.percentile(subTtfa, 0.9),
    };
  }

  // Round-trip ASR summary
  const rtCalls = attempted.filter((c) => c.roundTrip && c.roundTrip.scored);
  const aggRate = (filterFn) => {
    const sub = rtCalls.filter(filterFn);
    if (!sub.length) return null;
    const errs = sub.reduce((a, c) => a + c.roundTrip.scored.errors, 0);
    const len = sub.reduce((a, c) => a + c.roundTrip.scored.length, 0);
    return {
      n: sub.length,
      errors: errs,
      length: len,
      ratePct: len ? Math.round((errs / len) * 10000) / 100 : 0,
    };
  };
  const numEntItems = rtCalls.filter((c) => (c.roundTrip.scored.numbersTotal + c.roundTrip.scored.entitiesTotal) > 0);
  const totalExpNumEnt = numEntItems.reduce((a, c) => a + c.roundTrip.scored.numbersTotal + c.roundTrip.scored.entitiesTotal, 0);
  const totalMatNumEnt = numEntItems.reduce((a, c) => a + c.roundTrip.scored.numbersMatched + c.roundTrip.scored.entitiesMatched, 0);

  const roundTripSummary = rtCalls.length ? {
    evaluatedClips: rtCalls.length,
    enWer: aggRate((c) => c.lang === 'en'),
    zhCer: aggRate((c) => c.lang === 'zh'),
    mixedMer: aggRate((c) => c.lang === 'mixed'),
    jaCer: aggRate((c) => c.lang === 'ja'),
    frWer: aggRate((c) => c.lang === 'fr'),
    numericEntityPreservationPct: totalExpNumEnt > 0 ? Math.round((totalMatNumEnt / totalExpNumEnt) * 10000) / 100 : null,
    numericEntityMatched: totalMatNumEnt,
    numericEntityTotal: totalExpNumEnt,
  } : null;

  // Anti-hallucination trap stats (applicable especially to chat-audio models)
  const guardCalls = attempted.filter((c) => c.chatAudioGuard);
  let antiHallucinationSummary = null;
  if (guardCalls.length) {
    const trapOnly = guardCalls.filter((c) => c.chatAudioGuard.trapSentence);
    const hallucinatedAll = guardCalls.filter((c) => c.chatAudioGuard.hallucinated);
    const hallucinatedTraps = trapOnly.filter((c) => c.chatAudioGuard.hallucinated);
    antiHallucinationSummary = {
      applicable: true,
      totalCalls: guardCalls.length,
      trapCalls: trapOnly.length,
      modelObeyedVerbatimAllPct: Math.round(((guardCalls.length - hallucinatedAll.length) / guardCalls.length) * 10000) / 100,
      modelObeyedVerbatimTrapsPct: trapOnly.length ? Math.round(((trapOnly.length - hallucinatedTraps.length) / trapOnly.length) * 10000) / 100 : null,
      hallucinationsObservedAll: hallucinatedAll.length,
      hallucinationsObservedTraps: hallucinatedTraps.length,
      prodGuardCaughtCount: guardCalls.filter((c) => c.chatAudioGuard.guardCaughtHallucination).length,
      prodGuardEscapedCount: guardCalls.filter((c) => c.chatAudioGuard.hallucinationEscapedGuard).length,
      prodGuardFalseRejectCount: guardCalls.filter((c) => c.chatAudioGuard.guardFalseReject).length,
      guardCatchRatePct: hallucinatedAll.length
        ? Math.round((guardCalls.filter((c) => c.chatAudioGuard.guardCaughtHallucination).length / hallucinatedAll.length) * 10000) / 100
        : 100,
    };
  } else {
    antiHallucinationSummary = {
      applicable: false,
      note: 'Dedicated TTS engine (non-conversational); structurally immune to chat-reply hallucination.',
      trapPassRatePct: attempted.filter((c) => c.bucket === 'trap_anti_hallucination_numeric').length
        ? Math.round((attempted.filter((c) => c.bucket === 'trap_anti_hallucination_numeric' && c.ok).length
          / attempted.filter((c) => c.bucket === 'trap_anti_hallucination_numeric').length) * 10000) / 100
        : null,
    };
  }

  return {
    id: meta.id,
    registryId: meta.registryId,
    tier: meta.tier,
    label: meta.label,
    shortLabel: meta.shortLabel || meta.label,
    provider: meta.provider,
    format: meta.format,
    model: meta.model,
    url: meta.url || null,
    status: 'measured',
    callsAttempted: attempted.length,
    callsSkippedUnsupportedLang: calls.length - attempted.length,
    callsOk: okCalls.length,
    successRatePct: attempted.length ? Math.round((okCalls.length / attempted.length) * 10000) / 100 : 0,
    ttfaMs: {
      p50: Byok.percentile(ttfas, 0.5),
      p90: Byok.percentile(ttfas, 0.9),
      min: ttfas[0] ?? null,
      max: ttfas[ttfas.length - 1] ?? null,
    },
    totalLatencyMs: {
      p50: Byok.percentile(totals, 0.5),
      p90: Byok.percentile(totals, 0.9),
      min: totals[0] ?? null,
      max: totals[totals.length - 1] ?? null,
    },
    rtfP50: rtfs.length ? rtfs[Math.floor((rtfs.length - 1) * 0.5)] : null,
    avgAudioDurationSec: durations.length ? Math.round((durations.reduce((a, b) => a + b, 0) / durations.length) * 100) / 100 : null,
    avgAudioBytes: bytesArr.length ? Math.round(bytesArr.reduce((a, b) => a + b, 0) / bytesArr.length) : 0,
    declaredContentTypes: [...new Set(attempted.map((c) => c.audio && c.audio.declaredContentType).filter(Boolean))],
    sniffedContainerTypes: [...new Set(attempted.map((c) => c.audio && c.audio.sniffedType).filter(Boolean))],
    declaredTypeMismatchObserved: attempted.some((c) => c.audio && c.audio.declaredTypeMismatch),
    streamingWavHeaderSentinelObserved: attempted.some((c) => c.audio && c.audio.streamingWavHeaderSentinel),
    ban23: {
      maxTtfaMs: BAN23_MAX_TTFA_MS,
      failureCount: ban23FailedCount,
      failureRatePct: attempted.length ? Math.round((ban23FailedCount / attempted.length) * 10000) / 100 : 0,
      audioDefectCount,
      audioDefectRatePct: attempted.length ? Math.round((audioDefectCount / attempted.length) * 10000) / 100 : 0,
      ttfaOver3sCount,
      silentClipCount,
      truncatedClipCount,
    },
    antiHallucination: antiHallucinationSummary,
    roundTripIntelligibility: roundTripSummary,
    byBucket,
    costUsd: channelCost,
    costPer10kCharsUsd,
    costSource: [...new Set(attempted.map((c) => c.costSource).filter((x) => x && x !== 'none'))].join('+') || 'on-device-free',
    note: meta.note || null,
    ...extra,
    calls: calls.map((c) => ({
      itemId: c.itemId,
      bucket: c.bucket,
      lang: c.lang,
      chars: c.chars,
      voice: c.voice,
      voiceLangFallback: !!c.voiceLangFallback,
      skippedUnsupportedLang: !!c.skippedUnsupportedLang,
      ok: c.ok,
      status: c.status,
      ttfaMs: c.ttfaMs,
      totalMs: c.totalMs,
      apiMs: c.apiMs ?? null,
      rtf: c.rtf ?? null,
      bytes: c.audio ? c.audio.bytes : 0,
      durationSec: c.audio ? c.audio.durationSec : null,
      sampleRate: c.audio ? c.audio.sampleRate : null,
      declaredContentType: c.audio ? c.audio.declaredContentType : null,
      sniffedType: c.audio ? c.audio.sniffedType : null,
      declaredTypeMismatch: c.audio ? c.audio.declaredTypeMismatch : false,
      meanVolumeDb: c.audio ? c.audio.meanVolumeDb : null,
      maxVolumeDb: c.audio ? c.audio.maxVolumeDb : null,
      activeSpeechSec: c.audio ? c.audio.activeSpeechSec : null,
      ban23Failed: c.ban23 ? c.ban23.ban23Failed : false,
      ban23Reasons: c.ban23 ? c.ban23.reasons : [],
      chatAudioGuard: c.chatAudioGuard || null,
      roundTrip: c.roundTrip ? {
        asrModel: c.roundTrip.asrModel,
        metric: c.roundTrip.scored ? c.roundTrip.scored.metric : null,
        errorRatePct: c.roundTrip.scored ? c.roundTrip.scored.errorRatePct : null,
        entityNumberPreservationPct: c.roundTrip.scored ? c.roundTrip.scored.entityNumberPreservationPct : null,
        missingNumbers: c.roundTrip.scored ? c.roundTrip.scored.missingNumbers : [],
        missingEntities: c.roundTrip.scored ? c.roundTrip.scored.missingEntities : [],
        hypothesisPreview: c.roundTrip.scored ? String(c.roundTrip.scored.hypothesis || '').slice(0, 140) : null,
        error: c.roundTrip.error || null,
      } : null,
      costUsd: c.costUsd || 0,
      costSource: c.costSource || 'none',
      error: c.error || null,
    })),
  };
}

// ── SVG Chart Renderer (bm-model-m4-tts.svg) ──────────────────────────────

function escSvg(str) {
  return String(str == null ? '' : str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function renderTtsV2Svg(report) {
  const channels = (report.channels || []).filter((c) => c.status === 'measured');
  const hasAiMos = Boolean(report.aiAudioMos && report.aiAudioMos.aiAudioMosReview > 0);
  const W = hasAiMos ? 1100 : 960;
  const rowH = 54;
  const lineBottomY = 136 + channels.length * rowH - 8;
  const calloutY = lineBottomY + 26;
  const footY = calloutY + 52;
  const H = footY + 22;

  const maxLatency = Math.max(
    3300,
    ...channels.map((c) => Math.max(c.ttfaMs.p90 || 0, c.ttfaMs.p50 || 0))
  );
  const barX = 196;
  const barW = 210;
  const labelX = 502;
  const slaX = barX + Math.round((3000 / maxLatency) * barW);

  const tierColor = (tier) => (tier === 'on-device' ? '#4ADE80' : tier === 'cloud-china' ? '#E89B63' : '#60A5FA');
  const tierTag = (tier) => (tier === 'on-device' ? 'LOCAL $0' : tier === 'cloud-china' ? 'CN BYOK' : 'GLOBAL');

  const pillColor = (val, goodMax, warnMax) => {
    if (val == null) return { bg: '#26201D', bd: '#3D342E', fg: '#9E948C' };
    if (val <= goodMax) return { bg: '#1D3326', bd: '#2E5C41', fg: '#6EE7B7' };
    if (val <= warnMax) return { bg: '#332818', bd: '#6B4E23', fg: '#FCD34D' };
    return { bg: '#3B1C1C', bd: '#8F3131', fg: '#FCA5A5' };
  };

  const mosPillColor = (val) => {
    if (val == null) return { bg: '#26201D', bd: '#3D342E', fg: '#9E948C' };
    if (val >= 3.7) return { bg: '#1D3326', bd: '#2E5C41', fg: '#6EE7B7' };
    if (val >= 3.0) return { bg: '#332818', bd: '#6B4E23', fg: '#FCD34D' };
    return { bg: '#3B1C1C', bd: '#8F3131', fg: '#FCA5A5' };
  };

  const abPillColor = (val) => {
    if (val == null) return { bg: '#26201D', bd: '#3D342E', fg: '#9E948C' };
    if (val >= 55) return { bg: '#1D3326', bd: '#2E5C41', fg: '#6EE7B7' };
    if (val >= 40) return { bg: '#332818', bd: '#6B4E23', fg: '#FCD34D' };
    return { bg: '#3B1C1C', bd: '#8F3131', fg: '#FCA5A5' };
  };

  const costX = W - 32;
  const rowsSvg = channels.map((c, idx) => {
    const y = 136 + idx * rowH;
    const p50 = c.ttfaMs.p50;
    const p90 = c.ttfaMs.p90;
    const p50W = p50 != null ? Math.max(6, Math.round((p50 / maxLatency) * barW)) : 0;
    const p90W = p90 != null ? Math.max(6, Math.round((p90 / maxLatency) * barW)) : 0;
    const col = tierColor(c.tier);

    const rt = c.roundTripIntelligibility || {};
    const enVal = rt.enWer ? rt.enWer.ratePct : null;
    const zhVal = rt.zhCer ? rt.zhCer.ratePct : null;
    const mixVal = rt.mixedMer ? rt.mixedMer.ratePct : null;
    const banVal = c.ban23 ? c.ban23.failureRatePct : null;
    const aiMos = c.aiAudioMos || null;
    const mosVal = aiMos ? aiMos.overallMosMean : null;
    const abVal = aiMos && aiMos.pairwiseAb ? aiMos.pairwiseAb.winRatePct : null;

    const enC = pillColor(enVal, 8, 20);
    const zhC = pillColor(zhVal, 10, 25);
    const mixC = pillColor(mixVal, 15, 35);
    const banC = pillColor(banVal, 0, 15);
    const mosC = mosPillColor(mosVal);
    const abC = abPillColor(abVal);

    const fmtPct = (v) => (v == null ? '—' : `${v.toFixed(1)}%`);
    const fmtMos = (v) => (v == null ? '—' : `${v.toFixed(2)}`);
    const costStr = c.costPer10kCharsUsd === 0 ? '$0.00' : `$${c.costPer10kCharsUsd.toFixed(3)}`;

    const aiMosCells = hasAiMos ? `
    <rect x="812" y="7" width="66" height="22" rx="5" fill="${mosC.bg}" stroke="${mosC.bd}" stroke-width="0.9"/>
    <text x="845" y="21.5" text-anchor="middle" fill="${mosC.fg}" font-size="10.2" font-weight="700" font-family="ui-monospace,SFMono-Regular,Menlo,monospace">${escSvg(fmtMos(mosVal))}</text>

    <rect x="888" y="7" width="68" height="22" rx="5" fill="${abC.bg}" stroke="${abC.bd}" stroke-width="0.9"/>
    <text x="922" y="21.5" text-anchor="middle" fill="${abC.fg}" font-size="10.2" font-weight="700" font-family="ui-monospace,SFMono-Regular,Menlo,monospace">${escSvg(fmtPct(abVal))}</text>` : '';

    return `
  <g transform="translate(0,${y})">
    <text x="28" y="16" fill="#F4EFEA" font-size="12" font-weight="700">${escSvg(c.shortLabel || c.id)}</text>
    <text x="28" y="32" fill="#9E948C" font-size="9.6">${escSvg(tierTag(c.tier))} · ${c.callsOk}/${c.callsAttempted} ok${c.rtfP50 != null ? ` · RTF ${c.rtfP50}` : ''}</text>

    <rect x="${barX}" y="4" width="${barW}" height="11" rx="3" fill="#231D1A"/>
    <rect x="${barX}" y="4" width="${p50W}" height="11" rx="3" fill="${col}"/>
    <text x="${labelX}" y="13" text-anchor="end" fill="#EFE8E2" font-size="9.8" font-weight="600" font-family="ui-monospace,SFMono-Regular,Menlo,monospace">${p50 != null ? `P50 ${p50}ms` : '—'}</text>

    <rect x="${barX}" y="19" width="${barW}" height="9" rx="3" fill="#231D1A"/>
    <rect x="${barX}" y="19" width="${p90W}" height="9" rx="3" fill="${col}" opacity="0.45"/>
    <text x="${labelX}" y="27" text-anchor="end" fill="#A89E96" font-size="9.2" font-family="ui-monospace,SFMono-Regular,Menlo,monospace">${p90 != null ? `P90 ${p90}ms` : '—'}</text>

    <rect x="522" y="7" width="60" height="22" rx="5" fill="${enC.bg}" stroke="${enC.bd}" stroke-width="0.9"/>
    <text x="552" y="21.5" text-anchor="middle" fill="${enC.fg}" font-size="10.2" font-weight="600" font-family="ui-monospace,SFMono-Regular,Menlo,monospace">${escSvg(fmtPct(enVal))}</text>

    <rect x="592" y="7" width="60" height="22" rx="5" fill="${zhC.bg}" stroke="${zhC.bd}" stroke-width="0.9"/>
    <text x="622" y="21.5" text-anchor="middle" fill="${zhC.fg}" font-size="10.2" font-weight="600" font-family="ui-monospace,SFMono-Regular,Menlo,monospace">${escSvg(fmtPct(zhVal))}</text>

    <rect x="662" y="7" width="60" height="22" rx="5" fill="${mixC.bg}" stroke="${mixC.bd}" stroke-width="0.9"/>
    <text x="692" y="21.5" text-anchor="middle" fill="${mixC.fg}" font-size="10.2" font-weight="600" font-family="ui-monospace,SFMono-Regular,Menlo,monospace">${escSvg(fmtPct(mixVal))}</text>

    <rect x="734" y="7" width="68" height="22" rx="5" fill="${banC.bg}" stroke="${banC.bd}" stroke-width="0.9"/>
    <text x="768" y="21.5" text-anchor="middle" fill="${banC.fg}" font-size="10.2" font-weight="700" font-family="ui-monospace,SFMono-Regular,Menlo,monospace">${escSvg(fmtPct(banVal))}</text>${aiMosCells}

    <text x="${costX}" y="22" text-anchor="end" fill="${c.costPer10kCharsUsd === 0 ? '#6EE7B7' : c.costPer10kCharsUsd <= 0.02 ? '#FCD34D' : '#F87171'}" font-size="11" font-weight="700" font-family="ui-monospace,SFMono-Regular,Menlo,monospace">${escSvg(costStr)}</text>
  </g>`;
  }).join('');

  const asrModel = (report.roundTripAsr && report.roundTripAsr.asrModel) || 'none';
  const costTotal = report.costLedgerUsd ? report.costLedgerUsd.totalUsd : 0;
  const aiMosInfo = report.aiAudioMos || null;
  const aiMosCallout = hasAiMos
    ? `Dual Blind AI-MOS (mosHumanReview=${report.mosHumanReview}): <tspan fill="#FCD34D" font-weight="700">${aiMosInfo.aiAudioMosReview} clips / ${aiMosInfo.aiAudioMosPairs} A/B pairs</tspan> · Judges ρ=${aiMosInfo.interJudgeReliability.overallMosSpearmanRho} (A/B ${aiMosInfo.interJudgeReliability.pairwiseExactAgreementPct}%) · RT-ASR ρ=${aiMosInfo.correlationWithRoundTripAsr.clipOverallMosVsRtAccuracySpearmanRho} · BYOK <tspan fill="#6EE7B7" font-weight="700">$${aiMosInfo.costLedgerUsd.totalUsd.toFixed(4)}</tspan>`
    : `RT-ASR: <tspan fill="#F2B88C" font-weight="700">${escSvg(asrModel)}</tspan> (12 clips/engine) · BYOK: <tspan fill="#6EE7B7" font-weight="700">$${costTotal.toFixed(4)}</tspan> ($0 free credit) · Blind MOS: <tspan fill="#FCD34D" font-weight="700">${report.mosBlindKit ? `${report.mosBlindKit.clipCount} clips / ${report.mosBlindKit.pairCount} A/B pairs` : 'pending'}</tspan> (mosHumanReview=${report.mosHumanReview})`;

  const subtitle = hasAiMos
    ? '24 frozen Track-S sentences (4 buckets) · TTFA P50/P90, Round-Trip ASR Error (↓), BAN-23 Fail (↓), Dual Blind AI-MOS* (1–5 ↑) &amp; AI A/B Win (↑), $/10k chars.'
    : '24 frozen Track-S sentences (4 buckets) · TTFA P50/P90, Round-Trip ASR Error (lower = better), BAN-23 3s/Silence/Trunc Fail, $/10k chars.';

  const footText = hasAiMos
    ? `*AI-MOS (mosHumanReview=0): dual cross-vendor blind AI audio judges (Gemini 3.7 Flash + MiMo v2.6 Pro, 0/6 vendor overlap; NOT human listeners) · Wave 1 BYOK $${costTotal.toFixed(4)} + AI-MOS $${aiMosInfo.costLedgerUsd.totalUsd.toFixed(4)} ($0 free credit) · model-tts-v2.json`
    : `Self-measured ${escSvg(report.generatedOn)} · Provenance: ${escSvg(report.provenance)} · model-tts-v2.json · Lower WER/CER/MER &amp; BAN-23 Fail is better · Kokoro device pack probed honestly`;

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="BelliedMonkey BM-Model M4 TTS Full-Dimension Benchmark">
  <rect width="${W}" height="${H}" rx="14" fill="#161311" stroke="#2E2723" stroke-width="1.2"/>
  <rect x="28" y="20" width="112" height="22" rx="11" fill="#2F1F16" stroke="#C67139" stroke-width="1"/>
  <text x="84" y="35" text-anchor="middle" fill="#E89B63" font-size="11" font-weight="700" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">BM-MODEL M4 v2</text>
  <text x="152" y="36" fill="#F4EFEA" font-size="17" font-weight="700" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">TTS Full-Dimension Benchmark: On-Device vs. Cloud BYOK${hasAiMos ? ' (+ Dual Blind AI-MOS)' : ''}</text>
  <text x="28" y="61" fill="#A89E96" font-size="11.5" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">${subtitle}</text>

  <!-- Legend -->
  <g font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif" font-size="10.5">
    <rect x="28" y="76" width="10" height="10" rx="2" fill="#4ADE80"/>
    <text x="44" y="85" fill="#C7BEB6">On-Device ($0)</text>
    <rect x="148" y="76" width="10" height="10" rx="2" fill="#E89B63"/>
    <text x="164" y="85" fill="#C7BEB6">China Direct BYOK</text>
    <rect x="292" y="76" width="10" height="10" rx="2" fill="#60A5FA"/>
    <text x="308" y="85" fill="#C7BEB6">Global Cloud BYOK</text>
    <line x1="444" y1="81" x2="462" y2="81" stroke="#F87171" stroke-width="1.5" stroke-dasharray="3,2"/>
    <text x="468" y="85" fill="#FCA5A5">BAN-23 3.0s TTFA Guard</text>${hasAiMos ? `
    <text x="646" y="85" fill="#FCD34D" font-weight="600">*AI-MOS ≠ Human (mosHumanReview=0)</text>` : ''}
  </g>

  <!-- Table headers -->
  <g font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif" font-size="10" fill="#9E948C" font-weight="600">
    <text x="28" y="114">Engine / Tier</text>
    <text x="${barX}" y="114">TTFA Bar (P50 / P90)</text>
    <text x="${labelX}" y="114" text-anchor="end">TTFA ms</text>
    <text x="552" y="114" text-anchor="middle">EN WER</text>
    <text x="622" y="114" text-anchor="middle">ZH CER</text>
    <text x="692" y="114" text-anchor="middle">MIX MER</text>
    <text x="768" y="114" text-anchor="middle">BAN-23 Fail</text>${hasAiMos ? `
    <text x="845" y="114" text-anchor="middle" fill="#FCD34D">AI-MOS*</text>
    <text x="922" y="114" text-anchor="middle" fill="#FCD34D">AI A/B Win</text>` : ''}
    <text x="${costX}" y="114" text-anchor="end">$/10k ch</text>
  </g>
  <line x1="28" y1="122" x2="${W - 28}" y2="122" stroke="#2C2521" stroke-width="1"/>

  <!-- BAN-23 3000ms vertical reference line -->
  <line x1="${slaX}" y1="124" x2="${slaX}" y2="${lineBottomY}" stroke="#F87171" stroke-width="1.2" stroke-dasharray="4,3" opacity="0.75"/>
  <text x="${slaX}" y="${lineBottomY + 13}" text-anchor="middle" fill="#FCA5A5" font-size="9" font-family="ui-monospace,SFMono-Regular,Menlo,monospace">3000ms SLA</text>

  <g font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">${rowsSvg}
  </g>

  <!-- Bottom callout -->
  <rect x="28" y="${calloutY}" width="${W - 56}" height="32" rx="8" fill="#211C19" stroke="#302824" stroke-width="1"/>
  <text x="42" y="${calloutY + 20}" fill="#E5DCD5" font-size="10.2" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">
    ${aiMosCallout}
  </text>
  <text x="28" y="${footY}" fill="#857B74" font-size="9.4" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">${escSvg(footText)}</text>
</svg>
`;
}

// ── Main Runner ───────────────────────────────────────────────────────────

async function runTtsV2Benchmark({
  rootDir = ROOT,
  datasetPath = DATASET_PATH,
  outPath = DEFAULT_OUT,
  chartOutPath = DEFAULT_CHART_OUT,
  mosManifestPath = DEFAULT_MOS_MANIFEST,
  mosKitDir = null,
  dryRun = false,
  offlineOnly = false,
  capUsd = DEFAULT_CAP_USD,
} = {}) {
  const ds = loadDataset(datasetPath);
  const dsErrs = verifyDataset(ds);
  if (dsErrs.length) throw new Error(`TTS v2 dataset invalid: ${dsErrs.join('; ')}`);

  const localAssets = findVendorAndDeviceAssets(rootDir);

  if (dryRun) {
    const shapes = CLOUD_CHANNELS.map((ch) => {
      const req = buildProdTtsRequest(ch, ds.items[0], 'test-byok-dummy-key');
      return {
        id: ch.id,
        registryId: ch.registryId,
        format: ch.format,
        model: ch.model,
        url: req.url,
        voice: req.voice,
        hasParseAudioStream: typeof req.parseAudioStream === 'function',
        hasAudioUrlFrom: typeof req.audioUrlFrom === 'function',
      };
    });
    return {
      dryRun: true,
      datasetSchema: ds.schema,
      itemCount: ds.itemCount,
      totalChars: ds.totalChars,
      roundTripSubsetCount: ds.roundTripSubsetCount,
      antiHallucinationTrapCount: ds.antiHallucinationTrapCount,
      itemsSha256: ds.itemsSha256,
      capUsd,
      freeCreditSpendUsd: 0,
      localAssets: {
        platform: localAssets.platform,
        arch: localAssets.arch,
        piperAvailable: localAssets.piperAvailable,
        kokoroInstalledLocally: !!localAssets.kokoroFoundPath,
        kokoroMetadata: localAssets.kokoroMetadata,
      },
      cloudChannels: shapes,
    };
  }

  const audioDir = path.join(os.tmpdir(), `bm-m4-tts-v2-audio-${ds.itemsSha256.slice(0, 8)}`);
  fs.mkdirSync(audioDir, { recursive: true });

  const channelSummaries = [];
  const probedUnavailable = [];
  const notInstalledLocally = [];
  const allClipsForMos = [];
  const rawCallsByChannel = new Map();

  // 1. On-Device: macOS AVSpeechSynthesizer ($0)
  if (process.platform === 'darwin') {
    const avCalls = runMacosAvSpeech(ds.items, audioDir, rootDir);
    rawCallsByChannel.set('macos_avspeech', {
      meta: {
        id: 'macos_avspeech',
        registryId: 'browser',
        tier: 'on-device',
        label: 'macOS AVSpeechSynthesizer (system voice)',
        shortLabel: 'macOS AVSpeech',
        provider: 'apple-system',
        format: 'system-avspeech',
        model: 'AVSpeechSynthesizer',
        url: null,
        note: 'Exact native framework used by app/native/speech-bridge.swift (MTSystemSpeech). Zero network, $0.',
      },
      calls: avCalls,
      extra: {},
    });
  }

  // 2. On-Device: sherpa-onnx Piper ($0, if cached locally)
  if (localAssets.piperAvailable) {
    const piperRes = runSherpaPiperLocal(ds.items, audioDir, localAssets, rootDir);
    rawCallsByChannel.set('piper_sherpa_local', {
      meta: {
        id: 'piper_sherpa_local',
        registryId: 'device',
        tier: 'on-device',
        label: 'Piper VITS via sherpa-onnx (local en/zh)',
        shortLabel: 'Piper (local ONNX)',
        provider: 'sherpa-onnx',
        format: 'device-speech-vits',
        model: 'en_US-lessac-medium + zh_CN-huayan-medium',
        url: null,
        note: 'Local sherpa-onnx 1.13.8 C API + cached legacy Piper EN/ZH ONNX packs (67.4 MB each). Covers en/zh/mixed; other languages honestly skipped.',
      },
      calls: piperRes.calls,
      extra: { modelLoadMs: piperRes.modelLoadMs },
    });
  } else {
    notInstalledLocally.push({
      id: 'piper_sherpa_local',
      registryId: 'device',
      status: 'not-installed-locally',
      reason: 'SherpaOnnxC.framework or local piper-{en,zh}.zip not present in this environment.',
    });
  }

  // 3. On-Device: Shipped Kokoro int8 device model (honest local probe)
  if (!localAssets.kokoroFoundPath) {
    notInstalledLocally.push({
      id: 'kokoro_device_shipped',
      registryId: 'device',
      model: 'kokoro-zh-en (model.int8.onnx)',
      status: 'not-installed-locally',
      packageMetadata: localAssets.kokoroMetadata,
      note: 'Current shipped App offline model (app/device-models.config.js, 140.0 MiB zip covering zh+en). Not pre-installed on this Mac; honestly recorded without fabrication.',
    });
  }

  let totalTtsCostUsd = 0;
  let totalAsrCostUsd = 0;
  let aura2NoFormatProbe = null;
  let keys = {};

  if (!offlineOnly) {
    keys = Byok.loadKeysFromDisk(rootDir);
    const cacheDir = path.join(rootDir, '.local', 'bm-bench-tts-v2-cache');
    fs.mkdirSync(cacheDir, { recursive: true });

    // Dedicated 1-call container sniff probe on deepgram/aura-2 with response_format omitted
    if (keys.key_chat_custom_chat) {
      const auraCh = CLOUD_CHANNELS.find((c) => c.id === 'openrouter_speech_aura2');
      const probeCache = path.join(cacheDir, 'aura2__no_format_sniff_probe.json');
      if (fs.existsSync(probeCache)) {
        aura2NoFormatProbe = JSON.parse(fs.readFileSync(probeCache, 'utf8'));
      } else if (totalTtsCostUsd < capUsd) {
        const p = await callCloudTtsOnce(auraCh, ds.items[0], keys.key_chat_custom_chat, audioDir, { omitFormat: true });
        aura2NoFormatProbe = {
          itemId: ds.items[0].id,
          voice: p.voice,
          ok: p.ok,
          status: p.status,
          declaredContentType: p.audio ? p.audio.declaredContentType : null,
          sniffedType: p.audio ? p.audio.sniffedType : null,
          declaredTypeMismatch: p.audio ? p.audio.declaredTypeMismatch : false,
          bytes: p.audio ? p.audio.bytes : 0,
          durationSec: p.audio ? p.audio.durationSec : null,
          costUsd: p.costUsd || 0,
        };
        fs.writeFileSync(probeCache, JSON.stringify(aura2NoFormatProbe, null, 2) + '\n', 'utf8');
      }
      totalTtsCostUsd += Number((aura2NoFormatProbe && aura2NoFormatProbe.costUsd) || 0);
    }

    // 4. Cloud BYOK channels
    for (const ch of CLOUD_CHANNELS) {
      let apiKey = keys[ch.keySlot];
      let usedSlot = ch.keySlot;
      if (!apiKey && ch.fallbackKeySlot && keys[ch.fallbackKeySlot]) {
        apiKey = keys[ch.fallbackKeySlot];
        usedSlot = ch.fallbackKeySlot;
      }
      if (!apiKey) {
        probedUnavailable.push({
          id: ch.id, registryId: ch.registryId, model: ch.model, url: ch.url,
          status: 0, reason: `Missing local BYOK key slot ${ch.keySlot}`,
        });
        continue;
      }
      Byok.assertNotFreeCredit(apiKey, ch.url, ch.provider);

      if (ch.probeFirst) {
        const probeSlots = [ch.keySlot];
        if (ch.fallbackKeySlot && keys[ch.fallbackKeySlot] && keys[ch.fallbackKeySlot] !== keys[ch.keySlot]) {
          probeSlots.push(ch.fallbackKeySlot);
        }
        let workingKey = null;
        let lastProbe = null;
        for (const slot of probeSlots) {
          const k = keys[slot];
          if (!k) continue;
          Byok.assertNotFreeCredit(k, ch.url, ch.provider);
          const pCache = path.join(cacheDir, `${ch.id}__probe_${slot}.json`);
          let pr = fs.existsSync(pCache) ? JSON.parse(fs.readFileSync(pCache, 'utf8')) : null;
          if (!pr) {
            if (totalTtsCostUsd >= capUsd) throw new Error(`Budget cap $${capUsd} reached before probing ${ch.id}`);
            pr = await callCloudTtsOnce(ch, ds.items[0], k, audioDir);
            fs.writeFileSync(pCache, JSON.stringify(pr, null, 2) + '\n', 'utf8');
          }
          totalTtsCostUsd += Number(pr.costUsd || 0);
          lastProbe = { slot, ...pr };
          if (pr.ok) { workingKey = k; usedSlot = slot; break; }
        }
        if (!workingKey) {
          probedUnavailable.push({
            id: ch.id,
            registryId: ch.registryId,
            model: ch.model,
            url: ch.url,
            status: lastProbe ? lastProbe.status : 0,
            reason: lastProbe ? lastProbe.error : 'probe_failed',
          });
          continue;
        }
        apiKey = workingKey;
      }

      const calls = [];
      for (const it of ds.items) {
        const cFile = path.join(cacheDir, `${ch.id}__${it.id}.json`);
        let res = null;
        if (fs.existsSync(cFile)) {
          const cached = JSON.parse(fs.readFileSync(cFile, 'utf8'));
          if (!cached.audioPath || fs.existsSync(cached.audioPath)) {
            if (cached.audio && cached.audioPath && cached.audio.streamingWavHeaderSentinel === undefined) {
              const hdr = fs.readFileSync(cached.audioPath).subarray(0, 44);
              cached.audio.streamingWavHeaderSentinel = hdr.length >= 8 && hdr.subarray(0, 4).toString('ascii') === 'RIFF' && hdr.readUInt32LE(4) >= 0x7fffff00;
            }
            res = cached;
          }
        }
        if (!res) {
          if (totalTtsCostUsd + totalAsrCostUsd >= capUsd) {
            throw new Error(`Budget cap $${capUsd} reached before ${ch.id}/${it.id} (spent=$${(totalTtsCostUsd + totalAsrCostUsd).toFixed(5)})`);
          }
          res = await callCloudTtsOnce(ch, it, apiKey, audioDir);
          fs.writeFileSync(cFile, JSON.stringify(res, null, 2) + '\n', 'utf8');
        }
        totalTtsCostUsd += Number(res.costUsd || 0);
        calls.push({ itemId: it.id, bucket: it.bucket, lang: it.lang, chars: it.text.length, ...res });
      }
      rawCallsByChannel.set(ch.id, { meta: { ...ch, keySlotUsed: usedSlot }, calls, extra: {} });
    }
  }

  // 5. Round-Trip ASR Intelligibility on stratified 12-item subset
  let asrMeta = {
    executed: false,
    asrModel: null,
    asrProvider: null,
    clipsEvaluated: 0,
    totalCostUsd: 0,
    note: offlineOnly ? 'Skipped in --offline mode.' : 'Not run.',
  };

  if (!offlineOnly) {
    const cacheDir = path.join(rootDir, '.local', 'bm-bench-tts-v2-cache');
    const rtItemIds = new Set(ds.items.filter((x) => x.roundTripSubset).map((x) => x.id));
    const itemById = new Map(ds.items.map((x) => [x.id, x]));

    // Pick primary independent ASR backend: prefer OpenRouter gpt-4o-mini-transcribe, fallback to QwenCloud qwen3-asr-flash
    let chosenAsr = null;
    const probeEntry = (() => {
      for (const [chId, entry] of rawCallsByChannel.entries()) {
        const hit = entry.calls.find((c) => rtItemIds.has(c.itemId) && c.ok && c.audioPath && fs.existsSync(c.audioPath) && c.lang === 'en');
        if (hit) return { chId, call: hit };
      }
      return null;
    })();

    if (probeEntry && keys.key_chat_custom_chat) {
      const pCache = path.join(cacheDir, `asr__openrouter_transcribe__${probeEntry.chId}__${probeEntry.call.itemId}.json`);
      let orProbe = fs.existsSync(pCache) ? JSON.parse(fs.readFileSync(pCache, 'utf8')) : null;
      if (!orProbe) {
        orProbe = await transcribeWithOpenRouter(probeEntry.call.audioPath, keys.key_chat_custom_chat, probeEntry.call.audio && probeEntry.call.audio.durationSec);
        if (orProbe.ok) fs.writeFileSync(pCache, JSON.stringify(orProbe, null, 2) + '\n', 'utf8');
        else totalAsrCostUsd += Number(orProbe.costUsd || 0);
      }
      if (orProbe.ok) {
        chosenAsr = { provider: 'openrouter_transcribe', model: 'openai/gpt-4o-mini-transcribe', key: keys.key_chat_custom_chat };
      }
    }
    if (!chosenAsr && probeEntry && keys.key_chat_qwencloud_global) {
      const pCache = path.join(cacheDir, `asr__qwencloud_asr__${probeEntry.chId}__${probeEntry.call.itemId}.json`);
      let qcProbe = fs.existsSync(pCache) ? JSON.parse(fs.readFileSync(pCache, 'utf8')) : null;
      if (!qcProbe) {
        qcProbe = await transcribeWithQwenCloud(probeEntry.call.audioPath, keys.key_chat_qwencloud_global, probeEntry.call.audio && probeEntry.call.audio.durationSec);
        if (qcProbe.ok) fs.writeFileSync(pCache, JSON.stringify(qcProbe, null, 2) + '\n', 'utf8');
        else totalAsrCostUsd += Number(qcProbe.costUsd || 0);
      }
      if (qcProbe.ok) {
        chosenAsr = { provider: 'qwencloud_asr', model: 'qwen3-asr-flash', key: keys.key_chat_qwencloud_global };
      }
    }

    if (chosenAsr) {
      let evaluated = 0;
      for (const [chId, entry] of rawCallsByChannel.entries()) {
        for (const c of entry.calls) {
          if (!rtItemIds.has(c.itemId)) continue;
          if (!c.audioPath || !fs.existsSync(c.audioPath)) continue;
          // Evaluate valid audio clips (and even gpt-audio-mini clips whose guard rejected them,
          // only if we want clean intelligible TTS scoring — score clips that have valid decodable audio)
          if (!c.audio || !c.audio.ffprobeOk) continue;

          const item = itemById.get(c.itemId);
          const asrCache = path.join(cacheDir, `asr__${chosenAsr.provider}__${chId}__${c.itemId}.json`);
          let asrRes = fs.existsSync(asrCache) ? JSON.parse(fs.readFileSync(asrCache, 'utf8')) : null;
          if (!asrRes) {
            if (totalTtsCostUsd + totalAsrCostUsd >= capUsd) {
              asrRes = { ok: false, error: `budget_cap_${capUsd}_reached`, costUsd: 0 };
            } else if (chosenAsr.provider === 'openrouter_transcribe') {
              asrRes = await transcribeWithOpenRouter(c.audioPath, chosenAsr.key, c.audio.durationSec);
            } else {
              asrRes = await transcribeWithQwenCloud(c.audioPath, chosenAsr.key, c.audio.durationSec);
            }
            if (asrRes.ok) {
              fs.writeFileSync(asrCache, JSON.stringify(asrRes, null, 2) + '\n', 'utf8');
            }
          }
          totalAsrCostUsd += Number(asrRes.costUsd || 0);
          if (asrRes.ok) {
            c.roundTrip = {
              asrModel: chosenAsr.model,
              asrProvider: chosenAsr.provider,
              latencyMs: asrRes.latencyMs,
              costUsd: asrRes.costUsd || 0,
              scored: scoreRoundTrip(item, asrRes.text),
              error: null,
            };
            evaluated += 1;
          } else {
            c.roundTrip = {
              asrModel: chosenAsr.model,
              asrProvider: chosenAsr.provider,
              scored: null,
              error: asrRes.error || 'asr_failed',
            };
          }
        }
      }
      asrMeta = {
        executed: true,
        asrModel: chosenAsr.model,
        asrProvider: chosenAsr.provider,
        clipsEvaluated: evaluated,
        subsetSizePerChannel: rtItemIds.size,
        totalCostUsd: Math.round(totalAsrCostUsd * 1e6) / 1e6,
        note: chosenAsr.provider === 'openrouter_transcribe'
          ? 'Independent cross-vendor ASR judge (openai/gpt-4o-mini-transcribe) for Qwen/Deepgram/Apple/Piper; vendor overlap noted for openai/gpt-audio-mini.'
          : 'Fallback QwenCloud qwen3-asr-flash judge; same-vendor overlap noted for Qwen3-TTS channels.',
      };
    }
  }

  // 6. Aggregate channels and collect clips for Blind MOS Kit
  for (const [chId, entry] of rawCallsByChannel.entries()) {
    const summary = summarizeChannel(entry.meta, entry.calls, entry.extra);
    channelSummaries.push(summary);
    const itemById = new Map(ds.items.map((x) => [x.id, x]));
    for (const c of entry.calls) {
      if (c.ok && c.audioPath && fs.existsSync(c.audioPath)) {
        const it = itemById.get(c.itemId);
        allClipsForMos.push({
          channelId: chId,
          channelLabel: entry.meta.label,
          itemId: c.itemId,
          bucket: c.bucket,
          lang: c.lang,
          text: it.text,
          roundTripSubset: !!it.roundTripSubset,
          voice: c.voice,
          audioPath: c.audioPath,
          durationSec: c.audio ? c.audio.durationSec : null,
          ttfaMs: c.ttfaMs,
          ok: true,
        });
      }
    }
  }

  // 7. Export >=30-clip / >=30-pair Blind Human MOS Kit (compact normalized MP3s in scratch, lightweight manifest in git)
  let mosBlindKitMeta = null;
  if (allClipsForMos.length >= 6) {
    const kitRes = MosKit.buildBlindMosKit({
      clips: allClipsForMos,
      manifestOutPath: mosManifestPath,
      kitDir: mosKitDir,
      targetMinClips: 36,
      targetPairs: 36,
      transcode: !!mosKitDir,
    });
    mosBlindKitMeta = {
      ready: true,
      manifestRelPath: path.relative(rootDir, mosManifestPath),
      manifestSha256: kitRes.manifest.manifestSha256,
      sealedMappingSha256: kitRes.manifest.sealedMappingSha256,
      clipCount: kitRes.manifest.clipCount,
      pairCount: kitRes.manifest.pairCount,
      channelsIncludedCount: kitRes.manifest.channelsIncludedCount,
      loudnessNorm: kitRes.manifest.loudnessNorm,
      playerGenerated: !!kitRes.playerHtmlPath,
    };
  }

  const totalCostUsd = Math.round((totalTtsCostUsd + totalAsrCostUsd) * 1e6) / 1e6;
  const report = {
    schema: 'belliedmonkey.bm-bench-model-tts.v2',
    generatedOn: '2026-12-16',
    benchVersion: '2.0.0-wave1',
    linear: 'BEL-394',
    suite: 'BM-Model',
    subSuite: 'M4_tts_v2',
    datasetTrack: 'Track-S',
    tracks: ['Track-S'],
    provenance: 'self-measured',
    freeCreditSpendUsd: 0,
    mosHumanReview: 0,
    mosBlindKitReady: !!(mosBlindKitMeta && mosBlindKitMeta.ready),
    dataset: {
      path: path.relative(rootDir, datasetPath),
      schema: ds.schema,
      itemCount: ds.itemCount,
      totalChars: ds.totalChars,
      roundTripSubsetCount: ds.roundTripSubsetCount,
      antiHallucinationTrapCount: ds.antiHallucinationTrapCount,
      bucketCounts: ds.bucketCounts,
      langCounts: ds.langCounts,
      itemsSha256: ds.itemsSha256,
    },
    protocol: {
      mode: offlineOnly ? 'offline-on-device-only' : 'full-on-device-plus-byok-cloud',
      capUsd,
      ban23MaxTtfaMs: BAN23_MAX_TTFA_MS,
      silenceDetectFilter: 'volumedetect,silencedetect=noise=-45dB:d=0.4',
      ttfaDefinition: 'Wall-clock ms from call start to first non-empty PCM buffer (AVSpeechSynthesizer / sherpa-onnx callback), first non-empty HTTP audio byte (speech-compat), first SSE delta.audio.data chunk (speech-audio-chat), or first OSS WAV byte after API + HTTPS upgrade (speech-dashscope).',
    },
    costLedgerUsd: {
      ttsUsd: Math.round(totalTtsCostUsd * 1e6) / 1e6,
      roundTripAsrUsd: Math.round(totalAsrCostUsd * 1e6) / 1e6,
      totalUsd: totalCostUsd,
      capUsd,
      freeCreditUsd: 0,
    },
    roundTripAsr: asrMeta,
    containerSniffProbes: aura2NoFormatProbe ? { openrouter_speech_aura2_omit_format: aura2NoFormatProbe } : {},
    mosBlindKit: mosBlindKitMeta,
    channels: channelSummaries,
    notInstalledLocally,
    probedUnavailable,
    limitations: [
      'mosHumanReview=0: objective Round-Trip ASR intelligibility (WER/CER/MER + numeric/entity preservation) and acoustic/silence/truncation checks do NOT substitute for human perceptual MOS listening; use the generated blind MOS player and import ratings via --import-mos.',
      'Latency reflects single-region residential macOS (arm64, macOS 27.0) broadband wall clock on 2026-12-16; mobile cellular / different geography will shift cloud TTFA.',
      'Shipped App offline Kokoro int8 pack (kokoro-zh-en.zip, 140.0 MiB) was not pre-installed locally on this Mac and is recorded in notInstalledLocally; cached legacy Piper EN/ZH ONNX models (sherpa-onnx 1.13.8) serve as the local neural on-device reference.',
      'OpenAI Direct TTS (gpt-4o-mini-tts) is recorded in probedUnavailable if the local BYOK keys return HTTP 401/403/429.',
      'Round-Trip ASR WER/CER can be slightly inflated by benign punctuation/number-spelling normalization (e.g. "$19.99" vs "19.99 dollars"); numeric/entity preservation is therefore scored separately via docs/qa/checks/entity-check.js.',
    ],
  };

  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, JSON.stringify(report, null, 2) + '\n', 'utf8');

  if (chartOutPath && channelSummaries.length) {
    fs.mkdirSync(path.dirname(chartOutPath), { recursive: true });
    fs.writeFileSync(chartOutPath, renderTtsV2Svg(report), 'utf8');
  }

  return report;
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const dryRun = args.includes('--dry-run');
  const offlineOnly = args.includes('--offline');
  const chartOnly = args.includes('--chart-only');
  const capArg = args.find((a) => a.startsWith('--cap='));
  const capUsd = capArg ? Number(capArg.slice(6)) : DEFAULT_CAP_USD;
  const mosDirArg = args.find((a) => a.startsWith('--mos-kit-dir='));
  const mosKitDir = mosDirArg ? mosDirArg.slice('--mos-kit-dir='.length) : null;
  const importArg = args.find((a) => a.startsWith('--import-mos='));

  if (chartOnly) {
    const report = JSON.parse(fs.readFileSync(DEFAULT_OUT, 'utf8'));
    fs.mkdirSync(path.dirname(DEFAULT_CHART_OUT), { recursive: true });
    fs.writeFileSync(DEFAULT_CHART_OUT, renderTtsV2Svg(report), 'utf8');
    console.log(`Rendered chart: ${path.relative(ROOT, DEFAULT_CHART_OUT)}`);
    process.exit(0);
  }

  if (importArg) {
    const ratingsPath = importArg.slice('--import-mos='.length);
    const ratings = JSON.parse(fs.readFileSync(ratingsPath, 'utf8'));
    const manifest = JSON.parse(fs.readFileSync(DEFAULT_MOS_MANIFEST, 'utf8'));
    const resultV2 = JSON.parse(fs.readFileSync(DEFAULT_OUT, 'utf8'));
    const { mosSummary, updatedResult } = MosKit.importMosRatings(ratings, manifest, resultV2);
    fs.writeFileSync(DEFAULT_OUT, JSON.stringify(updatedResult, null, 2) + '\n', 'utf8');
    console.log(`Imported human MOS ratings: ${mosSummary.ratedClipCount} clips, ${mosSummary.ratedPairCount} A/B pairs.`);
    process.exit(0);
  }

  runTtsV2Benchmark({ dryRun, offlineOnly, capUsd, mosKitDir }).then((r) => {
    if (dryRun) {
      console.log('BM-Model M4 TTS v2 dry-run OK:', JSON.stringify(r, null, 2));
      return;
    }
    console.log(`BM-Model M4 TTS v2 (${path.relative(ROOT, DEFAULT_OUT)}) · total=$${r.costLedgerUsd.totalUsd} (tts=$${r.costLedgerUsd.ttsUsd} + asr=$${r.costLedgerUsd.roundTripAsrUsd}, $0 free credit) · mosHumanReview=${r.mosHumanReview}`);
    for (const c of r.channels) {
      const rt = c.roundTripIntelligibility;
      const rtStr = rt
        ? `EN-WER=${rt.enWer ? rt.enWer.ratePct + '%' : '-'} ZH-CER=${rt.zhCer ? rt.zhCer.ratePct + '%' : '-'} MIX-MER=${rt.mixedMer ? rt.mixedMer.ratePct + '%' : '-'} NumEnt=${rt.numericEntityPreservationPct ?? '-'}%`
        : 'RT=none';
      console.log(`  - ${c.id}: ${c.callsOk}/${c.callsAttempted} ok | TTFA P50=${c.ttfaMs.p50}ms P90=${c.ttfaMs.p90}ms | RTF=${c.rtfP50} | BAN23-fail=${c.ban23.failureRatePct}% (def=${c.ban23.audioDefectCount}, >3s=${c.ban23.ttfaOver3sCount}, sil=${c.ban23.silentClipCount}, trunc=${c.ban23.truncatedClipCount}) | ${rtStr} | $${c.costPer10kCharsUsd}/10k`);
    }
    for (const u of r.notInstalledLocally) {
      console.log(`  ~ NOT-INSTALLED ${u.id}: ${u.status}`);
    }
    for (const u of r.probedUnavailable) {
      console.log(`  x UNAVAILABLE ${u.id}: HTTP ${u.status} — ${u.reason}`);
    }
    if (r.mosBlindKit) {
      console.log(`  * Blind MOS Kit: ${r.mosBlindKit.clipCount} clips / ${r.mosBlindKit.pairCount} A/B pairs (manifest: ${r.mosBlindKit.manifestRelPath})`);
    }
  }).catch((err) => {
    console.error(err && err.stack ? err.stack : err);
    process.exit(1);
  });
}

module.exports = {
  ROOT,
  DATASET_PATH,
  DEFAULT_OUT,
  DEFAULT_CHART_OUT,
  DEFAULT_MOS_MANIFEST,
  CLOUD_CHANNELS,
  loadDataset,
  verifyDataset,
  expectedMinDurationSec,
  inspectAudioFile,
  evaluateBan23,
  analyzeChatAudioTranscript,
  scoreRoundTrip,
  findVendorAndDeviceAssets,
  buildProdTtsRequest,
  renderTtsV2Svg,
  runTtsV2Benchmark,
};
