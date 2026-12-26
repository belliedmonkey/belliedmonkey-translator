// src/app/iap-client.js — Apple StoreKit 2 subscription + boost IAP controller (BEL-499 / BEL-524).
//
// Pure-JS boundary coordinating the native `mtIap` bridge (`app/native/iap-bridge.swift`)
// and the server-side verifier (`bt-iap-verify`).
// Invariants:
//   1. `finish` is posted to StoreKit ONLY after `bt-iap-verify` returns HTTP 200 with `ok: true`.
//   2. Primary paywall offers ONLY Auto-Renewable Subscriptions (Yearly default + Monthly).
//   3. One-time Boost Pack is over-cap fallback ONLY (hidden on primary paywall).

import Registry from '../lib/registry.js';

export const MANAGE_SUBSCRIPTIONS_URL = 'https://apps.apple.com/account/subscriptions';

export const IAP_SUBSCRIPTION_PRODUCTS = {
  global: [
    {
      id: 'com.belliedmonkeytranslator.pro.yearly',
      flavor: 'global',
      kind: 'subscription',
      period: 'yearly',
      defaultPrice: '$29.99',
      perMonthEquiv: '$2.50',
      savingsPct: 50,
      monthlyLimitUsd: 1.10,
      annualLimitUsd: 10.50,
      recommended: true,
      titleKey: 'iap_sub_yearly_title',
      periodKey: 'iap_sub_period_year',
      badgeKey: 'iap_sub_save_pct',
      subKey: 'iap_sub_yearly_equiv',
    },
    {
      id: 'com.belliedmonkeytranslator.pro.monthly',
      flavor: 'global',
      kind: 'subscription',
      period: 'monthly',
      defaultPrice: '$4.99',
      savingsPct: 0,
      monthlyLimitUsd: 1.80,
      recommended: false,
      titleKey: 'iap_sub_monthly_title',
      periodKey: 'iap_sub_period_month',
      subKey: 'iap_sub_monthly_note',
    },
  ],
  china: [
    {
      id: 'com.belliedmonkeytranslator.cn.pro.yearly',
      flavor: 'china',
      kind: 'subscription',
      period: 'yearly',
      defaultPrice: '¥128',
      perMonthEquiv: '¥10.7',
      savingsPct: 41,
      monthlyLimitCny: 3.80,
      annualLimitCny: 45.60,
      recommended: true,
      titleKey: 'iap_sub_yearly_title',
      periodKey: 'iap_sub_period_year',
      badgeKey: 'iap_sub_save_pct',
      subKey: 'iap_sub_yearly_equiv',
    },
    {
      id: 'com.belliedmonkeytranslator.cn.pro.monthly',
      flavor: 'china',
      kind: 'subscription',
      period: 'monthly',
      defaultPrice: '¥18',
      savingsPct: 0,
      monthlyLimitCny: 6.30,
      recommended: false,
      titleKey: 'iap_sub_monthly_title',
      periodKey: 'iap_sub_period_month',
      subKey: 'iap_sub_monthly_note',
    },
  ],
};

// Over-cap fallback packs ONLY — never surfaced on the primary subscription paywall.
export const IAP_BOOST_PRODUCTS = {
  global: [
    {
      id: 'com.belliedmonkeytranslator.credit.499',
      flavor: 'global',
      kind: 'consumable',
      defaultPrice: '$4.99',
      creditUsd: 1.80,
      titleKey: 'iap_boost_title',
      capacityKey: 'iap_boost_capacity',
      subKey: 'iap_boost_once_note',
    },
  ],
  china: [
    {
      id: 'com.belliedmonkeytranslator.cn.credit.30',
      flavor: 'china',
      kind: 'consumable',
      defaultPrice: '¥30',
      creditCny: 10.50,
      creditUsd: 1.80,
      titleKey: 'iap_boost_title',
      capacityKey: 'iap_boost_capacity',
      subKey: 'iap_boost_once_note',
    },
  ],
};

export function subscriptionProductsFor(flavor) {
  return flavor === 'china' ? IAP_SUBSCRIPTION_PRODUCTS.china : IAP_SUBSCRIPTION_PRODUCTS.global;
}

export function boostProductsFor(flavor) {
  return flavor === 'china' ? IAP_BOOST_PRODUCTS.china : IAP_BOOST_PRODUCTS.global;
}

