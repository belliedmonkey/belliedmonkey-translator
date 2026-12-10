// test/bel323-exhausted-switch.test.js — BEL-323：听译额度用尽后，换到仍有额度的
// 账号，用尽态（停机卡 + 「去看额度」主按钮）必须在**同一场会话**
// 里及时消失；余额与后续用量都归新账号。
//
// 事故形态（2026-11-27 用户实测）：A 的免费额度用尽 ⇒ 翻译泵停机、结果区画出
// credit_exhausted 停机卡；退出 A、登录 B（或应用内换号）⇒ 卡与主按钮仍留在
// 页面上，A 的旧 cfg / 余额也还挂在内存里。根因有三个，缺一都不算修好：
//   1. trHalt（n26-session 的停泵闸）只在 start() 里重建 —— 换号路径从不复位；
//   2. accountChanged() 把 cfg 置空后没有为 B 重新读一次 ⇒ 继续听时一句都译不出来，
//      或者（若不复位）仍拿 A 的 apiKey 发请求；
//   3. 余额快照只等 storage 事件碰巧刷新，换号那一刻并不保证已经换成 B。
//
// 本测试驱动真实的 src/app/listen-model.js，只把 chrome.storage / 原生桥 / 翻译
// API 换成可读写的替身。它钉的是「同一实例、同一 session id、不杀进程」：换号后
// 停机面消失、余额成 B 的、下一句真的用 B 的令牌发出。

const fs = require('fs');
const path = require('path');
const { describe, test, ok, eq, loadSrc } = require('./harness');
const C = require('../app/listen-core.js');
const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

const T0 = 1_700_000_000_000;
const A_TOKEN = 'bmg_AAAAAAAAAAAAAAAAAAAAAAAAAAAAaa11';
const B_TOKEN = 'bmg_BBBBBBBBBBBBBBBBBBBBBBBBBBBBbb22';
const A_TAIL = A_TOKEN.slice(-8);
const B_TAIL = B_TOKEN.slice(-8);

function fakeClock() {
  let t0 = T0, seq = 1;
  const timers = new Map();
  const flush = async () => { for (let i = 0; i < 80; i++) await Promise.resolve(); };
  return {
    now: () => t0,
    setT: (fn, ms) => { const id = seq++; timers.set(id, { fn, at: t0 + (Number(ms) || 0) }); return id; },
    clearT: (id) => { timers.delete(id); },
    async runTo(ms) {
      const end = t0 + ms;
      for (;;) {
        let n = null;
        for (const [id, x] of timers) if (x.at <= end && (!n || x.at < n.x.at)) n = { id, x };
        if (!n) break;
        timers.delete(n.id);
        t0 = Math.max(t0, n.x.at);
        n.x.fn();
        await flush();
      }
      t0 = end;
      await flush();
    },
  };
}

function mkEl() {
  return { hidden: false, disabled: false, textContent: '', value: '', style: {},
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
    addEventListener() {}, setAttribute() {}, removeAttribute() {}, appendChild() {},
    querySelector() { return mkEl(); }, querySelectorAll() { return []; }, getAttribute() { return ''; } };
}

