// test/iap-client.test.js — BEL-499 / BEL-524 StoreKit 2 Subscription + Boost IAP client,
// dual-flavor channel gating, finish-after-200 invariant, restore/manage flows,
// experiential capacity formatter, three-pool state machine, Variant C paywall rendering,
// zero-jargon consumer copy & Swift bridge parity.
const fs = require('fs');
const path = require('path');
const { describe, test, ok, eq, deepEq, loadSrc } = require('./harness');

const ROOT = path.join(__dirname, '..');

function loadIapClient(globals = {}) {
  const mod = loadSrc('src/app/iap-client.js', 'iapClient', globals);
  return mod.iapClient && mod.iapClient.default ? mod.iapClient.default : mod.iapClient;
}

function loadGrant(globals = {}) {
  const win = Object.assign({
    MT_GRANT: { vendor: 'qwen', vendorLabel: 'Qwen', limitUsd: 0.2, claimUrl: 'https://example.invalid/functions/v1/bt-grant', models: { chat: 'qwen3.8-flash' } },
    MT_PROVIDERS: [],
    MT_TTS_ENGINES: [],
    MT_STT_ENGINES: [],
  }, globals.window || {});
  const ctx = loadSrc('src/shared/grant.js', 'grant', Object.assign({}, globals, { window: win }));
  return ctx.grant;
}

function renderComponentToHtml(entryRelPath, exportName, props) {
  const esbuild = require('esbuild');
  const React = require('react');
  const ReactDOMServer = require('react-dom/server');
  const res = esbuild.buildSync({
    entryPoints: [path.join(ROOT, entryRelPath)],
    bundle: true,
    write: false,
    format: 'cjs',
    platform: 'node',
    jsx: 'automatic',
    external: ['react', 'react-dom'],
  });
  const mod = { exports: {} };
  const fn = new Function('require', 'module', 'exports', res.outputFiles[0].text);
  fn(require, mod, mod.exports);
  const Comp = exportName ? mod.exports[exportName] : (mod.exports.default || mod.exports);
  return ReactDOMServer.renderToStaticMarkup(React.createElement(Comp, props));
}

const JARGON_RE = /\$0\.\d{2}|(?:\$\d+\.\d{2}\s*(?:\/\s*\$|\s*已用|\s*剩余))|\b(?:token|tokens|byok|llm|endpoint)\b|api\s*key/i;

describe('BEL-524 — Dual-flavor StoreKit 2 channel gating & SKU catalogs', () => {
  test('isAppStoreIapChannel enables Intl App Store and China hosted-only App Store, excludes direct DMG & extensions', () => {
    const Iap = loadIapClient();
    eq(Iap.isAppStoreIapChannel({ host: 'app', flavor: 'global', direct: false }), true, 'intl iOS/MAS');
    eq(Iap.isAppStoreIapChannel({ host: 'app', flavor: 'global', direct: true }), false, 'direct Mac DMG must be false');
    eq(Iap.isAppStoreIapChannel({ host: 'app', flavor: 'china', direct: false, hostedOnly: true }), true, 'china hosted-only App Store must be true');
    eq(Iap.isAppStoreIapChannel({ host: 'app', flavor: 'china', direct: false, hostedOnly: false }), false, 'china pre-cutover BYOK must be false');
    eq(Iap.isAppStoreIapChannel({ host: 'app', flavor: 'china', direct: true, hostedOnly: true }), false, 'china direct DMG must be false');
    eq(Iap.isAppStoreIapChannel({ host: 'ext', flavor: 'global', direct: false, hostedOnly: true }), false, 'browser extension must be false');
  });

  test('Intl and China subscription & over-cap boost SKU IDs match domain design §8.10.4', () => {
    const Iap = loadIapClient();
    deepEq(
      Iap.IAP_SUBSCRIPTION_PRODUCTS.global.map((p) => [p.id, p.defaultPrice, p.savingsPct, p.recommended]),
      [
        ['com.belliedmonkeytranslator.pro.yearly', '$29.99', 50, true],
        ['com.belliedmonkeytranslator.pro.monthly', '$4.99', 0, false],
      ],
    );
    deepEq(
      Iap.IAP_SUBSCRIPTION_PRODUCTS.china.map((p) => [p.id, p.defaultPrice, p.savingsPct, p.recommended]),
      [
        ['com.belliedmonkeytranslator.cn.pro.yearly', '¥128', 41, true],
        ['com.belliedmonkeytranslator.cn.pro.monthly', '¥18', 0, false],
      ],
    );
    deepEq(
      Iap.IAP_BOOST_PRODUCTS.global.map((p) => [p.id, p.defaultPrice, p.creditUsd]),
      [['com.belliedmonkeytranslator.credit.499', '$4.99', 1.8]],
    );
    deepEq(
      Iap.IAP_BOOST_PRODUCTS.china.map((p) => [p.id, p.defaultPrice, p.creditCny]),
      [['com.belliedmonkeytranslator.cn.credit.30', '¥30', 10.5]],
    );
    eq(Iap.isBoostProductId('com.belliedmonkeytranslator.credit.499'), true);
    eq(Iap.isBoostProductId('com.belliedmonkeytranslator.cn.credit.30'), true);
    eq(Iap.isBoostProductId('com.belliedmonkeytranslator.pro.yearly'), false);
  });
});

