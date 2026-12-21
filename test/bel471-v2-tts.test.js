// test/bel471-v2-tts.test.js — BEL-471 v2 端侧朗读分层架构（Apple 原生默认 + 分层升级 + 开源多端分治）门禁测试。
//
// 钉住 2026-12-21 用户裁定与 domain-design §2.4 规则 10 / interaction-spec 全部不变量：
//   1. `ort-tts.swift` 使用系统零体积 `NaturalLanguage.NLTokenizer(unit: .word)` 做中文词边界切分，
//      杜绝贪心跨词误读多音字（如「并重新」→「并(bìng)+重新(chóng xīn)」），且卸载包时驱逐 RAM 缓存。
//   2. `speech-bridge.swift` 严守 Apple Guideline 2.5.1（零 `App-Prefs:` 私有深链）：
//      macOS 官方 `x-apple.systempreferences:com.apple.Accessibility?SpokenContent`，iOS 返回 `ios_manual_only`；
//      切回前台自动刷新系统语音档位（`didBecomeActiveNotification` / `willEnterForegroundNotification`）；
//      `ttsCapabilities` 严守 Mac 旗舰 `Apple Silicon + ≥16 GB + macOS 14+` 门禁；`removePack` 严守单路径分量防穿越。
//   3. `app/native-speech.js` 协议往返：`systemTiers` / `ttsCapabilities` / `installedPacks` / `onTtsState` /
//      `openSystemVoices` / `removeTtsPack` + 部分 `tts-state` 保留已有系统档位。
//   4. App 新装默认 `ttsEngine = 'browser'`（不覆盖既有选择）且首启屏 2 默认 0 MB 强制 TTS 下载（`kokoroChecked` opt-in）。
//   5. 设置页 Variant A 分层升级卡（`#tts-upgrade-card`）：仅当前设备生效徽章、Mac/移动端严格分离、≥44px 命中区、
//      720px 断点与 pointer-fine hover 隔离、13 语全覆盖且通过中国版合规门禁。
'use strict';

const fs = require('fs');
const path = require('path');
const { loadModule, loadSrc, describe, test, ok, eq, deepEq } = require('./harness');
const chinaGate = require('../build/china-gate.js');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const stripComments = (src) => src.split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');

const BEL471_NEW_KEYS = [
  'tts_upgrade_title',
  'tts_device_local_badge',
  'tts_apple_layer_title',
  'tts_apple_default_badge',
  'tts_apple_active_badge',
  'tts_apple_layer_desc',
  'tts_use_apple_btn',
  'tts_tier_premium',
  'tts_tier_enhanced',
  'tts_tier_compact',
  'tts_apple_open_mac',
  'tts_apple_opened_hint',
  'tts_apple_open_failed',
  'tts_apple_ios_step1',
  'tts_apple_ios_step2',
  'tts_neural_layer_title',
  'tts_low_ram_guard',
  'tts_flagship_title',
  'tts_flagship_coming_soon',
  'tts_flagship_desc_ready',
  'tts_flagship_desc_locked',
  'tts_pack_kokoro_title',
  'tts_pack_kokoro_desc',
  'tts_pack_paradee_title',
  'tts_pack_paradee_desc',
  'tts_pack_use_btn',
  'tts_pack_delete_confirm',
  'tts_pack_deleted_toast',
];

