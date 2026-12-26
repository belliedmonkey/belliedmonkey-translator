// shared/grant.js — 免费额度（docs/learning-design.md §8.10）的**纯逻辑层**（PR7b 起）。
//
// ── 它是什么 ────────────────────────────────────────────────────────────
//
// 每个**已登录**用户一份封顶 0.2 美元的额度。用户拿到的是一枚**令牌**（`bmg_…`），
// 不是提供方的 key —— 提供方的 key 只在边缘函数 `bt-relay` 的环境变量里，永不离开
// 服务器。请求经我们的中继转发并计量。用户 2026-09-08 的原话：「额度不走自带 key，
// 额度走我们服务端。我没有违反免费承诺。」
//
// ── 与 quick-setup.js 同一条纪律：**只算 patch，宿主写** ──────────────────
//
// 这个模块一个 `storage.set` 都不做。它算出「该写哪些键」，由调用它的那一页
// （扩展设置页 / App 设置页）连同它自己的其它字段一起保存。理由与一键配置相同：
// 两个宿主的保存路径不一样（`saveAll()` vs App 的分片保存），在这里写会绕过宿主
// 的一致性检查，且下一次任何字段变更就会把它清掉，静默且必然。
//
// ── 三个键，以及为什么内容脚本只看得到其中一个 ──────────────────────────
//
//   grant        领取记录（hash / userId / 时间 / 上限）—— **只在扩展页与 App 页**
//   grantTail    令牌尾八位 —— 内容脚本读它判「现在用的是不是额度」
//   grantBalance 余额缓存（10 分钟）—— 免得每次画卡都打一次网络
//
// 内容脚本拿到的只有 `grantTail`：八位数字字母，不含身份、不能用来请求任何东西。
// 完整记录留在扩展页（同 `learnUserId` 的先例）。
//
// PR7b：原 extension/learn/grant.js 收编为 ESM。渲染半边（render + 卡样式）在
// src/shared/grant-view.jsx；本文件跑得进 vm 纯逻辑套件。window.MT_GRANT /
// MT_BACKEND 的读口收进 lib/registry.js（src-boundaries 门禁）；LearnAuth 与
// MTTelemetry 保持裸全局 typeof 守卫（engine-test 的先例 —— 两宿主各自的
// 认证/遥测面由页面脚本提供，组件不认识它们）。

import Registry from '../lib/registry.js';
import { plan as qsPlan } from './quick-setup.js';

export const CACHE_MS = 10 * 60 * 1000;
export const LOW_USD = 0.02;                 // 「余额低」的线，只在设置页与弹窗提示（裁定 D5）

// 构建期发射的那份规格。中国版恒为 null —— 不是「关着」而是「不存在」。
export function spec() {
  return Registry.grant() || null;
}
export function enabled() { return !!spec(); }

export const tail = (v) => {
  const x = String(v == null ? '' : v).trim();
  return x ? x.slice(-8) : '';
};

// ── 领取 ───────────────────────────────────────────────────────────────
//
// 幂等：服务端以 user_id 为主键，第二次回传**同一枚**令牌（裁定 D1）。所以「领取」
// 与「读余额」是同一个调用 —— 不需要第二个端点，也就没有第二处会漂的判据。
//
// 头的写法照 sync.js:28-36，但**不 import LearnSync**：那个模块带着整套推拉状态机，
// 而这里只需要一次 POST。抄三行比拉进一个状态机便宜。
// fetch 抛出的错没有 HTTP status。BEL-271：超时与「完全连不上」都要归 network，
// 但在错误上要留出可分辨的 code —— 自动重试只针对这一类瞬时失败，而 401/403/
// revoked/429/池子空了一个都不能重试。AbortError / TimeoutError / ETIMEDOUT 都算超时。
function fetchFailureCode(err) {
  const name = String((err && err.name) || '');
  const code = String((err && err.code) || '').toUpperCase();
  const msg = String((err && err.message) || '');
  if (name === 'AbortError' || name === 'TimeoutError'
      || code === 'ETIMEDOUT' || code === 'ESOCKETTIMEDOUT' || code === 'TIMEOUT'
      || /time(?:d)?\s*out|timeout/i.test(msg)) return 'timeout';
  return 'offline';
}

export async function claim(deps) {
  const sp = spec();
  if (!sp) { const e = new Error('grant not available'); e.code = 'grant_unavailable'; throw e; }
  const auth = (deps && deps.auth) || (typeof LearnAuth !== 'undefined' ? LearnAuth : null);
  const backend = (deps && deps.backend) || Registry.backend();
  const fetchFn = (deps && deps.fetch) || (typeof fetch !== 'undefined' ? fetch : null);
  if (!auth || !backend || !fetchFn) { const e = new Error('no host'); e.code = 'grant_misconfigured'; throw e; }

  const token = await auth.token();
  if (!token) { const e = new Error('not signed in'); e.code = 'signed_out'; throw e; }

  let res;
  try {
    res = await fetchFn(sp.claimUrl, {
      method: 'POST',
      headers: { apikey: backend.anonKey, Authorization: 'Bearer ' + token },
    });
  } catch (cause) {
    const code = fetchFailureCode(cause);
    const e = new Error(code);
    e.code = code;
    e.status = 0;
    throw e;
  }
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    // 服务端的具名 error 原样当 code 用。**不映射、不归并** —— 「今天领的人太多」
    // 与「这枚被停用了」对用户是两件不同的事，各有各的下一步。
    const e = new Error('claim ' + res.status);
    e.code = String(body && body.error) || 'server';
    e.status = res.status;
    // BEL-271：只有服务端**明确**说池子空了，才允许 UI 进入「池子空了」状态。
    // 连不上 / 超时 / 5xx / 429 都只是这一次没领成，不是池子空了。
    if (e.code === 'unavailable' || e.code === 'grant_unavailable') e.poolEmpty = true;
    throw e;
  }
  const claimed = {
    token: String(body.token || ''),
    limitUsd: Number(body.limit_usd || sp.limitUsd || 0),
    spentUsd: Number(body.spent_usd || 0),
    reused: !!body.reused,
  };
  // grant_claimed 记在**这里**，不记在调用方（telemetry-design §3.4）。此前它挂在扩展设置页
  // 的按钮 handler 里，App 的领取路径没有 —— 于是 #297 把「免费开始」提成 App 引导的默认
  // 路径之后，那条路上一条读数都没有。claim() 是两个宿主同一份字节，包在这一层一处覆盖全部
  // （同 engine-test.js 包在导出处的理由）。`reused` = 服务端回传的是已有的那一枚（读余额、
  // 重新登录）⇒ 不是一次新的领取，不记。
  try { if (!claimed.reused && typeof MTTelemetry !== 'undefined') MTTelemetry.track('grant_claimed', {}); } catch (_) {}
  return claimed;
}

