// test/asc-billing-gate.test.js — App Store 提审首次 IAP/订阅漏挂门禁单测（BEL-519 / BEL-522）。
'use strict';

const { describe, test, ok, eq, deepEq, match } = require('./harness');
const {
  collectPendingBillingItems,
  planBillingGate,
  targetKey,
  fetchAppBillingState,
} = require('../scripts/lib/asc-billing-gate.js');

function makeIntlBillingFixture() {
  return {
    iaps: [
      { id: '6850622427', productId: 'com.belliedmonkeytranslator.credit.99', state: 'READY_TO_SUBMIT' },
      { id: '6850622380', productId: 'com.belliedmonkeytranslator.credit.499', state: 'READY_TO_SUBMIT' },
    ],
    subscriptions: [
      { id: '6851551902', productId: 'com.belliedmonkeytranslator.pro.monthly', state: 'READY_TO_SUBMIT', groupId: '22750101' },
      { id: '6851551272', productId: 'com.belliedmonkeytranslator.pro.yearly', state: 'READY_TO_SUBMIT', groupId: '22750101' },
    ],
    subscriptionGroups: [
      { id: '22750101', referenceName: 'BelliedMonkey Pro' },
    ],
    versionsByKey: new Map([
      ['iap:6850622427', [{ id: 'v-c99', version: 1, state: 'DEVELOPER_REJECTED' }]],
      ['iap:6850622380', [{ id: 'v-c499', version: 1, state: 'DEVELOPER_REJECTED' }]],
      ['sub:6851551902', [{ id: 'v-pm', version: 1, state: 'PREPARE_FOR_SUBMISSION' }]],
      ['sub:6851551272', [{ id: 'v-py', version: 1, state: 'PREPARE_FOR_SUBMISSION' }]],
      ['group:22750101', [{ id: 'v-grp', version: 1, state: 'PREPARE_FOR_SUBMISSION' }]],
    ]),
  };
}

