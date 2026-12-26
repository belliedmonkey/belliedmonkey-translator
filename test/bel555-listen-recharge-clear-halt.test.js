// test/bel555-listen-recharge-clear-halt.test.js — BEL-555:
// 1. 实时听译/实时字幕在免费额度耗尽（credit_exhausted）后去设置充值（订阅/加量包/跨端刷新），
//    回退到听译页时停机卡（#app-listen-fail）与按钮必须立即消失，泵恢复且失败行自动重译。
// 2. 防误清闸：未充值返回、离线 stale 余额、以及 402 之前缓存的旧正余额不得误解除停机态。
// 3. leave() 退出会话并再次 open()（尚未点录音）不得残留上一场的停机卡。
// 4. App Store 托管构建（MT_HOSTED_ONLY = true，BEL-519/BEL-523/BEL-524）：
//    n26-session / listen-model / fail-surface 绝不渲染「填自己的 Key」死按钮与 $0.xx 内部成本。

const fs = require('fs');
const path = require('path');
const { describe, test, ok, eq, loadSrc, loadModule } = require('./harness');
const { makeChrome } = require('./stubs');
const C = require('../app/listen-core.js');

const T0 = 1_700_000_000_000;
const GRANT_TOKEN = 'bmg_AAAAAAAAAAAAAAAAAAAAAAAAAAAAaa11';
const GRANT_TAIL = GRANT_TOKEN.slice(-8);

