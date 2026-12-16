#!/usr/bin/env node
'use strict';
// eval/bench/report/export-png.js — 2x Retina PNG Chart Exporter (BEL-385)
//
// Renders bench/results/charts/*.svg into crisp 2x Retina PNGs (exact SVG width*2 x height*2)
// on a clean dark background using headless Google Chrome / Chromium.
//
// Usage:
//   node eval/bench/report/export-png.js [--in <dir-or-svg>] [--out <dir>] [--scale 2] [--bg #120F0E]

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..', '..', '..');
const DEFAULT_IN_DIR = path.join(ROOT, 'bench', 'results', 'charts');
const DEFAULT_OUT_DIR = path.join(ROOT, 'bench', 'results', 'charts', 'png');
const DEFAULT_BG = '#120F0E';
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function findChrome() {
  const candidates = [
    process.env.CHROME_BIN,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ].filter(Boolean);

  // Also probe Playwright's local Chromium cache if present
  const pwCache = path.join(os.homedir(), 'Library', 'Caches', 'ms-playwright');
  const pwLinuxCache = path.join(os.homedir(), '.cache', 'ms-playwright');
  for (const base of [pwCache, pwLinuxCache]) {
    if (fs.existsSync(base)) {
      try {
        for (const entry of fs.readdirSync(base)) {
          if (!entry.startsWith('chromium')) continue;
          candidates.push(
            path.join(base, entry, 'chrome-mac', 'Chromium.app', 'Contents', 'MacOS', 'Chromium'),
            path.join(base, entry, 'chrome-mac-arm64', 'Google Chrome for Testing.app', 'Contents', 'MacOS', 'Google Chrome for Testing'),
            path.join(base, entry, 'chrome-linux', 'chrome')
          );
        }
      } catch (_) { /* ignore */ }
    }
  }

  for (const bin of candidates) {
    try {
      fs.accessSync(bin, fs.constants.X_OK);
      return bin;
    } catch (_) { /* next */ }
  }
  return null;
}

