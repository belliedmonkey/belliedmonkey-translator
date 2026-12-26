// scripts/lib/asc-billing-gate.js — App Store 提审首次内购/订阅漏挂门禁（BEL-519 / BEL-522）。
//
// 2026-12-26 实测复盘：国际版 1.26.0 与中国版 1.26.0/1.26.1 经 scripts/asc-submit.js 提审后，
// 因为脚本只向 reviewSubmissionItems 挂载 appStoreVersion（items=1），全部 7 个处于
// READY_TO_SUBMIT 的首次 IAP 与自动续费订阅（以及其订阅组）全部脱钩停留在 READY_TO_SUBMIT，
// 导致已上架版本在正式 StoreKit 中无法购买，且 hosted-only 版本存在 2.1(b) 拒审风险。
//
// 本模块把「检测未挂首次 SKU + 按 app 选单平台附带挂载 + 裸提硬拦」收口成纯函数 + 极薄 I/O 壳，
// 让 dry-run、--apply 与单测共享同一套判据。
'use strict';

const ASC_V2 = 'https://api.appstoreconnect.apple.com/v2';

const PENDING_SKU_STATE = 'READY_TO_SUBMIT';
const SUBMITTABLE_VERSION_STATES = new Set([
  'PREPARE_FOR_SUBMISSION',
  'DEVELOPER_REJECTED',
  'REJECTED',
]);

function pickSubmittableVersion(versions) {
  const submittable = (versions || [])
    .filter((v) => v && SUBMITTABLE_VERSION_STATES.has(v.state))
    .sort((a, b) => Number(b.version || 0) - Number(a.version || 0));
  return submittable[0] || null;
}

function hasApprovedVersion(versions) {
  return (versions || []).some((v) => v && v.state === 'APPROVED');
}

/**
 * 纯函数：从单个 app 的 IAP / 订阅 / 订阅组快照中，找出所有处于 READY_TO_SUBMIT
 * 的待提审 SKU 及其需要挂载到 reviewSubmissionItems 的 version 描述符。
 */
function collectPendingBillingItems({ iaps = [], subscriptions = [], subscriptionGroups = [], versionsByKey = new Map() }) {
  const pendingSkus = [];
  const attachments = [];
  const unresolved = [];
  const touchedGroupIds = new Set();

  for (const p of iaps) {
    if (p.state !== PENDING_SKU_STATE) continue;
    pendingSkus.push({ kind: 'IAP', id: p.id, productId: p.productId });
    const ver = pickSubmittableVersion(versionsByKey.get(`iap:${p.id}`));
    if (!ver) {
      unresolved.push(`IAP ${p.productId} (${p.id}) 缺少可提交的 inAppPurchaseVersion`);
      continue;
    }
    attachments.push({
      kind: 'IAP',
      rel: 'inAppPurchaseVersion',
      type: 'inAppPurchaseVersions',
      id: ver.id,
      skuId: p.id,
      label: p.productId,
    });
  }

  for (const s of subscriptions) {
    if (s.state !== PENDING_SKU_STATE) continue;
    pendingSkus.push({ kind: 'SUB', id: s.id, productId: s.productId });
    if (s.groupId) touchedGroupIds.add(s.groupId);
    const ver = pickSubmittableVersion(versionsByKey.get(`sub:${s.id}`));
    if (!ver) {
      unresolved.push(`SUB ${s.productId} (${s.id}) 缺少可提交的 subscriptionVersion`);
      continue;
    }
    attachments.push({
      kind: 'SUB',
      rel: 'subscriptionVersion',
      type: 'subscriptionVersions',
      id: ver.id,
      skuId: s.id,
      label: s.productId,
    });
  }

  const groupById = new Map(subscriptionGroups.map((g) => [g.id, g]));
  for (const groupId of touchedGroupIds) {
    const group = groupById.get(groupId) || { id: groupId, referenceName: groupId };
    const versions = versionsByKey.get(`group:${groupId}`) || [];
    const ver = pickSubmittableVersion(versions);
    if (ver) {
      attachments.push({
        kind: 'SUB_GROUP',
        rel: 'subscriptionGroupVersion',
        type: 'subscriptionGroupVersions',
        id: ver.id,
        skuId: groupId,
        label: group.referenceName || groupId,
      });
    } else if (!hasApprovedVersion(versions)) {
      unresolved.push(`SubGroup ${group.referenceName || groupId} (${groupId}) 既无已过审版本也无可提交的 subscriptionGroupVersion`);
    }
  }

  return { pendingSkus, attachments, unresolved };
}

function targetKey(t) {
  return `${t.appId}|${t.platform}|${t.versionId}`;
}

/**
 * 纯函数：把各 app 的待提审 SKU 门禁应用到待提交目标列表。
 *
 * - 默认（未传 --attach-pending-iaps 也未传 --allow-unattached-iaps）：发现任一
 *   READY_TO_SUBMIT SKU 立刻抛错硬拦，杜绝静默裸提。
 * - 传入 --attach-pending-iaps：每个 app 仅选 1 个平台（同提双端时优先 IOS，因 IAP/订阅
 *   属于 app 级，不可同时挂进两个并行的平台提交）附带全部 SKU 与未过审订阅组。
 * - 传入 --allow-unattached-iaps：显式豁免并输出告警清单。
 */
