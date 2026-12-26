// test/cn-relay-gate.test.js — CN 中继地址与构建闸。
//
// 2026-11-04（BEL-188）：旧的腾讯云 Web 函数被删掉后，旧主机名仍然能编译、能签名、
// 能出包 —— 只有用户点翻译时才会失败。这个文件守三件事：
//   1. CN 的 relay 常量是现网新入口（intl 分支走 BEL-172 注入，常量是惰性占位）；
//   2. 全仓（工作树）不再出现旧主机名；
//   3. 构建闸在非 200 / 网络错误时必须抛错，200 时打出「CN relay spec 200」。
//
// 旧主机名在这里**故意拆开写**，否则这个测试自己就会成为全仓 grep 的那一条命中。

const fs = require('fs');
const http = require('http');
const path = require('path');
const { execFile } = require('child_process');
const { describe, test, ok, eq, match } = require('./harness');
const gate = require('../build/cn-relay-gate.js');
const { assertCnRelaySpec, specUrl } = gate;

const ROOT = path.join(__dirname, '..');
const CFG = require('../extension/learn/backend.config.js');
const PROD_RELAY = 'https://1320551096-7zvs1q2ggu.ap-beijing.tencentscf.com';
const STABLE_DOMAIN_RELAY = 'https://api.belliedmonkey.com/functions/v1/bt-relay';
const ALLOWED_CN_RELAYS = [PROD_RELAY, STABLE_DOMAIN_RELAY];
const OLD_TOKEN = '0kh88' + 'p4r7e'; // 不写成连续串：见文件头

function walk(dir, out = []) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    // .local 是本机草稿，按任务口径不算；out/ 是本次出包目录，不参与源码门禁。
    if (['.git', 'node_modules', '.local', 'out', 'out-reg', '.reasonix', 'test/layout/artifacts'].includes(ent.name)) continue;
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) { walk(p, out); continue; }
    out.push(p);
  }
  return out;
}

const TEXT_EXT = new Set([
  '.js', '.mjs', '.cjs', '.json', '.md', '.html', '.css', '.txt', '.sh', '.plist',
  '.swift', '.yml', '.yaml', '.xml', '.pbxproj', '.cff', '.strings', '.xcscheme',
]);

describe('CN relay — 现网入口常量', () => {
  test('CN 分支写死新 SCF 入口；intl 分支保留 BEL-172 惰性占位 + 注入', () => {
    const relay = String(CFG.grant.china.relayUrl || '').replace(/\/+$/, '');
    if (relay === 'https://relay.invalid') {
      // intl：BEL-172 把真实主机从 OSS 树里拿掉了，构建时由 MT_CHINA_RELAY_URL 注入。
      ok(fs.existsSync(path.join(ROOT, 'build/backend-inject.js')),
        'intl 的 relay 占位却没有 build/backend-inject.js —— 真实地址将没有来源');
      const inject = fs.readFileSync(path.join(ROOT, 'build/backend-inject.js'), 'utf8');
      match(inject, /chinaRelay:\s*'MT_CHINA_RELAY_URL'/, '注入模块不再认 MT_CHINA_RELAY_URL');
    } else {
      ok(ALLOWED_CN_RELAYS.includes(relay),
        `CN relay 不是合法的现网 SCF 或 BEL-192 稳定自定义域名入口：${relay}`);
    }
  });

  test('新旧主机名不会同时出现 —— 旧域名在配置文件里 0 命中', () => {
    const src = fs.readFileSync(path.join(ROOT, 'extension', 'learn', 'backend.config.js'), 'utf8');
    ok(!src.includes(OLD_TOKEN), 'backend.config.js 又出现了旧中继主机名');
  });

  test('工作树全文不再出现旧主机名（.local/out 除外）', () => {
    const hits = [];
    for (const p of walk(ROOT)) {
      if (!TEXT_EXT.has(path.extname(p))) continue;
      let st;
      try { st = fs.statSync(p); } catch (_) { continue; }
      if (st.size > 5 * 1024 * 1024) continue;
      let text;
      try { text = fs.readFileSync(p, 'utf8'); } catch (_) { continue; }
      if (text.includes(OLD_TOKEN)) hits.push(path.relative(ROOT, p));
    }
    eq(hits.length, 0, '旧中继主机名仍有命中：\n  ' + hits.join('\n  '));
  });
});

