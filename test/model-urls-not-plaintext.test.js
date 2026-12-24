// test/model-urls-not-plaintext.test.js — 模型下载地址不得以明文出现在编译进包的配置里（2026-10-05 用户裁定；BEL-433 国际/中国中继分流）。
//
// 理由见 docs/verification-spec.md「硬编码禁令」：反编译能看到 device-models.config.js 的兜底 URL；
// 真实托管地址写在那里等于把 CC-BY-NC 模型的来源暴露给任何人。
// 门禁：
//   - device-models.config.js 的 url/urlAlt 只许自家中继前缀：
//     china 严格 api.belliedmonkey.com/models/（零 api.belliedmonkey.cc），
//     global 已白名单条目（kokoro / paradee-thai-int8-bel414-v1 / speechbrain-ecapa-12lang-v3 / silero_vad_v5 / smart-turn-v3.2-bm12 / sherpa-onnx-sense-voice-zh-en-ja-ko-yue-bel413-v4 / sherpa-onnx-whisper-small-8lang-bel413-v1）走 api.belliedmonkey.cc/models/。
const fs = require('fs');
const path = require('path');
const { describe, test, ok, eq, loadSrc } = require('./harness');

const ROOT = path.join(__dirname, '..');
const src = fs.readFileSync(path.join(ROOT, 'app', 'device-models.config.js'), 'utf8');
const M = require('../app/device-models.config.js');
const PackUnit = loadSrc('src/app/pack-unit.js', 'PackUnit', {}).PackUnit;

// 第三方托管域名（真实地址只许出现在 bt_model_sources 表和部署侧中继里，不进客户端包）
const FORBIDDEN = [
  /github\.com\/belliedmonkey/,
  /modelscope\.cn/,
  /hf-mirror\.com/,
  /huggingface\.co/,
  /cdn-lfs/,
  /raw\.githubusercontent/,
];

const RELAY_CN = 'https://api.belliedmonkey.com/models/';
const RELAY_GLOBAL = 'https://api.belliedmonkey.cc/models/';

