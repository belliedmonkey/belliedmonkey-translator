// test/bel282-iap-telemetry.test.js — BEL-282 v2 Six-Event IAP Telemetry + BEL-264 A2 contract tests.
// Covers: SKU mapping, purchase/restore fail reason mapping & http bounds, products_loaded states,
// first_seen persistence, paywall_dismiss actions & suppression on purchase/restore success,
// unfinished_sync recovery, iap-client return contracts, real MTTelemetry shape/zero-dropped-keys,
// zero-PII/FORBIDDEN_KEY_WORDS compliance, and settings-view/iap-sheet wiring invariants.
const fs = require('fs');
const path = require('path');
const { describe, test, ok, eq, deepEq, loadSrc, loadModule } = require('./harness');

const ROOT = path.join(__dirname, '..');
const cfg = require(path.join(ROOT, 'build/telemetry.config.js'));
const genJson = require(path.join(ROOT, 'supabase/functions/bt-ingest/events.gen.json'));

const TEL_SPEC = {
  url: 'https://ingest.test/functions/v1/bt-ingest',
  spec: { common: cfg.COMMON, events: cfg.EVENTS, limits: cfg.LIMITS },
};

function makeStore() { return Object.create(null); }

function makeChrome(s) {
  return {
    i18n: { getUILanguage: () => 'en' },
    storage: {
      local: {
        get(keys, cb) {
          const out = {};
          const list = Array.isArray(keys) ? keys : (typeof keys === 'string' ? [keys] : Object.keys(keys || {}));
          for (const k of list) if (k in s) out[k] = s[k];
          cb && cb(out);
        },
        set(obj, cb) { Object.assign(s, obj); cb && cb(); },
        remove(keys, cb) {
          const list = Array.isArray(keys) ? keys : [keys];
          for (const k of list) delete s[k];
          cb && cb();
        },
      },
    },
  };
}

function loadSession(opts) {
  const o = opts || {};
  const s = o.store || makeStore();
  const events = [];
  const flushes = [];
  const window = Object.assign({ MT_TELEMETRY: TEL_SPEC }, o.window || {});
  const sandbox = {
    console: { debug() {}, log: console.log, error: console.error },
    window,
    chrome: makeChrome(s),
    MTTelemetry: {
      enabled: async () => true,
      track(name, props) { events.push({ name, props }); return Promise.resolve(true); },
      flush() { flushes.push({ at: events.length }); return Promise.resolve(true); },
      installId: async () => ({ id: '11111111-1111-4111-8111-111111111111' }),
    },
  };
  const ctx = loadSrc('src/app/telemetry-session.js', 'TelemetrySession', sandbox);
  return { TS: ctx.TelemetrySession, events, flushes, store: s };
}

function loadSessionWithRealTelemetry(opts) {
  const o = opts || {};
  const s = o.store || makeStore();
  const rech = {};
  const localStorage = {
    getItem: (k) => (k in rech ? rech[k] : null),
    setItem: (k, v) => { rech[k] = String(v); },
    removeItem: (k) => { delete rech[k]; },
  };
  const fetches = [];
  const window = {
    MT_VERSION: '1.26.0',
    MT_FLAVOR: 'global',
    MT_TELEMETRY: TEL_SPEC,
  };
  const sandbox = {
    console: { debug() {}, warn() {}, log: console.log, error: console.error },
    window,
    chrome: makeChrome(s),
    navigator: {
      userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15',
      platform: 'iPhone',
      language: 'en',
    },
    crypto: require('crypto').webcrypto,
    localStorage,
    fetch: async (url, init) => {
      fetches.push({ url, body: JSON.parse(init.body) });
      return { ok: true, status: 200, json: async () => ({ accepted: JSON.parse(init.body).length, rejected: [] }) };
    },
  };
  const telCtx = loadModule(['learn/telemetry.js'], sandbox);
  sandbox.MTTelemetry = telCtx.MTTelemetry;
  const ctx = loadSrc('src/app/telemetry-session.js', 'TelemetrySession', sandbox);
  return { TS: ctx.TelemetrySession, T: telCtx.MTTelemetry, store: s, rech, fetches };
}

