#!/usr/bin/env node
'use strict';
/**
 * eval/colab/bel465/generate_train_synth.js
 *
 * Headless Chrome CDP generator for BEL-465 Phase 2 (120-page CC0-1.0 synthetic training corpus).
 * Outputs:
 *   - .local/w3t5-work/train_synth/pages/tr-001.png .. tr-120.png
 *   - .local/w3t5-work/train_synth/train_synth_gt.json (relative pngPath: "pages/tr-001.png")
 *
 * Composition (120 pages, 100% non-overlapping with 12-page stress_gt.json and BM-Docs D2a/D2b):
 *   1. code_ide_docs    (40 pages): Dark/light IDE, terminal CLI, 2-col tech docs, short 1-4 line code
 *   2. math_academic    (25 pages): .katex/HTML display math formulas + 2-col/3-col academic papers
 *   3. cjk_en_tables    (25 pages): ZH/EN/JA 2-3 col + spanning tables + SVG figures + captions
 *   4. ja_vertical_rl   (15 pages): Japanese vertical-RL sidebars + horizontal main content
 *   5. boundary_antidrop(15 pages): Margin-hugging body text vs real headers/footers (EN/ZH/JA)
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..', '..', '..');
const OUT_DIR = path.join(ROOT, '.local', 'w3t5-work', 'train_synth');
const PAGES_DIR = path.join(OUT_DIR, 'pages');
const GT_PATH = path.join(OUT_DIR, 'train_synth_gt.json');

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

function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pad3(n) {
  return String(n).padStart(3, '0');
}

const GRAIN_SVG = `
  <svg style="position:fixed;inset:0;width:100%;height:100%;opacity:0.045;pointer-events:none;" xmlns="http://www.w3.org/2000/svg">
    <filter id="g"><feTurbulence type="fractalNoise" baseFrequency="0.74" numOctaves="2" seed="41"/></filter>
    <rect width="100%" height="100%" filter="url(#g)"/>
  </svg>`;

// KaTeX-inspired + STIX display math CSS
const SHARED_MATH_CSS = `
  .katex-display, .math-box {
    display: flex; align-items: center; justify-content: space-between;
    font-family: "STIX Two Math", "Cambria Math", "Times New Roman", Georgia, serif;
    font-size: 18px; line-height: 1.45; color: #111;
    padding: 8px 10px; margin: 10px 0;
  }
  .katex-display.boxed { background: #f8fafc; border-left: 3px solid #334155; padding: 9px 12px; }
  .math-expr { flex: 1; text-align: center; font-style: italic; }
  .math-expr .rm { font-style: normal; }
  .math-expr .bf { font-style: normal; font-weight: 700; }
  .math-num { font-style: normal; font-size: 13.5px; color: #333; margin-left: 10px; white-space: nowrap; }
  .frac { display: inline-flex; flex-direction: column; align-items: center; vertical-align: middle; margin: 0 3px; font-size: 0.88em; line-height: 1.15; }
  .frac .num { border-bottom: 1.4px solid #111; padding: 0 4px 1px; }
  .frac .den { padding: 1px 4px 0; }
  .bigop { font-size: 1.45em; font-style: normal; vertical-align: middle; margin: 0 2px; }
  .lim-box { display: inline-flex; flex-direction: column; align-items: center; vertical-align: middle; margin: 0 3px; line-height: 1.0; font-style: normal; }
  .lim-box .lim-top { font-size: 0.95em; }
  .lim-box .lim-sub { font-size: 0.65em; margin-top: 1px; }
  .katex-sqrt { display: inline-flex; align-items: center; vertical-align: middle; margin: 0 2px; }
  .katex-sqrt .rad { font-style: normal; font-size: 1.25em; margin-right: 1px; line-height: 1; }
  .katex-sqrt .sqrt-body { border-top: 1.3px solid #111; padding: 1px 3px 0; }
  .mat-wrap { display: inline-flex; align-items: stretch; vertical-align: middle; margin: 0 4px; }
  .mat-wrap .brk-l { border-left: 1.6px solid #111; border-top: 1.6px solid #111; border-bottom: 1.6px solid #111; width: 5px; }
  .mat-wrap .brk-r { border-right: 1.6px solid #111; border-top: 1.6px solid #111; border-bottom: 1.6px solid #111; width: 5px; }
  .mat-grid { display: grid; gap: 2px 10px; padding: 2px 5px; font-size: 0.86em; text-align: center; }
  .cases-wrap { display: inline-flex; align-items: center; vertical-align: middle; margin: 0 4px; }
  .cases-wrap .brace { font-size: 2.1em; font-style: normal; font-weight: 300; line-height: 0.9; margin-right: 4px; }
  .cases-rows { display: flex; flex-direction: column; text-align: left; font-size: 0.85em; gap: 2px; }
  .vec { border-top: 1.2px solid #111; padding-top: 0; display: inline-block; line-height: 1.05; }
  sub, sup { font-size: 0.72em; }
`;

// Minimal safe syntax coloring for code blocks (keeps raw text intact for tightInkRect)
function highlightCodeHtml(raw, dark) {
  const kwC = dark ? '#ff7b72' : '#cf222e';
  const strC = dark ? '#a5d6ff' : '#0a3069';
  const cmC = dark ? '#8b949e' : '#6e7781';
  const cmdC = dark ? '#7ee787' : '#116329';
  const numC = dark ? '#79c0ff' : '#0550ae';

  return raw.split('\n').map((line) => {
    const t = line.trimStart();
    if (t.startsWith('$ ') || t.startsWith('% ') || t.startsWith('> ')) {
      return `<span style="color:${cmdC}">${escHtml(line)}</span>`;
    }
    if (t.startsWith('//') || t.startsWith('# ') || t.startsWith('-- ')) {
      return `<span style="color:${cmC}">${escHtml(line)}</span>`;
    }
    let out = escHtml(line);
    out = out.replace(/(&quot;[^&]*?&quot;|&#39;[^&]*?&#39;)/g, `<span style="color:${strC}">$1</span>`);
    out = out.replace(
      /\b(func|let|var|const|return|async|await|import|from|def|class|struct|enum|impl|fn|pub|for|if|else|while|guard|SELECT|FROM|WHERE|GROUP|ORDER|CREATE|TABLE|INSERT|INTO|true|false|null|nil|None)\b/g,
      `<span style="color:${kwC}">$1</span>`
    );
    out = out.replace(/\b(\d+(?:\.\d+)?)\b/g, `<span style="color:${numC}">$1</span>`);
    return out;
  }).join('\n');
}

// Reusable SVG chart generator for figures (bar, line, scatter, donut, flow, stacked)
function renderSvgFigure(kind, title, labels, seriesA, seriesB, width, height, palette) {
  const W = width || 460;
  const H = height || 190;
  const c1 = (palette && palette[0]) || '#2563eb';
  const c2 = (palette && palette[1]) || '#0f766e';
  const c3 = (palette && palette[2]) || '#d97706';
  const c4 = (palette && palette[3]) || '#7c3aed';
  const bg = (palette && palette.bg) || '#ffffff';

  if (kind === 'bar') {
    const padL = 46, padR = 20, padT = 32, padB = 34;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;
    const maxV = Math.max(...seriesA, ...(seriesB || [0]), 1) * 1.12;
    const n = labels.length;
    const step = plotW / n;
    const bw = seriesB ? Math.min(24, step * 0.32) : Math.min(36, step * 0.5);
    const bars = labels.map((lb, i) => {
      const cx = padL + i * step + step * 0.5;
      const h1 = (seriesA[i] / maxV) * plotH;
      const y1 = padT + plotH - h1;
      let s = `<rect x="${(seriesB ? cx - bw - 2 : cx - bw / 2).toFixed(1)}" y="${y1.toFixed(1)}" width="${bw.toFixed(1)}" height="${h1.toFixed(1)}" fill="${c1}" rx="2"/>`;
      if (seriesB) {
        const h2 = (seriesB[i] / maxV) * plotH;
        const y2 = padT + plotH - h2;
        s += `<rect x="${(cx + 2).toFixed(1)}" y="${y2.toFixed(1)}" width="${bw.toFixed(1)}" height="${h2.toFixed(1)}" fill="${c2}" rx="2"/>`;
      }
      s += `<text x="${cx.toFixed(1)}" y="${(H - 12).toFixed(1)}" font-size="10.5" text-anchor="middle" fill="#334155">${escHtml(lb)}</text>`;
      return s;
    }).join('');
    return `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg">
      <rect width="${W}" height="${H}" fill="${bg}"/>
      <text x="${W / 2}" y="18" font-size="12" font-weight="bold" text-anchor="middle" fill="#0f172a">${escHtml(title)}</text>
      <line x1="${padL}" y1="${padT}" x2="${padL}" y2="${padT + plotH}" stroke="#475569" stroke-width="1.3"/>
      <line x1="${padL}" y1="${padT + plotH}" x2="${W - padR}" y2="${padT + plotH}" stroke="#475569" stroke-width="1.3"/>
      <line x1="${padL}" y1="${padT + plotH * 0.5}" x2="${W - padR}" y2="${padT + plotH * 0.5}" stroke="#e2e8f0" stroke-dasharray="4,3"/>
      ${bars}
    </svg>`;
  }

  if (kind === 'line') {
    const padL = 46, padR = 24, padT = 32, padB = 34;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;
    const maxV = Math.max(...seriesA, ...(seriesB || [0]), 1) * 1.1;
    const minV = Math.min(...seriesA, ...(seriesB || [maxV])) * 0.85;
    const span = Math.max(maxV - minV, 1);
    const pts = (arr) => arr.map((v, i) => {
      const x = padL + (i / Math.max(1, arr.length - 1)) * plotW;
      const y = padT + plotH - ((v - minV) / span) * plotH;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    }).join(' ');
    const xTicks = labels.map((lb, i) => {
      const x = padL + (i / Math.max(1, labels.length - 1)) * plotW;
      return `<text x="${x.toFixed(1)}" y="${(H - 12).toFixed(1)}" font-size="10.5" text-anchor="middle" fill="#334155">${escHtml(lb)}</text>`;
    }).join('');
    const dotsA = seriesA.map((v, i) => {
      const x = padL + (i / Math.max(1, seriesA.length - 1)) * plotW;
      const y = padT + plotH - ((v - minV) / span) * plotH;
      return `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="3.5" fill="${c1}"/>`;
    }).join('');
    return `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg">
      <rect width="${W}" height="${H}" fill="${bg}"/>
      <text x="${W / 2}" y="18" font-size="12" font-weight="bold" text-anchor="middle" fill="#0f172a">${escHtml(title)}</text>
      <line x1="${padL}" y1="${padT}" x2="${padL}" y2="${padT + plotH}" stroke="#475569" stroke-width="1.3"/>
      <line x1="${padL}" y1="${padT + plotH}" x2="${W - padR}" y2="${padT + plotH}" stroke="#475569" stroke-width="1.3"/>
      <line x1="${padL}" y1="${padT + plotH * 0.5}" x2="${W - padR}" y2="${padT + plotH * 0.5}" stroke="#e2e8f0" stroke-dasharray="4,3"/>
      <polyline points="${pts(seriesA)}" fill="none" stroke="${c1}" stroke-width="2.6"/>
      ${seriesB ? `<polyline points="${pts(seriesB)}" fill="none" stroke="${c2}" stroke-width="2.2" stroke-dasharray="6,3"/>` : ''}
      ${dotsA}
      ${xTicks}
    </svg>`;
  }

  if (kind === 'scatter') {
    const padL = 44, padR = 22, padT = 30, padB = 30;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;
    const maxV = Math.max(...seriesA, 1) * 1.1;
    const maxB = Math.max(...(seriesB || seriesA), 1) * 1.1;
    const dots = seriesA.map((v, i) => {
      const x = padL + ((i + 0.5) / seriesA.length) * plotW;
      const y = padT + plotH - (v / maxV) * plotH;
      const y2 = seriesB ? padT + plotH - (seriesB[i % seriesB.length] / maxB) * plotH : y;
      return `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="4.5" fill="${c1}" fill-opacity="0.82"/>`
        + (seriesB ? `<rect x="${(x - 4).toFixed(1)}" y="${(y2 - 4).toFixed(1)}" width="8" height="8" fill="${c3}" fill-opacity="0.82"/>` : '');
    }).join('');
    return `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg">
      <rect width="${W}" height="${H}" fill="${bg}"/>
      <text x="${W / 2}" y="18" font-size="12" font-weight="bold" text-anchor="middle" fill="#0f172a">${escHtml(title)}</text>
      <rect x="${padL}" y="${padT}" width="${plotW}" height="${plotH}" fill="#f8fafc" stroke="#94a3b8" stroke-width="1.2"/>
      ${dots}
      <text x="${W / 2}" y="${H - 9}" font-size="10.5" text-anchor="middle" fill="#334155">${escHtml(labels.join(' · '))}</text>
    </svg>`;
  }

  if (kind === 'donut') {
    const cx = Math.round(W * 0.34), cy = Math.round(H * 0.56), r = Math.min(54, Math.floor(H * 0.34));
    const total = seriesA.reduce((a, b) => a + b, 0) || 1;
    const colors = [c1, c2, c3, c4, '#0891b2'];
    let acc = 0;
    const circum = 2 * Math.PI * r;
    const segs = seriesA.map((v, i) => {
      const frac = v / total;
      const dash = (frac * circum).toFixed(2);
      const offset = (-acc * circum).toFixed(2);
      acc += frac;
      return `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="${colors[i % colors.length]}" stroke-width="20" stroke-dasharray="${dash} ${circum.toFixed(2)}" stroke-dashoffset="${offset}" transform="rotate(-90 ${cx} ${cy})"/>`;
    }).join('');
    const legend = labels.map((lb, i) => {
      const ly = 46 + i * 24;
      const lx = Math.round(W * 0.60);
      return `<rect x="${lx}" y="${ly - 9}" width="11" height="11" fill="${colors[i % colors.length]}" rx="2"/>
              <text x="${lx + 17}" y="${ly}" font-size="11" fill="#1e293b">${escHtml(lb)} (${seriesA[i]}%)</text>`;
    }).join('');
    return `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg">
      <rect width="${W}" height="${H}" fill="${bg}"/>
      <text x="${W / 2}" y="18" font-size="12" font-weight="bold" text-anchor="middle" fill="#0f172a">${escHtml(title)}</text>
      ${segs}
      ${legend}
    </svg>`;
  }

  // 'flow' architecture diagram
  const n = Math.min(4, labels.length);
  const gap = 28;
  const padX = 24;
  const bw = Math.floor((W - padX * 2 - gap * (n - 1)) / n);
  const bh = 66;
  const by = Math.round((H - bh) / 2) + 8;
  const fills = ['#dbeafe', '#dcfce7', '#fef3c7', '#ede9fe'];
  const strokes = [c1, c2, c3, c4];
  const boxes = labels.slice(0, n).map((lb, i) => {
    const x = padX + i * (bw + gap);
    const arrow = i < n - 1
      ? `<line x1="${x + bw}" y1="${by + bh / 2}" x2="${x + bw + gap - 4}" y2="${by + bh / 2}" stroke="#475569" stroke-width="2"/>
         <polygon points="${x + bw + gap},${by + bh / 2} ${x + bw + gap - 7},${by + bh / 2 - 4} ${x + bw + gap - 7},${by + bh / 2 + 4}" fill="#475569"/>`
      : '';
    return `<rect x="${x}" y="${by}" width="${bw}" height="${bh}" rx="7" fill="${fills[i % 4]}" stroke="${strokes[i % 4]}" stroke-width="1.8"/>
            <text x="${x + bw / 2}" y="${by + bh / 2 + 4}" font-size="12" font-weight="600" text-anchor="middle" fill="#0f172a">${escHtml(lb)}</text>${arrow}`;
  }).join('');
  return `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg">
    <rect width="${W}" height="${H}" fill="${bg}"/>
    <text x="${W / 2}" y="20" font-size="12.5" font-weight="bold" text-anchor="middle" fill="#0f172a">${escHtml(title)}</text>
    ${boxes}
  </svg>`;
}

// ─── GROUP 1: 40 Pages — Dark/Light IDE, Terminal CLI, 2-Col Tech Docs & Short 1-4 Line Code ───

const DARK_THEMES = [
  { name: 'VS Code Dark+', bg: '#1e1e1e', win: '#252526', bar: '#323233', side: '#1c1c1e', codeBg: '#141416', termBg: '#111317', border: '#3c3c3c', fg: '#d4d4d4', muted: '#9da5b4', accent: '#569cd6', statusBg: '#007acc', statusFg: '#ffffff' },
  { name: 'Xcode Midnight', bg: '#14161a', win: '#1b1e24', bar: '#252932', side: '#171a20', codeBg: '#0f1116', termBg: '#0b0d11', border: '#323846', fg: '#e5e9f0', muted: '#8c96a8', accent: '#6cb6ff', statusBg: '#264f78', statusFg: '#ffffff' },
  { name: 'Tokyo Night', bg: '#1a1b26', win: '#1f2335', bar: '#24283b', side: '#16161e', codeBg: '#131521', termBg: '#0f1019', border: '#3b4261', fg: '#c0caf5', muted: '#7aa2f7', accent: '#bb9af7', statusBg: '#3d59a1', statusFg: '#ffffff' },
  { name: 'Nord Dark', bg: '#2e3440', win: '#3b4252', bar: '#434c5e', side: '#2b303b', codeBg: '#242933', termBg: '#1f242d', border: '#4c566a', fg: '#eceff4', muted: '#d8dee9', accent: '#88c0d0', statusBg: '#5e81ac', statusFg: '#eceff4' },
  { name: 'Dracula', bg: '#21222c', win: '#282a36', bar: '#343746', side: '#1e1f29', codeBg: '#191a21', termBg: '#15161c', border: '#44475a', fg: '#f8f8f2', muted: '#bd93f9', accent: '#8be9fd', statusBg: '#6272a4', statusFg: '#ffffff' },
  { name: 'GitHub Dark', bg: '#0d1117', win: '#161b22', bar: '#21262d', side: '#0f141a', codeBg: '#090d12', termBg: '#06090e', border: '#30363d', fg: '#e6edf3', muted: '#8b949e', accent: '#58a6ff', statusBg: '#1f6feb', statusFg: '#ffffff' },
  { name: 'One Dark Pro', bg: '#21252b', win: '#282c34', bar: '#2c313c', side: '#1f2329', codeBg: '#1b1f24', termBg: '#171a1f', border: '#3e4451', fg: '#abb2bf', muted: '#848b98', accent: '#61afef', statusBg: '#2c5f8a', statusFg: '#ffffff' },
  { name: 'Catppuccin Mocha', bg: '#181825', win: '#1e1e2e', bar: '#313244', side: '#161622', codeBg: '#11111b', termBg: '#0e0e16', border: '#45475a', fg: '#cdd6f4', muted: '#a6adc8', accent: '#89b4fa', statusBg: '#45475a', statusFg: '#cdd6f4' },
];

const LIGHT_THEMES = [
  { name: 'VS Code Light+', bg: '#f3f3f3', win: '#ffffff', bar: '#e8e8e8', side: '#f7f7f7', codeBg: '#f6f8fa', termBg: '#eef2f6', border: '#d0d7de', fg: '#1f2328', muted: '#59636e', accent: '#0969da', statusBg: '#007acc', statusFg: '#ffffff' },
  { name: 'Xcode Light', bg: '#eceef2', win: '#ffffff', bar: '#e4e7ec', side: '#f5f6f8', codeBg: '#f8f9fb', termBg: '#f0f3f7', border: '#cbd5e1', fg: '#111827', muted: '#4b5563', accent: '#1d4ed8', statusBg: '#1e293b', statusFg: '#f8fafc' },
  { name: 'Solarized Light', bg: '#eee8d5', win: '#fdf6e3', bar: '#e6dfc8', side: '#f5efdc', codeBg: '#f2ebd7', termBg: '#eae2cc', border: '#cfc7b0', fg: '#073642', muted: '#586e75', accent: '#268bd2', statusBg: '#073642', statusFg: '#fdf6e3' },
  { name: 'GitHub Light', bg: '#f6f8fa', win: '#ffffff', bar: '#eaeef2', side: '#f6f8fa', codeBg: '#f4f6f9', termBg: '#edf1f5', border: '#d0d7de', fg: '#1f2328', muted: '#57606a', accent: '#0969da', statusBg: '#24292f', statusFg: '#ffffff' },
  { name: 'IntelliJ Light', bg: '#eceef1', win: '#ffffff', bar: '#dfe3e8', side: '#f4f5f7', codeBg: '#f7f8fa', termBg: '#eff1f5', border: '#c9d1d9', fg: '#1c2128', muted: '#525b66', accent: '#1750eb', statusBg: '#334155', statusFg: '#ffffff' },
];

// 10 Dark IDE split-pane entries
const IDE_DARK_ITEMS = [
  {
    file: 'pkg/router/rate_bucket.go', langTag: 'Go 1.24 · UTF-8', statusLeft: 'feat/token-bucket · 0 warnings', statusRight: 'Ln 58, Col 14 · Tabs: 4',
    sideTitle: 'Token Bucket Limiter',
    sideP1: 'Per-tenant burst windows prevent noisy microservices from exhausting shared connection pools during peak traffic.',
    sideP2: 'Atomic refill calculations avoid global mutex contention across worker goroutines while preserving sub-millisecond tail latency.',
    edTitle: 'Sliding Refill Implementation',
    edCode: `func (b *Bucket) Allow(now int64, cost float64) bool {\n    elapsed := float64(now-b.lastNs) / 1e9\n    b.tokens = math.Min(b.cap, b.tokens+elapsed*b.rate)\n    if b.tokens < cost {\n        return false\n    }\n    b.tokens -= cost\n    b.lastNs = now\n    return true\n}`,
    termTitle: 'Go Benchmark Output',
    termCode: `$ go test ./pkg/router -bench=BenchmarkBucket -benchmem\nBenchmarkBucket-10   18420912   64.2 ns/op   0 B/op   0 allocs/op\nPASS ok  internal/router  1.248s`,
  },
  {
    file: 'Sources/BleSensor/GattDecoder.swift', langTag: 'Swift 6.0 · iOS SDK', statusLeft: 'release/ble-v3 · Build Succeeded', statusRight: 'Ln 31, Col 22 · Spaces: 4',
    sideTitle: 'BLE Telemetry Framing',
    sideP1: 'Environmental probes transmit compact 12-byte little-endian frames over Bluetooth GATT notify characteristics every 500 milliseconds.',
    sideP2: 'Strict CRC-16 validation discards corrupted radio packets before temperature or barometric pressure readings reach the local ring buffer.',
    edTitle: 'Little-Endian Packet Parser',
    edCode: `struct SensorFrame: Sendable {\n    let celsius: Double\n    let pressureHpa: Double\n    static func decode(_ bytes: [UInt8]) -> SensorFrame? {\n        guard bytes.count == 12 else { return nil }\n        let rawTemp = Int16(bytes[2]) | (Int16(bytes[3]) << 8)\n        let rawPres = UInt16(bytes[4]) | (UInt16(bytes[5]) << 8)\n        return SensorFrame(celsius: Double(rawTemp) / 100.0, pressureHpa: Double(rawPres) / 10.0)\n    }\n}`,
    termTitle: 'Swift Package Test Console',
    termCode: `$ swift test --filter GattDecoderTests\nTest Suite 'GattDecoderTests' passed at 14:22:09.\nExecuted 18 tests, with 0 failures in 0.041 seconds.`,
  },
  {
    file: 'services/wal_archive/snapshot.py', langTag: 'Python 3.12 · Ruff OK', statusLeft: 'main · PostgreSQL 17', statusRight: 'Ln 84, Col 9 · Spaces: 4',
    sideTitle: 'WAL Segment Compaction',
    sideP1: 'Write-ahead log segments rotate every 16 MB and stream through zstd compression before landing in immutable cold storage.',
    sideP2: 'Manifest checksums allow point-in-time recovery scripts to verify every archived segment independently prior to replay.',
    edTitle: 'Checksummed Archive Worker',
    edCode: `def archive_segment(src: Path, dst: Path) -> dict[str, str]:\n    digest = hashlib.blake2b(digest_size=32)\n    with src.open("rb") as fin, dst.open("wb") as fout:\n        for chunk in iter(lambda: fin.read(1 << 18), b""):\n            digest.update(chunk)\n            fout.write(chunk)\n    return {"segment": src.name, "blake2b": digest.hexdigest()}`,
    termTitle: 'Archive Verification CLI',
    termCode: `$ python3 -m wal_archive.verify --dir /var/backups/wal --strict\n{"segments": 48, "verified": 48, "corrupted": 0, "elapsed_ms": 182}`,
  },
  {
    file: 'src/shaders/mesh_decimate.ts', langTag: 'TypeScript 5.8 · WebGPU', statusLeft: 'gpu-lod · 0 errors', statusRight: 'Ln 112, Col 31 · Spaces: 2',
    sideTitle: 'Quadric Edge Collapse',
    sideP1: 'Interactive CAD viewers simplify dense triangular meshes by contracting low-error edges into level-of-detail tiers.',
    sideP2: 'Preserving UV seam boundaries keeps texture coordinates crisp when camera distance transitions between coarse and fine buckets.',
    edTitle: 'Edge Cost Priority Queue',
    edCode: `export function edgeError(v0: Vec3, v1: Vec3, q: Float64Array): number {\n  const mx = 0.5 * (v0.x + v1.x);\n  const my = 0.5 * (v0.y + v1.y);\n  const mz = 0.5 * (v0.z + v1.z);\n  const w0 = q[0]*mx + q[1]*my + q[2]*mz + q[3];\n  const w1 = q[1]*mx + q[4]*my + q[5]*mz + q[6];\n  return Math.max(0, mx*w0 + my*w1 + mz*q[7] + q[9]);\n}`,
    termTitle: 'Vitest Shader Harness',
    termCode: `$ npx vitest run src/shaders/mesh_decimate.test.ts\n ✓ collapses 120k triangles to 18k in 47ms (hausdorff < 0.002)\n Test Files  1 passed (1) | Duration  0.61s`,
  },
  {
    file: 'crates/parquet_scan/src/rle.rs', langTag: 'Rust 1.86 · Cargo', statusLeft: 'simd-rle · clippy clean', statusRight: 'Ln 44, Col 19 · Spaces: 4',
    sideTitle: 'Columnar RLE Decoder',
    sideP1: 'Parquet dictionary pages store repeated integer keys using hybrid run-length and bit-packed encoding for compact scans.',
    sideP2: 'Branchless bit-unpacking loops saturate L1 cache bandwidth while avoiding heap allocations per row group.',
    edTitle: 'Hybrid Run-Length Reader',
    edCode: `pub fn decode_rle_u32(buf: &[u8], out: &mut Vec<u32>) -> Result<(), DecodeErr> {\n    let mut idx = 0usize;\n    while idx < buf.len() {\n        let header = buf[idx] as usize;\n        idx += 1;\n        if header & 1 == 0 {\n            let run = header >> 1;\n            let val = u32::from_le_bytes([buf[idx], buf[idx+1], 0, 0]);\n            out.resize(out.len() + run, val);\n            idx += 2;\n        }\n    }\n    Ok(())\n}`,
    termTitle: 'Cargo Release Test',
    termCode: `$ cargo test --release -p parquet_scan -- --nocapture\ntest rle::tests::roundtrip_1m_keys ... ok (11.4 ms, 0 allocs)`,
  },
  {
    file: 'cmd/greenhouse/mqtt_ingest.cpp', langTag: 'C++20 · Clang 19', statusLeft: 'firmware-v2 · ARM64', statusRight: 'Ln 93, Col 5 · Spaces: 2',
    sideTitle: 'Greenhouse Irrigation Bus',
    sideP1: 'Soil moisture nodes publish JSON payloads over local MQTT topics every ninety seconds to schedule drip valves automatically.',
    sideP2: 'Deadband hysteresis prevents solenoid valves from rapid cycling when volumetric water content hovers near the 28% threshold.',
    edTitle: 'Valve Hysteresis Controller',
    edCode: `bool shouldOpenValve(float moisturePct, bool currentlyOpen) {\n  constexpr float kLowThresh = 26.5f;\n  constexpr float kHighThresh = 31.0f;\n  if (!currentlyOpen && moisturePct < kLowThresh) {\n    return true;\n  }\n  if (currentlyOpen && moisturePct >= kHighThresh) {\n    return false;\n  }\n  return currentlyOpen;\n}`,
    termTitle: 'CTest Embedded Harness',
    termCode: `$ ctest --test-dir build --output-on-failure\n1/1 Test #1: greenhouse_hysteresis .... Passed  0.02 sec`,
  },
  {
    file: 'migrations/014_inventory_ledger.sql', langTag: 'PostgreSQL · SQL', statusLeft: 'warehouse-db · read-write', statusRight: 'Ln 27, Col 41 · Spaces: 2',
    sideTitle: 'Warehouse Stock Ledger',
    sideP1: 'Append-only ledger tables guarantee auditable inventory reconciliation across regional fulfillment depots without destructive updates.',
    sideP2: 'Composite indexes on SKU and warehouse timestamp keep rolling 30-day stockout queries under twelve milliseconds.',
    edTitle: 'Materialized Stock View',
    edCode: `CREATE TABLE stock_events (\n  event_id BIGSERIAL PRIMARY KEY,\n  depot_code TEXT NOT NULL,\n  sku_id TEXT NOT NULL,\n  delta_qty INTEGER NOT NULL,\n  recorded_at TIMESTAMPTZ NOT NULL DEFAULT now()\n);\nCREATE INDEX idx_stock_sku_ts ON stock_events (sku_id, recorded_at DESC);`,
    termTitle: 'psql Query Plan',
    termCode: `$ psql -d warehouse -c "EXPLAIN ANALYZE SELECT sum(delta_qty) FROM stock_events WHERE sku_id='W-409';"\nIndex Only Scan using idx_stock_sku_ts (actual time=0.08..0.41 ms rows=92)`,
  },
  {
    file: 'android/sync/DeltaQueue.kt', langTag: 'Kotlin 2.1 · JVM 21', statusLeft: 'offline-queue · Gradle OK', statusRight: 'Ln 67, Col 12 · Spaces: 4',
    sideTitle: 'Offline Mutation Spool',
    sideP1: 'Field inspection tablets buffer edited maintenance forms inside an encrypted SQLite journal whenever cellular coverage drops.',
    sideP2: 'Idempotency keys derived from UUIDv7 timestamps ensure retried HTTP uploads never duplicate work orders on the server.',
    edTitle: 'Idempotent Batch Flusher',
    edCode: `suspend fun flushPending(limit: Int = 25): Int {\n    val batch = dao.selectOldest(limit)\n    var synced = 0\n    for (item in batch) {\n        val res = client.postForm(item.idempotencyKey, item.payloadJson)\n        if (res.status in 200..299) {\n            dao.markDelivered(item.rowId)\n            synced += 1\n        }\n    }\n    return synced\n}`,
    termTitle: 'Gradle Unit Output',
    termCode: `$ ./gradlew :sync:testDebugUnitTest --tests "*.DeltaQueueTest"\nBUILD SUCCESSFUL in 3s | 14 tests executed, 0 failed`,
  },
  {
    file: 'ops/glacier/lifecycle_policy.json', langTag: 'JSON · Schema v2', statusLeft: 'infra-archive · Validated', statusRight: 'Ln 19, Col 3 · Spaces: 2',
    sideTitle: 'Cold Object Lifecycle',
    sideP1: 'Satellite imagery tiles move from hot NVMe tiers to archival tape storage ninety days after ingest to reduce monthly storage spend.',
    sideP2: 'Prefix filters restrict automatic expiration strictly to scratch tile pyramids while protecting raw calibrated frames forever.',
    edTitle: 'Storage Tiering Rule',
    edCode: `{\n  "rule_id": "satellite-tile-tiering-v4",\n  "prefix": "tiles/sentinel2/preview/",\n  "transitions": [\n    { "days": 30, "storage_class": "STANDARD_IA" },\n    { "days": 90, "storage_class": "DEEP_ARCHIVE" }\n  ],\n  "abort_incomplete_multipart_days": 7\n}`,
    termTitle: 'Schema Validation CLI',
    termCode: `$ jq -e '.transitions | length == 2' ops/glacier/lifecycle_policy.json\ntrue\n$ policy-lint --check ops/glacier/lifecycle_policy.json -> OK (0 warnings)`,
  },
  {
    file: 'scripts/video/av1_encode.sh', langTag: 'Zsh · FFmpeg 7.1', statusLeft: 'media-pipeline · Ready', statusRight: 'Ln 14, Col 28 · Spaces: 2',
    sideTitle: 'AV1 Proxy Transcoder',
    sideP1: 'Archival documentary footage is transcoded into 10-bit AV1 viewing proxies using two-pass SVT-AV1 presets with film-grain synthesis.',
    sideP2: 'Loudness normalization aligns stereo audio tracks to -16 LUFS before packaging fragmented MP4 segments for local playback.',
    edTitle: 'Deterministic Encode Script',
    edCode: `#!/usr/bin/env zsh\nset -euo pipefail\nin_clip="$1"\nout_mp4="\${in_clip%.mov}.av1.mp4"\nffmpeg -hide_banner -i "$in_clip" \\\n  -c:v libsvtav1 -crf 30 -preset 6 -pix_fmt yuv420p10le \\\n  -af loudnorm=I=-16:TP=-1.5:LRA=11 -c:a aac -b:a 128k "$out_mp4"`,
    termTitle: 'Transcode Telemetry',
    termCode: `$ zsh scripts/video/av1_encode.sh ./clips/harbor_4k.mov\n[svtav1] frames=1800 speed=2.84x vmaf=96.4 size_mb=14.2 -> OK`,
  },
];

// 8 Light IDE / Notebook entries
const IDE_LIGHT_ITEMS = [
  {
    file: 'notebooks/solar_irradiance.ipynb', langTag: 'Python 3.12 · Jupyter Light', statusLeft: 'Kernel: Idle · 0.42s', statusRight: 'Cells: 4 · UTF-8',
    introTitle: 'Rooftop Photovoltaic Forecast Notebook',
    introText: 'This notebook computes clear-sky global horizontal irradiance from solar zenith angles and fits a ridge regression residual model against local pyranometer observations.',
    cells: [
      { title: 'Cell 1 — Load Telemetry Parquet', code: `import polars as pl\ndf = pl.read_parquet("data/pyranometer_2025.parquet")\nprint(df.select(["zenith_deg", "ghi_wm2"]).describe())` },
      { title: 'Cell 2 — Clear-Sky Baseline', code: `def clear_sky_ghi(zenith_rad: np.ndarray, altitude_m: float = 120.0) -> np.ndarray:\n    cos_z = np.clip(np.cos(zenith_rad), 0.0, 1.0)\n    transmittance = 0.75 + 2e-5 * altitude_m\n    return 1361.0 * transmittance * (cos_z ** 1.15)` },
      { title: 'Cell 3 — Validation RMSE', code: `rmse = float(np.sqrt(np.mean((y_pred - y_true) ** 2)))\n{"horizon_min": 30, "rmse_wm2": round(rmse, 2), "r2": 0.941}` },
    ],
    outroText: 'After accounting for marine cloud cover lag features, 30-minute forecast RMSE drops from 68.4 W/m² to 34.1 W/m² across winter validation weeks.',
  },
  {
    file: 'Sources/CalendarCore/IsoWeek.swift', langTag: 'Swift 6.0 · Xcode Light', statusLeft: 'CalendarCore · macOS 15', statusRight: 'Ln 24, Col 11 · Spaces: 4',
    introTitle: 'ISO-8601 Week Number Arithmetic',
    introText: 'Financial reporting calendars align fiscal quarters to ISO-8601 week boundaries where week one always contains the first Thursday of January.',
    cells: [
      { title: 'Week Boundary Helper', code: `func isoWeekOfYear(year: Int, month: Int, day: Int) -> (isoYear: Int, week: Int) {\n    var cal = Calendar(identifier: .iso8601)\n    cal.timeZone = TimeZone(secondsFromGMT: 0)!\n    let date = cal.date(from: DateComponents(year: year, month: month, day: day))!\n    return (cal.component(.yearForWeekOfYear, from: date), cal.component(.weekOfYear, from: date))\n}` },
      { title: 'Quick Verification Command', code: `$ swift test --filter IsoWeekTests\nExecuted 24 tests, with 0 failures (0 unexpected) in 0.019s` },
    ],
    outroText: 'Edge cases around December 29 through January 3 are verified exhaustively across leap and non-leap years from 1996 to 2040.',
  },
  {
    file: 'api/graphql/schema_linter.js', langTag: 'Node 22 · VS Code Light+', statusLeft: 'eslint: clean · 0 issues', statusRight: 'Ln 41, Col 16 · Spaces: 2',
    introTitle: 'GraphQL Breaking-Change Detector',
    introText: 'Continuous integration compares proposed SDL schema changes against the production introspection snapshot to block accidental field removals or enum narrowing.',
    cells: [
      { title: 'Field Removal Check', code: `export function findRemovedFields(prevMap, nextMap) {\n  return Object.keys(prevMap).filter((key) => !(key in nextMap));\n}` },
      { title: 'CLI Gate Invocation', code: `$ node api/graphql/schema_linter.js --base prod.graphql --head pr.graphql\n{"breaking": 0, "warnings": 2, "status": "SAFE_TO_MERGE"}` },
    ],
    outroText: 'Non-breaking additions such as nullable arguments or deprecated directives emit advisory notices without failing pull request checks.',
  },
  {
    file: 'docs/redis_cache/sliding_window.py', langTag: 'Python 3.12 · Solarized Light', statusLeft: 'cache-lib · mypy strict', statusRight: 'Ln 18, Col 5 · Spaces: 4',
    introTitle: 'Redis Sorted-Set Throttle Script',
    introText: 'Using sorted sets keyed by millisecond timestamps enables accurate sliding-window quota checks across stateless API replicas.',
    cells: [
      { title: 'Lua Atomic Window Check', code: `redis.call("ZREMRANGEBYSCORE", KEYS[1], 0, ARGV[1] - ARGV[2])\nlocal count = redis.call("ZCARD", KEYS[1])\nif count >= tonumber(ARGV[3]) then return 0 end\nredis.call("ZADD", KEYS[1], ARGV[1], ARGV[4])\nreturn 1` },
      { title: 'Python Wrapper Call', code: `allowed = r.evalsha(SCRIPT_SHA, 1, f"rl:{tenant}", now_ms, 60_000, 120, req_id)` },
    ],
    outroText: 'Setting an explicit PEXPIRE equal to the window length ensures idle tenant keys reclaim memory automatically.',
  },
  {
    file: 'tools/geojson/simplify_coast.ts', langTag: 'TypeScript 5.8 · GitHub Light', statusLeft: 'gis-tools · tsc clean', statusRight: 'Ln 53, Col 9 · Spaces: 2',
    introTitle: 'Douglas-Peucker Coastline Simplifier',
    introText: 'Vector map tiles simplify shoreline polygons dynamically by zoom level so browser canvas rendering maintains 60 FPS on mobile GPUs.',
    cells: [
      { title: 'Perpendicular Segment Distance', code: `function perpDist(p: Pt, a: Pt, b: Pt): number {\n  const dx = b.x - a.x, dy = b.y - a.y;\n  const denom = Math.hypot(dx, dy) || 1;\n  return Math.abs(dy * p.x - dx * p.y + b.x * a.y - b.y * a.x) / denom;\n}` },
      { title: 'GeoJSON Benchmark Run', code: `$ tsx tools/geojson/simplify_coast.ts --eps 0.004 input.geojson\nvertices: 48210 -> 3912 (91.9% reduction) | time: 28.6 ms` },
    ],
    outroText: 'Topological ring closure is enforced after simplification so coastal islands never self-intersect at coarse zoom levels.',
  },
  {
    file: 'deploy/k8s/hpa_metrics.yaml', langTag: 'YAML · IntelliJ Light', statusLeft: 'k8s-v1.31 · kubeconform OK', statusRight: 'Ln 22, Col 7 · Spaces: 2',
    introTitle: 'Horizontal Pod Autoscaler Policy',
    introText: 'Queue-backed ingestion workers scale on custom message lag rather than CPU utilization to absorb sudden webhook spikes smoothly.',
    cells: [
      { title: 'Autoscaler Manifest Snippet', code: `apiVersion: autoscaling/v2\nkind: HorizontalPodAutoscaler\nmetadata:\n  name: webhook-ingestor\nspec:\n  minReplicas: 3\n  maxReplicas: 24` },
      { title: 'Dry-Run Cluster Check', code: `$ kubectl apply --dry-run=server -f deploy/k8s/hpa_metrics.yaml\nhorizontalpodautoscaler.autoscaling/webhook-ingestor configured (server dry run)` },
    ],
    outroText: 'A five-minute stabilization window on scale-down prevents pod thrashing between periodic batch jobs.',
  },
  {
    file: 'src/csv_stream/quote_fsm.rs', langTag: 'Rust 1.86 · VS Code Light+', statusLeft: 'csv-parser · release', statusRight: 'Ln 39, Col 15 · Spaces: 4',
    introTitle: 'RFC-4180 Streaming CSV State Machine',
    introText: 'Financial clearinghouse feeds often embed escaped double quotes and line breaks inside quoted descriptions, requiring an explicit byte-level automaton.',
    cells: [
      { title: 'State Transition Core', code: `match (state, byte) {\n    (State::Unquoted, b',') => emit_field(),\n    (State::Unquoted, b'"') => state = State::Quoted,\n    (State::Quoted, b'"') => state = State::QuoteSeen,\n    (State::QuoteSeen, b'"') => { push(b'"'); state = State::Quoted; }\n    _ => push(byte),\n}` },
      { title: 'Fuzz Corpus Check', code: `$ cargo test --test rfc4180_fuzz\ntest handles_embedded_crlf_and_quotes ... ok (250k rows in 19 ms)` },
    ],
    outroText: 'Zero-copy byte slices avoid intermediate UTF-8 string allocations until callers explicitly request parsed numeric fields.',
  },
  {
    file: 'queries/transit/headway_stats.sql', langTag: 'DuckDB SQL · Jupyter Light', statusLeft: 'duckdb 1.2 · 184 ms', statusRight: 'Ln 15, Col 29 · Spaces: 2',
    introTitle: 'Bus Route Headway Regularity Query',
    introText: 'Municipal transit analysts measure excess wait time by computing the variance of inter-arrival intervals across peak morning departures.',
    cells: [
      { title: 'Window Lag Computation', code: `WITH gaps AS (\n  SELECT route_id, stop_id,\n         epoch(arrived_at - lag(arrived_at) OVER (PARTITION BY route_id, stop_id ORDER BY arrived_at)) AS gap_s\n  FROM bus_arrivals WHERE service_date = DATE '2026-04-14'\n)\nSELECT route_id, round(avg(gap_s), 1) AS mean_s, round(stddev_samp(gap_s), 1) AS sd_s\nFROM gaps WHERE gap_s BETWEEN 60 AND 3600 GROUP BY route_id;` },
      { title: 'DuckDB JSON Export', code: `$ duckdb transit.db -json -f queries/transit/headway_stats.sql | head -n 1\n[{"route_id":"B14","mean_s":412.6,"sd_s":58.3}]` },
    ],
    outroText: 'Routes with standard deviation exceeding 25% of scheduled headway are flagged for signal-priority retiming in the next timetable cycle.',
  },
];

// 12 2-Column Technical Documentation Pages heavy on SHORT 1-4 LINE code snippets (6 dark + 6 light)
const TWO_COL_CODE_DOCS = [
  {
    dark: true, lang: 'en', hdrL: 'HTTP Gateway Cookbook · Rev 4.2', hdrR: 'Short CLI & JSON Reference', ftrL: 'Open Infrastructure Docs (CC0-1.0)', ftrR: 'Page 4',
    title: 'Configuring Mutual TLS and Health Probes',
    lH1: '1. Certificate Bundle Inspection',
    lP1: 'Before rotating upstream edge certificates, inspect the leaf subject alternate names and expiry date directly from PEM files.',
    lC1: `$ openssl x509 -in edge.pem -noout -dates -subject\nnotBefore=Jan 10 00:00:00 2026 GMT\nnotAfter=Jan 10 23:59:59 2027 GMT`,
    lP2: 'Verify the intermediate chain against the system trust store so TLS handshakes never fail on mobile clients.',
    lC2: `$ openssl verify -CAfile ca-bundle.crt edge.pem\nedge.pem: OK`,
    lH2: '2. JSON Health Payload',
    lP3: 'Load balancers poll the lightweight readiness route every five seconds and drain backends returning non-200 responses.',
    lC3: `{"status":"ready","pool_active":14,"p99_ms":8.4}`,
    rH1: '3. Upstream Curl Probe',
    rP1: 'Test mutual authentication locally by supplying both client key and certificate via curl flags.',
    rC1: `$ curl -sS --cert client.pem --key client.key \\\n  https://edge.internal:8443/v1/healthz`,
    rP2: 'Enable HTTP/2 multiplexing with strict connect timeouts in production reverse proxies.',
    rC2: `proxy_http_version 1.1;\nproxy_connect_timeout 2s;\nproxy_read_timeout 15s;`,
    rH2: '4. Quick Reload Check',
    rP3: 'Validate configuration syntax prior to sending SIGHUP to avoid dropping active keep-alive sockets.',
    rC3: `$ nginx -t && nginx -s reload\nnginx: configuration file test is successful`,
    tblCap: 'Table 1: Recommended Probe Timings',
    tblHeaders: ['Probe Type', 'Interval', 'Timeout', 'Unhealthy Threshold'],
    tblRows: [['Liveness', '10 s', '2 s', '3 failures'], ['Readiness', '5 s', '1.5 s', '2 failures'], ['Startup', '3 s', '2 s', '15 failures']],
  },
  {
    dark: false, lang: 'en', hdrL: 'SQLite Embedded Engineering Guide', hdrR: 'Chapter 3: WAL & Pragmas', ftrL: 'Storage Systems Manual', ftrR: '3-12',
    title: 'Tuning Embedded SQLite for Concurrent Readers',
    lH1: '3.1 Enabling Write-Ahead Logging',
    lP1: 'Switching journal mode to WAL allows multiple read transactions to proceed concurrently while a single writer appends frames.',
    lC1: `PRAGMA journal_mode = WAL;\nPRAGMA synchronous = NORMAL;\nPRAGMA busy_timeout = 3000;`,
    lP2: 'Set a bounded cache size in kilobytes to keep working pages warm inside memory-constrained mobile extensions.',
    lC2: `PRAGMA cache_size = -16384;\nPRAGMA temp_store = MEMORY;`,
    lH2: '3.2 Passive Checkpointing',
    lP3: 'Trigger a passive WAL checkpoint when background workers finish a batch import so the journal file stays compact.',
    lC3: `PRAGMA wal_checkpoint(TRUNCATE);`,
    rH1: '3.3 Python Connection Factory',
    rP1: 'Apply connection pragmas immediately after opening a handle; never rely on implicit defaults across OS SQLite builds.',
    rC1: `conn = sqlite3.connect(db_path, timeout=5.0)\nconn.execute("PRAGMA foreign_keys = ON")\nconn.row_factory = sqlite3.Row`,
    rP2: 'Use parameterized tuple bindings for every query to prevent SQL injection and reuse compiled bytecode plans.',
    rC2: `cur = conn.execute("SELECT id, qty FROM items WHERE sku = ?", (sku,))\nrows = cur.fetchall()`,
    rH2: '3.4 Integrity Smoke Check',
    rP3: 'Run a fast structural check during nightly backup jobs before uploading compressed snapshots.',
    rC3: `$ sqlite3 app.db "PRAGMA quick_check;"\nok`,
    tblCap: null,
  },
  {
    dark: true, lang: 'en', hdrL: 'Swift Concurrency Field Notes', hdrR: 'Structured Tasks & Actors', ftrL: 'Apple Platforms Engineering', ftrR: 'Page 18',
    title: 'Bounded Parallelism with TaskGroup in Swift 6',
    lH1: '1. Limiting In-Flight Jobs',
    lP1: 'Unbounded task fan-out can spike memory pressure when decoding large image archives. Drain one result whenever active jobs hit the concurrency cap.',
    lC1: `if active >= maxConcurrent {\n    if let item = await group.next() { out.append(item) }\n    active -= 1\n}`,
    lP2: 'Propagate cancellation cooperatively inside tight decoding loops so closed screens stop background work immediately.',
    lC2: `try Task.checkCancellation()`,
    lH2: '2. Actor-Isolated Cache',
    lP3: 'Store shared thumbnail bitmaps inside an actor to eliminate data races statically under Swift 6 strict checking.',
    lC3: `actor ThumbCache {\n    private var store: [String: Data] = [:]\n    func get(_ k: String) -> Data? { store[k] }\n}`,
    rH1: '3. Measuring Allocations',
    rP1: 'Compile release binaries with optimization flags before collecting wall-clock percentiles on Apple Silicon.',
    rC1: `$ swift build -c release\n$ ./.build/release/thumb-bench --jobs 4 --count 200`,
    rP2: 'Inspect strict concurrency diagnostics as errors in Package.swift so regressions never slip into main.',
    rC2: `swiftSettings: [\n  .enableUpcomingFeature("StrictConcurrency")\n]`,
    rH2: '4. JSON Timing Summary',
    rP3: 'Emit single-line JSON summaries from benchmark binaries for straightforward shell diffing.',
    rC3: `{"jobs":4,"p50_ms":6.8,"p95_ms":9.4,"rss_mb":42.1}`,
    tblCap: 'Table 2: Throughput vs Concurrency Cap',
    tblHeaders: ['Max Jobs', 'Throughput (img/s)', 'Peak RSS', 'P95 Latency'],
    tblRows: [['2', '142.5', '34 MB', '12.1 ms'], ['4', '261.0', '42 MB', '9.4 ms'], ['8', '289.4', '68 MB', '14.8 ms']],
  },
  {
    dark: false, lang: 'zh', hdrL: '容器构建与镜像瘦身手册', hdrR: '多阶段构建实践', ftrL: '云原生基础架构文档', ftrR: '第 7 页',
    title: '多阶段 Dockerfile 与最小运行时镜像配置',
    lH1: '一、编译阶段与依赖缓存',
    lP1: '先单独拷贝锁定清单并执行依赖下载，可在源码变动时最大化复用 Docker 构建层缓存。',
    lC1: `COPY package.json pnpm-lock.yaml ./\nRUN pnpm install --frozen-lockfile --prod`,
    lP2: '启用 BuildKit 缓存挂载后，重复构建的依赖解析时间可缩短七成以上。',
    lC2: `DOCKER_BUILDKIT=1 docker build -t api-srv:2.1 .`,
    lH2: '二、非特权用户运行',
    lP3: '生产容器应显式切换到低权限 UID，并关闭可写根文件系统以缩小攻击面。',
    lC3: `USER 10001:10001\nENTRYPOINT ["/app/server", "--port", "8080"]`,
    rH1: '三、镜像体积审计命令',
    rP1: '发布前检查最终镜像各层占用空间，及时清理构建期残留的编译器与临时头文件。',
    rC1: `$ docker history --human api-srv:2.1 | head -n 5\nIMAGE   CREATED   SIZE   COMMENT`,
    rP2: '结合健康检查接口输出结构化状态，便于编排器准确判断滚动升级窗口。',
    rC2: `curl -fsS http://127.0.0.1:8080/readyz\n{"ok":true,"uptime_s":4812}`,
    rH2: '四、标签摘要固定',
    rP3: '部署清单中优先引用不可变 SHA-256 摘要，避免浮动标签引发环境漂移。',
    rC3: `image: registry.internal/api-srv@sha256:9f2c8a1e...`,
    tblCap: '表 1：不同基础镜像体积对比',
    tblHeaders: ['基础镜像', '压缩体积', '包含 Shell', '漏洞扫描数'],
    tblRows: [['Debian Bookworm', '118 MB', '是', '14'], ['Alpine 3.20', '29 MB', '是', '1'], ['Distroless Static', '14 MB', '否', '0']],
  },
  {
    dark: true, lang: 'en', hdrL: 'Git Workflow & Bisect Primer', hdrR: 'Debugging Regressions Fast', ftrL: 'Developer Productivity Series', ftrR: 'Page 9',
    title: 'Automating Regression Hunts with Git Bisect',
    lH1: '1. Starting a Bisect Session',
    lP1: 'Mark the broken HEAD commit as bad and specify an earlier release tag where the unit test suite passed cleanly.',
    lC1: `$ git bisect start\n$ git bisect bad HEAD\n$ git bisect good v2.4.0`,
    lP2: 'Git binary-searches the commit graph in logarithmic steps, typically isolating a defect across 1,000 commits in ten checks.',
    lC2: `$ git bisect run pytest tests/test_parser.py -q`,
    lH2: '2. Skipping Unbuildable Commits',
    lP3: 'Return exit code 125 from your test harness whenever an intermediate commit fails to compile due to unrelated refactorings.',
    lC3: `cargo build --tests || exit 125\ncargo test --test parser_edge`,
    rH1: '3. Inspecting the Culprit Diff',
    rP1: 'Once bisect pinpoints the first failing revision, display compact file stats and commit metadata before resetting HEAD.',
    rC1: `$ git show --stat --oneline HEAD\n7d4a19c fix(lexer): trim trailing CR before quote`,
    rP2: 'Always return your working tree to its original branch after saving the diagnosis.',
    rC2: `$ git bisect reset`,
    rH2: '4. Worktree Isolation Tip',
    rP3: 'Run automated bisects inside a linked worktree so your active editor buffers remain undisturbed.',
    rC3: `$ git worktree add ../wt-bisect HEAD\n$ cd ../wt-bisect && git bisect start`,
    tblCap: null,
  },
  {
    dark: false, lang: 'en', hdrL: 'REST & JSON Schema Cookbook', hdrR: 'Section 6: Idempotent Writes', ftrL: 'API Design Standards 2026', ftrR: 'Page 61',
    title: 'Idempotency Headers and Structured Error Envelopes',
    lH1: '6.1 Idempotent POST Requests',
    lP1: 'Clients attach a unique Idempotency-Key header on payment or ledger creation requests so network retries return the original result safely.',
    lC1: `$ curl -X POST https://api.ledger.local/v1/transfers \\\n  -H "Idempotency-Key: tr_0194f7a2-8c1b" \\\n  -d '{"amount_cents":4500,"currency":"USD"}'`,
    lP2: 'A matching retry within twenty-four hours replays the stored HTTP 201 body without executing the debit a second time.',
    lC2: `{"transfer_id":"tx_8821","replayed":true}`,
    lH2: '6.2 RFC-9457 Problem Details',
    lP3: 'Return machine-readable error objects with stable type URIs rather than unstructured plain text strings.',
    lC3: `{\n  "type": "https://docs.ledger.local/err/conflict",\n  "status": 409,\n  "detail": "Key reused with different payload"\n}`,
    rH1: '6.3 JavaScript Retry Helper',
    rP1: 'Only retry transport timeouts, 429 rate limits, or 5xx responses using bounded jittered backoff.',
    rC1: `const waitMs = Math.min(4000, 200 * (2 ** attempt));\nawait new Promise((r) => setTimeout(r, waitMs));`,
    rP2: 'Honor the server Retry-After header whenever present before computing exponential delay.',
    rC2: `const ra = Number(res.headers.get("retry-after") || 0);\nif (ra > 0) await sleep(ra * 1000);`,
    rH2: '6.4 Fast Header Audit',
    rP3: 'Check response caching and content-type headers directly from the terminal.',
    rC3: `$ curl -sI https://api.ledger.local/v1/status | grep -iE 'cache|content-type'`,
    tblCap: 'Table 3: Retryable vs Terminal HTTP Statuses',
    tblHeaders: ['Status', 'Meaning', 'Safe to Retry', 'Client Action'],
    tblRows: [['400', 'Invalid Input', 'No', 'Fix request schema'], ['409', 'Key Conflict', 'No', 'Generate fresh key'], ['429', 'Rate Limited', 'Yes', 'Sleep Retry-After'], ['503', 'Overloaded', 'Yes', 'Exponential jitter']],
  },
  {
    dark: true, lang: 'zh', hdrL: 'Python 异步网络编程笔记', hdrR: 'asyncio 并发控制', ftrL: '后端工程实践 · CC0-1.0', ftrR: '第 14 页',
    title: '使用 asyncio.Semaphore 控制高并发抓取速率',
    lH1: '1. 有界信号量封装',
    lP1: '在批量拉取上游元数据时，通过异步信号量限制同时打开的 TCP 连接数，防止文件描述符耗尽。',
    lC1: `sem = asyncio.Semaphore(16)\nasync with sem:\n    resp = await client.get(url, timeout=8.0)`,
    lP2: '配合 TaskGroup 可在任一关键任务抛错时自动取消同组挂起协程，避免孤儿任务泄漏。',
    lC2: `async with asyncio.TaskGroup() as tg:\n    tasks = [tg.create_task(fetch(u)) for u in urls]`,
    lH2: '2. 超时上下文保护',
    lP3: 'Python 3.11 起推荐直接使用 asyncio.timeout 上下文管理器替代嵌套 wait_for 调用。',
    lC3: `async with asyncio.timeout(5.0):\n    body = await resp.json()`,
    rH1: '3. 命令行压测校验',
    rP1: '在本地回环地址运行 500 次并发请求，确认连接池复用率与 P95 响应时间满足预期。',
    rC1: `$ uv run python bench_pool.py --concurrency 16 --total 500\n{"ok":500,"err":0,"p50_ms":4.2,"p95_ms":11.8}`,
    rP2: '使用单行 jq 过滤器从压测日志中快速提取异常状态码分布。',
    rC2: `$ jq -r 'select(.err > 0) | .url' run_log.jsonl`,
    rH2: '4. 优雅退出信号',
    rP3: '注册 SIGTERM 回调设置退出事件，保证在途请求写完磁盘后再关闭事件循环。',
    rC3: `loop.add_signal_handler(signal.SIGTERM, stop_ev.set)`,
    tblCap: null,
  },
  {
    dark: false, lang: 'en', hdrL: 'Linux Performance Toolkit · 2026', hdrR: 'Shell One-Liners & Awk', ftrL: 'Systems Operations Reference', ftrR: 'Page 23',
    title: 'Zero-Dependency Log Profiling with Zsh, Awk, and Jq',
    lH1: '1. Computing Latency Percentiles',
    lP1: 'When production diagnostics cannot install heavy APM agents, sort numeric duration columns directly in shell pipelines.',
    lC1: `$ awk '{print $7}' access.log | sort -n | awk '\n  {a[NR]=$1} END {print "p50=",a[int(NR*0.5)],"p95=",a[int(NR*0.95)]}'`,
    lP2: 'Filter slow endpoints exceeding 250 ms and count top offending routes in one pass.',
    lC2: `$ awk '$7 > 250 {c[$4]++} END {for (k in c) print c[k], k}' access.log | sort -nr | head -5`,
    lH2: '2. Structured JSONL Aggregation',
    lP3: 'Group JSON-lines worker logs by error code and print sorted counts using jq slurp mode.',
    lC3: `$ jq -s 'group_by(.code) | map({code:.[0].code, n:length})' worker.jsonl`,
    rH1: '3. Socket State Snapshot',
    rP1: 'Inspect TIME_WAIT accumulation during load tests before adjusting ephemeral port ranges.',
    rC1: `$ ss -tan | awk 'NR>1 {s[$1]++} END {for (k in s) print k, s[k]}'`,
    rP2: 'Verify open file descriptor usage for a specific daemon PID without restarting it.',
    rC2: `$ ls /proc/4812/fd | wc -l\n148`,
    rH2: '4. Checksum Verification',
    rP3: 'Confirm compressed log archives transferred cleanly across regions before pruning source directories.',
    rC3: `$ shasum -a 256 logs_202604.tar.zst > SHA256SUMS\n$ shasum -a 256 -c SHA256SUMS`,
    tblCap: null,
  },
  {
    dark: true, lang: 'en', hdrL: 'WebAssembly SIMD Notes', hdrR: 'Rust -> Wasm32 Build', ftrL: 'Browser Compute Guide', ftrR: 'Page 11',
    title: 'Compiling Compact Wasm32 Modules with LTO',
    lH1: '1. Release Cargo Profile',
    lP1: 'Enabling link-time optimization and size-focused codegen shrinks browser-side Wasm payloads by over forty percent.',
    lC1: `[profile.release]\nopt-level = "z"\nlto = true\ncodegen-units = 1`,
    lP2: 'Strip debug symbols after compilation using wasm-opt from the Binaryen toolchain.',
    lC2: `$ wasm-opt -Oz target/wasm32/dsp.wasm -o dist/dsp.opt.wasm`,
    lH2: '2. Streaming Instantiation',
    lP3: 'Instantiate modules directly from fetch responses so browsers compile bytecode incrementally during download.',
    lC3: `const { instance } = await WebAssembly.instantiateStreaming(\n  fetch("/assets/dsp.opt.wasm"), imports\n);`,
    rH1: '3. Checking Exported Symbols',
    rP1: 'Audit the final binary size and exported function table before publishing assets to CDN edge caches.',
    rC1: `$ wasm-objdump -x dist/dsp.opt.wasm | grep 'func\\['\n - func[4] <fft_real_512>`,
    rP2: 'Pass typed Float32Array views over shared linear memory to avoid JSON serialization overhead.',
    rC2: `const view = new Float32Array(instance.exports.memory.buffer, ptr, 512);\ninstance.exports.fft_real_512(ptr);`,
    rH2: '4. Brotli Size Audit',
    rP3: 'Measure real over-the-wire transfer bytes after Brotli level-11 static compression.',
    rC3: `$ brotli -q 11 -c dist/dsp.opt.wasm | wc -c\n18432`,
    tblCap: 'Table 4: Binary Size Across Optimization Flags',
    tblHeaders: ['Build Step', 'Raw Wasm', 'Brotli-11', 'Init Time'],
    tblRows: [['Debug', '412 KB', '118 KB', '14.2 ms'], ['Release opt-level=z', '64 KB', '23 KB', '2.8 ms'], ['+ wasm-opt -Oz', '49 KB', '18 KB', '2.1 ms']],
  },
  {
    dark: false, lang: 'zh', hdrL: '前端工程化指南 · 第五章', hdrR: 'TypeScript 严格类型', ftrL: 'Web 架构公开文档', ftrR: '5-08',
    title: '利用判别联合类型消除运行时空指针分支',
    lH1: '5.1 判别联合建模状态',
    lP1: '相比同时维护 loading、error 与 data 三个松散布尔字段，判别联合能让编译器静态排除非法状态组合。',
    lC1: `type LoadState<T> =\n  | { kind: "idle" }\n  | { kind: "ready"; data: T }\n  | { kind: "failed"; reason: string };`,
    lP2: '在 switch 分支末尾加入 never 穷举检查，新增枚举值时构建器会立即报错提示遗漏。',
    lC2: `function assertNever(x: never): never {\n  throw new Error("Unhandled state: " + String(x));\n}`,
    lH2: '5.2 编译配置清单',
    lP3: '开启 noUncheckedIndexedAccess 后，数组下标读取将自动附带 undefined 保护。',
    lC3: `{\n  "compilerOptions": { "strict": true, "noUncheckedIndexedAccess": true }\n}`,
    rH1: '5.3 类型校验命令行',
    rP1: '在预提交钩子中执行零产物类型检查，无需等待完整打包即可发现接口签名不匹配。',
    rC1: `$ npx tsc --noEmit --incremental false\nDone in 1.42s with 0 type errors.`,
    rP2: '使用自定义类型守卫函数收敛未知 JSON 响应结构，避免不安全的 as 强制断言。',
    rC2: `function isMetric(v: unknown): v is { ms: number } {\n  return typeof v === "object" && v !== null && "ms" in v;\n}`,
    rH2: '5.4 单元测试回归',
    rP3: '运行状态机属性测试确认每种迁移路径均满足幂等性约束。',
    rC3: `$ node --test tests/load_state.test.mjs\n# tests 12 | pass 12 | fail 0`,
    tblCap: null,
  },
  {
    dark: true, lang: 'en', hdrL: 'DuckDB & Parquet ETL Guide', hdrR: 'Local Analytics Snippets', ftrL: 'Data Engineering Handbook', ftrR: 'Page 31',
    title: 'Zero-Server Parquet Partitioning with DuckDB CLI',
    lH1: '1. Filtering Remote or Local Parquet',
    lP1: 'Predicate pushdown skips irrelevant row groups automatically, scanning only columns referenced in the SELECT projection.',
    lC1: `SELECT station_id, avg(temp_c) AS mean_c\nFROM read_parquet('weather/*.parquet')\nWHERE obs_year = 2025 GROUP BY station_id;`,
    lP2: 'Export hive-partitioned Parquet directories directly with ZSTD compression enabled.',
    lC2: `COPY (SELECT * FROM raw_obs) TO 'out_part'\n  (FORMAT PARQUET, PARTITION_BY (obs_year), COMPRESSION ZSTD);`,
    lH2: '2. Inspecting Parquet Metadata',
    lP3: 'Inspect row group sizes and column encodings from SQL without writing boilerplate Python loaders.',
    lC3: `SELECT column_name, compression, total_compressed_size\nFROM parquet_metadata('weather/2025.parquet') LIMIT 5;`,
    rH1: '3. Python In-Memory Pipeline',
    rP1: 'Query pandas or Arrow tables directly inside Python with zero intermediate serialization.',
    rC1: `import duckdb\nrel = duckdb.sql("SELECT count(*) FROM 'weather/*.parquet'")\nprint(rel.fetchone()[0])`,
    rP2: 'Convert dirty CSV logs into clean typed Parquet files in one shell command.',
    rC2: `$ duckdb -c "COPY (SELECT * FROM read_csv_auto('raw.csv')) TO 'clean.parquet' (FORMAT PARQUET);"`,
    rH2: '4. Row Count Sanity Check',
    rP3: 'Confirm output row counts match source partitions before deleting staging files.',
    rC3: `$ duckdb -csv -c "SELECT count(*) AS n FROM 'out_part/**/*.parquet'"\nn\n1480291`,
    tblCap: null,
  },
  {
    dark: false, lang: 'en', hdrL: 'Makefile & CI Hygiene Notes', hdrR: 'Reproducible Build Targets', ftrL: 'Build Engineering Spec', ftrR: 'Page 5',
    title: 'Writing Hermetic Makefiles with Strict Shell Flags',
    lH1: '1. Safe Default Header',
    lP1: 'Override default shell behavior at the top of every Makefile so piped failures halt builds immediately instead of continuing silently.',
    lC1: `SHELL := /bin/bash\n.SHELLFLAGS := -euo pipefail -c\n.DELETE_ON_ERROR:`,
    lP2: 'Declare non-file targets as phony to prevent accidental collisions with directories sharing the same name.',
    lC2: `.PHONY: all lint test clean`,
    lH2: '2. Deterministic Tar Archives',
    lP3: 'Clamp timestamps and sort file ordering when assembling release tarballs so rebuilds yield identical SHA-256 digests.',
    lC3: `tar --sort=name --mtime='2026-01-01 00:00Z' -czf dist.tar.gz build/`,
    rH1: '3. Verifying Reproducibility',
    rP1: 'Build twice into clean output directories and compare archive hashes in continuous integration.',
    rC1: `$ make clean && make dist && shasum -a 256 dist.tar.gz\n3a7f21b9...  dist.tar.gz`,
    rP2: 'Print self-documenting target help automatically by scanning double-hash comments.',
    rC2: `help:\n\t@grep -E '^[a-zA-Z_-]+:.*?## ' Makefile | sort`,
    rH2: '4. Parallel Job Check',
    rP3: 'Exercise parallel make flags regularly to catch missing prerequisite declarations early.',
    rC3: `$ make -j8 test\nAll 38 build targets succeeded in 4.1s`,
    tblCap: null,
  },
];

