// test/bel346-batch2a-echo-subs-asr.test.js — BEL-346 Batch 2A regression tests:
//   1. B-21 Layer 0: NativeAudio.micMute protocol + LearnTTS JS/cloud/grant mic-mute wiring
//   2. B-21 / A-45: PTT switch clears volatile partial/partialTr, suppresses isolated 1-char CJK
//      onset bleed across pttSwitch/abutters/attribCatchup, and enforces echo gate before rivals/abutters
//   3. B-15 / B-16: makeStreamCutter revision replacement (no doubled clause) & duplicate final dedup,
//      plus native speech-bridge exact-range dedup
//   4. A-44: Live Subtitles incremental target language (cfg.otherLang) & same-language single-line pass-through
//   5. A-34: MTSubtitleBar preferredMaxLayoutWidth lock (no horizontal stretch drift)

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { describe, test, ok, eq, deepEq } = require('./harness');

const R = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(R, p), 'utf8');
const C = require('../app/listen-core.js');

describe('BEL-346 Batch 2A · B-21 Native mic-mute bridge for JS/cloud/grant TTS', () => {
  test('NativeAudio.PROTOCOL.toNative includes mic-mute and posts {type:"mic-mute", muted}', () => {
    const sent = [];
    const ctx = {
      window: {
        webkit: { messageHandlers: { mtAudio: { postMessage: (m) => sent.push(m) } } },
      },
      navigator: {},
      setTimeout, clearTimeout,
    };
    vm.runInNewContext(read('app/native-audio.js'), ctx);
    const NA = ctx.window.NativeAudio;
    ok(NA.PROTOCOL.toNative.includes('mic-mute'), 'PROTOCOL.toNative must declare mic-mute');
    eq(NA.micMute(true), true);
    eq(NA.micMute(false), true);
    deepEq(sent, [
      { type: 'mic-mute', muted: true },
      { type: 'mic-mute', muted: false },
    ]);
  });

  test('audio-bridge.swift wires mic-mute → muteInput and resets muteInput in micStop', () => {
    const sw = read('app/native/audio-bridge.swift');
    ok(sw.includes('case "mic-mute":'), 'audio-bridge.swift must handle mic-mute');
    ok(/private func setMicMute\(_ body: \[String: Any\]\)/.test(sw), 'setMicMute helper present');
    const stopIdx = sw.indexOf('private func micStop()');
    const stopSlice = sw.slice(stopIdx, stopIdx + 240);
    ok(stopSlice.includes('muteInput = false') && stopSlice.includes('muteUntil = 0'),
      'micStop must clear muteInput & muteUntil so a fresh mic start never stays stuck muted');
  });

  test('LearnTTS.speakBytes (WebAudio & <audio>) and stop() toggle NativeAudio.micMute', async () => {
    const mutes = [];
    const wav = new Uint8Array([82, 73, 70, 70, 0, 0, 0, 0]).buffer;
    let lastNode = null;
    class FakeAudioContext {
      constructor() { this.state = 'running'; this.sampleRate = 48000; this.currentTime = 0; this.destination = {}; }
      async decodeAudioData() { return { duration: 0.5 }; }
      createBuffer() { return {}; }
      createBufferSource() {
        const node = {
          buffer: null, playbackRate: { value: 1 }, onended: null,
          connect() {}, disconnect() {},
          start() { lastNode = node; },
          stop() {},
        };
        return node;
      }
    }
    const ctx = {
      console, setTimeout, clearTimeout, URL, Blob, Uint8Array, ArrayBuffer, Promise, Date, Math, Map, Set, AbortController,
      AudioContext: FakeAudioContext,
      NativeAudio: { micMute: (v) => mutes.push(!!v) },
      document: { getElementById: () => null },
      navigator: {},
      window: {
        MT_TTS_ENGINES: [{
          id: 'grant_speech', type: 'speech-compat', needsKey: true, grantOnly: true,
          defaultEndpoint: 'https://relay.example/audio/speech',
          defaultModel: 'qwen3-tts-flash', voices: ['aura-2-thalia-en'], returnsAudio: true,
        }],
      },
      LearnStore: {
        getAudio: async () => null,
        putAudio: async () => {},
      },
      WireFormat: {
        resolveEndpoint: (_b, e) => e.defaultEndpoint,
        formatFor: () => 'speech-compat',
      },
      RequestShape: {
        ownerOf: () => 'grant_speech',
        timeoutMs: () => 5000,
        build: () => ({ headers: {}, body: { model: 'qwen3-tts-flash', input: 'Hello', voice: 'aura-2-thalia-en' } }),
      },
      fetch: async () => ({
        ok: true, status: 200,
        headers: { get: () => 'audio/mpeg' },
        arrayBuffer: async () => wav,
      }),
    };
    ctx.window.AudioContext = FakeAudioContext;
    ctx.window.NativeAudio = ctx.NativeAudio;
    vm.runInNewContext(read('extension/content/learn-model.js'), ctx);
    vm.runInNewContext(read('extension/learn/tts.js'), ctx);
    ctx.LearnTTS.configure({ engineId: 'grant_speech', apiKey: 'bmg_test', keyOwner: 'grant_speech' });
    const r = await ctx.LearnTTS.speak('Excuse me, where is the restroom?', 'en');
    eq(r.ok, true, 'expected ok:true, got ' + JSON.stringify(r));
    ok(mutes.includes(true), 'speakBytes WebAudio must mute mic before playback starts');
    eq(mutes[mutes.length - 1], true, 'mic stays muted while WebAudio node is playing');
    lastNode.onended();
    await r.done;
    eq(mutes[mutes.length - 1], false, 'mic unmutes cleanly on WebAudio onended');
  });
});

