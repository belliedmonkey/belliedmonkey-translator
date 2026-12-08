'use strict';

// Document extract adapter. Loads the product doc-core / doc-reader in a vm
// and does not import the translation transport.

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const crypto = require('crypto');
const { pathToFileURL } = require('url');

const SKIP_ANCHOR_KEYS = new Set(['source', 'note', 'role', 'notGold']);

function loadDocProduct(productRoot) {
  const root = path.resolve(productRoot);
  const context = {
    console,
    window: {},
    DecompressionStream: globalThis.DecompressionStream,
    Response: globalThis.Response,
    TextDecoder: globalThis.TextDecoder,
    TextEncoder: globalThis.TextEncoder,
    Uint8Array: globalThis.Uint8Array,
  };
  vm.createContext(context);
  for (const rel of ['learn/doc-core.js', 'learn/doc-reader.js']) {
    const abs = path.join(root, 'extension', rel);
    vm.runInContext(fs.readFileSync(abs, 'utf8'), context, { filename: rel });
  }
  if (!context.DocCore || !context.DocReader) {
    throw new Error('doc-product-load');
  }
  return { DocCore: context.DocCore, DocReader: context.DocReader, productRoot: root };
}

function summarizeTables(blocks) {
  const acc = { tables: 0, rows: 0, cells: 0, rowspanSum: 0, nonempty: 0 };
  function addTable(table) {
    acc.tables += 1;
    for (const row of table.rows || []) {
      acc.rows += 1;
      for (const cell of row.cells || []) {
        acc.cells += 1;
        acc.rowspanSum += cell.rowspan || 1;
        if (String(cell.text || '').trim()) acc.nonempty += 1;
        for (const nested of cell.nested || []) addTable(nested);
      }
    }
  }
  for (const block of blocks || []) {
    if (block && block.kind === 'table') addTable(block);
  }
  return acc;
}

function sha256Text(text) {
  return crypto.createHash('sha256').update(String(text), 'utf8').digest('hex');
}

function shapeUnits(units) {
  return (units || []).map((unit) => ({
    id: (unit.cellId || unit.blockId || ('p' + unit.page + 'i' + unit.idx)) + '#' + (unit.sub || 0),
    page: unit.page,
    kind: unit.kind,
    region: unit.region || 'body',
    textSha256: sha256Text(unit.text || ''),
  }));
}

async function extractDocx(product, bytes) {
  const { DocCore, DocReader } = product;
  const raw = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const entries = DocReader.zipEntries(raw);
  const docXml = await DocReader.zipRead(raw, entries, 'word/document.xml');
  if (!docXml) {
    const err = new Error('not_docx');
    err.code = 'not_docx';
    throw err;
  }
  const footerXml = await DocReader.zipRead(raw, entries, 'word/footer4.xml');
  const dec = new TextDecoder('utf-8');
  const bodyBlocks = DocCore.blocksFromDocumentXml(dec.decode(docXml));
  const footerBlocks = footerXml ? DocCore.blocksFromDocumentXml(dec.decode(footerXml)) : [];
  const body = summarizeTables(bodyBlocks);
  const footer = summarizeTables(footerBlocks);
  const opened = await DocReader.openDocx(raw);
  const units = [];
  try {
    for (let n = 1; n <= opened.pages; n++) {
      const page = await opened.textOf(n);
      units.push(...shapeUnits(DocCore.unitsFor(n, page)));
    }
  } finally {
    try { opened.close(); } catch (_) { /* reader close is best-effort */ }
  }
  return {
    format: 'docx',
    structure: {
      tables: body.tables,
      rows: body.rows,
      cells: body.cells,
      rowspanSum: body.rowspanSum,
      nonemptyCells: body.nonempty,
      coveredEmptySlots: body.rowspanSum - body.cells,
      footer4: { tables: footer.tables, rows: footer.rows, cells: footer.cells },
    },
    observations: [],
    units,
  };
}

