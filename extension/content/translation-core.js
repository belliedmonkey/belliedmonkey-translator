// translation-core.js — platform-agnostic translation engine.
//
// Pure logic + DOM measurement only. No platform selectors, no provider
// knowledge, no network. A caller (YouTube / a future audio or generic-video
// adapter) injects `getCurrentTime()` and `translate(text)` and gets back
// per-item translation STATE to render. Everything here is language-agnostic:
// it works for any target language, not just Chinese.

var TranslationCore = (() => {
  // ─── Constants ────────────────────────────────────────────────────────
  const DEFAULT_TARGET_LANG = 'zh-CN';
  // MAX_DETECT_WAITS: how many ticks a unit may wait on the optional browser language
  // detector before it is translated anyway. Ticks are ~350ms, so 3 is ~1s. This is a
  // safety net, not a tuning knob — without it a detector that never answers would pin
  // units at 'pending' ("⏳ 翻译中…") forever.
  // STALL_MS：单元停在 'pending' 的**绝对上限**。引擎不能假设注入的 translate() 一定
  // 会 settle —— 这一族已经咬过两次（storage 回调带 undefined；storage 回调根本不来），
  // 两次的症状都是整页永远「翻译中…」。传输层每修一个洞，都还会有下一个洞；而只要
  // 有一个 promise 不落地，`.then/.catch/.finally` 一个都不会跑，重试逻辑也就永远
  // 不会被触发。所以最终的保证只能长在这里：**超过上限一律进 error 态，把重试交还
  // 给用户**。取 120 秒是为了绝不误伤真慢的请求：传输层默认 20 秒超时 × 3 次重试
  // 加退避，最坏也就 ~90 秒。
  // HOLD_MS: how long a sentence stays "active" past its end (docs/domain-design.md
  // §2.4). 0 = today's behaviour for every fetched transcript; the live ASR source sets
  // it because a sentence can only close after it was spoken, so its pair would
  // otherwise never be on screen while its own time range is.
  // 连续多少次「单元级 timeout」就把整台引擎停下来（domain-design §7，2026-09-27 裁定；
  // 取证 issue #472）。Single Retry Owner（2026-12-14 `2-A`）后，TranslationCore 独占重试
  // （MAX_RETRIES = 2，1 次首发 + 1 次退避重试；Engine 调用方传 TranslationAPI opts.maxRetries:1）。
  const TIMEOUT_STREAK_MAX = 5;
  const WINDOW = { AHEAD_MS: 60000, MAX_PER_TICK: 6, MAX_RETRIES: 2, RETRY_GAP_MS: 800, GRACE_MS: 700, MAX_DETECT_WAITS: 3, STALL_MS: 120000, HOLD_MS: 0,
    TIMEOUT_STREAK_MAX };
  const MERGE = { GAP_MS: 1200, MAX_LEN: 160 };

  // translate_fail 的封闭码表，与 build/telemetry.config.js 的 translate_fail.code 同一份。
  // 不在表里的名字不得另造一条遥测码：中继的令牌类归一进 grant_unavailable，429/busy 归一进 http。
  const FAIL_CODES = Object.freeze([
    'timeout', 'network', 'http', 'reasoning_starved', 'no_base', 'unknown_provider',
    'credit_exhausted', 'grant_unavailable', 'model_not_allowed', 'auth',
    // 单单元卡死（BEL-247）：120 s 不落地，与 timeout 分开记 —— 「一个 promise 不
    // 落地」和「请求超时」不是同一件事，混在一列里会让熔断与用户重试都读错。
    'stalled',
    // 中继的 400 请求形状错误（BEL-270）：`error` 仍是 bad_request，`reason` 只做
    // 机器分类。这四个都只让**这一段**失败，不进 HALT_IMMEDIATE（不停止整页）。
    'relay_bad_json', 'relay_bad_messages', 'relay_bad_audio', 'relay_bad_input',
    // BEL-294/BEL-298：用户主动取消（关闭文档 / 结束听译 / 停掉字幕）与超时分码。
    // 取消不是故障，不进 HALT_IMMEDIATE、不计连续超时。
    'cancelled',
  ]);
  const FAIL_CODE_SET = new Set(FAIL_CODES);
  // 一次失败就停泵。timeout 不在这里 —— 它要连续 TIMEOUT_STREAK_MAX 次单元级失败。
  // no_base：这个引擎要求填地址而现在是空的（BEL-274）。重试多少次地址还是空的，
  // 所以它和额度/鉴权那一族一样是终态：第一次就停，后面的段落不再发请求。
  const HALT_IMMEDIATE = Object.freeze([
    'credit_exhausted', 'no_base', 'grant_unavailable', 'model_not_allowed', 'auth',
  ]);
  const HALT_IMMEDIATE_SET = new Set(HALT_IMMEDIATE);
  // 令牌坏了 / 被停用 / 我们配错了：不是「你用完了」，停机码归到池子不可用。
  const GRANT_POOL = new Set(['grant_invalid', 'grant_revoked', 'grant_misconfigured']);

  function classifyFail(err) {
    if (typeof err === 'string') return classifyFail({ code: err });
    if (!err || typeof err !== 'object') return '';
    if (err.status === 429) return 'http';
    const raw = typeof err.code === 'string' ? err.code : '';
    if (/rate[_ -]?limit|too[_ -]?many[_ -]?requests|^busy$/i.test(raw)) return 'http';
    if (GRANT_POOL.has(raw)) return 'grant_unavailable';
    if (FAIL_CODE_SET.has(raw)) return raw;
    if (err.name === 'AbortError') return 'timeout';
    if (err.name === 'TypeError' || /failed to fetch|network/i.test(String(err.message || ''))) return 'network';
    if (err.status) return 'http';
    return '';
  }

  // i18n: read a localized UI string with a Chinese fallback so a missing key never
  // blanks the UI. Shared by all adapters.
  //
  // The UI language defaults to the OS/browser locale but is user-overridable via the
  // `uiLang` setting. chrome.i18n.getMessage is locked to the browser locale and can't
  // be switched at runtime, so we consult the bundled `MT_I18N_MESSAGES` table (from
  // _locales/, loaded as a content script before this file) keyed by the effective
  // locale, then fall back to chrome.i18n, then the literal fallback.
  let _uiLang = 'auto'; // hydrated from storage below; 'auto' = follow the OS

  function normalizeLocale(tag) {
    const T = (typeof window !== 'undefined' && window.MT_I18N_MESSAGES) || {};
    if (!tag) return '';
    const s = String(tag).replace(/-/g, '_');
    if (T[s]) return s;                                   // exact, e.g. zh_CN
    const base = s.split('_')[0];
    if (base === 'zh') return T.zh_CN ? 'zh_CN' : (T.zh_TW ? 'zh_TW' : '');
    if (T[base]) return base;                             // en_US → en
    for (const k of Object.keys(T)) if (k.split('_')[0] === base) return k;
    return '';
  }

  function effectiveLocale() {
    if (_uiLang && _uiLang !== 'auto') { const n = normalizeLocale(_uiLang); if (n) return n; }
    try { const u = chrome.i18n && chrome.i18n.getUILanguage && chrome.i18n.getUILanguage(); const n = normalizeLocale(u); if (n) return n; } catch (_) {}
    return 'zh_CN';
  }

  function i18n(key, fallback) {
    try {
      const T = (typeof window !== 'undefined' && window.MT_I18N_MESSAGES);
      if (T) { const loc = effectiveLocale(); const m = T[loc] && T[loc][key]; if (m) return m; }
      const cm = (typeof chrome !== 'undefined' && chrome.i18n && chrome.i18n.getMessage(key));
      if (cm) return cm;
    } catch (_) {}
    return fallback;
  }

  // Hydrate the UI-language preference and keep it live (MSG getters re-read per use).
  try {
    chrome.storage.local.get('uiLang', (s) => { if (s && s.uiLang) _uiLang = s.uiLang; });
    chrome.storage.onChanged.addListener((ch) => { if (ch.uiLang) _uiLang = ch.uiLang.newValue || 'auto'; });
  } catch (_) {}

  // UI-chrome strings (getters so they reflect the active locale).
  const MSG = {
    get loading() { return i18n('msg_loading', '⏳ 翻译中…'); },
    get preparing() { return i18n('msg_preparing', '⏳ 译文准备中…'); },
    get error() { return i18n('msg_translate_failed_retry', '⚠️ 翻译失败,点此重试'); },
  };

  // ─── Language helpers (script-aware; work for every target language) ───
  const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;
  const SENT_END = /[\p{Sentence_Terminal}…]["'’”)\]]?\s*$/u;

  // Success = produced non-empty output. Identical output is NOT a failure (a
  // number, a proper noun, or already-target-language text is legitimately
  // unchanged) — so we never reject a translation just because it equals input.
  // (Already-target-language text is now caught BEFORE the request instead — see
  // isAlreadyTargetLanguage; this stays the success test, not a language test.)
  function isTranslated(input, output) {
    return typeof output === 'string' && output.trim().length > 0;
  }

  // ─── "Is this text already in the target language?" ───────────────────
  // Answering yes means we never send the request at all (pump()), so the unit shows
  // NOTHING — no duplicate, no placeholder, no error. That makes a wrong yes a silent
  // non-translation, so the predicate is deliberately narrow and biased toward "no".
  //
  // Script can only tell you SAME SCRIPT, never same language. So this is enabled only
  // for zh / ja / ko targets, the one family where the mapping is clean. With a Latin
  // target, English and French are the same script and indistinguishable this way — it
  // returns false there and behaviour is unchanged. See docs/interaction-spec.md.
  const SCRIPT_OF_TARGET = [
    // order matters: ja before zh, because Japanese text also contains Han.
    // `has` requires a script unique to the language (kana for ja so pure Chinese
    // never matches ja); `native` counts all native letters once `has` passes
    // (including Kanji inside Japanese sentences).
    { test: /^ja\b/i, has: /[\p{Script=Hiragana}\p{Script=Katakana}]/u,
      native: /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/gu },
    { test: /^ko\b/i, has: /\p{Script=Hangul}/u,
      native: /\p{Script=Hangul}/gu },
    { test: /^zh\b/i, has: /\p{Script=Han}/u,
      native: /\p{Script=Han}/gu,
      notAlso: /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u },
  ];
  // Anything that is Latin for mechanical reasons rather than linguistic ones. Left in,
  // a single @handle or t.co link makes a pure-Chinese tweet look bilingual.
  const NON_LINGUISTIC = /https?:\/\/\S+|\bwww\.\S+|[@#][\w一-鿿]+|\b[\w.+-]+@[\w.-]+\.\w+\b/gu;
  const FOREIGN_RUN = /\p{Letter}+/gu;
  const LATIN_WORD = /^\p{Script=Latin}+$/u;
  const PROPER_OR_IDENT_WORD = /[A-Z]/;
  const PHRASE_SEP = /[,，、;；:：.。!?！？()（）[\]【】""''「」『』/\\|]+/;
  // Embedded technical brand/identifier guard (BEL-431 / PROD-W2-02):
  // When a non-Latin target paragraph is overwhelmingly native (>=16 target letters,
  // foreign <=42% of total letters), 1-3 isolated Latin technical terms/identifiers
  // (e.g. Kubernetes, TypeScript + WebAssembly, SpeechAnalyzer) must not force a
  // redundant translation request. Multi-word contiguous Latin spans must be
  // proper-noun/identifier shaped (every word carries an uppercase letter) so
  // ordinary English clauses ("never give up", "Hello my friend") still translate.
  const NATIVE_TECH_MIN_TARGET = 16;
  const NATIVE_TECH_MAX_FOREIGN_RATIO = 0.42;
  const NATIVE_TECH_MAX_WORDS = 3;

  function isIsolatedLatinTechTerms(body, nativeRe, targetLetters, foreign, foreignRuns) {
    if (targetLetters < NATIVE_TECH_MIN_TARGET) return false;
    if (foreignRuns.length === 0 || foreignRuns.length > NATIVE_TECH_MAX_WORDS) return false;
    if (foreign / (targetLetters + foreign) > NATIVE_TECH_MAX_FOREIGN_RATIO) return false;
    for (let i = 0; i < foreignRuns.length; i++) {
      if (!LATIN_WORD.test(foreignRuns[i])) return false;
    }
    const segments = body.split(nativeRe);
    for (let i = 0; i < segments.length; i++) {
      const seg = segments[i];
      if (!seg) continue;
      const phrases = seg.split(PHRASE_SEP);
      for (let j = 0; j < phrases.length; j++) {
        const words = phrases[j].match(FOREIGN_RUN);
        if (!words || words.length <= 1) continue;
        for (let k = 0; k < words.length; k++) {
          if (!PROPER_OR_IDENT_WORD.test(words[k])) return false;
        }
      }
    }
    return true;
  }

  function isAlreadyTargetLanguage(text, targetLang) {
    if (typeof text !== 'string' || !text.trim() || !targetLang) return false;
    const rule = SCRIPT_OF_TARGET.find((r) => r.test.test(targetLang));
    if (!rule) return false;                        // Latin (and everything else): never skip
    const body = text.replace(NON_LINGUISTIC, ' ');
    if (!rule.has.test(body)) return false;         // no target script at all → translate
    if (rule.notAlso && rule.notAlso.test(body)) return false; // zh target, kana/Hangul present → not Chinese
    // Count native-script letters and foreign-script runs separately so adjacent
    // script transitions without spaces and Kanji inside Japanese prose are measured
    // accurately. Digits, punctuation, whitespace and emoji are not letters.
    const nativeMatches = body.match(rule.native);
    const targetLetters = nativeMatches ? nativeMatches.length : 0;
    const foreignRuns = body.replace(rule.native, ' ').match(FOREIGN_RUN) || [];
    let foreign = 0;
    for (let i = 0; i < foreignRuns.length; i++) foreign += foreignRuns[i].length;
    if (foreign < FOREIGN_LETTER_FLOOR) return true;
    return isIsolatedLatinTechTerms(body, rule.native, targetLetters, foreign, foreignRuns);
  }
  const FOREIGN_LETTER_FLOOR = 8;

  // Can script alone decide this target? True exactly when isAlreadyTargetLanguage can
  // return true — i.e. zh / ja / ko. The engine uses this to route: script-decidable
  // targets are answered by the line above and NEVER by a browser detector.
  //
  // The detector buys nothing here and costs consistency. Measured: it reports 繁體中文
  // as plain `zh`, the same answer it gives 简体中文 — exactly the blind spot the script
  // rule already has (both are Han without kana). So routing zh/ja/ko through it would
  // not fix a single case, and would make the most-used path behave differently on
  // Safari than on Chrome. See docs/interaction-spec.md and docs/domain-design.md §5.3.
  //
  // (The zh-Hant/zh-Hans blind spot itself is a real, PRE-EXISTING limitation — a
  // Traditional paragraph under a zh-CN target is skipped today — and is out of scope
  // here precisely because the detector cannot fix it either.)
  function isScriptDecidableTarget(targetLang) {
    return !!targetLang && SCRIPT_OF_TARGET.some((r) => r.test.test(targetLang));
  }

  // ─── The browser-detector gate (docs/interaction-spec.md) ─────────────
  // A skip is a SILENT non-translation, so a detector's answer is only trusted when
  // all three hold. isReliable is the load-bearing one; the length floor exists to
  // feed it (measured: "Bonjour." → Norwegian at 100% with isReliable false, and a
  // 48-letter English sentence still self-reports unreliable). When tuning, raise
  // DETECT_MIN_LETTERS — never lower the other two.
  const DETECT_MIN_PERCENTAGE = 90;
  const DETECT_MIN_LETTERS = 60;

  // Letters that carry language, i.e. after dropping URLs / @handles / #tags / emails,
  // and counting only letters (digits, punctuation, spaces and emoji never count).
  function linguisticLetterCount(text) {
    if (typeof text !== 'string' || !text) return 0;
    let n = 0;
    for (const run of text.replace(NON_LINGUISTIC, ' ').match(FOREIGN_RUN) || []) n += run.length;
    return n;
  }

  // Compare only the base subtag: the detector says `en`, settings say `en-US`.
  function baseSubtag(tag) {
    return String(tag || '').toLowerCase().split(/[-_]/)[0];
  }

  // Cheap checks first. The letter count is the only O(n) test here (a regex
  // replace plus a match over the whole unit), and on a page actually worth
  // translating the common answer is "detected language != target" — so the
  // O(1) subtag compare goes above it and the scan is usually never run.
  function detectorSaysTargetLanguage(det, text, targetLang) {
    if (!det || !targetLang) return false;
    if (det.isReliable !== true) return false;
    if ((det.percentage | 0) < DETECT_MIN_PERCENTAGE) return false;
    const a = baseSubtag(det.lang);
    if (!a || a !== baseSubtag(targetLang)) return false;
    return linguisticLetterCount(text) >= DETECT_MIN_LETTERS;
  }

  function endsSentence(s) { return SENT_END.test(s); }

  // Join two cue fragments: no separator when both sides are CJK (no inter-word
  // spaces); a single space otherwise. Collapses runs of horizontal whitespace
  // but never forces a space into a no-space script.
  function joinCue(a, b) {
    if (!a) return (b || '').replace(/[^\S\n]{2,}/g, ' ').trim();
    if (!b) return a;
    const sep = CJK.test(a.slice(-1)) && CJK.test(b.slice(0, 1)) ? '' : ' ';
    return (a + sep + b).replace(/[^\S\n]{2,}/g, ' ').trim();
  }

  // Pick a break index near `cut`: prefer a whitespace boundary when one is
  // reasonably close (spaced scripts); otherwise break exactly at `cut` (CJK and
  // other no-space scripts can break at any grapheme).
  function wordBreakIndex(text, cut) {
    const sp = text.lastIndexOf(' ', cut);
    return sp > cut * 0.6 ? sp : cut;
  }

  // Heuristic: does this text look like source code / a data blob (not prose)?
  // Catches e.g. reddit's inline `SML.load([["id",332],…],'en-US/','auto')` so it
  // never gets translated. Language-agnostic (does not look at the target lang).
  function looksLikeCode(text) {
    if (!text) return false;
    const t = text.trim();
    if (/[\w$]\s*\.\s*\w+\s*\(\s*\[\[/.test(t)) return true;   // ident.method([[ …
    if (/\[\[\s*"[^"]*"\s*,\s*-?\d/.test(t)) return true;       // [["abc", 123] tuple arrays
    if (/\bfunction\s*\(|=>\s*\{|;\s*[\w$]+\s*\.\s*\w+\s*\(/.test(t)) return true; // JS fragments
    const punct = (t.match(/[\[\]{}();"'`<>=]/g) || []).length; // bracket/quote density
    if (t.length > 40 && punct / t.length > 0.2) return true;
    return false;
  }

  // ─── Cue merge: [{start,end,text}] → merged sentences ─────────────────
  // Streaming twin of mergeSentences (docs/domain-design.md §2.4 tier B): the same
  // three closing rules, but over a buffer that grows. push() returns only sentences
  // that CLOSED — on a terminal, on MAX_LEN, or because the next cue starts after a
  // silence gap; the open tail is kept back until flush(). The tail never reaches the
  // Engine, so no unit is ever replaced and no translation is ever thrown away.
  function createCueMerger(opt) {
    const o = opt || MERGE;
    let cur = null;
    function push(cues) {
      const out = [];
      for (const c of cues || []) {
        if (!c || !c.text) continue;
        if (cur && c.start - cur.end > o.GAP_MS) { out.push(cur); cur = null; }
        if (!cur) cur = { start: c.start, end: c.end, text: c.text };
        else { cur.text = joinCue(cur.text, c.text); cur.end = c.end; }
        if (endsSentence(cur.text) || cur.text.length > o.MAX_LEN) { out.push(cur); cur = null; }
      }
      return out;
    }
    function flush() { const t = cur; cur = null; return t ? [t] : []; }
    return { push, flush, get open() { return cur; } };
  }

  function mergeSentences(cues, opt) {
    const o = opt || MERGE;
    const out = [];
    let cur = null;
    for (const c of cues) {
      if (cur && c.start - cur.end > o.GAP_MS) { out.push(cur); cur = null; }
      if (!cur) cur = { start: c.start, end: c.end, text: c.text };
      else { cur.text = joinCue(cur.text, c.text); cur.end = c.end; }
      if (endsSentence(cur.text) || cur.text.length > o.MAX_LEN) { out.push(cur); cur = null; }
    }
    if (cur) out.push(cur);
    return out;
  }

  // ─── Measure-based text pager (factory; owns a hidden measurer div) ────
  function createPager(opts) {
    const measurerId = (opts && opts.measurerId) || 'mt-core-meas';
    function measurer() {
      let m = document.getElementById(measurerId);
      if (!m) {
        m = document.createElement('div');
        m.id = measurerId;
        m.setAttribute('translate', 'no'); // own UI — dom-processor hardSkip
        m.style.cssText = 'position:absolute;left:-99999px;top:0;visibility:hidden;' +
          'white-space:pre-wrap;overflow-wrap:anywhere;padding:0 10px;box-sizing:border-box;';
        (document.body || document.documentElement).appendChild(m);
      }
      return m;
    }
    function pageize(text, maxLines, fp, width) {
      if (!text) return [''];
      const m = measurer();
      m.style.fontSize = fp + 'px';
      m.style.lineHeight = '1.3';
      m.style.width = width + 'px';
      // Reference height of ONE real line in THIS element's font. The page's font is
      // inherited (e.g. Substack's serif "Spectral"), and a serif line box can be
      // several px taller than font-size×line-height — a hardcoded fp*1.3 threshold
      // then mis-measures EVERY line as "too tall", collapsing pages to 1 char each.
      // Measuring an actual single line makes paging font-independent.
      m.textContent = 'Mg';
      const lh = m.scrollHeight || (fp * 1.3);
      const tol = Math.round(lh * 0.3);
      const fits = (str) => { m.textContent = str; return m.scrollHeight <= lh * maxLines + tol; };
      if (fits(text)) return [text];
      m.textContent = text;
      const fullLines = Math.max(1, Math.round(m.scrollHeight / lh));
      const N = Math.max(1, Math.ceil(fullLines / maxLines));
      const target = Math.ceil(text.trim().length / N);
      const pages = [];
      let rest = text.trim();
      while (rest) {
        if (fits(rest)) { pages.push(rest); break; }
        let lo = 1, hi = rest.length, fitMax = 1;
        while (lo <= hi) { const mid = (lo + hi) >> 1; if (fits(rest.slice(0, mid))) { fitMax = mid; lo = mid + 1; } else hi = mid - 1; }
        const cut = Math.min(fitMax, Math.max(target, Math.ceil(fitMax * 0.5)));
        const bp = wordBreakIndex(rest, cut);
        pages.push(rest.slice(0, bp).trim());
        rest = rest.slice(bp).trim();
        if (pages.length > 30) { pages.push(rest); break; }
      }
      return pages.length ? pages : [text];
    }
    function destroy() { document.getElementById(measurerId)?.remove(); }
    return { pageize, destroy };
  }

  // 引擎停机时，页面上那一行说什么（learning-design §8.10 / BEL-274）。
  //
  // **两个渲染器共用一份**：网页翻译（content-webpage.js）与字幕叠层
  // （subtitle-adapter.js）都要说这句话，而两份实现会漂 —— 这个仓库里已经有过
  // 一次（DeepSeek 的提示写死了模型名，API 早就不认了还在那儿）。
  //
  // 一行只放一句结论，不铺七种原因。额度「你用完了」/「不是你的问题」/ key 被拒 /
  // 端点地址缺失各一句：说错方向会让用户去查自己的账户或 key，而那边根本没有问题。
  // 完整的解释在设置页那张卡上，点过去就看得到。
  function haltMessage(code) {
    if (!code) return '';
    if (code === 'credit_exhausted') {
      return i18n('grant_page_halt', '免费额度已用完 —— 点此看怎么继续');
    }
    // key 被服务商拒绝（401/403，第八期）：第三句，方向是「去检查 key」，不是额度。
    if (code === 'auth') {
      return i18n('auth_page_halt', '这把 key 被服务商拒绝了（HTTP 401/403）—— 点此检查');
    }
    // no_base（BEL-274）：这个引擎要填地址而现在是空的。行上只留一句「填地址」的
    // 出口；设置页里再落在地址框上（#engine-base），不再掉进额度池那句 —— 那句会让
    // 人去查账户，而账户没有问题，缺的是端点地址。
    if (code === 'no_base') {
      return i18n('halt_no_base_row', '这个引擎要填地址 —— 点此去填');
    }
    // provider_402（BEL-274）：提供方（不是中继）回的 402，是**用户自己的账户**没钱。
    // 与 credit_exhausted（我们的免费额度池）是两句、两个方向，绝不共用。
    if (code === 'provider_402') {
      return i18n('halt_balance_row', '这个引擎没余额了 —— 点此去换');
    }
    // streak（BEL-274）：同一配置连续 3 次 400/429。只到阈值才出现，单次仍是普通重试句。
    if (code === 'streak') {
      return i18n('halt_streak_row', '连续 3 次失败 —— 点此去处理');
    }
    return i18n('grant_page_halt_ours', '免费额度暂时用不了（不是你用完了）—— 点此看怎么继续');
  }
  const grantHaltMessage = haltMessage;   // 旧名保留：verify-grant.js 与 grant-errors.test.js 在用
  // 停机码 → 设置页锚点。额度那一族去快速卡（#grant），key 被拒去引擎块（#engine），
  // 缺地址/提供方 402/连续失败各自落在引擎卡里对应的控件上。
  function haltAnchor(code) {
    if (code === 'auth') return '#engine';
    if (code === 'no_base') return '#engine-base';
    if (code === 'provider_402') return '#engine-balance';
    if (code === 'streak') return '#engine-streak';
    return '#grant';
  }

  // BEL-274: 每次翻译运行一个递增 token。翻译引擎是「一次运行」的天然边界
  // （网页 enable → disable、字幕一个媒体会话、文档一页），所以 token 长在
  // createEngine 里，而不是由每个适配器自己造一份。跨引擎唯一只是为了断言/排障时
  // 能区分两次运行；它不上线，也不进任何事件。
  let nextRunId = 1;

  // BEL-274: 400/429 的「同一配置连续 3 次失败」。计数在内存里、跨 run，键是
  // provider + endpoint + model（由适配器的 failKey() 提供），**不落 storage**：
  // 它是界面判据，不是配置；写盘只会在下次冷启动时把早就过期的失败重新翻出来。
  // 一次运行只记一次 —— 同一页 20 段都 429 是「一次失败」，不是 20 次（设计稿图 C
  // 标注「不按段落累加」）。任一成功清零；10 分钟没有新失败也清零（lazy，不挂定时器）。
  const FAIL_STREAK_MAX = 3;
  const FAIL_STREAK_IDLE_MS = 10 * 60 * 1000;
  const failStreak = new Map();   // key -> { n, at }
  function failStreakOf(key, now) {
    if (!key) return 0;
    const t = typeof now === 'number' ? now : Date.now();
    const cur = failStreak.get(key);
    if (!cur || t - cur.at >= FAIL_STREAK_IDLE_MS) return 0;
    return cur.n;
  }
  function bumpFailStreak(key, now) {
    if (!key) return 0;
    const t = typeof now === 'number' ? now : Date.now();
    const n = failStreakOf(key, t) + 1;
    failStreak.set(key, { n: n, at: t });
    return n;
  }
  function clearFailStreak(key) { if (key) failStreak.delete(key); }

  // ─── Generic translation engine: per-unit state machine + retry ───────
  // units: [{text, ...payload}]. The engine adds `tr` (the translation) plus private
  // `_`-prefixed state — see reset() for the authoritative set, so this list cannot
  // go stale the next time a field is added. The caller injects:
  //   translate(text) → Promise<string>
  //   selectActive(units) → units[]   (the scheduler: which units to translate now —
  //                                     time-window for subtitles, viewport for pages)
  //   targetLang        string OR a getter — see "read late" below
  //   detect(text)      OPTIONAL browser language detector, three-state and SYNCHRONOUS:
  //                     {lang,percentage,isReliable} | undefined (in flight) | null
  //                     (never). Supplied by the adapter where the browser has one
  //                     (docs/domain-design.md §5.3) — the engine never probes for it.
  // Rendering stays in the adapter. This is the shared core for BOTH the webpage
  // path and the subtitle path (see docs/domain-design.md).
  function createEngine(cfg) {
    // 引擎级停机。即停五码（HALT_IMMEDIATE）一次就停；timeout 要连续 TIMEOUT_STREAK_MAX
    // 次单元级失败。http / network / 429 仍走每单元的重试计数，不升格。
    let halted = false;
    let haltCode = '';
    // 「连续超时」的计数：任一单元成功即清零。它是 halted 的另一种触发器
    // （即停的是 HALT_IMMEDIATE 五码）—— 见下面 catch 里的注释。
    let timeoutStreak = 0;
    // 400/429 的「这一次运行已经记过账」旗。一次运行整体只 +1，哪怕一页 20 段全失败。
    let runStreakCounted = false;
    // BEL-274：一次运行 = 一个 token + 一份「已经报过的 code」。
    // 旧行为是每个段落失败都发一条 translate_fail，402 时一页 60 段就是 60 行；
    // 现在同一运行、同一种失败只发第一条，保留它的 ms/status/route（第一条就是
    // 用户实际撞上的那一次，后面的重复没有新信息）。
    //
    // 边界由引擎生命周期定义：token 在第一拍 pump() 时建立，reset()/retry() 结束旧运行。
    // 于是「新的一页/新的一段字幕/用户点重试」会重新计数，而同一页里追加的段落、
    // 同一段字幕里陆续到货的句子仍是同一次运行 —— 后者正是放大发生的地方。
    // 键里带 kind：同一 token 下网页/字幕/文档各自一条（kind 由适配器传入，
    // 缺省 page）。引擎实例本身只服务一种 kind，带上它是为了让契约可断言。
    const failKind = cfg.kind || 'page';
    let runId = 0;
    let failCodes = new Set();
    // Monotonic epoch + tracked timer handles (verify-translation-core):
    // bumped on reset() and halt-unlocking retry() so stale in-flight promises
    // and RETRY_GAP_MS timers from an earlier epoch cannot overwrite tr, re-halt
    // the new run, or clear _fetching mid-flight to trigger duplicate requests.
    let epoch = 1;
    const timers = new Set();
    function trackTimer(id) { if (id != null) timers.add(id); return id; }
    function clearTrackedTimer(id) {
      if (id == null) return;
      timers.delete(id);
      clearTimeout(id);
    }
    function clearAllTimers() {
      for (const id of timers) clearTimeout(id);
      timers.clear();
    }
    function beginRun() {
      if (!runId) { runId = nextRunId++; failCodes = new Set(); runStreakCounted = false; }
      return runId;
    }
    function endRun() { runId = 0; failCodes = new Set(); runStreakCounted = false; }
    // (code, err) instead of (code): provider_402 is a **UI-only** halt code derived
    // here from the raw response — it never enters FAIL_CODES, classifyFail() or any
    // telemetry enum. A relay-named credit_exhausted arrives as its own code and is
    // therefore never re-derived; only a bare provider 402 on a direct route is.
    function enterHalt(code, err) {
      if (halted) return;
      halted = true;
      haltCode = code || '';
      if (haltCode === 'http' && err && err.status === 402 && err.route !== 'proxy') {
        haltCode = 'provider_402';
      }
    }
    // onFail 只看见封闭码表里的码。grant 位只留给即停码，免得 429/busy 被渲染器当成停机。
    // BEL-274：同一次运行里同一个 code 只放行第一条。这条闸放在引擎里而不是遥测里 ——
    // 引擎知道运行的边界（reset/retry），而 telemetry 只看见一条条互不相干的事件。
    function noteFail(e, code) {
      if (e && code && e.code !== code) e.code = code;
      if (e && code && !HALT_IMMEDIATE_SET.has(code)) {
        e.grant = false;
        e.halt = false;
      }
      if (!cfg.onFail) return;
      beginRun();
      const emitted = (e && typeof e.code === 'string' && e.code) || code || 'network';
      // BEL-274: status joins the key. Same code but a different HTTP status is a
      // different failure (400 shape error vs 429 rate limit vs 500); the old
      // kind:code key collapsed them into one event per run.
      const status = (e && Number.isInteger(e.status) && e.status > 0) ? ':' + e.status : '';
      const key = failKind + ':' + emitted + status;
      if (failCodes.has(key)) return;
      failCodes.add(key);
      try { cfg.onFail(e); } catch (_) {}
    }
    const translate = cfg.translate;
    const selectActive = cfg.selectActive || ((u) => u);
    // MERGE, not replace: an adapter's override lists only the knobs it cares about,
    // so a replacement silently leaves every other tunable undefined — and an
    // undefined threshold fails open (`n <= undefined` is false), disabling the
    // feature it guards without a single test going red.
    const win = Object.assign({}, WINDOW, cfg.window);
    const detect = typeof cfg.detect === 'function' ? cfg.detect : null;
    // Settings are read LATE, per tick — never captured here. The subtitle harness
    // builds its engine before init/enable/updateSettings have assigned `settings`, so
    // capturing froze the same-language check to DEFAULT_TARGET_LANG for the whole
    // session and subtitles ignored the user's chosen target entirely. `translate` was
    // already a late-reading closure; `targetLang` now matches it. See
    // docs/domain-design.md §4.
    const targetLangOf = typeof cfg.targetLang === 'function'
      ? () => cfg.targetLang() || ''
      : () => cfg.targetLang || '';
    // provider+endpoint+model identity, read late by the adapter (a getter, not a value).
    // Adapters that do not pass it opt out of the 400/429 streak entirely — the
    // pure-logic tests stay independent, and a future surface has to say who it is.
    const failKeyOf = () => {
      try { return typeof cfg.failKey === 'function' ? String(cfg.failKey() || '') : ''; } catch (_) { return ''; }
    };
    function noteRunSuccess() {
      runStreakCounted = false;
      clearFailStreak(failKeyOf());
    }
    // Returns true only when THIS failure reaches the threshold and must stop the pump.
    // 400/429 share the block; a single failure is still the ordinary retry row.
    function noteRunFailure(e, code) {
      if (code !== 'http' || !e || (e.status !== 400 && e.status !== 429)) return false;
      const key = failKeyOf();
      if (!key) return false;
      beginRun();
      let n = failStreakOf(key);
      if (!runStreakCounted) { n = bumpFailStreak(key); runStreakCounted = true; }
      if (n < FAIL_STREAK_MAX) return false;
      enterHalt('streak', e);
      return true;
    }
    let units = [];

    function setUnits(list) { units = list || []; }
    // Sorted insert (by start). The subtitle activeAt() scans backwards and returns on
    // the first `start <= t`, so order is load-bearing — an appended unit that landed
    // out of place would shadow its neighbours. Fresh objects only: a unit carries
    // engine-private `_` state once pumped.
    function appendUnits(list) {
      for (const u of list || []) {
        if (!u) continue;
        let i = units.length;
        while (i > 0 && units[i - 1].start > u.start) i--;
        units.splice(i, 0, u);
      }
    }
    // Merge, never replace — same reason as the constructor's Object.assign.
    function setWindow(partial) { Object.assign(win, partial || {}); }

    function pump() {
      if (!units.length) return;
      beginRun();
      const active = selectActive(units) || [];
      const targetLang = targetLangOf();
      // Loop-invariant for this tick — hoisted so the script-family regexes aren't
      // re-run once per unit per 350ms tick.
      const useDetector = !!detect && !!targetLang && !isScriptDecidableTarget(targetLang);
      // 免费额度用完之后**一个请求都不再发**（learning-design §8.10）。没有这道闸，
      // 一页 60 段就是 60 次注定 402 的请求 —— 每一次都要等一个来回，用户盯着一页
      // 「翻译中…」慢慢变成一页错误，而第一次就已经知道结局了。
      // 未译的单元当场置错，渲染器按 grantActive 分两句话；retry() 解锁。
      if (halted) {
        for (const it of active) { if (!it.tr && !it._done) { it._err = true; it._fetching = false; } }
        return;
      }
      let started = 0;
      for (let i = 0; i < active.length && started < win.MAX_PER_TICK; i++) {
        const it = active[i];
        if (it.tr || it._done || it._err || it._fetching) continue;
        // Already in the target language → don't spend a request on it, and let it
        // settle into the same "nothing to show" state an empty response produces, so
        // the renderer draws no sibling at all. Covers the webpage AND subtitle paths,
        // which share this engine.
        //
        // Layer 1 — script. Works on every surface, and is the ONLY layer consulted for
        // the targets it can decide (zh/ja/ko), so the most-used path is identical on
        // every browser by construction.
        if (isAlreadyTargetLanguage(it.text, targetLang)) { it._done = true; continue; }
        // Layer 2 — the injected browser detector, for the targets script cannot decide
        // (English vs French are the same script). Absent on Safari, where this whole
        // branch short-circuits and behaviour is exactly layer 1 alone.
        //
        // The length floor is checked HERE, before asking. It depends only on the text,
        // so a unit under it can never be skipped no matter what the detector says —
        // asking anyway would spend an IPC, a cache entry and a reaper timer, and stall
        // the unit for MAX_DETECT_WAITS ticks, all to discard the answer. That waste
        // lands hardest on subtitles, where merged cues are capped at MERGE.MAX_LEN and
        // many are sub-floor by construction. Memoized: it.text never changes.
        if (useDetector) {
          if (it._letters == null) it._letters = linguisticLetterCount(it.text);
          if (it._letters >= DETECT_MIN_LETTERS) {
            // A throwing detector must not take the tick loop down with it — pump()
            // drives rendering for the whole page, so an exception here would stall
            // every unit, not just this one. Treat it as "no answer" and translate.
            let det = null;
            try { det = detect(it.text); } catch (_) { det = null; }
            if (det === undefined) {
              // In flight. Wait a tick rather than translating — but only briefly.
              // stateOf() reports 'pending' while !_done, so a detector that never
              // answers would pin the unit at "⏳ 翻译中…" forever. Bounded wait, then
              // translate: erring toward translating is the standing rule.
              //
              // The wait counts against MAX_PER_TICK: a first ask is an IPC, and
              // without this a viewport full of units would fire an unbounded burst
              // of detector calls inside one 350ms handler and start no translations.
              if ((it._detectWaits = (it._detectWaits || 0) + 1) <= win.MAX_DETECT_WAITS) { started++; continue; }
            } else if (detectorSaysTargetLanguage(det, it.text, targetLang)) {
              it._done = true;
              continue;
            }
          }
        }
        it._fetching = true;
        started++;
        const myEpoch = epoch;
        const mySeq = (it._reqSeq = (it._reqSeq || 0) + 1);
        const isStale = () => myEpoch !== epoch || it._reqSeq !== mySeq;
        // 看门狗：和 translate() 赛跑。它先落地就照常走；它不落地，我们自己落地。
        // 卡死**不进重试计数** —— 重试是为「可能自己好起来」的瞬时失败准备的，而一个
        // 不落地的 promise 再等 3 个 120 秒只是让用户多等 6 分钟。直接给可点的重试。
        let stallTimer = null;
        let retryDelayMs = win.RETRY_GAP_MS;
        const stall = new Promise((_, reject) => {
          stallTimer = trackTimer(setTimeout(() => {
            timers.delete(stallTimer);
            if (isStale()) return;
            const e = new Error('translate stalled'); e.stalled = true; reject(e);
          }, win.STALL_MS));
        });
        Promise.race([translate(it.text), stall]).then((t) => {
          if (isStale()) return;
          // 成功即清零「连续超时」—— 熔断只认**连成一条**的失败（§7，2026-09-27）。
          if (isTranslated(it.text, t)) { it.tr = t; it._tries = 0; timeoutStreak = 0; noteRunSuccess(); if (cfg.onOk) { try { cfg.onOk(); } catch (_) {} } return; }
          // 空正文是失败，不是「这段没东西可翻」——两者必须分开（2026-08-13 真机）。
          // 请求发出**之前**判定不用翻（同语言跳过）才可以静默终结；请求发出**之后**
          // 拿回空正文，说明这一段确实需要译文而我们没拿到。此前这里写的是
          // `it._done = true`（注释还写着「nothing to show, don't retry」），于是渲染器
          // 走「nothing to translate → 删掉兄弟节点」，段落永久空白、无提示、无重试
          // ——用户看到的是「漏译」，且没有任何补救入口。
          //
          // 不自动重试是刻意的：一个持续返回空正文的模型（典型是思考型模型烧光
          // 预算，解析路径 2026-08-08 已为同一形状加过 empty_output）自动重试只会
          // 烧配额。所以直接进 error 态，把重试交给用户点一下。
          it._err = true;
          it._tries = 0;
          noteFail({ code: 'reasoning_starved' }, 'reasoning_starved');
        }).catch((e) => {
          if (isStale()) return;
          // BEL-257：preflight（凭证/归属/端点守卫）不是一次 provider 失败 ——
          // 请求根本没发出去。直接进 error 态给「去配置」的出口，不计数、不重试、
          // **不进 translate_fail**（那会让「配置错误」冒充「翻译失败」）。
          if (e && e.preflight) { it._err = true; it._tries = 0; return; }
          const code = classifyFail(e);
          // 即停五码：一次就停泵，不再计重试（§8.10 / 第八期 / N26 / BEL-274 no_base）。
          // 判据是码，不是 e.grant / e.halt —— 429 的 busy 也带 grant 位，但它必须留在行上重试。
          // provider 402: the user's own account is out of balance. It is halted like the
          // terminal codes but keeps code='http' on the wire (no new enum). A proxy-route
          // 402 without a relay-named error stays ordinary http — that path is the relay's,
          // and its named credit_exhausted already halted above with its own sentence.
          const provider402 = code === 'http' && e && e.status === 402 && e.route !== 'proxy';
          if ((code && HALT_IMMEDIATE_SET.has(code) && !(e && e.stalled)) || provider402) {
            enterHalt(code, e);
            it._err = true; it._tries = 0;
            noteFail(e, code);
            return;
          }
          if (e && e.stalled) { it._err = true; it._tries = 0; noteFail({ code: 'stalled' }, 'stalled'); return; }  // 卡死 → 直接可重试，不进连续超时（code 独立，不是 timeout）
          // 400/429 streak: one count per run; the 3rd consecutive run halts the pump and
          // the engine card gets the threshold block. 1st/2nd remain the ordinary retry row.
          if (noteRunFailure(e, code)) {
            it._err = true; it._tries = 0;
            noteFail(e, code);
            return;
          }
          // 400 is non-retryable (retryable=false from translation-api): resending the same
          // bad shape cannot fix it. settle this unit now instead of burning MAX_RETRIES.
          if (e && e.retryable === false) {
            it._err = true; it._tries = 0;
            noteFail(e, code);
            return;
          }
          it._tries = (it._tries || 0) + 1;
          if (it._tries >= win.MAX_RETRIES) {
            it._err = true;   // exhausted → error UI
            // 连续 timeout 的熔断（domain-design §7，2026-09-27 裁定；取证 issue #472）。
            // 单个单元的 timeout 是「瞬时、可能自己好」——所以它按设计走重试计数。但**一串**
            // 单元连续超时是另一回事：bt_events 里 grant 路径 28 天 1 109 次 timeout，98% 来自
            // 10 台，最极端那台一天 397 次、挤在两小时（≈每 18 秒一次），而同期中继 avg 只有
            // 1.4 s（服务端与上游都没慢）—— 是客户端在高频面上自己把自己打垮。
            // 达阈值即 enterHalt('timeout')：未译单元置 error、不再发请求、retry() 解锁。
            // 非 timeout 的失败清零这条链：http / network / 429 是别的问题，不升格成停机。
            // 边界：`e.stalled`（单单元卡死 120 s）**不计入** —— 它上面已经直接给可点重试，
            // 且是「一个 promise 不落地」，与「一连串请求都超时」不是同一件事。
            timeoutStreak = code === 'timeout' ? timeoutStreak + 1 : 0;
            if (timeoutStreak >= win.TIMEOUT_STREAK_MAX) enterHalt('timeout');
            noteFail(e, code);
          } else {
            // Single Retry Owner (domain-design §4, 2026-12-14 2-A): respect Retry-After
            // (capped at 30 s) or BEL-571 5-class 429 cooldown (also capped at 30 s) /
            // bounded jitter over RETRY_GAP_MS before freeing _fetching.
            let classified = null;
            if (e && e.status === 429 && typeof UpstreamCooldown !== 'undefined'
                && UpstreamCooldown && typeof UpstreamCooldown.classifyUpstreamTrouble === 'function') {
              try {
                classified = UpstreamCooldown.classifyUpstreamTrouble(
                  e.status,
                  (e.serverMessage || e.message || ''),
                  e.retryAfter != null ? e.retryAfter : null,
                  Date.now(),
                  it._tries
                );
                if (classified && classified.kind) e.troubleKind = classified.kind;
              } catch (_) {}
            }
            const ra = e && Number.isFinite(e.retryAfter) && e.retryAfter >= 0 ? Math.min(e.retryAfter, 30000) : null;
            const ucDelay = (ra == null && classified && Number.isFinite(classified.cooldownMs) && classified.cooldownMs > 0)
              ? Math.min(classified.cooldownMs, 30000) : null;
            retryDelayMs = ra != null ? ra
              : (win.RETRY_GAP_MS >= 100
                ? (ucDelay != null ? Math.max(win.RETRY_GAP_MS, ucDelay) : win.RETRY_GAP_MS + Math.floor(Math.random() * 200))
                : win.RETRY_GAP_MS);
          } // exhausted → error UI
        }).finally(() => {
          clearTrackedTimer(stallTimer);
          if (isStale()) return;
          const gapTimer = trackTimer(setTimeout(() => {
            timers.delete(gapTimer);
            if (isStale()) return;
            it._fetching = false;
          }, retryDelayMs));
          it._gapTimer = gapTimer;
        });
      }
    }

    // Default display state: '' ready/nothing, 'pending' translating, 'error' gave up.
    function stateOf(it) {
      if (it.tr) return { state: '', translation: it.tr };
      if (it._err) return { state: 'error', translation: '' };
      if (!it._done) return { state: 'pending', translation: '' };
      return { state: '', translation: '' };
    }

    // 用户点重试 = 他自己决定再试一次（可能刚配好自带 key），解锁停机。
    // 这也是一次新运行：旧运行里已经报过的 code 不能把重试后的失败吞掉（BEL-274）。
    // 若本次重试解开了引擎停机，推进 epoch 并取消在途旧定时器，避免停机前的残余请求回写或再次停机。
    function retry(it) {
      const wasHalted = halted;
      endRun(); halted = false; haltCode = ''; timeoutStreak = 0;
      if (wasHalted) {
        epoch++;
        clearAllTimers();
        units.forEach((u) => { if (!u.tr && !u._done) u._fetching = false; });
      }
      if (it) {
        clearTrackedTimer(it._gapTimer);
        it._gapTimer = null;
        it._reqSeq = (it._reqSeq || 0) + 1;
        it._err = false; it._tries = 0; it._fetching = false;
      }
    }
    function reset() {
      epoch++;
      clearAllTimers();
      endRun();
      halted = false; haltCode = ''; timeoutStreak = 0;
      units.forEach((it) => {
        it.tr = ''; it._fetching = false; it._done = false; it._err = false; it._tries = 0; it._pg = null;
        it._detectWaits = 0; it._gapTimer = null; it._reqSeq = (it._reqSeq || 0) + 1;
      });
    }

    return { setUnits, appendUnits, setWindow, pump, stateOf, retry, reset,
      get halted() { return halted; }, get haltCode() { return haltCode; }, get units() { return units; },
      get runId() { return runId; }, get failKind() { return failKind; } };
  }

  // ─── Subtitle engine: createEngine specialized with a time-window scheduler ──
  // items: [{start, end, text}]. Keeps the existing YouTube-adapter API
  // (setItems/activeAt/stateOf(it,tMs)/items) so content-youtube is unaffected.
  function createSubtitleEngine(cfg) {
    const getCurrentTime = cfg.getCurrentTime;     // () => ms
    // MERGE, not replace: an adapter's override lists only the knobs it cares about,
    // so a replacement silently leaves every other tunable undefined — and an
    // undefined threshold fails open (`n <= undefined` is false), disabling the
    // feature it guards without a single test going red.
    const win = Object.assign({}, WINDOW, cfg.window);
    const engine = createEngine({
      translate: cfg.translate,
      window: win,
      kind: cfg.kind || 'subtitle',
      targetLang: cfg.targetLang,   // string or getter — passed through, read late
      detect: cfg.detect,
      onOk: cfg.onOk, onFail: cfg.onFail,   // 用量事件的两个钩子（docs/telemetry-design.md §3），可缺省
      // sliding window: only sentences from now to +AHEAD_MS
      // HOLD_MS widens the window backwards too: a live-tier sentence (§2.4) closes at
      // the moment it was spoken, so its `end` is already behind the playhead when it
      // arrives — with the plain `u.end < tMs` test it would never be translated at all.
      selectActive: (units) => {
        const tMs = getCurrentTime();
        const hold = win.HOLD_MS || 0;
        return units.filter((u) => !(u.end + hold < tMs || u.start > tMs + win.AHEAD_MS));
      },
    });

    // A sentence is active from its start until its end + HOLD_MS, but never past the
    // next sentence's start (the next one takes over). HOLD_MS = 0 ⇒ exactly `end`.
    function activeAt(tMs) {
      const items = engine.units;
      for (let i = items.length - 1; i >= 0; i--) {
        if (items[i].start <= tMs) {
          let until = items[i].end + (win.HOLD_MS || 0);
          const next = items[i + 1];
          if (next && next.start < until) until = Math.max(items[i].end, next.start);
          return tMs < until ? items[i] : null;
        }
      }
      return null;
    }
    // Both copies must move: createEngine merged its own `win` from ours.
    function setWindow(partial) { Object.assign(win, partial || {}); engine.setWindow(partial); }
    // Subtitle stateOf adds the anti-flicker GRACE (only show "pending" once we are
    // genuinely behind playback) on top of the generic state.
    function stateOf(it, tMs) {
      if (it.tr) return { state: '', translation: it.tr };
      if (it._err) return { state: 'error', translation: '' };
      if (!it._done && tMs - it.start > win.GRACE_MS) return { state: 'pending', translation: '' };
      return { state: '', translation: '' };
    }
    return {
      setItems: engine.setUnits, appendItems: engine.appendUnits, setWindow, pump: engine.pump, activeAt, stateOf,
      retry: engine.retry, reset: engine.reset, get items() { return engine.units; },
      get halted() { return engine.halted; }, get haltCode() { return engine.haltCode; },
      get runId() { return engine.runId; }, get failKind() { return engine.failKind; },
      get window() { return win; },
    };
  }

  // ─── Device layout (control-adapter signal) ────────────────────────────
  // "Mobile" = a touch device (phone / iPad) or a mobile UA. This is the SINGLE
  // source of truth used by the control adapters (content-main routing +
  // content-youtube button gating) to decide whether the page FAB drives everything
  // and NO separate in-player 译 button is shown. It is deliberately NOT keyed off the
  // m.youtube.com host, so a phone on the desktop-layout www.youtube.com is still
  // treated as mobile — otherwise the 译 button and the FAB collide as two near-
  // identical green circles.
  function isMobileLayout() {
    try {
      return (navigator.maxTouchPoints || 0) > 0
        || /iPhone|iPod|iPad|Android/i.test(navigator.userAgent || '');
    } catch (_) { return false; }
  }

  return {
    grantHaltMessage, haltMessage, haltAnchor,
    FAIL_CODES, HALT_IMMEDIATE, TIMEOUT_STREAK_MAX, classifyFail,
    FAIL_STREAK_MAX, FAIL_STREAK_IDLE_MS, failStreakOf,
    DEFAULT_TARGET_LANG, WINDOW, MERGE, MSG, t: i18n,
    isTranslated, isAlreadyTargetLanguage, isScriptDecidableTarget, detectorSaysTargetLanguage,
    looksLikeCode, endsSentence, joinCue, wordBreakIndex,
    mergeSentences, createCueMerger, createPager, createEngine, createSubtitleEngine, isMobileLayout,
  };
})();
