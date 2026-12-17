// test/bel439-locale-defaults.test.js — BEL-439 (W1.1) 国际版默认目标语言与首启语言包去硬编码中文。
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { describe, test, eq, deepEq, ok, loadSrc } = require('./harness');

const ROOT = path.join(__dirname, '..');

function runBackgroundInstall({ uiLang, navLang, existing = {}, reason = 'install' }) {
  let onInstalledCb = null;
  let written = null;
  const src = fs.readFileSync(path.join(ROOT, 'extension/background.js'), 'utf8');
  const sandbox = {
    console,
    setTimeout,
    clearTimeout,
    URL,
    chrome: {
      i18n: uiLang !== undefined ? { getUILanguage: () => uiLang } : undefined,
      runtime: {
        onInstalled: { addListener: (fn) => { onInstalledCb = fn; } },
        onMessage: { addListener: () => {} },
      },
      storage: {
        local: {
          get: (_keys, cb) => cb(existing),
          set: (obj) => { written = obj; },
        },
      },
      action: { setBadgeText: () => {}, setBadgeBackgroundColor: () => {} },
    },
    navigator: navLang !== undefined ? { language: navLang } : {},
  };
  sandbox.self = sandbox;
  sandbox.globalThis = sandbox;
  vm.runInNewContext(src, sandbox, { filename: 'extension/background.js' });
  ok(typeof onInstalledCb === 'function', 'onInstalled listener registered');
  onInstalledCb({ reason });
  return written || {};
}

async function runContentMain({ storage = {}, uiLang, navLang }) {
  const src = fs.readFileSync(path.join(ROOT, 'extension/content/content-main.js'), 'utf8');
  let onChangedCb = null;
  let capturedInitCfg = null;
  let lastUpdatedCfg = null;
  const noop = () => {};
  const sandbox = {
    console,
    setTimeout,
    clearTimeout,
    performance: { now: () => 1 },
    location: { href: 'https://example.com/', hostname: 'example.com', pathname: '/' },
    document: {
      documentElement: { setAttribute: noop, dataset: {} },
      body: {},
      addEventListener: noop,
    },
    window: null,
    navigator: navLang !== undefined ? { language: navLang } : {},
    chrome: {
      i18n: uiLang !== undefined ? { getUILanguage: () => uiLang } : undefined,
      storage: {
        local: { set: noop },
        onChanged: { addListener: (fn) => { onChangedCb = fn; } },
      },
      runtime: { onMessage: { addListener: noop } },
    },
    MT_PALETTE: { textColor: '#56633f', ytTextColor: '#ccdbb2' },
    RequestShape: { storageGet: async () => ({ ...storage }), refresh: noop },
    TranslationAPI: { resolveProvider: (p) => p || 'google' },
    TranslationCore: { DEFAULT_TARGET_LANG: 'zh-CN' },
    FloatingButton: { create: noop, init: noop, setEnabled: noop },
    WebpageTranslator: {
      init: (cfg) => { capturedInitCfg = { ...cfg }; },
      updateSettings: (cfg) => { lastUpdatedCfg = { ...cfg }; },
      enable: noop,
      disable: noop,
    },
    PodcastTranslator: { init: noop, updateSettings: noop, enable: noop, disable: noop },
    TwitterSite: { init: noop },
    TwitterTranslator: { init: noop, updateSettings: noop, enable: noop, disable: noop },
    YouTubeTranslator: { init: noop, updateSettings: noop, enable: noop, disable: noop },
    LearnCollector: { init: noop, updateSettings: noop },
    MediaFinder: { all: () => [], pick: () => null },
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.runInNewContext(src, sandbox, { filename: 'extension/content/content-main.js' });
  await new Promise((r) => setTimeout(r, 10));
  return {
    initCfg: capturedInitCfg,
    triggerChange: (changes) => {
      onChangedCb(changes);
      return lastUpdatedCfg;
    },
  };
}

describe('BEL-439 (W1.1) · 国际版默认目标语言与首启语音包', () => {
  test('background.js onInstalled 按浏览器语言播种 targetLang，不覆写老用户', () => {
    eq(runBackgroundInstall({ uiLang: 'en-US' }).targetLang, 'en');
    eq(runBackgroundInstall({ uiLang: 'zh-CN' }).targetLang, 'zh-CN');
    eq(runBackgroundInstall({ uiLang: 'zh-TW' }).targetLang, 'zh-TW');
    eq(runBackgroundInstall({ uiLang: 'zh-HK' }).targetLang, 'zh-TW');
    eq(runBackgroundInstall({ uiLang: 'ja-JP' }).targetLang, 'ja');
    eq(runBackgroundInstall({ uiLang: 'th-TH' }).targetLang, 'th');
    eq(runBackgroundInstall({ uiLang: 'pt-BR' }).targetLang, 'pt');
    eq(runBackgroundInstall({ uiLang: 'tr-TR' }).targetLang, 'en', '未收录海外语种回落 en 而非 zh-CN');
    eq(runBackgroundInstall({ uiLang: '', navLang: 'fr-FR' }).targetLang, 'fr', '无 chrome.i18n 时退回 navigator.language');
    eq(runBackgroundInstall({ uiLang: '', navLang: '' }).targetLang, 'zh-CN', '完全无语言信号时保底 zh-CN');

    const upd = runBackgroundInstall({ uiLang: 'en-US', existing: { targetLang: 'ja' }, reason: 'update' });
    eq(upd.targetLang, undefined, '已有 targetLang 的老用户升级时绝不覆写');
  });

  test('content-main.js 在 targetLang 为空（跟随界面语言）时按界面/浏览器语言解析并联动更新', async () => {
    const r1 = await runContentMain({ storage: { targetLang: '', uiLang: 'auto' }, uiLang: 'en-US' });
    eq(r1.initCfg.targetLang, 'en', '英文浏览器 + 跟随界面语言 ⇒ en（而非 zh-CN）');

    const afterUi = r1.triggerChange({ uiLang: { newValue: 'ja' } });
    eq(afterUi.targetLang, 'ja', 'targetLang 为空时切换 uiLang 同步更新目标语言');

    const afterExplicit = r1.triggerChange({ targetLang: { newValue: 'de' } });
    eq(afterExplicit.targetLang, 'de', '显式选择目标语言优先于界面语言');

    const r2 = await runContentMain({ storage: { targetLang: '', uiLang: 'zh_TW' }, uiLang: 'en-US' });
    eq(r2.initCfg.targetLang, 'zh-TW', '显式界面语言 zh_TW ⇒ zh-TW');
  });

  test('firstrun.js defaultLangSelection 不对非中文设备强制勾选 zh', () => {
    const FR = loadSrc('src/app/firstrun.js', 'FirstRun').FirstRun;
    deepEq(FR.defaultLangSelection('zh-CN'), ['zh', 'en']);
    deepEq(FR.defaultLangSelection('en-US'), ['en']);
    deepEq(FR.defaultLangSelection('ja-JP'), ['ja', 'en']);
    deepEq(FR.defaultLangSelection('th-TH'), ['th', 'en']);
    deepEq(FR.defaultLangSelection('es-ES'), ['es', 'en']);
  });
});
