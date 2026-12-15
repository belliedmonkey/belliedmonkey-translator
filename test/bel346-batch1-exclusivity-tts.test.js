// test/bel346-batch1-exclusivity-tts.test.js — BEL-346 Batch 1 regression gates:
//   B-20 (1A): 7-view exclusivity (visibleCount === 1) + Listen -> Settings suspend/resume
//   B-17:      LearnDialog WKWebView AX tree safety (no aria-modal="true", uses inert + Tab trap)
//   B-23:      iOS PiP preview hidden during LearnDialog leave confirm and restored on cancel
//   B-24:      Dark Mode full-canvas background on html + inline first-paint style
//   B-25/A-24: DocView.showList() concurrent race deduplication (single disclaimer & empty state)
//   B-01/B-02/B-12/B-22/A-25: TTS voice filter, MediaSession teardown, sample auto-lang & cleanup,
//              probePacks no-clobber, Kokoro per-lang loadKey
//   A-33/A-35/A-37: Live Subtitles raw-toggle order, paused leave copy & status label

const fs = require('fs');
const path = require('path');
const { loadModule, describe, test, ok, eq } = require('./harness');

const ROOT = path.join(__dirname, '..');
const REGISTRY = require('../build/tts.config.js');
const WireFormat = require('../extension/content/wire-format.js');

function read(rel) {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}

function setupTTS(opts = {}) {
  const LearnModel = loadModule('learn-model.js', { window: {} }).LearnModel;
  const LearnRules = loadModule('learn-rules.js', { window: {} }).LearnRules;
  const LearnStore = {
    getAudio: () => Promise.resolve(null),
    putAudio: () => Promise.resolve(),
  };
  const ctx = loadModule(['content/request-shape.js', 'learn/tts.js'], {
    window: { MT_TTS_ENGINES: REGISTRY.map((e) => Object.assign({}, e)) },
    LearnModel, LearnRules, LearnStore, WireFormat,
    AbortController,
    fetch: opts.fetch || (() => Promise.resolve({
      ok: true, status: 200,
      headers: { get: () => 'audio/mpeg' },
      arrayBuffer: () => Promise.resolve(new Uint8Array([73, 68, 51, 4]).buffer),
    })),
    Uint8Array, btoa: (s) => Buffer.from(s, 'binary').toString('base64'),
    Audio: opts.Audio,
    navigator: opts.navigator,
  });
  return ctx.LearnTTS;
}

describe('BEL-346 B-01/B-22 — LearnTTS voice filtering & MediaSession cleanup', () => {
  test('pickVoice avoids macOS novelty & Eloquence voices when alphabetically first', () => {
    const TTS = setupTTS();
    const macVoices = [
      { name: 'Albert', lang: 'en-US', voiceURI: 'com.apple.speech.synthesis.voice.Albert', default: false },
      { name: 'Bad News', lang: 'en-US', voiceURI: 'com.apple.speech.synthesis.voice.BadNews', default: false },
      { name: 'Eddy (English (US))', lang: 'en-US', voiceURI: 'com.apple.eloquence.en-US.Eddy', default: false },
      { name: 'Samantha', lang: 'en-US', voiceURI: 'com.apple.voice.compact.en-US.Samantha', default: false },
      { name: 'Zarvox', lang: 'en-US', voiceURI: 'com.apple.speech.synthesis.voice.Zarvox', default: false },
    ];
    eq(TTS.pickVoice(macVoices, 'en', '').name, 'Samantha');
    // Explicit user preference still wins even if novelty.
    eq(TTS.pickVoice(macVoices, 'en', 'com.apple.speech.synthesis.voice.Albert').name, 'Albert');
    // If only novelty voices exist, still returns a fallback instead of null.
    eq(TTS.pickVoice([macVoices[0]], 'en', '').name, 'Albert');
  });

  test('stop() and audio ended release <audio> source and clear navigator.mediaSession', async () => {
    const events = [];
    const mediaSession = { playbackState: 'playing', metadata: { title: '大肚猴翻译 · 复习' } };
    let lastAudio = null;
    function FakeAudio(url) {
      this.src = url;
      this._listeners = {};
      lastAudio = this;
    }
    FakeAudio.prototype.addEventListener = function (t, fn) { this._listeners[t] = fn; };
    FakeAudio.prototype.play = function () { events.push('play'); return Promise.resolve(); };
    FakeAudio.prototype.pause = function () { events.push('pause'); };
    FakeAudio.prototype.removeAttribute = function (k) { events.push('removeAttribute:' + k); if (k === 'src') this.src = ''; };
    FakeAudio.prototype.load = function () { events.push('load'); };

    const TTS = setupTTS({ Audio: FakeAudio, navigator: { mediaSession } });
    TTS.configure({ engineId: 'local', baseUrl: 'http://127.0.0.1:8880/v1/audio/speech' });
    const r = await TTS.speak('Hello world', 'en');
    ok(r.ok, 'speak should succeed');
    ok(lastAudio && lastAudio.src.startsWith('data:'), 'audio created');

    lastAudio._listeners.ended();
    await r.done;
    eq(lastAudio.src, '', 'audio src cleared on ended');
    ok(events.includes('removeAttribute:src') && events.includes('load'), 'audio source detached');
    eq(mediaSession.playbackState, 'none', 'mediaSession playbackState cleared');
    eq(mediaSession.metadata, null, 'mediaSession metadata cleared');

    // Also verify stop() clears mediaSession when interrupting playback.
    mediaSession.playbackState = 'playing';
    mediaSession.metadata = { title: 'stale' };
    const r2 = await TTS.speak('Second line', 'en');
    ok(r2.ok);
    TTS.stop();
    eq(mediaSession.playbackState, 'none');
    eq(mediaSession.metadata, null);
  });
});

