// test/no-gpl-deps.test.js — Mechanical zero-GPL / zero-espeak audit gate tests (BEL-525).
//
// Proves red-before-green on:
//   1. Synthetic binary fixtures (real compiled Mach-O `.o` via `cc -c` when available + raw strings
//      fallback): `espeak_Initialize` fails `--strict-binary`, clean binary passes with 0 symbols,
//      and `SherpaOnnxCreateOfflineSpeakerDiarization` does NOT trigger a false positive.
//   2. Source & model-manifest fixtures: default TTS `espeak-ng-data` fails, `pack-device-models.js`
//      bundling `espeak-ng-data` fails, direct `espeak_Initialize` in Swift fails, clean tree passes.
//   3. License disclosure fixtures: unapproved GPL/AGPL/espeak-ng entry in `THIRD-PARTY.md` / `NOTICE`
//      fails; project's own root GPL-3.0-or-later header and withdrawn `~~...~~` rows pass.
//   4. Live repository enforcement: current repo passes default gate (`app/device-models.config.js`
//      default 12-lang TTS + Kokoro K4b + `scripts/pack-device-models.js` + `THIRD-PARTY.md` / `NOTICE`
//      have 0 errors) and accurately tracks the 6 optional legacy EU Piper packs under `--strict-source`.
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { describe, test, ok, eq } = require('./harness');
const GATE = require('../scripts/verify-no-gpl-deps.js');

const ROOT = path.join(__dirname, '..');

function makeTmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function rmDir(dir) {
  fs.rmSync(dir, { recursive: true, force: true });
}

function writeFile(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content);
}

function hasCompiler() {
  try {
    execFileSync('cc', ['--version'], { stdio: 'ignore' });
    return true;
  } catch (_) {
    return false;
  }
}

describe('BEL-525 · verify-no-gpl-deps 符号/字符串匹配精度（零误报、零漏报）', () => {
  test('精准识别 espeak / espeak_ng / piper-phonemize 符号，且不误报 SherpaOnnx SpeakerEmbedding / OfflineSpeaker', () => {
    const dirtySymbols = [
      '_espeak_Initialize',
      'espeak_Initialize',
      '_espeak_ng_InitializePath',
      '_espeak_ng_Synthesize',
      '_sync_espeak_Synth',
      '__ZN11sherpa_onnx10InitEspeakERKNSt3__112basic_stringIcNS0_11char_traitsIcEENS0_9allocatorIcEEEE',
      '__ZN11sherpa_onnx19CallPhonemizeEspeakE',
      '__ZNK11sherpa_onnx22KokoroMultiLangLexicon4Impl31ConvertTextToTokenIDsWithEspeakE',
      '__ZN5piper19eSpeakPhonemeConfigD1Ev',
      '__ZN5piper16phonemize_eSpeakE',
    ];
    for (const sym of dirtySymbols) {
      ok(GATE.isEspeakSymbol(sym), `应命中真实 espeak 符号: ${sym}`);
    }
    ok(GATE.isEspeakNgSymbol('_espeak_ng_InitializePath'));
    ok(!GATE.isEspeakNgSymbol('_espeak_Initialize'));

    const cleanSymbols = [
      '_SherpaOnnxCreateOfflineSpeakerDiarization',
      '_SherpaOnnxCreateSpeakerEmbeddingExtractor',
      '_SherpaOnnxCreateSpeakerEmbeddingManager',
      '_SherpaOnnxCreateVoiceActivityDetector',
      '_SherpaOnnxCreateOfflineRecognizer',
      '_pokka_synth_stream_ja',
      '_makeSpeakQueue',
    ];
    for (const sym of cleanSymbols) {
      ok(!GATE.isEspeakSymbol(sym), `不得把非 espeak 符号误报为 espeak: ${sym}`);
    }
  });
});

