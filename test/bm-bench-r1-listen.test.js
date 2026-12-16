// test/bm-bench-r1-listen.test.js — BM-Bench v2 Wave 2 · BM-Realtime R1 regression & integrity gate (BEL-396).
// Covers: --dry-run, BYOK budget & free-credit guard, 4-layer Echo-Gate invariants (PIT-51 Thai bigram,
// PIT-52 ECHO_TAIL_MS=3000, BEL-369 attribCatchup, Layer 3/4 fuse, barge-in recovery), BEL-366 Thai overlap
// reproduction, latency waterfall & hourly cost math, stage attribution math, realtime-listen-v1.json schema
// & negative validator guards, deterministic SVG chart, archive SHA256SUMS, and secret/path hygiene.
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const { describe, test, ok, eq, run } = require('./harness');
const {
  checkTextHygiene,
  validateLedger,
  validateRealtimeListenLedger,
  resolveActiveLedgerPath,
} = require('../eval/bench/validate.js');
const Byok = require('../eval/bench/lib/byok.js');
const R1 = require('../eval/bench/runners/realtime-listen.js');

const ROOT = path.join(__dirname, '..');

function sha256File(absPath) {
  return crypto.createHash('sha256').update(fs.readFileSync(absPath)).digest('hex');
}

describe('BM-Realtime R1 — Dry-Run, Budget & Free-Credit Hygiene (BEL-396)', () => {
  test('dryRunPlan & CLI --dry-run return silent $0 plan with <= $0.30 cap and 3 MT routes', () => {
    const plan = R1.dryRunPlan({ capUsd: 0.30 });
    eq(plan.ok, true);
    eq(plan.mode, 'dry-run');
    eq(plan.schema, 'belliedmonkey.bm-bench-realtime-listen.v1');
    eq(plan.silentExecution, true);
    eq(plan.freeCreditSpendUsd, 0);
    eq(plan.budgetCapUsd, 0.30);
    eq(plan.mtRoutes.length, 3);
    ok(plan.estimatedCostUsd <= 0.30, `estimated cost ${plan.estimatedCostUsd} exceeds cap`);

    const stdout = execFileSync(process.execPath, [path.join(ROOT, 'eval', 'bench', 'runners', 'realtime-listen.js'), '--dry-run'], {
      encoding: 'utf8',
      timeout: 15000,
    });
    const parsed = JSON.parse(stdout);
    eq(parsed.schema, 'belliedmonkey.bm-bench-realtime-listen.v1');
    eq(parsed.freeCreditSpendUsd, 0);
    eq(parsed.silentExecution, true);
  });

  test('budget tracker enforces cap and Byok.assertNotFreeCredit blocks grant/relay credentials', () => {
    const b = R1.createBudgetTracker(0.05);
    eq(b.canAfford(0.03), true);
    b.record('mt', 0.03, 'deepseek-v4-flash');
    eq(b.canAfford(0.03), false);
    eq(b.state.capHit, true);
    eq(b.summary().freeCreditUsd, 0);

    let blockedGrantPrefix = false;
    try { Byok.assertNotFreeCredit('bmg_' + 'unit_test_dummy', 'https://api.deepseek.com/v1/chat/completions', 'deepseek'); }
    catch (_) { blockedGrantPrefix = true; }
    eq(blockedGrantPrefix, true, 'must block bmg_ grant credential');

    let blockedRelay = false;
    try { Byok.assertNotFreeCredit('sk-byok-dummy-123', 'https://example.supabase.co/functions/v1/bt-relay', 'grant'); }
    catch (_) { blockedRelay = true; }
    eq(blockedRelay, true, 'must block bt-relay endpoint');
  });
});