describe('BEL-524 — Purchase, Restore & Manage flows + finish-after-200 invariant', () => {
  test('purchase posts finish ONLY after bt-iap-verify returns HTTP 200 ok:true (never finishes on 500/network)', async () => {
    const Iap = loadIapClient();
    const posted = [];
    const credited = [];
    let verifyStatus = 500;
    let verifyBody = { error: 'server' };

    const g = {};
    const ctrl = Iap.createIapController({
      flavor: 'global',
      global: g,
      verifyUrl: 'https://example.invalid/functions/v1/bt-iap-verify',
      backend: { anonKey: 'pub-anon' },
      getAuthToken: async () => 'jwt-token',
      postMessage: (m) => posted.push(m),
      onCredited: async (res) => credited.push(res),
      fetch: async () => ({
        ok: verifyStatus === 200,
        status: verifyStatus,
        json: async () => verifyBody,
      }),
    });
    ctrl.install();

    // 1. Server 500 -> MUST NOT finish transaction
    const p1 = ctrl.purchase('com.belliedmonkeytranslator.pro.yearly', '22222222-2222-4222-8222-222222222222');
    eq(ctrl.isBusy(), true);
    eq(posted[0].action, 'purchase');
    eq(posted[0].appAccountToken, '22222222-2222-4222-8222-222222222222');

    // Concurrent second click while busy is rejected immediately without second postMessage
    const dup = await ctrl.purchase('com.belliedmonkeytranslator.pro.monthly', '22222222-2222-4222-8222-222222222222');
    eq(dup.ok, false);
    eq(dup.code, 'busy');
    eq(posted.length, 1);

    g.__mtIapEvent({ type: 'purchased', productId: 'com.belliedmonkeytranslator.pro.yearly', transactionId: 'tx-500', jws: 'a.b.c' });
    const r1 = await p1;
    eq(r1.ok, false);
    eq(ctrl.isBusy(), false);
    eq(posted.filter((m) => m.action === 'finish').length, 0, 'MUST NOT finish StoreKit tx when server returns 500');
    eq(credited.length, 0);

    // 2. Server 200 -> finishes transaction once & calls onCredited with subscription metadata
    verifyStatus = 200;
    verifyBody = {
      ok: true,
      applied: true,
      idempotent: false,
      product_id: 'com.belliedmonkeytranslator.pro.yearly',
      credit_usd: 1.1,
      limit_usd: 1.1,
      spent_usd: 0,
      plan_tier: 'pro_yearly',
      subscription_status: 'active',
      period_end: '2027-01-24T00:00:00Z',
    };
    const p2 = ctrl.purchase('com.belliedmonkeytranslator.pro.yearly', '22222222-2222-4222-8222-222222222222');
    g.__mtIapEvent({ type: 'purchased', productId: 'com.belliedmonkeytranslator.pro.yearly', transactionId: 'tx-200', jws: 'a.b.c' });
    const r2 = await p2;
    eq(r2.ok, true);
    eq(r2.planTier, 'pro_yearly');
    eq(r2.periodEnd, '2027-01-24T00:00:00Z');
    const finishes = posted.filter((m) => m.action === 'finish');
    eq(finishes.length, 1);
    eq(finishes[0].transactionId, 'tx-200');
    eq(credited.length, 1);

    // 3. Cancelled purchase resets busy cleanly without finish
    const p3 = ctrl.purchase('com.belliedmonkeytranslator.pro.monthly', '22222222-2222-4222-8222-222222222222');
    g.__mtIapEvent({ type: 'cancelled', productId: 'com.belliedmonkeytranslator.pro.monthly' });
    const r3 = await p3;
    eq(r3.ok, false);
    eq(r3.cancelled, true);
    eq(ctrl.isBusy(), false);
    eq(posted.filter((m) => m.action === 'finish').length, 1);

    ctrl.uninstall();
  });

  test('restoreSubscriptions verifies entitlements before finish, handles empty restore & 409 owner mismatch', async () => {
    const Iap = loadIapClient();
    const posted = [];
    let verifyStatus = 200;
    let verifyBody = { ok: true, applied: false, idempotent: true, product_id: 'com.belliedmonkeytranslator.cn.pro.yearly', plan_tier: 'pro_yearly' };
    const g = {};
    const ctrl = Iap.createIapController({
      flavor: 'china',
      global: g,
      verifyUrl: 'https://api.example.invalid/functions/v1/bt-iap-verify',
      getAuthToken: async () => 'jwt-cn',
      postMessage: (m) => posted.push(m),
      fetch: async () => ({
        ok: verifyStatus === 200,
        status: verifyStatus,
        json: async () => verifyBody,
      }),
    });
    ctrl.install();

    // 1. Successful restore of China yearly subscription
    const r1p = ctrl.restoreSubscriptions();
    eq(ctrl.isBusy(), true);
    eq(posted[0].action, 'iap-restore');
    g.__mtIapEvent({
      type: 'purchased',
      productId: 'com.belliedmonkeytranslator.cn.pro.yearly',
      transactionId: 'cn-tx-1',
      jws: 'cn.jws.1',
      isRestore: true,
    });
    g.__mtIapEvent({ type: 'restore_complete', count: 1 });
    const r1 = await r1p;
    eq(r1.ok, true);
    eq(r1.restored, 1);
    eq(r1.empty, false);
    eq(ctrl.isBusy(), false);
    eq(posted.filter((m) => m.action === 'finish').length, 1);
    eq(posted.filter((m) => m.action === 'finish')[0].transactionId, 'cn-tx-1');

    // 2. Empty restore (no active entitlements)
    const r2p = ctrl.restoreSubscriptions();
    g.__mtIapEvent({ type: 'restore_complete', count: 0 });
    const r2 = await r2p;
    eq(r2.ok, true);
    eq(r2.empty, true);
    eq(r2.restored, 0);
    eq(ctrl.isBusy(), false);

    // 3. Cross-account 409 tx_owner_mismatch -> MUST NOT finish & returns named code
    verifyStatus = 409;
    verifyBody = { ok: false, error: 'tx_owner_mismatch' };
    const r3p = ctrl.restoreSubscriptions();
    g.__mtIapEvent({
      type: 'purchased',
      productId: 'com.belliedmonkeytranslator.cn.pro.monthly',
      transactionId: 'cn-tx-409',
      jws: 'cn.jws.409',
      isRestore: true,
    });
    g.__mtIapEvent({ type: 'restore_complete', count: 1 });
    const r3 = await r3p;
    eq(r3.ok, false);
    eq(r3.code, 'tx_owner_mismatch');
    eq(posted.filter((m) => m.action === 'finish').length, 1, 'MUST NOT finish tx on 409 tx_owner_mismatch');

    // 4. manageSubscriptions posts iap-manage-subscriptions and resolves on manage_complete
    const mp = ctrl.manageSubscriptions();
    eq(posted[posted.length - 1].action, 'iap-manage-subscriptions');
    g.__mtIapEvent({ type: 'manage_complete', ok: true });
    const mr = await mp;
    eq(mr.ok, true);

    ctrl.uninstall();
  });

  test('Swift bridge supports dual flavors (no #if !CHINA), restore/manage actions, and finish-after-200 invariant', () => {
    const swift = fs.readFileSync(path.join(ROOT, 'app', 'native', 'iap-bridge.swift'), 'utf8');
    ok(!swift.includes('#if !CHINA'), 'BEL-524: iap-bridge.swift must compile for both Intl and China builds');
    ok(swift.includes('MTDistributionChannel'), 'iap-bridge.swift must guard against direct DMG builds');
    ok(swift.includes('StoreKit.Transaction.updates'), 'must listen to Transaction.updates to prevent lost purchases');
    ok(swift.includes('StoreKit.Transaction.unfinished'), 'must support sync_unfinished recovery');
    ok(swift.includes('StoreKit.Transaction.currentEntitlements'), 'must inspect currentEntitlements for subscription restore');
    ok(swift.includes('AppStore.sync()'), 'must call AppStore.sync() in iap-restore');
    ok(swift.includes('AppStore.showManageSubscriptions'), 'must expose iap-manage-subscriptions for Apple 3.1.2');
    ok(swift.includes('case "iap-restore"'), 'must handle iap-restore action');
    ok(swift.includes('case "iap-manage-subscriptions"'), 'must handle iap-manage-subscriptions action');
    for (const sku of [
      'com.belliedmonkeytranslator.pro.yearly',
      'com.belliedmonkeytranslator.pro.monthly',
      'com.belliedmonkeytranslator.credit.499',
      'com.belliedmonkeytranslator.cn.pro.yearly',
      'com.belliedmonkeytranslator.cn.pro.monthly',
      'com.belliedmonkeytranslator.cn.credit.30',
    ]) {
      ok(swift.includes(sku), `iap-bridge.swift must declare canonical SKU ${sku}`);
    }
    const swiftCode = swift.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
    const finishCalls = swiftCode.match(/\.finish\(\)/g) || [];
    eq(finishCalls.length, 2, 'tx.finish() may appear only inside finishTransaction (cached + unfinished lookup)');
    const handleBlock = swiftCode.slice(swiftCode.indexOf('func handleVerificationResult'), swiftCode.indexOf('func finishTransaction'));
    ok(!handleBlock.includes('.finish()'), 'handleVerificationResult must NEVER call .finish() before server 200');
    const restoreBlock = swiftCode.slice(swiftCode.indexOf('func restoreSubscriptions'), swiftCode.indexOf('func manageSubscriptions'));
    ok(!restoreBlock.includes('.finish()'), 'restoreSubscriptions must NEVER call .finish() before server 200');
  });

  test('quick-setup-view hides third-party keyUrl links when hideKeyLinks is true', () => {
    const qsSrc = fs.readFileSync(path.join(ROOT, 'src', 'shared', 'quick-setup-view.jsx'), 'utf8');
    ok(/opts\.hideKeyLinks/.test(qsSrc), 'quick-setup-view.jsx must respect opts.hideKeyLinks');
    const settingsSrc = fs.readFileSync(path.join(ROOT, 'src', 'app', 'settings-view.jsx'), 'utf8');
    ok(/hideKeyLinks:.*IapClient\.isAppStoreIapChannel/.test(settingsSrc), 'settings-view.jsx must pass hideKeyLinks on App Store channels');
  });
});

