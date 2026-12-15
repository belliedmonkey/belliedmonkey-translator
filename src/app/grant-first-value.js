// src/app/grant-first-value.js — BEL-342 / 2026-12-05 工作流 1：领额回执 + 一次性陪跑（App）。
//
// 合同：grant-first-value-events-spec-2026-12-05.md + 产品令 order-rd-grant-receipt-companion-ws1。
// 只在**第一次静默领取成功**（grant_claimed，!reused）之后走；reused=true 不发本路径事件。
// 门禁用户（首页 os_below_min / 设备侧 no_live）只发 grant_receipt{action=suppressed}，
// 不出陪跑主按钮，不进听译页或灰卡。合格者出示回执，CTA 只走现网两张入口（listen /
// live_caption），不自动开麦、不跳过设备确认、不另造第三入口。
//
// 纯逻辑 + 命令式 DOM 回执层（同 setup-done / dialog）：可被 test/harness loadSrc 单测。
'use strict';
import PageText from '../lib/i18n.js';
import * as TelemetrySession from './telemetry-session.js';
import { acquireModalInert } from '../shared/modal-inert.js';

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
    // idle | pending | shown | suppressed | dismissed | companion | done
    status: 'idle',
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
// 产品令锁定：gate_suppressed = 首页 live_gate=os_below_min 或首页设备侧 no_live。
// 仅「语言包未就绪」不单独算工作流 2（那批人应能看到回执，点 CTA 后仍走现网包下载→确认→开麦）。
export function decideEligibility(snap) {
  const s = snap || {};
  const gate = GATE_RESULTS.indexOf(s.gate_result) >= 0 ? s.gate_result : '';
  const homeNoLive = s.home_no_live === true || s.home_no_live === 'true';
  const deviceUnavailable = s.device_unavailable === true || s.device_unavailable === 'true';
  if (gate === 'os_below_min') {
    return { eligibility: 'gate_suppressed', reason: 'os_below_min' };
  }
  // 首页 asr_entry no_live 且设备探针不可用 → 工作流 2；包未就绪单独标 packs_pending 不算。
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
  // surface 仅 action=cta
  if (action === 'cta' && SURFACES.indexOf(extra && extra.surface) >= 0) {
    p.surface = extra.surface;
  }
  return p;
}

// ── UI（命令式 overlay，同 LearnDialog 形状）──────────────────────────────
const STYLE = `
.gf-mask{position:fixed;inset:0;z-index:2147482500;background:rgba(32,30,29,.35);display:flex;align-items:flex-end;justify-content:center;padding:16px;padding-bottom:max(16px,env(safe-area-inset-bottom));}
.gf-card{background:var(--card-bg,#fff);color:var(--fg,var(--text,#201e1d));border:1.5px solid var(--line,var(--border,#dcd3c4));border-radius:16px;padding:18px;width:min(400px,100%);display:flex;flex-direction:column;gap:12px;font:inherit;box-shadow:0 12px 40px rgba(0,0,0,.18);}
.gf-title{margin:0;font-size:1.1rem;font-weight:700;line-height:1.35;}
.gf-body{margin:0;font-size:.95rem;line-height:1.5;color:var(--muted,#6a6255);}
.gf-actions{display:flex;flex-direction:column;gap:8px;}
.gf-cta,.gf-cta2,.gf-dismiss{font:inherit;font-weight:700;min-height:44px;border-radius:999px;cursor:pointer;padding:10px 14px;}
.gf-cta{background:var(--accent,#ac6231);color:#fff;border:0;}
.gf-cta2{background:none;color:var(--accent-deep,#8c491a);border:1.5px solid var(--line,var(--border,#dcd3c4));}
.gf-dismiss{background:none;border:0;color:var(--muted,#6a6255);font-weight:600;min-height:40px;}
.gf-tip{position:fixed;left:12px;right:12px;bottom:max(12px,env(safe-area-inset-bottom));z-index:2147482000;background:var(--card-bg,#fff);color:var(--fg,#201e1d);border:1.5px solid var(--line,#dcd3c4);border-radius:12px;padding:10px 12px;font-size:.85rem;line-height:1.4;box-shadow:0 8px 24px rgba(0,0,0,.12);}
`;
let styled = false;
function ensureStyle(doc) {
  if (styled) return;
  styled = true;
  const s = doc.createElement('style');
  s.textContent = STYLE;
  doc.head.appendChild(s);
}

let maskEl = null;
let releaseMaskInert = null;
let tipEl = null;
let uiHooks = { openListen: null, openLiveCaption: null };

export function bind(hooks) {
  uiHooks = Object.assign({}, uiHooks, hooks || {});
}

function hideReceipt() {
  if (releaseMaskInert) { releaseMaskInert(); releaseMaskInert = null; }
  if (maskEl && maskEl.parentNode) maskEl.parentNode.removeChild(maskEl);
  maskEl = null;
}
function hideTip() {
  if (tipEl && tipEl.parentNode) tipEl.parentNode.removeChild(tipEl);
  tipEl = null;
}