// ── 把令牌变成三槽配置 ─────────────────────────────────────────────────
//
// 走**现有的** QuickSetup.plan，只多两个参数。不写第二份 plan：那张表已经有
// 「writes 的每个键都必须在 SETTINGS_KEYS 里」的门禁守着，而第二份实现会绕过它。
//
// 平台对象要自己拼：`platforms()` 按设计把 grantOnly 排除在外（那些条目不是用户
// 能选的平台），所以这里按 id 直接取三条。
// reg 的形状是 Registry **同形**（{providers, tts, stt}），传 undefined/null 才回落到全局注册表；
// 生产调用方传 window，靠的正是这个回落。别给它 window 同形的 MT_* 对象 —— 键名对不上，
// 静默走回落，「中国版没有那三条」的精简注册表就喂不进来了。
export function platform(reg) {
  const pick = (list, id) => (list || []).find((e) => e.id === id) || null;
  const r = reg || {};
  const chat = pick(r.providers || Registry.providers(), 'grant');
  const tts = pick(r.tts || Registry.ttsEngines(), 'grant_speech');
  const stt = pick(r.stt || Registry.sttEngines(), 'grant_stt');
  // 翻译那一槽是必需的；朗读 / 转写可以没有 —— 中国版额度（方案 C，§8.10.1）只有翻译：
  // 百炼没有与中继同形状的朗读 / 转写接口。原来这里三条缺一就返回 null，于是中国版
  // 「领取」会一个槽都不写、静默退出，而界面只会说「没配好」—— 看不出是哪儿断了。
  if (!chat) return null;
  return { host: 'grant', chat, tts: tts || null, stt: stt || null };
}

// plan(claimed, settings, reg, opts) → { writes, skipped, replaced, tests, marks }
//   opts.overwrite：「改回免费额度」—— 三槽无论装着什么都换成额度（宿主先弹确认）。
//   opts.replaceKeyTail：显式指定「哪一枚尾号算我们发的」—— 换号时三槽已经在
//     claim 之前被清空，紧接着的重新领取仍要按**旧尾号**认定这三槽可覆盖；不能
//     依赖 settings.grantTail（它刚被一起清掉了）。
export function plan(claimed, settings, reg, opts) {
  const sp = spec();
  const p = platform(reg);
  const key = String((claimed && claimed.token) || '');
  if (!sp || !p || !key) return { writes: {}, skipped: [], replaced: [], tests: [], marks: {} };

  const s = settings || {};
  const hostedOnly = (opts && opts.hostedOnly !== undefined) ? !!opts.hostedOnly : Registry.hostedOnly();
  const replaceTail = (opts && opts.replaceKeyTail != null)
    ? tail(opts.replaceKeyTail) : tail(s.grantTail);
  const out = qsPlan({
    platform: p, key, settings: s,
    pinModel: true,                 // 中继按白名单放行，留空会撞 403
    replaceKeyTail: replaceTail,
    overwrite: !!(opts && opts.overwrite) || hostedOnly,
  });
  return Object.assign({}, out, {
    // 这三个键**不进** SETTINGS_KEYS（同 optDetailMode 的先例）：宿主 saveAll()
    // 之后单独 storage.set。放进去会让每一次普通保存都把它们重写一遍。
    // BEL-257：qsPlan 也会把 apiKeyOwner / ttsKeyOwner / sttKeyOwner 放进 marks
    // （只有真的写了那一槽才写），这里合并而不是覆盖。
    marks: Object.assign({}, out.marks || {}, {
      grantTail: tail(key),
      grant: {
        vendor: sp.vendor,
        limitUsd: claimed.limitUsd,
        at: Date.now(),
        reused: !!claimed.reused,
      },
      grantBalance: { spentUsd: claimed.spentUsd, limitUsd: claimed.limitUsd, at: Date.now() },
    }),
  });
}

// §8.10.3（2026-09-30，issue #513）：回执只在**翻译槽真被写了**时才能说「配好了」。
// 今天两处宿主按「有没有写过任何一槽」（plan.tests.length > 0）判 —— 一把残值 key 的用户
// 会看到「免费额度已配好」，而翻译仍是那把旧 key（朗读/转写倒是换成了额度）：一句假成功，
// 界面上没有第二处会说不。判据改成看 chat 槽本身，两个宿主共用这一处。
export function toastKey(plan) {
  const wroteChat = !!(plan && plan.writes && ('apiKey' in plan.writes));
  return wroteChat ? 'grant_claimed_toast' : 'grant_claimed_kept_toast';
}

