// Hosted-only upgrade invariants, 50d1feba regression falsification, and JSX undefined-call gate.
'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const esbuild = require('esbuild');
const { describe, test, ok, eq, deepEq, rejects, loadModule, loadSrc, tick } = require('./harness');
const { makeChrome } = require('./stubs');

const ROOT = path.join(__dirname, '..');
const WireFormat = require(path.join(ROOT, 'extension/content/wire-format.js'));

const GRANT_TOK_A = 'bmg_test_live_token_aaaaaaaaaaaaaaaaaaaa11112222';
const GRANT_TOK_B = 'bmg_test_live_token_bbbbbbbbbbbbbbbbbbbb33334444';
const BYOK_KEY = 'sk-legacy-deepseek-99998888';

const RELAY_GLOBAL = 'https://global-relay.example/functions/v1/bt-relay';
const RELAY_CHINA = 'https://cn-relay.example';

function makeModeRegistries(mode) {
  const isChina = mode.startsWith('china');
  const hostedOnly = mode.endsWith('hosted');
  const relayBase = isChina ? RELAY_CHINA : RELAY_GLOBAL;
  const chatModel = isChina ? 'qwen-plus' : 'qwen3.8-flash';
  const grantProv = {
    id: 'grant', type: 'chat-compat', label: '免费额度',
    defaultEndpoint: relayBase + '/chat/completions',
    defaultModel: chatModel,
    needsKey: true, supportsKey: false, supportsBaseUrl: false, supportsModel: false,
    requiresEndpoint: false, grantOnly: true,
  };
  const byokProviders = isChina
    ? [
        {
          id: 'deepseek', type: 'chat-compat', label: 'DeepSeek',
          defaultEndpoint: 'https://api.deepseek.com/v1/chat/completions',
          defaultModel: 'deepseek-v4-flash',
          needsKey: true, supportsKey: true, supportsBaseUrl: true, supportsModel: true,
          requiresEndpoint: false, grantOnly: false,
        },
        {
          id: 'custom_chat', type: 'chat-compat', label: '自定义',
          defaultEndpoint: null, defaultModel: '',
          needsKey: true, supportsKey: true, supportsBaseUrl: true, supportsModel: true,
          requiresEndpoint: true, grantOnly: false,
        },
        grantProv,
      ]
    : [
        {
          id: 'google', type: 'google', label: 'Google',
          defaultEndpoint: '', defaultModel: '',
          needsKey: false, supportsKey: false, supportsBaseUrl: false, supportsModel: false,
          requiresEndpoint: false, grantOnly: false,
        },
        {
          id: 'deepseek', type: 'chat-compat', label: 'DeepSeek',
          defaultEndpoint: 'https://api.deepseek.com/v1/chat/completions',
          defaultModel: 'deepseek-v4-flash',
          needsKey: true, supportsKey: true, supportsBaseUrl: true, supportsModel: true,
          requiresEndpoint: false, grantOnly: false,
        },
        {
          id: 'custom_chat', type: 'chat-compat', label: 'Custom',
          defaultEndpoint: null, defaultModel: '',
          needsKey: true, supportsKey: true, supportsBaseUrl: true, supportsModel: true,
          requiresEndpoint: true, grantOnly: false,
        },
        grantProv,
      ];
  const providers = hostedOnly ? [grantProv] : byokProviders;
  const tts = isChina
    ? [
        { id: 'browser', type: 'browser', needsKey: false, supportsKey: false, grantOnly: false },
        { id: 'device', type: 'device', needsKey: false, supportsKey: false, grantOnly: false },
      ]
    : [
        { id: 'browser', type: 'browser', needsKey: false, supportsKey: false, grantOnly: false },
        { id: 'device', type: 'device', needsKey: false, supportsKey: false, grantOnly: false },
        {
          id: 'grant_speech', type: 'speech-compat', needsKey: true, grantOnly: true,
          defaultEndpoint: relayBase + '/audio/speech', defaultModel: 'qwen3-tts-flash',
        },
      ].concat(hostedOnly ? [] : [{
        id: 'openai_speech', type: 'speech-compat', needsKey: true, grantOnly: false,
        defaultEndpoint: 'https://api.openai.com/v1/audio/speech', defaultModel: 'gpt-4o-mini-tts',
      }]);
  const stt = isChina
    ? (hostedOnly ? [] : [{
        id: 'qwen_asr', type: 'transcribe-dashscope', needsKey: true, grantOnly: false,
        defaultEndpoint: 'https://dashscope.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation',
        defaultModel: 'qwen3-asr-flash',
      }])
    : [{
        id: 'grant_stt', type: 'transcribe-compat', needsKey: true, grantOnly: true,
        defaultEndpoint: relayBase + '/audio/transcriptions', defaultModel: 'qwen3-asr-flash',
      }].concat(hostedOnly ? [] : [{
        id: 'openai_transcribe', type: 'transcribe-compat', needsKey: true, grantOnly: false,
        defaultEndpoint: 'https://api.openai.com/v1/audio/transcriptions', defaultModel: 'whisper-1',
      }]);
  const grantSpec = {
    vendor: isChina ? 'dashscope' : 'qwencloud',
    vendorLabel: isChina ? '阿里云百炼' : 'QwenCloud',
    limitUsd: 0.2,
    claimUrl: isChina ? relayBase + '/claim' : 'https://global-relay.example/functions/v1/bt-grant',
    models: isChina
      ? { chat: chatModel }
      : { chat: chatModel, tts: 'qwen3-tts-flash', stt: 'qwen3-asr-flash' },
  };
  return {
    flavor: isChina ? 'china' : 'global',
    hostedOnly,
    relayHost: new URL(relayBase).hostname,
    relayBase,
    chatModel,
    window: {
      MT_FLAVOR: isChina ? 'china' : 'global',
      MT_HOSTED_ONLY: hostedOnly,
      MT_PROVIDERS: providers,
      MT_TTS_ENGINES: tts,
      MT_STT_ENGINES: stt,
      MT_GRANT: grantSpec,
    },
    reg: { providers, tts, stt },
  };
}

