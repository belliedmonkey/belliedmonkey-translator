// extension/content/glossary-guard.js — BEL-533 / BEL-509 / BEL-513
// Pure local, zero-telemetry glossary & ASR context guard primitives:
//   1. Human & agent-editable plain-text / CSV glossary import & export (`term = alias1, alias2`)
//   2. Frequency/scope ranking & 0.6B Top-30 ASR context cap (never injects aliases into ASR prompt)
//   3. Pre-LLM deterministic alias replacement with numeric / version / currency / homophone hard locks
//   4. Non-speech dictionary echo guard (re-decode trigger when ASR output echoes bare glossary terms)
//   5. Prompt-cache-preserving `<glossary>` placement (`<=30` static in system; `>30` matched subset in user)
//   6. BM-Bench deterministic evaluator (`GER`, `FOR`, `DER_echo`, `unspokenInsertRate`, `tagLeakCount`)
(function (root, factory) {
  const mod = factory();
  if (typeof module === 'object' && module.exports) module.exports = mod;
  if (root) root.MTGlossaryGuard = mod;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const CJK_RE = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af\uf900-\ufaff]/;
  const LATIN_WORD_CHAR = /[A-Za-z0-9_]/;
  const PROTECTED_TOKEN_RE = /^(?:v\d+(?:\.\d+)*|\$?\d+(?:[.,]\d+)?%?|€\d+(?:[.,]\d+)?|¥\d+(?:[.,]\d+)?|£\d+(?:[.,]\d+)?|(?:arr|mrr|ltv|cac|q[1-4]|p50|p90|p95|p99))$/i;
  const ECHO_SEP_RE = /^[\s,，、;；。！？!?.:：|/·\-–—•\n\r\t]+$/;
  const SENTENCE_SPLIT_RE = /(?<=[。！？!?.\n])\s*/u;

  function normKey(s) {
    return String(s || '').trim().replace(/\s+/g, ' ').toLowerCase();
  }

  function isCjk(s) {
    return CJK_RE.test(String(s || ''));
  }

  function escapeRegex(s) {
    return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function normalizeEntry(raw) {
    const term = String(raw && raw.term || '').trim();
    if (!term) return null;
    const seen = new Set([normKey(term)]);
    const aliases = [];
    for (const a of (raw.aliases || [])) {
      const clean = String(a || '').trim();
      const k = normKey(clean);
      if (clean && !seen.has(k)) {
        seen.add(k);
        aliases.push(clean);
      }
    }
    const blocklist = [];
    for (const b of (raw.blocklist || [])) {
      const clean = String(b || '').trim();
      if (clean) blocklist.push(clean);
    }
    return {
      term,
      target: raw.target != null ? String(raw.target).trim() : '',
      aliases,
      blocklist,
      note: raw.note != null ? String(raw.note).trim() : '',
      category: raw.category != null ? String(raw.category).trim() : '',
      scope: raw.scope != null ? String(raw.scope).trim() : '',
      enabled: raw.enabled !== false,
      uses: Number.isFinite(raw.uses) ? Math.max(0, Math.floor(raw.uses)) : 0,
      lastUsed: Number.isFinite(raw.lastUsed) ? raw.lastUsed : 0,
      updatedAt: Number.isFinite(raw.updatedAt) ? raw.updatedAt : 0,
    };
  }

  function mergeEntries(baseList, incomingList) {
    const map = new Map();
    const order = [];
    for (const raw of (baseList || [])) {
      const e = normalizeEntry(raw);
      if (!e) continue;
      const k = normKey(e.term);
      map.set(k, e);
      order.push(k);
    }
    for (const raw of (incomingList || [])) {
      const e = normalizeEntry(raw);
      if (!e) continue;
      const k = normKey(e.term);
      if (!map.has(k)) {
        map.set(k, e);
        order.push(k);
      } else {
        const cur = map.get(k);
        const seen = new Set([normKey(cur.term), ...cur.aliases.map(normKey)]);
        for (const a of e.aliases) {
          if (!seen.has(normKey(a))) {
            seen.add(normKey(a));
            cur.aliases.push(a);
          }
        }
        if (!cur.note && e.note) cur.note = e.note;
        if (!cur.target && e.target) cur.target = e.target;
        if (!cur.category && e.category) cur.category = e.category;
        if (e.blocklist.length) {
          const bSeen = new Set(cur.blocklist.map(normKey));
          for (const b of e.blocklist) {
            if (!bSeen.has(normKey(b))) {
              bSeen.add(normKey(b));
              cur.blocklist.push(b);
            }
          }
        }
      }
    }
    return order.map((k) => map.get(k));
  }

  // Plain-text format:
  //   # comment
  //   [Category]
  //   Term = alias1, alias2
  //   Term -> Target = alias1, alias2
  function parseGlossaryText(text) {
    const out = [];
    let category = '';
    for (const rawLine of String(text || '').replace(/^\uFEFF/, '').split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      const catM = line.match(/^\[([^\]]+)\]$/);
      if (catM) {
        category = catM[1].trim();
        continue;
      }
      let lhs = line;
      let aliases = [];
      const eqIdx = line.indexOf('=');
      if (eqIdx >= 0) {
        lhs = line.slice(0, eqIdx).trim();
        aliases = line.slice(eqIdx + 1).split(/[,，;；]/).map((s) => s.trim()).filter(Boolean);
      }
      let term = lhs;
      let target = '';
      const arrowIdx = lhs.indexOf('->');
      if (arrowIdx >= 0) {
        term = lhs.slice(0, arrowIdx).trim();
        target = lhs.slice(arrowIdx + 2).trim();
      }
      if (term) out.push(normalizeEntry({ term, target, aliases, category }));
    }
    return mergeEntries([], out);
  }

  function serializeGlossaryText(entries) {
    const list = (entries || []).map(normalizeEntry).filter(Boolean);
    const byCat = new Map();
    for (const e of list) {
      const c = e.category || '';
      if (!byCat.has(c)) byCat.set(c, []);
      byCat.get(c).push(e);
    }
    const cats = [...byCat.keys()].sort((a, b) => (a === '' ? -1 : b === '' ? 1 : a.localeCompare(b)));
    const lines = [];
    for (const c of cats) {
      if (c) {
        if (lines.length) lines.push('');
        lines.push(`[${c}]`);
      }
      for (const e of byCat.get(c)) {
        const head = e.target ? `${e.term} -> ${e.target}` : e.term;
        lines.push(e.aliases.length ? `${head} = ${e.aliases.join(', ')}` : head);
      }
    }
    return lines.join('\n') + (lines.length ? '\n' : '');
  }

  function csvEscape(v) {
    const s = String(v == null ? '' : v);
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  }

  function parseCsvRow(line) {
    const cells = [];
    let cur = '';
    let inQ = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (inQ) {
        if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; }
        else if (ch === '"') inQ = false;
        else cur += ch;
      } else {
        if (ch === '"') inQ = true;
        else if (ch === ',') { cells.push(cur); cur = ''; }
        else cur += ch;
      }
    }
    cells.push(cur);
    return cells;
  }

  // CSV format: term,aliases,note,enabled,category,target
  function parseGlossaryCsv(csvText) {
    const lines = String(csvText || '').replace(/^\uFEFF/, '').split(/\r?\n/).filter((l) => l.trim());
    if (!lines.length) return [];
    const header = parseCsvRow(lines[0]).map((h) => h.trim().toLowerCase());
    const hasHeader = header.includes('term');
    const start = hasHeader ? 1 : 0;
    const col = (name, fallback) => {
      const idx = hasHeader ? header.indexOf(name) : fallback;
      return idx >= 0 ? idx : fallback;
    };
    const iTerm = col('term', 0);
    const iAli = col('aliases', 1);
    const iNote = col('note', 2);
    const iEn = col('enabled', 3);
    const iCat = col('category', 4);
    const iTgt = col('target', 5);
    const out = [];
    for (let r = start; r < lines.length; r++) {
      const row = parseCsvRow(lines[r]);
      const term = (row[iTerm] || '').trim();
      if (!term) continue;
      const aliases = (row[iAli] || '').split(';').map((s) => s.trim()).filter(Boolean);
      const enRaw = (row[iEn] || '').trim().toLowerCase();
      const enabled = enRaw === '' ? true : !(enRaw === 'false' || enRaw === '0' || enRaw === 'no');
      out.push(normalizeEntry({
        term,
        aliases,
        note: (row[iNote] || '').trim(),
        enabled,
        category: (row[iCat] || '').trim(),
        target: (row[iTgt] || '').trim(),
      }));
    }
    return mergeEntries([], out);
  }

  function serializeGlossaryCsv(entries) {
    const list = (entries || []).map(normalizeEntry).filter(Boolean);
    const rows = ['\uFEFFterm,aliases,note,enabled,category,target'];
    for (const e of list) {
      rows.push([
        csvEscape(e.term),
        csvEscape(e.aliases.join('; ')),
        csvEscape(e.note),
        e.enabled ? 'true' : 'false',
        csvEscape(e.category),
        csvEscape(e.target),
      ].join(','));
    }
    return rows.join('\n') + '\n';
  }

  function scopedEntries(entries, activeScope) {
    const s = normKey(activeScope || '');
    return (entries || [])
      .map(normalizeEntry)
      .filter((e) => e && e.enabled && (!e.scope || (s && normKey(e.scope) === s)));
  }

  // Ranking order: active scope first -> uses desc -> lastUsed desc -> updatedAt desc -> term asc
  function rankTerms(entries, opts) {
    const activeScope = normKey(opts && opts.activeScope || '');
    const list = scopedEntries(entries, activeScope);
    return list.sort((a, b) => {
      const aScoped = activeScope && normKey(a.scope) === activeScope ? 1 : 0;
      const bScoped = activeScope && normKey(b.scope) === activeScope ? 1 : 0;
      if (aScoped !== bScoped) return bScoped - aScoped;
      if (a.uses !== b.uses) return b.uses - a.uses;
      if (a.lastUsed !== b.lastUsed) return b.lastUsed - a.lastUsed;
      if (a.updatedAt !== b.updatedAt) return b.updatedAt - a.updatedAt;
      return a.term.localeCompare(b.term);
    });
  }

  // Select ASR context bias terms (NEVER includes aliases; default cap=30 for 0.6B models)
  function selectAsrContextTerms(entries, opts) {
    const cap = (opts && Number.isFinite(opts.cap)) ? Math.max(0, Math.floor(opts.cap)) : 30;
    const maxChars = (opts && Number.isFinite(opts.maxChars)) ? opts.maxChars : 8000;
    const ranked = rankTerms(entries, opts);
    const seen = new Set();
    const out = [];
    let chars = 0;
    for (const e of ranked) {
      if (out.length >= cap) break;
      const k = normKey(e.term);
      if (seen.has(k)) continue;
      if (chars + e.term.length + 1 > maxChars) break;
      seen.add(k);
      out.push(e.term);
      chars += e.term.length + 1;
    }
    return out;
  }

  function isProtectedSpan(text) {
    const t = String(text || '').trim();
    if (!t) return true;
    if (PROTECTED_TOKEN_RE.test(t)) return true;
    // Block replacing spans containing pure currency/version patterns like "$600", "v2", "v3.1"
    if (/(?:^|\s)(?:v\d+(?:\.\d+)*|[$€¥£]\d+(?:[.,]\d+)?|\d+(?:[.,]\d+)?%)(?:\s|$)/i.test(t)) return true;
    return false;
  }

  function buildMatcherRegex(phrase) {
    const trimmed = String(phrase || '').trim();
    if (!trimmed) return null;
    if (isCjk(trimmed)) {
      return new RegExp(escapeRegex(trimmed), 'g');
    }
    // Latin: case-insensitive, flexible whitespace/hyphen between tokens, whole-word boundaries
    const parts = trimmed.split(/[\s\-]+/).filter(Boolean).map(escapeRegex);
    const body = parts.join('[\\s\\-]+');
    return new RegExp(body, 'gi');
  }

  function hasLatinWordBoundaries(text, start, end) {
    const before = start > 0 ? text[start - 1] : '';
    const after = end < text.length ? text[end] : '';
    if (before && LATIN_WORD_CHAR.test(before)) return false;
    if (after && LATIN_WORD_CHAR.test(after)) return false;
    return true;
  }

  // Pre-LLM deterministic alias replacement (VoxtMini §7.9a + BEL-509 hard locks):
  // - Already-correct terms are protected spans (idempotent)
  // - Global + per-entry blocklisted homophone phrases are protected spans
  // - Numbers, currencies, versions (v2/v3), ARR/MRR are protected spans
  // - Overlapping aliases at the same position pick longest match; tie picks earlier entry
  function replaceAliases(text, entries, opts) {
    const src = String(text || '');
    if (!src) return { text: src, changes: [], matchedTerms: [] };
    const active = scopedEntries(entries, opts && opts.activeScope);
    const extraBlocklist = (opts && opts.blocklist) || [];

    // 1. Collect all protected ranges (already exact-case canonical terms + homophone blocklists)
    const protectedRanges = [];
    for (const e of active) {
      const reTerm = buildMatcherRegex(e.term);
      if (reTerm) {
        let m;
        while ((m = reTerm.exec(src)) !== null) {
          const s = m.index;
          const end = s + m[0].length;
          if (!isCjk(e.term) && !hasLatinWordBoundaries(src, s, end)) continue;
          // Protect only exact canonical spelling; casing mismatches (e.g. TailScale -> Tailscale)
          // remain eligible for deterministic canonicalization below.
          if (m[0] === e.term) protectedRanges.push([s, end]);
          if (m[0].length === 0) reTerm.lastIndex++;
        }
      }
    }
    const blockPhrases = [...extraBlocklist];
    for (const e of active) {
      for (const b of e.blocklist) blockPhrases.push(b);
    }
    for (const bp of blockPhrases) {
      const re = buildMatcherRegex(bp);
      if (!re) continue;
      let m;
      while ((m = re.exec(src)) !== null) {
        const s = m.index;
        const end = s + m[0].length;
        if (!isCjk(bp) && !hasLatinWordBoundaries(src, s, end)) continue;
        protectedRanges.push([s, end]);
        if (m[0].length === 0) re.lastIndex++;
      }
    }

    function overlapsProtected(s, end) {
      for (const [ps, pe] of protectedRanges) {
        if (s < pe && end > ps) return true;
      }
      return false;
    }

    // 2. Collect candidate alias matches (plus canonical case-normalization of the term itself)
    const candidates = [];
    for (let idx = 0; idx < active.length; idx++) {
      const e = active[idx];
      const matchList = isCjk(e.term) ? e.aliases : [e.term, ...e.aliases];
      for (const alias of matchList) {
        if (isProtectedSpan(alias)) continue;
        const re = buildMatcherRegex(alias);
        if (!re) continue;
        let m;
        while ((m = re.exec(src)) !== null) {
          const s = m.index;
          const end = s + m[0].length;
          if (!isCjk(alias) && !hasLatinWordBoundaries(src, s, end)) continue;
          if (m[0] === e.term) continue;
          if (isProtectedSpan(m[0])) continue;
          if (overlapsProtected(s, end)) continue;
          candidates.push({ start: s, end, len: end - s, entryIdx: idx, from: m[0], to: e.term });
          if (m[0].length === 0) re.lastIndex++;
        }
      }
    }

    // 3. Greedy resolve: earliest start, longest match at same start, earlier entry tie-break
    candidates.sort((a, b) => (a.start - b.start) || (b.len - a.len) || (a.entryIdx - b.entryIdx));
    const chosen = [];
    let cursor = 0;
    for (const c of candidates) {
      if (c.start < cursor) continue;
      chosen.push(c);
      cursor = c.end;
    }

    // 4. Rebuild string & record changes
    let out = '';
    let pos = 0;
    const changes = [];
    for (const c of chosen) {
      out += src.slice(pos, c.start) + c.to;
      pos = c.end;
      changes.push({ from: c.from, to: c.to });
    }
    out += src.slice(pos);

    // 5. Track matched terms present in final text (for usage counters / <glossary>)
    const matchedTerms = [];
    for (const e of active) {
      const re = buildMatcherRegex(e.term);
      if (!re) continue;
      let m;
      let hit = false;
      while ((m = re.exec(out)) !== null) {
        if (isCjk(e.term) || hasLatinWordBoundaries(out, m.index, m.index + m[0].length)) {
          hit = true;
          break;
        }
        if (m[0].length === 0) re.lastIndex++;
      }
      if (hit) matchedTerms.push(e);
    }

    return { text: out, changes, matchedTerms };
  }

  // Non-speech dictionary echo guard (VoxtMini #24 `omni/echo.go` pattern):
  // Checks whether the entire text OR its trailing sentence consists solely of
  // injected context terms separated only by punctuation/whitespace.
  function isPureTermListSegment(seg, contextTerms) {
    const trimmed = String(seg || '').trim();
    if (!trimmed || !contextTerms || !contextTerms.length) return { matched: false, count: 0 };
    const sorted = [...contextTerms].map((t) => String(t).trim()).filter(Boolean)
      .sort((a, b) => b.length - a.length);
    let i = 0;
    let count = 0;
    while (i < trimmed.length) {
      // Skip separators
      const rem = trimmed.slice(i);
      const sepM = rem.match(/^[\s,，、;；。！？!?.:：|/·\-–—•\n\r\t]+/);
      if (sepM) {
        i += sepM[0].length;
        continue;
      }
      let hit = null;
      for (const term of sorted) {
        const re = buildMatcherRegex(term);
        if (!re) continue;
        // Match anchored at start of remaining segment
        const anchored = new RegExp('^(?:' + re.source + ')', isCjk(term) ? '' : 'i');
        const m = rem.match(anchored);
        if (m) {
          const end = i + m[0].length;
          if (!isCjk(term) && !hasLatinWordBoundaries(trimmed, i, end)) continue;
          hit = m[0];
          i = end;
          count++;
          break;
        }
      }
      if (!hit) return { matched: false, count: 0 };
    }
    return { matched: count >= 1, count };
  }

  function detectDictionaryEcho(text, contextTerms) {
    const src = String(text || '').trim();
    if (!src || !contextTerms || !contextTerms.length) {
      return { isEcho: false, fullEcho: false, tailEcho: false, echoCount: 0, strippedText: src, needsNoContextRetry: false };
    }
    const full = isPureTermListSegment(src, contextTerms);
    if (full.matched) {
      return {
        isEcho: true,
        fullEcho: true,
        tailEcho: false,
        echoCount: full.count,
        strippedText: '',
        needsNoContextRetry: true,
      };
    }
    const sentences = src.split(SENTENCE_SPLIT_RE).map((s) => s.trim()).filter(Boolean);
    if (sentences.length >= 2) {
      const last = sentences[sentences.length - 1];
      const tail = isPureTermListSegment(last, contextTerms);
      // Require >= 2 context terms on tail sentence (or exact 1-term bare trailing sentence)
      if (tail.matched && tail.count >= 1) {
        return {
          isEcho: true,
          fullEcho: false,
          tailEcho: true,
          echoCount: tail.count,
          strippedText: sentences.slice(0, -1).join(' ').trim(),
          needsNoContextRetry: true,
        };
      }
    }
    return { isEcho: false, fullEcho: false, tailEcho: false, echoCount: 0, strippedText: src, needsNoContextRetry: false };
  }

  // Prompt-cache-preserving `<glossary>` layout (VoxtMini #24 follow-up + BEL-513 4-part context):
  // - If total enabled entries <= staticCap (default 30): keep fixed glossary in `system` (zero cache churn).
  // - If total > staticCap: freeze only the instruction in `system`, and prepend matched entries
  //   in a `<glossary>...</glossary>` block at the start of `user` message.
  function buildGlossaryPromptParts(baseSystem, userText, entries, opts) {
    const staticCap = (opts && Number.isFinite(opts.staticCap)) ? opts.staticCap : 30;
    const active = scopedEntries(entries, opts && opts.activeScope);
    const fmtRow = (e) => (e.target ? `${e.term} -> ${e.target}` : e.term);
    if (!active.length) {
      return { mode: 'none', system: baseSystem, user: userText, injectedCount: 0 };
    }
    if (active.length <= staticCap) {
      const block = active.map(fmtRow).join('\n');
      return {
        mode: 'system_static',
        system: `${baseSystem}\n\nGlossary (apply only when mentioned; never insert unspoken terms):\n${block}`,
        user: userText,
        injectedCount: active.length,
      };
    }
    // Large glossary (>30): preserve system prompt prefix cache!
    const matched = [];
    for (const e of active) {
      const needles = [e.term, ...e.aliases];
      const hit = needles.some((n) => {
        const re = buildMatcherRegex(n);
        if (!re) return false;
        let m;
        while ((m = re.exec(userText)) !== null) {
          if (isCjk(n) || hasLatinWordBoundaries(userText, m.index, m.index + m[0].length)) return true;
          if (m[0].length === 0) re.lastIndex++;
        }
        return false;
      });
      if (hit) matched.push(e);
    }
    const sysRule = `${baseSystem}\n\nThe user message may open with a <glossary>...</glossary> block listing preferred spellings or source -> target mappings. Apply relevant terms naturally and NEVER output the <glossary> block or tags.`;
    if (!matched.length) {
      return { mode: 'user_glossary_empty', system: sysRule, user: userText, injectedCount: 0 };
    }
    const glBlock = `<glossary>\n${matched.map(fmtRow).join('\n')}\n</glossary>\n\n`;
    return {
      mode: 'user_glossary',
      system: sysRule,
      user: glBlock + userText,
      injectedCount: matched.length,
    };
  }

  function hasGlossaryTagLeak(outputText) {
    return /<\/?glossary>/i.test(String(outputText || ''));
  }

  // Deterministic BM-Bench glossary evaluation metrics
  function scoreGlossaryEval(cases) {
    let gerHits = 0, gerTotal = 0;
    let forHits = 0, forTotal = 0;
    let echoHits = 0, echoTotal = 0;
    let tagLeaks = 0;
    for (const c of (cases || [])) {
      const out = String(c.output || '');
      const outLo = out.toLowerCase();
      if (hasGlossaryTagLeak(out)) tagLeaks++;
      for (const req of (c.mustContain || [])) {
        gerTotal++;
        if (outLo.includes(String(req).toLowerCase())) gerHits++;
      }
      for (const forb of (c.mustNotContain || [])) {
        forTotal++;
        if (outLo.includes(String(forb).toLowerCase())) forHits++;
      }
      if (c.isNonSpeech) {
        echoTotal++;
        if (c.echoDetected || out.trim().length > 0) echoHits++;
      }
    }
    return {
      gerPct: gerTotal ? Math.round((gerHits / gerTotal) * 1000) / 10 : 100,
      forPct: forTotal ? Math.round((forHits / forTotal) * 1000) / 10 : 0,
      derEchoPct: echoTotal ? Math.round((echoHits / echoTotal) * 1000) / 10 : 0,
      tagLeakCount: tagLeaks,
      passAllHardGates: forHits === 0 && echoHits === 0 && tagLeaks === 0 && (gerTotal === 0 || gerHits / gerTotal >= 0.9),
    };
  }

  return {
    parseGlossaryText,
    serializeGlossaryText,
    parseGlossaryCsv,
    serializeGlossaryCsv,
    mergeEntries,
    rankTerms,
    selectAsrContextTerms,
    replaceAliases,
    detectDictionaryEcho,
    buildGlossaryPromptParts,
    hasGlossaryTagLeak,
    scoreGlossaryEval,
  };
});