// ── 现在用的是不是额度 ─────────────────────────────────────────────────
//
// 判据是**尾号命中**，不是「provider 等于 grant」：用户可能只把翻译换成了自己的
// key 而朗读还留着额度，那时两个答案不一样，而扣费看的是每一路各自用了什么。
export function activeIn(s, slot, opts) {
  const t = tail((s || {}).grantTail);
  if (!t) return false;
  const keyOf = { chat: 'apiKey', tts: 'ttsApiKey', stt: 'sttApiKey' }[slot];
  if (!keyOf) return false;
  const val = String((s || {})[keyOf] || '').trim();
  const hostedOnly = (opts && opts.hostedOnly !== undefined) ? !!opts.hostedOnly : Registry.hostedOnly();
  if (hostedOnly && !/^bmg_/i.test(val)) return false;
  return tail(val) === t;
}
export function active(s, opts) {
  const hostedOnly = (opts && opts.hostedOnly !== undefined) ? !!opts.hostedOnly : Registry.hostedOnly();
  if (hostedOnly) return activeIn(s, 'chat', { hostedOnly });
  return activeIn(s, 'chat', { hostedOnly: false })
    || activeIn(s, 'tts', { hostedOnly: false })
    || activeIn(s, 'stt', { hostedOnly: false });
}

// ── 状态机 ─────────────────────────────────────────────────────────────
//
// 画布上那一列状态（S0–S12）落到一个纯函数上。**顺序即优先级**，最要紧的一条
// 是 `unavailable` 排在 `exhausted` 前面：池子空了与用户用完了在界面上必须是
// 两句话，而后者会让用户去查自己的账户 —— 查一晚上也查不出来。
export function status(s, opts) {
  const o = opts || {};
  if (!enabled()) return 'none';
  if (o.unavailable) return 'unavailable';
  const st = s || {};
  const hostedOnly = o.hostedOnly !== undefined ? !!o.hostedOnly : Registry.hostedOnly();
  if (!o.signedIn) return st.grant ? 'signed_out' : 'none';
  if (!st.grant) return 'unclaimed';
  if (!active(st, { hostedOnly })) return hostedOnly ? 'unclaimed' : 'replaced';
  const bal = st.grantBalance || o.balance || null;
  if (bal && Number(bal.limitUsd) > 0) {
    const baseLeft = Math.max(0, Number(bal.limitUsd) - Number(bal.spentUsd || 0));
    const topupRaw = Number(bal.topupRemainingUsd != null ? bal.topupRemainingUsd : (bal.topup_remaining_usd || 0));
    const topupLeft = (Number.isFinite(topupRaw) && topupRaw > 0) ? topupRaw : 0;
    const left = baseLeft + topupLeft;
    if (left <= 0) return 'exhausted';
    if (left < LOW_USD) return 'low';
  }
  return 'active';
}

// 余额缓存是否还新鲜。**过期不等于错** —— 过期时画的是上一次的数字加一个「刷新」，
// 不是一片空白：空白会让人以为额度没了。
export function fresh(bal, now) {
  if (!bal || !bal.at) return false;
  return (now || Date.now()) - Number(bal.at) < CACHE_MS;
}
export function leftUsd(bal) {
  if (!bal) return null;
  const l = Number(bal.limitUsd), sp2 = Number(bal.spentUsd || 0);
  const topupRaw = Number(bal.topupRemainingUsd != null ? bal.topupRemainingUsd : (bal.topup_remaining_usd || 0));
  const topupLeft = (Number.isFinite(topupRaw) && topupRaw > 0) ? Math.round(topupRaw * 10000) / 10000 : 0;
  if (!(l > 0)) return topupLeft > 0 ? topupLeft : null;
  const baseLeft = Math.max(0, Math.round((l - sp2) * 10000) / 10000);
  return Math.round((baseLeft + topupLeft) * 10000) / 10000;
}

// ── BEL-524：去技术化体感容量估算 + 三池分账状态（docs/learning-design.md §8.10.4）──
//
// 换算基准（按 qwen3.8-flash / qwen3-asr-flash 实测均耗，确定性纯函数）：
//   $1.00 ≈ 120 篇长网页 · 18 小时双语视频字幕 · 210 分钟（3.5 小时）实时听译。
//   UI 层只展示人类可感知量级，零 $0.xx / ¥x.xx / Token / API / LLM 术语。
export const EXPERIENTIAL_RATES = {
  webpagesPerUsd: 120,
  videoHoursPerUsd: 18,
  listenMinutesPerUsd: 210,
};

export function formatExperientialCapacity(remainingUsd, flavor) {
  const f = flavor === 'china' ? 'china' : 'global';
  const raw = Number(remainingUsd);
  const rem = (Number.isFinite(raw) && raw > 0) ? Math.round(raw * 10000) / 10000 : 0;
  if (rem <= 0) {
    return {
      empty: true,
      remainingUsd: 0,
      flavor: f,
      webpages: 0,
      videoHours: 0,
      listenMinutes: 0,
      listenHours: 0,
    };
  }
  const webpages = Math.max(1, Math.round(rem * EXPERIENTIAL_RATES.webpagesPerUsd));
  const rawVideoHrs = rem * EXPERIENTIAL_RATES.videoHoursPerUsd;
  const videoHours = rawVideoHrs >= 10
    ? Math.round(rawVideoHrs)
    : Math.max(0.5, Math.round(rawVideoHrs * 2) / 2);
  const listenMinutes = Math.max(1, Math.round(rem * EXPERIENTIAL_RATES.listenMinutesPerUsd));
  const listenHours = Math.round((listenMinutes / 60) * 10) / 10;
  return {
    empty: false,
    remainingUsd: rem,
    flavor: f,
    webpages,
    videoHours,
    listenMinutes,
    listenHours,
  };
}