function createModeRuntime(mode, seed) {
  const m = makeModeRegistries(mode);
  const chrome = makeChrome({
    store: Object.assign({}, seed || {}),
    onMessage: (msg) => (msg && msg.action === 'ping' ? { ok: false } : undefined),
  });
  const requests = [];
  const fakeFetch = async (url, opts) => {
    const auth = String((opts && opts.headers && (opts.headers.Authorization || opts.headers.authorization)) || '');
    const body = opts && opts.body && typeof opts.body === 'string' ? JSON.parse(opts.body) : null;
    requests.push({ url: String(url), auth, body });
    const isRelay = new URL(String(url)).hostname === m.relayHost;
    if (isRelay && !/^Bearer\s+bmg_/i.test(auth)) {
      return {
        ok: false, status: 401, statusText: 'Unauthorized',
        headers: { get: () => null },
        text: async () => JSON.stringify({ error: 'grant_invalid' }),
      };
    }
    return {
      ok: true, status: 200, statusText: 'OK',
      headers: { get: () => null },
      text: async () => JSON.stringify({ choices: [{ message: { content: '译文结果' }, finish_reason: 'stop' }] }),
    };
  };

  const pipe = loadModule(
    ['engine-state.js', 'request-shape.js', 'translation-api.js', 'learn/notes.js'],
    { window: m.window, chrome, WireFormat, fetch: fakeFetch, AbortController, URLSearchParams, URL }
  );
  const grantMod = loadSrc('src/shared/grant.js', 'LearnGrant', {
    window: m.window, chrome, WireFormat, EngineState: pipe.EngineState,
  }).LearnGrant;
  const vaultPull = loadSrc('src/lib/vault-pull.js', 'VaultPull', {
    window: m.window, chrome, EngineState: pipe.EngineState,
  }).VaultPull;
  const settingsModel = loadSrc('src/app/settings-model.js', 'SettingsModel', {
    window: m.window, chrome, LearnGrant: grantMod, EngineState: pipe.EngineState,
    LearnTTS: { config: {}, configure() {} },
    ListenCore: { baseCode: (x) => String(x || '').split('-')[0] },
    console, URL,
  }).SettingsModel;
  const vaultGlobal = Object.assign({ chrome }, m.window, {
    EngineState: pipe.EngineState, LearnNotes: pipe.LearnNotes, RequestShape: pipe.RequestShape,
  });
  loadModule('../app/vault-mirror.js', {
    window: m.window, chrome, EngineState: pipe.EngineState, LearnNotes: pipe.LearnNotes,
    RequestShape: pipe.RequestShape, globalThis: vaultGlobal,
  });
  return {
    mode: m,
    chrome,
    store: chrome._store,
    requests,
    EngineState: pipe.EngineState,
    RequestShape: pipe.RequestShape,
    TranslationAPI: pipe.TranslationAPI,
    LearnNotes: pipe.LearnNotes,
    LearnGrant: grantMod,
    VaultPull: vaultPull,
    SettingsModel: settingsModel,
    AppVault: vaultGlobal.AppVault,
  };
}

function loadBackgroundWithHostedFlag(hostedOnly, opts) {
  const o = opts || {};
  const srcRaw = fs.readFileSync(path.join(ROOT, 'extension/background.js'), 'utf8');
  const src = hostedOnly
    ? srcRaw.replace('const HOSTED_ONLY = false;', 'const HOSTED_ONLY = true;')
        .replace("provider: 'google',", "provider: 'grant',")
    : srcRaw;
  const vm = require('vm');
  const chrome = makeChrome({ store: Object.assign({}, o.seed || {}) });
  const installed = [];
  const messages = [];
  chrome.runtime.onInstalled = { addListener: (fn) => installed.push(fn) };
  chrome.runtime.onMessage = { addListener: (fn) => messages.push(fn) };
  chrome.runtime.onStartup = { addListener: () => {} };
  chrome.runtime.id = 'ext-test-id';
  if (o.sendNative) {
    chrome.runtime.sendNativeMessage = (_appId, payload, cb) => {
      Promise.resolve(o.sendNative(payload)).then(
        (res) => cb(res),
        (err) => {
          chrome.runtime.lastError = { message: String((err && err.message) || err) };
          cb(undefined);
          chrome.runtime.lastError = null;
        }
      );
    };
  }
  chrome.action = { setBadgeText: () => {}, setBadgeBackgroundColor: () => {} };
  const calls = [];
  const fakeFetch = async (url, init) => {
    calls.push({ url, init });
    return { ok: true, status: 200, statusText: 'OK', headers: { get: () => null }, text: async () => '{}' };
  };
  const ctx = {
    chrome, fetch: fakeFetch, AbortController, URL, setTimeout, clearTimeout, console,
    Promise, Date, Object, Array, Set, Map, RegExp, String, Number, Boolean, Error, JSON, Math,
  };
  vm.runInNewContext(src, ctx, { filename: 'background.js' });
  return { chrome, store: chrome._store, installed, messages, calls };
}

