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
const GRANT_VIEW = fs.readFileSync(path.join(ROOT, 'src/shared/grant-view.jsx'), 'utf8');

function functionSource(src, signature) {
  const at = src.indexOf(signature);
  ok(at > -1, '找不到 ' + signature);
  let p = src.indexOf('(', at);
  let pDepth = 0;
  for (; p < src.length; p += 1) {
    if (src[p] === '(') pDepth += 1;
    else if (src[p] === ')') { pDepth -= 1; if (pDepth === 0) break; }
  }
  const open = src.indexOf('{', p);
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
  const raw = functionSource(GRANT_VIEW, 'export function GrantCard(').replace(/^export\s+/, '');
  const js = transformSync(raw, {
    loader: 'jsx', jsx: 'transform', jsxFactory: 'h', jsxFragment: 'Fragment',
  }).code;
  const leftUsd = (bal) => (bal && bal.limitUsd != null && bal.spentUsd != null
    ? Math.max(0, Number(bal.limitUsd) - Number(bal.spentUsd)) : null);
  const fresh = (bal) => !!(bal && !bal.stale);
  const factory = new Function('h', 'Fragment', 'cardFor', 'officialCard', 'leftUsd', 'fresh', js + '\nreturn GrantCard;');
  const GrantCard = factory(h, 'Fragment', () => null, () => null, leftUsd, fresh);
  return (quotaCard, { left = 0, limit = 0.2, spent = 0.2, stale = false, withTabs = false } = {}) => GrantCard({
    t: (key, fallback) => fallback,
    card: quotaCard,
    balance: left != null ? { limitUsd: limit, spentUsd: spent, stale } : null,
    busy: false,
    withDetailLink: withTabs,
    onDetail: () => {},
    onRefresh: () => {},
    onAction: () => {},
  });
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
  body: '免费额度已用完。填入自己的 API Key 即可继续。',
};

describe('BEL-237 / BEL-355 · 额度卡说明位置、P1-1 口径与零重新领取（r3 签署）', () => {
  test('★ 带 note 的进度卡：settings-quota-note 仍位于 settings-quota-foot 之后', () => {
    const noteText = '补充说明';
    const tree = renderQuotaCard({
      ...CARD_BASE, progress: { left: 0 }, note: noteText,
    }, { left: 0 });
    const notes = byClass(tree, 'settings-quota-note');
    eq(notes.length, 1, '带 note 的进度条分支没有画出 settings-quota-note');
    ok(textOf(notes[0]).includes(noteText));

    const all = walk(tree);
    const foot = all.findIndex((n) => n.props && n.props.className === 'settings-quota-foot');
    const note = all.findIndex((n) => n.props && n.props.className === 'settings-quota-note');
    const amount = all.findIndex((n) => n.props && n.props.className === 'settings-quota-amount');
    const bar = all.findIndex((n) => n.props && n.props.className === 'settings-quota-bar');
    ok(foot > -1 && amount > -1 && bar > -1, '额度卡缺核心结构');
    ok(note > foot && note > amount && note > bar, '说明没有放在 settings-quota-foot 之后');
  });

  test('★ 未耗尽、带进度条（active / low）：不凭空多出说明行，且无重新领取按钮', () => {
    for (const [label, note] of [['active', ''], ['low', '']]) {
      const tree = renderQuotaCard({
        ...CARD_BASE, progress: { left: 0.14 }, note,
      }, { left: 0.14, spent: 0.06, limit: 0.2, withTabs: true });
      eq(byClass(tree, 'settings-quota-note').length, 0,
        label + ' 卡不该有 settings-quota-note');
      eq(byClass(tree, 'settings-quota-foot').length, 1, label + ' 卡的底行不见了');
      const links = walk(tree).filter((n) => n.props && n.props['data-quota-link']).map((n) => n.props['data-quota-link']);
      eq(links.join(','), '', label + ' 主屏正常卡不应有多余按钮：' + links.join(','));
    }
    const tree = renderQuotaCard({ ...CARD_BASE, progress: { left: 0.14 } }, { left: 0.14, spent: 0.06 });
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

  test('★ BEL-355 r3：主屏耗尽态给出 byo + community 出口且零重新领取', () => {
    const tree = renderQuotaCard({
      ...CARD_BASE, progress: { left: 0 },
    }, { left: 0, spent: 0.2, limit: 0.2, withTabs: true });
    const links = walk(tree)
      .filter((n) => n.props && n.props['data-quota-link'])
      .map((n) => n.props['data-quota-link']);
    eq(links.join(','), 'byo,community', '主屏耗尽卡出口应为 byo,community：' + links.join(','));
  });
});
