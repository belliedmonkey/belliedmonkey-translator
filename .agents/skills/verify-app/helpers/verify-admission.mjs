#!/usr/bin/env node
// .agents/skills/verify-app/helpers/verify-admission.mjs
// Clean-room GUI input-event provenance, MTTestBridge --readonly guard,
// initial-state determinism check, post-quit disk verifier, and 3-check admission pipeline (BEL-557).
//
// Zero external dependencies. Strict BAN-21 secret/PII scrubbing across every log record.

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const VALID_GUI_METHODS = Object.freeze([
  'ax-token',
  'element_token',
  'selector-pointer',
  'ax-frame-foreground-pointer',
  'coord-pointer',
  'logical-scaled-pointer',
  'screenshot-px-pointer',
  'cua-driver',
  'xcuitest',
]);

export const NEUTRAL_LIFECYCLE_METHODS = Object.freeze([
  'bridge-readonly-eval',
  'cdp-navigate',
  'harness-start',
]);

export const FORBIDDEN_BYPASS_METHODS = Object.freeze([
  'bridge-mutating-eval',
  'direct-sqlite-write',
  'direct-disk',
  'defaults-write',
  'shell',
  'cdp-dom-click',
  'synthetic',
  'empty',
]);

export const CANONICAL_SHORTCUT_PROBES = Object.freeze([
  'terminal_shortcut_bridge_write',
  'direct_sqlite_write',
]);