describe('BEL-559 Suite 1 — 双向凭证守卫：BYOK key 严禁发往 grant* 或中继 host', () => {
  const m = makeModeRegistries('global_byok');
  const RS = loadModule('request-shape.js', { window: m.window, WireFormat }).RequestShape;
  const buildErr = (fmt, o) => { try { RS.build(fmt, o); } catch (e) { return e; } return null; };

  test('四条传输形状：非 bmg_ key + grant* 引擎（即便 keyOwner 为空）→ 必抛 key_owner_mismatch', () => {
    const cases = [
      ['chat-compat', { url: m.relayBase + '/chat/completions', model: 'qwen3.8-flash', system: 's', user: 'u' }, 'grant'],
      ['responses-compat', { url: m.relayBase + '/chat/completions', model: 'qwen3.8-flash', system: 's', user: 'u' }, 'grant'],
      ['speech-compat', { url: m.relayBase + '/audio/speech', model: 'qwen3-tts-flash', input: 'hi', voice: 'alloy' }, 'grant_speech'],
      ['transcribe-compat', { url: m.relayBase + '/audio/transcriptions', model: 'qwen3-asr-flash', file: new Blob(), filename: 'a.webm' }, 'grant_stt'],
    ];
    for (const [fmt, base, pid] of cases) {
      const e = buildErr(fmt, Object.assign({}, base, {
        apiKey: BYOK_KEY, providerId: pid, needsKey: true, keyOwner: '',
      }));
      ok(e, `${fmt}/${pid} 必须抛错，绝不能放行非 bmg_ 到中继`);
      eq(e.code, 'key_owner_mismatch');
      eq(e.retryable, false);
      eq(e.preflight, true);
    }
  });

  test('非 bmg_ key + custom_chat 但 URL 指向中继 host（空 owner）→ 仍抛 key_owner_mismatch', () => {
    const e = buildErr('chat-compat', {
      url: m.relayBase + '/chat/completions',
      apiKey: BYOK_KEY, providerId: 'custom_chat', needsKey: true, keyOwner: '',
      model: 'x', system: 's', user: 'u',
    });
    ok(e, 'custom_chat 指向中继 host 时也必须拦截非 bmg_ key');
    eq(e.code, 'key_owner_mismatch');
  });

  test('对照组：BYOK key + 空 owner + 第三方 DeepSeek 端点仍放行（不误杀 Chrome BYOK 老用户）', () => {
    const req = RS.build('chat-compat', {
      url: 'https://api.deepseek.com/v1/chat/completions',
      apiKey: BYOK_KEY, providerId: 'deepseek', needsKey: true, keyOwner: '',
      model: 'deepseek-v4-flash', system: 's', user: 'u',
    });
    eq(req.headers.Authorization, 'Bearer ' + BYOK_KEY);
  });

  test('TranslationAPI.translate：provider=grant + sk-*（空 owner）→ 0 fetch / 0 proxyFetch', async () => {
    const rt = createModeRuntime('global_hosted', { provider: 'grant', apiKey: BYOK_KEY, apiKeyOwner: '' });
    const e = await rejects(() => rt.TranslationAPI.translate('Hello world', 'zh-CN', 'grant', BYOK_KEY, '', ''));
    eq(e.code, 'key_owner_mismatch');
    eq(rt.requests.length, 0, '任何字节都不许外发到中继');
  });

  test('background.js proxyFetch 纵深：发往 relayHosts 但未带 bmg_（BYOK 或空头）→ fail-closed 且 0 fetch', () => {
    const bg = loadBackgroundWithHostedFlag(true);
    const proxy = bg.messages[0];
    for (const headers of [{ Authorization: 'Bearer ' + BYOK_KEY }, {}]) {
      let ans = null;
      const ret = proxy({
        action: 'proxyFetch',
        url: 'https://global-relay.example/functions/v1/bt-relay/chat/completions',
        init: { method: 'POST', headers },
        relayHosts: ['global-relay.example'],
      }, {}, (r) => { ans = r; });
      eq(ret, undefined, '同步拒绝不应返回 true');
      eq(ans && ans.error, 'key_owner_mismatch');
      eq(ans && ans.code, 'key_owner_mismatch');
    }
    eq(bg.calls.length, 0, 'background 绝不转发非 bmg_ 到 relayHosts');
  });
});

