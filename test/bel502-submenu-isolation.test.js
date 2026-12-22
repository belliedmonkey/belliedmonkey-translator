// test/bel502-submenu-isolation.test.js — BEL-502：多字幕适配器共享菜单宿主的归属隔离、
// 监听清理与 x.com 不双跑 PodcastTranslator 的回归测试。
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { loadSrc, loadModule, describe, test, ok, eq } = require('./harness');

const ROOT = path.join(__dirname, '..');

function makeRichDom() {
  const byId = {};
  const docListeners = { click: [] };
  const timers = new Map();
  let nextTid = 1;

  function el(tag) {
    const node = {
      tagName: String(tag).toUpperCase(),
      children: [],
      parentElement: null,
      style: {},
      _attrs: {},
      _listeners: {},
      textContent: '',
      _removed: false,
      setAttribute(name, value) {
        node._attrs[name] = String(value);
        if (name === 'id') { node.id = String(value); }
      },
      getAttribute(name) { return node._attrs[name] ?? null; },
      appendChild(child) {
        if (child.parentElement && child.parentElement.children) {
          const i = child.parentElement.children.indexOf(child);
          if (i !== -1) child.parentElement.children.splice(i, 1);
        }
        child.parentElement = node;
        node.children.push(child);
        return child;
      },
      remove() {
        node._removed = true;
        if (node.id && byId[node.id] === node) delete byId[node.id];
        if (node.parentElement && node.parentElement.children) {
          const i = node.parentElement.children.indexOf(node);
          if (i !== -1) node.parentElement.children.splice(i, 1);
        }
        node.parentElement = null;
      },
      addEventListener(type, fn) { (node._listeners[type] = node._listeners[type] || []).push(fn); },
      removeEventListener(type, fn) {
        const list = node._listeners[type];
        if (!list) return;
        const i = list.indexOf(fn);
        if (i !== -1) list.splice(i, 1);
      },
      contains(target) {
        if (target === node) return true;
        return node.children.some((c) => c.contains && c.contains(target));
      },
      getBoundingClientRect() { return { top: 120, right: 900, bottom: 156, left: 864, width: 36, height: 36 }; },
      click() {
        let stopped = false;
        const ev = { stopPropagation() { stopped = true; }, preventDefault() {}, target: node };
        for (const fn of [...(node._listeners.click || [])]) fn(ev);
        if (!stopped) {
          for (const fn of [...docListeners.click]) fn(ev);
        }
        return { stopped };
      },
    };
    let id = '';
    Object.defineProperty(node, 'id', {
      get() { return id; },
      set(v) {
        if (id && byId[id] === node) delete byId[id];
        id = String(v);
        if (id) byId[id] = node;
      },
    });
    return node;
  }

  const body = el('body');
  const document = {
    body,
    fullscreenElement: null,
    createElement: (tag) => el(tag),
    getElementById: (id) => byId[id] || null,
    addEventListener(type, fn) { (docListeners[type] = docListeners[type] || []).push(fn); },
    removeEventListener(type, fn) {
      const list = docListeners[type];
      if (!list) return;
      const i = list.indexOf(fn);
      if (i !== -1) list.splice(i, 1);
    },
  };

  function setTimeoutMock(fn) {
    const id = nextTid++;
    timers.set(id, fn);
    return id;
  }
  function clearTimeoutMock(id) { timers.delete(id); }
  function flushTimers() {
    const entries = [...timers.entries()];
    timers.clear();
    for (const [, fn] of entries) fn();
  }
  function clickOutside() {
    const outside = el('div');
    const ev = { stopPropagation() {}, target: outside };
    for (const fn of [...docListeners.click]) fn(ev);
  }

  return {
    document, body, byId, docListeners,
    setTimeoutMock, clearTimeoutMock, flushTimers, clickOutside,
  };
}

const SAMPLE_ROWS = [
  { kind: 'row', label: '开启视频字幕翻译', checked: false, onClick() {} },
  { kind: 'sep' },
  { kind: 'head', label: '字幕显示类型' },
  { kind: 'row', label: '双语字幕', checked: true, onClick() {} },
];

