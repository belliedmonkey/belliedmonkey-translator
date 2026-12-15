// test/settings-parity.test.js — Wave 1 Track 1 双端设置页最大化统一门禁
// （BEL-357 / BEL-349 / BEL-358 / BEL-359 / BEL-360，docs/domain-design.md §10.10）。
//
// 钉住七条跨宿主不变量：
//   1. SettingsStore.has(key) 精确区分「存储真实落键」与「schema 默认兜底」；纯 JS 零 React。
//   2. SETTINGS_SCHEMA 双端收敛：3A 彻底移除 learnReviewRemind；3D 移除 reqCustomParams UI；
//      docPrefetch / 6 项 req* / ttsRate / targetLang 同时覆盖 options 与 app。
//   3. 单源共享组件（SettingsShell / AdvancedParams / CorpusDataSection / engine-fields-view /
//      grant-view / grant / account-cleanup）被两端同源 import，App 废除自绘 renderQuotaCard，
//      全域零 window.confirm，零裸 hex。
//   4. BEL-349：5 态引擎摘要（测试失败 / 免费额度 / 一键已配 / 分项已配 / 未配置）准确区分，
//      进引擎页绝不静默覆写 optDetailMode；两端引擎自检统一走 EngineTest.translation + surface:'setup_fields'，
//      扩展 TTS 试听先 saveNow() 并写独立 #test-tts-note。
//   5. BEL-358：6 项结构化高级参数（零 #adv-custom JSON 框）镜像至 vault-mirror.js 与 ExtVault.swift。
//   6. BEL-360：App settings-model / settings-view 经 SettingsStore 读写并透传 ok:false 读失败告警。
//   7. QuickSetup {ok, data} 契约与 *KeyOwner 跨厂隔离不回潮。
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { describe, test, ok, eq, deepEq, loadSrc } = require('./harness');
const { stripComments } = require('./lib/strip-comments');

const ROOT = path.join(__dirname, '..');
const exists = (p) => fs.existsSync(path.join(ROOT, p));
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

function bootStore({ initial = {}, readFail = null, write } = {}) {
  const store = Object.assign({}, initial);
  const listeners = [];
  const ps = {
    read: async (keys) => (readFail
      ? { ok: false, error: readFail }
      : { ok: true, data: Object.fromEntries(keys.filter((k) => k in store).map((k) => [k, store[k]])) }),
    write: write || (async (patch) => { Object.assign(store, patch); return { ok: true }; }),
  };
  const ctx = loadSrc('src/store/settings-store.js', 'SettingsStore', {
    PageSettings: ps,
    chrome: { storage: { onChanged: { addListener: (fn) => listeners.push(fn) } } },
  });
  return {
    S: ctx.SettingsStore,
    store,
    emit: (changes, area) => { for (const fn of listeners) fn(changes, area || 'local'); },
  };
}

