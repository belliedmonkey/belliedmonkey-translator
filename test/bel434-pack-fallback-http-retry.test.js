// test/bel434-pack-fallback-http-retry.test.js — BEL-434：
//   1. 国际版离线兜底按 flavor 分流（global=.cc 白名单 / china=.com + China 包剥离 .cc 字面量）
//   2. 下载失败诊断保留纯数字 HTTP 状态码（http:403/407/404/502/503），严禁泄漏 URL/代理/正文，
//      且 telemetry-session / pack-retry-policy / pack-unit / LearnTTS / ExtCopy 兼容不回归
//   3. BEL-326 24h 重试上限自助解封（resetManualCap / resetForNetworkChange + 三面 UI + 自动防循环不破）
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { describe, test, ok, eq, deepEq, loadSrc, loadModule, tick } = require('./harness');
const { bootApp } = require('./lib/app-boot');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

function policyModule() {
  return loadSrc('src/app/pack-retry-policy.js', 'PackRetryPolicy').PackRetryPolicy;
}

function loadDiag() {
  const store = {};
  const ctx = {
    window: {},
    navigator: { userAgent: 'bel434-test' },
    chrome: { storage: { local: {
      get: (k, cb) => cb({ [k]: store[k] }),
      set: (o, cb) => { Object.assign(store, o); if (cb) cb(); },
    } } },
    setTimeout,
    Date,
    fetch: async () => ({ ok: true, status: 201 }),
  };
  vm.createContext(ctx);
  vm.runInContext(read('app/diag-log.js'), ctx);
  return ctx.DiagLog;
}

function loadTelemetry() {
  const store = {};
  const events = [];
  const chrome = {
    storage: {
      local: {
        get: (keys, cb) => {
          const out = {};
          for (const k of (Array.isArray(keys) ? keys : [keys])) if (k in store) out[k] = store[k];
          if (cb) cb(out);
          return Promise.resolve(out);
        },
        set: (obj, cb) => { Object.assign(store, obj); if (cb) cb(); return Promise.resolve(); },
      },
    },
  };
  const MTTelemetry = {
    enabled: async () => true,
    installId: async () => ({ id: '0123456789abcdef0123456789abcdef' }),
    track(name, props) { events.push({ name, props }); return Promise.resolve(true); },
    flush() { return Promise.resolve(); },
  };
  const TS = loadSrc('src/app/telemetry-session.js', 'TelemetrySession', {
    window: { MT_TELEMETRY: MTTelemetry, MT_HOST: 'app' },
    chrome,
    MTTelemetry,
    crypto: { randomUUID: () => '11111111-2222-3333-4444-555555555555' },
  }).TelemetrySession;
  return { TS, events };
}

describe('BEL-434 Item 1 · 离线兜底中继按 flavor 分流与 China 包剥离', () => {
  const M = require('../app/device-models.config.js');
  const bundle = require('../build/app-bundle.js');

  test('mtModelRelayFor 按 flavor 返回 .cc（global）或 .com（china）', () => {
    eq(typeof M.mtModelRelayFor, 'function', 'device-models.config.js 缺少 mtModelRelayFor 导出');
    eq(M.mtModelRelayFor('global'), 'https://api.belliedmonkey.cc/models/');
    eq(M.mtModelRelayFor('china'), 'https://api.belliedmonkey.com/models/');
    eq(M.mtModelRelayFor(undefined), 'https://api.belliedmonkey.cc/models/');
  });

  test('peelGlobalModelRelayForChina 把 China 包内 MT_MODEL_RELAY_GLOBAL 收敛到 MT_MODEL_RELAY', () => {
    eq(typeof bundle.peelGlobalModelRelayForChina, 'function', 'build/app-bundle.js 缺少 peelGlobalModelRelayForChina');
    const src = read('app/device-models.config.js');
    const peeled = bundle.peelGlobalModelRelayForChina(src);
    ok(!/var MT_MODEL_RELAY_GLOBAL = 'https:\/\/api\.belliedmonkey\.cc\/models\/'/.test(peeled),
      'China 剥离后仍含可执行 api.belliedmonkey.cc 赋值');
    const ctx = { module: { exports: {} } };
    vm.createContext(ctx);
    vm.runInContext(peeled, ctx);
    const CM = ctx.module.exports;
    eq(CM.mtModelRelayFor('global'), 'https://api.belliedmonkey.com/models/',
      'China 包内即使误传 global 也必须收敛到 api.belliedmonkey.com');
    eq(CM.mtModelRelayFor('china'), 'https://api.belliedmonkey.com/models/');
    for (const spec of [...CM.mtDeviceTtsModelsFor('global'), CM.mtDeviceLidModelsFor('global'), CM.mtDeviceVadFor('global')]) {
      for (const f of spec.files) {
        ok(f.url.startsWith('https://api.belliedmonkey.com/models/'), 'China 包内兜底 URL 未收敛到 .com: ' + f.url);
      }
    }
  });
});

