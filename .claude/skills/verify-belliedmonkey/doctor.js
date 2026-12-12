#!/usr/bin/env node
// Read-only: is this machine's instance worth driving?
// Does not launch Chrome, does not write extension storage, does not POST /eval.
//
//   node .claude/skills/verify-belliedmonkey/doctor.js
//   node .claude/skills/verify-belliedmonkey/doctor.js --flavor china
//   node .claude/skills/verify-belliedmonkey/doctor.js --app "/abs/path/App.app"
//
// Exit 0 when worthDrivingRealProvider is true. Exit 1 when it is not
// (the JSON report is still the whole answer). Exit 2 on a bad invocation.
'use strict';

const fs = require('fs');
const http = require('http');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..', '..', '..');
const LAUNCHER_CANDIDATES = [
  process.env.CHROME_BIN,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
];

function argValue(flag) {
  const i = process.argv.indexOf(flag);
  if (i < 0) return null;
  const v = process.argv[i + 1];
  if (!v || v.startsWith('--')) {
    console.error('缺少 ' + flag + ' 的参数');
    process.exit(2);
  }
  return v;
}

function dieUsage(msg) {
  console.error(msg);
  console.error('用法: node .claude/skills/verify-belliedmonkey/doctor.js [--flavor global|china] [--app <path.app>]');
  process.exit(2);
}

const flavor = argValue('--flavor') || 'global';
const appPath = argValue('--app');
const known = new Set(['--flavor', '--app']);
for (let i = 2; i < process.argv.length; i++) {
  const a = process.argv[i];
  if (!a.startsWith('--')) continue;
  if (!known.has(a)) dieUsage('不认识的参数: ' + a);
  i += 1;
}
if (flavor !== 'global' && flavor !== 'china') dieUsage('flavor 只能是 global 或 china');

function which(name) {
  const r = spawnSync('which', [name], { encoding: 'utf8' });
  if (r.status !== 0) return null;
  const line = (r.stdout || '').trim().split('\n')[0];
  return line || null;
}

function executable(p) {
  if (!p) return false;
  try { fs.accessSync(p, fs.constants.X_OK); return true; } catch (_) { return false; }
}

// A shell wrapper that hardcodes --user-data-dir or a fixed debugging port
// makes every launch share one profile. chrome.js cannot undo a flag the
// wrapper put in front of the caller's arguments (Chrome keeps the first).
function pinsProfile(bin) {
  if (!bin || !executable(bin)) return false;
  let st;
  try { st = fs.statSync(bin); } catch (_) { return false; }
  if (!st.isFile() || st.size > 65536) return false;
  let text;
  try { text = fs.readFileSync(bin, 'utf8'); } catch (_) { return false; }
  if (!text.startsWith('#!')) return false;
  if (/--user-data-dir=/.test(text)) return true;
  const port = text.match(/--remote-debugging-port=(\d+)/);
  return !!(port && port[1] !== '0');
}

function readJson(p) {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch (_) { return null; }
}

function parseKeys() {
  const file = path.join(ROOT, '.local', 'keys.md');
  if (!fs.existsSync(file)) return { present: false, values: {} };
  const values = {};
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    const m = /^\s*([A-Za-z][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!m) continue;
    const v = m[2].trim();
    if (v) values[m[1]] = v;
  }
  return { present: true, values };
}

function looksLikeFreeGoogleUrl(url) {
  const u = String(url || '').toLowerCase();
  return u.includes('translate.googleapis.com') || u.includes('/translate_a');
}