function showTip() {
  const doc = document;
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

async function onDismiss() {
  hideReceipt();
  const st = await readState();
  if (st.status !== 'shown') return;
  const snap = TelemetrySession.homeProbeSnapshot();
  try { TelemetrySession.grantReceipt(receiptProps('dismissed', st, snap)); } catch (_) {}
  await writeState({ status: 'dismissed' });
}

async function onCta(surface) {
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
  try {
    if (surface === 'live_caption' && typeof uiHooks.openLiveCaption === 'function') {
      uiHooks.openLiveCaption();
    } else if (typeof uiHooks.openListen === 'function') {
      uiHooks.openListen();
    }
  } catch (_) {}
}

function showReceiptCard() {
  const doc = document;
  ensureStyle(doc);
  hideReceipt();
  const mask = doc.createElement('div');
  mask.className = 'gf-mask';
  mask.setAttribute('role', 'presentation');
  const card = doc.createElement('div');
  card.className = 'gf-card';
  card.setAttribute('role', 'dialog');
  card.setAttribute('aria-labelledby', 'gf-receipt-title');
  const title = doc.createElement('h2');
  title.id = 'gf-receipt-title';
  title.className = 'gf-title';
  title.textContent = t('grant_receipt_title', 'Free credit is ready');
  const body = doc.createElement('p');
  body.className = 'gf-body';
  body.textContent = t('grant_receipt_body',
    'Your trial credit is claimed. Try a real mic start with Listen or Live captions — opening a page alone does not count as success. Device and mic confirmation still come first; nothing auto-starts.');
  const actions = doc.createElement('div');
  actions.className = 'gf-actions';
  const cta1 = doc.createElement('button');
  cta1.type = 'button';
  cta1.className = 'gf-cta';
  cta1.textContent = t('grant_receipt_cta_listen', 'Start first Listen');
  cta1.addEventListener('click', () => { onCta('listen'); });
  const cta2 = doc.createElement('button');
  cta2.type = 'button';
  cta2.className = 'gf-cta2';
  cta2.textContent = t('grant_receipt_cta_live_caption', 'Start first Live captions');
  cta2.addEventListener('click', () => { onCta('live_caption'); });
  const dismiss = doc.createElement('button');
  dismiss.type = 'button';
  dismiss.className = 'gf-dismiss';
  dismiss.textContent = t('grant_receipt_dismiss', 'Not now');
  dismiss.addEventListener('click', () => { onDismiss(); });
  actions.append(cta1, cta2, dismiss);
  card.append(title, body, actions);
  mask.appendChild(card);
  mask.addEventListener('click', (e) => { if (e.target === mask) onDismiss(); });
  doc.body.appendChild(mask);
  maskEl = mask;
  releaseMaskInert = acquireModalInert(mask, { trapTab: true, trapEl: card, onEscape: () => onDismiss() });
  try { dismiss.focus(); } catch (_) {}
}

// ── 主路径 ────────────────────────────────────────────────────────────────
let considerFlight = null;

export async function afterSilentClaim(claimed, opts) {
  // reused=true：不出回执，也不补发本路径事件（令文锁定）。
  if (!claimed || claimed.reused) return { skipped: 'reused' };
  if (considerFlight) return considerFlight;
  const cur = await readState();
  if (cur.translate_ok) return { skipped: 'translate_ok' };
  // 本安装已走过 shown/suppressed/companion/done/dismissed/pending → 不再二次出示。
  if (cur.status && cur.status !== 'idle') {
    return { skipped: 'already_' + cur.status };
  }

  const receipt_id = cur.receipt_id || TelemetrySession.newReceiptId();
  await writeState({ status: 'pending', receipt_id, eligibility: '', surface: '' });
  const forcedSnap = opts && opts.snap;

  considerFlight = (async () => {
    try {
      // 出示带 CTA 的回执前，先等这次首页探测（令文锁定未决项 1）。
      // opts.snap 仅供单测注入（与产品路径的 waitHomeProbe 同形）。
      const snap = forcedSnap || await TelemetrySession.waitHomeProbe(8000);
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
        return { action: 'suppressed', eligibility: 'gate_suppressed', receipt_id };
      }

      // eligible：出示带 CTA 的回执。
      try {
        TelemetrySession.grantReceipt(receiptProps('shown', st, snap));
      } catch (_) {}
      await writeState({ status: 'shown' });
      try { showReceiptCard(); } catch (_) {}
      return { action: 'shown', eligibility: 'eligible', receipt_id };
    } finally {
      considerFlight = null;
    }
  })();
  return considerFlight;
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
  // finished ≠ 永久停掉；若尚未 translate_ok，状态保持 companion 已结束但不再二次 started。
  // 下一次 translate_ok 会发 stopped_after_ok 并标 done。
}

export async function onTranslateOk(surface) {
  const st = await readState();
  if (st.translate_ok) return;
  const next = await writeState({ translate_ok: true, status: 'done' });
  hideTip();
  hideReceipt();
  // 只在本旅程曾进入陪跑时发 stopped_after_ok（有 receipt_id + companion/shown 过）。
  if (!next.receipt_id) return;
  if (st.status !== 'companion' && st.status !== 'done' && st.surface === '') {
    // 用户从未点 CTA：仍标记 translate_ok，不再出示；不发 companion 事件。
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
  hideReceipt();
  hideTip();
  await sset({ [STORE_KEY]: emptyState() });
};

export default {
  bind, afterSilentClaim, onCompanionFinished, onTranslateOk, decideEligibility,
  _STORE_KEY, _readState, _writeState, _hideAll, _resetForTest,
};