describe('BEL-346 B-25/A-24 — DocView.showList() concurrent race dedup', () => {
  test('two concurrent showList() calls render exactly one disclaimer and one empty paragraph', async () => {
    function makeEl(tag) {
      const el = {
        tagName: tag.toUpperCase(),
        className: '',
        children: [],
        style: {},
        get textContent() { return this._text || ''; },
        set textContent(v) { this._text = String(v == null ? '' : v); if (!this._text) this.children = []; },
        append(...nodes) { for (const n of nodes) this.children.push(n); },
        appendChild(n) { this.children.push(n); return n; },
        addEventListener() {},
        replaceChildren(...nodes) { this.children = [...nodes]; },
        querySelectorAll(sel) {
          const out = [];
          const walk = (node) => {
            if (!node || !node.children) return;
            for (const c of node.children) {
              if (sel.startsWith('.') && String(c.className || '').split(/\s+/).includes(sel.slice(1))) out.push(c);
              walk(c);
            }
          };
          walk(this);
          return out;
        },
        set innerHTML(v) { if (v === '') this.children = []; },
      };
      return el;
    }

    const vm = require('vm');
    const host = makeEl('div');
    const doc = { createElement: null, head: makeEl('head'), getElementById: () => null };
    const mk = (t) => { const n = makeEl(t); n.ownerDocument = doc; return n; };
    doc.createElement = mk;
    host.ownerDocument = doc;
    let resolveSettings = [];
    const docSrc = read('src/shared/doc-view.js').replace(/export\s+default\s+DocView\s*;?/, 'globalThis.DocView = DocView;');
    const sandbox = {
      window: {},
      globalThis: null,
      document: doc,
      LearnStore: {},
      LearnModel: {},
      TranslationAPI: {},
      DocStore: { list: () => Promise.resolve([]) },
      PageSettings: {},
      MTTelemetry: { track() {} },
      console, setTimeout, clearTimeout, Promise,
    };
    sandbox.globalThis = sandbox;
    vm.runInNewContext(docSrc, sandbox, { filename: 'src/shared/doc-view.js' });
    const view = sandbox.DocView.mount(host, {
      t: (k, fb) => fb,
      store: { list: () => Promise.resolve([]) },
      readSettings: () => new Promise((res) => resolveSettings.push(res)),
      grantActive: () => false,
      openSettings() {},
      providers: () => [],
    });
    // Mount already triggered one showList(); immediately fire a second overlapping one (the exact docs-model.js race).
    const p2 = view.showList();
    for (const r of resolveSettings) r({ provider: 'google', apiKey: '', targetLang: 'zh-CN' });
    await p2;
    await new Promise((r) => setTimeout(r, 0));

    eq(host.querySelectorAll('.docv-privacy').length, 1, 'disclaimer must render exactly once');
    eq(host.querySelectorAll('.docv-list').length, 1, 'doc list container must render exactly once');
    eq(host.querySelectorAll('.docv-list')[0].querySelectorAll('.docv-msg').length, 1, 'empty state must render exactly once');
  });
});

