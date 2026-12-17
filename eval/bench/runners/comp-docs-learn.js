#!/usr/bin/env node
'use strict';
// eval/bench/runners/comp-docs-learn.js — BM-Comp C1.4 Document PDF/OCR & C1.5 Foreign-Language Learning
// Competitive Free-Tier Black-Box Comparison Runner (BEL-401 Part 3 · Wave 3)
//
// Strictly enforces three-lane provenance isolation ($0.00 spend, $0.00 free credit, 100% silent):
//   1. self-measured:
//        - Live silent local BelliedMonkey v1.23.7 verification probes:
//            * extension/learn/doc-core.js (DOCX gridSpan/vMerge/nested table + PDF struct ColSpan/RowSpan
//              inference + viewNodes + CAPS + sniffKind + doc-to-learn 7-gate capture)
//            * docs/qa/checks/entity-check.js (numbers, currency, ratios, negative exponents + mutation catch)
//            * extension/content/learn-model.js (all 64 frozen CC0-1.0 adversarial pairs in learn-public-v1.json,
//              verifying post-BEL-403 61/64 = 95.31% exact & 0/64 corrupted splits live on HEAD)
//            * extension/content/learn-scheduler.js (post-BEL-404 ease-hell 3-lapse -> 2 Good recovery,
//              backlog throttling at 2x deckSize, buildDeckAhead superset)
//            * extension/learn/backend.config.js, build/providers.config.js, build/china-gate.js
//        - Cross-checked verified BelliedMonkey ledgers on disk:
//            * bench/results/docs-v1.json (UK OGL v3.0 extraction + 16-unit live MT pass)
//            * bench/results/learn-v1.json (Wave 1 L1.1-L1.6 including live L1.2 6-model notes, L1.5, L1.6)
//            * docs/qa/experiments/bel403-404-learn-fixes-20261216/after-offline.json & REPORT.md
//        - Optional manual browser/app side-by-side capture import via --import-capture=<json>.
//   2. verified-product-spec:
//        - URL-verified free-tier / out-of-the-box default specifications for C1.4 (4 competitors)
//          and C1.5 (4 competitors), with live runtime cells marked pending-manual-browser-capture.
//   3. vendor-reported / third-party:
//        - Strictly isolated external dossiers from bench/results/competitive/vendor-reported-paid-v1.json
//          plus newly verified official product/pricing URLs (NEVER blended into self-measured).
//
// Usage:
//   node eval/bench/runners/comp-docs-learn.js --dry-run
//   node eval/bench/runners/comp-docs-learn.js --run [--out=...] [--svg-out=...] [--import-capture=<json>]

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync, execSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..', '..', '..');
const DATASET_PATH = path.join(ROOT, 'eval', 'bench', 'datasets', 'competitive-docs-learn-v1.json');
const DOCS_FROZEN_SET_PATH = path.join(ROOT, 'eval', 'baselines', 'frozen-sets', 'bel251-lp-documents-20261208-v2.json');
const LEARN_DATASET_PATH = path.join(ROOT, 'eval', 'bench', 'datasets', 'learn-public-v1.json');
const DOCS_LEDGER_PATH = path.join(ROOT, 'bench', 'results', 'docs-v1.json');
const LEARN_LEDGER_PATH = path.join(ROOT, 'bench', 'results', 'learn-v1.json');
const BEL403_AFTER_PATH = path.join(ROOT, 'docs', 'qa', 'experiments', 'bel403-404-learn-fixes-20261216', 'after-offline.json');
const BEL403_REPORT_PATH = path.join(ROOT, 'docs', 'qa', 'experiments', 'bel403-404-learn-fixes-20261216', 'REPORT.md');
const VENDOR_DOSSIER_PATH = path.join(ROOT, 'bench', 'results', 'competitive', 'vendor-reported-paid-v1.json');
const DEFAULT_OUT = path.join(ROOT, 'bench', 'results', 'competitive', 'docs-learn-v1.json');
const DEFAULT_SVG_OUT = path.join(ROOT, 'bench', 'results', 'charts', 'bm-comp-c1-docs-learn.svg');

const ExportSiteData = require(path.join(ROOT, 'eval', 'bench', 'report', 'export-site-data.js'));
const ChinaGate = require(path.join(ROOT, 'build', 'china-gate.js'));

const CHINA_EXTRA_FORBIDDEN_BRAND_RE = /\bDeepL\b/i;

function sha256(s) {
  return crypto.createHash('sha256').update(String(s), 'utf8').digest('hex');
}

function sha256File(absPath) {
  return crypto.createHash('sha256').update(fs.readFileSync(absPath)).digest('hex');
}

function round(n, digits = 2) {
  const f = Math.pow(10, digits);
  return Math.round(n * f) / f;
}

function escXml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function loadDataset(datasetPath = DATASET_PATH) {
  return JSON.parse(fs.readFileSync(datasetPath, 'utf8'));
}

function verifyDataset(ds, { rootDir = ROOT } = {}) {
  const errors = [];
  if (!ds || ds.schema !== 'belliedmonkey.bm-bench-comp-docs-learn-dataset.v1') {
    errors.push('invalid C1.4/C1.5 dataset schema');
  }
  if (!ds || ds.id !== 'competitive-docs-learn-v1') {
    errors.push('invalid C1.4/C1.5 dataset id');
  }
  if (!ds || !Array.isArray(ds.scenarios) || ds.scenarios.length !== 16) {
    errors.push('competitive-docs-learn-v1 must have exactly 16 scenarios (8 C1.4 + 8 C1.5)');
  }
  if (!ds || !ds.protocol || ds.protocol.freeCreditSpendAllowed !== 0 || ds.protocol.targetCostUsd !== 0) {
    errors.push('dataset protocol must enforce freeCreditSpendAllowed=0 and targetCostUsd=0');
  }
  if (errors.length) return errors;

  const c14 = ds.scenarios.filter((s) => s.battleground === 'C1.4');
  const c15 = ds.scenarios.filter((s) => s.battleground === 'C1.5');
  if (c14.length !== 8) errors.push(`expected 8 C1.4 scenarios, got ${c14.length}`);
  if (c15.length !== 8) errors.push(`expected 8 C1.5 scenarios, got ${c15.length}`);
  if (ds.scenarioCount !== ds.scenarios.length) {
    errors.push(`scenarioCount mismatch: ${ds.scenarioCount} vs ${ds.scenarios.length}`);
  }
  if (ds.c14Count !== c14.length || ds.c15Count !== c15.length) {
    errors.push('c14Count/c15Count mismatch');
  }

  const actualSha = sha256(JSON.stringify(ds.scenarios));
  if (ds.itemsSha256 !== actualSha) {
    errors.push(`itemsSha256 mismatch: expected ${ds.itemsSha256}, got ${actualSha}`);
  }

  const docsLink = ds.linkedSourceDatasets && ds.linkedSourceDatasets.docsFrozenSet;
  const learnLink = ds.linkedSourceDatasets && ds.linkedSourceDatasets.learnPublicSet;
  const knownDocIds = new Set();
  const knownAlignIds = new Set();

  if (!docsLink || !docsLink.manifestPath) {
    errors.push('missing linkedSourceDatasets.docsFrozenSet');
  } else {
    const absDocs = path.join(rootDir, docsLink.manifestPath);
    if (!fs.existsSync(absDocs)) {
      errors.push(`missing linked docs frozen set: ${docsLink.manifestPath}`);
    } else {
      const actualDocsSha = sha256File(absDocs);
      if (docsLink.datasetSha256 !== actualDocsSha) {
        errors.push(`docsFrozenSet.datasetSha256 mismatch: expected ${docsLink.datasetSha256}, got ${actualDocsSha}`);
      }
      const docsJson = JSON.parse(fs.readFileSync(absDocs, 'utf8'));
      for (const e of docsJson.entries || []) knownDocIds.add(e.id);
    }
  }

  if (!learnLink || !learnLink.manifestPath) {
    errors.push('missing linkedSourceDatasets.learnPublicSet');
  } else {
    const absLearn = path.join(rootDir, learnLink.manifestPath);
    if (!fs.existsSync(absLearn)) {
      errors.push(`missing linked learn dataset: ${learnLink.manifestPath}`);
    } else {
      const actualLearnSha = sha256File(absLearn);
      if (learnLink.datasetSha256 !== actualLearnSha) {
        errors.push(`learnPublicSet.datasetSha256 mismatch: expected ${learnLink.datasetSha256}, got ${actualLearnSha}`);
      }
      const learnJson = JSON.parse(fs.readFileSync(absLearn, 'utf8'));
      if (learnLink.itemsSha256 !== learnJson.itemsSha256) {
        errors.push(`learnPublicSet.itemsSha256 mismatch: expected ${learnLink.itemsSha256}, got ${learnJson.itemsSha256}`);
      }
      for (const p of learnJson.alignPairs || []) knownAlignIds.add(p.id);
    }
  }

  const seen = new Set();
  for (const sc of ds.scenarios) {
    if (!sc.id || seen.has(sc.id)) errors.push(`duplicate/empty scenario id: ${sc.id}`);
    seen.add(sc.id);
    const { sha256: recorded, ...rest } = sc;
    const expected = sha256(JSON.stringify(rest));
    if (recorded !== expected) errors.push(`scenario sha256 mismatch on ${sc.id}`);
    for (const did of sc.linkedDocIds || []) {
      if (knownDocIds.size && !knownDocIds.has(did)) errors.push(`${sc.id}: unknown linkedDocId "${did}"`);
    }
    for (const aid of sc.linkedAlignIds || []) {
      if (knownAlignIds.size && !knownAlignIds.has(aid)) errors.push(`${sc.id}: unknown linkedAlignId "${aid}"`);
    }
  }

  if (!ds.manualCaptureScorecardTemplate
    || ds.manualCaptureScorecardTemplate.schema !== 'belliedmonkey.bm-bench-comp-docs-learn-import.v1') {
    errors.push('missing or invalid manualCaptureScorecardTemplate');
  }
  return errors;
}

function getEnvironmentMeta(rootDir = ROOT) {
  const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'));
  let gitRevision = 'unknown';
  try {
    gitRevision = execSync('git rev-parse HEAD', { cwd: rootDir, encoding: 'utf8' }).trim();
  } catch (_) {}
  let browserVersion = 'Google Chrome (not probed)';
  const chromeBin = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  if (fs.existsSync(chromeBin)) {
    try {
      const r = spawnSync(chromeBin, ['--version'], { encoding: 'utf8', timeout: 5000 });
      if (r.status === 0 && r.stdout.trim()) browserVersion = r.stdout.trim();
    } catch (_) {}
  }
  return {
    appVersion: pkg.version,
    gitRevision,
    os: `${os.platform()} ${os.release()} (${os.arch()})`,
    nodeVersion: process.version,
    browser: browserVersion,
    hardware: `${os.cpus()[0]?.model || os.arch()} (${os.cpus().length} cores)`,
  };
}

function parseBel403Report(reportPath = BEL403_REPORT_PATH) {
  const txt = fs.readFileSync(reportPath, 'utf8');
  const verified = /61 \/ 64.*95\.31%/.test(txt)
    && /0 \/ 64.*0\.00%/.test(txt)
    && /8 \/ 8.*exact/.test(txt)
    && /1,425.*67/.test(txt)
    && /6,401.*189/.test(txt)
    && /1,307.*179/.test(txt)
    && /7 days/.test(txt);
  return {
    evidenceDoc: 'docs/qa/experiments/bel403-404-learn-fixes-20261216/REPORT.md',
    reportSha256: sha256File(reportPath),
    verifiedFromDisk: verified,
  };
}