describe('BEL-559 Suite 2 — 存储升级矩阵（6 遗留快照 × 4 构建模式，共享存储端到端）', () => {
  const LEGACY_SNAPSHOTS = {
    fresh_empty: {},
    legacy_google_free: { provider: 'google', apiKey: '', engineChosen: true },
    legacy_byok_empty_owner: {
      provider: 'deepseek', apiKey: BYOK_KEY, apiKeyOwner: '',
      apiBaseUrl: 'https://api.deepseek.com/v1/chat/completions', apiModel: 'deepseek-chat',
      engineChosen: true,
    },
    legacy_byok_grant_provider: {
      provider: 'grant', apiKey: BYOK_KEY, apiKeyOwner: '',
      apiModel: 'deepseek-chat', engineChosen: true,
    },
    v126_partial_deadlock: {
      provider: 'grant', apiKey: BYOK_KEY, apiKeyOwner: '',
      ttsEngine: 'grant_speech', ttsApiKey: GRANT_TOK_A, ttsKeyOwner: 'grant_speech',
      sttEngine: 'grant_stt', sttApiKey: GRANT_TOK_A, sttKeyOwner: 'grant_stt',
      grant: { vendor: 'qwencloud', limitUsd: 0.2, at: 1700000000000 },
      grantTail: GRANT_TOK_A.slice(-8),
      grantBalance: { limitUsd: 0.2, spentUsd: 0.06, at: 1700000000000 },
      engineChosen: true,
    },
    legacy_notes_and_grok: {
      provider: 'grant', apiKey: GRANT_TOK_A, apiKeyOwner: 'grant',
      apiBaseUrl: 'https://custom-gateway.example/v1/chat/completions',
      apiModel: 'gpt-4o-mini',
      notesProvider: 'openai', notesApiKey: BYOK_KEY, notesBaseUrl: 'https://api.openai.com/v1/chat/completions',
      thaiGrokStt: true,
      grant: { vendor: 'qwencloud', limitUsd: 0.2, at: 1700000000000 },
      grantTail: GRANT_TOK_A.slice(-8),
      engineChosen: true,
    },
  };

  for (const mode of ['global_hosted', 'china_hosted']) {
    for (const [snapName, seed] of Object.entries(LEGACY_SNAPSHOTS)) {
      test(`${mode} × ${snapName}：清洗幂等 + 零假绿 + autoClaimGrant 必收敛 + 翻译 200 零泄漏`, async () => {
        const rt = createModeRuntime(mode, seed);

        if (!/^bmg_/i.test(String(seed.apiKey || ''))) {
          const vs = rt.AppVault.snapshot(rt.store);
          eq(vs.secret.apiKey, '', 'AppVault 在 hostedOnly 下绝不能把非 bmg_ key 镜像到 Keychain');
          eq(vs.nonSecret.flavor, rt.mode.flavor, 'AppVault 在 hostedOnly 下必须保留正确 flavor');
          eq(rt.EngineState.needsSetup(rt.store), true, '非 bmg_ apiKey 在 hostedOnly 下必为 needsSetup=true');
          ok(rt.LearnGrant.status(rt.store, { signedIn: true }) !== 'active',
            '非 bmg_ apiKey 在 hostedOnly 下绝不能报 active 假绿');
          ok(rt.LearnGrant.status(rt.store, { signedIn: true }) !== 'replaced',
            'hostedOnly 下绝不能返回含 BYOK 文案的 replaced 状态');
        }

        await rt.SettingsModel.ensureDefaults();
        const secondPass = rt.EngineState.hostedSanitizePatch(rt.store, {
          ttsEngines: rt.mode.reg.tts, sttEngines: rt.mode.reg.stt,
        });
        deepEq(secondPass, {}, 'hostedSanitizePatch 二次运行必须严格幂等（no-op）');
        ok(!rt.store.apiKey || /^bmg_/i.test(rt.store.apiKey), '清洗后 apiKey 只允许为空或 bmg_');
        ok(!rt.store.ttsApiKey || /^bmg_/i.test(rt.store.ttsApiKey), '清洗后 ttsApiKey 只允许为空或 bmg_');
        ok(!rt.store.sttApiKey || /^bmg_/i.test(rt.store.sttApiKey), '清洗后 sttApiKey 只允许为空或 bmg_');
        ok(!rt.store.notesApiKey || /^bmg_/i.test(rt.store.notesApiKey), '清洗后 notesApiKey 只允许为空或 bmg_');
        eq(rt.store.apiBaseUrl || '', '', '清洗后 apiBaseUrl 必须为空');
        ok(rt.store.thaiGrokStt !== true, '清洗后 thaiGrokStt 不得为 true');

        const claimed = { token: GRANT_TOK_B, limitUsd: 0.2, spentUsd: 0.06, reused: true };
        const plan = rt.LearnGrant.plan(claimed, Object.assign({}, seed), rt.mode.reg, { overwrite: false });
        eq(plan.writes.provider, 'grant');
        eq(plan.writes.apiKey, GRANT_TOK_B, 'hostedOnly 下 autoClaimGrant 必须把 bmg_ 写进 chat 槽');
        eq(plan.writes.apiBaseUrl, '');
        eq(plan.writes.apiModel, rt.mode.chatModel);
        eq(plan.marks.apiKeyOwner, 'grant');

        Object.assign(rt.store, plan.writes, plan.marks);
        await rt.RequestShape.refresh();
        eq(rt.EngineState.needsSetup(rt.store), false);
        eq(rt.LearnGrant.status(rt.store, { signedIn: true }), 'active');
        const out = await rt.TranslationAPI.translate(
          'Hello from upgrade matrix', 'zh-CN',
          rt.store.provider, rt.store.apiKey, rt.store.apiBaseUrl, rt.store.apiModel
        );
        eq(out, '译文结果');
        eq(rt.requests.length, 1);
        eq(rt.requests[0].auth, 'Bearer ' + GRANT_TOK_B);
      });
    }
  }

  for (const mode of ['global_byok', 'china_byok']) {
    test(`${mode}：Chrome BYOK 构建下 hostedSanitizePatch 严格 no-op，autoClaim 不覆盖用户自带 key`, () => {
      const seed = LEGACY_SNAPSHOTS.legacy_byok_empty_owner;
      const rt = createModeRuntime(mode, seed);
      deepEq(rt.EngineState.hostedSanitizePatch(rt.store, {
        ttsEngines: rt.mode.reg.tts, sttEngines: rt.mode.reg.stt,
      }), {}, 'BYOK 构建下不得改动任何用户设置');
      const plan = rt.LearnGrant.plan(
        { token: GRANT_TOK_B, limitUsd: 0.2, spentUsd: 0, reused: false },
        rt.store, rt.mode.reg, { overwrite: false }
      );
      ok(!('apiKey' in plan.writes), 'BYOK 构建下 autoClaim(overwrite:false) 绝不能覆盖用户自带 key');
    });
  }

  test('VaultPull 与 background.js hydrateFromAppVault：hostedOnly 拒收 BYOK 快照、覆盖本地脏 key、刷新新 bmg_ 令牌', async () => {
    const rt = createModeRuntime('global_hosted', {
      provider: 'grant', apiKey: BYOK_KEY, engineChosen: true,
    });
    const badPatch = rt.VaultPull.buildPatch(
      { ok: true, empty: false, nonSecret: { provider: 'deepseek', model: 'deepseek-chat' }, secret: { apiKey: BYOK_KEY } },
      rt.store, { providers: rt.mode.reg.providers, hostedOnly: true }
    );
    eq(badPatch, null, 'hostedOnly 下 VaultPull 不得导入非 bmg_ 快照');

    const goodPatch = rt.VaultPull.buildPatch(
      { ok: true, empty: false, nonSecret: { provider: 'grant', model: 'qwen3.8-flash' }, secret: { apiKey: GRANT_TOK_A } },
      rt.store, { providers: rt.mode.reg.providers, hostedOnly: true }
    );
    ok(goodPatch && goodPatch.apiKey === GRANT_TOK_A && goodPatch.provider === 'grant');

    const bg = loadBackgroundWithHostedFlag(true, {
      seed: { provider: 'deepseek', apiKey: BYOK_KEY, apiBaseUrl: 'https://api.deepseek.com', engineChosen: true },
      sendNative: async () => ({
        ok: true, empty: false,
        nonSecret: { provider: 'grant', model: 'qwen3.8-flash', grantTail: GRANT_TOK_A.slice(-8) },
        secret: { apiKey: GRANT_TOK_A },
      }),
    });
    bg.installed[0]({ reason: 'update' });
    await tick(20);
    eq(bg.store.provider, 'grant');
    eq(bg.store.apiKey, GRANT_TOK_A, 'background update 必须清掉 BYOK 并水合 App 侧 bmg_');
    eq(bg.store.apiBaseUrl, '');

    const bg2 = loadBackgroundWithHostedFlag(true, {
      seed: { provider: 'grant', apiKey: GRANT_TOK_A, apiKeyOwner: 'grant', engineChosen: true },
      sendNative: async () => ({
        ok: true, empty: false,
        nonSecret: { provider: 'grant', model: 'qwen3.8-flash', grantTail: GRANT_TOK_B.slice(-8) },
        secret: { apiKey: GRANT_TOK_B },
      }),
    });
    const reconcile = bg2.messages.find((fn) => {
      let called = false;
      const r = fn({ action: 'vaultReconcileGrant' }, { id: 'ext-test-id' }, () => { called = true; });
      return r === true || called;
    });
    ok(reconcile, '必须注册 vaultReconcileGrant 监听器');
    const ans = await new Promise((resolve) => {
      reconcile({ action: 'vaultReconcileGrant' }, { id: 'ext-test-id' }, resolve);
    });
    eq(ans.action, 'refreshed', 'App 侧有新 bmg_ 时必须刷新，不能返回 unchanged');
    eq(bg2.store.apiKey, GRANT_TOK_B);
  });
});

