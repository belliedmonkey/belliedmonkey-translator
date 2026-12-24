// test/bel471-v2-p2-tts.test.js — BEL-471 v2 Phase 2（Kokoro K4b 零堆 BML1 + 6 欧语 Piper 1.5 + Mac-only Qwen3-TTS 0.6B）门禁测试。
//
// 覆盖 6 组不变量：
//   1. 模型清单与中继锚点：Kokoro K4b (62.4 MB)、6 欧语 Piper 1.5 (de/fr/es/it/pt/ru)、Mac 旗舰 Qwen3-TTS 0.6B (1.84 GB)，
//      双域中继 + `?src=other` 备源 + 中国版零 `.cc`；默认 `mtDeviceTtsModelsFor` 严禁混入可选大包。
//   2. `ort-tts.swift` 零堆 mmap `MTBml1Lexicon`（BML1）+ `voices_7spk.bin` 7 声线兼容 + 旧 `.txt` 向下兼容。
//   3. Mac 旗舰隔离插件 `MTQwen3TtsPlugin.swift` + `mac-flagship-tts.swift` + `sync-app-assets.js`：
//      主 Mac App 保持 13.3 / iOS 保持 16.4 且零 MLX 链接；`MTQwen3TTS.bundle` 仅嵌 macOS App `Contents/PlugIns/`。
//   4. `LearnTTS.downloadDevicePack` 按包定向下载 + 已装可选包直读不触发误下载 + `pack` / `voice` 透传。
//   5. 设置页 UI（Mac 旗舰下载/9 音色/启用/删除 + 6 欧语折叠区 + Phase 1 Stage B 4 项打磨闭环）。
//   6. 13 语新增键完整覆盖 + 中国版合规门禁 0 命中。
'use strict';

const fs = require('fs');
const path = require('path');
const { loadModule, describe, test, ok, eq, deepEq } = require('./harness');
const chinaGate = require('../build/china-gate.js');
const CFG = require('../app/device-models.config.js');
const SYNC = require('../scripts/sync-app-assets.js');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const stripComments = (src) => src.split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');

const P2_LOCALE_KEYS = [
  'tts_flagship_voice_label',
  'tts_eu_packs_summary',
  'tts_eu_packs_installed_count',
  'tts_pack_piper_desc',
  'tts_flagship_bundle_missing',
  'tts_pack_deleting',
  'tts_pack_active_by_lang',
  'tts_pack_size_dl',
  'tts_pack_size_disk',
  'tts_pack_preview_btn',
];

describe('BEL-471 v2 Phase 2 / BEL-518 — 模型清单、双域中继与防误下大包门禁', () => {
  test('★ Kokoro K4b 精简回退包（65,464,127 B · voices_7spk.bin · lexicon_zh_en.bin）双域 url/urlAlt 完备且 china 无 .cc', () => {
    const zhG = CFG.mtDeviceTtsKokoroModelsFor('global').find((m) => m.lang === 'zh');
    const enC = CFG.mtDeviceTtsKokoroModelsFor('china').find((m) => m.lang === 'en');
    ok(zhG && enC);
    eq(zhG.optional, true);
    eq(zhG.files[0].path, 'kokoro-zh-en-k4b-bel471-v1.zip');
    eq(zhG.files[0].size, 65464127);
    eq(zhG.files[0].sha256, 'cb4db3d11b5a494667919c83eee493cf0ff2ee987f69e93851ed0109d475b9c3');
    eq(zhG.voices, 'voices_7spk.bin');
    eq(zhG.lexicon, 'lexicon_zh_en.bin');
    eq(zhG.dataDir, '');
    eq(zhG.dictDir, '');
    ok(zhG.files[0].url.startsWith('https://api.belliedmonkey.cc/models/'));
    ok(zhG.files[0].urlAlt.endsWith('?src=other'));
    ok(enC.files[0].url.startsWith('https://api.belliedmonkey.com/models/'));
    ok(!enC.files[0].url.includes('belliedmonkey.cc'));
    ok(!enC.files[0].urlAlt.includes('belliedmonkey.cc'));
  });

  test('★ 默认核心 12 语（th Paradee + 11 语 Pokka）不含可选大包；Kokoro 回退 + 6 欧语 Piper + Mac 旗舰 Qwen3 均为 optional:true', () => {
    const core = CFG.mtDeviceTtsModelsFor('global');
    eq(core.length, 12, '默认清单含 th Paradee-Thai + 11 语 Pokka Mini');
    ok(core.every((m) => !m.optional));

    const euG = CFG.mtDeviceTtsEuModelsFor('global');
    const euC = CFG.mtDeviceTtsEuModelsFor('china');
    deepEq(euG.map((m) => m.lang), ['de', 'fr', 'es', 'it', 'pt', 'ru']);
    for (const m of euG) {
      eq(m.type, 'vits');
      eq(m.optional, true);
      eq(m.dataDir, 'espeak-ng-data');
      ok(/^[0-9a-f]{64}$/.test(m.files[0].sha256));
      ok(m.files[0].size > 20_000_000 && m.files[0].size < 30_000_000);
      ok(m.files[0].url.startsWith('https://api.belliedmonkey.cc/models/'));
      ok(m.files[0].urlAlt.endsWith('?src=other'));
    }
    for (const m of euC) {
      ok(m.files[0].url.startsWith('https://api.belliedmonkey.com/models/'));
      ok(!m.files[0].url.includes('belliedmonkey.cc'));
    }

    const qwG = CFG.mtMacFlagshipTtsFor('global');
    const qwC = CFG.mtMacFlagshipTtsFor('china');
    eq(qwG.dir, 'qwen3-tts-06b');
    eq(qwG.type, 'qwen3_mlx');
    eq(qwG.lang, 'qwen3');
    eq(qwG.optional, true);
    eq(qwG.macOnly, true);
    eq(qwG.langs.length, 10);
    eq(qwG.voices.length, 9);
    eq(qwG.files[0].size, 1970840115);
    eq(qwG.files[0].sha256, '37e3ef087e277d9fbd4e219ca12a6292adce70a31385f5a334c5db11aca4374f');
    ok(qwC.files[0].url.startsWith('https://api.belliedmonkey.com/models/'));
    ok(!qwC.files[0].url.includes('belliedmonkey.cc'));

    const all = CFG.mtDeviceTtsAllModelsFor('global');
    eq(all.length, 21, '全量清单 = 12 核心（Paradee + 11 Pokka）+ 2 Kokoro 回退 + 6 欧语 + 1 Mac 旗舰');
  });
});