// 10 Terminal CLI / API / Config Cookbook pages (6 dark + 4 light), heavy on short 1-4 line code blocks
const TERMINAL_COOKBOOK_ITEMS = [
  {
    dark: true, lang: 'en', hdrL: 'Zsh & Curl API Runbook · v3.1', hdrR: 'Webhook Signing Diagnostics', ftrL: 'Platform Ops · Offline Fixture', ftrR: '1 / 10',
    title: 'Verifying HMAC-SHA256 Webhook Signatures Locally',
    p1: 'Every inbound billing webhook includes an X-Sig-256 header computed over the raw request body concatenated with the Unix epoch timestamp.',
    c1: `$ ts=$(date +%s)\n$ sig=$(printf "%s.%s" "$ts" '{"evt":"invoice.paid"}' | openssl dgst -sha256 -hmac "$TEST_KEY" -hex | awk '{print $2}')`,
    p2: 'Replay the signed payload against the local staging listener and verify that valid signatures return HTTP 202.',
    c2: `$ curl -sS -i -X POST http://127.0.0.1:8787/hooks/billing \\\n  -H "X-Timestamp: $ts" -H "X-Sig-256: $sig" \\\n  -d '{"evt":"invoice.paid"}'`,
    c3: `HTTP/1.1 202 Accepted\n{"accepted":true,"event_id":"ev_9021a","verify_us":42}`,
    p3: 'Confirm replay protection by submitting an identical request with a timestamp older than five minutes; the endpoint must reject it with HTTP 401.',
    c4: `$ curl -sS -o /dev/null -w "%{http_code}\\n" -H "X-Timestamp: 1700000000" http://127.0.0.1:8787/hooks/billing\n401`,
    tblCap: 'Table 1: Signature Verification Error Codes',
    tblHeaders: ['HTTP Code', 'Reason', 'Mitigation'],
    tblRows: [['401', 'Timestamp skew > 300s', 'Sync NTP clock on sender'], ['401', 'Digest mismatch', 'Hash raw unparsed bytes'], ['202', 'Verified & queued', 'Acknowledge within 2s']],
  },
  {
    dark: true, lang: 'en', hdrL: 'Kubernetes Troubleshooting CLI', hdrR: 'Pod CrashLoop Playbook', ftrL: 'SRE Terminal Reference', ftrR: '2 / 10',
    title: 'Triaging OOMKilled Containers from the Command Line',
    p1: 'Inspect previous container termination reasons first so memory limit breaches are distinguished immediately from application panics.',
    c1: `$ kubectl get pods -n telemetry -o jsonpath='{range .items[*]}{.metadata.name}{" "}{.status.containerStatuses[0].lastState.terminated.reason}{"\\n"}{end}'\ningest-7f9b-x2k OOMKilled`,
    p2: 'Stream the final fifty log lines from the terminated instance before the kubelet garbage-collects container metadata.',
    c2: `$ kubectl logs ingest-7f9b-x2k -n telemetry --previous --tail=50`,
    p3: 'Capture live resident memory metrics across all replicas to size requests and limits realistically.',
    c3: `$ kubectl top pods -n telemetry --sort-by=memory\nNAME              CPU(cores)   MEMORY(bytes)\ningest-7f9b-x2k   182m         498Mi`,
    c4: `$ kubectl patch deploy ingest -n telemetry -p '{"spec":{"template":{"spec":{"containers":[{"name":"ingest","resources":{"limits":{"memory":"1Gi"}}}]}}}}'`,
    tblCap: null,
  },
  {
    dark: false, lang: 'en', hdrL: 'Python Packaging with uv · 2026', hdrR: 'Reproducible Tool Environments', ftrL: 'Python Tooling Handbook', ftrR: '3 / 10',
    title: 'Pinning Ephemeral CLI Scripts with Inline Dependencies',
    p1: 'Modern Python utilities declare third-party requirements inside PEP 723 script metadata blocks so teammates execute tools without manually creating virtual environments.',
    c1: `# /// script\n# requires-python = ">=3.12"\n# dependencies = ["httpx>=0.27", "rich>=13.9"]\n# ///`,
    p2: 'Invoke the script directly through uv to resolve cached wheels in under half a second.',
    c2: `$ uv run scripts/check_feeds.py --timeout 4.0\nChecked 12 RSS endpoints: 12 OK, 0 timeouts`,
    p3: 'Lock transitive hashes into a sidecar lockfile before shipping tools into air-gapped build runners.',
    c3: `$ uv lock --script scripts/check_feeds.py\nResolved 14 packages in 28ms`,
    c4: `$ uv run --frozen --offline scripts/check_feeds.py --dry-run\nDRY_RUN_PASS`,
    tblCap: null,
  },
  {
    dark: true, lang: 'en', hdrL: 'PostgreSQL Vacuum & Bloat CLI', hdrR: 'Storage Maintenance', ftrL: 'DBA Pocket Manual', ftrR: '4 / 10',
    title: 'Monitoring Dead Tuples and Autovacuum Lag',
    p1: 'High-churn job queues accumulate dead tuples rapidly when long-running analytical transactions hold back the global xmin horizon.',
    c1: `SELECT relname, n_live_tup, n_dead_tup, last_autovacuum\nFROM pg_stat_user_tables\nORDER BY n_dead_tup DESC LIMIT 5;`,
    p2: 'Identify idle-in-transaction sessions pinning old snapshots across worker connections.',
    c2: `SELECT pid, state, now() - xact_start AS age, left(query, 48)\nFROM pg_stat_activity WHERE state = 'idle in transaction';`,
    p3: 'Lower the table-specific vacuum scale factor on hot queue tables so cleanup triggers every two percent churn instead of twenty percent.',
    c3: `ALTER TABLE job_queue SET (autovacuum_vacuum_scale_factor = 0.02);`,
    c4: `$ psql -d prod_ro -c "VACUUM (VERBOSE, ANALYZE) job_queue;"\nINFO:  vacuuming "public.job_queue": removed 48210 dead row versions`,
    tblCap: 'Table 2: Recommended Autovacuum Overrides',
    tblHeaders: ['Table Pattern', 'Scale Factor', 'Cost Limit', 'Expected Dead %'],
    tblRows: [['Hot Job Queue', '0.02', '800', '< 3%'], ['Append-Only Ledger', '0.10', '400', '< 1%'], ['Session Cache', '0.05', '600', '< 5%']],
  },
  {
    dark: false, lang: 'en', hdrL: 'Swift Package Manager CLI', hdrR: 'Cross-Platform Testing', ftrL: 'Swift Tooling Notes', ftrR: '5 / 10',
    title: 'Running Sanitized Swift Tests and Coverage Exports',
    p1: 'Enable Thread Sanitizer during integration test runs to surface subtle lock-ordering bugs in concurrent caches before release.',
    c1: `$ swift test --sanitize=thread --parallel\nTest run with 42 tests passed in 1.84 seconds.`,
    p2: 'Generate LLVM code coverage reports in JSON format to enforce minimum line coverage gates in CI.',
    c2: `$ swift test --enable-code-coverage\n$ llvm-cov report .build/debug/CoreTests.xctest -instr-profile=.build/debug/codecov/default.profdata`,
    p3: 'Inspect the dependency graph to verify zero unexpected transitive packages entered Package.resolved.',
    c3: `$ swift package show-dependencies --format json | jq '.dependencies[].identity'\n"swift-numerics"\n"swift-collections"`,
    c4: `$ swift build -c release --arch arm64\nBuild complete! (3.12s)`,
    tblCap: null,
  },
  {
    dark: true, lang: 'en', hdrL: 'FFmpeg Audio Normalization CLI', hdrR: 'Podcast Mastering Pipeline', ftrL: 'Digital Audio Tools', ftrR: '6 / 10',
    title: 'Two-Pass EBU R128 Loudness Measurement',
    p1: 'Measure integrated loudness and true peak headroom on the first pass so linear gain adjustments preserve vocal dynamics cleanly.',
    c1: `$ ffmpeg -i raw_interview.wav -af loudnorm=I=-16:TP=-1.5:LRA=11:print_format=json -f null -`,
    p2: 'Parse the measured loudness JSON values returned on stderr before invoking the linear second pass.',
    c2: `{"input_i":"-21.4","input_tp":"-4.2","input_lra":"7.8","input_thresh":"-31.9"}`,
    p3: 'Apply exact linear gain offsets and resample to 48 kHz mono Opus for compact archival delivery.',
    c3: `$ ffmpeg -i raw_interview.wav -ar 48000 -ac 1 \\\n  -af loudnorm=I=-16:TP=-1.5:LRA=11:measured_I=-21.4:linear=true \\\n  -c:a libopus -b:a 64k mastered_ep14.opus`,
    c4: `$ ffprobe -v error -show_entries format=duration,bit_rate -of json mastered_ep14.opus\n{"format":{"duration":"1842.40","bit_rate":"64812"}}`,
    tblCap: null,
  },
  {
    dark: false, lang: 'zh', hdrL: 'GitHub Actions 缓存调优指南', hdrR: '构建加速命令集', ftrL: 'CI/CD 实践文档', ftrR: '7 / 10',
    title: '缩短前端与 Rust 混合仓库的流水线耗时',
    p1: '通过按锁文件哈希切分缓存键，可在依赖未变化时跳过重复编译，将单次检查从九分钟压至两分钟以内。',
    c1: `- uses: actions/cache@v4\n  with:\n    path: ~/.cargo/registry\n    key: cargo-\${{ runner.os }}-\${{ hashFiles('Cargo.lock') }}`,
    p2: '在作业启动阶段输出构建机 CPU 核心数与可用磁盘空间，便于排查偶发超时。',
    c2: `$ nproc && df -h / | tail -n 1\n4\n/dev/root  72G  28G  44G  39% /`,
    p3: '仅对本次改动涉及的子目录触发测试矩阵，避免文档修改阻塞代码合并。',
    c3: `$ git diff --name-only origin/main...HEAD | grep -E '^(src|crates)/'`,
    c4: `{"changed_crates":["parser","codec"],"matrix_jobs":2}`,
    tblCap: null,
  },
  {
    dark: true, lang: 'en', hdrL: 'DNS & TLS Edge Diagnostics', hdrR: 'Network Verification', ftrL: 'Edge Operations Manual', ftrR: '8 / 10',
    title: 'Auditing Anycast DNS Propagation and OCSP Stapling',
    p1: 'Query authoritative nameservers directly with short output to confirm AAAA and CAA records propagated cleanly after zone updates.',
    c1: `$ dig +short AAAA cdn.example-atlas.org @1.1.1.1\n2606:4700:20::681a:412`,
    p2: 'Verify CAA directives restrict certificate issuance exclusively to approved ACME authorities.',
    c2: `$ dig +short CAA cdn.example-atlas.org\n0 issue "letsencrypt.org"`,
    p3: 'Confirm the TLS handshake presents a valid stapled OCSP response and negotiates TLS 1.3 with X25519 key exchange.',
    c3: `$ openssl s_client -connect cdn.example-atlas.org:443 -status </dev/null 2>/dev/null | grep -E 'Protocol|OCSP Response Status'\nProtocol  : TLSv1.3\nOCSP Response Status: successful (0x0)`,
    c4: `$ curl -sS -o /dev/null -w "dns=%{time_namelookup}s tls=%{time_appconnect}s ttfb=%{time_starttransfer}s\\n" https://cdn.example-atlas.org/ping\ndns=0.011s tls=0.038s ttfb=0.054s`,
    tblCap: null,
  },
  {
    dark: false, lang: 'en', hdrL: 'Node.js Stream & Buffer Notes', hdrR: 'Zero-Copy File Hashing', ftrL: 'Runtime Performance Guide', ftrR: '9 / 10',
    title: 'Streaming Multi-Gigabyte Checksums Without Heap Spikes',
    p1: 'Reading large release bundles with readFileSync buffers the entire archive in memory; pipe readable file streams into crypto hashers instead.',
    c1: `import { createHash } from 'node:crypto';\nimport { createReadStream } from 'node:fs';\nimport { pipeline } from 'node:stream/promises';`,
    p2: 'Await stream pipeline completion so file descriptors close deterministically even if disk reads throw I/O errors.',
    c2: `const h = createHash('sha256');\nawait pipeline(createReadStream('archive.tar.gz'), h);\nconsole.log(h.digest('hex'));`,
    p3: 'Verify peak RSS stays flat below 40 MB regardless of input file size.',
    c3: `$ /usr/bin/time -l node hash_stream.mjs big.bin 2>&1 | grep 'maximum resident'\n38420480  maximum resident set size`,
    c4: `{"file":"big.bin","bytes":1073741824,"sha256":"e3b0c442...","rss_mb":36.6}`,
    tblCap: null,
  },
  {
    dark: true, lang: 'en', hdrL: 'SSH Tunnel & Port Forwarding CLI', hdrR: 'Bastion Security Practices', ftrL: 'Infrastructure Notes', ftrR: '10 / 10',
    title: 'Ephemeral Jump-Host Forwarding with ControlMaster',
    p1: 'Use ProxyJump flags instead of storing private keys on intermediate bastion hosts, keeping credentials strictly inside your local hardware agent.',
    c1: `$ ssh -J ops@bastion.internal -L 15432:10.4.2.19:5432 -N db-reader@10.4.1.8`,
    p2: 'Configure multiplexed control sockets in ~/.ssh/config to reuse authenticated sessions across rapid diagnostic commands.',
    c2: `Host *.internal\n  ControlMaster auto\n  ControlPath ~/.ssh/cm-%r@%h:%p\n  ControlPersist 5m`,
    p3: 'Check active tunnel listeners and close the control socket cleanly once maintenance finishes.',
    c3: `$ ssh -O check ops@bastion.internal\nMaster running (pid=61204)`,
    c4: `$ ssh -O exit ops@bastion.internal\nExit request sent.`,
    tblCap: null,
  },
];

