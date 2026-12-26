// test/telemetry.test.js — 匿名用量事件的客户端（docs/telemetry-design.md §8）。
//
//   ① 事件名 / 属性键不在白名单 ⇒ 不入队（服务端也会拒，但「拒了没人看见」不算守住）
//   ② 属性值含 http / @ / 超过 64 字符 ⇒ 不入队 —— 没人能把 URL、邮箱、原文塞进来
//   ③ 关掉开关 ⇒ track 是空操作，队列与 install id 一并清掉；发出的最后一条是 telemetry_off
//   ④ heartbeat 同一天只入队一次；installed 只在 id 首次生成时
//   ⑤ 没有遥测规格（MT_TELEMETRY = null）⇒ 不外发；auth_fail 留在本机（mt:diag）
//   ⑤d 中国版有境内 URL ⇒ 与国际版同一条 track；auth_fail 发往该主机，flavor=china
const { loadModule, describe, test, ok, eq, deepEq } = require('./harness');
const cfg = require('../build/telemetry.config.js');

function load({ china = false, sends = [], flavor = null, telemetry = undefined, providers = [], crypto = require('crypto').webcrypto, userAgent = 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 Version/26.0 Mobile/15E148 Safari/604.1' } = {}) {
  const store = {};
  const ls = {};                       // WKWebView / 页面里的 localStorage（本机诊断落在它上面）
  const tel = telemetry !== undefined ? telemetry : (china ? null : {
    url: 'https://x.test/functions/v1/bt-ingest',
    spec: { common: cfg.COMMON, events: cfg.EVENTS, limits: cfg.LIMITS },
  });
  const window = {
    MT_VERSION: '9.9.9',
    MT_FLAVOR: flavor || (china ? 'china' : 'global'),
    MT_TELEMETRY: tel,
    MT_PROVIDERS: providers,
  };
  const sandbox = {
    window,
    URL,
    localStorage: {
      getItem: (k) => (Object.prototype.hasOwnProperty.call(ls, k) ? ls[k] : null),
      setItem: (k, v) => { ls[k] = String(v); },
      removeItem: (k) => { delete ls[k]; },
    },
    navigator: { userAgent, platform: 'iPhone', language: 'zh-CN' },
    crypto,
    fetch: async (url, init) => { sends.push({ url, body: JSON.parse(init.body) }); return { ok: true }; },
    chrome: { i18n: { getUILanguage: () => 'zh-CN' }, storage: { local: {
      get: (keys, cb) => cb(Object.fromEntries(keys.map((k) => [k, store[k]]))),
      set: (obj, cb) => { Object.assign(store, obj); cb && cb(); },
      remove: (keys, cb) => { for (const k of keys) delete store[k]; cb && cb(); },
    } } },
  };
  const ctx = loadModule(['learn/telemetry.js'], sandbox);
  return { T: ctx.MTTelemetry, store, sends, ls };
}
const q = (store, T) => store[T.KEYS.queue] || [];

describe('MTTelemetry — relayHeaders 只给自家中继带归因头（BEL-224/267）', () => {
  const RELAY = 'https://backend.example/functions/v1/bt-relay/chat/completions';
  test('/bt-relay/... ⇒ x-mt-install-id，值就是 installId() 的匿名 uuid', async () => {
    const { T } = load();
    const { id } = await T.installId();
    eq((await T.relayHeaders(RELAY))['x-mt-install-id'], id);
    eq((await T.relayHeaders(RELAY))['x-mt-install-id'], id, '同一个 install 的 id 稳定');
  });

  test('URL 以 /bt-relay 结尾、大小写不同也命中', async () => {
    const { T } = load();
    const { id } = await T.installId();
    eq((await T.relayHeaders('https://backend.example/functions/v1/bt-relay'))['x-mt-install-id'], id);
    eq((await T.relayHeaders('https://backend.example/functions/v1/BT-RELAY/audio/speech'))['x-mt-install-id'], id);
  });

  test('vendor URL ⇒ {} —— 一个字节都不加', async () => {
    const { T } = load();
    await T.installId();
    deepEq(await T.relayHeaders('https://api.openai.com/v1/chat/completions'), {});
    deepEq(await T.relayHeaders('https://api.deepseek.com/v1/chat/completions'), {});
    deepEq(await T.relayHeaders('https://vendor.example/bt-relay-ish/chat'), {});
    deepEq(await T.relayHeaders(''), {});
  });

  test('enabled()=false ⇒ {}（遥测关掉不发；relay 记 skip 日志）', async () => {
    const { T } = load();
    await T.installId();
    await T.setEnabled(false);
    deepEq(await T.relayHeaders(RELAY), {});
  });

  test('拿不到 id / installId 失败 ⇒ {}，绝不抛（归因不能挡住翻译）', async () => {
    // randomUUID 返回空串：id 存在但为空 ⇒ 不发。
    const noId = load({ crypto: { randomUUID: () => '' } });
    deepEq(await noId.T.relayHeaders(RELAY), {});
    // 没有可用 crypto：installId 直接失败 ⇒ 仍返回 {}，且不成为未处理的 rejection。
    const broken = load({ crypto: {} });
    deepEq(await broken.T.relayHeaders(RELAY), {});
  });

  // BEL-267：relay 的 attributionOf() 从同一组头里读 v/host/flavor/device/ui，
  // emitGrantEvent() 缺 v 会落 '0.0.0'、host 非法落空串。客户端把已有 helper 的
  // 值原样带上，键名逐字对齐 relay —— 这里断言的是这六个头的**值**。
  test('中继请求带齐 v/host/flavor/device/ui + install_id，值是 helper 的输出', async () => {
    const { T } = load();
    const { id } = await T.installId();
    const h = await T.relayHeaders(RELAY);
    eq(h['x-mt-install-id'], id);
    eq(h['x-mt-v'], '9.9.9');
    eq(h['x-mt-host'], 'safari');
    eq(h['x-mt-flavor'], 'global');
    eq(h['x-mt-device'], 'iPhone');
    eq(h['x-mt-ui'], 'zh');
    eq(Object.keys(h).sort().join(','), 'x-mt-device,x-mt-flavor,x-mt-host,x-mt-install-id,x-mt-ui,x-mt-v',
      '没传 surface 时不能多出 x-mt-surface，也不能少任何归因头');
  });

  test('surface 只认 relay 的五个枚举值；空/未知/大小写不符 ⇒ 整个键省略', async () => {
    const { T } = load();
    for (const s of ['listen', 'live_caption', 'quick', 'doc', 'web_caption']) {
      eq((await T.relayHeaders(RELAY, s))['x-mt-surface'], s, s);
    }
    for (const s of ['', 'page', 'unknown', 'LISTEN', 'listen ', null, undefined, 0, {}]) {
      const h = await T.relayHeaders(RELAY, s);
      ok(!Object.prototype.hasOwnProperty.call(h, 'x-mt-surface'),
        '非法 surface 不该发：' + String(s));
      // 归因头仍在 —— 省略的只是 surface，不是整组。
      eq(h['x-mt-v'], '9.9.9');
    }
  });

  test('vendor URL 带 surface 也仍是 {} —— 枚举校验不绕过中继边界', async () => {
    const { T } = load();
    await T.installId();
    deepEq(await T.relayHeaders('https://api.openai.com/v1/chat/completions', 'web_caption'), {});
  });

  // BEL-279：CN 中继是 SCF 默认域名 + `/chat/completions`，URL 里没有 `/bt-relay`。
  // 命中按主机判，host 由生成注册表的 grant 条目派生 —— 测试只改注册表，
  // 不把主机写进 telemetry.js。
  const CN_HOST = '1320551096-7zvs1q2ggu.ap-beijing.tencentscf.com';
  const CN_RELAY = 'https://' + CN_HOST;
  const CN_PROVIDERS = [{ id: 'grant', grantOnly: true, defaultEndpoint: CN_RELAY + '/chat/completions' }];

  test('CN 新主机（/chat/completions）⇒ 命中 relayHeaders，带齐 x-mt-*', async () => {
    const { T } = load({ providers: CN_PROVIDERS });
    const { id } = await T.installId();
    const h = await T.relayHeaders(CN_RELAY + '/chat/completions', 'web_caption');
    eq(h['x-mt-install-id'], id);
    eq(h['x-mt-v'], '9.9.9');
    eq(h['x-mt-host'], 'safari');
    eq(h['x-mt-flavor'], 'global');
    eq(h['x-mt-surface'], 'web_caption');
    ok(Object.keys(h).length >= 7, 'CN 中继应带齐归因头');
  });

  test('BEL-192：CN 稳定域名（api.belliedmonkey.com/functions/v1/bt-relay/chat/completions）⇒ 命中 relayHeaders，带齐 x-mt-*', async () => {
    const STABLE_EP = 'https://api.belliedmonkey.com/functions/v1/bt-relay/chat/completions';
    const { T } = load({ providers: [{ id: 'grant', grantOnly: true, defaultEndpoint: STABLE_EP }] });
    const { id } = await T.installId();
    const h = await T.relayHeaders(STABLE_EP, 'listen');
    eq(h['x-mt-install-id'], id);
    eq(h['x-mt-v'], '9.9.9');
    eq(h['x-mt-host'], 'safari');
    eq(h['x-mt-surface'], 'listen');
    ok(Object.keys(h).length >= 7, '稳定域名 CN 中继应带齐全部 7 个 x-mt-* 归因头');
  });

  test('vendor 主机（注册表里另有 CN grant）⇒ {} —— 零头', async () => {
    const { T } = load({ providers: CN_PROVIDERS });
    await T.installId();
    deepEq(await T.relayHeaders('https://api.openai.com/v1/chat/completions'), {});
    deepEq(await T.relayHeaders('https://vendor.example/chat/completions'), {});
  });

  // BEL-279 reverse direction: the native bridge is the ONLY App signal. A Chrome
  // extension page has no webkit.messageHandlers and its UA contains "Safari" too —
  // it must stay 'chrome', never be swept into 'app' by the mtQuick widening.
  test('Chrome 扩展（无原生桥）⇒ host() === chrome，不把浏览器误判成 App', () => {
    const CHROME_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) '
      + 'AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
    const { T } = load({ userAgent: CHROME_UA });
    eq(T.host(), 'chrome');
  });
});

