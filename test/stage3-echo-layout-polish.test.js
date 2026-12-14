'use strict';
// Stage 3 Release 1.23.6 regression guards:
//   1. B-21 warm WebAudio micMute lead-in delay (tts.js) + 0.55s native tail (audio-bridge.swift)
//   2. Conversation cross-lang self-speaking suppression, post-pause AutoSpeak block, & segEmit partialTr clear
//   3. Wide >=720px #signed-out #status clearance & Live Subtitles .subs-stage-host stretch
//   4. Narrow <720px Extension Options: hide duplicate .page-header + localized UI_LANG_ENDONYMS

const fs = require('fs');
const path = require('path');
const { describe, test, ok, loadModule } = require('./harness');

const ROOT = path.join(__dirname, '..');
const AUDIO_BRIDGE = fs.readFileSync(path.join(ROOT, 'app/native/audio-bridge.swift'), 'utf8');
const LISTEN_MODEL = fs.readFileSync(path.join(ROOT, 'src/app/listen-model.js'), 'utf8');
const APP_CSS = fs.readFileSync(path.join(ROOT, 'app/style.css'), 'utf8');
const OPT_CSS = fs.readFileSync(path.join(ROOT, 'extension/options/options.css'), 'utf8');
const OPT_JSX = fs.readFileSync(path.join(ROOT, 'src/pages/options.jsx'), 'utf8');