describe('BEL-346 Batch 2A · B-15 & B-16 Live Subtitles ASR revision & duplicate final dedup', () => {
  test('B-15: makeStreamCutter replaces buffered fast final with formatted revision instead of doubling', () => {
    const out = [];
    let clk = 1000;
    const sc = C.makeStreamCutter((l, s) => out.push(l + '|' + s), {
      now: () => clk, flushMs: 1200, maxAgeMs: 4000,
      setTimeout: () => 1, clearTimeout: () => {},
    });
    sc.add('en-US', 'We can ship the 1st batch next Tuesday if the deposit arrives', { t0: 5000, t1: 8900 });
    clk = 1200;
    sc.add('en-US', 'We can ship the first batch next Tuesday if the deposit arrives by Friday.', { t0: 5000, t1: 9400 });
    deepEq(out, ['en-US|We can ship the first batch next Tuesday if the deposit arrives by Friday.']);
    eq(sc.pending('en-US'), '');
  });

  test('B-15 without timestamps: sameRevisionText still replaces "1st batch" with "first batch."', () => {
    const out = [];
    const sc = C.makeStreamCutter((l, s) => out.push(s), {
      flushMs: 1200, maxAgeMs: 4000, setTimeout: () => 1, clearTimeout: () => {},
    });
    sc.add('en-US', 'We can ship the 1st batch next Tuesday if the deposit arrives');
    sc.add('en-US', 'We can ship the first batch next Tuesday if the deposit arrives.');
    deepEq(out, ['We can ship the first batch next Tuesday if the deposit arrives.']);
  });

  test('B-16: makeStreamCutter drops duplicate identical final across adjacent, partial-overlap, gapped, doubled-buf, and cross-locale cases', () => {
    const sent = 'The quote already includes freight and insurance, but not customs duties.';

    // (a) exact same span
    let out = [], clk = 10000;
    let sc = C.makeStreamCutter((l, s) => out.push(s), { now: () => clk, flushMs: 1200, maxAgeMs: 4000, setTimeout: () => 1, clearTimeout: () => {} });
    sc.add('en-US', sent, { t0: 20000, t1: 24500 });
    clk = 10150;
    sc.add('en-US', sent, { t0: 20000, t1: 24500 });
    deepEq(out, [sent], 'exact span duplicate dropped');

    // (b) adjacent finalize(through:) timestamp (r.t0 === le.t1) arriving 200ms later
    out = []; clk = 10000;
    sc = C.makeStreamCutter((l, s) => out.push(s), { now: () => clk, flushMs: 1200, maxAgeMs: 4000, setTimeout: () => 1, clearTimeout: () => {} });
    sc.add('en-US', sent, { t0: 20000, t1: 24100 });
    clk = 10200;
    sc.add('en-US', sent, { t0: 24100, t1: 24500 });
    deepEq(out, [sent], 'adjacent-ts rapid duplicate dropped');

    // (c) partial overlap < 50%
    out = []; clk = 10000;
    sc = C.makeStreamCutter((l, s) => out.push(s), { now: () => clk, flushMs: 1200, maxAgeMs: 4000, setTimeout: () => 1, clearTimeout: () => {} });
    sc.add('en-US', sent, { t0: 20000, t1: 24000 });
    clk = 10300;
    sc.add('en-US', sent, { t0: 22500, t1: 27000 });
    deepEq(out, [sent], 'partial-overlap duplicate dropped');

    // (d) gapped multi-piece first utterance (asrForSpan=unavailable) + rapid duplicate
    out = []; clk = 10000;
    sc = C.makeStreamCutter((l, s) => out.push(s), { now: () => clk, flushMs: 1200, maxAgeMs: 4000, setTimeout: () => 1, clearTimeout: () => {} });
    sc.add('en-US', 'The quote already includes freight and insurance,', { t0: 20000, t1: 22000 });
    sc.add('en-US', 'but not customs duties.', { t0: 22200, t1: 24100 });
    clk = 10250;
    sc.add('en-US', sent, { t0: 20000, t1: 24500 });
    deepEq(out, [sent], 'gapped-pieces envelope still deduplicates follow-up final');

    // (e) doubled sentence inside a single buffer emission
    out = []; clk = 10000;
    sc = C.makeStreamCutter((l, s) => out.push(s), { now: () => clk, flushMs: 1200, maxAgeMs: 4000, setTimeout: () => 1, clearTimeout: () => {} });
    sc.add('en-US', `${sent} ${sent}`, { t0: 20000, t1: 24500 });
    deepEq(out, [sent], 'emitDone deduplicates doubled sentence inside one buffer');

    // (f) cross-locale duplicate (auto subtitles: en-US + zh-CN emitting the same English sentence)
    out = []; clk = 10000;
    sc = C.makeStreamCutter((l, s) => out.push(s), { now: () => clk, flushMs: 1200, maxAgeMs: 4000, setTimeout: () => 1, clearTimeout: () => {} });
    sc.add('en-US', sent, { t0: 20000, t1: 24100 });
    clk = 10200;
    sc.add('zh-CN', sent, { t0: 20050, t1: 24200 });
    deepEq(out, [sent], 'cross-locale rapid identical long sentence dropped');

    // (g) Real macOS trace replay: leading ".." punctuation final [15391, 16291] triggers partialWorthRescue (rescued=true)
    // emitting the whole sentence, then 3-5ms later formal finals for [16291, 20383] arrive in pieces — must produce ONLY 1 card
    // and still admit the next real utterance ("Sure.").
    out = []; clk = 10000;
    sc = C.makeStreamCutter((l, s) => out.push(s), { now: () => clk, flushMs: 1200, maxAgeMs: 4000, setTimeout: () => 1, clearTimeout: () => {} });
    sc.add('en-US', sent, { t0: 15391, t1: 16291, rescued: true });
    clk = 10003; sc.add('en-US', 'the', { t0: 16291, t1: 16771 });
    clk = 10004; sc.add('en-US', 'quote already includes freight and', { t0: 16771, t1: 18571 });
    clk = 10004; sc.add('en-US', 'insurance, but', { t0: 18571, t1: 19351 });
    clk = 10005; sc.add('en-US', 'not customs duties.', { t0: 19351, t1: 20383 });
    clk = 12480; sc.add('en-US', 'Sure.', { t0: 21135, t1: 22922 });
    deepEq(out, [sent, 'Sure.'], 'rescued leading-punct burst with bogus t0/t1 must not duplicate formal chunks');

    // (h) Same rescued burst when first word "the" is held/dropped and pieces arrive standalone on empty buf
    out = []; clk = 10000;
    sc = C.makeStreamCutter((l, s) => out.push(s), { now: () => clk, flushMs: 1200, maxAgeMs: 4000, setTimeout: () => 1, clearTimeout: () => {} });
    sc.add('en-US', sent, { t0: 15391, t1: 16291, rescued: true });
    clk = 10004; sc.add('en-US', 'quote already includes freight and', { t0: 16771, t1: 18571 });
    clk = 10004; sc.add('en-US', 'insurance, but', { t0: 18571, t1: 19351 });
    clk = 10005; sc.add('en-US', 'not customs duties.', { t0: 19351, t1: 20383 });
    deepEq(out, [sent], 'standalone trailing formal chunks after rescued emission are all deduplicated');
  });

  test('B-16 guard: genuinely repeated sentence with disjoint later timestamps is preserved', () => {
    const out = [];
    let clk = 10000;
    const sc = C.makeStreamCutter((l, s) => out.push(s), {
      now: () => clk, flushMs: 1200, maxAgeMs: 4000, setTimeout: () => 1, clearTimeout: () => {},
    });
    sc.add('en-US', 'The quote already includes freight and insurance, but not customs duties.', { t0: 20000, t1: 24500 });
    clk = 15000;
    sc.add('en-US', 'The quote already includes freight and insurance, but not customs duties.', { t0: 25000, t1: 29500 });
    eq(out.length, 2, 'disjoint later repeat must NOT be dropped');
  });

  test('MTSelfHostedTranscriber isolates utterances via utteranceEpoch + utterBuf clear & resets on stop', () => {
    const e1 = read('app/native/e1-sensevoice.swift');
    ok(e1.includes('utteranceEpoch += 1'), 'MTSelfHostedTranscriber must bump utteranceEpoch on finalize and stop');
    ok(e1.includes('utterBuf.removeAll(keepingCapacity: true)'), 'finalizeUtterance must drain utterBuf so disjoint segments never overlap');
    ok(e1.includes('let staleAfter = self.stopped || self.finalPending || (epoch != self.utteranceEpoch)'),
      'rolling draft must re-check epoch after decode so late drafts never overwrite finals');
    ok(e1.includes('stabilizer.reset()'), 'stop() and finalize must reset rolling stabilizer');
  });
});