describe('MTTelemetry — 白名单在客户端就守住', () => {
  test('① 表外事件名不入队', async () => {
    const { T, store } = load();
    eq(await T.track('page_view'), false); eq(q(store, T).length, 0);
  });
  // BEL-294/BEL-298：未知/非法键只丢该键，事件本身保留。以前这两条断言的是
  // 「整条不要」；现在「丢的是键，不是归因」。
  test('① 表外属性键只剔掉那个键，事件仍入队', async () => {
    const { T, store } = load();
    eq(await T.track('translate_ok', { provider: 'deepseek', kind: 'page', ms: 12, url: 'x' }), true);
    eq(q(store, T).length, 1);
    ok(!('url' in q(store, T)[0].props), '表外键不能进事件');
    eq(q(store, T)[0].props.provider, 'deepseek');
  });
  test('② 值里有 http / @ / 超长 ⇒ 只丢那个值，事件仍在', async () => {
    const { T, store } = load();
    eq(await T.track('engine_set', { provider: 'me@x.com' }), true);
    eq(await T.track('translate_fail', { provider: 'a', code: 'http', status: 401, route: 'direct', ms: 1, }), true);
    eq(q(store, T).length, 2);
    ok(!('provider' in q(store, T)[0].props), '含 @ 的 provider 必须被剔掉');
    const a = T._shape('translate_ok', { provider: 'x'.repeat(65), kind: 'page', ms: 1 });
    ok(a && !('provider' in a.props) && a.props.kind === 'page', '超长 provider 只丢键，kind/ms 保留');
    const b = T._shape('translate_ok', { provider: 'https', kind: 'page', ms: 1 });
    ok(b && !('provider' in b.props) && b.props.kind === 'page');
  });
  test('合法事件入队，信封里只有白名单字段，ts 取整到分钟', async () => {
    const { T, store } = load();
    eq(await T.track('translate_ok', { provider: 'deepseek', kind: 'page', ms: 1234 }, Date.UTC(2026, 8, 5, 12, 34, 56)), true);
    const e = q(store, T)[0];
    eq(e.ts, '2026-09-05T12:34:00Z');
    const env = T._envelope('11111111-2222-4333-8444-555555555555', e);
    eq(Object.keys(env).sort().join(','), 'device,flavor,host,install_id,name,props,ts,ui,v');
    eq(env.host, 'safari'); eq(env.device, 'iPhone'); eq(env.ui, 'zh'); eq(env.v, '9.9.9'); eq(env.flavor, 'global');
  });
});

