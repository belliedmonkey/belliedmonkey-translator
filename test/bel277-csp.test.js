// test/bel277-csp.test.js — BEL-277 的 CSP fixture：`connect-src 'none'` 下
// 遥测仍然报得出去、菜单仍然开得出。
//
// 这是 vm 里的 fixture 而不是真浏览器（真站点 E2E 的步骤见 RESULT.md）：
//   · fetch 被模拟成浏览器在 connect-src 'none' 下的行为（同步抛 TypeError）；
//   · 内容脚本的判定按 location.protocol=https: 进入 SW 路径；
//   · SW sendMessage 成功 ⇒ 事件送达，direct fetch 0 次。
//   · 菜单：静态宿主是扩展注入的 DOM，不受页面 connect-src 影响；这里用同一
//     份 esbuild 产物画一次，再验证静态宿主缺失时的 DOM 回退。
const { loadModule, loadSrc, describe, test, ok, eq, tick } = require('./harness');
const cfg = require('../build/telemetry.config.js');
const fs = require('fs');
const path = require('path');

const INGEST = 'https://ingest.test/functions/v1/bt-ingest';

function cspSandbox(opts = {}) {
  const store = opts.store || {};
  const sent = [];
  const warnings = [];
  let direct = 0;
  const sandbox = {
    window: {
      MT_VERSION: '9.9.9', MT_FLAVOR: 'global',
      MT_TELEMETRY: { url: INGEST, spec: { common: cfg.COMMON, events: cfg.EVENTS, limits: cfg.LIMITS } },
      MT_PROVIDERS: [{ id: 'grant', defaultEndpoint: 'https://relay.test' }],
    },
    location: { protocol: 'https:' },
    navigator: { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36', platform: 'Mac', language: 'en' },
    crypto: require('crypto').webcrypto,
    console: Object.assign({}, console, { warn: (...a) => warnings.push(a) }),
    fetch: () => {
      direct += 1;
      // Chrome/WebKit 在 connect-src 'none' 下的形状：fetch 直接 reject。
      throw new TypeError("Refused to connect to '" + INGEST + "' because it violates the Content Security Policy directive: \"connect-src 'none'\".");
    },
    chrome: {
      i18n: { getUILanguage: () => 'en' },
      storage: { local: {
        get: (keys, cb) => cb(Object.fromEntries(keys.map((k) => [k, store[k]]))),
        set: (obj, cb) => { Object.assign(store, obj); cb && cb(); },
        remove: (keys, cb) => { for (const k of keys) delete store[k]; cb && cb(); },
      } },
      runtime: {
        lastError: null,
        sendMessage: (msg, cb) => {
          // BEL-304：每页一次的 telemetryPing 不是批次，不记进 sent。
          if (msg.action !== 'telemetryPing') sent.push(msg);
          if (opts.sendMessage) return opts.sendMessage(msg, cb);
          cb && cb({ ok: true });
        },
      },
    },
  };
  const ctx = loadModule(['learn/telemetry.js'], sandbox);
  return { T: ctx.MTTelemetry, store, sent, warnings, directCount: () => direct };
}

function makeDom() {
  const byId = {};
  function el(tag) {
    const node = {
      tagName: String(tag).toUpperCase(), id: '', children: [], style: {}, _attrs: {}, _listeners: {}, textContent: '',
      setAttribute(n, v) { node._attrs[n] = String(v); if (n === 'id') { node.id = String(v); byId[node.id] = node; } },
      appendChild(c) { node.children.push(c); return c; },
      remove() { if (node.id) delete byId[node.id]; },
      addEventListener(t, fn) { (node._listeners[t] = node._listeners[t] || []).push(fn); },
      removeEventListener() {},
      contains(t) { return t === node || node.children.some((c) => c.contains && c.contains(t)); },
      getBoundingClientRect() { return { top: 120, right: 120, bottom: 160, left: 80, width: 40, height: 40 }; },
    };
    let id = '';
    Object.defineProperty(node, 'id', {
      get() { return id; },
      set(v) { id = String(v); if (id) byId[id] = node; },
    });
    return node;
  }
  const body = el('body');
  return {
    document: {
      body, createElement: (t) => el(t), getElementById: (id) => byId[id] || null,
      addEventListener() {}, removeEventListener() {},
    },
    byId,
  };
}

const ROWS = [
  { kind: 'row', label: '字幕关', checked: true, onClick() {} },
  { kind: 'sep' },
  { kind: 'head', label: '字幕显示类型' },
  { kind: 'row', label: '双语字幕', onClick() {} },
];

describe('BEL-277 CSP fixture — connect-src none', () => {
  test('内容脚本在 connect-src none 下仍经 SW 上报，直接 fetch 0 次', async () => {
    const { T, store, sent, directCount } = cspSandbox();
    eq(await T.track('heartbeat'), true);
    eq(await T.flush(), true, 'CSP 下 flush 失败 —— 队列会一直涨');
    eq(directCount(), 0, 'CSP 下仍然尝试了 direct fetch');
    eq(sent.length, 1);
    eq(sent[0].action, 'telemetrySend');
    eq(JSON.parse(sent[0].init.body)[0].name, 'heartbeat');
    eq(store[T.KEYS.queue].length, 0);
  });

  test('同一 fixture 下静态菜单宿主照常开/关（菜单是扩展 DOM，不受页面 connect-src 管）', () => {
    const { document } = makeDom();
    const ctx = loadSrc('src/content/sub-menu.jsx', 'MTSubMenuBundle', {
      document, window: { innerWidth: 1200, innerHeight: 800, MT_PALETTE: {} },
    });
    const host = ctx.MTSubMenuBundle;
    const btn = document.createElement('button'); btn.id = 'b';
    host.open({ id: 'm', btn, rows: ROWS, closeMenu: () => host.close() });
    ok(document.getElementById('m'), 'CSP fixture 下菜单没开出来');
    eq(document.getElementById('m').children.length, 4);
    host.close();
    eq(document.getElementById('m'), null);
  });

  test('同一 fixture 下静态宿主缺失 ⇒ DOM 回退菜单仍然开', () => {
    const { document } = makeDom();
    const ctx = loadModule('content/subtitle-adapter.js', {
      document, window: { innerWidth: 1200, innerHeight: 800, MT_PALETTE: {} },
      TranslationCore: { createPager: () => ({ setWindow() {}, reset() {}, appendItems() {}, pump() {} }), WINDOW: {} },
    });
    const btn = document.createElement('button'); btn.id = 'b';
    eq(ctx.SubtitleAdapter._openMenu({ id: 'm', btn, rows: ROWS, closeMenu() {} }), 'fallback');
    ok(document.getElementById('m'), 'CSP fixture 下回退菜单没开出来');
  });

  // 票面成功标准的三个事件形状。上面的 fixture 只发了 heartbeat —— 那只能证明
  // 「通道通」，证明不了用户真的产生的那三条事件带着对的属性。这里在同一份
  // connect-src 'none' 沙箱里发 subtitle_on / translate_ok / grant_debited。
  test('CSP 严格页：subtitle_on(site:youtube) / translate_ok / grant_debited 都经 SW 发出', async () => {
    const { T, store, sent, directCount } = cspSandbox();
    eq(await T.track('subtitle_on', { site: 'youtube' }), true);
    eq(await T.track('translate_ok', { provider: 'deepseek', kind: 'subtitle', ms: 123, surface: 'web_caption' }), true);
    eq(await T.track('grant_debited', { surface: 'web_caption', kind: 'chat' }), true);
    eq(await T.flush(), true);
    eq(directCount(), 0, 'CSP 严格页上仍然尝试了 direct fetch');
    const rows = sent.filter((m) => m && m.action === 'telemetrySend')
      .flatMap((m) => JSON.parse(m.init.body));
    const on = rows.find((e) => e.name === 'subtitle_on');
    const okEv = rows.find((e) => e.name === 'translate_ok');
    const debit = rows.find((e) => e.name === 'grant_debited');
    ok(on, 'subtitle_on 没发出');
    ok(okEv, 'translate_ok 没发出');
    ok(debit, 'grant_debited 没发出');
    eq(on.props.site, 'youtube', 'YouTube 用例必须带 site:youtube');
    eq(okEv.props.surface, 'web_caption');
    eq(okEv.props.kind, 'subtitle');
    eq(debit.props.surface, 'web_caption');
    eq(on.v, '9.9.9');
    eq(on.host, 'chrome');
    eq(store[T.KEYS.queue].length, 0);
  });

  // grant_debited 本身是 relay 在服务端记的，客户端能钉的是它随请求带去的
  // 归因头（v / host / surface）。web_caption 这一面必须逐字带上，否则服务端
  // 落下来的正是票面里那 106 条 `grant_debited no_install_id / surface 缺失`。
  test('CSP 严格页：web_caption 的 relay 归因头 v/host/surface 齐全', async () => {
    const { T, directCount } = cspSandbox();
    const h = await T.relayHeaders('https://relay.test/bt-relay', 'web_caption');
    eq(h['x-mt-surface'], 'web_caption');
    eq(h['x-mt-v'], '9.9.9');
    eq(h['x-mt-host'], 'chrome');
    ok(/^[0-9a-f-]{36}$/.test(h['x-mt-install-id']), '归因头缺 install_id');
    eq(directCount(), 0);
  });

  // 失败可见 + 下次唤醒重发：SW 发不出去、CSP 又挡住直连时，事件既不能丢，
  // 也不能只剩一个「表里 0 行」。本机两条计数分开记；换一页（下一次唤醒）后
  // SW 恢复，队列里的旧事件仍能被送出去。
  test('SW 失败 + CSP 挡直连：计数可见、队列保留，下次唤醒重发', async () => {
    const store = {};
    const first = cspSandbox({
      store,
      sendMessage: (msg, cb) => {
        if (msg.action === 'telemetryPing') return cb && cb({ ok: true });
        cb && cb({ ok: false, error: 'no_receiver' });
      },
    });
    eq(await first.T.track('heartbeat'), true);
    eq(await first.T.flush(), false);
    await tick(0);
    eq(store[T_KEYS(first.T, 'queue')].length, 1, '两路都失败后队列丢了');
    eq(store[T_KEYS(first.T, 'swFail')], 1, 'SW 失败没有落 mtTelemetrySwFail');
    eq(store[T_KEYS(first.T, 'directFail')], 1, 'CSP 直连失败没有落 mtTelemetryDirectFail');
    ok(first.warnings.some((w) => w[0] === '[mt] telemetry sw failed, page downgraded'),
      'SW 降级没有 warn —— 失败静默');

    // 下一次「唤醒」= 新页面上下文，同一份 storage，SW 已恢复。
    store[T_KEYS(first.T, 'last')] = Date.now() - 6000;
    const second = cspSandbox({ store });
    eq(await second.T.flush(), true, '下次唤醒没有重发队列');
    eq(store[T_KEYS(second.T, 'queue')].length, 0);
    eq(second.directCount(), 0, '下次唤醒仍走了被 CSP 挡住的直连');
  });

  // 回归清单硬门槛：__mtMainLoaded 是 isolated-world 变量，页面主世界读不到；
  // 把它当就绪门槛会假 BLOCKED。门槛改查共享 DOM（#mt-fab / data-mt-injected）
  // 或直接切到内容脚本上下文。
  test('回归门不再用主世界 __mtMainLoaded 作就绪门槛', () => {
    const root = path.join(__dirname, '..');
    const layout = fs.readFileSync(path.join(root, 'test/layout/run-layout.js'), 'utf8');
    const menu = fs.readFileSync(path.join(root, 'scripts/verify-content-menu.js'), 'utf8');
    eq(/window\.__mtMainLoaded\s*===|typeof\s+window\.__mtMainLoaded/.test(layout), false,
      'run-layout 仍用 __mtMainLoaded 当门槛');
    eq(/window\.__mtMainLoaded\s*===|typeof\s+window\.__mtMainLoaded/.test(menu), false,
      'verify-content-menu 仍用 __mtMainLoaded 当门槛');
    ok(/data-mt-injected|#mt-fab/.test(layout), 'run-layout 的就绪门槛没有改查共享 DOM');
    ok(/SubtitleAdapter|#mt-fab/.test(menu), 'verify-content-menu 的就绪门槛没有改查内容脚本上下文 / DOM');
    const spec = fs.readFileSync(path.join(root, 'docs/verification-spec.md'), 'utf8');
    ok(/__mtMainLoaded[\s\S]{0,200}(主世界|main world|page Console)|(主世界|main world|page Console)[\s\S]{0,200}__mtMainLoaded/.test(spec),
      'verification-spec 没写明「主世界读不到 __mtMainLoaded」');
  });
});

// 计数器键名从模块本身取，避免测试再抄一遍字符串。
function T_KEYS(T, name) { return T.KEYS[name]; }
