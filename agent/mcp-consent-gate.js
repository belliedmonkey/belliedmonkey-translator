// agent/mcp-consent-gate.js — BEL-573:
// Pure zero-trust domain contract for N25 local MCP:
//   1) Read-only `listen(after)` monotonic incremental cursor buffer (<= 200 rows, RAM-only)
//   2) Zero-video single-frame `look` consent gate (25s prompt timeout, 2s cooldown,
//      30/10m sliding window, allowOnce / allowForSession + instant revoke & session wipe,
//      silenced hard block, and strict <= 600 KB + FF D8 FF JPEG magic validation).
//
// Zero external dependencies; brand-free and safe across all flavors.
'use strict';

const DEFAULT_MAX_BUFFER_ENTRIES = 200;
const DEFAULT_PROMPT_TIMEOUT_MS = 25000;
const DEFAULT_COOLDOWN_MS = 2000;
const DEFAULT_MAX_WINDOW_CALLS = 30;
const DEFAULT_WINDOW_MS = 10 * 60 * 1000;
const DEFAULT_MAX_FRAME_BYTES = 600 * 1024; // 614,400 bytes

/**
 * Volatile in-RAM read-only transcript cursor buffer for local MCP `listen(after)`.
 */
function createListenCursorBuffer(opts) {
  const o = opts || {};
  const maxEntries = Number.isInteger(o.maxEntries) && o.maxEntries > 0
    ? Math.min(o.maxEntries, DEFAULT_MAX_BUFFER_ENTRIES)
    : DEFAULT_MAX_BUFFER_ENTRIES;

  let seq = 0;
  let droppedBeforeSeq = 0;
  const rows = [];

  function append(entry) {
    if (!entry || typeof entry !== 'object') return null;
    const text = String(entry.text == null ? '' : entry.text).trim();
    if (!text) return null;
    seq += 1;
    const item = Object.freeze({
      seq,
      speaker: String(entry.speaker || 'unknown'),
      text,
      tr: entry.tr != null ? String(entry.tr) : '',
      lang: entry.lang != null ? String(entry.lang) : '',
      ts: Number.isFinite(entry.ts) ? entry.ts : Date.now(),
    });
    rows.push(item);
    while (rows.length > maxEntries) {
      const evicted = rows.shift();
      if (evicted && evicted.seq > droppedBeforeSeq) droppedBeforeSeq = evicted.seq;
    }
    return item;
  }

  function listen(params) {
    const p = params && typeof params === 'object' ? params : {};
    const after = Number.isInteger(p.after) && p.after >= 0 ? p.after : 0;
    const limit = Number.isInteger(p.limit) && p.limit > 0 ? Math.min(p.limit, maxEntries) : 50;
    const matched = [];
    for (let i = 0; i < rows.length; i++) {
      if (rows[i].seq > after) {
        matched.push(rows[i]);
        if (matched.length >= limit) break;
      }
    }
    const nextCursor = matched.length ? matched[matched.length - 1].seq : Math.max(after, seq);
    return {
      entries: matched,
      nextCursor,
      droppedBeforeSeq,
      totalBuffered: rows.length,
    };
  }

  function resetSession() {
    rows.length = 0;
    droppedBeforeSeq = seq;
  }

  function size() {
    return rows.length;
  }

  return { append, listen, resetSession, size, maxEntries };
}

/**
 * Strict JPEG single-frame validator: requires binary payload, magic header FF D8 FF,
 * and byte length <= maxBytes (default 600 KB). Rejects video streams and other formats.
 */
function validateSingleFrameJpeg(payload, opts) {
  const maxBytes = (opts && Number.isInteger(opts.maxBytes) && opts.maxBytes > 0)
    ? opts.maxBytes
    : DEFAULT_MAX_FRAME_BYTES;

  if (!payload || !(payload instanceof Uint8Array || Buffer.isBuffer(payload))) {
    return { ok: false, code: 'invalid_frame_type' };
  }
  const bytes = payload instanceof Uint8Array ? payload : new Uint8Array(payload);
  if (bytes.byteLength < 3) {
    return { ok: false, code: 'invalid_frame_magic' };
  }
  if (bytes.byteLength > maxBytes) {
    return { ok: false, code: 'frame_too_large', byteLength: bytes.byteLength, maxBytes };
  }
  if (bytes[0] !== 0xFF || bytes[1] !== 0xD8 || bytes[2] !== 0xFF) {
    return { ok: false, code: 'invalid_frame_magic' };
  }
  return { ok: true, byteLength: bytes.byteLength, mime: 'image/jpeg' };
}

/**
 * Strip forged consent fields from untrusted MCP tool arguments.
 */
function sanitizeLookArgs(args) {
  const clean = args && typeof args === 'object' ? Object.assign({}, args) : {};
  delete clean.confirmed;
  delete clean.allow;
  delete clean.grant;
  delete clean.allowOnce;
  delete clean.allowForSession;
  delete clean.bypassConsent;
  return clean;
}

/**
 * Zero-trust single-frame consent & rate-limit gate for local MCP `look`.
 */
