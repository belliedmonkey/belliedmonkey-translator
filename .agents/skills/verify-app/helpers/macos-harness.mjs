#!/usr/bin/env node
// .agents/skills/verify-app/helpers/macos-harness.mjs
// Isolated lifecycle & driving harness for BelliedMonkey Translator macOS App verification.
// Eliminates repeated manual boilerplate around:
//   - Byte-exact MD5 freshness verification against dist-app/ (REL-06 / #536)
//   - Launching an exact .app bundle, locating its PID / main <WID>, and probing MTTestBridge (8790–8799)
//   - Fault-tolerant bring_to_front (ignoring `partial` status when auxiliary windows exist) + AX hydration
//   - Automated login via auth-helper.mjs login-macos (BAN-21 zero plaintext secrets)
//   - Standard 3-breakpoint resizing (wide-mac 1040×780, wide-ipad 820×760, narrow 420×820)
//   - Element-token click with Retina screenshot-scale foreground pointer fallback
//   - Verified PID teardown, LaunchServices/pluginkit ghost cleanup (lsregister -u), and SUP-08 mute restore

import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  appendInputEvent,
  classifyBridgeExpression,
  hashSettingsObject,
} from './verify-admission.mjs';

const SCRIPT_REAL = fs.realpathSync(fileURLToPath(import.meta.url));
const ROOT = path.resolve(path.dirname(SCRIPT_REAL), '../../../..');
const LSREGISTER = '/System/Library/Frameworks/CoreServices.framework/Versions/Current/Frameworks/LaunchServices.framework/Versions/Current/Support/lsregister';

const BREAKPOINTS = Object.freeze({
  'wide-mac': Object.freeze({ name: 'wide-mac', width: 1040, height: 780, label: 'wide-mac-1040x780' }),
  'wide-ipad': Object.freeze({ name: 'wide-ipad', width: 820, height: 760, label: 'wide-ipad-820x760' }),
  narrow: Object.freeze({ name: 'narrow', width: 420, height: 820, label: 'narrow-420x820' }),
});

// ── Secret scrubbing (BAN-21) ─────────────────────────────────────────────────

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
  console.error(`macos-harness error: ${scrub(msg)}`);
  process.exit(code);
}

// ── Help & CLI parsing ────────────────────────────────────────────────────────

function usage() {
  console.log(`Usage:
  macos-harness.mjs start              --out <dir> [--app <path>] [--flavor global|china] [--auth none|ui-otp|ui-password|token-seed] [--otp-source auto|gmail|mail-app] [--skip-firstrun] [--no-preserve-deepseek] [--allow-non-plus] [--skip-freshness] [--unmute] [--volume 35] [--window-size 1040,780] [--session verify-mac]
  macos-harness.mjs status             --out <dir>
  macos-harness.mjs resize             --out <dir> (--preset wide-mac|wide-ipad|narrow | --width <w> --height <h>) [--x <x>] [--y <y>] [--screenshot <path>] [--delay-ms 450]
  macos-harness.mjs sweep-breakpoints  --out <dir> [--presets wide-mac,wide-ipad,narrow] [--x <x>] [--y <y>] [--delay-ms 500]
  macos-harness.mjs click              --out <dir> (--token <snap:row> | --query <ax-query> [--roles <r1,r2>] | --selector <css> | --x <n> --y <n> [--logical]) [--delivery auto|background|foreground] [--screenshot-out <png>]
  macos-harness.mjs eval               --out <dir> (--js <expr> | --file <path>) [--readonly]
  macos-harness.mjs stop               --out <dir> [--keep-app] [--no-mute-restore]

Presets:
  wide-mac   1040x780  (macOS wide pointer layout, >= 720px)
  wide-ipad   820x760  (iPad wide touch layout, >= 720px)
  narrow      420x820  (narrow single-column layout, < 720px)

Notes:
  - Always prefix with \`env -u NODE_OPTIONS\` (PIT-28).
  - start verifies Main.html/Script.js/Style.css byte-exact MD5 freshness against dist-app/ unless --skip-freshness is passed.
  - start probes MTTestBridge (127.0.0.1:8790-8799) and calls bring_to_front tolerantly (ignoring \`partial\` when auxiliary windows exist).
  - click supports AX element_token and automatic Retina screenshot-scale foreground pointer fallback (solving AXPress focus ring & coordinate drift).
  - stop terminates ONLY the launched PID verified via ps cmdline, runs \`lsregister -u\` on temporary build bundles, restores host mute (volume 88 + muted=true, SUP-08), and preserves all artifacts in --out.`);
}

function parseWindowSize(raw) {
  const m = /^\s*(\d+)\s*[,xX]\s*(\d+)\s*$/.exec(String(raw || ''));
  if (!m) return null;
  const width = Number(m[1]);
  const height = Number(m[2]);
  if (!Number.isFinite(width) || !Number.isFinite(height) || width < 100 || height < 100) return null;
  return { width, height };
}

