// test/vm-globals-guard.test.js — Class 1 gate (BEL-376 / Node 20 vs Node 22 + VM global drift).
//
// Invariants enforced:
// 1. No bare browser-only globals (`navigator`, `ResizeObserver`, `matchMedia`) in `src/**/*.{js,jsx}`
//    or `extension/content/*.js` without an explicit `typeof <global>` (or `typeof window !== 'undefined'
//    && typeof window.matchMedia === 'function'`) guard so Node 20 CI and bare `vm` sandboxes match Node 22+.
// 2. Every non-JSX model/store/shared/lib module under `src/` boots in a minimal `vm` sandbox
//    (`navigator`, `chrome`, `ResizeObserver`, `matchMedia`, `window`, `document`, `btoa` omitted)
//    with zero uncaught exceptions and zero `console.error` calls (including `settings-store.bindStorage()`).
const fs = require('fs');
const path = require('path');
const { describe, test, ok, eq, loadModule, loadSrc } = require('./harness');

const ROOT = path.join(__dirname, '..');

function walkFiles(dir) {
  const out = [];
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) out.push(...walkFiles(p));
    else out.push(p);
  }
  return out;
}

// Replace string literals and comments with spaces while keeping line breaks intact so line numbers match.
function stripCommentsAndStrings(src) {
  let out = '';
  let i = 0;
  const n = src.length;
  while (i < n) {
    const c = src[i];
    const next = src[i + 1];
    if (c === '/' && next === '/') {
      while (i < n && src[i] !== '\n') { out += ' '; i++; }
      continue;
    }
    if (c === '/' && next === '*') {
      out += '  ';
      i += 2;
      while (i < n && !(src[i] === '*' && src[i + 1] === '/')) {
        out += src[i] === '\n' ? '\n' : ' ';
        i++;
      }
      if (i < n) { out += '  '; i += 2; }
      continue;
    }
    if (c === '\'' || c === '"' || c === '`') {
      const quote = c;
      out += ' ';
      i++;
      while (i < n) {
        if (src[i] === '\\' && i + 1 < n) {
          out += src[i + 1] === '\n' ? '\n' : '  ';
          i += 2;
          continue;
        }
        if (src[i] === quote) { out += ' '; i++; break; }
        out += src[i] === '\n' ? '\n' : ' ';
        i++;
      }
      continue;
    }
    out += c;
    i++;
  }
  return out;
}

function findUnguardedGlobals(relPath, raw) {
  const code = stripCommentsAndStrings(raw);
  const lines = code.split('\n');
  const violations = [];
  const checkGlobal = (name, guardPattern, lookback) => {
    const hits = [];
    const re = new RegExp(`\\b(${name})\\b`, 'g');
    for (let idx = 0; idx < lines.length; idx++) {
      const line = lines[idx];
      re.lastIndex = 0;
      let m;
      while ((m = re.exec(line)) !== null) {
        const before = line.slice(0, m.index);
        if (/\.\s*$/.test(before)) continue;
        if (/^\s*:/.test(line.slice(m.index + m[0].length))) continue;
        const winStart = Math.max(0, idx - lookback);
        const chunk = lines.slice(winStart, idx + 1).join('\n');
        if (!guardPattern.test(chunk)) {
          hits.push(`${relPath}:${idx + 1}: unguarded \`${name}\` (add typeof ${name} !== 'undefined' guard)`);
        }
      }
    }
    return hits;
  };
  violations.push(...checkGlobal('navigator', /typeof\s+navigator\b/, 6));
  violations.push(...checkGlobal('ResizeObserver', /typeof\s+ResizeObserver\b/, 3));
  // Check both bare `matchMedia` and `window.matchMedia`
  for (let idx = 0; idx < lines.length; idx++) {
    const line = lines[idx];
    const re = /\bmatchMedia\b/g;
    let m;
    while ((m = re.exec(line)) !== null) {
      if (/^\s*:/.test(line.slice(m.index + m[0].length))) continue;
      const chunk = lines.slice(Math.max(0, idx - 3), idx + 1).join('\n');
      const okBare = /typeof\s+matchMedia\b/.test(chunk);
      const okWin = /typeof\s+window\b/.test(chunk) && /(typeof\s+window\.matchMedia\b|window\.matchMedia\s*&&)/.test(chunk);
      if (!okBare && !okWin) {
        violations.push(`${relPath}:${idx + 1}: unguarded \`matchMedia\` (guard with typeof window !== 'undefined' && typeof window.matchMedia === 'function')`);
      }
    }
  }
  return violations;
}

describe('BEL-376 Class 1 — VM globals & Node 20 drift gate', () => {
  test('all src/**/*.{js,jsx} and extension/content/*.js guard navigator / ResizeObserver / matchMedia', () => {
    const files = [
      ...walkFiles(path.join(ROOT, 'src')).filter((p) => /\.(js|jsx)$/.test(p)),
      ...walkFiles(path.join(ROOT, 'extension/content')).filter((p) => /\.js$/.test(p)),
    ].sort();
    ok(files.length >= 60, `expected >= 60 source files, got ${files.length}`);
    const bad = [];
    for (const abs of files) {
      const rel = path.relative(ROOT, abs);
      bad.push(...findUnguardedGlobals(rel, fs.readFileSync(abs, 'utf8')));
    }
    eq(bad.join('\n'), '', `Unguarded VM globals found:\n${bad.join('\n')}`);
  });

  test('every non-JSX module in src/ boots cleanly in a minimal `{}` VM sandbox without console.error', () => {
    const targets = walkFiles(path.join(ROOT, 'src'))
      .map((p) => path.relative(ROOT, p))
      .filter((rel) => /^src\/(store|lib|shared|app)\/[^/]+\.js$|^src\/pages\/(options-model|popup-perm)\.js$/.test(rel) && !/-host\.js$/.test(rel))
      .sort();
    ok(targets.length >= 40, `expected >= 40 src JS modules, got ${targets.length}`);
    const LearnScheduler = loadModule('content/learn-scheduler.js', 'LearnScheduler', {});
    const LearnDriving = loadModule('content/learn-driving.js', 'LearnDriving', {});
    const ListenCore = require('../app/listen-core.js');
    const captured = [];
    for (const rel of targets) {
      loadSrc(rel, '__m', {
        LearnScheduler,
        LearnDriving,
        ListenCore,
        console: {
          log: () => {},
          warn: () => {},
          error: (...args) => captured.push(`${rel}: ${args.map(String).join(' ')}`),
        },
      });
    }
    eq(captured.join('\n'), '', `Unexpected console.error during minimal VM boot:\n${captured.join('\n')}`);
  });

  test('settingsModel.myLangOf({}) works in bare VM sandbox without global navigator', () => {
    const ListenCore = require('../app/listen-core.js');
    const ctx = loadSrc('src/app/settings-model.js', 'settingsModel', {
      ListenCore,
      console: { log: () => {}, warn: () => {}, error: () => {} },
    });
    const api = (ctx.settingsModel && ctx.settingsModel.default) || ctx.settingsModel;
    eq(api.myLangOf({}), 'zh');
    eq(api.myLangOf({ listenMyLang: 'ja-JP' }), 'ja');
    eq(api.myLangOf({ uiLang: 'en-US' }), 'en');
  });
});
