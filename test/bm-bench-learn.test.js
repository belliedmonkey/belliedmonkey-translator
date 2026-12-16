// test/bm-bench-learn.test.js — BM-Bench v2 Wave 1 · BM-Learn L1 regression & integrity gate (BEL-398).
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const { describe, test, ok, eq } = require('./harness');
const { checkTextHygiene, validateLedger, validateLearnLedger, resolveActiveLedgerPath } = require('../eval/bench/validate.js');
const Byok = require('../eval/bench/lib/byok.js');
const LearnBench = require('../eval/bench/runners/learn.js');

const ROOT = path.join(__dirname, '..');
const LEARN_LEDGER_PATH = path.join(ROOT, 'bench', 'results', 'learn-v1.json');
const LEARN_SVG_PATH = path.join(ROOT, 'bench', 'results', 'charts', 'bm-learn-l1.svg');
const EXP_DIR = path.join(ROOT, 'docs', 'qa', 'experiments', 'bm-bench-l1-learn-20261216');

function sha256File(absPath) {
  return crypto.createHash('sha256').update(fs.readFileSync(absPath)).digest('hex');
}

describe('BM-Learn L1 — Frozen Dataset & Dry-Run Wiring (BEL-398)', () => {
  test('learn-public-v1.json passes SHA256 integrity, CC0-1.0 license, Track-P & $0 free-credit checks', () => {
    const ds = LearnBench.loadDataset();
    const errs = LearnBench.verifyDataset(ds);
    ok(errs.length === 0, errs.join('\n'));
    eq(ds.schema, 'belliedmonkey.bm-bench-learn-dataset.v1');
    eq(ds.track, 'Track-P');
    eq(ds.license, 'CC0-1.0');
    eq(ds.protocol.freeCreditSpendAllowed, 0);
    ok(ds.alignPairs.length >= 60, `expected >= 60 alignPairs, got ${ds.alignPairs.length}`);
    ok(ds.noteSentences.length >= 20, `expected >= 20 noteSentences, got ${ds.noteSentences.length}`);
    ok(checkTextHygiene(JSON.stringify(ds), 'learn-public-v1.json').length === 0, 'dataset hygiene failed');
  });

  test('runner --dry-run succeeds with 0 API calls and BYOK guard blocks bmg_/bt-relay/grant', () => {
    const out = execFileSync(process.execPath, [path.join(ROOT, 'eval', 'bench', 'runners', 'learn.js'), '--dry-run'], {
      cwd: ROOT,
      encoding: 'utf8',
    });
    ok(out.includes('dry-run ok (0 API calls)'), `unexpected dry-run stdout: ${out}`);

    let blockedGrant = false;
    try { Byok.assertNotFreeCredit('bmg_test_token', 'https://api.deepseek.com/v1/chat/completions', 'deepseek'); }
    catch (e) { blockedGrant = String(e.message).includes('FREE_CREDIT_FORBIDDEN'); }
    ok(blockedGrant, 'must block bmg_ token');

    let blockedRelay = false;
    try { Byok.assertNotFreeCredit('sk-byok', 'https://api.belliedmonkey.com/functions/v1/bt-relay/chat/completions', 'custom'); }
    catch (e) { blockedRelay = String(e.message).includes('FREE_CREDIT_FORBIDDEN'); }
    ok(blockedRelay, 'must block bt-relay endpoint');
  });
});