function parseArgs(argv) {
  const cmd = argv[0];
  if (!cmd || cmd === '-h' || cmd === '--help') return { help: true, cmd: cmd || '' };
  const opts = {
    cmd,
    out: null,
    app: null,
    flavor: 'global',
    auth: 'none',
    otpSource: 'auto',
    skipFirstrun: false,
    preserveDeepSeek: true,
    allowNonPlus: false,
    skipFreshness: false,
    unmute: false,
    volume: 35,
    windowSize: null,
    session: 'verify-mac',
    preset: null,
    presets: ['wide-mac', 'wide-ipad', 'narrow'],
    width: null,
    height: null,
    x: null,
    y: null,
    screenshot: null,
    screenshotOut: null,
    delayMs: 450,
    token: null,
    query: null,
    roles: null,
    selector: null,
    logical: false,
    delivery: 'auto',
    js: null,
    file: null,
    readonly: false,
    keepApp: false,
    noMuteRestore: false,
  };
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-h' || a === '--help') return { help: true, cmd };
    else if (a === '--out') opts.out = path.resolve(argv[++i] || '');
    else if (a === '--app') opts.app = path.resolve(argv[++i] || '');
    else if (a === '--flavor') opts.flavor = argv[++i] || 'global';
    else if (a === '--auth') opts.auth = argv[++i] || 'none';
    else if (a === '--otp-source') opts.otpSource = argv[++i] || 'auto';
    else if (a === '--skip-firstrun') opts.skipFirstrun = true;
    else if (a === '--no-preserve-deepseek') opts.preserveDeepSeek = false;
    else if (a === '--preserve-deepseek') opts.preserveDeepSeek = true;
    else if (a === '--allow-non-plus') opts.allowNonPlus = true;
    else if (a === '--skip-freshness') opts.skipFreshness = true;
    else if (a === '--unmute') opts.unmute = true;
    else if (a === '--volume') opts.volume = Number(argv[++i]);
    else if (a === '--window-size') opts.windowSize = argv[++i] || '';
    else if (a === '--session') opts.session = argv[++i] || 'verify-mac';
    else if (a === '--preset') opts.preset = argv[++i] || '';
    else if (a === '--presets') opts.presets = String(argv[++i] || '').split(',').map((s) => s.trim()).filter(Boolean);
    else if (a === '--width') opts.width = Number(argv[++i]);
    else if (a === '--height') opts.height = Number(argv[++i]);
    else if (a === '--x') opts.x = Number(argv[++i]);
    else if (a === '--y') opts.y = Number(argv[++i]);
    else if (a === '--screenshot') opts.screenshot = path.resolve(argv[++i] || '');
    else if (a === '--screenshot-out') opts.screenshotOut = path.resolve(argv[++i] || '');
    else if (a === '--delay-ms') opts.delayMs = Number(argv[++i]);
    else if (a === '--token') opts.token = argv[++i] || '';
    else if (a === '--query') opts.query = argv[++i] || '';
    else if (a === '--roles') opts.roles = String(argv[++i] || '').split(',').map((s) => s.trim()).filter(Boolean);
    else if (a === '--selector') opts.selector = argv[++i] || '';
    else if (a === '--logical') opts.logical = true;
    else if (a === '--delivery') opts.delivery = argv[++i] || 'auto';
    else if (a === '--js') opts.js = argv[++i] ?? '';
    else if (a === '--file') opts.file = path.resolve(argv[++i] || '');
    else if (a === '--readonly') opts.readonly = true;
    else if (a === '--keep-app') opts.keepApp = true;
    else if (a === '--no-mute-restore') opts.noMuteRestore = true;
    else throw new Error(`Unknown argument: ${a}`);
  }

  const validCmds = new Set(['start', 'status', 'resize', 'sweep-breakpoints', 'click', 'eval', 'stop']);
  if (!validCmds.has(cmd)) throw new Error(`Unknown command: ${cmd}`);
  if (!opts.out) throw new Error('Missing required --out <dir>');
  if (!['global', 'china'].includes(opts.flavor)) throw new Error(`Invalid --flavor: ${opts.flavor}`);
  if (!['none', 'ui-otp', 'ui-password', 'token-seed'].includes(opts.auth)) {
    throw new Error(`Invalid --auth: ${opts.auth} (supported: none, ui-otp, ui-password, token-seed)`);
  }
  if (!['auto', 'gmail', 'mail-app'].includes(opts.otpSource)) {
    throw new Error(`Invalid --otp-source: ${opts.otpSource}`);
  }
  if (!['auto', 'background', 'foreground'].includes(opts.delivery)) {
    throw new Error(`Invalid --delivery: ${opts.delivery} (supported: auto, background, foreground)`);
  }
  if (opts.cmd === 'click' && opts.token && opts.delivery === 'foreground') {
    throw new Error('--token uses AX element_token and cannot combine with --delivery foreground; pass --query "<label>" --delivery foreground or --selector "<css>" instead.');
  }
  if (opts.windowSize && !parseWindowSize(opts.windowSize)) {
    throw new Error(`Invalid --window-size: ${opts.windowSize} (expected W,H e.g. 1040,780)`);
  }
  if (cmd === 'resize') {
    if (opts.preset) {
      if (!BREAKPOINTS[opts.preset]) throw new Error(`Invalid --preset: ${opts.preset} (supported: ${Object.keys(BREAKPOINTS).join(', ')})`);
    } else if (!Number.isFinite(opts.width) || !Number.isFinite(opts.height) || opts.width < 100 || opts.height < 100) {
      throw new Error('resize requires --preset <name> or valid --width <w> --height <h>');
    }
  }
  if (cmd === 'sweep-breakpoints') {
    if (!opts.presets.length) throw new Error('sweep-breakpoints requires at least one preset');
    for (const p of opts.presets) {
      if (!BREAKPOINTS[p]) throw new Error(`Invalid preset in --presets: ${p}`);
    }
  }
  if (cmd === 'click') {
    const hasCoords = opts.x !== null && opts.y !== null && Number.isFinite(opts.x) && Number.isFinite(opts.y);
    if (!opts.token && !opts.query && !opts.selector && !hasCoords) {
      throw new Error('click requires one of --token, --query, --selector, or --x <n> --y <n>');
    }
  }
  if (cmd === 'eval' && opts.js === null && !opts.file) {
    throw new Error('eval requires --js <expr> or --file <path>');
  }
  return opts;
}

// ── Env & process helpers (PIT-28 / DEV-20) ───────────────────────────────────

