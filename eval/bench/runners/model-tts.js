#!/usr/bin/env node
'use strict';
// eval/bench/runners/model-tts.js — BM-Model M4 Live TTS TTFA, Decode & Container Integrity Runner (BEL-384)
//
// Measures live reachability, TTFA (time to first audio byte/chunk), total fetch latency,
// HTTP status, audio byte size, declared Content-Type vs magic-byte container validity
// (RIFF/WAVE, MP3 ID3/frame-sync, OggS, fLaC), WAV PCM duration sanity, and cost across
// BelliedMonkey's BYOK TTS channels defined in build/tts.config.js & extension/content/request-shape.js.
//
// Zero secrets printed or persisted. Hard-blocks bmg_ / grant relay ($0.00 free credit).
//
// Usage:
//   node eval/bench/runners/model-tts.js --dry-run
//   node eval/bench/runners/model-tts.js --run [--cap=0.20]

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..', '..', '..');
const DEFAULT_OUT = path.join(ROOT, 'bench', 'results', 'models', 'model-tts-v1.json');
const Byok = require(path.join(ROOT, 'eval', 'bench', 'lib', 'byok.js'));

const REPEATS = 2;
const DEFAULT_CAP_USD = 0.20;
const PCM_RATE = 24000;

// 3 frozen multilingual test sentences (EN, ZH, mixed)
const SENTENCES = [
  {
    id: 'tts-en-01',
    lang: 'en',
    text: 'The oxygen-evolving complex oxidizes water into oxygen gas and protons across four manganese ions.',
    license: 'CC BY-SA 4.0 (derived from Wikipedia Photosystem II)',
  },
  {
    id: 'tts-zh-01',
    lang: 'zh',
    text: '英格兰银行成立于1694年，最初成立的目的是为国王融资以支付战争经费和王国开支。',
    license: 'CC BY-SA 4.0 (derived from Wikipedia 货币政策)',
  },
  {
    id: 'tts-mix-01',
    lang: 'mixed',
    text: '请把 Basel III 和 2026 年的 CPI-U 数据发给我们的团队核对。',
    license: 'CC0-1.0 (synthetic bilingual QA sentence)',
  },
];

// Public list prices (fallback when OpenRouter does not return usage.cost)
const TTS_LIST_PRICE = {
  'deepgram/aura-2': { perMillionCharsUsd: 30.0, note: 'Deepgram Aura-2 list rate ($0.030 / 1k chars)' },
  'openai/gpt-audio-mini': { inTokPerM: 0.60, outTokPerM: 2.40, audioOutTokPerM: 10.0, fallbackPerCallUsd: 0.004, note: 'OpenAI gpt-audio-mini OpenRouter reference' },
  'qwen-tts': { per10kCharsUsd: 0.011, note: 'DashScope CN qwen-tts (~0.08 RMB / 10k chars)' },
  'qwen3-tts-flash': { per10kCharsUsd: 0.014, note: 'QwenCloud qwen3-tts-flash reference (~$0.10 / 10k chars or 0.1 RMB)' },
  'gpt-4o-mini-tts': { perMillionCharsUsd: 15.0, note: 'OpenAI gpt-4o-mini-tts reference' },
  'tts-1': { perMillionCharsUsd: 15.0, note: 'OpenAI tts-1 list price ($15 / 1M chars)' },
};

