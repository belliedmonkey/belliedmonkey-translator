#!/usr/bin/env node
// .agents/skills/verify-app/helpers/chrome-harness.mjs
// Throwaway Chrome launcher for BelliedMonkey Translator extension verification.
// Uses CDP Extensions.loadUnpacked (bypasses Chrome 137+ --load-extension block),
// configures DeepSeek (preferring key_chat_deepseek + setting apiKeyOwner per BEL-257/369)
// or an offline mock, suppresses Chrome's native translate bubble, and tears down
// ONLY its own verified Chrome/fixture PIDs + throwaway profile while preserving evidence.

import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { appendInputEvent } from './verify-admission.mjs';

const require = createRequire(import.meta.url);
const SCRIPT_REAL = fs.realpathSync(fileURLToPath(import.meta.url));
const ROOT = path.resolve(path.dirname(SCRIPT_REAL), '../../../..');
const { CDP } = require(path.join(ROOT, 'test/layout/cdp.js'));

function usage() {
  console.log(`Usage:
  chrome-harness.mjs start    --out <dir> [--dist <path>] [--flavor global|china] [--url <url>] [--provider deepseek|mock|none] [--auth none|ui-otp|token-seed] [--otp-source auto|gmail|mail-app] [--target-lang zh-CN] [--ui-lang auto|zh_CN|en] [--lang <chrome-locale>] [--proxy-server <url>] [--with-audio] [--fail-mock] [--window-size 1280,860] [--headless]
  chrome-harness.mjs navigate --out <dir> (--url <url> | --page docs|options|popup|review|onboard)
  chrome-harness.mjs status   --out <dir>
  chrome-harness.mjs stop     --out <dir>

Notes:
  - Launches an isolated throwaway Chrome profile inside <out>/chrome-profile; never touches your daily Chrome.
  - Default --provider deepseek reads key_chat_deepseek first (or apiKey if provider=deepseek) from .local/keys.md and sets apiKeyOwner (BEL-257/BAN-19).
  - Pre-seeds Default/Preferences with translate.enabled=false so Chrome's native translate bubble never covers the page.
  - Default built-in fixture includes English + Chinese (#p-zh) paragraphs + #host-counter-btn (pass --with-audio to embed conv.wav audio, or --fail-mock to test UX-12 retry).
  - For YouTube from mainland China, Chrome inherits system/env proxy (or pass --proxy-server); local CDP stays unproxied.
  - Optional --auth ui-otp|token-seed runs helpers/auth-helper.mjs login-chrome right after start (never logs raw email/tokens per BAN-21).
  - stop verifies process command lines before signaling and removes ONLY chrome-profile, keeping all proof artifacts intact.`);
}

function parseArgs(argv) {
  const cmd = argv[0];
  if (!cmd || cmd === '-h' || cmd === '--help') { usage(); process.exit(0); }
  const opts = {
    cmd,
    out: null,
    flavor: 'global',
    dist: null,
    url: null,
    page: null,
    provider: 'deepseek',
    auth: 'none',
    otpSource: 'auto',
    targetLang: 'zh-CN',
    uiLang: null,
    chromeLang: null,
    proxyServer: null,
    withAudio: false,
    failMock: false,
    windowSize: '1280,860',
    headless: false,
  };
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-h' || a === '--help') { usage(); process.exit(0); }
    else if (a === '--out') opts.out = path.resolve(argv[++i]);
    else if (a === '--flavor') opts.flavor = argv[++i] || 'global';
    else if (a === '--dist') opts.dist = path.resolve(argv[++i]);
    else if (a === '--url') opts.url = argv[++i];
    else if (a === '--page') opts.page = argv[++i];
    else if (a === '--provider') opts.provider = argv[++i];
    else if (a === '--auth') opts.auth = argv[++i] || 'none';
    else if (a === '--otp-source') opts.otpSource = argv[++i] || 'auto';
    else if (a === '--target-lang') opts.targetLang = argv[++i];
    else if (a === '--ui-lang') opts.uiLang = argv[++i];
    else if (a === '--lang') opts.chromeLang = argv[++i];
    else if (a === '--proxy-server') opts.proxyServer = argv[++i];
    else if (a === '--with-audio') opts.withAudio = true;
    else if (a === '--fail-mock') opts.failMock = true;
    else if (a === '--window-size') opts.windowSize = argv[++i];
    else if (a === '--headless') opts.headless = true;
    else { console.error(`Unknown arg: ${a}`); process.exit(2); }
  }
  if (!opts.out) { console.error('Missing required --out <dir>'); process.exit(2); }
  if (!['none', 'ui-otp', 'token-seed'].includes(opts.auth)) {
    console.error(`Invalid --auth: ${opts.auth} (supported: none, ui-otp, token-seed)`);
    process.exit(2);
  }
  if (!['auto', 'gmail', 'mail-app'].includes(opts.otpSource)) {
    console.error(`Invalid --otp-source: ${opts.otpSource} (supported: auto, gmail, mail-app)`);
    process.exit(2);
  }
  if (!opts.dist) {
    opts.dist = path.join(ROOT, opts.flavor === 'china' ? 'dist-china' : 'dist');
  }
  return opts;
}