describe('模型下载地址不得明文进包（硬编码禁令 & BEL-433 双域中继）', () => {
  test('★ device-models.config.js 的 URL 只许自家域名中继（.com / .cc）', () => {
    const urls = src.match(/https:\/\/[^\s'"]+/g) || [];
    ok(urls.length > 0, '没解析到任何 URL —— 文件形状变了？');
    for (const u of urls) {
      for (const re of FORBIDDEN) {
        ok(!re.test(u), `URL 出现了第三方托管域名（${re.source}）：${u} —— 真实地址只许在 bt_model_sources 表和部署侧中继里（verification-spec「硬编码禁令」）`);
      }
      ok(u.startsWith(RELAY_CN) || u.startsWith(RELAY_GLOBAL),
        `URL 不在自家中继白名单（${RELAY_CN} / ${RELAY_GLOBAL}）：${u}`);
    }
    ok(src.includes('MT_MODEL_RELAY'), '没有 MT_MODEL_RELAY 中继变量 —— china 兜底地址该走自家域名');
    ok(src.includes('MT_MODEL_RELAY_GLOBAL'), '没有 MT_MODEL_RELAY_GLOBAL 中继变量 —— global 兜底地址该走 api.belliedmonkey.cc');
    ok(src.includes(RELAY_CN), 'china 中继地址不是 ' + RELAY_CN);
    ok(src.includes(RELAY_GLOBAL), 'global 中继地址不是 ' + RELAY_GLOBAL);
  });

  test('★ BEL-433：china 全部条目的 url/urlAlt 严格走 api.belliedmonkey.com（零 api.belliedmonkey.cc）', () => {
    const chinaSpecs = [
      ...M.mtDeviceTtsModelsFor('china'),
      M.mtDeviceLidModelsFor('china'),
      M.mtDeviceLidModelsFor('china', { engine: 'whisper' }),
      M.mtDeviceVadFor('china'),
      M.mtDeviceSenseVoiceFor('china'),
      M.mtDeviceWhisperFor('china'),
      M.mtDeviceSmartTurnFor('china'),
      M.mtDeviceParakeetFor('china'),
      M.mtDeviceQwen3AsrFor('china'),
      M.mtDeviceDenoiseFor('china'),
      M.mtDeviceDocLayoutFor('china'),
    ];
    for (const spec of chinaSpecs) {
      for (const f of spec.files) {
        ok(f.url.startsWith(RELAY_CN), `china ${f.path} url 未走 .com 中继: ${f.url}`);
        ok(!f.url.includes('api.belliedmonkey.cc'), `china ${f.path} url 泄漏 .cc: ${f.url}`);
        if (f.urlAlt) {
          ok(f.urlAlt.startsWith(RELAY_CN), `china ${f.path} urlAlt 未走 .com 中继: ${f.urlAlt}`);
          ok(!f.urlAlt.includes('api.belliedmonkey.cc'), `china ${f.path} urlAlt 泄漏 .cc: ${f.urlAlt}`);
        }
      }
    }
  });

  test('★ BEL-433/BEL-413：global 已白名单 6 条走 api.belliedmonkey.cc，未白名单 1 条保留 api.belliedmonkey.com', () => {
    const ttsGlobal = M.mtDeviceTtsModelsFor('global');
    for (const m of ttsGlobal) {
      for (const f of m.files) {
        const expectName = f.path === 'ja.ucd' ? 'pokka-ja-ucd-bsd3-bel505-v1.ucd' : f.path;
        eq(f.url, RELAY_GLOBAL + expectName, `global TTS ${f.path} 应走 api.belliedmonkey.cc`);
      }
    }
    const lidGlobal = M.mtDeviceLidModelsFor('global').files[0];
    eq(lidGlobal.url, RELAY_GLOBAL + 'speechbrain-ecapa-12lang-onnx-v3.zip');
    eq(lidGlobal.urlAlt, RELAY_GLOBAL + 'speechbrain-ecapa-12lang-onnx-v3.zip?src=other');

    const vadGlobal = M.mtDeviceVadFor('global').files[0];
    eq(vadGlobal.url, RELAY_GLOBAL + 'silero_vad_v5.onnx');
    eq(vadGlobal.urlAlt, RELAY_GLOBAL + 'silero_vad_v5.onnx?src=other');

    const svGlobal = M.mtDeviceSenseVoiceFor('global').files[0];
    eq(svGlobal.url, RELAY_GLOBAL + 'sherpa-onnx-sense-voice-zh-en-ja-ko-yue-bel473-v51.zip');
    eq(svGlobal.urlAlt, RELAY_GLOBAL + 'sherpa-onnx-sense-voice-zh-en-ja-ko-yue-bel473-v51.zip?src=other');

    const whGlobal = M.mtDeviceWhisperFor('global').files[0];
    eq(whGlobal.url, RELAY_GLOBAL + 'sherpa-onnx-whisper-small-12lang-bel468-v3.1.zip');
    eq(whGlobal.urlAlt, RELAY_GLOBAL + 'sherpa-onnx-whisper-small-12lang-bel468-v3.1.zip?src=other');

    const pkGlobal = M.mtDeviceParakeetFor('global').files[0];
    eq(pkGlobal.url, RELAY_GLOBAL + 'sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8.zip');
    eq(pkGlobal.urlAlt, RELAY_GLOBAL + 'sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8.zip?src=other');

    const qwGlobal = M.mtDeviceQwen3AsrFor('global').files[0];
    eq(qwGlobal.url, RELAY_GLOBAL + 'sherpa-onnx-qwen3-asr-0.6B-int8.zip');
    eq(qwGlobal.urlAlt, RELAY_GLOBAL + 'sherpa-onnx-qwen3-asr-0.6B-int8.zip?src=other');

    const stGlobal = M.mtDeviceSmartTurnFor('global').files[0];
    eq(stGlobal.url, RELAY_GLOBAL + 'smart-turn-v3.2-bm12.int8.onnx');
    eq(stGlobal.urlAlt, RELAY_GLOBAL + 'smart-turn-v3.2-bm12.int8.onnx?src=other');

    const seGlobal = M.mtDeviceDenoiseFor('global').files[0];
    eq(seGlobal.url, RELAY_GLOBAL + 'gtcrn_clean_c32_v2.onnx');
    eq(seGlobal.urlAlt, RELAY_GLOBAL + 'gtcrn_clean_c32_v2.onnx?src=other');

    const dlGlobal = M.mtDeviceDocLayoutFor('global').files[0];
    eq(dlGlobal.url, RELAY_GLOBAL + 'doclayout-egret-medium-w8a16-bel469-v1.zip');
    eq(dlGlobal.urlAlt, RELAY_GLOBAL + 'doclayout-egret-medium-w8a16-bel469-v1.zip?src=other');

    const punctGlobal = M.mtDevicePunctFor('global').files[0];
    eq(punctGlobal.url, RELAY_GLOBAL + 'punct-12lang-6l-v2-int8-bel472.zip');
    eq(punctGlobal.urlAlt, RELAY_GLOBAL + 'punct-12lang-6l-v2-int8-bel472.zip?src=other');

    const spkGlobal = M.mtDeviceSpeakerFor('global').files[0];
    eq(spkGlobal.url, RELAY_GLOBAL + 'campplus-zh-en-lowvol-v2-int8-bel474.zip');
    eq(spkGlobal.urlAlt, RELAY_GLOBAL + 'campplus-zh-en-lowvol-v2-int8-bel474.zip?src=other');

    // 未在 api.belliedmonkey.cc 白名单放行的 1 条保留 api.belliedmonkey.com
    const whisperGlobal = M.mtDeviceLidModelsFor('global', { engine: 'whisper' }).files[0];
    eq(whisperGlobal.url, RELAY_CN + 'sherpa-onnx-whisper-tiny.zip');
  });

  test('★ packSourceFromSpec 对两条自家中继（.cc 与 .com）均归因 other', () => {
    eq(PackUnit.packSourceFromSpec(M.mtDeviceVadFor('global')), 'other');
    eq(PackUnit.packSourceFromSpec(M.mtDeviceVadFor('china')), 'other');
    eq(PackUnit.packSourceFromSpec(M.mtDeviceLidModelsFor('global')), 'other');
    eq(PackUnit.packSourceFromSpec(M.mtDeviceTtsModelsFor('global')), 'other');
  });
});
