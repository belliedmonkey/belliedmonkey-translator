// test/bm-bench-d2-ocr-quick.test.js — BM-Bench v2 Wave 3 · BEL-399 regression & integrity gate.
// Covers: BM-Docs D2a (20-image OCR arena) + D2b (Chinese/two-col structure & BEL-338 terminology A/B)
// + BM-Quick Q1 (Mac quick-model.js, isolated NSPasteboard zero-pollution, iPhone System Translate chunking).
// Tests: --dry-run, OCR WER/CER/missed-line/reading-order/entity scoring math, D2b mean ± SE & DOCX/PDF fixtures,
// Q1 clipboard & chunking checks, ledger schema/provenance/falsification guards, China compliance projection,
// deterministic SVG freshness, archive SHA256SUMS, and dual index registration.
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const { describe, test, run, ok, eq } = require('./harness');
const {
  checkTextHygiene,
  validateLedger,
  validateOcrQuickLedger,
  validateDocsV2Ledger,
  resolveActiveLedgerPath,
} = require('../eval/bench/validate.js');
const Byok = require('../eval/bench/lib/byok.js');
const ExportSiteData = require('../eval/bench/report/export-site-data.js');
const ExportPng = require('../eval/bench/report/export-png.js');
const ChinaGate = require('../build/china-gate.js');
const DocAdapter = require('../eval/baselines/runner/adapters/document.js');
const OcrQuick = require('../eval/bench/runners/ocr-quick.js');

const ROOT = path.join(__dirname, '..');

function sha256File(absPath) {
  return crypto.createHash('sha256').update(fs.readFileSync(absPath)).digest('hex');
}

describe('BM-Docs D2 + BM-Quick Q1 — Dry-Run, Dataset & npm Scripts Wiring (BEL-399)', () => {
  test('dryRunPlan enforces $0 free credit, <=$0.25 cap, compositeScore=null, isolated pasteboard, and 20 OCR images', () => {
    const plan = OcrQuick.dryRunPlan({ capUsd: 0.25 });
    eq(plan.ok, true);
    eq(plan.mode, 'dry-run');
    eq(plan.schema, 'belliedmonkey.bm-bench-ocr-quick.v1');
    eq(plan.docsV2Schema, 'belliedmonkey.bm-bench-docs.v2');
    eq(plan.compositeScore, null);
    eq(plan.qualityPass, false);
    eq(plan.semanticHumanReview, 0);
    eq(plan.freeCreditSpendUsd, 0);
    eq(plan.capUsd, 0.25);
    eq(plan.silentZeroAudio, true);
    eq(plan.dataset.ocrImageCount, 20);
    eq(plan.dataset.byBucket.en_two_col, 4);
    eq(plan.dataset.byBucket.zh_print, 4);
    eq(plan.dataset.byBucket.ja_ui, 4);
    eq(plan.dataset.byBucket.tables_math, 4);
    eq(plan.dataset.byBucket.dark_code, 4);
    ok(plan.dataset.d2bTerminologyTracks >= 2, 'must have >= 2 terminology A/B tracks');
    ok(plan.dataset.d2bTerminologyRepeats >= 2, 'terminology A/B must run >= 2 repeats');
    ok(plan.isolatedPasteboardName && !/general/i.test(plan.isolatedPasteboardName));
    eq(plan.dataset.q1LongTextCases, 16);
    ok(plan.engines.onDevice.length >= 2 && plan.engines.chinaCloud.length >= 1 && plan.engines.globalCloud.length >= 2);
  });

  test('CLI --dry-run exits 0 offline and package.json wires bench:ocr & bench:quick', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    eq(pkg.scripts['bench:ocr'], 'node eval/bench/runners/ocr-quick.js --mode ocr');
    eq(pkg.scripts['bench:quick'], 'node eval/bench/runners/ocr-quick.js --mode quick');

    const res = spawnSync(process.execPath, [path.join(ROOT, 'eval', 'bench', 'runners', 'ocr-quick.js'), '--dry-run'], {
      cwd: ROOT,
      encoding: 'utf8',
      timeout: 15000,
    });
    eq(res.status, 0, res.stderr || res.stdout);
    ok(res.stdout.includes('BM-Docs D2 + BM-Quick Q1 dry-run OK:'));
    ok(res.stdout.includes('"freeCreditSpendUsd": 0'));
  });

  test('frozen dataset eval/bench/datasets/ocr-quick-v1.json verifies cleanly with 20 images and intact checksum', () => {
    const ds = OcrQuick.loadDataset(ROOT);
    const errs = OcrQuick.verifyDataset(ds);
    eq(errs.length, 0, errs.join('\n'));
    eq(ds.ocrImageCount, 20);
    eq(ds.ocrImages.length, 20);
    eq(ds.q1Quick.longTextCases.length, 16);
    eq(ds.d2bTerminologyAB.tracks.length, 2);
  });
});

