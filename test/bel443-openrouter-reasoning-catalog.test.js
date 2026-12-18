// test/bel443-openrouter-reasoning-catalog.test.js — BEL-443:
// OpenRouter 推理目录持久化、跨上下文生效（内容脚本/#quick/冷启）、AppVault→ExtVault→MTExt 镜像、
// 大小写与 canonical_slug 归一化、及 mandatory:true 最低档选择。
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { describe, test, ok, eq, deepEq } = require('./harness');
const { loadModule } = require('./harness');
const { makeChrome, makeFetch } = require('./stubs');
const WireFormat = require('../extension/content/wire-format.js');
const ChinaGate = require('../build/china-gate.js');

const ROOT = path.join(__dirname, '..');

function loadRegistry() {
  const window = {};
  loadModule('providers.gen.js', { window });
  return window;
}

function loadAPI(program, chromeOpts = {}) {
  const chrome = makeChrome(chromeOpts);
  const fetch = makeFetch(program);
  const window = loadRegistry();
  const ctx = loadModule(['engine-state.js', 'request-shape.js', 'translation-api.js'],
    { fetch, chrome, AbortController, URLSearchParams, window, WireFormat });
  return { API: ctx.TranslationAPI, RS: ctx.RequestShape, fetch, chrome, ctx };
}

function loadVault(opts) {
  const o = opts || {};
  const sent = [];
  const store = Object.assign({}, o.store || {});
  const listeners = [];
  const dual = (fn) => (arg, cb) => {
    const v = fn(arg);
    if (cb) { cb(v); return undefined; }
    return Promise.resolve(v);
  };
  const ctx = {
    console, setTimeout, clearTimeout,
    MT_PROVIDERS: o.providers || [
      { id: 'google', needsKey: false },
      { id: 'deepseek', needsKey: true, defaultEndpoint: 'https://api.deepseek.com/chat/completions', defaultModel: 'deepseek-chat' },
      { id: 'openrouter', needsKey: true, defaultEndpoint: 'https://openrouter.ai/api/v1/chat/completions', defaultModel: 'google/gemini-3.7-flash' },
      { id: 'custom_chat', needsKey: true, requiresEndpoint: true, defaultModel: '' },
    ],
    WireFormat,
    chrome: {
      storage: {
        local: {
          get: dual((keys) => {
            if (keys == null) return Object.assign({}, store);
            const list = Array.isArray(keys) ? keys : Object.keys(keys);
            const out = {};
            for (const k of list) if (Object.prototype.hasOwnProperty.call(store, k)) out[k] = store[k];
            return out;
          }),
          set: dual((obj) => {
            const ch = {};
            for (const k of Object.keys(obj || {})) { ch[k] = { newValue: obj[k] }; store[k] = obj[k]; }
            for (const fn of listeners) fn(ch);
            return undefined;
          }),
        },
        onChanged: { addListener: (fn) => listeners.push(fn) },
      },
    },
    webkit: { messageHandlers: { mtVault: { postMessage: (m) => sent.push(m) } } },
    document: { hidden: false, addEventListener() {} },
  };
  ctx.window = ctx;
  vm.createContext(ctx);
  const files = o.withRequestShape === false
    ? ['extension/content/engine-state.js', 'extension/learn/notes.js', 'app/vault-mirror.js']
    : ['extension/content/engine-state.js', 'extension/learn/notes.js', 'extension/content/request-shape.js', 'app/vault-mirror.js'];
  for (const rel of files) {
    vm.runInContext(fs.readFileSync(path.join(ROOT, rel), 'utf8'), ctx, { filename: rel });
  }
  return { ctx, sent, store, V: ctx.AppVault, RS: ctx.RequestShape };
}

const okJson = (json) => ({ status: 200, json });
const bodyOf = (call) => JSON.parse(call.opts.body);
const HI = 'hello there, please translate this paragraph cleanly';

