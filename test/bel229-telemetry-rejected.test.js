// test/bel229-telemetry-rejected.test.js — BEL-229：HTTP 200 + rejected 不是成功。
//
// 钉死的六条：
//   ① 200 + accepted=全部 ⇒ 整批清；这是唯一会清空一批的形状。
//   ② 200 + accepted:0 + rejected 非空 ⇒ **不清**，事件留在队列，记 _r。
//   ③ 200 + 部分接受 ⇒ 只清被接受的，被拒的留在队列（带 _r）。
//   ④ 同一坏事件连续被拒到上限 ⇒ 从队列拿掉 + 本机计数，不无限重试。
//   ⑤ 本机计数分得开「发了但被拒」（mtTelemetryServerRejected）与「没发 / 传输失败」
//      （mtTelemetryDirectFail）。
//   ⑥ SW 代发也把 accepted / rejected 带回来；200+rejected **不**触发直连重发。
//
// 全部用本地 fetch / sendMessage 桩，不打生产 ingest，也不碰服务端校验。
const { loadModule, describe, test, ok, eq, deepEq } = require('./harness');
const cfg = require('../build/telemetry.config.js');

const INGEST = 'https://ingest.test/functions/v1/bt-ingest';
const TEL = { url: INGEST, spec: { common: cfg.COMMON, events: cfg.EVENTS, limits: cfg.LIMITS } };

function storageOf(store) {
  return { local: {
    get: (keys, cb) => cb(Object.fromEntries(keys.map((k) => [k, store[k]]))),
    set: (obj, cb) => { Object.assign(store, obj); cb && cb(); },
    remove: (keys, cb) => { for (const k of keys) delete store[k]; cb && cb(); },
  } };
}

const json = (body, status = 200) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
});

// 扩展页 / App：没有 location ⇒ 直连，不走 SW。
function loadDirect(fetchImpl, opts = {}) {
  const store = Object.assign({}, opts.store || {});
  const sandbox = {
    window: { MT_VERSION: '9.9.9', MT_FLAVOR: 'global', MT_TELEMETRY: TEL },
    navigator: { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X)', platform: 'iPhone', language: 'zh-CN' },
    crypto: require('crypto').webcrypto,
    console: Object.assign({}, console, { warn: () => {} }),
    fetch: fetchImpl,
    chrome: { i18n: { getUILanguage: () => 'zh-CN' }, storage: storageOf(store) },
  };
  const ctx = loadModule(['learn/telemetry.js'], sandbox);
  return { T: ctx.MTTelemetry, store };
}

