// src/app/shell-model.js — the app shell's imperative logic, moved VERBATIM from
// app/app.js (PR6a of the React migration, docs/domain-design.md §10).
//
// The React boundary in this PR is the DOM: AppShell.jsx renders the ten static
// sections inside <main id="app"> (text leaves left empty — the painters below
// write them, exactly as they wrote against the static HTML). Everything here is
// the shell's BEHAVIOUR — show(), the onboarding state machine, the ext banner,
// sign-in forms, deep links, sync — untouched so the test anchors that grep these
// bytes keep asserting the same invariants (their read() paths move in the same
// PR; the PR description carries the anchor table).
//
// Two deliberate movements, both declared in the PR description:
//   · the #quick fork (AppQuick.boot(); return) lives in main.jsx now — it must
//     run AFTER the React mount, because quick.js clones its language dropdown
//     from the static #target-lang options (quick-model.js boot), which only exist once
//     AppShell is on the page. The mount is side-effect-free (html.quick-mode CSS
//     hides #app; nothing opens idb or sends telemetry before the fork).
//   · the MTTelemetry.init tail lives at the end of main.jsx — it ran outside the
//     IIFE there, it runs outside bootShell() here.
//
// One mechanical rewrite, semantics-preserving: bare/window MT_* globals become
// Registry.* reads (src/lib/registry.js — the only place src/ may touch the
// window.MT_* registries; test/src-boundaries.test.js enforces this). Call-time
// getters return null/[] where the bare global was undefined, which is exactly
// the falsy the `typeof MT_BACKEND !== 'undefined'` guards branched on. MTTelemetry
// has no underscore — it stays a bare global that resolves to window, as before.
//
// The bridge surface moved in PR9: the four window-level ABI names (show /
// __mtAppleResult / __mtWebAuthResult / __mtDeepLink) are hung by
// native-bridge.installBridgeGlobals() (main.jsx, before the #quick fork) and
// this file SUBSCRIBES via NativeBridge.onNative — the hand-rolled pending
// replays (webauth/apple) are gone, and the deeplink one PR6a had dropped on
// the floor is back via the bridge's hold-and-replay (native-bridge.js header).

import Registry from '../lib/registry.js';
import NativeBridge from '../lib/native-bridge.js';
import PageText from '../lib/i18n.js';
import settingsModel from './settings-model.js';
import { parseAgentDeepLink } from '../../agent/parse.js';
import { presentAgentDeepLink } from './agent-face.js';
import { deviceBridgeHost } from './device-bridge-host.js';
import * as FirstRun from './firstrun.js';   // 首屏三段式的纯判定（#532）
import * as PackProgress from './pack-progress.js';
import * as ASRQuota from './asr-quota.js';   // 识别语言名额的本机记忆（第 5 轮 A / 改稿 H）
import * as TelemetrySession from './telemetry-session.js';   // BEL-223/225/226 的冷启会话
import * as GrantFirstValue from './grant-first-value.js'; // BEL-342 领额回执+陪跑
import * as PackPending from './pack-pending.js';   // BEL-269：首页「语言包未就绪」的共享真值
import { withUtm } from '../shared/utm.js'; // BEL-155 官网外链 UTM
import * as Quota from '../shared/quota.js'; // BEL-354：登出/删号清内存额度缓存
import { detectAccountSwitch, clearGrantAfterSignOut, clearGrantAfterDelete } from '../shared/account-cleanup.js'; // BEL-354：双端共享账号清理
import { createAppleFailureUi, classifyAppleResult } from './apple-native.js'; // BEL-272 原生 Apple 失败出口
// BEL-226/268 的下载单元遥测（start → ok/fail + 失败 code 表）。抽到 pack-unit.js
// 是因为 listen-model 的两处裸 ensureVad 也要用同一份契约；这里 re-export 保持
// shell-model 的既有出口（测试与调用点都从 ShellModel.reportPackUnit 读）。
import { reportPackUnit, packFailCode, packSourceFromSpec, packSizeFromSpec, packTierFromAttempts, createVadRepairBudget } from './pack-unit.js';
import { packRetryShared, packFailureReason, packAutoRetryAllowed, isPackRetryCapCode } from './pack-retry-policy.js';   // BEL-326 / BEL-434
import { acquireModalInert } from '../shared/modal-inert.js';
import { TOP_SECTIONS, hideAllSections, showOnlySection } from './sections.js';
import * as MacUpdate from './mac-update.js';
export { reportPackUnit };

// BEL-197: Google provider callbacks land on `scheme://auth` (intl `belliedmonkey`,
// CN `belliedmonkeycn`). On macOS the native side now opens the system default
// browser, so there is no `webauth-result` any more — this deeplink is the only
// carrier. It must be taken before parseDeepLink, or host=`auth` becomes action
// `auth` and falls into the account branches with the code dropped (the 11-04
// deadlock, with `auth` instead of `oauth`).
export const GOOGLE_AUTH_WAIT_MS = 5 * 60 * 1000;

// BEL-423: Developer ID direct macOS DMG builds cannot carry the restricted
// `com.apple.developer.applesignin` entitlement (Apple strips it from
// MAC_APP_DIRECT profiles). The Swift host injects `window.__mtDistributionChannel
// = 'direct'` ONLY when Info.plist carries MTDistributionChannel=direct, so
// direct builds route Sign in with Apple through the system browser Web OAuth
// + `belliedmonkey://auth` PKCE deeplink (identical to macOS Google).
// Mac App Store and iOS builds never set this flag and stay on native Apple.
export function isDirectMacDist(win) {
  const g = win !== undefined ? win : (typeof window !== 'undefined' ? window : null);
  return !!(g && g.__mtDistributionChannel === 'direct');
}

// BEL-290：settings_open.surface 的推导。App 只有一个打开设置页的漏斗
// （openSettings），锚点回答「他是从哪条路进来的」：
//   无锚点                    → app_home（首页齿轮 / 继续设置卡）
//   sec-engines / set-pack-manage / sec-account
//                             → app_onboard（首启引导的三个深链落点）
//   其余控件锚点              → app_feature（正常使用中的设置项）
// 不在表里的锚点按 app_feature 处理：那仍然是「从某个功能处打开设置」，不是首页。
const SETTINGS_ONBOARD_ANCHORS = ['sec-engines', 'set-pack-manage', 'sec-account'];
const SETTINGS_FEATURE_ANCHORS = ['engine', 'tts-engine', 'notes-provider', 'quick-setup-card'];
export function settingsSurfaceFor(anchorId) {
  const a = String(anchorId || '');
  if (!a) return 'app_home';
  if (SETTINGS_ONBOARD_ANCHORS.indexOf(a) >= 0) return 'app_onboard';
  if (SETTINGS_FEATURE_ANCHORS.indexOf(a) >= 0) return 'app_feature';
  // 其余可见控件（例如 g-quick）也是功能面入口；未来新增锚点不需要改这张表。
  return 'app_feature';
}

// ── BEL-269：首启包失败后的唯一一条前进路 ────────────────────────────────
// 首启包屏仍是硬门（成功路径不变），但下载**失败**后不能再只剩「重试」：一次自动
// 重试（固定退避，仅一次）之后，如果仍然失败，除了手动「重试」还要给「稍后补包，
// 先进入」。跳过写的就是同一个 `listenPacksDone` —— 下次冷启动 FirstRun.step()
// 直接判 home，不会再把用户按回这一屏。
export const PACKS_DONE_KEY = 'listenPacksDone';
// 与 listenPacksDone 分开：done 说「包屏不再拦」，skipped 说「是跳过进来的、包还没齐」。
// 前者决定路由，后者只决定首页横幅 / 入口灰态；绝不拿 skipped 去反向改路由。
export const PACKS_SKIPPED_KEY = PackPending.PACKS_SKIPPED_KEY;
// BEL-326：自动再跑只留给 network/offline/http，间隔钉死 5s（票面建议 5–10s）。
// 冷却阶梯与 24h 上限在 pack-retry-policy.js；这里只保留「恰好一次」的循环上限。
export const PACK_AUTO_RETRY_DELAY_MS = 5000;
export const PACK_AUTO_RETRY_ATTEMPTS = 2;
// 失败原因里的「系统不支持」只用于文案分流。常量名与 reason 比较分开写，是为了
// 不与 R7 的结构门（它禁止 probePacks 读 `reason === 'unsupported'`）混淆。
const PACK_REASON_UNSUPPORTED = 'unsupported';
// 遥测 pack_kind 仍是 'asr'；这里用常量只是为了让 BEL-226 的结构门能稳定看向
// 真正下载 ASR 的那个单元，而不是「系统不支持」的另记分支。
const PACK_KIND_ASR = 'asr';

// 只有「用户手势」或「网络恢复」能开始一轮包下载。心跳 / 重绘 / 语言切换这类重入
// 必须在这里被挡掉 —— 它们可能每秒发生，而一次真实下载是昂贵的系统动作。
// skipped 之后仍允许用户主动重试（设置 › 语言包），但绝不允许后台自己再跑一次。
//
// BEL-326：来源闸之后再加两道，不替换原判据：
//   · autoWindow —— 失败与自动再跑之间（5s）不接受用户手势，连点不能叠成并发下载；
//   · retryGate  —— 冷却 / 24h 上限（按 pack_id 算，见 pack-retry-policy.js）。
export function packAttemptAllowed(state) {
  const s = state || {};
  if (s.busy) return false;
  if (s.autoWindow) return false;
  if (s.skipped && s.source !== 'user') return false;
  if (s.source !== 'user' && s.source !== 'resume') return false;
  if (s.source === 'user' && s.retryGate && s.retryGate.ok === false) return false;
  return true;
}

// 首屏判定的唯一纯函数（paintFirstRun 用它，重绘/心跳也用它）。抽出来是为了让
// 「跳过之后再画 N 次仍停在首页」能在测试里被直接断言，而不是靠读 DOM 猜测。
// 包屏/下载/完成态会主动回来（用户正在管理包），其余一律由 FirstRun.step 判。
export function firstRunScreenFor(input) {
  const i = input || {};
  if (!i.session) return 'login';
  if (i.packsManage) return 'packs';
  if (i.packPhase === 'done' || i.packPhase === 'downloading' || i.packPhase === 'waiting') return 'packs';
  const step = FirstRun.step({
    loggedIn: true,
    packsDone: !!i.packsDone,
    asrPack: !!i.asrPack,
    ttsPack: !!i.ttsPack,
    basePack: !!i.basePack,
  });
  return step === 'packs' ? 'packs' : 'home';
}

// 首页横幅的开关（纯判据在 pack-pending.js；这里只做一次 re-export，测试与画布读同一份）。
export function packsBannerView(input) {
  return PackPending.packsBannerState(input);
}

// 跑一遍下载，失败后**只**再试一次；两次之间等 delayMs。没有循环上限之外的路径
// （attempts 恒为 2），所以不可能无限重试。返回最后一次成功值，两次都失败则抛最后
// 一个错误（调用方据此画失败态）。shouldContinue 让调用方在第二次尝试前再确认一次
// 「这一轮还是当前这一轮」—— 心跳/重绘/手动切走都不能续跑一轮旧下载。
//
// BEL-326：第二次尝试不再无条件发生。shouldRetry 默认为 packAutoRetryAllowed ——
// 只有 network/offline/http 可以自动再跑；timeout / hash/sha / load/other /
// disk / unsupported 都停在第一次。onAttempt / onRetry 让调用方把「这次是用户还是
// 自动」记进按 pack_id 的策略，并在 5s 窗口内拒绝用户连点。
// BEL-364 P2-2：首启包两条独立下载链并行编排 —— HTTP（基础 VAD/LID + 离线朗读 TTS）与
// Apple 系统识别包（SpeechAnalyzer / MobileAsset）彼此不争通道，且各自写不同行与就绪位。
// 任一链先败立刻向调用方抛错（不在 HTTP 秒败时干等 120s 系统包超时），同时吞掉另一链迟到的
// rejection，防止 Node/WebKit 泄漏 unhandledRejection。
export async function runParallelPackChains(httpChainFn, asrChainFn) {
  const httpP = Promise.resolve().then(() => httpChainFn());
  const asrP = Promise.resolve().then(() => asrChainFn());
  httpP.catch(() => {});
  asrP.catch(() => {});
  await Promise.all([httpP, asrP]);
}

export async function runPackAttempts(run, opts) {
  const o = opts || {};
  const limit = (Number.isFinite(o.attempts) && o.attempts > 0)
    ? Math.floor(o.attempts) : PACK_AUTO_RETRY_ATTEMPTS;
  const delayMs = (Number.isFinite(o.delayMs) && o.delayMs >= 0)
    ? o.delayMs : PACK_AUTO_RETRY_DELAY_MS;
  const sleep = typeof o.sleep === 'function'
    ? o.sleep : (ms) => new Promise((r) => setTimeout(r, ms));
  const shouldRetry = typeof o.shouldRetry === 'function'
    ? o.shouldRetry : (e) => packAutoRetryAllowed(e);
  let last = null;
  for (let attempt = 1; attempt <= limit; attempt++) {
    if (typeof o.onAttempt === 'function') {
      try { o.onAttempt(attempt); } catch (_) { /* 记账失败不挡下载 */ }
    }
    try {
      return await run(attempt);
    } catch (e) {
      last = e;
      if (attempt >= limit) break;
      // 先问「这个原因还该不该有第二次」，再问「这一轮还在不在」：hash/timeout
      // 不该等退避，心跳/重绘也不该把旧轮次续上。
      if (!shouldRetry(e, attempt + 1)) break;
      if (typeof o.shouldContinue === 'function' && !o.shouldContinue(attempt + 1)) break;
      if (typeof o.onRetry === 'function') {
        try { o.onRetry(attempt, e, delayMs); } catch (_) { /* 进度文案失败不挡重试 */ }
      }
      await sleep(delayMs);
    }
  }
  throw last || new Error('pack-download-failed');
}

// 失败态该露哪些出口。retry 是既有 #packs-go（文案仍是「重试」），skip 是
// #packs-skip；下载中 / 管理屏 / 完成态都不露，避免把失败出口带进别的步骤。
export function packsFailureActions(state) {
  const s = state || {};
  const blocked = !!s.busy || !!s.manage
    || s.phase === 'done' || s.phase === 'downloading' || s.phase === 'waiting';
  const failed = !!s.failed && !blocked;
  return { retry: failed, skip: failed };
}

// 失败后「稍后补包，先进入」：先落 skip（同一个 listenPacksDone），再进首页。
// 落盘失败也放行 —— 卡在包屏是最坏结果；能不卡住比多一次探包重要。
export async function skipPacksToHome(deps) {
  const d = deps || {};
  let persisted = false;
  try {
    if (typeof d.persist === 'function') persisted = !!(await d.persist());
  } catch (_) { persisted = false; }
  try {
    if (typeof d.enterHome === 'function') await d.enterHome({ persisted });
  } catch (_) { /* 进首页失败由调用方的界面兜底 */ }
  return { persisted };
}

// BEL-226 的单次下载单元上报已抽到 pack-unit.js（listen-model 的两处裸 ensureVad
// 也要用同一份 start → ok/fail 契约）；这里只保留 re-export，见文件顶部。

// Only the exact provider callback belongs here. `://oauth/mcp/callback` is
// handled earlier and is NOT this shape; `isOAuthCallback('belliedmonkey://auth')`
// must stay false (MCP must not steal Google).
export function providerAuthFromUrl(raw) {
  try {
    const u = new URL(String(raw || ''));
    if (u.protocol !== 'belliedmonkey:' && u.protocol !== 'belliedmonkeycn:') return null;
    const host = String(u.hostname || '').toLowerCase();
    const path = String(u.pathname || '').replace(/\/+$/, '');
    if (host !== 'auth' && path !== '/auth') return null;
    const code = u.searchParams.get('code');
    const state = u.searchParams.get('state') || u.searchParams.get('st');
    const error = u.searchParams.get('error');
    return {
      code: code ? String(code) : '',
      state: state ? String(state) : '',
      error: error ? String(error) : '',
    };
  } catch (_) { return null; }
}

// One route decision, testable without a DOM. The boot listener supplies the real
// device host / Google flow; the order here is the load-bearing part: MCP first
// (BEL-188), Google auth second. Anything else returns 'deeplink' and is parsed by
// the caller AFTER this function, so `://auth` can never fall through to
// applyDeepLink's account branches.
export function routeDeepLink(raw, deps) {
  const d = deps || {};
  try {
    if (d.isOAuthCallback && d.isOAuthCallback(raw)) {
      try {
        const p = d.handleOAuthCallback(raw);
        if (p && typeof p.catch === 'function') p.catch(() => {});
      } catch (_) { /* fall through to the existing routes */ }
      return 'oauth';
    }
  } catch (_) { /* fall through to the existing routes */ }
  const auth = providerAuthFromUrl(raw);
  if (auth) {
    try {
      const p = d.finishProviderAuth(auth);
      if (p && typeof p.catch === 'function') p.catch(() => {});
    } catch (_) { /* the flow reports its own failure; never fall into applyDeepLink */ }
    return 'provider-auth';
  }
  return 'deeplink';
}

// The Google flow's single settle point. Both carriers feed it: the iOS
// `webauth-result` sheet result and the macOS `://auth` deeplink. Keeping one
// function is what makes "code only works once" and "busy is unlocked exactly
// once" true on both platforms — do not add a second exchange down there.
export function createGoogleAuthFlow(options) {
  const o = options || {};
  const auth = o.learnAuth;
  const setBusy = o.setBusy || (() => {});
  const onPending = o.onPending || (() => {});
  const say = o.say || (() => {});
  const setTimeoutFn = o.setTimeout || ((fn, ms) => setTimeout(fn, ms));
  const clearTimeoutFn = o.clearTimeout || ((id) => clearTimeout(id));
  const waitMs = Number(o.waitMs) > 0 ? Number(o.waitMs) : GOOGLE_AUTH_WAIT_MS;
  let active = null;
  let activeProvider = 'google';
  let seq = 0;
  let lastSettledKey = '';

  const safe = (fn, ...args) => { try { return fn(...args); } catch (_) { return undefined; } };
  const keyOf = (r) => (r && r.code) ? String(r.code) + '\n' + String(r.state || '') : '';
  const clearTimer = (a) => {
    if (a && a.timer != null) { try { clearTimeoutFn(a.timer); } catch (_) {} a.timer = null; }
  };
  const rotateVerifier = () => {
    try { Promise.resolve(o.prepare && o.prepare()).catch(() => {}); } catch (_) {}
  };
  const settleUi = (a, busy) => {
    clearTimer(a);
    if (a) a.settled = true;
    if (active === a) active = null;
    safe(setBusy, busy);
    safe(onPending, false);
  };

  function begin(provider) {
    if (active && !active.settled) {
      clearTimer(active);
      active.settled = true;
    }
    activeProvider = String(provider || 'google');
    const a = { id: ++seq, provider: activeProvider, settled: false, timer: null };
    active = a;
    safe(setBusy, true);
    safe(onPending, true);
    if (waitMs > 0) {
      a.timer = setTimeoutFn(() => {
        if (active !== a || a.settled) return;
        // A closed browser tab is not a canceled session; this is only a backstop.
        settleUi(a, false);
        safe(say, o.timeoutText ? o.timeoutText() : '', true);
        rotateVerifier();
      }, waitMs);
    }
    return a;
  }

  function cancel() {
    const a = active;
    if (!a || a.settled) return false;
    settleUi(a, false);
    safe(say, '');
    // The old verifier must not remain usable for a callback the user no longer
    // wants; rotating it also gives the next click a fresh challenge.
    rotateVerifier();
    return true;
  }

  async function finish(result) {
    let r = result || { error: 'no_callback' };
    const k = keyOf(r);
    if (!active || active.settled) {
      if (k && lastSettledKey === k) return null;   // a second carrier for the same code
      begin(activeProvider);                        // cold start / relaunch: finish the persisted transaction
    }
    const a = active;
    if (!a) return null;
    const provider = a.provider || activeProvider || 'google';
    if (k) lastSettledKey = k;
    clearTimer(a);
    a.settled = true;
    active = null;
    safe(onPending, false);
    safe(o.diag, r, provider);

    const error = String(r.error || '');
    if (error) {
      safe(setBusy, false);
      if (error === 'canceled' || error === 'access_denied') { safe(say, ''); return null; }
      safe(o.noteNative, error, provider);
      safe(say, o.failedText ? o.failedText() : '', true);
      return null;
    }
    if (!r.code) {
      safe(setBusy, false);
      safe(o.noteNative, 'no_code', provider);
      safe(say, o.failedText ? o.failedText() : '', true);
      return null;
    }

    safe(say, o.verifyingText ? o.verifyingText() : '');
    let session = null;
    try {
      session = await auth.completeProviderSignIn({ code: r.code, state: r.state || undefined });
    } catch (err) {
      safe(setBusy, false);
      safe(say, o.humanError ? o.humanError(err) : '', true);
      rotateVerifier();
      return null;
    }
    // BEL-223：登录成功的那一刻记 auth_ok（匿名）+ 第一方窄口。fire-and-forget ——
    // noteAuthOk 自己吞错，绝不把登录/后面的 show()/doSync() 拖住。
    safe(o.noteAuthOk, session, provider);
    try {
      await o.show(session);
      await o.doSync();
    } catch (err) {
      safe(setBusy, false);
      safe(o.notePostLogin, err, provider);
      safe(say, o.humanError ? o.humanError(err) : '', true);
      return null;
    }
    // The signed-out screen is usually gone by now, but a deeplink-only flow must
    // still release every entry (the acceptance asserts busy is false). This is a
    // no-op once show() hid the section.
    safe(setBusy, false);
    return session;
  }

  return {
    begin,
    cancel,
    finish,
    provider: () => activeProvider,
    isPending: () => !!(active && !active.settled),
  };
}

// BEL-230：换号即失效上一账号令牌。
//
// 四条登录路径（Apple / Google / 邮箱 OTP / 邮箱密码）最后都进 show(session)，
// 所以「账号真的变了」只在这里判一次。同一账号重复登录（userId 没变）不触发 ——
// 那一次 claim 已经由 _autoClaimed 的 single-flight 挡掉，不重复领。
export function accountSwitched(prev, next) {
  return detectAccountSwitch(prev && prev.userId, next && next.userId);
}

// 换号串行步骤：清三槽 → 重新 claim。做成依赖注入的单个 async 函数，是为了让
// 「三步之间不插队」可被单测钉住，而不是靠读源码猜顺序。deps：
//   read()            读当前设置（至少含三槽 + grantTail）
//   clear(settings)   算清理 patch —— 生产是 LearnGrant.clearForAccountSwitch
//   write(patch)      一次落盘；必须在 claim 之前完成
//   enabled()         这个 flavor 有没有额度这条路
//   claimAndApply(o)  共用领取层（settingsModel.claimAndApply，overwrite:false）
//
// **顺序即原子性**：清理是一笔 storage.set；它 resolve 之后，任何重新读设置的
// relay 请求都看不到旧 bmg_ 令牌。claim 失败也不回填旧槽 —— 失败的是「新令牌
// 没到」，不是「旧令牌还能用」。真正的网络请求串行化靠 _autoClaimed 这个
// 既有 single-flight 队列（见 switchAccountGrant），没有另造框架。
export function createAccountSwitch(deps) {
  const d = deps || {};
  return async function accountSwitch() {
    const cur = (await d.read()) || {};
    const oldTail = String(cur.grantTail || '');
    const clear = d.clear(cur) || { writes: {}, marks: {} };
    await d.write(Object.assign({}, clear.writes, clear.marks));
    if (typeof d.enabled === 'function' && !d.enabled()) return { cleared: true, claimed: false };
    // replaceKeyTail 显式给**旧尾号**：三槽刚被清空，plan() 不能再指望
    // settings.grantTail 还在；而这三槽本来就是上一账号的额度，新令牌可以直接盖。
    await d.claimAndApply({ overwrite: false, selfTest: false, replaceKeyTail: oldTail });
    return { cleared: true, claimed: true };
  };
}

// BEL-230 Q1：**退出登录**也走与换号同一份清理判据，不再用 `if (cur.grantTail)` 前置。
//
// 上一版只修了「同一页面里 A→B 直接换号」，而 UI 上真实的主路径是「A 退出 → 退到登录
// → B 登录」：三条退出路径都先 show(null)，B 登录时 prevSession 已是 null，
// accountSwitched() 返回 false，换号清理永远不启动。退出这一刻才是唯一能确定「A 的
// 令牌该失效」的时机，所以把清理收口到 show(null)。
//
// 判据必须用 clearForAccountSwitch（^bmg_ 前缀 + 旧尾号），不能用 activeIn 的尾号
// 命中：grantTail 丢了的时候尾号判不出来，一个字节都不会清，B 会继续用 A 的令牌。
// 用户自己粘的 key 不是 bmg_，一个字节都不动。
export function createSignOutClear(deps) {
  const d = deps || {};
  return async function signOutClear() {
    const cur = (await d.read()) || {};
    const clear = (typeof d.clear === 'function' ? d.clear(cur) : null) || { writes: {}, marks: {} };
    const patch = Object.assign({}, clear.writes || {}, clear.marks || {});
    // BEL-230 ACCEPT-1：退出保留领取记录（无令牌），换号仍清。
    // clearForAccountSwitch 同时服务换号与退出：换号必须清 grant（B 不该看到 A 的
    // 「领过/余额」），而退出只清令牌与余额缓存。grant 只有 hash 与时间，留着
    // status() 才是 signed_out（卡面说「余额保留着」），而不是 none（「登录之后
    // 可以领一份免费额度」）—— 后者与退出确认里的「余额保留」自相矛盾。
    delete patch.grant;
    if (Object.keys(patch).length) await d.write(patch);
    // TTS 的模块级 cfg 是第二份快照（extension/learn/tts.js），storage 清了它不会自己
    // 变；落盘后立刻重配，退出期间不会再用 A 的令牌朗读。
    if (typeof d.afterWrite === 'function') {
      try { await d.afterWrite(cur, patch); } catch (_) {}
    }
    return patch;
  };
}

// 1.23.3 第一优先级：登录页邮箱框回车即发验证码。
//
// 键盘弹出后盖住「发送验证码」，真人要先挪键盘、XCUITest 点击 isHittable=false，
// 换号/重登反复卡在这一步。用户令：回车直接触发发送，不新增按钮、不改视觉。
//
// 发送逻辑只留这一份：表单 submit 与邮箱框 Enter 都落到 submitEmailCode()。
// Enter 走 form.requestSubmit() 而不是直接调它 —— requestSubmit 会真的派发 submit
// 事件，于是 #signin-prompt 捕获阶段的出境单独同意闸（unchecked ⇒ stopImmediatePropagation）
// 仍然先跑，和点 #send 完全同一条路。
//
// 抽成工厂（不在 bootShell 的闭包里）是为了能在无 DOM 的 Node 套件里钉住
// 「两条路共用同一个发送函数」「发送中再回车只发一次」—— bootShell 本身要整页 DOM。
export function createEmailCodeSender(deps) {
  const d = deps || {};
  const {
    form, emailInput, sendButton, codeForm, codeInput, prompt,
    t, say, humanError, setLoginBusy, isLoginBusy, LearnAuth, setPendingEmail,
  } = d;

  async function submitEmailCode() {
    // in-flight 守卫：setLoginBusy(true) 是同步的，所以第二次回车/提交在这里就返回，
    // 不会在 await 期间再发一封。频率限制与「正在发送…」禁用态保持原样。
    if (isLoginBusy()) return;
    const email = emailInput.value.trim();
    if (!email) return;                       // 空邮箱：与原来的 submit 一致，不发
    // BEL-231：格式在客户端先拦。服务端对 `abc` 也会 400，但那条路已经发出一条
    // POST /auth/v1/otp，界面却只会说「验证码不对或已过期」——用户看到的因果是错的。
    // 判据是最小可用形状：本地部分 + @ + 域名 + 点 + 后缀；不做 RFC 级校验。
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      say(t('app_email_invalid', '邮箱格式不对'), true);
      return;
    }
    setLoginBusy(true);
    sendButton.textContent = t('app_sending', '正在发送…');
    say('');
    try {
      await LearnAuth.signIn(email);
      setPendingEmail(email);
      form.hidden = true;
      codeForm.hidden = false;
      prompt.classList.add('code-step');      // 验证码是第二屏，不往下堆
      codeInput.focus();
      say(t('app_code_sent', '验证码已发送，查收邮件。'));
    } catch (err) {
      say(humanError(err), true);
    } finally {
      setLoginBusy(false);
      sendButton.textContent = t('app_send', '发送验证码');
    }
  }

  function onEmailSubmit(e) {
    e.preventDefault();                       // 发送由我们自己走（与回车同一个函数）
    submitEmailCode();
  }

  function onEmailKeydown(e) {
    if (!e || e.key !== 'Enter' || e.isComposing) return;   // 输入法组词中的回车不算
    e.preventDefault();                       // 不让 WKWebView 再做一次不可靠的隐式提交
    form.requestSubmit();                     // 仍经过 submit 事件 → 同意闸 / 同一发送函数
  }

  function wire() {
    form.addEventListener('submit', onEmailSubmit);
    emailInput.addEventListener('keydown', onEmailKeydown);
  }

  return { submitEmailCode, onEmailSubmit, onEmailKeydown, wire };
}

