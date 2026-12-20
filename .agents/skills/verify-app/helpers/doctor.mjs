#!/usr/bin/env node
// .agents/skills/verify-app/helpers/doctor.mjs
// Read-only preflight check across macOS App, physical iPhone, Chrome extension,
// and A/V recording readiness. Never mutates app state or prints secrets/raw UDIDs (BAN-21).

import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_REAL = fs.realpathSync(fileURLToPath(import.meta.url));
const ROOT = path.resolve(path.dirname(SCRIPT_REAL), '../../../..');

function resolveRepoCommonRoot() {
  const r = spawnSync('git', ['rev-parse', '--git-common-dir'], { cwd: ROOT, encoding: 'utf8' });
  if (r.status === 0 && r.stdout.trim()) {
    const commonGit = path.resolve(ROOT, r.stdout.trim());
    if (path.basename(commonGit) === '.git') return path.dirname(commonGit);
  }
  return ROOT;
}

function resolveWorktreePath(rel) {
  const local = path.join(ROOT, rel);
  if (fs.existsSync(local)) return local;
  const shared = path.join(resolveRepoCommonRoot(), rel);
  return fs.existsSync(shared) ? shared : local;
}

function usage() {
  console.log(`Usage: doctor.mjs [--surface all|macos|iphone|chrome] [--flavor global|china] [--app <path-to-.app>] [--json]

Read-only health check for BelliedMonkey Translator interactive + A/V verification.

Options:
  --surface <name>   all (default), macos, iphone, or chrome
  --flavor <name>    global (default) or china
  --app <path>       Optional .app bundle path to check byte-exact freshness (verify:app-fresh)
  --json             Emit machine-readable JSON (secrets & raw UDIDs always redacted)
  -h, --help         Show this help`);
}

function parseArgs(argv) {
  const opts = { surface: 'all', flavor: 'global', app: null, json: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-h' || a === '--help') { usage(); process.exit(0); }
    else if (a === '--json') opts.json = true;
    else if (a === '--surface') opts.surface = argv[++i] || 'all';
    else if (a === '--flavor') opts.flavor = argv[++i] || 'global';
    else if (a === '--app') opts.app = argv[++i] || null;
    else { console.error(`Unknown arg: ${a}`); usage(); process.exit(2); }
  }
  if (!['all', 'macos', 'iphone', 'chrome'].includes(opts.surface)) {
    console.error(`Invalid --surface: ${opts.surface}`);
    process.exit(2);
  }
  if (!['global', 'china'].includes(opts.flavor)) {
    console.error(`Invalid --flavor: ${opts.flavor}`);
    process.exit(2);
  }
  return opts;
}

function cleanEnv() {
  const env = { ...process.env };
  // PIT-28 + DEV-20: strip stale NODE_OPTIONS preload and proxy vars for local probes
  for (const k of ['NODE_OPTIONS', 'http_proxy', 'https_proxy', 'HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'all_proxy', 'NODE_USE_ENV_PROXY']) {
    delete env[k];
  }
  return env;
}

function runCmd(cmd, args, timeout = 8000) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', timeout, env: cleanEnv() });
  return {
    ok: r.status === 0,
    status: r.status,
    stdout: (r.stdout || '').trim(),
    stderr: (r.stderr || '').trim(),
    error: r.error ? r.error.message : null,
  };
}

function maskUdid(udid) {
  if (!udid) return 'none';
  const s = String(udid);
  if (s.length <= 10) return s.slice(0, 3) + '…';
  return `${s.slice(0, 6)}…${s.slice(-4)}`;
}

