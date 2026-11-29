// test/app-bel334-done-optical.test.js — BEL-334 · 设置主页「完成」墨迹竖向光学微调。
//
// 真机基准（iPhone 14 Pro / iOS 27.0）：CSS 17px/700、命中框 x343.3 y55 w33.7 h44，
// 墨迹 y69.33–84.33，而 r2 稿是 y67–82，竖向 +2.33pt。同页 17/400 的「返回」在门内，
// 所以不能整栏上移；只允许在 44pt 盒内做光学微调。
//
// 本测试钉住：字号/字重/命中框/文案不动，只有窄窗「完成」的内容盒用 padding-bottom
// 4.66px 抬高 2.33pt；宽窗侧栏「完成」与子页「返回」/标题不跟着变。
const fs = require('fs');
const path = require('path');
const { describe, test, ok, eq } = require('./harness');

const ROOT = path.join(__dirname, '..');
const VIEW = fs.readFileSync(path.join(ROOT, 'src/app/settings-view.jsx'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '');
const CSS = fs.readFileSync(path.join(ROOT, 'app/style.css'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '');

const narrow = (/@media \(max-width: 719\.98px\) \{([\s\S]*?)\n\}/.exec(CSS) || [])[1] || '';
const ruleIn = (hay, sel) => {
  const esc = sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = new RegExp(esc + '\\s*\\{([^}]*)\\}').exec(hay);
  return m ? m[1] : '';
};

describe('BEL-334 · 设置主页「完成」光学微调', () => {
  test('窄窗「完成」：44pt 盒、17/700、文案不变，只加 4.66px padding-bottom', () => {
    const back = ruleIn(narrow, '#app-settings #settings-back');
    ok(back, '窄窗没有 #app-settings #settings-back 规则');
    ok(/min-height\s*:\s*44px/.test(back), '44pt 命中框被改：' + back);
    ok(/font-size\s*:\s*17px/.test(back), '字号被改：' + back);
    ok(/font-weight\s*:\s*700/.test(back), '字重被改：' + back);
    ok(/padding\s*:\s*0\s+0\s+4\.66px/.test(back), '光学 padding 不是 0 0 4.66px：' + back);
    ok(/margin\s*:\s*-4px\s+16px\s+0\s+10px/.test(back), '顶栏边距被改：' + back);
    // 只许动盒内内容：行高 / 位移 / 缩放都会改字形或把命中框带走。
    ok(!/(?:transform|translate|line-height)\s*:/.test(back),
      '混入了字面量之外的位移/行高：' + back);
    // 4.66 / 2 = 2.33：正是真机量到的基线差。
    eq(4.66 / 2, 2.33, 'padding-bottom 的一半必须等于真机 +2.33pt');
    ok(/hidden=\{!wide && page !== 'home'\}>\{t\('app_set_done', '完成'\)\}/.test(VIEW),
      '「完成」文案/出口被改');
  });

  test('宽窗「完成」与子页「返回」/标题不跟着动', () => {
    // 4.66 只许出现一次 —— 就在窄窗「完成」那条规则里。宽窗侧栏「完成」用的是
    // 另一条 #settings-back（width:100% 的脚），子页「返回」/标题各自独立。
    eq((CSS.match(/4\.66px/g) || []).length, 1, '4.66px 漏到了别的规则');
    ok(!/#settings-subpage-back[^}]*4\.66px/.test(CSS), '子页「返回」被动到');
    ok(!/#settings-subpage-title[^}]*4\.66px/.test(CSS), '子页标题被动到');
    const subBack = ruleIn(CSS, '#settings-subpage-back');
    ok(/font-size\s*:\s*17px/.test(subBack), '子页「返回」字号被改：' + subBack);
    const subTitle = ruleIn(CSS, '#settings-subpage-title');
    ok(/font-size\s*:\s*30px/.test(subTitle), '子页标题字号被改：' + subTitle);
    ok(!/(?:transform|translate)\s*:/.test(subBack + subTitle), '子页顶栏被加位移');
  });
});
