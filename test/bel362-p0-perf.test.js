// test/bel362-p0-perf.test.js — BEL-362 (T2-1): App P0 Button RT Performance Optimization Package.
//
// Red-first unit & structural tests covering all 6 P0 optimizations:
//   P0-1: Native Swift speech-bridge.swift (MTSystemSpeech cached + off-main-thread tts-probe,
//         detached sttProbe, SYS-4 Kokoro single-resident shared modelDir)
//   P0-2: drive_enter 1024x1024 canvas stall (NowPlayingArt.renderAsync via toBlob +
//         deferred pushArtwork after first paint with generation guard)
//   P0-3: listen_enter / subs_enter 7-9x flushSync burst (batched open(), subtitle skips
//         dead LearnTTS.ensureDeviceReady, cached pack readiness, non-blocking leave())
//   P0-4: SYS-1 app/chrome-shim.js O(k) storage.local.get + parsed cache + invalidation +
//         QuotaExceededError -> chrome.runtime.lastError
//   P0-5: Settings open / paintNow + paintGrant SWR & 30s TTL dedupe + visibilitychange hidden
//         guard + NativeSpeech.ttsProbe in-flight/TTL dedupe & invalidation + no redundant
//         tts-probe on repaintEngineFields + no double paintNow on uiLang switch
//   P0-6: Cold-start readPacksDone before probePacks + parallel probePacks + off-main-thread
//         MTDeviceLid/MTDeviceVad load() on probe
'use strict';

const fs = require('fs');
const path = require('path');
const { loadModule, loadSrc, describe, test, ok, eq, deepEq, tick } = require('./harness');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const stripComments = (src) => src.split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');

function sliceBetween(src, startNeedle, endNeedle) {
  const a = src.indexOf(startNeedle);
  ok(a >= 0, '找不到起点：' + startNeedle);
  const b = src.indexOf(endNeedle, a + startNeedle.length);
  ok(b > a, '找不到终点：' + endNeedle + '（起点 ' + startNeedle + '）');
  return src.slice(a, b);
}