function hostSandbox(opts) {
  const o = opts || {};
  const calls = [];
  const tokens = [];
  const opened = [];
  const clk = fakeClock();
  const stored = Object.assign({
    listenOtherLang: 'en', listenMyLang: 'zh', listenAutoSpeak: false, listenCapture: false,
    provider: 'grant', apiKey: A_TOKEN, grantTail: A_TAIL,
    grantBalance: { spentUsd: 0.2, limitUsd: 0.2, at: T0 },
  }, o.stored || {});
  const els = {};
  const getEl = (id) => { if (!els[id]) els[id] = mkEl(); return els[id]; };
  getEl('signed-in').hidden = true; getEl('signed-out').hidden = true;

  let signedIn = o.signedIn !== false;
  let translateImpl = o.translate || null;
  let socketOpens = 0;

  const sb = {
    window: {
      addEventListener() {}, removeEventListener() {},
      AudioContext: function () {}, webkitAudioContext: function () {},
      MT_FLAVOR: 'global',
      MT_LANGS: [{ code: 'en', label: 'English' }, { code: 'zh', label: '中文' }],
    },
    document: { getElementById: getEl, querySelector: () => mkEl(), querySelectorAll: () => [], addEventListener() {}, createElement: () => mkEl(), body: mkEl(), documentElement: mkEl(), hidden: false },
    navigator: { platform: 'MacIntel', maxTouchPoints: 0, language: 'zh-CN', userAgent: 'test', mediaDevices: { getUserMedia: async () => ({ getTracks: () => [] }) } },
    btoa: (s) => Buffer.from(s, 'binary').toString('base64'), atob: (s) => Buffer.from(s, 'base64').toString('binary'),
    chrome: {
      storage: {
        local: {
          get: (k, cb) => cb(Object.assign({}, stored)),
          set: (patch, cb) => { Object.assign(stored, patch); if (cb) cb(); },
        },
        onChanged: { addListener() {} },
      },
      runtime: { getURL: (u) => u },
    },
    ListenCore: C,
    NativeAudio: {
      available: () => true, suspends: () => false, audioCaps: () => ({ system: 'ok' }),
      micStart: (rate, h) => { sb.__mic = h; return true; }, micStop: () => {}, recordMode: () => {},
      sessionStart: () => {}, sessionStop: () => {}, onEvent: () => {}, onTick: () => {},
      playingState: () => {}, nowPlaying: () => {},
      subtitleShow: () => {}, subtitleState: () => {}, subtitleConfig: () => {},
      subtitleHide: () => {}, subtitleFloat: () => {}, capsProbe: async () => ({ system: 'ok' }),
    },
    NativeSpeech: {
      available: () => true,
      probeResult: () => ({ ok: true, reason: '', assets: 'installed', locales: [] }),
      probe: async () => ({ ok: true, reason: '', assets: 'installed', locales: [] }),
      ensureAssets: async () => ({ ok: true }),
      ensureLid: async () => ({ ok: true }),
      ensureVad: async () => ({ ok: true }),
      supportedLocales: () => ['en', 'zh'],
      lidPause: () => {}, diagAudio: () => {},
      onLid: () => () => {},
      sttOpen: (x) => { socketOpens++; sb.__onEvent = x.onEvent; return { sendPcm: () => true, close() {}, cut() {} }; },
    },
    DiagLog: { push: () => {} },
    MTTelemetry: { track: () => {}, once: () => {} },
    MTFeedback: { noteValueMoment: () => Promise.resolve() },
    // 真实设置读取会把 s.apiKey 交给翻译槽；替身也按**当前 storage** 解析，
    // 这样换号后 cfg 里是谁的令牌是测试要断言的核心。
    LearnNotes: {
      resolveConfig: (s) => ({ provider: (s && s.provider) || 'grant', apiKey: (s && s.apiKey) || '', baseUrl: 'https://api.example.test', model: 'm' }),
      shouldCapture: () => false, langAllowed: () => true,
    },
    LearnRules: { dominantScript: (text) => (/[\u4e00-\u9fff]/.test(String(text || '')) ? 'Han' : 'Latin') },
    LearnDialog: { confirm: async () => true },
    LearnGrant: {
      activeIn: (s, slot) => slot === 'chat' && !!(s && s.grantBalance && s.grantTail && s.apiKey),
    },
    TranslationAPI: {
      resolveProvider: (id) => id || 'grant',
      listenPass: async (...args) => {
        calls.push(args);
        tokens.push(String(args[2] || ''));
        if (translateImpl) {
          const e = translateImpl(calls.length);
          if (e) throw e;
        }
        return JSON.stringify({ segments: [{ source: String(args[0] || ''), translation: '译文' }], remainder: '' });
      },
      translate: async (...args) => {
        calls.push(args);
        tokens.push(String(args[3] || ''));
        if (translateImpl) {
          const e = translateImpl(calls.length);
          if (e) throw e;
        }
        return '译文';
      },
    },
    EngineState: { byId: () => ({ id: 'grant', type: 'chat-compat', defaultModel: 'm' }) },
    WireFormat: {
      formatFor: () => 'chat-compat',
      resolveEndpoint: () => 'https://api.example.test/chat/completions',
      translationModelName: () => false,
    },
    Date: { now: () => clk.now() },
    setTimeout: (fn, ms) => clk.setT(fn, ms), clearTimeout: (id) => clk.clearT(id),
    setInterval: (fn, ms) => clk.setT(fn, ms), clearInterval: (id) => clk.clearT(id),
    console, URL,
  };

  const box = {
    sb, clk, calls, tokens, opened, stored, els,
    get signedIn() { return signedIn; },
    setSignedIn(v) { signedIn = !!v; },
    get socketOpens() { return socketOpens; },
    setTranslate(fn) { translateImpl = fn; },
  };
  return box;
}

