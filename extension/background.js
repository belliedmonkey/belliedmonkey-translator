// background.js — Minimal service worker (state management only)
// IMPORTANT: Translation API calls are NOT routed through here due to a Safari iOS bug
// where the service worker becomes permanently undefined after device lock.
// All translation fetches happen directly in content scripts (translation-api.js).

// BEL-303：crash reporter 的 SW 侧。构建产物里 build/sentry-inject.js 会把 SDK
// （仅国际）与 src/lib/crash.js 的 IIFE prepend 到本文件；源码测试里 MTCrash 不存在，
// 所以每一处调用都必须 typeof 守卫。SDK 不进 content，只进 SW。
try { if (typeof MTCrash !== 'undefined' && MTCrash) MTCrash.init({ host: 'extension' }); } catch (_) {}
try { if (typeof MTCrash !== 'undefined' && MTCrash) MTCrash.flushRing(); } catch (_) {}

const SUPPORTED_TARGET_LANGS = new Set([
  'zh-CN', 'zh-TW', 'en', 'ja', 'ko', 'fr', 'de', 'es', 'ar', 'pt', 'ru', 'it', 'th',
]);

// BEL-439 (W1.1)：新安装时的默认目标语言跟随浏览器语言，不再把海外用户硬塞成 zh-CN。
// 与 build/target-langs.config.js / app/target-lang.js 保持同一 13 语种映射口径：
// 繁体中文 → zh-TW；其余中文 → zh-CN；13 语种内直接命中；其他未收录海外语种回落 en；
// 仅在读不到任何语言信号时保底 zh-CN。绝不覆写老用户已有设置（have.targetLang !== undefined）。
function defaultTargetLangForLocale(locale) {
  const c = String(locale || '').trim().replace(/_/g, '-');
  if (!c) return 'zh-CN';
  const low = c.toLowerCase();
  if (low === 'zh-tw' || low === 'zh-hk' || low === 'zh-mo' || low.indexOf('zh-hant') === 0) return 'zh-TW';
  if (low === 'zh' || low.indexOf('zh-') === 0) return 'zh-CN';
  const base = low.split('-')[0];
  if (SUPPORTED_TARGET_LANGS.has(base)) return base;
  return 'en';
}

function resolveInstallTargetLang() {
  let loc = '';
  try { if (typeof chrome !== 'undefined' && chrome.i18n && typeof chrome.i18n.getUILanguage === 'function') loc = chrome.i18n.getUILanguage() || ''; } catch (_) {}
  if (!loc) {
    try { if (typeof navigator !== 'undefined' && navigator.language) loc = navigator.language || ''; } catch (_) {}
  }
  return defaultTargetLangForLocale(loc);
}

const HOSTED_ONLY = false;

const DEFAULT_SETTINGS = {
  enabled: false,
  targetLang: 'zh-CN',
  uiLang: 'auto',        // UI-chrome language; 'auto' = follow the OS/browser locale
  provider: 'google',
  apiKey: '',
  apiBaseUrl: '',
  textColor: '#56633f',
  fontSize: '1.0',       // translation font size as a scale relative to the original
  showFab: true,
  bilingualMode: 'below'
};

const HOSTED_SANITIZE_KEYS = [
  'provider', 'apiKey', 'apiKeyOwner', 'apiBaseUrl', 'apiModel', 'engineChosen',
  'ttsEngine', 'ttsApiKey', 'ttsKeyOwner', 'ttsBaseUrl', 'ttsModel',
  'sttEngine', 'sttApiKey', 'sttKeyOwner', 'sttBaseUrl', 'sttModel',
  'notesProvider', 'notesApiKey', 'notesKeyOwner', 'notesBaseUrl', 'notesModel',
  'thaiGrokStt',
];

function isGrantTok(v) { return /^bmg_/i.test(String(v == null ? '' : v).trim()); }