function cleanEnv() {
  const env = { ...process.env };
  for (const k of ['NODE_OPTIONS', 'http_proxy', 'https_proxy', 'HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'all_proxy', 'NODE_USE_ENV_PROXY']) {
    delete env[k];
  }
  const existingNoProxy = String(env.NO_PROXY || '').split(',').map((s) => s.trim()).filter(Boolean);
  for (const h of ['127.0.0.1', 'localhost']) {
    if (!existingNoProxy.includes(h)) existingNoProxy.push(h);
  }
  env.NO_PROXY = existingNoProxy.join(',');
  return env;
}

function keepLoopbackDirect() {
  delete process.env.NODE_OPTIONS;
  delete process.env.NODE_USE_ENV_PROXY;
  const parts = String(process.env.NO_PROXY || '').split(',').map((s) => s.trim()).filter(Boolean);
  for (const h of ['127.0.0.1', 'localhost']) {
    if (!parts.includes(h)) parts.push(h);
  }
  process.env.NO_PROXY = parts.join(',');
}

function runCmd(cmd, args, timeout = 12000) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', timeout, env: cleanEnv() });
  return {
    ok: r.status === 0,
    status: r.status,
    stdout: (r.stdout || '').trim(),
    stderr: (r.stderr || '').trim(),
    error: r.error ? r.error.message : null,
  };
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function isPidAlive(pid) {
  if (!pid || !Number.isInteger(pid)) return false;
  try { process.kill(pid, 0); return true; } catch { return false; }
}

function pidCommand(pid) {
  if (!pid) return '';
  const r = runCmd('ps', ['-p', String(pid), '-o', 'command='], 4000);
  return r.ok ? r.stdout : '';
}

function listProcesses() {
  const r = runCmd('ps', ['-ax', '-o', 'pid=,command='], 5000);
  if (!r.ok) return [];
  const out = [];
  for (const line of r.stdout.split('\n')) {
    const m = /^\s*(\d+)\s+(.*)$/.exec(line);
    if (m) out.push({ pid: Number(m[1]), command: m[2] });
  }
  return out;
}

// ── Bundle discovery, MD5 freshness & LaunchServices helpers ──────────────────

function resolveDefaultAppPath(root, flavor = 'global') {
  const ddDirs = flavor === 'china'
    ? ['.local/mac-verify-dd-china', '.local/mac-debug-dd-china']
    : ['.local/mac-verify-dd', '.local/mac-debug-dd'];
  const names = flavor === 'china'
    ? ['BelliedMonkey Translator CN.app', '大肚猴翻译.app', 'BelliedMonkey Translator.app']
    : ['BelliedMonkey Translator.app'];
  for (const dd of ddDirs) {
    for (const cfg of ['Debug', 'Release']) {
      for (const name of names) {
        const candidate = path.join(root, dd, 'Build/Products', cfg, name);
        if (fs.existsSync(candidate)) return candidate;
      }
    }
  }
  return null;
}

function md5File(filePath) {
  return crypto.createHash('md5').update(fs.readFileSync(filePath)).digest('hex');
}

function checkMacAppFreshness({ root, appPath, flavor = 'global' }) {
  const distAppName = flavor === 'china' ? 'dist-app-china' : 'dist-app';
  const distAppDir = path.join(root, distAppName);
  const macResDir = path.join(appPath, 'Contents/Resources');
  const pairs = [
    ['Main.html', path.join(macResDir, 'Base.lproj/Main.html')],
    ['Script.js', path.join(macResDir, 'Script.js')],
    ['Style.css', path.join(macResDir, 'Style.css')],
  ];
  const checks = [];
  const bad = [];
  for (const [name, dstPath] of pairs) {
    const srcPath = path.join(distAppDir, name);
    if (!fs.existsSync(srcPath)) {
      bad.push(`${name} missing in ${distAppName}/`);
      checks.push({ name, ok: false, reason: 'missing_dist_app' });
      continue;
    }
    if (!fs.existsSync(dstPath)) {
      bad.push(`${name} missing in ${path.basename(appPath)}`);
      checks.push({ name, ok: false, reason: 'missing_in_bundle' });
      continue;
    }
    const srcMd5 = md5File(srcPath);
    const dstMd5 = md5File(dstPath);
    const srcBytes = fs.statSync(srcPath).size;
    const dstBytes = fs.statSync(dstPath).size;
    const ok = srcMd5 === dstMd5;
    if (!ok) bad.push(`${name} MD5 mismatch (dist=${srcMd5.slice(0, 8)} != app=${dstMd5.slice(0, 8)})`);
    checks.push({ name, ok, srcMd5: srcMd5.slice(0, 8), dstMd5: dstMd5.slice(0, 8), srcBytes, dstBytes });
  }
  return { ok: bad.length === 0, distAppDir, appPath, checks, bad };
}

function readAppBundleMeta(appPath) {
  const plistPath = path.join(appPath, 'Contents/Info.plist');
  let info = {};
  const r = runCmd('plutil', ['-convert', 'json', '-o', '-', plistPath], 5000);
  if (r.ok && r.stdout) {
    try { info = JSON.parse(r.stdout); } catch {}
  }
  let execName = info.CFBundleExecutable || '';
  if (!execName) {
    const macosDir = path.join(appPath, 'Contents/MacOS');
    if (fs.existsSync(macosDir)) {
      execName = fs.readdirSync(macosDir).find((f) => !f.startsWith('.')) || '';
    }
  }
  return {
    bundleId: info.CFBundleIdentifier || 'com.belliedmonkeytranslator',
    executableName: execName,
    executablePath: execName ? path.join(appPath, 'Contents/MacOS', execName) : '',
    shortVersion: info.CFBundleShortVersionString || '',
    buildVersion: info.CFBundleVersion || '',
  };
}

function isTempBuildAppPath(appPath) {
  const norm = path.resolve(String(appPath || ''));
  if (!norm || norm.startsWith('/Applications/') || norm.startsWith(path.join(process.env.HOME || '', 'Applications/'))) {
    return false;
  }
  return /(?:^|\/)(?:\.local|tmp|DerivedData|mac-verify-dd|mac-debug-dd|var\/folders)(?:\/|$)/.test(norm);
}

function unregisterLaunchServicesBundle(appPath) {
  const unregistered = [];
  if (!fs.existsSync(LSREGISTER) || !appPath) return unregistered;
  const targets = [appPath];
  const plugInsDir = path.join(appPath, 'Contents/PlugIns');
  if (fs.existsSync(plugInsDir)) {
    for (const entry of fs.readdirSync(plugInsDir)) {
      if (entry.endsWith('.appex')) targets.push(path.join(plugInsDir, entry));
    }
  }
  for (const target of targets) {
    if (!fs.existsSync(target)) continue;
    const r = runCmd(LSREGISTER, ['-u', target], 10000);
    unregistered.push({ target, ok: r.ok, exit: r.status });
  }
  return unregistered;
}

function listBelliedMonkeyPluginkit() {
  const r = runCmd('pluginkit', ['-m', '-p', 'com.apple.Safari.web-extension'], 8000);
  if (!r.ok) return [];
  return r.stdout.split('\n').map((l) => l.trim()).filter((l) => /belliedmonkey/i.test(l));
}

// ── SUP-08 host audio helpers ─────────────────────────────────────────────────

function getVolumeSettings() {
  const r = runCmd('osascript', ['-e', 'get volume settings'], 4000);
  if (!r.ok || !r.stdout) return null;
  const volM = /output volume:\s*(\d+)/i.exec(r.stdout);
  const muteM = /output muted:\s*(true|false)/i.exec(r.stdout);
  return {
    raw: r.stdout,
    outputVolume: volM ? Number(volM[1]) : null,
    outputMuted: muteM ? muteM[1].toLowerCase() === 'true' : null,
  };
}

function setHostVolume({ volume = 88, muted = true }) {
  const v = Math.max(0, Math.min(100, Math.round(Number(volume))));
  const m = muted ? 'true' : 'false';
  const r = runCmd('osascript', ['-e', `set volume output volume ${v}`, '-e', `set volume output muted ${m}`], 5000);
  return { ok: r.ok, settings: getVolumeSettings() };
}

// ── cua-driver & Retina coordinate helpers ────────────────────────────────────

function cuaCall(tool, argsObj, timeout = 15000, { allowFailure = false } = {}) {
  const r = runCmd('cua-driver', ['call', tool, JSON.stringify(argsObj)], timeout);
  let parsed = null;
  try { parsed = JSON.parse(r.stdout || '{}'); } catch {}
  if (!r.ok && !allowFailure) {
    throw new Error(`cua-driver ${tool} failed (exit=${r.status}): ${scrub((r.stderr || r.stdout || r.error || '').slice(0, 260))}`);
  }
  return parsed || { raw: r.stdout || '', exitCode: r.status };
}

function cuaTryBringToFront(pid, windowId, session) {
  // Auxiliary resident windows under the same PID can make bring_to_front return
  // `partial` / exit non-zero even when the main window is focused and ready.
  return cuaCall('bring_to_front', { pid, window_id: windowId, session }, 10000, { allowFailure: true });
}

function selectMainAppWindow(windows, { minWidth = 360, minHeight = 260 } = {}) {
  const list = Array.isArray(windows) ? windows : [];
  const candidates = list.filter((w) => {
    if (!w || !w.window_id) return false;
    if (w.kind === 'window_sharing_indicator') return false;
    if (w.layer != null && Number(w.layer) !== 0) return false;
    const f = w.bounds || w.frame || {};
    return (f.width || 0) >= minWidth && (f.height || 0) >= minHeight;
  });
  const pool = candidates.length ? candidates : list.filter((w) => w && w.window_id && w.kind !== 'window_sharing_indicator');
  if (!pool.length) return null;
  pool.sort((a, b) => {
    const aOn = a.is_on_screen !== false && a.on_screen !== false ? 1 : 0;
    const bOn = b.is_on_screen !== false && b.on_screen !== false ? 1 : 0;
    if (aOn !== bOn) return bOn - aOn;
    const fa = a.bounds || a.frame || {};
    const fb = b.bounds || b.frame || {};
    return ((fb.width || 0) * (fb.height || 0)) - ((fa.width || 0) * (fa.height || 0));
  });
  return pool[0];
}

function getWindowRecord(pid, wid, session) {
  const res = cuaCall('list_windows', { pid, ...(session ? { session } : {}) });
  const wins = Array.isArray(res.windows) ? res.windows : [];
  const exact = wins.find((w) => Number(w.window_id) === Number(wid));
  return exact || selectMainAppWindow(wins);
}

function readPngDimensions(pngPath) {
  const fd = fs.openSync(pngPath, 'r');
  try {
    const buf = Buffer.alloc(24);
    const bytesRead = fs.readSync(fd, buf, 0, 24, 0);
    if (bytesRead < 24 || buf.toString('ascii', 1, 4) !== 'PNG') {
      throw new Error(`Invalid PNG header: ${pngPath}`);
    }
    return {
      width: buf.readUInt32BE(16),
      height: buf.readUInt32BE(20),
    };
  } finally {
    fs.closeSync(fd);
  }
}

function computeWindowClickScale(pngSize, windowBounds) {
  const pw = Number(pngSize?.width || 0);
  const ph = Number(pngSize?.height || 0);
  const bw = Number(windowBounds?.width || 0);
  const bh = Number(windowBounds?.height || 0);
  if (!(pw > 0 && ph > 0 && bw > 0 && bh > 0)) {
    throw new Error(`Invalid dimensions for scale computation: png=${JSON.stringify(pngSize)} bounds=${JSON.stringify(windowBounds)}`);
  }
  return {
    scaleX: pw / bw,
    scaleY: ph / bh,
  };
}

function resolveTitlebarOffset({ elements = [], windowBounds = null, bridgeMetrics = null }) {
  // 1. OS Accessibility AXWebArea frame vs NSWindow bounds (exact runtime ground truth)
  const webArea = (elements || []).find((e) => e && e.role === 'AXWebArea' && e.frame);
  if (webArea && windowBounds && Number.isFinite(webArea.frame.y) && Number.isFinite(windowBounds.y)) {
    const dy = webArea.frame.y - windowBounds.y;
    const dx = Number.isFinite(webArea.frame.x) && Number.isFinite(windowBounds.x)
      ? Math.max(0, webArea.frame.x - windowBounds.x)
      : 0;
    if (dy >= 0 && dy <= 120) {
      return { titlebarH: Math.round(dy), leftPad: Math.round(dx), source: 'ax-webarea' };
    }
  }
  // 2. Explicit outerHeight - innerHeight (only when outerHeight > innerHeight; macOS WKWebView
  //    often reports window.outerHeight === window.innerHeight even with a 32pt native titlebar)
  if (bridgeMetrics && Number.isFinite(bridgeMetrics.outerHeight) && Number.isFinite(bridgeMetrics.innerHeight)) {
    const dh = bridgeMetrics.outerHeight - bridgeMetrics.innerHeight;
    if (dh > 0 && dh <= 120) {
      const leftPad = (Number.isFinite(bridgeMetrics.outerWidth) && Number.isFinite(bridgeMetrics.innerWidth))
        ? Math.max(0, Math.round((bridgeMetrics.outerWidth - bridgeMetrics.innerWidth) / 2))
        : 0;
      return { titlebarH: dh, leftPad, source: 'bridge' };
    }
  }
  // 3. NSWindow bounds.height - webview innerHeight (handles WKWebView where outerHeight === innerHeight)
  if (windowBounds && Number.isFinite(windowBounds.height) && bridgeMetrics && Number.isFinite(bridgeMetrics.innerHeight)) {
    const dh = Math.round(windowBounds.height - bridgeMetrics.innerHeight);
    const leftPad = (Number.isFinite(windowBounds.width) && Number.isFinite(bridgeMetrics.innerWidth))
      ? Math.max(0, Math.round((windowBounds.width - bridgeMetrics.innerWidth) / 2))
      : 0;
    if (dh > 0 && dh <= 120) {
      return { titlebarH: dh, leftPad, source: 'window-bounds' };
    }
    if (dh === 0 && Number.isFinite(bridgeMetrics.outerHeight) && bridgeMetrics.outerHeight === bridgeMetrics.innerHeight) {
      return { titlebarH: 0, leftPad, source: 'borderless' };
    }
  }
  return { titlebarH: 32, leftPad: 0, source: 'default-32' };
}

function domPointToScreenshotPx({ domX, domY, titlebarH = 32, leftPad = 0, scaleX, scaleY }) {
  return {
    x: Math.round((Number(domX) + Number(leftPad)) * Number(scaleX)),
    y: Math.round((Number(domY) + Number(titlebarH)) * Number(scaleY)),
  };
}

function axFrameToScreenshotPx({ frame, windowBounds, scaleX, scaleY }) {
  if (!frame || !Number.isFinite(frame.width) || !Number.isFinite(frame.height)) {
    throw new Error('AX element has no usable frame');
  }
  const cxGlobal = Number(frame.x || 0) + Number(frame.width) / 2;
  const cyGlobal = Number(frame.y || 0) + Number(frame.height) / 2;
  let localX = cxGlobal;
  let localY = cyGlobal;
  if (windowBounds && Number.isFinite(windowBounds.x) && Number.isFinite(windowBounds.y)) {
    // Only subtract windowBounds origin when AX frame is in global desktop coordinates
    const inGlobalX = cxGlobal >= windowBounds.x - 2 && cxGlobal <= windowBounds.x + windowBounds.width + 2;
    const inGlobalY = cyGlobal >= windowBounds.y - 2 && cyGlobal <= windowBounds.y + windowBounds.height + 2;
    if (inGlobalX && inGlobalY) {
      localX = cxGlobal - windowBounds.x;
      localY = cyGlobal - windowBounds.y;
    }
  }
  return {
    x: Math.round(localX * Number(scaleX)),
    y: Math.round(localY * Number(scaleY)),
  };
}

function matchAxElement(elements, { query = '', roles = null } = {}) {
  const roleSet = roles && roles.length ? new Set(roles) : null;
  const patterns = String(query || '').split('|').map((s) => s.trim()).filter(Boolean).map((s) => s.toLowerCase());
  const matchesQuery = (el) => {
    if (!patterns.length) return true;
    const hay = `${el.label || ''} ${el.title || ''} ${el.value || ''} ${el.description || ''}`.toLowerCase();
    return patterns.some((p) => hay.includes(p));
  };
  for (const el of elements || []) {
    if (!el || !el.element_token) continue;
    if (roleSet && !roleSet.has(el.role)) continue;
    if (matchesQuery(el)) return el;
  }
  return null;
}

// ── MTTestBridge HTTP helpers (127.0.0.1:8790-8799) ───────────────────────────

function extractBridgePort(bridgeUrl) {
  if (!bridgeUrl) return null;
  const m = /:(\d+)$/.exec(String(bridgeUrl));
  return m ? Number(m[1]) : null;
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

async function waitForMacTestBridge(timeoutMs = 10000, explicitPort = null) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const url = await probeMacTestBridge(explicitPort);
    if (url) return url;
    await sleep(300);
  }
  return null;
}