export function bootShell() {
  const $ = (id) => document.getElementById(id);

  // BEL-326：冷却 / 24h 上限的唯一账本。listen-model 通过 packRetryShared() 拿同一个
  // 实例；状态已按安装落在 chrome.storage.local（重装即清空）。
  const packRetry = packRetryShared();

  // Declared up here, not beside the sign-in code: `show()` reads it and is defined
  // above that point, so a `let` further down would be a temporal-dead-zone trap
  // waiting for the first refactor that calls `show()` earlier.
  let currentSession = null;

  // BEL-223：登录/注册成功后的唯一上报口。fire-and-forget —— 第一方窄口失败只吞错，
  // 不阻塞登录（noteAuthOk 自己 catch；这里再包一层防 await 前抛）。
  function noteAuthOk(provider, session) {
    try {
      return TelemetrySession.noteAuthOk({
        provider,
        userId: session && session.userId,
        accessToken: session && session.accessToken,
        // BEL-223 2026-11-14：method 由登录响应里的 GoTrue 服务端时间戳当场判定，
        // 随 session 一起带到这里（不落存储）。methodResolved 明确告诉发送口
        // 「已经判过了」——即使 method 为空也不要再拿本机首见历史猜。
        method: session && session.authMethod,
        methodResolved: true,
      });
    } catch (_) { return null; }
  }

  // Same i18n as every other surface (interaction-spec 「界面语言」: no hardcoded
  // copy, anywhere). The bundle has carried MT_I18N_MESSAGES from the start — the
  // shim's getUILanguage hands it the system locale — so the app shell localizes
  // exactly like the extension pages do. The Chinese here is the FALLBACK argument
  // only, per the standing convention: a missing key must never blank the UI, and
  // the literal beside the key is what the translator's source of truth
  // (_locales/zh_CN) says. (PR9: PageI18n.t → PageText.t — src/ has left the
  // shared-byte i18n; test/src-boundaries.test.js pins the whitelist.)
  const t = (k, fb) => PageText.t(k, fb);

  // Cold start: both content sections stay hidden until show() finishes reading
  // settings and language packs. #app-boot-prep is outside those sections and is
  // the web content for that wait. It never carries a percent template.
  //
  // On Mac the titled window is already on screen before WebKit composites this
  // document, so this element is not the window's first frame. The native curtain
  // (app/native/boot-curtain.swift) is. These two frames only tell that curtain
  // it may leave: the first callback is before a paint, the second runs after
  // one has happened. Dropping the curtain any earlier uncovers the web view's
  // default white again.
  let bootPrepFrameWaited = false;
  function armBootPrep() {
    const el = $('app-boot-prep');
    if (!el || el.dataset.done) return;
    el.hidden = false;
    // Always the loading sentence. A percent template is never painted here,
    // including when the static fallback is still the only text in the element.
    el.textContent = t('listen_prep_loading', '正在读取设置与语言包…');
  }
  function retireBootPrep() {
    const el = $('app-boot-prep');
    if (!el) return;
    el.hidden = true;
    el.dataset.done = '1';
  }
  function signalBootCurtainPainted() {
    const el = $('app-boot-prep');
    if (!el || el.hidden) return;
    const text = String(el.textContent || '').replace(/\s+/g, ' ').trim();
    // A percent mark means a download template. The curtain stays up rather
    // than uncovering that, or uncovering an empty line.
    if (!text || text.indexOf('%') !== -1) return;
    try {
      const w = (typeof window !== 'undefined') ? window : null;
      const handlers = w && w.webkit && w.webkit.messageHandlers;
      const curtain = handlers && handlers.mtBootCurtain;
      if (curtain) curtain.postMessage('painted');
    } catch (_) {}
  }
  function waitBootPrepFrame() {
    if (bootPrepFrameWaited) return Promise.resolve();
    bootPrepFrameWaited = true;
    armBootPrep();
    return new Promise((resolve) => {
      const raf = (typeof requestAnimationFrame === 'function')
        ? requestAnimationFrame
        : (fn) => setTimeout(fn, 0);
      raf(() => raf(() => {
        signalBootCurtainPainted();
        resolve();
      }));
    });
  }
  armBootPrep();

  const say = (msg, isErr) => {
    const el = $('status');
    el.textContent = msg || '';
    el.classList.toggle('err', !!isErr);
  };

  // Never show a raw provider string to a user. `auth.js` and `sync.js` attach `code`
  // precisely so callers can decide the wording, and "AuthApiError: Token has expired
  // or is invalid" is not wording — it is a stack trace with a sentence around it.
  function humanError(e) {
    const offline = () => t('app_offline', '连不上服务器，检查网络后重试。');
    const codeBad = () => t('app_code_bad', '验证码不对或已过期，重新试一次。');
    const code = e && e.code;
    if (code === 'network' || code === 'offline') return offline();
    if (code === 'invalid_credentials') return t('app_pw_bad', '邮箱或密码不对，重新试一次。');
    if (code === 'signed_out') return codeBad();
    // 归属闸的两个 code（sync.js 的 ownerGate）。没有这两行时它们会以**英文 code
    // 原文**出现在状态行 —— 下面那个 `return msg` 是兜底，不是文案。
    if (code === 'owner_mismatch') {
      return t('app_owner_mismatch', '这台设备上的学习库属于另一个账号。用原来那个邮箱登录，或在扩展的设置里清除本机数据后重来。');
    }
    if (code === 'pkce_missing') {
      return t('sync_err_pkce_missing', '这次登录没能接上 —— 中途换了浏览器、或清过数据。回到这一页重新点一次登录就行。');
    }
    if (code === 'pkce_state') {
      return t('sync_err_pkce_state', '这次登录的来源对不上，已经停下了。请重新点一次登录。');
    }
    if (code === 'storage_error') {
      return t('sync_err_storage', '读不到本机存储，这一步暂时做不了。重开这一页再试；如果一直这样，请把这条信息告诉我们。');
    }
    if (code === 'owner_unknown') {
      return t('app_owner_unknown', '这台设备上的学习库有归属，但现在没有登录。登录之后才能继续同步。');
    }
    // 这三个 App 侧同样会撞到（配额尤其：App 也推复习记录）。前两句与扩展逐字共用
    // 同一个键 —— 它们的措辞与在哪个界面无关，抄第二份只会漂。
    if (code === 'quota') return t('sync_err_quota', '云端空间已满，新内容暂时不再上传（本机不受影响）。清理已掌握的卡可以腾出空间。');
    if (code === 'rate_limited') return t('sync_err_rate', '验证码发得太频繁了，等几分钟再试。');
    // 升级的对象在两个界面上不是同一个东西（那边是扩展，这里是 App），所以这一句
    // 必须有自己的键。
    if (code === 'enc_unsupported') return t('app_err_upgrade', '云端有这个版本还读不了的内容（可能来自更新版本的扩展）。请升级 App 后再同步——那些内容没有丢，只是暂时读不了。');
    // ── 免费额度（§8.10）。七句与扩展**逐字共用同一批键** —— 措辞与在哪个界面
    // 无关，抄第二份只会漂（enc_unsupported 那种「升级的对象两边不是一个东西」
    // 才需要各自的键）。
    if (code === 'credit_exhausted') return t('grant_err_exhausted', '免费额度已经用完了。你可以填一把自己的 key 继续用（一把通吃翻译、朗读、转写），或者到社群里问问。');
    if (code === 'grant_unavailable') return t('grant_err_unavailable', '不是你用完了 —— 是我们这边的免费额度池空了，正在补。先用自己的 key，或者稍后再来。');
    if (code === 'grant_misconfigured') return t('grant_err_misconfigured', '免费额度这条路我们这边配错了，已经记下。这不是你的问题；先用自己的 key。');
    if (code === 'grant_revoked') return t('grant_err_revoked', '这份免费额度已经停用了（退出登录或删除账号会停用它）。重新登录同一个账号就会回来，余额不变。');
    if (code === 'grant_invalid') return t('grant_err_invalid', '这份免费额度认不出来了。到设置里重新领一次。');
    if (code === 'model_not_allowed') return t('grant_err_model', '免费额度只能用它指定的那个模型。你在「分项」里改过模型 —— 改回去，或者填一把自己的 key。');
    if (code === 'busy') return t('grant_err_busy', '这会儿请求太密了，等几秒再试。');
    if (code === 'auth') return t('auth_err_key', '服务商拒绝了这把 key（HTTP 401/403）。检查 key 是否填对、有没有这个模型的权限。');
    const msg = String((e && e.message) || e);
    if (/invalid login credentials/i.test(msg)) return t('app_pw_bad', '邮箱或密码不对，重新试一次。');
    if (/expired|invalid|otp/i.test(msg)) return codeBad();
    if (/network|fetch|load failed/i.test(msg)) return offline();
    // 兜底**绝不把服务端原文甩给用户**（那一句多半是英文的 GoTrue 串，如 "Validation failed" /
    // "User already registered"）。2026-10-02（用户）：表外 code 走这里 —— 复用 App 已有的
    // 「登录没能完成」那句（12 语种已在位），不新造文案。
    // ⚠️ 它是 Apple 专用措辞（「改用下面的邮箱或手机号」在登录屏上任何一条路都成立，
    // 但「Apple 登录」这个前缀对 Google / 邮箱那条路不准）。等设计门出稿换成一条通用句。
    return t('app_apple_failed', 'Apple 登录没能完成。可以改用下面的邮箱或手机号。');
  }

  // BEL-231（215 验收）：登录按钮的标签是命令式写的，启动时按**系统**语言画一次；
  // 存储里的 uiLang（英文界面）是在 applyStoredUiLang → paintStatic 之后才生效的。
  // 不在这里补画，英文界面就会一直停在启动时的中文兜底（实测 en 表有译文也不生效）。
  function paintProviderLabels() {
    const a = $('btn-apple-label');
    if (a) a.textContent = t('sync_with_apple', '用 Apple 登录');
    const g = $('btn-google-label');
    if (g) g.textContent = t('sync_with_google', '用 Google 登录');
  }

  function paintStatic() {
    paintProviderLabels();
    paintMacUpdateBanner();
    // 产品名也是要本地化的一句（`action_title`，12 个语种都有）。它原来是 index.html 里
    // 一段**写死的 h1**：没有 id、没有 data-i18n，于是谁都重画不到它 —— 界面语言切成
    // English、系统语言也切成英文之后，整屏只剩这四个字还是中文（2026-09-25 用户当场指出）。
    $('app-brand').textContent = t('action_title', '大肚猴翻译');
    // 顶栏品牌（2026-10-02）：账号行收进 44×44 圆键后，顶栏左侧只留品牌。
    $('acct-brand').textContent = t('action_title', '大肚猴翻译');
    // 屏 1 的主句讲 **App 自己的卖点**（2026-10-01 用户裁定）：原来那句「你在浏览器里读到的句子，
    // 会同步到这里来复习」把 App 写成扩展的下游 —— 而「边听边翻 + 设备上识别」是扩展
    // 给不了的。卡内那句同理：登录换来的是额度与两个设备包，不是「替扩展做同步」。
    // 末句按改稿 4（E9 第二句）：免费额度那条路上文字会经我们的服务器转发，所以不能写
    // 「只在设备上处理」；两条路分开说，并写明不保存文字。
    $('lede').textContent = t('app_lede', '视频、对话、文档 —— 边听边翻，声音在你的设备上识别。识别出的文字会发去翻译：自己配了 key 时直接发给你配的服务商；用免费额度时经我们的服务器转发，不保存文字。');
    $('email-label').textContent = t('app_email_label', '邮箱');
    $('send').textContent = t('app_send', '发送验证码');
    $('code-label').textContent = t('app_code_label', '验证码（查收邮件）');
    $('verify').textContent = t('app_verify', '登录');
    $('back').textContent = t('app_back_email', '换一个邮箱');
    $('resend').textContent = t('sync_resend', '重新发送');
    $('signin-why').textContent = t('app_signin_why',
      '登录后免费额度自动到账，语言包下到本机，之后不用再做设置。');
    $('btn-signin').textContent = t('sync_use_email', '或用邮箱登录');
    // local-note 已随 #532 退役（屏 1 只剩登录；那句「不登录也能完整使用」也不再成立）。
    $('app-use-pw').textContent = t('app_use_pw', '使用密码登录');
    $('app-pw-email-label').textContent = t('app_email_label', '邮箱');
    $('app-pw-label').textContent = t('app_pw_label', '密码');
    $('app-pw-login').textContent = t('app_verify', '登录');
    $('app-pw-back').textContent = t('app_pw_back', '改用验证码登录');
    $('signout').textContent = t('app_signout', '退出');
    $('gear').textContent = t('app_settings_link', '设置');
    // 账号键的可读名（VoiceOver：「账户与数据，按钮」）。圆键里是一个字母，靠它才有名字。
    $('acct').setAttribute('aria-label', t('opt_sec_account', '账户与数据'));
    // gear2（未登录首页的设置入口）随 #532 退役：屏 1 不许有设置入口。
    // 设置页的静态文字不再在这里重画：SettingsView（PR6b）的标签由 useT 驱动，
    // PageText.setUiLang 触发它自己的重渲染 —— 首页这层 paintStatic 只管自己的文字。
    $('review').textContent = t('app_review_start', '开始复习');
    $('review-back').textContent = t('app_review_back', '← 返回');
    $('sync').textContent = t('app_sync', '同步');
    $('today-label').textContent = t('app_today_due', '今天待复习');
    for (const id of ['modes-label', 'modes-label2']) { const e = $(id); if (e) e.textContent = t('app_modes_label', '听'); }
    AppDriving.paintStatic();
    AppDocs.paintStatic();
    paintAppEmptyState();
    // 包未就绪横幅与屏 1.5 场景先导也跟着界面语言重画。
    paintPacksPending();
    paintIntentChrome();
    // 引擎状态行跟着每一次重绘走（它是唯一的前置条件说明位，判据 J07/J08）。
    paintEngineStatus().catch(() => {});
  }

  // 复习页的空态整段是从扩展的 review.html 原样嵌进来的（build/app-bundle.js 的
  // <!--REVIEW--> 槽），所以它说的是扩展的话：「打开采集开关」+ 一个「去设置里打开采集」
  // 的链接。在 App 里这两句都是错的 ——
  //   · App 结构上就不采集：learn-collector.js 不在 app-bundle 的 MODULES 里，
  //     材料只能经同步进来（domain-design §9.2）
  //   · 那个链接被 app.js 拦去打开 App 设置，而 App 设置里没有采集开关 —— 死路
  // 2026-08-28 实测：40 个外部用户全部经 App 进来，没有一个产生过一张卡。
  // 每一个点进复习页的人撞的都是这面墙。
  function paintAppEmptyState() {
    const body = document.querySelector('#empty [data-i18n="learn_empty_body"]');
    if (body) body.textContent = t('app_empty_body', '学习材料来自浏览器扩展 —— 这个 App 负责复习它们。');
    // 扩展的引导入口在 App 里是死链：App 打不开 chrome-extension:// 页面，而且 App
    // 结构上不采集。藏掉它，而不是让它躺在那儿等人点。
    const obRow = $('empty-onboard-row');
    if (obRow) obRow.hidden = true;
    const link = $('empty-settings');
    if (!link) return;
    // 降级成纯文本：iOS 没有跳到 Safari 扩展设置的深链，给一句能照做的话，
    // 比给一个跳到死路的链接强。（macOS 有 SFSafariApplication 深链，但那要新增
    // 一条 native 消息，属于另一件事。）
    const how = document.createElement('span');
    how.id = 'empty-settings';
    how.textContent = t('app_empty_how',
      '在 iOS「设置 → Safari → 扩展」里启用大肚猴翻译，打开采集，然后照常浏览、照常翻译。');
    link.replaceWith(how);
  }

  async function paintCounts() {
    // 总计 + 四状态 —— 与复习页头部同一口径（interaction-spec「多设备同步一致性」：
    // 每设备显示总条目数与各状态数，同一账号同步后逐字一致）。待复习用调度器默认
    // 配置，与 review.js 的有效 targetR/KNOWN_S 一致（dailyNew 不影响这两个数）。
    const [stats, items, lastOk, lastLegacy] = await Promise.all([
      LearnStore.stats(),
      LearnStore.allItems(),
      LearnStore.getMeta('lastSyncOkAt', 0),
      LearnStore.getMeta('appLastSync', 0),
    ]);
    const due = LearnScheduler.dueCount(items, Date.now(), LearnScheduler.DEFAULTS);
    // 「浏览器那半边通没通」的判据。没有额外的一次 IDB 读：这两样本来就在这儿。
    //
    // 原来只看「本机有卡」。那太晚了：刚登录、扩展也配好了、只是还没读过任何句子的人
    // 会被告知去做一件他已经做完的事。**成功拉取过一次**就足够 —— 拉得动说明账号通、
    // 同步通，而卡是从扩展那一端推上来的，所以另一端一定在。
    //
    // 判不了的那一半照实说清楚：扩展有没有配好翻译 key，App **看不见** ——
    // 同步协议刻意不带 settings 也不带 keys（learning-design §8）。要精确回答那一条
    // 得往同步里加一种新行，那是 domain design 的改动。
    browserSideOk = stats.total > 0 || (!!currentSession && Number(lastOk) > 0);
    paintExtBanner(extState);
    // 未登录的复习入口已退役（2026-10-01，#532）：App 以登录为前提。
    $('app-counts').innerHTML = '';
    // cls = semantic hook for style.css's stat-tile colors (never color by
    // position — a reordered/hidden tile would silently mis-color).
    const cell = (n, label, cls) => {
      const d = document.createElement('div');
      if (cls) d.className = cls;
      const b = document.createElement('b');
      b.textContent = String(n);
      const s = document.createElement('span');
      s.textContent = label;
      d.append(b, s);
      return d;
    };
    $('app-counts').append(
      cell(stats.total, t('learn_count_total', '总计'), 'count-total'),
      cell(due, t('learn_count_due', '待复习'), 'count-due'),
      cell(stats.by.learning || 0, t('learn_count_learning', '学习中'), 'count-learning'),
      cell(stats.by.candidate || 0, t('learn_count_new', '候选'), 'count-new'),
      cell(stats.by.known || 0, t('learn_count_known', '已掌握'), 'count-known'));
    // 今日卡的进度条：学习中 / 待复习 各占总数的比例（纯装饰，aria-hidden）
    const total = Math.max(1, stats.total || 0);
    const pct = (n) => Math.min(100, Math.round((n / total) * 100)) + '%';
    if ($('today-bar-learning')) $('today-bar-learning').style.width = pct(stats.by.learning || 0);
    if ($('today-bar-due')) $('today-bar-due').style.width = pct(due);
    // 「上次同步」读统一成功戳；旧装机回退老键（只读回退，不迁移）。
    const last = lastOk || lastLegacy;
    $('last').textContent = last
      ? t('app_last_sync', '上次同步 {t}').replace('{t}', new Date(last).toLocaleString())
      : t('app_never_synced', '还没有同步过');
  }

  // 未登录也能复习（2026-09-27，Issue #386）。
  //
  // 卡片是本机数据，登录只影响**跨设备同步**（learning-design §7.2）—— 而此前 `#review`
  // paintSignedOutReview 已退役（2026-10-01，#532）：App 以登录为前提，未登录首页
  // 只留登录，所以「本机有卡就在未登录首页给个复习入口」这条 #386 的规矩作废。
  // 同一条判据在 test/app-firstrun.test.js 的 R1 与 test/growth-386.test.js 里各钉一次。

  // 密码登录只服务「服务端已设过密码」的账号 —— 产品内没有任何设密码的面，
  // 所以对普通用户它 100% 会失败。2026-08-28 的 GoTrue 日志里实证撞了两次：
  // Apple 审核员（08-26，17.185.64.x）与一个真实用户（08-27，刚发完验证码就连点
  // 三次密码登录，全部 invalid_credentials，然后再没回来）。他就是那批「发了码从没
  // 验证」的用户之一 —— 也就是说这个入口在真实地吃转化。
  //
  // 判据用 plus-alias 而不是写死某个地址：演示账号按 §8.4.1 的做法一律是 Gmail
  // 别名（belliedmonkey+applereview@gmail.com），而真实用户几乎不会用 + 标签。
  // 写死地址的话，下次换演示账号就是一次 App Review 拒审。
  function isDemoAddress(v) { return /\+[^@\s]*@/.test(String(v || '').trim()); }

  function refreshPwEntry() {
    const el = $('app-use-pw');
    if (!el) return;
    // 密码表单已经打开时不要把入口抽走。
    el.hidden = !isDemoAddress($('email').value) && $('app-pw-form').hidden;
  }

  // 一次会话只试一次 —— 存的是**那一次尝试本身**，晚来的调用者（引导的「就地试一句」）
  // 等同一次，而不是看见「已经试过」就当作有了引擎。它同时是换号的串行队列：
  // switchAccountGrant() 把「清理 + 重新领取」整段放进同一个 promise，别的调用者
  // await 到的就是这一整段，中间插不进第二次 claim。
  let _autoClaimed = null;
  const SWITCH_KEYS = ['apiKey', 'apiModel', 'ttsApiKey', 'ttsModel', 'ttsEngine',
    'sttApiKey', 'sttModel', 'sttEngine', 'grantTail', 'grantBalance', 'grant',
    // BEL-257：退出/换号只清 bmg_ 的 owner（用户 key 的 owner 一个字节不动）。
    'apiKeyOwner', 'ttsKeyOwner', 'sttKeyOwner', 'notesKeyOwner'];
  const runAccountSwitch = createAccountSwitch({
    enabled: () => typeof LearnGrant !== 'undefined' && LearnGrant.enabled(),
    read: () => new Promise((res) => {
      try { chrome.storage.local.get(SWITCH_KEYS, (v) => res(v || {})); } catch (_) { res({}); }
    }),
    clear: (s) => LearnGrant.clearForAccountSwitch(s),
    write: (patch) => new Promise((res) => {
      try { chrome.storage.local.set(patch, res); } catch (_) { res(); }
    }),
    claimAndApply: async (o) => {
      const r = await settingsModel.claimAndApply(Object.assign({ path: 'silent' }, o || {}));
      try {
        if (r && r.claimed && !r.stale) {
          GrantFirstValue.afterSilentClaim(r.claimed).catch(() => {});
        }
      } catch (_) {}
      return r;
    },
  });
  // 退出登录的清理由 show(null) 调用，判据与换号相同（clearForAccountSwitch）。
  // 这里**没有** `if (cur.grantTail)`：尾号丢了也必须靠 ^bmg_ 前缀清掉旧令牌。
  const runSignOutClear = createSignOutClear({
    read: () => new Promise((res) => {
      try { chrome.storage.local.get(SWITCH_KEYS, (v) => res(v || {})); } catch (_) { res({}); }
    }),
    clear: (s) => (typeof LearnGrant !== 'undefined' && LearnGrant.clearForAccountSwitch)
      ? LearnGrant.clearForAccountSwitch(s)
      : { writes: {}, marks: {} },
    write: (patch) => new Promise((res) => {
      try { chrome.storage.local.set(patch, res); } catch (_) { res(); }
    }),
    afterWrite: () => settingsModel.syncLiveTts(),
  });
  async function autoClaimGrant() {
    if (!_autoClaimed) _autoClaimed = autoClaimOnce().catch(() => {});
    return _autoClaimed;
  }
  // 本次会话里领取失败过没有（真机反馈 ① 的真因，2026-10-01）：删号之后旧会话还在，claim 会 401
  // ⇒ 一槽都没写 ⇒ 而状态行只会说「翻译引擎未配置」✗ —— 那句话把用户指向设置页，而那里救不了他。
  // 记住失败之后，状态行改说「额度没领到 / 已停用」并给一条**重领**的路（判据 J07：缺失项要有恢复路径）。
  let claimFailed = false;
  async function autoClaimOnce() {
    if (typeof LearnGrant === 'undefined' || !LearnGrant.enabled()) return;
    // 2026-09-30（§8.10.3，issue #513）：这里原来有一道守卫
    //   if (!EngineState.needsSetup(cur)) return;   // 「已经有引擎 —— 不碰」
    // 而 needsSetup 的判据是「apiKey 非空」——它是**引导门**的问题（该不该把用户送回引导），
    // 不是「这台设备有没有一个能用的引擎」。于是设备上留着一把残值 key（失效/被替换/手写错的）
    // 时，整条领取被跳过：不写额度、引擎坏着也不自愈，而登录即领取是它唯一的自愈路径。
    // 去掉的理由：`claimAndApply` 传的是 overwrite:false —— 它只写**空槽**，用户自己有效的
    // 配置一个字节都不会动（这是既有门禁，见 test/grant.test.js）。守卫是多余的，且它挡住的
    // 恰恰是坏配置的人。副作用是想要的：每次登录都会 claim 一次（服务端以 user_id 为主键、
    // 幂等），余额因此每次登录刷新 —— 「用尽后卡片显示旧余额」随之消失。
    // selfTest:false —— 登录那一刻弹一张三行自检卡会盖住引导；那一刻的回执就是引导下一屏
    // 「就地试一句」本身（真的翻一句，比三行「通了」更像证据）。
    try {
      const claimedRes = await settingsModel.claimAndApply({
        overwrite: false, selfTest: false, path: 'silent',
      });
      claimFailed = false;
      // BEL-342：仅第一次静默成功领取（!reused）触发回执/陪跑；失败路径不进。
      try {
        if (claimedRes && claimedRes.claimed && !claimedRes.stale) {
          GrantFirstValue.afterSilentClaim(claimedRes.claimed).catch(() => {});
        }
      } catch (_) {}
    } catch (e) {
      claimFailed = true;          // 交给状态行去说人话；错误本身仍然由 autoClaimGrant 的 catch 吞掉
      throw e;
    }
  }
  // BEL-230：换号后**一个串行步骤** —— 清 _autoClaimed → 清三槽旧令牌 →
  // 重新 claim（plan 按旧尾号换绑到新 token）。整段由 _autoClaimed 这个既有
  // single-flight 队列承载：谁在这期间调 autoClaimGrant()，拿到的都是同一个
  // promise，不会用旧令牌再发一次 claim/relay。
  async function switchAccountGrant() {
    // 上一段可能是 A 的 claim（autoClaimGrant 刚启动）。**先等它收口再开新段**：
    // 否则 A 的晚到结果会落在 B 刚清过/刚写好的三槽上。代际检查是第二道闸，
    // 这一句保证连「A 先清后写」的中间态都不会和 B 的清理交错。
    const prevClaim = _autoClaimed;
    _autoClaimed = null;                 // 先清会话级 memo（J07 的重领路同一条）
    claimFailed = false;
    _autoClaimed = (async () => {
      if (prevClaim) { try { await prevClaim; } catch (_) { /* 上一段失败不挡新段 */ } }
      try { return await runAccountSwitch(); }
      catch (e) { claimFailed = true; throw e; }
    })();
    return _autoClaimed;
  }
  // BEL-230 Q1：show() 里「登录态变了」的那一段。抽成闭包函数有两个理由：
  //   1. 退出清理要串行化（先等 A 在途 claim，再清），代码不该把 show() 撑大 ——
  //      show() 的既有门禁用固定窗口读它末尾的 setLoginBusy(false)；
  //   2. 判据只有这一处，换号与退出不会各写一份。
  // 返回一个 promise（退出清理）或 null（换号时只做同步的代际/听译复位）。
  function reconcileAccountChange(prevSession, session, switched) {
    if (!session) {
      const prevClaim = _autoClaimed;
      _autoClaimed = null; claimFailed = false;
      // 账号代际先递增：A 在途的 claim 一回来就看到变化，不会写进 B 的槽。
      try { settingsModel.bumpAccountEpoch(); } catch (_) {}
      // 听译的 cfg 在 start() 只读一次（listen-model），换号/退出必须让旧快照作废。
      try { if (typeof AppListen !== 'undefined' && AppListen.accountChanged) AppListen.accountChanged(); } catch (_) {}
      // 冷启动读不到登录态（lastLoadError）≠ 用户退出：§8.4.1 要求这种瞬断不把
      // 还登着的人判成未登录，更不能顺手清掉他的令牌。进程里确实有过会话
      // （prevSession）时按真退出处理。
      let loadErr = false;
      try { loadErr = !!(typeof LearnAuth !== 'undefined' && LearnAuth.lastLoadError && LearnAuth.lastLoadError()); } catch (_) {}
      if (!prevSession && loadErr) return null;
      // 先等 A 在途的 claim 收口（同一段 single-flight），再清。否则 A 的 storage.set
      // 可能排在退出清理之后落盘，把刚清掉的槽又写回 A 的令牌。清理完成后把
      // _autoClaimed 放回 null —— B 登录时必须能发起新的一次 claim。
      const gate = (async () => {
        if (prevClaim) { try { await prevClaim; } catch (_) { /* A 失败不挡退出 */ } }
        await runSignOutClear();
      })();
      const gated = gate.catch(() => { /* 清不掉不挡登录面；下一次登录 claim 仍会覆盖空槽 */ });
      _autoClaimed = gated;
      return gated.finally(() => { if (_autoClaimed === gated) _autoClaimed = null; });
    }
    if (switched) {
      // 直接换号（不经过 show(null)）：代际/听译快照与退出走同一条。
      try { settingsModel.bumpAccountEpoch(); } catch (_) {}
      try { if (typeof AppListen !== 'undefined' && AppListen.accountChanged) AppListen.accountChanged(); } catch (_) {}
    }
    return null;
  }
  const readObSettings = () => new Promise((r) => {
    try { chrome.storage.local.get(settingsModel.KEYS, (v) => r(v || {})); } catch (_) { r({}); }
  });

  // ── 首屏三段式（2026-10-01，#532）──────────────────────────────────────────
  // 判定是**纯函数**（`src/app/firstrun.js`）：四个输入 → step()。这一块只做两件事 ——
  // 把四个输入算出来、把该显示的那一屏显示出来。判据：test/app-firstrun.test.js（R1–R6）。
  let packAsrReady = false;
  let packAsrByLang = {};   // 短码 → 这门识别包是否已落地（只经 asrInstalled 写入）
  let packTtsProbeLangs = [];   // 最近一次朗读包探测覆盖的短码
  let packTtsReady = false;
  let packTtsLangs = [];        // 最近一次 ttsProbe 报的已装语言（packs_ready 分项用）
  let packAsrUnsupported = false;   // 该语种系统不支持识别 ⇒ 唯一允许的降级口
  let packLidReady = false;
  let packVadReady = false;
  // BEL-327：reason=load/other 的手动「删候选再下」预算（一次）。只由用户点重试消费。
  const vadRepairBudget = createVadRepairBudget();
  let lastVadFailReason = '';
  // BEL-326：这一轮里每个下载单元算「用户手势」还是「自动再跑」；失败后 5s 窗口内
  // 拒绝用户连点。packWaitText 是系统识别包等待中的主文案（唯一来源，paint 只读它）。
  let packAttemptKind = 'user';
  let packAutoWindow = false;
  let packCountdownTimer = 0;
  let packWaitText = '';
  let packLastFailedId = '';
  // BEL-268：本次整批下载当前走到哪一阶段（base/asr/tts/vad）。main 这条线仍是
  // 「一次流程一条 start/ok/fail」，没有 per-unit token；失败在 runFirstRunPacks 的
  // catch 里统一上报，所以阶段要在这里记住。
  let packFailStage = '';
  let packsBusy = false;
  // 每开始一轮真实下载 +1。自动重试的第二次尝试前要确认「还是这一轮」—— 心跳/重绘
  // 不会改这个数，但手动切走/再次点击/跳过会，旧轮次就不得续跑。
  let packRunSeq = 0;
  // 改稿 F：多选，不再是一对下拉。勾选、泰语朗读、共用朗读包的「用户关掉」都留在这里，
  // paint 与下载读同一份，重画不会把「我的 / 对方」对调（#564）。
  let packLangs = [];
  let packThaiTts = false;
  let packKokoroOff = false;
  let packMoreOpen = false;
  let packDetailsOpen = false;  // N24：下载内容详情默认折叠
  let packPhase = 'pick';
  let packRows = {};
  let packsManage = false;
  let cellConfirmed = false;
  let waitWifi = false;
  let netUnsub = null;
  let packSelectionLoaded = false;
  let firstRunScreen = '';   // '' | 'login' | 'packs' | 'onboarding' | 'home' —— 横幅要据此让位
  // 识别语言名额（第 5 轮 A / 改稿 H）：系统快照（上限 + 已占预留）+ 本机记忆（装过 / 最后使用）。
  let quotaSnap = { max: 5, reserved: [] };
  let quotaMem = { installed: {}, lastUsed: {} };
  let packSheet = null;      // 满员让出的底部确认框：null | { need, pick, onDone }

  const readObSeen = () => new Promise((r) => {
    try { chrome.storage.local.get([OB_SEEN], (v) => r(!!(v && v[OB_SEEN]))); } catch (_) { r(false); }
  });
  // 首启包屏完成过一次（r6）：之后冷启动不再按探针回包屏，见 FirstRun.step 的注释。
  const PACKS_DONE = PACKS_DONE_KEY;
  // BEL-441 方案 B：首启场景先导（read | listen）；全新登录且未选过场景、未进/未跳包屏时问一次。
  const FIRST_RUN_INTENT_KEY = 'firstRunIntent';
  let firstRunIntentMem = '';
  let intentPick = 'read';
  let activeClaimP = Promise.resolve();
  const readFirstRunIntent = () => new Promise((r) => {
    if (firstRunIntentMem) { r(firstRunIntentMem); return; }
    try {
      chrome.storage.local.get([FIRST_RUN_INTENT_KEY], (v) => {
        const val = String((v && v[FIRST_RUN_INTENT_KEY]) || '');
        if (val) firstRunIntentMem = val;
        r(val);
      });
    } catch (_) { r(''); }
  });
  function paintIntentChrome() {
    const title = $('intent-title');
    if (title) title.textContent = t('firstrun_intent_title', '你想先用大肚猴翻译做什么？');
    const lede = $('intent-lede');
    if (lede) lede.textContent = t('firstrun_intent_lede', '免费 AI 额度已随登录自动到账，选好马上开始。');
    const rb = $('intent-read-badge');
    if (rb) rb.textContent = t('firstrun_intent_read_badge', '0 MB · 10 秒就绪');
    const rt = $('intent-read-title');
    if (rt) rt.textContent = t('firstrun_intent_read_title', '🌐 网页 & YouTube 双语翻译');
    const rd = $('intent-read-desc');
    if (rd) rd.textContent = t('firstrun_intent_read_desc', '去 Safari 打开扩展即可直接用已到账的免费 AI 额度，无需下载语音包。');
    const lb = $('intent-listen-badge');
    if (lb) lb.textContent = t('firstrun_intent_listen_badge', '约 45 MB');
    const lt = $('intent-listen-title');
    if (lt) lt.textContent = t('firstrun_intent_listen_title', '🎙️ 实时听译 & 屏幕字幕');
    const ld = $('intent-listen-desc');
    if (ld) ld.textContent = t('firstrun_intent_listen_desc', '下载本机语音识别与离线朗读包，面对面对话或播客实时双语。');
    const rc = $('intent-card-read');
    const lc = $('intent-card-listen');
    if (rc) {
      rc.classList.toggle('active', intentPick === 'read');
      rc.setAttribute('aria-checked', intentPick === 'read' ? 'true' : 'false');
    }
    if (lc) {
      lc.classList.toggle('active', intentPick === 'listen');
      lc.setAttribute('aria-checked', intentPick === 'listen' ? 'true' : 'false');
    }
    const go = $('intent-go');
    if (go) {
      go.textContent = intentPick === 'read'
        ? t('firstrun_intent_go_read', '去 Safari 启用双语翻译 →')
        : t('firstrun_intent_go_listen', '下一步：选择语音包 →');
    }
    const note = $('intent-note');
    if (note) note.textContent = t('firstrun_intent_note', '两种功能随时都能在首页切换，不用重新登录。');
  }
  async function onIntentGo() {
    const intentSec = $('firstrun-intent');
    const go = $('intent-go');
    if (go) go.disabled = true;
    try {
      const pick = intentPick === 'listen' ? 'listen' : 'read';
      firstRunIntentMem = pick;
      try {
        await new Promise((r) => chrome.storage.local.set({ [FIRST_RUN_INTENT_KEY]: pick, [OB_SEEN]: 1 }, r));
      } catch (_) {}
      if (!obIntentRecorded) { obIntentRecorded = true; try { trackIntent(pick); } catch (_) {} }
      if (pick === 'read') {
        try { await activeClaimP; } catch (_) {}
        try { if (typeof AppVault !== 'undefined' && AppVault.sync) await AppVault.sync({ force: true }); } catch (_) {}
        try { await writePacksDone({ skipped: true }); } catch (_) {}
        try {
          if (typeof MTTelemetry !== 'undefined' && MTTelemetry.track) {
            MTTelemetry.track('packs_skip', { reason: 'user_skip' });
          }
        } catch (_) {}
        try {
          if (typeof MTTelemetry !== 'undefined' && MTTelemetry.track) {
            MTTelemetry.track('onboarding_done', { surface: 'app', result: 'web_only', step: 'firstuse' });
          }
        } catch (_) {}
        if (intentSec) intentSec.hidden = true;
        firstRunScreen = 'home';
        showOnlySection(document, 'signed-in');
        paintPacksPending();
        paintExtBanner();
        try { openExternal(withUtm(setupPageUrl(), 'firstrun_intent_read')); } catch (_) {}
        return;
      }
      if (intentSec) intentSec.hidden = true;
      await paintFirstRun(currentSession);
    } finally {
      if (go) go.disabled = false;
    }
  }
  // BEL-269：内存真值。心跳/重绘可能在存储回调之前就发生 —— 路由不能等一次异步读，
  // 否则跳过后的第一帧重绘会按「done=false」又回包屏。写成功先立内存，再落盘。
  let packsDoneMem = false;
  let packsSkippedMem = false;
  let packsSkippedLoaded = false;
  const readPacksDone = () => new Promise((r) => {
    if (packsDoneMem) { r(true); return; }
    try { chrome.storage.local.get([PACKS_DONE], (v) => r(!!(v && v[PACKS_DONE]))); } catch (_) { r(false); }
  });
  const readPacksSkipped = async () => {
    if (packsSkippedLoaded) return packsSkippedMem;
    try { packsSkippedMem = await PackPending.readPacksPending(); } catch (_) { packsSkippedMem = false; }
    packsSkippedLoaded = true;
    return packsSkippedMem;
  };
  // skipped=true 只在「稍后补包，先进入」这一条路；成功路径写 false 并清掉内存旗，
  // 于是首页横幅与入口灰态在包真齐的那一刻立刻消失，不用等重启。
  const writePacksDone = (opts) => {
    const skipped = !!(opts && opts.skipped);
    packsDoneMem = true;
    packsSkippedMem = skipped;
    packsSkippedLoaded = true;
    PackPending.markPacksPending(skipped);
    return new Promise((r) => {
      try {
        chrome.storage.local.set({
          [PACKS_DONE]: 1,
          [PACKS_SKIPPED_KEY]: skipped ? 1 : 0,
        }, () => r());
      } catch (_) { r(); }
    });
  };
  // 三样设备包真的齐了才收横幅。ASR 的「本机不支持该语种」降级仍算可用（与 FirstRun
  // 的 asrPack = packAsrReady || packAsrUnsupported 同一条口径）。
  const packsReadyNow = () => !!((packAsrReady || packAsrUnsupported))
    && !!packTtsReady && !!(packLidReady && packVadReady);

  // 听译页那一对（listenMyLang / listenOtherLang）从多选里算出来，下载前落盘（#564）。
  let langPair = ['', ''];

  function uiLangCode() {
    try { return FirstRun.baseCode(chrome.i18n.getUILanguage()); } catch (_) { return 'en'; }
  }

  // 朗读包只下勾选带上的那些。没勾泰语朗读就不传 th —— deviceStatus / ensureDeviceReady
  // 看到的语言表里不会有泰语，105 MB 不会被探、也不会被下。
  function firstRunLocales(s) {
    return FirstRun.ttsLangsFor(packLangs, packThaiTts, packKokoroOff ? false : undefined);
  }
  // 首启多选按名额排：放得下的这次下，放不下的标「未就绪 · 第 N 门」、这次不下（改稿 H 第 1 张）。
  // 就绪判定与下载都只看 keep —— 否则勾到第 6 门的人会被一门永远装不上的语言卡在包屏。
  function asrPlan() {
    let q = quotaSnap;
    try { if (typeof NativeSpeech !== 'undefined' && NativeSpeech.quota) q = NativeSpeech.quota(); } catch (_) {}
    const picked = Array.from(new Set(packLangs.filter(Boolean).map((x) => FirstRun.baseCode(x))));
    try {
      return ListenCore.quotaSelectPlan({ selected: picked, reserved: (q && q.reserved) || [], installed: quotaMem.installed, max: q && q.max });
    } catch (_) { return { keep: picked, later: [], used: 0, max: 5 }; }
  }
  function firstRunAsrLangs(s) {
    return asrPlan().keep;
  }

  // BEL-226：下载入口面（票面只有两个值）。source 判定与失败 code 表在
  // pack-unit.js（listen-model 的 VAD 单元共用同一份）。
  function packSurfaceNow() {
    return packsManage ? 'settings_packs' : 'first_run_packs';
  }
  // 朗读包的实际下载单元：中英共用一行（一个包），泰语一行。locale 用短码，共享包写 zh-en。
  function ttsUnitDefs(s) {
    const langs = firstRunLocales(s).map((x) => FirstRun.baseCode(x));
    const units = [];
    const kokoro = langs.filter((c) => c === 'zh' || c === 'en');
    if (kokoro.length) units.push({ pack_id: 'tts_zh_en', locale: 'zh-en', langs: kokoro });
    if (langs.indexOf('th') >= 0) units.push({ pack_id: 'tts_th', locale: 'th', langs: ['th'] });
    return units;
  }
  function ttsUnitReady(langs) {
    if (packTtsReady) return true;
    if (!packTtsLangs.length) return false;
    return (langs || []).every((c) => packTtsLangs.indexOf(FirstRun.baseCode(c)) >= 0);
  }
  function ttsModelsForUnit(langs) {
    try {
      if (typeof mtDeviceTtsModelsFor !== 'function') return null;
      return mtDeviceTtsModelsFor(flavorNow())
        .filter((m) => (langs || []).indexOf(FirstRun.baseCode(m.lang)) >= 0);
    } catch (_) { return null; }
  }

  // BEL-226 packs_ready 的计数：与 FirstRun.readiness() 的分项同源（base / asr / tts），
  // 但这里只数「当前所需包数 / 已就绪数」，不记语言名单。tts 的中英共用一行，泰语单独
  // 一行（与 readiness() 的 items 一致）；base 是语种识别 + 人声检测这一项。
  // items 给出实际下载单元 id：selection_id / ready_kind 都以它为准（base 拆成 lid+vad）。
  function packReadinessCounts(s) {
    const asrLangs = firstRunAsrLangs(s);
    const asrReady = packAsrUnsupported
      ? 0   // 系统不支持 ≠ 下载成功：asr_ready 不虚报（另发 pack_download_fail{unsupported}）
      : asrLangs.filter((c) => !!packAsrByLang[FirstRun.baseCode(c)]).length;
    const units = ttsUnitDefs(s);
    const ttsRequired = units.length;
    const ttsReady = units.filter((u) => ttsUnitReady(u.langs)).length;
    const baseReady = (packLidReady && packVadReady) ? 1 : 0;
    const items = [{ id: 'lid', kind: 'lid' }, { id: 'vad', kind: 'vad' }];
    for (const c of asrLangs) {
      const code = FirstRun.baseCode(c);
      if (code) items.push({ id: 'asr_' + code, kind: 'asr', locale: code });
    }
    for (const u of units) items.push({ id: u.pack_id, kind: 'tts', locale: u.locale });
    return {
      items,
      surface: packSurfaceNow(),
      base: { required: 1, ready: baseReady },
      asr: { required: asrLangs.length, ready: asrReady },
      tts: { required: ttsRequired, ready: ttsReady },
      all: { required: 1 + asrLangs.length + ttsRequired, ready: baseReady + asrReady + ttsReady },
    };
  }

  function firstRunEngineOk(s) {
    // 引擎「可解析」＝**能用**，不是「apiKey 非空」——后者会把残值 key 的设备判成已配
    // （§8.10.3 / #513；`test/grant-one-implementation.test.js` 反向钉着「不许再拿
    // needsSetup 当引擎判据」）。两条路：① 登录后自动到账的额度在用；② 用户自己的
    // key 落在一个**真能解析出来**的引擎上（provider 认得出 + 有 key 或自定义地址）。
    try {
      if (typeof LearnGrant !== 'undefined' && LearnGrant.enabled() && LearnGrant.active(s)) return true;
    } catch (_) {}
    try {
      const entry = EngineState.resolve(s && s.provider);
      return !!(entry && (((s.apiKey || '').trim()) || ((s.baseUrl || '').trim())));
    } catch (_) { return false; }
  }

  // 探两个包。缺桥 / 探不通一律当「没就绪」，不去猜 —— 猜错会让硬门形同虚设。
  // 首屏三段式的两个设备包 = **设备引擎**那一套（`device` / 本地识别）。
  // 2026-10-01 裁定（用户）：「只要是 App 里用实时字幕/听译的都需要这个设备引擎」⇒ **必选**。
  // 所以探与下都**钉在设备引擎上**，不看当前默认选的是哪个引擎 —— 否则「登录即领额度」把 TTS
  // 引擎写成 `grant_speech` 之后，`deviceStatus(s.ttsEngine)` 会判 `not_device`、
  // `ensureDeviceReady` 以 skipped 返回（额度引擎本来就没有设备包要下），而硬门却仍要求设备包
  // ⇒ 屏 2 永远过不去（实测探针：`id="grant_speech" device=false reason=not_device`）。
  const DEVICE_TTS_ENGINE = 'device';

  // 引擎状态行（2026-10-01 设计稿 · 判据 J07/J08）：唯一的前置条件说明位。
  // 三样来源不同 ⇒ 判据分开写：翻译 = 引擎可解析（额度或自带 key）；朗读 = ttsEngine 有值；
  // 转写 = 设备内置（注册表那条已删 ⇒ 默认路，不需要配）。缺哪样就把哪样**原地**变成可点 chip。
  async function paintEngineStatus() {
    const txt = $('engine-status-text');
    const chip = $('engine-status-fix');
    if (!txt) return;
    let s = {};
    try { s = await readObSettings(); } catch (_) {}
    const engineOk = firstRunEngineOk(s);
    const ttsOk = !!(s && s.ttsEngine);
    const miss = !engineOk ? 'translate' : (!ttsOk ? 'tts' : '');
    if (!miss) {
      // 2026-10-03 用户裁定：配好之后首页**不出现这行** —— 「登录已配好…」是一句状态汇报，
      // 而配好的人打开就是要用功能。整行藏掉，只有缺东西时才露（下面那一支）。
      const row = $('engine-status');
      if (row) row.hidden = true;
      if (chip) chip.hidden = true;
      return;
    }
    const row = $('engine-status');
    if (row) row.hidden = false;
    txt.classList.add('miss');
    txt.textContent = t('engine_status_missing', '还差一样：');
    if (!chip) return;
    chip.hidden = false;
    // 翻译缺项有两种成因，界面必须分开说（真机反馈 ①）：
    //   · 领取失败（删号 / 额度停用 / 网络）⇒ 说「没领到」并给**重领**（点一下真的再领一次）；
    //   · 本来就没配 ⇒ 说「去设置里选一个」。
    if (miss === 'translate' && claimFailed) {
      chip.textContent = t('grant_err_revoked',
        '这份免费额度已经停用了（退出登录或删除账号会停用它）。重新登录同一个账号就会回来，余额不变。');
      chip.setAttribute('aria-label', t('grant_signin_again', '重新登录'));
      chip.onclick = async () => {
        _autoClaimed = null;                       // 清掉「本次会话只领一次」的记忆 ⇒ 允许重领
        try { await autoClaimGrant(); } catch (_) {}
        try { await paintEngineStatus(); } catch (_) {}
      };
      return;
    }
    chip.textContent = miss === 'tts'
      ? t('engine_status_fix_tts', '朗读引擎未配置，前往 设置 › 朗读 选择语音')
      : t('engine_status_fix_translate', '翻译引擎未配置，前往 设置 › 引擎 选一个');
    chip.setAttribute('aria-label', chip.textContent);
    chip.onclick = () => openSettings(miss === 'tts' ? 'tts-engine' : 'sec-engines');
  }

  // 登录即就位：朗读那格钉到设备内置（2026-10-01 裁定）。用户选过就不动 —— 与额度领取
  // 「不碰用户自己的 key」同一条纪律。
  // 2026-10-06（中国版中泰全哑真机）：**只填空不够**。存储里可能躺着注册表解析不了的 id ——
  // 09-09~09-22 之间「登录即领取」给中国版写进过 grant_speech，而它自方案 C（8748ada2，
  // 09-22）起只在国际版注册表里 ⇒ engine() 为 null ⇒ 听译每一句都被 ttsReady() 静默跳过，
  // 零提示、且更新安装永远不会再过首启（首启才会写 device）。「选过就不动」保护的是**能解析
  // 的选择**；解析不了的 id 不是选择，是脏数据 —— 重写成 device（设备引擎本就是必选项，
  // #532 裁定），key 一并清掉（它们属于那个不存在的引擎）。
  async function ensureDeviceTts() {
    const s = await readObSettings();
    const resolvable = (id) => !!(Registry.ttsEngines() || []).some((e) => e.id === id);
    if (s && s.ttsEngine && resolvable(s.ttsEngine)) return;
    try { DiagLog.push('engine_fix', { from: String(s && s.ttsEngine || '(empty)'), to: 'device' }); } catch (_) {}
    await new Promise((r) => { try { chrome.storage.local.set({ ttsEngine: 'device', ttsApiKey: '', ttsBaseUrl: '', ttsModel: '', ttsVoice: '' }, r); } catch (_) { r(); } });
    try {
      LearnTTS.configure(Object.assign({}, LearnTTS.config, { engineId: 'device', apiKey: '', baseUrl: '', model: '', voice: '' }));
    } catch (_) {}
  }

  async function probePacks() {
    const s = await readObSettings();
    // 名额快照与本机记忆（第 5 轮 A2）：上限由系统当场报，不写死 5。
    try { if (typeof NativeSpeech !== 'undefined' && NativeSpeech.quota) quotaSnap = NativeSpeech.quota(); } catch (_) {}

    // BEL-362 P0-6：所有独立探针（名额记忆 / 设备 TTS / 逐门 ASR / LID / VAD）并行执行，
    // 消除冷启与包屏里串行排队等待。
    const memTask = (async () => {
      try { quotaMem = await ASRQuota.readMemory(); } catch (_) {}
    })();

    const ttsTask = (async () => {
      if (typeof LearnTTS !== 'undefined' && LearnTTS.deviceStatus) {
        try {
          packTtsProbeLangs = firstRunLocales(s).map((x) => FirstRun.baseCode(x));
          const st = await LearnTTS.deviceStatus(DEVICE_TTS_ENGINE, firstRunLocales(s));
          packTtsReady = !!(st && st.ready);
          // ttsProbe 报的已装语言：packs_ready 的 tts 分项要按单元算，不能拿整批 ready 代替。
          packTtsLangs = (st && Array.isArray(st.langs)) ? st.langs.map((x) => FirstRun.baseCode(x)) : [];
        } catch (_) { packTtsReady = false; packTtsLangs = []; }
      } else { packTtsReady = false; packTtsProbeLangs = []; packTtsLangs = []; }
    })();

    const asrTask = (async () => {
      if (typeof NativeSpeech !== 'undefined' && NativeSpeech.probe) {
        try {
          const asrLangs = firstRunAsrLangs(s);
          // 这条判据跨了**三层**，词表各不同 —— 2026-10-03 就是在这里连错两次：
          //   桥（app/native/speech-bridge.swift）发 `stt-state {state:'unsupported', reason:'locale'|'os'}`
          //   → 包装器（app/native-speech.js）**吃掉 state**，规范化成 `{ok:false, reason, assets, locales}`
          //   → 这里能读到的只有 `{ok, reason, assets}`。
          // 判据按 firstrun.js 的裁定收紧：只有「这个语种不支持」（reason='locale'）可降级；
          // OS 太旧（'os'）、缺桥（'no-bridge'）、还在探（'pending'）都不行。
          // 每一门单独探、单独认（并行发出，仍按 req 各自收尾）。
          packAsrByLang = {};
          if (!asrLangs.length) {
            packAsrReady = true;
            packAsrUnsupported = false;
          } else {
            const results = await Promise.all(
              asrLangs.map((code) => NativeSpeech.probe([speechLocale(code)]).catch(() => null))
            );
            let unsupported = 0;
            for (let i = 0; i < asrLangs.length; i++) {
              const code = asrLangs[i];
              const r = results[i];
              if (r && r.ok === false && r.reason === 'locale') {
                unsupported++;
                packAsrByLang[code] = false;
              } else {
                packAsrByLang[code] = FirstRun.asrInstalled(r);
              }
            }
            await memTask;
            // 「装过」只记本 App 真占着名额的（r6）：探针看到 .installed 可能只是系统听写 / Siri
            // 下过的共享模型，记成「装过」会被画成「未就绪 · 可补回」—— 我们从没占过它，谈不上补回。
            let held = [];
            try { held = ((typeof NativeSpeech !== 'undefined' && NativeSpeech.quota && NativeSpeech.quota().reserved) || []).map((x) => FirstRun.baseCode(x)); } catch (_) { held = []; }
            ASRQuota.markInstalled(quotaMem, asrLangs.filter((code) => packAsrByLang[code] && held.indexOf(code) >= 0));
            packAsrUnsupported = unsupported === asrLangs.length;
            packAsrReady = FirstRun.readiness(
              { asr: packAsrByLang, tts: {}, lid: true, vad: true },
              { asrLangs: asrLangs, ttsLangs: [], base: false },
            ).asrPack;
          }
          try { ASRQuota.saveInstalled(quotaMem); } catch (_) {}
          try { if (typeof NativeSpeech !== 'undefined' && NativeSpeech.quota) quotaSnap = NativeSpeech.quota(); } catch (_) {}
        } catch (_) { packAsrReady = false; packAsrUnsupported = false; packAsrByLang = {}; }
      } else { packAsrReady = false; packAsrUnsupported = false; packAsrByLang = {}; }
    })();

    const baseTask = (async () => {
      packLidReady = false;
      packVadReady = false;
      if (typeof NativeSpeech !== 'undefined' && NativeSpeech.lidProbe && NativeSpeech.vadProbe) {
        try {
          const lid = lidSpec();
          const vad = vadSpec();
          const [lr, vr] = await Promise.all([
            lid ? NativeSpeech.lidProbe(lid) : Promise.resolve({ ok: true }),
            vad ? NativeSpeech.vadProbe(vad) : Promise.resolve({ ok: true }),
          ]);
          packLidReady = !!(lr && lr.ok);
          packVadReady = !!(vr && vr.ok);
        } catch (_) { packLidReady = false; packVadReady = false; }
      }
    })();

    await Promise.all([memTask, ttsTask, asrTask, baseTask]);
    // BEL-226：每次探包后交给过渡去重器。只在「未齐 → 齐」时发一条（按 kind），
    // 重复探、重启后仍齐都不会再发；从齐变不齐再变齐可再记（见 telemetry-session.js）。
    try { TelemetrySession.packsReady(packReadinessCounts(s)); } catch (_) {}
  }

  function packsState(s) {
    return {
      loggedIn: !!s, engine: firstRunEngineOk(s),
      asrPack: packAsrReady || packAsrUnsupported,
      ttsPack: packTtsReady,
      basePack: packLidReady && packVadReady,
      onboardingSeen: false,
    };
  }

  // BEL-269：首页「语言包未就绪」横幅。它不是一次性 toast —— 只要「上次是跳过进来」
  // 且包还没齐，每次重绘都重新露出来；包真齐 / 进了包屏才收。文案与判据分离：
  // packsBannerState 只回答 show，画布只负责把四个原因写到固定叶子上。
  function paintPacksPending() {
    const sec = $('packs-pending');
    if (!sec) return;
    const view = packsBannerView({
      session: !!currentSession,
      skipped: packsSkippedMem,
      ready: packsReadyNow(),
      screen: (firstRunScreen === 'packs' || packsManage) ? 'packs' : 'home',
    });
    sec.hidden = !view.show;
    if (!view.show) return;
    const title = $('packs-pending-title');
    if (title) title.textContent = t('packs_pending_title', '语言包未就绪');
    const body = $('packs-pending-body');
    if (body) body.textContent = t('packs_pending_body', '听译、实时字幕和离线朗读暂时不可用。下载语言包后即可使用。');
    const go = $('packs-pending-go');
    if (go) go.textContent = t('packs_pending_go', '去下载语言包');
    const why = $('packs-pending-why');
    if (why) why.textContent = t('packs_pending_why', '语言包未就绪 —— 先去「语言包」页下载');
    const tts = $('packs-pending-tts');
    if (tts) tts.textContent = t('packs_pending_tts', '离线朗读（设备 TTS）不可用：语言包未就绪');
  }

  // BEL-424：国际版 Mac 直装 DMG 首页新版本提示条。仅当 direct 分发且非中国 flavor、
  // 检测到新版本且未忽略该版本时揭开；MAS / iOS / 中国版保持 hidden。
  function paintMacUpdateBanner(nextState) {
    const sec = $('mac-update-banner');
    if (!sec) return;
    const supported = MacUpdate.isDirectMacUpdateSupported({
      directDist: isDirectMacDist(),
      flavor: Registry.flavor(),
    });
    const st = nextState || MacUpdate.getUpdateState();
    const showBanner = supported
      && st.status === 'update_available'
      && !st.dismissed
      && !MacUpdate.isVersionDismissed(undefined, st.latestVersion);
    sec.hidden = !showBanner;
    const txt = $('mac-update-banner-text');
    if (txt) {
      txt.textContent = showBanner
        ? t('mac_update_available', '发现新版本 v{v}').replace('{v}', st.latestVersion || '')
        : '';
    }
    const dl = $('mac-update-banner-dl');
    if (dl) dl.textContent = t('mac_update_download', '下载更新');
    const dismiss = $('mac-update-banner-dismiss');
    if (dismiss) dismiss.textContent = t('mac_update_dismiss', '忽略此版本');
  }

  async function paintFirstRun(session) {
    const sec = $('firstrun-packs');
    const intentSec = $('firstrun-intent');
    // 每一次判定都从「还没定」开始 —— show() 靠 `firstRunScreen !== 'packs'` 决定判完之后
    // 要不要露首页；留着上一次的 'packs' 会在这次判定失败（元素不在）时把首页一直藏着。
    firstRunScreen = '';
    if (!sec) return;
    if (!session) {
      sec.hidden = true;
      if (intentSec) intentSec.hidden = true;
      firstRunScreen = 'login';
      paintPacksPending();
      return;
    }
    // 默认勾选读系统语言（getUILanguage），不是「对方的语言」。
    let ui = 'en';
    try { ui = FirstRun.baseCode(chrome.i18n.getUILanguage()); } catch (_) { ui = 'en'; }
    // BEL-362 P0-6：先并行读存储标记（packsDone / packsSkipped / onboardingSeen / firstRunIntent / 已选语言），
    // 已完成首启且非跳过/管理/下载态时直接放行首页，不在冷启首屏前阻塞 await probePacks()。
    let done = false;
    let skipped = false;
    let seen = false;
    let intentChosen = '';
    [, done, skipped, seen, intentChosen] = await Promise.all([
      loadPackSelection(ui),
      readPacksDone(),
      readPacksSkipped(),
      readObSeen(),
      readFirstRunIntent(),
    ]);
    if (done && !skipped && !packsManage && packPhase !== 'done'
        && packPhase !== 'downloading' && packPhase !== 'waiting') {
      firstRunScreen = firstRunScreenFor({
        session: !!session,
        packsDone: done,
        packsManage: !!packsManage,
        packPhase,
        asrPack: true,
        ttsPack: true,
        basePack: true,
      });
      if (firstRunScreen !== 'packs') {
        sec.hidden = true;
        if (intentSec) intentSec.hidden = true;
        paintPacksPending();
        return;
      }
    }
    await probePacks();
    // 系统可能在我们没点任何东西时自己把包下齐了：真齐了就把「跳过」旗收掉，
    // 免得横幅/入口灰态与 app_open 一直按旧失败状态走。
    if (packsSkippedMem && packsReadyNow()) {
      try { await writePacksDone(); } catch (_) {}
      done = true;
    }
    const probed = Object.assign(packsState(session), { onboardingSeen: seen });
    // 1.19.3 升上来的老用户没有这个标记：这一次探针全齐就补记，下次冷启动不再看探针。
    if (!done && FirstRun.step(probed) === 'home') {
      try { await writePacksDone(); } catch (_) {}
      done = true;
    }
    // BEL-441 方案 B：全新登录后尚未选过场景、未装好/未跳过语音包时，先出屏 1.5 场景先导，
    // 避免想用 Safari 网页/YouTube 翻译的用户被 45MB 语音包硬墙挡死。
    if (intentSec && !packsManage && FirstRun.shouldShowIntent({
      loggedIn: !!session,
      onboardSeen: seen,
      intentChosen: !!intentChosen,
      packsDone: done,
      packsSkipped: skipped,
      packsReady: packsReadyNow(),
    })) {
      firstRunScreen = 'intent';
      sec.hidden = true;
      retireBootPrep();
      hideAllSections(document);
      intentSec.hidden = false;
      paintPacksPending();
      paintIntentChrome();
      return;
    }
    if (intentSec) intentSec.hidden = true;
    firstRunScreen = firstRunScreenFor({
      session: !!session,
      packsDone: done,
      packsManage: !!packsManage,
      packPhase,
      asrPack: !!probed.asrPack,
      ttsPack: !!probed.ttsPack,
      basePack: !!probed.basePack,
    });
    if (firstRunScreen !== 'packs') {
      sec.hidden = true;
      paintPacksPending();
      return;
    }
    retireBootPrep();
    sec.hidden = false;
    hideAllSections(document);
    paintPacksPending();   // 包屏上不画首页横幅（screen='packs' 时它自己会收）
    paintPackChrome(ui);
    paintPackBody(ui);
    const back = $('packs-manage-back');
    if (back) {
      back.hidden = !packsManage;
      back.textContent = t('firstrun_packs_back', '返回');
    }
  }

  async function loadPackSelection(ui) {
    if (!packSelectionLoaded) {
      const stored = await new Promise((res) => {
        try { chrome.storage.local.get(['listenPackLangs', 'listenPackThaiTts', 'listenPackKokoro'], (v) => res(v || {})); }
        catch (_) { res({}); }
      });
      if (Array.isArray(stored.listenPackLangs) && stored.listenPackLangs.length) {
        packLangs = stored.listenPackLangs.map((x) => FirstRun.baseCode(x)).filter(Boolean);
      } else {
        packLangs = FirstRun.defaultLangSelection(ui);
      }
      packThaiTts = stored.listenPackThaiTts === true;
      packKokoroOff = stored.listenPackKokoro === false;
      packSelectionLoaded = true;
    }
    syncPair(ui);
  }

  function syncPair(ui) {
    const pair = FirstRun.listenPair(packLangs, ui || uiLangCode());
    langPair = [pair.my, pair.other];
    const my = $('packs-my-lang'); if (my) my.value = pair.my;
    const ot = $('packs-other-lang'); if (ot) ot.value = pair.other;
  }

  function persistSelection() {
    syncPair(uiLangCode());
    try {
      chrome.storage.local.set({
        listenPackLangs: packLangs.slice(),
        listenPackThaiTts: !!packThaiTts,
        listenPackKokoro: packKokoroOff ? false : true,
        listenMyLang: langPair[0],
        listenOtherLang: langPair[1],
      }, () => {});
    } catch (_) {}
  }

  function endonym(code) {
    const base = FirstRun.baseCode(code);
    try {
      const e = (Registry.langs() || []).find((l) => FirstRun.baseCode(l.code) === base);
      if (e && e.label) return e.label;
    } catch (_) {}
    return base;
  }

  function langCatalog() {
    try {
      return (Registry.langs() || []).map((l) => ({ code: FirstRun.baseCode(l.code), label: l.label || FirstRun.baseCode(l.code) }));
    } catch (_) { return []; }
  }

  // ── 识别语言名额（第 5 轮 A / 改稿 H）─────────────────────────────────────
  function quotaPair() { return (langPair || []).map(FirstRun.baseCode).filter(Boolean); }
  function quotaRowsNow() {
    try {
      return ListenCore.quotaRows({
        catalog: langCatalog(),
        reserved: (quotaSnap && quotaSnap.reserved) || [],
        installed: quotaMem.installed,
        max: quotaSnap && quotaSnap.max,
      });
    } catch (_) { return { rows: [], used: 0, max: 5, full: false }; }
  }
  function quotaStateByCode() {
    const q = quotaRowsNow();
    const by = {};
    for (const r of q.rows) by[r.code] = r.state;
    return { by, used: q.used, max: q.max, full: q.full };
  }
  function quotaTagText(state) {
    if (state === 'ready') return t('firstrun_quota_tag_ready', '占名额');
    if (state === 'recoverable') return t('firstrun_quota_tag_recover', '未就绪');
    return t('firstrun_quota_tag_absent', '未下载');
  }
  function quotaStatusText(state) {
    if (state === 'ready') return t('firstrun_packs_done', '已就绪');
    if (state === 'recoverable') return t('firstrun_quota_recover_hint', '点一下补回 · 约 1–2 秒');
    return t('firstrun_quota_tag_absent', '未下载');
  }
  function paintQuota() {
    // 每次重画都读一次原生缓存的名额快照：下载/探针过程中 stt-state 到一条就更新一条，
    // 卡片因此能实时跟着「已用 N」走（不等到下一次 probePacks）。
    try { if (typeof NativeSpeech !== 'undefined' && NativeSpeech.quota) quotaSnap = NativeSpeech.quota(); } catch (_) {}
    const q = quotaRowsNow();
    const card = $('packs-quota');
    if (!card) return q;
    const bridge = !!(typeof NativeSpeech !== 'undefined' && NativeSpeech.available && NativeSpeech.available());
    // N24：选语言未满名额时不大卡图例，小字「识别最多 5 门」改由 paintPackBody 画。
    const showQuotaCard = bridge && (packsManage || q.full);
    card.hidden = !showQuotaCard;
    const legend = $('packs-legend');
    if (legend) legend.hidden = !bridge || !packsManage;
    const label = $('packs-quota-label');
    if (label) label.textContent = t('firstrun_quota_label', '识别语言');
    const used = $('packs-quota-used');
    if (used) used.textContent = t('firstrun_quota_used', '已用 {n} / {max}').replace('{n}', String(q.used)).replace('{max}', String(q.max));
    const bar = $('packs-quota-bar');
    if (bar) {
      bar.hidden = false;
      bar.textContent = '';
      const max = Math.max(1, q.max);
      for (let i = 0; i < max; i++) {
        const seg = document.createElement('span');
        seg.className = 'quota-seg' + (i < q.used ? (q.full && i === q.used - 1 ? ' full' : ' on') : '');
        bar.appendChild(seg);
      }
    }
    const note = $('packs-quota-note');
    if (note) note.textContent = q.full
      ? t('firstrun_quota_note_full', '{max} 门都占着名额 · 再装新的会先标为「未就绪」').replace('{max}', String(q.max))
      : t('firstrun_quota_note', '识别最多 {max} 门').replace('{max}', String(q.max));
    const over = $('packs-quota-over');
    if (over) {
      const later = (!packsManage && packPhase === 'pick' && bridge) ? asrPlan().later : [];
      over.hidden = !later.length;
      if (later.length) {
        const names = later.map((x) => endonym(x.code)).join('、');
        const ot = $('packs-quota-over-title');
        if (ot) ot.textContent = t('firstrun_quota_over_title', '已满 {max} 门：{langs} 会标为「未就绪」').replace('{max}', String(q.max)).replace('{langs}', names);
        const ob = $('packs-quota-over-body');
        if (ob) ob.textContent = t('firstrun_quota_over_body', '要用时点一下补回（约 1–2 秒），同时让出最久没用的语言；不想让就先别勾。');
      }
    }
    const lr = $('packs-legend-ready'); if (lr) lr.textContent = t('firstrun_quota_leg_ready', '已就绪 · 占名额');
    const lc = $('packs-legend-recover'); if (lc) lc.textContent = t('firstrun_quota_leg_recover', '未就绪 · 可补回');
    const la = $('packs-legend-absent'); if (la) la.textContent = t('firstrun_quota_leg_absent', '未下载');
    return q;
  }
  // 满员让出的底部确认框（改稿 H 第 3 / 5b 张）：默认「最久没用」，当前语言对不可选。
  function openYieldSheet(needCode, onDone) {
    const q = quotaRowsNow();
    const pair = quotaPair();
    const reserved = q.rows.filter((r) => r.state === 'ready').map((r) => r.code);
    const yieldable = reserved.filter((c) => ListenCore.canYield(c, pair));
    if (!yieldable.length) return false;
    const def = ListenCore.pickYield(reserved, pair, quotaMem.lastUsed) || yieldable[0];
    packSheet = { need: FirstRun.baseCode(needCode), pick: def, onDone: onDone || null };
    paintPackSheet(q);
    return true;
  }
  let releasePackSheetInert = null;
  function closeYieldSheet() { packSheet = null; try { paintPackChrome(uiLangCode()); } catch (_) { paintPackSheet(quotaRowsNow()); } }
  function paintPackSheet(q0) {
    const back = $('packs-sheet');
    if (!back) return;
    const q = q0 || quotaRowsNow();
    if (!packSheet) {
      if (releasePackSheetInert) { releasePackSheetInert(); releasePackSheetInert = null; }
      back.hidden = true;
      return;
    }
    back.hidden = false;
    if (!releasePackSheetInert) {
      releasePackSheetInert = acquireModalInert(back, { trapTab: true, onEscape: () => closeYieldSheet() });
      const cancel = $('packs-sheet-cancel');
      if (cancel) { try { cancel.focus(); } catch (_) {} }
    }
    const need = packSheet.need;
    const pair = quotaPair();
    const max = q.max;
    const title = $('packs-sheet-title');
    if (title) title.textContent = t('firstrun_quota_sheet_title', '识别语言已满 {max} 门').replace('{max}', String(max));
    const lede = $('packs-sheet-lede');
    if (lede) lede.textContent = t('firstrun_quota_sheet_lede', '要补回 {need}，需要先让出一门。被让出的会变回「未就绪」，再用时补回，约 1–2 秒，不用重新下载。').replace('{need}', endonym(need));
    const pl = $('packs-sheet-pick-label');
    if (pl) pl.textContent = t('firstrun_quota_sheet_pick', '选一门让出（默认：最久没用）');
    const list = $('packs-sheet-list');
    if (list) {
      list.textContent = '';
      for (const row of q.rows.filter((r) => r.state === 'ready')) {
        const item = document.createElement('label');
        item.className = 'quota-pick' + (ListenCore.canYield(row.code, pair) ? '' : ' disabled');
        const radio = document.createElement('input');
        radio.type = 'radio';
        radio.name = 'packs-quota-yield';
        radio.value = row.code;
        radio.checked = packSheet.pick === row.code;
        radio.disabled = !ListenCore.canYield(row.code, pair);
        radio.addEventListener('change', () => { if (!radio.disabled) { packSheet.pick = row.code; paintPackSheet(q); } });
        const name = document.createElement('span');
        name.className = 'quota-pick-name';
        name.textContent = endonym(row.code);
        const when = document.createElement('span');
        when.className = 'quota-pick-when';
        when.textContent = ListenCore.canYield(row.code, pair) ? quotaWhenLabel(row.code) : t('firstrun_quota_in_use', '当前语言对 · 不能让出');
        item.appendChild(radio); item.appendChild(name); item.appendChild(when);
        list.appendChild(item);
      }
    }
    const cancel = $('packs-sheet-cancel'); if (cancel) cancel.textContent = t('firstrun_quota_cancel', '取消');
    const go = $('packs-sheet-go');
    if (go) {
      go.disabled = !packSheet.pick;
      go.textContent = t('firstrun_quota_sheet_go', '让出 {yield} · 补回 {need}')
        .replace('{yield}', endonym(packSheet.pick)).replace('{need}', endonym(need));
    }
    const foot = $('packs-sheet-foot');
    if (foot) foot.textContent = t('firstrun_quota_sheet_foot', '按钮跟着你选的语言变。');
  }
  function quotaWhenLabel(code) {
    const at = Number((quotaMem.lastUsed || {})[code]);
    if (!Number.isFinite(at) || at <= 0) return t('firstrun_quota_never', '最久没用');
    const days = Math.floor((Date.now() - at) / 86400000);
    if (days >= 1) return t('firstrun_quota_days', '最久没用 · {n} 天前').replace('{n}', String(days));
    return t('firstrun_quota_today', '今天用过');
  }
  // 行内「补回 / 下载」（改稿 H 第 2 / 6 张）：名额满时先弹确认框让出一门，否则直接补。
  function onQuotaAction(code, st) {
    if (packsBusy) return;
    const q = quotaRowsNow();
    const reserved = q.rows.filter((r) => r.state === 'ready').map((r) => r.code);
    if (reserved.indexOf(code) >= 0) return;
    if (q.full) { openYieldSheet(code, (need) => ensureOne(need)); return; }
    ensureOne(code);
  }
  // 补回 / 下载一门识别包，然后重探名额与状态。
  async function ensureOne(code) {
    if (packsBusy) return;
    packsBusy = true;
    paintPackBody(uiLangCode());
    paintPackChrome(uiLangCode());
    try {
      if (typeof NativeSpeech !== 'undefined' && NativeSpeech.ensureAssets) {
        const p = NativeSpeech.ensureAssets('stt', [speechLocale(code)]);
        // 与屏 2 同一条纪律：原生不回来不能永远挂住（R3d）。
        await Promise.race([p, new Promise((_res, rej) => setTimeout(() => rej({ reason: 'timeout' }), PackProgress.ASR_PACK_TIMEOUT_MS))]);
        ASRQuota.markInstalled(quotaMem, [code]);
        ASRQuota.saveInstalled(quotaMem);
      }
    } catch (_) { /* 失败就保持原状态，用户可再点 */ }
    packsBusy = false;
    try { await probePacks(); } catch (_) {}
    paintPackChrome(uiLangCode());
    paintPackBody(uiLangCode());
  }

  // 真让出 + 补回（改稿 H 第 4 / 5c 张）：释放选中的名额，再把需要的那门补上。
  async function yieldAndRestore() {
    if (!packSheet) return false;
    const need = packSheet.need;
    const yieldCode = packSheet.pick;
    const done = packSheet.onDone;
    const go = $('packs-sheet-go');
    if (go) { go.disabled = true; go.textContent = t('firstrun_quota_working', '正在补回…'); }
    try {
      if (typeof NativeSpeech !== 'undefined' && NativeSpeech.releaseSlots) {
        await NativeSpeech.releaseSlots([speechLocale(yieldCode)]);
      }
      quotaSnap = (typeof NativeSpeech !== 'undefined' && NativeSpeech.quota) ? NativeSpeech.quota() : quotaSnap;
      ASRQuota.markInstalled(quotaMem, [yieldCode]);   // 让出后仍是「装过」= 可补回
      ASRQuota.saveInstalled(quotaMem);
    } catch (_) {}
    closeYieldSheet();
    if (done) { try { await done(need); } catch (_) {} }
    return true;
  }

  function flavorNow() {
    try { return (Registry.flavor && Registry.flavor()) || 'global'; } catch (_) { return 'global'; }
  }
  function lidSpec() {
    try { return (typeof mtDeviceLidModelsFor === 'function') ? mtDeviceLidModelsFor(flavorNow(), { engine: 'ecapa' }) : null; }
    catch (_) { return null; }
  }
  function vadSpec() {
    try { return (typeof mtDeviceVadFor === 'function') ? mtDeviceVadFor(flavorNow()) : null; }
    catch (_) { return null; }
  }
  function packByteSizes() {
    const out = { kokoro: 0, thai: 0, base: 0 };
    try {
      if (typeof mtDeviceTtsModelsFor === 'function') {
        for (const m of mtDeviceTtsModelsFor(flavorNow())) {
          const sz = (m.files || []).reduce((n, f) => n + (Number(f.size) || 0), 0);
          if (m.lang === 'th') out.thai += sz;
          else if (m.lang === 'zh' || m.lang === 'en') out.kokoro = Math.max(out.kokoro, sz);
        }
      }
      const lid = lidSpec();
      if (lid) out.base += (lid.files || []).reduce((n, f) => n + (Number(f.size) || 0), 0);
      const vad = vadSpec();
      if (vad) out.base += (vad.files || []).reduce((n, f) => n + (Number(f.size) || 0), 0);
    } catch (_) {}
    return out;
  }
  function selectedBytes() {
    const sz = packByteSizes();
    let n = 0;
    // 已经在设备上的不计进「还要下」。勾选一变，这一数就跟着变。
    if (!(packLidReady && packVadReady)) n += sz.base;
    const kokoroOn = FirstRun.kokoroChecked(packLangs, packKokoroOff ? false : undefined);
    const kokoroInstalled = packTtsReady && packTtsProbeLangs.some((c) => c === 'zh' || c === 'en');
    if (kokoroOn && !kokoroInstalled) n += sz.kokoro;
    const thaiInstalled = packTtsReady && packTtsProbeLangs.indexOf('th') >= 0;
    if (packThaiTts && packLangs.indexOf('th') >= 0 && !thaiInstalled) n += sz.thai;
    return n;
  }
  function selectedSizeLabel() {
    const n = selectedBytes();
    return n ? mbLabel(n) : '0 MB';
  }
  function mbLabel(bytes) {
    const n = FirstRun.displayMb(bytes);
    return n ? (n + ' MB') : '';
  }

  // N24v2 D-02：本批勾选的总字节（含已装），给「约 N MB」标签用；不随下载推进缩水。
  function selectedTotalBytes() {
    const sz = packByteSizes();
    let n = Number(sz.base) || 0;
    const kokoroOn = FirstRun.kokoroChecked(packLangs, packKokoroOff ? false : undefined);
    if (kokoroOn) n += Number(sz.kokoro) || 0;
    if (packThaiTts && packLangs.indexOf('th') >= 0) n += Number(sz.thai) || 0;
    return n;
  }
  function packRowWeight(id) {
    const sz = packByteSizes();
    if (id === 'base') return Number(sz.base) || 0;
    if (id === 'tts:zh-en') return Number(sz.kokoro) || 0;
    if (id === 'tts:th') return Number(sz.thai) || 0;
    return 0;
  }
  function dlAggregate() {
    const waiting = packPhase === 'waiting';
    return PackProgress.aggregatePackProgress(packRowIds(), rowPhase, {
      weightOf: packRowWeight,
      totalBytes: selectedTotalBytes(),
      forceIndeterminate: waiting,
    });
  }
  function paintDlProgress() {
    const host = $('packs-dl-progress');
    if (!host) return;
    const dl = packPhase === 'downloading' || packPhase === 'waiting' || !!packsBusy;
    if (!dl) {
      host.hidden = true;
      host.textContent = '';
      return;
    }
    host.hidden = false;
    const agg = dlAggregate();
    let bar = host.querySelector('.packs-dl-bar');
    let fill = host.querySelector('.packs-dl-bar > i');
    let label = host.querySelector('.packs-dl-label');
    if (!bar) {
      host.textContent = '';
      host.className = 'packs-dl-progress';
      const row = document.createElement('div');
      row.className = 'packs-dl-progress-row';
      bar = document.createElement('div');
      bar.className = 'packs-dl-bar';
      bar.setAttribute('role', 'progressbar');
      fill = document.createElement('i');
      fill.setAttribute('aria-hidden', 'true');
      bar.appendChild(fill);
      label = document.createElement('span');
      label.className = 'packs-dl-label';
      row.appendChild(bar);
      row.appendChild(label);
      host.appendChild(row);
    }
    if (agg.indeterminate) {
      bar.classList.add('is-indet');
      bar.removeAttribute('aria-valuenow');
      fill.style.width = '';
      label.textContent = t('firstrun_packs_progress_indet', '下载中');
    } else {
      bar.classList.remove('is-indet');
      const pct = Math.max(0, Math.min(100, agg.pct));
      bar.setAttribute('aria-valuenow', String(pct));
      bar.setAttribute('aria-valuemin', '0');
      bar.setAttribute('aria-valuemax', '100');
      fill.style.width = pct + '%';
      const size = mbLabel(agg.totalBytes);
      label.textContent = size
        ? t('firstrun_packs_progress_pct', '{pct}% · 约 {size}').replace('{pct}', String(pct)).replace('{size}', size)
        : (pct + '%');
    }
  }

  function speechLocale(code) {
    try {
      if (typeof ListenCore !== 'undefined' && ListenCore.toLocale) return ListenCore.toLocale(code);
    } catch (_) {}
    return code;
  }
  // 这一门识别包齐没齐，问 readiness()，不看「别的语言已经就绪」那个总开关。
  function asrLangReady(code) {
    const base = FirstRun.baseCode(code);
    const map = {};
    map[base] = !!packAsrByLang[base];
    return FirstRun.readiness(
      { asr: map, tts: {}, lid: true, vad: true },
      { asrLangs: [base], ttsLangs: [], base: false },
    ).asrPack;
  }
  function rowPhase(id) {
    const row = packRows[id];
    if (row && row.phase) return row;
    if (packPhase === 'done') return { phase: 'ready', pct: 100 };
    if (id === 'base' && packLidReady && packVadReady) return { phase: 'ready', pct: 100 };
    if (id === 'tts:zh-en' && packTtsReady && FirstRun.kokoroChecked(packLangs, packKokoroOff ? false : undefined)) return { phase: 'ready', pct: 100 };
    if (id === 'tts:th' && packTtsReady && packThaiTts) return { phase: 'ready', pct: 100 };
    if (id.indexOf('asr:') === 0 && asrLangReady(id.slice(4))) return { phase: 'ready', pct: 100 };
    return { phase: packPhase === 'downloading' ? 'queued' : '', pct: 0 };
  }
  // 「还剩 N 项」要数的行 = 这一屏真的画出来、且被选中的那些（与 paintPackBody 同一份清单）。
  // 未选中的识别语言行、没勾的朗读行都不在内；base 恒在（必需）。
  function packRowIds() {
    const ids = ['base'];
    if (FirstRun.kokoroChecked(packLangs, packKokoroOff ? false : undefined)) ids.push('tts:zh-en');
    if (packThaiTts && packLangs.indexOf('th') >= 0) ids.push('tts:th');
    for (const code of packLangs) { const c = FirstRun.baseCode(code); if (c) ids.push('asr:' + c); }
    return ids;
  }

  // BEL-326：24h 计数按真实下载单元的 pack_id 走，不按屏幕行号。base 行可能含
  // lid + vad 两个单元；asr/code 与 tts 单元各自独立。
  function pendingPackIds() {
    const out = [];
    if (!(packLidReady && packVadReady)) {
      if (!packVadReady) out.push('vad');
      if (!packLidReady) out.push('lid');
    }
    if (!packTtsReady) {
      for (const u of ttsUnitDefs({ listenMyLang: langPair[0], listenOtherLang: langPair[1], listenPackLangs: packLangs.slice(), listenPackThaiTts: !!packThaiTts })) {
        if (!ttsUnitReady(u.langs)) out.push(u.pack_id);
      }
    }
    if (!packAsrReady && !packAsrUnsupported) {
      for (const loc of firstRunAsrLangs({ listenMyLang: langPair[0], listenOtherLang: langPair[1], listenPackLangs: packLangs.slice(), listenPackThaiTts: !!packThaiTts })) {
        const c = FirstRun.baseCode(loc);
        if (c && !packAsrByLang[c]) out.push('asr_' + c);
      }
    }
    return out;
  }

  function packCooldownLabel(ms) {
    const sec = Math.max(1, Math.ceil((Number(ms) || 0) / 1000));
    return t('firstrun_packs_retry_cooldown', '{n} 秒后可重试').replace('{n}', String(sec));
  }

  // 同一份文案给「到点前再点」和「失败后按钮」两处，避免一个说 15 秒、一个说重试。
  function packRetryGateCopy(gate) {
    if (!gate || gate.ok !== false) return '';
    if (gate.code === 'cooldown') return packCooldownLabel(gate.retryAfterMs);
    if (gate.code === 'manual-limit') {
      return t('firstrun_packs_verify_failed', '这个语言包的文件校验没通过（加载或校验失败），先不自动重试。稍后可到「设置 › 语言包」再试。');
    }
    return t('firstrun_packs_retry_capped', '这个语言包今天的重试次数到上限了。可以先「稍后补包，先进入」，之后到设置里再试。');
  }

  function schedulePackCountdown() {
    if (packCountdownTimer) return;
    packCountdownTimer = setTimeout(() => {
      packCountdownTimer = 0;
      try { paintPackChrome(); } catch (_) { /* 倒计时重画失败不挡下载 */ }
    }, 1000);
  }

  function paintPackChrome(ui) {
    const sec = $('firstrun-packs');
    if (sec) sec.setAttribute('data-phase', packPhase || 'pick');
    paintQuota();
    paintPackSheet();
    if (packSheet) return;   // 确认框开着时不再重画正文按钮（避免把 sheet 盖掉后的状态画乱）
    // 隐藏的探测行给 Mac 探针读「探完了」。下载进行中不覆盖进度句。
    if (!packsBusy) {
      const ttsNote = $('pack-tts-state');
      if (ttsNote) ttsNote.textContent = packTtsReady ? 'ready' : 'missing';
      const asrNote = $('pack-asr-state');
      if (asrNote) asrNote.textContent = packAsrReady ? 'ready' : 'missing';
    }
    const sizes = selectedSizeLabel();
    const title = $('packs-title');
    const lede = $('packs-lede');
    if (packPhase === 'done') {
      if (title) title.textContent = t('firstrun_packs_all_title', '语言包都下好了');
      const names = packLangs.map(endonym).join('、');
      // C3：泰语朗读包没下就别说 ไทย 能朗读。朗读能力只算**真的下过朗读包**的语言。
      const speakNames = [];
      try {
        const kokoroOn = FirstRun.kokoroChecked(packLangs, packKokoroOff ? false : undefined);
        if (packTtsReady && kokoroOn) {
          if (packLangs.indexOf('zh') >= 0) speakNames.push(endonym('zh'));
          if (packLangs.indexOf('en') >= 0) speakNames.push(endonym('en'));
        }
        if (packTtsReady && packThaiTts && packLangs.indexOf('th') >= 0 && packTtsProbeLangs.indexOf('th') >= 0) {
          speakNames.push(endonym('th'));
        }
      } catch (_) {}
      const allSpeak = names && speakNames.length && packLangs.every((c) => speakNames.indexOf(endonym(c)) >= 0);
      if (lede) {
        lede.textContent = allSpeak
          ? t('firstrun_packs_all_lede', '{langs} 可以听译和朗读了。要加别的语言，随时去「设置 · 语言包」里加。').replace('{langs}', names)
          : t('firstrun_packs_all_lede_listen', '{langs} 可以听译了；{speak} 可以朗读。要加别的语言，随时去「设置 · 语言包」里加。')
            .replace('{langs}', names).replace('{speak}', speakNames.join('、') || t('firstrun_packs_base', '听译基础'));
      }
    } else if (packPhase === 'downloading' || packPhase === 'waiting') {
      // N24 文案锁 M-02
      if (title) title.textContent = t('firstrun_packs_dl_title', '正在下载');
      if (lede) lede.textContent = t('firstrun_packs_dl_lede', '可以切到后台，下完再回来');
    } else {
      // N24 文案锁 M-01
      if (title) title.textContent = t('firstrun_packs_pick_title', '选择语言');
      if (lede) lede.textContent = t('firstrun_packs_pick_lede', '勾选你要听译的语言');
    }
    const foot = $('packs-foot');
    if (foot) {
      if (packWaitText) foot.textContent = packWaitText;
      else if (packPhase === 'waiting') foot.textContent = t('firstrun_packs_cell_waiting', '勾选保留着。连上 Wi-Fi 后会自动开始下载。');
      else if (packPhase === 'done') foot.textContent = t('firstrun_packs_all_foot', '都就绪了。进去之后点「说{mine}」或对方的语言键就能开始。').replace('{mine}', endonym(langPair[0]));
      else foot.textContent = t('firstrun_packs_sum', '约 {size} · 含听译基础').replace('{size}', sizes);
    }
    const locked = $('packs-locked');
    if (locked) {
      // N24：下载中锁勾选靠 disabled，不再另挂「语音包」指路句
      locked.hidden = true;
    }
    const privacy = $('packs-privacy');
    if (privacy) {
      // N24：隐私长句移出主路径（IA §3.1）
      privacy.hidden = packPhase !== 'done';
      if (!privacy.hidden) {
        privacy.textContent = t('firstrun_packs_lede', '下好这些，之后你不用再做任何设置 —— 翻译、听译、字幕、朗读都能直接用。声音在你的设备上识别。识别出的文字会发去翻译：自己配了 key 时直接发给你配的服务商；用免费额度时经我们的服务器转发，不保存文字。');
      }
    }
    const dlBusy = !!packsBusy || packPhase === 'downloading' || packPhase === 'waiting';
    // BEL-326：按钮按同一份策略画倒计时 / 上限，disabled 期间点不动；skip 出口不受影响。
    const userGate = packRetry.gateFor(pendingPackIds(), 'user', Date.now());
    const errEl = $('packs-err');
    const failed = !!(errEl && !errEl.hidden && errEl.textContent);
    const capped = !dlBusy && packPhase !== 'done'
      && !!(userGate && userGate.ok === false && isPackRetryCapCode(userGate.code));
    if (packsManage && capped && errEl && errEl.hidden) {
      errEl.hidden = false;
      errEl.textContent = packRetryGateCopy(userGate);
    }
    const go = $('packs-go');
    if (go) {
      go.disabled = dlBusy;
      // N24v2 D-03：齐态无主 CTA；自动跳
      if (packPhase === 'done') {
        go.hidden = true;
        go.textContent = '';
        go.disabled = true;
      } else {
        go.hidden = false;
        if ((failed || (packsManage && capped)) && !dlBusy) {
          if (userGate && userGate.ok === false) {
            if (userGate.code === 'cooldown') {
              go.textContent = packCooldownLabel(userGate.retryAfterMs);
              go.disabled = true;
              schedulePackCountdown();
            } else {
              go.textContent = t('firstrun_packs_retry_later_settings', '稍后在设置里再试');
              go.disabled = true;
            }
          } else {
            go.textContent = t('firstrun_packs_retry', '重试');
            go.disabled = false;
          }
        } else if (dlBusy) {
          const agg = dlAggregate();
          go.textContent = agg.indeterminate
            ? t('firstrun_packs_busy', '下载中')
            : t('firstrun_packs_busy_pct', '下载中 {n}%').replace('{n}', String(agg.pct));
        } else {
          go.textContent = packAsrUnsupported
            ? t('firstrun_packs_go_tts', '只下朗读，继续')
            : t('firstrun_packs_go', '下载并继续');
        }
      }
    }
    const resetBtn = $('packs-retry-reset');
    if (resetBtn) {
      const showReset = capped && (failed || packsManage);
      resetBtn.hidden = !showReset;
      resetBtn.disabled = dlBusy;
      resetBtn.textContent = t('firstrun_packs_retry_reset_network', '我已切换网络，重新尝试');
    }
    // BEL-269：只有「两次都失败、且不在下载/管理/完成态」才露备用出口。成功路径、
    // 其他状态一律 hidden；它是 link，不是第二个填色按钮（R6）。
    const skip = $('packs-skip');
    if (skip) {
      const acts = packsFailureActions({ failed, busy: dlBusy, manage: packsManage, phase: packPhase });
      skip.hidden = !acts.skip;
      skip.disabled = dlBusy;
      skip.textContent = t('firstrun_packs_skip', '稍后补包，先进入');
    }
    try { paintDlProgress(); } catch (_) {}
  }

  function statusText(id, selected) {
    // N24 M-02：未勾行不显示进度（置灰靠 is-dim）
    if (!selected && id !== 'base') return '';
    const row = rowPhase(id);
    if (row.phase === 'ready') return t('firstrun_packs_done', '已就绪');
    if (row.phase === 'queued') return t('firstrun_packs_queued', '排队中');
    if (row.phase === 'downloading') {
      const pct = Math.round(Number(row.pct) || 0);
      if (row.done && row.total) {
        return t('firstrun_packs_row_pct', '{pct}% · {done} / {total}')
          .replace('{pct}', String(pct)).replace('{done}', row.done).replace('{total}', row.total);
      }
      return pct + '%';
    }
    return '';
  }
  function pickRightStatus(ready) {
    return ready ? t('firstrun_packs_done', '已就绪') : t('firstrun_quota_tag_absent', '未下载');
  }

  function makeRow(o) {
    const row = document.createElement(o.noBox ? 'div' : 'label');
    row.className = 'pack-line' + (o.locked ? ' is-locked' : '') + (o.dim ? ' is-dim' : '') + (o.state ? ' is-' + o.state : '');
    if (o.noBox) {
      const dot = document.createElement('span');
      dot.className = 'pack-line-dot';
      dot.setAttribute('data-state', o.state || 'absent');
      row.appendChild(dot);
    } else {
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.checked = !!o.checked;
      box.disabled = !!o.disabled;
      if (o.code) box.setAttribute('data-pack-lang', o.code);
      if (o.kind) box.setAttribute('data-pack-kind', o.kind);
      box.addEventListener('change', () => { if (o.onChange) o.onChange(box.checked); });
      row.appendChild(box);
    }
    const main = document.createElement('span');
    main.className = 'pack-line-main';
    const nameRow = document.createElement('span');
    nameRow.className = 'pack-line-name-row';
    const name = document.createElement('span');
    name.className = 'pack-line-name';
    name.textContent = o.name || '';
    nameRow.appendChild(name);
    if (o.tag) {
      const tag = document.createElement('span');
      tag.className = 'pack-line-tag ' + (o.tagState || 'absent');
      tag.textContent = o.tag;
      nameRow.appendChild(tag);
    }
    const sub = document.createElement('span');
    sub.className = 'pack-line-sub';
    sub.textContent = o.sub || '';
    main.appendChild(nameRow);
    if (o.sub) main.appendChild(sub);
    const st = document.createElement('span');
    st.className = 'pack-line-status';
    st.id = 'pack-st-' + o.id;
    st.textContent = o.status || '';
    row.appendChild(main);
    row.appendChild(st);
    if (o.action) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'pack-line-act' + (o.actionKind === 'recover' ? ' recover' : '');
      btn.id = 'pack-act-' + o.id;
      btn.textContent = o.action;
      btn.disabled = !!o.actionDisabled;
      if (o.onAction) btn.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); o.onAction(); });
      row.appendChild(btn);
    }
    return row;
  }

  function paintPackBody(ui) {
    const body = $('packs-body');
    if (!body) return;
    body.textContent = '';
    const catalog = langCatalog();
    const vis = FirstRun.visibleLangs(catalog, ui);
    const byCode = {};
    for (const item of catalog) byCode[item.code] = item;
    const locked = packsBusy || packPhase === 'downloading' || packPhase === 'done';
    const dlPhase = packPhase === 'downloading' || packPhase === 'waiting';
    const paintLang = (code) => {
      const item = byCode[code];
      if (!item) return;
      const checked = packLangs.indexOf(code) >= 0;
      const q = quotaStateByCode();
      const st = q.by[code] || 'absent';
      const bits = [];
      if (code === FirstRun.baseCode(ui)) bits.push(t('firstrun_packs_system', '系统语言'));
      const row = rowPhase('asr:' + code);
      const downloading = row.phase === 'downloading' || row.phase === 'queued';
      if (packsManage) {
        // 管理屏（改稿 H 第 2 / 6 张）：无勾选框，状态点 + 本名 + 标签 + 动作。
        body.appendChild(makeRow({
          id: 'asr-' + code, code, kind: 'asr', noBox: true, state: st, name: item.label,
          sub: bits.join(' · '), tag: quotaTagText(st), tagState: st,
          status: downloading ? statusText('asr:' + code, true) : quotaStatusText(st),
          action: st === 'recoverable' ? t('firstrun_quota_recover_btn', '补回')
            : (st === 'absent' ? t('firstrun_quota_download_btn', '下载') : ''),
          actionKind: st === 'recoverable' ? 'recover' : 'download',
          actionDisabled: locked,
          onAction: () => onQuotaAction(code, st),
        }));
      } else {
        const later = checked ? plan.later.find((x) => x.code === code) : null;
        // N24 M-01：右态仅「未下载 / 已就绪」；下载中显示进度；未勾置灰不显示进度
        let right = '';
        let tag = '';
        let tagState = '';
        if (later) {
          tag = t('firstrun_quota_tag_later', '未就绪 · 第 {n} 门').replace('{n}', String(later.nth));
          tagState = 'recoverable';
          right = t('firstrun_quota_skip_now', '这次不下载');
        } else if (dlPhase) {
          right = statusText('asr:' + code, checked);
        } else {
          right = pickRightStatus(st === 'ready' || asrLangReady(code));
        }
        body.appendChild(makeRow({
          id: 'asr-' + code, code, kind: 'asr', name: item.label, checked, disabled: locked,
          state: later ? 'recoverable' : st,
          tag, tagState,
          sub: bits.join(' · '),
          status: right,
          dim: dlPhase && !checked,
          locked, onChange: (on) => toggleLang(code, on, ui),
        }));
      }
    };
    const plan = asrPlan();
    for (const code of vis.pinned) paintLang(code);
    if (vis.rest.length && !packMoreOpen) {
      const more = document.createElement('button');
      more.type = 'button';
      more.className = 'link packs-more';
      more.id = 'packs-more';
      more.textContent = t('firstrun_packs_more', '其他 {n} 种语言').replace('{n}', String(vis.rest.length));
      more.addEventListener('click', () => { packMoreOpen = true; paintPackBody(ui); });
      body.appendChild(more);
    } else {
      for (const code of vis.rest) paintLang(code);
    }
    // N24：名额未满小字（大卡已在 paintQuota 收掉）；D-02：下载态不常显，让进度抢主视线
    try {
      const qn = quotaRowsNow();
      if (!packsManage && !qn.full && !dlPhase) {
        const tip = document.createElement('p');
        tip.className = 'note packs-quota-mini';
        tip.id = 'packs-quota-mini';
        tip.textContent = t('firstrun_quota_mini', '识别最多 5 门');
        body.appendChild(tip);
      }
    } catch (_) {}
    // N24：三大块默认折叠；D-02 下载态改「进度详情」，勿再开第二套详情叙事
    const details = document.createElement('details');
    details.className = 'packs-details';
    details.id = 'packs-details';
    details.open = !!packDetailsOpen;
    details.addEventListener('toggle', () => { packDetailsOpen = !!details.open; });
    const sum = document.createElement('summary');
    sum.className = 'packs-details-sum';
    sum.textContent = dlPhase
      ? t('firstrun_packs_details_progress', '进度详情')
      : t('firstrun_packs_details', '下载内容详情');
    details.appendChild(sum);
    const detailBody = document.createElement('div');
    detailBody.className = 'packs-details-body';
    const sizes = packByteSizes();
    const kokoroOn = FirstRun.kokoroChecked(packLangs, packKokoroOff ? false : undefined);
    const kokoroLangs = packLangs.filter((c) => c === 'zh' || c === 'en');
    const appendDetail = (row) => { detailBody.appendChild(row); };
    if (byCode.zh || byCode.en) {
      const label = kokoroLangs.length ? kokoroLangs.map(endonym).join(' + ') : [endonym('zh'), endonym('en')].join(' + ');
      appendDetail(makeRow({
        id: 'tts-zh-en', kind: 'tts', name: t('firstrun_packs_tts_shared', '朗读 · {langs}').replace('{langs}', label),
        checked: kokoroOn, disabled: locked || kokoroLangs.length === 0,
        dim: dlPhase && !kokoroOn,
        sub: dlPhase ? '' : (t('firstrun_packs_tts_shared_note', '一个包覆盖中英两门；勾了中文或 English 就自动带上')
          + ' · ' + t('firstrun_packs_bytes', '约 {size}').replace('{size}', mbLabel(sizes.kokoro))),
        status: statusText('tts:zh-en', kokoroOn), locked,
        onChange: (on) => { packKokoroOff = !on; persistSelection(); paintPackChrome(ui); paintPackBody(ui); },
      }));
    }
    if (byCode.th) {
      const thOn = !!(packThaiTts && packLangs.indexOf('th') >= 0);
      appendDetail(makeRow({
        id: 'tts-th', kind: 'tts-th', name: t('firstrun_packs_tts_one', '朗读 · {lang}').replace('{lang}', endonym('th')),
        checked: thOn, disabled: locked,
        dim: dlPhase && !thOn,
        sub: dlPhase ? '' : (t('firstrun_packs_tts_th_note', '默认不勾。不下也能听译，看译文，只是泰语译文不朗读')
          + ' · ' + t('firstrun_packs_optional', '约 {size} · 可选').replace('{size}', mbLabel(sizes.thai))),
        status: statusText('tts:th', thOn), locked,
        onChange: (on) => { packThaiTts = !!on; persistSelection(); paintPackChrome(ui); paintPackBody(ui); },
      }));
    }
    appendDetail(makeRow({
      id: 'base', kind: 'base', name: t('firstrun_packs_base', '听译基础'),
      checked: true, disabled: true, locked: true,
      sub: dlPhase ? '' : (t('firstrun_packs_base_note', '分辨谁在说哪门语言，下好才能开始听')
        + ' · ' + t('firstrun_packs_required', '约 {size} · 必需').replace('{size}', mbLabel(sizes.base))),
      status: statusText('base', true),
    }));
    // D-02：下载态进度详情补上已勾识别语言（行右 xx% / 已就绪）；未勾不出现
    if (dlPhase && !packsManage) {
      for (const code of packLangs) {
        const item = byCode[code];
        if (!item) continue;
        appendDetail(makeRow({
          id: 'asr-dl-' + code, code, kind: 'asr', name: item.label,
          checked: true, disabled: true, locked: true,
          status: statusText('asr:' + code, true),
        }));
      }
    }
    details.appendChild(detailBody);
    body.appendChild(details);
  }

  function toggleLang(code, on, ui) {
    if (packsBusy || packPhase === 'downloading') return;
    if (on) {
      if (packLangs.indexOf(code) < 0) packLangs.push(code);
      if (code === 'zh' || code === 'en') packKokoroOff = false;
    } else {
      packLangs = packLangs.filter((c) => c !== code);
      if (packLangs.indexOf('zh') < 0 && packLangs.indexOf('en') < 0) packKokoroOff = true;
      if (code === 'th') packThaiTts = false;
    }
    persistSelection();
    paintPackChrome(ui);
    paintPackBody(ui);
  }

  function setRow(id, patch) {
    packRows[id] = Object.assign({}, packRows[id] || {}, patch);
    const el = $('pack-st-' + String(id).replace(':', '-'));
    if (el) el.textContent = statusText(id, patch.phase !== 'unselected');
    // 行状态一变，按钮的「还剩 N 项」也要跟着重算。原来只改这一行的字、按钮要等下一次
    // paintPackChrome 才更新 ⇒ 基础组件刚就绪的那一秒按钮还写「还剩 2 项」而界面只剩 1 项
    // （R5 现场抓到的 11 次不一致）。paintPackChrome 不写行、不会递归。
    try { paintPackChrome(); } catch (_) {}
  }

  function networkKind() {
    try {
      if (typeof window !== 'undefined' && window.__mtNetworkKind) return Promise.resolve(String(window.__mtNetworkKind));
    } catch (_) {}
    if (typeof NativeSpeech !== 'undefined' && NativeSpeech.networkKind) return NativeSpeech.networkKind();
    try {
      const c = typeof navigator !== 'undefined' && (navigator.connection || navigator.mozConnection);
      if (c && /cell/i.test(String(c.type || ''))) return Promise.resolve('cellular');
      if (c && /wifi|ethernet/i.test(String(c.type || ''))) return Promise.resolve('wifi');
    } catch (_) {}
    return Promise.resolve('unknown');
  }

  function paintCellular() {
    const sizes = selectedSizeLabel();
    const title = $('packs-cell-title');
    const body = $('packs-cell-body');
    if (title) title.textContent = t('firstrun_packs_cell_title', '现在用的是蜂窝网络');
    if (body) body.textContent = t('firstrun_packs_cell_body', '这次要下约 {size}（系统语言包另算，大小由系统决定），可能产生流量费用。').replace('{size}', sizes);
    const wait = $('packs-cell-wait');
    const go = $('packs-cell-go');
    if (wait) wait.textContent = t('firstrun_packs_cell_wait', '等连上 Wi-Fi');
    if (go) go.textContent = t('firstrun_packs_cell_go', '用蜂窝下载');
  }

  async function onPacksGo() {
    // D-03：齐态出口是自动跳；若残态点到，也走 dismiss，不开听译
    if (packPhase === 'done') { await dismissPacksAfterDone(); return; }
    if (packsBusy) return;
    // BEL-326：冷却 / 24h 上限挡住时，连 BEL-327 的「删本地候选」都不该发生 ——
    // 先过同一份策略再决定要不要消费一次删除预算。
    const preGate = packRetry.gateFor(pendingPackIds(), 'user', Date.now());
    if (preGate && preGate.ok === false) { showPackRetryBlocked(preGate); return; }
    const kind = await networkKind();
    if (FirstRun.needsCellularConfirm(kind) && !cellConfirmed) {
      paintCellular();
      const cell = $('packs-cellular');
      if (cell) cell.hidden = false;
      return;
    }
    // BEL-327：load/other 的手动重试先删本地候选（一次限额），清掉同大小残件再下。
    // 只在用户的「重试」手势里触发；心跳/自动重试不走这里。
    if (lastVadFailReason && vadRepairBudget.take(lastVadFailReason)) {
      const vad = vadSpec();
      if (vad && typeof NativeSpeech !== 'undefined' && NativeSpeech.resetVad) {
        try { await NativeSpeech.resetVad(vad); } catch (_) {}
      }
    }
    await runFirstRunPacks('user');
  }

  async function onPacksRetryReset() {
    if (packsBusy || packPhase === 'downloading' || packPhase === 'waiting' || packPhase === 'done') return;
    const ids = pendingPackIds();
    packRetry.resetManualCap(ids.length ? ids : undefined, Date.now());
    const err = $('packs-err');
    if (err) err.hidden = true;
    await onPacksGo();
  }

  function onCellWait() {
    const plan = FirstRun.cellularPlan('wait');
    waitWifi = !!plan.waitWifi;
    const cell = $('packs-cellular');
    if (cell) cell.hidden = true;
    packPhase = 'waiting';
    const foot = $('packs-foot');
    if (foot) foot.textContent = t('firstrun_packs_cell_waiting', '勾选保留着。连上 Wi-Fi 后会自动开始下载。');
    if (netUnsub) { try { netUnsub(); } catch (_) {} netUnsub = null; }
    if (typeof NativeSpeech !== 'undefined' && NativeSpeech.onNetwork) {
      netUnsub = NativeSpeech.onNetwork((k) => {
        if (waitWifi && k === 'wifi') { waitWifi = false; cellConfirmed = true; runFirstRunPacks('resume'); }
      });
    }
  }

  function onCellGo() {
    const plan = FirstRun.cellularPlan('cellular');
    if (!plan.download) return;
    cellConfirmed = true;
    const cell = $('packs-cellular');
    if (cell) cell.hidden = true;
    runFirstRunPacks('user');
  }

  async function openPackManager() {
    packsManage = true;
    packPhase = 'pick';
    await readPacksSkipped();   // 冷启后第一次直接进设置也能知道「上次是跳过进来的」
    const settings = $('app-settings');
    if (settings) settings.hidden = true;
    await paintFirstRun(currentSession || true);
  }

  function closePackManager() {
    packsManage = false;
    const sec = $('firstrun-packs');
    if (sec) sec.hidden = true;
    const cell = $('packs-cellular');
    if (cell) cell.hidden = true;
    showOnlySection(document, 'app-settings');
    firstRunScreen = 'home';
    paintPacksPending();
  }

  const ASR_PACK_TIMEOUT_MS = PackProgress.ASR_PACK_TIMEOUT_MS;

  // BEL-226：一次真实下载单元 = 一条 start → ok/fail。token 里的 download_id 串起三态；
  // ok 只在这个 await 正常返回（原生已安装/校验通过）之后发 —— 进度 100% 不触发。
  // BEL-269：单次尝试仍是一条 start → ok/fail；自动重试是**再调用一次**这里，
  // 所以两次都失败时 start/fail 各 2 条，且不会凭空发 ok。
  // BEL-268：`stage` 是这次失败所属的下载阶段（base/asr/tts/vad）。它只编码进既有
  // `code` 的 id 串（如 download_asr），不新增事件属性 —— 白名单没有 `stage`，
  // 多一个键会让 bt-ingest 整条拒收（HTTP 200 静默丢）。失败 reason 仍走
  // TelemetrySession.packFail 的六值归一（e.reason 在那里读）。
  function runPackUnit(info, fn, stage) {
    // BEL-326：每个真正发起的单元按 pack_id 记一次尝试；成功后归零。失败只标记
    // 最后一个单元，由 runFirstRunPacks 的 catch 在一轮结束时记一次冷却（自动再跑
    // 那一次算在同一轮里，不把 15s 阶梯直接翻成 60s）。
    const packId = info && info.pack_id;
    if (packId) packRetry.noteAttempt(packId, packAttemptKind);
    return reportPackUnit(TelemetrySession, info, fn, (e) => packFailCode(e, stage)).then(
      (r) => { if (packId) packRetry.noteSuccess(packId); return r; },
      (e) => {
        if (packId) {
          packLastFailedId = packId;
          if (e && typeof e === 'object' && !e.mtPackId) {
            try { e.mtPackId = packId; } catch (_) {}
          }
        }
        throw e;
      },
    );
  }

  async function downloadBase() {
    const name = t('firstrun_packs_base', '听译基础');
    if (packLidReady && packVadReady) { setRow('base', { phase: 'ready', pct: 100, name }); return; }
    // BEL-293：当前单元的 info 就是失败归因上下文；onProg 把已有进度写进
    // info.progress（不新增轮询），LID 失败时再补 ModelSources 的真实 tier。
    let packInfo = null;
    const onProg = (m) => {
      const named = FirstRun.nameProgress(Object.assign({}, m, { name: name }), name);
      const pct = Math.round((Number(named.fraction) || 0) * 100);
      if (packInfo) packInfo.progress = pct;
      setRow('base', { phase: 'downloading', pct, name: named.name });
    };
    if (!packVadReady && typeof NativeSpeech !== 'undefined' && NativeSpeech.ensureVad) {
      const vad = vadSpec();
      if (vad) {
        packInfo = {
          pack_kind: 'vad', pack_id: 'vad', surface: packSurfaceNow(),
          source: packSourceFromSpec(vad),
          // VAD 与 LID 同一套 ModelSources：tier 在失败时才确定；直调路径不写 tier。
          size: packSizeFromSpec(vad), progress: 0,
        };
        try {
          await runPackUnit(packInfo, async () => {
            if (typeof ModelSources !== 'undefined' && ModelSources && typeof ModelSources.run === 'function') {
              const r = await ModelSources.run([vad], flavorNow(), (spec) => NativeSpeech.ensureVad(spec[0], onProg));
              if (r && r.ok === false) {
                packInfo.tier = packTierFromAttempts(r.attempts);
                throw Object.assign(new Error(String(r.why || 'vad')), {
                  mtBaseFailed: true,
                  reason: r.why || 'download',
                  tier: packInfo.tier,
                  size: packInfo.size,
                  progress: packInfo.progress,
                });
              }
            } else {
              await NativeSpeech.ensureVad(vad, onProg);
            }
          }, 'vad');
        } catch (e) {
          // BEL-327：记住失败原因，下一次「用户手动重试」才有资格删候选再下。
          lastVadFailReason = String((e && e.reason) || '');
          throw e;
        }
        packVadReady = true;
        vadRepairBudget.settle(true);   // 这次真装成了 ⇒ 下一次新损坏可再用一次
        lastVadFailReason = '';
      }
    }
    if (!packLidReady && typeof NativeSpeech !== 'undefined' && NativeSpeech.ensureLid) {
      const lid = lidSpec();
      if (lid) {
        packInfo = {
          pack_kind: 'lid', pack_id: 'lid', surface: packSurfaceNow(),
          source: packSourceFromSpec(lid),
          // LID 走 ModelSources 时 tier 在失败时才确定；直调路径不写 tier。
          size: packSizeFromSpec(lid), progress: 0,
        };
        await runPackUnit(packInfo, async () => {
          if (typeof ModelSources !== 'undefined' && ModelSources && typeof ModelSources.run === 'function') {
            const r = await ModelSources.run([lid], flavorNow(), (spec) => NativeSpeech.ensureLid(spec[0], onProg));
            if (r && r.ok === false) {
              packInfo.tier = packTierFromAttempts(r.attempts);
              throw Object.assign(new Error(String(r.why || 'lid')), {
                mtBaseFailed: true,
                reason: r.why || 'download',
                tier: packInfo.tier,
                size: packInfo.size,
                progress: packInfo.progress,
              });
            }
          } else {
            await NativeSpeech.ensureLid(lid, onProg);
          }
        }, 'base');
      }
      packLidReady = true;
    }
    setRow('base', { phase: 'ready', pct: 100, name });
  }

  async function downloadTts(s) {
    const units = ttsUnitDefs(s);
    if (!units.length) { packTtsReady = true; return; }
    if (packTtsReady) {
      for (const u of units) setRow(u.pack_id === 'tts_th' ? 'tts:th' : 'tts:zh-en', { phase: 'ready', pct: 100 });
      return;
    }
    if (typeof LearnTTS === 'undefined' || !LearnTTS.ensureDeviceReady) return;
    // BEL-293：当前 TTS 单元的归因上下文；onProg 只写已有 fraction，不新增轮询。
    let packInfo = null;
    const onProg = (m) => {
      const el = $('pack-tts-state');
      if (m && m.state === 'switching') {
        if (el) el.textContent = t('tts_pack_fallback', '地址不可用，换一个重试…');
        return;
      }
      const named = FirstRun.nameProgress(m, (m && m.locale) || units[0].langs[0] || 'tts');
      const pct = Math.round((Number(named.fraction) || 0) * 100);
      if (packInfo) packInfo.progress = pct;
      const rowId = FirstRun.baseCode(named.locale) === 'th' ? 'tts:th' : 'tts:zh-en';
      setRow(rowId, { phase: 'downloading', pct, name: named.name });
      if (el) {
        el.textContent = t('tts_pack_downloading', '正在下载离线朗读 · {lang} · {pct}%')
          .replace('{lang}', named.name).replace('{pct}', String(pct));
      }
    };
    // 按单元逐次 ensureDeviceReady：中英共用一个包（一次），泰语单独一个包（一次）。
    // 这样每个真正去下的资源都有自己的 download_id / attempt，失败也归得到具体单元；
    // 仍然只传 firstRunLocales(s) 里的语言（#565：没勾的泰语不会被下）。
    for (const u of units) {
      const rowId = u.pack_id === 'tts_th' ? 'tts:th' : 'tts:zh-en';
      if (ttsUnitReady(u.langs)) { setRow(rowId, { phase: 'ready', pct: 100 }); continue; }
      packInfo = {
        pack_kind: 'tts', pack_id: u.pack_id, locale: u.locale, surface: packSurfaceNow(),
        source: packSourceFromSpec(ttsModelsForUnit(u.langs)),
        // 真实换源层级要等 ensureDeviceReady 返回 attempts 才确定；判不出就不写。
        size: packSizeFromSpec(ttsModelsForUnit(u.langs)), progress: 0,
      };
      await runPackUnit(packInfo, async () => {
        const r = await LearnTTS.ensureDeviceReady(onProg, DEVICE_TTS_ENGINE, u.langs);
        if (r && r.ok === false) {
          // BEL-293：code 仍是 tts_failed（看板前缀不变），why 进 detail；
          // message 仍带 attempts，只给人看，不参与遥测。
          const why = String(r.why || r.reason || 'failed');
          const tier = packTierFromAttempts(r.attempts);
          packInfo.tier = tier;
          throw Object.assign(new Error(why + (r.attempts ? ' · ' + r.attempts : '')), {
            mtTtsFailed: true,
            why,
            reason: why,
            tier,
            size: packInfo.size,
            progress: packInfo.progress,
          });
        }
        return r;
      }, 'tts');
      for (const c of u.langs) if (packTtsLangs.indexOf(FirstRun.baseCode(c)) < 0) packTtsLangs.push(FirstRun.baseCode(c));
      setRow(rowId, { phase: 'ready', pct: 100 });
    }
    packTtsReady = true;
  }

  async function downloadAsr(s) {
    if (packAsrReady || packAsrUnsupported) {
      for (const loc of firstRunAsrLangs(s)) {
        const code = FirstRun.baseCode(loc);
        setRow('asr:' + loc, { phase: 'ready', pct: 100, name: endonym(loc) });
        // 系统不支持这门识别语种：另记 fail{unsupported}，绝不当成下载成功（也不发 start）。
        if (packAsrUnsupported && !packAsrByLang[code]) {
          try {
            await TelemetrySession.packUnsupported({
              pack_kind: PACK_KIND_ASR, pack_id: 'asr_' + code, locale: code,
              surface: packSurfaceNow(), source: 'system',
              // ASR 直调 ensureAssets：没有换源链（tier 省略）；系统包大小 ⇒ 未知 0。
              // 原生判据是 probe reason='locale'，透传给 detail（只认原生 reason）。
              reason: 'locale', size: 0, progress: 0,
            });
          } catch (_) {}
        }
      }
      return;
    }
    if (typeof NativeSpeech === 'undefined' || !NativeSpeech.ensureAssets) return;
    const langs = firstRunAsrLangs(s);
    for (const loc of langs) setRow('asr:' + loc, { phase: 'queued', pct: 0, name: endonym(loc) });
    for (const loc of langs) {
      const code = FirstRun.baseCode(loc);
      // BEL-269：自动重试会重跑整段下载；已落地的这一门不能再下一次，否则重试会
      // 凭空多出 start/ok 两条事件，也会重复占用下载带宽。
      if (packAsrByLang[code]) {
        setRow('asr:' + loc, { phase: 'ready', pct: 100, name: endonym(loc) });
        continue;
      }
      setRow('asr:' + loc, { phase: 'downloading', pct: 0, name: endonym(loc) });
      // BEL-326：系统识别包开始等回执时就把「最多约 2 分钟」露出来；120s 到点后
      // 失败分支换成票面指定的「没有返回」句。文案是唯一来源，paint 只读 packWaitText。
      const asrInfo = {
        pack_kind: 'asr', pack_id: 'asr_' + code, locale: code,
        surface: packSurfaceNow(), source: 'system',
        // ASR 直调 ensureAssets：没有换源链（tier 省略）；系统包大小 ⇒ 未知 0。
        size: 0, progress: 0,
      };
      packWaitText = t('firstrun_packs_system_wait', '正在等待系统语言包，最多约 2 分钟');
      try { paintPackChrome(); } catch (_) {}
      try {
        await runPackUnit(asrInfo, async () => {
          let timer = null;
          let asrLast = '';
          const timeout = new Promise((_res, rej) => {
            timer = setTimeout(() => {
              const e = new Error('stt-timeout');
              e.mtSttTimeout = true;
              e.mtAsrLast = asrLast;
              e.reason = 'timeout';
              rej(e);
            }, ASR_PACK_TIMEOUT_MS);
          });
          try {
            await Promise.race([NativeSpeech.ensureAssets('stt', [speechLocale(loc)], (m) => {
              if (!m) return;
              const named = FirstRun.nameProgress(Object.assign({}, m, { name: endonym(loc) }), endonym(loc));
              const pct = (typeof named.fraction === 'number') ? Math.round(named.fraction * 100) : 0;
              asrInfo.progress = pct;
              const extra = [];
              if (m.status) extra.push('status=' + m.status);
              if (typeof m.total === 'number') extra.push('bytes=' + (m.completed || 0) + '/' + m.total);
              asrLast = String(named.state || '') + ' ' + pct + '%' + (extra.length ? ' · ' + extra.join(' ') : '');
              setRow('asr:' + loc, { phase: 'downloading', pct, name: named.name });
              const el = $('pack-asr-state');
              if (el) el.textContent = named.name + ' ' + pct + '%';
            }), timeout]);
          } finally { clearTimeout(timer); }
        }, 'asr');
      } finally {
        packWaitText = '';
      }
      // BEL-269：重试幂等键用 baseCode；BEL-268 只改 code 后缀，不改这个键。
      packAsrByLang[code] = true;
      setRow('asr:' + loc, { phase: 'ready', pct: 100, name: endonym(loc) });
    }
  }

  // N24v2 D-03：齐态自动 dismiss —— 首启硬门→首页；设置/补回→回来源。不开听译。
  async function dismissPacksAfterDone() {
    if (packsManage) {
      closePackManager();
      packPhase = 'pick';
      return;
    }
    const sec = $('firstrun-packs');
    if (sec) sec.hidden = true;
    const cell = $('packs-cellular');
    if (cell) cell.hidden = true;
    const seen = await readObSeen();
    if (!seen) {
      try { await new Promise((r) => chrome.storage.local.set({ [OB_SEEN]: 1 }, r)); } catch (_) {}
    }
    // 自动进首页：不 trackIntent('listen')、不 AppListen.open
    showOnlySection(document, 'signed-in');
    firstRunScreen = 'home';
    packPhase = 'pick';
    const skip = $('packs-skip');
    if (skip) skip.hidden = true;
    paintPacksPending();
  }

  // BEL-269：失败后的备用出口。写的就是 listenPacksDone（与成功同一个键），所以
  // 下次冷启动 FirstRun.step 直接 home；先进首页，不打开听译页。
  // 另写 listenPacksSkipped：路由仍只看 done（不会被拉回包屏），但首页要知道
  // 「包还没齐」，从而挂横幅、把听译/字幕/朗读入口画成不可用并说明原因。
  async function onPacksSkip() {
    if (packsBusy || packsManage) return;
    const err = $('packs-err');
    // 重试/手动重试一开始就收掉上一次的失败态（含 #packs-skip），下载中不露失败出口。
    if (err) err.hidden = true;
    const skip = $('packs-skip');
    if (skip) skip.hidden = true;
    // 作废正在跑的这一轮（正常情况下 busy 已挡住，这里多一道保险）：跳过之后任何
    // 迟到的自动重试都不得再发 start/fail。
    packRunSeq += 1;
    await skipPacksToHome({
      persist: () => writePacksDone({ skipped: true }),
      enterHome: async () => { await dismissPacksAfterDone(); },
    });
    try {
      if (typeof MTTelemetry !== 'undefined' && MTTelemetry.track) {
        MTTelemetry.track('packs_skip', { reason: 'fail_skip' });
      }
    } catch (_) {}
  }

  // BEL-226/268 失败 code 的归一化（download → download_<stage>）在 pack-unit.js。
  // 这里保留注释锚点：四个下载单元仍各自把阶段经 runPackUnit 的第 3 个参数传进去。

  // BEL-326：在真正开下之前被冷却 / 24h 上限挡住时，画一个可读的失败态。
  // 「稍后补包，先进入」仍由 paintPackChrome 按 failed 露出，不锁死在包屏。
  function showPackRetryBlocked(gate) {
    packsBusy = false;
    packPhase = 'pick';
    const err = $('packs-err');
    if (err) {
      err.hidden = false;
      err.textContent = packRetryGateCopy(gate);
    }
    try { paintPackChrome(); } catch (_) {}
    try { paintFirstRun(currentSession); } catch (_) {}
  }

  async function runFirstRunPacks(source) {
    // 心跳/重绘没有用户手势，不允许开始一轮真实下载；跳过之后后台也不许自动再试。
    // 设置页的「管理/下载」走 source:'user'，是用户主动重试，仍然放行。
    // BEL-326：同一份来源闸后面再查冷却 / 24h 上限；被挡时不发任何下载。
    const gateIds = pendingPackIds();
    const retryGate = packRetry.gateFor(gateIds, source === 'user' ? 'user' : 'auto', Date.now());
    // 既有来源闸原样保留（心跳/重绘进不来，跳过之后后台也进不来）。
    if (!packAttemptAllowed({ busy: packsBusy, skipped: packsSkippedMem, source })) return;
    if (retryGate && retryGate.ok === false) {
      if (source === 'user') showPackRetryBlocked(retryGate);
      return;
    }
    // BEL-326 的扩展闸：5s 自动再跑窗口与冷却/上限。
    if (!packAttemptAllowed({
      busy: packsBusy, skipped: packsSkippedMem, source,
      autoWindow: packAutoWindow, retryGate,
    })) return;
    packsBusy = true;
    const runId = ++packRunSeq;
    packLastFailedId = '';
    packPhase = 'downloading';
    // BEL-226：不再按「整批」发一条 start/ok/fail —— 每个真正下载的单元由 download*()
    // 里的 runPackUnit() 各自发 start → ok/fail（同一个 download_id）。这里只负责编排。
    // 把当前这一对**落盘**（#564）：选「默认值」不触发 change 时，重画不能按「未设置」重算。
    try { chrome.storage.local.set({ listenMyLang: langPair[0], listenOtherLang: langPair[1], listenPackLangs: packLangs.slice(), listenPackThaiTts: !!packThaiTts, listenPackKokoro: packKokoroOff ? false : true }, () => {}); } catch (_) {}
    const err = $('packs-err');
    // 重试/手动重试一开始就收掉上一次的失败态（含 #packs-skip），下载中不露失败出口。
    if (err) err.hidden = true;
    try { await paintFirstRun(currentSession); } catch (_) {}
    try {
      // BEL-269：整段下载失败后自动再跑**一次**（固定退避）。runPackAttempts 的上限
      // 恒为 2，第二次失败就抛给下面画失败态，不会无限重试。成功路径仍然只跑一次。
      // BEL-326：第二次只给 network/offline/http；间隔 5s；自动窗口内用户点击被挡。
      await runPackAttempts(async () => {
        const s = await readObSettings();
        // BEL-364 P2-2：HTTP（基础包 + 离线朗读）与 Apple 系统识别包并行下载，缩短首启总耗时。
        await runParallelPackChains(
          async () => {
            await downloadBase();
            await downloadTts(s);
          },
          () => downloadAsr(s),
        );
      }, {
        attempts: PACK_AUTO_RETRY_ATTEMPTS,
        delayMs: PACK_AUTO_RETRY_DELAY_MS,
        onAttempt: (attempt) => {
          packAttemptKind = attempt === 1 ? (source === 'user' ? 'user' : 'auto') : 'auto';
          packAutoWindow = false;
        },
        onRetry: () => { packAutoWindow = true; },
        // hash/timeout/load/disk/unsupported 都不再自动第二次；总尝试到 8 也停。
        shouldRetry: (e) => {
          if (!packAutoRetryAllowed(e)) return false;
          if (packLastFailedId && !packRetry.canAttempt(packLastFailedId, 'auto').ok) return false;
          return true;
        },
        // 第二次尝试前再确认：还是同一轮、仍在下载。心跳/重绘改不了这个判据，所以
        // 它们既不会开始新一轮，也不会把旧轮次的二次尝试续上。
        shouldContinue: () => packRunSeq === runId && packsBusy,
      });
    } catch (e) {
      packAutoWindow = false;
      const reason = packFailureReason(e);
      // 一轮（含自动再跑）只记一次失败：冷却是「这次手动尝试之后要等多久」，
      // 不是按物理尝试次数翻倍；自动再跑那一次算在同一轮里。
      const failedId = (e && e.mtPackId) || packLastFailedId;
      if (failedId) packRetry.noteFailure(failedId, reason);
      if (err) {
        err.hidden = false;
        if (reason === 'timeout' || (e && e.mtSttTimeout)) {
          // BEL-326 票面指定文案，不改写。
          err.textContent = t('firstrun_packs_system_timeout', '系统语言包这 2 分钟里没有返回，可以再试一次。这不一定是网络断开。');
        } else if (reason === 'disk') {
          err.textContent = t('firstrun_packs_disk_full', '设备空间不足，清理空间后再试。');
        } else if (reason === PACK_REASON_UNSUPPORTED) {
          err.textContent = t('firstrun_packs_unsupported', '这台设备不支持这个语言包。');
        } else if (reason === 'hash' || reason === 'other') {
          err.textContent = t('firstrun_packs_verify_failed', '这个语言包的文件校验没通过（加载或校验失败），先不自动重试。稍后可到「设置 › 语言包」再试。');
        } else if (e && e.mtTtsFailed) {
          err.textContent = t('tts_pack_failed', '离线朗读下载失败：{why} —— 多半是网络问题，稍后重试').replace('{why}', LearnTTS.reason(String(e.why || ''), t));
        } else {
          err.textContent = t('firstrun_packs_err', '下载没成功：{why} —— 检查网络再点一次。')
            .replace('{why}', String((e && (e.reason || e.message)) || e));
        }
      }
      packsBusy = false;
      packPhase = 'pick';
      try { await paintFirstRun(currentSession); } catch (_) {}
      return;
    }
    packAutoWindow = false;
    packLastFailedId = '';
    packsBusy = false;
    await probePacks();
    const seen = await readObSeen();
    const state = Object.assign(packsState(currentSession), { onboardingSeen: seen });
    const blocked = FirstRun.step(state) === 'packs' && !(packAsrUnsupported && state.ttsPack && state.basePack);
    if (blocked) {
      packPhase = 'pick';
      await paintFirstRun(currentSession);
      return;
    }
    packPhase = 'done';
    // 下载完成就记；齐态立刻 dismiss（D-03），不停留完成页。
    try { await writePacksDone(); } catch (_) {}
    await dismissPacksAfterDone();
  }

  async function enterListen() {
    const sec = $('firstrun-packs');
    if (sec) sec.hidden = true;
    const cell = $('packs-cellular');
    if (cell) cell.hidden = true;
    const seen = await readObSeen();
    if (!seen) { try { await new Promise((r) => chrome.storage.local.set({ [OB_SEEN]: 1 }, r)); } catch (_) {} }
    if (!obIntentRecorded) { obIntentRecorded = true; try { trackIntent('listen'); } catch (_) {} }
    showOnlySection(document, 'signed-in');
    firstRunScreen = 'home';
    packsManage = false;
    packPhase = 'pick';
    try { if (typeof AppListen !== 'undefined' && AppListen.open) AppListen.open('conv'); } catch (_) {}
  }

  // Hydrate avatar, local counts, engine status, and Home Hero entries before revealing
  // #signed-in so the first painted Home frame has final geometry without a post-reveal shift.
  async function hydrateSignedInHome(session) {
    const dn = LearnAuth.displayName(session);
    $('who').textContent = dn;
    $('acct-initials').textContent = ((dn.match(/[A-Za-z0-9]/) || ['·'])[0]).toUpperCase();
    await Promise.all([
      paintFirstRun(session).catch(() => {}),
      paintCounts().catch(() => {}),
      paintEngineStatus().catch(() => {}),
      (typeof AppListen !== 'undefined' && AppListen && AppListen.readyEntry
        ? AppListen.readyEntry(1200).catch(() => {})
        : Promise.resolve()),
    ]);
  }

  async function show(session) {
    const prevSession = currentSession;
    const switched = accountSwitched(prevSession, session);
    currentSession = session;
    // BEL-230 Q1：退出即清 / 换号复位都收口到这一个闭包（判据与串行化见函数注释）。
    // 三条 UI 退出路径（设置页、「退出」按钮、跨账号深链）都只是 show(null)，所以
    // 清理必须挂在这里，而不是挂在 accountSwitched 的分支上：B 登录时 prevSession
    // 已经是 null，走不到 accountSwitched，但 A 的令牌在退出这一刻已经清掉了。
    const accountP = reconcileAccountChange(prevSession, session, switched);
    // BEL-230：换号的串行步骤在 show() 入口就**启动**（不是等 bindCorpus/paint 之后），
    // 并立刻占用 _autoClaimed 这个既有 single-flight 队列 —— 后续任何 autoClaimGrant()
    // 都排在同一段清理+领取后面。下面揭屏前再 await 它。
    const switchP = switched ? switchAccountGrant() : null;
    // Bind the corpus BEFORE anything reads it. Every path that changes who is
    // signed in arrives here — startup, both sign-in forms, sign-out — so this is
    // the one place where "which database" gets decided, and there is no second
    // place that could disagree.
    try { await LearnAuth.bindCorpus(session); }
    catch (_) { /* storage read failed — keep the corpus we are on rather than guess */ }
    // ── 揭屏推迟到首屏三段式判定**之后**（2026-10-02 真机：登录后先闪一下首页、1–2 秒后
    // 才跳到语音包页）。旧顺序是「先露出 #signed-in（首页）→ 再领取额度（一次网络往返）→
    // 再 paintFirstRun 判定」，于是揭屏发生在判定之前，首页当了那 1–2 秒的替身。
    //
    // 现在：**判定先行**（只探两个设备包 —— 原生往返，快），额度领取与它**并行**启动、
    // 稍后再 await。判定不看引擎（`firstrun.step` 只吃 loggedIn / 两个包 / seen），所以并行安全。
    if (!session) {
      retireBootPrep();
      showOnlySection(document, 'signed-out');
    } else {
      // 判定出结果前，两个内容面都不露 —— paintFirstRun 会露出对的那一个（首页 / 屏 2）。
      hideAllSections(document);
    }
    // 领取额度：登录了就把免费额度装上，不再让人自己去点一次「领取」（2026-09-22 裁定，
    // learning-design §8.10.1）。读数：54 台登录并同步过的里 **47 台（87%）既没配引擎也没领
    // 额度** —— 我们让他们登了，却没顺手把额度给他们。挂在 show() 上而不是登录表单的回调里：
    // 这里是**所有**改变登录态的路径的唯一汇合点，所以带着旧会话启动的人也会被补上。
    // claim() 服务端以 user_id 为主键、第二次回传同一枚令牌，重复调用幂等（也顺带刷新余额）。
    // 三个闸：没登录不做 · 没有额度这条路不做（中国版 MT_GRANT 恒为 null）· 已经配好引擎的也做
    // （overwrite:false 只写空槽，不碰用户自己的 key）。
    //
    // **在判定之前启动、在状态行之前 await**（2026-10-02）：启动早于判定，冷启动那一帧里它
    // 一定跑得到；但等待晚于判定与揭屏，那次网络往返不再把揭屏拖住 1–2 秒（R2c / R2d）。
    // BEL-230：换号时先把「清三槽 → 重新 claim」整段跑完，再启动首屏判定/揭屏。
    // 这一段是串行的：清理落盘之前不 claim，claim 完成之前不画任何读设置的界面 ——
    // 于是中间不存在「用旧账号 bmg_ 令牌发 relay」的那一帧。同一账号不走这里。
    if (accountP) {
      try { await accountP; } catch (_) { /* 退出清理失败不挡登录面 */ }
    }
    if (switchP) {
      try { await switchP; } catch (_) { /* 失败已清槽，状态行会说没领到 */ }
    }
    const claimP = session ? autoClaimGrant().catch(() => { /* 领不到不挡首屏 */ }) : Promise.resolve();
    activeClaimP = claimP;
    if (session) await hydrateSignedInHome(session);
    else { try { await paintFirstRun(session); } catch (_) {} }
    // paintFirstRun 非 packs/intent 时只判定、不揭屏；这里把首页露出来（屏 1.5 / 屏 2 由它自己露）。
    if (session && firstRunScreen !== 'packs' && firstRunScreen !== 'intent') {
      retireBootPrep();
      showOnlySection(document, 'signed-in');
    }
    paintPacksPending();   // 首页已揭：包还没齐的话，横幅必须在同一帧里就位
    // 登录已落定 ⇒ 清登录等待文案（2026-10-06 真机：成功跳到「先把两个语音包下好」后，
    // 页尾仍挂「正在登录…」—— #status 游离于各 section 之外，任何屏都看得见它，而成功
    // 路径此前没人清。show() 是一切登录态变化的唯一汇合点，只写这一处三条路全对）。
    if (session) say('');
    // 引擎状态行要**在领取（+ 补朗读）之后**重画一次（2026-10-02 真机反馈）：boot 的那次
    // paintStatic 跑在登录之前，那时存储里还没有额度令牌 / ttsEngine，而状态行只由
    // paintStatic 与「界面语言」切换重画 —— 不补这一句，登录成功后它会一直停在
    // 「翻译引擎未配置，前往 设置 › 引擎 选一个」。判据：test/home-engine.test.js。
    // 领取已并行启动，这里等它落地 —— 令牌晚一步落地，状态行就会读成「引擎不通」。
    await claimP;
    // BEL-323：B 的令牌/余额落盘之后，让还在内存里的听译会话按新账号重读 cfg 并把
    // 被换号作废的识别路接回来。accountChanged() 在退出/换号那一刻已经清掉上一账号的
    // 停机卡与余额；这一步决定「同一场会话能不能继续听」，也是后续用量记在 B 上的前提。
    if (session) {
      try {
        if (typeof AppListen !== 'undefined' && AppListen.refreshAccountConfig) {
          await AppListen.refreshAccountConfig();
        }
      } catch (_) { /* 读不到设置不挡首屏；下一次进场 open() 仍会重读 */ }
    }
    // 登录即把**朗读**引擎钉到设备内置（2026-10-01 裁定：登录完三样都该就位，这一屏直接能用）。
    // 三样的来源各不相同，所以只有这一格要写：
    //   · 翻译 —— 随额度到账（上面那次 claim）；
    //   · 转写 —— 本来就是**设备内置**（注册表里那条 2026-09-17 已删 ⇒ 系统识别器是默认路）；
    //   · 朗读 —— 空的，而屏 2 要下的离线模型正是它的（`ttsEngine='device'`）。
    // **不覆盖用户自己的选择**（选了别的引擎就不动）。
    if (session) { try { await ensureDeviceTts(); } catch (_) { /* 写不进去不挡首屏 */ } }
    if (session) { try { await paintEngineStatus(); } catch (_) {} }
    // 引导停在登录屏时登上了 ⇒ 往下翻一屏。挂在这里而不是某个登录按钮的回调里，理由同上：
    // Apple / Google / 邮箱三条路最后都到这儿，只写一处就三条都对。
    try {
      if (session && !$('onboard').hidden && OB[obAt] === 'signin' && obAt < OB.length - 1) {
        obAt += 1; obPaint();
      }
    } catch (_) { /* 启动早期 OB 还没求值时不管 */ }
    // Signing out from inside any subview must hide it so the sign-in form isn't covered.
    if (!session) {
      try { if (typeof AppListen !== 'undefined' && AppListen.abortOnSignOut) AppListen.abortOnSignOut(); } catch (_) {}
      showOnlySection(document, 'signed-out');
      // And the sign-in surface resets to its default (OTP) path.
      $('app-pw-form').hidden = true;
      $('app-use-pw').hidden = true;   // 只有 demo 地址才会把它揭出来（refreshPwEntry）
      $('email-form').hidden = false;
      $('code-form').hidden = true;
      // 登出 ⇒ 登录锁必须复位（2026-10-06）：成功路径按裁定**不**解锁（屏已换），但如果
      // 不在回到登录面时复位，下一次登录的按钮全是死的。
      setLoginBusy(false);
      // A3：退出后回到可浏览的首页，表单收起来 —— 不要又变成一堵墙。
      $('signin-forms').hidden = true;
      $('signin-prompt').hidden = false;
      $('signin-prompt').classList.remove('code-step');
      $('btn-signin').hidden = false;
      // 未登录也要按当前事实重画横幅：真机上 Swift 在 didFinish 就调 window.show('ios')，
      // 早于 init 里 extBannerDoneAt 的异步预读，那一笔画的是「没点过」；预读完成后
      // 登录路径经 paintCounts 会再画一次，未登录路径此前没有 —— 于是点过「我已打开」
      // 的人每次重开 App 都再看一遍横幅（2026-09-11 全回归 F 面，模拟器实测）。
      paintExtBanner(extState);
      // 未登录也要跑一次 paintCounts —— 它算的两件事**都不是登录态的函数**：
      //   ① `browserSideOk`（「材料来源通没通」）：只在 paintCounts 里被赋值 ⇒ 未登录时恒为假，
      //      于是**本机明明有卡**（卡只可能是扩展写的）的人仍被告知「扩展还没启用」。
      //   ② 本机有几张卡 —— 未登录复习入口（#386，2026-09-27）的可见性判据就是它。
      //      它此前挂在只有已登录才跑的路径上，于是在**唯一该出现**的场景里永不出现。
      //      2026-09-27 真 Chrome 实测：total=1、未登录、`#signed-out-review` 仍是 hidden。
      await paintCounts();
    }
    if (session) {
      // 播客模式入口是能力门控的（§9.5）：uiLang 能开口才渲染。Fire-and-forget —
      // 计数与登录绝不等一次语音列表加载。
      AppDriving.refreshEntry();
    }
  }

  // ─── 浏览器那半边（§引导）────────────────────────────────────────────────
  //
  // 转换器模板自带一套「告诉用户去启用扩展」的接线，两端都在工程里，两端都接空气：
  //   Swift → 页面：didFinish 里 evaluateJavaScript("show('mac', <启用状态>, true)")
  //                 —— 而我们用 Main.html 换掉模板页之后，全局 show() 就没了，
  //                 ReferenceError 被 evaluateJavaScript 静默吞掉。
  //   页面 → Swift：userContentController 收到 "open-preferences" 就调
  //                 SFSafariApplication.showPreferencesForExtension —— 而全仓库
  //                 零处发送这条消息。
  // 这里把两端接上。Swift 一行都不用改。
  //
  // ⚠️ 平台不对称，且不能假装对称：getStateOfSafariExtension 是 macOS-only，
  // iOS 分支只有一句无参数的 show('ios')。所以 iOS 上我们**不知道**扩展开没开，
  // 只能给步骤；macOS 上才有真实状态和一键直达。
  // 语料非空 = 浏览器那半边已经通了。这是事实而不是猜测：app-bundle 的 MODULES 里
  // 没有 learn-collector（domain-design §9.2 —— 采集只发生在浏览器里，App 只经同步
  // 收材料），所以 App 里的任何一张卡都必然是某个扩展写的。iOS 上查不到扩展状态，
  // 但「卡片从哪来的」这个问题本身已经把答案带上了。
  let browserSideOk = false;
  // 「我已打开」点过了（extBannerDoneAt）。paintExtBanner 是同步函数（paintCounts 与
  // Swift 的 window.show 直接调），所以这个键在 init 时预读进内存，画的时候只看变量 ——
  // 否则先画再收会闪一下。
  const EXT_DONE = 'extBannerDoneAt';
  let extBannerDone = false;
  let extBannerShownDay = '';
  // 迎新页的意图（2026-09-28，#486/#487）：'read' / 'listen' / 'both'。选 'listen' 的人
  // 首页不挂扩展横幅（他不要浏览器扩展）。同 extBannerDone，init 预读进内存。
  let onboardIntent = '';
  // 启动时「当天记过没有」与「继续设置卡在不在」都还没读出来之前，横幅照画、但不记 shown。
  // 原生的 show('ios') 常在预读之前就到 ⇒ extBannerShownDay 还是空串，每次启动都记一条
  // （1.12.1–1.14.0 线上约四成「装机·天」记了多条，最多一天 52 条）；而且继续设置卡要等
  // paintObResume 才露面，横幅在那之前会先闪一下并记一条，其实用户没看到它。
  let extBannerPrimed = false;
  function extBannerTrack(action) {
    try { if (typeof MTTelemetry !== 'undefined') MTTelemetry.track('ext_banner', { action }); } catch (_) {}
  }

  function paintExtBanner(state) {
    const sec = $('ext-banner');
    if (!sec) return;
    // 横幅在场时首页 #review 降为次级：「每屏至多一个填色按钮」这条家规同样管首页，
    // 而扩展没开的人本来也没有复习材料。
    const syncReview = () => { const r = $('review'); if (r) r.classList.toggle('secondary', !sec.hidden); };
    // 横幅只属于首页。它原来与 #review-view / #app-settings 平级，而没有任何代码在
    // 进那些视图时收起它 —— 于是它横跨每一个界面钉在最顶上，在一台明显已经在用的
    // 设备上反复说「先去把扩展打开」。
    //
    // 判据写成「有别的视图开着就收起」，而不是「首页开着才显示」：后者在首页两个
    // 区块都还没被 show() 决定归属的那一刻（首帧、以及测试直接调 show() 时）会把
    // 横幅误伤掉。
    const away = !$('review-view').hidden || !$('app-drive').hidden || !$('app-listen').hidden || !$('app-docs').hidden || !$('app-settings').hidden;
    // iOS 形态（`canOpenPrefs` / `known` 都为假）拿不到扩展状态，所以**不再拿「有没有材料」当判据**
    // （2026-09-28，Issue #384 重定）：材料要「开启 + 允许网站 + 开采集 + 登录 + 同步」全走完才出现，
    // 用它会让「已经开好扩展、只是还没抓到卡」的人继续被告知「还没打开」（模拟器实测）。macOS 有真实
    // 状态（`getStateOfSafariExtension`），维持 `browserSideOk` 那一半。
    const ios = !!(state && !state.canOpenPrefs && !state.known);
    // 首屏让位（#532）：**不看 firstRunScreen，因为它可能还没被算出**（横幅由原生状态
    // 推送先画，早于 show()）。判据直接读事实：没登录 ⇒ 屏 1（只有登录）；
    // 已登录但屏 2 在场 ⇒ 资源包。2026-10-01 模拟器实测：不让位时这张横幅把首屏整屏占满。
    const firstRunActive = !currentSession || firstRunScreen === 'packs' || firstRunScreen === 'intent';
    if (away || (browserSideOk && !ios) || extBannerDone || onboardIntent === 'listen' || firstRunActive) { sec.hidden = true; collapseExtPanel(); syncReview(); paintSysBanner(); return; }
    // 引导进行中不挂横幅：引导第 3 屏本身就是这件事，两个一起显示会把同一句话
    // 一字不差地说两遍（2026-08-28 模拟器实测看到的，自动化断言看不出来 ——
    // 它只查内容对不对，不查有没有重复）。
    const onboarding = $('onboard') && !$('onboard').hidden;
    // 「继续设置」卡在场时也让路：它继续的那条引导最后一屏就是这件事（首页不挂两张「还差一步」）。
    // （取法写成局部变量：`$('ob-resume') && !$('ob-resume').hidden` 这种短路判空虽然安全，
    //  但 test/app-shell-dom.test.js 认不出「它在短路保护里」，会把退役 id 的直接取属性一律拦下。）
    const resumeCard = $('ob-resume');
    const resuming = !!resumeCard && !resumeCard.hidden;
    if (onboarding || resuming || !state || state.enabled === true) { sec.hidden = true; collapseExtPanel(); syncReview(); paintSysBanner(); return; }
    sec.hidden = false;
    syncReview();
    paintSysBanner();   // 扩展那张在场 ⇒ 这一张让位（AppSysBanner.decide 读的就是它）
    // iOS 形态（2026-09-10）：5 天遥测里 App 装机 72、Safari 扩展装机 25 —— 装了 App 的人
    // 大多没把扩展打开，而这里 iOS 唯一能用的动作曾是一个次级按钮。改成标题 + 三步
    // （与引导 ext 屏同一份文案与插图）+ 填色主按钮 + 「我已打开」。macOS 形态不变。
    $('ext-banner-title').textContent = ios
      ? t('app_ext_banner_title_ios', 'Safari 扩展还没打开')
      : (state.known ? t('app_ext_off_title', '扩展还没启用') : t('app_ext_unknown_title', '先把浏览器那半边打通'));
    const steps = $('ext-banner-steps');
    if (steps) {
      if (ios) obSteps(iosSteps(), steps); else { steps.hidden = true; steps.textContent = ''; }
    }
    const done = $('ext-banner-done');
    if (done) { done.hidden = !ios; done.textContent = t('app_ext_done', '我已打开'); }
    if (ios && extBannerPrimed) {
      // 每装机每天至多一条 shown（telemetry-design §3.1）。
      const today = new Date().toISOString().slice(0, 10);
      if (extBannerShownDay !== today) {
        extBannerShownDay = today;
        try { chrome.storage.local.set({ 'tm:extBannerDay': today }, () => {}); } catch (_) {}
        extBannerTrack('shown');
      }
    }
    // 正文按「有没有可点的东西」选，不是按「知不知道状态」选。
    // 2026-08-29 真机撞到：#177 的回退触发后按钮被收起，而正文仍走 known 分支，
    // 于是横幅变成一句「它没启用」加一片空白 —— 收起了动作却没补上说明，
    // 等于把一条死路换成了另一条。有按钮才说「没启用」，没按钮就得给步骤。
    // iOS 形态下三步已经把话说完，正文只留一句「卡片从哪来」。
    $('ext-banner-body').textContent = ios
      ? t('app_ext_off_body', '卡片来自 Safari 扩展。它还没启用，所以这里会一直是空的。')
      : (state.canOpenPrefs
        ? t('app_ext_off_body', '卡片来自 Safari 扩展。它还没启用，所以这里会一直是空的。')
        : t('app_ext_ios_body', '卡片来自 Safari 扩展：在 Safari 里点地址栏左边的扩展图标 →「管理扩展」→ 打开大肚猴翻译。'));
    const act = $('ext-banner-act');
    // 只有 macOS 有直达入口。iOS 给按钮却跳不过去，比不给按钮更糟。
    act.hidden = !state.canOpenPrefs;
    act.textContent = t('app_ext_open_prefs', '打开 Safari 扩展设置');
    // 两个平台都给：macOS 有直达设置，但「设完了到底成没成」仍然只有官网那一页
    // 答得出；iOS 除了它没有别的答案。
    const setup = $('ext-banner-setup');
    if (setup) {
      setup.hidden = false;
      // 主/次跟着平台走（与引导 ext 屏 :417 同一写法）：iOS 上它是唯一能用的动作。
      setup.classList.toggle('secondary', !ios);
      setup.textContent = ios
        ? t('app_ext_open_safari', '在 Safari 里打开扩展 →')
        : t('app_ext_open_setup', '在网页上完成设置');
    }
  }

  function iosSteps() {
    return [
      { text: t('ob_ios_1', '在 Safari 里点地址栏左边的扩展图标'), art: 'app-art-1' },
      { text: t('ob_ios_2', '选「管理扩展」，把「大肚猴翻译」打开'), art: 'app-art-2' },
      { text: t('ob_ios_3', '权限选「允许」，网站选「所有网站」'), art: 'app-art-3' },
    ];
  }

  function setupPageUrl() {
    const host = (Registry.flavor() === 'china') ? 'belliedmonkey.com' : 'belliedmonkey.cc';
    return 'https://' + host + '/setup.html';
  }

  // WKWebView 里 window.open(_, '_blank') 是哑的：转换器模板没实现
  // createWebViewWith，点了什么都不会发生。走原生桥在**系统浏览器**里打开 ——
  // 在 App 内导航过去会把复习界面换掉且回不来，那比不给按钮更糟。
  function openExternal(url) {
    try {
      webkit.messageHandlers.controller.postMessage('open-url:' + url);
      return;
    } catch (_) { /* 不在宿主 App 里 —— 浏览器里打开的这一页，window.open 是通的 */ }
    try { window.open(url, '_blank', 'noopener'); } catch (_) {}
  }

  let extState = null;
  // 系统翻译的发现横幅。**跟着扩展横幅一起决定** —— 首页不能同时挂两张「还差一步」，
  // 而「扩展那张在不在」正是这一张的判据之一（画布第 7 页 DiscoverWhen）。
  function paintSysBanner() {
    if (typeof AppSysBanner === 'undefined') return;
    const ext = $('ext-banner');
    // 首屏三段式（#532）：屏 1 / 屏 2 在场上时，这一张也**不许**在场 —— 三屏是独占的。
    // 2026-10-01 模拟器实测：屏 2 的截图上方挂着这张（iOS「翻译」App 那三步 +「我已设好」），
    // 与屏 2 的内容挤在同一页 —— R1b 那次只收掉了 Safari 扩展横幅，漏了这张同族的。
    const firstRun = firstRunScreen === 'login' || firstRunScreen === 'packs' || firstRunScreen === 'intent';
    const away = firstRun || !$('review-view').hidden || !$('app-drive').hidden || !$('app-listen').hidden
      || !$('app-docs').hidden || !$('app-settings').hidden;
    AppSysBanner.paint({
      away,
      onboarding: !!($('onboard') && !$('onboard').hidden),
      extBannerShown: !!(ext && !ext.hidden),
    }).catch(() => {});
  }

  function setExtState(next) { extState = next; paintExtBanner(extState); }

  // ViewController 在页面加载完时调它（Swift 调 window.show；window 名由
  // native-bridge.installBridgeGlobals 统一挂载，这里订阅 show 事件）。参数跟
  // 转换器模板一致，别改 —— 改了 Swift 侧就对不上。
  NativeBridge.onNative('show', function (platform, isEnabled, useSettingsDeepLink) {
    if (platform === 'mac') {
      setExtState({
        known: typeof isEnabled === 'boolean',
        enabled: isEnabled === true,
        // fail-closed：必须显式给 true 才显示直达按钮。
        // show('mac') 这个「还不知道状态」的初次调用因此不给按钮；
        // Swift 侧深链失败时会回调 show('mac', false, false)，按钮同样收起，
        // 退回三步文字 —— 给一个点了没反应的按钮，比不给更糟（#177）。
        canOpenPrefs: useSettingsDeepLink === true,
      });
    } else {
      // iOS：查不到状态，也没有深链。
      setExtState({ known: false, enabled: false, canOpenPrefs: false });
    }
  });

  function openSafariPrefs() {
    try {
      webkit.messageHandlers.controller.postMessage('open-preferences');
    } catch (_) {
      // 不在宿主 App 里（浏览器里开的复习页、或测试环境）—— 静默即可，
      // 横幅上的文字本身已经说清楚该去哪。
    }
  }

  // ─── 首次运行引导（§引导）───────────────────────────────────────────────
  //
  // 四到五屏（不是设计稿里的九屏）。少掉的三屏（配翻译引擎 / 打开采集 / 看第一张卡）
  // App 做不到 —— 它们都在扩展那一侧，而两边存储不通。在这里画一个引擎选择器
  // 或采集开关，写下去也到不了扩展，是纯粹的假控件。
  //
  // 曾经还有一屏「学习语言」，理由是 learnRules 是 App 唯一能真设的东西（它作为
  // chunk 的 `g` 行双向同步）。2026-09-01 去掉了：语言 chips 是**采集的过滤器**，
  // 而采集只能在扩展里打开 —— 那一屏是在让人给一个他还没启用、也无法在这里启用的
  // 功能配过滤器；而且它排在 signin 之前，那时还没同步，两边就是两份各自的值。
  // 同一个控件在扩展引导的采集屏上就在开关旁边，那才是它该在的地方。
  // App 设置页里仍然改得了，只是不再占引导的一屏。
  const OB_SEEN = 'onboardSeen';
  // 「以后再设置」只记这一次（2026-09-22，画布「以后再设置只记这一次」，用户点头两处：最多 3 次启动、✕ = 永久）。
  // 跳过写这个而**不写** OB_SEEN：{ step: 停在哪一屏, shows: 那张卡已经跟着出现过几次启动 }。
  // 原来跳过与走完写的是同一个 OB_SEEN ⇒「以后」这两个字是句假话：按下去就是「永远不」。
  const OB_RESUME = 'onboardResume';
  const OB_RESUME_MAX = 3;
  // signin 屏按**同步有没有编进这个构建**取舍，与扩展引导的 OB 同一个写法
  // （onboard.js 的 syncOn）。中国版扩展的登录入口是被整节 remove 掉的
  // （options.js 的 `if (!MT_BACKEND.enabled)`），所以那一屏那句「扩展里也要登录
  // 一次」把人送去一个不存在的地方 —— 引导里的第二条死路。
  // 判据按**值**不按 flavor 名：interaction-spec「不存在的功能不许长死状态条」。
  // ⚠️ 中国版**App** 的 MT_BACKEND.enabled 仍是 true（backend.config.js 里明写的
  // 不对称：App Review Route A 需要密码登录），所以今天这个分支在出货产物里不触发。
  // 它守的是「哪天 App 侧也关掉同步」，那时这一屏必须跟着消失，而不是留在那里。
  // 屏序（2026-09-22 重排，画布 #392 第 1 页「App 5 → 4 屏」）：
  //
  //   welcome → signin → firstuse → ext
  //
  // ① **登录从最后一屏提到第 2 屏。** 它是转化最高、且能把后面全部自动化的那一步 ——
  //    登录 = 拿到账号级的免费额度 = 引擎就绪，顺带把扩展那边也备好（额度以 user_id
  //    为主键，一人一枚）。读数：App 侧登录过 29%、**有引擎只有 13%**；54 台登录并
  //    同步过的里 **47 台（87%）既没配引擎也没领额度**。放在最后 = 多数人在拿到引擎
  //    之前就走了，而 **176/247 台整个生命周期不到 5 分钟**，没有第二次会话。
  // ② **「还有两件事在浏览器里做」（填 Key）那一屏删掉** —— 那正是 83% 卡住的一步，
  //    而它的零摩擦替代（登录领额度）此前被排在它后面，顺序是反的。
  // ③ **扩展降到最后一屏** —— 它是唯一会把人送出 App 的动作，而送出去就不回来
  //    （18 台点过「我已打开」的里 16 台点完再没有任何事件）。
  const OB = ['welcome']
    .concat((Registry.backend() && Registry.backend().enabled) ? ['signin'] : [])
    // 'ext'（网页翻译配置引导）2026-10-02 撤出引导（#547）：它**只留在设置页**（#g-webext）。
    .concat(['firstuse']);
  let obAt = 0;
  // 引导**出现**的时刻（telemetry-design §3.9 的 dwell）。App 与扩展不一样：这里引导是
  // 首页里的一屏，有两条进场路（首次运行、从「继续设置」卡点进来），两条都要打点，
  // 否则从卡进来的那批人停留时长永远算成「从启动到现在」。
  let obShownAt = 0;
  // 这一次引导是否已经记过「离开」那一条。两条进场路都要清掉它 —— 跳过之后从
  // 「继续设置」卡回来是**新的一次**引导，它的结局要照样记一条。
  let obLeft = false;
  let obIntentRecorded = false;   // 默认意图只记一条（2026-10-03：原来挂在引导按钮上，每次点击一条）

  function obPaint() {
    if ($('ob-telemetry')) $('ob-telemetry').hidden = true;   // 只在最后一屏露出
    const step = OB[obAt];
    // 页面自报当前是哪一屏（同扩展 onboard.js 的做法）。门禁原来按「点了几次」数屏：
    // `for (i < 5) seen.push(...)` 再断言 seen.length === 5 —— 屏数变了它照样是 5，
    // 最后一屏被采两遍而已，**结构上就红不了**。2026-09-22 登录屏挪位之后正是这样漏掉了
    // 「登录屏点了只翻页、根本不登录」。自报之后门禁问的是「现在是哪一屏」。
    try { document.body.dataset.obStep = step; } catch (_) {}
    $('ob-fill').style.width = Math.round(((obAt + 1) / OB.length) * 100) + '%';
    for (const id of ['ob-steps', 'ob-kv', 'ob-prefs', 'ob-setup', 'ob-try', 'ob-alt', 'ob-xb-box', 'ob-hint']) $(id).hidden = true;
    // 主/次逐屏重设，不留状态（同扩展 onboard.js）。默认「继续」是这一屏的主行动；
    // 有自己主行动的屏（「就地试一句」）在下面把它降级 —— 两个填色按钮并排时，用户看不出该点哪个。
    $('ob-next').classList.remove('secondary');
    $('ob-skip').hidden = false;   // 只有登录屏藏它，别的屏要放回来
    $('ob-skip').textContent = t('ob_skip', '以后再设置');
    $('ob-next').hidden = false;   // 只有 'ext' 屏藏它，别的屏要放回来
    $('ob-next').textContent = obAt === OB.length - 1
      ? t('app_signin_open', '登录') : t('ob_next', '继续');

    if (step === 'welcome') {
      // 2026-10-02 用户裁定（#547）：这一屏**不再给选项** —— 模型 chips 与用途三分都撤了。
      // 默认就是「主要想听 · 即时字幕」，点「开始设置」按它走；网页翻译那条配置引导
      // **只在设置页**（settings-view 的 #g-webext）。
      //
      // 文案两个都用**既有键**（12 语种已经在位）：标题 = 那条默认路的名字，正文 =
      // 「配好之后不用再做设置」。正式的屏级文案等 OpenDesign 出稿再换 —— 本次设计门卡住
      // （三个 agent：限额 / 未登录 / 空手），按用户授权先落最小可用版，见 issue #547。
      $('ob-title').textContent = t('ob_intent_listen', '主要想听 · 即时字幕');
      $('ob-text').textContent = t('firstrun_packs_lede',
        '下好这些，之后你不用再做任何设置 —— 翻译、听译、字幕、朗读都能直接用。声音在你的设备上识别。识别出的文字会发去翻译：自己配了 key 时直接发给你配的服务商；用免费额度时经我们的服务器转发，不保存文字。');
      $('ob-next').textContent = t('ob_start', '开始设置');
    } else if (step === 'ext') {
      $('ob-title').textContent = t('app_ext_unknown_title', '先把浏览器那半边打通');
      // 平台不对称照实呈现：macOS 有直达入口和真实状态，iOS 两样都没有。
      const mac = extState && extState.canOpenPrefs;
      $('ob-text').textContent = mac
        ? t('app_ext_off_body', '卡片来自 Safari 扩展。它还没启用，所以这里会一直是空的。')
        : t('app_ext_ios_body', '卡片来自 Safari 扩展：在 Safari 里点地址栏左边的扩展图标 →「管理扩展」→ 打开大肚猴翻译。');
      if (mac) { $('ob-prefs').hidden = false; $('ob-prefs').textContent = t('app_ext_open_prefs', '打开 Safari 扩展设置'); }
      else obSteps(iosSteps());
      // 「设完了到底成没成」在 iOS 上只有官网那一页答得出（它被扩展注入后自己亮
      // 绿灯），所以这一屏两个平台都给它 —— macOS 有直达设置，但没有回执。
      $('ob-setup').hidden = false;
      // 主/次跟着平台走。iOS 上它是这一屏唯一的行动，而且兼作前进键 ——
      // 和「以后再设置」长得一模一样时，用户看不出该点哪个（2026-09-02 真机截图）。
      $('ob-setup').classList.toggle('secondary', !!mac);
      $('ob-setup').textContent = t('app_ext_open_setup', '在网页上完成设置');
      // 这一屏**没有「继续」**。App 在 iOS 上判不了扩展启没启用（上面那条注释），
      // 所以一个「继续」按钮只能是「假装你做完了」—— 没设置好就该去网站设置。
      // 主行动因此变成「在网页上完成设置」：它既把人送去该去的地方，也把流程往前
      // 推一屏，后面三屏（浏览器里的两件事 / 去读一篇 / 登录）不会因此失联。
      // 比原来严格更好：原来点「继续」是原地跳过，现在是先送到位。
      $('ob-next').hidden = true;
    // 'browser'（「还有两件事在浏览器里做」：填 Key + 打开采集）2026-09-22 删除。
    // 填 Key 是 83% 卡住的那一步，而登录领额度是它的零摩擦替代；采集默认就是开的。
    } else if (step === 'firstuse') {
      // 「就地试一句」（2026-09-22，画布 #392 第 2 页）。原来这一屏是「去读一篇」—— 又一次把
      // 人往浏览器那边推。现在素材内置、两个动作都在 App 里完成：第一次会话必须有产出，
      // 而 176/247 台整个生命周期不到 5 分钟，没有第二次。**不给「先跳过」**（右上角全局的
      // 「以后再设置」仍在，所以不是死路）。
      $('ob-title').textContent = t('ob_try_title', '现在就试一句');
      $('ob-text').textContent = t('ob_try_body', '不用自己找素材，这句就在这儿。翻翻看，或者听一遍。');
      $('ob-try').hidden = false;
      $('ob-next').classList.add('secondary');   // 这一屏的主行动是「翻这一句」
      paintTry();
    } else {
      // 2026-09-22：这一屏从最后提到了第 2 屏，所以「最后一步」这四个字作废；而且它的主按钮
      // 不能再是「继续」—— 原来能登录，是因为它是最后一屏、那个按钮其实是「结束引导、落到
      // 首页登录卡上」。挪到中间之后若不改，这一屏就只是一张说明，**点了只翻页、根本不登录**。
      // 文案按**这个构建有没有额度**分岔：中国版的额度已裁定但还没落地，现在对它说
      // 「领一份免费额度」是假话。判据问 LearnGrant.enabled()，不问 flavor 名。
      const hasGrant = typeof LearnGrant !== 'undefined' && LearnGrant.enabled();
      $('ob-title').textContent = hasGrant
        ? t('ob_signin_grant_title', '登录，顺手领一份免费额度')
        : t('ob_signin_sync_title', '登录（可选）');
      $('ob-text').textContent = hasGrant
        ? t('ob_signin_grant_body', '额度由我们出，够先用一阵；也可以用你自己的 key。登录还能把卡片同步到你的其它设备。')
        : t('ob_signin_sync_body', '登录用来把卡片同步到你的其它设备。翻译引擎可以在设置里填你自己的 key。');
      $('ob-next').textContent = obSignInLabel();
      $('ob-alt').hidden = false;
      $('ob-alt').textContent = t('ob_signin_later', '先不登录');
      // 这一屏只有自己的出口（登录 / 先不登录），不再挂全局的「以后再设置」：
      // 两个意思相近的「不」并排，用户分不清哪个是「跳过这一屏」、哪个是「整条引导都不要」。
      // 画布 #392 第 2 页的登录屏也只有这几个出口。
      $('ob-skip').hidden = true;
      $('ob-xb-box').hidden = !xbNeeded;
      $('ob-kv').hidden = false;
      obKv([[t('ob_kv_twice', '扩展里也要登录一次'), t('ob_kv_twice_note', '两边的存储是分开的，所以会收到两次验证码。用同一个邮箱。')]]);
      // 匿名用量事件说在前面（docs/telemetry-design.md §5）。有 MT_TELEMETRY 就露出
      // #ob-telemetry，句形两个 flavor 相同。
      const tn = $('ob-telemetry');
      if (tn) { tn.hidden = !Registry.telemetryEnabled(); tn.textContent = t('telemetry_onboard', '会发送匿名用量数据（不含网页内容与地址），帮助改进；设置里可关。'); }
    }
  }

  // 吃字符串或 {text, art}。`art` 是 index.html 里一个 <template> 的 id —— 插图是
  // 图形不是文案，里面一个要翻译的字都没有，所以克隆一份就行，不必进 i18n。
  //
  // ⚠️ #ob-steps 必须恰好三个直接子元素（verify-app-bundle.js 的断言）。图画在 <li>
  // 内部，不要因为想加一张图就多一个兄弟节点。
  function obSteps(lines, container) {
    const ol = container || $('ob-steps');
    if (!ol) return;
    ol.textContent = '';
    lines.forEach((line, i) => {
      const item = (typeof line === 'string') ? { text: line } : line;
      const li = document.createElement('li');
      const b = document.createElement('b'); b.textContent = String(i + 1);
      // 文字与插图竖排；<b> 仍在左侧，所以正文包一层。
      const body = document.createElement('div'); body.className = 'ob-step-body';
      const sp = document.createElement('span'); sp.textContent = item.text;
      body.append(sp);
      const tpl = item.art && $(item.art);
      if (tpl && tpl.content) body.append(tpl.content.cloneNode(true));
      li.append(b, body); ol.append(li);
    });
    ol.hidden = false;
  }

  // 第一屏那一行引擎名。**从注册表读，不写死牌子**（仓库根那份说明里的一注册表原则）——
  // 写死的后果是中国版会显示一堆境内用不了的名字，而门禁看不出来。
  // ⚠️ 这段注释会原样进中国版产物：别在这里写任何厂商名，`build/china-gate.js` 会红
  //（它的词表连文件名里的那个词都算）。
  // 两条过滤都是通用规则，不是牌子名单：
  //   · custom_* 与 grant 不是牌子（一个是「自己填地址」，一个是我们的免费额度）；
  //   · 后面那个标签若以前面某个开头就跳过 —— 同一家的第二条（如 MT 版）不重复占位。
  function obKv(rows) {
    const box = $('ob-kv');
    box.textContent = '';
    for (const [head, note] of rows) {
      const d = document.createElement('div');
      const b = document.createElement('b'); b.textContent = head;
      const sp = document.createElement('span'); sp.textContent = note;
      d.append(b, sp); box.append(d);
    }
  }


  // `result`：走完还是跳过。两条路本来就走同一个收尾，于是在表里长得一模一样
  // （telemetry-design §3.6，2026-09-22）。`step` 是**离开时停在哪一屏**，只记这一条。
  // 这一次引导「离开」的那一条读数。**每次引导至多一条**（§3 表的定义）：
  // 点过「我只要网页翻译」之后，ext 屏上的收尾不再重复记。
  function obTrackLeave(result) {
    if (obLeft) return;
    obLeft = true;
    try {
      if (typeof MTTelemetry !== 'undefined') {
        // dwell（§3.9 提案 A）：分桶的停留时长。算不出来就不带这个键 ——
        // 空串不在枚举里，带上去整条事件会被判掉。
        const d = MTTelemetry.dwell(obShownAt);
        MTTelemetry.track('onboarding_done', Object.assign({
          surface: 'app', result, step: OB[obAt],
        }, d ? { dwell: d } : {}));
      }
    } catch (_) {}
  }

  async function obFinish(result) {
    obTrackLeave(result === 'skipped' ? 'skipped' : 'done');
    try {
      if (result === 'skipped') {
        await new Promise((r) => chrome.storage.local.set({ [OB_RESUME]: { step: OB[obAt], shows: 0 } }, r));
      } else {
        await new Promise((r) => chrome.storage.local.set({ [OB_SEEN]: 1 }, r));
        await new Promise((r) => chrome.storage.local.remove(OB_RESUME, r));
      }
    } catch (_) {}
    $('onboard').hidden = true;
    paintExtBanner(extState);   // 引导退场，横幅按真实状态回来
    await show(await LearnAuth.currentStable());
  }

  // ── 「继续设置」卡 ─────────────────────────────────────────────────────────
  //
  // 只在**未登录首页**上、且这台设备「还没配好」（EngineState.needsSetup —— 判据只有这一处）时出现。
  // 已登录或已有引擎 ⇒ 要做的已经做了：永久收起，不再出现。每出现一次计一次；第 OB_RESUME_MAX 次
  // 之后自己收起，不纠缠。扩展横幅在它在场时让路（paintExtBanner）：引导最后一屏就是「打开扩展」，
  // 首页不许同时挂两张「还差一步」。
  let obResume = null;
  // 读数（telemetry-design §3.8）：出现 / 点 ✕ / 自动收起。「已登录或已有引擎」那条收起不记 ——
  // 那是「已经做完了」，不是这张卡的结局；点「继续」之后由原来的 surface:'app' 那条回答。
  function obResumeTrack(result) {
    try {
      if (typeof MTTelemetry !== 'undefined' && obResume) {
        MTTelemetry.track('onboarding_done', { surface: 'app_resume', result, step: obResume.step });
      }
    } catch (_) {}
  }
  async function obResumeRetire() {
    obResume = null;
    const card = $('ob-resume');
    if (card) card.hidden = true;   // #532 之后这张卡不在 DOM 里（同 brew：别在退役元素上无条件访问）
    try {
      await new Promise((r) => chrome.storage.local.set({ [OB_SEEN]: 1 }, r));
      await new Promise((r) => chrome.storage.local.remove(OB_RESUME, r));
    } catch (_) {}
  }
  // 启动时调一次（每次启动至多计一次）。返回卡是否在场。
  async function paintObResume(session) {
    const card = $('ob-resume');
    if (!card) return false;   // 屏 1 改成「只有登录」后这张卡不再存在（#532）—— 不许在这里抛
    card.hidden = true;
    if (!obResume) return false;
    let needs = true;
    try { needs = EngineState.needsSetup(await readObSettings()); } catch (_) {}
    if ((Number(obResume.shows) || 0) >= OB_RESUME_MAX && !session && needs) obResumeTrack('expired');
    if (session || !needs || (Number(obResume.shows) || 0) >= OB_RESUME_MAX) { await obResumeRetire(); return false; }
    obResume = { step: obResume.step, shows: (Number(obResume.shows) || 0) + 1 };
    try { await new Promise((r) => chrome.storage.local.set({ [OB_RESUME]: obResume }, r)); } catch (_) {}
    const at = Math.max(0, OB.indexOf(obResume.step));
    // 卡内文字一律**从 card 往下找**：这些 id 已不在 App 页面源码里（#532 退役），
    // 用 `$('ob-resume-title')` 这种全局取法会让「元素没了」这件事永远看不见。
    const put = (sel, text) => { const e = card.querySelector(sel); if (e) e.textContent = text; };
    put('#ob-resume-title', t('ob_resume_title', '继续设置 · 还差 {n} 步').replace('{n}', String(OB.length - at)));
    put('#ob-resume-body', t('ob_resume_body', '从上次停下的那一屏接着来，一两分钟就好。'));
    put('#ob-resume-go', t('ob_resume_go', '从上次停下的地方继续'));
    const closeBtn = card.querySelector('#ob-resume-close');
    if (closeBtn) closeBtn.setAttribute('aria-label', t('ob_resume_close', '不再提示'));
    card.hidden = false;
    obResumeTrack('shown');
    paintExtBanner(extState);
    return true;
  }
  // 「继续设置」卡随 #532 退役（屏 1 只剩登录，卡不再有落脚处），但这段监听留在原处 ——
  // 于是 `$('ob-resume-go')` 为 **null** 时 `.addEventListener` 抛出，**整个壳的启动就此中断**：
  // 2026-10-01 实测，装机后是一屏奶油色空白（样式在、内容空），console 第一行就是
  // `Uncaught TypeError: Cannot read properties of null (reading 'addEventListener')`。
  // 教训与门禁：`test/app-shell-dom.test.js` 现在静态钉住「shell-model 引用的 id 必须在
  // AppShell.jsx 里存在」—— 这七个（ob-resume 一族 / gear2 / local-note）当时一个都没被拦住，
  // 因为套件跑在无 DOM 环境里，看不见「元素没了但代码还在引用」。
  // 2026-10-03：这一块**删了**。它 2026-10-01 就已成死代码（`#ob-resume-go` 随 #532 退役），
  // 只因为 `if` 守卫为假才没炸；而它是最后两处把 `#onboard` 打开的代码之一。引导屏撤掉
  //（2026-10-03 裁定）之后，留着它等于给「引导还会回来」留一条线。教训见上面那段注释。

  // ─── Sign in ──────────────────────────────────────────────────────────────

  let pendingEmail = '';

  // ── 出境单独同意（2026-09-22）─────────────────────────────────────────────
  //
  // 中国版 App 的账号与卡片存在东京（backend.config.js 顶层 url）。PIPL 第 39 条要求
  // 向境外提供个人信息须告知接收方等事项、并取得**单独同意**；人数少只免于申报，
  // 这一条不免（《促进和规范数据跨境流动规定》第 5 条第 4 项 与第 10 条）。
  //
  // 「单独」的意思是：不跟隐私政策捆在一起、不默认勾上、不同意也能用别的功能。所以：
  //   · 框默认不勾；不勾时**四条登录路**（Apple · Google · 邮箱验证码 · 密码）全部拦下；
  //   · 拦下时说清楚「不勾也能用，只是不同步」—— 登录本来就是可选的；
  //   · 同意记一次就不再问（xbConsent），两个框（首页卡 / 引导登录屏）读写同一个键。
  //
  // 出不出现按**值**判，不按 flavor 名：后端地址在 *.supabase.co（东京）才需要。境内后端
  // 就绪（china.ready=true，产物 url 换成境内域名）那天，这个框自己消失，不用再改这里。
  const XB_KEY = 'xbConsent';
  const xbNeeded = (() => {
    try {
      if (Registry.flavor() !== 'china') return false;
      const B = Registry.backend();
      if (!B || !B.enabled) return false;
      return /\.supabase\.co$/i.test(new URL(B.url).hostname);
    } catch (_) { return false; }
  })();
  let xbAgreed = false;
  const XB_BOXES = [['xb-box', 'xb-check'], ['ob-xb-box', 'ob-xb-check']];
  function xbPaint() {
    for (const [box, chk] of XB_BOXES) {
      const el = $(box); if (!el) continue;
      // 引导里那一份只在登录屏露出，显隐归 obPaint 管；这里只管首页卡上那一份。
      if (box === 'xb-box') el.hidden = !xbNeeded;
      if (!xbNeeded) continue;
      el.querySelector('.xb-text').textContent = t('xb_consent',
        '我单独同意：登录后，我的账号信息（邮箱或 Apple 账号标识）与学习卡片（读过的句子、译文、来源页面的地址与标题）传输到位于日本东京的服务器存储，接收方为 Supabase Pte. Ltd.。');
      el.querySelector('.xb-link').textContent = t('xb_consent_link', '接收方、用途与怎么撤回，见隐私政策第 3 节');
      $(chk).checked = xbAgreed;
      if (xbAgreed) { el.classList.remove('need'); el.querySelector('.xb-err').hidden = true; }
    }
  }
  function xbSet(on) {
    xbAgreed = !!on;
    try {
      if (on) chrome.storage.local.set({ [XB_KEY]: { v: 1, at: new Date().toISOString() } });
      else chrome.storage.local.remove(XB_KEY);
    } catch (_) {}
    xbPaint();
  }
  // 放行 → true；拦下 → false，并在**离人最近的那个框**上说为什么。
  function xbGate(boxId) {
    if (!xbNeeded || xbAgreed) return true;
    const el = $(boxId);
    if (el) {
      el.classList.add('need');
      const err = el.querySelector('.xb-err');
      err.textContent = t('xb_need', '要登录，先勾选上面这一条。不勾也能用，只是卡片不会同步。');
      err.hidden = false;
      try { $(boxId === 'ob-xb-box' ? 'ob-xb-check' : 'xb-check').focus(); } catch (_) {}
    }
    return false;
  }
  for (const [box, chk] of XB_BOXES) {
    $(chk).addEventListener('change', (e) => xbSet(e.target.checked));
    $(box).querySelector('.xb-link').addEventListener('click', (ev) => {
      ev.preventDefault();
      const syncHost = (Registry.flavor() === 'china') ? 'belliedmonkey.com' : 'belliedmonkey.cc';
      openExternal(withUtm('https://' + syncHost + '/privacy.html#sync', 'settings_privacy_sync'));
    });
  }
  // 拦在**捕获阶段**、挂在卡片上：四条路各自的监听器都在按钮/表单本身上，捕获阶段先到，
  // stopImmediatePropagation 之后它们一个都收不到。新加一条登录路只要在这张卡里，就自动被拦。
  $('signin-prompt').addEventListener('click', (e) => {
    if (!e.target.closest('#btn-apple, #btn-google')) return;
    if (!xbGate('xb-box')) { e.preventDefault(); e.stopImmediatePropagation(); }
  }, true);
  $('signin-prompt').addEventListener('submit', (e) => {
    if (!xbGate('xb-box')) { e.preventDefault(); e.stopImmediatePropagation(); }
  }, true);
  if (xbNeeded) {
    try {
      chrome.storage.local.get([XB_KEY], (v) => { xbAgreed = !!(v && v[XB_KEY]); xbPaint(); });
    } catch (_) {}
  }
  xbPaint();

  // 登录屏的主按钮：**代理首页那张卡上真的登录按钮**，不再写第二份登录。顺序与那张卡
  // 一致 —— 一键的在前（Apple → Google），都不在（桥缺席、或这个构建没开那家）才退到邮箱；
  // 邮箱是多步表单，放不进引导，所以它是唯一一条「结束引导、去首页那张卡」的路。
  function obSignInProvider() {
    for (const id of ['btn-apple', 'btn-google']) {
      const b = $(id);
      if (b && !b.hidden && !b.disabled) return b;
    }
    return null;
  }
  function obSignInLabel() {
    const b = obSignInProvider();
    if (b && b.id === 'btn-apple') return t('sync_with_apple', '用 Apple 登录');
    if (b && b.id === 'btn-google') return t('sync_with_google', '用 Google 登录');
    return t('ob_signin_email', '用邮箱登录');
  }
  function obStartSignIn() {
    if (!xbGate('ob-xb-box')) return;   // 出境单独同意（见 xbNeeded）
    const b = obSignInProvider();
    if (b) { b.click(); return; }   // 登录成功会回到 show(session)，那里让引导前进一屏
    obFinish().then(() => { try { openEmailForms(); } catch (_) {} });
  }
  // ── 「就地试一句」────────────────────────────────────────────────────────────
  //
  // 素材内置（2026-09-22 裁定）。**目标语言是英文的人换一句非英文的** —— 拿英文去翻英文，
  // 译文和原文几乎一样，看起来就像「没翻」（1.14.0 拍系统翻译截图时踩过：英译英）。
  // 两个动作走的都是**功能真正用的那条传输**（TranslationAPI / LearnTTS），不另造请求：
  // 一个用别的请求去试的「试一句」，试到的就不是用户之后会走的那条路。
  const TRY_EN = 'Reading in a second language gets easier once the same words keep coming back.';
  let tryText = TRY_EN, tryLang = 'en';
  async function paintTry() {
    $('ob-try-tr').textContent = t('ob_try_translate', '翻这一句');
    $('ob-try-say').textContent = t('ob_try_listen', '听这一句');
    const out = $('ob-try-out'); out.hidden = true; out.textContent = ''; out.className = '';
    let target = '';
    try { target = (await readObSettings()).targetLang || ''; } catch (_) {}
    if (!target && typeof TranslationCore !== 'undefined') target = TranslationCore.DEFAULT_TARGET_LANG || '';
    if (/^en(\b|-|_|$)/i.test(target)) {
      tryText = t('ob_try_sample_alt', '在第二语言里读东西，同一个词见得多了，就不再需要查了。');
      tryLang = 'zh-CN';
    } else { tryText = TRY_EN; tryLang = 'en'; }
    $('ob-try-src').textContent = tryText;
  }
  function tryOut(text, cls) {
    const out = $('ob-try-out'); out.hidden = false; out.className = cls || ''; out.textContent = text;
  }
  // 没有引擎时说的那句话，按这个构建**有没有额度**分岔（中国版现在说「登录就有」是假话）。
  const tryNoEngine = () => ((typeof LearnGrant !== 'undefined' && LearnGrant.enabled())
    ? t('ob_try_noengine_grant', '还没有可用的翻译引擎。登录一下就会自动领一份免费额度；也可以在设置里填自己的 key。')
    : t('ob_try_noengine_key', '还没有可用的翻译引擎 —— 在设置里填一把 key 就能用。'));

  $('ob-try-tr').addEventListener('click', async () => {
    const btn = $('ob-try-tr');
    if (btn.disabled) return;                 // 全局原则：IO 在途，控件不可用
    btn.disabled = true;
    tryOut(t('ob_try_working', '正在翻译…'));
    try {
      if (currentSession) await autoClaimGrant();   // 刚登上的人：等那一次领取落地
      const s = await readObSettings();
      if (typeof EngineState !== 'undefined' && EngineState.needsSetup && EngineState.needsSetup(s)) {
        tryOut(tryNoEngine(), 'bad'); return;
      }
      const target = s.targetLang || (typeof TranslationCore !== 'undefined' && TranslationCore.DEFAULT_TARGET_LANG) || 'zh-CN';
      const out = await TranslationAPI.translate(tryText, target, s.provider, s.apiKey, s.apiBaseUrl, s.apiModel);
      // isTranslated(input, output) —— **两个参数**。只传一个的话 output 是 undefined，任何
      // 真实译文都被判成「没翻」、显示「端点通了但返回的内容无法解析」。门禁钉死「有引擎」
      // 那个场景（桩一句译文）之后当场抓到的，之前那一版门禁只测到了「连不上外网」。
      if (!out || (typeof TranslationCore !== 'undefined' && !TranslationCore.isTranslated(tryText, out))) {
        const e = new Error('empty'); e.code = 'bad_output'; throw e;
      }
      tryOut(String(out).trim(), 'ok');
    } catch (e) {
      // 失败具名，而且与设置页同一句话（EngineTest.reason 是那张表的唯一出处）。
      tryOut('✗ ' + ((typeof EngineTest !== 'undefined') ? EngineTest.reason(e, t) : String((e && e.message) || e)), 'bad');
    } finally { btn.disabled = false; }
  });

  $('ob-try-say').addEventListener('click', async () => {
    const btn = $('ob-try-say');
    if (btn.disabled) return;
    btn.disabled = true;
    try {
      if (currentSession) await autoClaimGrant();
      const s = await readObSettings();
      // **没有回落**：未配置就说未配置，不偷偷换成系统自带去出一个声（settings.js
      // liveTtsConfigure 那条同一个理由）。
      LearnTTS.configure(Object.assign({}, LearnTTS.config, {
        engineId: s.ttsEngine || '', apiKey: s.ttsApiKey || '', baseUrl: s.ttsBaseUrl || '',
        model: s.ttsModel || '', voice: s.ttsVoice || '',
      }));
      const r = await LearnTTS.speak(tryText, tryLang);
      if (!r || !r.ok) { tryOut('✗ ' + LearnTTS.reason(r && r.reason, t), 'bad'); return; }
      // 播放也算在途（同复习页 ▶）：按钮等这一句放完，但有上限 —— 有的宿主会吞掉 end 事件。
      await Promise.race([(r.done || Promise.resolve()).catch(() => {}), new Promise((res) => setTimeout(res, 15000))]);
    } catch (e) {
      tryOut('✗ ' + String((e && e.message) || e), 'bad');
    } finally { btn.disabled = false; }
  });

  $('ob-alt').addEventListener('click', () => {
    if (OB[obAt] === 'signin' && obAt < OB.length - 1) { obAt += 1; obPaint(); }
  });

  $('ob-next').addEventListener('click', () => {
    if (OB[obAt] === 'signin') { obStartSignIn(); return; }
    // 2026-10-03：welcome 那句 trackIntent('listen') 挪走了 —— 引导屏已撤，这条按钮不可达，
    // 留着会让「默认意图」在真跑与测试里各记一条（实测 n=2）。现在记在落首页那一刻。
    if (obAt < OB.length - 1) { obAt += 1; obPaint(); return; }
    // 最后一屏的主按钮直接进登录表单 —— 引导走到这儿，人是准备好的。
    // 引导收尾落到未登录首屏的说明卡上：一键登录在卡上，邮箱是卡上那行链接 ——
    // 不再直接摊开邮箱表单（那会让最费劲的路又排到最前面）。
    obFinish().then(() => { try { $('btn-apple').focus(); } catch (_) {} });
  });
  $('ob-skip').addEventListener('click', () => { obFinish('skipped'); });
  // 「我只要网页翻译 →」（画布板 B2 / telemetry-design §3.9 提案 B）。
  //
  // 两件事，顺序不能反：**先记，再把人送走**。记的是 result:'web_only' ——
  // 这一条与 done / skipped 并列，是「他自己说了要哪一半」，不是「他放弃了」。
  //
  // 送到哪儿：**最后那一屏（ext）**，那一屏讲的就是怎么把浏览器那半边打通
  // （macOS 直达 Safari 扩展设置，iOS 给三步 + 在网页上完成设置）。
  // 不直接退出引导：退出等于把他丢回一个还没配好的首页，而他要的东西就在那一屏上。
  //
  // obLeft：这一次引导**只记一条** onboarding_done（§3 表的定义是「离开时一条」）。
  // 点了这里之后，ext 屏上的收尾不再重复记 —— 否则同一个人会出现两行，
  // 「有多少人只要网页翻译」和「有多少人走完了」两个数同时变虚。
  // 意图分叉（2026-09-28，#486/#487，用户评审通过）：记一个粗粒度枚举 `onboard_intent{goal}`，
  // 并把选择落盘 —— 首页的扩展横幅据此给「听」的人让路（他不要浏览器扩展）。
  function trackIntent(goal) {
    onboardIntent = goal;
    try { if (typeof MTTelemetry !== 'undefined') MTTelemetry.track('onboard_intent', { goal }); } catch (_) {}
    try { chrome.storage.local.set({ onboardIntent: goal }, () => {}); } catch (_) {}
    paintExtBanner(extState);
  }
  // 2026-10-02（#547）：这一屏不再给选项 ⇒ 默认就是「听」，在 ob-next 离开 welcome 时记。
  // 原来那三条 handler（我只要网页翻译 / 主要想听 / 都要）随之删掉；网页翻译的配置引导
  // 移到设置页（#g-webext / #webext-setup）。
  $('ob-prefs').addEventListener('click', openSafariPrefs);

  // 邮箱是备选：展开表单时一键登录仍留在卡上；只有那行链接自己消失。
  function openEmailForms() {
    $('signin-forms').hidden = false;
    $('btn-signin').hidden = true;
    try { $('email').focus(); } catch (_) {}
  }
  let googleFlow = null;
  $('btn-signin').addEventListener('click', openEmailForms);

  // ── 原生 Sign in with Apple（§8.4.1.2）────────────────────────────────────
  //
  // 按钮**只在原生桥在场时才显示**。桥不在（旧宿主、或补丁没打上）时显示它，等于
  // 给一个点了没反应的按钮 —— 这个仓库为「点了没反应」付过好几次代价了。
  // 判据是 webkit 的消息通道存在，不是「这是 Safari」。
  const appleBridge = (() => {
    try {
      return !!(window.webkit && window.webkit.messageHandlers
        && window.webkit.messageHandlers.mtAppleSignIn);
    } catch (_) { return false; }
  })();
  // ── 登录进行中 = 入口全部锁定（2026-10-06 用户裁定：登录按钮不能再点）──────────
  // 此前 apple-result/webauth-result 回调第一行就 `disabled = false`，然后才进入
  // 「正在登录…」的验证等待（Apple 验证是秒级链路）—— 窗口期 Apple/Google/邮箱全都
  // 还能点，双开登录流。原则：从点击到流程终了（成功即离屏 / 失败与取消才解锁），
  // 这一屏的所有登录入口保持 disabled。
  const LOGIN_ENTRY_IDS = ['btn-apple', 'btn-google', 'btn-signin', 'send', 'verify', 'app-use-pw', 'app-pw-login',
    // BEL-272：失败卡上的两个出口也属于「登录入口」—— 点击重试后、系统面板还在时，
    // 不能让第二次指针再开一条流程。失败/取消落定后 setLoginBusy(false) 会把它们放开。
    'btn-apple-retry', 'btn-apple-other'];
  // 入口 disabled 只挡指针；键盘回车不经过禁用按钮，所以发送函数还要一个**读得到的**
  // 进行中标志（1.23.3：发送中重复回车只能发一次）。setLoginBusy 是唯一写入口。
  let loginBusy = false;
  function setLoginBusy(busy) {
    loginBusy = !!busy;
    for (const id of LOGIN_ENTRY_IDS) {
      const e = $(id);
      if (e) e.disabled = busy;
    }
  }

  // BEL-272：首点与失败卡上的「重试 Apple 登录」走**同一个**入口。桥的 begin() 每次
  // 都新建 ASAuthorizationController 并 performRequests()，所以面板关掉后还能再弹。
  // BEL-423：Developer ID 直装版（DMG）无 applesignin 权限，走与 macOS Google 相同的
  // 系统浏览器 Web OAuth + `://auth` PKCE 回跳；Mac App Store / iOS 继续走原生面板。
  let appleFailure = null;
  let pkceReady = null;
  function ensurePkcePrepared() {
    if (!pkceReady) pkceReady = LearnAuth.prepareProviderSignIn();
    return pkceReady;
  }
  function startAppleSignIn() {
    if (appleFailure) appleFailure.hide();
    if (isDirectMacDist()) {
      const scheme = (Registry.flavor() === 'china') ? 'belliedmonkeycn' : 'belliedmonkey';
      const url = LearnAuth.providerSignInUrl('apple', scheme + '://auth');
      if (!url) { say(humanError({ code: 'pkce_missing' }), true); return; }
      setLoginBusy(true);
      googleFlow.begin('apple');
      say(t('app_apple_waiting', '正在打开 Apple 登录…'));
      try {
        window.webkit.messageHandlers.mtAppleSignIn.postMessage({ url, scheme });
      } catch (err) {
        googleFlow.finish({ error: 'post_failed' }).catch(() => {});
        say(humanError(err), true);
      }
      return;
    }
    setLoginBusy(true);
    say(t('app_apple_waiting', '正在打开 Apple 登录…'));
    try {
      window.webkit.messageHandlers.mtAppleSignIn.postMessage({});
    } catch (err) {
      setLoginBusy(false);
      try { LearnAuth.noteAuthFail('apple', 'native', 'apple_post_failed'); } catch (_) {}
      say(humanError(err), true);
    }
  }

  // macOS now opens the default browser, so neither the sheet's canceledLogin nor
  // a browser-close event comes back. The user needs an in-App way out; without
  // this the Google button stays disabled until the 5-minute backstop fires.
  // This button is intentionally not in LOGIN_ENTRY_IDS — it must stay clickable
  // while every other entry is locked.
  function paintGoogleCancel(pending) {
    let b = $('btn-google-cancel');
    if (!b) {
      if (!pending) return;
      b = document.createElement('button');
      b.id = 'btn-google-cancel';
      b.type = 'button';
      b.className = 'link';
      b.hidden = true;
      b.addEventListener('click', () => { if (googleFlow) googleFlow.cancel(); });
      const g = $('btn-google');
      if (g && g.parentNode) g.parentNode.insertBefore(b, g.nextSibling);
      else return;
    }
    b.textContent = t('firstrun_quota_cancel', '取消');
    b.hidden = !pending;
  }

  const googleFailedText = () => t('app_apple_failed', '登录没能完成。可以改用下面的邮箱或手机号。');
  const googleTimeoutText = () => t('sync_err_pkce_missing',
    '这次登录没能接上 —— 中途换了浏览器、或清过数据。回到这一页重新点一次登录就行。');
  googleFlow = createGoogleAuthFlow({
    learnAuth: LearnAuth,
    setBusy: setLoginBusy,
    onPending: paintGoogleCancel,
    say,
    humanError,
    show,
    doSync,
    prepare: () => LearnAuth.prepareProviderSignIn(),
    noteNative: (err, p) => (p === 'apple'
      ? LearnAuth.noteAuthFail('apple', 'native', err)
      : LearnAuth.noteAuthFail('google', 'native', err)),
    notePostLogin: (err, p) => (p === 'apple'
      ? LearnAuth.noteAuthFail('apple', 'post_login', err)
      : LearnAuth.noteAuthFail('google', 'post_login', err)),
    // BEL-223：OAuth 的成功点（iOS sheet 与 macOS deeplink 共用 settle 点）。
    noteAuthOk: (session, p) => (p === 'apple'
      ? noteAuthOk('apple', session)
      : noteAuthOk('google', session)),
    verifyingText: () => t('app_verifying', '正在登录…'),
    failedText: googleFailedText,
    timeoutText: googleTimeoutText,
    diag: (r, p) => {
      try { DiagLog.push('auth', { provider: p || 'google', phase: (r && r.error) ? 'fail' : 'done', code: String((r && r.error) || '') }); } catch (_) {}
    },
  });

  if (appleBridge && Registry.backend() && Registry.backend().enabled && (Registry.backend().providers || []).includes('apple')) {
    paintProviderLabels();
    const a = $('btn-apple');
    a.hidden = false;
    if (isDirectMacDist()) {
      a.disabled = true;
      ensurePkcePrepared().then(() => { a.disabled = false; })
        .catch(() => { /* 备不好就保持不可点 */ });
    }
    appleFailure = createAppleFailureUi({
      $,
      t,
      say,
      start: startAppleSignIn,
      openOther: openEmailForms,
      // 原生那一步的失败要留档（telemetry-design §3.14）：它发生在 id_token 之前，
      // auth.js 看不到 —— 经同一个出口回 auth_fail，不另写白名单/归一化。
      noteNative: (code) => { try { LearnAuth.noteAuthFail('apple', 'native', code); } catch (_) {} },
    });
    appleFailure.wire();
    $('btn-apple').addEventListener('click', startAppleSignIn);
  }

  // ── Google：系统鉴权会话（§8.4.1.2）────────────────────────────────────────
  //
  // Google 禁止在内嵌 WebView 里跑 OAuth，所以 App 里这条交给系统的
  // ASWebAuthenticationSession。**URL 在这一侧算**（PKCE 的 verifier 只能在这里），
  // 原生只负责把会话开起来、把 code 带回来 —— 与扩展那条路是同一套 auth.js 入口。
  if (appleBridge && Registry.backend() && Registry.backend().enabled && (Registry.backend().providers || []).includes('google')) {
    const scheme = (Registry.flavor() === 'china') ? 'belliedmonkeycn' : 'belliedmonkey';
    const g = $('btn-google');
    paintProviderLabels();
    g.hidden = false;
    g.disabled = true;
    ensurePkcePrepared().then(() => { g.disabled = false; })
      .catch(() => { /* 备不好就保持不可点 */ });
    g.addEventListener('click', () => {
      const url = LearnAuth.providerSignInUrl('google', scheme + '://auth');
      if (!url) { say(humanError({ code: 'pkce_missing' }), true); return; }
      setLoginBusy(true);
      googleFlow.begin('google');
      say(t('app_apple_waiting', '正在打开登录…'));
      try {
        window.webkit.messageHandlers.mtAppleSignIn.postMessage({ url, scheme });
      } catch (err) {
        googleFlow.finish({ error: 'post_failed' }).catch(() => {});
        say(humanError(err), true);
      }
    });
  }

  // 系统鉴权会话回来的 code（iOS）。与扩展那条路唯一的不同是票不经内容脚本 ——
  // 它直接从原生进到这一页，而这一页本来就持有 verifier。
  // 冷启动时结果可能先到：pending 槽由 install 回放、早到的调用由桥的
  // hold-and-replay 补发（native-bridge.js 头注释），这里不再自兜。
  // macOS 从 BEL-197 起没有 sheet，这条不会来；同一个 googleFlow 由 `://auth`
  // deeplink 喂（见下面的 routeDeepLink），交换/成功/失败/解锁只有一份实现。
  NativeBridge.onNative('webauth-result', (r) => {
    if (googleFlow) googleFlow.finish(r).catch(() => {});
  });

  // 原生那边把结果送回来。冷启动时结果可能先到（同 deeplink 的形状），兜法同上。
  NativeBridge.onNative('apple-result', async (r) => {
    const outcome = classifyAppleResult(r);
    try {
      DiagLog.push('auth', {
        provider: 'apple',
        phase: outcome.kind === 'canceled' ? 'canceled' : (outcome.kind === 'failed' ? 'fail' : 'done'),
        code: outcome.code || '',
      });
    } catch (_) {}
    if (outcome.kind !== 'success') {
      setLoginBusy(false);
      if (!appleFailure) {
        say(outcome.kind === 'canceled' ? '' : t('app_apple_failed',
          'Apple 登录没能完成。可以改用下面的邮箱或手机号。'), outcome.kind !== 'canceled');
        return;
      }
      // 用户自己取消不是错误，别画成失败 —— 但它仍按既有的 canceled 语义留一条，
      // 这样 dashboard 能把「取消」和「真的没拿到凭据」分开（不是 apple_failed）。
      if (outcome.kind === 'canceled') { appleFailure.canceled(); return; }
      // 原生那一步的失败要留档（telemetry-design §3.14）：它发生在 id_token 之前，
      // auth.js 看不到 —— 经同一个出口回 auth_fail，不另写白名单/归一化。
      // code 形如 apple_asauth_1000（域 + ASAuthorizationError.code），见 apple-native.js。
      appleFailure.failed(r);
      return;
    }
    if (appleFailure) appleFailure.hide();
    say(t('app_verifying', '正在登录…'));
    // 交换 / 「登录之后」分开埋（telemetry-design §3.14）：同 webauth-result 那条。
    let session = null;
    try {
      session = await LearnAuth.signInWithIdToken('apple', r.idToken, r.nonce);
    } catch (err) { setLoginBusy(false); say(humanError(err), true); return; }
    noteAuthOk('apple', session);
    try {
      await show(session);
      // 与验证码那条路逐字相同：刚登录的人要的就是他的材料，让他再去找一个按钮，
      // 等于这个 App 承认自己不知道自己是干什么的。
      await doSync();
    } catch (err) {
      setLoginBusy(false);
      try { LearnAuth.noteAuthFail('apple', 'post_login', err); } catch (_) {}
      say(humanError(err), true);
    }
  });

  $('email').addEventListener('input', refreshPwEntry);

  const emailSender = createEmailCodeSender({
    form: $('email-form'),
    emailInput: $('email'),
    sendButton: $('send'),
    codeForm: $('code-form'),
    codeInput: $('code'),
    prompt: $('signin-prompt'),
    t, say, humanError, setLoginBusy,
    isLoginBusy: () => loginBusy,
    LearnAuth,
    setPendingEmail: (v) => { pendingEmail = v; },
  });
  emailSender.wire();   // submit（#send 点击 / 键盘 Go）与 #email 回车共用 submitEmailCode()

  $('code-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    setLoginBusy(true);
    $('verify').textContent = t('app_verifying', '正在登录…');
    say('');
    let session = null;
    try {
      try {
        session = await LearnAuth.verify(pendingEmail, $('code').value);
        $('code').value = '';
      } catch (err) {
        say(humanError(err), true);   // 交换那条已由 auth.js 记过
        setLoginBusy(false);
        return;
      }
      noteAuthOk('email', session);
      try {
        await show(session);
        // Pull immediately. A user who just signed in is asking for their material —
        // making them find a second button to get it would be the app admitting it does
        // not know what it is for.
        await doSync();
      } catch (err) {
        setLoginBusy(false);
        try { LearnAuth.noteAuthFail('email', 'post_login', err); } catch (_) {}
        say(humanError(err), true);
      }
    } finally {
      setLoginBusy(false);
      $('verify').textContent = t('app_verify', '登录');
    }
  });

  $('back').addEventListener('click', () => {
    $('code-form').hidden = true;
    $('email-form').hidden = false;
    $('signin-prompt').classList.remove('code-step');
    $('email').focus();
    say('');
  });
  $('resend').addEventListener('click', async () => {
    if (!pendingEmail) return;
    $('resend').disabled = true;
    say(t('app_sending', '正在发送…'));
    try { await LearnAuth.signIn(pendingEmail); say(t('app_code_sent', '验证码已发送，查收邮件。')); }
    catch (err) { say(humanError(err), true); }
    finally { $('resend').disabled = false; }
  });

  // ─── Password sign-in (§8.4.1 second grant, 2026-08-17) ──────────────────
  // OTP stays the default path; this form serves accounts that HAVE a password
  // (set server-side — e.g. the App Review demo account). Same session shape,
  // same downstream flow as verify().
  $('app-use-pw').addEventListener('click', () => {
    $('email-form').hidden = true;
    $('code-form').hidden = true;
    $('app-use-pw').hidden = true;
    $('app-pw-form').hidden = false;
    $('app-pw-email').value = $('email').value;
    $('app-pw-email').focus();
    say('');
  });

  $('app-pw-back').addEventListener('click', () => {
    $('app-pw-form').hidden = true;
    $('email-form').hidden = false;
    refreshPwEntry();
    $('email').focus();
    say('');
  });

  $('app-pw-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    $('app-pw-login').disabled = true;
    $('app-pw-login').textContent = t('app_verifying', '正在登录…');
    say('');
    let session = null;
    try {
      try {
        session = await LearnAuth.signInPassword($('app-pw-email').value, $('app-pw').value);
        $('app-pw').value = '';
      } catch (err) {
        say(humanError(err), true);   // 交换那条已由 auth.js 记过
        return;
      }
      noteAuthOk('email', session);
      try {
        await show(session);
        // Same as the OTP path: a user who just signed in is asking for their
        // material — pull immediately.
        await doSync();
      } catch (err) {
        try { LearnAuth.noteAuthFail('email', 'post_login', err); } catch (_) {}
        say(humanError(err), true);
      }
    } finally {
      $('app-pw-login').disabled = false;
      $('app-pw-login').textContent = t('app_verify', '登录');
    }
  });

  // BEL-354：顶栏 #signout 与设置页 #settings-signout 共用同一份退出确认 + 共享账号清理（Quota.clear / LearnSync.forget / 删号清 grant）。
  async function confirmAndSignOut(opts) {
    const o = opts || {};
    if (!o.skipConfirm) {
      const cur = await new Promise((res) => chrome.storage.local.get(['apiKey', 'ttsApiKey', 'sttApiKey', 'grantTail'], (v) => res(v || {})));
      const active = typeof LearnGrant !== 'undefined' && LearnGrant.active(cur);
      if (active) {
        const go = await LearnDialog.confirm(t('grant_signout_confirm', '退出登录后免费额度会停用（余额保留，再登录就回来）。要退出吗？'), { ok: t('app_set_signout', '退出登录') });
        if (!go) return false;
      }
    }
    await LearnAuth.signOut();
    const deps = {
      storage: chrome.storage.local,
      LearnGrant: typeof LearnGrant !== 'undefined' ? LearnGrant : null,
      Quota,
      LearnSync: typeof LearnSync !== 'undefined' ? LearnSync : null,
    };
    if (o.deleted) await clearGrantAfterDelete(deps);
    else await clearGrantAfterSignOut(deps);
    return true;
  }

  $('signout').addEventListener('click', async (e) => {
    // 菜单里的「退出」：先把菜单收起，再走登录态切换（视图会整屏换掉）。
    closeAcctMenu();
    // interaction-spec 全局原则: network sign-out + repaint are in flight.
    const btn = e.currentTarget;
    btn.disabled = true;
    try {
      if (await confirmAndSignOut()) {
        await show(null);
        say('');
      }
    } finally { btn.disabled = false; }
  });

  // ─── Pull ─────────────────────────────────────────────────────────────────

  async function doSync() {
    $('sync').disabled = true;
    $('sync').textContent = t('app_syncing', '正在同步…');
    say('');
    try {
      // Pull AND push. The app is downstream for CORPUS (the extension captures and
      // owns that upload, domain-design §9.3) but it is the origin of REVIEW
      // PROGRESS — grades given here exist nowhere else. Without the push, learning on
      // the phone would be a dead end: the extension would keep showing those cards as
      // due, and reinstalling the app would lose months of scheduling.
      //
      // Pushing is safe because of §8.4.2's watermarks, not because of care taken
      // here: items replayed from the server carry `syncedAt = touchedAt`, so only a
      // LOCAL review lifts them back above it, and reviews that arrived from the
      // server carry `viaSync`. A first push from a freshly-synced app therefore
      // uploads the grades and nothing else — which is exactly what convergence
      // (「上传 0」on the second run) proves.
      const { pulled, pushed } = await LearnSync.sync();
      const r = pulled;
      // sync() 自己盖统一成功戳 lastSyncOkAt（手动/自动一视同仁）；老键不再写。
      await paintCounts();
      // Both directions get said, and the upload is not hidden when it is the only
      // thing that happened — 「收到 0」 alone after a review session would read as
      // "your grades went nowhere".
      const up = pushed && (pushed.pushed || pushed.reviews)
        ? ' · ' + t('app_uploaded_n', '上传 {n} 条复习记录').replace('{n}', String(pushed.reviews || 0))
        : '';

      if (r.needsUpgrade) {
        // `sync()` returns pushed:null in this case — it refuses to push on top of a
        // chunk it could not read, so there is nothing to report but the stall.
        say(t('app_needs_upgrade', '服务器上有这个版本读不了的内容，请更新 App。'), true);
      } else if (r.cards || r.reviews) {
        // Keyed on what was NEW, not on `r.chunks`. A converged pull still READS a
        // chunk — the cursor does not skip rows this device wrote (§8.4.2) — so
        // branching on chunks announced 「收到 0 张卡 · 0 条复习记录」 right after a
        // perfectly successful sync. Second time this exact confusion has been
        // shipped in this file; both times it turned the healthy state into a
        // sentence that reads like a failure.
        say(t('app_received', '收到 {n} 张卡 · {m} 条复习记录')
          .replace('{n}', String(r.cards)).replace('{m}', String(r.reviews)) + up);
      } else if (up) {
        say(t('app_uploaded_only', '已上传 {n} 条复习记录')
          .replace('{n}', String((pushed && pushed.reviews) || 0)));
      } else {
        // Zero chunks is TWO different states and they must not share a sentence.
        // Converged (the good one) told the user 「服务器上还没有内容」 while the
        // counts beside it read 11 — i.e. the app announced data loss every time
        // sync worked perfectly. Distinguish by whether anything is actually here.
        const stats = await LearnStore.stats();
        // 空态那句话原来是「先在浏览器里采集一些，再回来同步」。在最常见的触发场景里
        // 它是**反过来指责用户**：扩展登 A、App 登 B 时 RLS 返回 0 行，而他已经采集
        // 了一周。两端的账号从不并排出现在同一个屏幕上，他无从发现自己登了两个号。
        // 所以这句话现在**带上这台设备登的是谁**，把可对比的事实交到他手上。
        const who = (currentSession && currentSession.email) || '';
        say(stats.total
          ? t('app_up_to_date', '已经是最新的。')
          : (who
            ? t('app_sync_empty_who', '同步完成，但 {email} 这个账号下还没有内容。如果你在浏览器扩展里采集过，确认那边登录的是同一个邮箱。').replace('{email}', who)
            : t('app_sync_empty', '同步完成，但服务器上还没有内容 —— 先在浏览器里采集一些，再回来同步。')));
      }
    } catch (err) {
      if (!(await reconcileSession())) say(humanError(err), true);
    } finally {
      $('sync').disabled = false;
      $('sync').textContent = t('app_sync', '同步');
    }
  }

  $('sync').addEventListener('click', doSync);

  // 会话被服务端判死（auth.js token()：400/401 且带 GoTrue 错误体 ⇒ store(null)）之后，界面要跟着回到
  // 未登录的登录卡。原来没有这一步：会话已经清掉，首页却还挂着邮箱和「退出」，同步按钮只会说
  // 「学习库有归属，但现在没有登录」—— 登录入口藏在「退出」后面。2026-09-22 中国版切境内后端时每个
  // 已登录的老用户都会撞上一次（东京签的刷新令牌在境内必然被拒）；国际版里刷新令牌被作废时同样如此。
  async function reconcileSession() {
    if (!currentSession) return false;
    let s = null;
    try { s = await LearnAuth.current(); } catch (_) { return false; }   // 读不到 ≠ 已退出（§8.4.1）
    // 同一条 §8.4.1 的另一半：load() 读失败**不抛**，而是返回 null 并记 loadError —— 上面
    // 那个 catch 挡不住它。不加这道守卫，一次存储瞬断（#335：宿主 App 的 WKWebView 启动
    // 早期 localStorage 可能短暂读不出）会把还登着的人判成「登录已失效」画回登录卡。
    // 只有**确认读到空**（服务端判死已经 store(null)，load 已闩）才回登录卡；读失败 ⇒
    // 维持现状 —— 同步那行的错误文案自己会说话。
    if (!s && LearnAuth.lastLoadError()) return false;
    if (s) return false;
    await show(null);
    say(t('sync_err_signed_out', '登录已失效，请重新登录。'), true);
    return true;
  }

  // §8.8 修订版 — launch and return-to-foreground are ENTRIES, and every entry
  // FORCES a sync (interaction-spec「多设备同步一致性」: 每次进 App 即同步，绕过
  // 节流). Failures stay non-interruptive: the review header's status line carries
  // the state; the loud path stays on the button above. 进复习视图不再额外触发 ——
  // 启动/回前台已覆盖，且 inflight 会去重。
  async function quietSync(extra) {
    if (!currentSession) return;
    const r = await LearnSync.autoSync(Date.now(), Object.assign({ force: true }, extra || {}))
      .catch(() => null);
    if (await reconcileSession()) return;
    if (r) await paintCounts();
  }

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') quietSync();
  });
  // 断网自愈：网络回来立刻补一次进入级同步。
  window.addEventListener('online', () => { quietSync({ online: true }); });

  // BEL-151 设备桥：与 quietSync 同一个「进 App / 回前台」入口 —— 已配对就 heartbeat
  // 一次并把 2–5 分钟的存活 interval 挂上；未登录 / 未配对是安静的 no-op，不在用户
  // 没打开的页上画错误。boot 同时订阅登录态变化（退出 / 换账号 ⇒ 清掉本机 cred）。
  try { deviceBridgeHost.boot(); } catch (_) { /* 设备桥不能挡住 App 启动 */ }

  // ─── Review ───────────────────────────────────────────────────────────────
  // `review.js` runs its own boot on load and owns everything inside #review-view.
  // The app only shows and hides that view — reaching into its internals here would
  // be the start of the second implementation §9 exists to prevent.
  // 未登录首页的复习入口走的是同一条路（2026-09-27，Issue #386）：不在这里抄第二份视图切换，
  // 直接点那个真正的按钮 —— 同 AppSysBanner 的做法（见本文件下方 openReview 的桥）。
  // （未登录复习入口的监听随该入口一起退役，2026-10-01 #532）
  // 屏 2 的主按钮：下载 → 重探 → 前进；失败留在原地并说明原因（#532）。
  if ($('intent-card-read')) $('intent-card-read').addEventListener('click', () => { intentPick = 'read'; paintIntentChrome(); });
  if ($('intent-card-listen')) $('intent-card-listen').addEventListener('click', () => { intentPick = 'listen'; paintIntentChrome(); });
  if ($('intent-go')) $('intent-go').addEventListener('click', () => { onIntentGo(); });
  if ($('packs-go')) $('packs-go').addEventListener('click', () => { onPacksGo(); });
  if ($('packs-retry-reset')) $('packs-retry-reset').addEventListener('click', () => { onPacksRetryReset(); });
  // BEL-269：失败后的备用出口（下载成功/进行中它都被 paintPackChrome 藏起来）。
  if ($('packs-skip')) $('packs-skip').addEventListener('click', () => { onPacksSkip(); });
  packRetry.subscribe(() => {
    if (!packsBusy && (firstRunScreen === 'packs' || packsManage)) {
      try { paintPackChrome(); } catch (_) {}
    }
  });
  try {
    if (typeof NativeSpeech !== 'undefined' && NativeSpeech && typeof NativeSpeech.onNetwork === 'function') {
      NativeSpeech.onNetwork((kind) => { packRetry.resetForNetworkChange(kind); });
    }
  } catch (_) {}
  try {
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('online', () => { packRetry.resetForNetworkChange(); });
    }
  } catch (_) {}
  // BEL-269：首页横幅的回包页入口。与设置页「语言包与朗读 › 管理」走同一个
  // openPackManager —— 只有一份「回包页」实现，两个入口不会画出两套状态。
  if ($('packs-pending-go')) $('packs-pending-go').addEventListener('click', () => { openPackManager(); });
  // BEL-424：国际版 Mac 直装 DMG 首页更新提示条动作与状态订阅。
  MacUpdate.subscribeUpdateState((st) => { paintMacUpdateBanner(st); });
  if ($('mac-update-banner-dl')) {
    $('mac-update-banner-dl').addEventListener('click', () => {
      const st = MacUpdate.getUpdateState();
      const url = (st.manifest && st.manifest.downloadUrl) || MacUpdate.MAC_DOWNLOAD_URL;
      openExternal(url);
    });
  }
  if ($('mac-update-banner-dismiss')) {
    $('mac-update-banner-dismiss').addEventListener('click', () => {
      MacUpdate.dismissCurrentUpdate();
    });
  }
  if ($('packs-cell-wait')) $('packs-cell-wait').addEventListener('click', () => { onCellWait(); });
  if ($('packs-cell-go')) $('packs-cell-go').addEventListener('click', () => { onCellGo(); });
  if ($('packs-manage-back')) $('packs-manage-back').addEventListener('click', () => { closePackManager(); });
  if ($('set-pack-manage')) $('set-pack-manage').addEventListener('click', () => { openPackManager(); });
  // 满员让出确认框（改稿 H 第 3 / 5b 张）：取消 / 让出并补回 / 点背板取消。
  if ($('packs-sheet-cancel')) $('packs-sheet-cancel').addEventListener('click', () => { closeYieldSheet(); });
  if ($('packs-sheet-go')) $('packs-sheet-go').addEventListener('click', () => { yieldAndRestore(); });
  if ($('packs-sheet')) $('packs-sheet').addEventListener('click', (e) => { if (e.target === $('packs-sheet')) closeYieldSheet(); });

  // ─── Top-level view exclusivity (canonical helper in sections.js) ──────────
  $('review').addEventListener('click', () => {
    showOnlySection(document, 'review-view');
    // review.js 自己的 applyI18n 会把每个 [data-i18n] 的 textContent 按扩展的文案
    // 写回去，所以 paintStatic() 那次重绘会被它覆盖。进入复习页时再绘一次 ——
    // 这里是空态真正会被看见的时刻。
    paintAppEmptyState();
    // §8.8 — the app is a long-lived single page and review.js built its deck at
    // bundle load, so material synced since then is invisible until a rebuild.
    // Entering the view IS the rebuild point. `start()` is review.js's own export
    // (same bytes as the extension); this is showing/hiding plus one sanctioned
    // call, not a second implementation.
    if (window.LearnReview) LearnReview.start();
    paintExtBanner(extState);
    say('');
  });

  // ─── 播客模式（§9.5）────────────────────────────────────────────────────
  // Same split as #review-view: the shell owns view switching, AppDriving owns
  // everything inside #app-drive.
  $('app-drive-start').addEventListener('click', () => {
    showOnlySection(document, 'app-drive');
    AppDriving.start();
    paintExtBanner(extState);
    say('');
  });

  $('app-drive-back').addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    try {
      AppDriving.stop();
      showOnlySection(document, 'signed-in');
      // 跟读评分改了语料，出门时的计数不能还是进门时的。
      await paintCounts();
    } catch (err) {
      say(String((err && err.message) || err), true);
    } finally { btn.disabled = false; }
  });

  $('review-back').addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    try {
      // 离开复习面 = 这一轮结束（telemetry-design §3.7 A）。App 是长驻单页，没有 pagehide 可挂。
      try { if (window.LearnReview && LearnReview.leave) LearnReview.leave(); } catch (_) {}
      try { if (typeof LearnTTS !== 'undefined' && LearnTTS.stop) LearnTTS.stop(); } catch (_) {}
      try { if (typeof NativeAudio !== 'undefined' && NativeAudio.sessionStop) NativeAudio.sessionStop(); } catch (_) {}
      // 「从哪来、回哪去」（2026-09-27，Issue #386）：未登录也能进复习了，返回就不能无条件
      // 回到登录态首页 —— 那会把一个从没登录过的人丢进他从没见过的界面。
      const backTarget = currentSession ? 'signed-in' : 'signed-out';
      showOnlySection(document, backTarget);
      // Grades given in there changed the corpus, so the counts on the way out must
      // not be the ones from the way in.
      await paintCounts();
    } catch (err) {
      // 失败要具名: stale counts + silence would read as "nothing happened".
      say(String((err && err.message) || err), true);
    } finally { btn.disabled = false; }
  });

  // ─── Settings ─────────────────────────────────────────────────────────────
  // The review page's own 「设置」 link lands here. Before Stage 4 it called
  // `chrome.runtime.openOptionsPage()`, which the shim throws on — a dead end the
  // user could reach in two taps.

  // `anchorId` 是可选的落点。**落点是那个控件本身，不是页面顶部** ——
  // 「按钮点了、人到了、控件没找到」是 2026-09-02 真机实测过的失败形状
  // （interaction-spec 有这条：任何把人往某个控件送的按钮，落点是那个控件）。
  // 从任意子视图进设置时先暂停听译收音并保留现场；关闭设置后回到原视图（退登则回未登录页）。
  let settingsFrom = 'signed-in';
  async function openSettings(anchorId) {
    const settingsWasHidden = $('app-settings').hidden;
    if (settingsWasHidden) {
      const listenEl = $('app-listen');
      const driveEl = $('app-drive');
      const docsEl = $('app-docs');
      const reviewEl = $('review-view');
      if (listenEl && !listenEl.hidden) {
        settingsFrom = 'app-listen';
        try { if (typeof AppListen !== 'undefined' && AppListen.suspendForSettings) AppListen.suspendForSettings(); } catch (_) {}
      } else if (driveEl && !driveEl.hidden) {
        settingsFrom = 'app-drive';
      } else if (docsEl && !docsEl.hidden) {
        settingsFrom = 'app-docs';
      } else if (reviewEl && !reviewEl.hidden) {
        try { if (window.LearnReview && LearnReview.leave) LearnReview.leave(); } catch (_) {}
        try { if (typeof LearnTTS !== 'undefined' && LearnTTS.stop) LearnTTS.stop(); } catch (_) {}
        try { if (typeof NativeAudio !== 'undefined' && NativeAudio.sessionStop) NativeAudio.sessionStop(); } catch (_) {}
        settingsFrom = currentSession ? 'signed-in' : 'signed-out';
      } else {
        settingsFrom = $('signed-in').hidden && !$('signed-out').hidden ? 'signed-out' : 'signed-in';
      }
    }
    showOnlySection(document, 'app-settings');
    if (!anchorId) { try { window.scrollTo(0, 0); } catch (_) {} }
    // BEL-290：只在 hidden → visible 的那一刻发一条。openSettings 也可能在人已经
    // 在设置页里时被调用（深链 / 卡片按钮）；那种情况不是一次「打开设置」。
    if (settingsWasHidden) {
      try {
        if (typeof MTTelemetry !== 'undefined') {
          MTTelemetry.track('settings_open', { surface: settingsSurfaceFor(anchorId) });
        }
      } catch (_) {}
    }
    // 旧 AppSettings.paint(session, say) 的时序位：现在走通知制 —— 视图订阅
    // onSettingsShown，这里等所有订阅者的重画 promise 收齐（「paint 之后再滚」不变）。
    await settingsModel.notifySettingsShown(currentSession);
    paintExtRestore();
    say('');
    if (!anchorId) return;
    // BEL-353：额度态下 #quick-setup-card 按 BEL-233 r3 条件渲染未挂载；落点指向它时先切入 keyMode 使其挂载再定位。
    if (anchorId === 'quick-setup-card' && !$(anchorId)) {
      await settingsModel.requestDetail(false, { keyMode: true });
    }
    // 宽屏默认落于 sec-language 时 #grant-card 尚未挂载；先切到 sec-engines 挂出后再定位。
    if (anchorId === 'grant-card' && !$(anchorId)) {
      await settingsModel.requestDetail(false, { pageOnly: 'sec-engines' });
    }
    const el = $(anchorId) || (anchorId === 'grant-card' ? $('sec-engines') : null);
    if (!el) return;
    // 落点在「引擎与密钥」的某一档里 ⇒ 先切到那一档（2026-09-17 设置页信息架构：档位只管第一节，
    // 但那一节里的东西在另一档下是 hidden 的，滚过去只会落到一片看不见的东西上）。
    if (el.closest('.adv-only')) await settingsModel.requestDetail(true);
    else if (el.closest('.quick-only')) await settingsModel.requestDetail(false);
    // paint 之后再滚：paint 会增删 .adv-only 的 hidden，滚在它之前会落到旧布局上。
    try { el.scrollIntoView({ block: 'center' }); } catch (_) { el.scrollIntoView(); }
    const flashEl = el.closest('.settings-quota-card') || el;
    flashEl.classList.add('anchor-flash');
    setTimeout(() => flashEl.classList.remove('anchor-flash'), 2400);
  }

  // 2026-09-17：实时转写固定为设备内置，转写注册表里不再有 `device` 条目（learning-design §9.4 修订）。
  // 老装机若存着 sttEngine:'device'，四元组清空 —— 它在文件槽（说题）从未工作过，清掉不是丢配置，
  // 而是让说题回到「未配置」这个诚实的哨兵态。幂等：只在命中时写一次，之后再也命不中。
  async function migrateSttDevice() {
    try {
      const s = await new Promise((r) => chrome.storage.local.get(['sttEngine'], (v) => r(v || {})));
      if (s.sttEngine !== 'device') return;
      await new Promise((r) => chrome.storage.local.set({ sttEngine: '', sttApiKey: '', sttBaseUrl: '', sttModel: '' }, r));
    } catch (_) {}
  }

  async function closeSettings() {
    // B-02: stop any in-flight Settings TTS preview immediately when closing Settings.
    try { if (typeof LearnTTS !== 'undefined' && LearnTTS.stop) LearnTTS.stop(); } catch (_) {}
    $('app-settings').hidden = true;
    // 回执与「从哪来」那一行都只属于这一次配置，离开就收掉 —— 留着的话，
    // 下一次进设置页会看到一段与此刻无关的「可以用了」。
    try { if (typeof AppSetupDone !== 'undefined') AppSetupDone.hide(); } catch (_) {}
    if ($('setup-from')) $('setup-from').hidden = true;
    let backTarget = settingsFrom || 'signed-in';
    if (!currentSession && backTarget !== 'signed-out') {
      try { if (typeof AppListen !== 'undefined' && AppListen.abortOnSignOut) AppListen.abortOnSignOut(); } catch (_) {}
      backTarget = 'signed-out';
    }
    showOnlySection(document, backTarget);
    try { window.scrollTo(0, 0); } catch (_) {}
    if (backTarget === 'app-listen') {
      try { if (typeof AppListen !== 'undefined' && AppListen.resumeFromSettings) await AppListen.resumeFromSettings(); } catch (_) {}
      paintEngineStatus().catch(() => {});
    } else if (backTarget === 'signed-in' || backTarget === 'signed-out') {
      await paintCounts();
      // 在设置里配好引擎（或改回额度）再回首页时，状态行也该跟着变 —— 它只在
      // paintStatic / 语言切换时画，不补这一句就会停在进设置前的样子（同一类漏重画）。
      paintEngineStatus().catch(() => {});
    }
    say('');
  }

  // ── 设置 · ② 功能 ·「Safari 扩展」：误点了「我已打开」能把首页横幅找回来 ─────────────
  //
  // 画布 YEDD4VmT9Pv2htUpoWZ9ZB 第 2 页板 ⑤，用户 2026-09-22 点头（放「② 功能」、就地说「已恢复」）。
  // 数据说延时提醒触达不到（18 台点过「我已打开」且没卡的里，隔天回来 0 台），所以不做「7 天后自动回来」，
  // 只给一个手动入口。只在横幅确实被「我已打开」收起过时出现 —— 对没点过的人那是一个什么都不会发生的按钮。
  // 不加读数：横幅回来后照常发 ext_banner{shown}。回首页时横幅由 closeSettings → paintCounts → paintExtBanner
  // 重画（那条路本来就在），这里只负责把内存与存储里的标记一起清掉。
  function paintExtRestore() {
    const g = $('g-extbanner'); if (!g) return;
    g.hidden = !extBannerDone;
    $('extb-title').textContent = t('extb_title', 'Safari 扩展');
    // {done} 由横幅按钮自己的文案填 —— 不在 12 份译文里各抄一遍：第一版抄了，4 门语言与按钮上的字对不上。
    $('extb-note').textContent = t('extb_note', '你之前点过「{done}」，首页那张提示已经收起。如果其实还没打开，从这里把它找回来。')
      .replace('{done}', t('app_ext_done', '我已打开'));
    $('extb-restore').textContent = t('extb_restore', '在首页重新显示「打开扩展」提示');
    $('extb-note').hidden = false; $('extb-restore').hidden = false; $('extb-done').hidden = true;
  }
  $('extb-restore').addEventListener('click', async () => {
    extBannerDone = false;
    extBannerShownDay = '';     // 也清当天已显示的计数：回首页立刻看得到，不用等到明天
    try { await new Promise((r) => chrome.storage.local.remove([EXT_DONE, 'tm:extBannerDay'], r)); } catch (_) {}
    $('extb-note').hidden = true; $('extb-restore').hidden = true;
    const done = $('extb-done');
    done.textContent = t('extb_done', '已恢复 —— 回到首页就能看到那张提示。');
    done.hidden = false;
  });

  $('ext-banner-act').addEventListener('click', openSafariPrefs);
  // 一次动作即视为问过（2026-09-28，Issue #384 重定）：点过主按钮后就不再出现「还没打开」横幅。
  // iOS 上 App 判不了扩展开没开，反复说「还没打开」只会打扰已经照做的人；要再确认走设置页的复位键。
  // 扩展引导行（2026-10-02 真机修订 J18/J19）：点行展开/收起二级面板（动作 + 三步）。
  // 首屏只看得到这一行；步骤不再占首屏。收起由行自己与 paintExtBanner（隐藏整段时）驱动。
  // 取元素写在函数里（不在模块初始化期绑 const）：paintExtBanner 会在别处提前调到
  // collapseExtPanel，懒查避免任何初始化顺序问题。
  function collapseExtPanel() {
    const panel = $('ext-banner-panel');
    if (!panel || panel.hidden) return;
    panel.hidden = true;
    const row = $('ext-banner-row');
    if (row) row.setAttribute('aria-expanded', 'false');
  }
  $('ext-banner-row').addEventListener('click', () => {
    const panel = $('ext-banner-panel');
    panel.hidden = !panel.hidden;
    $('ext-banner-row').setAttribute('aria-expanded', panel.hidden ? 'false' : 'true');
  });
  $('ext-banner-setup').addEventListener('click', () => {
    extBannerTrack('setup');
    extBannerDone = true;
    try { chrome.storage.local.set({ [EXT_DONE]: Date.now() }, () => {}); } catch (_) {}
    openExternal(withUtm(setupPageUrl(), 'ext_banner_setup'));
    paintExtBanner(extState);
  });
  // 网页翻译配置引导（2026-10-02 #547）：从引导首屏搬到设置页 —— 这里开外链同样走原生桥。
  if ($('webext-setup')) $('webext-setup').addEventListener('click', () => openExternal(withUtm(setupPageUrl(), 'webext_setup')));
  $('ext-banner-done').addEventListener('click', () => {
    extBannerDone = true;
    extBannerTrack('done');
    try { chrome.storage.local.set({ [EXT_DONE]: Date.now() }, () => {}); } catch (_) {}
    paintExtBanner(extState);
  });
  $('ob-setup').addEventListener('click', () => {
    openExternal(withUtm(setupPageUrl(), 'ob_setup'));
    // 这一屏没有「继续」，所以这个按钮同时是前进键 —— 否则点了它的人（也就是照做
    // 的人）会被卡在这一屏，后面三屏只能靠「以后再设置」整个跳过。
    // ext 现在是**最后一屏**（2026-09-22 重排），所以这个按钮兼作收尾键；
    // 它以前排在中间，那时它兼作前进键。两种情形都不能把照做的人卡在原地。
    if (OB[obAt] !== 'ext') return;
    if (obAt < OB.length - 1) { obAt += 1; obPaint(); } else obFinish();
  });
  // ── 顶栏账号键（2026-10-02 真机修订 J04）──────────────────────────────────
  // 点键开合菜单；点菜单外或按 Esc 收起；进设置/退出前先收起（动作自己会切视图）。
  // closeAcctMenu 用函数声明（会被提升），登录处理器在文件更靠前也要调它。
  const acctMenu = $('acct-menu');
  const acctBtn = $('acct');
  function closeAcctMenu() {
    if (!acctMenu || acctMenu.hidden) return;
    acctMenu.hidden = true;
    acctBtn.setAttribute('aria-expanded', 'false');
  }
  acctBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    acctMenu.hidden = !acctMenu.hidden;
    acctBtn.setAttribute('aria-expanded', acctMenu.hidden ? 'false' : 'true');
  });
  document.addEventListener('click', (e) => {
    if (!acctMenu.hidden && e.target !== acctBtn && !acctBtn.contains(e.target) && !acctMenu.contains(e.target)) {
      closeAcctMenu();
    }
  });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    closeAcctMenu();
    // BEL-212：冒泡扩关设置。#agent-confirm 不 stopPropagation，必须先看见再 return。
    // LearnDialog 已 capture+stop；.ld-mask 是腰带。不改 dialog.jsx / agent-face.js。
    if (document.getElementById('agent-confirm')) return;
    if (document.querySelector('.ld-mask')) return;
    const settings = $('app-settings');
    if (settings && !settings.hidden) closeSettings();
  });
  $('gear').addEventListener('click', () => { closeAcctMenu(); openSettings(); });
  // gear2 的监听随该入口一并退役（#532）。注意这一行以前是**无条件**注册的：元素不在 DOM 里
  // 时会抛，且发生在初始化期（`$('ob-resume-go')` 之后第二处）。
  $('settings-back').addEventListener('click', closeSettings);
  // BEL-217：宽窗内容区左上角的第二个出口。**只绑这一处** —— 新按钮不挂 React onClick，
  // 否则一次点击会走两条 handler。窄窗节点仍在（CSS display:none），绑定照样安全。
  $('settings-page-back').addEventListener('click', closeSettings);
  // 播客入口下面「没配语音 → 设置」的出口。driving.js 只管显隐与文案，点击归这里
  // （它才拥有 openSettings）—— 而这条线以前没接，按钮是死的，恰恰在「还没配语音」
  // 这个最需要出路的场景里（2026-09-06）。落点是语音引擎那个控件，不是页面顶部。
  $('app-drive-need-tts-go').addEventListener('click', () => openSettings('tts-engine'));
  // 2026-09-17 之前：对话 · 实时字幕入口灰掉时有一条「去设置里选择 →」通向转写引擎那一档。
  // 实时转写固定为设备内置后，灰掉只可能是系统太旧或语言不支持 —— 设置里没有能解决它的东西，
  // 那几个按钮由 app/listen.js 常藏；asr_entry{no_live} 改在入口刷出灰态时记（listen.js refreshEntry）。
  // Both of review.html's settings links, captured so review.js's own handler (which
  // throws through the shim) never runs. Capture phase, because review.js attached
  // first and `preventDefault` alone would not stop a listener already registered.
  // 'empty-settings' 不在列内：它在 App 里已被 paintAppEmptyState 换成纯文本，
  // 而它原本指向的 App 设置没有采集开关。
  for (const id of ['open-settings']) {
    const el = $(id);
    if (el) {
      el.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        openSettings();
      }, true);
    }
  }

  // ─── Boot ─────────────────────────────────────────────────────────────────

  (async () => {
    // Keep the loading line up for a real frame before any screen is revealed.
    // The nested frame callback is also what tells the native curtain it can
    // leave; the curtain itself was already the window's first content.
    await waitBootPrepFrame();
    paintStatic();
    // BEL-225：冷启一条 app_open，**必须在任何登录墙判定之前**。这里在
    // `LearnAuth.currentStable()` / `show()` 之前启动；appOpen 自己读会话只用来填
    // auth_state（signed_in / signed_out / unknown），读不到人也不影响它发出。
    // main.jsx 也会调一次（quick 面板不跑 bootShell），模块内单飞 ⇒ 一次冷启只有一条。
    try { TelemetrySession.appOpen(); } catch (_) {}
    // 上面那一遍是按**系统**语言画的（存储还没读回来）。补这一次重画，否则首页
    // 永远不跟随「界面语言」—— 而设置页会跟随（它经 review.js 调过 setUiLang），
    // 于是同一个 App 里一半英文一半中文。非中文用户的第一屏就是这块。
    // （PR9：从 PageI18n 翻到 PageText —— React 视图靠 setUiLang 的通知重画，
    // paintStatic 这一遍命令式重涂照旧。）
    PageText.applyStoredUiLang(paintStatic);
    // 改语言当场生效的那一半。设置页是写入方，它只重画自己那一节（settings.js 的
    // paintStatic），而首页这一层的文字是这里画的 —— 走 onChanged 总线接，不在
    // 设置页里手写第二处显式重绘（2026-09-06 裁定）。setUiLang 的通知会把已迁的
    // React 视图整树重画；main.jsx 顶部的 PageI18n 耦合段已随 PR9 退役。
    try {
      chrome.storage.onChanged.addListener((ch) => {
        if (!ch || !ch.uiLang) return;
        PageText.setUiLang(ch.uiLang.newValue || 'auto');
        paintStatic();
      });
    } catch (_) {}

    // BEL-266：owner 纠正必须在**后端开关之前**。后台关闭的构建会从下面直接
    // return（同步未启用），但「老安装上 BYOK key 带着 grant* owner」与同步无关：
    // 不纠正，第一条翻译/朗读请求就会被 key_owner_mismatch 拦在自家配置外。
    // 与 ensureDefaults 共用同一份 ownerCorrectionPatch + ownerFix257 标记，重复
    // 调用是 no-op。
    try { await settingsModel.correctKeyOwners(); } catch (_) {}

    // The app must honour the SAME shipping switch as the extension. `MT_BACKEND
    // .enabled === false` promises there is "no path to an account or to our server"
    // — and an app whose entire job is signing in and pulling is exactly such a path.
    // Gating only the extension's settings page would have left that promise true in
    // the place anyone checks and false in the place it mattered.
    if (!Registry.backend() || !Registry.backend().enabled) {
      hideAllSections(document);
      say(t('app_sync_disabled', '同步尚未在这个版本中启用。浏览器扩展的采集与复习不受影响，全部存在本机。'));
      return;
    }

    // Before ensureDefaults / any paint: those read the corpus, and reading the
    // wrong one for a few hundred milliseconds is how a stale count gets shown and
    // believed.
    try { await LearnAuth.bindCorpus(); } catch (_) {}

    await settingsModel.ensureDefaults();
    await migrateSttDevice();
    AppDriving.wire();
    // P1-2：listen 的「从哪来」只认这个显式 getter；启动恢复时 currentSession
    // 已由 show()/LearnAuth 落定，杀进程重开也能回到正确的首页。
    AppListen.wire({ openSettings, session: () => currentSession });
    // BEL-342：回执 CTA 只走现网两张入口（listenModel.open / open('subtitle')），不自动开麦。
    try {
      GrantFirstValue.bind({
        openListen: () => { try { AppListen.open(); } catch (_) {} },
        openLiveCaption: () => { try { AppListen.open('subtitle'); } catch (_) {} },
      });
    } catch (_) {}
    AppDocs.wire({ openSettings });
    // 快速翻译（§9.9）：macOS 才有原生半边；别的壳上 quick-probe 没人回，这一行就是空操作。
    // 确认框用页内的 LearnDialog —— App 里 window.confirm 恒为 false。
    // 引擎配置镜像给系统翻译扩展（§9.9）。iOS 才有原生半边；别的壳上 available() 是
    // false，这一行就是空操作 —— 与 AppQuickHost 的 quick-probe 同一条纪律。
    try { if (typeof AppVault !== 'undefined') AppVault.start(); } catch (_) {}
    try {
      if (typeof AppQuickHost !== 'undefined') {
        AppQuickHost.start({ openSettings, confirm: (m, o) => (typeof LearnDialog !== 'undefined' ? LearnDialog.confirm(m, o) : Promise.resolve(true)) });
      }
    } catch (_) {}
    settingsModel.bind({
      say,
      session: () => currentSession,
      // 免费额度那张卡要的两样。开外链必须走原生桥（WKWebView 里 window.open 是哑的），
      // 判断只放在这一处 —— 设置页自己 postMessage 的话，宿主判断就成了两份。
      openExternal,
      onSignIn: () => { show(null); },
      onSignOut: async (opts) => {
        if (await confirmAndSignOut(opts)) await show(null);
      },
    });

    // ── 跨面交接（learning-design §8.4.1.1）────────────────────────────────
    //
    // 扩展那边打开 belliedmonkey://review?uid=<userId> 把人送过来。跨过来的只有一个
    // **不透明 userId** —— 不是会话（那里面有 token），也不是邮箱。它只回答一个问题：
    // 两边是不是同一个人。
    //
    // 在这之前，两边登了不同账号时**没有任何一侧发现得了**：App 拉到 0 行，然后说
    // 「先在浏览器里采集一些」，反过来指责一个已经采集了一周的人。
    //
    // Swift 侧（app/native/open-url-bridge.swift）两头都兜：页面没就绪时它写
    // window.__mtDeepLinkPending，就绪之后调 window.__mtDeepLink。pending 的回放
    // 与早到调用的补发都在桥里（native-bridge.js）—— 这里只订阅 deeplink 事件。
    // （PR6a 迁移时把旧 app.js 的 pending 回放半边弄丢了，PR9 随桥收编补回。）
    try { if (typeof AppSetupDone !== 'undefined') AppSetupDone.wire({ close: () => closeSettings() }); } catch (_) {}
    try { if (typeof AppSysBanner !== 'undefined') AppSysBanner.wire({ openReview: () => { const r = $('review'); if (r) r.click(); } }); } catch (_) {}

    const agentGrants = { device: {}, assistants: {} };

    function agentHost() {
      const scheme = flavorNow() === 'china' ? 'belliedmonkeycn' : 'belliedmonkey';
      return {
        scheme,
        hostConnected: true,
        grants: agentGrants,
        // BEL-151：入站 open_setup 的短命 bootstrap 也走同一条 Bearer 路径。
        // 它是 lazy 的 —— 这里只交出客户端门面，真正取 token / 发请求发生在 allow 之后。
        deviceBridge: deviceBridgeHost.agentBridge(),
        persistGrants(next) {
          agentGrants.device = (next && next.device) || {};
          agentGrants.assistants = (next && next.assistants) || {};
        },
        readiness() {
          return readPacksDone().then((packs) => new Promise((resolve) => {
            const finish = (v, measured) => {
              v = v || {};
              let byok = false;
              let grant = false;
              if (measured) try {
                const entry = (typeof EngineState !== 'undefined' && EngineState.resolve)
                  ? EngineState.resolve(v.provider) : null;
                const key = String(v.apiKey || '').trim();
                const baseUrl = String(v.apiBaseUrl || '').trim();
                const chatIsGrant = typeof LearnGrant !== 'undefined' && LearnGrant.activeIn
                  ? LearnGrant.activeIn(v, 'chat') : false;
                byok = !!(entry && (key || baseUrl) && !chatIsGrant);
                grant = typeof LearnGrant !== 'undefined' && LearnGrant.enabled && LearnGrant.active
                  ? !!(LearnGrant.enabled() && LearnGrant.active(v)) : false;
              } catch (_) { byok = false; grant = false; }
              const base = {
                login: !!(currentSession && currentSession.userId),
                // 跳过的用户 done=true，但包并没有齐 —— 对宿主必须报 false，不能
                // 用「包屏不再拦」冒充「包已就绪」。
                packs: !!packs && !packsSkippedMem,
                // Host key is read by the stdio process. Here, own key beats grant.
                // Unmeasured storage stays null so a read failure is not "no key".
                byok: measured ? byok : false,
                grant: measured ? grant : false,
                engine: measured ? (byok || grant) : null,
                os: null,
                ext: null,
                mic: null,
                studyCapture: null,
                network: (typeof navigator !== 'undefined' && navigator.onLine === false) ? false : true,
              };
              if (v.learnEnabled === true) base.studyCapture = true;
              else if (v.learnEnabled === false) base.studyCapture = false;
              resolve(base);
            };
            try {
              chrome.storage.local.get(
                ['learnEnabled', 'apiKey', 'apiBaseUrl', 'provider', 'grantTail'],
                (stored) => finish(stored, true));
            } catch (_) { finish({}, false); }
          }));
        },
        ports: {
          openSetup(req) { return runAgentSetup(req && req.step); },
          enterSubtitle() {
            // 字幕独立表面。open('subtitle') 停在准备态，不调用 start()，不开麦。
            if (typeof AppListen !== 'undefined' && typeof AppListen.open === 'function') {
              AppListen.open('subtitle');
              return { ok: true };
            }
            return { ok: false, code: 'need_app' };
          },
        },
      };
    }

    function runAgentSetup(step) {
      $('onboard').hidden = true;
      // engine is the user's own key. Login is a different step and is not the
      // grant-or-key card. network_unavailable never calls this with a step.
      if (step === 'engine') return openSettings('sec-engines').then(() => ({ ok: true }));
      if (step === 'packs') return openSettings('set-pack-manage').then(() => ({ ok: true }));
      if (step === 'login') {
        if (!(currentSession && currentSession.userId)) {
          showOnlySection(document, 'signed-out');
          openEmailForms();
          return { ok: true };
        }
        return openSettings('sec-account').then(() => ({ ok: true }));
      }
      if (step === 'install_ext') {
        openExternal(withUtm(setupPageUrl(), 'install_ext'));
        return { ok: true };
      }
      if (step === 'mic' || step === 'install_app' || !step) {
        if (step === 'install_app') return { ok: true };
        return openSettings().then(() => ({ ok: true }));
      }
      return { ok: false, code: 'bad_request' };
    }

    function parseDeepLink(raw) {
      try {
        const u = new URL(String(raw || ''));
        if (!/^belliedmonkey(cn)?:$/.test(u.protocol)) return null;
        // Agent 链接在这里截走。listen / review / setup 不是 agent，
        // parseAgentDeepLink 返回 null，hostname 解析保持原样。
        const agent = parseAgentDeepLink(String(raw || ''));
        if (agent) return { action: 'agent', from: '', hasUid: false, uid: null, href: String(raw || '') };
        // `has` 与「空串」必须分开：不带 uid 是「扩展没登录」，带空串是
        // 「登录了但 id 读不出来」—— 两者要给的话不一样。
        const has = u.searchParams.has('uid');
        return { action: (u.hostname || u.pathname.replace(/^\/+/, '')) || 'review',
          // `from` 说的是「谁把我推过来的」。此前它被整个丢弃，于是弹层那句
          // 「配好后回到刚才的 App 再点一次翻译」（interaction-spec :980）无从落地。
          from: String(u.searchParams.get('from') || ''),
          hasUid: has, uid: has ? String(u.searchParams.get('uid') || '') : null };
      } catch (_) { return null; }
    }
    NativeBridge.onNative('deeplink', (raw) => {
      // MCP OAuth 回调（BEL-151 / BEL-188 P0）有自己的收件人。它必须在
      // parseDeepLink 之前截走：`belliedmonkey://oauth/mcp/callback` 的 host 是
      // `oauth`，落进下面那三支会被当成一次「复习/登录」深链，code 被丢掉。
      // 只有真正交换成功 + device register 成功，设置页才会变成「已连接此设备」。
      //
      // BEL-197：Google 的 `scheme://auth?code=…` 排在 MCP 之后、parseDeepLink 之前。
      // 没有这一截，host=`auth` 会变成 action=auth，code 被丢进账号三支，登录钮
      // 永远停在 setLoginBusy(true) —— 11-04 同类死锁，只是 host 从 oauth 换成 auth。
      const route = routeDeepLink(raw, {
        // Keep these two call shapes verbatim: the BEL-188 regression test greps
        // for them to prove OAuth still precedes parseDeepLink.
        isOAuthCallback: (raw) => deviceBridgeHost.isOAuthCallback(raw),
        handleOAuthCallback: (raw) => deviceBridgeHost.handleOAuthCallback(raw),
        finishProviderAuth: (r) => googleFlow.finish(r),
      });
      if (route !== 'deeplink') return;
      const d = parseDeepLink(raw); if (d) applyDeepLink(d);
    });

    // 「从哪来」的那一行。只有真的被推过来时才出现 —— 自己走进设置页的人不需要它。
    // 配好之后它不必自己变：回执块就在同一屏上，那才是「你可以回去了」的载体。
    function paintSetupFrom(src) {
      const el = $('setup-from');
      if (!el) return;
      if (src !== 'systrans') { el.hidden = true; return; }
      el.textContent = t('setup_from_systrans',
        '从系统翻译过来的：配好之后，回到刚才的 App 再点一次「翻译」。');
      el.hidden = false;
    }

    // 三支，每一支都必须说得出**事实**，不猜。
    async function applyDeepLink(d) {
      // Agent /agent/v1/ 先于 listen / setup / review。不落进账号三支，也不点听译入口。
      if (d && d.action === 'agent') {
        try { await presentAgentDeepLink(d.href, agentHost()); }
        catch (_) { /* 确认面自己收口；不要掉进下面的复习链 */ }
        return;
      }
      // ⓪ action='listen'（2026-09-16）：扩展那边遇到转不了的媒体，把人送到实时字幕。
      //
      // **排在账号三支之前，因为它与账号无关** —— 实时字幕/听译不是学习层功能，
      // 不需要登录。落进下面那三支的话，一个没登录的人会被要求先登录才能听字幕，
      // 而登录对这件事毫无作用。
      //
      // 走按钮自己的处理器，不在这里抄一份视图切换 —— 同下面 $('review').click()
      // 那条注释的理由：那一段还带着入口门控与模式绘制，抄漏一件的表现是
      // 「进了页面但开不了」。入口灰着（没有实时引擎等）时 click 不触发，人看到的
      // 是首页上那条具名的灰态原因 + 去设置的链接，那已经是有意义的状态。
      // ①' action='setup'（2026-09-20，§9.9）：系统翻译的弹层在未配置时把人送过来。
      //
      // 与 'listen' 同理排在账号三支之前 —— 配引擎与登不登录无关，落进下面那三支会让
      // 一个没登录的人被要求先登录才能填 key，而登录对这件事毫无作用。
      // 送到「引擎与密钥」那一节，不是设置页顶部：人是带着「这里不能用」这个问题来的。
      if (d.action === 'setup') {
        $('onboard').hidden = true;
        // 人是带着「那边不能用」这个问题来的：先记下从哪来（决定配好之后说什么），
        // 再在「引擎与密钥」顶上说清楚他为什么在这儿。
        const src = d.from === 'system-translate' ? 'systrans' : 'settings';
        try { if (typeof AppSetupDone !== 'undefined') AppSetupDone.mark(src); } catch (_) {}
        try { openSettings('sec-engines'); } catch (_) { openSettings(); }
        paintSetupFrom(src);
        return;
      }
      if (d.action === 'listen') {
        $('onboard').hidden = true;
        // 入口有登录/未登录两个变体（`app-subs-entry` 与 `…entry2`，见 listen.js 的
        // ENTRY_SUFFIXES）。点**可见且没被禁用**的那一个：hidden 元素的 click() 照样
        // 触发处理器，点错会让视图从一个本不该在场的来处切走；disabled 则不触发，
        // 那正是我们要的 —— 没有实时引擎时人停在首页，看到那条具名的灰态原因。
        try {
          const btn = ['app-subs-entry', 'app-subs-entry2']
            .map((id) => $(id)).find((b) => b && !b.hidden && !b.disabled);
          if (btn) btn.click();
        } catch (_) {}
        return;
      }
      const mine = (currentSession && currentSession.userId) || '';
      // ① App 未登录。扩展那边登没登录，决定这句话怎么说。
      if (!mine) {
        $('onboard').hidden = true;
        showOnlySection(document, 'signed-out');
        openEmailForms();
        say(d.hasUid && d.uid
          // 不给邮箱：跨过来的是不透明 id，我们**不知道**那是哪个邮箱，
          // 说「用 xxx 登录」就是编造。如实说「用扩展里那个账号」。
          ? t('app_dl_signin', '浏览器扩展那边已经登录了。在这里用同一个账号登录，卡片才会同步过来。')
          : t('app_dl_signin_none', '先在浏览器扩展里登录，再回到这里用同一个账号登录 —— 卡片是那边采集的。'), true);
        return;
      }
      // ② 同一个人 ⇒ 直接进复习，并强制同步一次（这一刻正是「进入」）。
      if (!d.hasUid || !d.uid || d.uid === mine) {
        $('onboard').hidden = true;
        quietSync();
        // 走那个按钮自己的处理器，而不是在这里抄一份视图切换 —— 那一段还带着
        // paintAppEmptyState / LearnReview.start / paintExtBanner 三件事，抄漏一件
        // 的表现是「进了复习页但卡是旧的」。
        try { $('review').click(); } catch (_) {}
        return;
      }
      // ③ 两边不是同一个人。**拦下来，不自动切换** —— §8.4.3 的归属闸说过，
      //    账号切换会把一份语料推进另一个账号的云端。给事实和两个动作，让人自己选。
      $('onboard').hidden = true;
      $('dl-mismatch-body').textContent = t('app_dl_mismatch_body',
        '浏览器扩展登录的是另一个账号，这台 App 登录的是 {email}。卡片属于账号，所以两边不是同一个账号时，这边看不到那边采集的东西。')
        .replace('{email}', LearnAuth.displayName(currentSession));
      $('dl-mismatch').hidden = false;
    }

    // 「退出，换成扩展那个账号」：只做退出，**不替他登录** —— 我们手上只有一个
    // 不透明 id，不知道那是哪个邮箱，也不该替他决定。退出之后表单展开，他自己填。
    $('dl-mismatch-switch').addEventListener('click', async () => {
      $('dl-mismatch').hidden = true;
      try { await LearnAuth.signOut(); } catch (_) {}
      await show(null);
      openEmailForms();
      say(t('app_dl_signin', '浏览器扩展那边已经登录了。在这里用同一个账号登录，卡片才会同步过来。'), true);
    });
    $('dl-mismatch-keep').addEventListener('click', () => { $('dl-mismatch').hidden = true; });

    try {
      const session = await LearnAuth.currentStable();
      // 横幅的 UI 状态键预读进内存（paintExtBanner 是同步的）。读失败按「没点过」。
      try {
        const o = await new Promise((r) => chrome.storage.local.get([EXT_DONE, 'tm:extBannerDay', 'onboardIntent'], r));
        extBannerDone = !!(o && o[EXT_DONE]);
        extBannerShownDay = (o && o['tm:extBannerDay']) || '';
        onboardIntent = (o && o.onboardIntent) || '';
      } catch (_) {}
      // 首次运行且未登录 ⇒ 走引导。已登录的人显然已经过了这一关，别再挡他。
      // 首屏三段式（#532）：全新安装的第一屏是**屏 1（登录）**，不再是引导 ——
      // 引导要等「登录 + 两个设备包就绪」之后（`firstrun.step()` 说 'onboarding' 才进）。
      // 这里只做预读；显隐交给下面的 show() → paintFirstRun()。
      const obState = await new Promise((r) => chrome.storage.local.get([OB_SEEN, OB_RESUME], r)).catch(() => null);
      const seen = !obState || !!obState[OB_SEEN];
      obResume = (!seen && obState && obState[OB_RESUME] && typeof obState[OB_RESUME] === 'object') ? obState[OB_RESUME] : null;
      void seen;
      await show(session);
      if (obResume) await paintObResume(session);
      extBannerPrimed = true;
      paintExtBanner(extState);   // 预读与继续设置卡都定了：这一次画才算用户看到的
      // Storage-read failure ≠ signed out (§8.4.1): the sign-in form still works
      // as the recovery path, but the status line must name the real problem.
      if (!session && LearnAuth.lastLoadError()) {
        say(t('sync_status_storage_error', '读不到登录状态（存储读取失败），稍后自动重试 —— 这不代表已退出登录。'), true);
      }
      // Fire-and-forget: launch is a heartbeat (§8.8), and the sign-in screen or
      // counts must never wait on the network for a run the user didn't ask for.
      quietSync();
      // BEL-424：仅国际版 Mac 直装 DMG 启动静默检查（24h 节流，可在设置关闭）；
      // MAS / iOS / 中国版在 runStartupCheck 内直接短路，零请求。
      MacUpdate.runStartupCheck({
        directDist: isDirectMacDist(),
        flavor: Registry.flavor(),
        currentVersion: Registry.version(),
      });
    } catch (err) {
      // A corrupt session must not leave a blank window with no way forward.
      extBannerPrimed = true;
      // **网络抖一下 ≠ 没登录**（2026-10-07 真机批 28）：这条兜底以前一律 `show(null)` + 红字，
      // 表现成「刚进首启语音包页、什么都没点，页尾就挂『连不上服务器，检查网络后重试。』」。
      // 带 `code: network/offline`（或消息像网络错）的失败不当登出：留在原屏、什么都不说。
      const netErr = !!(err && (err.code === 'network' || err.code === 'offline'
        || /network|fetch|load failed|timed out/i.test(String((err && err.message) || err || ''))));
      if (netErr) {
        try { await paintFirstRun(currentSession); } catch (_) {}
      } else {
        await show(null);
        say(humanError(err), true);
      }
    }
  })();
}
