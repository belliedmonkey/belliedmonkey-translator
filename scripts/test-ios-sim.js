#!/usr/bin/env node
// scripts/test-ios-sim.js — BEL-361 (T2-0): 分层验证矩阵的 Tier 1 iOS 模拟器驱动（iPhone / iPad × global / china）。
// docs/verification-spec.md §0.6。
//
// 模拟器进程运行在宿主 Mac 上，它的 127.0.0.1 就是宿主的 127.0.0.1，因此复用同一套
// DEBUG-only MTTestBridge（127.0.0.1:8790–8799：/ping · /eval · /perf · /perf/reset）。
//
// 用法：
//   env -u NODE_OPTIONS node scripts/test-ios-sim.js --flavor global --device iphone --probe
//   env -u NODE_OPTIONS node scripts/test-ios-sim.js --flavor china --device ipad --skip-build --rt --out /tmp/sim-rt.json
//   env -u NODE_OPTIONS node scripts/test-ios-sim.js --skip-build --eval '__mtTest.state()'

'use strict';

const { spawnSync, execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const PORTS = [];
for (let p = 8790; p <= 8799; p++) PORTS.push(p);
let BASE = null;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(...a);
const die = (msg) => { console.error('✗ ' + msg); process.exit(1); };

function cleanEnv() {
  const env = { ...process.env };
  for (const k of ['http_proxy', 'https_proxy', 'HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'all_proxy']) {
    delete env[k];
  }
  delete env.MARKETING_VERSION;
  return env;
}

function parseArgs(argv) {
  let flavor = 'global';
  let device = 'iphone';
  let skipBuild = false;
  let probeOnly = false;
  let rtMode = false;
  let evalExpr = null;
  let outJson = null;
  let iters = 10;

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--flavor' && argv[i + 1]) flavor = argv[++i].trim().toLowerCase();
    else if (a.startsWith('--flavor=')) flavor = a.slice('--flavor='.length).trim().toLowerCase();
    else if (a === '--device' && argv[i + 1]) device = argv[++i].trim();
    else if (a.startsWith('--device=')) device = a.slice('--device='.length).trim();
    else if (a === '--skip-build') skipBuild = true;
    else if (a === '--probe') probeOnly = true;
    else if (a === '--rt') rtMode = true;
    else if (a === '--eval' && argv[i + 1]) evalExpr = argv[++i];
    else if (a === '--out' && argv[i + 1]) outJson = argv[++i];
    else if (a === '--iters' && argv[i + 1]) {
      const n = parseInt(argv[++i], 10);
      if (Number.isFinite(n) && n > 0) iters = n;
    }
  }
  if (flavor !== 'china') flavor = 'global';
  return { flavor, device, skipBuild, probeOnly, rtMode, evalExpr, outJson, iters };
}

// ── 端点客户端（127.0.0.1:8790–8799）──────────────────────────────────────────
async function pingAt(base) {
  try {
    const r = await fetch(`${base}/ping`);
    const j = await r.json();
    return !!(j && j.ok && j.bridge === 'mt-test');
  } catch (_) { return false; }
}

async function findBase() {
  for (const p of PORTS) {
    const base = `http://127.0.0.1:${p}`;
    if (await pingAt(base)) return base;
  }
  return null;
}

async function waitPing(ms) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    BASE = await findBase();
    if (BASE) return true;
    await sleep(300);
  }
  return false;
}

async function evalJs(js) {
  const r = await fetch(`${BASE}/eval`, { method: 'POST', body: js });
  if (!r.ok) throw new Error(`/eval HTTP ${r.status}`);
  return r.json();
}

async function evalOk(js) {
  const j = await evalJs(js);
  if (!j.ok) throw new Error('eval 失败: ' + (j.error || '?') + ' ← ' + js.slice(0, 120));
  return j.result;
}

async function runAsync(js, timeoutMs) {
  await evalJs(`__mtTest.runAsync(async () => { return (${js}) })`).catch(() => {});
  const t0 = Date.now();
  for (;;) {
    const r = await evalJs('__mtTest.last()');
    if (r && r.result) {
      if (!r.result.ok) throw new Error('runAsync 页内异常: ' + (r.result.error || '?'));
      return r.result.value;
    }
    if (Date.now() - t0 > (timeoutMs || 60000)) throw new Error('runAsync 超时 ← ' + js.slice(0, 120));
    await sleep(150);
  }
}