const CHANNELS = [
  {
    id: 'openrouter_speech_aura2',
    registryId: 'openrouter_speech',
    label: 'deepgram/aura-2 (OpenRouter speech-compat)',
    provider: 'openrouter',
    format: 'speech-compat',
    url: 'https://openrouter.ai/api/v1/audio/speech',
    model: 'deepgram/aura-2',
    keySlot: 'key_chat_custom_chat',
    voiceFor: () => 'aura-2-thalia-en',
    responseFormat: 'mp3',
    note: 'build/tts.config.js documents EN/EU/JA voices only (no zh voice) and audio/pcm header over RIFF/WAV body.',
  },
  {
    id: 'openrouter_audio_gpt_mini',
    registryId: 'openrouter_audio',
    label: 'openai/gpt-audio-mini (OpenRouter speech-audio-chat SSE)',
    provider: 'openrouter',
    format: 'speech-audio-chat',
    url: 'https://openrouter.ai/api/v1/chat/completions',
    model: 'openai/gpt-audio-mini',
    keySlot: 'key_chat_custom_chat',
    voiceFor: () => 'alloy',
    note: 'Streaming SSE PCM16 -> 24kHz WAV wrapper (extension/content/request-shape.js).',
  },
  {
    id: 'dashscope_qwen_tts',
    registryId: 'qwen_tts',
    label: 'qwen-tts (DashScope CN speech-dashscope · shipped default)',
    provider: 'qwen',
    format: 'speech-dashscope',
    url: 'https://dashscope.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation',
    model: 'qwen-tts',
    keySlot: 'key_chat_qwen_china',
    voiceFor: () => 'Cherry',
    note: 'Shipped build/tts.config.js defaultModel for qwen_tts (China).',
  },
  {
    id: 'dashscope_qwen3_tts_flash',
    registryId: 'qwen_tts',
    label: 'qwen3-tts-flash (DashScope CN speech-dashscope · candidate replacement)',
    provider: 'qwen',
    format: 'speech-dashscope',
    url: 'https://dashscope.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation',
    model: 'qwen3-tts-flash',
    keySlot: 'key_chat_qwen_china',
    voiceFor: (lang) => (lang === 'en' ? 'Jennifer' : 'Cherry'),
    note: 'Tested as live CN DashScope replacement after qwen-tts returned HTTP 404 Model not exist.',
  },
  {
    id: 'qwencloud_qwen3_tts_flash',
    registryId: 'qwencloud_tts',
    label: 'qwen3-tts-flash (QwenCloud Global speech-dashscope)',
    provider: 'qwencloud',
    format: 'speech-dashscope',
    url: 'https://maas.qwencloudapi.com/api/v1/services/aigc/multimodal-generation/generation',
    model: 'qwen3-tts-flash',
    keySlot: 'key_chat_qwencloud_global',
    voiceFor: (lang) => (lang === 'en' ? 'Jennifer' : 'Cherry'),
    note: 'Global QwenCloud 2-step speech-dashscope with language-matched voice (BEL-370).',
  },
  {
    id: 'openai_gpt4o_mini_tts',
    registryId: 'openai_speech',
    label: 'gpt-4o-mini-tts (OpenAI Direct speech-compat)',
    provider: 'openai',
    format: 'speech-compat',
    url: 'https://api.openai.com/v1/audio/speech',
    model: 'gpt-4o-mini-tts',
    keySlot: 'key_tts_openai_speech',
    voiceFor: () => 'alloy',
    responseFormat: 'mp3',
    probeFirst: true,
  },
  {
    id: 'openai_tts_1',
    registryId: 'openai_speech',
    label: 'tts-1 (OpenAI Direct speech-compat)',
    provider: 'openai',
    format: 'speech-compat',
    url: 'https://api.openai.com/v1/audio/speech',
    model: 'tts-1',
    keySlot: 'key_tts_openai_speech',
    voiceFor: () => 'alloy',
    responseFormat: 'mp3',
    probeFirst: true,
  },
];

function sha256(s) {
  return crypto.createHash('sha256').update(String(s)).digest('hex');
}

function wavFromPcm16(pcm, rate = PCM_RATE) {
  const out = new Uint8Array(44 + pcm.length);
  const v = new DataView(out.buffer);
  const tag = (off, str) => { for (let i = 0; i < str.length; i++) v.setUint8(off + i, str.charCodeAt(i)); };
  tag(0, 'RIFF'); v.setUint32(4, 36 + pcm.length, true); tag(8, 'WAVEfmt ');
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true);
  v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  tag(36, 'data'); v.setUint32(40, pcm.length, true);
  out.set(pcm, 44);
  return Buffer.from(out);
}