test('BEL-223 新属性全部过真 shape：live_gate / auth_ok / grant_claim_fail / translate_ok', async () => {
  const { T, store } = load();
  eq(await T.track('live_gate', {
    surface: 'listen', ok: 'true', result: 'ok', os_version: 'ios_26_0_1',
    os_meets_min: 'true', probe_locale: 'zh-cn', reason_copy_class: 'other',
    window: 'main', launch_id: '0123456789abcdef0123456789abcdef',
    first_refresh: 'true', reused_prior_state: 'false',
  }), true);
  eq(await T.track('auth_ok', {
    surface: 'login', provider: 'google', method: 'signin',
    launch_id: '0123456789abcdef0123456789abcdef',
  }), true);
  eq(await T.track('grant_claim_fail', {
    surface: 'listen', code: 'revoked', reason: 'revoked', copy_class: 'revoked', path: 'manual',
  }), true);
  eq(await T.track('translate_ok', { provider: 'deepseek', kind: 'subtitle', surface: 'live_caption' }), true);
  const names = q(store, T).map((e) => e.name);
  eq(names.join(','), 'live_gate,auth_ok,grant_claim_fail,translate_ok');
});

describe('MTTelemetry — 开关与心跳', () => {
  test('③ 关掉：发唯一一条 telemetry_off，清 id / 队列，之后 track 空操作', async () => {
    const { T, store, sends } = load();
    await T.track('heartbeat');
    const { id } = await T.installId();
    ok(id && store[T.KEYS.id] === id);
    eq(await T.setEnabled(false), false);
    eq(sends.length, 1); eq(sends[0].body.length, 1); eq(sends[0].body[0].name, 'telemetry_off'); eq(sends[0].body[0].install_id, id);
    eq(store[T.KEYS.id], undefined); eq(store[T.KEYS.queue], undefined);
    eq(await T.track('heartbeat'), false); eq(await T.enabled(), false);
    // 重新打开：新 id，与旧 id 无关
    await T.setEnabled(true);
    const again = await T.installId(); ok(again.id !== id && again.fresh);
  });
  test('④ heartbeat 一天一次；installed 只在首次生成 id 时', async () => {
    const { T, store } = load();
    await T.init(); await T.init(); await T.init();
    const names = q(store, T).map((e) => e.name);
    eq(names.join(','), 'installed,heartbeat');
  });
  // #387（2026-09-22）：App 面 259 台装机里 257 台 installed 重复，256 台重复在**同一分钟、同一批**。
  // 根因是同一页面里两个模块各调一次 init（App 包里 app.js 与 review.js），两次并发都读到「没有 id」。
  // 上一条测试是**顺序**调三次，所以永远是绿的 —— 线上的 bug 恰恰是并发。
  test('④b 同一页面并发 init：installed / heartbeat 各只一条，且只生成一个 id', async () => {
    const { T, store } = load();
    await Promise.all([T.init(), T.init(), T.init()]);
    const names = q(store, T).map((e) => e.name);
    eq(names.join(','), 'installed,heartbeat', '并发 init 记了多条：' + names.join(','));
    const a = await T.installId(), b = await T.installId();
    eq(a.id, b.id); eq(a.fresh, false);
  });
  test('④c 并发 once：同一个事件只进队一次', async () => {
    const { T, store } = load();
    await Promise.all([T.once('sync_on'), T.once('sync_on'), T.once('sync_on')]);
    eq(q(store, T).filter((e) => e.name === 'sync_on').length, 1);
  });
  // #387 后半（2026-09-22 发 1.15.0 前模拟器回读）：init 单飞之后 installed 在队列里只有一条了，
  // 表里却仍**成对**出现 —— 整批在 20–50ms 内被 POST 两次。app.js 与 review.js 各调一次
  // init({flushNow})，两个 flush 并发，都在对方清队列之前读到同一批；tm:last 那把 5 秒软锁
  // 挡的是两个页面，挡不住同一页面里的两次调用。
  test('④d 同一页面并发 flush：同一批只发一次', async () => {
    const { T, sends } = load();
    await T.init();
    await Promise.all([T.init({ flushNow: true }), T.init({ flushNow: true }), T.flush()]);
    await new Promise((r) => setTimeout(r, 10));
    const names = sends.flatMap((s) => s.body.map((e) => e.name));
    eq(names.filter((n) => n === 'installed').length, 1, '并发 flush 把同一批发了多遍：' + names.join(','));
    eq(sends.length, 1);
  });
  test('flush：先清队列再发，一批 ≤ 50，信封带同一个 install_id', async () => {
    const { T, store, sends } = load();
    for (let i = 0; i < 12; i += 1) await T.track('heartbeat');   // 第 10 条触发 flush
    await new Promise((r) => setTimeout(r, 10));
    ok(sends.length >= 1);
    const ids = new Set(sends.flatMap((s) => s.body.map((e) => e.install_id)));
    eq(ids.size, 1);
    ok(sends.every((s) => s.body.length <= 50));
  });
  test('自动化浏览器（navigator.webdriver）⇒ 空操作 —— 门禁不许往表里写', async () => {
    const { T, sends } = load();
    // 注入 webdriver 标记后再 init：与真实门禁（headless Chrome）同一形状
    const ctx = loadModule(['learn/telemetry.js'], { window: { MT_TELEMETRY: { url: 'https://x.test/i', spec: { events: cfg.EVENTS } } },
      navigator: { userAgent: 'x', webdriver: true }, crypto: require('crypto').webcrypto, fetch: async () => { sends.push(1); return { ok: true }; },
      chrome: { storage: { local: { get: (k, cb) => cb({}), set: (o, cb) => cb && cb(), remove: (k, cb) => cb && cb() } }, i18n: { getUILanguage: () => 'en' } } });
    eq(await ctx.MTTelemetry.enabled(), false);
    eq(await ctx.MTTelemetry.track('heartbeat'), false);
    await ctx.MTTelemetry.init({ flushNow: true });
    eq(sends.length, 0); ok(T);
  });
  test('⑤ 没有遥测规格：一律不发；只有 auth_fail 留在本机', async () => {
    const { T, store, sends, ls } = load({ china: true });
    eq(await T.enabled(), false);
    eq(await T.track('heartbeat'), false);
    await T.init({ flushNow: true });
    eq(await T.flush(), false);
    eq(sends.length, 0); eq(Object.keys(store).length, 0);

    // 唯一留在本机的东西：登录失败。境内后端只有中国版会碰到，而那条路原本不留任何痕迹。
    eq(await T.track('auth_fail', { provider: 'apple', stage: 'id_token', code: 'offline', http: 0, attempt: '1' }), false);
    const d = JSON.parse(ls[T.DIAG_KEY] || '[]');
    eq(d.length, 1); eq(d[0].name, 'auth_fail'); eq(d[0].props.stage, 'id_token');
    eq(sends.length, 0);                                  // 没有 URL，不外发

    const before = ls[T.DIAG_KEY];
    eq(await T.track('heartbeat'), false);
    eq(ls[T.DIAG_KEY], before);                           // 其余事件不写 —— 留了只是噪声
  });
  test('⑤b 用户**自己**关掉遥测 ⇒ 本机也不写（不拿本机副本绕过他的选择）', async () => {
    const { T, ls } = load();
    await T.setEnabled(false);
    eq(await T.track('auth_fail', { provider: 'apple', stage: 'native', code: 'apple_failed', http: 0, attempt: '1' }), false);
    eq(ls[T.DIAG_KEY], undefined);
  });
  test('⑤d 中国版：同一条 track，auth_fail 发往境内 ingest，信封 flavor=china', async () => {
    const url = 'https://api.belliedmonkey.com/functions/v1/bt-ingest';
    const { T, sends, ls } = load({
      flavor: 'china',
      telemetry: {
        url,
        spec: { common: cfg.COMMON, events: cfg.EVENTS, limits: cfg.LIMITS },
        allowAutomation: true,
      },
    });
    const props = { provider: 'apple', stage: 'id_token', code: 'offline', http: 0, attempt: '1' };
    eq(await T.track('auth_fail', props), true);
    eq(ls[T.DIAG_KEY], undefined);
    // BEL-294/BEL-298：text 是表外键 ⇒ 只丢这个键，translate_ok 仍然外发。
    eq(await T.track('translate_ok', { provider: 'deepseek', kind: 'page', ms: 3, text: 'secret' }), true);
    await T.flush();
    await new Promise((r) => setTimeout(r, 20));
    ok(sends.length >= 1, '没有打到境内 ingest');
    const u = new URL(sends[0].url);
    eq(u.hostname, 'api.belliedmonkey.com');
    ok(/bt-ingest/.test(u.pathname), u.pathname);
    ok(!/supabase\.co/i.test(sends[0].url));
    const row = sends[0].body.find((e) => e.name === 'auth_fail');
    ok(row, 'auth_fail 没有外发');
    eq(row.flavor, 'china');
    ok(!row.props || !row.props.text, '外发带了内容键');
    ok(!/https?:\/\/|@/.test(JSON.stringify(row.props || {})), 'auth_fail 属性里出现了 URL 或邮箱');
  });
  test('⑤c 本机诊断有上限，且里面没有 URL / 邮箱', async () => {
    const { T, ls } = load({ china: true });
    for (let i = 0; i < T.DIAG_CAP + 5; i++) {
      await T.track('auth_fail', { provider: 'apple', stage: 'id_token', code: 'offline', http: 0, attempt: '1' });
    }
    const d = JSON.parse(ls[T.DIAG_KEY]);
    eq(d.length, T.DIAG_CAP, '上限没生效：' + d.length);
    ok(!/https?:\/\/|@/.test(JSON.stringify(d)), '本机诊断里出现了 URL 或邮箱');
  });
});

