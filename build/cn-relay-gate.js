// build/cn-relay-gate.js — 免费额度中继的 /spec 探活（构建闸，覆盖 CN 必检与 Global 发布态）。
//
// 2026-11-04（BEL-188）：旧的腾讯云 Web 函数在 11-01 14:30:39 被删除，境内 NXDOMAIN，
// CN 141/142 的译文全失败；而构建侧没有任何东西会发现「地址还在、机器没了」——
// 包照样出、签名照样过、只有用户点翻译时才失败。这一道闸就是让那种包出不了厂：
// 在写任何产物之前请求 `<relayUrl>/spec`，必须 HTTP 200 且返回含非空 models.chat 的 JSON。
//
// 2026-12-26（BEL-192）：不再只看 `-o /dev/null` 的 HTTP 200 —— 未命中路由的反代可能回
// HTTP 200 空体（实测 Caddy 未配路径即回 200 + 0 字节），必须同时解析 JSON 校验 `models.chat`。
//
// 判据故意做成纯注入：`fetchSpec`（或旧版 `getStatus`）可替换，单测才能喂 200 / 空体 /
// 405 / 503 / 网络错误，不必真的连网（test/cn-relay-gate.test.js）。
'use strict';

const { execFileSync } = require('child_process');

const DEFAULT_TIMEOUT_MS = 15000;
const STATUS_SENTINEL = '\n__MT_HTTP_STATUS__:';
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

function specUrl(relayUrl, opts = {}) {
  const base = String(relayUrl || '').replace(/\/+$/, '');
  const label = opts.label || 'CN relay';
  if (!base) throw new Error(`${label} spec gate: relayUrl 为空`);
  let u;
  try { u = new URL(base); } catch (_) { throw new Error(`${label} spec gate: relayUrl 不是合法地址（${base}）`); }
  const host = u.hostname.toLowerCase();
  const httpLocalOk = opts.allowHttpLocalhost === true && u.protocol === 'http:' && LOOPBACK_HOSTS.has(host);
  if (u.protocol !== 'https:' && !httpLocalOk) {
    throw new Error(`${label} spec gate: relayUrl 不是 https（${base}）`);
  }
  return base + '/spec';
}

// 校验 /spec 响应正文：必须是 JSON 对象且带非空 models.chat；若给 expectedModels 则逐槽核对。
function parseSpecBody(body, url, opts = {}) {
  const label = opts.label || 'CN relay';
  const raw = String(body == null ? '' : body).trim();
  if (!raw) {
    throw new Error(`${label} spec gate FAILED: ${url} 返回 HTTP 200 但响应体为空（疑似反代未命中路由）—— 不出包`);
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (_) {
    throw new Error(`${label} spec gate FAILED: ${url} 返回 HTTP 200 但不是合法 JSON（前 80 字：${raw.slice(0, 80)}）—— 不出包`);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`${label} spec gate FAILED: ${url} 返回的 /spec 不是 JSON 对象 —— 不出包`);
  }
  const models = parsed.models;
  if (!models || typeof models !== 'object' || typeof models.chat !== 'string' || !models.chat.trim()) {
    throw new Error(`${label} spec gate FAILED: ${url} 的 /spec 缺少非空 models.chat —— 不出包`);
  }
  const expected = opts.expectedModels;
  if (expected && typeof expected === 'object') {
    for (const [slot, want] of Object.entries(expected)) {
      if (!want) continue;
      const got = String(models[slot] || '').trim();
      if (got !== want) {
        throw new Error(`${label} spec gate FAILED: ${url} 的 /spec models.${slot}="${got}" 与预期 "${want}" 不一致 —— 不出包`);
      }
    }
  }
  return parsed;
}

// 默认探活（带正文）：一次 curl 同时取响应体与状态码。--max-time 保证构建不会无限挂住。
function curlSpec(url, { timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  const seconds = Math.max(1, Math.ceil(timeoutMs / 1000));
  const out = String(execFileSync('curl', [
    '-sS', '--max-time', String(seconds), '-w', `${STATUS_SENTINEL}%{http_code}`, url,
  ], { encoding: 'utf8', timeout: timeoutMs + 2000 }));
  const idx = out.lastIndexOf(STATUS_SENTINEL);
  if (idx < 0) throw new Error('curl output missing HTTP status sentinel');
  return {
    body: out.slice(0, idx),
    status: out.slice(idx + STATUS_SENTINEL.length).trim(),
  };
}

// 兼容导出：只取状态码（保留给既有调用方；默认路径已升级为 curlSpec 同时校验正文）。
function curlStatus(url, { timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  const seconds = Math.max(1, Math.ceil(timeoutMs / 1000));
  return String(execFileSync('curl', [
    '-sS', '--max-time', String(seconds), '-o', '/dev/null', '-w', '%{http_code}', url,
  ], { encoding: 'utf8', timeout: timeoutMs + 2000 })).trim();
}

// 通用中继 /spec 探活闸：HTTP 200 且 JSON 正文含非空 models.chat 才返回；否则 throw。
// 兼容旧单测仅注入 getStatus 的形式（当且仅当显式传入 getStatus 且未传 fetchSpec 时跳过正文解析）。
function assertRelaySpec(relayUrl, opts = {}) {
  const label = opts.label || 'relay';
  const url = specUrl(relayUrl, { label, allowHttpLocalhost: opts.allowHttpLocalhost });
  const log = opts.log || ((m) => console.log(m));

  let status;
  let body = null;
  let hasBody = false;
  try {
    if (typeof opts.fetchSpec === 'function') {
      const res = opts.fetchSpec(url) || {};
      status = String(res.status == null ? '' : res.status).trim();
      body = res.body == null ? '' : String(res.body);
      hasBody = true;
    } else if (typeof opts.getStatus === 'function') {
      status = String(opts.getStatus(url)).trim();
    } else {
      const res = curlSpec(url, opts);
      status = String(res.status || '').trim();
      body = res.body;
      hasBody = true;
    }
  } catch (e) {
    throw new Error(`${label} spec gate FAILED: ${url} 探活失败 —— ${(e && e.message) || e}`);
  }
  if (status !== '200') {
    throw new Error(`${label} spec gate FAILED: ${url} 返回 HTTP ${status || '(空)'}，要求 200 —— 不出包`);
  }
  const spec = hasBody ? parseSpecBody(body, url, { label, expectedModels: opts.expectedModels }) : null;
  log(`${label} spec 200 — ${url}${spec && spec.models && spec.models.chat ? ` (chat=${spec.models.chat})` : ''}`);
  return { url, status: 200, spec };
}

function assertCnRelaySpec(relayUrl, opts = {}) {
  return assertRelaySpec(relayUrl, Object.assign({ label: 'CN relay' }, opts));
}

module.exports = {
  assertCnRelaySpec,
  assertRelaySpec,
  parseSpecBody,
  specUrl,
  curlStatus,
  curlSpec,
  DEFAULT_TIMEOUT_MS,
};
