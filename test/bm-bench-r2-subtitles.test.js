// test/bm-bench-r2-subtitles.test.js — BM-Bench v2 Wave 2 · BEL-397 regression & integrity gate.
// Covers: R2 --dry-run & --offline self-check, revisionChurn calculation (including blank-bar & tr-wiped flashes
// and out-of-order regressions), src/app/layout-caption.js 3-form-factor & Mac 2-line/1-line budget checks,
// RMS-verified SNR 15 dB & 8 dB math (music_bed / babble_cafe), M2b Real-SA Non-FLEURS v2 zero-FLEURS/zero-ASCEND
// guard & schema, R2 ledger schema & R1 separation, SVG determinism, archive SHA256SUMS, and secret/path hygiene.
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { describe, test, ok, eq } = require('./harness');
const {
  checkTextHygiene,
  validateLedger,
  validateNonFleursV2Ledger,
  validateRealtimeSubtitlesLedger,
  resolveActiveLedgerPath,
} = require('../eval/bench/validate.js');
const Byok = require('../eval/bench/lib/byok.js');
const CorpusBuilder = require('../eval/bench/runners/build-asr-corpus.js');
const ModelMt = require('../eval/bench/runners/model-mt.js');
const ModelMtNfV2 = require('../eval/bench/runners/model-mt-nonfleurs-v2.js');
const R2 = require('../eval/bench/runners/realtime-subtitles.js');

const ROOT = path.join(__dirname, '..');

function sha256File(absPath) {
  return crypto.createHash('sha256').update(fs.readFileSync(absPath)).digest('hex');
}

function makeTestSpeechWave(durationSec = 2.0, sr = 16000) {
  const n = Math.round(durationSec * sr);
  const out = new Float64Array(n);
  const s0 = Math.round(0.25 * sr);
  const s1 = Math.round(1.75 * sr);
  for (let i = s0; i < s1; i++) {
    const t = i / sr;
    const env = 0.65 + 0.35 * Math.sin(2 * Math.PI * 3.8 * t);
    out[i] = 0.24 * env * (
      0.5 * Math.sin(2 * Math.PI * 210 * t)
      + 0.3 * Math.sin(2 * Math.PI * 630 * t)
      + 0.2 * Math.sin(2 * Math.PI * 1260 * t)
    );
  }
  return out;
}

describe('BM-Realtime R2 — Dry-Run, Offline Production Harness & SNR 15/8 dB Math (BEL-397)', () => {
  test('dryRunPlan enforces $0 free credit, compositeScore=null, legacy segRoute, and 20 E2E + >=900s endurance plan', () => {
    const plan = R2.dryRunPlan({ capUsd: 0.25 });
    eq(plan.ok, true);
    eq(plan.mode, 'dry-run');
    eq(plan.schema, 'belliedmonkey.bm-bench-realtime-subtitles.v1');
    eq(plan.compositeScore, null);
    eq(plan.freeCreditSpendUsd, 0);
    eq(plan.semanticHumanReview, 0);
    eq(plan.segRouteExpected, 'legacy');
    eq(plan.conditions.clean, 10);
    eq(plan.conditions.snr15, 5);
    eq(plan.conditions.snr8, 5);
    eq(plan.conditions.totalE2eClips, 20);
    ok(plan.conditions.endurance15mMinSec >= 900, 'endurance must target >= 900s');
  });

  test('SNR 15 dB and 8 dB mixing for music_bed and babble_cafe stays strictly within ±0.25 dB tolerance', () => {
    const clean = CorpusBuilder.normalizeActiveDbfs(makeTestSpeechWave(2.0), -20.0, 16000, { softLimit: true });
    for (const profile of ['music_bed', 'babble_cafe']) {
      for (const targetSnrDb of [15, 8]) {
        const seed = CorpusBuilder.hashSeed(202612169, 'r2-unit', profile, targetSnrDb);
        const noise = CorpusBuilder.generateNoiseProfile(profile, clean.length, seed, clean, 16000);
        const mix = CorpusBuilder.mixAtSnr(clean, noise, targetSnrDb, 16000);
        ok(mix.snrErrorDb <= 0.25, `${profile} @ ${targetSnrDb}dB error ${mix.snrErrorDb}dB > 0.25dB (measured=${mix.measuredSnrDb})`);
        ok(mix.peakDbfs <= 0.01, `peak must not clip, got ${mix.peakDbfs}`);
        eq(mix.wavBuffer.slice(0, 4).toString('ascii'), 'RIFF');
      }
    }
  });

  test('offline self-check drives real src/app/listen-model.js (mode:subtitle, segRoute:legacy) at $0 with 0 silent drops', async () => {
    const res = await R2.runOfflineSelfCheck();
    eq(res.ok, true);
    eq(res.costUsd, 0);
    eq(res.freeCreditSpendUsd, 0);
    eq(res.replay.mode, 'subtitle');
    eq(res.replay.segRoute, 'legacy');
    eq(res.replay.silentDroppedLines, 0);
    ok(res.maxSnrErrorDb <= 0.25, `maxSnrErrorDb ${res.maxSnrErrorDb} > 0.25`);
    eq(res.displayContract.layoutCaptionModule.compliancePct, 100);
  });
});