function createLookConsentGate(opts) {
  const o = opts || {};
  const promptTimeoutMs = o.promptTimeoutMs != null ? o.promptTimeoutMs : DEFAULT_PROMPT_TIMEOUT_MS;
  const cooldownMs = o.cooldownMs != null ? o.cooldownMs : DEFAULT_COOLDOWN_MS;
  const maxWindowCalls = o.maxWindowCalls != null ? o.maxWindowCalls : DEFAULT_MAX_WINDOW_CALLS;
  const windowMs = o.windowMs != null ? o.windowMs : DEFAULT_WINDOW_MS;
  const maxFrameBytes = o.maxFrameBytes != null ? o.maxFrameBytes : DEFAULT_MAX_FRAME_BYTES;
  const nowFn = typeof o.now === 'function' ? o.now : () => Date.now();

  let silenced = false;
  let sessionGrantedForCaller = null; // RAM-only; wiped on revoke() or endSession()
  let lastCaptureAtMs = null;
  const windowTimestamps = [];

  function pruneWindow(nowMs) {
    while (windowTimestamps.length > 0 && (nowMs - windowTimestamps[0]) >= windowMs) {
      windowTimestamps.shift();
    }
  }

  function setSilenced(flag) {
    silenced = Boolean(flag);
  }

  function isSilenced() {
    return silenced;
  }

  function revoke() {
    sessionGrantedForCaller = null;
  }

  function endSession() {
    sessionGrantedForCaller = null;
    lastCaptureAtMs = null;
    windowTimestamps.length = 0;
  }

  function hasSessionConsent(callerId) {
    return sessionGrantedForCaller !== null && sessionGrantedForCaller === String(callerId || 'anonymous');
  }

  async function requestLook(req) {
    const r = req || {};
    const callerKey = String(r.callerId || 'anonymous');
    const safeArgs = sanitizeLookArgs(r.args);
    const t0 = nowFn();

    // 1. Silenced / privacy mode blocks BEFORE prompting or touching screen/camera.
    if (silenced) {
      return { ok: false, code: 'silenced_blocked', args: safeArgs };
    }

    // 2. Minimum 2s cooldown between captures.
    if (lastCaptureAtMs !== null && (t0 - lastCaptureAtMs) < cooldownMs) {
      return {
        ok: false,
        code: 'rate_limited_cooldown',
        retryAfterMs: cooldownMs - (t0 - lastCaptureAtMs),
      };
    }

    // 3. Sliding window cap (30 frames / 10 minutes).
    pruneWindow(t0);
    if (windowTimestamps.length >= maxWindowCalls) {
      return {
        ok: false,
        code: 'rate_limited_window',
        retryAfterMs: Math.max(1, windowMs - (t0 - windowTimestamps[0])),
      };
    }

    // 4. Explicit consent (allowOnce or RAM-only allowForSession) bounded by 25s timeout.
    let consentMode = null;
    if (hasSessionConsent(callerKey)) {
      consentMode = 'allowForSession';
    } else {
      if (typeof r.promptUser !== 'function') {
        return { ok: false, code: 'user_denied' };
      }
      let timer = null;
      let decision;
      try {
        decision = await Promise.race([
          Promise.resolve().then(() => r.promptUser({ callerId: callerKey, args: safeArgs })),
          new Promise((resolve) => {
            timer = setTimeout(() => resolve({ timedOut: true }), promptTimeoutMs);
          }),
        ]);
      } catch (_) {
        return { ok: false, code: 'user_denied' };
      } finally {
        if (timer) clearTimeout(timer);
      }

      if (decision && decision.timedOut) {
        return { ok: false, code: 'prompt_timeout' };
      }
      if (!decision || (decision !== 'allowOnce' && decision !== 'allowForSession'
        && decision.decision !== 'allowOnce' && decision.decision !== 'allowForSession')) {
        return { ok: false, code: 'user_denied' };
      }
      consentMode = typeof decision === 'string' ? decision : decision.decision;
      if (consentMode === 'allowForSession') {
        sessionGrantedForCaller = callerKey;
      }
    }

    // Re-check silenced in case user toggled privacy mode while prompt was open.
    if (silenced) {
      return { ok: false, code: 'silenced_blocked' };
    }

    // 5. Capture single frame and validate JPEG magic + 600 KB ceiling.
    if (typeof r.captureFrame !== 'function') {
      return { ok: false, code: 'capture_unavailable' };
    }
    let frame;
    try {
      frame = await r.captureFrame();
    } catch (_) {
      return { ok: false, code: 'capture_failed' };
    }

    const check = validateSingleFrameJpeg(frame, { maxBytes: maxFrameBytes });
    if (!check.ok) {
      return check;
    }

    const tDone = nowFn();
    lastCaptureAtMs = tDone;
    pruneWindow(tDone);
    windowTimestamps.push(tDone);

    return {
      ok: true,
      code: 'ok',
      consentMode,
      mime: check.mime,
      byteLength: check.byteLength,
      frame,
    };
  }

  return {
    setSilenced,
    isSilenced,
    revoke,
    endSession,
    hasSessionConsent,
    requestLook,
  };
}

module.exports = {
  DEFAULT_MAX_BUFFER_ENTRIES,
  DEFAULT_PROMPT_TIMEOUT_MS,
  DEFAULT_COOLDOWN_MS,
  DEFAULT_MAX_WINDOW_CALLS,
  DEFAULT_WINDOW_MS,
  DEFAULT_MAX_FRAME_BYTES,
  createListenCursorBuffer,
  validateSingleFrameJpeg,
  sanitizeLookArgs,
  createLookConsentGate,
};
