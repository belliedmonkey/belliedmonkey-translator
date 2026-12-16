#!/usr/bin/env node
'use strict';
// eval/bench/runners/build-asr-corpus.js — Deterministic 5-Bucket ASR/VAD/LID Corpus Builder (BEL-393)
//
// Materializes the frozen BM-Bench M3 audio corpus (16 kHz, 16-bit PCM mono WAV) + SHA256SUMS +
// RMS-verified SNR MANIFEST.json for Wave 1 (BM-Model M3) and Wave 2 (R1/R2/C1.2/C1.3) reuse.
//
// Zero network downloads unless explicit caches are already populated (run fetch-fleurs.js /
// fetch-ascend.js first for human speech, or pass --synthetic-fallback for offline TTS fallback).
// Never commits large WAV binaries into git.
//
// Usage:
//   node eval/bench/runners/build-asr-corpus.js --out <dir>
//   node eval/bench/runners/build-asr-corpus.js --out <dir> --verify-only

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..', '..', '..');
const DATASET_PATH = path.join(ROOT, 'eval', 'bench', 'datasets', 'model-asr-public-v1.json');
const DEFAULT_OUT_DIR = path.join(ROOT, 'eval', 'bench', '.cache', 'bm-bench-asr-corpus-v1');
const DEFAULT_FLEURS_CACHE = path.join(ROOT, 'eval', 'baselines', 'asr', '.cache', 'audio');
const DEFAULT_ASCEND_CACHE = path.join(ROOT, 'eval', 'baselines', 'ascend', '.cache', 'audio');
const FLEURS_SET_PATH = path.join(ROOT, 'eval', 'baselines', 'asr', 'fleurs-public-v1.json');

const SAMPLE_RATE = 16000;
const EPS = 1e-12;

function sha256Buf(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function sha256File(filePath) {
  return sha256Buf(fs.readFileSync(filePath));
}

function hashSeed(...parts) {
  const hex = crypto.createHash('sha256').update(parts.join('|')).digest('hex').slice(0, 8);
  return parseInt(hex, 16) >>> 0;
}

// Deterministic Mulberry32 PRNG in [0, 1)
function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Box-Muller deterministic standard normal generator
function normalRng(seed) {
  const rand = mulberry32(seed);
  let spare = null;
  return function nextGaussian() {
    if (spare !== null) {
      const v = spare;
      spare = null;
      return v;
    }
    let u = 0;
    let v = 0;
    while (u <= 1e-12) u = rand();
    v = rand();
    const mag = Math.sqrt(-2.0 * Math.log(u));
    spare = mag * Math.sin(2.0 * Math.PI * v);
    return mag * Math.cos(2.0 * Math.PI * v);
  };
}

// Read mono 16 kHz WAV (supports PCM16 format=1 and IEEE float32 format=3 directly).
// Falls back to ffmpeg transcoding if format differs.
function readWavFloat(filePath) {
  const buf = fs.readFileSync(filePath);
  if (buf.length < 44 || buf.slice(0, 4).toString('ascii') !== 'RIFF' || buf.slice(8, 12).toString('ascii') !== 'WAVE') {
    throw new Error(`Not a valid RIFF/WAVE file: ${path.basename(filePath)}`);
  }
  let pos = 12;
  let audioFormat = 0;
  let channels = 0;
  let sampleRate = 0;
  let bitsPerSample = 0;
  let dataStart = -1;
  let dataLen = 0;
  while (pos + 8 <= buf.length) {
    const id = buf.slice(pos, pos + 4).toString('ascii');
    const sz = buf.readUInt32LE(pos + 4);
    if (id === 'fmt ' && pos + 8 + 16 <= buf.length) {
      audioFormat = buf.readUInt16LE(pos + 8);
      channels = buf.readUInt16LE(pos + 10);
      sampleRate = buf.readUInt32LE(pos + 12);
      bitsPerSample = buf.readUInt16LE(pos + 22);
    } else if (id === 'data') {
      dataStart = pos + 8;
      dataLen = Math.min(sz, buf.length - dataStart);
      break;
    }
    pos += 8 + sz + (sz % 2);
    if (sz === 0 && id !== 'data') break;
  }
  if (dataStart < 0) throw new Error(`Missing data chunk in WAV: ${path.basename(filePath)}`);

  if (sampleRate === SAMPLE_RATE && channels === 1 && audioFormat === 1 && bitsPerSample === 16) {
    const n = Math.floor(dataLen / 2);
    const out = new Float64Array(n);
    for (let i = 0; i < n; i++) out[i] = buf.readInt16LE(dataStart + i * 2) / 32768.0;
    return { samples: out, sampleRate: SAMPLE_RATE };
  }
  if (sampleRate === SAMPLE_RATE && channels === 1 && audioFormat === 3 && bitsPerSample === 32) {
    const n = Math.floor(dataLen / 4);
    const out = new Float64Array(n);
    for (let i = 0; i < n; i++) out[i] = Math.max(-1, Math.min(1, buf.readFloatLE(dataStart + i * 4)));
    return { samples: out, sampleRate: SAMPLE_RATE };
  }

  // Fallback transcode via ffmpeg into memory
  const res = spawnSync('ffmpeg', [
    '-v', 'error', '-i', filePath,
    '-ar', String(SAMPLE_RATE), '-ac', '1', '-f', 's16le', 'pipe:1',
  ], { maxBuffer: 256 * 1024 * 1024 });
  if (res.status !== 0) {
    throw new Error(`ffmpeg decode failed for ${path.basename(filePath)}: ${String(res.stderr || '')}`);
  }
  const pcm = res.stdout;
  const n = Math.floor(pcm.length / 2);
  const out = new Float64Array(n);
  for (let i = 0; i < n; i++) out[i] = pcm.readInt16LE(i * 2) / 32768.0;
  return { samples: out, sampleRate: SAMPLE_RATE };
}

function encodeWavPcm16(samples, sampleRate = SAMPLE_RATE) {
  const n = samples.length;
  const dataBytes = n * 2;
  const out = Buffer.alloc(44 + dataBytes);
  out.write('RIFF', 0, 'ascii');
  out.writeUInt32LE(36 + dataBytes, 4);
  out.write('WAVEfmt ', 8, 'ascii');
  out.writeUInt32LE(16, 16);
  out.writeUInt16LE(1, 20); // PCM
  out.writeUInt16LE(1, 22); // mono
  out.writeUInt32LE(sampleRate, 24);
  out.writeUInt32LE(sampleRate * 2, 28);
  out.writeUInt16LE(2, 32);
  out.writeUInt16LE(16, 34);
  out.write('data', 36, 'ascii');
  out.writeUInt32LE(dataBytes, 40);
  for (let i = 0; i < n; i++) {
    const clamped = Math.max(-1, Math.min(1, samples[i]));
    const s = clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767);
    out.writeInt16LE(Math.max(-32768, Math.min(32767, s)), 44 + i * 2);
  }
  return out;
}