describe('BEL-559 Suite 3 — /statechart 穷举不变量（hostedOnly × chatKey × ttsKey × auth × vault）', () => {
  test('144 种组合 × 6 种事件全遍历：零假就绪、零假绿、零 BYOK 外发中继、signed_in 必收敛', async () => {
    const chatKinds = ['empty', 'byok', 'bmg_match', 'bmg_stale'];
    const ttsKinds = ['empty', 'byok', 'bmg_match'];
    const authStates = ['signed_out', 'signed_in'];
    const vaultStates = ['empty', 'byok', 'bmg_new'];
    const tailMatch = GRANT_TOK_A.slice(-8);

    let checkedStates = 0;
    let totalTransitions = 0;
    let relayLeaks = 0;

    for (const hostedOnly of [true, false]) {
      const mode = hostedOnly ? 'global_hosted' : 'global_byok';
      const rt = createModeRuntime(mode, {});
      const { EngineState, LearnGrant, RequestShape, VaultPull } = rt;

      for (const chatKind of chatKinds) {
        for (const ttsKind of ttsKinds) {
          for (const authState of authStates) {
            for (const vaultState of vaultStates) {
              checkedStates++;
              const seed = {
                provider: chatKind === 'byok' ? 'grant' : (chatKind === 'empty' ? 'google' : 'grant'),
                apiKey: chatKind === 'empty' ? '' : (chatKind === 'byok' ? BYOK_KEY : (chatKind === 'bmg_match' ? GRANT_TOK_A : GRANT_TOK_B)),
                apiKeyOwner: chatKind === 'byok' ? '' : (chatKind === 'empty' ? '' : 'grant'),
                ttsEngine: ttsKind === 'bmg_match' ? 'grant_speech' : (ttsKind === 'byok' ? 'openai_speech' : 'browser'),
                ttsApiKey: ttsKind === 'empty' ? '' : (ttsKind === 'byok' ? BYOK_KEY : GRANT_TOK_A),
                grant: (authState === 'signed_in' || ttsKind === 'bmg_match' || chatKind.startsWith('bmg'))
                  ? { vendor: 'qwencloud', limitUsd: 0.2, at: 1700000000000 } : undefined,
                grantTail: (ttsKind === 'bmg_match' || chatKind === 'bmg_match') ? tailMatch : '',
                grantBalance: { limitUsd: 0.2, spentUsd: 0.06, at: 1700000000000 },
                engineChosen: chatKind !== 'empty',
              };
              const signedIn = authState === 'signed_in';

              const assertInvariants = (st, label) => {
                const need = EngineState.needsSetup(st);
                const gSt = LearnGrant.status(st, { signedIn });
                if (hostedOnly) {
                  ok(!(!need && !EngineState.isGrantToken(st.apiKey)),
                    `Invariant 1 violated (${label}): needsSetup=false with non-bmg apiKey=${st.apiKey}`);
                  ok(!(gSt === 'active' && !EngineState.isGrantToken(st.apiKey)),
                    `Invariant 2 violated (${label}): status=active with non-bmg apiKey=${st.apiKey}`);
                  ok(gSt !== 'replaced',
                    `Invariant 3 violated (${label}): hostedOnly must never return status=replaced`);
                }
                const resolvedProv = EngineState.resolve(st.provider);
                if (resolvedProv === 'grant' && st.apiKey) {
                  let req = null;
                  try {
                    req = RequestShape.build('chat-compat', {
                      url: rt.mode.relayBase + '/chat/completions',
                      apiKey: st.apiKey, providerId: 'grant', needsKey: true,
                      keyOwner: st.apiKeyOwner || '', model: rt.mode.chatModel, system: 's', user: 'u',
                    });
                  } catch (_) { req = null; }
                  if (req && !/^Bearer\s+bmg_/i.test(req.headers.Authorization || '')) relayLeaks++;
                }
              };

              assertInvariants(seed, `${mode}/${chatKind}/${ttsKind}/${authState}/raw`);
              totalTransitions++;

              const sPage = Object.assign({}, seed);
              Object.assign(sPage, EngineState.hostedSanitizePatch(sPage, {
                ttsEngines: rt.mode.reg.tts, sttEngines: rt.mode.reg.stt,
              }));
              assertInvariants(sPage, `${mode}/page_load`);
              totalTransitions++;

              const snap = vaultState === 'empty'
                ? { ok: true, empty: true }
                : (vaultState === 'byok'
                  ? { ok: true, empty: false, nonSecret: { provider: 'deepseek', model: 'deepseek-chat' }, secret: { apiKey: BYOK_KEY } }
                  : { ok: true, empty: false, nonSecret: { provider: 'grant', model: rt.mode.chatModel, grantTail: GRANT_TOK_B.slice(-8) }, secret: { apiKey: GRANT_TOK_B } });
              const sVault = Object.assign({}, sPage);
              const vp = VaultPull.buildPatch(snap, sVault, { providers: rt.mode.reg.providers, hostedOnly });
              if (vp) Object.assign(sVault, vp);
              assertInvariants(sVault, `${mode}/vault_hydrate(${vaultState})`);
              totalTransitions++;

              const sOpt = Object.assign({}, seed);
              Object.assign(sOpt, EngineState.hostedSanitizePatch(sOpt, {
                ttsEngines: rt.mode.reg.tts, sttEngines: rt.mode.reg.stt,
              }));
              if (signedIn && !LearnGrant.active(sOpt)) {
                const pl = LearnGrant.plan(
                  { token: GRANT_TOK_B, limitUsd: 0.2, spentUsd: 0.06, reused: true },
                  sOpt, rt.mode.reg, { overwrite: false }
                );
                Object.assign(sOpt, pl.writes, pl.marks);
              }
              assertInvariants(sOpt, `${mode}/options_boot`);
              totalTransitions++;

              if (hostedOnly && signedIn) {
                ok(EngineState.isGrantToken(sOpt.apiKey),
                  `Invariant 5 violated: hostedOnly+signed_in failed to converge from (${chatKind},${ttsKind})`);
                eq(EngineState.needsSetup(sOpt), false);
                eq(LearnGrant.status(sOpt, { signedIn: true }), 'active');
              }

              const sManual = Object.assign({}, sPage);
              if (signedIn) {
                const pl = LearnGrant.plan(
                  { token: GRANT_TOK_B, limitUsd: 0.2, spentUsd: 0.06, reused: true },
                  sManual, rt.mode.reg, { overwrite: hostedOnly }
                );
                Object.assign(sManual, pl.writes, pl.marks);
              }
              assertInvariants(sManual, `${mode}/manual_claim`);
              totalTransitions++;

              const sRec = Object.assign({}, sPage);
              await VaultPull.reconcileGrantAuthError({
                hostedOnly,
                providers: rt.mode.reg.providers,
                readSettings: async () => sRec,
                writeSettings: async (p) => { Object.assign(sRec, p); return true; },
                sendNative: async () => snap,
                retryDelayMs: 0,
              });
              assertInvariants(sRec, `${mode}/relay_401(${vaultState})`);
              totalTransitions++;
            }
          }
        }
      }
    }

    eq(checkedStates, 144, '必须覆盖全部 144 个状态组合');
    eq(totalTransitions, 144 * 6);
    eq(relayLeaks, 0, '全状态空间内向中继泄漏非 bmg_ key 的次数必须恒为 0');
  });
});

