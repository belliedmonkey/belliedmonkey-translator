// src/shared/account-cleanup.js — 扩展与 App 共用的账号切换 / 登出 / 删号状态清理（BEL-354 / BEL-324）。
//
// 纯逻辑模块（不 import React、不摸 window.MT_*），由 options.jsx 与 shell-model.js 共同调用，
// 保证登出、换号、删号在两个宿主上按完全一致的口径清掉额度令牌、额度缓存与同步游标，
// 同时完整保留用户自己的 BYOK key 与本机学习库。

export function detectAccountSwitch(prevUserId, nextUserId) {
  const prev = String(prevUserId || '').trim();
  const next = String(nextUserId || '').trim();
  return !!(prev && next && prev !== next);
}

function readGrantSlots(storage) {
  return new Promise((res) => {
    try {
      storage.get(['apiKey', 'ttsApiKey', 'sttApiKey', 'grantTail'], (v) => res(v || {}));
    } catch (_) {
      res({});
    }
  });
}

function writeAndRemove(storage, writes, removeKeys) {
  return new Promise((res) => {
    const finish = () => {
      if (!removeKeys.length) { res(); return; }
      try { storage.remove(removeKeys, () => res()); } catch (_) { res(); }
    };
    const hasWrites = writes && Object.keys(writes).length > 0;
    if (!hasWrites) { finish(); return; }
    try { storage.set(writes, finish); } catch (_) { finish(); }
  });
}

async function clearGrantTokens({ storage, LearnGrant, plan: givenPlan, Quota, LearnSync, dropGrantRecord }) {
  if (storage && (givenPlan || LearnGrant)) {
    const plan = givenPlan || (() => {
      return null;
    })();
    const resolved = plan || await (async () => {
      const cur = await readGrantSlots(storage);
      return dropGrantRecord && typeof LearnGrant.clearForAccountSwitch === 'function'
        ? LearnGrant.clearForAccountSwitch(cur)
        : (typeof LearnGrant.clearOnSignOut === 'function'
          ? LearnGrant.clearOnSignOut(cur)
          : { writes: {}, remove: ['grantTail', 'grantBalance'] });
    })();
    const removeKeys = Array.isArray(resolved.remove) ? resolved.remove.slice() : ['grantTail', 'grantBalance'];
    if (dropGrantRecord && removeKeys.indexOf('grant') < 0) removeKeys.push('grant');
    await writeAndRemove(storage, resolved.writes || {}, removeKeys);
  }
  try { if (Quota && typeof Quota.clear === 'function') Quota.clear(); } catch (_) {}
  try { if (LearnSync && typeof LearnSync.forget === 'function') await LearnSync.forget(); } catch (_) {}
}

// 普通退出登录：清 bmg_ 令牌、grantTail/grantBalance、内存额度缓存与同步游标；保留 grant 记录（提示余额保留）与用户自有 key。
export async function clearGrantAfterSignOut(deps) {
  return clearGrantTokens(Object.assign({}, deps, { dropGrantRecord: false }));
}

// 删除账号或 A→B 换号：在登出清理之上，连前账号的 grant 记录一并清除，避免新号或已删号残显旧额度卡。
export async function clearGrantAfterDelete(deps) {
  return clearGrantTokens(Object.assign({}, deps, { dropGrantRecord: true }));
}

export default {
  detectAccountSwitch,
  clearGrantAfterSignOut,
  clearGrantAfterDelete,
};
