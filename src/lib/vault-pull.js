// src/lib/vault-pull.js — Safari Web Extension 只读拉取宿主 App 的 MTVault 快照
// （BEL-440 · docs/learning-design.md §9.9）。
//
// 纪律：
//   · 仅在扩展页（background / popup / onboard / options）调用；内容脚本严禁调用 sendNativeMessage；
//   · 绝不把 apiKey 打进日志、遥测或网页 DOM；
//   · 四条不变量（见 learning-design §9.9）：
//     1. 自动水合仅在 EngineState.needsSetup(cur) === true 时写入，绝不覆盖用户主动配置；
//     2. bmg_ 令牌写入 provider:'grant' + apiKeyOwner:'grant' + engineChosen:true（BEL-266）；
//        BYOK 写入解析后的 provider/baseUrl/model + apiKeyOwner:'' + engineChosen:true；
//     3. 遇到 401 grant_invalid / 403 grant_revoked 时复核原生 vault，若返回 empty:true
//        则清理本地过期 bmg_ 令牌，避免 401 死循环；
//     4. 内置 1 次 350ms 退避重试，兜底 Safari 原生消息冷启动首调失败（2026-08-07 实测 289ms）。

import Registry from './registry.js';

export const RETRY_DELAY_MS = 350;

const REQ_KEYS = [
  'reqTimeoutSec', 'reqRetries', 'reqConcurrency', 'reqBackoffMs', 'reqMaxChars',
  'reqTranslationReasoning', 'reqMaxTokens', 'reqTranslationPrompt', 'reqTemperature',
];

function defaultSendNative(payload) {
  try {
    if (typeof browser !== 'undefined' && browser && browser.runtime
        && typeof browser.runtime.sendNativeMessage === 'function') {
      return Promise.resolve(browser.runtime.sendNativeMessage('application.id', payload));
    }
  } catch (_) {}
  try {
    if (typeof chrome !== 'undefined' && chrome && chrome.runtime
        && typeof chrome.runtime.sendNativeMessage === 'function') {
      return new Promise((resolve, reject) => {
        try {
          chrome.runtime.sendNativeMessage('application.id', payload, (res) => {
            const err = chrome.runtime && chrome.runtime.lastError;
            if (err) reject(new Error(err.message || 'native_err'));
            else resolve(res);
          });
        } catch (e) { reject(e); }
      });
    }
  } catch (_) {}
  return Promise.reject(new Error('native_unavailable'));
}

export function isAvailable(env) {
  const b = (env && env.browser) || (typeof browser !== 'undefined' ? browser : null);
  const c = (env && env.chrome) || (typeof chrome !== 'undefined' ? chrome : null);
  try { if (b && b.runtime && typeof b.runtime.sendNativeMessage === 'function') return true; } catch (_) {}
  try { if (c && c.runtime && typeof c.runtime.sendNativeMessage === 'function') return true; } catch (_) {}
  return false;
}

function wait(ms) {
  if (!(ms > 0)) return Promise.resolve();
  return new Promise((r) => setTimeout(r, ms));
}

export async function pullNative(opts) {
  const o = opts || {};
  const send = o.sendNative || defaultSendNative;
  const delayMs = o.retryDelayMs == null ? RETRY_DELAY_MS : o.retryDelayMs;
  const attempt = async () => {
    const res = await send({ type: 'vault-pull' });
    if (!res || typeof res !== 'object' || res.ok !== true) {
      throw new Error((res && res.code) || 'bad_vault_reply');
    }
    return res;
  };
  try {
    return await attempt();
  } catch (firstErr) {
    if (firstErr && firstErr.message === 'native_unavailable') {
      return { ok: false, code: 'native_unavailable' };
    }
    await wait(delayMs);
    try {
      return await attempt();
    } catch (secondErr) {
      return { ok: false, code: String((secondErr && secondErr.message) || 'native_err') };
    }
  }
}

function defaultProviders() {
  try { return Registry.providers() || []; } catch (_) { return []; }
}

function defaultNeedsSetup(cur, providers, hostedOnly) {
  try {
    if (typeof EngineState !== 'undefined' && EngineState && typeof EngineState.needsSetup === 'function') {
      return EngineState.needsSetup(cur, hostedOnly !== undefined ? { hostedOnly } : undefined);
    }
  } catch (_) {}
  const s = cur || {};
  const k = String(s.apiKey || '').trim();
  if (hostedOnly) return !/^bmg_/i.test(k);
  if (k) return false;
  const list = providers || defaultProviders();
  const p = list.find((x) => x && x.id === s.provider) || list[0] || null;
  if (!p) return false;
  return !(s.engineChosen && !p.needsKey);
}