// grant_exhausted（telemetry-design §3.4）：09-08 进注册表，到 09-19 全仓库零发送点、线上 0 行。
// 它挂在模块内部 —— credit_exhausted 从网页 / 字幕 / 文档 / App 听译四条路上来，四条路都经过 track()。
describe('MTTelemetry — grant_exhausted 由 translate_fail{credit_exhausted} 带出，每装机一次', () => {
  const drain = () => new Promise((r) => setTimeout(r, 20));
  test('第一次 credit_exhausted ⇒ 多一条 grant_exhausted；第二次不再发', async () => {
    const { T, store } = load();
    const fail = (code) => T.track('translate_fail', { provider: 'grant', code, status: 402, route: 'direct', ms: 1 });
    eq(await fail('credit_exhausted'), true); await drain();
    eq(await fail('credit_exhausted'), true); await drain();
    const names = q(store, T).map((e) => e.name);
    eq(names.filter((n) => n === 'translate_fail').length, 2);
    eq(names.filter((n) => n === 'grant_exhausted').length, 1);
  });
  test('别的失败码不带出 grant_exhausted —— 池子空了（grant_unavailable）不是「你用完了」', async () => {
    const { T, store } = load();
    await T.track('translate_fail', { provider: 'grant', code: 'grant_unavailable', status: 503, route: 'direct', ms: 1 });
    await T.track('translate_fail', { provider: 'openai', code: 'auth', status: 401, route: 'direct', ms: 1 }); await drain();
    eq(q(store, T).filter((e) => e.name === 'grant_exhausted').length, 0);
  });
});

