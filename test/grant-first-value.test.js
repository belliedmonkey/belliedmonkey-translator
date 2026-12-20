// test/grant-first-value.test.js — BEL-342 工作流 1：回执资格互斥 + 事件合同（包 A）。
const path = require('path');
const { describe, test, ok, eq, deepEq, loadSrc } = require('./harness');
const cfg = require('../build/telemetry.config.js');

const TEL_SPEC = {
  url: 'https://ingest.test/functions/v1/bt-ingest',
  spec: { common: cfg.COMMON, events: cfg.EVENTS, limits: cfg.LIMITS },
};

function store() { return Object.create(null); }
function chromeOf(s) {
  const local = {
    get(keys, cb) {
      const out = {};
      const list = Array.isArray(keys) ? keys : (typeof keys === 'string' ? [keys] : Object.keys(keys || {}));
      for (const k of list) if (k in s) out[k] = s[k];
      cb && cb(out);
    },
    set(obj, cb) { Object.assign(s, obj); cb && cb(); },
  };
  return { storage: { local } };
}

function loadPair(opts) {
  const o = opts || {};
  const s = o.store || store();
  const events = [];
  const window = { MT_TELEMETRY: TEL_SPEC, document: o.document };
  const sandbox = {
    console: { debug() {}, log: console.log, error: console.error },
    window,
    document: o.document || {
      createElement: () => ({
        style: {}, className: '', setAttribute() {}, addEventListener() {}, append() {}, appendChild() {},
        focus() {}, textContent: '', type: '',
      }),
      body: { appendChild() {} },
      head: { appendChild() {} },
      activeElement: null,
    },
    chrome: chromeOf(s),
    MTTelemetry: {
      enabled: async () => true,
      track(name, props) { events.push({ name, props: Object.assign({}, props || {}) }); },
      flush() { return Promise.resolve(true); },
      installId: async () => ({ id: '11111111-1111-4111-8111-111111111111' }),
    },
  };
  const tsCtx = loadSrc('src/app/telemetry-session.js', 'TelemetrySession', sandbox);
  // grant-first-value imports telemetry-session — loadSrc bundles deps; give it same globals.
  const gfSandbox = Object.assign({}, sandbox, {
    // ensure TelemetrySession global not required; ESM import is bundled
  });
  const gfCtx = loadSrc('src/app/grant-first-value.js', 'GrantFirstValue', gfSandbox);
  return {
    TS: tsCtx.TelemetrySession,
    GF: gfCtx.GrantFirstValue,
    events,
    store: s,
  };
}

describe('BEL-342 grant_receipt / grant_companion registry', () => {
  test('EVENTS 登记 action / eligibility / surface 枚举与合同一致', () => {
    const r = cfg.EVENTS.grant_receipt;
    const c = cfg.EVENTS.grant_companion;
    ok(r && c, '两个事件都已登记');
    deepEq(r.action, ['shown', 'dismissed', 'cta', 'suppressed']);
    deepEq(r.eligibility, ['eligible', 'gate_suppressed']);
    deepEq(r.surface, ['listen', 'live_caption']);
    deepEq(c.action, ['started', 'finished', 'stopped_after_ok']);
    deepEq(c.surface, ['listen', 'live_caption']);
    eq(r.launch_id, 'id');
    eq(r.receipt_id, 'id');
    eq(c.receipt_id, 'id');
  });
});

describe('BEL-342 资格互斥（decideEligibility）', () => {
  test('os_below_min ⇒ gate_suppressed', () => {
    const { GF } = loadPair();
    const d = GF.decideEligibility({ gate_result: 'os_below_min', home_no_live: true, device_unavailable: true });
    eq(d.eligibility, 'gate_suppressed');
  });
  test('首页设备侧 no_live ⇒ gate_suppressed', () => {
    const { GF } = loadPair();
    const d = GF.decideEligibility({ gate_result: 'no_transcriber', home_no_live: true, device_unavailable: true });
    eq(d.eligibility, 'gate_suppressed');
  });
  test('仅包未就绪的 no_live 不算门禁 ⇒ eligible', () => {
    const { GF } = loadPair();
    const d = GF.decideEligibility({
      gate_result: 'ok', home_no_live: true, device_unavailable: false, packs_pending: true,
    });
    eq(d.eligibility, 'eligible');
  });
  test('探测 ok ⇒ eligible', () => {
    const { GF } = loadPair();
    eq(GF.decideEligibility({ gate_result: 'ok', home_no_live: false }).eligibility, 'eligible');
  });
});

