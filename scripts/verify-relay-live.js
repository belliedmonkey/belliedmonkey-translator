#!/usr/bin/env node
// scripts/verify-relay-live.js — BEL-192 发布前 / 构建前中继 `/spec` 实时健康探针。
//
// 核对 global 与 china 免费额度中继的 `<relayUrl>/spec` 返回：
//   1. HTTP 200
//   2. 合法 JSON 对象且 `models.chat` 非空（防反代未命中路由回 200 空体假绿）
//   3. 可选按注册表核对 `models.chat` 一致性（--no-check-models 可仅验非空）
//
// 用法：
//   npm run verify:relay                                      # 校验 global + china（读 env / .local/backend.env）
//   node scripts/verify-relay-live.js --flavor china          # 仅校验中国版中继
//   node scripts/verify-relay-live.js --flavor global         # 仅校验国际版中继
//   node scripts/verify-relay-live.js --url https://api.belliedmonkey.com/functions/v1/bt-relay
//   node scripts/verify-relay-live.js --url http://127.0.0.1:8080/functions/v1/bt-relay --allow-http-localhost
//
// 退出码：0 = 全部通过，1 = 探活失败 / 模型不符 / 占位地址，2 = 参数错误。
'use strict';

const fs = require('fs');
const http = require('http');
const https = require('https');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const backendInject = require('../build/backend-inject.js');
const { specUrl, parseSpecBody, DEFAULT_TIMEOUT_MS } = require('../build/cn-relay-gate.js');

function usage(stream) {
  stream.write(
    'usage: node scripts/verify-relay-live.js [--flavor global|china|all] [--url <relayBaseUrl>]\n'
    + '                                         [--expect-chat <model>] [--no-check-models]\n'
    + '                                         [--timeout-ms <ms>] [--allow-http-localhost]\n',
  );
}

function parseArgs(argv) {
  const opts = {
    flavor: 'all',
    url: '',
    expectChat: '',
    checkModels: true,
    timeoutMs: DEFAULT_TIMEOUT_MS,
    allowHttpLocalhost: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) throw new Error(`${a} needs a value`);
      return argv[++i];
    };
    if (a === '--flavor') {
      const f = next();
      if (!['global', 'china', 'all'].includes(f)) throw new Error(`--flavor must be global, china, or all (got ${f})`);
      opts.flavor = f;
    } else if (a === '--url') {
      opts.url = next();
    } else if (a === '--expect-chat') {
      opts.expectChat = next();
    } else if (a === '--no-check-models') {
      opts.checkModels = false;
    } else if (a === '--timeout-ms') {
      const n = Number(next());
      if (!Number.isFinite(n) || n < 500 || n > 120000) throw new Error('--timeout-ms must be 500..120000');
      opts.timeoutMs = n;
    } else if (a === '--allow-http-localhost') {
      opts.allowHttpLocalhost = true;
    } else if (a === '--help' || a === '-h') {
      opts.help = true;
    } else {
      throw new Error(`unknown argument: ${a}`);
    }
  }
  return opts;
}

function loadEffectiveBackend(root = ROOT, env = process.env) {
  const values = backendInject.resolve(root, env);
  const file = path.join(root, 'extension', 'learn', 'backend.config.js');
  const text = backendInject.apply(fs.readFileSync(file, 'utf8'), values);
  const mod = { exports: {} };
  new Function('module', 'exports', text)(mod, mod.exports);
  return mod.exports;
}

function expectedChatModel(flavor, root = ROOT) {
  if (flavor === 'global') {
    const gm = require(path.join(root, 'build', 'grant-models.config.js'));
    return (gm && gm.chat) || '';
  }
  if (flavor === 'china') {
    const providers = require(path.join(root, 'build', 'providers.config.js'));
    const qwen = Array.isArray(providers) ? providers.find((p) => p && p.id === 'qwen') : null;
    const dm = qwen && qwen.defaultModel;
    return (dm && typeof dm === 'object' ? dm.china : dm) || '';
  }
  return '';
}