describe('CN relay — /spec 构建闸', () => {
  test('specUrl 拼在 relay 根上，并容忍尾部斜杠', () => {
    eq(specUrl(PROD_RELAY), PROD_RELAY + '/spec');
    eq(specUrl(PROD_RELAY + '///'), PROD_RELAY + '/spec');
  });

  test('200 → 通过，并打出固定日志「CN relay spec 200」', () => {
    const logs = [];
    const r = assertCnRelaySpec(PROD_RELAY, {
      getStatus: (u) => { eq(u, PROD_RELAY + '/spec'); return '200'; },
      log: (m) => logs.push(m),
    });
    eq(r.status, 200);
    eq(r.url, PROD_RELAY + '/spec');
    eq(logs.length, 1, `成功时只应打一行，实际 ${logs.length} 行`);
    ok(logs[0].includes('CN relay spec 200'), `日志缺少固定串：${logs[0]}`);
  });

  test('非 200 → 抛错，且不打印成功日志', () => {
    const logs = [];
    let error = null;
    try {
      assertCnRelaySpec(PROD_RELAY, { getStatus: () => '503', log: (m) => logs.push(m) });
    } catch (e) { error = e; }
    ok(error, '503 竟然没有让构建闸抛错');
    match(error.message, /HTTP 503/);
    match(error.message, /要求 200/);
    eq(logs.length, 0, '探活失败时不许打印「CN relay spec 200」');
  });

  test('网络错误 → 抛错（不把「连不上」当成 200）', () => {
    let error = null;
    try {
      assertCnRelaySpec(PROD_RELAY, {
        getStatus: () => { throw new Error('Could not resolve host'); },
        log: () => {},
      });
    } catch (e) { error = e; }
    ok(error, '网络错误竟然没有让构建闸抛错');
    match(error.message, /探活失败/);
    match(error.message, /Could not resolve host/);
  });

  test('build.js 在 CN flavor 写产物之前调用这道闸', () => {
    const build = fs.readFileSync(path.join(ROOT, 'build.js'), 'utf8')
      .split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');
    const i = build.indexOf('assertCnRelaySpec');
    ok(i >= 0, 'build.js 没有调用 assertCnRelaySpec —— 构建闸没接上');
    ok(/FLAVOR === 'china'/.test(build.slice(Math.max(0, i - 500), i)),
      '构建闸不在 CN flavor 分支里');
    ok(i < build.indexOf('copyDir(SRC, DIST)'),
      '构建闸排在产物写入之后 —— 失败时已经留下半成品');
  });

  test('BEL-192：specUrl 支持带路径前缀的稳定自定义域名（api.belliedmonkey.com/functions/v1/bt-relay）', () => {
    eq(specUrl(STABLE_DOMAIN_RELAY), STABLE_DOMAIN_RELAY + '/spec');
    eq(specUrl(STABLE_DOMAIN_RELAY + '/'), STABLE_DOMAIN_RELAY + '/spec');
  });

  test('BEL-192：/spec 必须校验 JSON 正文（防 Caddy 未命中路由返回 HTTP 200 空体假绿）', () => {
    eq(typeof gate.assertRelaySpec, 'function', 'build/cn-relay-gate.js 缺少通用 assertRelaySpec');
    eq(typeof gate.parseSpecBody, 'function', 'build/cn-relay-gate.js 缺少 parseSpecBody');

    const okRes = assertCnRelaySpec(STABLE_DOMAIN_RELAY, {
      fetchSpec: () => ({ status: 200, body: JSON.stringify({ models: { chat: 'qwen-plus' }, float_min_usd: 5 }) }),
      log: () => {},
    });
    eq(okRes.status, 200);
    eq(okRes.spec.models.chat, 'qwen-plus');

    const mustFail = (label, body, extraOpts = {}) => {
      let err = null;
      try {
        assertCnRelaySpec(STABLE_DOMAIN_RELAY, Object.assign({
          fetchSpec: () => ({ status: 200, body }),
          log: () => {},
        }, extraOpts));
      } catch (e) { err = e; }
      ok(err, `${label} 竟被 200 放行`);
    };
    mustFail('200 空体（Caddy 未命中路径）', '');
    mustFail('200 HTML 错页', '<html><body>OK</body></html>');
    mustFail('200 JSON 缺少 models.chat', JSON.stringify({ float_min_usd: 5 }));
    mustFail('200 JSON models.chat 为空串', JSON.stringify({ models: { chat: '' } }));
    mustFail('200 JSON models.chat 与期望不符', JSON.stringify({ models: { chat: 'wrong-model' } }), {
      expectedModels: { chat: 'qwen-plus' },
    });
  });

  test('BEL-192：scripts/verify-relay-live.js 对真实本地 mock HTTP 服务逐状态验真（红/绿）', async () => {
    const script = path.join(ROOT, 'scripts', 'verify-relay-live.js');
    ok(fs.existsSync(script), '缺少 scripts/verify-relay-live.js');

    let mode = 'ok';
    const srv = http.createServer((req, res) => {
      if (req.url !== '/functions/v1/bt-relay/spec') {
        res.writeHead(404); res.end('not found'); return;
      }
      if (mode === 'ok') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ models: { chat: 'qwen-plus' }, float_min_usd: 5 }));
      } else if (mode === 'empty200') {
        res.writeHead(200); res.end('');
      } else if (mode === '405') {
        res.writeHead(405, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'method not allowed' }));
      } else if (mode === '503') {
        res.writeHead(503, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'grant_misconfigured' }));
      } else if (mode === 'wrongModel') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ models: { chat: 'unexpected-model' }, float_min_usd: 5 }));
      }
    });
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    const port = srv.address().port;
    const base = `http://127.0.0.1:${port}/functions/v1/bt-relay`;

    const runCli = (args) => new Promise((resolve) => {
      execFile(process.execPath, [script].concat(args), {
        cwd: ROOT, encoding: 'utf8',
      }, (err, stdout, stderr) => {
        if (!err) resolve({ code: 0, out: String(stdout || '') + String(stderr || '') });
        else resolve({ code: typeof err.code === 'number' ? err.code : 1, out: String(stdout || '') + String(stderr || '') });
      });
    });

    try {
      mode = 'ok';
      const pass = await runCli(['--url', base, '--expect-chat', 'qwen-plus', '--allow-http-localhost']);
      eq(pass.code, 0, `合法 /spec 应返回 0：\n${pass.out}`);
      match(pass.out, /spec 200/i);

      mode = 'empty200';
      const empty = await runCli(['--url', base, '--allow-http-localhost']);
      ok(empty.code !== 0, '200 空体必须失败');

      mode = '405';
      const m405 = await runCli(['--url', base, '--allow-http-localhost']);
      ok(m405.code !== 0, '405 必须失败');
      match(m405.out, /405/);

      mode = '503';
      const m503 = await runCli(['--url', base, '--allow-http-localhost']);
      ok(m503.code !== 0, '503 必须失败');

      mode = 'wrongModel';
      const wrong = await runCli(['--url', base, '--expect-chat', 'qwen-plus', '--allow-http-localhost']);
      ok(wrong.code !== 0, '模型不匹配必须失败');

      // 非回环 http:// 即使带 --allow-http-localhost 也必须拒绝
      const nonLocalHttp = await runCli(['--url', 'http://api.belliedmonkey.com/functions/v1/bt-relay', '--allow-http-localhost']);
      ok(nonLocalHttp.code !== 0, '非回环 http:// 必须拒绝');
    } finally {
      await new Promise((r) => srv.close(r));
    }
  });
});
