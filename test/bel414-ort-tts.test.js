// test/bel414-ort-tts.test.js — BEL-414 原生直推 ONNX Runtime TTS（Paradee 泰语 7.5 MB + 单句 Kokoro-zh-en）
//
// 钉住 domain-design §2.4 Rule 10：
//   1. MT_DEVICE_TTS_MODELS 泰语条目为商用干净 Apache-2.0 Paradee（paradee-thai-int8-bel414-v1.zip），
//      彻底移除 CC-BY-NC vits-mms-tha；双域中继 url/urlAlt，china 零 .cc 泄漏；
//   2. scripts/sync-app-assets.js 将 mt-ort-tts 贴入 speech-bridge 之前；
//   3. speech-bridge.swift 接入 MTOrtTtsManager（paradee + kokoro），坚守 SYS-4 单 Kokoro 驱逐不变量，
//      并在 SherpaOnnx 回退路径同步热修 sid 与 phone/date/number-zh.fst；
//   4. 零外部依赖的泰语/中英前端规范化与音素表在 app/native/ort-tts.swift 完整就位。
const fs = require('fs');
const path = require('path');
const { describe, test, ok, eq, deepEq, loadModule } = require('./harness');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const CFG_SRC = read('app/device-models.config.js');
const SYNC = read('scripts/sync-app-assets.js');
const BRIDGE = read('app/native/speech-bridge.swift');
const ORT = read('app/native/ort-tts.swift');
const SOURCES = JSON.parse(read('deploy/models-relay/sources.json'));
const CADDY = read('deploy/models-relay/Caddyfile.target');

const PARADEE_SHA = '4ff5f453552de4c72026b4042d6b0d9afe6c8d09c8dcbc82e42b1cc93e8e7292';
const PARADEE_SIZE = 7868020;

