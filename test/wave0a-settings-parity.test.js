// test/wave0a-settings-parity.test.js — Wave 0A (BEL-352 / BEL-353 / BEL-354) 回归门禁。
// 先红后绿（SUP-07）：覆写每一处线上 P0 漂移与安全隔离回归，防回潮。
'use strict';

const fs = require('fs');
const path = require('path');
const { describe, test, ok, eq, deepEq, loadModule, loadSrc } = require('./harness');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

const VIEW = read('src/app/settings-view.jsx');
const OPT = read('src/pages/options.jsx');
const SHELL = read('src/app/shell-model.js');
const LOCALE_SRC = read('src/app/settings-locale.js');

describe('BEL-352 — QuickSetup 契约、keyOwner 隔离、TTS 清端点、删文档本体、chrome-shim 写报错', () => {
  test('App QuickSetup readSettings 走 PageSettings.read 返回 { ok, data }，绝不传裸 settingsModel.get', () => {
    const start = VIEW.indexOf('async function setupQuickCard(');
    const end = VIEW.indexOf('showTry: false', start);
    ok(start > 0 && end > start, '找不到 setupQuickCard / renderQuickSetup 调用');
    const block = VIEW.slice(start, end);
    ok(/PageSettings\.read\(settingsModel\.KEYS\)/.test(block),
      'readSettings 必须走 PageSettings.read(settingsModel.KEYS) 返回 {ok,data}');
    ok(!/readSettings:\s*\(\)\s*=>\s*settingsModel\.get\(/.test(block),
      'readSettings 仍在直接返回裸 settingsModel.get（会导致 quick-setup-view 里 r.data 恒空）');
  });

  test('App 切引擎下拉（notes/tts/stt）不覆写 *KeyOwner；只在 key 输入框保存时写 owner', () => {
    // 1. tts-engine change: 必须清 tts-base-url，且不得调用 saveModelKey 覆写 ttsKeyOwner
    const ttsStart = VIEW.indexOf("$('tts-engine').addEventListener('change'");
    const ttsEnd = VIEW.indexOf("for (const id of ['tts-api-key'", ttsStart);
    ok(ttsStart > 0 && ttsEnd > ttsStart, '找不到 tts-engine change 监听');
    const ttsBlock = VIEW.slice(ttsStart, ttsEnd);
    ok(ttsBlock.includes("clearEndpointOnEngineSwitch('tts-base-url')"),
      '切换 tts-engine 必须清空 tts-base-url');
    ok(!/saveModelKey\(/.test(ttsBlock),
      '切换 tts-engine 不许调用 saveModelKey 改写 ttsKeyOwner（会破坏 BEL-257 跨厂隔离）');

    // 2. notes-provider change: 不得覆写 apiKeyOwner
    const notesStart = VIEW.indexOf("$('notes-provider').addEventListener('change'");
    const notesEnd = VIEW.indexOf("for (const id of ['notes-api-key'", notesStart);
    ok(notesStart > 0 && notesEnd > notesStart, '找不到 notes-provider change 监听');
    const notesBlock = VIEW.slice(notesStart, notesEnd);
    ok(/saveNotesCfg\(\{\s*updateOwner:\s*false\s*\}\)/.test(notesBlock),
      '切换 notes-provider 必须传 { updateOwner: false }，不得覆写 apiKeyOwner');

    // 3. stt-engine change: 不得覆写 sttKeyOwner
    const sttStart = VIEW.indexOf("$('stt-engine').addEventListener('change'");
    const sttEnd = VIEW.indexOf("for (const id of ['stt-api-key'", sttStart);
    ok(sttStart > 0 && sttEnd > sttStart, '找不到 stt-engine change 监听');
    const sttBlock = VIEW.slice(sttStart, sttEnd);
    ok(/saveSttCfg\(\{\s*updateOwner:\s*false\s*\}\)/.test(sttBlock),
      '切换 stt-engine 必须传 { updateOwner: false }，不得覆写 sttKeyOwner');
  });

  test('App tts-voice 与 btn-tts-test 调 liveTtsConfigure 必须透传 keyOwner，不清空在线 ttsKeyOwner', () => {
    const voiceStart = VIEW.indexOf("$('tts-voice').addEventListener('change'");
    const voiceEnd = VIEW.indexOf("$('tts-auto').addEventListener", voiceStart);
    const voiceBlock = VIEW.slice(voiceStart, voiceEnd);
    ok(/keyOwner\s*:/.test(voiceBlock), 'tts-voice change 调 liveTtsConfigure 漏传 keyOwner');

    const testStart = VIEW.indexOf("$('btn-tts-test').addEventListener('click'");
    const testEnd = VIEW.indexOf("$('feedback-mail').addEventListener", testStart);
    const testBlock = VIEW.slice(testStart, testEnd);
    ok(/keyOwner\s*:/.test(testBlock), 'btn-tts-test 调 liveTtsConfigure 漏传 keyOwner');
  });

  test('扩展 options.jsx LearnTTS.configure useEffect 依赖包含 s.ttsKeyOwner', () => {
    const start = OPT.indexOf('LearnTTS.configure({');
    const end = OPT.indexOf(']);', start);
    ok(start > 0 && end > start, '找不到 LearnTTS.configure effect');
    const block = OPT.slice(start, end + 3);
    ok(/s\.ttsKeyOwner/.test(block.slice(block.lastIndexOf('['))),
      'options.jsx LearnTTS.configure useEffect 依赖数组缺 s.ttsKeyOwner');
  });

  test('App SourcesView.onDelete 删除 doc: 来源时同步删 DocStore 本体，且不吞异常', () => {
    const start = VIEW.indexOf('onDelete: async ({ host, itemIds, sourceIds })');
    const end = VIEW.indexOf('onBlock:', start);
    ok(start > 0 && end > start, '找不到 App SourcesView onDelete');
    const block = VIEW.slice(start, end);
    ok(/DocStore\.remove\(/.test(block), 'App 删除文档来源漏调 DocStore.remove()');
    ok(!/deleteItems\([\s\S]{0,80}\.catch\(\(\)\s*=>\s*0\)/.test(block),
      'App deleteItems 不得 .catch(() => 0) 吞错谎报已删除 0 张卡');
  });

  test('chrome-shim.js localStorage.setItem 抛 QuotaExceededError 时经 chrome.runtime.lastError 透传失败', async () => {
    const throwingStorage = {
      length: 0,
      key: () => null,
      getItem: () => null,
      setItem: () => { throw new Error('QuotaExceededError'); },
      removeItem: () => {},
    };
    const win = {};
    const ctx = loadModule('../app/chrome-shim.js', {
      window: win,
      localStorage: throwingStorage,
      console: { log() {}, warn() {}, error() {} },
    });
    const chrome = ctx.window.chrome;
    let seenErr = null;
    await new Promise((res) => {
      chrome.storage.local.set({ apiKey: 'sk-test' }, () => {
        seenErr = chrome.runtime.lastError;
        res();
      });
    });
    ok(seenErr && /QuotaExceededError/.test(seenErr.message),
      '写盘失败必须通过 chrome.runtime.lastError 上报给调用方');
    eq(chrome.runtime.lastError, undefined, '回调结束后 lastError 必须复位');
  });
});

describe('BEL-353 — 死链、反显、双 Tabs 与实时语种切换修复', () => {
  test('扩展 #adv-hint 布尔不反转（hidden={!detail}）且 #tts-voice 随 uiLangNow 重译', () => {
    ok(/id="adv-hint"\s+hidden=\{!detail\}/.test(OPT),
      'options.jsx #adv-hint 必须为 hidden={!detail}');
    const vStart = OPT.indexOf("t('tts_voice_auto'");
    const vEnd = OPT.indexOf(']);', vStart);
    const vDeps = OPT.slice(OPT.lastIndexOf('[', vEnd), vEnd + 1);
    ok(/uiLangNow/.test(vDeps), 'options.jsx #tts-voice effect 依赖缺 uiLangNow');
  });

  test('App #sec-engines 不重复渲染 #quota-mode-tabs', () => {
    ok(!/id="quota-mode-tabs"/.test(VIEW),
      'settings-view.jsx 不得在 #sec-engines 中重复渲染 #quota-mode-tabs');
  });

  test('App 三处死链全部可达（sec-engines / goDeps setPage / openSettings quick-setup-card 先挂载）', () => {
    ok(!/openSettings\([^)]*'engine'\)/.test(SHELL),
      "shell-model.js 仍传不存在的锚点 'engine'");
    ok(/openSettings\([^)]*'sec-engines'\)/.test(SHELL),
      "shell-model.js 必须指向 'sec-engines'");

    const goStart = VIEW.indexOf('function goDeps(slot)');
    const goEnd = VIEW.indexOf('const depProps =', goStart);
    const goBlock = VIEW.slice(goStart, goEnd);
    ok(/setPage\(/.test(goBlock), 'goDeps(slot) 必须先调用 setPage() 切到目标子页');

    // 保留 BEL-233 r3 互斥条件渲染，同时 openSettings('quick-setup-card') 节点未挂载时先经 requestDetail(false, { keyMode: true }) 挂起
    const openStart = SHELL.indexOf('async function openSettings(');
    const openEnd = SHELL.indexOf('async function migrateSttDevice', openStart);
    const openBlock = SHELL.slice(openStart, openEnd);
    ok(/anchorId === 'quick-setup-card'[\s\S]{0,160}requestDetail\(false,\s*\{\s*keyMode:\s*true\s*\}\)/.test(openBlock),
      "openSettings('quick-setup-card') 在节点未挂载时必须先切 keyMode 挂载");
  });

  test('settings-locale.js 永不拼出「跟随界面语言（跟随界面语言）」', () => {
    const sandbox = {};
    sandbox.window = sandbox;
    sandbox.globalThis = sandbox;
    loadModule('content/i18n-messages.js', sandbox);
    const derive = loadSrc('src/app/settings-locale.js', 'SettingsLocale', sandbox).SettingsLocale;
    const PageText = loadSrc('src/lib/i18n.js', 'PageText', sandbox).PageText;
    PageText.setUiLang('zh_CN');
    const r1 = derive(PageText.t, { uiLangText: '简体中文', targetLang: '', targetLangText: '跟随界面语言（简体中文）', followLangLabel: '简体中文' });
    eq(r1.targetLangText, '跟随界面语言');
    eq(r1.followLabel, '跟随界面语言（简体中文）');
    ok(!/跟随界面语言（跟随界面语言）/.test(r1.followLabel), '不得重复拼出跟随界面语言');

    // 即使不传 followLangLabel，也要回落到 uiLangText，不得拼出双份「跟随界面语言」
    const r2 = derive(PageText.t, { uiLangText: '简体中文', targetLang: '' });
    eq(r2.followLabel, '跟随界面语言（简体中文）');
    ok(!/跟随界面语言（跟随界面语言）/.test(r2.followLabel));
    ok(LOCALE_SRC.length > 0);
  });

  test('App 切换 uiLang 重画 #quick-setup 并同步 PageI18n.setUiLang（在 app/ 侧无边界违规）', () => {
    const QS = read('app/quick-settings.js');
    const SS = read('app/sys-settings.js');
    ok(/PageI18n\.setUiLang\(/.test(QS), 'app/quick-settings.js 监听 uiLang 变化时必须同步 PageI18n.setUiLang');
    ok(/PageI18n\.setUiLang\(/.test(SS), 'app/sys-settings.js 监听 uiLang 变化时必须同步 PageI18n.setUiLang');
    ok(/\$\('quick-setup'\)\.replaceChildren\(\)/.test(VIEW),
      'settings-view.jsx 在 uiLang 变化时必须清空 #quick-setup 再重画，不能停留在旧语种');
  });
});

describe('BEL-354 — 双端登出 / 换号 / 删号状态一致性（BEL-324 续单）', () => {
  test('src/shared/account-cleanup.js 正确清理登出与删号状态并保留用户自带 key', async () => {
    const Clean = loadSrc('src/shared/account-cleanup.js', 'AccountCleanup').AccountCleanup;
    const LearnGrant = loadSrc('src/shared/grant.js', 'LearnGrant', {
      window: { MT_GRANT: null },
      chrome: { i18n: { getMessage: () => '' } },
    }).LearnGrant;

    eq(Clean.detectAccountSwitch('u1', 'u2'), true);
    eq(Clean.detectAccountSwitch('u1', 'u1'), false);
    eq(Clean.detectAccountSwitch('', 'u2'), false);

    // Sign-out: 清 bmg_ 槽 + grantTail/grantBalance + Quota.clear + LearnSync.forget；保留 BYOK key 与 grant 记录
    const store1 = {
      apiKey: 'bmg_grant_token_1234', provider: 'grant', apiKeyOwner: 'grant',
      ttsApiKey: 'sk-user-byok', ttsEngine: 'openai_speech', ttsKeyOwner: 'openai_speech',
      sttApiKey: 'bmg_grant_token_1234', sttEngine: 'grant_stt', sttKeyOwner: 'grant_stt',
      grantTail: '1234', grantBalance: { spentUsd: 0.05, limitUsd: 0.2 }, grant: { hash: 'h1' },
    };
    let quotaCleared = 0; let syncForgot = 0;
    const fakeStorage = (st) => ({
      get: (ks, cb) => { const o = {}; for (const k of ks) if (k in st) o[k] = st[k]; cb(o); },
      set: (p, cb) => { Object.assign(st, p); cb(); },
      remove: (ks, cb) => { for (const k of ks) delete st[k]; cb(); },
    });
    await Clean.clearGrantAfterSignOut({
      storage: fakeStorage(store1),
      LearnGrant,
      Quota: { clear: () => { quotaCleared++; } },
      LearnSync: { forget: async () => { syncForgot++; } },
    });
    eq(store1.apiKey, '');
    eq(store1.sttApiKey, '');
    eq(store1.ttsApiKey, 'sk-user-byok', '用户自带 TTS key 必须保留');
    eq(store1.grantTail, undefined);
    eq(store1.grantBalance, undefined);
    deepEq(store1.grant, { hash: 'h1' }, '普通登出保留 grant 记录以显示余额保留');
    eq(quotaCleared, 1);
    eq(syncForgot, 1);

    // Delete-account: 额外连 grant 记录一并清掉
    const store2 = Object.assign({}, store1, {
      apiKey: 'bmg_grant_token_9999', provider: 'grant', apiKeyOwner: 'grant',
      grantTail: '9999', grantBalance: { spentUsd: 0.1, limitUsd: 0.2 }, grant: { hash: 'h2' },
    });
    await Clean.clearGrantAfterDelete({
      storage: fakeStorage(store2),
      LearnGrant,
      Quota: { clear: () => { quotaCleared++; } },
      LearnSync: { forget: async () => { syncForgot++; } },
    });
    eq(store2.apiKey, '');
    eq(store2.ttsApiKey, 'sk-user-byok');
    eq(store2.grant, undefined, '删号后必须清掉 grant 记录');
    eq(store2.grantTail, undefined);
    eq(quotaCleared, 2);
    eq(syncForgot, 2);
  });

  test('扩展 options.jsx 登出/换号/删号接入共享清理，且全文件零 window.confirm', () => {
    ok(!/\bwindow\.confirm\s*\(/.test(OPT), 'options.jsx 仍存在 window.confirm（必须统一用 LearnDialog.confirm）');
    ok(/Quota\.clear\(\)/.test(OPT), 'options.jsx 登出/删号未调用 Quota.clear()');
    ok(/clearGrantAfterDelete|clearGrantAfterSignOut/.test(OPT), 'options.jsx 未接入 account-cleanup.js');
    ok(/detectAccountSwitch/.test(OPT), 'options.jsx refreshSyncUI 未处理 A→B 换号清理');
  });

  test('App 删号检查 r.account 部分失败、不二次弹窗，且两处登出均调 LearnSync.forget()', () => {
    const delStart = VIEW.indexOf("$('delete-account').addEventListener('click'");
    const delEnd = VIEW.indexOf('}, []);', delStart);
    const delBlock = VIEW.slice(delStart, delEnd);
    ok(/const r = await LearnAuth\.deleteAccount\(\)/.test(delBlock),
      'App delete-account 未检查 LearnAuth.deleteAccount() 返回值');
    ok(/r && r\.account === false/.test(delBlock) || /sync_deleted_partial/.test(delBlock),
      'App delete-account 未处理部分删除失败');
    ok(/skipConfirm:\s*true/.test(delBlock),
      'App delete-account 删号后不应再弹第二次退出确认框');

    const signOutTopStart = SHELL.indexOf("$('signout').addEventListener('click'");
    const signOutTopEnd = SHELL.indexOf('// ─── Pull', signOutTopStart);
    const signOutTop = SHELL.slice(signOutTopStart, signOutTopEnd);
    ok(/confirmAndSignOut|LearnGrant\.active/.test(signOutTop),
      'App 顶栏 #signout 缺少免费额度在用确认框');
    ok(/clearGrantAfterSignOut/.test(SHELL) && /clearGrantAfterDelete/.test(SHELL),
      'App 登出/删号链路未接入共享 src/shared/account-cleanup.js');
  });
});
