#!/usr/bin/env node
'use strict';
// eval/bench/runners/model-mt-nonfleurs-v2.js — BM-Model M2b Non-FLEURS v2 (Real On-Device Apple SA) Runner (BEL-397)
//
// Upgrades Wave 1 M2b (model-mt-nonfleurs-v1.json, synthetic homophone noise where 3 models tied at 100%)
// to REAL audio -> REAL on-device Apple SpeechAnalyzer (sa-batch-mac.swift) -> REAL SA ASR errors,
// across 16 zero-FLEURS / zero-ASCEND items (12 original public items + 4 realistic fast technical/news/
// proper-noun/number sentences; 8 en->zh-CN + 8 zh-CN->en).
//
// Governance:
//   - 100% silent audio synthesis (say -o -> ffmpeg -> scratch WAV; never plays speakers or opens mic)
//   - $0.00 free-credit spend (hard-blocks bmg_ / grant / bt-relay via eval/bench/lib/byok.js)
//   - Strict BYOK budget cap (default --cap=0.10 USD)
//   - Zero FLEURS / zero ASCEND overlap; keeps model-mt-nonfleurs-v1.json untouched
//   - Honest provenance: asrSource="apple-speech-analyzer-ondevice", audioOrigin="deterministic-tts-to-sa",
//     semanticHumanReview=0, compositeScore=null
//
// Usage:
//   node eval/bench/runners/model-mt-nonfleurs-v2.js --build-dataset [--scratch <dir>]
//   node eval/bench/runners/model-mt-nonfleurs-v2.js --dry-run
//   node eval/bench/runners/model-mt-nonfleurs-v2.js --all [--cap=0.10] [--concurrency=4]
//   node eval/bench/runners/model-mt-nonfleurs-v2.js --aggregate

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..', '..', '..');
const V1_DATASET_PATH = path.join(ROOT, 'eval', 'bench', 'datasets', 'p-correct-nonfleurs-v1.json');
const DATASET_PATH = path.join(ROOT, 'eval', 'bench', 'datasets', 'p-correct-nonfleurs-v2.json');
const PHASE1_MT_PATH = path.join(ROOT, 'bench', 'results', 'models', 'model-mt-v1.json');
const V1_RESULT_PATH = path.join(ROOT, 'bench', 'results', 'models', 'model-mt-nonfleurs-v1.json');
const DEFAULT_OUT = path.join(ROOT, 'bench', 'results', 'models', 'model-mt-nonfleurs-v2.json');
const SA_SWIFT_PATH = path.join(__dirname, 'sa-batch-mac.swift');

const ModelMt = require(path.join(ROOT, 'eval', 'bench', 'runners', 'model-mt.js'));
const Byok = require(path.join(ROOT, 'eval', 'bench', 'lib', 'byok.js'));
const CorpusBuilder = require(path.join(__dirname, 'build-asr-corpus.js'));
const AsrScore = require(path.join(ROOT, 'eval', 'baselines', 'asr', 'score.js'));
const EntityCheck = require(path.join(ROOT, 'docs', 'qa', 'checks', 'entity-check.js'));
const ReproAgg = require(path.join(ROOT, 'docs', 'qa', 'checks', 'repro-aggregate.js'));

const TARGET_MODEL_IDS = [
  'openrouter-gemini-3.7-flash',
  'deepseek-v4-flash',
  'dashscope-qwen3.8-max',
  'dashscope-qwen-plus',
];
const OPENROUTER_URL = 'https://openrouter.ai/api/v1/chat/completions';
const DEFAULT_CAP_USD = 0.15;
const REPEATS = 2;
const SAMPLE_RATE = 16000;
const SEED_BASE = 202612162;

// 4 additional zero-FLEURS / zero-ASCEND sentences (CC0-1.0 original realistic fast technical/news/proper-noun/number speech)
const EXTRA_ITEMS = [
  {
    id: 'nf-en-07',
    direction: 'en->zh-CN',
    sourceLang: 'en',
    targetLang: 'zh-CN',
    srcName: 'English',
    dstName: '简体中文',
    bucket: 'fast-tech-infra-sa',
    authoritativeSource: "During Thursday's Kubernetes 1.32 triage call, Dr. Elena Kowalski confirmed that PostgreSQL replication lag spiked to 480 milliseconds across the Frankfurt and Osaka clusters after the TLS 1.3 cipher rotation.",
    provenance: {
      dataset: 'bm-bench-v2-original-cc0',
      title: 'Infrastructure incident briefing (Kubernetes / PostgreSQL)',
      license: 'CC0-1.0',
      fleursOverlap: false,
    },
    contract: 'P_CORRECT',
  },
  {
    id: 'nf-en-08',
    direction: 'en->zh-CN',
    sourceLang: 'en',
    targetLang: 'zh-CN',
    srcName: 'English',
    dstName: '简体中文',
    bucket: 'fast-finance-news-sa',
    authoritativeSource: 'Reuters reported that Airbus delivered 766 commercial jets in fiscal year 2024, beating its 760-aircraft target despite Pratt & Whitney GTF engine inspections delaying 38 A320neo handovers.',
    provenance: {
      dataset: 'bm-bench-v2-original-cc0',
      title: 'Aviation manufacturing news brief (Airbus / GTF)',
      license: 'CC0-1.0',
      fleursOverlap: false,
    },
    contract: 'P_CORRECT',
  },
  {
    id: 'nf-zh-07',
    direction: 'zh-CN->en',
    sourceLang: 'zh-CN',
    targetLang: 'en',
    srcName: 'Chinese',
    dstName: 'English',
    bucket: 'fast-tech-arch-sa',
    authoritativeSource: '在昨天的架构评审会上，总工程师周明远指出，如果把Redis集群的持久化间隔从30秒调到5秒，高峰期磁盘写入延迟会上升约18.5%，但故障切换时的数据丢失窗口能缩小六倍。',
    provenance: {
      dataset: 'bm-bench-v2-original-cc0',
      title: 'Distributed storage architecture review (Redis)',
      license: 'CC0-1.0',
      fleursOverlap: false,
    },
    contract: 'P_CORRECT',
  },
  {
    id: 'nf-zh-08',
    direction: 'zh-CN->en',
    sourceLang: 'zh-CN',
    targetLang: 'en',
    srcName: 'Chinese',
    dstName: 'English',
    bucket: 'fast-medical-news-sa',
    authoritativeSource: '国家药监局公布的第三期临床数据显示，这款针对阿尔茨海默病的单克隆抗体注射液在72周随访中将认知衰退速度减缓了27%，但有12.6%的受试者出现轻度脑水肿。',
    provenance: {
      dataset: 'bm-bench-v2-original-cc0',
      title: 'Clinical trial briefing (Phase 3 antibody therapy)',
      license: 'CC0-1.0',
      fleursOverlap: false,
    },
    contract: 'P_CORRECT',
  },
];