describe('BM-Realtime R2 — revisionChurn & Display Contract (layout-caption + Mac/iOS Swift) (BEL-397)', () => {
  test('computeRevisionChurn accurately counts visible rewrites, tr-wiped flashes, blank-bar flashes, and out-of-order regressions', () => {
    const showLog = [
      { at: 100, orig: 'Hello', tr: '', partial: true },
      { at: 200, orig: 'Hello world', tr: '你好世界', partial: true },
      { at: 300, orig: 'Hello world today', tr: '', partial: true },       // trWipedToEmpty +1
      { at: 400, orig: '', tr: '', partial: true },                        // blankBarFlash +1
      { at: 500, orig: 'Second sentence.', tr: '第二句。', partial: false }, // rid=2
      { at: 600, orig: 'First sentence.', tr: '第一句。', partial: false },  // rid=1 out-of-order +1
    ];
    const finalRows = [
      { rid: 1, text: 'First sentence.', tr: '第一句。' },
      { rid: 2, text: 'Second sentence.', tr: '第二句。' },
    ];
    const c = R2.computeRevisionChurn(showLog, finalRows);
    eq(c.utteranceCount, 2);
    eq(c.visibleUpdates, 5);
    eq(c.partialUpdates, 3);
    eq(c.finalUpdates, 2);
    eq(c.rewritesPerUtterance, 2.5);
    eq(c.trWipedToEmptyFlashes, 1);
    eq(c.blankBarFlashes, 1);
    eq(c.outOfOrderRegressions, 1);
  });

  test('evaluateDisplayContract verifies layout-caption.js across all 3 form factors and Mac/iOS Swift contracts', () => {
    const sampleRows = [
      { text: 'Alloys are basically a mixture of two or more metals.', tr: '合金基本上由两种或以上金属混合而成。' },
      { text: 'Short line.', tr: '短句。' },
    ];
    const dc = R2.evaluateDisplayContract(sampleRows);
    eq(dc.layoutCaptionModule.deskWideThresholdPt, 520);
    eq(dc.layoutCaptionModule.compliancePct, 100);
    eq(dc.layoutCaptionModule.passed, dc.layoutCaptionModule.total);
    eq(dc.macBarLineBudget['mac_default_760_1.0x'].trWithin2LinesPct, 100);
    eq(dc.macBarLineBudget['mac_default_760_1.0x'].origWithin1LinePct, 100);
    eq(dc.nativeSurfaces.macSubtitleBar.allPass, true);
    eq(dc.nativeSurfaces.iosSubtitlePip.allPass, true);
  });

  test('estimateLineCount flags overly long translations exceeding Mac 2-line budget at 320pt minimum width', () => {
    const longZh = '这是一段非常长而且包含大量专业术语与数据的实时翻译字幕文本，用于验证窄窗口下是否会超出两行上限。';
    const linesAt320 = R2.estimateLineCount(longZh, 26, 276);
    const linesAt760 = R2.estimateLineCount(longZh, 26, 716);
    ok(linesAt320 > 2, `expected >2 lines at 320pt width, got ${linesAt320}`);
    ok(linesAt760 <= 2, `expected <=2 lines at 760pt width, got ${linesAt760}`);
  });
});

