// DEF-003 / DEF-004 / docs-entry repaint (9b022446) plus the Firefox module
// background (e559afe1). Source checks from the store tip; the Firefox
// assertion is added here because that fix had no store-side test file.
// Registered on test/harness.js so `node test/run.js` runs them.
'use strict';
const fs = require('fs');
const path = require('path');
const { test, ok, match } = require('./harness');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

test('DEF-003: empty file is rejected before bytes/storage', () => {
  const s = read('src/shared/doc-view.js');
  const a = s.indexOf('if (!file.size)');
  const b = s.indexOf('const bytes = new Uint8Array(await file.arrayBuffer())');
  ok(a > 0 && b > a, 'file.size guard must precede arrayBuffer/store');
  match(s.slice(a, a + 160), /doc_page_empty/);
});

test('DEF-004: only a real write marks the unit written', () => {
  const s = read('src/shared/doc-view.js');
  const block = s.slice(s.indexOf('async function maybeWrite'), s.indexOf('showList();', s.indexOf('async function maybeWrite')));
  match(block, /if \(wrote\) \{[\s\S]*u\._written = true/);
  ok(block.indexOf('if (wrote)') < block.indexOf('u._written = true'));
});

test('DEF-001: docs entry has a repaint API and shell calls it', () => {
  const d = read('src/app/docs-model.js');
  const sh = read('src/app/shell-model.js');
  match(d, /function paintStatic\(\)/);
  match(d, /paintStatic,\s*open/);
  match(sh, /AppDocs\.paintStatic\(\)/);
});

test('Firefox background scripts load as an ES module', () => {
  const s = read('build.js');
  const fn = s.slice(s.indexOf('function patchManifestForFirefox'), s.indexOf('function generateIcons'));
  match(fn, /type:\s*'module'/);
  match(fn, /scripts:\s*\['background\.js'\]/);
});