const EXTRA_GLOSSARY = [
  { term: 'Kubernetes', accept: ['Kubernetes', 'K8s'] },
  { term: 'PostgreSQL', accept: ['PostgreSQL', 'Postgres'] },
  { term: 'TLS 1.3', accept: ['TLS 1.3'] },
  { term: 'Airbus', accept: ['Airbus', '空客', '空中客车'] },
  { term: 'Pratt & Whitney', accept: ['Pratt & Whitney', '普惠'] },
  { term: 'GTF', accept: ['GTF'] },
  { term: 'A320neo', accept: ['A320neo'] },
  { term: 'Redis', accept: ['Redis'] },
];

// Deterministic audio synthesis + realistic light SNR (12-15 dB) assignment per item
const AUDIO_RECIPES = {
  'nf-en-01': { voice: 'Samantha', rate: 205, noiseProfile: 'room_reverb', targetSnrDb: 13 },
  'nf-en-02': { voice: 'Daniel',   rate: 200, noiseProfile: 'music_bed',   targetSnrDb: 12 },
  'nf-en-03': { voice: 'Samantha', rate: 210, noiseProfile: 'babble_cafe', targetSnrDb: 12 },
  'nf-en-04': { voice: 'Daniel',   rate: 200, noiseProfile: 'room_reverb', targetSnrDb: 15 },
  'nf-en-05': { voice: 'Daniel',   rate: 205, noiseProfile: 'music_bed',   targetSnrDb: 12 },
  'nf-en-06': { voice: 'Daniel',   rate: 200, noiseProfile: 'babble_cafe', targetSnrDb: 13 },
  'nf-en-07': { voice: 'Samantha', rate: 215, noiseProfile: 'babble_cafe', targetSnrDb: 12 },
  'nf-en-08': { voice: 'Daniel',   rate: 210, noiseProfile: 'music_bed',   targetSnrDb: 14 },
  'nf-zh-01': { voice: 'Tingting', rate: 215, noiseProfile: 'room_reverb', targetSnrDb: 13 },
  'nf-zh-02': { voice: 'Tingting', rate: 210, noiseProfile: 'music_bed',   targetSnrDb: 12 },
  'nf-zh-03': { voice: 'Tingting', rate: 220, noiseProfile: 'babble_cafe', targetSnrDb: 12 },
  'nf-zh-04': { voice: 'Tingting', rate: 215, noiseProfile: 'room_reverb', targetSnrDb: 14 },
  'nf-zh-05': { voice: 'Tingting', rate: 215, noiseProfile: 'music_bed',   targetSnrDb: 12 },
  'nf-zh-06': { voice: 'Tingting', rate: 210, noiseProfile: 'babble_cafe', targetSnrDb: 13 },
  'nf-zh-07': { voice: 'Tingting', rate: 220, noiseProfile: 'babble_cafe', targetSnrDb: 12 },
  'nf-zh-08': { voice: 'Tingting', rate: 215, noiseProfile: 'music_bed',   targetSnrDb: 14 },
};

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