function planBillingGate({ targets = [], billingByAppId = new Map(), attachPendingIaps = false, allowUnattachedIaps = false }) {
  const byApp = new Map();
  for (const t of targets) {
    if (!byApp.has(t.appId)) byApp.set(t.appId, []);
    byApp.get(t.appId).push(t);
  }

  const attachmentsByTargetKey = new Map();
  const warnings = [];
  const blocked = [];

  for (const [appId, appTargets] of byApp) {
    const raw = billingByAppId.get(appId);
    if (!raw) continue;
    const { pendingSkus, attachments, unresolved } = collectPendingBillingItems(raw);
    if (!pendingSkus.length) continue;

    const appName = appTargets[0].appName || appTargets[0].label || appId;
    const skuSummary = pendingSkus.map((x) => `${x.kind}:${x.productId}(${x.id})`).join(', ');

    if (allowUnattachedIaps) {
      warnings.push(`⚠ --allow-unattached-iaps：跳过 ${appName} 的 ${pendingSkus.length} 个 READY_TO_SUBMIT SKU（${skuSummary}）；正式商店内购在它们随版本过审前不可购买。`);
      continue;
    }

    if (!attachPendingIaps) {
      blocked.push(`${appName} 有 ${pendingSkus.length} 个 READY_TO_SUBMIT 首次内购/订阅未挂载：${skuSummary}`);
      continue;
    }

    if (unresolved.length) {
      throw new Error(`${appName}: 无法自动挂载待提审 SKU：\n`
        + unresolved.map((u) => '      · ' + u).join('\n'));
    }

    const chosen = appTargets.find((t) => t.platform === 'IOS') || appTargets[0];
    attachmentsByTargetKey.set(targetKey(chosen), attachments);
  }

  if (blocked.length) {
    throw new Error(
      '存在未随版本提审的 READY_TO_SUBMIT 首次内购/订阅（裸提会导致正式 StoreKit 不可购买或触发 2.1(b) 拒审）：\n'
      + blocked.map((b) => '      · ' + b).join('\n')
      + '\n  请加 --attach-pending-iaps 自动附带挂载（每款 App 挂到单个平台提交），或确认无需送审时显式加 --allow-unattached-iaps。'
    );
  }

  return { attachmentsByTargetKey, warnings };
}

/**
 * 极薄 I/O 壳：只读拉取单个 app 的 IAP / 订阅 / 订阅组；仅当存在 READY_TO_SUBMIT 时才追查 /versions。
 */
async function fetchAppBillingState(api, appId) {
  const iapRes = await api('GET', `/apps/${appId}/inAppPurchasesV2?limit=50&fields[inAppPurchases]=name,productId,state,inAppPurchaseType`);
  const iaps = (iapRes.data || []).map((p) => ({
    id: p.id,
    productId: p.attributes && p.attributes.productId,
    state: p.attributes && p.attributes.state,
  }));

  const sgRes = await api('GET', `/apps/${appId}/subscriptionGroups?limit=20&include=subscriptions`);
  const subById = new Map((sgRes.included || [])
    .filter((x) => x.type === 'subscriptions')
    .map((x) => [x.id, x]));

  const subscriptionGroups = [];
  const subscriptions = [];
  for (const sg of sgRes.data || []) {
    subscriptionGroups.push({
      id: sg.id,
      referenceName: sg.attributes && sg.attributes.referenceName,
    });
    const relSubs = (sg.relationships && sg.relationships.subscriptions && sg.relationships.subscriptions.data) || [];
    for (const ref of relSubs) {
      const s = subById.get(ref.id);
      if (!s) continue;
      subscriptions.push({
        id: s.id,
        productId: s.attributes && s.attributes.productId,
        state: s.attributes && s.attributes.state,
        groupId: sg.id,
      });
    }
  }

  const versionsByKey = new Map();
  const touchedGroupIds = new Set();

  for (const p of iaps) {
    if (p.state !== PENDING_SKU_STATE) continue;
    const vr = await api('GET', `${ASC_V2}/inAppPurchases/${p.id}/versions`);
    versionsByKey.set(`iap:${p.id}`, (vr.data || []).map((v) => ({
      id: v.id,
      version: v.attributes && v.attributes.version,
      state: v.attributes && v.attributes.state,
    })));
  }

  for (const s of subscriptions) {
    if (s.state !== PENDING_SKU_STATE) continue;
    if (s.groupId) touchedGroupIds.add(s.groupId);
    const vr = await api('GET', `/subscriptions/${s.id}/versions`);
    versionsByKey.set(`sub:${s.id}`, (vr.data || []).map((v) => ({
      id: v.id,
      version: v.attributes && v.attributes.version,
      state: v.attributes && v.attributes.state,
    })));
  }

  for (const groupId of touchedGroupIds) {
    const vr = await api('GET', `/subscriptionGroups/${groupId}/versions`);
    versionsByKey.set(`group:${groupId}`, (vr.data || []).map((v) => ({
      id: v.id,
      version: v.attributes && v.attributes.version,
      state: v.attributes && v.attributes.state,
    })));
  }

  return { iaps, subscriptions, subscriptionGroups, versionsByKey };
}

module.exports = {
  PENDING_SKU_STATE,
  SUBMITTABLE_VERSION_STATES,
  pickSubmittableVersion,
  collectPendingBillingItems,
  planBillingGate,
  targetKey,
  fetchAppBillingState,
};