function tail8(v) {
  const x = String(v == null ? '' : v).trim();
  return x ? x.slice(-8) : '';
}

/**
 * 纯函数：把原生 vault-snapshot 转换成要写入 chrome.storage.local 的 patch。
 * 返回 null 表示不写（已有用户配置且非 force、快照为空、或引擎 id 不在本 flavor 注册表内）。
 */
export function buildPatch(snap, currentSettings, opts) {
  const o = opts || {};
  const cur = currentSettings || {};
  const hostedOnly = o.hostedOnly !== undefined ? !!o.hostedOnly : Registry.hostedOnly();
  const providers = o.providers || defaultProviders();
  const needsSetupFn = o.needsSetup || ((s) => defaultNeedsSetup(s, providers, hostedOnly));

  if (!o.force && !needsSetupFn(cur)) return null;
  if (!snap || snap.ok !== true || snap.empty) return null;

  const ns = (snap.nonSecret && typeof snap.nonSecret === 'object') ? snap.nonSecret : null;
  const sec = (snap.secret && typeof snap.secret === 'object') ? snap.secret : {};
  if (!ns) return null;

  const rawProvider = String(ns.provider || '').trim();
  const apiKey = String(sec.apiKey || '').trim();
  if (!rawProvider) return null;

  const isGrant = /^bmg_/i.test(apiKey);
  if (hostedOnly && !isGrant) return null;
  const targetProvider = isGrant ? 'grant' : rawProvider;
  const entry = providers.find((p) => p && p.id === targetProvider) || null;
  if (!entry) return null;
  // 需 key 引擎却没带 key ⇒ 拒绝写入残缺配置
  if (entry.needsKey && !apiKey) return null;

  const patch = {
    provider: targetProvider,
    apiKey,
    apiBaseUrl: isGrant ? '' : String(ns.baseUrl || ''),
    apiModel: String(ns.model || (entry.defaultModel || '')),
    // BEL-266：bmg_ 归属 grant；非 bmg_ 留空 owner（用户显式改 key 时再定归属）。
    apiKeyOwner: isGrant ? 'grant' : '',
    engineChosen: true,
    vaultSyncedAt: o.now ? o.now() : Date.now(),
    vaultSource: 'app',
  };

  if (isGrant) {
    patch.grantTail = String(ns.grantTail || '') || tail8(apiKey);
  }
  if (!cur.targetLang && typeof ns.targetLang === 'string' && ns.targetLang) {
    patch.targetLang = ns.targetLang;
  }
  if ((!cur.uiLang || cur.uiLang === 'auto') && typeof ns.uiLang === 'string' && ns.uiLang) {
    patch.uiLang = ns.uiLang;
  }
  for (const k of REQ_KEYS) {
    if (ns[k] !== undefined && cur[k] === undefined) patch[k] = ns[k];
  }
  return patch;
}

function defaultRead(keys) {
  return new Promise((resolve) => {
    try {
      chrome.storage.local.get(keys, (v) => resolve(v || {}));
    } catch (_) { resolve({}); }
  });
}

function defaultWrite(patch) {
  return new Promise((resolve) => {
    try {
      chrome.storage.local.set(patch, () => resolve(true));
    } catch (_) { resolve(false); }
  });
}

const READ_KEYS = ['provider', 'apiKey', 'apiBaseUrl', 'apiModel', 'apiKeyOwner', 'engineChosen', 'grantTail', 'targetLang', 'uiLang'].concat(REQ_KEYS);

function trackVaultPull(result, trackFn) {
  try {
    if (typeof trackFn === 'function') {
      trackFn('vault_pull', { result });
      return;
    }
    if (typeof MTTelemetry !== 'undefined' && MTTelemetry && typeof MTTelemetry.track === 'function') {
      MTTelemetry.track('vault_pull', { result });
    }
  } catch (_) {}
}

