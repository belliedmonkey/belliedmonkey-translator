#!/usr/bin/env node
'use strict';
// scripts/check-eval-boundary.js — Production-vs-Eval Import Boundary & Eval Hygiene Gate (BEL-556)
//
// Enforces two structural boundaries complementary to scripts/check-boundary.js:
//   1. Production code under extension/, agent/, src/, and app/ MUST NEVER import
//      or require anything under eval/, bench/, or test/ (resolving relative paths
//      accurately so legitimate sibling modules like agent/test-host.js are allowed).
//   2. Generic eval harness modules (eval/bench/agent-eval.js, repro-aggregate.js,
//      preflight.js, diff-versions.js) MUST stay free of private paths and secrets.
//
// Usage:
//   node scripts/check-eval-boundary.js [--json]

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const PROD_DIRS = Object.freeze(['extension', 'agent', 'src', 'app']);
const FORBIDDEN_TARGET_DIRS = Object.freeze(['eval', 'bench', 'test']);
const PROD_EXTS = new Set(['.js', '.mjs', '.cjs', '.jsx', '.ts', '.tsx', '.swift']);
const SKIP_DIRS = new Set(['.git', 'node_modules', '_locales', 'dist', 'build']);

const DEFAULT_EVAL_HYGIENE_FILES = Object.freeze([
  'eval/bench/agent-eval.js',
  'docs/qa/checks/repro-aggregate.js',
  'eval/bench/preflight.js',
  'eval/bench/report/diff-versions.js',
]);