describe('BM-Model M2b Non-FLEURS v2 — Real On-Device Apple SA & Zero-FLEURS Guard (BEL-397)', () => {
  test('p-correct-nonfleurs-v2.json has >=16 real-SA items, ZERO FLEURS/ASCEND overlap, and keeps v1 intact', () => {
    const v1Path = path.join(ROOT, 'eval', 'bench', 'datasets', 'p-correct-nonfleurs-v1.json');
    const v1ResPath = path.join(ROOT, 'bench', 'results', 'models', 'model-mt-nonfleurs-v1.json');
    ok(fs.existsSync(v1Path) && fs.existsSync(v1ResPath), 'v1 dataset and result must remain intact');

    const ds = ModelMtNfV2.loadDataset();
    const errs = ModelMtNfV2.verifyDataset(ds);
    eq(errs.length, 0, errs.join('\n'));
    eq(ds.fleursItemCount, 0);
    eq(ds.ascendItemCount, 0);
    eq(ds.asrSource, 'apple-speech-analyzer-ondevice');
    eq(ds.audioOrigin, 'deterministic-tts-to-sa');
    ok(ds.itemCount >= 16 && ds.itemCount <= 20, `expected 16-20 items, got ${ds.itemCount}`);

    // Explicitly verify zero sentence overlap with Phase 1 FLEURS P_CORRECT
    const m2 = ModelMt.loadDataset();
    const m2Pcorrect = new Set(m2.items.filter((x) => x.contract === 'P_CORRECT').map((x) => x.authoritativeSource));
    for (const it of ds.items) {
      ok(!m2Pcorrect.has(it.authoritativeSource), `item ${it.id} overlapped Phase 1 FLEURS P_CORRECT`);
      ok(it.audioMetadata.snrErrorDb <= 0.25, `item ${it.id} SNR error > 0.25 dB`);
    }
  });

  test('model-mt-nonfleurs-v2.json passes validator, unified-v1 judge SHA, $0 free credit, and hygiene', () => {
    const p = path.join(ROOT, 'bench', 'results', 'models', 'model-mt-nonfleurs-v2.json');
    ok(fs.existsSync(p), 'missing bench/results/models/model-mt-nonfleurs-v2.json');
    const nf2 = JSON.parse(fs.readFileSync(p, 'utf8'));
    const errs = validateNonFleursV2Ledger(nf2);
    eq(errs.length, 0, errs.join('\n'));
    eq(nf2.schema, 'belliedmonkey.bm-bench-model-mt-nonfleurs.v2');
    eq(nf2.asrSource, 'apple-speech-analyzer-ondevice');
    eq(nf2.freeCreditSpendUsd, 0);
    eq(nf2.semanticHumanReview, 0);
    eq(nf2.compositeScore, null);
    eq(nf2.models.length, 4);
    ok(nf2.protocol.judgePromptSkeletonSha256.startsWith('2fa67bbe'), 'judge skeleton SHA must match unified-v1');
    for (const m of nf2.models) {
      eq(m.overall.items, nf2.dataset.itemCount, `${m.id} must have complete item coverage`);
    }
    eq(checkTextHygiene(JSON.stringify(nf2), 'model-mt-nonfleurs-v2.json').length, 0);
  });
});