function cleanNodeEnv(preserveProxy = false) {
  const env = { ...process.env };
  delete env.NODE_OPTIONS; // PIT-28
  if (!preserveProxy) {
    for (const k of ['http_proxy', 'https_proxy', 'HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'all_proxy', 'NODE_USE_ENV_PROXY']) {
      delete env[k];
    }
  }
  return env;
}

function findChrome() {
  const candidates = [
    process.env.CHROME_BIN,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
  ].filter(Boolean);
  for (const c of candidates) {
    try { fs.accessSync(c, fs.constants.X_OK); return c; } catch {}
  }
  return null;
}

function isPidAlive(pid) {
  if (!pid || !Number.isInteger(pid)) return false;
  try { process.kill(pid, 0); return true; } catch { return false; }
}

function pidCommand(pid) {
  const r = spawnSync('ps', ['-p', String(pid), '-o', 'command='], { encoding: 'utf8' });
  return r.status === 0 ? (r.stdout || '').trim() : '';
}

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

function resolveWorktreeRoot() {
  if (fs.existsSync(path.join(ROOT, '.local/keys.md'))) return ROOT;
  const r = spawnSync('git', ['rev-parse', '--git-common-dir'], { cwd: ROOT, encoding: 'utf8', env: cleanNodeEnv(false) });
  if (r.status === 0 && r.stdout.trim()) {
    const commonGit = path.resolve(ROOT, r.stdout.trim());
    if (path.basename(commonGit) === '.git') return path.dirname(commonGit);
  }
  return ROOT;
}

function readLocalKey(slot) {
  const keysRoot = resolveWorktreeRoot();
  const r = spawnSync('node', [path.join(keysRoot, 'scripts/local-keys.js'), 'get', slot], {
    encoding: 'utf8',
    env: cleanNodeEnv(false),
  });
  if (r.status !== 0) return '';
  return (r.stdout || '').trim();
}

function runFixtureServer(opts) {
  const outDir = opts.out;
  const convWav = path.join(resolveWorktreeRoot(), '.local/spike/conv/conv.wav');
  const hasWav = fs.existsSync(convWav);
  const requestsLog = path.join(outDir, 'mock-requests.jsonl');

  const renderHtml = (includeAudio) => `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>BelliedMonkey Verification Article</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, Georgia, serif; max-width: 740px; margin: 40px auto; padding: 0 24px; line-height: 1.7; color: #1d1d1f; background: #faf8f5; }
    h1 { font-size: 28px; margin-bottom: 12px; }
    .meta { color: #666; font-size: 14px; margin-bottom: 24px; }
    p { font-size: 17px; margin: 16px 0; }
    .audio-box { margin: 24px 0; padding: 16px; border: 1px solid #d8d2c7; border-radius: 10px; background: #fff; }
    .interactive { margin-top: 24px; display: flex; gap: 12px; align-items: center; }
    button { padding: 8px 14px; font-size: 14px; border-radius: 8px; border: 1px solid #bbb; background: #fff; cursor: pointer; }
  </style>
</head>
<body>
  <h1>How Bilingual Reading Builds Listening Fluency</h1>
  <div class="meta">BelliedMonkey Verification Fixture · Interactive &amp; Bilingual Surface</div>
  <p id="p1">Spaced repetition works best when learners encounter real sentences in context rather than isolated word lists.</p>
  <p id="p2">When a translation sits cleanly underneath each paragraph, readers can check meaning in half a second without losing their place on the page.</p>
  <p id="p-zh">这一段本身就是简体中文，目标是验证当目标语言为简体中文时，扩展会跳过已是目标语言的段落而不重复翻译。</p>
  <p id="p3">Good interactive tools stay quiet while you read, respond immediately when clicked, and never hijack links or buttons belonging to the host webpage.</p>
  ${includeAudio && hasWav ? `<div class="audio-box">
    <div style="margin-bottom:8px;font-weight:600;">Embedded Speech Clip (conv.wav)</div>
    <audio id="fixture-audio" controls preload="auto" src="/conv.wav"></audio>
  </div>` : ''}
  <div class="interactive">
    <button id="host-counter-btn" type="button">Host Counter: 0</button>
    <a id="host-link" href="#p3">Jump to Paragraph 3</a>
  </div>
  <script>
    let n = 0;
    document.getElementById('host-counter-btn').addEventListener('click', (e) => {
      n += 1;
      e.target.textContent = 'Host Counter: ' + n;
    });
  </script>
</body>
</html>`;

  const srv = http.createServer((req, res) => {
    // Handle CORS preflight FIRST before any route matching
    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'access-control-allow-origin': '*',
        'access-control-allow-headers': '*',
        'access-control-allow-methods': 'POST,GET,OPTIONS',
      });
      res.end();
      return;
    }
    if (req.url === '/health') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    if (req.url === '/conv.wav' && hasWav) {
      const stat = fs.statSync(convWav);
      res.writeHead(200, { 'content-type': 'audio/wav', 'content-length': stat.size, 'accept-ranges': 'bytes' });
      fs.createReadStream(convWav).pipe(res);
      return;
    }
    if (req.url.startsWith('/v1/chat/completions')) {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        let parsed = {};
        try { parsed = JSON.parse(body); } catch {}
        const msg = ((parsed.messages || []).slice(-1)[0] || {}).content || '';
        const shouldFail = opts.failMock || req.url.includes('fail=1');
        fs.appendFileSync(requestsLog, JSON.stringify({ ts: Date.now(), model: parsed.model, len: msg.length, fail: shouldFail }) + '\n');
        if (shouldFail) {
          res.writeHead(502, { 'content-type': 'application/json', 'access-control-allow-origin': '*' });
          res.end(JSON.stringify({ error: { message: 'Mock transient failure (UX-12 retry check)' } }));
          return;
        }
        const lines = msg.split('\n').filter((l) => l.trim());
        const mapped = lines.map((l) => {
          if (/^\[\d+\]/.test(l)) {
            const idx = l.match(/^(\[\d+\])/)[1];
            return `${idx} 【模拟译文】${l.replace(/^\[\d+\]\s*/, '').slice(0, 48)}`;
          }
          return `【模拟译文】${l.slice(0, 48)}`;
        }).join('\n');
        res.writeHead(200, { 'content-type': 'application/json', 'access-control-allow-origin': '*' });
        res.end(JSON.stringify({ choices: [{ message: { content: mapped || '【模拟译文】完成' } }] }));
      });
      return;
    }
    const includeAudio = opts.withAudio || req.url.startsWith('/audio');
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(renderHtml(includeAudio));
  });
  srv.listen(0, '127.0.0.1', () => {
    const port = srv.address().port;
    fs.writeFileSync(path.join(outDir, 'fixture-server.json'), JSON.stringify({ pid: process.pid, port }));
  });
}

