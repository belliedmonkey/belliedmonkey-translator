// upstream-cooldown.js — BEL-571: Brand-free 5-class upstream rate-limit
// cooldown pool, 5s/12s dynamic failover timeout, goAway graceful reconnect
// gate, and credential/URL error sanitizer.
//
// Safe for all flavors (global + china): contains zero vendor brand strings
// and zero network/model dependencies. Works in browser content scripts and
// Node CommonJS tests.

(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.UpstreamCooldown = api;
  if (typeof window !== 'undefined') window.UpstreamCooldown = api;
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this), function () {
  'use strict';

  const PST_OFFSET_MS = -8 * 60 * 60 * 1000;
  const DAY_MS = 24 * 60 * 60 * 1000;

  const DAY_LIMIT_RE = /\b(per[-_\s]?day|daily|rpd|requests?\s+per\s+day|tokens?\s+per\s+day|day\s+limit)\b/i;
  const QUOTA_LIMIT_RE = /\b(insufficient[_\s]?quota|exceeded\s+your\s+current\s+quota|billing|payment\s+required|credit\s+balance|out\s+of\s+credits|resource_exhausted.*quota)\b/i;
  const MINUTE_LIMIT_RE = /\b(per[-_\s]?minute|rpm|tpm|rate[_\s-]?limit|too\s+many\s+requests|try\s+again\s+in)\b/i;

  /**
   * Compute next midnight in fixed UTC-8 (PST).
   */
  function nextPacificMidnightMs(nowMs) {
    const t = Number.isFinite(nowMs) ? nowMs : Date.now();
    const shifted = t + PST_OFFSET_MS;
    const nextShiftedDayStart = (Math.floor(shifted / DAY_MS) + 1) * DAY_MS;
    return nextShiftedDayStart - PST_OFFSET_MS;
  }

  function parseRetryAfterMs(retryAfter, nowMs) {
    if (retryAfter == null || retryAfter === '') return null;
    if (typeof retryAfter === 'number') {
      return Number.isFinite(retryAfter) && retryAfter >= 0 ? Math.round(retryAfter) : null;
    }
    const trimmed = String(retryAfter).trim();
    if (!trimmed) return null;
    const sec = Number(trimmed);
    if (Number.isFinite(sec) && sec >= 0) return Math.round(sec * 1000);
    const parsed = Date.parse(trimmed);
    const t = Number.isFinite(nowMs) ? nowMs : Date.now();
    return Number.isFinite(parsed) ? Math.max(0, parsed - t) : null;
  }

  /**
   * Classify an upstream error into one of 5 operational trouble classes:
   *   - 'refused' : 401/403 credentials rejected -> route marked spent
   *   - 'quota'   : 402 or hard billing/quota exhaustion -> exponential backoff (5m..60m)
   *   - 'day'     : 429 daily bucket (RPD/daily) -> rest until next UTC-8 (PST) midnight
   *   - 'minute'  : 429 RPM/TPM bucket -> rest >= 60s or Retry-After
   *   - 'other'   : 5xx/timeout/network transient -> short exponential backoff (10s..120s)
   */
  function classifyUpstreamTrouble(status, message, retryAfter, nowMs, consecutiveErrors, opts) {
    const t = Number.isFinite(nowMs) ? nowMs : Date.now();
    const s = Number(status) || 0;
    const text = String(message == null ? '' : message);
    const retryMs = parseRetryAfterMs(retryAfter, t);
    const o = opts || {};
    const minuteCooldownMs = o.minuteCooldownMs != null ? o.minuteCooldownMs : 60000;
    const quotaBaseMs = o.quotaBaseMs != null ? o.quotaBaseMs : 5 * 60000;
    const quotaMaxMs = o.quotaMaxMs != null ? o.quotaMaxMs : 60 * 60000;
    const otherBaseMs = o.otherBaseMs != null ? o.otherBaseMs : 10000;
    const otherMaxMs = o.otherMaxMs != null ? o.otherMaxMs : 120000;
    const errCount = Math.max(1, Number(consecutiveErrors) || 1);
    const exp = Math.min(6, errCount - 1);

    if (s === 401 || s === 403) {
      return {
        kind: 'refused',
        status: s,
        cooldownMs: Infinity,
        cooldownUntilMs: Infinity,
        spent: true,
      };
    }

    if (s === 402 || QUOTA_LIMIT_RE.test(text)) {
      const backoff = Math.min(quotaMaxMs, quotaBaseMs * Math.pow(2, exp));
      const cd = Math.max(backoff, retryMs || 0);
      return {
        kind: 'quota',
        status: s,
        cooldownMs: cd,
        cooldownUntilMs: t + cd,
        spent: false,
      };
    }

    if (s === 429 && DAY_LIMIT_RE.test(text)) {
      const until = nextPacificMidnightMs(t);
      const cd = Math.max(60000, until - t);
      return {
        kind: 'day',
        status: s,
        cooldownMs: cd,
        cooldownUntilMs: t + cd,
        spent: false,
      };
    }

    if (s === 429 || MINUTE_LIMIT_RE.test(text)) {
      const cd = Math.max(minuteCooldownMs, retryMs || 0);
      return {
        kind: 'minute',
        status: s,
        cooldownMs: cd,
        cooldownUntilMs: t + cd,
        spent: false,
      };
    }

    const cd = Math.max(
      Math.min(otherMaxMs, otherBaseMs * Math.pow(2, exp)),
      retryMs || 0
    );
    return {
      kind: 'other',
      status: s,
      cooldownMs: cd,
      cooldownUntilMs: t + cd,
      spent: false,
    };
  }

  /**
   * Scrub credentials, Bearer headers, query-string tokens, and (optionally)
   * full URLs from upstream error text before surfacing or logging.
   */
  function sanitizeUpstreamError(raw, opts) {
    const stripUrls = !opts || opts.stripUrls !== false;
    let out = String(raw == null ? '' : raw);
    if (stripUrls) {
      out = out.replace(/https?:\/\/[^\s"'<>]+/gi, '[url]');
    } else {
      out = out.replace(/(https?:\/\/[^\s"'<>?]+)\?[^\s"'<>]+/gi, '$1?[redacted]');
    }
    out = out
      .replace(/([?&](?:key|api_key|apikey|token|access_token|secret)=)[^&\s"'<>]+/gi, '$1[redacted]')
      .replace(/\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi, 'Bearer [redacted]')
      .replace(/\b(?:sk-or-v1-|sk-proj-|sk-|bmg_|AIza)[A-Za-z0-9._-]{4,}/g, '[redacted-key]');
    return out;
  }

  /**
   * Ordered multi-route failover pool with 5-class resting cooldown and
   * dynamic 5s (when backup exists) vs 12s (when sole/last route) timeout.
   */
  function createCooldownPool(routes, opts) {
    const o = opts || {};
    const ordered = Array.isArray(routes) ? routes.slice() : [];
    const nowFn = typeof o.now === 'function' ? o.now : () => Date.now();
    const fastTimeoutMs = o.fastTimeoutMs != null ? o.fastTimeoutMs : 5000;
    const soloTimeoutMs = o.soloTimeoutMs != null ? o.soloTimeoutMs : 12000;
    const health = new Map();

    function stateOf(route) {
      let st = health.get(route);
      if (!st) {
        st = { cooldownUntilMs: 0, spent: false, consecutiveErrors: 0, lastKind: null };
        health.set(route, st);
      }
      return st;
    }

    function isAvailable(route, nowMs) {
      const t = nowMs != null ? nowMs : nowFn();
      const st = health.get(route);
      if (!st) return true;
      if (st.spent) return false;
      return t >= st.cooldownUntilMs;
    }

    function liveRoutes(nowMs) {
      const t = nowMs != null ? nowMs : nowFn();
      return ordered.filter((r) => isAvailable(r, t));
    }

    function timeoutFor(route, nowMs) {
      const t = nowMs != null ? nowMs : nowFn();
      const hasBackup = ordered.some((r) => r !== route && isAvailable(r, t));
      return hasBackup ? fastTimeoutMs : soloTimeoutMs;
    }

    function recordSuccess(route) {
      const st = stateOf(route);
      st.cooldownUntilMs = 0;
      st.consecutiveErrors = 0;
      st.lastKind = null;
    }

    function recordFailure(route, status, message, retryAfter, nowMs) {
      const t = nowMs != null ? nowMs : nowFn();
      const st = stateOf(route);
      st.consecutiveErrors += 1;
      const classified = classifyUpstreamTrouble(status, message, retryAfter, t, st.consecutiveErrors, o);
      st.cooldownUntilMs = classified.cooldownUntilMs;
      st.spent = classified.spent;
      st.lastKind = classified.kind;
      return classified;
    }

    async function executeWithFailover(fn) {
      const tried = [];
      let lastError = null;
      for (const route of ordered) {
        const t = nowFn();
        if (!isAvailable(route, t)) continue;
        const timeoutMs = timeoutFor(route, t);
        tried.push({ route, timeoutMs });
        try {
          const value = await fn(route, { timeoutMs, attemptIndex: tried.length - 1 });
          recordSuccess(route);
          return { ok: true, route, value, tried };
        } catch (err) {
          lastError = err;
          const status = (err && Number(err.status)) || 0;
          const msg = sanitizeUpstreamError((err && (err.serverMessage || err.message)) || String(err));
          const retryAfter = err && err.retryAfter != null ? err.retryAfter : null;
          recordFailure(route, status, msg, retryAfter, nowFn());
        }
      }
      const err = new Error(
        tried.length === 0
          ? 'all_upstream_routes_resting'
          : 'all_upstream_routes_failed: ' + sanitizeUpstreamError(lastError && lastError.message)
      );
      err.code = tried.length === 0 ? 'all_routes_resting' : 'all_routes_failed';
      err.tried = tried;
      err.cause = lastError;
      throw err;
    }

    function snapshot() {
      const out = {};
      for (const r of ordered) {
        const st = health.get(r);
        out[r] = st
          ? Object.assign({}, st)
          : { cooldownUntilMs: 0, spent: false, consecutiveErrors: 0, lastKind: null };
      }
      return out;
    }

    return {
      isAvailable,
      liveRoutes,
      timeoutFor,
      recordSuccess,
      recordFailure,
      executeWithFailover,
      snapshot,
    };
  }

  /**
   * Graceful reconnect gate for upstream goAway / session rotation notices.
   * Buffers chunks while draining to the next clean sentence boundary (or
   * maxDrainMs deadline), then yields all buffered chunks in order so zero
   * speech/text is lost across session swaps.
   */
  function createGracefulReconnectGate(opts) {
    const o = opts || {};
    const maxDrainMs = o.maxDrainMs != null ? o.maxDrainMs : 1500;
    const nowFn = typeof o.now === 'function' ? o.now : () => Date.now();
    let armedAtMs = null;
    let swapInProgress = false;
    const buffer = [];

    function onGoAway(nowMs) {
      if (armedAtMs == null) armedAtMs = nowMs != null ? nowMs : nowFn();
      return { armed: true, armedAtMs };
    }

    function isArmed() {
      return armedAtMs != null;
    }

    function enqueueChunk(chunk) {
      if (armedAtMs != null || swapInProgress) {
        buffer.push(chunk);
        return true;
      }
      return false;
    }

    function shouldSwapNow(isSentenceBoundary, nowMs) {
      if (armedAtMs == null || swapInProgress) return false;
      if (isSentenceBoundary) return true;
      const t = nowMs != null ? nowMs : nowFn();
      return (t - armedAtMs) >= maxDrainMs;
    }

    function beginSwap() {
      swapInProgress = true;
    }

    function completeSwap() {
      const drained = buffer.slice();
      buffer.length = 0;
      armedAtMs = null;
      swapInProgress = false;
      return drained;
    }

    function bufferedCount() {
      return buffer.length;
    }

    return {
      onGoAway,
      isArmed,
      enqueueChunk,
      shouldSwapNow,
      beginSwap,
      completeSwap,
      bufferedCount,
    };
  }

  return {
    nextPacificMidnightMs,
    parseRetryAfterMs,
    classifyUpstreamTrouble,
    sanitizeUpstreamError,
    createCooldownPool,
    createGracefulReconnectGate,
  };
});