describe('BEL-502 — sub-menu.jsx 归属隔离与点外监听清理', () => {
  test('host.close(otherId) 不得关闭当前不同 id 的已开菜单；host.close(ownId) 与无参 close() 正常关闭', () => {
    const dom = makeRichDom();
    const ctx = loadSrc('src/content/sub-menu.jsx', 'MTSubMenuBundle', {
      document: dom.document,
      window: { innerWidth: 1200, innerHeight: 800, MT_PALETTE: {} },
      setTimeout: dom.setTimeoutMock,
      clearTimeout: dom.clearTimeoutMock,
    });
    const host = ctx.MTSubMenuBundle;
    const btn = dom.document.createElement('button');
    btn.id = 'mt-tw-btn';
    dom.body.appendChild(btn);

    host.open({ id: 'mt-tw-menu', btn, rows: SAMPLE_ROWS, closeMenu: () => host.close('mt-tw-menu') });
    ok(dom.document.getElementById('mt-tw-menu'), '菜单应当已打开');

    // 其他适配器（如休眠中的 PodcastTranslator）调用 close('mt-pod-menu') 绝不能误杀
    host.close('mt-pod-menu');
    ok(dom.document.getElementById('mt-tw-menu'), '传入其他 id 时不得误关 #mt-tw-menu');

    // 传入匹配 id ⇒ 正常关闭
    host.close('mt-tw-menu');
    eq(dom.document.getElementById('mt-tw-menu'), null, '传入匹配 id 应当关闭 #mt-tw-menu');

    // 无参 close() 保持兼容：关闭当前任意打开的菜单
    host.open({ id: 'mt-tw-menu', btn, rows: SAMPLE_ROWS, closeMenu: () => host.close('mt-tw-menu') });
    host.close();
    eq(dom.document.getElementById('mt-tw-menu'), null, '无参 close() 应关闭当前菜单');
  });

  test('主动 close() 彻底清理点外关闭 click 监听与待触发 timer，避免残留孤儿监听', () => {
    const dom = makeRichDom();
    const ctx = loadSrc('src/content/sub-menu.jsx', 'MTSubMenuBundle', {
      document: dom.document,
      window: { innerWidth: 1200, innerHeight: 800, MT_PALETTE: {} },
      setTimeout: dom.setTimeoutMock,
      clearTimeout: dom.clearTimeoutMock,
    });
    const host = ctx.MTSubMenuBundle;
    const btn = dom.document.createElement('button');
    btn.id = 'mt-tw-btn';

    // 场景 1：setTimeout(0) 触发前即被关闭 ⇒ flush 后 document 上不得新增监听
    host.open({ id: 'mt-tw-menu', btn, rows: SAMPLE_ROWS, closeMenu: () => host.close('mt-tw-menu') });
    host.close('mt-tw-menu');
    dom.flushTimers();
    eq(dom.docListeners.click.length, 0, 'timer 触发前已关闭的菜单不应挂出孤儿 click 监听');

    // 场景 2：监听挂上后通过 host.close() 关闭 ⇒ document 上 click 监听清零
    host.open({ id: 'mt-tw-menu', btn, rows: SAMPLE_ROWS, closeMenu: () => host.close('mt-tw-menu') });
    dom.flushTimers();
    eq(dom.docListeners.click.length, 1, '菜单打开后应挂上 1 个点外关闭监听');
    host.close('mt-tw-menu');
    eq(dom.docListeners.click.length, 0, '主动关闭后 document click 监听必须清零');

    // 场景 3：点击菜单外框/非行区域应 stopPropagation（避免全屏播放器暂停/播放）
    host.open({ id: 'mt-tw-menu', btn, rows: SAMPLE_ROWS, closeMenu: () => host.close('mt-tw-menu') });
    const menu = dom.document.getElementById('mt-tw-menu');
    const res = menu.click();
    eq(res.stopped, true, '点击菜单容器本身应阻止冒泡');
    host.close('mt-tw-menu');
  });
});

