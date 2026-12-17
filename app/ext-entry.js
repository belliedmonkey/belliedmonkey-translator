// app/ext-entry.js — 系统翻译扩展（iOS）在 JavaScriptCore 里的入口。
//
// `build/ext-bundle.js` 把它拼在 ExtEngine.js 的**最后**（前面那些模块都已挂好全局）。
// 原生侧只认这一个名字：`MTExt.translate(text, opts) -> Promise<结果>`。
//
// 这一层**只做三件事**：读配置、调 TranslationAPI、把失败翻译成原生能直接渲染的形状。
// 一切与「怎么发请求」有关的判断（四种 wire format、发哪些可选字段、中继、停机码）
// 都在下面那几个模块里，两个宿主同一份字节 —— 这里多一行判断，就是第二份实现的开始。
//
// 与 Mac 快速翻译面板（src/app/quick-model.js，原 app/quick.js）同形：同样先 resolveConfig、同样先问 needsSetup、
// 同样用 AppTargetLang 决定译入语言。那边是 WKWebView，这边是 JSC，形状一致是有意的。
'use strict';

var MTExt = (function () {
  // 弹层里要展示的失败形状。**不把原始错误抛给原生** —— 原生只会把它原样画在屏幕上，
  // 而用户看到 `TypeError: undefined is not an object` 学不到任何东西。错误码是既有那套
  // （translation-api 的 e.code），文案与出口由原生按码查表，和 Mac 面板同一张表。
  function fail(code, status) {
    return { ok: false, code: code || 'unknown', status: status || 0 };
  }

  // 未配置态：弹层要给的是「打开大肚猴翻译」而不是一句错误。
  // 判据用 EngineState.needsSetup —— 与设置页、Mac 面板同一个函数，不重判一遍。
  function needsSetup(s, tr) {
    return EngineState.needsSetup({ provider: tr.provider, apiKey: tr.apiKey, apiBaseUrl: tr.baseUrl });
  }

  // 长文分块预算对齐 HandoffCore.MAX_UNIT_CHARS（1200），CJK 密集文本收紧至 800 以避免译入英文时
  // 逼近 max_tokens=2000；若单块仍撞 output_truncated 则自适应二分重试，绝不静默返回残缺结果（BEL-429）。
  const MAX_UNIT_CHARS = (typeof HandoffCore !== 'undefined' && HandoffCore.MAX_UNIT_CHARS) || 1200;
  const DENSE_UNIT_CHARS = 800;
  const DENSE_RE = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af\u0e00-\u0e7f]/;
  const MAX_CONCURRENCY = 3;
  const MIN_BISECT_CHARS = 40;
  const MAX_BISECT_DEPTH = 4;

  function splitOverlongParagraph(para, cap) {
    let p = String(para || '').trim();
    const out = [];
    while (p.length > cap) {
      const head = p.slice(0, cap);
      let cut = -1;
      try {
        const m = head.match(/^[\s\S]*[\p{Sentence_Terminal}]["'”’）)]?\s*/u);
        if (m && m[0].length > cap * 0.4) cut = m[0].length;
      } catch (_) {
        const m = head.match(/^[\s\S]*[.!?。！？]["'”’）)]?\s*/);
        if (m && m[0].length > cap * 0.4) cut = m[0].length;
      }
      if (cut <= 0) {
        const sp = head.lastIndexOf(' ');
        if (sp > cap * 0.25) cut = sp + 1;
      }
      if (cut <= 0) cut = cap;
      const piece = p.slice(0, cut).trim();
      if (piece) out.push(piece);
      p = p.slice(cut).trim();
    }
    if (p) out.push(p);
    return out;
  }

  function chunkInput(src) {
    const cap = DENSE_RE.test(src) ? DENSE_UNIT_CHARS : MAX_UNIT_CHARS;
    if (src.length <= cap) return [{ text: src, sepBefore: '' }];
    const paras = src.split(/\r?\n\s*\r?\n/).map((p) => p.trim()).filter(Boolean);
    const chunks = [];
    let buf = '';
    const flushBuf = () => {
      if (!buf) return;
      chunks.push({ text: buf, sepBefore: chunks.length ? '\n\n' : '' });
      buf = '';
    };
    for (const para of paras) {
      if (para.length > cap) {
        flushBuf();
        const subs = splitOverlongParagraph(para, cap);
        for (let i = 0; i < subs.length; i++) {
          chunks.push({ text: subs[i], sepBefore: i === 0 ? (chunks.length ? '\n\n' : '') : 'intra' });
        }
        continue;
      }
      if (!buf) {
        buf = para;
      } else if (buf.length + 2 + para.length <= cap) {
        buf += '\n\n' + para;
      } else {
        flushBuf();
        buf = para;
      }
    }
    flushBuf();
    return chunks.length ? chunks : [{ text: src, sepBefore: '' }];
  }

  function bisectText(piece) {
    const s = String(piece || '').trim();
    if (s.length < MIN_BISECT_CHARS) return null;
    const mid = Math.floor(s.length / 2);
    // 1. Prefer paragraph boundary closest to midpoint
    let bestBreak = -1;
    let bestDist = Infinity;
    const paraRe = /\r?\n\s*\r?\n/g;
    let m;
    while ((m = paraRe.exec(s)) !== null) {
      const pos = m.index;
      if (pos > 0 && pos + m[0].length < s.length) {
        const d = Math.abs(pos - mid);
        if (d < bestDist) { bestDist = d; bestBreak = pos; }
      }
    }
    if (bestBreak > 0) {
      const a = s.slice(0, bestBreak).trim();
      const b = s.slice(bestBreak).trim();
      if (a && b) return { a, b, sep: '\n\n' };
    }
    // 2. Next prefer single newline near midpoint
    const nlLeft = s.lastIndexOf('\n', mid);
    const nlRight = s.indexOf('\n', mid);
    const nlPos = (nlLeft > s.length * 0.2 && (nlRight < 0 || mid - nlLeft <= nlRight - mid))
      ? nlLeft : (nlRight > 0 && nlRight < s.length * 0.8 ? nlRight : -1);
    if (nlPos > 0) {
      const a = s.slice(0, nlPos).trim();
      const b = s.slice(nlPos + 1).trim();
      if (a && b) return { a, b, sep: '\n' };
    }
    // 3. Sentence boundary / space near midpoint, else hard midpoint cut
    const cap = Math.max(Math.ceil(s.length * 0.55), Math.floor(MIN_BISECT_CHARS / 2));
    const head = s.slice(0, cap);
    let cut = -1;
    try {
      const sm = head.match(/^[\s\S]*[\p{Sentence_Terminal}]["'”’）)]?\s*/u);
      if (sm && sm[0].length >= s.length * 0.25 && sm[0].length < s.length) cut = sm[0].length;
    } catch (_) {
      const sm = head.match(/^[\s\S]*[.!?。！？]["'”’）)]?\s*/);
      if (sm && sm[0].length >= s.length * 0.25 && sm[0].length < s.length) cut = sm[0].length;
    }
    if (cut <= 0) {
      const sp = head.lastIndexOf(' ');
      if (sp >= s.length * 0.25) cut = sp + 1;
    }
    if (cut <= 0 || cut >= s.length) cut = mid;
    const a = s.slice(0, cut).trim();
    const b = s.slice(cut).trim();
    if (!a || !b) return null;
    return { a, b, sep: 'intra' };
  }

  function joinTranslated(a, b, sep) {
    if (!a) return b || '';
    if (!b) return a;
    if (sep === '\n\n' || sep === '\n') return a + sep + b;
    const dense = DENSE_RE.test(a.slice(-1)) && DENSE_RE.test(b.charAt(0));
    return a + (dense ? '' : ' ') + b;
  }

  // opts.lang：这一次弹层里用户改过的目标语言（只在本次有效 —— 扩展回写不了 App 的设置）。
  // 不传就按设置里的「译成」，再不然跟随系统界面语言。
  async function translate(text, opts) {
    const o = opts || {};
    const src = String(text == null ? '' : text);
    if (!src.trim()) return fail('empty');

    let s;
    try {
      s = await new Promise((r) => chrome.storage.local.get(null, (v) => r(v || {})));
    } catch (_) {
      return fail('no_settings');
    }

    const tr = LearnNotes.resolveConfig(s);   // 引擎三元组的唯一解析处，与设置页 / Mac 面板同一个
    if (needsSetup(s, tr)) return fail('needs_setup');

    // 回落值写死在这里而不是取 TranslationCore.DEFAULT_TARGET_LANG：这一份包**不带**
    // translation-core（33 KB 的字幕引擎，翻一段文字用不上），而 AppTargetLang.resolve
    // 本来就要一个显式的 fallback 参数。
    const lang = o.lang || AppTargetLang.resolve(s, o.uiLang || '', 'zh-CN');
    const resolvedProvider = TranslationAPI.resolveProvider(tr.provider);
    const chunks = chunkInput(src);

    async function translatePiece(piece, depth) {
      try {
        const out = await TranslationAPI.translate(
          piece, lang, resolvedProvider,
          tr.apiKey, tr.baseUrl || '', tr.model || '',
        );
        // 成功的判据与别处一致（§5.3）：**非空**，而不是「与原文不同」——
        // 同语言、专有名词、数字，译文本来就可能与原文逐字相同。
        if (!out || !String(out).trim()) {
          const e = new Error('empty_result');
          e.code = 'empty_result';
          throw e;
        }
        return String(out).trim();
      } catch (e) {
        if (e && e.code === 'output_truncated' && depth < MAX_BISECT_DEPTH) {
          const halves = bisectText(piece);
          if (halves) {
            const left = await translatePiece(halves.a, depth + 1);
            const right = await translatePiece(halves.b, depth + 1);
            return joinTranslated(left, right, halves.sep);
          }
        }
        throw e;
      }
    }

    const t0 = Date.now();
    try {
      let out;
      if (chunks.length === 1) {
        out = await translatePiece(chunks[0].text, 0);
      } else {
        const results = new Array(chunks.length);
        let next = 0;
        let firstErr = null;
        const worker = async () => {
          while (!firstErr && next < chunks.length) {
            const idx = next++;
            try {
              results[idx] = await translatePiece(chunks[idx].text, 0);
            } catch (err) {
              if (!firstErr) firstErr = err;
              return;
            }
          }
        };
        const count = Math.min(MAX_CONCURRENCY, chunks.length);
        await Promise.all(Array.from({ length: count }, worker));
        if (firstErr) throw firstErr;
        out = results[0] || '';
        for (let i = 1; i < results.length; i++) {
          out = joinTranslated(out, results[i], chunks[i].sepBefore);
        }
      }
      if (!out || !String(out).trim()) return fail('empty_result');
      return { ok: true, text: out, lang, provider: resolvedProvider, ms: Date.now() - t0 };
    } catch (e) {
      return fail(e && e.code, e && e.status);
    }
  }

  // 原生在建上下文之后会调一次，确认这一份包真的起来了（就绪 3–10 ms，尖刺 T1）。
  // 返回值里不带任何设置 —— 探活就是探活，不顺便泄漏 key 的长度之类。
  function ready() {
    return {
      ok: typeof TranslationAPI !== 'undefined' && typeof TranslationAPI.translate === 'function',
      host: MT_HOST,
    };
  }

  return { translate, ready };
}());

// JSC 里 `var` 挂不到全局对象上（取决于求值方式），显式挂一次，原生按名字取。
if (typeof globalThis !== 'undefined') globalThis.MTExt = MTExt;