function writeWavPcm16(filePath, samples, sampleRate = SAMPLE_RATE) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const buf = encodeWavPcm16(samples, sampleRate);
  fs.writeFileSync(filePath, buf);
  return { bytes: buf.length, sha256: sha256Buf(buf), durationSec: Math.round((samples.length / sampleRate) * 1000) / 1000 };
}

function rmsOf(samples) {
  if (!samples || !samples.length) return 0;
  let sum = 0;
  for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
  return Math.sqrt(sum / samples.length);
}

function linearToDbfs(v) {
  return 20 * Math.log10(Math.max(EPS, v));
}

// ITU-T P.56-inspired active speech RMS: 20 ms frames within 25 dB of 95th-percentile frame RMS.
function computeActiveRms(samples, sampleRate = SAMPLE_RATE) {
  const frameSize = Math.max(1, Math.round(sampleRate * 0.02));
  const nFrames = Math.max(1, Math.floor(samples.length / frameSize));
  const frameRms = new Float64Array(nFrames);
  let peak = 0;
  let fullSum = 0;
  for (let i = 0; i < samples.length; i++) {
    const a = Math.abs(samples[i]);
    if (a > peak) peak = a;
    fullSum += samples[i] * samples[i];
  }
  for (let f = 0; f < nFrames; f++) {
    let s = 0;
    const off = f * frameSize;
    for (let j = 0; j < frameSize; j++) {
      const v = samples[off + j];
      s += v * v;
    }
    frameRms[f] = Math.sqrt(s / frameSize);
  }
  const sorted = Array.from(frameRms).sort((a, b) => a - b);
  const p95 = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] || 0;
  const threshold = p95 * Math.pow(10, -25 / 20);
  const activeFrames = new Uint8Array(nFrames);
  let activeSum = 0;
  let activeSamples = 0;
  for (let f = 0; f < nFrames; f++) {
    if (frameRms[f] >= threshold && frameRms[f] > 1e-6) {
      activeFrames[f] = 1;
      const off = f * frameSize;
      for (let j = 0; j < frameSize; j++) {
        const v = samples[off + j];
        activeSum += v * v;
      }
      activeSamples += frameSize;
    }
  }
  const fullRms = Math.sqrt(fullSum / Math.max(1, samples.length));
  const activeRms = activeSamples > 0 ? Math.sqrt(activeSum / activeSamples) : fullRms;
  return {
    activeRms,
    activeDbfs: Math.round(linearToDbfs(activeRms) * 100) / 100,
    fullRms,
    fullDbfs: Math.round(linearToDbfs(fullRms) * 100) / 100,
    peakDbfs: Math.round(linearToDbfs(peak) * 100) / 100,
    activeFraction: Math.round((activeSamples / Math.max(1, samples.length)) * 1000) / 1000,
    frameSize,
    activeFrames,
  };
}

function rmsOnActiveFrames(samples, activeInfo) {
  const { frameSize, activeFrames } = activeInfo;
  let sum = 0;
  let count = 0;
  for (let f = 0; f < activeFrames.length; f++) {
    if (!activeFrames[f]) continue;
    const off = f * frameSize;
    for (let j = 0; j < frameSize && off + j < samples.length; j++) {
      const v = samples[off + j];
      sum += v * v;
      count++;
    }
  }
  if (count === 0) return rmsOf(samples);
  return Math.sqrt(sum / count);
}

// Paul Kellet deterministic pink noise generator (normalized to unit RMS)
function generatePinkNoise(length, seed) {
  const gauss = normalRng(seed);
  const out = new Float64Array(length);
  let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
  for (let i = 0; i < length; i++) {
    const white = gauss();
    b0 = 0.99886 * b0 + white * 0.0555179;
    b1 = 0.99332 * b1 + white * 0.0750759;
    b2 = 0.96900 * b2 + white * 0.1538520;
    b3 = 0.86650 * b3 + white * 0.3104856;
    b4 = 0.55000 * b4 + white * 0.5329522;
    b5 = -0.7616 * b5 - white * 0.0168980;
    out[i] = b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362;
    b6 = white * 0.115926;
  }
  const r = rmsOf(out) || 1;
  for (let i = 0; i < length; i++) out[i] /= r;
  return out;
}

function onePoleLowPass(samples, cutoffHz, sampleRate = SAMPLE_RATE) {
  const rc = 1 / (2 * Math.PI * cutoffHz);
  const dt = 1 / sampleRate;
  const alpha = dt / (rc + dt);
  const out = new Float64Array(samples.length);
  let y = 0;
  for (let i = 0; i < samples.length; i++) {
    y += alpha * (samples[i] - y);
    out[i] = y;
  }
  return out;
}