// 网页内容脚本：location= https ⇒ 先探 SW，再走 telemetrySend。
function loadContent(sendMessage) {
  const store = {};
  const sent = [];
  const fetched = [];
  const sandbox = {
    window: { MT_VERSION: '9.9.9', MT_FLAVOR: 'global', MT_TELEMETRY: TEL },
    location: { protocol: 'https:' },
    navigator: { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36', platform: 'Mac', language: 'zh-CN' },
    crypto: require('crypto').webcrypto,
    console: Object.assign({}, console, { warn: () => {} }),
    fetch: async (url, init) => { fetched.push({ url, init }); return json({ accepted: 999, rejected: [] }); },
    chrome: {
      i18n: { getUILanguage: () => 'zh-CN' },
      storage: storageOf(store),
      runtime: {
        lastError: null,
        sendMessage: (msg, cb) => {
          sent.push(msg);
          if (msg.action === 'telemetryPing') return cb && cb({ ok: true });
          return sendMessage(msg, cb);
        },
      },
    },
  };
  const ctx = loadModule(['learn/telemetry.js'], sandbox);
  return { T: ctx.MTTelemetry, store, sent, fetched };
}

// 直接种队列，避免 track() 的 10 条阈值 / 定时器干扰「第几次 flush」。
function seed(T, store, n) {
  store[T.KEYS.queue] = Array.from({ length: n }, (_, i) => ({
    name: 'heartbeat', props: { n: i }, ts: '2026-11-30T00:00:00Z',
  }));
  store[T.KEYS.last] = 0;
}
const queue = (T, store) => store[T.KEYS.queue] || [];
// 绕过 5 秒软锁：每轮 flush 前把 tm:last 归零。
async function flushNow(T, store) {
  store[T.KEYS.last] = 0;
  return T.flush();
}

describe('BEL-229 · 直连：200 + rejected 不清队列', () => {
  test('200 + accepted:0 + rejected ⇒ 整批保留，记 _r / 本机拒收计数', async () => {
    const { T, store } = loadDirect(async () => json({ accepted: 0, rejected: [{ index: 0, why: 'unknown_event' }] }));
    seed(T, store, 1);
    eq(await flushNow(T, store), false, 'rejected 非空不能报成功');
    eq(queue(T, store).length, 1, '被拒事件被清出队列 = 静默丢失');
    eq(queue(T, store)[0]._r, 1, '应记一次重试');
    eq(store[T.KEYS.srvRej], 1, '发了但被拒要进 serverRejected');
    eq(store[T.KEYS.directFail], undefined, '这不是传输失败');
  });

  test('200 + accepted=全部 + rejected:[] ⇒ 整批清（唯一清空的形状）', async () => {
    const { T, store } = loadDirect(async () => json({ accepted: 3, rejected: [] }));
    seed(T, store, 3);
    eq(await flushNow(T, store), true);
    eq(queue(T, store).length, 0, '全部接受后队列没清');
    eq(store[T.KEYS.srvRej], undefined, '全部接受不该记拒收');
    eq(store[T.KEYS.directFail], undefined);
  });

  test('200 + accepted 覆盖本批但 rejected 非空（自相矛盾）⇒ 保守不清', async () => {
    const { T, store } = loadDirect(async () => json({ accepted: 2, rejected: [{ index: 0, why: 'unknown_event' }] }));
    seed(T, store, 2);
    eq(await flushNow(T, store), false, 'rejected 非空就不能整批清');
    eq(queue(T, store).length, 2);
  });

  test('200 + 部分接受 ⇒ 只清被接受的，被拒的留队列（换新 batch id）', async () => {
    const { T, store } = loadDirect(async (url, init) => {
      const body = JSON.parse(init.body);
      eq(body.length, 3);
      return json({ accepted: 2, rejected: [{ index: 2, why: 'unknown_event' }] });
    });
    seed(T, store, 3);
    eq(await flushNow(T, store), false);
    const q = queue(T, store);
    eq(q.length, 1, '只应留下被拒的那条');
    eq(q[0].props.n, 2, '留下的必须是被拒的第 3 条');
    eq(q[0]._r, 1);
    ok(!('_b' in q[0]), '批次组成变了，必须换新 batch id');
    eq(store[T.KEYS.srvRej], 1);
  });

  test('200 + 部分接受但 rejected 只给原因、定位不到 ⇒ 保守保留整批（不静默丢）', async () => {
    const { T, store } = loadDirect(async () => json({ accepted: 2, rejected: ['unknown_event'] }));
    seed(T, store, 3);
    eq(await flushNow(T, store), false);
    const q = queue(T, store);
    eq(q.length, 3, '定位不到具体哪条时，宁可重发也不能丢');
    ok(q.every((e) => e._r === 1), '三条都记一次重试');
    eq(store[T.KEYS.srvRej], 1);
  });

  test('队列内部字段 _r / _b 绝不进请求体', async () => {
    const bodies = [];
    const { T, store } = loadDirect(async (url, init) => {
      bodies.push(JSON.parse(init.body));
      return json({ accepted: 0, rejected: [{ index: 0 }] });
    });
    seed(T, store, 1);
    await flushNow(T, store);
    ok(queue(T, store)[0]._b, '第一次发送应给队列项带上内部 batch id');
    await flushNow(T, store);
    const row = bodies[bodies.length - 1][0];
    ok(!('_r' in row), '_r 不能进请求体');
    ok(!('_b' in row), '_b 不能进请求体');
    deepEq(Object.keys(row).sort(), ['device', 'flavor', 'host', 'install_id', 'name', 'props', 'ts', 'ui', 'v']);
  });

  test('200 + 有 body 但没有 accepted ⇒ 不当成功（保留队列）', async () => {
    const { T, store } = loadDirect(async () => json({ rejected: [] }));
    seed(T, store, 1);
    eq(await flushNow(T, store), false);
    eq(queue(T, store).length, 1);
    eq(queue(T, store)[0]._r, 1);
  });

  test('200 + body 是 JSON 字符串（非契约对象）⇒ 不当成功', async () => {
    const { T, store } = loadDirect(async () => ({ ok: true, status: 200, json: async () => 'ok' }));
    seed(T, store, 1);
    eq(await flushNow(T, store), false);
    eq(queue(T, store).length, 1);
  });

  test('200 + 没有 body（老部署 / 测试桩）⇒ 沿用 2xx 即成功', async () => {
    const { T, store } = loadDirect(async () => ({ ok: true, status: 200 }));
    seed(T, store, 2);
    eq(await flushNow(T, store), true);
    eq(queue(T, store).length, 0);
  });
});

describe('BEL-229 · 同一坏事件有上限，不把队列卡死', () => {
  test('连续被拒 3 次 ⇒ 拿掉 + 记 serverDropped，队列不再卡住', async () => {
    const { T, store } = loadDirect(async () => json({ accepted: 0, rejected: [{ index: 0, why: 'bad_prop:ms' }] }));
    seed(T, store, 1);
    eq(T.SRV_REJ_MAX, 3);

    eq(await flushNow(T, store), false);
    eq(queue(T, store)[0]._r, 1);
    eq(await flushNow(T, store), false);
    eq(queue(T, store)[0]._r, 2);

    eq(await flushNow(T, store), false, '第 3 次仍被拒，但不能报成功');
    eq(queue(T, store).length, 0, '触顶后必须从队列拿掉');
    eq(store[T.KEYS.srvDrop], 1, '触顶丢弃要记可观测计数');
    eq(store[T.KEYS.srvRej], 3, '每次拒收都记');
  });

  test('坏事件不挡好事件：同一批里好的被接受后清掉，坏的留下', async () => {
    let call = 0;
    const { T, store } = loadDirect(async (url, init) => {
      call += 1;
      const body = JSON.parse(init.body);
      // 每次都只拒第 0 条（bad），其它接受。
      return json({ accepted: body.length - 1, rejected: [{ index: 0, why: 'bad_prop:ms' }] });
    });
    seed(T, store, 2);
    eq(await flushNow(T, store), false);
    eq(queue(T, store).length, 1, '好事件应被清掉，坏事件留下');
    eq(queue(T, store)[0].props.n, 0);
    eq(call, 1);
  });
});

describe('BEL-229 · 可观测计数分得开拒收与传输失败', () => {
  test('传输抛异常 ⇒ 队列留、directFail+1、serverRejected 不动', async () => {
    const { T, store } = loadDirect(async () => { const e = new Error('down'); e.name = 'TypeError'; throw e; });
    seed(T, store, 2);
    eq(await flushNow(T, store), false);
    eq(queue(T, store).length, 2, '传输失败不能丢队列');
    ok(queue(T, store).every((e) => e._r === undefined), '传输失败不消耗拒收预算');
    eq(store[T.KEYS.directFail], 1, '没发出去要进 directFail');
    eq(store[T.KEYS.srvRej], undefined, '传输失败不能记成服务端拒收');
  });

  test('HTTP 500 ⇒ 队列留、directFail+1、serverRejected 不动', async () => {
    const { T, store } = loadDirect(async () => ({ ok: false, status: 500 }));
    seed(T, store, 1);
    eq(await flushNow(T, store), false);
    eq(queue(T, store).length, 1);
    eq(store[T.KEYS.directFail], 1);
    eq(store[T.KEYS.srvRej], undefined);
  });

  test('计数只有数字，没有事件内容', async () => {
    const { T, store } = loadDirect(async () => json({ accepted: 0, rejected: [{ index: 0, why: 'unknown_event' }] }));
    store[T.KEYS.queue] = [{ name: 'heartbeat', props: { n: 7, secret: 'do-not-leak' }, ts: '2026-11-30T00:00:00Z' }];
    store[T.KEYS.last] = 0;
    await flushNow(T, store);
    eq(typeof store[T.KEYS.srvRej], 'number');
    ok(!/do-not-leak/.test(String(store[T.KEYS.srvRej])), '计数里不能有事件内容');
  });
});

describe('BEL-229 · SW 代发路径也遵守同一契约', () => {
  test('SW 回 200 + accepted:0 + rejected ⇒ 不清，且不直连重发', async () => {
    const { T, store, fetched } = loadContent((msg, cb) => cb({ ok: true, status: 200, accepted: 0, rejected: [{ index: 0 }] }));
    seed(T, store, 1);
    eq(await flushNow(T, store), false);
    eq(queue(T, store).length, 1, 'SW 路径也不能把 rejected 当成功');
    eq(queue(T, store)[0]._r, 1);
    eq(fetched.length, 0, '200+rejected 是送达，不是 SW 失败，不该直连重发');
    eq(store[T.KEYS.srvRej], 1);
  });

  test('SW 回 200 + accepted=全部 ⇒ 整批清', async () => {
    const { T, store } = loadContent((msg, cb) => cb({ ok: true, status: 200, accepted: 2, rejected: [] }));
    seed(T, store, 2);
    eq(await flushNow(T, store), true);
    eq(queue(T, store).length, 0);
  });

  test('SW 传输失败（ok:false）仍降级直连重发（原 BEL-304 行为不变）', async () => {
    const { T, store, fetched } = loadContent((msg, cb) => cb({ ok: false, status: 500 }));
    seed(T, store, 1);
    eq(await flushNow(T, store), true);
    eq(fetched.length, 1, 'SW 失败后应直连重发一次');
    eq(queue(T, store).length, 0);
  });
});

describe('BEL-229 · background SW 只补 accepted / rejected 契约', () => {
  function backgroundLoader(ingestResponse) {
    const listeners = [];
    const chrome = {
      runtime: {
        getURL: (p) => 'chrome-extension://abcdef/' + (p || ''),
        onInstalled: { addListener: () => {} },
        onMessage: { addListener: (fn) => listeners.push(fn) },
      },
      storage: { local: { get: (k, cb) => cb && cb({}), set: (o, cb) => cb && cb(), remove: (k, cb) => cb && cb() } },
      action: { setBadgeText: () => {}, setBadgeBackgroundColor: () => {} },
    };
    const fetchImpl = async (url) => {
      if (/telemetry-endpoints\.json$/.test(String(url))) {
        return { ok: true, json: async () => ({ ingest: [INGEST] }) };
      }
      return ingestResponse;
    };
    loadModule('./background.js', { chrome, fetch: fetchImpl, AbortController, URL, setTimeout, clearTimeout, console });
    return listeners;
  }
  function send(listeners, msg) {
    return new Promise((resolve) => {
      for (const fn of listeners) {
        let answered = false;
        const ret = fn(msg, {}, (r) => { answered = true; resolve(r); });
        if (ret === true || answered) return;
      }
      resolve(undefined);
    });
  }
  const body = JSON.stringify([{ name: 'heartbeat' }]);

  test('2xx + {accepted:0,rejected:[...]} ⇒ 原样带回 accepted / rejected', async () => {
    const listeners = backgroundLoader({ ok: true, status: 200, json: async () => ({ accepted: 0, rejected: [{ index: 0, why: 'unknown_event' }] }) });
    const r = await send(listeners, { action: 'telemetrySend', url: INGEST, init: { method: 'POST', body } });
    eq(r.ok, true);
    eq(r.accepted, 0);
    eq(Array.isArray(r.rejected) && r.rejected.length, 1);
  });

  test('2xx + 无 body ⇒ 仍只回 {ok,status}（老桩兼容）', async () => {
    const listeners = backgroundLoader({ ok: true, status: 200 });
    const r = await send(listeners, { action: 'telemetrySend', url: INGEST, init: { method: 'POST', body } });
    eq(r.ok, true);
    eq(r.accepted, undefined);
  });
});