function hostedCleanPatch(cur) {
  if (!HOSTED_ONLY) return {};
  const s = cur || {};
  const p = {};
  const prov = String(s.provider || '').trim();
  const key = String(s.apiKey || '').trim();
  if (prov && prov !== 'grant') p.provider = 'grant';
  if (key && !isGrantTok(key)) {
    p.provider = 'grant';
    p.apiKey = '';
    if (s.apiKeyOwner !== '') p.apiKeyOwner = '';
    if (s.apiBaseUrl) p.apiBaseUrl = '';
    if (s.apiModel) p.apiModel = '';
    if (s.engineChosen) p.engineChosen = false;
  } else if (key && isGrantTok(key)) {
    if (s.provider !== 'grant') p.provider = 'grant';
    if (s.apiKeyOwner !== 'grant') p.apiKeyOwner = 'grant';
    if (s.apiBaseUrl) p.apiBaseUrl = '';
  } else {
    if (s.apiKeyOwner) p.apiKeyOwner = '';
    if (s.apiBaseUrl) p.apiBaseUrl = '';
    if (s.apiModel) p.apiModel = '';
    if (s.engineChosen) p.engineChosen = false;
  }
  if (s.ttsApiKey) {
    if (!isGrantTok(s.ttsApiKey)) {
      p.ttsApiKey = '';
      if (s.ttsKeyOwner !== '') p.ttsKeyOwner = '';
      if (s.ttsBaseUrl) p.ttsBaseUrl = '';
      if (s.ttsModel) p.ttsModel = '';
    } else {
      if (s.ttsBaseUrl) p.ttsBaseUrl = '';
      if (s.ttsKeyOwner !== undefined && s.ttsKeyOwner !== 'grant_speech') p.ttsKeyOwner = 'grant_speech';
    }
  }
  if (s.sttApiKey) {
    if (!isGrantTok(s.sttApiKey)) {
      p.sttApiKey = '';
      if (s.sttKeyOwner !== '') p.sttKeyOwner = '';
      if (s.sttBaseUrl) p.sttBaseUrl = '';
      if (s.sttModel) p.sttModel = '';
    } else {
      if (s.sttBaseUrl) p.sttBaseUrl = '';
      if (s.sttKeyOwner !== undefined && s.sttKeyOwner !== 'grant_stt') p.sttKeyOwner = 'grant_stt';
    }
  }
  if ((s.notesProvider && s.notesProvider !== 'grant') || (s.notesApiKey && !isGrantTok(s.notesApiKey))) {
    if (s.notesProvider) p.notesProvider = '';
    if (s.notesApiKey) p.notesApiKey = '';
    if (s.notesKeyOwner) p.notesKeyOwner = '';
    if (s.notesBaseUrl) p.notesBaseUrl = '';
    if (s.notesModel) p.notesModel = '';
  } else if (s.notesApiKey && isGrantTok(s.notesApiKey)) {
    if (s.notesBaseUrl) p.notesBaseUrl = '';
    if (s.notesKeyOwner !== undefined && s.notesKeyOwner !== 'grant') p.notesKeyOwner = 'grant';
  }
  if (s.thaiGrokStt === true) p.thaiGrokStt = false;
  return p;
}

// Service worker lifecycle (Chrome/Safari only — Firefox uses background scripts)
if (typeof self !== 'undefined' && self.addEventListener) {
  self.addEventListener('install', () => self.skipWaiting?.());
  self.addEventListener('activate', (e) => e.waitUntil?.(self.clients?.claim()));
}