describe('BEL-524 — Experiential capacity formatter & three-pool state machine', () => {
  test('formatExperientialCapacity produces deterministic human estimates across USD levels & flavors', () => {
    const G = loadGrant();
    const one = G.formatExperientialCapacity(1.0, 'global');
    eq(one.empty, false);
    eq(one.webpages, 120);
    eq(one.videoHours, 18);
    eq(one.listenMinutes, 210);
    eq(one.listenHours, 3.5);
    eq(one.flavor, 'global');

    const trial = G.formatExperientialCapacity(0.2, 'china');
    eq(trial.empty, false);
    eq(trial.webpages, 24);
    eq(trial.videoHours, 3.5);
    eq(trial.listenMinutes, 42);
    eq(trial.flavor, 'china');

    const zero = G.formatExperientialCapacity(0, 'global');
    eq(zero.empty, true);
    eq(zero.webpages, 0);
    eq(zero.videoHours, 0);
    eq(zero.listenMinutes, 0);

    const bad = G.formatExperientialCapacity(-5, 'global');
    eq(bad.empty, true);
  });

  test('resolveQuotaPoolState accurately separates trial, trial_exhausted, pro_active, pro_cap_reached & preserves never-expiring topup', () => {
    const G = loadGrant();
    const s1 = G.resolveQuotaPoolState({ limitUsd: 0.2, spentUsd: 0.05 });
    eq(s1.poolState, 'trial');
    eq(s1.planTier, 'trial');
    eq(s1.isPro, false);
    eq(s1.remainingPct, 75);

    const s2 = G.resolveQuotaPoolState({ limitUsd: 0.2, spentUsd: 0.2 });
    eq(s2.poolState, 'trial_exhausted');
    eq(s2.remainingPct, 0);

    const s3 = G.resolveQuotaPoolState({
      limitUsd: 1.1,
      spentUsd: 0.3,
      planTier: 'pro_yearly',
      subscriptionStatus: 'active',
      periodEnd: '2027-01-24T00:00:00Z',
    });
    eq(s3.poolState, 'pro_active');
    eq(s3.planTier, 'pro_yearly');
    eq(s3.isPro, true);
    eq(s3.effectiveRemainingUsd, 0.8);

    // Monthly pool exhausted, zero topup -> pro_cap_reached
    const s4 = G.resolveQuotaPoolState({
      limitUsd: 1.8,
      spentUsd: 1.8,
      planTier: 'pro_monthly',
      subscriptionStatus: 'active',
    });
    eq(s4.poolState, 'pro_cap_reached');
    eq(s4.effectiveRemainingUsd, 0);

    // Monthly pool exhausted, never-expiring topup still > 0 -> stays pro_active!
    const s5 = G.resolveQuotaPoolState({
      limitUsd: 1.8,
      spentUsd: 1.8,
      topupRemainingUsd: 0.9,
      planTier: 'pro_monthly',
      subscriptionStatus: 'active',
    });
    eq(s5.poolState, 'pro_active');
    eq(s5.hasTopup, true);
    eq(s5.effectiveRemainingUsd, 0.9);
  });
});

