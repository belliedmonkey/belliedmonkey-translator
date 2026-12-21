// test/bel482-pstack-regressions.test.js — pstack (/correct + /tdd) BEL-482 回归门禁与行为链路套件。
//
// 遵循 pstack 三条纪律：
//   1. /correct（结构级门禁 + 历史故障证伪）：动态扫描 RequestShape / TranslationAPI 抛出的
//      每一个预检/翻译失败码，硬校验它们全部覆盖遥测注册表（translate_fail + engine_test +
//      events.gen.json）、EngineTest（TRACK_CODES + 本地化 reason）与 n26-session 即时停泵；
//      并用 1.23.4（a1cad5e7）真实漏网快照证明该门禁必红且点名缺失码。
//   2. /tdd（端到端行为回归，不测内部实现）：在一份共享存储 + 真实模块接线
//      （LearnGrant + QuickSetup + SettingsModel + EngineFieldsView + RequestShape +
//      TranslationAPI + LearnNotes + EngineTest + N26 + MTTelemetry）上跑通：
//      · 中国版 免费额度 → 切 DeepSeek（未换 key 拦+显提示+停泵+真实上报 → 粘贴 key 落盘后全链路通）
//      · 1.23.4 存量升级受害者复现（自愈前命中 key_owner_mismatch 即停 → 自愈后直打 DeepSeek 且不带 qwen-plus）
//      · 跨厂商切换 qwen → deepseek 未换 key（EngineTest 与 listenPass 同判 key_owner_mismatch、零外发、零假绿）

const fs = require('fs');
const path = require('path');
const { describe, test, ok, eq, rejects, loadModule, loadSrc } = require('./harness');
const { makeChrome } = require('./stubs');

const ROOT = path.join(__dirname, '..');
const WireFormat = require(path.join(ROOT, 'extension/content/wire-format.js'));
const telemetryCfg = require(path.join(ROOT, 'build/telemetry.config.js'));
const eventsGen = require(path.join(ROOT, 'supabase/functions/bt-ingest/events.gen.json'));

const t = (k, fb) => fb;