async function startListening(box) {
  const ctx = loadSrc('src/app/listen-model.js', 'AppListen', box.sb);
  const A = ctx.AppListen;
  A.wire({ openSettings: (id) => box.opened.push(id), session: () => (box.signedIn ? { userId: 'u' } : null) });
  A.open('conv');
  await box.clk.runTo(0);
  A.setAutoSpeak(false);
  A.pttToggle('other');
  await box.clk.runTo(0);
  if (box.sb.__mic && box.sb.__mic.onState) box.sb.__mic.onState('granted', '');
  await box.clk.runTo(0);
  box.A = A;
  return A;
}

async function say(box, text) {
  const t0 = box.clk.now();
  if (!box.sb.__onEvent) throw new Error('socket onEvent missing');
  if (!box.A._debug().ptt.on) {
    box.A.pttToggle('other');
    await box.clk.runTo(0);
    if (box.sb.__mic && box.sb.__mic.onState) box.sb.__mic.onState('granted', '');
    await box.clk.runTo(0);
  }
  box.sb.__onEvent('final', { locale: 'en-US', text, conf: 0.95, t0, t1: t0 + 700 });
  await box.clk.runTo(0);
  box.A.pttToggle('other');
  await box.clk.runTo(1000);
}

function boom(code, extra) {
  const e = new Error(code);
  e.code = code;
  Object.assign(e, extra || {});
  return e;
}

function accountB(patch) {
  return Object.assign({
    provider: 'grant', apiKey: B_TOKEN, grantTail: B_TAIL,
    grantBalance: { spentUsd: 0, limitUsd: 0.2, at: T0 + 1 },
  }, patch || {});
}

