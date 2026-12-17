// test/bm-bench-w2-ux2.test.js — BM-Bench v2 Wave 3 Track 3 · BEL-400 Part A regression & integrity gate.
// Covers: W2+UX2 --dry-run & frozen Track-P dataset integrity, UX-13/14 Layer-1/Layer-2/Safari parity metrics,
// code/CLI/URL/math zero-corruption & cross-paragraph terminology/pronoun evaluators, 5-source real-production
// media subtitle prefetch/UX-12/UX-09 simulation, Tier 2 BEL-339 12/16+4/16 honesty & zero-UDID BAN-21 hygiene,
// schema & falsification guards on validateWebV2Ledger / validateUxTier2Ledger, SVG freshness, and SHA256SUMS.
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { describe, test, ok, eq } = require('./harness');
const {
  RAW_DEVICE_UDID_RE,
  checkTextHygiene,
  validateLedger,
  validateWebV2Ledger,
  validateUxTier2Ledger,
  resolveActiveLedgerPath,
} = require('../eval/bench/validate.js');
const Byok = require('../eval/bench/lib/byok.js');
const W2 = require('../eval/bench/runners/web-quality.js');

const ROOT = path.join(__dirname, '..');

function sha256File(absPath) {
  return crypto.createHash('sha256').update(fs.readFileSync(absPath)).digest('hex');
}

function deepClone(obj) {
  return JSON.parse(JSON.stringify(obj));
}

describe('BM-Web W2 & BM-UX Tier 2 — Dry-Run & Frozen Track-P Dataset (BEL-400)', () => {
  test('dryRunPlan enforces $0 free credit, <=$0.20 BYOK cap, compositeScore=null, and 10 slices + 5 media streams', () => {
    const plan = W2.dryRunPlan({ mode: 'all', capUsd: 0.20, rootDir: ROOT });
    eq(plan.ok, true);
    eq(plan.mode, 'dry-run');
    eq(plan.requestedMode, 'all');
    eq(plan.freeCreditSpendUsd, 0);
    eq(plan.budgetCapUsd, 0.20);
    eq(plan.compositeScore, null);
    eq(plan.semanticHumanReview, 0);
    eq(plan.qualityPass, false);
    eq(plan.silentExecution, true);
    eq(plan.webPlan.webpageSliceCount, 10);
    eq(plan.webPlan.mediaStreamCount, 5);
    eq(plan.uxTier2Plan.costUsd, 0);
    eq(plan.uxTier2Plan.bel339MeasuredCells, 12);
    eq(plan.uxTier2Plan.tier2PendingPhysicalCells, 4);
    eq(plan.uxTier2Plan.enduranceDurationSec, 1800);
    eq(plan.uxTier2Plan.udidRedactionEnforced, true);
  });

  test('frozen eval/bench/datasets/web-quality-v2.json passes verifyDataset with exact SHA-256 lock', () => {
    const ds = W2.loadDataset(W2.DATASET_PATH);
    const errs = W2.verifyDataset(ds);
    eq(errs.length, 0, errs.join('\n'));
    eq(ds.track, 'Track-P');
    eq(ds.webpageSliceCount, 10);
    eq(ds.mediaStreamCount, 5);
    ok(/^[a-f0-9]{64}$/.test(ds.itemsSha256), 'itemsSha256 must be 64-hex SHA-256');
  });

  test('BYOK free-credit guard blocks bmg_ / bt-relay / grant', () => {
    let blocked = 0;
    try { Byok.assertNotFreeCredit('bmg_grant_sample', 'https://api.deepseek.com/v1/chat/completions', 'deepseek'); }
    catch (e) { if (String(e.message).includes('FREE_CREDIT_FORBIDDEN')) blocked++; }
    try { Byok.assertNotFreeCredit('sk-byok', 'https://api.belliedmonkey.com/functions/v1/bt-relay/chat', 'grant'); }
    catch (e) { if (String(e.message).includes('FREE_CREDIT_FORBIDDEN')) blocked++; }
    eq(blocked, 2);
  });
});