// dwell（telemetry-design §3.9 提案 A，2026-09-24）：引导停留时长的**桶**。
// 两件事在这里守：① 桶边界；② **算不出来时吐空串**，让调用方整个不带这个键 ——
// 带空串进去会被 shape() 判成非法值，把整条 onboarding_done 丢掉（为一个诊断属性
// 丢掉主事件是本末倒置）。
describe('MTTelemetry — dwell 分桶（§3.9）', () => {
  const at = (T, secs) => T.dwell(1_000_000, 1_000_000 + secs * 1000);
  test('边界：<3 → 0-2；<10 → 3-9；<30 → 10-29；其余 30+', () => {
    const { T } = load();
    eq(at(T, 0), '0-2'); eq(at(T, 2.9), '0-2');
    eq(at(T, 3), '3-9'); eq(at(T, 9.9), '3-9');
    eq(at(T, 10), '10-29'); eq(at(T, 29.9), '10-29');
    eq(at(T, 30), '30+'); eq(at(T, 600), '30+');
  });
  test('算不出来就吐空串：没记开始时间 / 时钟倒流', () => {
    const { T } = load();
    eq(T.dwell(0), ''); eq(T.dwell(undefined), ''); eq(T.dwell(NaN), '');
    eq(at(T, -5), '');
  });
  test('吐出来的四个值都进得了白名单；桶外的值（如秒数）只丢 dwell，事件保留', () => {
    const { T } = load();
    for (const d of ['0-2', '3-9', '10-29', '30+']) {
      ok(T._shape('onboarding_done', { surface: 'app', result: 'skipped', step: 'welcome', dwell: d }), d);
    }
    for (const bad of ['7', '']) {
      const e = T._shape('onboarding_done', { surface: 'app', result: 'skipped', step: 'welcome', dwell: bad });
      ok(e && !('dwell' in e.props), '非法 dwell 只丢这个键：' + JSON.stringify(bad));
      eq(e.props.surface, 'app');
    }
    // 不带这个键是合法的 —— app_resume 那条就永远不带。
    ok(T._shape('onboarding_done', { surface: 'app_resume', result: 'shown', step: 'welcome' }));
  });
});

