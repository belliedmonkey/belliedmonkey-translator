// test/bel363-p1-perf.test.js — BEL-363 (T2-2): App P1 Performance Optimization Package.
//
// Red-first unit & structural tests covering all P1 optimizations:
//   1. SYS-2: Native Keychain (secure-store-bridge.swift) & Vault/Inbox (vault-bridge.swift)
//             offloaded to dedicated serial background DispatchQueue (qos: .userInitiated)
//   2. SYS-3: Shared ephemeral URLSession + off-main base64 encoding (http-bridge.swift)
//   3. PTT:   Off-main AVAudioSession/AVAudioEngine + deduplicated setActive (audio-bridge.swift)
//             + event-driven early settlement on final transcript arrival (src/app/listen-model.js)
//   4. SYS-6: Targeted optimizations across Docs (doc-view.js), Review (review.js),
//             Driving (store.js + driving-model.js), and Quick (main.jsx + quick-model.js +
//             quick-panel.swift + screen-ocr.swift)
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

// ── 1. SYS-2: Native Keychain & Vault/Inbox Off Main Thread ─────────────────
describe('BEL-363 SYS-2 — secure-store-bridge.swift 与 vault-bridge.swift 离主线程串行 I/O', () => {
  test('★ secure-store-bridge.swift: 专用串行队列执行 Keychain 读写删，主线程只做参数校验与派发', () => {
    const SWIFT = read('app/native/secure-store-bridge.swift');
    const CODE = stripComments(SWIFT);
    ok(/DispatchQueue\([^)]*qos:\s*\.userInitiated/.test(CODE),
      'MTSecureStore 缺少专用的 .userInitiated 串行 DispatchQueue');
    ok(!/attributes:\s*\.concurrent/.test(CODE),
      'MTSecureStore 队列必须是串行队列（保证 FIFO 顺序）');

    const recv = sliceBetween(CODE, 'func userContentController(', 'private func ack(');
    ok(/\.async\s*\{/.test(recv), 'userContentController 必须把 Keychain I/O 异步派发到后台串行队列');
    const asyncAt = recv.indexOf('.async {');
    const getAt = recv.indexOf('keychainGet(');
    const setAt = recv.indexOf('keychainSet(');
    ok(asyncAt > 0 && getAt > asyncAt && setAt > asyncAt,
      'keychainGet / keychainSet 必须落在后台串行队列 .async 闭包内部，不得在主线程同步执行');
    ok(/MTPerfSpans\.begin\("secureStore\.io"\)/.test(recv),
      '后台 Keychain I/O 应埋入 #if DEBUG 的 secureStore.io span 以报告 isMainThread: false');

    const sendFn = sliceBetween(CODE, 'private func send(', 'private static func keychainGet(');
    ok(/DispatchQueue\.main\.async/.test(sendFn), '回执 evaluateJavaScript 必须切回 DispatchQueue.main.async');
  });

  test('★ vault-bridge.swift: 专用串行队列执行 Keychain / App Group / Inbox 文件 I/O，保 FIFO 原子性', () => {
    const SWIFT = read('app/native/vault-bridge.swift');
    const CODE = stripComments(SWIFT);
    ok(/DispatchQueue\([^)]*qos:\s*\.userInitiated/.test(CODE),
      'MTVault 缺少专用的 .userInitiated 串行 DispatchQueue');
    ok(!/attributes:\s*\.concurrent/.test(CODE),
      'MTVault 队列必须是串行队列（保证 vault-sync / inbox-drain / inbox-ack 严格 FIFO）');

    const recv = sliceBetween(CODE, 'func userContentController(', 'private func sync(');
    ok(/\.async\s*\{/.test(recv), 'MTVault.userContentController 必须将所有 I/O 消息异步派发到后台串行队列');
    for (const op of ['sync(', 'clear()', 'drain()', 'ack(names:', 'clearInbox()']) {
      ok(recv.includes(op), `MTVault 缺少 ${op} 处理`);
      const asyncIdx = recv.indexOf('.async');
      const opIdx = recv.indexOf(op);
      ok(opIdx > asyncIdx, `${op} 必须排在后台串行队列派发之内，不得在主线程同步跑`);
    }
    const sendFn = CODE.slice(CODE.indexOf('private func send('));
    ok(/DispatchQueue\.main\.async/.test(sendFn), 'MTVault.send 必须在主线程调 evaluateJavaScript');
  });
});

// ── 2. SYS-3: Shared Ephemeral URLSession + Off-Main Base64 ─────────────────
describe('BEL-363 SYS-3 — http-bridge.swift 共享 ephemeral URLSession 连接复用 + 后台 Base64', () => {
  const SWIFT = read('app/native/http-bridge.swift');
  const CODE = stripComments(SWIFT);

  test('★ 整个文件只构造一个共享 ephemeral URLSession，禁用 cookies/cache，支持连接复用且永不按请求销毁', () => {
    const sessionInits = CODE.match(/URLSession\(configuration:/g) || [];
    eq(sessionInits.length, 1, `应恰好有 1 处共享 URLSession 初始化，实际 ${sessionInits.length} 处`);
    ok(/URLSessionConfiguration\.ephemeral/.test(CODE), '必须使用 URLSessionConfiguration.ephemeral');
    ok(/httpShouldSetCookies\s*=\s*false/.test(CODE), '必须禁用 httpShouldSetCookies');
    ok(/urlCache\s*=\s*nil/.test(CODE), '必须将 urlCache 置 nil');
    ok(/httpCookieStorage\s*=\s*nil/.test(CODE), '必须将 httpCookieStorage 置 nil');
    ok(!/finishTasksAndInvalidate\(\)/.test(CODE), '共享 URLSession 不得在单次请求结束后 finishTasksAndInvalidate');
    ok(!/invalidateAndCancel\(\)/.test(CODE), '共享 URLSession 不得在单次请求取消时 invalidateAndCancel');
    ok(/delegateQueue:\s*[a-zA-Z_]\w*/.test(CODE) && !/delegateQueue:\s*OperationQueue\.main/.test(CODE),
      '共享 URLSession 必须使用专用非主线程 delegateQueue');
  });

  test('★ 响应体 data.base64EncodedString() 在后台队列执行，绝不在 DispatchQueue.main 上运行', () => {
    ok(/base64EncodedString\(\)/.test(CODE), '缺少响应体 base64EncodedString 编码');
    const respondFn = CODE.slice(CODE.indexOf('private func respond('));
    const mainBlock = respondFn.slice(respondFn.indexOf('DispatchQueue.main.async'));
    ok(!/base64EncodedString/.test(mainBlock), 'base64EncodedString 不得落在 DispatchQueue.main.async 内');
    ok(!/JSONSerialization\.data/.test(mainBlock), 'JSONSerialization.data 应在后台线程完成，不占主线程');
    ok(/DispatchQueue\.global\(qos:\s*\.userInitiated\)\.async/.test(CODE),
      '响应体 base64 编码与 JSON 序列化应派发到后台队列执行，避免阻塞 delegateQueue 与主线程');
  });

  test('★ 保持安全边界：不跟随重定向、1MiB 请求 / 16MiB 响应 / 120s 硬超时与 cancel 只取消单任务', () => {
    ok(/willPerformHTTPRedirection[\s\S]{0,200}completionHandler\(nil\)/.test(CODE), '必须保持禁止跟随重定向');
    ok(/maxBodyBytes\s*=\s*1\s*\*\s*1024\s*\*\s*1024/.test(CODE));
    ok(/maxResponseBytes\s*=\s*16\s*\*\s*1024\s*\*\s*1024/.test(CODE));
    ok(/hardTimeout:\s*TimeInterval\s*=\s*120/.test(CODE));
  });
});

// ── 3. PTT Audio Pipeline Off-Main-Thread + Early Settlement ────────────────
describe('BEL-363 PTT — audio-bridge.swift 离主线程音频会话/引擎 + 去重 setActive', () => {
  const SWIFT = read('app/native/audio-bridge.swift');
  const CODE = stripComments(SWIFT);

  test('★ MTAudioBridge 使用专用串行后台队列 audioQueue 执行 AVAudioSession 与 AVAudioEngine 启停', () => {
    ok(/private let audioQueue = DispatchQueue\(label: MTAudioBridge\.channel, qos: \.userInitiated\)/.test(CODE),
      'MTAudioBridge 应使用以 MTAudioBridge.channel 命名的串行 .userInitiated 队列（零新增字面量）');

    const micBegin = sliceBetween(CODE, 'private func micBegin(', 'private func micDeliver(');
    ok(/audioQueue\.async/.test(micBegin), 'micBegin 必须将 AVAudioSession / AVAudioEngine 启动移出主线程');
    const qIdx = micBegin.indexOf('audioQueue.async');
    const engIdx = micBegin.indexOf('AVAudioEngine()');
    const startIdx = micBegin.indexOf('engine.start()');
    ok(qIdx >= 0 && engIdx > qIdx && startIdx > qIdx,
      'AVAudioEngine 初始化与 engine.start() 必须在 audioQueue.async 内执行');

    const startSess = sliceBetween(CODE, 'private func startSession()', 'private func sweepOrphanActivities()');
    ok(/audioQueue\.async/.test(startSess), 'startSession 必须将 iOS AVAudioSession 激活移到 audioQueue');

    const stopSess = sliceBetween(CODE, 'private func stopSession()', 'private func installCommands()');
    ok(/audioQueue\.async/.test(stopSess), 'stopSession 必须将 setActive(false) 移到 audioQueue');
  });

  test('★ iOS 端追踪已激活的类别/档位，连续同类别/同档位不再重复调用 setActive(true)', () => {
    ok(/private var sessionActive\s*=\s*false/.test(CODE), '缺少 sessionActive 状态追踪');
    ok(/private var activeSessionConfig/.test(CODE), '缺少 activeSessionConfig 类别/档位追踪');
    const micBegin = sliceBetween(CODE, 'private func micBegin(', 'private func micDeliver(');
    ok(/sessionActive && .*activeSessionConfig ==/.test(micBegin),
      'micBegin 必须检查 sessionActive 与 activeSessionConfig，避免紧随 startSession 重复 setActive(true)');
    const startSess = sliceBetween(CODE, 'private func startSession()', 'private func sweepOrphanActivities()');
    ok(/sessionActive && .*activeSessionConfig ==/.test(startSess),
      'startSession 必须检查 sessionActive 与 activeSessionConfig，避免重复 setActive(true)');
  });
});

describe('BEL-363 PTT — listen-model.js 收到定稿事件驱动提前收口（保留尾词，不死等 450ms）', () => {
  const C = require('../app/listen-core.js');

  let clkBase = 1_750_000_000_000;
  function fakeClock() {
    let t = (clkBase += 1_000_000_000), seq = 1;
    const timers = new Map();
    const flush = async () => { for (let i = 0; i < 60; i++) await Promise.resolve(); };
    return {
      now: () => t,
      setT: (fn, ms) => { const id = seq++; timers.set(id, { fn, at: t + (Number(ms) || 0) }); return id; },
      clearT: (id) => { timers.delete(id); },
      async runTo(ms) {
        const end = t + ms;
        for (;;) {
          let n = null;
          for (const [id, x] of timers) if (x.at <= end && (!n || x.at < n.x.at)) n = { id, x };
          if (!n) break;
          timers.delete(n.id);
          t = Math.max(t, n.x.at);
          n.x.fn();
          await flush();
        }
        t = end;
        await flush();
      },
    };
  }

  function mkEl() {
    return {
      hidden: false, disabled: false, textContent: '', value: '', style: {},
      classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
      addEventListener() {}, setAttribute() {}, removeAttribute() {}, appendChild() {},
      querySelector() { return mkEl(); }, querySelectorAll() { return []; }, getAttribute: () => '',
    };
  }

  async function openPttSession() {
    const clk = fakeClock();
    const captured = { h: null, onEvent: null };
    const gateReasons = [];
    const Core = Object.assign({}, C, {
      makeFinalGate: (deps) => C.makeFinalGate(Object.assign({}, deps, {
        onDiag: (k, t, w) => { if (k === 'gate:release' || k === 'gate:drop') gateReasons.push(w); if (deps && deps.onDiag) deps.onDiag(k, t, w); },
      })),
    });
    const sb = {
      window: { addEventListener() {}, removeEventListener() {}, AudioContext: function () {}, webkitAudioContext: function () {} },
      document: { getElementById: () => mkEl(), querySelector: () => mkEl(), querySelectorAll: () => [], addEventListener() {}, createElement: () => mkEl(), body: mkEl(), documentElement: mkEl(), hidden: false },
      navigator: { platform: 'MacIntel', maxTouchPoints: 0, language: 'zh-CN', userAgent: 'test', mediaDevices: { getUserMedia: async () => ({ getTracks: () => [] }) } },
      btoa: (s) => Buffer.from(s, 'binary').toString('base64'),
      atob: (s) => Buffer.from(s, 'base64').toString('binary'),
      chrome: {
        storage: {
          local: {
            get: (k, cb) => cb({ listenOtherLang: 'en', listenMyLang: 'zh', listenAutoSpeak: false, listenCapture: false }),
            set: (o, cb) => cb && cb(),
          },
          onChanged: { addListener() {} },
        },
        runtime: { getURL: (u) => u },
      },
      ListenCore: Core,
      NativeAudio: {
        available: () => true, suspends: () => false, audioCaps: () => ({ system: 'ok' }),
        micStart: (rate, h) => { captured.h = h; return true; }, micStop: () => {}, recordMode: () => {},
        sessionStart: () => {}, sessionStop: () => {}, onEvent: () => {}, onTick: () => {},
        playingState: () => {}, nowPlaying: () => {},
        subtitleShow: () => {}, subtitleState: () => {}, subtitleConfig: () => {}, subtitleHide: () => {}, subtitleFloat: () => {},
      },
      NativeSpeech: {
        available: () => true,
        probeResult: () => ({ ok: true, reason: '', assets: 'installed', locales: [] }),
        probe: async () => ({ ok: true, reason: '', assets: 'installed', locales: [] }),
        ensureAssets: async () => ({ ok: true }),
        ensureLid: async () => ({ ok: true }),
        ensureVad: async () => ({ ok: true }),
        lidPause: () => {}, diagAudio: () => {},
        onLid: () => () => {},
        sttOpen: (x) => { captured.onEvent = x.onEvent; return { sendPcm: () => true, close() {}, cut() {} }; },
      },
      DiagLog: { push: () => {} },
      MTTelemetry: { track: () => {}, once: () => {} },
      MTFeedback: {},
      LearnNotes: { resolveConfig: () => ({ provider: 'deepseek', apiKey: 'k', baseUrl: 'https://api.deepseek.com', model: 'deepseek-chat' }), shouldCapture: () => false, langAllowed: () => true },
      LearnRules: { dominantScript: (t) => (/[\u4e00-\u9fff]/.test(String(t || '')) ? 'Han' : 'Latin') },
      LearnDialog: { confirm: async () => true },
      TranslationAPI: {
        resolveProvider: () => 'deepseek',
        listenPass: async (p) => {
          const b = String((p && p.user) || '').split('待处理文本：').pop().split('\n\n是否强制收尾')[0].trim();
          return JSON.stringify({ segments: [{ source: b, translation: '译：' + b }], remainder: '' });
        },
        translate: async () => '译文',
      },
      EngineState: { byId: () => ({ id: 'deepseek', type: 'chat-compat', defaultModel: 'deepseek-chat' }) },
      WireFormat: { formatFor: () => 'chat-compat', resolveEndpoint: () => 'https://api.deepseek.com/chat/completions', translationModelName: () => false },
      Date: { now: () => clk.now() },
      setTimeout: (fn, ms) => clk.setT(fn, ms),
      clearTimeout: (id) => clk.clearT(id),
      setInterval: (fn, ms) => clk.setT(fn, ms),
      clearInterval: (id) => clk.clearT(id),
      console, URL,
    };
    const A = loadSrc('src/app/listen-model.js', 'AppListen', sb).AppListen;
    A.open('conv');
    await clk.runTo(0);
    A.setAutoSpeak(false);
    A.pttToggle('other');
    await clk.runTo(0);
    if (captured.h && captured.h.onState) captured.h.onState('granted', '');
    await clk.runTo(0);
    return { A, captured, clk, gateReasons };
  }

  test('★ pttStop 后 30ms 收到尾词 final ⇒ 在 150ms 内提前结算停麦（不死等 450ms），且保留完整尾词', async () => {
    const { A, captured, clk } = await openPttSession();
    A.pttToggle('other'); // 触发 pttStop()
    eq(A._debug().ptt.stopping, true, '停止收音后应进入 stopping 态');

    await clk.runTo(30);
    const t0 = clk.now();
    captured.onEvent('final', { locale: 'en-US', text: 'See you tomorrow morning.', conf: 0.95, t0, t1: t0 + 500 });

    // 只需再推进 100ms（总计 130ms << 450ms）：事件驱动应已完成 pause('user') 并将尾词送入历史行
    await clk.runTo(100);
    const d = A._debug();
    eq(d.phase, 'paused', `收到 final 后应在 130ms 内提前停麦，实际 phase=${d.phase}`);
    eq(d.ptt.on, false, '提前结算后 ptt 应已清空');
    eq(d.ptt.stopping, false, '提前结算后 stopping 应为 false');
    const rows = d.rows.map((r) => r.text).join(' ');
    ok(/See you tomorrow morning/i.test(rows), '尾词丢失：' + JSON.stringify(d.rows));
    try { await A.leave(); } catch (_) {}
  });

  test('★ pttStop 后连续到达两段尾词（30ms + 55ms）⇒ 两段均保留，并在 200ms 内结算', async () => {
    const { A, captured, clk } = await openPttSession();
    A.pttToggle('other');
    await clk.runTo(30);
    const t0 = clk.now();
    captured.onEvent('final', { locale: 'en-US', text: 'First trailing part', conf: 0.95, t0, t1: t0 + 400 });
    await clk.runTo(25); // t = 55ms，在微宽限窗口内到达第二段
    captured.onEvent('final', { locale: 'en-US', text: 'and second trailing part.', conf: 0.95, t0: t0 + 400, t1: t0 + 800 });

    await clk.runTo(120); // t = 175ms << 450ms
    const d = A._debug();
    eq(d.phase, 'paused', '双段尾词后应在 200ms 内提前结算');
    const rows = d.rows.map((r) => r.text).join(' ');
    ok(/First trailing part/i.test(rows) && /second trailing part/i.test(rows),
      '两段尾词必须完整保留：' + JSON.stringify(d.rows));
    try { await A.leave(); } catch (_) {}
  });

  test('★ pttStop 后未收到任何 final ⇒ 仍遵守 450ms 兜底宽限才停麦', async () => {
    const { A, clk } = await openPttSession();
    A.pttToggle('other');
    await clk.runTo(250);
    eq(A._debug().phase, 'listening', '无 final 时在 250ms 不得提前停麦');
    await clk.runTo(250); // t = 500ms > 450ms
    eq(A._debug().phase, 'paused', '超过 450ms 兜底宽限后必须停麦');
    try { await A.leave(); } catch (_) {}
  });
});

// ── 4a. SYS-6 Docs: doc-view.js ─────────────────────────────────────────────
describe('BEL-363 SYS-6 — doc-view.js 同步上传忙态 + 空闲预热 PdfJs + 事件驱动替代 350ms 轮询', () => {
  function makeMiniDom() {
    const byId = new Map();
    function makeNode(tag) {
      const listeners = {};
      const attrs = {};
      const classes = new Set();
      let _id = '';
      let _text = '';
      const node = {
        tagName: String(tag || 'div').toUpperCase(),
        children: [],
        parentNode: null,
        dataset: {},
        style: {},
        options: [],
        hidden: false,
        disabled: false,
        value: '',
        onclick: null,
        get id() { return _id; },
        set id(v) {
          if (_id && byId.get(_id) === node) byId.delete(_id);
          _id = String(v || '');
          if (_id) byId.set(_id, node);
        },
        get className() { return [...classes].join(' '); },
        set className(v) { classes.clear(); for (const c of String(v || '').split(/\s+/).filter(Boolean)) classes.add(c); },
        classList: {
          add: (...cs) => cs.forEach((c) => classes.add(c)),
          remove: (...cs) => cs.forEach((c) => classes.delete(c)),
          toggle: (c, on) => { const f = on === undefined ? !classes.has(c) : !!on; if (f) classes.add(c); else classes.delete(c); return f; },
          contains: (c) => classes.has(c),
        },
        get textContent() { return _text; },
        set textContent(v) {
          _text = String(v == null ? '' : v);
          if (_text === '') {
            for (const ch of node.children) {
              if (ch.id && byId.get(ch.id) === ch) byId.delete(ch.id);
              ch.parentNode = null;
            }
            node.children = [];
          }
        },
        append(...items) {
          for (const it of items) {
            if (!it) continue;
            it.parentNode = node;
            node.children.push(it);
            if (it.tagName === 'OPTION') node.options.push(it);
          }
        },
        appendChild(it) { node.append(it); return it; },
        addEventListener(ev, fn) { (listeners[ev] = listeners[ev] || []).push(fn); },
        removeEventListener(ev, fn) { if (listeners[ev]) listeners[ev] = listeners[ev].filter((f) => f !== fn); },
        dispatchEvent(ev) { for (const fn of (listeners[ev.type] || []).slice()) fn(ev); },
        click() {
          if (node.disabled) return;
          if (typeof node.onclick === 'function') node.onclick({ stopPropagation() {}, preventDefault() {} });
          node.dispatchEvent({ type: 'click', stopPropagation() {}, preventDefault() {} });
        },
        setAttribute(k, v) { attrs[k] = String(v); },
        getAttribute(k) { return k in attrs ? attrs[k] : null; },
        removeAttribute(k) { delete attrs[k]; },
        closest(sel) {
          if (sel === '[hidden]') {
            let cur = node;
            while (cur) { if (cur.hidden) return cur; cur = cur.parentNode; }
          }
          return null;
        },
      };
      return node;
    }
    const head = makeNode('head');
    const doc = {
      head,
      createElement: (tag) => makeNode(tag),
      getElementById: (id) => byId.get(id) || null,
    };
    const root = makeNode('div');
    root.ownerDocument = doc;
    return { doc, root };
  }

  test('★ 点击上传同步置 disabled + aria-busy；取消或完成后恢复；解析前同步展示「正在读取…」', async () => {
    const { doc, root } = makeMiniDom();
    const DocCore = loadModule('learn/doc-core.js', { window: {} }).DocCore;
    const TranslationCore = loadModule('content/translation-core.js', { window: {} }).TranslationCore;
    const idleQueue = [];
    let pdfLoads = 0;
    let resolvePick = null;
    let resolveSlice = null;

    const DocView = loadSrc('src/shared/doc-view.js', 'DocView', {
      document: doc,
      DocCore,
      DocReader: { openText: () => ({ kind: 'txt', pages: 1, textOf: async () => [{ text: 'Hello world.' }], close() {} }) },
      TranslationCore,
      requestIdleCallback: (fn) => { idleQueue.push(fn); return idleQueue.length; },
      cancelIdleCallback: () => {},
      setTimeout, clearTimeout,
      setInterval: () => { throw new Error('不应在列表页启 setInterval'); },
      clearInterval,
    }).DocView;

    const docs = new Map();
    const pages = new Map();
    const view = DocView.mount(root, {
      t: (k, fb) => fb,
      pickFile: () => new Promise((res) => { resolvePick = res; }),
      readSettings: async () => ({ provider: 'deepseek', targetLang: 'zh-CN', docCapture: false }),
      translate: async (txt) => '译：' + txt,
      ocr: async () => '',
      visionOf: () => true,
      grantActive: () => false,
      pdfjs: async () => { pdfLoads++; return {}; },
      store: {
        list: async () => [...docs.values()],
        get: async (id) => docs.get(id) || null,
        put: async (rec) => { docs.set(rec.id, rec); },
        evict: async () => {},
        touch: async () => {},
        getPage: async (id, n) => pages.get(id + ':' + n) || null,
        putPage: async (id, n, p) => { pages.set(id + ':' + n, p); },
      },
      write: async () => {},
      gates: { langAllowed: () => true, shouldCapture: () => false },
      engineTriple: () => 'deepseek||',
      confirm: async () => true,
    });
    await tick(20);

    // 1. 空闲预热 PdfJs：mount 时不同步加载，空闲回调触发时预热一次
    eq(pdfLoads, 0, '打开文档页时不得同步加载 PdfJsLoader');
    ok(idleQueue.length >= 1, '打开文档页后应调度 PdfJsLoader 空闲预热');
    idleQueue.shift()();
    await tick(10);
    eq(pdfLoads, 1, '空闲回调后应预热一次 PdfJsLoader');

    // 2. 点击上传同步置忙态（不阻塞等到文件解析）
    const up = doc.getElementById('docv-upload');
    eq(up.disabled, false);
    up.click();
    eq(up.disabled, true, '点击上传按钮必须在首个 await 前同步 disabled');
    eq(up.getAttribute('aria-busy'), 'true', '点击上传按钮应同步标 aria-busy="true"');

    // 取消选择 → 立刻恢复可点
    resolvePick(null);
    await tick(10);
    eq(up.disabled, false, '取消文件选择后应恢复上传按钮');
    eq(up.getAttribute('aria-busy'), null, '取消后应清 aria-busy');

    // 选择文件 → 解析 arrayBuffer 前同步显示读取提示
    up.click();
    eq(up.disabled, true);
    const fakeFile = {
      name: 'note.txt',
      size: 12,
      slice: () => ({ arrayBuffer: () => new Promise((res) => { resolveSlice = res; }) }),
      arrayBuffer: async () => new TextEncoder().encode('Hello world.').buffer,
    };
    resolvePick(fakeFile);
    await tick(10);
    const msg = doc.getElementById('docv-msg');
    ok(msg && !msg.hidden && /读取/.test(msg.textContent),
      '选完文件后在异步解析 arrayBuffer 之前应显示读取中提示，实际：' + (msg && msg.textContent));
    resolveSlice(new TextEncoder().encode('Hello world.').buffer);
    await tick(30);
    eq(view.state.view, 'doc', '解析完成后应进入阅读视图');

    // 3. docs-model.js & docs-page.js 的 pickFile 均监听 cancel 防止取消选择永久卡死
    ok(/addEventListener\('cancel'/.test(read('src/app/docs-model.js')), 'docs-model.js pickFile 应监听 cancel 事件');
    ok(/addEventListener\('cancel'/.test(read('extension/learn/docs-page.js')), 'docs-page.js pickFile 应监听 cancel 事件');
  });

  test('★ 翻页翻译引擎零 setInterval 轮询：译文一落定立刻渲染，全部完成后无残留定时器', async () => {
    const { doc, root } = makeMiniDom();
    const DocCore = loadModule('learn/doc-core.js', { window: {} }).DocCore;
    const TranslationCore = loadModule('content/translation-core.js', { window: {} }).TranslationCore;
    let intervalCalls = 0;
    const resolvers = [];
    const pendingTimers = new Set();

    const DocView = loadSrc('src/shared/doc-view.js', 'DocView', {
      document: doc,
      DocCore,
      DocReader: {
        openText: () => ({
          kind: 'txt', pages: 1,
          textOf: async () => [
            { text: 'First paragraph to translate.' },
            { text: 'Second paragraph to translate.' },
          ],
          close() {},
        }),
      },
      TranslationCore,
      setInterval: () => { intervalCalls++; return 999; },
      clearInterval: () => {},
      setTimeout: (fn, ms) => {
        const id = setTimeout(() => { pendingTimers.delete(id); fn(); }, ms);
        pendingTimers.add(id);
        return id;
      },
      clearTimeout: (id) => { pendingTimers.delete(id); clearTimeout(id); },
    }).DocView;

    const docs = new Map([['d1', { id: 'd1', title: 'a.txt', kind: 'txt', pages: 1, bytes: new Uint8Array([65]), lastPage: 1, captured: { total: 0, byPage: {} } }]]);
    const pages = new Map();
    const view = DocView.mount(root, {
      t: (k, fb) => fb,
      pickFile: async () => null,
      readSettings: async () => ({ provider: 'deepseek', targetLang: 'zh-CN', docCapture: false }),
      translate: (txt) => new Promise((res) => { resolvers.push(() => res('译：' + txt)); }),
      ocr: async () => '',
      visionOf: () => true,
      grantActive: () => false,
      pdfjs: async () => ({}),
      store: {
        list: async () => [...docs.values()],
        get: async (id) => docs.get(id) || null,
        put: async (rec) => { docs.set(rec.id, rec); },
        evict: async () => {},
        touch: async () => {},
        getPage: async (id, n) => pages.get(id + ':' + n) || null,
        putPage: async (id, n, p) => { pages.set(id + ':' + n, p); },
      },
      write: async () => {},
      gates: { langAllowed: () => true, shouldCapture: () => false },
      engineTriple: () => 'deepseek||',
      confirm: async () => true,
    });

    await view.openDoc('d1', 1);
    eq(intervalCalls, 0, 'doc-view 不得使用 350ms setInterval 轮询，应改为事件/回调驱动');
    eq(resolvers.length, 2, '两段应已并发进入翻译');

    // 第一段译文到达后无需等 350ms 轮询，20ms 内即落到 DOM
    resolvers[0]();
    await tick(20);
    const pageEl = doc.getElementById('docv-page');
    const tr0 = pageEl.children[0].children[0].children[1];
    eq(tr0.textContent, '译：First paragraph to translate.', '第一段应在译文返回后立即渲染（不等待 350ms tick）');

    resolvers[1]();
    await tick(20);
    const tr1 = pageEl.children[1].children[0].children[1];
    eq(tr1.textContent, '译：Second paragraph to translate.', '第二段应在译文返回后立即渲染');

    // 停掉引擎清掉 persistTimer 以便测试进程干净退出
    view.showList();
    for (const id of [...pendingTimers]) clearTimeout(id);
  });
});

// ── 4b. SYS-6 Review: review.js ─────────────────────────────────────────────
describe('BEL-363 SYS-6 — review.js 非阻塞 backfillLang + 评分增量计数 + 冷启延后', () => {
  function makeReviewEnv(opts) {
    const o = opts || {};
    const els = {};
    const makeEl = (id) => {
      const listeners = {};
      const el = {
        id, hidden: id === 'review-view' ? !!o.hiddenInApp : false,
        disabled: false, textContent: '', value: '', dataset: {}, style: {},
        offsetParent: {},
        children: [],
        classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
        addEventListener(ev, fn) { (listeners[ev] = listeners[ev] || []).push(fn); },
        click() { for (const fn of (listeners.click || [])) fn({ currentTarget: el, preventDefault() {} }); },
        appendChild(c) { el.children.push(c); return c; },
        append(...cs) { el.children.push(...cs); },
        querySelector() { return makeEl(''); },
        setAttribute() {},
        scrollIntoView() {},
      };
      return el;
    };
    const gradeBtns = [0, 1, 2, 3].map((g) => {
      const b = makeEl('g-' + g);
      b.dataset.grade = String(g);
      const when = makeEl('w-' + g);
      b.querySelector = () => when;
      return b;
    });
    const doc = {
      visibilityState: 'visible',
      getElementById(id) { if (!els[id]) els[id] = makeEl(id); return els[id]; },
      querySelectorAll(sel) { return sel === '.grade' ? gradeBtns : []; },
      createElement: (tag) => makeEl(tag),
      createTextNode: (t) => ({ textContent: t }),
      addEventListener() {},
    };
    if (o.hiddenInApp) doc.getElementById('review-view').hidden = true;
    doc.getElementById('pressure').hidden = true;
    doc.getElementById('howto').hidden = true;

    const statsCalls = { allItems: 0, stats: 0, allSources: 0, allReviews: 0, pressure: 0, putItem: 0, detectLang: 0 };
    let resolveDetect = null;
    const now = Date.now();
    const items = o.items || [
      { id: 'c1', text: 'The committee postponed the vote.', tr: '委员会推迟了投票。', lang: 'und', sourceId: 's1', state: 'learning', sched: { s: 1, d: 5, lastReviewAt: now - 5 * 86400000, dueAt: now - 3600000, reps: 1, lapses: 0 } },
      { id: 'c2', text: 'Another card waiting in queue.', tr: '另一张等待中的卡片。', lang: 'en', sourceId: 's1', state: 'learning', sched: { s: 1, d: 5, lastReviewAt: now - 5 * 86400000, dueAt: now - 3600000, reps: 1, lapses: 0 } },
    ];
    const LearnScheduler = loadModule('content/learn-scheduler.js', { window: {} }).LearnScheduler;
    const LearnModel = loadModule('content/learn-model.js', { window: {} }).LearnModel;
    const LearnExercises = loadModule('content/learn-exercises.js', { window: {}, LearnModel }).LearnExercises;

    const sb = {
      window: { addEventListener() {} },
      document: doc,
      navigator: { language: 'zh-CN' },
      chrome: {
        storage: {
          local: { get: (k, cb) => cb({}), set: (v, cb) => cb && cb() },
          onChanged: { addListener() {} },
        },
        runtime: { getURL: (u) => u, openOptionsPage() {} },
        i18n: { getMessage: () => '', getUILanguage: () => 'zh-CN' },
      },
      PageI18n: { setUiLang() {}, applyI18n() {} },
      PageSettings: { read: async () => ({ ok: true, data: { provider: 'deepseek', apiKey: 'sk-test', ttsMode: 'assist', ttsAutoPlay: false, learnDailyNew: 15, learnMode: 'srs' } }) },
      AppLink: { inApp: () => !!o.inApp, deepLink: () => '', open() {}, storeUrl: () => '' },
      LearnAuth: { bindCorpus: async () => {}, current: async () => null, lastLoadError: () => null, otherAccountOnDevice: async () => false },
      LearnDrain: { run: async () => {} },
      LearnScheduler, LearnExercises, LearnModel,
      LearnRules: {
        guessLang: (txt) => (/[\u3040-\u30ff]/.test(String(txt || '')) ? 'ja' : ''),
        doomedFor: () => ({ itemIds: [], sourceIds: [] }),
        isBlocked: () => false,
      },
      LearnStore: {
        MAX_ITEMS: 20000,
        allItems: async () => { statsCalls.allItems++; return items; },
        allSources: async () => { statsCalls.allSources++; return [{ id: 's1', url: 'https://example.invalid', title: 'Ex' }]; },
        allReviews: async () => { statsCalls.allReviews++; return []; },
        stats: async () => { statsCalls.stats++; return { total: items.length, by: { learning: items.length, candidate: 0, known: 0, muted: 0 } }; },
        pressure: async () => { statsCalls.pressure++; return null; },
        putItem: async () => { statsCalls.putItem++; },
        recordReview: async () => {},
        getMeta: async () => 1,
        setMeta: async () => {},
      },
      LearnTTS: {
        DEFAULTS: { engineId: 'browser' },
        configure() {},
        stop() {},
        onVoicesChanged() {},
        available: async () => ({ ok: true }),
        speak: async () => ({ ok: true }),
        reason: (r) => r,
      },
      LearnNotes: { resolveConfig: (s) => s, configure() {}, capable: () => false, cached: async () => null },
      TranslationAPI: {
        resolveProvider: (p) => p,
        detectLanguage: () => {
          statsCalls.detectLang++;
          return new Promise((res) => { resolveDetect = res; });
        },
      },
      setTimeout, clearTimeout, setInterval, clearInterval,
      console, URL,
    };
    const mod = loadSrc('src/shared/review.js', 'ReviewMod', sb);
    mod.ReviewMod.boot();
    return {
      win: sb.window, doc, els, gradeBtns, items, statsCalls,
      resolveDetect: (code) => resolveDetect && resolveDetect(code),
    };
  }

  test('★ backfillLang 不阻塞 lang:"und" 卡片渲染；后台完成后静默落盘 item.lang', async () => {
    const env = makeReviewEnv({ inApp: false, hiddenInApp: false });
    await tick(40);
    // 即使 detectLanguage 的网络请求仍未返回，show() 必须完整落完卡片（强度/评分预览/进度/播放按钮），绝不卡死！
    eq(env.statsCalls.detectLang, 1, '应对拉丁语 und 卡片在后台触发一次 detectLanguage');
    eq(env.doc.getElementById('orig').textContent, 'The committee postponed the vote.', '原文应立即渲染');
    ok(/1 \/ 2/.test(env.doc.getElementById('progress').textContent),
      'show() 不得卡在 await backfillLang：进度应立刻渲染，实际：' + env.doc.getElementById('progress').textContent);
    ok(/记忆强度/.test(env.doc.getElementById('strength-label').textContent),
      '记忆强度应在 detectLanguage 返回前渲染');
    ok(env.gradeBtns[2].querySelector('.when').textContent.length > 0,
      '评分按钮的时间预览应在 detectLanguage 返回前就绪');
    eq(env.doc.getElementById('play').disabled, false, '播放按钮不应被未返回的 detectLanguage 阻塞');

    // 后台 detectLanguage 返回后更新 item.lang 并落盘
    env.resolveDetect('en');
    await tick(20);
    eq(env.items[0].lang, 'en', '后台语言推断完成后应写回 item.lang');
    eq(env.items[0].langAsked, true);
    ok(env.statsCalls.putItem >= 1, '后台推断完成后应持久化到 LearnStore');
  });

  test('★ refreshCounts 消除 LearnStore.stats() 双扫，评分走增量计数（0 次全表重扫）', async () => {
    const env = makeReviewEnv({ inApp: false, hiddenInApp: false });
    await tick(40);
    eq(env.statsCalls.stats, 0, 'refreshCounts 不应再调 LearnStore.stats()（避免重复全表扫 items+sources）');
    ok(env.doc.getElementById('counts').textContent.includes('待复习 2'),
      '初始计数应为 待复习 2，实际：' + env.doc.getElementById('counts').textContent);

    const allBefore = env.statsCalls.allItems;
    const statsBefore = env.statsCalls.stats;
    // 给第 1 张卡打 2 分（「记得」→ 推迟到期，待复习 2 → 1）
    env.gradeBtns[2].click();
    await tick(30);
    eq(env.statsCalls.allItems, allBefore,
      `评分后应增量维护计数，不得全表重扫 LearnStore.allItems()（多了 ${env.statsCalls.allItems - allBefore} 次）`);
    eq(env.statsCalls.stats, statsBefore, '评分后不得调 LearnStore.stats()');
    ok(env.doc.getElementById('counts').textContent.includes('待复习 1'),
      '增量更新后计数应变为 待复习 1，实际：' + env.doc.getElementById('counts').textContent);
  });

  test('★ App 冷启时 #review-view 隐藏 ⇒ 跳过冷启冗余 start()/allItems()/pressure 扫描，真正进入复习才读库', async () => {
    const env = makeReviewEnv({ inApp: true, hiddenInApp: true });
    await tick(50);
    eq(env.statsCalls.allItems, 0,
      `App 冷启 #review-view 隐藏时不应全表扫 LearnStore.allItems()，实际 ${env.statsCalls.allItems} 次`);
    eq(env.statsCalls.pressure, 0, 'App 冷启 #review-view 隐藏时不应扫 LearnStore.pressure()');

    // 真正打开复习页调用 LearnReview.start() 后照常加载
    env.doc.getElementById('review-view').hidden = false;
    await env.win.LearnReview.start();
    await tick(20);
    eq(env.statsCalls.allItems, 1, '进入复习页后只需 1 次 allItems() 扫描');
    eq(env.doc.getElementById('orig').textContent, 'The committee postponed the vote.');
  });
});

// ── 4c. SYS-6 Driving: store.js + driving-model.js ──────────────────────────
describe('BEL-363 SYS-6 — LearnStore.audioKeys() 与 driving-model preloadPlan 批量音频键查询', () => {
  test('★ LearnStore.audioKeys() 在单次 readonly IDB 事务里用 getAllKeys() 返回 Set', async () => {
    let txCalls = 0;
    let getAllKeysCalls = 0;
    const fakeDb = {
      transaction(stores, mode) {
        txCalls++;
        deepEq(stores, ['audio']);
        eq(mode, 'readonly');
        const t = {};
        setTimeout(() => { t.oncomplete && t.oncomplete(); }, 5);
        return {
          get oncomplete() { return t.oncomplete; }, set oncomplete(f) { t.oncomplete = f; },
          get onerror() { return t.onerror; }, set onerror(f) { t.onerror = f; },
          get onabort() { return t.onabort; }, set onabort(f) { t.onabort = f; },
          objectStore() {
            return {
              getAllKeys() {
                getAllKeysCalls++;
                const r = { result: ['k1', 'k2', 'k3'] };
                setTimeout(() => r.onsuccess && r.onsuccess(), 0);
                return r;
              },
            };
          },
        };
      },
    };
    const indexedDB = {
      open() {
        const req = {};
        setTimeout(() => { req.result = fakeDb; req.onsuccess && req.onsuccess(); }, 0);
        return req;
      },
    };
    const S = loadModule('learn/store.js', { window: {}, indexedDB, LearnModel: {}, LearnScheduler: {}, setTimeout, clearTimeout }).LearnStore;
    eq(typeof S.audioKeys, 'function', 'LearnStore 应导出 audioKeys()');
    const set = await S.audioKeys();
    eq(Object.prototype.toString.call(set), '[object Set]', 'audioKeys() 应返回 Set');
    eq(set.size, 3);
    ok(set.has('k1') && set.has('k2') && set.has('k3'));
    eq(txCalls, 1, 'audioKeys() 应只开 1 次 IDB 事务');
    eq(getAllKeysCalls, 1, 'audioKeys() 应调用 s.audio.getAllKeys()');
  });

  test('★ AppDriving.preloadPlan() 批量查 LearnStore.audioKeys() 1 次，0 次逐卡 getAudio()', async () => {
    let audioKeysCalls = 0;
    let getAudioCalls = 0;
    const items = [];
    for (let i = 0; i < 20; i++) {
      items.push({ id: 'c' + i, text: 'Sentence ' + i, tr: '译文 ' + i, lang: 'en', targetLang: 'zh-CN', state: 'learning' });
    }
    // 预置偶数卡的原文 + 尾句已在音频缓存里
    const cachedSet = new Set(['en|Sentence 0', 'en|Sentence 2', 'zh-CN|本轮听完了']);
    const sb = {
      window: { addEventListener() {}, MT_PROVIDERS: [], MT_TTS_ENGINES: [{ id: 'openai_tts', type: 'speech-compat', returnsAudio: true }], MT_STT_ENGINES: [] },
      document: { getElementById: () => null, addEventListener() {}, visibilityState: 'visible' },
      navigator: { language: 'zh-CN' },
      chrome: { storage: { onChanged: { addListener() {} }, local: { get: (_, cb) => cb({}), set: (_, cb) => cb && cb() } }, i18n: { getMessage: () => '', getUILanguage: () => 'zh-CN' } },
      PageSettings: { read: async () => ({ ok: true, data: { uiLang: 'zh-CN', ttsEngine: 'openai_tts', drivePlayNotes: false } }), write: async () => {} },
      LearnTTS: {
        DEFAULTS: { engineId: '' },
        configure() {},
        engine: () => ({ id: 'openai_tts', type: 'speech-compat', returnsAudio: true }),
        available: async () => ({ ok: true }),
        cacheKey: (text, lang) => (lang || '') + '|' + text,
        stop() {},
      },
      LearnNotes: { configure() {}, resolveConfig: () => ({}), capable: () => false, cached: async () => null },
      LearnTranslateFill: { configure() {}, resolveConfig: () => ({}), capable: () => false, cached: async () => null },
      LearnStore: {
        allItems: async () => items,
        allReviews: async () => [],
        audioKeys: async () => { audioKeysCalls++; return cachedSet; },
        getAudio: async () => { getAudioCalls++; return null; },
      },
      LearnScheduler: {
        DEFAULTS: { dailyNew: 15 },
        introducedToday: () => 0,
        buildDeckAhead: (list) => list,
      },
      LearnDriving: {
        DEFAULT_MODE: 'sequential',
        MODES: ['sequential', 'shuffle', 'loop', 'repeat-one'],
        NOTE_LINES_MAX: 3,
        isPausedLike: () => false,
        notesToLines: () => [],
      },
      NativeAudio: { available: () => false, ready: () => false, suspends: () => false, mediaAvailable: () => false, onEvent() {} },
    };
    const D = loadSrc('src/app/driving-model.js', 'AppDriving', sb).AppDriving;
    const plan = await D.preloadPlan(3);
    eq(plan.ok, true);
    eq(plan.cards.length, 20);
    eq(audioKeysCalls, 1, 'preloadPlan 应批量调用 LearnStore.audioKeys() 恰好 1 次');
    eq(getAudioCalls, 0, `preloadPlan 有 audioKeys() 时不得再逐卡调用 LearnStore.getAudio()，实际 ${getAudioCalls} 次`);
    // 20 张卡 × 2 段（原文+译文）= 40 段，2 段命中缓存 ⇒ 38 段缺失；尾句命中缓存 ⇒ tailMissing=false
    eq(plan.audioMissing, 38, 'audioMissing 精确计算');
    eq(plan.tailMissing, false, '尾句命中缓存时 tailMissing 为 false');
  });
});

// ── 4d. SYS-6 Quick: main.jsx + quick-model.js + quick-panel.swift ──────────
describe('BEL-363 SYS-6 — Quick 跳过 AppShell 挂载 + 有界并发多段翻译 + 后台云 OCR 编码', () => {
  test('★ main.jsx 在 #quick 模式下跳过挂载 <AppShell />', () => {
    const MAIN = stripComments(read('src/app/main.jsx'));
    ok(/if \(!quickModel\.isQuickMode\(\)\) \{\s*flushSync\(\(\) => \{\s*createRoot\(document\.getElementById\('app'\)\)\.render\(<AppShell \/>\);/.test(MAIN),
      'main.jsx 应在 quickModel.isQuickMode() 为真时跳过 <AppShell /> 挂载');
  });

  test('★ quick-model.js 无 #target-lang DOM 时直接从 build/target-langs.config.js 加载 13 门目标语言；多段并发上限 3 且严格保序', async () => {
    const TARGET_LANGS = require(path.join(ROOT, 'build', 'target-langs.config.js'));
    const posted = [];
    const els = {
      'quick-root': { hidden: true, getBoundingClientRect: () => ({ height: 180 }) },
      'qk-src': { value: '', hidden: false, style: {}, scrollHeight: 40, focus() {} },
      'qk-lang': { value: 'zh-CN', hidden: false, options: [], classList: { toggle() {} } },
    };
    let inFlight = 0;
    let peak = 0;
    const pending = new Map();

    const HandoffCore = require(path.join(ROOT, 'app', 'quick-core.js'));
    const AppTargetLang = require(path.join(ROOT, 'app', 'target-lang.js'));
    const TranslationCore = loadModule('content/translation-core.js', { window: {} }).TranslationCore;

    const sb = {
      window: {
        location: { hash: '#quick' },
        HandoffCore,
        webkit: { messageHandlers: { mtQuick: { postMessage: (m) => posted.push(m) } } },
      },
      document: {
        documentElement: { classList: { add() {}, remove() {} } },
        getElementById: (id) => els[id] || null, // 刻意没有 #target-lang！
        addEventListener() {},
      },
      navigator: { language: 'zh-CN' },
      chrome: {
        storage: {
          local: {
            get: (k, cb) => cb({ provider: 'deepseek', apiKey: 'sk-test', targetLang: 'zh-CN', learnEnabled: true, quickCapture: true }),
            set: (v, cb) => cb && cb(),
            remove: (k, cb) => cb && cb(),
          },
        },
        i18n: { getMessage: () => '', getUILanguage: () => 'zh-CN' },
      },
      requestAnimationFrame: (fn) => { fn(); return 1; },
      setTimeout, clearTimeout,
      AppTargetLang, TranslationCore,
      LearnNotes: { resolveConfig: (s) => ({ provider: s.provider, apiKey: s.apiKey, baseUrl: '', model: '' }) },
      EngineState: { needsSetup: () => false },
      TranslationAPI: {
        resolveProvider: (p) => p,
        translate: (txt) => {
          inFlight++;
          peak = Math.max(peak, inFlight);
          return new Promise((res) => {
            pending.set(txt, () => { inFlight--; res('译：' + txt); });
          });
        },
      },
    };
    const Q = loadSrc('src/app/quick-model.js', 'AppQuick', sb).AppQuick;

    // 1. 不挂 AppShell（无 #target-lang）也能加载完整目标语言清单
    Q.boot();
    eq(Q.vs.langOptions.length, TARGET_LANGS.length,
      `无 #target-lang 时应从唯一注册表加载全部 ${TARGET_LANGS.length} 门目标语言，实际 ${Q.vs.langOptions.length}`);
    deepEq(Q.vs.langOptions.map((o) => o.value), TARGET_LANGS.map((l) => l.id));
    deepEq(Q.vs.langOptions.map((o) => o.text), TARGET_LANGS.map((l) => l.endonym));

    // 2. 6 段输入 → 并发峰值严格 === 3，乱序返回时译文行与最终合并仍严格保持原段序
    const paras = ['Para 1.', 'Para 2.', 'Para 3.', 'Para 4.', 'Para 5.', 'Para 6.'];
    const showP = Q._fromNative({ type: 'quick-show', via: 'select', origin: 'selection', text: paras.join('\n\n'), fresh: true });
    await tick(20);
    eq(inFlight, 3, `初始并发应为 3，实际 ${inFlight}`);
    eq(peak, 3, `并发峰值应为 3，实际 ${peak}`);
    ok(pending.has('Para 1.') && pending.has('Para 2.') && pending.has('Para 3.'));
    ok(!pending.has('Para 4.'), '第 4 段应在有空槽前排队等待');

    // 故意让第 3 段最先完成，验证顺序不乱且立即补位第 4 段
    pending.get('Para 3.')();
    await tick(10);
    eq(Q.vs.out[2].k, 'tr');
    eq(Q.vs.out[2].text, '译：Para 3.');
    eq(Q.vs.out[0].k, 'sk', '第 1 段未完成时仍应停留在骨架占位');
    ok(pending.has('Para 4.'), '第 3 段完成后应立即启动第 4 段');
    eq(peak, 3, '并发峰值不得超过 3');

    // 其余乱序完成：Para 4 -> Para 1 -> Para 6 -> Para 2 -> Para 5
    pending.get('Para 4.')(); await tick(10);
    pending.get('Para 1.')(); await tick(10);
    ok(pending.has('Para 5.') && pending.has('Para 6.'));
    pending.get('Para 6.')(); await tick(10);
    pending.get('Para 2.')(); await tick(10);
    pending.get('Para 5.')(); await tick(20);
    await Promise.resolve(showP);

    eq(peak, 3, '全程并发峰值必须严格 <= 3 且能打满 3');
    deepEq(Q.vs.out.map((r) => r.text), paras.map((p) => '译：' + p), '界面段落必须严格按原顺序排列');
    const cap = posted.find((m) => m.type === 'quick-capture');
    ok(!!cap, '完成后应发 quick-capture');
    eq(cap.tr, paras.map((p) => '译：' + p).join('\n\n'), '合并译文必须严格按原段落顺序拼接');
  });

  test('★ quick-panel.swift + screen-ocr.swift: 云 OCR PNG 编码与 base64 移到后台队列，且保护 lastImage', () => {
    const PANEL = stripComments(read('app/native/quick-panel.swift'));
    const OCR = stripComments(read('app/native/screen-ocr.swift'));
    const cloudCase = sliceBetween(PANEL, 'case "quick-ocr-cloud":', 'default:');
    ok(/DispatchQueue\.global\(qos:\s*\.userInitiated\)\.async/.test(cloudCase),
      'quick-ocr-cloud 必须把 lastImageDataURL() 的 PNG/base64 编码放到后台队列');
    ok(/DispatchQueue\.main\.async/.test(cloudCase),
      '编码完成后必须回到 DispatchQueue.main.async 再调用 send(...)');
    ok(cloudCase.indexOf('lastImageDataURL()') > cloudCase.indexOf('DispatchQueue.global')
      && cloudCase.indexOf('lastImageDataURL()') < cloudCase.indexOf('DispatchQueue.main.async'),
      'lastImageDataURL() 必须运行在后台队列内、切回主线程之前');
    ok(/NSLock\(\)/.test(OCR), 'MTScreenShot.lastImage 跨线程读取需加 NSLock 保护');
  });
});