// Mirrors extension/learn/tts.js:sniffAudioType + WAV header validation
function inspectAudioBytes(buf, declaredContentType = '') {
  const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf || []);
  const declared = String(declaredContentType || '').split(';')[0].trim().toLowerCase();
  const out = {
    bytes: b.length,
    declaredContentType: declared || null,
    sniffedType: null,
    containerValid: false,
    declaredTypeMismatch: false,
    wavMeta: null,
    magicHex: b.slice(0, 12).toString('hex'),
  };
  if (b.length < 12) return out;

  const four = b.slice(0, 4).toString('ascii');
  if (four === 'RIFF' && b.slice(8, 12).toString('ascii') === 'WAVE') {
    out.sniffedType = 'audio/wav';
    out.containerValid = true;
    // Parse fmt and data chunks for exact sample rate & duration
    let pos = 12;
    let sampleRate = null, channels = null, bitsPerSample = null, dataBytes = null;
    while (pos + 8 <= b.length) {
      const id = b.slice(pos, pos + 4).toString('ascii');
      const sz = b.readUInt32LE(pos + 4);
      if (id === 'fmt ' && pos + 8 + 16 <= b.length) {
        channels = b.readUInt16LE(pos + 10);
        sampleRate = b.readUInt32LE(pos + 12);
        bitsPerSample = b.readUInt16LE(pos + 22);
      } else if (id === 'data') {
        // Streaming WAV headers sometimes put 0xFFFFFFFF in data size; fall back to remaining bytes
        dataBytes = (sz === 0xffffffff || pos + 8 + sz > b.length) ? Math.max(0, b.length - (pos + 8)) : sz;
        break;
      }
      pos += 8 + sz + (sz % 2);
      if (sz === 0 && id !== 'data') break;
    }
    const byteRate = sampleRate && channels && bitsPerSample ? (sampleRate * channels * (bitsPerSample / 8)) : 0;
    out.wavMeta = {
      sampleRate,
      channels,
      bitsPerSample,
      dataBytes,
      durationSec: byteRate > 0 && dataBytes != null ? Math.round((dataBytes / byteRate) * 100) / 100 : null,
    };
  } else if (four.slice(0, 3) === 'ID3' || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0)) {
    out.sniffedType = 'audio/mpeg';
    out.containerValid = true;
  } else if (four === 'OggS') {
    out.sniffedType = 'audio/ogg';
    out.containerValid = true;
  } else if (four === 'fLaC') {
    out.sniffedType = 'audio/flac';
    out.containerValid = true;
  }

  if (out.sniffedType && declared) {
    const norm = (t) => (t === 'audio/x-wav' || t === 'audio/wave' ? 'audio/wav' : t === 'audio/mp3' ? 'audio/mpeg' : t);
    out.declaredTypeMismatch = norm(declared) !== norm(out.sniffedType);
  }
  return out;
}

