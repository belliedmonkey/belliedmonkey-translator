// test/bel277-telemetry-sw.test.js — BEL-277：内容脚本遥测经 SW 代发。
//
// 两条边界在这里钉死：
//  ① 网页内容脚本（http/https）优先发 {action:'telemetrySend', url, init}；SW 不可用 /
//     非 2xx / 超时 ⇒ 立即整页降级，并在**同一批**上直连重发一次（复用同一 batch id）。
//     直连也失败才把批次放回队列。扩展页 / App 始终直连。
//  ② SW 只放行本 build 的 ingest 端点（origin+pathname 逐字相等）、body ≤64KB；
//     其他 URL 一律拒绝。被 SW 拒绝的批次走同一条降级路径，不静默丢。
const { loadModule, describe, test, ok, eq, deepEq, tick } = require('./harness');
const cfg = require('../build/telemetry.config.js');

const INGEST = 'https://ingest.test/functions/v1/bt-ingest';
const TEL = {
  url: INGEST,
  spec: { common: cfg.COMMON, events: cfg.EVENTS, limits: cfg.LIMITS },
};

// BEL-304：内容脚本现在会先发一条 telemetryPing（每页一次），sent 里因此混有
// 探测消息。断言「SW 收到几次批次」时只看 telemetrySend。
const swSends = (sent) => sent.filter((m) => m && m.action === 'telemetrySend');
const pings = (sent) => sent.filter((m) => m && m.action === 'telemetryPing');
// 探针回 ok、其余按测试给的行为回话。
const probeOk = (cb) => cb && cb({ ok: true });