function onePoleHighPass(samples, cutoffHz, sampleRate = SAMPLE_RATE) {
  const rc = 1 / (2 * Math.PI * cutoffHz);
  const dt = 1 / sampleRate;
  const alpha = rc / (rc + dt);
  const out = new Float64Array(samples.length);
  let y = 0;
  let prevX = 0;
  for (let i = 0; i < samples.length; i++) {
    y = alpha * (y + samples[i] - prevX);
    prevX = samples[i];
    out[i] = y;
  }
  return out;
}

// Generate deterministic distortion/noise waveform normalized to unit RMS.
function generateNoiseProfile(profile, length, seed, cleanSamples = null, sampleRate = SAMPLE_RATE) {
  const rand = mulberry32(seed ^ 0x9e3779b9);
  const out = new Float64Array(length);

  if (profile === 'babble_cafe') {
    const pink = generatePinkNoise(length, seed);
    const band = onePoleLowPass(onePoleHighPass(pink, 280, sampleRate), 3400, sampleRate);
    const freqs = [2.7, 3.9, 5.1, 6.8];
    const phases = freqs.map(() => rand() * 2 * Math.PI);
    for (let i = 0; i < length; i++) {
      const t = i / sampleRate;
      let env = 0;
      for (let k = 0; k < freqs.length; k++) {
        env += 0.5 + 0.5 * Math.sin(2 * Math.PI * freqs[k] * t + phases[k]);
      }
      env = 0.45 + 0.55 * (env / freqs.length);
      out[i] = band[i] * env;
    }
  } else if (profile === 'road_car') {
    const pink = generatePinkNoise(length, seed);
    const rumble = onePoleLowPass(onePoleLowPass(pink, 220, sampleRate), 240, sampleRate);
    const hiss = onePoleHighPass(generatePinkNoise(length, seed ^ 0x51a7), 2200, sampleRate);
    const rRumble = rmsOf(rumble) || 1;
    const rHiss = rmsOf(hiss) || 1;
    const ph1 = rand() * 2 * Math.PI;
    const ph2 = rand() * 2 * Math.PI;
    for (let i = 0; i < length; i++) {
      const t = i / sampleRate;
      const engine = 0.22 * Math.sin(2 * Math.PI * 85 * t + ph1) + 0.12 * Math.sin(2 * Math.PI * 170 * t + ph2);
      out[i] = 0.78 * (rumble[i] / rRumble) + 0.15 * (hiss[i] / rHiss) + engine;
    }
  } else if (profile === 'room_reverb') {
    // Reverb tail (strictly t > 0 early reflections + diffuse late decay RT60 ~ 0.45s) + stationary HVAC floor
    const hvac = onePoleLowPass(generatePinkNoise(length, seed), 900, sampleRate);
    const rHvac = rmsOf(hvac) || 1;
    const wet = new Float64Array(length);
    if (cleanSamples && cleanSamples.length === length) {
      const taps = [
        { delayMs: 14, gain: 0.52 },
        { delayMs: 29, gain: -0.41 },
        { delayMs: 47, gain: 0.34 },
        { delayMs: 71, gain: -0.26 },
      ];
      for (let k = 0; k < 28; k++) {
        const delayMs = 88 + k * 10.5 + rand() * 4.0;
        const decay = Math.exp((-6.9077 * (delayMs / 1000)) / 0.45);
        const sign = rand() < 0.5 ? -1 : 1;
        taps.push({ delayMs, gain: sign * 0.22 * decay });
      }
      for (const tap of taps) {
        const d = Math.round((tap.delayMs / 1000) * sampleRate);
        if (d <= 0 || d >= length) continue;
        for (let i = d; i < length; i++) {
          wet[i] += tap.gain * cleanSamples[i - d];
        }
      }
    }
    const rWet = rmsOf(wet) || 1;
    for (let i = 0; i < length; i++) {
      out[i] = 0.75 * (wet[i] / rWet) + 0.25 * (hvac[i] / rHvac);
    }
  } else if (profile === 'music_bed') {
    // 110 BPM 4-chord warm synth progression (C-Am-F-G) + soft rhythmic pulse
    const chords = [
      [130.81, 164.81, 196.00, 261.63], // C
      [110.00, 164.81, 220.00, 261.63], // Am
      [87.31, 130.81, 174.61, 220.00],  // F
      [98.00, 146.83, 196.00, 246.94],  // G
    ];
    const beatSec = 60 / 110;
    const barSec = beatSec * 4;
    const pink = generatePinkNoise(length, seed ^ 0xbeef);
    for (let i = 0; i < length; i++) {
      const t = i / sampleRate;
      const barIdx = Math.floor(t / barSec) % chords.length;
      const beatPhase = (t % beatSec) / beatSec;
      const pulse = Math.exp(-beatPhase * 7.5);
      const chord = chords[barIdx];
      let pad = 0;
      for (let c = 0; c < chord.length; c++) {
        pad += Math.sin(2 * Math.PI * chord[c] * t) + 0.28 * Math.sin(4 * Math.PI * chord[c] * t);
      }
      const kick = pulse * Math.sin(2 * Math.PI * (55 + 45 * pulse) * t);
      out[i] = 0.18 * pad + 0.35 * kick + 0.04 * pink[i];
    }
  } else {
    throw new Error(`Unknown noise profile: ${profile}`);
  }

  const r = rmsOf(out) || 1;
  for (let i = 0; i < length; i++) out[i] /= r;
  return out;
}