describe('scripts/lib/asc-billing-gate', () => {
  test('0 个 READY_TO_SUBMIT SKU 时直接放行（不误拦已过审或在审项）', () => {
    const billingByAppId = new Map([
      ['app-intl', {
        iaps: [{ id: '1', productId: 'credit.99', state: 'APPROVED' }],
        subscriptions: [{ id: '2', productId: 'pro.monthly', state: 'WAITING_FOR_REVIEW', groupId: 'g1' }],
        subscriptionGroups: [{ id: 'g1', referenceName: 'Pro' }],
        versionsByKey: new Map(),
      }],
    ]);
    const targets = [{ appId: 'app-intl', appName: 'Intl', platform: 'IOS', versionId: 'ver-1', label: 'Intl [IOS]' }];
    const res = planBillingGate({ targets, billingByAppId });
    eq(res.attachmentsByTargetKey.size, 0);
    eq(res.warnings.length, 0);
  });

  test('复现 2026-12-26 故障：存在 READY_TO_SUBMIT SKU 且未加 --attach-pending-iaps 时默认硬拦', () => {
    const billingByAppId = new Map([['6787190032', makeIntlBillingFixture()]]);
    const targets = [
      { appId: '6787190032', appName: 'BelliedMonkey Translator', platform: 'IOS', versionId: 'ver-ios', label: 'Intl [IOS] 1.26.0' },
      { appId: '6787190032', appName: 'BelliedMonkey Translator', platform: 'MAC_OS', versionId: 'ver-mac', label: 'Intl [MAC_OS] 1.26.0' },
    ];
    let err = null;
    try {
      planBillingGate({ targets, billingByAppId });
    } catch (e) {
      err = e;
    }
    ok(err, 'expected hard block error');
    match(err.message, /READY_TO_SUBMIT/);
    match(err.message, /credit\.99/);
    match(err.message, /pro\.yearly/);
    match(err.message, /--attach-pending-iaps/);
  });

  test('--attach-pending-iaps 在同 app 双端（IOS + MAC_OS）提审时只挂载到 IOS，绝不重复挂载到 MAC_OS', () => {
    const billingByAppId = new Map([['6787190032', makeIntlBillingFixture()]]);
    const tMac = { appId: '6787190032', appName: 'Intl', platform: 'MAC_OS', versionId: 'ver-mac', label: 'Intl [MAC_OS] 1.26.0' };
    const tIos = { appId: '6787190032', appName: 'Intl', platform: 'IOS', versionId: 'ver-ios', label: 'Intl [IOS] 1.26.0' };
    // 故意把 MAC_OS 放前面，验证仍优先挂载到 IOS
    const res = planBillingGate({ targets: [tMac, tIos], billingByAppId, attachPendingIaps: true });
    eq(res.attachmentsByTargetKey.has(targetKey(tMac)), false);
    eq(res.attachmentsByTargetKey.has(targetKey(tIos)), true);
    const items = res.attachmentsByTargetKey.get(targetKey(tIos));
    eq(items.length, 5);
    deepEq(
      items.map((x) => `${x.rel}:${x.id}`),
      [
        'inAppPurchaseVersion:v-c99',
        'inAppPurchaseVersion:v-c499',
        'subscriptionVersion:v-pm',
        'subscriptionVersion:v-py',
        'subscriptionGroupVersion:v-grp',
      ],
    );
  });

  test('--attach-pending-iaps 在单平台（仅 MAC_OS）提审时回落挂载到 MAC_OS', () => {
    const billingByAppId = new Map([['6787190032', makeIntlBillingFixture()]]);
    const tMac = { appId: '6787190032', appName: 'Intl', platform: 'MAC_OS', versionId: 'ver-mac', label: 'Intl [MAC_OS] 1.26.0' };
    const res = planBillingGate({ targets: [tMac], billingByAppId, attachPendingIaps: true });
    eq(res.attachmentsByTargetKey.get(targetKey(tMac)).length, 5);
  });

  test('订阅组已过审（APPROVED）后新增订阅 SKU 时不误报订阅组缺失', () => {
    const res = collectPendingBillingItems({
      iaps: [],
      subscriptions: [{ id: 's2', productId: 'pro.team', state: 'READY_TO_SUBMIT', groupId: 'g1' }],
      subscriptionGroups: [{ id: 'g1', referenceName: 'BelliedMonkey Pro' }],
      versionsByKey: new Map([
        ['sub:s2', [{ id: 'v-s2', version: 1, state: 'PREPARE_FOR_SUBMISSION' }]],
        ['group:g1', [{ id: 'v-g1', version: 1, state: 'APPROVED' }]],
      ]),
    });
    eq(res.unresolved.length, 0);
    deepEq(res.attachments.map((x) => `${x.rel}:${x.id}`), ['subscriptionVersion:v-s2']);
  });

  test('READY_TO_SUBMIT SKU 缺少可提交 version UUID 时 fail-closed 报错', () => {
    const billingByAppId = new Map([
      ['app-1', {
        iaps: [{ id: '999', productId: 'broken.sku', state: 'READY_TO_SUBMIT' }],
        subscriptions: [],
        subscriptionGroups: [],
        versionsByKey: new Map([['iap:999', []]]),
      }],
    ]);
    const targets = [{ appId: 'app-1', appName: 'App1', platform: 'IOS', versionId: 'v1', label: 'App1 [IOS]' }];
    let err = null;
    try {
      planBillingGate({ targets, billingByAppId, attachPendingIaps: true });
    } catch (e) {
      err = e;
    }
    ok(err, 'expected unresolved version error');
    match(err.message, /broken\.sku/);
  });

  test('--allow-unattached-iaps 显式豁免时放行并返回清晰告警', () => {
    const billingByAppId = new Map([['6787190032', makeIntlBillingFixture()]]);
    const targets = [{ appId: '6787190032', appName: 'Intl', platform: 'IOS', versionId: 'v1', label: 'Intl [IOS]' }];
    const res = planBillingGate({ targets, billingByAppId, allowUnattachedIaps: true });
    eq(res.attachmentsByTargetKey.size, 0);
    eq(res.warnings.length, 1);
    match(res.warnings[0], /--allow-unattached-iaps/);
  });

  test('双区隔离（国际 + 中国同批提审）：各区 SKU 仅挂载到各自 app 的提交，绝不串线', () => {
    const cnFixture = {
      iaps: [{ id: '6851552497', productId: 'com.belliedmonkeytranslator.cn.credit.30', state: 'READY_TO_SUBMIT' }],
      subscriptions: [{ id: '6851552544', productId: 'com.belliedmonkeytranslator.cn.pro.monthly', state: 'READY_TO_SUBMIT', groupId: '22750031' }],
      subscriptionGroups: [{ id: '22750031', referenceName: 'BelliedMonkey Pro CN' }],
      versionsByKey: new Map([
        ['iap:6851552497', [{ id: 'v-cn30', version: 1, state: 'PREPARE_FOR_SUBMISSION' }]],
        ['sub:6851552544', [{ id: 'v-cnm', version: 1, state: 'PREPARE_FOR_SUBMISSION' }]],
        ['group:22750031', [{ id: 'v-cng', version: 1, state: 'PREPARE_FOR_SUBMISSION' }]],
      ]),
    };
    const billingByAppId = new Map([
      ['6787190032', makeIntlBillingFixture()],
      ['6789718038', cnFixture],
    ]);
    const tIntl = { appId: '6787190032', appName: 'Intl', platform: 'IOS', versionId: 'vi', label: 'Intl [IOS]' };
    const tCn = { appId: '6789718038', appName: 'CN', platform: 'IOS', versionId: 'vc', label: 'CN [IOS]' };
    const res = planBillingGate({ targets: [tIntl, tCn], billingByAppId, attachPendingIaps: true });
    eq(res.attachmentsByTargetKey.get(targetKey(tIntl)).length, 5);
    eq(res.attachmentsByTargetKey.get(targetKey(tCn)).length, 3);
    ok(res.attachmentsByTargetKey.get(targetKey(tCn)).every((x) => !x.label.includes('credit.99')));
  });

  test('fetchAppBillingState 仅对 READY_TO_SUBMIT SKU 追查 /versions，常态提审零额外版本请求', async () => {
    const calls = [];
    const fakeApi = async (method, url) => {
      calls.push(`${method} ${url}`);
      if (url.includes('/inAppPurchasesV2')) {
        return {
          data: [
            { id: '10', attributes: { productId: 'approved.iap', state: 'APPROVED' } },
            { id: '11', attributes: { productId: 'pending.iap', state: 'READY_TO_SUBMIT' } },
          ],
        };
      }
      if (url.includes('/subscriptionGroups?')) {
        return {
          data: [{ id: 'g1', attributes: { referenceName: 'Pro' }, relationships: { subscriptions: { data: [{ id: '20' }] } } }],
          included: [{ type: 'subscriptions', id: '20', attributes: { productId: 'approved.sub', state: 'APPROVED' } }],
        };
      }
      if (url.endsWith('/inAppPurchases/11/versions')) {
        return { data: [{ id: 'v11', attributes: { version: 1, state: 'PREPARE_FOR_SUBMISSION' } }] };
      }
      throw new Error('unexpected url: ' + url);
    };
    const state = await fetchAppBillingState(fakeApi, 'app-x');
    eq(calls.length, 3);
    ok(calls[2].endsWith('/v2/inAppPurchases/11/versions'));
    const collected = collectPendingBillingItems(state);
    deepEq(collected.attachments.map((x) => x.id), ['v11']);
  });
});