async function startFixtureServer(opts) {
  const outDir = opts.out;
  const metaPath = path.join(outDir, 'fixture-server.json');
  if (fs.existsSync(metaPath)) fs.unlinkSync(metaPath);
  const args = [SCRIPT_REAL, '_fixture-server', '--out', outDir];
  if (opts.withAudio) args.push('--with-audio');
  if (opts.failMock) args.push('--fail-mock');
  const child = spawn(process.execPath, args, {
    detached: true,
    stdio: 'ignore',
    env: cleanNodeEnv(false),
  });
  child.unref();
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    if (fs.existsSync(metaPath)) {
      try {
        const info = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
        if (info.port) return info;
      } catch {}
    }
    await sleep(100);
  }
  throw new Error('Fixture server failed to start');
}

async function waitForDevToolsPort(profileDir, timeoutMs = 20000) {
  const portFile = path.join(profileDir, 'DevToolsActivePort');
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (fs.existsSync(portFile)) {
      const lines = fs.readFileSync(portFile, 'utf8').trim().split('\n');
      const port = Number(lines[0]);
      if (port > 0) return port;
    }
    await sleep(150);
  }
  throw new Error(`Timed out waiting for Chrome DevToolsActivePort in ${profileDir}`);
}

async function evalInTarget(cdp, sessionId, expression) {
  const r = await cdp.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, sessionId);
  if (r.exceptionDetails) {
    throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text || 'JS error');
  }
  return r.result?.value;
}