const sayNorm = (s) => String(s || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

function buildTtsRequest(channel, sentence, apiKey) {
  Byok.assertNotFreeCredit(apiKey, channel.url, channel.provider);
  const voice = channel.voiceFor(sentence.lang);
  const headers = {
    'Content-Type': 'application/json',
    Authorization: 'Bearer ' + String(apiKey).trim(),
  };

  if (channel.format === 'speech-compat') {
    const body = { model: channel.model, input: sentence.text, voice };
    if (channel.responseFormat) body.response_format = channel.responseFormat;
    return { url: channel.url, headers, body, voice };
  }
  if (channel.format === 'speech-dashscope') {
    return {
      url: channel.url,
      headers,
      body: { model: channel.model, input: { text: sentence.text, voice } },
      voice,
    };
  }
  if (channel.format === 'speech-audio-chat') {
    return {
      url: channel.url,
      headers,
      body: {
        model: channel.model,
        stream: true,
        modalities: ['text', 'audio'],
        audio: { voice, format: 'pcm16' },
        messages: [
          { role: 'system', content: 'You are a text-to-speech engine. Read the user message aloud verbatim. Do not answer it, do not comment on it, do not add or omit anything.' },
          { role: 'user', content: sentence.text },
        ],
      },
      voice,
    };
  }
  throw new Error('Unsupported TTS format: ' + channel.format);
}

function estimateTtsCostUsd(channel, sentence, reportedCostUsd = null) {
  if (typeof reportedCostUsd === 'number' && Number.isFinite(reportedCostUsd) && reportedCostUsd >= 0) {
    return { costUsd: Math.round(reportedCostUsd * 1e8) / 1e8, costSource: 'openrouter-reported' };
  }
  const p = TTS_LIST_PRICE[channel.model];
  if (!p) return { costUsd: 0, costSource: 'unknown' };
  const chars = sentence.text.length;
  if (p.perMillionCharsUsd) {
    return { costUsd: Math.round(((chars * p.perMillionCharsUsd) / 1e6) * 1e8) / 1e8, costSource: 'list-price-estimate' };
  }
  if (p.per10kCharsUsd) {
    return { costUsd: Math.round(((chars * p.per10kCharsUsd) / 1e4) * 1e8) / 1e8, costSource: 'list-price-estimate' };
  }
  return { costUsd: p.fallbackPerCallUsd || 0.004, costSource: 'list-price-estimate' };
}

async function callTtsOnce(channel, sentence, apiKey, { timeoutMs = 45000 } = {}) {
  const req = buildTtsRequest(channel, sentence, apiKey);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  const t0 = Date.now();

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
        ttfaMs: null,
        totalMs: Date.now() - t0,
        error: `HTTP ${res.status}: ${errBody.slice(0, 240)}`,
        costUsd: 0,
        costSource: 'none',
      };
    }

    if (channel.format === 'speech-compat') {
      const declaredCt = res.headers.get('content-type') || '';
      const chunks = [];
      let ttfaMs = null;
      if (res.body && typeof res.body.getReader === 'function') {
        const reader = res.body.getReader();
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value && value.byteLength > 0) {
            if (ttfaMs == null) ttfaMs = Date.now() - t0;
            chunks.push(Buffer.from(value));
          }
        }
      } else {
        const ab = Buffer.from(await res.arrayBuffer());
        ttfaMs = Date.now() - t0;
        chunks.push(ab);
      }
      clearTimeout(timer);
      const totalMs = Date.now() - t0;
      const fullBuf = Buffer.concat(chunks);
      const audio = inspectAudioBytes(fullBuf, declaredCt);
      const cost = estimateTtsCostUsd(channel, sentence, null);
      return {
        ok: audio.containerValid && audio.bytes > 0,
        status: res.status,
        voice: req.voice,
        headersMs,
        ttfaMs: ttfaMs ?? totalMs,
        totalMs,
        audio,
        costUsd: cost.costUsd,
        costSource: cost.costSource,
        error: audio.containerValid ? null : 'invalid_audio_container',
      };
    }

    if (channel.format === 'speech-audio-chat') {
      const dec = new TextDecoder('utf-8');
      let bufText = '';
      let ttfaMs = null;
      const b64Chunks = [];
      let spoken = '';
      let reportedCostUsd = null;
      let streamErr = null;

      const processLine = (line) => {
        if (!line.startsWith('data: ')) return;
        const payload = line.slice(6).trim();
        if (!payload || payload === '[DONE]') return;
        let d = null;
        try { d = JSON.parse(payload); } catch (_) { return; }
        if (d && d.error) {
          streamErr = d.error.message || 'speech provider stream error';
          return;
        }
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
        bufText += dec.decode(value, { stream: true });
        const lines = bufText.split('\n');
        bufText = lines.pop() || '';
        for (const ln of lines) processLine(ln);
      }
      if (bufText) processLine(bufText);
      clearTimeout(timer);
      const totalMs = Date.now() - t0;

      if (streamErr) {
        return {
          ok: false, status: res.status, voice: req.voice, headersMs, ttfaMs, totalMs,
          error: streamErr, costUsd: reportedCostUsd || 0, costSource: reportedCostUsd != null ? 'openrouter-reported' : 'none',
        };
      }
      if (!b64Chunks.length) {
        return {
          ok: false, status: res.status, voice: req.voice, headersMs, ttfaMs, totalMs,
          error: 'empty_audio_stream', costUsd: reportedCostUsd || 0, costSource: reportedCostUsd != null ? 'openrouter-reported' : 'none',
        };
      }
      const pcm = Buffer.from(b64Chunks.join(''), 'base64');
      const wavBuf = wavFromPcm16(pcm, PCM_RATE);
      const audio = inspectAudioBytes(wavBuf, 'audio/wav');
      const want = sayNorm(sentence.text);
      const got = sayNorm(spoken);
      const verbatimRatio = want.length ? Math.round((got.length / want.length) * 1000) / 1000 : 1;
      const verbatimOk = !(want && got && got.length < want.length * 0.4);
      const cost = estimateTtsCostUsd(channel, sentence, reportedCostUsd);
      return {
        ok: audio.containerValid && verbatimOk,
        status: res.status,
        voice: req.voice,
        headersMs,
        ttfaMs: ttfaMs ?? totalMs,
        totalMs,
        audio,
        transcript: spoken.slice(0, 140),
        verbatimRatio,
        verbatimOk,
        costUsd: cost.costUsd,
        costSource: cost.costSource,
        error: verbatimOk ? null : 'spoken_mismatch',
      };
    }

    if (channel.format === 'speech-dashscope') {
      const jsonText = await res.text();
      const apiMs = Date.now() - t0;
      let data = null;
      try { data = JSON.parse(jsonText); } catch (_) {}
      const rawUrl = (data && data.output && data.output.audio && data.output.audio.url) || '';
      if (!rawUrl) {
        clearTimeout(timer);
        return {
          ok: false, status: res.status, voice: req.voice, apiMs, ttfaMs: null, totalMs: apiMs,
          error: `no_audio_url: ${jsonText.slice(0, 200)}`, costUsd: 0, costSource: 'none',
        };
      }
      const httpsUrl = rawUrl.replace(/^http:\/\//i, 'https://');
      const upgradedHttpToHttps = /^http:\/\//i.test(rawUrl);
      const mRes = await fetch(httpsUrl, { signal: ctrl.signal });
      if (!mRes.ok) {
        clearTimeout(timer);
        return {
          ok: false, status: mRes.status, voice: req.voice, apiMs, ttfaMs: null, totalMs: Date.now() - t0,
          error: `audio_url_http_${mRes.status}`, costUsd: 0, costSource: 'none',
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
      const audio = inspectAudioBytes(fullBuf, declaredCt);
      const cost = estimateTtsCostUsd(channel, sentence, null);
      return {
        ok: audio.containerValid && audio.bytes > 0,
        status: res.status,
        voice: req.voice,
        apiMs,
        ttfaMs: ttfaMs ?? totalMs,
        totalMs,
        upgradedHttpToHttps,
        audio,
        costUsd: cost.costUsd,
        costSource: cost.costSource,
        error: audio.containerValid ? null : 'invalid_audio_container',
      };
    }

    clearTimeout(timer);
    throw new Error('Unhandled format');
  } catch (e) {
    clearTimeout(timer);
    const aborted = e && e.name === 'AbortError';
    return {
      ok: false,
      status: 0,
      voice: req.voice,
      ttfaMs: null,
      totalMs: Date.now() - t0,
      error: aborted ? `timeout after ${timeoutMs}ms` : String((e && e.message) || e),
      costUsd: 0,
      costSource: 'none',
    };
  }
}

async function runTtsBenchmark({
  rootDir = ROOT,
  outPath = DEFAULT_OUT,
  dryRun = false,
  capUsd = DEFAULT_CAP_USD,
} = {}) {
  const sentencesSha256 = sha256(JSON.stringify(SENTENCES));
  if (dryRun) {
    // Verify request shapes and free-credit hard-block offline ($0)
    const shapes = CHANNELS.map((ch) => {
      const req = buildTtsRequest(ch, SENTENCES[0], 'test-byok-key');
      return { id: ch.id, format: ch.format, model: ch.model, url: req.url, voice: req.voice };
    });
    return { dryRun: true, sentences: SENTENCES.length, sentencesSha256, repeats: REPEATS, channels: shapes, capUsd };
  }

  const keys = Byok.loadKeysFromDisk(rootDir);
  const cacheDir = path.join(rootDir, '.local', 'bm-bench-tts-cache');
  fs.mkdirSync(cacheDir, { recursive: true });

  let totalCostUsd = 0;
  const channelSummaries = [];
  const probedUnavailable = [];

  for (const ch of CHANNELS) {
    const apiKey = keys[ch.keySlot];
    if (!apiKey) {
      probedUnavailable.push({
        id: ch.id,
        model: ch.model,
        url: ch.url,
        status: 0,
        reason: `Missing local BYOK key slot ${ch.keySlot}`,
      });
      continue;
    }
    Byok.assertNotFreeCredit(apiKey, ch.url, ch.provider);

    // For probeFirst channels (e.g. OpenAI direct key known potentially deactivated), test 1 sentence first
    if (ch.probeFirst) {
      const probeCache = path.join(cacheDir, `${ch.id}__probe.json`);
      let probe = fs.existsSync(probeCache) ? JSON.parse(fs.readFileSync(probeCache, 'utf8')) : null;
      if (!probe) {
        if (totalCostUsd >= capUsd) throw new Error(`M4 TTS cap $${capUsd} reached`);
        probe = await callTtsOnce(ch, SENTENCES[0], apiKey);
        fs.writeFileSync(probeCache, JSON.stringify(probe, null, 2) + '\n', 'utf8');
      }
      totalCostUsd += Number(probe.costUsd || 0);
      if (!probe.ok && (probe.status === 401 || probe.status === 403 || probe.status === 404 || probe.status === 429)) {
        probedUnavailable.push({
          id: ch.id,
          registryId: ch.registryId,
          model: ch.model,
          url: ch.url,
          status: probe.status,
          reason: probe.error,
        });
        continue;
      }
    }

    const calls = [];
    for (const s of SENTENCES) {
      for (let rep = 1; rep <= REPEATS; rep++) {
        const cacheFile = path.join(cacheDir, `${ch.id}__${s.id}__r${rep}.json`);
        let res = fs.existsSync(cacheFile) ? JSON.parse(fs.readFileSync(cacheFile, 'utf8')) : null;
        if (!res) {
          if (totalCostUsd >= capUsd) throw new Error(`M4 TTS spend cap $${capUsd} reached before ${ch.id}/${s.id} r${rep}`);
          res = await callTtsOnce(ch, s, apiKey);
          fs.writeFileSync(cacheFile, JSON.stringify(res, null, 2) + '\n', 'utf8');
        }
        totalCostUsd += Number(res.costUsd || 0);
        calls.push({ sentenceId: s.id, lang: s.lang, chars: s.text.length, rep, ...res });
      }
    }

    const okCalls = calls.filter((c) => c.ok);
    const ttfas = okCalls.map((c) => c.ttfaMs).filter((x) => typeof x === 'number').sort((a, b) => a - b);
    const totals = okCalls.map((c) => c.totalMs).filter((x) => typeof x === 'number').sort((a, b) => a - b);
    const bytesArr = okCalls.map((c) => c.audio && c.audio.bytes).filter((x) => typeof x === 'number');
    const durations = okCalls.map((c) => c.audio && c.audio.wavMeta && c.audio.wavMeta.durationSec).filter((x) => typeof x === 'number');
    const channelCost = Math.round(calls.reduce((a, c) => a + Number(c.costUsd || 0), 0) * 1e6) / 1e6;
    const costSources = [...new Set(calls.map((c) => c.costSource).filter((x) => x && x !== 'none'))];

    const byLang = {};
    for (const lang of ['en', 'zh', 'mixed']) {
      const sub = calls.filter((c) => c.lang === lang);
      const subOk = sub.filter((c) => c.ok);
      const subTtfa = subOk.map((c) => c.ttfaMs).sort((a, b) => a - b);
      const subTotal = subOk.map((c) => c.totalMs).sort((a, b) => a - b);
      byLang[lang] = {
        ok: subOk.length,
        total: sub.length,
        ttfaP50Ms: Byok.percentile(subTtfa, 0.5),
        totalP50Ms: Byok.percentile(subTotal, 0.5),
        avgBytes: subOk.length ? Math.round(subOk.reduce((a, c) => a + (c.audio ? c.audio.bytes : 0), 0) / subOk.length) : 0,
        avgDurationSec: subOk.some((c) => c.audio && c.audio.wavMeta && c.audio.wavMeta.durationSec != null)
          ? Math.round((subOk.reduce((a, c) => a + ((c.audio && c.audio.wavMeta && c.audio.wavMeta.durationSec) || 0), 0) / subOk.length) * 100) / 100
          : null,
        statuses: [...new Set(sub.map((c) => c.status))],
        errors: [...new Set(sub.map((c) => c.error).filter(Boolean))],
      };
    }

    channelSummaries.push({
      id: ch.id,
      registryId: ch.registryId,
      label: ch.label,
      provider: ch.provider,
      format: ch.format,
      model: ch.model,
      url: ch.url,
      callsTotal: calls.length,
      callsOk: okCalls.length,
      successRatePct: Math.round((okCalls.length / calls.length) * 10000) / 100,
      containerValidCount: okCalls.filter((c) => c.audio && c.audio.containerValid).length,
      declaredContentTypes: [...new Set(okCalls.map((c) => c.audio && c.audio.declaredContentType).filter(Boolean))],
      sniffedContainerTypes: [...new Set(okCalls.map((c) => c.audio && c.audio.sniffedType).filter(Boolean))],
      declaredTypeMismatchObserved: okCalls.some((c) => c.audio && c.audio.declaredTypeMismatch),
      ttfaMs: { p50: Byok.percentile(ttfas, 0.5), p90: Byok.percentile(ttfas, 0.9), min: ttfas[0] ?? null, max: ttfas[ttfas.length - 1] ?? null },
      totalLatencyMs: { p50: Byok.percentile(totals, 0.5), p90: Byok.percentile(totals, 0.9), min: totals[0] ?? null, max: totals[totals.length - 1] ?? null },
      avgAudioBytes: bytesArr.length ? Math.round(bytesArr.reduce((a, b) => a + b, 0) / bytesArr.length) : 0,
      avgWavDurationSec: durations.length ? Math.round((durations.reduce((a, b) => a + b, 0) / durations.length) * 100) / 100 : null,
      costUsd: channelCost,
      costSource: costSources.join('+') || 'list-price-estimate',
      byLang,
      note: ch.note || null,
      calls: calls.map((c) => ({
        sentenceId: c.sentenceId,
        lang: c.lang,
        rep: c.rep,
        voice: c.voice,
        ok: c.ok,
        status: c.status,
        ttfaMs: c.ttfaMs,
        totalMs: c.totalMs,
        apiMs: c.apiMs ?? null,
        bytes: c.audio ? c.audio.bytes : 0,
        declaredContentType: c.audio ? c.audio.declaredContentType : null,
        sniffedType: c.audio ? c.audio.sniffedType : null,
        containerValid: c.audio ? c.audio.containerValid : false,
        declaredTypeMismatch: c.audio ? c.audio.declaredTypeMismatch : false,
        wavDurationSec: c.audio && c.audio.wavMeta ? c.audio.wavMeta.durationSec : null,
        wavSampleRate: c.audio && c.audio.wavMeta ? c.audio.wavMeta.sampleRate : null,
        verbatimRatio: c.verbatimRatio ?? null,
        prodVerbatimGuardOk: c.verbatimOk ?? null,
        verbatimStrictOk: c.verbatimRatio != null ? (c.verbatimRatio >= 0.65 && c.verbatimRatio <= 1.35) : null,
        transcriptPreview: c.transcript ? String(c.transcript).slice(0, 140) : null,
        costUsd: c.costUsd,
        costSource: c.costSource,
        error: c.error || null,
      })),
    });
  }

  const report = {
    schema: 'belliedmonkey.bm-bench-model-tts.v1',
    generatedOn: '2026-12-16',
    benchVersion: '1.0.0-phase2',
    suite: 'BM-Model',
    subSuite: 'M4_tts',
    tracks: ['Track-S'],
    provenance: 'self-measured',
    freeCreditSpendUsd: 0,
    mosHumanReview: 0,
    protocol: {
      sentenceCount: SENTENCES.length,
      repeatsPerSentence: REPEATS,
      sentencesSha256,
      capUsd,
      ttfaDefinition: 'Wall-clock ms from POST dispatch to first non-empty audio byte (speech-compat), first SSE delta.audio.data chunk (speech-audio-chat), or first OSS audio byte after generation API + HTTPS upgrade (speech-dashscope).',
    },
    sentences: SENTENCES,
    costLedgerUsd: {
      totalUsd: Math.round(totalCostUsd * 1e6) / 1e6,
      capUsd,
      freeCreditUsd: 0,
    },
    channels: channelSummaries,
    probedUnavailable,
    limitations: [
      'mosHumanReview=0: M4 Phase 2 verifies live reachability, TTFA, total latency, container/header decoding, WAV PCM duration sanity, and speech-audio-chat verbatim transcript ratio — NOT human perceptual MOS blind listening.',
      'Latency reflects single-region residential macOS broadband wall clock on 2026-12-16.',
      'OpenAI direct TTS channels (gpt-4o-mini-tts / tts-1) are recorded in probedUnavailable when the local test key returns HTTP 401.',
    ],
  };

  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, JSON.stringify(report, null, 2) + '\n', 'utf8');
  return report;
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const dryRun = args.includes('--dry-run');
  const capArg = args.find((a) => a.startsWith('--cap='));
  const capUsd = capArg ? Number(capArg.slice(6)) : DEFAULT_CAP_USD;

  runTtsBenchmark({ dryRun, capUsd }).then((r) => {
    if (dryRun) {
      console.log('BM-Model M4 TTS dry-run OK:', JSON.stringify(r, null, 2));
      return;
    }
    console.log(`BM-Model M4 TTS (${path.relative(ROOT, DEFAULT_OUT)}) · total=$${r.costLedgerUsd.totalUsd} ($0 free credit) · mosHumanReview=${r.mosHumanReview}`);
    for (const c of r.channels) {
      console.log(`  - ${c.id}: ${c.callsOk}/${c.callsTotal} ok (${c.successRatePct}%) | TTFA P50=${c.ttfaMs.p50}ms / P90=${c.ttfaMs.p90}ms | Total P50=${c.totalLatencyMs.p50}ms | sniff=${c.sniffedContainerTypes.join(',')} (mismatch=${c.declaredTypeMismatchObserved}) | avgBytes=${c.avgAudioBytes} | cost=$${c.costUsd} (${c.costSource})`);
    }
    for (const u of r.probedUnavailable) {
      console.log(`  x UNAVAILABLE ${u.id}: HTTP ${u.status} — ${u.reason}`);
    }
  }).catch((err) => {
    console.error(err && err.stack ? err.stack : err);
    process.exit(1);
  });
}

module.exports = {
  ROOT,
  DEFAULT_OUT,
  SENTENCES,
  CHANNELS,
  inspectAudioBytes,
  buildTtsRequest,
  wavFromPcm16,
  runTtsBenchmark,
};