describe('BEL-360 — SettingsStore.has(key) 与 schema 双端收敛', () => {
  test('SettingsStore.has(key) 精确区分缺键（默认兜底）与真实落键，且写失败回滚/删键后归 false', async () => {
    const { S, emit } = bootStore({ initial: { provider: 'deepseek' } });
    eq(typeof S.has, 'function', 'SettingsStore 必须导出 has(key)');
    await S.init(['provider', 'targetLang', 'uiLang']);
    eq(S.has('provider'), true, '存储里存在的键 has() 必须为 true');
    eq(S.has('targetLang'), false, '存储里缺席的键 has() 必须为 false');
    eq(S.get('targetLang'), 'zh-CN', 'get() 仍返回 schema 默认');

    await S.set('targetLang', 'ja');
    eq(S.has('targetLang'), true, '写入后 has() 为 true');

    emit({ targetLang: { oldValue: 'ja', newValue: undefined } });
    eq(S.has('targetLang'), false, '外部删键后 has() 回到 false');

    // 写失败回滚：原本缺席的键回滚后 has() 必须回到 false
    const fail = bootStore({ write: async () => ({ ok: false, error: 'quota' }) });
    await fail.S.init(['reqMaxTokens']);
    eq(fail.S.has('reqMaxTokens'), false);
    const r = await fail.S.set('reqMaxTokens', 4096);
    eq(r.ok, false);
    eq(fail.S.has('reqMaxTokens'), false, '写失败回滚后不得残留假键');
  });

  test('SETTINGS_SCHEMA：3A 删除 learnReviewRemind；3D 下线 reqCustomParams UI；核心键双端对齐', () => {
    const S = loadSrc('src/store/schema.js', 'SETTINGS_SCHEMA', { MT_PALETTE: {} }).SETTINGS_SCHEMA;
    eq('learnReviewRemind' in S.spec, false, '3A：learnReviewRemind 必须从 schema 删除');
    const opt = new Set(S.keysFor('options'));
    const app = new Set(S.keysFor('app'));
    eq(opt.has('reqCustomParams'), false, '3D：options 面不得再暴露 reqCustomParams');
    eq(app.has('reqCustomParams'), false, '3D：app 面不得暴露 reqCustomParams');
    for (const k of [
      'docPrefetch',
      'reqTranslationReasoning', 'reqMaxTokens', 'reqTranslationPrompt',
      'reqTemperature', 'reqTimeoutSec', 'reqConcurrency',
      'ttsRate', 'targetLang',
    ]) {
      ok(opt.has(k), `options 面缺少 ${k}`);
      ok(app.has(k), `app 面缺少 ${k}`);
    }
  });

  test('App settings-model 与 settings-view 接入 SettingsStore，且透传读失败告警', () => {
    const modelSrc = stripComments(read('src/app/settings-model.js'));
    const viewSrc = stripComments(read('src/app/settings-view.jsx'));
    ok(/from\s+['"]\.\.\/store\/settings-store\.js['"]/.test(modelSrc),
      'settings-model.js 必须 import SettingsStore');
    ok(/SettingsStore\.(init|get|has|set|setMany)/.test(modelSrc),
      'settings-model.js 必须经 SettingsStore 读写 schema 键');
    ok(/settings_read_failed/.test(viewSrc),
      'settings-view.jsx 必须在 status===error 时展示读失败告警条');
  });
});

describe('BEL-357 / §10.10 — 共享设置组件单源收口与零分叉', () => {
  const REQUIRED_SHARED = [
    'src/shared/settings/SettingsShell.jsx',
    'src/shared/settings/AdvancedParams.jsx',
    'src/shared/settings/CorpusDataSection.jsx',
    'src/shared/engine-fields-view.jsx',
    'src/shared/grant-view.jsx',
    'src/shared/grant.js',
    'src/shared/account-cleanup.js',
  ];

  test('7 个共享模块文件全部就位，旧 src/pages/engine-fields-view.jsx 已迁移下线', () => {
    for (const f of REQUIRED_SHARED) ok(exists(f), '缺少共享模块：' + f);
    eq(exists('src/pages/engine-fields-view.jsx'), false,
      'src/pages/engine-fields-view.jsx 应已迁至 src/shared/engine-fields-view.jsx，不留双份');
  });

  test('options.jsx 与 settings-view.jsx 双端同源 import，App 废除自绘 renderQuotaCard', () => {
    const opt = stripComments(read('src/pages/options.jsx'));
    const app = stripComments(read('src/app/settings-view.jsx'));
    for (const needle of [
      'shared/settings/SettingsShell.jsx',
      'shared/settings/AdvancedParams.jsx',
      'shared/settings/CorpusDataSection.jsx',
      'shared/engine-fields-view.jsx',
      'shared/grant-view.jsx',
    ]) {
      ok(opt.includes(needle), `options.jsx 没 import ${needle}`);
      ok(app.includes(needle), `settings-view.jsx 没 import ${needle}`);
    }
    ok(!/function renderQuotaCard\s*\(/.test(app),
      'App settings-view.jsx 必须废除重复的 renderQuotaCard()，统一使用 shared/grant-view.jsx');
    ok(!/\bwindow\.confirm\s*\(/.test(opt), 'options.jsx 禁止 window.confirm');
    ok(!/\bwindow\.confirm\s*\(/.test(app), 'settings-view.jsx 禁止 window.confirm');
    for (const f of [
      'src/shared/settings/SettingsShell.jsx',
      'src/shared/settings/AdvancedParams.jsx',
      'src/shared/settings/CorpusDataSection.jsx',
    ]) {
      const src = stripComments(read(f));
      ok(!/\bwindow\.confirm\s*\(/.test(src), `${f} 禁止 window.confirm`);
      ok(!/#[0-9a-fA-F]{3,6}\b/.test(src), `${f} 出现裸 hex 颜色，必须 100% 走 Organic CSS token`);
    }
  });

  test('3A 与 3D 清理彻底：两端无 #review-remind 与 #adv-custom 输入框', () => {
    for (const f of [
      'src/pages/options.jsx',
      'src/app/settings-view.jsx',
      'src/shared/settings/AdvancedParams.jsx',
    ]) {
      const src = stripComments(read(f));
      ok(!/review-remind|learnReviewRemind/.test(src), `${f} 仍残留 3A 死控件 review-remind`);
      ok(!/id="adv-custom"|advCustomInput|advCustomBlur/.test(src),
        `${f} 仍残留 3D 原始 JSON 输入框 #adv-custom`);
    }
  });

  test('esbuild metafile 对账门：App 与 Extension options 同源打入全部 7 个共享设置模块', () => {
    const { checkSharedParity } = require('../build/run-esbuild.js');
    const { ENTRIES } = require('../build/ui-entries.config.js');
    const { APP_ENTRY } = require('../build/app-bundle.js');
    const res = checkSharedParity({ appEntry: APP_ENTRY, entries: ENTRIES });
    for (const f of REQUIRED_SHARED) {
      ok(res.app.includes(f), `App bundle metafile 缺少 ${f}`);
      ok(res.ext.includes(f), `Extension bundle metafile 缺少 ${f}`);
    }
  });
});

describe('BEL-349 — 引擎摘要 5 态准确、不静默改写 optDetailMode、统一 EngineTest', () => {
  test('engineSummaryStatus 准确区分：测试失败 / 免费额度 / 一键已配 / 分项已配 / 未配置', () => {
    const EF = loadSrc('src/shared/engine-fields.js', 'EngineFields').EngineFields;
    eq(typeof EF.engineSummaryStatus, 'function', 'engine-fields.js 必须导出 engineSummaryStatus');
    const t = (k, fb) => fb;

    // 1. 最近连接测试失败优先警示
    const failed = EF.engineSummaryStatus({ provider: 'deepseek', apiKey: 'sk-x' }, {
      t, lastTestFailed: true, grantActive: false, quickRep: null, needsSetup: false,
    });
    eq(failed.kind, 'test_failed');
    ok(/连接测试失败/.test(failed.text), '失败态文案不对：' + failed.text);

    // 2. 免费额度在用（含余额）
    const grant = EF.engineSummaryStatus({ provider: 'grant', apiKey: 'bmg_xxx' }, {
      t, lastTestFailed: false, grantActive: true, grantLeftUsd: 0.14, quickRep: null, needsSetup: false,
    });
    eq(grant.kind, 'grant');
    ok(/免费额度/.test(grant.text) && /\$0\.14/.test(grant.text), '额度态文案不对：' + grant.text);

    // 3. 一键已配
    const quick = EF.engineSummaryStatus({ provider: 'deepseek', apiKey: 'sk-x' }, {
      t, lastTestFailed: false, grantActive: false,
      quickRep: { host: 'deepseek', chat: { id: 'deepseek', label: 'DeepSeek' } },
      needsSetup: false,
    });
    eq(quick.kind, 'quick');
    ok(/DeepSeek/.test(quick.text) && /一键已配/.test(quick.text), '一键态文案不对：' + quick.text);

    // 4. 分项已配
    const detail = EF.engineSummaryStatus({ provider: 'deepseek', apiKey: 'sk-x' }, {
      t, lastTestFailed: false, grantActive: false, quickRep: null, needsSetup: false,
    });
    eq(detail.kind, 'detail');
    eq(detail.text, '分项已配');

    // 5. 未配置
    const none = EF.engineSummaryStatus({ provider: 'deepseek', apiKey: '' }, {
      t, lastTestFailed: false, grantActive: false, quickRep: null, needsSetup: true,
    });
    eq(none.kind, 'none');
    eq(none.text, '未配置');
  });

  test('App openEngine() 不得静默覆写 optDetailMode（不调 setDetailFn(true)）', () => {
    const viewSrc = stripComments(read('src/app/settings-view.jsx'));
    const start = viewSrc.indexOf('function openEngine()');
    ok(start >= 0, '找不到 openEngine()');
    const body = viewSrc.slice(start, viewSrc.indexOf('}', start) + 1);
    ok(!/setDetailFn\s*\(\s*true/.test(body),
      'BEL-349：进入引擎页绝不能静默 setDetailFn(true) 覆写 optDetailMode：' + body);
  });

  test('App 翻译引擎自检改走真实 EngineTest.translation + surface:"setup_fields"；扩展 TTS 试听先 saveNow() 并写独立 #test-tts-note', () => {
    const appSrc = stripComments(read('src/app/settings-view.jsx'));
    const optSrc = stripComments(read('src/pages/options.jsx'));
    ok(/EngineTest\.translation\(\{[\s\S]{0,400}surface:\s*'setup_fields'/.test(appSrc),
      'App 引擎自检必须走真实 EngineTest.translation 且带 surface:"setup_fields"');
    ok(/surface:\s*'setup_fields'/.test(optSrc),
      'Extension 引擎自检必须带 surface:"setup_fields"');

    const ttsStart = optSrc.indexOf('const btnTtsTest =');
    ok(ttsStart >= 0, 'options.jsx 找不到 btnTtsTest');
    const ttsBody = optSrc.slice(ttsStart, optSrc.indexOf('const btnClearTts =', ttsStart));
    ok(/await saveNow\(\)/.test(ttsBody), '扩展 TTS 试听前必须先 await saveNow()');
    ok(/test-tts-note|setTestTtsNote/.test(ttsBody), '扩展 TTS 试听必须写独立的 #test-tts-note，不污染缓存行');
    ok(/id="test-tts-note"/.test(optSrc), 'options.jsx 缺少独立 #test-tts-note 元素');
  });
});

describe('BEL-358 — iOS vault-mirror.js 与 ExtVault.swift 4 项高级参数镜像一致', () => {
  const FOUR = ['reqTranslationReasoning', 'reqMaxTokens', 'reqTranslationPrompt', 'reqTemperature'];

  test('app/vault-mirror.js NON_SECRET / READ / snapshot 完整镜像 4 项高级参数', () => {
    const ctx = {
      console,
      MT_PROVIDERS: [{ id: 'deepseek', needsKey: true }],
      chrome: { storage: { local: { get: (k, cb) => cb({}), set: (o, cb) => cb() }, onChanged: { addListener() {} } } },
    };
    ctx.window = ctx;
    vm.createContext(ctx);
    for (const rel of ['extension/content/engine-state.js', 'extension/learn/notes.js', 'app/vault-mirror.js']) {
      vm.runInContext(read(rel), ctx, { filename: rel });
    }
    const V = ctx.AppVault;
    for (const k of FOUR) {
      ok(V.NON_SECRET.includes(k), `vault-mirror NON_SECRET 缺少 ${k}`);
      ok(V.READ.includes(k), `vault-mirror READ 缺少 ${k}`);
    }
    const snap = V.snapshot({
      provider: 'deepseek', apiKey: 'sk-test',
      reqTranslationReasoning: 'on',
      reqMaxTokens: 4096,
      reqTranslationPrompt: 'Keep Ada untouched.',
      reqTemperature: 0.4,
    });
    eq(snap.nonSecret.reqTranslationReasoning, 'on');
    eq(snap.nonSecret.reqMaxTokens, 4096);
    eq(snap.nonSecret.reqTranslationPrompt, 'Keep Ada untouched.');
    eq(snap.nonSecret.reqTemperature, 0.4);
  });

  test('app/native/translate-ext/ExtVault.swift 读取全部 4 项高级参数进 seed', () => {
    const swift = read('app/native/translate-ext/ExtVault.swift');
    for (const k of FOUR) {
      ok(swift.includes(`"${k}"`), `ExtVault.swift 未镜像 ${k}`);
    }
  });
});

describe('BEL-371 / §10.10.1 — 共享样式单源、暖棕黑 A2、方案 A 面包屑/互斥与 4 槽/bmg_ A3', () => {
  test('CSS 单源对账：src/shared/settings/settings.css 存在、零裸 hex，且同时拼入扩展与 App 产物', () => {
    ok(exists('src/shared/settings/settings.css'), '缺少共享样式单源 src/shared/settings/settings.css');
    const sharedCss = stripComments(read('src/shared/settings/settings.css'));
    ok(!/#[0-9a-fA-F]{3,6}\b/.test(sharedCss),
      'src/shared/settings/settings.css 禁止出现裸 hex，必须 100% 走 Organic CSS 变量');
    const buildJs = read('build.js');
    const appBundleJs = read('build/app-bundle.js');
    ok(buildJs.includes("src/shared/settings/settings.css") || buildJs.includes("'src', 'shared', 'settings', 'settings.css'"),
      'build.js 未将 src/shared/settings/settings.css 拼入扩展 options.css');
    ok(appBundleJs.includes("src/shared/settings/settings.css") || appBundleJs.includes("'src', 'shared', 'settings', 'settings.css'"),
      'build/app-bundle.js 未将 src/shared/settings/settings.css 拼入 App Style.css');
    ok(buildJs.includes('warmDarkTokensCss'), 'build.js 未向扩展 options.css 注入暖棕黑深色 token（A2）');
    ok(appBundleJs.includes('warmDarkTokensCss'), 'build/app-bundle.js 未向 App Style.css 注入暖棕黑深色 token（A2）');
  });

  test('A1 + A4：双端宽屏默认落 sec-engines、带共享面包屑 #settings-wide-crumb、扩展 byo 就地切换不外跳', () => {
    const shell = stripComments(read('src/shared/settings/SettingsShell.jsx'));
    const opt = stripComments(read('src/pages/options.jsx'));
    const app = stripComments(read('src/app/settings-view.jsx'));
    ok(/id="settings-wide-crumb"/.test(shell) && /id="settings-wide-crumb-back"/.test(shell),
      'SettingsShell 缺少共享宽屏面包屑 #settings-wide-crumb');
    ok(/wideBackLabel=/.test(opt) && /wideBackLabel=/.test(app),
      '双端未向 SettingsShell 传入 wideBackLabel');
    ok(/setKeyMode\(true\)/.test(opt) && /id="quick-switch-free"/.test(opt),
      '扩展端未实现 GrantCard / QuickSetup 互斥切换与返回免费额度');
    ok(!/id="tts-card"\s+hidden=\{!detail\}/.test(opt) && !/id="stt-card"\s+hidden=\{!detail\}/.test(opt),
      '扩展端朗读/转写卡不应再受 !detail 门控隐藏');
    ok(/quick:\s*!!\(\$\('g-quick'\)/.test(app) && /if \(auxRows\.quick\)/.test(app),
      'App 未按 #g-quick 可见性门控「快速翻译」行（iOS 会露空白页）');
  });

  test('A3：双端手贴 bmg_ 统一拦截；App 含第 4 槽 #explain-block、浮动 SettingsToast、移除重复 wireShapeHint', () => {
    const model = stripComments(read('src/app/settings-model.js'));
    const app = stripComments(read('src/app/settings-view.jsx'));
    const opt = stripComments(read('src/pages/options.jsx'));
    ok(/function isManualGrantPaste\(/.test(model), 'settings-model 缺少 isManualGrantPaste');
    ok(/guardManualGrantPaste\(/.test(app), 'settings-view 未对手动粘贴 bmg_ 做拦截');
    ok(/id="explain-block"/.test(app) && /id="explain-core"/.test(app), 'App 缺少第 4 槽 #explain-block');
    ok(/<SettingsToast\b/.test(app), 'App 未挂载共享浮动 <SettingsToast>');
    ok(!/function wireShapeHint\(/.test(app), 'App 仍残留已被 renderEngineFields 替代的重复 wireShapeHint');
    ok(/readAdvancedDraft\(/.test(app), 'App 测试连接前未 flush 高级参数草稿');
    ok(/SettingsStore\.set\('learnRules'/.test(opt), '扩展写 learnRules 未经 SettingsStore');
    ok(/ttsMode:\s*'assist'|patch\.ttsMode\s*=\s*'assist'/.test(opt), '扩展选非空朗读引擎未自动开 assist');
  });

  test('BEL-376 Class 3：双端设置表单控件 flex: 0 0 auto 防竖排拉伸、App 控件 44px、深色开关轨道走 --switch-track', () => {
    const sharedCss = read('src/shared/settings/settings.css').replace(/\/\*[\s\S]*?\*\//g, '');
    const appCss = read('app/style.css').replace(/\/\*[\s\S]*?\*\//g, '');
    const extractRule = (css, selectorRe) => {
      for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
        if (selectorRe.test(m[1])) return m[2];
      }
      return '';
    };
    const efRule = extractRule(sharedCss, /\.ef-row\s*>\s*select[\s\S]*\.ef-row\s*>\s*\.input-row/);
    ok(efRule && /flex:\s*0\s+0\s+auto/.test(efRule),
      'settings.css 中 .ef-row > select/input/.input-row 必须声明 flex: 0 0 auto，避免竖排下 8em 撑成 128px 高');
    const advFieldRule = extractRule(sharedCss, /\.adv-params-panel\s+\.field\s*>\s*input:not/);
    ok(advFieldRule && /flex:\s*0\s+0\s+auto/.test(advFieldRule) && /min-height:\s*44px/.test(advFieldRule),
      'settings.css 中 .adv-params-panel .field 控件须含 flex: 0 0 auto 与 min-height: 44px');
    const appSelectRule = extractRule(sharedCss, /#app-settings\s+\.field\s*>\s*select/);
    ok(appSelectRule && /min-height:\s*44px/.test(appSelectRule),
      'settings.css 中 App 表单 <select> 须声明 min-height: 44px');
    const sharedSwitchRule = extractRule(sharedCss, /\.options-shell\s+\.switch\s+\.slider/);
    ok(sharedSwitchRule && /var\(--switch-track/.test(sharedSwitchRule),
      'settings.css .switch .slider 必须使用 var(--switch-track)');
    const appSettingsSwitchRule = extractRule(appCss, /#app-settings\s+\.settings-switch\s*$/);
    ok(appSettingsSwitchRule && /background:\s*var\(--switch-track/.test(appSettingsSwitchRule),
      'app/style.css #app-settings .settings-switch 必须使用 var(--switch-track) 而非 --border');
    const appCheckSwitchRule = extractRule(appCss, /#app-settings\s+\.check\s+input\[type=checkbox\][\s\S]*row-toggle/);
    ok(appCheckSwitchRule && /background:\s*var\(--switch-track/.test(appCheckSwitchRule),
      'app/style.css #app-settings .check/.row-toggle checkbox 必须使用 var(--switch-track)');
  });
});
