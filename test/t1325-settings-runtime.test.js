import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { loadModule, loadSrc } from './harness.js';

// Load the REAL generated i18n table and PageText, then the real settings-locale
// module. This exercises PageText's actual locale lookup, not regexes over JSX.
const sandbox = {};
sandbox.window = sandbox;
sandbox.globalThis = sandbox;
loadModule('content/i18n-messages.js', sandbox);
const ctx = loadSrc('src/app/settings-locale.js', 'SettingsLocale', sandbox);
const derive = ctx.SettingsLocale;
const PageText = loadSrc('src/lib/i18n.js', 'PageText', sandbox).PageText;

const en = (t) => derive(t, { uiLangText: 'English' });
const zh = (t) => derive(t, { uiLangText: '简体中文' });

test('runtime: English -> Chinese -> English derived Settings values', () => {
  PageText.setUiLang('en');
  const a = en(PageText.t);
  assert.equal(a.quotaTitle, 'Free credit');
  assert.equal(a.uiLangText, 'English');
  assert.match(a.targetLangText, /^Follow interface language/);
  assert.match(a.followLabel, /^Follow interface language \(/);

  PageText.setUiLang('zh_CN');
  const b = zh(PageText.t);
  assert.equal(b.quotaTitle, '免费额度');
  assert.equal(b.uiLangText, '简体中文');
  assert.equal(b.targetLangText, '跟随界面语言');
  assert.match(b.followLabel, /^跟随界面语言（/);
  assert.ok(!/Free credit|Follow interface|English/.test(JSON.stringify(b)));

  PageText.setUiLang('en');
  const c = en(PageText.t);
  assert.deepEqual(c, a);
  assert.ok(!/免费额度|跟随/.test(JSON.stringify(c)));
});