describe('Stage 3 Release 1.23.6 — B-21 Echo, Post-Pause AutoSpeak & Layout Polish', () => {
  test('tts.js: warm AudioContext with NativeAudio.micMute offsets playback start >= 0.14s after micMute(true)', async () => {
    const events = [];
    let nowSec = 10.0;
    const fakeAudioCtx = {
      state: 'running',
      sampleRate: 24000,
      get currentTime() { return nowSec; },
      destination: {},
      decodeAudioData: async () => ({ duration: 1.0 }),
      createBuffer: (ch, len, sr) => ({ ch, len, sr }),
      createBufferSource() {
        const node = {
          buffer: null,
          playbackRate: { value: 1 },
          onended: null,
          connect() {},
          disconnect() {},
          start(when) {
            events.push({ type: 'start', when, delta: +(when - nowSec).toFixed(3) });
            setTimeout(() => { if (node.onended) node.onended(); }, 5);
          },
          stop() {},
        };
        return node;
      },
    };
    const WireFormat = require('../extension/content/wire-format.js');
    const LearnModel = require('../extension/content/learn-model.js');
    const ctx = loadModule(['content/request-shape.js', 'learn/tts.js'], {
      window: {
        MT_TTS_ENGINES: [{
          id: 'test_cloud',
          type: 'speech-compat',
          returnsAudio: true,
          defaultEndpoint: 'https://example.invalid/v1/audio/speech',
          defaultModel: 'tts-1',
          defaultVoice: 'Jennifer',
          needsKey: false,
        }],
      },
      WireFormat,
      LearnModel,
      LearnStore: { getAudio: async () => null, putAudio: async () => {} },
      fetch: async () => ({
        ok: true,
        status: 200,
        headers: { get: () => 'audio/mpeg' },
        arrayBuffer: async () => new Uint8Array([0x49, 0x44, 0x33, 0x03, 0x00, 0x00, 0x00, 0x00]).buffer,
      }),
      AudioContext: function () { return fakeAudioCtx; },
      NativeAudio: {
        micMute(on) { events.push({ type: 'micMute', on: !!on }); },
      },
    });
    const tts = ctx.LearnTTS;
    tts.configure({ engineId: 'test_cloud', apiKey: 'k', baseUrl: 'https://example.invalid/v1/audio/speech' });

    // First call warms AudioContext (wasCold -> 0.55s); second call reuses warm AudioContext!
    const r1 = await tts.speak('First turn', 'en');
    ok(r1 && r1.ok, 'turn 1 speak ok: ' + JSON.stringify(r1));
    await r1.done;
    events.length = 0;

    nowSec = 25.0;
    const r2 = await tts.speak('Second turn', 'zh-CN');
    ok(r2 && r2.ok, 'turn 2 speak ok: ' + JSON.stringify(r2));
    await r2.done;

    const muteOnIdx = events.findIndex((e) => e.type === 'micMute' && e.on === true);
    const startEvt = events.find((e) => e.type === 'start');
    const unmutedAfter = muteOnIdx >= 0 && events.slice(muteOnIdx + 1).some((e) => e.type === 'micMute' && e.on === false);
    ok(muteOnIdx >= 0, 'turn 2 must call NativeAudio.micMute(true)');
    ok(startEvt && startEvt.delta >= 0.14, 'warm AudioContext with micMute must delay start >= 0.14s, got ' + JSON.stringify(startEvt));
    ok(unmutedAfter, 'turn 2 must unmute onended: ' + JSON.stringify(events));
  });

  test('audio-bridge.swift: mic mute release tail is >= 0.55s', () => {
    const m = /muteUntil\s*=\s*Date\(\)\.timeIntervalSince1970\s*\+\s*([0-9.]+)/.exec(AUDIO_BRIDGE);
    ok(m && Number(m[1]) >= 0.55, 'expected muteUntil tail >= 0.55s, got ' + (m ? m[1] : 'missing'));
  });

  test('listen-model.js: cross-lang self-speaking gate, post-pause AutoSpeak skip, and segEmit partialTr reset', () => {
    ok(/function isConvSelfSpeaking\(\)/.test(LISTEN_MODEL), 'missing isConvSelfSpeaking helper');
    ok(/if \(isConvSelfSpeaking\(\) \|\| echo\.playingLangs\(Date\.now\(\)\)\.has\(base\)\)/.test(LISTEN_MODEL),
      'intakeFinal must block cross-lang echo during conv AutoSpeak');
    ok(/if \(isConvSelfSpeaking\(\) \|\| \(base && echo\.playingLangs\(Date\.now\(\)\)\.has\(base\)\)\) return;/.test(LISTEN_MODEL),
      'partial handler must block cross-lang echo during conv AutoSpeak');
    ok(/stoppedByUser\s*=\s*phase\s*===\s*'ended'\s*\|\|\s*\(phase\s*===\s*'paused'\s*&&\s*pauseReason\s*===\s*'user'\)/.test(LISTEN_MODEL),
      'autoSpeak must skip when user has paused or ended the session');
    ok(/if \(list\.length\)\s*\{\s*partialTr\s*=\s*'';/.test(LISTEN_MODEL),
      'segEmit must clear stale partialTr on finalize');
  });

  test('app/style.css: wide >=720px #signed-out reserves space for #status and Live Subtitles stage stretches cleanly', () => {
    ok(!/#signed-out:not\(\[hidden\]\)\s*\{[^}]*min-height:\s*calc\(100vh\s*-\s*40px\)/.test(APP_CSS),
      'wide #signed-out must not use calc(100vh - 40px) which clips #status');
    ok(/#signed-out:not\(\[hidden\]\)\s*\{[^}]*min-height:\s*calc\(100vh\s*-\s*88px\)/.test(APP_CSS),
      'wide #signed-out should reserve vertical margin for #status (calc(100vh - 88px))');
    ok(/#app-listen\.mode-subtitle\s+\.listen-now\.subs-stage-host\s*\{[^}]*align-self:\s*stretch;\s*height:\s*auto;/.test(APP_CSS),
      'wide Live Subtitles .subs-stage-host must use align-self: stretch; height: auto');
  });

  test('options.css & options.jsx: narrow <720px hides duplicate .page-header and maps uiLang to endonym', () => {
    ok(/\.options-shell\s+\.page-header\s*\{\s*display:\s*none;\s*\}/.test(OPT_CSS),
      'narrow options must hide .options-shell .page-header to avoid duplicate title');
    ok(/@media\s*\(min-width:\s*720px\)[\s\S]*\.options-shell\s+\.page-header\s*\{\s*display:\s*block;/.test(OPT_CSS),
      'wide options must restore .options-shell .page-header');
    ok(/const UI_LANG_ENDONYMS\s*=\s*\{[\s\S]*zh_CN:\s*'简体中文'/.test(OPT_JSX),
      'options.jsx must map uiLang codes to localized endonyms');
    ok(!/label=\{T\('ui_lang_label',\s*'界面语言'\)\}\s+value=\{s\.uiLang\s*\|\|\s*'auto'\}/.test(OPT_JSX),
      'narrow 界面语言 row must not pass raw s.uiLang code');
  });
});
