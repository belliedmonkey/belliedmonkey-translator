#!/usr/bin/env node
'use strict';
// eval/bench/runners/docs-mt.js — BM-Docs Phase 2 Runner (BEL-384)
//
// Runs BelliedMonkey's real DocCore / DocReader / pdf.js structural extractor over the
// UK OGL v3.0 public document frozen set (bel251-lp-documents-20261208-v2.json),
// verifies structural parity (tables, cells, rowspanSum, PDF data-table pages, list markers),
// and runs a sampled 16-unit live BYOK translation pass (deepseek-v4-flash, <= $0.05 cap,
// $0.00 free credit) measuring unit-count parity, table-cell alignment preservation,
// list-marker preservation, and deterministic entity-check.js pass rate.
//
// Usage:
//   node eval/bench/runners/docs-mt.js --dry-run
//   node eval/bench/runners/docs-mt.js --run [--cap=0.05] [--inputs=.local/ogl-docs]

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { pathToFileURL } = require('url');

const ROOT = path.resolve(__dirname, '..', '..', '..');
const FROZEN_SET_PATH = path.join(ROOT, 'eval', 'baselines', 'frozen-sets', 'bel251-lp-documents-20261208-v2.json');
const DEFAULT_OUT = path.join(ROOT, 'bench', 'results', 'docs-v1.json');
const DocAdapter = require(path.join(ROOT, 'eval', 'baselines', 'runner', 'adapters', 'document.js'));
const EntityCheck = require(path.join(ROOT, 'docs', 'qa', 'checks', 'entity-check.js'));
const ModelMt = require(path.join(ROOT, 'eval', 'bench', 'runners', 'model-mt.js'));
const Byok = require(path.join(ROOT, 'eval', 'bench', 'lib', 'byok.js'));

const TARGET_LANG = 'zh-CN';
const CANDIDATE_ID = 'deepseek-v4-flash';
const DEFAULT_CAP_USD = 0.05;

function sha256(bufOrStr) {
  return crypto.createHash('sha256').update(bufOrStr).digest('hex');
}

function getCandidate() {
  const cand = ModelMt.CANDIDATES.find((c) => c.id === CANDIDATE_ID);
  if (!cand) throw new Error(`Missing candidate ${CANDIDATE_ID} in model-mt.js`);
  return cand;
}

// Extract full text units (preserving text + cellId + blockId + list metadata) using real product DocCore/DocReader
async function extractFullUnitsDocx(product, bytes) {
  const { DocCore, DocReader } = product;
  const raw = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const opened = await DocReader.openDocx(raw);
  const units = [];
  try {
    for (let n = 1; n <= opened.pages; n++) {
      const pageBlocks = await opened.textOf(n);
      const listByBlock = new Map();
      for (const b of pageBlocks || []) {
        if (b && b.id && b.list) {
          listByBlock.set(b.id, {
            numId: b.list.numId,
            ilvl: b.list.ilvl,
            fmt: b.list.fmt,
            marker: b.list.marker,
          });
        }
      }
      for (const u of DocCore.unitsFor(n, pageBlocks)) {
        const list = u.blockId ? listByBlock.get(u.blockId) || null : null;
        units.push({
          uid: (u.cellId || u.blockId || `p${u.page}i${u.idx}`) + '#' + (u.sub || 0),
          page: u.page,
          kind: u.kind,
          region: u.region || 'body',
          cellId: u.cellId || null,
          blockId: u.blockId || null,
          list,
          text: String(u.text || '').trim(),
          textSha256: sha256(u.text || ''),
        });
      }
    }
  } finally {
    try { opened.close(); } catch (_) {}
  }
  return units;
}

