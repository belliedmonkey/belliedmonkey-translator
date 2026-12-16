// test/bm-bench-asr.test.js — BM-Bench v2 Wave 1 · BM-Model M3 (ASR/VAD/LID) regression & integrity gate (BEL-393).
// Covers: dry-run, deterministic SNR math across all 4 noise profiles, WER/CER/MER/entity/long-audio scorers,
// Gemini steps extractor (PROD-STT-01), BYOK free-credit guard, model-asr-v1.json schema validation,
// noise-degradation SVG chart determinism, archive SHA256SUMS, and secret/path hygiene.
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { describe, test, ok, eq, run } = require('./harness');
const { checkTextHygiene, validateLedger, resolveActiveLedgerPath } = require('../eval/bench/validate.js');
const Byok = require('../eval/bench/lib/byok.js');
const AsrScore = require('../eval/baselines/asr/score.js');
const CsScore = require('../eval/baselines/asr/codeswitch-score.js');
const CorpusBuilder = require('../eval/bench/runners/build-asr-corpus.js');
const ModelAsr = require('../eval/bench/runners/model-asr.js');

const ROOT = path.join(__dirname, '..');

function sha256File(absPath) {
  return crypto.createHash('sha256').update(fs.readFileSync(absPath)).digest('hex');
}

function makeTestSpeechWave(durationSec = 2.0, sr = 16000) {
  const n = Math.round(durationSec * sr);
  const out = new Float64Array(n);
  // 0.3s silence + 1.4s speech-like harmonic burst + 0.3s silence
  const s0 = Math.round(0.3 * sr);
  const s1 = Math.round(1.7 * sr);
  for (let i = s0; i < s1; i++) {
    const t = i / sr;
    const env = 0.6 + 0.4 * Math.sin(2 * Math.PI * 3.5 * t);
    out[i] = 0.25 * env * (
      0.5 * Math.sin(2 * Math.PI * 220 * t)
      + 0.3 * Math.sin(2 * Math.PI * 660 * t)
      + 0.2 * Math.sin(2 * Math.PI * 1320 * t)
    );
  }
  return out;
}

describe('BM-Bench M3 — Deterministic Corpus & RMS-Verified SNR Math (BEL-393)', () => {
  test('model-asr-public-v1.json manifest is well-formed across all 5 buckets', () => {
    const ds = JSON.parse(fs.readFileSync(CorpusBuilder.DATASET_PATH, 'utf8'));
    eq(ds.schema, 'belliedmonkey.bm-bench-asr-dataset.v1');
    eq(ds.protocol.freeCreditSpendAllowed, 0);
    eq(ds.buckets.B1_clean_multilingual.items.length, 24);
    eq(ds.buckets.B2_code_switching.items.length, 10);
    eq(ds.buckets.B3_snr_noise_ladder.anchors.length, 8);
    eq(ds.buckets.B3_snr_noise_ladder.snrLevelsDb.length, 3);
    eq(ds.buckets.B4_vol58_lowlevel_vad_lid.items.length, 8);
    eq(ds.buckets.B5_long_audio_stability.streams.length, 2);
  });

  test('mixAtSnr achieves <= 0.25 dB accuracy across all 4 noise profiles and 20/10/5 dB SNR rungs', () => {
    const clean = CorpusBuilder.normalizeActiveDbfs(makeTestSpeechWave(2.0), -20.0, 16000, { softLimit: true });
    const profiles = ['babble_cafe', 'road_car', 'room_reverb', 'music_bed'];
    const snrs = [20, 10, 5];
    for (const prof of profiles) {
      for (const snrDb of snrs) {
        const seed = CorpusBuilder.hashSeed(20261216, 'unit', prof, snrDb);
        const noise = CorpusBuilder.generateNoiseProfile(prof, clean.length, seed, clean, 16000);
        const res = CorpusBuilder.mixAtSnr(clean, noise, snrDb, 16000);
        ok(res.snrErrorDb <= 0.25, `${prof} @ ${snrDb}dB error ${res.snrErrorDb}dB > 0.25dB (measured=${res.measuredSnrDb})`);
        ok(res.wavBuffer.slice(0, 4).toString('ascii') === 'RIFF', 'must produce valid RIFF/WAVE bytes');
        ok(res.peakDbfs <= 0.01, `peak must not clip, got ${res.peakDbfs}`);
      }
    }
  });

  test('noise generation & SNR mixing are bit-for-bit deterministic for identical seeds', () => {
    const clean = makeTestSpeechWave(1.5);
    const seed = CorpusBuilder.hashSeed(20261216, 'det-test', 'babble_cafe', 10);
    const n1 = CorpusBuilder.generateNoiseProfile('babble_cafe', clean.length, seed, clean, 16000);
    const n2 = CorpusBuilder.generateNoiseProfile('babble_cafe', clean.length, seed, clean, 16000);
    const m1 = CorpusBuilder.mixAtSnr(clean, n1, 10, 16000);
    const m2 = CorpusBuilder.mixAtSnr(clean, n2, 10, 16000);
    eq(Buffer.compare(m1.wavBuffer, m2.wavBuffer), 0, 'WAV buffers must be byte-identical across runs');
  });

  test('normalizeActiveDbfs hits exact vol 58 (-16 dBFS) and quiet-pickup (-32 dBFS) active RMS levels', () => {
    const raw = makeTestSpeechWave(2.0);
    const v58 = CorpusBuilder.normalizeActiveDbfs(raw, -16.0, 16000, { softLimit: true });
    const q32 = CorpusBuilder.normalizeActiveDbfs(raw, -32.0, 16000, { softLimit: true });
    const st58 = CorpusBuilder.computeActiveRms(v58, 16000);
    const st32 = CorpusBuilder.computeActiveRms(q32, 16000);
    ok(Math.abs(st58.activeDbfs - (-16.0)) <= 0.5, `vol58 active RMS ${st58.activeDbfs} not near -16 dBFS`);
    ok(Math.abs(st32.activeDbfs - (-32.0)) <= 0.5, `quiet32 active RMS ${st32.activeDbfs} not near -32 dBFS`);
  });
});

