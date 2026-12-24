// test/agent-host-subscription.test.js — BEL-523 Chrome-only BYOK anti-regression for stdio MCP.
//
// Proves that agent/mcp-stdio.js completely ignores third-party API key and host
// subscription environment variables (OPENAI_API_KEY, DEEPSEEK_API_KEY, OPENAI_ACCESS_TOKEN,
// CODEX_ACCESS_TOKEN, DEEPSEEK_AUTH_TOKEN) as well as readiness.byok: true, makes ZERO
// outbound third-party provider HTTP requests, and only accepts an authenticated
// BelliedMonkey hosted grant.
'use strict';

const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { describe, test, ok, eq, deepEq } = require('./harness');
const credentials = require('../agent/credentials');
const contract = require('../agent/contract');
const copy = require('../agent/copy');

const ROOT = path.join(__dirname, '..');
const KEY = 'sk-test-host-key-ignored';
const SUB = 'sub-token-ignored';
const OAUTH = 'oauth-token-ignored';
const SENTENCE = 'The harbor is quiet today.';
const PAGE_TEXT = 'The quay holds twelve crates of tea.';

const HOST_ENV = [
  'OPENAI_ACCESS_TOKEN', 'CODEX_ACCESS_TOKEN', 'DEEPSEEK_AUTH_TOKEN',
  'OPENAI_API_KEY', 'CODEX_API_KEY', 'DEEPSEEK_API_KEY',
  'MT_AGENT_TEST_HOST', 'MT_AGENT_TRANSPORT_FIXTURE', 'MT_AGENT_READINESS',
  'MT_AGENT_QUOTA_LOG', 'MT_AGENT_EFFECT_LOG', 'MT_AGENT_SITE', 'MT_AGENT_HOME',
];

function childEnv(extra) {
  const env = Object.assign({}, process.env);
  for (let i = 0; i < HOST_ENV.length; i++) delete env[HOST_ENV[i]];
  return Object.assign(env, extra);
}

function listen(onRequest) {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (chunk) => { body += chunk; });
      req.on('end', () => onRequest(req, body, res));
    });
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

function prepare(home, readiness) {
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(path.join(home, 'grants.json'), JSON.stringify({
    device: {
      translate_page: true,
      translate_video_captions: true,
      explain_or_drill: true,
      capture_to_study: true,
      start_live_subtitles: true,
    },
    assistants: {},
  }));
  const readyFile = path.join(home, 'readiness.json');
  fs.writeFileSync(readyFile, JSON.stringify(readiness));
  return readyFile;
}

function mcp(env) {
  const proc = spawn(process.execPath, [path.join(ROOT, 'agent/mcp-stdio.js')], {
    env,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let buf = '';
  let seq = 0;
  const waiters = new Map();
  const stderr = [];
  proc.stderr.on('data', (chunk) => stderr.push(String(chunk)));
  proc.stdout.on('data', (chunk) => {
    buf += chunk;
    let nl;
    while ((nl = buf.indexOf('\n')) !== -1) {
      const line = buf.slice(0, nl);
      buf = buf.slice(nl + 1);
      if (!line.trim()) continue;
      const msg = JSON.parse(line);
      const waiter = waiters.get(msg.id);
      if (waiter) { waiters.delete(msg.id); waiter(msg); }
    }
  });
  return {
    proc,
    stderr,
    request(method, params) {
      const id = ++seq;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          reject(new Error('timeout ' + method + ' ' + stderr.join('').slice(0, 400)));
        }, 8000);
        waiters.set(id, (msg) => { clearTimeout(timer); resolve(msg); });
        proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
      });
    },
    stop() { proc.kill('SIGTERM'); },
  };
}

async function handshake(client) {
  await client.request('initialize', {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: { name: 'bel523-stdio-test', version: '0' },
  });
}

function receiptOf(msg) {
  return JSON.parse(msg.result.content[0].text);
}

function noSecret(text, label) {
  ok(!text.includes(KEY), label + ' leaked key');
  ok(!text.includes(SUB), label + ' leaked subscription');
  ok(!text.includes(OAUTH), label + ' leaked oauth');
}