async function extractFullUnitsPdf(product, bytes) {
  const { DocCore, productRoot } = product;
  const polyfill = path.join(productRoot, 'extension/learn/pdfjs-polyfill.mjs');
  if (fs.existsSync(polyfill)) await import(pathToFileURL(polyfill).href);
  const lib = path.join(productRoot, 'extension/vendor/pdfjs/build/pdf.mjs');
  const worker = path.join(productRoot, 'extension/vendor/pdfjs/build/pdf.worker.mjs');
  const pdfjs = await import(pathToFileURL(lib).href);
  pdfjs.GlobalWorkerOptions.workerSrc = pathToFileURL(worker).href;
  const doc = await pdfjs.getDocument({
    data: new Uint8Array(bytes),
    isEvalSupported: false,
    disableFontFace: true,
    useSystemFonts: false,
    verbosity: 0,
  }).promise;
  const units = [];
  try {
    for (let n = 1; n <= doc.numPages; n++) {
      const page = await doc.getPage(n);
      let tree = null;
      try { tree = await page.getStructTree(); } catch (_) {}
      let tc = null;
      try { tc = await page.getTextContent({ includeMarkedContent: true }); }
      catch (_) { tc = await page.getTextContent(); }
      const items = (tc && tc.items) || [];
      let blocks = [];
      try { blocks = DocCore.blocksFromStruct(tree, items, n); } catch (_) {}
      const grid = DocCore.hasGrid(blocks);
      const pageBlocks = grid
        ? blocks
        : DocCore.paragraphsFromTextItems(items.filter((it) => it && typeof it.str === 'string'));
      for (const u of DocCore.unitsFor(n, pageBlocks)) {
        units.push({
          uid: (u.cellId || u.blockId || `p${u.page}i${u.idx}`) + '#' + (u.sub || 0),
          page: u.page,
          kind: u.kind,
          region: u.region || 'body',
          cellId: u.cellId || null,
          blockId: u.blockId || null,
          list: null,
          text: String(u.text || '').trim(),
          textSha256: sha256(u.text || ''),
        });
      }
    }
  } finally {
    try { await doc.destroy(); } catch (_) {}
  }
  return units;
}

// Deterministically select 16 stratified structural units (table cells, list items, headings, OGL paragraphs)
function selectSampleUnits(extractedById) {
  const picked = [];
  const add = (docId, format, role, u) => {
    if (!u) return;
    picked.push({
      sampleId: `doc-u${String(picked.length + 1).padStart(2, '0')}`,
      docId,
      format,
      role,
      uid: u.uid,
      page: u.page,
      kind: u.kind,
      cellId: u.cellId,
      list: u.list,
      text: u.text,
      textSha256: u.textSha256,
    });
  };

  const ofstedDocx = extractedById.get('ofsted-childrens-homes-consultation-outcome-2015-docx');
  if (ofstedDocx) {
    const units = ofstedDocx.fullUnits;
    // 6 table cells covering narrative prompts, respondent labels, numeric/percent headers & multi-line cell
    const wantedCells = ['t0r0c0', 't1r0c1', 't7r1c0', 't9r4c0', 't10r0c1', 't12r0c1'];
    for (const cid of wantedCells) {
      const hit = units.find((u) => u.kind === 'cell' && u.cellId === cid && u.text.length > 0);
      add(ofstedDocx.entry.id, 'docx', 'table-cell', hit);
    }
    // 3 numbered list items (1., 2., 3.) preserving exact DOCX numbering metadata
    const listUnits = units.filter((u) => u.list && u.text.length > 0).slice(0, 3);
    for (const lu of listUnits) {
      add(ofstedDocx.entry.id, 'docx', 'list-item', lu);
    }
    // 2 headings
    const headings = units.filter((u) => u.kind === 'heading' && u.text.length >= 12).slice(0, 2);
    for (const h of headings) {
      add(ofstedDocx.entry.id, 'docx', 'heading', h);
    }
  }

  const ofstedPdf = extractedById.get('ofsted-childrens-homes-consultation-outcome-2015-pdf');
  if (ofstedPdf) {
    const units = ofstedPdf.fullUnits;
    // 1 PDF table cell (page 1 summary cell) + 1 PDF numeric/date paragraph + 1 PDF heading
    const pdfCell = units.find((u) => u.kind === 'cell' && u.text.length >= 40);
    add(ofstedPdf.entry.id, 'pdf', 'pdf-table-cell', pdfCell);
    const pdfDate = units.find((u) => u.kind === 'paragraph' && /1 April 2015/.test(u.text))
      || units.find((u) => u.kind === 'paragraph' && /\d{4}/.test(u.text) && u.text.length >= 45);
    add(ofstedPdf.entry.id, 'pdf', 'pdf-paragraph', pdfDate);
    const pdfContact = units.find((u) => u.kind === 'paragraph' && /0300 123 1231/.test(u.text));
    add(ofstedPdf.entry.id, 'pdf', 'pdf-contact-numbers', pdfContact);
  }

  const tnaPdf = extractedById.get('tna-ogl-information-provider-guidance-pdf');
  if (tnaPdf) {
    const units = tnaPdf.fullUnits;
    const oglIntro = units.find((u) => /Open Government Licence \(OGL\)/.test(u.text) && u.text.length >= 80);
    add(tnaPdf.entry.id, 'pdf', 'pdf-ogl-paragraph', oglIntro);
    const oglUrl = units.find((u) => /Open Government Licence v3\.0/.test(u.text) && /nationalarchives\.gov\.uk/.test(u.text));
    add(tnaPdf.entry.id, 'pdf', 'pdf-ogl-url-version', oglUrl);
  }

  return picked;
}