async function getPerfSpans() {
  const r = await fetch(`${BASE}/perf`);
  if (!r.ok) throw new Error(`/perf HTTP ${r.status}`);
  return r.json();
}

async function resetPerfSpans() {
  const r = await fetch(`${BASE}/perf/reset`, { method: 'POST', body: '' });
  if (!r.ok) throw new Error(`/perf/reset HTTP ${r.status}`);
  return r.json();
}

// ── Xcode / Simulator 工具 ───────────────────────────────────────────────────
function findXcodeproj(flavor) {
  const rootDir = path.join(ROOT, flavor === 'china' ? 'safari-project-china' : 'safari-project');
  if (!fs.existsSync(rootDir)) {
    die(`工程目录不存在：${rootDir} —— 先跑 bash build-safari.sh${flavor === 'china' ? ' china' : ''}`);
  }
  for (const name of fs.readdirSync(rootDir)) {
    const sub = path.join(rootDir, name);
    if (!fs.statSync(sub).isDirectory()) continue;
    const proj = fs.readdirSync(sub).find((f) => f.endsWith('.xcodeproj'));
    if (proj) return path.join(sub, proj);
  }
  die(`在 ${rootDir} 下找不到 .xcodeproj`);
}

function findIosScheme(projPath) {
  const out = execFileSync('xcodebuild', ['-project', projPath, '-list', '-json'], {
    encoding: 'utf8', env: cleanEnv(),
  });
  const info = JSON.parse(out);
  const schemes = (info && info.project && info.project.schemes) || [];
  const match = schemes.find((s) => /\(iOS\)/i.test(s)) || schemes[0];
  if (!match) die(`工程 ${projPath} 里找不到 iOS scheme`);
  return match;
}

function pickSimulator(deviceQuery) {
  const out = execFileSync('xcrun', ['simctl', 'list', 'devices', 'available', '--json'], {
    encoding: 'utf8', env: cleanEnv(),
  });
  const data = JSON.parse(out);
  const all = [];
  for (const [runtime, list] of Object.entries(data.devices || {})) {
    if (!/iOS/i.test(runtime)) continue;
    for (const d of list || []) {
      if (d.isAvailable) all.push(Object.assign({}, d, { runtime }));
    }
  }
  if (!all.length) die('本机没有可用的 iOS 模拟器');

  const q = String(deviceQuery || 'iphone').toLowerCase();
  const byUdid = all.find((d) => d.udid.toLowerCase() === q);
  if (byUdid) return byUdid;

  const matcher = q === 'ipad'
    ? (d) => /ipad/i.test(d.name)
    : q === 'iphone'
      ? (d) => /iphone/i.test(d.name)
      : (d) => d.name.toLowerCase().includes(q);

  const candidates = all.filter(matcher);
  if (!candidates.length) die(`找不到匹配的 iOS 模拟器（--device ${deviceQuery}）`);
  // 优先已经 Booted 的，再取最新版本里最新型号
  const booted = candidates.find((d) => d.state === 'Booted');
  return booted || candidates[candidates.length - 1];
}

function limitProvidersChina(text, what, keep) {
  const re = /^ {2}providers:\s*\[[^\]]*\],/m;
  if (!re.test(text)) return text;
  const list = keep.map((p) => `'${p}'`).join(', ');
  return text.replace(re, `  providers: [${list}], // CHINA build`);
}

