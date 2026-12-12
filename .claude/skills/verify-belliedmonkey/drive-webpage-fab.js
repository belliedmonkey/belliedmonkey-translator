#!/usr/bin/env node
// User path for 网页双语翻译: click #mt-fab. Does not call WebpageTranslator.enable().
//
// The fixture is whatever chat-completions custom slot the provider registry
// already has (requiresEndpoint, not type google). The key owner is set to
// that same id before the click, so the ownership gate does not reject a
// key that was left pointing at a different provider. This file does not
// change product code and does not name a vendor baseline.
//
//   node .claude/skills/verify-belliedmonkey/drive-webpage-fab.js
//
// Exit 0 only when the feature file's pass holds: the button title is
// 「关闭翻译」, a paragraph has a .mt-translation that is not a placeholder
// or a failure line, and the local endpoint received that paragraph.
'use strict';

const fs = require('fs');
const http = require('http');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..', '..');
const { launchChrome } = require(path.join(ROOT, 'test/layout/chrome.js'));
const { CDP } = require(path.join(ROOT, 'test/layout/cdp.js'));

const PARAGRAPH = 'Spaced repetition is an evidence-based learning technique.';
const MARK = '【夹具译文】';
const FIXTURE_KEY = 'fixture-local-key';

function resolveFlavor() {
  const i = process.argv.indexOf('--flavor');
  const fromArg = i >= 0 ? process.argv[i + 1] : null;
  if (i >= 0 && (!fromArg || fromArg.startsWith('--'))) {
    console.error('缺少 --flavor 的参数');
    process.exit(2);
  }
  const f = fromArg || process.env.MT_VERIFY_FLAVOR || 'global';
  if (f !== 'global' && f !== 'china') {
    console.error('flavor 只能是 global 或 china: ' + f);
    process.exit(2);
  }
  return f;
}

function loadDisableTitles() {
  const titles = new Set(['关闭翻译', 'Turn off translation']);
  const locRoot = path.join(ROOT, 'extension', '_locales');
  try {
    for (const e of fs.readdirSync(locRoot, { withFileTypes: true })) {
      if (!e.isDirectory()) continue;
      const msgPath = path.join(locRoot, e.name, 'messages.json');
      try {
        const j = JSON.parse(fs.readFileSync(msgPath, 'utf8'));
        if (j && j.fab_disable && j.fab_disable.message) titles.add(j.fab_disable.message);
      } catch (_) {}
    }
  } catch (_) {}
  return titles;
}

const FLAVOR = resolveFlavor();
const DISABLE_TITLES = loadDisableTitles();

function fixtureProvider(flavor) {
  const list = require(path.join(ROOT, 'build/providers.config.js'));
  const hit = list.find((p) => p.type === 'chat-compat'
    && p.requiresEndpoint && p.needsKey && !p.grantOnly
    && Array.isArray(p.flavors) && p.flavors.includes(flavor)
    && String(p.placeholder || '').includes('/chat/completions'));
  if (!hit) throw new Error('注册表里没有「要 key、要自填 chat/completions 地址」的条目（flavor=' + flavor + '），不能挂本机夹具');
  if (hit.type === 'google') throw new Error('夹具选中了免费 Google 端点');
  return hit.id;
}

const PROVIDER_ID = fixtureProvider(FLAVOR);
const seen = [];

function pageHtml() {
  return '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>fab</title></head><body><p id="p1">'
    + PARAGRAPH + '</p></body></html>';
}

function serve() {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      if (req.method === 'OPTIONS') { res.writeHead(403); res.end('nope'); return; }
      if (req.url.startsWith('/v1/chat/completions') && req.method === 'POST') {
        let body = '';
        req.on('data', (d) => { body += d; });
        req.on('end', () => {
          let parsed = {};
          try { parsed = JSON.parse(body); } catch (_) {}
          const user = ((parsed.messages || []).slice(-1)[0] || {}).content || '';
          seen.push({ keys: Object.keys(parsed), sawParagraph: String(user).includes(PARAGRAPH) });
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ choices: [{ message: { content: MARK + ' ' + String(user).slice(0, 24) } }] }));
        });
        return;
      }
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(pageHtml());
    });
    srv.listen(0, '127.0.0.1', () => resolve(srv));
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (s) => { try { fs.writeSync(2, s + '\n'); } catch (_) {} };