async function extractPdf(product, bytes) {
  const { DocCore, productRoot } = product;
  const lib = path.join(productRoot, 'extension/vendor/pdfjs/legacy/pdf.min.mjs');
  const worker = path.join(productRoot, 'extension/vendor/pdfjs/legacy/pdf.worker.min.mjs');
  const pdfjs = await import(pathToFileURL(lib).href);
  if (!pdfjs.getDocument) throw new Error('pdfjs-export');
  pdfjs.GlobalWorkerOptions.workerSrc = pathToFileURL(worker).href;
  const task = pdfjs.getDocument({
    data: new Uint8Array(bytes),
    isEvalSupported: false,
    disableFontFace: true,
    useSystemFonts: false,
    verbosity: 0,
  });
  const doc = await task.promise;
  try {
    const gridPages = [];
    const observations = [];
    let structTables = 0;
    const units = [];
    for (let n = 1; n <= doc.numPages; n++) {
      const page = await doc.getPage(n);
      let tree = null;
      try { tree = await page.getStructTree(); } catch (_) { tree = null; }
      let tc = null;
      try { tc = await page.getTextContent({ includeMarkedContent: true }); }
      catch (_) { tc = await page.getTextContent(); }
      const items = tc && tc.items ? tc.items : [];
      let blocks = [];
      try { blocks = DocCore.blocksFromStruct(tree, items, n); } catch (_) { blocks = []; }
      const grid = DocCore.hasGrid(blocks);
      const pageBlocks = grid
        ? blocks
        : DocCore.paragraphsFromTextItems(items.filter((item) => item && typeof item.str === 'string'));
      if (grid) {
        gridPages.push(n);
        structTables += DocCore.gridCounts(blocks).tables;
        const tables = blocks.filter((block) => block && block.kind === 'table');
        observations.push({
          page: n,
          tables: tables.length,
          headerColspans: tables.map((table) => ((table.rows && table.rows[0] && table.rows[0].cells) || []).map((cell) => cell.colspan || 1)),
        });
      }
      units.push(...shapeUnits(DocCore.unitsFor(n, pageBlocks)));
    }
    return {
      format: 'pdf',
      structure: {
        visibleDataTablePages: gridPages,
        gridPages: gridPages.slice(),
        pdfjsPages: doc.numPages,
        structTables,
      },
      observations,
      units,
    };
  } finally {
    try { doc.destroy(); } catch (_) { /* already closed */ }
  }
}

async function extractEntry(product, entry, bytes) {
  if (entry.format === 'docx') return extractDocx(product, bytes);
  if (entry.format === 'pdf') return extractPdf(product, bytes);
  const err = new Error('unsupported-format ' + entry.format);
  err.code = 'unsupported-format';
  throw err;
}

function sameValue(expected, actual) {
  if (Array.isArray(expected)) {
    return Array.isArray(actual) && JSON.stringify(expected) === JSON.stringify(actual);
  }
  return expected === actual;
}

function pageListField(name, expected, actual) {
  const actualList = Array.isArray(actual) ? actual : [];
  const expectedSet = new Set(expected);
  const missing = expected.filter((page) => !actualList.includes(page));
  const extra = actualList.filter((page) => !expectedSet.has(page));
  return {
    name,
    expected,
    actual: Array.isArray(actual) ? actual : null,
    missing,
    extra,
    match: Array.isArray(actual) && missing.length === 0,
  };
}

function compareAnchors(expected, actual) {
  const fields = [];
  function walk(exp, got, prefix) {
    if (!exp || typeof exp !== 'object' || Array.isArray(exp)) return;
    for (const key of Object.keys(exp)) {
      if (SKIP_ANCHOR_KEYS.has(key)) continue;
      const value = exp[key];
      const field = prefix ? prefix + '.' + key : key;
      if (key === 'visibleDataTablePages' && Array.isArray(value)) {
        const actualValue = got && Object.prototype.hasOwnProperty.call(got, key) ? got[key] : null;
        fields.push(pageListField(field, value, actualValue));
      } else if (Array.isArray(value) || value === null || typeof value === 'number' || typeof value === 'string' || typeof value === 'boolean') {
        const actualValue = got && Object.prototype.hasOwnProperty.call(got, key) ? got[key] : null;
        fields.push({
          name: field,
          expected: value,
          actual: actualValue,
          match: sameValue(value, actualValue),
        });
      } else if (value && typeof value === 'object') {
        walk(value, got && got[key], field);
      }
    }
  }
  walk(expected || {}, actual || {}, '');
  return { fields, match: fields.length > 0 && fields.every((field) => field.match) };
}

function summarizeRun(set, extracted) {
  const entries = extracted.map(({ entry, result }) => {
    const compared = compareAnchors(entry.structureAnchors, result.structure);
    return {
      id: entry.id,
      format: entry.format,
      sha256: entry.sha256,
      match: compared.match,
      fields: compared.fields,
      actual: result.structure,
      observations: result.observations || [],
    };
  });
  const docx = entries.filter((entry) => entry.format === 'docx');
  const pdf = entries.filter((entry) => entry.format === 'pdf');
  return {
    setVersion: set.setVersion,
    runClass: 'licensed-input-pipeline',
    officialRun: false,
    qualityPass: false,
    measurement: 'none',
    semanticHumanReview: 0,
    realUserFailureSet: false,
    note: 'Structure observation only. Not a quality pass, not an official run, and not a blended result. DOCX counts are word/document.xml and word/footer4.xml before pagination. PDF visibleDataTablePages matches when every layout-inventory page is a product struct-tree grid page (DocCore.hasGrid). Extra product grid pages are listed on that field as extra; they are not missing inventory pages. pdfjsPages and structTables are observations and are not anchors.',
    match: entries.every((entry) => entry.match),
    docxStructureMatch: docx.length ? docx.every((entry) => entry.match) : null,
    pdfStructureMatch: pdf.length ? pdf.every((entry) => entry.match) : null,
    entries,
  };
}

module.exports = {
  loadDocProduct,
  summarizeTables,
  extractDocx,
  extractPdf,
  extractEntry,
  compareAnchors,
  summarizeRun,
  sha256Text,
};
