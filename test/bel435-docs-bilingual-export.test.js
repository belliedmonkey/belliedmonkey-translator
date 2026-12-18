// test/bel435-docs-bilingual-export.test.js — BEL-435 TDD suite:
//   1. Pure-local .docx (OOXML ZIP, CRC-32, deflate/stored, XML safety, colspan/rowspan + DocReader round-trip)
//   2. Pure-local .html (self-contained Organic light/dark/print, stacked vs split + wide-table auto-stack, XSS escape)
//   3. Partial-translation Option 1 policy (Rule 4 preserved, zero translate-all, zero silent drop)
//   4. DocStore.listPages(docId) contract (DB_VERSION = 1 unchanged)
//   5. Shared DocView + Variant B DocExportDrawer UI (acquireModalInert, zero aria-modal, cancel/error/retry/k=0)
//   6. Native bridge (file-export-bridge.swift + app/native-file-export.js + sync-app-assets patchPbxprojText)
//   7. All 13 locales completeness + updated doc_privacy wording
'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { describe, test, run, ok, eq, deepEq, loadModule, loadSrc } = require('./harness');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

function loadExporter(extra = {}) {
  return loadModule(['content/learn-model.js', 'learn/doc-core.js', 'learn/doc-reader.js', 'learn/doc-export.js'], Object.assign({
    window: {},
    TextEncoder,
    TextDecoder,
    CompressionStream: typeof CompressionStream !== 'undefined' ? CompressionStream : undefined,
    DecompressionStream: typeof DecompressionStream !== 'undefined' ? DecompressionStream : undefined,
    Response: typeof Response !== 'undefined' ? Response : undefined,
  }, extra));
}