export function allProductsFor(flavor) {
  return subscriptionProductsFor(flavor).concat(boostProductsFor(flavor));
}

export function isBoostProductId(productId) {
  const id = String(productId || '');
  return IAP_BOOST_PRODUCTS.global.some((p) => p.id === id)
    || IAP_BOOST_PRODUCTS.china.some((p) => p.id === id);
}

// Compute localized monthly equivalent from StoreKit 2's live `displayPrice`
// (e.g., "¥198.00" -> "¥16.50", "US$29.99" -> "US$2.50", "€34,99" -> "€2,92"),
// preventing cross-currency mismatches on non-USD storefronts.
export function formatMonthlyEquiv(displayPrice, fallback = '') {
  const raw = String(displayPrice || '').trim();
  if (!raw) return fallback;
  const m = raw.match(/^([^\d]*?)(\d[\d,\s\u00a0.]*)([^\d]*)$/);
  if (!m) return fallback;
  const prefix = m[1];
  const numStr = m[2].replace(/[\s\u00a0]/g, '');
  const suffix = m[3];
  const lastComma = numStr.lastIndexOf(',');
  const lastDot = numStr.lastIndexOf('.');
  let useCommaDec = false;
  let normalized = numStr;
  if (lastComma > lastDot && numStr.length - lastComma - 1 <= 2) {
    useCommaDec = true;
    normalized = numStr.replace(/\./g, '').replace(',', '.');
  } else {
    normalized = numStr.replace(/,/g, '');
  }
  const amount = Number(normalized);
  if (!Number.isFinite(amount) || amount <= 0) return fallback;
  const monthly = amount / 12;
  const hasDecimals = useCommaDec ? lastComma >= 0 : lastDot >= 0;
  const digits = hasDecimals || monthly < 10 ? 2 : 1;
  let formatted = monthly.toFixed(digits);
  if (useCommaDec) formatted = formatted.replace('.', ',');
  return `${prefix}${formatted}${suffix}`;
}

// Backwards-compatible default product catalog export.
export const IAP_PRODUCTS = allProductsFor('global');

export function isAppStoreIapChannel(opts) {
  const o = opts || {};
  const g = typeof globalThis !== 'undefined' ? globalThis : null;
  const host = o.host != null ? o.host : Registry.host();
  const flavor = o.flavor != null ? o.flavor : Registry.flavor();
  const direct = o.direct != null
    ? !!o.direct
    : !!(g && g.__mtDistributionChannel === 'direct');
  const hostedOnly = o.hostedOnly != null ? !!o.hostedOnly : Registry.hostedOnly();
  if (host !== 'app' || direct) return false;
  if (flavor === 'global') return true;
  if (flavor === 'china') return hostedOnly;
  return false;
}

export function hasNativeIapBridge(gObj) {
  const g = gObj || (typeof globalThis !== 'undefined' ? globalThis : null);
  return !!(g && g.webkit && g.webkit.messageHandlers && g.webkit.messageHandlers.mtIap
    && typeof g.webkit.messageHandlers.mtIap.postMessage === 'function');
}

export function resolveVerifyUrl(deps) {
  const d = deps || {};
  if (d.verifyUrl) return String(d.verifyUrl);
  const gr = Registry.grant();
  if (gr && gr.iapVerifyUrl) return String(gr.iapVerifyUrl);
  const bk = d.backend || Registry.backend();
  if (bk && bk.url) return String(bk.url).replace(/\/+$/, '') + '/functions/v1/bt-iap-verify';
  return '';
}