// ── P0-1: Native Swift speech-bridge.swift ──────────────────────────────────
describe('BEL-362 P0-1 — speech-bridge.swift 主线程冻结治理 + SYS-4 Kokoro 单实例', () => {
  const SWIFT = read('app/native/speech-bridge.swift');
  const CODE = stripComments(SWIFT);

  test('★ tts-probe 不在主线程同步调 system.langs()，走缓存快路径或后台异步计算', () => {
    const dispatch = sliceBetween(CODE, 'switch type {', 'default: break');
    ok(!/case "tts-probe":[^\n]*system\.langs\(\)/.test(dispatch),
      'case "tts-probe" 仍在主线程同步调用 system.langs()（导致 Mac 80-104ms 卡顿）');
    ok(/cachedLangsIfFresh\(\)/.test(dispatch) || /langsAsync\s*\{/.test(dispatch),
      'case "tts-probe" 应走 cachedLangsIfFresh() / langsAsync 异步路径');
  });

  test('★ MTSystemSpeech 提供线程安全 NSLock + TTL 缓存与后台队列 langsAsync', () => {
    const sys = sliceBetween(CODE, 'final class MTSystemSpeech', 'final class MTSpeechChunkBox');
    ok(/NSLock\(\)/.test(sys), 'MTSystemSpeech 缺少 NSLock 线程安全锁');
    ok(/func cachedLangsIfFresh\(\)/.test(sys), 'MTSystemSpeech 缺少 cachedLangsIfFresh()');
    ok(/func langsAsync\(/.test(sys), 'MTSystemSpeech 缺少 langsAsync(_:)');
    ok(/DispatchQueue\.global\(qos:\s*\.userInitiated\)\.async/.test(sys),
      'MTSystemSpeech.langsAsync 必须在 DispatchQueue.global(qos: .userInitiated) 上调用 AVSpeechSynthesisVoice.speechVoices()');
  });

  test('★ sttProbe 使用 Task.detached 避免继承 @MainActor 在主线程同步运行', () => {
    const fn = sliceBetween(CODE, 'private func sttProbe(', 'private func sttAssets(');
    ok(/Task\.detached\(/.test(fn), 'sttProbe 应使用 Task.detached 脱离主线程执行');
    ok(/MTPerfSpans\.begin\("speech\.sttProbe"\)/.test(fn), 'sttProbe 必须保留 MTPerfSpans 探针');
  });

  test('★ SYS-4: 端侧神经 TTS 严守单实例驻留上限（Pokka / Kokoro-ORT / Mac Qwen3 切换互斥驱逐，零 SherpaOnnxOfflineTts 残留）', () => {
    const speak = sliceBetween(CODE, 'func speak(_ body: [String: Any])', 'func stop()');
    ok(!/SherpaOnnxOfflineTtsWrapper/.test(speak), 'BEL-525 Phase 2 严禁再残留 SherpaOnnxOfflineTtsWrapper');
    const unloadKokoroIdx = speak.indexOf('MTOrtTtsManager.shared.unloadKokoro()');
    const synthPokkaIdx = speak.indexOf('MTPokkaTtsManager.shared.synthesize(');
    ok(unloadKokoroIdx > 0 && synthPokkaIdx > 0 && unloadKokoroIdx < synthPokkaIdx,
      '硬 RSS 不变量：装载 Pokka 前必须先驱逐 Kokoro-ORT 实例，防止双多语 TTS 叠峰');
    const unloadPokkaIdx = speak.indexOf('MTPokkaTtsManager.shared.unload()', synthPokkaIdx);
    const synthKokoroIdx = speak.indexOf('MTOrtTtsManager.shared.synthesizeKokoro(');
    ok(unloadPokkaIdx > 0 && synthKokoroIdx > 0 && unloadPokkaIdx < synthKokoroIdx,
      '硬 RSS 不变量：切回 Kokoro-ORT 前必须先卸载 PokkaHandle');
    ok(/MTOrtTtsManager\.shared\.unloadAll\(\)/.test(speak) && /MTMacFlagshipTts\.shared\.unload\(\)/.test(speak),
      '硬 RSS 不变量：Mac 旗舰与轻量端侧 TTS 切换必须双向互斥卸载');
  });
});

// ── P0-2: drive_enter 1024×1024 Canvas Stall ────────────────────────────────
describe('BEL-362 P0-2 — NowPlayingArt.renderAsync 与 driving-model 首帧后延后封面', () => {
  test('★ NowPlayingArt 保留同步 render()，并新增 renderAsync() 优先走 canvas.toBlob + FileReader（不调同步 toDataURL）', async () => {
    let toBlobCalls = 0;
    let toDataUrlCalls = 0;
    const fakeCtx = {
      fillStyle: '', font: '', textBaseline: '', shadowColor: '', shadowBlur: 0, shadowOffsetY: 0,
      fillRect() {}, save() {}, restore() {}, beginPath() {}, moveTo() {}, arcTo() {},
      closePath() {}, fill() {}, fillText() {},
      measureText(s) { return { width: String(s || '').length * 10 }; },
    };
    const fakeCanvas = {
      width: 0, height: 0,
      getContext() { return fakeCtx; },
      toBlob(cb, mime) { toBlobCalls++; setTimeout(() => cb({ mime, size: 123 }), 0); },
      toDataURL() { toDataUrlCalls++; return 'data:image/png;base64,SYNC'; },
    };
    class FakeFileReader {
      readAsDataURL(blob) {
        this.result = 'data:' + (blob && blob.mime || 'image/png') + ';base64,ASYNCBLOB';
        setTimeout(() => this.onload && this.onload(), 0);
      }
    }
    const A = loadModule('../app/now-playing-art.js', {
      window: {},
      document: {
        documentElement: {},
        createElement: () => fakeCanvas,
      },
      getComputedStyle: () => ({ getPropertyValue: () => '' }),
      FileReader: FakeFileReader,
    }).NowPlayingArt;

    eq(typeof A.render, 'function', '同步 render() 必须保留');
    eq(typeof A.renderAsync, 'function', '缺少 renderAsync() 导出');
    const url = await A.renderAsync({ badge: '1/5', text: 'Hello', tr: '你好' });
    eq(url, 'data:image/png;base64,ASYNCBLOB');
    eq(toBlobCalls, 1, 'renderAsync 应走 canvas.toBlob 异步编码');
    eq(toDataUrlCalls, 0, '支持 toBlob 时不得走阻塞主线程的同步 toDataURL');
  });

  test('★ NowPlayingArt.renderAsync 在无 toBlob 宿主上平滑回落到 toDataURL', async () => {
    const fakeCtx = {
      fillStyle: '', font: '', textBaseline: '', shadowColor: '', shadowBlur: 0, shadowOffsetY: 0,
      fillRect() {}, save() {}, restore() {}, beginPath() {}, moveTo() {}, arcTo() {},
      closePath() {}, fill() {}, fillText() {},
      measureText(s) { return { width: String(s || '').length * 10 }; },
    };
    const fakeCanvas = {
      width: 0, height: 0,
      getContext() { return fakeCtx; },
      toDataURL() { return 'data:image/png;base64,FALLBACK'; },
    };
    const A = loadModule('../app/now-playing-art.js', {
      window: {},
      document: { documentElement: {}, createElement: () => fakeCanvas },
      getComputedStyle: () => ({ getPropertyValue: () => '' }),
    }).NowPlayingArt;

    eq(await A.renderAsync({ badge: '1/5', text: 'Hello', tr: '你好' }), 'data:image/png;base64,FALLBACK');
  });

  test('★ driving-model openCard 将封面推迟到首帧后；提前 stop() 时取消过期封面绘制', async () => {
    const rafQueue = [];
    let rafSeq = 0;
    const timers = [];
    let timerSeq = 0;
    const artworkCalls = [];
    let renderAsyncCalls = 0;
    let renderSyncCalls = 0;

    function loadDrivingEnv() {
      const els = {
        'app-drive': { hidden: false },
        'app-drive-start': { hidden: false, querySelector: () => ({ textContent: '' }) },
        'app-drive-need-tts': { hidden: true },
        'app-drive-need-tts-why': { textContent: '' },
        'app-drive-need-tts-go': { textContent: '' },
      };
      const sb = {
        window: { addEventListener() {}, MT_PROVIDERS: [], MT_TTS_ENGINES: [{ id: 'browser', type: 'browser', returnsAudio: false }], MT_STT_ENGINES: [] },
        document: { getElementById: (id) => els[id] || null, addEventListener() {}, visibilityState: 'visible' },
        navigator: { language: 'zh-CN' },
        chrome: { storage: { onChanged: { addListener() {} }, local: { get: (_, cb) => cb({}), set: (_, cb) => cb && cb() } }, i18n: { getMessage: () => '', getUILanguage: () => 'zh-CN' } },
        requestAnimationFrame: (fn) => { const id = ++rafSeq; rafQueue.push({ id, fn }); return id; },
        cancelAnimationFrame: (id) => { const i = rafQueue.findIndex((x) => x.id === id); if (i >= 0) rafQueue.splice(i, 1); },
        setTimeout: (fn, ms) => { const id = ++timerSeq; timers.push({ id, fn, ms }); return id; },
        clearTimeout: (id) => { const i = timers.findIndex((x) => x.id === id); if (i >= 0) timers.splice(i, 1); },
        PageSettings: { read: async () => ({ ok: true, data: { uiLang: 'zh_CN', ttsEngine: 'browser', drivePlayNotes: false } }), write: async () => {} },
        LearnTTS: {
          DEFAULTS: { engineId: '' },
          configure() {},
          engine: () => ({ id: 'browser', type: 'browser', returnsAudio: false }),
          available: async () => ({ ok: true }),
          speak: async () => ({ ok: true, done: new Promise(() => {}) }),
          prefetch: async () => ({ ok: true }),
          stop() {},
        },
        LearnNotes: { configure() {}, resolveConfig: () => ({}), capable: () => false },
        LearnTranslateFill: { configure() {}, resolveConfig: () => ({}), cached: async () => null },
        LearnStore: {
          allItems: async () => [{ id: 'c1', text: 'Hello world.', tr: '你好世界。', lang: 'en', state: 'learning' }],
          allReviews: async () => [],
        },
        LearnScheduler: {
          DEFAULTS: { dailyNew: 15 },
          introducedToday: () => 0,
          buildDeck: (items) => items,
        },
        LearnDriving: {
          DEFAULT_MODE: 'sequential',
          MODES: ['sequential', 'shuffle', 'loop', 'repeat-one'],
          isPausedLike: (n) => n === 'paused',
          buildOrder: (len) => Array.from({ length: len }, (_, i) => i),
          cardPlan: () => ({ segments: [{ what: 'source', pass: 1 }] }),
          peekNext: () => null,
          reduce: (st, ev) => {
            if (ev === 'card_ready') return { state: { name: 'speaking', seg: 0 }, effects: [] };
            if (ev === 'tap_stop') return { state: { name: 'idle' }, effects: [] };
            return { state: st, effects: [] };
          },
        },
        NativeAudio: {
          available: () => true,
          ready: () => true,
          suspends: () => false,
          mediaAvailable: () => true,
          platform: () => 'macos',
          artSizes: () => [],
          mediaActions: () => [],
          sessionStart() {},
          sessionStop() {},
          playingState() {},
          nowPlaying() {},
          artwork(k, u) { artworkCalls.push({ kind: 'bridge', k, u }); },
          artworkLocal(u) { artworkCalls.push({ kind: 'local', u }); },
          onEvent() {},
        },
        NowPlayingArt: {
          render() { renderSyncCalls++; return 'data:image/png;base64,SYNC'; },
          async renderAsync() { renderAsyncCalls++; return 'data:image/png;base64,ASYNC'; },
        },
      };
      return loadSrc('src/app/driving-model.js', 'AppDriving', sb).AppDriving;
    }

    const D = loadDrivingEnv();
    await D.start();
    // 首帧完成前（rAF/timer 尚未触发）：界面卡片文本已就绪，但 1024×1024 封面绝不能同步阻塞在 start()/openCard() 里！
    eq(D.view().cardText, 'Hello world.', '卡片文本应立即就绪');
    eq(renderSyncCalls, 0, 'openCard 不得同步调用 NowPlayingArt.render');
    eq(renderAsyncCalls, 0, 'openCard 不得在首帧绘制前触发封面绘制');
    eq(artworkCalls.length, 0, '首帧绘制前不应调用 NativeAudio.artwork');

    // 提前退出 Driving（stop()）→ 取消排队中的延后封面
    D.stop();
    while (rafQueue.length) rafQueue.shift().fn();
    while (timers.length) timers.shift().fn();
    await Promise.resolve();
    eq(renderAsyncCalls, 0, '提前 stop() 后应取消过期封面绘制');
    eq(artworkCalls.length, 0, '提前 stop() 后不得推送过期封面');

    // 正常留在 Driving → 首帧绘制后（放行 rAF + timer）异步生成并推送封面
    await D.start();
    for (let step = 0; step < 5; step++) {
      while (rafQueue.length) rafQueue.shift().fn();
      while (timers.length) timers.shift().fn();
      await Promise.resolve();
    }
    eq(renderSyncCalls, 0, '有 renderAsync 时不应退回同步 render');
    eq(renderAsyncCalls, 1, '首帧后应异步绘制一次封面');
    eq(artworkCalls.length, 1, '首帧后应推送一次封面');
    eq(artworkCalls[0].u, 'data:image/png;base64,ASYNC');
  });
});

// ── P0-3: listen_enter & subs_enter Batching + Subtitle + Non-Blocking leave ─
describe('BEL-362 P0-3 — listen-model 合并 flushSync / 字幕跳过 TTS / 非阻塞 leave()', () => {
  function makeListenEnv(opts) {
    const o = opts || {};
    const els = {};
    const makeEl = (id) => ({
      id, hidden: id === 'app-listen', textContent: '', value: '', checked: false,
      classList: { toggle() {}, add() {}, remove() {}, contains: () => false },
    });
    for (const id of ['app-listen', 'signed-in', 'signed-out', 'app-listen-note']) els[id] = makeEl(id);
    els['signed-in'].hidden = false;
    els['signed-out'].hidden = true;

    let sttProbeCalls = 0, lidProbeCalls = 0, vadProbeCalls = 0, ttsEnsureCalls = 0;
    const sb = {
      btoa: (s) => Buffer.from(String(s), 'binary').toString('base64'),
      window: {
        addEventListener() {},
        MT_FLAVOR: 'global',
        MT_PROVIDERS: [], MT_TTS_ENGINES: [{ id: 'device', type: 'device-speech' }], MT_STT_ENGINES: [],
        MT_LANGS: [{ code: 'zh', label: '中文' }, { code: 'en', label: 'English' }],
      },
      document: { getElementById: (id) => els[id] || null, addEventListener() {}, visibilityState: 'visible' },
      navigator: { language: 'zh-CN', platform: 'MacIntel', maxTouchPoints: 0 },
      chrome: {
        storage: {
          local: {
            get: (keys, cb) => setTimeout(() => cb({
              listenMyLang: 'zh', listenOtherLang: 'en', ttsEngine: 'device',
              listenPacksDone: true, listenPacksSkipped: false,
            }), 0),
            set: (_, cb) => cb && setTimeout(cb, 0),
            remove: (_, cb) => cb && setTimeout(cb, 0),
          },
          onChanged: { addListener() {} },
        },
        i18n: { getMessage: () => '', getUILanguage: () => 'zh-CN' },
      },
      LearnNotes: { resolveConfig: () => ({ provider: 'deepseek', apiKey: 'sk-test' }) },
      LearnTTS: {
        engine: () => ({ id: 'device', type: 'device-speech' }),
        stop() {},
        ensureDeviceReady: async () => { ttsEnsureCalls++; return { ok: true }; },
      },
      LearnDialog: { confirm: async () => true },
      NativeAudio: {
        available: () => true,
        suspends: () => false,
        ready: () => true,
        audioCaps: () => ({ system: 'ok', pip: false }),
        capsProbe: async () => ({ system: 'ok', pip: false }),
        micPermRead() {},
        micStart() {},
        micStop() {},
        subtitleHide() {},
        subtitleState() {},
        subtitleConfig() {},
        subtitleFloat() {},
        recordMode() {},
        sessionStart() {},
        sessionStop() {},
        playingState() {},
        onEvent() {},
      },
      NativeSpeech: {
        available: () => true,
        probe: async (locs) => { sttProbeCalls++; return { ok: true, assets: 'installed', locales: locs }; },
        probeResult: () => ({ ok: true, assets: 'installed', locales: ['zh-CN', 'en-US'] }),
        supportedLocales: () => ['zh-CN', 'en-US'],
        quota: () => ({ max: 5, reserved: ['zh-CN', 'en-US'] }),
        lidProbe: async () => { lidProbeCalls++; return { ok: true }; },
        lidResult: () => ({ ok: true }),
        vadProbe: async () => { vadProbeCalls++; return { ok: true }; },
        vadResult: () => ({ ok: true }),
        sttOpen: () => ({ sendPcm() {}, cut() {}, close() {} }),
      },
      MT_DEVICE_LID: { dir: 'speechbrain-ecapa', engine: 'ecapa', files: [] },
      MT_DEVICE_VAD: { dir: 'silero-vad', model: 'silero_vad.onnx', files: [] },
    };
    const core = loadModule('../app/listen-core.js', sb).ListenCore;
    sb.ListenCore = core;
    if (o.wrapSegmentRouter) {
      const origMake = core.makeSegmentRouter;
      core.makeSegmentRouter = (cfg) => {
        const r = origMake(cfg);
        return o.wrapSegmentRouter(r);
      };
    }
    const A = loadSrc('src/app/listen-model.js', 'AppListen', sb).AppListen;
    A.wire({ session: () => ({ userId: 'u1' }) });
    return {
      A, els,
      counts: () => ({ sttProbeCalls, lidProbeCalls, vadProbeCalls, ttsEnsureCalls }),
      resetCounts: () => { sttProbeCalls = 0; lidProbeCalls = 0; vadProbeCalls = 0; ttsEnsureCalls = 0; },
    };
  }

  test('★ open("conv") 与 open("subtitle") 同步阶段各只触发 1 次 canvas.view（告别 7-9× flushSync 爆发）', () => {
    const env = makeListenEnv();
    let flushes = 0;
    env.A.canvas.view = () => { flushes++; };

    env.A.open('conv');
    eq(flushes, 1, `open('conv') 同步阶段应只 flush 1 次，实际 ${flushes} 次`);

    flushes = 0;
    env.A.open('subtitle');
    eq(flushes, 1, `open('subtitle') 同步阶段应只 flush 1 次，实际 ${flushes} 次`);
  });

  test('★ 字幕模式 ensurePacksForPair 跳过无用的 LearnTTS.ensureDeviceReady', () => {
    const src = stripComments(read('src/app/listen-model.js'));
    const ensureFn = sliceBetween(src, 'async function ensurePacksForPair(opts)', 'async function beginPipeline()');
    ok(/if \(!epopts\.skipTts && deviceTts\(\) && mode !== 'subtitle'/.test(ensureFn),
      '字幕模式进入 ensurePacksForPair 时必须跳过 LearnTTS.ensureDeviceReady');
  });

  test('★ 已知资产就绪后再次 open("conv") 复用缓存，不再重复发 stt/lid/vad 探针', async () => {
    const env = makeListenEnv();
    env.A.open('conv');
    await tick(30);
    env.resetCounts();
    await env.A.leave();
    await tick(30);
    env.resetCounts();
    env.A.open('conv');
    await tick(30);
    const c = env.counts();
    eq(c.sttProbeCalls, 0, `已知就绪后重进 conv 不应重发 sttProbe，实际 ${c.sttProbeCalls}`);
    eq(c.lidProbeCalls, 0, `已知就绪后重进 conv 不应重发 lidProbe，实际 ${c.lidProbeCalls}`);
    eq(c.vadProbeCalls, 0, `已知就绪后重进 conv 不应重发 vadProbe，实际 ${c.vadProbeCalls}`);
  });

  test('★ leave() 立即切回 #signed-in，不阻塞在 s0.settle("end") 上，且后台仍会完成 dispose', async () => {
    let resolveSettle = null;
    let disposed = 0;
    const env = makeListenEnv({
      wrapSegmentRouter: (r) => Object.assign({}, r, {
        settle: (why) => (why === 'end' ? new Promise((res) => { resolveSettle = res; }) : Promise.resolve()),
        dispose: () => { disposed++; },
      }),
    });
    env.A.open('conv');
    await tick(30);
    // 起一场活会话，让 leave() 走 confirm -> end() -> settle('end') 路径
    await env.A.start();
    await tick(30);

    const leaveP = env.A.leave();
    // 只需一拍微任务让 LearnDialog.confirm 落定，不等 resolveSettle！
    await tick(10);
    eq(env.els['app-listen'].hidden, true, 'leave() 应立即隐藏 #app-listen，不能等 settle("end")');
    eq(env.els['signed-in'].hidden, false, 'leave() 应立即显示 #signed-in，不能等 settle("end")');
    eq(disposed, 0, 'settle("end") 尚未完成时不应提前打断 dispose');

    await leaveP;
    if (resolveSettle) resolveSettle();
    await tick(10);
    ok(disposed >= 1, '后台 settle("end") 完成后仍须调用 s0.dispose() 清理资源');
  });
});

// ── P0-4: SYS-1 app/chrome-shim.js O(k) + Parsed Cache + QuotaExceededError ─
describe('BEL-362 P0-4 — SYS-1 app/chrome-shim.js O(k) 查找 + 解析缓存 + QuotaExceededError', () => {
  function makeInstrumentedShim(opts) {
    const o = opts || {};
    const store = new Map();
    const stats = { keyCalls: 0, lengthReads: 0, getItemCalls: 0, parseCalls: 0 };
    const winListeners = {};
    const fakeLs = {
      get length() { stats.lengthReads++; return store.size; },
      key(i) { stats.keyCalls++; return [...store.keys()][i] || null; },
      getItem(k) { stats.getItemCalls++; return store.has(k) ? store.get(k) : null; },
      setItem(k, v) {
        if (o.throwOnSet && o.throwOnSet(k, v)) {
          const e = new Error('The quota has been exceeded.');
          e.name = 'QuotaExceededError';
          throw e;
        }
        store.set(k, String(v));
      },
      removeItem(k) { store.delete(k); },
    };
    const origParse = JSON.parse;
    const fakeJSON = {
      stringify: JSON.stringify,
      parse(s) { stats.parseCalls++; return origParse(s); },
    };
    const win = {
      addEventListener(ev, fn) { (winListeners[ev] = winListeners[ev] || []).push(fn); },
      dispatchStorage(e) { for (const fn of (winListeners.storage || [])) fn(e); },
    };
    const ctx = loadModule('../app/chrome-shim.js', {
      window: win,
      localStorage: fakeLs,
      JSON: fakeJSON,
      console: { log() {}, warn() {}, error() {} },
    });
    return {
      chrome: ctx.window.chrome,
      win,
      store,
      stats,
      resetStats() { stats.keyCalls = 0; stats.lengthReads = 0; stats.getItemCalls = 0; stats.parseCalls = 0; },
    };
  }

  const get = (c, q) => new Promise((r) => c.storage.local.get(q, r));
  const set = (c, items) => new Promise((r) => c.storage.local.set(items, () => r(c.runtime.lastError)));
  const remove = (c, keys) => new Promise((r) => c.storage.local.remove(keys, r));

  test('★ O(k) 查找：50 键表里查 2 键，0 次 localStorage.key / 0 次 length 扫描，仅读目标 2 键', async () => {
    const env = makeInstrumentedShim();
    for (let i = 0; i < 50; i++) env.store.set('mt:k' + i, JSON.stringify({ n: i, arr: [1, 2] }));
    env.resetStats();

    const r1 = await get(env.chrome, ['k1', 'k2']);
    eq(env.stats.keyCalls, 0, '按 key 列表查询不得全表扫描 localStorage.key()');
    eq(env.stats.lengthReads, 0, '按 key 列表查询不得读 localStorage.length');
    eq(env.stats.getItemCalls, 2, '应只查请求的 2 个键');
    deepEq(r1, { k1: { n: 1, arr: [1, 2] }, k2: { n: 2, arr: [1, 2] } });

    // 第二次读命中解析缓存：0 次 JSON.parse；且返回对象隔离（修改不影响缓存）
    r1.k1.arr.push(999);
    env.resetStats();
    const r2 = await get(env.chrome, ['k1', 'k2']);
    eq(env.stats.parseCalls, 0, '命中缓存后不应重复 JSON.parse');
    deepEq(r2.k1, { n: 1, arr: [1, 2] }, '调用方修改返回值不得污染内存缓存');
  });

  test('★ set / remove / 外部 storage 事件 / 同窗直写均准确失效或刷新缓存，keys==null 仍全量返回', async () => {
    const env = makeInstrumentedShim();
    await set(env.chrome, { a: { v: 1 }, b: 2 });
    env.resetStats();
    deepEq(await get(env.chrome, ['a']), { a: { v: 1 } });
    eq(env.stats.parseCalls, 0, 'set() 后内存缓存应已热，get() 零 parse');

    // remove 失效
    await remove(env.chrome, 'a');
    deepEq(await get(env.chrome, ['a', 'b']), { b: 2 });

    // 外部 window storage 事件失效
    env.store.set('mt:b', JSON.stringify(99));
    env.win.dispatchStorage({ key: 'mt:b' });
    deepEq(await get(env.chrome, ['b']), { b: 99 });

    // keys == null 仍返回全部 mt: 键
    deepEq(await get(env.chrome, null), { b: 99 });
  });

  test('★ QuotaExceededError 传播到回调期的 chrome.runtime.lastError，回调后复位 undefined', async () => {
    const env = makeInstrumentedShim({ throwOnSet: (k) => k === 'mt:big' });
    const errInCb = await set(env.chrome, { big: 'x' });
    ok(errInCb && /quota/i.test(String(errInCb.message || '')),
      'QuotaExceededError 必须在回调期挂到 chrome.runtime.lastError：' + JSON.stringify(errInCb));
    eq(env.chrome.runtime.lastError, undefined, '回调结束后 chrome.runtime.lastError 必须复位为 undefined');
  });
});

// ── P0-5: Settings Open / paintNow / paintGrant SWR & ttsProbe Dedupe ───────
describe('BEL-362 P0-5 — ttsProbe 去重缓存 + Settings SWR/并行/防重复重绘', () => {
  test('★ NativeSpeech.ttsProbe 并发去重、TTL 缓存、ensureAssets/invalidate/force 正确失效', async () => {
    const posted = [];
    const window = { webkit: { messageHandlers: { mtSpeech: { postMessage: (m) => posted.push(m) } } } };
    const NS = loadModule('../app/native-speech.js', { window }).NativeSpeech;
    const models = [{ lang: 'zh', dir: 'kokoro-zh-en' }, { lang: 'en', dir: 'kokoro-zh-en' }];

    // 并发两次只发 1 条 tts-probe
    const p1 = NS.ttsProbe(models);
    const p2 = NS.ttsProbe(models);
    eq(posted.filter((m) => m.type === 'tts-probe').length, 1, '并发 ttsProbe 应合并为 1 条原生消息');
    NS._fromNative({ type: 'tts-state', state: 'ready', langs: ['zh', 'en'], system: true, systemLangs: ['zh', 'en'] });
    const [r1, r2] = await Promise.all([p1, p2]);
    eq(r1.ok, true);
    eq(r2.ok, true);

    // TTL 内再次调用：0 条新原生消息
    const r3 = await NS.ttsProbe(models);
    eq(r3.ok, true);
    eq(posted.filter((m) => m.type === 'tts-probe').length, 1, 'TTL 内重复 ttsProbe 不应再发原生消息');

    // invalidateTtsProbe 或 force:true 强制刷新
    NS.invalidateTtsProbe();
    const p4 = NS.ttsProbe(models);
    eq(posted.filter((m) => m.type === 'tts-probe').length, 2, 'invalidateTtsProbe 后应重新探测');
    NS._fromNative({ type: 'tts-state', state: 'assets', langs: [], system: true, systemLangs: ['zh', 'en'] });
    eq((await p4).ok, false);

    // ensureAssets('tts', ...) 开始时清缓存
    const dl = NS.ensureAssets('tts', models, () => {});
    NS._fromNative({ type: 'tts-state', state: 'ready', langs: ['zh', 'en'], system: true, systemLangs: ['zh', 'en'] });
    await dl;
    const p5 = NS.ttsProbe(models);
    eq(posted.filter((m) => m.type === 'tts-probe').length, 3, 'tts 下载安装后缓存应失效以获取新状态');
    NS._fromNative({ type: 'tts-state', state: 'ready', langs: ['zh', 'en'], system: true, systemLangs: ['zh', 'en'] });
    eq((await p5).ok, true);
  });

  test('★ settings-view: repaintEngineFields 不触发设备 TTS 探针；visibilitychange 隐藏态早退；paintGrant SWR+30s TTL；paintNow 并行读且同步更新 uiLangNow', () => {
    const VIEW = stripComments(read('src/app/settings-view.jsx'));

    // 1. repaintEngineFields 只切可见性，不再调 paintTtsFields -> paintTtsPack -> deviceStatus
    const repaint = sliceBetween(VIEW, 'function repaintEngineFields()', 'async function paintEnhanced()');
    ok(!/paintTtsPack\(/.test(repaint) && !/paintTtsFields\(/.test(repaint),
      'repaintEngineFields 不得触发 paintTtsPack/deviceStatus 探测风暴（只应更新字段与离线行显隐）');

    // 2. visibilitychange 在 #app-settings 隐藏时早退
    const vis = sliceBetween(VIEW, 'const onVis = () => {', "document.addEventListener('visibilitychange'");
    ok(/app-settings/.test(vis) && /\.hidden/.test(vis),
      'visibilitychange 必须先检查 #app-settings.hidden，设置页关闭时不做无用 paintGrant');

    // 3. paintGrant 具备 SWR（先画缓存再后台刷新）与 30s TTL / in-flight 去重
    const grantFn = sliceBetween(VIEW, 'async function paintGrant(', 'useEffect(() => {');
    ok(/30000|30_000|GRANT_TTL_MS/.test(VIEW), 'paintGrant 缺少 30s TTL 节流常量');
    ok(/grantRefreshInflight/.test(grantFn), 'paintGrant 缺少在途去重 ref');
    const renderAt = grantFn.indexOf('commitGrant(baseCur)');
    const refreshAt = grantFn.indexOf('Quota.refresh(');
    ok(renderAt > 0 && refreshAt > renderAt,
      'paintGrant 必须走 SWR：先用缓存余额渲染（commitGrant(baseCur)），再后台触发 Quota.refresh');

    // 4. paintNow 同步置 uiLangNow.current 防 #ui-lang 切换二次重绘，并用 Promise.all 并行独立读取
    const paintFn = sliceBetween(VIEW, 'async function paintNow(', 'useEffect(() => {');
    const firstAwait = paintFn.indexOf('await ');
    const uiLangSet = paintFn.indexOf('uiLangNow.current =');
    ok(uiLangSet > 0 && uiLangSet < firstAwait,
      'paintNow 必须在首个 await 前同步写入 uiLangNow.current，避免 useLayoutEffect([visibleUiLang]) 重复触发第二次 paintNow');
    ok(/Promise\.all\(\[[\s\S]*LearnStore\.stats\(\)[\s\S]*LearnStore\.allItems\(\)/.test(paintFn),
      'paintNow 应通过 Promise.all 并行独立读取（设置 + stats + reviews + items + sources）');
  });
});

// ── P0-6: Cold-Start Probe Reorder & Off-Main-Thread LID/VAD Load ───────────
describe('BEL-362 P0-6 — 冷启先判 readPacksDone + probePacks 并行 + LID/VAD 后台加载', () => {
  const SHELL = stripComments(read('src/app/shell-model.js'));
  const SWIFT = stripComments(read('app/native/speech-bridge.swift'));

  test('★ paintFirstRun 在 probePacks 之前先检查 readPacksDone()，已完成且非跳过/管理态直接放行首页', () => {
    const fn = sliceBetween(SHELL, 'async function paintFirstRun(session)', 'async function loadPackSelection(ui)');
    const readDoneAt = fn.indexOf('readPacksDone()');
    const probeAt = fn.indexOf('await probePacks()');
    ok(readDoneAt > 0 && probeAt > 0 && readDoneAt < probeAt,
      'paintFirstRun 必须先读 readPacksDone()，再决定是否阻塞 await probePacks()');
    const fastSlice = fn.slice(readDoneAt, probeAt);
    ok(/return;/.test(fastSlice), 'readPacksDone() 为真且无需展示包屏时应在 probePacks() 前直接放行返回');
  });

  test('★ probePacks 使用 Promise.all 并行独立探针（TTS / ASR / LID / VAD）', () => {
    const fn = sliceBetween(SHELL, 'async function probePacks()', 'function packsState(s)');
    ok(/Promise\.all\(/.test(fn), 'probePacks 应使用 Promise.all 并行独立探针，而非串行逐个 await');
    ok(!/for \(const code of asrLangs\)[\s\S]{0,160}await NativeSpeech\.probe/.test(fn),
      'probePacks 不得在 for 循环里串行 await NativeSpeech.probe');
  });

  test('★ speech-bridge.swift: MTDeviceLid.probe 与 MTDeviceVad.probe 不在主线程同步实例化 CoreML/ONNX', () => {
    const lidProbe = sliceBetween(SWIFT, 'final class MTDeviceLid', 'func install(models v: Any?)');
    const lidBody = lidProbe.slice(lidProbe.indexOf('func probe(models v: Any?)'));
    ok(!/\n\s*load\(\)\s*\n/.test(lidBody), 'MTDeviceLid.probe 不得在主线程同步调 load()');
    ok(/q\.async\s*\{/.test(lidBody), 'MTDeviceLid.probe 应将 load() 派发到后台串行队列 q');

    const vadProbe = sliceBetween(SWIFT, 'final class MTDeviceVad', 'func install(models v: Any?)');
    const vadBody = vadProbe.slice(vadProbe.indexOf('func probe(models v: Any?)'));
    ok(!/if ok \{ _ = load\(\) \}/.test(vadBody), 'MTDeviceVad.probe 不得在主线程同步调 load()');
    ok(/DispatchQueue\.global\(qos:\s*\.userInitiated\)\.async/.test(vadBody),
      'MTDeviceVad.probe 应将 load() 派发到后台队列执行');
  });
});