function resolveTargets(opts, { root = ROOT, env = process.env } = {}) {
  if (opts.url) {
    return [{
      label: 'Relay',
      relayUrl: opts.url,
      expectedModels: opts.expectChat ? { chat: opts.expectChat } : null,
    }];
  }
  const bk = loadEffectiveBackend(root, env);
  const targets = [];
  const wantGlobal = opts.flavor === 'all' || opts.flavor === 'global';
  const wantChina = opts.flavor === 'all' || opts.flavor === 'china';

  if (wantGlobal && bk.grant && bk.grant.enabled) {
    const base = String(bk.url || '').replace(/\/+$/, '');
    const relayPath = String(bk.grant.relayPath || '/functions/v1/bt-relay');
    const host = backendInject.hostOf(base);
    if (!base || /\.invalid$/i.test(host)) {
      throw new Error('Global relay target is still an .invalid placeholder — set MT_BACKEND_URL or .local/backend.env (or pass --flavor china / --url)');
    }
    const chat = opts.expectChat || (opts.checkModels ? expectedChatModel('global', root) : '');
    targets.push({
      label: 'Global relay',
      relayUrl: base + relayPath,
      expectedModels: chat ? { chat } : null,
    });
  }

  if (wantChina && bk.grant && bk.grant.china && bk.grant.china.ready) {
    const base = String(bk.grant.china.relayUrl || '').replace(/\/+$/, '');
    const host = backendInject.hostOf(base);
    if (!base || /\.invalid$/i.test(host)) {
      throw new Error('China relay target is still an .invalid placeholder — set MT_CHINA_RELAY_URL or .local/backend.env');
    }
    const chat = opts.expectChat || (opts.checkModels ? expectedChatModel('china', root) : '');
    targets.push({
      label: 'CN relay',
      relayUrl: base,
      expectedModels: chat ? { chat } : null,
    });
  }

  if (!targets.length) {
    throw new Error(`No enabled relay targets resolved for flavor=${opts.flavor}`);
  }
  return targets;
}

function probeRelayHttp(urlStr, { timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(urlStr);
    const client = u.protocol === 'http:' ? http : https;
    const req = client.request({
      protocol: u.protocol,
      hostname: u.hostname,
      port: u.port || (u.protocol === 'http:' ? 80 : 443),
      path: u.pathname + u.search,
      method: 'GET',
      headers: { Accept: 'application/json' },
      timeout: timeoutMs,
    }, (res) => {
      const chunks = [];
      let total = 0;
      const MAX_BYTES = 64 * 1024;
      res.on('data', (chunk) => {
        total += chunk.length;
        if (total <= MAX_BYTES) chunks.push(chunk);
      });
      res.on('end', () => {
        resolve({
          status: res.statusCode || 0,
          body: Buffer.concat(chunks).toString('utf8'),
        });
      });
    });
    req.on('timeout', () => {
      req.destroy(new Error(`timeout after ${timeoutMs}ms`));
    });
    req.on('error', (err) => reject(err));
    req.end();
  });
}

async function runVerifyRelay(argv, deps = {}) {
  const stdout = deps.stdout || process.stdout;
  const stderr = deps.stderr || process.stderr;
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (e) {
    stderr.write(`✗ ${e.message}\n`);
    usage(stderr);
    return 2;
  }
  if (opts.help) {
    usage(stdout);
    return 0;
  }

  let targets;
  try {
    targets = resolveTargets(opts, { root: deps.root || ROOT, env: deps.env || process.env });
  } catch (e) {
    stderr.write(`✗ ${e.message}\n`);
    return 1;
  }

  const probe = deps.probe || probeRelayHttp;
  let failed = 0;
  for (const t of targets) {
    let url;
    try {
      url = specUrl(t.relayUrl, { label: t.label, allowHttpLocalhost: opts.allowHttpLocalhost });
    } catch (e) {
      stderr.write(`✗ ${e.message}\n`);
      failed += 1;
      continue;
    }
    try {
      const res = await probe(url, { timeoutMs: opts.timeoutMs });
      if (Number(res.status) !== 200) {
        stderr.write(`✗ ${t.label} spec FAILED: ${url} returned HTTP ${res.status || '(empty)'}, expected 200\n`);
        failed += 1;
        continue;
      }
      const spec = parseSpecBody(res.body, url, { label: t.label, expectedModels: t.expectedModels });
      stdout.write(`✓ ${t.label} spec 200 — ${url} (chat=${spec.models.chat})\n`);
    } catch (e) {
      stderr.write(`✗ ${t.label} spec FAILED: ${url} — ${(e && e.message) || e}\n`);
      failed += 1;
    }
  }
  return failed ? 1 : 0;
}

if (require.main === module) {
  runVerifyRelay(process.argv.slice(2)).then((code) => process.exit(code));
}

module.exports = {
  parseArgs,
  resolveTargets,
  probeRelayHttp,
  runVerifyRelay,
};