function buildCodePages() {
  const pages = [];
  let seq = 1;

  // 1a. 10 Dark IDE Split-Pane pages (tr-001..tr-010)
  for (let i = 0; i < IDE_DARK_ITEMS.length; i++) {
    const it = IDE_DARK_ITEMS[i];
    const th = DARK_THEMES[i % DARK_THEMES.length];
    const sideRight = (i % 3 === 2);
    const w = 1240 + (i % 3) * 20;
    const h = 880 + (i % 2) * 40;
    const id = `tr-${pad3(seq++)}`;
    const sideHtml = `<div class="side">
      <h2 data-gt-id="st1" data-gt-label="title" data-gt-order="0" data-gt-anchor="${escHtml(it.sideTitle)}">${escHtml(it.sideTitle)}</h2>
      <p data-gt-id="sp1" data-gt-label="text" data-gt-order="1" data-gt-anchor="${escHtml(it.sideP1.slice(0, 32))}">${escHtml(it.sideP1)}</p>
      <p data-gt-id="sp2" data-gt-label="text" data-gt-order="2" data-gt-anchor="${escHtml(it.sideP2.slice(0, 32))}">${escHtml(it.sideP2)}</p>
    </div>`;
    const mainHtml = `<div class="main">
      <div>
        <div class="pane-title" data-gt-id="ct1" data-gt-label="title" data-gt-order="3" data-gt-anchor="${escHtml(it.edTitle)}">${escHtml(it.edTitle)}</div>
        <pre class="codebox" data-gt-id="code1" data-gt-label="code" data-gt-order="4" data-gt-anchor="${escHtml(it.edCode.split('\n')[0].slice(0, 32))}">${highlightCodeHtml(it.edCode, true)}</pre>
      </div>
      <div>
        <div class="pane-title" data-gt-id="ct2" data-gt-label="title" data-gt-order="5" data-gt-anchor="${escHtml(it.termTitle)}">${escHtml(it.termTitle)}</div>
        <pre class="termbox" data-gt-id="code2" data-gt-label="code" data-gt-order="6" data-gt-anchor="${escHtml(it.termCode.split('\n')[0].slice(0, 32))}">${highlightCodeHtml(it.termCode, true)}</pre>
      </div>
    </div>`;

    pages.push({
      id,
      group: 'code_ide_docs',
      category: 'dark_ide_split',
      lang: 'en',
      viewport: { width: w, height: h },
      description: `Dark IDE (${th.name}) split window with sidebar docs, syntax-highlighted editor code, and terminal output`,
      html: `<!doctype html><html><head><meta charset="utf-8"><style>
        * { box-sizing: border-box; margin: 0; padding: 0; }
        body { width: ${w}px; height: ${h}px; background: ${th.bg}; color: ${th.fg}; font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif; padding: 18px; overflow: hidden; display: flex; flex-direction: column; }
        .win { flex: 1; background: ${th.win}; border: 1px solid ${th.border}; border-radius: 10px; display: flex; flex-direction: column; overflow: hidden; }
        .topbar { background: ${th.bar}; padding: 10px 18px; border-bottom: 1px solid ${th.border}; display: flex; justify-content: space-between; font-size: 13px; color: ${th.muted}; }
        .mid { flex: 1; display: flex; min-height: 0; }
        .side { width: 320px; ${sideRight ? 'border-left' : 'border-right'}: 1px solid ${th.border}; padding: 18px; background: ${th.side}; }
        .side h2 { font-size: 16px; color: ${th.fg}; margin-bottom: 10px; }
        .side p { font-size: 13.8px; line-height: 1.6; color: ${th.fg}; opacity: 0.9; margin-bottom: 12px; }
        .main { flex: 1; display: flex; flex-direction: column; padding: 16px 20px; gap: 14px; }
        .pane-title { font-size: 14px; font-weight: 600; color: ${th.accent}; margin-bottom: 6px; }
        pre.codebox { background: ${th.codeBg}; border: 1px solid ${th.border}; border-radius: 6px; padding: 14px 16px; font-family: Menlo, "SF Mono", Monaco, monospace; font-size: 13.8px; line-height: 1.62; white-space: pre; overflow: hidden; }
        pre.termbox { background: ${th.termBg}; border: 1px solid ${th.border}; border-radius: 6px; padding: 12px 16px; font-family: Menlo, "SF Mono", Monaco, monospace; font-size: 13.2px; line-height: 1.58; white-space: pre; overflow: hidden; }
        .statusbar { background: ${th.statusBg}; color: ${th.statusFg}; font-size: 12px; padding: 5px 16px; display: flex; justify-content: space-between; }
      </style></head><body><div class="win">
        <div class="topbar" data-gt-id="hdr1" data-gt-label="header" data-gt-order="-1" data-gt-anchor="${escHtml(it.file)}">
          <span>${escHtml(th.name)} · ${escHtml(it.file)}</span><span>${escHtml(it.langTag)}</span>
        </div>
        <div class="mid">${sideRight ? mainHtml + sideHtml : sideHtml + mainHtml}</div>
        <div class="statusbar" data-gt-id="ftr1" data-gt-label="footer" data-gt-order="-1" data-gt-anchor="${escHtml(it.statusLeft)}">
          <span>${escHtml(it.statusLeft)}</span><span>${escHtml(it.statusRight)}</span>
        </div>
      </div></body></html>`,
    });
  }

  // 1b. 8 Light IDE & Notebook pages (tr-011..tr-018)
  for (let i = 0; i < IDE_LIGHT_ITEMS.length; i++) {
    const it = IDE_LIGHT_ITEMS[i];
    const th = LIGHT_THEMES[i % LIGHT_THEMES.length];
    const w = 1180 + (i % 2) * 40;
    const h = 1040 + (i % 2) * 40;
    const id = `tr-${pad3(seq++)}`;
    let ord = 0;
    const cellsHtml = it.cells.map((c, ci) => {
      const tOrd = ord++;
      const cOrd = ord++;
      return `<div class="cell">
        <div class="cell-title" data-gt-id="ct${ci}" data-gt-label="title" data-gt-order="${tOrd}" data-gt-anchor="${escHtml(c.title)}">${escHtml(c.title)}</div>
        <pre class="codebox" data-gt-id="code${ci}" data-gt-label="code" data-gt-order="${cOrd}" data-gt-anchor="${escHtml(c.code.split('\n')[0].slice(0, 32))}">${highlightCodeHtml(c.code, false)}</pre>
      </div>`;
    }).join('');
    // Shift orders so introTitle=0, introText=1, cells=2.., outroText=last
    let cellOrd = 2;
    const cellsOrderedHtml = it.cells.map((c, ci) => {
      const tOrd = cellOrd++;
      const cOrd = cellOrd++;
      return `<div class="cell">
        <div class="cell-title" data-gt-id="ct${ci}" data-gt-label="title" data-gt-order="${tOrd}" data-gt-anchor="${escHtml(c.title)}">${escHtml(c.title)}</div>
        <pre class="codebox" data-gt-id="code${ci}" data-gt-label="code" data-gt-order="${cOrd}" data-gt-anchor="${escHtml(c.code.split('\n')[0].slice(0, 32))}">${highlightCodeHtml(c.code, false)}</pre>
      </div>`;
    }).join('');

    pages.push({
      id,
      group: 'code_ide_docs',
      category: 'light_ide_notebook',
      lang: 'en',
      viewport: { width: w, height: h },
      description: `Light IDE/notebook (${th.name}) with prose intro, multiple code cells, and closing summary`,
      html: `<!doctype html><html><head><meta charset="utf-8"><style>
        * { box-sizing: border-box; margin: 0; padding: 0; }
        body { width: ${w}px; height: ${h}px; background: ${th.bg}; color: ${th.fg}; font-family: -apple-system, BlinkMacSystemFont, "Helvetica Neue", sans-serif; padding: 20px; overflow: hidden; display: flex; flex-direction: column; }
        .win { flex: 1; background: ${th.win}; border: 1px solid ${th.border}; border-radius: 10px; display: flex; flex-direction: column; overflow: hidden; }
        .topbar { background: ${th.bar}; padding: 10px 18px; border-bottom: 1px solid ${th.border}; display: flex; justify-content: space-between; font-size: 13px; color: ${th.muted}; }
        .content { flex: 1; padding: 22px 28px; display: flex; flex-direction: column; gap: 14px; }
        h1 { font-size: 22px; color: ${th.fg}; }
        p { font-size: 14.5px; line-height: 1.62; color: ${th.fg}; }
        .cell-title { font-size: 13.5px; font-weight: 700; color: ${th.accent}; margin-bottom: 5px; }
        pre.codebox { background: ${th.codeBg}; border: 1px solid ${th.border}; border-radius: 6px; padding: 12px 15px; font-family: Menlo, "SF Mono", Monaco, monospace; font-size: 13.5px; line-height: 1.58; white-space: pre; overflow: hidden; }
        .statusbar { background: ${th.statusBg}; color: ${th.statusFg}; font-size: 12px; padding: 6px 18px; display: flex; justify-content: space-between; }
      </style></head><body><div class="win">
        <div class="topbar" data-gt-id="hdr1" data-gt-label="header" data-gt-order="-1" data-gt-anchor="${escHtml(it.file)}">
          <span>${escHtml(it.file)}</span><span>${escHtml(it.langTag)}</span>
        </div>
        <div class="content">
          <h1 data-gt-id="t1" data-gt-label="title" data-gt-order="0" data-gt-anchor="${escHtml(it.introTitle)}">${escHtml(it.introTitle)}</h1>
          <p data-gt-id="p1" data-gt-label="text" data-gt-order="1" data-gt-anchor="${escHtml(it.introText.slice(0, 32))}">${escHtml(it.introText)}</p>
          ${cellsOrderedHtml}
          <p data-gt-id="p2" data-gt-label="text" data-gt-order="${cellOrd}" data-gt-anchor="${escHtml(it.outroText.slice(0, 32))}">${escHtml(it.outroText)}</p>
        </div>
        <div class="statusbar" data-gt-id="ftr1" data-gt-label="footer" data-gt-order="-1" data-gt-anchor="${escHtml(it.statusLeft)}">
          <span>${escHtml(it.statusLeft)}</span><span>${escHtml(it.statusRight)}</span>
        </div>
      </div></body></html>`,
    });
  }

  // 1c. 12 2-Column Technical Docs with SHORT 1-4 line code snippets (tr-019..tr-030)
  for (let i = 0; i < TWO_COL_CODE_DOCS.length; i++) {
    const d = TWO_COL_CODE_DOCS[i];
    const th = d.dark ? DARK_THEMES[(i + 2) % DARK_THEMES.length] : LIGHT_THEMES[(i + 1) % LIGHT_THEMES.length];
    const w = 1220;
    const h = d.tblCap ? 1420 : 1220;
    const id = `tr-${pad3(seq++)}`;
    const fontFamily = d.lang === 'zh'
      ? '"PingFang SC", "Helvetica Neue", sans-serif'
      : '-apple-system, BlinkMacSystemFont, "Helvetica Neue", Arial, sans-serif';
    const tblHtml = d.tblCap ? `
      <div class="cap" data-gt-id="tcap1" data-gt-label="caption" data-gt-order="17" data-gt-anchor="${escHtml(d.tblCap)}">${escHtml(d.tblCap)}</div>
      <table data-gt-id="tbl1" data-gt-label="table" data-gt-order="18" data-gt-anchor="${escHtml(d.tblRows[0][0])}">
        <thead><tr>${d.tblHeaders.map((x) => `<th>${escHtml(x)}</th>`).join('')}</tr></thead>
        <tbody>${d.tblRows.map((r) => `<tr>${r.map((c) => `<td>${escHtml(c)}</td>`).join('')}</tr>`).join('')}</tbody>
      </table>` : '';

    pages.push({
      id,
      group: 'code_ide_docs',
      category: d.dark ? 'dark_2col_short_code' : 'light_2col_short_code',
      lang: d.lang,
      viewport: { width: w, height: h },
      description: `${d.dark ? 'Dark' : 'Light'} 2-column tech docs with 6 short 1-4 line code snippets`,
      html: `<!doctype html><html><head><meta charset="utf-8"><style>
        * { box-sizing: border-box; margin: 0; padding: 0; }
        body { width: ${w}px; height: ${h}px; background: ${th.win}; color: ${th.fg}; font-family: ${fontFamily}; padding: 34px 46px; overflow: hidden; display: flex; flex-direction: column; }
        .hdr { display: flex; justify-content: space-between; font-size: 12px; color: ${th.muted}; border-bottom: 1px solid ${th.border}; padding-bottom: 7px; margin-bottom: 16px; }
        h1 { font-size: 23px; margin-bottom: 16px; color: ${th.fg}; }
        .cols2 { display: grid; grid-template-columns: 1fr 1fr; gap: 32px; margin-bottom: 16px; align-items: start; }
        .col h2 { font-size: 15.5px; color: ${th.accent}; margin: 4px 0 8px; }
        .col p { font-size: 13.8px; line-height: 1.58; margin-bottom: 10px; color: ${th.fg}; }
        pre { background: ${th.codeBg}; border: 1px solid ${th.border}; border-radius: 6px; padding: 10px 13px; font-family: Menlo, "SF Mono", Monaco, monospace; font-size: 12.6px; line-height: 1.55; margin-bottom: 13px; white-space: pre-wrap; word-break: break-all; }
        .cap { font-size: 13px; font-weight: 700; color: ${th.accent}; margin-bottom: 6px; }
        table { width: 100%; border-collapse: collapse; font-size: 13.2px; margin-bottom: 12px; }
        th { background: ${th.bar}; color: ${th.fg}; padding: 7px 10px; text-align: left; border: 1px solid ${th.border}; }
        td { padding: 7px 10px; border: 1px solid ${th.border}; background: ${th.side}; }
        .ftr { margin-top: auto; padding-top: 8px; border-top: 1px solid ${th.border}; display: flex; justify-content: space-between; font-size: 12px; color: ${th.muted}; }
      </style></head><body>
        <div class="hdr" data-gt-id="hdr1" data-gt-label="header" data-gt-order="-1" data-gt-anchor="${escHtml(d.hdrL)}">
          <span>${escHtml(d.hdrL)}</span><span>${escHtml(d.hdrR)}</span>
        </div>
        <h1 data-gt-id="t1" data-gt-label="title" data-gt-order="0" data-gt-anchor="${escHtml(d.title)}">${escHtml(d.title)}</h1>
        <div class="cols2">
          <div class="col">
            <h2 data-gt-id="lh1" data-gt-label="title" data-gt-order="1" data-gt-anchor="${escHtml(d.lH1)}">${escHtml(d.lH1)}</h2>
            <p data-gt-id="lp1" data-gt-label="text" data-gt-order="2" data-gt-anchor="${escHtml(d.lP1.slice(0, 28))}">${escHtml(d.lP1)}</p>
            <pre data-gt-id="lc1" data-gt-label="code" data-gt-order="3" data-gt-anchor="${escHtml(d.lC1.split('\n')[0].slice(0, 28))}">${highlightCodeHtml(d.lC1, d.dark)}</pre>
            <p data-gt-id="lp2" data-gt-label="text" data-gt-order="4" data-gt-anchor="${escHtml(d.lP2.slice(0, 28))}">${escHtml(d.lP2)}</p>
            <pre data-gt-id="lc2" data-gt-label="code" data-gt-order="5" data-gt-anchor="${escHtml(d.lC2.split('\n')[0].slice(0, 28))}">${highlightCodeHtml(d.lC2, d.dark)}</pre>
            <h2 data-gt-id="lh2" data-gt-label="title" data-gt-order="6" data-gt-anchor="${escHtml(d.lH2)}">${escHtml(d.lH2)}</h2>
            <p data-gt-id="lp3" data-gt-label="text" data-gt-order="7" data-gt-anchor="${escHtml(d.lP3.slice(0, 28))}">${escHtml(d.lP3)}</p>
            <pre data-gt-id="lc3" data-gt-label="code" data-gt-order="8" data-gt-anchor="${escHtml(d.lC3.split('\n')[0].slice(0, 28))}">${highlightCodeHtml(d.lC3, d.dark)}</pre>
          </div>
          <div class="col">
            <h2 data-gt-id="rh1" data-gt-label="title" data-gt-order="9" data-gt-anchor="${escHtml(d.rH1)}">${escHtml(d.rH1)}</h2>
            <p data-gt-id="rp1" data-gt-label="text" data-gt-order="10" data-gt-anchor="${escHtml(d.rP1.slice(0, 28))}">${escHtml(d.rP1)}</p>
            <pre data-gt-id="rc1" data-gt-label="code" data-gt-order="11" data-gt-anchor="${escHtml(d.rC1.split('\n')[0].slice(0, 28))}">${highlightCodeHtml(d.rC1, d.dark)}</pre>
            <p data-gt-id="rp2" data-gt-label="text" data-gt-order="12" data-gt-anchor="${escHtml(d.rP2.slice(0, 28))}">${escHtml(d.rP2)}</p>
            <pre data-gt-id="rc2" data-gt-label="code" data-gt-order="13" data-gt-anchor="${escHtml(d.rC2.split('\n')[0].slice(0, 28))}">${highlightCodeHtml(d.rC2, d.dark)}</pre>
            <h2 data-gt-id="rh2" data-gt-label="title" data-gt-order="14" data-gt-anchor="${escHtml(d.rH2)}">${escHtml(d.rH2)}</h2>
            <p data-gt-id="rp3" data-gt-label="text" data-gt-order="15" data-gt-anchor="${escHtml(d.rP3.slice(0, 28))}">${escHtml(d.rP3)}</p>
            <pre data-gt-id="rc3" data-gt-label="code" data-gt-order="16" data-gt-anchor="${escHtml(d.rC3.split('\n')[0].slice(0, 28))}">${highlightCodeHtml(d.rC3, d.dark)}</pre>
          </div>
        </div>
        ${tblHtml}
        <div class="ftr" data-gt-id="ftr1" data-gt-label="footer" data-gt-order="-1" data-gt-anchor="${escHtml(d.ftrL)}">
          <span>${escHtml(d.ftrL)}</span><span>${escHtml(d.ftrR)}</span>
        </div>
      </body></html>`,
    });
  }

  // 1d. 10 Terminal CLI / API / Config Cookbook pages (tr-031..tr-040)
  for (let i = 0; i < TERMINAL_COOKBOOK_ITEMS.length; i++) {
    const it = TERMINAL_COOKBOOK_ITEMS[i];
    const th = it.dark ? DARK_THEMES[(i + 4) % DARK_THEMES.length] : LIGHT_THEMES[(i + 2) % LIGHT_THEMES.length];
    const w = 1180;
    const h = it.tblCap ? 1320 : 1080;
    const id = `tr-${pad3(seq++)}`;
    const fontFamily = it.lang === 'zh'
      ? '"PingFang SC", "Helvetica Neue", sans-serif'
      : '-apple-system, BlinkMacSystemFont, "Helvetica Neue", Arial, sans-serif';
    const tblHtml = it.tblCap ? `
      <div class="cap" data-gt-id="tcap1" data-gt-label="caption" data-gt-order="8" data-gt-anchor="${escHtml(it.tblCap)}">${escHtml(it.tblCap)}</div>
      <table data-gt-id="tbl1" data-gt-label="table" data-gt-order="9" data-gt-anchor="${escHtml(it.tblRows[0][0])}">
        <thead><tr>${it.tblHeaders.map((x) => `<th>${escHtml(x)}</th>`).join('')}</tr></thead>
        <tbody>${it.tblRows.map((r) => `<tr>${r.map((c) => `<td>${escHtml(c)}</td>`).join('')}</tr>`).join('')}</tbody>
      </table>` : '';

    pages.push({
      id,
      group: 'code_ide_docs',
      category: it.dark ? 'dark_terminal_cookbook' : 'light_terminal_cookbook',
      lang: it.lang,
      viewport: { width: w, height: h },
      description: `${it.dark ? 'Dark' : 'Light'} terminal CLI & short code cookbook (${it.lang})`,
      html: `<!doctype html><html><head><meta charset="utf-8"><style>
        * { box-sizing: border-box; margin: 0; padding: 0; }
        body { width: ${w}px; height: ${h}px; background: ${th.win}; color: ${th.fg}; font-family: ${fontFamily}; padding: 34px 48px; overflow: hidden; display: flex; flex-direction: column; }
        .hdr { display: flex; justify-content: space-between; font-size: 12.5px; color: ${th.muted}; border-bottom: 1px solid ${th.border}; padding-bottom: 7px; margin-bottom: 18px; }
        h1 { font-size: 24px; color: ${th.fg}; margin-bottom: 14px; }
        p { font-size: 14.8px; line-height: 1.62; color: ${th.fg}; margin-bottom: 12px; }
        pre { background: ${th.termBg}; border: 1px solid ${th.border}; border-radius: 7px; padding: 12px 16px; font-family: Menlo, "SF Mono", Monaco, monospace; font-size: 13.5px; line-height: 1.6; margin-bottom: 16px; white-space: pre-wrap; word-break: break-all; }
        .cap { font-size: 13.5px; font-weight: 700; color: ${th.accent}; margin-bottom: 6px; }
        table { width: 100%; border-collapse: collapse; font-size: 13.8px; margin-bottom: 14px; }
        th { background: ${th.bar}; color: ${th.fg}; padding: 8px 11px; text-align: left; border: 1px solid ${th.border}; }
        td { padding: 8px 11px; border: 1px solid ${th.border}; background: ${th.side}; }
        .ftr { margin-top: auto; padding-top: 8px; border-top: 1px solid ${th.border}; display: flex; justify-content: space-between; font-size: 12px; color: ${th.muted}; }
      </style></head><body>
        <div class="hdr" data-gt-id="hdr1" data-gt-label="header" data-gt-order="-1" data-gt-anchor="${escHtml(it.hdrL)}">
          <span>${escHtml(it.hdrL)}</span><span>${escHtml(it.hdrR)}</span>
        </div>
        <h1 data-gt-id="t1" data-gt-label="title" data-gt-order="0" data-gt-anchor="${escHtml(it.title)}">${escHtml(it.title)}</h1>
        <p data-gt-id="p1" data-gt-label="text" data-gt-order="1" data-gt-anchor="${escHtml(it.p1.slice(0, 32))}">${escHtml(it.p1)}</p>
        <pre data-gt-id="c1" data-gt-label="code" data-gt-order="2" data-gt-anchor="${escHtml(it.c1.split('\n')[0].slice(0, 32))}">${highlightCodeHtml(it.c1, it.dark)}</pre>
        <p data-gt-id="p2" data-gt-label="text" data-gt-order="3" data-gt-anchor="${escHtml(it.p2.slice(0, 32))}">${escHtml(it.p2)}</p>
        <pre data-gt-id="c2" data-gt-label="code" data-gt-order="4" data-gt-anchor="${escHtml(it.c2.split('\n')[0].slice(0, 32))}">${highlightCodeHtml(it.c2, it.dark)}</pre>
        <pre data-gt-id="c3" data-gt-label="code" data-gt-order="5" data-gt-anchor="${escHtml(it.c3.split('\n')[0].slice(0, 32))}">${highlightCodeHtml(it.c3, it.dark)}</pre>
        <p data-gt-id="p3" data-gt-label="text" data-gt-order="6" data-gt-anchor="${escHtml(it.p3.slice(0, 32))}">${escHtml(it.p3)}</p>
        <pre data-gt-id="c4" data-gt-label="code" data-gt-order="7" data-gt-anchor="${escHtml(it.c4.split('\n')[0].slice(0, 32))}">${highlightCodeHtml(it.c4, it.dark)}</pre>
        ${tblHtml}
        <div class="ftr" data-gt-id="ftr1" data-gt-label="footer" data-gt-order="-1" data-gt-anchor="${escHtml(it.ftrL)}">
          <span>${escHtml(it.ftrL)}</span><span>${escHtml(it.ftrR)}</span>
        </div>
      </body></html>`,
    });
  }

  return pages;
}

// ─── GROUP 2: 25 Pages — .katex / HTML Display Math + 2-Col / 3-Col Academic Papers ───

