// DEF-001: settings summary rows and the quota card must repaint when the
// interface language changes. Ported from release/1.23.4-rc-fixes
// (c831b88e / 49cd957a). Assertions are the store-tip source checks; the
// runner here is test/harness.js (this repo's test/run.js is CommonJS).
'use strict';
const fs = require('fs');
const path = require('path');
const { test, ok, match } = require('./harness');

const ROOT = path.join(__dirname, '..');
const src = fs.readFileSync(path.join(ROOT, 'src/app/settings-view.jsx'), 'utf8');

test('DEF-001: uiLang change repaints all derived Settings values', () => {
  // The bug was: select labels were refilled, but React state / grant card
  // strings were not. The effect must call paintNow(), not only populateStatic().
  const end = src.indexOf('}, [detail, busGen]');
  const start = src.lastIndexOf('useLayoutEffect(() => {', end);
  const effect = src.slice(start, end);
  match(effect, /stored !== uiLangNow\.current/);
  match(effect, /populateStatic\(\)/);
  match(effect, /paintNow\(\)/);
  ok(effect.indexOf('paintNow()') > effect.indexOf('populateStatic()'),
    'paintNow must run after the selects are repopulated');
});

test('DEF-001: paintNow derives the summary/current-value strings from t()', () => {
  const paint = src.slice(src.indexOf('async function paintNow()'), src.indexOf('// ── 接线'));
  for (const needle of ['updateFollowLabel()', 'setUiLangText(', 'setTargetLangText(', 'paintGrant(']) {
    ok(paint.includes(needle), `paintNow missing ${needle}`);
  }
});

test('DEF-001: repaint also follows PageText locale when no SettingsStore bus fires', () => {
  match(src, /const visibleUiLang = PageText\.getUiLang\(\)/);
  match(src, /\[visibleUiLang\]/);
  match(src, /visibleUiLang === uiLangNow\.current/);
});
