// src/app/mac-update.js — 国际版 Mac 直装 DMG 轻量版本检查（BEL-424 · domain-design §10.11）。
//
// 职责：
//   · 仅当宿主注入 `window.__mtDistributionChannel === 'direct'` 且非中国 flavor 时生效；
//     Mac App Store、iOS / iPadOS 与中国版一律视为 unsupported，永不发任何请求。
//   · 只对静态公开清单 `https://belliedmonkey.cc/mac-latest.json` 发无认证 GET
//     （`credentials: 'omit', cache: 'no-store'`，无 query、无 Cookie、无账号/安装 ID）。
//   · 严格校验 semver 与 HTTPS 白名单主机（belliedmonkey.cc / github.com），绝不静默下载或安装。
//   · 维护进程内共享状态（Home 横幅与设置页「关于 → 版本」共享同一份状态与单飞锁）。

import Registry from '../lib/registry.js';

export const MAC_LATEST_URL = 'https://belliedmonkey.cc/mac-latest.json';
export const MAC_DOWNLOAD_URL = 'https://belliedmonkey.cc/download/mac';
export const MAC_RELEASES_URL = 'https://github.com/belliedmonkey/belliedmonkey-translator/releases';

export const CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;
export const FETCH_TIMEOUT_MS = 10000;

export const STORAGE_KEYS = Object.freeze({
  auto: 'mt:macUpdateAuto',
  checkedAt: 'mt:macUpdateCheckedAt',
  dismissed: 'mt:macUpdateDismissed',
});

const ALLOWED_HOSTS = new Set(['belliedmonkey.cc', 'github.com']);
const SEMVER_RE = /^\d+\.\d+\.\d+$/;
const MIN_OS_RE = /^\d+\.\d+(\.\d+)?$/;
const SHA256_RE = /^[0-9a-f]{64}$/i;

function defaultWin() {
  return typeof window !== 'undefined' ? window : null;
}

function defaultStorage() {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch (_) {
    return null;
  }
}

function readKey(storage, key) {
  const s = storage !== undefined ? storage : defaultStorage();
  if (!s || typeof s.getItem !== 'function') return null;
  try { return s.getItem(key); } catch (_) { return null; }
}

function writeKey(storage, key, value) {
  const s = storage !== undefined ? storage : defaultStorage();
  if (!s || typeof s.setItem !== 'function') return false;
  try { s.setItem(key, String(value)); return true; } catch (_) { return false; }
}

export function isDirectMacUpdateSupported(opts) {
  const o = opts || {};
  const flavor = o.flavor !== undefined ? o.flavor : Registry.flavor();
  if (flavor === 'china') return false;
  if (o.directDist !== undefined) return !!o.directDist;
  const g = o.win !== undefined ? o.win : defaultWin();
  return !!(g && g.__mtDistributionChannel === 'direct');
}

export function parseSemver(raw) {
  const s = String(raw || '').trim().replace(/^v/i, '');
  if (!SEMVER_RE.test(s)) return null;
  return s.split('.').map((n) => Number(n));
}

export function compareSemver(a, b) {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) return 0;
  for (let i = 0; i < 3; i++) {
    if (pa[i] !== pb[i]) return pa[i] < pb[i] ? -1 : 1;
  }
  return 0;
}

function isAllowedHttpsUrl(raw) {
  try {
    const u = new URL(String(raw || '').trim());
    if (u.protocol !== 'https:') return false;
    return ALLOWED_HOSTS.has(String(u.hostname || '').toLowerCase());
  } catch (_) {
    return false;
  }
}

export function validateManifest(obj) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
  const version = typeof obj.version === 'string' ? obj.version.trim() : '';
  if (!SEMVER_RE.test(version)) return null;

  const downloadUrl = typeof obj.downloadUrl === 'string' ? obj.downloadUrl.trim() : '';
  if (!isAllowedHttpsUrl(downloadUrl)) return null;

  let notesUrl = MAC_RELEASES_URL;
  if (obj.notesUrl !== undefined && obj.notesUrl !== null && obj.notesUrl !== '') {
    if (typeof obj.notesUrl !== 'string' || !isAllowedHttpsUrl(obj.notesUrl)) return null;
    notesUrl = obj.notesUrl.trim();
  }

  let minOs = '';
  if (obj.minOs !== undefined && obj.minOs !== null && obj.minOs !== '') {
    if (typeof obj.minOs !== 'string' || !MIN_OS_RE.test(obj.minOs.trim())) return null;
    minOs = obj.minOs.trim();
  }

  let sha256 = '';
  if (obj.sha256 !== undefined && obj.sha256 !== null && obj.sha256 !== '') {
    if (typeof obj.sha256 !== 'string' || !SHA256_RE.test(obj.sha256.trim())) return null;
    sha256 = obj.sha256.trim().toLowerCase();
  }

  const publishedAt = typeof obj.publishedAt === 'string' ? obj.publishedAt.trim() : '';
  return { version, downloadUrl, notesUrl, minOs, sha256, publishedAt };
}

