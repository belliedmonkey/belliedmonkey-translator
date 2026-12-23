// test/e1-whisper.test.js — BEL-413 / BEL-451 / BEL-452 / BEL-453 四包端侧离线 ASR 架构不变量
// 钉：Pack A/B 互补 · BEL-452 Parakeet TDT 0.6B v3（high_spec/desktop_pro）· BEL-453 Qwen3-ASR 0.6B（desktop_pro 全 12 语，零 2x 尾静音）·
// 全局四包 Single-Offline-ASR-in-RAM 互斥逐出 · 双域中继零品牌词 · domain-design §2.4 Rule 9 + Rule 12。
'use strict';
const fs = require('fs');
const path = require('path');
const { describe, test, ok, eq, deepEq } = require('./harness');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const SWIFT_W = read('app/native/e1-whisper.swift');
const SWIFT_SV = read('app/native/e1-sensevoice.swift');
const SWIFT_BIG = read('app/native/e1-bigpacks.swift');
const SWIFT_ROUTER = read('app/native/asr-routing.swift');
const SWIFT_SB = read('app/native/speech-bridge.swift');
const NATIVE_JS = read('app/native-speech.js');
const SYNC = read('scripts/sync-app-assets.js');
const DOMAIN = read('docs/domain-design.md');
const MODELS = require('../app/device-models.config.js');

describe('BEL-413 / BEL-451 Pack B Whisper 8-Lang · 非对称双包互补与清单纪律', () => {
  test('8 门目标语与 Pack A（zh/en/ja/ko/yue）严格互补', () => {
    const want = ['ar', 'de', 'es', 'fr', 'it', 'pt', 'ru', 'th'];
    deepEq([...MODELS.MT_DEVICE_WHISPER.langs].sort(), want, 'MT_DEVICE_WHISPER.langs 不等于 8 语集');
    for (const lang of want) {
      ok(SWIFT_W.includes('"' + lang + '"'), 'e1-whisper.swift 缺语种 ' + lang);
    }
    for (const packA of ['zh', 'en', 'ja', 'ko', 'yue']) {
      ok(!MODELS.MT_DEVICE_WHISPER.langs.includes(packA), 'Pack B 清单不得与 Pack A 重叠: ' + packA);
    }
  });

  test('MT_DEVICE_WHISPER / PARAKEET / QWEN3_ASR 均走双域中继且零第三方主机/零禁用品牌词', () => {
    eq(MODELS.MT_DEVICE_WHISPER.vadArm, 'sil0.5_thr0.3_max8');
    eq(MODELS.MT_DEVICE_WHISPER.vad.minSilenceDuration, 0.5);
    eq(MODELS.MT_DEVICE_WHISPER.vad.threshold, 0.3);
    eq(MODELS.MT_DEVICE_WHISPER.vad.maxSpeechDuration, 8);

    const factories = [
      ['Pack B Whisper', MODELS.mtDeviceWhisperFor],
      ['BEL-452 Parakeet', MODELS.mtDeviceParakeetFor],
      ['BEL-453 Qwen3-ASR', MODELS.mtDeviceQwen3AsrFor],
    ];
    for (const [label, fn] of factories) {
      const g = fn('global').files[0];
      const c = fn('china').files[0];
      ok(g.url.startsWith('https://api.belliedmonkey.cc/models/'), `${label} global url 非 .cc 中继: ${g.url}`);
      eq(g.urlAlt, g.url + '?src=other', `${label} global urlAlt 非 ?src=other`);
      ok(c.url.startsWith('https://api.belliedmonkey.com/models/'), `${label} china url 非 .com 中继: ${c.url}`);
      eq(c.urlAlt, c.url + '?src=other', `${label} china urlAlt 非 ?src=other`);
      ok(!/api\.belliedmonkey\.cc/.test(c.url + c.urlAlt), `${label} china 泄漏 .cc`);
    }

    const combined = JSON.stringify([MODELS.MT_DEVICE_WHISPER, MODELS.MT_DEVICE_PARAKEET, MODELS.MT_DEVICE_QWEN3_ASR])
      + SWIFT_W + SWIFT_BIG + SWIFT_ROUTER;
    ok(!/OpenAI|ChatGPT|Claude|supabase\.co|huggingface|modelscope/i.test(combined),
      'ASR 配置或 Swift 含禁用品牌词或第三方主机名');
  });

  test('sync-app-assets 按顺序登记 mt-e1-sensevoice → mt-e1-whisper → mt-e1-bigpacks', () => {
    const iSv = SYNC.indexOf("name: 'mt-e1-sensevoice'");
    const iW = SYNC.indexOf("name: 'mt-e1-whisper'");
    const iBig = SYNC.indexOf("name: 'mt-e1-bigpacks'");
    ok(iSv >= 0 && iW > iSv && iBig > iW, 'BLOCKS 顺序未保持 sensevoice → whisper → bigpacks');
    ok(/e1-whisper\.swift/.test(SYNC) && /e1-bigpacks\.swift/.test(SYNC), 'sync-app-assets 缺少 Swift 块路径');
  });
});