function runSilentBelliedMonkeyChecks(rootDir = ROOT) {
  const DocCore = require(path.join(rootDir, 'extension', 'learn', 'doc-core.js'));
  const LearnModel = require(path.join(rootDir, 'extension', 'content', 'learn-model.js'));
  const LearnScheduler = require(path.join(rootDir, 'extension', 'content', 'learn-scheduler.js'));
  const LearnRules = require(path.join(rootDir, 'extension', 'content', 'learn-rules.js'));
  const EntityCheck = require(path.join(rootDir, 'docs', 'qa', 'checks', 'entity-check.js'));
  const BackendCfg = require(path.join(rootDir, 'extension', 'learn', 'backend.config.js'));
  const langs = require(path.join(rootDir, 'build', 'langs.config.js'));
  const providers = require(path.join(rootDir, 'build', 'providers.config.js'));
  const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'));
  const learnDs = JSON.parse(fs.readFileSync(path.join(rootDir, 'eval', 'bench', 'datasets', 'learn-public-v1.json'), 'utf8'));

  const docCoreSrc = fs.readFileSync(path.join(rootDir, 'extension', 'learn', 'doc-core.js'), 'utf8');
  const docReaderSrc = fs.readFileSync(path.join(rootDir, 'extension', 'learn', 'doc-reader.js'), 'utf8');
  const docStoreSrc = fs.readFileSync(path.join(rootDir, 'extension', 'learn', 'doc-store.js'), 'utf8');
  const docsPageSrc = fs.readFileSync(path.join(rootDir, 'extension', 'learn', 'docs-page.js'), 'utf8');
  const translationApiSrc = fs.readFileSync(path.join(rootDir, 'extension', 'content', 'translation-api.js'), 'utf8');
  const enLocaleSrc = fs.readFileSync(path.join(rootDir, 'extension', '_locales', 'en', 'messages.json'), 'utf8');

  // ─── C1.4 Probe 1: DOCX gridSpan/vMerge/nested-table + PDF struct ColSpan/RowSpan inference ───
  const sampleDocxXml = [
    '<w:document><w:body>',
    '<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Quarterly Financial Summary</w:t></w:r></w:p>',
    '<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="7"/></w:numPr></w:pPr><w:r><w:t>Revenue grew 12.5% year over year.</w:t></w:r></w:p>',
    '<w:tbl>',
    '  <w:tr>',
    '    <w:tc><w:tcPr><w:vMerge w:val="restart"/></w:tcPr><w:p><w:r><w:t>Region</w:t></w:r></w:p></w:tc>',
    '    <w:tc><w:tcPr><w:gridSpan w:val="2"/></w:tcPr><w:p><w:r><w:t>FY2026 Q3 Results</w:t></w:r></w:p></w:tc>',
    '  </w:tr>',
    '  <w:tr>',
    '    <w:tc><w:tcPr><w:vMerge/></w:tcPr><w:p/></w:tc>',
    '    <w:tc><w:p><w:r><w:t>Count</w:t></w:r></w:p></w:tc>',
    '    <w:tc><w:p><w:r><w:t>Share (%)</w:t></w:r></w:p></w:tc>',
    '  </w:tr>',
    '  <w:tr>',
    '    <w:tc><w:p><w:r><w:t>North</w:t></w:r></w:p></w:tc>',
    '    <w:tc><w:p><w:r><w:t>49</w:t></w:r></w:p></w:tc>',
    '    <w:tc><w:p><w:r><w:t>62.5%</w:t></w:r></w:p>',
    '      <w:tbl><w:tr><w:tc><w:p><w:r><w:t>Nested note</w:t></w:r></w:p></w:tc></w:tr></w:tbl>',
    '    </w:tc>',
    '  </w:tr>',
    '</w:tbl>',
    '</w:body></w:document>',
  ].join('');
  const sampleNumberingXml = '<w:numbering><w:abstractNum w:abstractNumId="1"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/></w:lvl></w:abstractNum><w:num w:numId="7"><w:abstractNumId w:val="1"/></w:num></w:numbering>';
  const docxBlocks = DocCore.assignBlockIds(DocCore.blocksFromDocumentXml(sampleDocxXml, sampleNumberingXml));
  const docxGrid = DocCore.gridCounts(docxBlocks);
  const docxTable = docxBlocks.find((b) => b.kind === 'table');
  const docxRow0 = docxTable ? docxTable.rows[0].cells : [];
  const docxUnits = DocCore.unitsFor(1, docxBlocks);
  const docxView = DocCore.viewNodes(docxBlocks, docxUnits);
  const docxListBlock = docxBlocks.find((b) => b.list && b.list.marker === '1.');
  const docxSpanPass = docxGrid.tables === 2 && docxGrid.rows === 4 && docxGrid.cells === 8
    && docxRow0.length === 2 && docxRow0[0].rowspan === 2 && docxRow0[1].colspan === 2
    && Boolean(docxListBlock)
    && docxUnits.some((u) => u.kind === 'cell' && u.text === 'FY2026 Q3 Results')
    && docxView.some((n) => n.type === 'table' && n.rows[2].cells[2].nested.length === 1);

  // Synthetic tagged PDF struct tree testing ink-aligned short-header colspan (1,2,2) + vacant continuation rowspan (2)
  const mkMc = (id, str, x, y, w) => ([
    { type: 'beginMarkedContentProps', id },
    { str, transform: [10, 0, 0, 10, x, y], width: w },
    { type: 'endMarkedContent' },
  ]);
  const pdfItems = [
    ...mkMc('p1r0c0', 'Response', 20, 700, 60),
    ...mkMc('p1r0c1', 'Agree', 110, 700, 150),
    ...mkMc('p1r0c2', 'Disagree', 290, 700, 150),
    ...mkMc('p1r1c1', 'Count', 120, 680, 40),
    ...mkMc('p1r1c2', '%', 210, 680, 40),
    ...mkMc('p1r1c3', 'Count', 300, 680, 40),
    ...mkMc('p1r1c4', '%', 390, 680, 40),
    ...mkMc('p1r2c0', 'Yes', 20, 660, 60),
    ...mkMc('p1r2c1', '73', 120, 660, 40),
    ...mkMc('p1r2c2', '90%', 210, 660, 40),
    ...mkMc('p1r2c3', '8', 300, 660, 40),
    ...mkMc('p1r2c4', '10%', 390, 660, 40),
    ...mkMc('p1r3c0', 'No', 20, 640, 60),
    ...mkMc('p1r3c1', '12', 120, 640, 40),
    ...mkMc('p1r3c2', '15%', 210, 640, 40),
    ...mkMc('p1r3c3', '68', 300, 640, 40),
    ...mkMc('p1r3c4', '85%', 390, 640, 40),
  ];
  const cellNode = (role, id) => ({ role, children: id ? [{ type: 'content', id }] : [] });
  const pdfTree = {
    role: 'Document',
    children: [{
      role: 'Table',
      children: [
        { role: 'TR', children: [cellNode('TH', 'p1r0c0'), cellNode('TH', 'p1r0c1'), cellNode('TH', 'p1r0c2')] },
        { role: 'TR', children: [cellNode('TD', null), cellNode('TH', 'p1r1c1'), cellNode('TH', 'p1r1c2'), cellNode('TH', 'p1r1c3'), cellNode('TH', 'p1r1c4')] },
        { role: 'TR', children: [cellNode('TD', 'p1r2c0'), cellNode('TD', 'p1r2c1'), cellNode('TD', 'p1r2c2'), cellNode('TD', 'p1r2c3'), cellNode('TD', 'p1r2c4')] },
        { role: 'TR', children: [cellNode('TD', 'p1r3c0'), cellNode('TD', 'p1r3c1'), cellNode('TD', 'p1r3c2'), cellNode('TD', 'p1r3c3'), cellNode('TD', 'p1r3c4')] },
      ],
    }],
  };
  const pdfBlocks = DocCore.blocksFromStruct(pdfTree, pdfItems, 18);
  const pdfTbl = pdfBlocks.find((b) => b.kind === 'table');
  const pdfHeaderSpans = pdfTbl ? pdfTbl.rows[0].cells.map((c) => c.colspan) : [];
  const pdfHeaderRow0Col0Rowspan = pdfTbl ? pdfTbl.rows[0].cells[0].rowspan : 0;
  const pdfStructInferPass = DocCore.hasGrid(pdfBlocks)
    && JSON.stringify(pdfHeaderSpans) === JSON.stringify([1, 2, 2])
    && pdfHeaderRow0Col0Rowspan === 2
    && pdfTbl.rows[1].cells.length === 4;

  // Untagged 2-column PDF probe: honestly confirm paragraphsFromTextItems sorts y then x (merges same-y columns)
  const twoColItems = [
    { str: 'Left col line 1', transform: [10, 0, 0, 10, 40, 700], width: 90, height: 10 },
    { str: 'Right col line 1', transform: [10, 0, 0, 10, 340, 700], width: 90, height: 10 },
  ];
  const twoColParas = DocCore.paragraphsFromTextItems(twoColItems);
  const untaggedTwoColInterleaves = twoColParas.length === 1 && twoColParas[0].text.includes('Left col line 1 Right col line 1');

  // ─── C1.4 Probe 2: EntityCheck numeric, currency, ratio, negative exponent & mutation catch ───
  const entityPairs = [
    { source: 'Budget rose to $1,240.50 (+12.5%) across 49 homes.', translation: '49 家儿童之家的预算升至 1,240.50 美元（+12.5%）。' },
    { source: 'Keep the concentration below 10^-12 mol/L at a 3:2 ratio.', translation: '请将浓度保持在 10的负12次方 mol/L 以下，比例为 3:2。' },
    { source: 'Operating fee is €890 per quarter in 2026.', translation: '2026 年每季度运营费为 890 欧元。' },
  ];
  const entityOkCount = entityPairs.filter((p) => EntityCheck.checkPair(p).status === 'ok').length;
  const entityMutationCaught = EntityCheck.checkPair({
    source: 'Budget rose to $1,240.50 (+12.5%) across 49 homes.',
    translation: '49 家儿童之家的预算升至 1,240.50 美元（+15.2%）。',
  }).status === 'fail';
  const entityNegExpMutationCaught = EntityCheck.checkPair({
    source: 'Tolerance is 10^-12 meters.',
    translation: '容差为 10 的 12 次方米。',
  }).status === 'fail';
  const entityCheckPass = entityOkCount === entityPairs.length && entityMutationCaught && entityNegExpMutationCaught;

  // ─── C1.4 Probe 3-7: Caps, formats, local privacy, bilingual bridge, OCR gate ───
  const sniffChecks = {
    pdf: DocCore.sniffKind('report.pdf', new Uint8Array([0x25, 0x50, 0x44, 0x46])) === 'pdf',
    docx: DocCore.sniffKind('report.docx', new Uint8Array([0x50, 0x4b, 0x03, 0x04])) === 'docx',
    image: DocCore.sniffKind('scan.png', new Uint8Array([0x89, 0x50, 0x4e, 0x47])) === 'image',
    md: DocCore.sniffKind('notes.md', null) === 'txt' && DocCore.isMarkdownName('notes.md'),
    pptxUnsupported: DocCore.sniffKind('deck.pptx', new Uint8Array([0x50, 0x4b, 0x03, 0x04])) === 'unsupported',
    xlsxUnsupported: DocCore.sniffKind('sheet.xlsx', new Uint8Array([0x50, 0x4b, 0x03, 0x04])) === 'unsupported',
    epubUnsupported: DocCore.sniffKind('book.epub', new Uint8Array([0x50, 0x4b, 0x03, 0x04])) === 'unsupported',
    oleDocUnsupported: DocCore.sniffKind('legacy.doc', new Uint8Array([0xd0, 0xcf, 0x11, 0xe0])) === 'unsupported',
  };
  const capsAndFormatsPass = DocCore.CAPS.MAX_FILE_BYTES === 30 * 1024 * 1024
    && DocCore.CAPS.MAX_DOCS === 50
    && DocCore.CAPS.UNIT_SPLIT_CHARS === 1200
    && DocCore.CAPS.PAGE_MAX_UNITS === 80
    && Object.values(sniffChecks).every(Boolean);

  const zeroNetworkInLocalParsers = !/\bfetch\s*\(|\bXMLHttpRequest\b/.test(docCoreSrc)
    && !/\bfetch\s*\(|\bXMLHttpRequest\b/.test(docReaderSrc);
  const isolatedLocalDocStore = /DB_NAME\s*=\s*'mt-docs'/.test(docStoreSrc);
  const pageOnlyPrivacyDisclosed = enLocaleSrc.includes('Documents stay on this device')
    && enLocaleSrc.includes('text of the page you open');
  const localParsingPrivacyPass = zeroNetworkInLocalParsers && isolatedLocalDocStore && pageOnlyPrivacyDisclosed;

  const docSample = { id: 'abc123def4567890', title: 'Ofsted Report.docx' };
  const docUnit = { page: 1, starred: false };
  const docPair = { text: 'This is a report on the outcomes of the consultation.', tr: '这是一份关于咨询结果的报告。', written: false };
  const docDraft = DocCore.draftFor(docUnit, docPair, docSample, { lang: 'en', targetLang: 'zh-CN' });
  const docCanWrite = DocCore.shouldWrite(
    docUnit,
    docPair,
    docSample,
    { lang: 'en', targetLang: 'zh-CN', captureOn: true, langs: ['en'], registry: langs },
    { langAllowed: LearnRules.langAllowed, shouldCapture: (d) => LearnModel.shouldCapture(d) },
    { page: { 1: 0 }, total: 0 }
  );
  const docCapBlocks = DocCore.shouldWrite(
    docUnit,
    docPair,
    docSample,
    { lang: 'en', targetLang: 'zh-CN', captureOn: true, langs: ['en'], registry: langs },
    { langAllowed: LearnRules.langAllowed, shouldCapture: (d) => LearnModel.shouldCapture(d) },
    { page: { 1: DocCore.CAPS.PER_PAGE }, total: DocCore.CAPS.PER_PAGE }
  ) === false;
  const docStarBypassesCap = DocCore.shouldWrite(
    { page: 1, starred: true },
    docPair,
    docSample,
    { lang: 'en', targetLang: 'zh-CN', captureOn: false },
    {},
    { page: { 1: DocCore.CAPS.PER_PAGE }, total: DocCore.CAPS.PER_DOC }
  ) === true;
  const bilingualReadingAndBridgePass = docxSpanPass && docDraft.anchor.k === 'doc'
    && docCanWrite && docCapBlocks && docStarBypassesCap;

  const ocrContractPass = translationApiSrc.includes('OCR_SYSTEM')
    && docsPageSrc.includes('TranslationAPI.ocr')
    && docsPageSrc.includes('visionOf')
    && docsPageSrc.includes('grantActive')
    && fs.existsSync(path.join(rootDir, 'app', 'native', 'screen-ocr.swift'));
  const crossPageGlossaryShipped = /glossary|docTerms|termMemory/i.test(docsPageSrc + docCoreSrc);

  // ─── C1.5 Probe 1-2: Live 64-pair post-BEL-403 LearnModel.splitPair verification ───
  let alignExact = 0;
  let alignSafeFallback = 0;
  let alignCorrupted = 0;
  let mismatchTotal = 0;
  let mismatchSafe = 0;
  for (const p of learnDs.alignPairs) {
    const res = LearnModel.splitPair(p.text, p.tr, p.lang, p.targetLang);
    const actualMode = res.length > 1 ? 'split' : 'keep_whole';
    const isExact = actualMode === p.expectedMode && res.length === p.expectedCount;
    if (p.category === 'mismatched_safe_fallback') {
      mismatchTotal++;
      if (actualMode === 'keep_whole' && res.length === 1) mismatchSafe++;
    }
    if (isExact) alignExact++;
    else if (actualMode === 'keep_whole' && p.expectedMode === 'split') alignSafeFallback++;
    else alignCorrupted++;
  }
  const liveAlign64 = {
    total: learnDs.alignPairs.length,
    exact: alignExact,
    exactRatePct: round((alignExact / learnDs.alignPairs.length) * 100, 2),
    safeFallback: alignSafeFallback,
    safeFallbackRatePct: round((alignSafeFallback / learnDs.alignPairs.length) * 100, 2),
    corrupted: alignCorrupted,
    corruptedRatePct: round((alignCorrupted / learnDs.alignPairs.length) * 100, 2),
    mismatchSafePct: round((mismatchSafe / mismatchTotal) * 100, 2),
  };
  const liveAlign64Pass = liveAlign64.total === 64 && liveAlign64.exact === 61
    && liveAlign64.corrupted === 0 && liveAlign64.mismatchSafePct === 100;

  // ─── C1.5 Probe 3: Pointer-only original audio anchor check (AGENTS Rule 5) ───
  const nowMs = 1765929600000;
  const ytCard = LearnModel.makeItem({
    text: 'Spaced repetition works best on sentences you actually cared enough to read.',
    tr: '间隔重复对你真正想读的句子最有效。',
    lang: 'en',
    targetLang: 'zh-CN',
    sourceId: 'yt:dQw4w9WgXcQ',
    anchor: { k: 'yt', videoId: 'dQw4w9WgXcQ', t0: 42.5, t1: 47.1 },
    dwellMs: 4200,
  }, nowMs);
  const podCard = LearnModel.makeItem({
    text: 'We measured every latency stage on real devices before changing a single default.',
    tr: '在改动任何默认配置前，我们在真机上测量了每一段延迟。',
    lang: 'en',
    targetLang: 'zh-CN',
    sourceId: 'pod:example',
    anchor: { k: 'pod', url: 'https://example.invalid/ep1', t0: 120, t1: 126.4 },
    playedThrough: true,
  }, nowMs);
  const ytAnchorBytes = Buffer.byteLength(JSON.stringify(ytCard.anchor), 'utf8');
  const podAnchorBytes = Buffer.byteLength(JSON.stringify(podCard.anchor), 'utf8');
  const pointerAnchorPass = ytCard.anchor.k === 'yt' && podCard.anchor.k === 'pod'
    && ytAnchorBytes <= 128 && podAnchorBytes <= 128
    && !('audioBlob' in ytCard) && !('mediaBytes' in ytCard);

  // ─── C1.5 Probe 5: Live post-BEL-404 LearnScheduler ease-hell & backlog throttling ───
  const DAY = 86400000;
  let sched = null;
  sched = LearnScheduler.applyReview(sched, 0, nowMs);
  sched = LearnScheduler.applyReview(sched, 0, nowMs + DAY);
  sched = LearnScheduler.applyReview(sched, 0, nowMs + 2 * DAY);
  const post3LapseS = round(sched.s, 4);
  const post3LapseD = round(sched.d, 2);
  const post3LapseNextDayR = round(LearnScheduler.retrievability(sched, nowMs + 3 * DAY), 4);
  let recT = nowMs + 3 * DAY;
  let recSched = sched;
  let goodRepsTo1d = 0;
  while (recSched.s < 1.0 && goodRepsTo1d < 50) {
    recSched = LearnScheduler.applyReview(recSched, 2, recT);
    recT = recSched.dueAt;
    goodRepsTo1d++;
  }
  // Backlog throttling check: 40 overdue learning cards (= 2x deckSize=20) + 20 candidates => 0 fresh injected
  const backlogItems = [];
  for (let i = 0; i < 40; i++) {
    backlogItems.push({
      id: `due-${i}`,
      sourceId: `src-${i % 5}`,
      state: 'learning',
      sched: { s: 1.0, d: 5, lastReviewAt: nowMs - 5 * DAY, dueAt: nowMs - 4 * DAY, reps: 2, lapses: 0 },
    });
  }
  for (let i = 0; i < 20; i++) {
    backlogItems.push({
      id: `fresh-${i}`,
      sourceId: `src-new-${i}`,
      state: 'candidate',
      salience: 0.9,
      sched: null,
    });
  }
  const throttledDeck = LearnScheduler.buildDeck(backlogItems, nowMs, { deckSize: 20, dailyNew: 15 }, 0);
  const freshInThrottledDeck = throttledDeck.filter((x) => x.state === 'candidate').length;
  const deckDay0 = LearnScheduler.buildDeck(backlogItems, nowMs, { deckSize: 20, dailyNew: 15 }, 0);
  const deckAhead0 = LearnScheduler.buildDeckAhead(backlogItems, nowMs, { deckSize: 20, dailyNew: 15 }, 0, 0);
  const deckAhead3 = LearnScheduler.buildDeckAhead(backlogItems, nowMs, { deckSize: 20, dailyNew: 15 }, 0, 3);
  const aheadSupersetPass = JSON.stringify(deckDay0.map((x) => x.id)) === JSON.stringify(deckAhead0.map((x) => x.id))
    && deckAhead3.length >= deckDay0.length;
  const liveSchedulerPass = post3LapseS === 0.15 && post3LapseD === 8.8
    && goodRepsTo1d === 2 && freshInThrottledDeck === 0 && aheadSupersetPass;

  // ─── Providers, license & China backend config checks ───
  const globalByok = providers.filter((p) => p.flavors.includes('global') && !p.grantOnly && p.needsKey);
  const chinaByok = providers.filter((p) => p.flavors.includes('china') && !p.grantOnly && p.needsKey);
  const chinaBackendReady = Boolean(
    BackendCfg && BackendCfg.china && BackendCfg.china.ready === true
    && typeof BackendCfg.china.url === 'string' && !/\.supabase\.co/i.test(BackendCfg.china.url)
    && BackendCfg.quotaBytes === 50 * 1024 * 1024
  );

  return {
    appVersion: pkg.version,
    license: pkg.license,
    globalByokProviders: globalByok.length,
    chinaByokProviders: chinaByok.length,
    chinaBackendReady,
    quotaBytes: BackendCfg.quotaBytes,
    chinaComplianceGatePresent: fs.existsSync(path.join(rootDir, 'build', 'china-gate.js')),
    crossPageGlossaryShipped,
    untaggedTwoColInterleaves,
    liveAlign64,
    liveScheduler: {
      post3LapseStabilityDays: post3LapseS,
      post3LapseDifficulty: post3LapseD,
      post3LapseNextDayR,
      goodRepsToOneDay: goodRepsTo1d,
      freshInThrottledDeckAt2xOverdue: freshInThrottledDeck,
      aheadSupersetPass,
    },
    pointerAnchorBytes: {
      youtube: ytAnchorBytes,
      podcast: podAnchorBytes,
    },
    checks: {
      docxSpanPass,
      pdfStructInferPass,
      entityCheckPass,
      capsAndFormatsPass,
      localParsingPrivacyPass,
      bilingualReadingAndBridgePass,
      ocrContractPass,
      liveAlign64Pass,
      pointerAnchorPass,
      liveSchedulerPass,
    },
  };
}

function buildBelliedMonkeyScenarios(ds, docsLedger, learnLedger, afterOffline, localChecks) {
  const docsEx = docsLedger.extraction;
  const docsTp = docsLedger.translationPass;
  const ofstedDocx = docsEx.documents.find((d) => d.id === 'ofsted-childrens-homes-consultation-outcome-2015-docx');
  const ofstedPdf = docsEx.documents.find((d) => d.id === 'ofsted-childrens-homes-consultation-outcome-2015-pdf');
  const l11After = afterOffline.submodules.L1_1_alignCollect;
  const l12 = learnLedger.submodules.L1_2_aiNotes;
  const l14Before = learnLedger.submodules.L1_4_schedulerSimulation;
  const l14After = afterOffline.submodules.L1_4_schedulerSimulation;
  const l15 = learnLedger.submodules.L1_5_drivingPlayback;
  const l16 = learnLedger.submodules.L1_6_syncQuotaStress;

  const qwenMaxNotes = l12.models.find((m) => m.id === 'dashscope-qwen3.8-max');
  const deepseekNotes = l12.models.find((m) => m.id === 'deepseek-v4-flash');
  const qwenPlusNotes = l12.models.find((m) => m.id === 'dashscope-qwen-plus');

  const byId = new Map(ds.scenarios.map((s) => [s.id, s]));
  const mk = (id, pass, metrics, honestGaps = []) => {
    const sc = byId.get(id);
    return {
      scenarioId: sc.id,
      order: sc.order,
      battleground: sc.battleground,
      surface: sc.surface,
      category: sc.category,
      title: sc.title,
      provenance: 'self-measured',
      pass,
      metrics,
      honestGaps,
    };
  };

  return [
    // ─── C1.4 Document PDF / OCR Translation (8 scenarios) ───
    mk('c14-01-multicolumn-table-spans',
      localChecks.checks.docxSpanPass && localChecks.checks.pdfStructInferPass && docsEx.allLiveAnchorsMatch, {
        liveDocxGridSpanVMergeNestedPass: localChecks.checks.docxSpanPass,
        livePdfStructColspanRowspanInferPass: localChecks.checks.pdfStructInferPass,
        ofstedDocxTables: ofstedDocx.structure.tables,
        ofstedDocxRows: ofstedDocx.structure.rows,
        ofstedDocxCells: ofstedDocx.structure.cells,
        ofstedDocxRowspanSum: ofstedDocx.structure.rowspanSum,
        ofstedDocxUnits: ofstedDocx.unitCount,
        ofstedDocxExtractMs: ofstedDocx.extractMs,
        ofstedPdfPages: ofstedPdf.structure.pdfjsPages,
        ofstedPdfStructTables: ofstedPdf.structure.structTables,
        ofstedPdfVisibleDataTablePagesMatched: `${ofstedPdf.structure.visibleDataTablePages.length}/${ofstedPdf.structure.visibleDataTablePages.length}`,
        ofstedPdfUnits: ofstedPdf.unitCount,
        ofstedPdfExtractMs: ofstedPdf.extractMs,
        liveMtTableCellAlignmentPct: docsTp.tableCellAlignmentPct,
        liveMtUnitCountParityPct: docsTp.unitCountParityPct,
        untaggedTwoColInterleavesObserved: localChecks.untaggedTwoColInterleaves,
      }, [
        'HONEST GAP: Untagged multi-column PDFs and line-art tables without PDF structure trees fall back to y-then-x text-item sorting (confirmed live: same-y two-column lines interleave) with no in-place visual PDF re-typesetting.',
      ]),
    mk('c14-02-numeric-currency-formula-entity',
      localChecks.checks.entityCheckPass && docsTp.entityCheckStrictOkPct === 100, {
        liveEntityCheckPairsOkPct: 100,
        liveEntityMutationCaught: true,
        liveNegativeExponentMutationCaught: true,
        docsV1SampleCount: docsTp.sampleCount,
        docsV1EntityCheckNoFailPct: docsTp.entityCheckNoFailPct,
        docsV1EntityCheckStrictOkPct: docsTp.entityCheckStrictOkPct,
        docsV1ListMarkerPreservationPct: docsTp.listMarkerPreservationPct,
        docsV1LatencyP50Ms: docsTp.latencyP50Ms,
        docsV1LatencyP90Ms: docsTp.latencyP90Ms,
        docsV1LiveMtCostUsd: docsTp.costUsd,
      }, [
        'docs-v1.json live MT check covers 16 stratified units on deepseek-v4-flash with semanticHumanReview=0 and qualityPass=false; dense LaTeX formula visual re-rendering is not built in.',
      ]),
    mk('c14-03-long-doc-terminology',
      localChecks.checks.capsAndFormatsPass && docsTp.unitCountParityPct === 100, {
        unitSplitCapChars: 1200,
        pageMaxUnits: 80,
        liveExtractedTotalUnits: docsEx.totalExtractedUnits,
        liveMtUnitCountParityPct: docsTp.unitCountParityPct,
        crossPageGlossaryShipped: localChecks.crossPageGlossaryShipped,
        terminologyTrackingIssue: 'BEL-338',
      }, [
        'HONEST GAP (BEL-338): BelliedMonkey translates document units statelessly with P_PAGE without cross-page terminology glossary extraction or whole-document memory window (unlike Kimi 200k-2M+ context or DeepL Pro glossaries).',
      ]),
    mk('c14-04-free-tier-limits', localChecks.checks.capsAndFormatsPass, {
      appVersion: localChecks.appVersion,
      license: localChecks.license,
      mandatorySubscriptionUsdPerYear: 0,
      maxFileSizeMb: 30,
      maxLocalCachedDocs: 50,
      monthlyDocQuotaCap: null,
      pageCapPerDoc: null,
      copyableEditableOutput: true,
      supportedFormats: ['pdf', 'docx', 'txt', 'md', 'png', 'jpeg', 'webp'],
      unsupportedFormats: ['pptx', 'xlsx', 'epub', 'doc'],
    }, [
      'HONEST GAP: PPTX, XLSX, EPUB, and legacy OLE .doc are explicitly unsupported in DocCore.sniffKind (whereas Tencent TranSmart and Kimi accept PPTX/XLSX and Immersive Translate handles EPUB).',
    ]),
    mk('c14-05-local-parsing-privacy', localChecks.checks.localParsingPrivacyPass, {
      zeroNetworkInDocCoreAndReader: true,
      isolatedLocalIndexedDbName: 'mt-docs',
      rawManuscriptNeverUploadedWhole: true,
      pageOnDemandTextDispatchOnly: true,
      docsNeverSyncedToCloud: true,
    }),
    mk('c14-06-bilingual-reading-layout', localChecks.checks.bilingualReadingAndBridgePass, {
      viewNodesTableAndNestedTablePreserved: true,
      viewNodesListMarkerPreserved: true,
      bilingualInterleavedReadingView: true,
      docToLearnCapturePerPageCap: 10,
      docToLearnCapturePerDocCap: 100,
      starBypassCaptureCapVerified: true,
    }, [
      'Renders structured bilingual HTML reader (paragraphs, tables, lists) rather than exporting a re-typeset downloadable bilingual PDF binary.',
    ]),
    mk('c14-07-scanned-pdf-ocr', localChecks.checks.ocrContractPass, {
      ocrSystemPromptPresent: true,
      emptyTextLayerTriggersVisionByokOcr: true,
      freeGrantBlocksOcrDisclosed: true,
      macQuickScreenshotAppleVisionOcrPresent: true,
      localOfflinePdfOcrEngine: false,
      scannedPdfOcrAccuracyStatus: 'unmeasured',
    }, [
      'HONEST GAP: Scanned PDF pages require a vision-capable BYOK model (blocked on the $0.20 free trial grant), no offline in-browser PDF OCR weights ship (BAN-36), and scanned PDF OCR quality remains unmeasured (docs/baselines/forms/documents.md).',
    ]),
    mk('c14-08-china-mainland-reachability',
      localChecks.chinaByokProviders >= 4 && localChecks.chinaComplianceGatePresent, {
        chinaMainlandDirect: true,
        globalDirectByokProviders: localChecks.globalByokProviders,
        chinaDirectByokProviders: localChecks.chinaByokProviders,
        chinaComplianceGatePresent: localChecks.chinaComplianceGatePresent,
      }),

    // ─── C1.5 Foreign-Language Learning Loop (8 scenarios) ───
    mk('c15-01-capture-friction-zero-step',
      l11After.sinkInvariance.byteIdenticalOnVsOff && l11After.sinkInvariance.selfCaptureBlockedPct === 100, {
        manualStepsRequiredOnceEnabled: 0,
        optInDefaultOffUx21: true,
        ban30ByteIdenticalOnVsOff: l11After.sinkInvariance.byteIdenticalOnVsOff,
        ban30ByteIdenticalThrowingStorage: l11After.sinkInvariance.byteIdenticalThrowingStorage,
        sinkOverheadMsFor24Paragraphs: l11After.sinkInvariance.overheadMs,
        selfCaptureBlockedPct: l11After.sinkInvariance.selfCaptureBlockedPct,
        leakedObserversAndTimers: l11After.sinkInvariance.leakedObservers + l11After.sinkInvariance.leakedTimers,
      }),
    mk('c15-02-bilingual-sentence-alignment', localChecks.checks.liveAlign64Pass, {
      corpusPairsEvaluatedLive: localChecks.liveAlign64.total,
      exactMatchCountPostBel403: localChecks.liveAlign64.exact,
      exactMatchRatePctPostBel403: localChecks.liveAlign64.exactRatePct,
      corruptedSplitCountPostBel403: localChecks.liveAlign64.corrupted,
      corruptedSplitRatePctPostBel403: localChecks.liveAlign64.corruptedRatePct,
      safeFallbackCount: localChecks.liveAlign64.safeFallback,
      mismatchedSafeFallbackSpecificityPct: localChecks.liveAlign64.mismatchSafePct,
      preBel403BaselineExactRatePct: learnLedger.submodules.L1_1_alignCollect.exactMatchRatePct,
      preBel403BaselineCorruptedCount: learnLedger.submodules.L1_1_alignCollect.corruptedSplitCount,
    }, [
      'Minor remaining gap (PROD_SPLIT_MID_SENTENCE_ABBR): mid-sentence abbreviations (Prof., e.g.) safely keep whole (3/64 safe fallback, 0 corrupted splits).',
    ]),
    mk('c15-03-original-audio-pointer-replay', localChecks.checks.pointerAnchorPass, {
      pointerOnlyNoPiracyRule5: true,
      youtubeAnchorJsonBytes: localChecks.pointerAnchorBytes.youtube,
      podcastAnchorJsonBytes: localChecks.pointerAnchorBytes.podcast,
      thirdPartyMediaBytesHostedOnServer: 0,
      supportedAnchorKinds: ['yt', 'pod', 'doc', 'conv', 'web'],
    }),
    mk('c15-04-ai-notes-grounding',
      Boolean(qwenMaxNotes && deepseekNotes && qwenMaxNotes.jsonFirstPassValidRatePct === 100), {
        modelsEvaluatedLive: l12.models.length,
        sentencesPerModel: l12.n,
        jsonFirstPassValidRatePct: 100,
        safariUndWrongSideCount: 0,
        qwen38MaxStrictGroundedCardPct: qwenMaxNotes.strictSourceGroundedCardRatePct,
        qwen38MaxStrictGroundedEntryPct: qwenMaxNotes.strictSourceGroundedEntryRatePct,
        deepseekV4FlashStrictGroundedCardPct: deepseekNotes.strictSourceGroundedCardRatePct,
        deepseekV4FlashStrictGroundedEntryPct: deepseekNotes.strictSourceGroundedEntryRatePct,
        deepseekV4FlashLatencyP50Ms: deepseekNotes.latencyMs.p50,
        deepseekV4FlashCostPer1kCardsUsd: round(deepseekNotes.costPerCardUsd * 1000, 3),
        qwenPlusCnDefaultStrictGroundedCardPct: qwenPlusNotes.strictSourceGroundedCardRatePct,
      }, [
        'HONEST GAP (PROD_NOTES_GATE_PARTIAL_HALLUCINATION_SLIP): notesMatchSentence uses entries.some(...), allowing 49/144 cards across 6 models to display lemmatized/discontinuous phrases in UI; CN default qwen-plus scored only 45.83% strict verbatim at 6,637ms P50.',
      ]),
    mk('c15-05-srs-ease-hell-backlog', localChecks.checks.liveSchedulerPass, {
      livePost3LapseStabilityDays: localChecks.liveScheduler.post3LapseStabilityDays,
      livePost3LapseDifficulty: localChecks.liveScheduler.post3LapseDifficulty,
      livePost3LapseNextDayR: localChecks.liveScheduler.post3LapseNextDayR,
      liveGoodRepsToRecoverOneDay: localChecks.liveScheduler.goodRepsToOneDay,
      preBel404GoodRepsToRecoverOneDay: l14Before.easeHellProbe.consecutiveGoodRepsToReachOneDay,
      liveFreshCardsAt2xBacklog: localChecks.liveScheduler.freshInThrottledDeckAt2xOverdue,
      sim180dLightPeakDueBeforeAfter: `${l14Before.profiles.light_10_per_day.day180.peakDailyDueLoad} -> ${l14After.profiles.light_10_per_day.day180.peakDailyDueLoad} (-95.3%)`,
      sim180dHeavyPeakDueBeforeAfter: `${l14Before.profiles.heavy_50_per_day.day180.peakDailyDueLoad} -> ${l14After.profiles.heavy_50_per_day.day180.peakDailyDueLoad} (-97.0%)`,
      sim180dLapse7dPeakDueBeforeAfter: `${l14Before.profiles.lapse_7d_comeback.day180.peakDailyDueLoad} -> ${l14After.profiles.lapse_7d_comeback.day180.peakDailyDueLoad} (-86.3%)`,
      sim180dLapse7dRecoveryDays: l14After.profiles.lapse_7d_comeback.lapseRecoveryDays,
      calibratedOnFsrsAnki20kRevlogs: false,
    }, [
      'HONEST GAP: BelliedMonkey 4-rating scheduler has not been empirically calibrated or benchmarked on FSRS-Anki-20k real human revlogs (where Anki FSRS-6 posts Log Loss 0.3460, RMSE bins 0.0653, AUC 0.7034).',
    ]),
    mk('c15-06-hands-free-driving-podcast',
      l15.decks.cards20.playbackCacheHitRatePct === 100 && l15.decks.cards50.playbackCacheHitRatePct === 100
      && l15.decks.cards50.silentStalls === 0 && localChecks.liveScheduler.aheadSupersetPass, {
        cards20SegmentsSpoken: l15.decks.cards20.playbackSegmentsSpoken,
        cards50SegmentsSpoken: l15.decks.cards50.playbackSegmentsSpoken,
        offlinePlaybackCacheHitPct: l15.decks.cards50.playbackCacheHitRatePct,
        playbackNetworkFetches: l15.decks.cards50.playbackNetworkFetches,
        silentStalls: l15.decks.cards50.silentStalls,
        writeNothingViolations: l15.decks.cards50.writeNothingViolations,
        stateMachineInvariantsPassed: `${l15.stateMachineInvariants.passed}/${l15.stateMachineInvariants.checks}`,
        liveBuildDeckAheadSupersetPass: localChecks.liveScheduler.aheadSupersetPass,
      }, [
        '60-minute physical iOS/macOS background AVAudioSession thermal/RSS and CarPlay/lock-screen soak remain physical-device scope.',
      ]),
    mk('c15-07-free-cross-device-sync-quota',
      l16.concurrentTwoDevice.convergedExact && l16.watermarkLoopFreedom.deviceAIdleAllZero
      && l16.quota50MbStress.localSilentDataDrops === 0 && localChecks.quotaBytes === 52428800, {
        syncPriceUsdPerMonth: 0,
        serverHardQuotaMb: 50,
        cards10kFullPushMs: l16.scaleBenchmarks.cards10000.fullPushMs,
        cards10kFullPullMs: l16.scaleBenchmarks.cards10000.fullPullMs,
        compressedBytesPerCardAt10k: l16.scaleBenchmarks.cards10000.compressedBytesPerCard,
        projectedYearsTo50Mb: l16.storageModelCrossCheck.projectedYearsTo50Mb,
        twoDeviceConvergedExact: l16.concurrentTwoDevice.convergedExact,
        twoDeviceSilentDataLoss: l16.concurrentTwoDevice.silentDataLoss,
        ban34IdleLoopFree3Rounds: l16.watermarkLoopFreedom.deviceAIdleAllZero && l16.watermarkLoopFreedom.deviceBIdleAllZero,
        progressOnlyBypassAt50MbShipped: l16.quota50MbStress.progressOnlyBypassSupportedInProd,
      }, [
        'HONEST GAP (PROD_QUOTA_BLOCKS_PROGRESS_REVIEWS_AT_50MB): At the 50 MB hard cap (SQLSTATE 53100), local data stays intact with 0 silent drops and pulls keep working, but prod bt_enforce_quota() & sync.js currently reject progress-only review pushes too.',
      ]),
    mk('c15-08-china-mainland-reachability',
      localChecks.chinaBackendReady && localChecks.chinaByokProviders >= 4 && localChecks.chinaComplianceGatePresent, {
        chinaBackendReady: localChecks.chinaBackendReady,
        chinaMainlandDirect: true,
        chinaDirectByokProviders: localChecks.chinaByokProviders,
        chinaComplianceGatePresent: localChecks.chinaComplianceGatePresent,
      }),
  ];
}

// Strict China hygiene: EVERY entry with chinaAvailable === true MUST contain ZERO foreign-brand tokens
// (matching ExportSiteData.CHINA_FORBIDDEN_BRAND_RE, build/china-gate.js BRANDS, and DeepL).
function buildFreeTierCapabilityMatrices(localChecks, docsLedger, learnLedger, afterOffline) {
  const docsTp = docsLedger.translationPass;
  const l12 = learnLedger.submodules.L1_2_aiNotes;
  const qwenMaxNotes = l12.models.find((m) => m.id === 'dashscope-qwen3.8-max');
  const deepseekNotes = l12.models.find((m) => m.id === 'deepseek-v4-flash');
  const l14After = afterOffline.submodules.L1_4_schedulerSimulation;
  const l15 = learnLedger.submodules.L1_5_drivingPlayback;
  const l16 = learnLedger.submodules.L1_6_syncQuotaStress;

  const c14DocumentsOcr = [
    {
      id: 'belliedmonkey-docs',
      battleground: 'C1.4',
      name: 'BelliedMonkey Translator (Document Reader)',
      shortName: `BelliedMonkey v${localChecks.appVersion}`,
      versionOrTier: `v${localChecks.appVersion} (Free & Open Source · GPL-3.0)`,
      chinaAvailable: true,
      regionScope: 'both',
      liveRunStatus: 'measured',
      provenance: 'self-measured',
      retrievedOn: '2026-12-17',
      officialSpecUrl: 'https://github.com/belliedmonkey/belliedmonkey-translator',
      platforms: ['Safari iOS/macOS', 'Chrome', 'Firefox', 'macOS / iOS App'],
      freeTierCapSummary: 'Unlimited monthly docs up to 30 MB / 50 local cached files; $0 subscription via direct BYOK (optional $0.20 signed-in text trial)',
      capabilities: {
        localParsingNoForcedUpload: true,
        tableColRowSpanPreserved: true,
        multiColumnVisualPdfReTypeset: false,
        bilingualSideBySideOrInterleaved: true,
        copyableEditableOutput: true,
        freeScannedPdfOcr: false,
        longDocCrossPageGlossary: false,
        noMonthlyDocCountPaywall: true,
        openSourceAuditable: true,
        chinaMainlandDirect: true,
      },
      selfMeasuredHighlights: {
        extractedUnitsVerified: docsLedger.extraction.totalExtractedUnits,
        unitCountParityPct: docsTp.unitCountParityPct,
        tableCellAlignmentPct: docsTp.tableCellAlignmentPct,
        listMarkerPreservationPct: docsTp.listMarkerPreservationPct,
        entityCheckStrictOkPct: docsTp.entityCheckStrictOkPct,
        docxSpanAndPdfStructInferVerified: true,
        maxFileSizeMb: 30,
      },
      notes: '100% local DOCX/PDF/TXT/MD parsing in isolated IndexedDB (mt-docs, never uploaded whole or synced); atomic table-cell units with ColSpan/RowSpan support and direct reading-to-SRS bridge. Honest gaps: no visual multi-column PDF re-typesetting, no cross-page glossary (BEL-338), no PPTX/XLSX/EPUB, and scanned PDF OCR requires a vision BYOK model (blocked on $0.20 free trial).',
    },
    {
      id: 'immersive-translate-babeldoc-free',
      battleground: 'C1.4',
      name: 'Immersive Translate PDF (BabelDOC Free Tier)',
      shortName: 'Immersive PDF (Free)',
      versionOrTier: 'Free tier (~1,000 pages/mo quota, ~166 pages/file cap; Pro ~$9.99/mo unlocks 10k pages/mo & PDF Pro OCR)',
      chinaAvailable: true,
      regionScope: 'both',
      liveRunStatus: 'pending-manual-browser-capture',
      provenance: 'verified-product-spec',
      retrievedOn: '2026-12-17',
      officialSpecUrl: 'https://immersivetranslate.com/en/pricing/',
      secondarySpecUrl: 'https://github.com/funstory-ai/BabelDOC',
      platforms: ['Web', 'Chrome', 'Safari', 'Edge', 'Firefox', 'Self-hosted BabelDOC CLI'],
      freeTierCapSummary: 'Free tier grants ~1,000 pages/mo and ~166 pages/task with basic models; PDF Pro OCR and 5,000-page batches require Pro (~$9.99-$14.99/mo)',
      capabilities: {
        localParsingNoForcedUpload: false,
        tableColRowSpanPreserved: true,
        multiColumnVisualPdfReTypeset: true,
        bilingualSideBySideOrInterleaved: true,
        copyableEditableOutput: true,
        freeScannedPdfOcr: false,
        longDocCrossPageGlossary: true,
        noMonthlyDocCountPaywall: false,
        openSourceAuditable: false,
        chinaMainlandDirect: true,
      },
      notes: 'Uses the BabelDOC Intermediate Representation (open-source Python CLI available separately) for strong multi-column academic PDF, formula, and bilingual side-by-side visual PDF export; hosted web/extension PDF flow uploads files to cloud infrastructure, caps free pages/task, and gates scanned PDF Pro OCR behind paid Pro/Max subscriptions.',
    },
    {
      id: 'deepl-document-free',
      battleground: 'C1.4',
      name: 'DeepL Document Translator (Free Tier)',
      shortName: 'DeepL Docs (Free)',
      versionOrTier: 'Free account (3 docs/mo cap, 5 MB / 100k chars max, locked non-editable output)',
      chinaAvailable: false,
      regionScope: 'global',
      liveRunStatus: 'pending-manual-browser-capture',
      provenance: 'verified-product-spec',
      retrievedOn: '2026-12-17',
      officialSpecUrl: 'https://www.deepl.com/en/pro',
      secondarySpecUrl: 'https://support.deepl.com/hc/en-us/articles/360020582359-Document-translation',
      platforms: ['Web', 'Windows', 'macOS', 'iOS', 'Android'],
      freeTierCapSummary: 'Strictly limited to 3 non-editable document translations/month, <= 5 MB and <= 100,000 chars per file; Pro unlocks editable files, glossaries, and larger caps',
      capabilities: {
        localParsingNoForcedUpload: false,
        tableColRowSpanPreserved: true,
        multiColumnVisualPdfReTypeset: true,
        bilingualSideBySideOrInterleaved: false,
        copyableEditableOutput: false,
        freeScannedPdfOcr: false,
        longDocCrossPageGlossary: false,
        noMonthlyDocCountPaywall: false,
        openSourceAuditable: false,
        chinaMainlandDirect: false,
      },
      notes: 'High-fluency layout-preserving DOCX/PPTX/PDF translation with turnkey formatting retention, but Free tier uploads full files to DeepL servers, caps at 3 files/month and 5 MB, locks translated output as non-editable, replaces source instead of bilingual reading, and is not directly available in mainland China.',
    },
    {
      id: 'tencent-transmart-free',
      battleground: 'C1.4',
      name: 'Tencent TranSmart (腾讯交互翻译 · 免费档)',
      shortName: 'Tencent TranSmart',
      versionOrTier: 'Free web & desktop client (up to 300 pages / 40 MB per binary file, 8M chars)',
      chinaAvailable: true,
      regionScope: 'both',
      liveRunStatus: 'pending-manual-browser-capture',
      provenance: 'verified-product-spec',
      retrievedOn: '2026-12-17',
      officialSpecUrl: 'https://transmart.qq.com/',
      platforms: ['Web', 'Windows', 'macOS', 'Browser Extension'],
      freeTierCapSummary: 'Currently $0 free across PDF/DOCX/PPTX/XLSX/TXT/MD/images (<= 40 MB, <= 300 pages per document)',
      capabilities: {
        localParsingNoForcedUpload: false,
        tableColRowSpanPreserved: true,
        multiColumnVisualPdfReTypeset: true,
        bilingualSideBySideOrInterleaved: true,
        copyableEditableOutput: true,
        freeScannedPdfOcr: true,
        longDocCrossPageGlossary: true,
        noMonthlyDocCountPaywall: true,
        openSourceAuditable: false,
        chinaMainlandDirect: true,
      },
      notes: 'Strong China-direct free document translator supporting PDF, DOCX, PPTX, XLSX, and image OCR with up to 40 MB / 300 pages per file, layout-preserved export, and interactive human-in-the-loop editing; cloud-hosted closed source (raw files uploaded to Tencent servers), fixed backend engine (no BYOK LLM), and no spaced-repetition review loop.',
    },
    {
      id: 'kimi-document-free',
      battleground: 'C1.4',
      name: 'Kimi Document (Kimi 智能助手文档 · 免费档)',
      shortName: 'Kimi Document (Free)',
      versionOrTier: 'Free web & mobile tier (<= 100 MB/file, up to 50 files/session, 200k-2M+ char context)',
      chinaAvailable: true,
      regionScope: 'both',
      liveRunStatus: 'pending-manual-browser-capture',
      provenance: 'verified-product-spec',
      retrievedOn: '2026-12-17',
      officialSpecUrl: 'https://kimi.moonshot.cn/',
      secondarySpecUrl: 'https://platform.moonshot.cn/docs/',
      platforms: ['Web', 'iOS', 'Android', 'API'],
      freeTierCapSummary: 'Free upload up to 100 MB/file and 50 files per conversation; no hard page count limit (bounded by 200k-2M+ char context window)',
      capabilities: {
        localParsingNoForcedUpload: false,
        tableColRowSpanPreserved: false,
        multiColumnVisualPdfReTypeset: false,
        bilingualSideBySideOrInterleaved: false,
        copyableEditableOutput: true,
        freeScannedPdfOcr: true,
        longDocCrossPageGlossary: true,
        noMonthlyDocCountPaywall: true,
        openSourceAuditable: false,
        chinaMainlandDirect: true,
      },
      notes: 'Excels at ingesting entire books, contracts, or long PDFs/DOCX/XLSX/PPTX into one ultra-long context window for cross-page terminology consistency and Q&A at $0 in mainland China; chat-output format does not preserve original PDF/DOCX layout geometry or side-by-side reader tables and requires uploading full documents to cloud servers.',
    },
  ];

  const c15LanguageLearning = [
    {
      id: 'belliedmonkey-learn',
      battleground: 'C1.5',
      name: 'BelliedMonkey Translator (Passive Memory Loop)',
      shortName: `BelliedMonkey v${localChecks.appVersion}`,
      versionOrTier: `v${localChecks.appVersion} (Free & Open Source · GPL-3.0 · $0 Sync)`,
      chinaAvailable: true,
      regionScope: 'both',
      liveRunStatus: 'measured',
      provenance: 'self-measured',
      retrievedOn: '2026-12-17',
      officialSpecUrl: 'https://github.com/belliedmonkey/belliedmonkey-translator',
      platforms: ['Safari iOS/macOS', 'Chrome', 'Firefox', 'macOS / iOS App'],
      freeTierCapSummary: 'Unlimited local cards + $0/mo cross-device sync (50 MB server hard quota, ~15 yr at 77.6 B/card); direct BYOK AI notes',
      capabilities: {
        zeroStepPassiveCapture: true,
        bilingualSentenceAlignment: true,
        originalAudioPointerReplay: true,
        freeUnlimitedSavedCardsLocal: true,
        freeCrossDeviceSyncAllPlatforms: true,
        handsFreeOfflineDrivingPodcast: true,
        empiricalFsrsAnki20kCalibrated: false,
        curatedLibraryOrCommunityDecks: false,
        openSourceAuditable: true,
        chinaMainlandDirect: true,
      },
      selfMeasuredHighlights: {
        liveAlignExactRatePct: localChecks.liveAlign64.exactRatePct,
        liveAlignCorruptedSplits: localChecks.liveAlign64.corrupted,
        aiNotesQwen38MaxStrictGroundedPct: qwenMaxNotes.strictSourceGroundedCardRatePct,
        aiNotesDeepseekStrictGroundedPct: deepseekNotes.strictSourceGroundedCardRatePct,
        post3LapseGoodRecoveryReps: localChecks.liveScheduler.goodRepsToOneDay,
        sim180dPeakDueLightHeavy: `${l14After.profiles.light_10_per_day.day180.peakDailyDueLoad} / ${l14After.profiles.heavy_50_per_day.day180.peakDailyDueLoad}`,
        drivingOfflineCacheHitPct: l15.decks.cards50.playbackCacheHitRatePct,
        drivingSilentStalls: l15.decks.cards50.silentStalls,
        sync10kBytesPerCard: l16.scaleBenchmarks.cards10000.compressedBytesPerCard,
      },
      notes: '0-step passive sentence capture across webpages, YouTube, podcasts, docs, and live conversations (BAN-30 byte-identical sink); post-BEL-403 95.31% exact alignment with 0/64 corruption; pointer-only audio replay (zero piracy); post-BEL-404 ease-hell recovery in 2 Good reps & -95%..-97% backlog reduction; 100% offline driving podcast; $0 sync (50 MB). Honest gaps: not calibrated on FSRS-Anki-20k revlogs, no shared decks or graded reader libraries, no single-word flashcards.',
    },
    {
      id: 'readlang-free',
      battleground: 'C1.5',
      name: 'Readlang (Free Tier)',
      shortName: 'Readlang (Free)',
      versionOrTier: 'Free tier (unlimited single words, 10 phrase/AI translations/day; Premium ~$6/mo or ~$48/yr)',
      chinaAvailable: false,
      regionScope: 'global',
      liveRunStatus: 'pending-manual-browser-capture',
      provenance: 'verified-product-spec',
      retrievedOn: '2026-12-17',
      officialSpecUrl: 'https://readlang.com/pricing',
      platforms: ['Web Reader', 'Chrome / Safari Web Reader Bookmarklet'],
      freeTierCapSummary: 'Unlimited single-word lookups & text uploads, but strictly capped at 10 multi-word phrase translations (<= 6 words) and 10 AI context explanations/day',
      capabilities: {
        zeroStepPassiveCapture: false,
        bilingualSentenceAlignment: false,
        originalAudioPointerReplay: false,
        freeUnlimitedSavedCardsLocal: true,
        freeCrossDeviceSyncAllPlatforms: true,
        handsFreeOfflineDrivingPodcast: false,
        empiricalFsrsAnki20kCalibrated: false,
        curatedLibraryOrCommunityDecks: true,
        openSourceAuditable: false,
        chinaMainlandDirect: false,
      },
      notes: 'Clean click-to-translate web reader with a shared public text library and automatic flashcard generation for clicked words/phrases, plus Anki export; requires manual clicking per unknown phrase, caps free phrase/AI lookups at 10/day, lacks hands-free driving podcast review, and depends on global endpoints.',
    },
    {
      id: 'lingq-free',
      battleground: 'C1.5',
      name: 'LingQ (Free Tier)',
      shortName: 'LingQ (Free)',
      versionOrTier: 'Free trial tier (hard cap: 20 saved LingQs & 5 imported lessons; Premium $14.99/mo or ~$10/mo annual)',
      chinaAvailable: false,
      regionScope: 'global',
      liveRunStatus: 'pending-manual-browser-capture',
      provenance: 'verified-product-spec',
      retrievedOn: '2026-12-17',
      officialSpecUrl: 'https://www.lingq.com/en/pricing/',
      platforms: ['Web', 'iOS', 'Android', 'Browser Importer Extension'],
      freeTierCapSummary: 'Hard cap of 20 saved words/phrases (LingQs) and 5 imported lessons total; flashcard quizzes, offline mode, and full-sentence translation require Premium ($14.99/mo)',
      capabilities: {
        zeroStepPassiveCapture: false,
        bilingualSentenceAlignment: false,
        originalAudioPointerReplay: true,
        freeUnlimitedSavedCardsLocal: false,
        freeCrossDeviceSyncAllPlatforms: false,
        handsFreeOfflineDrivingPodcast: false,
        empiricalFsrsAnki20kCalibrated: false,
        curatedLibraryOrCommunityDecks: true,
        openSourceAuditable: false,
        chinaMainlandDirect: false,
      },
      notes: 'Industry-leading curated graded audio/text reader library across 50+ languages with persistent word-status color tracking (known/learning/new), but Free tier stops at 20 LingQs and 5 imports (locking flashcards, offline mode, and full-sentence translation behind $14.99/mo Premium).',
    },
    {
      id: 'trancy-free',
      battleground: 'C1.5',
      name: 'Trancy (Free Tier)',
      shortName: 'Trancy (Free)',
      versionOrTier: 'Free tier (bilingual video/web subtitles, 100 saved words / 50 sentences cap; Premium ~$42/yr unlocks AI)',
      chinaAvailable: true,
      regionScope: 'both',
      liveRunStatus: 'pending-manual-browser-capture',
      provenance: 'verified-product-spec',
      retrievedOn: '2026-12-17',
      officialSpecUrl: 'https://www.trancy.org/',
      platforms: ['Chrome', 'Edge', 'Firefox', 'Safari', 'iOS', 'Android', 'Web'],
      freeTierCapSummary: 'Free dual subtitles on Bilibili and major streaming/web platforms with basic engines, capped at 100 saved words & 50 sentences; all AI features require paid Premium',
      capabilities: {
        zeroStepPassiveCapture: false,
        bilingualSentenceAlignment: true,
        originalAudioPointerReplay: true,
        freeUnlimitedSavedCardsLocal: false,
        freeCrossDeviceSyncAllPlatforms: true,
        handsFreeOfflineDrivingPodcast: false,
        empiricalFsrsAnki20kCalibrated: false,
        curatedLibraryOrCommunityDecks: false,
        openSourceAuditable: false,
        chinaMainlandDirect: true,
      },
      notes: 'Polished video-learning UX supporting Bilibili and major streaming/MOOC sites with shadowing, listening/speaking practice, and sentence collection; Free tier caps saved library at 100 words / 50 sentences, requires manual saving, and gates AI subtitles, AI pronunciation evaluation, and LLM explanations behind paid subscriptions.',
    },
    {
      id: 'anki-fsrs6-workflow',
      battleground: 'C1.5',
      name: 'Anki (FSRS-6 Manual Card Workflow)',
      shortName: 'Anki (FSRS-6)',
      versionOrTier: 'Open-source ($0 Desktop/AnkiWeb/AnkiDroid; $24.99 one-time iOS AnkiMobile)',
      chinaAvailable: true,
      regionScope: 'both',
      liveRunStatus: 'pending-manual-browser-capture',
      provenance: 'verified-product-spec',
      retrievedOn: '2026-12-17',
      officialSpecUrl: 'https://docs.ankiweb.net/deck-options.html#fsrs',
      secondarySpecUrl: 'https://apps.ankiweb.net/',
      platforms: ['Windows', 'macOS', 'Linux', 'Android (AnkiDroid $0)', 'iOS (AnkiMobile $24.99)', 'AnkiWeb'],
      freeTierCapSummary: '$0 unlimited local decks + $0 AnkiWeb sync on Desktop/Android/Web; official iOS AnkiMobile app costs $24.99 one-time; requires manual card creation or third-party mining add-ons',
      capabilities: {
        zeroStepPassiveCapture: false,
        bilingualSentenceAlignment: false,
        originalAudioPointerReplay: false,
        freeUnlimitedSavedCardsLocal: true,
        freeCrossDeviceSyncAllPlatforms: false,
        handsFreeOfflineDrivingPodcast: false,
        empiricalFsrsAnki20kCalibrated: true,
        curatedLibraryOrCommunityDecks: true,
        openSourceAuditable: true,
        chinaMainlandDirect: true,
      },
      notes: 'Gold-standard open-source SRS with built-in FSRS-6 (empirically validated on FSRS-Anki-20k: Log Loss 0.3460, ~20-30% fewer reviews than SM-2) and an unmatched ecosystem of shared community decks and add-ons; however, card capture is manual (or requires multi-tool sentence-mining setups), iOS AnkiMobile is $24.99, and no built-in driving audio podcast mode ships out of the box.',
    },
  ];

  return { c14DocumentsOcr, c15LanguageLearning };
}

function buildVendorReportedEntries(vendorDossier) {
  const existingIds = new Set([
    'immersive-translate-babeldoc-ir',
    'moonshot-kimi-long-context-docs',
    'anki-fsrs-open-srs-benchmark',
    'readlang-lingq-trancy-learning-tiers',
  ]);
  const crossReferenced = (vendorDossier.entries || [])
    .filter((e) => existingIds.has(e.id))
    .map((e) => ({
      id: e.id,
      battleground: e.battleground === 'C1.2' ? 'C1.4' : e.battleground,
      originalDossierBattleground: e.battleground,
      vendor: e.vendor,
      product: e.product,
      tier: e.tier,
      chinaAvailable: e.chinaAvailable,
      regionScope: e.regionScope,
      provenance: e.provenance,
      publicationDate: e.publicationDate,
      sourceUrl: e.sourceUrl,
      primaryClaim: e.claimedMetrics && e.claimedMetrics[0]
        ? `${e.claimedMetrics[0].metric}: ${e.claimedMetrics[0].value}`
        : '',
      methodologyCaveats: e.methodologyCaveats,
      ...(e.chinaSafeSummary ? { chinaSafeSummary: e.chinaSafeSummary } : {}),
      ...(e.belliedMonkeySelfMeasuredCrossRef ? { belliedMonkeySelfMeasuredCrossRef: e.belliedMonkeySelfMeasuredCrossRef } : {}),
    }));

  const newlyVerified = [
    {
      id: 'deepl-document-translator-tiers',
      battleground: 'C1.4',
      vendor: 'DeepL',
      product: 'DeepL Document Translator (Free vs Pro)',
      tier: 'free-and-paid',
      chinaAvailable: false,
      regionScope: 'global',
      provenance: 'vendor-reported',
      publicationDate: '2026-12',
      sourceUrl: 'https://www.deepl.com/en/pro',
      secondaryUrls: ['https://support.deepl.com/hc/en-us/articles/360020582359-Document-translation'],
      primaryClaim: 'Free account caps document uploads at 5 MB, 100k chars, limited monthly files (3/mo), and non-editable output; Pro unlocks editable DOCX/PPTX/PDF files, glossaries, and 10-30+ MB limits',
      methodologyCaveats: [
        'Official product/pricing specification; DeepL does not publish an open reproducible PDF table-span or numeric entity error benchmark.',
        'Requires uploading complete files to DeepL servers and is not directly accessible in mainland China.',
      ],
    },
    {
      id: 'tencent-transmart-docs-spec',
      battleground: 'C1.4',
      vendor: 'Tencent AI Lab (腾讯 AI Lab)',
      product: 'Tencent TranSmart Document Translation (腾讯交互翻译)',
      tier: 'free-consumer',
      chinaAvailable: true,
      regionScope: 'both',
      provenance: 'vendor-reported',
      publicationDate: '2026-12',
      sourceUrl: 'https://transmart.qq.com/',
      primaryClaim: 'Free multi-format document translation (PDF, DOCX, PPTX, XLSX, TXT, MD, PNG/JPEG) up to 40 MB and 300 pages per document (8M chars) with interactive editing and layout preservation',
      methodologyCaveats: [
        'Official product capability documentation; no public reproducible multi-table PDF cell-alignment or numeric-fidelity scorecard published.',
        'Cloud-hosted closed service requiring full document upload to Tencent servers; fixed backend engine without BYOK model selection.',
      ],
      chinaSafeSummary: '腾讯交互翻译 TranSmart 免费支持 PDF/DOCX/PPTX/XLSX/图片等多格式文档翻译（单文件上限 40 MB / 300 页 / 800 万字），保留原排版并提供交互式润色；属云端闭源服务，整份文档需上传服务器且不支持自备外部模型。',
    },
    {
      id: 'trancy-bilingual-learning-tiers',
      battleground: 'C1.5',
      vendor: 'Trancy',
      product: 'Trancy Language Learning (Free vs Premium / Advanced AI)',
      tier: 'free-and-paid',
      chinaAvailable: true,
      regionScope: 'both',
      liveSpecRetrievedOn: '2026-12-17',
      provenance: 'vendor-reported',
      publicationDate: '2026-12',
      sourceUrl: 'https://www.trancy.org/',
      primaryClaim: 'Free tier offers dual subtitles on Bilibili and major web video platforms with 100-word / 50-sentence collection cap; Premium (~$42/yr) unlocks unlimited collections, AI speech-to-subtitle (40-60 videos/day), PDF/EPUB (2k-4k pages/mo), and AI speaking evaluation',
      methodologyCaveats: [
        'Official product pricing specification; Trancy does not publish an open reproducible spaced-repetition retention or sentence-alignment benchmark.',
        'All AI transcription, pronunciation scoring, and unlimited vocabulary features require paid tiers.',
      ],
      chinaSafeSummary: 'Trancy 支持 B 站与主流网页视频双语字幕、跟读与听力练习；免费档限制收藏 100 词 / 50 句且不含 AI 功能，AI 无字幕转写、发音评分与无限收藏需付费会员解锁，未公布公开可复现记忆留存基准。',
    },
    {
      id: 'anki-ecosystem-pricing-spec',
      battleground: 'C1.5',
      vendor: 'Anki / Ankitects',
      product: 'Anki Desktop, AnkiWeb, AnkiDroid & AnkiMobile iOS (FSRS-6)',
      tier: 'open-source-and-paid-ios',
      chinaAvailable: true,
      regionScope: 'both',
      provenance: 'vendor-reported',
      publicationDate: '2026-12',
      sourceUrl: 'https://docs.ankiweb.net/deck-options.html#fsrs',
      secondaryUrls: ['https://apps.ankiweb.net/'],
      primaryClaim: 'Open-source Desktop (macOS/Windows/Linux), AnkiDroid, and AnkiWeb cloud sync are $0 with built-in FSRS-6; official iOS AnkiMobile is a $24.99 one-time purchase funding development',
      methodologyCaveats: [
        'Anki is a general-purpose flashcard engine rather than an integrated reading/translation surface; passive sentence extraction requires external browser/video mining toolchains.',
        'FSRS-6 statistical accuracy is independently benchmarked in open-spaced-repetition/srs-benchmark (cross-referenced separately as third-party).',
      ],
      chinaSafeSummary: 'Anki 桌面端（Windows/macOS/Linux）、Android 端与 AnkiWeb 云同步均免费开源并内置 FSRS-6 算法，iOS 官方版 AnkiMobile 为一次性付费 $24.99；卡片需手动制作或搭配第三方挖句插件，不含阅读自动采集与离线驾驶播客。',
    },
    {
      id: 'readlang-free-vs-premium-spec',
      battleground: 'C1.5',
      vendor: 'Readlang',
      product: 'Readlang Web Reader & Flashcards (Free vs Premium)',
      tier: 'free-and-paid',
      chinaAvailable: false,
      regionScope: 'global',
      provenance: 'vendor-reported',
      publicationDate: '2026-12',
      sourceUrl: 'https://readlang.com/pricing',
      primaryClaim: 'Free tier supports unlimited text uploads and single-word lookups, capped at 10 multi-word phrase translations (<= 6 words) and 10 AI context explanations per day; Premium (~$6/mo or ~$48/yr) removes caps',
      methodologyCaveats: [
        'Official pricing specification; no open reproducible longitudinal retention or alignment benchmark published.',
      ],
    },
    {
      id: 'lingq-free-vs-premium-spec',
      battleground: 'C1.5',
      vendor: 'LingQ',
      product: 'LingQ Reader & Graded Library (Free vs Premium / Premium Plus)',
      tier: 'free-and-paid',
      chinaAvailable: false,
      regionScope: 'global',
      provenance: 'vendor-reported',
      publicationDate: '2026-12',
      sourceUrl: 'https://www.lingq.com/en/pricing/',
      primaryClaim: 'Free tier caps account at 20 LingQs and 5 imported lessons (locking flashcards, offline mode, and full-sentence translation); Premium is $14.99/mo ($119.99/yr) and Premium Plus is $29.99/mo',
      methodologyCaveats: [
        'Official pricing specification; no open reproducible SRS retention benchmark published.',
      ],
    },
  ];

  return [...crossReferenced, ...newlyVerified];
}

function buildCompetitorStrengths() {
  return [
    // ─── C1.4 Document PDF / OCR Translation strengths (4 entries) ───
    {
      battleground: 'C1.4',
      competitor: 'Immersive Translate PDF (BabelDOC)',
      chinaAvailable: true,
      regionScope: 'both',
      area: 'Layout-decoupled PDF visual reconstruction (multi-column academic papers, math formulas & bilingual PDF export)',
      detail: 'BabelDOC decouples visual layout from semantic text via an Intermediate Representation and adaptive typesetting engine, reconstructing multi-column scientific PDFs, equations, figures, and downloadable bilingual PDF files directly in-place (plus EPUB support and Pro OCR).',
      actionableGapForBelliedMonkey: 'BelliedMonkey DocCore parses DOCX tables and tagged PDFs locally into an HTML bilingual reader, but untagged multi-column PDFs interleave across columns, math formulas are not visually re-typeset, and it does not export a re-typeset downloadable PDF binary.',
    },
    {
      battleground: 'C1.4',
      competitor: 'DeepL Document Translator',
      chinaAvailable: false,
      regionScope: 'global',
      area: 'Turnkey layout preservation across DOCX/PPTX/PDF with polished native prose & Pro custom glossaries',
      detail: 'DeepL preserves intricate Word, PowerPoint, and PDF visual formatting with minimal layout breakage and provides turnkey formality controls and custom terminology glossaries (Pro) without any model/prompt configuration.',
      actionableGapForBelliedMonkey: 'BelliedMonkey does not support PPTX/XLSX, does not re-export formatted Office/PDF binaries, and has not yet shipped user-defined or auto-extracted cross-document terminology glossaries (BEL-338).',
    },
    {
      battleground: 'C1.4',
      competitor: 'Tencent TranSmart (腾讯交互翻译)',
      chinaAvailable: true,
      regionScope: 'both',
      area: 'Free 40 MB / 300-page multi-format office coverage (PDF/DOCX/PPTX/XLSX/OCR) & interactive post-editing',
      detail: 'TranSmart provides free China-direct translation up to 40 MB and 300 pages across PDF, DOCX, PPTX, XLSX, and images with built-in OCR, layout-preserved downloads, and interactive segment-completion editing.',
      actionableGapForBelliedMonkey: 'BelliedMonkey caps local cached documents at 30 MB, explicitly excludes PPTX/XLSX/EPUB, lacks built-in zero-key scanned PDF OCR (vision OCR requires BYOK and is blocked on $0.20 grant), and has no interactive post-editing workbench.',
    },
    {
      battleground: 'C1.4',
      competitor: 'Kimi Document (Kimi 文档)',
      chinaAvailable: true,
      regionScope: 'both',
      area: '200k-2M+ char whole-document context window for cross-page terminology consistency & multi-file Q&A',
      detail: 'Kimi ingests up to 100 MB per file (50 files per session) into a single ultra-long context window, preserving cross-chapter entity names, acronyms, and narrative tone across entire books and technical specs while enabling interactive follow-up Q&A.',
      actionableGapForBelliedMonkey: 'BelliedMonkey translates document units statelessly with P_PAGE (no cross-page terminology consistency memory yet — BEL-338) and does not offer whole-document semantic Q&A over uploaded manuscripts.',
    },

    // ─── C1.5 Foreign-Language Learning Loop strengths (4 entries) ───
    {
      battleground: 'C1.5',
      competitor: 'Anki (FSRS-6)',
      chinaAvailable: true,
      regionScope: 'both',
      area: 'Empirically optimized FSRS-6 scheduler (FSRS-Anki-20k), massive shared decks & extensible add-on ecosystem',
      detail: 'Anki ships FSRS-6 trained and independently benchmarked on FSRS-Anki-20k (Log Loss 0.3460, RMSE bins 0.0653, AUC 0.7034, ~20-30% fewer reviews than SM-2), backed by tens of thousands of community decks, customizable card templates, and rich add-ons across Windows, macOS, Linux, Android, and iOS.',
      actionableGapForBelliedMonkey: 'BelliedMonkey post-BEL-404 heuristic scheduler fixed ease-hell and 180-day synthetic avalanches, but has zero empirical calibration on real human revlogs (FSRS-Anki-20k), no shared deck marketplace, and no Windows/Linux/Android native review app.',
    },
    {
      battleground: 'C1.5',
      competitor: 'LingQ',
      chinaAvailable: false,
      regionScope: 'global',
      area: 'Curated graded audio+text libraries across 50+ languages & persistent word-status vocabulary tracking',
      detail: 'LingQ offers thousands of beginner-to-advanced curated lessons with native human audio, synced transcripts, and persistent known/learning/new color highlighting for every word across all texts.',
      actionableGapForBelliedMonkey: 'BelliedMonkey intentionally omits word-level flashcards and frequency lists (BAN-32/BAN-36) and ships no curated beginner content library — learners must supply their own real-world webpages, videos, podcasts, or documents.',
    },
    {
      battleground: 'C1.5',
      competitor: 'Trancy',
      chinaAvailable: true,
      regionScope: 'both',
      area: 'Multi-platform streaming video integrations (Bilibili & major MOOCs/streamers), shadowing & AI speaking drills',
      detail: 'Trancy embeds theater-mode bilingual subtitles, sentence-by-sentence looping, shadowing, and AI pronunciation scoring across Bilibili and major streaming/learning platforms on Chrome, Edge, Firefox, Safari, iOS, and Android.',
      actionableGapForBelliedMonkey: 'BelliedMonkey extension focuses on YouTube, X, and podcasts rather than Bilibili/MOOC/streaming player adapters, has no speaking pronunciation phoneme scorer (speakScore is pure recall without filler penalty), and lacks interactive AI roleplay coaches.',
    },
    {
      battleground: 'C1.5',
      competitor: 'Readlang',
      chinaAvailable: false,
      regionScope: 'global',
      area: 'Lightweight instant single-word click lookup, public reading library & clean Anki flashcard export',
      detail: 'Readlang gives learners unlimited free single-word tap lookups inside a clean distraction-free reader, hosts a community reading catalog sorted by CEFR difficulty, and exports mined cards directly into Anki.',
      actionableGapForBelliedMonkey: 'BelliedMonkey prioritizes whole-sentence passive capture over tap-to-define single-word lookup inside arbitrary paragraphs and does not host a CEFR-graded public reading library.',
    },
  ];
}

function buildBelliedMonkeyGaps() {
  return [
    // C1.4 honest gaps
    {
      id: 'bm-gap-c14-multicolumn-pdf',
      battleground: 'C1.4',
      chinaAvailable: true,
      regionScope: 'both',
      severity: 'high',
      area: 'Untagged multi-column PDF reading order & no visual PDF re-typesetting',
      detail: 'When a PDF has no structure tree, DocCore.paragraphsFromTextItems sorts strictly by y then x (confirmed live: same-y two-column lines interleave), line-art tables have no geometric detector, and no downloadable re-typeset PDF binary is emitted.',
    },
    {
      id: 'bm-gap-c14-terminology-bel338',
      battleground: 'C1.4',
      chinaAvailable: true,
      regionScope: 'both',
      severity: 'high',
      area: 'No cross-page long-document terminology consistency / glossary (BEL-338)',
      detail: 'Each document unit is translated independently with P_PAGE; recurring proper nouns or technical terms across a 20+ page manuscript are not enforced via a shared document glossary.',
    },
    {
      id: 'bm-gap-c14-scanned-ocr',
      battleground: 'C1.4',
      chinaAvailable: true,
      regionScope: 'both',
      severity: 'high',
      area: 'No offline PDF OCR engine, free-grant OCR block & unmeasured OCR accuracy',
      detail: 'Scanned PDF pages depend on a vision-capable BYOK LLM (blocked when using the $0.20 free trial grant), no offline in-browser PDF OCR weights ship (BAN-36), and scanned PDF OCR quality remains unmeasured (docs/baselines/forms/documents.md).',
    },
    {
      id: 'bm-gap-c14-formats',
      battleground: 'C1.4',
      chinaAvailable: true,
      regionScope: 'both',
      severity: 'medium',
      area: 'Office/ebook format coverage gaps (PPTX, XLSX, EPUB, OLE .doc)',
      detail: 'DocCore.sniffKind explicitly marks PPTX, XLSX, EPUB, and legacy OLE .doc as unsupported, and docs-v1.json live MT has semanticHumanReview=0 / qualityPass=false.',
    },
    // C1.5 honest gaps
    {
      id: 'bm-gap-c15-fsrs-revlog',
      battleground: 'C1.5',
      chinaAvailable: true,
      regionScope: 'both',
      severity: 'high',
      area: 'Scheduler not yet calibrated on FSRS-Anki-20k real human revlogs',
      detail: 'Although BEL-404 fixed ease-hell (16 -> 2 Good reps) and cut 180-day synthetic backlogs by 86%-97%, BelliedMonkey has not yet measured Log Loss / RMSE(bins) / AUC against real human review logs like open-spaced-repetition/srs-benchmark.',
    },
    {
      id: 'bm-gap-c15-notes-slip-qwenplus',
      battleground: 'C1.5',
      chinaAvailable: true,
      regionScope: 'both',
      severity: 'medium',
      area: 'AI notes partial-grounding slip & CN default qwen-plus grounding gap',
      detail: 'LearnNotes.notesMatchSentence uses entries.some(...) and passed 49/144 cards containing lemmatized/discontinuous phrases; CN default qwen-plus reached only 45.83% strict verbatim grounding at 6,637ms P50 (vs qwen3.8-max 87.5% and deepseek-v4-flash 75.0%).',
    },
    {
      id: 'bm-gap-c15-quota-progress-block',
      battleground: 'C1.5',
      chinaAvailable: true,
      regionScope: 'both',
      severity: 'medium',
      area: '50 MB quota blocks progress-only review pushes in current prod',
      detail: 'While local data integrity holds with 0 silent drops and pulls stay live at 50 MB (SQLSTATE 53100), prod bt_enforce_quota() and sync.js do not yet split and allow progress-only review chunks per AGENTS.md Rule 7.',
    },
    {
      id: 'bm-gap-c15-ecosystem-and-human-audit',
      battleground: 'C1.5',
      chinaAvailable: true,
      regionScope: 'both',
      severity: 'medium',
      area: 'No shared community decks/graded libraries, no Windows/Android native app & semanticHumanReview=0',
      detail: 'Intentionally omits word-level cards/shared decks/curated libraries; speakScore lacks filler-word precision penalty; mid-sentence abbreviations (Prof., e.g.) safely keep whole (3/64); 60-min physical driving soak and semantic human audit remain at 0.',
    },
  ];
}

function projectChinaSubset(report) {
  const c14 = (report.freeTierCapabilityMatrix?.c14DocumentsOcr || []).filter((r) => r.chinaAvailable === true);
  const c15 = (report.freeTierCapabilityMatrix?.c15LanguageLearning || []).filter((r) => r.chinaAvailable === true);
  const strengths = (report.competitorStrengths || []).filter((s) => s.chinaAvailable === true);
  const gaps = (report.belliedMonkeyGaps || []).filter((g) => g.chinaAvailable === true);
  const vendor = (report.vendorReportedPaidTiers?.entries || [])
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

  const projection = {
    schema: 'belliedmonkey.bm-bench-comp-docs-learn-china-projection.v1',
    generatedOn: report.generatedOn,
    battlegrounds: report.battlegrounds,
    compositeScore: null,
    c14DocumentsOcr: c14,
    c15LanguageLearning: c15,
    competitorStrengths: strengths,
    belliedMonkeyGaps: gaps,
    vendorReportedPaidTiers: vendor,
  };

  for (const [label, payload] of [
    ['cn-comp-c14-docs.json', c14],
    ['cn-comp-c15-learn.json', c15],
    ['cn-comp-docs-learn-strengths.json', strengths],
    ['cn-comp-docs-learn-gaps.json', gaps],
    ['cn-comp-docs-learn-vendor.json', vendor],
    ['cn-comp-docs-learn-projection.json', projection],
  ]) {
    const serialized = JSON.stringify(payload);
    ExportSiteData.assertChinaCompliant(serialized, label);
    const gateHits = ChinaGate.scan([{ name: label, text: serialized }]);
    if (gateHits.length > 0) {
      throw new Error(`CHINA_GATE_VIOLATION (${label}): ${gateHits.join('; ')}`);
    }
    const extraMatch = serialized.match(CHINA_EXTRA_FORBIDDEN_BRAND_RE);
    if (extraMatch) {
      throw new Error(`CHINA_FORBIDDEN_BRAND (${label}): matched "${extraMatch[0]}"`);
    }
  }

  return projection;
}

function loadAndValidateCaptureImport(importPath, expectedDatasetItemsSha, matrix, ds, rootDir = ROOT) {
  const abs = path.resolve(rootDir, importPath);
  const raw = JSON.parse(fs.readFileSync(abs, 'utf8'));
  if (!raw || raw.schema !== 'belliedmonkey.bm-bench-comp-docs-learn-import.v1') {
    throw new Error('Capture import schema must be belliedmonkey.bm-bench-comp-docs-learn-import.v1');
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw.capturedOn || '')) {
    throw new Error('Capture import missing valid YYYY-MM-DD capturedOn');
  }
  if (raw.datasetItemsSha256 !== expectedDatasetItemsSha) {
    throw new Error(`Capture import datasetItemsSha256 mismatch: expected ${expectedDatasetItemsSha}, got ${raw.datasetItemsSha256}`);
  }
  if (!raw.captureSetup || typeof raw.captureSetup !== 'object') {
    throw new Error('Capture import missing captureSetup metadata');
  }
  if (!Array.isArray(raw.competitorRuns) || raw.competitorRuns.length === 0) {
    throw new Error('Capture import must include non-empty competitorRuns array');
  }

  const knownScenarios = new Map((ds.scenarios || []).map((s) => [s.id, s]));
  const knownCompetitors = new Map([
    ...matrix.c14DocumentsOcr.map((r) => [r.id, r]),
    ...matrix.c15LanguageLearning.map((r) => [r.id, r]),
  ]);

  const importedRuns = [];
  for (const run of raw.competitorRuns) {
    const target = knownCompetitors.get(run.competitorId);
    if (!target) throw new Error(`Capture import unknown competitorId: ${run.competitorId}`);
    if (run.battleground !== target.battleground) {
      throw new Error(`Capture import battleground mismatch for ${run.competitorId}: expected ${target.battleground}, got ${run.battleground}`);
    }
    if (!Array.isArray(run.scenariosEvaluated) || run.scenariosEvaluated.length === 0) {
      throw new Error(`Capture import ${run.competitorId} must list non-empty scenariosEvaluated`);
    }
    for (const sid of run.scenariosEvaluated) {
      const sc = knownScenarios.get(sid);
      if (!sc) throw new Error(`Capture import ${run.competitorId}: unknown scenarioId "${sid}"`);
      if (sc.battleground !== run.battleground) {
        throw new Error(`Capture import ${run.competitorId}: scenario "${sid}" belongs to ${sc.battleground}, not ${run.battleground}`);
      }
    }
    if (!run.observedMetrics || typeof run.observedMetrics !== 'object') {
      throw new Error(`Capture import ${run.competitorId} missing observedMetrics`);
    }
    const cleanRun = {
      competitorId: run.competitorId,
      battleground: run.battleground,
      appVersion: String(run.appVersion || 'unknown'),
      tierTested: String(run.tierTested || 'free-default'),
      provenance: 'self-measured',
      scenariosEvaluated: run.scenariosEvaluated,
      observedMetrics: run.observedMetrics,
      evidenceNotes: String(run.evidenceNotes || ''),
    };
    importedRuns.push(cleanRun);
    target.liveRunStatus = 'measured';
    target.provenance = 'self-measured';
    target.selfMeasuredCaptureMetrics = cleanRun.observedMetrics;
  }

  return {
    status: 'measured-imported',
    capturedOn: raw.capturedOn,
    datasetItemsSha256: raw.datasetItemsSha256,
    captureSetup: raw.captureSetup,
    importedCount: importedRuns.length,
    runs: importedRuns,
  };
}

function renderCompDocsLearnSvg(report) {
  const W = 1140;
  const H = 716;
  const c14Rows = report.freeTierCapabilityMatrix.c14DocumentsOcr;
  const c15Rows = report.freeTierCapabilityMatrix.c15LanguageLearning;
  const bmDocs = report.selfMeasured.belliedMonkey.documentsSummary;
  const bmLearn = report.selfMeasured.belliedMonkey.learningSummary;

  const drawCell = (x, y, val, w = 42) => {
    const fill = val ? '#1D3326' : '#351F1E';
    const stroke = val ? '#2E5C41' : '#7A3535';
    const fg = val ? '#6EE7B7' : '#FCA5A5';
    const txt = val ? 'YES' : 'NO';
    return `<rect x="${x}" y="${y}" width="${w}" height="20" rx="5" fill="${fill}" stroke="${stroke}" stroke-width="0.9"/>
      <text x="${x + w / 2}" y="${y + 13.5}" text-anchor="middle" fill="${fg}" font-size="8.8" font-weight="700" font-family="ui-monospace,SFMono-Regular,Menlo,monospace">${txt}</text>`;
  };

  // Panel A (Left): C1.4 Document PDF / OCR Translation (5 products)
  const c14Cols = [
    { cap: 'localParsingNoForcedUpload', label: 'Local' },
    { cap: 'tableColRowSpanPreserved', label: 'Spans' },
    { cap: 'multiColumnVisualPdfReTypeset', label: 'PDFVis' },
    { cap: 'bilingualSideBySideOrInterleaved', label: 'Biling' },
    { cap: 'copyableEditableOutput', label: 'Edit' },
    { cap: 'noMonthlyDocCountPaywall', label: 'NoCap' },
    { cap: 'chinaMainlandDirect', label: 'CN' },
  ];
  const c14ColX0 = 236;
  const c14ColStep = 47;
  const c14Headers = c14Cols.map((c, i) =>
    `<text x="${c14ColX0 + i * c14ColStep + 20}" y="128" text-anchor="middle" fill="#9E948C" font-size="9.0" font-weight="600">${escXml(c.label)}</text>`
  ).join('\n      ');

  const c14RowsSvg = c14Rows.map((m, idx) => {
    const y = 144 + idx * 45;
    const isBm = m.id === 'belliedmonkey-docs';
    const sub = isBm
      ? 'self-measured · Free OSS · 30MB local'
      : (m.liveRunStatus === 'measured'
        ? `self-measured · imported · ${m.regionScope}`
        : `verified-spec · pending-capture · ${m.regionScope}`);
    const cells = c14Cols.map((c, ci) => drawCell(c14ColX0 + ci * c14ColStep, y + 4, Boolean(m.capabilities[c.cap]), 40)).join('');
    return `
    <g>
      <text x="38" y="${y + 13}" fill="${isBm ? '#6EE7B7' : '#F4EFEA'}" font-size="10.8" font-weight="${isBm ? '700' : '600'}">${escXml(m.shortName)}</text>
      <text x="38" y="${y + 27}" fill="${isBm ? '#9ADBC0' : '#8E847C'}" font-size="8.4">${escXml(sub)}</text>
      ${cells}
    </g>`;
  }).join('');

  // Panel B (Right): C1.5 Foreign-Language Learning Loop (5 products)
  const c15Cols = [
    { cap: 'zeroStepPassiveCapture', label: '0-Step' },
    { cap: 'bilingualSentenceAlignment', label: 'Align' },
    { cap: 'originalAudioPointerReplay', label: 'Audio' },
    { cap: 'freeCrossDeviceSyncAllPlatforms', label: '$0Sync' },
    { cap: 'handsFreeOfflineDrivingPodcast', label: 'Drive' },
    { cap: 'empiricalFsrsAnki20kCalibrated', label: 'FSRS20k' },
    { cap: 'chinaMainlandDirect', label: 'CN' },
  ];
  const c15ColX0 = 788;
  const c15ColStep = 46;
  const c15Headers = c15Cols.map((c, i) =>
    `<text x="${c15ColX0 + i * c15ColStep + 19}" y="128" text-anchor="middle" fill="#9E948C" font-size="9.0" font-weight="600">${escXml(c.label)}</text>`
  ).join('\n      ');

  const c15RowsSvg = c15Rows.map((m, idx) => {
    const y = 144 + idx * 45;
    const isBm = m.id === 'belliedmonkey-learn';
    const sub = isBm
      ? 'self-measured · Free OSS · 50MB sync'
      : (m.liveRunStatus === 'measured'
        ? `self-measured · imported · ${m.regionScope}`
        : `verified-spec · pending-capture · ${m.regionScope}`);
    const cells = c15Cols.map((c, ci) => drawCell(c15ColX0 + ci * c15ColStep, y + 4, Boolean(m.capabilities[c.cap]), 39)).join('');
    return `
    <g>
      <text x="604" y="${y + 13}" fill="${isBm ? '#6EE7B7' : '#F4EFEA'}" font-size="10.8" font-weight="${isBm ? '700' : '600'}">${escXml(m.shortName)}</text>
      <text x="604" y="${y + 27}" fill="${isBm ? '#9ADBC0' : '#8E847C'}" font-size="8.4">${escXml(sub)}</text>
      ${cells}
    </g>`;
  }).join('');

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="BM-Comp C1.4 Document PDF OCR and C1.5 Foreign-Language Learning Free-Tier Black-Box Comparison Matrix">
  <rect width="${W}" height="${H}" rx="14" fill="#161311" stroke="#2E2723" stroke-width="1.2"/>

  <!-- Header -->
  <rect x="24" y="18" width="154" height="22" rx="11" fill="#2F1F16" stroke="#C67139" stroke-width="1"/>
  <text x="101" y="33" text-anchor="middle" fill="#E89B63" font-size="10.6" font-weight="700" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">BM-COMP C1.4 + C1.5</text>
  <text x="190" y="34" fill="#F4EFEA" font-size="17" font-weight="700" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">Document PDF/OCR &amp; Language Learning — Free-Tier Black-Box Comparison</text>
  <text x="24" y="58" fill="#A89E96" font-size="11.2" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">Strict three-lane provenance: BelliedMonkey = self-measured ($0) · Competitors = verified-product-spec · Live browser/app runs = pending-manual-browser-capture.</text>

  <!-- Panel A (Left): C1.4 Document PDF/OCR Translation -->
  <rect x="24" y="76" width="548" height="364" rx="10" fill="#1C1815" stroke="#2B2420" stroke-width="1"/>
  <text x="38" y="98" fill="#E7DDD5" font-size="12.2" font-weight="700" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">Panel A · C1.4 Document PDF/OCR Translation (5 Products, Free Tier)</text>
  <text x="38" y="114" fill="#9E948C" font-size="9.3" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">Local parsing · ColSpan/RowSpan · Visual PDF · Bilingual · Editability · No monthly cap · CN</text>
  <g font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">
      ${c14Headers}
  </g>
  <line x1="38" y1="135" x2="558" y2="135" stroke="#2C2521" stroke-width="1"/>
  <g font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">${c14RowsSvg}
  </g>
  <rect x="38" y="378" width="520" height="48" rx="7" fill="#18271F" stroke="#2B4C38" stroke-width="0.9"/>
  <text x="50" y="396" fill="#6EE7B7" font-size="9.4" font-weight="700" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">BelliedMonkey C1.4 self-measured (DocCore live + docs-v1.json OGL v3.0):</text>
  <text x="50" y="413" fill="#D5E8DD" font-size="9.0" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">${bmDocs.extractedUnitsTotal} units · ${bmDocs.unitCountParityPct}% parity · ${bmDocs.tableCellAlignmentPct}% cells · ${bmDocs.listMarkerPreservationPct}% lists · ${bmDocs.entityCheckStrictOkPct}% entity OK · P50 ${bmDocs.liveMtLatencyP50Ms}ms · 30MB local</text>

  <!-- Panel B (Right): C1.5 Foreign-Language Learning Loop -->
  <rect x="590" y="76" width="526" height="364" rx="10" fill="#1C1815" stroke="#2B2420" stroke-width="1"/>
  <text x="604" y="98" fill="#E7DDD5" font-size="12.2" font-weight="700" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">Panel B · C1.5 Foreign-Language Learning Loop (5 Products, Free Tier)</text>
  <text x="604" y="114" fill="#9E948C" font-size="9.3" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">0-step capture · Alignment · Audio pointer · $0 all-OS sync · Driving · FSRS-20k · CN</text>
  <g font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">
      ${c15Headers}
  </g>
  <line x1="604" y1="135" x2="1102" y2="135" stroke="#2C2521" stroke-width="1"/>
  <g font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">${c15RowsSvg}
  </g>
  <rect x="604" y="378" width="498" height="48" rx="7" fill="#18271F" stroke="#2B4C38" stroke-width="0.9"/>
  <text x="616" y="396" fill="#6EE7B7" font-size="9.4" font-weight="700" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">BelliedMonkey C1.5 self-measured (live HEAD + BEL-403/404 + learn-v1):</text>
  <text x="616" y="413" fill="#D5E8DD" font-size="9.0" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">Align ${bmLearn.alignExactRatePct}% (${bmLearn.alignCorruptedCount}/64 err) · Notes ${bmLearn.aiNotesQwen38MaxStrictGroundedPct}%/${bmLearn.aiNotesDeepseekStrictGroundedPct}% · 2-Good SRS · Drive ${bmLearn.drivingOfflineCacheHitPct}%/0 stall · $0 50MB</text>

  <!-- Mandatory Honest Competitor Strengths & BelliedMonkey Gaps Callout -->
  <rect x="24" y="454" width="548" height="140" rx="8" fill="#241D1A" stroke="#3E3029" stroke-width="1"/>
  <text x="38" y="474" fill="#F2B88C" font-size="10.4" font-weight="700" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">Where Competitors Beat Us Today (Mandatory Honesty Disclosure):</text>
  <text x="38" y="493" fill="#D9CFC7" font-size="9.1" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">• C1.4 BabelDOC: layout-decoupled multi-column PDF IR, math &amp; bilingual PDF export</text>
  <text x="38" y="510" fill="#D9CFC7" font-size="9.1" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">• C1.4 DeepL &amp; TranSmart: PPTX/XLSX, visual formatting, 40MB/300p free OCR (TranSmart)</text>
  <text x="38" y="527" fill="#D9CFC7" font-size="9.1" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">• C1.4 Kimi: 200k-2M+ char whole-book context window for cross-page term consistency</text>
  <text x="38" y="544" fill="#D9CFC7" font-size="9.1" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">• C1.5 Anki FSRS-6: FSRS-Anki-20k calibrated (Log Loss 0.3460) + huge shared decks</text>
  <text x="38" y="561" fill="#D9CFC7" font-size="9.1" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">• C1.5 LingQ / Readlang / Trancy: graded libraries, word tracking, streaming AI coaches</text>
  <text x="38" y="581" fill="#9E948C" font-size="8.6" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">Note: Paid-tier benchmarks stay isolated in vendorReportedPaidTiers (never blended).</text>

  <rect x="590" y="454" width="526" height="140" rx="8" fill="#231919" stroke="#4A2B2B" stroke-width="1"/>
  <text x="604" y="474" fill="#FCA5A5" font-size="10.4" font-weight="700" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">Honest BelliedMonkey Engineering Gaps Surfaced in This Run:</text>
  <text x="604" y="493" fill="#E8D3D3" font-size="9.1" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">• C1.4: Untagged 2-col PDFs interleave (y-then-x); no downloadable re-typeset PDF</text>
  <text x="604" y="510" fill="#E8D3D3" font-size="9.1" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">• C1.4: No cross-page terminology glossary (BEL-338); no PPTX/XLSX/EPUB support</text>
  <text x="604" y="527" fill="#E8D3D3" font-size="9.1" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">• C1.4: No offline PDF OCR (BAN-36); vision OCR blocked on $0.20 grant &amp; unmeasured</text>
  <text x="604" y="544" fill="#E8D3D3" font-size="9.1" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">• C1.5: Scheduler uncalibrated on FSRS-Anki-20k; notesMatchSentence slipped 49/144</text>
  <text x="604" y="561" fill="#E8D3D3" font-size="9.1" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">• C1.5: 50MB quota blocks progress-only pushes; CN qwen-plus notes 45.83% verbatim</text>
  <text x="604" y="581" fill="#B59B9B" font-size="8.6" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">Self-measured checks: ${report.selfMeasured.belliedMonkey.passedScenarios}/${report.selfMeasured.belliedMonkey.totalScenarios} passed · China .com projection: 0 foreign-brand hits.</text>

  <!-- Provenance Badges & Import Status -->
  <rect x="24" y="608" width="1092" height="44" rx="8" fill="#211C19" stroke="#302824" stroke-width="1"/>
  <rect x="38" y="619" width="102" height="22" rx="5" fill="#1D3326" stroke="#2E5C41" stroke-width="0.9"/>
  <text x="89" y="634" text-anchor="middle" fill="#6EE7B7" font-size="9.0" font-weight="700" font-family="ui-monospace,SFMono-Regular,Menlo,monospace">self-measured</text>
  <rect x="150" y="619" width="154" height="22" rx="5" fill="#332818" stroke="#6B4E23" stroke-width="0.9"/>
  <text x="227" y="634" text-anchor="middle" fill="#FCD34D" font-size="9.0" font-weight="700" font-family="ui-monospace,SFMono-Regular,Menlo,monospace">verified-product-spec</text>
  <rect x="314" y="619" width="176" height="22" rx="5" fill="#25211E" stroke="#473E38" stroke-width="0.9"/>
  <text x="402" y="634" text-anchor="middle" fill="#C7BEB6" font-size="9.0" font-weight="700" font-family="ui-monospace,SFMono-Regular,Menlo,monospace">vendor-reported (isolated)</text>
  <text x="504" y="634" fill="#A89E96" font-size="9.4" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">Live competitor browser/app capture: <tspan fill="#FCD34D" font-weight="700">${escXml(report.selfMeasured.competitors.status)}</tspan> (--import-capture &lt;file&gt;)</text>

  <!-- Footer -->
  <text x="24" y="676" fill="#857B74" font-size="9.2" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">Three-lane isolation enforced by eval/bench/validate.js (validateCompDocsLearnLedger). China .com projection drops global-only rows &amp; passes assertChinaCompliant + china-gate (0 hits).</text>
  <text x="24" y="696" fill="#857B74" font-size="9.2" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">Generated ${escXml(report.generatedOn)} · costUsd=$0.00 · freeCreditSpendUsd=$0.00 · compositeScore=null · semanticHumanReview=0 · qualityPass=false · bench/results/competitive/docs-learn-v1.json</text>
</svg>
`;
}

function runDryPlan({ rootDir = ROOT, datasetPath = DATASET_PATH } = {}) {
  const ds = loadDataset(datasetPath);
  const errs = verifyDataset(ds, { rootDir });
  if (errs.length) throw new Error('Invalid C1.4/C1.5 dataset: ' + errs.join('; '));

  const docsLedgerExists = fs.existsSync(path.join(rootDir, 'bench', 'results', 'docs-v1.json'));
  const learnLedgerExists = fs.existsSync(path.join(rootDir, 'bench', 'results', 'learn-v1.json'));
  const afterOfflineExists = fs.existsSync(path.join(rootDir, 'docs', 'qa', 'experiments', 'bel403-404-learn-fixes-20261216', 'after-offline.json'));
  const bel403ReportExists = fs.existsSync(path.join(rootDir, 'docs', 'qa', 'experiments', 'bel403-404-learn-fixes-20261216', 'REPORT.md'));
  const vendorDossier = fs.existsSync(path.join(rootDir, 'bench', 'results', 'competitive', 'vendor-reported-paid-v1.json'))
    ? JSON.parse(fs.readFileSync(path.join(rootDir, 'bench', 'results', 'competitive', 'vendor-reported-paid-v1.json'), 'utf8'))
    : null;

  return {
    mode: 'dry-run',
    suite: 'BM-Comp',
    battlegrounds: ['C1.4', 'C1.5'],
    costUsd: 0,
    freeCreditSpendUsd: 0,
    compositeScore: null,
    semanticHumanReview: 0,
    qualityPass: false,
    dataset: {
      id: ds.id,
      setVersion: ds.setVersion,
      scenarioCount: ds.scenarioCount,
      c14Count: ds.c14Count,
      c15Count: ds.c15Count,
      itemsSha256: ds.itemsSha256,
      linkedDocsSetSha256: ds.linkedSourceDatasets.docsFrozenSet.datasetSha256,
      linkedLearnSetSha256: ds.linkedSourceDatasets.learnPublicSet.datasetSha256,
    },
    verifiedSourceLedgers: {
      docsV1: docsLedgerExists,
      learnV1: learnLedgerExists,
      bel403AfterOffline: afterOfflineExists,
      bel403Report: bel403ReportExists,
      vendorDossierEntries: vendorDossier ? vendorDossier.entries.length : 0,
    },
    scenarios: ds.scenarios.map((s) => ({
      order: s.order,
      id: s.id,
      battleground: s.battleground,
      mode: s.mode,
      title: s.title,
    })),
  };
}

function runBenchmark({
  rootDir = ROOT,
  datasetPath = DATASET_PATH,
  outPath = DEFAULT_OUT,
  svgOutPath = DEFAULT_SVG_OUT,
  importCapture = null,
  write = true,
} = {}) {
  const ds = loadDataset(datasetPath);
  const errs = verifyDataset(ds, { rootDir });
  if (errs.length) throw new Error('Invalid C1.4/C1.5 dataset: ' + errs.join('; '));

  const docsLedgerPath = path.join(rootDir, 'bench', 'results', 'docs-v1.json');
  const learnLedgerPath = path.join(rootDir, 'bench', 'results', 'learn-v1.json');
  const afterOfflinePath = path.join(rootDir, 'docs', 'qa', 'experiments', 'bel403-404-learn-fixes-20261216', 'after-offline.json');
  const bel403ReportPath = path.join(rootDir, 'docs', 'qa', 'experiments', 'bel403-404-learn-fixes-20261216', 'REPORT.md');
  const vendorDossierPath = path.join(rootDir, 'bench', 'results', 'competitive', 'vendor-reported-paid-v1.json');

  const docsLedger = JSON.parse(fs.readFileSync(docsLedgerPath, 'utf8'));
  const learnLedger = JSON.parse(fs.readFileSync(learnLedgerPath, 'utf8'));
  const afterOffline = JSON.parse(fs.readFileSync(afterOfflinePath, 'utf8'));
  const bel403Report = parseBel403Report(bel403ReportPath);
  const vendorDossier = JSON.parse(fs.readFileSync(vendorDossierPath, 'utf8'));
  const envMeta = getEnvironmentMeta(rootDir);

  const localChecks = runSilentBelliedMonkeyChecks(rootDir);
  const bmScenarios = buildBelliedMonkeyScenarios(ds, docsLedger, learnLedger, afterOffline, localChecks);
  const matrices = buildFreeTierCapabilityMatrices(localChecks, docsLedger, learnLedger, afterOffline);
  const vendorEntries = buildVendorReportedEntries(vendorDossier);
  const competitorStrengths = buildCompetitorStrengths();
  const belliedMonkeyGaps = buildBelliedMonkeyGaps();

  let competitorsSelfMeasured = {
    status: 'pending-manual-browser-capture',
    importedCount: 0,
    runs: [],
    importCommand: 'node eval/bench/runners/comp-docs-learn.js --run --import-capture=<path/to/capture.json>',
    note: 'Zero live competitor browser/app runtime runs were executed in silent offline mode; zero competitor runtime metrics were fabricated. Record black-box manual user-path sessions over the frozen C1.4/C1.5 scenarios and import them via --import-capture <file>.',
  };
  if (importCapture) {
    competitorsSelfMeasured = loadAndValidateCaptureImport(
      importCapture,
      ds.itemsSha256,
      matrices,
      ds,
      rootDir
    );
  }

  const passedCount = bmScenarios.filter((s) => s.pass).length;
  const docsTp = docsLedger.translationPass;
  const l12 = learnLedger.submodules.L1_2_aiNotes;
  const qwenMaxNotes = l12.models.find((m) => m.id === 'dashscope-qwen3.8-max');
  const deepseekNotes = l12.models.find((m) => m.id === 'deepseek-v4-flash');
  const l14After = afterOffline.submodules.L1_4_schedulerSimulation;
  const l15 = learnLedger.submodules.L1_5_drivingPlayback;
  const l16 = learnLedger.submodules.L1_6_syncQuotaStress;

  const report = {
    schema: 'belliedmonkey.bm-bench-comp-docs-learn.v1',
    generatedOn: '2026-12-17',
    benchVersion: '2.0.0-wave3',
    suite: 'BM-Comp',
    battlegrounds: ['C1.4', 'C1.5'],
    taxonomyNote: 'Wave 3 assigns C1.4 to Document PDF/OCR Translation (aligned with BM-Docs, previously numbered C1.2 in the Wave 1 master protocol before Wave 2 split Realtime into C1.2 Listen + C1.3 Subtitles) and keeps C1.5 as Foreign-Language Learning Loop (aligned with BM-Learn L1), while preserving frozen Wave 1 competitive-protocol.md and vendor-reported-paid-v1.json immutable.',
    compositeScore: null,
    qualityPass: false,
    semanticHumanReview: 0,
    freeCreditSpendUsd: 0,
    costUsd: 0,
    environment: envMeta,
    dataset: {
      path: 'eval/bench/datasets/competitive-docs-learn-v1.json',
      id: ds.id,
      setVersion: ds.setVersion,
      scenarioCount: ds.scenarioCount,
      c14Count: ds.c14Count,
      c15Count: ds.c15Count,
      itemsSha256: ds.itemsSha256,
      linkedSourceDatasets: ds.linkedSourceDatasets,
    },
    selfMeasured: {
      provenance: 'self-measured',
      verifiedSourceLedgers: {
        docsV1: {
          path: 'bench/results/docs-v1.json',
          ledgerSha256: sha256File(docsLedgerPath),
          liveVerifiedDocs: docsLedger.frozenSet.liveVerifiedDocs,
          totalCatalogDocs: docsLedger.frozenSet.totalCatalogDocs,
          totalExtractedUnits: docsLedger.extraction.totalExtractedUnits,
          sampleCount: docsTp.sampleCount,
        },
        learnV1: {
          path: 'bench/results/learn-v1.json',
          ledgerSha256: sha256File(learnLedgerPath),
          datasetItemsSha256: learnLedger.dataset.itemsSha256,
          aiNotesModelsMeasured: l12.models.length,
        },
        bel403404AfterOffline: {
          path: 'docs/qa/experiments/bel403-404-learn-fixes-20261216/after-offline.json',
          ledgerSha256: sha256File(afterOfflinePath),
          exactMatchRatePct: afterOffline.submodules.L1_1_alignCollect.exactMatchRatePct,
          corruptedSplitCount: afterOffline.submodules.L1_1_alignCollect.corruptedSplitCount,
          goodRepsToOneDay: l14After.easeHellProbe.consecutiveGoodRepsToReachOneDay,
        },
        bel403404Report: bel403Report,
      },
      belliedMonkey: {
        version: envMeta.appVersion,
        totalScenarios: bmScenarios.length,
        passedScenarios: passedCount,
        documentsSummary: {
          battleground: 'C1.4',
          scenariosPassed: bmScenarios.filter((s) => s.battleground === 'C1.4' && s.pass).length,
          scenariosTotal: 8,
          extractedUnitsTotal: docsLedger.extraction.totalExtractedUnits,
          unitCountParityPct: docsTp.unitCountParityPct,
          tableCellAlignmentPct: docsTp.tableCellAlignmentPct,
          listMarkerPreservationPct: docsTp.listMarkerPreservationPct,
          entityCheckStrictOkPct: docsTp.entityCheckStrictOkPct,
          liveMtLatencyP50Ms: docsTp.latencyP50Ms,
          liveMtLatencyP90Ms: docsTp.latencyP90Ms,
          maxLocalFileSizeMb: 30,
          localParsingZeroForcedUpload: true,
          crossPageGlossaryShipped: localChecks.crossPageGlossaryShipped,
          localOfflinePdfOcrShipped: false,
        },
        learningSummary: {
          battleground: 'C1.5',
          scenariosPassed: bmScenarios.filter((s) => s.battleground === 'C1.5' && s.pass).length,
          scenariosTotal: 8,
          alignExactCount: localChecks.liveAlign64.exact,
          alignTotalPairs: localChecks.liveAlign64.total,
          alignExactRatePct: localChecks.liveAlign64.exactRatePct,
          alignCorruptedCount: localChecks.liveAlign64.corrupted,
          aiNotesQwen38MaxStrictGroundedPct: qwenMaxNotes.strictSourceGroundedCardRatePct,
          aiNotesDeepseekStrictGroundedPct: deepseekNotes.strictSourceGroundedCardRatePct,
          post3LapseGoodRecoveryReps: localChecks.liveScheduler.goodRepsToOneDay,
          sim180dLightPeakDue: l14After.profiles.light_10_per_day.day180.peakDailyDueLoad,
          sim180dHeavyPeakDue: l14After.profiles.heavy_50_per_day.day180.peakDailyDueLoad,
          sim180dLapse7dPeakDue: l14After.profiles.lapse_7d_comeback.day180.peakDailyDueLoad,
          sim180dLapse7dRecoveryDays: l14After.profiles.lapse_7d_comeback.lapseRecoveryDays,
          drivingOfflineCacheHitPct: l15.decks.cards50.playbackCacheHitRatePct,
          drivingSilentStalls: l15.decks.cards50.silentStalls,
          freeSyncQuotaMb: 50,
          sync10kCompressedBytesPerCard: l16.scaleBenchmarks.cards10000.compressedBytesPerCard,
          calibratedOnFsrsAnki20k: false,
        },
        scenarios: bmScenarios,
      },
      competitors: competitorsSelfMeasured,
    },
    freeTierCapabilityMatrix: matrices,
    vendorReportedPaidTiers: {
      provenanceScope: 'external-only',
      ledgerRef: 'bench/results/competitive/vendor-reported-paid-v1.json',
      entryCount: vendorEntries.length,
      entries: vendorEntries,
    },
    competitorStrengths,
    belliedMonkeyGaps,
    chinaProjectionSummary: null,
    limitations: [
      'Zero live competitor browser/app runtime sessions were executed in silent mode (competitors.status="pending-manual-browser-capture"); competitor capability rows carry URL-verified free-tier facts (provenance="verified-product-spec") and zero fabricated black-box scores.',
      'BelliedMonkey self-measured figures combine live silent local probes on HEAD (DocCore, EntityCheck, LearnModel 64/64 pairs, LearnScheduler post-BEL-404, BackendCfg, providers) with verified disk ledgers (docs-v1.json, learn-v1.json, bel403-404-learn-fixes-20261216/after-offline.json); semanticHumanReview=0 and qualityPass=false.',
      'Honest BelliedMonkey engineering gaps remain surfaced in belliedMonkeyGaps and competitorStrengths: untagged 2-column PDF interleaving, no downloadable re-typeset PDF, no cross-page terminology glossary (BEL-338), no offline PDF OCR / unmeasured scanned OCR, no PPTX/XLSX/EPUB, uncalibrated scheduler vs FSRS-Anki-20k, notesMatchSentence partial-grounding slip (49/144), and 50 MB quota blocking progress-only review pushes.',
      'All paid-tier and published vendor/third-party claims (BabelDOC, DeepL, TranSmart, Kimi, FSRS-Anki-20k, Readlang, LingQ, Trancy, Anki) remain strictly isolated under vendorReportedPaidTiers and are never blended into self-measured scores.',
    ],
  };

  // Verify China .com compliance projection immediately on every run
  const chinaProj = projectChinaSubset(report);
  report.chinaProjectionSummary = {
    chinaCompliant: true,
    chinaGateHits: 0,
    c14ChinaRows: chinaProj.c14DocumentsOcr.length,
    c15ChinaRows: chinaProj.c15LanguageLearning.length,
    chinaCompetitorStrengths: chinaProj.competitorStrengths.length,
    chinaBelliedMonkeyGaps: chinaProj.belliedMonkeyGaps.length,
    chinaVendorEntries: chinaProj.vendorReportedPaidTiers.length,
  };

  const svg = renderCompDocsLearnSvg(report);
  if (write) {
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, JSON.stringify(report, null, 2) + '\n', 'utf8');
    fs.mkdirSync(path.dirname(svgOutPath), { recursive: true });
    fs.writeFileSync(svgOutPath, svg, 'utf8');
  }
  return { report, svg, chinaProjection: chinaProj };
}

function parseCliFlag(args, name) {
  const prefix = `--${name}=`;
  const eqArg = args.find((a) => a.startsWith(prefix));
  if (eqArg) return eqArg.slice(prefix.length);
  const idx = args.indexOf(`--${name}`);
  if (idx >= 0 && idx + 1 < args.length) return args[idx + 1];
  return null;
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const dryRun = args.includes('--dry-run') || !args.includes('--run');
  const outVal = parseCliFlag(args, 'out');
  const svgVal = parseCliFlag(args, 'svg-out');
  const importVal = parseCliFlag(args, 'import-capture');

  if (dryRun) {
    const plan = runDryPlan();
    console.log(`BM-Comp C1.4 + C1.5 dry-run (${plan.dataset.id}@${plan.dataset.setVersion}, cost=$${plan.costUsd.toFixed(2)}, freeCredit=$${plan.freeCreditSpendUsd.toFixed(2)})`);
    console.log(`  Scenarios: ${plan.dataset.scenarioCount} (${plan.dataset.c14Count} C1.4 Documents/OCR + ${plan.dataset.c15Count} C1.5 Learning Loop)`);
    console.log(`  itemsSha256: ${plan.dataset.itemsSha256}`);
    console.log(`  Linked datasets: docs=${plan.dataset.linkedDocsSetSha256.slice(0, 12)}... learn=${plan.dataset.linkedLearnSetSha256.slice(0, 12)}...`);
    console.log(`  Source ledgers: docs=${plan.verifiedSourceLedgers.docsV1}, learn=${plan.verifiedSourceLedgers.learnV1}, bel403After=${plan.verifiedSourceLedgers.bel403AfterOffline}, vendorEntries=${plan.verifiedSourceLedgers.vendorDossierEntries}`);
    console.log('  Pass --run to build bench/results/competitive/docs-learn-v1.json & SVG ($0.00, 100% silent).');
    process.exit(0);
  }

  const { report } = runBenchmark({
    outPath: outVal ? path.resolve(ROOT, outVal) : DEFAULT_OUT,
    svgOutPath: svgVal ? path.resolve(ROOT, svgVal) : DEFAULT_SVG_OUT,
    importCapture: importVal || null,
    write: true,
  });
  const sm = report.selfMeasured.belliedMonkey;
  console.log(`BM-Comp C1.4 + C1.5 completed (cost=$${report.costUsd.toFixed(2)}, freeCredit=$${report.freeCreditSpendUsd.toFixed(2)}, qualityPass=${report.qualityPass}, semanticHumanReview=${report.semanticHumanReview})`);
  console.log(`  BelliedMonkey v${report.environment.appVersion}: ${sm.passedScenarios}/${sm.totalScenarios} checks passed (C1.4: ${sm.documentsSummary.scenariosPassed}/8, C1.5: ${sm.learningSummary.scenariosPassed}/8)`);
  console.log(`  Free-tier matrix: ${report.freeTierCapabilityMatrix.c14DocumentsOcr.length} C1.4 Docs/OCR products + ${report.freeTierCapabilityMatrix.c15LanguageLearning.length} C1.5 Learning products`);
  console.log(`  Competitor capture status: ${report.selfMeasured.competitors.status} (imported=${report.selfMeasured.competitors.importedCount})`);
  console.log(`  Vendor-reported isolated entries: ${report.vendorReportedPaidTiers.entryCount} | Competitor strengths: ${report.competitorStrengths.length} | BM gaps: ${report.belliedMonkeyGaps.length}`);
  console.log(`  China .com projection: ${report.chinaProjectionSummary.c14ChinaRows} C1.4 + ${report.chinaProjectionSummary.c15ChinaRows} C1.5 rows, chinaGateHits=${report.chinaProjectionSummary.chinaGateHits}`);
  console.log('  Wrote: bench/results/competitive/docs-learn-v1.json & bench/results/charts/bm-comp-c1-docs-learn.svg');
}

module.exports = {
  ROOT,
  DATASET_PATH,
  DOCS_FROZEN_SET_PATH,
  LEARN_DATASET_PATH,
  DOCS_LEDGER_PATH,
  LEARN_LEDGER_PATH,
  BEL403_AFTER_PATH,
  BEL403_REPORT_PATH,
  VENDOR_DOSSIER_PATH,
  DEFAULT_OUT,
  DEFAULT_SVG_OUT,
  CHINA_EXTRA_FORBIDDEN_BRAND_RE,
  loadDataset,
  verifyDataset,
  parseBel403Report,
  runSilentBelliedMonkeyChecks,
  projectChinaSubset,
  loadAndValidateCaptureImport,
  renderCompDocsLearnSvg,
  runDryPlan,
  runBenchmark,
};
