// build/cws-readability-gate.js — Chrome Web Store Code Readability (Red Titanium) regression gate.
//
// CWS rejected 1.23.6 (`Red Titanium` / `FZSL`) because pdfjs-dist legacy/build/ bundled
// core-js's IE6/IE8 NullProtoObject shim (`ActiveXObject("htmlfile")`,
// `NullProtoObjectViaActiveX`, `scriptTag` tag concatenation, `"java" + u + ":"`).
//
// `scan(files)` is a pure function: `[{ name, text }] -> ['file:line  [ruleId] fragment', ...]`.
'use strict';

const fs = require('fs');
const path = require('path');

const RULES = [
  { id: 'activex-htmlfile', re: /ActiveXObject\s*\(\s*['"]htmlfile['"]\s*\)/i },
  { id: 'activex-ctor', re: /\bnew\s+ActiveXObject\b/ },
  { id: 'null-proto-activex', re: /\bNullProtoObjectViaActiveX\b/ },
  { id: 'script-tag-concat', re: /\bscriptTag\s*=\s*function\s*\([^)]*\)\s*\{[^}\n]*['"]<['"]\s*\+/ },
  { id: 'java-scheme-concat', re: /['"]java['"]\s*\+\s*[A-Za-z_$][\w$]*\s*\+\s*['"]:['"]/ },
  { id: 'doc-f-object', re: /document\.F\s*=\s*Object\b/ },
];

function scan(files) {
  const hits = [];
  for (const f of files || []) {
    const lines = String(f.text || '').split('\n');
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      for (const rule of RULES) {
        const m = rule.re.exec(line);
        if (!m) continue;
        const start = Math.max(0, m.index - 24);
        const snippet = line.slice(start, m.index + m[0].length + 24).trim();
        hits.push(`${f.name}:${i + 1}  [${rule.id}] ${snippet}`);
        break;
      }
    }
  }
  return hits;
}

function collectJsFiles(dir) {
  const files = [];
  (function walk(d) {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) { walk(p); continue; }
      if (!/\.(m?js)$/.test(e.name)) continue;
      files.push({ name: path.relative(dir, p), text: fs.readFileSync(p, 'utf8') });
    }
  })(dir);
  return files;
}

function scanDir(dir) {
  return scan(collectJsFiles(dir));
}

module.exports = { RULES, scan, collectJsFiles, scanDir };