// review_session 的两个新取值（telemetry-design §3.10，2026-09-24）。
// 判据从「刷完」换成「有没有回来」之后，这两个值是**唯一**能回答「他今天来过没有」
// 的东西：opened 不依赖善终，nothing_due 回答「他来了而我们没东西给他」。
describe('MTTelemetry — review_session 的 opened / nothing_due（§3.10）', () => {
  test('四个取值都进得了白名单', () => {
    const { T } = load();
    for (const r of ['opened', 'done', 'left', 'nothing_due']) {
      ok(T._shape('review_session', { graded: 0, result: r, left: 0 }), r);
    }
  });
  test('桶外的取值只丢 result，事件保留 —— 「打开」不能写成别的词', () => {
    const { T } = load();
    for (const bad of ['open', 'visited']) {
      const e = T._shape('review_session', { graded: 0, result: bad, left: 0 });
      ok(e && !('result' in e.props), bad + ' 必须被剔掉');
      eq(e.props.graded, 0); eq(e.props.left, 0);
    }
  });
  test('opened 入队时不带任何多余的键', async () => {
    const { T, store } = load();
    eq(await T.track('review_session', { graded: 0, result: 'opened', left: 0 }), true);
    const e = q(store, T).pop();
    eq(e.name, 'review_session');
    eq(JSON.stringify(Object.keys(e.props).sort()), JSON.stringify(['graded', 'left', 'result']));
  });
});