describe('BEL-471 v2 Phase 2 — BML1 零堆词典、Mac 旗舰隔离插件与 pbxproj 隔离门禁', () => {
  const ORT = stripComments(read('app/native/ort-tts.swift'));
  const BRIDGE = stripComments(read('app/native/speech-bridge.swift'));
  const MAC_BRIDGE = stripComments(read('app/native/mac-flagship-tts.swift'));
  const PLUGIN = stripComments(read('app/native/qwen3-tts-plugin/MTQwen3TtsPlugin.swift'));

  test('★ ort-tts.swift 支持零堆 mmap BML1 词典 + 7 声线 voices_7spk.bin + 旧包兼容', () => {
    ok(/final class MTBml1Lexicon/.test(ORT), '缺少零堆 mmap MTBml1Lexicon');
    ok(/options:\s*\.mappedIfSafe/.test(ORT), 'BML1 必须走 .mappedIfSafe 零堆映射');
    ok(/0x42 && d\[1\] == 0x4D && d\[2\] == 0x4C && d\[3\] == 0x31/.test(ORT), '缺少 BML1 魔数校验');
    ok(/numVoices >= 49 \? \[3, 45, 46, 48\] : \[3, 4, 5, 6\]/.test(ORT), '必须同时兼容 voices_7spk.bin 与旧 103 声线 voices.bin');
  });

  test('★ 主 App 零 MLX 编译依赖，Mac 旗舰严格隔离在 MTQwen3TTS.bundle（macOS 14+ arm64）', () => {
    ok(!/import MLX/.test(BRIDGE), 'speech-bridge.swift 严禁直接 import MLX');
    ok(!/import MLX/.test(MAC_BRIDGE), 'mac-flagship-tts.swift 严禁直接 import MLX');
    ok(/#if os\(macOS\) && arch\(arm64\)/.test(MAC_BRIDGE), 'mac-flagship-tts.swift 必须限定 macOS arm64');
    ok(/MTQwen3TTS\.bundle/.test(MAC_BRIDGE), '必须从 Contents/PlugIns/MTQwen3TTS.bundle 懒加载');
    ok(/idleTimeoutSec:\s*TimeInterval\s*=\s*300\.0/.test(MAC_BRIDGE), '必须具备 5 分钟空闲自动卸载归还统一内存');
    ok(/MTMacFlagshipTts\.shared\.evict\(dirPath:\s*targetDir\.path\)/.test(BRIDGE), '删包时必须先驱逐 Qwen3 内存');
    ok(/MTMacFlagshipTts\.shared\.unload\(\)/.test(BRIDGE), '切回轻量离线包时必须释放 Qwen3 统一内存');
    ok(/import MLXAudioTTS/.test(PLUGIN), '插件必须调用 MLXAudioTTS');
    ok(/Qwen3TTSModel\.fromModelDirectory/.test(PLUGIN), '插件必须走纯本地 fromModelDirectory 零联网加载');
    ok(/Memory\.clearCache\(\)/.test(PLUGIN), '插件卸载/收尾必须调用 Memory.clearCache()');
    ok(SYNC.BLOCKS.some((b) => b.src === 'mac-flagship-tts.swift'), 'sync-app-assets.js BLOCKS 必须注入 mac-flagship-tts.swift');
  });

  test('★ patchMacQwen3BundleText 仅挂载到 macOS App target，iOS App 零依赖；deployment floor 保持 iOS 16.4 / macOS 13.3 + 插件 14.0', () => {
    const fakePbx = `
/* Begin PBXBuildFile section */
/* End PBXBuildFile section */
/* Begin PBXCopyFilesBuildPhase section */
/* End PBXCopyFilesBuildPhase section */
/* Begin PBXContainerItemProxy section */
/* End PBXContainerItemProxy section */
/* Begin PBXFileReference section */
/* End PBXFileReference section */
/* Begin PBXFrameworksBuildPhase section */
/* End PBXFrameworksBuildPhase section */
/* Begin PBXGroup section */
\t\tAAAA00000000000000000001 = {
\t\t\tisa = PBXGroup;
\t\t\tchildren = (
\t\t\t);
\t\t};
\t\tAAAA00000000000000000002 /* Products */ = {
\t\t\tisa = PBXGroup;
\t\t\tchildren = (
\t\t\t);
\t\t};
/* End PBXGroup section */
/* Begin PBXNativeTarget section */
\t\tBBBB00000000000000000001 /* App (iOS) */ = {
\t\t\tisa = PBXNativeTarget;
\t\t\tbuildPhases = (
\t\t\t);
\t\t\tdependencies = (
\t\t\t);
\t\t\tname = "App (iOS)";
\t\t\tproductType = "com.apple.product-type.application";
\t\t};
\t\tBBBB00000000000000000002 /* App (macOS) */ = {
\t\t\tisa = PBXNativeTarget;
\t\t\tbuildPhases = (
\t\t\t);
\t\t\tdependencies = (
\t\t\t);
\t\t\tname = "App (macOS)";
\t\t\tproductType = "com.apple.product-type.application";
\t\t};
/* End PBXNativeTarget section */
/* Begin PBXProject section */
\t\tCCCC00000000000000000001 /* Project object */ = {
\t\t\tisa = PBXProject;
\t\t\tmainGroup = AAAA00000000000000000001;
\t\t\tproductRefGroup = AAAA00000000000000000002;
\t\t\ttargets = (
\t\t\t\tBBBB00000000000000000001 /* App (iOS) */,
\t\t\t\tBBBB00000000000000000002 /* App (macOS) */,
\t\t\t);
\t\t};
/* End PBXProject section */
/* Begin PBXResourcesBuildPhase section */
/* End PBXResourcesBuildPhase section */
/* Begin PBXSourcesBuildPhase section */
/* End PBXSourcesBuildPhase section */
/* Begin PBXTargetDependency section */
/* End PBXTargetDependency section */
/* Begin XCBuildConfiguration section */
\t\tDDDD00000000000000000001 /* Debug */ = {
\t\t\tisa = XCBuildConfiguration;
\t\t\tbuildSettings = {
\t\t\t\tIPHONEOS_DEPLOYMENT_TARGET = 16.4;
\t\t\t\tMACOSX_DEPLOYMENT_TARGET = 13.3;
\t\t\t\tPRODUCT_BUNDLE_IDENTIFIER = com.belliedmonkeytranslator;
\t\t\t};
\t\t\tname = Debug;
\t\t};
/* End XCBuildConfiguration section */
/* Begin XCConfigurationList section */
/* End XCConfigurationList section */
\t};
\trootObject = CCCC00000000000000000001 /* Project object */;
}`;
    const r1 = SYNC.patchMacQwen3BundleText(fakePbx, '../../app/native/vendor/mlx-audio-swift');
    ok(!r1.note.startsWith('✗'), r1.note);
    ok(r1.src.includes('MT_MAC_QWEN3_TTS_BUNDLE'));
    ok(r1.src.includes('MACOSX_DEPLOYMENT_TARGET = 14.0;'));
    ok(r1.src.includes('SWIFT_OPTIMIZATION_LEVEL = "-O";'));
    ok(r1.src.includes('Embed Qwen3TTS PlugIn'));

    // iOS App target 块内绝不得出现 MTQwen3TTS 依赖或 Embed 阶段
    const iosSlice = r1.src.slice(r1.src.indexOf('/* App (iOS) */'), r1.src.indexOf('/* App (macOS) */'));
    ok(!iosSlice.includes('MT47D06CA57E'), 'iOS App target 严禁依赖或嵌入 MTQwen3TTS.bundle');
    const macSlice = r1.src.slice(r1.src.indexOf('/* App (macOS) */'), r1.src.indexOf('/* End PBXNativeTarget section */'));
    ok(macSlice.includes('Embed Qwen3TTS PlugIn'), 'macOS App target 必须嵌入 MTQwen3TTS.bundle');

    // 幂等
    const r2 = SYNC.patchMacQwen3BundleText(r1.src, '../../app/native/vendor/mlx-audio-swift');
    eq(r2.src, r1.src, 'patchMacQwen3BundleText 必须幂等');

    // deployment targets 钉死时，保留 MTQwen3TTS 的 14.0，其余仍钉 13.3 / 16.4
    const dt = SYNC.patchDeploymentTargets(r1.src);
    ok(dt.src.includes('MACOSX_DEPLOYMENT_TARGET = 14.0;'), 'patchDeploymentTargets 不得把 MTQwen3TTS 的 14.0 压回 13.3');
    ok(dt.src.includes('MACOSX_DEPLOYMENT_TARGET = 13.3;'), '主 macOS App 必须维持 13.3');
    ok(dt.src.includes('IPHONEOS_DEPLOYMENT_TARGET = 16.4;'), '主 iOS App 必须维持 16.4');
  });
});

describe('BEL-471 v2 Phase 2 — LearnTTS 定向按包下载、Qwen3/欧语直读与透传', () => {
  test('★ downloadDevicePack 仅下载指定单包；已装 Qwen3 时直读不触发 Kokoro 下载且透传 pack + voice', async () => {
    const calls = { assets: [], speak: [], probe: [] };
    const native = {
      available: () => true,
      ttsProbe: (m) => { calls.probe.push(m); return Promise.resolve({ ok: true, langs: ['zh', 'en', 'ja', 'de'] }); },
      ttsLangs: () => ['zh', 'en', 'ja', 'de'],
      ensureAssets: (kind, spec) => { calls.assets.push(spec); return Promise.resolve({ ok: true }); },
      speak: (x) => { calls.speak.push(x); return { started: Promise.resolve(true), done: Promise.resolve() }; },
      stop() {}, systemVoice: () => Promise.resolve(false),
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
    const dlRes = await TTS.downloadDevicePack('piper-de-thorsten');
    eq(dlRes.ok, true);
    eq(calls.assets.length, 1);
    eq(calls.assets[0].length, 1);
    eq(calls.assets[0][0].dir, 'piper-de-thorsten');

    TTS.configure({ engineId: 'device', rate: 1.1, preferredPack: 'qwen3-tts-06b', flagshipVoice: 'Ryan' });
    const sp = await TTS.speak('Guten Morgen', 'de');
    eq(sp.ok, true);
    eq(calls.assets.length, 1, '已装覆盖该语言的包时不得再触发下载');
    eq(calls.speak[0].pack, 'qwen3-tts-06b');
    eq(calls.speak[0].voice, 'Ryan');
    eq(calls.speak[0].lang, 'de');
  });
});

describe('BEL-471 v2 Phase 2 — 设置页激活、Stage B 4 项打磨与 13 语合规门禁', () => {
  const VIEW = read('src/app/settings-view.jsx');
  const CSS = read('app/style.css');

  test('★ Mac 旗舰激活下载/9 音色/启用/删除 + 6 欧语折叠区 + 语速脚注归位 + 删除按钮视觉区分', () => {
    ok(/id="tts-flagship-voice"/.test(VIEW), '缺少 Mac 旗舰 9 音色选择器 #tts-flagship-voice');
    ok(/id="tts-pack-dl-qwen3-tts-06b"/.test(VIEW), '缺少 Mac 旗舰下载按钮');
    ok(/id="tts-pack-use-qwen3-tts-06b"/.test(VIEW), '缺少 Mac 旗舰启用按钮');
    ok(/id="tts-pack-rm-qwen3-tts-06b"/.test(VIEW), '缺少 Mac 旗舰删除按钮');
    ok(/id="tts-eu-packs-block"/.test(VIEW), '缺少 6 欧语 Piper 折叠区 #tts-eu-packs-block');
    // Phase 1 Stage B annoyance: speech-hint 必须在 #g-speech-read 后面、#tts-upgrade-group 前面
    const readIdx = VIEW.indexOf('id="g-speech-read"');
    const hintIdx = VIEW.indexOf('id="speech-hint"');
    const reviewIdx = VIEW.indexOf('id="g-speech-review"');
    ok(readIdx > 0 && hintIdx > readIdx && hintIdx < reviewIdx, '语速脚注 #speech-hint 必须位于「朗读」卡下方、「复习」卡上方');
    // Phase 1 & Phase 2 Stage B polish: 删除按钮样式独立于主按钮 + 删除不闪 0% + 警示红弹窗 + 窄屏零压字 + 卡内试听 + Qwen3 预缓冲/响度归一
    ok(/#app-settings button\.tts-pack-rm-btn[\s\S]*color:\s*var\(--danger/.test(CSS), '删除释放空间按钮必须与主操作按钮有明确视觉区分');
    ok(/\.tts-ios-guide \.note[\s\S]*text-wrap:\s*pretty/.test(CSS), 'iOS 2 步指南应防止行尾孤字断行');
    ok(/ttsCardBusyKind/.test(VIEW) && /tts_pack_deleting/.test(VIEW), '删除态必须与下载态分离，避免删除时误闪 0%');
    ok(/\{\s*danger:\s*true\s*\}/.test(VIEW), '删除确认弹窗必须使用 danger: true 警示红确认按钮');
    ok(/tts-pack-preview-/.test(VIEW) && /previewNeuralTtsPack/.test(VIEW), '已装离线语音包卡片必须提供带状态反馈的卡内试听按钮');
    ok(!/#speech-hint\s*\{\s*margin-top:\s*-7px/.test(CSS), '窄屏 #speech-hint 不得再使用负 margin-top 导致压字');
    ok(/\.tts-flagship-voice-select[\s\S]*appearance:\s*none/.test(CSS), '旗舰音色下拉框必须匹配 Warm Organic 自定义外观');
    const PLUGIN = read('app/native/qwen3-tts-plugin/MTQwen3TtsPlugin.swift');
    ok(/prebufferSamples/.test(PLUGIN) && /computeUtteranceGain/.test(PLUGIN), 'Qwen3-TTS 插件必须包含首段预缓冲与恒定响度归一');
  });

  test('★ 13 语 locale 覆盖 5 个 Phase 2 新键、移除 Paradee 硬编码 7.5 MB 且通过中国版合规门禁', () => {
    const locDir = path.join(ROOT, 'extension', '_locales');
    const locales = fs.readdirSync(locDir).filter((d) => fs.statSync(path.join(locDir, d)).isDirectory()).sort();
    eq(locales.length, 13);
    const filesForChinaGate = [];
    for (const loc of locales) {
      const json = JSON.parse(fs.readFileSync(path.join(locDir, loc, 'messages.json'), 'utf8'));
      const checked = [];
      for (const k of P2_LOCALE_KEYS) {
        ok(json[k] && typeof json[k].message === 'string' && json[k].message.trim().length > 0, `${loc} 缺少 ${k}`);
        checked.push(`${k}: ${json[k].message}`);
      }
      ok(!/7\.5\s*MB/i.test(json.tts_pack_paradee_desc.message), `${loc} tts_pack_paradee_desc 不应再硬编码 7.5 MB`);
      checked.push(`tts_pack_paradee_desc: ${json.tts_pack_paradee_desc.message}`);
      checked.push(`tts_flagship_desc_ready: ${json.tts_flagship_desc_ready.message}`);
      filesForChinaGate.push({ name: `extension/_locales/${loc}/messages.json`, text: checked.join('\n') });
    }
    const hits = chinaGate.scan(filesForChinaGate);
    deepEq(hits, [], 'Phase 2 文案命中中国版合规门禁：' + hits.join('\n'));
  });

  test('★ 所有 App/Shared LearnTTS.configure 入口不得抹掉 preferredPack / flagshipVoice（实测防回归）', () => {
    const files = [
      'src/app/driving-model.js',
      'src/app/listen-model.js',
      'src/app/settings-model.js',
      'src/app/shell-model.js',
      'src/shared/review.js',
    ];
    for (const rel of files) {
      const src = read(rel);
      ok(/preferredPack/.test(src), `${rel} 必须转发 preferredPack`);
      ok(/flagshipVoice/.test(src), `${rel} 必须转发 flagshipVoice`);
    }
  });
});