chrome.runtime.onInstalled.addListener((details) => {
  const readKeys = HOSTED_ONLY
    ? [...new Set([...Object.keys(DEFAULT_SETTINGS), 'ytTextColor', 'colorMigrated2026', 'learnEnabled', ...HOSTED_SANITIZE_KEYS])]
    : [...Object.keys(DEFAULT_SETTINGS), 'ytTextColor', 'colorMigrated2026', 'learnEnabled'];
  chrome.storage.local.get(readKeys, (existing) => {
    const have = existing || {};          // Safari hands callbacks undefined
    const toSet = {};
    for (const [k, v] of Object.entries(DEFAULT_SETTINGS)) {
      if (have[k] === undefined) {
        toSet[k] = k === 'targetLang' ? resolveInstallTargetLang() : v;
      }
    }
    if (existing && HOSTED_ONLY) {
      Object.assign(toSet, hostedCleanPatch(have));
    }
    // 采集默认**开着** —— 但只对**全新安装**（2026-09-02 用户裁定）。
    //
    // 为什么改默认：整条引导是「先翻译、再打开采集」，于是走完引导的人第一次看复习
    // 页必然是空的。补登记（WebpageTranslator.recapture）解决了「打开采集时页面上
    // 已有的译文」，但它治的是症状 —— 真正别扭的是我们先让人读完一页，再问他要不要
    // 把刚读的记下来。
    //
    // 为什么**只对新装**：老用户里「从没碰过这个开关」和「特意关掉了」在存储里长得
    // 不一样（undefined vs false），但一次更新就把一个采集数据的功能悄悄打开，对前者
    // 同样是「界面不说」—— 而且他们并没有在任何地方同意过。所以 reason === 'install'
    // 才种，更新一律不动。老用户仍然可以在设置页或重看引导时自己打开。
    //
    // 采集本身不改变数据边界：句子只存在这台设备上，不登录就不上传（learning-design
    // §8.2）。所以这是个「默认值」的决定，不是「上传什么」的决定。
    if (details && details.reason === 'install' && have.learnEnabled === undefined) {
      toSet.learnEnabled = true;
    }

    // 2026-08 rebrand (design/handoff.md): install wrote the old defaults into
    // storage, so "still on the default" is only detectable by value. ONE-SHOT,
    // gated by a marker — a value match alone would also rewrite a user who
    // deliberately picks plain white subtitles AFTER the rebrand, forever.
    // `existing` (not `have`) in the guard: when Safari hands the callback
    // undefined, we never SAW real values — spending the one-shot marker on a
    // failed read would strand that user on the old colours permanently.
    if (existing && !have.colorMigrated2026) {
      if (have.textColor === '#0a7a3c') toSet.textColor = '#56633f';
      if (have.ytTextColor === '#ffffff') toSet.ytTextColor = '#ccdbb2';
      toSet.colorMigrated2026 = true;
    }

    // The 2026-08 endpoint migration (#147) deliberately does NOT live here. It is not
    // part of correctness — wire-format.js's legacy branch already keeps a device that
    // never migrated requesting exactly what it requested before — so it has no race to
    // win, and it needs the flavor-filtered frozen table that ships in providers.gen.js,
    // which a `type: module` service worker cannot load. It runs on the settings pages
    // instead, where both facts are comfortable.

    const finishInstall = () => {
      // BEL-440：Safari 侧首装或更新后若仍未配置，静默向宿主 App 只读拉取 MTVault 快照（350ms 退避重试）。
      try { hydrateFromAppVault(false); } catch (_) {}
    };
    if (Object.keys(toSet).length > 0) chrome.storage.local.set(toSet, finishInstall);
    else finishInstall();
  });

  // First run only: put a dot on the toolbar icon so the user looks at the popup
  // once. The default provider needs no key and works immediately, which is exactly
  // the trap — it is not a stable endpoint, so a user who never opens settings meets
  // its flakiness first and reads it as "broken". The popup carries the explanation
  // (see the setup note there); this is only what makes them open it.
  //
  // A DOT, not "!": the shipped default is a WORKING configuration, and a permanent
  // error badge on something that works is crying wolf. It clears the first time the
  // popup opens.
  //
  // This deliberately replaces an earlier attempt that called openOptionsPage() here.
  // That hijacks a tab at install time, and it is not a harmless one: it hung the
  // layout suite indefinitely, because loading the extension over CDP fires
  // onInstalled and the surprise tab derailed the harness. A side effect our own
  // automation cannot survive is the wrong mechanism, not a harness bug to paper over.
  //
  // Never on 'update', and wrapped — chrome.action is not guaranteed on every Safari
  // surface, and failing to show onboarding must never break the install.
  if (details && details.reason === 'install') {
    try {
      chrome.action.setBadgeText({ text: '•' });
      chrome.action.setBadgeBackgroundColor({ color: '#c67139' });
    } catch (_) { /* onboarding is best-effort */ }
  }
});