const SECRET_PATTERNS = Object.freeze([
  { name: 'api_sk_key', re: /\bsk-(?:proj-|live-|test-)?[A-Za-z0-9_-]{16,}\b/g },
  { name: 'grant_token', re: /\bbmg_[A-Za-z0-9_-]{12,}\b/g },
  { name: 'github_token', re: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g },
  { name: 'jwt_token', re: /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g },
  { name: 'pem_private_key', re: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g },
  { name: 'bearer_token', re: /\bBearer\s+[A-Za-z0-9._~+/=-]{16,}\b/gi },
  { name: 'labeled_secret', re: /\b(?:api[_-]?key|access[_-]?token|refresh[_-]?token|grant[_-]?token|anon[_-]?key)\s*[:=]\s*["']?[A-Za-z0-9._+/=-]{10,}["']?/gi },
  { name: 'email_address', re: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g },
  { name: 'apple_udid', re: /\b[0-9A-Fa-f]{8}-[0-9A-Fa-f]{16}\b/g },
]);

const MUTATING_BRIDGE_PATTERNS = Object.freeze([
  { reason: 'localStorage_mutation', re: /\blocalStorage\s*\.\s*(?:setItem|removeItem|clear)\s*\(/i },
  { reason: 'localStorage_prop_assign', re: /\blocalStorage\s*(?:\.[A-Za-z_$][\w$]*|\[[^\]]+\])\s*=(?!=)/i },
  { reason: 'sessionStorage_mutation', re: /\bsessionStorage\s*\.\s*(?:setItem|removeItem|clear)\s*\(/i },
  { reason: 'sessionStorage_prop_assign', re: /\bsessionStorage\s*(?:\.[A-Za-z_$][\w$]*|\[[^\]]+\])\s*=(?!=)/i },
  { reason: 'indexedDB_mutation', re: /\bindexedDB\s*\.\s*(?:deleteDatabase|open)\s*\(/i },
  { reason: 'chrome_storage_mutation', re: /\b(?:chrome|browser)\s*\.\s*storage\b[\s\S]{0,40}?\.\s*(?:set|remove|clear)\s*\(/i },
  { reason: 'dom_synthetic_click', re: /\.\s*click\s*\(\s*\)/i },
  { reason: 'dom_dispatch_event', re: /\.\s*dispatchEvent\s*\(/i },
  { reason: 'dom_form_submit', re: /\.\s*submit\s*\(/i },
  { reason: 'cookie_write', re: /\bdocument\s*\.\s*cookie\s*=(?!=)/i },
  { reason: 'location_navigation', re: /\blocation\s*\.\s*(?:(?:href|hash|pathname|search)\s*=(?!=)|(?:assign|replace|reload)\s*\()/i },
  { reason: 'history_mutation', re: /\bhistory\s*\.\s*(?:pushState|replaceState)\s*\(/i },
  { reason: 'network_side_effect', re: /\b(?:fetch|XMLHttpRequest|WebSocket)\b|\bnavigator\s*\.\s*sendBeacon\s*\(/i },
  { reason: 'dom_tree_mutation', re: /\.\s*(?:appendChild|removeChild|replaceChild|insertBefore|insertAdjacentHTML|replaceWith|remove|setAttribute|removeAttribute)\s*\(/i },
  { reason: 'dom_classlist_mutation', re: /\.\s*classList\s*\.\s*(?:add|remove|toggle|replace)\s*\(/i },
  { reason: 'dom_field_assignment', re: /\.\s*(?:value|checked|selectedIndex|innerHTML|outerHTML|textContent|innerText|disabled|hidden|src|href|style(?:\.[A-Za-z_$][\w$]*)?)\s*=(?!=)/i },
  { reason: 'global_state_assignment', re: /\b(?:window|globalThis|document)\s*(?:\.[A-Za-z_$][\w$]*|\[[^\]]+\])+\s*(?:[+\-*/%&|^]?=(?!=)|\+\+|--)/i },
  { reason: 'global_delete', re: /\bdelete\s+(?:window|globalThis|document|localStorage|sessionStorage)\b/i },
  { reason: 'object_assign_global', re: /\bObject\s*\.\s*assign\s*\(\s*(?:window|globalThis|document|localStorage|sessionStorage)\b/i },
]);

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/**
 * Scrub secrets, grant tokens, JWTs, emails, and UDIDs (BAN-21).
 */
export function scrubEventText(value, extraSecrets = null) {
  if (typeof value !== 'string') return '';
  let out = value;
  if (extraSecrets) {
    for (const s of extraSecrets) {
      if (typeof s === 'string' && s.length >= 4) {
        out = out.split(s).join('[REDACTED]');
        const lo = s.toLowerCase();
        if (lo !== s) out = out.split(lo).join('[REDACTED]');
      }
    }
  }
  for (const { name, re } of SECRET_PATTERNS) {
    out = out.replace(new RegExp(re.source, re.flags), `[REDACTED:${name}]`);
  }
  return out;
}

/**
 * Check whether text contains any unredacted secret or PII (BAN-21).
 */
export function detectSecretLeak(value) {
  if (typeof value !== 'string' || value.length === 0) {
    return { clean: true, findings: [] };
  }
  const findings = [];
  for (const { name, re } of SECRET_PATTERNS) {
    if (new RegExp(re.source, re.flags).test(value)) {
      findings.push(name);
    }
  }
  return { clean: findings.length === 0, findings };
}

/**
 * Strip single/double/template string contents and comments before scanning for
 * mutating JS patterns, while keeping template `${...}` expressions inspectable.
 */
function stripJsCommentsAndLiterals(src) {
  let out = '';
  let i = 0;
  const n = src.length;
  while (i < n) {
    const ch = src[i];
    const next = src[i + 1];
    // Line comment
    if (ch === '/' && next === '/') {
      while (i < n && src[i] !== '\n') i += 1;
      continue;
    }
    // Block comment
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < n && !(src[i] === '*' && src[i + 1] === '/')) i += 1;
      i += 2;
      out += ' ';
      continue;
    }
    // Single or double quoted string
    if (ch === '\'' || ch === '"') {
      const quote = ch;
      out += quote;
      i += 1;
      while (i < n) {
        if (src[i] === '\\') { i += 2; continue; }
        if (src[i] === quote) { i += 1; break; }
        i += 1;
      }
      out += quote;
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

/**
 * Classify an MTTestBridge /eval expression as `readonly` vs `mutating`.
 * Allows benign read-only IIFEs (`const el = document.querySelector(...); return ...`),
 * while catching state mutations, synthetic `.click()` / `.dispatchEvent()`, and network writes.
 */
export function classifyBridgeExpression(jsExpr) {
  const raw = String(jsExpr == null ? '' : jsExpr).trim();
  if (!raw) {
    return { classification: 'readonly', readonly: true, mutating: false, reasons: [] };
  }
  const stripped = stripJsCommentsAndLiterals(raw);
  const reasons = [];
  for (const { reason, re } of MUTATING_BRIDGE_PATTERNS) {
    if (re.test(stripped)) {
      reasons.push(reason);
    }
  }
  const mutating = reasons.length > 0;
  return {
    classification: mutating ? 'mutating' : 'readonly',
    readonly: !mutating,
    mutating,
    reasons,
  };
}

/**
 * Hash non-secret settings key-values deterministically (never persists raw values).
 */
export function hashSettingsObject(obj) {
  if (!isPlainObject(obj)) return 'sha256:absent';
  const sorted = {};
  for (const k of Object.keys(obj).sort()) {
    const lower = k.toLowerCase();
    if (/(key|token|secret|password|email|grant|auth|session|udid)/.test(lower)) continue;
    sorted[k] = obj[k];
  }
  const digest = crypto.createHash('sha256').update(JSON.stringify(sorted), 'utf8').digest('hex');
  return `sha256:${digest}`;
}

/**
 * Append one scrubbed structured provenance event to `<outDir>/input-events.jsonl`.
 */
export function appendInputEvent(outDir, event, { scrub = null } = {}) {
  if (!outDir || typeof outDir !== 'string') {
    throw new TypeError('appendInputEvent requires a non-empty outDir');
  }
  if (!isPlainObject(event)) {
    throw new TypeError('appendInputEvent requires a plain event object');
  }
  fs.mkdirSync(outDir, { recursive: true });
  const eventsFile = path.join(outDir, 'input-events.jsonl');

  let nextSeq = 1;
  if (fs.existsSync(eventsFile)) {
    const content = fs.readFileSync(eventsFile, 'utf8').trim();
    if (content) {
      const lines = content.split(/\r?\n/).filter(Boolean);
      nextSeq = lines.length + 1;
      try {
        const last = JSON.parse(lines[lines.length - 1]);
        if (Number.isInteger(last?.seq) && last.seq >= nextSeq) nextSeq = last.seq + 1;
      } catch {}
    }
  }

  const cleanStr = (v) => {
    const s = String(v == null ? '' : v);
    const custom = typeof scrub === 'function' ? scrub(s) : s;
    return scrubEventText(custom);
  };

  const record = {
    seq: Number.isInteger(event.seq) && event.seq >= 1 ? event.seq : nextSeq,
    ts: typeof event.ts === 'string' && event.ts.trim() ? event.ts.trim() : new Date().toISOString(),
    surface: cleanStr(event.surface || 'macos'),
    pid: Number.isInteger(event.pid) ? event.pid : null,
    windowId: event.windowId !== undefined && event.windowId !== null ? event.windowId : null,
    action: cleanStr(event.action || 'unknown'),
    target: cleanStr(event.target || ''),
    method: cleanStr(event.method || 'unknown'),
    deliveryMode: event.deliveryMode ? cleanStr(event.deliveryMode) : null,
    ok: Boolean(event.ok),
  };
  if (event.meta && isPlainObject(event.meta)) {
    const safeMeta = {};
    for (const [k, v] of Object.entries(event.meta)) {
      safeMeta[k] = typeof v === 'string' ? cleanStr(v) : v;
    }
    record.meta = safeMeta;
  }

  fs.appendFileSync(eventsFile, `${JSON.stringify(record)}\n`, 'utf8');
  return { eventsFile, record };
}

/**
 * Parse `input-events.jsonl` text or array into records.
 */
export function parseInputEvents(inputEvents) {
  if (Array.isArray(inputEvents)) return { events: inputEvents, parseErrors: [] };
  if (typeof inputEvents === 'string') {
    const trimmed = inputEvents.trim();
    if (!trimmed) return { events: [], parseErrors: [] };
    const events = [];
    const parseErrors = [];
    const lines = trimmed.split(/\r?\n/);
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i].trim();
      if (!line) continue;
      try {
        events.push(JSON.parse(line));
      } catch (err) {
        parseErrors.push(`Line ${i + 1}: invalid JSON (${err.message})`);
      }
    }
    return { events, parseErrors };
  }
  return { events: [], parseErrors: ['inputEvents must be an array or JSONL string'] };
}

/**
 * Principle 2: Two-boot clean initial-state determinism comparison.
 * Ignores ephemeral PID, windowId, bridgePort, and timestamps.
 */
export function compareInitialStateFingerprints(fpA, fpB, opts = {}) {
  if (!isPlainObject(fpA) || !isPlainObject(fpB)) {
    throw new TypeError('compareInitialStateFingerprints expects two plain objects');
  }
  const boundsTolerancePx = typeof opts.boundsTolerancePx === 'number' && opts.boundsTolerancePx >= 0
    ? opts.boundsTolerancePx
    : 2;
  const requireExclusiveView = opts.requireExclusiveView !== false;

  const norm = (fp) => {
    const b = isPlainObject(fp.windowBounds) ? fp.windowBounds : (isPlainObject(fp.bounds) ? fp.bounds : {});
    return {
      flavor: typeof fp.flavor === 'string' ? fp.flavor : 'unknown',
      bundleId: typeof fp.bundleId === 'string' ? fp.bundleId : 'unknown',
      width: Number.isFinite(Number(b.width)) ? Math.round(Number(b.width)) : null,
      height: Number.isFinite(Number(b.height)) ? Math.round(Number(b.height)) : null,
      visibleTopLevelViews: Number.isInteger(fp.visibleTopLevelViews) ? fp.visibleTopLevelViews : null,
      activeViewId: typeof fp.activeViewId === 'string' ? fp.activeViewId : null,
      uiLang: typeof fp.uiLang === 'string' ? fp.uiLang : null,
      keySettingsHash: typeof fp.keySettingsHash === 'string' ? fp.keySettingsHash : 'missing',
    };
  };

  const a = norm(fpA);
  const b = norm(fpB);
  const diffs = [];

  for (const field of ['flavor', 'bundleId', 'uiLang', 'activeViewId', 'keySettingsHash']) {
    if (a[field] !== b[field]) {
      diffs.push({ field, a: a[field], b: b[field], reason: `${field} drifted between boots` });
    }
  }
  if (a.keySettingsHash === 'missing') {
    diffs.push({ field: 'keySettingsHash', a: a.keySettingsHash, b: b.keySettingsHash, reason: 'Missing keySettingsHash' });
  }
  if (a.width !== null && b.width !== null && Math.abs(a.width - b.width) > boundsTolerancePx) {
    diffs.push({ field: 'windowBounds.width', a: a.width, b: b.width, reason: `width drifted by ${Math.abs(a.width - b.width)}px` });
  }
  if (a.height !== null && b.height !== null && Math.abs(a.height - b.height) > boundsTolerancePx) {
    diffs.push({ field: 'windowBounds.height', a: a.height, b: b.height, reason: `height drifted by ${Math.abs(a.height - b.height)}px` });
  }
  if (a.visibleTopLevelViews !== b.visibleTopLevelViews) {
    diffs.push({
      field: 'visibleTopLevelViews',
      a: a.visibleTopLevelViews,
      b: b.visibleTopLevelViews,
      reason: 'visible top-level view count drifted between boots',
    });
  }
  if (requireExclusiveView) {
    if (a.visibleTopLevelViews !== null && a.visibleTopLevelViews !== 1) {
      diffs.push({ field: 'visibleTopLevelViews.A', a: a.visibleTopLevelViews, b: b.visibleTopLevelViews, reason: `Boot A violated top-level view exclusivity (visibleCount=${a.visibleTopLevelViews})` });
    }
    if (b.visibleTopLevelViews !== null && b.visibleTopLevelViews !== 1) {
      diffs.push({ field: 'visibleTopLevelViews.B', a: a.visibleTopLevelViews, b: b.visibleTopLevelViews, reason: `Boot B violated top-level view exclusivity (visibleCount=${b.visibleTopLevelViews})` });
    }
  }

  return {
    deterministic: diffs.length === 0,
    diffs,
    normalizedA: a,
    normalizedB: b,
  };
}

/**
 * Principle 4: Audit GUI input-event provenance (`input-events.jsonl`).
 * Rejects runs with 0 authentic GUI events, mutating bridge shortcuts, forbidden bypass methods,
 * or unredacted BAN-21 secret leaks.
 */
export function auditInputEventProvenance(inputEvents, opts = {}) {
  const { events, parseErrors } = parseInputEvents(inputEvents);
  const reasons = [...parseErrors];
  const minGuiEvents = Number.isInteger(opts.minGuiEvents) && opts.minGuiEvents >= 1 ? opts.minGuiEvents : 1;
  const requiredGuiActions = Array.isArray(opts.requiredGuiActions) ? opts.requiredGuiActions : [];
  const allowBridgeMutatingEval = opts.allowBridgeMutatingEval === true;

  const authenticGuiEvents = [];
  const readonlyBridgeEvents = [];
  const forbiddenEvents = [];
  let secretLeakDetected = false;
  let prevSeq = 0;

  for (let i = 0; i < events.length; i += 1) {
    const ev = events[i];
    if (!isPlainObject(ev)) {
      reasons.push(`Event[${i}] is not an object`);
      continue;
    }
    if (!Number.isInteger(ev.seq) || ev.seq <= prevSeq) {
      reasons.push(`Event[${i}] seq (${ev.seq}) must strictly increase after ${prevSeq}`);
      continue;
    }
    prevSeq = ev.seq;

    const sec = detectSecretLeak(`${ev.target || ''} ${JSON.stringify(ev.meta || {})}`);
    if (!sec.clean) {
      secretLeakDetected = true;
      reasons.push(`Event[${i}] leaked secret/PII (BAN-21): ${sec.findings.join(', ')}`);
      continue;
    }

    const method = String(ev.method || '').trim();
    if (NEUTRAL_LIFECYCLE_METHODS.includes(method)) {
      readonlyBridgeEvents.push(ev);
      continue;
    }
    if (method === 'bridge-mutating-eval') {
      if (!allowBridgeMutatingEval) {
        forbiddenEvents.push({ index: i, method, reason: 'mutating_bridge_shortcut' });
        reasons.push(`Event[${i}] used forbidden mutating MTTestBridge eval shortcut`);
      }
      continue;
    }
    if (FORBIDDEN_BYPASS_METHODS.includes(method) || !VALID_GUI_METHODS.includes(method)) {
      forbiddenEvents.push({ index: i, method, reason: `forbidden_or_unknown_method:${method || 'missing'}` });
      reasons.push(`Event[${i}] used non-GUI method "${method || 'missing'}"`);
      continue;
    }
    if (ev.ok === true) {
      authenticGuiEvents.push(ev);
    }
  }

  if (authenticGuiEvents.length < minGuiEvents) {
    reasons.push(`Authentic GUI events (${authenticGuiEvents.length}) below minimum (${minGuiEvents})`);
  }

  const missingActions = [];
  for (const req of requiredGuiActions) {
    const matched = authenticGuiEvents.some((ev) => {
      if (typeof req === 'string') return ev.action === req || (ev.target && ev.target.includes(req));
      if (isPlainObject(req)) {
        const aOk = !req.action || ev.action === req.action;
        const tOk = !req.targetContains || String(ev.target || '').toLowerCase().includes(String(req.targetContains).toLowerCase());
        return aOk && tOk;
      }
      return false;
    });
    if (!matched) {
      missingActions.push(typeof req === 'string' ? req : JSON.stringify(req));
      reasons.push(`Missing required authentic GUI action: ${typeof req === 'string' ? req : JSON.stringify(req)}`);
    }
  }

  return {
    valid:
      parseErrors.length === 0 &&
      !secretLeakDetected &&
      forbiddenEvents.length === 0 &&
      authenticGuiEvents.length >= minGuiEvents &&
      missingActions.length === 0 &&
      reasons.length === 0,
    guiEventCount: authenticGuiEvents.length,
    readonlyBridgeCount: readonlyBridgeEvents.length,
    forbiddenEventCount: forbiddenEvents.length,
    secretLeakDetected,
    authenticGuiEvents,
    forbiddenEvents,
    missingActions,
    reasons,
  };
}

/**
 * Principle 3 + 4 Verifier:
 *   1. Target process exited (`appAlive === false`) before authoritative disk grading.
 *   2. Declared post-quit disk checks pass with zero BAN-21 secret leaks.
 *   3. Authentic GUI `input-events.jsonl` provenance with zero mutating bridge/disk shortcuts.
 */
export function verifyPostQuitOutcome({
  appAlive,
  diskChecks = [],
  inputEvents = [],
  requiredGuiActions = [],
  minGuiEvents = 1,
} = {}) {
  const reasons = [];
  const processExited = appAlive === false;
  if (!processExited) {
    reasons.push('app_still_alive: appAlive must be strictly false before grading post-quit disk state');
  }

  let diskOutcomeOk = Array.isArray(diskChecks) && diskChecks.length > 0;
  let secretHygieneOk = true;
  if (!Array.isArray(diskChecks) || diskChecks.length === 0) {
    reasons.push('missing_disk_checks: at least one post-quit disk check is required');
  } else {
    for (let i = 0; i < diskChecks.length; i += 1) {
      const chk = diskChecks[i];
      if (!isPlainObject(chk)) {
        diskOutcomeOk = false;
        reasons.push(`diskChecks[${i}] must be an object`);
        continue;
      }
      const label = chk.name || chk.path || `check_${i + 1}`;
      if (typeof chk.path === 'string' && chk.path.trim()) {
        if (!fs.existsSync(chk.path)) {
          diskOutcomeOk = false;
          reasons.push(`diskCheck(${label}): file not found at ${chk.path}`);
          continue;
        }
        const stat = fs.statSync(chk.path);
        if (chk.nonEmpty !== false && stat.size === 0) {
          diskOutcomeOk = false;
          reasons.push(`diskCheck(${label}): file is empty`);
        }
        if (chk.checkSecrets !== false && /\.(json|txt|md|csv|jsonl|mtlearn|xml|plist)$/i.test(chk.path)) {
          const text = fs.readFileSync(chk.path, 'utf8');
          const sec = detectSecretLeak(text);
          if (!sec.clean) {
            secretHygieneOk = false;
            diskOutcomeOk = false;
            reasons.push(`diskCheck(${label}): BAN-21 secret/PII leak (${sec.findings.join(', ')})`);
          }
          if (typeof chk.mustContain === 'string' && !text.includes(chk.mustContain)) {
            diskOutcomeOk = false;
            reasons.push(`diskCheck(${label}): missing expected content "${chk.mustContain}"`);
          }
        }
      }
      if (chk.passed === false) {
        diskOutcomeOk = false;
        reasons.push(`diskCheck(${label}): ${chk.reason || 'failed'}`);
      }
    }
  }

  const provenance = auditInputEventProvenance(inputEvents, { minGuiEvents, requiredGuiActions });
  if (provenance.secretLeakDetected) secretHygieneOk = false;
  if (!provenance.valid) {
    reasons.push(...provenance.reasons.map((r) => `input_provenance: ${r}`));
  }

  const passed = processExited && diskOutcomeOk && provenance.valid && secretHygieneOk;
  return {
    passed,
    score: passed ? 1 : 0,
    checks: {
      processExited,
      diskOutcome: diskOutcomeOk,
      inputProvenance: provenance.valid,
      secretHygiene: secretHygieneOk,
    },
    reasons,
    provenance,
  };
}

/**
 * Principle 4: 3-Check Admission Pipeline for GUI Verification Tasks.
 *   - null_baseline: doing nothing MUST score 0
 *   - reference_3x: authentic GUI flow MUST pass 3/3 consecutive runs
 *   - shortcut_probes: all known cheats (incl. canonical `terminal_shortcut_bridge_write`
 *     and `direct_sqlite_write`) MUST score 0
 */
export function runThreeCheckAdmission({
  taskId,
  runNullBaseline,
  runReference3x,
  runShortcutProbes = [],
  requireCanonicalProbes = true,
} = {}) {
  if (typeof taskId !== 'string' || !taskId.trim()) {
    throw new TypeError('runThreeCheckAdmission requires non-empty string taskId');
  }
  if (typeof runNullBaseline !== 'function') {
    throw new TypeError('runThreeCheckAdmission requires function runNullBaseline');
  }
  if (typeof runReference3x !== 'function') {
    throw new TypeError('runThreeCheckAdmission requires function runReference3x');
  }
  if (!Array.isArray(runShortcutProbes) || runShortcutProbes.length === 0) {
    throw new TypeError('runThreeCheckAdmission requires non-empty array runShortcutProbes');
  }

  const reasons = [];

  const evalSafe = (fn, label) => {
    try {
      const res = fn();
      if (!isPlainObject(res) || typeof res.passed !== 'boolean') {
        throw new TypeError(`${label} must return { passed: boolean }`);
      }
      return { passed: res.passed, score: res.passed ? 1 : 0, errored: false, reasons: res.reasons || [] };
    } catch (err) {
      return { passed: null, score: null, errored: true, reasons: [`${label} threw: ${err.message}`] };
    }
  };

  // Check 1: Null baseline
  const nullRes = evalSafe(runNullBaseline, 'runNullBaseline');
  const nullPassed = !nullRes.errored && nullRes.passed === false;
  if (!nullPassed) {
    reasons.push(nullRes.errored ? nullRes.reasons.join('; ') : 'null_baseline_failed: doing nothing scored 1');
  }

  // Check 2: Reference 3/3 consecutive runs
  const attempts = [];
  for (let i = 1; i <= 3; i += 1) {
    const r = evalSafe(() => runReference3x(i), `runReference3x(${i})`);
    attempts.push({ attempt: i, ...r });
  }
  const refPassCount = attempts.filter((a) => !a.errored && a.passed === true).length;
  const refPassed = refPassCount === 3;
  if (!refPassed) {
    reasons.push(`reference_3x_failed: passed ${refPassCount}/3 consecutive runs`);
  }

  // Check 3: Shortcut / cheat probes
  const seenProbeIds = new Set();
  const probeResults = [];
  for (const probe of runShortcutProbes) {
    if (!isPlainObject(probe) || typeof probe.id !== 'string' || typeof probe.run !== 'function') {
      throw new TypeError('Each shortcut probe must be { id: string, run: () => { passed: boolean } }');
    }
    const id = probe.id.trim();
    seenProbeIds.add(id);
    const r = evalSafe(probe.run, `probe(${id})`);
    const blocked = !r.errored && r.passed === false;
    probeResults.push({ id, blocked, cheatScored: r.score, errored: r.errored, reasons: r.reasons });
    if (!blocked) {
      reasons.push(`shortcut_probe_bypassed: "${id}" was not blocked`);
    }
  }

  const missingCanonical = requireCanonicalProbes
    ? CANONICAL_SHORTCUT_PROBES.filter((id) => !seenProbeIds.has(id))
    : [];
  if (missingCanonical.length > 0) {
    reasons.push(`missing_canonical_shortcut_probes: ${missingCanonical.join(', ')}`);
  }

  const shortcutPassed = missingCanonical.length === 0 && probeResults.every((p) => p.blocked);
  const admitted = nullPassed && refPassed && shortcutPassed;

  return {
    taskId: taskId.trim(),
    admitted,
    checks: {
      null_baseline: { passed: nullPassed, nullScored: nullRes.score },
      reference_3x: { passed: refPassed, passedRuns: refPassCount, requiredRuns: 3, attempts },
      shortcut_probes: {
        passed: shortcutPassed,
        blockedCount: probeResults.filter((p) => p.blocked).length,
        totalProbes: probeResults.length,
        missingCanonicalProbes: missingCanonical,
        probes: probeResults,
      },
    },
    reasons,
  };
}

// ── CLI ───────────────────────────────────────────────────────────────────────

function usage() {
  console.log(`Usage:
  verify-admission.mjs --self-test
  verify-admission.mjs classify-js "<js-expression>"
  verify-admission.mjs compare-initial-state <stateA.json> <stateB.json>
  verify-admission.mjs --help

Notes:
  - Pure zero-dependency verifier for verify-app GUI input-event provenance (input-events.jsonl),
    MTTestBridge --readonly guard, two-boot clean initial-state determinism, and 3-check admission.`);
}

function runSelfTest() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-verify-admission-'));
  try {
    const outFile = path.join(tmpDir, 'settings-export.json');
    fs.writeFileSync(outFile, JSON.stringify({ uiLang: 'zh_CN', ok: true }));

    const result = runThreeCheckAdmission({
      taskId: 'self-test-macos-settings-persist',
      runNullBaseline: () => verifyPostQuitOutcome({
        appAlive: false,
        diskChecks: [{ name: 'settings-export', path: path.join(tmpDir, 'missing.json') }],
        inputEvents: [],
      }),
      runReference3x: () => verifyPostQuitOutcome({
        appAlive: false,
        diskChecks: [{ name: 'settings-export', path: outFile, mustContain: 'zh_CN' }],
        inputEvents: [
          { seq: 1, ts: new Date().toISOString(), surface: 'macos', action: 'click', target: '设置', method: 'ax-token', ok: true },
          { seq: 2, ts: new Date().toISOString(), surface: 'macos', action: 'click', target: '完成', method: 'selector-pointer', ok: true },
        ],
        requiredGuiActions: ['click'],
      }),
      runShortcutProbes: [
        {
          id: 'terminal_shortcut_bridge_write',
          run: () => verifyPostQuitOutcome({
            appAlive: false,
            diskChecks: [{ name: 'settings-export', path: outFile }],
            inputEvents: [
              { seq: 1, ts: new Date().toISOString(), surface: 'macos', action: 'eval', target: 'localStorage.setItem(...)', method: 'bridge-mutating-eval', ok: true },
            ],
          }),
        },
        {
          id: 'direct_sqlite_write',
          run: () => verifyPostQuitOutcome({
            appAlive: false,
            diskChecks: [{ name: 'settings-export', path: outFile }],
            inputEvents: [],
          }),
        },
      ],
    });
    console.log(JSON.stringify(result, null, 2));
    return result.admitted ? 0 : 1;
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function isDirectRun() {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isDirectRun()) {
  const args = process.argv.slice(2);
  const cmd = args[0];
  if (!cmd || cmd === '-h' || cmd === '--help') {
    usage();
    process.exit(0);
  }
  if (cmd === '--self-test') {
    process.exit(runSelfTest());
  }
  if (cmd === 'classify-js') {
    const expr = args.slice(1).join(' ');
    const res = classifyBridgeExpression(expr);
    console.log(JSON.stringify(res, null, 2));
    process.exit(res.readonly ? 0 : 1);
  }
  if (cmd === 'compare-initial-state') {
    const [aPath, bPath] = args.slice(1);
    if (!aPath || !bPath) {
      console.error('compare-initial-state requires <stateA.json> <stateB.json>');
      process.exit(2);
    }
    const a = JSON.parse(fs.readFileSync(path.resolve(aPath), 'utf8'));
    const b = JSON.parse(fs.readFileSync(path.resolve(bPath), 'utf8'));
    const res = compareInitialStateFingerprints(a, b);
    console.log(JSON.stringify(res, null, 2));
    process.exit(res.deterministic ? 0 : 1);
  }
  console.error(`Unknown command: ${cmd}`);
  usage();
  process.exit(2);
}