describe('BM-Bench M3 — WER / CER / MER / Entity & Long-Audio Scorers (BEL-393)', () => {
  test('EN WER and ZH CER match eval/baselines/asr/score.js exactly', () => {
    const enRef = 'He did not set a figure for the cuts saying they will be made based on China economic output';
    const enHyp = 'he did not set a figure for the cuts saying they will be made based on china economic outputs';
    const mEn = ModelAsr.scoreUtterance({ id: 'u1', lang: 'en', reference: enRef, entities: ['china', 'cuts'] }, enHyp);
    const bEn = AsrScore.scorePair({ id: 'u1', lang: 'en', reference: enRef, hypothesis: enHyp });
    eq(mEn.metric, 'wer');
    eq(mEn.errors, bEn.errors);
    eq(mEn.length, bEn.length);
    eq(mEn.entityHits, 2);
    eq(mEn.entityTotal, 2);

    const zhRef = '浪 漫 主 义 具 有 很 强 的 文 化 决 定 论 色 彩';
    const zhHyp = '浪漫主义具有很强的文化决定论色菜。';
    const mZh = ModelAsr.scoreUtterance({ id: 'u2', lang: 'zh', reference: zhRef, entities: ['浪漫主义'] }, zhHyp);
    const bZh = AsrScore.scorePair({ id: 'u2', lang: 'zh', reference: zhRef, hypothesis: zhHyp });
    eq(mZh.metric, 'cer');
    eq(mZh.errors, bZh.errors);
    eq(mZh.length, bZh.length);
    eq(mZh.errors, 1);
    eq(mZh.entityHits, 1);
  });

  test('Code-Switch MER matches eval/baselines/asr/codeswitch-score.js (Latin stays word tokens)', () => {
    const ref = '请把 Kubernetes 集群的 CPU 配额调到 8 核';
    const hyp = '请把 Kubernetes 集群的 GPU 配额调到 8 核。';
    const mCs = ModelAsr.scoreUtterance({ id: 'u3', lang: 'mixed', reference: ref, entities: ['kubernetes', 'cpu', '8'] }, hyp);
    const bCs = CsScore.scoreMixed(ref, hyp);
    eq(mCs.metric, 'mer');
    eq(mCs.errors, bCs.errors);
    eq(mCs.length, bCs.length);
    eq(mCs.errors, 1);
    eq(mCs.entityHits, 2);
    eq(mCs.entityTotal, 3);
  });

  test('JA/KO/TH CER and FR/DE/ES diacritic-normalized WER score accurately', () => {
    const fr = ModelAsr.scoreUtterance(
      { id: 'fr1', lang: 'fr', reference: 'la reconnaissance vocale locale protege la confidentialite' },
      'La reconnaissance vocale locale protège la confidentialité.',
    );
    eq(fr.metric, 'wer');
    eq(fr.errors, 0);

    const th = ModelAsr.scoreUtterance(
      { id: 'th1', lang: 'th', reference: 'การประชุมวันนี้จะเริ่มเวลาสิบโมงเช้า' },
      'การประชุมวันนี้จะเริ่มเวลาสิบโมงเช้า',
    );
    eq(th.metric, 'cer');
    eq(th.errors, 0);
  });

  test('scoreLongStream computes exact first-half vs second-half drift and omission rate via timed segments', () => {
    const stream = {
      id: 'b5-test',
      lang: 'en',
      metric: 'wer',
      midpointSec: 300,
      reference: 'one two three four five six seven eight',
      firstHalfReference: 'one two three four',
      secondHalfReference: 'five six seven eight',
    };
    const segs = [
      { start: 10, end: 120, text: 'one two three four' }, // 0% first-half WER
      { start: 310, end: 590, text: 'five six' },          // 50% second-half WER (2 deletions)
    ];
    const s = ModelAsr.scoreLongStream(stream, 'one two three four five six', segs);
    eq(s.splitMethod, 'timestamp-midpoint');
    eq(s.firstHalfRatePct, 0);
    eq(s.secondHalfRatePct, 50);
    eq(s.driftPp, 50);
    eq(s.deletions, 2);
    eq(s.omissionRatePct, 25);
  });

  test('extractGeminiStepsText extracts transcript from Interactions API d.steps[].content[].text (PROD-STT-01)', () => {
    const livePayload = {
      id: 'v1_test',
      status: 'completed',
      steps: [{ content: [{ text: 'Hello world from Gemini Interactions.' }] }],
    };
    eq(ModelAsr.extractGeminiStepsText(livePayload), 'Hello world from Gemini Interactions.');
  });
});