function loadIapClient(globals = {}) {
  const mod = loadSrc('src/app/iap-client.js', 'iapClient', globals);
  return mod.iapClient && mod.iapClient.default ? mod.iapClient.default : mod.iapClient;
}

const settle = () => new Promise((r) => setTimeout(r, 15));

describe('BEL-264 A2 & BEL-282 v2 — Registry & generated events.gen.json parity', () => {
  test('events.gen.json carries BEL-264 A2 grant_debited props and all 6 BEL-282 v2 events', () => {
    eq(genJson.events.grant_debited.cost_micros, 'int');
    eq(genJson.events.grant_debited.model, 'id');
    ok(!('cost_micros' in genJson.events.grant_debit_fail), 'grant_debit_fail must stay unchanged');
    ok(!('model' in genJson.events.grant_debit_fail), 'grant_debit_fail must stay unchanged');

    for (const ev of ['paywall_view', 'paywall_dismiss', 'purchase_start', 'purchase_ok', 'purchase_fail', 'restore_purchase']) {
      deepEq(genJson.events[ev], cfg.EVENTS[ev], `events.gen.json mismatch for ${ev}`);
    }
  });

  test('zero FORBIDDEN_KEY_WORDS in BEL-282 v2 events and BEL-264 A2 props', () => {
    const targets = ['grant_debited', 'paywall_view', 'paywall_dismiss', 'purchase_start', 'purchase_ok', 'purchase_fail', 'restore_purchase'];
    for (const ev of targets) {
      const evToks = ev.toLowerCase().split('_');
      for (const w of cfg.FORBIDDEN_KEY_WORDS) {
        ok(!evToks.includes(w), `event ${ev} violates forbidden word ${w}`);
      }
      for (const k of Object.keys(cfg.EVENTS[ev])) {
        const kToks = k.toLowerCase().split('_');
        for (const w of cfg.FORBIDDEN_KEY_WORDS) {
          ok(!kToks.includes(w), `${ev}.${k} violates forbidden word ${w}`);
        }
      }
    }
  });
});