function binaryHasTestBridge(executablePath) {
  if (!executablePath || !fs.existsSync(executablePath)) return false;
  const r = runCmd('grep', ['-q', 'MTTestBridge', executablePath], 4000);
  return r.ok;
}

async function evalMacBridge(bridgeUrl, jsExpr) {
  keepLoopbackDirect();
  const r = await fetch(`${bridgeUrl}/eval`, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain; charset=utf-8' },
    body: jsExpr,
  });
  const text = await r.text();
  if (!r.ok) throw new Error(`MTTestBridge /eval failed (${r.status}): ${scrub(text.slice(0, 180))}`);
  let outer;
  try {
    outer = JSON.parse(text);
  } catch {
    return text;
  }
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
}

// ── Session store ─────────────────────────────────────────────────────────────

function sessionFilePath(outDir) {
  return path.join(outDir, 'macos-session.json');
}

function readSession(outDir) {
  const p = sessionFilePath(outDir);
  if (!fs.existsSync(p)) throw new Error(`Missing ${p}. Run macos-harness.mjs start first.`);
  return JSON.parse(fs.readFileSync(p, 'utf8'));
}

function writeSession(outDir, data) {
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(sessionFilePath(outDir), JSON.stringify(data, null, 2));
}

async function hydrateWindowAx({ pid, wid, session, timeoutMs = 6000 }) {
  const deadline = Date.now() + timeoutMs;
  let lastBring = null;
  let lastCount = 0;
  let hasWebArea = false;
  while (Date.now() < deadline) {
    lastBring = cuaTryBringToFront(pid, wid, session);
    await sleep(250);
    try {
      const snap = cuaCall('get_window_state', {
        pid,
        window_id: wid,
        session,
        tree_format: 'elements',
        include_screenshot: false,
        max_elements: 200,
        timeout_ms: 3000,
      }, 10000, { allowFailure: true });
      const els = Array.isArray(snap.elements) ? snap.elements : [];
      lastCount = els.length;
      hasWebArea = els.some((e) => e.role === 'AXWebArea');
      if (hasWebArea || lastCount > 15) {
        return { hydrated: true, elementCount: lastCount, hasWebArea, bringStatus: lastBring?.status || 'ok' };
      }
    } catch {}
    await sleep(300);
  }
  return { hydrated: false, elementCount: lastCount, hasWebArea, bringStatus: lastBring?.status || 'unknown' };
}