describe('BEL-346 Batch 2A · B-21 / A-45 PTT switch isolation & onset-bleed suppression', () => {
  test('attribCatchupDecide drops isolated 1-char Han onset bleed ("其") when lid is locked to en', () => {
    const common = { mode: 'conv', candidates: ['zh', 'en'], registry: null };
    const bleed = C.attribCatchupDecide(Object.assign({}, common, {
      phase: 'flush', base: 'zh', locale: 'zh-CN', lid: 'en',
      text: '其', script: 'Han', wantScript: 'Han', shapeGarbage: false, batchHasMultiChar: false,
    }));
    eq(bleed.action, 'drop');
    eq(bleed.why, 'short-bleed');

    // BEL-337 S4 multi-char batch companion ("背" alongside "我把外套挂在椅") must STILL be admitted!
    const companion = C.attribCatchupDecide(Object.assign({}, common, {
      phase: 'flush', base: 'zh', locale: 'zh-CN', lid: 'en',
      text: '背', script: 'Han', wantScript: 'Han', shapeGarbage: false, batchHasMultiChar: true,
    }));
    eq(companion.action, 'admit');
    eq(companion.why, 'script-unique');
  });

  test('listen-model.js clears partials/inc on PTT switch and gates echo BEFORE rivals/abutters', () => {
    const src = read('src/app/listen-model.js');
    const clearFn = src.slice(src.indexOf('function clearPartials()'), src.indexOf('function clearPartials()') + 120);
    ok(clearFn.includes("partialRec = ''"), 'clearPartials must clear partialRec so late inc callbacks cannot resurrect partialTr');

    const toggleFn = src.slice(src.indexOf('function pttToggle'), src.indexOf('function pttStop'));
    ok(toggleFn.includes('clearPartials()'), 'pttToggle switch must clear stale partials (A-45)');
    ok(toggleFn.includes('inc.reset()'), 'pttToggle switch must reset incremental translator (A-45)');
    ok(toggleFn.includes('attribCatchupClear()'), 'pttToggle switch must clear prior-turn catchup queue (B-21)');

    const intake = src.slice(src.indexOf('const intakeFinal = (ev0) =>'), src.indexOf('const vadMs ='));
    const echoIdx = intake.indexOf('echo.isEcho(textNow');
    const spanIdx = intake.indexOf('const span = spanOf(ev)');
    ok(echoIdx > 0 && spanIdx > 0 && echoIdx < spanIdx,
      'echo gate MUST execute before spanOf / rivals / abutters so speaker echo cannot bypass via liveSpans');
  });
});

