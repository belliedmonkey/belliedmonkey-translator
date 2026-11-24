import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.join(import.meta.dirname, '..');
const src = fs.readFileSync(path.join(ROOT, 'src/app/settings-view.jsx'), 'utf8');

test('DEF-001: uiLang change repaints all derived Settings values', () => {
  // The bug was: select labels were refilled, but React state / grant card
  // strings were not. The effect must call paintNow(), not only populateStatic().
  const effect = src.slice(src.indexOf('useLayoutEffect(() => {'), src.indexOf('}, [detail, busGen]'));
  assert.match(effect, /stored !== uiLangNow\.current/);
  assert.match(effect, /populateStatic\(\)/);
  assert.match(effect, /paintNow\(\)/);
  assert.ok(effect.indexOf('paintNow()') > effect.indexOf('populateStatic()'),
    'paintNow must run after the selects are repopulated');
});

test('DEF-001: paintNow derives the summary/current-value strings from t()', () => {
  const paint = src.slice(src.indexOf('async function paintNow()'), src.indexOf('// ── 接线'));
  for (const needle of ['updateFollowLabel()', 'setUiLangText(', 'setTargetLangText(', 'paintGrant(']) {
    assert.ok(paint.includes(needle), `paintNow missing ${needle}`);
  }
});

test('DEF-001: repaint also follows PageText locale when no SettingsStore bus fires', () => {
  const src2 = fs.readFileSync(path.join(ROOT, 'src/app/settings-view.jsx'), 'utf8');
  assert.match(src2, /const visibleUiLang = PageText\.getUiLang\(\)/);
  assert.match(src2, /\[visibleUiLang\]/);
  assert.match(src2, /visibleUiLang === uiLangNow\.current/);
});