describe('BEL-434 Item 2 · 下载失败诊断保留纯数字 HTTP 状态码（隐私安全 + 分类兼容）', () => {
  const GATE = read('app/native/model-gate.swift');
  const BRIDGE = read('app/native/speech-bridge.swift');
  const EXTCOPY = read('app/native/translate-ext/ExtCopy.swift');
  const P = policyModule();
  const PU = loadSrc('src/app/pack-unit.js', 'PackUnit', {}).PackUnit;

  test('model-gate.swift 对 100..599 非 2xx 输出 http:<code>，越界与 .content 回退 http', () => {
    ok(/case \.http\(let (?:status|code)\):/.test(GATE), 'MTModelGateFailure.protocolCode 未解构 .http 状态码');
    ok(/100\.\.\.599/.test(GATE) && /"http:\\\((?:status|code)\)"/.test(GATE),
      'MTModelGateFailure.protocolCode 未限定 100...599 并格式化为 http:<code>');
    ok(/case \.content:\s*return "http"/.test(GATE), '.content 仍必须返回 "http"');
    ok(/case \.size:\s*return "sha"/.test(GATE), '.size 仍必须返回 "sha"');
  });

  test('speech-bridge.swift 在 didCompleteWithError 不可重试/耗尽出口也保留非 2xx HTTP 状态码', () => {
    const start = BRIDGE.indexOf('didCompleteWithError error: Error?');
    const end = BRIDGE.indexOf('private func mtdlRetryable', start);
    const body = BRIDGE.slice(start, end);
    ok(/task\.response as\? HTTPURLResponse/.test(body) && /MTModelGateFailure\.http\(/.test(body),
      'didCompleteWithError 未从非 2xx HTTPURLResponse 构造 MTModelGateFailure.http(status)');
  });

  test('ExtCopy.swift 兼容归一化 http:403 / http:502 到 http', () => {
    ok(/hasPrefix\("http:"\)/.test(EXTCOPY) && /100\.\.\.599/.test(EXTCOPY),
      'ExtCopy.swift 未兼容归一化 http:<code>');
  });

  test('DiagLog.push(dl) 保留 http:403/407/404/502/503，严拒 URL / 代理 / 正文 / 越界码', () => {
    const D = loadDiag();
    for (const code of ['http:403', 'http:407', 'http:404', 'http:502', 'http:503', 'http', 'offline', 'sha']) {
      D.push('dl', { path: 'silero_vad.onnx', tier: 'server', phase: 'fail', why: code, dur_ms: 42 });
      const last = D.all()[D.all().length - 1];
      eq(last.f.why, code, '合法协议码被改坏: ' + code);
    }
    const dirty = [
      'http:0', 'http:99', 'http:600', 'http:999',
      'https://proxy.corp.internal:8080/models/silero_vad.onnx',
      '407 Proxy Authentication Required (corp-proxy.local)',
      'http:403 https://secret.example/path?token=xyz',
      '<html>502 Bad Gateway</html>',
    ];
    for (const raw of dirty) {
      D.push('dl', { path: 'silero_vad.onnx', tier: 'server', phase: 'fail', why: raw, dur_ms: 10 });
      const last = D.all()[D.all().length - 1];
      eq(last.f.why, 'other', '隐私敏感或非法 why 未被脱敏成 other: ' + raw);
    }
  });

  test('TelemetrySession：http:403/407/404/502/503 仍归 reason=network、detail=http（不破 22 值闭枚举）', async () => {
    const gen = require('../supabase/functions/bt-ingest/events.gen.json');
    const { TS, events } = loadTelemetry();
    for (const why of ['http:403', 'http:407', 'http:404', 'http:502', 'http:503']) {
      eq(TS.packFailReason({ reason: why }), 'network', 'packFailReason 分类变化: ' + why);
      const tok = await TS.packStart({ pack_kind: 'vad', pack_id: 'vad', surface: 'first_run_packs', source: 'other' });
      await TS.packFail(tok, { reason: why }, PU.packFailCode({ reason: why }, 'vad'));
      const props = events[events.length - 1].props;
      eq(props.reason, 'network', '遥测 reason 不是 network: ' + why);
      eq(props.detail, 'http', '遥测闭枚举 detail 不是 http: ' + why);
      eq(props.code, 'download_vad', 'packFailCode 变化: ' + why);
      ok(gen.events.pack_download_fail.detail.includes(props.detail), 'detail 越出 events.gen.json 白名单');
    }
    // 非法越界仍落 other
    const tokBad = await TS.packStart({ pack_kind: 'vad', pack_id: 'vad', surface: 'first_run_packs', source: 'other' });
    await TS.packFail(tokBad, { reason: 'http:999' }, 'download_vad');
    eq(events[events.length - 1].props.detail, 'other', '越界 http:999 不该归入 detail=http');
  });

  test('packFailureReason / packAutoRetryAllowed / LearnTTS.reason 兼容 http:<code>', () => {
    for (const why of ['http:403', 'http:407', 'http:404', 'http:502', 'http:503']) {
      eq(P.packFailureReason({ reason: why }), 'network', 'packFailureReason: ' + why);
      eq(P.packAutoRetryAllowed({ reason: why }), true, 'packAutoRetryAllowed: ' + why);
      eq(PU.packFailCode({ reason: why }, 'vad'), 'download_vad');
      eq(PU.packFailCode({ mtTtsFailed: true, why, reason: why }, 'tts'), 'tts_failed');
    }
    const TTS = loadModule('../extension/learn/tts.js', { window: {}, navigator: {} }).LearnTTS;
    const t = (k, d) => k + ':' + d;
    eq(TTS.reason('http:403', t), TTS.reason('http', t), 'LearnTTS.reason(http:403) 跌落到兜底');
    eq(TTS.reason('http:502', t), TTS.reason('http', t), 'LearnTTS.reason(http:502) 跌落到兜底');
    ok(TTS.reason('http:999', t).startsWith('tts_failed:'), '越界 http:999 不该冒充合法 HTTP');
  });
});

describe('BEL-434 Item 3 · 24h 重试上限自助解封与自动防循环保护', () => {
  const P = policyModule();

  test('resetManualCap 解封 user-limit / manual-limit / total-limit，且绝不清零 autoAt 防循环护栏', () => {
    eq(typeof P.isPackRetryCapCode, 'function', '缺少 isPackRetryCapCode 导出');
    eq(P.isPackRetryCapCode('user-limit'), true);
    eq(P.isPackRetryCapCode('manual-limit'), true);
    eq(P.isPackRetryCapCode('total-limit'), true);
    eq(P.isPackRetryCapCode('cooldown'), false);

    let now = 10000;
    const p = P.createPackRetryPolicy({ now: () => now });
    eq(typeof p.resetManualCap, 'function', 'policy 缺少 resetManualCap');
    eq(typeof p.resetForNetworkChange, 'function', 'policy 缺少 resetForNetworkChange');
    eq(typeof p.hasCappedPack, 'function', 'policy 缺少 hasCappedPack');

    // 模拟 8 次自动尝试打满 24h 自动上限
    for (let i = 0; i < 8; i++) {
      now += 1000;
      p.noteAttempt('vad', 'auto', now);
    }
    eq(p.canAttempt('vad', 'user', now + 1).code, 'total-limit');
    eq(p.canAttempt('vad', 'auto', now + 1).code, 'total-limit');
    eq(p.hasCappedPack(now + 1), true);

    // 用户显式解封手动上限：user 放行，但 auto 仍被 8 次总顶牢牢锁住（绝不自动死循环！）
    now += 1000;
    eq(p.resetManualCap('vad', now), true);
    eq(p.canAttempt('vad', 'user', now).ok, true, 'resetManualCap 后用户手势未解封');
    eq(p.canAttempt('vad', 'auto', now).code, 'total-limit',
      'resetManualCap 破坏了自动重试 8 次 24h 防循环保护！');

    // 解封后再次失败仍受正常冷却约束
    p.noteAttempt('vad', 'user', now);
    p.noteFailure('vad', 'network', now);
    eq(p.canAttempt('vad', 'user', now + 1000).code, 'cooldown', '解封后失败未继续执行冷却阶梯');

    // snapshot + hydrate 持久化 manualResetAt，且不破坏 autoAt
    const snap = p.snapshot();
    const p2 = P.createPackRetryPolicy({ now: () => now + 20000 });
    p2.hydrate(snap);
    eq(p2.canAttempt('vad', 'user', now + 20000).ok, true);
    eq(p2.canAttempt('vad', 'auto', now + 20000).code, 'total-limit');
  });

  test('resetForNetworkChange 只在真实网络切换（wifi↔cellular / offline→在线）时解封，且保 autoAt', () => {
    let now = 50000;
    const p = P.createPackRetryPolicy({ now: () => now });
    for (let i = 0; i < 5; i++) {
      now += 1000;
      p.noteAttempt('lid', 'user', now);
    }
    for (let i = 0; i < 3; i++) {
      now += 1000;
      p.noteAttempt('lid', 'auto', now);
    }
    eq(p.canAttempt('lid', 'user', now + 1).code, 'user-limit');

    // 首次采样（wifi）不是切换；同制式重复（wifi->wifi）不是切换；断网（wifi->offline）不是恢复
    eq(p.resetForNetworkChange('wifi', now + 100), false, '首次网络状态上报不应触发解封');
    eq(p.canAttempt('lid', 'user', now + 101).code, 'user-limit');
    eq(p.resetForNetworkChange('wifi', now + 200), false, '相同网络制式重复上报不应触发解封');
    eq(p.resetForNetworkChange('offline', now + 300), false, '切到 offline 不应触发解封');
    eq(p.canAttempt('lid', 'user', now + 301).code, 'user-limit');

    // 真实恢复 / 切换：offline -> cellular 解封
    eq(p.resetForNetworkChange('cellular', now + 400), true, 'offline -> cellular 应触发解封');
    eq(p.canAttempt('lid', 'user', now + 401).ok, true, '网络切换后用户重试未解封');
    eq(p.snapshot().packs.lid.autoAt.length, 3, '网络切换清空了 autoAt 计数');
  });

  test('真 boot 首启包屏：撞 24h 上限后露出 #packs-retry-reset，点击后清上限并重新拉起下载', async () => {
    const now = Date.now();
    const store = {
      onboardSeen: 1,
      [P.PACK_RETRY_STORAGE_KEY]: {
        v: 1,
        packs: {
          asr_zh: { userAt: [now - 5000, now - 4000, now - 3000, now - 2000, now - 1000], autoAt: [], retryAt: [], failCount: 1, cooldownUntil: 0, lastReason: 'network' },
          asr_en: { userAt: [now - 5000, now - 4000, now - 3000, now - 2000, now - 1000], autoAt: [], retryAt: [], failCount: 1, cooldownUntil: 0, lastReason: 'network' },
        },
      },
    };
    let calls = 0;
    const netCallbacks = [];
    const app = bootApp({
      store,
      ready: false,
      nativeSpeech: {
        ensureAssets: async () => { calls++; return {}; },
        onNetwork: (fn) => { netCallbacks.push(fn); return () => {}; },
      },
    });
    app.boot();
    ok(await app.waitForScreen('packs'), '冷启未落包屏');
    await tick(30);

    // 撞上限
    app.el('packs-go').click();
    ok(await app.waitFor(() => app.el('packs-go').textContent === '稍后在设置里再试', 800),
      '撞上限后主按钮文案不对: ' + app.el('packs-go').textContent);
    eq(app.el('packs-go').disabled, true);
    eq(app.el('packs-retry-reset').hidden, false, '撞上限后 #packs-retry-reset 未露出');
    eq(app.el('packs-retry-reset').textContent, '我已切换网络，重新尝试');
    eq(app.el('packs-retry-reset').disabled, false);
    eq(calls, 0);

    // 点击「我已切换网络，重新尝试」解封并拉起下载
    app.el('packs-retry-reset').click();
    ok(await app.waitFor(() => calls > 0, 800), '点击 #packs-retry-reset 后未重新拉起下载');
  });

  test('真 boot：网络制式切换仅解封 UI（按钮恢复「重试」），绝不擅自自动发下载', async () => {
    const now = Date.now();
    const store = {
      onboardSeen: 1,
      [P.PACK_RETRY_STORAGE_KEY]: {
        v: 1,
        packs: {
          asr_zh: { userAt: [now - 5000, now - 4000, now - 3000, now - 2000, now - 1000], autoAt: [], retryAt: [], failCount: 1, cooldownUntil: 0, lastReason: 'network' },
          asr_en: { userAt: [now - 5000, now - 4000, now - 3000, now - 2000, now - 1000], autoAt: [], retryAt: [], failCount: 1, cooldownUntil: 0, lastReason: 'network' },
        },
      },
    };
    let calls = 0;
    const netCallbacks = [];
    const app = bootApp({
      store,
      ready: false,
      nativeSpeech: {
        ensureAssets: async () => { calls++; return {}; },
        onNetwork: (fn) => { netCallbacks.push(fn); return () => {}; },
      },
    });
    app.boot();
    ok(await app.waitForScreen('packs'), '冷启未落包屏');
    await tick(30);
    app.el('packs-go').click();
    ok(await app.waitFor(() => app.el('packs-retry-reset').hidden === false, 800), '未进入撞上限态');

    // 首次采样 wifi + 切换到 cellular
    for (const cb of netCallbacks) cb('wifi');
    await tick(10);
    eq(app.el('packs-go').disabled, true, '首次网络上报不应解封');
    for (const cb of netCallbacks) cb('cellular');
    ok(await app.waitFor(() => app.el('packs-go').textContent === '重试' && app.el('packs-go').disabled === false, 800),
      'wifi->cellular 后按钮未恢复可点击「重试」');
    eq(app.el('packs-retry-reset').hidden, true, '解封后应隐藏解封链');
    eq(calls, 0, '网络切换解封绝不可绕过用户手势自动发起下载');
  });

  test('三面 UI（首启包屏 / 听译准备卡 / 设置语言包）、CSS 三形态与 13 语 locale 齐备', () => {
    const shellJsx = read('src/app/AppShell.jsx');
    const listenJsx = read('src/app/listen-view.jsx');
    const listenModel = read('src/app/listen-model.js');
    const settingsJsx = read('src/app/settings-view.jsx');
    const css = read('app/style.css');
    const spec = read('docs/interaction-spec.md');

    ok(/id="packs-retry-reset"[^>]*className="link[^"]*"[^>]*hidden/.test(shellJsx),
      'AppShell 缺默认隐藏的 link 样式 #packs-retry-reset（须守 R6 单填色按钮）');
    ok(/id="app-listen-prep-reset"/.test(listenJsx) && /resetPackRetryAndRetry/.test(listenJsx),
      'listen-view 缺 #app-listen-prep-reset 接线');
    ok(/async function resetPackRetryAndRetry/.test(listenModel) && /firstrun_packs_retry_reset_network/.test(listenModel),
      'listen-model 缺 resetPackRetryAndRetry 或解封文案键');
    ok(/id="langpacks-retry-reset"/.test(settingsJsx) && /firstrun_packs_retry_reset_network/.test(settingsJsx),
      'settings-view 缺 #langpacks-retry-reset 接线');
    ok(/packs-retry-reset/.test(css) && /listen-prep-reset/.test(css) && /langpacks-retry-reset/.test(css),
      'app/style.css 缺三处解封入口样式（含 ≥44pt 命中区）');
    ok(/min-height:\s*44px/.test(css.slice(css.indexOf('packs-retry-reset'))),
      '解封入口样式未显式保证 min-height: 44px 触控命中区');
    ok(/firstrun_packs_retry_reset_network|我已切换网络，重新尝试/.test(spec),
      'docs/interaction-spec.md 未同步更新 24h 重试上限解封交互规则');

    const locales = ['ar', 'de', 'en', 'es', 'fr', 'hi', 'ja', 'ko', 'pt_BR', 'ru', 'th', 'zh_CN', 'zh_TW'];
    for (const loc of locales) {
      const m = JSON.parse(read(`extension/_locales/${loc}/messages.json`));
      ok(m.firstrun_packs_retry_reset_network && typeof m.firstrun_packs_retry_reset_network.message === 'string' && m.firstrun_packs_retry_reset_network.message.trim().length > 0,
        `${loc} 缺少 firstrun_packs_retry_reset_network`);
    }
    const zh = JSON.parse(read('extension/_locales/zh_CN/messages.json'));
    eq(zh.firstrun_packs_retry_reset_network.message, '我已切换网络，重新尝试');
  });
});
