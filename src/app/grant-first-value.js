// src/app/grant-first-value.js — 领额回执（首页非阻塞内联卡）+ 一次性听译陪跑（App）。
//
// 只在**第一次静默领取成功**（grant_claimed，!reused）之后走；reused=true 不发本路径事件。
// 首启意图选择（#firstrun-intent）与语音包下载（#firstrun-packs）期间严格延后为 deferred，
// 绝不压盖首启流程；落到 #signed-in 首页后再按 read（Safari 引导）/ listen（包齐后双入口）
// 渲染页内非阻塞内联卡（#grant-receipt，零遮罩、零实心主按钮，守 J03/UX-25）。
// 门禁用户（首页 os_below_min / 设备侧 no_live）只发 grant_receipt{action=suppressed}，
// 不出陪跑动作，不进听译页或灰卡。
'use strict';
import PageText from '../lib/i18n.js';
import * as TelemetrySession from './telemetry-session.js';

const t = (k, fb) => PageText.t(k, fb);

const STORE_KEY = 'gf:ws1';
const GATE_RESULTS = ['script_missing', 'channel_missing', 'os_below_min', 'no_transcriber',
  'locale_unsupported', 'probe_timeout', 'ok'];
const SURFACES = ['listen', 'live_caption'];

// ── 存储 ──────────────────────────────────────────────────────────────────
function storage() {
  try { return chrome.storage && chrome.storage.local; } catch (_) { return null; }
}
function sget(keys) {
  return new Promise((resolve) => {
    const s = storage(); if (!s) return resolve({});
    try { s.get(keys, (r) => resolve(r || {})); } catch (_) { resolve({}); }
  });
}
function sset(obj) {
  return new Promise((resolve) => {
    const s = storage(); if (!s) return resolve();
    try { s.set(obj, () => resolve()); } catch (_) { resolve(); }
  });
}

function emptyState() {
  return {
    // idle | deferred | pending | shown | suppressed | dismissed | companion | done
    status: 'idle',
    mode: '', // '' | 'listen' | 'read'
    receipt_id: '',
    eligibility: '',
    surface: '',
    translate_ok: false,
  };
}

async function readState() {
  const r = await sget([STORE_KEY]);
  const cur = r[STORE_KEY];
  if (!cur || typeof cur !== 'object') return emptyState();
  return Object.assign(emptyState(), cur);
}
async function writeState(patch) {
  const cur = await readState();
  const next = Object.assign({}, cur, patch || {});
  await sset({ [STORE_KEY]: next });
  return next;
}

// ── 资格判定（与首页门禁互斥）────────────────────────────────────────────
// gate_suppressed = 首页 live_gate=os_below_min 或首页设备侧 no_live。
// 仅「语言包未就绪」不算设备门禁，听译路径在首页等待 packsReady 后再呈现内联回执。
export function decideEligibility(snap) {
  const s = snap || {};
  const gate = GATE_RESULTS.indexOf(s.gate_result) >= 0 ? s.gate_result : '';
  const homeNoLive = s.home_no_live === true || s.home_no_live === 'true';
  const deviceUnavailable = s.device_unavailable === true || s.device_unavailable === 'true';
  if (gate === 'os_below_min') {
    return { eligibility: 'gate_suppressed', reason: 'os_below_min' };
  }
  if (homeNoLive && deviceUnavailable) {
    return { eligibility: 'gate_suppressed', reason: 'home_no_live' };
  }
  return { eligibility: 'eligible', reason: 'ok' };
}

function receiptProps(action, state, snap, extra) {
  const p = {
    action,
    eligibility: state.eligibility || 'eligible',
    receipt_id: state.receipt_id,
  };
  const s = snap || TelemetrySession.homeProbeSnapshot() || {};
  if (GATE_RESULTS.indexOf(s.gate_result) >= 0) p.gate_result = s.gate_result;
  if (s.os_meets_min === true || s.os_meets_min === 'true') p.os_meets_min = 'true';
  else if (s.os_meets_min === false || s.os_meets_min === 'false') p.os_meets_min = 'false';
  if (s.home_no_live === true || s.home_no_live === 'true') p.home_no_live = 'true';
  else if (s.home_no_live === false || s.home_no_live === 'false') p.home_no_live = 'false';
  // surface 仅 action=cta 且命中注册表枚举时携带，避免 read 路径触发非法键丢弃。
  if (action === 'cta' && SURFACES.indexOf(extra && extra.surface) >= 0) {
    p.surface = extra.surface;
  }
  return p;
}