// 三池状态推导：
//   · trial           —— 新人免费体验池仍有余量
//   · trial_exhausted —— 新人免费体验池已用尽
//   · pro_active      —— 畅享版订阅生效中且当期高速池（或永不过期加量池）有余量
//   · pro_cap_reached —— 畅享版订阅生效中但当期高速池与加量池均已触顶（本机离线仍免费可用）
export function resolveQuotaPoolState(bal, opts) {
  const o = opts || {};
  const b = (bal && typeof bal === 'object') ? bal : {};
  const tierRaw = String(b.planTier || b.plan_tier || o.planTier || '').toLowerCase();
  const subStatus = String(b.subscriptionStatus || b.subscription_status || o.subscriptionStatus || '').toLowerCase();
  const isPro = tierRaw === 'pro_monthly' || tierRaw === 'pro_yearly'
    || subStatus === 'active' || subStatus === 'grace';
  const planTier = isPro
    ? (tierRaw === 'pro_yearly' ? 'pro_yearly' : 'pro_monthly')
    : 'trial';

  const limitRaw = Number(b.limitUsd);
  const spentRaw = Number(b.spentUsd || 0);
  const baseLimit = (Number.isFinite(limitRaw) && limitRaw > 0) ? limitRaw : 0;
  const baseSpent = (Number.isFinite(spentRaw) && spentRaw > 0) ? spentRaw : 0;
  const baseLeft = baseLimit > 0
    ? Math.max(0, Math.round((baseLimit - baseSpent) * 10000) / 10000)
    : 0;
  const topupRaw = Number(b.topupRemainingUsd != null ? b.topupRemainingUsd : (b.topup_remaining_usd || 0));
  const topupLeft = (Number.isFinite(topupRaw) && topupRaw > 0)
    ? Math.round(topupRaw * 10000) / 10000
    : 0;

  const effectiveRemainingUsd = Math.round((baseLeft + topupLeft) * 10000) / 10000;
  const effectiveLimitUsd = Math.round((baseLimit + topupLeft) * 10000) / 10000;
  const remainingRatio = effectiveLimitUsd > 0
    ? Math.max(0, Math.min(1, effectiveRemainingUsd / effectiveLimitUsd))
    : 0;
  const remainingPct = Math.round(remainingRatio * 100);

  let poolState;
  if (isPro) {
    poolState = effectiveRemainingUsd > 0 ? 'pro_active' : 'pro_cap_reached';
  } else {
    poolState = effectiveRemainingUsd > 0 ? 'trial' : 'trial_exhausted';
  }

  return {
    poolState,
    planTier,
    isPro,
    subscriptionStatus: subStatus || (isPro ? 'active' : ''),
    periodEnd: String(b.periodEnd || b.period_end || ''),
    baseLimitUsd: baseLimit,
    baseLeftUsd: baseLeft,
    topupRemainingUsd: topupLeft,
    hasTopup: topupLeft > 0,
    effectiveLimitUsd,
    effectiveRemainingUsd,
    remainingRatio,
    remainingPct,
  };
}

// 两个界面（设置页的额度卡 / 对话与字幕的额度条）共用这一个 formatter。
//
// 2026-11-04 P1-1 的根因：设置页画的是「剩余 / 上限」，对话条画的是「已用 / 上限」。
// 同一个 grantBalance（$0.14 已用、上限 $0.20）在设置页显示成 $0.06，在字幕条显示成
// $0.14 —— 两处都在说真话，只是说的是不同的量。用户看到的是同一个数字对不上。
// 从这一版起**两处只显示 spent / limit**，设置页不再自己解释成剩余；进度条仍按
// 剩余宽度画，但数字口径只有一个。
//
// stale：断网 / 刷新失败时保留上次成功值，并明确标注「未刷新」。只要 at 超过
// CACHE_MS 或刷新失败打了 stale，就不让旧值冒充当前值。
export function spentText(bal, opts) {
  const o = opts || {};
  if (!bal || typeof bal !== 'object') return '';
  const hasUsd = Object.prototype.hasOwnProperty.call(bal, 'limitUsd')
    || Object.prototype.hasOwnProperty.call(bal, 'spentUsd');
  if (!hasUsd) return '';
  const limit = Number(bal.limitUsd);
  const spent = Number(bal.spentUsd || 0);
  if (!(limit > 0) || !Number.isFinite(limit) || !Number.isFinite(spent)) return '';
  const money = (v) => '$' + Number(v).toFixed(2);
  let text = money(spent) + ' / ' + money(limit);
  const stale = bal.stale === true || !fresh(bal, o.now);
  if (stale) text += ' · ' + (o.t ? o.t('grant_balance_stale', '上次已知余额 · 未刷新') : 'stale');
  return text;
}

// 退出登录时要清掉的东西（裁定 D4：必须登录才能用）。
// **`grant` 记录留着** —— 它只有 hash 与时间，没有令牌；留着才能在重新登录时
// 认出「这台机器领过」，也才能诚实地说「余额保留，再登录就回来」。
//
// BEL-230 Q1 / 1.23.4 C2：判据与换号共用「`^bmg_` 前缀 + 旧尾号」。退出时 grantTail
// 可能已经丢了（或槽里是更早一枚 bmg_ 令牌），只按尾号命中就清不掉 —— 旧令牌会
// 留在槽里，下一次 relay 请求继续记在旧账号头上。这里只多认前缀，**不清 grant**：
// 清掉它 status() 就从 signed_out 掉回 none，卡面也会从「余额保留着」变成
// 「登录之后可以领一份免费额度」。
const isGrantToken = (st, v) => {
  const s = st || {};
  const x = String(v == null ? '' : v).trim();
  if (!x) return false;
  if (/^bmg_/i.test(x)) return true;
  const oldTail = tail(s.grantTail);
  return !!oldTail && tail(x) === oldTail;
};

