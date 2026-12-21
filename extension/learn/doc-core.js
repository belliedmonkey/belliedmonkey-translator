// learn/doc-core.js — 文档翻译的**纯逻辑**（domain-design §2.5 / learning-design §9.7）。
//
// 两个宿主（扩展页 learn/docs.html、App 的 #app-docs）共用；无 DOM、无存储、无网络，
// 跑得进 test/harness 的 vm。这里放的是「怎么把一份文件变成一页页的单元」与「读过的
// 句对要不要进语料」这两件最容易说错的事 —— 界面那一半（doc-view.js）只做渲染。
//
//   sniffKind          文件是什么（魔数优先，后缀其次）
//   docId              内容地址（大小 + 头尾采样），同一文件在两端得到同一个 id
//   paragraphsFromTextItems   pdf.js 文本项 → 行 → 段（无表格标记时的回落）
//   blocksFromStruct   带标记的 PDF 结构树 → 块（标题 / 段落 / 表）
//   blocksFromDocumentXml  docx 的 word/document.xml → 块（w:tbl 保持为表；w:numPr 记在段落上）
//   paginate / paginateBlocks
//   unitsFor           一页的块 → 引擎单元。表以单元格为原子，超页时不把格子拼起来
//   viewNodes          块 + 单元 → 阅读器节点（表仍是表）
//   sourceFor / draftFor / shouldWrite   进语料的形状与七条门（§9.7）
'use strict';

