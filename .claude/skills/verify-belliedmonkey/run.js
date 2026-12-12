#!/usr/bin/env node
// Run doctor, then one existing repo script, and keep the log.
//
//   node .claude/skills/verify-belliedmonkey/run.js --feature webpage -- npm run test:smoke
//
// Does not build, does not delete the evidence directory, and does not
// start a second verification stack. The command after -- must be one of
// the drivers named in features/ for that feature.
'use strict';

const fs = require('fs');
const path = require('path');
const { spawn, spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..', '..', '..');
const DOCTOR = path.join(__dirname, 'doctor.js');
const TIMEOUT_MS = 8 * 60 * 1000;

const FIXTURE = {
  webpage: [/test:smoke\b/, /verify-extension-smoke\.js/, /drive-webpage-fab\.js/],
  youtube: [],
  listen: [/test:listen\b/, /verify-listen\.js/],
  onboard: [/test:onboard\b/, /verify-onboard\.js/, /test:signin\b/, /verify-signin-flow\.js/, /test:app\b/, /verify-app-bundle\.js/],
  settings: [/test:smoke\b/, /verify-extension-smoke\.js/],
};
const REAL_PROVIDER = {
  youtube: [/yt-subtitles\.js/, /win-matrix\/chromium\.js/, /win-matrix\/firefox\.js/],
  listen: [/test:mac\b/, /test-mac\.js/],
};
const NEEDS_CHROME = new Set(['webpage', 'listen', 'onboard', 'settings']);

function die(msg, code) {
  console.error(msg);
  process.exit(code || 2);
}

function argValue(flag) {
  const i = process.argv.indexOf(flag);
  if (i < 0) return null;
  return process.argv[i + 1] && !process.argv[i + 1].startsWith('--') ? process.argv[i + 1] : null;
}

const feature = argValue('--feature');
const flavor = argValue('--flavor') || 'global';
const appPath = argValue('--app');
const dd = process.argv.indexOf('--');
if (!feature || !FIXTURE[feature]) die('需要 --feature webpage|youtube|listen|onboard|settings');
if (dd < 0 || dd === process.argv.length - 1) {
  die('需要 -- 后面跟仓库里已有的驱动，例如: -- npm run test:smoke');
}
const command = process.argv.slice(dd + 1);
const joined = command.join(' ');

function matches(list) {
  return (list || []).some((re) => re.test(joined));
}

if (/test:layout\b|run-layout\.js/.test(joined)) {
  die('test:layout 拦截的是免费 Google 端点的几何门（verification-spec §3.2）。本技能不用它当翻译基线。');
}

const fixture = matches(FIXTURE[feature]);
const real = matches(REAL_PROVIDER[feature]);
if (!fixture && !real) {
  die('这条命令不是 features/ 里「' + feature + '」的驱动。看该功能文件的 Driving 一节。');
}
if (/test:mac\b|test-mac\.js/.test(joined) && process.env.MT_VERIFY_ALLOW_TEST_MAC !== '1') {
  die('test:mac 会退出同 bundle id 的已安装 App（含正版国际版）。确认之后才加 MT_VERIFY_ALLOW_TEST_MAC=1。它的文件头写明翻译走免费引擎，译文行不能当成提供方通过。');
}

const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const evidence = path.join(ROOT, '.local', 'verify-belliedmonkey', stamp + '-' + feature);
fs.mkdirSync(evidence, { recursive: true });

const doctorArgs = [DOCTOR, '--flavor', flavor];
if (appPath) doctorArgs.push('--app', appPath);
const doctor = spawnSync(process.execPath, doctorArgs, { cwd: ROOT, encoding: 'utf8' });
fs.writeFileSync(path.join(evidence, 'doctor.json'), doctor.stdout || '');
fs.writeFileSync(path.join(evidence, 'doctor.err'), doctor.stderr || '');
let report = null;
try { report = JSON.parse(doctor.stdout || ''); } catch (_) { report = null; }
if (!report) {
  fs.writeFileSync(path.join(evidence, 'verdict.json'), JSON.stringify({
    passed: false, blocked: true, reason: 'doctor 没有打出 JSON', evidence,
  }, null, 2));
  console.error('doctor 没有打出 JSON。证据留在 ' + evidence);
  process.exit(1);
}

function block(reason) {
  const verdict = {
    passed: false,
    blocked: true,
    reason,
    feature,
    command,
    evidence,
    worthDrivingRealProvider: report.worthDrivingRealProvider,
    providerPhrase: report.provider && report.provider.phrase,
  };
  fs.writeFileSync(path.join(evidence, 'verdict.json'), JSON.stringify(verdict, null, 2));
  console.error(reason);
  console.error('证据留在 ' + evidence);
  process.exit(1);
}

if (!report.dist || !report.dist.fresh) {
  block('产物不新鲜（' + (report.dist && report.dist.dir) + '）。先完成 Launch 里的 node build.js，再驱动。陈旧构建不是结论。');
}
if (report.provider && report.provider.freeGoogle && real) {
  block('keys.md 指向免费 Google 端点。不把这次驱动改到那条端点上。');
}
if (real && report.provider && !report.provider.ok) {
  block('真实提供方驱动需要 doctor 报「已配置一个非免费 Google 的提供方」。当前：' + report.provider.phrase);
}
if (fixture && report.provider && report.provider.freeGoogle) {
  // The fixture script configures its own local endpoint and does not read keys.md.
  // Record the machine default so the log cannot be read as a Google-endpoint pass.
  fs.writeFileSync(path.join(evidence, 'fixture-not-google.txt'),
    '本机 keys.md 指向免费 Google 端点。接下来的仓库脚本如果是夹具门，它自己改用本机 custom_chat / 假端点，不读这条 keys.md。这次通过不算免费 Google 端点通过。\n');
}
const chromeBin = process.env.CHROME_BIN || '';
const pinning = (report.chrome && report.chrome.pinningWrappers) || [];
if (chromeBin && pinning.includes(chromeBin)) {
  block('CHROME_BIN 把 profile 或调试端口写死了。换成本技能的 chrome-forward.sh，或 chrome.js 候选列表里的二进制。');
}
if (NEEDS_CHROME.has(feature) && report.chrome && report.chrome.launcherWouldMiss && !chromeBin) {
  block('test/layout/chrome.js 找不到 Chrome。把 CHROME_BIN 设成 doctor JSON 里的 suggestedBin，或本技能的 chrome-forward.sh。不要用写死 user-data-dir 的包装。');
}
if (appPath && report.app && report.app.checked && !report.app.fresh) {
  block('verify:app-fresh 未过。不要把这个 .app 当证据。');
}

const logPath = path.join(evidence, 'drive.log');
fs.writeFileSync(path.join(evidence, 'command.txt'), joined + '\n');
const child = spawn(command[0], command.slice(1), {
  cwd: ROOT,
  env: Object.assign({}, process.env, { MT_VERIFY_EVIDENCE: evidence, MT_VERIFY_FLAVOR: flavor }),
  detached: true,
  stdio: ['ignore', 'pipe', 'pipe'],
});
const pids = { wrapper: process.pid, child: child.pid, command };
fs.writeFileSync(path.join(evidence, 'pids.json'), JSON.stringify(pids, null, 2));

function tee(stream, dest) {
  stream.on('data', (buf) => {
    dest.write(buf);
    fs.appendFileSync(logPath, buf);
  });
}
tee(child.stdout, process.stdout);
tee(child.stderr, process.stderr);

let timer = null;
let settled = false;
function stopChild(sig) {
  if (!child.pid) return;
  try { process.kill(-child.pid, sig || 'SIGTERM'); } catch (_) {
    try { child.kill(sig || 'SIGTERM'); } catch (_) {}
  }
}
function finish(code, extra) {
  if (settled) return;
  settled = true;
  if (timer) clearTimeout(timer);
  const verdict = Object.assign({
    passed: code === 0,
    blocked: false,
    exitCode: code,
    feature,
    command,
    evidence,
    worthDrivingRealProvider: report.worthDrivingRealProvider,
    providerPhrase: report.provider && report.provider.phrase,
    fixtureGate: fixture,
    finishedAt: new Date().toISOString(),
  }, extra || {});
  const linuxNote = process.platform === 'linux'
    ? 'Linux 上的 Chrome 不在 verification-spec §1 的 11 行矩阵里。'
    : '';
  if (feature === 'webpage' && /drive-webpage-fab\.js/.test(joined)) {
    verdict.doesNotProve = linuxNote + '本驱动使用本机夹具端点与存储预置，只说明在这台机器上点了 #mt-fab 且本机非 Google 端点收到了原文；不证明真实供应商端点，也不代表 verification-spec §1 的 11 行矩阵通过。';
  } else if (feature === 'webpage' && fixture) {
    verdict.doesNotProve = 'verify-extension-smoke.js 在内容脚本里调用 WebpageTranslator.enable()，没有点 #mt-fab。页面译文和端点收包证明的是传输门，不是用户点了悬浮按钮。' + linuxNote + '不代表 11 行矩阵通过。';
  }
  if (/test:mac\b|test-mac\.js/.test(joined)) {
    verdict.doesNotProve = 'test-mac.js 会退出 com.belliedmonkeytranslator（含正版）。文件头写明翻译走免费引擎，译文不能当成提供方通过。';
  }
  fs.writeFileSync(path.join(evidence, 'verdict.json'), JSON.stringify(verdict, null, 2));
  console.log('\n证据目录（清理不会删）: ' + evidence);
  process.exit(code);
}

timer = setTimeout(() => {
  stopChild('SIGTERM');
  finish(124, { timedOut: true });
}, TIMEOUT_MS);
timer.unref();

process.on('SIGINT', () => { stopChild('SIGTERM'); finish(130); });
process.on('SIGTERM', () => { stopChild('SIGTERM'); finish(143); });

child.on('error', (e) => {
  fs.appendFileSync(logPath, String(e && e.stack || e));
  finish(127);
});
child.on('exit', (code, signal) => {
  finish(code == null ? 1 : code, { signal: signal || null });
});
