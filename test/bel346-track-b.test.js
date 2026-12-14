// test/bel346-track-b.test.js — BEL-346 Track B (Clusters 2, 3, 4) regression gates.
'use strict';
const fs = require('fs');
const path = require('path');
const { describe, test, eq, ok, loadModule, loadSrc } = require('./harness');
const { makeChrome, makeFetch } = require('./stubs');

const ROOT = path.join(__dirname, '..');
const P = require('../build/palette.config.js');
const WireFormat = require('../extension/content/wire-format.js');

function loadAPI(responses) {
  const f = makeFetch(responses);
  const chrome = makeChrome({ storage: {} });
  const win = {};
  loadModule('providers.gen.js', { window: win });
  const ctx = loadModule([
    'content/engine-state.js', 'content/request-shape.js', 'content/translation-api.js',
  ], {
    window: win, chrome, fetch: f, WireFormat, AbortController, URLSearchParams,
    setTimeout: (fn) => { fn(); return 0; }, clearTimeout: () => {},
  });
  return { API: ctx.TranslationAPI, fetch: f };
}

describe('BEL-346 Track B Cluster 2 (2-A) — Single Retry Owner', () => {
  test('TranslationAPI.translate honors opts.maxRetries: 1 (1 HTTP call on 502) while keeping default 3 for direct callers', async () => {
    const err502 = { status: 502, text: 'Bad Gateway', headers: { 'retry-after': '0' } };
    const { API: api1, fetch: f1 } = loadAPI([err502, err502, err502]);
    let threw1 = false;
    try { await api1.translate('hello world', 'zh-CN', 'deepseek', 'sk-test', '', '', { maxRetries: 1 }); }
    catch (e) { threw1 = e.status === 502; }
    ok(threw1, '502 must reject');
    eq(f1.calls.length, 1, 'maxRetries:1 must send exactly 1 HTTP request, got ' + f1.calls.length);

    const { API: api3, fetch: f3 } = loadAPI([err502, err502, err502]);
    let threw3 = false;
    try { await api3.translate('hello world', 'zh-CN', 'deepseek', 'sk-test', '', ''); }
    catch (e) { threw3 = e.status === 502; }
    ok(threw3, 'default direct caller still rejects after 3');
    eq(f3.calls.length, 3, 'direct non-Engine callers keep MAX_RETRIES=3, got ' + f3.calls.length);
  });

  test('TranslationCore.WINDOW.MAX_RETRIES === 2 and all Engine callers pass maxRetries: 1', () => {
    const TC = loadModule('translation-core.js', { window: {} }).TranslationCore;
    eq(TC.WINDOW.MAX_RETRIES, 2, 'WINDOW.MAX_RETRIES must be 2');
    const engineCallers = [
      'extension/content/content-webpage.js',
      'extension/content/content-youtube.js',
      'extension/content/content-twitter.js',
      'extension/content/content-podcast.js',
      'extension/learn/docs-page.js',
      'src/app/docs-model.js',
    ];
    for (const rel of engineCallers) {
      const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
      ok(/maxRetries:\s*1\b/.test(src), `${rel} must pass maxRetries: 1 to TranslationAPI.translate`);
    }
    // Webpage & doc-view must not override MAX_RETRIES back to 3
    for (const rel of ['extension/content/content-webpage.js', 'src/shared/doc-view.js']) {
      const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
      ok(!/MAX_RETRIES:\s*3/.test(src), `${rel} must inherit WINDOW.MAX_RETRIES=2 instead of overriding to 3`);
    }
  });
});

describe('BEL-346 Track B Cluster 3 (3-A) — Media-fetchability-first offer & blob suppression', () => {
  function loadAsr(applePlatform) {
    const chrome = makeChrome({ storage: {} });
    const ctx = loadModule([
      'content/wire-format.js', 'content/stt-state.js', 'content/request-shape.js', 'content/asr-source.js',
    ], {
      window: { MT_STT_ENGINES: [] }, chrome,
      navigator: { userAgent: applePlatform ? 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)' : 'Mozilla/5.0 (X11; Linux x86_64)', platform: applePlatform ? 'MacIntel' : 'Linux' },
      AppLink: { applePlatform: () => applePlatform, open() {}, storeUrl: () => 'https://example.com' },
      TranslationCore: { t: (_k, fb) => fb },
    });
    return ctx.AsrSource;
  }

  test('blob:/manifest stream checks fetchability BEFORE SttState.fileReady: Apple -> appPointer, non-Apple -> null', () => {
    const uiStub = { streaming: false };
    const ytEl = { currentSrc: 'blob:https://www.youtube.com/abc', duration: 180 };
    const hlsEl = { currentSrc: 'https://cdn.example/live/master.m3u8', duration: 180 };
    const mp3El = { currentSrc: 'https://cdn.example/ep.mp3', duration: 180 };

    const appleAsr = loadAsr(true);
    const appleOffer = appleAsr.offerFor(() => ytEl, () => uiStub, () => ({}))();
    ok(appleOffer && /App/.test(appleOffer.label), 'Apple blob: must point straight to App, got ' + JSON.stringify(appleOffer));
    const appleHls = appleAsr.offerFor(() => hlsEl, () => uiStub, () => ({}))();
    ok(appleHls && /App/.test(appleHls.label), 'Apple .m3u8 must point straight to App');

    const nonAppleAsr = loadAsr(false);
    eq(nonAppleAsr.offerFor(() => ytEl, () => uiStub, () => ({}))(), null, 'non-Apple blob: must return null (no dead-end options#stt)');
    eq(nonAppleAsr.offerFor(() => hlsEl, () => uiStub, () => ({}))(), null, 'non-Apple .m3u8 must return null');

    const mp3Offer = nonAppleAsr.offerFor(() => mp3El, () => uiStub, () => ({}))();
    ok(mp3Offer && /转写引擎/.test(mp3Offer.label), 'direct http(s) media without STT engine still offers engine setup');
  });

  test('startFrom returns reason=app_only on non-fetchable blob: media instead of no_engine', () => {
    const asr = loadAsr(false);
    const r = asr.startFrom('popup', { currentSrc: 'blob:https://www.youtube.com/1', duration: 120 }, { streaming: false }, {});
    eq(r.ok, false);
    eq(r.reason, 'app_only');
  });
});

