// test/bel500-popup-status-sync.test.js — BEL-500：弹窗启动必须同步 getPageStatus().enabled，
// 且不被用户抢先点击 #btn-translate 后的晚到启动回包覆盖。
'use strict';

const fs = require('fs');
const path = require('path');
const { describe, test, ok, eq, loadSrc } = require('./harness');
const { stripComments } = require('./lib/strip-comments');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const S = loadSrc('src/pages/popup-status.js', 'PopupStatus').PopupStatus;

describe('BEL-500 · syncBootTranslated 纯判据', () => {
  test('页面已通过 FAB 翻译（getPageStatus.enabled === true）⇒ true', () => {
    eq(S.syncBootTranslated({ enabled: true, url: 'https://example.com/' }), true);
  });

  test('页面未翻译或无内容脚本（enabled === false / null / undefined）⇒ false', () => {
    eq(S.syncBootTranslated({ enabled: false, url: 'https://example.com/' }), false);
    eq(S.syncBootTranslated(null), false);
    eq(S.syncBootTranslated(undefined), false);
    eq(S.syncBootTranslated({}), false);
  });

  test('竞态保护：用户在慢速 getPageStatus（含 300ms iframe 探针）返回前已点击切换，晚到回包不得覆盖', () => {
    eq(S.syncBootTranslated({ enabled: false }, { userToggled: true, current: true }), true);
    eq(S.syncBootTranslated({ enabled: true }, { userToggled: true, current: false }), false);
  });
});

describe('BEL-500 · popup.jsx boot 接线与竞态锁', () => {
  const src = stripComments(read('src/pages/popup.jsx'));

  test('★ boot useEffect 在收到 getPageStatus 后同步 pageTranslated（经 syncBootTranslated）', () => {
    const bootStart = src.indexOf("sendToPage('getPageStatus')");
    ok(bootStart > 0, '未找到 getPageStatus 启动调用');
    const bootBlock = src.slice(bootStart, bootStart + 500);
    ok(/setPageTranslated\s*\(/.test(bootBlock),
      'popup.jsx boot 收到 getPageStatus 后遗漏 setPageTranslated —— 页内点 FAB 翻译后弹窗会谎报未翻译');
    ok(/syncBootTranslated\s*\(/.test(bootBlock),
      'popup.jsx boot 应经 syncBootTranslated 同步状态以保留竞态防线');
  });

  test('★ onTranslate 成功分支置位 userToggledRef，防止慢速 getPageStatus 回包盖回旧态', () => {
    const fnStart = src.indexOf('async function onTranslate()');
    const fnEnd = src.indexOf('function onAppRowClick');
    ok(fnStart > 0 && fnEnd > fnStart, '未找到 onTranslate 函数体');
    const body = src.slice(fnStart, fnEnd);
    const marks = (body.match(/userToggledRef\.current\s*=\s*true/g) || []).length;
    ok(marks >= 2, `onTranslate 的 disablePage 与 translatePage 成功分支都应置位 userToggledRef（当前仅 ${marks} 处）`);
  });
});