describe('BM-Learn L1 — Schema Validator & Mutation Resistance (BEL-398)', () => {
  test('bench/results/learn-v1.json passes strict schema, budget <= $0.20, $0 free credit & validateLedger', () => {
    ok(fs.existsSync(LEARN_LEDGER_PATH), 'missing bench/results/learn-v1.json');
    const learn = JSON.parse(fs.readFileSync(LEARN_LEDGER_PATH, 'utf8'));
    const errs = validateLearnLedger(learn);
    ok(errs.length === 0, errs.join('\n'));
    eq(learn.compositeScore, null);
    eq(learn.freeCreditSpendUsd, 0);
    eq(learn.costLedgerUsd.freeCreditUsd, 0);
    ok(learn.costUsd > 0 && learn.costUsd <= 0.20, `live learn-v1.json costUsd must be in (0, 0.20], got ${learn.costUsd}`);
    eq(learn.submodules.L1_2_aiNotes.status, 'measured');
    ok(learn.submodules.L1_2_aiNotes.models.length >= 4, 'expected >= 4 live measured models in L1.2');

    // Full validateLedger also passes with learn-v1.json present
    const mainLedger = JSON.parse(fs.readFileSync(resolveActiveLedgerPath(ROOT), 'utf8'));
    const allErrs = validateLedger(mainLedger, ROOT);
    ok(allErrs.length === 0, allErrs.join('\n'));
  });

  test('validateLearnLedger rejects blended compositeScore, non-zero freeCredit, BAN-30/34 failure & leaks', () => {
    const base = JSON.parse(fs.readFileSync(LEARN_LEDGER_PATH, 'utf8'));

    const m1 = JSON.parse(JSON.stringify(base));
    m1.compositeScore = 88.5;
    ok(validateLearnLedger(m1).some((e) => e.includes('compositeScore')), 'must reject non-null compositeScore');

    const m2 = JSON.parse(JSON.stringify(base));
    m2.freeCreditSpendUsd = 0.01;
    ok(validateLearnLedger(m2).some((e) => e.includes('freeCreditSpendUsd')), 'must reject non-zero freeCreditSpendUsd');

    const m3 = JSON.parse(JSON.stringify(base));
    m3.submodules.L1_1_alignCollect.sinkInvariance.byteIdenticalOnVsOff = false;
    ok(validateLearnLedger(m3).some((e) => e.includes('BAN-30')), 'must reject BAN-30 violation');

    const m4 = JSON.parse(JSON.stringify(base));
    m4.submodules.L1_6_syncQuotaStress.watermarkLoopFreedom.deviceBIdleAllZero = false;
    ok(validateLearnLedger(m4).some((e) => e.includes('BAN-34')), 'must reject BAN-34 echo');

    const m5 = JSON.parse(JSON.stringify(base));
    m5.submodules.L1_6_syncQuotaStress.quota50MbStress.localSilentDataDrops = 3;
    ok(validateLearnLedger(m5).some((e) => e.includes('localSilentDataDrops')), 'must reject silent drops at 50MB');

    const m6 = JSON.parse(JSON.stringify(base));
    m6.submodules.L1_1_alignCollect.limitations.push('leaked /workspace/secret/path');
    ok(validateLearnLedger(m6).some((e) => e.includes('forbidden private path')), 'must reject /workspace/ path');
  });
});

describe('BM-Learn L1 — Live Production Invariants (L1.1, L1.3, L1.4, L1.5, L1.6)', () => {
  test('L1.1 BAN-30 byte-identical sink invariance, 100% mismatch specificity & >10K cap', async () => {
    const ds = LearnBench.loadDataset();
    const res = await LearnBench.runL1_1(ds);
    eq(res.sinkInvariance.byteIdenticalOnVsOff, true);
    eq(res.sinkInvariance.byteIdenticalThrowingStorage, true);
    eq(res.sinkInvariance.selfCaptureBlockedPct, 100);
    eq(res.sinkInvariance.lowDwellZeroWrites, true);
    eq(res.sinkInvariance.leakedObservers, 0);
    eq(res.sinkInvariance.leakedTimers, 0);
    eq(res.mismatchedSafeFallbackSpecificityPct, 100);
    eq(res.corruptedSplitCount, 0);
    eq(res.oversizedOver10kPassCount, 2);
    eq(res.llmAlignGuard.failClosedRatePct, 100);
  });

  test('L1.2 strict source-grounding checker catches ungrounded/lemmatized entries', () => {
    const sent = 'Seldom have central banks tightened monetary policy so rapidly.';
    const good = LearnBench.checkStrictSourceGrounded({
      words: [{ w: 'Seldom', g: '很少' }, { w: 'tightened', g: '收紧' }],
      phrases: [{ p: 'monetary policy', g: '货币政策' }],
    }, sent);
    eq(good.allGrounded, true);
    eq(good.ungrounded.length, 0);

    const lemmatized = LearnBench.checkStrictSourceGrounded({
      words: [{ w: 'tighten', g: '收紧' }, { w: 'central banks', g: '央行' }],
      phrases: [{ p: 'not only ... but also', g: '不仅……而且' }],
    }, sent);
    eq(lemmatized.allGrounded, false);
    ok(lemmatized.ungrounded.includes('phrase:not only ... but also'));
  });

  test('L1.4 FSRS scheduler obeys dailyNew cap, UTC rollover, Read->Listen->Write progression & prevents ease-hell', () => {
    const res = LearnBench.runL1_4();
    eq(res.totalDailyNewCapViolations, 0);
    eq(res.totalSourceRunViolations, 0);
    eq(res.utcBoundaryStability.rolloverDeterministic, true);
    eq(res.masteryProgression.readListenWriteDeterministic, true);
    eq(res.masteryProgression.skillFreshnessExpiryExact, true);
    eq(res.masteryProgression.practiceAsymmetryExact, true);
    eq(res.masteryProgression.previewMatchesApplyExact, true);
    ok(res.easeHellProbe.consecutiveGoodRepsToReachOneDay <= 3,
      `expected <= 3 Good reps to reach 1d, got ${res.easeHellProbe.consecutiveGoodRepsToReachOneDay}`);
  });

  test('L1.5 driving preload & playback hits 100% cache with 0 stalls and 0 writes', async () => {
    const res = await LearnBench.runL1_5();
    for (const dk of ['cards20', 'cards50']) {
      const d = res.decks[dk];
      eq(d.planNetworkCalls, 0);
      eq(d.planAudioKeysCalls, 1);
      eq(d.planGetAudioCalls, 0);
      eq(d.duplicateTtsSyntheses, 0);
      eq(d.replanAudioMissingAfterPreload, 0);
      eq(d.playbackCacheHitRatePct, 100);
      eq(d.playbackNetworkFetches, 0);
      eq(d.silentStalls, 0);
      eq(d.writeNothingViolations, 0);
    }
    eq(res.stateMachineInvariants.passed, res.stateMachineInvariants.checks);
  });

  test('L1.6 sync convergence, BAN-34 loop freedom & 50MB quota graceful degradation', async () => {
    const res = await LearnBench.runL1_6();
    eq(res.concurrentTwoDevice.convergedExact, true);
    eq(res.concurrentTwoDevice.silentDataLoss, 0);
    eq(res.concurrentTwoDevice.resurrectedDeletes, 0);
    eq(res.concurrentTwoDevice.duplicateReviews, 0);
    eq(res.watermarkLoopFreedom.deviceAIdleAllZero, true);
    eq(res.watermarkLoopFreedom.deviceBIdleAllZero, true);
    eq(res.quota50MbStress.rejectedWithQuotaCode, true);
    eq(res.quota50MbStress.localSilentDataDrops, 0);
    eq(res.quota50MbStress.pushedWatermarkHeld, true);
    ok(res.quota50MbStress.quotaBlockedPressureCount >= 1, 'quotaBlocked counter must increment');
    eq(res.quota50MbStress.pullStillWorksWhenFull, true);
  });
});

