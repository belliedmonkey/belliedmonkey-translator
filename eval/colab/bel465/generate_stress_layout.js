#!/usr/bin/env node
'use strict';
/**
 * eval/colab/bel465/generate_stress_layout.js
 *
 * Headless Chrome CDP generator for BEL-465 (Wave 3 Track 5 Phase 1):
 *  1. Renders BM-Docs D2a 20 standard PNGs (5 buckets x 4) verbatim from
 *     eval/bench/datasets/ocr-quick-v1.json into .local/w3t5-work/d2_images/d2a/.
 *  2. Prints BM-Docs D2b untagged bilingual 2-column PDF (2 pages) into
 *     .local/w3t5-work/d2_images/d2b/en-zh-twocol-untagged.pdf.
 *  3. Renders 12 CC0-1.0 layout stress PNGs (3-col, 2.5deg skew, spanning tables,
 *     display math formulas, figures+captions, headers/footers, dark IDE/terminal code,
 *     Japanese vertical-RL sidebar + horizontal main, Chinese 2-col/3-col, adversarial
 *     header/footer edge cases) into .local/w3t5-work/d2_images/stress/ and exports
 *     pixel-accurate DOM getBoundingClientRect() ground-truth boxes + reading order
 *     to .local/w3t5-work/d2_images/stress_gt.json.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..', '..', '..');
const WORK_DIR = path.join(ROOT, '.local', 'w3t5-work', 'd2_images');
const D2A_DIR = path.join(WORK_DIR, 'd2a');
const D2B_DIR = path.join(WORK_DIR, 'd2b');
const STRESS_DIR = path.join(WORK_DIR, 'stress');

const { launchChrome } = require(path.join(ROOT, 'test', 'layout', 'chrome.js'));
const { CDP } = require(path.join(ROOT, 'test', 'layout', 'cdp.js'));

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function escHtml(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// Verbatim HTML renderer from eval/bench/runners/ocr-quick.js for BM-Docs D2a
function renderOcrItemHtml(item) {
  const grainOverlay = item.grain ? `
    <svg style="position:fixed;inset:0;width:100%;height:100%;opacity:0.06;pointer-events:none;" xmlns="http://www.w3.org/2000/svg">
      <filter id="g"><feTurbulence type="fractalNoise" baseFrequency="0.82" numOctaves="2" seed="17"/></filter>
      <rect width="100%" height="100%" filter="url(#g)"/>
    </svg>` : '';

  if (item.bucket === 'en_two_col') {
    return `<!doctype html><html><head><meta charset="utf-8"><style>
      * { box-sizing: border-box; margin: 0; padding: 0; }
      body { width: 960px; height: 680px; background: #f4f1e8; color: #1b1b19; font-family: Georgia, "Times New Roman", serif; padding: 34px 42px; overflow: hidden; }
      .page { transform: rotate(${item.tiltDeg || 0}deg); transform-origin: center center; background: #fbf9f2; border: 1px solid #ded8c8; padding: 26px 30px; box-shadow: 0 2px 10px rgba(0,0,0,0.06); }
      h1 { font-size: 21px; line-height: 1.28; margin-bottom: 6px; letter-spacing: -0.01em; }
      .sub { font-size: 12.5px; color: #524e44; margin-bottom: 18px; padding-bottom: 10px; border-bottom: 1.5px solid #2b2924; font-style: italic; }
      .cols { display: grid; grid-template-columns: 1fr 1fr; gap: 34px; }
      .col h2 { font-size: 15.5px; margin-bottom: 10px; color: #111; }
      .col p { font-size: 14.2px; line-height: 1.56; margin-bottom: 14px; text-align: left; }
    </style></head><body><div class="page">
      <h1>${escHtml(item.title)}</h1>
      <div class="sub">${escHtml(item.subtitle)}</div>
      <div class="cols">
        <div class="col">
          <h2>${escHtml(item.leftColumn[0])}</h2>
          <p>${escHtml(item.leftColumn[1])}</p>
          <p>${escHtml(item.leftColumn[2])}</p>
        </div>
        <div class="col">
          <h2>${escHtml(item.rightColumn[0])}</h2>
          <p>${escHtml(item.rightColumn[1])}</p>
          <p>${escHtml(item.rightColumn[2])}</p>
        </div>
      </div>
    </div>${grainOverlay}</body></html>`;
  }

  if (item.bucket === 'zh_print') {
    const degradedCss = item.degraded
      ? `filter: blur(0.65px) contrast(0.84) brightness(0.97); transform: rotate(${item.tiltDeg || 0.5}deg); background: #f3efe6;`
      : 'background: #ffffff;';
    const font = item.styleProfile.includes('hant')
      ? '"PingFang TC", "Songti TC", "Hiragino Sans CNS", serif'
      : '"PingFang SC", "Songti SC", "Heiti SC", sans-serif';
    return `<!doctype html><html><head><meta charset="utf-8"><style>
      * { box-sizing: border-box; margin: 0; padding: 0; }
      body { width: 960px; height: 680px; background: #ece8df; padding: 28px 36px; overflow: hidden; font-family: ${font}; }
      .sheet { ${degradedCss} padding: 34px 40px; border: 1px solid #d4cfc3; height: 620px; color: #181818; }
      h1 { font-size: 24px; text-align: center; margin-bottom: 24px; padding-bottom: 14px; border-bottom: 2px solid #222; font-weight: 700; }
      p { font-size: 18px; line-height: 1.85; margin-bottom: 22px; }
    </style></head><body><div class="sheet">
      <h1>${escHtml(item.title)}</h1>
      ${item.paragraphs.map((p) => `<p>${escHtml(p)}</p>`).join('\n')}
    </div>${item.degraded ? grainOverlay : ''}</body></html>`;
  }

  if (item.bucket === 'ja_ui') {
    const vert = item.verticalBanner
      ? `<div class="vert">${escHtml(item.verticalBanner)}</div>`
      : '';
    return `<!doctype html><html><head><meta charset="utf-8"><style>
      * { box-sizing: border-box; margin: 0; padding: 0; }
      body { width: 960px; height: 680px; background: #f6f7f9; color: #161a1d; font-family: "Hiragino Sans", "Hiragino Kaku Gothic ProN", sans-serif; padding: 24px 30px; overflow: hidden; }
      .frame { background: #fff; border-radius: 12px; border: 1px solid #d7dde5; padding: 24px 28px; height: 632px; display: flex; gap: 24px; }
      .vert { writing-mode: vertical-rl; text-orientation: upright; font-size: 24px; font-weight: 700; color: #7c2d12; background: #fff7ed; border: 1px solid #fed7aa; border-radius: 8px; padding: 18px 12px; letter-spacing: 0.12em; flex-shrink: 0; }
      .main { flex: 1; }
      .hdr { font-size: 22px; font-weight: 700; color: #0f172a; padding-bottom: 12px; margin-bottom: 18px; border-bottom: 2px solid #0f766e; }
      .card { background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; padding: 16px 20px; margin-bottom: 16px; }
      .card h2 { font-size: 16.5px; color: #0f766e; margin-bottom: 10px; }
      .row { font-size: 16px; line-height: 1.72; padding: 3px 0; border-bottom: 1px dashed #e2e8f0; }
      .row:last-child { border-bottom: none; }
    </style></head><body><div class="frame">${vert}<div class="main">
      <div class="hdr">${escHtml(item.title)}</div>
      ${item.blocks.map((b) => `<div class="card"><h2>${escHtml(b.heading)}</h2>${b.items.map((x) => `<div class="row">${escHtml(x)}</div>`).join('')}</div>`).join('')}
    </div></div></body></html>`;
  }

  if (item.bucket === 'tables_math') {
    const bodyHtml = item.formulaItems
      ? `<div class="formulas">${item.formulaItems.map((f) => `<div class="fline">${escHtml(f)}</div>`).join('')}</div>`
      : `<table>
          <thead><tr>${item.headers.map((h) => `<th>${escHtml(h)}</th>`).join('')}</tr></thead>
          <tbody>${item.rows.map((r) => `<tr>${r.map((c) => `<td>${escHtml(c)}</td>`).join('')}</tr>`).join('')}</tbody>
         </table>
         ${item.footnote ? `<div class="foot">${escHtml(item.footnote)}</div>` : ''}`;
    return `<!doctype html><html><head><meta charset="utf-8"><style>
      * { box-sizing: border-box; margin: 0; padding: 0; }
      body { width: 960px; height: 680px; background: #ffffff; color: #111827; font-family: "Helvetica Neue", "PingFang SC", Arial, sans-serif; padding: 34px 40px; overflow: hidden; }
      h1 { font-size: 22px; font-weight: 700; margin-bottom: 20px; color: #111827; border-bottom: 2px solid #1f2937; padding-bottom: 10px; }
      table { width: 100%; border-collapse: collapse; margin-bottom: 18px; font-size: 16px; }
      th { background: #1f2937; color: #fff; text-align: left; padding: 11px 12px; font-weight: 600; border: 1px solid #374151; }
      td { padding: 11px 12px; border: 1px solid #cbd5e1; font-variant-numeric: tabular-nums; }
      tr:nth-child(even) td { background: #f8fafc; }
      .foot { font-size: 14.5px; color: #374151; background: #f1f5f9; padding: 12px 14px; border-radius: 6px; line-height: 1.5; }
      .formulas { display: flex; flex-direction: column; gap: 18px; margin-top: 10px; }
      .fline { font-family: Georgia, "Times New Roman", serif; font-size: 20px; line-height: 1.5; background: #f8fafc; border-left: 4px solid #2563eb; padding: 12px 16px; }
    </style></head><body><h1>${escHtml(item.title)}</h1>${bodyHtml}</body></html>`;
  }

  // Bucket 5: dark_code
  return `<!doctype html><html><head><meta charset="utf-8"><style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { width: 960px; height: 680px; background: #14171d; color: #e2e8f0; font-family: Menlo, "SF Mono", Monaco, monospace; padding: 28px 32px; overflow: hidden; }
    .win { background: #1e222a; border: 1px solid #334155; border-radius: 10px; height: 624px; overflow: hidden; }
    .bar { background: #282c34; padding: 12px 18px; display: flex; align-items: center; gap: 8px; border-bottom: 1px solid #334155; }
    .dot { width: 11px; height: 11px; border-radius: 50%; display: inline-block; }
    .title { margin-left: 10px; font-size: 13px; color: #94a3b8; }
    .code { padding: 24px 26px; font-size: 16px; line-height: 1.85; white-space: pre-wrap; word-break: break-all; }
    .ln { color: #d4d4d4; }
    .ln.cmd { color: #7ee787; }
    .ln.res { color: #79c0ff; }
  </style></head><body><div class="win">
    <div class="bar"><span class="dot" style="background:#ff5f56"></span><span class="dot" style="background:#ffbd2e"></span><span class="dot" style="background:#27c93f"></span><span class="title">${escHtml(item.title)}</span></div>
    <div class="code">${item.codeLines.map((l) => {
      const cls = l.startsWith('$') ? 'ln cmd' : (l.startsWith('[') || l.startsWith('{') ? 'ln res' : 'ln');
      return `<div class="${cls}">${l ? escHtml(l) : '&nbsp;'}</div>`;
    }).join('')}</div>
  </div></body></html>`;
}

// Verbatim D2b untagged 2-column bilingual PDF HTML from ocr-quick.js
const D2B_TWO_COL_HTML = `<!doctype html><html><head><meta charset="utf-8"><style>
  @page { size: A4; margin: 18mm; }
  body { font-family: Georgia, "PingFang SC", serif; font-size: 10.5pt; line-height: 1.55; color: #111; }
  .hdr { font-size: 8.5pt; color: #555; text-align: right; margin-bottom: 10pt; }
  .grid { display: grid; grid-template-columns: 1fr 1fr; gap: 22pt; }
  h2 { font-size: 12pt; margin: 0 0 6pt; }
  p { margin: 0 0 10pt; }
  .pnum { text-align: center; font-size: 9pt; margin-top: 24pt; }
  .pb { page-break-before: always; }
</style></head><body>
  <div class="hdr">BM-Docs D2b Two-Column Untagged Benchmark</div>
  <div class="grid">
    <div>
      <h2>Section 1.1 Left Column Start</h2>
      <p>LEFT_A: On-device speech recognition processes 16 kHz mono audio locally without cloud upload.</p>
      <p>LEFT_B: Deterministic segmentation preserves 100.0% of numbers and currency symbols across 40 test clips.</p>
    </div>
    <div>
      <h2>Section 1.2 Right Column Continuation</h2>
      <p>RIGHT_A: Downstream caption bars enforce a 2-line maximum height across narrow and wide viewports.</p>
      <p>RIGHT_B: Reading order must finish LEFT_A and LEFT_B before entering RIGHT_A and RIGHT_B.</p>
    </div>
  </div>
  <div class="pnum">1</div>
  <div class="pb"></div>
  <div class="grid">
    <div>
      <h2>第二节 左栏中文正文</h2>
      <p>左栏甲：大肚猴翻译坚持本地优先原则，未登录且不付费的浏览器扩展用户同样拥有完整功能。</p>
      <p>左栏乙：跨页文档解析必须保留每一个段落与数值，如2026年12月17日与99.42%合格率。</p>
    </div>
    <div>
      <h2>第二节 右栏中文续文</h2>
      <p>右栏甲：双栏论文在无结构树时如果直接按纵坐标合并，会把左栏与右栏句子横向拼成乱码。</p>
      <p>右栏乙：正确阅读顺序应先读完左栏甲与左栏乙，再进入右栏甲与右栏乙。</p>
    </div>
  </div>
  <div class="pnum">2</div>
</body></html>`;

// ─── 12 CC0-1.0 Layout Stress Pages ─────────────────────────────────────────
// Unified 9 semantic classes:
//   title, text, table, formula, figure, header, footer, caption, code
// Every annotated element carries:
//   data-gt-id, data-gt-label, data-gt-order (-1 for header/footer, 0..N-1 for body reading order),
//   data-gt-anchor (distinctive text anchor for reading-order verification; empty for pure SVG figure).

const SHARED_MATH_CSS = `
  .math-box {
    display: flex; align-items: center; justify-content: space-between;
    font-family: "STIX Two Math", "Cambria Math", Georgia, "Times New Roman", serif;
    font-size: 19px; line-height: 1.45; color: #111;
    padding: 10px 14px; margin: 12px 0;
  }
  .math-expr { flex: 1; text-align: center; font-style: italic; }
  .math-expr .rm { font-style: normal; }
  .math-num { font-style: normal; font-size: 14px; color: #333; margin-left: 12px; }
  .frac { display: inline-flex; flex-direction: column; align-items: center; vertical-align: middle; margin: 0 4px; font-size: 0.9em; }
  .frac .num { border-bottom: 1.5px solid #111; padding: 0 5px 1px; }
  .frac .den { padding: 1px 5px 0; }
  .bigop { font-size: 1.45em; font-style: normal; vertical-align: middle; margin-right: 2px; }
  sub, sup { font-size: 0.72em; }
`;

const GRAIN_SVG = `
  <svg style="position:fixed;inset:0;width:100%;height:100%;opacity:0.05;pointer-events:none;" xmlns="http://www.w3.org/2000/svg">
    <filter id="g"><feTurbulence type="fractalNoise" baseFrequency="0.78" numOctaves="2" seed="29"/></filter>
    <rect width="100%" height="100%" filter="url(#g)"/>
  </svg>`;

const STRESS_PAGES = [
  // 1. English 3-column academic paper
  {
    id: 'stress-01-en-3col-paper',
    category: 'three_column',
    lang: 'en',
    viewport: { width: 1200, height: 1520 },
    description: '3-column English academic paper with header, title, abstract, 3 prose columns, and page footer',
    html: `<!doctype html><html><head><meta charset="utf-8"><style>
      * { box-sizing: border-box; margin: 0; padding: 0; }
      body { width: 1200px; height: 1520px; background: #fff; color: #161616; font-family: Georgia, "Times New Roman", serif; padding: 42px 54px; overflow: hidden; display: flex; flex-direction: column; }
      .hdr { display: flex; justify-content: space-between; font-size: 12px; color: #555; border-bottom: 1px solid #bbb; padding-bottom: 6px; margin-bottom: 20px; }
      h1 { font-size: 25px; line-height: 1.25; text-align: center; margin-bottom: 14px; }
      .abs { font-size: 14px; line-height: 1.55; margin: 0 60px 22px; padding: 12px 16px; background: #f8f8f6; border-left: 3px solid #333; }
      .cols3 { display: grid; grid-template-columns: 1fr 1fr 1fr; gap: 28px; flex: 1; align-content: start; }
      .col h2 { font-size: 15.5px; margin: 0 0 8px; border-bottom: 1px solid #ddd; padding-bottom: 3px; }
      .col p { font-size: 14px; line-height: 1.58; margin-bottom: 14px; text-align: justify; }
      .ftr { margin-top: auto; padding-top: 10px; border-top: 1px solid #ccc; text-align: center; font-size: 12px; color: #555; }
    </style></head><body>
      <div class="hdr" data-gt-id="hdr1" data-gt-label="header" data-gt-order="-1" data-gt-anchor="Journal of On-Device Systems">
        <span>Journal of On-Device Systems · Vol. 9, No. 4 (2026)</span><span>Three-Column Layout Study</span>
      </div>
      <h1 data-gt-id="t1" data-gt-label="title" data-gt-order="0" data-gt-anchor="Recursive Spatial Partitioning for Multi-Column Documents">
        Recursive Spatial Partitioning for Multi-Column Documents
      </h1>
      <div class="abs" data-gt-id="abs1" data-gt-label="text" data-gt-order="1" data-gt-anchor="Abstract: Three-column newsletters and symposium proceedings">
        <b>Abstract:</b> Three-column newsletters and symposium proceedings defeat single-cut binary splitters. We evaluate compact neural region detectors coupled with recursive XY-Cut++ ordering across multilingual pages under a 25 ms latency budget.
      </div>
      <div class="cols3">
        <div class="col">
          <h2 data-gt-id="c1h" data-gt-label="title" data-gt-order="2" data-gt-anchor="1. Left Column Foundations">1. Left Column Foundations</h2>
          <p data-gt-id="c1p1" data-gt-label="text" data-gt-order="3" data-gt-anchor="COL1_A: Classical projection profiles search">COL1_A: Classical projection profiles search for a single global vertical gutter near the page midpoint. When three balanced columns occupy equal horizontal spans, the midpoint falls straight inside column two, causing catastrophic cross-column interleaving.</p>
          <p data-gt-id="c1p2" data-gt-label="text" data-gt-order="4" data-gt-anchor="COL1_B: Furthermore, optical character recognizers">COL1_B: Furthermore, optical character recognizers emit line boxes ordered by vertical baseline rather than semantic flow. Downstream translation engines receive spliced half-sentences that destroy coreference and terminology alignment.</p>
          <p data-gt-id="c1p3" data-gt-label="text" data-gt-order="5" data-gt-anchor="COL1_C: Separating region detection from character">COL1_C: Separating region detection from character transcription lets the mobile client preserve existing Vision OCR accuracy while restoring clean paragraph boundaries before dispatch.</p>
        </div>
        <div class="col">
          <h2 data-gt-id="c2h" data-gt-label="title" data-gt-order="6" data-gt-anchor="2. Middle Column Partitioning">2. Middle Column Partitioning</h2>
          <p data-gt-id="c2p1" data-gt-label="text" data-gt-order="7" data-gt-anchor="COL2_A: Our second column begins only after">COL2_A: Our second column begins only after all three paragraphs in column one have terminated cleanly. Notice that the two gutters appear near x = 0.33 and x = 0.67 rather than x = 0.50.</p>
          <p data-gt-id="c2p2" data-gt-label="text" data-gt-order="8" data-gt-anchor="COL2_B: Recursive XY-Cut++ detects spanning headers">COL2_B: Recursive XY-Cut++ detects spanning headers and abstracts first via horizontal band cuts, then discovers both vertical gutters simultaneously through valley projection over predicted region boxes.</p>
          <p data-gt-id="c2p3" data-gt-label="text" data-gt-order="9" data-gt-anchor="COL2_C: Within each column cluster, regions">COL2_C: Within each column cluster, regions sort monotonically by top coordinate while preserving caption attachment to parent figures and tables without altering source characters.</p>
        </div>
        <div class="col">
          <h2 data-gt-id="c3h" data-gt-label="title" data-gt-order="10" data-gt-anchor="3. Right Column Verification">3. Right Column Verification</h2>
          <p data-gt-id="c3p1" data-gt-label="text" data-gt-order="11" data-gt-anchor="COL3_A: The third column closes the page">COL3_A: The third column closes the page narrative. Every sentence from COL3_A through COL3_C must appear strictly after COL2_C in the linearized reading sequence.</p>
          <p data-gt-id="c3p2" data-gt-label="text" data-gt-order="12" data-gt-anchor="COL3_B: Running headers and centered page">COL3_B: Running headers and centered page numbers are tagged as non-body metadata so bilingual overlay rendering never inserts stray translations into document margins.</p>
          <p data-gt-id="c3p3" data-gt-label="text" data-gt-order="13" data-gt-anchor="COL3_C: Measured end-to-end throughput stays">COL3_C: Measured end-to-end throughput stays below 25 ms per page on Apple M2 Pro using vendored ONNX Runtime without cloud inference or user data upload.</p>
        </div>
      </div>
      <div class="ftr" data-gt-id="ftr1" data-gt-label="footer" data-gt-order="-1" data-gt-anchor="Page 14">Page 14 · CC0-1.0 Synthetic Benchmark</div>
    </body></html>`
  },

  // 2. Skewed 2.5 deg 2-column academic scan
  {
    id: 'stress-02-en-2col-skew25',
    category: 'skew_2_5deg',
    lang: 'en',
    viewport: { width: 1160, height: 1480 },
    description: '2-column English paper rotated +2.5 degrees with scan grain, header, title, 2 columns, and footer',
    html: `<!doctype html><html><head><meta charset="utf-8"><style>
      * { box-sizing: border-box; margin: 0; padding: 0; }
      body { width: 1160px; height: 1480px; background: #e8e4da; padding: 68px 74px; overflow: hidden; font-family: Georgia, "Times New Roman", serif; }
      .sheet {
        width: 1012px; height: 1344px; background: #fbf9f3; border: 1px solid #d5cfc1;
        box-shadow: 0 4px 16px rgba(0,0,0,0.09); padding: 40px 48px;
        transform: rotate(2.5deg); transform-origin: center center;
        display: flex; flex-direction: column;
      }
      .hdr { display: flex; justify-content: space-between; font-size: 12px; color: #555; border-bottom: 1px solid #c5bfb0; padding-bottom: 6px; margin-bottom: 20px; }
      h1 { font-size: 24px; line-height: 1.28; margin-bottom: 16px; color: #161614; }
      .cols2 { display: grid; grid-template-columns: 1fr 1fr; gap: 36px; flex: 1; align-content: start; }
      .col h2 { font-size: 16px; margin: 0 0 10px; color: #111; }
      .col p { font-size: 14.8px; line-height: 1.62; margin-bottom: 16px; text-align: justify; color: #1e1d1a; }
      .ftr { margin-top: auto; padding-top: 10px; border-top: 1px solid #c5bfb0; text-align: center; font-size: 12px; color: #555; }
    </style></head><body>
      <div class="sheet">
        <div class="hdr" data-gt-id="hdr1" data-gt-label="header" data-gt-order="-1" data-gt-anchor="Skewed Camera Scan Archive">
          <span>Skewed Camera Scan Archive · +2.5 deg</span><span>IEEE-Style Two-Column Fixture</span>
        </div>
        <h1 data-gt-id="t1" data-gt-label="title" data-gt-order="0" data-gt-anchor="Robust Column Recovery Under Handheld Camera Skew">
          Robust Column Recovery Under Handheld Camera Skew
        </h1>
        <div class="cols2">
          <div class="col">
            <h2 data-gt-id="l_h1" data-gt-label="title" data-gt-order="1" data-gt-anchor="1. Geometric Distortion">1. Geometric Distortion</h2>
            <p data-gt-id="l_p1" data-gt-label="text" data-gt-order="2" data-gt-anchor="SKEW_L1: Handheld mobile captures routinely">SKEW_L1: Handheld mobile captures routinely introduce a 2.0 to 3.5 degree rotational tilt. Over a 1,300 pixel page height, a 2.5 degree angle shifts column boundaries horizontally by 57 pixels from top to bottom.</p>
            <p data-gt-id="l_p2" data-gt-label="text" data-gt-order="3" data-gt-anchor="SKEW_L2: Consequently, the top lines of">SKEW_L2: Consequently, the top lines of the left column extend further right than the bottom lines of the right column's left edge, collapsing any strict zero-crossing vertical gutter assumption.</p>
            <p data-gt-id="l_p3" data-gt-label="text" data-gt-order="4" data-gt-anchor="SKEW_L3: Vision line heuristics reject the">SKEW_L3: Vision line heuristics reject the two-column split whenever even a single body line crosses the candidate split line, degrading straight back to interleaved row-major reading order.</p>
            <p data-gt-id="l_p4" data-gt-label="text" data-gt-order="5" data-gt-anchor="SKEW_L4: Layout detectors aggregate visual cues">SKEW_L4: Layout detectors aggregate visual cues such as whitespace gutters, paragraph indentation, and line spacing across the entire page to emit coherent column blocks despite camera tilt.</p>
          </div>
          <div class="col">
            <h2 data-gt-id="r_h1" data-gt-label="title" data-gt-order="6" data-gt-anchor="2. Region-Level Ordering">2. Region-Level Ordering</h2>
            <p data-gt-id="r_p1" data-gt-label="text" data-gt-order="7" data-gt-anchor="SKEW_R1: Once block-level boxes are detected">SKEW_R1: Once block-level boxes are detected, XY-Cut++ computes center-weighted horizontal intervals and tolerates mild boundary overlap caused by axis-aligned boxes around tilted paragraphs.</p>
            <p data-gt-id="r_p2" data-gt-label="text" data-gt-order="8" data-gt-anchor="SKEW_R2: Every OCR line inside the">SKEW_R2: Every OCR line inside the left column assigns cleanly to SKEW_L1 through SKEW_L4 by maximum intersection-over-line-area before moving to SKEW_R1 through SKEW_R4.</p>
            <p data-gt-id="r_p3" data-gt-label="text" data-gt-order="9" data-gt-anchor="SKEW_R3: Quantitative checks verify that zero">SKEW_R3: Quantitative checks verify that zero body sentences are dropped as margins even when the page rotation moves top-right paragraphs closer to the header band.</p>
            <p data-gt-id="r_p4" data-gt-label="text" data-gt-order="10" data-gt-anchor="SKEW_R4: Final latency remains deterministic because">SKEW_R4: Final latency remains deterministic because inference operates on a fixed 480x480 or 640x640 RGB tensor regardless of document density or scan tilt angle.</p>
          </div>
        </div>
        <div class="ftr" data-gt-id="ftr1" data-gt-label="footer" data-gt-order="-1" data-gt-anchor="- 8 -">- 8 -</div>
      </div>${GRAIN_SVG}
    </body></html>`
  },

  // 3. 2-col body + spanning table + display math formulas + figure + caption + header/footer
  {
    id: 'stress-03-en-2col-span-table-formula',
    category: 'two_col_span_table_math',
    lang: 'en',
    viewport: { width: 1160, height: 1560 },
    description: '2-column English paper with full-width spanning table, display math formulas, SVG figure, captions, header, and footer',
    html: `<!doctype html><html><head><meta charset="utf-8"><style>
      * { box-sizing: border-box; margin: 0; padding: 0; }
      body { width: 1160px; height: 1560px; background: #fff; color: #161616; font-family: Georgia, "Times New Roman", serif; padding: 40px 54px; overflow: hidden; display: flex; flex-direction: column; }
      .hdr { display: flex; justify-content: space-between; font-size: 12px; color: #555; border-bottom: 1px solid #bbb; padding-bottom: 6px; margin-bottom: 16px; }
      h1 { font-size: 23px; text-align: center; margin-bottom: 16px; }
      .cols2 { display: grid; grid-template-columns: 1fr 1fr; gap: 34px; margin-bottom: 16px; }
      .col h2 { font-size: 15px; margin-bottom: 8px; }
      .col p { font-size: 13.8px; line-height: 1.54; margin-bottom: 10px; text-align: justify; }
      .tbl-cap, .fig-cap { font-size: 13px; color: #333; font-weight: 600; margin-bottom: 6px; text-align: center; }
      table { width: 100%; border-collapse: collapse; font-family: "Helvetica Neue", Arial, sans-serif; font-size: 13.5px; margin-bottom: 18px; }
      th { background: #1e293b; color: #fff; padding: 8px 10px; text-align: left; border: 1px solid #334155; }
      td { padding: 7px 10px; border: 1px solid #cbd5e1; }
      tr:nth-child(even) td { background: #f8fafc; }
      .fig-box { border: 1px solid #cbd5e1; background: #fcfcfd; padding: 10px; margin-bottom: 6px; text-align: center; }
      .ftr { margin-top: auto; padding-top: 8px; border-top: 1px solid #ccc; display: flex; justify-content: space-between; font-size: 12px; color: #555; }
      ${SHARED_MATH_CSS}
    </style></head><body>
      <div class="hdr" data-gt-id="hdr1" data-gt-label="header" data-gt-order="-1" data-gt-anchor="Proceedings of Document Intelligence 2026">
        <span>Proceedings of Document Intelligence 2026</span><span>Section 4: Layout & Equations</span>
      </div>
      <h1 data-gt-id="t1" data-gt-label="title" data-gt-order="0" data-gt-anchor="Hybrid Two-Column Tables and Display Equations">
        Hybrid Two-Column Tables and Display Equations
      </h1>
      <div class="cols2">
        <div class="col">
          <h2 data-gt-id="b1_lh" data-gt-label="title" data-gt-order="1" data-gt-anchor="4.1 Top-Left Theory">4.1 Top-Left Theory</h2>
          <p data-gt-id="b1_lp1" data-gt-label="text" data-gt-order="2" data-gt-anchor="TOP_L1: We formulate reading-order">TOP_L1: We formulate reading-order recovery as minimizing weighted inversion cost over spatial regions while isolating mathematical expressions from inline machine translation.</p>
          <div class="math-box" data-gt-id="f1" data-gt-label="formula" data-gt-order="3" data-gt-anchor="L(theta)">
            <span class="math-expr">L(&theta;) = <span class="frac"><span class="num">1</span><span class="den">N</span></span> <span class="bigop">&sum;</span><sub>i=1</sub><sup>N</sup> &alpha;<sub>i</sub> &middot; (1 &minus; IoU(b<sub>i</sub>, b&#770;<sub>i</sub>))</span>
            <span class="math-num">(1)</span>
          </div>
          <p data-gt-id="b1_lp2" data-gt-label="text" data-gt-order="4" data-gt-anchor="TOP_L2: Equation (1) penalizes fragmented">TOP_L2: Equation (1) penalizes fragmented paragraph detections that would split a display formula across adjacent text columns.</p>
        </div>
        <div class="col">
          <h2 data-gt-id="b1_rh" data-gt-label="title" data-gt-order="5" data-gt-anchor="4.2 Top-Right Calibration">4.2 Top-Right Calibration</h2>
          <p data-gt-id="b1_rp1" data-gt-label="text" data-gt-order="6" data-gt-anchor="TOP_R1: Before merging spanning tables">TOP_R1: Before merging spanning tables into the page graph, we calibrate per-class confidence thresholds so equations retain high recall without mislabeling short headings.</p>
          <div class="math-box" data-gt-id="f2" data-gt-label="formula" data-gt-order="7" data-gt-anchor="P(y|x)">
            <span class="math-expr">P(y | x) = <span class="frac"><span class="num">exp(z<sub>y</sub> / &tau;)</span><span class="den">&sum;<sub>k</sub> exp(z<sub>k</sub> / &tau;)</span></span></span>
            <span class="math-num">(2)</span>
          </div>
          <p data-gt-id="b1_rp2" data-gt-label="text" data-gt-order="8" data-gt-anchor="TOP_R2: Temperature scaling in Equation (2)">TOP_R2: Temperature scaling in Equation (2) keeps header and footer precision above 95% on diverse academic templates.</p>
        </div>
      </div>

      <div class="tbl-cap" data-gt-id="tcap1" data-gt-label="caption" data-gt-order="9" data-gt-anchor="Table 1: Spanning benchmark summary">
        Table 1: Spanning benchmark summary across candidate Apache-2.0 ONNX detectors (Apple M2 Pro).
      </div>
      <table data-gt-id="tbl1" data-gt-label="table" data-gt-order="10" data-gt-anchor="PP-DocLayout-S">
        <thead><tr><th>Model Candidate</th><th>License</th><th>Input</th><th>Size (MB)</th><th>CPU 4T (ms)</th><th>Native Code Class</th></tr></thead>
        <tbody>
          <tr><td>PP-DocLayout-S</td><td>Apache-2.0</td><td>480x480</td><td>4.8</td><td>12.4</td><td>Algorithm only</td></tr>
          <tr><td>PP-DocLayout-M</td><td>Apache-2.0</td><td>640x640</td><td>11.3 (FP16)</td><td>19.8</td><td>Algorithm only</td></tr>
          <tr><td>Docling Egret-Medium</td><td>Apache-2.0</td><td>640x640</td><td>20.1 (INT8)</td><td>22.5</td><td>Yes (Code = 12)</td></tr>
        </tbody>
      </table>

      <div class="cols2">
        <div class="col">
          <h2 data-gt-id="b2_lh" data-gt-label="title" data-gt-order="11" data-gt-anchor="4.3 Bottom-Left Discussion">4.3 Bottom-Left Discussion</h2>
          <p data-gt-id="b2_lp1" data-gt-label="text" data-gt-order="12" data-gt-anchor="BOT_L1: Notice that Table 1 spans">BOT_L1: Notice that Table 1 spans both columns across the center of the page. Reading order must complete TOP_L1..TOP_R2, then read Table 1, and only then enter BOT_L1 followed by BOT_R1.</p>
          <p data-gt-id="b2_lp2" data-gt-label="text" data-gt-order="13" data-gt-anchor="BOT_L2: Protecting display formulas allows">BOT_L2: Protecting display formulas allows the translator to keep mathematical variables verbatim while translating the surrounding prose naturally.</p>
        </div>
        <div class="col">
          <div class="fig-box" data-gt-id="fig1" data-gt-label="figure" data-gt-order="14" data-gt-anchor="">
            <svg width="450" height="145" viewBox="0 0 450 145" xmlns="http://www.w3.org/2000/svg">
              <rect x="0" y="0" width="450" height="145" fill="#ffffff"/>
              <line x1="48" y1="118" x2="420" y2="118" stroke="#334155" stroke-width="1.5"/>
              <line x1="48" y1="18" x2="48" y2="118" stroke="#334155" stroke-width="1.5"/>
              <rect x="85" y="72" width="54" height="46" fill="#2563eb"/>
              <rect x="195" y="42" width="54" height="76" fill="#0f766e"/>
              <rect x="305" y="26" width="54" height="92" fill="#d97706"/>
              <text x="112" y="135" font-size="11" text-anchor="middle" fill="#1e293b">1D Heuristic</text>
              <text x="222" y="135" font-size="11" text-anchor="middle" fill="#1e293b">PP-DocLayout</text>
              <text x="332" y="135" font-size="11" text-anchor="middle" fill="#1e293b">Egret-M</text>
              <text x="235" y="15" font-size="12" font-weight="bold" text-anchor="middle" fill="#0f172a">Layout Reading Order (%)</text>
            </svg>
          </div>
          <div class="fig-cap" data-gt-id="fcap1" data-gt-label="caption" data-gt-order="15" data-gt-anchor="Figure 1: Reading-order comparison">
            Figure 1: Reading-order comparison across spanning multi-column stress pages.
          </div>
          <p data-gt-id="b2_rp1" data-gt-label="text" data-gt-order="16" data-gt-anchor="BOT_R1: Figure 1 confirms that neural">BOT_R1: Figure 1 confirms that neural layout regions outperform purely geometric line clustering on hybrid pages.</p>
        </div>
      </div>

      <div class="ftr" data-gt-id="ftr1" data-gt-label="footer" data-gt-order="-1" data-gt-anchor="Page 42">
        <span>CC0-1.0 Open Benchmark Fixture</span><span>Page 42</span>
      </div>
    </body></html>`
  },

  // 4. Chinese 2-column academic paper + figure + caption + table + caption + header/footer
  {
    id: 'stress-04-zh-2col-caption-fig',
    category: 'zh_two_col_fig_table',
    lang: 'zh',
    viewport: { width: 1160, height: 1520 },
    description: 'Chinese 2-column academic paper with SVG chart figure, figure caption, table, table caption, header, and footer',
    html: `<!doctype html><html><head><meta charset="utf-8"><style>
      * { box-sizing: border-box; margin: 0; padding: 0; }
      body { width: 1160px; height: 1520px; background: #fff; color: #181818; font-family: "PingFang SC", "Songti SC", sans-serif; padding: 40px 54px; overflow: hidden; display: flex; flex-direction: column; }
      .hdr { display: flex; justify-content: space-between; font-size: 12px; color: #555; border-bottom: 1px solid #bbb; padding-bottom: 6px; margin-bottom: 18px; }
      h1 { font-size: 24px; text-align: center; margin-bottom: 18px; font-weight: 700; }
      .cols2 { display: grid; grid-template-columns: 1fr 1fr; gap: 36px; flex: 1; align-content: start; }
      .col h2 { font-size: 16px; margin: 4px 0 8px; color: #111; }
      .col p { font-size: 14.8px; line-height: 1.72; margin-bottom: 14px; text-align: justify; }
      .fig-box { border: 1px solid #cbd5e1; padding: 10px; margin: 6px 0; text-align: center; background: #fafafa; }
      .cap { font-size: 13px; color: #333; font-weight: 600; text-align: center; margin-bottom: 14px; }
      table { width: 100%; border-collapse: collapse; font-size: 13.5px; margin-bottom: 14px; }
      th { background: #0f172a; color: #fff; padding: 7px 8px; border: 1px solid #334155; }
      td { padding: 7px 8px; border: 1px solid #cbd5e1; text-align: center; }
      .ftr { margin-top: auto; padding-top: 8px; border-top: 1px solid #ccc; text-align: center; font-size: 12px; color: #555; }
    </style></head><body>
      <div class="hdr" data-gt-id="hdr1" data-gt-label="header" data-gt-order="-1" data-gt-anchor="中文端侧文档理解学报">
        <span>中文端侧文档理解学报 · 第12卷 第3期</span><span>2026年12月</span>
      </div>
      <h1 data-gt-id="t1" data-gt-label="title" data-gt-order="0" data-gt-anchor="基于端侧版面分析的双栏中文文档阅读顺序恢复">
        基于端侧版面分析的双栏中文文档阅读顺序恢复
      </h1>
      <div class="cols2">
        <div class="col">
          <h2 data-gt-id="lh1" data-gt-label="title" data-gt-order="1" data-gt-anchor="一、研究背景与挑战">一、研究背景与挑战</h2>
          <p data-gt-id="lp1" data-gt-label="text" data-gt-order="2" data-gt-anchor="中左甲：中文科技论文与行业研报">中左甲：中文科技论文与行业研报普遍采用双栏排版，并穿插柱状图、折线图、三线表及对应图注表注。若缺乏版面区域识别，截屏识别结果极易发生左右串行。</p>
          <p data-gt-id="lp2" data-gt-label="text" data-gt-order="3" data-gt-anchor="中左乙：此外，页眉中的期刊名称">中左乙：此外，页眉中的期刊名称与页脚页码若未被剥离，会被送入机器翻译模型并插入正文段落之间，严重破坏阅读连贯性与术语一致性。</p>
          <div class="fig-box" data-gt-id="fig1" data-gt-label="figure" data-gt-order="4" data-gt-anchor="">
            <svg width="460" height="220" viewBox="0 0 460 220" xmlns="http://www.w3.org/2000/svg">
              <rect x="0" y="0" width="460" height="220" fill="#fff"/>
              <polyline points="55,175 145,132 235,98 325,64 415,44" fill="none" stroke="#2563eb" stroke-width="3"/>
              <polyline points="55,180 145,160 235,148 325,136 415,124" fill="none" stroke="#dc2626" stroke-width="2.5" stroke-dasharray="6,4"/>
              <line x1="45" y1="190" x2="430" y2="190" stroke="#334155" stroke-width="1.5"/>
              <line x1="45" y1="25" x2="45" y2="190" stroke="#334155" stroke-width="1.5"/>
              <text x="235" y="18" font-size="13" font-weight="bold" text-anchor="middle" fill="#111">不同端侧延迟下的顺序准确率曲线</text>
              <text x="115" y="208" font-size="11" fill="#333">5ms</text>
              <text x="225" y="208" font-size="11" fill="#333">15ms</text>
              <text x="335" y="208" font-size="11" fill="#333">25ms</text>
            </svg>
          </div>
          <div class="cap" data-gt-id="fcap1" data-gt-label="caption" data-gt-order="5" data-gt-anchor="图 1：端侧推理延迟与阅读顺序准确率对比">
            图 1：端侧推理延迟与阅读顺序准确率对比（蓝线：版面模型+XY-Cut++；红虚线：1D启发式）。
          </div>
          <p data-gt-id="lp3" data-gt-label="text" data-gt-order="6" data-gt-anchor="中左丙：图 1 清晰表明">中左丙：图 1 清晰表明，在 25 毫秒端侧预算内引入轻量化版面检测器，可将复杂双栏页面的阅读顺序准确率提升至 95% 以上。</p>
        </div>
        <div class="col">
          <h2 data-gt-id="rh1" data-gt-label="title" data-gt-order="7" data-gt-anchor="二、实验配置与表格分析">二、实验配置与表格分析</h2>
          <p data-gt-id="rp1" data-gt-label="text" data-gt-order="8" data-gt-anchor="中右甲：右栏内容必须在左栏全部段落">中右甲：右栏内容必须在左栏全部段落与图注之后被依次读取。本节展示单页内局部表格与上下文正文的协同排序结果。</p>
          <div class="cap" data-gt-id="tcap1" data-gt-label="caption" data-gt-order="9" data-gt-anchor="表 1：三类中文文档子集实测指标">
            表 1：三类中文文档子集实测指标（Apache-2.0 商用干净权重）
          </div>
          <table data-gt-id="tbl1" data-gt-label="table" data-gt-order="10" data-gt-anchor="双栏论文">
            <thead><tr><th>文档类别</th><th>模型体积</th><th>P50延迟</th><th>顺序准确率</th></tr></thead>
            <tbody>
              <tr><td>双栏论文</td><td>11.3 MB</td><td>18.4 ms</td><td>98.5%</td></tr>
              <tr><td>财务三线表</td><td>11.3 MB</td><td>18.9 ms</td><td>97.2%</td></tr>
              <tr><td>混排图表页</td><td>20.1 MB</td><td>21.6 ms</td><td>96.8%</td></tr>
            </tbody>
          </table>
          <p data-gt-id="rp2" data-gt-label="text" data-gt-order="11" data-gt-anchor="中右乙：如表 1 所示">中右乙：如表 1 所示，所有候选权重均满足单文件 30 MB 与单页 25 毫秒的端侧性能红线，且完全遵循本地离线优先原则，不向云端上传任何用户文档图像。</p>
          <p data-gt-id="rp3" data-gt-label="text" data-gt-order="12" data-gt-anchor="中右丙：后续章节将进一步讨论">中右丙：后续章节将进一步讨论三栏中文简报、日文竖排侧栏以及暗色代码编辑器截屏场景下的跨语言泛化表现。</p>
        </div>
      </div>
      <div class="ftr" data-gt-id="ftr1" data-gt-label="footer" data-gt-order="-1" data-gt-anchor="第 19 页">第 19 页 · 公开无版权基准样本 (CC0-1.0)</div>
    </body></html>`
  },

  // 5. Chinese 3-column technical bulletin + middle spanning figure/caption
  {
    id: 'stress-05-zh-3col-newspaper',
    category: 'zh_three_column',
    lang: 'zh',
    viewport: { width: 1240, height: 1520 },
    description: 'Chinese 3-column technical newspaper with banner header, title, 3 columns, figure+caption, and footer',
    html: `<!doctype html><html><head><meta charset="utf-8"><style>
      * { box-sizing: border-box; margin: 0; padding: 0; }
      body { width: 1240px; height: 1520px; background: #fcfbf7; color: #1a1a1a; font-family: "PingFang SC", "Songti SC", serif; padding: 38px 48px; overflow: hidden; display: flex; flex-direction: column; }
      .hdr { display: flex; justify-content: space-between; font-size: 12.5px; color: #555; border-bottom: 2px solid #222; padding-bottom: 6px; margin-bottom: 16px; }
      h1 { font-size: 28px; text-align: center; margin-bottom: 18px; letter-spacing: 0.04em; }
      .cols3 { display: grid; grid-template-columns: 1fr 1fr 1fr; gap: 26px; margin-bottom: 18px; }
      .col h2 { font-size: 16px; border-left: 4px solid #b91c1c; padding-left: 8px; margin-bottom: 10px; }
      .col p { font-size: 14.5px; line-height: 1.7; margin-bottom: 12px; text-align: justify; }
      .fig-wrap { border: 1px solid #d4d0c5; background: #fff; padding: 12px; text-align: center; margin-bottom: 6px; }
      .cap { font-size: 13px; color: #444; text-align: center; margin-bottom: 16px; font-weight: 600; }
      .ftr { margin-top: auto; padding-top: 8px; border-top: 1px solid #bbb; display: flex; justify-content: space-between; font-size: 12px; color: #555; }
    </style></head><body>
      <div class="hdr" data-gt-id="hdr1" data-gt-label="header" data-gt-order="-1" data-gt-anchor="开源工程周报">
        <span>开源工程周报 · 总第 208 期</span><span>A4 版面压力测试</span>
      </div>
      <h1 data-gt-id="t1" data-gt-label="title" data-gt-order="0" data-gt-anchor="三栏中文技术简报版面结构与顺序基准">
        三栏中文技术简报版面结构与顺序基准
      </h1>
      <div class="cols3">
        <div class="col">
          <h2 data-gt-id="c1h" data-gt-label="title" data-gt-order="1" data-gt-anchor="第一栏：本地优先架构">第一栏：本地优先架构</h2>
          <p data-gt-id="c1p1" data-gt-label="text" data-gt-order="2" data-gt-anchor="三栏甲一：端侧版面分割">三栏甲一：端侧版面分割模块在离线环境下直接读取屏幕截图或无结构树 PDF 页面图像，自动识别标题、正文、表格与公式块。</p>
          <p data-gt-id="c1p2" data-gt-label="text" data-gt-order="3" data-gt-anchor="三栏甲二：由于所有计算均在">三栏甲二：由于所有计算均在用户本机完成，无论是否登录或付费，用户均可获得稳定、零流量的结构化段落抽取能力。</p>
        </div>
        <div class="col">
          <h2 data-gt-id="c2h" data-gt-label="title" data-gt-order="4" data-gt-anchor="第二栏：多栏纵向切分">第二栏：多栏纵向切分</h2>
          <p data-gt-id="c2p1" data-gt-label="text" data-gt-order="5" data-gt-anchor="三栏乙一：传统双栏检测算法">三栏乙一：传统双栏检测算法假设页面仅存在一条位于中央的纵缝，遇到三栏报纸或期刊时无法切分，导致三栏文字按行横向拼接。</p>
          <p data-gt-id="c2p2" data-gt-label="text" data-gt-order="6" data-gt-anchor="三栏乙二：递归投影算法">三栏乙二：递归投影算法先分离跨栏标题与跨栏插图，再在剩余水平条带中一次性找出全部栏间空白通道，确保中栏严格排在左栏之后。</p>
        </div>
        <div class="col">
          <h2 data-gt-id="c3h" data-gt-label="title" data-gt-order="7" data-gt-anchor="第三栏：合规与许可门禁">第三栏：合规与许可门禁</h2>
          <p data-gt-id="c3p1" data-gt-label="text" data-gt-order="8" data-gt-anchor="三栏丙一：所有进入商用候选池">三栏丙一：所有进入商用候选池的预训练权重与评测数据集必须通过自动许可审计，严格排除非商用与传染性协议。</p>
          <p data-gt-id="c3p2" data-gt-label="text" data-gt-order="9" data-gt-anchor="三栏丙二：本简报第三栏">三栏丙二：本简报第三栏内容结束于跨栏架构图之前，下游阅读顺序验证器将检查九个文本块的两两先后关系。</p>
        </div>
      </div>

      <div class="fig-wrap" data-gt-id="fig1" data-gt-label="figure" data-gt-order="10" data-gt-anchor="">
        <svg width="1040" height="175" viewBox="0 0 1040 175" xmlns="http://www.w3.org/2000/svg">
          <rect x="0" y="0" width="1040" height="175" fill="#ffffff"/>
          <rect x="30" y="45" width="190" height="82" rx="8" fill="#dbeafe" stroke="#1d4ed8" stroke-width="2"/>
          <text x="125" y="92" font-size="16" text-anchor="middle" fill="#1e3a8a">输入页面 PNG</text>
          <line x1="220" y1="86" x2="290" y2="86" stroke="#334155" stroke-width="2.5"/>
          <rect x="290" y="45" width="210" height="82" rx="8" fill="#dcfce7" stroke="#15803d" stroke-width="2"/>
          <text x="395" y="92" font-size="16" text-anchor="middle" fill="#14532d">ONNX 版面检测</text>
          <line x1="500" y1="86" x2="570" y2="86" stroke="#334155" stroke-width="2.5"/>
          <rect x="570" y="45" width="200" height="82" rx="8" fill="#fef3c7" stroke="#b45309" stroke-width="2"/>
          <text x="670" y="92" font-size="16" text-anchor="middle" fill="#78350f">XY-Cut++ 排序</text>
          <line x1="770" y1="86" x2="830" y2="86" stroke="#334155" stroke-width="2.5"/>
          <rect x="830" y="45" width="180" height="82" rx="8" fill="#ede9fe" stroke="#6d28d9" stroke-width="2"/>
          <text x="920" y="92" font-size="16" text-anchor="middle" fill="#4c1d95">双语分段输出</text>
        </svg>
      </div>
      <div class="cap" data-gt-id="fcap1" data-gt-label="caption" data-gt-order="11" data-gt-anchor="图 2：端侧文档版面解析流水线">
        图 2：端侧文档版面解析与跨栏阅读顺序重建流水线总览。
      </div>

      <div class="cols3">
        <div class="col">
          <p data-gt-id="b1" data-gt-label="text" data-gt-order="12" data-gt-anchor="下栏甲：架构图下方再次分为三栏">下栏甲：架构图下方再次分为三栏，用以验证 XY-Cut++ 在跨栏插图之后的下半区能否重新恢复三栏纵切结构。</p>
        </div>
        <div class="col">
          <p data-gt-id="b2" data-gt-label="text" data-gt-order="13" data-gt-anchor="下栏乙：实测内存峰值控制在合理区间">下栏乙：实测内存峰值控制在合理区间内，避免在 iOS 与 macOS 端侧后台扩展中触发系统内存回收机制。</p>
        </div>
        <div class="col">
          <p data-gt-id="b3" data-gt-label="text" data-gt-order="14" data-gt-anchor="下栏丙：最后一段收尾校验哨兵">下栏丙：最后一段收尾校验哨兵 ZH3COL-END 确保整页三栏简报零漏段、零误删正文。</p>
        </div>
      </div>

      <div class="ftr" data-gt-id="ftr1" data-gt-label="footer" data-gt-order="-1" data-gt-anchor="第 3 版">
        <span>第 3 版 · 技术专栏</span><span>2026-12-20</span>
      </div>
    </body></html>`
  },

  // 6. Japanese vertical-RL sidebar + horizontal 2-column main area
  {
    id: 'stress-06-ja-vertical-sidebar-horiz',
    category: 'ja_vertical_mixed',
    lang: 'ja',
    viewport: { width: 1180, height: 1460 },
    description: 'Japanese mixed layout: vertical-RL sidebar on left + horizontal title, 2-column prose, table, header, and footer',
    html: `<!doctype html><html><head><meta charset="utf-8"><style>
      * { box-sizing: border-box; margin: 0; padding: 0; }
      body { width: 1180px; height: 1460px; background: #f8f9fb; color: #161a1d; font-family: "Hiragino Sans", "Hiragino Kaku Gothic ProN", sans-serif; padding: 36px 44px; overflow: hidden; display: flex; flex-direction: column; }
      .hdr { display: flex; justify-content: space-between; font-size: 12px; color: #555; border-bottom: 1px solid #cbd5e1; padding-bottom: 6px; margin-bottom: 18px; }
      .body-row { display: flex; gap: 28px; flex: 1; }
      .vside {
        width: 148px; flex-shrink: 0; background: #fff7ed; border: 1.5px solid #fdba74; border-radius: 8px;
        padding: 20px 14px; display: flex; flex-direction: row-reverse; justify-content: space-around; align-items: flex-start;
      }
      .vtitle { writing-mode: vertical-rl; text-orientation: upright; font-size: 22px; font-weight: 700; color: #9a3412; letter-spacing: 0.14em; }
      .vtext { writing-mode: vertical-rl; text-orientation: upright; font-size: 15px; line-height: 1.8; color: #431407; }
      .main { flex: 1; display: flex; flex-direction: column; }
      h1 { font-size: 23px; color: #0f172a; border-bottom: 2px solid #0f766e; padding-bottom: 10px; margin-bottom: 18px; }
      .cols2 { display: grid; grid-template-columns: 1fr 1fr; gap: 28px; margin-bottom: 20px; }
      .col h2 { font-size: 16px; color: #0f766e; margin-bottom: 8px; }
      .col p { font-size: 14.8px; line-height: 1.75; margin-bottom: 12px; }
      .cap { font-size: 13px; font-weight: 600; color: #334155; margin-bottom: 6px; }
      table { width: 100%; border-collapse: collapse; font-size: 14px; background: #fff; margin-bottom: 18px; }
      th { background: #0f766e; color: #fff; padding: 8px 10px; text-align: left; border: 1px solid #115e59; }
      td { padding: 8px 10px; border: 1px solid #cbd5e1; }
      .note { font-size: 14.5px; line-height: 1.7; background: #fff; border: 1px solid #e2e8f0; padding: 14px 16px; border-radius: 6px; }
      .ftr { margin-top: auto; padding-top: 8px; border-top: 1px solid #cbd5e1; display: flex; justify-content: space-between; font-size: 12px; color: #555; }
    </style></head><body>
      <div class="hdr" data-gt-id="hdr1" data-gt-label="header" data-gt-order="-1" data-gt-anchor="日本語縦横混在レイアウト">
        <span>日本語縦横混在レイアウト評価基準</span><span>CC0-1.0 第6号</span>
      </div>
      <div class="body-row">
        <div class="vside">
          <div class="vtitle" data-gt-id="vt1" data-gt-label="title" data-gt-order="0" data-gt-anchor="重要なお知らせ">重要なお知らせ</div>
          <div class="vtext" data-gt-id="vp1" data-gt-label="text" data-gt-order="1" data-gt-anchor="縦書き側欄の案内文は">縦書き側欄の案内文は横書き本文と分離して保持されます。端末内処理により外部送信は一切行われません。</div>
        </div>
        <div class="main">
          <h1 data-gt-id="mh1" data-gt-label="title" data-gt-order="2" data-gt-anchor="1. 縦書きサイドバーと横書き二段組の統合解析">
            1. 縦書きサイドバーと横書き二段組の統合解析
          </h1>
          <div class="cols2">
            <div class="col">
              <h2 data-gt-id="clh" data-gt-label="title" data-gt-order="3" data-gt-anchor="左段：レイアウト分離">左段：レイアウト分離</h2>
              <p data-gt-id="clp1" data-gt-label="text" data-gt-order="4" data-gt-anchor="日左甲：日本の雑誌や広報誌では">日左甲：日本の雑誌や広報誌では、左端または右端に縦書きの帯や見出しを配置し、中央領域を横書きの二段組で構成する例が多く見られます。</p>
              <p data-gt-id="clp2" data-gt-label="text" data-gt-order="5" data-gt-anchor="日左乙：単純な座標ソートだけでは">日左乙：単純な座標ソートだけでは縦書き文字が横書き行と混ざり合い、翻訳エンジンへの入力文が著しく破損します。</p>
            </div>
            <div class="col">
              <h2 data-gt-id="crh" data-gt-label="title" data-gt-order="6" data-gt-anchor="右段：処理順序の保証">右段：処理順序の保証</h2>
              <p data-gt-id="crp1" data-gt-label="text" data-gt-order="7" data-gt-anchor="日右甲：領域検出モデルを用いて">日右甲：領域検出モデルを用いて縦書き帯と横書き本文を独立ブロックに分割し、XY-Cut++で自然な読解順を再構築します。</p>
              <p data-gt-id="crp2" data-gt-label="text" data-gt-order="8" data-gt-anchor="日右乙：金額表記や日程などの">日右乙：金額表記や日程などの重要固有表現は100%保持され、後段の対訳生成に正確に引き渡されます。</p>
            </div>
          </div>
          <div class="cap" data-gt-id="tcap1" data-gt-label="caption" data-gt-order="9" data-gt-anchor="表 1：運行スケジュールと料金一覧">
            表 1：運行スケジュールと料金一覧（東京駅発・2026年改正）
          </div>
          <table data-gt-id="tbl1" data-gt-label="table" data-gt-order="10" data-gt-anchor="のぞみ215号">
            <thead><tr><th>列車名</th><th>発車時刻</th><th>到着駅</th><th>指定席料金</th></tr></thead>
            <tbody>
              <tr><td>のぞみ215号</td><td>09:12</td><td>新大阪</td><td>¥14,720</td></tr>
              <tr><td>ひかり507号</td><td>10:03</td><td>京都</td><td>¥14,170</td></tr>
              <tr><td>こだま719号</td><td>10:57</td><td>名古屋</td><td>¥11,300</td></tr>
            </tbody>
          </table>
          <div class="note" data-gt-id="note1" data-gt-label="text" data-gt-order="11" data-gt-anchor="末尾注記：本ページの最終ブロック">
            末尾注記：本ページの最終ブロック JA-MIXED-END は表 1 の直後に配置され、フッターのページ番号とは明確に区別されます。
          </div>
        </div>
      </div>
      <div class="ftr" data-gt-id="ftr1" data-gt-label="footer" data-gt-order="-1" data-gt-anchor="6 / 24 ページ">
        <span>案内資料サンプル</span><span>6 / 24 ページ</span>
      </div>
    </body></html>`
  },

  // 7. Dark IDE window (header tabs, sidebar, code editor, terminal pane, status footer)
  {
    id: 'stress-07-dark-ide-split',
    category: 'dark_ide_code',
    lang: 'en',
    viewport: { width: 1280, height: 880 },
    description: 'Dark IDE window with top header bar, sidebar docs, syntax-highlighted code editor, bottom terminal code, and status footer',
    html: `<!doctype html><html><head><meta charset="utf-8"><style>
      * { box-sizing: border-box; margin: 0; padding: 0; }
      body { width: 1280px; height: 880px; background: #0d1117; color: #e6edf3; font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif; padding: 20px; overflow: hidden; display: flex; flex-direction: column; }
      .win { flex: 1; background: #161b22; border: 1px solid #30363d; border-radius: 10px; display: flex; flex-direction: column; overflow: hidden; }
      .topbar { background: #21262d; padding: 10px 18px; border-bottom: 1px solid #30363d; display: flex; justify-content: space-between; font-size: 13px; color: #8b949e; }
      .mid { flex: 1; display: flex; min-height: 0; }
      .side { width: 320px; border-right: 1px solid #30363d; padding: 18px; background: #0f141b; }
      .side h2 { font-size: 16px; color: #f0f6fc; margin-bottom: 10px; }
      .side p { font-size: 13.5px; line-height: 1.6; color: #c9d1d9; margin-bottom: 12px; }
      .right { flex: 1; display: flex; flex-direction: column; padding: 16px 20px; gap: 14px; }
      .pane-title { font-size: 14px; font-weight: 600; color: #79c0ff; margin-bottom: 4px; }
      pre.codebox {
        background: #0d1117; border: 1px solid #30363d; border-radius: 6px; padding: 14px 16px;
        font-family: Menlo, "SF Mono", Monaco, monospace; font-size: 14px; line-height: 1.65; color: #e6edf3;
        white-space: pre; overflow: hidden;
      }
      .kw { color: #ff7b72; } .fn { color: #d2a8ff; } .str { color: #a5d6ff; } .cm { color: #8b949e; } .num { color: #79c0ff; }
      .term {
        background: #090d12; border: 1px solid #30363d; border-radius: 6px; padding: 12px 16px;
        font-family: Menlo, "SF Mono", Monaco, monospace; font-size: 13.5px; line-height: 1.6; color: #7ee787;
        white-space: pre;
      }
      .statusbar { background: #1f6feb; color: #fff; font-size: 12px; padding: 5px 16px; display: flex; justify-content: space-between; }
    </style></head><body>
      <div class="win">
        <div class="topbar" data-gt-id="hdr1" data-gt-label="header" data-gt-order="-1" data-gt-anchor="verify_macos_doclayout.swift">
          <span>BelliedMonkey IDE · eval/colab/bel465/verify_macos_doclayout.swift</span><span>UTF-8 · Swift 6.0</span>
        </div>
        <div class="mid">
          <div class="side">
            <h2 data-gt-id="st1" data-gt-label="title" data-gt-order="0" data-gt-anchor="Architecture Notes">Architecture Notes</h2>
            <p data-gt-id="sp1" data-gt-label="text" data-gt-order="1" data-gt-anchor="SIDE_A: Code panes in dark">SIDE_A: Code panes in dark IDEs must be classified as code blocks so the translator leaves identifiers, flags, and stack traces untouched.</p>
            <p data-gt-id="sp2" data-gt-label="text" data-gt-order="2" data-gt-anchor="SIDE_B: Meanwhile, prose documentation">SIDE_B: Meanwhile, prose documentation in the left inspector panel should still translate cleanly into the user's target language without cross-pane splicing.</p>
          </div>
          <div class="right">
            <div>
              <div class="pane-title" data-gt-id="ct1" data-gt-label="title" data-gt-order="3" data-gt-anchor="ONNX Runtime Session Loader">ONNX Runtime Session Loader</div>
              <pre class="codebox" data-gt-id="code1" data-gt-label="code" data-gt-order="4" data-gt-anchor="func runDocLayout"><span class="kw">func</span> <span class="fn">runDocLayout</span>(session: OpaquePointer, rgb: [Float]) -&gt; [RegionBox] {
    <span class="kw">let</span> dims: [Int64] = [<span class="num">1</span>, <span class="num">3</span>, <span class="num">640</span>, <span class="num">640</span>]
    <span class="kw">let</span> confThreshold: Float = <span class="num">0.35</span>
    <span class="cm">// Keep raw tensor pinned inside withUnsafeMutableBytes under -O</span>
    <span class="kw">let</span> rawBoxes = <span class="fn">ortRunInference</span>(session, input: rgb, shape: dims)
    <span class="kw">return</span> rawBoxes.<span class="fn">filter</span> { $0.score &gt;= confThreshold }
}</pre>
            </div>
            <div>
              <div class="pane-title" data-gt-id="ct2" data-gt-label="title" data-gt-order="5" data-gt-anchor="Terminal Benchmark Output">Terminal Benchmark Output</div>
              <pre class="term" data-gt-id="code2" data-gt-label="code" data-gt-order="6" data-gt-anchor="verify_macos_doclayout">$ /usr/bin/time -l ./verify_macos_doclayout --model egret_m_int8.onnx --threads 4
[ORT 1.28.2] loaded in 44.2 ms | input=[1,3,640,640] | cpu_4t P50=19.4 ms P90=21.1 ms
peak_rss_mb=134.8 | status=OK | boxes_detected=11</pre>
            </div>
          </div>
        </div>
        <div class="statusbar" data-gt-id="ftr1" data-gt-label="footer" data-gt-order="-1" data-gt-anchor="Ln 42, Col 18">
          <span>main* · 0 errors, 0 warnings</span><span>Ln 42, Col 18 · Spaces: 4</span>
        </div>
      </div>
    </body></html>`
  },

  // 8. Dark technical docs + mixed code blocks + table + footer
  {
    id: 'stress-08-dark-terminal-docs',
    category: 'dark_docs_code',
    lang: 'en',
    viewport: { width: 1220, height: 1120 },
    description: 'Dark developer documentation with header, prose sections, two code blocks, config table, and footer',
    html: `<!doctype html><html><head><meta charset="utf-8"><style>
      * { box-sizing: border-box; margin: 0; padding: 0; }
      body { width: 1220px; height: 1120px; background: #11161f; color: #e2e8f0; font-family: -apple-system, BlinkMacSystemFont, "Helvetica Neue", sans-serif; padding: 34px 48px; overflow: hidden; display: flex; flex-direction: column; }
      .hdr { display: flex; justify-content: space-between; font-size: 12.5px; color: #94a3b8; border-bottom: 1px solid #334155; padding-bottom: 8px; margin-bottom: 20px; }
      h1 { font-size: 25px; color: #f8fafc; margin-bottom: 14px; }
      p { font-size: 15px; line-height: 1.65; color: #cbd5e1; margin-bottom: 14px; }
      pre { background: #090d14; border: 1px solid #334155; border-radius: 8px; padding: 14px 18px; font-family: Menlo, Monaco, monospace; font-size: 14px; line-height: 1.65; color: #e2e8f0; margin-bottom: 18px; white-space: pre; }
      .cmd { color: #7ee787; } .out { color: #79c0ff; }
      .cap { font-size: 13.5px; font-weight: 600; color: #93c5fd; margin-bottom: 6px; }
      table { width: 100%; border-collapse: collapse; font-size: 14px; margin-bottom: 18px; }
      th { background: #1e293b; color: #f8fafc; padding: 9px 12px; text-align: left; border: 1px solid #334155; }
      td { padding: 9px 12px; border: 1px solid #334155; background: #0f172a; }
      .ftr { margin-top: auto; padding-top: 10px; border-top: 1px solid #334155; display: flex; justify-content: space-between; font-size: 12px; color: #94a3b8; }
    </style></head><body>
      <div class="hdr" data-gt-id="hdr1" data-gt-label="header" data-gt-order="-1" data-gt-anchor="Developer CLI Reference">
        <span>Developer CLI Reference · v2.4</span><span>docs.local/layout-engine</span>
      </div>
      <h1 data-gt-id="t1" data-gt-label="title" data-gt-order="0" data-gt-anchor="Exporting Quantized Document Layout Models">
        Exporting Quantized Document Layout Models
      </h1>
      <p data-gt-id="p1" data-gt-label="text" data-gt-order="1" data-gt-anchor="DOCS_P1: Run the isolated export command">DOCS_P1: Run the isolated export command below inside the worktree virtual environment to convert FP32 PyTorch weights into compact INT8 ONNX graphs compatible with Apple Silicon CPU threads.</p>
      <pre data-gt-id="code1" data-gt-label="code" data-gt-order="2" data-gt-anchor="python3 export_egret.py"><span class="cmd">$ uv run --python 3.12 python3 export_egret.py --model ds4sd/docling-layout-egret-medium --int8</span>
<span class="out">[export] opset=17 input=[1,3,640,640] fp32_mb=77.4 int8_mb=20.2 max_box_diff=0.0041</span></pre>
      <p data-gt-id="p2" data-gt-label="text" data-gt-order="3" data-gt-anchor="DOCS_P2: Verify the exported artifact">DOCS_P2: Verify the exported artifact against the commercial-shippable license gate before benchmarking latency and peak resident memory on macOS.</p>
      <div class="cap" data-gt-id="tcap1" data-gt-label="caption" data-gt-order="4" data-gt-anchor="Table 2: Runtime environment flags">
        Table 2: Runtime environment flags for deterministic ONNX layout inference
      </div>
      <table data-gt-id="tbl1" data-gt-label="table" data-gt-order="5" data-gt-anchor="ORT_INTRA_THREADS">
        <thead><tr><th>Flag</th><th>Default</th><th>Purpose</th></tr></thead>
        <tbody>
          <tr><td>ORT_INTRA_THREADS</td><td>4</td><td>Limits intra-op CPU thread pool on Apple M2 Pro</td></tr>
          <tr><td>LAYOUT_CONF_MIN</td><td>0.35</td><td>Minimum region confidence before XY-Cut++</td></tr>
          <tr><td>DROP_HEADER_FOOTER</td><td>true</td><td>Strips running headers and page numbers safely</td></tr>
        </tbody>
      </table>
      <pre data-gt-id="code2" data-gt-label="code" data-gt-order="6" data-gt-anchor="check_license.py"><span class="cmd">$ python3 eval/colab/check_license.py eval/colab/manifests/bel465-doclayout-eval.json</span>
<span class="out">PASS: bel465-doclayout-eval · target=commercial_shippable</span></pre>
      <p data-gt-id="p3" data-gt-label="text" data-gt-order="7" data-gt-anchor="DOCS_P3: Dark-mode developer pages combine">DOCS_P3: Dark-mode developer pages combine low-contrast chrome, syntax colors, tables, and prose; accurate code-block detection prevents mangled shell commands.</p>
      <div class="ftr" data-gt-id="ftr1" data-gt-label="footer" data-gt-order="-1" data-gt-anchor="Copyright CC0-1.0">
        <span>Copyright CC0-1.0 · Offline Fixture</span><span>Page 2 of 2</span>
      </div>
    </body></html>`
  },

  // 9. Math-heavy 2-column paper (5 display formulas + theorems)
  {
    id: 'stress-09-math-heavy-2col',
    category: 'math_heavy_2col',
    lang: 'en',
    viewport: { width: 1160, height: 1540 },
    description: 'Math-heavy 2-column paper with 5 display formulas (fractions, integrals, summations, matrices), prose, header, and footer',
    html: `<!doctype html><html><head><meta charset="utf-8"><style>
      * { box-sizing: border-box; margin: 0; padding: 0; }
      body { width: 1160px; height: 1540px; background: #fff; color: #111; font-family: Georgia, "Times New Roman", serif; padding: 40px 54px; overflow: hidden; display: flex; flex-direction: column; }
      .hdr { display: flex; justify-content: space-between; font-size: 12px; color: #555; border-bottom: 1px solid #bbb; padding-bottom: 6px; margin-bottom: 18px; }
      h1 { font-size: 23px; text-align: center; margin-bottom: 18px; }
      .cols2 { display: grid; grid-template-columns: 1fr 1fr; gap: 36px; flex: 1; align-content: start; }
      .col h2 { font-size: 15.5px; margin: 4px 0 8px; }
      .col p { font-size: 14px; line-height: 1.56; margin-bottom: 10px; text-align: justify; }
      .ftr { margin-top: auto; padding-top: 8px; border-top: 1px solid #ccc; text-align: center; font-size: 12px; color: #555; }
      ${SHARED_MATH_CSS}
    </style></head><body>
      <div class="hdr" data-gt-id="hdr1" data-gt-label="header" data-gt-order="-1" data-gt-anchor="Annals of Mathematical Acoustics">
        <span>Annals of Mathematical Acoustics · Vol. 31</span><span>Display Formula Stress Set</span>
      </div>
      <h1 data-gt-id="t1" data-gt-label="title" data-gt-order="0" data-gt-anchor="Variational Bounds for Spectral Attention and Decay">
        Variational Bounds for Spectral Attention and Decay
      </h1>
      <div class="cols2">
        <div class="col">
          <h2 data-gt-id="lh1" data-gt-label="title" data-gt-order="1" data-gt-anchor="1. Continuous Energy Operator">1. Continuous Energy Operator</h2>
          <p data-gt-id="lp1" data-gt-label="text" data-gt-order="2" data-gt-anchor="MATH_L1: Let x(t) denote a">MATH_L1: Let x(t) denote a square-integrable acoustic waveform windowed over interval [0, T]. Its short-time Fourier representation satisfies Parseval's identity:</p>
          <div class="math-box" data-gt-id="f1" data-gt-label="formula" data-gt-order="3" data-gt-anchor="X(w)">
            <span class="math-expr">X(&omega;) = <span class="bigop">&int;</span><sub>&minus;&infin;</sub><sup>+&infin;</sup> x(t) w(t &minus; &tau;) e<sup>&minus;i&omega;t</sup> dt</span>
            <span class="math-num">(1)</span>
          </div>
          <p data-gt-id="lp2" data-gt-label="text" data-gt-order="4" data-gt-anchor="MATH_L2: For discrete memory retrieval">MATH_L2: For discrete memory retrieval with half-life stability S, the retention probability follows an exponential power law:</p>
          <div class="math-box" data-gt-id="f2" data-gt-label="formula" data-gt-order="5" data-gt-anchor="R(t, S)">
            <span class="math-expr">R(t, S) = (1 + <span class="frac"><span class="num">t</span><span class="den">9 &middot; S</span></span>)<sup>&minus;1</sup></span>
            <span class="math-num">(2)</span>
          </div>
          <p data-gt-id="lp3" data-gt-label="text" data-gt-order="6" data-gt-anchor="MATH_L3: Minimizing expected cross-entropy">MATH_L3: Minimizing expected cross-entropy yields the optimal review interval gradient with respect to prior difficulty d:</p>
          <div class="math-box" data-gt-id="f3" data-gt-label="formula" data-gt-order="7" data-gt-anchor="nabla_theta">
            <span class="math-expr">&nabla;<sub>&theta;</sub> J(&theta;) = <span class="frac"><span class="num">1</span><span class="den">M</span></span> <span class="bigop">&sum;</span><sub>m=1</sub><sup>M</sup> (p&#770;<sub>m</sub> &minus; y<sub>m</sub>) &phi;(x<sub>m</sub>)</span>
            <span class="math-num">(3)</span>
          </div>
        </div>
        <div class="col">
          <h2 data-gt-id="rh1" data-gt-label="title" data-gt-order="8" data-gt-anchor="2. Scaled Dot-Product Stability">2. Scaled Dot-Product Stability</h2>
          <p data-gt-id="rp1" data-gt-label="text" data-gt-order="9" data-gt-anchor="MATH_R1: In transformer-based layout">MATH_R1: In transformer-based layout decoders, query-key attention weights scale inversely with the square root of head dimension d<sub>k</sub>:</p>
          <div class="math-box" data-gt-id="f4" data-gt-label="formula" data-gt-order="10" data-gt-anchor="Attention(Q, K, V)">
            <span class="math-expr"><span class="rm">Attention</span>(Q, K, V) = <span class="rm">softmax</span>(<span class="frac"><span class="num">QK<sup>T</sup></span><span class="den">&radic;d<sub>k</sub></span></span>) V</span>
            <span class="math-num">(4)</span>
          </div>
          <p data-gt-id="rp2" data-gt-label="text" data-gt-order="11" data-gt-anchor="MATH_R2: Combining generalized IoU">MATH_R2: Combining generalized IoU and focal classification loss bounds the detection error across small formula regions:</p>
          <div class="math-box" data-gt-id="f5" data-gt-label="formula" data-gt-order="12" data-gt-anchor="L_det">
            <span class="math-expr">L<sub><span class="rm">det</span></sub> = &lambda;<sub>1</sub> &Vert;b &minus; b&#770;&Vert;<sub>1</sub> + &lambda;<sub>2</sub> (1 &minus; GIoU(b, b&#770;))</span>
            <span class="math-num">(5)</span>
          </div>
          <p data-gt-id="rp3" data-gt-label="text" data-gt-order="13" data-gt-anchor="MATH_R3: Accurate recall on Equations">MATH_R3: Accurate recall on Equations (1) through (5) ensures that bilingual document overlays preserve symbolic equations cleanly without corrupting subscripts or Greek symbols.</p>
        </div>
      </div>
      <div class="ftr" data-gt-id="ftr1" data-gt-label="footer" data-gt-order="-1" data-gt-anchor="107">107</div>
    </body></html>`
  },

  // 10. Skewed -2.5 deg bilingual complex tables + formula + captions
  {
    id: 'stress-10-complex-table-skew25',
    category: 'skew_tables_math',
    lang: 'en',
    viewport: { width: 1160, height: 1520 },
    description: 'Bilingual technical specification tilted -2.5 degrees with two multi-column tables, captions, formula, prose, header, and footer',
    html: `<!doctype html><html><head><meta charset="utf-8"><style>
      * { box-sizing: border-box; margin: 0; padding: 0; }
      body { width: 1160px; height: 1520px; background: #e5e7eb; padding: 66px 70px; overflow: hidden; font-family: "Helvetica Neue", "PingFang SC", Arial, sans-serif; }
      .sheet {
        width: 1020px; height: 1388px; background: #ffffff; border: 1px solid #cbd5e1;
        box-shadow: 0 4px 16px rgba(0,0,0,0.08); padding: 38px 46px;
        transform: rotate(-2.5deg); transform-origin: center center;
        display: flex; flex-direction: column;
      }
      .hdr { display: flex; justify-content: space-between; font-size: 12px; color: #64748b; border-bottom: 1px solid #cbd5e1; padding-bottom: 6px; margin-bottom: 18px; }
      h1 { font-size: 22px; color: #0f172a; margin-bottom: 12px; }
      p { font-size: 14.5px; line-height: 1.62; color: #1e293b; margin-bottom: 14px; }
      .cap { font-size: 13.5px; font-weight: 700; color: #0f172a; margin: 6px 0; }
      table { width: 100%; border-collapse: collapse; font-size: 13.5px; margin-bottom: 18px; }
      th { background: #1e293b; color: #fff; padding: 8px 10px; text-align: left; border: 1px solid #334155; }
      td { padding: 8px 10px; border: 1px solid #cbd5e1; }
      tr:nth-child(even) td { background: #f8fafc; }
      .ftr { margin-top: auto; padding-top: 8px; border-top: 1px solid #cbd5e1; display: flex; justify-content: space-between; font-size: 12px; color: #64748b; }
      ${SHARED_MATH_CSS}
    </style></head><body>
      <div class="sheet">
        <div class="hdr" data-gt-id="hdr1" data-gt-label="header" data-gt-order="-1" data-gt-anchor="Quarterly Hardware Telemetry">
          <span>Quarterly Hardware Telemetry · -2.5 deg Scan</span><span>Spec Rev. 2026.12</span>
        </div>
        <h1 data-gt-id="t1" data-gt-label="title" data-gt-order="0" data-gt-anchor="On-Device Latency and Memory Budget Specification">
          On-Device Latency and Memory Budget Specification (端侧性能基线)
        </h1>
        <p data-gt-id="p1" data-gt-label="text" data-gt-order="1" data-gt-anchor="TBL_S1: This skewed specification tests">TBL_S1: This skewed specification tests whether layout detectors preserve table boundaries and captions under -2.5 degree rotation without merging adjacent rows into prose.</p>
        <div class="cap" data-gt-id="tcap1" data-gt-label="caption" data-gt-order="2" data-gt-anchor="Table A: Quantization footprint comparison">
          Table A: Quantization footprint comparison across Apple Silicon runtime modes
        </div>
        <table data-gt-id="tbl1" data-gt-label="table" data-gt-order="3" data-gt-anchor="FP32 Baseline">
          <thead><tr><th>Precision</th><th>Disk Size</th><th>Cold Load</th><th>P50 Latency</th><th>Peak RSS</th></tr></thead>
          <tbody>
            <tr><td>FP32 Baseline</td><td>22.6 MB</td><td>58.0 ms</td><td>28.4 ms</td><td>198 MB</td></tr>
            <tr><td>FP16 Compact</td><td>11.3 MB</td><td>41.2 ms</td><td>20.1 ms</td><td>154 MB</td></tr>
            <tr><td>INT8 Dynamic</td><td>20.2 MB</td><td>46.5 ms</td><td>18.7 ms</td><td>142 MB</td></tr>
          </tbody>
        </table>
        <p data-gt-id="p2" data-gt-label="text" data-gt-order="4" data-gt-anchor="TBL_S2: Effective page throughput">TBL_S2: Effective page throughput combines Vision OCR recognition time with layout inference and XY-Cut++ ordering:</p>
        <div class="math-box" data-gt-id="f1" data-gt-label="formula" data-gt-order="5" data-gt-anchor="T_total">
          <span class="math-expr">T<sub><span class="rm">total</span></sub> = T<sub><span class="rm">ocr</span></sub> + T<sub><span class="rm">layout</span></sub> + T<sub><span class="rm">xycut</span></sub> &le; 250 <span class="rm">ms</span></span>
          <span class="math-num">(A.1)</span>
        </div>
        <div class="cap" data-gt-id="tcap2" data-gt-label="caption" data-gt-order="6" data-gt-anchor="Table B: Regional compliance checklist">
          Table B: Regional compliance checklist (国际版 / 中国版双合规清单)
        </div>
        <table data-gt-id="tbl2" data-gt-label="table" data-gt-order="7" data-gt-anchor="Apache-2.0">
          <thead><tr><th>Check Item</th><th>Global Flavor</th><th>China Flavor</th><th>Gate</th></tr></thead>
          <tbody>
            <tr><td>Model License</td><td>Apache-2.0</td><td>Apache-2.0</td><td>check_license.py</td></tr>
            <tr><td>Cloud Upload</td><td>None (0 bytes)</td><td>None (0 bytes)</td><td>Local-first</td></tr>
            <tr><td>Brand Hygiene</td><td>Clean</td><td>Clean (0 hits)</td><td>build.js</td></tr>
          </tbody>
        </table>
        <p data-gt-id="p3" data-gt-label="text" data-gt-order="8" data-gt-anchor="TBL_S3: All numerical cells and">TBL_S3: All numerical cells and bilingual labels must remain ordered strictly from Table A through Equation (A.1) to Table B and this closing paragraph.</p>
        <div class="ftr" data-gt-id="ftr1" data-gt-label="footer" data-gt-order="-1" data-gt-anchor="Page 11">
          <span>BM-Docs Stress Fixture 10</span><span>Page 11</span>
        </div>
      </div>${GRAIN_SVG}
    </body></html>`
  },

  // 11. Adversarial Header/Footer Edge Case (tests body false-drop rate <= 0.5%!)
  {
    id: 'stress-11-dense-header-footer-edge',
    category: 'header_footer_edge',
    lang: 'en',
    viewport: { width: 1160, height: 1480 },
    description: 'Adversarial top/bottom margin page testing header/footer precision and zero false drop of short top/bottom body lines',
    html: `<!doctype html><html><head><meta charset="utf-8"><style>
      * { box-sizing: border-box; margin: 0; padding: 0; }
      body { width: 1160px; height: 1480px; background: #fff; color: #161616; font-family: Georgia, "Times New Roman", serif; padding: 30px 56px; overflow: hidden; display: flex; flex-direction: column; }
      .hdr { display: flex; justify-content: space-between; font-size: 11.5px; color: #666; border-bottom: 1px solid #ddd; padding-bottom: 5px; margin-bottom: 18px; }
      h1 { font-size: 20px; margin-bottom: 12px; color: #111; }
      .cols2 { display: grid; grid-template-columns: 1fr 1fr; gap: 36px; flex: 1; align-content: start; }
      .col h2 { font-size: 15.5px; margin: 4px 0 8px; }
      .col p { font-size: 14.5px; line-height: 1.62; margin-bottom: 14px; text-align: justify; }
      .bottom-body { font-size: 14.5px; line-height: 1.55; margin-top: 12px; padding: 10px 0; border-top: 1px dashed #d4d4d4; }
      .ftr { margin-top: 16px; padding-top: 6px; border-top: 1px solid #ccc; text-align: center; font-size: 11.5px; color: #666; }
    </style></head><body>
      <div class="hdr" data-gt-id="hdr1" data-gt-label="header" data-gt-order="-1" data-gt-anchor="Annual Systems Review 2026">
        <span>Annual Systems Review 2026</span><span>Running Header · Chapter 7</span>
      </div>
      <h1 data-gt-id="t1" data-gt-label="title" data-gt-order="0" data-gt-anchor="7.1 Guarding Against False Body Deletion">
        7.1 Guarding Against False Body Deletion
      </h1>
      <div class="cols2">
        <div class="col">
          <p data-gt-id="lp1" data-gt-label="text" data-gt-order="1" data-gt-anchor="EDGE_L1: Naive geometric margin crops">EDGE_L1: Naive geometric margin crops delete the top 8% and bottom 8% of every page. On dense conference layouts, that rule silently amputates real section headings and closing conclusions.</p>
          <p data-gt-id="lp2" data-gt-label="text" data-gt-order="2" data-gt-anchor="EDGE_L2: In BelliedMonkey Translator, silent">EDGE_L2: In BelliedMonkey Translator, silent paragraph drops violate our core UX-12 invariant. Every substantive sentence must reach the user even when positioned close to page margins.</p>
          <p data-gt-id="lp3" data-gt-label="text" data-gt-order="3" data-gt-anchor="EDGE_L3: Therefore, header and footer">EDGE_L3: Therefore, header and footer stripping may only remove regions explicitly classified as page headers, footers, or page numbers with high calibrated confidence and margin-band spatial verification.</p>
          <p data-gt-id="lp4" data-gt-label="text" data-gt-order="4" data-gt-anchor="EDGE_L4: Short one-line headings immediately">EDGE_L4: Short one-line headings immediately below the running rule, such as Section 7.1 above, must always survive untouched and remain at index zero of the reading order.</p>
          <p data-gt-id="lp5" data-gt-label="text" data-gt-order="5" data-gt-anchor="EDGE_L5: Similarly, short summary lines">EDGE_L5: Similarly, short summary lines near the bottom of the page contain actionable citations or legal clauses whose omission breaks document faithfulness.</p>
        </div>
        <div class="col">
          <h2 data-gt-id="rh1" data-gt-label="title" data-gt-order="6" data-gt-anchor="7.2 Quantitative Safety Envelope">7.2 Quantitative Safety Envelope</h2>
          <p data-gt-id="rp1" data-gt-label="text" data-gt-order="7" data-gt-anchor="EDGE_R1: We enforce a strict">EDGE_R1: We enforce a strict false-drop ceiling of 0.5% across all ground-truth body blocks. Whenever a candidate region near the bottom edge carries sentence punctuation or spans more than 45% width with body font height, it defaults to retention.</p>
          <p data-gt-id="rp2" data-gt-label="text" data-gt-order="8" data-gt-anchor="EDGE_R2: Conversely, isolated page numbers">EDGE_R2: Conversely, isolated page numbers like "- 27 -" and thin running banners like "Annual Systems Review 2026" sit cleanly inside the top or bottom 5% margin bands and are stripped safely.</p>
          <p data-gt-id="rp3" data-gt-label="text" data-gt-order="9" data-gt-anchor="EDGE_R3: This asymmetric risk policy">EDGE_R3: This asymmetric risk policy favors zero lost body content over aggressive cosmetic pruning, matching user expectations in legal, academic, and financial reading workflows.</p>
          <p data-gt-id="rp4" data-gt-label="text" data-gt-order="10" data-gt-anchor="EDGE_R4: All ten body blocks on">EDGE_R4: All body blocks on this adversarial fixture, including the full-width closing line below, must be retained 100% intact.</p>
        </div>
      </div>
      <div class="bottom-body" data-gt-id="bot1" data-gt-label="text" data-gt-order="11" data-gt-anchor="EDGE_BOTTOM_KEEP: See Appendix A">
        EDGE_BOTTOM_KEEP: See Appendix A for complete ablation logs and deterministic reproduction checksums (must NOT be misclassified as footer).
      </div>
      <div class="ftr" data-gt-id="ftr1" data-gt-label="footer" data-gt-order="-1" data-gt-anchor="- 27 -">- 27 -</div>
    </body></html>`
  },

  // 12. Bilingual ZH/EN multi-band technical report (2-col + spanning code + spanning table + 2-col)
  {
    id: 'stress-12-cjk-en-mixed-multiband',
    category: 'cjk_en_multiband',
    lang: 'zh',
    viewport: { width: 1180, height: 1560 },
    description: 'Bilingual ZH/EN multi-band report: header, title, 2-col intro, spanning code block, spanning table+caption, 2-col conclusion, footer',
    html: `<!doctype html><html><head><meta charset="utf-8"><style>
      * { box-sizing: border-box; margin: 0; padding: 0; }
      body { width: 1180px; height: 1560px; background: #fff; color: #161616; font-family: "PingFang SC", Georgia, sans-serif; padding: 38px 52px; overflow: hidden; display: flex; flex-direction: column; }
      .hdr { display: flex; justify-content: space-between; font-size: 12px; color: #555; border-bottom: 1px solid #bbb; padding-bottom: 6px; margin-bottom: 16px; }
      h1 { font-size: 23px; text-align: center; margin-bottom: 16px; }
      .cols2 { display: grid; grid-template-columns: 1fr 1fr; gap: 34px; margin-bottom: 16px; }
      .col h2 { font-size: 15.5px; margin-bottom: 8px; color: #0f172a; }
      .col p { font-size: 14.2px; line-height: 1.65; margin-bottom: 10px; text-align: justify; }
      pre { background: #1e293b; color: #e2e8f0; border-radius: 6px; padding: 12px 16px; font-family: Menlo, Monaco, monospace; font-size: 13.5px; line-height: 1.6; margin-bottom: 16px; white-space: pre; }
      .cap { font-size: 13px; font-weight: 700; text-align: center; margin-bottom: 6px; color: #1e293b; }
      table { width: 100%; border-collapse: collapse; font-size: 13.5px; margin-bottom: 16px; }
      th { background: #1e293b; color: #fff; padding: 7px 10px; text-align: left; border: 1px solid #334155; }
      td { padding: 7px 10px; border: 1px solid #cbd5e1; }
      .ftr { margin-top: auto; padding-top: 8px; border-top: 1px solid #ccc; display: flex; justify-content: space-between; font-size: 12px; color: #555; }
    </style></head><body>
      <div class="hdr" data-gt-id="hdr1" data-gt-label="header" data-gt-order="-1" data-gt-anchor="中英混排多带技术报告">
        <span>中英混排多带技术报告 · BEL-465</span><span>Mixed-Script Multi-Band Suite</span>
      </div>
      <h1 data-gt-id="t1" data-gt-label="title" data-gt-order="0" data-gt-anchor="中英混排技术文档的跨栏代码与表格联合排序">
        中英混排技术文档的跨栏代码与表格联合排序
      </h1>
      <div class="cols2">
        <div class="col">
          <h2 data-gt-id="t_lh" data-gt-label="title" data-gt-order="1" data-gt-anchor="1. 上半区左栏（中文摘要）">1. 上半区左栏（中文摘要）</h2>
          <p data-gt-id="t_lp1" data-gt-label="text" data-gt-order="2" data-gt-anchor="混排上左：真实工程白皮书">混排上左：真实工程白皮书常在同一页面交替出现双栏中英说明、通栏代码块以及通栏性能对照表。单次纵切方案无法处理这种多带交替结构。</p>
        </div>
        <div class="col">
          <h2 data-gt-id="t_rh" data-gt-label="title" data-gt-order="3" data-gt-anchor="2. Top-Right (English Summary)">2. Top-Right (English Summary)</h2>
          <p data-gt-id="t_rp1" data-gt-label="text" data-gt-order="4" data-gt-anchor="MIX_TOP_R: XY-Cut++ recursively isolates">MIX_TOP_R: XY-Cut++ recursively isolates full-width code listings and spanning tables as horizontal bands, ordering upper columns before middle code/table blocks and lower columns afterwards.</p>
        </div>
      </div>

      <pre data-gt-id="code1" data-gt-label="code" data-gt-order="5" data-gt-anchor="def xy_cut_plus_plus">def xy_cut_plus_plus(regions, page_w, page_h):
    # Partition spanning elements (>0.62*W) first, then recursively X/Y split
    bands = split_horizontal_bands(regions, min_gap=0.008 * page_h)
    return [r for band in bands for r in split_vertical_columns(band, page_w)]</pre>

      <div class="cap" data-gt-id="tcap1" data-gt-label="caption" data-gt-order="6" data-gt-anchor="表 3：多带混排页面各组件检测目标">
        表 3：多带混排页面各组件检测目标与端侧门禁阈值
      </div>
      <table data-gt-id="tbl1" data-gt-label="table" data-gt-order="7" data-gt-anchor="Reading Order">
        <thead><tr><th>Metric</th><th>Target Gate</th><th>Phase 1 Zero-Shot Role</th></tr></thead>
        <tbody>
          <tr><td>Model Disk Size</td><td>&le; 30 MB</td><td>Single ONNX binary bundled on-device</td></tr>
          <tr><td>M2 Pro Latency</td><td>&le; 25 ms/page</td><td>Native ORT 1.28.2 CPU 2T/4T</td></tr>
          <tr><td>Reading Order</td><td>&ge; 95.0%</td><td>Stress 12-page + BM-Docs D2a/D2b</td></tr>
          <tr><td>Body False-Drop</td><td>&le; 0.5%</td><td>UX-12 zero silent content loss</td></tr>
        </tbody>
      </table>

      <div class="cols2">
        <div class="col">
          <h2 data-gt-id="b_lh" data-gt-label="title" data-gt-order="8" data-gt-anchor="3. 下半区左栏（中文结论）">3. 下半区左栏（中文结论）</h2>
          <p data-gt-id="b_lp1" data-gt-label="text" data-gt-order="9" data-gt-anchor="混排下左：在完成通栏代码与表 3 之后">混排下左：在完成通栏代码与表 3 之后，阅读顺序应先进入本段下半区左栏中文结论，再衔接右栏英文收尾。</p>
        </div>
        <div class="col">
          <h2 data-gt-id="b_rh" data-gt-label="title" data-gt-order="10" data-gt-anchor="4. Bottom-Right (Final Check)">4. Bottom-Right (Final Check)</h2>
          <p data-gt-id="b_rp1" data-gt-label="text" data-gt-order="11" data-gt-anchor="MIX_BOT_R: Final sentinel MIX12-END">MIX_BOT_R: Final sentinel MIX12-END confirms complete multi-band ordering across Chinese and English regions with zero dropped body lines.</p>
        </div>
      </div>

      <div class="ftr" data-gt-id="ftr1" data-gt-label="footer" data-gt-order="-1" data-gt-anchor="Page 12 of 12">
        <span>BEL-465 Synthetic Stress Suite</span><span>Page 12 of 12</span>
      </div>
    </body></html>`
  },
];

async function extractDomGt(cdp, sessionId, width, height) {
  const expr = `(() => {
    const W = ${width}, H = ${height};
    const els = Array.from(document.querySelectorAll('[data-gt-id]'));
    const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
    const blocks = [];
    let clipped = [];

    function tightInkRect(el) {
      // Compute tight bounding box of all non-whitespace text ranges inside el
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, null);
      let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
      let found = false;
      let node;
      while ((node = walker.nextNode())) {
        if (!node.nodeValue || !node.nodeValue.trim()) continue;
        const range = document.createRange();
        range.selectNodeContents(node);
        for (const r of range.getClientRects()) {
          if (r.width < 0.5 || r.height < 0.5) continue;
          found = true;
          if (r.left < x1) x1 = r.left;
          if (r.top < y1) y1 = r.top;
          if (r.right > x2) x2 = r.right;
          if (r.bottom > y2) y2 = r.bottom;
        }
      }
      // Include fraction horizontal bars / sub-elements inside formula boxes
      if (el.dataset.gtLabel === 'formula') {
        for (const sub of el.querySelectorAll('.frac, .num, .den, .math-num')) {
          const r = sub.getBoundingClientRect();
          if (r.width < 0.5 || r.height < 0.5) continue;
          found = true;
          if (r.left < x1) x1 = r.left;
          if (r.top < y1) y1 = r.top;
          if (r.right > x2) x2 = r.right;
          if (r.bottom > y2) y2 = r.bottom;
        }
      }
      if (!found) {
        const er = el.getBoundingClientRect();
        return { left: er.left, top: er.top, right: er.right, bottom: er.bottom };
      }
      const pad = 2;
      return { left: x1 - pad, top: y1 - pad, right: x2 + pad, bottom: y2 + pad };
    }

    function pushBlock(id, label, order, anchor, text, r) {
      if (r.right > W + 4 || r.bottom > H + 4 || r.left < -4 || r.top < -4) {
        clipped.push({ id, rect: [r.left, r.top, r.right, r.bottom] });
      }
      const x1 = Math.round(clamp(r.left, 0, W) * 100) / 100;
      const y1 = Math.round(clamp(r.top, 0, H) * 100) / 100;
      const x2 = Math.round(clamp(r.right, 0, W) * 100) / 100;
      const y2 = Math.round(clamp(r.bottom, 0, H) * 100) / 100;
      blocks.push({
        id,
        label,
        reading_order: order,
        is_body: label !== 'header' && label !== 'footer',
        anchor,
        text,
        bbox: [x1, y1, x2, y2],
        norm_bbox: [
          Math.round((x1 / W) * 100000) / 100000,
          Math.round((y1 / H) * 100000) / 100000,
          Math.round((x2 / W) * 100000) / 100000,
          Math.round((y2 / H) * 100000) / 100000,
        ],
      });
    }

    for (const el of els) {
      const id = el.dataset.gtId;
      const order = parseInt(el.dataset.gtOrder, 10);
      const label = el.dataset.gtLabel;
      const anchor = el.dataset.gtAnchor || '';
      const text = (el.innerText || '').replace(/\\s+/g, ' ').trim();

      // Split flex left+right running header/footer spans into their separate visual ink regions
      if ((label === 'header' || label === 'footer') && el.children.length >= 2) {
        const spans = Array.from(el.children).filter((ch) => (ch.innerText || '').trim().length > 0);
        if (spans.length >= 2) {
          spans.forEach((sp, idx) => {
            const stxt = (sp.innerText || '').replace(/\\s+/g, ' ').trim();
            pushBlock(id + '_' + idx, label, -1, idx === 0 ? anchor : stxt, stxt, tightInkRect(sp));
          });
          continue;
        }
      }

      // Bordered visual boxes (table, figure) keep full container rect; code/text/title/caption/formula/header/footer use tight ink bounds
      // (Note: for <pre> code blocks with visible background box, use tight ink for text-only detectors OR container; wait:
      //  both DocLayNet and visual code panes use tight ink of the code lines inside <pre> with 6px padding)
      let r;
      if (label === 'table' || label === 'figure') {
        r = el.getBoundingClientRect();
      } else {
        r = tightInkRect(el);
      }
      pushBlock(id, label, order, anchor, text, r);
    }
    return { blocks, clipped };
  })()`;
  const res = await cdp.send('Runtime.evaluate', { expression: expr, returnByValue: true }, sessionId);
  if (res.exceptionDetails) {
    throw new Error('DOM GT eval failed: ' + JSON.stringify(res.exceptionDetails));
  }
  return res.result.value;
}

async function main() {
  fs.mkdirSync(D2A_DIR, { recursive: true });
  fs.mkdirSync(D2B_DIR, { recursive: true });
  fs.mkdirSync(STRESS_DIR, { recursive: true });

  const dsPath = path.join(ROOT, 'eval', 'bench', 'datasets', 'ocr-quick-v1.json');
  const ds = JSON.parse(fs.readFileSync(dsPath, 'utf8'));

  const chrome = await launchChrome(['--window-size=1280,1560']);
  const d2aManifest = [];
  const stressGt = [];

  try {
    const cdp = await CDP.connect(chrome.port);
    const { targetInfos } = await cdp.send('Target.getTargets', {});
    const page = targetInfos.find((t) => t.type === 'page');
    const { sessionId } = await cdp.send('Target.attachToTarget', { targetId: page.targetId, flatten: true });
    await cdp.send('Page.enable', {}, sessionId);
    await cdp.send('Runtime.enable', {}, sessionId);

    // 1. Render BM-Docs D2a 20 standard PNGs
    for (const item of ds.ocrImages) {
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: item.viewport.width,
        height: item.viewport.height,
        deviceScaleFactor: 1,
        mobile: false,
      }, sessionId);
      const html = renderOcrItemHtml(item);
      await cdp.send('Page.setDocumentContent', { frameId: page.targetId, html }, sessionId);
      await cdp.send('Runtime.evaluate', { expression: 'document.fonts.ready', awaitPromise: true }, sessionId);
      await new Promise((r) => setTimeout(r, 40));

      const shot = await cdp.send('Page.captureScreenshot', { format: 'png' }, sessionId);
      const buf = Buffer.from(shot.data, 'base64');
      const pngPath = path.join(D2A_DIR, `${item.id}.png`);
      fs.writeFileSync(pngPath, buf);
      d2aManifest.push({
        id: item.id,
        bucket: item.bucket,
        lang: item.lang,
        width: item.viewport.width,
        height: item.viewport.height,
        pngPath,
        pngBytes: buf.length,
        pngSha256: sha256(buf),
        readingOrderBlocks: item.readingOrderBlocks,
        groundTruthLines: item.groundTruthLines,
        groundTruthText: item.groundTruthText,
        hasFormulas: Boolean(item.formulaItems),
        hasTable: item.bucket === 'tables_math' && !item.formulaItems,
        hasVerticalBanner: Boolean(item.verticalBanner),
      });
    }

    // 2. Render BM-Docs D2b untagged 2-column bilingual PDF (2 pages)
    await cdp.send('Page.setDocumentContent', { frameId: page.targetId, html: D2B_TWO_COL_HTML }, sessionId);
    await cdp.send('Runtime.evaluate', { expression: 'document.fonts.ready', awaitPromise: true }, sessionId);
    await new Promise((r) => setTimeout(r, 40));
    const pdfRes = await cdp.send('Page.printToPDF', {
      printBackground: true,
      generateTaggedPDF: false,
      preferCSSPageSize: true,
    }, sessionId);
    const pdfBuf = Buffer.from(pdfRes.data, 'base64');
    const pdfPath = path.join(D2B_DIR, 'en-zh-twocol-untagged.pdf');
    fs.writeFileSync(pdfPath, pdfBuf);

    const d2bMeta = {
      id: 'en-zh-twocol-untagged',
      pdfPath,
      pdfBytes: pdfBuf.length,
      pdfSha256: sha256(pdfBuf),
      pages: [
        {
          page: 1,
          lang: 'en',
          pngPath: path.join(D2B_DIR, 'en-zh-twocol-untagged-p1.png'),
          headerTexts: ['BM-Docs D2b Two-Column Untagged Benchmark'],
          footerTexts: ['1'],
          readingOrderBlocks: [
            'Section 1.1 Left Column Start',
            'LEFT_A: On-device speech recognition',
            'LEFT_B: Deterministic segmentation preserves',
            'Section 1.2 Right Column Continuation',
            'RIGHT_A: Downstream caption bars enforce',
            'RIGHT_B: Reading order must finish LEFT_A',
          ],
          bodySentinels: ['Section 1.1', 'LEFT_A:', 'LEFT_B:', 'Section 1.2', 'RIGHT_A:', 'RIGHT_B:'],
        },
        {
          page: 2,
          lang: 'zh',
          pngPath: path.join(D2B_DIR, 'en-zh-twocol-untagged-p2.png'),
          headerTexts: [],
          footerTexts: ['2'],
          readingOrderBlocks: [
            '第二节 左栏中文正文',
            '左栏甲：大肚猴翻译坚持本地优先原则',
            '左栏乙：跨页文档解析必须保留每一个段落',
            '第二节 右栏中文续文',
            '右栏甲：双栏论文在无结构树时',
            '右栏乙：正确阅读顺序应先读完左栏甲',
          ],
          bodySentinels: ['左栏中文正文', '左栏甲', '左栏乙', '右栏中文续文', '右栏甲', '右栏乙'],
        },
      ],
    };
    fs.writeFileSync(path.join(WORK_DIR, 'd2b_gt.json'), JSON.stringify(d2bMeta, null, 2) + '\n', 'utf8');

    // 3. Render 12 CC0-1.0 Layout Stress Pages + DOM getBoundingClientRect() GT
    for (const sp of STRESS_PAGES) {
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: sp.viewport.width,
        height: sp.viewport.height,
        deviceScaleFactor: 1,
        mobile: false,
      }, sessionId);
      await cdp.send('Page.setDocumentContent', { frameId: page.targetId, html: sp.html }, sessionId);
      await cdp.send('Runtime.evaluate', { expression: 'document.fonts.ready', awaitPromise: true }, sessionId);
      await new Promise((r) => setTimeout(r, 60));

      const gt = await extractDomGt(cdp, sessionId, sp.viewport.width, sp.viewport.height);
      if (gt.clipped.length) {
        console.warn(`[WARN] ${sp.id} had slightly clipped rects:`, JSON.stringify(gt.clipped));
      }

      const shot = await cdp.send('Page.captureScreenshot', { format: 'png' }, sessionId);
      const buf = Buffer.from(shot.data, 'base64');
      const pngPath = path.join(STRESS_DIR, `${sp.id}.png`);
      fs.writeFileSync(pngPath, buf);

      const bodyOrdered = gt.blocks
        .filter((b) => b.is_body && b.reading_order >= 0)
        .sort((a, b) => a.reading_order - b.reading_order);

      stressGt.push({
        id: sp.id,
        category: sp.category,
        lang: sp.lang,
        license: 'CC0-1.0',
        description: sp.description,
        width: sp.viewport.width,
        height: sp.viewport.height,
        pngPath,
        pngBytes: buf.length,
        pngSha256: sha256(buf),
        clippedCount: gt.clipped.length,
        blockCount: gt.blocks.length,
        reading_order_ids: bodyOrdered.map((b) => b.id),
        reading_order_anchors: bodyOrdered.filter((b) => b.anchor).map((b) => b.anchor),
        blocks: gt.blocks,
      });
    }

    cdp.close();
  } finally {
    chrome.cleanup();
  }

  fs.writeFileSync(path.join(WORK_DIR, 'd2a_manifest.json'), JSON.stringify({
    schema: 'belliedmonkey.bel465-d2a-manifest.v1',
    count: d2aManifest.length,
    items: d2aManifest,
  }, null, 2) + '\n', 'utf8');

  fs.writeFileSync(path.join(WORK_DIR, 'stress_gt.json'), JSON.stringify({
    schema: 'belliedmonkey.bel465-stress-gt.v1',
    license: 'CC0-1.0',
    classes: ['title', 'text', 'table', 'formula', 'figure', 'header', 'footer', 'caption', 'code'],
    count: stressGt.length,
    pages: stressGt,
  }, null, 2) + '\n', 'utf8');

  const classCounts = {};
  for (const p of stressGt) {
    for (const b of p.blocks) classCounts[b.label] = (classCounts[b.label] || 0) + 1;
  }
  console.log(JSON.stringify({
    ok: true,
    d2aCount: d2aManifest.length,
    d2bPdfPath: path.join(D2B_DIR, 'en-zh-twocol-untagged.pdf'),
    stressCount: stressGt.length,
    stressClassCounts: classCounts,
    clippedPages: stressGt.filter((p) => p.clippedCount > 0).map((p) => p.id),
  }, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