// ── 一次性听译陪跑底部状态条（非阻断）────────────────────────────────────
const TIP_STYLE = `
.gf-tip{position:fixed;left:12px;right:12px;bottom:max(12px,env(safe-area-inset-bottom));z-index:2147482000;background:var(--card-bg,#fff);color:var(--fg,#201e1d);border:1.5px solid var(--line,#dcd3c4);border-radius:12px;padding:10px 12px;font-size:.85rem;line-height:1.4;box-shadow:0 8px 24px rgba(0,0,0,.12);}
`;
let styled = false;
function ensureStyle(doc) {
  if (styled) return;
  styled = true;
  if (!doc || !doc.head || typeof doc.createElement !== 'function') return;
  const s = doc.createElement('style');
  s.textContent = TIP_STYLE;
  doc.head.appendChild(s);
}

let tipEl = null;
let wiredButtons = false;
let activeMode = ''; // '' | 'listen' | 'read'
let uiHooks = { openListen: null, openLiveCaption: null, openSafariSetup: null, context: null };

export function bind(hooks) {
  uiHooks = Object.assign({}, uiHooks, hooks || {});
}

function readContext(opts) {
  if (opts && opts.context) return opts.context;
  if (typeof uiHooks.context === 'function') {
    try { return uiHooks.context() || {}; } catch (_) { return {}; }
  }
  // 未注入 context 的隔离单测沿用就绪首页口径，保证既有用例可直测核心状态机。
  return { homeVisible: true, screen: 'home', intent: '', packsReady: true };
}

function byId(id) {
  try { return (typeof document !== 'undefined' && document && typeof document.getElementById === 'function') ? document.getElementById(id) : null; } catch (_) { return null; }
}

function hideReceipt() {
  const sec = byId('grant-receipt');
  if (sec) sec.hidden = true;
}

function hideTip() {
  if (tipEl && tipEl.parentNode) tipEl.parentNode.removeChild(tipEl);
  tipEl = null;
}

function showTip() {
  const doc = typeof document !== 'undefined' ? document : null;
  if (!doc || !doc.body || typeof doc.createElement !== 'function') return;
  ensureStyle(doc);
  hideTip();
  const el = doc.createElement('div');
  el.className = 'gf-tip';
  el.setAttribute('role', 'status');
  el.textContent = t('grant_companion_tip',
    'One-time companion: say a line or two and wait for a translation. This tip will not show again after the first success.');
  doc.body.appendChild(el);
  tipEl = el;
}

function wireInlineButtons() {
  if (wiredButtons) return;
  const cta1 = byId('grant-receipt-cta1');
  const cta2 = byId('grant-receipt-cta2');
  const dismiss = byId('grant-receipt-dismiss');
  if (!cta1 || !dismiss) return;
  wiredButtons = true;
  cta1.addEventListener('click', () => {
    if (activeMode === 'read') onSafariCta();
    else onCta('listen');
  });
  if (cta2) {
    cta2.addEventListener('click', () => { onCta('live_caption'); });
  }
  dismiss.addEventListener('click', () => { onDismiss(); });
}

function paintInlineCard(mode) {
  const sec = byId('grant-receipt');
  if (!sec) return;
  activeMode = mode === 'read' ? 'read' : 'listen';
  wireInlineButtons();
  const title = byId('grant-receipt-title');
  const body = byId('grant-receipt-body');
  const cta1 = byId('grant-receipt-cta1');
  const cta2 = byId('grant-receipt-cta2');
  const dismiss = byId('grant-receipt-dismiss');
  if (title) title.textContent = t('grant_receipt_title', 'Free credit is ready');
  if (activeMode === 'read') {
    if (body) {
      body.textContent = t('grant_receipt_body_read',
        'Your trial credit is ready and synced to the Safari extension. Open any webpage or video in Safari to try bilingual translation.');
    }
    if (cta1) cta1.textContent = t('grant_receipt_cta_safari', 'Open Safari setup');
    if (cta2) cta2.hidden = true;
  } else {
    if (body) {
      body.textContent = t('grant_receipt_body',
        'Your trial credit is claimed. Try a real mic start with Listen or Live captions — opening a page alone does not count as success. Device and mic confirmation still come first; nothing auto-starts.');
    }
    if (cta1) cta1.textContent = t('grant_receipt_cta_listen', 'Start first Listen');
    if (cta2) {
      cta2.textContent = t('grant_receipt_cta_live_caption', 'Start first Live captions');
      cta2.hidden = false;
    }
  }
  if (dismiss) dismiss.textContent = t('grant_receipt_dismiss', 'Not now');
  sec.hidden = false;
}