function classifyProvider(keys, providers) {
  const id = keys.values.provider || '';
  const endpoint = keys.values.apiBaseUrl || '';
  const entry = id ? providers.find((p) => p.id === id) : null;
  const freeByType = !!(entry && entry.type === 'google');
  const freeByUrl = looksLikeFreeGoogleUrl(endpoint);
  const base = {
    source: '.local/keys.md',
    id: id || null,
    knownToRegistry: !id ? null : !!entry,
    keyFilled: !!keys.values.apiKey,
    endpointFilled: !!keys.values.apiBaseUrl,
    // The address itself stays out of the report.
    freeGoogle: freeByType || freeByUrl,
    runningStorageUnread: true,
  };
  if (!keys.present) {
    return Object.assign(base, {
      ok: false,
      phrase: '没有读到已配置的提供方',
      detail: '没有 .local/keys.md。verification-spec §0.3 的凭证册不在这台机器上。',
    });
  }
  if (!id) {
    return Object.assign(base, {
      ok: false,
      phrase: '没有读到已配置的提供方',
      detail: 'keys.md 的 provider 槽是空的。global 源码 background.js 的默认 provider 是免费 Google 端点；没改过的安装会走那条端点。Doctor 不把这个默认值当成已配置。',
    });
  }
  if (!entry) {
    return Object.assign(base, {
      ok: false,
      phrase: '没有读到已配置的提供方',
      detail: 'provider 槽的 id 不在 build/providers.config.js 里。',
    });
  }
  if (freeByType || freeByUrl) {
    return Object.assign(base, {
      ok: false,
      phrase: '当前提供方是免费 Google 端点，不能当作验证基线',
      detail: 'type=google 的注册表条目，或端点地址落在 translate.googleapis.com / translate_a。不改去另一个写死的供应商。',
    });
  }
  if (entry.needsKey && !keys.values.apiKey) {
    return Object.assign(base, {
      ok: false,
      phrase: '没有读到已配置的提供方',
      detail: 'provider 槽有 id，但这条注册表记录 needsKey，key 槽是空的。',
    });
  }
  if (entry.requiresEndpoint && !keys.values.apiBaseUrl) {
    return Object.assign(base, {
      ok: false,
      phrase: '没有读到已配置的提供方',
      detail: 'provider 槽有 id，但这条注册表记录 requiresEndpoint，端点槽是空的。',
    });
  }
  return Object.assign(base, {
    ok: true,
    phrase: '已配置一个非免费 Google 的提供方',
    detail: 'id 来自 keys.md，对照 build/providers.config.js 的 type。不是 DeepSeek 专项检查。',
  });
}

function manifestVersion(dir) {
  const j = readJson(path.join(ROOT, dir, 'manifest.json'));
  return j && j.version ? j.version : null;
}

