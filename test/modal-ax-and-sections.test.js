// test/modal-ax-and-sections.test.js — Class 4 gates (BEL-376 / BEL-346 AX & View Exclusivity).
//
// Invariants enforced:
// 1. Repo-wide ban on `aria-modal` attributes in shipped markup/JS (src/, app/, extension/).
//    In macOS/iOS WKWebView, `aria-modal` collapses ancestor Accessibility trees to 0 elements;
//    all dialogs/sheets must use `src/shared/modal-inert.js` (`acquireModalInert`) instead.
// 2. Runtime behavior check of `acquireModalInert`: ancestor siblings at each level to <body>
//    become `inert = true` while open and cleanly restore `inert = false` + focus on close.
// 3. Single canonical `TOP_SECTIONS` + `showOnlySection` in `src/app/sections.js`; no raw
//    `$(sectionId).hidden = false` outside `sections.js`, and every navigation flow maintains
//    `visibleTopSections(doc).length === 1`.
const fs = require('fs');
const path = require('path');
const { describe, test, ok, eq, deepEq, loadSrc } = require('./harness');

const ROOT = path.join(__dirname, '..');

function walkFiles(dir, ignoreDirs = new Set()) {
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ent.isDirectory()) {
      if (ignoreDirs.has(ent.name)) continue;
      out.push(...walkFiles(path.join(dir, ent.name), ignoreDirs));
    } else {
      out.push(path.join(dir, ent.name));
    }
  }
  return out;
}