export function repaint() {
  const sec = byId('grant-receipt');
  if (sec && !sec.hidden && activeMode) {
    paintInlineCard(activeMode);
  }
}

async function onDismiss() {
  hideReceipt();
  const st = await readState();
  if (st.status !== 'shown') return;
  const snap = TelemetrySession.homeProbeSnapshot();
  try { TelemetrySession.grantReceipt(receiptProps('dismissed', st, snap)); } catch (_) {}
  await writeState({ status: 'dismissed' });
}

async function onSafariCta() {
  hideReceipt();
  const st = await readState();
  if (st.status !== 'shown' || st.eligibility !== 'eligible') return;
  const snap = TelemetrySession.homeProbeSnapshot();
  const next = await writeState({ status: 'done' });
  try {
    TelemetrySession.grantReceipt(receiptProps('cta', next, snap));
  } catch (_) {}
  try {
    if (typeof uiHooks.openSafariSetup === 'function') uiHooks.openSafariSetup();
  } catch (_) {}
}

async function startListenCompanion(surface, openTarget) {
  if (SURFACES.indexOf(surface) < 0) return;
  hideReceipt();
  const st = await readState();
  if (st.status !== 'shown' || st.eligibility !== 'eligible') return;
  const snap = TelemetrySession.homeProbeSnapshot();
  const next = await writeState({ status: 'companion', surface });
  try {
    TelemetrySession.grantReceipt(receiptProps('cta', next, snap, { surface }));
    TelemetrySession.grantCompanion({
      action: 'started',
      surface,
      eligibility: 'eligible',
      receipt_id: next.receipt_id,
    });
  } catch (_) {}
  showTip();
  if (!openTarget) return;
  try {
    if (surface === 'live_caption' && typeof uiHooks.openLiveCaption === 'function') {
      uiHooks.openLiveCaption();
    } else if (typeof uiHooks.openListen === 'function') {
      uiHooks.openListen();
    }
  } catch (_) {}
}

async function onCta(surface) {
  return startListenCompanion(surface, true);
}

// 首页非阻塞内联卡在场时，用户直接点两张主角卡也视为完成回执承接，自动收起卡片进陪跑。
export async function onEntryOpened(surface) {
  if (SURFACES.indexOf(surface) < 0) return;
  const st = await readState();
  if (st.status !== 'shown' || st.mode === 'read') return;
  return startListenCompanion(surface, false);
}

// ── 主路径 ────────────────────────────────────────────────────────────────
let considerFlight = null;

function canPresentNow(ctx) {
  if (!ctx || !ctx.homeVisible) return { ok: false, reason: 'not_home' };
  if (ctx.screen === 'intent' || ctx.screen === 'packs' || ctx.screen === 'login') {
    return { ok: false, reason: 'not_home' };
  }
  if (ctx.intent === 'read') {
    return { ok: true, mode: 'read' };
  }
  if (!ctx.packsReady) {
    return { ok: false, reason: 'packs_not_ready' };
  }
  return { ok: true, mode: 'listen' };
}