describe('BM-Docs D2a — OCR WER/CER, Missed-Line, Reading-Order & Entity Scoring Math (BEL-399)', () => {
  test('computeWer and computeCer score exact match = 0% and fairly strip markdown table pipes/separators', () => {
    const w0 = OcrQuick.computeWer('Alpha beta gamma delta', 'Alpha beta gamma delta');
    eq(w0.werPct, 0);
    eq(w0.edits, 0);

    const w1 = OcrQuick.computeWer('Alpha beta gamma delta', 'Alpha beta X delta');
    eq(w1.werPct, 25);

    const c0 = OcrQuick.computeCer('北京市海淀区中关村大街18号', '北京市海淀区中关村大街18号');
    eq(c0.cerPct, 0);

    const c1 = OcrQuick.computeCer('中文测试样本', '中文测错样本');
    ok(c1.cerPct > 15 && c1.cerPct < 18, `expected ~16.67% CER, got ${c1.cerPct}`);

    const tblRef = 'Region Revenue Margin\nUS $12,345.67 18.4%';
    const tblMd = '| Region | Revenue | Margin |\n|---|---|---|\n| US | $12,345.67 | 18.4% |';
    const wTbl = OcrQuick.computeWer(tblRef, tblMd, { isTable: true });
    eq(wTbl.werPct, 0, `markdown table pipes should not penalize WER, got ${wTbl.werPct}`);
  });

  test('computeMissedLineRate catches dropped lines while tolerating minor single-char OCR typos', () => {
    const gt = [
      'Section 1. Experimental Setup and Hardware Baseline',
      'We measured 128 samples at 16 kHz across five rooms.',
      'Table 2 summarizes latency percentiles in milliseconds.',
    ];
    const ocr = [
      'Section 1. Experimental Setup and Hardware Baselin', // 1-char typo, recall > 0.6
      'Table 2 summarizes latency percentiles in milliseconds.',
    ].join('\n');
    const r = OcrQuick.computeMissedLineRate(gt, ocr);
    eq(r.totalLines, 3);
    eq(r.missedLines, 1);
    eq(r.missedIndices[0], 1);
    eq(r.missedLineRatePct, 33.33);
  });

  test('computeReadingOrderAccuracy rewards column order (100%) and penalizes horizontal two-column interleaving', () => {
    const anchors = ['TITLE BLOCK', 'LEFT PARA ONE', 'LEFT PARA TWO', 'RIGHT PARA ONE', 'RIGHT PARA TWO'];
    const good = 'TITLE BLOCK\nLEFT PARA ONE\nLEFT PARA TWO\nRIGHT PARA ONE\nRIGHT PARA TWO';
    const interleaved = 'TITLE BLOCK\nLEFT PARA ONE\nRIGHT PARA ONE\nLEFT PARA TWO\nRIGHT PARA TWO';

    const g = OcrQuick.computeReadingOrderAccuracy(anchors, good);
    eq(g.accuracyPct, 100);
    eq(g.strictPass, true);

    const b = OcrQuick.computeReadingOrderAccuracy(anchors, interleaved);
    ok(b.accuracyPct < 100, `interleaved two-column text must drop below 100%, got ${b.accuracyPct}`);
    eq(b.strictPass, false);
  });

  test('scoreOcrOutput verifies superscripts (10⁻¹² / E = mc²), rejects flattened 10-12, and flags markdown fences', () => {
    const item = {
      id: 'unit-math',
      bucket: 'tables_math',
      lang: 'en',
      primaryErrorMetric: 'wer',
      groundTruthText: 'Energy E = mc² with decay constant 10⁻¹² and budget $12,345.67 (€98.50) or ¥1,280.',
      groundTruthLines: ['Energy E = mc² with decay constant 10⁻¹² and budget $12,345.67 (€98.50) or ¥1,280.'],
      readingOrderBlocks: ['Energy E = mc²', '10⁻¹²', '$12,345.67'],
      criticalEntities: ['E = mc²', '10⁻¹²', '$12,345.67', '€98.50', '¥1,280'],
    };

    const goodLatex = '```\nEnergy E = mc^2 with decay constant 10^-12 and budget $12,345.67 (€98.50) or ￥1,280.\n```';
    const scGood = OcrQuick.scoreOcrOutput(item, goodLatex);
    eq(scGood.markdownFenceViolation, true);
    eq(scGood.entityErrorRatePct, 0, `expected 0% entity error, missing: ${scGood.entityMissing.join(', ')}`);

    const badFlattened = 'Energy E = mc2 with decay constant 10-12 and budget $12,345.67 (€98.50) or ¥1,280.';
    const scBad = OcrQuick.scoreOcrOutput(item, badFlattened);
    eq(scBad.markdownFenceViolation, false);
    eq(scBad.entityMissingCount, 2);
    ok(scBad.entityMissing.includes('E = mc²') && scBad.entityMissing.includes('10⁻¹²'));
    eq(scBad.entityErrorRatePct, 40);
  });
});