export function isAutoCheckEnabled(storage) {
  const v = readKey(storage, STORAGE_KEYS.auto);
  return v !== '0' && v !== 'false';
}

export function setAutoCheckEnabled(storage, enabled) {
  return writeKey(storage, STORAGE_KEYS.auto, enabled ? '1' : '0');
}

export function getLastCheckedAt(storage) {
  const raw = readKey(storage, STORAGE_KEYS.checkedAt);
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

export function setLastCheckedAt(storage, ts) {
  const n = Number(ts);
  if (!Number.isFinite(n) || n <= 0) return false;
  return writeKey(storage, STORAGE_KEYS.checkedAt, Math.floor(n));
}

export function getDismissedVersion(storage) {
  return String(readKey(storage, STORAGE_KEYS.dismissed) || '').trim();
}

export function dismissVersion(storage, ver) {
  const clean = String(ver || '').trim();
  if (!clean) return false;
  return writeKey(storage, STORAGE_KEYS.dismissed, clean);
}

export function isVersionDismissed(storage, ver) {
  const clean = String(ver || '').trim();
  return !!clean && getDismissedVersion(storage) === clean;
}

export function shouldRunStartupCheck(opts) {
  const o = opts || {};
  if (!isDirectMacUpdateSupported(o)) return false;
  if (!isAutoCheckEnabled(o.storage)) return false;
  const now = Number.isFinite(o.now) ? o.now : Date.now();
  const intervalMs = Number.isFinite(o.intervalMs) && o.intervalMs >= 0
    ? o.intervalMs
    : CHECK_INTERVAL_MS;
  const last = getLastCheckedAt(o.storage);
  if (last > 0 && now - last < intervalMs) return false;
  return true;
}

export async function checkForUpdate(opts) {
  const o = opts || {};
  if (!isDirectMacUpdateSupported(o)) {
    return { status: 'unsupported' };
  }
  const currentVersion = String(
    o.currentVersion !== undefined ? o.currentVersion : (Registry.version() || '')
  ).trim().replace(/^v/i, '');
  const fetchFn = typeof o.fetchImpl === 'function'
    ? o.fetchImpl
    : (typeof fetch === 'function' ? fetch : null);
  if (!fetchFn) {
    return { status: 'error', code: 'network', httpStatus: 0, currentVersion };
  }
  const targetUrl = String(o.url || MAC_LATEST_URL);
  const timeoutMs = Number.isFinite(o.timeoutMs) && o.timeoutMs > 0
    ? o.timeoutMs
    : FETCH_TIMEOUT_MS;
  const now = Number.isFinite(o.now) ? o.now : Date.now();

  let aborted = false;
  const ac = typeof AbortController === 'function' ? new AbortController() : null;
  let timer = null;
  if (ac && timeoutMs > 0) {
    timer = setTimeout(() => {
      aborted = true;
      try { ac.abort(); } catch (_) {}
    }, timeoutMs);
  }

  let res;
  try {
    const reqInit = {
      method: 'GET',
      credentials: 'omit',
      cache: 'no-store',
    };
    if (ac) reqInit.signal = ac.signal;
    res = await fetchFn(targetUrl, reqInit);
  } catch (err) {
    const isTimeout = aborted || !!(err && err.name === 'AbortError');
    return {
      status: 'error',
      code: isTimeout ? 'timeout' : 'network',
      httpStatus: 0,
      currentVersion,
    };
  } finally {
    if (timer !== null) clearTimeout(timer);
  }

  if (!res || !res.ok) {
    return {
      status: 'error',
      code: 'http',
      httpStatus: (res && Number.isFinite(res.status)) ? res.status : 0,
      currentVersion,
    };
  }

  let data;
  try {
    data = await res.json();
  } catch (_) {
    return { status: 'error', code: 'invalid_manifest', httpStatus: res.status || 200, currentVersion };
  }

  const manifest = validateManifest(data);
  if (!manifest) {
    return { status: 'error', code: 'invalid_manifest', httpStatus: res.status || 200, currentVersion };
  }

  setLastCheckedAt(o.storage, now);

  if (compareSemver(currentVersion, manifest.version) < 0) {
    return {
      status: 'update_available',
      currentVersion,
      latestVersion: manifest.version,
      manifest,
      dismissed: isVersionDismissed(o.storage, manifest.version),
    };
  }
  return {
    status: 'up_to_date',
    currentVersion,
    latestVersion: manifest.version,
    manifest,
    dismissed: false,
  };
}

// ── 进程内共享状态与单飞锁（首页横幅 ↔ 设置页版本区同源） ─────────────────

const IDLE_STATE = Object.freeze({
  status: 'idle',
  currentVersion: '',
  latestVersion: '',
  manifest: null,
  code: '',
  httpStatus: 0,
  dismissed: false,
});

let currentState = IDLE_STATE;
let inflight = null;
let inflightManual = false;
const listeners = new Set();

function emit(next) {
  currentState = Object.freeze(Object.assign({}, IDLE_STATE, next || {}));
  for (const fn of [...listeners]) {
    try { fn(currentState); } catch (_) {}
  }
  return currentState;
}

export function getUpdateState() {
  return currentState;
}

export function subscribeUpdateState(fn) {
  if (typeof fn !== 'function') return () => {};
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

export async function runManualCheck(opts) {
  const o = opts || {};
  if (!isDirectMacUpdateSupported(o)) {
    return { status: 'unsupported' };
  }
  if (inflight) {
    if (!inflightManual) {
      inflightManual = true;
      emit({
        status: 'checking',
        currentVersion: String(o.currentVersion !== undefined ? o.currentVersion : (Registry.version() || '')),
        latestVersion: currentState.latestVersion,
        manifest: currentState.manifest,
        dismissed: currentState.dismissed,
      });
    }
    return inflight;
  }
  inflightManual = true;
  emit({
    status: 'checking',
    currentVersion: String(o.currentVersion !== undefined ? o.currentVersion : (Registry.version() || '')),
    latestVersion: currentState.latestVersion,
    manifest: currentState.manifest,
    dismissed: currentState.dismissed,
  });
  const p = checkForUpdate(o).then((res) => {
    emit(res);
    return res;
  }).finally(() => {
    if (inflight === p) {
      inflight = null;
      inflightManual = false;
    }
  });
  inflight = p;
  return p;
}

export async function runStartupCheck(opts) {
  const o = opts || {};
  if (!shouldRunStartupCheck(o)) return null;
  if (inflight) return null;
  inflightManual = false;
  const p = checkForUpdate(o).then((res) => {
    // 启动静默检查失败不打扰用户；若在途被用户点击「检查更新」升级为手动检查，则完整回显。
    if (inflightManual || (res && (res.status === 'update_available' || res.status === 'up_to_date'))) {
      emit(res);
    }
    return res;
  }).catch(() => null).finally(() => {
    if (inflight === p) {
      inflight = null;
      inflightManual = false;
    }
  });
  inflight = p;
  return p;
}

export function dismissCurrentUpdate(storage) {
  const ver = currentState.latestVersion;
  if (!ver) return false;
  dismissVersion(storage, ver);
  emit(Object.assign({}, currentState, { dismissed: true }));
  return true;
}

export function formatUpdateStatus(state, translate) {
  const s = state || IDLE_STATE;
  const t = typeof translate === 'function' ? translate : (_k, fb) => fb;
  if (s.status === 'checking') {
    return t('mac_update_checking', '正在检查更新…');
  }
  if (s.status === 'up_to_date') {
    const v = s.currentVersion || s.latestVersion || '';
    return t('mac_update_up_to_date', '当前已是最新版本（v{v}）').replace('{v}', v);
  }
  if (s.status === 'update_available') {
    const v = s.latestVersion || '';
    return t('mac_update_available', '发现新版本 v{v}').replace('{v}', v);
  }
  if (s.status === 'error') {
    if (s.code === 'timeout') {
      return t('mac_update_err_timeout', '检查更新超时，请稍后重试。');
    }
    if (s.code === 'http') {
      return t('mac_update_err_http', '检查更新失败（HTTP {code}），请稍后重试。')
        .replace('{code}', String(s.httpStatus || 0));
    }
    if (s.code === 'invalid_manifest') {
      return t('mac_update_err_invalid', '版本清单格式异常，请稍后重试。');
    }
    return t('mac_update_err_network', '连不上更新服务器，检查网络后重试。');
  }
  return '';
}

export function resetUpdateStateForTest() {
  inflight = null;
  inflightManual = false;
  currentState = IDLE_STATE;
  listeners.clear();
}
