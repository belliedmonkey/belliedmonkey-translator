// src/app/pack-retry-policy.js — BEL-326：语言包失败后的重试分流、冷却与 24h 上限。
//
// 这不是另一套下载状态机：真正的下载仍由 shell-model 的 `runPackAttempts` /
// `runPackUnit` 与 listen-model 的 `warmPacks` 发起。这里只回答三个问题，供
// 「现有来源闸」与「失败后的下一次点击」共用：
//   1. 这次失败该不该自动再跑一次（只有 network / offline / http 可以）；
//   2. 同一安装、同一 pack_id 现在能不能再被用户手动发起（冷却 / 24h 上限）；
//   3. 已经发过几次（用户 / 自动），用来算 5 次硬顶与 8 次总尝试。
//
// 判据按 pack_id 分开、按同一安装计：状态落在 chrome.storage.local 的一个键里
// （重装即清空），设置页与首启包屏读到的是同一份；listen-model 通过 `packRetryShared()`
// 拿到的也是同一个实例。
//
// 与 BEL-269 / BEL-327 的边界：
//   · BEL-269 的「只有用户手势 / 网络恢复能开下」「整段失败后自动再跑恰好一次」不改；
//     本模块只把第二次自动尝试从「任何失败都跑」收窄到 network，间隔由调用方钉成 5s。
//   · BEL-327 的 `createVadRepairBudget`（一次「删候选再下」）仍是唯一的删除预算；
//     本模块不碰删除，只在它外面叠加冷却与 24h 次数。

export const PACK_RETRY_STORAGE_KEY = 'tm:packRetry';
export const PACK_RETRY_WINDOW_MS = 24 * 60 * 60 * 1000;
// 用户发起的下载（含第一次）在滑动 24h 内最多 5 次；自动再跑那一次不计入。
export const PACK_RETRY_USER_LIMIT = 5;
// 同一窗口内用户 + 自动总尝试不超过 8 次。
export const PACK_RETRY_TOTAL_LIMIT = 8;
// hash/sha、load/other：滑动 24h 内最多 3 次「失败后的手动重试」（第一次下载不算）。
export const PACK_RETRY_CONTENT_RETRY_LIMIT = 3;

// timeout 与 network/offline/http 的通用阶梯：第 1/2/3 次失败后 15s / 60s / 5min。
export const PACK_RETRY_COOLDOWN_STEPS_MS = [15 * 1000, 60 * 1000, 5 * 60 * 1000];
// hash/sha 与 load/other 一律至少 10 分钟（覆盖阶梯前两档）。
export const PACK_RETRY_CONTENT_COOLDOWN_MS = 10 * 60 * 1000;

// 内容类失败：自动第二次禁止；手动重试受 3 次上限与 10 分钟冷却。
const CONTENT_REASONS = ['hash', 'other'];
const TRANSIENT_REASONS = ['timeout', 'network'];

export function isPackContentFailure(reason) {
  return CONTENT_REASONS.indexOf(String(reason || '').toLowerCase()) >= 0;
}

export function isPackTransientFailure(reason) {
  return TRANSIENT_REASONS.indexOf(String(reason || '').toLowerCase()) >= 0;
}

export function isPackRetryCapCode(code) {
  return code === 'manual-limit' || code === 'user-limit' || code === 'total-limit';
}

// 失败原因归一（与 TelemetrySession.packFailReason 同一个六值口径：
// network / timeout / disk / hash / unsupported / other）。这里独立一份是给
// 下载编排层用的纯函数（不碰存储 / 遥测）；test/bel326-pack-retry-cooldown.test.js
// 用同一批样本与 TelemetrySession 对读，防止两处分叉。
export function packFailureReason(err) {
  const e = (err && typeof err === 'object') ? err : { message: String(err || '') };
  const lower = (v) => String(v == null ? '' : v).toLowerCase();
  const raw = [e.reason, e.code, e.why, e.name, e.message].filter(Boolean).join(' ').toLowerCase();
  const timeout = !!e.mtSttTimeout || /timeout|timed[ _-]?out|stt-timeout/.test(raw);
  const status = [e.status, e.statusCode, e.response && e.response.status, e.httpStatus]
    .reduce((found, v) => {
      if (found) return found;
      const n = (typeof v === 'number') ? v : (/^\d{3}$/.test(String(v || '').trim()) ? Number(v) : 0);
      return (Number.isInteger(n) && n >= 100 && n <= 599) ? n : 0;
    }, 0);
  const isCancelWord = (v) => /^(cancelled|canceled|abort)$/.test(lower(v));
  if (e.cancelled === true || e.canceled === true || e.mtCancelled === true ||
      isCancelWord(e.reason) || isCancelWord(e.code) ||
      (lower(e.name) === 'aborterror' && !timeout)) return 'other';
  if (timeout || status === 408 || status === 504) return 'timeout';
  if (status >= 500 && status <= 599) return 'network';
  if (/sha|hash|checksum|integrity|mismatch|corrupt/.test(raw)) return 'hash';
  if (/disk|enospc|no[ _-]?space|storage[ _-]?full|quota/.test(raw)) return 'disk';
  if (/offline|network|http|dns|connect|socket|unreachable|not connected|econn|fetch/.test(raw)) return 'network';
  if (/unsupported|no[ _-]?bridge|not[ _-]?supported|not[ _-]?device|^locale$|^os$|\blocale\b/.test(raw)) return 'unsupported';
  return 'other';
}