describe('BEL-458 — track 与 flush 并发读-改-写互斥（不换新 batch_id 重发、不丢事件、不锁网络）', () => {
  function loadAsync({ getDelayMs = 2, setDelayMs = 2, fetchImpl = null } = {}) {
    const store = {};
    const sends = [];
    const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
    const tel = {
      url: 'https://x.test/functions/v1/bt-ingest',
      spec: { common: cfg.COMMON, events: cfg.EVENTS, limits: cfg.LIMITS },
    };
    const sandbox = {
      window: { MT_VERSION: '9.9.9', MT_FLAVOR: 'global', MT_TELEMETRY: tel },
      URL,
      navigator: {
        userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 Version/26.0 Mobile/15E148 Safari/604.1',
        platform: 'iPhone',
        language: 'zh-CN',
      },
      crypto: require('crypto').webcrypto,
      fetch: async (url, init) => {
        if (fetchImpl) return fetchImpl(url, init, sends);
        sends.push({ url, batch: init.headers && init.headers['x-mt-batch'], body: JSON.parse(init.body) });
        return { ok: true, status: 200, json: async () => ({ accepted: JSON.parse(init.body).length, rejected: [] }) };
      },
      chrome: {
        i18n: { getUILanguage: () => 'zh-CN' },
        storage: {
          local: {
            get: (keys, cb) => setTimeout(() => {
              const out = {};
              for (const k of keys) out[k] = clone(store[k]);
              cb(out);
            }, getDelayMs),
            set: (obj, cb) => setTimeout(() => {
              for (const k of Object.keys(obj)) store[k] = clone(obj[k]);
              cb && cb();
            }, setDelayMs),
            remove: (keys, cb) => setTimeout(() => {
              for (const k of keys) delete store[k];
              cb && cb();
            }, setDelayMs),
          },
        },
      },
    };
    const ctx = loadModule(['learn/telemetry.js'], sandbox);
    return { T: ctx.MTTelemetry, store, sends };
  }

  test('① 突发 16 条 track 撞上异步存储 + 慢速 send：零重复上报、不阻塞后续入队', async () => {
    let releaseFirstSend = null;
    let firstSendStarted = false;
    let firstSendDone = false;
    let sendCount = 0;
    const { T, store, sends } = loadAsync({
      getDelayMs: 3,
      setDelayMs: 3,
      fetchImpl: async (url, init, out) => {
        sendCount += 1;
        const body = JSON.parse(init.body);
        if (sendCount === 1) {
          firstSendStarted = true;
          await new Promise((r) => { releaseFirstSend = r; });
          firstSendDone = true;
        }
        out.push({ url, batch: init.headers && init.headers['x-mt-batch'], body });
        return { ok: true, status: 200, json: async () => ({ accepted: body.length, rejected: [] }) };
      },
    });

    const tracks = [];
    for (let i = 1; i <= 16; i += 1) {
      tracks.push(T.track('translate_ok', { provider: 'deepseek', kind: 'page', ms: i }));
    }
    const results = await Promise.all(tracks);
    ok(results.every(Boolean), '所有 16 条合法事件都应成功入队');
    ok(firstSendStarted, '第 10 条达到 FLUSH_AT 后应已发起首批发送');
    eq(firstSendDone, false, '后续 track 不应被锁在网络 send() 之后');

    releaseFirstSend();
    await new Promise((r) => setTimeout(r, 30));

    // 拨老 5 秒软锁再 flush 剩余队列（模拟真实 10s/60s 定时器或下一批触发）
    store[T.KEYS.last] = Date.now() - 6000;
    await T.flush();
    // 再做一次空 flush 确认不会复活旧事件
    store[T.KEYS.last] = Date.now() - 6000;
    await T.flush();

    const deliveredMs = sends.flatMap((s) => s.body.map((e) => e.props.ms));
    const uniqueMs = new Set(deliveredMs);
    eq(deliveredMs.length, 16, '存在重复或丢失事件：总送达 ' + deliveredMs.length + ' 条（去重 ' + uniqueMs.size + '）');
    eq(uniqueMs.size, 16, '16 条事件应全部送达且无缺失');
    eq(q(store, T).length, 0, '全部送达后队列应清空');
  });

  test('② 失败回队与并发 track 交错：零丢失、零重复，失败批次复用同一 x-mt-batch', async () => {
    let failFirst = true;
    let releaseFailSend = null;
    let injectedLate = null;
    let failRequeueSeen = false;
    const store = {};
    const sends = [];
    const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
    const tel = {
      url: 'https://x.test/functions/v1/bt-ingest',
      spec: { common: cfg.COMMON, events: cfg.EVENTS, limits: cfg.LIMITS },
    };
    const sandbox = {
      window: { MT_VERSION: '9.9.9', MT_FLAVOR: 'global', MT_TELEMETRY: tel },
      URL,
      navigator: {
        userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 Version/26.0 Mobile/15E148 Safari/604.1',
        platform: 'iPhone',
        language: 'zh-CN',
      },
      crypto: require('crypto').webcrypto,
      console: Object.assign({}, console, { warn: () => {} }),
      fetch: async (url, init) => {
        const body = JSON.parse(init.body);
        const batch = init.headers && init.headers['x-mt-batch'];
        sends.push({ url, batch, body, ok: !failFirst });
        if (failFirst) {
          failFirst = false;
          await new Promise((r) => { releaseFailSend = r; });
          failRequeueSeen = true;
          return { ok: false, status: 500 };
        }
        return { ok: true, status: 200, json: async () => ({ accepted: body.length, rejected: [] }) };
      },
      chrome: {
        i18n: { getUILanguage: () => 'zh-CN' },
        storage: {
          local: {
            get: (keys, cb) => {
              const isRequeueRead = failRequeueSeen && !injectedLate && keys.includes('tm:queue');
              if (isRequeueRead) {
                // 在 flushOnce 失败回队的 sget 挂起期间，精确注入并发 track
                injectedLate = Promise.all([6, 7].map((i) => ctx.MTTelemetry.track('translate_ok', {
                  provider: 'deepseek', kind: 'page', ms: i,
                })));
              }
              setTimeout(() => {
                const out = {};
                for (const k of keys) out[k] = clone(store[k]);
                cb(out);
              }, isRequeueRead ? 10 : 1);
            },
            set: (obj, cb) => setTimeout(() => {
              for (const k of Object.keys(obj)) store[k] = clone(obj[k]);
              cb && cb();
            }, 2),
            remove: (keys, cb) => setTimeout(() => {
              for (const k of keys) delete store[k];
              cb && cb();
            }, 2),
          },
        },
      },
    };
    const ctx = loadModule(['learn/telemetry.js'], sandbox);
    const T = ctx.MTTelemetry;

    for (let i = 1; i <= 5; i += 1) {
      await T.track('translate_ok', { provider: 'deepseek', kind: 'page', ms: i });
    }
    const f1 = T.flush();
    await new Promise((r) => setTimeout(r, 15));
    releaseFailSend();
    eq(await f1, false);
    ok(injectedLate, '测试钩子应命中失败回队的 sget');
    await injectedLate;

    store[T.KEYS.last] = Date.now() - 6000;
    eq(await T.flush(), true);

    eq(sends.length, 2);
    eq(sends[1].batch, sends[0].batch, '失败回队重发必须复用同一个 batch id');
    const retryMs = sends[1].body.map((e) => e.props.ms);
    deepEq(retryMs, [1, 2, 3, 4, 5, 6, 7], '失败回队与并发新事件必须按序完整保留，不能互相覆盖');
    eq(q(store, T).length, 0);
  });

  test('③ 队列超过单批上限 50 条：flush 只出队已发 50 条，不静默清空剩余事件', async () => {
    const { T, store, sends } = loadAsync({ getDelayMs: 1, setDelayMs: 1 });
    store[T.KEYS.queue] = Array.from({ length: 55 }, (_, i) => ({
      name: 'translate_ok',
      props: { provider: 'deepseek', kind: 'page', ms: i + 1 },
      ts: '2026-12-20T01:00:00Z',
    }));
    eq(await T.flush(), true);
    eq(sends.length, 1);
    eq(sends[0].body.length, 50);
    eq(q(store, T).length, 5, '超过 50 条的剩余 5 条不能被整表清空');

    store[T.KEYS.last] = Date.now() - 6000;
    eq(await T.flush(), true);
    eq(sends.length, 2);
    eq(sends[1].body.length, 5);
    const all = sends.flatMap((s) => s.body.map((e) => e.props.ms));
    eq(all.length, 55);
    eq(new Set(all).size, 55);
    eq(q(store, T).length, 0);
  });

  test('④ 关闭遥测 setEnabled(false) 与并发 track 交错：不复活已清空队列', async () => {
    const { T, store } = loadAsync({ getDelayMs: 3, setDelayMs: 3 });
    await T.installId();
    const t1 = T.track('heartbeat');
    const off = T.setEnabled(false);
    const t2 = T.track('heartbeat');
    await Promise.all([t1, off, t2]);
    eq(store[T.KEYS.on], false);
    eq(store[T.KEYS.queue], undefined, '关闭遥测后并发 track 不能把队列写回');
  });
});