function newestMtimeMs(target, skipDirs = new Set(['node_modules', '.git'])) {
  if (!fs.existsSync(target)) return 0;
  const st = fs.statSync(target);
  if (st.isFile()) return st.mtimeMs;
  let max = 0;
  const stack = [target];
  while (stack.length) {
    const cur = stack.pop();
    let entries;
    try { entries = fs.readdirSync(cur, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      if (e.name.startsWith('.') || skipDirs.has(e.name)) continue;
      const p = path.join(cur, e.name);
      if (e.isDirectory()) stack.push(p);
      else if (e.isFile()) {
        try {
          const m = fs.statSync(p).mtimeMs;
          if (m > max) max = m;
        } catch {}
      }
    }
  }
  return max;
}

function pinsProfile(binPath) {
  try {
    const buf = fs.readFileSync(binPath);
    if (buf.length > 65536 || buf.includes(0)) return false;
    const text = buf.toString('utf8');
    return /--user-data-dir(?:=|\s)|--remote-debugging-port(?:=|\s)/.test(text);
  } catch {
    return false;
  }
}

async function probeMacTestBridge() {
  for (let port = 8790; port <= 8799; port++) {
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

function check(checks, area, name, level, detail, fix = null) {
  checks.push({ area, name, level, detail, ...(fix ? { fix } : {}) });
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const checks = [];
  const meta = { root: ROOT, surface: opts.surface, flavor: opts.flavor, checkedAt: new Date().toISOString() };

  // ── 1. Common checks ────────────────────────────────────────────────────────
  const gitHead = runCmd('git', ['-C', ROOT, 'rev-parse', '--short', 'HEAD']);
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const extManifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'extension/manifest.json'), 'utf8'));
  meta.head = gitHead.stdout || 'unknown';
  meta.version = pkg.version;

  if (pkg.version === extManifest.version) {
    check(checks, 'common', 'version_sync', 'PASS', `package.json == extension/manifest.json == ${pkg.version} (HEAD ${meta.head})`);
  } else {
    check(checks, 'common', 'version_sync', 'FAIL', `package.json (${pkg.version}) != extension/manifest.json (${extManifest.version})`, 'Align versions before building');
  }

  // cua-driver
  const cuaVer = runCmd('cua-driver', ['--version']);
  const cuaPerm = runCmd('cua-driver', ['permissions', 'status', '--json']);
  if (!cuaVer.ok) {
    check(checks, 'common', 'cua_driver', 'FAIL', 'cua-driver not found on PATH', 'Install cua-driver and grant permissions');
  } else {
    let perms = null;
    try { perms = JSON.parse(cuaPerm.stdout); } catch {}
    if (perms && perms.daemon_running && perms.accessibility && perms.screen_recording) {
      check(checks, 'common', 'cua_driver', 'PASS', `${cuaVer.stdout} daemon running, accessibility=true, screen_recording=true`);
    } else {
      check(checks, 'common', 'cua_driver', 'FAIL',
        `${cuaVer.stdout} perms=${JSON.stringify(perms || cuaPerm.stderr)}`,
        'Run `cua-driver permissions grant` and verify Accessibility + Screen Recording');
    }
  }

  // ffmpeg + ffprobe + screencapture -A
  const ff = runCmd('ffmpeg', ['-version']);
  const fp = runCmd('ffprobe', ['-version']);
  const scHelp = runCmd('screencapture', ['-h']);
  const hasSystemAudioFlag = (scHelp.stderr + scHelp.stdout).includes('-A');
  if (ff.ok && fp.ok && hasSystemAudioFlag) {
    const ffLine = ff.stdout.split('\n')[0];
    check(checks, 'common', 'av_toolchain', 'PASS', `${ffLine}; screencapture -A (system audio) supported`);
  } else {
    check(checks, 'common', 'av_toolchain', 'FAIL',
      `ffmpeg=${ff.ok} ffprobe=${fp.ok} screencapture_-A=${hasSystemAudioFlag}`,
      'Install ffmpeg via Homebrew and verify macOS 15+ screencapture -A');
  }

  // Display wake check (DEV-09 / DEV-15)
  const pmW = runCmd('pmset', ['-g', 'powerstate', 'IODisplayWrangler']);
  const mW = pmW.stdout.match(/IODisplayWrangler\s+(\d+)/);
  const pmR = runCmd('pmset', ['-g', 'powerstate', 'IOPMrootDomain']);
  const mR = pmR.stdout.match(/IOPMrootDomain\s+(\d+)\s+(\d+)\s+(\S+)/);
  if (mW) {
    const st = Number(mW[1]);
    check(checks, 'common', 'display_awake', st >= 3 ? 'PASS' : 'FAIL',
      `IODisplayWrangler power state = ${st}`,
      st >= 3 ? null : 'Wake display and run caffeinate during capture');
  } else if (mR) {
    const st = Number(mR[1]);
    const desc = mR[3];
    check(checks, 'common', 'display_awake', st >= 4 ? 'PASS' : 'FAIL',
      `IOPMrootDomain power state = ${st} (${desc}); pair with Frame-0 honesty check`,
      st >= 4 ? null : 'Wake display before recording');
  } else {
    check(checks, 'common', 'display_awake', 'WARN', 'Could not read display power state; rely on Frame-0 honesty check');
  }

  // Host speaker mute check (SUP-08: screencapture -A records -91 dB when output is muted)
  const volRes = runCmd('osascript', ['-e', 'get volume settings']);
  if (volRes.ok && volRes.stdout) {
    const muted = /output muted:\s*true/i.test(volRes.stdout);
    if (muted) {
      check(checks, 'common', 'audio_output_mute', 'WARN',
        `Host audio is muted (${volRes.stdout}) — screencapture -A records silent -91 dB while muted`,
        'Temporarily unmute before A/V runs with --expect-audio, then restore volume 88 + muted=true on teardown (SUP-08)');
    } else {
      check(checks, 'common', 'audio_output_mute', 'PASS', volRes.stdout);
    }
  } else {
    check(checks, 'common', 'audio_output_mute', 'WARN', 'Could not read host volume settings');
  }

  // Check build devDependencies installed
  const missingDeps = Object.keys(pkg.devDependencies || {}).filter((d) => !fs.existsSync(path.join(ROOT, 'node_modules', d)));
  if (missingDeps.length === 0) {
    check(checks, 'common', 'node_deps', 'PASS', `All ${Object.keys(pkg.devDependencies || {}).length} devDependencies installed in node_modules/`);
  } else {
    check(checks, 'common', 'node_deps', 'WARN', `Missing devDependencies in node_modules/: ${missingDeps.join(', ')} (full \`node build.js\` will fail at dist-app)`, 'Run `npm ci`');
  }

  // API keys (BAN-19: non-free-Google provider required; never echo key values)
  const keysRoot = path.resolve(resolveWorktreePath('.local/keys.md'), '../..');
  const keyCheck = runCmd('node', [path.join(keysRoot, 'scripts/local-keys.js'), 'check']);
  const provMatch = keyCheck.stdout.match(/^\s*provider:\s*(\S+)/m);
  const activeProv = provMatch ? provMatch[1] : '';
  const activeKeyFilled = /^\s*apiKey:\s*‹已填/m.test(keyCheck.stdout);
  const deepseekPerSlotFilled = /^\s*key_chat_deepseek:\s*‹已填/m.test(keyCheck.stdout);
  const ttsFilled = /^\s*ttsApiKey:\s*‹已填/m.test(keyCheck.stdout);
  if (!keyCheck.ok) {
    check(checks, 'common', 'local_keys', 'WARN', `scripts/local-keys.js check failed (${keyCheck.stderr || keyCheck.error || 'exit ' + keyCheck.status})`, 'Check .local/keys.md (use --provider mock for offline UI checks only)');
  } else if (activeProv === 'google') {
    check(checks, 'common', 'local_keys', 'WARN', 'Active provider in .local/keys.md is free Google (forbidden as verification baseline per BAN-19)', 'Set provider = deepseek in .local/keys.md');
  } else if (deepseekPerSlotFilled || (activeProv === 'deepseek' && activeKeyFilled)) {
    check(checks, 'common', 'local_keys', 'PASS', `Non-free-Google provider configured (provider=${activeProv || 'slot'}, deepseek=ready, ttsApiKey=${ttsFilled ? 'filled' : 'missing'})`);
  } else if (activeProv && activeProv !== '—' && activeKeyFilled) {
    check(checks, 'common', 'local_keys', 'PASS', `Non-free-Google provider configured (provider=${activeProv}, deepseek=missing, ttsApiKey=${ttsFilled ? 'filled' : 'missing'})`);
  } else {
    check(checks, 'common', 'local_keys', 'WARN', 'No non-free-Google API key filled in .local/keys.md (BAN-19)', 'Fill DeepSeek in .local/keys.md or pass --provider mock for offline UI/layout checks only');
  }

  // Automated email login readiness (verify-app auth-helper.mjs; BAN-21 masked — never echoes email/tokens)
  const authHelperPath = path.join(path.dirname(SCRIPT_REAL), 'auth-helper.mjs');
  if (fs.existsSync(authHelperPath)) {
    const authRes = runCmd(process.execPath, [authHelperPath, 'status', '--flavor', opts.flavor, '--json'], 12000);
    let authStatus = null;
    try { authStatus = JSON.parse(authRes.stdout || '{}'); } catch {}
    if (authStatus && authStatus.emailConfigured && authStatus.emailPlusAliasValid && (authStatus.gmailCli?.ok || authStatus.mailApp?.ok) && authStatus.backend?.ok) {
      const otpDesc = authStatus.gmailCli?.ok
        ? `gmail=${authStatus.gmailCli.version || 'ok'}${authStatus.mailApp?.ok ? '+mailApp=ready' : ''}`
        : `mailApp=ready (gmail CLI off)`;
      check(checks, 'common', 'verify_auth', 'PASS',
        `${authStatus.emailSlot}=${authStatus.maskedEmail}, otp=${otpDesc}, refreshToken=${authStatus.refreshTokenCached ? 'cached(token-seed ready)' : 'empty(run ui-otp once)'}, backend=${authStatus.backend.host}`);
    } else if (authStatus) {
      const missing = [];
      if (!authStatus.emailConfigured) missing.push(`${authStatus.emailSlot} missing in .local/keys.md`);
      else if (!authStatus.emailPlusAliasValid) missing.push(`${authStatus.emailSlot} (${authStatus.maskedEmail}) lacks '+' plus-alias guard`);
      if (!authStatus.gmailCli?.ok && !authStatus.mailApp?.ok) {
        missing.push(`no OTP channel ready (gmail CLI: ${authStatus.gmailCli?.error || 'unavailable'}; Mail.app: ${authStatus.mailApp?.error || 'not running'})`);
      }
      if (!authStatus.backend?.ok) missing.push(`backend unavailable (${authStatus.backend?.error || 'unconfigured'})`);
      check(checks, 'common', 'verify_auth', 'WARN',
        `Automated email login incomplete: ${missing.join('; ')}`,
        'Set `verify_email = <user>+verify@gmail.com` in .local/keys.md, ensure Gmail plugin CLI or Mail.app is ready, and configure .local/backend.env');
    } else {
      check(checks, 'common', 'verify_auth', 'WARN', 'Could not parse auth-helper.mjs status output');
    }
  }

  // Audio corpus (BAN-20: playback replaces live human speech)
  const convWav = resolveWorktreePath('.local/spike/conv/conv.wav');
  const convRef = resolveWorktreePath('.local/spike/conv/ref.txt');
  if (fs.existsSync(convWav) && fs.existsSync(convRef)) {
    check(checks, 'common', 'audio_corpus', 'PASS', `${path.relative(ROOT, convWav) || '.local/spike/conv/conv.wav'} + ref.txt ready`);
  } else {
    check(checks, 'common', 'audio_corpus', 'WARN', 'Missing .local/spike/conv/conv.wav (required for reproducible speech tests per BAN-20)');
  }

  // Gather running apps once via cua-driver (track query health — never false-PASS on failure)
  let runningApps = [];
  let appsQueryOk = false;
  const appsRes = runCmd('cua-driver', ['call', 'list_apps', '{}']);
  if (appsRes.ok) {
    try {
      const parsed = JSON.parse(appsRes.stdout);
      if (Array.isArray(parsed.apps)) {
        runningApps = parsed.apps;
        appsQueryOk = true;
      }
    } catch {}
  }

  // ── 2. macOS App checks ─────────────────────────────────────────────────────
  if (opts.surface === 'all' || opts.surface === 'macos') {
    const appDirs = ['/Applications', path.join(os.homedir(), 'Applications')];
    const installedBundles = [];
    for (const d of appDirs) {
      if (!fs.existsSync(d)) continue;
      for (const name of fs.readdirSync(d)) {
        if (/belliedmonkey/i.test(name) && name.endsWith('.app')) {
          installedBundles.push(path.join(d, name));
        }
      }
    }
    const pk = runCmd('pluginkit', ['-m', '-p', 'com.apple.Safari.web-extension']);
    const pkMatches = pk.stdout.split('\n').filter((l) => /belliedmonkey/i.test(l));

    if (installedBundles.length <= 1 && pkMatches.length <= 1) {
      check(checks, 'macos', 'single_copy_ban17', 'PASS',
        `Installed copies=${installedBundles.length} (${installedBundles[0] || 'none'}), Safari pluginkit entries=${pkMatches.length}`);
    } else {
      check(checks, 'macos', 'single_copy_ban17', 'WARN',
        `Multiple copies detected (§2.0 / BAN-17): bundles=[${installedBundles.join(', ')}] pluginkit=[${pkMatches.map((s) => s.trim()).join('; ')}]`,
        'Before formal verification or Safari extension runs, uninstall duplicate copies so exactly one flavor/build exists');
    }

    // Native vendor deps check (required by `npm run app:sync` for sherpa package)
    const vendorDir = resolveWorktreePath('app/native/vendor');
    if (fs.existsSync(vendorDir)) {
      check(checks, 'macos', 'native_vendor', 'PASS', 'app/native/vendor/ present for app:sync');
    } else {
      check(checks, 'macos', 'native_vendor', 'WARN', 'app/native/vendor/ missing — `npm run app:sync` will fail at sherpa package', 'Run `node scripts/fetch-native-deps.js` or symlink existing app/native/vendor');
    }

    // dist-app freshness + Main.html template guard (REL-06); build.js always emits flat dist-app/Main.html
    const distAppDirName = opts.flavor === 'china' ? 'dist-app-china' : 'dist-app';
    const distAppDir = path.join(ROOT, distAppDirName);
    const mainHtml = path.join(distAppDir, 'Main.html');
    if (!fs.existsSync(mainHtml)) {
      const buildCmd = opts.flavor === 'china' ? 'env -u NODE_OPTIONS node build.js --flavor china' : 'env -u NODE_OPTIONS node build.js';
      check(checks, 'macos', 'dist_app_build', 'WARN', `${distAppDirName}/Main.html missing`, `Run \`${buildCmd} && env -u NODE_OPTIONS npm run app:sync\` (needs .local/backend.env or MT_CHINA_BACKEND_* per BEL-259)`);
    } else {
      const size = fs.statSync(mainHtml).size;
      const distMtime = newestMtimeMs(distAppDir);
      const srcMtime = Math.max(
        newestMtimeMs(path.join(ROOT, 'app')),
        newestMtimeMs(path.join(ROOT, 'src')),
        newestMtimeMs(path.join(ROOT, 'extension')),
        newestMtimeMs(path.join(ROOT, 'build')),
        newestMtimeMs(path.join(ROOT, 'build.js')),
      );
      if (size < 3000) {
        check(checks, 'macos', 'dist_app_build', 'FAIL', `${distAppDirName}/Main.html is only ${size} bytes (converter template bug REL-06)`, 'Rebuild and run `npm run app:sync`');
      } else if (srcMtime > distMtime + 1000) {
        check(checks, 'macos', 'dist_app_build', 'WARN', `${distAppDirName}/ is older than app/, src/, extension/, or build/ (Main.html=${size}B)`, 'Rebuild and run `npm run app:sync`');
      } else {
        check(checks, 'macos', 'dist_app_build', 'PASS', `${distAppDirName}/ fresh (Main.html=${size}B)`);
      }
    }

    // Optional byte-exact freshness check against a specific .app bundle.
    // Note: scripts/check-app-freshness.js requires iOS-only ExtCopy.json & ExtEngine.js (MTTranslateExt),
    // which do not exist on macOS bundles; for macOS .app (Contents/Resources/), verify Main.html/Script.js/Style.css MD5 directly.
    const verifyAppPath = path.join(ROOT, '.local/mac-verify-dd/Build/Products/Debug/BelliedMonkey Translator.app');
    const debugAppPath = path.join(ROOT, '.local/mac-debug-dd/Build/Products/Debug/BelliedMonkey Translator.app');
    const targetApp = opts.app || (fs.existsSync(verifyAppPath) ? verifyAppPath : (fs.existsSync(debugAppPath) ? debugAppPath : null));
    if (targetApp) {
      const macResDir = path.join(targetApp, 'Contents/Resources');
      if (fs.existsSync(macResDir) && fs.existsSync(distAppDir)) {
        const md5 = (p) => crypto.createHash('md5').update(fs.readFileSync(p)).digest('hex');
        const pairs = [
          ['Main.html', path.join(macResDir, 'Base.lproj/Main.html')],
          ['Script.js', path.join(macResDir, 'Script.js')],
          ['Style.css', path.join(macResDir, 'Style.css')],
        ];
        const bad = [];
        for (const [name, bundleFile] of pairs) {
          const srcFile = path.join(distAppDir, name);
          if (!fs.existsSync(srcFile)) { bad.push(`${name} missing in ${distAppDirName}/`); continue; }
          if (!fs.existsSync(bundleFile)) { bad.push(`${name} missing in macOS .app`); continue; }
          if (md5(srcFile) !== md5(bundleFile)) { bad.push(`${name} MD5 mismatch`); }
        }
        if (bad.length === 0) {
          check(checks, 'macos', 'app_freshness', 'PASS', `macOS bundle byte-exact fresh (${opts.flavor}: Main.html, Script.js, Style.css) for ${targetApp}`);
        } else {
          check(checks, 'macos', 'app_freshness', 'FAIL', `macOS bundle stale (${opts.flavor}) for ${targetApp}: ${bad.join('; ')}`, 'Rebuild & sync before trusting results from this .app');
        }
      } else {
        const freshArgs = [path.join(ROOT, 'scripts/check-app-freshness.js'), targetApp];
        if (opts.flavor === 'china') freshArgs.push('china');
        const fresh = runCmd('node', freshArgs, 15000);
        if (fresh.ok) {
          check(checks, 'macos', 'app_freshness', 'PASS', `verify:app-fresh green (${opts.flavor}) for ${targetApp}`);
        } else {
          check(checks, 'macos', 'app_freshness', 'FAIL', `verify:app-fresh failed (${opts.flavor}) for ${targetApp}: ${(fresh.stderr || fresh.stdout).slice(0, 200)}`, 'Rebuild & sync before trusting results from this .app');
        }
      }
    } else {
      check(checks, 'macos', 'app_freshness', 'WARN', 'No Debug .app in .local/mac-verify-dd or .local/mac-debug-dd (pass --app <path> to verify bundle freshness)');
    }

    const runningBm = appsQueryOk ? runningApps.filter((a) => /belliedmonkey/i.test(a.bundle_id || '') && a.running) : [];
    const bridgeUrl = await probeMacTestBridge();
    check(checks, 'macos', 'runtime_state', 'PASS',
      `running=[${appsQueryOk ? (runningBm.map((a) => `${a.bundle_id}(pid=${a.pid})`).join(', ') || 'none') : 'unknown(list_apps failed)'}] MTTestBridge=${bridgeUrl || 'not_listening'}`);
  }

  // ── 3. Physical iPhone checks ───────────────────────────────────────────────
  if (opts.surface === 'all' || opts.surface === 'iphone') {
    const devRes = runCmd('xcrun', ['devicectl', 'list', 'devices', '--json-output', '-'], 20000);
    if (!devRes.ok) {
      check(checks, 'iphone', 'usb_device', 'FAIL',
        `xcrun devicectl list devices failed (exit=${devRes.status}, err=${(devRes.stderr || devRes.error || 'timeout').slice(0, 160)})`,
        'Ensure Xcode Command Line Tools & CoreDeviceService are healthy and retry');
    } else {
      let devices = [];
      try {
        const parsed = JSON.parse(devRes.stdout);
        devices = parsed.result?.devices || [];
      } catch {}
      const physicalConnected = devices.filter((d) =>
        d.hardwareProperties?.platform === 'iOS'
        && d.hardwareProperties?.reality === 'physical'
        && d.connectionProperties?.tunnelState === 'connected'
      );
      if (physicalConnected.length === 0) {
        check(checks, 'iphone', 'usb_device', 'FAIL', 'No connected physical iPhone found via `xcrun devicectl list devices --json-output -`', 'Plug in iPhone via USB, unlock, and trust this Mac');
      } else {
        const dev = physicalConnected[0];
        const rawUdid = dev.hardwareProperties?.udid || null;
        const masked = maskUdid(rawUdid);
        const name = dev.deviceProperties?.name || 'iPhone';
        const osVer = dev.deviceProperties?.osVersionNumber || '?';
        const transport = dev.connectionProperties?.transportType || '?';
        // BAN-21: only store and emit redacted UDID
        meta.iphoneUdidMasked = masked;
        check(checks, 'iphone', 'usb_device', 'PASS', `${name} (iOS ${osVer}, ${transport}, udid=${masked})`);

        if (rawUdid) {
          const iApps = runCmd('xcrun', ['devicectl', 'device', 'info', 'apps', '--device', rawUdid], 20000);
          if (!iApps.ok) {
            check(checks, 'iphone', 'single_copy_ban17', 'WARN',
              `devicectl device info apps failed (exit=${iApps.status} — phone may be locked): ${(iApps.stderr || iApps.error || '').slice(0, 140)}`,
              'Unlock iPhone and retry doctor');
            check(checks, 'iphone', 'xcuitest_runner', 'WARN', 'Skipped runner check because devicectl device info apps failed (phone locked?)');
          } else {
            const bmLines = iApps.stdout.split('\n').filter((l) => /belliedmonkey/i.test(l) && !/wda|runner|spike/i.test(l));
            const hasRunner = /s56uitests\.xctrunner/i.test(iApps.stdout);

            if (bmLines.length === 1) {
              check(checks, 'iphone', 'single_copy_ban17', 'PASS', `Installed on iPhone: ${bmLines[0].trim()}`);
            } else if (bmLines.length === 0) {
              check(checks, 'iphone', 'single_copy_ban17', 'WARN', 'BelliedMonkey Translator not installed on iPhone', 'Install with `xcrun devicectl device install app --device <UDID> "<.app>"`');
            } else {
              check(checks, 'iphone', 'single_copy_ban17', 'FAIL', `Multiple BelliedMonkey editions installed on iPhone (§2.0): ${bmLines.map((s) => s.trim()).join(' | ')}`, 'Uninstall one edition before verifying');
            }

            const ddRunner = resolveWorktreePath('.local/spike/S6/dd-runner');
            if (hasRunner && fs.existsSync(ddRunner)) {
              check(checks, 'iphone', 'xcuitest_runner', 'PASS', 'S56UITests-Runner installed on iPhone and .local/spike/S6/dd-runner present');
            } else {
              check(checks, 'iphone', 'xcuitest_runner', 'WARN', `runnerOnPhone=${hasRunner} ddRunnerDir=${fs.existsSync(ddRunner)}`, 'Build runner per tools/ios-runner/README.md (or symlink .local/spike into worktree)');
            }
          }
        }
      }
    }

    if (!appsQueryOk) {
      check(checks, 'iphone', 'mirroring_mic_conflict', 'WARN', 'Could not verify iPhone Mirroring state (cua-driver list_apps failed)', 'Confirm manually that iPhone Mirroring is quit before mic tests (DEV-05)');
    } else {
      const mirroringRunning = runningApps.some((a) => a.bundle_id === 'com.apple.ScreenContinuity' && a.running);
      if (mirroringRunning) {
        check(checks, 'iphone', 'mirroring_mic_conflict', 'WARN', 'iPhone Mirroring is running — it steals iPhone microphone (all-zero PCM, DEV-05)!', 'Quit iPhone Mirroring before any speech/mic verification');
      } else {
        check(checks, 'iphone', 'mirroring_mic_conflict', 'PASS', 'iPhone Mirroring not running (safe for iPhone mic tests)');
      }
    }

    const simBooted = runCmd('xcrun', ['simctl', 'list', 'devices', 'booted']);
    const bootedCount = simBooted.stdout.split('\n').filter((l) => /\(Booted\)/.test(l)).length;
    if (bootedCount > 0) {
      check(checks, 'iphone', 'sim_channel_conflict', 'WARN', `${bootedCount} iOS Simulator(s) booted — can steal LAN control channel (§0.4.2)`, 'Run `xcrun simctl shutdown all` before real-device LAN tests');
    } else {
      check(checks, 'iphone', 'sim_channel_conflict', 'PASS', 'No booted iOS Simulators');
    }

    if (!appsQueryOk) {
      check(checks, 'iphone', 'quicktime_viewfinder', 'WARN', 'Could not check QuickTime Player state (cua-driver list_apps failed)');
    } else {
      const qtRunning = runningApps.some((a) => a.bundle_id === 'com.apple.QuickTimePlayerX' && a.running);
      check(checks, 'iphone', 'quicktime_viewfinder', qtRunning ? 'PASS' : 'WARN',
        qtRunning ? 'QuickTime Player is running (confirm Movie Recording source = iPhone, Mic = None, Float on Top)' : 'QuickTime Player not running (needed as live iPhone viewfinder for DEV-01 recording)');
    }
  }

  // ── 4. Chrome Extension checks ──────────────────────────────────────────────
  if (opts.surface === 'all' || opts.surface === 'chrome') {
    const candidates = [
      process.env.CHROME_BIN,
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    ].filter(Boolean);
    const chromeBin = candidates.find((p) => { try { fs.accessSync(p, fs.constants.X_OK); return true; } catch { return false; } });
    if (!chromeBin) {
      check(checks, 'chrome', 'chrome_binary', 'FAIL', 'Google Chrome binary not found', 'Install Google Chrome or set CHROME_BIN');
    } else if (pinsProfile(chromeBin)) {
      check(checks, 'chrome', 'chrome_binary', 'FAIL', `CHROME_BIN wrapper (${chromeBin}) hardcodes --user-data-dir or --remote-debugging-port, breaking throwaway profiles`, 'Unset CHROME_BIN or use a forwarding wrapper that does not pin profile/port');
    } else {
      const cVer = runCmd(chromeBin, ['--version']);
      check(checks, 'chrome', 'chrome_binary', 'PASS', `${cVer.stdout} (${chromeBin})`);
    }

    const distDirName = opts.flavor === 'china' ? 'dist-china' : 'dist';
    const distDir = path.join(ROOT, distDirName);
    const distManifestPath = path.join(distDir, 'manifest.json');
    if (!fs.existsSync(distManifestPath)) {
      const cmd = opts.flavor === 'china' ? 'env -u NODE_OPTIONS node build.js --flavor china' : 'env -u NODE_OPTIONS node build.js';
      check(checks, 'chrome', 'dist_freshness', 'FAIL', `${distDirName}/manifest.json missing`, `Run \`${cmd}\` (or add MT_ALLOW_PLACEHOLDER_BACKEND=1 for local preview only)`);
    } else {
      const distManifest = JSON.parse(fs.readFileSync(distManifestPath, 'utf8'));
      const notShippable = fs.existsSync(path.join(distDir, '.not-shippable'));
      const distMtime = newestMtimeMs(distDir);
      const srcMtime = Math.max(
        newestMtimeMs(path.join(ROOT, 'extension')),
        newestMtimeMs(path.join(ROOT, 'src')),
        newestMtimeMs(path.join(ROOT, 'build')),
        newestMtimeMs(path.join(ROOT, 'build.js')),
      );
      if (distManifest.version !== pkg.version) {
        check(checks, 'chrome', 'dist_freshness', 'FAIL', `${distDirName}/ version (${distManifest.version}) != package.json (${pkg.version})`, 'Rebuild extension dist/');
      } else if (srcMtime > distMtime + 1000) {
        check(checks, 'chrome', 'dist_freshness', 'WARN', `${distDirName}/ is older than extension/, src/, or build/ — rebuild before testing`, 'Run `env -u NODE_OPTIONS node build.js`');
      } else {
        check(checks, 'chrome', 'dist_freshness', notShippable ? 'WARN' : 'PASS',
          `${distDirName}/ fresh (v${distManifest.version}${notShippable ? ', LOCAL PREVIEW ONLY — .not-shippable present per BEL-259' : ''})`);
      }
    }
  }

  const failCount = checks.filter((c) => c.level === 'FAIL').length;
  const warnCount = checks.filter((c) => c.level === 'WARN').length;
  const summary = { ...meta, ok: failCount === 0, failCount, warnCount, checks };

  if (opts.json) {
    console.log(JSON.stringify(summary, null, 2));
  } else {
    console.log(`=== verify-app doctor (surface=${opts.surface}, flavor=${opts.flavor}, HEAD=${meta.head}, v${meta.version}) ===`);
    for (const c of checks) {
      const icon = c.level === 'PASS' ? '✓' : (c.level === 'WARN' ? '!' : '✗');
      console.log(`  [${icon} ${c.level.padEnd(4)}] (${c.area}) ${c.name}: ${c.detail}`);
      if (c.fix) console.log(`           -> ${c.fix}`);
    }
    console.log(`Summary: ${failCount} FAIL, ${warnCount} WARN, ${checks.length - failCount - warnCount} PASS`);
  }
  process.exit(failCount === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error(err.stack || err.message);
  process.exit(1);
});