describe('BEL-414 · Paradee 商用干净泰语清单与中继', () => {
  const M = loadModule('../app/device-models.config.js', { window: {} });

  test('泰语条目为 paradee（7.50 MB Apache-2.0），彻底移除 CC-BY-NC vits-mms-tha', () => {
    ok(!/vits-mms-tha\.zip/.test(CFG_SRC), 'device-models.config.js 不应再分发 CC-BY-NC vits-mms-tha.zip');
    const th = M.MT_DEVICE_TTS_MODELS.find((m) => m.lang === 'th');
    ok(th, '缺少 lang=th 离线朗读条目');
    eq(th.type, 'paradee');
    eq(th.dir, 'paradee-thai');
    eq(th.model, 'model.int8.onnx');
    eq(th.tokens, 'config.json');
    eq(th.lexicon, 'thai-lexicon.tsv');
    eq(th.dataDir, '');
    eq(th.files.length, 1);
    eq(th.files[0].path, 'paradee-thai-int8-bel414-v1.zip');
    eq(th.files[0].size, PARADEE_SIZE);
    eq(th.files[0].sha256, PARADEE_SHA);
  });

  test('mtDeviceTtsModelsFor 按 flavor 解开 url 与 urlAlt；china 严格无 .cc', () => {
    const cn = M.mtDeviceTtsModelsFor('china').find((m) => m.lang === 'th').files[0];
    const gl = M.mtDeviceTtsModelsFor('global').find((m) => m.lang === 'th').files[0];
    eq(cn.url, 'https://api.belliedmonkey.com/models/paradee-thai-int8-bel414-v1.zip');
    eq(cn.urlAlt, 'https://api.belliedmonkey.com/models/paradee-thai-int8-bel414-v1.zip?src=other');
    eq(gl.url, 'https://api.belliedmonkey.cc/models/paradee-thai-int8-bel414-v1.zip');
    eq(gl.urlAlt, 'https://api.belliedmonkey.cc/models/paradee-thai-int8-bel414-v1.zip?src=other');
    ok(!/api\.belliedmonkey\.cc/.test(cn.url + cn.urlAlt), 'china 泄漏 .cc');
  });

  test('deploy/models-relay 目标稿登记 paradee-thai-int8-bel414-v1.zip', () => {
    const row = SOURCES.files['paradee-thai-int8-bel414-v1.zip'];
    ok(row, 'sources.json 缺 paradee 条目');
    eq(row.kind, 'tts');
    eq(row.handle, '/models/paradee-thai-int8-bel414-v1.zip');
    deepEq(row.default, { china: 'cn', global: 'intl' });
    deepEq(row.other, { china: 'intl', global: 'cn' });
    ok(/handle \/models\/paradee-thai-int8-bel414-v1\.zip \{[\s\S]*?reverse_proxy bt-models:8000/.test(CADDY),
      'Caddyfile.target 缺 paradee handle');
  });
});

describe('BEL-414 · 原生直推 OrtSession 接线与 SYS-4 内存不变量', () => {
  test('sync-app-assets.js 将 mt-ort-tts 贴入 speech-bridge 之前', () => {
    const ortIdx = SYNC.indexOf("src: 'ort-tts.swift'");
    const spIdx = SYNC.indexOf("src: 'speech-bridge.swift'");
    ok(ortIdx > 0, 'BLOCKS 缺 ort-tts.swift');
    ok(ortIdx < spIdx, 'ort-tts.swift 必须在 speech-bridge.swift 之前贴入');
  });

  test('speech-bridge.swift 接入 Paradee 与单句 Kokoro，回退 Sherpa 前必卸载直推 Kokoro（SYS-4）', () => {
    ok(/MTOrtTtsManager\.shared\.synthesizeParadee/.test(BRIDGE), '缺 Paradee 直推入口');
    ok(/MTOrtTtsManager\.shared\.synthesizeKokoro/.test(BRIDGE), '缺 Kokoro 单句直推入口');
    ok(/MTOrtTtsManager\.shared\.unloadKokoro\(\)/.test(BRIDGE), '缺回退 Sherpa 前卸载直推 Kokoro（违反 SYS-4）');
    ok(/phone-zh\.fst.*date-zh\.fst.*number-zh\.fst/.test(BRIDGE), 'Sherpa 回退路径缺 FST 挂载');
    ok(/MTKokoroFrontEnd\.speakerId\(text: text, lang: lang\)/.test(BRIDGE), 'Sherpa 回退路径缺语言感知 sid');
    ok(!/let sid:\s*Int32\b/.test(BRIDGE), 'SherpaOnnxOfflineTtsWrapper.generateWithCallbackWithArg 的 sid 必须是 Swift Int，不能标 Int32');
  });

  test('ort-tts.swift 包含泰语 DP Viterbi G2P、中英前端 TN、sid=3/0 与 iOS 内存告警驱逐', () => {
    ok(/import onnxruntime/.test(ORT), '未复用 vendored onnxruntime 模块');
    ok(/enum MTThaiTextNormalizer/.test(ORT), '缺泰语文本规范化器');
    ok(/final class MTThaiG2P/.test(ORT), '缺泰语 DP Viterbi G2P');
    ok(/enum MTKokoroTextNormalizer/.test(ORT), '缺 Kokoro 中英前端 TN');
    ok(/\\b\(\[aApP\]\)\\\.\(\[mM\]\)\\\./.test(ORT), '缺英文 a.m./p.m. 规范化（避免 10 a.m. 读成 ten a, m）');
    ok(/final class MTKokoroFrontEnd/.test(ORT), '缺 Kokoro 单句词典前端');
    ok(/return \(lang == "zh" \|\| MTKokoroTextNormalizer\.hasCJK\(text\)\) \? 3 : 0/.test(ORT), 'sid=3/0 语言路由不符');
    ok(/didReceiveMemoryWarningNotification/.test(ORT), '缺 iOS 内存告警驱逐');
    ok(/static func isCorruptedPcm/.test(ORT), '缺 ONNX INT8 短句直流爆音防线 isCorruptedPcm');
    ok(/\[3,\s*45,\s*46,\s*48\]/.test(ORT) && /\[0,\s*2,\s*1\]/.test(ORT), '缺短句直流爆音同语种声线重试池');
    ok(!/ChatGPT|OpenAI|Claude|api\.openai|api\.anthropic/i.test(ORT), 'ort-tts.swift 含中国合规禁用词');
  });
});
