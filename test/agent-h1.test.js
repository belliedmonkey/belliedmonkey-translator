// test/agent-h1.test.js — N25 H1 packaging. Wrappers must launch the W2 kernel
// and name the same seven action ids. They must not add a second contract,
// a remote URL, or a Grok/Muse local plugin.
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { describe, test, ok, eq, deepEq } = require('./harness');

const ROOT = path.join(__dirname, '..');
const contract = require('../agent/contract');
const copy = require('../agent/copy');

const LAUNCHER = path.join(ROOT, 'agent/hosts/codex/stdio.js');
const HOSTS_README = path.join(ROOT, 'agent/hosts/README.md');
const CODEX_README = path.join(ROOT, 'agent/hosts/codex/README.md');
const CODEX_TOML = path.join(ROOT, '.codex/config.toml');

const HONEST = [
  'Remote MCP is published at https://mcp.belliedmonkey.com/mcp/v1 (OAuth).',
  'Local stdio is still the daily entry point.',
  '不要把本进程说成已上架云 MCP',
];
const REMOTE = 'https://mcp.belliedmonkey.com/mcp/v1';

function read(file) {
  return fs.readFileSync(file, 'utf8');
}

function toolBullets(md) {
  const parts = md.split(/^## Tools\r?$/m);
  ok(parts.length >= 2, 'skill has no ## Tools section');
  const section = parts[1].split(/^## /m)[0];
  const names = [];
  for (const line of section.split(/\r?\n/)) {
    const m = /^- `([^`]+)`$/.exec(line);
    if (m) names.push(m[1]);
  }
  return names;
}

function dottedTools(md) {
  const line = md.split(/\r?\n/).find((l) => l.includes('`ready.check` · `open_setup`'));
  ok(line, 'missing the seven-tool line');
  return [...line.matchAll(/`([^`]+)`/g)].map((m) => m[1]);
}

function walk(dir, out) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    ok(!/grok|muse/i.test(ent.name), 'packaging path names a Grok/Muse plugin: ' + ent.name);
    const abs = path.join(dir, ent.name);
    if (ent.isDirectory()) walk(abs, out);
    else out.push(abs);
  }
  return out;
}

function client(script) {
  const proc = spawn(process.execPath, [script], {
    cwd: ROOT,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let buf = '';
  const stderr = [];
  const waiters = new Map();
  let seq = 0;
  proc.stderr.on('data', (c) => stderr.push(String(c)));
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
  function request(method, params) {
    const id = ++seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('timeout ' + method + ' stderr=' + stderr.join(''))), 4000);
      waiters.set(id, (msg) => { clearTimeout(timer); resolve(msg); });
      proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
  }
  return {
    proc,
    request,
    stop() { proc.kill('SIGTERM'); },
  };
}

describe('agent H1 Codex packaging', () => {
  test('Codex config launches the stdio file and root .mcp.json points to remote MCP', () => {
    const toml = read(CODEX_TOML);
    eq((toml.match(/^\[mcp_servers\.[^\]]+\]/gm) || []).join('\n'), '[mcp_servers.belliedmonkey]');
    ok(/^command = "node"$/m.test(toml));
    ok(/^args = \["agent\/hosts\/codex\/stdio\.js"\]$/m.test(toml));
    ok(!/https?:\/\//.test(toml));
    ok(!/^url\s*=/m.test(toml));

    const rootMcp = JSON.parse(read(path.join(ROOT, '.mcp.json')));
    deepEq(Object.keys(rootMcp.mcpServers), ['belliedmonkey']);
    eq(rootMcp.mcpServers.belliedmonkey.type, 'http');
    eq(rootMcp.mcpServers.belliedmonkey.url, REMOTE);

    const pkg = JSON.parse(read(path.join(ROOT, 'package.json')));
    ok(/^\d+\.\d+\.\d+$/.test(pkg.version), 'package.json version must be semver: ' + pkg.version);
    eq(pkg.version, JSON.parse(read(path.join(ROOT, 'extension/manifest.json'))).version);
    eq(pkg.scripts['agent:mcp'], 'node agent/mcp-stdio.js');
  });

  test('launcher has no tool schema and loads agent/mcp-stdio.js', () => {
    const src = read(LAUNCHER);
    ok(src.includes("path.join(__dirname, '..', '..', 'mcp-stdio.js')"));
    ok(fs.existsSync(path.join(ROOT, 'agent/mcp-stdio.js')));
    for (const name of contract.ACTIONS) ok(!src.includes(name), 'launcher repeats tool ' + name);
    ok(!src.includes('ready_check'));
    ok(!/grok|muse/i.test(src));
    const files = walk(path.join(ROOT, 'agent/hosts'), []);
    ok(files.indexOf(LAUNCHER) !== -1);
  });

  test('READMEs and Codex docs name the same seven tools', () => {
    deepEq(dottedTools(read(HOSTS_README)), contract.ACTIONS.slice());
    deepEq(dottedTools(read(CODEX_README)), contract.ACTIONS.slice());
    ok(read(CODEX_README).includes('没有第二份名字 `ready_check`'));
    for (const file of [HOSTS_README, CODEX_README]) {
      const text = read(file);
      for (const line of HONEST) ok(text.includes(line), path.basename(file) + ' missing: ' + line);
      ok(text.includes(copy.HOST_KEY_HONEST), path.basename(file) + ' missing host-key line');
      ok(!/https?:\/\//.test(text.split(REMOTE).join('')), path.basename(file) + ' has an unexpected URL');
    }
    ok(read(HOSTS_README).includes('codex mcp add belliedmonkey -- node "$PWD/agent/hosts/codex/stdio.js"'));
    ok(read(CODEX_README).includes('codex mcp add belliedmonkey -- node "$PWD/agent/hosts/codex/stdio.js"'));
  });

  test('stdio launcher returns the W2 tool list and rejects ready_check', async () => {
    const c = client(LAUNCHER);
    try {
      const init = await c.request('initialize', {
        protocolVersion: '2025-06-18',
        capabilities: {},
        clientInfo: { name: 'h1-test', version: '0' },
      });
      eq(init.result.serverInfo.name, 'belliedmonkey');
      eq(init.result.serverInfo.version, contract.TRACK);
      ok(init.result.instructions.includes('Remote MCP is published at https://mcp.belliedmonkey.com/mcp/v1 (OAuth).'));
      const list = await c.request('tools/list', {});
      deepEq(list.result.tools.map((t) => t.name), contract.ACTIONS.slice());
      const missing = await c.request('tools/call', { name: 'ready_check', arguments: {} });
      eq(missing.error.code, -32602);
      const ready = await c.request('tools/call', { name: 'ready.check', arguments: {} });
      const receipt = JSON.parse(ready.result.content[0].text);
      eq(receipt.action, 'ready.check');
      eq(receipt.code, 'ok');
      deepEq(Object.keys(receipt), contract.RECEIPT_KEYS.slice());
      ok(!ready.result.content[0].text.includes('belliedmonkey://'));
    } finally {
      c.stop();
    }
  });
});