describe('BEL-524 — Variant C Paywall & Hosted Experiential Quota Card rendering (zero jargon, zero aria-modal)', () => {
  const t = (_k, fb) => fb;

  test('Primary paywall renders Yearly (default selected) + Monthly for Intl & China, hides Boost Pack, includes Apple 3.1.2 links & zero jargon', () => {
    const htmlGlobal = renderComponentToHtml('src/app/iap-sheet.jsx', null, {
      open: true,
      mode: 'paywall',
      flavor: 'global',
      busy: false,
      t,
    });
    ok(htmlGlobal.includes('com.belliedmonkeytranslator.pro.yearly'), 'must render global yearly SKU');
    ok(htmlGlobal.includes('com.belliedmonkeytranslator.pro.monthly'), 'must render global monthly SKU');
    ok(!htmlGlobal.includes('com.belliedmonkeytranslator.credit.499'), 'primary paywall MUST hide over-cap boost pack');
    ok(htmlGlobal.includes('aria-checked="true"'), 'yearly plan must be selected by default');
    ok(htmlGlobal.includes('省 50%'), 'global yearly badge must show 50% savings');
    ok(htmlGlobal.includes('id="iap-sheet-restore"'), 'must render Restore Purchases (Apple 3.1.2)');
    ok(htmlGlobal.includes('id="iap-sheet-privacy"') && htmlGlobal.includes('id="iap-sheet-terms"'), 'must render Privacy & Terms links');
    ok(!/aria-modal/i.test(htmlGlobal), 'MUST NEVER render aria-modal');
    ok(!JARGON_RE.test(htmlGlobal), `primary paywall leaked technical jargon: ${htmlGlobal.match(JARGON_RE)}`);

    const htmlChina = renderComponentToHtml('src/app/iap-sheet.jsx', null, {
      open: true,
      mode: 'paywall',
      flavor: 'china',
      busy: false,
      t,
    });
    ok(htmlChina.includes('com.belliedmonkeytranslator.cn.pro.yearly'), 'must render China yearly SKU');
    ok(htmlChina.includes('com.belliedmonkeytranslator.cn.pro.monthly'), 'must render China monthly SKU');
    ok(!htmlChina.includes('com.belliedmonkeytranslator.cn.credit.30'), 'China primary paywall MUST hide boost pack');
    ok(htmlChina.includes('省 41%'), 'China yearly badge must show 41% savings');
    ok(htmlChina.includes('¥128/年') && htmlChina.includes('¥18/月'), 'China prices must render in CNY');
    ok(!JARGON_RE.test(htmlChina), 'China primary paywall must contain zero technical jargon');
  });

  test('Fair-use cap_reached mode reveals calm on-device reassurance + one-time Boost Pack ONLY (global & china)', () => {
    const htmlCapGlobal = renderComponentToHtml('src/app/iap-sheet.jsx', null, {
      open: true,
      mode: 'cap_reached',
      flavor: 'global',
      busy: false,
      t,
    });
    ok(htmlCapGlobal.includes('id="iap-sheet-continue-offline"'), 'cap mode must offer free on-device exit');
    ok(htmlCapGlobal.includes('com.belliedmonkeytranslator.credit.499'), 'cap mode must surface global boost pack');
    ok(!htmlCapGlobal.includes('com.belliedmonkeytranslator.pro.yearly'), 'cap mode should not duplicate subscription selector');
    ok(!JARGON_RE.test(htmlCapGlobal), 'cap mode must contain zero technical jargon');

    const htmlCapChina = renderComponentToHtml('src/app/iap-sheet.jsx', null, {
      open: true,
      mode: 'cap_reached',
      flavor: 'china',
      busy: false,
      t,
    });
    ok(htmlCapChina.includes('com.belliedmonkeytranslator.cn.credit.30'), 'China cap mode must surface ¥30 boost pack');
    ok(htmlCapChina.includes('¥30'), 'China cap mode must show ¥30');
  });

  test('UX-02/03/04: busy disables all controls with visible status; error renders named role=alert', () => {
    const htmlBusy = renderComponentToHtml('src/app/iap-sheet.jsx', null, {
      open: true,
      mode: 'paywall',
      flavor: 'global',
      busy: true,
      busyAction: 'restore',
      t,
    });
    ok(htmlBusy.includes('role="status"'), 'busy state must render role=status');
    ok(htmlBusy.includes('正在从 Apple 恢复你的订阅记录'), 'restore busy state must name restore action');
    const disabledBtns = (htmlBusy.match(/disabled=""/g) || []).length;
    ok(disabledBtns >= 5, `all interactive controls must disable while busy (found ${disabledBtns})`);

    const htmlErr = renderComponentToHtml('src/app/iap-sheet.jsx', null, {
      open: true,
      mode: 'paywall',
      flavor: 'global',
      busy: false,
      errorText: '这笔 Apple 交易已绑定到另一个账号，请切换回原账号。',
      t,
    });
    ok(htmlErr.includes('role="alert"') && htmlErr.includes('另一个账号'), 'error state must render named role=alert');
  });

  test('Hosted GrantCard renders Experiential Capacity Card with zero $0.xx/Token/API jargon across trial, pro_active & pro_cap_reached', () => {
    const trialHtml = renderComponentToHtml('src/shared/grant-view.jsx', 'GrantCard', {
      t,
      hostedOnly: true,
      showTopup: true,
      flavor: 'global',
      card: { title: '翻译用量', progress: { left: 0.15, limit: 0.2, spent: 0.05 } },
      balance: { limitUsd: 0.2, spentUsd: 0.05, at: Date.now() },
    });
    ok(trialHtml.includes('新人免费体验'), 'hosted trial must show starter badge');
    ok(trialHtml.includes('约 18 篇长网页'), 'hosted trial must show experiential webpage estimate');
    ok(trialHtml.includes('升级畅享版'), 'hosted trial must show Upgrade to Pro CTA');
    ok(!JARGON_RE.test(trialHtml) && !/\$0\.\d{2}/.test(trialHtml), `hosted GrantCard leaked internal cost/jargon: ${trialHtml}`);

    const proHtml = renderComponentToHtml('src/shared/grant-view.jsx', 'GrantCard', {
      t,
      hostedOnly: true,
      showTopup: true,
      flavor: 'china',
      card: { title: '翻译用量', progress: { left: 1.0, limit: 1.1, spent: 0.1 } },
      balance: { limitUsd: 1.1, spentUsd: 0.1, planTier: 'pro_yearly', subscriptionStatus: 'active', periodEnd: '2027-01-24T00:00:00Z', at: Date.now() },
    });
    ok(proHtml.includes('畅享年卡'), 'pro_active must show Pro Yearly badge');
    ok(proHtml.includes('2027-01-24'), 'pro_active must show next refresh date');
    ok(proHtml.includes('data-quota-link="manage"'), 'pro_active must expose Manage Subscription');
    ok(!/\$0\.\d{2}|\$1\.\d{2}/.test(proHtml), 'pro_active must never expose raw USD cost');

    const capHtml = renderComponentToHtml('src/shared/grant-view.jsx', 'GrantCard', {
      t,
      hostedOnly: true,
      showTopup: true,
      flavor: 'global',
      card: { title: '翻译用量', progress: { left: 0, limit: 1.8, spent: 1.8 } },
      balance: { limitUsd: 1.8, spentUsd: 1.8, planTier: 'pro_monthly', subscriptionStatus: 'active', at: Date.now() },
    });
    ok(capHtml.includes('data-pool-state="pro_cap_reached"'), 'cap state must be marked pro_cap_reached');
    ok(capHtml.includes('查看离线模式或加量'), 'cap state must offer Offline mode or Boost entry');
    ok(!/\$1\.80/.test(capHtml), 'cap state must never expose raw USD cap');
  });

  test('formatMonthlyEquiv computes localized monthly price from StoreKit displayPrice (BEL-524 Stage-B polish)', () => {
    const IapClient = loadIapClient();
    eq(IapClient.formatMonthlyEquiv('¥198.00', '$2.50'), '¥16.50');
    eq(IapClient.formatMonthlyEquiv('US$29.99', '$2.50'), 'US$2.50');
    eq(IapClient.formatMonthlyEquiv('¥128.00', '¥10.7'), '¥10.67');
    eq(IapClient.formatMonthlyEquiv('¥128', '¥10.7'), '¥10.7');
    eq(IapClient.formatMonthlyEquiv('€34,99', '$2.50'), '€2,92');
    eq(IapClient.formatMonthlyEquiv('', '$2.50'), '$2.50');

    // Verify rendered yearly card uses ¥16.50/月 when StoreKit returns ¥198.00 (no $2.50 mismatch)
    const t = (_k, fb) => fb;
    const html = renderComponentToHtml('src/app/iap-sheet.jsx', 'default', {
      open: true,
      mode: 'paywall',
      flavor: 'global',
      prices: {
        'com.belliedmonkeytranslator.pro.yearly': '¥198.00',
        'com.belliedmonkeytranslator.pro.monthly': '¥38.00',
      },
      t,
    });
    ok(html.includes('折合 ¥16.50/月'), 'non-USD storefront must compute localized monthly equivalent');
    ok(!html.includes('$2.50'), 'non-USD storefront must not leak hardcoded USD monthly equivalent');

    const ef = loadSrc('src/shared/engine-fields.js', 'engineFields').engineFields;
    const pctRes = ef.engineSummaryStatus({}, { grantActive: true, grantLeftUsd: 0.18, grantPct: 89 });
    eq(pctRes.text, '免费额度 · 剩 89%');
    ok(!/\$0\.\d{2}/.test(pctRes.text), 'hosted row badge must not leak raw $0.18');
  });
});