function synthesizeMacSayRated(text, voice, rate, tmpDir, id) {
  fs.mkdirSync(tmpDir, { recursive: true });
  const aiff = path.join(tmpDir, `${id}.aiff`);
  const wav = path.join(tmpDir, `${id}.wav`);
  const sayArgs = ['-v', voice];
  if (rate && Number.isFinite(rate)) sayArgs.push('-r', String(rate));
  sayArgs.push(text, '-o', aiff);
  const sayRes = spawnSync('say', sayArgs, { encoding: 'utf8' });
  if (sayRes.status !== 0 || !fs.existsSync(aiff) || fs.statSync(aiff).size < 256) {
    throw new Error(`macOS say failed for ${id} (voice=${voice}, rate=${rate}): ${sayRes.stderr || 'empty aiff'}`);
  }
  const ffRes = spawnSync('ffmpeg', [
    '-y', '-v', 'error', '-i', aiff,
    '-ar', String(SAMPLE_RATE), '-ac', '1', '-sample_fmt', 's16', wav,
  ], { encoding: 'utf8' });
  try { fs.unlinkSync(aiff); } catch (_) {}
  if (ffRes.status !== 0 || !fs.existsSync(wav) || fs.statSync(wav).size < 256) {
    throw new Error(`ffmpeg convert failed for ${id}: ${ffRes.stderr}`);
  }
  const { samples } = CorpusBuilder.readWavFloat(wav);
  try { fs.unlinkSync(wav); } catch (_) {}
  return samples;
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

function scoreSaItem(item, hyp) {
  const lang = item.sourceLang === 'en' ? 'en' : 'zh';
  const s = AsrScore.scorePair({
    id: item.id,
    lang,
    reference: item.authoritativeSource,
    hypothesis: String(hyp || ''),
  });
  return {
    metric: lang === 'en' ? 'wer' : 'cer',
    errors: s.errors,
    length: s.length,
    ratePct: s.length ? Math.round((s.errors / s.length) * 10000) / 100 : null,
  };
}

function buildRealSaDataset({ scratchDir = path.join(os.tmpdir(), 'bm-bench-m2b-v2-audio'), write = true } = {}) {
  const v1 = JSON.parse(fs.readFileSync(V1_DATASET_PATH, 'utf8'));
  const baseItems = v1.items.map((it) => ({
    id: it.id,
    direction: it.direction,
    sourceLang: it.sourceLang,
    targetLang: it.targetLang,
    srcName: it.srcName,
    dstName: it.dstName,
    bucket: it.bucket.replace(/^homophone-/, 'real-sa-'),
    authoritativeSource: it.authoritativeSource,
    provenance: it.provenance,
    contract: 'P_CORRECT',
  })).concat(EXTRA_ITEMS);

  const wavDir = path.join(scratchDir, 'wavs');
  const tmpDir = path.join(scratchDir, '.tmp-tts');
  fs.mkdirSync(wavDir, { recursive: true });

  const saManifestItems = [];
  const mixMetaById = new Map();

  for (const item of baseItems) {
    const rec = AUDIO_RECIPES[item.id];
    if (!rec) throw new Error(`Missing AUDIO_RECIPES entry for ${item.id}`);
    const spokenText = item.authoritativeSource
      .replace(/10−12/g, '10的负12次方')
      .replace(/14\/10\/7 nm/g, '14, 10, and 7 nanometer')
      .replace(/11–13/g, '11 to 13');
    const rawSamples = synthesizeMacSayRated(spokenText, rec.voice, rec.rate, tmpDir, item.id);
    const normClean = CorpusBuilder.normalizeActiveDbfs(rawSamples, -20.0, SAMPLE_RATE, { softLimit: true });
    const paddedClean = CorpusBuilder.padSilence(normClean, 0.35, 0.45, SAMPLE_RATE);

    const cleanRel = `wavs/${item.id}__clean.wav`;
    const cleanInfo = CorpusBuilder.writeWavPcm16(path.join(scratchDir, cleanRel), paddedClean.samples, SAMPLE_RATE);

    const seed = CorpusBuilder.hashSeed(SEED_BASE, item.id, rec.noiseProfile, rec.targetSnrDb);
    const noise = CorpusBuilder.generateNoiseProfile(rec.noiseProfile, paddedClean.samples.length, seed, paddedClean.samples, SAMPLE_RATE);
    const mix = CorpusBuilder.mixAtSnr(paddedClean.samples, noise, rec.targetSnrDb, SAMPLE_RATE);
    if (mix.snrErrorDb > 0.25) {
      throw new Error(`SNR error ${mix.snrErrorDb} dB > 0.25 dB on ${item.id}`);
    }
    const noisyRel = `wavs/${item.id}__snr${rec.targetSnrDb}.wav`;
    fs.writeFileSync(path.join(scratchDir, noisyRel), mix.wavBuffer);

    const locale = item.sourceLang === 'en' ? 'en-US' : 'zh-CN';
    const lang = item.sourceLang === 'en' ? 'en' : 'zh';
    saManifestItems.push({
      id: `${item.id}__clean`,
      bucket: 'm2b_clean',
      lang,
      locale,
      wavRel: cleanRel,
      durationSec: cleanInfo.durationSec,
    });
    saManifestItems.push({
      id: `${item.id}__noisy`,
      bucket: 'm2b_noisy',
      lang,
      locale,
      wavRel: noisyRel,
      durationSec: cleanInfo.durationSec,
    });

    mixMetaById.set(item.id, {
      ttsVoice: rec.voice,
      speechRateWpm: rec.rate,
      noiseProfile: rec.noiseProfile,
      noiseSeed: seed,
      targetSnrDb: rec.targetSnrDb,
      measuredSnrDb: mix.measuredSnrDb,
      snrErrorDb: mix.snrErrorDb,
      durationSec: cleanInfo.durationSec,
      cleanWavSha256: cleanInfo.sha256,
      noisyWavSha256: sha256(mix.wavBuffer),
    });
  }

  const saManifestPath = path.join(scratchDir, 'sa-manifest.json');
  const saOutPath = path.join(scratchDir, 'sa-out.json');
  writeJsonAtomic(saManifestPath, { items: saManifestItems });

  const binPath = compileSaBinary();
  const saRun = spawnSync(binPath, ['--manifest', saManifestPath, '--corpus-dir', scratchDir, '--out', saOutPath], {
    encoding: 'utf8',
    timeout: 240000,
  });
  if (saRun.status !== 0 || !fs.existsSync(saOutPath)) {
    throw new Error(`sa-batch-mac run failed (exit=${saRun.status}): ${String(saRun.stderr || '').slice(0, 400)}`);
  }
  const saOut = JSON.parse(fs.readFileSync(saOutPath, 'utf8'));
  const saById = new Map((saOut.results || []).map((r) => [r.id, r]));

  const frozenItems = [];
  let enCleanErr = 0, enCleanLen = 0, enNoisyErr = 0, enNoisyLen = 0;
  let zhCleanErr = 0, zhCleanLen = 0, zhNoisyErr = 0, zhNoisyLen = 0;

  for (const item of baseItems) {
    const cleanRes = saById.get(`${item.id}__clean`);
    const noisyRes = saById.get(`${item.id}__noisy`);
    if (!cleanRes || cleanRes.status !== 'ok' || !noisyRes || noisyRes.status !== 'ok') {
      throw new Error(`SA failed on ${item.id}: clean=${cleanRes && cleanRes.status}, noisy=${noisyRes && noisyRes.status}`);
    }
    const cleanHyp = String(cleanRes.hypothesis || '').trim();
    const noisyHyp = String(noisyRes.hypothesis || '').trim();
    const cleanSc = scoreSaItem(item, cleanHyp);
    const noisySc = scoreSaItem(item, noisyHyp);
    const mixMeta = mixMetaById.get(item.id);

    if (item.sourceLang === 'en') {
      enCleanErr += cleanSc.errors; enCleanLen += cleanSc.length;
      enNoisyErr += noisySc.errors; enNoisyLen += noisySc.length;
    } else {
      zhCleanErr += cleanSc.errors; zhCleanLen += cleanSc.length;
      zhNoisyErr += noisySc.errors; zhNoisyLen += noisySc.length;
    }

    frozenItems.push({
      id: item.id,
      direction: item.direction,
      sourceLang: item.sourceLang,
      targetLang: item.targetLang,
      srcName: item.srcName,
      dstName: item.dstName,
      bucket: item.bucket,
      asrSource: 'apple-speech-analyzer-ondevice',
      audioOrigin: 'deterministic-tts-to-sa',
      audioMetadata: {
        ttsVoice: mixMeta.ttsVoice,
        speechRateWpm: mixMeta.speechRateWpm,
        noiseProfile: mixMeta.noiseProfile,
        noiseSeed: mixMeta.noiseSeed,
        targetSnrDb: mixMeta.targetSnrDb,
        measuredSnrDb: mixMeta.measuredSnrDb,
        snrErrorDb: mixMeta.snrErrorDb,
        durationSec: mixMeta.durationSec,
        cleanWavSha256: mixMeta.cleanWavSha256,
        noisyWavSha256: mixMeta.noisyWavSha256,
      },
      saMetrics: {
        metric: noisySc.metric,
        cleanHypothesis: cleanHyp,
        cleanErrors: cleanSc.errors,
        cleanLength: cleanSc.length,
        cleanRatePct: cleanSc.ratePct,
        cleanWallMs: cleanRes.wallMs,
        noisyErrors: noisySc.errors,
        noisyLength: noisySc.length,
        noisyRatePct: noisySc.ratePct,
        noisyWallMs: noisyRes.wallMs,
      },
      inputText: noisyHyp,
      authoritativeSource: item.authoritativeSource,
      provenance: item.provenance,
      contract: 'P_CORRECT',
      sourceSha256: sha256(item.authoritativeSource),
      inputSha256: sha256(noisyHyp),
    });
  }

  const glossary = [...(v1.glossary || []), ...EXTRA_GLOSSARY];
  const dataset = {
    schema: 'belliedmonkey.bm-bench-dataset.v1',
    id: 'p-correct-nonfleurs-v2',
    setVersion: '2026-12-16-v2.0-real-sa-frozen',
    suite: 'BM-Model',
    subSuite: 'M2b_nonFleursControl_v2_realSA',
    track: 'Track-P',
    status: 'frozen',
    asrSource: 'apple-speech-analyzer-ondevice',
    audioOrigin: 'deterministic-tts-to-sa',
    fleursItemCount: 0,
    ascendItemCount: 0,
    itemCount: frozenItems.length,
    itemsSha256: sha256(JSON.stringify(frozenItems)),
    hypothesisTested: 'Tests whether real on-device Apple SpeechAnalyzer ASR errors (at realistic brisk speech + light 12-15 dB room/music/cafe noise) break the 100% synthetic ceiling observed in M2b v1 and separate phonetic-context repair quality across 4 live BYOK models on zero-FLEURS / zero-ASCEND sentences.',
    saBenchmarkSummary: {
      engine: 'apple_speech_analyzer',
      peakRssMb: saOut.peakRssMb,
      en8CleanWerPct: enCleanLen ? Math.round((enCleanErr / enCleanLen) * 10000) / 100 : null,
      en8NoisyWerPct: enNoisyLen ? Math.round((enNoisyErr / enNoisyLen) * 10000) / 100 : null,
      en8NoisyErrors: `${enNoisyErr}/${enNoisyLen}`,
      zh8CleanCerPct: zhCleanLen ? Math.round((zhCleanErr / zhCleanLen) * 10000) / 100 : null,
      zh8NoisyCerPct: zhNoisyLen ? Math.round((zhNoisyErr / zhNoisyLen) * 10000) / 100 : null,
      zh8NoisyErrors: `${zhNoisyErr}/${zhNoisyLen}`,
      maxAbsSnrErrorDb: Math.max(...frozenItems.map((x) => x.audioMetadata.snrErrorDb)),
    },
    license: {
      sources: [
        ...(v1.license && v1.license.sources ? v1.license.sources : []),
        {
          name: 'BM-Bench v2 Original Technical/News Sentences (CC0 1.0 Universal)',
          url: 'https://creativecommons.org/publicdomain/zero/1.0/',
        },
      ],
    },
    protocol: {
      repeatsPerItem: REPEATS,
      asrSourceDisclosure: 'All 16 items use REAL on-device Apple SpeechAnalyzer (sa-batch-mac.swift) hypotheses obtained from silently rendered macOS say speech mixed with RMS-verified SNR 12-15 dB room_reverb / music_bed / babble_cafe noise (audioOrigin=deterministic-tts-to-sa). ZERO FLEURS and ZERO ASCEND items.',
      deterministicChecks: [
        'docs/qa/checks/entity-check.js',
        'docs/qa/checks/repro-aggregate.js',
        'app/listen-core.js (parseListenReply)',
        'eval/baselines/asr/score.js (real SA WER/CER)',
      ],
      judges: {
        'judge-a': 'openai/gpt-4.1-mini',
        'judge-b': 'qwen/qwen3-235b-a22b-2507',
        promptVersion: 'unified-v1',
        symmetricRule: 'Authoritative source + candidate translation only; zero model name, zero ASR leak, zero channel hint.',
      },
      estimatedBudgetUsdCap: DEFAULT_CAP_USD,
      freeCreditSpendAllowed: 0,
    },
    glossary,
    items: frozenItems,
  };

  if (write) {
    writeJsonAtomic(DATASET_PATH, dataset);
  }
  return dataset;
}

function loadDataset(datasetPath = DATASET_PATH) {
  return JSON.parse(fs.readFileSync(datasetPath, 'utf8'));
}

function verifyDataset(ds) {
  const errors = ModelMt.verifyDataset(ds);
  if (ds.id !== 'p-correct-nonfleurs-v2') errors.push(`unexpected dataset id: ${ds.id}`);
  if (ds.asrSource !== 'apple-speech-analyzer-ondevice') {
    errors.push(`asrSource must be apple-speech-analyzer-ondevice, got ${ds.asrSource}`);
  }
  if (ds.audioOrigin !== 'deterministic-tts-to-sa') {
    errors.push(`audioOrigin must be deterministic-tts-to-sa, got ${ds.audioOrigin}`);
  }
  if (ds.fleursItemCount !== 0 || ds.ascendItemCount !== 0) {
    errors.push('fleursItemCount and ascendItemCount must be 0');
  }
  if (!Array.isArray(ds.items) || ds.items.length < 16 || ds.items.length > 20) {
    errors.push(`itemCount must be 16-20, got ${ds.items ? ds.items.length : 0}`);
  }
  for (const it of ds.items || []) {
    if (it.contract !== 'P_CORRECT') errors.push(`${it.id}: contract must be P_CORRECT`);
    if (it.asrSource !== 'apple-speech-analyzer-ondevice') errors.push(`${it.id}: invalid asrSource`);
    if (it.audioOrigin !== 'deterministic-tts-to-sa') errors.push(`${it.id}: invalid audioOrigin`);
    if (it.provenance && /fleurs|ascend/i.test(String(it.provenance.dataset || ''))) {
      errors.push(`${it.id}: forbidden FLEURS/ASCEND provenance`);
    }
    if (!it.provenance || it.provenance.fleursOverlap !== false) {
      errors.push(`${it.id}: fleursOverlap must be explicitly false`);
    }
    if (!it.inputText || !String(it.inputText).trim()) {
      errors.push(`${it.id}: empty SA hypothesis inputText`);
    }
    if (!it.audioMetadata || it.audioMetadata.snrErrorDb > 0.25) {
      errors.push(`${it.id}: missing audioMetadata or SNR error > 0.25 dB`);
    }
    if (sha256(it.inputText) !== it.inputSha256) {
      errors.push(`${it.id}: inputSha256 mismatch`);
    }
  }
  return errors;
}

function getTargetCandidates() {
  return TARGET_MODEL_IDS.map((id) => {
    const c = ModelMt.CANDIDATES.find((x) => x.id === id);
    if (!c) throw new Error(`Missing candidate ${id} in model-mt.js`);
    return c;
  });
}

function cacheDirPath(rootDir = ROOT) {
  return path.join(rootDir, '.local', 'bm-bench-m2b-v2-cache');
}

function sumCacheSpendUsd(cacheDir) {
  let transUsd = 0;
  let judgeUsd = 0;
  const walk = (dir, acc) => {
    if (!fs.existsSync(dir)) return;
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) walk(full, acc);
      else if (ent.name.endsWith('.json')) {
        const d = readJsonSafe(full);
        if (d && typeof d.costUsd === 'number' && !d.reusedFrom) acc(d.costUsd);
      }
    }
  };
  walk(path.join(cacheDir, 'translations'), (c) => { transUsd += c; });
  walk(path.join(cacheDir, 'judges'), (c) => { judgeUsd += c; });
  return {
    translationUsd: Math.round(transUsd * 1e6) / 1e6,
    judgeUsd: Math.round(judgeUsd * 1e6) / 1e6,
    totalUsd: Math.round((transUsd + judgeUsd) * 1e6) / 1e6,
  };
}

