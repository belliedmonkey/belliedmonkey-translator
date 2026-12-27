// test/bel571-audio-sunset-and-wiring.test.js — BEL-571 完整闭环测试：
//   1) 全部 4 个受 OpenAI 2027-01-06 / 01-20 / 02-26 停服影响的 BYOK 条目
//      （openai_speech / openrouter_audio / openai_transcribe / openrouter_transcribe）
//      元数据、13 语种文案、零未实测 defaultModel 切换、中国版全剥离 + 零外牌共享文案
//   2) LearnSpeech 运行时 stt_retired 分类、serverMessage 提取、防误报边界及 EngineTest / review 承接
//   3) 双端设置页 #stt-engine-hint 对齐（options.jsx / settings-view.jsx / settings.css）
//   4) upstream-cooldown.js 真实接入所有运行时面（manifest.json 双块 / app-bundle / ext-bundle / 4 个 HTML 页）
//      以及 TranslationCore HTTP 429 无 Retry-After 时的 5 类限流退避与 troubleKind 标注
'use strict';

const fs = require('fs');
const path = require('path');
const { describe, test, ok, eq, loadModule } = require('./harness');
const { stripComments } = require('./lib/strip-comments');

const ROOT = path.join(__dirname, '..');
const TTS_REG = require('../build/tts.config.js');
const STT_REG = require('../build/stt.config.js');
const CHINA_GATE = require('../build/china-gate.js');
const WireFormat = require('../extension/content/wire-format.js');
const UpstreamCooldown = require('../extension/content/upstream-cooldown.js');
const { MODULES: APP_MODULES } = require('../build/app-bundle.js');
const { MODULES: EXT_MODULES } = require('../build/ext-bundle.js');

const LOCALES_DIR = path.join(ROOT, 'extension', '_locales');
const LOCALES = fs.readdirSync(LOCALES_DIR)
  .filter((d) => fs.existsSync(path.join(LOCALES_DIR, d, 'messages.json')))
  .sort();

function setupSttRuntime({ status = 404, body = '', telemetryTracks = [] } = {}) {
  return loadModule(['content/stt-state.js', 'content/request-shape.js', 'learn/speech-input.js', 'learn/engine-test.js'], {
    window: { MT_STT_ENGINES: STT_REG.map((e) => Object.assign({}, e)) },
    WireFormat,
    FormData,
    Blob,
    MTTelemetry: {
      track: (ev, props) => telemetryTracks.push({ ev, props }),
      relayHeaders: async () => ({}),
    },
    fetch: async () => ({
      ok: false,
      status,
      text: async () => body,
    }),
  });
}