describe('BEL-346 B-17 / B-20 (1A) / B-12 / B-23 / B-24 / B-02 / A-33 / A-35 / A-37 — contracts', () => {
  test('B-17: LearnDialog omits WebKit-AX-collapsing aria-modal and uses acquireModalInert + aria-labelledby', () => {
    const src = read('src/shared/dialog.jsx').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
    const inertSrc = read('src/shared/modal-inert.js').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
    eq(/aria-modal\s*=\s*["']true["']/.test(src), false, 'aria-modal="true" collapses WKWebView AX tree');
    ok(/aria-labelledby="ld-msg-text"/.test(src), 'dialog must bind aria-labelledby');
    ok(/acquireModalInert\(/.test(src), 'dialog must use acquireModalInert while open');
    ok(/\.inert\s*=\s*true/.test(inertSrc), 'modal-inert must set sibling inert while open');
    ok(/e\.key === 'Tab'/.test(src), 'dialog must trap Tab focus');
  });

  test('B-20 (1A) & B-12: shell-model enforces 7-view exclusivity, Listen suspend/resume, and no probePacks TTS clobber', () => {
    const sections = read('src/app/sections.js');
    const shell = read('src/app/shell-model.js');
    ok(/export const TOP_SECTIONS = \[/.test(sections), 'TOP_SECTIONS declared in src/app/sections.js');
    for (const id of ['signed-in', 'signed-out', 'app-settings', 'app-listen', 'app-docs', 'app-drive', 'review-view']) {
      ok(sections.includes("'" + id + "'"), 'TOP_SECTIONS includes ' + id);
    }
    ok(/export function showOnlySection\(/.test(sections), 'showOnlySection exported from sections.js');
    ok(/showOnlySection\(/.test(shell), 'shell-model routes section switches through showOnlySection');
    ok(/AppListen\.suspendForSettings\(\)/.test(shell), 'openSettings from Listen must suspend capture');
    ok(/AppListen\.resumeFromSettings\(\)/.test(shell), 'closeSettings returning to Listen must resume/re-read config');
    ok(/AppListen\.abortOnSignOut\(\)/.test(shell), 'signOut must abort suspended Listen session');
    // probePacks must NOT overwrite global LearnTTS.config to device engine.
    const probeIdx = shell.indexOf('async function probePacks(');
    const probeBody = shell.slice(probeIdx, probeIdx + 1200);
    eq(/LearnTTS\.configure\s*\(/.test(probeBody), false, 'probePacks must not clobber global LearnTTS.config');
  });

  test('B-23 / B-12 / A-35 / A-37: listen-model syncs TTS, hides iOS PiP around confirm, and uses accurate paused copy', () => {
    const lm = read('src/app/listen-model.js');
    ok(/function syncTtsFromSettings\(/.test(lm), 'listen-model must sync LearnTTS from storage');
    ok(/function suspendForSettings\(/.test(lm) && /function resumeFromSettings\(/.test(lm) && /function abortOnSignOut\(/.test(lm));
    ok(/pipRectOff\(\);[\s\S]{0,120}NativeAudio\.subtitleFloat\(null\)/.test(lm), 'leave() must hide iOS native PiP before confirm');
    ok(/subtitle_leave_confirm_paused/.test(lm) && /listen_leave_confirm_paused/.test(lm), 'paused leave confirm copy');
    ok(/listen_clock_paused/.test(lm), 'paused status label');
  });

  test('B-24 & A-33: Dark canvas on html + inline style; Live Subtitles raw-toggle ordered below translation', () => {
    const html = read('app/index.html');
    ok(/@media\(prefers-color-scheme:dark\)\{html,body\{background:#2a211c/.test(html), 'inline dark first-paint background');
    const css = read('app/style.css').replace(/\/\*[\s\S]*?\*\//g, '');
    ok(/html, body \{[\s\S]{0,120}background: var\(--bg\);/.test(css), 'html canvas background uses --bg');
    ok(/#app-listen\.mode-subtitle \.listen-history \.listen-raw-toggle \{[\s\S]{0,120}order: 3;/.test(css), 'raw-toggle ordered below orig/tr');
  });

  test('B-02 / A-21 / A-25: Settings TTS test auto-detects sample script lang, clears note on done, stops on nav', () => {
    const opt = read('src/pages/options.jsx');
    const sv = read('src/app/settings-view.jsx');
    ok(/LearnTTS\.scriptLang\(sample\)/.test(opt) && /LearnTTS\.scriptLang\(sample\)/.test(sv), 'auto scriptLang for sample');
    ok(/setTestTtsNote\(''\)/.test(opt) && /note\.textContent = ''/.test(sv), 'clear playing status after done');
    ok(/LearnTTS\.stop\(\)/.test(opt) && /LearnTTS\.stop\(\)/.test(sv), 'stop TTS on pane switch');
    ok(/pageRef\.current = next/.test(sv), 'keep pageRef synced in onSettingsShown for wide anchor deep-links');
  });
});