function withTimeout(promise, ms, label) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('timeout ' + ms + 'ms: ' + label)), ms);
    promise.then((v) => { clearTimeout(t); resolve(v); }, (e) => { clearTimeout(t); reject(e); });
  });
}

async function evalIn(cdp, sessionId, expression, contextId) {
  const r = await withTimeout(cdp.send('Runtime.evaluate',
    Object.assign({ expression, returnByValue: true, awaitPromise: true }, contextId ? { contextId } : {}),
    sessionId), 15000, 'eval');
  if (r.exceptionDetails) {
    throw new Error('eval failed: ' + r.exceptionDetails.text + ' ' + ((r.exceptionDetails.exception || {}).description || ''));
  }
  return r.result ? r.result.value : undefined;
}

function badTranslation(text) {
  const s = String(text || '');
  if (!s.trim()) return true;
  if (s.includes('翻译中') || s.includes('翻译失败') || s.includes('准备中')) return true;
  if (!s.includes(MARK)) return true;
  return false;
}

(async () => {
  const evidence = process.env.MT_VERIFY_EVIDENCE || '';
  const srv = await serve();
  const base = 'http://127.0.0.1:' + srv.address().port;
  const endpoint = base + '/v1/chat/completions';
  const distDir = FLAVOR === 'china' ? 'dist-china' : 'dist';
  const dist = path.join(ROOT, distDir);
  log('launching chrome (' + distDir + ')');
  const chrome = await launchChrome();
  log('chrome port ' + chrome.port);
  let cdp;
  const problems = [];
  const state = {
    flavor: FLAVOR,
    distDir,
    providerId: PROVIDER_ID,
    clickedFab: false,
    titleBefore: null,
    titleAfter: null,
    active: false,
    translations: [],
    requests: 0,
    sawParagraph: false,
    apiKeyOwner: null,
    freeGoogle: false,
  };
  try {
    cdp = await CDP.connect(chrome.port);
    log('loadUnpacked');
    const loaded = await withTimeout(cdp.send('Extensions.loadUnpacked', { path: dist }), 20000, 'loadUnpacked');
    const extId = loaded && loaded.id;
    if (!extId) throw new Error('Extensions.loadUnpacked 没有回 id');
    let swSession = null;
    for (let i = 0; i < 60 && !swSession; i++) {
      const { targetInfos } = await cdp.send('Target.getTargets');
      const sw = targetInfos.find((t) => t.type === 'service_worker' && (t.url || '').includes(extId));
      if (sw) ({ sessionId: swSession } = await cdp.send('Target.attachToTarget', { targetId: sw.targetId, flatten: true }));
      else await sleep(150);
    }
    if (!swSession) throw new Error('service worker 未启动');
    log('storage set');
    await evalIn(cdp, swSession, 'new Promise(r => chrome.storage.local.set(' + JSON.stringify({
      provider: PROVIDER_ID,
      apiKey: FIXTURE_KEY,
      apiKeyOwner: PROVIDER_ID,
      apiBaseUrl: endpoint,
      apiModel: 'fixture-model',
      targetLang: 'zh-CN',
      uiLang: 'zh-CN',
      enabled: false,
      showFab: true,
      engineChosen: true,
    }) + ', () => r(1)))');

    const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
    const isolated = new Set();
    cdp.on('Runtime.executionContextCreated', (p, sid) => {
      if (sid === sessionId && p.context.auxData && p.context.auxData.type === 'isolated') isolated.add(p.context.id);
    });
    await cdp.send('Page.enable', {}, sessionId);
    await cdp.send('Runtime.enable', {}, sessionId);
    log('navigate');
    await cdp.send('Page.navigate', { url: base + '/page.html' }, sessionId);

    let ctxId = null;
    for (let i = 0; i < 80 && !ctxId; i++) {
      for (const id of [...isolated].reverse()) {
        try {
          const ready = await evalIn(cdp, sessionId,
            "typeof WebpageTranslator === 'object' && !!document.getElementById('mt-fab')", id);
          if (ready) { ctxId = id; break; }
        } catch (_) {}
      }
      if (!ctxId) await sleep(150);
    }
    if (!ctxId) throw new Error('内容脚本没把 #mt-fab 放进页面');
    log('fab ready');

    state.titleBefore = await evalIn(cdp, sessionId, "document.getElementById('mt-fab').title", ctxId);
    await evalIn(cdp, sessionId, "document.getElementById('mt-fab').click(); true", ctxId);
    state.clickedFab = true;

    let lines = [];
    for (let i = 0; i < 80; i++) {
      lines = await evalIn(cdp, sessionId,
        "Array.from(document.querySelectorAll('.mt-translation')).map(n => n.innerText)", ctxId) || [];
      state.titleAfter = await evalIn(cdp, sessionId, "document.getElementById('mt-fab').title", ctxId);
      state.active = await evalIn(cdp, sessionId, "document.getElementById('mt-fab').classList.contains('mt-fab-active')", ctxId);
      if (lines.some((t) => !badTranslation(t)) && DISABLE_TITLES.has(state.titleAfter)) break;
      await sleep(200);
    }
    state.translations = lines;
    state.requests = seen.length;
    state.sawParagraph = seen.some((r) => r.sawParagraph);
    const stored = JSON.parse(await evalIn(cdp, swSession,
      "new Promise(r => chrome.storage.local.get(['provider','apiKeyOwner'], v => r(JSON.stringify({ provider: v.provider || '', owner: v.apiKeyOwner || '' }))))"));
    state.providerId = stored.provider;
    state.apiKeyOwner = stored.owner;
    state.freeGoogle = stored.provider === 'google' || stored.owner === 'google';

    const shot = await cdp.send('Page.captureScreenshot', { format: 'png' }, sessionId);
    if (evidence && shot && shot.data) {
      fs.writeFileSync(path.join(evidence, 'fab-page.png'), Buffer.from(shot.data, 'base64'));
    }

    if (!state.clickedFab) problems.push('没有点到 #mt-fab');
    if (!DISABLE_TITLES.has(state.titleAfter)) problems.push('点完之后按钮 title 是 ' + JSON.stringify(state.titleAfter) + '，不在 fab_disable 本地化文案集合内');
    if (!state.active) problems.push('点完之后 #mt-fab 没有 mt-fab-active');
    if (!lines.some((t) => !badTranslation(t))) problems.push('没有合格的 .mt-translation：' + JSON.stringify(lines));
    if (!state.sawParagraph) problems.push('本机端点没有收到原文段落（收到 ' + seen.length + ' 次）');
    if (state.providerId !== PROVIDER_ID || state.apiKeyOwner !== PROVIDER_ID) {
      problems.push('夹具提供方和 apiKeyOwner 不一致：' + JSON.stringify({ provider: state.providerId, owner: state.apiKeyOwner }));
    }
    if (state.freeGoogle) problems.push('这次走了免费 Google 端点');
  } catch (e) {
    problems.push(String(e && e.stack || e));
  } finally {
    if (evidence) fs.writeFileSync(path.join(evidence, 'fab-state.json'), JSON.stringify(state, null, 2));
    console.log(JSON.stringify(state));
    try { if (cdp) cdp.close(); } catch (_) {}
    try { chrome.cleanup(); } catch (_) {}
    try { srv.close(); } catch (_) {}
  }
  if (problems.length) {
    console.error('✗ 网页双语（点 #mt-fab）未通过:');
    for (const p of problems) console.error('   ' + p);
    process.exit(1);
  }
  console.log('✓ 点了 #mt-fab（' + distDir + '），按钮变为 ' + JSON.stringify(state.titleAfter) + '，段落下有夹具译文，本机非 Google 端点收到了原文');
  process.exit(0);
})();