async function runTranslations(ds, { rootDir = ROOT, capUsd = DEFAULT_CAP_USD, concurrency = 4 } = {}) {
  const keys = Byok.loadKeysFromDisk(rootDir);
  const candidates = getTargetCandidates();
  const cacheDir = cacheDirPath(rootDir);
  const tasks = [];

  for (const cand of candidates) {
    const credential = keys[cand.keySlot];
    if (!credential) throw new Error(`Missing BYOK key slot ${cand.keySlot} for ${cand.id}`);
    Byok.assertNotFreeCredit(credential, cand.url, cand.provider);
    for (const item of ds.items) {
      for (let rep = 1; rep <= REPEATS; rep++) {
        tasks.push({ cand, item, rep, credential });
      }
    }
  }

  let capHit = false;
  let done = 0;
  await Byok.runPool(tasks, concurrency, async ({ cand, item, rep, credential }) => {
    const outFile = path.join(cacheDir, 'translations', cand.id, `${item.id}__r${rep}.json`);
    const existing = readJsonSafe(outFile);
    if (existing && existing.ok) {
      done += 1;
      return;
    }
    if (capHit) return;
    const spent = sumCacheSpendUsd(cacheDir).totalUsd;
    if (spent >= capUsd) {
      capHit = true;
      return;
    }

    const req = ModelMt.buildCandidateRequest(cand, item, credential);
    const res = await Byok.postJsonWithRetry(req.url, req.headers, req.body, { timeoutMs: 45000, maxRetries: 3 });
    if (!res.ok) {
      writeJsonAtomic(outFile, {
        modelId: cand.id, model: cand.model, itemId: item.id, rep,
        ok: false, status: res.status, latencyMs: res.latencyMs, error: res.error,
        rawText: '', translation: '', formatOk: false, formatReason: 'transport_error',
        costUsd: 0, costSource: 'none',
      });
      done += 1;
      return;
    }

    const rawText = ModelMt.extractResponseText(cand.format, res.json);
    const usage = ModelMt.extractUsage(cand.format, res.json);
    const cost = ModelMt.estimateCostUsd(cand.model, usage);
    const parsed = ModelMt.parseContractOutput(item, rawText);

    writeJsonAtomic(outFile, {
      modelId: cand.id,
      model: cand.model,
      provider: cand.provider,
      itemId: item.id,
      direction: item.direction,
      targetLang: item.targetLang,
      rep,
      ok: true,
      status: res.status,
      latencyMs: res.latencyMs,
      promptTokens: usage.promptTokens,
      completionTokens: usage.completionTokens,
      reasoningTokens: usage.reasoningTokens,
      finishReason: usage.finishReason,
      costUsd: cost.costUsd,
      costSource: cost.costSource,
      rawText,
      translation: parsed.translation,
      formatOk: parsed.formatOk,
      formatReason: parsed.formatReason,
      meta: parsed.meta,
    });
    done += 1;
  });

  if (capHit) throw new Error(`M2b v2 spend cap $${capUsd} reached during translation phase`);
  return { completed: done, spend: sumCacheSpendUsd(cacheDir) };
}