function sourceNewerThanDist(distRel) {
  const srcRoot = path.join(ROOT, 'extension');
  const distRoot = path.join(ROOT, distRel);
  const stale = [];
  const pushStale = (rel) => {
    if (stale.length < 20 && !stale.includes(rel)) stale.push(rel);
  };
  const walk = (dir, depth) => {
    if (depth > 8 || stale.length >= 20) return;
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return; }
    for (const e of entries) {
      if (e.name === 'node_modules' || e.name.startsWith('.')) continue;
      const src = path.join(dir, e.name);
      if (e.isDirectory()) { walk(src, depth + 1); continue; }
      if (!e.isFile() || e.name.endsWith('.jsx')) continue;
      const rel = path.relative(srcRoot, src);
      const dist = path.join(distRoot, rel);
      let srcStat;
      try { srcStat = fs.statSync(src); } catch (_) { continue; }
      let distStat = null;
      try { distStat = fs.statSync(dist); } catch (_) { distStat = null; }
      if (!distStat || srcStat.mtimeMs > distStat.mtimeMs + 1000) {
        pushStale(rel);
        if (stale.length >= 20) return;
      }
    }
  };
  if (fs.existsSync(srcRoot) && fs.existsSync(distRoot)) walk(srcRoot, 0);

  // build.js bundles extension-side src/ (everything except src/app/) and build/ configs into dist/.
  let distMtime = null;
  try { distMtime = fs.statSync(path.join(distRoot, 'manifest.json')).mtimeMs; } catch (_) { distMtime = null; }
  if (distMtime != null && stale.length < 20) {
    try {
      const uiCfg = require(path.join(ROOT, 'build', 'ui-entries.config.js'));
      for (const entry of (uiCfg && uiCfg.ENTRIES) || []) {
        if (!entry || !entry.out) continue;
        const outPath = path.join(distRoot, entry.out);
        if (!fs.existsSync(outPath)) pushStale(entry.out);
      }
    } catch (_) {}
    const checkTree = (dir, skipNames, depth) => {
      if (depth > 8 || stale.length >= 20) return;
      let entries;
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return; }
      for (const e of entries) {
        if (e.name === 'node_modules' || e.name.startsWith('.') || skipNames.has(e.name)) continue;
        const full = path.join(dir, e.name);
        if (e.isDirectory()) { checkTree(full, skipNames, depth + 1); continue; }
        if (!e.isFile() || !/\.(js|jsx|css|json)$/.test(e.name)) continue;
        let st;
        try { st = fs.statSync(full); } catch (_) { continue; }
        if (st.mtimeMs > distMtime + 1000) {
          pushStale(path.relative(ROOT, full));
          if (stale.length >= 20) return;
        }
      }
    };
    const buildJs = path.join(ROOT, 'build.js');
    try {
      if (fs.statSync(buildJs).mtimeMs > distMtime + 1000) pushStale('build.js');
    } catch (_) {}
    const buildDir = path.join(ROOT, 'build');
    if (fs.existsSync(buildDir)) checkTree(buildDir, new Set(['app-bundle.js']), 0);
    const srcDir = path.join(ROOT, 'src');
    if (fs.existsSync(srcDir)) checkTree(srcDir, new Set(['app']), 0);
  }
  return stale;
}

function ping(port) {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port, path: '/ping', timeout: 400 }, (res) => {
      let d = '';
      res.on('data', (c) => { d += c; if (d.length > 400) res.destroy(); });
      res.on('end', () => {
        let body = null;
        try { body = JSON.parse(d); } catch (_) {}
        const bridge = !!(body && body.bridge === 'mt-test' && body.ok === true);
        resolve({ port, status: res.statusCode, bridge, occupied: !bridge });
      });
    });
    req.on('timeout', () => { req.destroy(); resolve(null); });
    req.on('error', () => resolve(null));
  });
}

function gitHead() {
  const r = spawnSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: ROOT, encoding: 'utf8' });
  return r.status === 0 ? (r.stdout || '').trim() : null;
}

function sourceDefaultProvider() {
  const bg = path.join(ROOT, 'extension', 'background.js');
  try {
    const m = /provider:\s*'([a-z0-9_]+)'/.exec(fs.readFileSync(bg, 'utf8'));
    return m ? m[1] : null;
  } catch (_) { return null; }
}