const EVAL_HYGIENE_PATTERNS = Object.freeze([
  { name: 'private-side-repo', re: /belliedmonkey-translator-(?:hosted|compliance)/i, why: 'private side-repo reference' },
  { name: 'hosted-repo-env', re: /\bHOSTED_REPO\b/, why: 'private side-repo env pointer' },
  { name: 'workspace-path', re: /\/workspace\//, why: 'container workspace path leak' },
  { name: 'local-user-path', re: /\/Users\/[A-Za-z0-9._-]+\//, why: 'local user home path leak' },
  { name: 'jwt-token', re: /eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/, why: 'JWT-shaped token' },
  { name: 'google-api-key', re: /\bAIza[0-9A-Za-z_-]{20,}\b/, why: 'Google API key pattern' },
  { name: 'provider-secret-key', re: /\bsk-[A-Za-z0-9]{20,}\b/, why: 'provider secret key pattern' },
  { name: 'free-credit-token', re: /\bbmg_[A-Za-z0-9_-]{12,}\b/, why: 'live grant token pattern' },
]);

function stripComments(source) {
  let out = '';
  let i = 0;
  const n = source.length;
  let state = 'code'; // code | sq | dq | tpl | line | block
  while (i < n) {
    const ch = source[i];
    const next = i + 1 < n ? source[i + 1] : '';
    if (state === 'code') {
      if (ch === '/' && next === '/') { state = 'line'; i += 2; continue; }
      if (ch === '/' && next === '*') { state = 'block'; i += 2; continue; }
      if (ch === "'") { state = 'sq'; out += ch; i++; continue; }
      if (ch === '"') { state = 'dq'; out += ch; i++; continue; }
      if (ch === '`') { state = 'tpl'; out += ch; i++; continue; }
      out += ch;
      i++;
    } else if (state === 'line') {
      if (ch === '\n') { state = 'code'; out += '\n'; }
      i++;
    } else if (state === 'block') {
      if (ch === '*' && next === '/') { state = 'code'; out += ' '; i += 2; }
      else { if (ch === '\n') out += '\n'; i++; }
    } else if (state === 'sq') {
      if (ch === '\\' && i + 1 < n) { out += ch + next; i += 2; continue; }
      if (ch === "'") state = 'code';
      out += ch;
      i++;
    } else if (state === 'dq') {
      if (ch === '\\' && i + 1 < n) { out += ch + next; i += 2; continue; }
      if (ch === '"') state = 'code';
      out += ch;
      i++;
    } else if (state === 'tpl') {
      if (ch === '\\' && i + 1 < n) { out += ch + next; i += 2; continue; }
      if (ch === '`') state = 'code';
      out += ch;
      i++;
    }
  }
  return out;
}

function extractImportSpecifiers(source, ext) {
  const clean = stripComments(source);
  const specifiers = [];
  const lowerExt = String(ext || '').toLowerCase();

  if (lowerExt === '.swift') {
    const re = /^\s*(?:@testable\s+)?import\s+([A-Za-z_][A-Za-z0-9_.]*)/gm;
    let m;
    while ((m = re.exec(clean)) !== null) {
      specifiers.push({ kind: 'swift-import', specifier: m[1] });
    }
    return specifiers;
  }

  // CommonJS require('...') / require("...") / require(`...`)
  const reqRe = /\brequire\s*\(\s*(['"`])([^'"`]+)\1\s*\)/g;
  let m;
  while ((m = reqRe.exec(clean)) !== null) {
    specifiers.push({ kind: 'require', specifier: m[2] });
  }

  // ESM import/export ... from '...'
  const fromRe = /\b(?:import|export)\s+(?:[^'"]*?\s+from\s+)?(['"])([^'"]+)\1/g;
  while ((m = fromRe.exec(clean)) !== null) {
    specifiers.push({ kind: 'esm-import', specifier: m[2] });
  }

  // Dynamic import('...')
  const dynRe = /\bimport\s*\(\s*(['"`])([^'"`]+)\1\s*\)/g;
  while ((m = dynRe.exec(clean)) !== null) {
    specifiers.push({ kind: 'dynamic-import', specifier: m[2] });
  }

  // require(path.join/resolve(..., 'eval'|'bench'|'test', ...))
  const pathReqRe = /\brequire\s*\(\s*path\.(?:join|resolve)\s*\(([^)]+)\)\s*\)/g;
  while ((m = pathReqRe.exec(clean)) !== null) {
    const segs = [...m[1].matchAll(/['"]([^'"]+)['"]/g)].map((x) => x[1]);
    if (segs.length) {
      specifiers.push({ kind: 'require-path', specifier: segs.join('/') });
    }
  }

  return specifiers;
}

function isForbiddenEvalTarget(absFile, entry, rootDir = ROOT) {
  const spec = typeof entry === 'string' ? entry : (entry && entry.specifier);
  const kind = typeof entry === 'object' && entry ? entry.kind : 'require';
  if (!spec || typeof spec !== 'string') return false;

  if (kind === 'swift-import') {
    return /^XCTest(?:\.|$)/.test(spec) || /^(?:BM)?(?:Eval|Bench|Test)[A-Z0-9_.]*/.test(spec);
  }

  const normalized = spec.replace(/\\/g, '/').trim();
  if (!normalized) return false;

  // Relative path: resolve against the importing file's directory so sibling
  // production files like `agent/test-host.js` (`./test-host`) are NEVER falsely flagged.
  if (normalized.startsWith('./') || normalized.startsWith('../') || normalized === '.' || normalized === '..') {
    const resolved = path.resolve(path.dirname(absFile), normalized);
    const relFromRoot = path.relative(rootDir, resolved).replace(/\\/g, '/');
    return /^(?:eval|bench|test)(?:\/|$)/.test(relFromRoot);
  }

  // Path-join segments or root-relative/bare paths targeting eval/, bench/, test/
  if (kind === 'require-path') {
    const segs = normalized.split('/').filter(Boolean);
    if (segs.some((s) => s === '..')) {
      const resolved = path.resolve(path.dirname(absFile), normalized);
      const relFromRoot = path.relative(rootDir, resolved).replace(/\\/g, '/');
      return /^(?:eval|bench|test)(?:\/|$)/.test(relFromRoot);
    }
    return segs.some((s) => FORBIDDEN_TARGET_DIRS.includes(s));
  }

  return /^\/?(?:eval|bench|test)(?:\/|$)/.test(normalized);
}

function listProdFiles(rootDir = ROOT) {
  const files = [];
  for (const dir of PROD_DIRS) {
    const absDir = path.join(rootDir, dir);
    if (!fs.existsSync(absDir)) continue;
    (function walk(current) {
      for (const ent of fs.readdirSync(current, { withFileTypes: true })) {
        if (ent.isDirectory()) {
          if (SKIP_DIRS.has(ent.name)) continue;
          walk(path.join(current, ent.name));
        } else {
          const ext = path.extname(ent.name).toLowerCase();
          if (PROD_EXTS.has(ext)) files.push(path.join(current, ent.name));
        }
      }
    })(absDir);
  }
  return files.sort();
}

function inspectProdImports(rootDir = ROOT) {
  const files = listProdFiles(rootDir);
  const violations = [];
  for (const absFile of files) {
    let src;
    try { src = fs.readFileSync(absFile, 'utf8'); } catch (_) { continue; }
    const ext = path.extname(absFile).toLowerCase();
    const rel = path.relative(rootDir, absFile).replace(/\\/g, '/');
    const specs = extractImportSpecifiers(src, ext);
    for (const s of specs) {
      if (isForbiddenEvalTarget(absFile, s, rootDir)) {
        violations.push({
          path: rel,
          kind: 'prod-imports-eval',
          specifier: s.specifier,
          importKind: s.kind,
          why: `production module must not import eval/bench/test target "${s.specifier}"`,
        });
      }
    }
  }
  return { scannedProdFiles: files.length, violations };
}

function inspectEvalHygiene(rootDir = ROOT, relFiles = DEFAULT_EVAL_HYGIENE_FILES) {
  const violations = [];
  let scanned = 0;
  for (const rel of relFiles) {
    const abs = path.isAbsolute(rel) ? rel : path.join(rootDir, rel);
    if (!fs.existsSync(abs)) continue;
    scanned++;
    const text = fs.readFileSync(abs, 'utf8');
    const label = path.relative(rootDir, abs).replace(/\\/g, '/');
    for (const rule of EVAL_HYGIENE_PATTERNS) {
      if (rule.re.test(text)) {
        violations.push({
          path: label,
          kind: 'eval-hygiene',
          rule: rule.name,
          why: `${rule.why} found in generic eval module`,
        });
      }
    }
  }
  return { scannedEvalFiles: scanned, violations };
}

function checkEvalBoundary(rootDir = ROOT, opts = {}) {
  const prod = inspectProdImports(rootDir);
  const evalHygiene = inspectEvalHygiene(rootDir, opts.evalFiles || DEFAULT_EVAL_HYGIENE_FILES);
  const violations = [...prod.violations, ...evalHygiene.violations];
  return {
    ok: violations.length === 0,
    scannedProdFiles: prod.scannedProdFiles,
    scannedEvalFiles: evalHygiene.scannedEvalFiles,
    violations,
  };
}

function main(argv = process.argv.slice(2), rootDir = ROOT) {
  const asJson = argv.includes('--json');
  const res = checkEvalBoundary(rootDir);
  if (asJson) {
    process.stdout.write(JSON.stringify(res, null, 2) + '\n');
  } else if (!res.ok) {
    console.error(`✗ eval-boundary: ${res.violations.length} violation(s)`);
    for (const v of res.violations) {
      console.error(`  [${v.kind}] ${v.path} — ${v.why}`);
    }
  } else {
    console.log(`✓ eval-boundary: ${res.scannedProdFiles} production files clean (0 eval/bench/test imports) & ${res.scannedEvalFiles} eval modules hygiene-clean`);
  }
  process.exit(res.ok ? 0 : 1);
}

if (require.main === module) {
  main();
}

module.exports = {
  PROD_DIRS,
  FORBIDDEN_TARGET_DIRS,
  DEFAULT_EVAL_HYGIENE_FILES,
  stripComments,
  extractImportSpecifiers,
  isForbiddenEvalTarget,
  inspectProdImports,
  inspectEvalHygiene,
  checkEvalBoundary,
  main,
};