describe('BEL-571 — 全部 4 个停服 BYOK 语音/转写条目元数据与 13 语种合规', () => {
  const EXPECTED = [
    { reg: TTS_REG, id: 'openai_speech', date: '2027-01-06', labelKey: 'tts_engine_openai', hintKey: 'tts_hint_openai', defaultModel: 'gpt-4o-mini-tts' },
    { reg: TTS_REG, id: 'openrouter_audio', date: '2027-01-20', labelKey: 'tts_engine_openrouter_audio', hintKey: 'tts_hint_openrouter_audio', defaultModel: 'openai/gpt-audio-mini' },
    { reg: STT_REG, id: 'openai_transcribe', date: '2027-02-26', labelKey: 'stt_engine_openai', hintKey: 'stt_hint_openai', defaultModel: 'whisper-1' },
    { reg: STT_REG, id: 'openrouter_transcribe', date: '2027-02-26', labelKey: 'stt_engine_openrouter', hintKey: 'stt_hint_openrouter', defaultModel: 'openai/gpt-4o-mini-transcribe' },
  ];

  test('4 个条目保留可选且保持既有 defaultModel（零未实测切换），携带 deprecated 与 global-only 隔离', () => {
    for (const want of EXPECTED) {
      const e = want.reg.find((x) => x.id === want.id);
      ok(e, `缺少条目 ${want.id}`);
      eq(e.deprecated, want.date, `${want.id}.deprecated`);
      eq(e.labelKey, want.labelKey, `${want.id}.labelKey`);
      eq(e.hintKey, want.hintKey, `${want.id}.hintKey`);
      eq(e.defaultModel, want.defaultModel, `${want.id}.defaultModel 未经实测不得切换`);
      eq(e.flavors.join(','), 'global', `${want.id} 必须仅限 global`);
    }
    const buildJs = fs.readFileSync(path.join(ROOT, 'build.js'), 'utf8');
    const emitCount = (buildJs.match(/e\.deprecated\s*\?\s*\{\s*deprecated:\s*e\.deprecated\s*\}/g) || []).length;
    ok(emitCount >= 2, `build.js 的 generateTts 与 generateStt 都必须发射 deprecated（当前 ${emitCount} 处）`);
  });

  test('chinaOnlyStripKeys 自动剥离全部 8 个 global-only 停服 labelKey/hintKey，且 13 语种文案完整、stt_retired 零外牌词', () => {
    const keysOf = (e) => [e.hintKey, e.labelKey].filter(Boolean);
    const out = new Set();
    const kept = new Set();
    for (const reg of [require('../build/providers.config.js'), TTS_REG, STT_REG]) {
      for (const e of reg) {
        for (const k of keysOf(e)) (e.flavors.includes('china') ? kept : out).add(k);
      }
    }
    const stripped = [...out].filter((k) => !kept.has(k));
    for (const want of EXPECTED) {
      ok(stripped.includes(want.labelKey), `${want.labelKey} 未被中国版自动剥离`);
      ok(stripped.includes(want.hintKey), `${want.hintKey} 未被中国版自动剥离`);
    }

    ok(LOCALES.length >= 13, `预期至少 13 语种，实际 ${LOCALES.length}`);
    for (const loc of LOCALES) {
      const m = JSON.parse(fs.readFileSync(path.join(LOCALES_DIR, loc, 'messages.json'), 'utf8'));
      for (const want of EXPECTED) {
        const lbl = m[want.labelKey] && m[want.labelKey].message;
        const hint = m[want.hintKey] && m[want.hintKey].message;
        ok(lbl && lbl.includes(want.date), `${loc}/${want.labelKey} 缺少 ${want.date}`);
        ok(hint && hint.includes(want.date), `${loc}/${want.hintKey} 缺少 ${want.date}`);
      }
      const sttRet = m.stt_retired && m.stt_retired.message;
      ok(sttRet && sttRet.length >= 12, `${loc}/stt_retired 缺失或过短`);
      eq(CHINA_GATE.scan([{ name: `${loc}/stt_retired`, text: sttRet }]).length, 0,
        `${loc}/stt_retired 是双 flavor 共享文案，不得含禁牌词`);
    }
  });
});