describe('BM-Web W2 — UX-13/14 Classification, Protection & Consistency Evaluators (BEL-400)', () => {
  test('evaluateUx1314Matrix measures 0% foreign false-skip, 0% pure-native leak, 0% tech-mixed leak (post-BEL-431), 100% accuracy, L2 & Safari parity', async () => {
    const ds = W2.loadDataset(W2.DATASET_PATH);
    const res = await W2.evaluateUx1314Matrix(ds, ROOT);
    eq(res.foreignFalseSkipRatePct, 0);
    eq(res.pureNativeLeakRatePct, 0);
    eq(res.techMixedNativeTotal, 4);
    eq(res.techMixedNativeLeakRatePct, 0);
    eq(res.nativeLeakRatePct, 0);
    eq(res.overallAccuracyPct, 100);
    eq(res.layer2ThreeGateChecks.passRatePct, 100);
    eq(res.layer2ThreeGateChecks.passed, 6);
    eq(res.safariParity.passed, true);
    eq(res.safariParity.detectorNull, true);
  });

  test('evaluateProtectionItem verifies exact code, CLI flags, URLs, math & footnote preservation and catches corruption', () => {
    const target = {
      unitId: 'td-p1',
      requiredTokens: [
        { kind: 'cli-flag', token: '--flavor china' },
        { kind: 'url', token: 'https://api.example.com/v1/chat' },
        { kind: 'math', token: '$E = mc^2$', acceptRegex: '\\$?\\s*E\\s*=\\s*m\\s*c\\^2\\s*\\$?' },
      ],
    };
    const good = W2.evaluateProtectionItem(target, '使用 --flavor china 调用 https://api.example.com/v1/chat 并验证 $E = mc^2$。');
    eq(good.zeroCorruption, true);
    eq(good.preservedTokens, 3);

    const bad = W2.evaluateProtectionItem(target, '使用 --风味 中国 调用 https://api.example.com/v1/chat 并验证能量公式。');
    eq(bad.zeroCorruption, false);
    eq(bad.preservedTokens, 1);
  });

  test('evaluateConsistencyArticle detects cross-paragraph terminology consistency and pronoun gender drift', () => {
    const article = {
      id: 'unit-article',
      sourceLang: 'en',
      targetLang: 'zh-CN',
      segments: [
        { id: 'p1', text: 'Dr. Vance designed the circuit breaker. She verified it.' },
        { id: 'p2', text: 'The circuit breaker tripped safely when she tested it.' },
      ],
      recurringTerms: [
        { term: 'circuit breaker', accept: ['熔断器', '断路器'] },
      ],
      pronounChain: {
        referent: 'Dr. Vance',
        expectedPronoun: '她',
        forbiddenDriftPronoun: '他',
        paragraphIds: ['p1', 'p2'],
      },
    };

    const consistentMap = new Map([
      ['p1', '万斯博士设计了熔断器。她对其进行了验证。'],
      ['p2', '在她测试时，熔断器安全触发。'],
    ]);
    const cRes = W2.evaluateConsistencyArticle(article, consistentMap);
    eq(cRes.termEval.consistentTerms, 1);
    eq(cRes.pronounEval.consistencyPct, 100);

    const driftedMap = new Map([
      ['p1', '万斯博士设计了熔断器。她对其进行了验证。'],
      ['p2', '在他测试时，断路器安全触发。'],
    ]);
    const dRes = W2.evaluateConsistencyArticle(article, driftedMap);
    eq(dRes.termEval.consistentTerms, 0);
    eq(dRes.pronounEval.consistencyPct, 50);
  });

  test('runMultiSourceMediaSuite runs all 5 real production sources with 100% steady non-seek hit, 0 drops & 100% 1-line budget', async () => {
    const ds = W2.loadDataset(W2.DATASET_PATH);
    const ms = await W2.runMultiSourceMediaSuite(ds, ROOT);
    eq(ms.streamCount, 5);
    eq(ms.simulationRunCount, 6);
    eq(ms.steadyNonSeekPrefetchHitRatePct, 100);
    eq(ms.totalSilentDrops, 0);
    eq(ms.zeroSilentDrops, true);
    eq(ms.lineBudgetCompliancePct, 100);
    eq(ms.totalHtmlTagLeaks, 0);
    eq(ms.totalSameLangApiCalls, 0);
    ok(ms.totalRenderedLineChecks >= 4000, `expected >= 4000 line checks, got ${ms.totalRenderedLineChecks}`);

    const yt = ms.runs.find((r) => r.streamId === 'media-01-youtube-tech-talk');
    const pod = ms.runs.find((r) => r.streamId === 'media-02-podcast-webvtt-transcript');
    const asr = ms.runs.find((r) => r.streamId === 'media-04-asr-source-noisy-stream');
    ok(yt && yt.postSeekRecoveryMs != null && yt.postSeekRecoveryMs <= 3000, 'YouTube seek recovery must finish <= 3000ms');
    ok(pod && pod.sameLangSkippedCount === 2 && pod.sameLangApiCalls === 0, 'Podcast must skip 2 zh-CN cues with 0 API calls');
    ok(asr && asr.transientRetryRecovered === true && asr.starvationVisibleErrorCount >= 1, 'ASR must recover HTTP 500 & show starvation error');
  });
});