function contentSandbox(opts = {}) {
  const store = {};
  const sent = [];
  const warnings = [];
  const fetched = [];
  const sandbox = {
    window: { MT_VERSION: '9.9.9', MT_FLAVOR: 'global', MT_TELEMETRY: opts.telemetry || TEL },
    location: { protocol: 'https:' },
    navigator: { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36', platform: 'Mac', language: 'zh-CN' },
    crypto: require('crypto').webcrypto,
    console: Object.assign({}, console, { warn: (...a) => warnings.push(a) }),
    fetch: async (url, init) => { fetched.push({ url, init }); return { ok: true }; },
    chrome: {
      i18n: { getUILanguage: () => 'zh-CN' },
      storage: { local: {
        get: (keys, cb) => cb(Object.fromEntries(keys.map((k) => [k, store[k]]))),
        set: (obj, cb) => { Object.assign(store, obj); cb && cb(); },
        remove: (keys, cb) => { for (const k of keys) delete store[k]; cb && cb(); },
      } },
      runtime: {
        lastError: null,
        sendMessage: (msg, cb) => {
          sent.push(msg);
          if (opts.sendMessage) return opts.sendMessage(msg, cb);
          cb && cb({ ok: true });
          return undefined;
        },
      },
    },
  };
  if (opts.store) Object.assign(store, opts.store);
  if (opts.setTimeout) sandbox.setTimeout = opts.setTimeout;
  if (opts.clearTimeout) sandbox.clearTimeout = opts.clearTimeout;
  const ctx = loadModule(['learn/telemetry.js'], sandbox);
  return { T: ctx.MTTelemetry, store, sent, warnings, fetched };
}

function backgroundLoader(opts = {}) {
  const listeners = [];
  const calls = [];
  const logs = [];
  const store = Object.assign({}, opts.store || {});
  const chrome = {
    runtime: {
      getURL: (p) => 'chrome-extension://abcdef/' + (p || ''),
      onInstalled: { addListener: () => {} },
      onMessage: { addListener: (fn) => listeners.push(fn) },
    },
    storage: { local: {
      get: (keys, cb) => {
        const out = {};
        for (const k of (Array.isArray(keys) ? keys : [keys])) if (k in store) out[k] = store[k];
        cb && cb(out);
        return Promise.resolve(out);
      },
      set: (o, cb) => { Object.assign(store, o); cb && cb(); return Promise.resolve(); },
      remove: (keys, cb) => { for (const k of (Array.isArray(keys) ? keys : [keys])) delete store[k]; cb && cb(); return Promise.resolve(); },
    } },
    action: { setBadgeText: () => {}, setBadgeBackgroundColor: () => {} },
  };
  const fetchImpl = async (url, init) => {
    if (/telemetry-endpoints\.json$/.test(String(url))) {
      if (opts.allowlistError) throw new Error('allowlist unavailable');
      return { ok: true, json: async () => ({ ingest: opts.ingest || [INGEST] }) };
    }
    calls.push({ url, init });
    if (opts.ingestError) throw opts.ingestError;
    return opts.ingestResponse || { ok: true, status: 200 };
  };
  const consoleImpl = {
    log: (...a) => logs.push(['log', ...a]),
    info: (...a) => logs.push(['info', ...a]),
    warn: (...a) => logs.push(['warn', ...a]),
    error: (...a) => logs.push(['error', ...a]),
  };
  loadModule('./background.js', {
    chrome, fetch: fetchImpl, AbortController, URL, setTimeout, clearTimeout, console: consoleImpl,
  });
  eq(listeners.length >= 1, true, 'background 没有注册 onMessage 监听器');
  return { listeners, calls, logs, store };
}

function sendBackground(listeners, msg) {
  return new Promise((resolve) => {
    for (const fn of listeners) {
      let answered = false;
      const ret = fn(msg, {}, (r) => { answered = true; resolve(r); });
      if (ret === true || answered) return;
    }
    resolve(undefined);
  });
}

describe('BEL-277 SW — 内容脚本路由与队列保留', () => {
  test('http(s) 内容脚本：SW 成功 ⇒ 只发 runtime 消息，不直接 fetch', async () => {
    const { T, store, sent, fetched } = contentSandbox();
    eq(await T.track('heartbeat'), true);
    eq(await T.flush(), true);
    eq(fetched.length, 0, '内容脚本直接 fetch 了 —— 页面 CSP 会把它拦掉');
    eq(pings(sent).length, 1, '每页应当恰好探测一次');
    const sends = swSends(sent);
    eq(sends.length, 1);
    eq(sends[0].url, INGEST);
    eq(sends[0].init.method, 'POST');
    eq(sends[0].init.headers['content-type'], 'text/plain');
    const body = JSON.parse(sends[0].init.body);
    eq(Array.isArray(body) && body.length, 1);
    eq(body[0].name, 'heartbeat');
    eq(store[T.KEYS.queue].length, 0, '成功之后队列没清');
  });

  // BEL-304 A 案：SW 仍优先；只有 SW 失败时才在同一批上直连重发一次。
  test('SW 非 2xx ⇒ 同一次 flush 内直连重发一次，队列清空', async () => {
    const { T, store, sent, fetched } = contentSandbox({
      sendMessage: (msg, cb) => {
        if (msg.action === 'telemetryPing') return probeOk(cb);
        cb({ ok: false, status: 500 });
      },
    });
    await T.track('heartbeat');
    eq(await T.flush(), true, 'SW 失败后直连重发成功，flush 应为 true');
    eq(swSends(sent).length, 1, 'SW 只该尝试一次');
    eq(fetched.length, 1, 'SW 失败后应当直连重发一次');
    eq(fetched[0].init.headers['x-mt-batch'], swSends(sent)[0].init.headers['x-mt-batch'],
      '直连重发换了 batch id');
    eq(store[T.KEYS.queue].length, 0, '重发成功后队列没清');
  });

  test('SW 不可用（sendMessage 抛）⇒ 本批直连重发，队列清空', async () => {
    const { T, store, fetched } = contentSandbox({
      sendMessage: (msg, cb) => {
        if (msg.action === 'telemetryPing') return probeOk(cb);
        throw new Error('Could not establish connection.');
      },
    });
    await T.track('heartbeat');
    eq(await T.flush(), true);
    eq(fetched.length, 1);
    eq(store[T.KEYS.queue].length, 0);
  });

  test('SW 超时 ⇒ 15s 后直连重发，队列清空（timeout 兜底，不悬着）', async () => {
    const timers = [];
    const realSet = setTimeout, realClear = clearTimeout;
    const { T, store, fetched } = contentSandbox({
      sendMessage: (msg, cb) => {
        if (msg.action === 'telemetryPing') return probeOk(cb);
        return undefined;   // 批次永不回调
      },
      setTimeout: (fn, ms) => {
        if (ms === 15000) { timers.push(fn); return 999; }   // SW_TIMEOUT_MS
        return realSet(fn, ms);
      },
      clearTimeout: (id) => { if (id !== 999) realClear(id); },
    });
    await T.track('heartbeat');
    const f = T.flush();
    await tick(0);
    eq(fetched.length, 0, 'SW 还在等，flush 就抢跑直连了');
    eq(timers.length, 1, '没有安排 SW 超时');
    timers[0]();
    eq(await f, true);
    eq(fetched.length, 1);
    eq(store[T.KEYS.queue].length, 0);
  });

  test('扩展页（chrome-extension://）保持直连 fetch', async () => {
    // 无 location 的 context 走扩展页 / App 分支（内容页才有 http(s) protocol）。
    const store = {};
    const direct = [];
    const ctx = loadModule(['learn/telemetry.js'], {
      window: { MT_VERSION: '9.9.9', MT_FLAVOR: 'global', MT_TELEMETRY: TEL },
      navigator: { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36', platform: 'Mac', language: 'zh-CN' },
      crypto: require('crypto').webcrypto,
      fetch: async (url, init) => { direct.push({ url, init }); return { ok: true }; },
      chrome: {
        i18n: { getUILanguage: () => 'en' },
        storage: { local: {
          get: (keys, cb) => cb(Object.fromEntries(keys.map((k) => [k, store[k]]))),
          set: (obj, cb) => { Object.assign(store, obj); cb && cb(); },
          remove: (keys, cb) => { for (const k of keys) delete store[k]; cb && cb(); },
        } },
        runtime: { lastError: null, sendMessage: () => { throw new Error('extension page must not use SW'); } },
      },
    });
    await ctx.MTTelemetry.track('heartbeat');
    eq(await ctx.MTTelemetry.flush(), true);
    eq(direct.length, 1, '扩展页直连 fetch 丢了');
    eq(direct[0].url, INGEST);
  });

  test('队列 >200：丢最旧、计数进 storage（不是事件）、console.warn 不静默', async () => {
    const old = Array.from({ length: 200 }, () => ({ name: 'heartbeat', props: {}, ts: '2026-01-01T00:00:00Z' }));
    const { T, store, warnings } = contentSandbox({ store: { 'tm:last': Date.now(), 'tm:queue': old } });
    eq(await T.track('heartbeat'), true);
    eq(store[T.KEYS.queue].length, T.QUEUE_CAP);
    eq(store.mtTelemetryDropped, 1, 'mtTelemetryDropped 没累加');
    eq(warnings.length, 1);
    eq(warnings[0][0], '[mt] telemetry dropped');
    eq(warnings[0][1], 1);
    eq(qNames(store, T).includes('heartbeat'), true);
  });

  test('正常页 payload 回归：信封字段/事件 props 与直连路径同一形状', async () => {
    const sw = contentSandbox();
    await sw.T.track('translate_ok', { provider: 'deepseek', kind: 'page', ms: 12 });
    await sw.T.flush();
    const viaSw = JSON.parse(swSends(sw.sent)[0].init.body)[0];

    const store = {};
    const direct = [];
    const ctx = loadModule(['learn/telemetry.js'], {
      window: { MT_VERSION: '9.9.9', MT_FLAVOR: 'global', MT_TELEMETRY: TEL },
      navigator: { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36', platform: 'Mac', language: 'zh-CN' },
      crypto: require('crypto').webcrypto,
      fetch: async (url, init) => { direct.push({ url, init }); return { ok: true }; },
      chrome: {
        i18n: { getUILanguage: () => 'en' },
        storage: { local: {
          get: (keys, cb) => cb(Object.fromEntries(keys.map((k) => [k, store[k]]))),
          set: (obj, cb) => { Object.assign(store, obj); cb && cb(); },
          remove: (keys, cb) => { for (const k of keys) delete store[k]; cb && cb(); },
        } },
        runtime: { lastError: null, sendMessage: () => { throw new Error('extension page must not use SW'); } },
      },
    });
    await ctx.MTTelemetry.track('translate_ok', { provider: 'deepseek', kind: 'page', ms: 12 });
    await ctx.MTTelemetry.flush();
    const viaDirect = JSON.parse(direct[0].init.body)[0];

    eq(Object.keys(viaSw).sort().join(','), Object.keys(viaDirect).sort().join(','));
    eq(viaSw.name, viaDirect.name);
    // BEL-294/BEL-296：translate_ok 的 op_id 是一次操作一个的随机 16-hex，两条路各发
    // 一次自然不同；除它以外的 props 必须逐字相同。
    const stripOp = (p) => { const c = Object.assign({}, p); delete c.op_id; return c; };
    ok(/^[0-9a-f]{16}$/.test(viaSw.props.op_id), 'SW 路径也要有 op_id');
    ok(/^[0-9a-f]{16}$/.test(viaDirect.props.op_id), '直连路径也要有 op_id');
    deepEq(stripOp(viaSw.props), stripOp(viaDirect.props));
    eq(viaSw.host, viaDirect.host);
    eq(viaSw.device, viaDirect.device);
    eq(viaSw.v, viaDirect.v);
    ok(/^[0-9a-f-]{36}$/.test(viaSw.install_id));
  });
});

function qNames(store, T) {
  return (store[T.KEYS.queue] || []).map((e) => e.name);
}

describe('BEL-277 SW — background 端点白名单 / 体限 / 失败', () => {
  const body = JSON.stringify([{ name: 'heartbeat' }]);

  test('命中本 build ingest ⇒ fetch 发出，返回 ok:true', async () => {
    const { listeners, calls, logs, store } = backgroundLoader();
    const r = await sendBackground(listeners, { action: 'telemetrySend', url: INGEST, init: { method: 'POST', body } });
    deepEq(r, { ok: true, status: 200 });
    eq(calls.length, 1);
    eq(calls[0].url, INGEST);
    eq(calls[0].init.body, body);
    await tick(0);
    eq(store.mtSwTelemetrySent, 1, 'SW 成功没有落 mtSwTelemetrySent');
    eq(store.mtSwTelemetryErrors, undefined);
    ok(logs.some((l) => l[0] === 'info' && l[1] === '[mt] telemetry sw sent'),
      'SW 成功没有日志 —— 页面 Console 看不到后台，日志是唯一的成功回执');
  });

  test('其他 host 拒绝（不 fetch）', async () => {
    const { listeners, calls, logs, store } = backgroundLoader();
    const r = await sendBackground(listeners, { action: 'telemetrySend', url: 'https://evil.test/functions/v1/bt-ingest', init: { method: 'POST', body } });
    eq(r.ok, false);
    eq(r.error, 'url_not_allowed');
    eq(calls.length, 0, '被拒绝的 URL 仍然被 fetch 了');
    await tick(0);
    eq(store.mtSwTelemetryDropped, 1, 'SW 拒绝的请求没有落 dropped 计数');
    eq(store.mtSwTelemetryErrors, 1);
    eq(store.mtSwTelemetryLastError, 'url_not_allowed');
    ok(logs.some((l) => l[0] === 'warn' && l[1] === '[mt] telemetry sw dropped'),
      'SW 丢弃没有 warn');
  });

  test('同 host 的其他 path / query / http 拒绝', async () => {
    const { listeners, calls } = backgroundLoader();
    for (const u of [
      'https://ingest.test/functions/v1/bt-ingest/evil',
      'https://ingest.test/functions/v1/bt-ingest?x=1',
      'https://ingest.test/functions/v1/whatever',
      'http://ingest.test/functions/v1/bt-ingest',
    ]) {
      const r = await sendBackground(listeners, { action: 'telemetrySend', url: u, init: { method: 'POST', body } });
      eq(r.ok, false, u);
    }
    eq(calls.length, 0);
  });

  test('body >64KB 拒绝；恰好 64KB 放行', async () => {
    const { listeners, calls } = backgroundLoader();
    const tooBig = 'x'.repeat(64 * 1024 + 1);
    const r1 = await sendBackground(listeners, { action: 'telemetrySend', url: INGEST, init: { method: 'POST', body: tooBig } });
    eq(r1.ok, false);
    eq(r1.error, 'body_too_large');
    eq(calls.length, 0);
    const okBody = 'x'.repeat(64 * 1024);
    const r2 = await sendBackground(listeners, { action: 'telemetrySend', url: INGEST, init: { method: 'POST', body: okBody } });
    eq(r2.ok, true);
    eq(calls.length, 1);
  });

  test('ingest 非 2xx ⇒ {ok:false,status}（内容脚本据此回队列）', async () => {
    const { listeners, logs, store } = backgroundLoader({ ingestResponse: { ok: false, status: 503 } });
    const r = await sendBackground(listeners, { action: 'telemetrySend', url: INGEST, init: { method: 'POST', body } });
    eq(r.ok, false);
    eq(r.status, 503);
    await tick(0);
    eq(store.mtSwTelemetryErrors, 1, 'SW 失败没有落 mtSwTelemetryErrors');
    eq(store.mtSwTelemetryLastError, 'http_503');
    eq(store.mtSwTelemetrySent, undefined);
    ok(logs.some((l) => l[0] === 'warn' && l[1] === '[mt] telemetry sw failed'),
      'SW 失败没有日志 —— 失败静默');
  });

  test('SW fetch 抛错 ⇒ errors 计数 + lastError，不静默', async () => {
    const { listeners, logs, store } = backgroundLoader({ ingestError: new TypeError('Failed to fetch') });
    const r = await sendBackground(listeners, { action: 'telemetrySend', url: INGEST, init: { method: 'POST', body } });
    eq(r.ok, false);
    eq(r.error, 'TypeError');
    await tick(0);
    eq(store.mtSwTelemetryErrors, 1);
    eq(store.mtSwTelemetryLastError, 'TypeError');
    ok(logs.some((l) => l[0] === 'warn' && l[1] === '[mt] telemetry sw failed'));
  });

  test('端点清单读取失败 ⇒ fail closed（全拒绝）', async () => {
    const { listeners, calls, store } = backgroundLoader({ allowlistError: true });
    const r = await sendBackground(listeners, { action: 'telemetrySend', url: INGEST, init: { method: 'POST', body } });
    eq(r.ok, false);
    eq(r.error, 'url_not_allowed');
    eq(calls.length, 0);
    await tick(0);
    eq(store.mtSwTelemetryDropped, 1);
  });

  test('非 telemetrySend 消息不占回话权（不影响 getSettings / proxyFetch）', async () => {
    const { listeners } = backgroundLoader();
    const telemetry = listeners[listeners.length - 1];
    eq(telemetry({ action: 'getSettings' }, {}, () => {}), undefined,
      'telemetry 监听器对别的消息返回 true —— 会吞掉后面的回话');
    eq(telemetry({ action: 'proxyFetch', url: 'https://x.test/', init: {} }, {}, () => {}), undefined);
  });
});