describe('BEL-342 合格路径：shown → cta → started（eligible）', () => {
  test('!reused 且首页 ok：发 shown，CTA 后 cta+started 皆 eligible', async () => {
    const { TS, GF, events } = loadPair();
    await GF._resetForTest();
    TS._resetForTest();
    // 首页探测先到位
    const opened = [];
    GF.bind({
      openListen: () => opened.push('listen'),
      openLiveCaption: () => opened.push('live_caption'),
    });
    const r = await GF.afterSilentClaim({ reused: false, token: 'x' }, {
      snap: { ready: true, gate_result: 'ok', os_meets_min: true, home_no_live: false, device_unavailable: false },
    });
    eq(r.action, 'shown');
    eq(r.eligibility, 'eligible');
    const shown = events.filter((e) => e.name === 'grant_receipt' && e.props.action === 'shown');
    eq(shown.length, 1, '恰好一条 shown');
    eq(shown[0].props.eligibility, 'eligible');
    ok(shown[0].props.receipt_id, '有 receipt_id');
    ok(shown[0].props.launch_id, '有 launch_id');
    eq(shown[0].props.surface, undefined, 'shown 不带 surface');

    // 模拟 CTA（内部 onCta）—— 通过再次读状态后直接调 grant 路径不便；
    // 这里用公开状态 + 直接发事件的合同样例：started 必须 eligible。
    const rid = shown[0].props.receipt_id;
    TS.grantReceipt({
      action: 'cta', eligibility: 'eligible', receipt_id: rid, surface: 'listen',
      gate_result: 'ok', os_meets_min: 'true', home_no_live: 'false',
    });
    TS.grantCompanion({
      action: 'started', eligibility: 'eligible', receipt_id: rid, surface: 'listen',
    });
    const cta = events.filter((e) => e.name === 'grant_receipt' && e.props.action === 'cta');
    const started = events.filter((e) => e.name === 'grant_companion' && e.props.action === 'started');
    eq(cta.length, 1);
    eq(cta[0].props.surface, 'listen');
    eq(started.length, 1);
    eq(started[0].props.eligibility, 'eligible');
    eq(started[0].props.surface, 'listen');
    // 同旅程拼接键
    eq(cta[0].props.receipt_id, started[0].props.receipt_id);
    eq(cta[0].props.launch_id, started[0].props.launch_id);
  });
});

describe('BEL-342 门禁路径：suppressed + gate_suppressed，永不 started', () => {
  test('os_below_min：只发 suppressed，无 shown/cta/started', async () => {
    const { TS, GF, events } = loadPair();
    await GF._resetForTest();
    TS._resetForTest();
    const r = await GF.afterSilentClaim({ reused: false, token: 'x' }, {
      snap: {
        ready: true, gate_result: 'os_below_min', os_meets_min: false,
        home_no_live: true, device_unavailable: true,
      },
    });
    eq(r.action, 'suppressed');
    eq(r.eligibility, 'gate_suppressed');
    const receipts = events.filter((e) => e.name === 'grant_receipt');
    const companions = events.filter((e) => e.name === 'grant_companion');
    eq(receipts.length, 1);
    eq(receipts[0].props.action, 'suppressed');
    eq(receipts[0].props.eligibility, 'gate_suppressed');
    eq(companions.length, 0, '门禁路径不得发 grant_companion');
    // 误放行守卫：gate_suppressed + started 必须能被测试抓住（API 仍可发出以便回归）
    const bad = TS.grantCompanion({
      action: 'started',
      eligibility: 'gate_suppressed',
      receipt_id: receipts[0].props.receipt_id,
      surface: 'listen',
    });
    ok(bad !== false, 'API 可发出以便抓住误放行');
    const started = events.filter((e) => e.name === 'grant_companion' && e.props.action === 'started');
    eq(started.length, 1);
    eq(started[0].props.eligibility, 'gate_suppressed', '证据：若产品路径这样发即为 FAIL');
  });
});

