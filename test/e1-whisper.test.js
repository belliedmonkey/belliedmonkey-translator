// test/e1-whisper.test.js — BEL-413 Wave 1.2B Pack B Whisper 8-Lang 接线不变量（domain-design §2.4 Rule 9）
// 钉：8 语互补集 · Single-Offline-ASR-in-RAM 互斥逐出 · sherpa 1.13.8 会话级语种绑定 + max_tokens_per_second=24 ·
// 复用 MTE1VadLock + sharedEmitGate + land_drop · 默认关闭（sa）· 双域中继零品牌词。
'use strict';
const fs = require('fs');
const path = require('path');
const { describe, test, ok, eq, deepEq } = require('./harness');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const SWIFT_W = read('app/native/e1-whisper.swift');
const SWIFT_SV = read('app/native/e1-sensevoice.swift');
const SWIFT_SB = read('app/native/speech-bridge.swift');
const NATIVE_JS = read('app/native-speech.js');
const SYNC = read('scripts/sync-app-assets.js');
const DOMAIN = read('docs/domain-design.md');
const MODELS = require('../app/device-models.config.js');

describe('BEL-413 Pack B Whisper 8-Lang · 非对称双包互补与清单纪律', () => {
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

  test('MT_DEVICE_WHISPER 复用锁死 VAD 参数，且中继分流零第三方主机/零 OpenAI 品牌词', () => {
    eq(MODELS.MT_DEVICE_WHISPER.vadArm, 'sil0.5_thr0.3_max8');
    eq(MODELS.MT_DEVICE_WHISPER.vad.minSilenceDuration, 0.5);
    eq(MODELS.MT_DEVICE_WHISPER.vad.threshold, 0.3);
    eq(MODELS.MT_DEVICE_WHISPER.vad.maxSpeechDuration, 8);

    const g = MODELS.mtDeviceWhisperFor('global').files[0];
    const c = MODELS.mtDeviceWhisperFor('china').files[0];
    ok(g.url.startsWith('https://api.belliedmonkey.cc/models/'), 'global url 非 .cc 中继: ' + g.url);
    ok(g.urlAlt === g.url + '?src=other', 'global urlAlt 非 ?src=other');
    ok(c.url.startsWith('https://api.belliedmonkey.com/models/'), 'china url 非 .com 中继: ' + c.url);
    ok(c.urlAlt === c.url + '?src=other', 'china urlAlt 非 ?src=other');
    ok(!/api\.belliedmonkey\.cc/.test(c.url + c.urlAlt), 'china 泄漏 .cc');

    const combined = JSON.stringify(MODELS.MT_DEVICE_WHISPER) + SWIFT_W;
    ok(!/OpenAI|ChatGPT|Claude|supabase\.co|huggingface|modelscope/i.test(combined),
      'Pack B 配置或 Swift 含禁用品牌词或第三方主机名');
  });

  test('sync-app-assets 登记 mt-e1-whisper 块在 mt-e1-sensevoice 之后', () => {
    const iSv = SYNC.indexOf("name: 'mt-e1-sensevoice'");
    const iW = SYNC.indexOf("name: 'mt-e1-whisper'");
    ok(iSv >= 0 && iW > iSv, 'mt-e1-whisper 未紧跟 mt-e1-sensevoice 登记');
    ok(/e1-whisper\.swift/.test(SYNC), 'sync-app-assets 未指向 e1-whisper.swift');
  });
});

describe('BEL-413 Pack B · Single-Offline-ASR-in-RAM 互斥逐出不变量', () => {
  test('Pack A 加载前显式逐出 Pack B，Pack B 加载前显式逐出 Pack A', () => {
    ok(/func unload\(\)/.test(SWIFT_SV), 'MTE1SenseVoice 缺 unload()');
    ok(/func unload\(\)/.test(SWIFT_W), 'MTE1Whisper 缺 unload()');
    ok(/MTE1Whisper\.shared\.unload\(\)/.test(SWIFT_SV), 'SenseVoice ensureReady 未逐出 Whisper');
    ok(/MTE1SenseVoice\.shared\.unload\(\)/.test(SWIFT_W), 'Whisper ensureReady 未逐出 SenseVoice');
  });

  test('两宿主均监听 iOS didReceiveMemoryWarningNotification 释放内存', () => {
    ok(/didReceiveMemoryWarningNotification/.test(SWIFT_SV), 'SenseVoice 未监听内存告警');
    ok(/didReceiveMemoryWarningNotification/.test(SWIFT_W), 'Whisper 未监听内存告警');
  });
});