// 自动再跑恰好一次只留给 network / offline / http。timeout、hash/sha、load/other、
// disk、unsupported 都不自动第二次；load/other 的「删候选再下」仍只由用户手势触发。
export function packAutoRetryAllowed(err) {
  const reason = (typeof err === 'string') ? packFailureReason({ reason: err }) : packFailureReason(err);
  return reason === 'network';
}

// 失败后的手动手势冷却：内容类固定 10 分钟；timeout/network 走 15s→60s→5min；
// disk/unsupported 只提示，不再加下载冷却。
export function packCooldownMs(reason, failureCount) {
  const r = String(reason || '').toLowerCase();
  if (CONTENT_REASONS.indexOf(r) >= 0) return PACK_RETRY_CONTENT_COOLDOWN_MS;
  if (TRANSIENT_REASONS.indexOf(r) < 0) return 0;
  const n = Math.max(1, Math.floor(Number(failureCount) || 1));
  const idx = Math.min(n - 1, PACK_RETRY_COOLDOWN_STEPS_MS.length - 1);
  return PACK_RETRY_COOLDOWN_STEPS_MS[idx];
}

function emptyRecord() {
  return {
    userAt: [],       // 用户手势发起的下载开始时间（含第一次）
    autoAt: [],       // 自动再跑 / 网络恢复触发的开始时间
    retryAt: [],      // 「失败之后」的用户手动重试时间
    failCount: 0,     // 连续失败次数（成功重装归零），用于冷却阶梯
    cooldownUntil: 0,
    lastReason: '',
    manualResetAt: 0, // 最近一次手动解封 / 切网解封时间；只放行 user，不放松 auto 总顶
  };
}

function cleanTimes(list, now) {
  if (!Array.isArray(list)) return [];
  const floor = now - PACK_RETRY_WINDOW_MS;
  return list
    .map((n) => Number(n))
    .filter((n) => Number.isFinite(n) && n > 0 && n > floor && n <= now)
    .sort((a, b) => a - b);
}

function gatePriority(code) {
  if (code === 'manual-limit') return 4;
  if (code === 'user-limit') return 3;
  if (code === 'total-limit') return 2;
  if (code === 'cooldown') return 1;
  return 0;
}

/**
 * 建一个按 pack_id 记账的策略实例。
 * opts.now() → 毫秒时钟（测试注入）；opts.onChange(snapshot) → 需要落盘时回调；
 * opts.state → 上次的 snapshot（同步恢复）。
 */
