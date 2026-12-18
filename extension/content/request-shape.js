// content/request-shape.js — 请求体的两个问题：**发哪些字段**，和**怎么解回来**。
//
// `wire-format.js` 回答「打哪个地址、用哪种形状」；这里回答形状定下之后剩下的那个：
// 可选字段发不发。四条传输（翻译 / 解析 / 朗读 / 转写）全部经过这里，所以「我们发了
// 什么」在整个产品里只有一份实现——在此之前它有两份逐字重复的（translation-api 的
// 三个 adapter 与 notes.js 的 buildRequest），连 extractResponses 的注释都一样。
//
// ── 为什么不塞进 wire-format.js ────────────────────────────────────────────
// 那个文件刻意零依赖、纯函数，测试把它当依赖直接注入而不是打桩。本模块要读
// chrome.storage（用户的高级参数），塞进去会毁掉那个性质。
//
// ── 三态：这是本模块最要紧的一处 ────────────────────────────────────────────
//
// `temperature` / `budget` 各有三种状态，**「表里没有」不等于「表说不支持」**：
//
//   表         用户明确设了值            用户没设
//   ─────────  ────────────────────────  ──────────────────────
//   false      **不发**（表赢）           不发
//   true       发用户的值                 发我们的调优默认（0.3）
//   缺省/表外   **发用户的值**             **不发**（最小必要集）
//
// 左下角那格（表赢）是产品决定：一个已知会被拒的字段发出去只会让整页翻不了。
// 右下角那格是这次改动的主命题：陌生端点只发协议要求的最小必要字段。
//
// 而**左中那格**（不知道 + 用户明说 ⇒ 发）不是在稀释「表赢」，它是 wire-format.js
// 既有教义的同一条：「`type` 是我们对一个 id 的猜测，URL 是用户对端点的陈述」。
// 用户在高级面板填的值同样是他对自己端点的陈述。若把它也压成「表外一律不发」，这个
// 面板对唯一真正需要它的人群（填 custom_chat 用企业网关的人）就是死的 —— 而那正是
// 2026-08-20 促成这次改动的那个用户。