// ── Subcommand: start ─────────────────────────────────────────────────────────

async function cmdStart(opts) {
  const appPath = opts.app || resolveDefaultAppPath(ROOT, opts.flavor);
  if (!appPath || !fs.existsSync(appPath)) {
    fail(`macOS .app bundle not found${opts.app ? `: ${opts.app}` : ' in .local/mac-verify-dd or .local/mac-debug-dd'}. Build it first or pass --app <path>.`);
  }
  const meta = readAppBundleMeta(appPath);
  if (!meta.executablePath || !fs.existsSync(meta.executablePath)) {
    fail(`Invalid macOS .app bundle (missing Contents/MacOS executable): ${appPath}`);
  }

  fs.mkdirSync(opts.out, { recursive: true });
  const sPath = sessionFilePath(opts.out);
  if (fs.existsSync(sPath)) {
    const prev = JSON.parse(fs.readFileSync(sPath, 'utf8'));
    if (isPidAlive(prev.pid) && pidCommand(prev.pid).includes(prev.executablePath || prev.appPath)) {
      fail(`macOS harness already active in ${opts.out} (pid=${prev.pid}). Run stop first.`);
    }
  }

  const freshness = checkMacAppFreshness({ root: ROOT, appPath, flavor: opts.flavor });
  if (!opts.skipFreshness && !freshness.ok) {
    fail(`macOS .app failed byte-exact MD5 freshness check (${freshness.bad.join('; ')}). Rebuild & run \`env -u NODE_OPTIONS npm run app:sync\`, or pass --skip-freshness for non-local Release inspection.`);
  }

  const preRunning = listProcesses().filter((p) => p.command.includes(meta.executablePath));
  if (preRunning.length > 0) {
    fail(`An instance of ${meta.executablePath} is already running (pid=${preRunning.map((p) => p.pid).join(',')}). Quit it first so PID/bridge ownership stays isolated.`);
  }

  const existingBridge = await probeMacTestBridge();
  if (existingBridge) {
    fail(`Another MTTestBridge is already listening at ${existingBridge}. Quit the conflicting Debug app first.`);
  }

  let muteChanged = false;
  const volBefore = getVolumeSettings();
  if (opts.unmute) {
    setHostVolume({ volume: opts.volume, muted: false });
    muteChanged = true;
  }

  let launchedPid = null;
  try {
    const openRes = runCmd('open', ['-n', appPath], 15000);
    if (!openRes.ok) {
      throw new Error(`\`open -n ${appPath}\` failed (exit=${openRes.status}): ${openRes.stderr}`);
    }

    const pidDeadline = Date.now() + 15000;
    while (Date.now() < pidDeadline) {
      const hits = listProcesses().filter((p) => p.command.startsWith(meta.executablePath) || p.command.includes(meta.executablePath));
      if (hits.length > 0) {
        launchedPid = hits[hits.length - 1].pid;
        break;
      }
      await sleep(250);
    }
    if (!launchedPid) {
      throw new Error(`Launched ${appPath}, but process never appeared in ps`);
    }

    let mainWin = null;
    const winDeadline = Date.now() + 15000;
    while (Date.now() < winDeadline) {
      const wRes = cuaCall('list_windows', { pid: launchedPid }, 10000, { allowFailure: true });
      mainWin = selectMainAppWindow(wRes.windows || []);
      if (mainWin) break;
      await sleep(300);
    }
    if (!mainWin) {
      throw new Error(`Timed out waiting for main window for pid=${launchedPid}`);
    }
    const wid = mainWin.window_id;

    // Hydrate AXWindow via bring_to_front BEFORE set_window_frame so freshly launched NSWindow
    // exposes its AXWindow handle (otherwise cua-driver reports "has no matching AXWindow").
    let ax = await hydrateWindowAx({ pid: launchedPid, wid, session: opts.session });

    if (opts.windowSize) {
      const sz = parseWindowSize(opts.windowSize);
      const b = mainWin.bounds || mainWin.frame || { x: 120, y: 80 };
      cuaCall('set_window_frame', {
        pid: launchedPid,
        window_id: wid,
        x: Number.isFinite(b.x) ? b.x : 120,
        y: Number.isFinite(b.y) ? b.y : 80,
        width: sz.width,
        height: sz.height,
        session: opts.session,
      });
      await sleep(400);
      mainWin = getWindowRecord(launchedPid, wid, opts.session) || mainWin;
      ax = await hydrateWindowAx({ pid: launchedPid, wid, session: opts.session });
    }

    const bridgeExpected = binaryHasTestBridge(meta.executablePath);
    const bridgeUrl = bridgeExpected ? await waitForMacTestBridge(10000) : await probeMacTestBridge();
    const bridgePort = extractBridgePort(bridgeUrl);

    const session = {
      ok: true,
      pid: launchedPid,
      wid,
      bundleId: meta.bundleId,
      appPath,
      executablePath: meta.executablePath,
      executableCmdMatch: meta.executablePath,
      shortVersion: meta.shortVersion,
      buildVersion: meta.buildVersion,
      flavor: opts.flavor,
      isTempBuild: isTempBuildAppPath(appPath),
      freshness: { ok: freshness.ok, skipped: opts.skipFreshness, checks: freshness.checks },
      axHydration: ax,
      bridgeUrl,
      bridgePort,
      bounds: mainWin.bounds || mainWin.frame || null,
      cuaSession: opts.session,
      unmutedByHarness: muteChanged,
      volumeBefore: volBefore,
      auth: { mode: opts.auth, signedIn: false },
      startedAt: new Date().toISOString(),
    };
    writeSession(opts.out, session);

    if (opts.auth !== 'none') {
      const authHelper = path.join(path.dirname(SCRIPT_REAL), 'auth-helper.mjs');
      const authArgs = [
        authHelper, 'login-macos',
        '--mode', opts.auth,
        '--flavor', opts.flavor,
        '--otp-source', opts.otpSource,
        '--pid', String(launchedPid),
        '--wid', String(wid),
      ];
      if (bridgePort) authArgs.push('--port', String(bridgePort));
      if (opts.skipFirstrun) authArgs.push('--skip-firstrun');
      if (!opts.preserveDeepSeek) authArgs.push('--no-preserve-deepseek');
      if (opts.allowNonPlus) authArgs.push('--allow-non-plus');

      const authRes = spawnSync(process.execPath, authArgs, {
        encoding: 'utf8',
        timeout: 150000,
        env: cleanEnv(),
      });
      if (authRes.status !== 0) {
        throw new Error(`--auth ${opts.auth} failed (exit=${authRes.status}): ${scrub((authRes.stderr || authRes.stdout || authRes.error?.message || '').slice(0, 320))}`);
      }
      let authJson = {};
      try { authJson = JSON.parse((authRes.stdout || '').trim()); } catch {}
      session.auth = {
        mode: opts.auth,
        signedIn: Boolean(authJson.ok),
        maskedEmail: authJson.maskedEmail || null,
        userIdPrefix: authJson.userIdPrefix || null,
        screen: authJson.screen || null,
        alreadySignedIn: Boolean(authJson.alreadySignedIn),
        deepseek: authJson.deepseek || null,
      };
      // Re-hydrate AX after token-seed location.reload() or OTP transition
      session.axHydration = await hydrateWindowAx({ pid: launchedPid, wid, session: opts.session });
      session.bounds = (getWindowRecord(launchedPid, wid, opts.session) || mainWin).bounds || session.bounds;
      writeSession(opts.out, session);
    }

    // Capture deterministic initial-state fingerprint (`initial-state.json`, Principle 2) without secrets (BAN-21)
    let bridgeSnapshot = null;
    if (session.bridgeUrl) {
      try {
        bridgeSnapshot = await evalMacBridge(session.bridgeUrl, `(() => {
          const ids = ['signed-in', 'signed-out', 'review-view', 'app-listen', 'app-docs', 'app-drive', 'app-settings'];
          const visibleIds = ids.filter((id) => {
            const el = document.getElementById(id);
            if (!el) return false;
            const cs = getComputedStyle(el);
            return !el.hidden && cs.display !== 'none' && cs.visibility !== 'hidden';
          });
          const safeKeys = ['mt:uiLang', 'mt:targetLang', 'mt:sourceLang', 'mt:theme', 'mt:provider', 'mt:listenMode'];
          const safeSettings = {};
          for (const k of safeKeys) safeSettings[k] = localStorage.getItem(k);
          return {
            visibleTopLevelViews: visibleIds.length,
            activeViewId: visibleIds[0] || null,
            uiLang: localStorage.getItem('mt:uiLang') || null,
            safeSettings,
          };
        })()`);
      } catch {}
    }
    const initialState = {
      schemaVersion: 1,
      flavor: session.flavor,
      bundleId: session.bundleId,
      pid: session.pid,
      wid: session.wid,
      bridgePort: session.bridgePort,
      windowBounds: session.bounds,
      visibleTopLevelViews: Number.isInteger(bridgeSnapshot?.visibleTopLevelViews) ? bridgeSnapshot.visibleTopLevelViews : null,
      activeViewId: bridgeSnapshot?.activeViewId || null,
      uiLang: bridgeSnapshot?.uiLang || null,
      keySettingsHash: hashSettingsObject(bridgeSnapshot?.safeSettings || null),
      timestamp: new Date().toISOString(),
    };
    const initialStatePath = path.join(opts.out, 'initial-state.json');
    fs.writeFileSync(initialStatePath, JSON.stringify(initialState, null, 2));
    const inputEventsPath = path.join(opts.out, 'input-events.jsonl');
    if (!fs.existsSync(inputEventsPath)) fs.writeFileSync(inputEventsPath, '', 'utf8');
    session.initialStatePath = initialStatePath;
    session.inputEventsPath = inputEventsPath;
    writeSession(opts.out, session);

    console.log(JSON.stringify(session, null, 2));
  } catch (err) {
    if (launchedPid && pidCommand(launchedPid).includes(meta.executablePath)) {
      try { process.kill(launchedPid, 'SIGTERM'); } catch {}
    }
    if (muteChanged) {
      setHostVolume({ volume: 88, muted: true });
    }
    fail(`start failed: ${err.message}`);
  }
}