describe('BEL-502 — 多 SubtitleAdapter 共存与回退菜单回归（精确复现推特 250ms 闪退）', () => {
  function setupDualAdapters(customHost) {
    const dom = makeRichDom();
    const P = require('../build/palette.config.js');
    const win = { innerWidth: 1280, innerHeight: 800, MT_PALETTE: Object.assign({}, P.runtime) };
    new Function('window', P.roundBtnCssJs())(win);

    if (customHost) {
      win.MTSubMenuBundle = customHost;
    } else {
      const bundleCtx = loadSrc('src/content/sub-menu.jsx', 'MTSubMenuBundle', {
        document: dom.document,
        window: win,
        setTimeout: dom.setTimeoutMock,
        clearTimeout: dom.clearTimeoutMock,
      });
      win.MTSubMenuBundle = bundleCtx.MTSubMenuBundle;
    }

    const TranslationCore = {
      DEFAULT_TARGET_LANG: 'zh-CN',
      WINDOW: { GRACE_MS: 700 },
      t: (_k, fb) => fb || '',
      createCueMerger: () => ({ push: () => [], flush: () => [] }),
      createPager: () => ({ pageize: (t) => [t], destroy() {} }),
      createSubtitleEngine: () => ({
        setItems() {}, appendItems() {}, setWindow() {}, pump() {}, activeAt: () => null,
        stateOf: () => ({ state: '', translation: '' }),
        retry() {}, reset() {},
        get items() { return []; },
      }),
    };

    const ctx = loadModule('content/subtitle-adapter.js', {
      window: win,
      document: dom.document,
      TranslationCore,
      setInterval: () => 1,
      clearInterval: () => {},
      setTimeout: dom.setTimeoutMock,
      clearTimeout: dom.clearTimeoutMock,
    });

    const tw = ctx.SubtitleAdapter.createSubtitleUI({
      ids: { overlay: 'mt-tw-overlay', orig: 'o', trans: 't', btn: 'mt-tw-btn', menu: 'mt-tw-menu', meas: 'm1' },
      hasMedia: () => true,
      mediaKey: () => 'tw-1',
      getCurrentTime: () => 0,
      acquire: async () => null,
      placeOverlay: () => true,
      fontPx: () => 18,
      textWidth: () => 500,
      translate: async (x) => x,
      labels: { btnTitle: '视频字幕', subOn: '开启视频字幕翻译', subOff: '关闭视频字幕翻译' },
    });

    const pod = ctx.SubtitleAdapter.createSubtitleUI({
      ids: { overlay: 'mt-pod-overlay', orig: 'po', trans: 'pt', btn: 'mt-pod-btn', menu: 'mt-pod-menu', meas: 'm2' },
      menuToggle: false,
      hasMedia: () => true,
      mediaKey: () => 'pod-1',
      getCurrentTime: () => 0,
      acquire: async () => null,
      placeOverlay: () => true,
      fontPx: () => 18,
      textWidth: () => 500,
      translate: async (x) => x,
      labels: { btnTitle: '关闭播客字幕翻译' },
    });

    tw.init({});
    pod.init({});
    return { dom, win, tw, pod, A: ctx.SubtitleAdapter };
  }

  test('推特「译」打开 #mt-tw-menu 后，休眠中的 PodcastTranslator 连续 tick() 绝不误关菜单', () => {
    const { dom, tw, pod } = setupDualAdapters();
    tw.tick();
    const btn = dom.document.getElementById('mt-tw-btn');
    ok(btn, '推特「译」按钮应当已渲染');

    btn.click();
    ok(dom.document.getElementById('mt-tw-menu'), '点击「译」后 #mt-tw-menu 应打开');

    // 模拟 250ms 轮询：休眠的 pod.tick() 连跑多次
    pod.tick();
    pod.tick();
    pod.tick();
    ok(dom.document.getElementById('mt-tw-menu'), '休眠中的 PodcastTranslator.tick() 不得关闭 #mt-tw-menu');

    // 点外部才关闭
    dom.flushTimers();
    dom.clickOutside();
    eq(dom.document.getElementById('mt-tw-menu'), null, '点外部后 #mt-tw-menu 应正常关闭');
    eq(dom.docListeners.click.length, 0, '关闭后不应残留 document click 监听');
  });

  test('第二道防线：即使外部/旧版 host.close() 忽略 id 参数，休眠适配器没有自身菜单时也不得调用 host.close', () => {
    let closeCalls = 0;
    const legacyHost = {
      open({ id }) {
        const d = domRef.document.createElement('div');
        d.id = id;
        domRef.body.appendChild(d);
      },
      close() {
        closeCalls += 1;
        // 故意模拟旧版无 id 过滤的破坏性行为：把任何菜单删掉
        domRef.document.getElementById('mt-tw-menu')?.remove();
      },
    };
    const state = setupDualAdapters(legacyHost);
    var domRef = state.dom;
    state.tw.tick();
    state.dom.document.getElementById('mt-tw-btn').click();
    ok(state.dom.document.getElementById('mt-tw-menu'), 'legacyHost 下 #mt-tw-menu 已打开');

    closeCalls = 0;
    state.pod.tick();
    state.pod.tick();
    eq(closeCalls, 0, '休眠适配器在自身菜单不存在时不得调用 host.close');
    ok(state.dom.document.getElementById('mt-tw-menu'), '即使宿主忽略 id，#mt-tw-menu 也应保持打开');
  });

  test('回退菜单（_openFallbackMenu）主动关闭时也清理点外关闭监听与 timer', () => {
    const { dom, tw } = setupDualAdapters({ open() { throw new Error('force fallback'); }, close() {} });
    tw.tick();
    const btn = dom.document.getElementById('mt-tw-btn');
    btn.click();
    ok(dom.document.getElementById('mt-tw-menu'), '回退菜单应打开');
    dom.flushTimers();
    eq(dom.docListeners.click.length, 1, '回退菜单应挂上 1 个点外监听');

    // 再次点击「译」关闭菜单
    btn.click();
    eq(dom.document.getElementById('mt-tw-menu'), null, '再次点击应关闭回退菜单');
    eq(dom.docListeners.click.length, 0, '关闭回退菜单后 document click 监听必须清零');
  });
});