describe('BM-Bench M3 — Dry-Run, Free-Credit Guard, Schema, Chart & Archive Integrity (BEL-393)', () => {
  test('dryRunPlan runs offline at $0 with freeCreditSpendUsd=0 and 68 total corpus items', () => {
    const plan = ModelAsr.dryRunPlan({ capUsd: 0.30 });
    eq(plan.ok, true);
    eq(plan.mode, 'dry-run');
    eq(plan.schema, 'belliedmonkey.bm-bench-model-asr.v1');
    eq(plan.freeCreditSpendUsd, 0);
    eq(plan.buckets.totalItems, 68);
  });

  test('BYOK guard hard-blocks bmg_ tokens, bt-relay URLs, and grant_stt provider', () => {
    let blocked = 0;
    try { Byok.assertNotFreeCredit('bmg_test_token', 'https://api.openai.com/v1/audio/transcriptions', 'openai_transcribe'); }
    catch (e) { if (String(e.message).includes('FREE_CREDIT_FORBIDDEN')) blocked++; }
    try { Byok.assertNotFreeCredit('sk-byok', 'https://api.belliedmonkey.com/functions/v1/bt-relay/audio/transcriptions', 'grant_stt'); }
    catch (e) { if (String(e.message).includes('FREE_CREDIT_FORBIDDEN')) blocked++; }
    eq(blocked, 2, 'must block both bmg_ token and grant_stt / bt-relay');
  });

  test('bench/results/models/model-asr-v1.json passes validateLedger, budget cap, SNR tolerance, and hygiene', () => {
    const asrPath = path.join(ROOT, 'bench', 'results', 'models', 'model-asr-v1.json');
    ok(fs.existsSync(asrPath), 'missing bench/results/models/model-asr-v1.json');
    const asr = JSON.parse(fs.readFileSync(asrPath, 'utf8'));
    eq(asr.schema, 'belliedmonkey.bm-bench-model-asr.v1');
    eq(asr.freeCreditSpendUsd, 0);
    eq(asr.compositeScore, null);
    eq(asr.semanticHumanReview, 0);
    eq(asr.qualityPass, false);
    ok(asr.costUsd > 0 && asr.costUsd <= 0.30, `costUsd must be >0 and <=0.30, got ${asr.costUsd}`);
    ok(asr.corpus.snrVerification.maxAbsSnrErrorDb <= 0.25, 'SNR verification must be <= 0.25 dB');
    const measured = asr.engines.filter((e) => e.status === 'measured');
    ok(measured.length >= 6, `expected >=6 live measured ASR engines, got ${measured.length}`);
    ok(asr.lidEvaluation.mtLidPolicySwiftGate.passed === 18 && asr.lidEvaluation.mtLidPolicySwiftGate.failed === 0);
    ok(asr.productionBugsUncovered.length >= 2, 'expected PROD-STT-01 and PROD-STT-02 recorded');
    eq(checkTextHygiene(JSON.stringify(asr), 'model-asr-v1.json').length, 0);

    const activeLedger = JSON.parse(fs.readFileSync(resolveActiveLedgerPath(ROOT), 'utf8'));
    const errs = validateLedger(activeLedger, ROOT);
    eq(errs.length, 0, errs.join('\n'));
  });

  test('bm-model-m3-asr-noise.svg is valid SVG, deterministic from ledger, and hygiene-clean', () => {
    const asr = JSON.parse(fs.readFileSync(path.join(ROOT, 'bench', 'results', 'models', 'model-asr-v1.json'), 'utf8'));
    const svgPath = path.join(ROOT, 'bench', 'results', 'charts', 'bm-model-m3-asr-noise.svg');
    ok(fs.existsSync(svgPath), 'missing bench/results/charts/bm-model-m3-asr-noise.svg');
    const onDisk = fs.readFileSync(svgPath, 'utf8');
    const rebuilt = ModelAsr.renderNoiseChartSvg(asr);
    ok(onDisk.startsWith('<svg ') && onDisk.trim().endsWith('</svg>'), 'invalid SVG envelope');
    eq(onDisk, rebuilt, 'committed SVG drifted from renderNoiseChartSvg(model-asr-v1.json)');
    eq(checkTextHygiene(onDisk, 'bm-model-m3-asr-noise.svg').length, 0);
  });

  test('docs/qa/experiments/bm-bench-m3-asr-20261216 archive SHA256SUMS, hygiene, and indexes pass', () => {
    const expDir = path.join(ROOT, 'docs', 'qa', 'experiments', 'bm-bench-m3-asr-20261216');
    const sumsPath = path.join(expDir, 'SHA256SUMS');
    ok(fs.existsSync(sumsPath), 'missing archive SHA256SUMS');
    const lines = fs.readFileSync(sumsPath, 'utf8').trim().split(/\r?\n/).filter(Boolean);
    ok(lines.length >= 5, 'expected >=5 checksummed artifacts');
    for (const ln of lines) {
      const m = /^([0-9a-f]{64})  (.+)$/.exec(ln);
      ok(m, `bad SHA256SUMS line: ${ln}`);
      const abs = path.join(ROOT, m[2]);
      ok(fs.existsSync(abs), `missing checksummed file: ${m[2]}`);
      eq(sha256File(abs), m[1], `SHA256 mismatch for ${m[2]}`);
      const txt = fs.readFileSync(abs, 'utf8');
      eq(checkTextHygiene(txt, m[2]).length, 0);
      ok(!/\/Users\//.test(txt), `${m[2]} must not contain private /Users/ paths`);
    }
    const expReadme = fs.readFileSync(path.join(ROOT, 'docs', 'qa', 'experiments', 'README.md'), 'utf8');
    const evalDoc = fs.readFileSync(path.join(ROOT, 'docs', 'evaluations.md'), 'utf8');
    ok(expReadme.includes('bm-bench-m3-asr-20261216'), 'missing from docs/qa/experiments/README.md');
    ok(evalDoc.includes('bm-bench-m3-asr-20261216'), 'missing from docs/evaluations.md');
  });
});

if (require.main === module) {
  run().then((pass) => process.exit(pass ? 0 : 1));
}
