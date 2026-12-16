#!/usr/bin/env node
// .claude/skills/verify-app/helpers/auth-helper.mjs
// Automated email login helper across Chrome Extension, macOS App, and Physical iPhone.
//
// Two strategies:
//   1. ui-otp / ui-password — drives the real sign-in UI (cua-driver on Chrome/macOS,
//      XCUITest testDrive on iPhone), fetches the live OTP via the connected Gmail
//      plugin CLI (`gmail readonly read`) with automatic fallback to macOS Mail.app AX
//      tree via `cua-driver` (`--otp-source auto|gmail|mail-app`, never AppleScript
//      Automation TCC), completes verification, and caches the rotated refresh token
//      into gitignored `.local/keys.md` (`verify_refresh_token[_cn]`).
//   2. token-seed — exchanges the cached test-account refresh token (saving the rotated
//      refresh token immediately) and injects `learnAuth` + `learnUserId` directly into
//      storage for fast, zero-OTP runs on non-auth feature suites.
//
// Hard safety invariants:
//   - Primary-account guard: refuses non-plus-alias emails unless `--allow-non-plus` is passed.
//   - BAN-18: key UI controls on Chrome/macOS are clicked via real OS `cua-driver` AX clicks.
//   - BAN-19: preserves DeepSeek BYOK (`provider='deepseek'`, `apiKeyOwner='deepseek'`) after
//     sign-in so auto-claimed $0.20 free credit is never accidentally burned by translation tests.
//   - BAN-21: never echoes, logs, or writes raw emails, OTP codes, passwords, tokens, or UDIDs.

import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const SCRIPT_REAL = fs.realpathSync(fileURLToPath(import.meta.url));
const ROOT = path.resolve(path.dirname(SCRIPT_REAL), '../../../..');
const { CDP } = require(path.join(ROOT, 'test/layout/cdp.js'));
const backendInject = require(path.join(ROOT, 'build/backend-inject.js'));

function usage() {
  console.log(`Usage:
  auth-helper.mjs status          [--flavor global|china] [--json]
  auth-helper.mjs fetch-otp       --since <epochMs> [--flavor global|china] [--otp-source auto|gmail|mail-app] [--timeout 90] [--poll-ms 3000] [--raw] [--allow-non-plus]
  auth-helper.mjs refresh-session [--flavor global|china] [--allow-non-plus]
  auth-helper.mjs login-chrome    --out <dir> [--mode ui-otp|token-seed] [--otp-source auto|gmail|mail-app] [--flavor global|china] [--timeout 90] [--keep-tab] [--force] [--no-preserve-deepseek] [--allow-non-plus]
  auth-helper.mjs login-macos     [--mode ui-otp|ui-password|token-seed] [--otp-source auto|gmail|mail-app] [--pid <pid>] [--wid <wid>] [--port <bridgePort>] [--flavor global|china] [--timeout 90] [--skip-firstrun] [--no-preserve-deepseek] [--allow-non-plus]
  auth-helper.mjs login-iphone    [--out <dir>] [--mode ui-otp|ui-password] [--otp-source auto|gmail|mail-app] [--udid <udid>] [--flavor global|china] [--timeout 90] [--xc-timeout 120] [--runner-dir .local/spike/S6] [--china-consent] [--allow-non-plus]

.local/keys.md slots (gitignored; values never echoed per BAN-21):
  verify_email               Dedicated plus-alias test email (e.g. <user>+verify@gmail.com)
  verify_email_cn            Optional China-flavor test email (falls back to verify_email)
  verify_refresh_token       Auto-saved/rotated global refresh token (powers zero-OTP token-seed)
  verify_refresh_token_cn    Auto-saved/rotated China refresh token
  verify_password            Optional password for --mode ui-password (macOS / iPhone)

Notes:
  - Always prefix with \`env -u NODE_OPTIONS\` (PIT-28).
  - OTP source defaults to \`auto\`: uses connected \`gmail\` plugin CLI first (background, zero focus
    switch) and falls back to macOS \`Mail.app\` AX tree via \`cua-driver\` (never \`osascript\` Mail
    Automation TCC) when \`gmail\` CLI is unavailable or \`--otp-source mail-app\` is specified.
  - Run \`login-chrome --mode ui-otp\` once to prove live OTP delivery and seed verify_refresh_token;
    subsequent runs may use \`--mode token-seed\` with zero OTP emails.
  - All emails, codes, passwords, tokens, and UDIDs are masked in output/errors (BAN-21).
    Only \`fetch-otp --raw\` prints the raw OTP code to stdout for explicit command piping.`);
}

// ── Masking & secret scrubbing (BAN-21) ───────────────────────────────────────

function maskEmail(email) {
  const s = String(email || '').trim();
  const at = s.indexOf('@');
  if (at <= 0) return s ? '***' : 'none';
  const local = s.slice(0, at);
  const domain = s.slice(at + 1);
  const plus = local.indexOf('+');
  const maskedLocal = plus > 0
    ? `${local[0]}***${local.slice(plus)}`
    : `${local[0]}***`;
  const dot = domain.lastIndexOf('.');
  const maskedDomain = dot > 0
    ? `${domain[0]}***${domain.slice(dot)}`
    : `${domain[0] || '*'}***`;
  return `${maskedLocal}@${maskedDomain}`;
}

function maskUdid(udid) {
  const s = String(udid || '').trim();
  if (!s) return 'none';
  if (s.length <= 10) return `${s.slice(0, 3)}…`;
  return `${s.slice(0, 6)}…${s.slice(-4)}`;
}

function maskUid(uid) {
  const s = String(uid || '').trim();
  if (!s) return 'none';
  return s.length > 8 ? `${s.slice(0, 8)}…` : `${s.slice(0, 3)}…`;
}

const ACTIVE_SECRETS = new Set();
function registerSecret(val) {
  if (typeof val === 'string' && val.length >= 4) ACTIVE_SECRETS.add(val);
}
function scrub(text) {
  let out = String(text == null ? '' : text);
  for (const s of ACTIVE_SECRETS) {
    if (!s) continue;
    out = out.split(s).join('[REDACTED]');
    const lo = s.toLowerCase();
    if (lo !== s) out = out.split(lo).join('[REDACTED]');
  }
  return out;
}

function fail(msg, code = 1) {
  console.error(`auth-helper error: ${scrub(msg)}`);
  process.exit(code);
}

// ── Env, paths, and .local/keys.md slot store ─────────────────────────────────

function cleanEnv(preserveProxy = false) {
  const env = { ...process.env };
  delete env.NODE_OPTIONS; // PIT-28
  if (!preserveProxy) {
    for (const k of ['http_proxy', 'https_proxy', 'HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'all_proxy', 'NODE_USE_ENV_PROXY']) {
      delete env[k];
    }
  }
  return env;
}

function keepLoopbackDirect() {
  const existing = String(process.env.NO_PROXY || '');
  const parts = existing.split(',').map((s) => s.trim()).filter(Boolean);
  for (const h of ['127.0.0.1', 'localhost']) {
    if (!parts.includes(h)) parts.push(h);
  }
  process.env.NO_PROXY = parts.join(',');
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

let _gitCommonRootCache;
function resolveGitCommonRoot() {
  if (_gitCommonRootCache !== undefined) return _gitCommonRootCache;
  try {
    const r = spawnSync('git', ['-C', ROOT, 'rev-parse', '--git-common-dir'], {
      encoding: 'utf8',
      timeout: 4000,
      env: cleanEnv(false),
    });
    if (r.status === 0) {
      const raw = (r.stdout || '').trim();
      if (raw) {
        const abs = path.isAbsolute(raw) ? raw : path.resolve(ROOT, raw);
        if (path.basename(abs) === '.git') {
          _gitCommonRootCache = path.dirname(abs);
          return _gitCommonRootCache;
        }
      }
    }
  } catch {}
  _gitCommonRootCache = null;
  return null;
}

function searchBases() {
  const out = [];
  for (const b of [ROOT, process.cwd(), resolveGitCommonRoot()]) {
    if (b && !out.includes(b)) out.push(b);
  }
  return out;
}

function resolveLocalFile(relPath) {
  for (const base of searchBases()) {
    const candidate = path.join(base, relPath);
    if (fs.existsSync(candidate)) return candidate;
  }
  return path.join(ROOT, relPath);
}

function keysFilePath() {
  return resolveLocalFile('.local/keys.md');
}

function readAllKeySlots() {
  const file = keysFilePath();
  if (!fs.existsSync(file)) return {};
  const out = {};
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    const m = /^\s*([A-Za-z][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!m) continue;
    const v = m[2].trim();
    if (v) out[m[1]] = v;
  }
  return out;
}

function readKeySlot(name) {
  const v = readAllKeySlots()[name] || '';
  if (v) registerSecret(v);
  return v;
}

function saveKeySlot(name, value) {
  if (!value) return;
  registerSecret(value);
  const file = keysFilePath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  let txt = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  const line = `${name} = ${value}`;
  const re = new RegExp(`^\\s*${name}[^\\S\\n]*=.*$`, 'm');
  if (re.test(txt)) {
    txt = txt.replace(re, line);
  } else {
    const needsHeader = !/^# ── verify-app 自动登录测试账号/m.test(txt);
    const sep = txt.length && !txt.endsWith('\n') ? '\n' : '';
    if (needsHeader) {
      txt += `${sep}\n# ── verify-app 自动登录测试账号（BAN-21：严禁提交或回显） ────────────────\n${line}\n`;
    } else {
      txt += `${sep}${line}\n`;
    }
  }
  fs.writeFileSync(file, txt, { mode: 0o600 });
}

function emailSlotName(flavor) {
  return flavor === 'china' ? 'verify_email_cn' : 'verify_email';
}

function refreshSlotName(flavor) {
  return flavor === 'china' ? 'verify_refresh_token_cn' : 'verify_refresh_token';
}

function resolveTestEmail(flavor, allowNonPlus = false) {
  const primarySlot = emailSlotName(flavor);
  const email = readKeySlot(primarySlot) || (flavor === 'china' ? readKeySlot('verify_email') : '');
  if (!email) {
    throw new Error(`Missing \`${primarySlot}\` (or \`verify_email\`) in .local/keys.md. Add a dedicated plus-alias test email (e.g. <user>+verify@gmail.com).`);
  }
  registerSecret(email);
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
    throw new Error(`Invalid email format in .local/keys.md (${primarySlot})`);
  }
  const hasPlus = /^[^@\s]+\+[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email);
  if (!hasPlus && !allowNonPlus) {
    throw new Error(`Primary-account guard refused ${maskEmail(email)}: \`${primarySlot}\` must use a dedicated '+' plus-alias (e.g. <user>+verify@gmail.com) so verification never touches your primary account. Pass --allow-non-plus only for an explicitly dedicated test mailbox.`);
  }
  return email;
}

function resolveDeepSeekKey() {
  let key = readKeySlot('key_chat_deepseek');
  if (!key && readKeySlot('provider') === 'deepseek') {
    key = readKeySlot('apiKey');
  }
  return key;
}

// ── Backend resolution (BEL-259 compliant) ────────────────────────────────────

function parseDistBackendConfig(distDir) {
  const cfgPath = path.join(distDir, 'learn', 'backend.config.js');
  if (!fs.existsSync(cfgPath)) return null;
  try {
    delete require.cache[cfgPath];
    return require(cfgPath);
  } catch {
    return null;
  }
}

function resolveBackend(flavor) {
  const f = flavor === 'china' ? 'china' : 'global';
  let url = '';
  let anonKey = '';
  let source = 'none';

  // 1. Try build/backend-inject.js (env -> ROOT -> cwd -> main git worktree .local/backend.env)
  for (const base of searchBases()) {
    try {
      const vals = backendInject.resolve(base, process.env);
      const u = f === 'china' ? vals.chinaUrl : vals.url;
      const k = f === 'china' ? vals.chinaAnonKey : vals.anonKey;
      if (u && k) {
        url = u.replace(/\/+$/, '');
        anonKey = k;
        source = base === ROOT ? 'env/.local/backend.env' : `${path.basename(base)}/.local/backend.env`;
        break;
      }
    } catch {
      // Fall through to dist config check below if resolve rejected partial config
    }
  }

  // 2. Fallback to already-built dist/ or dist-china/ backend.config.js
  if (!url || !anonKey) {
    const distName = f === 'china' ? 'dist-china' : 'dist';
    let cfg = null;
    for (const base of searchBases()) {
      cfg = parseDistBackendConfig(path.join(base, distName));
      if (cfg) break;
    }
    if (cfg) {
      const active = f === 'china' && cfg.china && cfg.china.ready ? cfg.china : cfg;
      if (active.url && active.anonKey) {
        url = String(active.url).replace(/\/+$/, '');
        anonKey = String(active.anonKey);
        source = `${distName}/learn/backend.config.js`;
      }
    }
  }

  if (!url || !anonKey) {
    throw new Error(`Backend config unavailable for flavor=${f}. Provide .local/backend.env (MT_${f === 'china' ? 'CHINA_' : ''}BACKEND_URL / ANON_KEY) or build ${f === 'china' ? 'dist-china/' : 'dist/'}.`);
  }
  const host = backendInject.hostOf(url);
  if (!host || /\.invalid$/i.test(host) || backendInject.PLACEHOLDERS.has(url) || backendInject.PLACEHOLDERS.has(anonKey)) {
    throw new Error(`Refusing placeholder backend (${host || 'invalid'}) for flavor=${f}. Configure real .local/backend.env per BEL-259.`);
  }
  const role = backendInject.jwtRole(anonKey);
  if (/service_role/i.test(anonKey) || (role && role !== 'anon')) {
    throw new Error(`Refusing non-anon JWT (role=${role || 'service_role'}) for flavor=${f}.`);
  }
  registerSecret(anonKey);
  return { url, anonKey, host, flavor: f, source };
}

function jwtPayload(accessToken) {
  try {
    const parts = String(accessToken || '').split('.');
    if (parts.length < 2) return {};
    return JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) || {};
  } catch {
    return {};
  }
}

