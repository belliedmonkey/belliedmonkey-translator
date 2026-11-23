// t1284 — event identity and true Safari build number for telemetry.
//
// This file is intentionally written before the implementation:
//   · `event_id` must be stable across a retry of the same queued event, but a
//     second logical emission (even with the same op_id) must get a different id.
//   · `build` must come from a real package build number, never from the
//     marketing version (1.23.4).
const { describe, test, ok, eq, deepEq, loadModule } = require('./harness');

function loadTel(extra = {}) {
  const store = {};
  const sends = [];
  const cfg = require('../build/telemetry.config.js');
  const window = Object.assign({
    MT_VERSION: '1.23.4',
    MT_FLAVOR: 'china',
    MT_TELEMETRY: { url: 'https://cn.test/functions/v1/bt-ingest',
      spec: { common: cfg.COMMON, events: cfg.EVENTS, limits: cfg.LIMITS } },
  }, extra);
  const ctx = loadModule(['learn/telemetry.js'], {
    window,
    URL,
    navigator: { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Safari/605.1.15', platform: 'Mac', language: 'zh-CN' },
    crypto: require('crypto').webcrypto,
    fetch: async (url, init) => { sends.push({ url, body: JSON.parse(init.body) }); return { ok: true }; },
    chrome: { i18n: { getUILanguage: () => 'zh-CN' }, storage: { local: {
      get: (keys, cb) => cb(Object.fromEntries(keys.map((k) => [k, store[k]]))),
      set: (obj, cb) => { Object.assign(store, obj); cb && cb(); },
      remove: (keys, cb) => { for (const k of keys) delete store[k]; cb && cb(); },
    } } },
  });
  return { T: ctx.MTTelemetry, store, sends };
}

describe('t1284 — build number', () => {
  test('Safari MT_BUILD is a real build number, not marketing version', () => {
    const { T } = loadTel({ MT_BUILD: 178 });
    eq(T.buildNo(), 178);
    const env = T._envelope('11111111-1111-4111-8111-111111111111', {
      ts: '2026-11-23T10:00:00Z', name: 'heartbeat', props: {},
    });
    eq(env.build, 178);
    ok(env.build !== 1 && env.build !== 1234, 'must not be marketing version pieces');
  });

  test('missing or invalid MT_BUILD omits the whole key', () => {
    for (const v of [undefined, null, '', '178', 1.5, -1, 1e10]) {
      const { T } = loadTel(v === undefined ? {} : { MT_BUILD: v });
      const env = T._envelope('11111111-1111-4111-8111-111111111111', {
        ts: '2026-11-23T10:00:00Z', name: 'heartbeat', props: {},
      });
      eq(Object.prototype.hasOwnProperty.call(env, 'build'), false, 'build for ' + String(v));
    }
  });

  test('PBX CURRENT_PROJECT_VERSION and env parsing are strict', () => {
    const { buildNumberFromEnv, buildNumberFromPbx } = require('../build/build-number');
    eq(buildNumberFromEnv({ MT_BUILD_NUMBER: '178' }), 178);
    eq(buildNumberFromEnv({ MT_BUILD_NUMBER: '1.23.4' }), undefined);
    eq(buildNumberFromEnv({ MT_BUILD_NUMBER: '0' }), undefined);
    eq(buildNumberFromPbx('CURRENT_PROJECT_VERSION = 178;'), 178);
    eq(buildNumberFromPbx('CURRENT_PROJECT_VERSION = 1;'), 1);
    eq(buildNumberFromPbx('MARKETING_VERSION = 1.23.4;'), undefined);
  });
});

describe('t1284 — event_id', () => {
  test('two segment requests under one op get distinct event ids and both stay queued', async () => {
    const { T, store } = loadTel();
    await T.track('translate_req', { kind: 'page', op_id: '0123456789abcdef', chars: 10, total_ms: 100, result: 'ok', attempt: 1 });
    await T.track('translate_req', { kind: 'page', op_id: '0123456789abcdef', chars: 20, total_ms: 200, result: 'ok', attempt: 1 });
    const q = store[T.KEYS.queue];
    eq(q.length, 2, 'segments must not be collapsed by op_id');
    ok(/^[0-9a-f]{16}$/.test(q[0].event_id), 'event_id 16hex');
    ok(/^[0-9a-f]{16}$/.test(q[1].event_id), 'event_id 16hex');
    ok(q[0].event_id !== q[1].event_id, 'two logical events need distinct ids');
    eq(q[0].props.op_id, q[1].props.op_id, 'the same page op is allowed');
  });

  test('re-enveloping the same queued event keeps its event id (retry/replay)', async () => {
    const { T, store } = loadTel();
    await T.track('translate_req', { kind: 'page', op_id: '0123456789abcdef', chars: 10, total_ms: 100, result: 'ok', attempt: 1 });
    const e = store[T.KEYS.queue][0];
    const id = '11111111-1111-4111-8111-111111111111';
    const a = T._envelope(id, e);
    const b = T._envelope(id, e);
    ok(a.event_id, 'envelope carries event_id');
    eq(a.event_id, b.event_id);
    eq(a.event_id, e.event_id);
  });
});