// ─── Proxy a transport fetch on request (domain-design §5.4 + §5.5) ─────────
//
// Two different callers need this, on two different browsers:
//   · Firefox (§5.4) applies the HOST PAGE's CSP to a content script's fetch, so a
//     provider the visited site does not allowlist cannot be reached from there at all.
//     Firefox therefore uses this path for EVERY request.
//   · Everywhere else (§5.5) a content script's fetch goes out AS THE PAGE, so an
//     endpoint that validates `Origin` refuses the OPTIONS preflight and the request
//     never leaves the browser. Those callers use this path only AFTER a direct fetch
//     has already failed.
//
// ⚠️ **This listener is registered unconditionally, and that is load-bearing.** It was
// once gated behind `IS_FIREFOX` on the theory that a Firefox-only handler made the
// Safari rule ("translation never depends on the background") true by construction.
// That was the wrong place to enforce it: 2026-08-19, §5.5's caller-side fallback
// shipped for Chrome and did nothing, because the message it sent had no listener —
// the settings page passed its self-check (an extension page is CORS-exempt) while
// every paragraph on a real page still failed. The invariant lives on the CALLER side,
// where `apiFetch` always tries direct first; registering a handler nobody calls costs
// nothing and creates no dependency.
const PROXY_TIMEOUT_MS = 20000;   // matches REQUEST_TIMEOUT_MS in translation-api.js

// BEL-257 纵深：内容层已经在 RequestShape.build 里 throw，这里是第二道。
// 一个 `bmg_` 额度令牌只能去本 flavor 的中继 host；其他任何 host 一律不 fetch。
// host 集合由调用方从**生成注册表**里取（translation-api → RequestShape.grantHosts），
// 所以这里不写死东京或境内主机 —— 换后端只改 backend.config.js。
function headerCarriesGrant(headers) {
  const h = headers || {};
  for (const k of Object.keys(h)) {
    const lk = String(k).toLowerCase();
    if (lk !== 'authorization' && lk !== 'x-api-key' && lk !== 'x-goog-api-key') continue;
    const v = String(h[k] == null ? '' : h[k]).trim().replace(/^bearer\s+/i, '');
    if (/^bmg_/i.test(v)) return true;
  }
  return false;
}
function hostOfUrl(url) {
  try { return new URL(String(url)).hostname.toLowerCase(); } catch (_) { return ''; }
}

{
  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    // 「在吗」探针。内容脚本用它在**发第一个请求之前**判断后台是否可达，从而选路
    // （domain-design §5.5）。为什么需要它：proxyFetch 的等待上限必须覆盖整个往返
    // （后台替调用方打完 API 才回话，20 秒量级），所以那个超时没法用来判断「worker
    // 是不是死了」——真死了的话每段都要干等 20 秒。探针是纯本地 IPC，毫秒级。
    if (msg && msg.action === 'ping') { sendResponse({ ok: true }); return; }
    if (!msg || msg.action !== 'proxyFetch') return;
    // 在 fetch 之前 fail-closed：bmg_ 只能去 relayHosts，去 relayHosts 也必须带 bmg_。
    const host = hostOfUrl(msg.url);
    const allowed = Array.isArray(msg.relayHosts)
      ? msg.relayHosts.map((h) => String(h || '').toLowerCase()).filter(Boolean) : [];
    const carriesGrant = headerCarriesGrant(msg.init && msg.init.headers);
    if (carriesGrant) {
      if (!host || allowed.indexOf(host) < 0) { sendResponse({ error: 'grant_token_wrong_endpoint' }); return; }
    } else if (host && allowed.indexOf(host) >= 0) {
      sendResponse({ error: 'key_owner_mismatch', code: 'key_owner_mismatch' });
      return;
    }
    (async () => {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), PROXY_TIMEOUT_MS);
      try {
        const r = await fetch(msg.url, Object.assign({}, msg.init, { signal: ctrl.signal }));
        // The body always travels as text; the caller parses. A non-2xx body is sent
        // too — that is where provider error messages live.
        sendResponse({
          ok: r.ok, status: r.status, statusText: r.statusText,
          retryAfterHeader: r.headers.get('retry-after'),
          text: await r.text(),
        });
      } catch (e) {
        // 名字与码必须跨 message 边界保留：代理自己的 20 秒 abort 是 AbortError，
        // 内容层据此把这次失败归成 timeout（BEL-247 / ACCEPT-6），而不是 network。
        sendResponse({ error: String((e && e.message) || e), name: (e && e.name) || '', code: (e && e.code) || '' });
      } finally {
        clearTimeout(timer);
      }
    })();
    return true;
  });
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.action === 'getSettings') {
    chrome.storage.local.get(null, (s) => sendResponse({ settings: s }));
    return true;
  }

  if (msg.action === 'setEnabled') {
    chrome.storage.local.set({ enabled: msg.value }, () => {
      if (sender.tab?.id) {
        chrome.action.setBadgeText({ text: msg.value ? 'ON' : '', tabId: sender.tab.id });
        chrome.action.setBadgeBackgroundColor({ color: '#c67139', tabId: sender.tab.id });
      }
      sendResponse({ ok: true });
    });
    return true;
  }

  if (msg.action === 'saveSettings') {
    chrome.storage.local.set(msg.settings, () => sendResponse({ ok: true }));
    return true;
  }

  if (msg.action === 'clearCache') {
    chrome.storage.local.get(null, (items) => {
      const cacheKeys = Object.keys(items || {}).filter(k => k.startsWith('tr:'));
      chrome.storage.local.remove(cacheKeys, () => sendResponse({ cleared: cacheKeys.length }));
    });
    return true;
  }
});