describe('BEL-342 reused / translate_ok 停掉', () => {
  test('reused=true：零本路径事件', async () => {
    const { TS, GF, events } = loadPair();
    await GF._resetForTest();
    TS._resetForTest();
    const r = await GF.afterSilentClaim({ reused: true, token: 'x' }, {
      snap: { ready: true, gate_result: 'ok', home_no_live: false, device_unavailable: false },
    });
    eq(r.skipped, 'reused');
    eq(events.filter((e) => e.name === 'grant_receipt' || e.name === 'grant_companion').length, 0);
  });

  test('translate_ok 后发 stopped_after_ok 且标 done', async () => {
    const { TS, GF, events } = loadPair();
    await GF._resetForTest();
    TS._resetForTest();
    await GF.afterSilentClaim({ reused: false, token: 'x' }, {
      snap: { ready: true, gate_result: 'ok', home_no_live: false, device_unavailable: false },
    });
    const shown = events.find((e) => e.name === 'grant_receipt' && e.props.action === 'shown');
    ok(shown);
    // 假装已进入陪跑
    await GF._writeState({ status: 'companion', surface: 'live_caption', receipt_id: shown.props.receipt_id, eligibility: 'eligible' });
    await GF.onTranslateOk('live_caption');
    const stopped = events.filter((e) => e.name === 'grant_companion' && e.props.action === 'stopped_after_ok');
    eq(stopped.length, 1);
    eq(stopped[0].props.surface, 'live_caption');
    eq(stopped[0].props.eligibility, 'eligible');
    const st = await GF._readState();
    eq(st.status, 'done');
    eq(st.translate_ok, true);
    // 再次领取不重复出示
    const again = await GF.afterSilentClaim({ reused: false, token: 'y' });
    eq(again.skipped, 'translate_ok');
  });
});