describe('BEL-323 — 听译额度用尽后换号，停机面与旧令牌必须当场清掉', () => {
  test('★ 同一场会话：A 用尽 → 换 B ⇒ 两个出口消失、余额变 B、下一句用 B 的令牌', async () => {
    const box = hostSandbox({ translate: (n) => (n === 1 ? boom('credit_exhausted', { status: 402, grant: true }) : null) });
    const A = await startListening(box);
    box.A = A;

    await say(box, 'First sentence on A.');
    eq(A._debug().n26.halted, true, 'A 用尽后停泵闸没关');
    eq(A._debug().n26.code, 'credit_exhausted');
    const before = A.failView();
    eq(before.shown, true, '用尽后没有停机卡');
    eq(before.primary.landing, 'grant-card');
    eq(before.primary.label, '去看额度');
    eq(before.secondary.label, '填自己的 Key');
    eq(before.secondary.action, 'open');
    eq(before.secondary.landing, 'notes-provider');
    eq(before.meter, '$0.20 / $0.20');
    eq(box.tokens[0], A_TOKEN, '用尽那一句不是用 A 的令牌发的');
    const sessionId = A._debug().id;

    // 应用内换号到 B：storage 三槽与余额都已是 B，当前登录态也是 B。
    Object.assign(box.stored, accountB());
    box.setSignedIn(true);
    A.accountChanged();
    await A.refreshAccountConfig();   // shell 在 B 的 claim 落盘后调这一步
    for (let i = 0; i < 8; i++) await box.clk.runTo(0);

    eq(A._debug().id, sessionId, '换号把会话换掉了 —— 不是「同一场会话」');
    eq(A._debug().n26.halted, false, '换号后停泵闸还关着');
    eq(A._debug().n26.code, '');
    eq(A.failView().shown, false, '换号后停机卡仍留在页面上');
    eq(A._debug().cfgReady, true, '换号后没有为 B 重新读 cfg —— 下一句仍会拿 A 的令牌或直接不发');
    const meter = A.meterView();
    eq(meter.shown, true, '换号后额度条没换到 B');
    ok(/\$0\.00 \/ \$0\.20/.test(meter.text), '余额仍不是 B 的剩余：' + meter.text);

    const n = box.calls.length;
    await say(box, 'Second sentence on B.');
    ok(box.calls.length > n, '换号后听译没有继续发出翻译（旧 socket 作废后没有重新接上）');
    eq(box.tokens[box.tokens.length - 1], B_TOKEN,
      '换号后的用量仍用上一账号的令牌发出：' + box.tokens[box.tokens.length - 1]);
  });

  test('★ 登出 A → 登录 B（prev=null）同样收口，不要求杀进程', async () => {
    const box = hostSandbox({ translate: (n) => (n === 1 ? boom('credit_exhausted', { status: 402, grant: true }) : null) });
    const A = await startListening(box);
    box.A = A;
    await say(box, 'First sentence on A.');
    eq(A.failView().shown, true);
    const sessionId = A._debug().id;

    // 退出：令牌与余额被清掉，登录态为空。此时不应拿 A 的残留 cfg 再读。
    box.setSignedIn(false);
    Object.assign(box.stored, { apiKey: '', grantTail: '', grantBalance: null, grant: null });
    A.accountChanged();
    for (let i = 0; i < 8; i++) await box.clk.runTo(0);
    eq(A._debug().cfgReady, false, '退出后仍握着 A 的 cfg');
    eq(A.failView().shown, false, '退出后停机卡没有收起');

    // B 登录：shell 重新 claim 后写入 B 的三槽与余额。
    Object.assign(box.stored, accountB());
    box.setSignedIn(true);
    A.accountChanged();                // show(B) 的账号收口（幂等）
    await A.refreshAccountConfig();     // claim 落盘后按 B 重读
    for (let i = 0; i < 8; i++) await box.clk.runTo(0);

    eq(A._debug().id, sessionId, '登录 B 后不是同一场会话');
    eq(A.failView().shown, false, '登录 B 后停机卡仍残留');
    eq(A._debug().cfgReady, true, '登录 B 后没有重新读 cfg');
    eq(A.meterView().shown, true);
    ok(/\$0\.00 \/ \$0\.20/.test(A.meterView().text), A.meterView().text);
    const n = box.calls.length;
    await say(box, 'Second sentence on B.');
    ok(box.calls.length > n, '登录 B 后听译不能继续');
    eq(box.tokens[box.tokens.length - 1], B_TOKEN, '登录 B 后仍用 A 的令牌');
  });
});