function isYouTubeVideoUrl(u) {
  return /^https?:\/\/(?:www\.|m\.)?(?:youtube\.com|youtube-nocookie\.com)\/(?:watch|embed)/i.test(String(u || ''));
}

async function waitForPageReady(cdp, sessionId, url, timeoutMs = 15000) {
  const needYt = isYouTubeVideoUrl(url);
  const deadline = Date.now() + timeoutMs;
  let last = { readyState: '', href: '', hasFab: false, hasYtBtn: false };
  while (Date.now() < deadline) {
    const ready = await evalInTarget(cdp, sessionId, `({
      readyState: document.readyState,
      href: location.href,
      hasFab: !!document.querySelector('#mt-fab'),
      hasYtBtn: !!document.querySelector('#mt-yt-btn'),
      extHydrated: /\\/learn\\/docs\\.html(?:$|[?#])/.test(location.href)
        ? !!document.querySelector('#docv-upload, #docv-back')
        : (/\\/options\\/options\\.html(?:$|[?#])/.test(location.href)
          ? !!document.querySelector('#settings-nav, #settings-home')
          : true),
    })`).catch(() => null);
    if (ready) {
      last = ready;
      if (ready.readyState === 'complete') {
        if (needYt ? ready.hasYtBtn : (ready.hasFab || ready.hasYtBtn || (/^chrome-extension:/.test(ready.href) && ready.extHydrated))) {
          return last;
        }
      }
    }
    await sleep(250);
  }
  return last;
}