// Mix clean speech and noise at exact active-speech target SNR (dB), avoiding clipping cleanly.
function mixAtSnr(cleanSamples, noiseSamples, targetSnrDb, sampleRate = SAMPLE_RATE) {
  if (cleanSamples.length !== noiseSamples.length) {
    throw new Error('cleanSamples and noiseSamples must have identical length');
  }
  const active = computeActiveRms(cleanSamples, sampleRate);
  const noiseActiveRms = rmsOnActiveFrames(noiseSamples, active);
  if (active.activeRms <= EPS || noiseActiveRms <= EPS) {
    throw new Error('Cannot mix zero-energy clean or noise waveform');
  }
  const scale = active.activeRms / (noiseActiveRms * Math.pow(10, targetSnrDb / 20));
  const rawMixed = new Float64Array(cleanSamples.length);
  let peak = 0;
  for (let i = 0; i < cleanSamples.length; i++) {
    const v = cleanSamples[i] + scale * noiseSamples[i];
    rawMixed[i] = v;
    const a = Math.abs(v);
    if (a > peak) peak = a;
  }
  // Uniform headroom gain preserves exact signal-to-noise ratio without nonlinear clipping distortion.
  const headroom = peak > 0.98 ? 0.98 / peak : 1.0;
  const mixed = new Float64Array(cleanSamples.length);
  const scaledClean = new Float64Array(cleanSamples.length);
  for (let i = 0; i < cleanSamples.length; i++) {
    mixed[i] = rawMixed[i] * headroom;
    scaledClean[i] = cleanSamples[i] * headroom;
  }

  // Round-trip through PCM16 quantization so measured SNR reflects the exact WAV bytes on disk
  const quantizedBuf = encodeWavPcm16(mixed, sampleRate);
  const quantized = new Float64Array(mixed.length);
  const residualNoise = new Float64Array(mixed.length);
  for (let i = 0; i < mixed.length; i++) {
    quantized[i] = quantizedBuf.readInt16LE(44 + i * 2) / 32768.0;
    residualNoise[i] = quantized[i] - scaledClean[i];
  }
  const sigRms = rmsOnActiveFrames(scaledClean, active);
  const resRms = rmsOnActiveFrames(residualNoise, active);
  const measuredSnrDb = Math.round((20 * Math.log10(Math.max(EPS, sigRms) / Math.max(EPS, resRms))) * 100) / 100;
  const mixedStats = computeActiveRms(quantized, sampleRate);

  return {
    mixed: quantized,
    wavBuffer: quantizedBuf,
    targetSnrDb,
    measuredSnrDb,
    snrErrorDb: Math.round(Math.abs(measuredSnrDb - targetSnrDb) * 100) / 100,
    headroomGain: Math.round(headroom * 10000) / 10000,
    cleanActiveDbfs: active.activeDbfs,
    noiseActiveDbfs: Math.round(linearToDbfs(resRms) * 100) / 100,
    mixedActiveDbfs: mixedStats.activeDbfs,
    mixedFullDbfs: mixedStats.fullDbfs,
    peakDbfs: mixedStats.peakDbfs,
  };
}

function normalizeActiveDbfs(samples, targetActiveDbfs, sampleRate = SAMPLE_RATE, { softLimit = false } = {}) {
  const active = computeActiveRms(samples, sampleRate);
  const targetLinear = Math.pow(10, targetActiveDbfs / 20);
  const gain = active.activeRms > EPS ? targetLinear / active.activeRms : 1.0;
  const out = new Float64Array(samples.length);
  let peak = 0;
  for (let i = 0; i < samples.length; i++) {
    let v = samples[i] * gain;
    if (softLimit) {
      // Transparent soft-knee peak limiter above 0.85 so high-crest human speech hits exact target active RMS
      const a = Math.abs(v);
      if (a > 0.85) {
        const sign = v < 0 ? -1 : 1;
        v = sign * (0.85 + 0.13 * Math.tanh((a - 0.85) / 0.13));
      }
    }
    out[i] = v;
    if (Math.abs(v) > peak) peak = Math.abs(v);
  }
  if (!softLimit && peak > 0.98) {
    const clampGain = 0.98 / peak;
    for (let i = 0; i < out.length; i++) out[i] *= clampGain;
  }
  return out;
}

function padSilence(samples, leadSec, trailSec, sampleRate = SAMPLE_RATE) {
  const leadN = Math.round(leadSec * sampleRate);
  const trailN = Math.round(trailSec * sampleRate);
  const out = new Float64Array(leadN + samples.length + trailN);
  out.set(samples, leadN);
  return {
    samples: out,
    speechStartSec: Math.round((leadN / sampleRate) * 1000) / 1000,
    speechEndSec: Math.round(((leadN + samples.length) / sampleRate) * 1000) / 1000,
    durationSec: Math.round((out.length / sampleRate) * 1000) / 1000,
  };
}

function synthesizeMacSay(text, voice, tmpDir, id) {
  fs.mkdirSync(tmpDir, { recursive: true });
  const aiff = path.join(tmpDir, `${id}.aiff`);
  const wav = path.join(tmpDir, `${id}.wav`);
  const sayRes = spawnSync('say', ['-v', voice, text, '-o', aiff], { encoding: 'utf8' });
  if (sayRes.status !== 0 || !fs.existsSync(aiff) || fs.statSync(aiff).size < 256) {
    throw new Error(`macOS say failed for ${id} (voice=${voice}): ${sayRes.stderr || 'empty aiff (run outside sandbox if SpeechSynthesis XPC is blocked)'}`);
  }
  const ffRes = spawnSync('ffmpeg', [
    '-y', '-v', 'error', '-i', aiff,
    '-ar', String(SAMPLE_RATE), '-ac', '1', '-sample_fmt', 's16', wav,
  ], { encoding: 'utf8' });
  try { fs.unlinkSync(aiff); } catch (_) {}
  if (ffRes.status !== 0 || !fs.existsSync(wav) || fs.statSync(wav).size < 256) {
    throw new Error(`ffmpeg convert failed for ${id}: ${ffRes.stderr}`);
  }
  const { samples } = readWavFloat(wav);
  try { fs.unlinkSync(wav); } catch (_) {}
  return samples;
}

