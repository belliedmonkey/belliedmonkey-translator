// Runtime locale boundary for settings-locale.js (01490580). Loads the real
// generated i18n table and PageText, then the real settings-locale module.
// Same assertions as the store tip; registered on test/harness.js so
// `node test/run.js` actually runs them.
'use strict';
const { test, ok, eq, match, deepEq, loadModule, loadSrc } = require('./harness');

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
  eq(a.quotaTitle, 'Free credit');
  eq(a.uiLangText, 'English');
  match(a.targetLangText, /^Follow interface language/);
  match(a.followLabel, /^Follow interface language \(/);

  PageText.setUiLang('zh_CN');
  const b = zh(PageText.t);
  eq(b.quotaTitle, '免费额度');
  eq(b.uiLangText, '简体中文');
  eq(b.targetLangText, '跟随界面语言');
  match(b.followLabel, /^跟随界面语言（/);
  ok(!/Free credit|Follow interface|English/.test(JSON.stringify(b)));

  PageText.setUiLang('en');
  const c = en(PageText.t);
  deepEq(c, a);
  ok(!/免费额度|跟随/.test(JSON.stringify(c)));
});