function parseSvgDimensions(svgText, label = 'svg') {
  const head = svgText.slice(0, 1200);
  const wMatch = head.match(/\bwidth\s*=\s*["'](\d+(?:\.\d+)?)["']/i);
  const hMatch = head.match(/\bheight\s*=\s*["'](\d+(?:\.\d+)?)["']/i);
  if (wMatch && hMatch) {
    return {
      width: Math.round(Number(wMatch[1])),
      height: Math.round(Number(hMatch[1])),
    };
  }
  const vbMatch = head.match(/\bviewBox\s*=\s*["']\s*[\d.-]+\s+[\d.-]+\s+(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)\s*["']/i);
  if (vbMatch) {
    return {
      width: Math.round(Number(vbMatch[1])),
      height: Math.round(Number(vbMatch[2])),
    };
  }
  throw new Error(`Could not determine SVG width/height for ${label}`);
}

function readPngDimensions(fileOrBuf) {
  const buf = Buffer.isBuffer(fileOrBuf) ? fileOrBuf : fs.readFileSync(fileOrBuf);
  if (buf.length < 24 || !buf.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw new Error('Invalid PNG header signature');
  }
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  return { width, height, bytes: buf.length };
}

function buildHtmlWrapper(svgText, width, height, bg = DEFAULT_BG) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<style>
  html, body {
    margin: 0;
    padding: 0;
    width: ${width}px;
    height: ${height}px;
    overflow: hidden;
    background: ${bg};
  }
  svg {
    display: block;
    width: ${width}px;
    height: ${height}px;
  }
</style>
</head>
<body>${svgText}</body>
</html>
`;
}

function renderSvgToPng(svgPath, outPngPath, { chromeBin = findChrome(), scale = 2, bg = DEFAULT_BG } = {}) {
  if (!chromeBin) {
    throw new Error(
      'No headless Chrome/Chromium binary found for PNG export. '
      + 'Install Google Chrome (/Applications/Google Chrome.app) or set CHROME_BIN=/path/to/chrome.'
    );
  }
  const svgText = fs.readFileSync(svgPath, 'utf8');
  const { width, height } = parseSvgDimensions(svgText, path.basename(svgPath));
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-bench-png-'));
  const profileDir = path.join(tmpDir, 'profile');
  const htmlPath = path.join(tmpDir, 'chart.html');
  fs.mkdirSync(profileDir, { recursive: true });
  fs.mkdirSync(path.dirname(outPngPath), { recursive: true });
  fs.writeFileSync(htmlPath, buildHtmlWrapper(svgText, width, height, bg), 'utf8');

  try {
    const args = [
      '--headless=new',
      `--user-data-dir=${profileDir}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-gpu',
      '--disable-background-networking',
      '--disable-component-update',
      '--hide-scrollbars',
      `--force-device-scale-factor=${scale}`,
      `--window-size=${width},${height}`,
      `--screenshot=${outPngPath}`,
      `file://${htmlPath}`,
    ];
    const res = spawnSync(chromeBin, args, { encoding: 'utf8', timeout: 30000 });
    if (res.error) throw res.error;
    if (res.status !== 0 || !fs.existsSync(outPngPath)) {
      throw new Error(`Chrome screenshot failed (exit ${res.status}): ${(res.stderr || '').slice(0, 400)}`);
    }
    const pngInfo = readPngDimensions(outPngPath);
    const expectedWidth = width * scale;
    const expectedHeight = height * scale;
    if (pngInfo.width !== expectedWidth || pngInfo.height !== expectedHeight) {
      throw new Error(
        `Unexpected PNG dimensions for ${path.basename(outPngPath)}: got ${pngInfo.width}x${pngInfo.height}, expected ${expectedWidth}x${expectedHeight}`
      );
    }
    return {
      svg: svgPath,
      png: outPngPath,
      svgWidth: width,
      svgHeight: height,
      scale,
      pngWidth: pngInfo.width,
      pngHeight: pngInfo.height,
      bytes: pngInfo.bytes,
    };
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_) { /* best effort */ }
  }
}

function exportAllPngs({ inPath = DEFAULT_IN_DIR, outDir = DEFAULT_OUT_DIR, scale = 2, bg = DEFAULT_BG, chromeBin = findChrome() } = {}) {
  if (!chromeBin) {
    throw new Error(
      'No headless Chrome/Chromium binary found for PNG export. '
      + 'Install Google Chrome (/Applications/Google Chrome.app) or set CHROME_BIN=/path/to/chrome.'
    );
  }
  const stat = fs.statSync(inPath);
  const svgFiles = stat.isDirectory()
    ? fs.readdirSync(inPath).filter((f) => f.endsWith('.svg')).sort().map((f) => path.join(inPath, f))
    : [inPath];

  if (!svgFiles.length) {
    throw new Error(`No .svg files found in ${inPath}`);
  }
  fs.mkdirSync(outDir, { recursive: true });
  const results = [];
  for (const svgPath of svgFiles) {
    const outName = path.basename(svgPath, '.svg') + '.png';
    const outPngPath = path.join(outDir, outName);
    results.push(renderSvgToPng(svgPath, outPngPath, { chromeBin, scale, bg }));
  }
  return results;
}

function parseArgs(argv) {
  const opts = {
    inPath: DEFAULT_IN_DIR,
    outDir: DEFAULT_OUT_DIR,
    scale: 2,
    bg: DEFAULT_BG,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--in') opts.inPath = path.resolve(argv[++i]);
    else if (a.startsWith('--in=')) opts.inPath = path.resolve(a.slice(5));
    else if (a === '--out') opts.outDir = path.resolve(argv[++i]);
    else if (a.startsWith('--out=')) opts.outDir = path.resolve(a.slice(6));
    else if (a === '--scale') opts.scale = Number(argv[++i]);
    else if (a.startsWith('--scale=')) opts.scale = Number(a.slice(8));
    else if (a === '--bg') opts.bg = argv[++i];
    else if (a.startsWith('--bg=')) opts.bg = a.slice(5);
  }
  return opts;
}

function main(argv = process.argv.slice(2)) {
  const opts = parseArgs(argv);
  const results = exportAllPngs(opts);
  for (const r of results) {
    console.log(`✓ ${path.basename(r.png)} — ${r.pngWidth}x${r.pngHeight} (${r.scale}x of ${r.svgWidth}x${r.svgHeight}, ${(r.bytes / 1024).toFixed(1)} KB)`);
  }
  console.log(`✓ Exported ${results.length} PNG scorecard(s) to ${opts.outDir}`);
  return results;
}

if (require.main === module) {
  try {
    main();
  } catch (e) {
    console.error('✗', e && e.message ? e.message : e);
    process.exit(1);
  }
}

module.exports = {
  DEFAULT_IN_DIR,
  DEFAULT_OUT_DIR,
  DEFAULT_BG,
  findChrome,
  parseSvgDimensions,
  readPngDimensions,
  buildHtmlWrapper,
  renderSvgToPng,
  exportAllPngs,
  main,
};