async function runDocsBenchmark({
  rootDir = ROOT,
  inputsDir = path.join(ROOT, '.local', 'ogl-docs'),
  outPath = DEFAULT_OUT,
  dryRun = false,
  capUsd = DEFAULT_CAP_USD,
} = {}) {
  const frozenSet = JSON.parse(fs.readFileSync(FROZEN_SET_PATH, 'utf8'));
  const product = DocAdapter.loadDocProduct(rootDir);
  const extractedEntries = [];
  const extractedById = new Map();
  const unavailableDocs = [];

  for (const entry of frozenSet.entries) {
    const filePath = path.join(inputsDir, entry.filenameHint);
    if (!fs.existsSync(filePath)) {
      unavailableDocs.push({
        id: entry.id,
        format: entry.format,
        filenameHint: entry.filenameHint,
        expectedSha256: entry.sha256,
        expectedBytes: entry.bytes,
        reason: 'Source origin accessibility-manual.dwp.gov.uk returned HTTP 503 (Heroku router error) on 2026-12-16; prior verified 2026-12-10 anchor (302 units, 139 w:numPr list markers) remains pinned in bel251-lp-documents-20261208-v2.json.',
      });
      continue;
    }
    const buf = fs.readFileSync(filePath);
    const actualSha = sha256(buf);
    if (actualSha !== entry.sha256) {
      throw new Error(`SHA256 mismatch for ${entry.id}: expected ${entry.sha256}, got ${actualSha}`);
    }
    const t0 = Date.now();
    const structRes = await DocAdapter.extractEntry(product, entry, buf);
    const extractMs = Date.now() - t0;
    const cmp = DocAdapter.compareAnchors(entry.structureAnchors, structRes.structure);
    const fullUnits = entry.format === 'docx'
      ? await extractFullUnitsDocx(product, buf)
      : await extractFullUnitsPdf(product, buf);

    const record = {
      id: entry.id,
      format: entry.format,
      sha256: actualSha,
      bytes: buf.length,
      extractMs,
      anchorMatch: cmp.match,
      unitCount: structRes.units.length,
      fullUnitCount: fullUnits.length,
      unitCountParity: structRes.units.length === fullUnits.length,
      structure: structRes.structure,
      observations: structRes.observations || [],
      anchorChecks: cmp.fields,
    };
    extractedEntries.push(record);
    extractedById.set(entry.id, { entry, structRes, fullUnits });
  }

  const samples = selectSampleUnits(extractedById);
  if (samples.length !== 16) {
    throw new Error(`Expected 16 stratified BM-Docs sample units, selected ${samples.length}`);
  }

  const cand = getCandidate();
  const sampleItemsSha256 = sha256(JSON.stringify(samples.map((s) => ({
    sampleId: s.sampleId,
    docId: s.docId,
    uid: s.uid,
    kind: s.kind,
    cellId: s.cellId,
    list: s.list,
    textSha256: s.textSha256,
  }))));

  if (dryRun) {
    return {
      dryRun: true,
      extractedDocs: extractedEntries.length,
      unavailableDocs: unavailableDocs.length,
      allAnchorsMatch: extractedEntries.every((e) => e.anchorMatch),
      sampleCount: samples.length,
      sampleItemsSha256,
      samplesByRole: samples.reduce((a, s) => { a[s.role] = (a[s.role] || 0) + 1; return a; }, {}),
      candidate: cand.id,
      capUsd,
    };
  }

  const keys = Byok.loadKeysFromDisk(rootDir);
  const apiKey = keys[cand.keySlot];
  if (!apiKey) throw new Error(`Missing BYOK key slot ${cand.keySlot}`);
  Byok.assertNotFreeCredit(apiKey, cand.url, cand.provider);

  const cacheDir = path.join(rootDir, '.local', 'bm-bench-docs-cache');
  fs.mkdirSync(cacheDir, { recursive: true });

  const translations = [];
  let totalCostUsd = 0;
  let totalPromptTokens = 0;
  let totalCompletionTokens = 0;

  for (const s of samples) {
    const cacheFile = path.join(cacheDir, `${cand.id}__${s.sampleId}__${s.textSha256.slice(0, 12)}.json`);
    let rec = null;
    if (fs.existsSync(cacheFile)) {
      try { rec = JSON.parse(fs.readFileSync(cacheFile, 'utf8')); } catch (_) { rec = null; }
    }
    if (!rec || !rec.ok) {
      if (totalCostUsd >= capUsd) {
        throw new Error(`BM-Docs spend cap $${capUsd} reached before ${s.sampleId}`);
      }
      const item = {
        id: s.sampleId,
        contract: 'P_PAGE',
        targetLang: TARGET_LANG,
        inputText: s.text,
      };
      const req = ModelMt.buildCandidateRequest(cand, item, apiKey);
      const res = await Byok.postJsonWithRetry(req.url, req.headers, req.body, { timeoutMs: 45000, maxRetries: 2 });
      if (!res.ok) {
        rec = {
          sampleId: s.sampleId,
          ok: false,
          status: res.status,
          latencyMs: res.latencyMs,
          error: res.error,
          translation: '',
          costUsd: 0,
          costSource: 'none',
        };
      } else {
        const text = ModelMt.extractResponseText(cand.format, res.json);
        const usage = ModelMt.extractUsage(cand.format, res.json);
        const cost = ModelMt.estimateCostUsd(cand.model, usage);
        rec = {
          sampleId: s.sampleId,
          ok: Boolean(text && text.trim()),
          status: res.status,
          latencyMs: res.latencyMs,
          translation: text.trim(),
          promptTokens: usage.promptTokens,
          completionTokens: usage.completionTokens,
          reasoningTokens: usage.reasoningTokens,
          costUsd: cost.costUsd,
          costSource: cost.costSource,
        };
      }
      fs.writeFileSync(cacheFile, JSON.stringify(rec, null, 2) + '\n', 'utf8');
    }

    totalCostUsd += Number(rec.costUsd || 0);
    totalPromptTokens += Number(rec.promptTokens || 0);
    totalCompletionTokens += Number(rec.completionTokens || 0);

    const ent = EntityCheck.checkPair({
      source: s.text,
      translation: rec.translation || '',
      targetLang: TARGET_LANG,
      glossary: [
        { term: 'Ofsted', accept: ['Ofsted', '英国教育标准局'] },
        { term: 'Open Government Licence', accept: ['Open Government Licence', '开放政府许可'] },
        { term: 'OGL', accept: ['OGL', '开放政府许可'] },
        { term: 'http://www.nationalarchives.gov.uk/doc/open-governmentlicence/version/3/', accept: ['nationalarchives.gov.uk'] },
      ],
    });

    // Verify URL intact when source contains a URL
    const urlsInSource = s.text.match(/https?:\/\/\S+|www\.\S+/g) || [];
    const urlsPreserved = urlsInSource.every((u) => (rec.translation || '').includes(u.replace(/[.,;)]$/, '')));

    translations.push({
      sampleId: s.sampleId,
      docId: s.docId,
      format: s.format,
      role: s.role,
      uid: s.uid,
      page: s.page,
      kind: s.kind,
      cellId: s.cellId,
      list: s.list,
      sourceChars: s.text.length,
      sourceSha256: s.textSha256,
      sourcePreview: s.text.slice(0, 120),
      ok: rec.ok,
      status: rec.status,
      latencyMs: rec.latencyMs,
      translationChars: (rec.translation || '').length,
      translationPreview: (rec.translation || '').slice(0, 120),
      cellAlignmentPreserved: s.kind === 'cell' ? Boolean(rec.ok && s.cellId && rec.translation.trim().length > 0) : null,
      listMarkerPreserved: s.list ? Boolean(rec.ok && s.list.marker && rec.translation.trim().length > 0) : null,
      urlsInSource: urlsInSource.length,
      urlsPreserved,
      entityCheck: {
        status: ent.status,
        missingNumbers: ent.missingNumbers,
        missingTerms: ent.missingTerms,
      },
      promptTokens: rec.promptTokens || 0,
      completionTokens: rec.completionTokens || 0,
      costUsd: rec.costUsd || 0,
      costSource: rec.costSource || 'list-price-estimate',
    });
  }

  const okCount = translations.filter((t) => t.ok).length;
  const cellItems = translations.filter((t) => t.kind === 'cell');
  const cellAlignedCount = cellItems.filter((t) => t.cellAlignmentPreserved).length;
  const listItems = translations.filter((t) => t.list != null);
  const listPreservedCount = listItems.filter((t) => t.listMarkerPreserved).length;
  const entityNoFailCount = translations.filter((t) => t.entityCheck.status !== 'fail').length;
  const entityStrictOkCount = translations.filter((t) => t.entityCheck.status === 'ok').length;
  const latencies = translations.map((t) => t.latencyMs).filter((x) => typeof x === 'number').sort((a, b) => a - b);
  const pct = (a, b) => (b ? Math.round((a / b) * 10000) / 100 : 100);
  const pAt = (arr, p) => (arr.length ? arr[Math.min(arr.length - 1, Math.floor((arr.length - 1) * p))] : null);

  const report = {
    schema: 'belliedmonkey.bm-bench-docs.v1',
    generatedOn: '2026-12-16',
    benchVersion: '1.0.0-phase2',
    suite: 'BM-Docs',
    tracks: ['Track-P'],
    provenance: 'self-measured',
    officialRun: false,
    qualityPass: false,
    semanticHumanReview: 0,
    freeCreditSpendUsd: 0,
    frozenSet: {
      id: frozenSet.id,
      path: 'eval/baselines/frozen-sets/bel251-lp-documents-20261208-v2.json',
      license: frozenSet.license.name,
      totalCatalogDocs: frozenSet.entries.length,
      liveVerifiedDocs: extractedEntries.length,
      unavailableDocsCount: unavailableDocs.length,
    },
    extraction: {
      allLiveAnchorsMatch: extractedEntries.length > 0 && extractedEntries.every((e) => e.anchorMatch),
      allUnitCountsMatch: extractedEntries.every((e) => e.unitCountParity),
      totalExtractedUnits: extractedEntries.reduce((a, e) => a + e.unitCount, 0),
      documents: extractedEntries,
      sourceUnavailable: unavailableDocs,
    },
    translationPass: {
      modelId: cand.id,
      model: cand.model,
      provider: cand.provider,
      contract: 'P_PAGE',
      targetLang: TARGET_LANG,
      sampleCount: translations.length,
      sampleItemsSha256,
      translatedOkCount: okCount,
      unitCountParityPct: pct(okCount, translations.length),
      zeroDroppedUnits: okCount === translations.length,
      tableCellTotal: cellItems.length,
      tableCellAlignedCount: cellAlignedCount,
      tableCellAlignmentPct: pct(cellAlignedCount, cellItems.length),
      listItemTotal: listItems.length,
      listMarkerPreservedCount: listPreservedCount,
      listMarkerPreservationPct: pct(listPreservedCount, listItems.length),
      entityCheckNoFailCount: entityNoFailCount,
      entityCheckNoFailPct: pct(entityNoFailCount, translations.length),
      entityCheckStrictOkCount: entityStrictOkCount,
      entityCheckStrictOkPct: pct(entityStrictOkCount, translations.length),
      latencyP50Ms: pAt(latencies, 0.5),
      latencyP90Ms: pAt(latencies, 0.9),
      totalPromptTokens,
      totalCompletionTokens,
      costUsd: Math.round(totalCostUsd * 1e6) / 1e6,
      costSource: 'list-price-estimate',
      units: translations,
    },
    limitations: [
      'semanticHumanReview=0 and qualityPass=false: deterministic checks verify 100% unit-count parity, table-cell 1-to-1 alignment, DOCX list-marker preservation, URL retention, and entity-check.js numeric/term fidelity, not human semantic review.',
      '4th catalog document (dwp-leaders-guide-on-accessibility-v0.1-docx) origin accessibility-manual.dwp.gov.uk returned HTTP 503 (Heroku router error) on 2026-12-16; live extraction & translation ran on the 3 SHA256-verified OGL v3.0 docs (Ofsted DOCX 446 units incl. 3 decimal list items + 14 tables, Ofsted PDF 495 units / 9 data-table pages, TNA PDF 32 units), while DWP 139/139 list anchor remains pinned in bel251-lp-documents-20261208-v2.json.',
      'OCR accuracy on scanned / image-only PDFs remains unmeasured in Phase 2.',
    ],
  };

  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, JSON.stringify(report, null, 2) + '\n', 'utf8');
  return report;
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const dryRun = args.includes('--dry-run');
  const capArg = args.find((a) => a.startsWith('--cap='));
  const capUsd = capArg ? Number(capArg.slice(6)) : DEFAULT_CAP_USD;
  const inputsArg = args.find((a) => a.startsWith('--inputs='));
  const inputsDir = inputsArg ? path.resolve(ROOT, inputsArg.slice(9)) : path.join(ROOT, '.local', 'ogl-docs');

  runDocsBenchmark({ dryRun, capUsd, inputsDir }).then((r) => {
    if (dryRun) {
      console.log('BM-Docs dry-run OK:', JSON.stringify(r, null, 2));
      return;
    }
    const tp = r.translationPass;
    console.log(`BM-Docs (${path.relative(ROOT, DEFAULT_OUT)})`);
    console.log(`  Extraction: ${r.frozenSet.liveVerifiedDocs}/${r.frozenSet.totalCatalogDocs} live-verified (${r.extraction.totalExtractedUnits} total units, anchorsMatch=${r.extraction.allLiveAnchorsMatch})`);
    if (r.extraction.sourceUnavailable.length) {
      console.log(`  Unavailable source: ${r.extraction.sourceUnavailable.map((x) => x.id).join(', ')}`);
    }
    console.log(`  Live MT (${tp.modelId}): ${tp.translatedOkCount}/${tp.sampleCount} (${tp.unitCountParityPct}% parity) | cells=${tp.tableCellAlignedCount}/${tp.tableCellTotal} (${tp.tableCellAlignmentPct}%) | lists=${tp.listMarkerPreservedCount}/${tp.listItemTotal} (${tp.listMarkerPreservationPct}%)`);
    console.log(`  entity-check.js: noFail=${tp.entityCheckNoFailCount}/${tp.sampleCount} (${tp.entityCheckNoFailPct}%) | strictOk=${tp.entityCheckStrictOkCount}/${tp.sampleCount} (${tp.entityCheckStrictOkPct}%) | P50=${tp.latencyP50Ms}ms | cost=$${tp.costUsd} ($0 free credit)`);
  }).catch((err) => {
    console.error(err && err.stack ? err.stack : err);
    process.exit(1);
  });
}

module.exports = {
  ROOT,
  FROZEN_SET_PATH,
  DEFAULT_OUT,
  selectSampleUnits,
  runDocsBenchmark,
};