function buildAndLaunchSim(opts) {
  const env = cleanEnv();
  const flavor = opts.flavor;
  const { buildAppBundle } = require(path.join(ROOT, 'build', 'app-bundle.js'));
  const { buildExtBundle } = require(path.join(ROOT, 'build', 'ext-bundle.js'));

  log(`▶ 重建 ${flavor} App 包（带 __mtTest）`);
  if (flavor === 'china') {
    const b = spawnSync('node', [path.join(ROOT, 'build.js'), '--flavor', 'china'], { stdio: 'inherit', env });
    if (b.status !== 0) die('node build.js --flavor china 失败');
    const distChina = path.join(ROOT, 'dist-china');
    buildAppBundle(path.join(ROOT, 'dist-app-china'), log, {
      genRoot: distChina,
      flavor: 'china',
      sentryFlavor: 'china',
      rewriteHostLiterals: true,
      limitProviders: limitProvidersChina,
      testHarness: true,
    });
    buildExtBundle(path.join(ROOT, 'dist-app-china'), log, { genRoot: distChina });
  } else {
    const b = spawnSync('node', [path.join(ROOT, 'build.js'), '--flavor', 'china'], { stdio: 'ignore', env });
    if (b.status !== 0) log('  （提示：dist-china 刷包失败，若 app:sync 报过期请先单独构建 china flavor）');
    buildAppBundle(path.join(ROOT, 'dist-app'), log, { sentryFlavor: 'global', testHarness: true });
    buildExtBundle(path.join(ROOT, 'dist-app'), log, {});
  }

  log('▶ npm run app:sync');
  const sync = spawnSync('node', [path.join(ROOT, 'scripts', 'sync-app-assets.js')], { stdio: 'inherit', env });
  if (sync.status !== 0) die('app:sync 失败');

  const sim = pickSimulator(opts.device);
  log(`▶ 选用模拟器：${sim.name} (${sim.udid}, ${sim.state})`);
  if (sim.state !== 'Booted') {
    spawnSync('xcrun', ['simctl', 'boot', sim.udid], { stdio: 'inherit', env });
    spawnSync('xcrun', ['simctl', 'bootstatus', sim.udid, '-b'], { stdio: 'inherit', env });
  }

  const proj = findXcodeproj(flavor);
  const scheme = findIosScheme(proj);
  const dd = path.join(ROOT, '.local', `ios-sim-dd-${flavor}`);
  log(`▶ xcodebuild iOS Simulator Debug (${scheme})`);
  const xb = spawnSync('xcodebuild', [
    '-project', proj,
    '-scheme', scheme,
    '-configuration', 'Debug',
    '-sdk', 'iphonesimulator',
    '-destination', `id=${sim.udid}`,
    '-derivedDataPath', dd,
    'build',
  ], { stdio: 'inherit', env });
  if (xb.status !== 0) die('xcodebuild (iphonesimulator) 失败');

  const prodDir = path.join(dd, 'Build', 'Products', 'Debug-iphonesimulator');
  const appName = fs.existsSync(prodDir) && fs.readdirSync(prodDir).find((f) => f.endsWith('.app'));
  if (!appName) die(`找不到模拟器的 .app 产物：${prodDir}`);
  const appPath = path.join(prodDir, appName);
  const bundleId = flavor === 'china' ? 'com.belliedmonkeytranslator.cn' : 'com.belliedmonkeytranslator';

  log(`▶ simctl install & launch (${bundleId})`);
  spawnSync('xcrun', ['simctl', 'terminate', sim.udid, bundleId], { stdio: 'ignore', env });
  const inst = spawnSync('xcrun', ['simctl', 'install', sim.udid, appPath], { stdio: 'inherit', env });
  if (inst.status !== 0) die('simctl install 失败');
  const launch = spawnSync('xcrun', ['simctl', 'launch', sim.udid, bundleId], { stdio: 'inherit', env });
  if (launch.status !== 0) die('simctl launch 失败');
  return sim;
}

// ── 汇总工具 ─────────────────────────────────────────────────────────────────
function percentile(arr, p) {
  const nums = arr.filter((x) => typeof x === 'number' && Number.isFinite(x)).sort((a, b) => a - b);
  if (!nums.length) return null;
  if (nums.length === 1) return Math.round(nums[0] * 100) / 100;
  const pos = (p / 100) * (nums.length - 1);
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  const v = lo === hi ? nums[lo] : nums[lo] + (nums[hi] - nums[lo]) * (pos - lo);
  return Math.round(v * 100) / 100;
}

function summarizeNativeSpans(spans) {
  const map = new Map();
  for (const s of Array.isArray(spans) ? spans : []) {
    const key = String(s.name || 'unknown');
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(s);
  }
  const rows = [];
  for (const [name, list] of map.entries()) {
    const durs = list.map((x) => Number(x.durMs)).filter(Number.isFinite);
    const mainCount = list.filter((x) => x.isMainThread).length;
    rows.push({
      name,
      n: list.length,
      mainThreadCount: mainCount,
      p50: percentile(durs, 50),
      p90: percentile(durs, 90),
      p99: percentile(durs, 99),
      max: durs.length ? Math.round(Math.max(...durs) * 100) / 100 : null,
    });
  }
  rows.sort((a, b) => (b.p90 || 0) - (a.p90 || 0));
  return rows;
}