var RequestShape = (() => {
  // 唯一的一份。原来 translation-api.js 与 notes.js 各写了一个 0.3。
  const DEFAULT_TEMPERATURE = 0.3;

  // ─── BEL-280：TEST BUILD ONLY 的中继 400 探针 ─────────────────────────
  //
  // 线上额度令牌的模型钉死，改模型只换来 403；四种 400 没有用户路径，所以 BEL-270
  // 的客户端归因只有单测。`MT_TEST_400=<reason>` 构建时，build/test400.js 把下面两个
  // 哨兵替换成头名与 reason，**只加在 grant 令牌的请求上**；未设的构建把两个哨兵都
  // 替换成空串 —— 于是这个测试头的名字在出货包里一个字都不存在
  // （scripts/check-shippable.js 会再扫一遍 dist*）。
  const TEST400_HEADER = '__MT_TEST400_HEADER__';
  const TEST400_REASON = '__MT_TEST400_REASON__';

  // ─── 凭证类别 / 归属 / 端点（BEL-257）─────────────────────────────────
  //
  // 这一层回答的是「这把凭证属于谁、能不能发到这个地址」，不是「发哪些字段」。
  // 它必须在 `fetch` 之前抛错：端点选择只决定 URL，而 vendor URL 本身是合法的
  // （用户就是选了那家 vendor），只是那把 `bmg_` 令牌不该去。`return {error}` 不行 ——
  // callProvider / tts.js 都不检查 req.error，漏一次就是一次外发。
  //
  // 三个 grant id 从注册表取（build/providers.config.js、tts.config.js、stt.config.js
  // 生成到 providers.gen.js / tts.gen.js / stt.gen.js）。中继 host **不在这里写死**：
  // 它由 flavor 解析后的 grant 条目 defaultEndpoint 决定，东京与境内各是各的。
  const GRANT_IDS = Object.freeze(['grant', 'grant_speech', 'grant_stt']);
  const GRANT_PREFIX = /^bmg_/i;

  function registryList() {
    const out = [];
    try {
      if (typeof window !== 'undefined') {
        for (const k of ['MT_PROVIDERS', 'MT_TTS_ENGINES', 'MT_STT_ENGINES']) {
          const l = window[k];
          if (Array.isArray(l)) for (const e of l) if (e) out.push(e);
        }
      }
    } catch (_) { /* 注册表未加载 ⇒ 下面 fail-closed */ }
    return out;
  }

  function hostOfUrl(url) {
    const u = String(url == null ? '' : url).trim();
    if (!u) return '';
    try {
      if (typeof WireFormat !== 'undefined' && WireFormat.hostOf) return WireFormat.hostOf(u);
    } catch (_) {}
    try { return new URL(u).hostname.toLowerCase(); } catch (_) { return ''; }
  }

  // 本 flavor 的 grant 中继 host 集合。注册表没有（或没有 grant 条目）⇒ 空集，
  // 于是任何 `bmg_` 都会被判成 wrong_endpoint —— 安全方向。
  function grantHosts() {
    const hosts = [];
    for (const e of registryList()) {
      if (GRANT_IDS.indexOf(String(e.id || '')) < 0) continue;
      const h = hostOfUrl(e.defaultEndpoint || '');
      if (h && hosts.indexOf(h) < 0) hosts.push(h);
    }
    return hosts;
  }

  function isGrantEndpoint(url) {
    const h = hostOfUrl(url);
    return !!h && grantHosts().indexOf(h) >= 0;
  }

  function preflightError(code, detail) {
    const e = new Error(detail || code);
    e.code = code;
    // 不可重试：同样的凭证 + 同样的引擎，重试三次还是同一个结果，只是把失败
    // 推迟十几秒。preflight=true 让引擎直接进 error 态，不计数、不发 translate_fail
    // （它不是一次 provider 失败，而是一次「根本没发出去」的配置错误）。
    e.retryable = false;
    e.preflight = true;
    return e;
  }

  // 表外 = 三个字段全是「不知道」，**不是「不支持」**。这个区别撑起上面那张三态表。
  const UNKNOWN = Object.freeze({
    id: null, temperature: undefined, budget: undefined, systemRole: undefined,
    reasoning: undefined, matched: false,
  });

  // ─── SSE 音频流 → 可播放的 WAV ──────────────────────────────────────────
  //
  // 只服务 speech-audio-chat 这一种形状。放在这里而不是 tts.js：请求体长什么样、
  // 回包怎么拆，是**同一份形状知识**，分到两个文件里迟早会各走各的。
  // 24kHz 单声道 16bit。由时长核对定下：同一句在 24kHz 下 2.50 秒是自然语速，
  // 按 16kHz 解会变成 3.75 秒 —— 比系统语音还慢一倍，一听就不对。
  // （这一行原先点了厂商名，被中国版合规门禁拦下；源码注释是要进包体的。）
  const PCM_RATE = 24000;

  function b64ToBytes(b64) {
    if (typeof atob === 'function') {
      const bin = atob(b64);
      const out = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
      return out;
    }
    // Node（测试用）
    if (typeof Buffer !== 'undefined') return new Uint8Array(Buffer.from(b64, 'base64'));
    // 我们出货的四个宿主都有 atob。走到这里说明是个没见过的宿主 —— 报一个**带码**的
    // 错，而不是让一句裸 ReferenceError 冒到上层：那种错没有 code，会被当成
    // 「未知失败」而不是「这个宿主缺一个能力」。
    const e = new Error('no base64 decoder in this host');
    e.code = 'no_base64';
    throw e;
  }

  function wavFromPcm16(pcm, rate) {
    const out = new Uint8Array(44 + pcm.length);
    const v = new DataView(out.buffer);
    const tag = (off, str) => { for (let i = 0; i < str.length; i++) v.setUint8(off + i, str.charCodeAt(i)); };
    tag(0, 'RIFF'); v.setUint32(4, 36 + pcm.length, true); tag(8, 'WAVEfmt ');
    v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
    v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true);
    v.setUint16(32, 2, true); v.setUint16(34, 16, true);
    tag(36, 'data'); v.setUint32(40, pcm.length, true);
    out.set(pcm, 44);
    return out;
  }

  const sayNorm = (s) => String(s || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
  const sayLetters = (s) => String(s || '').toLowerCase().replace(/[^\p{L}]+/gu, '');
  const leadTrim = (s) => String(s || '').replace(/^[\s"'“”‘’「」『』《》（(【\[]+/, '');
  // BEL-406: unprompted conversational opener guard (ASCII + Unicode escapes so
  // no-hardcoded-copy stays zero-CJK-literal). Only triggers when spoken starts
  // with an assistant affirmation/refusal that was NOT present at the start of
  // requested text (e.g. BEL-394 tts-sc-en-01 "Of course! The express train...").
  const CHAT_OPENER_RE = /^(?:(?:of\s+course|sure|certainly|absolutely|gladly|yes|okay|ok|got\s+it|alright|all\s+right|i(?:'m|\s+am)\s+sorry|sorry|i\s+apologize|i\s+can(?:'t|not)|here(?:'s|\s+is|\s+are)|happy\s+to|no\s+problem|understood|no(?!\.\s*\d))\b|(?:\u597d\u7684|\u5f53\u7136(?:\u53ef\u4ee5)?|\u6ca1\u95ee\u9898|\u660e\u767d\u4e86|\u62b1\u6b49|\u5bf9\u4e0d\u8d77|\u6536\u5230|\u306f\u3044|\u3082\u3061\u308d\u3093(?:\u3067\u3059)?|\u627f\u77e5\u3057\u307e\u3057\u305f|\ub124|\ubb3c\ub860\uc785\ub2c8\ub2e4|\uc54c\uaca0\uc2b5\ub2c8\ub2e4)(?:[\s,.:;!?\uFF0C\u3002\uFF1A\uFF1B\uFF01\uFF1F\u3001]|$))/i;

  function bigramOverlap(a, b) {
    if (a.length < 2 || b.length < 2) return { hit: 0, recall: 1, precision: 1 };
    const counts = Object.create(null);
    const totalA = a.length - 1;
    const totalB = b.length - 1;
    for (let i = 0; i < totalA; i++) {
      const g = a.slice(i, i + 2);
      counts[g] = (counts[g] || 0) + 1;
    }
    let hit = 0;
    for (let i = 0; i < totalB; i++) {
      const g = b.slice(i, i + 2);
      if (counts[g] > 0) { counts[g]--; hit++; }
    }
    return { hit, recall: hit / totalA, precision: hit / totalB };
  }

  function parseAudioSse(text, requested) {
    const chunks = [];
    let spoken = '';
    for (const line of String(text || '').split('\n')) {
      if (line.indexOf('data: ') !== 0) continue;
      const payload = line.slice(6).trim();
      if (!payload || payload === '[DONE]') continue;
      let d = null;
      try { d = JSON.parse(payload); } catch (_) { continue; }
      if (d && d.error) {
        const e = new Error((d.error.message || 'speech provider error'));
        e.code = 'http';
        throw e;
      }
      for (const c of (d && d.choices) || []) {
        const a = (c.delta && c.delta.audio) || null;
        if (!a) continue;
        if (a.data) chunks.push(a.data);
        if (a.transcript) spoken += a.transcript;
      }
    }
    if (!chunks.length) { const e = new Error('no audio in the stream'); e.code = 'empty_audio'; throw e; }
    const pcm = b64ToBytes(chunks.join(''));

    // 「它照着念了吗」（BEL-388 / BEL-406 加固）：对话模型可能截断/拒绝（过短）、像聊天机器人一样
    // 回答/扩写（1.5×–5× 或短/等长答非所问）、或在逐字复述前加「好的，我明白了 / Sure! / Of course!」。
    // 同时给数字、缩写、短语留足念法展开余量（按数字组计数，避免 "2026"→"two thousand twenty-six" 误杀）。
    const rawReq = String(requested || '');
    const want = sayNorm(rawReq);
    const got = sayNorm(spoken);
    if (want && got) {
      const wantLetters = sayLetters(rawReq);
      const gotLetters = sayLetters(spoken);
      const numGroups = (rawReq.match(/[\d⁰¹²³⁴⁵⁶⁷⁸⁹]+(?:[.,:/-][\d⁰¹²³⁴⁵⁶⁷⁸⁹]+)*/g) || []).length;
      const maxLen = Math.max(want.length * 1.6 + 16, 22) + numGroups * 22;
      let mismatch = got.length < want.length * 0.4 || got.length > maxLen;
      if (!mismatch && CHAT_OPENER_RE.test(leadTrim(spoken)) && !CHAT_OPENER_RE.test(leadTrim(rawReq))) {
        mismatch = true;
      }
      let ov = null;
      if (!mismatch && gotLetters.length >= 6) {
        if (wantLetters.length >= 10) {
          ov = bigramOverlap(wantLetters, gotLetters);
          const effGot = Math.max(wantLetters.length - 1, (gotLetters.length - 1) - numGroups * 22);
          const effPrec = effGot > 0 ? ov.hit / effGot : 1;
          const minRecall = wantLetters.length >= 20 ? 0.62 : 0.45;
          if (ov.recall < minRecall || effPrec < 0.55) mismatch = true;
        } else if (wantLetters.length >= 6 && numGroups === 0) {
          ov = bigramOverlap(wantLetters, gotLetters);
          if (ov.recall < 0.35 || ov.precision < 0.35) mismatch = true;
        }
      }
      if (!mismatch && wantLetters.length >= 8) {
        const head = wantLetters.slice(0, 4);
        const tail = wantLetters.slice(-4);
        const headAt = gotLetters.indexOf(head);
        const tailAt = gotLetters.lastIndexOf(tail);
        const leadSlack = /^[\s"'“”‘’「」『』《》（(【\[]*[\d⁰¹²³⁴⁵⁶⁷⁸⁹$€£¥+]/.test(rawReq) ? 24 : 5;
        const trailSlack = /[\d⁰¹²³⁴⁵⁶⁷⁸⁹%$€£¥][\s"'“”‘’「」『』《》）)】\].!?。！？]*$/.test(rawReq) ? 24 : 5;
        const tailExtra = tailAt >= 0 && (gotLetters.length - (tailAt + 4)) > trailSlack;
        if (gotLetters.length > wantLetters.length + 4) {
          if (headAt > leadSlack || tailExtra) mismatch = true;
        } else if (wantLetters.length >= 16 && ov && ov.recall < 0.85) {
          // Shorter/equal-length prefix-free question-turned-answer rewrite:
          // opening phrase dropped AND either new answer appended past tail or '?' flipped to statement.
          const headMissingOrShifted = headAt < 0 || headAt > leadSlack;
          const qFlipped = /[?\uFF1F][\s"'”’)\]]*$/.test(rawReq) && !/[?\uFF1F][\s"'”’)\]]*$/.test(spoken);
          if (headMissingOrShifted && (tailExtra || (qFlipped && tailAt < 0))) {
            mismatch = true;
          }
        }
      }
      if (mismatch) {
        const e = new Error('the model did not read the text back');
        e.code = 'spoken_mismatch';
        e.spoken = spoken.slice(0, 120);
        throw e;
      }
    }
    return { buf: wavFromPcm16(pcm, PCM_RATE).buffer, type: 'audio/wav', transcript: spoken };
  }

  // ─── 表：host + 模型前缀 ────────────────────────────────────────────────
  function paramsFor(url, model) {
    const rows = (typeof window !== 'undefined' && window.MT_MODEL_PARAMS) || [];
    const host = (typeof WireFormat !== 'undefined' ? WireFormat.hostOf(url) : '');
    if (!host) return UNKNOWN;
    const m = String(model == null ? '' : model).trim().toLowerCase();

    let best = null;
    let bestLen = -1;
    for (const row of rows) {
      if (!row.hosts || row.hosts.indexOf(host) < 0) continue;
      const prefixes = row.models || [];
      if (!prefixes.length) {                       // host 通行行，特异度 0
        if (bestLen < 0) { best = row; bestLen = 0; }
        continue;
      }
      if (!m) continue;                             // 模型名未知 ⇒ 只有通行行能命中
      for (const p of prefixes) {
        // `>` 而不是 `>=`：等长时文件顺序在先者赢，于是「表的顺序」是一个可读、可
        // review 的优先级，而不是取决于遍历实现。
        if (m.indexOf(p) === 0 && p.length > bestLen) { best = row; bestLen = p.length; }
      }
    }
    if (!best) return UNKNOWN;
    return Object.freeze({
      id: best.id,
      temperature: best.temperature,
      budget: best.budget,
      systemRole: best.systemRole,
      reasoning: best.reasoning,
      matched: true,
    });
  }

  // ─── 高级参数（用户设的；未设 = 键不存在）────────────────────────────────
  const ADV_KEYS = ['reqTemperature', 'reqMaxTokens', 'reqTimeoutSec', 'reqConcurrency',
    'reqCustomParams', 'reqTranslationReasoning', 'reqTranslationPrompt'];

  // BEL-257：四把 flow key，记录每个槽里的凭证属于哪个引擎。**不进 SAVE_KEYS**
  // （它们是流程元数据，不是设置页字段；宿主单独写，见 src/store/schema.js）。
  // 它们与 ADV_KEYS 一起读、一起被 onChanged 刷新 —— 用一个缓存就够，切引擎后
  // 下一次 fetch 之前就能看见新归属。
  const OWNER_KEYS = ['apiKeyOwner', 'ttsKeyOwner', 'sttKeyOwner', 'notesKeyOwner'];
  const OWNER_OF_SLOT = { chat: 'apiKeyOwner', tts: 'ttsKeyOwner', stt: 'sttKeyOwner', notes: 'notesKeyOwner' };
  let _owners = Object.freeze({});

  // ─── 自定义请求参数：给能力表的一个**用户可控的逃生口** ──────────────────
  //
  // 这张表的默认态是「表外 = 最小必要」，那对私域端点是安全的，但也意味着用户**没有
  // 任何办法**告诉我们「我这个内网网关其实收 thinking」。而我们永远测不到那些端点 ——
  // 没有 key、打不到、也不该要求用户把内网地址交出来。
  //
  // 所以开一个口子，规则三条（用户裁定 2026-08-21）：
  //   · 自由 JSON —— 固定下拉覆盖不到「我们没见过的字段」，而那正是它存在的理由
  //   · **冲突时用户赢** —— 表的权威来自实测，而对一个我们根本没测过的 host，用户的
  //     了解胜过我们的表；写错的代价是一个带服务端原话的 400，可见、可恢复
  //   · **按引擎条目存** —— 为 A 网关写的字段不该在切到 B 引擎时跟着发出去
  //
  // ⚠️ 这个口子**不改变表本身的准入规则**：没填自定义时，表外 host 的请求体仍然只有
  // {model, messages}。逃生口是显式的、按引擎的、后果由用户自己承担的。
  const CUSTOM_FORBIDDEN = ['model', 'messages', 'system', 'input', 'instructions',
    'stream', 'translation_options'];
  // 为什么这几个不许覆盖：
  //   model/messages/system/input/instructions —— 改了它们不是「调参数」，是把请求换成
  //     另一个请求，之后的解析与渲染全部对不上。
  //   stream —— sseMerge 已随 #159 删除。打开它换来的是一段解析不了的正文，也就是
  //     **静默错误**；而我们这套设计的全部努力就是把静默错误换成可见失败。
  //   translation_options —— 它是 translate-compat 的**定义**而非可选项。缺了它服务端
  //     答 200 并把原文原样吐回来（实测，domain-design §7），又一个静默错误。
  const CLAMP = {
    // 下限 0.01 而不是 0：至少一家（minimax）拒收 0，而「0」在数值输入框里是用户最
    // 容易打出来的边界值。
    reqTemperature: [0.01, 2],
    // BEL-321：翻译路径最大输出。下限避免填 0；上限 32000 明显高于默认思考消耗
    // （客户例里 reasoning 用满 2000），稍长段落抬上限后仍能留下译文。
    reqMaxTokens: [16, 32000],
    reqTimeoutSec: [5, 120],
    reqConcurrency: [1, 16],
  };
  let _prefs = {};
  let _ready = null;

  // 翻译路径缺省输出预算。设置留空时用它；不是听译校正的 512，也不覆盖 OCR。
  const DEFAULT_MAX_OUT_TRANSLATION = 2000;
  const TRANSLATION_MAX_TOKEN_PRESETS = Object.freeze([2048, 4096, 8192]);

  // 只有 intent==='translate' 才采用用户的 reqMaxTokens。听译校正 / 解析 / 识图
  // 继续用调用方传入的 budget（512 / 3000 / 等），避免翻译上限把校正额度抬飞。
  function requestedTranslationMax(prefs, o) {
    if (!o || o.intent !== 'translate') return undefined;
    if (prefs && prefs.reqMaxTokens > 0) return prefs.reqMaxTokens;
    return undefined;
  }

  // 「空即未设」在这一个函数里判定，别处不许再判一次。'' / null / undefined / NaN /
  // 越界 一律 ⇒ 该键不出现在 _prefs 里 ⇒ 三态里的「用户没设」。
  function normalizePrefs(res) {
    const out = {};
    for (const k of ADV_KEYS) {
      const raw = res[k];
      if (raw === '' || raw == null) continue;
      if (k === 'reqCustomParams') { out[k] = raw; continue; }   // 不是数值，见下
      // BEL-320：翻译推理开关。不是数值，不能走 CLAMP。缺省 / 空 = 关闭。
      if (k === 'reqTranslationReasoning') {
        const v = String(raw).trim().toLowerCase();
        if (v === 'on' || v === 'off') out[k] = v;
        continue;
      }
      // BEL-322：自定义翻译提示词，原样保留（只 trim 首尾），不是数值。
      if (k === 'reqTranslationPrompt') {
        const v = String(raw);
        if (v.trim()) out[k] = v.trim();
        continue;
      }
      const n = Number(raw);
      if (!isFinite(n)) continue;
      const [lo, hi] = CLAMP[k];
      out[k] = Math.max(lo, Math.min(hi, n));
    }
    return out;
  }

  // 自定义参数按引擎存：`{ [providerId]: "用户原样输入的字符串" }`。
  // **存字符串不存对象**：JSON 打了一半时用户的输入不能丢，设置页照样保存，只是运行时
  // 解析不了就当没填 —— 与上面「空即未设」同一条规矩，安全方向。
  function customFor(providerId) {
    const map = _prefs.reqCustomParams;
    if (!map || typeof map !== 'object' || !providerId) return null;
    const raw = map[providerId];
    if (typeof raw !== 'string' || !raw.trim()) return null;
    let obj;
    try { obj = JSON.parse(raw); } catch (_) { return null; }
    // 必须是普通对象。数组/字符串/数字合并进请求体只会产生一个畸形的 body。
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
    const out = {};
    for (const k of Object.keys(obj)) {
      if (CUSTOM_FORBIDDEN.indexOf(k) >= 0) continue;
      if (obj[k] === undefined) continue;
      out[k] = obj[k];
    }
    return Object.keys(out).length ? out : null;
  }

  // 合并进请求体。**放在最后**，所以用户覆盖表 —— 这是「用户赢」的落点。
  // 只对 chat 家族生效：speech / transcribe 是另一种能力，对话参数进去只会 400。
  function applyCustom(body, providerId) {
    const c = customFor(providerId);
    if (!c) return body;
    for (const k of Object.keys(c)) body[k] = c[k];
    return body;
  }

  // ─── storageGet：读扩展存储的**唯一**安全入口 ─────────────────────────────
  //
  // 这个 helper 存在，是因为同一个失败形状咬了两次，而两次的直接原因不同：
  //
  //   ① 回调带着 `undefined` 进来  → 回调体里抛异常 → 外层 try 看不见 → 永不 settle
  //      （2026-08 的疤，translation-api.js 的 cacheGetStorage，已由内层 try 修掉）
  //   ② **回调根本不来**          → 内层 try 也救不了，因为它压根没执行
  //      （2026-08-29 真机实测：全新 iPhone 刚授权完，整页永远停在「翻译中…」）
  //
  // ② 比 ① 更难查，因为**看不出任何异常**：没有请求上线、没有 20 秒 AbortController
  // 超时（根本没走到 fetch）、没有错误态、控制台干净。而 translate() 的第一行就是
  // `await RequestShape.ready()`，所以这一个不落地的 promise 会把整页钉死。
  //
  // Safari iOS 上这不是理论风险：同一个环境里 background service worker 锁屏后会
  // 永久变成 undefined（见仓库根目录 agent 指南里的「Critical Safari iOS Bug」一节），扩展存储走的是
  // 原生 App 进程的同一套桥。桥不通时，回调不会报错，它只是不来。
  //
  // 所以规则是：**任何等浏览器 API 回调的 promise 都必须有截止时间。**
  // 超时不是错误，是「就当没读到」——和 catch 分支同一个安全方向。
  const STORAGE_TIMEOUT_MS = 3000;   // 本地读，正常是毫秒级；3 秒纯粹是给挂死用的

  function storageGet(keys, fallback) {
    return new Promise((resolve) => {
      let settled = false;
      const done = (v) => { if (!settled) { settled = true; resolve(v); } };
      // 先挂表再发起：get() 若同步抛出，表也已经无害地存在（done 幂等）。
      const timer = setTimeout(() => done(fallback), STORAGE_TIMEOUT_MS);
      const finish = (v) => { clearTimeout(timer); done(v); };
      try {
        chrome.storage.local.get(keys, (res) => {
          // try 必须包住**回调体**，不只是 get 调用 —— 见上面的 ①。
          try { finish(res || fallback); } catch (_) { finish(fallback); }
        });
      } catch (_) {
        finish(fallback);
      }
    });
  }

  function readOnce() {
    const keys = ADV_KEYS.concat(OWNER_KEYS, [OPENROUTER_CATALOG_STORAGE_KEY, OPENROUTER_POLICY_KEY]);
    return storageGet(keys, {}).then((res) => {
      const r = res || {};
      // 读失败/超时 = 空 = 「用户什么都没设」= 最小必要集。安全方向。
      try { _prefs = normalizePrefs(r); } catch (_) { _prefs = {}; }
      const owners = {};
      for (const k of OWNER_KEYS) owners[k] = String(r[k] == null ? '' : r[k]);
      _owners = Object.freeze(owners);
      try { hydrateStoredOpenRouterCatalog(r[OPENROUTER_CATALOG_STORAGE_KEY]); } catch (_) {}
      try {
        const mp = String(r[OPENROUTER_POLICY_KEY] == null ? '' : r[OPENROUTER_POLICY_KEY]).trim();
        _mirroredOpenRouterPolicy = mp || null;
      } catch (_) { _mirroredOpenRouterPolicy = null; }
      return _prefs;
    });
  }

  function ready() { return _ready || (_ready = readOnce()); }
  function refresh() { _ready = readOnce(); return _ready; }
  function prefs() { return _prefs; }
  // 调用方不给 keyOwner 时的兜底。注意：缓存未就绪时是 ''，也就是「不判归属」——
  // 因此真正的外发保护仍然靠 `bmg_` 前缀那一条（它不需要任何存储读取）。
  function ownerOf(slot) {
    const k = OWNER_OF_SLOT[slot] || '';
    return k ? String(_owners[k] || '') : '';
  }

  try {
    chrome.storage.onChanged.addListener((changes) => {
      const watch = ADV_KEYS.concat(OWNER_KEYS, [OPENROUTER_CATALOG_STORAGE_KEY, OPENROUTER_POLICY_KEY]);
      if (watch.some((k) => k in changes)) refresh();
    });
  } catch (_) { /* 无 chrome（测试/Node）时不装监听 */ }

  // 传输层的两个常量现在由用户可调。取值函数而不是常量：调高要立刻生效，不能等下次
  // 加载。（并发调低无法抢占已经在飞的请求——那点写在设置页的 hint 里。）
  function timeoutMs() { return (_prefs.reqTimeoutSec || 20) * 1000; }
  function maxConcurrent() { return _prefs.reqConcurrency || 5; }

  // ─── 解析：三份逐字重复合并成三个函数 ──────────────────────────────────
  // 一律 null-safe。translation-api 原来是裸 `d.choices[0].message.content`，一个畸形
  // 响应就抛 TypeError，被上层当成「网络错误」——空正文该由调用方具名成 empty_output。
  // 有一类模型把思考**写进正文**，用 <think>…</think> 包着，而不是放进单独的
  // reasoning_content 字段。实测 2026-08-21：MiniMax-M2 经 api.minimax.io 的 chat-compat
  // 那条口就是这样 —— 261 字符的输入换回 693 字符，其中大半是一段英文思考独白。
  // （这个文件进出货包，中国合规门连注释一起逐行扫，所以这里只写协议名不写厂商名。）
  //
  // 不剥的话，那整块会被当成译文渲染到页面上（isTranslated 只看非空，刻意如此），
  // **没有任何一方会报错**。这是这套设计里最坏的一种失败：看起来成功，实际全错。
  //
  // 剥干净之后若只剩空串，就落到 callChatAPI 的空正文分支 —— 那是一条具名失败，
  // 正是我们要的：思考被截断而没吐出答案，跟「预算被吃光」是同一种病。
  function stripThink(text) {
    const t = String(text == null ? '' : text);
    if (t.indexOf('<think') < 0) return t.trim();
    // 未闭合也要处理：被 max_tokens 截断时只有开标签，此时后面全是思考，一并丢掉。
    return t.replace(/<think[^>]*>[\s\S]*?<\/think\s*>/gi, '')
      .replace(/<think[^>]*>[\s\S]*$/i, '')
      .trim();
  }

  function extractChat(d) {
    return stripThink((d && d.choices && d.choices[0] && d.choices[0].message
      && d.choices[0].message.content) || '');
  }

  // 与上面方向相反的同一个毛病：这条形状把思考放在**独立的块**里，而思考块排在第 0 位。
  // 原来写的是 content[0].text —— 于是带 thinking 的响应一律取到空串，翻译「失败」。
  // 实测 2026-08-21（api.minimax.io/anthropic，MiniMax-M2）：块序 thinking → text，
  // 旧实现取到 ""，正确实现取到「间隔重复有效。」。Anthropic 自家模型一旦打开
  // extended thinking 也是同样的块序。
  //
  // 这条教训在下面 extractResponses 的注释里已经写过一次（「NEVER output[0]」），
  // 只是当时没有同时用到这条形状上。
  function extractMessages(d) {
    const blocks = (d && Array.isArray(d.content)) ? d.content : [];
    // 收所有文本块。对 `type` 宽容（缺省也算文本）——中转网关未必带上它，而缺了 type
    // 的思考块没有 `text` 字段，所以宽容不会把思考误当正文。
    return blocks.filter((b) => b && typeof b.text === 'string'
        && (b.type === undefined || b.type === 'text'))
      .map((b) => b.text).join('').trim();
  }
  // NEVER output[0]：推理模型把 `{type:'reasoning'}` 放在第 0 位、答案在其后，所以
  // 索引 0 在人们最常用的那批模型上恰好是空的。`output_text` 是扁平便利字段，可能
  // 不存在于原始 HTTP 正文里，所以遍历才是实现、它只是快路径。
  function extractResponses(d) {
    if (d && typeof d.output_text === 'string' && d.output_text.trim()) return d.output_text;
    let out = '';
    for (const it of (d && Array.isArray(d.output) ? d.output : [])) {
      if (!it || it.type !== 'message') continue;
      for (const c of (Array.isArray(it.content) ? it.content : [])) {
        if (c && (c.type === 'output_text' || typeof c.text === 'string')) out += (c.text || '');
      }
    }
    return out;
  }

  // ─── 请求体 ────────────────────────────────────────────────────────────
  // 可选字段的**唯一**决策点。三态在这一个函数里判，别处不许再判一次。
  // 这个形状的语言词汇表跟我们的语言代码不是一回事。实测 2026-08-20（19 个取值）：
  //
  //   zh / en / ja / ko / fr / de / es / ar / pt / ru / it   ⇒ 200
  //   zh-CN · zh_CN · zh-TW · zh-Hant                        ⇒ 400 暂时不支持当前设置的语种！
  //   Traditional Chinese                                    ⇒ 200，且输出确实是繁体
  //
  // 所以**不能**用「去掉地区后缀」这个想当然的写法：`zh-TW` 那样会变成 `zh`，服务端
  // 照常 200，而繁体用户拿到的是简体 —— 又一个静默出错。只显式映射我们确知的两条，
  // 其余原样透传：一个没见过的代码会换来那句可见的 400，而不是一段悄悄错掉的译文。
  const TRANSLATE_LANG = { 'zh-cn': 'zh', 'zh-tw': 'Traditional Chinese' };
  function translateLang(code) {
    const k = String(code == null ? '' : code).trim().toLowerCase();
    if (!k) return 'zh';
    return TRANSLATE_LANG[k] || String(code).trim();
  }

  // 「模型把预算全用在思考上了」。两条形状各有各的信号，但后果一样：HTTP 200、
  // 正文为空。不认出来的话它只是一个泛泛的「翻译失败」，而用户重试多少次都一样失败 ——
  // 那是这套设计里最坏的一种失败：看起来可恢复，实际上永远不会恢复。
  function starvedByReasoning(d) {
    if (!d || typeof d !== 'object') return false;
    const c = d.choices && d.choices[0];
    if (c && c.finish_reason === 'length') return true;           // chat-compat
    if (d.status === 'incomplete') return true;                    // responses-compat
    const ic = d.incomplete_details;
    if (ic && ic.reason === 'max_output_tokens') return true;
    return false;
  }

  // 把表里的推理片段合并进请求体。只有一条形状差异需要翻译（见下），其余原样带过去。
  // 白名单在 registry.test.js 那一侧钉住 —— 这里不做校验，是因为运行时悄悄丢掉一个
  // 字段比发出去更难查：发错了服务端会说话，丢掉了没有任何一方会说话。
  // ─── BEL-320 / BEL-443：翻译路径的 OpenRouter 推理开关 ──────────────────
  // 面向翻译，默认关闭。按现网 GET /api/v1/models 的 reasoning 字段分流：
  //   mandatory:false → reasoning.enabled:false
  //   mandatory:true  → 从 supported_efforts 选最低允许档位（minimal→low→medium→high→xhigh→max，
  //                     缺省 low；不可发 enabled:false / effort:"none"）
  // 精简映射持久化到 chrome.storage.local[orReasoningCatalog]（全量约 12 KB），供扩展内容脚本、
  // Mac #quick、App 冷启动零热路径网络请求直接命中；iOS 系统划词扩展（MTTranslateExt）通过
  // AppVault / ExtVault 镜像当前模型的单条策略（openRouterReasoningPolicy = "<model>=<policy>"）。
  // 离线或首次未拉取时退回下方公开目录快照（2026-12-18，无 key 的 GET，零品牌词以过中国合规门）。
  // 用户打开开关后不发本开关的关闭/降档片段；能力表里已有的实测推理片段仍照常合并。
  const OPENROUTER_CATALOG_URL = 'https://openrouter.ai/api/v1/models';
  const OPENROUTER_CATALOG_STORAGE_KEY = 'orReasoningCatalog';
  const OPENROUTER_POLICY_KEY = 'openRouterReasoningPolicy';
  const OPENROUTER_CATALOG_TTL_MS = 6 * 60 * 60 * 1000;
  const OPENROUTER_UNKNOWN_COOLDOWN_MS = 5 * 60 * 1000;
  const OPENROUTER_EFFORT_ORDER = Object.freeze(['minimal', 'low', 'medium', 'high', 'xhigh', 'max']);
  const OPENROUTER_VALID_POLICIES = Object.freeze(['off'].concat(OPENROUTER_EFFORT_ORDER));
  const OPENROUTER_REASONING_FALLBACK = Object.freeze({
    'deepseek/deepseek-v4.1-flash': Object.freeze({
      mandatory: false, default_enabled: true,
      supported_efforts: Object.freeze(['max', 'high', 'low', 'none']),
    }),
    'deepseek/deepseek-v4.1-flash-1214': Object.freeze({
      mandatory: false, default_enabled: true,
      supported_efforts: Object.freeze(['max', 'high', 'low', 'none']),
    }),
    'deepseek/deepseek-v4.1-flash-1017': Object.freeze({
      mandatory: false, default_enabled: true,
      supported_efforts: Object.freeze(['max', 'high', 'low', 'none']),
    }),
    'deepseek/deepseek-v4-flash': Object.freeze({
      mandatory: false,
      supported_efforts: Object.freeze(['xhigh', 'high', 'none']),
    }),
    'deepseek/deepseek-v4-flash-0731': Object.freeze({
      mandatory: false, default_enabled: true,
      supported_efforts: Object.freeze(['max', 'high', 'low', 'none']),
    }),
    'qwen/qwen3.7-flash': Object.freeze({
      mandatory: false, default_enabled: true,
    }),
    'qwen/qwen3.7-plus': Object.freeze({
      mandatory: false, default_enabled: true,
    }),
    'z-ai/glm-5.3-flash': Object.freeze({
      mandatory: true, default_enabled: true,
      supported_efforts: Object.freeze(['max', 'high', 'low']),
    }),
    'z-ai/glm-5.3': Object.freeze({
      mandatory: true, default_enabled: true,
      supported_efforts: Object.freeze(['max', 'high', 'low']),
    }),
    'z-ai/glm-5.4': Object.freeze({
      mandatory: true, default_enabled: true,
      supported_efforts: Object.freeze(['max', 'high', 'low']),
    }),
    'minimax/minimax-m3.1-flash': Object.freeze({
      mandatory: true,
      supported_efforts: Object.freeze(['max', 'xhigh', 'high', 'medium', 'low']),
    }),
    'minimax/minimax-m3': Object.freeze({
      mandatory: false,
    }),
  });
  let _openRouterCatalog = null;        // idLower → {mandatory, policy, ...}；null = 尚未摄入/加载目录
  let _openRouterCatalogTs = 0;         // 目录更新时间戳（ms）
  let _openRouterPrefetchInFlight = null;
  let _mirroredOpenRouterPolicy = null; // 仅 MTTranslateExt __mtSeed 传入："<modelLower>=<policy>" 或 "<policy>"

  function normalizeOpenRouterPolicy(v) {
    const s = String(v == null ? '' : v).trim().toLowerCase();
    return OPENROUTER_VALID_POLICIES.indexOf(s) >= 0 ? s : null;
  }

  function policyFromReasoning(r) {
    if (!r || typeof r !== 'object') return null;
    if (r.policy) {
      const p = normalizeOpenRouterPolicy(r.policy);
      if (p) return p;
    }
    if (r.mandatory === false) return 'off';
    if (r.mandatory === true) {
      if (Array.isArray(r.supported_efforts) && r.supported_efforts.length) {
        const lower = r.supported_efforts.map((x) => String(x == null ? '' : x).trim().toLowerCase());
        for (const eff of OPENROUTER_EFFORT_ORDER) {
          if (lower.indexOf(eff) >= 0) return eff;
        }
      }
      return 'low';
    }
    return null;
  }

  function entryFromPolicy(policy) {
    const p = normalizeOpenRouterPolicy(policy);
    if (!p) return null;
    if (p === 'off') return { mandatory: false, policy: 'off' };
    return { mandatory: true, supported_efforts: [p], policy: p };
  }

  function fragmentFromPolicy(policy) {
    const p = normalizeOpenRouterPolicy(policy);
    if (!p) return null;
    if (p === 'off') return { reasoning: { enabled: false } };
    return { reasoning: { effort: p } };
  }

  function buildCompactOpenRouterMap(map) {
    const out = {};
    for (const k of Object.keys(map || {})) {
      const p = policyFromReasoning(map[k]);
      if (p) out[k] = p;
    }
    return out;
  }

  function hydrateStoredOpenRouterCatalog(stored) {
    if (!stored || typeof stored !== 'object') return;
    const rawMap = (stored.map && typeof stored.map === 'object') ? stored.map : null;
    if (!rawMap) return;
    const ts = Number(stored.ts) || 0;
    const merged = Object.assign({}, _openRouterCatalog || {});
    let count = 0;
    for (const k of Object.keys(rawMap)) {
      const id = String(k || '').trim().toLowerCase();
      const entry = entryFromPolicy(rawMap[k]);
      if (!id || !entry) continue;
      // 本次会话现拉的条目更完整（带 supported_efforts）；仅在缺失或存储更新时覆写。
      if (!merged[id] || ts > _openRouterCatalogTs) {
        merged[id] = entry;
      }
      count++;
    }
    if (count > 0) {
      _openRouterCatalog = merged;
      if (ts > _openRouterCatalogTs) _openRouterCatalogTs = ts;
    }
  }

  function lookupInOpenRouterMap(map, idLower) {
    if (!map || !idLower) return null;
    if (map[idLower]) return map[idLower];
    const base = idLower.split(':')[0];
    if (base !== idLower && map[base]) return map[base];
    return null;
  }

  function parseMirroredOpenRouterPolicy(raw) {
    const s = String(raw == null ? '' : raw).trim().toLowerCase();
    if (!s) return null;
    const eqIdx = s.lastIndexOf('=');
    if (eqIdx > 0) {
      const model = s.slice(0, eqIdx).trim();
      const policy = normalizeOpenRouterPolicy(s.slice(eqIdx + 1));
      if (model && policy) return { model, policy };
      return null;
    }
    const policy = normalizeOpenRouterPolicy(s);
    return policy ? { model: '', policy } : null;
  }

  function mirroredOpenRouterPolicyFor(model, rawOverride) {
    const parsed = parseMirroredOpenRouterPolicy(
      rawOverride !== undefined ? rawOverride : _mirroredOpenRouterPolicy);
    if (!parsed) return null;
    if (!parsed.model) return parsed.policy;
    const id = String(model == null ? '' : model).trim().toLowerCase();
    if (!id) return null;
    if (id === parsed.model) return parsed.policy;
    if (id.split(':')[0] === parsed.model.split(':')[0]) return parsed.policy;
    return null;
  }

  function translationReasoningOn(prefs) {
    return prefs && String(prefs.reqTranslationReasoning || '').toLowerCase() === 'on';
  }

  function isOpenRouterRequest(url, providerId) {
    const host = (typeof WireFormat !== 'undefined' && WireFormat.hostOf)
      ? WireFormat.hostOf(url) : '';
    if (host === 'openrouter.ai') return true;
    return String(providerId || '') === 'openrouter';
  }

  function ingestOpenRouterCatalog(payload, opts) {
    const rows = payload && (payload.data || payload.models);
    if (!Array.isArray(rows)) return _openRouterCatalog;
    const map = Object.assign({}, _openRouterCatalog || {});
    for (const row of rows) {
      if (!row || typeof row !== 'object') continue;
      const r = row.reasoning;
      if (!r || typeof r !== 'object') continue;
      const policy = policyFromReasoning(r);
      if (!policy) continue;
      const entry = {
        mandatory: r.mandatory === true,
        default_enabled: r.default_enabled === true,
        supported_efforts: Array.isArray(r.supported_efforts) ? r.supported_efforts.slice() : undefined,
        policy,
      };
      const id = String(row.id || '').trim().toLowerCase();
      if (id) map[id] = entry;
      const slug = String(row.canonical_slug || '').trim().toLowerCase();
      if (slug && slug !== id && !map[slug]) map[slug] = entry;
    }
    _openRouterCatalog = map;
    _openRouterCatalogTs = Date.now();
    if (!opts || opts.persist !== false) {
      try {
        if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local && chrome.storage.local.set) {
          chrome.storage.local.set({
            [OPENROUTER_CATALOG_STORAGE_KEY]: {
              v: 1,
              ts: _openRouterCatalogTs,
              map: buildCompactOpenRouterMap(map),
            },
          });
        }
      } catch (_) { /* 持久化失败不阻断内存使用 */ }
    }
    return _openRouterCatalog;
  }

  function resetOpenRouterCatalog() {
    _openRouterCatalog = null;
    _openRouterCatalogTs = 0;
    _openRouterPrefetchInFlight = null;
    _mirroredOpenRouterPolicy = null;
  }

  function isOpenRouterCatalogFresh(wantModel) {
    if (!_openRouterCatalog || _openRouterCatalogTs <= 0) return false;
    const age = Date.now() - _openRouterCatalogTs;
    if (age >= OPENROUTER_CATALOG_TTL_MS) return false;
    if (!wantModel) return true;
    if (lookupInOpenRouterMap(_openRouterCatalog, wantModel)) return true;
    // 对未知/刚发布模型在 5 分钟冷却内不反复拉取，超过 5 分钟允许刷新一次以捕获新模型。
    return age < OPENROUTER_UNKNOWN_COOLDOWN_MS;
  }

  // 无 key 的公开目录拉取（带 TTL、并发折叠与本地持久化）。失败保持快照/已摄入缓存，不抛。
  function prefetchOpenRouterCatalog(fetchFn, opts) {
    let f = fetchFn;
    let o = opts;
    if (f && typeof f === 'object' && typeof f !== 'function') { o = f; f = null; }
    o = o || {};
    const force = !!o.force;
    const wantModel = String(o.model || '').trim().toLowerCase();
    if (!force && isOpenRouterCatalogFresh(wantModel)) {
      return Promise.resolve(_openRouterCatalog);
    }
    if (!force && _openRouterPrefetchInFlight) return _openRouterPrefetchInFlight;
    const fn = f || (typeof fetch === 'function' ? fetch : null);
    if (!fn) return Promise.resolve(null);
    const p = Promise.resolve()
      .then(() => ready())
      .then(() => {
        if (!force && isOpenRouterCatalogFresh(wantModel)) return _openRouterCatalog;
        return Promise.resolve(fn(OPENROUTER_CATALOG_URL, { method: 'GET' })).then((res) => {
          if (!res || res.ok === false) return null;
          if (typeof res.json === 'function') return res.json();
          return res;
        }).then((data) => (data ? ingestOpenRouterCatalog(data) : null));
      })
      .catch(() => null)
      .finally(() => { if (_openRouterPrefetchInFlight === p) _openRouterPrefetchInFlight = null; });
    _openRouterPrefetchInFlight = p;
    return p;
  }

  // 测试连接等单次入口前的有界等待：仅当 OpenRouter 且目录里尚无该模型时拉取，超时或失败不阻断。
  function ensureOpenRouterCatalog(url, providerId, model, timeoutMs) {
    if (!isOpenRouterRequest(url, providerId)) return Promise.resolve(null);
    const m = String(model == null ? '' : model).trim();
    if (openRouterCatalogEntry(m)) return Promise.resolve(_openRouterCatalog);
    const ms = Number(timeoutMs) > 0 ? Number(timeoutMs) : 3000;
    return new Promise((resolve) => {
      let done = false;
      const fin = (v) => { if (!done) { done = true; clearTimeout(t); resolve(v); } };
      const t = setTimeout(() => fin(null), ms);
      Promise.resolve(prefetchOpenRouterCatalog(null, { model: m })).then(fin, () => fin(null));
    });
  }

  function openRouterCatalogEntry(model, storedOverride) {
    const id = String(model == null ? '' : model).trim().toLowerCase();
    if (!id) return null;
    const liveHit = lookupInOpenRouterMap(_openRouterCatalog, id);
    if (liveHit) return liveHit;
    if (storedOverride && typeof storedOverride === 'object') {
      const rawMap = (storedOverride.map && typeof storedOverride.map === 'object')
        ? storedOverride.map : storedOverride;
      const hit = lookupInOpenRouterMap(rawMap, id);
      if (hit) return typeof hit === 'string' ? entryFromPolicy(hit) : hit;
    }
    const mirrored = mirroredOpenRouterPolicyFor(id);
    if (mirrored) return entryFromPolicy(mirrored);
    const fb = lookupInOpenRouterMap(OPENROUTER_REASONING_FALLBACK, id);
    if (fb) return fb;
    return null;
  }

  function openRouterReasoningPolicy(model, storedOverride) {
    const entry = openRouterCatalogEntry(model, storedOverride);
    return entry ? policyFromReasoning(entry) : null;
  }

  // 根据目录条目构造关闭/降档片段。没有目录信息就不要猜，免得对不支持的模型发 400。
  function openRouterReasoningFragment(model, prefs) {
    const entry = openRouterCatalogEntry(model);
    if (entry) {
      const policy = policyFromReasoning(entry);
      if (policy) return fragmentFromPolicy(policy);
    }
    if (prefs && prefs[OPENROUTER_POLICY_KEY]) {
      const mp = mirroredOpenRouterPolicyFor(model, prefs[OPENROUTER_POLICY_KEY]);
      if (mp) return fragmentFromPolicy(mp);
    }
    return null;
  }

  // 只在翻译意图下、且开关未打开时，把关闭/降档合并进请求体（覆盖能力表里同名字段）。
  // 自定义参数仍在 applyCustom 里最后合并，用户赢。
  function applyTranslationReasoningSwitch(body, o, shape, prefs) {
    if (!o || o.intent !== 'translate') return;
    const p = prefs || _prefs;
    if (translationReasoningOn(p)) return;
    if (!isOpenRouterRequest(o.url, o.providerId)) return;
    applyReasoning(body, openRouterReasoningFragment(o.model, p), shape);
  }

  function applyReasoning(body, frag, shape) {
    if (!frag || typeof frag !== 'object') return;
    for (const k of Object.keys(frag)) {
      const v = frag[k];
      if (v === undefined) continue;
      if (shape === 'responses' && k === 'reasoning_effort') { body.reasoning = { effort: v }; continue; }
      body[k] = v;
    }
  }

  function optional(cap, want, tuned) {
    if (cap === false) return undefined;                    // 表明确否决 ⇒ 无条件不发
    if (want !== undefined && want !== null && want !== '') return want;  // 用户明说
    if (cap === true) return tuned;                          // 表明确许可 ⇒ 调优默认
    return undefined;                                        // 不知道且没人要求 ⇒ 不发
  }
  const put = (obj, k, v) => { if (v !== undefined) obj[k] = v; return obj; };

  // build(fmt, o) → { headers, body, extract, caps, isForm? }
  //   o.budget  调用方给的输出预算（翻译 2000 / 解析 3000 —— 真实的产品差异，各自
  //             待在它们的论证旁边，是这次归并里唯一不该归并的东西）
  //   o.prefs   省略则用模块缓存（ready() 读过的）
  function build(fmt, o) {
    const p = o.prefs || _prefs;

    // ─── 凭证守卫：**在构造任何 header 之前**（BEL-257）──────────────────
    // 顺序即优先级。三个 throw 都会在 fetch 之前发生，四条传输（chat / messages /
    // speech / transcribe）全部经过这里，所以不存在「某个适配器忘了检查」的旁路。
    const key = String(o.apiKey == null ? '' : o.apiKey).trim();
    const role = GRANT_PREFIX.test(key) ? 'grant' : (key ? 'byok' : '');
    // BEL-280：只在 grant 令牌上挂测试头；未设 MT_TEST_400 的构建里两个哨兵都是空串，
    // 这里连一次赋值都不会发生，头名也不在包里。
    const grantHeaders = (h) => {
      if (role !== 'grant' || !TEST400_HEADER || !TEST400_REASON) return h;
      h[TEST400_HEADER] = TEST400_REASON;
      return h;
    };
    const pid = String(o.providerId || '');
    // 调用方没传 keyOwner 时读 flow-key 缓存；speech / transcribe / notes 的调用方
    // 会显式传对应槽的 owner（见 tts.js / speech-input.js / notes.js）。
    const owner = String(o.keyOwner != null ? o.keyOwner : ownerOf('chat')).trim();
    if (role === 'grant') {
      // grant 令牌只准去 grant 引擎 + 中继 host。`bmg_` 留在槽里而引擎被换成
      // 第三方，是这次要堵的那条路 —— 令牌发出去不是「格式不对」，是泄密。
      if (GRANT_IDS.indexOf(pid) < 0) {
        throw preflightError('grant_token_wrong_engine',
          'grant token cannot be sent to provider "' + (pid || '(none)') + '"');
      }
      if (!isGrantEndpoint(o.url)) {
        throw preflightError('grant_token_wrong_endpoint',
          'grant token cannot be sent to a non-relay endpoint');
      }
    }
    if (!key && o.needsKey) throw preflightError('no_key_for_provider', 'no API key for this provider');
    // byok 归属门：A 的 key 不许发给 B。owner 为空 = 旧配置还没迁移 —— 不判，
    // 由迁移补上 owner 后从下一次请求开始生效（不阻断已有用户）。
    if (role === 'byok' && owner && pid && owner !== pid) {
      throw preflightError('key_owner_mismatch',
        'API key belongs to "' + owner + '", not to "' + pid + '"');
    }

    const caps = paramsFor(o.url, o.model);
    const bearer = { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + key };
    // 文档翻译的识图（learning-design §9.7）：o.image 是 data URL。第一版只做 chat-compat 的
    // `image_url` 内容块（各家兼容层都收）；messages-compat 与其余
    // 形状具名回 vision_unsupported —— 调用方据此说「当前引擎不支持识别图片」，0 次请求。
    if (o.image && fmt !== 'chat-compat') return { error: 'vision_unsupported', caps };

    if (fmt === 'messages-compat') {
      const budget = requestedTranslationMax(p, o) || o.budget;
      return {
        headers: grantHeaders({
          'Content-Type': 'application/json',
          'x-api-key': key,
          // 协议头，不是品牌引用（build.js 的合规门注释里写明了这一点）。
          'anthropic-version': '2023-06-01',
          'anthropic-dangerous-direct-browser-access': 'true',
        }),
        // max_tokens 在这条链路上是**协议必填**，不是可选字段：表说 false 也照发。
        // 一行观测表不能推翻一条 API 契约。
        body: (function () {
          const body = put({
            model: o.model, max_tokens: budget, system: o.system,
            messages: [{ role: 'user', content: o.user }],
          }, 'temperature', optional(caps.temperature, p.reqTemperature, DEFAULT_TEMPERATURE));
          applyTranslationReasoningSwitch(body, o, 'chat', p);
          return applyCustom(body, o.providerId);
        })(),
        extract: extractMessages, caps,
      };
    }

    if (fmt === 'responses-compat') {
      const body = { model: o.model, instructions: o.system, input: o.user };
      put(body, 'temperature', optional(caps.temperature, p.reqTemperature, DEFAULT_TEMPERATURE));
      // 名字由**形状**决定：Responses 只认 max_output_tokens。表的改名权只在
      // chat-compat 内部生效——那是唯一真有名字分裂的形状。
      put(body, 'max_output_tokens',
        optional(caps.budget === undefined ? undefined : caps.budget !== false,
          requestedTranslationMax(p, o), o.budget));
      // 表存的是 chat-compat 的写法，这条形状只有一处不同：reasoning_effort 要写成
      // 嵌套的 reasoning.effort，顶层写法会 400，原话为证：「In the Responses API,
      // this parameter has moved to 'reasoning.effort'」（实测）。其余字段原样带过去。
      applyReasoning(body, caps.reasoning, 'responses');
      applyTranslationReasoningSwitch(body, o, 'responses', p);
      return { headers: grantHeaders(bearer), body: applyCustom(body, o.providerId), extract: extractResponses, caps };
    }

    // 翻译专用形状（qwen-mt 家族）。三条硬约束全部来自 2026-08-20 的实测：
    //   · 只能有**一条** user 消息 —— 多一条 400，system 角色 400。
    //   · 目标语言走 `translation_options`，不走提示词。
    //   · **漏了 translation_options 不会报错**：服务端 200，把原文原样吐回来。
    //
    // 最后一条决定了这里的写法：那个字段是**按构造存在**的，不经过 put()、不看用户
    // 设置、没有任何分支能把它拿掉。它不是可选字段表的一员，它是这个形状的定义本身。
    if (fmt === 'translate-compat') {
      const body = {
        model: o.model,
        messages: [{ role: 'user', content: o.user }],
        translation_options: {
          source_lang: o.sourceLang || 'auto',
          target_lang: translateLang(o.targetLang),
        },
      };
      // 可选字段仍然按能力表走 —— dashscope 那一行说收 temperature 与 max_tokens，
      // 实测也确实收（带上二者 200）。系统提示词在这个形状里**没有位置**，调用方给了
      // 也丢掉：模型的任务由 translation_options 定义，不由提示词定义。
      put(body, 'temperature', optional(caps.temperature, p.reqTemperature, DEFAULT_TEMPERATURE));
      if (caps.budget !== false) {
        put(body, 'max_tokens', optional(true, requestedTranslationMax(p, o), o.budget));
      }
      applyTranslationReasoningSwitch(body, o, 'chat', p);
      return { headers: grantHeaders(bearer), body: applyCustom(body, o.providerId), extract: extractChat, caps };
    }

    if (fmt === 'speech-compat') {
      const body = { model: o.model, input: o.input, voice: o.voice };
      // response_format 只在调用方给了值时才发。今天 tts.js 恒传它自己 DEFAULTS 里的
      // 'mp3'，所以线上行为不变；这里不替它兜一个默认值，是为了让「不发」将来成为一个
      // 可选项 —— tts.js 已经从响应的 content-type 读真实类型（tts.js:204），不依赖
      // 自己点的那个格式。
      put(body, 'response_format', o.format || undefined);
      // **不合并自定义参数**：那是对话能力的旋钮，朗读是另一种能力。把 thinking 之类的
      // 字段发给语音端点，最好的结果是被忽略，最坏的是 400 打断一条本来能用的路。
      return {
        headers: grantHeaders(Object.assign({ 'Content-Type': 'application/json' },
          key ? { Authorization: 'Bearer ' + key } : {})),
        body, extract: null, caps,
      };
    }

    if (fmt === 'speech-dashscope') {
      // 这条路**回的是一个音频 URL，不是字节**（实测 2026-08-30，真 key：
      // output.audio.url 指向一个带过期时间的 OSS 对象，data 字段恒空 —— 试过三种
      // parameters 都要不到内联 base64）。所以它比别的传输多一步：拿到 URL 再取一次。
      // 那一步能成立是因为扩展的 host_permissions 是 <all_urls>：那个 OSS 地址
      // **没有** CORS 头，普通网页取不到，扩展页可以。
      return {
        headers: grantHeaders(Object.assign({ 'Content-Type': 'application/json' },
          key ? { Authorization: 'Bearer ' + key } : {})),
        body: { model: o.model, input: { text: o.input, voice: o.voice } },
        // 调用方据此判断要不要走第二步。没有这个字段的形状一步就拿到字节。
        //
        // **必须把 http 升成 https。** 服务端回的是 `http://…oss-…aliyuncs.com/…`，
        // 而扩展页是安全上下文 —— 取一个明文地址会被混合内容策略挡掉，且挡得很安静。
        // 同一主机的 https 完全可用（实测：证书有效、200、audio/x-wav）。
        // 这一条在 Node 里测不出来：那边没有混合内容策略，所以端到端脚本全绿而真机会坏。
        audioUrlFrom: (d) => {
          const u = (d && d.output && d.output.audio && d.output.audio.url) || '';
          return u.replace(/^http:\/\//i, 'https://');
        },
        extract: null, caps,
      };
    }

    if (fmt === 'speech-audio-chat') {
      // 「会出声的对话模型」这条路。它**不是** TTS 引擎，是一个带音频输出模态的对话
      // 模型，所以三件事和别的语音形状都不同（全部实测 2026-08-30，真 key）：
      //
      //   · 必须 stream:true。不加，上游直接答「Audio output requires stream: true」。
      //   · 流式下 audio.format **只能是 pcm16**：给 wav 会被拒，原话
      //     「does not support 'wav' when stream=true. Supported values are: 'pcm16'」。
      //     pcm16 是裸采样，没有容器 —— 播之前得自己补 WAV 头（24kHz 单声道 16bit，
      //     由时长核对定下：同一句在 24kHz 下 2.50 秒是自然语速，16kHz 下 3.75 秒明显拖慢）。
      //   · 它可能**不照着念**。这是与专用 TTS 的本质差别：模型可以改写、加话、拒绝。
      //     所以回包里的 transcript 要拿来核对（见 parseAudioStream）。
      const say = String(o.input == null ? '' : o.input);
      return {
        headers: grantHeaders(Object.assign({ 'Content-Type': 'application/json' },
          key ? { Authorization: 'Bearer ' + key } : {})),
        body: {
          model: o.model,
          stream: true,
          modalities: ['text', 'audio'],
          audio: { voice: o.voice || 'alloy', format: 'pcm16' },
          messages: [
            { role: 'system', content: 'You are a strict literal text-to-speech engine. Read the entire user message aloud verbatim, word for word, across all languages in it. Never answer questions, never acknowledge or confirm (e.g. no "Sure", "Okay", "Got it", or any acknowledgement in any language), never paraphrase, and never add or omit a single word.' },
            { role: 'user', content: say },
          ],
        },
        // 整段 SSE 读完再解析。**不做增量**：这一路的输出要进缓存与离线预载，
        // 上层要的是完整字节；边收边播只会把两件事搅在一起。
        parseAudioStream: (text) => parseAudioSse(text, say),
        extract: null, caps,
      };
    }

    if (fmt === 'transcribe-compat') {
      const fd = new FormData();
      fd.append('file', o.file, o.filename);         // 唯一必发的
      if (o.model) fd.append('model', o.model);
      if (o.language) fd.append('language', o.language);
      // 字幕要时间戳（docs/domain-design.md §2.4 文件一档）：verbose_json 带 segments[]。
      // 只在调用方要 cue 时加 —— 说题那条路要的是 {text}，多要一份 segments 只是浪费。
      // 实测 2026-09-06：whisper-1 收；gpt-transcribe 拒绝（"response_format 'verbose_json'
      // is not compatible with model"）—— 那种引擎做不了字幕，extractCues 会得到空数组，
      // 调用方据此具名失败，而不是拿纯文本去逐句现翻。
      if (o.wantCues) { fd.append('response_format', 'verbose_json'); fd.append('timestamp_granularities[]', 'segment'); }
      // **不设 Content-Type**：multipart 的 boundary 只有浏览器自己知道，手写这个头
      // 会让服务端解不出分段。这是一个经典坑，所以写在这里而不是靠调用方记得。
      // 同上：转写也不合并。而且这条是 multipart，往里塞任意 JSON 字段无从谈起。
      return {
        headers: grantHeaders(key ? { Authorization: 'Bearer ' + key } : {}),
        body: fd, isForm: true, extract: null, caps,
        extractCues: o.wantCues ? extractCuesSegments : null,
        // verbose_json 报 duration —— 分块上传时下一块的时间偏移就靠它
        durationOf: (d) => (d && typeof d.duration === 'number') ? Math.round(d.duration * 1000) : null,
      };
    }

    if (fmt === 'transcribe-gemini') {
      // Interactions 接口：JSON，音频 base64 内联（≤ ~20MB）或 Files API 的 uri。
      // 时间戳要词级，而 **mode 必须是 verbatim** —— 实测 2026-09-06 服务端原话：
      // "Transcription mode SMART is incompatible with timestamps"。
      if (!o.audioBase64 && !o.audioUri) return { headers: {}, body: null, error: 'no_audio', caps };
      const audio = o.audioUri
        ? { type: 'audio', uri: o.audioUri, mime_type: o.audioMime || 'audio/mp3' }
        : { type: 'audio', data: o.audioBase64, mime_type: o.audioMime || 'audio/mp3' };
      const tc = { mode: { type: 'verbatim' }, timestamp_granularities: ['word'] };
      if (o.language) tc.language_codes = [o.language];
      return {
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key, 'Api-Revision': '2026-05-20' },
        body: JSON.stringify({ model: o.model, input: [audio], generation_config: { transcription_config: tc } }),
        isForm: false,
        extract: extractGemini,
        extractCues: extractCuesGeminiWords,
        durationOf: (d) => { const w = geminiWords(d); return w.length ? w[w.length - 1].end : null; },
        caps,
      };
    }

    if (fmt === 'transcribe-chat-audio') {
      // Chat Completions 形状的转写（2026-11-10，BEL-236 C4）：音频以 data URI 内联在
      // messages[].input_audio.data 里，回包就是普通的 choices[0].message.content。
      //
      // 为什么不是 transcribe-dashscope：QwenCloud 国际站的 multimodal-generation
      // 对 qwen3-asr-flash 答 400，而同一个 host 的 compatible-mode chat/completions
      // 收这个形状并回 200 与正确文本（探针，2026-11-10）。两条都是「JSON + 内联
      // base64」，但**层级不同**，不能互相冒充。
      //
      // 语言字段不猜：探针没有验证过它收不收 language，所以这里只发协议最小集。
      if (!o.audioDataUri) {
        return { headers: {}, body: null, error: 'no_audio', caps };
      }
      return {
        headers: grantHeaders({
          'Content-Type': 'application/json',
          Authorization: 'Bearer ' + key,
        }),
        body: JSON.stringify({
          model: o.model,
          messages: [{
            role: 'user',
            content: [{ type: 'input_audio', input_audio: { data: o.audioDataUri } }],
          }],
        }),
        isForm: false,
        // 与对话同一种回包：choices[0].message.content。复用 extractChat，不另写。
        extract: extractChat,
        caps,
      };
    }

    if (fmt === 'transcribe-dashscope') {
      // DashScope 的转写形状：JSON（不是 multipart），音频以 data URI 内联。
      //
      // 实测 2026-08-30（真 key）：`input_audio.data` 收 `data:audio/wav;base64,…`，
      // 返回 200 与正确的转写结果。厂商文档的示例里写的是 `{YOUR_AUDIO_URL}`，
      // 照文档读会得出「必须先把录音传到公网某处」的结论 —— 那会让这条路在浏览器
      // 扩展里根本不可行。打一次就知道不是。
      if (!o.audioDataUri) {
        return { headers: {}, body: null, error: 'no_audio', caps };
      }
      return {
        headers: grantHeaders({
          'Content-Type': 'application/json',
          Authorization: 'Bearer ' + key,
        }),
        body: JSON.stringify({
          model: o.model,
          input: { messages: [{ role: 'user', content: [{ type: 'input_audio', input_audio: { data: o.audioDataUri } }] }] },
          parameters: { format: o.audioFormat || 'wav', sample_rate: '16000' },
        }),
        isForm: false,
        // 回包把结果放在 output 下，而且**同时**有 output.text 与 output.output.text
        // （实测原文如此）。取外层那个；两者内容相同。
        extract: (d) => (d && d.output && (d.output.text != null ? d.output.text
          : (d.output.output && d.output.output.text))) || '',
        caps,
      };
    }

    // 默认 chat-compat。它面对整个兼容动物园，所以是三态规则唯一真正吃劲的地方。
    const body = {
      model: o.model,
      messages: [
        { role: caps.systemRole || 'system', content: o.system },
        // 带图：user 内容变成 [text, image_url] 两块（chat-compat 的标准形状）。
        { role: 'user', content: o.image
          ? [{ type: 'text', text: o.user }, { type: 'image_url', image_url: { url: o.image, detail: 'auto' } }]
          : o.user },
      ],
    };
    put(body, 'temperature', optional(caps.temperature, p.reqTemperature, DEFAULT_TEMPERATURE));
    // 把思考压下去。表存的就是这条形状的写法，所以这里原样合并。
    //
    // 为什么翻译要主动压它：推理开销**不随输入变小而变小**，而它算在同一个输出预算里。
    // 实测 2026-08-20：gpt-5-mini 对一段 870 字正文 27.8 秒烧光 2000 预算、正文 0 字；
    // glm-4.6 同一种坏法（24 秒、1995 tok、0 字）；连不以推理著称的 deepseek-v4-flash
    // 也在为每个段落思考 278 tok。三家的字段各不相同，所以表里存的是字段本身。
    applyReasoning(body, caps.reasoning, 'chat');
    applyTranslationReasoningSwitch(body, o, 'chat', p);
    const budgetName = (typeof caps.budget === 'string') ? caps.budget : 'max_tokens';
    put(body, budgetName,
      optional(caps.budget === undefined ? undefined : caps.budget !== false,
        requestedTranslationMax(p, o), o.budget));
    // 最后合并 ⇒ 用户覆盖表。这一行就是「用户赢」。
    return { headers: grantHeaders(bearer), body: applyCustom(body, o.providerId), extract: extractChat, caps };
  }

  // ─── 转写回包 → 字幕 cue ──────────────────────────────────────────────
  // cue 形状 {start, end, text}（毫秒，按 start 有序）—— 与字幕 harness 的契约一致，
  // 所以这里出去的东西 Engine 分不出它来自 VTT 还是转写（§2.4）。
  function extractCuesSegments(d) {
    const segs = (d && Array.isArray(d.segments)) ? d.segments : [];
    const out = [];
    for (const sg of segs) {
      const text = String(sg.text || '').trim();
      if (!text) continue;
      out.push({ start: Math.round((+sg.start || 0) * 1000), end: Math.round((+sg.end || 0) * 1000), text });
    }
    return out;
  }
  function extractGemini(d) {
    if (!d || typeof d !== 'object') return '';
    if (typeof d.output_text === 'string' && d.output_text.trim()) return d.output_text.trim();
    if (Array.isArray(d.output)) {
      const out = d.output.map((x) => {
        if (!x || typeof x !== 'object') return '';
        if (typeof x.text === 'string') return x.text;
        if (Array.isArray(x.content)) {
          return x.content
            .filter((c) => c && typeof c.text === 'string' && (c.type === undefined || c.type === 'text'))
            .map((c) => c.text).join('');
        }
        return '';
      }).join('');
      if (out.trim()) return out.trim();
    }
    if (Array.isArray(d.steps)) {
      const cjk = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\u3000-\u303F\uFF01-\uFF60]/u;
      let out = '';
      for (const step of d.steps) {
        if (!step || !Array.isArray(step.content)) continue;
        for (const c of step.content) {
          if (!c || typeof c.text !== 'string') continue;
          if (c.type !== undefined && c.type !== 'text') continue;
          const t = c.text.trim();
          if (!t) continue;
          if (!out) out = t;
          else out += (cjk.test(out.slice(-1)) && cjk.test(t.slice(0, 1)) ? '' : ' ') + t;
        }
      }
      if (out) return out;
    }
    return '';
  }

  // Gemini 的词级标注藏在 steps[].content[].annotations[]，type=word_info；offset 形如
  // "12.345s" 或 {seconds,nanos}。递归找，不押注层级 —— 回包层级在 preview 期间变过。
  function geminiOffMs(o) {
    if (o == null) return 0;
    if (typeof o === 'number') return Math.round(o * 1000);
    if (typeof o === 'string') return Math.round(parseFloat(o) * 1000) || 0;
    return Math.round((o.seconds || 0) * 1000 + (o.nanos || 0) / 1e6);
  }
  function geminiWords(d) {
    const words = [];
    const walk = (x, depth) => {
      if (!x || typeof x !== 'object' || depth > 12) return;
      if (Array.isArray(x)) { x.forEach((y) => walk(y, depth + 1)); return; }
      if (x.type === 'word_info' && x.text != null) {
        words.push({ w: String(x.text), speaker: x.speaker, start: geminiOffMs(x.start_offset), end: geminiOffMs(x.end_offset) });
      }
      for (const k of Object.keys(x)) walk(x[k], depth + 1);
    };
    walk(d && d.steps, 0); walk(d && d.output, 0);
    return words;
  }
  // 词 → cue：说话人切换 / 间隔 > 700ms / 句末标点 / ≥ 14 词 就切。CJK 词之间不加空格。
  function extractCuesGeminiWords(d) {
    const out = []; let cur = null;
    const cjk = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;
    for (const w of geminiWords(d)) {
      const gap = cur ? w.start - cur.end : 0;
      if (cur && (gap > 700 || (w.speaker != null && w.speaker !== cur.speaker) || cur.n >= 14 || /[.!?。！？…]["'”’)\]]?$/.test(cur.text))) { out.push(cur); cur = null; }
      if (!cur) cur = { start: w.start, end: w.end, text: w.w, speaker: w.speaker, n: 1 };
      else {
        const sep = (cjk.test(cur.text.slice(-1)) && cjk.test(w.w.slice(0, 1))) ? '' : ' ';
        cur.text = cur.text + sep + w.w; cur.end = w.end; cur.n++;
      }
    }
    if (cur) out.push(cur);
    return out.map(({ start, end, text }) => ({ start, end, text: text.trim() })).filter((c) => c.text);
  }

  // 哪些形状要把音频编成 data URI 再交过来。**形状知识留在这里**：调用方只问
  // 「这条路要不要」，不需要知道有几种转写形状、各自长什么样。
  function wantsAudioDataUri(fmt) {
    return fmt === 'transcribe-dashscope' || fmt === 'transcribe-chat-audio';
  }
  // 同一个问题的三态版本（§2.4 的文件一档要区分 Blob / base64 / data URI）。
  function audioEncoding(fmt) {
    if (fmt === 'transcribe-dashscope' || fmt === 'transcribe-chat-audio') return 'dataUri';
    if (fmt === 'transcribe-gemini') return 'base64';
    return 'blob';
  }

  return {
    paramsFor, build, ready, refresh, prefs, timeoutMs, maxConcurrent, wantsAudioDataUri, audioEncoding,
    extractCuesSegments, extractCuesGeminiWords,
    // 读扩展存储的唯一安全入口（带截止时间）。translation-api 与 content-main
    // 都必须走它 —— 三份各写一遍的话，下一次只会修好其中一份。
    storageGet, STORAGE_TIMEOUT_MS,
    // BEL-257：凭证类别 / 归属 / 端点。translation-api 把它们传给后台做纵深检查；
    // 测试直接对它们断言，避免再抄一份 grant id 列表。
    GRANT_IDS, grantHosts, isGrantEndpoint, ownerOf, preflightError, hostOfUrl,
    extractChat, extractMessages, extractResponses, extractGemini, stripThink,
    DEFAULT_TEMPERATURE, DEFAULT_MAX_OUT_TRANSLATION, TRANSLATION_MAX_TOKEN_PRESETS,
    UNKNOWN, ADV_KEYS, CLAMP, translateLang, starvedByReasoning, applyReasoning,
    requestedTranslationMax,
    ingestOpenRouterCatalog, resetOpenRouterCatalog, prefetchOpenRouterCatalog, ensureOpenRouterCatalog,
    openRouterCatalogEntry, openRouterReasoningPolicy, openRouterReasoningFragment,
    applyTranslationReasoningSwitch, translationReasoningOn, isOpenRouterRequest,
    OPENROUTER_CATALOG_URL, OPENROUTER_CATALOG_STORAGE_KEY, OPENROUTER_POLICY_KEY,
    OPENROUTER_EFFORT_ORDER, OPENROUTER_REASONING_FALLBACK,
    // 设置页用 CUSTOM_FORBIDDEN 来告诉用户「哪些键会被忽略」。它必须是**同一份**常量 ——
    // 界面上说的和运行时做的不一致，比不说更糟。
    customFor, applyCustom, CUSTOM_FORBIDDEN,
  };
})();

if (typeof window !== 'undefined') window.RequestShape = RequestShape;
if (typeof module !== 'undefined' && module.exports) module.exports = RequestShape;
