'use strict';
// eval/bench/lib/byok.js — Shared in-memory BYOK key loader, free-credit guard & HTTP helper for BM-Bench Phase 2.
// Never prints, logs, or persists any API key, token, or secret.
// Never writes to the main repository checkout; only reads `.local/keys.md` in-memory.

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..', '..');

function resolveMainRepoRoot(rootDir = ROOT) {
  const localKeys = path.join(rootDir, '.local', 'keys.md');
  if (fs.existsSync(localKeys)) return rootDir;
  for (const sub of ['.local', '.agents']) {
    const marker = `${path.sep}${sub}${path.sep}worktrees${path.sep}`;
    const idx = rootDir.indexOf(marker);
    if (idx > 0) {
      const mainRoot = rootDir.slice(0, idx);
      if (fs.existsSync(path.join(mainRoot, '.local', 'keys.md'))) return mainRoot;
    }
  }
  return rootDir;
}

function loadKeysFromDisk(rootDir = ROOT) {
  const mainRoot = resolveMainRepoRoot(rootDir);
  const keysPath = path.join(mainRoot, '.local', 'keys.md');
  if (!fs.existsSync(keysPath)) throw new Error('missing local key file');
  const out = {};
  for (const ln of fs.readFileSync(keysPath, 'utf8').split(/\r?\n/)) {
    const m = ln.trim().replace(/^export\s+/, '').match(/^([A-Za-z_][A-Za-z0-9_.-]{1,80})\s*[=:]\s*(.*)$/);
    if (!m) continue;
    let v = m[2].trim();
    if ((v.startsWith("'") && v.endsWith("'")) || (v.startsWith('"') && v.endsWith('"'))) {
      v = v.slice(1, -1);
    }
    if (v) out[m[1]] = v;
  }
  return out;
}

function assertNotFreeCredit(apiKey, url = '', provider = '') {
  const key = String(apiKey || '').trim();
  const u = String(url || '').trim();
  const p = String(provider || '').trim().toLowerCase();
  if (/^bmg_/i.test(key) || /bt-relay/i.test(u) || p === 'grant' || p === 'grant_speech' || p === 'grant_stt') {
    throw new Error('FREE_CREDIT_FORBIDDEN: BM-Bench must never use grant/bmg_ credentials ($0.00 free credit rule)');
  }
}

async function postJsonWithRetry(url, headers, body, { timeoutMs = 45000, maxRetries = 3 } = {}) {
  let lastErr = null;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const t0 = Date.now();
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: ctrl.signal,
      });
      const text = await res.text();
      const latencyMs = Date.now() - t0;
      clearTimeout(timer);
      if (res.ok) {
        let json = null;
        try { json = JSON.parse(text); } catch (_) {
          throw new Error(`HTTP 200 invalid JSON: ${text.slice(0, 120)}`);
        }
        return { ok: true, status: res.status, latencyMs, json };
      }
      const retryable = res.status === 429 || res.status >= 500;
      const errMsg = `HTTP ${res.status}: ${text.slice(0, 260)}`;
      if (!retryable || attempt === maxRetries) {
        return { ok: false, status: res.status, latencyMs, error: errMsg };
      }
      lastErr = errMsg;
      const delay = Math.min(8000, 1000 * Math.pow(2, attempt)) + Math.floor(Math.random() * 400);
      await new Promise((r) => setTimeout(r, delay));
    } catch (e) {
      clearTimeout(timer);
      const latencyMs = Date.now() - t0;
      const msg = e && e.name === 'AbortError' ? `timeout after ${timeoutMs}ms` : String((e && e.message) || e);
      if (attempt === maxRetries) {
        return { ok: false, status: 0, latencyMs, error: msg };
      }
      lastErr = msg;
      const delay = Math.min(6000, 800 * Math.pow(2, attempt));
      await new Promise((r) => setTimeout(r, delay));
    }
  }
  return { ok: false, status: 0, latencyMs: 0, error: lastErr || 'unknown error' };
}

async function runPool(tasks, concurrency, worker) {
  let idx = 0;
  const results = new Array(tasks.length);
  const runners = Array.from({ length: Math.min(concurrency, tasks.length) }, async () => {
    while (true) {
      const i = idx++;
      if (i >= tasks.length) break;
      results[i] = await worker(tasks[i], i);
    }
  });
  await Promise.all(runners);
  return results;
}

function percentile(sortedNums, p) {
  if (!sortedNums || !sortedNums.length) return null;
  const idx = Math.min(sortedNums.length - 1, Math.floor((sortedNums.length - 1) * p));
  return Math.round(sortedNums[idx]);
}

module.exports = {
  ROOT,
  resolveMainRepoRoot,
  loadKeysFromDisk,
  assertNotFreeCredit,
  postJsonWithRetry,
  runPool,
  percentile,
};
