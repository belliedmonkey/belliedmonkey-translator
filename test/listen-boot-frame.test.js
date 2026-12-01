// Cold start paints the loading line before any home / dashboard content.
// A DOM node inside a hidden section does not count: the line has to be in the
// first frame a person can see, and a percent template is not that frame.
const fs = require('fs');
const path = require('path');
const { test, ok, eq } = require('./harness');
const { bootApp } = require('./lib/app-boot');

const ROOT = path.join(__dirname, '..');
const LOADING = '正在读取设置与语言包…';

function visiblePrep(html) {
  const prepAt = html.indexOf('id="app-boot-prep"');
  const mainAt = html.indexOf('<main id="app">');
  const prepTag = html.slice(html.lastIndexOf('<p', prepAt), html.indexOf('>', prepAt) + 1);
  return { prepAt, mainAt, prepTag, hidden: /\shidden\b/.test(prepTag) };
}

test('首帧文案在文档里，而且不在会被整段藏起来的屏幕里', () => {
  const html = fs.readFileSync(path.join(ROOT, 'app/index.html'), 'utf8');
  const v = visiblePrep(html);
  ok(v.prepAt > 0, '没有 app-boot-prep');
  ok(v.mainAt > v.prepAt, '加载文案必须在 #app 之外，React 换掉 #app 时不能把它一起换掉');
  ok(!v.hidden, '加载行自己不能带 hidden');
  ok(html.indexOf(LOADING) >= 0, '首帧文案应当是 listen_prep_loading 的那句');
  ok(!/下载中\s*0%/.test(html), '未就绪的首帧不应当写百分比');
  const shell = fs.readFileSync(path.join(ROOT, 'src/app/AppShell.jsx'), 'utf8');
  ok(/id="signed-in"\s+hidden/.test(shell), '首页在壳子判定完之前应当是 hidden');
});

test('未就绪时可见的第一块是加载文案，不是空窗，也不是首页', async () => {
  const app = bootApp({
    session: { userId: 'u-boot', accessToken: 'test-token' },
    store: { listenPacksDone: 1 },
    ready: true,
  });
  app.boot();
  const prep = app.el('app-boot-prep');
  const home = app.el('signed-in');
  ok(prep.hidden === false, '第一拍加载行应当可见');
  eq(String(prep.textContent || '').trim(), LOADING);
  ok(home.hidden === true, '第一拍不应当已经是首页');
  ok(!/下载中\s*0%/.test(String(prep.textContent || '')), '第一拍不应当是下载中 0%');
  const saw = { prep: String(prep.textContent || '').trim(), prepHidden: prep.hidden, homeHidden: home.hidden };
  const homeUp = await app.waitForScreen('home', 1500);
  ok(homeUp, '首页应当在加载帧之后出现');
  ok(saw.prep === LOADING && saw.prepHidden === false && saw.homeHidden === true,
    '揭开首页之前，可见内容应当是加载文案');
  ok(prep.hidden === true, '首页揭开后加载行应当收起');
  ok(home.hidden === false, '收起加载行时首页应当在');
});