const MATH_TOPICS = [
  {
    lang: 'en', cols: 2, tilt: 0, journal: 'Journal of Fluid Mechanics & Boundary Analysis · Vol. 44', section: 'Sec. 2: Viscous Layers', pageNum: '214',
    title: 'Asymptotic Matching for Laminar Boundary Layers Over Curved Foils',
    h1: '1. Momentum Conservation', h2: '2. Similarity Transform',
    p1: 'Consider incompressible steady flow past a slender airfoil of chord length L with kinematic viscosity ν. Retaining leading-order viscous terms yields the Prandtl momentum balance:',
    p2: 'Introducing the stream function ψ(x, y) automatically satisfies mass continuity while collapsing the two-dimensional PDE into an ordinary boundary value problem:',
    p3: 'Under Blasius scaling η = y · (U∞ / νx)¹/², the normalized skin friction coefficient decays proportionally to Re_x^(−1/2) along the smooth foil:',
    p4: 'Near mild adverse pressure gradients, wall shear approaches separation when the Pohlhausen shape parameter drops below its critical threshold:',
    p5: 'Integrating displacement thickness along the suction surface gives the total momentum deficit needed to predict wake drag accurately:',
    p6: 'Experimental wind-tunnel profiles confirm agreement within 1.4% up to transition onset at Re_x = 4.8 × 10⁵.',
    f1: `u <span class="frac"><span class="num">&part;u</span><span class="den">&part;x</span></span> + v <span class="frac"><span class="num">&part;u</span><span class="den">&part;y</span></span> = &minus;<span class="frac"><span class="num">1</span><span class="den">&rho;</span></span> <span class="frac"><span class="num">dp</span><span class="den">dx</span></span> + &nu; <span class="frac"><span class="num">&part;&sup2;u</span><span class="den">&part;y&sup2;</span></span>`,
    f2: `2 f'''(&eta;) + f(&eta;) f''(&eta;) = 0, &nbsp; f(0) = f'(0) = 0`,
    f3: `C<sub>f</sub>(x) = <span class="frac"><span class="num">0.664</span><span class="den"><span class="katex-sqrt"><span class="rad">&radic;</span><span class="sqrt-body">Re<sub>x</sub></span></span></span></span>`,
    f4: `&theta;(x) = <span class="bigop">&int;</span><sub>0</sub><sup>&infin;</sup> <span class="frac"><span class="num">u(x, y)</span><span class="den">U<sub>&infin;</sub></span></span> (1 &minus; <span class="frac"><span class="num">u(x, y)</span><span class="den">U<sub>&infin;</sub></span></span>) dy`,
    f5: `&tau;<sub>w</sub> = &mu; <span class="frac"><span class="num">&part;u</span><span class="den">&part;y</span></span><big>|</big><sub>y=0</sub> = &rho; U<sub>&infin;</sub>&sup2; <span class="frac"><span class="num">d&theta;</span><span class="den">dx</span></span>`,
  },
  {
    lang: 'en', cols: 2, tilt: 1.8, journal: 'Transactions on Navigation & State Estimation · Vol. 18', section: 'Kalman Recursion', pageNum: '89',
    title: 'Square-Root Covariance Updates for Inertial Sensor Fusion',
    h1: '1. Prior Prediction Step', h2: '2. Innovation & Gain Update',
    p1: 'An autonomous maritime glider estimates position and velocity from noisy IMU accelerations and periodic acoustic range pings. Prior state propagation follows linear transition F_k:',
    p2: 'When observation noise covariance R_k spans six orders of magnitude, forming Joseph-form covariance updates preserves positive definiteness under finite precision:',
    p3: 'The optimal Kalman gain balances innovation covariance S_k against cross-covariance P_{k|k-1} H_k^T:',
    p4: 'Posterior error covariance contracts strictly along observable subspaces whenever measurement rank is full:',
    p5: 'Cholesky QR downdating updates the triangular factor directly without ever squaring the condition number of the state matrix:',
    p6: 'Sea-trial logs over 36 hours show drift bounded under 0.9 meters per nautical mile after acoustic range lock.',
    f1: `x&#770;<sub>k|k&minus;1</sub> = F<sub>k</sub> x&#770;<sub>k&minus;1|k&minus;1</sub> + B<sub>k</sub> u<sub>k</sub>`,
    f2: `P<sub>k|k&minus;1</sub> = F<sub>k</sub> P<sub>k&minus;1|k&minus;1</sub> F<sub>k</sub><sup>T</sup> + Q<sub>k</sub>`,
    f3: `K<sub>k</sub> = P<sub>k|k&minus;1</sub> H<sub>k</sub><sup>T</sup> (H<sub>k</sub> P<sub>k|k&minus;1</sub> H<sub>k</sub><sup>T</sup> + R<sub>k</sub>)<sup>&minus;1</sup>`,
    f4: `P<sub>k|k</sub> = (I &minus; K<sub>k</sub> H<sub>k</sub>) P<sub>k|k&minus;1</sub> (I &minus; K<sub>k</sub> H<sub>k</sub>)<sup>T</sup> + K<sub>k</sub> R<sub>k</sub> K<sub>k</sub><sup>T</sup>`,
    f5: `S<sub>k</sub> = <span class="mat-wrap"><span class="brk-l"></span><span class="mat-grid" style="grid-template-columns:1fr 1fr"><span>&sigma;<sub>r</sub>&sup2;</span><span>&rho;&sigma;<sub>r</sub>&sigma;<sub>b</sub></span><span>&rho;&sigma;<sub>r</sub>&sigma;<sub>b</sub></span><span>&sigma;<sub>b</sub>&sup2;</span></span><span class="brk-r"></span></span>`,
  },
  {
    lang: 'en', cols: 3, tilt: 0, journal: 'Applied Electromagnetics Letters · Issue 11', section: 'Waveguide Modes', pageNum: '402',
    title: 'Dispersion Relations in Dielectric-Filled Rectangular Waveguides',
    h1: '1. Curl Equations', h2: '2. Cutoff Frequency', h3: '3. Group Velocity',
    p1: 'Time-harmonic fields inside a lossless rectangular conduit satisfy source-free Maxwell curl relations with angular frequency ω:',
    p2: 'Eliminating the magnetic field produces the vector Helmholtz equation over cross-section dimensions a × b:',
    p3: 'Imposing vanishing tangential electric field along metallic walls discretizes transverse wavenumbers into integer indices (m, n):',
    p4: 'Propagation occurs strictly above the fundamental TE_10 cutoff frequency f_c:',
    p5: 'Energy transport slows dramatically near cutoff as the phase velocity diverges above c/√ε_r:',
    p6: 'Measured S21 transmission curves across X-band copper guides match analytical group delay within 0.03 ns.',
    f1: `&nabla; &times; <span class="vec">E</span> = &minus;j&omega;&mu; <span class="vec">H</span>, &nbsp; &nabla; &times; <span class="vec">H</span> = j&omega;&epsilon; <span class="vec">E</span>`,
    f2: `k<sub>c,mn</sub>&sup2; = (<span class="frac"><span class="num">m&pi;</span><span class="den">a</span></span>)&sup2; + (<span class="frac"><span class="num">n&pi;</span><span class="den">b</span></span>)&sup2;`,
    f3: `f<sub>c</sub> = <span class="frac"><span class="num">c</span><span class="den">2<span class="katex-sqrt"><span class="rad">&radic;</span><span class="sqrt-body">&epsilon;<sub>r</sub></span></span></span></span> <span class="katex-sqrt"><span class="rad">&radic;</span><span class="sqrt-body">(<span class="frac"><span class="num">m</span><span class="den">a</span></span>)&sup2; + (<span class="frac"><span class="num">n</span><span class="den">b</span></span>)&sup2;</span></span>`,
    f4: `v<sub>g</sub> = c <span class="katex-sqrt"><span class="rad">&radic;</span><span class="sqrt-body">1 &minus; (f<sub>c</sub> / f)&sup2;</span></span>`,
  },
  {
    lang: 'en', cols: 2, tilt: -1.6, journal: 'Quarterly Review of Quantitative Finance · Vol. 22', section: 'Option Pricing PDE', pageNum: '131',
    title: 'Crank-Nicolson Stability for European Barrier Contracts',
    h1: '1. Risk-Neutral PDE', h2: '2. Discrete Theta Scheme',
    p1: 'Under geometric Brownian motion with volatility σ and risk-free rate r, arbitrage-free option value V(S, t) satisfies the backward parabolic equation:',
    p2: 'Applying logarithmic spot coordinates x = ln(S/K) transforms variable coefficients into constant diffusion and drift terms:',
    p3: 'Boundary payoffs enforce piecewise continuity at maturity T and zero value beyond knock-out barrier H:',
    p4: 'Crank-Nicolson averaging achieves second-order accuracy in both spatial grid Δx and time step Δt while remaining unconditionally stable:',
    p5: 'The cumulative normal delta hedge ratio depends on standardized moneyness d₁:',
    p6: 'Grid refinement from 200 to 1,600 nodes confirms quadratic error convergence below 0.0004 basis points.',
    f1: `<span class="frac"><span class="num">&part;V</span><span class="den">&part;t</span></span> + <span class="frac"><span class="num">1</span><span class="den">2</span></span> &sigma;&sup2; S&sup2; <span class="frac"><span class="num">&part;&sup2;V</span><span class="den">&part;S&sup2;</span></span> + r S <span class="frac"><span class="num">&part;V</span><span class="den">&part;S</span></span> &minus; r V = 0`,
    f2: `V(S, T) = <span class="cases-wrap"><span class="brace">{</span><span class="cases-rows"><span>max(S &minus; K, 0), &nbsp; S &lt; H</span><span>0, &nbsp; S &ge; H</span></span></span>`,
    f3: `d<sub>1</sub> = <span class="frac"><span class="num">ln(S / K) + (r + &sigma;&sup2;/2) &tau;</span><span class="den">&sigma; <span class="katex-sqrt"><span class="rad">&radic;</span><span class="sqrt-body">&tau;</span></span></span></span>`,
    f4: `(I &minus; <span class="frac"><span class="num">&Delta;t</span><span class="den">2</span></span> A) v<sup>n</sup> = (I + <span class="frac"><span class="num">&Delta;t</span><span class="den">2</span></span> A) v<sup>n+1</sup>`,
    f5: `&Gamma;(S, t) = <span class="frac"><span class="num">&phi;(d<sub>1</sub>)</span><span class="den">S &sigma; <span class="katex-sqrt"><span class="rad">&radic;</span><span class="sqrt-body">&tau;</span></span></span></span>`,
  },
  {
    lang: 'zh', cols: 2, tilt: 0, journal: '计算力学与结构工程学报 · 第38卷 第2期', section: '梁弯曲理论', pageNum: '56',
    title: '变截面悬臂梁在分布荷载下的挠度微分求解',
    h1: '一、欧拉-伯努利控制方程', h2: '二、能量变分与模态正交',
    p1: '设长度为 L 的弹性悬臂梁抗弯刚度为 EI(x)，在横向连续荷载 q(x) 作用下，微小变形阶段的挠度曲线 w(x) 满足四阶微分方程：',
    p2: '利用固定端零位移与零转角边界条件，结合自由端弯矩与剪力为零的约束，可由弯矩积分求得截面转角：',
    p3: '对于均布荷载 q₀ 与常刚度截面，自由端最大竖向挠度与梁长的四次方成正比：',
    p4: '引入瑞利商估计基频时，任意满足几何边界条件的试函数均可给出第一阶固有频率的上界：',
    p5: '采用六节点高阶有限元离散验证，数值解与解析基频相对误差小于 0.18%。',
    p6: '该方法可直接推广至风力机叶片塔筒的屈曲稳定性快速校核。',
    f1: `<span class="frac"><span class="num">d&sup2;</span><span class="den">dx&sup2;</span></span> (E I(x) <span class="frac"><span class="num">d&sup2;w</span><span class="den">dx&sup2;</span></span>) = q(x)`,
    f2: `w<sub><span class="rm">max</span></sub> = <span class="frac"><span class="num">q<sub>0</sub> L<sup>4</sup></span><span class="den">8 E I</span></span>`,
    f3: `&omega;<sub>1</sub>&sup2; &le; <span class="frac"><span class="num"><span class="bigop">&int;</span><sub>0</sub><sup>L</sup> E I (w''(x))&sup2; dx</span><span class="den"><span class="bigop">&int;</span><sub>0</sub><sup>L</sup> &rho; A (w(x))&sup2; dx</span></span>`,
    f4: `M(x) = &minus;E I <span class="frac"><span class="num">d&sup2;w</span><span class="den">dx&sup2;</span></span> = <span class="bigop">&int;</span><sub>x</sub><sup>L</sup> q(&xi;)(&xi; &minus; x) d&xi;`,
    f5: `&Pi;[w] = <span class="frac"><span class="num">1</span><span class="den">2</span></span> <span class="bigop">&int;</span><sub>0</sub><sup>L</sup> E I (w'')&sup2; dx &minus; <span class="bigop">&int;</span><sub>0</sub><sup>L</sup> q w dx`,
  },
  {
    lang: 'en', cols: 2, tilt: 0, journal: 'SIAM Notes on Spectral Graph Theory · Vol. 7', section: 'Cheeger Bounds', pageNum: '311',
    title: 'Normalized Laplacian Eigengaps and Community Conductance',
    h1: '1. Symmetric Normalized Operator', h2: '2. Cheeger Inequality',
    p1: 'Given an undirected weighted graph G = (V, E, W) with diagonal degree matrix D, the normalized Laplacian L_sym maps vertex signals into [0, 2]:',
    p2: 'The quadratic form measures smoothness of any real-valued embedding f across weighted edges:',
    p3: 'Conductance φ(S) quantifies bottleneck quality of a vertex subset S relative to total edge volume vol(S):',
    p4: 'The second smallest eigenvalue λ₂ sandwiches global graph conductance tightly from both sides:',
    p5: 'Sweep cuts along the Fiedler eigenvector partition sparse social networks in near-linear time:',
    p6: 'Empirical tests on planar road meshes verify cut conductance stays within 1.2x of the spectral lower bound.',
    f1: `L<sub><span class="rm">sym</span></sub> = I &minus; D<sup>&minus;1/2</sup> W D<sup>&minus;1/2</sup>`,
    f2: `f<sup>T</sup> L<sub><span class="rm">sym</span></sub> f = <span class="frac"><span class="num">1</span><span class="den">2</span></span> <span class="bigop">&sum;</span><sub>i,j</sub> w<sub>ij</sub> (<span class="frac"><span class="num">f<sub>i</sub></span><span class="den"><span class="katex-sqrt"><span class="rad">&radic;</span><span class="sqrt-body">d<sub>i</sub></span></span></span></span> &minus; <span class="frac"><span class="num">f<sub>j</sub></span><span class="den"><span class="katex-sqrt"><span class="rad">&radic;</span><span class="sqrt-body">d<sub>j</sub></span></span></span></span>)&sup2;`,
    f3: `&phi;(S) = <span class="frac"><span class="num"><span class="rm">cut</span>(S, S&#772;)</span><span class="den"><span class="rm">min</span>(<span class="rm">vol</span>(S), <span class="rm">vol</span>(S&#772;))</span></span>`,
    f4: `<span class="frac"><span class="num">&lambda;<sub>2</sub></span><span class="den">2</span></span> &le; h<sub>G</sub> &le; <span class="katex-sqrt"><span class="rad">&radic;</span><span class="sqrt-body">2 &lambda;<sub>2</sub></span></span>`,
    f5: `&lambda;<sub>2</sub> = <span class="lim-box"><span class="lim-top">min</span><span class="lim-sub">f &perp; D<sup>1/2</sup>1</span></span> <span class="frac"><span class="num">f<sup>T</sup> L<sub><span class="rm">sym</span></sub> f</span><span class="den">f<sup>T</sup> f</span></span>`,
  },
  {
    lang: 'en', cols: 3, tilt: 2.1, journal: 'Journal of Orbital Mechanics · Vol. 29', section: 'Hohmann Transfers', pageNum: '74',
    title: 'Bi-Elliptic Versus Two-Impulse Coplanar Orbit Transfers',
    h1: '1. Vis-Viva Conservation', h2: '2. Impulse Budget', h3: '3. Crossover Ratio',
    p1: 'Specific mechanical energy of a Keplerian orbit depends solely on gravitational parameter μ and semi-major axis a:',
    p2: 'Transitioning between circular radii r₁ and r₂ requires tangential burns at perigee and apogee:',
    p3: 'For large radius ratios exceeding 11.94, a three-burn bi-elliptic path saves propellant despite longer flight time:',
    p4: 'Transfer duration equals half the orbital period of the intermediate transfer ellipse:',
    p5: 'Mission planners trade delta-v savings against radiation belt exposure when selecting apogee altitude.',
    p6: 'Telemetry from lunar transfer stages validates impulse budgets within 0.4 m/s.',
    f1: `v&sup2; = &mu; (<span class="frac"><span class="num">2</span><span class="den">r</span></span> &minus; <span class="frac"><span class="num">1</span><span class="den">a</span></span>)`,
    f2: `&Delta;v<sub>1</sub> = <span class="katex-sqrt"><span class="rad">&radic;</span><span class="sqrt-body"><span class="frac"><span class="num">&mu;</span><span class="den">r<sub>1</sub></span></span></span></span> (<span class="katex-sqrt"><span class="rad">&radic;</span><span class="sqrt-body"><span class="frac"><span class="num">2 r<sub>2</sub></span><span class="den">r<sub>1</sub> + r<sub>2</sub></span></span></span></span> &minus; 1)`,
    f3: `t<sub>H</sub> = &pi; <span class="katex-sqrt"><span class="rad">&radic;</span><span class="sqrt-body"><span class="frac"><span class="num">(r<sub>1</sub> + r<sub>2</sub>)&sup3;</span><span class="den">8 &mu;</span></span></span></span>`,
    f4: `&Delta;v<sub><span class="rm">tot</span></sub> = |&Delta;v<sub>1</sub>| + |&Delta;v<sub>2</sub>| + |&Delta;v<sub>3</sub>|`,
  },
  {
    lang: 'en', cols: 2, tilt: 0, journal: 'IEEE Robotics & Kinematics Archive · Vol. 15', section: 'Manipulator Dynamics', pageNum: '198',
    title: 'Euler-Lagrange Equations for Articulated Six-DOF Arms',
    h1: '1. Kinetic & Potential Lagrangian', h2: '2. Coriolis Factorization',
    p1: 'For joint coordinates q ∈ ℝⁿ and symmetric positive-definite inertia matrix M(q), the mechanical Lagrangian equals kinetic minus gravitational potential energy:',
    p2: 'Differentiating along generalized trajectories yields the standard manipulator equation of motion:',
    p3: 'Christoffel symbols of the first kind define the Coriolis matrix C(q, q̇) so that Ṁ - 2C remains skew-symmetric:',
    p4: 'Passivity-based PD+gravity compensation guarantees global asymptotic regulation without inverting joint inertia:',
    p5: 'Forward kinematic end-effector velocity maps through the geometric Jacobian J(q):',
    p6: 'Real-time inverse dynamics executes at 2 kHz on embedded ARM microcontrollers using recursive Newton-Euler sweeps.',
    f1: `<span class="rm">&Lscr;</span>(q, q&#775;) = <span class="frac"><span class="num">1</span><span class="den">2</span></span> q&#775;<sup>T</sup> M(q) q&#775; &minus; U(q)`,
    f2: `M(q) q&#776; + C(q, q&#775;) q&#775; + g(q) = &tau;`,
    f3: `c<sub>ijk</sub> = <span class="frac"><span class="num">1</span><span class="den">2</span></span> (<span class="frac"><span class="num">&part;M<sub>kj</sub></span><span class="den">&part;q<sub>i</sub></span></span> + <span class="frac"><span class="num">&part;M<sub>ki</sub></span><span class="den">&part;q<sub>j</sub></span></span> &minus; <span class="frac"><span class="num">&part;M<sub>ij</sub></span><span class="den">&part;q<sub>k</sub></span></span>)`,
    f4: `&tau; = K<sub>p</sub> (q<sub>d</sub> &minus; q) &minus; K<sub>d</sub> q&#775; + g(q)`,
    f5: `v<sub><span class="rm">ee</span></sub> = J(q) q&#775;, &nbsp; &tau;<sub><span class="rm">ext</span></sub> = J(q)<sup>T</sup> f<sub><span class="rm">ext</span></sub>`,
  },
  {
    lang: 'ja', cols: 2, tilt: 0, journal: '応用統計数理研究報告 · 第19巻', section: 'ベイズ階層モデル', pageNum: '44',
    title: 'ディリクレ・多項共役分布による地域需要予測の事後推定',
    h1: '1. 共役事前分布と事後更新', h2: '2. 予測分布の閉形式評価',
    p1: 'カテゴリ数 K の離散観測ベクトル n = (n₁, ..., n_K) に対し、事前パラメータ α のディリクレ分布を仮定すると事後分布は解析的に閉じた形となる：',
    p2: '正規化定数はガンマ関数の積と和の比として表され、周辺尤度を高速に計算できる：',
    p3: '次期観測がカテゴリ j に属する事後予測確率は疑似度数と観測度数の単純比率に一致する：',
    p4: 'ハイパーパラメータ α₀ の経験ベイズ推定では対数周辺尤度を固定点反復で最大化する：',
    p5: '全国 47 地区の電力負荷データに適用した結果、過学習を抑えつつ対数損失を 8.3% 改善した。',
    p6: '計算量はサンプル数に対して線形であり、日次バッチ処理は 1 秒未満で完了する。',
    f1: `p(&theta; | n, &alpha;) = <span class="frac"><span class="num">&Gamma;(<span class="bigop">&sum;</span><sub>k=1</sub><sup>K</sup> (&alpha;<sub>k</sub> + n<sub>k</sub>))</span><span class="den"><span class="bigop">&prod;</span><sub>k=1</sub><sup>K</sup> &Gamma;(&alpha;<sub>k</sub> + n<sub>k</sub>)</span></span> <span class="bigop">&prod;</span><sub>k=1</sub><sup>K</sup> &theta;<sub>k</sub><sup>&alpha;<sub>k</sub> + n<sub>k</sub> &minus; 1</sup>`,
    f2: `P(x<sub><span class="rm">new</span></sub> = j | n) = <span class="frac"><span class="num">&alpha;<sub>j</sub> + n<sub>j</sub></span><span class="den"><span class="bigop">&sum;</span><sub>k=1</sub><sup>K</sup> (&alpha;<sub>k</sub> + n<sub>k</sub>)</span></span>`,
    f3: `<span class="rm">Var</span>(&theta;<sub>j</sub> | n) = <span class="frac"><span class="num">&alpha;&#771;<sub>j</sub>(&alpha;&#771;<sub>0</sub> &minus; &alpha;&#771;<sub>j</sub>)</span><span class="den">&alpha;&#771;<sub>0</sub>&sup2;(&alpha;&#771;<sub>0</sub> + 1)</span></span>`,
    f4: `<span class="rm">KL</span>(q &Vert; p) = <span class="bigop">&int;</span> q(&theta;) ln <span class="frac"><span class="num">q(&theta;)</span><span class="den">p(&theta; | n)</span></span> d&theta;`,
    f5: `&alpha;<sub>0</sub><sup>(t+1)</sup> = &alpha;<sub>0</sub><sup>(t)</sup> <span class="frac"><span class="num"><span class="bigop">&sum;</span><sub>k</sub> [&psi;(n<sub>k</sub> + &alpha;<sub>k</sub>) &minus; &psi;(&alpha;<sub>k</sub>)]</span><span class="den">K [&psi;(N + &alpha;<sub>0</sub>) &minus; &psi;(&alpha;<sub>0</sub>)]</span></span>`,
  },
  {
    lang: 'en', cols: 2, tilt: 0, journal: 'Convex Optimization Quarterly · Vol. 11', section: 'Operator Splitting', pageNum: '267',
    title: 'Alternating Direction Method of Multipliers for Sparse Recovery',
    h1: '1. Augmented Lagrangian', h2: '2. Proximal Shrinkage',
    p1: 'Composite minimization separates smooth quadratic data fidelity f(x) from nonsmooth sparsity penalty g(z) via linear constraint Ax + Bz = c:',
    p2: 'Scaled dual variables u = y / ρ simplify the alternating primal and dual updates into compact residual form:',
    p3: 'For L1 regularization g(z) = λ‖z‖₁, the z-update evaluates elementwise soft thresholding in O(n) operations:',
    p4: 'Primal and dual residuals monitor convergence without computing expensive objective duality gaps:',
    p5: 'Adaptive penalty tuning balances primal and dual residual norms to accelerate ill-conditioned problems.',
    p6: 'Compressed MRI reconstructions converge to 10⁻⁴ relative error within 65 iterations.',
    f1: `L<sub>&rho;</sub>(x, z, y) = f(x) + g(z) + y<sup>T</sup>(Ax + Bz &minus; c) + <span class="frac"><span class="num">&rho;</span><span class="den">2</span></span> &Vert;Ax + Bz &minus; c&Vert;<sub>2</sub>&sup2;`,
    f2: `x<sup>k+1</sup> = <span class="lim-box"><span class="lim-top">argmin</span><span class="lim-sub">x</span></span> (f(x) + <span class="frac"><span class="num">&rho;</span><span class="den">2</span></span> &Vert;Ax + Bz<sup>k</sup> &minus; c + u<sup>k</sup>&Vert;<sub>2</sub>&sup2;)`,
    f3: `S<sub>&kappa;</sub>(v) = <span class="cases-wrap"><span class="brace">{</span><span class="cases-rows"><span>v &minus; &kappa;, &nbsp; v &gt; &kappa;</span><span>0, &nbsp; |v| &le; &kappa;</span><span>v + &kappa;, &nbsp; v &lt; &minus;&kappa;</span></span></span>`,
    f4: `u<sup>k+1</sup> = u<sup>k</sup> + A x<sup>k+1</sup> + B z<sup>k+1</sup> &minus; c`,
    f5: `r<sup>k</sup> = A x<sup>k</sup> + B z<sup>k</sup> &minus; c, &nbsp; s<sup>k</sup> = &rho; A<sup>T</sup> B (z<sup>k</sup> &minus; z<sup>k&minus;1</sup>)`,
  },
];

// Additional 15 diverse math topics (for total 25 math pages: 17 2-col + 8 3-col)
const MATH_EXTRA_TOPICS = [
  {
    lang: 'en', cols: 3, tilt: 0, journal: 'Communications in Thermodynamics · Vol. 6', section: 'Entropy Cycles', pageNum: '12',
    title: 'Finite-Time Endoreversible Heat Engine Efficiency Bounds',
    h1: '1. Curzon-Ahlborn Limit', h2: '2. Entropy Generation', h3: '3. Thermal Conductance',
    p1: 'Real power plants exchange heat across finite thermal resistances, trading reversible Carnot efficiency for non-zero power output:',
    p2: 'Maximizing mechanical power with respect to internal working-fluid temperatures yields the Curzon-Ahlborn efficiency:',
    p3: 'Total entropy production rate integrates heat fluxes across hot and cold reservoirs:',
    p4: 'Minimizing irreversibility for fixed net output W constrains reservoir heat conductance allocation:',
    p5: 'Measured combined-cycle gas turbine efficiencies cluster within 3% of the endoreversible prediction.',
    p6: 'This framework guides geothermal binary-cycle heat exchanger sizing.',
    f1: `&eta;<sub><span class="rm">CA</span></sub> = 1 &minus; <span class="katex-sqrt"><span class="rad">&radic;</span><span class="sqrt-body"><span class="frac"><span class="num">T<sub>C</sub></span><span class="den">T<sub>H</sub></span></span></span></span>`,
    f2: `&sigma;&#775;<sub><span class="rm">gen</span></sub> = <span class="frac"><span class="num">Q&#775;<sub>C</sub></span><span class="den">T<sub>C</sub></span></span> &minus; <span class="frac"><span class="num">Q&#775;<sub>H</sub></span><span class="den">T<sub>H</sub></span></span> &ge; 0`,
    f3: `P<sub><span class="rm">max</span></sub> = &kappa; (<span class="katex-sqrt"><span class="rad">&radic;</span><span class="sqrt-body">T<sub>H</sub></span></span> &minus; <span class="katex-sqrt"><span class="rad">&radic;</span><span class="sqrt-body">T<sub>C</sub></span></span>)&sup2;`,
    f4: `&Delta;S = <span class="bigop">&oint;</span> <span class="frac"><span class="num">&delta;Q<sub><span class="rm">rev</span></sub></span><span class="den">T</span></span> = 0`,
  },
  {
    lang: 'en', cols: 2, tilt: -2.0, journal: 'Information Theory Monographs · Vol. 17', section: 'Channel Capacity', pageNum: '145',
    title: 'Water-Filling Power Allocation Over Parallel Gaussian Channels',
    h1: '1. Mutual Information Sum', h2: '2. KKT Optimal Power',
    p1: 'In orthogonal frequency-division multiplexing across N independent subcarriers with noise variances σ_i², total spectral capacity maximizes sum mutual information:',
    p2: 'Forming the Lagrangian with total power budget P_tot yields complementary slackness conditions across active tones:',
    p3: 'Subcarriers with noise floor above water level ν receive zero transmission power:',
    p4: 'Bit-loading tables round continuous channel rates down to discrete QAM constellation sizes with gap factor Γ:',
    p5: 'Under fading coherence blocks, iterative water-filling converges in fewer than six bisection evaluations.',
    p6: 'Field measurements on 6 GHz links confirm 18% throughput gain over uniform flat power allocation.',
    f1: `C = <span class="bigop">&sum;</span><sub>i=1</sub><sup>N</sup> <span class="frac"><span class="num">1</span><span class="den">2</span></span> log<sub>2</sub> (1 + <span class="frac"><span class="num">P<sub>i</sub> |h<sub>i</sub>|&sup2;</span><span class="den">&sigma;<sub>i</sub>&sup2;</span></span>)`,
    f2: `P<sub>i</sub><sup>*</sup> = max(0, &nu; &minus; <span class="frac"><span class="num">&sigma;<sub>i</sub>&sup2;</span><span class="den">|h<sub>i</sub>|&sup2;</span></span>)`,
    f3: `<span class="bigop">&sum;</span><sub>i=1</sub><sup>N</sup> max(0, &nu; &minus; <span class="frac"><span class="num">&sigma;<sub>i</sub>&sup2;</span><span class="den">|h<sub>i</sub>|&sup2;</span></span>) = P<sub><span class="rm">tot</span></sub>`,
    f4: `R<sub>i</sub> = log<sub>2</sub> (1 + <span class="frac"><span class="num"><span class="rm">SNR</span><sub>i</sub></span><span class="den">&Gamma;</span></span>)`,
    f5: `H(X | Y) = &minus;<span class="bigop">&sum;</span><sub>x,y</sub> p(x, y) log<sub>2</sub> p(x | y)`,
  },
  {
    lang: 'zh', cols: 2, tilt: 0, journal: '控制理论与最优决策 · 第25卷', section: '线性二次调节', pageNum: '88',
    title: '离散时间线性二次型最优控制与黎卡提代数方程',
    h1: '一、二次型性能指标', h2: '二、反馈增益与稳定性',
    p1: '考虑离散线性定常系统 x_{k+1} = A x_k + B u_k，无限时域二次代价函数同时权衡状态偏差与控制能量消耗：',
    p2: '由贝尔曼最优性原理可得稳态对称正定解 P 满足离散代数黎卡提方程（DARE）：',
    p3: '最优状态反馈控制律 u_k = -K x_k 的常值增益矩阵 K 可由 P 直接显式写出：',
    p4: '闭环系统矩阵 A - BK 的全部特征值严格位于单位圆内部，保证指数收敛至平衡点：',
    p5: '在四旋翼姿态内环实测中，采样周期 4 毫秒下抗阵风超调量较传统 PID 降低 31%。',
    p6: '通过舒尔分解法求解黎卡提方程可避免高维系统中的数值病态问题。',
    f1: `J = <span class="bigop">&sum;</span><sub>k=0</sub><sup>&infin;</sup> (x<sub>k</sub><sup>T</sup> Q x<sub>k</sub> + u<sub>k</sub><sup>T</sup> R u<sub>k</sub>)`,
    f2: `P = A<sup>T</sup> P A &minus; A<sup>T</sup> P B (R + B<sup>T</sup> P B)<sup>&minus;1</sup> B<sup>T</sup> P A + Q`,
    f3: `K = (R + B<sup>T</sup> P B)<sup>&minus;1</sup> B<sup>T</sup> P A`,
    f4: `V(x<sub>k</sub>) = x<sub>k</sub><sup>T</sup> P x<sub>k</sub>, &nbsp; &Delta;V(x<sub>k</sub>) = &minus;x<sub>k</sub><sup>T</sup>(Q + K<sup>T</sup> R K)x<sub>k</sub>`,
    f5: `&rho;(A &minus; B K) = max<sub>i</sub> |&lambda;<sub>i</sub>(A &minus; B K)| &lt; 1`,
  },
  {
    lang: 'en', cols: 3, tilt: 0, journal: 'Journal of Optical Physics · Vol. 52', section: 'Fresnel Diffraction', pageNum: '309',
    title: 'Scalar Fresnel Integrals for Circular Aperture Telescopes',
    h1: '1. Huygens Integral', h2: '2. Airy Disk Pattern', h3: '3. Rayleigh Criterion',
    p1: 'Monochromatic scalar wavefields of wavelength λ propagating distance z follow the paraxial Fresnel diffraction integral:',
    p2: 'In the far-field Fraunhofer regime, intensity across a circular lens of diameter D reduces to a first-order Bessel function:',
    p3: 'Two incoherent point stars remain angularly resolvable when the central peak meets the first Airy dark ring:',
    p4: 'Strehl ratio relates peak aberrated intensity to the ideal diffraction-limited PSF via wavefront variance:',
    p5: 'Adaptive optics deformable mirrors keep phase variance below 0.08 rad² in near-infrared bands.',
    p6: 'Synthetic PSF kernels verify encircled energy within 0.2% of benchtop interferometry.',
    f1: `U(x, y, z) = <span class="frac"><span class="num">e<sup>jkz</sup></span><span class="den">j&lambda;z</span></span> <span class="bigop">&iint;</span> U<sub>0</sub>(&xi;, &eta;) e<sup><span class="frac"><span class="num">jk</span><span class="den">2z</span></span>[(x&minus;&xi;)&sup2;+(y&minus;&eta;)&sup2;]</sup> d&xi; d&eta;`,
    f2: `I(&theta;) = I<sub>0</sub> (<span class="frac"><span class="num">2 J<sub>1</sub>(k a sin&theta;)</span><span class="den">k a sin&theta;</span></span>)&sup2;`,
    f3: `&theta;<sub><span class="rm">min</span></sub> = 1.22 <span class="frac"><span class="num">&lambda;</span><span class="den">D</span></span>`,
    f4: `S &approx; exp(&minus;&sigma;<sub>&phi;</sub>&sup2;)`,
  },
  {
    lang: 'en', cols: 2, tilt: 0, journal: 'Annals of Mathematical Epidemiology · Vol. 13', section: 'Compartmental Flows', pageNum: '19',
    title: 'Endemic Equilibria in Age-Structured SIRS Transmission Models',
    h1: '1. Coupled Differential Flows', h2: '2. Basic Reproduction Number',
    p1: 'Partitioning a closed population into susceptible S, infectious I, and recovered R compartments with waning immunity rate δ gives:',
    p2: 'Disease-free stability fails whenever the basic reproduction number R₀ exceeds unity:',
    p3: 'At the endemic equilibrium, the stationary susceptible fraction locks inversely to R₀:',
    p4: 'Herd immunity vaccination coverage p_c suppresses exponential outbreaks without eradication:',
    p5: 'Next-generation matrix spectral radii generalize R₀ seamlessly to multi-city contact networks:',
    p6: 'Seasonal forcing perturbations generate biennial oscillations matching archival clinic series.',
    f1: `<span class="frac"><span class="num">dS</span><span class="den">dt</span></span> = &minus;&beta; <span class="frac"><span class="num">S I</span><span class="den">N</span></span> + &delta; R, &nbsp; <span class="frac"><span class="num">dI</span><span class="den">dt</span></span> = &beta; <span class="frac"><span class="num">S I</span><span class="den">N</span></span> &minus; &gamma; I`,
    f2: `R<sub>0</sub> = <span class="frac"><span class="num">&beta;</span><span class="den">&gamma; + &mu;</span></span>`,
    f3: `S<sup>*</sup> = <span class="frac"><span class="num">N</span><span class="den">R<sub>0</sub></span></span>, &nbsp; I<sup>*</sup> = <span class="frac"><span class="num">&delta; N</span><span class="den">&gamma; + &delta;</span></span> (1 &minus; <span class="frac"><span class="num">1</span><span class="den">R<sub>0</sub></span></span>)`,
    f4: `p<sub>c</sub> = 1 &minus; <span class="frac"><span class="num">1</span><span class="den">R<sub>0</sub></span></span>`,
    f5: `G = F V<sup>&minus;1</sup>, &nbsp; R<sub>0</sub> = &rho;(F V<sup>&minus;1</sup>)`,
  },
  {
    lang: 'en', cols: 2, tilt: 1.5, journal: 'Foundations of Computational Transport · Vol. 4', section: 'Entropic Sinkhorn', pageNum: '228',
    title: 'Regularized Optimal Transport via Matrix Scaling Iterations',
    h1: '1. Kantorovich Formulation', h2: '2. Sinkhorn Scaling',
    p1: 'Comparing discrete probability histograms a ∈ Δ_n and b ∈ Δ_m over ground cost matrix C minimizes total earth-mover effort:',
    p2: 'Adding entropic regularization ε H(P) renders the problem strictly convex and differentiable everywhere:',
    p3: 'The unique coupling factorizes as a diagonal rescaling of Gibbs kernel K = exp(-C / ε):',
    p4: 'Alternating Sinkhorn projections converge linearly in Hilbert projective metric:',
    p5: 'Log-domain stabilization avoids numerical underflow when regularization ε drops below 0.01.',
    p6: 'GPU batches solve 512×512 color histogram transports in 2.3 milliseconds.',
    f1: `W<sub>&epsilon;</sub>(a, b) = <span class="lim-box"><span class="lim-top">min</span><span class="lim-sub">P &in; U(a,b)</span></span> &lang;C, P&rang; &minus; &epsilon; H(P)`,
    f2: `H(P) = &minus;<span class="bigop">&sum;</span><sub>i,j</sub> P<sub>ij</sub> (ln P<sub>ij</sub> &minus; 1)`,
    f3: `P<sup>*</sup> = <span class="rm">diag</span>(u) K <span class="rm">diag</span>(v), &nbsp; K<sub>ij</sub> = e<sup>&minus;C<sub>ij</sub> / &epsilon;</sup>`,
    f4: `u<sup>(t+1)</sup> = <span class="frac"><span class="num">a</span><span class="den">K v<sup>(t)</sup></span></span>, &nbsp; v<sup>(t+1)</sup> = <span class="frac"><span class="num">b</span><span class="den">K<sup>T</sup> u<sup>(t+1)</sup></span></span>`,
    f5: `d<sub>H</sub>(u, u') = ln <span class="frac"><span class="num">max<sub>i</sub>(u<sub>i</sub> / u'<sub>i</sub>)</span><span class="den">min<sub>i</sub>(u<sub>i</sub> / u'<sub>i</sub>)</span></span>`,
  },
  {
    lang: 'zh', cols: 3, tilt: 0, journal: '密码学与数论工程辑刊 · 第9卷', section: '椭圆曲线群律', pageNum: '103',
    title: '蒙哥马利阶梯算法在素域椭圆曲线标量乘中的恒时实现',
    h1: '一、短魏尔斯特拉斯曲线', h2: '二、倍点与点加斜率', h3: '三、侧信道防御',
    p1: '定义在特征大于 3 的有限素域 𝔽_p 上的非奇异椭圆曲线满足判别式非零条件：',
    p2: '两点相加与倍点运算通过弦切法确定斜率 λ，在射影坐标下可消除中间模逆：',
    p3: '蒙哥马利阶梯每比特执行相同次数的点加与倍点，抵御简单功耗分析攻击：',
    p4: '群阶满足哈塞定理给出的紧致区间界限：',
    p5: '实测 ARMv8 汇编实现单次 256 位标量乘耗时仅 0.14 毫秒。',
    p6: '所有分支均改写为掩码条件交换以确保恒定执行时间。',
    f1: `y&sup2; &equiv; x&sup3; + a x + b &nbsp; (<span class="rm">mod</span> p)`,
    f2: `4 a&sup3; + 27 b&sup2; &not;&equiv; 0 &nbsp; (<span class="rm">mod</span> p)`,
    f3: `&lambda; = <span class="frac"><span class="num">3 x<sub>1</sub>&sup2; + a</span><span class="den">2 y<sub>1</sub></span></span> &nbsp; (<span class="rm">mod</span> p)`,
    f4: `|#E(&Fopf;<sub>p</sub>) &minus; (p + 1)| &le; 2 <span class="katex-sqrt"><span class="rad">&radic;</span><span class="sqrt-body">p</span></span>`,
  },
  {
    lang: 'en', cols: 2, tilt: 0, journal: 'Polymer Physics Letters · Vol. 28', section: 'Phase Separation', pageNum: '361',
    title: 'Flory-Huggins Free Energy and Spinodal Decomposition Kinetics',
    h1: '1. Mixing Free Energy', h2: '2. Cahn-Hilliard Mobility',
    p1: 'Binary polymer blends of chain lengths N₁ and N₂ exhibit lattice mixing free energy per monomer governed by interaction parameter χ:',
    p2: 'The spinodal boundary separates metastable nucleation from spontaneous phase separation where curvature vanishes:',
    p3: 'Symmetric blends (N₁ = N₂ = N) reach their upper critical solution point at χ_c = 2 / N:',
    p4: 'Conserved order parameter dynamics follow the fourth-order Cahn-Hilliard diffusion equation:',
    p5: 'Fastest-growing composition wavelength scales inversely with quench depth below the spinodal curve.',
    p6: 'Small-angle neutron scattering confirms early-stage exponential amplification predicted by linear theory.',
    f1: `<span class="frac"><span class="num">&Delta;f<sub>m</sub></span><span class="den">k<sub>B</sub> T</span></span> = <span class="frac"><span class="num">&phi;</span><span class="den">N<sub>1</sub></span></span> ln &phi; + <span class="frac"><span class="num">1 &minus; &phi;</span><span class="den">N<sub>2</sub></span></span> ln(1 &minus; &phi;) + &chi; &phi;(1 &minus; &phi;)`,
    f2: `<span class="frac"><span class="num">&part;&sup2;f</span><span class="den">&part;&phi;&sup2;</span></span> = <span class="frac"><span class="num">1</span><span class="den">N<sub>1</sub> &phi;</span></span> + <span class="frac"><span class="num">1</span><span class="den">N<sub>2</sub>(1 &minus; &phi;)</span></span> &minus; 2 &chi; = 0`,
    f3: `&chi;<sub>c</sub> = <span class="frac"><span class="num">1</span><span class="den">2</span></span> (<span class="frac"><span class="num">1</span><span class="den"><span class="katex-sqrt"><span class="rad">&radic;</span><span class="sqrt-body">N<sub>1</sub></span></span></span></span> + <span class="frac"><span class="num">1</span><span class="den"><span class="katex-sqrt"><span class="rad">&radic;</span><span class="sqrt-body">N<sub>2</sub></span></span></span></span>)&sup2;`,
    f4: `<span class="frac"><span class="num">&part;&phi;</span><span class="den">&part;t</span></span> = M &nabla;&sup2; (<span class="frac"><span class="num">&part;f</span><span class="den">&part;&phi;</span></span> &minus; &kappa; &nabla;&sup2;&phi;)`,
    f5: `q<sub>m</sub> = <span class="katex-sqrt"><span class="rad">&radic;</span><span class="sqrt-body"><span class="frac"><span class="num">&minus;f''(&phi;<sub>0</sub>)</span><span class="den">2 &kappa;</span></span></span></span>`,
  },
  {
    lang: 'en', cols: 3, tilt: 0, journal: 'Quantum Systems Review · Vol. 33', section: 'Harmonic Oscillators', pageNum: '417',
    title: 'Coherent States and Ladder Operators in Optical Cavities',
    h1: '1. Creation & Annihilation', h2: '2. Coherent Eigenstates', h3: '3. Photon Statistics',
    p1: 'A single quantized electromagnetic mode of frequency ω obeys canonical bosonic commutation algebra:',
    p2: 'Energy eigenvalues increment uniformly above zero-point vacuum energy ħω / 2:',
    p3: 'Coherent laser states |α⟩ are right eigenstates of annihilation operator â expanded in Fock basis:',
    p4: 'Photon counts inside a coherent pulse follow an exact Poissonian distribution with mean |α|²:',
    p5: 'Quadrature variances saturate the minimum uncertainty product symmetrically.',
    p6: 'Homodyne tomography reconstructs Wigner functions cleanly for weak coherent probes.',
    f1: `[a&#770;, a&#770;<sup>&dagger;</sup>] = 1, &nbsp; H&#770; = &hbar;&omega; (a&#770;<sup>&dagger;</sup> a&#770; + <span class="frac"><span class="num">1</span><span class="den">2</span></span>)`,
    f2: `E<sub>n</sub> = &hbar;&omega; (n + <span class="frac"><span class="num">1</span><span class="den">2</span></span>), &nbsp; n = 0, 1, 2, &hellip;`,
    f3: `|&alpha;&rang; = e<sup>&minus;|&alpha;|&sup2;/2</sup> <span class="bigop">&sum;</span><sub>n=0</sub><sup>&infin;</sup> <span class="frac"><span class="num">&alpha;<sup>n</sup></span><span class="den"><span class="katex-sqrt"><span class="rad">&radic;</span><span class="sqrt-body">n!</span></span></span></span> |n&rang;`,
    f4: `P(n) = |&lang;n | &alpha;&rang;|&sup2; = e<sup>&minus;|&alpha;|&sup2;</sup> <span class="frac"><span class="num">|&alpha;|<sup>2n</sup></span><span class="den">n!</span></span>`,
  },
  {
    lang: 'ja', cols: 2, tilt: -1.4, journal: '数値解析と偏微分方程式 · 第14号', section: '熱伝導差分法', pageNum: '62',
    title: '二次元異方性熱拡散方程式に対する ADI 陰解法の収束性',
    h1: '1. 異方性拡散モデル', h2: '2. 交互方向陰的分割',
    p1: '複合炭素繊維板の面内温度分布 T(x, y, t) は繊維方向と直交方向で異なる熱拡散率 α_x, α_y を持つ：',
    p2: '陽的オイラー法では時間刻みが格子幅の二乗に制約されるため、交互方向陰解法（ADI）で半ステップ分割を行う：',
    p3: '各半ステップは三重対角連立方程式に帰着し、トーマス法により格子点数 O(N) で厳密に解ける：',
    p4: 'フォン・ノイマン安定性解析によれば増幅係数の絶対値は全波数領域で 1 以下に保たれる：',
    p5: '断熱境界条件のもと総熱エネルギーの離散保存誤差は 10⁻¹² 未満に収まった。',
    p6: '実測赤外線サーモグラフィとの温度残差は 0.35 K 以内で一致している。',
    f1: `<span class="frac"><span class="num">&part;T</span><span class="den">&part;t</span></span> = &alpha;<sub>x</sub> <span class="frac"><span class="num">&part;&sup2;T</span><span class="den">&part;x&sup2;</span></span> + &alpha;<sub>y</sub> <span class="frac"><span class="num">&part;&sup2;T</span><span class="den">&part;y&sup2;</span></span> + Q(x, y, t)`,
    f2: `(1 &minus; <span class="frac"><span class="num">&Delta;t</span><span class="den">2</span></span> &delta;<sub>x</sub>&sup2;) T<sup>n+1/2</sup> = (1 + <span class="frac"><span class="num">&Delta;t</span><span class="den">2</span></span> &delta;<sub>y</sub>&sup2;) T<sup>n</sup>`,
    f3: `(1 &minus; <span class="frac"><span class="num">&Delta;t</span><span class="den">2</span></span> &delta;<sub>y</sub>&sup2;) T<sup>n+1</sup> = (1 + <span class="frac"><span class="num">&Delta;t</span><span class="den">2</span></span> &delta;<sub>x</sub>&sup2;) T<sup>n+1/2</sup>`,
    f4: `|G(k<sub>x</sub>, k<sub>y</sub>)| = |<span class="frac"><span class="num">1 &minus; r<sub>x</sub> sin&sup2;&theta;<sub>x</sub></span><span class="den">1 + r<sub>x</sub> sin&sup2;&theta;<sub>x</sub></span></span> &middot; <span class="frac"><span class="num">1 &minus; r<sub>y</sub> sin&sup2;&theta;<sub>y</sub></span><span class="den">1 + r<sub>y</sub> sin&sup2;&theta;<sub>y</sub></span></span>| &le; 1`,
    f5: `&Vert;T<sub>h</sub> &minus; T<sub><span class="rm">ref</span></sub>&Vert;<sub>2</sub> = O(&Delta;t&sup2; + &Delta;x&sup2; + &Delta;y&sup2;)`,
  },
  {
    lang: 'en', cols: 2, tilt: 0, journal: 'Stochastic Calculus Review · Vol. 9', section: 'Ito Diffusion', pageNum: '503',
    title: 'Mean-Reverting Ornstein-Uhlenbeck Transition Densities',
    h1: '1. Stochastic Differential Equation', h2: '2. Stationary Autocorrelation',
    p1: 'Interest rate spreads and thermal velocity fluctuations evolve under linear mean reversion toward long-run level μ with speed θ > 0:',
    p2: 'Applying Ito lemma to e^{θt} X_t integrates the stochastic differential equation in closed form:',
    p3: 'Conditional on X₀, the future state X_t is Gaussian with exponentially decaying mean memory and bounded variance:',
    p4: 'As t grows large, the stationary density converges to a normal law with variance σ² / (2θ):',
    p5: 'Maximum likelihood estimation over uniform sampling interval Δt yields closed-form AR(1) regressions:',
    p6: 'Monte Carlo paths confirm empirical half-life ln(2) / θ matches analytical moments cleanly.',
    f1: `dX<sub>t</sub> = &theta;(&mu; &minus; X<sub>t</sub>) dt + &sigma; dW<sub>t</sub>`,
    f2: `X<sub>t</sub> = X<sub>0</sub> e<sup>&minus;&theta;t</sup> + &mu;(1 &minus; e<sup>&minus;&theta;t</sup>) + &sigma; <span class="bigop">&int;</span><sub>0</sub><sup>t</sup> e<sup>&minus;&theta;(t&minus;s)</sup> dW<sub>s</sub>`,
    f3: `<span class="rm">Var</span>(X<sub>t</sub> | X<sub>0</sub>) = <span class="frac"><span class="num">&sigma;&sup2;</span><span class="den">2 &theta;</span></span> (1 &minus; e<sup>&minus;2&theta;t</sup>)`,
    f4: `<span class="rm">Cov</span>(X<sub>s</sub>, X<sub>t</sub>) = <span class="frac"><span class="num">&sigma;&sup2;</span><span class="den">2 &theta;</span></span> e<sup>&minus;&theta;|t&minus;s|</sup>`,
    f5: `t<sub>1/2</sub> = <span class="frac"><span class="num">ln 2</span><span class="den">&theta;</span></span>`,
  },
  {
    lang: 'en', cols: 3, tilt: 0, journal: 'Journal of Signal Filter Design · Vol. 21', section: 'Biquad Sections', pageNum: '178',
    title: 'Bilinear Warping Compensation in Digital Butterworth Filters',
    h1: '1. Analog Prototype', h2: '2. Bilinear Map', h3: '3. Frequency Pre-Warping',
    p1: 'An Nth-order low-pass Butterworth filter exhibits maximally flat passband magnitude response:',
    p2: 'Mapping the continuous s-plane onto the unit z-disk via bilinear transformation avoids aliasing completely:',
    p3: 'Pre-warping cutoff frequency Ω_c compensates for nonlinear tangent compression near Nyquist:',
    p4: 'Cascaded second-order biquad sections preserve fixed-point dynamic range in audio DSPs:',
    p5: 'Group delay ripple stays smooth across voiceband frequencies up to 4 kHz.',
    p6: 'Hardware tests on 24-bit codecs confirm noise floor below -108 dBFS.',
    f1: `|H(j&Omega;)|&sup2; = <span class="frac"><span class="num">1</span><span class="den">1 + (&Omega; / &Omega;<sub>c</sub>)<sup>2N</sup></span></span>`,
    f2: `s = <span class="frac"><span class="num">2</span><span class="den">T<sub>s</sub></span></span> <span class="frac"><span class="num">1 &minus; z<sup>&minus;1</sup></span><span class="den">1 + z<sup>&minus;1</sup></span></span>`,
    f3: `&Omega;<sub>c</sub> = <span class="frac"><span class="num">2</span><span class="den">T<sub>s</sub></span></span> tan(<span class="frac"><span class="num">&omega;<sub>c</sub> T<sub>s</sub></span><span class="den">2</span></span>)`,
    f4: `H(z) = <span class="frac"><span class="num">b<sub>0</sub> + b<sub>1</sub> z<sup>&minus;1</sup> + b<sub>2</sub> z<sup>&minus;2</sup></span><span class="den">1 + a<sub>1</sub> z<sup>&minus;1</sup> + a<sub>2</sub> z<sup>&minus;2</sup></span></span>`,
  },
  {
    lang: 'zh', cols: 2, tilt: 0, journal: '电池电化学与储能系统 · 第11卷', section: '扩散阻抗谱', pageNum: '234',
    title: '锂离子电池多孔电极瓦伯格扩散阻抗的分数阶建模',
    h1: '一、固相球形扩散方程', h2: '二、电化学阻抗谱解析式',
    p1: '假设正极活性材料为半径 R_s 的均匀球形颗粒，锂离子在固相晶格内的径向浓度 c_s(r, t) 遵循菲克第二定律：',
    p2: '在低频交流小信号激励下，半无限扩散区的瓦伯格阻抗表现出 45 度恒相角特征：',
    p3: '结合电荷转移电阻 R_ct 与双电层常相位元件（CPE），兰德尔斯等效电路总阻抗可写为：',
    p4: '由交换电流密度 i₀ 描述的巴特勒-沃尔默方程将界面过电势 η 与法拉第电流耦合起来：',
    p5: '在 25°C 下拟合 0.01 Hz 至 10 kHz 阻抗谱，复平面拟合残差低于 0.8%。',
    p6: '该参数辨识流程可用于车载电池管理系统在线健康度估计。',
    f1: `<span class="frac"><span class="num">&part;c<sub>s</sub></span><span class="den">&part;t</span></span> = <span class="frac"><span class="num">D<sub>s</sub></span><span class="den">r&sup2;</span></span> <span class="frac"><span class="num">&part;</span><span class="den">&part;r</span></span> (r&sup2; <span class="frac"><span class="num">&part;c<sub>s</sub></span><span class="den">&part;r</span></span>)`,
    f2: `Z<sub>W</sub>(&omega;) = &sigma;<sub>W</sub> &omega;<sup>&minus;1/2</sup> (1 &minus; j)`,
    f3: `Z(&omega;) = R<sub>0</sub> + <span class="frac"><span class="num">R<sub><span class="rm">ct</span></sub> + Z<sub>W</sub>(&omega;)</span><span class="den">1 + (j&omega;)<sup>&alpha;</sup> Q (R<sub><span class="rm">ct</span></sub> + Z<sub>W</sub>(&omega;))</span></span>`,
    f4: `i = i<sub>0</sub> [exp(<span class="frac"><span class="num">&alpha;<sub>a</sub> F &eta;</span><span class="den">R T</span></span>) &minus; exp(&minus;<span class="frac"><span class="num">&alpha;<sub>c</sub> F &eta;</span><span class="den">R T</span></span>)]`,
    f5: `<span class="rm">SOH</span> = <span class="frac"><span class="num">C<sub><span class="rm">now</span></sub></span><span class="den">C<sub><span class="rm">rated</span></sub></span></span> &times; 100%`,
  },
  {
    lang: 'en', cols: 2, tilt: 0, journal: 'Econometrica Working Papers · No. 2026-14', section: 'Instrumental Variables', pageNum: '31',
    title: 'Finite-Sample Bias of Two-Stage Least Squares Under Weak Instruments',
    h1: '1. Linear Structural Equation', h2: '2. First-Stage F-Statistic',
    p1: 'When endogenous regressor X correlates with structural disturbance ε, ordinary least squares is inconsistent. Valid instruments Z satisfy exclusion E[Zᵀε] = 0:',
    p2: 'Projecting X onto the column space of Z via P_Z = Z(ZᵀZ)⁻¹Zᵀ defines the two-stage least squares estimator:',
    p3: 'Asymptotic variance under homoscedastic errors scales inversely with first-stage explanatory power:',
    p4: 'The concentration parameter μ² governs finite-sample bias relative to OLS:',
    p5: 'Limited-information maximum likelihood (LIML) reduces median bias when instrument count K exceeds five.',
    p6: 'Bootstrap confidence sets retain nominal 95% coverage even when first-stage F falls near 8.',
    f1: `y = X &beta; + &epsilon;, &nbsp; X = Z &Pi; + V`,
    f2: `&beta;&#770;<sub><span class="rm">2SLS</span></sub> = (X<sup>T</sup> P<sub>Z</sub> X)<sup>&minus;1</sup> X<sup>T</sup> P<sub>Z</sub> y`,
    f3: `P<sub>Z</sub> = Z (Z<sup>T</sup> Z)<sup>&minus;1</sup> Z<sup>T</sup>`,
    f4: `F<sub>1</sub> = <span class="frac"><span class="num">&Pi;&#770;<sup>T</sup> Z<sup>T</sup> Z &Pi;&#770; / K</span><span class="den">&sigma;&#770;<sub>v</sub>&sup2;</span></span>`,
    f5: `<span class="rm">AVar</span>(&beta;&#770;<sub><span class="rm">2SLS</span></sub>) = &sigma;<sub>&epsilon;</sub>&sup2; (X<sup>T</sup> P<sub>Z</sub> X)<sup>&minus;1</sup>`,
  },
  {
    lang: 'en', cols: 3, tilt: 1.9, journal: 'Discrete Geometry & Coding · Vol. 16', section: 'Reed-Solomon Codes', pageNum: '92',
    title: 'Syndrome Decoding and Berlekamp-Massey Error Locators',
    h1: '1. Generator Polynomial', h2: '2. Error Syndromes', h3: '3. Forney Magnitudes',
    p1: 'An (n, k) Reed-Solomon code over Galois field GF(2^m) corrects up to t = (n - k) / 2 symbol errors via generator roots:',
    p2: 'Evaluating received polynomial R(x) at consecutive powers of primitive element α yields 2t syndromes:',
    p3: 'The key equation links error locator Λ(x) and evaluator Ω(x) modulo x^{2t}:',
    p4: 'Once Chien search locates roots X_i⁻¹, Forney formula computes exact symbol error values:',
    p5: 'Hardware RAID-6 and QR codes execute syndrome pipelines in single-cycle lookup tables.',
    p6: 'Burst errors spanning 16 consecutive bytes recover cleanly without retransmission.',
    f1: `g(x) = <span class="bigop">&prod;</span><sub>j=1</sub><sup>2t</sup> (x &minus; &alpha;<sup>j</sup>)`,
    f2: `S<sub>j</sub> = R(&alpha;<sup>j</sup>) = <span class="bigop">&sum;</span><sub>i=1</sub><sup>&nu;</sup> Y<sub>i</sub> X<sub>i</sub><sup>j</sup>`,
    f3: `&Lambda;(x) S(x) &equiv; &Omega;(x) &nbsp; (<span class="rm">mod</span> x<sup>2t</sup>)`,
    f4: `Y<sub>k</sub> = &minus;<span class="frac"><span class="num">&Omega;(X<sub>k</sub><sup>&minus;1</sup>)</span><span class="den">&Lambda;'(X<sub>k</sub><sup>&minus;1</sup>)</span></span>`,
  },
];