describe('BEL-413 Pack B · sherpa-onnx 1.13.8 语言绑定、token 预算与 B1 复用', () => {
  test('单 Pack B 语言锁定 language，双 Pack B 语言用 "" 自动判别，每流设 max_tokens_per_second=24', () => {
    ok(/static let maxTokensPerSecond = "24"/.test(SWIFT_W), '缺 maxTokensPerSecond = "24"');
    ok(/SherpaOnnxOfflineStreamSetOption\(stream,\s*"max_tokens_per_second",\s*MTE1WhisperConst\.maxTokensPerSecond\)/.test(SWIFT_W),
      'decode 未设 max_tokens_per_second=24');
    ok(/self\.pinnedLang = \(targetLangs\.count == 1\) \? targetLangs\[0\] : ""/.test(SWIFT_W),
      '单/双 Pack B 语言锁定规则缺失');
    ok(/language:\s*language,/.test(SWIFT_W) && /task:\s*"transcribe"/.test(SWIFT_W),
      'OfflineWhisperModelConfig 未绑定会话级 language');
  });

  test('默认关闭（sa）；复用 MTE1SvVad + sharedEmitGate + land_drop + stt-partial/stt-final', () => {
    ok(/static func resolveArm\(_ raw: String\?\) -> MTE1WhisperArm \{\s*if \(raw \?\? ""\)\.lowercased\(\) == MTE1WhisperArm\.e1_whisper_b1\.rawValue \{ return \.e1_whisper_b1 \}\s*return \.sa\s*\}/.test(SWIFT_W),
      'resolveArm 默认不是 sa');
    ok(/private let vad = MTE1SvVad\(\)/.test(SWIFT_W), '未复用锁死 MTE1SvVad');
    ok(/sharedEmitGate/.test(SWIFT_W) && /gate\.offer\(payload\)/.test(SWIFT_W), '未复用 BEL-337 sharedEmitGate');
    ok(/wasPassthrough && startIdx < Int\(passAt\)/.test(SWIFT_W), '缺 land_drop 保护');
    ok(/"stt-partial"/.test(SWIFT_W) && /"stt-final"/.test(SWIFT_W), '出口事件不是 stt-partial/stt-final');
    ok(/MTE1WhisperFactory\.makeIfEligible/.test(SWIFT_SB), 'speech-bridge sttStart 未接 MTE1WhisperFactory');
    ok(/whisperAsrE1Arm/.test(NATIVE_JS) && /whisperModels/.test(NATIVE_JS), 'native-speech.js 未透传 Pack B 键');
  });

  test('MT_DEVICE_WHISPER 锚定真实 v1 交付包（194,707,881 B / sha256），且空 sha256 仍被 parse 拒绝', () => {
    const f = MODELS.MT_DEVICE_WHISPER.files[0];
    eq(f.path, 'sherpa-onnx-whisper-small-8lang-bel413-v1.zip');
    eq(f.size, 194707881);
    eq(f.sha256, 'a7f82fce67e6d62266d5588edf1a674756c9d25e595552e4c28bf309f8096ad7');
    ok(/!s\.isEmpty/.test(SWIFT_W), 'MTE1Whisper.parse 未拒绝空 sha256');
  });

  test('domain-design.md §2.4 已写明 Rule 9 非对称双包（已评审通过）', () => {
    ok(/9\. \*\*Asymmetric Two-Pack On-Device ASR/.test(DOMAIN), 'domain-design.md 缺 §2.4 Rule 9');
    ok(/Single-Offline-ASR-in-RAM Invariant/.test(DOMAIN), 'domain-design.md 缺单模型驻留不变量');
    ok(/max_tokens_per_second = "24"/.test(DOMAIN), 'domain-design.md 缺 max_tokens_per_second=24 约束');
  });

  test('真机回归门：Pack B 武装时不把目标语送入 Apple SA（支持无系统语种包/双 Pack B 直挂 micSink），并对 th/ar/ru 追加尾部静音规避 sherpa 1.13.8 的 6 tok/s 截断', () => {
    ok(/denseTokenLangs:\s*Set<String>\s*=\s*\["th",\s*"ar",\s*"ru",\s*""\]/.test(SWIFT_W),
      '缺 denseTokenLangs 多字节 BPE 尾部静音预算');
    ok(/maxWhisperSeconds:\s*Double\s*=\s*29\.5/.test(SWIFT_W),
      '缺 29.5s 尾部静音封顶');
    ok(/let peerLocales = locales\.filter/.test(SWIFT_W) && /!targetLangs\.contains\(base\)/.test(SWIFT_W),
      'Pack B 武装时仍把 Pack B 语种送入 Apple SA，会导致缺系统资产（如 ar-SA）或触达 5 语上限时拖死 Whisper');
    ok(/private func attachDirectMicSink\(\)/.test(SWIFT_W) && /MTAudioBridge\.shared\.micSink =/.test(SWIFT_W),
      '缺双 Pack B / 对端 SA 失败时的直挂 micSink 兜底');
    ok(/typ == "stt-state" && \(p\["state"\] as\? String\) == "failed"/.test(SWIFT_W),
      '对端 SA 失败未降级直挂 micSink');
  });
});