describe('BM-UX Tier 2 — BAN-21 Zero-UDID Hygiene, Parsers & BEL-339 Honesty (BEL-400)', () => {
  test('redactDeviceCtlOutput strips owner names, hostnames, USB UDIDs and CoreDevice UUIDs completely', () => {
    const sample = [
      'Name                       Hostname   Identifier                                State      Model                                    Reality',
      '-------------------------- ---------- ----------------------------------------- ---------- ---------------------------------------- ---------',
      'Alice-iPhone               alice.local  0000DEAD-0000BEEF12345678 (UDID)        connected  iPhone 14 Pro (iPhone15,2)               physical',
      'Sim-iPad                   none         8A1B2C3D-4E5F-6789-ABCD-EF0123456789    shutdown   iPad Pro 13-inch (iPad17,4)              simulated',
    ].join('\n');
    const out = W2.redactDeviceCtlOutput(sample);
    eq(out.physicalDeviceCount, 1);
    eq(out.physicalIpadConnected, false);
    eq(out.simulatedDevicesCount, 1);
    eq(out.rawUdidIncluded, false);
    eq(out.physicalDevices[0].model, 'iPhone 14 Pro (iPhone15,2)');
    eq(out.physicalDevices[0].state, 'connected');
    eq(out.physicalDevices[0].udid, '<REDACTED>');
    const raw = JSON.stringify(out);
    ok(!raw.includes('Alice'), 'owner device name must never survive redaction');
    ok(!raw.includes('0000DEAD'), 'raw USB UDID must never survive redaction');
    ok(!RAW_DEVICE_UDID_RE.test(raw), 'RAW_DEVICE_UDID_RE must not match redacted output');
  });

  test('parseTimeLOutput accurately converts macOS /usr/bin/time -l bytes to MB and computes CPU%', () => {
    const sample = [
      '        1.20 real         0.90 user         0.30 sys',
      '           268435456  maximum resident set size',
      '           134217728  peak memory footprint',
    ].join('\n');
    const stats = W2.parseTimeLOutput(sample);
    eq(stats.peakRssMb, 256);
    eq(stats.peakFootprintMb, 128);
    eq(stats.cpuPct, 100);
  });

  test('importBel339Matrix preserves 12/16 measured + 4/16 pending-non-destructive-daytime-install cells with null metrics', () => {
    const m = W2.importBel339Matrix(ROOT);
    eq(m.totalCells, 16);
    eq(m.measuredCells, 12);
    eq(m.pendingCells, 4);
    const pending = m.cells.filter((c) => c.status === 'pending-non-destructive-daytime-install');
    eq(pending.length, 4);
    for (const c of pending) {
      eq(c.metrics, null);
      ok(c.provenance !== 'self-measured', `pending cell ${c.id} must not claim self-measured`);
    }
  });
});