// ─── BEL-277: 内容脚本遥测改由 SW 代发 ──────────────────────────────────────
//
// 为什么：页面 CSP 的 `connect-src` 可以拦掉内容脚本的 fetch（宿主网页的一句话
// 就能让匿名用量整批丢）。事件本身没有凭证，但「发去哪儿」不能听调用方的 ——
// 一个被注入的页面若能借我们的 SW 发任意 URL，SW 就成了代理。所以：
//   · URL 必须逐字命中本 build 的 ingest 端点（origin + pathname 完全相等，
//     不允许 query/hash —— 端点本来就没有参数，带了就是别的东西）；
//   · body 必须 ≤64KB；
//   · 端点清单由 build 生成（content/providers.gen.js 旁的 telemetry-endpoints.json，
//     与 MT_TELEMETRY.url 同源）。SW 自己读它，不信任消息里的任何「允许列表」。
// 失败（非 2xx / 超时 / 不可达）返回 {ok:false}，内容脚本据此把批次放回队列。
const TELEMETRY_BODY_MAX = 64 * 1024;
const TELEMETRY_TIMEOUT_MS = 15000;
const TELEMETRY_ENDPOINTS_FILE = 'telemetry-endpoints.json';

function telemetryBytes(str) {
  let n = 0;
  for (let i = 0; i < str.length; i += 1) {
    const c = str.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c <= 0xdbff) { n += 4; i += 1; }
    else n += 3;
  }
  return n;
}

let ingestAllowFlight = null;
function ingestAllowlist() {
  if (ingestAllowFlight) return ingestAllowFlight;
  ingestAllowFlight = (async () => {
    try {
      const r = await fetch(chrome.runtime.getURL(TELEMETRY_ENDPOINTS_FILE));
      if (!r || !r.ok) return [];
      const data = await r.json();
      const list = data && Array.isArray(data.ingest) ? data.ingest : [];
      // 只接受 https 的绝对 URL；空清单 = fail closed（内容脚本保留队列）。
      return list.filter((u) => {
        try { return typeof u === 'string' && new URL(u).protocol === 'https:'; }
        catch (_) { return false; }
      });
    } catch (_) { return []; }
  })();
  return ingestAllowFlight;
}

function isAllowedIngestUrl(url, allow) {
  let u;
  try { u = new URL(String(url)); } catch (_) { return false; }
  if (u.protocol !== 'https:' || u.username || u.password || u.search || u.hash) return false;
  return (allow || []).some((raw) => {
    let a;
    try { a = new URL(String(raw)); } catch (_) { return false; }
    return a.protocol === 'https:' && u.origin === a.origin && u.pathname === a.pathname;
  });
}