function buildMathPages() {
  const all = [...MATH_TOPICS, ...MATH_EXTRA_TOPICS]; // 10 + 15 = 25 pages (17 2-col + 8 3-col)
  const pages = [];
  let seq = 41;

  for (let i = 0; i < all.length; i++) {
    const m = all[i];
    const id = `tr-${pad3(seq++)}`;
    const is3 = m.cols === 3;
    const isSkew = Math.abs(m.tilt) > 0.1;
    const w = is3 ? 1240 : 1160;
    const h = isSkew ? 1560 : 1520;
    const paperBg = i % 4 === 1 ? '#fcfbf6' : '#ffffff';
    const boxedCls = i % 3 === 0 ? 'katex-display boxed' : 'katex-display';
    const numbered = i % 5 !== 4;
    const eqNum = (n) => (numbered ? `<span class="math-num">(${i % 2 === 0 ? n : `${(i % 4) + 1}.${n}`})</span>` : '');
    const fontFamily = m.lang === 'zh'
      ? '"Songti SC", "PingFang SC", Georgia, serif'
      : (m.lang === 'ja' ? '"Hiragino Mincho ProN", "Hiragino Sans", Georgia, serif' : 'Georgia, "Times New Roman", serif');

    let bodyColsHtml = '';
    if (!is3) {
      bodyColsHtml = `<div class="cols2">
        <div class="col">
          <h2 data-gt-id="lh1" data-gt-label="title" data-gt-order="1" data-gt-anchor="${escHtml(m.h1)}">${escHtml(m.h1)}</h2>
          <p data-gt-id="lp1" data-gt-label="text" data-gt-order="2" data-gt-anchor="${escHtml(m.p1.slice(0, 28))}">${escHtml(m.p1)}</p>
          <div class="${boxedCls}" data-gt-id="f1" data-gt-label="formula" data-gt-order="3" data-gt-anchor="eq1"><span class="math-expr">${m.f1}</span>${eqNum(1)}</div>
          <p data-gt-id="lp2" data-gt-label="text" data-gt-order="4" data-gt-anchor="${escHtml(m.p2.slice(0, 28))}">${escHtml(m.p2)}</p>
          <div class="${boxedCls}" data-gt-id="f2" data-gt-label="formula" data-gt-order="5" data-gt-anchor="eq2"><span class="math-expr">${m.f2}</span>${eqNum(2)}</div>
          <p data-gt-id="lp3" data-gt-label="text" data-gt-order="6" data-gt-anchor="${escHtml(m.p3.slice(0, 28))}">${escHtml(m.p3)}</p>
          <div class="${boxedCls}" data-gt-id="f3" data-gt-label="formula" data-gt-order="7" data-gt-anchor="eq3"><span class="math-expr">${m.f3}</span>${eqNum(3)}</div>
        </div>
        <div class="col">
          <h2 data-gt-id="rh1" data-gt-label="title" data-gt-order="8" data-gt-anchor="${escHtml(m.h2)}">${escHtml(m.h2)}</h2>
          <p data-gt-id="rp1" data-gt-label="text" data-gt-order="9" data-gt-anchor="${escHtml(m.p4.slice(0, 28))}">${escHtml(m.p4)}</p>
          <div class="${boxedCls}" data-gt-id="f4" data-gt-label="formula" data-gt-order="10" data-gt-anchor="eq4"><span class="math-expr">${m.f4}</span>${eqNum(4)}</div>
          <p data-gt-id="rp2" data-gt-label="text" data-gt-order="11" data-gt-anchor="${escHtml(m.p5.slice(0, 28))}">${escHtml(m.p5)}</p>
          <div class="${boxedCls}" data-gt-id="f5" data-gt-label="formula" data-gt-order="12" data-gt-anchor="eq5"><span class="math-expr">${m.f5}</span>${eqNum(5)}</div>
          <p data-gt-id="rp3" data-gt-label="text" data-gt-order="13" data-gt-anchor="${escHtml(m.p6.slice(0, 28))}">${escHtml(m.p6)}</p>
        </div>
      </div>`;
    } else {
      bodyColsHtml = `<div class="cols3">
        <div class="col">
          <h2 data-gt-id="c1h" data-gt-label="title" data-gt-order="1" data-gt-anchor="${escHtml(m.h1)}">${escHtml(m.h1)}</h2>
          <p data-gt-id="c1p1" data-gt-label="text" data-gt-order="2" data-gt-anchor="${escHtml(m.p1.slice(0, 26))}">${escHtml(m.p1)}</p>
          <div class="${boxedCls}" data-gt-id="f1" data-gt-label="formula" data-gt-order="3" data-gt-anchor="eq1"><span class="math-expr">${m.f1}</span>${eqNum(1)}</div>
          <p data-gt-id="c1p2" data-gt-label="text" data-gt-order="4" data-gt-anchor="${escHtml(m.p2.slice(0, 26))}">${escHtml(m.p2)}</p>
        </div>
        <div class="col">
          <h2 data-gt-id="c2h" data-gt-label="title" data-gt-order="5" data-gt-anchor="${escHtml(m.h2)}">${escHtml(m.h2)}</h2>
          <div class="${boxedCls}" data-gt-id="f2" data-gt-label="formula" data-gt-order="6" data-gt-anchor="eq2"><span class="math-expr">${m.f2}</span>${eqNum(2)}</div>
          <p data-gt-id="c2p1" data-gt-label="text" data-gt-order="7" data-gt-anchor="${escHtml(m.p3.slice(0, 26))}">${escHtml(m.p3)}</p>
          <div class="${boxedCls}" data-gt-id="f3" data-gt-label="formula" data-gt-order="8" data-gt-anchor="eq3"><span class="math-expr">${m.f3}</span>${eqNum(3)}</div>
          <p data-gt-id="c2p2" data-gt-label="text" data-gt-order="9" data-gt-anchor="${escHtml(m.p4.slice(0, 26))}">${escHtml(m.p4)}</p>
        </div>
        <div class="col">
          <h2 data-gt-id="c3h" data-gt-label="title" data-gt-order="10" data-gt-anchor="${escHtml(m.h3)}">${escHtml(m.h3)}</h2>
          <div class="${boxedCls}" data-gt-id="f4" data-gt-label="formula" data-gt-order="11" data-gt-anchor="eq4"><span class="math-expr">${m.f4}</span>${eqNum(4)}</div>
          <p data-gt-id="c3p1" data-gt-label="text" data-gt-order="12" data-gt-anchor="${escHtml(m.p5.slice(0, 26))}">${escHtml(m.p5)}</p>
          <p data-gt-id="c3p2" data-gt-label="text" data-gt-order="13" data-gt-anchor="${escHtml(m.p6.slice(0, 26))}">${escHtml(m.p6)}</p>
        </div>
      </div>`;
    }

    const innerHtml = `
      <div class="hdr" data-gt-id="hdr1" data-gt-label="header" data-gt-order="-1" data-gt-anchor="${escHtml(m.journal)}">
        <span>${escHtml(m.journal)}</span><span>${escHtml(m.section)}</span>
      </div>
      <h1 data-gt-id="t1" data-gt-label="title" data-gt-order="0" data-gt-anchor="${escHtml(m.title)}">${escHtml(m.title)}</h1>
      ${bodyColsHtml}
      <div class="ftr" data-gt-id="ftr1" data-gt-label="footer" data-gt-order="-1" data-gt-anchor="${escHtml(m.pageNum)}">
        <span>CC0-1.0 Academic Fixture</span><span>${escHtml(m.pageNum)}</span>
      </div>`;

    const bodyStyle = isSkew
      ? `width:${w}px;height:${h}px;background:#e6e2d8;padding:64px 68px;overflow:hidden;font-family:${fontFamily};`
      : `width:${w}px;height:${h}px;background:${paperBg};color:#141414;font-family:${fontFamily};padding:40px 52px;overflow:hidden;display:flex;flex-direction:column;`;

    pages.push({
      id,
      group: 'math_academic',
      category: is3 ? 'math_3col' : (isSkew ? 'math_2col_skew' : 'math_2col'),
      lang: m.lang,
      viewport: { width: w, height: h },
      description: `${m.cols}-column ${m.lang} academic paper with .katex/HTML display math formulas${isSkew ? ` (${m.tilt} deg)` : ''}`,
      html: `<!doctype html><html><head><meta charset="utf-8"><style>
        * { box-sizing: border-box; margin: 0; padding: 0; }
        body { ${bodyStyle} }
        .sheet { width:${w - 136}px; height:${h - 128}px; background:${paperBg}; border:1px solid #d1cbbd; box-shadow:0 4px 14px rgba(0,0,0,0.08); padding:34px 42px; transform:rotate(${m.tilt}deg); transform-origin:center center; display:flex; flex-direction:column; color:#141414; }
        .hdr { display:flex; justify-content:space-between; font-size:12px; color:#555; border-bottom:1px solid #bbb; padding-bottom:6px; margin-bottom:16px; }
        h1 { font-size:${is3 ? 22 : 23}px; line-height:1.26; text-align:center; margin-bottom:18px; color:#111; }
        .cols2 { display:grid; grid-template-columns:1fr 1fr; gap:34px; flex:1; align-content:start; }
        .cols3 { display:grid; grid-template-columns:1fr 1fr 1fr; gap:24px; flex:1; align-content:start; }
        .col h2 { font-size:${is3 ? 15 : 16}px; margin:2px 0 8px; color:#111; border-bottom:1px solid #e2e8f0; padding-bottom:3px; }
        .col p { font-size:${is3 ? 13.4 : 14}px; line-height:1.58; margin-bottom:10px; text-align:justify; }
        .ftr { margin-top:auto; padding-top:8px; border-top:1px solid #ccc; display:flex; justify-content:space-between; font-size:12px; color:#555; }
        ${SHARED_MATH_CSS}
      </style></head><body>${isSkew ? `<div class="sheet">${innerHtml}</div>${GRAIN_SVG}` : innerHtml}</body></html>`,
    });
  }
  return pages;
}

// ─── GROUP 3: 25 Pages — ZH / EN / JA 2-3 Col + Spanning Tables + SVG Figures + Captions ───