// ── Subcommand: status ────────────────────────────────────────────────────────

async function cmdStatus(opts) {
  const sPath = sessionFilePath(opts.out);
  if (!fs.existsSync(sPath)) {
    console.log(JSON.stringify({ ok: false, active: false, reason: 'no macos-session.json' }, null, 2));
    process.exit(1);
  }
  const s = JSON.parse(fs.readFileSync(sPath, 'utf8'));
  const cmdline = isPidAlive(s.pid) ? pidCommand(s.pid) : '';
  const alive = Boolean(cmdline && cmdline.includes(s.executableCmdMatch || s.appPath));
  const win = alive ? getWindowRecord(s.pid, s.wid, s.cuaSession) : null;
  const bridgeUrl = alive ? await probeMacTestBridge(s.bridgePort) : null;
  console.log(JSON.stringify({
    ok: alive,
    active: alive,
    pid: s.pid,
    wid: win?.window_id || s.wid,
    bounds: win?.bounds || win?.frame || null,
    bridgeUrl,
    pluginkitEntries: listBelliedMonkeyPluginkit(),
    volume: getVolumeSettings(),
  }, null, 2));
  process.exit(alive ? 0 : 1);
}

// ── Subcommands: resize & sweep-breakpoints ───────────────────────────────────

async function applyResize({ session, width, height, x = null, y = null, screenshotPath = null, delayMs = 450 }) {
  const curWin = getWindowRecord(session.pid, session.wid, session.cuaSession);
  const curBounds = curWin?.bounds || curWin?.frame || session.bounds || { x: 120, y: 80 };
  const targetX = Number.isFinite(x) ? x : (Number.isFinite(curBounds.x) ? curBounds.x : 120);
  const targetY = Number.isFinite(y) ? y : (Number.isFinite(curBounds.y) ? curBounds.y : 80);

  cuaCall('set_window_frame', {
    pid: session.pid,
    window_id: session.wid,
    x: targetX,
    y: targetY,
    width,
    height,
    session: session.cuaSession,
  });
  await sleep(delayMs);

  let layoutMetrics = null;
  if (session.bridgeUrl) {
    try {
      layoutMetrics = await evalMacBridge(session.bridgeUrl, `JSON.stringify({
        innerWidth: window.innerWidth,
        innerHeight: window.innerHeight,
        scrollWidth: document.documentElement.scrollWidth,
        overflowX: document.documentElement.scrollWidth > window.innerWidth + 1,
        breakpoint: window.innerWidth >= 720 ? 'wide' : 'narrow'
      })`);
    } catch {}
  }

  const afterWin = getWindowRecord(session.pid, session.wid, session.cuaSession);
  const afterBounds = afterWin?.bounds || afterWin?.frame || { x: targetX, y: targetY, width, height };
  let pngSize = null;
  if (screenshotPath) {
    fs.mkdirSync(path.dirname(screenshotPath), { recursive: true });
    cuaCall('get_window_state', {
      pid: session.pid,
      window_id: session.wid,
      session: session.cuaSession,
      include_accessibility_tree: false,
      screenshot_out_file: screenshotPath,
    });
    if (fs.existsSync(screenshotPath)) pngSize = readPngDimensions(screenshotPath);
  }
  return {
    requested: { width, height, x: targetX, y: targetY },
    bounds: afterBounds,
    layoutMetrics,
    screenshot: screenshotPath || null,
    pngSize,
  };
}