describe('BEL-471 v2 — 原生 Swift 分词、Apple 2.5.1 合规与硬件分档门禁', () => {
  const ORT = read('app/native/ort-tts.swift');
  const ORT_CODE = stripComments(ORT);
  const BRIDGE = read('app/native/speech-bridge.swift');
  const BRIDGE_CODE = stripComments(BRIDGE);

  test('★ ort-tts.swift 集成零体积 Apple NaturalLanguage.NLTokenizer 词边界切分 + evict 内存释放', () => {
    ok(/import NaturalLanguage/.test(ORT_CODE), 'ort-tts.swift 必须 import NaturalLanguage');
    ok(/NLTokenizer\(unit:\s*\.word\)/.test(ORT_CODE), '必须使用 NLTokenizer(unit: .word) 做中文词切分');
    ok(/tokenizer\.setLanguage\(\.simplifiedChinese\)/.test(ORT_CODE), '应显式设置 simplifiedChinese 语言提示');
    ok(/MTKokoroFrontEnd\.tokenizeCJKWords\(/.test(ORT_CODE), 'MTKokoroFrontEnd.phonemize 必须先经过 tokenizeCJKWords');
    ok(/func evict\(dirPath:\s*String\)/.test(ORT_CODE), 'MTOrtTtsManager 必须提供 evict(dirPath:) 以在删包时释放常驻内存');
  });

  test('★ Apple Guideline 2.5.1 硬闸：全仓严禁私有 App-Prefs: URL scheme，macOS 用官方 SpokenContent 深链', () => {
    const filesToScan = [
      'app/native/speech-bridge.swift',
      'app/native/ort-tts.swift',
      'app/native-speech.js',
      'src/app/settings-view.jsx',
      'src/app/shell-model.js',
    ];
    for (const rel of filesToScan) {
      const code = stripComments(read(rel));
      ok(!/App-Prefs:|prefs:root=/i.test(code), `${rel} 不得使用私有 App-Prefs: / prefs:root= URL scheme（违反 Apple 2.5.1）`);
    }
    ok(/x-apple\.systempreferences:com\.apple\.Accessibility-Settings\.extension\?SpokenContent/.test(BRIDGE_CODE),
      'macOS 必须通过官方 x-apple.systempreferences:com.apple.Accessibility-Settings.extension?SpokenContent 跳转系统「阅读与朗读 / 朗读内容」设置');
    ok(/return \(false, "ios_manual_only"\)/.test(BRIDGE_CODE),
      'iOS/iPadOS 必须返回 ios_manual_only 并由 UI 展示 2 步手工引导');
  });

  test('★ speech-bridge.swift 切回前台自动刷新系统档位 + Mac 旗舰 16GB/Apple Silicon/macOS 14+ 门禁 + 删包路径守卫', () => {
    ok(/NSApplication\.didBecomeActiveNotification/.test(BRIDGE_CODE), 'macOS 必须监听 didBecomeActiveNotification 自动刷新系统语音档位');
    ok(/UIApplication\.willEnterForegroundNotification/.test(BRIDGE_CODE), 'iOS 必须监听 willEnterForegroundNotification 自动刷新系统语音档位');
    ok(/system\.invalidateCache\(\)/.test(BRIDGE_CODE), '切回前台必须使 MTSystemSpeech 缓存失效');
    ok(/caps\.platform == "macos" && caps\.isAppleSilicon && caps\.ramGB >= 16 && osMajor >= 14/.test(BRIDGE_CODE),
      'Mac 旗舰 TTS 能力必须严格门控在 Apple Silicon + ≥16 GB RAM + macOS 14+');
    ok(/!pack\.isEmpty,\s*!pack\.contains\("\/"\),\s*!pack\.contains\("\.\."\),\s*pack != "\."/.test(BRIDGE_CODE),
      'removePack 必须严格校验单路径分量，防止目录穿越删除');
    ok(/MTOrtTtsManager\.shared\.evict\(dirPath:\s*targetDir\.path\)/.test(BRIDGE_CODE),
      'removePack 删除文件前必须先驱逐 MTOrtTtsManager 内存会话');
    ok(/sess\.category != \.playAndRecord && sess\.category != \.playback/.test(BRIDGE_CODE),
      'iOS 冷启直接试听或单卡朗读时必须将默认 .soloAmbient 升为 .playback（不破坏听译 .playAndRecord），防静音拨片吞声');
  });
});

describe('BEL-471 v2 — NativeSpeech JS 协议往返与状态保活', () => {
  function makeBridge() {
    const posted = [];
    const window = { webkit: { messageHandlers: { mtSpeech: { postMessage: (m) => posted.push(m) } } } };
    const NS = loadModule('../app/native-speech.js', { window }).NativeSpeech;
    return { NS, posted };
  }

  test('★ PROTOCOL 含 tts-open-system-voices / tts-remove / tts-system-voices-open', () => {
    const { NS } = makeBridge();
    ok(NS.PROTOCOL.toNative.includes('tts-open-system-voices'));
    ok(NS.PROTOCOL.toNative.includes('tts-remove'));
    ok(NS.PROTOCOL.fromNative.includes('tts-system-voices-open'));
  });

  test('★ tts-state 透传 systemTiers / ttsCapabilities / installedPacks，部分更新不冲掉既有系统档位，且触发 onTtsState', async () => {
    const { NS } = makeBridge();
    const events = [];
    const off = NS.onTtsState((snap) => events.push(snap));

    NS._fromNative({
      type: 'tts-state',
      state: 'assets',
      langs: ['th'],
      system: true,
      systemLangs: ['zh', 'en', 'ja'],
      systemTiers: {
        zh: { tier: 'enhanced', voice: 'Tingting', identifier: 'com.apple.voice.enhanced.zh-CN.Tingting', language: 'zh-CN' },
        en: { tier: 'premium', voice: 'Zoe', identifier: 'com.apple.voice.premium.en-US.Zoe', language: 'en-US' },
      },
      ttsCapabilities: {
        platform: 'macos',
        ramGB: 32,
        isAppleSilicon: true,
        tier: 'desktop_pro',
        osMajor: 15,
        recommendSystemTts: false,
        supportsMacFlagshipTts: true,
        macFlagshipReason: '',
      },
      installedPacks: [
        { dir: 'kokoro-zh-en', type: 'kokoro', langs: ['en', 'zh'], installed: false, bytes: 0 },
        { dir: 'paradee-thai', type: 'paradee', langs: ['th'], installed: true, bytes: 8100000 },
      ],
    });

    eq(events.length, 1);
    eq(NS.ttsSystemTiers().zh.tier, 'enhanced');
    eq(NS.ttsSystemTiers().en.tier, 'premium');
    eq(NS.ttsCapabilities().supportsMacFlagshipTts, true);
    eq(NS.ttsInstalledPacks().length, 2);
    eq(NS.ttsInstalledPacks()[1].bytes, 8100000);

    // 模拟 download 收尾只带 langs + installedPacks，不得把之前的 systemTiers / systemLangs 清空
    NS._fromNative({
      type: 'tts-state',
      state: 'ready',
      langs: ['en', 'th', 'zh'],
      installedPacks: [
        { dir: 'kokoro-zh-en', type: 'kokoro', langs: ['en', 'zh'], installed: true, bytes: 152000000 },
        { dir: 'paradee-thai', type: 'paradee', langs: ['th'], installed: true, bytes: 8100000 },
      ],
    });
    eq(events.length, 2);
    eq(NS.ttsSystemTiers().zh.voice, 'Tingting', '部分 tts-state 不得覆盖既有 systemTiers');
    eq(NS.ttsCapabilities().ramGB, 32, '部分 tts-state 不得覆盖既有 ttsCapabilities');
    eq(NS.ttsInstalledPacks()[0].installed, true);

    off();
    NS._fromNative({ type: 'tts-state', state: 'ready', langs: ['zh'] });
    eq(events.length, 2, '退订 onTtsState 后不应再收到回调');
  });

  test('★ openSystemVoices 与 removeTtsPack 完整异步往返', async () => {
    const { NS, posted } = makeBridge();
    const pOpen = NS.openSystemVoices();
    eq(posted[posted.length - 1].type, 'tts-open-system-voices');
    NS._fromNative({ type: 'tts-system-voices-open', ok: true, reason: '' });
    deepEq(await pOpen, { ok: true, reason: '' });

    const pOpenIos = NS.openSystemVoices();
    NS._fromNative({ type: 'tts-system-voices-open', ok: false, reason: 'ios_manual_only' });
    deepEq(await pOpenIos, { ok: false, reason: 'ios_manual_only' });

    const pRm = NS.removeTtsPack('kokoro-zh-en');
    eq(posted[posted.length - 1].type, 'tts-remove');
    eq(posted[posted.length - 1].pack, 'kokoro-zh-en');
    NS._fromNative({
      type: 'tts-state',
      state: 'assets',
      langs: [],
      system: true,
      systemLangs: ['zh', 'en'],
      installedPacks: [{ dir: 'kokoro-zh-en', type: 'kokoro', langs: ['en', 'zh'], installed: false, bytes: 0 }],
    });
    const after = await pRm;
    eq(after.ok, false);
    eq(NS.ttsInstalledPacks()[0].installed, false);
  });
});

describe('BEL-471 v2 — App 默认苹果原生 + 0 MB 首启 + Variant A UI 与 13 语门禁', () => {
  const VIEW = read('src/app/settings-view.jsx');
  const CSS = read('app/style.css');
  const SHELL = stripComments(read('src/app/shell-model.js'));
  const FR = loadSrc('src/app/firstrun.js', 'FirstRun').FirstRun;

  test('★ 新装默认 browser，首启 0 MB 强制 TTS 下载（kokoroChecked 仅显式勾选为真）', () => {
    ok(/ttsEngine:\s*'browser'/.test(SHELL), 'ensureDeviceTts 默认引擎必须是 browser');
    ok(/let packKokoroOn = false;/.test(SHELL), '首启包屏默认不勾选 Kokoro 离线朗读包');
    eq(FR.kokoroChecked(['zh', 'en'], undefined), false);
    eq(FR.kokoroChecked(['zh', 'en'], false), false);
    eq(FR.kokoroChecked(['zh', 'en'], true), true);
    deepEq(FR.firstRunNeed(['zh', 'en'], { thaiTts: false }).ttsLangs, [], '默认首启需求不应包含任何强制 TTS 离线包');
  });

  test('★ Variant A 分层升级卡结构、三形态响应式与触控命中区 ≥44px', () => {
    ok(/id="tts-upgrade-card"/.test(VIEW), '缺少 Variant A 分层声音升级卡 #tts-upgrade-card');
    ok(/id="tts-device-local-pill"/.test(VIEW), '缺少「仅当前设备生效 · 不跨设备同步」设备隔离标识');
    ok(/id="tts-apple-tiers"/.test(VIEW), '缺少苹果系统语音实时档位条 #tts-apple-tiers');
    ok(/id="tts-apple-upgrade-btn"/.test(VIEW), '缺少 macOS 一键跳转升级按钮 #tts-apple-upgrade-btn');
    ok(/id="tts-apple-ios-guide"/.test(VIEW), '缺少 iOS/iPadOS 2 步系统语音引导 #tts-apple-ios-guide');
    ok(/id="tts-pack-qwen3-flagship"/.test(VIEW), '缺少 Mac 旗舰 Qwen3-TTS 0.6B 卡位 #tts-pack-qwen3-flagship');
    ok(/isMac \? \(\s*<div className=\{'tts-flagship-card'/.test(VIEW), 'Qwen3-TTS 0.6B 必须严格隔离为 Mac 专属，不出现在 iPhone/iPad');
    ok(/#app-settings button\.tts-apple-upgrade-btn[\s\S]*min-height:\s*44px/.test(CSS), '苹果升级按钮命中区必须 ≥44px');
    ok(/\.tts-layer-switch-btn[\s\S]*min-height:\s*44px/.test(CSS), '切换按钮命中区必须 ≥44px');
    ok(/@media \(min-width: 720px\)[\s\S]*\.tts-pack-grid/.test(CSS), '720px 以上宽窗必须切换为双列网格');
    ok(/@media \(min-width: 720px\) and \(hover: hover\) and \(pointer: fine\)[\s\S]*\.tts-apple-upgrade-btn:hover/.test(CSS),
      'hover 态必须收束在 pointer: fine（触控 iPad 不依赖 hover）');
  });

  test('★ 13 语 locale 全覆盖全部 28 个新增键，且通过中国版合规门禁（零违禁品牌/主机）', () => {
    const locDir = path.join(ROOT, 'extension', '_locales');
    const locales = fs.readdirSync(locDir).filter((d) => fs.statSync(path.join(locDir, d)).isDirectory()).sort();
    eq(locales.length, 13, '应有 13 门语言目录');
    const filesForChinaGate = [];
    for (const loc of locales) {
      const p = path.join(locDir, loc, 'messages.json');
      const raw = fs.readFileSync(p, 'utf8');
      const json = JSON.parse(raw);
      const checked = [];
      for (const k of BEL471_NEW_KEYS) {
        ok(json[k] && typeof json[k].message === 'string' && json[k].message.trim().length > 0,
          `${loc}/messages.json 缺少非空键 ${k}`);
        checked.push(`${k}: ${json[k].message}`);
      }
      if (json.firstrun_packs_tts_shared_note) {
        checked.push(`firstrun_packs_tts_shared_note: ${json.firstrun_packs_tts_shared_note.message}`);
      }
      filesForChinaGate.push({ name: `extension/_locales/${loc}/messages.json`, text: checked.join('\n') });
    }
    const hits = chinaGate.scan(filesForChinaGate);
    deepEq(hits, [], '新增 13 语 TTS 文案命中了中国版合规门禁：' + hits.join('\n'));
  });
});
