// test/bel505-pokka-tts.test.js — BEL-505 Phase 2 纯 Rust Pokka Mini 多语流式 TTS 门禁测试
//
// 钉住 docs/domain-design.md §2.4 规则 17（2026-12-23 已评审通过 · 用户批准）：
//   1. app/device-models.config.js 保留默认 MT_DEVICE_TTS_MODELS（Kokoro + Paradee-Thai）零破坏，
//      新增 11 核语 Pokka 清单 + 按需 ja.ucd + 保留 Paradee-Thai，且 china 严禁泄漏 .cc；
//   2. 永久禁止 CC BY-SA 4.0 可选词典包（stress-ru / stress-uk / wikipron-* / xlit-*）；
//   3. scripts/sync-app-assets.js 将 mt-pokka-tts 贴入 speech-bridge 之前；
//   4. speech-bridge.swift 接入 MTPokkaTtsManager 且坚守 SYS-4 单多语 TTS 互斥驱逐（Pokka ↔ Kokoro）；
//   5. app/native/pokka-tts.swift 零 Metal GPU、零声音克隆、泰语硬拒绝、120s 空闲驱逐 + malloc_zone_pressure_relief、
//      含上标/罗马数字/意俄阿葡离线前端 TN 与混排整句直喂不变量；
//   6. scripts/pokka-ffi/src/lib.rs 严格传 None 禁用声音克隆，build-pokka-xcframework.sh 仅启用 accelerate（零 Metal）。

const fs = require('fs');
const path = require('path');
const { describe, test, ok, eq, loadModule } = require('./harness');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

const SYNC = read('scripts/sync-app-assets.js');
const BRIDGE = read('app/native/speech-bridge.swift');
const POKKA_SWIFT = read('app/native/pokka-tts.swift');
const POKKA_RS = read('scripts/pokka-ffi/src/lib.rs');
const POKKA_SH = read('scripts/build-pokka-xcframework.sh');

describe('BEL-505 · Pokka Mini 清单、双域中继与许可红线（§2.4 规则 17）', () => {
  const M = loadModule('../app/device-models.config.js', { window: {} });

  test('覆满全 12 核语：11 语 pokka-mini-web + 泰语硬保留 Paradee-Thai', () => {
    eq(M.MT_POKKA_CORE_LANGS.length, 11);
    ok(!M.MT_POKKA_CORE_LANGS.includes('th'), '泰语严禁路由给 Pokka（必须保留 7.50 MiB Paradee-Thai）');
    const all = M.mtDeviceTtsPokkaModelsFor('global');
    eq(all.length, 12, '必须覆盖全部 12 门核心语种');
    const th = all.find((m) => m.lang === 'th');
    eq(th.type, 'paradee');
    const ja = all.find((m) => m.lang === 'ja');
    eq(ja.type, 'pokka');
    eq(ja.files.length, 2, '日语条目必须按需附带 8.1 MB BSD-3 ja.ucd');
    const jaDict = ja.files[1];
    eq(jaDict.path, 'ja.ucd', '日语词典必须为单文件 ja.ucd（非 zip，避免 commitStagingDir 清空主包目录）');
    ok(/pokka-ja-ucd-bsd3-bel505-v1\.ucd$/.test(jaDict.url), `日语词典远端名不符: ${jaDict.url}`);
    for (const f of ja.files) {
      ok(/^[0-9a-f]{64}$/.test(f.sha256) && !/^0+$/.test(f.sha256), `禁止全零占位 sha256: ${f.path}`);
    }
    const zh = all.find((m) => m.lang === 'zh');
    eq(zh.files.length, 1, '非日语条目不得强绑日语词典');
  });

  test('双域中继隔离：china 严格零 .cc 泄漏，global 走 .cc', () => {
    const cn = M.mtDeviceTtsPokkaModelsFor('china');
    const gl = M.mtDeviceTtsPokkaModelsFor('global');
    for (const m of cn) {
      for (const f of m.files) {
        ok(f.url.startsWith('https://api.belliedmonkey.com/models/'), `china 必须走 .com: ${f.url}`);
        ok(!/belliedmonkey\.cc/i.test(f.url + (f.urlAlt || '')), `china 泄漏 .cc: ${f.url}`);
      }
    }
    for (const m of gl) {
      for (const f of m.files) {
        ok(f.url.startsWith('https://api.belliedmonkey.cc/models/'), `global 必须走 .cc: ${f.url}`);
      }
    }
  });

  test('CC BY-SA 4.0 黑名单前缀完整声明，且默认 Pokka + Paradee-Thai 与 Kokoro 一键回退位共存', () => {
    for (const bad of ['stress-ru', 'stress-uk', 'wikipron-', 'xlit-']) {
      ok(M.MT_POKKA_FORBIDDEN_PACK_PREFIXES.includes(bad), `缺少 CC BY-SA 禁包前缀 ${bad}`);
    }
    ok(M.MT_DEVICE_TTS_MODELS.some((m) => m.lang === 'zh' && m.type === 'pokka'), '默认多语必须为 Pokka Mini（BEL-518）');
    ok(M.MT_DEVICE_TTS_MODELS.some((m) => m.lang === 'th' && m.type === 'paradee'), '默认 Paradee-Thai 必须硬保留');
    ok(M.MT_DEVICE_TTS_KOKORO_MODELS.some((m) => m.lang === 'zh' && m.type === 'kokoro' && m.optional), 'Kokoro 一键回退位必须保留');
  });
});

