// test/wave0b-quota-diag.test.js — Wave 0B (BEL-355 + BEL-356) 先红后绿回归门禁。
// 覆盖用户 2026-12-12 签署的 r3 评审稿（BEL-wave0b-quota-diag-r3.pen）：
//   1. BEL-355：全 13 语种零「每日重置 / Resets daily」假文案；P1-1 spent/limit 同口径；
//      选项 1 彻底移除「重新领取」（正常态底行留空、stale 态为「刷新余额」、用尽态只有「用自己的 key」「加入社群」）。
//   2. BEL-356：app/diag-log.js 新增 mtDiagUpload 开关（默认开、关闭即零网络 POST）；
//      App #sec-diag 落为 3 张 Organic 分组卡（匿名诊断上报默认开 + 本机日志去假承诺 + 诊断录音默认关）。
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { describe, test, ok, eq, deepEq, loadSrc } = require('./harness');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const LOCALES_DIR = path.join(ROOT, 'extension', '_locales');
const LOCALES = fs.readdirSync(LOCALES_DIR)
  .filter((d) => fs.existsSync(path.join(LOCALES_DIR, d, 'messages.json')))
  .sort();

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

function compileQuotaCard(grantViewSrc) {
  const { transformSync } = require('esbuild');
  const h = (type, props, ...children) => ({ type, props: props || {}, children });
  const raw = functionSource(grantViewSrc, 'export function GrantCard(')
    .replace(/^export\s+/, '');
  const js = transformSync(raw, {
    loader: 'jsx', jsx: 'transform', jsxFactory: 'h', jsxFragment: 'Fragment',
  }).code;
  const leftUsd = (bal) => (bal && bal.limitUsd != null && bal.spentUsd != null
    ? Math.max(0, Number(bal.limitUsd) - Number(bal.spentUsd)) : null);
  const fresh = (bal) => !!(bal && !bal.stale);
  const factory = new Function('h', 'Fragment', 'cardFor', 'officialCard', 'leftUsd', 'fresh', js + '\nreturn GrantCard;');
  const GrantCard = factory(h, 'Fragment', () => null, () => null, leftUsd, fresh);
  return (quotaCard, { left = 0.14, limit = 0.2, spent = 0.06, stale = false, withTabs = false } = {}) => GrantCard({
    t: (k, fb) => fb,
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

describe('BEL-355 — 免费额度真实口径（P1-1 + 零每日重置 + 选项 1 彻底移除重新领取）', () => {
  test('13 份 locale 均不含「每日重置 / Resets daily」假文案，且补齐 Wave 0B 新文案键', () => {
    eq(LOCALES.length, 13, 'locale 数量应为 13');
    const dailyRe = /每日重置|Resets daily|毎日リセット|매일 초기화|réinitialis|täglich|diariamente|ежедневно|يومي|รีเซ็ตทุกวัน|प्रतिदिन/i;
    const requiredKeys = [
      'settings_quota_used_of',
      'settings_quota_left_once',
      'grant_refresh_balance',
      'grant_body_exhausted_short',
      'diag_upload_group',
      'diag_local_group',
      'diag_audio_group',
      'diag_upload_toggle',
      'diag_upload_hint',
    ];
    for (const loc of LOCALES) {
      const m = JSON.parse(read(`extension/_locales/${loc}/messages.json`));
      const usedMsg = (m.settings_quota_used && m.settings_quota_used.message) || '';
      ok(!dailyRe.test(usedMsg), `${loc} settings_quota_used 仍含虚假每日重置：${usedMsg}`);
      for (const k of requiredKeys) {
        ok(m[k] && String(m[k].message || '').trim().length > 0, `${loc} 缺少 ${k}`);
      }
      const diagHint = (m.diag_hint && m.diag_hint.message) || '';
      ok(!/只在你点|only when you tap Copy|only leaves this device/i.test(diagHint),
        `${loc} diag_hint 仍保留虚假「仅点击复制才离开设备」承诺：${diagHint}`);
    }
  });

  test('共享 grant.js exhausted 态移除重新领取 action 与旧说明，只留 byo + community', () => {
    const G = loadSrc('src/shared/grant.js', 'grant', {
      window: {
        MT_GRANT: { vendor: 'openrouter', vendorLabel: 'OpenRouter', limitUsd: 0.2, claimUrl: 'https://x/grant', models: { chat: 'm' } },
        MT_PROVIDERS: [], MT_TTS_ENGINES: [], MT_STT_ENGINES: [],
      },
      document: { createElement: () => ({ style: {}, appendChild() {}, setAttribute() {} }) },
      chrome: { i18n: { getMessage: () => '' } },
    }).grant;
    const c = G.cardFor('exhausted', { t: (k, d) => d, balance: { limitUsd: 0.2, spentUsd: 0.2, at: Date.now() } });
    eq(c.action, null, '选项 1：用尽态不得再给重新领取 action');
    eq(c.note, '', '选项 1：用尽态不得再留「重新领取不会增加额度」解释句');
    deepEq(c.links.map((l) => l.id).sort(), ['byo', 'community']);
  });

  test('共享 GrantCard（双端同源）：正常态 P1-1 同口径无重新领取；stale 态出刷新余额；用尽态双出口无重新领取', () => {
    const VIEW = read('src/app/settings-view.jsx');
    const GRANT_VIEW = read('src/shared/grant-view.jsx');
    ok(!/每日重置/.test(VIEW) && !/每日重置/.test(GRANT_VIEW), '源码仍含「每日重置」');
    ok(!/data-quota-link="reclaim"/.test(VIEW) && !/data-quota-link="reclaim"/.test(GRANT_VIEW),
      '源码仍保留 data-quota-link="reclaim"');
    const render = compileQuotaCard(GRANT_VIEW);

    // 1. 正常使用态
    const normal = render({ title: '免费额度', progress: { left: 0.14, limit: 0.2, spent: 0.06 } },
      { left: 0.14, limit: 0.2, spent: 0.06, stale: false, withTabs: true });
    const normalNodes = walk(normal);
    const normalText = JSON.stringify(normalNodes);
    ok(normalText.includes('$0.06'), '正常态大数字应为已用 $0.06');
    ok(normalText.includes('已用 / $0.20'), '正常态总额应为 已用 / $0.20');
    ok(normalText.includes('剩余 $0.14 · 每账号一次性额度'), '正常态底行应显示剩余与一次性口径');
    ok(!normalText.includes('重新领取'), '正常态不得出现重新领取');
    const normalLinks = normalNodes.filter((n) => n.props && n.props['data-quota-link']).map((n) => n.props['data-quota-link']);
    deepEq(normalLinks, [], '主屏正常态底行不应有多余按钮');

    // 2. stale 未刷新态
    const staleTree = render({ title: '免费额度', progress: { left: 0.14, limit: 0.2, spent: 0.06 } },
      { left: 0.14, limit: 0.2, spent: 0.06, stale: true, withTabs: false });
    const staleNodes = walk(staleTree);
    const staleText = JSON.stringify(staleNodes);
    ok(staleText.includes('上次已知余额 · 未刷新'), 'stale 态必须标注上次已知余额·未刷新');
    ok(staleText.includes('刷新余额'), 'stale 态必须给出刷新余额入口');
    ok(!staleText.includes('重新领取'), 'stale 态不得出现重新领取');
    ok(staleNodes.some((n) => n.props && n.props['data-quota-link'] === 'refresh'), 'stale 态缺少 data-quota-link="refresh"');

    // 3. 用尽态（主屏与引擎页均给 byo + community，零重新领取）
    for (const withTabs of [true, false]) {
      const exTree = render({ title: '免费额度', progress: { left: 0, limit: 0.2, spent: 0.2 } },
        { left: 0, limit: 0.2, spent: 0.2, stale: false, withTabs });
      const exNodes = walk(exTree);
      const exText = JSON.stringify(exNodes);
      ok(exText.includes('$0.20'), '用尽态应显示 $0.20');
      ok(exText.includes('免费额度已用完'), '用尽态应给诚实提示');
      ok(!exText.includes('重新领取'), '用尽态不得出现重新领取');
      const links = exNodes.filter((n) => n.props && n.props['data-quota-link']).map((n) => n.props['data-quota-link']);
      deepEq(links.sort(), ['byo', 'community'], `用尽态(withTabs=${withTabs})应展示 byo 与 community 双出口`);
    }
  });
});

describe('BEL-356 — App #sec-diag L2 诊断上报开关与诚实披露', () => {
  function loadDiag(seedStore = {}) {
    const store = Object.assign({}, seedStore);
    const net = [];
    const timers = [];
    let fakeNow = 1700000000000;
    const FakeDate = function (...a) { return new Date(...a); };
    FakeDate.now = () => (fakeNow += 50);
    const ctx = {
      window: {
        MT_BACKEND: { url: 'https://api.example', anonKey: 'anon-key-1' },
        MT_FLAVOR: 'china',
        MT_APP_VERSION: '1.23.5',
      },
      navigator: { userAgent: 'diag-test' },
      localStorage: {
        _m: {},
        getItem(k) { return this._m[k] || null; },
        setItem(k, v) { this._m[k] = String(v); },
      },
      chrome: {
        storage: {
          local: {
            get(keys, cb) {
              const out = {};
              const arr = Array.isArray(keys) ? keys : [keys];
              for (const k of arr) if (k in store) out[k] = store[k];
              cb(out);
            },
            set(patch, cb) { Object.assign(store, patch); if (cb) cb(); },
          },
        },
      },
      setTimeout: (fn) => { timers.push(fn); return timers.length; },
      Date: FakeDate,
      fetch: async (url, opts) => { net.push({ url, body: opts && opts.body }); return { ok: true, status: 201 }; },
    };
    vm.createContext(ctx);
    vm.runInContext(read('app/diag-log.js'), ctx);
    return { D: ctx.DiagLog, store, net };
  }

  test('app/diag-log.js：mtDiagUpload 默认开启；关闭后 doUpload 发出 0 条网络请求；重开后恢复', async () => {
    // 默认开
    const h1 = loadDiag();
    eq(typeof h1.D.isUploadEnabled, 'function', 'DiagLog 必须导出 isUploadEnabled');
    eq(typeof h1.D.setUploadEnabled, 'function', 'DiagLog 必须导出 setUploadEnabled');
    eq(await h1.D.isUploadEnabled(), true, 'mtDiagUpload 未设置时默认应为 true');
    h1.D.push('dl', { tier: 'server', phase: 'done' });
    await h1.D.doUpload();
    eq(h1.net.length, 1, '默认开启时 doUpload 应发出 1 次信箱 POST');

    // 关闭后零网络
    const h2 = loadDiag({ mtDiagUpload: false });
    eq(await h2.D.isUploadEnabled(), false, 'storage mtDiagUpload=false 时应读回 false');
    h2.D.push('dl', { tier: 'server', phase: 'fail' });
    await h2.D.doUpload();
    eq(h2.net.length, 0, '关闭 mtDiagUpload 后 doUpload 必须发出 0 次请求');

    // 运行期切换关闭 → 停止，再开启 → 恢复
    await h1.D.setUploadEnabled(false);
    eq(h1.store.mtDiagUpload, false, 'setUploadEnabled(false) 必须落盘 mtDiagUpload=false');
    h1.D.push('tts_engine', { lang: 'en', phase: 'fail' });
    await h1.D.doUpload();
    eq(h1.net.length, 1, '关闭后新增事件不得继续上报');

    await h1.D.setUploadEnabled(true);
    eq(h1.store.mtDiagUpload, true);
    await h1.D.doUpload();
    eq(h1.net.length, 2, '重新开启后应恢复上报');
  });

  test('App #sec-diag 按 r3 分为三张卡片，接线 #diag-upload-on 且移除旧虚假承诺', () => {
    const VIEW = read('src/app/settings-view.jsx');
    const sec = VIEW.slice(VIEW.indexOf('id="sec-diag"'), VIEW.indexOf('id="sec-feedback"'));
    ok(/id="diag-upload-on"/.test(sec), '#sec-diag 缺少 #diag-upload-on 开关');
    ok(/id="diag-upload-note"/.test(sec), '#sec-diag 缺少 #diag-upload-note 披露说明');
    ok(/id="diag-copy"/.test(sec) && /id="diag-clear"/.test(sec), '#sec-diag 缺少复制/清空按钮');
    ok(/id="diag-audio-on"/.test(sec), '#sec-diag 缺少诊断录音开关');
    ok(!/只在你点「复制」/.test(sec), '#sec-diag 仍含旧虚假承诺「只在你点复制时才离开设备」');
    ok(/mtDiagUpload|setUploadEnabled/.test(VIEW), 'settings-view.jsx 未将 #diag-upload-on 接入 DiagLog / mtDiagUpload');
  });
});