export function createPackRetryPolicy(opts) {
  const o = opts || {};
  const nowFn = typeof o.now === 'function' ? o.now : () => Date.now();
  const onChange = typeof o.onChange === 'function' ? o.onChange : null;
  let packs = Object.create(null);
  let lastNetKind = '';
  const listeners = new Set();

  function notify() {
    for (const fn of Array.from(listeners)) {
      try { fn(); } catch (_) {}
    }
  }

  function ensure(id) {
    const key = String(id || '');
    if (!packs[key]) packs[key] = emptyRecord();
    return packs[key];
  }

  function prune(rec, now) {
    rec.userAt = cleanTimes(rec.userAt, now);
    rec.autoAt = cleanTimes(rec.autoAt, now);
    rec.retryAt = cleanTimes(rec.retryAt, now);
    rec.failCount = Math.max(0, Math.floor(Number(rec.failCount) || 0));
    const resetAt = Number(rec.manualResetAt);
    rec.manualResetAt = (Number.isFinite(resetAt) && resetAt > now - PACK_RETRY_WINDOW_MS && resetAt <= now)
      ? resetAt : 0;
    return rec;
  }

  function emit() {
    if (onChange) {
      try { onChange(snapshot()); } catch (_) { /* 落盘失败不挡下载 */ }
    }
    notify();
  }

  // 现在能不能再发一次。source='user' 是用户手势，'auto' 是自动再跑 / 网络恢复。
  function canAttempt(id, source, at) {
    const now = Number.isFinite(at) ? at : nowFn();
    const rec = prune(ensure(id), now);
    if (source === 'user') {
      if (rec.cooldownUntil > now) {
        return { ok: false, code: 'cooldown', packId: String(id || ''), retryAfterMs: rec.cooldownUntil - now, reason: rec.lastReason };
      }
      const retries = rec.retryAt.length;
      if (isPackContentFailure(rec.lastReason) && retries >= PACK_RETRY_CONTENT_RETRY_LIMIT) {
        return { ok: false, code: 'manual-limit', packId: String(id || ''), reason: rec.lastReason, retries, limit: PACK_RETRY_CONTENT_RETRY_LIMIT };
      }
      if (rec.userAt.length >= PACK_RETRY_USER_LIMIT) {
        return { ok: false, code: 'user-limit', packId: String(id || ''), reason: rec.lastReason, userCount: rec.userAt.length, limit: PACK_RETRY_USER_LIMIT };
      }
      const autoSinceReset = rec.manualResetAt > 0
        ? rec.autoAt.filter((t) => t > rec.manualResetAt).length
        : rec.autoAt.length;
      if (rec.userAt.length + autoSinceReset >= PACK_RETRY_TOTAL_LIMIT) {
        return { ok: false, code: 'total-limit', packId: String(id || ''), reason: rec.lastReason, total: rec.userAt.length + autoSinceReset, limit: PACK_RETRY_TOTAL_LIMIT };
      }
      return { ok: true, code: 'ok', packId: String(id || '') };
    }
    // 自动尝试始终受 24h 总尝试硬顶约束，绝不因手动解封或切网而绕过。
    if (rec.userAt.length + rec.autoAt.length >= PACK_RETRY_TOTAL_LIMIT) {
      return { ok: false, code: 'total-limit', packId: String(id || ''), reason: rec.lastReason, total: rec.userAt.length + rec.autoAt.length, limit: PACK_RETRY_TOTAL_LIMIT };
    }
    return { ok: true, code: 'ok', packId: String(id || '') };
  }

  // 一次点击可能补多个 pack_id：取最严的那一个（上限优先于冷却；多个冷却取最久）。
  function gateFor(ids, source, at) {
    const list = Array.isArray(ids) ? ids : [];
    let worst = { ok: true, code: 'ok', packId: '' };
    for (const id of list) {
      const g = canAttempt(id, source, at);
      if (g.ok) continue;
      if (!worst.ok && gatePriority(g.code) < gatePriority(worst.code)) continue;
      if (!worst.ok && gatePriority(g.code) === gatePriority(worst.code) &&
          g.code === 'cooldown' && Number(g.retryAfterMs) <= Number(worst.retryAfterMs)) continue;
      worst = g;
    }
    return worst;
  }

  // 记一次「真的发起了下载」。retryAt 只在用户手势且上一次失败是内容类时累加 ——
  // 第一次下载不是重试；成功重装后 lastReason 清空，下一次新损坏的第一次手动重试才算第 1 次。
  function noteAttempt(id, source, at) {
    const now = Number.isFinite(at) ? at : nowFn();
    const rec = prune(ensure(id), now);
    if (source === 'user') {
      rec.userAt.push(now);
      // 只有「上一次失败属于文件校验/加载」时，这一次才算内容类的「手动重试」。
      // 网络失败后的重试不该提前吃掉 hash/load 的 3 次额度。
      if (isPackContentFailure(rec.lastReason)) rec.retryAt.push(now);
    } else {
      rec.autoAt.push(now);
    }
    emit();
  }

  // 一轮（含自动再跑）最终失败后调用一次。failCount 是连续失败轮数，成功即归零。
  function noteFailure(id, reason, at) {
    const now = Number.isFinite(at) ? at : nowFn();
    const rec = prune(ensure(id), now);
    const raw = String(reason || 'other').toLowerCase();
    const known = ['network', 'timeout', 'disk', 'hash', 'unsupported', 'other'];
    // 调用方可能给的是原生码（sha / load / enospc）；先归一再算冷却，避免
    // `sha` 落不进 10 分钟档。
    const r = known.indexOf(raw) >= 0 ? raw : packFailureReason({ reason: raw });
    rec.failCount += 1;
    rec.lastReason = r;
    rec.cooldownUntil = now + packCooldownMs(r, rec.failCount);
    emit();
  }

  function noteSuccess(id) {
    const rec = ensure(id);
    rec.failCount = 0;
    rec.lastReason = '';
    rec.cooldownUntil = 0;
    emit();
  }

  function remainingMs(id, at) {
    const now = Number.isFinite(at) ? at : nowFn();
    const rec = prune(ensure(id), now);
    return Math.max(0, rec.cooldownUntil - now);
  }

  function resetManualCap(packIds, at) {
    const now = Number.isFinite(at) ? at : nowFn();
    const ids = (typeof packIds === 'string' && packIds)
      ? [packIds]
      : (Array.isArray(packIds) && packIds.length ? packIds.map((x) => String(x || '')).filter(Boolean) : Object.keys(packs));
    let changed = false;
    for (const id of ids) {
      const rec = packs[id];
      if (!rec) continue;
      prune(rec, now);
      const hasAutoCap = rec.autoAt.length >= PACK_RETRY_TOTAL_LIMIT && rec.manualResetAt < now;
      if (rec.userAt.length || rec.retryAt.length || rec.cooldownUntil > now || rec.failCount > 0 || rec.lastReason || hasAutoCap) {
        rec.userAt = [];
        rec.retryAt = [];
        rec.failCount = 0;
        rec.cooldownUntil = 0;
        rec.lastReason = '';
        rec.manualResetAt = now;
        changed = true;
      }
    }
    if (changed) emit();
    return changed;
  }

  function resetForNetworkChange(nextKind, at) {
    const kind = typeof nextKind === 'string' ? nextKind.toLowerCase() : '';
    const now = typeof nextKind === 'number'
      ? nextKind
      : (Number.isFinite(at) ? at : nowFn());
    if (kind && kind !== 'online') {
      const prev = lastNetKind;
      lastNetKind = kind;
      if (!prev || prev === kind || (kind !== 'wifi' && kind !== 'cellular')) return false;
    }
    return resetManualCap(undefined, now);
  }

  function hasCappedPack(at) {
    const now = Number.isFinite(at) ? at : nowFn();
    for (const id of Object.keys(packs)) {
      const g = canAttempt(id, 'user', now);
      if (!g.ok && isPackRetryCapCode(g.code)) return true;
    }
    return false;
  }

  function subscribe(fn) {
    if (typeof fn !== 'function') return () => {};
    listeners.add(fn);
    return () => { listeners.delete(fn); };
  }

  function snapshot() {
    const out = {};
    for (const id of Object.keys(packs)) {
      const rec = packs[id];
      out[id] = {
        userAt: rec.userAt.slice(),
        autoAt: rec.autoAt.slice(),
        retryAt: rec.retryAt.slice(),
        failCount: rec.failCount,
        cooldownUntil: rec.cooldownUntil,
        lastReason: rec.lastReason,
        manualResetAt: rec.manualResetAt || 0,
      };
    }
    return { v: 1, packs: out };
  }

  function hydrate(state) {
    if (!state || typeof state !== 'object' || !state.packs || typeof state.packs !== 'object') return false;
    const next = Object.create(null);
    for (const id of Object.keys(state.packs)) {
      const src = state.packs[id] || {};
      const rec = emptyRecord();
      rec.userAt = Array.isArray(src.userAt) ? src.userAt.slice() : [];
      rec.autoAt = Array.isArray(src.autoAt) ? src.autoAt.slice() : [];
      rec.retryAt = Array.isArray(src.retryAt) ? src.retryAt.slice() : [];
      rec.failCount = Math.max(0, Math.floor(Number(src.failCount) || 0));
      rec.cooldownUntil = Math.max(0, Number(src.cooldownUntil) || 0);
      rec.lastReason = String(src.lastReason || '');
      rec.manualResetAt = Math.max(0, Number(src.manualResetAt) || 0);
      next[id] = rec;
    }
    packs = next;
    notify();
    return true;
  }

  function reset() { packs = Object.create(null); lastNetKind = ''; notify(); }

  return {
    canAttempt, gateFor, noteAttempt, noteFailure, noteSuccess,
    resetManualCap, resetForNetworkChange, hasCappedPack, subscribe,
    remainingMs, snapshot, hydrate, reset,
  };
}

// App 单页里 shell-model 与 listen-model 共用同一个实例（同一份内存 + 同一个存储键）。
let shared = null;
export function packRetryShared() {
  if (shared) return shared;
  shared = createPackRetryPolicy({
    onChange: (snap) => {
      try { chrome.storage.local.set({ [PACK_RETRY_STORAGE_KEY]: snap }, () => {}); } catch (_) {}
    },
  });
  try {
    chrome.storage.local.get([PACK_RETRY_STORAGE_KEY], (v) => {
      if (v && v[PACK_RETRY_STORAGE_KEY]) shared.hydrate(v[PACK_RETRY_STORAGE_KEY]);
    });
  } catch (_) { /* 没有 chrome.storage 的测试宿主：内存态也能跑 */ }
  return shared;
}
