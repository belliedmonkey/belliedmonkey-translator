// test/bel237-quota-note-visible.test.js — BEL-237 · 耗尽额度卡须画出「不增额」说明。
//
// 数据层 `src/shared/grant.js` 在 status==='exhausted' 时已经给出
// `progress.left = 0` 且 `note: t('grant_exhausted_reclaim_note', …)`；缺陷在可见卡：
// `renderQuotaCard` 的「有进度条」分支只画金额 / 进度 / 已用·重新领取，note 被丢掉。
//
// 这里不 grep 源码，而是把真实的 `renderQuotaCard` 函数体截出来，用 esbuild 把 JSX
// 转成 `h(...)`，注入它真正用到的闭包，再遍历返回的元素树断言「屏幕上有没有那一行」。
// 这样位置（在 settings-quota-foot 之后）、分支（progress / else）和文案都会被钉住。

const fs = require('fs');
const path = require('path');
const { describe, test, ok, eq } = require('./harness');

const ROOT = path.join(__dirname, '..');
const VIEW = fs.readFileSync(path.join(ROOT, 'src/app/settings-view.jsx'), 'utf8');

function functionSource(src, signature) {
  const at = src.indexOf(signature);
  ok(at > -1, 'settings-view.jsx 里找不到 ' + signature);
  const open = src.indexOf('{', at + signature.length - 1);
  ok(open > -1, signature + ' 没有函数体');
  let depth = 0; let q = '';
  for (let j = open; j < src.length; j += 1) {
    const c = src[j];
    if (q) {
      if (c === '\\') { j += 1; continue; }
      if (c === q) q = '';
      continue;
    }
    if (c === "'" || c === '"' || c === '`') { q = c; continue; }
    if (c === '/' && src[j + 1] === '/') { j = src.indexOf('\n', j); continue; }
    if (c === '/' && src[j + 1] === '*') { j = src.indexOf('*/', j + 2) + 1; continue; }
    if (c === '{') depth += 1;
    else if (c === '}') {
      depth -= 1;
      if (depth === 0) return src.slice(at, j + 1);
    }
  }
  throw new Error(signature + ' 的大括号配不平');
}

// 渲染只需要元素树，不需要真实 React：h 返回 { type, props, children }。
const h = (type, props, ...children) => ({ type, props: props || {}, children });

function compileQuotaCard() {
  const { transformSync } = require('esbuild');
  const raw = functionSource(VIEW, 'function renderQuotaCard(withTabs)');
  const js = transformSync(raw, {
    loader: 'jsx', jsx: 'transform', jsxFactory: 'h', jsxFragment: 'Fragment',
  }).code;
  // renderQuotaCard 的闭包：事件回调里的引用不会在渲染期执行，但属性表达式会。
  const names = [
    'quotaCard', 't', 'openEngine', 'quickAvail', 'detail', 'switchMode', 'wide',
    'grantVisible', 'quotaLeft', 'quotaLimit', 'quotaPct', 'quotaSpent',
    'grantAction', 'settingsModel', 'setKeyMode',
  ];
  const factory = new Function('h', 'Fragment', ...names, js + '\nreturn renderQuotaCard;');
  return (quotaCard, { left = 0, withTabs = false } = {}) => factory(
    h,
    'Fragment',
    quotaCard,
    (key, fallback) => fallback,
    () => {},
    true,
    false,
    () => {},
    true,
    true,
    left,
    5,
    0,
    5,
    () => {},
    { currentSession: () => ({}) },
    () => {},
  )(withTabs);
}

function walk(node, out = []) {
  if (node == null) return out;
  if (Array.isArray(node)) { node.forEach((n) => walk(n, out)); return out; }
  if (typeof node !== 'object') return out;
  out.push(node);
  (node.children || []).forEach((c) => walk(c, out));
  return out;
}

const byClass = (tree, cls) => walk(tree).filter((n) => n.props && n.props.className === cls);
const textOf = (node) => JSON.stringify(node.children || []);

const renderQuotaCard = compileQuotaCard();

