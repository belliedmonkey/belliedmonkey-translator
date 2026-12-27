// translation-api.js — Unified, provider-agnostic translation transport.
// Runs in content script context. All fetch() calls are made here directly
// to avoid the Safari iOS service worker lifecycle bug.

var TranslationAPI = (() => {
  const memCache = new Map();
  const CACHE_TTL = 12 * 60 * 60 * 1000;
  const MAX_MEM_CACHE = 1000;
  const CACHE_KEY_PREFIX = 'tr:';

  const BASE_BACKOFF_MS = 500;
  const JITTER_MS = 400;
  const MAX_RETRIES = 3;
  // 翻译的缺省输出预算。用户可在引擎高级设置里改（reqMaxTokens，默认仍 2000，
  // 钳制 16–32000）。解析那条是 3000（notes.js）；听译校正是 budget: 512，
  // 两者都不走翻译上限。常数从 RequestShape 来，避免两处各写一个 2000。
  const MAX_OUT_TRANSLATION = (typeof RequestShape !== 'undefined'
    && RequestShape.DEFAULT_MAX_OUT_TRANSLATION)
    || 2000;

  // ─── Language display names ───────────────────────────────────────────
  const LANG_NAMES = {
    'zh-CN': '简体中文', 'zh-TW': '繁體中文', 'en': 'English',
    'ja': '日本語', 'ko': '한국어', 'fr': 'Français',
    'de': 'Deutsch', 'es': 'Español', 'ar': 'العربية',
    'pt': 'Português', 'ru': 'Русский', 'it': 'Italiano',
    'th': 'ไทย'
  };

  // ─── LLM system prompt (English — the lingua franca for LLM instructions,
  // works regardless of the target language). ───────────────────────────
  function buildSystemPrompt(targetLang) {
    const name = LANG_NAMES[targetLang] || targetLang;
    let prompt = `You are a professional translator. Translate the user's text into ${name}.
Rules:
1. Output ONLY the translation — no explanations, notes, or extra content.
2. Preserve the original formatting and line breaks.
3. Keep code, URLs, and well-known brand / product / company names unchanged, but
   DO translate ordinary words, place names, and loanwords (including katakana) —
   never leave foreign-script text untranslated.
4. Make the translation natural and fluent in the target language.`;
    // BEL-322：用户自定义提示词并入 system（人名、专名、文风）。默认空。
    // 不是开放任意 JSON 请求体；只追加到指令文本。
    const extra = (typeof RequestShape !== 'undefined' && RequestShape.prefs)
      ? String((RequestShape.prefs() || {}).reqTranslationPrompt || '').trim()
      : '';
    if (extra) {
      prompt += '\n\nAdditional instructions from the user (names, proper nouns, and style):\n' + extra;
    }
    return prompt;
  }

  // ─── Shared transport: timeout + uniform error (status + Retry-After) ──
  function parseRetryAfter(h) {
    if (!h) return null;
    const n = Number(h);
    if (!isNaN(n)) return n * 1000;
    const t = Date.parse(h);
    return isNaN(t) ? null : Math.max(0, t - Date.now());
  }

  // ─── Firefox: the host page's CSP applies to us (domain-design §5.4) ────
  //
  // Firefox subjects a content script's `fetch` to the CSP of the page it is injected
  // into; Chrome and WebKit exempt it. Measured 2026-08-06 on one Mac, same page and
  // same key: the page's CSP allowlist happened to contain some providers' hosts and
  // not the one in use — Safari translated 26/26 paragraphs, Firefox failed every one;
  // on a CSP-free page the same Firefox was perfect. Left alone, whether translation
  // works depends on which site the reader is on, and nothing the user can change
  // fixes it. (Hosts are deliberately not named here: this file ships in every flavor,
  // and the China bundle may not carry brand references — see build.js's gate.)
  //
  // Detection is a FACT about the runtime, not a UA string (§5.3 rule 2): Firefox is
  // the only browser whose extension URLs are `moz-extension://`.
  const IS_FIREFOX = (() => {
    try { return chrome.runtime.getURL('').indexOf('moz-extension://') === 0; } catch (_) { return false; }
  })();

  // 「后台在吗」——一次探针，按页缓存 (§5.5)。
  //
  // 选路以前是按运行时猜的（Safari 一律直连优先，因为它的 worker 锁屏后会永久
  // undefined）。用户 2026-08-19 裁定统一走后台优先，不再为锁屏留特例。直接删掉那个
  // 分支会留一个坑：proxyFetch 的等待上限必须覆盖**整个往返**（后台替我们打完 API 才
  // 回话，20 秒量级），所以它没法用来判断「worker 是不是死了」——真死了的话每段都要
  // 干等 20 秒，比按运行时猜还糟。
  //
  // 探针把这件事变成可测量的：问一句 ping，纯本地 IPC，毫秒级，1.5 秒还没回就当不可达。
  // 于是不必再猜是哪个浏览器、也不必再假设锁屏会不会发生——**问一次就知道**。
  // 结果按页缓存；proxy 出现传输级失败时作废，下一次请求重新问，所以它能自愈，不会
  // 变成又一个被一次偶发失败钉死的记忆。
  const PROBE_TIMEOUT_MS = 1500;
  let proxyProbe = null;
  function probeProxy() {
    if (proxyProbe) return proxyProbe;
    proxyProbe = (async () => {
      let timer = null;
      try {
        const r = await Promise.race([
          chrome.runtime.sendMessage({ action: 'ping' }),
          new Promise((resolve) => { timer = setTimeout(() => resolve(null), PROBE_TIMEOUT_MS); }),
        ]);
        return !!(r && r.ok);
      } catch (_) {
        return false;
      } finally {
        if (timer) clearTimeout(timer);
      }
    })();
    return proxyProbe;
  }

  // Same request from the background page, which no page's CSP can reach. A Response
  // cannot cross the message boundary, so the parts `apiFetch` actually reads are sent
  // and a minimal stand-in is rebuilt here — keeping ONE error shape for both paths.
  // The wait is bounded HERE, on the caller side, and that is not belt-and-braces:
  // `chrome.runtime.sendMessage` can simply never settle. On Safari iOS the worker is
  // permanently `undefined` after device lock and the call "fails silently" — no
  // rejection, no answer. An unsettled promise is the worst possible outcome, because
  // it is the 「翻译中…」-forever shape this file already carries one scar from (see
  // cacheGetStorage). The handler has its own timeout, but a dead worker never runs the
  // handler, so its timeout cannot help. Caught by layout fixture 12 (error-state-column)
  // when §5.5's fallback shipped without this: units stopped settling entirely.
  const proxyAnswerTimeoutMs = () => RequestShape.timeoutMs();
  async function proxyFetch(url, opts, timeoutMs) {
    const o = opts || {};
    let timer = null;
    const r = await Promise.race([
      chrome.runtime.sendMessage({
        action: 'proxyFetch', url,
        init: { method: o.method || 'GET', headers: o.headers, body: o.body },
        // BEL-257 纵深：后台转发前要判「header 里有 bmg_ 且 host 不是中继」。
        // 中继 host 由**本 flavor 的注册表**解析，不在 background.js 里写死东京/境内。
        relayHosts: RequestShape.grantHosts(),
      }),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('background did not answer in time')),
          timeoutMs || proxyAnswerTimeoutMs());
      }),
    ]).finally(() => { if (timer) clearTimeout(timer); });
    if (!r) throw new Error('background did not answer the proxied request');
    if (r.error) {
      const err = new Error(r.error);
      // 后台在 message 边界上只能传字段，Response/Error 都过不去。ABORT 的名字必须
      // 还原：上层靠 `name==='AbortError'` 把这次失败归成 timeout（BEL-247、ACCEPT-6），
      // 不然一个「代理超时」会被记成 network，还会被当成「换条路再发一次」的信号。
      if (r.name) err.name = r.name;
      if (r.code) err.code = r.code;
      if (r.name === 'AbortError') err.fromProxyTimeout = true;
      throw err;
    }
    return {
      ok: !!r.ok, status: r.status, statusText: r.statusText || '',
      // The RAW header travels, not a parsed number: parseRetryAfter() below is the
      // single place that interprets it, so the two paths cannot disagree about units.
      headers: { get: (h) => (String(h).toLowerCase() === 'retry-after' ? (r.retryAfterHeader || null) : null) },
      json: async () => JSON.parse(r.text || 'null'),
      text: async () => r.text || '',
    };
  }

  // A transport failure that never reached a status code. WebKit rejects a
  // cross-origin response with no `Access-Control-Allow-Origin` BEFORE any status is
  // visible to us — `fetch` throws a bare TypeError ("Load failed"), indistinguishable
  // from "host unreachable" unless we name it. Measured 2026-08-13 on the iOS
  // simulator (learning-design §9.4): the server had received and processed the
  // request, and the page still saw only a TypeError. speech-input.js has named this
  // since #130; the other three transports did not, so every CORS/DNS failure here
  // surfaced as the raw string "Load failed". `url` rides along because the settings
  // page echoes it — the single most useful fact when an endpoint is misconfigured.
  function transportError(e, url) {
    const err = new Error(String((e && e.message) || e));
    // 保留 name：BEL-247 / ACCEPT-6 要遥测仍能看见 `AbortError`（而不是被冲成
    // 泛泛的 Error）。`code` 仍是 timeout，分类与遥测的既有判据不变。
    if (e && e.name) err.name = e.name;
    // BEL-294/BEL-298：调用方主动取消（e.cancelled / e.code === 'cancelled'）与
    // 超时分码；取消不计 timeout。计时器自己 abort 的 AbortError 仍是 timeout。
    if (e && (e.cancelled === true || e.code === 'cancelled')) err.code = 'cancelled';
    else if (e && e.code === 'timeout') err.code = 'timeout';
    else err.code = (e && e.name === 'AbortError') ? 'timeout' : 'network';
    // ACCEPT-6：proxy 超时走的是「**保留原回退**」那一条 —— 名字还原成 AbortError
    // 之后，如果只看 code!=='network' 就不再回退直连，等于改了 BEL-114 的路由策略。
    // 这个标志让 apiFetchInner 仍然执行原来的回退，遥测同时拿到 AbortError。
    if (e && e.fromProxyTimeout) err.fromProxyTimeout = true;
    err.url = url;
    return err;
  }

  // ─── 一次请求，一条通路 (§5.5) ────────────────────────────────────────────
  //
  // 病因（2026-08-19 真机实测，企业网关）：内容脚本的 fetch 是**以当前网页的身份**发出
  // 的——`Origin` 是 en.wikipedia.org。带 Authorization + JSON body 属非简单请求，浏览器
  // 必须先发 OPTIONS 预检；网关看到陌生第三方来源回 403，于是 POST 根本没发出去，
  // `fetch` 抛裸 TypeError。DevTools 里的形状是成对的 `403 preflight` + `CORS error
  // fetch`，请求头写着「Provisional headers are shown」。
  //
  // 扩展后台没有这个问题：带 `host_permissions` 的 worker 发请求不受 CORS 约束，也不
  // 发预检。所以问题不是「能不能绕过去」，而是**先走哪条**。
  //
  // ── 为什么是「首选后台」而不是「直连失败再回退」 ──────────────────────────
  // 先直连再回退每段要付两趟往返：整页并发起跑时，第一批全都各撞一次注定失败的预检，
  // 用户直接感受到变慢。而且那个方案还需要记住「这个 origin 要走后台」，那份记忆就是
  // 第二个 bug 的来源——见下。首选后台则是**一次请求**，对宽松和严格的端点都一样快。
  //
  // ── 三条路线，判据是运行时事实而不是 UA (§5.3 rule 2) ────────────────────
  //   Firefox  → 只走后台，**不回退**。页面 CSP 会管住内容脚本的 fetch（§5.4），回退到
  //              直连会在无 CSP 的页面上成功、别处失败，重新引入站点相关的不确定性。
  //   Safari   → 直连优先，后台兜底。这是唯一 service worker 会在锁屏后永久 undefined
  //              的运行时，所以它必须保持「不依赖后台」，那条硬规矩一个字没动。
  //   其余     → 后台优先，直连兜底。一次请求，无预检。
  //
  // ── 只记住成功，永不记住失败 ─────────────────────────────────────────────
  // 上一版记过「这个 origin 两条路都不通」，结果被**一次偶发失败毒化**：MV3 的 worker
  // 在并发下偶尔来不及响应（正在唤醒或回收），那一次 sendMessage 失败就把整个 origin
  // 永久钉成 direct-only，之后每一段都跳过后台直接失败。症状正是「前面几段成功，后面
  // 全挂」。所以这份记忆只记**哪条路成功过**，永远不记「都不行」——失败是暂时的，
  // 成功才是关于这个端点的事实。
  const originRoute = new Map();   // origin → 'proxy' | 'direct'（只写成功过的那条）
  // 路由记忆按 origin 记（scheme + host），而参数表按 host 匹配 —— 两者取的都是
  // WireFormat.hostOf，免得「地址的哪一部分算数」在仓库里有两份实现。
  function originOf(url) {
    const h = WireFormat.hostOf(url);
    if (!h) return '';
    return (/^http:/i.test(String(url).trim()) ? 'http://' : 'https://') + h;
  }

  async function directFetch(url, opts, timeoutMs) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs || RequestShape.timeoutMs());
    try {
      return await fetch(url, Object.assign({}, opts, { signal: ctrl.signal }));
    } finally {
      clearTimeout(timer);
    }
  }

  // `diag` 是可选的诊断出参（设置页的「测试连接」传它）。放在这里而不是改返回值：
  // 返回值是 Response，四个适配器都在解它；而「走了哪条路」只有这一层知道。
  // 这次请求带了「真正的、用户自己的」key 吗。判据是头部**值非空**（RequestShape 空 key
  // 也会发 `Bearer `）且不是免费额度令牌（`bmg_` 前缀：中继会把上游 401 原样透传，那不是
  // 用户的 key 被拒，把人送去改一把不存在的 key 是错的方向）。免费 Google 通道不带任何
  // 头，所以它的 4xx 永远不会被判成 auth。
  function sentRealKey(opts) {
    const h = (opts && opts.headers) || {};
    for (const k of Object.keys(h)) {
      const v = String(h[k] == null ? '' : h[k]).trim();
      const lk = k.toLowerCase();
      if (lk === 'authorization') { if (/^bearer\s+\S/i.test(v) && !/^bearer\s+bmg_/i.test(v)) return true; continue; }
      if ((lk === 'x-api-key' || lk === 'x-goog-api-key') && v) return true;
    }
    return false;
  }

  // ── t1217u（2026-11-20）：每请求的变慢归因 ──────────────────────────────
  // 只发计数/枚举/毫秒：没有原文、提示词、响应正文、think 内容、token 值、key。
  // 非流式构建下 ttft_ms 不可观测 ⇒ 整键省略（不写 0）；think 一律 unknown，除非
  // provider 自己返回 reasoning token 计数（那时 think='reported' + think_tok）。
  const responseMeta = new WeakMap();
  function modelSlug(m) {
    return String(m == null ? '' : m).toLowerCase().replace(/[^a-z0-9_-]+/g, '_')
      .replace(/^_+|_+$/g, '').slice(0, 32);
  }
  function intOrNull(v) {
    return Number.isInteger(v) && v >= 0 && v < 1e10 ? v : null;
  }
  function tokenMetrics(parsed, chars, outText) {
    const u = (parsed && (parsed.usage || parsed.usageMetadata)) || null;
    const d = (u && (u.completion_tokens_details || u.output_tokens_details)) || null;
    const inTok = intOrNull(u && (u.prompt_tokens != null ? u.prompt_tokens
      : (u.input_tokens != null ? u.input_tokens : u.promptTokenCount)));
    const outTok = intOrNull(u && (u.completion_tokens != null ? u.completion_tokens
      : (u.output_tokens != null ? u.output_tokens : u.candidatesTokenCount)));
    const thinkTok = intOrNull(d && d.reasoning_tokens);
    if (inTok != null || outTok != null) {
      const m = { in_tok: inTok || 0, out_tok: outTok || 0, tok_src: 'provider',
        think: thinkTok != null ? 'reported' : 'unknown' };
      if (thinkTok != null) m.think_tok = thinkTok;
      return m;
    }
    const c = Number(chars) || 0;
    return { in_tok: Math.ceil(c / 4), out_tok: Math.ceil(String(outText || '').length / 4),
      tok_src: c ? 'estimate' : 'none', think: 'unknown' };
  }
  function emitTranslateReq(ctx, extra) {
    try {
      if (!ctx || !ctx.telemetry || !ctx.kind) return;
      if (typeof MTTelemetry === 'undefined' || !MTTelemetry || typeof MTTelemetry.track !== 'function') return;
      const p = {
        kind: ctx.kind, chars: ctx.chars, units: ctx.units, est_tokens: ctx.est_tokens,
        stream: 'none', think: 'unknown',
      };
      if (ctx.surface) p.surface = ctx.surface;
      if (ctx.attempt) p.attempt = ctx.attempt;
      if (Number.isInteger(ctx.queue_ms)) p.queue_ms = ctx.queue_ms;
      for (const k of Object.keys(extra || {})) {
        const v = extra[k];
        if (v === undefined || v === null || v === '') continue;
        p[k] = v;
      }
      MTTelemetry.track('translate_req', p);
    } catch (_) {}
  }

  // 这一次请求耗了多久（telemetry-design §3.11 A）。**只在这一处量**，和 `route` 一样
  // 挂在抛出的错误对象上 —— 这里是唯一知道「请求什么时候开始」的地方。
  //
  // 此前三个 onFail 各自拿会话起点减出一个 `ms`，于是同一列里混着「网页会话开了多久」
  // 「字幕会话开了多久」和一个写死的 0。读出来的 p50 是 962 秒，而客户端上限是
  // RequestShape.timeoutMs() 默认 20 秒 —— 那个数不可能对，却没人看得出来。
  // **一个量错的数比没有数更贵。**
  //
  // 连请求都没发的失败（no_base / unknown_provider 这类）走不到这里，因此**没有** ms，
  // 上层据此不发这个字段：缺席看得出来。
  async function apiFetch(url, opts, label, diag, timeoutMs, reqCtx) {
    const startedAt = Date.now();
    try {
      const resp = await apiFetchInner(url, opts, label, diag, timeoutMs);
      const meta = responseMeta.get(resp) || {};
      responseMeta.set(resp, Object.assign(meta, {
        startedAt, headersAt: Date.now(), timeoutMs, ctx: reqCtx || null,
      }));
      return resp;
    } catch (e) {
      const now = Date.now();
      if (e && typeof e === 'object' && !Number.isInteger(e.ms)) e.ms = now - startedAt;
      if (e && typeof e === 'object') {
        e.total_ms = Number.isInteger(e.ms) ? e.ms : now - startedAt;
        // 失败时没有响应头可读：net_ms 就只能是整段；recv_ms 缺席，不写 0。
        e.net_ms = e.total_ms;
        e.timeout_ms = timeoutMs;
        e.ctx = reqCtx || null;
        e.fallback = e.viaProxy ? 'route' : 'none';
      }
      throw e;
    }
  }

  async function apiFetchInner(url, opts, label, diag, timeoutMs) {
    // BEL-224：只给自家中继补匿名 install_id（`relayHeaders` 对 vendor URL 返回 {}），
    // 且必须在选路之前 —— 直连与后台代理拿到的是同一份 opts，两条路都覆盖。
    // 遥测不存在 / 关掉 / 取值失败都静默跳过：归因绝不能挡住翻译。
    // BEL-267：调用方若知道这次的真实功能面，就放在 opts.surface 里传进来；页面翻译
    // 没有枚举面（relay 的 SURFACES 不含 'page'），所以这里不猜，缺了就省略。
    if (typeof MTTelemetry !== 'undefined' && MTTelemetry && MTTelemetry.relayHeaders) {
      try {
        const extra = await MTTelemetry.relayHeaders(url, (opts && opts.surface) || '');
        if (extra && Object.keys(extra).length) {
          opts = Object.assign({}, opts, {
            headers: Object.assign({}, (opts && opts.headers) || {}, extra),
          });
        }
      } catch (_) {}
    }
    // surface 只是给 relayHeaders 的输入，不是 fetch 的选项：摘掉再选路，免得它被
    // 直连 fetch 当成未知 RequestInit 字段、或被原样塞进后台代理的消息里。
    if (opts && Object.prototype.hasOwnProperty.call(opts, 'surface')) {
      opts = Object.assign({}, opts);
      delete opts.surface;
    }
    let resp;
    let usedRoute = null;
    let usedFallback = 'none';
    const origin = originOf(url);
    // 已经成功过的那条优先；否则按运行时的默认顺序。
    const known = originRoute.get(origin);
    const proxyFirst = known ? known === 'proxy' : await probeProxy();

    if (IS_FIREFOX) {
      try { resp = await proxyFetch(url, opts, timeoutMs); usedRoute = 'proxy'; if (diag) diag.route = 'proxy'; }
      catch (e) { const e2 = transportError(e, url); e2.route = 'proxy'; throw e2; }
    } else {
      const first = proxyFirst
        ? { run: () => proxyFetch(url, opts, timeoutMs), tag: 'proxy' }
        : { run: () => directFetch(url, opts, timeoutMs), tag: 'direct' };
      const second = proxyFirst
        ? { run: () => directFetch(url, opts, timeoutMs), tag: 'direct' }
        : { run: () => proxyFetch(url, opts, timeoutMs), tag: 'proxy' };
      try {
        resp = await first.run();
        originRoute.set(origin, first.tag);
        usedRoute = first.tag;
        if (diag) diag.route = first.tag;
      } catch (e) {
        const firstErr = transportError(e, url);
        // `timeout` 说明请求确实出去了，只是没回来——换条路再发一遍只会把等待翻倍。
        // **例外（ACCEPT-6）**：fromProxyTimeout 是「后台替我们等超时」的那一条，
        // 它必须保留原来的「换直连再试一次」行为；只把遥测类别从 network 改成
        // timeout。超时数值与重试次数一个字都没改（BEL-114 不动）。
        if (firstErr.code !== 'network' && !firstErr.fromProxyTimeout) { firstErr.route = first.tag; throw firstErr; }
        if (first.tag === 'proxy') proxyProbe = null;   // 后台这次不灵，下次重新问
        try {
          resp = await second.run();
          originRoute.set(origin, second.tag);
          usedRoute = second.tag;
          usedFallback = 'route';
          if (diag) diag.route = second.tag;
        } catch (_) {
          if (second.tag === 'proxy') proxyProbe = null;
          // 两条都不通 ⇒ 报第一条的错，并标记我们已经替用户试过另一条，免得提示里
          // 再让他去查跨域——后台那条本来就不受跨域约束。**不写入 originRoute**：
          // 失败是暂时的，写进去就会毒化后面所有请求。
          firstErr.viaProxy = true;
          firstErr.route = first.tag;
          throw firstErr;
        }
      }
    }
    if (!resp.ok) {
      const raw = typeof resp.text === 'function' ? await resp.text().catch(() => '') : '';
      const said = serverSays(raw);
      const e = new Error(`${label} ${resp.status}: ${said || resp.statusText}`);
      e.status = resp.status;
      // 免费额度中继的具名错误（§8.10）。**必须在 code='http' 之前**，否则渲染器
      // 只会看到一个普通的 HTTP 错误，用户读到的是「服务端拒绝了这次请求」——
      // 而正确的那句话是「免费额度已用完，点这里看怎么继续」，带着出口。
      // 不可重试：额度用完了重试多少次都一样，只会把停机推迟到更晚、更混乱的时刻。
      const gcode = (typeof WireFormat !== 'undefined' && WireFormat.grantError)
        ? WireFormat.grantError(resp.status, raw) : '';
      // BEL-270 A completion: the relay's named errors predate this ticket, but four of
      // them are not in the DEPLOYED translate_fail enum. Map them here, at the source,
      // so every caller — not just the engine's classifyFail — hands on a code the
      // backend accepts. The three names that already are enum values pass through.
      if (gcode) {
        // BEL-440：同步自 App 的免费额度令牌若遇 401/403（如 App 已登出或撤销），
        // 交由背景页向原生 MTVault 复核一次（内容脚本绝不直接调 sendNativeMessage），
        // 若原生已清空则自愈清理过期令牌，避免 401 死循环。
        if (gcode === 'grant_invalid' || gcode === 'grant_revoked') {
          try {
            if (typeof chrome !== 'undefined' && chrome.runtime && typeof chrome.runtime.sendMessage === 'function') {
              chrome.runtime.sendMessage({ action: 'vaultReconcileGrant' }, () => { void (chrome.runtime && chrome.runtime.lastError); });
            }
          } catch (_) {}
        }
        e.code = relayGrantCode(gcode);
        // `busy` is the relay's 429; keep the retry-after semantics of that status
        // even if a relay/proxy wrapper ever reports it with a different status code.
        if (gcode === 'busy') e.status = 429;
        e.grant = true; e.retryable = false; e.url = url; e.serverMessage = said; e.route = usedRoute; throw e;
      }
      // key 被服务商拒绝（2026-09-10，第八期）：401/403 且请求带了用户自己的 key。与额度
      // 用完同一套停机 —— 5 天里 308 条 401 来自同一台机器，每个段落砸一次，界面上没有
      // 一个「key 被拒了」的出口。`halt` 是引擎停机位，`grant` 仍只给额度那一族。
      if ((resp.status === 401 || resp.status === 403) && sentRealKey(opts)) {
        e.code = 'auth'; e.halt = true; e.retryable = false; e.url = url; e.serverMessage = said; e.route = usedRoute; throw e;
      }
      // `code`/`url` are for the settings page's engine self-check: without a code it
      // fell through to the raw message, so a 404 never got the "the endpoint URL or
      // the model name is wrong" hint the learning engines already had.
      //
      // BEL-270: a relay 400 with a known `reason` gets its own code so the failure is
      // countable; a 400 without one stays `http`. Either way the error keeps status
      // 400 and is non-retryable — resending the same segment cannot fix a bad shape.
      // Deliberately NOT halt-worthy: one bad segment must not stop the page/document/
      // subtitle run, so these codes stay out of HALT_IMMEDIATE and carry no halt bit.
      const relayCode = resp.status === 400 ? relayBadCode(raw) : '';
      e.code = relayCode || 'http';
      if (resp.status === 400) e.retryable = false;
      e.url = url;
      // The server's OWN sentence, kept separate from `message` so the UI can show it
      // verbatim next to our hint. Withholding it was a real cost: a gateway rejecting
      // `max_tokens` / `temperature` for a newer model answers 400 with a sentence
      // naming the exact parameter, and we replaced
      // that with 「服务端拒绝了这次请求」—— which sends the user hunting the URL and
      // the key, the two things that were already right (2026-08-18 真机).
      e.serverMessage = said;
      e.route = usedRoute;
      e.retryAfter = parseRetryAfter(resp.headers.get('retry-after'));
      throw e;
    }
    responseMeta.set(resp, { route: usedRoute || '', fallback: usedFallback });
    return resp;
  }

  // What the server said, out of a body we do not control the shape of. Four shapes
  // in the wild: `{error:{message}}`, `{error:"…"}`, `{message}`, `{detail}` — plus
  // gateways that answer HTML or plain text, which is why this takes TEXT, not JSON.
  // A non-JSON body used to be dropped entirely (`resp.json().catch(() => ({}))`),
  // and a reverse proxy's "upstream connect error" is exactly the sentence you need.
  const SERVER_MSG_MAX = 300;
  // 网关会**层层转发**上游的错误，每一层都把下一层整个塞进自己的 `message` 字符串里。
  // 2026-08-20 真机拿到的那条是三层：外层 `{object,error:{message,code}}`，里面是
  // 一段 JSON 文本，再里面又是一段。不拆的话「服务端原话」就是一坨转义反斜杠，而且
  // ——当初更要命的是——**拿去做字段匹配的也是那坨**：真正的字段名 `temperature` 排在
  // 第 100 个字符，网关的 trace_id 再长一点就会被 300 字符上限截掉，于是那套试探性协商
  // 既不报错也不触发。#159 把协商整个换成了查表，那个赌局不复存在；剥壳留下来是因为
  // 用户仍然要读这句话 —— 现在它是「服务端说了什么」的唯一出口，而不是自动重试的燃料。
  const UNWRAP_MAX = 4;
  function pickMessage(d) {
    const err = d && d.error;
    let m = (err && typeof err === 'object' && err.message)
      || (typeof err === 'string' && err)
      || (d && d.message) || (d && d.detail) || '';
    if (m && typeof m !== 'string') m = JSON.stringify(m);
    return m || '';
  }
  function serverSays(bodyText) {
    const raw = String(bodyText == null ? '' : bodyText).trim();
    if (!raw) return '';
    let msg = '';
    try {
      let d = JSON.parse(raw);
      msg = pickMessage(d);
      // 剥壳：只要取出来的还是一段 JSON，就再取一层。上限 4 层,免得畸形输入把这里
      // 变成一个循环。
      for (let i = 0; i < UNWRAP_MAX; i++) {
        const t = String(msg).trim();
        if (!(t.startsWith('{') || t.startsWith('['))) break;
        let inner;
        try { inner = JSON.parse(t); } catch (_) { break; }
        const deeper = pickMessage(inner);
        if (!deeper) break;
        msg = deeper;
      }
    } catch (_) {
      // Not JSON. Strip tags so an HTML error page collapses to its text, and let the
      // length cap below deal with whatever is left.
      msg = raw.replace(/<[^>]*>/g, ' ');
    }
    msg = String(msg || '').replace(/\s+/g, ' ').trim();
    return msg.length > SERVER_MSG_MAX ? msg.slice(0, SERVER_MSG_MAX) + '…' : msg;
  }

  // BEL-571: scrub query-string tokens, Bearer headers, and vendor/grant keys
  // for user-facing/diagnostic logging without breaking BEL-284 raw serverSays().
  function sanitizeError(raw, opts) {
    if (typeof UpstreamCooldown !== 'undefined' && UpstreamCooldown && typeof UpstreamCooldown.sanitizeUpstreamError === 'function') {
      return UpstreamCooldown.sanitizeUpstreamError(raw, opts);
    }
    const stripUrls = !opts || opts.stripUrls !== false;
    let out = String(raw == null ? '' : raw);
    if (stripUrls) out = out.replace(/https?:\/\/[^\s"'<>]+/gi, '[url]');
    else out = out.replace(/(https?:\/\/[^\s"'<>?]+)\?[^\s"'<>]+/gi, '$1?[redacted]');
    return out
      .replace(/([?&](?:key|api_key|apikey|token|access_token|secret)=)[^&\s"'<>]+/gi, '$1[redacted]')
      .replace(/\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi, 'Bearer [redacted]')
      .replace(/\b(?:sk-or-v1-|sk-proj-|sk-|bmg_|AIza)[A-Za-z0-9._-]{4,}/g, '[redacted-key]');
  }

  function isOutputTruncated(d) {
    if (!d || typeof d !== 'object') return false;
    if (typeof RequestShape !== 'undefined' && RequestShape.starvedByReasoning && RequestShape.starvedByReasoning(d)) {
      return true;
    }
    const c = d.choices && d.choices[0];
    if (c && c.finish_reason === 'length') return true;
    if (d.stop_reason === 'max_tokens') return true;
    if (d.status === 'incomplete') return true;
    if (d.incomplete_details && d.incomplete_details.reason === 'max_output_tokens') return true;
    return false;
  }

  async function callChatAPI(o) {
    const ctx = o.ctx || null;
    const init = {
      method: 'POST', headers: o.headers, body: JSON.stringify(o.body),
    };
    // BEL-267：surface 只给 relayHeaders() 读（中继记账的 props.surface），不是
    // RequestInit 的一部分 —— apiFetchInner 在补完头之后会把它摘掉再发请求。
    if (o.surface) init.surface = o.surface;
    const resp = await apiFetch(o.url, init, o.label, o.diag, o.timeoutMs, ctx);
    const meta = responseMeta.get(resp) || {};
    // 正文按 text 读再 parse，而不是 resp.json()：apiFetch 的错误分支也这么读，两边
    // 保持一致，且畸形正文抛的是我们能定位的 SyntaxError 而不是 fetch 内部的。
    const bodyStart = Date.now();
    const bodyText = await resp.text();
    const bodyMs = Date.now() - bodyStart;
    let parsed;
    try { parsed = JSON.parse(bodyText); }
    catch (err) {
      if (err && typeof err === 'object') {
        err.total_ms = Date.now() - (meta.startedAt || bodyStart);
        err.net_ms = meta.headersAt ? meta.headersAt - (meta.startedAt || 0) : undefined;
        err.recv_ms = bodyMs; err.route = meta.route || ''; err.fallback = meta.fallback || 'none';
        err.ctx = ctx;
      }
      throw err;
    }
    const out = String(o.extract(parsed) || '').trim();
    const tm = tokenMetrics(parsed, ctx && ctx.chars, out);
    const truncated = isOutputTruncated(parsed);
    // HTTP 200 + 空正文 = 服务端没意见，是我们要的东西没拿到。其中有一种必须单独说：
    // 推理模型把整个输出预算烧在思考上，一个字都没吐。它长得像「网络不好，再试一次」，
    // 但重试**永远**同样失败（同样的输入、同样的预算、同样的思考）。实测 2026-08-20：
    // gpt-5-mini 对一段 870 字的正文烧掉全部 2000 预算、耗时 27.8 秒、正文 0 字。
    // 具名之后用户至少知道要去调哪个旋钮，而不是把「点此重试」点到天荒地老。
    if (!out && truncated) {
      // **这里不做 i18n。** 这个文件对 TranslationCore 零依赖，而它有一个不显然的理由：
      // `options.html` 加载 translation-api.js 却**不**加载 translation-core.js，所以在
      // 设置页调 TranslationCore.t 会抛 ReferenceError —— 一个本该说人话的错误，变成
      // 一句 "TranslationCore is not defined"。（这正是 1.6.1 发版前最后一次真端点
      // 复验抓到的，代价是我自己在 #160 里破坏了这条不变量。）
      //
      // 文案由显示层给：设置页有 engineTestReason() 那张 code→文案表（带 i18n），
      // 页面上的失败提示则是固定的 msg_translate_failed_retry，从不显示 message。
      // 所以这里只负责把**事实**带出去：code + 一句英文兜底。
      const e = new Error(`${o.label}: the model spent its entire output budget on reasoning`
        + ' and returned no translation');
      e.status = 0;
      e.code = 'reasoning_starved';
      e.retryable = false;
      e.total_ms = Date.now() - (meta.startedAt || bodyStart);
      e.net_ms = meta.headersAt ? meta.headersAt - (meta.startedAt || 0) : undefined;
      e.recv_ms = bodyMs; e.route = meta.route || ''; e.fallback = meta.fallback || 'none';
      e.ctx = ctx; e.metrics = tm;
      throw e;
    }
    // PROD-Q1-02 (BEL-429)：HTTP 200 + 非空正文但触发输出上限（finish_reason=length /
    // stop_reason=max_tokens / status=incomplete）意味着尾段被服务端截断。不得静默返回
    // 残缺译文或写入 12 小时缓存；显式抛不可重试错误，由调用方分块重译或具名报错。
    if (out && truncated) {
      const e = new Error(`${o.label}: response was truncated at output token limit`);
      e.status = 0;
      e.code = 'output_truncated';
      e.truncated = true;
      e.partial = out;
      e.retryable = false;
      e.total_ms = Date.now() - (meta.startedAt || bodyStart);
      e.net_ms = meta.headersAt ? meta.headersAt - (meta.startedAt || 0) : undefined;
      e.recv_ms = bodyMs; e.route = meta.route || ''; e.fallback = meta.fallback || 'none';
      e.ctx = ctx; e.metrics = tm;
      throw e;
    }
    emitTranslateReq(ctx, Object.assign({
      provider: o.provider || '', model: modelSlug(o.model), result: 'ok',
      total_ms: Date.now() - (meta.startedAt || bodyStart),
      net_ms: meta.headersAt ? meta.headersAt - (meta.startedAt || 0) : undefined,
      recv_ms: bodyMs, fallback: meta.fallback || 'none', route: meta.route || '',
    }, tm));
    return out;
  }

  // ─── Provider adapters (all go through apiFetch → uniform error/timeout) ─
  async function translateGoogle(text, targetLang, ctx) {
    if (typeof window !== 'undefined' && window.MT_HOSTED_ONLY === true) {
      const e = new Error('google translation is disabled in App Store hosted-only build');
      e.status = 0; e.code = 'unknown_provider'; e.retryable = false;
      throw e;
    }
    const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=${encodeURIComponent(targetLang)}&dt=t&q=${encodeURIComponent(text)}`;
    const resp = await apiFetch(url, {}, 'Google', undefined, undefined, ctx);
    const meta = responseMeta.get(resp) || {};
    const bodyStart = Date.now();
    const data = await resp.json();
    const bodyMs = Date.now() - bodyStart;
    const out = data[0].map(c => c[0]).join('');
    const tm = tokenMetrics(null, ctx && ctx.chars, out);
    emitTranslateReq(ctx, Object.assign({
      provider: 'google', model: '', result: 'ok',
      total_ms: Date.now() - (meta.startedAt || bodyStart), recv_ms: bodyMs,
      net_ms: meta.headersAt ? meta.headersAt - (meta.startedAt || 0) : undefined,
      fallback: meta.fallback || 'none', route: meta.route || '',
    }, tm));
    return out;
  }

  // Provider config comes from the build-time registry (window.MT_PROVIDERS,
  // generated per flavor from build/providers.config.js). Transport is keyed by
  // request FORMAT, not by vendor: 'chat-compat' = the Chat Completions request
  // shape; 'responses-compat' = the Responses shape. Brand-free on purpose so
  // a China build carries no vendor brand strings (App Store Guideline 5).
  // 三个 helper 现在都转调 content/engine-state.js —— 归一化只剩一份实现。
  // 原因见那个文件的文件头：归一化与否在一个注册表不认识的 id 上会给出**相反**的结论，
  // 而扩展里曾经有四份各自为政的判据。
  const providerById = (id) => EngineState.byId(id);

  // 「本次构建的默认引擎」只有一个来源:注册表的第一条。
  //
  // 2026-08-22 之前它被硬写成 'google' 抄在六个地方(background.js 的 DEFAULT_SETTINGS
  // 加四个内容适配器各一份 `s.provider || 'google'`),而 google 的 flavors 是
  // ['global'] —— 中国版里那个 id 根本不存在。每一份拷贝都是一个不再跟着注册表走的
  // 消费者,这正是 §7 那条「注册表之外永不复述」要防的东西。popup/options 早就是
  // 从注册表取的,内容层漏了。
  const defaultProvider = () => EngineState.defaultId();

  // 存储里的 id 本次构建不认识 ⇒ 回落到默认。**返回值与入参不同就是「需要自愈」的信号**,
  // 调用方据此把存储改正,免得设置页显示的和运行时用的不是一回事(下拉里没有那一项时
  // 浏览器会强制显示成第一项,而存储原样不动 —— 界面写着 A、实际发的是 B)。
  const resolveProvider = (id) => EngineState.resolve(id);

  // The endpoint is used EXACTLY as stored — no path is appended, ever, under any
  // condition. See content/wire-format.js.
  function callProvider(provider, text, targetLang, apiKey, baseUrl, model, diag, surface, ctx) {
    const p = providerById(provider);
    // 认识的 google 引擎才走 google。**不认识的 id 一律具名报错,绝不静默兜底。**
    //
    // 这里原来是 `if (!p || p.type === 'google')` —— 任何本 flavor 注册表里没有的 id
    // 都会掉进 translateGoogle。2026-08-22 真机实测:中国版的默认 `provider: 'google'`
    // 在它自己的注册表里不存在,于是一份没填任何 Key 的中国版把 38 段译文翻了出来,
    // 输出与直接打 translate.googleapis.com 的返回逐字相同;而设置页因为下拉里没有
    // google 这个选项,显示的是 DeepSeek。**界面与运行时说的不是一回事**,且国内那条
    // 地址不通,每段要等满超时——「翻译中…」不动的形状。
    //
    // 默认值那一头已经由 build.js 的 defaultProviderGate 堵死;这里堵的是另一头:
    // 任何来路的未知 id(旧版本遗留、同步过来的、手改存储的)都必须**可见地失败**。
    if (p && p.type === 'google') return translateGoogle(text, targetLang, ctx);
    if (!p) {
      const e = new Error(`unknown provider: ${provider}`);
      e.status = 0; e.code = 'unknown_provider';
      // 不可重试。没有 status 的错误默认按「瞬时」处理，那条兜底对 transportError 是对的，
      // 对这里是灾难：引擎 id 不认识，重试一万次还是不认识。2026-08-22 真机实测——34 段
      // 的页面要 **70 秒** 才把失败显示出来（34 段 × 3 次重试 ÷ 并发 5 × 3.4 秒 ≈ 69 秒），
      // 用户看到的是一分钟的「翻译中…」。同一份文件里已经为「推理吃光预算」写过这条理由。
      e.retryable = false;
      throw e;
    }
    const url = WireFormat.resolveEndpoint(baseUrl, p);
    if (diag) diag.url = url;
    if (!url) { const e = new Error(`${p.label || provider}: missing endpoint URL`); e.status = 0; e.code = 'no_base'; e.retryable = false; throw e; }
    // Registry `type` is the default shape; the address refines it (domain-design §7).
    // 三个 adapter 塌成一次调用：请求体长什么样由 request-shape.js 一处决定，
    // 翻译与解析两条链路从此共用同一份实现（原来是两份逐字重复的）。
    // 模型也参与形状判定：翻译专用模型（qwen-mt 家族）与普通对话模型共用同一个地址，
    // 地址区分不了它们（domain-design §7 第三条声明）。
    const mdl = model || p.defaultModel;
    const fmt = WireFormat.formatFor(url, p.type, mdl);
    const req = RequestShape.build(fmt, {
      url, apiKey, model: mdl,
      // 自定义参数按引擎条目存，所以要把引擎 id 带进去。为 A 网关写的字段不该在
      // 切到 B 引擎时跟着发出去。
      providerId: provider,
      // BEL-257：凭证守卫要的三件事。needsKey 从注册表来（不是「key 空就拦」——
      // 本地语音端点合法地不要 key）；owner 来自 apiKeyOwner 这条 flow key。
      needsKey: EngineState.needsKey({ provider }),
      keyOwner: RequestShape.ownerOf('chat'),
      system: buildSystemPrompt(targetLang), user: text,
      // translate-compat 用它替代提示词里的目标语言；别的形状忽略它。
      targetLang,
      budget: MAX_OUT_TRANSLATION,
      // BEL-320：只有翻译路径带这个意图。听译校正 / 识图 / 语种探测走 listenPass
      // 或 ocr，不关、不降档推理，也不改 budget: 512。
      intent: 'translate',
    });
    // 「这次按哪一行表发的、实际发了哪些字段」—— 设置页与 verify-provider 都要它。
    // 没有这两行的话，「我们发了什么」又只能靠读源码或抓包去猜。
    if (diag) { diag.paramRow = req.caps.id; diag.bodyKeys = Object.keys(req.body); }
    return callChatAPI({ diag, url, headers: req.headers, body: req.body,
      label: p.label || provider, extract: req.extract, surface: surface || '',
      provider, model: mdl, ctx });
  }

  // ─── Cache helpers ────────────────────────────────────────────────────
  function cacheGet(key) {
    const m = memCache.get(key);
    if (m && Date.now() - m.ts < CACHE_TTL) return m.v;
    return null;
  }

  function cacheSet(key, value) {
    if (memCache.size >= MAX_MEM_CACHE) memCache.delete(memCache.keys().next().value);
    memCache.set(key, { v: value, ts: Date.now() });
    try { chrome.storage.local.set({ [CACHE_KEY_PREFIX + key]: { v: value, ts: Date.now() } }); } catch (_) {}
  }

  // The `try` must wrap the CALLBACK BODY, not just the call. That distinction was
  // worth a whole afternoon: on Safari iOS this callback arrives with `res`
  // undefined, `res[...]` threw inside the callback, and the surrounding try/catch —
  // which only covers the synchronous `get()` call — never saw it. So `resolve` was
  // never reached and THE PROMISE NEVER SETTLED. `translate()` awaits this before it
  // ever fetches, so the symptom was: no request, no timeout (AbortController never
  // got involved), no error, and every unit pinned at 「翻译中…」 forever. Removing
  // the Google fallback changed nothing, because the retry loop was never reached
  // either.
  //
  // Two rules this encodes, both cheap and both learned the expensive way:
  //   · a promise executor must settle on EVERY path, including a throwing callback;
  //   · never dereference what a browser API hands a callback — Safari passes
  //     undefined where Chrome passes {} (same root cause as options.js init).
  // 2026-08-29 追加：上面那条疤只修了「回调带 undefined 进来」，没修「**回调根本
  // 不来**」——内层 try 对后者无能为力，因为它压根没执行。真机复现（全新 iPhone、
  // 刚授权完扩展）：整页永远停在「翻译中…」，控制台干净。改走 RequestShape.storageGet，
  // 那里有截止时间；超时 = 「没读到缓存」= 照常发请求，安全方向。
  async function cacheGetStorage(key) {
    const res = await RequestShape.storageGet([CACHE_KEY_PREFIX + key], {});
    try {
      const entry = (res || {})[CACHE_KEY_PREFIX + key];
      if (entry && Date.now() - entry.ts < CACHE_TTL) return entry.v;
    } catch (_) { /* 畸形条目 = 没缓存 */ }
    return null;
  }

  // ─── Concurrency queue ────────────────────────────────────────────────
  let inFlight = 0;
  const queue = [];

  function enqueue(fn) {
    return new Promise((resolve, reject) => { queue.push({ fn, resolve, reject }); drain(); });
  }
  function drain() {
    // 每轮重读：调高立刻生效。调低无法抢占已经在飞的请求 —— 那点写在设置页的 hint 里。
    while (inFlight < RequestShape.maxConcurrent() && queue.length > 0) {
      const { fn, resolve, reject } = queue.shift();
      inFlight++;
      fn().then(resolve, reject).finally(() => { inFlight--; drain(); });
    }
  }

  // BEL-270: the relay answers a request-shape failure with 400 and keeps
  // `error: 'bad_request'` exactly as before; it adds a machine `reason`. Only these
  // four values name a translate_fail code. Anything else (absent reason, older relay,
  // a gateway's own 400) keeps the existing generic `http` + status 400 path.
  const RELAY_BAD_REASONS = Object.freeze({
    json_syntax: 'relay_bad_json',
    messages_json: 'relay_bad_messages',
    audio_decode: 'relay_bad_audio',
    input_invalid: 'relay_bad_input',
  });
  function relayBadCode(raw) {
    try {
      const d = JSON.parse(String(raw == null ? '' : raw));
      const reason = d && typeof d === 'object' && typeof d.reason === 'string' ? d.reason : '';
      return RELAY_BAD_REASONS[reason] || '';
    } catch (_) { return ''; }
  }

  // BEL-270 A completion: the relay's named errors are a closed set, and only names
  // already in the deployed translate_fail enum may leave apiFetch. `grant_revoked`
  // and `grant_invalid` are the existing `auth` family; a relay misconfiguration is
  // the pool-unavailable family; `busy` is the existing `http` + status 429. The
  // remaining three are already enum values and stay byte-identical. Unknown names
  // fall back to `http` rather than leaking a name the backend would reject.
  const RELAY_GRANT_CODES = Object.freeze({
    credit_exhausted: 'credit_exhausted',
    grant_unavailable: 'grant_unavailable',
    model_not_allowed: 'model_not_allowed',
    grant_revoked: 'auth',
    grant_invalid: 'auth',
    grant_misconfigured: 'grant_unavailable',
    busy: 'http',
  });
  function relayGrantCode(name) {
    return RELAY_GRANT_CODES[name] || 'http';
  }

  // ─── Public translate (uniform retry: backoff honors Retry-After + jitter;
  // final fallback to Google for non-google providers). Applies to ALL providers. ─
  // 可重试 = 网络/超时（瞬时），或服务端明说「稍后再来」（408/429/5xx）。
  // 没有 status 的错误一律当可重试：那是 transportError 那一类，本来就是瞬时的。
  function isRetryable(err) {
    // 显式否决优先于一切。「没有 status ⇒ 当作瞬时错误」这条兜底对 transportError 是对的，
    // 但对「推理吃光预算」是灾难：同样的输入、同样的预算、同样的思考，重试必然同样失败，
    // 而每一次都要再烧一次完整的推理时间（实测单次 27.8 秒）。用户等的是失败的三倍。
    if (err && err.retryable === false) return false;
    const s = err && err.status;
    if (!s) return true;
    if (s === 408 || s === 429) return true;
    return s >= 500;
  }

  // 缓存键必须包含**端点与模型**，不只是引擎 id。`custom_chat` 这个 id 下，地址和模型
  // 才是「哪个模型在回答」的全部信息——只按 id 记，把同一个 id 的两套配置当成同一个东西：
  // 用户把地址从 /chat/completions 改成 /v1/responses、或者换个模型，12 小时内拿到的
  // 仍然是旧配置的译文，而界面上没有任何迹象。2026-08-19 实测就是这样：换完地址点
  // 「测试连接」，1ms 返回「通了」，一个请求都没发出去。
  function cacheKey(provider, targetLang, baseUrl, model, text) {
    return `${provider}:${baseUrl || ''}:${model || ''}:${targetLang}:${text}`;
  }

  // opts.noCache —— 「测试连接」用。一个不发请求的连通性测试是**有害的**，不是省事：
  // 它会在端点其实是坏的时候报「通了」。所以自检读写都绕开缓存，宁可慢几秒。
  async function translate(text, targetLang, provider, apiKey, baseUrl, model, opts) {
    if (!text || text.trim().length < 2) return text;
    // 高级参数要在读缓存与入队之前就位 —— 并发上限也来自它。已读过则立即 resolve。
    await RequestShape.ready();
    const noCache = !!(opts && opts.noCache);
    const key = cacheKey(provider, targetLang, baseUrl, model, text);

    if (!noCache) {
      const mem = cacheGet(key);
      if (mem) return mem;
      const stored = await cacheGetStorage(key);
      if (stored) { memCache.set(key, { v: stored, ts: Date.now() }); return stored; }
    }

    // t1217u：每请求上下文。只有显式 opts.telemetry 的调用才发 translate_req；
    // OCR / listenPass / translate-fill / engine-test / onboarding try 都不带，避免混入。
    const surface = String((opts && opts.surface) || '');
    const kind = String((opts && opts.kind) || (surface === 'doc' ? 'doc'
      : (surface === 'quick' ? 'quick'
        : ((surface === 'web_caption' || surface === 'listen' || surface === 'live_caption') ? 'subtitle' : 'page'))));
    const chars = String(text || '').length;
    const ctx = {
      telemetry: !!(opts && opts.telemetry), kind, surface, chars, units: 1,
      est_tokens: Math.ceil(chars / 4), queue_ms: 0, attempt: 1,
    };
    const queuedAt = Date.now();
    const emitFail = (err) => {
      if (!ctx.telemetry) return;
      const p = providerById(provider) || {};
      const tm = (err && err.metrics) || tokenMetrics(null, ctx.chars, '');
      const extra = Object.assign({
        provider, model: modelSlug(model || p.defaultModel), result: 'fail',
        queue_ms: ctx.queue_ms, fallback: (err && err.fallback) || 'none',
        route: (err && err.route) || '',
      }, tm);
      if (err && Number.isInteger(err.total_ms)) extra.total_ms = err.total_ms;
      else if (err && Number.isInteger(err.ms)) extra.total_ms = err.ms;
      if (err && Number.isInteger(err.net_ms)) extra.net_ms = err.net_ms;
      if (err && Number.isInteger(err.recv_ms)) extra.recv_ms = err.recv_ms;
      if (err && Number.isInteger(err.timeout_ms)) extra.timeout_ms = err.timeout_ms;
      if (err && typeof err.code === 'string') extra.code = err.code;
      if (err && Number.isInteger(err.status) && err.status > 0) extra.status = err.status;
      emitTranslateReq(ctx, extra);
    };

    const maxRetries = (opts && Number.isInteger(opts.maxRetries) && opts.maxRetries >= 1)
      ? opts.maxRetries
      : MAX_RETRIES;
    const result = await enqueue(async () => {
      ctx.queue_ms = Date.now() - queuedAt;
      let retries = 0;
      while (retries < maxRetries) {
        try {
          return await callProvider(provider, text, targetLang, apiKey, baseUrl, model, opts && opts.diag,
            surface, ctx);
        } catch (err) {
          retries++;
          ctx.attempt = retries;
          if (retries >= maxRetries) {
            // NO SILENT FALLBACK. This used to hand a failed provider off to the free
            // Google endpoint, and the cost of that was three separate things:
            //
            //  1. It made a broken key invisible. A wrong, expired or never-saved key
            //     produced a plausible translation, so the user was quietly moved onto
            //     the unstable path the onboarding note warns them away from — with no
            //     signal that their own engine was never used.
            //  2. It defeated verification-spec §0, which forbids verifying on the free
            //     Google endpoint precisely because it is not a stable baseline. The
            //     rule cannot hold if the product routes there by itself: a verifier
            //     configures DeepSeek, sees output, and is reading Google.
            //  3. It swallowed the real error. Found while chasing a Safari iOS hang
            //     that showed 「翻译中…」 forever — the fallback meant nothing anywhere
            //     ever reported what had actually failed.
            //
            // Failing loudly is also what domain-design §9.1 law 2 requires of a
            // surface the user turned on: the 'error' state renders 「翻译失败 —
            // 点击重试」 with a working retry. Google remains selectable AS an engine;
            // it is no longer a silent understudy for the one you picked.
            emitFail(err);
            throw err;
          }
          // 重试只对**可能自己好起来**的失败有意义。这个循环原来对任何错误都退避重试
          // 三次，于是一个「key 不对」或「余额不足」会被整页每一段各请求三次——一页
          // 50 段就是 150 次注定失败的请求，把用户的报错延后了十几秒，也把服务端的
          // 限流白白撞满。
          // 4xx 里只有 408（超时）和 429（限流）值得再试，其余是我们发错了，重发一遍
          // 还是错。
          if (!isRetryable(err)) { emitFail(err); throw err; }
          const backoff = (err && err.retryAfter != null) ? err.retryAfter : Math.pow(2, retries) * BASE_BACKOFF_MS;
          await new Promise(r => setTimeout(r, backoff + Math.random() * JITTER_MS));
        }
      }
    });

    if (!noCache) cacheSet(key, result);
    return result;
  }

  // translateBatch 与 translateGoogleBatch 已删除（2026-08-22）。整个扩展里没有任何
  // 调用方，而 translateBatch 带着一条 `provider === 'google'` 的分支直接调
  // translateGoogleBatch —— **绕过 callProvider**，于是那里的未知引擎守卫管不到它。
  //
  // 死代码不是中性的：它是一条随时会被接回去的旁路，而且它绕过的恰好是刚刚补上的
  // 那道门。真要重新做批量，必须走 callProvider。

  // needsKey：这个引擎要不要 key。内容脚本要用它判断「点悬浮球会不会白点」——
  // 判据在这里，不在调用方，因为 providerById 读的是同一份注册表生成物。
  const needsKey = (provider) => !!(EngineState.entry({ provider }) || {}).needsKey;

  // ─── 识图（文档翻译，learning-design §9.7）─────────────────────────────
  // 把图片（data URL）发给用户配置的对话引擎，只要**原文**（逐字、按阅读顺序、段落间空行，
  // 不翻译不解释）；译文再走普通 translate() —— 两步而不是一步，(text, tr) 才对得齐、翻译缓存
  // 才复用、写卡不写第二份。同一把并发闸（enqueue）；**不走缓存**（缓存键含 text 不含图）。
  // 引擎不支持图片（形状不是 chat-compat）⇒ 具名 vision_unsupported，一次请求都不发。
  const OCR_SYSTEM = 'You are an OCR engine. Transcribe ALL text in the image verbatim, in reading order. Separate paragraphs with a blank line. Output the text only: no translation, no commentary, no markdown fences. If the image contains no text, output an empty string.';
  async function ocr(dataUri, provider, apiKey, baseUrl, model, opts) {
    await RequestShape.ready();
    return enqueue(async () => {
      const p = providerById(provider);
      if (!p) { const e = new Error(`Unknown provider: ${provider}`); e.status = 0; e.code = 'unknown_provider'; e.retryable = false; throw e; }
      const url = WireFormat.resolveEndpoint(baseUrl, p);
      if (!url) { const e = new Error(`${p.label || provider}: missing endpoint URL`); e.status = 0; e.code = 'no_base'; e.retryable = false; throw e; }
      const mdl = model || p.defaultModel;
      const fmt = WireFormat.formatFor(url, p.type, mdl);
      const req = RequestShape.build(fmt, { url, apiKey, model: mdl, providerId: provider, needsKey: EngineState.needsKey({ provider }), keyOwner: RequestShape.ownerOf('chat'), system: OCR_SYSTEM, user: 'Transcribe the text in this image.', image: dataUri, budget: MAX_OUT_TRANSLATION * 2 });
      if (req.error) { const e = new Error(req.error); e.status = 0; e.code = req.error; e.retryable = false; throw e; }
      const diag = opts && opts.diag;
      if (diag) { diag.url = url; diag.paramRow = req.caps.id; diag.bodyKeys = Object.keys(req.body); }
      return callChatAPI({ diag, url, headers: req.headers, body: req.body, label: p.label || provider, extract: req.extract, surface: (opts && opts.surface) || '' });
    });
  }

  // ─── 对话·实时听译的「修正 + 翻译」一次调用（learning-design §9.6.1）───────────
  // 提示词与解析在 app/listen-core.js（纯、可测），这里只负责把 {system, user} 打到用户配置的
  // 对话引擎并把整段回复原样交回。同一把并发闸；**不走缓存**（上下文每句都不同）。
  // 语言识别（2026-09-13 用户裁定「就算真的未知，也应该靠 AI 推断语言出来」）：Safari 没有 chrome.i18n.detectLanguage，
  // 拉丁字母文本靠脚本分不出 en/fr/de…，于是问一次翻译引擎。回值只取一个 ISO 639-1 码；答非所问 ⇒ ''（调用方保持 und）。
  // 一次调用几十个 token；调用方负责「一份文档 / 一张卡只问一次并落盘」，别把它放进循环。
  const DETECT_SYSTEM = 'Identify the language of the user message. Reply with ONLY its ISO 639-1 two-letter code in lowercase (for example: en, fr, de, es, pt, it, ja, zh, ko, ru, ar). No words, no punctuation.';
  function parseLangCode(reply) {
    const m = String(reply || '').trim().toLowerCase().match(/^[`"'\s]*([a-z]{2,3})(?:[-_][a-z]{2,4})?[`"'.\s]*$/);
    return m ? m[1] : '';
  }
  async function detectLanguage(text, provider, apiKey, baseUrl, model) {
    const sample = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 400);
    if (sample.length < 2) return '';
    const r = await listenPass({ system: DETECT_SYSTEM, user: sample }, provider, apiKey, baseUrl, model);
    return parseLangCode(typeof r === 'string' ? r : (r && (r.text || r.content)) || '');
  }

  async function listenPass(prompt, provider, apiKey, baseUrl, model, opts) {
    await RequestShape.ready();
    // 断句路（2026-10-10）的两个可选参数：budget = 输出预算（max_tokens，中转只认这个标准
    // 字段名 —— RequestShape 里 budgetName 按能力表落成 max_tokens / max_completion_tokens）；
    // timeoutMs = 这次调用的客户端截止（AbortController，中转不代管超时）。都缺省 = 旧行为。
    const o = opts || {};
    return enqueue(async () => {
      const p = providerById(provider);
      if (!p) { const e = new Error(`Unknown provider: ${provider}`); e.status = 0; e.code = 'unknown_provider'; e.retryable = false; throw e; }
      const url = WireFormat.resolveEndpoint(baseUrl, p);
      if (!url) { const e = new Error(`${p.label || provider}: missing endpoint URL`); e.status = 0; e.code = 'no_base'; e.retryable = false; throw e; }
      const mdl = model || p.defaultModel;
      const fmt = WireFormat.formatFor(url, p.type, mdl);
      const req = RequestShape.build(fmt, { url, apiKey, model: mdl, providerId: provider, needsKey: EngineState.needsKey({ provider }), keyOwner: RequestShape.ownerOf('chat'), system: prompt.system, user: prompt.user, budget: o.budget != null ? o.budget : MAX_OUT_TRANSLATION });
      if (req.error) { const e = new Error(req.error); e.status = 0; e.code = req.error; e.retryable = false; throw e; }
      const diag = o.diag;
      if (diag) { diag.url = url; diag.paramRow = req.caps.id; diag.bodyKeys = Object.keys(req.body); }
      return callChatAPI({ diag, url, headers: req.headers, body: req.body, label: p.label || provider, extract: req.extract, timeoutMs: o.timeoutMs, surface: o.surface || '' });
    });
  }

  return { translate, ocr, listenPass, detectLanguage, parseLangCode, DETECT_SYSTEM, defaultProvider, resolveProvider, needsKey, serverSays, sanitizeError, sentRealKey, LANG_NAMES, OCR_SYSTEM };
})();