describe('BEL-571 — LearnSpeech 运行时 stt_retired 分类、防误报边界与双端 UI 对齐', () => {
  const t = (k, fb) => fb;

  test('openai_transcribe / openrouter_transcribe 遇 404 或 400 model_not_found ⇒ stt_retired + serverMessage + EngineTest 具名', async () => {
    const tracks = [];
    const msg = 'The model whisper-1 has been deprecated and shut down.';
    const { LearnSpeech, EngineTest } = setupSttRuntime({
      status: 404,
      body: JSON.stringify({ error: { message: msg, code: 'model_not_found' } }),
      telemetryTracks: tracks,
    });

    let thrown = null;
    try {
      await EngineTest.stt({ engineId: 'openai_transcribe', apiKey: 'sk-test', surface: 'setup_fields' });
    } catch (e) {
      thrown = e;
    }
    ok(thrown, 'EngineTest.stt 应当抛出错误');
    eq(thrown.code, 'stt_retired');
    eq(thrown.status, 404);
    eq(thrown.retryable, false);
    eq(thrown.serverMessage, msg);

    const formatted = EngineTest.format(null, thrown, t);
    ok(/停服/.test(formatted), 'EngineTest.format 未展示停服提示：' + formatted);
    ok(formatted.includes(msg), 'EngineTest.format 未附带服务端原话：' + formatted);
    ok(!/地址或模型名不对/.test(formatted), '不得误报为地址或模型名不对：' + formatted);

    eq(tracks.length, 1);
    eq(tracks[0].props.slot, 'stt');
    eq(tracks[0].props.code, 'other');
    eq(tracks[0].props.http, 404);
    ok(!('serverMessage' in tracks[0].props), '遥测禁止携带 serverMessage');

    // openrouter_transcribe 400 model_not_found 同样归 stt_retired
    const rt2 = setupSttRuntime({
      status: 400,
      body: JSON.stringify({ error: { message: 'Model openai/gpt-4o-mini-transcribe does not exist' } }),
    });
    rt2.LearnSpeech.configure({ engineId: 'openrouter_transcribe', apiKey: 'sk-or-test' });
    let err2 = null;
    try { await rt2.LearnSpeech.test(); } catch (e) { err2 = e; }
    eq(err2 && err2.code, 'stt_retired');
  });

  test('STT 防误报边界：非弃用引擎普通 404 保持 http；401 保持 http；免费额度错误优先；410 归 stt_retired；HTML 不泄 serverMessage', async () => {
    {
      const { LearnSpeech } = setupSttRuntime({
        status: 404,
        body: JSON.stringify({ error: { message: 'The model typo-whisper does not exist' } }),
      });
      LearnSpeech.configure({ engineId: 'local', baseUrl: 'http://127.0.0.1:18790/v1/audio/transcriptions' });
      let err = null;
      try { await LearnSpeech.test(); } catch (e) { err = e; }
      eq(err && err.code, 'http', '非弃用引擎普通 404 不得误判为 stt_retired');
      eq(err && err.serverMessage, 'The model typo-whisper does not exist');
    }
    {
      const { LearnSpeech } = setupSttRuntime({
        status: 401,
        body: JSON.stringify({ error: { message: 'Invalid API key' } }),
      });
      LearnSpeech.configure({ engineId: 'openai_transcribe', apiKey: 'sk-bad' });
      let err = null;
      try { await LearnSpeech.test(); } catch (e) { err = e; }
      eq(err && err.code, 'http', '401 不得误判为 stt_retired');
    }
    {
      const { LearnSpeech } = setupSttRuntime({
        status: 402,
        body: JSON.stringify({ error: 'credit_exhausted' }),
      });
      LearnSpeech.configure({ engineId: 'grant_stt', apiKey: 'bmg_testtoken1234567890' });
      let err = null;
      try { await LearnSpeech.test(); } catch (e) { err = e; }
      eq(err && err.code, 'credit_exhausted', '免费额度错误优先');
      eq(err && err.grant, true);
    }
    {
      const { LearnSpeech } = setupSttRuntime({
        status: 410,
        body: '<html><body>410 Gone</body></html>',
      });
      LearnSpeech.configure({ engineId: 'local', baseUrl: 'http://127.0.0.1:18790/v1/audio/transcriptions' });
      let err = null;
      try { await LearnSpeech.test(); } catch (e) { err = e; }
      eq(err && err.code, 'stt_retired');
      eq(err && err.serverMessage, undefined, 'HTML 错误页不得进入 serverMessage');
    }
  });

  test('双端设置页 #stt-engine-hint 与 review.js sttReasonText 对齐', () => {
    const opt = stripComments(fs.readFileSync(path.join(ROOT, 'src/pages/options.jsx'), 'utf8'));
    const app = stripComments(fs.readFileSync(path.join(ROOT, 'src/app/settings-view.jsx'), 'utf8'));
    const css = stripComments(fs.readFileSync(path.join(ROOT, 'src/shared/settings/settings.css'), 'utf8'));
    const rev = stripComments(fs.readFileSync(path.join(ROOT, 'src/shared/review.js'), 'utf8'));

    ok(opt.includes('id="stt-engine-hint"') && opt.includes('sttEntry.deprecated'),
      'options.jsx 缺少 #stt-engine-hint 弃用警示');
    ok(app.includes('id="stt-engine-hint"') && app.includes('updateSttEngineHint'),
      'settings-view.jsx 缺少 #stt-engine-hint 对齐实现');
    ok(css.includes('#stt-engine-hint.tts-engine-hint--warn'),
      'settings.css 缺少 #stt-engine-hint.tts-engine-hint--warn 规则');
    ok(/case\s+'stt_retired'\s*:\s*return\s+t\(\s*'stt_retired'/.test(rev),
      'src/shared/review.js sttReasonText 缺少 stt_retired 承接');
  });
});

describe('BEL-571 — upstream-cooldown.js 真实运行时接入与 TranslationCore 429 冷却', () => {
  test('upstream-cooldown.js 已接入 manifest.json 双内容脚本块、app-bundle、ext-bundle 与全部 4 个扩展页', () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'extension/manifest.json'), 'utf8'));
    const coreBlocks = manifest.content_scripts.filter((b) => (b.js || []).includes('content/translation-core.js'));
    eq(coreBlocks.length, 2, 'manifest 应有两个加载 translation-core.js 的 content_scripts 块');
    for (const blk of coreBlocks) {
      const ucIdx = blk.js.indexOf('content/upstream-cooldown.js');
      const tcIdx = blk.js.indexOf('content/translation-core.js');
      const apiIdx = blk.js.indexOf('content/translation-api.js');
      ok(ucIdx >= 0 && ucIdx < tcIdx && ucIdx < apiIdx,
        'content/upstream-cooldown.js 必须在 translation-core.js 与 translation-api.js 之前加载');
    }

    ok(APP_MODULES.indexOf('extension/content/upstream-cooldown.js') >= 0
      && APP_MODULES.indexOf('extension/content/upstream-cooldown.js') < APP_MODULES.indexOf('extension/content/translation-core.js'),
      'build/app-bundle.js 必须在 translation-core.js 之前加载 upstream-cooldown.js');

    ok(EXT_MODULES.indexOf('extension/content/upstream-cooldown.js') >= 0
      && EXT_MODULES.indexOf('extension/content/upstream-cooldown.js') < EXT_MODULES.indexOf('extension/content/translation-api.js'),
      'build/ext-bundle.js 必须在 translation-api.js 之前加载 upstream-cooldown.js');

    for (const rel of [
      'extension/options/options.html',
      'extension/learn/review.html',
      'extension/learn/docs.html',
      'extension/onboard/onboard.html',
    ]) {
      const html = fs.readFileSync(path.join(ROOT, rel), 'utf8');
      const ucPos = html.indexOf('content/upstream-cooldown.js');
      const apiPos = html.indexOf('content/translation-api.js');
      ok(ucPos >= 0 && ucPos < apiPos, `${rel} 必须在 translation-api.js 之前加载 upstream-cooldown.js`);
    }
  });

  test('TranslationCore 遇无 Retry-After 的 HTTP 429 时走 UpstreamCooldown 分类并执行 30s 有界退避（非 800ms 猛砸）', async () => {
    const delays = [];
    let nextId = 1;
    const scheduled = new Map();
    const fakeSetTimeout = (fn, ms) => {
      const id = nextId++;
      delays.push(ms);
      scheduled.set(id, fn);
      return id;
    };
    const fakeClearTimeout = (id) => { scheduled.delete(id); };

    const ctx = loadModule(['content/upstream-cooldown.js', 'content/translation-core.js'], {
      window: {},
      setTimeout: fakeSetTimeout,
      clearTimeout: fakeClearTimeout,
      Date,
    });
    const TC = ctx.TranslationCore;

    const err429 = new Error('Rate limit reached for requests per day (RPD)');
    err429.status = 429;
    err429.serverMessage = 'Rate limit reached for requests per day (RPD)';

    const eng = TC.createEngine({
      translate: async () => { throw err429; },
      window: { MAX_PER_TICK: 1, MAX_RETRIES: 2, RETRY_GAP_MS: 800, STALL_MS: 120000 },
    });
    eng.setUnits([{ text: 'Hello world' }]);
    eng.pump();
    // 让微任务队列排空（Promise.race catch + finally 落定）
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));

    eq(err429.troubleKind, 'day', 'RPD 429 必须经 UpstreamCooldown 归类为 day');
    // delays[0] 是 120000ms 看门狗；delays[1] 是 gapTimer，必须落到 30000ms 有界冷却上限而非 800ms
    ok(delays.includes(30000), `无 Retry-After 的生产态 429 必须使用 30000ms 有界冷却，实际 delays=${JSON.stringify(delays)}`);

    // 显式 Retry-After 仍优先
    delays.length = 0;
    const errWithRa = new Error('Too many requests');
    errWithRa.status = 429;
    errWithRa.retryAfter = 4500;
    const eng2 = TC.createEngine({
      translate: async () => { throw errWithRa; },
      window: { MAX_PER_TICK: 1, MAX_RETRIES: 2, RETRY_GAP_MS: 800, STALL_MS: 120000 },
    });
    eng2.setUnits([{ text: 'Second sentence' }]);
    eng2.pump();
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));

    eq(errWithRa.troubleKind, 'minute', 'RPM 429 必须归类为 minute');
    ok(delays.includes(4500), `显式 Retry-After=4500ms 必须保持优先，实际 delays=${JSON.stringify(delays)}`);
  });
});