function parseArgs(argv) {
  const args = {
    outDir: DEFAULT_OUT_DIR,
    fleursCache: DEFAULT_FLEURS_CACHE,
    ascendCache: DEFAULT_ASCEND_CACHE,
    verifyOnly: false,
    syntheticFallback: false,
  };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--out' && argv[i + 1]) args.outDir = path.resolve(argv[++i]);
    else if (a === '--fleurs-cache' && argv[i + 1]) args.fleursCache = path.resolve(argv[++i]);
    else if (a === '--ascend-cache' && argv[i + 1]) args.ascendCache = path.resolve(argv[++i]);
    else if (a === '--verify-only') args.verifyOnly = true;
    else if (a === '--synthetic-fallback') args.syntheticFallback = true;
    else if (a === '--help' || a === '-h') args.help = true;
  }
  return args;
}

function verifyMaterializedCorpus(outDir) {
  const manifestPath = path.join(outDir, 'MANIFEST.json');
  const sumsPath = path.join(outDir, 'SHA256SUMS');
  const errors = [];
  if (!fs.existsSync(manifestPath)) return [`missing ${manifestPath}`];
  if (!fs.existsSync(sumsPath)) return [`missing ${sumsPath}`];
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const lines = fs.readFileSync(sumsPath, 'utf8').trim().split(/\r?\n/).filter(Boolean);
  const sumMap = new Map();
  for (const ln of lines) {
    const m = /^([0-9a-f]{64})  (.+)$/.exec(ln);
    if (!m) { errors.push(`malformed SHA256SUMS line: ${ln}`); continue; }
    sumMap.set(m[2], m[1]);
  }
  for (const [rel, expected] of sumMap.entries()) {
    const abs = path.join(outDir, rel);
    if (!fs.existsSync(abs)) { errors.push(`missing file: ${rel}`); continue; }
    const got = sha256File(abs);
    if (got !== expected) errors.push(`sha256 mismatch for ${rel}`);
  }
  for (const item of manifest.items || []) {
    if (!sumMap.has(item.wavRel)) errors.push(`manifest item missing from SHA256SUMS: ${item.wavRel}`);
    if (item.bucket === 'B3_snr_noise_ladder') {
      if (typeof item.measuredSnrDb !== 'number' || Math.abs(item.measuredSnrDb - item.targetSnrDb) > manifest.protocol.snrToleranceDb) {
        errors.push(`SNR tolerance breached on ${item.id}: measured=${item.measuredSnrDb} target=${item.targetSnrDb}`);
      }
    }
  }
  return errors;
}