describe('BM-Realtime R1 — 4-Layer Echo-Gate & BEL-366 Production Replay', () => {
  test('real src/app/listen-model.js passes all 6 Echo-Gate stress checks (PIT-51 Thai, PIT-52 3s, 0% leak)', async () => {
    const eg = await R1.runEchoGateStressSuite();
    eq(eg.status, 'pass', `Echo-Gate failed: ${JSON.stringify(eg.checks.filter((c) => !c.passed))}`);
    eq(eg.passedCount, 6);
    eq(eg.totalChecks, 6);
    eq(eg.echoInjectedTotal, 8);
    eq(eg.echoLeakedTotal, 0);
    eq(eg.echoLeakRatePct, 0);
    eq(eg.constantsVerified.ECHO_TAIL_MS, 3000);
    eq(eg.constantsVerified.ECHO_SIM, 0.35);
    eq(eg.bargeInPostTtsAdmitMs, 0);
    eq(eg.bargeInShortIdleAdmitMs, 1500);
    eq(eg.activeTtsBargeInDroppedByDesign, true);

    const pit51 = eg.checks.find((c) => c.id === 'D3_layer2_pit51_thai_spaceless_bigram_and_specificity');
    ok(pit51 && pit51.passed && pit51.unrelatedThaiAdmittedInsideTail === true, 'PIT-51 Thai bigram + specificity must pass');
    const fuse = eg.checks.find((c) => c.id === 'D5_layer3_spoken_recently_and_layer4_loop_fuse');
    ok(fuse && fuse.passed && fuse.layer3BlockedRespeak && fuse.layer4FuseTripped, 'Layer 3 + Layer 4 fuse must pass');
  });

  test('BEL-366 space-less Thai overlap diagnostic runs cleanly and verifies EN control trim', async () => {
    const th = await R1.runThaiOverlapCheck();
    eq(th.linkedIssue, 'BEL-366');
    eq(th.enControlTrimmed, true);
    eq(th.thaiOverlapsTotal, 2);
    ok(th.cases.length === 3, 'expected 2 Thai + 1 EN control case');
  });
});

describe('BM-Realtime R1 — Pure Waterfall, Hourly Cost & Stage Attribution Math', () => {
  test('computeLatencyWaterfall adds lat.pass + TTS TTFA cleanly without blending on-device and cloud', () => {
    const wf = R1.computeLatencyWaterfall({
      firstVisiblePaced: { n: 2, p50: 1100, p90: 1500, p99: 1500 },
      firstVisibleWordPaced: { n: 2, p50: 1000, p90: 1200, p99: 1200 },
      finalizePaced: { n: 2, p50: 800, p90: 1900, p99: 1900 },
      mtPassByRoute: {
        'deepseek-v4-flash': { n: 10, p50: 1000, p90: 3000, p99: 4000 },
      },
      ttsAvSpeech: { ttfaMs: { n: 5, p50: 400, p90: 700, p99: 800 } },
      ttsDashscopeCn: { ttfaMs: { n: 5, p50: 1800, p90: 2100, p99: 2200 } },
    });
    eq(wf.segIdleTriggerMs, 1500);
    eq(wf.byRoute['deepseek-v4-flash'].e2eSpeechOnDeviceAvSpeechMs.p50, 1400);
    eq(wf.byRoute['deepseek-v4-flash'].e2eSpeechOnDeviceAvSpeechMs.p90, 3700);
    eq(wf.byRoute['deepseek-v4-flash'].e2eSpeechDashScopeCnTtsMs.p50, 2800);
    eq(wf.byRoute['deepseek-v4-flash'].withSegIdleTriggerOnDeviceAvSpeechMs.p50, 2900);
  });

  test('computeHourlyCostEstimates scales 180 & 300 turns/hr accurately', () => {
    const hc = R1.computeHourlyCostEstimates({
      'deepseek-v4-flash': [
        { ok: true, apiCallCount: 1, costUsd: 0.0001, promptTokens: 300, completionTokens: 60, translation: 'a'.repeat(100) },
        { ok: true, apiCallCount: 1, costUsd: 0.0002, promptTokens: 400, completionTokens: 80, translation: 'b'.repeat(100) },
      ],
    });
    const d = hc['deepseek-v4-flash'];
    eq(d.sampleTurns, 2);
    eq(d.avgMtCostPerTurnUsd, 0.00015);
    eq(d.onDeviceAsrAndTtsUsdPerHr180Turns, 0.027);
    eq(d.onDeviceAsrAndTtsUsdPerHr300Turns, 0.045);
    ok(d.onDeviceAsrPlusCnTtsUsdPerHr180Turns > d.onDeviceAsrAndTtsUsdPerHr180Turns);
    ok(d.cloudThaiAsrPlusMtPlusOnDeviceTtsUsdPerHr180Turns > 0.15);
  });

  test('computeStageAttribution computes upstream ASR loss and MT repair recovery rate accurately', () => {
    const routes = [{ id: 'r1', label: 'R1', shortLabel: 'R1', flavor: 'global' }];
    const records = [
      { scenario: 'B_stage_attribution', routeId: 'r1', stage: 'gold', judgeComplete: true, judgePass: true, asrErrorCount: 0, entityCheck: { status: 'ok' }, latPassMs: 1000, noiseProfile: 'clean' },
      { scenario: 'B_stage_attribution', routeId: 'r1', stage: 'gold', judgeComplete: true, judgePass: true, asrErrorCount: 0, entityCheck: { status: 'ok' }, latPassMs: 1200, noiseProfile: 'clean' },
      { scenario: 'B_stage_attribution', routeId: 'r1', stage: 'asr_clean', judgeComplete: true, judgePass: true, asrErrorCount: 2, entityCheck: { status: 'ok' }, latPassMs: 1100, noiseProfile: 'clean' },
      { scenario: 'B_stage_attribution', routeId: 'r1', stage: 'asr_clean', judgeComplete: true, judgePass: true, asrErrorCount: 0, entityCheck: { status: 'ok' }, latPassMs: 1300, noiseProfile: 'clean' },
      { scenario: 'B_stage_attribution', routeId: 'r1', stage: 'asr_snr5', judgeComplete: true, judgePass: true, asrErrorCount: 3, entityCheck: { status: 'ok' }, latPassMs: 1150, noiseProfile: 'road_car' },
      { scenario: 'B_stage_attribution', routeId: 'r1', stage: 'asr_snr5', judgeComplete: true, judgePass: false, asrErrorCount: 5, entityCheck: { status: 'warn' }, latPassMs: 1250, noiseProfile: 'babble_cafe' },
    ];
    const sa = R1.computeStageAttribution(records, routes).r1;
    eq(sa.gold.judgePassPct, 100);
    eq(sa.asrClean.judgePassPct, 100);
    eq(sa.asrSnr5.judgePassPct, 50);
    eq(sa.upstreamAsrLossPp.cleanVsGold, 0);
    eq(sa.upstreamAsrLossPp.snr5VsGold, 50);
    eq(sa.overallMtRepairOnErrorfulAsr.errorfulCount, 3);
    eq(sa.overallMtRepairOnErrorfulAsr.repairedPassCount, 2);
    eq(sa.overallMtRepairOnErrorfulAsr.recoveryRatePct, 66.67);
    eq(sa.byProfileSnr5.babble_cafe.passPct, 0);
    eq(sa.byProfileSnr5.road_car.passPct, 100);
  });
});