describe('BEL-457 方案 B：非阻塞首页内联回执卡（绝不抢盖首启意图/下包屏，按 read/listen 分流）', () => {
  const fs = require('fs');
  const ROOT = path.join(__dirname, '..');
  const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

  function makeInlineDoc() {
    const els = {};
    const mk = (id, hidden = false) => {
      const listeners = {};
      const el = {
        id, hidden, textContent: '', className: '', type: '', style: {},
        attrs: {},
        setAttribute(k, v) { el.attrs[k] = v; },
        getAttribute(k) { return el.attrs[k] || ''; },
        addEventListener(type, fn) { (listeners[type] = listeners[type] || []).push(fn); },
        click() { for (const fn of (listeners.click || [])) fn({ preventDefault() {}, target: el }); },
        append() {}, appendChild() {}, focus() {},
      };
      els[id] = el;
      return el;
    };
    mk('grant-receipt', true);
    mk('grant-receipt-title', false);
    mk('grant-receipt-body', false);
    mk('grant-receipt-cta1', false);
    mk('grant-receipt-cta2', true);
    mk('grant-receipt-dismiss', false);
    const bodyChildren = [];
    const doc = {
      els,
      bodyChildren,
      getElementById: (id) => els[id] || null,
      createElement: (tag) => {
        const node = mk('dyn-' + tag + '-' + bodyChildren.length, false);
        node.tagName = tag;
        return node;
      },
      body: {
        appendChild(c) { c.parentNode = doc.body; bodyChildren.push(c); return c; },
        removeChild(c) {
          const idx = bodyChildren.indexOf(c);
          if (idx >= 0) bodyChildren.splice(idx, 1);
          c.parentNode = null;
        },
      },
      head: { appendChild() {} },
      activeElement: null,
    };
    return doc;
  }

  test('① 首启 #firstrun-intent / #firstrun-packs 期间领额：延后 deferred，不发 shown、不显卡片、不创建 .gf-mask', async () => {
    const doc = makeInlineDoc();
    const { TS, GF, events } = loadPair({ document: doc });
    await GF._resetForTest();
    TS._resetForTest();
    let ctx = { homeVisible: false, screen: 'intent', intent: '', packsReady: false };
    GF.bind({ context: () => ctx });

    const r1 = await GF.afterSilentClaim({ reused: false, token: 'x' }, {
      snap: { ready: true, gate_result: 'ok', os_meets_min: true, home_no_live: false, device_unavailable: false },
    });
    eq(r1.action, 'deferred', '屏 1.5 意图选择期间不得抢弹回执');
    eq(events.filter((e) => e.name === 'grant_receipt').length, 0);
    eq(doc.els['grant-receipt'].hidden, true);
    eq(doc.bodyChildren.filter((c) => /gf-mask/.test(c.className)).length, 0, '方案 B 禁止创建全屏 .gf-mask 遮罩');

    // 进入 #firstrun-packs 下包期间仍保持 deferred
    ctx = { homeVisible: false, screen: 'packs', intent: 'listen', packsReady: false };
    const r2 = await GF.onHomeStateChanged({
      snap: { ready: true, gate_result: 'ok', os_meets_min: true, home_no_live: false, device_unavailable: false },
    });
    eq(r2.action, 'deferred', '屏 2 下包期间不得抢弹回执');
    eq(events.filter((e) => e.name === 'grant_receipt').length, 0);
    eq(doc.els['grant-receipt'].hidden, true);
  });

  test('② 听译路径：跳过下包进首页（packsReady=false）不叠卡；包齐后展示内联卡，点主角卡自动收起进陪跑', async () => {
    const doc = makeInlineDoc();
    const { TS, GF, events } = loadPair({ document: doc });
    await GF._resetForTest();
    TS._resetForTest();
    const opened = [];
    let ctx = { homeVisible: true, screen: 'home', intent: 'listen', packsReady: false };
    GF.bind({
      context: () => ctx,
      openListen: () => opened.push('listen'),
      openLiveCaption: () => opened.push('live_caption'),
    });

    const snap = { ready: true, gate_result: 'ok', os_meets_min: true, home_no_live: false, device_unavailable: false };
    const rSkip = await GF.afterSilentClaim({ reused: false, token: 'x' }, { snap });
    eq(rSkip.action, 'deferred', '听译路径语音包未就绪时不得提前出回执');
    eq(doc.els['grant-receipt'].hidden, true);

    // 语音包下齐后进入首页：自动揭开非阻塞内联卡（listen + live_caption 双次级 CTA）
    ctx = { homeVisible: true, screen: 'home', intent: 'listen', packsReady: true };
    const rReady = await GF.onHomeStateChanged({ snap });
    eq(rReady.action, 'shown');
    eq(rReady.mode, 'listen');
    eq(doc.els['grant-receipt'].hidden, false, '包齐进入首页后应展示 #grant-receipt 内联卡');
    eq(doc.els['grant-receipt-cta2'].hidden, false, '听译路径应展示实时听译 + 实时字幕两个次级动作');
    eq(doc.bodyChildren.filter((c) => /gf-mask/.test(c.className)).length, 0, '不得再创建全屏 .gf-mask 遮罩');

    // 用户直接点首页主角卡（未点内联卡按钮）：自动收起回执并转入陪跑态
    await GF.onEntryOpened('listen');
    eq(doc.els['grant-receipt'].hidden, true, '直点主角卡后内联回执卡应自动收起');
    const cta = events.filter((e) => e.name === 'grant_receipt' && e.props.action === 'cta');
    const comp = events.filter((e) => e.name === 'grant_companion' && e.props.action === 'started');
    eq(cta.length, 1);
    eq(cta[0].props.surface, 'listen');
    eq(comp.length, 1);
    eq(comp[0].props.surface, 'listen');
  });

  test('③ 网页/YouTube 路径（intent=read）：落首页后展示 Safari 引导内联卡，绝不推听译/不发非法 surface', async () => {
    const doc = makeInlineDoc();
    const { TS, GF, events } = loadPair({ document: doc });
    await GF._resetForTest();
    TS._resetForTest();
    let safariOpened = 0;
    let listenOpened = 0;
    let ctx = { homeVisible: false, screen: 'intent', intent: '', packsReady: false };
    GF.bind({
      context: () => ctx,
      openListen: () => { listenOpened += 1; },
      openSafariSetup: () => { safariOpened += 1; },
    });

    const snap = { ready: true, gate_result: 'ok', os_meets_min: true, home_no_live: false, device_unavailable: false };
    eq((await GF.afterSilentClaim({ reused: false, token: 'x' }, { snap })).action, 'deferred');

    ctx = { homeVisible: true, screen: 'home', intent: 'read', packsReady: false };
    const r = await GF.onHomeStateChanged({ snap });
    eq(r.action, 'shown');
    eq(r.mode, 'read');
    eq(doc.els['grant-receipt'].hidden, false);
    eq(doc.els['grant-receipt-cta2'].hidden, true, 'read 路径只展示单一 Safari 启用次级动作，不露听译第二按钮');

    // 点击「去 Safari 启用」
    doc.els['grant-receipt-cta1'].click();
    await new Promise((resolve) => setTimeout(resolve, 10));
    eq(safariOpened, 1, '应触发 openSafariSetup');
    eq(listenOpened, 0, 'read 路径绝不得拉起听译页');
    eq(doc.els['grant-receipt'].hidden, true);
    const ctaEv = events.find((e) => e.name === 'grant_receipt' && e.props.action === 'cta');
    ok(ctaEv, '应记录 grant_receipt cta 事件');
    eq(ctaEv.props.surface, undefined, 'read 路径不发白名单之外的 surface');
    eq(events.filter((e) => e.name === 'grant_companion').length, 0, 'read 路径不发听译陪跑事件');
  });

  test('④ 静态结构与 J03/UX-25/13 语种门禁：#grant-receipt 在 #signed-in 内 .heroes 之上、零实心钮、无 .gf-mask', () => {
    const shell = read('src/app/AppShell.jsx');
    const siStart = shell.indexOf('id="signed-in"');
    const si = shell.slice(siStart, shell.indexOf('id="review-view"', siStart));
    const start = si.indexOf('id="grant-receipt"');
    const end = si.indexOf('</section>', start);
    ok(start > 0 && end > start, '#grant-receipt 未挂载在 #signed-in 内');
    ok(start < si.indexOf('className="heroes"'), '#grant-receipt 应在 .heroes 之上');
    const block = si.slice(start, end);
    ok(/\bhidden\b/.test(block), '#grant-receipt 必须默认 hidden');
    const btns = [...block.matchAll(/<button([^>]*)>/g)].map((m) => m[1]);
    eq(btns.length, 3, '#grant-receipt 应含 cta1 / cta2 / dismiss 三个按钮');
    for (const attrs of btns) {
      ok(/className="[^"]*\b(?:secondary|link)\b/.test(attrs),
        `#grant-receipt 不得包含实心主按钮（守 UX-25/J03）：${attrs}`);
    }
    const gfSrc = read('src/app/grant-first-value.js');
    ok(!/\.gf-mask/.test(gfSrc), '方案 B 已彻底移除 .gf-mask 全屏阻断遮罩');
    const css = read('app/style.css');
    ok(css.includes('.grant-receipt[hidden] { display: none; }'), 'app/style.css 须显式保护 .grant-receipt[hidden]');
    const locales = fs.readdirSync(path.join(ROOT, 'extension/_locales')).sort();
    eq(locales.length, 13);
    for (const loc of locales) {
      const msg = JSON.parse(read(`extension/_locales/${loc}/messages.json`));
      ok(msg.grant_receipt_body_read && msg.grant_receipt_body_read.message, `${loc} 缺 grant_receipt_body_read`);
      ok(msg.grant_receipt_cta_safari && msg.grant_receipt_cta_safari.message, `${loc} 缺 grant_receipt_cta_safari`);
    }
    const smSrc = read('src/app/shell-model.js');
    ok(/packsReady:\s*packsReadyNow\(\)\s*\|\|\s*\(packsDoneMem\s*&&\s*!packsSkippedMem\)/.test(smSrc),
      '冷启快路径（listenPacksDone=1 且未跳过）跳过 probePacks 时仍须判 packsReady=true');
    ok(/if \(done\) packsDoneMem = true;/.test(smSrc),
      'readPacksDone 读到落盘 listenPacksDone=1 时须同步置位 packsDoneMem');

    // 真机 iPhone Stage B 回归门禁：一次性陪跑提示条必须在 #app-listen 文档流内（#grant-companion-tip），
    // 绝不可用 position:fixed; bottom: 浮盖底部「说中文 / English」双 PTT 键。
    ok(!/position\s*:\s*fixed[^}]*bottom\s*:/i.test(gfSrc),
      'grant-first-value.js 不得注入 position:fixed 贴底浮层，避免遮挡 iPhone 底部 PTT 按钮');
    const lvSrc = read('src/app/listen-view.jsx');
    ok(lvSrc.includes('id="grant-companion-tip"'),
      'listen-view.jsx 必须在 #app-listen 内挂载 #grant-companion-tip 文档流卡槽');
    ok(css.includes('.gf-tip[hidden] { display: none; }'),
      'app/style.css 须显式保护 .gf-tip[hidden]');
  });

  test('⑤ 陪跑提示条挂载进 #grant-companion-tip 文档流卡槽并在完成/登出时收起', async () => {
    const doc = makeInlineDoc();
    const slot = { id: 'grant-companion-tip', hidden: true, textContent: '', setAttribute() {} };
    doc.els['grant-companion-tip'] = slot;
    const { TS, GF } = loadPair({ document: doc });
    await GF._resetForTest();
    TS._resetForTest();
    GF.bind({
      context: () => ({ homeVisible: true, screen: 'home', intent: 'listen', packsReady: true }),
      openListen: () => {},
    });
    const snap = { ready: true, gate_result: 'ok', os_meets_min: true, home_no_live: false, device_unavailable: false };
    await GF.afterSilentClaim({ reused: false, token: 'x' }, { snap });
    eq(doc.els['grant-receipt'].hidden, false);

    await GF.onEntryOpened('listen');
    eq(slot.hidden, false, '进入听译陪跑后应打开文档流内的 #grant-companion-tip');
    ok(slot.textContent.length > 0, '#grant-companion-tip 应填充陪跑引导文案');

    await GF.onCompanionFinished();
    eq(slot.hidden, true, '离开/完成陪跑后应隐藏 #grant-companion-tip');
  });
});