const grantTokenWrites = (st) => {
  const s = st || {};
  const writes = {};
  // BEL-257：只清**属于 bmg_ 的 owner**。用户自己的 key 与它的 owner 一个字节不动
  // —— 这是 BEL-230 Q1 那条回归要守住的东西（清额度不能顺手清用户 key）。
  if (isGrantToken(s, s.apiKey)) { writes.apiKey = ''; writes.apiModel = ''; writes.apiKeyOwner = ''; }
  if (isGrantToken(s, s.ttsApiKey)) { writes.ttsApiKey = ''; writes.ttsModel = ''; writes.ttsKeyOwner = ''; }
  if (isGrantToken(s, s.sttApiKey)) { writes.sttApiKey = ''; writes.sttModel = ''; writes.sttEngine = ''; writes.sttKeyOwner = ''; }
  if (isGrantToken(s, s.notesApiKey)) { writes.notesApiKey = ''; writes.notesModel = ''; writes.notesKeyOwner = ''; }
  return writes;
};

// BEL-257 迁移 / 纠正：老安装没有 owner key 时补 owner，已有 owner 被误写成
// grant* 时清空。`bmg_` 一律归到 grant id（这样升级后的第一条请求就被
// grant_token_wrong_engine 拦住）；用户 key 的 owner **留空**，不按当前
// provider / engine 猜 —— 迁移时无法知道一枚 BYOK key 属于哪个厂商，用当时的
// 引擎去填只是猜，且恰好在额度态下猜成 grant。owner 为空 = 不判归属
// （request-shape 的守卫跳过空 owner），下一次用户保存该槽时再写入真实厂商。
// 纠正只清「owner ∈ grant* 且 key 非 bmg_」：`bmg_ + grant` 原样保留，
// `owner='openai'` 等真实厂商归属也不动。不删、不改任何 key。
export function migrateOwners(s) {
  const st = s || {};
  const g = /^bmg_/i;
  const grantOwners = { grant: true, grant_speech: true, grant_stt: true };
  const out = {};
  const one = (key, ownerKey, grantId) => {
    const v = String(st[key] == null ? '' : st[key]).trim();
    // 已有 owner：只做纠正，不覆盖真实厂商归属。
    if (st[ownerKey] !== undefined) {
      const owner = String(st[ownerKey] == null ? '' : st[ownerKey]).trim();
      if (grantOwners[owner] && !g.test(v)) out[ownerKey] = '';
      return;
    }
    // 缺 owner：bmg_ 认成 grant；其余（含空槽）一律空，绝不拿引擎值来填。
    out[ownerKey] = v && g.test(v) ? grantId : '';
  };
  one('apiKey', 'apiKeyOwner', 'grant');
  one('ttsApiKey', 'ttsKeyOwner', 'grant_speech');
  one('sttApiKey', 'sttKeyOwner', 'grant_stt');
  one('notesApiKey', 'notesKeyOwner', 'grant');
  return out;
}

// BEL-482：幂等常驻兜底 —— 仅纠正已存在的「owner ∈ grant* 但 key 非 bmg_」脏态，
// 不补写缺省 owner 键（给 ownerFix257 已为 true 的 1.23.4 存量升级设备用，干净状态严格 no-op）。
export function healGrantOwners(s) {
  const st = s || {};
  const g = /^bmg_/i;
  const grantOwners = { grant: true, grant_speech: true, grant_stt: true };
  const out = {};
  for (const [key, ownerKey] of [
    ['apiKey', 'apiKeyOwner'],
    ['ttsApiKey', 'ttsKeyOwner'],
    ['sttApiKey', 'sttKeyOwner'],
    ['notesApiKey', 'notesKeyOwner'],
  ]) {
    if (st[ownerKey] === undefined) continue;
    const v = String(st[key] == null ? '' : st[key]).trim();
    const owner = String(st[ownerKey] == null ? '' : st[ownerKey]).trim();
    if (grantOwners[owner] && !g.test(v)) out[ownerKey] = '';
  }
  return out;
}

export function clearOnSignOut(s) {
  // 不写 grant:null —— 退出保留领取记录，换号才由 clearForAccountSwitch 清。
  return { writes: grantTokenWrites(s), marks: { grantTail: '', grantBalance: null } };
}

// BEL-230：换号即失效上一账号令牌。
//
// 判据与退出共用（见上面的 isGrantToken）。额度令牌没有别的用途，看见 `bmg_`
// 就是我们的，不是用户自己粘的 key（用户的 key 一个字节不动）。
// `grant` 记录也一并清掉 —— 它是上一账号的「领过/余额」，留给新账号就是谎话。
export function clearForAccountSwitch(s) {
  return { writes: grantTokenWrites(s), marks: { grantTail: '', grantBalance: null, grant: null } };
}