describe('BEL-282 v2 — Pure mappers in src/app/telemetry-session.js', () => {
  test('skuKindOf maps Intl, China, historical credit.99, and normalized kinds deterministically', () => {
    const { TS } = loadSession();
    eq(TS.skuKindOf('com.belliedmonkeytranslator.pro.yearly'), 'sub_yearly');
    eq(TS.skuKindOf('com.belliedmonkeytranslator.pro.monthly'), 'sub_monthly');
    eq(TS.skuKindOf('com.belliedmonkeytranslator.credit.499'), 'pack_large');
    eq(TS.skuKindOf('com.belliedmonkeytranslator.credit.99'), 'pack_small');
    eq(TS.skuKindOf('com.belliedmonkeytranslator.cn.pro.yearly'), 'sub_yearly');
    eq(TS.skuKindOf('com.belliedmonkeytranslator.cn.pro.monthly'), 'sub_monthly');
    eq(TS.skuKindOf('com.belliedmonkeytranslator.cn.credit.30'), 'pack_large');
    eq(TS.skuKindOf('sub_yearly'), 'sub_yearly');
    eq(TS.skuKindOf('pack_small'), 'pack_small');
    eq(TS.skuKindOf('com.unknown.sku'), '');
    eq(TS.skuKindOf(''), '');
  });

  test('mapPurchaseFailReason classifies all 9 reasons accurately (incl. product_not_found, owner_mismatch, verify_http)', () => {
    const { TS } = loadSession();
    eq(TS.mapPurchaseFailReason({ ok: false, cancelled: true, code: 'cancelled' }), 'cancelled');
    eq(TS.mapPurchaseFailReason({ ok: false, pending: true, code: 'pending' }), 'pending');
    eq(TS.mapPurchaseFailReason({ ok: false, code: 'product_not_found' }), 'product_not_found');
    eq(TS.mapPurchaseFailReason({ ok: false, code: 'missing_product' }), 'product_not_found');
    eq(TS.mapPurchaseFailReason({ ok: false, code: 'session' }), 'unauthenticated');
    eq(TS.mapPurchaseFailReason({ ok: false, httpStatus: 401, code: 'server' }), 'unauthenticated');
    eq(TS.mapPurchaseFailReason({ ok: false, httpStatus: 409, code: 'tx_owner_mismatch' }), 'owner_mismatch');
    eq(TS.mapPurchaseFailReason({ ok: false, httpStatus: 403, code: 'account_mismatch' }), 'owner_mismatch');
    eq(TS.mapPurchaseFailReason({ ok: false, code: 'network' }), 'network');
    eq(TS.mapPurchaseFailReason({ ok: false, code: 'timeout' }), 'network');
    eq(TS.mapPurchaseFailReason({ ok: false, httpStatus: 500, code: 'server' }), 'verify_http');
    eq(TS.mapPurchaseFailReason({ ok: false, httpStatus: 422, code: 'invalid_jws' }), 'verify_http');
    eq(TS.mapPurchaseFailReason({ ok: false, code: 'iap_misconfigured' }), 'verify_http');
    eq(TS.mapPurchaseFailReason({ ok: false, httpStatus: 503, code: 'unexpected_server_code' }), 'verify_http');
    eq(TS.mapPurchaseFailReason({ ok: false, code: 'bridge_unavailable' }), 'storekit');
    eq(TS.mapPurchaseFailReason({ ok: false, code: 'unverified' }), 'storekit');
    eq(TS.mapPurchaseFailReason({ ok: false, code: 'purchase_failed' }), 'storekit');
    eq(TS.mapPurchaseFailReason({ ok: false, code: 'missing_jws' }), 'storekit');
    eq(TS.mapPurchaseFailReason({ ok: false, code: 'busy' }), 'storekit');
    eq(TS.mapPurchaseFailReason({ ok: false, code: 'inflight' }), 'storekit');
    eq(TS.mapPurchaseFailReason({ ok: false, code: 'unknown_purchase_result' }), 'unknown');
    eq(TS.mapPurchaseFailReason(null), 'unknown');
  });

  test('mapRestoreFailReason separates timeout from network and covers all 7 reasons', () => {
    const { TS } = loadSession();
    eq(TS.mapRestoreFailReason({ ok: false, code: 'timeout' }), 'timeout');
    eq(TS.mapRestoreFailReason({ ok: false, code: 'network' }), 'network');
    eq(TS.mapRestoreFailReason({ ok: false, code: 'session' }), 'unauthenticated');
    eq(TS.mapRestoreFailReason({ ok: false, httpStatus: 401, code: 'verify_failed' }), 'unauthenticated');
    eq(TS.mapRestoreFailReason({ ok: false, httpStatus: 409, code: 'tx_owner_mismatch' }), 'owner_mismatch');
    eq(TS.mapRestoreFailReason({ ok: false, httpStatus: 502, code: 'server' }), 'verify_http');
    eq(TS.mapRestoreFailReason({ ok: false, code: 'restore_failed' }), 'storekit');
    eq(TS.mapRestoreFailReason({ ok: false, code: 'bridge_unavailable' }), 'storekit');
    eq(TS.mapRestoreFailReason({ ok: false, code: 'unverified' }), 'storekit');
    eq(TS.mapRestoreFailReason({ ok: false, code: 'something_weird' }), 'unknown');
  });

  test('classifyProductsLoaded handles ok / empty / error across result shapes', () => {
    const { TS } = loadSession();
    eq(TS.classifyProductsLoaded({ ok: true, status: 'ok', count: 3 }), 'ok');
    eq(TS.classifyProductsLoaded({ ok: true, count: 1 }), 'ok');
    eq(TS.classifyProductsLoaded([{ id: 'com.belliedmonkeytranslator.pro.yearly' }]), 'ok');
    eq(TS.classifyProductsLoaded({ ok: true, status: 'empty', count: 0 }), 'empty');
    eq(TS.classifyProductsLoaded({ ok: true, count: 0 }), 'empty');
    eq(TS.classifyProductsLoaded([]), 'empty');
    eq(TS.classifyProductsLoaded({ ok: false, status: 'error', count: 0, error: 'products_error' }), 'error');
    eq(TS.classifyProductsLoaded({ ok: false, error: 'bridge_unavailable' }), 'error');
    eq(TS.classifyProductsLoaded(null), 'error');
  });

  test('resolvePaywallPlanState maps all 6 plan_state enum values accurately', () => {
    const { TS } = loadSession();
    eq(TS.resolvePaywallPlanState(null, null), 'unknown');
    eq(TS.resolvePaywallPlanState({ status: 'unclaimed', balance: null }, { poolState: 'trial_exhausted', effectiveLimitUsd: 0 }), 'unclaimed');
    eq(TS.resolvePaywallPlanState({ status: 'signed_out', balance: null }, { poolState: 'trial_exhausted', effectiveLimitUsd: 0 }), 'unknown');
    eq(TS.resolvePaywallPlanState({ status: 'active', balance: { limitUsd: 0.2, spentUsd: 0.05 } }, { poolState: 'trial', effectiveLimitUsd: 0.2 }), 'trial');
    eq(TS.resolvePaywallPlanState({ status: 'exhausted', balance: { limitUsd: 0.2, spentUsd: 0.2 } }, { poolState: 'trial_exhausted', effectiveLimitUsd: 0.2 }), 'trial_exhausted');
    eq(TS.resolvePaywallPlanState({ status: 'active', balance: { limitUsd: 1.1, spentUsd: 0.1 } }, { poolState: 'pro_active', isPro: true, effectiveLimitUsd: 1.1 }), 'pro_active');
    eq(TS.resolvePaywallPlanState({ status: 'exhausted', balance: { limitUsd: 1.8, spentUsd: 1.8 } }, { poolState: 'pro_cap_reached', isPro: true, effectiveLimitUsd: 1.8 }), 'pro_cap_reached');
  });
});