async function cmdStart(opts) {
  const manifestPath = path.join(opts.dist, 'manifest.json');
  if (!fs.existsSync(manifestPath)) {
    const buildHint = opts.flavor === 'china' ? 'env -u NODE_OPTIONS node build.js --flavor china' : 'env -u NODE_OPTIONS node build.js';
    console.error(`Extension dist missing: ${manifestPath}. Run \`${buildHint}\` (or add MT_ALLOW_PLACEHOLDER_BACKEND=1 for local preview only).`);
    process.exit(1);
  }
  const chromeBin = findChrome();
  if (!chromeBin) {
    console.error('Google Chrome binary not found. Install Chrome or set CHROME_BIN.');
    process.exit(1);
  }

  fs.mkdirSync(opts.out, { recursive: true });
  const sessionPath = path.join(opts.out, 'chrome-session.json');
  if (fs.existsSync(sessionPath)) {
    const prev = JSON.parse(fs.readFileSync(sessionPath, 'utf8'));
    if (isPidAlive(prev.pid) && pidCommand(prev.pid).includes(opts.out)) {
      console.error(`Throwaway Chrome already active in ${opts.out} (pid=${prev.pid}). Run stop first.`);
      process.exit(1);
    }
  }

  // Prefer per-engine slot key_chat_deepseek; only fall back to generic apiKey when active provider === deepseek
  let deepseekKey = '';
  if (opts.provider === 'deepseek') {
    deepseekKey = readLocalKey('key_chat_deepseek');
    if (!deepseekKey && readLocalKey('provider') === 'deepseek') {
      deepseekKey = readLocalKey('apiKey');
    }
    if (!deepseekKey) {
      console.error('DeepSeek key not found in .local/keys.md (checked key_chat_deepseek and provider=deepseek apiKey, BAN-19). Fill .local/keys.md or pass --provider mock / --provider none.');
      process.exit(1);
    }
  }

  let fixture = null;
  if (opts.provider === 'mock' || !opts.url) {
    fixture = await startFixtureServer(opts);
  }
  const startUrl = opts.url || `http://127.0.0.1:${fixture.port}/`;

  const profileDir = path.join(opts.out, 'chrome-profile');
  fs.rmSync(profileDir, { recursive: true, force: true });
  const defaultDir = path.join(profileDir, 'Default');
  fs.mkdirSync(defaultDir, { recursive: true });
  // Suppress Chrome's native "翻译此页？" translate bubble on fresh profiles
  fs.writeFileSync(path.join(defaultDir, 'Preferences'), JSON.stringify({
    translate: { enabled: false },
    translate_site_blacklist: [],
  }));

  const chromeArgs = [
    `--user-data-dir=${profileDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-background-networking',
    '--disable-component-update',
    '--disable-features=Translate',
    '--remote-debugging-port=0',
    '--enable-unsafe-extension-debugging',
    '--autoplay-policy=no-user-gesture-required',
    `--window-size=${opts.windowSize}`,
    ...(opts.chromeLang ? [`--lang=${opts.chromeLang}`] : []),
    ...(opts.proxyServer ? [`--proxy-server=${opts.proxyServer}`] : []),
    ...(opts.headless ? ['--headless=new'] : []),
    'about:blank',
  ];

  // Preserve proxy env for Chrome (needed for YouTube from mainland China), while stripping NODE_OPTIONS
  const proc = spawn(chromeBin, chromeArgs, {
    detached: true,
    stdio: 'ignore',
    env: cleanNodeEnv(true),
  });
  proc.unref();

  // Keep loopback CDP connections inside this Node process unproxied
  process.env.NO_PROXY = [process.env.NO_PROXY, '127.0.0.1', 'localhost'].filter(Boolean).join(',');
  delete process.env.NODE_USE_ENV_PROXY;

  let cdp = null;
  try {
    const port = await waitForDevToolsPort(profileDir);
    cdp = await CDP.connect(port);

    // Load unpacked extension via CDP (bypasses Chrome 137+ --load-extension block)
    const loaded = await cdp.send('Extensions.loadUnpacked', { path: opts.dist });
    const extId = loaded.id;
    if (!extId) throw new Error('Extensions.loadUnpacked returned no id');

    const optionsUrl = `chrome-extension://${extId}/options/options.html`;
    const popupUrl = `chrome-extension://${extId}/popup/popup.html`;
    const reviewUrl = `chrome-extension://${extId}/learn/review.html`;
    const docsUrl = `chrome-extension://${extId}/learn/docs.html`;
    const onboardUrl = `chrome-extension://${extId}/onboard/onboard.html`;

    // Configure extension storage silently (including apiKeyOwner per BEL-257/266/369; never echo keys)
    let configuredProvider = opts.provider;
    let configuredKeyOwner = '';
    if (opts.provider === 'deepseek' || opts.provider === 'mock') {
      const { targetId: setupTabId } = await cdp.send('Target.createTarget', { url: optionsUrl });
      const { sessionId: setupSid } = await cdp.send('Target.attachToTarget', { targetId: setupTabId, flatten: true });
      await cdp.send('Runtime.enable', {}, setupSid);
      for (let i = 0; i < 30; i++) {
        const ok = await evalInTarget(cdp, setupSid, 'typeof chrome !== "undefined" && !!chrome.storage && !!chrome.storage.local').catch(() => false);
        if (ok) break;
        await sleep(150);
      }
      const payload = opts.provider === 'deepseek'
        ? {
            provider: 'deepseek',
            apiKey: deepseekKey,
            apiKeyOwner: 'deepseek',
            engineChosen: true,
            targetLang: opts.targetLang,
            ...(opts.uiLang ? { uiLang: opts.uiLang } : {}),
          }
        : {
            provider: 'custom_chat',
            apiBaseUrl: `http://127.0.0.1:${fixture.port}/v1/chat/completions`,
            apiModel: 'mock-fast',
            apiKey: 'mock-key',
            apiKeyOwner: 'custom_chat',
            engineChosen: true,
            targetLang: opts.targetLang,
            ...(opts.uiLang ? { uiLang: opts.uiLang } : {}),
          };
      let confirm = null;
      for (let attempt = 0; attempt < 5; attempt++) {
        confirm = await evalInTarget(cdp, setupSid, `new Promise((resolve) => {
          chrome.storage.local.set(${JSON.stringify(payload)}, () => {
            chrome.storage.local.get(['provider', 'apiKeyOwner', 'engineChosen', 'targetLang', 'apiKey'], (d) => {
              resolve({
                provider: d.provider,
                apiKeyOwner: d.apiKeyOwner,
                engineChosen: !!d.engineChosen,
                targetLang: d.targetLang,
                hasKey: !!(d.apiKey && d.apiKey.length > 0),
              });
            });
          });
        })`);
        if (confirm && confirm.hasKey && confirm.provider === payload.provider && confirm.apiKeyOwner === confirm.provider) {
          break;
        }
        await sleep(400);
      }
      await cdp.send('Target.closeTarget', { targetId: setupTabId });
      if (!confirm || !confirm.hasKey || confirm.provider !== payload.provider || confirm.apiKeyOwner !== confirm.provider) {
        throw new Error(`Failed to write provider/apiKeyOwner into chrome.storage.local: ${JSON.stringify(confirm)}`);
      }
      configuredProvider = confirm.provider;
      configuredKeyOwner = confirm.apiKeyOwner;
    }

    // Navigate the initial page target to startUrl
    const { targetInfos } = await cdp.send('Target.getTargets');
    const pageTarget = targetInfos.find((t) => t.type === 'page' && t.url === 'about:blank') || targetInfos.find((t) => t.type === 'page');
    let mainTabId = pageTarget?.targetId;
    if (!mainTabId) {
      const created = await cdp.send('Target.createTarget', { url: startUrl });
      mainTabId = created.targetId;
    }
    const { sessionId: pageSid } = await cdp.send('Target.attachToTarget', { targetId: mainTabId, flatten: true });
    await cdp.send('Page.enable', {}, pageSid);
    await cdp.send('Runtime.enable', {}, pageSid);
    await cdp.send('Page.navigate', { url: startUrl }, pageSid);

    const ready = await waitForPageReady(cdp, pageSid, startUrl, isYouTubeVideoUrl(startUrl) ? 15000 : 10000);

    const session = {
      ok: true,
      pid: proc.pid,
      port,
      profileDir,
      dist: opts.dist,
      flavor: opts.flavor,
      extId,
      configuredProvider,
      configuredKeyOwner,
      targetLang: opts.targetLang,
      mainTabId,
      testUrl: startUrl,
      popupUrl,
      optionsUrl,
      reviewUrl,
      docsUrl,
      onboardUrl,
      fabInjected: !!ready.hasFab,
      ytBtnInjected: !!ready.hasYtBtn,
      mockPid: fixture?.pid || null,
      mockPort: fixture?.port || null,
      auth: { mode: opts.auth, signedIn: false },
      inputEventsPath: path.join(opts.out, 'input-events.jsonl'),
      startedAt: new Date().toISOString(),
    };
    if (!fs.existsSync(session.inputEventsPath)) {
      fs.writeFileSync(session.inputEventsPath, '', 'utf8');
    }
    fs.writeFileSync(sessionPath, JSON.stringify(session, null, 2));

    if (opts.auth !== 'none') {
      cdp.close();
      cdp = null;
      const authHelper = path.join(path.dirname(SCRIPT_REAL), 'auth-helper.mjs');
      const authArgs = [authHelper, 'login-chrome', '--out', opts.out, '--mode', opts.auth, '--flavor', opts.flavor, '--otp-source', opts.otpSource];
      if (opts.provider !== 'deepseek') authArgs.push('--no-preserve-deepseek');
      const authRun = spawnSync(process.execPath, authArgs, {
        encoding: 'utf8',
        timeout: 150000,
        env: cleanNodeEnv(true),
      });
      if (authRun.status !== 0) {
        throw new Error(`--auth ${opts.auth} failed (exit=${authRun.status}): ${(authRun.stderr || authRun.stdout || authRun.error?.message || '').trim().slice(0, 320)}`);
      }
      let authJson = {};
      try { authJson = JSON.parse((authRun.stdout || '').trim()); } catch {}
      session.auth = {
        mode: opts.auth,
        signedIn: Boolean(authJson.ok),
        maskedEmail: authJson.maskedEmail || null,
        userIdPrefix: authJson.userIdPrefix || null,
        alreadySignedIn: Boolean(authJson.alreadySignedIn),
      };
      fs.writeFileSync(sessionPath, JSON.stringify(session, null, 2));
    }

    console.log(JSON.stringify(session, null, 2));
  } catch (err) {
    if (isPidAlive(proc.pid) && pidCommand(proc.pid).includes(profileDir)) {
      try { process.kill(proc.pid, 'SIGTERM'); } catch {}
    }
    if (fixture?.pid && isPidAlive(fixture.pid) && pidCommand(fixture.pid).includes('_fixture-server')) {
      try { process.kill(fixture.pid, 'SIGTERM'); } catch {}
    }
    fs.rmSync(profileDir, { recursive: true, force: true });
    console.error(`chrome-harness start failed: ${err.message}`);
    process.exit(1);
  } finally {
    if (cdp) cdp.close();
  }
}

