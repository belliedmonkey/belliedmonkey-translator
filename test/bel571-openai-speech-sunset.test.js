// test/bel571-openai-speech-sunset.test.js — BEL-571 OpenAI /v1/audio/speech 2027-01-06 停服预警与运行时兜底。
//
// 钉住四条不变量：
//   1. 注册表元数据：openai_speech 保留（老用户不白屏/不落 unknown_provider），标 deprecated:'2027-01-06'、
//      labelKey:'tts_engine_openai'、hintKey:'tts_hint_openai'、flavors:['global']、oneClick:false；
//      13 语种含停服日期与迁移提示，且 tts_retired 全语种零外牌词（双 flavor 共享）。
//   2. 运行时分类：openai_speech 的 404 / 400(model_not_found)、任意引擎的 410 或明确 deprecated/retired 报文
//      具名为 speech_retired（带 serverMessage），不误报为「地址或模型名不对」；非弃用引擎普通 404 保持 http，
//      401 保持 http，免费额度具名错误优先。
//   3. 双端设置页一致：options.jsx 与 settings-view.jsx 同名渲染 #tts-engine-hint + .tts-engine-hint--warn +
//      role="alert"；settings.css 走 var(--danger)（零裸 hex、零 display 覆写）。
//   4. 播客模式（driving-model.js）与 EngineTest（含遥测零 serverMessage 泄漏）均具名承接 speech_retired。
'use strict';

const fs = require('fs');
const path = require('path');
const { describe, test, ok, eq, loadModule } = require('./harness');
const { stripComments } = require('./lib/strip-comments');

const ROOT = path.join(__dirname, '..');
const REGISTRY = require('../build/tts.config.js');
const CHINA_GATE = require('../build/china-gate.js');
const WireFormat = require('../extension/content/wire-format.js');
const LearnDriving = require('../extension/content/learn-driving.js');

const LOCALES_DIR = path.join(ROOT, 'extension', '_locales');
const LOCALES = fs.readdirSync(LOCALES_DIR)
  .filter((d) => fs.existsSync(path.join(LOCALES_DIR, d, 'messages.json')))
  .sort();

function setupRuntime({ status = 404, body = '', telemetryTracks = [] } = {}) {
  const LearnModel = loadModule('learn-model.js', { window: {} }).LearnModel;
  const ctx = loadModule(['content/request-shape.js', 'learn/tts.js', 'learn/engine-test.js'], {
    window: { MT_TTS_ENGINES: REGISTRY.map((e) => Object.assign({}, e)) },
    LearnModel,
    WireFormat,
    LearnStore: {
      getAudio: async () => null,
      putAudio: async () => {},
    },
    MTTelemetry: {
      track: (ev, props) => telemetryTracks.push({ ev, props }),
      relayHeaders: async () => ({}),
    },
    AbortController,
    fetch: async () => ({
      ok: false,
      status,
      text: async () => body,
    }),
  });
  return ctx;
}

describe('BEL-571 — openai_speech 停服元数据与 13 语种合规', () => {
  test('build/tts.config.js 中 openai_speech 携带 deprecated 与本地化 labelKey/hintKey，且仅限 global', () => {
    const oa = REGISTRY.find((e) => e.id === 'openai_speech');
    ok(oa, 'openai_speech 必须保留在注册表中，避免老用户配置变成空白下拉或 unknown_provider');
    eq(oa.deprecated, '2027-01-06');
    eq(oa.labelKey, 'tts_engine_openai');
    eq(oa.hintKey, 'tts_hint_openai');
    eq(oa.oneClick, false);
    eq(oa.flavors.join(','), 'global');
  });

  test('build.js generateTts 透传 deprecated；chinaOnlyStripKeys 自动剥离 tts_engine_openai 与 tts_hint_openai', () => {
    const buildJs = fs.readFileSync(path.join(ROOT, 'build.js'), 'utf8');
    ok(/e\.deprecated\s*\?\s*\{\s*deprecated:\s*e\.deprecated\s*\}/.test(buildJs),
      'build.js generateTts 未发射 deprecated 字段');
    const keysOf = (e) => [e.hintKey, e.labelKey].filter(Boolean);
    const out = new Set();
    const kept = new Set();
    for (const reg of [
      require('../build/providers.config.js'),
      require('../build/tts.config.js'),
      require('../build/stt.config.js'),
    ]) {
      for (const e of reg) {
        for (const k of keysOf(e)) (e.flavors.includes('china') ? kept : out).add(k);
      }
    }
    const stripped = [...out].filter((k) => !kept.has(k));
    ok(stripped.includes('tts_engine_openai'), 'tts_engine_openai 未被 chinaOnlyStripKeys 剥离');
    ok(stripped.includes('tts_hint_openai'), 'tts_hint_openai 未被 chinaOnlyStripKeys 剥离');
  });

  test('13 语种均具备 tts_engine_openai / tts_hint_openai（带停服日期）及 100% 零品牌词的 tts_retired', () => {
    ok(LOCALES.length >= 13, `预期至少 13 个语种，实际 ${LOCALES.length}`);
    for (const loc of LOCALES) {
      const m = JSON.parse(fs.readFileSync(path.join(LOCALES_DIR, loc, 'messages.json'), 'utf8'));
      const eng = m.tts_engine_openai && m.tts_engine_openai.message;
      const hint = m.tts_hint_openai && m.tts_hint_openai.message;
      const ret = m.tts_retired && m.tts_retired.message;
      ok(eng && eng.includes('2027-01-06'), `${loc}/tts_engine_openai 缺少 2027-01-06：${eng}`);
      ok(hint && hint.includes('2027-01-06') && hint.includes('/v1/audio/speech'),
        `${loc}/tts_hint_openai 缺少 2027-01-06 或 /v1/audio/speech：${hint}`);
      ok(ret && ret.length >= 12, `${loc}/tts_retired 缺失或过短`);
      const hits = CHINA_GATE.scan([{ name: `${loc}/tts_retired`, text: ret }]);
      eq(hits.length, 0, `${loc}/tts_retired 是双 flavor 共享文案，不得含禁牌词：${hits.join(', ')}`);
    }
  });
});

