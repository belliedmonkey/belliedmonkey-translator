// t1288 — document translation must have an explicit operation lifecycle.
//
// Page translation starts with translate_start; doc translation used to emit
// req/ok with no start, so each event got its own op_id. The contract now
// requires one doc start per page operation, with req/ok sharing that op.
const fs = require('fs');
const path = require('path');
const { describe, test, ok, eq, loadModule } = require('./harness');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

function loadTel() {
  const store = {};
  const cfg = require('../build/telemetry.config.js');
  const window = {
    MT_VERSION: '1.23.4', MT_FLAVOR: 'global',
    MT_TELEMETRY: { url: 'https://intl.test/functions/v1/bt-ingest',
      spec: { common: cfg.COMMON, events: cfg.EVENTS, limits: cfg.LIMITS } },
  };
  const ctx = loadModule(['learn/telemetry.js'], {
    window, URL,
    navigator: { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Safari/605.1.15', platform: 'Mac', language: 'en' },
    crypto: require('crypto').webcrypto,
    chrome: { i18n: { getUILanguage: () => 'en' }, storage: { local: {
      get: (keys, cb) => cb(Object.fromEntries(keys.map((k) => [k, store[k]]))),
      set: (obj, cb) => { Object.assign(store, obj); cb && cb(); },
      remove: (keys, cb) => { for (const k of keys) delete store[k]; cb && cb(); },
    } } },
  });
  return { T: ctx.MTTelemetry, store };
}

describe('t1288 — document operation lifecycle', () => {
  test('doc-view passes an explicit op through translate and terminal events', () => {
    const src = read('src/shared/doc-view.js');
    ok(/deps\.translate\(text,\s*s,\s*ensureDocOp\(opState\)\)/.test(src), 'doc request does not receive explicit op');
    ok(/op_id:\s*opState\.op/.test(src), 'doc ok does not carry explicit op');
    ok(/fail\.op_id\s*=\s*opState\.op/.test(src), 'doc fail does not carry explicit op');
    ok(!/track\(\s*'translate_start'/.test(src), 'doc path must not emit a page start');
  });

  test('doc request carries explicit op into translate_req; one doc op across pages', async () => {
    const { T, store } = loadTel();
    const op = '0123456789abcdef';
    await T.track('translate_req', { kind: 'doc', surface: 'doc', op_id: op, chars: 10, result: 'ok', attempt: 1 });
    await T.track('translate_req', { kind: 'doc', surface: 'doc', op_id: op, chars: 20, result: 'ok', attempt: 1 });
    await T.track('translate_ok', { kind: 'doc', surface: 'doc', op_id: op, provider: 'deepseek' });
    const q = store[T.KEYS.queue];
    eq(q[0].props.op_id, op);
    eq(q[1].props.op_id, op);
    eq(q[2].props.op_id, op);
    ok(q[0].event_id !== q[1].event_id, 'segments must have distinct event_ids');
  });
});