async function runProbe() {
  log('\n═══ Tier 1 iOS Simulator Probe ═══');
  const info = await evalOk(`JSON.stringify({
    v: window.__mtTest && window.__mtTest.v,
    hasRt: !!(window.__mtTest && window.__mtTest.rt),
    width: window.innerWidth,
    height: window.innerHeight,
    flavor: window.MT_FLAVOR || null,
    signedIn: !!(document.getElementById('signed-in') && !document.getElementById('signed-in').hidden),
    nativeSpeech: !!(window.NativeSpeech && NativeSpeech.available && NativeSpeech.available()),
    nativeAudio: !!(window.NativeAudio && NativeAudio.available && NativeAudio.available()),
  })`);
  const parsed = JSON.parse(info);
  const nativeSpans = await getPerfSpans();
  log('  Page:', JSON.stringify(parsed));
  log(`  Native /perf spans buffered: ${nativeSpans.length}`);
  return { page: parsed, nativeSpanCount: nativeSpans.length, nativeSummary: summarizeNativeSpans(nativeSpans) };
}

async function waitHarnessReady(ms) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    try {
      const r = await evalJs('!!(window.__mtTest && window.__mtTest.rt && typeof window.show === "function")');
      if (r && r.ok && r.result === true) return true;
    } catch (_) {}
    await sleep(250);
  }
  return false;
}

