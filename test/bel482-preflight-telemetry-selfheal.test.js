// test/bel482-preflight-telemetry-selfheal.test.js — BEL-482 回归套件：
//   1. 遥测白名单 + EngineTest.track：5 个预检/截断码进白名单，不再被剥成 NULL 或折进 other；
//   2. 1.23.4 存量升级自愈：ownerFix257 已为 true 时仍幂等清除 BYOK 上的 grant* owner 与跨厂商残留模型；
//   3. n26-session 即时停泵 + EngineTest 具名文案：实时字幕不再静默只出原文；
//   4. engine-fields / engine-fields-view 内联防呆提示：换引擎后残留 bmg_ 或异厂商 owner 当场提示。

const fs = require('fs');
const path = require('path');
const { describe, test, ok, eq, rejects, loadModule, loadSrc } = require('./harness');
const { makeChrome } = require('./stubs');

const ROOT = path.join(__dirname, '..');
const cfg = require(path.join(ROOT, 'build/telemetry.config.js'));
const gen = require(path.join(ROOT, 'supabase/functions/bt-ingest/events.gen.json'));
const WireFormat = require(path.join(ROOT, 'extension/content/wire-format.js'));

const BEL482_CODES = [
  'key_owner_mismatch',
  'grant_token_wrong_engine',
  'grant_token_wrong_endpoint',
  'no_key_for_provider',
  'output_truncated',
];

const t = (k, fb) => fb;

describe('BEL-482 — 遥测白名单与 EngineTest / MTTelemetry 保留真实失败码', () => {
  test('5 个新失败码同时存在于 translate_fail / engine_test 注册表与 events.gen.json', () => {
    for (const c of BEL482_CODES) {
      ok(cfg.EVENTS.translate_fail.code.includes(c), 'translate_fail 缺少 ' + c);
      ok(cfg.EVENTS.engine_test.code.includes(c), 'engine_test 缺少 ' + c);
      ok(gen.events.translate_fail.code.includes(c), 'events.gen.json translate_fail 缺少 ' + c);
      ok(gen.events.engine_test.code.includes(c), 'events.gen.json engine_test 缺少 ' + c);
    }
  });

  test('MTTelemetry.track(translate_fail) 不再剥离 key_owner_mismatch 等预检码', async () => {
    const chrome = makeChrome({});
    const window = {
      MT_FLAVOR: 'china',
      MT_TELEMETRY: { url: 'https://ingest.test/bt-ingest', spec: gen, allowAutomation: true },
    };
    const ctx = loadModule('learn/telemetry.js', { window, chrome, navigator: { userAgent: 'iPhone' } });
    for (const code of BEL482_CODES) {
      await ctx.MTTelemetry.track('translate_fail', {
        provider: 'deepseek', kind: 'subtitle', code, status: 0, route: '',
      });
    }
    const q = chrome._store['tm:queue'] || [];
    eq(q.length, BEL482_CODES.length, '5 条 translate_fail 必须全部入队');
    for (let i = 0; i < BEL482_CODES.length; i++) {
      eq(q[i].props.code, BEL482_CODES[i], 'code 不应被白名单剥离');
      eq('status' in q[i].props, false, 'status=0 应省略');
    }
  });

  test('EngineTest.translation 命中 key_owner_mismatch / grant_token_wrong_engine 时上报真实码且给具名文案', async () => {
    const tracked = [];
    const chrome = makeChrome({ store: { apiKeyOwner: 'grant' } });
    const window = {};
    loadModule('providers.gen.js', { window });
    const ctx = loadModule(['translation-core.js', 'engine-state.js', 'request-shape.js', 'translation-api.js', 'learn/engine-test.js'], {
      window, chrome, WireFormat, AbortController, URLSearchParams,
      fetch: async () => { throw new Error('must not fetch on preflight fail'); },
      MTTelemetry: { track: (name, props) => tracked.push({ name, props }) },
    });

    const e1 = await rejects(() => ctx.EngineTest.translation({
      provider: 'deepseek', apiKey: 'sk-user-deepseek', baseUrl: '', model: '', surface: 'setup_fields',
    }));
    eq(e1.code, 'key_owner_mismatch');
    const r1 = ctx.EngineTest.reason(e1, t);
    ok(r1.includes('归属另一个引擎'), 'reason 应返回本地化中文提示，实际：' + r1);

    const e2 = await rejects(() => ctx.EngineTest.translation({
      provider: 'deepseek', apiKey: 'bmg_test_grant_token', baseUrl: '', model: '', surface: 'setup_fields',
    }));
    eq(e2.code, 'grant_token_wrong_engine');
    const r2 = ctx.EngineTest.reason(e2, t);
    ok(r2.includes('免费额度令牌'), 'reason 应解释免费额度令牌不能用于此引擎，实际：' + r2);

    eq(tracked.length, 2);
    eq(tracked[0].props.code, 'key_owner_mismatch', '不再折叠成 other');
    eq(tracked[1].props.code, 'grant_token_wrong_engine', '不再折叠成 other');

    const r3 = ctx.EngineTest.reason({ code: 'grant_token_wrong_endpoint' }, t);
    ok(r3.includes('官方中继'), r3);
    const r4 = ctx.EngineTest.reason({ code: 'output_truncated' }, t);
    ok(r4.includes('截断'), r4);
  });
});