export async function verifyIapJws({ jws, authToken, verifyUrl, anonKey, fetchFn }) {
  if (!jws) return { ok: false, code: 'missing_jws' };
  if (!authToken) return { ok: false, code: 'session' };
  if (!verifyUrl) return { ok: false, code: 'iap_misconfigured' };
  const f = fetchFn || (typeof fetch === 'function' ? fetch : null);
  if (!f) return { ok: false, code: 'no_fetch' };

  let res;
  try {
    res = await f(verifyUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + authToken,
        ...(anonKey ? { apikey: anonKey } : {}),
      },
      body: JSON.stringify({ jws }),
    });
  } catch (_) {
    return { ok: false, code: 'network' };
  }

  const body = await res.json().catch(() => ({}));
  if (!res.ok || !body || body.ok !== true) {
    const code = (body && body.error) || (res.status === 401 ? 'session' : 'server');
    return { ok: false, status: res.status, httpStatus: res.status, code };
  }

  const out = {
    ok: true,
    applied: !!body.applied,
    idempotent: !!body.idempotent,
    productId: String(body.product_id || ''),
    creditUsd: Number(body.credit_usd || 0),
    limitUsd: Number(body.limit_usd || 0),
    spentUsd: Number(body.spent_usd || 0),
    token: body.token ? String(body.token) : '',
  };
  if (body.topup_remaining_usd != null) out.topupRemainingUsd = Number(body.topup_remaining_usd);
  if (body.plan_tier) out.planTier = String(body.plan_tier);
  if (body.subscription_status) out.subscriptionStatus = String(body.subscription_status);
  if (body.period_end) out.periodEnd = String(body.period_end);
  return out;
}