var DocCore = (() => {
  // 用户裁定（2026-09-11）：每页最多 10 句、每份最多 100 句进语料。不做设置键。
    const IR = 1;
    const MD_IR = 2;
  const CAPS = {
    PER_PAGE: 10, PER_DOC: 100,
    PAGE_MAX_CHARS: 1800, PAGE_MAX_PARAS: 60,   // docx / 文本分页
    PAGE_MAX_UNITS: 80, UNIT_SPLIT_CHARS: 1200,  // 每页单元上限；超长段按句切
    MAX_FILE_BYTES: 30 * 1024 * 1024, MAX_DOCS: 50,
    // 句长硬闸：BAND 是 taper 不是硬切（800 字段 salience≈0.577 仍过门），这里显式硬切。
    HARD_MAX_DENSE: 90, HARD_MAX_SPARSE: 330,
  };
  const has = (v) => !!String(v == null ? '' : v).trim();
  const DENSE = /[぀-ヿ㐀-䶿一-鿿가-힯฀-๿\u2E80-\u2FDF]/;
  const CJK_PUNCT = /[\u3000-\u303F\uFF01-\uFF60]/;
  // Chrome Skia / macOS PingFang SC emits Kangxi Radicals (U+2F00–U+2FDF) and CJK Radicals
  // Supplement (e.g. U+2EDA ⻚→页) in PDF text streams. Normalize them to standard CJK Unified
  // Ideographs without touching superscripts/fractions/ASCII (unlike full-string NFKC).
  const RADICAL_SUPP = {
    '\u2EC4': '\u8F66', '\u2EC8': '\u89C1', '\u2EC9': '\u8D1D', '\u2ED3': '\u957F', '\u2ED6': '\u95E8',
    '\u2ED9': '\u97E6', '\u2EDA': '\u9875', '\u2EDE': '\u98CE', '\u2EDF': '\u98DE', '\u2EE4': '\u9A6C',
    '\u2EE5': '\u9C7C', '\u2EE8': '\u9E1F', '\u2EE9': '\u9EA6', '\u2EEA': '\u9EC4', '\u2EEC': '\u9F50',
    '\u2EED': '\u9F7F', '\u2EEE': '\u9F99', '\u2EEF': '\u9F9F',
  };
  function normalizePdfRadicals(s) {
    if (!s || !/[\u2E80-\u2FDF]/.test(s)) return s;
    return s.replace(/[\u2F00-\u2FDF]/g, (c) => c.normalize('NFKC'))
      .replace(/[\u2E80-\u2EFF]/g, (c) => RADICAL_SUPP[c] || c);
  }

  // ─── 文件是什么 ─────────────────────────────────────────────────────
  function sniffKind(name, bytes) {
    const n = String(name || '').toLowerCase();
    const b = bytes && bytes.length ? bytes : null;
    const at = (i) => (b && b.length > i ? b[i] : -1);
    if (b && at(0) === 0x25 && at(1) === 0x50 && at(2) === 0x44 && at(3) === 0x46) return 'pdf';      // %PDF
    if (b && at(0) === 0x89 && at(1) === 0x50 && at(2) === 0x4e && at(3) === 0x47) return 'image';    // PNG
    if (b && at(0) === 0xff && at(1) === 0xd8) return 'image';                                          // JPEG
    if (b && at(0) === 0x52 && at(1) === 0x49 && at(2) === 0x46 && at(3) === 0x46 && at(8) === 0x57 && at(9) === 0x45 && at(10) === 0x42 && at(11) === 0x50) return 'image'; // WEBP
    if (b && at(0) === 0x50 && at(1) === 0x4b && at(2) === 0x03 && at(3) === 0x04) {                   // zip
      if (/\.docx$/.test(n)) return 'docx';
      if (/\.(pptx|xlsx|epub)$/.test(n)) return 'unsupported';
      return 'docx';   // 无后缀的 zip：当 docx 试，读不到 document.xml 再具名失败
    }
    if (b && at(0) === 0xd0 && at(1) === 0xcf && at(2) === 0x11 && at(3) === 0xe0) return 'unsupported'; // OLE (.doc/.xls/.ppt)
    if (/\.(pdf)$/.test(n)) return 'pdf';
    if (/\.(docx)$/.test(n)) return 'docx';
    if (/\.(png|jpe?g|webp)$/.test(n)) return 'image';
    if (/\.(txt|md|markdown|text)$/.test(n) || !/\.[a-z0-9]+$/.test(n)) return 'txt';
    return 'unsupported';
  }
  function isMarkdownName(name) {
    return /\.(md|markdown)$/i.test(String(name || ''));
  }

  // ─── 内容地址 ───────────────────────────────────────────────────────
  // 大小 + 前后各 4 KB 采样。整份哈希对 30 MB 的文件是浪费，而这三样足以让同一文件在两端
  // 得到同一个 id（来源管理按它分组、语料按它挂 anchor）。hash16 复用 LearnModel 的。
  function fnv16(s) {
    let h = 0x811c9dc5;
    for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
    let h2 = 0x811c9dc5 ^ s.length;
    for (let i = s.length - 1; i >= 0; i--) { h2 ^= s.charCodeAt(i); h2 = Math.imul(h2, 0x01000193) >>> 0; }
    return (h.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0'));
  }
  function docId(bytes, name) {
    const b = bytes || new Uint8Array(0);
    const head = Array.from(b.subarray(0, 4096)).join(',');
    const tail = Array.from(b.subarray(Math.max(0, b.length - 4096))).join(',');
    const s = b.length + '\0' + head + '\0' + tail;
    const h = (typeof LearnModel !== 'undefined' && LearnModel.hash16) ? LearnModel.hash16(s) : fnv16(s);
    return h;
  }
  function stripExt(name) { return String(name || '').replace(/\.[a-z0-9]+$/i, ''); }

  // ─── pdf.js 文本项 → 段落 ───────────────────────────────────────────
  // items: [{ str, transform: [a,b,c,d,x,y], width, height, hasEOL }]（getTextContent().items）。
  // 行 = y 相近（|dy| < 0.5 行高）的项按 x 排序拼起来；段 = 行距明显大于行高（> 1.45×）或
  // 空行处断开。页码行（纯数字、短）丢掉。无标签双栏页先按纵缝分栏再拼段，多列表格保持同行。
  // 带标记的表格走 blocksFromStruct；这里只接没有可用结构树的页。
  function joinTextLine(arr) {
    arr.sort((a, b) => a.x - b.x);
    let s = '';
    for (const it of arr) {
      const part = normalizePdfRadicals(it.str);
      if (!s) { s = part; continue; }
      const last = s.slice(-1);
      const first = part[0];
      const dense = (DENSE.test(last) && DENSE.test(first))
        || (CJK_PUNCT.test(last) && DENSE.test(first))
        || (DENSE.test(last) && CJK_PUNCT.test(first));
      s += (dense || /\s$/.test(s) || /^\s/.test(part) ? '' : ' ') + part;
    }
    return s.replace(/\s+/g, ' ').trim();
  }
  function percentileNum(xs, p) {
    if (!xs.length) return 0;
    const s = xs.slice().sort((a, b) => a - b);
    const idx = Math.min(s.length - 1, Math.max(0, Math.floor((s.length - 1) * p)));
    return s[idx];
  }
  function detectTwoColPdf(segs, medianH) {
    if (segs.length < 6) return null;
    let minX = Infinity, maxR = -Infinity;
    for (const s of segs) { if (s.x < minX) minX = s.x; if (s.r > maxR) maxR = s.r; }
    const span = maxR - minX;
    if (!(span > 0)) return null;
    const body = segs.filter((s) => s.w <= span * 0.58);
    if (body.length < 6) return null;
    const loX = minX + span * 0.30;
    const hiX = minX + span * 0.70;
    const cands = [];
    for (const s of body) {
      if (s.r >= loX && s.r <= hiX) cands.push(s.r + 0.01);
    }
    let best = null;
    for (const splitX of cands) {
      const left = [];
      const right = [];
      let bodyCross = 0;
      for (const s of body) {
        if (s.r <= splitX) left.push(s);
        else if (s.x >= splitX) right.push(s);
        else bodyCross++;
      }
      if (bodyCross > 0 || left.length < 3 || right.length < 3) continue;
      let leftMaxR = -Infinity, rightMinX = Infinity;
      let lMinY = Infinity, lMaxY = -Infinity, rMinY = Infinity, rMaxY = -Infinity;
      for (const s of left) {
        if (s.r > leftMaxR) leftMaxR = s.r;
        if (s.y < lMinY) lMinY = s.y;
        if (s.y > lMaxY) lMaxY = s.y;
      }
      for (const s of right) {
        if (s.x < rightMinX) rightMinX = s.x;
        if (s.y < rMinY) rMinY = s.y;
        if (s.y > rMaxY) rMaxY = s.y;
      }
      const gutter = rightMinX - leftMaxR;
      if (gutter < Math.max(medianH * 1.2, span * 0.02) || gutter > span * 0.35) continue;
      const overlapHi = Math.min(lMaxY, rMaxY);
      const overlapLo = Math.max(lMinY, rMinY);
      if (!(overlapHi > overlapLo)) continue;
      const leftIn = left.filter((s) => s.y >= overlapLo - medianH && s.y <= overlapHi + medianH);
      const rightIn = right.filter((s) => s.y >= overlapLo - medianH && s.y <= overlapHi + medianH);
      if (leftIn.length < 2 || rightIn.length < 2) continue;
      // Reject 3+ column tables: neither half should have >= 2 rows with multiple disjoint cells.
      const countMultiRows = (arr) => {
        const byRow = new Map();
        for (const s of arr) byRow.set(s.rowIdx, (byRow.get(s.rowIdx) || 0) + 1);
        let n = 0;
        for (const c of byRow.values()) if (c >= 2) n++;
        return n;
      };
      if (countMultiRows(leftIn) >= 2 || countMultiRows(rightIn) >= 2) continue;
      // Reject narrow 2-column key-value tables: both columns must carry wrapped prose width.
      const lW = percentileNum(leftIn.map((s) => s.w), 0.75);
      const rW = percentileNum(rightIn.map((s) => s.w), 0.75);
      if (lW < span * 0.22 || rW < span * 0.22) continue;
      const midX = (leftMaxR + rightMinX) / 2;
      const score = gutter - Math.abs(midX - (minX + span * 0.5)) * 0.1;
      if (!best || score > best.score) {
        best = { splitX: midX, leftMaxR, rightMinX, overlapHi, overlapLo, score };
      }
    }
    return best;
  }
  function linesToParagraphs(lines) {
    const paras = [];
    let cur = null;
    for (let i = 0; i < lines.length; i++) {
      const ln = lines[i];
      if (!ln.text || /^\d{1,4}$/.test(ln.text)) continue;   // 页码行
      const prev = i > 0 ? lines[i - 1] : null;
      const gap = prev ? (prev.y - ln.y) : 0;
      const newPara = !cur || !prev || gap > 1.45 * Math.max(prev.h, ln.h) || (ln.x - (cur.x || ln.x)) > 1.5 * ln.h;
      if (newPara) { cur = { text: ln.text, x: ln.x }; paras.push(cur); }
      else {
        const dense = DENSE.test(cur.text.slice(-1)) && DENSE.test(ln.text[0]);
        cur.text += (dense ? '' : ' ') + ln.text;
      }
    }
    return paras.map((p) => ({ text: p.text }));
  }
  function paragraphsFromTextItems(items) {
    const list = (items || []).filter((it) => it && typeof it.str === 'string' && it.str.trim() && Array.isArray(it.transform));
    if (!list.length) return [];
    const rows = list.map((it) => {
      const h = Math.abs(it.transform[3]) || Math.abs(it.height) || 10;
      const w = (typeof it.width === 'number' && it.width > 0) ? it.width : 0;
      return { str: it.str, x: it.transform[4], y: it.transform[5], h, w, r: it.transform[4] + w };
    });
    rows.sort((a, b) => (b.y - a.y) || (a.x - b.x));
    const lines = [];
    for (const r of rows) {
      const last = lines[lines.length - 1];
      if (last && Math.abs(last.y - r.y) < 0.5 * Math.max(last.h, r.h)) { last.items.push(r); last.h = Math.max(last.h, r.h); }
      else lines.push({ y: r.y, h: r.h, items: [r] });
    }
    const allSegs = [];
    const hs = [];
    for (let rowIdx = 0; rowIdx < lines.length; rowIdx++) {
      const ln = lines[rowIdx];
      ln.text = joinTextLine(ln.items);
      ln.x = ln.items[0].x;
      if (!ln.text || /^\d{1,4}$/.test(ln.text)) continue;
      hs.push(ln.h);
      // Merge adjacent runs on the same visual line into horizontal segments so multi-fragment
      // CJK runs (e.g. Kangxi radicals) stay one line while true column gutters split cleanly.
      let curSeg = null;
      for (const it of ln.items) {
        const itR = it.w > 0 ? it.r : (it.x + it.str.length * it.h * 0.5);
        if (curSeg && (it.x - curSeg.r) <= Math.max(curSeg.h, it.h) * 1.5) {
          curSeg.items.push(it);
          curSeg.r = Math.max(curSeg.r, itR);
          curSeg.h = Math.max(curSeg.h, it.h);
        } else {
          curSeg = { y: ln.y, h: it.h, x: it.x, r: itR, items: [it], rowIdx };
          allSegs.push(curSeg);
        }
      }
    }
    for (const sg of allSegs) {
      sg.text = joinTextLine(sg.items);
      sg.w = Math.max(0, sg.r - sg.x);
    }
    const medianH = medianNum(hs) || 10;
    const split = detectTwoColPdf(allSegs.filter((s) => s.text && !/^\d{1,4}$/.test(s.text)), medianH);
    if (!split) return linesToParagraphs(lines);

    const mergeRowSegs = (arr) => {
      const byRow = new Map();
      for (const s of arr) {
        let g = byRow.get(s.rowIdx);
        if (!g) { g = { y: s.y, h: s.h, items: [] }; byRow.set(s.rowIdx, g); }
        g.items.push(...s.items);
        g.h = Math.max(g.h, s.h);
      }
      const out = [...byRow.values()].sort((a, b) => b.y - a.y);
      for (const ln of out) { ln.text = joinTextLine(ln.items); ln.x = ln.items[0].x; }
      return out;
    };

    const above = [];
    const rest = [];
    for (const s of allSegs) {
      if (!s.text || /^\d{1,4}$/.test(s.text)) continue;
      if (s.y > split.overlapHi + medianH * 0.8) above.push(s);
      else rest.push(s);
    }

    // Split rest on any spanning line crossing the gutter so full-width subheadings/footers
    // stay ordered while unequal-length left/right columns never reorder trailing left lines.
    const spanning = rest.filter((s) => s.x < split.leftMaxR && s.r > split.rightMinX)
      .sort((a, b) => b.y - a.y);
    const out = [];
    if (above.length) out.push(...linesToParagraphs(mergeRowSegs(above)));
    const emitBand = (band) => {
      const lCol = band.filter((s) => s.r <= split.splitX);
      const rCol = band.filter((s) => s.x >= split.splitX);
      if (lCol.length) out.push(...linesToParagraphs(mergeRowSegs(lCol)));
      if (rCol.length) out.push(...linesToParagraphs(mergeRowSegs(rCol)));
    };
    if (!spanning.length) {
      emitBand(rest);
    } else {
      const nonSpan = rest.filter((s) => !(s.x < split.leftMaxR && s.r > split.rightMinX));
      let hi = Infinity;
      for (const sp of spanning) {
        emitBand(nonSpan.filter((s) => s.y < hi && s.y > sp.y));
        out.push(...linesToParagraphs(mergeRowSegs([sp])));
        hi = sp.y;
      }
      emitBand(nonSpan.filter((s) => s.y < hi));
    }
    return out;
  }

  // ─── 结构 IR（BEL-317）──────────────────────────────────────────────
  // 块：{ kind: 'heading'|'paragraph'|'table', id, text?, heading?, region?, rows?, list? }。
  // list（BEL-343）只挂在段落 / 标题上：{ numId, ilvl, fmt:'bullet'|'decimal', marker }。
  // 编号是阅读器的标记，不写进单元 text。表的格子是一等对象。
  // 这里不引入 Docling / Marker 权重，也不引入 PyMuPDF。
  function unescapeXml(s) {
    return String(s || '').replace(/&(lt|gt|amp|quot|apos|#x[0-9a-fA-F]+|#\d+);/g, (m, k) => {
      if (k === 'lt') return '<'; if (k === 'gt') return '>'; if (k === 'amp') return '&'; if (k === 'quot') return '"'; if (k === 'apos') return "'";
      return String.fromCodePoint(k[1] === 'x' ? parseInt(k.slice(2), 16) : parseInt(k.slice(1), 10));
    });
  }
  function tagAt(xml, i, name) {
    if (xml.charCodeAt(i) !== 60) return false;
    if (xml.slice(i + 1, i + 1 + name.length) !== name) return false;
    const c = xml.charCodeAt(i + 1 + name.length);
    return c === 62 || c === 47 || c === 32 || c === 9 || c === 10 || c === 13;
  }
  function findTag(xml, name, from) {
    let i = from || 0;
    while (i < xml.length) {
      const j = xml.indexOf('<' + name, i);
      if (j < 0) return -1;
      if (tagAt(xml, j, name)) return j;
      i = j + 2;
    }
    return -1;
  }
  // 自闭合标签（<w:p …/>，斜线前可以有空白）没有配对的结束标签。
  // 只看起点不够：文本框画在段落里面，内层空段也是自闭合的。把它当成开标签
  // 会让深度一直留到文件末尾，spanOf 返回 null，整份 document.xml 在这里停住。
  function tagGt(xml, start) { return xml.indexOf('>', start); }
  function selfCloses(xml, start, gt) {
    let i = gt - 1;
    while (i > start) {
      const c = xml.charCodeAt(i);
      if (c === 32 || c === 9 || c === 10 || c === 13) { i--; continue; }
      return c === 47;
    }
    return false;
  }
  function spanOf(xml, start, name) {
    const gt = tagGt(xml, start);
    if (gt < 0) return null;
    if (selfCloses(xml, start, gt)) return [start, gt + 1];
    const close = '</' + name + '>';
    let depth = 1;
    let i = gt + 1;
    while (i < xml.length && depth) {
      const nextOpen = findTag(xml, name, i);
      const nextClose = xml.indexOf(close, i);
      if (nextClose < 0) return null;
      if (nextOpen >= 0 && nextOpen < nextClose) {
        const gt2 = tagGt(xml, nextOpen);
        if (gt2 < 0) return null;
        if (!selfCloses(xml, nextOpen, gt2)) depth++;
        i = gt2 + 1;
      } else {
        depth--;
        i = nextClose + close.length;
        if (!depth) return [start, i];
      }
    }
    return null;
  }
  function stripTag(xml, name) {
    let out = '';
    let i = 0;
    while (i < xml.length) {
      const j = findTag(xml, name, i);
      if (j < 0) { out += xml.slice(i); break; }
      out += xml.slice(i, j);
      const sp = spanOf(xml, j, name);
      if (!sp) { out += xml.slice(j); break; }
      i = sp[1];
    }
    return out;
  }
  function textFromXml(xml) {
    let text = '';
    const tok = /<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:tab\s*\/>|<w:br(?:\s[^>]*)?\/>|<w:cr\s*\/>/g;
    let t;
    while ((t = tok.exec(xml))) {
      const s = t[0];
      if (s.startsWith('<w:tab')) text += ' ';
      else if (s.startsWith('<w:br') || s.startsWith('<w:cr')) text += '\n';
      else if (t[1] != null) text += unescapeXml(t[1]);
    }
    return text.replace(/[ \t]+/g, ' ').replace(/ *\n */g, '\n').trim();
  }
  function textFromParagraphs(xml) {
    const parts = [];
    let i = 0;
    while (i < xml.length) {
      const p = findTag(xml, 'w:p', i);
      if (p < 0) break;
      const sp = spanOf(xml, p, 'w:p');
      if (!sp) break;
      const text = textFromXml(xml.slice(p, sp[1]));
      if (text) parts.push(text);
      i = sp[1];
    }
    return parts.join('\n').trim();
  }
  function paragraphBlock(xml) {
    const style = /<w:pStyle\s+w:val="([^"]*)"/.exec(xml);
    const outline = /<w:outlineLvl\s+w:val="(\d+)"/.exec(xml);
    const heading = !!(style && /^(heading|title)/i.test(style[1])) || !!(outline && Number(outline[1]) <= 8);
    const pageBreak = /<w:lastRenderedPageBreak\s*\/>/.test(xml) || /<w:br\b[^>]*w:type="page"/.test(xml);
    return { text: textFromXml(xml), heading, level: heading ? (outline ? Number(outline[1]) + 1 : 1) : 0, pageBreak };
  }
  // w:numId 0（或缺失）不是列表。ilvl 缺省 0。属性顺序不固定。
  function numPrOf(xml) {
    const pr = /<w:numPr\b[^>]*>[\s\S]*?<\/w:numPr>/.exec(xml);
    if (!pr) return null;
    const numIdM = /<w:numId\b[^>]*w:val="(\d+)"/.exec(pr[0]);
    if (!numIdM) return null;
    const numId = parseInt(numIdM[1], 10);
    if (!numId) return null;
    const ilvlM = /<w:ilvl\b[^>]*w:val="(\d+)"/.exec(pr[0]);
    return { numId, ilvl: ilvlM ? parseInt(ilvlM[1], 10) : 0 };
  }
  function parseLvl(xml) {
    const ilvlM = /<w:lvl\b[^>]*w:ilvl="(\d+)"/.exec(xml);
    const fmtM = /<w:numFmt\b[^>]*w:val="([^"]*)"/.exec(xml);
    const textM = /<w:lvlText\b[^>]*w:val="([^"]*)"/.exec(xml);
    const startM = /<w:start\b[^>]*w:val="(\d+)"/.exec(xml);
    return {
      ilvl: ilvlM ? parseInt(ilvlM[1], 10) : 0,
      fmt: fmtM ? fmtM[1] : 'decimal',
      text: textM ? unescapeXml(textM[1]) : '',
      start: startM ? parseInt(startM[1], 10) : 1,
    };
  }
  // numbering.xml：abstractNum → 各级 numFmt / lvlText；numId → abstractNum，可被 lvlOverride 改写。
  function parseNumbering(xml) {
    const src = String(xml || '');
    const abstracts = new Map();
    let i = 0;
    while (i < src.length) {
      const a = findTag(src, 'w:abstractNum', i);
      if (a < 0) break;
      const sp = spanOf(src, a, 'w:abstractNum');
      if (!sp) break;
      const chunk = src.slice(a, sp[1]);
      const idM = /<w:abstractNum\b[^>]*w:abstractNumId="(\d+)"/.exec(chunk);
      const levels = {};
      let j = 0;
      while (j < chunk.length) {
        const lv = findTag(chunk, 'w:lvl', j);
        if (lv < 0) break;
        const lsp = spanOf(chunk, lv, 'w:lvl');
        if (!lsp) break;
        const lvl = parseLvl(chunk.slice(lv, lsp[1]));
        levels[lvl.ilvl] = lvl;
        j = lsp[1];
      }
      if (idM) abstracts.set(idM[1], levels);
      i = sp[1];
    }
    const nums = new Map();
    i = 0;
    while (i < src.length) {
      const n = findTag(src, 'w:num', i);
      if (n < 0) break;
      const sp = spanOf(src, n, 'w:num');
      if (!sp) break;
      const chunk = src.slice(n, sp[1]);
      const numIdM = /<w:num\b[^>]*w:numId="(\d+)"/.exec(chunk);
      const absM = /<w:abstractNumId\b[^>]*w:val="(\d+)"/.exec(chunk);
      if (numIdM && absM && numIdM[1] !== '0') {
        const levels = {};
        const base = abstracts.get(absM[1]) || {};
        for (const k of Object.keys(base)) levels[k] = Object.assign({}, base[k]);
        let j = 0;
        while (j < chunk.length) {
          const o = findTag(chunk, 'w:lvlOverride', j);
          if (o < 0) break;
          const osp = spanOf(chunk, o, 'w:lvlOverride');
          if (!osp) break;
          const ox = chunk.slice(o, osp[1]);
          const ilvlM = /<w:lvlOverride\b[^>]*w:ilvl="(\d+)"/.exec(ox);
          const ilvl = ilvlM ? parseInt(ilvlM[1], 10) : 0;
          const startM = /<w:startOverride\b[^>]*w:val="(\d+)"/.exec(ox);
          const lv = findTag(ox, 'w:lvl', 0);
          if (lv >= 0) {
            const lsp = spanOf(ox, lv, 'w:lvl');
            if (lsp) levels[ilvl] = parseLvl(ox.slice(lv, lsp[1]));
          } else if (startM) {
            const prev = levels[ilvl] || { fmt: 'decimal', text: '%' + (ilvl + 1) + '.', start: 1 };
            levels[ilvl] = Object.assign({}, prev, { start: parseInt(startM[1], 10) });
          }
          j = osp[1];
        }
        nums.set(numIdM[1], levels);
      }
      i = sp[1];
    }
    return nums;
  }
  function levelDef(numbering, numId, ilvl) {
    const levels = numbering && numbering.get(String(numId));
    if (levels && levels[ilvl]) return levels[ilvl];
    return { fmt: 'decimal', text: '%' + (ilvl + 1) + '.', start: 1 };
  }
  // 符号字体的项目符号（U+F0B7 等）在阅读器里不是字。ilvl 0 画实心，更深画空心。
  function visibleBullet(lvlText, ilvl) {
    const t = String(lvlText || '').trim();
    if (t && !/%[1-9]/.test(t) && !/[\uE000-\uF8FF]/.test(t)) return t;
    return ilvl > 0 ? '○' : '●';
  }
  function paintDecimal(tmpl, ilvl, counts) {
    const src = tmpl && /%[1-9]/.test(tmpl) ? tmpl : ('%' + (ilvl + 1) + '.');
    return src.replace(/%([1-9])/g, (_, n) => String(counts[parseInt(n, 10) - 1] || 0));
  }
  function listFor(numPr, numbering, counters) {
    if (!numPr) return null;
    const def = levelDef(numbering, numPr.numId, numPr.ilvl);
    if (String(def.fmt || '').toLowerCase() === 'none') return null;
    const ilvl = numPr.ilvl;
    let counts = counters.get(numPr.numId);
    if (!counts) { counts = []; counters.set(numPr.numId, counts); }
    for (let k = ilvl + 1; k < counts.length; k++) counts[k] = null;
    const start = def.start || 1;
    counts[ilvl] = counts[ilvl] == null ? start : counts[ilvl] + 1;
    for (let k = 0; k < ilvl; k++) if (counts[k] == null) counts[k] = 1;
    const fmt = String(def.fmt || '').toLowerCase() === 'bullet' ? 'bullet' : 'decimal';
    const marker = fmt === 'bullet' ? visibleBullet(def.text, ilvl) : paintDecimal(def.text, ilvl, counts);
    return { numId: numPr.numId, ilvl, fmt, marker };
  }
  function vMergeOf(tcXml) {
    const pr = /<w:tcPr\b[^>]*>[\s\S]*?<\/w:tcPr>/.exec(tcXml);
    if (!pr) return null;
    const vm = /<w:vMerge\b([^>]*)\/?>/.exec(pr[0]);
    if (!vm) return null;
    const val = /w:val="([^"]*)"/.exec(vm[1] || '');
    if (val && val[1] === 'restart') return 'restart';
    return 'continue';
  }
  function parseTable(xml) {
    const rawRows = [];
    let i = 0;
    while (i < xml.length) {
      const tr = findTag(xml, 'w:tr', i);
      if (tr < 0) break;
      const sp = spanOf(xml, tr, 'w:tr');
      if (!sp) break;
      rawRows.push(xml.slice(tr, sp[1]));
      i = sp[1];
    }
    const grid = [];
    rawRows.forEach((trXml, r) => {
      const trPr = (/<w:trPr\b[^>]*>[\s\S]*?<\/w:trPr>/.exec(trXml) || [''])[0];
      const headerM = /<w:tblHeader\b([^>]*)\/?>/.exec(trPr);
      const header = !!headerM && !/w:val="(?:0|false|off)"/i.test(headerM[1] || '');
      const beforeM = /<w:gridBefore\s+w:val="(\d+)"/.exec(trPr);
      const gridBefore = beforeM ? (parseInt(beforeM[1], 10) || 0) : 0;
      const tcs = [];
      let j = 0;
      while (j < trXml.length) {
        const tc = findTag(trXml, 'w:tc', j);
        if (tc < 0) break;
        const sp = spanOf(trXml, tc, 'w:tc');
        if (!sp) break;
        tcs.push(trXml.slice(tc, sp[1]));
        j = sp[1];
      }
      grid[r] = grid[r] || [];
      let c = gridBefore;
      for (const tcXml of tcs) {
        while (grid[r][c]) c++;
        const pr = (/<w:tcPr\b[^>]*>[\s\S]*?<\/w:tcPr>/.exec(tcXml) || [''])[0];
        const spanM = /<w:gridSpan\s+w:val="(\d+)"/.exec(pr);
        const colspan = spanM ? Math.max(1, parseInt(spanM[1], 10) || 1) : 1;
        if (vMergeOf(tcXml) === 'continue') {
          let origin = null;
          for (let rr = r - 1; rr >= 0 && !origin; rr--) {
            const slot = grid[rr] && grid[rr][c];
            if (slot && slot !== 'covered') origin = slot;
          }
          if (origin) origin.rowspan += 1;
          for (let k = 0; k < colspan; k++) grid[r][c + k] = 'covered';
          c += colspan;
          continue;
        }
        const nested = [];
        let stripped = '';
        let cursor = 0;
        while (cursor < tcXml.length) {
          const nt = findTag(tcXml, 'w:tbl', cursor);
          if (nt < 0) { stripped += tcXml.slice(cursor); break; }
          stripped += tcXml.slice(cursor, nt);
          const nsp = spanOf(tcXml, nt, 'w:tbl');
          if (!nsp) { stripped += tcXml.slice(nt); break; }
          nested.push(parseTable(tcXml.slice(nt, nsp[1])));
          cursor = nsp[1];
        }
        const cell = {
          row: r, col: c, colspan, rowspan: 1, header,
          text: textFromParagraphs(stripped),
          nested: nested.length ? nested : undefined,
        };
        grid[r][c] = cell;
        for (let k = 1; k < colspan; k++) grid[r][c + k] = 'covered';
        c += colspan;
      }
    });
    return { kind: 'table', region: 'body', rows: grid.map((row) => ({ cells: (row || []).filter((x) => x && x !== 'covered') })) };
  }
  function blocksFromDocumentXml(xml, numberingXml) {
    let src = stripTag(stripTag(String(xml || ''), 'w:del'), 'mc:Fallback');
    const numbering = parseNumbering(numberingXml);
    const counters = new Map();
    const blocks = [];
    let pendingBreak = false;
    let i = 0;
    while (i < src.length) {
      const p = findTag(src, 'w:p', i);
      const t = findTag(src, 'w:tbl', i);
      if (p < 0 && t < 0) break;
      if (t >= 0 && (p < 0 || t < p)) {
        const sp = spanOf(src, t, 'w:tbl');
        if (!sp) break;
        const table = parseTable(src.slice(t, sp[1]));
        table.pageBreak = pendingBreak;
        pendingBreak = false;
        blocks.push(table);
        i = sp[1];
      } else {
        const sp = spanOf(src, p, 'w:p');
        if (!sp) break;
        const slice = src.slice(p, sp[1]);
        const para = paragraphBlock(slice);
        i = sp[1];
        if (!para.text && !para.pageBreak) continue;
        if (!para.text) { pendingBreak = true; continue; }
        const block = {
          kind: para.heading ? 'heading' : 'paragraph',
          text: para.text,
          heading: para.heading,
          level: para.level || undefined,
          region: 'body',
          pageBreak: para.pageBreak || pendingBreak,
        };
        const list = listFor(numPrOf(slice), numbering, counters);
        if (list) block.list = list;
        blocks.push(block);
        pendingBreak = false;
      }
    }
    return blocks;
  }
  // ─── Markdown 块级解析（§2.5 Rule 9，BEL-346 B-11）─────────────────────
  // 把块级 Markdown 语法（标题、列表、引用、分隔线、围栏代码块）转成结构化 IR，
  // 绝不把原始 `#`/`##`/`-`/`>`/`---`/``` 传给译文或学习语料（复习卡与干扰项）。
  function joinWrappedLines(lines) {
    let out = '';
    for (const raw of lines) {
      const s = String(raw || '').trim();
      if (!s) continue;
      if (!out) { out = s; continue; }
      const last = out.charAt(out.length - 1);
      const first = s.charAt(0);
      out += (DENSE.test(last) && DENSE.test(first)) ? s : (' ' + s);
    }
    return out;
  }
  function mdIndentWidth(ws) {
    return String(ws || '').replace(/\t/g, '    ').length;
  }
  function isMdThematicBreak(line) {
    return /^[ \t]{0,3}(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})$/.test(line);
  }
  function parseMdAtxHeading(line) {
    const m = line.match(/^[ \t]{0,3}(#{1,6})(?:[ \t]+(.*)|[ \t]*)$/);
    if (!m) return null;
    const text = String(m[2] || '').replace(/[ \t]+#+[ \t]*$/, '').trim();
    return { level: m[1].length, text };
  }
  function parseMdListItem(line) {
    let m = line.match(/^([ \t]*)([-*+])[ \t]+(.*)$/);
    if (m) return { indent: mdIndentWidth(m[1]), fmt: 'bullet', num: null, text: m[3].trim() };
    m = line.match(/^([ \t]*)(\d{1,9})([.)])[ \t]+(.*)$/);
    if (m) return { indent: mdIndentWidth(m[1]), fmt: 'decimal', num: m[2], text: m[4].trim() };
    return null;
  }
  function parseMdFenceOpen(line) {
    const m = line.match(/^[ \t]{0,3}(`{3,}|~{3,})[ \t]*(.*)$/);
    if (!m) return null;
    const char = m[1].charAt(0);
    const info = String(m[2] || '').trim();
    if (char === '`' && info.indexOf('`') !== -1) return null; // inline backtick span, not a fence
    return { char, len: m[1].length, lang: info.split(/\s+/)[0] || '' };
  }
  function isMdFenceClose(line, fence) {
    const re = new RegExp('^[ \\t]{0,3}' + (fence.char === '`' ? '`' : '~') + '{' + fence.len + ',}[ \\t]*$');
    return re.test(line);
  }
  function blocksFromMarkdown(rawText) {
    let src = String(rawText == null ? '' : rawText);
    if (src.charCodeAt(0) === 0xfeff) src = src.slice(1);
    const lines = src.split(/\r?\n/);
    const blocks = [];
    let fence = null;
    let buf = null; // { lines, quote, list }
    let indentStack = [];
    let listRunId = 0;

    function flushBuf() {
      if (!buf) return;
      const text = joinWrappedLines(buf.lines);
      if (text) {
        const b = { kind: 'paragraph', text, heading: false, region: 'body' };
        if (buf.quote) b.quote = true;
        if (buf.list) b.list = buf.list;
        blocks.push(b);
      }
      buf = null;
    }
    function resetList() {
      indentStack = [];
    }
    function flushFence() {
      if (!fence) return;
      const body = fence.lines.join('\n').replace(/\n+$/, '');
      if (body.trim()) {
        blocks.push({ kind: 'code', text: body, lang: fence.lang || '', region: 'body' });
      }
      fence = null;
    }
    function pushHeading(level, text, quote) {
      const clean = String(text || '').trim();
      if (!clean) return;
      const b = { kind: 'heading', text: clean, heading: true, level, region: 'body' };
      if (quote) b.quote = true;
      blocks.push(b);
    }

    for (let i = 0; i < lines.length; i++) {
      const rawLine = lines[i];
      if (fence) {
        if (isMdFenceClose(rawLine, fence)) flushFence();
        else fence.lines.push(rawLine);
        continue;
      }

      const openF = parseMdFenceOpen(rawLine);
      if (openF) {
        flushBuf();
        resetList();
        fence = { char: openF.char, len: openF.len, lang: openF.lang, lines: [] };
        continue;
      }

      let quote = false;
      let line = rawLine;
      const qm = rawLine.match(/^[ \t]{0,3}(?:>[ \t]?)+(.*)$/);
      if (qm) {
        quote = true;
        line = qm[1];
      }

      if (!line.trim()) {
        flushBuf();
        continue;
      }

      // Setext heading underline (=== or ---) promotes an immediately preceding plain paragraph.
      if (buf && !buf.list && buf.quote === quote) {
        const sm = line.match(/^[ \t]{0,3}(={2,}|-{2,})[ \t]*$/);
        if (sm) {
          const text = joinWrappedLines(buf.lines);
          buf = null;
          resetList();
          pushHeading(sm[1].charAt(0) === '=' ? 1 : 2, text, quote);
          continue;
        }
      }

      if (isMdThematicBreak(line)) {
        flushBuf();
        resetList();
        continue;
      }

      const atx = parseMdAtxHeading(line);
      if (atx) {
        flushBuf();
        resetList();
        pushHeading(atx.level, atx.text, quote);
        continue;
      }

      const li = parseMdListItem(line);
      if (li) {
        flushBuf();
        if (!indentStack.length) listRunId++;
        while (indentStack.length > 0 && li.indent < indentStack[indentStack.length - 1]) indentStack.pop();
        if (!indentStack.length || li.indent > indentStack[indentStack.length - 1]) indentStack.push(li.indent);
        const ilvl = indentStack.length - 1;
        const marker = li.fmt === 'bullet' ? (ilvl > 0 ? '○' : '●') : (li.num + '.');
        buf = {
          lines: li.text ? [li.text] : [],
          quote,
          list: { numId: listRunId, ilvl, fmt: li.fmt, marker },
        };
        continue;
      }

      // Continuation of an open paragraph / list item (matching quote level)
      if (buf && buf.quote === quote) {
        buf.lines.push(line.trim());
        continue;
      }
      flushBuf();
      resetList();
      buf = { lines: [line.trim()], quote, list: null };
    }

    flushFence();
    flushBuf();
    return blocks;
  }
  function roleOf(n) {
    const r = n && n.role;
    let s = '';
    if (typeof r === 'string') s = r;
    else if (r && typeof r.name === 'string') s = r.name;
    else if (r) s = String(r);
    const slash = s.lastIndexOf('/');
    if (slash >= 0) s = s.slice(slash + 1);
    return s.toLowerCase();
  }
  function joinRuns(runs) {
    let s = '';
    let prev = null;
    for (const r of runs || []) {
      const str = r && r.str ? normalizePdfRadicals(String(r.str)) : '';
      if (!str) continue;
      if (!s) { s = str; prev = r; continue; }
      const y0 = prev && typeof prev.y === 'number' ? prev.y : null;
      const y1 = typeof r.y === 'number' ? r.y : null;
      const same = y0 != null && y1 != null && Math.abs(y0 - y1) < 1.5;
      if (same || /\s$/.test(s) || /^\s/.test(str)) s += str;
      else if (DENSE.test(s.slice(-1)) && DENSE.test(str[0])) s += str;
      else s += ' ' + str;
      prev = r;
    }
    return s.replace(/[ \t]{2,}/g, ' ').trim();
  }
  // 非空白文字的墨迹。空白跑是格内留白，不拿来定列。缺宽度或旋转的跑不算。
  function inkOf(runs) {
    let L = Infinity, R = -Infinity;
    for (const r of runs || []) {
      if (!r || typeof r.x !== 'number' || typeof r.w !== 'number' || !(r.w > 0)) continue;
      if (!/\S/.test(r.str || '')) continue;
      L = Math.min(L, r.x);
      R = Math.max(R, r.x + r.w);
    }
    if (!(R > L)) return null;
    return { L: L, R: R, C: (L + R) / 2 };
  }
  function medianNum(xs) {
    const s = xs.slice().sort((a, b) => a - b);
    const n = s.length;
    if (!n) return null;
    if (n % 2) return s[(n - 1) / 2];
    return (s[n / 2 - 1] + s[n / 2]) / 2;
  }
  // 同一列在众数行或最宽一致行上的内容中心。中心不严格从左到右，这张网格作废。
  function columnCenters(width, counts, inks) {
    const cols = [];
    for (let i = 0; i < width; i++) {
      const cs = [];
      for (let r = 0; r < counts.length; r++) {
        if (counts[r] !== width) continue;
        const ink = inks[r][i];
        if (ink) cs.push(ink.C);
      }
      if (!cs.length) return null;
      cols.push(medianNum(cs));
    }
    for (let i = 1; i < cols.length; i++) {
      if (!(cols[i] > cols[i - 1] + 1)) return null;
    }
    return cols;
  }
  function chooseColumnGrid(counts, inks) {
    if (!counts.length) return null;
    const freq = new Map();
    for (const n of counts) freq.set(n, (freq.get(n) || 0) + 1);
    const ranked = [...freq.entries()].sort((a, b) => b[1] - a[1] || b[0] - a[0]);
    const mode = ranked[0][0];
    const modeTied = ranked.length > 1 && ranked[1][1] === ranked[0][1];
    const widest = counts.reduce((a, b) => Math.max(a, b), 0);
    const cand = [];
    if (!modeTied && freq.get(mode) >= 2) cand.push(mode);
    if (freq.get(widest) >= 2 && !cand.includes(widest)) cand.push(widest);
    cand.sort((a, b) => b - a);
    for (const width of cand) {
      const centers = columnCenters(width, counts, inks);
      if (centers) return centers;
    }
    return null;
  }
  // 短行的墨迹必须把列中心切成互不重叠、首尾相接的连续段，否则这一行保持 1。
  function assignShortRow(rowInk, centers) {
    const hits = [];
    for (let i = 0; i < rowInk.length; i++) {
      const ink = rowInk[i];
      if (!ink) return null;
      const h = [];
      for (let c = 0; c < centers.length; c++) {
        const x = centers[c];
        if (x >= ink.L - 1 && x <= ink.R + 1) h.push(c);
      }
      if (!h.length) return null;
      for (let k = 1; k < h.length; k++) if (h[k] !== h[k - 1] + 1) return null;
      hits.push(h);
    }
    let expect = 0;
    const spans = [];
    for (const h of hits) {
      if (h[0] !== expect) return null;
      spans.push(h.length);
      expect = h[h.length - 1] + 1;
    }
    if (expect !== centers.length) return null;
    if (spans.every((s) => s === 1)) return null;
    return spans;
  }
  function blocksFromStruct(tree, items, pageNo) {
    const texts = new Map();
    const stack = [];
    const ARTIFACT = Symbol('artifact');
    function curMcid() {
      for (let i = stack.length - 1; i >= 0; i--) {
        if (stack[i] === ARTIFACT) return null;
        if (stack[i]) return stack[i];
      }
      return null;
    }
    for (const it of items || []) {
      if (!it) continue;
      if (it.type === 'beginMarkedContentProps' || it.type === 'beginMarkedContent') {
        if (it.id) {
          stack.push(it.id);
        } else {
          const tag = typeof it.tag === 'string' ? it.tag.replace(/^\//, '').toLowerCase() : '';
          stack.push(tag === 'artifact' ? ARTIFACT : null);
        }
        continue;
      }
      if (it.type === 'endMarkedContent') { stack.pop(); continue; }
      if (typeof it.str !== 'string') continue;
      const id = curMcid();
      if (!id) continue;
      let bucket = texts.get(id);
      if (!bucket) { bucket = []; texts.set(id, bucket); }
      const trn = Array.isArray(it.transform) ? it.transform : null;
      const y = trn ? trn[5] : undefined;
      const rotated = trn && (Math.abs(trn[1] || 0) > 0.2 || Math.abs(trn[2] || 0) > 0.2);
      const x = trn && !rotated && typeof trn[4] === 'number' ? trn[4] : undefined;
      bucket.push({
        str: it.str,
        y: typeof y === 'number' ? y : undefined,
        x: typeof x === 'number' ? x : undefined,
        w: typeof it.width === 'number' ? it.width : undefined,
      });
    }
    function piecesOf(n) {
      if (!n) return [];
      if (n.type === 'content') return texts.get(n.id) || [];
      const out = [];
      for (const c of n.children || []) out.push(...piecesOf(c));
      return out;
    }
    function hasContent(n) {
      if (!n) return false;
      if (n.type === 'content') return true;
      for (const c of n.children || []) if (hasContent(c)) return true;
      return false;
    }
    function rowsOf(n, acc) {
      const role = roleOf(n);
      if (role === 'tr') { acc.push(n); return; }
      for (const c of n.children || []) {
        const r = roleOf(c);
        if (r === 'tr' || r === 'thead' || r === 'tbody' || r === 'tfoot') rowsOf(c, acc);
      }
    }
    // pdf.js 只在属主为 Table、且整数大于 1 时把 ColSpan/RowSpan 写成 colSpan/rowSpan。
    // 缺属性、不是整数、小于 2、或大于 256，都保持 1。任一格有真实跨度时，整表不改写 colspan。
    // 整表都没有真实跨度时，短行才按墨迹对齐到列中心。推出来的 colspan 不写回节点。
    // 整表都没有整数 RowSpan 时，没有内容子节点的格子才可能是纵向延续（见 absorbVacantContinuations）。
    function structSpan(node, camel, pascal) {
      if (!node) return 1;
      const raw = node[camel] != null ? node[camel] : node[pascal];
      if (!Number.isInteger(raw) || raw < 2 || raw > 256) return 1;
      return raw;
    }
    function tableBlock(n) {
      const trs = [];
      rowsOf(n, trs);
      const anyTh = trs.some((tr) => (tr.children || []).some((c) => roleOf(c) === 'th'));
      const grid = [];
      const inks = [];
      const vacant = new Set();
      let anyReal = false;
      let anyRealRow = false;
      trs.forEach((tr, ri) => {
        const cells = (tr.children || []).filter((c) => roleOf(c) === 'td' || roleOf(c) === 'th');
        grid[ri] = grid[ri] || [];
        inks[ri] = [];
        let c = 0;
        for (const cellNode of cells) {
          while (grid[ri][c]) c++;
          const rawCol = structSpan(cellNode, 'colSpan', 'ColSpan');
          const rawRow = structSpan(cellNode, 'rowSpan', 'RowSpan');
          if (rawCol > 1 || rawRow > 1) anyReal = true;
          if (rawRow > 1) anyRealRow = true;
          const colspan = rawCol;
          const rowspan = Math.min(rawRow, trs.length - ri);
          const pieces = piecesOf(cellNode);
          const cell = {
            row: ri, col: c, colspan, rowspan,
            header: roleOf(cellNode) === 'th' || (!anyTh && ri === 0),
            text: joinRuns(pieces),
          };
          if (!hasContent(cellNode)) vacant.add(cell);
          inks[ri].push(inkOf(pieces));
          grid[ri][c] = cell;
          for (let rr = ri; rr < ri + rowspan; rr++) {
            grid[rr] = grid[rr] || [];
            for (let k = 0; k < colspan; k++) {
              if (rr === ri && k === 0) continue;
              if (!grid[rr][c + k]) grid[rr][c + k] = 'covered';
            }
          }
          c += colspan;
        }
      });
      if (!anyReal) {
        const centers = chooseColumnGrid(inks.map((row) => row.length), inks);
        if (centers) {
          inks.forEach((rowInk, ri) => {
            if (rowInk.length >= centers.length) return;
            const spans = assignShortRow(rowInk, centers);
            if (!spans) return;
            const row = (grid[ri] || []).filter((x) => x && x !== 'covered');
            if (row.length !== spans.length) return;
            let col = 0;
            for (let i = 0; i < row.length; i++) {
              row[i].colspan = spans[i];
              row[i].col = col;
              col += spans[i];
            }
          });
        }
      }
      // 源里没有整数 RowSpan 时，Word 常把纵向合并的延续格写成一个没有内容子节点的 TD。
      // 它和正上方同一列、同一 colspan、并且 rowspan 正好接到这一行的格子合成一个 rowspan。
      // 只有空白跑的格子有内容子节点，留在原处。墨迹 colspan 先算完，延续格仍算进行宽。
      // 已经抄到整数 RowSpan 的表不再推断。不写回结构节点。无结构树的画线表不进这里。
      if (!anyRealRow) {
        const covering = (row, col) => {
          if (!row) return null;
          for (const x of row) {
            if (!x || x === 'covered') continue;
            const span = x.colspan || 1;
            if (col >= x.col && col < x.col + span) return x;
          }
          return null;
        };
        for (let ri = 1; ri < grid.length; ri++) {
          const row = grid[ri] || [];
          for (let i = 0; i < row.length; i++) {
            const cell = row[i];
            if (!cell || cell === 'covered' || !vacant.has(cell)) continue;
            const span = cell.colspan || 1;
            let origin = null;
            for (let rr = ri - 1; rr >= 0 && !origin; rr--) {
              const cand = covering(grid[rr], cell.col);
              if (!cand || vacant.has(cand)) continue;
              if (cand.col === cell.col && (cand.colspan || 1) === span && cand.row + (cand.rowspan || 1) === ri) {
                origin = cand;
              }
              break;
            }
            if (!origin) continue;
            const next = (origin.rowspan || 1) + (cell.rowspan || 1);
            if (next > grid.length - origin.row || next > 256) continue;
            origin.rowspan = next;
            row[i] = 'covered';
          }
        }
      }
      return {
        kind: 'table', region: 'body',
        rows: grid.map((row) => ({ cells: (row || []).filter((x) => x && x !== 'covered') })),
      };
    }
    const blocks = [];
    function walk(n) {
      if (!n || n.type === 'content') return;
      const role = roleOf(n);
      if (role === 'artifact') return;
      if (role === 'table') { blocks.push(tableBlock(n)); return; }
      if (/^h[1-6]$/.test(role)) {
        const text = joinRuns(piecesOf(n));
        if (text) blocks.push({ kind: 'heading', text, heading: true, level: Number(role.slice(1)), region: 'body' });
        return;
      }
      if (role === 'p' || role === 'li' || role === 'caption') {
        const text = joinRuns(piecesOf(n));
        if (text) blocks.push({ kind: 'paragraph', text, heading: false, region: 'body' });
        return;
      }
      for (const c of n.children || []) walk(c);
    }
    walk(tree);
    const p = pageNo || 1;
    let ti = 0, bi = 0;
    for (const b of blocks) {
      if (b.kind === 'table') {
        b.id = 'p' + p + 't' + (ti++);
        for (const row of b.rows) for (const cell of row.cells) cell.id = b.id + 'r' + cell.row + 'c' + cell.col;
      } else b.id = 'p' + p + 'b' + (bi++);
    }
    return blocks;
  }
  function hasGrid(blocks) {
    return (blocks || []).some((b) => b && b.kind === 'table' && (b.rows || []).some((r) => (r.cells || []).some((c) => String(c.text || '').trim())));
  }
  function assignBlockIds(blocks, state) {
    const st = state || { t: 0, b: 0 };
    for (const block of blocks || []) {
      if (!block) continue;
      if (block.kind === 'table') {
        if (!block.id) block.id = 't' + (st.t++);
        for (const row of block.rows || []) for (const cell of row.cells || []) {
          if (!cell.id) cell.id = block.id + 'r' + cell.row + 'c' + cell.col;
          if (cell.nested) assignBlockIds(cell.nested, st);
        }
      } else if (!block.id) block.id = 'b' + (st.b++);
    }
    return blocks;
  }

  // ─── docx / 文本的段落 → 页 ─────────────────────────────────────────
  function paginate(paras, opts) {
    const o = Object.assign({ maxChars: CAPS.PAGE_MAX_CHARS, maxParas: CAPS.PAGE_MAX_PARAS }, opts || {});
    const pages = [];
    let cur = [], chars = 0;
    for (const p of paras || []) {
      const text = p && p.text ? String(p.text).trim() : '';
      if (!text) continue;
      const wants = (p.pageBreak && cur.length) || (cur.length && (chars + text.length > o.maxChars || cur.length >= o.maxParas));
      if (wants) { pages.push(cur); cur = []; chars = 0; }
      cur.push({ text, heading: !!p.heading }); chars += text.length;
    }
    if (cur.length) pages.push(cur);
    return pages;
  }

  // ─── 一页的块 → 引擎单元 ───────────────────────────────────────────
  function splitLong(text, max) {
    const sents = (typeof LearnModel !== 'undefined' && LearnModel.splitSentences) ? LearnModel.splitSentences(text) : text.split(/(?<=[.!?。！？])\s*/);
    const out = []; let buf = '';
    for (const s of sents) {
      if (!s) continue;
      if (buf && (buf.length + s.length) > max) { out.push(buf.trim()); buf = ''; }
      buf += (buf && !DENSE.test(s[0]) ? ' ' : '') + s;
    }
    if (buf.trim()) out.push(buf.trim());
    return out.length ? out : [text];
  }
  function blockKey(block, i) { return (block && block.id) || ('b' + i); }
  function cellKey(block, i, cell) {
    if (cell && cell.id) return cell.id;
    return blockKey(block, i) + 'r' + (cell && cell.row || 0) + 'c' + (cell && cell.col || 0);
  }
  function textParts(text) {
    const s = String(text || '').trim();
    if (!s) return [];
    return s.length > CAPS.UNIT_SPLIT_CHARS ? splitLong(s, CAPS.UNIT_SPLIT_CHARS) : [s];
  }
  function pushCell(units, page, block, i, cell) {
    const parts = textParts(cell && cell.text);
    parts.forEach((t, j) => units.push({
      page, idx: i, sub: j, text: t, heading: !!(cell && cell.header),
      kind: 'cell', blockId: blockKey(block, i), cellId: cellKey(block, i, cell),
      atomic: true, region: (block && block.region) || 'body',
    }));
    for (const nested of (cell && cell.nested) || []) emitTable(units, page, nested, i);
  }
  function emitTable(units, page, block, i) {
    for (const row of (block && block.rows) || []) for (const cell of row.cells || []) pushCell(units, page, block, i, cell);
  }
  function isProtectedBlock(b) {
    return !!(b && (b.kind === 'code' || b.kind === 'formula'));
  }
  function countFilteredHeaderFooter(blocks) {
    let n = 0;
    for (const b of blocks || []) if (b && b.filteredHeaderFooter) n++;
    return n;
  }
  function unitsFor(page, paras, opts) {
    const showHf = !!(opts && opts.showFilteredHeaderFooter);
    const units = [];
    (paras || []).forEach((p, i) => {
      if (!p) return;
      if (p.filteredHeaderFooter && !showHf) return;
      if (p.kind === 'table') { emitTable(units, page, p, i); return; }
      // §2.5 Rule 9 / Rule 10 (BEL-469): code & formula stay untranslated & out of learning sink
      // unless the user explicitly clicked the >=44pt "translate anyway" control (`forceTranslate`).
      if (isProtectedBlock(p) && !p.forceTranslate) return;
      const parts = textParts(p.text);
      parts.forEach((t, j) => units.push({
        page, idx: i, sub: j, text: t, heading: !!p.heading,
        kind: p.kind || 'paragraph', blockId: blockKey(p, i),
        atomic: false, region: p.region || 'body',
        fromProtected: isProtectedBlock(p),
      }));
    });
    // 段落仍可合并到每页上限。格子是原子的：合并停在格子前，不把两格拼成一次请求。
    while (units.length > CAPS.PAGE_MAX_UNITS) {
      let i = units.length - 1;
      while (i > 0 && (units[i].atomic || units[i - 1].atomic)) i--;
      if (i <= 0) break;
      units[i - 1].text += '\n' + units[i].text;
      units.splice(i, 1);
    }
    return units;
  }
  function rowLoad(row) {
    let n = 0, chars = 0;
    for (const cell of (row && row.cells) || []) {
      n += textParts(cell && cell.text).length;
      chars += String((cell && cell.text) || '').trim().length;
      for (const nested of (cell && cell.nested) || []) {
        for (const nrow of nested.rows || []) { const sub = rowLoad(nrow); n += sub.n; chars += sub.chars; }
      }
    }
    return { n, chars };
  }
  function paginateBlocks(blocks, opts) {
    const o = Object.assign({ maxChars: CAPS.PAGE_MAX_CHARS, maxParas: CAPS.PAGE_MAX_PARAS, maxUnits: CAPS.PAGE_MAX_UNITS }, opts || {});
    const pages = [];
    let cur = [], units = 0, chars = 0, paras = 0;
    function flush() {
      if (!cur.length) return;
      pages.push(cur);
      cur = []; units = 0; chars = 0; paras = 0;
    }
    function addPara(block) {
      const text = block && block.text ? String(block.text).trim() : '';
      if (!text) return;
      const n = textParts(text).length;
      if (block.pageBreak && cur.length) flush();
      if (cur.length && (units + n > o.maxUnits || chars + text.length > o.maxChars || paras >= o.maxParas)) flush();
      cur.push(Object.assign({}, block, { text }));
      units += n; chars += text.length; paras += 1;
    }
    function addCode(block) {
      const text = block && block.text ? String(block.text).replace(/\s+$/, '') : '';
      if (!text.trim()) return;
      if (block.pageBreak && cur.length) flush();
      if (cur.length && (chars + text.length > o.maxChars || paras >= o.maxParas)) flush();
      cur.push(Object.assign({}, block, { text }));
      chars += text.length; paras += 1;
    }
    function addTable(block) {
      if (block.pageBreak && cur.length) flush();
      let rows = [], u = 0, c = 0;
      const emit = () => {
        if (!rows.length) return;
        const prev = cur[cur.length - 1];
        const same = prev && prev.kind === 'table' && prev.id && prev.id === block.id;
        if (same && units + u <= o.maxUnits && chars + c <= o.maxChars && paras < o.maxParas) {
          prev.rows = prev.rows.concat(rows);
          units += u; chars += c;
          rows = []; u = 0; c = 0;
          return;
        }
        if (cur.length && (units + u > o.maxUnits || chars + c > o.maxChars || paras >= o.maxParas)) flush();
        cur.push({ kind: 'table', id: block.id, region: block.region || 'body', rows: rows.slice(), pageBreak: false });
        units += u; chars += c; paras += 1;
        rows = []; u = 0; c = 0;
      };
      for (const row of block.rows || []) {
        const load = rowLoad(row);
        const alone = load.n > o.maxUnits || load.chars > o.maxChars;
        if (rows.length && (alone || u + load.n > o.maxUnits || c + load.chars > o.maxChars)) emit();
        rows.push(row); u += load.n; c += load.chars;
        if (alone) emit();
      }
      emit();
    }
    for (const block of blocks || []) {
      if (!block) continue;
      if (block.kind === 'table') addTable(block);
      else if (block.kind === 'code' || block.kind === 'formula') addCode(block);
      else addPara(block);
    }
    if (cur.length) pages.push(cur);
    return pages;
  }
  // 连续的 list 段落收成一棵树。更深的 ilvl 挂在前一个更浅条目下；
  // 没有更浅父级时留在根上，阅读器按 ilvl 补缩进。
  function nestList(run) {
    const root = [];
    const stack = [{ ilvl: -1, children: root }];
    for (const node of run) {
      const ilvl = node.list.ilvl || 0;
      while (stack.length > 1 && stack[stack.length - 1].ilvl >= ilvl) stack.pop();
      const item = {
        ilvl,
        fmt: node.list.fmt === 'bullet' ? 'bullet' : 'decimal',
        marker: node.list.marker || '',
        heading: !!node.heading,
        quote: !!node.quote,
        unit: node.unit,
        children: [],
      };
      stack[stack.length - 1].children.push(item);
      stack.push(item);
    }
    return root;
  }
  function groupListNodes(nodes) {
    const out = [];
    let i = 0;
    while (i < nodes.length) {
      const n = nodes[i];
      if (n && n.type === 'unit' && n.list) {
        const region = n.region || 'body';
        const run = [];
        while (i < nodes.length) {
          const cur = nodes[i];
          if (!cur || cur.type !== 'unit' || !cur.list || (cur.region || 'body') !== region) break;
          run.push(cur);
          i++;
        }
        out.push({ type: 'list', region, items: nestList(run) });
      } else {
        out.push(n);
        i++;
      }
    }
    return out;
  }
  function viewNodes(blocks, units, opts) {
    const showHf = !!(opts && opts.showFilteredHeaderFooter);
    const byBlock = new Map();
    const byCell = new Map();
    for (const u of units || []) {
      if (!u) continue;
      const key = u.cellId || u.blockId;
      if (!key) continue;
      const map = u.cellId ? byCell : byBlock;
      let list = map.get(key);
      if (!list) { list = []; map.set(key, list); }
      list.push(u);
    }
    const nodes = [];
    (blocks || []).forEach((block, i) => {
      if (!block) return;
      if (block.filteredHeaderFooter && !showHf) return;
      if (block.kind === 'table') {
        nodes.push({
          type: 'table', id: blockKey(block, i), region: block.region || 'body',
          rows: (block.rows || []).map((row) => ({
            cells: (row.cells || []).map((cell) => ({
              id: cellKey(block, i, cell),
              header: !!cell.header,
              colspan: cell.colspan || 1,
              rowspan: cell.rowspan || 1,
              text: cell.text || '',
              nested: (cell.nested && cell.nested.length) ? viewNodes(cell.nested, units, opts).filter((n) => n.type === 'table') : [],
              units: byCell.get(cellKey(block, i, cell)) || [],
            })),
          })),
        });
        return;
      }
      if (block.kind === 'code' || block.kind === 'formula') {
        const parts = byBlock.get(blockKey(block, i)) || [];
        nodes.push({
          type: block.kind, id: blockKey(block, i), blockIdx: i, region: block.region || 'body',
          text: block.text || '', lang: block.lang || '',
          forceTranslate: !!block.forceTranslate,
          unit: parts[0] || null,
        });
        return;
      }
      const parts = byBlock.get(blockKey(block, i)) || [];
      parts.forEach((u, ui) => nodes.push({
        type: 'unit', region: block.region || u.region || 'body', heading: !!block.heading,
        quote: !!block.quote,
        list: ui === 0 && block.list ? block.list : undefined,
        unit: u,
      }));
    });
    return groupListNodes(nodes);
  }
  function gridCounts(blocks) {
    let tables = 0, rows = 0, cells = 0;
    function walk(list) {
      for (const b of list || []) {
        if (!b || b.kind !== 'table') continue;
        tables++;
        for (const row of b.rows || []) {
          rows++;
          for (const cell of row.cells || []) { cells++; if (cell.nested) walk(cell.nested); }
        }
      }
    }
    walk(blocks);
    return { tables, rows, cells };
  }
  function pageStats(units) {
    return { units: (units || []).length, chars: (units || []).reduce((n, u) => n + (u.text ? u.text.length : 0), 0) };
  }

  // ─── 进语料（§9.7）───────────────────────────────────────────────────
  function sourceFor(doc) {
    return { id: 'doc:' + doc.id, url: 'doc://' + doc.id, title: stripExt(doc.title || doc.name || '') };
  }
  function draftFor(unit, pair, doc, cfg) {
    const c = cfg || {};
    const text = String((pair && pair.text) || '');
    return {
      text, tr: String((pair && pair.tr) || ''),
      lang: c.lang || 'und', targetLang: c.targetLang || '',
      kind: (pair && pair.kind) || 'sentence',
      sourceId: 'doc:' + doc.id,
      anchor: { k: 'doc', docId: doc.id, title: stripExt(doc.title || doc.name || ''), page: unit.page, quote: text.slice(0, 120) },
      playedThrough: true, dwellMs: 0,
      starred: !!(unit && unit.starred),
    };
  }
  // 七条门（顺序即优先级）。deps 注入 langAllowed / shouldCapture（纯函数，测试里可以假）。
  // counters: { page: {[n]: 已采数}, total } —— 由宿主维护并回写 DocStore。
  function shouldWrite(unit, pair, doc, cfg, deps, counters) {
    if (!unit || !pair || pair.written) return false;
    if (unit.fromProtected) return false;                    // §2.5 Rule 10 (BEL-469): code/formula never enter review corpus
    if (!has(pair.text) || !has(pair.tr)) return false;
    if (unit.starred) return true;                          // ★ 绕过一切门，含配额
    const c = cfg || {};
    if (c.captureOn === false) return false;
    const d = draftFor(unit, pair, doc, c);
    if (deps && deps.langAllowed && !deps.langAllowed(d.lang, d.text, c.langs, c.registry)) return false;
    const dense = DENSE.test(d.text);
    if (d.text.length > (dense ? CAPS.HARD_MAX_DENSE : CAPS.HARD_MAX_SPARSE)) return false;
    const k = counters || { page: {}, total: 0 };
    if (((k.page || {})[unit.page] || 0) >= CAPS.PER_PAGE) return false;
    if ((k.total || 0) >= CAPS.PER_DOC) return false;
    if (deps && deps.shouldCapture && !deps.shouldCapture(d)) return false;
    return true;
  }

  return {
    IR, MD_IR, CAPS, sniffKind, isMarkdownName, docId, stripExt, paragraphsFromTextItems, unescapeXml,
    blocksFromDocumentXml, blocksFromStruct, blocksFromMarkdown, hasGrid, assignBlockIds,
    paginate, paginateBlocks, unitsFor, viewNodes, gridCounts, pageStats, countFilteredHeaderFooter,
    sourceFor, draftFor, shouldWrite, _fnv16: fnv16,
  };
})();

if (typeof window !== 'undefined') window.DocCore = DocCore;
if (typeof module !== 'undefined' && module.exports) module.exports = DocCore;
