'use strict';
// eval/bench/lib/repetition-loop-guard.js — BEL-574 有界贪心复读循环检测与重试恢复（纯离线、零依赖）
//
// 与原生 Swift `app/native/asr-routing.swift` (`MTRepetitionLoopGuard`) 保持完全对等契约：
//   1. 检测周期 `1..32` 的连续重复块（period 1 >= 6 次，period 2..8 >= 4 次，period 9..32 >= 3 次）；
//   2. 返回精确的循环起始前缀下标 `loopStartIndex`（保留首份合法片段）与待禁用起始 token `bannedToken`；
//   3. 有界重试（默认 `maxRetries = 2`）复用已编码音频特征并按位置累加禁用集，全部重试仍循环则回退至无循环前缀截断；
//   4. 文本段后置守护 `sanitizeRepeatedText` 采用语种感知 Unicode NFC + 脚本分词，正常自然重复 0% 误触发且原样透传。

const { normalizeLocaleText } = require('./asr-adversarial-audit.js');

const DEFAULT_MAX_PERIOD = 32;
const DEFAULT_MAX_RETRIES = 2;

const NON_SPACE_CHAR_RE = /[\u3005\u3006\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\u0e00-\u0e7f\uf900-\ufaff]/u;
const TEXT_UNIT_RE = /[\u3005\u3006\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]|[\u0e00-\u0e7f]\p{M}*|(?:(?![\u3005\u3006\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\u0e00-\u0e7f\uf900-\ufaff])[\p{L}\p{N}])+(?:['’\-](?:(?![\u3005\u3006\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\u0e00-\u0e7f\uf900-\ufaff])[\p{L}\p{N}])+)*/gu;

function minRepeatsForPeriod(period) {
  if (!Number.isInteger(period) || period < 1 || period > 32) return null;
  if (period === 1) return 6;
  if (period <= 8) return 4;
  return 3;
}

function detectTrailingLoop(tokens, opts) {
  const list = Array.isArray(tokens) ? tokens : [];
  const n = list.length;
  const maxPeriod = Math.min(32, Math.max(1, (opts && opts.maxPeriod) || DEFAULT_MAX_PERIOD));
  if (n < 6) return null;
  const capP = Math.min(maxPeriod, Math.floor(n / 3));

  for (let p = 1; p <= capP; p++) {
    const need = minRepeatsForPeriod(p);
    if (!need || n < p * need) continue;
    const blockStart = n - p;
    if (list[blockStart] !== list[blockStart - p]) continue;
    let reps = 1;
    while (blockStart - reps * p >= 0) {
      const prevStart = blockStart - reps * p;
      let same = true;
      for (let k = 0; k < p; k++) {
        if (list[prevStart + k] !== list[blockStart + k]) {
          same = false;
          break;
        }
      }
      if (!same) break;
      reps += 1;
    }
    if (reps >= need) {
      const firstOccurrenceIndex = n - reps * p;
      const loopStartIndex = firstOccurrenceIndex + p;
      return {
        period: p,
        repeatCount: reps,
        firstOccurrenceIndex,
        loopStartIndex,
        bannedToken: list[loopStartIndex],
      };
    }
  }
  return null;
}

function detectRepetitionLoop(tokens, opts) {
  const list = Array.isArray(tokens) ? tokens : [];
  const n = list.length;
  const maxPeriod = Math.min(32, Math.max(1, (opts && opts.maxPeriod) || DEFAULT_MAX_PERIOD));
  if (n < 6) return null;
  const capP = Math.min(maxPeriod, Math.floor(n / 3));

  for (let i = 0; i < n; i++) {
    for (let p = 1; p <= capP; p++) {
      const need = minRepeatsForPeriod(p);
      if (!need || i + p * need > n) continue;
      if (list[i] !== list[i + p]) continue;
      let reps = 1;
      while (i + (reps + 1) * p <= n) {
        const base = i + reps * p;
        let same = true;
        for (let k = 0; k < p; k++) {
          if (list[i + k] !== list[base + k]) {
            same = false;
            break;
          }
        }
        if (!same) break;
        reps += 1;
      }
      if (reps >= need) {
        const loopStartIndex = i + p;
        return {
          period: p,
          repeatCount: reps,
          firstOccurrenceIndex: i,
          loopStartIndex,
          bannedToken: list[loopStartIndex],
        };
      }
    }
  }
  return null;
}

function decodeWithBoundedRecovery(cfg) {
  const encodeAudio = cfg && cfg.encodeAudio;
  const decode = cfg && cfg.decode;
  const maxRetries = Math.max(0, cfg && typeof cfg.maxRetries === 'number' ? cfg.maxRetries : DEFAULT_MAX_RETRIES);
  const maxPeriod = Math.min(32, Math.max(1, (cfg && cfg.maxPeriod) || DEFAULT_MAX_PERIOD));
  if (typeof encodeAudio !== 'function' || typeof decode !== 'function') {
    throw new TypeError('decodeWithBoundedRecovery requires encodeAudio and decode callbacks');
  }

  const features = encodeAudio();
  let current = decode(features, [], new Set()) || [];
  let match = detectRepetitionLoop(current, { maxPeriod });
  if (!match) {
    return {
      tokens: current,
      loopDetected: false,
      recoveredByRetry: false,
      truncatedFallback: false,
      retriesUsed: 0,
      firstMatch: null,
      bannedByIndex: new Map(),
    };
  }

  const firstMatch = match;
  const bannedByIndex = new Map();
  let retriesUsed = 0;

  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    retriesUsed = attempt;
    if (!bannedByIndex.has(match.loopStartIndex)) {
      bannedByIndex.set(match.loopStartIndex, new Set());
    }
    const bannedSet = bannedByIndex.get(match.loopStartIndex);
    bannedSet.add(match.bannedToken);

    const prefix = current.slice(0, match.loopStartIndex);
    const retried = decode(features, prefix, new Set(bannedSet)) || [];
    const nextMatch = detectRepetitionLoop(retried, { maxPeriod });
    if (!nextMatch) {
      return {
        tokens: retried,
        loopDetected: true,
        recoveredByRetry: true,
        truncatedFallback: false,
        retriesUsed,
        firstMatch,
        bannedByIndex,
      };
    }
    current = retried;
    match = nextMatch;
  }

  let truncated = current.slice(0, match.loopStartIndex);
  let rem = detectRepetitionLoop(truncated, { maxPeriod });
  while (rem) {
    truncated = truncated.slice(0, rem.loopStartIndex);
    rem = detectRepetitionLoop(truncated, { maxPeriod });
  }
  return {
    tokens: truncated,
    loopDetected: true,
    recoveredByRetry: false,
    truncatedFallback: true,
    retriesUsed,
    firstMatch,
    bannedByIndex,
  };
}

function decodeGreedyWithBoundedRecovery(cfg) {
  const encodeAudio = cfg && cfg.encodeAudio;
  const nextToken = cfg && cfg.nextToken;
  const eosToken = cfg ? cfg.eosToken : undefined;
  const maxSteps = Math.max(1, (cfg && cfg.maxSteps) || 256);
  const maxRetries = Math.max(0, cfg && typeof cfg.maxRetries === 'number' ? cfg.maxRetries : DEFAULT_MAX_RETRIES);
  const maxPeriod = Math.min(32, Math.max(1, (cfg && cfg.maxPeriod) || DEFAULT_MAX_PERIOD));
  if (typeof encodeAudio !== 'function' || typeof nextToken !== 'function') {
    throw new TypeError('decodeGreedyWithBoundedRecovery requires encodeAudio and nextToken callbacks');
  }

  const features = encodeAudio();
  const bannedByIndex = new Map();
  let prefix = [];
  let firstMatch = null;
  let lastSeq = [];
  let lastMatch = null;
  let retriesUsed = 0;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const seq = prefix.slice();
    let hit = null;
    while (seq.length < maxSteps) {
      const banned = bannedByIndex.get(seq.length) || new Set();
      const tok = nextToken(features, seq, new Set(banned));
      if (tok === eosToken) break;
      seq.push(tok);
      const m = detectTrailingLoop(seq, { maxPeriod });
      if (m) {
        hit = m;
        break;
      }
    }
    if (!hit) hit = detectRepetitionLoop(seq, { maxPeriod });
    if (!hit) {
      return {
        tokens: seq,
        loopDetected: attempt > 0,
        recoveredByRetry: attempt > 0,
        truncatedFallback: false,
        retriesUsed,
        firstMatch,
        bannedByIndex,
      };
    }
    if (!firstMatch) firstMatch = hit;
    lastSeq = seq;
    lastMatch = hit;
    if (attempt < maxRetries) {
      retriesUsed = attempt + 1;
      if (!bannedByIndex.has(hit.loopStartIndex)) {
        bannedByIndex.set(hit.loopStartIndex, new Set());
      }
      bannedByIndex.get(hit.loopStartIndex).add(hit.bannedToken);
      prefix = seq.slice(0, hit.loopStartIndex);
    }
  }

  let truncated = lastMatch ? lastSeq.slice(0, lastMatch.loopStartIndex) : lastSeq.slice();
  let rem = detectRepetitionLoop(truncated, { maxPeriod });
  while (rem) {
    truncated = truncated.slice(0, rem.loopStartIndex);
    rem = detectRepetitionLoop(truncated, { maxPeriod });
  }
  return {
    tokens: truncated,
    loopDetected: true,
    recoveredByRetry: false,
    truncatedFallback: true,
    retriesUsed,
    firstMatch,
    bannedByIndex,
  };
}

