// test/bm-bench-comp.test.js — BM-Comp C1 competitive protocol, C1.1 frozen suite, provenance isolation,
// mandatory competitorStrengths honesty guard, China .com compliance, BAN-26 & SVG hygiene gate (BEL-401).
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const { describe, test, ok, eq, run } = require('./harness');
const {
  checkTextHygiene,
  validateLedger,
  resolveActiveLedgerPath,
  validateCompetitiveVendorDossier,
  validateCompetitiveWebLedger,
} = require('../eval/bench/validate.js');
const CompWeb = require('../eval/bench/runners/comp-web.js');
const ExportSiteData = require('../eval/bench/report/export-site-data.js');
const ExportPng = require('../eval/bench/report/export-png.js');
const ChinaGate = require('../build/china-gate.js');

const ROOT = path.join(__dirname, '..');
const PKG = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));

function sha256File(absPath) {
  return crypto.createHash('sha256').update(fs.readFileSync(absPath)).digest('hex');
}

describe('BM-Comp C1 — Master Protocol & Frozen C1.1 Dataset Integrity (BEL-401)', () => {
  test('docs/baselines/competitive-protocol.md exists, covers C1.1-C1.5, BAN-26, dual-control & honesty rules', () => {
    const protoPath = path.join(ROOT, 'docs', 'baselines', 'competitive-protocol.md');
    ok(fs.existsSync(protoPath), 'missing docs/baselines/competitive-protocol.md');
    const txt = fs.readFileSync(protoPath, 'utf8');
    eq(checkTextHygiene(txt, 'competitive-protocol.md').length, 0);
    for (const token of [
      'C1.1', 'C1.2', 'C1.3', 'C1.4', 'C1.5',
      'self-measured', 'verified-product-spec', 'vendor-reported', 'third-party',
      'competitorStrengths', 'BAN-26', 'chinaAvailable', 'regionScope',
      'freeCreditSpendUsd', 'pending-browser-install',
    ]) {
      ok(txt.includes(token), `competitive-protocol.md missing required section/token: ${token}`);
    }
  });

  test('competitive-web-v1.json passes SHA256 integrity, 12 scenarios, >=3000-word article & $0 budget', () => {
    const ds = CompWeb.loadDataset();
    const errs = CompWeb.verifyDataset(ds);
    eq(errs.length, 0, errs.join('\n'));
    eq(ds.schema, 'belliedmonkey.bm-bench-comp-web-dataset.v1');
    eq(ds.scenarioCount, 12);
    eq(ds.protocol.freeCreditSpendAllowed, 0);
    eq(ds.protocol.targetCostUsd, 0);
    const longSc = ds.scenarios.find((s) => s.id === 'c11-08-long-article-viewport');
    ok(longSc && longSc.wordCount >= 3000, `expected >=3000 words on long article, got ${longSc && longSc.wordCount}`);
  });

  test('comp-web.js --dry-run runs offline at $0 and wcagContrastRatio matches exact WCAG 2.1 math', () => {
    const plan = CompWeb.runDryPlan({ rootDir: ROOT });
    eq(plan.mode, 'dry-run');
    eq(plan.costUsd, 0);
    eq(plan.freeCreditSpendUsd, 0);
    eq(plan.dataset.scenarioCount, 12);
    eq(plan.chromeDomScenarios, 10);
    eq(plan.subtitleSimScenarios, 1);
    eq(plan.specAuditScenarios, 1);
    ok(plan.vendorDossierEntries >= 10, 'expected >= 10 vendor dossier entries');

    const cli = spawnSync(process.execPath, [path.join(ROOT, 'eval', 'bench', 'runners', 'comp-web.js'), '--dry-run'], {
      cwd: ROOT,
      encoding: 'utf8',
    });
    eq(cli.status, 0, cli.stderr || cli.stdout);
    ok(cli.stdout.includes('BM-Comp C1.1 dry-run') && cli.stdout.includes('cost=$0.00'));

    eq(CompWeb.wcagContrastRatio('#56633f', '#ffffff'), 6.46);
    eq(CompWeb.wcagContrastRatio('#56633f', '#121212'), 2.9);
    eq(CompWeb.wcagContrastRatio('rgb(86, 99, 63)', '#121212'), 2.9);
    eq(typeof PKG.scripts['bench:comp:web'], 'string');
  });
});