describe('BEL-571 — 运行时 speech_retired 分类、serverMessage 提取与防误报边界', () => {
  const t = (k, fb) => fb;

  test('openai_speech 返回 HTTP 404（含停服 JSON 正文）⇒ speech_retired + 保留 serverMessage + EngineTest 具名引导', async () => {
    const tracks = [];
    const msg = 'The model gpt-4o-mini-tts has been deprecated and retired.';
    const { LearnTTS, EngineTest } = setupRuntime({
      status: 404,
      body: JSON.stringify({ error: { message: msg, code: 'model_not_found' } }),
      telemetryTracks: tracks,
    });
    LearnTTS.configure({ engineId: 'openai_speech', apiKey: 'sk-test' });

    const sp = await LearnTTS.speak('Hello', 'en');
    eq(sp.ok, false);
    eq(sp.reason, 'speech_retired');
    eq(sp.status, 404);
    ok(/停服/.test(LearnTTS.reason(sp.reason, t)), 'LearnTTS.reason 未说明已停服');

    const pf = await LearnTTS.prefetch('Hello again', 'en');
    eq(pf.ok, false);
    eq(pf.reason, 'speech_retired');
    eq(pf.status, 404);

    let thrown = null;
    try {
      await EngineTest.tts({ engineId: 'openai_speech', apiKey: 'sk-test', surface: 'setup_fields' });
    } catch (e) {
      thrown = e;
    }
    ok(thrown, 'EngineTest.tts 应当抛出错误');
    eq(thrown.code, 'speech_retired');
    eq(thrown.status, 404);
    eq(thrown.retryable, false);
    eq(thrown.serverMessage, msg);

    const formatted = EngineTest.format(null, thrown, t);
    ok(/停服/.test(formatted), 'EngineTest.format 必须展示停服提示：' + formatted);
    ok(formatted.includes(msg), 'EngineTest.format 必须附带服务端原话：' + formatted);
    ok(!/地址或模型名不对/.test(formatted), '不得把已停服端点误报成「地址或模型名不对」：' + formatted);

    eq(tracks.length, 1);
    eq(tracks[0].ev, 'engine_test');
    eq(tracks[0].props.slot, 'tts');
    eq(tracks[0].props.result, 'fail');
    eq(tracks[0].props.code, 'other');
    eq(tracks[0].props.http, 404);
    ok(!('serverMessage' in tracks[0].props), '遥测 props 禁止携带 serverMessage');
  });

  test('openai_speech 空正文 404、400 model_not_found、以及任意引擎 410 / deprecated 报文均归 speech_retired', async () => {
    for (const tc of [
      { label: 'deprecated engine empty 404', engineId: 'openai_speech', baseUrl: '', status: 404, body: '' },
      { label: 'deprecated engine 400 model_not_found', engineId: 'openai_speech', baseUrl: '', status: 400,
        body: JSON.stringify({ error: { message: 'The model gpt-4o-mini-tts does not exist', code: 'model_not_found' } }) },
      { label: 'any engine HTTP 410 Gone', engineId: 'local', baseUrl: 'http://127.0.0.1:8880/v1/audio/speech', status: 410, body: '' },
      { label: 'any engine 400 explicit deprecated', engineId: 'local', baseUrl: 'http://127.0.0.1:8880/v1/audio/speech', status: 400,
        body: JSON.stringify({ error: { message: 'This speech endpoint is deprecated and no longer supported.' } }) },
    ]) {
      const { LearnTTS } = setupRuntime({ status: tc.status, body: tc.body });
      LearnTTS.configure({ engineId: tc.engineId, baseUrl: tc.baseUrl, apiKey: 'sk-test' });
      const sp = await LearnTTS.speak('Hi', 'en');
      eq(sp.ok, false, tc.label);
      eq(sp.reason, 'speech_retired', tc.label);
    }
  });

  test('防误报边界：非弃用引擎普通 404 保持 http；401 保持 http；免费额度具名错误优先；HTML 正文不进 serverMessage', async () => {
    {
      const { LearnTTS } = setupRuntime({
        status: 404,
        body: JSON.stringify({ error: { message: 'The model my-typo-model does not exist' } }),
      });
      LearnTTS.configure({ engineId: 'local', baseUrl: 'http://127.0.0.1:8880/v1/audio/speech' });
      let err = null;
      try { await LearnTTS.test(); } catch (e) { err = e; }
      eq(err && err.code, 'http', '非弃用引擎普通模型拼错 404 不得误判为 speech_retired');
      eq(err && err.serverMessage, 'The model my-typo-model does not exist');
    }

    {
      const { LearnTTS } = setupRuntime({
        status: 401,
        body: JSON.stringify({ error: { message: 'Incorrect API key provided.' } }),
      });
      LearnTTS.configure({ engineId: 'openai_speech', apiKey: 'sk-bad' });
      let err = null;
      try { await LearnTTS.test(); } catch (e) { err = e; }
      eq(err && err.code, 'http', '401 鉴权失败不得误判为 speech_retired');
      eq(err && err.serverMessage, 'Incorrect API key provided.');
    }

    {
      const { LearnTTS } = setupRuntime({
        status: 402,
        body: JSON.stringify({ error: 'credit_exhausted' }),
      });
      LearnTTS.configure({ engineId: 'grant_speech', apiKey: 'bmg_testtoken1234567890' });
      let err = null;
      try { await LearnTTS.test(); } catch (e) { err = e; }
      eq(err && err.code, 'credit_exhausted', '免费额度具名错误必须优先');
      eq(err && err.grant, true);
    }

    {
      const { LearnTTS } = setupRuntime({
        status: 404,
        body: '<html><body><h1>404 Not Found</h1></body></html>',
      });
      LearnTTS.configure({ engineId: 'openai_speech', apiKey: 'sk-test' });
      let err = null;
      try { await LearnTTS.test(); } catch (e) { err = e; }
      eq(err && err.code, 'speech_retired');
      eq(err && err.serverMessage, undefined, 'HTML 错误页不得进入 serverMessage');
    }
  });
});