const SAMPLE_CATALOG = {
  data: [
    {
      id: 'deepseek/deepseek-v4.1-flash-1214',
      canonical_slug: 'deepseek/deepseek-v4.1-flash-20261214',
      reasoning: { mandatory: false, default_enabled: true, supported_efforts: ['max', 'high', 'low', 'none'] },
    },
    {
      id: 'acme/brand-new-2027-opt',
      canonical_slug: 'acme/brand-new-2027-opt-20270101',
      reasoning: { mandatory: false, default_enabled: true },
    },
    {
      id: 'acme/brand-new-2027-min',
      reasoning: { mandatory: true, default_enabled: true, supported_efforts: ['high', 'medium', 'low', 'minimal'] },
    },
    {
      id: 'acme/brand-new-2027-med',
      reasoning: { mandatory: true, supported_efforts: ['xhigh', 'high', 'medium'] },
    },
    {
      id: 'minimax/minimax-m3.1-flash',
      canonical_slug: 'minimax/minimax-m3.1-flash-20261019',
      reasoning: { mandatory: true, supported_efforts: ['max', 'xhigh', 'high', 'medium', 'low'] },
    },
    {
      id: 'acme/plain-chat',
    },
  ],
};

describe('BEL-443 — OpenRouter 推理目录持久化、跨上下文生效与 MTTranslateExt 镜像', () => {
  test('★ prefetchOpenRouterCatalog 持久化精简目录，冷启动独立上下文（内容脚本/#quick/App）零额外请求即可命中', async () => {
    const sharedStore = {};
    // 上下文 A（设置页）：拉取一次目录
    const a = loadAPI([okJson(SAMPLE_CATALOG)], { store: sharedStore });
    await a.RS.prefetchOpenRouterCatalog(a.fetch);
    eq(a.fetch.calls.length, 1, '设置页拉取一次 /api/v1/models');
    const persisted = sharedStore[a.RS.OPENROUTER_CATALOG_STORAGE_KEY];
    ok(persisted && typeof persisted === 'object' && persisted.map, '应写入精简持久化目录');
    eq(persisted.map['acme/brand-new-2027-opt'], 'off');
    eq(persisted.map['acme/brand-new-2027-min'], 'minimal');
    eq(persisted.map['acme/brand-new-2027-med'], 'medium');
    eq(persisted.map['acme/brand-new-2027-opt-20270101'], 'off', '应同步索引 canonical_slug');
    ok(!('acme/plain-chat' in persisted.map), '非推理模型不进持久化映射');

    // 上下文 B（全新内容脚本 / #quick / App 冷启）：只共享 storage，不调用 prefetch
    const b = loadAPI([
      okJson({ choices: [{ message: { content: '你好 1' } }] }),
      okJson({ choices: [{ message: { content: '你好 2' } }] }),
      okJson({ choices: [{ message: { content: '你好 3' } }] }),
      okJson({ choices: [{ message: { content: '你好 4' } }] }),
    ], { store: Object.assign({}, sharedStore) });

    await b.API.translate(HI + ' 1', 'zh-CN', 'openrouter', 'K', '', 'acme/brand-new-2027-opt');
    await b.API.translate(HI + ' 2', 'zh-CN', 'openrouter', 'K', '', 'acme/brand-new-2027-min');
    await b.API.translate(HI + ' 3', 'zh-CN', 'openrouter', 'K', '', 'acme/brand-new-2027-med');
    await b.API.translate(HI + ' 4', 'zh-CN', 'openrouter', 'K', '', 'acme/plain-chat');

    eq(b.fetch.calls.length, 4, '热路径零额外 /models 请求');
    deepEq(bodyOf(b.fetch.calls[0]).reasoning, { enabled: false }, '可关新模型应发 enabled:false');
    deepEq(bodyOf(b.fetch.calls[1]).reasoning, { effort: 'minimal' }, '支持 minimal 的强制模型应降到 minimal');
    deepEq(bodyOf(b.fetch.calls[2]).reasoning, { effort: 'medium' }, '最低只到 medium 的强制模型不可发 low');
    ok(!('reasoning' in bodyOf(b.fetch.calls[3])), '非推理模型不发 reasoning');
  });

  test('★ 大小写归一化、canonical_slug 与 :suffix 变体全部命中', async () => {
    const a = loadAPI([
      okJson({ choices: [{ message: { content: '你好 A' } }] }),
      okJson({ choices: [{ message: { content: '你好 B' } }] }),
      okJson({ choices: [{ message: { content: '你好 C' } }] }),
      okJson({ choices: [{ message: { content: '你好 D' } }] }),
    ]);
    a.RS.ingestOpenRouterCatalog(SAMPLE_CATALOG);
    await a.API.translate(HI + ' A', 'zh-CN', 'openrouter', 'K', '', 'DeepSeek/DeepSeek-V4.1-Flash-1214');
    await a.API.translate(HI + ' B', 'zh-CN', 'openrouter', 'K', '', 'deepseek/deepseek-v4.1-flash-20261214');
    await a.API.translate(HI + ' C', 'zh-CN', 'openrouter', 'K', '', 'Acme/Brand-New-2027-Opt:tee');
    await a.API.translate(HI + ' D', 'zh-CN', 'openrouter', 'K', '', 'MiniMax/MiniMax-M3.1-Flash:free');

    deepEq(bodyOf(a.fetch.calls[0]).reasoning, { enabled: false });
    deepEq(bodyOf(a.fetch.calls[1]).reasoning, { enabled: false });
    deepEq(bodyOf(a.fetch.calls[2]).reasoning, { enabled: false });
    deepEq(bodyOf(a.fetch.calls[3]).reasoning, { effort: 'low' });
  });

  test('★ 离线 / 首次未拉目录兜底：覆盖猫子实测三款模型（1214 / 1017 / MiniMax M3.1 Flash），未知模型仍不猜', async () => {
    const { API, RS, fetch } = loadAPI([
      okJson({ choices: [{ message: { content: '你好 1' } }] }),
      okJson({ choices: [{ message: { content: '你好 2' } }] }),
      okJson({ choices: [{ message: { content: '你好 3' } }] }),
      okJson({ choices: [{ message: { content: '你好 4' } }] }),
    ]);
    RS.resetOpenRouterCatalog();
    await API.translate(HI + ' 1', 'zh-CN', 'openrouter', 'K', '', 'deepseek/deepseek-v4.1-flash-1214');
    await API.translate(HI + ' 2', 'zh-CN', 'openrouter', 'K', '', 'deepseek/deepseek-v4.1-flash-1017');
    await API.translate(HI + ' 3', 'zh-CN', 'openrouter', 'K', '', 'minimax/minimax-m3.1-flash');
    await API.translate(HI + ' 4', 'zh-CN', 'openrouter', 'K', '', 'acme/never-seen-model');

    deepEq(bodyOf(fetch.calls[0]).reasoning, { enabled: false });
    deepEq(bodyOf(fetch.calls[1]).reasoning, { enabled: false });
    deepEq(bodyOf(fetch.calls[2]).reasoning, { effort: 'low' });
    ok(!('reasoning' in bodyOf(fetch.calls[3])), '未入库未知模型绝不猜测');
  });

  test('★ 已打开的内容脚本监听 chrome.storage.onChanged，设置页拉回目录后立即生效', async () => {
    const { API, RS, fetch, chrome } = loadAPI([
      okJson({ choices: [{ message: { content: '你好' } }] }),
    ]);
    await RS.ready();
    eq(RS.openRouterReasoningFragment('acme/brand-new-2027-opt'), null, '拉取前未知');
    const catalogVal = { v: 1, ts: Date.now(), map: { 'acme/brand-new-2027-opt': 'off' } };
    await new Promise((r) => chrome.storage.local.set({ [RS.OPENROUTER_CATALOG_STORAGE_KEY]: catalogVal }, r));
    chrome._fireChange({ [RS.OPENROUTER_CATALOG_STORAGE_KEY]: { newValue: catalogVal } });
    await RS.ready();
    await API.translate(HI, 'zh-CN', 'openrouter', 'K', '', 'acme/brand-new-2027-opt');
    deepEq(bodyOf(fetch.calls[0]).reasoning, { enabled: false });
  });

  test('★ prefetchOpenRouterCatalog TTL 去重与并发折叠，避免反复打 /api/v1/models', async () => {
    const { RS, fetch } = loadAPI([okJson(SAMPLE_CATALOG), okJson(SAMPLE_CATALOG)]);
    const [r1, r2] = await Promise.all([
      RS.prefetchOpenRouterCatalog(fetch),
      RS.prefetchOpenRouterCatalog(fetch),
    ]);
    ok(r1 && r2, '两次并发都拿到目录');
    eq(fetch.calls.length, 1, '并发调用折叠为 1 次 GET');
    await RS.prefetchOpenRouterCatalog(fetch);
    eq(fetch.calls.length, 1, 'TTL 内重复调用不重拉');
    await RS.prefetchOpenRouterCatalog(fetch, { force: true });
    eq(fetch.calls.length, 2, 'force:true 允许显式刷新');
  });

  test('★ AppVault 镜像单模型 openRouterReasoningPolicy，不塞整表，目录更新自动重同步，非 OpenRouter 零干扰', async () => {
    const { V, sent, ctx } = loadVault({
      store: {
        provider: 'openrouter',
        apiKey: 'sk-or-test',
        apiModel: 'acme/brand-new-2027-opt',
        reqTranslationReasoning: 'off',
      },
    });
    ok(V.NON_SECRET.includes('openRouterReasoningPolicy'), 'NON_SECRET 应含 openRouterReasoningPolicy');
    ok(V.READ.includes('orReasoningCatalog'), 'READ 应含 orReasoningCatalog');

    V.start();
    await new Promise((r) => setTimeout(r, 10));
    const nBefore = sent.length;
    ok(nBefore >= 1);
    ok(!('openRouterReasoningPolicy' in sent[nBefore - 1].nonSecret), '目录未拉取时未知模型不写策略');

    // 设置页拉完目录落盘后，AppVault 经 onChanged 自动重同步
    await new Promise((r) => ctx.chrome.storage.local.set({
      orReasoningCatalog: { v: 1, ts: Date.now(), map: { 'acme/brand-new-2027-opt': 'off' } },
    }, r));
    await new Promise((r) => setTimeout(r, 10));
    ok(sent.length > nBefore, '目录落盘应触发 AppVault 重同步');
    eq(sent[sent.length - 1].nonSecret.openRouterReasoningPolicy, 'acme/brand-new-2027-opt=off');

    // 切到强制最低为 minimal 的模型
    await new Promise((r) => ctx.chrome.storage.local.set({
      apiModel: 'acme/brand-new-2027-min',
      orReasoningCatalog: {
        v: 1, ts: Date.now(),
        map: { 'acme/brand-new-2027-opt': 'off', 'acme/brand-new-2027-min': 'minimal' },
      },
    }, r));
    await new Promise((r) => setTimeout(r, 10));
    eq(sent[sent.length - 1].nonSecret.openRouterReasoningPolicy, 'acme/brand-new-2027-min=minimal');

    // 非 OpenRouter 引擎不带 openRouterReasoningPolicy，且目录更新不引发重复 Keychain 写
    const ds = loadVault({
      withRequestShape: false,
      store: { provider: 'deepseek', apiKey: 'sk-ds' },
    });
    ds.V.start();
    await new Promise((r) => setTimeout(r, 10));
    const dsCount = ds.sent.length;
    ok(!('openRouterReasoningPolicy' in ds.sent[dsCount - 1].nonSecret));
    await new Promise((r) => ds.ctx.chrome.storage.local.set({
      orReasoningCatalog: { v: 1, ts: Date.now(), map: { 'acme/brand-new-2027-opt': 'off' } },
    }, r));
    await new Promise((r) => setTimeout(r, 10));
    eq(ds.sent.length, dsCount, '非 OpenRouter 引擎不应因目录更新重复写 Keychain');
  });

  test('★ ExtVault.swift 与系统划词上下文（__mtSeed）读取 openRouterReasoningPolicy 并按模型守卫', async () => {
    const swift = fs.readFileSync(path.join(ROOT, 'app', 'native', 'translate-ext', 'ExtVault.swift'), 'utf8');
    ok(swift.includes('"openRouterReasoningPolicy"'), 'ExtVault.swift 必须读取 openRouterReasoningPolicy 进 seed');

    // 模拟 MTTranslateExt 短命上下文：仅 __mtSeed 有镜像单条策略，无 orReasoningCatalog、无 prefetch
    const a = loadAPI([okJson({ choices: [{ message: { content: '你好' } }] })], {
      store: {
        provider: 'openrouter',
        apiKey: 'sk-or',
        apiModel: 'acme/brand-new-2027-opt',
        reqTranslationReasoning: 'off',
        openRouterReasoningPolicy: 'acme/brand-new-2027-opt=off',
      },
    });
    await a.API.translate(HI, 'zh-CN', 'openrouter', 'sk-or', '', 'acme/brand-new-2027-opt');
    deepEq(bodyOf(a.fetch.calls[0]).reasoning, { enabled: false }, 'MTExt 应发出 enabled:false');

    // 开关打开时，即使镜像了策略也不应关掉推理
    const b = loadAPI([okJson({ choices: [{ message: { content: '你好' } }] })], {
      store: {
        provider: 'openrouter',
        apiKey: 'sk-or',
        apiModel: 'acme/brand-new-2027-opt',
        reqTranslationReasoning: 'on',
        openRouterReasoningPolicy: 'acme/brand-new-2027-opt=off',
      },
    });
    await b.API.translate(HI, 'zh-CN', 'openrouter', 'sk-or', '', 'acme/brand-new-2027-opt');
    ok(!('reasoning' in bodyOf(b.fetch.calls[0])), '开关打开时不得应用镜像关闭策略');

    // 模型名不匹配时不误用镜像策略
    const c = loadAPI([okJson({ choices: [{ message: { content: '你好' } }] })], {
      store: {
        provider: 'openrouter',
        apiKey: 'sk-or',
        apiModel: 'acme/other-model',
        reqTranslationReasoning: 'off',
        openRouterReasoningPolicy: 'acme/brand-new-2027-opt=off',
      },
    });
    await c.API.translate(HI, 'zh-CN', 'openrouter', 'sk-or', '', 'acme/other-model');
    ok(!('reasoning' in bodyOf(c.fetch.calls[0])), '镜像策略携带模型前缀守卫，不可误用于其他模型');
  });

  test('★ 共享 AdvancedParams 在 OpenRouter 激活时自动预拉目录（无需先展开折叠栏），且两文件过中国合规门', () => {
    const adv = fs.readFileSync(path.join(ROOT, 'src', 'shared', 'settings', 'AdvancedParams.jsx'), 'utf8');
    ok(/isOpenRouterRequest/.test(adv) && /prefetchOpenRouterCatalog/.test(adv),
      'AdvancedParams 应在 OpenRouter 引擎激活时自动触发目录预拉取，而非仅在点击展开高级参数时');

    const hits = ChinaGate.scan([
      { name: 'extension/content/request-shape.js', text: fs.readFileSync(path.join(ROOT, 'extension', 'content', 'request-shape.js'), 'utf8') },
      { name: 'app/vault-mirror.js', text: fs.readFileSync(path.join(ROOT, 'app', 'vault-mirror.js'), 'utf8') },
    ]);
    deepEq(hits, [], '修改后的 request-shape.js 与 vault-mirror.js 必须零中国合规门命中');
  });
});
