// test/iap-client.test.js — BEL-499 StoreKit 2 IAP client, channel gating, finish invariant & Swift bridge parity.
const fs = require('fs');
const path = require('path');
const { describe, test, ok, eq, deepEq, loadSrc } = require('./harness');

const ROOT = path.join(__dirname, '..');

function loadIapClient(globals = {}) {
  const mod = loadSrc('src/app/iap-client.js', 'iapClient', globals);
  return mod.iapClient && mod.iapClient.default ? mod.iapClient.default : mod.iapClient;
}

describe('BEL-499 — StoreKit 2 IAP channel gating & finish-after-200 invariant', () => {
  test('isAppStoreIapChannel is true ONLY for international App Store (iOS + MAS macOS)', () => {
    const Iap = loadIapClient();
    eq(Iap.isAppStoreIapChannel({ host: 'app', flavor: 'global', direct: false }), true, 'intl iOS/MAS');
    eq(Iap.isAppStoreIapChannel({ host: 'app', flavor: 'global', direct: true }), false, 'direct Mac DMG must be false');
    eq(Iap.isAppStoreIapChannel({ host: 'app', flavor: 'china', direct: false }), false, 'china flavor must be false');
    eq(Iap.isAppStoreIapChannel({ host: 'ext', flavor: 'global', direct: false }), false, 'browser extension must be false');
  });

  test('purchase posts finish ONLY after bt-iap-verify returns HTTP 200 ok:true (never finishes on 500/network)', async () => {
    const Iap = loadIapClient();
    const posted = [];
    const credited = [];
    let verifyStatus = 500;
    let verifyBody = { error: 'server' };

    const g = {};
    const ctrl = Iap.createIapController({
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
    const p1 = ctrl.purchase('com.belliedmonkeytranslator.credit.99', '22222222-2222-4222-8222-222222222222');
    eq(ctrl.isBusy(), true);
    eq(posted[0].action, 'purchase');
    eq(posted[0].appAccountToken, '22222222-2222-4222-8222-222222222222');

    // Concurrent second click while busy is rejected immediately without second postMessage
    const dup = await ctrl.purchase('com.belliedmonkeytranslator.credit.499', '22222222-2222-4222-8222-222222222222');
    eq(dup.ok, false);
    eq(dup.code, 'busy');
    eq(posted.length, 1);

    g.__mtIapEvent({ type: 'purchased', productId: 'com.belliedmonkeytranslator.credit.99', transactionId: 'tx-500', jws: 'a.b.c' });
    const r1 = await p1;
    eq(r1.ok, false);
    eq(ctrl.isBusy(), false);
    eq(posted.filter((m) => m.action === 'finish').length, 0, 'MUST NOT finish StoreKit tx when server returns 500');
    eq(credited.length, 0);

    // 2. Server 200 -> finishes transaction once & calls onCredited
    verifyStatus = 200;
    verifyBody = { ok: true, applied: true, idempotent: false, product_id: 'com.belliedmonkeytranslator.credit.99', credit_usd: 0.35, limit_usd: 0.55, spent_usd: 0 };
    const p2 = ctrl.purchase('com.belliedmonkeytranslator.credit.99', '22222222-2222-4222-8222-222222222222');
    g.__mtIapEvent({ type: 'purchased', productId: 'com.belliedmonkeytranslator.credit.99', transactionId: 'tx-200', jws: 'a.b.c' });
    const r2 = await p2;
    eq(r2.ok, true);
    eq(r2.limitUsd, 0.55);
    const finishes = posted.filter((m) => m.action === 'finish');
    eq(finishes.length, 1);
    eq(finishes[0].transactionId, 'tx-200');
    eq(credited.length, 1);

    // 3. Cancelled purchase resets busy cleanly without finish
    const p3 = ctrl.purchase('com.belliedmonkeytranslator.credit.499', '22222222-2222-4222-8222-222222222222');
    g.__mtIapEvent({ type: 'cancelled', productId: 'com.belliedmonkeytranslator.credit.499' });
    const r3 = await p3;
    eq(r3.ok, false);
    eq(r3.cancelled, true);
    eq(ctrl.isBusy(), false);
    eq(posted.filter((m) => m.action === 'finish').length, 1);

    ctrl.uninstall();
  });

  test('Swift bridge enforces #if !CHINA, direct-channel exclusion, and never calls finish() inside purchase/updates', () => {
    const swift = fs.readFileSync(path.join(ROOT, 'app', 'native', 'iap-bridge.swift'), 'utf8');
    ok(swift.includes('#if !CHINA'), 'iap-bridge.swift must be compiled out of China builds');
    ok(swift.includes('MTDistributionChannel'), 'iap-bridge.swift must guard against direct DMG builds');
    ok(swift.includes('StoreKit.Transaction.updates'), 'must listen to Transaction.updates to prevent lost purchases');
    ok(swift.includes('StoreKit.Transaction.unfinished'), 'must support sync_unfinished recovery');
    const finishCalls = swift.match(/\.finish\(\)/g) || [];
    eq(finishCalls.length, 2, 'tx.finish() may appear only inside finishTransaction (cached + unfinished lookup)');
    const handleBlock = swift.slice(swift.indexOf('func handleVerificationResult'), swift.indexOf('func finishTransaction'));
    ok(!handleBlock.includes('.finish()'), 'handleVerificationResult must NEVER call .finish() before server 200');
  });

  test('quick-setup-view hides third-party keyUrl links when hideKeyLinks is true', () => {
    const qsSrc = fs.readFileSync(path.join(ROOT, 'src', 'shared', 'quick-setup-view.jsx'), 'utf8');
    ok(/opts\.hideKeyLinks/.test(qsSrc), 'quick-setup-view.jsx must respect opts.hideKeyLinks');
    const settingsSrc = fs.readFileSync(path.join(ROOT, 'src', 'app', 'settings-view.jsx'), 'utf8');
    ok(/hideKeyLinks:.*IapClient\.isAppStoreIapChannel/.test(settingsSrc), 'settings-view.jsx must pass hideKeyLinks on App Store channels');
  });

  test('SKU IDs match domain design §8.10.3 ($0.99 / $4.99 consumable packs)', () => {
    const Iap = loadIapClient();
    deepEq(
      Iap.IAP_PRODUCTS.map((p) => [p.id, p.creditUsd]),
      [
        ['com.belliedmonkeytranslator.credit.99', 0.35],
        ['com.belliedmonkeytranslator.credit.499', 1.8],
      ],
    );
  });
});
