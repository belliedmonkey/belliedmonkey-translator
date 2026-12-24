// test/bel518-pokka-default-tts.test.js — BEL-518 默认多语离线 TTS 切换为 Pokka Mini（保留 Paradee-Thai 与 Kokoro 一键回退）门禁测试
'use strict';

const fs = require('fs');
const path = require('path');
const { describe, test, ok, eq, deepEq, loadModule } = require('./harness');
const chinaGate = require('../build/china-gate.js');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const stripComments = (src) => src.split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');

const CFG = require('../app/device-models.config.js');
const BRIDGE = stripComments(read('app/native/speech-bridge.swift'));
const VIEW = read('src/app/settings-view.jsx');
const SPEC = read('docs/interaction-spec.md');

describe('BEL-518 · 默认多语离线 TTS 切换 Pokka Mini（保留 Paradee-Thai 与 Kokoro 一键回退）', () => {
  test('MT_DEVICE_TTS_MODELS 为 12 门核心默认包（th=Paradee + 11 语 Pokka），Kokoro 独立保留在可选回退表', () => {
    const coreG = CFG.mtDeviceTtsModelsFor('global');
    const coreC = CFG.mtDeviceTtsModelsFor('china');
    eq(coreG.length, 12);
    ok(coreG.every((m) => !m.optional), '默认核心包不得带 optional:true');
    eq(coreG.find((m) => m.lang === 'th').type, 'paradee', '泰语硬保留 Paradee-Thai');
    const pokka = coreG.filter((m) => m.type === 'pokka');
    eq(pokka.length, 11, 'Pokka 必须覆盖全部 11 门非泰核心语种');
    ok(!pokka.some((m) => m.lang === 'th'), 'Pokka 严禁包含泰语');
    eq(pokka.find((m) => m.lang === 'ja').files.length, 2, '日语必须按需附带 ja.ucd');
    for (const m of coreC) {
      for (const f of m.files) {
        ok(f.url.startsWith('https://api.belliedmonkey.com/models/'), 'china 默认核心包必须走 .com');
        ok(!/belliedmonkey\.cc/i.test(f.url + (f.urlAlt || '')), 'china 默认核心包严禁泄漏 .cc');
      }
    }

    const kokG = CFG.mtDeviceTtsKokoroModelsFor('global');
    eq(kokG.length, 2);
    deepEq(kokG.map((m) => m.lang), ['zh', 'en']);
    ok(kokG.every((m) => m.optional === true && m.dir === 'kokoro-zh-en' && m.type === 'kokoro'));
  });

  test('speech-bridge.swift 支持同语种多包并存、preferredPack 一键回退、单文件跳过重下与 Pokka 删包驱逐/倍速', () => {
    ok(/modelsByKey:\s*\[ModelKey:\s*Model\]/.test(BRIDGE), 'MTDeviceSpeech 必须按 ModelKey(lang, dir) 存储以支持 Pokka + Kokoro 并存');
    ok(/private func resolveModel\(lang:\s*String,\s*requestedPack:\s*String\)/.test(BRIDGE), '缺少同语种多包路由 resolveModel');
    ok(/if !requestedPack\.isEmpty,\s*let exact = candidates\.first/.test(BRIDGE), '必须尊重 requestedPack 实现一键切回 Kokoro');
    ok(/case "paradee": return 0[\s\S]*case "pokka": return 1[\s\S]*case "kokoro": return 2/.test(BRIDGE),
      '默认优先级必须是 Paradee(th) > Pokka > Kokoro 回退 > Piper');
    ok(/private func fileInstalled\(/.test(BRIDGE) && /if self\.fileInstalled\(f, in: d\)/.test(BRIDGE),
      'download(models:) 必须按单文件跳过已装项，避免按需补下 ja.ucd 时重下 135 MB 主包');
    ok(/if isPokkaPack \{\s*MTPokkaTtsManager\.shared\.unload\(\)/.test(BRIDGE),
      'removePack 删除 pokka-mini-web 前必须先卸载 PokkaHandle');
    ok(/MTPokkaTtsManager\.shared\.synthesize[\s\S]{0,120}/.test(BRIDGE) && /prepareBox\(id: id, sampleRate: 24000\.0, playbackSpeed: clampedSpeed\)/.test(BRIDGE),
      'Pokka 播放必须透传 clampedSpeed 以支持 0.8x/1.2x 倍速跟读');
  });

  test('LearnTTS 在 preferredPack=kokoro-zh-en 时定向拉取 Kokoro 回退包，默认则拉取 Pokka', async () => {
    const assets = [];
    const native = {
      available: () => true,
      ttsProbe: () => Promise.resolve({ ok: false, reason: 'assets', langs: [] }),
      ttsLangs: () => [],
      ensureAssets: (kind, spec) => { assets.push(spec); return Promise.resolve({ ok: true }); },
      speak: () => ({ started: Promise.resolve(true), done: Promise.resolve() }),
      stop() {},
      systemVoice: () => Promise.resolve(false),
    };
    const LearnModel = loadModule('learn-model.js', { window: {} }).LearnModel;
    const WireFormat = require('../extension/content/wire-format.js');
    const ctx = loadModule(['content/request-shape.js', 'learn/tts.js'], {
      window: {
        MT_TTS_ENGINES: [{ id: 'device', type: 'device-speech', needsKey: false, returnsAudio: false, defaultEndpoint: null }],
        MT_FLAVOR: 'global',
      },
      LearnModel,
      LearnStore: { getAudio: () => Promise.resolve(null), putAudio: () => Promise.resolve() },
      WireFormat,
      LearnRules: loadModule('learn-rules.js', { window: {} }).LearnRules,
      NativeSpeech: native,
      mtDeviceTtsModelsFor: CFG.mtDeviceTtsModelsFor,
      mtDeviceTtsAllModelsFor: CFG.mtDeviceTtsAllModelsFor,
      speechSynthesis: undefined, SpeechSynthesisUtterance: undefined,
      AbortController, fetch: () => Promise.reject(new Error('no net')), Uint8Array,
      btoa: (s) => Buffer.from(s, 'binary').toString('base64'),
    });
    const TTS = ctx.LearnTTS;
    TTS.configure({ engineId: 'device', preferredPack: 'kokoro-zh-en' });
    await TTS.speak('你好', 'zh');
    eq(assets.length, 1);
    ok(assets[0].every((m) => m.dir === 'kokoro-zh-en'), '显式切回 kokoro-zh-en 时必须下载 Kokoro 而不是 Pokka');

    TTS.configure({ engineId: 'device', preferredPack: '' });
    await TTS.speak('こんにちは', 'ja');
    eq(assets.length, 2);
    eq(assets[1][0].dir, 'pokka-mini-web');
    eq(assets[1][0].files.length, 2, '默认日语应拉取 pokka-mini-web + ja.ucd');
  });

  test('设置页 UI 展示 Pokka 主卡 + Paradee 泰语 + Kokoro 回退一键切换，且 13 语新增键过国区门禁', () => {
    ok(/dir:\s*'pokka-mini-web'/.test(VIEW), 'settings-view.jsx 缺少 Pokka Mini 主卡');
    ok(/preferredOnUse:\s*'kokoro-zh-en'/.test(VIEW), 'Kokoro 卡片必须支持一键切回 preferredPack=kokoro-zh-en');
    ok(/preferredPack:\s*packDir/.test(VIEW), '卡内试听必须按 packDir 精准路由，避免 Pokka/Kokoro 串包');
    ok(/Pokka Mini/.test(SPEC) && /Kokoro K4b/.test(SPEC), 'docs/interaction-spec.md 必须同步记录默认切换与回退位');

    const locDir = path.join(ROOT, 'extension', '_locales');
    const locales = fs.readdirSync(locDir).filter((d) => fs.statSync(path.join(locDir, d)).isDirectory()).sort();
    eq(locales.length, 13);
    const filesForChinaGate = [];
    for (const loc of locales) {
      const json = JSON.parse(fs.readFileSync(path.join(locDir, loc, 'messages.json'), 'utf8'));
      for (const k of ['tts_pack_pokka_title', 'tts_pack_pokka_desc']) {
        ok(json[k] && typeof json[k].message === 'string' && json[k].message.trim().length > 0, `${loc} 缺少 ${k}`);
      }
      filesForChinaGate.push({
        name: `extension/_locales/${loc}/messages.json`,
        text: `${json.tts_pack_pokka_title.message}\n${json.tts_pack_pokka_desc.message}`,
      });
    }
    deepEq(chinaGate.scan(filesForChinaGate), [], 'Pokka 13 语文案命中中国合规门禁');
  });
});