describe('BEL-525 · 二进制扫描器红绿对照（synthetic espeak_Initialize vs clean fixture）', () => {
  test('★ 红绿实证：含 espeak_Initialize 的二进制在 --strict-binary 下必败，纯净二进制（含 OfflineSpeaker 对照）必过', () => {
    const tmp = makeTmpDir('bel525-bin-');
    try {
      const dirtyBin = path.join(tmp, 'dirty_espeak.o');
      const cleanBin = path.join(tmp, 'clean_ort.o');

      if (hasCompiler()) {
        const dirtyC = path.join(tmp, 'dirty.c');
        const cleanC = path.join(tmp, 'clean.c');
        writeFile(dirtyC, [
          'const char *espeak_data_path = "/usr/share/espeak-ng-data";',
          'int espeak_Initialize(int output, int buflength, const char *path, int options) { return 22050; }',
          'int espeak_ng_InitializePath(const char *path) { return 0; }',
        ].join('\n'));
        writeFile(cleanC, [
          'const char *model_tag = "pokka-mini-web-apache2";',
          'int SherpaOnnxCreateOfflineSpeakerDiarization(void) { return 1; }',
          'int pokka_synth_stream(void) { return 24000; }',
        ].join('\n'));
        execFileSync('cc', ['-c', dirtyC, '-o', dirtyBin], { stdio: 'pipe' });
        execFileSync('cc', ['-c', cleanC, '-o', cleanBin], { stdio: 'pipe' });
      } else {
        // Non-toolchain fallback: raw binary payloads checked via `strings`.
        writeFile(dirtyBin, Buffer.from('\0espeak_Initialize\0/usr/share/espeak-ng-data\0'));
        writeFile(cleanBin, Buffer.from('\0SherpaOnnxCreateOfflineSpeakerDiarization\0pokka_synth_stream\0'));
      }

      // RED: dirty binary with espeak_Initialize MUST fail --strict-binary
      const redReport = GATE.runAudit({ binaryOnly: true, binaries: [dirtyBin], strictBinary: true });
      eq(redReport.ok, false, '含 espeak_Initialize 的二进制在 --strict-binary 下必须失败');
      eq(redReport.binary.dirtyCount, 1);
      eq(redReport.binary.binaries[0].status, 'DIRTY');
      if (hasCompiler()) {
        ok(redReport.binary.binaries[0].espeakSymbolCount >= 2, 'nm -gU 必须检出 espeak_Initialize + espeak_ng_InitializePath');
        ok(redReport.binary.binaries[0].espeakNgSymbolCount >= 1, 'nm -gU 必须单独计出 espeak_ng 符号');
      }
      ok(redReport.binary.binaries[0].espeakStringCount >= 1, 'strings 必须检出 espeak-ng-data / espeak_Initialize');

      // GREEN: clean binary (even containing OfflineSpeakerDiarization) MUST pass --strict-binary with 0 hits
      const greenReport = GATE.runAudit({ binaryOnly: true, binaries: [cleanBin], strictBinary: true });
      eq(greenReport.ok, true, '无 espeak 符号的纯净二进制必须通过 --strict-binary');
      eq(greenReport.binary.dirtyCount, 0);
      eq(greenReport.binary.totalEspeakSymbols, 0);
      eq(greenReport.binary.totalEspeakStrings, 0);
      eq(greenReport.binary.binaries[0].status, 'CLEAN');

      // CLI exit code verification (red -> 1, green -> 0)
      let redExit = 0;
      try {
        execFileSync(process.execPath, [
          path.join(ROOT, 'scripts', 'verify-no-gpl-deps.js'),
          '--binary-only', '--binary', dirtyBin, '--strict-binary', '--json',
        ], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
      } catch (err) {
        redExit = err.status;
      }
      eq(redExit, 1, 'CLI 对含 espeak_Initialize 二进制必须以退出码 1 拦截');

      const greenOut = execFileSync(process.execPath, [
        path.join(ROOT, 'scripts', 'verify-no-gpl-deps.js'),
        '--binary-only', '--binary', cleanBin, '--strict-binary', '--json',
      ], { encoding: 'utf8' });
      const greenJson = JSON.parse(greenOut);
      eq(greenJson.ok, true, 'CLI 对纯净二进制必须退出码 0 且 ok=true');
    } finally {
      rmDir(tmp);
    }
  });
});

describe('BEL-525 · 源码/清单/许可文档扫描红绿对照', () => {
  test('默认模型清单混入 espeak-ng-data、打包脚本打包 espeak-ng-data、Swift 调用 espeak 或 THIRD-PARTY/NOTICE 混入 GPL 均必红', () => {
    const tmp = makeTmpDir('bel525-src-');
    try {
      // Dirty fixture
      writeFile(path.join(tmp, 'app/device-models.config.js'), `
        var MT_DEVICE_TTS_MODELS = [{
          lang: 'en', dir: 'bad-piper', type: 'vits',
          model: 'm.onnx', tokens: 'tokens.txt', dataDir: 'espeak-ng-data',
          files: [{ path: 'bad.zip', size: 100, sha256: '${'a'.repeat(64)}', url: { global: 'https://api.belliedmonkey.cc/models/bad.zip', china: 'https://api.belliedmonkey.com/models/bad.zip' } }]
        }];
        module.exports = { MT_DEVICE_TTS_MODELS };
      `);
      writeFile(path.join(tmp, 'scripts/pack-device-models.js'), `
        const want = ['model.onnx', 'tokens.txt', 'espeak-ng-data'];
      `);
      writeFile(path.join(tmp, 'app/native/ort-tts.swift'), `
        func badCall() { _ = espeak_Initialize(0, 0, nil, 0) }
      `);
      writeFile(path.join(tmp, 'THIRD-PARTY.md'), `
        # THIRD-PARTY
        | **espeak-ng** | phonemizer | **GPL-3.0** | espeak-ng/espeak-ng |
      `);
      writeFile(path.join(tmp, 'NOTICE'), `
        # NOTICE
        | SomeGplLib | AGPL-3.0 | bad |
      `);

      const red = GATE.runAudit({ root: tmp });
      eq(red.ok, false, '含违规 espeak/GPL 项的临时仓库必须被门禁拦截');
      ok(red.source.findings.some((f) => f.rule === 'device-models-espeak' && f.severity === 'error'));
      ok(red.source.findings.some((f) => f.rule === 'pack-script-espeak' && f.severity === 'error'));
      ok(red.source.findings.some((f) => f.rule === 'swift-espeak-ref' && f.severity === 'error'));
      ok(red.license.findings.some((f) => f.file === 'THIRD-PARTY.md' && f.severity === 'error'));
      ok(red.license.findings.some((f) => f.file === 'NOTICE' && f.severity === 'error'));

      // Clean fixture
      writeFile(path.join(tmp, 'app/device-models.config.js'), `
        var MT_DEVICE_TTS_MODELS = [{
          lang: 'en', dir: 'pokka-mini-web', type: 'pokka',
          model: 'model.safetensors', tokens: 'tokenizer-v5.json', dataDir: 'voices',
          files: [{ path: 'pokka.zip', size: 100, sha256: '${'b'.repeat(64)}', url: { global: 'https://api.belliedmonkey.cc/models/pokka.zip', china: 'https://api.belliedmonkey.com/models/pokka.zip' } }]
        }];
        module.exports = { MT_DEVICE_TTS_MODELS };
      `);
      writeFile(path.join(tmp, 'scripts/pack-device-models.js'), `
        const FORBIDDEN_GPL_ENTRY_RE = /^espeak[-_]ng/i;
        const want = ['model.onnx', 'tokens.txt'];
      `);
      writeFile(path.join(tmp, 'app/native/ort-tts.swift'), `
        // Comments mentioning espeak-ng-data removal are ignored.
        func cleanCall() { let ok = true; _ = ok }
      `);
      writeFile(path.join(tmp, 'THIRD-PARTY.md'), `
        # THIRD-PARTY
        本文件登记随产品分发的第三方组件。产品本体的许可见根 LICENSE：本分支为 GPL-3.0-or-later。
        | **Pokka Mini** | TTS | **Apache-2.0** | upstream |
        | ~~**VITS MMS-tha**~~ | ~~泰语~~ | ~~**CC-BY-NC-4.0**~~ | 已撤下 |
      `);
      writeFile(path.join(tmp, 'NOTICE'), `
        # NOTICE
        The project license at this branch is GPL-3.0-or-later.
        | ONNX Runtime | MIT | runtime |
        ## No third-party GPL-only source
        A scan for GNU GPL license text outside the project's own \`LICENSE\` found no third-party GPL-only source in this tree.
      `);

      const green = GATE.runAudit({ root: tmp, strictSource: true });
      eq(green.ok, true, '完全零 espeak / 零第三方 GPL 的临时仓库在 --strict-source 下必须全绿');
      eq(green.source.errorCount, 0);
      eq(green.source.legacyCount, 0);
      eq(green.license.errorCount, 0);
    } finally {
      rmDir(tmp);
    }
  });
});

describe('BEL-525 · 当前仓库实跑门禁（--strict-source 强制零 espeak / 零 SherpaOnnxOfflineTts 回归 + 零 GPL 构建脚本）', () => {
  test('★ 强制 --strict-source 退出 0：源码、模型清单、Swift 原生层与许可文档全部零错误、零遗留债务', () => {
    const strictReport = GATE.runAudit({ root: ROOT, strictSource: true });
    eq(strictReport.ok, true, '当前仓库在 --strict-source 下必须全绿（零 espeak-ng-data、零 SherpaOnnxOfflineTts）');
    eq(strictReport.source.errorCount, 0, '核心及可选路径源码/清单/Swift/打包脚本不得有任何 espeak 或 SherpaOnnxOfflineTts 错误');
    eq(strictReport.source.legacyCount, 0, 'BEL-525 Phase 2 已清零全部遗留债务，不得残留 legacy 项');
    eq(strictReport.license.errorCount, 0, 'THIRD-PARTY.md / NOTICE 不得有未批准 GPL/AGPL 条目');

    // CLI --strict-source exit code 0 check
    const cliOut = execFileSync(process.execPath, [
      path.join(ROOT, 'scripts', 'verify-no-gpl-deps.js'),
      '--strict-source', '--json',
    ], { encoding: 'utf8' });
    const cliJson = JSON.parse(cliOut);
    eq(cliJson.ok, true, 'CLI --strict-source 必须退出码 0 且 ok=true');
    eq(cliJson.source.errorCount, 0);
    eq(cliJson.source.legacyCount, 0);
    eq(cliJson.license.errorCount, 0);

    // Confirm THIRD-PARTY.md & NOTICE explicitly document -DSHERPA_ONNX_ENABLE_TTS=OFF
    const tp = fs.readFileSync(path.join(ROOT, 'THIRD-PARTY.md'), 'utf8');
    const notice = fs.readFileSync(path.join(ROOT, 'NOTICE'), 'utf8');
    ok(/-DSHERPA_ONNX_ENABLE_TTS=OFF/.test(tp), 'THIRD-PARTY.md 必须明示 sherpa-onnx 零 GPL 构建需 -DSHERPA_ONNX_ENABLE_TTS=OFF');
    ok(/-DSHERPA_ONNX_ENABLE_TTS=OFF/.test(notice), 'NOTICE 必须明示 sherpa-onnx 零 GPL 构建需 -DSHERPA_ONNX_ENABLE_TTS=OFF');
  });

  test('★ 红绿防回归：重新引入 EU Piper (espeak-ng-data) 或 SherpaOnnxOfflineTtsWrapper 立即拦截', () => {
    const tmp = makeTmpDir('bel525-reg-');
    try {
      writeFile(path.join(tmp, 'app/device-models.config.js'), `
        var MT_DEVICE_TTS_EU_MODELS = [{
          lang: 'de', dir: 'piper-de-thorsten', type: 'vits', optional: true,
          model: 'model.int8.onnx', tokens: 'tokens.txt', dataDir: 'espeak-ng-data',
          files: [{ path: 'piper-de.zip', size: 100, sha256: '${'c'.repeat(64)}', url: { global: 'https://api.belliedmonkey.cc/models/p.zip', china: 'https://api.belliedmonkey.com/models/p.zip' } }]
        }];
        module.exports = { MT_DEVICE_TTS_EU_MODELS };
      `);
      writeFile(path.join(tmp, 'app/native/speech-bridge.swift'), `
        final class MTDeviceSpeech {
          private var loaded: [String: SherpaOnnxOfflineTtsWrapper] = [:]
        }
      `);
      const redDefault = GATE.runAudit({ root: tmp });
      const redStrict = GATE.runAudit({ root: tmp, strictSource: true });
      eq(redDefault.ok, false, '即使非 strict 模式，重新引入 EU Piper 或 SherpaOnnxOfflineTts 也必须直接失败');
      eq(redStrict.ok, false, '--strict-source 必须拦截重新引入的 EU Piper 与 SherpaOnnxOfflineTts');
      ok(redStrict.source.findings.some((f) => f.rule === 'device-models-espeak' && f.severity === 'error'));
      ok(redStrict.source.findings.some((f) => f.rule === 'swift-sherpa-offline-tts' && f.severity === 'error'));
    } finally {
      rmDir(tmp);
    }
  });

  test('★ 零 espeak 构建脚本 scripts/build-sherpa-no-espeak.sh 语法正确、钉死 TTS=OFF 并内置 --strict-binary 门禁', () => {
    const scriptPath = path.join(ROOT, 'scripts', 'build-sherpa-no-espeak.sh');
    ok(fs.existsSync(scriptPath), '缺少 scripts/build-sherpa-no-espeak.sh');
    const src = fs.readFileSync(scriptPath, 'utf8');
    ok(/-DSHERPA_ONNX_ENABLE_TTS=OFF/.test(src), '构建脚本必须强制 -DSHERPA_ONNX_ENABLE_TTS=OFF');
    ok(/-DSHERPA_ONNX_ENABLE_C_API=ON/.test(src), '构建脚本必须保留 -DSHERPA_ONNX_ENABLE_C_API=ON');
    ok(/-DSHERPA_ONNX_ENABLE_SPEAKER_DIARIZATION=ON/.test(src), '构建脚本必须保留 CAM++ 说话人嵌入开关');
    ok(/SHERPA_VERSION="\$\{SHERPA_VERSION:-1\.13\.8\}"/.test(src), '构建脚本必须钉住 sherpa-onnx v1.13.8');
    ok(/verify-no-gpl-deps\.js[\s\S]*--binary-only[\s\S]*--strict-binary/.test(src), '构建脚本退出前必须运行 --binary-only --strict-binary 零符号门禁');
    execFileSync('bash', ['-n', scriptPath], { stdio: 'pipe' });
  });
});
