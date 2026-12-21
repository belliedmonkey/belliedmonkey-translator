// learn/doc-export.js — Pure-local bilingual document exporter (domain-design §2.5 rule 7, BEL-435).
//
// Zero external dependencies, zero network calls. Runs in browser extensions, WKWebView,
// and Node VM tests. Generates:
//   - .docx (OOXML ZIP with IEEE CRC-32 + deflate-raw / stored fallback, full 2D table
//     grid reconstruction with w:gridSpan & w:vMerge continuation cells, headings, lists,
//     blockquotes, and untouched code blocks)
//   - .html (self-contained UTF-8 offline page with Organic light/warm-dark/print CSS,
//     supporting stacked and side-by-side layouts with automatic stacked fallback for tables)
'use strict';

var DocExport = (() => {
  const MIME_DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  const MIME_HTML = 'text/html;charset=utf-8';

  const DEFAULT_LABELS = {
    appName: 'BelliedMonkey Translator',
    metaLine: 'BelliedMonkey Translator · Structured bilingual export (Scope: {scope}) · Not a pixel-exact PDF overlay',
    pageHeading: 'Page {n}',
    pageUntranslated: 'Page {n} (untranslated · original kept)',
    untranslatedTag: '[Not translated yet]',
    scanUnopened: '[Not translated yet · scanned page not recognised]',
    regionHeader: 'Header',
    regionFooter: 'Footer',
    scopeAll: 'All {total} pages',
    scopePartial: 'Pages {ranges} ({done}/{total} pages)',
    boundary: 'Structured bilingual export: preserves headings, lists and merged table cells without pixel-exact PDF layout overlay.',
  };

  function resolveLabels(custom) {
    return Object.assign({}, DEFAULT_LABELS, custom || {});
  }

  function fill(tmpl, vars) {
    let out = String(tmpl || '');
    for (const [k, v] of Object.entries(vars || {})) {
      out = out.split('{' + k + '}').join(String(v == null ? '' : v));
    }
    return out;
  }

  // ── Page ranges & filename helpers ────────────────────────────────────────

  function formatPageRanges(pageNums) {
    const nums = Array.from(new Set((pageNums || [])
      .map((n) => Number(n))
      .filter((n) => Number.isInteger(n) && n > 0)))
      .sort((a, b) => a - b);
    if (!nums.length) return '';
    const parts = [];
    let start = nums[0];
    let prev = nums[0];
    for (let i = 1; i < nums.length; i++) {
      if (nums[i] === prev + 1) {
        prev = nums[i];
      } else {
        parts.push(start === prev ? String(start) : (start + '\u2013' + prev));
        start = nums[i];
        prev = nums[i];
      }
    }
    parts.push(start === prev ? String(start) : (start + '\u2013' + prev));
    return parts.join(', ');
  }

  function makeFilename(title, format) {
    const ext = format === 'html' ? 'html' : 'docx';
    const raw = String(title || '').trim();
    const stripped = raw.replace(/\.(?:pdf|docx|txt|md|markdown|text|png|jpe?g|webp)$/i, '');
    let clean = stripped
      .replace(/[\x00-\x1f/\\:*?"<>|]/g, '-')
      .replace(/\s+/g, ' ')
      .replace(/-{2,}/g, '-')
      .replace(/^[\s.-]+|[\s.-]+$/g, '');
    if (clean.length > 80) {
      clean = Array.from(clean).slice(0, 80).join('').replace(/[\s.-]+$/g, '');
    }
    if (!clean) clean = 'document';
    return clean + '-bilingual.' + ext;
  }

  // ── Escaping & XML 1.0 safety ─────────────────────────────────────────────

  function stripIllegalXml(s) {
    return String(s == null ? '' : s).replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\uFFFE\uFFFF]/g, '');
  }

  function escXml(s) {
    return stripIllegalXml(s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&apos;');
  }

  function escHtml(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  // ── IEEE 802.3 CRC-32 + ZIP builder (method 8 deflate-raw / method 0 fallback) ──

  const CRC_TABLE = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    CRC_TABLE[n] = c >>> 0;
  }

  function crc32(bytes) {
    let crc = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) {
      crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
    }
    return (crc ^ 0xffffffff) >>> 0;
  }

  async function deflateRaw(bytes) {
    if (typeof CompressionStream === 'undefined' || typeof Response === 'undefined') {
      return { method: 0, data: bytes };
    }
    try {
      const cs = new CompressionStream('deflate-raw');
      const writer = cs.writable.getWriter();
      writer.write(bytes);
      writer.close();
      const buf = await new Response(cs.readable).arrayBuffer();
      return { method: 8, data: new Uint8Array(buf) };
    } catch (_) {
      return { method: 0, data: bytes };
    }
  }

  async function makeZip(files) {
    const enc = new TextEncoder();
    const locals = [];
    const centrals = [];
    let offset = 0;
    let count = 0;

    for (const [name, content] of Object.entries(files)) {
      const raw = content instanceof Uint8Array ? content : enc.encode(String(content));
      const crc = crc32(raw);
      const compressed = await deflateRaw(raw);
      const method = compressed.method;
      const data = compressed.data;
      const nameBytes = enc.encode(name);

      const lh = new Uint8Array(30 + nameBytes.length);
      const lv = new DataView(lh.buffer);
      lv.setUint32(0, 0x04034b50, true);
      lv.setUint16(4, 20, true);
      lv.setUint16(6, 0x0800, true);
      lv.setUint16(8, method, true);
      lv.setUint32(14, crc, true);
      lv.setUint32(18, data.length, true);
      lv.setUint32(22, raw.length, true);
      lv.setUint16(26, nameBytes.length, true);
      lh.set(nameBytes, 30);
      locals.push(lh, data);

      const ch = new Uint8Array(46 + nameBytes.length);
      const cv = new DataView(ch.buffer);
      cv.setUint32(0, 0x02014b50, true);
      cv.setUint16(4, 20, true);
      cv.setUint16(6, 20, true);
      cv.setUint16(8, 0x0800, true);
      cv.setUint16(10, method, true);
      cv.setUint32(16, crc, true);
      cv.setUint32(20, data.length, true);
      cv.setUint32(24, raw.length, true);
      cv.setUint16(28, nameBytes.length, true);
      cv.setUint32(42, offset, true);
      ch.set(nameBytes, 46);
      centrals.push(ch);

      offset += lh.length + data.length;
      count += 1;
    }

    let cdSize = 0;
    for (const c of centrals) cdSize += c.length;
    const eocd = new Uint8Array(22);
    const ev = new DataView(eocd.buffer);
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(8, count, true);
    ev.setUint16(10, count, true);
    ev.setUint32(12, cdSize, true);
    ev.setUint32(16, offset, true);

    const out = new Uint8Array(offset + cdSize + eocd.length);
    let pos = 0;
    for (const part of locals) { out.set(part, pos); pos += part.length; }
    for (const part of centrals) { out.set(part, pos); pos += part.length; }
    out.set(eocd, pos);
    return out;
  }

  // ── Normalize pages (blocks + tr[] → export nodes) ────────────────────────

  function flattenListItems(items, out) {
    const acc = out || [];
    for (const it of items || []) {
      acc.push(it);
      if (it.children && it.children.length) flattenListItems(it.children, acc);
    }
    return acc;
  }

  function hasAnyTranslationInNodes(nodes) {
    for (const n of nodes || []) {
      if (!n) continue;
      if (n.type === 'unit' && n.unit && String(n.unit.tr || '').trim()) return true;
      if (n.type === 'list') {
        for (const it of flattenListItems(n.items)) {
          if (it.unit && String(it.unit.tr || '').trim()) return true;
        }
      }
      if (n.type === 'table') {
        for (const row of n.rows || []) {
          for (const cell of row.cells || []) {
            if ((cell.units || []).some((u) => String(u.tr || '').trim())) return true;
            if (cell.nested && hasAnyTranslationInNodes(cell.nested)) return true;
          }
        }
      }
    }
    return false;
  }

  function normalizePage(pageObj) {
    const n = Number(pageObj && pageObj.n) || 1;
    const blocks = Array.isArray(pageObj && pageObj.blocks) ? pageObj.blocks : [];
    const trList = Array.isArray(pageObj && pageObj.tr) ? pageObj.tr : [];
    const levelByKey = new Map();
    blocks.forEach((b, i) => {
      if (b && b.level) levelByKey.set(b.id || ('b' + i), Number(b.level) || 2);
    });

    let nodes;
    if (Array.isArray(pageObj && pageObj.nodes)) {
      nodes = pageObj.nodes;
    } else if (typeof DocCore !== 'undefined' && DocCore.unitsFor && DocCore.viewNodes) {
      const units = DocCore.unitsFor(n, blocks);
      units.forEach((u, i) => {
        if (trList[i] != null && String(trList[i]).trim()) u.tr = String(trList[i]);
      });
      nodes = DocCore.viewNodes(blocks, units);
    } else {
      nodes = blocks.map((b, i) => {
        if (b && (b.kind === 'code' || b.kind === 'formula')) return { type: b.kind, text: b.text || '', lang: b.lang || '', region: b.region || 'body' };
        if (b && b.kind === 'table') {
          return {
            type: 'table',
            region: b.region || 'body',
            rows: (b.rows || []).map((r) => ({
              cells: (r.cells || []).map((c) => ({
                header: !!c.header,
                colspan: c.colspan || 1,
                rowspan: c.rowspan || 1,
                text: c.text || '',
                nested: c.nested || [],
                units: c.text ? [{ text: c.text, tr: c.tr || '' }] : [],
              })),
            })),
          };
        }
        return {
          type: 'unit',
          region: (b && b.region) || 'body',
          heading: !!(b && (b.heading || b.kind === 'heading')),
          quote: !!(b && b.quote),
          level: (b && b.level) || 2,
          unit: { text: (b && b.text) || '', tr: (b && b.tr) || trList[i] || '' },
        };
      });
    }

    // Attach heading levels preserved from source blocks
    for (const node of nodes) {
      if (node && node.type === 'unit' && node.heading && !node.level && node.unit && node.unit.blockId) {
        node.level = levelByKey.get(node.unit.blockId) || 2;
      }
    }

    const translated = typeof (pageObj && pageObj.translated) === 'boolean'
      ? pageObj.translated
      : hasAnyTranslationInNodes(nodes);

    return {
      n,
      nodes,
      translated,
      unopenedScan: !!(pageObj && pageObj.unopenedScan),
    };
  }

  function selectPages(rawPages, opts) {
    const o = opts || {};
    const scope = o.scope === 'translated' ? 'translated' : 'all';
    const norm = (rawPages || []).map(normalizePage).sort((a, b) => a.n - b.n);
    if (scope === 'translated') return norm.filter((p) => p.translated);
    return norm;
  }

  function resolveScopeLabel(doc, selected, opts, labels) {
    const o = opts || {};
    const total = Number(o.totalPages) || Number(doc && doc.pages) || selected.length || 1;
    const translatedNums = Array.isArray(o.translatedPages)
      ? o.translatedPages
      : selected.filter((p) => p.translated).map((p) => p.n);
    const scope = o.scope === 'translated' ? 'translated' : 'all';
    if (scope === 'all' || (translatedNums.length >= total && total > 0)) {
      return fill(labels.scopeAll, { total });
    }
    const ranges = formatPageRanges(selected.map((p) => p.n));
    return fill(labels.scopePartial, { ranges: ranges || '0', done: selected.length, total });
  }

  function cellTranslationText(cell) {
    if (!cell) return '';
    if (Array.isArray(cell.units) && cell.units.length) {
      return cell.units.map((u) => String((u && u.tr) || '').trim()).filter(Boolean).join('\n');
    }
    return String(cell.tr || '').trim();
  }

  // ── OOXML (.docx) serialization ───────────────────────────────────────────

  function docxRuns(text, rPrXml) {
    const lines = stripIllegalXml(text).split(/\r?\n/);
    const inner = lines.map((seg, i) => {
      const br = i > 0 ? '<w:br/>' : '';
      return br + '<w:t xml:space="preserve">' + escXml(seg) + '</w:t>';
    }).join('');
    return '<w:r>' + (rPrXml ? '<w:rPr>' + rPrXml + '</w:rPr>' : '') + inner + '</w:r>';
  }

  function docxPara(pPrInner, runsXml) {
    return '<w:p>' + (pPrInner ? '<w:pPr>' + pPrInner + '</w:pPr>' : '') + runsXml + '</w:p>';
  }

  function docxUnitPair(opts) {
    const { text, tr, mode, heading, level, quote, list, labels } = opts;
    const srcText = String(text || '');
    const trText = String(tr || '').trim();
    const hasTr = !!trText;
    const out = [];

    const indent = list ? Math.min(list.ilvl || 0, 6) * 360 + 360 : (quote ? 360 : 0);
    const pBdr = quote ? '<w:pBdr><w:left w:val="single" w:sz="18" w:space="8" w:color="728157"/></w:pBdr>' : '';
    const srcInd = list ? '<w:ind w:left="' + indent + '" w:hanging="240"/>' : (indent ? '<w:ind w:left="' + indent + '"/>' : '');
    const trInd = indent ? '<w:ind w:left="' + indent + '"/>' : '';
    const marker = list && list.marker ? (list.marker + ' ') : '';
    const hLevel = Math.min(Math.max(Number(level) || 2, 1), 3);
    const hStyle = heading ? '<w:pStyle w:val="Heading' + hLevel + '"/>' : '';
    const bold = heading ? '<w:b/>' : '';

    if (mode === 'tr-only' && hasTr) {
      out.push(docxPara(
        hStyle + pBdr + srcInd + '<w:spacing w:after="140"/>',
        docxRuns(marker + trText, bold + '<w:color w:val="3D472B"/>'),
      ));
      return out.join('');
    }

    // Emit source paragraph (always in bilingual mode; and ALWAYS when untranslated so nothing is silently dropped)
    out.push(docxPara(
      hStyle + pBdr + srcInd + '<w:spacing w:after="60"/>',
      docxRuns(marker + srcText, bold + '<w:color w:val="201E1D"/>'),
    ));

    if (hasTr) {
      out.push(docxPara(
        pBdr + trInd + '<w:spacing w:after="160"/>',
        docxRuns(trText, bold + '<w:color w:val="3D472B"/>'),
      ));
    } else {
      out.push(docxPara(
        pBdr + trInd + '<w:spacing w:after="160"/>',
        docxRuns(labels.untranslatedTag, '<w:i/><w:color w:val="6A6255"/>'),
      ));
    }
    return out.join('');
  }

  function docxCodeBlock(text) {
    const pPr = '<w:shd w:val="clear" w:color="auto" w:fill="F9F4ED"/>'
      + '<w:pBdr>'
      + '<w:top w:val="single" w:sz="4" w:space="4" w:color="DCD3C4"/>'
      + '<w:left w:val="single" w:sz="4" w:space="6" w:color="DCD3C4"/>'
      + '<w:bottom w:val="single" w:sz="4" w:space="4" w:color="DCD3C4"/>'
      + '<w:right w:val="single" w:sz="4" w:space="6" w:color="DCD3C4"/>'
      + '</w:pBdr>'
      + '<w:spacing w:before="60" w:after="140"/>';
    const rPr = '<w:rFonts w:ascii="Menlo" w:hAnsi="Menlo" w:cs="Menlo"/><w:sz w:val="18"/><w:color w:val="201E1D"/>';
    return docxPara(pPr, docxRuns(String(text || ''), rPr));
  }

  function docxTable(table, mode, labels) {
    const rows = table.rows || [];
    if (!rows.length) return '';
    const occupied = [];
    const placements = rows.map(() => []);
    let maxCols = 0;

    for (let r = 0; r < rows.length; r++) {
      occupied[r] = occupied[r] || [];
      let c = 0;
      for (const cell of rows[r].cells || []) {
        while (occupied[r][c]) c++;
        const cs = Math.max(1, Number(cell.colspan) || 1);
        const rs = Math.min(Math.max(1, Number(cell.rowspan) || 1), Math.max(1, rows.length - r));
        placements[r].push({ col: c, colspan: cs, rowspan: rs, cell, cont: false });
        for (let rr = r; rr < r + rs; rr++) {
          occupied[rr] = occupied[rr] || [];
          for (let k = 0; k < cs; k++) occupied[rr][c + k] = true;
          if (rr > r) {
            placements[rr].push({ col: c, colspan: cs, rowspan: 1, cell: null, cont: true, header: !!cell.header });
          }
        }
        c += cs;
        if (c > maxCols) maxCols = c;
      }
    }
    if (!maxCols) return '';

    const colW = Math.max(1100, Math.floor(9360 / maxCols));
    const gridXml = Array.from({ length: maxCols }, () => '<w:gridCol w:w="' + colW + '"/>').join('');

    const rowsXml = placements.map((rowItems, rIdx) => {
      rowItems.sort((a, b) => a.col - b.col);
      const originCells = (rows[rIdx] && rows[rIdx].cells) || [];
      const isHdr = originCells.length > 0 && originCells.every((x) => !!x.header);
      const trPr = isHdr ? '<w:trPr><w:tblHeader/></w:trPr>' : '';

      const cellsXml = rowItems.map((it) => {
        const tcPrParts = ['<w:tcW w:w="' + (colW * it.colspan) + '" w:type="dxa"/>'];
        if (it.colspan > 1) tcPrParts.push('<w:gridSpan w:val="' + it.colspan + '"/>');
        if (it.cont) tcPrParts.push('<w:vMerge/>');
        else if (it.rowspan > 1) tcPrParts.push('<w:vMerge w:val="restart"/>');
        if ((it.cell && it.cell.header) || (it.cont && it.header)) {
          tcPrParts.push('<w:shd w:val="clear" w:color="auto" w:fill="F9F4ED"/>');
        }
        const tcPr = '<w:tcPr>' + tcPrParts.join('') + '</w:tcPr>';
        if (it.cont) return '<w:tc>' + tcPr + '<w:p/></w:tc>';

        const parts = [];
        const srcText = String((it.cell && it.cell.text) || '');
        const hasSrc = !!srcText.trim();
        const trText = cellTranslationText(it.cell);
        const hasTr = !!trText;
        const b = (it.cell && it.cell.header) ? '<w:b/>' : '';

        if (hasSrc) {
          if (mode === 'tr-only' && hasTr) {
            parts.push(docxPara('<w:spacing w:after="0"/>', docxRuns(trText, b + '<w:color w:val="3D472B"/>')));
          } else {
            parts.push(docxPara('<w:spacing w:after="40"/>', docxRuns(srcText, b + '<w:color w:val="201E1D"/>')));
            if (hasTr) {
              parts.push(docxPara('<w:spacing w:after="0"/>', docxRuns(trText, '<w:color w:val="3D472B"/>')));
            } else {
              parts.push(docxPara('<w:spacing w:after="0"/>', docxRuns(labels.untranslatedTag, '<w:i/><w:color w:val="6A6255"/>')));
            }
          }
        }
        let endedWithTable = false;
        for (const nested of (it.cell && it.cell.nested) || []) {
          const nt = docxTable(nested, mode, labels);
          if (nt) { parts.push(nt); endedWithTable = true; }
        }
        // Word requires every <w:tc> to contain at least one <w:p> and end with a <w:p> after nested <w:tbl>.
        if (!parts.length || endedWithTable) parts.push('<w:p/>');
        return '<w:tc>' + tcPr + parts.join('') + '</w:tc>';
      }).join('');

      return '<w:tr>' + trPr + cellsXml + '</w:tr>';
    }).join('');

    return '<w:tbl>'
      + '<w:tblPr>'
      + '<w:tblW w:w="5000" w:type="pct"/>'
      + '<w:tblBorders>'
      + '<w:top w:val="single" w:sz="4" w:space="0" w:color="DCD3C4"/>'
      + '<w:left w:val="single" w:sz="4" w:space="0" w:color="DCD3C4"/>'
      + '<w:bottom w:val="single" w:sz="4" w:space="0" w:color="DCD3C4"/>'
      + '<w:right w:val="single" w:sz="4" w:space="0" w:color="DCD3C4"/>'
      + '<w:insideH w:val="single" w:sz="4" w:space="0" w:color="DCD3C4"/>'
      + '<w:insideV w:val="single" w:sz="4" w:space="0" w:color="DCD3C4"/>'
      + '</w:tblBorders>'
      + '<w:tblCellMar>'
      + '<w:top w:w="80" w:type="dxa"/><w:bottom w:w="80" w:type="dxa"/>'
      + '<w:left w:w="110" w:type="dxa"/><w:right w:w="110" w:type="dxa"/>'
      + '</w:tblCellMar>'
      + '</w:tblPr>'
      + '<w:tblGrid>' + gridXml + '</w:tblGrid>'
      + rowsXml
      + '</w:tbl>'
      + '<w:p><w:pPr><w:spacing w:after="100"/></w:pPr></w:p>';
  }

  async function buildDocx(doc, rawPages, opts) {
    const o = opts || {};
    const mode = o.mode === 'tr-only' ? 'tr-only' : 'bilingual';
    const labels = resolveLabels(o.labels);
    const pages = selectPages(rawPages, o);
    const totalPages = Number(o.totalPages) || Number(doc && doc.pages) || pages.length || 1;
    const scopeLabel = resolveScopeLabel(doc, pages, o, labels);
    const title = String((doc && doc.title) || 'Document');

    const body = [];
    body.push(docxPara('<w:pStyle w:val="Heading1"/><w:spacing w:after="80"/>', docxRuns(title, '')));
    body.push(docxPara(
      '<w:spacing w:after="200"/>',
      docxRuns(fill(labels.metaLine, { scope: scopeLabel }), '<w:sz w:val="18"/><w:color w:val="6A6255"/>'),
    ));

    for (const pg of pages) {
      if (totalPages > 1 || !pg.translated) {
        const heading = pg.translated
          ? fill(labels.pageHeading, { n: pg.n })
          : fill(labels.pageUntranslated, { n: pg.n });
        body.push(docxPara(
          '<w:spacing w:before="200" w:after="100"/><w:pBdr><w:bottom w:val="single" w:sz="4" w:space="4" w:color="DCD3C4"/></w:pBdr>',
          docxRuns(heading, '<w:b/><w:sz w:val="19"/><w:color w:val="8C491A"/>'),
        ));
      }
      if (!pg.nodes.length && pg.unopenedScan) {
        body.push(docxPara('<w:spacing w:after="140"/>', docxRuns(labels.scanUnopened, '<w:i/><w:color w:val="6A6255"/>')));
        continue;
      }
      let seenRegion = 'body';
      for (const node of pg.nodes) {
        const region = (node && node.region) || 'body';
        if (region !== 'body' && region !== seenRegion) {
          const rLbl = region === 'header' ? labels.regionHeader : labels.regionFooter;
          body.push(docxPara('<w:spacing w:before="140" w:after="60"/>', docxRuns(rLbl, '<w:b/><w:sz w:val="18"/><w:color w:val="6A6255"/>')));
        }
        seenRegion = region;
        if (node.type === 'table') {
          body.push(docxTable(node, mode, labels));
        } else if (node.type === 'code' || node.type === 'formula') {
          body.push(docxCodeBlock(node.text));
        } else if (node.type === 'list') {
          for (const it of flattenListItems(node.items)) {
            if (!it.unit) continue;
            body.push(docxUnitPair({
              text: it.unit.text,
              tr: it.unit.tr,
              mode,
              heading: !!it.heading,
              level: 3,
              quote: !!it.quote,
              list: { ilvl: it.ilvl || 0, marker: it.marker || '' },
              labels,
            }));
          }
        } else if (node.type === 'unit' && node.unit) {
          body.push(docxUnitPair({
            text: node.unit.text,
            tr: node.unit.tr,
            mode,
            heading: !!node.heading,
            level: node.level || 2,
            quote: !!node.quote,
            list: null,
            labels,
          }));
        }
      }
    }

    const documentXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
      + '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
      + '<w:body>' + body.join('')
      + '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134"/></w:sectPr>'
      + '</w:body></w:document>';

    const stylesXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
      + '<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
      + '<w:docDefaults><w:rPrDefault><w:rPr>'
      + '<w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:eastAsia="PingFang SC"/>'
      + '<w:sz w:val="21"/>'
      + '</w:rPr></w:rPrDefault></w:docDefaults>'
      + '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>'
      + '<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:pPr><w:keepNext/></w:pPr><w:rPr><w:b/><w:sz w:val="32"/><w:color w:val="201E1D"/></w:rPr></w:style>'
      + '<w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:pPr><w:keepNext/></w:pPr><w:rPr><w:b/><w:sz w:val="26"/><w:color w:val="201E1D"/></w:rPr></w:style>'
      + '<w:style w:type="paragraph" w:styleId="Heading3"><w:name w:val="heading 3"/><w:pPr><w:keepNext/></w:pPr><w:rPr><w:b/><w:sz w:val="23"/><w:color w:val="201E1D"/></w:rPr></w:style>'
      + '</w:styles>';

    const contentTypes = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
      + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
      + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
      + '<Default Extension="xml" ContentType="application/xml"/>'
      + '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>'
      + '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>'
      + '</Types>';

    const rels = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
      + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
      + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>'
      + '</Relationships>';

    const docRels = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
      + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
      + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>'
      + '</Relationships>';

    const bytes = await makeZip({
      '[Content_Types].xml': contentTypes,
      '_rels/.rels': rels,
      'word/_rels/document.xml.rels': docRels,
      'word/styles.xml': stylesXml,
      'word/document.xml': documentXml,
    });

    return {
      filename: makeFilename(title, 'docx'),
      mime: MIME_DOCX,
      bytes,
      pageCount: pages.length,
    };
  }

  // ── Offline HTML (.html) serialization ────────────────────────────────────

  const HTML_CSS = [
    ':root {',
    '  --bg: #f5ead8; --card: #ffffff; --well: #f9f4ed; --text: #201e1d;',
    '  --muted: #6a6255; --border: #dcd3c4; --accent: #8c491a; --sage: #3d472b; --sage-line: #728157;',
    '}',
    '@media (prefers-color-scheme: dark) {',
    '  :root {',
    '    --bg: #2a211c; --card: #3a2f28; --well: #4a3a30; --text: #f7efe6;',
    '    --muted: #c2b0a0; --border: #544338; --accent: #f0b07a; --sage: #aebf92; --sage-line: #aebf92;',
    '  }',
    '}',
    '*, *::before, *::after { box-sizing: border-box; }',
    'body { margin: 0; padding: 24px 16px 48px; background: var(--bg); color: var(--text); font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", "Segoe UI", system-ui, sans-serif; line-height: 1.65; }',
    '.mt-exp-doc { max-width: 960px; margin: 0 auto; background: var(--card); border: 1px solid var(--border); border-radius: 20px; padding: 28px 30px; }',
    '.mt-exp-head { border-bottom: 1px solid var(--border); padding-bottom: 14px; margin-bottom: 20px; }',
    '.mt-exp-head h1 { margin: 0 0 6px; font-size: 22px; line-height: 1.35; }',
    '.mt-exp-meta { margin: 0; font-size: 13px; color: var(--muted); }',
    '.mt-exp-page { margin-top: 22px; }',
    '.mt-exp-page:first-of-type { margin-top: 0; }',
    '.mt-exp-page-hd { margin: 0 0 14px; padding-bottom: 6px; border-bottom: 1px solid var(--border); font-size: 14px; font-weight: 700; color: var(--accent); }',
    '.mt-exp-region { margin: 14px 0 8px; font-size: 12px; font-weight: 700; color: var(--muted); text-transform: uppercase; letter-spacing: .04em; }',
    '.mt-exp-unit { margin: 0 0 14px; break-inside: avoid; }',
    '.mt-exp-quote { border-left: 3px solid var(--sage-line); padding-left: 14px; }',
    '.mt-exp-pair { display: flex; flex-direction: column; gap: 4px; }',
    'body[data-layout="split"] .mt-exp-pair.has-two { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); column-gap: 20px; align-items: start; }',
    '.mt-exp-orig { margin: 0; white-space: pre-wrap; overflow-wrap: break-word; }',
    '.mt-exp-orig.is-hd { font-weight: 700; font-size: 1.12em; }',
    '.mt-exp-tr { margin: 0; white-space: pre-wrap; overflow-wrap: break-word; color: var(--sage); border-top: 1px solid var(--border); padding-top: 5px; }',
    '.mt-exp-tr.is-hd { font-weight: 700; font-size: 1.08em; }',
    '.mt-exp-tr.is-only { border-top: 0; padding-top: 0; }',
    '.mt-exp-tr.is-untr { color: var(--muted); font-style: italic; }',
    'body[data-layout="split"] .mt-exp-pair.has-two .mt-exp-tr { border-top: 0; border-left: 1px solid var(--border); padding: 0 0 0 18px; }',
    '.mt-exp-list { list-style: none; margin: 0 0 14px; padding: 0; display: flex; flex-direction: column; gap: 10px; }',
    '.mt-exp-li { display: flex; gap: 8px; align-items: flex-start; }',
    '.mt-exp-marker { flex: 0 0 auto; min-width: 1.5em; font-weight: 600; color: var(--muted); }',
    '.mt-exp-li > .mt-exp-li-body { flex: 1; min-width: 0; }',
    '.mt-exp-code { margin: 0 0 14px; padding: 12px 14px; border-radius: 10px; border: 1px solid var(--border); background: var(--well); font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 13px; overflow-x: auto; white-space: pre; break-inside: avoid; }',
    '.mt-exp-scroll { overflow-x: auto; max-width: 100%; margin: 0 0 16px; border: 1px solid var(--border); border-radius: 10px; }',
    '.mt-exp-table { width: 100%; border-collapse: collapse; font-size: 14px; }',
    '.mt-exp-table th, .mt-exp-table td { border: 1px solid var(--border); padding: 8px 10px; vertical-align: top; text-align: left; }',
    '.mt-exp-table th { background: var(--well); font-weight: 700; }',
    '.mt-exp-cell-orig { margin: 0 0 4px; white-space: pre-wrap; overflow-wrap: break-word; }',
    '.mt-exp-cell-tr { margin: 0; white-space: pre-wrap; overflow-wrap: break-word; color: var(--sage); border-top: 1px dashed var(--border); padding-top: 4px; font-weight: 400; }',
    '.mt-exp-cell-tr.is-only { border-top: 0; padding-top: 0; }',
    '.mt-exp-cell-tr.is-untr { color: var(--muted); font-style: italic; }',
    '@media (max-width: 640px) {',
    '  body { padding: 12px 8px 28px; }',
    '  .mt-exp-doc { padding: 18px 16px; border-radius: 14px; }',
    '  body[data-layout="split"] .mt-exp-pair.has-two { display: flex; flex-direction: column; gap: 4px; }',
    '  body[data-layout="split"] .mt-exp-pair.has-two .mt-exp-tr { border-left: 0; border-top: 1px solid var(--border); padding: 5px 0 0; }',
    '}',
    '@media print {',
    '  body { background: #ffffff; color: #201e1d; padding: 0; }',
    '  .mt-exp-doc { max-width: none; border: 0; border-radius: 0; padding: 0; }',
    '  .mt-exp-scroll { overflow: visible; border: 0; }',
    '  body[data-layout="split"] .mt-exp-pair.has-two { display: flex; flex-direction: column; gap: 4px; }',
    '  body[data-layout="split"] .mt-exp-pair.has-two .mt-exp-tr { border-left: 0; border-top: 1px solid #dcd3c4; padding: 5px 0 0; }',
    '}',
  ].join('\n');

  function htmlUnitInner(text, tr, mode, heading, labels) {
    const src = String(text || '');
    const trText = String(tr || '').trim();
    const hasTr = !!trText;
    const hdCls = heading ? ' is-hd' : '';
    if (mode === 'tr-only' && hasTr) {
      return '<div class="mt-exp-pair"><p class="mt-exp-tr is-only' + hdCls + '">' + escHtml(trText) + '</p></div>';
    }
    const trHtml = hasTr
      ? '<p class="mt-exp-tr' + hdCls + '">' + escHtml(trText) + '</p>'
      : '<p class="mt-exp-tr is-untr">' + escHtml(labels.untranslatedTag) + '</p>';
    return '<div class="mt-exp-pair has-two">'
      + '<p class="mt-exp-orig' + hdCls + '">' + escHtml(src) + '</p>'
      + trHtml
      + '</div>';
  }

  function htmlTable(table, mode, labels, nested) {
    const rowsHtml = (table.rows || []).map((row) => {
      const cellsHtml = (row.cells || []).map((cell) => {
        const tag = cell.header ? 'th' : 'td';
        const attrs = [];
        if (cell.colspan > 1) attrs.push('colspan="' + Number(cell.colspan) + '"');
        if (cell.rowspan > 1) attrs.push('rowspan="' + Number(cell.rowspan) + '"');
        const src = String(cell.text || '');
        const hasSrc = !!src.trim();
        const trText = cellTranslationText(cell);
        const hasTr = !!trText;
        let inner = '';
        if (hasSrc) {
          if (mode === 'tr-only' && hasTr) {
            inner += '<p class="mt-exp-cell-tr is-only">' + escHtml(trText) + '</p>';
          } else {
            inner += '<p class="mt-exp-cell-orig">' + escHtml(src) + '</p>';
            inner += hasTr
              ? '<p class="mt-exp-cell-tr">' + escHtml(trText) + '</p>'
              : '<p class="mt-exp-cell-tr is-untr">' + escHtml(labels.untranslatedTag) + '</p>';
          }
        }
        for (const child of cell.nested || []) {
          inner += htmlTable(child, mode, labels, true);
        }
        return '<' + tag + (attrs.length ? ' ' + attrs.join(' ') : '') + '>' + inner + '</' + tag + '>';
      }).join('');
      return '<tr>' + cellsHtml + '</tr>';
    }).join('');
    const tbl = '<table class="mt-exp-table"><tbody>' + rowsHtml + '</tbody></table>';
    return nested ? tbl : ('<div class="mt-exp-scroll">' + tbl + '</div>');
  }

  function htmlList(items, mode, labels) {
    if (!items || !items.length) return '';
    const flat = flattenListItems(items);
    const lis = flat.map((it) => {
      if (!it.unit) return '';
      const pad = it.ilvl > 0 ? ' style="margin-left:' + (Math.min(it.ilvl, 6) * 1.5) + 'em"' : '';
      const qCls = it.quote ? ' mt-exp-quote' : '';
      return '<li class="mt-exp-li"' + pad + '>'
        + '<span class="mt-exp-marker">' + escHtml(it.marker || '') + '</span>'
        + '<div class="mt-exp-li-body' + qCls + '">'
        + htmlUnitInner(it.unit.text, it.unit.tr, mode, !!it.heading, labels)
        + '</div></li>';
    }).join('');
    return '<ul class="mt-exp-list">' + lis + '</ul>';
  }

  function buildHtml(doc, rawPages, opts) {
    const o = opts || {};
    const mode = o.mode === 'tr-only' ? 'tr-only' : 'bilingual';
    const layout = o.htmlLayout === 'split' ? 'split' : 'stacked';
    const labels = resolveLabels(o.labels);
    const pages = selectPages(rawPages, o);
    const totalPages = Number(o.totalPages) || Number(doc && doc.pages) || pages.length || 1;
    const scopeLabel = resolveScopeLabel(doc, pages, o, labels);
    const title = String((doc && doc.title) || 'Document');

    const sections = pages.map((pg) => {
      const parts = [];
      if (totalPages > 1 || !pg.translated) {
        const hd = pg.translated
          ? fill(labels.pageHeading, { n: pg.n })
          : fill(labels.pageUntranslated, { n: pg.n });
        parts.push('<h2 class="mt-exp-page-hd">' + escHtml(hd) + '</h2>');
      }
      if (!pg.nodes.length && pg.unopenedScan) {
        parts.push('<p class="mt-exp-tr is-only is-untr">' + escHtml(labels.scanUnopened) + '</p>');
      } else {
        let seenRegion = 'body';
        for (const node of pg.nodes) {
          const region = (node && node.region) || 'body';
          if (region !== 'body' && region !== seenRegion) {
            const rLbl = region === 'header' ? labels.regionHeader : labels.regionFooter;
            parts.push('<p class="mt-exp-region">' + escHtml(rLbl) + '</p>');
          }
          seenRegion = region;
          if (node.type === 'table') {
            parts.push(htmlTable(node, mode, labels, false));
          } else if (node.type === 'code' || node.type === 'formula') {
            parts.push('<pre class="mt-exp-code"><code>' + escHtml(node.text || '') + '</code></pre>');
          } else if (node.type === 'list') {
            parts.push(htmlList(node.items, mode, labels));
          } else if (node.type === 'unit' && node.unit) {
            const cls = 'mt-exp-unit' + (node.quote ? ' mt-exp-quote' : '');
            parts.push('<div class="' + cls + '">' + htmlUnitInner(node.unit.text, node.unit.tr, mode, !!node.heading, labels) + '</div>');
          }
        }
      }
      return '<section class="mt-exp-page">' + parts.join('\n') + '</section>';
    }).join('\n');

    const html = '<!DOCTYPE html>\n'
      + '<html lang="' + escHtml(o.lang || 'zh-CN') + '">\n'
      + '<head>\n'
      + '<meta charset="UTF-8">\n'
      + '<meta name="viewport" content="width=device-width, initial-scale=1">\n'
      + '<title>' + escHtml(title) + '</title>\n'
      + '<style>\n' + HTML_CSS + '\n</style>\n'
      + '</head>\n'
      + '<body data-layout="' + escHtml(layout) + '">\n'
      + '<main class="mt-exp-doc">\n'
      + '<header class="mt-exp-head">\n'
      + '<h1>' + escHtml(title) + '</h1>\n'
      + '<p class="mt-exp-meta">' + escHtml(fill(labels.metaLine, { scope: scopeLabel })) + '</p>\n'
      + '</header>\n'
      + sections + '\n'
      + '</main>\n'
      + '</body>\n'
      + '</html>\n';

    const bytes = new TextEncoder().encode(html);
    return {
      filename: makeFilename(title, 'html'),
      mime: MIME_HTML,
      html,
      bytes,
      pageCount: pages.length,
    };
  }

  return {
    MIME_DOCX,
    MIME_HTML,
    formatPageRanges,
    makeFilename,
    normalizePage,
    buildDocx,
    buildHtml,
    _crc32: crc32,
    _escXml: escXml,
    _escHtml: escHtml,
  };
})();

if (typeof window !== 'undefined') window.DocExport = DocExport;
if (typeof module !== 'undefined' && module.exports) module.exports = DocExport;