describe('BM-Comp C1 — Provenance Separation, Mandatory competitorStrengths & Falsification Gates (BEL-401)', () => {
  test('vendor-reported-paid-v1.json & web-v1.json pass strict schema, $0 budget & provenance separation', () => {
    const vendorPath = path.join(ROOT, 'bench', 'results', 'competitive', 'vendor-reported-paid-v1.json');
    const webPath = path.join(ROOT, 'bench', 'results', 'competitive', 'web-v1.json');
    ok(fs.existsSync(vendorPath), 'missing bench/results/competitive/vendor-reported-paid-v1.json');
    ok(fs.existsSync(webPath), 'missing bench/results/competitive/web-v1.json');

    const vendor = JSON.parse(fs.readFileSync(vendorPath, 'utf8'));
    const web = JSON.parse(fs.readFileSync(webPath, 'utf8'));
    eq(validateCompetitiveVendorDossier(vendor).length, 0, validateCompetitiveVendorDossier(vendor).join('\n'));
    eq(validateCompetitiveWebLedger(web, ROOT).length, 0, validateCompetitiveWebLedger(web, ROOT).join('\n'));

    // Cover all 5 battlegrounds C1.1-C1.5 in vendor dossier
    const bgs = new Set(vendor.entries.map((e) => e.battleground));
    for (const bg of ['C1.1', 'C1.2', 'C1.3', 'C1.4', 'C1.5']) {
      ok(bgs.has(bg), `vendor-reported-paid-v1.json missing battleground ${bg}`);
    }

    // Self-measured findings on BelliedMonkey v1.23.7 (post-BEL-405 adaptive dark-mode contrast fix)
    const sm = web.selfMeasured.belliedMonkey.summary;
    eq(sm.allScenariosTotal, 12);
    eq(sm.allScenariosPassed, 11);
    eq(sm.domScenariosPassed, 9);
    eq(sm.bilingualSourceRetentionPct, 100);
    eq(sm.zeroHorizontalOverflowRatePct, 100);
    eq(sm.interactionPreservationPct, 100);
    eq(sm.lightModeDefaultWcagAaPass, true);
    eq(sm.darkModeDefaultWcagAaPass, true);
    ok(sm.darkModeDefaultContrastRatio >= 9.0, `expected >= 9.0:1 after BEL-405, got ${sm.darkModeDefaultContrastRatio}`);
    eq(sm.subtitleSteadyHitFastPct, 100);
    eq(sm.subtitleLineBudgetCompliancePct, 100);
    eq(sm.subtitleZeroSilentDrops, true);

    // Full BM-Bench ledger validator also passes
    const activeLedger = JSON.parse(fs.readFileSync(resolveActiveLedgerPath(ROOT), 'utf8'));
    eq(validateLedger(activeLedger, ROOT).length, 0);
  });

  test('falsification: validator rejects missing competitorStrengths, blended provenance, fabricated competitor scores, missing chinaAvailable & secrets', () => {
    const vendor = JSON.parse(fs.readFileSync(path.join(ROOT, 'bench', 'results', 'competitive', 'vendor-reported-paid-v1.json'), 'utf8'));
    const web = JSON.parse(fs.readFileSync(path.join(ROOT, 'bench', 'results', 'competitive', 'web-v1.json'), 'utf8'));

    // 1. Empty competitorStrengths MUST fail on both ledgers
    const noStrengthsVendor = JSON.parse(JSON.stringify(vendor));
    noStrengthsVendor.competitorStrengths = [];
    ok(validateCompetitiveVendorDossier(noStrengthsVendor).some((e) => e.includes('competitorStrengths')));

    const noStrengthsWeb = JSON.parse(JSON.stringify(web));
    noStrengthsWeb.competitorStrengths = [];
    ok(validateCompetitiveWebLedger(noStrengthsWeb, ROOT).some((e) => e.includes('competitorStrengths')));

    // 2. Blending self-measured into vendor dossier MUST fail
    const blendedVendor = JSON.parse(JSON.stringify(vendor));
    blendedVendor.entries[0].provenance = 'self-measured';
    ok(validateCompetitiveVendorDossier(blendedVendor).some((e) => e.includes('vendor-reported or third-party')));

    // 3. Uninstalled competitor claiming self-measured in web-v1 MUST fail
    const fabricatedComp = JSON.parse(JSON.stringify(web));
    const imm = fabricatedComp.freeTierCapabilityMatrix.find((r) => r.liveRunStatus === 'pending-browser-install');
    ok(imm, 'expected pending-browser-install competitor row');
    imm.provenance = 'self-measured';
    ok(validateCompetitiveWebLedger(fabricatedComp, ROOT).some((e) => e.includes('non-measured competitor')));

    // 4. Missing chinaAvailable boolean MUST fail
    const missingCn = JSON.parse(JSON.stringify(vendor));
    delete missingCn.entries[0].chinaAvailable;
    ok(validateCompetitiveVendorDossier(missingCn).some((e) => e.includes('chinaAvailable')));

    // 5. Non-zero freeCreditSpendUsd or compositeScore MUST fail
    const badBudget = JSON.parse(JSON.stringify(web));
    badBudget.freeCreditSpendUsd = 0.01;
    badBudget.compositeScore = 99;
    const budgetErrs = validateCompetitiveWebLedger(badBudget, ROOT);
    ok(budgetErrs.some((e) => e.includes('freeCreditSpendUsd')));
    ok(budgetErrs.some((e) => e.includes('compositeScore')));

    // 6. Private path / secret leak MUST fail
    const leaky = JSON.parse(JSON.stringify(vendor));
    leaky.note += ' /workspace/secret-box';
    ok(validateCompetitiveVendorDossier(leaky).some((e) => e.includes('forbidden private path')));
  });
});