// ─── 动态提取源码里的运行时失败码（零手抄清单）────────────────────────────────
function extractPreflightCodes(requestShapeSrc) {
  const out = new Set();
  const re = /preflightError\(\s*['"]([a-z0-9_]+)['"]/g;
  let m;
  while ((m = re.exec(requestShapeSrc))) out.add(m[1]);
  return [...out].sort();
}

function extractTranslationApiCodes(translationApiSrc) {
  const out = new Set();
  const re = /\be(?:rr)?\.code\s*=\s*['"]([a-z0-9_]+)['"]/g;
  let m;
  while ((m = re.exec(translationApiSrc))) out.add(m[1]);
  return [...out].sort();
}

// 统一的合规审计函数 —— 既用来审计当前主干，也用 1.23.4 历史快照证伪它确实能抓出真实事故。
function auditRuntimeCodes({
  preflightCodes,
  apiCodes,
  tfWhitelist,
  etWhitelist,
  genTfWhitelist,
  genEtWhitelist,
  trackCodes,
  haltCodes,
  reasonFn,
  failSurfaceFn,
}) {
  const failures = [];
  for (const code of preflightCodes) {
    if (!tfWhitelist.includes(code)) failures.push(`translate_fail whitelist missing preflight code: ${code}`);
    if (!etWhitelist.includes(code)) failures.push(`engine_test whitelist missing preflight code: ${code}`);
    if (!genTfWhitelist.includes(code)) failures.push(`events.gen.json translate_fail missing: ${code}`);
    if (!genEtWhitelist.includes(code)) failures.push(`events.gen.json engine_test missing: ${code}`);
    if (!trackCodes.includes(code)) failures.push(`EngineTest TRACK_CODES missing: ${code}`);
    if (!haltCodes.includes(code)) failures.push(`n26 HALT_IMMEDIATE missing preflight code: ${code}`);
    const r = reasonFn({ code }, t);
    if (!r || r === '没通' || r === code) failures.push(`EngineTest.reason has no localized copy for: ${code}`);
    const s = failSurfaceFn(code, { t, region: 'cn' });
    if (!s || s.halt !== true || !s.primary || !s.primary.landing) {
      failures.push(`n26 failSurface missing actionable halt card for: ${code}`);
    }
  }
  for (const code of apiCodes) {
    if (!tfWhitelist.includes(code)) failures.push(`translate_fail whitelist missing TranslationAPI code: ${code}`);
    if (!genTfWhitelist.includes(code)) failures.push(`events.gen.json translate_fail missing TranslationAPI code: ${code}`);
  }
  return failures;
}

// ─── 1. pstack /correct 结构门禁 + 1.23.4 真实事故证伪 ────────────────────────
describe('pstack /correct — 运行时预检/翻译失败码与遥测/自检/停泵全链路完备性门禁', () => {
  const rsSrc = fs.readFileSync(path.join(ROOT, 'extension/content/request-shape.js'), 'utf8');
  const taSrc = fs.readFileSync(path.join(ROOT, 'extension/content/translation-api.js'), 'utf8');
  const etSrc = fs.readFileSync(path.join(ROOT, 'extension/learn/engine-test.js'), 'utf8');
  const settingsViewSrc = fs.readFileSync(path.join(ROOT, 'src/app/settings-view.jsx'), 'utf8');
  const optionsSrc = fs.readFileSync(path.join(ROOT, 'src/pages/options.jsx'), 'utf8');

  const preflightCodes = extractPreflightCodes(rsSrc);
  const apiCodes = extractTranslationApiCodes(taSrc);

  const etMod = loadModule('learn/engine-test.js', { window: {}, WireFormat }).EngineTest;
  const n26Mod = loadSrc('src/app/n26-session.js', 'N26').N26;

  const trackMatch = etSrc.match(/const TRACK_CODES\s*=\s*\[([\s\S]*?)\];/);
  const trackCodes = trackMatch
    ? [...trackMatch[1].matchAll(/['"]([a-z0-9_]+)['"]/g)].map((m) => m[1])
    : [];

  test('动态扫描器确实抓到 RequestShape 预检码与 TranslationAPI 失败码（防空扫假绿）', () => {
    ok(preflightCodes.length >= 4, '至少 4 个 preflightError 码，实际：' + preflightCodes.join(','));
    ok(preflightCodes.includes('key_owner_mismatch'));
    ok(preflightCodes.includes('grant_token_wrong_engine'));
    ok(apiCodes.includes('output_truncated'));
    ok(apiCodes.includes('reasoning_starved'));
    ok(trackCodes.length >= 20, 'TRACK_CODES 扫描失败');
  });

  test('当前主干：每个 RequestShape.preflightError 与 TranslationAPI 失败码全部闭环', () => {
    const errs = auditRuntimeCodes({
      preflightCodes,
      apiCodes,
      tfWhitelist: telemetryCfg.EVENTS.translate_fail.code,
      etWhitelist: telemetryCfg.EVENTS.engine_test.code,
      genTfWhitelist: eventsGen.events.translate_fail.code,
      genEtWhitelist: eventsGen.events.engine_test.code,
      trackCodes,
      haltCodes: n26Mod.HALT_IMMEDIATE,
      reasonFn: etMod.reason,
      failSurfaceFn: n26Mod.failSurface,
    });
    eq(errs.length, 0, '发现未闭环的失败码：\n  ' + errs.join('\n  '));
  });

  test('历史事故证伪：若退回 1.23.4（缺 5 个预检/截断码），门禁必红且点名全部缺失码', () => {
    const legacyOmitted = new Set([
      'key_owner_mismatch', 'grant_token_wrong_engine',
      'grant_token_wrong_endpoint', 'no_key_for_provider', 'output_truncated',
    ]);
    const strip = (arr) => arr.filter((c) => !legacyOmitted.has(c));
    const errs = auditRuntimeCodes({
      preflightCodes,
      apiCodes,
      tfWhitelist: strip(telemetryCfg.EVENTS.translate_fail.code),
      etWhitelist: strip(telemetryCfg.EVENTS.engine_test.code),
      genTfWhitelist: strip(eventsGen.events.translate_fail.code),
      genEtWhitelist: strip(eventsGen.events.engine_test.code),
      trackCodes: strip(trackCodes),
      haltCodes: strip(n26Mod.HALT_IMMEDIATE),
      reasonFn: etMod.reason,
      failSurfaceFn: n26Mod.failSurface,
    });
    ok(errs.length >= 20, '退回 1.23.4 必须爆出所有缺口，实际仅 ' + errs.length);
    for (const c of legacyOmitted) {
      ok(errs.some((line) => line.includes(c)), '门禁报告必须点名缺失码 ' + c);
    }
  });

  test('测试连接归属一致性门禁：App btn-test-notes 走 EngineTest.translation，btn-test-explain 与扩展 btnTestNotes 携带 *KeyOwner', () => {
    const notesBlock = settingsViewSrc.slice(
      settingsViewSrc.indexOf("$('btn-test-notes')"),
      settingsViewSrc.indexOf("$('btn-test-explain')")
    );
    ok(/EngineTest\.translation\(/.test(notesBlock),
      'App btn-test-notes 必须走 EngineTest.translation（读取 RequestShape.ownerOf(chat)），禁止绕过 apiKeyOwner');
    const explainBlock = settingsViewSrc.slice(
      settingsViewSrc.indexOf("$('btn-test-explain')"),
      settingsViewSrc.indexOf("$('btn-test-stt')")
    );
    ok(explainBlock.includes("'apiKeyOwner'") && explainBlock.includes("'notesKeyOwner'")
      && /EngineTest\.notes\(/.test(explainBlock),
      'App btn-test-explain 调 EngineTest.notes 前必须读取 apiKeyOwner 与 notesKeyOwner');
    ok(/EngineTest\.notes\(readSnapshot\(READ_KEYS\)/.test(optionsSrc),
      '扩展 options.jsx btnTestNotes 必须传入完整 READ_KEYS 快照（含 apiKeyOwner/notesKeyOwner）');
  });
});

// ─── 2. pstack /tdd 端到端行为回归（共享存储 + 真实模块 + 捕获出网请求）───────
describe('pstack /tdd — 中国版 免费额度 / 跨厂商 / 1.23.4 升级 端到端行为回归', () => {
  const CN_RELAY_BASE = 'https://cn-relay.example';
  const CN_PROVIDERS = [
    {
      id: 'deepseek', type: 'chat-compat', label: 'DeepSeek',
      defaultEndpoint: 'https://api.deepseek.com/v1/chat/completions',
      defaultModel: 'deepseek-v4-flash',
      needsKey: true, supportsKey: true, supportsBaseUrl: true, supportsModel: true,
      requiresEndpoint: false, grantOnly: false,
    },
    {
      id: 'qwen', type: 'chat-compat', label: 'Qwen',
      defaultEndpoint: 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions',
      defaultModel: 'qwen-plus',
      needsKey: true, supportsKey: true, supportsBaseUrl: true, supportsModel: true,
      requiresEndpoint: false, grantOnly: false,
    },
    {
      id: 'custom_chat', type: 'chat-compat', label: '自定义 · Chat Completions 格式',
      defaultEndpoint: null, placeholder: 'https://your-endpoint.example/v1/chat/completions',
      defaultModel: '',
      needsKey: true, supportsKey: true, supportsBaseUrl: true, supportsModel: true,
      requiresEndpoint: true, grantOnly: false,
    },
    {
      id: 'grant', type: 'chat-compat', label: '免费额度',
      defaultEndpoint: CN_RELAY_BASE + '/chat/completions',
      defaultModel: 'qwen-plus',
      needsKey: true, supportsKey: true, supportsBaseUrl: false, supportsModel: false,
      requiresEndpoint: false, grantOnly: true,
    },
  ];

  // 最小化 DOM 桩，足够驱动真实 engine-fields-view.jsx 渲染与下拉切换事件。
  function makeTinyDom() {
    function makeNode(tag) {
      const listeners = {};
      const node = {
        tagName: String(tag || 'div').toUpperCase(),
        id: '', className: '', type: '', value: '', textContent: '',
        placeholder: '', hidden: false, disabled: false,
        dataset: {}, style: {}, children: [], options: [],
        ownerDocument: null,
        setAttribute(k, v) { this[k] = v; },
        append(...kids) {
          for (const k of kids) {
            if (!k) continue;
            this.children.push(k);
            if (this.tagName === 'SELECT' && k.tagName === 'OPTION') this.options.push(k);
            k.parentNode = this;
          }
        },
        appendChild(k) { this.append(k); return k; },
        addEventListener(ev, fn) { (listeners[ev] = listeners[ev] || []).push(fn); },
        dispatchEvent(ev) {
          const name = typeof ev === 'string' ? ev : ev.type;
          for (const fn of listeners[name] || []) fn(typeof ev === 'string' ? { type: ev, target: this } : ev);
        },
        querySelector(sel) {
          const id = sel.startsWith('#') ? sel.slice(1) : null;
          const walk = (n) => {
            if (id && n.id === id) return n;
            for (const c of n.children || []) {
              const hit = walk(c);
              if (hit) return hit;
            }
            return null;
          };
          return walk(this);
        },
      };
      node.ownerDocument = doc;
      return node;
    }
    const doc = {
      head: { append() {}, appendChild() {} },
      getElementById() { return null; },
      createElement: (tag) => makeNode(tag),
      createElementNS: (_ns, tag) => makeNode(tag),
    };
    return { doc, root: makeNode('div') };
  }

  function createRuntime(seed = {}) {
    const chrome = makeChrome({ store: Object.assign({}, seed) });
    const requests = [];
    const window = {
      MT_FLAVOR: 'china',
      MT_VERSION: '1.25.0',
      MT_PROVIDERS: CN_PROVIDERS,
      MT_TTS_ENGINES: [],
      MT_STT_ENGINES: [],
      MT_GRANT: {
        vendor: 'qwen', vendorLabel: 'Qwen', limitUsd: 0.2,
        claimUrl: 'https://cn-backend.example/functions/v1/bt-grant',
        models: { chat: 'qwen-plus' },
      },
      MT_TELEMETRY: {
        url: 'https://cn-backend.example/functions/v1/bt-ingest',
        spec: eventsGen,
        allowAutomation: true,
      },
    };
    const fakeFetch = async (url, opts) => {
      const body = opts && opts.body ? JSON.parse(opts.body) : null;
      requests.push({ url: String(url), headers: (opts && opts.headers) || {}, body });
      // 模拟真实 DeepSeek / Qwen 后端：若发错模型名 qwen-plus 到 DeepSeek 则返回 400！
      if (String(url).includes('api.deepseek.com') && body && body.model === 'qwen-plus') {
        return {
          ok: false, status: 400, headers: new Map(),
          text: async () => JSON.stringify({ error: { message: 'Model Not Exist: qwen-plus' } }),
          json: async () => ({ error: { message: 'Model Not Exist: qwen-plus' } }),
        };
      }
      const reply = '你好，世界。';
      const payload = { choices: [{ message: { content: reply }, finish_reason: 'stop' }] };
      return {
        ok: true, status: 200, headers: new Map(),
        text: async () => JSON.stringify(payload),
        json: async () => payload,
      };
    };

    const telCtx = loadModule('learn/telemetry.js', {
      window, chrome, navigator: { userAgent: 'iPhone' }, fetch: fakeFetch,
    });
    const MTTelemetry = telCtx.MTTelemetry;
    const grantMod = loadSrc('src/shared/grant.js', 'LearnGrant', { window, chrome, WireFormat }).LearnGrant;
    const settingsMod = loadSrc('src/app/settings-model.js', 'Settings', {
      window, chrome, LearnGrant: grantMod,
      ListenCore: { baseCode: (x) => String(x || '').split('-')[0] },
    }).Settings;
    const efView = loadSrc('src/shared/engine-fields-view.jsx', 'EngineFieldsView', {
      window, chrome,
    }).EngineFieldsView;
    const n26 = loadSrc('src/app/n26-session.js', 'N26').N26;
    const pipeCtx = loadModule([
      'translation-core.js', 'engine-state.js', 'request-shape.js',
      'translation-api.js', 'learn/notes.js', 'learn/engine-test.js',
    ], {
      window, chrome, WireFormat, AbortController, URLSearchParams,
      fetch: fakeFetch, MTTelemetry,
    });

    return {
      chrome, store: chrome._store, requests, window,
      MTTelemetry, LearnGrant: grantMod, Settings: settingsMod,
      EngineFieldsView: efView, N26: n26,
      RequestShape: pipeCtx.RequestShape,
      TranslationAPI: pipeCtx.TranslationAPI,
      LearnNotes: pipeCtx.LearnNotes,
      EngineTest: pipeCtx.EngineTest,
    };
  }

  test('行为链路 1：中国版免费额度 → 切 DeepSeek 未换 key 即时拦+提示+停泵+真上报 → 存 DeepSeek key 后全链路翻译成功', async () => {
    const rt = createRuntime({ ownerFix257: true });

    // ① 领取中国版免费额度（写入 bmg_ + apiKeyOwner=grant + apiModel=qwen-plus）
    const grantPlan = rt.LearnGrant.plan(
      { token: 'bmg_cn_live_grant_token_1234', limitUsd: 0.2, spentUsd: 0 },
      rt.store,
      { providers: CN_PROVIDERS, tts: [], stt: [] },
      { overwrite: true }
    );
    await rt.Settings.applyQuickSetup(grantPlan);
    eq(rt.store.provider, 'grant');
    eq(rt.store.apiKeyOwner, 'grant');
    eq(rt.store.apiModel, 'qwen-plus');

    // ② 打开设置页渲染翻译引擎孤岛，并模拟用户把下拉从 grant 切到 deepseek（但还没换 key）
    const { doc, root } = makeTinyDom();
    const handle = rt.EngineFieldsView.render(root, {
      slot: 'notes',
      storageKeys: { engine: 'provider', key: 'apiKey', owner: 'apiKeyOwner', baseUrl: 'apiBaseUrl', model: 'apiModel' },
      ids: { engine: 'notes-provider', key: 'notes-api-key', baseUrl: 'notes-base-url', model: 'notes-model' },
      entries: CN_PROVIDERS,
      values: Object.assign({}, rt.store),
      t,
    });
    handle.select.value = 'deepseek';
    handle.select.dispatchEvent('change');
    // BEL-380：换引擎立即清掉 qwen-plus；BEL-482：立即露出 bmg_ 内联红字提示
    eq(handle.rows.model.input.value, '', '换引擎后模型框必须清掉 qwen-plus');
    const hintEl = root.querySelector('#notes-api-key-mismatch');
    ok(hintEl && !hintEl.hidden && hintEl.textContent.includes('免费额度令牌'),
      '切到 deepseek 但仍是 bmg_ 时应立即露出内联防呆提示');

    // 按 App saveNotesCfg({ updateOwner: false }) 落盘引擎与清空后的模型（保留 apiKeyOwner='grant'）
    await rt.Settings.set({
      provider: 'deepseek',
      apiKey: handle.rows.key.input.value,
      apiBaseUrl: '',
      apiModel: handle.rows.model.input.value,
    });
    await rt.RequestShape.refresh();

    // ③ 此时点「测试连接」与进「实时字幕」必须同口径拦截 grant_token_wrong_engine（零外发、零假绿）
    const etErr = await rejects(() => rt.EngineTest.translation({
      provider: rt.store.provider,
      apiKey: rt.store.apiKey,
      baseUrl: rt.store.apiBaseUrl,
      model: rt.store.apiModel,
      surface: 'setup_fields',
    }));
    eq(etErr.code, 'grant_token_wrong_engine');

    const lpErr = await rejects(() => rt.TranslationAPI.listenPass(
      { system: 'Translate into zh-CN.', user: 'Hello world.' },
      rt.store.provider, rt.store.apiKey, rt.store.apiBaseUrl, rt.store.apiModel
    ));
    eq(lpErr.code, 'grant_token_wrong_engine');
    eq(rt.requests.length, 0, '本地预检失败绝不能发任何网络请求');

    // n26-session 一次即停并给出指向 notes-provider + grant-card 的停机卡
    const halt = rt.N26.createHalt();
    const snap = halt.noteFailure(lpErr);
    eq(snap.halted, true);
    eq(snap.code, 'grant_token_wrong_engine');
    const card = rt.N26.failSurface(lpErr.code, { t, region: 'cn' });
    eq(card.primary.landing, 'notes-provider');
    eq(card.secondary.landing, 'grant-card');

    // 遥测队列同时保留真实的 translate_fail.code 与 engine_test.code（不丢、不折 other）
    await rt.MTTelemetry.track('translate_fail', {
      provider: 'deepseek', kind: 'subtitle', code: lpErr.code, status: 0, route: '',
    });
    const queued = rt.store['tm:queue'] || [];
    const etRow = queued.find((e) => e.name === 'engine_test');
    const tfRow = queued.find((e) => e.name === 'translate_fail');
    ok(etRow && etRow.props.code === 'grant_token_wrong_engine', 'engine_test 必须记真实码而非 other');
    ok(tfRow && tfRow.props.code === 'grant_token_wrong_engine', 'translate_fail 必须记真实码而非被剥离');

    // ④ 用户粘贴自己的 DeepSeek Key 并保存（saveModelKey + setKeyOwner）
    const saved = await rt.Settings.saveModelKey({
      provider: 'deepseek', apiKey: 'sk-deepseek-user-real', apiBaseUrl: '', apiModel: '',
    }, 'apiKey', 'sk-deepseek-user-real', 'deepseek');
    handle.rows.key.input.value = 'sk-deepseek-user-real';
    handle.setKeyOwner(saved.apiKeyOwner, 'sk-deepseek-user-real');
    eq(hintEl.hidden, true, '保存当前引擎 Key 后内联防呆提示必须立即消失');
    eq(rt.store.apiKeyOwner, 'deepseek');

    await rt.RequestShape.refresh();
    const out = await rt.TranslationAPI.listenPass(
      { system: 'Translate into zh-CN.', user: 'Hello world.' },
      rt.store.provider, rt.store.apiKey, rt.store.apiBaseUrl, rt.store.apiModel
    );
    eq(out, '你好，世界。');
    eq(rt.requests.length, 1);
    eq(rt.requests[0].url, 'https://api.deepseek.com/v1/chat/completions');
    eq(rt.requests[0].body.model, 'deepseek-v4-flash', '必须发 DeepSeek 默认模型，绝不能残留 qwen-plus');
    eq(rt.requests[0].headers.Authorization, 'Bearer sk-deepseek-user-real');
  });

  test('行为链路 2：1.23.4 中国版存量升级受害者完整复现（自愈前命中即停 → 自愈后直连 DeepSeek 译文成功 + 幂等）', async () => {
    // 精确复现 1.23.4 受害设备存储：ownerFix257 已为 true，但 apiKeyOwner=grant 且 apiModel=qwen-plus
    const rt = createRuntime({
      ownerFix257: true,
      provider: 'deepseek',
      apiKey: 'sk-deepseek-1234-victim',
      apiKeyOwner: 'grant',
      apiBaseUrl: '',
      apiModel: 'qwen-plus',
    });

    // 自愈前：复现 1.23.4 故障（现在不再静默，而是明确抛 key_owner_mismatch 并触发停泵）
    await rt.RequestShape.refresh();
    const beforeErr = await rejects(() => rt.TranslationAPI.listenPass(
      { system: 'Translate into zh-CN.', user: 'Good morning.' },
      rt.store.provider, rt.store.apiKey, rt.store.apiBaseUrl, rt.store.apiModel
    ));
    eq(beforeErr.code, 'key_owner_mismatch');
    eq(rt.requests.length, 0);
    eq(rt.N26.createHalt().noteFailure(beforeErr).halted, true);

    // 启动运行幂等自愈
    eq(await rt.Settings.correctKeyOwners(), true, '首次启动必须治愈 1.23.4 遗留坏态');
    eq(rt.store.apiKeyOwner, '');
    eq(rt.store.apiModel, '');
    eq(rt.store.apiKey, 'sk-deepseek-1234-victim', '绝不改动用户自带 Key');

    // 自愈后：实时字幕直接打通 DeepSeek 且不带 qwen-plus（否则 mock DeepSeek 会返回 400）
    await rt.RequestShape.refresh();
    const translated = await rt.TranslationAPI.listenPass(
      { system: 'Translate into zh-CN.', user: 'Good morning.' },
      rt.store.provider, rt.store.apiKey, rt.store.apiBaseUrl, rt.store.apiModel
    );
    eq(translated, '你好，世界。');
    eq(rt.requests.length, 1);
    eq(rt.requests[0].url, 'https://api.deepseek.com/v1/chat/completions');
    eq(rt.requests[0].body.model, 'deepseek-v4-flash');

    // 再次启动严格幂等
    eq(await rt.Settings.correctKeyOwners(), false, '治愈后再次启动必须 no-op');
  });

  test('行为链路 3：跨厂商切换 qwen → deepseek 未换 key 时 EngineTest.notes 与 listenPass 同口径拦下且零泄漏', async () => {
    const rt = createRuntime({ ownerFix257: true });
    await rt.Settings.saveModelKey({
      provider: 'qwen', apiKey: 'sk-qwen-secret-key', apiBaseUrl: '', apiModel: '',
    }, 'apiKey', 'sk-qwen-secret-key', 'qwen');

    // 仅切引擎到 deepseek，不改 key（模拟用户忘了换 key）
    const { root } = makeTinyDom();
    const handle = rt.EngineFieldsView.render(root, {
      slot: 'notes',
      storageKeys: { engine: 'provider', key: 'apiKey', owner: 'apiKeyOwner', baseUrl: 'apiBaseUrl', model: 'apiModel' },
      ids: { engine: 'notes-provider', key: 'notes-api-key', baseUrl: 'notes-base-url', model: 'notes-model' },
      entries: CN_PROVIDERS,
      values: Object.assign({}, rt.store),
      t,
    });
    handle.select.value = 'deepseek';
    handle.select.dispatchEvent('change');
    const hintEl = root.querySelector('#notes-api-key-mismatch');
    ok(hintEl && !hintEl.hidden && hintEl.textContent.includes('归属其他引擎'),
      '跨厂商未换 key 必须立即显示异厂商归属提示');

    await rt.Settings.set({ provider: 'deepseek', apiBaseUrl: '', apiModel: '' });
    await rt.RequestShape.refresh();

    // 关键一致性断言：EngineTest.notes（携带存储 apiKeyOwner）与 TranslationAPI.listenPass 必须同抛 key_owner_mismatch
    const notesErr = await rejects(() => rt.EngineTest.notes({
      provider: rt.store.provider,
      apiKey: rt.store.apiKey,
      apiKeyOwner: rt.store.apiKeyOwner,
      apiBaseUrl: rt.store.apiBaseUrl,
      apiModel: rt.store.apiModel,
    }, 'setup_fields'));
    eq(notesErr.code, 'key_owner_mismatch');

    const liveErr = await rejects(() => rt.TranslationAPI.listenPass(
      { system: 'Translate into zh-CN.', user: 'How are you?' },
      rt.store.provider, rt.store.apiKey, rt.store.apiBaseUrl, rt.store.apiModel
    ));
    eq(liveErr.code, 'key_owner_mismatch');
    eq(rt.requests.length, 0, 'qwen 的 key 绝不能发往 api.deepseek.com');
  });
});