// BEL-277 ①：SW 侧**结果计数 + 日志**。内容脚本失败会降级直连，但在 CSP 严格页上
// 直连也会被拦，事后只看「表里 0 行」分不清是没发、被拒、还是进了队列 —— 票面
// 就是这个形状。这里把每次 telemetrySend 的结局落成**纯数字**（与内容层的
// mtTelemetryDropped / mtTelemetryDirectFail 同一类本机诊断，不是遥测事件，不含
// 事件正文 / URL / 账号）：
//   mtSwTelemetrySent     2xx 送达的请求数
//   mtSwTelemetryErrors   失败的请求数（含被白名单/体限拒绝、非 2xx、超时）
//   mtSwTelemetryDropped  **确实没发出去**的请求数（白名单 / 体限 / 坏请求）
//   mtSwTelemetryLastError 最近一次失败码（仅错误名/状态，截 64 字符）
// 读改写串行化：并发的两次发送不能各读到旧值、都写成 1。
const TELEMETRY_STATS = {
  sent: 'mtSwTelemetrySent',
  errors: 'mtSwTelemetryErrors',
  dropped: 'mtSwTelemetryDropped',
  lastError: 'mtSwTelemetryLastError',
};
let telemetryStatsChain = Promise.resolve();
function telemetryStatsUpdate(patch) {
  const keys = Object.keys(patch || {});
  if (!keys.length) return Promise.resolve();
  const run = telemetryStatsChain.then(() => new Promise((resolve) => {
    let done = false;
    let timer = null;
    const finish = (cur) => {
      if (done) return;
      done = true;
      if (timer !== null) clearTimeout(timer);
      const next = {};
      for (const k of keys) {
        const v = patch[k];
        next[k] = typeof v === 'number' ? (Number(cur && cur[k]) || 0) + v : v;
      }
      try {
        const s = chrome.storage && chrome.storage.local;
        if (s && typeof s.set === 'function') s.set(next, () => {});
      } catch (_) {}
      resolve();
    };
    try {
      const s = chrome.storage && chrome.storage.local;
      if (!s || typeof s.get !== 'function') return finish({});
      // 回调不是靠得住的：Safari 的 storage 回调可能永远不来。计数不是发送路径，
      // 不能因此把后续计数一起钉死；500ms 后按「没读到旧值」继续写。
      timer = setTimeout(() => finish({}), 500);
      const ret = s.get(keys, (cur) => finish(cur || {}));
      if (ret && typeof ret.then === 'function') ret.then((cur) => finish(cur || {}), () => finish({}));
    } catch (_) { finish({}); }
  }), () => {});
  telemetryStatsChain = run.catch(() => {});
  return run;
}
function telemetrySwLog(level, message, detail) {
  try {
    const fn = console && console[level];
    if (typeof fn === 'function') fn.call(console, '[mt] telemetry sw ' + message, detail);
  } catch (_) {}
}
function telemetrySwFail(error, status, dropped) {
  const code = String(error || (status ? 'http_' + status : 'unknown')).slice(0, 64);
  const patch = { [TELEMETRY_STATS.errors]: 1, [TELEMETRY_STATS.lastError]: code };
  if (dropped) patch[TELEMETRY_STATS.dropped] = 1;
  telemetryStatsUpdate(patch);
  telemetrySwLog('warn', dropped ? 'dropped' : 'failed', { error: code, status: status || 0 });
}

async function handleTelemetrySend(msg) {
  const init = (msg && msg.init) || {};
  const body = init.body;
  if (typeof msg.url !== 'string' || typeof body !== 'string') {
    telemetrySwFail('bad_request', 0, true);
    return { ok: false, error: 'bad_request' };
  }
  if (telemetryBytes(body) > TELEMETRY_BODY_MAX) {
    telemetrySwFail('body_too_large', 0, true);
    return { ok: false, error: 'body_too_large' };
  }
  const allow = await ingestAllowlist();
  if (!isAllowedIngestUrl(msg.url, allow)) {
    telemetrySwFail('url_not_allowed', 0, true);
    return { ok: false, error: 'url_not_allowed' };
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TELEMETRY_TIMEOUT_MS);
  try {
    const r = await fetch(msg.url, Object.assign({}, init, { signal: ctrl.signal }));
    const out = { ok: !!(r && r.ok), status: (r && r.status) || 0 };
    // BEL-229：ingest 对非法事件仍回 HTTP 200，拒收信息只在 body 里。SW 只把
    // accepted / rejected 这一层契约带回内容脚本；发送与放行逻辑一个字都不改。
    if (r && r.ok && typeof r.json === 'function') {
      try {
        const data = await r.json();
        if (data && typeof data === 'object' && !Array.isArray(data)) {
          out.bodyPresent = true;
          if (Number.isInteger(data.accepted) && data.accepted >= 0) out.accepted = data.accepted;
          if (Array.isArray(data.rejected)) out.rejected = data.rejected;
        }
      } catch (_) {}
    }
    if (out.ok) {
      telemetryStatsUpdate({ [TELEMETRY_STATS.sent]: 1, [TELEMETRY_STATS.lastError]: '' });
      telemetrySwLog('info', 'sent', {
        status: out.status,
        accepted: Number.isInteger(out.accepted) ? out.accepted : null,
        rejected: Array.isArray(out.rejected) ? out.rejected.length : 0,
      });
    } else {
      telemetrySwFail('http_' + out.status, out.status, false);
    }
    return out;
  } catch (e) {
    const name = String((e && e.name) || (e && e.message) || e || 'fetch_failed');
    telemetrySwFail(name, 0, false);
    return { ok: false, error: name };
  } finally {
    clearTimeout(timer);
  }
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  // BEL-304：内容脚本的**每页一次**传输探测。只回答「SW 现在收不收得到消息」，
  // 立刻回、不做任何 I/O。iOS Safari 锁屏后 SW 会永久不可用 —— 那种情况下这条
  // 消息要么 lastError、要么回调不触发，内容脚本按 400ms 超时判本页直连。
  if (msg && msg.action === 'telemetryPing') { sendResponse({ ok: true }); return; }
  if (!msg || msg.action !== 'telemetrySend') return;
  handleTelemetrySend(msg).then(sendResponse, () => sendResponse({ ok: false, error: 'internal' }));
  return true;
});