export async function hydrate(opts) {
  const o = opts || {};
  const hostedOnly = o.hostedOnly !== undefined ? !!o.hostedOnly : Registry.hostedOnly();
  const read = o.readSettings || (() => defaultRead(READ_KEYS));
  const write = o.writeSettings || defaultWrite;
  const providers = o.providers || defaultProviders();
  const needsSetupFn = o.needsSetup || ((s) => defaultNeedsSetup(s, providers, hostedOnly));

  const cur = await read();
  if (!o.force && !needsSetupFn(cur)) {
    return { ok: true, hydrated: false, reason: 'already_configured' };
  }
  if (!o.sendNative && !isAvailable()) {
    return { ok: false, hydrated: false, reason: 'native_unavailable' };
  }
  const snap = await pullNative({ sendNative: o.sendNative, retryDelayMs: o.retryDelayMs });
  if (!snap.ok) {
    trackVaultPull('err', o.track);
    return { ok: false, hydrated: false, reason: snap.code || 'native_err' };
  }
  if (snap.empty) {
    trackVaultPull('empty', o.track);
    return { ok: true, hydrated: false, empty: true, reason: 'empty' };
  }

  const patch = buildPatch(snap, cur, {
    force: !!o.force, hostedOnly, providers, needsSetup: needsSetupFn, now: o.now,
  });
  if (!patch) {
    trackVaultPull('err', o.track);
    return { ok: true, hydrated: false, reason: 'invalid_snapshot' };
  }

  await write(patch);
  trackVaultPull('ok', o.track);
  try {
    if (typeof MTTelemetry !== 'undefined' && MTTelemetry && typeof MTTelemetry.track === 'function') {
      MTTelemetry.track('engine_set', { provider: patch.provider });
    }
  } catch (_) {}
  return { ok: true, hydrated: true, provider: patch.provider, isGrant: patch.provider === 'grant' };
}

/**
 * 401 grant_invalid / 403 grant_revoked 自愈：
 * 仅在当前扩展持有来自 App 同步的 bmg_ 令牌时复核原生 vault。
 * 若原生返回 empty:true（App 已登出或撤销额度），立即清理本地失效令牌并回到未配置态；
 * 若原生已有新令牌（用户重登），则就地刷新。
 */
export async function reconcileGrantAuthError(opts) {
  const o = opts || {};
  const hostedOnly = o.hostedOnly !== undefined ? !!o.hostedOnly : Registry.hostedOnly();
  const read = o.readSettings || (() => defaultRead(READ_KEYS));
  const write = o.writeSettings || defaultWrite;
  const cur = await read();
  const curKey = String(cur.apiKey || '').trim();
  const curIsGrant = /^bmg_/i.test(curKey);
  if (!curIsGrant && !hostedOnly) {
    return { ok: true, action: 'noop' };
  }
  if (!o.sendNative && !isAvailable()) {
    return { ok: false, action: 'unavailable' };
  }
  const snap = await pullNative({ sendNative: o.sendNative, retryDelayMs: o.retryDelayMs });
  if (!snap.ok) return { ok: false, action: 'native_err' };
  if (snap.empty) {
    const clearPatch = {
      apiKey: '',
      apiKeyOwner: '',
      apiBaseUrl: '',
      apiModel: '',
      grantTail: '',
      engineChosen: false,
      vaultSyncedAt: o.now ? o.now() : Date.now(),
    };
    if (hostedOnly) clearPatch.provider = 'grant';
    await write(clearPatch);
    return { ok: true, action: 'cleared' };
  }
  const nextKey = String((snap.secret && snap.secret.apiKey) || '').trim();
  if (hostedOnly && !/^bmg_/i.test(nextKey)) {
    if (!curIsGrant && curKey) {
      await write({
        provider: 'grant',
        apiKey: '',
        apiKeyOwner: '',
        apiBaseUrl: '',
        apiModel: '',
        grantTail: '',
        engineChosen: false,
        vaultSyncedAt: o.now ? o.now() : Date.now(),
      });
      return { ok: true, action: 'cleared' };
    }
    return { ok: true, action: 'unchanged' };
  }
  if (nextKey && nextKey !== curKey) {
    const patch = buildPatch(snap, cur, { force: true, hostedOnly, providers: o.providers, now: o.now });
    if (patch) {
      await write(patch);
      return { ok: true, action: 'refreshed' };
    }
  }
  return { ok: true, action: 'unchanged' };
}

export default {
  RETRY_DELAY_MS,
  isAvailable,
  pullNative,
  buildPatch,
  hydrate,
  reconcileGrantAuthError,
};