function buildCorpus(opts = {}) {
  const outDir = opts.outDir || DEFAULT_OUT_DIR;
  const fleursCache = opts.fleursCache || DEFAULT_FLEURS_CACHE;
  const ascendCache = opts.ascendCache || DEFAULT_ASCEND_CACHE;
  const syntheticFallback = !!opts.syntheticFallback;

  const ds = JSON.parse(fs.readFileSync(DATASET_PATH, 'utf8'));
  const fleursSet = JSON.parse(fs.readFileSync(FLEURS_SET_PATH, 'utf8'));
  const tmpDir = path.join(outDir, '.tmp-tts');
  fs.mkdirSync(path.join(outDir, 'wavs'), { recursive: true });

  const cleanSamplesMap = new Map();
  const manifestItems = [];

  // ─── Bucket 1: Clean Multilingual ─────────────────────────────────────────
  for (const spec of ds.buckets.B1_clean_multilingual.items) {
    let samples;
    let actualOrigin = spec.audioOrigin;
    if (spec.audioOrigin === 'fleurs-public') {
      const srcPath = path.join(fleursCache, spec.sourceRel);
      if (fs.existsSync(srcPath)) {
        const srcSha = sha256File(srcPath);
        if (spec.sourceSha256 && srcSha !== spec.sourceSha256) {
          throw new Error(`FLEURS source SHA256 mismatch for ${spec.id}: expected ${spec.sourceSha256}, got ${srcSha}`);
        }
        samples = readWavFloat(srcPath).samples;
      } else if (syntheticFallback) {
        samples = synthesizeMacSay(spec.raw, spec.ttsVoice || 'Samantha', tmpDir, spec.id);
        actualOrigin = 'deterministic-tts-synthetic';
      } else {
        throw new Error(`Missing cached FLEURS audio ${spec.sourceRel}. Run "node eval/baselines/asr/fetch-fleurs.js --audio" first or pass --synthetic-fallback.`);
      }
    } else {
      samples = synthesizeMacSay(spec.raw, spec.ttsVoice, tmpDir, spec.id);
    }
    // Normalize clean speech to broadcast -20 dBFS active RMS (raw FLEURS float32 dips to -60 dBFS)
    samples = normalizeActiveDbfs(samples, -20.0, SAMPLE_RATE, { softLimit: true });

    const wavRel = `wavs/B1_clean_multilingual/${spec.id}.wav`;
    const wavInfo = writeWavPcm16(path.join(outDir, wavRel), samples, SAMPLE_RATE);
    const stats = computeActiveRms(samples, SAMPLE_RATE);
    cleanSamplesMap.set(spec.id, { samples, spec, actualOrigin });

    manifestItems.push({
      id: spec.id,
      bucket: 'B1_clean_multilingual',
      track: 'Track-P',
      lang: spec.lang,
      locale: spec.locale,
      metric: spec.metric,
      audioOrigin: actualOrigin,
      sourceId: spec.sourceId || null,
      wavRel,
      bytes: wavInfo.bytes,
      sha256: wavInfo.sha256,
      sampleRate: SAMPLE_RATE,
      durationSec: wavInfo.durationSec,
      activeRmsDbfs: stats.activeDbfs,
      fullRmsDbfs: stats.fullDbfs,
      peakDbfs: stats.peakDbfs,
      snrDb: null,
      noiseProfile: 'clean',
      reference: spec.reference,
      raw: spec.raw,
      entities: spec.entities || [],
    });
  }

  // ─── Bucket 2: Code-Switching ─────────────────────────────────────────────
  for (const spec of ds.buckets.B2_code_switching.items) {
    let samples;
    let actualOrigin = spec.audioOrigin;
    if (spec.audioOrigin === 'ascend-public') {
      const srcPath = path.join(ascendCache, spec.sourceRel);
      if (fs.existsSync(srcPath)) {
        const srcSha = sha256File(srcPath);
        if (spec.sourceSha256 && srcSha !== spec.sourceSha256) {
          throw new Error(`ASCEND source SHA256 mismatch for ${spec.id}: expected ${spec.sourceSha256}, got ${srcSha}`);
        }
        samples = readWavFloat(srcPath).samples;
      } else if (syntheticFallback) {
        samples = synthesizeMacSay(spec.raw, spec.ttsVoice || 'Tingting', tmpDir, spec.id);
        actualOrigin = 'deterministic-tts-synthetic';
      } else {
        throw new Error(`Missing cached ASCEND audio ${spec.sourceRel}. Run fetch-ascend.js first or pass --synthetic-fallback.`);
      }
    } else {
      samples = synthesizeMacSay(spec.raw, spec.ttsVoice || 'Tingting', tmpDir, spec.id);
    }
    samples = normalizeActiveDbfs(samples, -20.0, SAMPLE_RATE, { softLimit: true });

    const wavRel = `wavs/B2_code_switching/${spec.id}.wav`;
    const wavInfo = writeWavPcm16(path.join(outDir, wavRel), samples, SAMPLE_RATE);
    const stats = computeActiveRms(samples, SAMPLE_RATE);
    manifestItems.push({
      id: spec.id,
      bucket: 'B2_code_switching',
      track: 'Track-P',
      lang: spec.lang,
      locale: spec.locale,
      metric: spec.metric,
      audioOrigin: actualOrigin,
      sourceId: spec.sourceId || null,
      wavRel,
      bytes: wavInfo.bytes,
      sha256: wavInfo.sha256,
      sampleRate: SAMPLE_RATE,
      durationSec: wavInfo.durationSec,
      activeRmsDbfs: stats.activeDbfs,
      fullRmsDbfs: stats.fullDbfs,
      peakDbfs: stats.peakDbfs,
      snrDb: null,
      noiseProfile: 'clean',
      reference: spec.reference,
      raw: spec.raw,
      entities: spec.entities || [],
    });
  }

  // ─── Bucket 3: Graded SNR Noise Ladder (20 / 10 / 5 dB) ───────────────────
  for (const anchor of ds.buckets.B3_snr_noise_ladder.anchors) {
    const cleanEntry = cleanSamplesMap.get(anchor.cleanId);
    if (!cleanEntry) throw new Error(`Missing clean anchor ${anchor.cleanId}`);
    for (const snrDb of ds.buckets.B3_snr_noise_ladder.snrLevelsDb) {
      const id = `b3-${anchor.cleanId.replace(/^b1-/, '')}-${anchor.noiseProfile}-snr${snrDb}`;
      const seed = hashSeed(ds.protocol.seed, id, anchor.noiseProfile, snrDb);
      const noise = generateNoiseProfile(anchor.noiseProfile, cleanEntry.samples.length, seed, cleanEntry.samples, SAMPLE_RATE);
      const mix = mixAtSnr(cleanEntry.samples, noise, snrDb, SAMPLE_RATE);
      if (mix.snrErrorDb > ds.protocol.snrToleranceDb) {
        throw new Error(`SNR error ${mix.snrErrorDb} dB exceeds tolerance ${ds.protocol.snrToleranceDb} dB on ${id}`);
      }
      const wavRel = `wavs/B3_snr_noise_ladder/${id}.wav`;
      const dest = path.join(outDir, wavRel);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, mix.wavBuffer);
      manifestItems.push({
        id,
        bucket: 'B3_snr_noise_ladder',
        track: 'Track-P',
        cleanAnchorId: anchor.cleanId,
        lang: cleanEntry.spec.lang,
        locale: cleanEntry.spec.locale,
        metric: cleanEntry.spec.metric,
        audioOrigin: `${cleanEntry.actualOrigin}+deterministic-${anchor.noiseProfile}`,
        sourceId: cleanEntry.spec.sourceId || null,
        wavRel,
        bytes: mix.wavBuffer.length,
        sha256: sha256Buf(mix.wavBuffer),
        sampleRate: SAMPLE_RATE,
        durationSec: Math.round((mix.mixed.length / SAMPLE_RATE) * 1000) / 1000,
        noiseProfile: anchor.noiseProfile,
        noiseSeed: seed,
        targetSnrDb: snrDb,
        measuredSnrDb: mix.measuredSnrDb,
        snrErrorDb: mix.snrErrorDb,
        cleanActiveDbfs: mix.cleanActiveDbfs,
        noiseActiveDbfs: mix.noiseActiveDbfs,
        activeRmsDbfs: mix.mixedActiveDbfs,
        fullRmsDbfs: mix.mixedFullDbfs,
        peakDbfs: mix.peakDbfs,
        headroomGain: mix.headroomGain,
        reference: cleanEntry.spec.reference,
        raw: cleanEntry.spec.raw,
        entities: cleanEntry.spec.entities || [],
      });
    }
  }

  // ─── Bucket 4: Low-Volume (vol 58) & Bilingual Turn-Taking ────────────────
  for (const spec of ds.buckets.B4_vol58_lowlevel_vad_lid.items) {
    const wavRel = `wavs/B4_vol58_lowlevel_vad_lid/${spec.id}.wav`;
    if (spec.kind === 'bilingual-turns') {
      const leadN = Math.round(1.2 * SAMPLE_RATE);
      const chunks = [new Float64Array(leadN)];
      const intervals = [];
      let cursor = leadN;
      for (let ti = 0; ti < spec.turns.length; ti++) {
        const turn = spec.turns[ti];
        const rawTurn = synthesizeMacSay(turn.text, turn.ttsVoice, tmpDir, `${spec.id}-t${ti}`);
        const normTurn = normalizeActiveDbfs(rawTurn, spec.targetActiveDbfs, SAMPLE_RATE, { softLimit: true });
        const startSec = Math.round((cursor / SAMPLE_RATE) * 1000) / 1000;
        const endSec = Math.round(((cursor + normTurn.length) / SAMPLE_RATE) * 1000) / 1000;
        intervals.push({
          turnIndex: ti,
          lang: turn.lang,
          startSec,
          endSec,
          durationSec: Math.round((normTurn.length / SAMPLE_RATE) * 1000) / 1000,
          activeRmsDbfs: computeActiveRms(normTurn, SAMPLE_RATE).activeDbfs,
          text: turn.text,
        });
        chunks.push(normTurn);
        cursor += normTurn.length;
        const gapN = Math.round((turn.gapAfterSec || 1.2) * SAMPLE_RATE);
        chunks.push(new Float64Array(gapN));
        cursor += gapN;
      }
      const total = new Float64Array(cursor);
      let off = 0;
      for (const c of chunks) { total.set(c, off); off += c.length; }
      const wavInfo = writeWavPcm16(path.join(outDir, wavRel), total, SAMPLE_RATE);
      const stats = computeActiveRms(total, SAMPLE_RATE);
      manifestItems.push({
        id: spec.id,
        bucket: 'B4_vol58_lowlevel_vad_lid',
        track: 'Track-R',
        kind: spec.kind,
        linkedIssue: ds.buckets.B4_vol58_lowlevel_vad_lid.linkedIssue,
        lang: spec.lang,
        locale: spec.locale,
        metric: spec.metric,
        audioOrigin: spec.audioOrigin,
        wavRel,
        bytes: wavInfo.bytes,
        sha256: wavInfo.sha256,
        sampleRate: SAMPLE_RATE,
        durationSec: wavInfo.durationSec,
        targetActiveDbfs: spec.targetActiveDbfs,
        activeRmsDbfs: stats.activeDbfs,
        fullRmsDbfs: stats.fullDbfs,
        peakDbfs: stats.peakDbfs,
        speechIntervals: intervals,
        reference: spec.reference,
        raw: spec.raw,
      });
    } else {
      const cleanEntry = cleanSamplesMap.get(spec.sourceCleanId);
      if (!cleanEntry) throw new Error(`Missing clean source ${spec.sourceCleanId} for ${spec.id}`);
      const norm = normalizeActiveDbfs(cleanEntry.samples, spec.targetActiveDbfs, SAMPLE_RATE, { softLimit: true });
      const padded = padSilence(norm, spec.leadSilenceSec || 1.5, spec.trailSilenceSec || 1.5, SAMPLE_RATE);
      const wavInfo = writeWavPcm16(path.join(outDir, wavRel), padded.samples, SAMPLE_RATE);
      const stats = computeActiveRms(norm, SAMPLE_RATE);
      const fullStats = computeActiveRms(padded.samples, SAMPLE_RATE);
      manifestItems.push({
        id: spec.id,
        bucket: 'B4_vol58_lowlevel_vad_lid',
        track: 'Track-R',
        kind: spec.kind,
        linkedIssue: ds.buckets.B4_vol58_lowlevel_vad_lid.linkedIssue,
        sourceCleanId: spec.sourceCleanId,
        lang: spec.lang,
        locale: spec.locale,
        metric: spec.metric,
        audioOrigin: spec.audioOrigin,
        wavRel,
        bytes: wavInfo.bytes,
        sha256: wavInfo.sha256,
        sampleRate: SAMPLE_RATE,
        durationSec: wavInfo.durationSec,
        targetActiveDbfs: spec.targetActiveDbfs,
        activeRmsDbfs: stats.activeDbfs,
        fullRmsDbfs: fullStats.fullDbfs,
        peakDbfs: fullStats.peakDbfs,
        speechIntervals: [
          {
            turnIndex: 0,
            lang: spec.lang,
            startSec: padded.speechStartSec,
            endSec: padded.speechEndSec,
            durationSec: Math.round((padded.speechEndSec - padded.speechStartSec) * 1000) / 1000,
            activeRmsDbfs: stats.activeDbfs,
            text: spec.raw,
          },
        ],
        reference: spec.reference,
        raw: spec.raw,
      });
    }
  }

  // ─── Bucket 5: Long-Audio Stability (> 10 min stitched streams) ───────────
  for (const streamSpec of ds.buckets.B5_long_audio_stability.streams) {
    const langItems = fleursSet.items.filter((it) => it.lang === streamSpec.sourceLang);
    const loaded = [];
    let allPublic = true;
    for (const it of langItems) {
      const rel = `${it.config}/${it.audioName}`;
      const srcPath = path.join(fleursCache, rel);
      if (fs.existsSync(srcPath)) {
        loaded.push({
          sourceId: it.id,
          reference: it.reference,
          raw: it.raw,
          samples: normalizeActiveDbfs(readWavFloat(srcPath).samples, -20.0, SAMPLE_RATE, { softLimit: true }),
        });
      } else if (syntheticFallback) {
        allPublic = false;
        loaded.push({
          sourceId: it.id,
          reference: it.reference,
          raw: it.raw,
          samples: normalizeActiveDbfs(
            synthesizeMacSay(it.raw, streamSpec.sourceLang === 'en' ? 'Samantha' : 'Tingting', tmpDir, `${streamSpec.id}-${it.sentenceId}`),
            -20.0, SAMPLE_RATE, { softLimit: true },
          ),
        });
      } else {
        throw new Error(`Missing FLEURS clip ${rel} for long-audio stream ${streamSpec.id}`);
      }
    }
    const pauses = streamSpec.pausePatternSec || [1.0];
    const parts = [];
    const segments = [];
    let cursor = Math.round(0.8 * SAMPLE_RATE);
    parts.push(new Float64Array(cursor));
    let segIdx = 0;
    while (cursor / SAMPLE_RATE < streamSpec.minDurationSec) {
      const clip = loaded[segIdx % loaded.length];
      const chapter = Math.floor(segIdx / loaded.length) + 1;
      const startSec = Math.round((cursor / SAMPLE_RATE) * 1000) / 1000;
      const endSec = Math.round(((cursor + clip.samples.length) / SAMPLE_RATE) * 1000) / 1000;
      segments.push({
        index: segIdx,
        chapter,
        sourceId: clip.sourceId,
        startSec,
        endSec,
        reference: clip.reference,
      });
      parts.push(clip.samples);
      cursor += clip.samples.length;
      const pauseSec = pauses[segIdx % pauses.length];
      const pauseN = Math.round(pauseSec * SAMPLE_RATE);
      parts.push(new Float64Array(pauseN));
      cursor += pauseN;
      segIdx++;
    }
    const total = new Float64Array(cursor);
    let off = 0;
    for (const p of parts) { total.set(p, off); off += p.length; }
    const wavRel = `wavs/B5_long_audio_stability/${streamSpec.id}.wav`;
    const wavInfo = writeWavPcm16(path.join(outDir, wavRel), total, SAMPLE_RATE);
    const stats = computeActiveRms(total, SAMPLE_RATE);
    const midIdx = Math.floor(segments.length / 2);
    const joiner = streamSpec.lang === 'zh' ? '' : ' ';
    const fullRef = segments.map((s) => s.reference).join(joiner);
    const firstHalfRef = segments.slice(0, midIdx).map((s) => s.reference).join(joiner);
    const secondHalfRef = segments.slice(midIdx).map((s) => s.reference).join(joiner);

    manifestItems.push({
      id: streamSpec.id,
      bucket: 'B5_long_audio_stability',
      track: 'Track-S',
      lang: streamSpec.lang,
      locale: streamSpec.locale,
      metric: streamSpec.metric,
      audioOrigin: allPublic ? streamSpec.audioOrigin : 'deterministic-tts-synthetic-stitched',
      wavRel,
      bytes: wavInfo.bytes,
      sha256: wavInfo.sha256,
      sampleRate: SAMPLE_RATE,
      durationSec: wavInfo.durationSec,
      activeRmsDbfs: stats.activeDbfs,
      fullRmsDbfs: stats.fullDbfs,
      peakDbfs: stats.peakDbfs,
      segmentCount: segments.length,
      midpointSec: segments[midIdx] ? segments[midIdx].startSec : Math.round((wavInfo.durationSec / 2) * 1000) / 1000,
      segments,
      reference: fullRef,
      firstHalfReference: firstHalfRef,
      secondHalfReference: secondHalfRef,
    });
  }

  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_) {}

  const bucketCounts = {};
  const originCounts = {};
  let totalDurationSec = 0;
  let totalBytes = 0;
  for (const it of manifestItems) {
    bucketCounts[it.bucket] = (bucketCounts[it.bucket] || 0) + 1;
    originCounts[it.audioOrigin] = (originCounts[it.audioOrigin] || 0) + 1;
    totalDurationSec += it.durationSec;
    totalBytes += it.bytes;
  }

  const manifest = {
    schema: 'belliedmonkey.bm-bench-asr-corpus-manifest.v1',
    datasetId: ds.id,
    datasetVersion: ds.version,
    datasetSha256: sha256File(DATASET_PATH),
    generatedOn: new Date().toISOString().slice(0, 10),
    audioFormat: ds.audioFormat,
    protocol: ds.protocol,
    summary: {
      totalItems: manifestItems.length,
      bucketCounts,
      originCounts,
      totalDurationSec: Math.round(totalDurationSec * 100) / 100,
      totalBytes,
    },
    items: manifestItems,
  };

  const manifestPath = path.join(outDir, 'MANIFEST.json');
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');

  const checksumRows = manifestItems
    .map((it) => `${it.sha256}  ${it.wavRel}`)
    .concat([`${sha256File(manifestPath)}  MANIFEST.json`])
    .sort((a, b) => a.split('  ')[1].localeCompare(b.split('  ')[1]));
  fs.writeFileSync(path.join(outDir, 'SHA256SUMS'), checksumRows.join('\n') + '\n');

  return { outDir, manifest };
}