// ── 卡面：状态 → 说什么、能点什么 ────────────────────────────────────────
//
// 做成**纯函数**是刻意的：render() 需要 DOM，跑不进纯逻辑套件，于是「哪个状态说哪句
// 话」这件最容易说错的事就只有真机看得见。这里把它单独拎出来，让门禁看得见。
// （同 quick-setup.js 把 tryVisible 单独具名的理由。）
//
// 每个状态**至多一个主按钮**。两个并列的主按钮等于没有主按钮 —— 用户要先做一次
// 「该点哪个」的判断，而这张卡的全部意义就是省掉判断。
export function cardFor(status, opts) {
  // **没有额度就没有这张卡。** 这个守卫原来在三个宿主里各写了一遍（提前 return），
  // 而为了让中国版那张卡走到 render 里，那三处被删掉了 —— 于是 status('none')
  // （「有额度但没登录」）在**没有额度**的构建里也画出了一张「登录领免费额度」。
  // 守卫属于卡自己：调用方不该需要知道「先问 enabled 再问 status」。
  if (!enabled()) return null;
  const o = opts || {};
  const t = o.t || ((k, d) => d);
  const limit = Number((spec() && spec().limitUsd) || 0);
  const left = leftUsd(o.balance);
  const money = (v) => '$' + Number(v).toFixed(2);

  // 标题里**不写数字**（裁定：卡标题写「够翻几百页」）。数字只出现在进度那一行 ——
  // 标题里的金额会被当成承诺，而它是一个会变的运营参数。
  // 披露段里的 {vendor} 由这里代入。名字只在 backend.config.js 写一处 —— 抄进
  // 12 份 locale 就是 12 份会漂的副本（同 qs_privacy 用 {host} 的先例）。
  //
  // **退到厂商 id，绝不因为取不到名字就把整段丢掉。** 第一版写的是「代不出来就不出」，
  // 那等于在没有披露的情况下让人点「领取」—— 而这段话是 Gate F 的构成要件，
  // 是整个产品里唯一一条「你的文本会经过我们的服务器」的告知。少露一个好看的名字，
  // 远好过少说一件事。
  const sp0 = spec() || {};
  const vend = sp0.vendorLabel || sp0.vendor || '';
  const hostedOnly = o.hostedOnly !== undefined ? !!o.hostedOnly : Registry.hostedOnly();
  const isExtHost = o.surface === 'ext' || Registry.host() !== 'app';
  const priv = vend
    ? (hostedOnly
      ? t('grant_privacy_hosted', '登录即可获得官方免费体验额度，用于翻译、句子解析与云端语音。请求经我们的服务器转发至模型提供方（{vendor}），不保存、不记录任何原文、译文或音频，仅记录消费计量；额度用完即停，不会自动扣费，可按需通过 App Store 购买一次性加油包续充。退出登录时本机额度停用；删除账号将同步清除额度记录。')
      : t('grant_privacy', '免费额度（可选）。登录并领取后，你可以用我们出的 0.2 美元额度翻译、朗读、转写。这条路上，你的文本会经过我们的服务器转发到模型提供方（{vendor}），我们不保存、不记录内容，只记录每次花了多少；额度用完即停，不会自动收费。自带 key 的路径不变：文本仍从你的浏览器直接发往提供方，我们看不到。退出登录时额度在这台设备上停用；删除账号会一并删除额度记录。')
    ).replace('{vendor}', vend)
    : '';

  const pool0 = hostedOnly ? resolveQuotaPoolState(o.balance) : null;
  const title = (pool0 && pool0.isPro)
    ? t('grant_title_pro', '云端额度')
    : t('grant_title', '免费额度');
  const base = { title, action: null, links: [], progress: null, note: '' };
  const byo = { id: 'byo', text: t('grant_byo', '用自己的 key') };
  const community = { id: 'community', text: t('grant_community', '加入社群问问') };

  switch (status) {
    case 'none':
      // 未登录、也从没领过。**登录是选项不是墙**（裁定 D2）：这张卡旁边永远并排
      // 站着「用自己的 key」，而「继续」始终可点。
      return Object.assign({}, base, {
        body: t('grant_body_signin', '登录之后可以领一份免费额度，够翻几百页。翻译、朗读、转写都能用。'),
        action: { id: 'signin', text: t('grant_signin', '登录领免费额度') },
        // 2026-09-11 → 09-17 这里有过「实时听译不在额度范围内 → 另配实时引擎」一句：
        // 实时转写固定为设备内置之后它不花额度也不要 key，那句话没有对象了。
      });
    case 'signed_out':
      // 退出登录会停用额度（裁定 D4）。**先说余额还在**，否则用户以为钱没了。
      return Object.assign({}, base, {
        body: t('grant_body_signed_out', '退出登录后免费额度停用了。余额保留着 —— 用同一个账号再登录就回来。'),
        action: { id: 'signin', text: t('grant_signin_again', '重新登录') },
      });
    case 'unclaimed':
      return Object.assign({}, base, {
        body: t('grant_body_unclaimed', '你还没领这份免费额度。够翻几百页，翻译、朗读、转写都能用。'),
        action: { id: 'claim', text: t('grant_claim', '领取') },
        // Gate F 的披露段，**领取按钮之前**（同 qs_privacy 的位置）。
        note: priv,
      });
    case 'active':
    case 'low':
      return Object.assign({}, base, {
        body: hostedOnly
          ? priv
          : (status === 'low'
            ? t('grant_body_low', '免费额度快用完了。用完之后可以填一把自己的 key 继续。')
            : t('grant_body_active', '免费额度正在用。用完之后可以填一把自己的 key 继续。')),
        // 数字与对话 / 字幕的额度条同源、同口径：spent / limit。
        // left 只留给进度条的宽度，不再参与文案。
        progress: left == null ? null : {
          left, limit, spent: Number(o.balance.spentUsd || 0),
          text: spentText(o.balance, { t, now: o.now }) || (money(left) + ' / ' + money(limit)),
        },
        links: hostedOnly ? [] : [byo],
      });
    case 'exhausted':
      return Object.assign({}, base, {
        body: hostedOnly
          ? (isExtHost
            ? t('grant_body_exhausted_hosted_ext', '托管额度已用完。请打开大肚猴翻译 App，前往「设置 → 翻译与额度」通过 App Store 购买一次性加油包续充。')
            : t('grant_body_exhausted_hosted', '托管额度已用完。通过 App Store 购买一次性加油包即可继续使用，永不自动续费。'))
          : t('grant_body_exhausted', '免费额度已经用完了。填一把自己的 key 就能继续 —— 一把通吃翻译、朗读、转写。'),
        progress: {
          left: 0, limit, spent: Number((o.balance && o.balance.spentUsd) || limit),
          text: spentText(o.balance, { t, now: o.now }) || (money(limit) + ' / ' + money(limit)),
        },
        // BEL-355（2026-12-12 选项 1 裁定）：彻底移除误导性的「重新领取」按钮与解释句，
        // 换号/重登已由 BEL-230/BEL-354 自动清理并领取；BEL-519 托管模式移除 byo 出口。
        links: hostedOnly ? [community] : [byo, community],
      });
    case 'unavailable':
      // **头一句先说不是你的问题。** 不说的话，用户会去查自己的账户 —— 查一晚上也
      // 查不出来，因为那边根本没有问题。
      return Object.assign({}, base, {
        body: hostedOnly
          ? t('grant_err_unavailable_hosted', '托管额度服务暂时繁忙，正在补充中，请稍后再试。')
          : t('grant_body_unavailable', '不是你用完了 —— 是我们这边的免费额度池空了，正在补。先用自己的 key，或者稍后再来。'),
        links: hostedOnly ? [community] : [byo, community],
      });
    case 'replaced':
      if (hostedOnly) {
        return Object.assign({}, base, {
          body: t('grant_body_unclaimed', '你还没领这份免费额度。够翻几百页，翻译、朗读、转写都能用。'),
          action: { id: 'claim', text: t('grant_claim', '领取') },
          note: priv,
        });
      }
      return Object.assign({}, base, {
        body: t('grant_body_replaced', '你现在用的是自己的 key。免费额度还留着，随时可以换回来。'),
        action: { id: 'restore', text: t('grant_restore', '改回免费额度') },
      });
    default:
      return null;                                   // 认不出的状态：什么都不画
  }
}