describe('BM-Web W2 & BM-UX Tier 2 — Ledgers, Falsification Guards, SVG Freshness & SHA256SUMS (BEL-400)', () => {
  test('bench/results/web-v2.json passes validator, <=$0.20 cap, $0 free credit, and rejects falsifications', () => {
    const p = path.join(ROOT, 'bench', 'results', 'web-v2.json');
    ok(fs.existsSync(p), 'missing bench/results/web-v2.json');
    const w2 = JSON.parse(fs.readFileSync(p, 'utf8'));
    const errs = validateWebV2Ledger(w2, ROOT);
    eq(errs.length, 0, errs.join('\n'));
    eq(w2.schema, 'belliedmonkey.bm-bench-web.v2');
    eq(w2.compositeScore, null);
    eq(w2.freeCreditSpendUsd, 0);
    eq(w2.semanticHumanReview, 0);
    eq(w2.qualityPass, false);
    ok(w2.costUsd > 0 && w2.costUsd <= 0.20, `expected live costUsd in (0, 0.20], got ${w2.costUsd}`);
    eq(w2.chromeDom.slicesRun, 10);
    eq(w2.chromeDom.slicesPassed, 10);
    eq(w2.chromeDom.darkModeAdaptiveContrastPassed, true);

    // Falsification guards
    const badScore = deepClone(w2); badScore.compositeScore = 95;
    ok(validateWebV2Ledger(badScore, ROOT).length > 0, 'non-null compositeScore must fail');
    const badCredit = deepClone(w2); badCredit.freeCreditSpendUsd = 0.01;
    ok(validateWebV2Ledger(badCredit, ROOT).length > 0, 'non-zero freeCreditSpendUsd must fail');
    const badQuality = deepClone(w2); badQuality.qualityPass = true;
    ok(validateWebV2Ledger(badQuality, ROOT).length > 0, 'qualityPass=true with semanticHumanReview=0 must fail');
    const badDrop = deepClone(w2); badDrop.mediaSuite.totalSilentDrops = 1;
    ok(validateWebV2Ledger(badDrop, ROOT).length > 0, 'non-zero silent drops must fail');
  });

  test('bench/results/ux-tier2-v1.json passes validator, zero raw UDIDs, and rejects fabricated physical/model metrics', () => {
    const p = path.join(ROOT, 'bench', 'results', 'ux-tier2-v1.json');
    ok(fs.existsSync(p), 'missing bench/results/ux-tier2-v1.json');
    const ux2 = JSON.parse(fs.readFileSync(p, 'utf8'));
    const errs = validateUxTier2Ledger(ux2, ROOT);
    eq(errs.length, 0, errs.join('\n'));
    eq(ux2.schema, 'belliedmonkey.bm-bench-ux-tier2.v1');
    eq(ux2.compositeScore, null);
    eq(ux2.freeCreditSpendUsd, 0);
    eq(ux2.costUsd, 0);
    eq(ux2.silentExecution, true);
    eq(ux2.endurance30Min.totalLeakedTimers, 0);
    eq(ux2.endurance30Min.totalSilentDropsOrStalls, 0);
    eq(ux2.physicalBatteryThermal.status, 'pending-daytime-battery-run');
    eq(ux2.physicalBatteryThermal.batteryDrainPctPerHr, null);
    ok(!RAW_DEVICE_UDID_RE.test(JSON.stringify(ux2)), 'raw UDID must never appear in ux-tier2-v1.json');

    // Falsification guards
    const badUdid = deepClone(ux2); badUdid.usbDeviceTopology.physicalDevices[0].udid = '0000DEAD-0000BEEF12345678';
    ok(validateUxTier2Ledger(badUdid, ROOT).length > 0, 'raw UDID must fail validator');
    const badPendingCell = deepClone(ux2);
    badPendingCell.bel339Matrix.cells.find((c) => c.status === 'pending-non-destructive-daytime-install').metrics = { p90Ms: 25 };
    ok(validateUxTier2Ledger(badPendingCell, ROOT).length > 0, 'fabricated physical cell metrics must fail');
    const badUninstalled = deepClone(ux2);
    badUninstalled.macOnDeviceResources.stages.find((s) => s.status === 'not-installed-locally').peakRssMb = 180;
    ok(validateUxTier2Ledger(badUninstalled, ROOT).length > 0, 'fabricated RSS on not-installed-locally must fail');
    const badBattery = deepClone(ux2); badBattery.physicalBatteryThermal.batteryDrainPctPerHr = 9.5;
    ok(validateUxTier2Ledger(badBattery, ROOT).length > 0, 'fabricated battery drain must fail');
    const badTimer = deepClone(ux2); badTimer.endurance30Min.totalLeakedTimers = 2;
    ok(validateUxTier2Ledger(badTimer, ROOT).length > 0, 'leaked timers > 0 must fail');
  });

  test('bm-web-w2-ux2.svg matches deterministic renderWebW2Ux2Svg() output and passes hygiene', () => {
    const w2 = JSON.parse(fs.readFileSync(path.join(ROOT, 'bench', 'results', 'web-v2.json'), 'utf8'));
    const ux2 = JSON.parse(fs.readFileSync(path.join(ROOT, 'bench', 'results', 'ux-tier2-v1.json'), 'utf8'));
    const svgPath = path.join(ROOT, 'bench', 'results', 'charts', 'bm-web-w2-ux2.svg');
    ok(fs.existsSync(svgPath), 'missing bench/results/charts/bm-web-w2-ux2.svg');
    const actual = fs.readFileSync(svgPath, 'utf8');
    const expected = W2.renderWebW2Ux2Svg(w2, ux2);
    eq(actual, expected, 'SVG chart must match renderWebW2Ux2Svg(webV2, uxTier2) byte-for-byte');
    eq(checkTextHygiene(actual, 'bm-web-w2-ux2.svg').length, 0);
    ok(!RAW_DEVICE_UDID_RE.test(actual), 'raw UDID must never appear in SVG');
  });

  test('experiment archive bm-bench-w2-ux2-20261217 SHA256SUMS, MANIFEST, REPORT and top-level validateLedger all pass', () => {
    const archDir = path.join(ROOT, 'docs', 'qa', 'experiments', 'bm-bench-w2-ux2-20261217');
    const sumsPath = path.join(archDir, 'SHA256SUMS');
    const manifestPath = path.join(archDir, 'MANIFEST.json');
    const reportPath = path.join(archDir, 'REPORT.md');
    ok(fs.existsSync(sumsPath) && fs.existsSync(manifestPath) && fs.existsSync(reportPath), 'missing archive files');

    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    eq(manifest.freeCreditSpendUsd, 0);
    eq(manifest.compositeScore, null);
    eq(manifest.semanticHumanReview, 0);
    eq(manifest.qualityPass, false);
    const manRaw = JSON.stringify(manifest);
    ok(!/"[^"]*(?:Key|Token|Secret)"\s*:/i.test(manRaw), 'MANIFEST.json must not contain *Key*/*Token*/*Secret* fields');
    ok(!RAW_DEVICE_UDID_RE.test(manRaw), 'MANIFEST.json must not contain raw UDIDs');
    ok(!RAW_DEVICE_UDID_RE.test(fs.readFileSync(reportPath, 'utf8')), 'REPORT.md must not contain raw UDIDs');

    const lines = fs.readFileSync(sumsPath, 'utf8').trim().split('\n').filter(Boolean);
    ok(lines.length >= 6, `expected >= 6 SHA256SUMS entries, got ${lines.length}`);
    for (const line of lines) {
      const m = /^([a-f0-9]{64})\s+(.+)$/.exec(line.trim());
      ok(m, `malformed SHA256SUMS line: ${line}`);
      const target = path.join(ROOT, m[2]);
      ok(fs.existsSync(target), `SHA256SUMS target missing: ${m[2]}`);
      eq(sha256File(target), m[1], `SHA256 mismatch on ${m[2]}`);
    }

    const activeLedger = JSON.parse(fs.readFileSync(resolveActiveLedgerPath(ROOT), 'utf8'));
    const topErrs = validateLedger(activeLedger, ROOT);
    eq(topErrs.length, 0, topErrs.join('\n'));
  });

  test('BEL-400 Part B: dual-site v2Rollup covers all 12 BM-Bench v2 tracks & keeps China bundle 0 foreign brands', () => {
    const ExportSiteData = require('../eval/bench/report/export-site-data.js');
    const ChinaGate = require('../build/china-gate.js');
    const g = JSON.parse(fs.readFileSync(path.join(ROOT, 'bench', 'results', 'site', 'bm-bench-global.json'), 'utf8'));
    const cRaw = fs.readFileSync(path.join(ROOT, 'bench', 'results', 'site', 'bm-bench-china.json'), 'utf8');
    const c = JSON.parse(cRaw);

    const expectedTracks = [
      'm2bRealSaV2', 'm3Asr', 'm4TtsV2', 'm5Simul',
      'r1Listen', 'r2Subtitles', 'l1Learn',
      'd2OcrDocsV2', 'q1Quick', 'w2Web', 'ux2Tier2', 'c1Competitive',
    ];
    for (const [label, b] of [['global', g], ['china', c]]) {
      ok(b.v2Rollup, `${label} missing v2Rollup`);
      eq(b.v2Rollup.schema, 'belliedmonkey.bm-bench-v2-rollup.v1', `${label} v2Rollup schema`);
      eq(b.v2Rollup.compositeScore, null, `${label} v2Rollup compositeScore must be null`);
      eq(b.v2Rollup.freeCreditSpendUsd, 0, `${label} v2Rollup freeCreditSpendUsd must be 0`);
      for (const t of expectedTracks) {
        ok(b.v2Rollup.tracks[t], `${label} v2Rollup missing track ${t}`);
      }
      eq(b.v2Rollup.tracks.r2Subtitles.postBel407And408Rebench.overallE2eJudgePassPct.after, 85);
      eq(b.v2Rollup.tracks.r1Listen.postBel407And409Rebench.thaiOverlapTrimmed.after, '2/2');
    }
    eq(c.v2Rollup.tracks.d2OcrDocsV2.globalReachableOcr.length, 0, 'China v2Rollup must strip globalReachableOcr');
    eq(c.v2Rollup.tracks.c1Competitive.chinaComplianceFiltered, true, 'China v2Rollup must mark chinaComplianceFiltered=true');
    eq(ExportSiteData.assertChinaCompliant(cRaw, 'bm-bench-china.json'), true);
    eq(ChinaGate.scan([{ name: 'bm-bench-china.json', text: cRaw }]).length, 0);
    eq(ExportSiteData.checkSiteData(ROOT).length, 0);
  });
});