describe('BM-Learn L1 — SVG Chart & Experiment Archive Hygiene (BEL-398)', () => {
  test('bench/results/charts/bm-learn-l1.svg matches deterministic builder & passes hygiene', () => {
    ok(fs.existsSync(LEARN_SVG_PATH), 'missing bench/results/charts/bm-learn-l1.svg');
    const learn = JSON.parse(fs.readFileSync(LEARN_LEDGER_PATH, 'utf8'));
    const actual = fs.readFileSync(LEARN_SVG_PATH, 'utf8');
    const expected = LearnBench.buildLearnSvg(learn);
    ok(actual.startsWith('<svg ') && actual.trim().endsWith('</svg>'), 'invalid SVG structure');
    eq(actual, expected, 'bm-learn-l1.svg drifted from bench/results/learn-v1.json');
    ok(checkTextHygiene(actual, 'bm-learn-l1.svg').length === 0, 'bm-learn-l1.svg failed hygiene');
  });

  test('docs/qa/experiments/bm-bench-l1-learn-20261216 archive & SHA256SUMS match disk exactly', () => {
    const sumsPath = path.join(EXP_DIR, 'SHA256SUMS');
    ok(fs.existsSync(path.join(EXP_DIR, 'REPORT.md')), 'missing REPORT.md');
    ok(fs.existsSync(path.join(EXP_DIR, 'MANIFEST.json')), 'missing MANIFEST.json');
    ok(fs.existsSync(sumsPath), 'missing SHA256SUMS');

    const manifest = JSON.parse(fs.readFileSync(path.join(EXP_DIR, 'MANIFEST.json'), 'utf8'));
    eq(manifest.id, 'bm-bench-l1-learn-20261216');
    eq(manifest.costUsd.freeCredit, 0);
    ok(manifest.costUsd.total <= 0.20, 'manifest spend exceeds $0.20 cap');

    const lines = fs.readFileSync(sumsPath, 'utf8').trim().split(/\r?\n/).filter(Boolean);
    ok(lines.length >= 5, 'expected >= 5 files in SHA256SUMS');
    for (const ln of lines) {
      const m = /^([0-9a-f]{64})\s+(.+)$/.exec(ln.trim());
      ok(m, `malformed SHA256SUMS line: ${ln}`);
      const abs = path.join(ROOT, m[2]);
      ok(fs.existsSync(abs), `missing hashed artifact: ${m[2]}`);
      eq(sha256File(abs), m[1], `SHA256 mismatch on ${m[2]}`);
    }

    ok(checkTextHygiene(fs.readFileSync(path.join(EXP_DIR, 'REPORT.md'), 'utf8'), 'REPORT.md').length === 0, 'REPORT.md hygiene failed');
    ok(checkTextHygiene(JSON.stringify(manifest), 'MANIFEST.json').length === 0, 'MANIFEST.json hygiene failed');
  });
});
