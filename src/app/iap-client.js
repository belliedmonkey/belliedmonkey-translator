// src/app/iap-client.js — Apple StoreKit 2 consumable IAP controller (BEL-499).
//
// Pure-JS boundary that coordinates the native `mtIap` bridge (`app/native/iap-bridge.swift`)
// and the server-side verifier (`bt-iap-verify`).
// Invariant: `finish` is posted to StoreKit ONLY after `bt-iap-verify` returns HTTP 200 with `ok: true`.

import Registry from '../lib/registry.js';

export const IAP_PRODUCTS = [
  {
    id: 'com.belliedmonkeytranslator.credit.99',
    defaultPrice: '$0.99',
    creditUsd: 0.35,
    titleKey: 'iap_pack_99_title',
    capacityKey: 'iap_pack_99_capacity',
    subKey: 'iap_pack_once_note',
  },
  {
    id: 'com.belliedmonkeytranslator.credit.499',
    defaultPrice: '$4.99',
    creditUsd: 1.80,
    titleKey: 'iap_pack_499_title',
    capacityKey: 'iap_pack_499_capacity',
    subKey: 'iap_pack_499_note',
  },
];

export function isAppStoreIapChannel(opts) {
  const o = opts || {};
  const g = typeof globalThis !== 'undefined' ? globalThis : null;
  const host = o.host != null ? o.host : Registry.host();
  const flavor = o.flavor != null ? o.flavor : Registry.flavor();
  const direct = o.direct != null
    ? !!o.direct
    : !!(g && g.__mtDistributionChannel === 'direct');
  return host === 'app' && flavor === 'global' && !direct;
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
    return { ok: false, status: res.status, code };
  }

  return {
    ok: true,
    applied: !!body.applied,
    idempotent: !!body.idempotent,
    productId: String(body.product_id || ''),
    creditUsd: Number(body.credit_usd || 0),
    limitUsd: Number(body.limit_usd || 0),
    spentUsd: Number(body.spent_usd || 0),
    token: body.token ? String(body.token) : '',
  };
}

export function createIapController(deps) {
  const d = deps || {};
  const g = d.global || (typeof globalThis !== 'undefined' ? globalThis : {});
  const post = d.postMessage || ((msg) => {
    if (hasNativeIapBridge(g)) g.webkit.messageHandlers.mtIap.postMessage(msg);
  });

  let busy = false;
  let pendingPurchase = null;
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
      const token = await getAuthToken();
      const bk = d.backend || Registry.backend() || {};
      const res = await verifyIapJws({
        jws,
        authToken: token,
        verifyUrl: resolveVerifyUrl(d),
        anonKey: bk.anonKey || '',
        fetchFn: d.fetch,
      });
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

  function handleNativeEvent(ev) {
    if (!ev || typeof ev !== 'object') return;
    if (ev.type === 'products' && Array.isArray(ev.products)) {
      for (const p of ev.products) {
        if (p && p.id) productMeta.set(p.id, p);
      }
      if (pendingProducts) {
        const resolve = pendingProducts.resolve;
        pendingProducts = null;
        resolve(Array.from(productMeta.values()));
      }
      if (typeof d.onProducts === 'function') d.onProducts(Array.from(productMeta.values()));
      return;
    }
    if (ev.type === 'products_error') {
      if (pendingProducts) {
        const resolve = pendingProducts.resolve;
        pendingProducts = null;
        resolve([]);
      }
      return;
    }
    if (ev.type === 'purchased') {
      const cur = pendingPurchase;
      verifyAndFinish(ev).then((res) => {
        if (cur && pendingPurchase === cur) {
          pendingPurchase = null;
          busy = false;
          cur.resolve(res);
        }
      });
      return;
    }
    if (ev.type === 'cancelled' || ev.type === 'pending' || ev.type === 'error') {
      if (pendingPurchase) {
        const cur = pendingPurchase;
        pendingPurchase = null;
        busy = false;
        cur.resolve({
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

  function loadProducts() {
    if (!hasNativeIapBridge(g) && !d.postMessage) return Promise.resolve([]);
    return new Promise((resolve) => {
      pendingProducts = { resolve };
      post({ action: 'products', ids: IAP_PRODUCTS.map((p) => p.id) });
      setTimeout(() => {
        if (pendingProducts && pendingProducts.resolve === resolve) {
          pendingProducts = null;
          resolve(Array.from(productMeta.values()));
        }
      }, d.productsTimeoutMs || 8000);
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
      pendingPurchase = { resolve, productId };
      post({
        action: 'purchase',
        productId,
        appAccountToken: userId ? String(userId) : '',
      });
    });
  }

  return {
    install,
    uninstall,
    loadProducts,
    syncUnfinished,
    purchase,
    handleNativeEvent,
    isBusy: () => busy,
    priceOf: (id) => {
      const m = productMeta.get(id);
      if (m && m.displayPrice) return m.displayPrice;
      const def = IAP_PRODUCTS.find((p) => p.id === id);
      return def ? def.defaultPrice : '';
    },
  };
}

export default {
  IAP_PRODUCTS,
  isAppStoreIapChannel,
  hasNativeIapBridge,
  resolveVerifyUrl,
  verifyIapJws,
  createIapController,
};