(async () => {
  const pkg = readJson(path.join(ROOT, 'package.json')) || {};
  const providers = require(path.join(ROOT, 'build/providers.config.js'));
  const keys = parseKeys();
  const provider = classifyProvider(keys, providers);
  const distRel = flavor === 'china' ? 'dist-china' : 'dist';
  const version = manifestVersion(distRel);
  const staleFiles = version ? sourceNewerThanDist(distRel) : [];
  const dist = {
    dir: distRel,
    present: !!version,
    version,
    packageVersion: pkg.version || null,
    versionMatchesPackage: !!version && version === pkg.version,
    sourceNewer: staleFiles,
    fresh: !!version && version === pkg.version && staleFiles.length === 0,
  };

  let app = { checked: false, fresh: null, exitCode: null };
  if (appPath) {
    const script = path.join(ROOT, 'scripts', 'check-app-freshness.js');
    const r = spawnSync(process.execPath, [script, appPath, flavor], { cwd: ROOT, encoding: 'utf8' });
    app = {
      checked: true,
      path: appPath,
      flavor,
      fresh: r.status === 0,
      exitCode: r.status,
      output: ((r.stdout || '') + (r.stderr || '')).slice(0, 4000),
    };
  }

  const launcherHit = LAUNCHER_CANDIDATES.filter(Boolean).find(executable) || null;
  const onPath = ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser']
    .map((n) => ({ name: n, path: which(n) }))
    .filter((x) => x.path);
  const pinning = [];
  for (const c of [launcherHit].concat(onPath.map((x) => x.path))) {
    if (c && pinsProfile(c) && !pinning.includes(c)) pinning.push(c);
  }
  const suggested = onPath.map((x) => x.path).find((p) => executable(p) && !pinsProfile(p)) || null;
  const chrome = {
    env: process.env.CHROME_BIN || null,
    launcherCandidate: launcherHit,
    launcherWouldMiss: !launcherHit,
    pinningWrappers: pinning,
    suggestedBin: launcherHit && !pinsProfile(launcherHit) ? null : suggested,
    forwarder: path.join('.claude', 'skills', 'verify-belliedmonkey', 'chrome-forward.sh'),
  };

  const ports = [];
  for (let p = 8790; p <= 8799; p++) {
    const hit = await ping(p);
    if (hit) ports.push(hit);
  }

  let safari = { checked: false, lines: [], count: null };
  if (process.platform === 'darwin' && which('pluginkit')) {
    const r = spawnSync('pluginkit', ['-m', '-p', 'com.apple.Safari.web-extension'], { encoding: 'utf8' });
    const lines = (r.stdout || '').split('\n').filter((l) => /belliedmonkey/i.test(l));
    safari = { checked: true, lines, count: lines.length };
  }

  const tools = {
    node: process.version,
    nodeOkForCdp: Number(process.versions.node.split('.')[0]) >= 22,
    xcodebuild: which('xcodebuild'),
    simctl: which('simctl'),
    pluginkit: which('pluginkit'),
  };

  const blockers = [];
  if (!dist.fresh) {
    blockers.push(dist.present
      ? distRel + ' 与当前源码或 package.json 不一致。先重跑 node build.js，陈旧产物不能当结论。'
      : '没有 ' + distRel + '/。先 node build.js' + (flavor === 'china' ? ' --flavor china' : '') + '。');
  }
  if (!provider.ok) blockers.push(provider.phrase + '。' + provider.detail);
  if (app.checked && !app.fresh) blockers.push('verify:app-fresh 未过。已安装的 .app 不能当证据。');
  if (!app.checked) {
    app.note = '没有传入 .app 路径。装过的 App 包在跑过 npm run verify:app-fresh -- "<.app>" 之前不能当证据。只驱扩展时，这一条不挡 worthDrivingRealProvider。';
  }
  if (pinning.length && process.env.CHROME_BIN && pinning.includes(process.env.CHROME_BIN)) {
    blockers.push('CHROME_BIN 写死了 user-data-dir 或调试端口，实例没有隔离。');
  }
  if (safari.checked && safari.count > 1) {
    blockers.push('pluginkit 看到不止一份大肚猴翻译。verification-spec §2.0：先卸载多余的那份，本轮此前观测作废。');
  }

  const worthDrivingRealProvider = blockers.length === 0;

  const report = {
    worthDrivingRealProvider,
    head: gitHead(),
    flavor,
    packageVersion: pkg.version || null,
    sourceDefaultProvider: sourceDefaultProvider(),
    dist,
    app,
    provider,
    debugBridge: {
      ports,
      note: '只发了 GET /ping。没有 POST /eval。/ping 通只说明有一个 DEBUG 包在听，不说明里面配的是哪个提供方，也不代替用户点过界面。',
    },
    chrome,
    safari,
    tools,
    blockers,
    coexistence: 'verification-spec §2.0：同一台机器不要同时装国际版和中国版。测完一个要卸载，不是只退出。',
  };

  console.log(JSON.stringify(report, null, 2));
  process.exit(worthDrivingRealProvider ? 0 : 1);
})().catch((e) => {
  console.error('doctor failed:', (e && e.stack) || e);
  process.exit(1);
});