async function maybePresent(opts) {
  if (considerFlight) return considerFlight;
  const cur = await readState();
  if (cur.translate_ok) { hideReceipt(); return { skipped: 'translate_ok' }; }

  // 已经展示过：回到首页且条件满足时保持可见（不重发 shown），离开首页时收起。
  if (cur.status === 'shown') {
    const gate = canPresentNow(readContext(opts));
    if (gate.ok) paintInlineCard(cur.mode || gate.mode);
    else hideReceipt();
    return { skipped: 'already_shown' };
  }
  if (cur.status !== 'deferred') {
    return { skipped: 'already_' + (cur.status || 'idle') };
  }

  const gate = canPresentNow(readContext(opts));
  if (!gate.ok) {
    hideReceipt();
    return { action: 'deferred', reason: gate.reason };
  }

  const receipt_id = cur.receipt_id || TelemetrySession.newReceiptId();
  await writeState({ status: 'pending', receipt_id, eligibility: '', surface: '' });
  const forcedSnap = opts && opts.snap;

  considerFlight = (async () => {
    try {
      const snap = forcedSnap || await TelemetrySession.waitHomeProbe(8000);
      // 等待探针期间用户可能离开了首页或切换了路径，重新校验前置条件。
      const afterGate = canPresentNow(readContext(opts));
      if (!afterGate.ok) {
        await writeState({ status: 'deferred', receipt_id });
        hideReceipt();
        return { action: 'deferred', reason: afterGate.reason };
      }

      const decision = decideEligibility(snap || {});
      const st = await writeState({
        eligibility: decision.eligibility,
        receipt_id,
      });

      if (decision.eligibility === 'gate_suppressed') {
        try {
          TelemetrySession.grantReceipt(receiptProps('suppressed', st, snap));
        } catch (_) {}
        await writeState({ status: 'suppressed' });
        hideReceipt();
        return { action: 'suppressed', eligibility: 'gate_suppressed', receipt_id };
      }

      const mode = afterGate.mode;
      try {
        TelemetrySession.grantReceipt(receiptProps('shown', st, snap));
      } catch (_) {}
      await writeState({ status: 'shown', mode });
      try { paintInlineCard(mode); } catch (_) {}
      return { action: 'shown', mode, eligibility: 'eligible', receipt_id };
    } finally {
      considerFlight = null;
    }
  })();
  return considerFlight;
}

export async function afterSilentClaim(claimed, opts) {
  if (!claimed || claimed.reused) return { skipped: 'reused' };
  if (considerFlight) return considerFlight;
  const cur = await readState();
  if (cur.translate_ok) return { skipped: 'translate_ok' };
  if (cur.status && cur.status !== 'idle' && cur.status !== 'deferred') {
    return { skipped: 'already_' + cur.status };
  }
  const receipt_id = cur.receipt_id || TelemetrySession.newReceiptId();
  await writeState({ status: 'deferred', receipt_id, eligibility: '', surface: '' });
  return maybePresent(opts);
}

export async function onHomeStateChanged(opts) {
  return maybePresent(opts);
}

export function onSignOut() {
  activeMode = '';
  hideReceipt();
  hideTip();
}

export async function onCompanionFinished() {
  const st = await readState();
  if (st.status !== 'companion') return;
  const surface = SURFACES.indexOf(st.surface) >= 0 ? st.surface : 'listen';
  try {
    TelemetrySession.grantCompanion({
      action: 'finished',
      surface,
      eligibility: st.eligibility === 'gate_suppressed' ? 'gate_suppressed' : 'eligible',
      receipt_id: st.receipt_id,
    });
  } catch (_) {}
  hideTip();
}

export async function onTranslateOk(surface) {
  const st = await readState();
  if (st.translate_ok) return;
  const next = await writeState({ translate_ok: true, status: 'done' });
  hideTip();
  hideReceipt();
  if (!next.receipt_id) return;
  if (st.status !== 'companion' && st.status !== 'done' && st.surface === '') {
    return;
  }
  const surf = SURFACES.indexOf(surface) >= 0 ? surface
    : (SURFACES.indexOf(st.surface) >= 0 ? st.surface : 'listen');
  try {
    TelemetrySession.grantCompanion({
      action: 'stopped_after_ok',
      surface: surf,
      eligibility: 'eligible',
      receipt_id: next.receipt_id,
    });
  } catch (_) {}
}

// 测试出口
export const _STORE_KEY = STORE_KEY;
export const _readState = readState;
export const _writeState = writeState;
export const _hideAll = () => { hideReceipt(); hideTip(); };
export const _resetForTest = async () => {
  considerFlight = null;
  wiredButtons = false;
  activeMode = '';
  hideReceipt();
  hideTip();
  await sset({ [STORE_KEY]: emptyState() });
};

export default {
  bind, afterSilentClaim, onHomeStateChanged, onEntryOpened, onSignOut, repaint,
  onCompanionFinished, onTranslateOk, decideEligibility,
  _STORE_KEY, _readState, _writeState, _hideAll, _resetForTest,
};
