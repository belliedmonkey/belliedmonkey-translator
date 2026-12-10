// BEL-347：宽表阅读页的页栏跟窗口走，普通正文页仍是 680px。
// npm test 没有 jsdom。这里钉两件事：阅读器怎么判定宽表阅读页，以及
// review.css 只在那个标记上放开 .page。列宽（12em）与解析层不在这一拍里。
'use strict';

const fs = require('fs');
const path = require('path');
const { describe, test, ok, eq, loadSrc } = require('./harness');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const CSS = read('extension/learn/review.css').replace(/\/\*[\s\S]*?\*\//g, '');
const DOC = read('src/shared/doc-view.js');
const DOC_CODE = DOC.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

function rule(sel) {
  const esc = sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = new RegExp(esc + '\\s*\\{([^}]*)\\}').exec(CSS);
  return m ? m[1] : '';
}

function cells(n, extra) {
  return Array.from({ length: n }, (_, i) => Object.assign({ colspan: 1, text: 'c' + i }, extra));
}
function table(rowLens, nestedOn) {
  return {
    type: 'table',
    rows: rowLens.map((n, ri) => ({
      cells: cells(n).map((cell, ci) => {
        if (nestedOn && nestedOn.row === ri && nestedOn.cell === ci) {
          return Object.assign({}, cell, { nested: [table(nestedOn.lens)] });
        }
        return cell;
      }),
    })),
  };
}
function unit(text) {
  return { type: 'unit', unit: { text } };
}

describe('BEL-347 · 宽表阅读页页栏', () => {
  const view = loadSrc('src/shared/doc-view.js', 'DocView');
  const wide = view.DocView.wideTableReadingPage;

  test('普通正文页不是宽表阅读页', () => {
    eq(typeof wide, 'function');
    eq(wide([]), false);
    eq(wide(null), false);
    eq(wide([unit('一段正文。'), unit('下一段。')]), false);
    eq(wide([{ type: 'list', items: [] }, unit('正文')]), false);
  });

  test('一行不足 4 格的表仍算普通页，colspan 再大也不算', () => {
    eq(wide([table([1])]), false);
    eq(wide([table([2, 2])]), false);
    eq(wide([table([3, 3, 3])]), false);
    eq(wide([unit('说明'), table([3])]), false);
    const spanned = table([3]);
    spanned.rows[0].cells[0].colspan = 3;
    spanned.rows[0].cells[1].colspan = 2;
    spanned.rows[0].cells[2].colspan = 2;
    eq(wide([spanned]), false, '3 格一行、colspan 合计 7，最小宽度仍是 3×12em');
  });

  test('一行至少 4 格是宽表阅读页，含嵌套表与页眉', () => {
    eq(wide([table([4])]), true);
    eq(wide([table([1, 7])]), true, '数据行 7 格（H3 宽表那种）');
    eq(wide([table([4, 7])]), true, '表头 4 格、数据行 7 格');
    eq(wide([unit('页首说明'), table([7]), unit('页尾说明')]), true);
    const nested = table([2], { row: 0, cell: 0, lens: [4] });
    eq(wide([nested]), true, '外层 2 格、嵌套表一行 4 格');
    eq(wide([table([2], { row: 0, cell: 1, lens: [3] })]), false);
    const header = table([4]);
    header.region = 'header';
    eq(wide([header]), true);
  });

  test('扩展 .page 默认 680px；只在宽表标记上放开', () => {
    const base = rule('.page');
    ok(/max-width\s*:\s*680px/.test(base), '普通页栏不再是 680px：' + base);
    ok(!/max-width\s*:\s*none/.test(base), '.page 本身被放开了：' + base);
    const open = rule('.page:has(.docv-page.docv-wide-table)');
    ok(/max-width\s*:\s*none/.test(open), '宽表阅读页没有取消 680 上限：' + open);
    ok(!/680px/.test(open), '宽表阅读页仍写着 680px：' + open);
    ok(!/!important/.test(open), '页栏放开用了 !important：' + open);
    ok(!/\.page:has\(\.docv-table\)/.test(CSS), '任何表都放开了页栏');
    ok(!/#app-docs/.test(CSS), 'review.css 写进了 App 的文档列');
  });

  test('标记写在阅读器上，解析层与列宽不动', () => {
    ok(/shell\.page\.classList\.toggle\('docv-wide-table',\s*wideTableReadingPage\(nodes\)\)/.test(DOC_CODE),
      'renderPage 没有按宽表判定切换 docv-wide-table');
    ok(/shell\.page\.classList\.remove\('docv-wide-table'\)/.test(DOC_CODE),
      '翻页没有先拿掉宽表标记');
    ok(/min-width:12em/.test(DOC_CODE), '表格列下限 12em 被改掉了');
    ok(/width:max-content/.test(DOC_CODE) && /min-width:100%/.test(DOC_CODE),
      '表的 max-content / min-width:100% 被改掉了');
    ok(!/docv-wide-table|WIDE_TABLE/.test(read('extension/learn/doc-core.js')),
      '宽表页栏判定写进了解析层');
    ok(!/docv-wide-table/.test(read('app/style.css')),
      'App 样式读了 docv-wide-table（960px 主列不在这一拍放开）');
    ok(!/#app-docs/.test(DOC_CODE), 'doc-view.js 写进了 #app-docs');
  });
});