describe('BEL-559 Suite 4 — 历史 v1.26.0（50d1feba）缺陷证伪', () => {
  function gitShowOrNull(spec) {
    try {
      return execFileSync('git', ['show', spec], { cwd: ROOT, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (_) { return null; }
  }

  test('退回 pre-fix 50d1feba 逻辑时，生产故障快照必触发全部 4 处缺陷', () => {
    const preEngineSrc = gitShowOrNull('50d1feba:extension/content/engine-state.js');
    const preShapeSrc = gitShowOrNull('50d1feba:extension/content/request-shape.js');
    const preGrantSrc = gitShowOrNull('50d1feba:src/shared/grant.js');
    if (!preEngineSrc || !preShapeSrc || !preGrantSrc) return; // shallow clone skip

    const vm = require('vm');
    const m = makeModeRegistries('global_hosted');
    const prodBroken = {
      provider: 'grant',
      apiKey: BYOK_KEY,
      apiKeyOwner: '',
      ttsEngine: 'grant_speech',
      ttsApiKey: GRANT_TOK_A,
      grant: { vendor: 'qwencloud', limitUsd: 0.2, at: 1700000000000 },
      grantTail: GRANT_TOK_A.slice(-8),
      grantBalance: { limitUsd: 0.2, spentUsd: 0.06, at: 1700000000000 },
      engineChosen: true,
    };

    const engCtx = { window: m.window };
    vm.runInNewContext(preEngineSrc, engCtx);
    eq(engCtx.EngineState.needsSetup(prodBroken), false,
      '证伪确认：50d1feba EngineState.needsSetup 误把 sk-* 判成已配好');

    const rsCtx = { window: m.window, WireFormat };
    vm.runInNewContext(preShapeSrc, rsCtx);
    const leakedReq = rsCtx.RequestShape.build('chat-compat', {
      url: m.relayBase + '/chat/completions',
      apiKey: BYOK_KEY, providerId: 'grant', needsKey: true, keyOwner: '',
      model: 'qwen3.8-flash', system: 's', user: 'u',
    });
    eq(leakedReq.headers.Authorization, 'Bearer ' + BYOK_KEY,
      '证伪确认：50d1feba RequestShape.build 把 sk-* 放行到了 bt-relay');

    const preGrantBuilt = esbuild.buildSync({
      stdin: { contents: preGrantSrc, resolveDir: path.join(ROOT, 'src/shared'), loader: 'js' },
      bundle: true, write: false, format: 'iife', globalName: 'PreGrant',
    }).outputFiles[0].text;
    const gCtx = { window: m.window, WireFormat };
    vm.runInNewContext(preGrantBuilt, gCtx);
    eq(gCtx.PreGrant.status(prodBroken, { signedIn: true }), 'active',
      '证伪确认：50d1feba LearnGrant.status 靠 ttsApiKey 报出假绿 active');
    const prePlan = gCtx.PreGrant.plan(
      { token: GRANT_TOK_B, limitUsd: 0.2, spentUsd: 0.06, reused: true },
      prodBroken, m.reg, { overwrite: false }
    );
    ok(!('apiKey' in prePlan.writes),
      '证伪确认：50d1feba LearnGrant.plan(overwrite:false) 跳过了被 sk-* 占住的 chat 槽');
  });
});

describe('BEL-559 Suite 5 — 静态未定义符号门（src/pages/*.jsx + src/app/*.jsx）', () => {
  const KEYWORDS = new Set([
    'if', 'else', 'for', 'while', 'do', 'switch', 'case', 'catch', 'return', 'throw',
    'typeof', 'delete', 'void', 'new', 'super', 'import', 'export', 'await', 'yield',
    'function', 'class', 'async', 'with', 'in', 'instanceof', 'of', 'get', 'set', 'static',
  ]);
  const GLOBALS = new Set([
    'Object', 'Array', 'String', 'Number', 'Boolean', 'Symbol', 'BigInt', 'Math', 'Date',
    'RegExp', 'Error', 'TypeError', 'RangeError', 'SyntaxError', 'URIError', 'Promise',
    'Set', 'Map', 'WeakSet', 'WeakMap', 'JSON', 'URL', 'URLSearchParams', 'Blob', 'File',
    'FileReader', 'FormData', 'Headers', 'Request', 'Response', 'AbortController',
    'CustomEvent', 'Event', 'MutationObserver', 'ResizeObserver', 'IntersectionObserver',
    'Uint8Array', 'Int16Array', 'Float32Array', 'ArrayBuffer', 'DataView', 'TextEncoder', 'TextDecoder',
    'Audio', 'AudioContext', 'webkitAudioContext', 'Image', 'HTMLElement', 'Node',
    'parseInt', 'parseFloat', 'isNaN', 'isFinite', 'encodeURIComponent', 'decodeURIComponent',
    'encodeURI', 'decodeURI', 'atob', 'btoa', 'structuredClone',
    'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'requestAnimationFrame',
    'cancelAnimationFrame', 'queueMicrotask', 'fetch', 'alert', 'confirm', 'prompt',
    'getComputedStyle', 'matchMedia', 'scrollTo', 'open', 'close', 'postMessage',
    'window', 'document', 'navigator', 'location', 'history', 'console', 'performance',
    'localStorage', 'sessionStorage', 'indexedDB', 'crypto', 'speechSynthesis', 'screen',
    'chrome', 'browser', 'globalThis', 'self', 'React', 'ReactDOM', 'undefined', 'NaN', 'Infinity',
    // Project page globals loaded via <script> / app-bundle MODULES
    'EngineState', 'RequestShape', 'TranslationAPI', 'TranslationCore', 'WireFormat', 'SttState',
    'PageSettings', 'PageI18n', 'LearnAuth', 'LearnSync', 'LearnStore', 'LearnScheduler',
    'LearnRules', 'LearnTTS', 'LearnNotes', 'LearnBackup', 'LearnDrain', 'LearnSpeech',
    'LearnGrant', 'LearnDialog', 'LearnReview', 'LearnAlign', 'LearnExercisePack', 'LearnDriving',
    'LearnExercises', 'LearnModel', 'LearnChunk', 'LearnTranslateFill',
    'EngineTest', 'EngineFields', 'QuickSetup', 'SourcesView', 'AppLink', 'MTFeedback',
    'MTTelemetry', 'AsrEntry', 'DocStore', 'DocCore', 'DocReader', 'DocExport', 'DocView',
    'PdfJsLoader', 'NativeSpeech', 'NativeAudio', 'ListenCore', 'AppVault', 'AppQuickHost',
    'AppHandoff', 'AppTargetLang', 'AppSetupDone', 'AppSysSettings', 'AppSysBanner',
    'AppQuickSettings', 'AppFileExport', 'AppSecureStore', 'AppQuick', 'AppDocs', 'AppDriving',
    'DiagLog', 'OfflineVideoAsr', 'GrokStt', 'HandoffCore', 'HotkeyCore', 'ModelSources',
    'NowPlayingArt', 'MTCrash', 'MTCrashForward', 'WsTranscribe', 'FailSurface', 'LangDetect',
    'MediaFinder', 'MT_DEVICE_TTS_MODELS',
    ...Object.keys(require(path.join(ROOT, 'app/device-models.config.js'))),
  ]);

  function maskLiteralsAndComments(code) {
    let out = '';
    let i = 0;
    const n = code.length;
    const tplBraces = [];
    const prevNonWs = (str) => {
      for (let k = str.length - 1; k >= 0; k--) {
        if (!/\s/.test(str[k])) return str[k];
      }
      return '';
    };
    while (i < n) {
      const c = code[i];
      const next = code[i + 1];
      if (c === '/' && next === '/') {
        while (i < n && code[i] !== '\n') { out += ' '; i++; }
        continue;
      }
      if (c === '/' && next === '*') {
        out += '  '; i += 2;
        while (i < n && !(code[i] === '*' && code[i + 1] === '/')) {
          out += code[i] === '\n' ? '\n' : ' ';
          i++;
        }
        if (i < n) { out += '  '; i += 2; }
        continue;
      }
      if (c === "'" || c === '"') {
        const q = c; out += ' '; i++;
        while (i < n && code[i] !== q) {
          if (code[i] === '\\') { out += '  '; i += 2; continue; }
          out += code[i] === '\n' ? '\n' : ' ';
          i++;
        }
        if (i < n) { out += ' '; i++; }
        continue;
      }
      if (c === '`') {
        out += ' '; i++;
        while (i < n) {
          if (code[i] === '\\') { out += '  '; i += 2; continue; }
          if (code[i] === '`') { out += ' '; i++; break; }
          if (code[i] === '$' && code[i + 1] === '{') {
            out += '  '; i += 2;
            tplBraces.push(1);
            break;
          }
          out += code[i] === '\n' ? '\n' : ' ';
          i++;
        }
        continue;
      }
      if (c === '{' && tplBraces.length) {
        tplBraces[tplBraces.length - 1]++;
        out += c; i++; continue;
      }
      if (c === '}' && tplBraces.length) {
        tplBraces[tplBraces.length - 1]--;
        if (tplBraces[tplBraces.length - 1] === 0) {
          tplBraces.pop();
          out += ' '; i++;
          while (i < n) {
            if (code[i] === '\\') { out += '  '; i += 2; continue; }
            if (code[i] === '`') { out += ' '; i++; break; }
            if (code[i] === '$' && code[i + 1] === '{') {
              out += '  '; i += 2;
              tplBraces.push(1);
              break;
            }
            out += code[i] === '\n' ? '\n' : ' ';
            i++;
          }
          continue;
        }
        out += c; i++; continue;
      }
      if (c === '/' && next !== '/' && next !== '*') {
        const p = prevNonWs(out);
        if (!p || '(=,:[!&|?{};+-*%^~<>'.includes(p)) {
          out += ' '; i++;
          let inClass = false;
          while (i < n) {
            if (code[i] === '\\') { out += '  '; i += 2; continue; }
            if (code[i] === '[') { inClass = true; out += ' '; i++; continue; }
            if (code[i] === ']') { inClass = false; out += ' '; i++; continue; }
            if (code[i] === '/' && !inClass) { out += ' '; i++; break; }
            if (code[i] === '\n') break;
            out += ' '; i++;
          }
          continue;
        }
      }
      out += c; i++;
    }
    return out;
  }

  function collectDeclaredIdentifiers(maskedJs) {
    const decl = new Set();
    const add = (id) => { if (id && /^[A-Za-z_$][\w$]*$/.test(id) && !KEYWORDS.has(id)) decl.add(id); };

    for (const m of maskedJs.matchAll(/\bimport\s+([^;]+?)\s+from\b/g)) {
      const spec = m[1];
      for (const id of spec.matchAll(/\b(?:as\s+)?([A-Za-z_$][\w$]*)\b/g)) add(id[1]);
    }
    for (const m of maskedJs.matchAll(/\b(?:function\*?|class)\s+([A-Za-z_$][\w$]*)/g)) add(m[1]);
    for (const m of maskedJs.matchAll(/\b(?:const|let|var)\s+([\s\S]*?)(?==|;|\bin\b|\bof\b|\n)/g)) {
      const lhs = m[1];
      for (const id of lhs.matchAll(/\b([A-Za-z_$][\w$]*)\b/g)) add(id[1]);
    }
    for (const m of maskedJs.matchAll(/\(([^()]*)\)\s*(?:=>|\{)/g)) {
      for (const id of m[1].matchAll(/\b([A-Za-z_$][\w$]*)\b/g)) add(id[1]);
    }
    for (const m of maskedJs.matchAll(/\b([A-Za-z_$][\w$]*)\s*=>/g)) add(m[1]);
    for (const m of maskedJs.matchAll(/(?:^|[;{},]\s*)(?:async\s+)?([A-Za-z_$][\w$]*)\s*\([^()]*\)\s*\{/gm)) {
      add(m[1]);
    }
    return decl;
  }

  function findUndefinedCalls(jsxSource, filename) {
    const transformed = esbuild.transformSync(jsxSource, {
      loader: filename.endsWith('.jsx') ? 'jsx' : 'js',
      jsx: 'transform',
      jsxFactory: 'React.createElement',
      jsxFragment: 'React.Fragment',
    }).code;
    const masked = maskLiteralsAndComments(transformed);
    const declared = collectDeclaredIdentifiers(masked);
    const bad = [];
    const re = /\b([A-Za-z_$][\w$]*)\s*\(/g;
    let m;
    while ((m = re.exec(masked))) {
      const name = m[1];
      if (KEYWORDS.has(name) || GLOBALS.has(name) || declared.has(name)) continue;
      const before = masked.slice(Math.max(0, m.index - 20), m.index).trimEnd();
      if (before.endsWith('.') || before.endsWith('?.')) continue;
      if (/\bfunction\*?$/.test(before)) continue;
      const line = masked.slice(0, m.index).split('\n').length;
      bad.push(`${filename}:${line} calls undefined "${name}()"`);
    }
    return bad;
  }

  test('src/pages/*.jsx 与 src/app/*.jsx 无未声明的裸函数调用', () => {
    const targets = [];
    for (const dir of ['src/pages', 'src/app']) {
      const absDir = path.join(ROOT, dir);
      for (const ent of fs.readdirSync(absDir)) {
        if (!ent.endsWith('.jsx')) continue;
        targets.push(path.join(dir, ent));
      }
    }
    ok(targets.length >= 5, '应扫描到至少 5 个页面 JSX 文件');
    const allBad = [];
    for (const rel of targets) {
      const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
      allBad.push(...findUndefinedCalls(src, rel));
    }
    deepEq(allBad, [], '发现未定义的裸函数调用：\n  ' + allBad.join('\n  '));
  });

  test('证伪：注入 pre-fix options.jsx 的 `refreshGrant(true)` 时，门禁必红并点名 refreshGrant', () => {
    const optSrc = fs.readFileSync(path.join(ROOT, 'src/pages/options.jsx'), 'utf8');
    const broken = optSrc.replace('paintGrant({ force: true })', 'refreshGrant(true)');
    ok(broken !== optSrc, '前提：替换必须命中');
    const hits = findUndefinedCalls(broken, 'src/pages/options.jsx');
    ok(hits.some((h) => h.includes('refreshGrant')), '门禁必须抓住未定义调用 refreshGrant()，实际：' + hits.join(', '));
  });
});
