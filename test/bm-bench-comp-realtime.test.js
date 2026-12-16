// test/bm-bench-comp-realtime.test.js — BM-Comp C1.2 Realtime Listen & C1.3 Realtime Subtitles
// dataset SHA-256, --dry-run, --import-room-run, 3-lane provenance falsification, China .com
// compliance projection (0 foreign-brand leaks), SVG freshness & archive SHA256SUMS gate (BEL-401 Part 2).
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const { describe, test, ok, eq, run } = require('./harness');
const {
  checkTextHygiene,
  validateLedger,
  resolveActiveLedgerPath,
  validateCompetitiveRealtimeLedger,
} = require('../eval/bench/validate.js');
const CompRealtime = require('../eval/bench/runners/comp-realtime.js');
const ExportSiteData = require('../eval/bench/report/export-site-data.js');
const ExportPng = require('../eval/bench/report/export-png.js');
const ChinaGate = require('../build/china-gate.js');

const ROOT = path.join(__dirname, '..');
const PKG = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));

function sha256File(absPath) {
  return crypto.createHash('sha256').update(fs.readFileSync(absPath)).digest('hex');
}

describe('BM-Comp C1.2 + C1.3 — Frozen Dataset, Linked 68-Clip Audio Corpus & --dry-run (BEL-401 Part 2)', () => {
  test('competitive-realtime-v1.json passes SHA256 integrity, 8 C1.2 + 8 C1.3 scenarios & corpus link', () => {
    const ds = CompRealtime.loadDataset();
    const errs = CompRealtime.verifyDataset(ds, { rootDir: ROOT });
    eq(errs.length, 0, errs.join('\n'));
    eq(ds.schema, 'belliedmonkey.bm-bench-comp-realtime-dataset.v1');
    eq(ds.scenarioCount, 16);
    eq(ds.c12Count, 8);
    eq(ds.c13Count, 8);
    eq(ds.protocol.freeCreditSpendAllowed, 0);
    eq(ds.protocol.targetCostUsd, 0);
    eq(ds.protocol.silentNonInterferingMode, true);
    eq(ds.linkedAudioCorpus.totalClips, 68);
    eq(ds.linkedAudioCorpus.datasetSha256, sha256File(CompRealtime.ASR_DATASET_PATH));
  });

  test('comp-realtime.js --dry-run runs offline at $0 and package.json wires bench:comp:realtime', () => {
    const plan = CompRealtime.runDryPlan({ rootDir: ROOT });
    eq(plan.mode, 'dry-run');
    eq(plan.costUsd, 0);
    eq(plan.freeCreditSpendUsd, 0);
    eq(plan.dataset.scenarioCount, 16);
    eq(plan.dataset.c12Count, 8);
    eq(plan.dataset.c13Count, 8);
    eq(plan.dataset.linkedAudioCorpusClips, 68);
    eq(plan.verifiedSourceLedgers.modelAsrV1, true);
    eq(plan.verifiedSourceLedgers.modelTtsV2, true);
    eq(plan.verifiedSourceLedgers.bel20NonDiagReport, true);

    const cli = spawnSync(process.execPath, [path.join(ROOT, 'eval', 'bench', 'runners', 'comp-realtime.js'), '--dry-run'], {
      cwd: ROOT,
      encoding: 'utf8',
    });
    eq(cli.status, 0, cli.stderr || cli.stdout);
    ok(cli.stdout.includes('BM-Comp C1.2 + C1.3 dry-run') && cli.stdout.includes('cost=$0.00'));
    eq(PKG.scripts['bench:comp:realtime'], 'node eval/bench/runners/comp-realtime.js');
  });

  test('--import-room-run imports daytime physical-device acoustic runs cleanly without schema changes & rejects bad imports', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-comp-rt-import-'));
    try {
      const ds = CompRealtime.loadDataset();
      const goodImportPath = path.join(tmpDir, 'room-run.json');
      const goodPayload = {
        schema: 'belliedmonkey.bm-bench-comp-room-import.v1',
        recordedOn: '2026-12-17',
        corpusDatasetSha256: ds.linkedAudioCorpus.datasetSha256,
        acousticSetup: {
          roomType: 'quiet-office',
          playbackDevice: 'MacBook Pro speaker @ vol 58 (~65 dB SPL at 35 cm)',
          ambientNoiseFloorDba: 36,
          captureDevice: 'iPhone 14 Pro (iOS 26)',
        },
        competitorRuns: [
          {
            competitorId: 'apple-translate-conv',
            battleground: 'C1.2',
            appVersion: 'iOS 26 built-in',
            tierTested: 'free-default',
            clipsEvaluated: ['b4-turn-en-zh-vol58'],
            observedMetrics: {
              turnAttributionAccuracyPct: 100,
              firstOutputLatencyP50Ms: 1450,
              freeCapHitDuringRun: false,
            },
            evidenceNotes: 'Synthetic schema round-trip test only (not committed).',
          },
        ],
      };
      fs.writeFileSync(goodImportPath, JSON.stringify(goodPayload, null, 2), 'utf8');

      const { report } = CompRealtime.runBenchmark({
        rootDir: ROOT,
        importRoomRun: goodImportPath,
        write: false,
      });
      eq(validateCompetitiveRealtimeLedger(report, ROOT).length, 0);
      eq(report.selfMeasured.competitors.status, 'measured-imported');
      eq(report.selfMeasured.competitors.importedCount, 1);
      const appleRow = report.freeTierCapabilityMatrix.c12RealtimeListen.find((r) => r.id === 'apple-translate-conv');
      const doubaoRow = report.freeTierCapabilityMatrix.c12RealtimeListen.find((r) => r.id === 'doubao-liveinterpret-free');
      eq(appleRow.liveRunStatus, 'measured');
      eq(appleRow.provenance, 'self-measured');
      eq(appleRow.selfMeasuredRoomMetrics.firstOutputLatencyP50Ms, 1450);
      eq(doubaoRow.liveRunStatus, 'pending-daytime-acoustic-capture');
      eq(doubaoRow.provenance, 'verified-product-spec');

      // Mismatched corpus SHA-256 MUST fail loudly
      const badShaPath = path.join(tmpDir, 'bad-sha.json');
      fs.writeFileSync(badShaPath, JSON.stringify({ ...goodPayload, corpusDatasetSha256: '0'.repeat(64) }), 'utf8');
      let threw = false;
      try {
        CompRealtime.runBenchmark({ rootDir: ROOT, importRoomRun: badShaPath, write: false });
      } catch (e) {
        threw = String(e.message).includes('corpusDatasetSha256 mismatch');
      }
      ok(threw, 'expected --import-room-run to reject mismatched corpusDatasetSha256');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('BM-Comp C1.2 + C1.3 — Three-Lane Provenance, Mandatory competitorStrengths & Falsification Gates', () => {
  test('bench/results/competitive/realtime-v1.json passes strict schema, $0 budget & zero fabricated scores', () => {
    const ledgerPath = path.join(ROOT, 'bench', 'results', 'competitive', 'realtime-v1.json');
    ok(fs.existsSync(ledgerPath), 'missing bench/results/competitive/realtime-v1.json');
    const doc = JSON.parse(fs.readFileSync(ledgerPath, 'utf8'));

    const errs = validateCompetitiveRealtimeLedger(doc, ROOT);
    eq(errs.length, 0, errs.join('\n'));
    eq(doc.compositeScore, null);
    eq(doc.costUsd, 0);
    eq(doc.freeCreditSpendUsd, 0);
    eq(doc.semanticHumanReview, 0);
    eq(doc.selfMeasured.belliedMonkey.totalScenarios, 16);
    eq(doc.selfMeasured.belliedMonkey.passedScenarios, 16);
    eq(doc.selfMeasured.competitors.status, 'pending-daytime-acoustic-capture');
    eq(doc.selfMeasured.competitors.importedCount, 0);
    eq(doc.freeTierCapabilityMatrix.c12RealtimeListen.length, 8);
    eq(doc.freeTierCapabilityMatrix.c13RealtimeSubtitles.length, 5);
    ok(doc.vendorReportedPaidTiers.entryCount >= 12);

    // Full BM-Bench active ledger validator also passes
    const activeLedger = JSON.parse(fs.readFileSync(resolveActiveLedgerPath(ROOT), 'utf8'));
    eq(validateLedger(activeLedger, ROOT).length, 0);
  });

  test('falsification: validator rejects missing C1.2/C1.3 strengths, blended provenance, fabricated competitor metrics, missing chinaAvailable & secrets', () => {
    const base = JSON.parse(fs.readFileSync(path.join(ROOT, 'bench', 'results', 'competitive', 'realtime-v1.json'), 'utf8'));

    // 1. Empty competitorStrengths or missing C1.3 strength MUST fail
    const noStrengths = JSON.parse(JSON.stringify(base));
    noStrengths.competitorStrengths = [];
    ok(validateCompetitiveRealtimeLedger(noStrengths, ROOT).some((e) => e.includes('competitorStrengths')));

    const onlyC12Strengths = JSON.parse(JSON.stringify(base));
    onlyC12Strengths.competitorStrengths = onlyC12Strengths.competitorStrengths.filter((s) => s.battleground === 'C1.2');
    ok(validateCompetitiveRealtimeLedger(onlyC12Strengths, ROOT).some((e) => e.includes('BOTH C1.2 and C1.3')));

    // 2. Blending self-measured into vendorReportedPaidTiers MUST fail
    const blendedVendor = JSON.parse(JSON.stringify(base));
    blendedVendor.vendorReportedPaidTiers.entries[0].provenance = 'self-measured';
    ok(validateCompetitiveRealtimeLedger(blendedVendor, ROOT).some((e) => e.includes('vendor-reported or third-party')));

    // 3. Pending competitor claiming self-measured OR carrying fabricated room metrics MUST fail
    const fakeProv = JSON.parse(JSON.stringify(base));
    const pendingRow = fakeProv.freeTierCapabilityMatrix.c12RealtimeListen.find((r) => r.liveRunStatus === 'pending-daytime-acoustic-capture');
    pendingRow.provenance = 'self-measured';
    ok(validateCompetitiveRealtimeLedger(fakeProv, ROOT).some((e) => e.includes('non-measured competitor')));

    const fakeMetrics = JSON.parse(JSON.stringify(base));
    const pendingSub = fakeMetrics.freeTierCapabilityMatrix.c13RealtimeSubtitles.find((r) => r.liveRunStatus === 'pending-daytime-acoustic-capture');
    pendingSub.selfMeasuredRoomMetrics = { enCleanWerPct: 9.9 };
    ok(validateCompetitiveRealtimeLedger(fakeMetrics, ROOT).some((e) => e.includes('zero fabricated scores')));

    const fakePendingRuns = JSON.parse(JSON.stringify(base));
    fakePendingRuns.selfMeasured.competitors.runs = [{ competitorId: 'apple-translate-conv' }];
    ok(validateCompetitiveRealtimeLedger(fakePendingRuns, ROOT).some((e) => e.includes('empty runs')));

    // 4. Missing chinaAvailable boolean MUST fail
    const missingCn = JSON.parse(JSON.stringify(base));
    delete missingCn.freeTierCapabilityMatrix.c12RealtimeListen[1].chinaAvailable;
    ok(validateCompetitiveRealtimeLedger(missingCn, ROOT).some((e) => e.includes('chinaAvailable')));

    // 5. Non-zero budget or compositeScore MUST fail
    const badBudget = JSON.parse(JSON.stringify(base));
    badBudget.freeCreditSpendUsd = 0.05;
    badBudget.costUsd = 0.01;
    badBudget.compositeScore = 95;
    const budgetErrs = validateCompetitiveRealtimeLedger(badBudget, ROOT);
    ok(budgetErrs.some((e) => e.includes('freeCreditSpendUsd')));
    ok(budgetErrs.some((e) => e.includes('costUsd')));
    ok(budgetErrs.some((e) => e.includes('compositeScore')));

    // 6. Private path leak MUST fail
    const leaky = JSON.parse(JSON.stringify(base));
    leaky.taxonomyNote += ' /workspace/private-creds';
    ok(validateCompetitiveRealtimeLedger(leaky, ROOT).some((e) => e.includes('forbidden private path')));
  });
});

describe('BM-Comp C1.2 + C1.3 — China .com Compliance Projection, SVG Validity & Archive SHA256SUMS', () => {
  test('filtering chinaAvailable=true passes ExportSiteData.assertChinaCompliant and build/china-gate.js with 0 hits', () => {
    const doc = JSON.parse(fs.readFileSync(path.join(ROOT, 'bench', 'results', 'competitive', 'realtime-v1.json'), 'utf8'));

    const cnC12 = doc.freeTierCapabilityMatrix.c12RealtimeListen.filter((r) => r.chinaAvailable === true);
    const cnC13 = doc.freeTierCapabilityMatrix.c13RealtimeSubtitles.filter((r) => r.chinaAvailable === true);
    const cnStrengths = doc.competitorStrengths.filter((s) => s.chinaAvailable === true);
    const cnVendor = doc.vendorReportedPaidTiers.entries
      .filter((e) => e.chinaAvailable === true)
      .map((e) => ({
        id: e.id,
        battleground: e.battleground,
        vendor: e.vendor,
        product: e.product,
        tier: e.tier,
        regionScope: e.regionScope,
        provenance: e.provenance,
        publicationDate: e.publicationDate,
        sourceUrl: e.sourceUrl,
        summary: e.chinaSafeSummary || '',
      }));

    ok(cnC12.length >= 5, `expected >=5 chinaAvailable C1.2 rows, got ${cnC12.length}`);
    ok(cnC13.length >= 4, `expected >=4 chinaAvailable C1.3 rows, got ${cnC13.length}`);
    ok(cnStrengths.some((s) => s.battleground === 'C1.2') && cnStrengths.some((s) => s.battleground === 'C1.3'));
    ok(cnVendor.length >= 7, `expected >=7 chinaAvailable vendor entries, got ${cnVendor.length}`);

    for (const [label, payload] of [
      ['cn-comp-c12-listen.json', cnC12],
      ['cn-comp-c13-subtitles.json', cnC13],
      ['cn-comp-realtime-strengths.json', cnStrengths],
      ['cn-comp-realtime-vendor.json', cnVendor],
    ]) {
      const json = JSON.stringify(payload);
      ok(ExportSiteData.assertChinaCompliant(json, label));
      eq(ChinaGate.scan([{ name: label, text: json }]).length, 0);
    }
  });

  test('bm-comp-c1-realtime.svg is fresh, valid XML, >=1000x600, clearly separates provenance & passes hygiene', () => {
    const svgPath = path.join(ROOT, 'bench', 'results', 'charts', 'bm-comp-c1-realtime.svg');
    ok(fs.existsSync(svgPath), 'missing bench/results/charts/bm-comp-c1-realtime.svg');
    const actual = fs.readFileSync(svgPath, 'utf8');
    const doc = JSON.parse(fs.readFileSync(path.join(ROOT, 'bench', 'results', 'competitive', 'realtime-v1.json'), 'utf8'));
    const expected = CompRealtime.renderCompRealtimeSvg(doc);

    ok(actual.startsWith('<svg ') && actual.trim().endsWith('</svg>'), 'invalid SVG root');
    eq(actual, expected, 'bm-comp-c1-realtime.svg drifted from bench/results/competitive/realtime-v1.json');
    const dims = ExportPng.parseSvgDimensions(actual, 'bm-comp-c1-realtime.svg');
    ok(dims.width >= 1000 && dims.height >= 600, `unexpected SVG dimensions: ${JSON.stringify(dims)}`);
    ok(actual.includes('self-measured') && actual.includes('verified-product-spec') && actual.includes('pending-daytime-acoustic-capture'));
    ok(actual.includes('Where Competitors Beat Us Today'));
    eq(checkTextHygiene(actual, 'bm-comp-c1-realtime.svg').length, 0);
  });

  test('experiment archive bm-bench-c1-realtime-20261216 has valid REPORT.md, MANIFEST.json, SHA256SUMS & dual index entries', () => {
    const expId = 'bm-bench-c1-realtime-20261216';
    const expDir = path.join(ROOT, 'docs', 'qa', 'experiments', expId);
    for (const f of ['REPORT.md', 'MANIFEST.json', 'SHA256SUMS']) {
      const abs = path.join(expDir, f);
      ok(fs.existsSync(abs), `missing archive file ${f}`);
      eq(checkTextHygiene(fs.readFileSync(abs, 'utf8'), f).length, 0);
    }

    const sums = fs.readFileSync(path.join(expDir, 'SHA256SUMS'), 'utf8').trim().split(/\r?\n/).filter(Boolean);
    ok(sums.length >= 6, 'SHA256SUMS must pin dataset, runner, ledger, SVG, REPORT & MANIFEST');
    for (const line of sums) {
      const m = line.match(/^([0-9a-f]{64})\s{2}(.+)$/);
      ok(m, `malformed SHA256SUMS line: ${line}`);
      const target = path.resolve(ROOT, m[2]);
      ok(fs.existsSync(target), `SHA256SUMS target missing: ${m[2]}`);
      eq(sha256File(target), m[1], `SHA256 mismatch for ${m[2]}`);
    }

    const expReadme = fs.readFileSync(path.join(ROOT, 'docs', 'qa', 'experiments', 'README.md'), 'utf8');
    const evalIndex = fs.readFileSync(path.join(ROOT, 'docs', 'evaluations.md'), 'utf8');
    ok(expReadme.includes(expId), 'docs/qa/experiments/README.md missing bm-bench-c1-realtime-20261216');
    ok(evalIndex.includes(expId), 'docs/evaluations.md missing bm-bench-c1-realtime-20261216');
  });
});

if (require.main === module) {
  run().then((pass) => process.exit(pass ? 0 : 1));
}