describe('BEL-282 v2 — Event emission, first_seen, http bounds, flushAfterTrack & zero-PII', () => {
  test('paywallView persists tm:paywallSeen (true on first open, false thereafter) and emits valid props', async () => {
    const { TS, events, flushes, store } = loadSession();
    await TS.paywallView({
      source: 'settings_home',
      mode: 'paywall',
      planState: 'trial',
      productsLoaded: { ok: true, count: 3 },
    });
    await TS.paywallView({
      source: 'settings_quota',
      mode: 'cap_reached',
      planState: 'pro_cap_reached',
      productsLoaded: { ok: true, count: 0 },
    });
    await TS.paywallView({
      source: 'safari_handoff',
      mode: 'paywall',
      planState: 'unclaimed',
      productsLoaded: { ok: false, error: 'products_error' },
    });

    eq(events.length, 3);
    eq(flushes.length, 0, 'paywall_view must not force immediate flush');
    ok(store['tm:paywallSeen'], 'tm:paywallSeen must be persisted');
    deepEq(events[0], {
      name: 'paywall_view',
      props: {
        launch_id: TS.launchId(),
        source: 'settings_home',
        mode: 'paywall',
        plan_state: 'trial',
        products_loaded: 'ok',
        first_seen: 'true',
      },
    });
    deepEq(events[1], {
      name: 'paywall_view',
      props: {
        launch_id: TS.launchId(),
        source: 'settings_quota',
        mode: 'cap_reached',
        plan_state: 'pro_cap_reached',
        products_loaded: 'empty',
        first_seen: 'false',
      },
    });
    deepEq(events[2], {
      name: 'paywall_view',
      props: {
        launch_id: TS.launchId(),
        source: 'safari_handoff',
        mode: 'paywall',
        plan_state: 'unclaimed',
        products_loaded: 'error',
        first_seen: 'false',
      },
    });
  });

  test('paywallDismiss covers close / continue_offline / manage_sub and enforces cap_reached invariants', () => {
    const { TS, events, flushes } = loadSession();
    TS.paywallDismiss({
      mode: 'paywall',
      action: 'close',
      selectedSkuKind: 'com.belliedmonkeytranslator.pro.monthly',
      toggledPlan: true,
    });
    TS.paywallDismiss({
      mode: 'cap_reached',
      action: 'continue_offline',
      selectedSkuKind: 'sub_yearly',
      toggledPlan: true,
    });
    TS.paywallDismiss({
      mode: 'paywall',
      action: 'manage_sub',
      selectedSkuKind: 'sub_yearly',
      toggledPlan: false,
    });

    eq(events.length, 3);
    eq(flushes.length, 0, 'paywall_dismiss does not force flush');
    deepEq(events[0].props, {
      launch_id: TS.launchId(),
      mode: 'paywall',
      action: 'close',
      selected_sku_kind: 'sub_monthly',
      toggled_plan: 'true',
    });
    deepEq(events[1].props, {
      launch_id: TS.launchId(),
      mode: 'cap_reached',
      action: 'continue_offline',
      selected_sku_kind: 'pack_large',
      toggled_plan: 'false',
    });
    deepEq(events[2].props, {
      launch_id: TS.launchId(),
      mode: 'paywall',
      action: 'manage_sub',
      selected_sku_kind: 'sub_yearly',
      toggled_plan: 'false',
    });
  });

  test('purchaseStart / purchaseOk / purchaseFail / restorePurchase emit exact props, respect http 100..599 bounds, and flush on terminal outcomes', async () => {
    const { TS, events, flushes } = loadSession();
    TS.purchaseStart({ productId: 'com.belliedmonkeytranslator.pro.yearly', surface: 'paywall' });
    eq(flushes.length, 0, 'purchase_start does not force flush');

    TS.purchaseOk({
      productId: 'com.belliedmonkeytranslator.pro.yearly',
      surface: 'paywall',
      idempotent: false,
      ms: 1420.6,
    });
    TS.purchaseOk({
      productId: 'com.belliedmonkeytranslator.credit.499',
      surface: 'unfinished_sync',
      idempotent: true,
    });
    TS.purchaseFail({
      productId: 'com.belliedmonkeytranslator.pro.monthly',
      surface: 'paywall',
      res: { ok: false, code: 'tx_owner_mismatch', httpStatus: 409, message: 'sensitive raw Apple message', jws: 'secret.jws.payload' },
      ms: 830,
    });
    TS.purchaseFail({
      productId: 'com.belliedmonkeytranslator.pro.monthly',
      surface: 'paywall',
      res: { ok: false, code: 'product_not_found', httpStatus: 0 },
      ms: -12,
    });
    TS.purchaseFail({
      productId: 'com.belliedmonkeytranslator.pro.monthly',
      surface: 'paywall',
      res: { ok: false, code: 'server', httpStatus: 600 },
      ms: 50,
    });
    TS.purchaseFail({
      productId: 'com.belliedmonkeytranslator.pro.monthly',
      surface: 'paywall',
      res: { ok: false, code: 'server', httpStatus: 99 },
      ms: 50,
    });
    TS.restorePurchase({ result: 'restored', ms: 612 });
    TS.restorePurchase({ result: 'empty', ms: 345 });
    TS.restorePurchase({ result: 'fail', res: { ok: false, code: 'timeout', message: 'secret detail' }, ms: 20001 });
    await settle();

    eq(events.length, 10);
    eq(flushes.length, 9, 'purchase_ok (2) + purchase_fail (4) + restore_purchase (3) must all trigger flushAfterTrack');

    deepEq(events[0], {
      name: 'purchase_start',
      props: { launch_id: TS.launchId(), surface: 'paywall', sku_kind: 'sub_yearly' },
    });
    deepEq(events[1], {
      name: 'purchase_ok',
      props: { launch_id: TS.launchId(), surface: 'paywall', idempotent: 'false', sku_kind: 'sub_yearly', ms: 1421 },
    });
    deepEq(events[2], {
      name: 'purchase_ok',
      props: { launch_id: TS.launchId(), surface: 'unfinished_sync', idempotent: 'true', sku_kind: 'pack_large' },
    });
    ok(!('ms' in events[2].props), 'ms omitted when undefined');
    deepEq(events[3], {
      name: 'purchase_fail',
      props: { launch_id: TS.launchId(), surface: 'paywall', reason: 'owner_mismatch', sku_kind: 'sub_monthly', http: 409, ms: 830 },
    });
    ok(!('message' in events[3].props) && !('jws' in events[3].props), 'never leaks message or jws');
    deepEq(events[4], {
      name: 'purchase_fail',
      props: { launch_id: TS.launchId(), surface: 'paywall', reason: 'product_not_found', sku_kind: 'sub_monthly', ms: 0 },
    });
    ok(!('http' in events[4].props), 'http=0 must be omitted');
    ok(!('http' in events[5].props), 'http=600 (>599) must be omitted');
    ok(!('http' in events[6].props), 'http=99 (<100) must be omitted');
    deepEq(events[7], {
      name: 'restore_purchase',
      props: { launch_id: TS.launchId(), result: 'restored', ms: 612 },
    });
    ok(!('reason' in events[7].props), 'reason must be omitted on restored');
    deepEq(events[8], {
      name: 'restore_purchase',
      props: { launch_id: TS.launchId(), result: 'empty', ms: 345 },
    });
    ok(!('reason' in events[8].props), 'reason must be omitted on empty');
    deepEq(events[9], {
      name: 'restore_purchase',
      props: { launch_id: TS.launchId(), result: 'fail', reason: 'timeout', ms: 20001 },
    });
  });

  test('end-to-end with real MTTelemetry.shape(): all 6 BEL-282 events pass whitelist with ZERO dropped keys and ZERO PII', async () => {
    const { TS, T, store, rech, fetches } = loadSessionWithRealTelemetry();
    await TS.paywallView({ source: 'settings_home', mode: 'paywall', planState: 'trial', productsLoaded: 'ok' });
    TS.paywallDismiss({ mode: 'paywall', action: 'close', selectedSkuKind: 'sub_monthly', toggledPlan: true });
    TS.purchaseStart({ productId: 'com.belliedmonkeytranslator.pro.monthly', surface: 'paywall' });
    TS.purchaseFail({
      productId: 'com.belliedmonkeytranslator.pro.monthly',
      surface: 'paywall',
      res: { ok: false, code: 'server', httpStatus: 502, message: 'https://secret.example/foo user@test.com' },
      ms: 410,
    });
    TS.purchaseOk({ productId: 'com.belliedmonkeytranslator.pro.yearly', surface: 'paywall', idempotent: false, ms: 920 });
    TS.restorePurchase({ result: 'fail', res: { ok: false, code: 'server', httpStatus: 500 }, ms: 330 });
    await settle();
    // purchaseFail triggered immediate flush (setting 5s tm:last cooldown); clear cooldown to flush remaining queued items.
    store['tm:last'] = 0;
    await T.flush();
    await settle();

    eq(rech['mt:tm:rech'] || null, null, 'ZERO keys may be dropped by MTTelemetry.shape()');
    const allSent = fetches.flatMap((f) => f.body);
    deepEq(
      allSent.map((e) => e.name),
      ['paywall_view', 'paywall_dismiss', 'purchase_start', 'purchase_fail', 'purchase_ok', 'restore_purchase'],
    );
    const serialized = JSON.stringify(allSent);
    ok(!serialized.includes('secret.example') && !serialized.includes('user@test.com'), 'no PII or URLs in payload');
    // Verify verify_http passes client okValue enum guard (never rejected by /http/ substring guard)
    const pf = allSent.find((e) => e.name === 'purchase_fail');
    eq(pf.props.reason, 'verify_http');
    eq(pf.props.http, 502);
    const rp = allSent.find((e) => e.name === 'restore_purchase');
    eq(rp.props.reason, 'verify_http');
  });
});