describe('BEL-346 Batch 2A · A-44 Live Subtitles target lang & same-language pass-through + A-34 bar width lock', () => {
  test('listen-model.js incremental translator uses cfg.otherLang for oneWay subtitles & passRow skips src===dst', () => {
    const src = read('src/app/listen-model.js');
    const incBlock = src.slice(src.indexOf('inc = C.makeIncremental'), src.indexOf('inc.result('));
    ok(incBlock.includes('C.modeOf(session).oneWay') && incBlock.includes('translate(text, cfg.otherLang)'),
      'Live Subtitles inc translator must target cfg.otherLang (译成), never cfg.myLang');
    const passBlock = src.slice(src.indexOf('async function passRow'), src.indexOf('function retranslate'));
    ok(passBlock.includes("c.mode === 'subtitle'") && passBlock.includes('row.sameLang = true'),
      'passRow must short-circuit same-language subtitle rows without calling LLM');
    const subFinalBlock = src.slice(src.indexOf('function subFinal(row)'), src.indexOf('function subState'));
    ok(subFinalBlock.includes('row.sameLang') && subFinalBlock.includes("tr: ''"),
      'subFinal must send { orig: row.text, tr: "" } for sameLang rows so floating bar & PiP render single-line');
  });

  test('listen-view.jsx omits pending placeholder for sameLang rows and style.css elevates same-lang orig', () => {
    const view = read('src/app/listen-view.jsx');
    const css = read('app/style.css');
    ok(view.includes('r.sameLang && !r.tr'), 'HistoryRow must omit pending placeholder on sameLang rows');
    ok(view.includes("same-lang"), 'HistoryRow must apply same-lang class');
    ok(css.includes('.listen-row.same-lang .listen-orig'), 'style.css must render same-lang subtitle text prominently');
  });

  test('A-34: subtitle-bar.swift locks preferredMaxLayoutWidth & low horizontal compression resistance', () => {
    const bar = read('app/native/subtitle-bar.swift');
    ok(bar.includes('setContentCompressionResistancePriority(.defaultLow, for: .horizontal)'),
      'MTSubtitleBar labels must not force horizontal expansion');
    ok(bar.includes('trLabel.preferredMaxLayoutWidth = maxW') && bar.includes('origLabel.preferredMaxLayoutWidth = maxW'),
      'fitHeight must pin preferredMaxLayoutWidth to panel width');
  });
});