describe('BM-Docs D2b — Terminology A/B mean ± SE Math & Real DocReader DOCX/PDF Fixtures (BEL-338 / BEL-399)', () => {
  test('computeMeanSe and scoreTermConsistency compute exact mean ± SE and catch BEL-338 drift', () => {
    const s1 = OcrQuick.computeMeanSe([20, 30, 40]);
    eq(s1.n, 3);
    eq(s1.mean, 30);
    eq(s1.sd, 10);
    eq(s1.se, 5.77);

    const s0 = OcrQuick.computeMeanSe([100, 100, 100]);
    eq(s0.mean, 100);
    eq(s0.se, 0);

    const items = [
      {
        id: 't1',
        termChecks: [
          { term: 'the home', canonicalRe: '(?:儿童之家|寄养机构)', driftRe: '(?:家里|房屋|首页)' },
          { term: 'YP', canonicalRe: '青少年', driftRe: '青年党' },
        ],
      },
    ];
    const defaultRuns = [
      { t1: '督察员访问了房屋并询问青年党。' }, // 0/2
      { t1: '督察员访问了儿童之家并询问青年党。' }, // 1/2 = 50%
      { t1: '督察员访问了家里并询问青少年。' }, // 1/2 = 50%
    ];
    const domainRuns = [
      { t1: '督察员访问了儿童之家并询问青少年。' },
      { t1: '督察员访问了儿童之家并询问青少年。' },
      { t1: '督察员访问了寄养机构并询问青少年。' },
    ];
    const defRes = OcrQuick.scoreTermConsistency(defaultRuns, items);
    const domRes = OcrQuick.scoreTermConsistency(domainRuns, items);
    eq(defRes.meanPct, 33.33);
    eq(defRes.sePct, 16.67);
    eq(domRes.meanPct, 100);
    eq(domRes.sePct, 0);
  });

  test('buildChineseBilingualDocx parses through REAL production DocReader with tables, ColSpan/RowSpan, lists, and 0 drops', async () => {
    const docxFix = OcrQuick.buildChineseBilingualDocx();
    ok(Buffer.isBuffer(docxFix.bytes) && docxFix.bytes.slice(0, 2).toString('ascii') === 'PK', 'DOCX must be valid ZIP');
    const product = DocAdapter.loadDocProduct(ROOT);
    const opened = await product.DocReader.openDocx(docxFix.bytes);
    let tables = 0;
    let nested = 0;
    let colSpans = 0;
    let rowSpans = 0;
    let lists = 0;
    let headers = 0;
    let footers = 0;
    const texts = [];
    const walkTable = (t, depth = 0) => {
      tables++;
      if (depth > 0) nested++;
      for (const row of t.rows || []) {
        for (const cell of row.cells || []) {
          if ((cell.colspan || 1) > 1) colSpans++;
          if ((cell.rowspan || 1) > 1) rowSpans++;
          for (const nt of cell.nested || []) walkTable(nt, depth + 1);
        }
      }
    };
    for (let p = 1; p <= opened.pages; p++) {
      const blocks = await opened.textOf(p);
      for (const b of blocks || []) {
        if (b.kind === 'table') walkTable(b, 0);
        if (b.list) lists++;
      }
      const units = product.DocCore.unitsFor(p, blocks);
      for (const u of units) {
        if (u.region === 'header') headers++;
        if (u.region === 'footer') footers++;
        texts.push(u.text);
      }
    }

    ok(tables >= 4, `expected >= 4 tables (incl nested), got ${tables}`);
    ok(nested >= 1, `expected >= 1 nested table, got ${nested}`);
    ok(colSpans >= 1 && rowSpans >= 1, `expected ColSpan & RowSpan, got ${colSpans}/${rowSpans}`);
    ok(lists >= 3, `expected >= 3 list items, got ${lists}`);
    ok(headers >= 1 && footers >= 1, `expected separated header/footer, got ${headers}/${footers}`);
    ok(texts.join('\n').includes('DOC-D2B-END'), 'end marker DOC-D2B-END must survive real DocReader.openDocx');
  });

  test('buildCleanTaggedPdf produces valid tagged PDF bytes with /StructTreeRoot, /Artifact, /ColSpan, /RowSpan', () => {
    const pdfFix = OcrQuick.buildCleanTaggedPdf();
    const txt = pdfFix.bytes.toString('latin1');
    ok(txt.startsWith('%PDF-1.7'), 'must start with %PDF-1.7');
    ok(txt.includes('/StructTreeRoot') && txt.includes('/Artifact'));
    ok(txt.includes('/ColSpan 2') && txt.includes('/RowSpan 2'));
    ok(txt.includes('PDF-CLEAN-TAGGED-END'));
    ok(txt.trim().endsWith('%%EOF'));
  });
});