async function runRtSuite(opts) {
  log(`\n═══ Tier 1 iOS Simulator RT Suite (${opts.flavor} · ${opts.device} · N=${opts.iters}) ═══`);
  if (!(await waitHarnessReady(30000))) die('30s 内 window.__mtTest.rt 未就绪');
  const wasSignedIn = await evalOk('!!(document.getElementById("signed-in") && !document.getElementById("signed-in").hidden)').catch(() => false);
  if (!wasSignedIn) {
    await runAsync(`(async () => {
      await new Promise((r) => chrome.storage.local.set({
        learnAuth: {
          accessToken: 'offline-rt-probe',
          refreshToken: 'offline-rt-refresh',
          expiresAt: Date.now() + 86400 * 365 * 1000,
          email: 'rt-probe@example.invalid',
          phone: null,
          userId: '00000000-0000-4000-8000-000000000361',
        },
        listenPacksDone: 1,
      }, r));
      return 'seeded';
    })()`, 10000);
    await evalJs('location.reload()').catch(() => {});
    await sleep(1500);
    if (!(await waitHarnessReady(30000))) die('reload 后 window.__mtTest.rt 未就绪');
    for (let k = 0; k < 40; k++) {
      const ok = await evalOk('!!(document.getElementById("signed-in") && !document.getElementById("signed-in").hidden)').catch(() => false);
      if (ok) break;
      await sleep(200);
    }
  }
  await resetPerfSpans();
  const jsSummaryJson = await runAsync(`(async () => {
    const N = ${opts.iters};
    const $ = (id) => document.getElementById(id);
    const rt = window.__mtTest.rt;
    const isWide = window.innerWidth >= 720;
    const settle = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    rt.install();
    rt.reset();

    if ($('signed-in') && !$('signed-in').hidden) {
      for (let i = 0; i < N; i++) {
        if ($('settings-counts')) $('settings-counts').textContent = '';
        await rt.measure('gear_open_settings',
          () => { $('gear').click(); },
          () => !$('app-settings').hidden && ($('settings-counts').textContent || '').length > 0,
          { timeoutMs: 5000 });
        await settle();

        if (!isWide && $('engine_keys_row') && !$('settings-home').hidden) {
          await rt.measure('settings_drill_engines',
            () => { $('engine_keys_row').click(); },
            () => !$('sec-engines').hidden,
            { timeoutMs: 3000 });
          await settle();
          await rt.measure('settings_subpage_back',
            () => { $('settings-subpage-back').click(); },
            () => !$('settings-home').hidden,
            { timeoutMs: 3000 });
          await settle();
        } else if (isWide) {
          const panes = ['sec-langpacks', 'sec-features', 'sec-account', 'sec-about', 'sec-language'];
          const tgt = panes[i % panes.length];
          await rt.measure('settings_sidebar_switch',
            () => { const b = document.querySelector('#settings-nav button[data-sec="' + tgt + '"]'); if (b) b.click(); },
            () => !$(tgt).hidden,
            { timeoutMs: 3000 });
          await settle();
        }

        if ($('app-counts')) $('app-counts').textContent = '';
        await rt.measure('settings_close',
          () => { $('settings-back').click(); },
          () => $('app-settings').hidden && !$('signed-in').hidden && ($('app-counts').textContent || '').length > 0,
          { timeoutMs: 5000 });
        await settle();
      }
      for (let i = 0; i < N; i++) {
        await rt.measure('review_enter',
          () => { $('review').click(); },
          () => !$('review-view').hidden,
          { timeoutMs: 5000 });
        await settle();
        if ($('app-counts')) $('app-counts').textContent = '';
        await rt.measure('review_back',
          () => { $('review-back').click(); },
          () => $('review-view').hidden && !$('signed-in').hidden && ($('app-counts').textContent || '').length > 0,
          { timeoutMs: 5000 });
        await settle();
      }
      if ($('app-docs-entry') && !$('app-docs-entry').hidden) {
        for (let i = 0; i < N; i++) {
          await rt.measure('docs_enter',
            () => { $('app-docs-entry').click(); },
            () => !$('app-docs').hidden,
            { timeoutMs: 4000 });
          await settle();
          await rt.measure('docs_back',
            () => { $('app-docs-back').click(); },
            () => $('app-docs').hidden && !$('signed-in').hidden,
            { timeoutMs: 4000 });
          await settle();
        }
      }
      await wait(100);
    }
    return JSON.stringify({
      width: window.innerWidth,
      height: window.innerHeight,
      signedIn: !!($('signed-in') && !$('signed-in').hidden),
      summary: rt.summary(),
    });
  })()`, 180000);

  const jsRes = JSON.parse(jsSummaryJson);
  const nativeSpans = await getPerfSpans();
  const nativeSummary = summarizeNativeSpans(nativeSpans);

  const report = {
    schema: 'bel361-tier1-sim-rt-v1',
    generatedAt: new Date().toISOString(),
    flavor: opts.flavor,
    device: opts.device,
    viewport: { width: jsRes.width, height: jsRes.height },
    iters: opts.iters,
    signedIn: jsRes.signedIn,
    jsSummary: jsRes.summary,
    nativeSummary,
    nativeSpans,
  };

  log('\n── JS Button RT (P50 / P90 / P99 ms) ──');
  for (const r of (jsRes.summary && jsRes.summary.rows) || []) {
    log(`  ${r.label.padEnd(26)} fb=${r.rt_fb_ms.p50}/${r.rt_fb_ms.p90}/${r.rt_fb_ms.p99}  done=${r.rt_done_ms.p50}/${r.rt_done_ms.p90}/${r.rt_done_ms.p99}  maxGap=${r.maxFrameGapMs}ms`);
  }
  log('\n── Native Swift Spans (/perf) ──');
  for (const s of nativeSummary) {
    log(`  ${s.name.padEnd(24)} n=${s.n} main=${s.mainThreadCount} p50=${s.p50} p90=${s.p90} p99=${s.p99} max=${s.max}ms`);
  }

  if (opts.outJson) {
    fs.mkdirSync(path.dirname(path.resolve(opts.outJson)), { recursive: true });
    fs.writeFileSync(opts.outJson, JSON.stringify(report, null, 2));
    log(`\n✓ JSON 报告已写入 ${opts.outJson}`);
  }
  return report;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.evalExpr) {
    BASE = await findBase();
    if (!BASE) die('MTTestBridge 端点未就绪（127.0.0.1:8790–8799）');
    log(JSON.stringify(await evalOk(opts.evalExpr), null, 2));
    return 0;
  }

  if (!opts.skipBuild) {
    buildAndLaunchSim(opts);
  }

  log('▶ 等 MTTestBridge /ping (127.0.0.1:8790–8799) …');
  if (!(await waitPing(90000))) {
    die('90s 内 /ping 不通 —— 确认模拟器已运行 Debug 包且 MTTestBridge 已编译');
  }
  log(`  ✓ 端点通了 (${BASE})`);

  await runProbe();
  if (opts.probeOnly) return 0;

  if (opts.rtMode) {
    await runRtSuite(opts);
    return 0;
  }

  log('\n✓ iOS Simulator 探针就绪（加 --rt 运行按钮 RT 与 /perf 原生 span 采集）');
  return 0;
}

if (require.main === module) {
  main().then((c) => process.exit(c || 0), (e) => die(e && e.stack || e));
}

module.exports = { parseArgs, summarizeNativeSpans };