describe('BM-Comp C1 — China .com Compliance Projection, BAN-26 Isolation, SVG & Archive Integrity (BEL-401)', () => {
  test('filtering chinaAvailable=true entries passes ExportSiteData.assertChinaCompliant and build/china-gate.js', () => {
    const vendor = JSON.parse(fs.readFileSync(path.join(ROOT, 'bench', 'results', 'competitive', 'vendor-reported-paid-v1.json'), 'utf8'));
    const web = JSON.parse(fs.readFileSync(path.join(ROOT, 'bench', 'results', 'competitive', 'web-v1.json'), 'utf8'));

    const cnVendor = vendor.entries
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
        summary: e.chinaSafeSummary,
      }));
    ok(cnVendor.length >= 6, `expected >=6 chinaAvailable vendor entries, got ${cnVendor.length}`);
    const cnVendorJson = JSON.stringify(cnVendor);
    ok(ExportSiteData.assertChinaCompliant(cnVendorJson, 'cn-comp-vendor.json'));
    eq(ChinaGate.scan([{ name: 'cn-comp-vendor.json', text: cnVendorJson }]).length, 0);

    const cnMatrix = web.freeTierCapabilityMatrix
      .filter((r) => r.chinaAvailable === true)
      .map((r) => ({
        id: r.id,
        name: r.name,
        versionOrTier: r.versionOrTier,
        regionScope: r.regionScope,
        liveRunStatus: r.liveRunStatus,
        provenance: r.provenance,
        officialSpecUrl: r.officialSpecUrl,
        capabilities: r.capabilities,
      }));
    ok(cnMatrix.length >= 3, `expected >=3 chinaAvailable free-tier matrix rows, got ${cnMatrix.length}`);
    const cnMatrixJson = JSON.stringify(cnMatrix);
    ok(ExportSiteData.assertChinaCompliant(cnMatrixJson, 'cn-comp-web-matrix.json'));
    eq(ChinaGate.scan([{ name: 'cn-comp-web-matrix.json', text: cnMatrixJson }]).length, 0);
  });

  test('bm-comp-c1-web.svg is fresh, valid XML, >=860x400, clearly separates provenance & passes hygiene', () => {
    const svgPath = path.join(ROOT, 'bench', 'results', 'charts', 'bm-comp-c1-web.svg');
    ok(fs.existsSync(svgPath), 'missing bench/results/charts/bm-comp-c1-web.svg');
    const actual = fs.readFileSync(svgPath, 'utf8');
    const web = JSON.parse(fs.readFileSync(path.join(ROOT, 'bench', 'results', 'competitive', 'web-v1.json'), 'utf8'));
    const expected = CompWeb.renderCompWebSvg(web);

    ok(actual.startsWith('<svg ') && actual.trim().endsWith('</svg>'), 'invalid SVG root');
    eq(actual, expected, 'bm-comp-c1-web.svg drifted from bench/results/competitive/web-v1.json');
    const dims = ExportPng.parseSvgDimensions(actual, 'bm-comp-c1-web.svg');
    ok(dims.width >= 860 && dims.height >= 400, `unexpected SVG dimensions: ${JSON.stringify(dims)}`);
    ok(actual.includes('self-measured') && actual.includes('verified-spec') && actual.includes('vendor-reported-paid-v1.json'));
    eq(checkTextHygiene(actual, 'bm-comp-c1-web.svg').length, 0);
  });

  test('experiment archive bm-bench-c1-web-20261216 has valid REPORT.md, MANIFEST.json, SHA256SUMS & dual index entries', () => {
    const expId = 'bm-bench-c1-web-20261216';
    const expDir = path.join(ROOT, 'docs', 'qa', 'experiments', expId);
    for (const f of ['REPORT.md', 'MANIFEST.json', 'SHA256SUMS']) {
      const abs = path.join(expDir, f);
      ok(fs.existsSync(abs), `missing archive file ${f}`);
      eq(checkTextHygiene(fs.readFileSync(abs, 'utf8'), f).length, 0);
    }

    const sums = fs.readFileSync(path.join(expDir, 'SHA256SUMS'), 'utf8').trim().split(/\r?\n/).filter(Boolean);
    ok(sums.length >= 7, 'SHA256SUMS must pin protocol, dataset, ledgers, SVG, REPORT & MANIFEST');
    for (const line of sums) {
      const m = line.match(/^([0-9a-f]{64})\s{2}(.+)$/);
      ok(m, `malformed SHA256SUMS line: ${line}`);
      const target = path.resolve(ROOT, m[2]);
      ok(fs.existsSync(target), `SHA256SUMS target missing: ${m[2]}`);
      eq(sha256File(target), m[1], `SHA256 mismatch for ${m[2]}`);
    }

    const expReadme = fs.readFileSync(path.join(ROOT, 'docs', 'qa', 'experiments', 'README.md'), 'utf8');
    const evalIndex = fs.readFileSync(path.join(ROOT, 'docs', 'evaluations.md'), 'utf8');
    ok(expReadme.includes(expId), 'docs/qa/experiments/README.md missing bm-bench-c1-web-20261216');
    ok(evalIndex.includes(expId), 'docs/evaluations.md missing bm-bench-c1-web-20261216');
    ok(evalIndex.includes('competitive-protocol.md'), 'docs/evaluations.md missing competitive-protocol.md link');
  });
});

if (require.main === module) {
  run().then((pass) => process.exit(pass ? 0 : 1));
}