describe('BM-Realtime R2 — Ledger, Chart Determinism, Combined Budget Cap, Archive & Validator (BEL-397)', () => {
  test('BYOK free-credit guard blocks bmg_ / bt-relay / grant', () => {
    let blocked = 0;
    try { Byok.assertNotFreeCredit('bmg_grant_sample', 'https://api.deepseek.com/v1/chat/completions', 'deepseek'); }
    catch (e) { if (String(e.message).includes('FREE_CREDIT_FORBIDDEN')) blocked++; }
    try { Byok.assertNotFreeCredit('sk-byok', 'https://api.belliedmonkey.com/functions/v1/bt-relay/chat', 'grant'); }
    catch (e) { if (String(e.message).includes('FREE_CREDIT_FORBIDDEN')) blocked++; }
    eq(blocked, 2);
  });

  test('realtime-subtitles-v1.json passes validator, combined <=$0.25 cap, >=900s endurance, and hygiene', () => {
    const r2Path = path.join(ROOT, 'bench', 'results', 'realtime-subtitles-v1.json');
    ok(fs.existsSync(r2Path), 'missing bench/results/realtime-subtitles-v1.json');
    const r2 = JSON.parse(fs.readFileSync(r2Path, 'utf8'));
    const errs = validateRealtimeSubtitlesLedger(r2);
    eq(errs.length, 0, errs.join('\n'));

    eq(r2.schema, 'belliedmonkey.bm-bench-realtime-subtitles.v1');
    eq(r2.compositeScore, null);
    eq(r2.strictlySeparateFromR1, true);
    eq(r2.segRouteVerified, 'legacy');
    eq(r2.freeCreditSpendUsd, 0);
    eq(r2.semanticHumanReview, 0);
    ok(r2.costUsd > 0 && r2.costUsd <= 0.25, `R2 costUsd out of range: ${r2.costUsd}`);
    ok(r2.combinedWave2Bel397CostUsd <= 0.25, `Combined R2+M2b v2 spend ($${r2.combinedWave2Bel397CostUsd}) exceeded $0.25 cap`);
    ok(r2.endurance15m.audioDurationSec >= 900, 'endurance stream must be >= 900s');
    eq(r2.endurance15m.silentDroppedLines, 0);
    eq(r2.summary.totalSilentDroppedLines, 0);
    ok(r2.productionBugsUncovered.length >= 4, 'expected documented production subtitle bugs');
    eq(checkTextHygiene(JSON.stringify(r2), 'realtime-subtitles-v1.json').length, 0);

    const activeLedger = JSON.parse(fs.readFileSync(resolveActiveLedgerPath(ROOT), 'utf8'));
    const allErrs = validateLedger(activeLedger, ROOT);
    eq(allErrs.length, 0, allErrs.join('\n'));
  });

  test('bm-realtime-r2-subtitles.svg is valid SVG, deterministic from ledgers, and hygiene-clean', () => {
    const r2 = JSON.parse(fs.readFileSync(path.join(ROOT, 'bench', 'results', 'realtime-subtitles-v1.json'), 'utf8'));
    const nf2 = JSON.parse(fs.readFileSync(path.join(ROOT, 'bench', 'results', 'models', 'model-mt-nonfleurs-v2.json'), 'utf8'));
    const svgPath = path.join(ROOT, 'bench', 'results', 'charts', 'bm-realtime-r2-subtitles.svg');
    ok(fs.existsSync(svgPath), 'missing bench/results/charts/bm-realtime-r2-subtitles.svg');
    const onDisk = fs.readFileSync(svgPath, 'utf8');
    const rebuilt = R2.renderR2AndM2bChartSvg(r2, nf2);
    ok(onDisk.startsWith('<svg ') && onDisk.trim().endsWith('</svg>'), 'invalid SVG envelope');
    eq(onDisk, rebuilt, 'committed SVG drifted from renderR2AndM2bChartSvg(r2, nf2)');
    eq(checkTextHygiene(onDisk, 'bm-realtime-r2-subtitles.svg').length, 0);
  });

  test('docs/qa/experiments/bm-bench-r2-subtitles-20261216 archive SHA256SUMS, >=20 review sheet, hygiene & indexes pass', () => {
    const expDir = path.join(ROOT, 'docs', 'qa', 'experiments', 'bm-bench-r2-subtitles-20261216');
    for (const f of ['REPORT.md', 'MANIFEST.json', 'SHA256SUMS', 'human-review-sheet-20.md']) {
      ok(fs.existsSync(path.join(expDir, f)), `missing archive file ${f}`);
    }
    const reviewSheet = fs.readFileSync(path.join(expDir, 'human-review-sheet-20.md'), 'utf8');
    const reviewRows = (reviewSheet.match(/^\| R2-HR-\d{2} \|/gm) || []).length;
    ok(reviewRows >= 20, `expected >= 20 blind human review rows, got ${reviewRows}`);

    const sums = fs.readFileSync(path.join(expDir, 'SHA256SUMS'), 'utf8').trim().split(/\r?\n/).filter(Boolean);
    ok(sums.length >= 6, 'expected >= 6 checksummed files in SHA256SUMS');
    for (const ln of sums) {
      const m = /^([0-9a-f]{64})  (.+)$/.exec(ln);
      ok(m, `malformed SHA256SUMS line: ${ln}`);
      const abs = path.join(ROOT, m[2]);
      ok(fs.existsSync(abs), `missing checksummed file: ${m[2]}`);
      eq(sha256File(abs), m[1], `SHA256 mismatch for ${m[2]}`);
      const txt = fs.readFileSync(abs, 'utf8');
      eq(checkTextHygiene(txt, m[2]).length, 0);
      ok(!/\/Users\//.test(txt), `${m[2]} must not contain private /Users/ paths`);
    }

    const expReadme = fs.readFileSync(path.join(ROOT, 'docs', 'qa', 'experiments', 'README.md'), 'utf8');
    const evalDoc = fs.readFileSync(path.join(ROOT, 'docs', 'evaluations.md'), 'utf8');
    ok(expReadme.includes('bm-bench-r2-subtitles-20261216'), 'missing from docs/qa/experiments/README.md');
    ok(evalDoc.includes('bm-bench-r2-subtitles-20261216'), 'missing from docs/evaluations.md');
  });
});