describe('BEL-282 v2 — iap-client.js result contracts for telemetry classification', () => {
  test('loadProducts returns structured {ok, status, count, products, error} for ok, empty, products_error, timeout & no-bridge', async () => {
    const Iap = loadIapClient();
    // 1. Bridge unavailable
    const noBridge = Iap.createIapController({ flavor: 'global', global: {} });
    const rNoBridge = await noBridge.loadProducts();
    eq(rNoBridge.ok, false);
    eq(rNoBridge.status, 'error');
    eq(rNoBridge.count, 0);
    eq(rNoBridge.error, 'bridge_unavailable');

    // 2. Real products / empty / products_error / timeout
    const posted = [];
    const g = {};
    const ctrl = Iap.createIapController({
      flavor: 'global',
      global: g,
      productsTimeoutMs: 40,
      postMessage: (m) => posted.push(m),
    });
    ctrl.install();

    // Empty products
    const pEmpty = ctrl.loadProducts();
    g.__mtIapEvent({ type: 'products', products: [] });
    const rEmpty = await pEmpty;
    eq(rEmpty.ok, true);
    eq(rEmpty.status, 'empty');
    eq(rEmpty.count, 0);

    // products_error
    const pErr = ctrl.loadProducts();
    g.__mtIapEvent({ type: 'products_error', message: 'StoreKit error' });
    const rErr = await pErr;
    eq(rErr.ok, false);
    eq(rErr.status, 'error');
    eq(rErr.error, 'products_error');

    // Timeout with no cached products -> empty
    const rTimeout = await ctrl.loadProducts();
    eq(rTimeout.ok, true);
    eq(rTimeout.status, 'empty');
    eq(rTimeout.count, 0);

    // Loaded >= 1 product -> ok
    const pOk = ctrl.loadProducts();
    g.__mtIapEvent({
      type: 'products',
      products: [
        { id: 'com.belliedmonkeytranslator.pro.yearly', displayPrice: '$29.99' },
        { id: 'com.belliedmonkeytranslator.pro.monthly', displayPrice: '$4.99' },
      ],
    });
    const rOk = await pOk;
    eq(rOk.ok, true);
    eq(rOk.status, 'ok');
    eq(rOk.count, 2);
    ctrl.uninstall();
  });

  test('purchase preserves product_not_found, httpStatus, idempotent; background unfinished_sync invokes onCredited / onUnfinishedFailed', async () => {
    const Iap = loadIapClient();
    const g = {};
    const credited = [];
    const unfinishedFailed = [];
    let verifyStatus = 500;
    let verifyBody = { ok: false, error: 'server' };
    const ctrl = Iap.createIapController({
      flavor: 'global',
      global: g,
      verifyUrl: 'https://example.invalid/functions/v1/bt-iap-verify',
      getAuthToken: async () => 'jwt-token',
      postMessage: () => {},
      onCredited: (res, ev) => credited.push({ res, ev }),
      onUnfinishedFailed: (res, ev) => unfinishedFailed.push({ res, ev }),
      fetch: async () => ({ ok: verifyStatus === 200, status: verifyStatus, json: async () => verifyBody }),
    });
    ctrl.install();

    // 1. product_not_found from native Swift bridge
    const pNotFound = ctrl.purchase('com.belliedmonkeytranslator.pro.yearly', 'u1');
    g.__mtIapEvent({ type: 'error', code: 'product_not_found', productId: 'com.belliedmonkeytranslator.pro.yearly' });
    const rNotFound = await pNotFound;
    eq(rNotFound.ok, false);
    eq(rNotFound.code, 'product_not_found');

    // 2. Verify HTTP 409 owner mismatch preserves httpStatus
    verifyStatus = 409;
    verifyBody = { ok: false, error: 'tx_owner_mismatch' };
    const p409 = ctrl.purchase('com.belliedmonkeytranslator.pro.monthly', 'u1');
    g.__mtIapEvent({ type: 'purchased', productId: 'com.belliedmonkeytranslator.pro.monthly', transactionId: 'tx-409', jws: 'j.w.s' });
    const r409 = await p409;
    eq(r409.ok, false);
    eq(r409.code, 'tx_owner_mismatch');
    eq(r409.httpStatus, 409);

    // 3. Background unfinished_sync failure triggers onUnfinishedFailed with httpStatus
    verifyStatus = 503;
    verifyBody = { ok: false, error: 'server' };
    g.__mtIapEvent({ type: 'purchased', productId: 'com.belliedmonkeytranslator.credit.499', transactionId: 'tx-bg-fail', jws: 'j.w.s', unfinished: true, isRestore: false });
    await settle();
    eq(unfinishedFailed.length, 1);
    eq(unfinishedFailed[0].res.httpStatus, 503);
    eq(unfinishedFailed[0].ev.productId, 'com.belliedmonkeytranslator.credit.499');

    // 4. Background unfinished_sync success triggers onCredited with idempotent & verifyMs
    verifyStatus = 200;
    verifyBody = { ok: true, applied: false, idempotent: true, product_id: 'com.belliedmonkeytranslator.credit.499', limit_usd: 1.8, spent_usd: 0 };
    g.__mtIapEvent({ type: 'purchased', productId: 'com.belliedmonkeytranslator.credit.499', transactionId: 'tx-bg-ok', jws: 'j.w.s', unfinished: true, isRestore: false });
    await settle();
    eq(credited.length, 1);
    eq(credited[0].res.idempotent, true);
    ok(Number.isInteger(credited[0].res.verifyMs) && credited[0].res.verifyMs >= 0);

    // 5. Restore verify failure preserves httpStatus
    verifyStatus = 502;
    verifyBody = { ok: false, error: 'server' };
    const rRestP = ctrl.restoreSubscriptions();
    g.__mtIapEvent({ type: 'purchased', productId: 'com.belliedmonkeytranslator.pro.yearly', transactionId: 'tx-rest-502', jws: 'j.w.s', isRestore: true });
    g.__mtIapEvent({ type: 'restore_complete', count: 1 });
    const rRest = await rRestP;
    eq(rRest.ok, false);
    eq(rRest.httpStatus, 502);
    ctrl.uninstall();
  });
});