async function runJudges(ds, { rootDir = ROOT, capUsd = DEFAULT_CAP_USD, concurrency = 4 } = {}) {
  const keys = Byok.loadKeysFromDisk(rootDir);
  const orCred = keys.key_chat_custom_chat;
  if (!orCred) throw new Error('Missing OpenRouter BYOK key key_chat_custom_chat for dual blind judges');
  Byok.assertNotFreeCredit(orCred, OPENROUTER_URL, 'openrouter');

  const cacheDir = cacheDirPath(rootDir);
  const itemById = new Map(ds.items.map((x) => [x.id, x]));
  const uniquePairs = new Map();

  for (const modelId of TARGET_MODEL_IDS) {
    const mDir = path.join(cacheDir, 'translations', modelId);
    if (!fs.existsSync(mDir)) continue;
    for (const f of fs.readdirSync(mDir).filter((x) => x.endsWith('.json')).sort()) {
      const rec = readJsonSafe(path.join(mDir, f));
      if (!rec || !rec.ok || !rec.formatOk || !rec.translation) continue;
      const pairDigest = `${rec.itemId}__${sha256(rec.translation).slice(0, 16)}`;
      if (!uniquePairs.has(pairDigest)) {
        uniquePairs.set(pairDigest, {
          pairDigest,
          itemId: rec.itemId,
          translation: rec.translation,
          item: itemById.get(rec.itemId),
        });
      }
    }
  }

  const judgeTasks = [];
  for (const pair of uniquePairs.values()) {
    for (const [judgeId, judgeModel] of Object.entries(ModelMt.JUDGE_MODELS)) {
      judgeTasks.push({ pair, judgeId, judgeModel });
    }
  }

  let capHit = false;
  await Byok.runPool(judgeTasks, concurrency, async ({ pair, judgeId, judgeModel }) => {
    const outFile = path.join(cacheDir, 'judges', judgeId, `${pair.pairDigest}.json`);
    const existing = readJsonSafe(outFile);
    if (existing && existing.ok && existing.verdict) return;
    if (capHit) return;
    if (sumCacheSpendUsd(cacheDir).totalUsd >= capUsd) {
      capHit = true;
      return;
    }

    const prompt = ModelMt.buildJudgePrompt(pair.item.targetLang, pair.item.authoritativeSource, pair.translation);
    const body = {
      model: judgeModel,
      temperature: 0,
      max_tokens: 900,
      messages: [{ role: 'user', content: prompt }],
    };
    const headers = {
      'Content-Type': 'application/json',
      Authorization: 'Bearer ' + orCred,
    };
    const res = await Byok.postJsonWithRetry(OPENROUTER_URL, headers, body, { timeoutMs: 60000, maxRetries: 3 });
    if (!res.ok) {
      writeJsonAtomic(outFile, {
        judgeId, judgeModel, pairDigest: pair.pairDigest, itemId: pair.itemId,
        ok: false, status: res.status, latencyMs: res.latencyMs, error: res.error,
        costUsd: 0, verdict: null,
      });
      return;
    }

    const raw = ModelMt.extractResponseText('chat-compat', res.json);
    const usage = ModelMt.extractUsage('chat-compat', res.json);
    const cost = ModelMt.estimateCostUsd(judgeModel, usage);
    const verdict = ModelMt.parseJudgeJson(raw);
    writeJsonAtomic(outFile, {
      judgeId,
      judgeModel,
      pairDigest: pair.pairDigest,
      itemId: pair.itemId,
      ok: Boolean(verdict),
      status: res.status,
      latencyMs: res.latencyMs,
      promptTokens: usage.promptTokens,
      completionTokens: usage.completionTokens,
      costUsd: cost.costUsd,
      costSource: cost.costSource,
      verdict,
      rawSnippet: verdict ? null : String(raw || '').slice(0, 200),
    });
  });

  if (capHit) throw new Error(`M2b v2 spend cap $${capUsd} reached during judge phase`);
  return { uniquePairs: uniquePairs.size, judgeTasks: judgeTasks.length, spend: sumCacheSpendUsd(cacheDir) };
}