export function createIapController(deps) {
  const d = deps || {};
  const g = d.global || (typeof globalThis !== 'undefined' ? globalThis : {});
  const flavor = (d.flavor || Registry.flavor() || 'global') === 'china' ? 'china' : 'global';
  const post = d.postMessage || ((msg) => {
    if (hasNativeIapBridge(g)) g.webkit.messageHandlers.mtIap.postMessage(msg);
  });

  let busy = false;
  let pendingPurchase = null;
  let pendingRestore = null;
  let pendingManage = null;
  let pendingProducts = null;
  const inflightTx = new Set();
  const productMeta = new Map();

  function getAuthToken() {
    if (typeof d.getAuthToken === 'function') return d.getAuthToken();
    if (typeof LearnAuth !== 'undefined' && LearnAuth && typeof LearnAuth.token === 'function') {
      return LearnAuth.token();
    }
    return Promise.resolve('');
  }

  async function verifyAndFinish(ev) {
    const txId = String((ev && ev.transactionId) || '');
    const jws = String((ev && ev.jws) || '');
    if (!txId || !jws) return { ok: false, code: 'missing_jws' };
    if (inflightTx.has(txId)) return { ok: false, code: 'inflight' };
    inflightTx.add(txId);
    try {
      const startedAt = Date.now();
      const token = await getAuthToken();
      const bk = d.backend || Registry.backend() || {};
      const res = await verifyIapJws({
        jws,
        authToken: token,
        verifyUrl: resolveVerifyUrl(d),
        anonKey: bk.anonKey || '',
        fetchFn: d.fetch,
      });
      res.verifyMs = Math.max(0, Date.now() - startedAt);
      if (!res.ok) return res;
      // Strict invariant: finish StoreKit transaction ONLY after server confirms HTTP 200.
      post({ action: 'finish', transactionId: txId });
      if (typeof d.onCredited === 'function') {
        try { await d.onCredited(res, ev); } catch (_) {}
      }
      return res;
    } finally {
      inflightTx.delete(txId);
    }
  }

  function settlePurchase(cur, payload) {
    if (!cur || pendingPurchase !== cur) return;
    if (cur.timer) clearTimeout(cur.timer);
    pendingPurchase = null;
    busy = false;
    cur.resolve(payload);
  }

  function settleRestore(cur, payload) {
    if (!cur || pendingRestore !== cur) return;
    if (cur.timer) clearTimeout(cur.timer);
    pendingRestore = null;
    busy = false;
    cur.resolve(payload);
  }

  function settleManage(cur, payload) {
    if (!cur || pendingManage !== cur) return;
    if (cur.timer) clearTimeout(cur.timer);
    pendingManage = null;
    cur.resolve(payload);
  }

  function handleNativeEvent(ev) {
    if (!ev || typeof ev !== 'object') return;
    if (ev.type === 'products' && Array.isArray(ev.products)) {
      for (const p of ev.products) {
        if (p && p.id) productMeta.set(p.id, p);
      }
      const list = Array.from(productMeta.values());
      if (pendingProducts) {
        const resolve = pendingProducts.resolve;
        if (pendingProducts.timer) clearTimeout(pendingProducts.timer);
        pendingProducts = null;
        resolve({
          ok: true,
          status: list.length > 0 ? 'ok' : 'empty',
          count: list.length,
          products: list,
          error: '',
        });
      }
      if (typeof d.onProducts === 'function') d.onProducts(list);
      return;
    }
    if (ev.type === 'products_error') {
      if (pendingProducts) {
        const resolve = pendingProducts.resolve;
        if (pendingProducts.timer) clearTimeout(pendingProducts.timer);
        pendingProducts = null;
        resolve({
          ok: false,
          status: 'error',
          count: 0,
          products: [],
          error: String(ev.code || 'products_error'),
        });
      }
      return;
    }
    if (ev.type === 'purchased') {
      if (pendingRestore && ev.isRestore) {
        const curRestore = pendingRestore;
        const p = verifyAndFinish(ev);
        curRestore.promises.push(p);
        return;
      }
      const cur = pendingPurchase;
      verifyAndFinish(ev).then((res) => {
        if (cur) {
          settlePurchase(cur, res);
        } else if (res && !res.ok && res.code !== 'inflight' && !ev.isRestore && typeof d.onUnfinishedFailed === 'function') {
          try { d.onUnfinishedFailed(res, ev); } catch (_) {}
        }
      });
      return;
    }
    if (ev.type === 'restore_complete') {
      const curRestore = pendingRestore;
      if (!curRestore) return;
      Promise.all(curRestore.promises).then((results) => {
        const okResults = results.filter((r) => r && r.ok);
        const failResult = results.find((r) => !r || !r.ok);
        if (failResult && okResults.length === 0) {
          const failHttp = failResult.httpStatus != null ? failResult.httpStatus : failResult.status;
          settleRestore(curRestore, {
            ok: false,
            code: failResult.code || 'verify_failed',
            ...(failHttp != null ? { status: failHttp, httpStatus: failHttp } : {}),
            restored: 0,
            results,
          });
          return;
        }
        settleRestore(curRestore, {
          ok: true,
          restored: okResults.length,
          empty: okResults.length === 0,
          results,
        });
      });
      return;
    }
    if (ev.type === 'restore_error') {
      if (pendingRestore) {
        settleRestore(pendingRestore, {
          ok: false,
          code: ev.code || 'restore_failed',
          message: ev.message || '',
          restored: 0,
          results: [],
        });
      }
      return;
    }
    if (ev.type === 'manage_complete') {
      if (pendingManage) {
        settleManage(pendingManage, {
          ok: ev.ok !== false,
          code: ev.code || '',
          fallbackUrl: ev.fallbackUrl || '',
        });
      }
      return;
    }
    if (ev.type === 'cancelled' || ev.type === 'pending' || ev.type === 'error') {
      if (pendingRestore && ev.isRestore) {
        settleRestore(pendingRestore, {
          ok: false,
          code: ev.code || ev.type,
          message: ev.message || '',
          restored: 0,
          results: [],
        });
        return;
      }
      if (pendingPurchase) {
        settlePurchase(pendingPurchase, {
          ok: false,
          cancelled: ev.type === 'cancelled',
          pending: ev.type === 'pending',
          code: ev.code || ev.type,
          message: ev.message || '',
        });
      }
    }
  }

  function install() {
    g.__mtIapEvent = handleNativeEvent;
  }

  function uninstall() {
    if (g.__mtIapEvent === handleNativeEvent) delete g.__mtIapEvent;
  }

  function loadProducts(ids) {
    if (!hasNativeIapBridge(g) && !d.postMessage) {
      return Promise.resolve({
        ok: false,
        status: 'error',
        count: 0,
        products: [],
        error: 'bridge_unavailable',
      });
    }
    const list = Array.isArray(ids) && ids.length ? ids : allProductsFor(flavor).map((p) => p.id);
    if (pendingProducts) {
      const prev = pendingProducts;
      if (prev.timer) clearTimeout(prev.timer);
      pendingProducts = null;
      const cached = Array.from(productMeta.values());
      prev.resolve({
        ok: true,
        status: cached.length > 0 ? 'ok' : 'empty',
        count: cached.length,
        products: cached,
        error: '',
      });
    }
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        if (pendingProducts && pendingProducts.resolve === resolve) {
          pendingProducts = null;
          const cached = Array.from(productMeta.values());
          resolve({
            ok: true,
            status: cached.length > 0 ? 'ok' : 'empty',
            count: cached.length,
            products: cached,
            error: cached.length > 0 ? '' : 'timeout',
          });
        }
      }, d.productsTimeoutMs || 8000);
      pendingProducts = { resolve, timer };
      post({ action: 'products', ids: list });
    });
  }

  function syncUnfinished() {
    if (!hasNativeIapBridge(g) && !d.postMessage) return;
    post({ action: 'sync_unfinished' });
  }

  function purchase(productId, userId) {
    if (busy) return Promise.resolve({ ok: false, code: 'busy' });
    if (!hasNativeIapBridge(g) && !d.postMessage) {
      return Promise.resolve({ ok: false, code: 'bridge_unavailable' });
    }
    busy = true;
    return new Promise((resolve) => {
      const cur = { resolve, productId, timer: null };
      if (d.purchaseTimeoutMs > 0) {
        cur.timer = setTimeout(() => {
          settlePurchase(cur, { ok: false, code: 'timeout' });
        }, d.purchaseTimeoutMs);
      }
      pendingPurchase = cur;
      post({
        action: 'purchase',
        productId,
        appAccountToken: userId ? String(userId) : '',
      });
    });
  }

  function restoreSubscriptions() {
    if (busy) return Promise.resolve({ ok: false, code: 'busy', restored: 0, results: [] });
    if (!hasNativeIapBridge(g) && !d.postMessage) {
      return Promise.resolve({ ok: false, code: 'bridge_unavailable', restored: 0, results: [] });
    }
    busy = true;
    return new Promise((resolve) => {
      const cur = { resolve, promises: [], timer: null };
      cur.timer = setTimeout(() => {
        settleRestore(cur, { ok: false, code: 'timeout', restored: 0, results: [] });
      }, d.restoreTimeoutMs || 20000);
      pendingRestore = cur;
      post({ action: 'iap-restore' });
    });
  }

  function manageSubscriptions() {
    if (!hasNativeIapBridge(g) && !d.postMessage) {
      return Promise.resolve({
        ok: false,
        code: 'bridge_unavailable',
        url: MANAGE_SUBSCRIPTIONS_URL,
      });
    }
    return new Promise((resolve) => {
      const cur = { resolve, timer: null };
      cur.timer = setTimeout(() => {
        settleManage(cur, { ok: true, fallbackUrl: MANAGE_SUBSCRIPTIONS_URL });
      }, d.manageTimeoutMs || 3000);
      pendingManage = cur;
      post({ action: 'iap-manage-subscriptions' });
    });
  }

  const catalog = allProductsFor('global').concat(allProductsFor('china'));

  return {
    flavor,
    install,
    uninstall,
    loadProducts,
    syncUnfinished,
    purchase,
    restoreSubscriptions,
    manageSubscriptions,
    handleNativeEvent,
    isBusy: () => busy,
    priceOf: (id) => {
      const m = productMeta.get(id);
      if (m && m.displayPrice) return m.displayPrice;
      const def = catalog.find((p) => p.id === id);
      return def ? def.defaultPrice : '';
    },
  };
}

export function restoreSubscriptions(controller) {
  if (controller && typeof controller.restoreSubscriptions === 'function') {
    return controller.restoreSubscriptions();
  }
  return Promise.resolve({ ok: false, code: 'bridge_unavailable', restored: 0, results: [] });
}

export function manageSubscriptions(controller) {
  if (controller && typeof controller.manageSubscriptions === 'function') {
    return controller.manageSubscriptions();
  }
  return Promise.resolve({
    ok: false,
    code: 'bridge_unavailable',
    url: MANAGE_SUBSCRIPTIONS_URL,
  });
}

export default {
  MANAGE_SUBSCRIPTIONS_URL,
  IAP_SUBSCRIPTION_PRODUCTS,
  IAP_BOOST_PRODUCTS,
  IAP_PRODUCTS,
  subscriptionProductsFor,
  boostProductsFor,
  allProductsFor,
  isBoostProductId,
  formatMonthlyEquiv,
  isAppStoreIapChannel,
  hasNativeIapBridge,
  resolveVerifyUrl,
  verifyIapJws,
  createIapController,
  restoreSubscriptions,
  manageSubscriptions,
};