// ── Gmail CLI OTP fetching ────────────────────────────────────────────────────

function checkGmailCli() {
  const r = spawnSync('gmail', ['--version'], { encoding: 'utf8', timeout: 8000, env: cleanEnv(true) });
  return {
    ok: r.status === 0,
    version: (r.stdout || '').trim().split('\n')[0] || '',
    error: r.error ? r.error.message : (r.stderr || '').trim().slice(0, 120),
  };
}

function decodeB64Url(data) {
  if (!data) return '';
  const norm = String(data).replace(/-/g, '+').replace(/_/g, '/');
  try {
    return Buffer.from(norm, 'base64').toString('utf8');
  } catch {
    return '';
  }
}

function stripHtml(html) {
  return String(html || '')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|tr|li|h[1-6]|td)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/[ \t]+/g, ' ')
    .trim();
}

function collectPayloadBodies(payload, out = { plain: [], html: [] }) {
  if (!payload) return out;
  const mime = String(payload.mimeType || '').toLowerCase();
  if (payload.body && payload.body.data) {
    const decoded = decodeB64Url(payload.body.data);
    if (mime.includes('text/plain')) out.plain.push(decoded);
    else if (mime.includes('text/html')) out.html.push(decoded);
    else if (!payload.parts) out.plain.push(decoded);
  }
  if (Array.isArray(payload.parts)) {
    for (const p of payload.parts) collectPayloadBodies(p, out);
  }
  return out;
}

function getHeader(msg, name) {
  const headers = msg?.payload?.headers;
  if (!Array.isArray(headers)) return '';
  const target = name.toLowerCase();
  const h = headers.find((x) => String(x.name || '').toLowerCase() === target);
  return h ? String(h.value || '') : '';
}

function recipientMatches(msg, email) {
  const want = email.toLowerCase();
  const candidates = [
    getHeader(msg, 'To'),
    getHeader(msg, 'Delivered-To'),
    getHeader(msg, 'X-Original-To'),
  ].map((s) => s.toLowerCase());
  return candidates.some((h) => h.includes(want));
}