describe('BEL-571 — 双端设置页 #tts-engine-hint 一致性与播客模式承接', () => {
  test('options.jsx 与 settings-view.jsx 均渲染 #tts-engine-hint 并按 deprecated 挂 .tts-engine-hint--warn 与 role="alert"', () => {
    const opt = stripComments(fs.readFileSync(path.join(ROOT, 'src/pages/options.jsx'), 'utf8'));
    const app = stripComments(fs.readFileSync(path.join(ROOT, 'src/app/settings-view.jsx'), 'utf8'));
    const css = stripComments(fs.readFileSync(path.join(ROOT, 'src/shared/settings/settings.css'), 'utf8'));

    ok(opt.includes('id="tts-engine-hint"') && opt.includes('tts-engine-hint--warn') && opt.includes('ttsEntry.deprecated'),
      'options.jsx 缺少 #tts-engine-hint 弃用警示样式');
    ok(app.includes('id="tts-engine-hint"') && app.includes('tts-engine-hint--warn') && app.includes('updateTtsEngineHint'),
      'App settings-view.jsx 缺少 #tts-engine-hint 对齐实现');
    ok(/updateTtsEngineHint\(engineId\)/.test(app),
      'settings-view.jsx paintTtsFieldLayout 未调用 updateTtsEngineHint');

    const warnRule = css.match(/#tts-engine-hint\.tts-engine-hint--warn[^{]*\{([^}]*)\}/);
    ok(warnRule, 'src/shared/settings/settings.css 缺少 #tts-engine-hint.tts-engine-hint--warn 样式');
    ok(/var\(--danger\)/.test(warnRule[1]), '停服提醒必须走 Organic var(--danger)');
    ok(!/\bdisplay\s*:/.test(warnRule[1]), '停服提醒样式禁止声明 display（否则会压掉 hidden）');
    ok(!/#[0-9a-fA-F]{3,6}\b/.test(warnRule[1]), '停服提醒样式禁止裸 hex');
  });

  test('播客模式：LearnDriving 遇 speech_retired 立即停机（不空转跳过），driving-model 具名承接 tts_retired', () => {
    const r = LearnDriving.reduce(
      { name: 'speaking', seg: 0 },
      'tts_fail',
      'speech_retired',
      { plan: { segments: [{ what: 'source', pass: 1 }] } }
    );
    eq(r.state.name, 'stopped_error', 'speech_retired 是整引擎停服，必须停机而非逐卡空转跳过');
    ok(r.effects.some((fx) => fx.t === 'note' && fx.code === 'speech_retired' && fx.src === 'tts'),
      '停机必须发具名 note');

    const dm = stripComments(fs.readFileSync(path.join(ROOT, 'src/app/driving-model.js'), 'utf8'));
    const matches = dm.match(/case\s+'speech_retired'\s*:\s*return\s+t\(\s*'tts_retired'/g) || [];
    eq(matches.length, 2, 'src/app/driving-model.js 的 ttsReason 与 noteFor 两处都必须承接 speech_retired');
  });
});