async function cmdStatus(opts) {
  const sessionPath = path.join(opts.out, 'chrome-session.json');
  if (!fs.existsSync(sessionPath)) {
    console.log(JSON.stringify({ ok: false, active: false, reason: 'no chrome-session.json' }, null, 2));
    process.exit(1);
  }
  const s = JSON.parse(fs.readFileSync(sessionPath, 'utf8'));
  const alive = isPidAlive(s.pid) && pidCommand(s.pid).includes(s.profileDir || opts.out);
  let tabs = [];
  if (alive) {
    process.env.NO_PROXY = [process.env.NO_PROXY, '127.0.0.1', 'localhost'].filter(Boolean).join(',');
    delete process.env.NODE_USE_ENV_PROXY;
    try {
      const cdp = await CDP.connect(s.port);
      const { targetInfos } = await cdp.send('Target.getTargets');
      tabs = targetInfos.filter((t) => t.type === 'page').map((t) => ({ id: t.targetId, title: t.title, url: t.url }));
      cdp.close();
    } catch {}
  }
  console.log(JSON.stringify({ ok: alive, active: alive, pid: s.pid, extId: s.extId, tabs }, null, 2));
  process.exit(alive ? 0 : 1);
}

async function cmdNavigate(opts) {
  const s = JSON.parse(fs.readFileSync(path.join(opts.out, 'chrome-session.json'), 'utf8'));
  const extBase = `chrome-extension://${s.extId}`;
  const pageMap = {
    docs: s.docsUrl || `${extBase}/learn/docs.html`,
    options: s.optionsUrl || `${extBase}/options/options.html`,
    popup: s.popupUrl || `${extBase}/popup/popup.html`,
    review: s.reviewUrl || `${extBase}/learn/review.html`,
    onboard: s.onboardUrl || `${extBase}/onboard/onboard.html`,
  };
  const targetUrl = opts.url || (opts.page ? pageMap[opts.page] : null);
  if (!targetUrl) {
    console.error('Missing --url <url> or valid --page docs|options|popup|review|onboard');
    process.exit(2);
  }
  process.env.NO_PROXY = [process.env.NO_PROXY, '127.0.0.1', 'localhost'].filter(Boolean).join(',');
  delete process.env.NODE_USE_ENV_PROXY;
  const cdp = await CDP.connect(s.port);
  try {
    const { sessionId } = await cdp.send('Target.attachToTarget', { targetId: s.mainTabId, flatten: true });
    await cdp.send('Page.enable', {}, sessionId);
    await cdp.send('Runtime.enable', {}, sessionId);
    await cdp.send('Page.navigate', { url: targetUrl }, sessionId);
    const ready = await waitForPageReady(cdp, sessionId, targetUrl, isYouTubeVideoUrl(targetUrl) ? 15000 : 8000);
    const title = await evalInTarget(cdp, sessionId, 'document.title').catch(() => '');
    appendInputEvent(opts.out, {
      surface: 'chrome',
      pid: s.pid,
      action: 'navigate',
      target: opts.page || targetUrl,
      method: 'cdp-navigate',
      ok: true,
    });
    console.log(JSON.stringify({ ok: true, url: targetUrl, title, ...ready }, null, 2));
  } finally {
    cdp.close();
  }
}