describe('BM-Realtime R1 — Committed Ledger, Validator Guards, SVG & Archive Integrity', () => {
  test('bench/results/realtime-listen-v1.json passes schema, provenance, validator & negative mutation guards', () => {
    const ledgerPath = path.join(ROOT, 'bench', 'results', 'realtime-listen-v1.json');
    ok(fs.existsSync(ledgerPath), 'missing bench/results/realtime-listen-v1.json');
    const r1 = JSON.parse(fs.readFileSync(ledgerPath, 'utf8'));
    eq(r1.schema, 'belliedmonkey.bm-bench-realtime-listen.v1');
    eq(r1.silentExecution, true);
    eq(r1.compositeScore, null);
    eq(r1.semanticHumanReview, 0);
    eq(r1.qualityPass, false);
    eq(r1.freeCreditSpendUsd, 0);
    ok(r1.costUsd > 0 && r1.costUsd <= 0.30, `costUsd out of bounds: ${r1.costUsd}`);
    eq(r1.scenarioD_echoGate.status, 'pass');
    eq(r1.scenarioD_echoGate.echoLeakedTotal, 0);
    eq(r1.scenarioE_swiftEmitGate.status, 'pass');
    ok(r1.scenarioE_swiftEmitGate.passed >= 147, 'Swift EmitGate must pass >=147 assertions');
    eq(r1.scenarioE_endurance.status, 'pass');
    eq(r1.scenarioE_endurance.engineeringRates.dupCount, 0);
    eq(r1.scenarioE_endurance.engineeringRates.dropCount, 0);
    eq(r1.scenarioE_endurance.resources.leakedActiveTimersAfterEnd, 0);
    eq(r1.physicalDeviceBaseline.id, 'bel20-nondiag-effect-gate-20261212');
    ok(r1.dualJudgeAudit.blindHumanReviewSheet.itemCount >= 30, 'blind human-review sheet must have >=30 items');
    ok(r1.productionBugsUncovered.length >= 2, 'must log PROD-LISTEN-01 and PROD-LISTEN-02');
    eq(checkTextHygiene(JSON.stringify(r1), 'realtime-listen-v1.json').length, 0);

    // Zero gitleaks-triggering SHA field names (*Key*/*Token*/*Secret*) in JSON
    const badKeyNames = [];
    const scanKeys = (obj) => {
      if (!obj || typeof obj !== 'object') return;
      if (Array.isArray(obj)) { obj.forEach(scanKeys); return; }
      for (const [k, v] of Object.entries(obj)) {
        if (/(Key|Token|Secret)/i.test(k) && typeof v === 'string' && /^[0-9a-f]{32,64}$/i.test(v)) {
          badKeyNames.push(k);
        }
        scanKeys(v);
      }
    };
    scanKeys(r1);
    eq(badKeyNames.length, 0, `gitleaks-risk hash key names found: ${badKeyNames.join(', ')}`);

    // Positive validator check
    eq(validateRealtimeListenLedger(r1, ROOT).length, 0);
    const activeLedger = JSON.parse(fs.readFileSync(resolveActiveLedgerPath(ROOT), 'utf8'));
    const allErrs = validateLedger(activeLedger, ROOT);
    eq(allErrs.length, 0, allErrs.join('\n'));

    // Negative validator mutation guards
    const badScore = JSON.parse(JSON.stringify(r1));
    badScore.compositeScore = 91.5;
    ok(validateRealtimeListenLedger(badScore, ROOT).some((e) => e.includes('compositeScore')), 'must reject non-null compositeScore');

    const badFree = JSON.parse(JSON.stringify(r1));
    badFree.freeCreditSpendUsd = 0.01;
    ok(validateRealtimeListenLedger(badFree, ROOT).some((e) => e.includes('freeCreditSpendUsd')), 'must reject non-zero freeCreditSpendUsd');

    const badCap = JSON.parse(JSON.stringify(r1));
    badCap.costUsd = 0.55;
    ok(validateRealtimeListenLedger(badCap, ROOT).some((e) => e.includes('costUsd')), 'must reject over-cap costUsd');

    const badSheet = JSON.parse(JSON.stringify(r1));
    badSheet.dualJudgeAudit.blindHumanReviewSheet.itemCount = 12;
    ok(validateRealtimeListenLedger(badSheet, ROOT).some((e) => e.includes('>= 30')), 'must reject <30 human-review items');
  });

  test('bm-realtime-r1-listen.svg is valid SVG, deterministic from ledger, and hygiene-clean', () => {
    const r1 = JSON.parse(fs.readFileSync(path.join(ROOT, 'bench', 'results', 'realtime-listen-v1.json'), 'utf8'));
    const svgPath = path.join(ROOT, 'bench', 'results', 'charts', 'bm-realtime-r1-listen.svg');
    ok(fs.existsSync(svgPath), 'missing bench/results/charts/bm-realtime-r1-listen.svg');
    const onDisk = fs.readFileSync(svgPath, 'utf8');
    const rebuilt = R1.renderRealtimeChartSvg(r1);
    ok(onDisk.startsWith('<svg ') && onDisk.trim().endsWith('</svg>'), 'invalid SVG envelope');
    eq(onDisk, rebuilt, 'committed SVG drifted from renderRealtimeChartSvg(realtime-listen-v1.json)');
    eq(checkTextHygiene(onDisk, 'bm-realtime-r1-listen.svg').length, 0);
  });

  test('docs/qa/experiments/bm-bench-r1-listen-20261216 archive SHA256SUMS, >=30 blind sheet, hygiene & indexes pass', () => {
    const expDir = path.join(ROOT, 'docs', 'qa', 'experiments', 'bm-bench-r1-listen-20261216');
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

    const sheet = fs.readFileSync(path.join(expDir, 'human-review-sheet-30.md'), 'utf8');
    const auditItems = sheet.match(/^### R1-AUD-\d+/gm) || [];
    ok(auditItems.length >= 30, `expected >=30 blind audit items, got ${auditItems.length}`);
    ok(!/deepseek-v4-flash|qwen3\.7-plus|qwen-plus/i.test(sheet), 'blind human review sheet must not leak route/model names');

    const expReadme = fs.readFileSync(path.join(ROOT, 'docs', 'qa', 'experiments', 'README.md'), 'utf8');
    const evalDoc = fs.readFileSync(path.join(ROOT, 'docs', 'evaluations.md'), 'utf8');
    ok(expReadme.includes('bm-bench-r1-listen-20261216'), 'missing from docs/qa/experiments/README.md');
    ok(evalDoc.includes('bm-bench-r1-listen-20261216'), 'missing from docs/evaluations.md');
  });
});

if (require.main === module) {
  run().then((pass) => process.exit(pass ? 0 : 1));
}