const CARD_BASE = {
  progress: true,
  title: '免费额度',
  body: '还剩 $5.00 免费额度',
  action: { id: 'claim', text: '重新领取' },
};

describe('BEL-237 · 耗尽额度卡的「不增额」说明可见', () => {
  test('★ 耗尽且带进度条：settings-quota-note 在 settings-quota-foot 之后画出中文说明', () => {
    const zh = JSON.parse(fs.readFileSync(
      path.join(ROOT, 'extension/_locales/zh_CN/messages.json'), 'utf8'));
    const noteText = zh.grant_exhausted_reclaim_note.message;
    eq(noteText, '重新领取不会增加额度 —— 只是把同一账号的额度重新找回。',
      'zh_CN 的 grant_exhausted_reclaim_note 文案被改了');

    // 与 grant.js exhausted 分支同形：progress.left=0，note 有值。
    const tree = renderQuotaCard({
      ...CARD_BASE, progress: { left: 0 }, note: noteText,
    }, { left: 0 });
    const notes = byClass(tree, 'settings-quota-note');
    eq(notes.length, 1, '耗尽卡的进度条分支没有画出 settings-quota-note');
    ok(textOf(notes[0]).includes(noteText),
      'settings-quota-note 里不是 grant_exhausted_reclaim_note 的中文：' + textOf(notes[0]));

    // 位置：必须是「已用 · 重新领取」那行之后，不是金额 / 进度条中间。
    const all = walk(tree);
    const foot = all.findIndex((n) => n.props && n.props.className === 'settings-quota-foot');
    const note = all.findIndex((n) => n.props && n.props.className === 'settings-quota-note');
    const amount = all.findIndex((n) => n.props && n.props.className === 'settings-quota-amount');
    const bar = all.findIndex((n) => n.props && n.props.className === 'settings-quota-bar');
    ok(foot > -1, '耗尽卡没有 settings-quota-foot');
    ok(amount > -1 && bar > -1, '耗尽卡没有金额 / 进度条');
    ok(note > foot, '说明没有放在「已用 · 重新领取」之后（foot=' + foot + ', note=' + note + '）');
    ok(note > amount && note > bar, '说明插进了金额或进度条中间');
  });

  test('★ 未耗尽、带进度条（active / low）：不凭空多出说明行', () => {
    for (const [label, note] of [['active', ''], ['low', '']]) {
      const tree = renderQuotaCard({
        ...CARD_BASE, progress: { left: 2 }, note,
      }, { left: 2 });
      eq(byClass(tree, 'settings-quota-note').length, 0,
        label + ' 卡不该有 settings-quota-note');
      eq(byClass(tree, 'settings-quota-foot').length, 1, label + ' 卡的已用行不见了');
    }
    // note 缺省（undefined）同样不能多一行（防止 `!== undefined` 之类写反）。
    const tree = renderQuotaCard({ ...CARD_BASE, progress: { left: 2 } }, { left: 2 });
    eq(byClass(tree, 'settings-quota-note').length, 0, 'note 缺省时也画出了说明行');
  });

  test('★ else 分支（无进度条）：body + note 仍原样画出', () => {
    const tree = renderQuotaCard({
      progress: null, title: '免费额度', body: '领取后开始用免费额度', note: '说明仍在',
    }, { left: null });
    eq(byClass(tree, 'settings-quota-body').length, 1, 'else 分支的 body 没画出来');
    const notes = byClass(tree, 'settings-quota-note');
    eq(notes.length, 1, 'else 分支的 note 没画出来');
    ok(textOf(notes[0]).includes('说明仍在'), 'else 分支的 note 文案不对：' + textOf(notes[0]));
  });

  test('★ 主屏（withTabs）耗尽态仍不另起 byo / community 动作行', () => {
    const tree = renderQuotaCard({
      ...CARD_BASE, progress: { left: 0 }, note: '说明',
    }, { left: 0, withTabs: true });
    const links = walk(tree)
      .filter((n) => n.props && n.props['data-quota-link'])
      .map((n) => n.props['data-quota-link']);
    eq(links.join(','), 'reclaim', '主屏耗尽卡多出了动作行：' + links.join(','));
  });
});
