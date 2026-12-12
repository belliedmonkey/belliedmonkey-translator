// test/app-bel335-subpage-title-optical.test.js — BEL-335 · 设置子页导航标题竖向光学微调。
//
// 真机基准（ZHAO的iPhone / iPhone 14 Pro / iOS 27.0，逻辑宽 393pt）：
// 子页标题 CSS 30px/700、行盒 y104 h34.5，墨迹 y107.33–134.33；r2 稿墨迹 y106–132。
// 顶 +1.33pt、底 +2.33pt（真机系统字体墨迹比稿高 1pt），底边超出 ±1pt 间距硬门。
//
// 本测试钉住：字号/字重/行高/字体/文案/导航结构不动；只把标题块上移 1.83pt
// （margin-top -1.83px），并用等量 margin-bottom 9.83px 补回，保证顶栏总高不变、
// 后续卡片不位移。子页「返回」与主页「完成」的既有光学修（4.66px）不得被带走。
const fs = require('fs');
const path = require('path');
const { describe, test, ok, eq } = require('./harness');

const ROOT = path.join(__dirname, '..');
const VIEW = fs.readFileSync(path.join(ROOT, 'src/app/settings-view.jsx'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '');
const SETTINGS_SHELL = fs.readFileSync(path.join(ROOT, 'src/shared/settings/SettingsShell.jsx'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '');
const CSS = fs.readFileSync(path.join(ROOT, 'app/style.css'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '');

const ruleIn = (hay, sel) => {
  const esc = sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = new RegExp(esc + '\\s*\\{([^}]*)\\}').exec(hay);
  return m ? m[1] : '';
};
const narrow = (/@media \(max-width: 719\.98px\) \{([\s\S]*?)\n\}/.exec(CSS) || [])[1] || '';

describe('BEL-335 · 设置子页标题光学微调', () => {
  test('子页标题：30/700/1.15 与文案不变，只做 -1.83px / +9.83px 的平移补偿', () => {
    const title = ruleIn(CSS, '#settings-subpage-title');
    ok(title, '没有 #settings-subpage-title 规则');
    ok(/font-size\s*:\s*30px/.test(title), '子页标题字号被改：' + title);
    ok(/font-weight\s*:\s*700/.test(title), '子页标题字重被改：' + title);
    ok(/line-height\s*:\s*1\.15/.test(title), '子页标题行高被改：' + title);
    ok(/margin\s*:\s*-1\.83px\s+0\s+9\.83px/.test(title),
      '光学平移不是 -1.83px 0 9.83px：' + title);
    // 上移量与 margin-bottom 补偿量必须相等：否则顶栏总高变化，下面的卡片会跟着跑。
    const top = Number((/margin\s*:\s*(-?\d+(?:\.\d+)?)px/.exec(title) || [])[1]);
    const bottom = Number((/margin\s*:\s*-?\d+(?:\.\d+)?px\s+0\s+(\d+(?:\.\d+)?)px/.exec(title) || [])[1]);
    eq(-top, bottom - 8, '上移量必须由 margin-bottom 等量补回（原 margin-bottom = 8px）');
    // 只许用外边距平移；transform / top 会把标题行盒或后续布局带走。
    ok(!/(?:transform|translate|position)\s*:/.test(title), '标题混入了位移/定位写法：' + title);
    ok(/id="settings-subpage-title">\{subpageTitle\}/.test(SETTINGS_SHELL)
      && /subpageTitle=\{subpageTitle\(page, t\)\}/.test(VIEW),
      '子页标题文案/数据源被改');
  });

  test('子页「返回」与顶栏结构不动', () => {
    const back = ruleIn(CSS, '#settings-subpage-back');
    ok(/font-size\s*:\s*17px/.test(back), '子页「返回」字号被改：' + back);
    ok(/min-height\s*:\s*44px/.test(back), '子页「返回」44pt 盒被改：' + back);
    ok(/padding\s*:\s*0/.test(back), '子页「返回」被动到：' + back);
    ok(!/(?:transform|translate|top)\s*:/.test(back), '子页「返回」被加位移：' + back);
    const head = ruleIn(narrow, '#app-settings #settings-subpage-head');
    ok(/margin-top\s*:\s*-6px/.test(head), '子页顶栏整体位移被改：' + head);
    ok(/gap\s*:\s*7px/.test(head), '子页顶栏节奏被改：' + head);
    ok(/id="settings-subpage-back"[\s\S]{0,120}\{t\('settings_back', '返回'\)\}/.test(SETTINGS_SHELL)
      && /onBackHome=\{\(\) => goPage\('home'\)\}/.test(VIEW),
      '子页「返回」文案/出口被改');
  });

  test('主页「完成」的 BEL-334 光学修不被带走', () => {
    const done = ruleIn(narrow, '#app-settings #settings-back');
    ok(/padding\s*:\s*0\s+0\s+4\.66px/.test(done), '主页「完成」的 4.66px 光学修被改：' + done);
    ok(/min-height\s*:\s*44px/.test(done), '主页「完成」44pt 盒被改：' + done);
    ok(/font-size\s*:\s*17px/.test(done), '主页「完成」字号被改：' + done);
    ok(/font-weight\s*:\s*700/.test(done), '主页「完成」字重被改：' + done);
    eq((CSS.match(/4\.66px/g) || []).length, 1, '4.66px 漏到了别的规则');
    ok(!/#settings-subpage-(?:title|back)[^}]*4\.66px/.test(CSS), '4.66px 漏进子页顶栏');
  });
});