function main() {
  const args = parseArgs(process.argv);
  if (args.help) {
    console.log('Usage: node eval/bench/runners/build-asr-corpus.js [--out <dir>] [--verify-only] [--synthetic-fallback]');
    return;
  }
  if (args.verifyOnly) {
    const errs = verifyMaterializedCorpus(args.outDir);
    if (errs.length) {
      console.error('CORPUS VERIFY FAILED:\n' + errs.join('\n'));
      process.exit(1);
    }
    console.log('CORPUS VERIFY OK:', args.outDir);
    return;
  }
  const { manifest } = buildCorpus(args);
  const errs = verifyMaterializedCorpus(args.outDir);
  if (errs.length) {
    console.error('POST-BUILD VERIFY FAILED:\n' + errs.join('\n'));
    process.exit(1);
  }
  console.log(JSON.stringify({
    ok: true,
    datasetId: manifest.datasetId,
    summary: manifest.summary,
  }, null, 2));
}

if (require.main === module) main();

module.exports = {
  SAMPLE_RATE,
  DATASET_PATH,
  hashSeed,
  mulberry32,
  readWavFloat,
  encodeWavPcm16,
  writeWavPcm16,
  rmsOf,
  linearToDbfs,
  computeActiveRms,
  generateNoiseProfile,
  mixAtSnr,
  normalizeActiveDbfs,
  padSilence,
  buildCorpus,
  verifyMaterializedCorpus,
};