const TABLE_FIG_SPECS = [
  // 9 Chinese pages (6 Simplified + 3 Traditional)
  {
    lang: 'zh', cols: 2, tilt: 0, chart: 'bar', hdrL: '可再生能源工程通报 · 第18期', hdrR: '海上风电专刊', ftrL: '海洋风能研究院', ftrR: '第 12 页',
    title: '深远海漂浮式风电机组年发电量与运维成本实测分析',
    tLH: '一、海况与机位布设', tLP: '东南沿海 65 米水深示范风场全年平均风速达 9.4 米/秒，采用半潜式三立柱基础可在台风工况下将塔顶倾角控制在 6.5 度以内。',
    tRH: '二、叶片载荷与并网效率', tRP: '通过独立变桨控制与偏航前馈算法，机组在湍流强度 14% 条件下仍维持 97.6% 的并网可利用率，有效平抑了尾流疲劳载荷。',
    tblCap: '表 1：三类海上风电基础形式全周期技术经济指标对比',
    tblH: ['基础形式', '适用水深', '单机容量', '年等效小时', '度电运维成本'],
    tblR: [['单桩基础', '20-40 m', '10 MW', '3,480 h', '0.072 元/kWh'], ['导管架基础', '40-60 m', '14 MW', '3,920 h', '0.085 元/kWh'], ['半潜漂浮式', '60-120 m', '16 MW', '4,310 h', '0.104 元/kWh']],
    figTitle: '各季度风场平均风速与发电效率', figLabels: ['Q1', 'Q2', 'Q3', 'Q4'], figA: [88, 72, 79, 95], figB: [82, 68, 75, 91],
    figCap: '图 1：示范风场四季风能捕获系数与发电效率实测柱状图。',
    bLH: '三、系泊缆监测结论', bLP: '光纤光栅传感器连续十二个月采集数据表明，聚酯复合系泊缆张力峰值均处于设计安全系数 2.2 倍以上，无需计划外水下潜水检修。',
    bRP: '随着 2027 年批量化建造推进，漂浮式浮体钢材用量预计再降 18%，为百公里离岸基地规模化开发奠定工程基础。',
  },
  {
    lang: 'zh', cols: 3, tilt: 0, chart: 'line', hdrL: '现代交通桥梁技术 · 2026年春季号', hdrR: '斜拉索健康监测', ftrL: '桥梁结构开放数据', ftrR: '第 28 页',
    title: '大跨径斜拉桥拉索索力温度补偿与疲劳寿命评估',
    tLH: '一、索力实测背景', tLP: '主跨 1,088 米跨江大桥共布设 240 根高强平行钢丝斜拉索，昼夜 25 摄氏度温差即可引起 4.2% 的索力基线漂移。',
    tMH: '二、振动频率反演', tMP: '加速度计以 100 Hz 采样提取前五阶自振频率，经垂度与抗弯刚度修正后，索力辨识精度优于 1.2%。',
    tRH: '三、腐蚀防护巡检', tRP: '爬索机器人搭载磁漏探头每半年全线扫描一次，及时发现护套微裂纹并完成热熔修补。',
    tblCap: '表 2：典型区段斜拉索年度监测统计',
    tblH: ['索号区段', '设计索力 (kN)', '实测均值 (kN)', '年疲劳损伤度', '评估等级'],
    tblR: [['短索 S1-S8', '4,200', '4,185', '0.0014', 'A 级优良'], ['中索 M9-M18', '5,650', '5,612', '0.0021', 'A 级优良'], ['长索 L19-L30', '7,120', '7,094', '0.0029', 'A 级优良']],
    figTitle: '索力温度修正前后残差对比 (kN)', figLabels: ['0时', '6时', '12时', '18时', '24时'], figA: [42, 38, 68, 55, 44], figB: [12, 11, 14, 13, 12],
    figCap: '图 2：引入桥面温度场回归补偿后的 24 小时索力残差曲线。',
    bLH: '四、长期运维建议', bLP: '实测数据确认全部拉索应力幅远低于疲劳截止限，大桥主体结构处于高度健康状态。',
    bRP: '下一阶段将把风速风向仪与索力预警联动，为台风过境期交通管制提供分钟级决策依据。',
  },
  {
    lang: 'zh', cols: 2, tilt: 1.7, chart: 'donut', hdrL: '农业水利与精准灌溉季刊', hdrR: '设施温室节水专题', ftrL: '现代农艺工程报告', ftrR: '第 9 页',
    title: '基于蒸散量模型的连栋温室滴灌水肥一体化调度',
    tLH: '一、彭曼公式灌溉决策', tLP: '结合温室内光照辐射、温湿度与叶面蒸腾模型，系统每两小时自动计算作物需水量，取代传统固定时段漫灌。',
    tRH: '二、基质电导率闭环', tRP: '回液槽在线检测电导率与酸碱度，实时微调氮磷钾母液配比，防止根区盐分累积导致番茄脐腐病。',
    tblCap: '表 3：三个种植季水肥消耗与产量对照',
    tblH: ['灌溉方案', '亩均耗水 (m³)', '氮肥用量 (kg)', '单果均重 (g)', '商品果率'],
    tblR: [['定时漫灌对照', '318', '44.5', '172', '81.4%'], ['土壤湿度触发', '224', '33.8', '186', '88.9%'], ['蒸散量模型闭环', '176', '27.2', '198', '94.3%']],
    figTitle: '全生育期水分去向占比 (%)', figLabels: ['作物蒸腾', '基质蓄存', '回液回收', '地表蒸发'], figA: [64, 18, 13, 5], figB: null,
    figCap: '图 3：闭环滴灌模式下温室内水分分配结构环形图。',
    bLH: '三、经济效益核算', bLP: '单栋两千平方米温室年节约用水 284 立方米，化肥成本下降 38.8%，两季即可收回传感器与电磁阀投入。',
    bRP: '该方案对水资源紧缺的西北戈壁设施农业基地具有直接复制价值。',
  },
  {
    lang: 'zh', cols: 2, tilt: 0, chart: 'flow', hdrL: '半导体制造工艺学报 · 第7卷', hdrR: '晶圆良率诊断', ftrL: '微电子工艺公开基准', ftrR: '第 41 页',
    title: '12 英寸晶圆边缘缺陷图谱分类与光刻机台溯源',
    tLH: '一、晶圆图空间聚类', tLP: '晶圆针测阶段产生的环状、刮痕及簇状失效往往对应特定刻蚀腔室或机械手对准偏差，及时识别可止损整批流片。',
    tRH: '二、机台共性因子挖掘', tRP: '将良率异常批次与制程履历表交叉关联，三分钟内即可锁定温控漂移或化学机械平坦化抛光垫老化机台。',
    tblCap: '表 4：四类常见缺陷模式识别率与平均排查耗时',
    tblH: ['缺陷模式', '样本片数', '分类召回率', '人工排查', '自动溯源'],
    tblR: [['边缘环形', '1,420', '98.2%', '4.5 h', '6 min'], ['机械手划痕', '860', '96.7%', '3.2 h', '4 min'], ['中心簇状', '1,105', '97.4%', '5.1 h', '7 min']],
    figTitle: '晶圆良率自动溯源工作流', figLabels: ['针测图谱', '模式聚类', '履历关联', '机台锁定'], figA: [1, 2, 3, 4], figB: null,
    figCap: '图 4：从晶圆电性测试到异常工艺腔室定位的四阶段流水线。',
    bLH: '三、产线验证效果', bLP: '试运行季度内，成熟制程逻辑芯片平均综合良率提升 1.9 个百分点，单月减少报废晶圆逾三百片。',
    bRP: '所有模型权重均部署在厂区隔离内网，严守工艺配方零外传红线。',
  },
  {
    lang: 'zh', cols: 3, tilt: 0, chart: 'bar', hdrL: '城市轨道交通运维年刊', hdrR: '道床轨检专题', ftrL: '轨交基础设施研究', ftrR: '第 63 页',
    title: '地铁无缝线路钢轨波磨激光巡检与打磨周期优化',
    tLH: '一、小半径曲线波磨', tLP: '半径小于 400 米的地下曲线段受轮轨蠕滑影响，钢轨内侧踏面易形成波长 30 至 80 毫米周期性波磨。',
    tMH: '二、高速激光轮廓仪', tMP: '夜间天窗期综合检测车以 60 公里时速完成三维断面扫描，纵向采样间距达 1 毫米。',
    tRH: '三、预防性打磨策略', tRP: '在波深达到 0.08 毫米前实施轻度预防性打磨，较事后大修延长钢轨服役寿命四年以上。',
    tblCap: '表 5：不同半径曲线段波磨发展速率实测',
    tblH: ['曲线半径', '月均波深增量', '车内降噪量', '推荐打磨周期'],
    tblR: [['R = 300 m', '0.014 mm', '6.8 dB', '6 个月'], ['R = 450 m', '0.008 mm', '5.1 dB', '10 个月'], ['R = 800 m', '0.003 mm', '2.9 dB', '18 个月']],
    figTitle: '打磨前后车厢噪声频谱峰值 (dB)', figLabels: ['250Hz', '500Hz', '1kHz', '2kHz'], figA: [78, 84, 81, 72], figB: [69, 73, 71, 66],
    figCap: '图 5：预防性钢轨打磨前后列车客室噪声对比。',
    bLH: '四、综合降本评估', bLP: '按需打磨策略使全年夜间作业天窗利用率提升 24%，同时乘客体感舒适度评分显著改善。',
    bRP: '后续将把轴箱振动在线监测接入工务调度平台，实现全网动态排程。',
  },
  {
    lang: 'zh', cols: 2, tilt: 0, chart: 'line', hdrL: '清洁供热与综合能源季刊', hdrR: '管网水力平衡', ftrL: '北方热电联产研究组', ftrR: '第 17 页',
    title: '区域集中供热二次管网气候补偿与水力失调治理',
    tLH: '一、近热远冷成因', tLP: '老旧小区二次供热管网普遍缺乏压差控制，导致热力站近端住户流量过剩而末端室温偏低三至四摄氏度。',
    tRH: '二、电动调节阀联控', tRP: '基于未来 24 小时气象预报温度动态调整供水曲线，并结合单元回水温度闭环调节阀位开度。',
    tblCap: '表 6：采暖季改造前后能耗与室温达标率',
    tblH: ['监测指标', '改造前', '改造后', '同比变化'],
    tblR: [['单位面积热耗 (GJ/m²)', '0.392', '0.331', '-15.6%'], ['循环水泵电耗 (kWh/m²)', '2.48', '1.82', '-26.6%'], ['末端室温达标率', '84.5%', '98.4%', '+13.9%']],
    figTitle: '寒潮期间供水温度与室温响应 (°C)', figLabels: ['D1', 'D2', 'D3', 'D4', 'D5'], figA: [52, 58, 63, 60, 54], figB: [21, 21.4, 21.2, 21.5, 21.3],
    figCap: '图 6：寒潮过程二次网供水温度前馈调节与末端室内温度曲线。',
    bLH: '三、减碳成效总结', bLP: '全采暖季累计节约标准煤 3,420 吨，减少二氧化碳排放约 8,900 吨，居民投诉工单下降八成。',
    bRP: '下一步将在新建换热站全面标配超声波热量表与低功耗窄带物联网远传模块。',
  },
  // 3 Traditional Chinese pages
  {
    lang: 'zh', hant: true, cols: 2, tilt: 0, chart: 'bar', hdrL: '臺灣海洋生態調查季刊 · 第24期', hdrR: '珊瑚礁白化監測', ftrL: '南部海域觀測站', ftrR: '第 33 頁',
    title: '恆春半島淺海珊瑚覆蓋率與夏季表層海溫關聯評估',
    tLH: '一、長期穿越線調查', tLP: '研究團隊於 2021 至 2026 年間在六處固定潛點布設 50 公尺水下影像穿越線，逐年記錄造礁珊瑚活體覆蓋率與藻類消長。',
    tRH: '二、湧升流降溫緩衝', tRP: '實測水溫紀錄儀顯示，大潮期間深層冷水湧升可使局部礁區日內降溫 2.8 度，顯著緩解高溫累積熱逆境。',
    tblCap: '表 1：六處觀測樣點珊瑚活體覆蓋率變化 (%)',
    tblH: ['觀測樣點', '水深 (m)', '2024 覆蓋率', '2026 覆蓋率', '湧升流強度'],
    tblR: [['後壁湖外側', '8 m', '46.2%', '49.5%', '強'], ['萬里桐北段', '10 m', '38.4%', '36.8%', '中'], ['合界深礁', '15 m', '54.1%', '55.7%', '強']],
    figTitle: '各樣點度熱週 (DHW) 與白化比例', figLabels: ['後壁湖', '萬里桐', '合界', '出水口'], figA: [4.2, 6.8, 3.5, 5.1], figB: [12, 29, 8, 17],
    figCap: '圖 1：夏季累積熱逆境指標與實測珊瑚輕度白化比例對照。',
    bLH: '三、保育區管理建議', bLP: '維持草食性魚類族群量有助控制大型海藻過度增生，為珊瑚幼生附著留出乾淨石灰質基質。',
    bRP: '建議於七至九月高溫預警期間適度調降熱門潛點每日遊憩承載量。',
  },
  {
    lang: 'zh', hant: true, cols: 3, tilt: -1.5, chart: 'scatter', hdrL: '東亞文物修復與科學檢測年報', hdrR: '礦物顏料光譜', ftrL: '古畫保存科學組', ftrR: '第 51 頁',
    title: '非破壞性拉曼光譜於明清古畫青綠礦物顏料鑑定之應用',
    tLH: '一、原位無損採樣', tLP: '針對脆化絹本設色山水畫，使用 785 奈米低功率近紅外雷射進行微區原位檢測，避免傳統刮粉取樣造成不可逆損傷。',
    tMH: '二、特徵峰指認', tMP: '石青於 401 cm⁻¹ 與 1096 cm⁻¹ 呈現尖銳拉曼特徵峰，可明確與人工合成普魯士藍加以區分。',
    tRH: '三、褪色機制分析', tRP: '部分展陳年代久遠之畫作在氯離子侵蝕下，石綠逐漸轉化為副氯銅礦，需嚴格控管庫房濕度。',
    tblCap: '表 2：常見傳統礦物顏料拉曼特徵峰位一覽',
    tblH: ['傳統顏料', '主要礦物成分', '特徵峰 (cm⁻¹)', '庫房建議濕度'],
    tblR: [['頭青（石青）', '藍銅礦', '401, 1096', '50% ± 3%'], ['三綠（石綠）', '孔雀石', '432, 1492', '50% ± 3%'], ['銀朱（硃砂）', '辰砂', '253, 343', '48% ± 3%']],
    figTitle: '顏料樣品拉曼峰位與訊雜比分佈', figLabels: ['253', '401', '432', '1096', '1492'], figA: [84, 92, 88, 79, 75], figB: [65, 74, 70, 62, 58],
    figCap: '圖 2：五組古畫微區原位量測之拉曼特徵訊雜比分佈散點圖。',
    bLH: '四、數位典藏檔案', bLP: '完整顏料光譜庫已納入典藏修復日誌，供後續補色選材與恆溫恆濕展櫃校準參考。',
    bRP: '實務驗證低於 2 毫瓦雷射功率照射十秒不會對膠礬層產生熱變色效應。',
  },
  {
    lang: 'zh', hant: true, cols: 2, tilt: 0, chart: 'line', hdrL: '亞太貨櫃港營運與自動化期刊', hdrR: '岸橋排程最佳化', ftrL: '海運物流研究所', ftrR: '第 14 頁',
    title: '自動化貨櫃碼頭雙小車岸橋與無人搬運車協同調度',
    tLH: '一、裝卸瓶頸分析', tLP: '超大型兩萬箱級貨櫃輪靠泊時間緊迫，若無人搬運車在岸邊車道排隊擁堵，將直接拖慢岸橋每小時自然箱作業效率。',
    tRH: '二、滾動時域派車', tRP: '每十五秒重算一次混合整數派車模型，提前五分鐘為每部岸橋預留電池換電與避讓緩衝窗口。',
    tblCap: '表 3：三種派車策略於萬箱輪實測績效比較',
    tblH: ['調度演算法', '岸橋效率 (MPH)', 'AGV 空駛率', '平均等待 (s)'],
    tblR: [['先到先服務', '27.4', '34.2%', '94 s'], ['最短距離貪婪', '30.8', '28.5%', '61 s'], ['滾動時域協同', '35.6', '19.7%', '28 s']],
    figTitle: '靠泊 24 小時岸橋每小時作業量趨勢', figLabels: ['4h', '8h', '12h', '16h', '20h', '24h'], figA: [32, 36, 37, 35, 36, 34], figB: [26, 28, 29, 27, 28, 27],
    figCap: '圖 3：協同派車（實線）與傳統規則（虛線）之全天候岸橋產能比較。',
    bLH: '三、節能減排表現', bLP: '空駛里程降低近四成後，單艘母船靠泊週期縮短 3.4 小時，碼頭尖峰充電負荷更為平穩。',
    bRP: '系統已穩定支撐全年逾四百萬標準箱之自動化無紙化通關作業。',
  },

  // 9 English pages
  {
    lang: 'en', cols: 2, tilt: 0, chart: 'line', hdrL: 'Journal of Battery Storage Engineering · Vol. 14', hdrR: 'LFP Cell Aging', ftrL: 'Electrochemical Systems Lab', ftrR: 'Page 118',
    title: 'Calendar and Cycle Aging of Prismatic LiFePO4 Grid Modules',
    tLH: '1. Thermal Chamber Protocol', tLP: 'Sixty commercial 280 Ah prismatic LiFePO4 cells underwent accelerated cycling across 25°C, 35°C, and 45°C chambers at 0.5C charge and 1.0C discharge rates.',
    tRH: '2. SEI Growth Kinetics', tRP: 'Differential voltage analysis confirms loss of lithium inventory at the graphite anode dominates fade over the first 4,000 equivalent full cycles.',
    tblCap: 'Table 1: Capacity Retention and DC Resistance Across Temperatures',
    tblH: ['Chamber Temp', 'Cycles to 80%', 'DCIR Rise (%)', 'Coulombic Eff.'],
    tblR: [['25°C Nominal', '6,450', '+18.4%', '99.94%'], ['35°C Warm', '4,820', '+27.1%', '99.91%'], ['45°C Stress', '3,190', '+41.8%', '99.86%']],
    figTitle: 'State-of-Health Retention Trajectory (%)', figLabels: ['0', '1k', '2k', '3k', '4k', '5k'], figA: [100, 96, 93, 90, 87, 84], figB: [100, 94, 88, 82, 76, 70],
    figCap: 'Figure 1: Capacity retention at 25°C (solid) versus 45°C (dashed) over 5,000 cycles.',
    bLH: '3. Liquid Cooling Takeaway', bLP: 'Maintaining rack inlet coolant between 22°C and 27°C doubles projected stationary storage lifetime while consuming under 1.8% auxiliary energy.',
    bRP: 'Cell-to-cell temperature spread must remain below 3.5°C to avoid premature string balancing limits.',
  },
  {
    lang: 'en', cols: 3, tilt: 0, chart: 'bar', hdrL: 'Alpine Glaciology Bulletin · Vol. 31', hdrR: 'Mass Balance Survey', ftrL: 'High-Altitude Climate Network', ftrR: 'Page 47',
    title: 'Multi-Decadal Mass Balance of Temperate Alpine Glaciers',
    tLH: '1. Ablation Stake Network', tLP: 'Forty-two aluminum ablation stakes drilled across elevations from 2,650 m to 3,420 m measure summer melt and winter snowpack accumulation annually.',
    tMH: '2. Albedo Feedback', tMP: 'Mid-summer Sahara dust deposition lowered bare-ice surface reflectance from 0.34 to 0.22, accelerating August runoff by 28%.',
    tRH: '3. Lidar Validation', tRP: 'Airborne laser altimetry flown every September cross-checks glaciological stake estimates with sub-decimeter elevation precision.',
    tblCap: 'Table 2: Specific Annual Mass Balance (m w.e.) by Elevation Band',
    tblH: ['Elevation Band', '2000-2009', '2010-2019', '2020-2025'],
    tblR: [['2650-2900 m', '-1.42', '-2.08', '-2.95'], ['2900-3150 m', '-0.68', '-1.24', '-1.91'], ['3150-3420 m', '+0.24', '-0.31', '-0.86']],
    figTitle: 'Annual Melt Runoff by Month (Mm³)', figLabels: ['May', 'Jun', 'Jul', 'Aug', 'Sep'], figA: [12, 29, 54, 61, 24], figB: [9, 21, 39, 44, 17],
    figCap: 'Figure 2: Recent 2020-2025 monthly meltwater runoff compared with 2000-2009 baseline.',
    bLH: '4. Hydrological Forecast', bLP: 'Downstream hydropower reservoirs face earlier peak spring inflow and drier late-August baseflow over the coming two decades.',
    bRP: 'Continuous telemetry now streams glacier discharge directly into regional flood forecasting models.',
  },
  {
    lang: 'en', cols: 2, tilt: 2.2, chart: 'scatter', hdrL: 'Astronomical Photometry Notes · Issue 19', hdrR: 'Exoplanet Transits', ftrL: 'Small-Aperture Observatory', ftrR: 'Page 83',
    title: 'Sub-Millimagnitude Differential Photometry Using CMOS Sensors',
    tLH: '1. Defocused Aperture Strategy', tLP: 'Spreading stellar flux across a 14-pixel doughnut PSF suppresses flat-field pixel sensitivity errors and prevents bright-star saturation.',
    tRH: '2. Airmass Detrending', tRP: 'Simultaneous monitoring of six nearby comparison stars of matched spectral index removes second-order atmospheric extinction cleanly.',
    tblCap: 'Table 3: Transit Depth Precision Across Four Target Stars',
    tblH: ['Target Catalog', 'V Mag', 'Exp (s)', 'RMS (ppm)', 'Depth (ppt)'],
    tblR: [['HAT-P-32', '11.3', '45', '840', '22.4 ± 0.3'], ['WASP-52', '12.0', '60', '970', '26.8 ± 0.4'], ['TRES-3', '12.4', '60', '1,120', '27.1 ± 0.5']],
    figTitle: 'Detrended Photometric Scatter (ppm)', figLabels: ['T-2h', 'T-1h', 'Mid', 'T+1h', 'T+2h'], figA: [98, 92, 76, 91, 99], figB: [88, 84, 69, 85, 89],
    figCap: 'Figure 3: Relative flux stability across two consecutive transit nights.',
    bLH: '3. Timing Ephemeris Update', bLP: 'Mid-transit timing uncertainty stayed below 24 seconds, refining orbital period drift bounds for space-telescope scheduling.',
    bRP: 'Open-source calibration scripts process raw FITS stacks automatically before dawn.',
  },
  {
    lang: 'en', cols: 2, tilt: 0, chart: 'donut', hdrL: 'Municipal Recycling Systems · 2026 Report', hdrR: 'Optical Sorting', ftrL: 'Circular Materials Institute', ftrR: 'Page 22',
    title: 'Near-Infrared Hyperspectral Sorting of Mixed Rigid Plastics',
    tLH: '1. Conveyor Belt Throughput', tLP: 'High-speed optical sorters inspect mixed packaging at 3.2 m/s belt speed using 900-1700 nm line-scan cameras and pneumatic air-jet arrays.',
    tRH: '2. Black Polymer Challenge', tRP: 'Carbon-black trays absorb standard NIR illumination; pairing mid-wave infrared reflectance recovers 89% of dark polypropylene trays.',
    tblCap: 'Table 4: Material Purity and Recovery by Resin Stream',
    tblH: ['Polymer Type', 'Belt Share', 'Recovery (%)', 'Bale Purity (%)'],
    tblR: [['Clear PET', '38%', '95.4%', '99.1%'], ['HDPE Natural', '24%', '93.8%', '98.6%'], ['Polypropylene', '21%', '91.2%', '97.4%'], ['PS & Multi-layer', '17%', '78.5%', '91.0%']],
    figTitle: 'Sorted Stream Composition (%)', figLabels: ['PET', 'HDPE', 'PP', 'Other'], figA: [38, 24, 21, 17], figB: null,
    figCap: 'Figure 4: Mass fraction breakdown across four automated optical ejector chutes.',
    bLH: '3. Bale Quality Audit', bLP: 'Automated air-jet timing calibration reduced cross-contamination fines by $42 per metric ton over six months of operation.',
    bRP: 'Weekly spectroscopic recalibration keeps detector drift negligible across winter humidity swings.',
  },
  {
    lang: 'en', cols: 3, tilt: 0, chart: 'flow', hdrL: 'Cardiology Telemetry Engineering · Vol. 8', hdrR: 'Wearable ECG Patches', ftrL: 'Biomedical Sensors Group', ftrR: 'Page 105',
    title: 'Motion-Artifact Suppression in Single-Lead Ambulatory ECG Patches',
    tLH: '1. Baseline Wander Removal', tLP: 'Respiration and walking motion inject 0.1-2.0 Hz drift into chest-mounted electrodes; zero-phase high-pass filters preserve ST-segment morphology.',
    tMH: '2. Tri-Axial Reference', tMP: 'Adaptive least-mean-squares cancellation subtracts correlated skin-stretch noise measured by a co-located 100 Hz MEMS accelerometer.',
    tRH: '3. R-Peak Detector', tRP: 'Fixed-point Pan-Tompkins derivatives achieve 99.6% sensitivity while drawing only 85 microamps on a Cortex-M4 core.',
    tblCap: 'Table 5: Arrhythmia Sensitivity Across Activity Regimes',
    tblH: ['Activity State', 'SNR Gain (dB)', 'R-Peak F1', 'Battery Life'],
    tblR: [['Resting Supine', '+3.1 dB', '99.9%', '14.2 days'], ['Brisk Walking', '+9.4 dB', '99.4%', '13.8 days'], ['Stair Climbing', '+11.2 dB', '98.8%', '13.5 days']],
    figTitle: 'On-Patch ECG Signal Chain', figLabels: ['AFE 250Hz', 'ACC Cancel', 'R-Peak DSP', 'BLE Sync'], figA: [1, 2, 3, 4], figB: null,
    figCap: 'Figure 5: Ultra-low-power signal processing stages executed on wearable patch MCU.',
    bLH: '4. Clinical Usability', bLP: 'False alarm rates dropped by 67% during outpatient walking trials without missing a single paroxysmal atrial fibrillation episode.',
    bRP: 'Encrypted ring buffers store seven full days of raw waveforms locally when phones are out of range.',
  },
  {
    lang: 'en', cols: 2, tilt: 0, chart: 'bar', hdrL: 'Coastal Hydrology Review · Vol. 27', hdrR: 'Estuarine Salinity', ftrL: 'Estuary Monitoring Consortium', ftrR: 'Page 71',
    title: 'Salt-Wedge Intrusion Dynamics During Spring Tide Low-Flow Periods',
    tLH: '1. Stratified Mixing Layer', tLP: 'When river discharge falls below 180 m³/s, dense marine water penetrates twelve kilometers upstream beneath buoyant freshwater outflow.',
    tRH: '2. Intake Gate Scheduling', tRP: 'Real-time conductivity buoys trigger municipal drinking-water intake gates to close automatically whenever salinity exceeds 250 mg/L chloride.',
    tblCap: 'Table 6: Peak Upstream Intrusion Distance by River Discharge',
    tblH: ['River Flow (m³/s)', 'Tidal Range (m)', 'Intrusion (km)', 'Intake Closure (h/day)'],
    tblR: [['420 (Normal)', '2.1', '4.6 km', '0.0 h'], ['220 (Dry)', '2.8', '9.8 km', '3.5 h'], ['135 (Drought)', '3.3', '14.9 km', '8.2 h']],
    figTitle: 'Bottom vs Surface Salinity (PSU)', figLabels: ['Km 2', 'Km 6', 'Km 10', 'Km 14'], figA: [28, 21, 13, 5], figB: [16, 9, 4, 1],
    figCap: 'Figure 6: Vertical salinity stratification along estuarine channel during spring flood tide.',
    bLH: '3. Reservoir Buffering', bLP: 'Pre-filling off-stream storage ponds during ebb tide keeps treated supply uninterrupted throughout peak drought weeks.',
    bRP: 'Coupled hydrodynamic forecasts now provide 72-hour advance salinity alerts to water utilities.',
  },
  {
    lang: 'en', cols: 3, tilt: -1.8, chart: 'line', hdrL: 'Avian Ecology & Bio-Logging · Vol. 12', hdrR: 'Flyway Telemetry', ftrL: 'Migratory Bird Observatory', ftrR: 'Page 39',
    title: 'Solar GPS-GSM Tracking of Coastal Shorebird Stopover Energetics',
    tLH: '1. Lightweight Tag Design', tLP: 'Two-gram solar backpacks transmit fixes every two hours over cellular networks while staying under 2.5% of adult body mass.',
    tMH: '2. Intertidal Staging', tMP: 'Birds refuel on polychaete mudflats for eleven to sixteen days, gaining 42% lean-plus-fat mass before nonstop oceanic crossings.',
    tRH: '3. Tailwind Selection', tRP: 'Departure times correlate strongly with 850 hPa tailwinds exceeding 12 km/h, cutting migratory flight expenditure by a fifth.',
    tblCap: 'Table 7: Nonstop Flight Leg Statistics (N = 34 Tagged Birds)',
    tblH: ['Flyway Leg', 'Mean Dist (km)', 'Flight Time (h)', 'Ground Speed'],
    tblR: [['Southbound Leg 1', '3,840', '64.2', '59.8 km/h'], ['Southbound Leg 2', '4,620', '73.5', '62.9 km/h'], ['Northbound Spring', '5,110', '78.0', '65.5 km/h']],
    figTitle: 'Stopover Mass Gain Over Staging Days (g)', figLabels: ['D1', 'D4', 'D8', 'D12', 'D16'], figA: [185, 204, 232, 258, 274], figB: [182, 196, 214, 231, 248],
    figCap: 'Figure 7: Daily body-mass refueling trajectories in high-food vs disturbed mudflats.',
    bLH: '4. Wetland Conservation', bLP: 'Protecting tidal roost sites within five kilometers of foraging flats cuts unnecessary disturbance flights by half.',
    bRP: 'Cross-border telemetry sharing aligns wetland protection calendars across six coastal nations.',
  },
  {
    lang: 'en', cols: 2, tilt: 0, chart: 'bar', hdrL: 'Grid Micro-Inverter Systems · Vol. 10', hdrR: 'Islanded Microgrids', ftrL: 'Power Electronics Society', ftrR: 'Page 204',
    title: 'Grid-Forming Droop Control for Remote Island Solar-Battery Microgrids',
    tLH: '1. Virtual Inertia Emulation', tLP: 'Unlike grid-following inverters that shut down without utility voltage references, grid-forming units synthesize stable 50 Hz waveforms autonomously.',
    tRH: '2. Seamless Black Start', tRP: 'Frequency-watt droop coordinates four parallel 250 kVA inverters proportionally without requiring high-speed fiber communications.',
    tblCap: 'Table 8: Transient Step-Load Response Under 40% Load Surge',
    tblH: ['Control Mode', 'Freq Nadir (Hz)', 'Voltage Dip (%)', 'Settling Time'],
    tblR: [['Diesel Generator Only', '48.62', '-6.8%', '2.40 s'], ['Grid-Following + Diesel', '49.15', '-4.1%', '1.15 s'], ['Grid-Forming VSM', '49.74', '-1.4%', '0.28 s']],
    figTitle: 'Diesel Fuel Saved by Solar Penetration (%)', figLabels: ['25%', '50%', '75%', '90%'], figA: [22, 46, 71, 86], figB: [18, 38, 59, 72],
    figCap: 'Figure 8: Annual diesel savings with grid-forming inverters (blue) vs spinning-reserve baseline (teal).',
    bLH: '3. Reliability Results', bLP: 'Zero unplanned blackouts occurred across 4,300 operating hours on the island testbed, cutting fuel barge deliveries by 74%.',
    bRP: 'Harmonic distortion stayed below 1.9% THD even with nonlinear cold-storage compressor loads.',
  },
  {
    lang: 'en', cols: 2, tilt: 0, chart: 'scatter', hdrL: 'Deep-Sea Oceanography · Vol. 48', hdrR: 'Hydrothermal Plumes', ftrL: 'Benthic Exploration Trust', ftrR: 'Page 163',
    title: 'Autonomous Underwater Vehicle Mapping of Mid-Ocean Vent Plumes',
    tLH: '1. Acoustic Bathymetry', tLP: 'Flying 45 meters above rugged basalt ridges at 2,800 m depth, multibeam sonar resolves chimney spires down to 40 cm horizontal resolution.',
    tRH: '2. Chemical Anomaly Sniffing', tRP: 'Optical backscatter, redox potential, and dissolved methane sensors detect buoyant plume edges up to 600 meters downstream of active vents.',
    tblCap: 'Table 9: Fluid Properties Across Three Newly Mapped Vent Fields',
    tblH: ['Vent Site', 'Depth (m)', 'Exit Temp (°C)', 'pH', 'Fe/Mn Ratio'],
    tblR: [['Basalt Spire A', '2,740', '348°C', '3.1', '4.2'], ['Ridge Cleft B', '2,890', '312°C', '3.5', '2.8'], ['Diffuse Mound C', '2,815', '64°C', '5.9', '0.6']],
    figTitle: 'Plume Temperature vs Redox Anomaly', figLabels: ['100m', '200m', '300m', '400m', '500m'], figA: [95, 76, 58, 39, 22], figB: [88, 69, 51, 35, 19],
    figCap: 'Figure 9: Downstream decay of thermal and chemical plume anomalies along survey transects.',
    bLH: '3. Adaptive Mission Autonomy', bLP: 'Onboard gradient-ascent logic tripled vent discovery yield per dive compared with pre-programmed lawnmower grids.',
    bRP: 'Complete bathymetric grids are released under public domain for international benthic habitat registries.',
  },

  // 7 Japanese pages
  {
    lang: 'ja', cols: 2, tilt: 0, chart: 'bar', hdrL: '北海道農業気象研究報告 · 第31号', hdrR: '融雪水文解析', ftrL: '寒冷地水資源グループ', ftrR: '18 ページ',
    title: '積雪深レーザー観測に基づく春期融雪流出量の高精度予測',
    tLH: '1. 流域積雪水当量', tLP: '十勝川上流域の 12 地点に設置した超音波積雪計と気象レーダーを組み合わせ、3 月末時点の流域総貯水量を面的に推定した。',
    tRH: '2. 日射・気温複合モデル', tRP: '単純な度日法に長短波放射収支を加えることで、フェーン現象による急激な融雪増水ピークの予測誤差を半減できた。',
    tblCap: '表 1：過去 3 春季における融雪流出ピーク予測精度比較',
    tblH: ['対象年', '実測ピーク (m³/s)', '度日法誤差', '放射収支モデル誤差'],
    tblR: [['2024 年春', '312', '14.8%', '5.2%'], ['2025 年春', '368', '17.2%', '6.1%'], ['2026 年春', '294', '12.5%', '4.4%']],
    figTitle: '月別融雪流出量とダム貯水率', figLabels: ['3月', '4月', '5月', '6月'], figA: [28, 76, 92, 45], figB: [42, 68, 89, 84],
    figCap: '図 1：春期 4 か月間の融雪流入量指数と農業用ダム貯水率推移。',
    bLH: '3. 灌漑計画への活用', bLP: '田植え期の取水配分を 2 週間前に確定できるようになり、渇水年の水稲生育障害リスクが大幅に低減した。',
    bRP: '今後は衛星合成開口レーダーによる湿雪判定を取り入れ、山岳無観測帯の精度をさらに高める。',
  },
  {
    lang: 'ja', cols: 3, tilt: 0, chart: 'line', hdrL: '日本地熱発電技術誌 · 第15巻', hdrR: 'バイナリー発電', ftrL: '再生可能熱エネルギー協会', ftrR: '42 ページ',
    title: '中低温温泉熱を利用した小型バイナリー発電設備の年間稼働評価',
    tLH: '1. 低沸点媒体サイクル', tLP: '源泉温度 92 度の熱水を熱交換器へ導き、沸点の低い有機作動媒体を蒸発させてタービンを駆動する。',
    tMH: '2. スケール付着抑制', tMP: 'シリカ析出を防ぐため熱交換器出口温度を 65 度以上に維持し、連続 8,100 時間の無洗浄運転を達成した。',
    tRH: '3. 温泉旅館との熱カスケード', tRP: '発電後の 65 度温水はそのまま浴用および冬季融雪配管へ供給され、総合熱利用効率は 74% に達する。',
    tblCap: '表 2：季節別発電出力と設備利用率の実績',
    tblH: ['季節', '外気温平均', '正味出力 (kW)', '設備利用率'],
    tblR: [['冬季 (12-2月)', '2.4°C', '118 kW', '94.4%'], ['春秋季', '14.8°C', '104 kW', '83.2%'], ['夏季 (6-8月)', '26.5°C', '89 kW', '71.2%']],
    figTitle: '外気温と正味発電出力の関係 (kW)', figLabels: ['0°C', '8°C', '16°C', '24°C', '30°C'], figA: [122, 114, 103, 92, 84], figB: [118, 110, 99, 88, 80],
    figCap: '図 2：冷却空気温度の変化に伴う正味出力特性（実線：実測、破線：設計）。',
    bLH: '4. 地域自立電源', bLP: '災害停電時でも地域避難所へ 24 時間安定したベースロード電力を供給できる点が自治体から高く評価されている。',
    bRP: 'メンテナンス頻度は年 2 回の軸受点検のみで、小規模自治体でも無理なく運用可能である。',
  },
  {
    lang: 'ja', cols: 2, tilt: 1.6, chart: 'donut', hdrL: '森林生態モニタリング年報', hdrR: '広葉樹林更新調査', ftrL: '中部山岳森林研究所', ftrR: '29 ページ',
    title: '標高帯別ブナ天然林における下層植生回復と防鹿柵の長期効果',
    tLH: '1. 固定調査区の比較', tLP: '標高 900 m から 1,500 m の斜面に設置した防鹿柵内外の 16 プロットを 8 年間追跡し、実生稚樹の生存率を計測した。',
    tRH: '2. 林床光環境の影響', tRP: '倒木ギャップ直下で相対照度が 15% を超える区画では、柵内ブナ稚樹の年間伸長量が柵外の 3.8 倍に達した。',
    tblCap: '表 3：設置 8 年後の防鹿柵内外における種多様性指標',
    tblH: ['調査区画', '出現草本種数', '稚樹密度 (本/m²)', '平均樹高 (cm)'],
    tblR: [['柵内・ギャップ下', '34 種', '6.4', '142 cm'], ['柵内・閉鎖林冠', '22 種', '2.8', '68 cm'], ['柵外・対照区', '11 種', '0.4', '21 cm']],
    figTitle: '柵内再生稚樹の樹種構成比 (%)', figLabels: ['ブナ', 'ミズナラ', 'カエデ類', 'その他'], figA: [44, 26, 18, 12], figB: null,
    figCap: '図 3：防鹿柵内 8 年経過時点における主要高木稚樹の個体数割合。',
    bLH: '3. 維持管理コスト', bLP: '積雪荷重で破損しにくい着脱式ネットの採用により、春先の補修作業時間を従来比 55% 削減できた。',
    bRP: '地域ボランティアと連携した定期巡回体制が長期保全の鍵となっている。',
  },
  {
    lang: 'ja', cols: 2, tilt: 0, chart: 'flow', hdrL: '伝統木造建築保存技術誌', hdrR: '耐震補強解析', ftrL: '信州木造構造研究会', ftrR: '77 ページ',
    title: '歴史的町家建築における伝統仕口と制振ダンパー併用改修の性能',
    tLH: '1. 貫構造の復元力特性', tLP: '釘や金物に頼らず木材同士のめり込み摩擦で地震エネルギーを吸収する貫構造は、大変形時にも急激な脆性破壊を起こしにくい。',
    tRH: '2. 外観保全型補強', tRP: '土壁内部に小型粘弾性ダンパーを隠蔽配置することで、重要伝統的建造物群の街並み景観を損ねず耐震評点を 1.15 以上へ引き上げた。',
    tblCap: '表 4：実大振動台実験における最大層間変形角の比較',
    tblH: ['補強仕様', '入力波 (gal)', '最大変形角', '残留変形'],
    tblR: [['無補強原型', '400 gal', '1 / 18 rad', '大（補修要）'], ['荒壁増打ちのみ', '600 gal', '1 / 32 rad', '中'], ['土壁＋制振併用', '800 gal', '1 / 54 rad', '軽微']],
    figTitle: '伝統町家の非破壊診断・補強手順', figLabels: ['微動計測', '劣化診断', '時刻歴解析', '景観補強'], figA: [1, 2, 3, 4], figB: null,
    figCap: '図 4：外観を保ちながら耐震性能を確保する 4 段階改修フロー。',
    bLH: '3. 施工性と工期', bLP: '居住者が仮住まいへ移転せずに部屋単位で段階施工できるため、空き家再生プロジェクトでの導入事例が拡大している。',
    bRP: '計測データは自治体補助金の技術審査基準資料として公開されている。',
  },
  {
    lang: 'ja', cols: 3, tilt: 0, chart: 'bar', hdrL: '水産養殖工学レビュー · 第9号', hdrR: '牡蠣養殖環境', ftrL: '瀬戸内海洋産業センター', ftrR: '11 ページ',
    title: '湾内溶存酸素ブイ観測を活用した垂下式カキ養殖の歩留まり改善',
    tLH: '1. 夏季貧酸素水塊', tLP: '梅雨明け後の成層発達期には底層付近の溶存酸素が 2 mg/L 未満まで低下し、深層垂下連のへい死リスクが高まる。',
    tMH: '2. リアルタイム警報', tMP: '水深 2 m・5 m・9 m の三層センサーが 10 分間隔でデータを送信し、基準値割れを漁協端末へ即時通知する。',
    tRH: '3. 垂下水深の調整', tRP: '貧酸素兆候を検知した段階でイカダの垂下ロープを 2.5 m 浅層へ巻き上げることで生残率を大幅に改善した。',
    tblCap: '表 5：水深調整運用導入前後の出荷成績比較',
    tblH: ['漁期', '夏季生残率', 'むき身平均重量', '出荷歩留まり'],
    tblR: [['導入前 3 年平均', '68.4%', '16.8 g', '72.1%'], ['導入 1 年目', '81.2%', '18.9 g', '84.5%'], ['導入 2 年目', '85.7%', '19.6 g', '88.3%']],
    figTitle: '水深別 8 月平均溶存酸素量 (mg/L)', figLabels: ['2m', '5m', '7m', '9m'], figA: [6.8, 5.4, 3.6, 1.9], figB: [7.1, 6.2, 5.1, 3.8],
    figCap: '図 5：成層期（青）と鉛直混合期（緑）の水深別溶存酸素プロファイル。',
    bLH: '4. 漁業経営への波及', bLP: '1 イカダあたりの年間水揚げ高が約 18% 向上し、若手生産者のデータ活用定着にもつながった。',
    bRP: '今後はクロロフィル蛍光計を併設し、餌料プランクトン密度に応じた最適な間引き時期を提案する。',
  },
  {
    lang: 'ja', cols: 2, tilt: 0, chart: 'line', hdrL: '茶業試験場研究報告 · 第22号', hdrR: '防霜ファン制御', ftrL: '静岡茶園気象チーム', ftrR: '54 ページ',
    title: '放射冷却夜における茶園防霜ファンの群制御による消費電力削減',
    tLH: '1. 逆転層と凍霜害', tLP: '4 月中旬の一番茶萌芽期に晴天無風が続くと、地表付近の気温が氷点下へ下がる一方、地上 7 m には 3 度前後暖かい空気層が形成される。',
    tRH: '2. 間欠ローテーション運転', tRP: '全 24 基を一斉連続運転する代わりに、葉面温度センサーと連動した 3 分交代制御で受電デマンドピークを 38% 抑制した。',
    tblCap: '表 6：防霜シーズン（4 月 1 日〜5 月 5 日）の電力実績',
    tblH: ['制御方式', '稼働延べ時間', '最大需要電力', '凍霜害発生率'],
    tblR: [['サーモ固定一斉', '64.5 h', '18.4 kW', '0.4%'], ['葉温連動・群制御', '41.2 h', '11.3 kW', '0.2%']],
    figTitle: '放射冷却夜の地上高別温度変化 (°C)', figLabels: ['22時', '0時', '2時', '4時', '6時'], figA: [6.2, 4.4, 3.1, 2.5, 4.8], figB: [3.8, 1.9, 0.7, 0.4, 3.2],
    figCap: '図 6：地上 7 m 暖気層（青）と茶樹摘採面（緑）の夜間温度推移。',
    bLH: '3. 品質と契約電力', bLP: '一番茶の旨味成分テアニン含有量を維持したまま基本電気料金区分を 1 ランク引き下げることに成功した。',
    bRP: '低消費電力無線ノードは単三電池 4 本で 2 シーズン連続稼働する。',
  },
  {
    lang: 'ja', cols: 2, tilt: -1.7, chart: 'scatter', hdrL: '火山防災観測レター · 第13号', hdrR: '噴気ガス連続観測', ftrL: '火山地球化学観測網', ftrR: '8 ページ',
    title: '赤外線分光計を用いた火口近傍二酸化硫黄フラックスの自動算出',
    tLH: '1. 走査型分光ステーション', tLP: '山麓 3 方位に配置した太陽散乱光 UV 分光計が 5 分ごとに噴煙断面を水平走査し、二酸化硫黄の積算濃度を連続測定する。',
    tRH: '2. 風速補正と欠測補完', tRP: '山頂ドップラーライダーで実測した高度別風速ベクトルを乗じることで、雲量変化が大きい日でも放出率の過小評価を抑えた。',
    tblCap: '表 7：静穏期と微小群発地震期のガス放出率統計',
    tblH: ['観測期間', '平均放出量 (t/日)', '最大値 (t/日)', '有効観測率'],
    tblR: [['静穏期 (1-4月)', '185 t/日', '310 t/日', '92.4%'], ['活動活発期 (5月)', '640 t/日', '1,120 t/日', '89.7%'], ['収束期 (6-8月)', '240 t/日', '390 t/日', '94.1%']],
    figTitle: '噴煙高度と SO2 放出フラックス相関', figLabels: ['400m', '600m', '800m', '1000m', '1200m'], figA: [21, 35, 58, 79, 92], figB: [18, 29, 49, 68, 81],
    figCap: '図 7：噴煙上昇高度と走査型分光計による日放出量指数の散布図。',
    bLH: '3. 防災情報共有', bLP: '自動算出値は 15 分遅延以内で関係自治体および登山道監視センターへ配信され、立入規制判断の客観指標となっている。',
    bRP: '耐腐食チタン筐体の採用により酸性霧環境下でも 3 年間の無故障稼働を継続中である。',
  },
];