describe('BEL-346 Track B Cluster 4 (4-A Variant B) — YouTube split pill [译 | ▾] & fullscreen top-layer', () => {
  function makeRichDom() {
    const byId = {};
    function el(tag) {
      const kids = [];
      const attrs = {};
      const node = {
        tagName: String(tag).toUpperCase(),
        className: '',
        style: {},
        _listeners: {},
        _text: '',
        parentElement: null,
        get textContent() { return node._text; },
        set textContent(v) { node._text = String(v == null ? '' : v); kids.length = 0; },
        get children() { return kids; },
        setAttribute(k, v) { attrs[k] = String(v); if (k === 'id') { node._id = String(v); byId[node._id] = node; } },
        getAttribute(k) { return Object.prototype.hasOwnProperty.call(attrs, k) ? attrs[k] : null; },
        hasAttribute(k) { return Object.prototype.hasOwnProperty.call(attrs, k); },
        removeAttribute(k) { delete attrs[k]; },
        appendChild(c) {
          if (c.parentElement && c.parentElement !== node) {
            const pk = c.parentElement.children; const idx = pk.indexOf(c); if (idx >= 0) pk.splice(idx, 1);
          }
          if (!kids.includes(c)) kids.push(c);
          c.parentElement = node;
          if (c.id) byId[c.id] = c;
          return c;
        },
        contains(target) {
          if (target === node) return true;
          return kids.some((k) => k.contains && k.contains(target));
        },
        querySelector(sel) {
          const m = /^\[([^=\]]+)="([^"]+)"\]$/.exec(sel);
          const match = (n) => {
            if (m) return n.getAttribute(m[1]) === m[2];
            if (sel.startsWith('.')) return n.className === sel.slice(1);
            return false;
          };
          for (const k of kids) {
            if (match(k)) return k;
            const sub = k.querySelector && k.querySelector(sel);
            if (sub) return sub;
          }
          return null;
        },
        addEventListener(type, fn) { (node._listeners[type] = node._listeners[type] || []).push(fn); },
        removeEventListener() {},
        click() { for (const fn of node._listeners.click || []) fn({ stopPropagation() {}, preventDefault() {}, target: node }); },
        remove() {
          if (node.id) delete byId[node.id];
          if (node.parentElement) { const pk = node.parentElement.children; const idx = pk.indexOf(node); if (idx >= 0) pk.splice(idx, 1); node.parentElement = null; }
        },
        getBoundingClientRect() { return { top: 12, right: 1268, bottom: 48, left: 1180, width: 88, height: 36 }; },
      };
      Object.defineProperty(node, 'id', {
        get() { return node._id || ''; },
        set(v) { node._id = String(v); if (node._id) byId[node._id] = node; },
      });
      return node;
    }
    const body = el('body');
    const doc = {
      body, fullscreenElement: null,
      createElement: (t) => el(t),
      getElementById: (id) => byId[id] || null,
      addEventListener() {}, removeEventListener() {},
    };
    return { document: doc, body, byId };
  }

  test('splitControl: left 译 toggles ON/OFF in 1 click; right ▾ opens menu in OFF & ON; fullscreen mounts menu inside fullscreenElement', () => {
    const { document } = makeRichDom();
    const player = document.createElement('div');
    player.id = 'movie_player';
    document.body.appendChild(player);

    const win = { innerWidth: 1280, innerHeight: 800, MT_PALETTE: Object.assign({}, P.runtime) };
    new Function('window', P.roundBtnCssJs())(win);
    const chrome = makeChrome({ uiLanguage: 'zh-CN' });
    const ctx = loadModule(['translation-core.js', 'subtitle-adapter.js'], {
      window: win, chrome, document, navigator: {},
      setInterval: () => 1, clearInterval: () => {},
      setTimeout: () => 0, clearTimeout: () => {},
    });

    const ui = ctx.SubtitleAdapter.createSubtitleUI({
      ids: { overlay: 'mt-yt-overlay', orig: 'o', trans: 't', btn: 'mt-yt-btn', menu: 'mt-yt-menu', meas: 'meas' },
      hasMedia: () => true, mediaKey: () => 'v1', getCurrentTime: () => 0,
      acquire: async () => null,
      placeOverlay: () => true,
      anchorButton: (btn) => { if (btn.parentElement !== player) player.appendChild(btn); },
      splitControl: true,
      showButton: () => true,
      fontPx: () => 18, textWidth: () => 600,
      translate: async (x) => x,
      labels: { btnTitle: '字幕', subOn: '开启视频字幕翻译', subOff: '关闭视频字幕翻译' },
    });

    ui.init({});
    ui.tick();
    const pill = document.getElementById('mt-yt-btn');
    ok(pill, 'split pill created');
    eq(pill.parentElement, player, 'split pill anchored inside #movie_player');
    eq(pill.getAttribute('data-mt-active'), '0', 'starts OFF');

    const toggleBtn = pill.querySelector('[data-mt-role="toggle"]');
    const menuBtn = pill.querySelector('[data-mt-role="menu"]');
    ok(toggleBtn && menuBtn, 'split pill has left toggle and right menu button');

    // Right ▾ opens menu even while OFF
    menuBtn.click();
    const menuOff = document.getElementById('mt-yt-menu');
    ok(menuOff, 'menu opens while OFF');
    eq(menuOff.parentElement, document.body, 'normal mode mounts menu on document.body');

    // Left 译 1-click ON
    toggleBtn.click();
    eq(ui.active, true, '1-click ON enables subtitles');
    eq(pill.getAttribute('data-mt-active'), '1', 'pill switches to sage active state');
    eq(document.getElementById('mt-yt-menu'), null, 'toggling closes prior menu');

    // Fullscreen top-layer hosting (DEV-22)
    document.fullscreenElement = player;
    menuBtn.click();
    const menuFs = document.getElementById('mt-yt-menu');
    ok(menuFs, 'menu opens in fullscreen');
    eq(menuFs.parentElement, player, 'fullscreen menu mounts inside fullscreenElement (#movie_player)');

    // Left 译 1-click OFF keeps pill anchored inside #movie_player in OFF state
    toggleBtn.click();
    eq(ui.active, false, '1-click OFF disables subtitles');
    eq(document.getElementById('mt-yt-btn'), pill, 'split pill remains mounted for instant re-enable');
    eq(pill.getAttribute('data-mt-active'), '0', 'pill returns to OFF visual state');
  });

  test('palette overlayMenuBg is opaque #1c1c1c (A-15) and sub-menu bundle mounts inside fullscreenElement', () => {
    eq(P.runtime.overlayMenuBg, '#1c1c1c');
    const { document } = makeRichDom();
    const player = document.createElement('div');
    document.body.appendChild(player);
    const pill = document.createElement('div'); pill.id = 'mt-yt-btn';
    player.appendChild(pill);
    document.fullscreenElement = player;

    const ctx = loadSrc('src/content/sub-menu.jsx', 'MTSubMenuBundle', {
      document,
      window: { innerWidth: 1280, innerHeight: 800, MT_PALETTE: Object.assign({}, P.runtime) },
    });
    ctx.MTSubMenuBundle.open({ id: 'mt-yt-menu', btn: pill, rows: [{ kind: 'row', label: '双语字幕', checked: true, onClick() {} }], closeMenu: () => ctx.MTSubMenuBundle.close() });
    const menu = document.getElementById('mt-yt-menu');
    ok(menu && menu.parentElement === player, 'bundled sub-menu mounts inside fullscreenElement');
    ok(menu.style.cssText.includes('#1c1c1c'), 'bundled sub-menu uses opaque #1c1c1c background');
    ctx.MTSubMenuBundle.close();
  });

  test('content-youtube.js wires splitControl, #movie_player anchorButton, fullscreenchange reanchor, html-fullscreen player guard, and max(11%, 64px)', () => {
    const src = fs.readFileSync(path.join(ROOT, 'extension/content/content-youtube.js'), 'utf8');
    ok(/splitControl:\s*true/.test(src), 'splitControl: true');
    ok(/anchorButton/.test(src), 'anchorButton wired');
    ok(/fullscreenchange/.test(src), 'fullscreenchange listener wired');
    ok(/fsEl\.contains\s*&&\s*fsEl\.contains\(pl\)/.test(src), 'keeps #movie_player anchor when YouTube fullscreens <html>/<ytd-app>');
    ok(/bottom:max\(11%,\s*64px\)/.test(src), 'A-16 scrubber clearance bottom:max(11%, 64px)');
  });
});