function ieeeCrc32(bytes) {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc ^= bytes[i];
    for (let k = 0; k < 8; k++) crc = (crc & 1) ? (0xedb88320 ^ (crc >>> 1)) : (crc >>> 1);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function parseZipWithCrc(bytes) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let eocd = -1;
  for (let i = b.length - 22; i >= Math.max(0, b.length - 65558); i--) {
    if (view.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  ok(eocd >= 0, 'ZIP EOCD missing');
  const count = view.getUint16(eocd + 10, true);
  const cdOff = view.getUint32(eocd + 16, true);
  const dec = new TextDecoder('utf-8');
  const out = new Map();
  let p = cdOff;
  for (let i = 0; i < count; i++) {
    eq(view.getUint32(p, true), 0x02014b50, 'central directory signature');
    const flags = view.getUint16(p + 8, true);
    const method = view.getUint16(p + 10, true);
    const crc = view.getUint32(p + 16, true);
    const csize = view.getUint32(p + 20, true);
    const usize = view.getUint32(p + 24, true);
    const nlen = view.getUint16(p + 28, true);
    const xlen = view.getUint16(p + 30, true);
    const clen = view.getUint16(p + 32, true);
    const lho = view.getUint32(p + 42, true);
    const name = dec.decode(b.subarray(p + 46, p + 46 + nlen));
    eq(view.getUint32(lho, true), 0x04034b50, `local header signature for ${name}`);
    eq(view.getUint32(lho + 14, true), crc, `local vs central CRC mismatch for ${name}`);
    const lnlen = view.getUint16(lho + 26, true);
    const lxlen = view.getUint16(lho + 28, true);
    const payload = b.subarray(lho + 30 + lnlen + lxlen, lho + 30 + lnlen + lxlen + csize);
    out.set(name, { flags, method, crc, csize, usize, payload });
    p += 46 + nlen + xlen + clen;
  }
  return out;
}

function makeRichPages() {
  const page1Blocks = [
    { kind: 'heading', id: 'p1b0', text: '1. Inspection Overview & <Safety>', heading: true, level: 2, region: 'body' },
    { kind: 'paragraph', id: 'p1b1', text: 'First item with control\x00\x07chars & quotes "ok".', heading: false, region: 'body', list: { numId: 1, ilvl: 0, fmt: 'decimal', marker: '1.' } },
    { kind: 'paragraph', id: 'p1b2', text: 'Nested bullet point.', heading: false, region: 'body', list: { numId: 1, ilvl: 1, fmt: 'bullet', marker: '○' } },
    { kind: 'paragraph', id: 'p1b3', text: 'Quoted policy note for export.', heading: false, quote: true, region: 'body' },
    { kind: 'code', id: 'p1b4', text: 'const x = a < b && c > d;\nconsole.log("<script>");', lang: 'js', region: 'body' },
    {
      kind: 'table', id: 'p1t0', region: 'body',
      rows: [
        {
          cells: [
            { id: 'p1t0r0c0', row: 0, col: 0, colspan: 1, rowspan: 2, header: true, text: 'Category' },
            { id: 'p1t0r0c1', row: 0, col: 1, colspan: 2, rowspan: 1, header: true, text: 'Primary Group' },
            { id: 'p1t0r0c3', row: 0, col: 3, colspan: 2, rowspan: 2, header: true, text: 'Combined Span' },
          ],
        },
        {
          cells: [
            { id: 'p1t0r1c1', row: 1, col: 1, colspan: 1, rowspan: 1, header: true, text: 'Count' },
            { id: 'p1t0r1c2', row: 1, col: 2, colspan: 1, rowspan: 1, header: true, text: 'Share' },
          ],
        },
        {
          cells: [
            { id: 'p1t0r2c0', row: 2, col: 0, colspan: 1, rowspan: 1, header: false, text: 'Good' },
            { id: 'p1t0r2c1', row: 2, col: 1, colspan: 1, rowspan: 1, header: false, text: '371' },
            { id: 'p1t0r2c2', row: 2, col: 2, colspan: 1, rowspan: 1, header: false, text: '90%' },
            { id: 'p1t0r2c3', row: 2, col: 3, colspan: 1, rowspan: 1, header: false, text: '164' },
            { id: 'p1t0r2c4', row: 2, col: 4, colspan: 1, rowspan: 1, header: false, text: '83%' },
          ],
        },
      ],
    },
  ];
  const page1Tr = [
    '1. 督导概览与 <安全>',
    '带控制字符与引号“ok”的第一条。',
    '嵌套项目要点。',
    '用于导出的引用政策说明。',
    '类别',
    '小学组',
    '合并跨行列',
    '数量',
    '占比',
    '良好',
    '371 所',
    '90%',
    '164 所',
    '83%',
  ];
  const page2Blocks = [
    { kind: 'heading', id: 'p2b0', text: '2. Untranslated Appendix', heading: true, level: 2, region: 'body' },
    { kind: 'paragraph', id: 'p2b1', text: 'This second page was never translated yet.', heading: false, region: 'body' },
  ];
  return [
    { n: 1, blocks: page1Blocks, tr: page1Tr, translated: true },
    { n: 2, blocks: page2Blocks, tr: [], translated: false },
  ];
}

// ─── 1. Pure-local .docx generation & round-trip ────────────────────────────

describe('BEL-435 — Pure-local OOXML (.docx) exporter & DocReader round-trip', () => {
  test('generates valid ZIP with IEEE CRC-32, required OOXML parts, escaped XML, and round-trips through DocReader.openDocx()', async () => {
    const ctx = loadExporter();
    const { DocExport, DocReader } = ctx;
    const pages = makeRichPages();
    const res = await DocExport.buildDocx(
      { title: 'Ofsted_Report_2026.pdf', pages: 2 },
      pages,
      { mode: 'bilingual', scope: 'all', totalPages: 2, translatedPages: [1] },
    );

    ok(res && ArrayBuffer.isView(res.bytes) && res.bytes.byteLength > 0, 'returns Uint8Array bytes');
    eq(res.mime, 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
    eq(res.filename, 'Ofsted_Report_2026-bilingual.docx');

    const entries = parseZipWithCrc(res.bytes);
    for (const part of ['[Content_Types].xml', '_rels/.rels', 'word/_rels/document.xml.rels', 'word/styles.xml', 'word/document.xml']) {
      ok(entries.has(part), `missing required OOXML part ${part}`);
    }

    // Verify CRC-32 on every inflated part via DocReader.zipRead
    const drEntries = DocReader.zipEntries(res.bytes);
    const dec = new TextDecoder('utf-8');
    for (const [name, meta] of entries) {
      const raw = await DocReader.zipRead(res.bytes, drEntries, name);
      eq(ieeeCrc32(raw), meta.crc, `CRC-32 mismatch for ${name}`);
      eq(raw.length, meta.usize, `uncompressed size mismatch for ${name}`);
    }

    const docXml = dec.decode(await DocReader.zipRead(res.bytes, drEntries, 'word/document.xml'));
    ok(!/[\x00-\x08\x0B\x0C\x0E-\x1F]/.test(docXml), 'XML 1.0 illegal control chars must be stripped');
    ok(docXml.includes('&lt;Safety&gt;'), 'XML special chars must be escaped');
    ok(docXml.includes('w:gridSpan w:val="2"'), 'colspan emits w:gridSpan');
    ok(docXml.includes('w:vMerge w:val="restart"'), 'rowspan origin emits w:vMerge restart');
    ok(docXml.includes('<w:vMerge/>'), 'rowspan continuation emits <w:vMerge/>');
    ok(docXml.includes('<w:tblHeader/>'), 'header row emits w:tblHeader');
    ok(docXml.includes('w:pBdr'), 'blockquote emits left border');
    ok(docXml.includes('w:ind'), 'list item emits indentation');
    ok(docXml.includes('const x = a &lt; b &amp;&amp; c &gt; d;'), 'code block preserved verbatim');
    // List marker must appear once on source paragraph, NOT duplicated on bilingual translation line
    const markerCount = docXml.split('1. First item').length - 1;
    eq(markerCount, 1, 'source list item includes marker');
    ok(!docXml.includes('1. 带控制字符'), 'bilingual translation line must NOT duplicate list marker');

    // Untranslated page 2 preserves source and explicit untranslated marker
    ok(docXml.includes('This second page was never translated yet.'), 'untranslated page source preserved');
    ok(docXml.includes('[Not translated yet]') || docXml.includes('[尚未翻译]'), 'untranslated marker present');

    // Round-trip back through DocReader.openDocx()!
    const reopened = await DocReader.openDocx(res.bytes);
    eq(reopened.kind, 'docx');
    ok(reopened.pages >= 1);
    const allBlocks = [];
    for (let p = 1; p <= reopened.pages; p++) allBlocks.push(...(await reopened.textOf(p)));
    const tbl = allBlocks.find((b) => b.kind === 'table');
    ok(tbl, 'exported .docx table must round-trip cleanly via DocReader.openDocx()');
    eq(tbl.rows.length, 3, 'round-trip table row count');
    const c00 = tbl.rows[0].cells[0];
    const c01 = tbl.rows[0].cells[1];
    const c03 = tbl.rows[0].cells[2];
    eq(c00.rowspan, 2, 'round-trip rowspan=2 preserved on col 0');
    eq(c01.colspan, 2, 'round-trip colspan=2 preserved on col 1');
    eq(c03.colspan, 2, 'round-trip combined colspan=2 preserved');
    eq(c03.rowspan, 2, 'round-trip combined rowspan=2 preserved');
    ok(c00.text.includes('Category') && c00.text.includes('类别'), 'round-trip cell carries both source and translation');
  });

  test('falls back cleanly to stored ZIP method 0 when CompressionStream is absent', async () => {
    const ctx = loadExporter({ CompressionStream: undefined, Response: undefined });
    const pages = makeRichPages().slice(0, 1);
    const res = await ctx.DocExport.buildDocx({ title: 'Fallback.txt', pages: 1 }, pages, { mode: 'bilingual' });
    const entries = parseZipWithCrc(res.bytes);
    for (const [, meta] of entries) eq(meta.method, 0, 'method 0 stored fallback');
    const reopened = await ctx.DocReader.openDocx(res.bytes);
    ok(reopened.pages >= 1);
  });

  test('tr-only mode still preserves untranslated paragraphs with explicit marker (never silently drops)', async () => {
    const ctx = loadExporter();
    const pages = makeRichPages();
    const res = await ctx.DocExport.buildDocx(
      { title: 'Partial.pdf', pages: 2 },
      pages,
      { mode: 'tr-only', scope: 'all', totalPages: 2, translatedPages: [1] },
    );
    const drEntries = ctx.DocReader.zipEntries(res.bytes);
    const docXml = new TextDecoder('utf-8').decode(await ctx.DocReader.zipRead(res.bytes, drEntries, 'word/document.xml'));
    ok(!docXml.includes('First item with control'), 'translated page source omitted in tr-only');
    ok(docXml.includes('1. 带控制字符'), 'tr-only retains list marker on translated paragraph');
    ok(docXml.includes('This second page was never translated yet.'), 'untranslated paragraph NEVER silently dropped in tr-only');
    ok(docXml.includes('const x = a &lt; b'), 'code block preserved in tr-only');
  });
});

// ─── 2. Pure-local .html generation ─────────────────────────────────────────

describe('BEL-435 — Pure-local offline .html exporter (stacked & split + XSS)', () => {
  test('emits self-contained Organic HTML with light/dark/print CSS, XSS escaping, and stacked vs split modes', () => {
    const ctx = loadExporter();
    const { DocExport } = ctx;
    const pages = makeRichPages();
    const xssTitle = 'Report <script>alert(1)</script>.pdf';

    const stacked = DocExport.buildHtml(
      { title: xssTitle, pages: 2 },
      pages,
      { mode: 'bilingual', htmlLayout: 'stacked', scope: 'all', totalPages: 2, translatedPages: [1] },
    );
    eq(stacked.mime, 'text/html;charset=utf-8');
    ok(stacked.filename.endsWith('-bilingual.html'));
    ok(!/[<>:"/\\|?*]/.test(stacked.filename), `unsafe filename: ${stacked.filename}`);
    ok(stacked.html.includes('<!DOCTYPE html>'));
    ok(stacked.html.includes('#f5ead8') && stacked.html.includes('#2a211c'), 'includes Organic light & warm dark palette');
    ok(stacked.html.includes('@media (prefers-color-scheme: dark)'), 'includes dark media query');
    ok(stacked.html.includes('@media print'), 'includes print media query');
    ok(!/<script\b/i.test(stacked.html), 'ZERO <script> tags allowed in exported HTML');
    ok(!stacked.html.includes('<script>alert(1)</script>'), 'title XSS must be escaped');
    ok(stacked.html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'), 'escaped title text preserved');
    ok(stacked.html.includes('colspan="2"') && stacked.html.includes('rowspan="2"'), 'HTML table preserves colspan & rowspan');
    ok(stacked.html.includes('data-layout="stacked"'));

    const split = DocExport.buildHtml(
      { title: 'Ofsted.pdf', pages: 2 },
      pages,
      { mode: 'bilingual', htmlLayout: 'split', scope: 'translated', totalPages: 2, translatedPages: [1] },
    );
    ok(split.html.includes('data-layout="split"'));
    ok(split.html.includes('grid-template-columns: minmax(0, 1fr) minmax(0, 1fr)'), 'split mode uses 2-col grid for prose');
    ok(split.html.includes('table'), 'table renders cleanly');
    ok(!split.html.includes('This second page was never translated yet.'), 'scope=translated excludes untranslated page 2');
  });

  test('formatPageRanges and makeFilename handle edge cases cleanly', () => {
    const { DocExport } = loadExporter();
    eq(DocExport.formatPageRanges([1, 2, 3]), '1–3');
    eq(DocExport.formatPageRanges([1, 2, 3, 5, 7, 8]), '1–3, 5, 7–8');
    eq(DocExport.formatPageRanges([4]), '4');
    eq(DocExport.formatPageRanges([]), '');
    eq(DocExport.makeFilename('a/b:c*d?e"f<g>h|i.pdf', 'docx'), 'a-b-c-d-e-f-g-h-i-bilingual.docx');
    eq(DocExport.makeFilename('', 'html'), 'document-bilingual.html');
  });
});

// ─── 3. DocStore.listPages contract ─────────────────────────────────────────

describe('BEL-435 — DocStore.listPages(docId) contract (DB_VERSION = 1 unchanged)', () => {
  test('keeps DB_VERSION === 1 and reads pages sorted by n via existing docId index', async () => {
    const pagesData = [
      { k: 'd1\x003', docId: 'd1', n: 3, paras: [{ text: 'p3' }], tr: ['译3'] },
      { k: 'd2\x001', docId: 'd2', n: 1, paras: [{ text: 'other' }], tr: ['他'] },
      { k: 'd1\x001', docId: 'd1', n: 1, paras: [{ text: 'p1' }], tr: ['译1'] },
      { k: 'd1\x002', docId: 'd1', n: 2, paras: [{ text: 'p2' }], tr: [] },
    ];
    let usedIndex = null;
    const fakeDb = {
      transaction() {
        return {
          objectStore(name) {
            eq(name, 'pages');
            return {
              index(idxName) {
                usedIndex = idxName;
                return {
                  getAll(range) {
                    const r = {};
                    setTimeout(() => {
                      r.result = pagesData.filter((x) => x.docId === range.only);
                      if (r.onsuccess) r.onsuccess();
                    }, 0);
                    return r;
                  },
                };
              },
            };
          },
        };
      },
    };
    const ctx = loadModule('learn/doc-store.js', {
      window: {},
      IDBKeyRange: { only: (v) => ({ only: v }) },
      indexedDB: {
        open() {
          const r = {};
          setTimeout(() => { r.result = fakeDb; if (r.onsuccess) r.onsuccess(); }, 0);
          return r;
        },
      },
    });
    eq(ctx.DocStore.DB_VERSION, 1, 'mt-docs DB_VERSION MUST stay 1');
    eq(typeof ctx.DocStore.listPages, 'function', 'DocStore.listPages must be exported');
    const list = await ctx.DocStore.listPages('d1');
    eq(usedIndex, 'docId', 'must query existing docId index');
    deepEq(list.map((x) => x.n), [1, 2, 3], 'sorted ascending by page number');
  });
});

// ─── 4. Shared Variant B Drawer + DocView integration ───────────────────────

function makeMiniDom() {
  const byId = new Map();
  class Node {
    constructor(tag) {
      this.tagName = tag.toUpperCase();
      this.children = [];
      this.parentElement = null;
      this.style = {};
      this.dataset = {};
      this.attrs = {};
      this.listeners = new Map();
      this._id = '';
      this._text = '';
      this.className = '';
      this.hidden = false;
      this.disabled = false;
      this.inert = false;
      this.isConnected = true;
      this.classList = {
        add: (...cs) => {
          const set = new Set(String(this.className || '').split(/\s+/).filter(Boolean));
          cs.forEach((c) => set.add(c));
          this.className = [...set].join(' ');
        },
        remove: (...cs) => {
          const set = new Set(String(this.className || '').split(/\s+/).filter(Boolean));
          cs.forEach((c) => set.delete(c));
          this.className = [...set].join(' ');
        },
        toggle: (c, force) => {
          const has = String(this.className || '').split(/\s+/).includes(c);
          const on = force === undefined ? !has : !!force;
          if (on) this.classList.add(c); else this.classList.remove(c);
          return on;
        },
        contains: (c) => String(this.className || '').split(/\s+/).includes(c),
      };
    }
    get id() { return this._id; }
    set id(v) {
      if (this._id && byId.get(this._id) === this) byId.delete(this._id);
      this._id = String(v || '');
      if (this._id) byId.set(this._id, this);
    }
    get textContent() { return this._text; }
    set textContent(v) {
      this._text = String(v == null ? '' : v);
      if (this._text === '') {
        for (const ch of this.children) { ch.parentElement = null; }
        this.children = [];
      }
    }
    append(...nodes) { for (const n of nodes) this.appendChild(n); }
    appendChild(n) {
      if (typeof n === 'string') { this._text += n; return n; }
      if (n.parentElement) n.parentElement.removeChild(n);
      n.parentElement = this;
      this.children.push(n);
      return n;
    }
    removeChild(n) {
      const i = this.children.indexOf(n);
      if (i >= 0) {
        this.children.splice(i, 1);
        n.parentElement = null;
        const dropIds = (node) => {
          if (node._id && byId.get(node._id) === node) byId.delete(node._id);
          for (const ch of node.children || []) dropIds(ch);
        };
        dropIds(n);
      }
    }
    remove() { if (this.parentElement) this.parentElement.removeChild(this); }
    setAttribute(k, v) { this.attrs[k] = String(v); if (k === 'id') this.id = v; }
    getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; }
    removeAttribute(k) { delete this.attrs[k]; }
    addEventListener(ev, fn) {
      if (!this.listeners.has(ev)) this.listeners.set(ev, []);
      this.listeners.get(ev).push(fn);
    }
    removeEventListener(ev, fn) {
      const list = this.listeners.get(ev);
      if (!list) return;
      const i = list.indexOf(fn);
      if (i >= 0) list.splice(i, 1);
    }
    dispatchEvent(ev) {
      const list = (this.listeners.get(ev.type) || []).slice();
      for (const fn of list) fn(ev);
    }
    click() {
      if (this.disabled) return;
      this.dispatchEvent({ type: 'click', target: this, preventDefault() {}, stopPropagation() {} });
    }
    focus() { doc.activeElement = this; }
    closest(sel) {
      let cur = this;
      while (cur) {
        if (sel === '[hidden]' && cur.hidden) return cur;
        cur = cur.parentElement;
      }
      return null;
    }
    contains(other) {
      let cur = other;
      while (cur) { if (cur === this) return true; cur = cur.parentElement; }
      return false;
    }
    querySelectorAll(sel) {
      const out = [];
      const match = (n) => {
        if (sel.startsWith('#')) return n.id === sel.slice(1);
        if (sel.startsWith('.')) return n.classList.contains(sel.slice(1));
        if (sel.startsWith('[')) {
          const m = /^\[([a-z0-9_-]+)(?:="([^"]*)")?\]$/i.exec(sel);
          if (!m) return false;
          return m[2] === undefined ? (m[1] in n.attrs) : (n.attrs[m[1]] === m[2]);
        }
        return n.tagName === sel.toUpperCase();
      };
      const walk = (node) => {
        for (const c of node.children) {
          if (match(c)) out.push(c);
          walk(c);
        }
      };
      walk(this);
      return out;
    }
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
  }
  const doc = {
    head: new Node('head'),
    body: new Node('body'),
    activeElement: null,
    createElement(tag) { const n = new Node(tag); n.ownerDocument = doc; return n; },
    getElementById(id) { return byId.get(id) || null; },
    addEventListener(ev, fn) { doc.body.addEventListener(ev, fn); },
    removeEventListener(ev, fn) { doc.body.removeEventListener(ev, fn); },
  };
  doc.head.ownerDocument = doc;
  doc.body.ownerDocument = doc;
  const container = doc.createElement('div');
  doc.body.appendChild(container);
  return { doc, container };
}

describe('BEL-435 — Variant B Export Drawer UI & Option 1 partial-translation controls', () => {
  test('static invariants: zero aria-modal, zero #app-docs in doc-view, acquireModalInert wired, zero translate-all copy', () => {
    const dv = read('src/shared/doc-view.js').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    const dr = read('src/shared/doc-export-drawer.js');
    ok(!/#app-docs/.test(dv), 'doc-view.js must never contain #app-docs');
    ok(!/\baria-modal\b/i.test(dv) && !/\baria-modal\b/i.test(dr), 'zero aria-modal allowed');
    ok(/acquireModalInert\s*\(/.test(dr), 'doc-export-drawer.js must use acquireModalInert');
    ok(!/补翻剩余|translate all remaining/i.test(dr), 'Option 1 forbids translate-all button (Rule 4 / BAN-36)');
  });

  test('interactive drawer flow: partial 1/2 defaults, HTML layout toggle, cancel vs error+retry, and k=0 disables only-translated', async () => {
    const { doc, container } = makeMiniDom();
    const drawerCtx = loadSrc('src/shared/doc-export-drawer.js', 'DocExportDrawer', {
      document: doc,
      window: {},
      setTimeout,
      clearTimeout,
    });
    const Drawer = drawerCtx.DocExportDrawer;
    ok(Drawer && typeof Drawer.open === 'function', 'DocExportDrawer.open must exist');

    const calls = [];
    let nextResult = { ok: false, canceled: true };
    const handle = Drawer.open({
      doc,
      title: 'Sample.pdf',
      totalPages: 12,
      translatedPages: [1, 2, 3],
      hostKind: 'app',
      t: (_k, fb) => fb,
      formatPageRanges: (arr) => (arr.length ? `${arr[0]}–${arr[arr.length - 1]}` : ''),
      onExport: async (opts) => {
        calls.push(opts);
        return nextResult;
      },
    });

    // Background container inert while drawer is open
    eq(container.inert, true, 'background container must be inert while drawer is open');
    const overlay = doc.getElementById('docv-export-overlay');
    ok(overlay, 'drawer overlay mounted');
    eq(overlay.getAttribute('aria-modal'), null, 'must NOT set aria-modal');

    // Default state: docx, scope=translated, mode=bilingual, htmlLayout section hidden
    const layoutSec = doc.getElementById('docv-exp-layout-sec');
    eq(layoutSec.hidden, true, 'HTML layout switcher hidden when .docx selected');
    const scopeTr = doc.getElementById('docv-exp-scope-translated');
    eq(scopeTr.getAttribute('aria-checked'), 'true', 'partial doc defaults to translated pages only');

    // Switch to .html → reveals stacked vs split switcher!
    doc.getElementById('docv-exp-fmt-html').click();
    eq(layoutSec.hidden, false, 'HTML layout switcher visible when .html selected');
    doc.getElementById('docv-exp-layout-split').click();
    doc.getElementById('docv-exp-scope-all').click();

    // Trigger export with canceled result → stays open cleanly, NO error box!
    doc.getElementById('docv-exp-submit').click();
    await new Promise((r) => setTimeout(r, 20));
    eq(calls.length, 1);
    deepEq(calls[0], { format: 'html', scope: 'all', mode: 'bilingual', htmlLayout: 'split' });
    eq(doc.getElementById('docv-exp-error').hidden, true, 'user cancel must NOT show red error panel');

    // Switch back to .docx and simulate real write error → shows error + retry + quick switch to .html
    doc.getElementById('docv-exp-fmt-docx').click();
    nextResult = { ok: false, canceled: false, message: 'Disk full' };
    doc.getElementById('docv-exp-submit').click();
    await new Promise((r) => setTimeout(r, 20));
    eq(doc.getElementById('docv-exp-error').hidden, false, 'real failure must show error panel');
    eq(doc.getElementById('docv-exp-try-html').hidden, false, 'docx failure offers quick switch to .html');

    // Retry succeeds → closes drawer and restores inert=false
    nextResult = { ok: true, filename: 'Sample-bilingual.docx' };
    doc.getElementById('docv-exp-retry').click();
    await new Promise((r) => setTimeout(r, 20));
    eq(doc.getElementById('docv-export-overlay'), null, 'drawer closes on success');
    eq(container.inert, false, 'inert restored on close');

    // k === 0 disables only-translated and defaults to all
    const h0 = Drawer.open({
      doc,
      title: 'Fresh.pdf',
      totalPages: 5,
      translatedPages: [],
      hostKind: 'ext',
      t: (_k, fb) => fb,
      formatPageRanges: () => '',
      onExport: async () => ({ ok: true }),
    });
    eq(doc.getElementById('docv-exp-scope-translated').disabled, true, 'k=0 must disable translated-only radio');
    eq(doc.getElementById('docv-exp-scope-all').getAttribute('aria-checked'), 'true', 'k=0 defaults to full doc');
    h0.close();
    eq(container.inert, false);
  });
});

// ─── 5. Native bridge & sync-app-assets patchPbxprojText ────────────────────

describe('BEL-435 — Native macOS/iOS export bridge & pbxproj readwrite scoping', () => {
  test('sync-app-assets BLOCKS & patchViewController install mt-file-export idempotently', () => {
    const sync = require('../scripts/sync-app-assets.js');
    ok(sync.BLOCKS.some((b) => b.name === 'mt-file-export' && b.src === 'file-export-bridge.swift'), 'BLOCKS must register mt-file-export');
    const os = require('os');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mt-bel435-vc-'));
    try {
      const tpl = 'import WebKit\n\nclass ViewController {\n'
        + '    func viewDidLoad() {\n'
        + '        super.viewDidLoad()\n\n'
        + '        self.webView.navigationDelegate = self\n'
        + '        self.webView.scrollView.isScrollEnabled = false\n'
        + '        self.webView.configuration.userContentController.add(self, name: "controller")\n'
        + '    }\n}\n';
      fs.writeFileSync(path.join(dir, 'ViewController.swift'), tpl);
      const n1 = sync.patchViewController(dir);
      const s1 = fs.readFileSync(path.join(dir, 'ViewController.swift'), 'utf8');
      ok(s1.includes('MTFileExport.shared.install(webView: self.webView)'), `install missing: ${n1}`);
      const n2 = sync.patchViewController(dir);
      const s2 = fs.readFileSync(path.join(dir, 'ViewController.swift'), 'utf8');
      eq(s2, s1, 'patchViewController must be idempotent');
      ok(n2.includes('file export bridge install already patched'), n2);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('patchPbxprojText sets ENABLE_USER_SELECTED_FILES = readwrite ONLY on macOS App target (never extensions/iOS/widgets)', () => {
    const sync = require('../scripts/sync-app-assets.js');
    eq(typeof sync.patchPbxprojText, 'function', 'patchPbxprojText must be exported');
    const pbx = [
      '\t\tAA0001 /* Debug macOS App */ = {',
      '\t\t\tisa = XCBuildConfiguration;',
      '\t\t\tbuildSettings = {',
      '\t\t\t\tENABLE_APP_SANDBOX = YES;',
      '\t\t\t\tENABLE_HARDENED_RUNTIME = YES;',
      '\t\t\t\tENABLE_USER_SELECTED_FILES = readonly;',
      '\t\t\t\tINFOPLIST_FILE = "macOS (App)/Info.plist";',
      '\t\t\t};',
      '\t\t\tname = Debug;',
      '\t\t};',
      '\t\tAA0002 /* Release macOS App (no existing line) */ = {',
      '\t\t\tisa = XCBuildConfiguration;',
      '\t\t\tbuildSettings = {',
      '\t\t\t\tENABLE_APP_SANDBOX = YES;',
      '\t\t\t\tENABLE_RESOURCE_ACCESS_AUDIO_INPUT = YES;',
      '\t\t\t\tINFOPLIST_FILE = "macOS (App)/Info.plist";',
      '\t\t\t};',
      '\t\t\tname = Release;',
      '\t\t};',
      '\t\tBB0001 /* macOS Extension */ = {',
      '\t\t\tisa = XCBuildConfiguration;',
      '\t\t\tbuildSettings = {',
      '\t\t\t\tENABLE_APP_SANDBOX = YES;',
      '\t\t\t\tENABLE_USER_SELECTED_FILES = readonly;',
      '\t\t\t\tINFOPLIST_FILE = "macOS (Extension)/Info.plist";',
      '\t\t\t};',
      '\t\t\tname = Release;',
      '\t\t};',
      '\t\tCC0001 /* iOS App */ = {',
      '\t\t\tisa = XCBuildConfiguration;',
      '\t\t\tbuildSettings = {',
      '\t\t\t\tINFOPLIST_FILE = "iOS (App)/Info.plist";',
      '\t\t\t};',
      '\t\t\tname = Release;',
      '\t\t};',
      '\t\tDD0001 /* MTPodcastWidget */ = {',
      '\t\t\tisa = XCBuildConfiguration;',
      '\t\t\tbuildSettings = {',
      '\t\t\t\tINFOPLIST_FILE = "iOS (Widget)/Info.plist";',
      '\t\t\t};',
      '\t\t\tname = Release;',
      '\t\t};',
      '\t\tEE0001 /* MTTranslateExt */ = {',
      '\t\t\tisa = XCBuildConfiguration;',
      '\t\t\tbuildSettings = {',
      '\t\t\t\tINFOPLIST_FILE = "iOS (TranslateExt)/Info.plist";',
      '\t\t\t};',
      '\t\t\tname = Release;',
      '\t\t};',
    ].join('\n');

    const r1 = sync.patchPbxprojText(pbx);
    const macAppDebug = r1.src.slice(r1.src.indexOf('AA0001'), r1.src.indexOf('AA0002'));
    const macAppRelease = r1.src.slice(r1.src.indexOf('AA0002'), r1.src.indexOf('BB0001'));
    const macExt = r1.src.slice(r1.src.indexOf('BB0001'), r1.src.indexOf('CC0001'));
    const iosAndExts = r1.src.slice(r1.src.indexOf('CC0001'));

    ok(macAppDebug.includes('ENABLE_RESOURCE_ACCESS_AUDIO_INPUT = YES;'), 'macOS App Debug gets audio-input');
    ok(macAppDebug.includes('ENABLE_USER_SELECTED_FILES = readwrite;'), 'macOS App Debug upgraded to readwrite');
    ok(!macAppDebug.includes('ENABLE_USER_SELECTED_FILES = readonly;'), 'macOS App Debug no longer readonly');
    ok(macAppRelease.includes('ENABLE_USER_SELECTED_FILES = readwrite;'), 'macOS App Release gets readwrite even when audio-input was already present');
    ok(macExt.includes('ENABLE_USER_SELECTED_FILES = readonly;') && !macExt.includes('readwrite'), 'Safari Web Extension MUST keep readonly');
    ok(!iosAndExts.includes('ENABLE_USER_SELECTED_FILES'), 'iOS App, MTPodcastWidget, and MTTranslateExt MUST NOT be touched');

    const r2 = sync.patchPbxprojText(r1.src);
    eq(r2.src, r1.src, 'patchPbxprojText must be byte-for-byte idempotent');
  });

  test('file-export-bridge.swift contract & swiftc -parse clean', () => {
    const swiftPath = path.join(ROOT, 'app', 'native', 'file-export-bridge.swift');
    ok(fs.existsSync(swiftPath), 'app/native/file-export-bridge.swift must exist');
    const src = fs.readFileSync(swiftPath, 'utf8');
    ok(src.includes('class MTFileExport'), 'MTFileExport class present');
    ok(src.includes('"mtFileExport"'), 'channel name mtFileExport');
    ok(src.includes('NSSavePanel'), 'macOS NSSavePanel present');
    ok(src.includes('UIActivityViewController'), 'iOS UIActivityViewController present');
    ok(src.includes('popoverPresentationController'), 'iPad popover anchor present');
    ok(src.includes('removeItem'), 'iOS temp cleanup present');
    ok(/docx/.test(src) && /html/.test(src), 'strict .docx/.html extension validation present');
    if (process.platform === 'darwin') {
      execFileSync('swiftc', ['-parse', swiftPath], { stdio: 'pipe' });
    }
  });

  test('app/native-file-export.js encodes bytes cleanly and handles ok / canceled / error callbacks', async () => {
    let posted = null;
    const win = {
      webkit: {
        messageHandlers: {
          mtFileExport: { postMessage: (m) => { posted = m; } },
        },
      },
    };
    const ctx = loadModule('../app/native-file-export.js', { window: win, btoa: (s) => Buffer.from(s, 'binary').toString('base64') });
    ok(ctx.window.AppFileExport && ctx.window.AppFileExport.available(), 'AppFileExport available');
    const p1 = ctx.window.AppFileExport.save({ filename: 'demo.docx', mime: 'application/octet-stream', bytes: new Uint8Array([80, 75, 3, 4]) });
    ok(posted && posted.id && posted.filename === 'demo.docx' && posted.base64 === 'UEsDBA==', 'posts base64 payload');
    ctx.window.AppFileExport.onNative({ id: posted.id, ok: false, canceled: true, code: 'canceled' });
    const r1 = await p1;
    eq(r1.ok, false);
    eq(r1.canceled, true);
  });
});

// ─── 6. All 13 locales & doc_privacy update ─────────────────────────────────

describe('BEL-435 — 13 locales & Gate G doc_privacy wording', () => {
  test('all 13 locales update doc_privacy cleanly (>=60 chars) and include all doc_export_* keys', () => {
    const locDir = path.join(ROOT, 'extension', '_locales');
    const locales = fs.readdirSync(locDir).filter((d) => fs.existsSync(path.join(locDir, d, 'messages.json')));
    eq(locales.length, 13, 'expected 13 locales');
    const required = [
      'doc_export_btn', 'doc_export_title', 'doc_export_fmt_docx', 'doc_export_fmt_html',
      'doc_export_partial_banner', 'doc_export_scope_translated', 'doc_export_scope_all',
      'doc_export_mode_bilingual', 'doc_export_mode_tr_only',
      'doc_export_layout_stacked', 'doc_export_layout_split', 'doc_export_boundary',
    ];
    for (const loc of locales) {
      const m = JSON.parse(fs.readFileSync(path.join(locDir, loc, 'messages.json'), 'utf8'));
      const priv = String((m.doc_privacy && m.doc_privacy.message) || '');
      ok(priv.length >= 60, `${loc} doc_privacy too short for Gate G (${priv.length})`);
      for (const k of required) {
        ok(m[k] && typeof m[k].message === 'string' && m[k].message.trim().length > 0, `${loc} missing ${k}`);
      }
    }
    const zh = JSON.parse(fs.readFileSync(path.join(locDir, 'zh_CN', 'messages.json'), 'utf8')).doc_privacy.message;
    ok(!zh.includes('不导出'), 'zh_CN doc_privacy must no longer say 不导出');
    ok(zh.includes('手动导出'), 'zh_CN doc_privacy must state manual local export');
    const en = JSON.parse(fs.readFileSync(path.join(locDir, 'en', 'messages.json'), 'utf8')).doc_privacy.message;
    ok(!/never exported/i.test(en), 'en doc_privacy must no longer say never exported');
    ok(/manually export/i.test(en), 'en doc_privacy must state manual local export');
    const zhMsgs = JSON.parse(fs.readFileSync(path.join(locDir, 'zh_CN', 'messages.json'), 'utf8'));
    ok(zhMsgs.doc_export_layout_split.message.length <= 11, 'zh_CN split layout button copy stays compact for 393px');
    ok(zhMsgs.doc_export_scope_all_desc.message.length <= 25, 'zh_CN scope-all desc avoids 393px single-char widow');
  });

  test('BEL-435 P2 — drawer toggles data-more-below scroll fade cue cleanly', async () => {
    const { doc } = makeMiniDom();
    const Drawer = loadSrc('src/shared/doc-export-drawer.js', 'DocExportDrawer', {
      document: doc,
      window: {},
      setTimeout,
      clearTimeout,
    }).DocExportDrawer;
    const handle = Drawer.open({
      document: doc,
      totalPages: 2,
      translatedPages: [1],
      onExport: async () => ({ ok: true }),
    });
    const panel = doc.getElementById('docv-export-panel');
    const body = panel.children.find((c) => c.className === 'docv-exp-body');
    ok(body, 'body container exists');
    body.scrollHeight = 820;
    body.clientHeight = 480;
    body.scrollTop = 0;
    body.dispatchEvent({ type: 'scroll' });
    eq(panel.getAttribute('data-more-below'), '1', 'sets data-more-below when content extends below fold');
    body.scrollTop = 340;
    body.dispatchEvent({ type: 'scroll' });
    eq(panel.getAttribute('data-more-below'), null, 'clears data-more-below at scroll bottom');
    handle.close();
  });
});

if (require.main === module) {
  run().then((pass) => process.exit(pass ? 0 : 1));
}
