import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.join(import.meta.dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

test('DEF-003: empty file is rejected before bytes/storage', () => {
  const s = read('src/shared/doc-view.js');
  const a = s.indexOf("if (!file.size)");
  const b = s.indexOf('const bytes = new Uint8Array(await file.arrayBuffer())');
  assert.ok(a > 0 && b > a, 'file.size guard must precede arrayBuffer/store');
  assert.match(s.slice(a, a + 160), /doc_page_empty/);
});

test('DEF-004: only a real write marks the unit written', () => {
  const s = read('src/shared/doc-view.js');
  const block = s.slice(s.indexOf('async function maybeWrite'), s.indexOf('showList();', s.indexOf('async function maybeWrite')));
  assert.match(block, /if \(wrote\) \{[\s\S]*u\._written = true/);
  assert.ok(block.indexOf('if (wrote)') < block.indexOf('u._written = true'));
});

test('DEF-001: docs entry has a repaint API and shell calls it', () => {
  const d = read('src/app/docs-model.js');
  const sh = read('src/app/shell-model.js');
  assert.match(d, /function paintStatic\(\)/);
  assert.match(d, /paintStatic,\s*open/);
  assert.match(sh, /AppDocs\.paintStatic\(\)/);
});