function fakeClock() {
  let t0 = T0, seq = 1;
  const timers = new Map();
  const flush = async () => { for (let i = 0; i < 80; i++) await Promise.resolve(); };
  return {
    now: () => t0,
    advance(ms) { t0 += Number(ms) || 0; },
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
  return {
    hidden: false, disabled: false, textContent: '', value: '', style: {},
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
    addEventListener() {}, setAttribute() {}, removeAttribute() {}, appendChild() {},
    querySelector() { return mkEl(); }, querySelectorAll() { return []; }, getAttribute() { return ''; },
  };
}

function boom(code, extra) {
  const e = new Error(code);
  e.code = code;
  Object.assign(e, extra || {});
  return e;
}

function hostSandbox(opts) {
  const o = opts || {};
  const calls = [];
  const tokens = [];
  const opened = [];
  const storageListeners = [];
  const clk = fakeClock();
  const stored = Object.assign({
    listenOtherLang: 'en', listenMyLang: 'zh', listenAutoSpeak: false, listenCapture: false,
    provider: 'grant', apiKey: GRANT_TOKEN, grantTail: GRANT_TAIL,
    grantBalance: { spentUsd: 0.2, limitUsd: 0.2, at: T0 },
  }, o.stored || {});
  const els = {};
  const getEl = (id) => { if (!els[id]) els[id] = mkEl(); return els[id]; };
  getEl('signed-in').hidden = true;
  getEl('signed-out').hidden = true;

  let translateImpl = o.translate || null;
  let fetchImpl = o.fetch || null;

  const sb = {
    window: {
      addEventListener() {}, removeEventListener() {},
      AudioContext: function () {}, webkitAudioContext: function () {},
      MT_FLAVOR: o.flavor || 'global',
      MT_HOSTED_ONLY: !!o.hostedOnly,
      MT_GRANT: {
        vendor: 'qwen', vendorLabel: 'Qwen', limitUsd: 0.2,
        claimUrl: 'https://backend.example/functions/v1/bt-grant',
        models: { chat: 'qwen3.8-flash' },
      },
      MT_PROVIDERS: [{
        id: 'grant', type: 'chat-compat', grantOnly: true,
        defaultEndpoint: 'https://backend.example/functions/v1/bt-relay/chat/completions',
      }],
      MT_TTS_ENGINES: [],
      MT_STT_ENGINES: [],
      MT_LANGS: [{ code: 'en', label: 'English' }, { code: 'zh', label: '中文' }],
    },
    document: {
      getElementById: getEl, querySelector: () => mkEl(), querySelectorAll: () => [],
      addEventListener() {}, createElement: () => mkEl(), body: mkEl(), documentElement: mkEl(), hidden: false,
    },
    navigator: {
      platform: 'MacIntel', maxTouchPoints: 0, language: 'zh-CN', userAgent: 'test',
      mediaDevices: { getUserMedia: async () => ({ getTracks: () => [] }) },
    },
    btoa: (s) => Buffer.from(s, 'binary').toString('base64'),
    atob: (s) => Buffer.from(s, 'base64').toString('binary'),
    chrome: {
      storage: {
        local: {
          get: (k, cb) => cb(Object.assign({}, stored)),
          set: (patch, cb) => {
            const changes = {};
            for (const key of Object.keys(patch || {})) {
              changes[key] = { oldValue: stored[key], newValue: patch[key] };
              stored[key] = patch[key];
            }
            if (cb) cb();
            if (o.emitStorageOnSet) {
              for (const fn of storageListeners) fn(changes, 'local');
            }
          },
        },
        onChanged: { addListener(fn) { storageListeners.push(fn); } },
      },
      runtime: { getURL: (u) => u },
    },
    fetch: async (...args) => {
      if (fetchImpl) return fetchImpl(...args);
      throw new Error('offline');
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
      sttOpen: (x) => { sb.__onEvent = x.onEvent; return { sendPcm: () => true, close() {}, cut() {} }; },
    },
    DiagLog: { push: () => {} },
    MTTelemetry: { track: () => {}, once: () => {} },
    MTFeedback: { noteValueMoment: () => Promise.resolve() },
    LearnNotes: {
      resolveConfig: (s) => ({
        provider: (s && s.provider) || 'grant',
        apiKey: (s && s.apiKey) || '',
        baseUrl: 'https://backend.example/functions/v1/bt-relay/chat/completions',
        model: 'qwen3.8-flash',
      }),
      shouldCapture: () => false, langAllowed: () => true,
    },
    LearnRules: { dominantScript: (text) => (/[\u4e00-\u9fff]/.test(String(text || '')) ? 'Han' : 'Latin') },
    LearnDialog: { confirm: async () => true },
    LearnGrant: {
      activeIn: (s, slot) => slot === 'chat' && !!(s && s.grantTail && s.apiKey && String(s.apiKey).slice(-8) === String(s.grantTail).slice(-8)),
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
        // segCall 传的 prompt 含 JSON 格式指令；passRow 传的 prompt 走 parseListenReply。
        if (typeof args[0] === 'string' && /"segments"/.test(args[0])) {
          return JSON.stringify({ segments: [{ source: 'Hello', translation: '译文' }], remainder: '' });
        }
        return '译文';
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
    EngineState: { byId: () => ({ id: 'grant', type: 'chat-compat', defaultModel: 'qwen3.8-flash' }) },
    WireFormat: {
      formatFor: () => 'chat-compat',
      resolveEndpoint: () => 'https://backend.example/functions/v1/bt-relay/chat/completions',
      translationModelName: () => false,
    },
    Date: { now: () => clk.now() },
    setTimeout: (fn, ms) => clk.setT(fn, ms), clearTimeout: (id) => clk.clearT(id),
    setInterval: (fn, ms) => clk.setT(fn, ms), clearInterval: (id) => clk.clearT(id),
    console, URL,
  };

  return {
    sb, clk, calls, tokens, opened, stored, els,
    setTranslate(fn) { translateImpl = fn; },
    setFetch(fn) { fetchImpl = fn; },
    emitStorageChange(changes) {
      for (const fn of storageListeners) fn(changes, 'local');
    },
  };
}

async function startConv(box) {
  const ctx = loadSrc('src/app/listen-model.js', 'AppListen', box.sb);
  const A = ctx.AppListen;
  A.wire({ openSettings: (id) => box.opened.push(id), session: () => ({ userId: 'u-1' }) });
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

describe('BEL-555 — 实时听译免费额度耗尽充值返回后停机卡与按钮必须消失', () => {
  test('订阅充值（同 bmg_ 令牌、同 grant 引擎）返回 resumeFromSettings：停机卡消失、失败行重译、新句恢复翻译', async () => {
    const box = hostSandbox({
      translate: (n) => (n === 1 ? boom('credit_exhausted', { status: 402, grant: true }) : null),
    });
    const A = await startConv(box);
    await say(box, 'Hello world.');
    eq(A._debug().n26.halted, true, '首次 402 应触发停泵');
    eq(A._debug().n26.code, 'credit_exhausted');
    eq(A.failView().shown, true, '停机卡应显示');

    // 点「去看额度」进设置，停住收音
    A.failAct('primary');
    eq(box.opened[0], 'grant-card');
    A.suspendForSettings();

    // 模拟 IAP 订阅入账：grantBalance 更新为有余额，apiKey / provider 不变
    box.clk.advance(5000);
    const rechargedBal = {
      spentUsd: 0, limitUsd: 1.80,
      planTier: 'pro_monthly', subscriptionStatus: 'active',
      at: box.clk.now(),
    };
    box.stored.grantBalance = rechargedBal;
    box.setFetch(async () => ({
      ok: true, status: 200,
      json: async () => ({ spent_usd: 0, limit_usd: 1.80, plan_tier: 'pro_monthly', subscription_status: 'active' }),
    }));

    // 返回实时听译页
    await A.resumeFromSettings();
    for (let i = 0; i < 6; i++) await box.clk.runTo(0);

    eq(A._debug().n26.halted, false, '充值返回后 trHalt 必须解除');
    eq(A.failView().shown, false, '充值返回后停机卡与按钮必须消失');
    const rowsAfterResume = A._debug().rows;
    ok(rowsAfterResume.length >= 1 && rowsAfterResume[0].tr === '译文',
      '之前因 402 失败的行应在解泵后自动重译：' + JSON.stringify(rowsAfterResume));

    // 新句子正常翻译
    const beforeNew = box.calls.length;
    await say(box, 'Nice to meet you.');
    ok(box.calls.length > beforeNew, '解泵后新句子应继续发翻译请求');
    eq(A.failView().shown, false);
  });

  test('月度触顶后购买一次性加量包（spentUsd === limitUsd 但 topupRemainingUsd > 0）返回后停机卡消失', async () => {
    const box = hostSandbox({
      stored: {
        grantBalance: { spentUsd: 1.80, limitUsd: 1.80, planTier: 'pro_monthly', subscriptionStatus: 'active', at: T0 },
      },
      translate: (n) => (n === 1 ? boom('credit_exhausted', { status: 402, grant: true }) : null),
    });
    const A = await startConv(box);
    await say(box, 'Cap reached sentence.');
    eq(A.failView().shown, true);

    A.suspendForSettings();
    box.clk.advance(5000);
    const boostBal = {
      spentUsd: 1.80, limitUsd: 1.80, topupRemainingUsd: 1.80,
      planTier: 'pro_monthly', subscriptionStatus: 'active',
      at: box.clk.now(),
    };
    box.stored.grantBalance = boostBal;
    box.setFetch(async () => ({
      ok: true, status: 200,
      json: async () => ({
        spent_usd: 1.80, limit_usd: 1.80, topup_remaining_usd: 1.80,
        plan_tier: 'pro_monthly', subscription_status: 'active',
      }),
    }));

    await A.resumeFromSettings();
    for (let i = 0; i < 6; i++) await box.clk.runTo(0);

    eq(A._debug().n26.halted, false, '加量包入账后 trHalt 必须解除');
    eq(A.failView().shown, false, '加量包入账后停机卡必须消失');

    // 同时验证 LearnGrant.status() 计入 topupRemainingUsd，不再把加量后状态判成 exhausted
    const G = loadSrc('src/shared/grant.js', 'LearnGrant', {
      window: box.sb.window, URL,
    }).LearnGrant;
    const st = G.status({
      grant: { hash: 'h1' }, grantTail: GRANT_TAIL, apiKey: GRANT_TOKEN,
      grantBalance: boostBal,
    }, { signedIn: true });
    eq(st, 'active', '有 topupRemainingUsd 时 LearnGrant.status() 不应返回 exhausted');
  });

  test('storage.onChanged 收到充值新余额时，即使尚未回到听译页也立刻清掉停机卡（零闪烁）', async () => {
    const box = hostSandbox({
      translate: (n) => (n === 1 ? boom('credit_exhausted', { status: 402, grant: true }) : null),
    });
    const A = await startConv(box);
    await say(box, 'Exhausted now.');
    eq(A.failView().shown, true);

    box.clk.advance(3000);
    const nextBal = { spentUsd: 0, limitUsd: 1.10, planTier: 'pro_yearly', subscriptionStatus: 'active', at: box.clk.now() };
    const prevBal = box.stored.grantBalance;
    box.stored.grantBalance = nextBal;
    box.emitStorageChange({ grantBalance: { oldValue: prevBal, newValue: nextBal } });
    for (let i = 0; i < 6; i++) await box.clk.runTo(0);

    eq(A._debug().n26.halted, false, 'storage 推送新余额后应立刻解除停泵');
    eq(A.failView().shown, false, 'storage 推送新余额后停机卡应立刻隐藏');
  });

  test('跨端充值：本地缓存仍是旧用尽态，但返回时 Quota.refresh 拉回新正余额 ⇒ 异步解除停泵', async () => {
    const box = hostSandbox({
      translate: (n) => (n === 1 ? boom('credit_exhausted', { status: 402, grant: true }) : null),
    });
    const A = await startConv(box);
    await say(box, 'Exhausted on Mac.');
    eq(A.failView().shown, true);

    A.suspendForSettings();
    box.clk.advance(6000);
    // 本地 storage 仍是 $0.20/$0.20，但服务端 /balance 反映用户刚在 iPhone 上充了值
    box.setFetch(async () => ({
      ok: true, status: 200,
      json: async () => ({ spent_usd: 0, limit_usd: 1.80, plan_tier: 'pro_monthly', subscription_status: 'active' }),
    }));
    await A.resumeFromSettings();
    for (let i = 0; i < 8; i++) await box.clk.runTo(0);

    eq(A._debug().n26.halted, false, '服务端刷新返回正余额后应解除停泵');
    eq(A.failView().shown, false, '服务端刷新返回正余额后停机卡应消失');
  });

  test('防误清闸：未充值返回仍停机；402 前残留的旧正余额缓存与离线 stale 余额绝不能误清停机卡', async () => {
    // 场景 A：402 时本机缓存还是 $0.19/$0.20（稍微滞后的旧正余额）
    const stalePre402 = { spentUsd: 0.19, limitUsd: 0.20, at: T0 };
    const box = hostSandbox({
      stored: { grantBalance: stalePre402 },
      translate: (n) => (n === 1 ? boom('credit_exhausted', { status: 402, grant: true }) : null),
    });
    const A = await startConv(box);
    await say(box, 'Hit 402 with stale positive cache.');
    eq(A._debug().n26.halted, true);
    eq(A.failView().shown, true);

    // 1. 离线返回设置：Quota.refresh 失败打 stale:true（at 仍是 T0）→ 绝不误清！
    A.suspendForSettings();
    box.clk.advance(4000);
    box.stored.grantBalance = Object.assign({}, stalePre402, { stale: true, staleReason: 'offline', staleAt: box.clk.now() });
    await A.resumeFromSettings();
    for (let i = 0; i < 6; i++) await box.clk.runTo(0);
    eq(A._debug().n26.halted, true, '离线 stale 余额绝不能误解除停泵');
    eq(A.failView().shown, true, '离线 stale 余额绝不能误隐藏停机卡');

    // 2. storage 再次吐出同一份停机前旧缓存（非 stale，但 at === T0 未更新）→ 绝不误清！
    box.stored.grantBalance = stalePre402;
    box.emitStorageChange({ grantBalance: { oldValue: stalePre402, newValue: stalePre402 } });
    for (let i = 0; i < 6; i++) await box.clk.runTo(0);
    eq(A._debug().n26.halted, true, '停机前旧正余额重复回读绝不能误解除停泵');
    eq(A.failView().shown, true);

    // 3. 服务端确认仍然用尽（spent_usd: 0.20, limit_usd: 0.20）→ 仍停机！
    box.clk.advance(2000);
    box.stored.grantBalance = { spentUsd: 0.20, limitUsd: 0.20, at: box.clk.now() };
    await A.resumeFromSettings();
    for (let i = 0; i < 6; i++) await box.clk.runTo(0);
    eq(A._debug().n26.halted, true, '未充值返回仍应停机');
    eq(A.failView().shown, true);

    // 4. 真正充值后（更新的 at > T0 且正余额）→ 正常解泵！
    box.clk.advance(3000);
    box.stored.grantBalance = { spentUsd: 0, limitUsd: 1.80, planTier: 'pro_monthly', at: box.clk.now() };
    await A.resumeFromSettings();
    for (let i = 0; i < 6; i++) await box.clk.runTo(0);
    eq(A._debug().n26.halted, false, '真正充值后必须解除停泵');
    eq(A.failView().shown, false, '真正充值后必须隐藏停机卡');
  });

  test('退出听译页（leave）后再重新进入（open，尚未点录音）：绝不残留上一场的停机卡与按钮', async () => {
    const box = hostSandbox({
      translate: (n) => (n === 1 ? boom('credit_exhausted', { status: 402, grant: true }) : null),
    });
    const A = await startConv(box);
    await say(box, 'Exhausted before leaving.');
    eq(A.failView().shown, true);

    await A.leave();
    await box.clk.runTo(0);
    A.open('conv');
    await box.clk.runTo(0);

    eq(A._debug().n26.halted, false, 'leave()+open() 后旧会话停泵闸必须复位');
    eq(A.failView().shown, false, '重新进入听译页未开麦时不应残留上一场停机卡');
  });

  test('实时字幕模式（subtitle）额度耗尽充值返回后停机卡同样消失并重译失败行', async () => {
    const box = hostSandbox({
      hostedOnly: true,
      stored: { subtitleVideoLang: 'en', subtitleVideoLangPicked: true, listenMyLang: 'zh' },
      translate: (n) => (n === 1 ? boom('credit_exhausted', { status: 402, grant: true }) : null),
    });
    const ctx = loadSrc('src/app/listen-model.js', 'AppListen', box.sb);
    const A = ctx.AppListen;
    A.wire({ openSettings: (id) => box.opened.push(id), session: () => ({ userId: 'u-sub' }) });
    A.open('subtitle');
    await box.clk.runTo(0);
    A.toggle();
    await box.clk.runTo(0);
    if (box.sb.__mic && box.sb.__mic.onState) box.sb.__mic.onState('granted', '');
    await box.clk.runTo(0);

    const t0 = box.clk.now();
    box.sb.__onEvent('final', { locale: 'en-US', text: 'Welcome to the talk.', conf: 0.95, t0, t1: t0 + 800 });
    await box.clk.runTo(1000);
    eq(A._debug().n26.halted, true, 'subtitle phase=' + A._debug().phase + ' calls=' + box.calls.length);
    eq(A.failView().shown, true);
    eq(A.failView().secondary, null);

    A.suspendForSettings();
    box.clk.advance(5000);
    box.stored.grantBalance = { spentUsd: 0, limitUsd: 1.80, planTier: 'pro_monthly', subscriptionStatus: 'active', at: box.clk.now() };
    await A.resumeFromSettings();
    for (let i = 0; i < 6; i++) await box.clk.runTo(0);

    eq(A._debug().n26.halted, false, '实时字幕充值返回后必须解泵');
    eq(A.failView().shown, false, '实时字幕充值返回后停机卡必须消失');
    const rows = A._debug().rows;
    ok(rows.length >= 1 && rows[0].tr === '译文' && !rows[0].trErr,
      '实时字幕失败行应在解泵后自动重译：' + JSON.stringify(rows));
  });
});

describe('BEL-555 — App Store hostedOnly 构建停机卡与额度条绝不露出「填自己的 Key」与 $0.xx', () => {
  const t = (k, d) => d;

  test('n26-session failSurface(hostedOnly: true) 无 BYOK 次按钮、无 notes-provider、无 $0.xx', () => {
    const N = loadSrc('src/app/n26-session.js', 'N26').N26;
    for (const region of ['global', 'cn']) {
      // 1. 新人体验用尽
      const trialEx = N.failSurface('credit_exhausted', {
        t, region, hostedOnly: true,
        grantBalance: { spentUsd: 0.2, limitUsd: 0.2, at: T0 },
      });
      eq(trialEx.halt, true, region);
      eq(trialEx.primary.landing, 'grant-card', region);
      eq(trialEx.secondary, null, region + ' hostedOnly 不得出现填自己的 Key 按钮');
      eq(trialEx.meter, '', region + ' hostedOnly 不得露出 $0.xx 成本');
      ok(!/key|byok|\$\d/i.test(trialEx.title + ' ' + trialEx.next + ' ' + trialEx.primary.label),
        region + ' hostedOnly 文案含禁用词：' + JSON.stringify(trialEx));

      // 2. 畅享版月度触顶
      const proCap = N.failSurface('credit_exhausted', {
        t, region, hostedOnly: true,
        grantBalance: { spentUsd: 1.8, limitUsd: 1.8, planTier: 'pro_monthly', subscriptionStatus: 'active', at: T0 },
      });
      eq(proCap.secondary, null, region + ' pro_cap_reached 无次按钮');
      eq(proCap.primary.landing, 'grant-card', region);
      eq(proCap.meter, '', region);
      ok(/离线|加量/.test(proCap.next + ' ' + proCap.primary.label), region + ' 触顶态应引导离线/加量：' + JSON.stringify(proCap));

      // 3. hostedOnly 下 auth / timeout 也不得落到隐藏的 notes-provider 或改免费通道
      const to = N.failSurface('timeout', { t, region, hostedOnly: true });
      eq(to.secondary, null, region + ' hostedOnly timeout 不应有改免费通道次按钮');
      const auth = N.failSurface('auth', { t, region, hostedOnly: true });
      eq(auth.primary.landing, 'grant-card', region + ' hostedOnly auth 不得指向隐藏的 notes-provider');
      eq(auth.secondary, null, region);
    }

    // 4. 非 hostedOnly（BYOK 构建）保持原状
    const byokEx = N.failSurface('credit_exhausted', {
      t, region: 'global', hostedOnly: false,
      grantBalance: { spentUsd: 0.2, limitUsd: 0.2, at: Date.now() },
    });
    eq(byokEx.primary.landing, 'grant-card');
    eq(byokEx.secondary.landing, 'notes-provider');
    eq(byokEx.meter, '$0.20 / $0.20');
  });

  test('listen-model 在 MT_HOSTED_ONLY=true 下额度条显示体感百分比而非 $0.xx，充值后停机卡消失', async () => {
    const box = hostSandbox({
      hostedOnly: true,
      stored: { grantBalance: { spentUsd: 0.05, limitUsd: 0.20, at: T0 } },
      translate: (n) => (n === 1 ? boom('credit_exhausted', { status: 402, grant: true }) : null),
    });
    const A = await startConv(box);
    const m0 = A.meterView();
    eq(m0.shown, true);
    ok(!/\$\d/.test(m0.text + m0.label), 'hostedOnly 额度条不得出现 $0.xx：' + JSON.stringify(m0));
    ok(/75%/.test(m0.text), 'hostedOnly 额度条应展示剩余百分比：' + JSON.stringify(m0));

    await say(box, 'Hit 402 on App Store build.');
    const f1 = A.failView();
    eq(f1.shown, true);
    eq(f1.secondary, null, 'App Store 托管版停机卡不得出现「填自己的 Key」按钮');
    eq(f1.meter, '', 'App Store 托管版停机卡不得露出 $0.xx');

    // 充值后返回，停机卡消失、额度条刷新为 100%
    A.suspendForSettings();
    box.clk.advance(5000);
    box.stored.grantBalance = { spentUsd: 0, limitUsd: 1.80, planTier: 'pro_monthly', subscriptionStatus: 'active', at: box.clk.now() };
    await A.resumeFromSettings();
    for (let i = 0; i < 6; i++) await box.clk.runTo(0);

    eq(A.failView().shown, false, '充值返回后停机卡必须消失');
    const m1 = A.meterView();
    eq(m1.shown, true);
    ok(/100%/.test(m1.text) && !/\$\d/.test(m1.text), '充值后额度条应刷新为体感百分比：' + JSON.stringify(m1));
  });

  test('Safari 扩展 fail-surface.js 在 MT_HOSTED_ONLY=true 下同样移除「填自己的 Key」次按钮', () => {
    const chrome = makeChrome({ uiLanguage: 'zh-CN' });
    const ctx = loadModule(['translation-core.js', 'fail-surface.js'], {
      window: { MT_I18N_MESSAGES: {}, MT_FLAVOR: 'global', MT_HOSTED_ONLY: true },
      chrome,
      document: { createElement: () => ({ style: {}, setAttribute() {}, appendChild() {} }), body: { appendChild() {} } },
      navigator: {},
    });
    const s = ctx.FailSurface.surface('credit_exhausted');
    eq(s.halt, true);
    eq(s.primary.anchor, '#grant');
    eq(s.secondary, null, 'Safari hostedOnly 扩展不得渲染「填自己的 Key」次按钮');
    ok(!/key|byok/i.test(s.next + ' ' + s.primary.label), 'Safari hostedOnly 扩展文案不应含 Key：' + JSON.stringify(s));
  });

  test('升级畅享版后配额卡标题与引擎摘要切换为付费口径，且加量包 topupRemainingUsd 计入 leftUsd / popupRow', () => {
    const t = (_k, fb) => fb;
    const G = loadSrc('src/shared/grant.js', 'LearnGrant', {
      window: {
        MT_HOSTED_ONLY: true,
        MT_GRANT: { vendor: 'qwen', vendorLabel: 'Qwen', limitUsd: 0.2, claimUrl: 'https://b.invalid/grant', models: { chat: 'qwen3.8-flash' } },
      },
      URL,
    }).LearnGrant;

    const trialCard = G.cardFor('active', {
      t, hostedOnly: true,
      balance: { spentUsd: 0.05, limitUsd: 0.2, at: T0 },
    });
    eq(trialCard.title, '免费额度', '新人体验态卡标题保留免费额度');

    const proMonthlyBal = { spentUsd: 0, limitUsd: 1.8, planTier: 'pro_monthly', subscriptionStatus: 'active', at: T0 };
    const proCard = G.cardFor('active', { t, hostedOnly: true, balance: proMonthlyBal });
    eq(proCard.title, '云端额度', '升级畅享版后卡标题应切换为云端额度而非免费额度');

    const boostBal = { spentUsd: 1.8, limitUsd: 1.8, topupRemainingUsd: 1.5, planTier: 'pro_yearly', subscriptionStatus: 'active', at: T0 };
    eq(G.leftUsd(boostBal), 1.5, '月度触顶后有加量包时 leftUsd 必须计入 topupRemainingUsd');
    const pop = G.popupRow({
      grant: { hash: 'h1' }, grantTail: GRANT_TAIL, apiKey: GRANT_TOKEN, grantBalance: boostBal,
    }, { t, pinnedModel: 'qwen3.8-flash' });
    eq(pop, null, '有加量包余量时 popupRow 不应报免费额度已用完');

    const ef = loadSrc('src/shared/engine-fields.js', 'engineFields').engineFields;
    const proRow = ef.engineSummaryStatus({}, {
      t, grantActive: true, grantLeftUsd: 1.8, grantPct: 100, grantLabel: '畅享年卡',
    });
    eq(proRow.text, '畅享年卡 · 剩 100%', '畅享版设置行摘要应展示对应档位而非免费额度');
    const trialRow = ef.engineSummaryStatus({}, {
      t, grantActive: true, grantLeftUsd: 0.16, grantPct: 80,
    });
    eq(trialRow.text, '免费额度 · 剩 80%', '试用期默认摘要保持不变');
  });
});