function buildTableFigPages() {
  const pages = [];
  let seq = 66;
  const palettes = [
    ['#1d4ed8', '#0f766e', '#d97706', '#6d28d9'],
    ['#0369a1', '#b45309', '#15803d', '#be123c'],
    ['#334155', '#2563eb', '#059669', '#ea580c'],
    ['#0f766e', '#4f46e5', '#ca8a04', '#dc2626'],
  ];

  for (let i = 0; i < TABLE_FIG_SPECS.length; i++) {
    const s = TABLE_FIG_SPECS[i];
    const id = `tr-${pad3(seq++)}`;
    const is3 = s.cols === 3;
    const isSkew = Math.abs(s.tilt) > 0.1;
    const w = is3 ? 1240 : 1180;
    const h = isSkew ? 1580 : 1540;
    const pal = palettes[i % palettes.length];
    const fontFamily = s.lang === 'ja'
      ? '"Hiragino Sans", "Hiragino Kaku Gothic ProN", sans-serif'
      : (s.lang === 'zh'
        ? (s.hant ? '"PingFang TC", "Songti TC", sans-serif' : '"PingFang SC", "Songti SC", sans-serif')
        : 'Georgia, "Helvetica Neue", serif');

    const figW = is3 ? 520 : 480;
    const figH = 185;
    const svgHtml = renderSvgFigure(s.chart, s.figTitle, s.figLabels, s.figA, s.figB, figW, figH, pal);

    let ord = 0;
    const oTitle = ord++;
    const topBand = is3 ? `<div class="cols3">
      <div class="col">
        <h2 data-gt-id="tlh" data-gt-label="title" data-gt-order="${ord++}" data-gt-anchor="${escHtml(s.tLH)}">${escHtml(s.tLH)}</h2>
        <p data-gt-id="tlp" data-gt-label="text" data-gt-order="${ord++}" data-gt-anchor="${escHtml(s.tLP.slice(0, 26))}">${escHtml(s.tLP)}</p>
      </div>
      <div class="col">
        <h2 data-gt-id="tmh" data-gt-label="title" data-gt-order="${ord++}" data-gt-anchor="${escHtml(s.tMH)}">${escHtml(s.tMH)}</h2>
        <p data-gt-id="tmp" data-gt-label="text" data-gt-order="${ord++}" data-gt-anchor="${escHtml(s.tMP.slice(0, 26))}">${escHtml(s.tMP)}</p>
      </div>
      <div class="col">
        <h2 data-gt-id="trh" data-gt-label="title" data-gt-order="${ord++}" data-gt-anchor="${escHtml(s.tRH)}">${escHtml(s.tRH)}</h2>
        <p data-gt-id="trp" data-gt-label="text" data-gt-order="${ord++}" data-gt-anchor="${escHtml(s.tRP.slice(0, 26))}">${escHtml(s.tRP)}</p>
      </div>
    </div>` : `<div class="cols2">
      <div class="col">
        <h2 data-gt-id="tlh" data-gt-label="title" data-gt-order="${ord++}" data-gt-anchor="${escHtml(s.tLH)}">${escHtml(s.tLH)}</h2>
        <p data-gt-id="tlp" data-gt-label="text" data-gt-order="${ord++}" data-gt-anchor="${escHtml(s.tLP.slice(0, 26))}">${escHtml(s.tLP)}</p>
      </div>
      <div class="col">
        <h2 data-gt-id="trh" data-gt-label="title" data-gt-order="${ord++}" data-gt-anchor="${escHtml(s.tRH)}">${escHtml(s.tRH)}</h2>
        <p data-gt-id="trp" data-gt-label="text" data-gt-order="${ord++}" data-gt-anchor="${escHtml(s.tRP.slice(0, 26))}">${escHtml(s.tRP)}</p>
      </div>
    </div>`;

    const tblCapOrd = ord++;
    const tblOrd = ord++;
    const bLHOrd = ord++;
    const bLPOrd = ord++;
    const figOrd = ord++;
    const fCapOrd = ord++;
    const bRPOrd = ord++;

    const innerHtml = `
      <div class="hdr" data-gt-id="hdr1" data-gt-label="header" data-gt-order="-1" data-gt-anchor="${escHtml(s.hdrL)}">
        <span>${escHtml(s.hdrL)}</span><span>${escHtml(s.hdrR)}</span>
      </div>
      <h1 data-gt-id="t1" data-gt-label="title" data-gt-order="${oTitle}" data-gt-anchor="${escHtml(s.title)}">${escHtml(s.title)}</h1>
      ${topBand}
      <div class="cap" data-gt-id="tcap1" data-gt-label="caption" data-gt-order="${tblCapOrd}" data-gt-anchor="${escHtml(s.tblCap.slice(0, 28))}">${escHtml(s.tblCap)}</div>
      <table data-gt-id="tbl1" data-gt-label="table" data-gt-order="${tblOrd}" data-gt-anchor="${escHtml(s.tblR[0][0])}">
        <thead><tr>${s.tblH.map((x) => `<th>${escHtml(x)}</th>`).join('')}</tr></thead>
        <tbody>${s.tblR.map((r) => `<tr>${r.map((c) => `<td>${escHtml(c)}</td>`).join('')}</tr>`).join('')}</tbody>
      </table>
      <div class="cols2 bot">
        <div class="col">
          <h2 data-gt-id="blh" data-gt-label="title" data-gt-order="${bLHOrd}" data-gt-anchor="${escHtml(s.bLH)}">${escHtml(s.bLH)}</h2>
          <p data-gt-id="blp" data-gt-label="text" data-gt-order="${bLPOrd}" data-gt-anchor="${escHtml(s.bLP.slice(0, 26))}">${escHtml(s.bLP)}</p>
          <p data-gt-id="brp" data-gt-label="text" data-gt-order="${bRPOrd}" data-gt-anchor="${escHtml(s.bRP.slice(0, 26))}">${escHtml(s.bRP)}</p>
        </div>
        <div class="col">
          <div class="fig-box" data-gt-id="fig1" data-gt-label="figure" data-gt-order="${figOrd}" data-gt-anchor="">${svgHtml}</div>
          <div class="cap" data-gt-id="fcap1" data-gt-label="caption" data-gt-order="${fCapOrd}" data-gt-anchor="${escHtml(s.figCap.slice(0, 28))}">${escHtml(s.figCap)}</div>
        </div>
      </div>
      <div class="ftr" data-gt-id="ftr1" data-gt-label="footer" data-gt-order="-1" data-gt-anchor="${escHtml(s.ftrL)}">
        <span>${escHtml(s.ftrL)}</span><span>${escHtml(s.ftrR)}</span>
      </div>`;

    const bg = i % 3 === 0 ? '#ffffff' : '#fcfbf8';
    const bodyStyle = isSkew
      ? `width:${w}px;height:${h}px;background:#e5e7eb;padding:64px 66px;overflow:hidden;font-family:${fontFamily};`
      : `width:${w}px;height:${h}px;background:${bg};color:#161616;font-family:${fontFamily};padding:38px 50px;overflow:hidden;display:flex;flex-direction:column;`;

    pages.push({
      id,
      group: 'cjk_en_tables',
      category: `${s.lang}_${s.cols}col_span_table_fig`,
      lang: s.lang,
      viewport: { width: w, height: h },
      description: `${s.lang.toUpperCase()} ${s.cols}-col report with full-width spanning table, ${s.chart} SVG figure, captions, header, and footer`,
      html: `<!doctype html><html><head><meta charset="utf-8"><style>
        * { box-sizing: border-box; margin: 0; padding: 0; }
        body { ${bodyStyle} }
        .sheet { width:${w - 132}px; height:${h - 128}px; background:${bg}; border:1px solid #cbd5e1; box-shadow:0 4px 14px rgba(0,0,0,0.08); padding:34px 42px; transform:rotate(${s.tilt}deg); transform-origin:center center; display:flex; flex-direction:column; color:#161616; }
        .hdr { display:flex; justify-content:space-between; font-size:12px; color:#555; border-bottom:1.5px solid ${pal[0]}; padding-bottom:6px; margin-bottom:16px; }
        h1 { font-size:22.5px; line-height:1.3; text-align:center; margin-bottom:16px; color:#0f172a; }
        .cols2 { display:grid; grid-template-columns:1fr 1fr; gap:32px; margin-bottom:16px; align-items:start; }
        .cols3 { display:grid; grid-template-columns:1fr 1fr 1fr; gap:24px; margin-bottom:16px; align-items:start; }
        .col h2 { font-size:15.5px; color:${pal[0]}; margin-bottom:8px; }
        .col p { font-size:14px; line-height:1.66; margin-bottom:12px; text-align:justify; }
        .cap { font-size:13px; font-weight:700; color:#1e293b; text-align:center; margin-bottom:6px; }
        table { width:100%; border-collapse:collapse; font-size:13.5px; margin-bottom:18px; }
        th { background:${pal[0]}; color:#fff; padding:8px 10px; text-align:left; border:1px solid #334155; }
        td { padding:7px 10px; border:1px solid #cbd5e1; }
        tr:nth-child(even) td { background:#f8fafc; }
        .fig-box { border:1px solid #cbd5e1; background:#ffffff; padding:8px; text-align:center; margin-bottom:6px; }
        .ftr { margin-top:auto; padding-top:8px; border-top:1px solid #cbd5e1; display:flex; justify-content:space-between; font-size:12px; color:#555; }
      </style></head><body>${isSkew ? `<div class="sheet">${innerHtml}</div>${GRAIN_SVG}` : innerHtml}</body></html>`,
    });
  }
  return pages;
}

// ─── GROUP 4: 15 Pages — Japanese Vertical-RL Sidebar + Horizontal Main Content ───

const JA_VERT_SPECS = [
  {
    side: 'left', wide: false, tilt: 0, theme: ['#fff7ed', '#fdba74', '#9a3412', '#0f766e'],
    hdrL: '京都伝統工芸技術報 · 第42号', hdrR: '登り窯焼成記録', ftrL: '陶芸保存資料室', ftrR: '1 / 15 ページ',
    vTitle: '窯変釉薬の秘訣', vText1: '松割木をくべる温度曲線と還元雰囲気の微妙な揺らぎが、器肌に深い翠色の窯変を生み出します。',
    mTitle: '1. 薪窯焼成における炉内温度分布と還元制御の実測',
    lH: '左段：炉内熱電対計測', lP: '第一焼成室から第三焼成室まで六か所に白金熱電対を配置し、三十六時間にわたり一分間隔で昇温カーブを連続記録した。',
    rH: '右段：還元開始の判断', rP: '摂氏九百五十度付近で煙道ダンパーを絞り込むことで、酸化鉄が二価へ還元され青磁調の落ち着いた発色が安定する。',
    tblCap: '表 1：焼成段階別の標準昇温速度と燃料投入量',
    tblH: ['焼成段階', '温度帯 (°C)', '所要時間', '赤松薪投入量'],
    tblR: [['あぶり乾燥', '20 - 300°C', '8 時間', '120 kg'], ['中火昇温', '300 - 950°C', '14 時間', '380 kg'], ['攻め還元', '950 - 1,280°C', '14 時間', '540 kg']],
    note: '補記：本計測記録は若手陶工の技能継承テキストとして無償公開されており、地域窯元の共同窯運用に活用されている。',
  },
  {
    side: 'right', wide: false, tilt: 0, theme: ['#eff6ff', '#93c5fd', '#1e40af', '#0369a1'],
    hdrL: '東北電波天文台ニュース · 第19号', hdrR: '干渉計観測特集', ftrL: '仙台宇宙観測所', ftrR: '2 / 15 ページ',
    vTitle: '星間分子雲の観測', vText1: 'ミリ波帯の微弱なスペクトル線を捉えることで、星の誕生現場における低温ガスの運動速度が精密に判明します。',
    mTitle: '2. 寒冷地パラボラ鏡面の熱変形補正と指向精度',
    lH: '左段：冬季日射による歪み', lP: '晴天の早朝には太陽に面したアルミパネルだけが急速に膨張し、サブミリ波観測では数秒角の指向ずれを引き起こす。',
    rH: '右段：光ファイバひずみ補正', rP: '主鏡背面 48 点の温度計からリアルタイムに副鏡位置を微調整し、指向誤差を 1.2 秒角以内に抑え込んだ。',
    tblCap: '表 2：受信帯域別の開口効率とシステム雑音温度',
    tblH: ['観測バンド', '中心周波数', '開口効率', '雑音温度 (K)'],
    tblR: [['Band 3', '100 GHz', '72.4%', '48 K'], ['Band 6', '230 GHz', '66.1%', '84 K'], ['Band 7', '345 GHz', '58.9%', '132 K']],
    note: '観測メモ：大気水蒸気量 1.0 mm 以下の好条件夜は全体の約 22% に限られるため、自動スケジューラによる動的切替が重要である。',
  },
  {
    side: 'left', wide: true, tilt: 0, theme: ['#f0fdf4', '#86efac', '#166534', '#15803d'],
    hdrL: '金沢工芸アーカイブ · 2026年秋号', hdrR: '縁付金箔の製法', ftrL: '北陸文化財技術会', ftrR: '3 / 15 ページ',
    vTitle: '澄打から箔打まで', vText1: '手漉き雁皮紙に灰汁と柿渋を馴染ませた箔打紙の間で、純金は一万分の一ミリメートルの薄さまで均一に打ち延ばされます。',
    vText2: '季節ごとの湿度変化を見極めて紙の含水率を整える仕込み工程こそが、破れのない美しい光沢を生む要です。',
    mTitle: '3. 縁付金箔製造工程の温湿度管理と品質検査',
    lH: '左段：打紙仕込みの自動化支援', lP: '熟練職人の勘に頼ってきた紙の乾燥度合いを非接触赤外線水分計で数値化し、梅雨時期の張り付き不良を半減させた。',
    rH: '右段：透過光ピンホール検査', rP: '暗箱内で背面から均一光を当ててカメラ撮影し、直径 0.1 mm 以上の微細欠損を自動等級分けする仕組みを導入した。',
    tblCap: '表 3：等級別の厚さ公差と建築修復用途',
    tblH: ['箔等級', '平均膜厚 (nm)', 'ピンホール許容', '主な適用部位'],
    tblR: [['特選四号色', '110 nm', '0 個/枚', '国宝仏像・屏風'], ['並選一号色', '100 nm', '2 個以下', '社寺建築外装'], ['工芸用二号', '95 nm', '5 個以下', '漆器蒔絵・工芸品']],
    note: '記録注記：縁付金箔製造技術はユネスコ無形文化遺産に登録されており、原料楮・雁皮の安定確保が課題となっている。',
  },
  {
    side: 'right', wide: false, tilt: 1.8, theme: ['#fefce8', '#fde047', '#854d0e', '#b45309'],
    hdrL: '長崎造船史料館だより · 第88号', hdrR: '近代乾ドック保全', ftrL: '海事遺産保存協会', ftrR: '4 / 15 ページ',
    vTitle: '石造ドックの軌跡', vText1: '明治期に築かれた花崗岩積みの大型乾ドックは、百五十年近く経過した現在も排水ポンプを更新しながら現役で稼働しています。',
    mTitle: '4. 歴史的石積護岸の目地劣化診断と水中補修工法',
    lH: '左段：音響トモグラフィ検査', lP: '干潮時に石材背面の空洞化を弾性波探査で点検し、海水浸透に伴う裏込め砕石の流出箇所を早期に特定した。',
    rH: '右段：石灰系注入材の選定', rP: '当時の漆喰目地と強度・透水性が近い天然水硬性石灰モルタルを採用し、石材角部の凍害剥離を防いでいる。',
    tblCap: '表 4：区画別の変位計測結果（2021-2026年）',
    tblH: ['計測区画', '累計水平変位', '湧水量 (L/分)', '健全度判定'],
    tblR: [['渠口ゲート側', '1.4 mm', '12.5', '健全'], ['中央側壁部', '0.8 mm', '6.2', '健全'], ['渠頭半円部', '1.9 mm', '15.1', '要経過観察']],
    note: '見学案内：保全工事の合間に開催される週末見学会では、排水後の渠底階段から石積構造を間近に観察できる。',
  },
  {
    side: 'left', wide: false, tilt: 0, theme: ['#f0f9ff', '#7dd3fc', '#075985', '#0284c7'],
    hdrL: '沖縄沿岸生態系レポート · 第14号', hdrR: '海草藻場再生', ftrL: '亜熱帯海洋保全室', ftrR: '5 / 15 ページ',
    vTitle: 'ブルーカーボン調査', vText1: '遠浅の砂地に広がるリュウキュウスガモの藻場は、稚魚の隠れ家になると同時に海底堆積物へ大量の炭素を長期貯留します。',
    mTitle: '5. 亜熱帯干潟における海草移植マットの定着率と炭素固定量',
    lH: '左段：生分解性ヤシ繊維マット', lP: '波浪で種子が流出しやすい砂浜にヤシ繊維製メッシュを固定し、地下茎の初期伸長を六か月間保護した。',
    rH: '右段：堆積物コア分析', rP: '移植三年後の海底表層三十センチを採取した結果、無植生対照区と比べて有機炭素密度が 1.7 倍へ増加していた。',
    tblCap: '表 5：水深別海草マット定着率と年間炭素貯留量',
    tblH: ['移植水深', '1年後定着率', '3年後被度', '炭素貯留 (tC/ha/年)'],
    tblR: [['潮間帯下部 (0.8 m)', '78.5%', '84.0%', '1.42'], ['浅海域 (2.0 m)', '86.2%', '91.5%', '1.88'], ['深場縁辺 (4.0 m)', '61.0%', '67.4%', '1.05']],
    note: '保全所見：赤土流出対策と藻場移植を同時に進めることで、透明度の回復と定着率向上が相乗的に得られた。',
  },
  {
    side: 'right', wide: true, tilt: 0, theme: ['#fdf2f8', '#f9a8d4', '#9d174d', '#be185d'],
    hdrL: '新潟水稲育種研究月報 · 第31号', hdrR: '高温登熟耐性', ftrL: '北陸作物遺伝センター', ftrR: '6 / 15 ページ',
    vTitle: '猛暑に強い稲づくり', vText1: '出穂後二十日間の夜間最低気温が二十五度を超えると、胚乳デンプン粒の充填が不均一になり白未熟粒が急増します。',
    vText2: '遺伝子マーカー選抜によって高温登熟耐性座を導入した新系統は、猛暑年でも一等米比率九割以上を維持しました。',
    mTitle: '6. 高温登熟耐性イネ系統の収量性および食味官能評価',
    lH: '左段：出穂期分散と水管理', lP: '田植時期を十日遅らせる晩植栽培と夜間掛け流し灌漑を併用し、穂周辺の微気象温度を平均 1.6 度低下させた。',
    rH: '右段：アミロース含量の安定性', rP: '高温年次でも粘りと甘みの指標となるアミロース比率が 17.5% 前後に留まり、炊飯食味スコアは従来品種と同等だった。',
    tblCap: '表 6：2025年猛暑条件下での系統別玄米品質',
    tblH: ['供試系統', '精玄米重 (kg/10a)', '整粒歩合', '白未熟粒率'],
    tblR: [['従来対照品種', '528', '68.4%', '21.8%'], ['改良系統 A-12', '562', '86.9%', '6.4%'], ['改良系統 B-07', '554', '89.2%', '4.9%']],
    note: '普及見通し：種子増殖圃場での採種は順調に推移しており、次年度から管内五地区での実証栽培へ移行する予定。',
  },
  {
    side: 'left', wide: false, tilt: -1.6, theme: ['#f5f3ff', '#c4b5fd', '#5b21b6', '#6d28d9'],
    hdrL: '神戸港湾ロジスティクス通信', hdrR: 'モーダルシフト分析', ftrL: '瀬戸内内航海運研究会', ftrR: '7 / 15 ページ',
    vTitle: '内航フェリーの復権', vText1: '長距離トラック運転手の労働時間上限規制を契機に、荷台のみを船積みする無人シャーシ航送の需要が急拡大しています。',
    mTitle: '7. 関西〜九州間 RORO 船輸送における CO2 削減効果と定時性',
    lH: '左段：港頭待合時間の短縮', lP: '事前予約ゲートシステムとナンバープレート自動認識の導入により、トレーラー搬入受付時間は従来の 18 分から 4 分へ短縮された。',
    rH: '右段：荷主別の環境負荷低減', rP: '片道 550 km を陸送から海上航送へ切り替えた場合、大型トラック一台あたりの二酸化炭素排出量は 68% 削減される。',
    tblCap: '表 7：輸送モード別の所要時間・コスト・排出量比較',
    tblH: ['輸送手段', 'ドア間所要時間', 'CO2 排出 (kg/t)', '定時到着率'],
    tblR: [['高速道路直行', '11.5 時間', '64.2', '95.8%'], ['RORO 船無人航送', '14.0 時間', '20.5', '98.4%'], ['鉄道コンテナ併用', '13.2 時間', '14.8', '96.9%']],
    note: '運用所感：荒天欠航リスクに備えた鉄道・陸送との代替予約連携を整備したことで、生鮮食品荷主の利用も増加している。',
  },
  {
    side: 'right', wide: false, tilt: 0, theme: ['#ecfeff', '#67e8f9', '#155e75', '#0e7490'],
    hdrL: '讃岐製麺工学ノート · 第11号', hdrR: '国産小麦製粉特性', ftrL: '四国食品加工研究所', ftrR: '8 / 15 ページ',
    vTitle: '茹で伸びを防ぐ配合', vText1: '中力小麦のタンパク質含量とデンプン糊化特性を精密に調整することで、滑らかな表面と弾力ある噛み心地が両立します。',
    mTitle: '8. 熟成温度および加水率が手延べ麺の粘弾性に与える影響',
    lH: '左段：二段階低温熟成', lP: '練り上げた生地を摂氏 12 度で二時間、さらに 8 度で十二時間寝かせることで、グルテン網目構造が均一に発達する。',
    rH: '右段：引張破断試験の結果', rP: '加水率 46% かつ塩分 4.0% の条件で最大破断応力と伸び率のバランスが最良となり、茹で上げ十分後もコシを維持した。',
    tblCap: '表 8：加水率別の麺帯物性および官能評価スコア',
    tblH: ['加水率', '熟成温度', '破断応力 (kPa)', '官能総合点'],
    tblR: [['43%', '12°C', '48.2', '7.8 / 10'], ['46%', '10°C', '54.6', '9.1 / 10'], ['49%', '8°C', '41.9', '8.2 / 10']],
    note: '品質指針：季節ごとの室温変化に合わせて塩水濃度を 0.5% 刻みで微調整する管理表が製造現場で定着している。',
  },
  {
    side: 'left', wide: true, tilt: 0, theme: ['#fffbeb', '#fcd34d', '#92400e', '#b45309'],
    hdrL: '松本木工デザイン年報 · 第7巻', hdrR: '曲木加工と乾燥', ftrL: 'アルプス木材加工センター', ftrR: '9 / 15 ページ',
    vTitle: '蒸気曲げの技と科学', vText1: '広葉樹ブナやナラの無垢材を飽和水蒸気で軟化させて曲げる伝統技法は、木目を断ち切らずに高い強度を実現します。',
    vText2: '曲げ加工後のスプリングバック量を抑えるためには、型枠固定中の含水率を八パーセントまで緩やかに落とす乾燥管理が欠かせません。',
    mTitle: '9. 広葉樹小径材のマイクロ波予備加熱を併用した曲木歩留まり向上',
    lH: '左段：割れ不良の主要因', lP: '従来の蒸気箱単独加熱では板厚 35 mm を超える部材の中心部昇温が遅れ、曲げ外側の引張割れ率が 14% に達していた。',
    rH: '右段：複合加熱による改善', rP: '二分間のマイクロ波内部加熱の直後に蒸気養生を行うことで、中心温度が 98 度へ均一到達し割れ不良を 2.4% まで低減できた。',
    tblCap: '表 9：加熱方式別の最小曲げ半径と製品歩留まり',
    tblH: ['加熱方式', '処理時間', '最小曲げ半径', '合格歩留まり'],
    tblR: [['蒸気単独 (45分)', '45 分', '260 mm', '85.8%'], ['マイクロ波併用', '18 分', '210 mm', '97.6%']],
    note: '地域産業連携：間伐材の家具部材化が進んだことで、林業組合の丸太買取単価も前年比 12% 上昇した。',
  },
  {
    side: 'right', wide: false, tilt: 0, theme: ['#f8fafc', '#cbd5e1', '#1e293b', '#334155'],
    hdrL: '名古屋産業ロボット実務誌 · 第23号', hdrR: '力覚制御組立', ftrL: '中部精密機械技術会', ftrR: '10 / 15 ページ',
    vTitle: '微細嵌合の自動化', vText1: '公差十マイクロメートルの金属軸と軸受を傷つけず挿入するため、六軸力覚センサを用いたインピーダンス制御が広く導入されています。',
    mTitle: '10. 高剛性ロボット手首におけるインピーダンス追従制御のサイクル短縮',
    lH: '左段：かじり現象の回避', lP: '位置制御だけでは 0.05 mm の心ずれでも過大な横力が発生して部品が噛み込むが、螺旋探索軌道と力制御の併用で解消した。',
    rH: '右段：量産ラインでの稼働実績', rP: '一工程あたりの挿入時間は 3.4 秒から 1.9 秒へ短縮され、連続五万回試験でのかじり停止はゼロ件だった。',
    tblCap: '表 10：制御方式別の挿入成功率と平均サイクル時間',
    tblH: ['制御方式', '平均時間 (s)', '最大接触力 (N)', '5万回成功率'],
    tblR: [['位置制御のみ', '2.8 s', '68.4 N', '94.20%'], ['螺旋＋力覚制御', '1.9 s', '8.6 N', '100.00%']],
    note: '現場導入メモ：治具摩耗に伴う基準位置ドリフトも挿入完了時の力覚ログから自動補正できるため、再ティーチング工数が激減した。',
  },
  {
    side: 'left', wide: false, tilt: 0, theme: ['#fef2f2', '#fca5a5', '#991b1b', '#b91c1c'],
    hdrL: '奈良公園自然保護だより · 第51号', hdrR: '植生と野生動物', ftrL: '古都緑地保全財団', ftrR: '11 / 15 ページ',
    vTitle: '芝地保全の循環', vText1: '千年以上の歴史を持つシバ草原は、適度な採食と踏みつけによって背の高い雑草の侵入が抑えられ、独特の景観が保たれています。',
    mTitle: '11. 都市隣接緑地における草地バイオマスと踏圧管理の季節評価',
    lH: '左段：ドローン正規化植生指数', lP: '毎月一度マルチスペクトルカメラで全域 50 ヘクタールを空撮し、裸地化が進行した歩道沿いの区画を早期特定している。',
    rH: '右段：輪換養生による回復', rP: '春先の萌芽期に四週間だけ立入誘導ロープを設置する輪換養生により、芝密度は前年比 28% 回復した。',
    tblCap: '表 11：管理区画別の年間平均芝被覆率',
    tblH: ['緑地区画', '2024 被覆率', '2026 被覆率', '養生期間'],
    tblR: [['中央大芝生', '76.4%', '88.1%', '年 4 週間'], ['参道東側縁', '61.2%', '79.5%', '年 6 週間'], ['林縁緩衝帯', '89.0%', '91.2%', 'なし']],
    note: '啓発活動：来園者向けの多言語案内看板を分かりやすい図解へ刷新したところ、養生ロープ内への誤進入が七割減少した。',
  },
  {
    side: 'right', wide: true, tilt: 2.0, theme: ['#ecfdf5', '#6ee7b7', '#065f46', '#047857'],
    hdrL: '九州小水力発電推進レポート', hdrR: '農業用水路活用', ftrL: '地域エネルギー協議体', ftrR: '12 / 15 ページ',
    vTitle: '用水路からの電力', vText1: '落差わずか三メートルの農業用幹線水路でも、開放型らせん水車を設置すれば魚類や落ち葉を通過させながら連続発電できます。',
    vText2: '発電収益は土地改良区の老朽ゲート補修費へ充当され、農家の水利負担金軽減に直結する好循環を生み出しています。',
    mTitle: '12. 低落差らせん水車発電所の年間発電量と除塵メンテナンス実績',
    lH: '左段：落葉期の流量低下対策', lP: '秋期の枯葉詰まりを防ぐ緩傾斜バースクリーンと自動掻き上げ装置を組み合わせ、巡回清掃を週三回から月二回へ減らした。',
    rH: '右段：売電収支と投資回収', rP: '年間発電量は 268 MWh に達し、初期建設費は補助金活用を含め 6.8 年で回収見込みとなっている。',
    tblCap: '表 12：四半期別発電実績と水路平均流量',
    tblH: ['四半期', '平均流量 (m³/s)', '発電電力量 (MWh)', '稼働率'],
    tblR: [['4-6月（灌漑期）', '1.85', '84.2', '98.1%'], ['7-9月（盛夏期）', '1.92', '88.6', '97.5%'], ['10-3月（非灌漑）', '0.96', '95.4', '95.8%']],
    note: '地域還元：隣接する集落公民館へ非常用コンセント盤を引き込み、台風停電時の携帯電話充電拠点としても整備した。',
  },
  {
    side: 'left', wide: false, tilt: 0, theme: ['#eff6ff', '#bfdbfe', '#1d4ed8', '#2563eb'],
    hdrL: '瀬戸内離島医療ネットワーク報', hdrR: '遠隔エコー診断', ftrL: '島嶼地域医療センター', ftrR: '13 / 15 ページ',
    vTitle: '海を越える診療支援', vText1: '医師常駐が難しい人口二百人未満の離島診療所でも、高速無線回線を介したリアルタイム超音波画像共有で専門医の助言が得られます。',
    mTitle: '13. 離島診療所における遠隔腹部エコー読影の診断一致率と搬送削減',
    lH: '左段：動画圧縮と画質評価', lP: '医療用グレースケール最適化プロファイルにより、上り帯域 4 Mbps 環境でも胆石や腹水の微細エコー像を劣化なく伝送できた。',
    rH: '右段：不要な救急艇出動の抑制', rP: '本土専門医との即時カンファレンス導入後、夜間緊急船搬送件数は年間 19 件から 11 件へ減少し高齢患者の負担が軽減された。',
    tblCap: '表 13：遠隔読影導入前後 2 年間の診療指標比較',
    tblH: ['評価指標', '導入前', '導入後', '変化'],
    tblR: [['初回診断一致率', '84.2%', '96.5%', '+12.3 pt'], ['夜間緊急搬送件数', '19 件/年', '11 件/年', '-42.1%'], ['平均診療待機時間', '46 分', '18 分', '-60.9%']],
    note: '情報保護：全映像ストリームは端末間暗号化され、診療終了後に中継サーバへ一切録画を残さない運用を徹底している。',
  },
  {
    side: 'right', wide: false, tilt: 0, theme: ['#faf5ff', '#d8b4fe', '#6b21a8', '#7e22ce'],
    hdrL: '倉敷繊維試験所テクニカルレター', hdrR: '再生綿糸物性', ftrL: '繊維循環技術コンソーシアム', ftrR: '14 / 15 ページ',
    vTitle: '裁断くずを再び糸へ', vText1: '縫製工場で発生する未染色デニムの裁断端材を反毛機で丁寧に解きほぐし、長繊維バージン綿と混紡することで強度を回復します。',
    mTitle: '14. 裁断端材由来リサイクル綿混紡糸の引張強度と毛羽抑制',
    lH: '左段：短繊維除去の最適化', lP: '反毛工程の針布ゲージと送風圧を微調整し、繊維長 12 mm 未満の極短繊維を分別除去することで紡績時の糸切れを六割抑えた。',
    rH: '右段：水使用量ライフサイクル評価', rP: '再生綿を 40% 配合した 12 オンス織物は、新綿 100% 品と比べ製造工程の淡水消費量を 36% 削減できると試算された。',
    tblCap: '表 14：再生綿混率別の単糸強度および毛羽指数',
    tblH: ['再生綿混率', '単糸強度 (cN/tex)', '伸度 (%)', '毛羽指数'],
    tblR: [['0%（バージン対照）', '18.4', '6.8%', '4.2'], ['30% 混紡', '16.9', '6.4%', '4.9'], ['50% 混紡', '15.1', '5.9%', '6.1']],
    note: '製品化状況：30% 混紡生地は業務用ワークウェアの耐摩耗基準を余裕で満たし、国内十社以上のユニフォームに採用されている。',
  },
  {
    side: 'left', wide: false, tilt: 0, theme: ['#fff7ed', '#fed7aa', '#c2410c', '#ea580c'],
    hdrL: '函館水産加工技術だより · 第27号', hdrR: '昆布乾燥省エネ', ftrL: '道南沿岸産業研究所', ftrR: '15 / 15 ページ',
    vTitle: 'ヒートポンプ除湿乾燥', vText1: '天候に左右されやすい天日干しを補完するため、低温除湿ヒートポンプ乾燥庫を活用して旨味成分と色艶を均一に仕上げます。',
    mTitle: '15. 真昆布の低温除湿乾燥における重油削減効果とグルタミン酸保持',
    lH: '左段：40度低温循環の利点', lP: '従来の重油ボイラー熱風乾燥（65度）で起きやすかった葉縁の焦げや褐変を抑え、濃い緑黒色の上級等級比率を 19 ポイント高めた。',
    rH: '右段：燃料費と二酸化炭素削減', rP: '乾燥一回あたりのエネルギーコストは重油方式比で 44% 低下し、濃霧が続く七月の収穫ピークでも計画的な出荷が可能になった。',
    tblCap: '表 15：乾燥方式別の品質等級比率と燃料コスト',
    tblH: ['乾燥方式', '乾燥温度', '1等昆布比率', 'コスト指数'],
    tblR: [['重油熱風ボイラー', '65°C', '58.0%', '100'], ['ヒートポンプ除湿', '40°C', '77.4%', '56']],
    note: '普及支援：漁協共同乾燥施設への導入マニュアルを改訂し、乾燥庫内棚段ごとの風速均一化ガイドラインを追加した。',
  },
];

function buildJaVerticalPages() {
  const pages = [];
  let seq = 91;

  for (let i = 0; i < JA_VERT_SPECS.length; i++) {
    const s = JA_VERT_SPECS[i];
    const id = `tr-${pad3(seq++)}`;
    const isSkew = Math.abs(s.tilt) > 0.1;
    const w = 1180;
    const h = isSkew ? 1500 : 1440;
    const [vBg, vBdr, vCol, accCol] = s.theme;
    const sideW = s.wide ? 210 : 148;
    const fontFamily = i % 3 === 1
      ? '"Hiragino Mincho ProN", "Hiragino Sans", serif'
      : '"Hiragino Sans", "Hiragino Kaku Gothic ProN", sans-serif';

    let ord = 0;
    const vSideHtml = `<div class="vside">
      <div class="vtitle" data-gt-id="vt1" data-gt-label="title" data-gt-order="${ord++}" data-gt-anchor="${escHtml(s.vTitle)}">${escHtml(s.vTitle)}</div>
      <div class="vtext" data-gt-id="vp1" data-gt-label="text" data-gt-order="${ord++}" data-gt-anchor="${escHtml(s.vText1.slice(0, 18))}">${escHtml(s.vText1)}</div>
      ${s.vText2 ? `<div class="vtext" data-gt-id="vp2" data-gt-label="text" data-gt-order="${ord++}" data-gt-anchor="${escHtml(s.vText2.slice(0, 18))}">${escHtml(s.vText2)}</div>` : ''}
    </div>`;

    const mainHtml = `<div class="main">
      <h1 data-gt-id="mh1" data-gt-label="title" data-gt-order="${ord++}" data-gt-anchor="${escHtml(s.mTitle)}">${escHtml(s.mTitle)}</h1>
      <div class="cols2">
        <div class="col">
          <h2 data-gt-id="clh" data-gt-label="title" data-gt-order="${ord++}" data-gt-anchor="${escHtml(s.lH)}">${escHtml(s.lH)}</h2>
          <p data-gt-id="clp1" data-gt-label="text" data-gt-order="${ord++}" data-gt-anchor="${escHtml(s.lP.slice(0, 18))}">${escHtml(s.lP)}</p>
        </div>
        <div class="col">
          <h2 data-gt-id="crh" data-gt-label="title" data-gt-order="${ord++}" data-gt-anchor="${escHtml(s.rH)}">${escHtml(s.rH)}</h2>
          <p data-gt-id="crp1" data-gt-label="text" data-gt-order="${ord++}" data-gt-anchor="${escHtml(s.rP.slice(0, 18))}">${escHtml(s.rP)}</p>
        </div>
      </div>
      <div class="cap" data-gt-id="tcap1" data-gt-label="caption" data-gt-order="${ord++}" data-gt-anchor="${escHtml(s.tblCap.slice(0, 20))}">${escHtml(s.tblCap)}</div>
      <table data-gt-id="tbl1" data-gt-label="table" data-gt-order="${ord++}" data-gt-anchor="${escHtml(s.tblR[0][0])}">
        <thead><tr>${s.tblH.map((x) => `<th>${escHtml(x)}</th>`).join('')}</tr></thead>
        <tbody>${s.tblR.map((r) => `<tr>${r.map((c) => `<td>${escHtml(c)}</td>`).join('')}</tr>`).join('')}</tbody>
      </table>
      <div class="note" data-gt-id="note1" data-gt-label="text" data-gt-order="${ord++}" data-gt-anchor="${escHtml(s.note.slice(0, 20))}">${escHtml(s.note)}</div>
    </div>`;

    const innerHtml = `
      <div class="hdr" data-gt-id="hdr1" data-gt-label="header" data-gt-order="-1" data-gt-anchor="${escHtml(s.hdrL)}">
        <span>${escHtml(s.hdrL)}</span><span>${escHtml(s.hdrR)}</span>
      </div>
      <div class="body-row">${s.side === 'right' ? mainHtml + vSideHtml : vSideHtml + mainHtml}</div>
      <div class="ftr" data-gt-id="ftr1" data-gt-label="footer" data-gt-order="-1" data-gt-anchor="${escHtml(s.ftrL)}">
        <span>${escHtml(s.ftrL)}</span><span>${escHtml(s.ftrR)}</span>
      </div>`;

    const bodyStyle = isSkew
      ? `width:${w}px;height:${h}px;background:#e5e7eb;padding:60px 64px;overflow:hidden;font-family:${fontFamily};`
      : `width:${w}px;height:${h}px;background:#f8f9fb;color:#161a1d;font-family:${fontFamily};padding:34px 42px;overflow:hidden;display:flex;flex-direction:column;`;

    pages.push({
      id,
      group: 'ja_vertical_rl',
      category: `ja_vert_${s.side}${s.wide ? '_wide' : ''}${isSkew ? '_skew' : ''}`,
      lang: 'ja',
      viewport: { width: w, height: h },
      description: `Japanese ${s.side} vertical-RL sidebar + horizontal 2-col main area and table`,
      html: `<!doctype html><html><head><meta charset="utf-8"><style>
        * { box-sizing: border-box; margin: 0; padding: 0; }
        body { ${bodyStyle} }
        .sheet { width:${w - 128}px; height:${h - 120}px; background:#f8f9fb; border:1px solid #cbd5e1; box-shadow:0 4px 14px rgba(0,0,0,0.08); padding:30px 36px; transform:rotate(${s.tilt}deg); transform-origin:center center; display:flex; flex-direction:column; color:#161a1d; }
        .hdr { display:flex; justify-content:space-between; font-size:12px; color:#555; border-bottom:1px solid #cbd5e1; padding-bottom:6px; margin-bottom:16px; }
        .body-row { display:flex; gap:24px; flex:1; align-items:stretch; }
        .vside { width:${sideW}px; flex-shrink:0; background:${vBg}; border:1.5px solid ${vBdr}; border-radius:8px; padding:18px 12px; display:flex; flex-direction:row-reverse; justify-content:space-around; align-items:flex-start; }
        .vtitle { writing-mode:vertical-rl; text-orientation:upright; font-size:21px; font-weight:700; color:${vCol}; letter-spacing:0.12em; }
        .vtext { writing-mode:vertical-rl; text-orientation:upright; font-size:14.5px; line-height:1.75; color:#27272a; }
        .main { flex:1; display:flex; flex-direction:column; }
        h1 { font-size:21px; color:#0f172a; border-bottom:2px solid ${accCol}; padding-bottom:9px; margin-bottom:16px; }
        .cols2 { display:grid; grid-template-columns:1fr 1fr; gap:24px; margin-bottom:18px; }
        .col h2 { font-size:15.5px; color:${accCol}; margin-bottom:8px; }
        .col p { font-size:14.2px; line-height:1.72; margin-bottom:10px; }
        .cap { font-size:13px; font-weight:600; color:#334155; margin-bottom:6px; }
        table { width:100%; border-collapse:collapse; font-size:13.8px; background:#fff; margin-bottom:18px; }
        th { background:${accCol}; color:#fff; padding:8px 10px; text-align:left; border:1px solid #334155; }
        td { padding:8px 10px; border:1px solid #cbd5e1; }
        .note { font-size:14px; line-height:1.68; background:#fff; border:1px solid #e2e8f0; padding:13px 15px; border-radius:6px; }
        .ftr { margin-top:auto; padding-top:8px; border-top:1px solid #cbd5e1; display:flex; justify-content:space-between; font-size:12px; color:#555; }
      </style></head><body>${isSkew ? `<div class="sheet">${innerHtml}</div>${GRAIN_SVG}` : innerHtml}</body></html>`,
    });
  }
  return pages;
}