function stripComments(relPath, raw) {
  if (/\.(html?|css)$/i.test(relPath)) {
    return raw.replace(/<!--[\s\S]*?-->/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
  }
  return raw.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
}

describe('BEL-376 Class 4 — Modal AX inertness (no aria-modal)', () => {
  test('zero aria-modal attributes remain across src/, app/, and extension/', () => {
    const files = [
      ...walkFiles(path.join(ROOT, 'src')),
      ...walkFiles(path.join(ROOT, 'app')),
      ...walkFiles(path.join(ROOT, 'extension'), new Set(['vendor'])),
    ].filter((p) => /\.(js|jsx|html|css)$/i.test(p)).sort();
    const hits = [];
    for (const abs of files) {
      const rel = path.relative(ROOT, abs);
      const code = stripComments(rel, fs.readFileSync(abs, 'utf8'));
      const lines = code.split('\n');
      for (let i = 0; i < lines.length; i++) {
        if (/\baria-modal\b/i.test(lines[i])) {
          hits.push(`${rel}:${i + 1}: ${lines[i].trim()}`);
        }
      }
    }
    eq(hits.join('\n'), '', `Found aria-modal in code (collapses WKWebView AX tree; use acquireModalInert):\n${hits.join('\n')}`);
  });

  test('every modal surface wires acquireModalInert from src/shared/modal-inert.js', () => {
    const expectedCallers = [
      'src/shared/dialog.jsx',
      'src/app/agent-face.js',
      'src/app/iap-sheet.jsx',
    ];
    for (const rel of expectedCallers) {
      const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
      ok(/acquireModalInert\s*\(/.test(src), `${rel} must call acquireModalInert(...)`);
    }
    const gfSrc = fs.readFileSync(path.join(ROOT, 'src/app/grant-first-value.js'), 'utf8');
    ok(!/gf-mask|role['"]\s*,\s*['"]dialog/.test(gfSrc), 'grant-first-value.js is now an inline home card and must not mount a modal overlay');
  });

  test('acquireModalInert marks nested & body-level non-modal siblings inert and restores focus on release', () => {
    const mod = loadSrc('src/shared/modal-inert.js', 'modalInert', {});
    const acquireModalInert = typeof mod.modalInert === 'function'
      ? mod.modalInert
      : (mod.modalInert && (mod.modalInert.acquireModalInert || mod.modalInert.default));

    const makeEl = (id, children = []) => {
      const el = {
        id,
        inert: false,
        hidden: false,
        disabled: false,
        isConnected: true,
        parentElement: null,
        children,
        focused: false,
        focus() { this.focused = true; doc.activeElement = this; },
        addEventListener() {},
        removeEventListener() {},
        querySelectorAll() { return []; },
      };
      for (const c of children) c.parentElement = el;
      return el;
    };

    const prevFocus = makeEl('trigger-btn');
    const doc = { activeElement: prevFocus, body: null };
    const sheet = makeEl('app-listen-quota-sheet');
    const listenHdr = makeEl('listen-hdr');
    const appListen = makeEl('app-listen', [listenHdr, sheet]);
    const signedIn = makeEl('signed-in');
    const appMain = makeEl('app', [signedIn, appListen]);
    const status = makeEl('status');
    doc.body = makeEl('body', [appMain, status]);
    sheet.ownerDocument = doc;

    const release = acquireModalInert(sheet, { document: doc });
    eq(listenHdr.inert, true, 'sibling inside #app-listen should be inert');
    eq(signedIn.inert, true, 'sibling section inside #app should be inert');
    eq(status.inert, true, 'sibling #status under <body> should be inert');
    eq(sheet.inert, false, 'modal overlay itself must not be inert');
    eq(appListen.inert, false, 'ancestor of modal must not be inert');
    eq(appMain.inert, false, 'root ancestor of modal must not be inert');

    release();
    eq(listenHdr.inert, false);
    eq(signedIn.inert, false);
    eq(status.inert, false);
    eq(prevFocus.focused, true, 'releasing modal should restore prior focus');
  });
});

describe('BEL-376 Class 4 — 7 top-section mutual exclusivity gate', () => {
  const SECTIONS = ['signed-in', 'signed-out', 'review-view', 'app-listen', 'app-docs', 'app-drive', 'app-settings'];

  test('no raw section reveals (`.hidden = false`) or duplicate section arrays exist outside src/app/sections.js', () => {
    const files = walkFiles(path.join(ROOT, 'src')).filter((p) => /\.(js|jsx)$/i.test(p)).sort();
    const idAlt = SECTIONS.join('|');
    const rawRevealRe = new RegExp(`(?:\\$\\(\\s*['"](?:${idAlt})['"]\\s*\\)|document\\.getElementById\\(\\s*['"](?:${idAlt})['"]\\s*\\)|\\bbackTarget\\b|\\bcameFrom\\b)[^;\\n]*\\.hidden\\s*=\\s*false`);
    const bad = [];
    for (const abs of files) {
      const rel = path.relative(ROOT, abs);
      if (rel === 'src/app/sections.js') continue;
      const code = stripComments(rel, fs.readFileSync(abs, 'utf8'));
      const lines = code.split('\n');
      for (let i = 0; i < lines.length; i++) {
        if (rawRevealRe.test(lines[i])) {
          bad.push(`${rel}:${i + 1}: raw section reveal (use showOnlySection(document, id)): ${lines[i].trim()}`);
        }
        // Check for duplicate section ID arrays (>= 4 top sections in one array literal)
        if (/\[/.test(lines[i])) {
          const slice = lines.slice(i, i + 4).join(' ');
          const hits = SECTIONS.filter((id) => slice.includes(`'${id}'`) || slice.includes(`"${id}"`));
          if (hits.length >= 4 && !rel.startsWith('test/')) {
            bad.push(`${rel}:${i + 1}: duplicate TOP_SECTIONS array (${hits.join(', ')}) — import TOP_SECTIONS from ./sections.js`);
          }
        }
      }
    }
    eq(bad.join('\n'), '', `Section exclusivity lint violations:\n${bad.join('\n')}`);
  });

  test('showOnlySection and docs-model keep visibleTopSections(doc).length === 1 across stale visible sections', () => {
    const secCtx = loadSrc('src/app/sections.js', 'sectionsMod', {});
    const { TOP_SECTIONS, showOnlySection, hideAllSections, visibleTopSections } = secCtx.sectionsMod;

    const nodes = new Map();
    const doc = {
      head: { appendChild() {} },
      getElementById: (id) => nodes.get(id) || null,
      createElement: () => ({ ownerDocument: null, className: '', style: {}, dataset: {}, children: [], appendChild() {}, append() {}, addEventListener() {}, setAttribute() {}, remove() {}, querySelector() { return null; }, querySelectorAll() { return []; } }),
    };
    for (const id of [...TOP_SECTIONS, 'app-docs-entry', 'app-docs-entry2', 'app-docs-root']) {
      nodes.set(id, { id, hidden: true, ownerDocument: doc, innerHTML: '', appendChild() {}, querySelector() { return null; }, querySelectorAll() { return []; }, addEventListener() {} });
    }
    // Simulate broken prior state with 2 visible sections simultaneously
    nodes.get('signed-in').hidden = false;
    nodes.get('app-settings').hidden = false;

    eq(visibleTopSections(doc).length, 2);
    showOnlySection(doc, 'app-listen');
    deepEq(visibleTopSections(doc), ['app-listen']);

    hideAllSections(doc);
    deepEq(visibleTopSections(doc), []);

    // Docs model open()/leave() clears any stale sections too
    const docsCtx = loadSrc('src/app/docs-model.js', 'docsMod', {
      document: doc,
      chrome: { storage: { local: { get: (_k, cb) => cb({}) } } },
      Registry: { langs: () => [], provider: () => null },
      PageText: { t: (_k, fb) => fb },
      SETTINGS_SCHEMA: { keysFor: () => [] },
      MTTelemetry: { track: () => {}, once: () => {} },
      DocStore: { list: async () => [], remove: async () => {} },
      DocCore: {},
      DocReader: {},
      PdfJsLoader: {},
      EngineState: { resolve: (p) => p || '', visionOf: () => false },
      TranslationAPI: { resolveProvider: (p) => p || '' },
      TranslationCore: { DEFAULT_TARGET_LANG: 'zh-CN' },
      LearnRules: { langAllowed: () => true },
      LearnModel: { shouldCapture: () => false },
      LearnStore: {},
      LearnDialog: { confirm: async () => true },
    });
    const docsApi = (docsCtx.docsMod && docsCtx.docsMod.default) || docsCtx.docsMod;
    nodes.get('signed-in').hidden = false;
    nodes.get('review-view').hidden = false;
    docsApi.open(null);
    deepEq(visibleTopSections(doc), ['app-docs'], 'docsModel.open must leave only #app-docs visible');
    docsApi.leave();
    deepEq(visibleTopSections(doc), ['signed-in'], 'docsModel.leave must leave only origin section visible');
  });
});