describe('BEL-505 · 原生接线、纯 CPU+AMX 零 Metal 与 SYS-4 互斥不变量', () => {
  test('sync-app-assets.js 将 mt-pokka-tts 贴入 speech-bridge 之前', () => {
    const pkIdx = SYNC.indexOf("src: 'pokka-tts.swift'");
    const spIdx = SYNC.indexOf("src: 'speech-bridge.swift'");
    ok(pkIdx > 0, 'BLOCKS 缺 pokka-tts.swift');
    ok(pkIdx < spIdx, 'pokka-tts.swift 必须在 speech-bridge.swift 之前贴入');
  });

  test('speech-bridge.swift 坚守 SYS-4 单多语 TTS 互斥（Pokka ↔ Kokoro/Sherpa）', () => {
    ok(/if m\.type == "pokka"/.test(BRIDGE), 'speech-bridge 缺 type=="pokka" 分支');
    ok(/MTPokkaTtsManager\.shared\.synthesize/.test(BRIDGE), 'speech-bridge 缺 MTPokkaTtsManager 调度');
    ok(/MTPokkaTtsManager\.shared\.unload\(\)/.test(BRIDGE), '切换非 Pokka 后端前必须卸载 PokkaHandle（SYS-4）');
  });

  test('pokka-tts.swift 满足规则 17 全部硬不变量且零中国合规禁词', () => {
    ok(/enum MTPokkaLicenseGuard/.test(POKKA_SWIFT), '缺 CC BY-SA 许可红线守卫');
    ok(/enum MTPokkaTextNormalizer/.test(POKKA_SWIFT), '缺离线多语前端 TN');
    ok(/expandSuperscripts/.test(POKKA_SWIFT), '缺上标展开（10⁻¹²）');
    ok(/expandRomanNumerals/.test(POKKA_SWIFT), '缺罗马数字展开（Basel III）');
    ok(/splitSafeParagraphs/.test(POKKA_SWIFT), '缺混排整句直喂与安全长段切分');
    ok(/japaneseReadingTokens/.test(POKKA_SWIFT), '缺日语上下文 <ja:...> 假名读音转换器');
    ok(/pokka_synth_stream_ja/.test(POKKA_SWIFT), '缺日语 encode_japanese 专用 FFI 调用');
    ok(/forbiddenLangs:\s*Set<String>\s*=\s*\["th"\]/.test(POKKA_SWIFT), '缺泰语硬禁止守卫');
    ok(/MTAsrIdleEvictor\(timeoutSec:\s*120\.0\)/.test(POKKA_SWIFT), '缺 120s 空闲驱逐器');
    ok(/didReceiveMemoryWarningNotification/.test(POKKA_SWIFT), '缺 iOS 内存告警驱逐');
    ok(/malloc_zone_pressure_relief/.test(POKKA_SWIFT), '缺显式页缓存释放（iPhone 14 Pro Stage 4 实测要求）');
    ok(!/import Metal\b|MTLDevice|MTLCreateSystemDefaultDevice/.test(POKKA_SWIFT), '严禁引入 Metal GPU 依赖');
    ok(!/ChatGPT|OpenAI|Claude|api\.openai|api\.anthropic/i.test(POKKA_SWIFT), '含中国合规禁词');
  });

  test('Rust C-FFI 与 XCFramework 构建脚本强制纯 CPU+Accelerate 零克隆，且本地 SPM 接线幂等安全', () => {
    ok(/resolve_voice\(voice_s,\s*None\)/.test(POKKA_RS), 'Rust FFI 必须传 None 禁止任意声音克隆');
    ok(/pub extern "C" fn pokka_synth_stream_ja/.test(POKKA_RS) && /encode_japanese/.test(POKKA_RS), 'Rust FFI 必须暴露 pokka_synth_stream_ja 走 encode_japanese');
    ok(/default-features = false, features = \["parallel"\]/.test(POKKA_SH) && !/wgpu-gpu|wgpu-web/.test(POKKA_SH), 'XCFramework 构建必须纯 CPU+parallel（Apple 自动启 Accelerate AMX，零 wgpu/Metal）');
    ok(/Package\.swift/.test(POKKA_SH) && /binaryTarget\(name: "PokkaCore"/.test(POKKA_SH), 'XCFramework 构建必须产出本地 SwiftPM Package.swift');
    ok(/aarch64-apple-ios/.test(POKKA_SH) && /aarch64-apple-darwin/.test(POKKA_SH), '必须覆盖 macOS + iOS 架构');

    const syncMod = require('../scripts/sync-app-assets.js');
    const mockPbx = [
      '\t\t\tname = "BelliedMonkey Translator (iOS)";',
      '\t\t\tpackageProductDependencies = (',
      '\t\t\t\tMT10D06CA57E0000000032 /* sherpa-onnx */,',
      '\t\t\t);',
      '\t\t\tname = "BelliedMonkey Translator Extension (iOS)";',
      '\t\t\tpackageProductDependencies = (',
      '\t\t\t);',
      '\t\t\tname = "BelliedMonkey Translator (macOS)";',
      '\t\t\tpackageProductDependencies = (',
      '\t\t\t\tMT10D06CA57E0000000032 /* sherpa-onnx */,',
      '\t\t\t);',
      '\t\t\tpackageReferences = (',
      '\t\t\t\tMT10D06CA57E0000000031 /* XCLocalSwiftPackageReference "../../app/native/vendor/sherpa-onnx" */,',
      '\t\t\t);',
      '/* Begin XCLocalSwiftPackageReference section */',
      '/* End XCLocalSwiftPackageReference section */',
      '/* Begin XCSwiftPackageProductDependency section */',
      '/* End XCSwiftPackageProductDependency section */',
    ].join('\n');
    const p1 = syncMod.patchPokkaSwiftPackageText(mockPbx, '../../app/native/vendor/pokka-core', { present: true });
    eq(p1.note, 'pokka-core patched (2 App targets)');
    ok((p1.src.match(/MT10D06CA57E0000000034 \/\* pokka-core \*\//g) || []).length === 3, '2 App targets + 1 dependency definition');
    ok(!/Extension \(iOS\)";\n\t\t\tpackageProductDependencies = \(\n\t\t\t\tMT10D06CA57E0000000034/.test(p1.src), '严禁把 PokkaCore 注入 Extension target');
    const p2 = syncMod.patchPokkaSwiftPackageText(p1.src, '../../app/native/vendor/pokka-core', { present: true });
    eq(p2.note, 'pokka-core already patched');
    eq(p2.src, p1.src);

    const fetchMod = require('../scripts/fetch-native-deps.js');
    eq(fetchMod.POKKA_ARTIFACT.pkg, 'pokka-core');
    eq(fetchMod.POKKA_ARTIFACT.name, 'PokkaCore.xcframework');
    ok(/^[0-9a-f]{64}$/.test(fetchMod.POKKA_ARTIFACT.sha256), 'POKKA_ARTIFACT sha256 必须为 64 位 hex');
    ok(/^https:\/\/deps\.belliedmonkey\.cc\/PokkaCore-v/.test(fetchMod.POKKA_ARTIFACT.url), 'POKKA_ARTIFACT url 必须指向专用 R2 deps.belliedmonkey.cc');
    ok(!/github\.com\/belliedmonkey\/belliedmonkey-translator/i.test(fetchMod.POKKA_ARTIFACT.url), 'POKKA_ARTIFACT 不得再依赖公开 GitHub Release');
    ok(/binaryTarget\(name: "PokkaCore"/.test(fetchMod.POKKA_PACKAGE_SWIFT), 'POKKA_PACKAGE_SWIFT 必须声明 binaryTarget');
  });
});