async function cmdStop(opts) {
  const sessionPath = path.join(opts.out, 'chrome-session.json');
  if (!fs.existsSync(sessionPath)) {
    console.log(JSON.stringify({ ok: true, stopped: false, reason: 'no session file' }));
    return;
  }
  const s = JSON.parse(fs.readFileSync(sessionPath, 'utf8'));

  // Verify PID command line before signaling so reused OS PIDs are never killed
  let stoppedPid = null;
  if (isPidAlive(s.pid) && pidCommand(s.pid).includes(s.profileDir || opts.out)) {
    stoppedPid = s.pid;
    try { process.kill(s.pid, 'SIGTERM'); } catch {}
    for (let i = 0; i < 20 && isPidAlive(s.pid); i++) await sleep(150);
    if (isPidAlive(s.pid) && pidCommand(s.pid).includes(s.profileDir || opts.out)) {
      try { process.kill(s.pid, 'SIGKILL'); } catch {}
    }
  }
  if (isPidAlive(s.mockPid) && pidCommand(s.mockPid).includes('_fixture-server')) {
    try { process.kill(s.mockPid, 'SIGTERM'); } catch {}
  }

  // Delete ONLY disposable profile; NEVER delete proof artifacts in opts.out!
  if (s.profileDir && s.profileDir.startsWith(opts.out) && fs.existsSync(s.profileDir)) {
    fs.rmSync(s.profileDir, { recursive: true, force: true });
  }
  const surviving = fs.readdirSync(opts.out).filter((f) => !['chrome-profile'].includes(f));
  console.log(JSON.stringify({ ok: true, stoppedPid, profileRemoved: !fs.existsSync(s.profileDir), survivingArtifacts: surviving }, null, 2));
}

const opts = parseArgs(process.argv.slice(2));
if (opts.cmd === '_fixture-server') runFixtureServer(opts);
else if (opts.cmd === 'start') cmdStart(opts);
else if (opts.cmd === 'status') cmdStatus(opts);
else if (opts.cmd === 'navigate') cmdNavigate(opts);
else if (opts.cmd === 'stop') cmdStop(opts);
else { usage(); process.exit(2); }