function sanitizeForOtpSearch(text) {
  return String(text || '')
    .replace(/https?:\/\/\S+/gi, ' ')
    .replace(/#[0-9a-f]{6}\b/gi, ' ')
    .replace(/\b20\d{2}[-/.]\d{1,2}[-/.]\d{1,2}\b/g, ' ')
    .replace(/\b\d{1,2}:\d{2}(:\d{2})?\b/g, ' ');
}

function isYyyyMmDd(token) {
  if (!/^(19|20)\d{6}$/.test(token)) return false;
  const mm = Number(token.slice(4, 6));
  const dd = Number(token.slice(6, 8));
  return mm >= 1 && mm <= 12 && dd >= 1 && dd <= 31;
}

function extractOtpFromText(rawText) {
  const text = sanitizeForOtpSearch(rawText);
  if (!text) return null;

  // Priority 1: 6- or 8-digit code explicitly adjacent to OTP keyword (prefer 6-digit)
  const kwAfter = /(?:验证码|verification\s*code|login\s*code|one[- ]time\s*(?:code|passcode|password)|otp|code|token|pin)[\s:：#\-–—]*([0-9]{6}|[0-9]{8})(?![0-9])/i;
  const m1 = kwAfter.exec(text);
  if (m1 && !isYyyyMmDd(m1[1])) return m1[1];

  // Priority 2: standalone 6-digit (or non-date 8-digit) token on its own line
  const standalone6 = /^\s*([0-9]{6})\s*$/m.exec(text);
  if (standalone6) return standalone6[1];
  const standalone8 = /^\s*([0-9]{8})\s*$/m.exec(text);
  if (standalone8 && !isYyyyMmDd(standalone8[1])) return standalone8[1];

  // Priority 3: any isolated 6-digit number (then non-date 8-digit fallback)
  const isolated6 = /(?<![A-Za-z0-9#])([0-9]{6})(?![A-Za-z0-9])/.exec(text);
  if (isolated6) return isolated6[1];
  for (const m of text.matchAll(/(?<![A-Za-z0-9#])([0-9]{8})(?![A-Za-z0-9])/g)) {
    if (!isYyyyMmDd(m[1])) return m[1];
  }
  return null;
}

function extractMailAppOtpCodes(rawText) {
  const text = sanitizeForOtpSearch(rawText);
  const codes = new Set();
  if (!text) return codes;
  for (const m of text.matchAll(/(?<!\d)(\d{6}|\d{8})(?!\d)/g)) {
    const v = m[1];
    if (isYyyyMmDd(v)) continue;
    codes.add(v);
  }
  return codes;
}

function pickFreshMailAppOtp(currentCodes, preCodes = null) {
  const seen = preCodes instanceof Set ? preCodes : new Set(preCodes || []);
  const fresh = [...currentCodes].filter((c) => !seen.has(c));
  if (fresh.length === 0) return null;
  return fresh.find((c) => c.length === 6) || fresh[0];
}

function resolveOtpSourceOrder(otpSource, { gmailOk, mailAppOk }) {
  const src = otpSource || 'auto';
  if (src === 'gmail') return ['gmail'];
  if (src === 'mail-app') return ['mail-app'];
  if (gmailOk && mailAppOk) return ['gmail', 'mail-app'];
  if (gmailOk) return ['gmail'];
  if (mailAppOk) return ['mail-app'];
  return ['gmail', 'mail-app'];
}

function findMailAppWindow(session = 'verify-auth-mail') {
  const pidR = spawnSync('pgrep', ['-n', '-x', 'Mail'], { encoding: 'utf8', timeout: 5000, env: cleanEnv(false) });
  const pid = parseInt((pidR.stdout || '').trim(), 10);
  if (!Number.isFinite(pid)) return { ok: false, running: false, error: 'Mail.app not running' };
  let res;
  try {
    res = cuaCall('list_windows', { pid, session }, 10000);
  } catch (e) {
    return { ok: false, running: true, pid, error: scrub(e.message) };
  }
  const wins = Array.isArray(res.windows) ? res.windows : [];
  const win = wins.find((w) => /@/.test(w.title || '') && w.is_on_screen !== false)
    || wins.find((w) => /@/.test(w.title || ''))
    || wins.find((w) => w.is_on_screen !== false && w.on_screen !== false)
    || wins[0];
  if (!win || !win.window_id) {
    return { ok: false, running: true, pid, error: 'Mail.app main window not found' };
  }
  const m = String(win.title || '').match(/[^\s—]+@[^\s—]+/);
  const email = m ? m[0] : '';
  if (email) registerSecret(email);
  return {
    ok: true,
    running: true,
    pid,
    wid: win.window_id,
    hasEmail: Boolean(email),
    maskedEmail: maskEmail(email),
  };
}

function checkMailApp() {
  const info = findMailAppWindow('verify-auth-mail-check');
  return {
    ok: Boolean(info.ok),
    running: Boolean(info.running),
    hasEmail: Boolean(info.hasEmail),
    maskedEmail: info.maskedEmail || 'none',
    error: info.error || '',
  };
}

function scanMailAppOtpCandidates(mail, session = 'verify-auth-mail') {
  cuaTryBringToFront(mail.pid, mail.wid, session);
  const st = cuaCall('get_window_state', {
    pid: mail.pid,
    window_id: mail.wid,
    max_elements: 600,
    full_output: true,
    include_screenshot: false,
    timeout_ms: 8000,
    session,
  }, 15000);
  const elText = (st.elements || [])
    .map((e) => `${e.label || ''} ${e.title || ''} ${e.value || ''} ${e.description || ''}`)
    .join('\n');
  const text = `${st.tree_markdown || ''}\n${elText}`;
  return {
    codes: extractMailAppOtpCodes(text),
    treeLen: text.length,
    hasAuthMail: /BelliedMonkey|大肚猴|验证码|verification|Supabase|Login|Sign in|登录/i.test(text),
  };
}

function clickNewestAuthRowInMail(mail, session = 'verify-auth-mail') {
  cuaTryBringToFront(mail.pid, mail.wid, session);
  for (const q of ['验证码', '大肚猴', 'BelliedMonkey', 'verification', 'Login', 'Sign in']) {
    try {
      const st = cuaCall('get_window_state', {
        pid: mail.pid,
        window_id: mail.wid,
        query: q,
        tree_format: 'elements',
        include_screenshot: false,
        timeout_ms: 5000,
        session,
      }, 12000, { allowFailure: true });
      const hit = (st.elements || []).find((e) =>
        e.element_token && /AXRow|AXCell|AXStaticText|AXGroup|AXTextField/i.test(e.role || '')
      );
      if (hit) {
        cuaCall('click', {
          target: { kind: 'window', pid: mail.pid, window_id: mail.wid },
          element_token: hit.element_token,
          session,
        }, 10000, { allowFailure: true });
        return true;
      }
    } catch {}
  }
  return false;
}

async function prepareMailAppPreSend(otpSource, session = 'verify-auth-mail', restoreWindow = null) {
  const src = otpSource || 'auto';
  const needPreScan = src === 'mail-app' || (src === 'auto' && !checkGmailCli().ok);
  if (!needPreScan) return null;
  const mail = findMailAppWindow(session);
  if (!mail.ok) return null;
  try {
    const scan = scanMailAppOtpCandidates(mail, session);
    if (restoreWindow && restoreWindow.pid && restoreWindow.wid) {
      cuaTryBringToFront(restoreWindow.pid, restoreWindow.wid, restoreWindow.session || session);
      await sleep(250);
    }
    return scan.codes;
  } catch {
    return null;
  }
}

async function fetchOtpFromMailApp({ email, preCodes = null, timeoutSec = 90, pollMs = 3000, session = 'verify-auth-mail', restoreWindow = null }) {
  registerSecret(email);
  const mail = findMailAppWindow(session);
  if (!mail.ok) {
    throw new Error(`Mail.app AX OTP unavailable: ${mail.error || 'Mail.app not ready'}`);
  }
  const startWall = Date.now();
  const deadline = startWall + timeoutSec * 1000;
  let baseline = preCodes;
  if (!baseline) {
    try {
      baseline = scanMailAppOtpCandidates(mail, session).codes;
    } catch {
      baseline = new Set();
    }
  }
  let attempts = 0;

  try {
    for (let round = 0; Date.now() < deadline; round++) {
      attempts += 1;
      cuaTryBringToFront(mail.pid, mail.wid, session);
      if (round === 0 || round % 3 === 0) {
        // Trigger Mail.app "Check for New Mail" without osascript Automation TCC
        cuaCall('hotkey', { pid: mail.pid, window_id: mail.wid, keys: ['cmd', 'shift', 'n'], session }, 8000, { allowFailure: true });
      }
      await sleep(Math.min(pollMs, Math.max(500, deadline - Date.now())));
      clickNewestAuthRowInMail(mail, session);
      await sleep(800);
      const scan = scanMailAppOtpCandidates(mail, session);
      const code = pickFreshMailAppOtp(scan.codes, baseline);
      if (code) {
        registerSecret(code);
        return {
          code,
          source: 'mail-app',
          messageId: '',
          internalDate: Date.now(),
          elapsedMs: Date.now() - startWall,
          attempts,
        };
      }
    }
  } finally {
    if (restoreWindow && restoreWindow.pid && restoreWindow.wid) {
      cuaTryBringToFront(restoreWindow.pid, restoreWindow.wid, restoreWindow.session || session);
      await sleep(300);
    }
  }
  throw new Error(`Timed out after ${timeoutSec}s waiting for fresh OTP in Mail.app for ${maskEmail(email)} (attempts=${attempts})`);
}

function extractOtpFromMessage(msg) {
  const bodies = collectPayloadBodies(msg.payload);
  const subject = getHeader(msg, 'Subject');
  const candidates = [
    ...bodies.plain,
    ...bodies.html.map(stripHtml),
    msg.snippet || '',
    subject,
  ];
  for (const c of candidates) {
    const code = extractOtpFromText(c);
    if (code) return code;
  }
  return null;
}

async function fetchOtpViaGmail({ email, sinceMs, timeoutSec = 90, pollMs = 3000 }) {
  registerSecret(email);
  const startWall = Date.now();
  const deadline = startWall + timeoutSec * 1000;
  // 15s grace for clock skew between local Mac and Supabase/Gmail SMTP servers
  const minInternalDate = Number(sinceMs) - 15000;
  const query = `to:${email} newer_than:1d`;
  let attempts = 0;

  while (Date.now() < deadline) {
    attempts += 1;
    const r = spawnSync('gmail', ['readonly', 'read', query, '--max', '5', '--json'], {
      encoding: 'utf8',
      timeout: 25000,
      env: cleanEnv(true),
    });
    if (r.status !== 0) {
      const errText = scrub((r.stderr || r.stdout || r.error?.message || '').slice(0, 200));
      if (attempts >= 3 && /auth|login|token|credential|not found|ENOENT/i.test(errText)) {
        const err = new Error(`gmail CLI failed: ${errText}`);
        err.code = 'GMAIL_UNAVAILABLE';
        throw err;
      }
    } else {
      let messages = [];
      try {
        const parsed = JSON.parse(r.stdout || '[]');
        messages = Array.isArray(parsed) ? parsed : (parsed.messages || []);
      } catch {}

      // Newest first by internalDate
      messages.sort((a, b) => Number(b.internalDate || 0) - Number(a.internalDate || 0));

      for (const msg of messages) {
        const ts = Number(msg.internalDate || 0);
        if (!ts || ts < minInternalDate) continue;
        if (!recipientMatches(msg, email)) continue;
        const code = extractOtpFromMessage(msg);
        if (code) {
          registerSecret(code);
          return {
            code,
            source: 'gmail',
            messageId: msg.id || '',
            internalDate: ts,
            elapsedMs: Date.now() - startWall,
            attempts,
          };
        }
      }
    }
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    await sleep(Math.min(pollMs, remaining));
  }
  throw new Error(`Timed out after ${timeoutSec}s waiting for OTP email to ${maskEmail(email)} (since=${sinceMs}, attempts=${attempts})`);
}

async function fetchOtp({
  email,
  sinceMs,
  timeoutSec = 90,
  pollMs = 3000,
  otpSource = 'auto',
  mailPreCodes = null,
  restoreWindow = null,
}) {
  const gmailOk = otpSource !== 'mail-app' ? checkGmailCli().ok : false;
  const mailAppOk = otpSource !== 'gmail' ? checkMailApp().ok : false;
  const order = resolveOtpSourceOrder(otpSource, { gmailOk, mailAppOk });
  const errors = [];

  for (let idx = 0; idx < order.length; idx++) {
    const src = order[idx];
    const hasNext = idx + 1 < order.length;
    try {
      if (src === 'gmail') {
        return await fetchOtpViaGmail({ email, sinceMs, timeoutSec, pollMs });
      }
      return await fetchOtpFromMailApp({
        email,
        preCodes: mailPreCodes,
        timeoutSec,
        pollMs,
        restoreWindow,
      });
    } catch (e) {
      errors.push(`${src}: ${scrub(e && e.message ? e.message : String(e))}`);
      if (!hasNext) break;
    }
  }
  throw new Error(`OTP fetch failed (${errors.join(' | ')})`);
}

// ── Refresh token exchange (with immediate rotation save) ─────────────────────

async function refreshSession({ flavor, email }) {
  registerSecret(email);
  const backend = resolveBackend(flavor);
  const slot = refreshSlotName(flavor);
  const rt = readKeySlot(slot);
  if (!rt) {
    throw new Error(`No cached refresh token in .local/keys.md (${slot}). Bootstrap once via \`login-chrome --out <dir> --mode ui-otp --flavor ${flavor}\` (or \`login-macos --mode ui-otp\`) so the refresh token is saved automatically.`);
  }
  registerSecret(rt);

  const res = await fetch(`${backend.url}/auth/v1/token?grant_type=refresh_token`, {
    method: 'POST',
    headers: {
      apikey: backend.anonKey,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ refresh_token: rt }),
  });
  const text = await res.text();
  let body = null;
  try { body = text ? JSON.parse(text) : null; } catch {}
  if (!res.ok || !body || !body.access_token) {
    const detail = (body && (body.error_description || body.msg || body.message || body.error)) || `HTTP ${res.status}`;
    throw new Error(`Refresh token exchange failed (${res.status}: ${scrub(detail)}). Re-bootstrap via \`--mode ui-otp\`.`);
  }

  registerSecret(body.access_token);
  const rotated = Boolean(body.refresh_token && body.refresh_token !== rt);
  if (body.refresh_token) {
    registerSecret(body.refresh_token);
    if (rotated) saveKeySlot(slot, body.refresh_token);
  }

  const claims = jwtPayload(body.access_token);
  const gotEmail = String((body.user && body.user.email) || claims.email || '').trim().toLowerCase();
  if (gotEmail !== email.toLowerCase()) {
    throw new Error(`Account guard mismatch: refreshed token belongs to ${maskEmail(gotEmail)}, expected ${maskEmail(email)}. Check ${slot} in .local/keys.md.`);
  }

  const session = {
    accessToken: body.access_token,
    refreshToken: body.refresh_token || rt,
    expiresAt: Date.now() + (Number(body.expires_in) || 3600) * 1000,
    email: gotEmail,
    phone: (body.user && body.user.phone) || null,
    userId: (body.user && body.user.id) || claims.sub || null,
    backend: backend.url,
  };
  return { session, backend, rotated };
}

// ── cua-driver helpers (BAN-18 real OS AX clicks) ─────────────────────────────

function cuaCall(tool, argsObj, timeout = 15000, { allowFailure = false } = {}) {
  const r = spawnSync('cua-driver', ['call', tool, JSON.stringify(argsObj)], {
    encoding: 'utf8',
    timeout,
    env: cleanEnv(false),
  });
  let parsed = null;
  try { parsed = JSON.parse(r.stdout || '{}'); } catch {}
  if (r.status !== 0 && !allowFailure) {
    throw new Error(`cua-driver ${tool} failed (exit=${r.status}): ${scrub((r.stderr || r.stdout || r.error?.message || '').slice(0, 240))}`);
  }
  return parsed || { raw: r.stdout || '', exitCode: r.status };
}

function cuaTryBringToFront(pid, windowId, session) {
  // bring_to_front may exit non-zero with `bring_to_front_exact_window_unverified` or `partial`
  // even when the window is already focused/visible (e.g. auxiliary windows in same PID).
  cuaCall('bring_to_front', { pid, window_id: windowId, session }, 10000, { allowFailure: true });
}

function cuaGetElements({ pid, windowId, session, query, timeoutMs = 4000 }) {
  const args = {
    pid,
    window_id: windowId,
    session,
    tree_format: 'elements',
    include_screenshot: false,
    max_elements: 600,
    timeout_ms: timeoutMs,
  };
  if (query) args.query = query;
  const res = cuaCall('get_window_state', args, Math.max(15000, timeoutMs + 5000));
  return {
    snapshotId: res.snapshot_id || '',
    elements: Array.isArray(res.elements) ? res.elements : [],
    observations: Array.isArray(res.observations) ? res.observations : [],
    raw: res,
  };
}

function findMainWindowForPid(pid, { minWidth = 360, minHeight = 260 } = {}) {
  const res = cuaCall('list_windows', { pid });
  const wins = (res.windows || []).filter((w) => {
    const f = w.bounds || w.frame || {};
    return (f.width || 0) >= minWidth && (f.height || 0) >= minHeight && w.is_on_screen !== false && w.on_screen !== false;
  });
  if (wins.length === 0) {
    const all = res.windows || [];
    if (all.length === 0) throw new Error(`No windows found for pid=${pid}`);
    return all[0];
  }
  wins.sort((a, b) => {
    const fa = a.bounds || a.frame || {};
    const fb = b.bounds || b.frame || {};
    return ((fb.width || 0) * (fb.height || 0)) - ((fa.width || 0) * (fa.height || 0));
  });
  return wins[0];
}

function matchElement(elements, { roles = null, labelPatterns = [], exactLabels = [] }) {
  const roleSet = roles ? new Set(roles) : null;
  const exactSet = new Set(exactLabels.map((x) => x.toLowerCase()));
  // Pass 1: exact label match
  for (const el of elements) {
    if (!el.element_token) continue;
    if (roleSet && !roleSet.has(el.role)) continue;
    const lbl = String(el.label || '').trim().toLowerCase();
    if (exactSet.size && exactSet.has(lbl)) return el;
  }
  // Pass 2: regex / substring match
  for (const el of elements) {
    if (!el.element_token) continue;
    if (roleSet && !roleSet.has(el.role)) continue;
    const hay = `${el.label || ''} ${el.title || ''} ${el.description || ''}`.trim();
    if (labelPatterns.some((re) => re.test(hay))) return el;
  }
  return null;
}

async function waitAndClickAx({ pid, windowId, session, query, roles, exactLabels = [], labelPatterns = [], timeoutMs = 10000, desc = 'button' }) {
  const deadline = Date.now() + timeoutMs;
  let lastCount = 0;
  while (Date.now() < deadline) {
    const snap = cuaGetElements({ pid, windowId, session, query });
    lastCount = snap.elements.length;
    const hit = matchElement(snap.elements, { roles, exactLabels, labelPatterns });
    if (hit && hit.element_token) {
      cuaCall('click', { element_token: hit.element_token, session });
      return { token: hit.element_token, role: hit.role, label: hit.label || '' };
    }
    await sleep(350);
  }
  throw new Error(`Could not locate AX ${desc} (query=${query || 'all'}, seen=${lastCount}) within ${timeoutMs}ms`);
}

async function focusAndTypeAx({ pid, windowId, session, query, labelPatterns = [], text, delayMs = 15, timeoutMs = 8000 }) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const snap = cuaGetElements({ pid, windowId, session, query });
    let hit = matchElement(snap.elements, { roles: ['AXTextField', 'AXComboBox'], labelPatterns });
    if (!hit) {
      hit = snap.elements.find((e) => e.element_token && (e.role === 'AXTextField' || e.role === 'AXComboBox'));
    }
    if (hit && hit.element_token) {
      try {
        cuaCall('click', { element_token: hit.element_token, session });
        await sleep(150);
        cuaCall('hotkey', { pid, window_id: windowId, keys: ['cmd', 'a'], session }, 8000, { allowFailure: true });
        await sleep(80);
        const tr = cuaCall('type_text', {
          pid,
          window_id: windowId,
          text,
          delay_ms: delayMs,
          delivery_mode: 'foreground',
          literal: true,
          session,
        }, 15000, { allowFailure: true });
        return { ok: tr.exitCode == null || tr.exitCode === 0, token: hit.element_token };
      } catch {
        return { ok: false, token: hit.element_token };
      }
    }
    await sleep(300);
  }
  return { ok: false, token: null };
}

// ── CDP & MTTestBridge helpers ────────────────────────────────────────────────

async function evalInTarget(cdp, sessionId, expression) {
  const r = await cdp.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, sessionId);
  if (r.exceptionDetails) {
    throw new Error(scrub(r.exceptionDetails.exception?.description || r.exceptionDetails.text || 'JS error'));
  }
  return r.result?.value;
}

function reactSetInputExpr(selector, value) {
  return `(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return { ok: false, reason: 'missing' };
    el.focus();
    const desc = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value');
    if (desc && desc.set) desc.set.call(el, ${JSON.stringify(value)});
    else el.value = ${JSON.stringify(value)};
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return { ok: el.value === ${JSON.stringify(value)}, len: el.value.length };
  })()`;
}

async function probeMacTestBridge(explicitPort = null) {
  keepLoopbackDirect();
  const ports = explicitPort ? [Number(explicitPort)] : Array.from({ length: 10 }, (_, i) => 8790 + i);
  for (const port of ports) {
    try {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 500);
      const r = await fetch(`http://127.0.0.1:${port}/ping`, { signal: ctrl.signal });
      clearTimeout(t);
      const j = await r.json();
      if (j && j.ok && j.bridge === 'mt-test') return `http://127.0.0.1:${port}`;
    } catch {}
  }
  return null;
}

async function evalMacBridge(bridgeUrl, jsExpr) {
  keepLoopbackDirect();
  const r = await fetch(`${bridgeUrl}/eval`, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain; charset=utf-8' },
    body: jsExpr,
  });
  const text = await r.text();
  if (!r.ok) throw new Error(`MTTestBridge /eval failed (${r.status}): ${scrub(text.slice(0, 160))}`);
  try {
    const outer = JSON.parse(text);
    if (outer && typeof outer === 'object' && outer.ok === false) {
      throw new Error(`MTTestBridge eval error: ${scrub(outer.error || 'unknown')}`);
    }
    if (outer && typeof outer === 'object' && 'result' in outer) {
      if (typeof outer.result === 'string') {
        try { return JSON.parse(outer.result); } catch { return outer.result; }
      }
      return outer.result;
    }
    return outer;
  } catch (e) {
    if (e && String(e.message || '').startsWith('MTTestBridge eval error:')) throw e;
    return text;
  }
}

// ── Command: status ───────────────────────────────────────────────────────────

async function cmdStatus(opts) {
  const emailSlot = emailSlotName(opts.flavor);
  const rtSlot = refreshSlotName(opts.flavor);
  const rawEmail = readKeySlot(emailSlot) || (opts.flavor === 'china' ? readKeySlot('verify_email') : '');
  const hasPlus = /^[^@\s]+\+[^@\s]+@[^@\s]+\.[^@\s]+$/.test(rawEmail);
  const hasRt = Boolean(readKeySlot(rtSlot));
  const hasPw = Boolean(readKeySlot('verify_password'));
  const gmailInfo = checkGmailCli();
  const mailAppInfo = checkMailApp();
  const anyOtpChannel = Boolean(gmailInfo.ok || mailAppInfo.ok);
  let backendInfo = { ok: false, host: '', source: 'none', error: '' };
  try {
    const b = resolveBackend(opts.flavor);
    backendInfo = { ok: true, host: b.host, source: b.source };
  } catch (e) {
    backendInfo = { ok: false, host: '', source: 'none', error: scrub(e.message) };
  }

  const out = {
    ok: Boolean(rawEmail && hasPlus && anyOtpChannel && backendInfo.ok),
    flavor: opts.flavor,
    emailSlot,
    emailConfigured: Boolean(rawEmail),
    emailPlusAliasValid: hasPlus,
    maskedEmail: maskEmail(rawEmail),
    refreshTokenSlot: rtSlot,
    refreshTokenCached: hasRt,
    passwordConfigured: hasPw,
    otpSourceReady: gmailInfo.ok ? 'gmail' : (mailAppInfo.ok ? 'mail-app' : 'none'),
    gmailCli: gmailInfo,
    mailApp: mailAppInfo,
    backend: backendInfo,
  };

  if (opts.json) {
    console.log(JSON.stringify(out, null, 2));
  } else {
    console.log(`=== verify-app auth status (flavor=${opts.flavor}) ===`);
    console.log(`  email (${emailSlot}): ${out.emailConfigured ? `${out.maskedEmail} (plus-alias=${out.emailPlusAliasValid})` : 'MISSING'}`);
    console.log(`  refresh token (${rtSlot}): ${out.refreshTokenCached ? 'cached (token-seed ready)' : 'not cached yet (run --mode ui-otp once)'}`);
    console.log(`  password (verify_password): ${out.passwordConfigured ? 'configured' : 'not set (optional)'}`);
    console.log(`  gmail CLI: ${gmailInfo.ok ? `PASS (${gmailInfo.version})` : `FAIL (${gmailInfo.error})`}`);
    console.log(`  Mail.app AX fallback: ${mailAppInfo.ok ? `PASS (window ready, mailbox=${mailAppInfo.maskedEmail})` : `OFF (${mailAppInfo.error})`}`);
    console.log(`  backend: ${backendInfo.ok ? `PASS (${backendInfo.host}, ${backendInfo.source})` : `FAIL (${backendInfo.error})`}`);
  }
  process.exit(out.ok ? 0 : 1);
}

// ── Command: fetch-otp ────────────────────────────────────────────────────────

async function cmdFetchOtp(opts) {
  const email = resolveTestEmail(opts.flavor, opts.allowNonPlus);
  const sinceMs = Number(opts.since);
  if (!Number.isFinite(sinceMs) || sinceMs <= 0) {
    fail('Missing or invalid --since <epochMs>');
  }
  const got = await fetchOtp({
    email,
    sinceMs,
    timeoutSec: opts.timeout,
    pollMs: opts.pollMs,
    otpSource: opts.otpSource,
  });
  if (opts.raw) {
    process.stdout.write(got.code);
    return;
  }
  console.log(JSON.stringify({
    ok: true,
    otpSource: got.source,
    maskedEmail: maskEmail(email),
    messageId: got.messageId,
    internalDate: got.internalDate,
    elapsedMs: got.elapsedMs,
    attempts: got.attempts,
    codeLength: got.code.length,
  }, null, 2));
}

// ── Command: refresh-session ──────────────────────────────────────────────────

async function cmdRefreshSession(opts) {
  const email = resolveTestEmail(opts.flavor, opts.allowNonPlus);
  const { session, backend, rotated } = await refreshSession({ flavor: opts.flavor, email });
  console.log(JSON.stringify({
    ok: true,
    flavor: opts.flavor,
    maskedEmail: maskEmail(session.email),
    userIdPrefix: maskUid(session.userId),
    expiresAt: session.expiresAt,
    backendHost: backend.host,
    rotated,
  }, null, 2));
}

// ── Command: login-chrome ─────────────────────────────────────────────────────

async function preserveDeepSeekChrome(cdp, sid) {
  const dsKey = resolveDeepSeekKey();
  if (!dsKey) return { preserved: false, reason: 'no_deepseek_key_in_keys_md' };
  const cur = await evalInTarget(cdp, sid, `new Promise((resolve) => {
    chrome.storage.local.get(['provider', 'apiKey', 'apiKeyOwner', 'apiModel'], (d) => resolve({
      provider: d.provider || '',
      apiKeyOwner: d.apiKeyOwner || '',
      apiModel: d.apiModel || '',
      isGrantKey: /^bmg_/.test(String(d.apiKey || '')),
      hasKey: Boolean(d.apiKey),
    }));
  })`);
  const staleModel = Boolean(cur && cur.apiModel && !/^deepseek/i.test(cur.apiModel));
  if (cur && cur.provider === 'deepseek' && cur.apiKeyOwner === 'deepseek' && cur.hasKey && !cur.isGrantKey && !staleModel) {
    return { preserved: true, restored: false };
  }
  await evalInTarget(cdp, sid, `new Promise((resolve) => {
    chrome.storage.local.set(${JSON.stringify({
      provider: 'deepseek',
      apiKey: dsKey,
      apiKeyOwner: 'deepseek',
      apiBaseUrl: '',
      apiModel: '',
      engineChosen: true,
    })}, () => resolve(true));
  })`);
  return { preserved: true, restored: true };
}

async function cmdLoginChrome(opts) {
  if (!opts.out) fail('Missing required --out <dir>', 2);
  const sessionPath = path.join(opts.out, 'chrome-session.json');
  if (!fs.existsSync(sessionPath)) {
    fail(`Missing ${sessionPath}. Start Chrome with chrome-harness.mjs start first.`);
  }
  const chromeSession = JSON.parse(fs.readFileSync(sessionPath, 'utf8'));
  const flavor = opts.flavorExplicit ? opts.flavor : (chromeSession.flavor || opts.flavor || 'global');
  const email = resolveTestEmail(flavor, opts.allowNonPlus);
  const mode = opts.mode || 'ui-otp';
  if (!['ui-otp', 'token-seed'].includes(mode)) {
    fail(`Invalid --mode for login-chrome: ${mode} (supported: ui-otp, token-seed)`, 2);
  }

  keepLoopbackDirect();
  const cdp = await CDP.connect(chromeSession.port);
  let tabId = null;

  try {
    const targetUrl = `${chromeSession.optionsUrl}#sync`;
    const created = await cdp.send('Target.createTarget', { url: targetUrl });
    tabId = created.targetId;
    const { sessionId: sid } = await cdp.send('Target.attachToTarget', { targetId: tabId, flatten: true });
    await cdp.send('Page.enable', {}, sid);
    await cdp.send('Runtime.enable', {}, sid);
    await cdp.send('Page.bringToFront', {}, sid);

    // Wait for options.jsx sync UI and chrome.storage.local readiness
    let readyState = null;
    const readyDeadline = Date.now() + 15000;
    while (Date.now() < readyDeadline) {
      readyState = await evalInTarget(cdp, sid, `(() => {
        const hasChrome = typeof chrome !== 'undefined' && !!chrome.storage && !!chrome.storage.local;
        const sec = document.getElementById('sync-section');
        const out = document.getElementById('sync-out');
        const inn = document.getElementById('sync-in');
        return {
          hasChrome,
          hasSyncSec: Boolean(sec),
          outVisible: Boolean(out && !out.hidden),
          inVisible: Boolean(inn && !inn.hidden),
        };
      })()`).catch(() => null);
      if (readyState && readyState.hasChrome && (readyState.outVisible || readyState.inVisible)) break;
      await sleep(250);
    }
    if (!readyState || !readyState.hasChrome) {
      throw new Error('Timed out waiting for extension options page (#sync) to initialize.');
    }

    // Check existing session
    const existingAuth = await evalInTarget(cdp, sid, `new Promise((r) => chrome.storage.local.get(['learnAuth'], (d) => r(d.learnAuth || null)))`);
    if (existingAuth && existingAuth.email) {
      registerSecret(existingAuth.email);
      if (existingAuth.refreshToken) registerSecret(existingAuth.refreshToken);
      if (existingAuth.accessToken) registerSecret(existingAuth.accessToken);
      if (existingAuth.email.toLowerCase() === email.toLowerCase() && !opts.force) {
        if (existingAuth.refreshToken) saveKeySlot(refreshSlotName(flavor), existingAuth.refreshToken);
        const ds = opts.preserveDeepSeek ? await preserveDeepSeekChrome(cdp, sid) : { preserved: false };
        console.log(JSON.stringify({
          ok: true,
          surface: 'chrome',
          mode,
          flavor,
          alreadySignedIn: true,
          maskedEmail: maskEmail(existingAuth.email),
          userIdPrefix: maskUid(existingAuth.userId),
          deepseek: ds,
        }, null, 2));
        return;
      }
      if (existingAuth.email.toLowerCase() !== email.toLowerCase() && !opts.force) {
        throw new Error(`Chrome profile is already signed in as ${maskEmail(existingAuth.email)} (expected ${maskEmail(email)}). Use a clean throwaway profile or pass --force.`);
      }
    }

    // Mode 1: token-seed (zero OTP)
    if (mode === 'token-seed') {
      const { session, backend, rotated } = await refreshSession({ flavor, email });
      await evalInTarget(cdp, sid, `new Promise((resolve) => {
        chrome.storage.local.set(${JSON.stringify({
          learnAuth: session,
          learnUserId: session.userId || '',
        })}, () => resolve(true));
      })`);
      // Reload options#sync and verify UI reflects signed-in state
      await cdp.send('Page.reload', {}, sid);
      let verified = false;
      const vDeadline = Date.now() + 12000;
      while (Date.now() < vDeadline) {
        const st = await evalInTarget(cdp, sid, `(() => {
          const inn = document.getElementById('sync-in');
          const who = document.getElementById('sync-who');
          return { inVisible: Boolean(inn && !inn.hidden), whoLen: (who?.textContent || '').trim().length };
        })()`).catch(() => null);
        if (st && st.inVisible && st.whoLen > 0) { verified = true; break; }
        await sleep(250);
      }
      if (!verified) throw new Error('token-seed wrote learnAuth, but #sync-in did not become visible after reload');
      const ds = opts.preserveDeepSeek ? await preserveDeepSeekChrome(cdp, sid) : { preserved: false };
      console.log(JSON.stringify({
        ok: true,
        surface: 'chrome',
        mode: 'token-seed',
        flavor,
        maskedEmail: maskEmail(session.email),
        userIdPrefix: maskUid(session.userId),
        backendHost: backend.host,
        rotated,
        deepseek: ds,
      }, null, 2));
      return;
    }

    // Mode 2: ui-otp (full real UI via cua-driver + live Gmail OTP)
    const win = findMainWindowForPid(chromeSession.pid);
    const wid = win.window_id;
    const cuaSession = 'verify-auth-chrome';
    cuaTryBringToFront(chromeSession.pid, wid, cuaSession);
    await sleep(300);

    // Ensure #sec-account is visible (in case hash navigation didn't switch)
    const paneCheck = await evalInTarget(cdp, sid, `(() => {
      const sec = document.getElementById('sec-account');
      const emailBlock = document.getElementById('sync-email-block');
      const codeRow = document.getElementById('sync-code-row');
      return {
        accountVisible: Boolean(sec && !sec.hidden),
        emailBlockVisible: Boolean(emailBlock && !emailBlock.hidden),
        codeRowVisible: Boolean(codeRow && !codeRow.hidden),
      };
    })()`);
    if (!paneCheck.accountVisible) {
      await waitAndClickAx({
        pid: chromeSession.pid,
        windowId: wid,
        session: cuaSession,
        query: '账号与数据|账户与数据|Account',
        roles: ['AXButton', 'AXRadioButton', 'AXTab'],
        labelPatterns: [/账号与数据|账户与数据|account/i],
        desc: 'Account sidebar tab',
      });
      await sleep(300);
    }

    // Step 1: Click #btn-sync-email via real cua-driver AX click if email block is hidden
    const emailOpenNow = await evalInTarget(cdp, sid, `Boolean(document.getElementById('sync-email-block') && !document.getElementById('sync-email-block').hidden)`);
    if (!emailOpenNow) {
      await waitAndClickAx({
        pid: chromeSession.pid,
        windowId: wid,
        session: cuaSession,
        query: '或用邮箱登录|邮箱登录|sign in with email|use email',
        roles: ['AXButton'],
        labelPatterns: [/或用邮箱登录|邮箱登录|sign in with email/i],
        desc: '#btn-sync-email',
      });
      await sleep(300);
    }

    // Step 2: Enter email via cua-driver (verify exact DOM value; fallback to React setter if IME/layout alters '+')
    let emailInputMethod = 'cua-type';
    await focusAndTypeAx({
      pid: chromeSession.pid,
      windowId: wid,
      session: cuaSession,
      query: 'you@example.com|邮箱|Email',
      labelPatterns: [/邮箱|email|you@example/i],
      text: email,
      delayMs: 12,
    });
    await sleep(250);
    const emailReadback = await evalInTarget(cdp, sid, `String(document.getElementById('sync-email')?.value || '')`);
    if (emailReadback.trim().toLowerCase() !== email.toLowerCase()) {
      emailInputMethod = 'react-setter-fallback';
      const setRes = await evalInTarget(cdp, sid, reactSetInputExpr('#sync-email', email));
      if (!setRes || !setRes.ok) throw new Error('Failed to populate #sync-email input');
      await sleep(150);
    }

    // Step 3: Snapshot Mail.app codes if Mail.app fallback will be used, record timestamp & click #btn-sync-code
    const mailPreCodes = await prepareMailAppPreSend(opts.otpSource, 'verify-auth-mail', { pid: chromeSession.pid, wid, session: cuaSession });
    const sinceMs = Date.now();
    await waitAndClickAx({
      pid: chromeSession.pid,
      windowId: wid,
      session: cuaSession,
      query: '发送验证码|Send code',
      roles: ['AXButton'],
      exactLabels: ['发送验证码', 'Send code'],
      labelPatterns: [/发送验证码|send code/i],
      desc: '#btn-sync-code',
    });

    // Wait for #sync-code-row to appear (or surface any GoTrue error quickly)
    const codeStepDeadline = Date.now() + 20000;
    let codeRowReady = false;
    while (Date.now() < codeStepDeadline) {
      const st = await evalInTarget(cdp, sid, `({
        codeVisible: Boolean(document.getElementById('sync-code-row') && !document.getElementById('sync-code-row').hidden),
        busy: Boolean(document.getElementById('btn-sync-code')?.disabled),
        status: String(document.getElementById('sync-status')?.textContent || '').trim(),
      })`);
      if (st.codeVisible) { codeRowReady = true; break; }
      if (!st.busy && st.status && /失败|错误|太频繁|限流|无法|error|failed|rate|invalid|limit/i.test(st.status)) {
        throw new Error(`Sending OTP failed in UI: ${scrub(st.status)}`);
      }
      await sleep(300);
    }
    if (!codeRowReady) {
      const stText = await evalInTarget(cdp, sid, `String(document.getElementById('sync-status')?.textContent || '').trim()`).catch(() => '');
      throw new Error(`#sync-code-row did not open after clicking Send code (status=${scrub(stText)})`);
    }

    // Step 4: Poll Gmail CLI (or Mail.app AX fallback) for the live OTP
    const otp = await fetchOtp({
      email,
      sinceMs,
      timeoutSec: opts.timeout,
      pollMs: opts.pollMs,
      otpSource: opts.otpSource,
      mailPreCodes,
      restoreWindow: { pid: chromeSession.pid, wid, session: cuaSession },
    });

    // Step 5: Fill #sync-code via cua-driver (verify exact 6-digit readback)
    let codeInputMethod = 'cua-type';
    await focusAndTypeAx({
      pid: chromeSession.pid,
      windowId: wid,
      session: cuaSession,
      query: '验证码|code',
      labelPatterns: [/验证码|code/i],
      text: otp.code,
      delayMs: 15,
    });
    await sleep(200);
    const codeReadback = await evalInTarget(cdp, sid, `String(document.getElementById('sync-code')?.value || '').trim()`);
    if (codeReadback !== otp.code) {
      codeInputMethod = 'react-setter-fallback';
      const setRes = await evalInTarget(cdp, sid, reactSetInputExpr('#sync-code', otp.code));
      if (!setRes || !setRes.ok) throw new Error('Failed to populate #sync-code input');
      await sleep(150);
    }

    // Step 6: Click #btn-sync-verify ("登录" / "Sign in") via real cua-driver AX click
    await waitAndClickAx({
      pid: chromeSession.pid,
      windowId: wid,
      session: cuaSession,
      query: '登录|Sign in',
      roles: ['AXButton'],
      exactLabels: ['登录', 'Sign in'],
      labelPatterns: [/^(?:登录|sign in)$/i],
      desc: '#btn-sync-verify',
    });

    // Step 7: Wait for #sync-in visible AND chrome.storage.local.learnAuth persisted
    const verifyDeadline = Date.now() + 25000;
    let finalAuth = null;
    while (Date.now() < verifyDeadline) {
      const check = await evalInTarget(cdp, sid, `new Promise((resolve) => {
        const inn = document.getElementById('sync-in');
        const status = String(document.getElementById('sync-status')?.textContent || '').trim();
        const busy = Boolean(document.getElementById('btn-sync-verify')?.disabled);
        chrome.storage.local.get(['learnAuth', 'learnUserId'], (d) => resolve({
          inVisible: Boolean(inn && !inn.hidden),
          status,
          busy,
          learnAuth: d.learnAuth || null,
          learnUserId: d.learnUserId || '',
        }));
      })`);
      if (check.inVisible && check.learnAuth && check.learnAuth.accessToken) {
        finalAuth = check.learnAuth;
        break;
      }
      if (!check.busy && check.status && /不对|过期|失败|错误|invalid|expired|failed|error/i.test(check.status)) {
        throw new Error(`OTP verification failed in UI: ${scrub(check.status)}`);
      }
      await sleep(350);
    }
    if (!finalAuth) {
      const stText = await evalInTarget(cdp, sid, `String(document.getElementById('sync-status')?.textContent || '').trim()`).catch(() => '');
      throw new Error(`Timed out waiting for Chrome signed-in state (#sync-in) after clicking verify (status=${scrub(stText)})`);
    }

    registerSecret(finalAuth.accessToken);
    if (finalAuth.refreshToken) {
      registerSecret(finalAuth.refreshToken);
      saveKeySlot(refreshSlotName(flavor), finalAuth.refreshToken);
    }

    // Give auto-claim a short moment if triggered, then preserve DeepSeek BYOK (BAN-19)
    await sleep(1000);
    const ds = opts.preserveDeepSeek ? await preserveDeepSeekChrome(cdp, sid) : { preserved: false };

    console.log(JSON.stringify({
      ok: true,
      surface: 'chrome',
      mode: 'ui-otp',
      flavor,
      maskedEmail: maskEmail(finalAuth.email || email),
      userIdPrefix: maskUid(finalAuth.userId),
      refreshTokenSaved: Boolean(finalAuth.refreshToken),
      otpSource: otp.source,
      otpElapsedMs: otp.elapsedMs,
      otpAttempts: otp.attempts,
      inputMethods: { email: emailInputMethod, code: codeInputMethod },
      deepseek: ds,
    }, null, 2));
  } finally {
    if (tabId && !opts.keepTab) {
      try { await cdp.send('Target.closeTarget', { targetId: tabId }); } catch {}
      if (chromeSession.mainTabId) {
        try {
          const { sessionId: mSid } = await cdp.send('Target.attachToTarget', { targetId: chromeSession.mainTabId, flatten: true });
          await cdp.send('Page.bringToFront', {}, mSid);
        } catch {}
      }
    }
    cdp.close();
  }
}

// ── Command: login-macos ──────────────────────────────────────────────────────

function findRunningMacApp(flavor, explicitPid) {
  if (explicitPid) return { pid: Number(explicitPid), bundle_id: flavor === 'china' ? 'com.belliedmonkeytranslator.cn' : 'com.belliedmonkeytranslator' };
  const res = cuaCall('list_apps', {});
  const apps = Array.isArray(res.apps) ? res.apps : [];
  const wantBundle = flavor === 'china' ? 'com.belliedmonkeytranslator.cn' : 'com.belliedmonkeytranslator';
  const hit = apps.find((a) => a.running && a.bundle_id === wantBundle)
    || apps.find((a) => a.running && /belliedmonkey/i.test(a.bundle_id || ''));
  if (!hit) {
    throw new Error(`BelliedMonkey Translator macOS App is not running (${wantBundle}). Launch it first (open -n "<APP>").`);
  }
  return hit;
}

async function preserveDeepSeekMac(bridgeUrl) {
  if (!bridgeUrl) return { preserved: false, reason: 'no_mttestbridge' };
  const dsKey = resolveDeepSeekKey();
  if (!dsKey) return { preserved: false, reason: 'no_deepseek_key_in_keys_md' };
  const res = await evalMacBridge(bridgeUrl, `(() => {
    const prov = JSON.parse(localStorage.getItem('mt:provider') || 'null');
    const owner = JSON.parse(localStorage.getItem('mt:apiKeyOwner') || 'null');
    const key = JSON.parse(localStorage.getItem('mt:apiKey') || 'null');
    const model = JSON.parse(localStorage.getItem('mt:apiModel') || 'null');
    const isGrant = /^bmg_/.test(String(key || ''));
    const staleModel = Boolean(model && !/^deepseek/i.test(String(model)));
    if (prov === 'deepseek' && owner === 'deepseek' && key && !isGrant && !staleModel) {
      return JSON.stringify({ preserved: true, restored: false });
    }
    localStorage.setItem('mt:provider', JSON.stringify('deepseek'));
    localStorage.setItem('mt:apiKey', ${JSON.stringify(JSON.stringify(dsKey))});
    localStorage.setItem('mt:apiKeyOwner', JSON.stringify('deepseek'));
    localStorage.setItem('mt:apiBaseUrl', JSON.stringify(''));
    localStorage.setItem('mt:apiModel', JSON.stringify(''));
    localStorage.setItem('mt:engineChosen', JSON.stringify(true));
    return JSON.stringify({ preserved: true, restored: true });
  })()`);
  return typeof res === 'object' ? res : { preserved: true };
}

async function cmdLoginMacos(opts) {
  const flavor = opts.flavor || 'global';
  const mode = opts.mode || 'ui-otp';
  if (!['ui-otp', 'ui-password', 'token-seed'].includes(mode)) {
    fail(`Invalid --mode for login-macos: ${mode} (supported: ui-otp, ui-password, token-seed)`, 2);
  }
  const email = resolveTestEmail(flavor, opts.allowNonPlus);
  const bridgeUrl = await probeMacTestBridge(opts.port);

  // Mode: token-seed (requires MTTestBridge Debug build)
  if (mode === 'token-seed') {
    if (!bridgeUrl) {
      throw new Error('login-macos --mode token-seed requires a running Debug build with MTTestBridge (127.0.0.1:8790–8799, built with ENABLE_INCOMING_NETWORK_CONNECTIONS=YES). Use --mode ui-otp for non-Debug builds.');
    }
    const { session, backend, rotated } = await refreshSession({ flavor, email });
    const seedPayload = {
      learnAuth: session,
      learnUserId: session.userId || '',
      ...(opts.skipFirstrun ? { onboardSeen: 1, listenPacksDone: 1 } : {}),
    };
    const writeJs = `(() => {
      const p = ${JSON.stringify(seedPayload)};
      for (const [k, v] of Object.entries(p)) localStorage.setItem('mt:' + k, JSON.stringify(v));
      if (typeof LearnAuth !== 'undefined' && LearnAuth._reset) LearnAuth._reset();
      return JSON.stringify({ ok: true });
    })()`;
    await evalMacBridge(bridgeUrl, writeJs);
    if (opts.preserveDeepSeek) await preserveDeepSeekMac(bridgeUrl);
    await evalMacBridge(bridgeUrl, `(() => { setTimeout(() => location.reload(), 50); return JSON.stringify({ reloading: true }); })()`);
    await sleep(1500);

    let settled = null;
    const deadline = Date.now() + 20000;
    while (Date.now() < deadline) {
      settled = await evalMacBridge(bridgeUrl, `(() => {
        const so = document.getElementById('signed-out');
        const si = document.getElementById('signed-in');
        const fp = document.getElementById('firstrun-packs');
        return JSON.stringify({
          signedOutHidden: Boolean(so && so.hidden),
          signedInVisible: Boolean(si && !si.hidden),
          packsVisible: Boolean(fp && !fp.hidden),
        });
      })()`).catch(() => null);
      if (settled && settled.signedOutHidden && (settled.signedInVisible || settled.packsVisible)) break;
      await sleep(400);
    }
    if (!settled || !settled.signedOutHidden) {
      throw new Error(`macOS App did not leave #signed-out after token-seed reload (state=${JSON.stringify(settled)})`);
    }
    console.log(JSON.stringify({
      ok: true,
      surface: 'macos',
      mode: 'token-seed',
      flavor,
      maskedEmail: maskEmail(session.email),
      userIdPrefix: maskUid(session.userId),
      backendHost: backend.host,
      rotated,
      screen: settled.signedInVisible ? 'signed-in' : 'firstrun-packs',
    }, null, 2));
    return;
  }

  // Modes: ui-otp / ui-password (real cua-driver AX clicks!)
  const app = findRunningMacApp(flavor, opts.pid);
  const wid = opts.wid ? Number(opts.wid) : findMainWindowForPid(app.pid).window_id;
  const cuaSession = 'verify-auth-macos';
  cuaTryBringToFront(app.pid, wid, cuaSession);
  await sleep(400);

  // Check if already signed in
  if (bridgeUrl) {
    const st = await evalMacBridge(bridgeUrl, `(() => {
      const so = document.getElementById('signed-out');
      const si = document.getElementById('signed-in');
      const fp = document.getElementById('firstrun-packs');
      let auth = null;
      try { auth = JSON.parse(localStorage.getItem('mt:learnAuth') || 'null'); } catch {}
      return JSON.stringify({
        signedOutHidden: Boolean(so && so.hidden),
        signedInVisible: Boolean(si && !si.hidden),
        packsVisible: Boolean(fp && !fp.hidden),
        email: auth && auth.email || '',
        userId: auth && auth.userId || '',
        hasRt: Boolean(auth && auth.refreshToken),
      });
    })()`).catch(() => null);
    if (st && st.signedOutHidden && (st.signedInVisible || st.packsVisible)) {
      if (st.email) registerSecret(st.email);
      const ds = opts.preserveDeepSeek ? await preserveDeepSeekMac(bridgeUrl) : { preserved: false };
      console.log(JSON.stringify({
        ok: true,
        surface: 'macos',
        mode,
        flavor,
        alreadySignedIn: true,
        maskedEmail: maskEmail(st.email),
        userIdPrefix: maskUid(st.userId),
        screen: st.signedInVisible ? 'signed-in' : 'firstrun-packs',
        deepseek: ds,
      }, null, 2));
      return;
    }

    // China cross-border consent checkbox (#xb-box / #xb-check)
    const needXb = await evalMacBridge(bridgeUrl, `JSON.stringify({
      visible: Boolean(document.getElementById('xb-box') && !document.getElementById('xb-box').hidden),
      checked: Boolean(document.getElementById('xb-check')?.checked),
    })`).catch(() => ({ visible: false, checked: false }));
    if (needXb.visible && !needXb.checked) {
      await waitAndClickAx({
        pid: app.pid,
        windowId: wid,
        session: cuaSession,
        roles: ['AXCheckBox'],
        labelPatterns: [/./],
        desc: '#xb-check cross-border consent',
      });
      await sleep(200);
    }
  }

  // Click #btn-signin ("或用邮箱登录" / "Or sign in with email") if #signin-forms is hidden
  const needOpenForms = bridgeUrl
    ? await evalMacBridge(bridgeUrl, `JSON.stringify(Boolean(document.getElementById('signin-forms')?.hidden))`).catch(() => true)
    : true;
  if (needOpenForms) {
    try {
      await waitAndClickAx({
        pid: app.pid,
        windowId: wid,
        session: cuaSession,
        query: '或用邮箱登录|邮箱登录|sign in with email',
        roles: ['AXButton'],
        labelPatterns: [/或用邮箱登录|邮箱登录|sign in with email/i],
        timeoutMs: 6000,
        desc: '#btn-signin',
      });
      await sleep(300);
    } catch (e) {
      if (bridgeUrl) {
        const stillHidden = await evalMacBridge(bridgeUrl, `JSON.stringify(Boolean(document.getElementById('signin-forms')?.hidden))`).catch(() => true);
        if (stillHidden) throw e;
      } else {
        throw e;
      }
    }
  }

  // Fill #email (PIT-18: WKWebView type_text can interleave chars, so prefer verified bridge setter when bridge exists)
  let emailInputMethod = 'cua-type';
  if (bridgeUrl) {
    emailInputMethod = 'bridge-input-event';
    await evalMacBridge(bridgeUrl, `JSON.stringify(${reactSetInputExpr('#email', email)})`);
    await sleep(150);
  } else {
    const typed = await focusAndTypeAx({
      pid: app.pid,
      windowId: wid,
      session: cuaSession,
      query: '邮箱|Email',
      labelPatterns: [/邮箱|email/i],
      text: email,
      delayMs: 25,
    });
    if (!typed.ok) throw new Error('Could not locate #email AXTextField in macOS App');
    await sleep(250);
  }

  let otpResult = null;
  if (mode === 'ui-password') {
    const password = readKeySlot('verify_password');
    if (!password) fail('Missing `verify_password` in .local/keys.md for --mode ui-password');
    await waitAndClickAx({
      pid: app.pid,
      windowId: wid,
      session: cuaSession,
      query: '密码登录|password',
      roles: ['AXButton'],
      labelPatterns: [/密码登录|password/i],
      desc: '#app-use-pw',
    });
    await sleep(300);
    if (bridgeUrl) {
      await evalMacBridge(bridgeUrl, `JSON.stringify(${reactSetInputExpr('#app-pw-email', email)})`);
      await evalMacBridge(bridgeUrl, `JSON.stringify(${reactSetInputExpr('#app-pw', password)})`);
    } else {
      const snap = cuaGetElements({ pid: app.pid, windowId: wid, session: cuaSession });
      const pwField = snap.elements.find((e) => e.element_token && (e.role === 'AXSecureTextField' || /密码|password/i.test(e.label || '')));
      if (!pwField) throw new Error('Could not locate #app-pw secure field');
      cuaCall('click', { element_token: pwField.element_token, session: cuaSession });
      await sleep(150);
      cuaCall('type_text', { pid: app.pid, window_id: wid, text: password, delay_ms: 25, delivery_mode: 'foreground', literal: true, session: cuaSession });
    }
    await sleep(200);
    await waitAndClickAx({
      pid: app.pid,
      windowId: wid,
      session: cuaSession,
      query: '登录|Sign in',
      roles: ['AXButton'],
      exactLabels: ['登录', 'Sign in'],
      labelPatterns: [/^(?:登录|sign in)$/i],
      desc: '#app-pw-login',
    });
  } else {
    // ui-otp: snapshot Mail.app (if needed) -> click #send -> fetch OTP -> fill #code -> click #verify
    const mailPreCodes = await prepareMailAppPreSend(opts.otpSource, 'verify-auth-mail', { pid: app.pid, wid, session: cuaSession });
    const sinceMs = Date.now();
    await waitAndClickAx({
      pid: app.pid,
      windowId: wid,
      session: cuaSession,
      query: '发送验证码|Send code',
      roles: ['AXButton'],
      exactLabels: ['发送验证码', 'Send code'],
      labelPatterns: [/发送验证码|send code/i],
      desc: '#send',
    });

    // Wait for #code-form visible
    const codeFormDeadline = Date.now() + 20000;
    let codeFormOpen = false;
    while (Date.now() < codeFormDeadline) {
      if (bridgeUrl) {
        const cf = await evalMacBridge(bridgeUrl, `JSON.stringify({
          open: Boolean(document.getElementById('code-form') && !document.getElementById('code-form').hidden),
          msg: String(document.getElementById('msg')?.textContent || '').trim(),
        })`).catch(() => ({ open: false, msg: '' }));
        if (cf.open) { codeFormOpen = true; break; }
      } else {
        const snap = cuaGetElements({ pid: app.pid, windowId: wid, session: cuaSession, query: '重新发送|Resend|换一个邮箱' });
        if (snap.elements.length > 0) { codeFormOpen = true; break; }
      }
      await sleep(350);
    }
    if (!codeFormOpen) throw new Error('macOS App #code-form did not appear after clicking Send code');

    otpResult = await fetchOtp({
      email,
      sinceMs,
      timeoutSec: opts.timeout,
      pollMs: opts.pollMs,
      otpSource: opts.otpSource,
      mailPreCodes,
      restoreWindow: { pid: app.pid, wid, session: cuaSession },
    });

    if (bridgeUrl) {
      await evalMacBridge(bridgeUrl, `JSON.stringify(${reactSetInputExpr('#code', otpResult.code)})`);
      await sleep(150);
    } else {
      const typed = await focusAndTypeAx({
        pid: app.pid,
        windowId: wid,
        session: cuaSession,
        query: '验证码|code',
        labelPatterns: [/验证码|code/i],
        text: otpResult.code,
        delayMs: 25,
      });
      if (!typed.ok) throw new Error('Could not locate #code AXTextField in macOS App');
      await sleep(200);
    }

    await waitAndClickAx({
      pid: app.pid,
      windowId: wid,
      session: cuaSession,
      query: '登录|Sign in',
      roles: ['AXButton'],
      exactLabels: ['登录', 'Sign in'],
      labelPatterns: [/^(?:登录|sign in)$/i],
      desc: '#verify',
    });
  }

  // Wait for #signed-out to clear
  const settleDeadline = Date.now() + 25000;
  let finalState = null;
  while (Date.now() < settleDeadline) {
    if (bridgeUrl) {
      const st = await evalMacBridge(bridgeUrl, `(() => {
        const so = document.getElementById('signed-out');
        const si = document.getElementById('signed-in');
        const fp = document.getElementById('firstrun-packs');
        let auth = null;
        try { auth = JSON.parse(localStorage.getItem('mt:learnAuth') || 'null'); } catch {}
        return JSON.stringify({
          signedOutHidden: Boolean(so && so.hidden),
          signedInVisible: Boolean(si && !si.hidden),
          packsVisible: Boolean(fp && !fp.hidden),
          auth,
        });
      })()`).catch(() => null);
      if (st && st.signedOutHidden && (st.signedInVisible || st.packsVisible)) {
        finalState = st;
        break;
      }
    } else {
      const snap = cuaGetElements({ pid: app.pid, windowId: wid, session: cuaSession, query: '开始听译|开始实时字幕|账户与数据|下载语言包|Start' });
      if (snap.elements.length > 0) {
        finalState = { signedOutHidden: true, signedInVisible: true, auth: null };
        break;
      }
    }
    await sleep(450);
  }
  if (!finalState) throw new Error('Timed out waiting for macOS App to leave #signed-out after login');

  let refreshTokenSaved = false;
  if (finalState.auth && finalState.auth.refreshToken) {
    registerSecret(finalState.auth.refreshToken);
    if (finalState.auth.accessToken) registerSecret(finalState.auth.accessToken);
    saveKeySlot(refreshSlotName(flavor), finalState.auth.refreshToken);
    refreshTokenSaved = true;
  }
  await sleep(800);
  const ds = opts.preserveDeepSeek ? await preserveDeepSeekMac(bridgeUrl) : { preserved: false };

  console.log(JSON.stringify({
    ok: true,
    surface: 'macos',
    mode,
    flavor,
    maskedEmail: maskEmail((finalState.auth && finalState.auth.email) || email),
    userIdPrefix: maskUid(finalState.auth && finalState.auth.userId),
    screen: finalState.signedInVisible ? 'signed-in' : 'firstrun-packs',
    refreshTokenSaved,
    ...(otpResult ? { otpSource: otpResult.source, otpElapsedMs: otpResult.elapsedMs, otpAttempts: otpResult.attempts } : {}),
    emailInputMethod,
    bridgeUsed: Boolean(bridgeUrl),
    deepseek: ds,
  }, null, 2));
}

// ── Command: login-iphone ─────────────────────────────────────────────────────

function discoverIphoneUdid(explicitUdid) {
  if (explicitUdid) {
    registerSecret(explicitUdid);
    return { udid: explicitUdid, name: 'iPhone', osVer: '?' };
  }
  const r = spawnSync('xcrun', ['devicectl', 'list', 'devices', '--json-output', '-'], {
    encoding: 'utf8',
    timeout: 20000,
    env: cleanEnv(false),
  });
  if (r.status !== 0) {
    throw new Error(`xcrun devicectl list devices failed: ${scrub((r.stderr || r.error?.message || '').slice(0, 180))}`);
  }
  const parsed = JSON.parse(r.stdout || '{}');
  const devices = (parsed.result?.devices || []).filter((d) =>
    d.hardwareProperties?.platform === 'iOS'
    && d.hardwareProperties?.reality === 'physical'
    && d.connectionProperties?.tunnelState === 'connected'
  );
  if (devices.length === 0) {
    throw new Error('No connected physical iPhone found. Plug in iPhone via USB, unlock, and trust this Mac.');
  }
  const dev = devices[0];
  const udid = dev.hardwareProperties?.udid;
  if (!udid) throw new Error('Connected iPhone reported no UDID');
  registerSecret(udid);
  return {
    udid,
    name: dev.deviceProperties?.name || 'iPhone',
    osVer: dev.deviceProperties?.osVersionNumber || '?',
  };
}

function runTestDrive({ runnerDir, udid, bundle, scriptSteps, xcresultPath, xcTimeoutSec = 120 }) {
  return new Promise((resolve, reject) => {
    if (fs.existsSync(xcresultPath)) fs.rmSync(xcresultPath, { recursive: true, force: true });
    const env = {
      ...cleanEnv(false),
      TEST_RUNNER_MT_TARGET_BUNDLE: bundle,
      TEST_RUNNER_MT_SCRIPT: JSON.stringify(scriptSteps),
    };
    const args = [
      'test-without-building',
      '-project', 'runner/S56Runner.xcodeproj',
      '-scheme', 'S56Runner',
      '-destination', `id=${udid}`,
      '-derivedDataPath', 'dd-runner',
      '-resultBundlePath', xcresultPath,
      '-only-testing:S56UITests/S56UITests/testDrive',
    ];
    const child = spawn('xcodebuild', args, { cwd: runnerDir, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    let timedOut = false;

    const killDiagnose = () => {
      // Prevent xcodebuild's post-exit-74 `devicectl diagnose --timeout 600` hang
      try { spawnSync('pkill', ['-f', 'devicectl diagnose'], { stdio: 'ignore' }); } catch {}
    };

    const timer = setTimeout(() => {
      timedOut = true;
      try { child.kill('SIGTERM'); } catch {}
      setTimeout(() => { try { child.kill('SIGKILL'); } catch {} }, 3000);
      killDiagnose();
    }, xcTimeoutSec * 1000);

    child.stdout.on('data', (d) => {
      const s = d.toString('utf8');
      stdout += s;
      // Abort promptly if xcodebuild triggers post-failure diagnose prompt
      if (/XCTestDriverInterface.*refused|Password:/i.test(s)) {
        killDiagnose();
      }
    });
    child.stderr.on('data', (d) => { stderr += d.toString('utf8'); });

    child.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0) killDiagnose();
      const combined = scrub(stdout + '\n' + stderr);
      if (timedOut) {
        reject(new Error(`xcodebuild testDrive timed out after ${xcTimeoutSec}s`));
        return;
      }
      if (code !== 0) {
        const hint = code === 74
          ? ' (exit 74: check DEVELOPER_DIR matches iPhone DDI, Enable UI Automation is ON, or reboot wedged testmanagerd per features/iphone-app-live.md)'
          : '';
        reject(new Error(`xcodebuild testDrive failed (exit=${code})${hint}: ${combined.slice(-360)}`));
        return;
      }
      resolve({ code, logTail: combined.slice(-600) });
    });
  });
}