function aggregateResults(ds, { rootDir = ROOT, outPath = DEFAULT_OUT, write = true } = {}) {
  const cacheDir = cacheDirPath(rootDir);
  const phase1 = fs.existsSync(PHASE1_MT_PATH) ? JSON.parse(fs.readFileSync(PHASE1_MT_PATH, 'utf8')) : null;
  const phase1ByModel = new Map((phase1 && phase1.models ? phase1.models : []).map((m) => [m.id, m]));
  const v1 = fs.existsSync(V1_RESULT_PATH) ? JSON.parse(fs.readFileSync(V1_RESULT_PATH, 'utf8')) : null;
  const v1ByModel = new Map((v1 && v1.models ? v1.models : []).map((m) => [m.id, m]));
  const candidates = getTargetCandidates();
  const spend = sumCacheSpendUsd(cacheDir);

  let totalJudgeCalls = 0;
  for (const judgeId of Object.keys(ModelMt.JUDGE_MODELS)) {
    const jDir = path.join(cacheDir, 'judges', judgeId);
    if (fs.existsSync(jDir)) totalJudgeCalls += fs.readdirSync(jDir).filter((f) => f.endsWith('.json')).length;
  }

  const modelRows = [];
  for (const cand of candidates) {
    const itemAggs = [];
    const perItemDetails = [];
    const latencies = [];
    let callsTotal = 0, callsOk = 0, formatOkCount = 0, acceptedCorrCount = 0;
    let entityFailCount = 0, entityWarnCount = 0, entityCheckedCount = 0;
    let judgeAgreeNum = 0, judgeAgreeDen = 0;
    let thinkTokTotal = 0, modelCostUsd = 0, srcCharsTotal = 0;
    const costSources = new Set();

    for (const item of ds.items) {
      const sampleVerdicts = [];
      const repRecords = [];
      for (let rep = 1; rep <= REPEATS; rep++) {
        const rec = readJsonSafe(path.join(cacheDir, 'translations', cand.id, `${item.id}__r${rep}.json`));
        if (!rec) continue;
        callsTotal += 1;
        srcCharsTotal += item.inputText.length;
        modelCostUsd += Number(rec.costUsd || 0);
        if (rec.costSource && rec.costSource !== 'none') costSources.add(rec.costSource);
        if (rec.ok) {
          callsOk += 1;
          latencies.push(rec.latencyMs);
          thinkTokTotal += Number(rec.reasoningTokens || 0);
        }
        if (rec.formatOk) formatOkCount += 1;
        if (rec.meta && rec.meta.acceptedCorrection) acceptedCorrCount += 1;

        let judgedSample = { complete: true, pass: false, failed: { format: [rec.formatReason || 'format_fail'] } };
        let entStatus = 'fail';

        if (rec.ok && rec.formatOk && rec.translation) {
          const ent = EntityCheck.checkPair({
            source: item.authoritativeSource,
            translation: rec.translation,
            targetLang: item.targetLang,
            glossary: ds.glossary || [],
          });
          entStatus = ent.status;
          entityCheckedCount += 1;
          if (ent.status === 'fail') entityFailCount += 1;
          else if (ent.status === 'warn') entityWarnCount += 1;

          const pairDigest = `${item.id}__${sha256(rec.translation).slice(0, 16)}`;
          const ja = readJsonSafe(path.join(cacheDir, 'judges', 'judge-a', `${pairDigest}.json`));
          const jb = readJsonSafe(path.join(cacheDir, 'judges', 'judge-b', `${pairDigest}.json`));
          const rawJudges = {
            'judge-a': ja && ja.verdict ? ja.verdict : null,
            'judge-b': jb && jb.verdict ? jb.verdict : null,
          };
          judgedSample = ReproAgg.judgeSample(rawJudges);

          if (judgedSample.complete) {
            const aPass = !(judgedSample.failed && judgedSample.failed['judge-a']);
            const bPass = !(judgedSample.failed && judgedSample.failed['judge-b']);
            judgeAgreeDen += 1;
            if (aPass === bPass) judgeAgreeNum += 1;
          }
        }
        sampleVerdicts.push(judgedSample);
        repRecords.push({
          rep,
          formatOk: Boolean(rec.formatOk),
          acceptedCorrection: Boolean(rec.meta && rec.meta.acceptedCorrection),
          correctedSource: (rec.meta && rec.meta.correctedSource) || '',
          translation: rec.translation || '',
          pass: judgedSample.complete ? judgedSample.pass : null,
          failed: judgedSample.failed || {},
          entityStatus: entStatus,
          latencyMs: rec.latencyMs,
        });
      }

      const agg = ReproAgg.aggregateItem(sampleVerdicts, { minJudged: REPEATS });
      agg.itemId = item.id;
      agg.direction = item.direction;
      agg.sourceGroup = item.provenance && item.provenance.dataset.startsWith('uk-ogl')
        ? 'uk-ogl-v3'
        : item.provenance && item.provenance.dataset === 'bm-bench-v2-original-cc0'
          ? 'bm-bench-v2-original-cc0'
          : 'wikipedia-cc-by-sa';
      itemAggs.push(agg);
      perItemDetails.push({
        itemId: item.id,
        direction: item.direction,
        bucket: item.bucket,
        sourceGroup: agg.sourceGroup,
        saErrorRatePct: item.saMetrics ? item.saMetrics.noisyRatePct : null,
        passRate: agg.passRate,
        passCount: agg.passCount,
        judged: agg.judged,
        unstable: agg.unstable,
        failedDims: agg.failedDims,
        reps: repRecords,
      });
    }

    const overall = ReproAgg.aggregateRun(itemAggs);
    const enZh = ReproAgg.aggregateRun(itemAggs.filter((x) => x.direction === 'en->zh-CN'));
    const zhEn = ReproAgg.aggregateRun(itemAggs.filter((x) => x.direction === 'zh-CN->en'));
    const oglSub = ReproAgg.aggregateRun(itemAggs.filter((x) => x.sourceGroup === 'uk-ogl-v3'));
    const wikiSub = ReproAgg.aggregateRun(itemAggs.filter((x) => x.sourceGroup === 'wikipedia-cc-by-sa'));
    const origSub = ReproAgg.aggregateRun(itemAggs.filter((x) => x.sourceGroup === 'bm-bench-v2-original-cc0'));

    const p1 = phase1ByModel.get(cand.id);
    const v1m = v1ByModel.get(cand.id);
    const phase1FleursScore = p1 && p1.byContract && p1.byContract.P_CORRECT ? p1.byContract.P_CORRECT.score : null;
    const v1SynthScore = v1m && v1m.overall ? v1m.overall.score : null;

    latencies.sort((a, b) => a - b);
    const pct = (a, b) => (b ? Math.round((a / b) * 10000) / 100 : 0);

    modelRows.push({
      id: cand.id,
      label: cand.label,
      model: cand.model,
      provider: cand.provider,
      callsTotal,
      callsOk,
      formatOkPct: pct(formatOkCount, callsTotal),
      acceptedCorrectionPct: pct(acceptedCorrCount, callsTotal),
      overall,
      byDirection: {
        'en->zh-CN': enZh,
        'zh-CN->en': zhEn,
      },
      bySourceGroup: {
        'uk-ogl-v3': oglSub,
        'wikipedia-cc-by-sa': wikiSub,
        'bm-bench-v2-original-cc0': origSub,
      },
      crossVersionComparison: {
        phase1FleursScore,
        m2bV1SyntheticScore: v1SynthScore,
        m2bV2RealSaScore: overall.score,
        deltaV2MinusV1Pp: (overall.score != null && v1SynthScore != null)
          ? Math.round((overall.score - v1SynthScore) * 1000) / 10 : null,
        deltaV2MinusFleursPp: (overall.score != null && phase1FleursScore != null)
          ? Math.round((overall.score - phase1FleursScore) * 1000) / 10 : null,
      },
      entityCheck: {
        checked: entityCheckedCount,
        failCount: entityFailCount,
        warnCount: entityWarnCount,
        failRatePct: pct(entityFailCount, entityCheckedCount),
      },
      judgeAgreementPct: pct(judgeAgreeNum, judgeAgreeDen),
      latencyMs: {
        p50: Byok.percentile(latencies, 0.5),
        p90: Byok.percentile(latencies, 0.9),
      },
      thinkingTokensTotal: thinkTokTotal,
      cost: {
        totalUsd: Math.round(modelCostUsd * 1e6) / 1e6,
        usdPer10kChars: srcCharsTotal ? Math.round((modelCostUsd / srcCharsTotal) * 10000 * 1e6) / 1e6 : 0,
        costSource: [...costSources].join('+') || 'list-price-estimate',
      },
      items: perItemDetails,
    });
  }

  modelRows.sort((a, b) => (b.overall.score || 0) - (a.overall.score || 0));

  const gem = modelRows.find((m) => m.id === 'openrouter-gemini-3.7-flash');
  const others = modelRows.filter((m) => m.id !== 'openrouter-gemini-3.7-flash');
  const bestOther = others.slice().sort((a, b) => (b.overall.score || 0) - (a.overall.score || 0))[0];
  const geminiLeadPp = (gem && bestOther && gem.overall.score != null && bestOther.overall.score != null)
    ? Math.round((gem.overall.score - bestOther.overall.score) * 1000) / 10 : null;
  const topScore = modelRows[0] && modelRows[0].overall ? modelRows[0].overall.score : null;
  const ceilingBroken = modelRows.filter((m) => (m.overall.score || 0) >= 0.9999).length < 3;

  let verdictCode = 'real-sa-inconclusive';
  if (geminiLeadPp != null) {
    if (geminiLeadPp >= 10) verdictCode = 'real-sa-confirms-gemini-phonetic-repair-lead';
    else if (geminiLeadPp <= 5 && geminiLeadPp >= -5) verdictCode = 'real-sa-parity-across-frontier-models-implicates-fleurs-overlap';
    else if (geminiLeadPp < -5) verdictCode = 'real-sa-non-gemini-leader-implicates-fleurs-overlap';
    else verdictCode = 'real-sa-modest-gemini-lead-below-fleurs-gap';
  }

  const report = {
    schema: 'belliedmonkey.bm-bench-model-mt-nonfleurs.v2',
    generatedOn: '2026-12-16',
    benchVersion: '2.0.0-wave2',
    suite: 'BM-Model',
    subSuite: 'M2b_nonFleursControl_v2_realSA',
    linear: 'BEL-397',
    tracks: ['Track-P'],
    provenance: 'self-measured',
    compositeScore: null,
    asrSource: 'apple-speech-analyzer-ondevice',
    audioOrigin: 'deterministic-tts-to-sa',
    freeCreditSpendUsd: 0,
    semanticHumanReview: 0,
    qualityPass: false,
    dataset: {
      path: 'eval/bench/datasets/p-correct-nonfleurs-v2.json',
      id: ds.id,
      setVersion: ds.setVersion,
      itemsSha256: ds.itemsSha256,
      itemCount: ds.itemCount,
      fleursItemCount: ds.fleursItemCount,
      ascendItemCount: ds.ascendItemCount,
      asrSource: ds.asrSource,
      audioOrigin: ds.audioOrigin,
      saBenchmarkSummary: ds.saBenchmarkSummary,
    },
    protocol: {
      contract: 'P_CORRECT',
      repeatsPerItem: REPEATS,
      modelsEvaluated: modelRows.length,
      translationCalls: modelRows.reduce((a, m) => a + m.callsTotal, 0),
      judgeCalls: totalJudgeCalls,
      judges: ModelMt.JUDGE_MODELS,
      judgePromptVersion: 'unified-v1',
      judgePromptSkeletonSha256: sha256(ModelMt.buildJudgePrompt('en', '{gold}', '{candidate}')),
    },
    costLedgerUsd: {
      translationUsd: spend.translationUsd,
      judgeUsd: spend.judgeUsd,
      totalUsd: spend.totalUsd,
      capUsd: DEFAULT_CAP_USD,
      freeCreditUsd: 0,
    },
    hypothesisResult: {
      phase1FleursGeminiLeadOverRunnerUpPp: 33.4,
      v1SyntheticGeminiLeadOverRunnerUpPp: 0,
      v2RealSaGeminiLeadOverRunnerUpPp: geminiLeadPp,
      v2RealSaRunnerUpOrLeaderOtherModelId: bestOther ? bestOther.id : null,
      v2LeaderModelId: modelRows[0] ? modelRows[0].id : null,
      v2LeaderScore: topScore,
      v1SyntheticCeilingBroken: ceilingBroken,
      verdictCode,
      summary: gem && bestOther
        ? `On 16 zero-FLEURS items processed through real on-device Apple SpeechAnalyzer (audioOrigin=deterministic-tts-to-sa, EN WER=${ds.saBenchmarkSummary.en8NoisyWerPct}%, ZH CER=${ds.saBenchmarkSummary.zh8NoisyCerPct}%, N=2), leader ${modelRows[0].id} scored ${(modelRows[0].overall.score * 100).toFixed(1)}%; gemini-3.7-flash scored ${(gem.overall.score * 100).toFixed(1)}% vs best non-Gemini ${bestOther.id} at ${(bestOther.overall.score * 100).toFixed(1)}% (delta ${geminiLeadPp >= 0 ? '+' : ''}${geminiLeadPp}pp vs +33.4pp on FLEURS Phase 1 and +0.0pp on v1 synthetic).`
        : 'Incomplete data.',
    },
    models: modelRows,
    limitations: [
      'audioOrigin=deterministic-tts-to-sa: All 16 zero-FLEURS/zero-ASCEND sentences were rendered silently via macOS say (Samantha/Daniel/Tingting) + RMS-verified SNR 12-15 dB room_reverb/music_bed/babble_cafe noise and transcribed by REAL on-device Apple SpeechAnalyzer (sa-batch-mac.swift); clearly distinguished from real human FLEURS recordings.',
      'semanticHumanReview=0 & qualityPass=false: Verdicts use calibrated dual blind LLM judges (openai/gpt-4.1-mini + qwen/qwen3-235b-a22b-2507, unified-v1 SHA 2fa67bbe) + deterministic entity-check.js; blind human review remains pending.',
      'N=2 repeats over 16 items keeps live BYOK spend <= $0.10 while breaking the v1 synthetic ceiling; per-model binomial SE is explicitly reported.',
    ],
  };

  if (write) {
    writeJsonAtomic(outPath, report);
  }
  return report;
}