// ─── BEL-303：内容脚本崩溃转发（新 action，校验 sender）────────────────────
// 内容脚本只发 { message, stack, code, filename }；**不**在这里把 payload.message
// 重新包成 Error —— 那会丢掉 Safari masked / 无栈的真实形状。MTCrash 用
// captureEvent + 原始 stack 字符串组事件，masked / stackless 打 tag 后仍上报。
// sender.id 必须是本扩展：网页直抛（伪造 sender）一律丢，且不触发任何 capture。
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || (msg.action !== 'crashReport' && msg.action !== 'crashFlush')) return;
  const mine = !!(chrome.runtime.id && sender && sender.id === chrome.runtime.id);
  if (!mine) { sendResponse({ ok: false, dropped: 'foreign_sender' }); return true; }
  if (typeof MTCrash === 'undefined' || !MTCrash) {
    sendResponse({ ok: false, dropped: 'no_crash_module' });
    return true;
  }
  if (msg.action === 'crashFlush') {
    MTCrash.flushRing().then((n) => sendResponse({ ok: true, flushed: n }), () => sendResponse({ ok: false }));
    return true;
  }
  const payload = msg.payload;
  if (!payload || typeof payload.message !== 'string') {
    sendResponse({ ok: false, dropped: 'bad_payload' });
    return true;
  }
  MTCrash.report(payload, 'extension').then((ok) => sendResponse({ ok: !!ok }), () => sendResponse({ ok: false }));
  return true;
});

