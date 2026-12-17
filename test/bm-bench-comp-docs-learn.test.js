// test/bm-bench-comp-docs-learn.test.js — BM-Comp C1.4 Document PDF/OCR & C1.5 Foreign-Language Learning
// dataset SHA-256, --dry-run, --import-capture, 3-lane provenance & mandatory competitorStrengths/gaps
// falsification, China .com zero-foreign-brand projection, SVG freshness & archive SHA256SUMS gate (BEL-401 Part 3).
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
  validateCompDocsLearnLedger,
} = require('../eval/bench/validate.js');
const CompDocsLearn = require('../eval/bench/runners/comp-docs-learn.js');
const ExportSiteData = require('../eval/bench/report/export-site-data.js');
const ExportPng = require('../eval/bench/report/export-png.js');
const ChinaGate = require('../build/china-gate.js');

const ROOT = path.join(__dirname, '..');
const PKG = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));

function sha256File(absPath) {
  return crypto.createHash('sha256').update(fs.readFileSync(absPath)).digest('hex');
}

describe('BM-Comp C1.4 + C1.5 — Frozen Dataset, Linked Corpora & --dry-run (BEL-401 Part 3)', () => {
  test('competitive-docs-learn-v1.json passes SHA256 integrity, 8 C1.4 + 8 C1.5 scenarios & linked datasets', () => {
    const ds = CompDocsLearn.loadDataset();
    const errs = CompDocsLearn.verifyDataset(ds, { rootDir: ROOT });
    eq(errs.length, 0, errs.join('\n'));
    eq(ds.schema, 'belliedmonkey.bm-bench-comp-docs-learn-dataset.v1');
    eq(ds.scenarioCount, 16);
    eq(ds.c14Count, 8);
    eq(ds.c15Count, 8);
    eq(ds.protocol.freeCreditSpendAllowed, 0);
    eq(ds.protocol.targetCostUsd, 0);
    eq(ds.protocol.silentNonInterferingMode, true);
    eq(ds.linkedSourceDatasets.docsFrozenSet.datasetSha256, sha256File(CompDocsLearn.DOCS_FROZEN_SET_PATH));
    eq(ds.linkedSourceDatasets.learnPublicSet.datasetSha256, sha256File(CompDocsLearn.LEARN_DATASET_PATH));
  });

  test('comp-docs-learn.js --dry-run runs offline at $0 and package.json wires bench:comp:docs-learn', () => {
    const plan = CompDocsLearn.runDryPlan({ rootDir: ROOT });
    eq(plan.mode, 'dry-run');
    eq(plan.costUsd, 0);
    eq(plan.freeCreditSpendUsd, 0);
    eq(plan.compositeScore, null);
    eq(plan.semanticHumanReview, 0);
    eq(plan.qualityPass, false);
    eq(plan.dataset.scenarioCount, 16);
    eq(plan.dataset.c14Count, 8);
    eq(plan.dataset.c15Count, 8);
    eq(plan.verifiedSourceLedgers.docsV1, true);
    eq(plan.verifiedSourceLedgers.learnV1, true);
    eq(plan.verifiedSourceLedgers.bel403AfterOffline, true);
    eq(plan.verifiedSourceLedgers.bel403Report, true);

    const cli = spawnSync(process.execPath, [path.join(ROOT, 'eval', 'bench', 'runners', 'comp-docs-learn.js'), '--dry-run'], {
      cwd: ROOT,
      encoding: 'utf8',
    });
    eq(cli.status, 0, cli.stderr || cli.stdout);
    ok(cli.stdout.includes('BM-Comp C1.4 + C1.5 dry-run') && cli.stdout.includes('cost=$0.00'));
    eq(PKG.scripts['bench:comp:docs-learn'], 'node eval/bench/runners/comp-docs-learn.js');
  });

  test('--import-capture imports manual browser/app runs cleanly (API + CLI space arg) & rejects bad captures', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-comp-dl-import-'));
    try {
      const ds = CompDocsLearn.loadDataset();
      const goodImportPath = path.join(tmpDir, 'capture.json');
      const goodPayload = {
        schema: 'belliedmonkey.bm-bench-comp-docs-learn-import.v1',
        capturedOn: '2026-12-18',
        datasetItemsSha256: ds.itemsSha256,
        captureSetup: {
          browserOrApp: 'Google Chrome 159.x (clean profile)',
          os: 'macOS 26 (arm64)',
          region: 'china-mainland-direct',
        },
        competitorRuns: [
          {
            competitorId: 'tencent-transmart-free',
            battleground: 'C1.4',
            appVersion: 'Web 2026-12',
            tierTested: 'free-default',
            scenariosEvaluated: ['c14-01-multicolumn-table-spans', 'c14-04-free-tier-limits'],
            observedMetrics: {
              tableColSpanPreserved: true,
              outputEditable: true,
              freeCapHitDuringRun: false,
            },
            evidenceNotes: 'Synthetic schema round-trip test only (not committed).',
          },
          {
            competitorId: 'anki-fsrs6-workflow',
            battleground: 'C1.5',
            appVersion: 'Anki 25.02 Desktop',
            tierTested: 'free-default',
            scenariosEvaluated: ['c15-05-srs-ease-hell-backlog'],
            observedMetrics: {
              fsrs6EnabledByDefault: true,
              manualCardCreationSteps: 4,
            },
            evidenceNotes: 'Synthetic schema round-trip test only (not committed).',
          },
        ],
      };
      fs.writeFileSync(goodImportPath, JSON.stringify(goodPayload, null, 2), 'utf8');

      // API round-trip
      const { report } = CompDocsLearn.runBenchmark({
        rootDir: ROOT,
        importCapture: goodImportPath,
        write: false,
      });
      eq(validateCompDocsLearnLedger(report, ROOT).length, 0);
      eq(report.selfMeasured.competitors.status, 'measured-imported');
      eq(report.selfMeasured.competitors.importedCount, 2);

      const transmartRow = report.freeTierCapabilityMatrix.c14DocumentsOcr.find((r) => r.id === 'tencent-transmart-free');
      const kimiRow = report.freeTierCapabilityMatrix.c14DocumentsOcr.find((r) => r.id === 'kimi-document-free');
      const ankiRow = report.freeTierCapabilityMatrix.c15LanguageLearning.find((r) => r.id === 'anki-fsrs6-workflow');
      const lingqRow = report.freeTierCapabilityMatrix.c15LanguageLearning.find((r) => r.id === 'lingq-free');
      eq(transmartRow.liveRunStatus, 'measured');
      eq(transmartRow.provenance, 'self-measured');
      eq(transmartRow.selfMeasuredCaptureMetrics.outputEditable, true);
      eq(kimiRow.liveRunStatus, 'pending-manual-browser-capture');
      eq(kimiRow.provenance, 'verified-product-spec');
      eq(ankiRow.liveRunStatus, 'measured');
      eq(ankiRow.provenance, 'self-measured');
      eq(lingqRow.liveRunStatus, 'pending-manual-browser-capture');

      // CLI space-separated --import-capture <file> check
      const outJson = path.join(tmpDir, 'out.json');
      const outSvg = path.join(tmpDir, 'out.svg');
      const cli = spawnSync(
        process.execPath,
        [
          path.join(ROOT, 'eval', 'bench', 'runners', 'comp-docs-learn.js'),
          '--run',
          '--import-capture', goodImportPath,
          '--out', outJson,
          '--svg-out', outSvg,
        ],
        { cwd: ROOT, encoding: 'utf8' }
      );
      eq(cli.status, 0, cli.stderr || cli.stdout);
      ok(fs.existsSync(outJson) && fs.existsSync(outSvg));
      const cliDoc = JSON.parse(fs.readFileSync(outJson, 'utf8'));
      eq(cliDoc.selfMeasured.competitors.status, 'measured-imported');
      eq(cliDoc.selfMeasured.competitors.importedCount, 2);

      // Mismatched datasetItemsSha256 MUST fail loudly
      const badShaPath = path.join(tmpDir, 'bad-sha.json');
      fs.writeFileSync(badShaPath, JSON.stringify({ ...goodPayload, datasetItemsSha256: '0'.repeat(64) }), 'utf8');
      let threwSha = false;
      try {
        CompDocsLearn.runBenchmark({ rootDir: ROOT, importCapture: badShaPath, write: false });
      } catch (e) {
        threwSha = String(e.message).includes('datasetItemsSha256 mismatch');
      }
      ok(threwSha, 'expected --import-capture to reject mismatched datasetItemsSha256');

      // Cross-battleground scenario ID MUST fail loudly
      const badBgPath = path.join(tmpDir, 'bad-bg.json');
      const badBgPayload = JSON.parse(JSON.stringify(goodPayload));
      badBgPayload.competitorRuns[0].scenariosEvaluated = ['c15-01-capture-friction-zero-step'];
      fs.writeFileSync(badBgPath, JSON.stringify(badBgPayload), 'utf8');
      let threwBg = false;
      try {
        CompDocsLearn.runBenchmark({ rootDir: ROOT, importCapture: badBgPath, write: false });
      } catch (e) {
        threwBg = String(e.message).includes('belongs to C1.5');
      }
      ok(threwBg, 'expected --import-capture to reject cross-battleground scenarioId');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('BM-Comp C1.4 + C1.5 — Three-Lane Provenance, Mandatory competitorStrengths & Falsification Gates', () => {
  test('bench/results/competitive/docs-learn-v1.json passes strict schema, $0 budget, live post-BEL-403/404 metrics & zero fabricated scores', () => {
    const ledgerPath = path.join(ROOT, 'bench', 'results', 'competitive', 'docs-learn-v1.json');
    ok(fs.existsSync(ledgerPath), 'missing bench/results/competitive/docs-learn-v1.json');
    const doc = JSON.parse(fs.readFileSync(ledgerPath, 'utf8'));

    const errs = validateCompDocsLearnLedger(doc, ROOT);
    eq(errs.length, 0, errs.join('\n'));
    eq(doc.compositeScore, null);
    eq(doc.qualityPass, false);
    eq(doc.semanticHumanReview, 0);
    eq(doc.costUsd, 0);
    eq(doc.freeCreditSpendUsd, 0);
    eq(doc.selfMeasured.belliedMonkey.totalScenarios, 16);
    eq(doc.selfMeasured.belliedMonkey.passedScenarios, 16);
    eq(doc.selfMeasured.belliedMonkey.documentsSummary.unitCountParityPct, 100);
    eq(doc.selfMeasured.belliedMonkey.documentsSummary.entityCheckStrictOkPct, 100);
    eq(doc.selfMeasured.belliedMonkey.learningSummary.alignExactRatePct, 95.31);
    eq(doc.selfMeasured.belliedMonkey.learningSummary.alignCorruptedCount, 0);
    eq(doc.selfMeasured.belliedMonkey.learningSummary.post3LapseGoodRecoveryReps, 2);
    eq(doc.selfMeasured.belliedMonkey.learningSummary.drivingOfflineCacheHitPct, 100);
    eq(doc.selfMeasured.belliedMonkey.learningSummary.drivingSilentStalls, 0);
    eq(doc.selfMeasured.competitors.status, 'pending-manual-browser-capture');
    eq(doc.selfMeasured.competitors.importedCount, 0);
    eq(doc.freeTierCapabilityMatrix.c14DocumentsOcr.length, 5);
    eq(doc.freeTierCapabilityMatrix.c15LanguageLearning.length, 5);
    ok(doc.vendorReportedPaidTiers.entryCount >= 8);
    ok(doc.competitorStrengths.filter((s) => s.battleground === 'C1.4').length >= 4);
    ok(doc.competitorStrengths.filter((s) => s.battleground === 'C1.5').length >= 4);
    ok(doc.belliedMonkeyGaps.filter((g) => g.battleground === 'C1.4').length >= 4);
    ok(doc.belliedMonkeyGaps.filter((g) => g.battleground === 'C1.5').length >= 4);

    // Full BM-Bench active ledger validator also passes
    const activeLedger = JSON.parse(fs.readFileSync(resolveActiveLedgerPath(ROOT), 'utf8'));
    eq(validateLedger(activeLedger, ROOT).length, 0);
  });

  test('falsification: validator rejects missing C1.4/C1.5 strengths or gaps, blended provenance, fabricated metrics, bad SHA field names & secrets', () => {
    const base = JSON.parse(fs.readFileSync(path.join(ROOT, 'bench', 'results', 'competitive', 'docs-learn-v1.json'), 'utf8'));

    // 1. Empty competitorStrengths or missing C1.4 / C1.5 strength MUST fail
    const noStrengths = JSON.parse(JSON.stringify(base));
    noStrengths.competitorStrengths = [];
    ok(validateCompDocsLearnLedger(noStrengths, ROOT).some((e) => e.includes('competitorStrengths')));

    const onlyC14Strengths = JSON.parse(JSON.stringify(base));
    onlyC14Strengths.competitorStrengths = onlyC14Strengths.competitorStrengths.filter((s) => s.battleground === 'C1.4');
    ok(validateCompDocsLearnLedger(onlyC14Strengths, ROOT).some((e) => e.includes('BOTH C1.4 and C1.5')));

    const onlyC15Strengths = JSON.parse(JSON.stringify(base));
    onlyC15Strengths.competitorStrengths = onlyC15Strengths.competitorStrengths.filter((s) => s.battleground === 'C1.5');
    ok(validateCompDocsLearnLedger(onlyC15Strengths, ROOT).some((e) => e.includes('BOTH C1.4 and C1.5')));

    // 2. Missing belliedMonkeyGaps or missing battleground MUST fail
    const noGaps = JSON.parse(JSON.stringify(base));
    noGaps.belliedMonkeyGaps = [];
    ok(validateCompDocsLearnLedger(noGaps, ROOT).some((e) => e.includes('belliedMonkeyGaps')));

    const onlyC14Gaps = JSON.parse(JSON.stringify(base));
    onlyC14Gaps.belliedMonkeyGaps = onlyC14Gaps.belliedMonkeyGaps.filter((g) => g.battleground === 'C1.4');
    ok(validateCompDocsLearnLedger(onlyC14Gaps, ROOT).some((e) => e.includes('BOTH C1.4 and C1.5')));

    // 3. Blending self-measured into vendorReportedPaidTiers MUST fail
    const blendedVendor = JSON.parse(JSON.stringify(base));
    blendedVendor.vendorReportedPaidTiers.entries[0].provenance = 'self-measured';
    ok(validateCompDocsLearnLedger(blendedVendor, ROOT).some((e) => e.includes('vendor-reported or third-party')));

    // 4. Pending competitor claiming self-measured OR carrying fabricated capture metrics MUST fail
    const fakeProv = JSON.parse(JSON.stringify(base));
    const pendingDoc = fakeProv.freeTierCapabilityMatrix.c14DocumentsOcr.find((r) => r.liveRunStatus === 'pending-manual-browser-capture');
    pendingDoc.provenance = 'self-measured';
    ok(validateCompDocsLearnLedger(fakeProv, ROOT).some((e) => e.includes('non-measured competitor')));

    const fakeMetrics = JSON.parse(JSON.stringify(base));
    const pendingLearn = fakeMetrics.freeTierCapabilityMatrix.c15LanguageLearning.find((r) => r.liveRunStatus === 'pending-manual-browser-capture');
    pendingLearn.selfMeasuredCaptureMetrics = { alignExactRatePct: 99.9 };
    ok(validateCompDocsLearnLedger(fakeMetrics, ROOT).some((e) => e.includes('zero fabricated scores')));

    const fakePendingRuns = JSON.parse(JSON.stringify(base));
    fakePendingRuns.selfMeasured.competitors.runs = [{ competitorId: 'lingq-free' }];
    ok(validateCompDocsLearnLedger(fakePendingRuns, ROOT).some((e) => e.includes('empty runs')));

    // 5. Missing chinaAvailable boolean MUST fail
    const missingCn = JSON.parse(JSON.stringify(base));
    delete missingCn.freeTierCapabilityMatrix.c14DocumentsOcr[1].chinaAvailable;
    ok(validateCompDocsLearnLedger(missingCn, ROOT).some((e) => e.includes('chinaAvailable')));

    // 6. Non-zero budget, non-null compositeScore, or qualityPass=true MUST fail
    const badMeta = JSON.parse(JSON.stringify(base));
    badMeta.freeCreditSpendUsd = 0.05;
    badMeta.costUsd = 0.01;
    badMeta.compositeScore = 95;
    badMeta.qualityPass = true;
    const metaErrs = validateCompDocsLearnLedger(badMeta, ROOT);
    ok(metaErrs.some((e) => e.includes('freeCreditSpendUsd')));
    ok(metaErrs.some((e) => e.includes('costUsd')));
    ok(metaErrs.some((e) => e.includes('compositeScore')));
    ok(metaErrs.some((e) => e.includes('qualityPass')));

    // 7. Forbidden SHA-256 field names (*Key*/*Token*/*Secret*) MUST fail
    const badShaName = JSON.parse(JSON.stringify(base));
    badShaName.dataset.sha256Token = 'a'.repeat(64);
    ok(validateCompDocsLearnLedger(badShaName, ROOT).some((e) => e.includes('forbidden SHA-256 field name')));

    // 8. Private path leak MUST fail
    const leaky = JSON.parse(JSON.stringify(base));
    leaky.taxonomyNote += ' /workspace/private-creds';
    ok(validateCompDocsLearnLedger(leaky, ROOT).some((e) => e.includes('forbidden private path')));
  });
});

describe('BM-Comp C1.4 + C1.5 — China .com Zero-Foreign-Brand Projection, SVG Freshness & Archive SHA256SUMS', () => {
  test('projectChinaSubset passes ExportSiteData.assertChinaCompliant, build/china-gate.js & zero foreign brands (incl. DeepL)', () => {
    const doc = JSON.parse(fs.readFileSync(path.join(ROOT, 'bench', 'results', 'competitive', 'docs-learn-v1.json'), 'utf8'));
    const proj = CompDocsLearn.projectChinaSubset(doc);

    eq(proj.c14DocumentsOcr.length, 4);
    eq(proj.c15LanguageLearning.length, 3);
    ok(proj.competitorStrengths.some((s) => s.battleground === 'C1.4')
      && proj.competitorStrengths.some((s) => s.battleground === 'C1.5'));
    ok(proj.belliedMonkeyGaps.some((g) => g.battleground === 'C1.4')
      && proj.belliedMonkeyGaps.some((g) => g.battleground === 'C1.5'));
    ok(proj.vendorReportedPaidTiers.length >= 6);

    const serialized = JSON.stringify(proj);
    ok(ExportSiteData.assertChinaCompliant(serialized, 'cn-comp-docs-learn-projection.json'));
    eq(ChinaGate.scan([{ name: 'cn-comp-docs-learn-projection.json', text: serialized }]).length, 0);
    const foreignBrandRe = /\b(?:DeepL|OpenAI|Google|ChatGPT|Claude|Anthropic|Gemini|OpenRouter)\b/i;
    ok(!foreignBrandRe.test(serialized), `unexpected foreign brand leak in China projection: ${serialized.match(foreignBrandRe)}`);

    // Falsification: injecting DeepL or OpenAI into a chinaAvailable=true row MUST throw
    const poisonedDeepL = JSON.parse(JSON.stringify(doc));
    poisonedDeepL.freeTierCapabilityMatrix.c14DocumentsOcr.find((r) => r.id === 'immersive-translate-babeldoc-free').notes += ' Compare with DeepL here.';
    let threwDeepL = false;
    try { CompDocsLearn.projectChinaSubset(poisonedDeepL); } catch (e) { threwDeepL = /DeepL/i.test(e.message); }
    ok(threwDeepL, 'expected projectChinaSubset to reject DeepL leak in chinaAvailable=true row');

    const poisonedOpenAi = JSON.parse(JSON.stringify(doc));
    poisonedOpenAi.freeTierCapabilityMatrix.c15LanguageLearning.find((r) => r.id === 'trancy-free').notes += ' Uses OpenAI API.';
    let threwOpenAi = false;
    try { CompDocsLearn.projectChinaSubset(poisonedOpenAi); } catch (e) { threwOpenAi = /OpenAI/i.test(e.message); }
    ok(threwOpenAi, 'expected projectChinaSubset to reject OpenAI leak in chinaAvailable=true row');

    // Global-only rows (DeepL, Readlang, LingQ) MUST be excluded from China projection
    ok(!proj.c14DocumentsOcr.some((r) => r.id === 'deepl-document-free'));
    ok(!proj.c15LanguageLearning.some((r) => r.id === 'readlang-free' || r.id === 'lingq-free'));
  });

  test('bm-comp-c1-docs-learn.svg is fresh, valid XML, >=1000x600, separates provenance & passes hygiene', () => {
    const svgPath = path.join(ROOT, 'bench', 'results', 'charts', 'bm-comp-c1-docs-learn.svg');
    ok(fs.existsSync(svgPath), 'missing bench/results/charts/bm-comp-c1-docs-learn.svg');
    const actual = fs.readFileSync(svgPath, 'utf8');
    const doc = JSON.parse(fs.readFileSync(path.join(ROOT, 'bench', 'results', 'competitive', 'docs-learn-v1.json'), 'utf8'));
    const expected = CompDocsLearn.renderCompDocsLearnSvg(doc);

    ok(actual.startsWith('<svg ') && actual.trim().endsWith('</svg>'), 'invalid SVG root');
    eq(actual, expected, 'bm-comp-c1-docs-learn.svg drifted from bench/results/competitive/docs-learn-v1.json');
    const dims = ExportPng.parseSvgDimensions(actual, 'bm-comp-c1-docs-learn.svg');
    ok(dims.width >= 1000 && dims.height >= 600, `unexpected SVG dimensions: ${JSON.stringify(dims)}`);
    ok(actual.includes('Panel A') && actual.includes('Panel B'));
    ok(actual.includes('self-measured') && actual.includes('verified-product-spec') && actual.includes('pending-manual-browser-capture'));
    ok(actual.includes('Where Competitors Beat Us Today'));
    ok(actual.includes('Honest BelliedMonkey Engineering Gaps'));
    eq(checkTextHygiene(actual, 'bm-comp-c1-docs-learn.svg').length, 0);
  });

  test('experiment archive bm-bench-c1-docs-learn-20261217 has valid REPORT.md, MANIFEST.json, SHA256SUMS & dual index entries', () => {
    const expId = 'bm-bench-c1-docs-learn-20261217';
    const expDir = path.join(ROOT, 'docs', 'qa', 'experiments', expId);
    for (const f of ['REPORT.md', 'MANIFEST.json', 'SHA256SUMS']) {
      const abs = path.join(expDir, f);
      ok(fs.existsSync(abs), `missing archive file ${f}`);
      eq(checkTextHygiene(fs.readFileSync(abs, 'utf8'), f).length, 0);
    }

    const sums = fs.readFileSync(path.join(expDir, 'SHA256SUMS'), 'utf8').trim().split(/\r?\n/).filter(Boolean);
    ok(sums.length >= 7, 'SHA256SUMS must pin dataset, linked sets, runner, ledger, SVG, REPORT & MANIFEST');
    for (const line of sums) {
      const m = line.match(/^([0-9a-f]{64})\s{2}(.+)$/);
      ok(m, `malformed SHA256SUMS line: ${line}`);
      const target = path.resolve(ROOT, m[2]);
      ok(fs.existsSync(target), `SHA256SUMS target missing: ${m[2]}`);
      eq(sha256File(target), m[1], `SHA256 mismatch for ${m[2]}`);
    }

    const expReadme = fs.readFileSync(path.join(ROOT, 'docs', 'qa', 'experiments', 'README.md'), 'utf8');
    const evalIndex = fs.readFileSync(path.join(ROOT, 'docs', 'evaluations.md'), 'utf8');
    ok(expReadme.includes(expId), 'docs/qa/experiments/README.md missing bm-bench-c1-docs-learn-20261217');
    ok(evalIndex.includes(expId), 'docs/evaluations.md missing bm-bench-c1-docs-learn-20261217');
  });
});

if (require.main === module) {
  run().then((pass) => process.exit(pass ? 0 : 1));
}