async function cmdResize(opts) {
  const s = readSession(opts.out);
  cuaTryBringToFront(s.pid, s.wid, s.cuaSession);
  const preset = opts.preset ? BREAKPOINTS[opts.preset] : null;
  const width = preset ? preset.width : opts.width;
  const height = preset ? preset.height : opts.height;
  const res = await applyResize({
    session: s,
    width,
    height,
    x: opts.x,
    y: opts.y,
    screenshotPath: opts.screenshot,
    delayMs: opts.delayMs,
  });
  s.bounds = res.bounds;
  writeSession(opts.out, s);
  appendInputEvent(opts.out, {
    surface: 'macos',
    pid: s.pid,
    windowId: s.wid,
    action: 'resize',
    target: opts.preset || `${width}x${height}`,
    method: 'cua-driver',
    ok: true,
  }, { scrub });
  console.log(JSON.stringify({ ok: true, preset: opts.preset || null, ...res }, null, 2));
}

async function cmdSweepBreakpoints(opts) {
  const s = readSession(opts.out);
  cuaTryBringToFront(s.pid, s.wid, s.cuaSession);
  const results = [];
  for (let i = 0; i < opts.presets.length; i++) {
    const key = opts.presets[i];
    const bp = BREAKPOINTS[key];
    const shotPath = path.join(opts.out, `breakpoint-${String(i + 1).padStart(2, '0')}-${bp.label}.png`);
    const res = await applyResize({
      session: s,
      width: bp.width,
      height: bp.height,
      x: opts.x,
      y: opts.y,
      screenshotPath: shotPath,
      delayMs: opts.delayMs,
    });
    appendInputEvent(opts.out, {
      surface: 'macos',
      pid: s.pid,
      windowId: s.wid,
      action: 'resize',
      target: key,
      method: 'cua-driver',
      ok: true,
    }, { scrub });
    results.push({ preset: key, ...res });
  }
  if (results.length) {
    s.bounds = results[results.length - 1].bounds;
    writeSession(opts.out, s);
  }
  console.log(JSON.stringify({ ok: true, outDir: opts.out, breakpoints: results }, null, 2));
}

// ── Subcommand: click ─────────────────────────────────────────────────────────

async function cmdClick(opts) {
  const s = readSession(opts.out);
  cuaTryBringToFront(s.pid, s.wid, s.cuaSession);

  // Direct AX token path (element_token is bound to its snapshot_id; foreground pointer
  // clicks require --query, --selector, or --x/--y so a fresh snapshot/scale can ground pixels).
  if (opts.token) {
    if (opts.delivery === 'foreground') {
      throw new Error('--token uses AX element_token and cannot combine with --delivery foreground; pass --query "<label>" --delivery foreground or --selector "<css>" instead.');
    }
    const res = cuaCall('click', {
      element_token: opts.token,
      session: s.cuaSession,
      ...(opts.delivery === 'background' ? { delivery_mode: 'background' } : {}),
    });
    appendInputEvent(opts.out, {
      surface: 'macos',
      pid: s.pid,
      windowId: s.wid,
      action: 'click',
      target: opts.token,
      method: 'element_token',
      deliveryMode: opts.delivery === 'background' ? 'background' : 'auto',
      ok: true,
    }, { scrub });
    console.log(JSON.stringify({ ok: true, method: 'element_token', token: opts.token, result: res }, null, 2));
    return;
  }

  const tmpShot = opts.screenshotOut || path.join(opts.out, '_macos-click-snap.png');
  fs.mkdirSync(path.dirname(tmpShot), { recursive: true });
  const needTree = Boolean(opts.query || opts.token || !s.bridgeUrl);
  const snap = cuaCall('get_window_state', {
    pid: s.pid,
    window_id: s.wid,
    session: s.cuaSession,
    tree_format: needTree ? 'elements' : 'markdown',
    include_accessibility_tree: needTree,
    ...(opts.query ? { query: opts.query, max_elements: 600 } : { max_elements: 600 }),
    screenshot_out_file: tmpShot,
  });

  const win = getWindowRecord(s.pid, s.wid, s.cuaSession);
  const bounds = win?.bounds || win?.frame || s.bounds;
  const pngSize = readPngDimensions(tmpShot);
  const { scaleX, scaleY } = computeWindowClickScale(pngSize, bounds);
  const captureId = snap.capture_id || undefined;
  const cleanupTmpShot = () => {
    if (!opts.screenshotOut && fs.existsSync(tmpShot)) {
      try { fs.unlinkSync(tmpShot); } catch {}
    }
  };

  try {
    // Path A: CSS selector via MTTestBridge + Retina screenshot scaling
    if (opts.selector) {
      if (!s.bridgeUrl) {
        throw new Error('--selector requires Debug MTTestBridge (not active on this session)');
      }
      const domInfo = await evalMacBridge(s.bridgeUrl, `(() => {
        const el = document.querySelector(${JSON.stringify(opts.selector)});
        if (!el) return { found: false };
        const r = el.getBoundingClientRect();
        return {
          found: true,
          left: r.left,
          top: r.top,
          width: r.width,
          height: r.height,
          outerHeight: window.outerHeight,
          innerHeight: window.innerHeight,
          outerWidth: window.outerWidth,
          innerWidth: window.innerWidth,
          text: String(el.textContent || '').trim().slice(0, 60)
        };
      })()`);
      if (!domInfo || !domInfo.found || domInfo.width <= 0 || domInfo.height <= 0) {
        throw new Error(`Selector not visible or missing: ${opts.selector}`);
      }
      const { titlebarH, leftPad, source } = resolveTitlebarOffset({
        elements: snap.elements || [],
        windowBounds: bounds,
        bridgeMetrics: domInfo,
      });
      const pt = domPointToScreenshotPx({
        domX: domInfo.left + domInfo.width / 2,
        domY: domInfo.top + domInfo.height / 2,
        titlebarH,
        leftPad,
        scaleX,
        scaleY,
      });
      const deliveryMode = opts.delivery === 'background' ? 'background' : 'foreground';
      const res = cuaCall('click', {
        pid: s.pid,
        window_id: s.wid,
        x: pt.x,
        y: pt.y,
        delivery_mode: deliveryMode,
        ...(captureId ? { capture_id: captureId } : {}),
        session: s.cuaSession,
      });
      appendInputEvent(opts.out, {
        surface: 'macos',
        pid: s.pid,
        windowId: s.wid,
        action: 'click',
        target: opts.selector,
        method: 'selector-pointer',
        deliveryMode,
        ok: true,
      }, { scrub });
      console.log(JSON.stringify({
        ok: true,
        method: 'selector-pointer',
        selector: opts.selector,
        deliveryMode,
        scale: { scaleX, scaleY, titlebarH, offsetSource: source },
        point: pt,
        result: res,
      }, null, 2));
      return;
    }

    // Path B: AX query / token
    if (opts.query || opts.token) {
      const elements = Array.isArray(snap.elements) ? snap.elements : [];
      const hit = opts.token
        ? elements.find((e) => e.element_token === opts.token)
        : matchAxElement(elements, { query: opts.query, roles: opts.roles });
      if (!hit) {
        throw new Error(`No AX element matched ${opts.token ? `token=${opts.token}` : `query=${opts.query}`}`);
      }
      if (opts.delivery !== 'foreground' && hit.element_token) {
        const res = cuaCall('click', {
          element_token: hit.element_token,
          session: s.cuaSession,
          ...(opts.delivery === 'background' ? { delivery_mode: 'background' } : {}),
        });
        appendInputEvent(opts.out, {
          surface: 'macos',
          pid: s.pid,
          windowId: s.wid,
          action: 'click',
          target: hit.label || hit.title || opts.query || hit.element_token,
          method: 'ax-token',
          deliveryMode: opts.delivery === 'background' ? 'background' : 'auto',
          ok: true,
        }, { scrub });
        console.log(JSON.stringify({
          ok: true,
          method: 'ax-token',
          token: hit.element_token,
          role: hit.role,
          label: hit.label || hit.title || '',
          result: res,
        }, null, 2));
        return;
      }
      const pt = axFrameToScreenshotPx({ frame: hit.frame, windowBounds: bounds, scaleX, scaleY });
      const res = cuaCall('click', {
        pid: s.pid,
        window_id: s.wid,
        x: pt.x,
        y: pt.y,
        delivery_mode: 'foreground',
        ...(captureId ? { capture_id: captureId } : {}),
        session: s.cuaSession,
      });
      appendInputEvent(opts.out, {
        surface: 'macos',
        pid: s.pid,
        windowId: s.wid,
        action: 'click',
        target: hit.label || hit.title || opts.query || 'ax-element',
        method: 'ax-frame-foreground-pointer',
        deliveryMode: 'foreground',
        ok: true,
      }, { scrub });
      console.log(JSON.stringify({
        ok: true,
        method: 'ax-frame-foreground-pointer',
        role: hit.role,
        label: hit.label || hit.title || '',
        scale: { scaleX, scaleY },
        point: pt,
        result: res,
      }, null, 2));
      return;
    }

    // Path C: Explicit coordinates (screenshot pixels or --logical window points)
    const pt = opts.logical
      ? { x: Math.round(opts.x * scaleX), y: Math.round(opts.y * scaleY) }
      : { x: Math.round(opts.x), y: Math.round(opts.y) };
    const deliveryMode = opts.delivery === 'background' ? 'background' : 'foreground';
    const res = cuaCall('click', {
      pid: s.pid,
      window_id: s.wid,
      x: pt.x,
      y: pt.y,
      delivery_mode: deliveryMode,
      ...(captureId ? { capture_id: captureId } : {}),
      session: s.cuaSession,
    });
    const method = opts.logical ? 'logical-scaled-pointer' : 'screenshot-px-pointer';
    appendInputEvent(opts.out, {
      surface: 'macos',
      pid: s.pid,
      windowId: s.wid,
      action: 'click',
      target: `${pt.x},${pt.y}`,
      method,
      deliveryMode,
      ok: true,
    }, { scrub });
    console.log(JSON.stringify({
      ok: true,
      method,
      deliveryMode,
      scale: { scaleX, scaleY },
      point: pt,
      result: res,
    }, null, 2));
  } finally {
    cleanupTmpShot();
  }
}