describe('BEL-523 agent stdio hosted-only convergence (zero BYOK / host keys)', () => {
  test('agent/credentials.js rejects all third-party env keys and readiness.byok, accepting only grant', () => {
    const src = fs.readFileSync(path.join(ROOT, 'agent/credentials.js'), 'utf8');
    ok(!/OPENAI_API_KEY|DEEPSEEK_API_KEY|OPENAI_ACCESS_TOKEN|CODEX_ACCESS_TOKEN|CODEX_API_KEY|DEEPSEEK_AUTH_TOKEN|\bbyok\b/i.test(src),
      'agent/credentials.js must contain zero third-party env key or byok paths');
    ok(!fs.existsSync(path.join(ROOT, 'agent/host-transport.js')),
      'agent/host-transport.js must be removed so stdio cannot bill third-party keys');

    deepEq(credentials.resolveCredential({
      env: { OPENAI_API_KEY: KEY, DEEPSEEK_API_KEY: KEY, OPENAI_ACCESS_TOKEN: OAUTH, DEEPSEEK_AUTH_TOKEN: SUB },
      readiness: { byok: true, engine: true, grant: false },
    }), { kind: 'none', via: '', host: '', provider: '' });
    eq(credentials.runsWithoutAccount({ kind: 'grant', via: 'grant', host: '', provider: '' }), false);
    deepEq(credentials.resolveCredential({
      env: { OPENAI_API_KEY: KEY },
      readiness: { byok: true, grant: true },
    }), { kind: 'grant', via: 'grant', host: '', provider: '' });
  });

  test('stdio ignores env keys and readiness.byok when logged out (zero outbound provider calls)', async () => {
    const seen = [];
    const server = await listen((req, body, res) => {
      seen.push({ url: req.url, body });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{}');
    });
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'mt-bel523-loggedout-'));
    const port = server.address().port;
    const client = mcp(childEnv({
      MT_AGENT_HOME: home,
      MT_AGENT_READINESS: prepare(home, {
        login: false, packs: true, engine: false, os: true, ext: true, mic: true,
        studyCapture: true, grant: false, byok: true,
      }),
      MT_AGENT_TRANSPORT_FIXTURE: 'http://127.0.0.1:' + port + '/v1/chat/completions',
      OPENAI_API_KEY: KEY,
      DEEPSEEK_API_KEY: KEY,
      OPENAI_ACCESS_TOKEN: OAUTH,
      DEEPSEEK_AUTH_TOKEN: SUB,
    }));
    try {
      await handshake(client);
      const page = receiptOf(await client.request('tools/call', { name: 'translate_page', arguments: { text: PAGE_TEXT } }));
      const caps = receiptOf(await client.request('tools/call', { name: 'translate_video_captions', arguments: {} }));
      const exp = receiptOf(await client.request('tools/call', { name: 'explain_or_drill', arguments: { text: SENTENCE, mode: 'explain' } }));
      const live = receiptOf(await client.request('tools/call', { name: 'start_live_subtitles', arguments: {} }));
      const cap = receiptOf(await client.request('tools/call', { name: 'capture_to_study', arguments: { text: SENTENCE } }));
      for (const r of [page, caps, exp, live, cap]) {
        eq(r.ok, false);
        eq(r.code, 'need_login');
      }
      eq(seen.length, 0, 'stdio must make zero third-party provider HTTP requests');
      const dumped = JSON.stringify({ page, caps, exp, live, cap });
      noSecret(dumped, 'logged-out');
      ok(!dumped.includes(SENTENCE) && !dumped.includes(PAGE_TEXT));
    } finally {
      client.stop();
      await new Promise((resolve) => server.close(resolve));
    }
  });

  test('stdio rejects logged-in readiness.byok without grant, and passes preconditions only with grant: true', async () => {
    const seen = [];
    const server = await listen((req, body, res) => {
      seen.push({ url: req.url, body });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{}');
    });
    const home1 = fs.mkdtempSync(path.join(os.tmpdir(), 'mt-bel523-nogrant-'));
    const home2 = fs.mkdtempSync(path.join(os.tmpdir(), 'mt-bel523-grant-'));
    const port = server.address().port;
    const noGrantClient = mcp(childEnv({
      MT_AGENT_HOME: home1,
      MT_AGENT_READINESS: prepare(home1, {
        login: true, packs: true, engine: false, os: true, ext: true, mic: true,
        studyCapture: true, grant: false, byok: true,
      }),
      MT_AGENT_TRANSPORT_FIXTURE: 'http://127.0.0.1:' + port + '/v1/chat/completions',
      OPENAI_API_KEY: KEY,
      DEEPSEEK_API_KEY: KEY,
      OPENAI_ACCESS_TOKEN: OAUTH,
    }));
    const grantClient = mcp(childEnv({
      MT_AGENT_HOME: home2,
      MT_AGENT_READINESS: prepare(home2, {
        login: true, packs: true, engine: true, os: true, ext: true, mic: true,
        studyCapture: true, grant: true, byok: false,
      }),
      MT_AGENT_TRANSPORT_FIXTURE: 'http://127.0.0.1:' + port + '/v1/chat/completions',
      OPENAI_API_KEY: KEY,
    }));
    try {
      await handshake(noGrantClient);
      const pNo = receiptOf(await noGrantClient.request('tools/call', { name: 'translate_page', arguments: { text: PAGE_TEXT } }));
      const eNo = receiptOf(await noGrantClient.request('tools/call', { name: 'explain_or_drill', arguments: { text: SENTENCE } }));
      const lNo = receiptOf(await noGrantClient.request('tools/call', { name: 'start_live_subtitles', arguments: {} }));
      eq(pNo.code, 'quota_or_key');
      eq(lNo.code, 'quota_or_key');
      eq(eNo.code, 'need_engine');
      eq(pNo.message, copy.FAILURES.grant_or_key_unavailable.line);
      eq(eNo.message, copy.FAILURES.need_engine.line);

      await handshake(grantClient);
      // With authenticated grant: true, preconditions pass and execution routes strictly to
      // host ports (returning need_ext/need_app when no App host is attached; zero direct LLM calls).
      const pOk = receiptOf(await grantClient.request('tools/call', { name: 'translate_page', arguments: { text: PAGE_TEXT } }));
      const eOk = receiptOf(await grantClient.request('tools/call', { name: 'explain_or_drill', arguments: { text: SENTENCE } }));
      const over = receiptOf(await grantClient.request('tools/call', {
        name: 'translate_page',
        arguments: { text: 'a'.repeat(contract.TEXT_MAX + 1) },
      }));
      eq(pOk.code, 'need_ext');
      eq(eOk.code, 'need_app');
      eq(over.code, 'bad_request');
      eq(over.message, '句子超过长度上限');
      eq(seen.length, 0, 'stdio must never call third-party provider endpoints directly');
      noSecret(JSON.stringify({ pNo, eNo, lNo, pOk, eOk, over }), 'grant-check');
    } finally {
      noGrantClient.stop();
      grantClient.stop();
      await new Promise((resolve) => server.close(resolve));
    }
  });

  test('host docs carry hosted-only guidance and zero third-party API key / host token env vars', () => {
    const docs = [
      'agent/hosts/README.md',
      'agent/hosts/codex/README.md',
      'agent/hosts/dsh/README.md',
      'agent/hosts/dsh/skills/belliedmonkey/SKILL.md',
    ];
    for (const rel of docs) {
      const text = fs.readFileSync(path.join(ROOT, rel), 'utf8');
      ok(text.includes(copy.HOST_KEY_HONEST), rel + ' missing hosted-only line');
      ok(!/OPENAI_API_KEY|DEEPSEEK_API_KEY|OPENAI_ACCESS_TOKEN|CODEX_ACCESS_TOKEN|CODEX_API_KEY|DEEPSEEK_AUTH_TOKEN/.test(text),
        rel + ' still advertises third-party host env keys/tokens');
      ok(!/去配置引擎与密钥|亦可在宿主配置自有|宿主可用自有订阅/.test(text),
        rel + ' still contains retired BYOK copy');
    }
  });
});