describe('BEL-482 — 1.23.4 存量升级幂等自愈（ownerFix257 已为 true 时仍生效）', () => {
  function bootSettingsModel(seed, providers) {
    const store = Object.assign({}, seed || {});
    const chrome = {
      storage: {
        local: {
          get: (k, cb) => cb(Object.assign({}, store)),
          set: (p, cb) => { Object.assign(store, p); if (cb) cb(); },
          remove: (ks, cb) => { for (const k of [].concat(ks)) delete store[k]; if (cb) cb(); },
        },
        onChanged: { addListener() {} },
      },
      runtime: { lastError: null },
    };
    const grantMod = loadSrc('src/shared/grant.js', 'LearnGrant', { window: { MT_PROVIDERS: providers }, chrome }).LearnGrant;
    const ctx = loadSrc('src/app/settings-model.js', 'Settings', {
      window: { MT_PROVIDERS: providers, MT_FLAVOR: 'china' },
      chrome,
      LearnGrant: grantMod,
      ListenCore: { baseCode: (x) => String(x || '').split('-')[0] },
    });
    return { Settings: ctx.Settings, store };
  }

  const CN_PROVIDERS = [
    { id: 'deepseek', type: 'chat-compat', defaultModel: 'deepseek-v4-flash', defaultEndpoint: 'https://api.deepseek.com/v1/chat/completions' },
    { id: 'qwen', type: 'chat-compat', defaultModel: 'qwen-plus', defaultEndpoint: 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions' },
    { id: 'custom_chat', type: 'chat-compat', requiresEndpoint: true, defaultModel: '', defaultEndpoint: null },
    { id: 'grant', type: 'chat-compat', grantOnly: true, defaultModel: 'qwen-plus', defaultEndpoint: 'https://relay.example/chat/completions' },
  ];

  test('ownerFix257=true 的 1.23.4 受害设备升级后同时清掉 apiKeyOwner=grant 与残留 apiModel=qwen-plus，第二次变 no-op', async () => {
    const h = bootSettingsModel({
      ownerFix257: true,
      provider: 'deepseek',
      apiKey: 'sk-deepseek-real',
      apiKeyOwner: 'grant',
      apiModel: 'qwen-plus',
      apiBaseUrl: '',
    }, CN_PROVIDERS);

    eq(await h.Settings.correctKeyOwners(), true, '第一次应治愈坏状态');
    eq(h.store.apiKeyOwner, '', '非 bmg_ key 上的 grant owner 必须被清');
    eq(h.store.apiModel, '', 'deepseek 默认端点上残留的 grant 模型 qwen-plus 必须被清');
    eq(h.store.apiKey, 'sk-deepseek-real', '用户 key 绝不能动');
    eq(await h.Settings.correctKeyOwners(), false, '治愈后第二次调用必须是 no-op');
  });

  test('不误伤合法配置：qwen 保留 qwen-plus；自定义端点保留模型；grant + bmg_ 原样保留', async () => {
    const qwen = bootSettingsModel({
      ownerFix257: true,
      provider: 'qwen',
      apiKey: 'sk-qwen-real',
      apiKeyOwner: 'qwen',
      apiModel: 'qwen-plus',
      apiBaseUrl: '',
    }, CN_PROVIDERS);
    eq(await qwen.Settings.correctKeyOwners(), false);
    eq(qwen.store.apiModel, 'qwen-plus');

    const proxy = bootSettingsModel({
      ownerFix257: true,
      provider: 'deepseek',
      apiKey: 'sk-proxy',
      apiKeyOwner: 'deepseek',
      apiModel: 'qwen-plus',
      apiBaseUrl: 'https://proxy.example/v1/chat/completions',
    }, CN_PROVIDERS);
    eq(await proxy.Settings.correctKeyOwners(), false);
    eq(proxy.store.apiModel, 'qwen-plus');

    const grant = bootSettingsModel({
      ownerFix257: true,
      provider: 'grant',
      apiKey: 'bmg_live_token_1234',
      apiKeyOwner: 'grant',
      apiModel: 'qwen-plus',
      apiBaseUrl: '',
    }, CN_PROVIDERS);
    eq(await grant.Settings.correctKeyOwners(), false);
    eq(grant.store.apiKeyOwner, 'grant');
    eq(grant.store.apiModel, 'qwen-plus');
  });
});

describe('BEL-482 — n26-session 预检码即时停泵与具名停机卡', () => {
  const N = loadSrc('src/app/n26-session.js', 'N26').N26;

  test('4 个预检码一次即停，并给出指向 notes-provider 的具名停机卡', () => {
    for (const code of ['key_owner_mismatch', 'grant_token_wrong_engine', 'grant_token_wrong_endpoint', 'no_key_for_provider']) {
      const h = N.createHalt();
      eq(h.noteFailure({ code }).halted, true, code + ' 必须立即停泵');
      eq(h.code, code);
      const face = N.failSurface(code, { t, region: 'cn' });
      eq(face.halt, true, code + ' failSurface.halt 必须为 true');
      ok(face.title && face.next && face.rowNote, code + ' 必须有标题/引导/行提示');
      eq(face.primary.action, 'open');
      eq(face.primary.landing, 'notes-provider');
    }
    const gt = N.failSurface('grant_token_wrong_engine', { t, region: 'cn' });
    eq(gt.secondary.landing, 'grant-card', '免费额度令牌误用应提供去看额度次按钮');
  });
});

describe('BEL-482 — engine-fields 内联防呆提示（纯规则 + 视图）', () => {
  const EF = loadSrc('src/shared/engine-fields.js', 'EF').EF;

  test('keyMismatchHint 精确识别 bmg_ 令牌与异厂商 owner，同厂商/grantOnly 返回空', () => {
    ok(EF.keyMismatchHint({ engineId: 'deepseek', apiKey: 'bmg_abc', keyOwner: 'grant', isGrantOnly: false }, t).includes('免费额度令牌'));
    ok(EF.keyMismatchHint({ engineId: 'deepseek', apiKey: 'sk-123', keyOwner: 'qwen', isGrantOnly: false }, t).includes('归属其他引擎'));
    eq(EF.keyMismatchHint({ engineId: 'deepseek', apiKey: 'sk-123', keyOwner: 'deepseek', isGrantOnly: false }, t), '');
    eq(EF.keyMismatchHint({ engineId: 'grant', apiKey: 'bmg_abc', keyOwner: 'grant', isGrantOnly: true }, t), '');
    eq(EF.keyMismatchHint({ engineId: 'deepseek', apiKey: '', keyOwner: 'qwen', isGrantOnly: false }, t), '');
  });

  test('renderEngineFields 换引擎即露内联红字提示，setKeyOwner 落盘后立即消失', () => {
    function mkNode(tag) {
      const listeners = {};
      const node = {
        tagName: String(tag || 'DIV').toUpperCase(),
        id: '', className: '', textContent: '', value: '', type: '', hidden: false,
        children: [], options: [], dataset: {},
        style: {},
        append(...kids) { for (const k of kids) this.children.push(k); },
        appendChild(k) { this.children.push(k); },
        setAttribute() {},
        addEventListener(ev, fn) { (listeners[ev] = listeners[ev] || []).push(fn); },
        dispatch(ev) { for (const fn of (listeners[ev] || [])) fn({ target: node }); },
      };
      Object.defineProperty(node, 'innerHTML', { set() { node.children = []; node.options = []; } });
      return node;
    }
    const doc = { createElement: mkNode, head: mkNode('head') };
    const container = mkNode('div');
    container.ownerDocument = doc;
    const entries = [
      { id: 'grant', type: 'chat-compat', grantOnly: true, needsKey: true, supportsBaseUrl: false, supportsModel: false, defaultModel: 'qwen-plus', label: '免费额度' },
      { id: 'deepseek', type: 'chat-compat', needsKey: true, supportsBaseUrl: true, supportsModel: true, defaultModel: 'deepseek-v4-flash', defaultEndpoint: 'https://api.deepseek.com/v1/chat/completions', label: 'DeepSeek' },
      { id: 'qwen', type: 'chat-compat', needsKey: true, supportsBaseUrl: true, supportsModel: true, defaultModel: 'qwen-plus', defaultEndpoint: 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions', label: '通义千问' },
    ];
    const EFV = loadSrc('src/shared/engine-fields-view.jsx', 'EFV', {
      window: { MT_PROVIDERS: entries },
      document: doc,
    }).EFV;
    const h = EFV.render(container, {
      slot: 'chat', t, entries,
      values: { provider: 'qwen', apiKey: 'sk-qwen', apiKeyOwner: 'qwen', apiBaseUrl: '', apiModel: 'qwen-plus' },
    });
    const note = h.rows.key.row.children.find((c) => c.id === 'api-key-mismatch');
    ok(note, '必须渲染 #api-key-mismatch 内联提示节点');
    eq(note.hidden, true, '初始匹配状态不提示');

    // 切到 deepseek，未换 key ⇒ 立即提示异厂商归属
    h.select.value = 'deepseek';
    h.select.dispatch('change');
    eq(note.hidden, false, '换引擎但 key 仍属 qwen 时必须立即提示');
    ok(note.textContent.includes('归属其他引擎'), note.textContent);

    // 替换成新 deepseek key 并保存更新 owner ⇒ 提示立即清除
    h.rows.key.input.value = 'sk-ds-new';
    h.setKeyOwner('deepseek', 'sk-ds-new');
    eq(note.hidden, true, '更新 owner 后提示必须消失');

    // 误填 bmg_ 令牌到 deepseek ⇒ 立即提示免费额度令牌不可用
    h.rows.key.input.value = 'bmg_oops_token';
    h.rows.key.input.dispatch('input');
    eq(note.hidden, false);
    ok(note.textContent.includes('免费额度令牌'), note.textContent);
  });
});