// ─── BEL-440：Safari Web Extension 只读拉取宿主 App MTVault 快照 ─────────────
// 仅在存在 sendNativeMessage（Safari 扩展工程由 sync-app-assets 注入 nativeMessaging）
// 且本地尚未配置时执行一次性水合；Chrome/Firefox 无原生宿主时静默返回，零副作用。
function sendVaultNative() {
  try {
    if (typeof browser !== 'undefined' && browser && browser.runtime && typeof browser.runtime.sendNativeMessage === 'function') {
      return Promise.resolve(browser.runtime.sendNativeMessage('application.id', { type: 'vault-pull' }));
    }
  } catch (_) {}
  try {
    if (typeof chrome !== 'undefined' && chrome && chrome.runtime && typeof chrome.runtime.sendNativeMessage === 'function') {
      return new Promise((resolve, reject) => {
        try {
          chrome.runtime.sendNativeMessage('application.id', { type: 'vault-pull' }, (res) => {
            if (chrome.runtime && chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
            else resolve(res);
          });
        } catch (e) { reject(e); }
      });
    }
  } catch (_) {}
  return Promise.reject(new Error('native_unavailable'));
}

async function pullVaultSnapshotWithRetry() {
  const once = async () => {
    const res = await sendVaultNative();
    if (!res || typeof res !== 'object' || res.ok !== true) throw new Error('bad_vault_reply');
    return res;
  };
  try {
    return await once();
  } catch (e) {
    if (e && e.message === 'native_unavailable') return null;
    await new Promise((r) => setTimeout(r, 350));
    try { return await once(); } catch (_) { return null; }
  }
}

async function hydrateFromAppVault(reconcileOnly) {
  const keys = HOSTED_ONLY
    ? [...new Set([...HOSTED_SANITIZE_KEYS, 'targetLang', 'uiLang'])]
    : ['provider', 'apiKey', 'engineChosen', 'targetLang', 'uiLang'];
  const cur = await new Promise((res) => {
    try {
      chrome.storage.local.get(keys, (v) => res(v || {}));
    } catch (_) { res({}); }
  });
  if (HOSTED_ONLY) {
    const clean = hostedCleanPatch(cur);
    if (Object.keys(clean).length) {
      Object.assign(cur, clean);
      await new Promise((res) => chrome.storage.local.set(clean, res));
    }
  }
  const curKey = String(cur.apiKey || '').trim();
  const curIsGrant = isGrantTok(curKey);
  if (reconcileOnly) {
    if (!curIsGrant && !HOSTED_ONLY) return { ok: true, action: 'noop' };
    const snap = await pullVaultSnapshotWithRetry();
    if (!snap) return { ok: false, action: 'unavailable' };
    if (snap.empty) {
      if (curKey || cur.engineChosen) {
        await new Promise((res) => chrome.storage.local.set({ apiKey: '', apiKeyOwner: '', grantTail: '', engineChosen: false }, res));
      }
      return { ok: true, action: 'cleared' };
    }
    const nextKey = String((snap.secret && snap.secret.apiKey) || '').trim();
    const nextIsGrant = isGrantTok(nextKey);
    if (HOSTED_ONLY && !nextIsGrant) {
      return { ok: true, action: 'unchanged' };
    }
    if (nextKey && nextKey !== curKey && nextIsGrant) {
      const patch = {
        provider: 'grant',
        apiKey: nextKey,
        apiBaseUrl: '',
        apiModel: String((snap.nonSecret && snap.nonSecret.model) || ''),
        apiKeyOwner: 'grant',
        grantTail: String((snap.nonSecret && snap.nonSecret.grantTail) || '') || nextKey.slice(-8),
        engineChosen: true,
        vaultSyncedAt: Date.now(),
        vaultSource: 'app',
      };
      await new Promise((res) => chrome.storage.local.set(patch, res));
      return { ok: true, action: 'refreshed' };
    }
    return { ok: true, action: 'unchanged' };
  }
  const configured = HOSTED_ONLY ? curIsGrant : (!!curKey || !!cur.engineChosen);
  if (configured) return { ok: true, hydrated: false };
  const snap = await pullVaultSnapshotWithRetry();
  if (!snap || snap.empty || !snap.nonSecret || !snap.nonSecret.provider) return { ok: true, hydrated: false };
  const apiKey = String((snap.secret && snap.secret.apiKey) || '').trim();
  const isGrant = isGrantTok(apiKey);
  if (HOSTED_ONLY && !isGrant) return { ok: true, hydrated: false };
  const provider = isGrant ? 'grant' : String(snap.nonSecret.provider).trim();
  if (!provider || (provider !== 'google' && !apiKey)) return { ok: true, hydrated: false };
  const patch = {
    provider,
    apiKey,
    apiBaseUrl: isGrant ? '' : String(snap.nonSecret.baseUrl || ''),
    apiModel: String(snap.nonSecret.model || ''),
    apiKeyOwner: isGrant ? 'grant' : '',
    engineChosen: true,
    vaultSyncedAt: Date.now(),
    vaultSource: 'app',
  };
  if (isGrant) patch.grantTail = String(snap.nonSecret.grantTail || '') || apiKey.slice(-8);
  await new Promise((res) => chrome.storage.local.set(patch, res));
  return { ok: true, hydrated: true, provider };
}

try {
  if (chrome.runtime && chrome.runtime.onStartup && typeof chrome.runtime.onStartup.addListener === 'function') {
    chrome.runtime.onStartup.addListener(() => { hydrateFromAppVault(false).catch(() => {}); });
  }
} catch (_) {}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || msg.action !== 'vaultReconcileGrant') return;
  const mine = !!(chrome.runtime.id && sender && sender.id === chrome.runtime.id);
  if (!mine) { sendResponse({ ok: false, action: 'foreign_sender' }); return true; }
  hydrateFromAppVault(true).then(sendResponse, () => sendResponse({ ok: false, action: 'err' }));
  return true;
});