async function cmdLoginIphone(opts) {
  const flavor = opts.flavor || 'global';
  const mode = opts.mode || 'ui-otp';
  if (!['ui-otp', 'ui-password'].includes(mode)) {
    fail(`Invalid --mode for login-iphone: ${mode} (supported: ui-otp, ui-password)`, 2);
  }
  const email = resolveTestEmail(flavor, opts.allowNonPlus);
  const bundle = flavor === 'china' ? 'com.belliedmonkeytranslator.cn' : 'com.belliedmonkeytranslator';
  const runnerDir = path.isAbsolute(opts.runnerDir) ? opts.runnerDir : resolveLocalFile(opts.runnerDir);
  if (!fs.existsSync(path.join(runnerDir, 'dd-runner'))) {
    throw new Error(`Missing XCUITest runner dd-runner at ${runnerDir}/dd-runner. Build runner per tools/ios-runner/README.md (or symlink .local/spike into worktree).`);
  }

  const dev = discoverIphoneUdid(opts.udid);
  const outDir = opts.out ? path.resolve(opts.out) : path.join(ROOT, '.local', 'verify-app', `iphone-auth-${Date.now()}`);
  fs.mkdirSync(outDir, { recursive: true });

  const emailLinkPred = "label CONTAINS '用邮箱登录' OR label CONTAINS 'sign in with email' OR label CONTAINS 'Sign in with email'";
  const sendPred = "label == '发送验证码' OR label == 'Send code'";
  const verifyPred = "label == '登录' OR label == 'Sign in'";

  if (mode === 'ui-password') {
    const password = readKeySlot('verify_password');
    if (!password) fail('Missing `verify_password` in .local/keys.md for --mode ui-password');
    const steps = [
      { op: 'launch', s: 4 },
      { op: 'alerts', s: 3 },
      ...(opts.chinaConsent ? [{ op: 'pred', pred: "label CONTAINS '同意' OR label CONTAINS '境外'", swipes: 2 }] : []),
      { op: 'pred', pred: emailLinkPred, swipes: 3 },
      { op: 'wait', s: 1 },
      { op: 'type', value: email, index: 0, clear: true },
      { op: 'pred', pred: "label CONTAINS '密码登录' OR label CONTAINS 'password'", swipes: 2 },
      { op: 'wait', s: 1 },
      { op: 'key', value: password, expectLen: password.length },
      { op: 'pred', pred: verifyPred, swipes: 2 },
      { op: 'wait', s: 6 },
      { op: 'shot', name: 'auth-pw-done' },
      { op: 'dump', tag: 'auth-pw-done' },
    ];
    const xcRes = path.join(outDir, 'ios-auth-pw.xcresult');
    await runTestDrive({ runnerDir, udid: dev.udid, bundle, scriptSteps: steps, xcresultPath: xcRes, xcTimeoutSec: opts.xcTimeout });
    const attDir = path.join(outDir, 'ios-auth-pw-att');
    spawnSync('xcrun', ['xcresulttool', 'export', 'attachments', '--path', xcRes, '--output-path', attDir], { stdio: 'ignore', env: cleanEnv(false) });

    console.log(JSON.stringify({
      ok: true,
      surface: 'iphone',
      mode: 'ui-password',
      flavor,
      device: `${dev.name} (iOS ${dev.osVer}, udid=${maskUdid(dev.udid)})`,
      maskedEmail: maskEmail(email),
      attachmentsDir: attDir,
    }, null, 2));
    return;
  }

  // Two-phase ui-otp:
  //   Phase 1: launch -> tap email link -> type email -> tap Send code (leaves App open on #code-form)
  //   Between: Mac fetches live OTP via Gmail CLI (or Mail.app AX fallback)
  //   Phase 2: activate (DO NOT terminate/launch!) -> type OTP code -> tap Sign in -> wait & shot
  const mailPreCodes = await prepareMailAppPreSend(opts.otpSource, 'verify-auth-mail');
  const sinceMs = Date.now();
  const phase1Steps = [
    { op: 'launch', s: 4 },
    { op: 'alerts', s: 3 },
    ...(opts.chinaConsent ? [{ op: 'pred', pred: "label CONTAINS '同意' OR label CONTAINS '境外'", swipes: 2 }] : []),
    { op: 'pred', pred: emailLinkPred, swipes: 3 },
    { op: 'wait', s: 1 },
    { op: 'type', value: email, index: 0, clear: true },
    { op: 'pred', pred: sendPred, swipes: 2 },
    { op: 'wait', s: 3 },
    { op: 'shot', name: 'auth-phase1-sent' },
  ];
  const xc1 = path.join(outDir, 'ios-auth-phase1.xcresult');
  await runTestDrive({ runnerDir, udid: dev.udid, bundle, scriptSteps: phase1Steps, xcresultPath: xc1, xcTimeoutSec: opts.xcTimeout });

  const otp = await fetchOtp({
    email,
    sinceMs,
    timeoutSec: opts.timeout,
    pollMs: opts.pollMs,
    otpSource: opts.otpSource,
    mailPreCodes,
  });

  const phase2Steps = [
    { op: 'activate', bundle, s: 2 },
    { op: 'type', value: otp.code, index: 0, clear: false },
    { op: 'pred', pred: verifyPred, swipes: 2 },
    { op: 'wait', s: 6 },
    { op: 'shot', name: 'auth-phase2-done' },
    { op: 'dump', tag: 'auth-phase2-done' },
  ];
  const xc2 = path.join(outDir, 'ios-auth-phase2.xcresult');
  await runTestDrive({ runnerDir, udid: dev.udid, bundle, scriptSteps: phase2Steps, xcresultPath: xc2, xcTimeoutSec: opts.xcTimeout });

  const att1 = path.join(outDir, 'ios-auth-phase1-att');
  const att2 = path.join(outDir, 'ios-auth-phase2-att');
  spawnSync('xcrun', ['xcresulttool', 'export', 'attachments', '--path', xc1, '--output-path', att1], { stdio: 'ignore', env: cleanEnv(false) });
  spawnSync('xcrun', ['xcresulttool', 'export', 'attachments', '--path', xc2, '--output-path', att2], { stdio: 'ignore', env: cleanEnv(false) });

  console.log(JSON.stringify({
    ok: true,
    surface: 'iphone',
    mode: 'ui-otp',
    flavor,
    device: `${dev.name} (iOS ${dev.osVer}, udid=${maskUdid(dev.udid)})`,
    maskedEmail: maskEmail(email),
    otpSource: otp.source,
    otpElapsedMs: otp.elapsedMs,
    otpAttempts: otp.attempts,
    attachmentsDir: att2,
  }, null, 2));
}