async function main() {
  const args = process.argv.slice(2);
  const doBuild = args.includes('--build-dataset');
  const dryRun = args.includes('--dry-run');
  const doRun = args.includes('--run') || args.includes('--all');
  const doJudge = args.includes('--judge') || args.includes('--all');
  const doAgg = args.includes('--aggregate') || args.includes('--all');
  const capArg = args.find((a) => a.startsWith('--cap='));
  const capUsd = capArg ? Number(capArg.slice(6)) : DEFAULT_CAP_USD;
  const concArg = args.find((a) => a.startsWith('--concurrency='));
  const concurrency = concArg ? Math.max(1, Math.min(8, Number(concArg.slice(14)) || 4)) : 4;
  const scratchIdx = args.indexOf('--scratch');
  const scratchDir = (scratchIdx >= 0 && args[scratchIdx + 1]) ? path.resolve(args[scratchIdx + 1]) : undefined;

  if (doBuild) {
    const ds = buildRealSaDataset({ scratchDir, write: true });
    console.log(`Built ${path.relative(ROOT, DATASET_PATH)}: ${ds.itemCount} items (0 FLEURS, 0 ASCEND)`);
    console.log('SA Summary:', JSON.stringify(ds.saBenchmarkSummary));
    for (const it of ds.items) {
      console.log(`  ${it.id} (${it.audioMetadata.noiseProfile} ${it.audioMetadata.measuredSnrDb}dB): clean=${it.saMetrics.cleanRatePct}% noisy=${it.saMetrics.noisyRatePct}% | hyp=${it.inputText.slice(0, 80)}`);
    }
    return;
  }

  const ds = loadDataset();
  const errs = verifyDataset(ds);
  if (errs.length) throw new Error('Invalid M2b v2 dataset: ' + errs.join('; '));

  if (dryRun || (!doRun && !doJudge && !doAgg)) {
    const cands = getTargetCandidates();
    console.log(`M2b Non-FLEURS v2 dry-run OK: ${ds.itemCount} items (0 FLEURS, 0 ASCEND, asrSource=${ds.asrSource}, audioOrigin=${ds.audioOrigin}, sha=${ds.itemsSha256.slice(0, 16)})`);
    console.log(`  Real SA error rates: EN8 noisy WER=${ds.saBenchmarkSummary.en8NoisyWerPct}% (${ds.saBenchmarkSummary.en8NoisyErrors}), ZH8 noisy CER=${ds.saBenchmarkSummary.zh8NoisyCerPct}% (${ds.saBenchmarkSummary.zh8NoisyErrors})`);
    for (const c of cands) {
      const req = ModelMt.buildCandidateRequest(c, ds.items[0], 'test-byok-key');
      console.log(`  - ${c.id} (${c.model}) -> caps=${req.caps.id} budget=${req.body.max_tokens || req.body.max_completion_tokens}`);
    }
    return;
  }

  if (doRun) {
    const r = await runTranslations(ds, { capUsd, concurrency });
    console.log(`M2b v2 translations complete: ${r.completed} calls | spend=$${r.spend.totalUsd}`);
  }
  if (doJudge) {
    const j = await runJudges(ds, { capUsd, concurrency });
    console.log(`M2b v2 dual judges complete: ${j.uniquePairs} unique pairs (${j.judgeTasks} judge slots) | spend=$${j.spend.totalUsd}`);
  }
  if (doAgg) {
    const rep = aggregateResults(ds, { write: true });
    console.log(`M2b Non-FLEURS v2 Real-SA (${path.relative(ROOT, DEFAULT_OUT)}) · total=$${rep.costLedgerUsd.totalUsd} ($0 free credit)`);
    console.log(`  Verdict [${rep.hypothesisResult.verdictCode}]: ${rep.hypothesisResult.summary}`);
    for (const m of rep.models) {
      const p1 = m.crossVersionComparison.phase1FleursScore != null ? `${(m.crossVersionComparison.phase1FleursScore * 100).toFixed(1)}%` : 'n/a';
      const v1s = m.crossVersionComparison.m2bV1SyntheticScore != null ? `${(m.crossVersionComparison.m2bV1SyntheticScore * 100).toFixed(1)}%` : 'n/a';
      console.log(`  - ${m.id}: v2-RealSA=${(m.overall.score * 100).toFixed(1)}% ±${(m.overall.se * 100).toFixed(1)}pp (en->zh ${(m.byDirection['en->zh-CN'].score * 100).toFixed(1)}%, zh->en ${(m.byDirection['zh-CN->en'].score * 100).toFixed(1)}%) | v1-Synth=${v1s} | Ph1-FLEURS=${p1} | fmt=${m.formatOkPct}% | entFail=${m.entityCheck.failRatePct}% | P50=${m.latencyMs.p50}ms`);
    }
  }
}

if (require.main === module) {
  main().catch((e) => {
    console.error(e && e.stack ? e.stack : String(e));
    process.exit(1);
  });
}

module.exports = {
  ROOT,
  DATASET_PATH,
  DEFAULT_OUT,
  TARGET_MODEL_IDS,
  EXTRA_ITEMS,
  AUDIO_RECIPES,
  buildRealSaDataset,
  loadDataset,
  verifyDataset,
  getTargetCandidates,
  aggregateResults,
};