describe('BEL-282 v2 — SettingsView & IapSheet wiring invariants', () => {
  test('settings-view.jsx wires all 6 events, source split, openSeq guard, plan toggle & dismiss suppression on success', () => {
    const src = fs.readFileSync(path.join(ROOT, 'src/app/settings-view.jsx'), 'utf8');
    ok(src.includes("TelemetrySession.paywallView("), 'must wire paywallView');
    ok(src.includes("TelemetrySession.paywallDismiss("), 'must wire paywallDismiss');
    ok(src.includes("TelemetrySession.purchaseStart("), 'must wire purchaseStart');
    ok(src.includes("TelemetrySession.purchaseOk("), 'must wire purchaseOk');
    ok(src.includes("TelemetrySession.purchaseFail("), 'must wire purchaseFail');
    ok(src.includes("TelemetrySession.restorePurchase("), 'must wire restorePurchase');
    ok(src.includes("'settings_home'") && src.includes("'settings_quota'"), 'must distinguish settings_home vs settings_quota');
    ok(src.includes('iapOpenSeqRef'), 'must guard openIapSheet loadProducts race with monotonic openSeq ref');
    ok(src.includes('iapActivePurchaseRef'), 'must distinguish active purchase vs unfinished_sync in onCredited');
    ok(src.includes("surface: 'unfinished_sync'"), 'must wire unfinished_sync surface');
    ok(src.includes("dismissIapSheet('close', true)"), 'must wire close dismiss action');
    ok(src.includes("dismissIapSheet('continue_offline', true)"), 'must wire continue_offline dismiss action');
    ok(src.includes("dismissIapSheet('manage_sub', false)"), 'must wire manage_sub dismiss action inside IapSheet');
    ok(src.includes('sheetSession.succeeded = true'), 'must mark session succeeded on purchase/restore success to suppress paywall_dismiss');
    ok(src.includes('if (!session || session.succeeded || session.dismissEmitted) return;'), 'dismissIapSheet must skip when succeeded or already dismissed');

    const sheetSrc = fs.readFileSync(path.join(ROOT, 'src/app/iap-sheet.jsx'), 'utf8');
    ok(sheetSrc.includes('onSelectPlan'), 'IapSheet must expose onSelectPlan for toggled_plan tracking');
  });
});