// ── Subcommand: eval ──────────────────────────────────────────────────────────

async function cmdEval(opts) {
  const s = readSession(opts.out);
  const bridgeUrl = s.bridgeUrl || await probeMacTestBridge(s.bridgePort);
  if (!bridgeUrl) {
    fail('MTTestBridge is not listening on 127.0.0.1:8790-8799 for this session');
  }
  const jsExpr = opts.file ? fs.readFileSync(opts.file, 'utf8') : opts.js;
  const cls = classifyBridgeExpression(jsExpr);
  if (opts.readonly && !cls.readonly) {
    appendInputEvent(opts.out, {
      surface: 'macos',
      pid: s.pid,
      windowId: s.wid,
      action: 'eval',
      target: `rejected-mutating-expr(${String(jsExpr || '').length} chars)`,
      method: 'bridge-mutating-eval',
      ok: false,
      meta: { classification: cls.classification, reasons: cls.reasons, blockedByReadonly: true },
    }, { scrub });
    fail(`--readonly rejected mutating MTTestBridge expression (${cls.reasons.join(', ')})`);
  }
  const result = await evalMacBridge(bridgeUrl, jsExpr);
  appendInputEvent(opts.out, {
    surface: 'macos',
    pid: s.pid,
    windowId: s.wid,
    action: 'eval',
    target: `expr(${String(jsExpr || '').length} chars)`,
    method: cls.readonly ? 'bridge-readonly-eval' : 'bridge-mutating-eval',
    ok: true,
    meta: { classification: cls.classification, reasons: cls.reasons },
  }, { scrub });
  console.log(scrub(JSON.stringify({ ok: true, bridgeUrl, classification: cls.classification, result }, null, 2)));
}

// ── Subcommand: stop ──────────────────────────────────────────────────────────

async function cmdStop(opts) {
  const sPath = sessionFilePath(opts.out);
  const s = fs.existsSync(sPath) ? JSON.parse(fs.readFileSync(sPath, 'utf8')) : null;

  let stoppedPid = null;
  if (s && !opts.keepApp && s.pid) {
    const cmdline = isPidAlive(s.pid) ? pidCommand(s.pid) : '';
    if (cmdline && cmdline.includes(s.executableCmdMatch || s.appPath)) {
      stoppedPid = s.pid;
      try { process.kill(s.pid, 'SIGTERM'); } catch {}
      for (let i = 0; i < 20 && isPidAlive(s.pid); i++) await sleep(150);
      if (isPidAlive(s.pid) && pidCommand(s.pid).includes(s.executableCmdMatch || s.appPath)) {
        try { process.kill(s.pid, 'SIGKILL'); } catch {}
      }
    }
  }

  let unregistered = [];
  if (s && s.appPath && isTempBuildAppPath(s.appPath)) {
    unregistered = unregisterLaunchServicesBundle(s.appPath);
  }

  let muteRestore = null;
  if (!opts.noMuteRestore) {
    muteRestore = setHostVolume({ volume: 88, muted: true });
  }

  const pluginkitRemaining = listBelliedMonkeyPluginkit();
  const surviving = fs.existsSync(opts.out) ? fs.readdirSync(opts.out) : [];
  console.log(JSON.stringify({
    ok: true,
    stoppedPid,
    unregistered,
    pluginkitRemaining,
    muteRestored: muteRestore?.ok ?? null,
    volumeAfter: muteRestore?.settings?.raw || null,
    survivingArtifacts: surviving,
  }, null, 2));
}

// ── Exports & entry point ─────────────────────────────────────────────────────

export {
  BREAKPOINTS,
  parseArgs,
  parseWindowSize,
  resolveDefaultAppPath,
  checkMacAppFreshness,
  readAppBundleMeta,
  isTempBuildAppPath,
  selectMainAppWindow,
  readPngDimensions,
  computeWindowClickScale,
  resolveTitlebarOffset,
  domPointToScreenshotPx,
  axFrameToScreenshotPx,
  matchAxElement,
  extractBridgePort,
  registerSecret,
  scrub,
};

function isDirectRun() {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(process.argv[1]) === SCRIPT_REAL;
  } catch {
    return false;
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    usage();
    process.exit(0);
  }
  if (opts.cmd === 'start') await cmdStart(opts);
  else if (opts.cmd === 'status') await cmdStatus(opts);
  else if (opts.cmd === 'resize') await cmdResize(opts);
  else if (opts.cmd === 'sweep-breakpoints') await cmdSweepBreakpoints(opts);
  else if (opts.cmd === 'click') await cmdClick(opts);
  else if (opts.cmd === 'eval') await cmdEval(opts);
  else if (opts.cmd === 'stop') await cmdStop(opts);
}

if (isDirectRun()) {
  main().catch((err) => {
    fail(err && err.message ? err.message : String(err), 1);
  });
}