// ── 中国版那张卡（画布 A10 / G5）──────────────────────────────────────
//
// 中国版**没有**我们代领的额度（规格恒为 null）：中国用户的原文会经东京中转，
// 而境内后端未就绪。所以那个位置放的是另一件真事 —— **阿里云百炼自己给的免费额度**。
//
// 三点必须说清，而且顺序就是这个顺序：
//   1. 这份额度是阿里云给你的，**不经我们的手**。说反了就是替别人许诺。
//   2. 具体额度以百炼页面为准。我们抄一个数字下来，它变了我们就在说假话。
//   3. 我们**暂时**不提供代领的额度，原因是境内后端没就绪 —— 诚实地说出来，
//      而不是让中国用户觉得这个功能对他不存在。
//
// 地址只从注册表取（keyUrl），文案里不出现任何境外平台名 —— 中国合规门会逐行扫。
export function officialCard(opts) {
  const o = opts || {};
  const t = o.t || ((k, d) => d);
  if (enabled()) return null;                        // 有我们自己的额度时不出这张
  if (o.hostedOnly || Registry.hostedOnly()) return null; // BEL-523: hosted-only builds never surface BYOK console onboarding
  if (o.flavor !== 'china') return null;
  if (!o.keyUrl) return null;                        // 没有可去的地址就不画一张点不动的卡
  return {
    title: t('grant_cn_title', '先领一份官方免费额度'),
    body: t('grant_cn_body', '注册后每个模型有一份免费额度，够用一阵子。它是阿里云给你的，不经我们的手。'),
    steps: [
      t('grant_cn_step1', '注册并打开控制台'),
      t('grant_cn_step2', '领免费额度（具体多少以它的页面为准）'),
      t('grant_cn_step3', '把 API Key 粘到下面，一键配好翻译、朗读、转写'),
    ],
    links: [{ id: 'keyurl', text: t('grant_cn_open', '去开通 ↗'), href: o.keyUrl }],
    note: t('grant_cn_why', '我们暂时不提供代领的免费额度：那需要一台境内的服务器，还没就绪。'),
  };
}

// ── 弹窗那一行（画布 A5）────────────────────────────────────────────────
//
// 弹窗是**只读的、活得极短的**一个面：它不发任何网络请求（余额只用缓存那一份），
// 也不改配置。所以这里返回的是「说哪句话、点了去哪」，不是一个状态机。
//
// 与卡面共用 status()，但**说的不是同一批话**：卡上有位置解释来龙去脉，弹窗只有
// 一行，而且用户是在「我要翻这一页」的路上顺手打开它的。所以这里只说三种**挡住他
// 现在要做的事**的情况；「已领、还有余额」什么都不说 —— 一切正常时不该占那一行。
//
// `pinnedModel` 由调用方从注册表取（弹窗读不到额度规格里 models 之外的东西）。
export function popupRow(settings, opts) {
  const o = opts || {};
  const t = o.t || ((k, d) => d);
  if (!enabled()) return null;
  const s = settings || {};
  if (!active(s, o)) return null;              // 没在用额度：这一行不归它管
  // 模型被改（会撞 403 model_not_allowed）。**排在余额之前** —— 余额再多，
  // 模型不对也是一次都翻不出来，而后者是用户自己改出来的、也只有他能改回去。
  const pinned = String(o.pinnedModel || '');
  if (pinned && s.apiModel && String(s.apiModel) !== pinned) {
    return { kind: 'model', text: t('grant_popup_model', '免费额度只能用它指定的模型 —— 点这里改回去') };
  }
  const bal = s.grantBalance || null;
  const left = leftUsd(bal);
  if (left === 0) return { kind: 'exhausted', text: t('grant_popup_exhausted', '免费额度已用完 —— 点这里看怎么继续') };
  if (left != null && left < LOW_USD) {
    return { kind: 'low', text: t('grant_popup_low', '免费额度快用完了 —— 点这里看看') };
  }
  return null;                                  // 一切正常：不占那一行
}