describe('BM-Quick Q1 — Long-Text Chunking, Isolated Pasteboard Safety & Free-Credit Guard (BEL-399)', () => {
  test('HandoffCore.splitUnits achieves 100% zero-truncation across all 16 Q1 long-text cases (500..16,000 chars)', () => {
    const ds = OcrQuick.loadDataset(ROOT);
    const cov = OcrQuick.evaluateChunkingCoverage(ds.q1Quick.longTextCases);
    eq(cov.totalCases, 16);
    eq(cov.zeroTruncationCount, 16);
    eq(cov.zeroTruncationRatePct, 100);
    for (const c of cov.cases) {
      ok(c.allChunksWithinCap, `${c.id} chunk exceeded cap (${c.maxChunkLen})`);
      ok(c.exactCharsPreserved && c.endMarkerPreserved, `${c.id} lost chars or end marker`);
    }
  });

  test('quick-pasteboard-mac.swift enforces isolated named pasteboard and never writes to NSPasteboard.general', () => {
    const src = fs.readFileSync(path.join(ROOT, 'eval', 'bench', 'runners', 'quick-pasteboard-mac.swift'), 'utf8');
    ok(src.includes('com.belliedmonkey.bench.q1'), 'must use isolated named pasteboard com.belliedmonkey.bench.q1');
    ok(src.includes('generalBefore') && src.includes('generalAfter'), 'must check NSPasteboard.general.changeCount before/after');
    ok(!/NSPasteboard\.general\.(clearContents|writeObjects|setData|setString)/.test(src), 'must NEVER mutate NSPasteboard.general');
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

describe('BM-Docs D2 + BM-Quick Q1 — Schema, Provenance, Falsification Guards & China Projection (BEL-399)', () => {
  test('committed ocr-quick-v1.json, docs-v2.json, intact docs-v1.json & active ledger pass all validators', () => {
    const oqPath = path.join(ROOT, 'bench', 'results', 'ocr-quick-v1.json');
    const d2Path = path.join(ROOT, 'bench', 'results', 'docs-v2.json');
    const d1Path = path.join(ROOT, 'bench', 'results', 'docs-v1.json');
    ok(fs.existsSync(oqPath) && fs.existsSync(d2Path) && fs.existsSync(d1Path));

    const oq = JSON.parse(fs.readFileSync(oqPath, 'utf8'));
    const d2 = JSON.parse(fs.readFileSync(d2Path, 'utf8'));
    eq(validateOcrQuickLedger(oq, ROOT).length, 0, validateOcrQuickLedger(oq, ROOT).join('\n'));
    eq(validateDocsV2Ledger(d2, ROOT).length, 0, validateDocsV2Ledger(d2, ROOT).join('\n'));

    // Provenance & budget invariants
    eq(oq.compositeScore, null);
    eq(oq.qualityPass, false);
    eq(oq.semanticHumanReview, 0);
    eq(oq.freeCreditSpendUsd, 0);
    eq(oq.silentZeroAudio, true);
    ok(oq.costLedgerUsd.totalUsd > 0 && oq.costLedgerUsd.totalUsd <= 0.25);
    eq(oq.q1Quick.pasteboardZeroPollution.generalPasteboardUntouched, true);
    eq(oq.q1Quick.pasteboardZeroPollution.pasteboardName, 'com.belliedmonkey.bench.q1');
    eq(oq.q1Quick.pasteboardZeroPollution.coreByteExactRatePct, 100);
    eq(oq.q1Quick.quickModel.saveToReviewCapture.completenessPct, 100);
    eq(oq.q1Quick.translateExt.swiftTypecheck.ok, true);

    eq(d2.compositeScore, null);
    eq(d2.qualityPass, false);
    eq(d2.semanticHumanReview, 0);
    eq(d2.freeCreditSpendUsd, 0);
    eq(d2.v1BaselineIntact, true);
    ok(d2.terminologyAB.overallLiftPp > 20, `expected >20pp terminology lift, got ${d2.terminologyAB.overallLiftPp}`);

    // All 6 real production bugs documented
    const bugIds = new Set([...oq.productionBugsUncovered, ...d2.productionBugsUncovered].map((b) => b.id));
    for (const id of ['PROD-D2-01', 'PROD-D2-02', 'PROD-D2-03', 'PROD-D2-04', 'PROD-Q1-01', 'PROD-Q1-02']) {
      ok(bugIds.has(id), `missing documented production bug ${id}`);
    }

    // Active top-level ledger validator also passes
    const activeLedger = JSON.parse(fs.readFileSync(resolveActiveLedgerPath(ROOT), 'utf8'));
    const allErrs = validateLedger(activeLedger, ROOT);
    eq(allErrs.length, 0, allErrs.join('\n'));
  });

  test('falsification: validateOcrQuickLedger & validateDocsV2Ledger reject provenance, safety, region-blend & hygiene violations', () => {
    const oqBase = JSON.parse(fs.readFileSync(path.join(ROOT, 'bench', 'results', 'ocr-quick-v1.json'), 'utf8'));
    const d2Base = JSON.parse(fs.readFileSync(path.join(ROOT, 'bench', 'results', 'docs-v2.json'), 'utf8'));

    // 1. Non-null compositeScore, non-zero freeCreditSpendUsd, qualityPass=true with semanticHumanReview=0
    const badProv = JSON.parse(JSON.stringify(oqBase));
    badProv.compositeScore = 95;
    badProv.freeCreditSpendUsd = 0.01;
    badProv.qualityPass = true;
    const e1 = validateOcrQuickLedger(badProv, ROOT);
    ok(e1.some((e) => e.includes('compositeScore')));
    ok(e1.some((e) => e.includes('freeCreditSpendUsd')));
    ok(e1.some((e) => e.includes('qualityPass')));

    // 2. General pasteboard violation
    const badPb = JSON.parse(JSON.stringify(oqBase));
    badPb.q1Quick.pasteboardZeroPollution.generalPasteboardUntouched = false;
    badPb.q1Quick.pasteboardZeroPollution.pasteboardName = 'NSPasteboard.general';
    const e2 = validateOcrQuickLedger(badPb, ROOT);
    ok(e2.some((e) => e.includes('generalPasteboardUntouched')));
    ok(e2.some((e) => e.includes('isolated named pasteboard')));

    // 3. Blended China vs Global tables
    const blended = JSON.parse(JSON.stringify(oqBase));
    blended.d2aOcr.chinaReachable[0].chinaAvailable = false;
    blended.d2aOcr.globalReachable[0].chinaAvailable = true;
    const e3 = validateOcrQuickLedger(blended, ROOT);
    ok(e3.some((e) => e.includes('chinaReachable')));
    ok(e3.some((e) => e.includes('globalReachable')));

    // 4. Budget cap overflow & forbidden *KeySha256 naming & private path leak
    const badCap = JSON.parse(JSON.stringify(oqBase));
    badCap.costLedgerUsd.totalUsd = 0.31;
    badCap.dataset.apiKeySha256 = 'a'.repeat(64);
    badCap.limitations.push('/workspace/secret-path');
    const e4 = validateOcrQuickLedger(badCap, ROOT);
    ok(e4.some((e) => e.includes('exceeds')));
    ok(e4.some((e) => e.includes('Key/Token/Secret')));
    ok(e4.some((e) => e.includes('forbidden private path')));

    // 5. docs-v2 falsification
    const badD2 = JSON.parse(JSON.stringify(d2Base));
    badD2.v1BaselineIntact = false;
    badD2.qualityPass = true;
    badD2.terminologyAB.repeats = 1;
    badD2.d2bFixtures.zhBilingualTwoColDocx.zeroDroppedParagraphs = false;
    const e5 = validateDocsV2Ledger(badD2, ROOT);
    ok(e5.some((e) => e.includes('v1BaselineIntact')));
    ok(e5.some((e) => e.includes('qualityPass')));
    ok(e5.some((e) => e.includes('repeats >= 2')));
    ok(e5.some((e) => e.includes('zeroDroppedParagraphs')));
  });

  test('China compliance projection (projectChinaSafeOcrQuick) passes ExportSiteData.assertChinaCompliant & ChinaGate with 0 leaks', () => {
    const oq = JSON.parse(fs.readFileSync(path.join(ROOT, 'bench', 'results', 'ocr-quick-v1.json'), 'utf8'));
    const d2 = JSON.parse(fs.readFileSync(path.join(ROOT, 'bench', 'results', 'docs-v2.json'), 'utf8'));
    const cn = OcrQuick.projectChinaSafeOcrQuick(oq, d2);
    eq(cn.flavor, 'china');
    eq(cn.d2aOcr.globalReachable, undefined);
    ok(cn.d2aOcr.onDevice.length >= 2 && cn.d2aOcr.chinaReachable.length >= 1);

    const json = JSON.stringify(cn);
    ok(ExportSiteData.assertChinaCompliant(json, 'cn-ocr-quick.json'));
    eq(ChinaGate.scan([{ name: 'cn-ocr-quick.json', text: json }]).length, 0);
  });
});

describe('BM-Docs D2 + BM-Quick Q1 — SVG Determinism, Archive SHA256SUMS & Dual Index Registration (BEL-399)', () => {
  test('bm-docs-d2-ocr-quick.svg is byte-deterministic from ledgers, valid SVG >=1000x600 & hygiene-clean', () => {
    const oq = JSON.parse(fs.readFileSync(path.join(ROOT, 'bench', 'results', 'ocr-quick-v1.json'), 'utf8'));
    const d2 = JSON.parse(fs.readFileSync(path.join(ROOT, 'bench', 'results', 'docs-v2.json'), 'utf8'));
    const svgPath = path.join(ROOT, 'bench', 'results', 'charts', 'bm-docs-d2-ocr-quick.svg');
    ok(fs.existsSync(svgPath), 'missing bench/results/charts/bm-docs-d2-ocr-quick.svg');
    const onDisk = fs.readFileSync(svgPath, 'utf8');
    const rebuilt = OcrQuick.renderOcrQuickChartSvg(oq, d2);
    ok(onDisk.startsWith('<svg ') && onDisk.trim().endsWith('</svg>'), 'invalid SVG envelope');
    eq(onDisk, rebuilt, 'committed SVG drifted from renderOcrQuickChartSvg(oq, d2)');
    const dims = ExportPng.parseSvgDimensions(onDisk, 'bm-docs-d2-ocr-quick.svg');
    ok(dims.width >= 1000 && dims.height >= 600, `unexpected SVG dimensions: ${JSON.stringify(dims)}`);
    eq(checkTextHygiene(onDisk, 'bm-docs-d2-ocr-quick.svg').length, 0);
  });

  test('archive bm-bench-d2-ocr-quick-20261217 has exact SHA256SUMS, clean hygiene & dual index entries', () => {
    const expId = 'bm-bench-d2-ocr-quick-20261217';
    const expDir = path.join(ROOT, 'docs', 'qa', 'experiments', expId);
    for (const f of ['REPORT.md', 'MANIFEST.json', 'SHA256SUMS']) {
      ok(fs.existsSync(path.join(expDir, f)), `missing archive file ${f}`);
    }

    const sums = fs.readFileSync(path.join(expDir, 'SHA256SUMS'), 'utf8').trim().split(/\r?\n/).filter(Boolean);
    ok(sums.length >= 9, `expected >= 9 checksummed files in SHA256SUMS, got ${sums.length}`);
    for (const line of sums) {
      const m = /^([0-9a-f]{64})  (.+)$/.exec(line);
      ok(m, `malformed SHA256SUMS line: ${line}`);
      const abs = path.join(ROOT, m[2]);
      ok(fs.existsSync(abs), `missing checksummed file: ${m[2]}`);
      eq(sha256File(abs), m[1], `SHA256 mismatch for ${m[2]}`);
      const txt = fs.readFileSync(abs, 'utf8');
      eq(checkTextHygiene(txt, m[2]).length, 0);
      ok(!/\/Users\//.test(txt), `${m[2]} must not contain private /Users/ paths`);
      ok(!/\/workspace\//.test(txt), `${m[2]} must not contain private /workspace/ paths`);
    }

    const expReadme = fs.readFileSync(path.join(ROOT, 'docs', 'qa', 'experiments', 'README.md'), 'utf8');
    const evalDoc = fs.readFileSync(path.join(ROOT, 'docs', 'evaluations.md'), 'utf8');
    ok(expReadme.includes(expId), 'docs/qa/experiments/README.md missing bm-bench-d2-ocr-quick-20261217');
    ok(evalDoc.includes(expId), 'docs/evaluations.md missing bm-bench-d2-ocr-quick-20261217');
  });
});

if (require.main === module) {
  run().then((pass) => process.exit(pass ? 0 : 1));
}