function tokenizeTextWithSpans(text, locale) {
  const raw = String(text == null ? '' : text);
  const units = [];
  TEXT_UNIT_RE.lastIndex = 0;
  let m;
  while ((m = TEXT_UNIT_RE.exec(raw)) !== null) {
    const piece = m[0];
    if (!piece) continue;
    const norm = NON_SPACE_CHAR_RE.test(piece)
      ? piece.normalize('NFC')
      : normalizeLocaleText(piece, locale);
    units.push({ norm, start: m.index, end: m.index + piece.length });
  }
  return units;
}

function sanitizeRepeatedText(text, opts) {
  const raw = String(text == null ? '' : text);
  const locale = opts && opts.lang;
  const maxPeriod = Math.min(32, Math.max(1, (opts && opts.maxPeriod) || DEFAULT_MAX_PERIOD));
  if (!raw) return { text: raw, truncated: false, match: null };
  const units = tokenizeTextWithSpans(raw, locale);
  if (units.length < 6) return { text: raw, truncated: false, match: null };
  const match = detectRepetitionLoop(units.map((u) => u.norm), { maxPeriod });
  if (!match || match.loopStartIndex <= 0 || match.loopStartIndex > units.length) {
    return { text: raw, truncated: false, match: null };
  }
  let cutEnd = units[match.loopStartIndex - 1].end;
  if (cutEnd < raw.length && /[.!?。！？]/.test(raw[cutEnd])) {
    cutEnd += 1;
  }
  return {
    text: raw.slice(0, cutEnd).trim(),
    truncated: true,
    match,
  };
}

module.exports = {
  DEFAULT_MAX_PERIOD,
  DEFAULT_MAX_RETRIES,
  minRepeatsForPeriod,
  detectTrailingLoop,
  detectRepetitionLoop,
  decodeWithBoundedRecovery,
  decodeGreedyWithBoundedRecovery,
  tokenizeTextWithSpans,
  sanitizeRepeatedText,
};