// ── BEL-271（P0）：领取失败分类 + 一次瞬时重试（两宿主共用唯一实现）────────────
// 只有 network 与真正的 5xx 瞬时失败自动重试一次；401/403/revoked/429/池子空了一个都不重试。
// `poolEmpty` 只认服务端明确返回的 unavailable / grant_unavailable（带 HTTP status），
// 断网 / 超时 / 5xx 绝不误报成「池子空了」。
const GRANT_RETRY_BACKOFF_MS = 600;
const GRANT_REASON = ['network', 'busy', 'server', 'revoked', 'other'];

function grantStatusOf(err) {
  return Number(err && typeof err === 'object' ? err.status : 0) || 0;
}
function grantCodeOf(err) {
  return String((err && typeof err === 'object' ? err.code : err) || '').toLowerCase();
}
function classifyReason(code, status, poolEmpty) {
  if (code === 'offline' || code === 'network' || code === 'timeout' || code === 'fetch') return 'network';
  if (code === 'busy' || code === 'rate_limited' || status === 429) return 'busy';
  if (code === 'revoked' || code === 'grant_revoked' || code === 'signed_out'
      || code === 'auth' || status === 401 || status === 403) return 'revoked';
  if (poolEmpty || code === 'unavailable' || code === 'grant_unavailable'
      || code === 'grant_misconfigured') return 'other';
  if (code === 'server' || status >= 500) return 'server';
  return 'other';
}

export function classifyGrantFailure(err) {
  const code = grantCodeOf(err);
  const status = grantStatusOf(err);
  const given = String(err && typeof err === 'object' ? err.reason : '').toLowerCase();
  const poolEmpty = !!(err && typeof err === 'object'
    && (err.poolEmpty === true
      || (status > 0 && (code === 'unavailable' || code === 'grant_unavailable'))));
  const reason = GRANT_REASON.indexOf(given) >= 0 ? given : classifyReason(code, status, poolEmpty);
  const transient = !poolEmpty && (reason === 'network' || (reason === 'server' && status >= 500));
  return { code, status, reason, poolEmpty, transient, retryable: transient };
}

export function grantFailureView(err, tFn, opts) {
  const t = typeof tFn === 'function' ? tFn : ((k, fb) => fb);
  const hostedOnly = (opts && opts.hostedOnly !== undefined) ? !!opts.hostedOnly : Registry.hostedOnly();
  const f = classifyGrantFailure(err);
  const code = f.code;
  let copy;
  if (f.poolEmpty) {
    copy = hostedOnly
      ? t('grant_err_unavailable_hosted', '托管额度服务暂时繁忙，正在补充中，请稍后再试。')
      : t('grant_err_unavailable', '不是你用完了 —— 是我们这边的免费额度池空了，正在补。先用自己的 key，或者稍后再来。');
  } else if (f.reason === 'network' || (f.reason === 'server' && f.status >= 500)) {
    copy = t('app_offline', '连不上服务器，检查网络后重试。');
  } else if (f.reason === 'revoked') {
    copy = t('grant_err_revoked', '这份免费额度已经停用了（退出登录或删除账号会停用它）。重新登录同一个账号就会回来，余额不变。');
  } else if (code === 'grant_misconfigured' || code === 'misconfigured'
      || (code === 'grant_unavailable' && f.status === 0)) {
    copy = hostedOnly
      ? t('grant_err_misconfigured_hosted', '托管额度服务暂时不可用，我们已记录此问题，请稍后再试。')
      : t('grant_err_misconfigured', '免费额度这条路我们这边配错了，已经记下。这不是你的问题；先用自己的 key。');
  } else if (code === 'grant_invalid' || code === 'invalid') {
    copy = t('grant_err_invalid', '这份免费额度认不出来了。到设置里重新领一次。');
  } else if (f.reason === 'busy') {
    copy = t('grant_err_busy', '这会儿请求太密了，等几秒再试。');
  } else {
    copy = String((err && err.message) || err);
  }
  return Object.assign({}, f, { copy });
}

function annotateGrantFailure(err, f, attempts) {
  if (!err || typeof err !== 'object') return;
  try {
    err.reason = f.reason;
    err.poolEmpty = f.poolEmpty;
    err.retryable = f.transient;
    err.attempts = attempts;
  } catch (_) {}
}

export async function claimWithRetry(opts) {
  const o = opts || {};
  const runClaim = typeof o.claimFn === 'function' ? o.claimFn : (() => claim(o.deps));
  let attempts = 0;
  for (;;) {
    attempts++;
    try {
      return await runClaim();
    } catch (e) {
      const f = classifyGrantFailure(e);
      if (f.transient && attempts <= 1) {
        const wait = Number(o.retryDelayMs);
        await new Promise((res) => setTimeout(res, wait >= 0 ? wait : GRANT_RETRY_BACKOFF_MS));
        continue;
      }
      annotateGrantFailure(e, f, attempts);
      throw e;
    }
  }
}

export default {
  spec, enabled, claim, claimWithRetry, classifyGrantFailure, grantFailureView,
  plan, platform, status, active, activeIn,
  fresh, leftUsd, EXPERIENTIAL_RATES, formatExperientialCapacity, resolveQuotaPoolState,
  spentText, clearOnSignOut, clearForAccountSwitch, migrateOwners, healGrantOwners, tail, cardFor, officialCard, popupRow, toastKey, CACHE_MS, LOW_USD,
};