describe('BEL-502 — content-main.js 在 x.com / twitter.com 不初始化或驱动 PodcastTranslator', () => {
  async function bootContentMain(hostname) {
    const src = fs.readFileSync(path.join(ROOT, 'extension/content/content-main.js'), 'utf8');
    const calls = { twInit: 0, podInit: 0, twUpd: 0, podUpd: 0, twEn: 0, podEn: 0 };
    let onChangedCb = null;
    let onMessageCb = null;
    const noop = () => {};
    const sandbox = {
      console,
      setTimeout,
      clearTimeout,
      performance: { now: () => 1 },
      location: { href: `https://${hostname}/user/status/123`, hostname, pathname: '/user/status/123' },
      document: {
        documentElement: { setAttribute: noop, dataset: {} },
        body: {},
        addEventListener: noop,
      },
      window: null,
      navigator: { language: 'zh-CN' },
      chrome: {
        i18n: { getUILanguage: () => 'zh-CN' },
        storage: {
          local: { set: noop },
          onChanged: { addListener: (fn) => { onChangedCb = fn; } },
        },
        runtime: { onMessage: { addListener: (fn) => { onMessageCb = fn; } } },
      },
      MT_PALETTE: { textColor: '#56633f', ytTextColor: '#ccdbb2' },
      RequestShape: { storageGet: async () => ({}), refresh: noop },
      TranslationAPI: { resolveProvider: (p) => p || 'google' },
      TranslationCore: { DEFAULT_TARGET_LANG: 'zh-CN', isMobileLayout: () => false },
      FloatingButton: { create: noop, init: noop, setEnabled: noop },
      WebpageTranslator: { init: noop, updateSettings: noop, enable: noop, disable: noop },
      PodcastTranslator: {
        init: () => { calls.podInit += 1; },
        updateSettings: () => { calls.podUpd += 1; },
        enable: () => { calls.podEn += 1; },
        disable: noop,
        hasTranscriptHint: () => true,
      },
      TwitterSite: { init: noop },
      TwitterTranslator: {
        init: () => { calls.twInit += 1; },
        updateSettings: () => { calls.twUpd += 1; },
        enable: () => { calls.twEn += 1; },
        disable: noop,
      },
      YouTubeTranslator: { init: noop, updateSettings: noop, enable: noop, disable: noop },
      LearnCollector: { init: noop, updateSettings: noop },
      MediaFinder: { all: () => [{ tagName: 'VIDEO' }], pick: () => null },
    };
    sandbox.window = sandbox;
    sandbox.globalThis = sandbox;
    vm.runInNewContext(src, sandbox, { filename: 'extension/content/content-main.js' });
    await new Promise((r) => setTimeout(r, 15));
    return { calls, onChangedCb, onMessageCb };
  }

  test('x.com 上只初始化 TwitterTranslator，不初始化也不驱动 PodcastTranslator', async () => {
    const r = await bootContentMain('x.com');
    eq(r.calls.twInit, 1, 'x.com 应初始化 TwitterTranslator');
    eq(r.calls.podInit, 0, 'x.com 不得初始化 PodcastTranslator');
    r.onChangedCb({ fontSize: { newValue: '1.2' } });
    eq(r.calls.twUpd, 1, '设置变更应通知 TwitterTranslator');
    eq(r.calls.podUpd, 0, '设置变更不得通知未初始化的 PodcastTranslator');
    r.onMessageCb({ action: 'translatePage' }, null, () => {});
    eq(r.calls.podEn, 0, 'x.com 即使页面有 VIDEO + transcript hint 也不得驱动 PodcastTranslator');
  });

  test('普通站点（非 YouTube / 非 Twitter）仍正常初始化与驱动 PodcastTranslator', async () => {
    const r = await bootContentMain('example.com');
    eq(r.calls.twInit, 0);
    eq(r.calls.podInit, 1, '普通站点应正常初始化 PodcastTranslator');
    r.onMessageCb({ action: 'translatePage' }, null, () => {});
    eq(r.calls.podEn, 1, '普通站点含可播媒体时仍应正常驱动 PodcastTranslator');
  });
});