describe('BEL-451 / BEL-452 / BEL-453 · 全局四包 Single-Offline-ASR-in-RAM 互斥逐出', () => {
  test('四宿主均暴露 unload()，加载前均逐出其余三宿主', () => {
    ok(/func unload\(\)/.test(SWIFT_SV), 'MTE1SenseVoice 缺 unload()');
    ok(/func unload\(\)/.test(SWIFT_W), 'MTE1Whisper 缺 unload()');
    ok(/final class MTE1Parakeet[\s\S]*func unload\(\)/.test(SWIFT_BIG), 'MTE1Parakeet 缺 unload()');
    ok(/final class MTE1Qwen3Asr[\s\S]*func unload\(\)/.test(SWIFT_BIG), 'MTE1Qwen3Asr 缺 unload()');

    ok(/MTE1Whisper\.shared\.unload\(\)/.test(SWIFT_SV)
      && /MTE1Parakeet\.shared\.unload\(\)/.test(SWIFT_SV)
      && /MTE1Qwen3Asr\.shared\.unload\(\)/.test(SWIFT_SV), 'SenseVoice ensureReady 未逐出其余三宿主');
    ok(/MTE1SenseVoice\.shared\.unload\(\)/.test(SWIFT_W)
      && /MTE1Parakeet\.shared\.unload\(\)/.test(SWIFT_W)
      && /MTE1Qwen3Asr\.shared\.unload\(\)/.test(SWIFT_W), 'Whisper ensureReady 未逐出其余三宿主');
    ok(/MTE1SenseVoice\.shared\.unload\(\)/.test(SWIFT_BIG)
      && /MTE1Whisper\.shared\.unload\(\)/.test(SWIFT_BIG), 'BigPacks ensureReady 未逐出 Pack A/B');
  });

  test('四宿主均监听 iOS didReceiveMemoryWarningNotification 释放内存', () => {
    ok(/didReceiveMemoryWarningNotification/.test(SWIFT_SV), 'SenseVoice 未监听内存告警');
    ok(/didReceiveMemoryWarningNotification/.test(SWIFT_W), 'Whisper 未监听内存告警');
    eq((SWIFT_BIG.match(/didReceiveMemoryWarningNotification/g) || []).length, 2,
      'Parakeet 与 Qwen3-ASR 必须各自监听内存告警');
  });

  test('BEL-504/BEL-509 · 无中文全角标点归一化与大包 120s 空闲自动卸载接线完整', () => {
    ok(/static func normalizeStrayFullwidthPunct\(/.test(SWIFT_ROUTER), 'asr-routing.swift 缺 normalizeStrayFullwidthPunct');
    ok(/normalizeLatinArtifacts\(normalizeStrayFullwidthPunct\(text\)\)/.test(SWIFT_ROUTER), 'cleanCjkSpaces 未串联 normalizeStrayFullwidthPunct');
    ok(/final class MTAsrIdleEvictor/.test(SWIFT_ROUTER), 'asr-routing.swift 缺 MTAsrIdleEvictor');
    eq((SWIFT_BIG.match(/MTAsrIdleEvictor\(timeoutSec:\s*120\.0\)/g) || []).length, 2,
      'e1-bigpacks.swift 须为 Parakeet 与 Qwen3-ASR 各自挂接 120s 空闲卸载器');
    ok((SWIFT_BIG.match(/idleEvictor\.touch\(\)/g) || []).length >= 6, 'e1-bigpacks.swift 须在 ensureReady/decode 中续期 idleEvictor');
    eq((SWIFT_BIG.match(/idleEvictor\.cancel\(\)/g) || []).length, 2, 'e1-bigpacks.swift 须在 unload() 中取消 idleEvictor');
  });
});

describe('BEL-413 Pack B / BEL-452 Parakeet / BEL-453 Qwen3-ASR 原生约束', () => {
  test('Pack B Whisper 保留 max_tokens_per_second=24、denseTokenLangs 2x 尾部静音与 29.5s 封顶', () => {
    ok(/static let maxTokensPerSecond = "24"/.test(SWIFT_W), '缺 maxTokensPerSecond = "24"');
    ok(/SherpaOnnxOfflineStreamSetOption\(stream,\s*"max_tokens_per_second",\s*MTE1WhisperConst\.maxTokensPerSecond\)/.test(SWIFT_W),
      'decode 未设 max_tokens_per_second=24');
    ok(/language:\s*language,/.test(SWIFT_W) && /task:\s*"transcribe"/.test(SWIFT_W),
      'OfflineWhisperModelConfig 未绑定会话级 language');
    ok(/denseTokenLangs:\s*Set<String>\s*=\s*\["th",\s*"ar",\s*"ru",\s*""\]/.test(SWIFT_W),
      '缺 denseTokenLangs 多字节 BPE 尾部静音预算');
    ok(/maxWhisperSeconds:\s*Double\s*=\s*29\.5/.test(SWIFT_W),
      '缺 29.5s 尾部静音封顶');
  });

  test('BEL-452 Parakeet TDT 0.6B v3 使用 nemo_transducer 且限 high_spec / desktop_pro（已上架中继 hostedReady: true）', () => {
    eq(MODELS.MT_DEVICE_PARAKEET.hostedReady, true, '已上架双域中继后 hostedReady 必须为 true');
    eq(MODELS.MT_DEVICE_PARAKEET.files[0].size, 479321171);
    eq(MODELS.MT_DEVICE_PARAKEET.files[0].sha256, 'c63b963fdc958ff7bc55ca3e272850818f8e21fed6b7c0982ddbe71f978e7fe5');
    ok(/modelType:\s*"nemo_transducer"/.test(SWIFT_BIG), 'MTE1Parakeet 未指定 modelType = nemo_transducer');
    ok(/tier == \.highSpec \|\| tier == \.desktopPro/.test(SWIFT_ROUTER), 'Parakeet 未限制在 high_spec / desktop_pro');
  });

  test('BEL-453 Qwen3-ASR 0.6B 仅 desktop_pro 全 12 语，禁用 Whisper 2x 尾静音并封顶 10s（已上架中继 hostedReady: true）', () => {
    eq(MODELS.MT_DEVICE_QWEN3_ASR.hostedReady, true, '已上架双域中继后 hostedReady 必须为 true');
    eq(MODELS.MT_DEVICE_QWEN3_ASR.files[0].size, 844893948);
    eq(MODELS.MT_DEVICE_QWEN3_ASR.files[0].sha256, 'a87cfa968fc8824cace4e745b660014692fa7d28b58fb61cb7c7fc0491c9bc09');
    ok(/sherpaOnnxOfflineQwen3ASRModelConfig\(/.test(SWIFT_BIG), 'MTE1Qwen3Asr 未使用 sherpaOnnxOfflineQwen3ASRModelConfig');
    ok(/guard MTHardwareCaps\.current\(\)\.tier == \.desktopPro/.test(SWIFT_BIG), 'MTE1Qwen3Asr 缺少 desktop_pro 硬门');
    ok(/samples\.count > 160_000/.test(SWIFT_BIG), 'MTE1Qwen3Asr 缺少 10s 样本上限（160,000）');
    ok(!/flagshipWhisperTurbo/.test(SWIFT_ROUTER + SWIFT_BIG), '已实测否决的 Whisper-large-v3-turbo 不得留在代码路径中');
  });

  test('NativeSpeech 自动附齐 4 套自托管清单，speech-bridge 透传至 MTSelfHostedTranscriber', () => {
    ok(/parakeetModels/.test(NATIVE_JS) && /qwen3Models/.test(NATIVE_JS), 'native-speech.js 未透传大包清单');
    ok(/parakeetModels/.test(SWIFT_SB) && /qwen3Models/.test(SWIFT_SB), 'speech-bridge.swift 未透传大包清单');
    ok(/MTE1Parakeet\.shared\.decode/.test(SWIFT_SV) && /MTE1Qwen3Asr\.shared\.decode/.test(SWIFT_SV),
      'MTSelfHostedTranscriber 未接通 Parakeet 与 Qwen3-ASR 解码分支');
  });

  test('MT_DEVICE_WHISPER 锚定真实 BEL-468 12 语 WiSE-FT v3.1 交付包（195,172,778 B / sha256），且空 sha256 仍被 parse 拒绝', () => {
    const f = MODELS.MT_DEVICE_WHISPER.files[0];
    eq(f.path, 'sherpa-onnx-whisper-small-12lang-bel468-v3.1.zip');
    eq(f.size, 195172778);
    eq(f.sha256, '0233c9ce97cb45fc4866eb5a6e5941fdc5848656d9af71941ff120650f0c2569');
    ok(/!s\.isEmpty/.test(SWIFT_W), 'MTE1Whisper.parse 未拒绝空 sha256');
  });

  test('domain-design.md §2.4 已写明 Rule 9 与 Rule 12（含实测裁定 Parakeet + Qwen3-ASR）', () => {
    ok(/9\. \*\*Asymmetric Two-Pack On-Device ASR/.test(DOMAIN), 'domain-design.md 缺 §2.4 Rule 9');
    ok(/12\. \*\*Full Apple `SpeechAnalyzer` Removal/.test(DOMAIN), 'domain-design.md 缺 §2.4 Rule 12');
    ok(/Single-Offline-ASR-in-RAM Invariant/.test(DOMAIN), 'domain-design.md 缺单模型驻留不变量');
    ok(/Parakeet TDT 0\.6B v3/.test(DOMAIN) && /Qwen3-ASR 0\.6B/.test(DOMAIN), 'domain-design.md 缺 BEL-452/453 实测结论');
  });
});