// ── 余额缓存也属于账号：A 的在途刷新不能覆盖 B ────────────────────────────
// 设置页进页时会 force refresh；用户可能在这笔请求回来之前就退出 A / 登录 B。
// quota.clear() 后的迟到回执必须整笔作废，否则 storage 里的 grantBalance 又变回
// A 的 $0.20/$0.20 —— 设置页于是仍显示「用尽」，与「同一份余额、同一个口径」相悖。
const QUOTA_SPEC = {
  vendor: 'openrouter', vendorLabel: 'OpenRouter', limitUsd: 0.2,
  claimUrl: 'https://backend.example/functions/v1/bt-grant',
  models: { chat: 'deepseek/deepseek-v4-flash' },
};
const QUOTA_REG = {
  MT_PROVIDERS: [{ id: 'grant', type: 'chat-compat', grantOnly: true,
    defaultEndpoint: 'https://backend.example/functions/v1/bt-relay/chat/completions' }],
  MT_TTS_ENGINES: [], MT_STT_ENGINES: [],
};

describe('BEL-323 — 换号后在途的 A 余额刷新不得覆盖 B', () => {
  test('★ clear() 之后 A 的迟到回执不写 storage、不通知订阅者', async () => {
    const data = {
      grantTail: A_TAIL, apiKey: A_TOKEN,
      grantBalance: { spentUsd: 0.2, limitUsd: 0.2, at: T0 },
    };
    const storage = {
      get(keys, cb) {
        const out = {};
        for (const k of keys) if (Object.prototype.hasOwnProperty.call(data, k)) out[k] = data[k];
        cb(out);
      },
      set(patch, cb) { Object.assign(data, patch); if (cb) cb(); },
    };
    let release = null;
    const pending = new Promise((r) => { release = r; });
    const Q = loadSrc('src/shared/quota.js', 'Quota', {
      window: Object.assign({ MT_GRANT: QUOTA_SPEC }, QUOTA_REG),
      fetch: () => pending,
      URL,
      chrome: { storage: { local: storage } },
    }).Quota;
    const seen = [];
    Q.subscribe((b) => seen.push(b && b.spentUsd));

    const p = Q.refresh({ force: true, now: () => T0 + 1 });   // A 的请求在飞
    // 换号：先作废内存快照，再把 storage 换成 B。之后 A 的响应才回来。
    Q.clear();
    Object.assign(data, { grantTail: B_TAIL, apiKey: B_TOKEN, grantBalance: { spentUsd: 0, limitUsd: 0.2, at: T0 + 2 } });
    release({ ok: true, status: 200, json: async () => ({ spent_usd: 0.2, limit_usd: 0.2 }) });
    const r = await p;

    eq(r.code, 'account_changed', '迟到回执没有被识别为上一账号的');
    eq(data.grantBalance.spentUsd, 0, 'A 的迟到余额覆盖了 B 的 grantBalance');
    ok(seen.indexOf(0.2) < 0, '订阅者收到了 A 的迟到余额：' + JSON.stringify(seen));
  });
});


// ── 接线：functional test 直接调 refreshAccountConfig；若 shell 忘了调它，真实换号仍会残留。
describe('BEL-323 — 换号接线不能只存在于测试里', () => {
  test('accountChanged 复位停泵闸；show() 在 claim 之后调 refreshAccountConfig', () => {
    const shell = read('src/app/shell-model.js');
    const show = shell.slice(shell.indexOf('async function show('));
    const claim = show.indexOf('await claimP');
    const refresh = show.indexOf('AppListen.refreshAccountConfig', claim);
    ok(claim > -1, 'show() 找不到 await claimP');
    ok(refresh > claim, 'show() 没有在 claim 落盘之后调用 AppListen.refreshAccountConfig —— 换号后 cfg 仍是空的');
    const lm = read('src/app/listen-model.js');
    const fn = lm.slice(lm.indexOf('function accountChanged()'), lm.indexOf('async function refreshAccountConfig'));
    ok(/trHalt = createHalt\(\)/.test(fn), 'accountChanged() 没有复位停泵闸');
    ok(/Quota\.clear\(\)/.test(fn), 'accountChanged() 没有清掉上一账号的余额内存快照');
    ok(/refreshAccountConfig,/.test(lm), 'listen-model 没有导出 refreshAccountConfig');
  });
});