// ── CLI argument parsing ──────────────────────────────────────────────────────

function parseArgs(argv) {
  const cmd = argv[0];
  if (!cmd || cmd === '-h' || cmd === '--help') { usage(); process.exit(0); }
  const opts = {
    cmd,
    out: null,
    flavor: 'global',
    flavorExplicit: false,
    mode: null,
    otpSource: 'auto',
    since: null,
    timeout: 90,
    pollMs: 3000,
    xcTimeout: 120,
    raw: false,
    json: false,
    keepTab: false,
    force: false,
    preserveDeepSeek: true,
    skipFirstrun: false,
    allowNonPlus: false,
    chinaConsent: false,
    pid: null,
    wid: null,
    port: null,
    udid: null,
    runnerDir: '.local/spike/S6',
  };
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-h' || a === '--help') { usage(); process.exit(0); }
    else if (a === '--out') opts.out = path.resolve(argv[++i]);
    else if (a === '--flavor') { opts.flavor = argv[++i] || 'global'; opts.flavorExplicit = true; }
    else if (a === '--mode') opts.mode = argv[++i];
    else if (a === '--otp-source') opts.otpSource = argv[++i] || 'auto';
    else if (a === '--since') opts.since = argv[++i];
    else if (a === '--timeout') opts.timeout = Number(argv[++i]) || 90;
    else if (a === '--poll-ms') opts.pollMs = Number(argv[++i]) || 3000;
    else if (a === '--xc-timeout') opts.xcTimeout = Number(argv[++i]) || 120;
    else if (a === '--raw') opts.raw = true;
    else if (a === '--json') opts.json = true;
    else if (a === '--keep-tab') opts.keepTab = true;
    else if (a === '--force') opts.force = true;
    else if (a === '--preserve-deepseek') opts.preserveDeepSeek = true;
    else if (a === '--no-preserve-deepseek') opts.preserveDeepSeek = false;
    else if (a === '--skip-firstrun') opts.skipFirstrun = true;
    else if (a === '--allow-non-plus') opts.allowNonPlus = true;
    else if (a === '--china-consent') opts.chinaConsent = true;
    else if (a === '--pid') opts.pid = argv[++i];
    else if (a === '--wid') opts.wid = argv[++i];
    else if (a === '--port') opts.port = argv[++i];
    else if (a === '--udid') opts.udid = argv[++i];
    else if (a === '--runner-dir') opts.runnerDir = argv[++i];
    else fail(`Unknown argument: ${a}`, 2);
  }
  if (!['global', 'china'].includes(opts.flavor)) fail(`Invalid --flavor: ${opts.flavor}`, 2);
  if (!['auto', 'gmail', 'mail-app'].includes(opts.otpSource)) {
    fail(`Invalid --otp-source: ${opts.otpSource} (supported: auto, gmail, mail-app)`, 2);
  }
  return opts;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.cmd === 'status') await cmdStatus(opts);
  else if (opts.cmd === 'fetch-otp') await cmdFetchOtp(opts);
  else if (opts.cmd === 'refresh-session') await cmdRefreshSession(opts);
  else if (opts.cmd === 'login-chrome') await cmdLoginChrome(opts);
  else if (opts.cmd === 'login-macos') await cmdLoginMacos(opts);
  else if (opts.cmd === 'login-iphone') await cmdLoginIphone(opts);
  else { usage(); process.exit(2); }
}

export {
  maskEmail,
  maskUdid,
  maskUid,
  registerSecret,
  scrub,
  stripHtml,
  sanitizeForOtpSearch,
  isYyyyMmDd,
  extractOtpFromText,
  extractMailAppOtpCodes,
  pickFreshMailAppOtp,
  resolveOtpSourceOrder,
  parseArgs,
};

function isDirectRun() {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(process.argv[1]) === SCRIPT_REAL;
  } catch {
    return false;
  }
}

if (isDirectRun()) {
  main().catch((err) => {
    fail(err && err.message ? err.message : String(err), 1);
  });
}