// ─── GROUP 5: 15 Pages — Boundary Anti-False-Drop Pages (EN / ZH / JA) ───
// Regimes:
//   'no_hdr'      : body title + text flush near top edge (18px), real footer at bottom
//   'no_ftr'      : real header at top, short body text flush near bottom edge (18px)
//   'no_hf'       : NEITHER header NOR footer — body flush at BOTH top and bottom edges!
//   'razor_gap'   : thin real header + tight 8px gap to top body; tight 8px gap from bottom body to tiny real footer
//   'skew_tight'  : +-1.9 deg scan with real header/footer and tight top/bottom body blocks

const BOUNDARY_SPECS = [
  // 5 English boundary pages
  {
    lang: 'en', regime: 'no_hdr', cols: 2, tilt: 0,
    hdr: null, ftr: 'Page 14',
    topBody: 'Section 3.4 Immediate Top-Edge Continuation — Do Not Strip As Running Header',
    lP1: 'When a chapter resumes at the top of a print leaf without a running banner, the opening line sits within two percent of the upper paper trim edge.',
    lP2: 'Commercial contracts and regulatory tariffs routinely begin substantive indemnity clauses at the very first baseline without decorative margins.',
    lP3: 'Preserving top-edge headings guarantees legal numbering remains continuous across multi-page PDF exports.',
    rP1: 'Threshold-only crop filters that blindly remove the top five percent band accidentally sever section numbers and party definitions.',
    rP2: 'Region classifiers must combine font weight, sentence completeness, and horizontal span rather than relying on vertical coordinates alone.',
    rP3: 'All six paragraphs on this specimen represent primary body prose; only the centered page numeral below qualifies as a footer.',
    botBody: 'Closing Note: Updated maintenance schedules take effect on the first business day of the fiscal quarter.',
  },
  {
    lang: 'en', regime: 'no_ftr', cols: 2, tilt: 0,
    hdr: ['Maritime Freight Charter · Part IV', 'Clause 18-22'], ftr: null,
    topBody: '18. Demurrage Calculation and Laytime Notices',
    lP1: 'Notice of readiness tendered outside custom port hours commences counting at 08:00 local time on the next working day unless berthing occurs sooner.',
    lP2: 'Time lost owing to tidal swell or customs inspection delays shall not count against charterer laytime allowances.',
    lP3: 'Daily vessel statement-of-facts logs must be countersigned by both master and terminal dispatcher prior to sailing.',
    rP1: 'Demurrage rates accrue pro rata per running hour once agreed laytime expires without unloading completion.',
    rP2: 'Despatch rebates equal half the demurrage rate for every full hour saved before laytime expiration.',
    rP3: 'Disputed port disbursements must be documented with stamped pilotage receipts within sixty calendar days.',
    botBody: 'Final Binding Clause (Body Text — No Page Footer Exists): Any amendment to Clause 18 requires written countersignature from both principals.',
  },
  {
    lang: 'en', regime: 'no_hf', cols: 2, tilt: 0,
    hdr: null, ftr: null,
    topBody: 'Field Maintenance Directive #409: Submersible Pump Bearing Inspection',
    lP1: 'Disconnect main three-phase breaker and verify zero residual voltage across terminal lugs before lifting the wet-well pump assembly.',
    lP2: 'Inspect mechanical silicon-carbide seal faces for circumferential scoring or heat tinting indicative of dry-run cavitation.',
    lP3: 'Measure radial shaft runout with a dial indicator; replace bearings whenever deflection exceeds 0.04 millimeters.',
    lP4: 'Flush cooling jacket passages with clean freshwater to dislodge silt buildup prior to reassembly.',
    rP1: 'Refill seal oil chamber strictly to the marked inspection port with ISO VG 32 dielectric mineral oil.',
    rP2: 'Torque impeller locknut to 85 N·m and confirm free manual rotation without scraping against the volute wear ring.',
    rP3: 'Megohmmeter insulation resistance across stator windings to ground must exceed 50 megaohms at 500 VDC.',
    rP4: 'Log operating amperage across all three legs after thirty minutes of submerged test flow.',
    botBody: 'Mandatory Retention Line: Return signed inspection sheet to plant reliability office within 24 hours of commissioning.',
  },
  {
    lang: 'en', regime: 'razor_gap', cols: 2, tilt: 0,
    hdr: ['Civil Aviation Advisory AC-44', 'Airframe Corrosion'], ftr: '- 39 -',
    topBody: 'Immediate Body Lead: Structural wing-spar fasteners require fluorescent penetrant inspection every 1,800 flight cycles.',
    lP1: 'Salt-laden coastal air accelerates exfoliation corrosion around countersunk aluminum rivet heads along lower flap tracks.',
    lP2: 'Remove loose primer mechanically using non-metallic abrasive pads before applying chromate-free conversion coatings.',
    lP3: 'Document pit depth with an optical depth micrometer; grind-out blends exceeding ten percent skin thickness require engineering disposition.',
    rP1: 'Re-seal lap joints with polysulfide fillet sealant cured at ambient hangar temperature above 15°C for forty-eight hours.',
    rP2: 'Verify drainage weep holes along fuselage belly frames remain unobstructed during every C-check wash.',
    rP3: 'Retain photographic records of repaired zones inside the permanent aircraft airframe logbook.',
    botBody: 'Bottom Body Directive: Aircraft operating over marine routes must halve the interval specified in Table 4 above.',
  },
  {
    lang: 'en', regime: 'skew_tight', cols: 2, tilt: 1.9,
    hdr: ['Botanical Herbarium Monograph · Vol. 5', 'Alpine Flora'], ftr: 'Page 72',
    topBody: '4.2 Seed Dormancy Breaking Under Sub-Zero Stratification',
    lP1: 'High-elevation gentian seeds require twelve weeks of moist cold stratification at 2°C before gibberellin synthesis triggers germination.',
    lP2: 'Dry storage at room temperature preserves embryo viability for four years without measurable decline in germination speed.',
    lP3: 'Light exposure during imbibition increases radicle emergence rate from 31% in darkness to 86% under cool white LEDs.',
    rP1: 'Scarifying thick seed coats mechanically shortens germination lag by nine days on sandy loam propagation trays.',
    rP2: 'Seedlings transplanted into mycorrhizal alpine substrate double first-season survival across gravel scree plots.',
    rP3: 'Voucher specimens for all fourteen populations are archived at the regional botanical collection.',
    botBody: 'Closing Summary: Full germination tables and accession coordinates appear in Supplement S2 on the following leaf.',
  },

  // 5 Chinese boundary pages
  {
    lang: 'zh', regime: 'no_hdr', cols: 2, tilt: 0,
    hdr: null, ftr: '第 6 页',
    topBody: '第四章 厂区变配电室倒闸操作安全规程（紧贴页顶正文标题）',
    lP1: '执行高压断路器停电操作时，必须严格遵守先断断路器、再拉负荷侧隔离开关、最后拉电源侧隔离开关的顺序。',
    lP2: '验电前应先在确有带电的同电压等级设备上校验验电器声光信号是否完好，严禁凭经验省略验电步骤。',
    lP3: '装设接地线须先接接地端、后接导体端，拆除顺序与之相反，操作全过程佩戴绝缘手套并设专人监护。',
    rP1: '操作票填写完毕后由值班负责人与操作人双签字确认，每完成一项即在核对栏打钩并记录准确时间。',
    rP2: '如遇雷雨大风天气，室外敞开式高压开关场暂停一切非紧急倒闸作业，改由调度中心远方监视运行。',
    rP3: '本页顶部无页眉，首行即正文核心规程，底部仅居中页码属于页脚。',
    botBody: '特别提示（正文）：任何违反操作顺序的跳项行为均按严重违章考核，必须完整保留本行文字。',
  },
  {
    lang: 'zh', regime: 'no_ftr', cols: 2, tilt: 0,
    hdr: ['冷链仓储温控操作规范 · 2026版', '第三节 异常处置'], ftr: null,
    topBody: '3.2 医药冷藏库温度超限报警与应急转移流程',
    lP1: '当冷藏库内任意探头连续五分钟高于 8.0°C 或低于 2.0°C 时，监控主机自动触发声光报警并向值班人员推送短信。',
    lP2: '值班电工应在十分钟内排查制冷压缩机过载保护与蒸发器结霜情况，同时关闭库门减少冷量散失。',
    lP3: '若主机组二十分钟内无法恢复，立即启动备用柴油发电机并切换至独立冗余冷机维持库温稳定。',
    rP1: '预计停机超过四十五分钟的，须按预案将生物制剂转运至邻近备品冷库，并全程使用经过校准的记录仪随箱跟踪。',
    rP2: '所有温度偏离事件应在二十四小时内完成偏差调查报告，经质量受权人评估确认后方可解除批次锁定。',
    rP3: '每季度应对库内九个空间布点执行满载与空载热分布验证，确保制冷盲区温度均匀度在允许范围内。',
    botBody: '页底正文结论（无页脚）：本规范自发布之日起生效，原 2023 年试行版本同时废止，严禁将此行误删为页脚。',
  },
  {
    lang: 'zh', regime: 'no_hf', cols: 2, tilt: 0,
    hdr: null, ftr: null,
    topBody: '食品检验实验室天平校准与日常期间核查作业指导书',
    lP1: '万分之一分析天平应安放在独立防震大理石台上，远离空调直吹风口及阳光直射区域，室内湿度保持在 45% 至 65%。',
    lP2: '每日开机预热至少三十分钟后，使用 E2 等级标准砝码对量程中点及满量程八成位置进行示值误差核查。',
    lP3: '称量挥发性或吸湿性样品必须使用带磨口盖的称量瓶，防止称盘腐蚀或读数持续漂移。',
    lP4: '偏载测试四角最大差值超过允许公差时，立即停用张贴黄色暂停标识并联系计量院工程师检修。',
    rP1: '取放砝码一律使用塑料头镊子或佩戴无粉手套，避免手部汗液油脂附着改变标准砝码质量。',
    rP2: '称量结束后及时用软毛刷清理散落粉末，严禁向天平防风罩内喷洒有机溶剂或强酸碱清洗液。',
    rP3: '原始称量数据通过串口直接写入电子实验记录本，杜绝人工抄录造成的数字颠倒与小数点漏写。',
    rP4: '每年送检周期到期前三十天由设备管理员提交法定计量检定申请，检定证书扫描归档保存五年。',
    botBody: '末尾责任条款（正文，无页眉页脚）：实验室全员上岗前须通过实操考核并在培训台账签字确认。',
  },
  {
    lang: 'zh', regime: 'razor_gap', cols: 2, tilt: 0,
    hdr: ['地质勘察钻探技术纪要', '岩芯编录标准'], ftr: '— 18 —',
    topBody: '紧邻页眉正文首句：钻孔取芯后须在现场三十分钟内完成自然含水率蜡封取样，防止烈日暴晒失水。',
    lP1: '岩芯按回次自上而下整齐摆入木质岩芯箱，每回次起止孔深用防水油漆清晰标注在分隔木块上。',
    lP2: '破碎带与断层泥段需重点测量岩石质量指标 RQD，并加拍带比例尺和色卡的高清湿态与干态照片。',
    lP3: '钻进过程中遇地下水位突变、漏浆或涌水现象，机长应立即记录孔深并通知现场地质工程师复核。',
    rP1: '原始编录表格必须采用碳素墨水或防潮平板同步录入，严禁事后回忆补填岩性分层界线。',
    rP2: '终孔验收合格后按设计要求回填水泥砂浆封孔，恢复地表农田或林地原貌并留存影像凭证。',
    rP3: '岩芯样品库实行条码化出入库管理，重点构造控制孔岩芯至少保留十年以备复查。',
    botBody: '紧邻页脚正文收尾：上述编录细则适用于全部水电与隧道前期勘察钻孔，不得与下方页码混淆。',
  },
  {
    lang: 'zh', regime: 'skew_tight', cols: 2, tilt: -2.0,
    hdr: ['精密光学镜头装配工艺手册', '洁净室规范'], ftr: '第 25 页',
    topBody: '2.6 胶合透镜紫外固化定心误差控制要点',
    lP1: '百级洁净工作台内装配双胶合消色差镜片前，须用无水乙醇与乙醚混合液擦拭光学表面并在暗场强光下目检无尘点。',
    lP2: '激光反射式定心仪实时监测上下球面曲率中心同轴度，微调三轴滑台使偏心量收敛至 15 角秒以内。',
    lP3: '预固化阶段采用低强度 365 纳米紫外光照射五秒钟锁定位置，复检偏心无漂移后再执行主固化。',
    rP1: '点胶量精确控制在 0.08 毫升，既保证边缘无气泡缺胶，又避免溢胶污染镜筒精密配合止口。',
    rP2: '固化完成后置于 60°C 烘箱退火两小时以释放胶层内应力，防止低温存储测试中出现开胶彩虹纹。',
    rP3: '每批成品抽检十支测量传递函数 MTF，中心视场与边缘视场均达到设计指标方可转入镀膜总装。',
    botBody: '底部正文说明：完整光学胶配方比例及安全数据表见本手册附录三，须随正文一并保留。',
  },

  // 5 Japanese boundary pages
  {
    lang: 'ja', regime: 'no_hdr', cols: 2, tilt: 0,
    hdr: null, ftr: '12 ページ',
    topBody: '第 5 章 浄水場急速ろ過池の逆洗運転手順（ヘッダーなし・上端本文）',
    lP1: 'ろ過継続時間が 72 時間に達したか、または損失水頭が 1.8 メートルを超過したろ過池から順次逆洗工程へ移行する。',
    lP2: 'まず流入弁を全閉して池内水位を砂面上 15 センチまで低下させ、空気洗浄ブロワを 3 分間運転して表層濁質を剥離する。',
    lP3: '続いて逆洗水ポンプを緩やかに起動し、砂層膨張率 25% を保ちながら 6 分間洗浄排水を排出する。',
    rP1: '逆洗終了直後のろ過水は濁度が一時的に上昇するため、最初 15 分間は捨て水弁を開いて着水井へ返送する。',
    rP2: 'ろ過水濁度計の指示値が 0.05 度以下で安定したことを確認した後、配水池送水ラインへ正式切替を行う。',
    rP3: '本ページ上端にはランニングヘッダーが存在しないため、先頭見出しと段落を誤って除外してはならない。',
    botBody: '下端本文注記：逆洗排水の沈殿濃縮スラッジは脱水ケーキとして園芸用培土へ全量再資源化している。',
  },
  {
    lang: 'ja', regime: 'no_ftr', cols: 2, tilt: 0,
    hdr: ['鉄道車両保守マニュアル · 第3編', '台車軸受検査'], ftr: null,
    topBody: '3.1 輪軸超音波探傷検査およびグリース劣化判定',
    lP1: '定期全般検査において車軸を台車から取り外した後、垂直探触子と斜角探触子を用いて軸受嵌合部の微細疲労き裂を全周走査する。',
    lP2: '探傷感度は標準対比試験片の深さ 1.0 mm 人工スリットで毎朝校正し、試験記録に校正時刻と担当者名を刻印する。',
    lP3: '軸受箱から採取した潤滑グリースは鉄粉濃度と水分混入率を分析し、基準値を超えた軸受は予防交換対象とする。',
    rP1: '車輪踏面のフラット傷や偏摩耗は車輪旋盤で規定フランジ形状へ削正し、左右車輪径差を 0.5 mm 以内に揃える。',
    rP2: '圧入組立時の荷重曲線が管理帯から逸脱した輪軸は再分解のうえはめあい面粗さを再測定する。',
    rP3: '検査完了後の輪軸履歴は個体バーコードで車両管理台帳へ紐付け、次回検査計画の自動算出に用いる。',
    botBody: '最終本文条項（フッターなし）：本項の基準値は営業速度 130 km/h 以下の在来線電車に適用する（本文として必須保持）。',
  },
  {
    lang: 'ja', regime: 'no_hf', cols: 2, tilt: 0,
    hdr: null, ftr: null,
    topBody: '図書館貴重書修復室における中性紙保存箱の作成仕様',
    lP1: '和装古典籍や古地図を光・塵埃・急激な温湿度変化から保護するため、アルカリ緩衝材を含む無酸保存ボードで特注箱を製作する。',
    lP2: '資料の縦横寸法および背厚を 0.5 ミリ単位で採寸し、出し入れ時に表紙角を擦らないよう 2 ミリの余裕を設ける。',
    lP3: '接着剤は可逆性の高い小麦デンプン糊または中性酢酸ビニル系を用い、金属製ホッチキスやゴムバンドは一切使用しない。',
    lP4: '折り曲げ罫線はボーンフォルダーで丁寧に筋押しし、蓋の開閉部に無理な張力が掛からないよう仕上げる。',
    rP1: '箱の背ラベルには資料請求記号と修復年月を耐光性顔料インクで印字し、中性接着紙で貼付する。',
    rP2: '虫害履歴のある古文書は二酸化炭素低酸素殺虫処理を終えた後に新調した保存箱へ収める。',
    rP3: '書庫内は年間を通じ室温 20°C・相対湿度 50% を目標に空調管理し、週次でデータロガーを点検する。',
    rP4: '修復前後の中性度（pH）および破損箇所の所見は写真台帳とともに永年保存記録へ綴じ込む。',
    botBody: '末尾規定（本文・上下マージン要素なし）：閲覧貸出時は保護クッション台を併用し、箱蓋の破損防止に努めること。',
  },
  {
    lang: 'ja', regime: 'razor_gap', cols: 2, tilt: 0,
    hdr: ['建築設備試運転報告書 · 2026', '空調風量調整'], ftr: '- 9 -',
    topBody: 'ヘッダー直下本文：全熱交換換気ユニットの給排気風量バランスは設計値の ±5% 以内に調整完了した。',
    lP1: '各階分岐ダクトのボリュームダンパー開度を熱線風速計で順次計測し、最末端会議室でも必要換気回数毎時 4 回を確保した。',
    lP2: '静圧設定値を最適化した結果、インバータ送風機の消費電力は定格運転比で 27% 削減された。',
    lP3: 'フィルター差圧警報スイッチの作動試験を実施し、初期圧損の 2 倍で中央監視盤へ正常発報することを確認した。',
    rP1: '吹出口近傍の気流速度は居室域で 0.25 m/s 以下に収まり、ドラフト感のない快適な室内環境が得られている。',
    rP2: '深夜帯のパージ換気スケジュールを自動制御盤へ登録し、夏季朝の立ち上がり冷房負荷を軽減した。',
    rP3: '全ダンパーの確定開度位置には油性ペイントで合マークを記入し、清掃後の復元を容易にした。',
    botBody: 'フッター直上本文：試運転計測値の生ログ一覧は次ページ以降の別紙 1 に添付する（フッター誤認禁止）。',
  },
  {
    lang: 'ja', regime: 'skew_tight', cols: 2, tilt: 1.8,
    hdr: ['気象測器検定センター広報', '雨量計保守'], ftr: '21 / 36',
    topBody: '6.3 転倒ます型雨量計の現地感度点検と水平調整',
    lP1: '受水口直径 200 ミリの転倒ます型雨量計は、ます一杯あたり 0.5 ミリの降水を検知するごとにリードスイッチ接点パルスを出力する。',
    lP2: '春季点検では専用定流量注水器で 10 ミリ相当の蒸留水を滴下し、20 パルス ± 1 パルス以内に収まるか確認する。',
    lP3: '受水口内の落ち葉や鳥糞を除去し、防虫ネットの目詰まりによるオーバーフロー欠測を未然に防止する。',
    rP1: '内蔵気泡管で台座の水平度を微調整し、左右ますの転倒角が均等になるようストッパーねじをロックする。',
    rP2: '冬季降雪地域では温水循環ヒーターのサーモスタット動作温度を 4°C に点検し、融雪水の再凍結を防ぐ。',
    rP3: '検定有効期限 5 年の満了前に予備器と交換し、観測網全体の欠測時間を 15 分未満に留めている。',
    botBody: '末尾本文確認：すべての点検記録はオンライン保守台帳へ当日中に登録すること。',
  },
];

function buildBoundaryPages() {
  const pages = [];
  let seq = 106;

  for (let i = 0; i < BOUNDARY_SPECS.length; i++) {
    const s = BOUNDARY_SPECS[i];
    const id = `tr-${pad3(seq++)}`;
    const isSkew = Math.abs(s.tilt) > 0.1;
    const w = 1160;
    const h = isSkew ? 1500 : 1440;
    const fontFamily = s.lang === 'zh'
      ? '"PingFang SC", "Songti SC", sans-serif'
      : (s.lang === 'ja' ? '"Hiragino Sans", "Hiragino Kaku Gothic ProN", sans-serif' : 'Georgia, "Times New Roman", serif');

    const padTop = (s.regime === 'no_hdr' || s.regime === 'no_hf') ? 18 : 26;
    const padBot = (s.regime === 'no_ftr' || s.regime === 'no_hf') ? 18 : 26;
    const hdrGap = s.regime === 'razor_gap' ? 7 : 14;
    const ftrGap = s.regime === 'razor_gap' ? 7 : 14;

    const hdrHtml = s.hdr
      ? `<div class="hdr" data-gt-id="hdr1" data-gt-label="header" data-gt-order="-1" data-gt-anchor="${escHtml(s.hdr[0])}">
           <span>${escHtml(s.hdr[0])}</span><span>${escHtml(s.hdr[1])}</span>
         </div>`
      : '';
    const ftrHtml = s.ftr
      ? `<div class="ftr" data-gt-id="ftr1" data-gt-label="footer" data-gt-order="-1" data-gt-anchor="${escHtml(s.ftr)}">${escHtml(s.ftr)}</div>`
      : '';

    const topLabel = s.regime === 'razor_gap' ? 'text' : 'title';
    const topTag = topLabel === 'title' ? 'h1' : 'div';
    const topCls = topLabel === 'title' ? 'top-title' : 'top-body-line';

    let ord = 0;
    const innerHtml = `
      ${hdrHtml}
      <${topTag} class="${topCls}" data-gt-id="top1" data-gt-label="${topLabel}" data-gt-order="${ord++}" data-gt-anchor="${escHtml(s.topBody.slice(0, 28))}">${escHtml(s.topBody)}</${topTag}>
      <div class="cols2">
        <div class="col">
          <p data-gt-id="lp1" data-gt-label="text" data-gt-order="${ord++}" data-gt-anchor="${escHtml(s.lP1.slice(0, 24))}">${escHtml(s.lP1)}</p>
          <p data-gt-id="lp2" data-gt-label="text" data-gt-order="${ord++}" data-gt-anchor="${escHtml(s.lP2.slice(0, 24))}">${escHtml(s.lP2)}</p>
          <p data-gt-id="lp3" data-gt-label="text" data-gt-order="${ord++}" data-gt-anchor="${escHtml(s.lP3.slice(0, 24))}">${escHtml(s.lP3)}</p>
          ${s.lP4 ? `<p data-gt-id="lp4" data-gt-label="text" data-gt-order="${ord++}" data-gt-anchor="${escHtml(s.lP4.slice(0, 24))}">${escHtml(s.lP4)}</p>` : ''}
        </div>
        <div class="col">
          <p data-gt-id="rp1" data-gt-label="text" data-gt-order="${ord++}" data-gt-anchor="${escHtml(s.rP1.slice(0, 24))}">${escHtml(s.rP1)}</p>
          <p data-gt-id="rp2" data-gt-label="text" data-gt-order="${ord++}" data-gt-anchor="${escHtml(s.rP2.slice(0, 24))}">${escHtml(s.rP2)}</p>
          <p data-gt-id="rp3" data-gt-label="text" data-gt-order="${ord++}" data-gt-anchor="${escHtml(s.rP3.slice(0, 24))}">${escHtml(s.rP3)}</p>
          ${s.rP4 ? `<p data-gt-id="rp4" data-gt-label="text" data-gt-order="${ord++}" data-gt-anchor="${escHtml(s.rP4.slice(0, 24))}">${escHtml(s.rP4)}</p>` : ''}
        </div>
      </div>
      <div class="bot-body" data-gt-id="bot1" data-gt-label="text" data-gt-order="${ord++}" data-gt-anchor="${escHtml(s.botBody.slice(0, 28))}">${escHtml(s.botBody)}</div>
      ${ftrHtml}`;

    const bodyStyle = isSkew
      ? `width:${w}px;height:${h}px;background:#e6e2d8;padding:58px 62px;overflow:hidden;font-family:${fontFamily};`
      : `width:${w}px;height:${h}px;background:#ffffff;color:#161616;font-family:${fontFamily};padding:${padTop}px 52px ${padBot}px;overflow:hidden;display:flex;flex-direction:column;`;

    pages.push({
      id,
      group: 'boundary_antidrop',
      category: `boundary_${s.lang}_${s.regime}`,
      lang: s.lang,
      viewport: { width: w, height: h },
      description: `Boundary anti-false-drop (${s.lang}, ${s.regime}): margin-hugging body text vs real header/footer`,
      html: `<!doctype html><html><head><meta charset="utf-8"><style>
        * { box-sizing: border-box; margin: 0; padding: 0; }
        body { ${bodyStyle} }
        .sheet { width:${w - 124}px; height:${h - 116}px; background:#fff; border:1px solid #d1cbbd; box-shadow:0 4px 14px rgba(0,0,0,0.08); padding:20px 44px; transform:rotate(${s.tilt}deg); transform-origin:center center; display:flex; flex-direction:column; color:#161616; }
        .hdr { display:flex; justify-content:space-between; font-size:11.5px; color:#666; border-bottom:1px solid #d4d4d4; padding-bottom:4px; margin-bottom:${hdrGap}px; }
        .top-title { font-size:20px; line-height:1.3; color:#111; margin-bottom:16px; }
        .top-body-line { font-size:14.8px; line-height:1.55; color:#181818; margin-bottom:14px; font-weight:500; }
        .cols2 { display:grid; grid-template-columns:1fr 1fr; gap:36px; flex:1; align-content:start; }
        .col p { font-size:15px; line-height:1.72; margin-bottom:16px; text-align:justify; }
        .bot-body { font-size:14.6px; line-height:1.56; color:#181818; padding-top:8px; border-top:1px dashed #d4d4d4; margin-top:auto; }
        .ftr { margin-top:${ftrGap}px; padding-top:5px; border-top:1px solid #ccc; text-align:center; font-size:11.5px; color:#666; }
      </style></head><body>${isSkew ? `<div class="sheet">${innerHtml}</div>${GRAIN_SVG}` : innerHtml}</body></html>`,
    });
  }
  return pages;
}

// ─── Pixel-accurate tight-ink DOM GT extraction (matching generate_stress_layout.js) ───

async function extractDomGt(cdp, sessionId, width, height) {
  const expr = `(() => {
    const W = ${width}, H = ${height};
    const els = Array.from(document.querySelectorAll('[data-gt-id]'));
    const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
    const blocks = [];
    let clipped = [];

    function tightInkRect(el) {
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
      if (el.dataset.gtLabel === 'formula') {
        for (const sub of el.querySelectorAll('.frac, .num, .den, .math-num, .katex-sqrt, .sqrt-body, .mat-wrap, .cases-wrap, .lim-box, .bigop')) {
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

// ─── Strict Zero-Leakage & Brand-Hygiene Audit ───

function normText(s) {
  return String(s || '').toLowerCase().replace(/\s+/g, ' ').trim();
}

function extractShingles(text) {
  const out = new Set();
  const norm = normText(text);
  // English 6-word shingles
  const words = norm.split(/[^a-z0-9_]+/).filter((w) => w.length >= 2);
  for (let i = 0; i + 6 <= words.length; i++) {
    out.add('en:' + words.slice(i, i + 6).join(' '));
  }
  // CJK 12-char shingles
  const cjk = norm.replace(/[^\u3040-\u30ff\u3400-\u9fff]+/g, '');
  for (let i = 0; i + 12 <= cjk.length; i++) {
    out.add('cjk:' + cjk.slice(i, i + 12));
  }
  return out;
}

function auditLeakageAndHygiene(trainPages) {
  const evalTexts = [];
  const stressPath = path.join(ROOT, '.local', 'w3t5-work', 'd2_images', 'stress_gt.json');
  if (fs.existsSync(stressPath)) {
    const sg = JSON.parse(fs.readFileSync(stressPath, 'utf8'));
    for (const p of sg.pages || []) {
      for (const b of p.blocks || []) {
        if (b.text && b.text.length >= 16) evalTexts.push({ src: `stress:${p.id}`, text: b.text });
      }
    }
  }
  const d2aPath = path.join(ROOT, 'eval', 'bench', 'datasets', 'ocr-quick-v1.json');
  if (fs.existsSync(d2aPath)) {
    const d2a = JSON.parse(fs.readFileSync(d2aPath, 'utf8'));
    for (const item of d2a.ocrImages || []) {
      for (const ln of item.groundTruthLines || []) {
        if (ln && ln.length >= 16) evalTexts.push({ src: `d2a:${item.id}`, text: ln });
      }
    }
  }
  const d2bTexts = [
    'BM-Docs D2b Two-Column Untagged Benchmark',
    'LEFT_A: On-device speech recognition processes 16 kHz mono audio locally without cloud upload.',
    'LEFT_B: Deterministic segmentation preserves 100.0% of numbers and currency symbols across 40 test clips.',
    'RIGHT_A: Downstream caption bars enforce a 2-line maximum height across narrow and wide viewports.',
    'RIGHT_B: Reading order must finish LEFT_A and LEFT_B before entering RIGHT_A and RIGHT_B.',
    '左栏甲：大肚猴翻译坚持本地优先原则，未登录且不付费的浏览器扩展用户同样拥有完整功能。',
    '左栏乙：跨页文档解析必须保留每一个段落与数值，如2026年12月17日与99.42%合格率。',
    '右栏甲：双栏论文在无结构树时如果直接按纵坐标合并，会把左栏与右栏句子横向拼成乱码。',
    '右栏乙：正确阅读顺序应先读完左栏甲与左栏乙，再进入右栏甲与右栏乙。',
  ];
  for (const t of d2bTexts) evalTexts.push({ src: 'd2b', text: t });

  const evalExact = new Set(evalTexts.map((e) => normText(e.text)));
  const evalShingles = new Map();
  for (const e of evalTexts) {
    for (const sh of extractShingles(e.text)) {
      if (!evalShingles.has(sh)) evalShingles.set(sh, e.src);
    }
  }

  const forbiddenBrands = ['chatgpt', 'openai', 'claude', 'api.openai', 'api.anthropic', 'supabase.co'];
  const exactHits = [];
  const shingleHits = [];
  const brandHits = [];

  for (const p of trainPages) {
    for (const b of p.blocks) {
      const nt = normText(b.text);
      if (nt.length >= 16 && evalExact.has(nt)) {
        exactHits.push({ page: p.id, block: b.id, text: b.text.slice(0, 60) });
      }
      for (const sh of extractShingles(b.text)) {
        if (evalShingles.has(sh)) {
          shingleHits.push({ page: p.id, block: b.id, evalSrc: evalShingles.get(sh), shingle: sh });
        }
      }
      for (const bad of forbiddenBrands) {
        if (nt.includes(bad)) {
          brandHits.push({ page: p.id, block: b.id, bad });
        }
      }
    }
  }

  return { exactHits, shingleHits, brandHits, evalTextsChecked: evalTexts.length };
}

async function main() {
  const allSpecs = [
    ...buildCodePages(),       // 40 pages: tr-001..tr-040
    ...buildMathPages(),       // 25 pages: tr-041..tr-065
    ...buildTableFigPages(),   // 25 pages: tr-066..tr-090
    ...buildJaVerticalPages(), // 15 pages: tr-091..tr-105
    ...buildBoundaryPages(),   // 15 pages: tr-106..tr-120
  ];
  if (allSpecs.length !== 120) {
    throw new Error(`Expected exactly 120 pages, got ${allSpecs.length}`);
  }

  fs.mkdirSync(PAGES_DIR, { recursive: true });
  const chrome = await launchChrome(['--window-size=1320,1600']);
  const trainGt = [];

  try {
    const cdp = await CDP.connect(chrome.port);
    const { targetInfos } = await cdp.send('Target.getTargets', {});
    const page = targetInfos.find((t) => t.type === 'page');
    const { sessionId } = await cdp.send('Target.attachToTarget', { targetId: page.targetId, flatten: true });
    await cdp.send('Page.enable', {}, sessionId);
    await cdp.send('Runtime.enable', {}, sessionId);

    for (let idx = 0; idx < allSpecs.length; idx++) {
      const sp = allSpecs[idx];
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: sp.viewport.width,
        height: sp.viewport.height,
        deviceScaleFactor: 1,
        mobile: false,
      }, sessionId);
      await cdp.send('Page.setDocumentContent', { frameId: page.targetId, html: sp.html }, sessionId);
      await cdp.send('Runtime.evaluate', { expression: 'document.fonts.ready', awaitPromise: true }, sessionId);
      await new Promise((r) => setTimeout(r, 35));

      const gt = await extractDomGt(cdp, sessionId, sp.viewport.width, sp.viewport.height);
      if (gt.clipped.length) {
        console.warn(`[WARN] ${sp.id} clipped blocks:`, JSON.stringify(gt.clipped));
      }

      const shot = await cdp.send('Page.captureScreenshot', { format: 'png' }, sessionId);
      const buf = Buffer.from(shot.data, 'base64');
      const relPngPath = `pages/${sp.id}.png`;
      fs.writeFileSync(path.join(OUT_DIR, relPngPath), buf);

      const bodyOrdered = gt.blocks
        .filter((b) => b.is_body && b.reading_order >= 0)
        .sort((a, b) => a.reading_order - b.reading_order);

      trainGt.push({
        id: sp.id,
        group: sp.group,
        category: sp.category,
        lang: sp.lang,
        license: 'CC0-1.0',
        description: sp.description,
        width: sp.viewport.width,
        height: sp.viewport.height,
        pngPath: relPngPath,
        pngBytes: buf.length,
        pngSha256: sha256(buf),
        clippedCount: gt.clipped.length,
        blockCount: gt.blocks.length,
        reading_order_ids: bodyOrdered.map((b) => b.id),
        reading_order_anchors: bodyOrdered.filter((b) => b.anchor).map((b) => b.anchor),
        blocks: gt.blocks,
      });

      if ((idx + 1) % 20 === 0 || idx + 1 === allSpecs.length) {
        console.error(`[progress] rendered ${idx + 1}/${allSpecs.length} pages...`);
      }
    }

    cdp.close();
  } finally {
    chrome.cleanup();
  }

  const audit = auditLeakageAndHygiene(trainGt);
  if (audit.exactHits.length || audit.shingleHits.length || audit.brandHits.length) {
    console.error('[FAIL] Leakage or brand hygiene audit failed:', JSON.stringify(audit, null, 2));
    process.exit(1);
  }

  const classCounts = {};
  const groupCounts = {};
  for (const p of trainGt) {
    groupCounts[p.group] = (groupCounts[p.group] || 0) + 1;
    for (const b of p.blocks) {
      classCounts[b.label] = (classCounts[b.label] || 0) + 1;
    }
  }

  fs.writeFileSync(GT_PATH, JSON.stringify({
    schema: 'belliedmonkey.bel465-train-synth-gt.v1',
    license: 'CC0-1.0',
    classes: ['title', 'text', 'table', 'formula', 'figure', 'header', 'footer', 'caption', 'code'],
    count: trainGt.length,
    groupCounts,
    classCounts,
    leakageAudit: {
      evalTextsChecked: audit.evalTextsChecked,
      exactHits: 0,
      shingleHits: 0,
      brandHits: 0,
    },
    pages: trainGt,
  }, null, 2) + '\n', 'utf8');

  const clippedPages = trainGt.filter((p) => p.clippedCount > 0).map((p) => p.id);
  console.log(JSON.stringify({
    ok: clippedPages.length === 0,
    outDir: OUT_DIR,
    gtPath: GT_PATH,
    pageCount: trainGt.length,
    groupCounts,
    classCounts,
    totalBlocks: Object.values(classCounts).reduce((a, b) => a + b, 0),
    clippedPages,
    leakageAudit: {
      evalTextsChecked: audit.evalTextsChecked,
      exactHits: audit.exactHits.length,
      shingleHits: audit.shingleHits.length,
      brandHits: audit.brandHits.length,
    },
  }, null, 2));

  if (clippedPages.length > 0) {
    process.exit(2);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
