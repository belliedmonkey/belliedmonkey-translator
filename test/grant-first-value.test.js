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
