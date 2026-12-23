// test/bel469-470-impl.test.js — BEL-469 (端侧文档与截图版面) & BEL-470 (双分支 GTCRN 降噪 + Pre-Parakeet Gated AGC) 机械门禁与闭环测试
//
// 钉住两路领域设计与交互规范不变量（并与冻结中的 BEL-471 TTS 严格解耦）：
//   1. BEL-470：GTCRN-2x C=32 v2 双分支拓扑（Branch A Raw -> ASR/ECAPA；Branch B OA alpha=0.75 -> VAD/SmartTurn）、
//      Scoped Pre-Parakeet Gated AGC（仅在 MTE1Parakeet.decode 内，不在 SenseVoice/ECAPA）、
//      NativeSpeech se-probe/se-assets/se-state 协议闭环、iOS 内存告警驱逐；
//   2. BEL-469：Docling Egret-Medium CoreML W8A16（强制 .cpuAndGPU 禁 .all）、XY-Cut++、11.5% 边缘页眉页脚硬闸、
//      DocCore/DocView 只读 code/formula + ≥44pt「仍要翻译」显式按钮（零 hover-only）+ 页眉页脚折叠还原胶囊（UX-12）；
//   3. 解耦护栏：确认 BEL-471 冻结的 Kokoro K4b / 6 门欧语 Piper 未混入本分支（Kokoro 保持 kokoro-zh-en.zip 146767700）。

const fs = require('fs');
const path = require('path');
const { describe, test, ok, eq, loadModule } = require('./harness');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

const CFG = require('../app/device-models.config.js');
const SOURCES = JSON.parse(read('deploy/models-relay/sources.json'));
const CADDY = read('deploy/models-relay/Caddyfile.target');
const SYNC = read('scripts/sync-app-assets.js');
const BRIDGE_SWIFT = read('app/native/speech-bridge.swift');
const DENOISE_SWIFT = read('app/native/denoise-gtcrn.swift');
const SV_SWIFT = read('app/native/e1-sensevoice.swift');
const BIGPACKS_SWIFT = read('app/native/e1-bigpacks.swift');
const DOCLAYOUT_SWIFT = read('app/native/doc-layout.swift');
const SCREENOCR_SWIFT = read('app/native/screen-ocr.swift');
const DOCVIEW_SRC = read('src/shared/doc-view.js');

const RELAY_CN = 'https://api.belliedmonkey.com/models/';
const RELAY_GLOBAL = 'https://api.belliedmonkey.cc/models/';

describe('BEL-470 · 双分支流式降噪（GTCRN-2x C=32 v2）与 Scoped Pre-Parakeet Gated AGC', () => {
  test('MT_DEVICE_DENOISE 清单、SHA-256、双域中继与源码门禁', () => {
    ok(CFG.MT_DEVICE_DENOISE, '缺 MT_DEVICE_DENOISE');
    eq(CFG.MT_DEVICE_DENOISE.kind, 'denoise');
    eq(CFG.MT_DEVICE_DENOISE.dir, 'gtcrn-se');
    eq(CFG.MT_DEVICE_DENOISE.model, 'gtcrn_clean_c32_v2.onnx');
    eq(CFG.MT_DEVICE_DENOISE.oaAlpha, 0.75);

    const g = CFG.mtDeviceDenoiseFor('global').files[0];
    const c = CFG.mtDeviceDenoiseFor('china').files[0];
    eq(g.path, 'gtcrn_clean_c32_v2.onnx');
    eq(g.size, 607417);
    eq(g.sha256, 'fabf638ac064f036181a77c596e1e90874a5ac7d83a8d69959a6e594e17ccc27');
    eq(g.url, RELAY_GLOBAL + 'gtcrn_clean_c32_v2.onnx');
    eq(g.urlAlt, RELAY_GLOBAL + 'gtcrn_clean_c32_v2.onnx?src=other');
    eq(c.url, RELAY_CN + 'gtcrn_clean_c32_v2.onnx');
    eq(c.urlAlt, RELAY_CN + 'gtcrn_clean_c32_v2.onnx?src=other');
    ok(!c.url.includes('.cc') && !c.urlAlt.includes('.cc'), 'china 泄漏 .cc');
    ok(SOURCES.files['gtcrn_clean_c32_v2.onnx'], 'sources.json 缺 gtcrn_clean_c32_v2.onnx');
    ok(CADDY.includes('handle /models/gtcrn_clean_c32_v2.onnx'), 'Caddyfile.target 缺 gtcrn handle');
  });

  test('双分支隔离红线：Branch B 仅喂 VAD 与 Smart Turn，Branch A Raw 原样喂 ASR 与 ECAPA', () => {
    ok(SYNC.includes("src: 'denoise-gtcrn.swift'"), 'sync-app-assets.js 缺 denoise-gtcrn.swift');
    ok(/SherpaOnnxCreateOnlineSpeechDenoiser/.test(DENOISE_SWIFT), 'denoise-gtcrn.swift 未调用 SherpaOnnxOnlineSpeechDenoiser');
    ok(/didReceiveMemoryWarningNotification/.test(DENOISE_SWIFT), 'denoise-gtcrn.swift 缺 iOS 内存告警驱逐');
    ok(/let vadPcm = MTDeviceSpeechEnhancer\.shared\.enhanceBranchB\(pcm\)/.test(SV_SWIFT), 'e1-sensevoice.swift 缺 Branch B 降噪');
    ok(/MTDeviceVad\.shared\.accept\(vadPcm/.test(SV_SWIFT), 'Silero VAD 未接 Branch B');
    ok(/MTDeviceLid\.shared\.feed\(pcm,\s*speech: speech\)/.test(SV_SWIFT), 'ECAPA LID 必须接收 Branch A 原始 pcm');
    ok(/utterBuf\.append\(contentsOf: pcm\)/.test(SV_SWIFT), 'ASR utterBuf 必须接收 Branch A 原始 pcm');
    ok(/MTDeviceSmartTurn\.shared\.observe\(\s*pcm16: turnPcm/.test(SV_SWIFT), 'Smart Turn 未接 Branch B');
  });

  test('Scoped Pre-Parakeet Gated AGC 仅作用于 MTE1Parakeet.decode，绝不碰 SenseVoice/ECAPA', () => {
    ok(/static func applyScopedGatedAgc/.test(BIGPACKS_SWIFT), 'e1-bigpacks.swift 缺 applyScopedGatedAgc');
    ok(/let prepared = MTE1Parakeet\.applyScopedGatedAgc\(samples\)/.test(BIGPACKS_SWIFT), 'MTE1Parakeet.decode 未调用 applyScopedGatedAgc');
    ok(!/applyScopedGatedAgc/.test(SV_SWIFT), 'SenseVoice 严禁使用 Pre-Parakeet AGC');
    ok(!/applyScopedGatedAgc/.test(read('app/native/lid-ecapa.swift')), 'ECAPA LID 严禁使用 Pre-Parakeet AGC');
  });

  test('NativeSpeech se-probe / se-assets / se-state 协议闭环', async () => {
    const posted = [];
    const ctx = loadModule('../app/native-speech.js', {
      window: {
        webkit: { messageHandlers: { mtSpeech: { postMessage: (m) => posted.push(m) } } },
      },
      setTimeout,
      clearTimeout,
    });
    const NS = ctx.NativeSpeech;
    ok(NS.PROTOCOL.toNative.includes('se-probe') && NS.PROTOCOL.toNative.includes('se-assets'), 'PROTOCOL.toNative 缺 se-*');
    ok(NS.PROTOCOL.fromNative.includes('se-state'), 'PROTOCOL.fromNative 缺 se-state');
    ok(/case "se-probe":\s*MTDeviceSpeechEnhancer\.shared\.probe/.test(BRIDGE_SWIFT), 'speech-bridge.swift 缺 se-probe');
    ok(/case "se-assets":\s*MTDeviceSpeechEnhancer\.shared\.install/.test(BRIDGE_SWIFT), 'speech-bridge.swift 缺 se-assets');

    const spec = CFG.mtDeviceDenoiseFor('global');
    const p1 = NS.denoiseProbe(spec);
    eq(posted[0].type, 'se-probe');
    NS._fromNative({ type: 'se-state', state: 'assets' });
    const r1 = await p1;
    eq(r1.ok, false);

    const progs = [];
    const p2 = NS.ensureDenoise(spec, (m) => progs.push(m));
    eq(posted[1].type, 'se-assets');
    NS._fromNative({ type: 'assets-progress', kind: 'denoise', fraction: 0.5, state: 'downloading' });
    NS._fromNative({ type: 'se-state', state: 'ready' });
    const r2 = await p2;
    eq(r2.ok, true);
    eq(progs.length, 1);
  });
});

describe('BEL-469 · 端侧版面（Docling Egret-Medium CoreML + XY-Cut++ + App 阅读器保护）', () => {
  test('MT_DEVICE_DOCLAYOUT 清单、CoreML CPU_AND_GPU 强制（禁 .all）、11.5% 边缘硬闸与瞬态卸载', () => {
    ok(CFG.MT_DEVICE_DOCLAYOUT, '缺 MT_DEVICE_DOCLAYOUT');
    eq(CFG.MT_DEVICE_DOCLAYOUT.kind, 'doclayout');
    eq(CFG.MT_DEVICE_DOCLAYOUT.inputSize, 640);
    eq(CFG.MT_DEVICE_DOCLAYOUT.headerFooterMargin, 0.115);
    const g = CFG.mtDeviceDocLayoutFor('global').files[0];
    const c = CFG.mtDeviceDocLayoutFor('china').files[0];
    eq(g.path, 'doclayout-egret-medium-w8a16-bel469-v1.zip');
    eq(g.size, 17153228);
    eq(g.sha256, 'ec973f320c1390b9c3a7383b36a7b44a6da2061f93e9d8af0f4cab175aa95b11');
    eq(g.url, RELAY_GLOBAL + 'doclayout-egret-medium-w8a16-bel469-v1.zip');
    eq(c.url, RELAY_CN + 'doclayout-egret-medium-w8a16-bel469-v1.zip');
    ok(SOURCES.files['doclayout-egret-medium-w8a16-bel469-v1.zip'], 'sources.json 缺 doclayout');
    ok(CADDY.includes('handle /models/doclayout-egret-medium-w8a16-bel469-v1.zip'), 'Caddyfile.target 缺 doclayout');

    ok(SYNC.includes("src: 'doc-layout.swift'"), 'sync-app-assets.js 缺 doc-layout.swift');
    ok(/cfg\.computeUnits = \.cpuAndGPU/.test(DOCLAYOUT_SWIFT), 'doc-layout.swift 必须强制 MLComputeUnits.cpuAndGPU');
    ok(!/computeUnits\s*=\s*\.all\b/.test(DOCLAYOUT_SWIFT), 'doc-layout.swift 严禁使用 .all / ANE');
    ok(/headerFooterMargin:\s*Double\s*=\s*0\.115/.test(DOCLAYOUT_SWIFT), 'doc-layout.swift 缺 11.5% 页眉页脚边缘常量');
    ok(/yBandHeightRatio:\s*Double\s*=\s*0\.35/.test(DOCLAYOUT_SWIFT), 'doc-layout.swift 缺 0.35 y-band 容差');
    ok(/func splitColumns\(/.test(DOCLAYOUT_SWIFT) && /verticalOverlap\(/.test(DOCLAYOUT_SWIFT),
      'doc-layout.swift 必须具备 column-first + verticalOverlap XY-Cut++ 合并防跨栏交错');
    ok(/didReceiveMemoryWarningNotification/.test(DOCLAYOUT_SWIFT) && /scheduleIdleUnload/.test(DOCLAYOUT_SWIFT), 'doc-layout.swift 缺空闲与内存告警瞬态卸载');
    ok(/MTDeviceDocLayout\.shared\.analyze/.test(SCREENOCR_SWIFT), 'screen-ocr.swift 未接 MTDeviceDocLayout 内存分析');
    ok(/Number\(timeoutMs\) > 0 \? Number\(timeoutMs\) : 45000/.test(read('app/native-speech.js')),
      'docLayoutAnalyze 默认超时须 >=45s 以覆盖首次 CoreML CPU_AND_GPU 着色器编译');
  });

  test('DocCore & DocView：code/formula 默认不送翻不进复习，点 ≥44pt「仍要翻译」才送翻；页眉页脚可一键展开还原（UX-12）', async () => {
    ok(/\.docv-translate-anyway\s*\{[^}]*min-height:\s*44px/.test(DOCVIEW_SRC), '仍要翻译按钮命中区不足 44px');
    ok(/\.docv-hf-pill\s*\{[^}]*min-height:\s*44px/.test(DOCVIEW_SRC), '页眉页脚折叠胶囊命中区不足 44px');
    ok(/doc_code_badge_on/.test(DOCVIEW_SRC) && /doc_protected_unchanged/.test(DOCVIEW_SRC),
      '代码块按需翻译后须切换徽标态并对纯代码无变化结果诚实提示');
    ok(/state\.writtenKeys/.test(DOCVIEW_SRC) && /prev\._written/.test(DOCVIEW_SRC),
      'rebuildCurrentPageUnits 切换页眉页脚或按需翻译时严禁重复采集/重复累加已采句数');
    ok(/cached\.trByKey/.test(DOCVIEW_SRC) && /mergedByKey/.test(DOCVIEW_SRC) && /mergedWritten/.test(DOCVIEW_SRC),
      '页级缓存必须按稳定 unitKey 读写译文与已采键，严禁展开页眉页脚后重开文档造成译文错位 +1 行或重复计句');
    ok(/\.docv-unit\.docv-unit-hf\s+\.orig/.test(DOCVIEW_SRC) && /\.docv-unit\.docv-unit-hf\s+\.tr/.test(DOCVIEW_SRC),
      '展开的页眉/页脚原文与译文须同步降权字重与字号以区分正文主标题');
    ok(/@media \(max-width: 719px\)/.test(DOCVIEW_SRC) && /@media \(min-width: 720px\) and \(hover: hover\) and \(pointer: fine\)/.test(DOCVIEW_SRC),
      '三形态断点应遵循单一 720px + 指针 hover 守卫');

    const ctx = loadModule(['content/translation-core.js', 'content/learn-model.js', 'learn/doc-core.js'], { window: {} });
    const D = ctx.DocCore;
    const blocks = D.assignBlockIds([
      { kind: 'paragraph', text: 'Journal Header 2026', region: 'header', filteredHeaderFooter: true },
      { kind: 'paragraph', text: 'Main body paragraph one.', region: 'body' },
      { kind: 'code', text: 'fn main() { println!("hi"); }', region: 'body' },
      { kind: 'formula', text: 'E = mc^2', region: 'body' },
      { kind: 'paragraph', text: 'Page 1 of 12', region: 'footer', filteredHeaderFooter: true },
    ]);
    eq(D.countFilteredHeaderFooter(blocks), 2);

    const uDefault = D.unitsFor(1, blocks);
    eq(uDefault.length, 1);
    eq(uDefault[0].text, 'Main body paragraph one.');

    const uWithHf = D.unitsFor(1, blocks, { showFilteredHeaderFooter: true });
    eq(uWithHf.length, 3);
    eq(uWithHf[0].text, 'Journal Header 2026');
    eq(uWithHf[2].text, 'Page 1 of 12');

    blocks[3].forceTranslate = true;
    const uForce = D.unitsFor(1, blocks);
    eq(uForce.length, 2);
    eq(uForce[1].text, 'E = mc^2');
    eq(uForce[1].fromProtected, true);
    eq(D.shouldWrite(uForce[1], { text: 'E = mc^2', tr: '质能方程' }, { id: 'd1', title: 't.pdf' }, { captureOn: true }), false);
  });

  test('NativeSpeech doclayout-probe / assets / analyze 协议闭环', async () => {
    const posted = [];
    const ctx = loadModule('../app/native-speech.js', {
      window: {
        webkit: { messageHandlers: { mtSpeech: { postMessage: (m) => posted.push(m) } } },
      },
      setTimeout,
      clearTimeout,
    });
    const NS = ctx.NativeSpeech;
    ok(NS.PROTOCOL.toNative.includes('doclayout-probe') && NS.PROTOCOL.toNative.includes('doclayout-assets') && NS.PROTOCOL.toNative.includes('doclayout-analyze'));
    ok(NS.PROTOCOL.fromNative.includes('doclayout-state') && NS.PROTOCOL.fromNative.includes('doclayout-result'));

    const pAn = NS.docLayoutAnalyze('data:image/jpeg;base64,AAAA', []);
    eq(posted[0].type, 'doclayout-analyze');
    NS._fromNative({
      type: 'doclayout-result',
      req: posted[0].req,
      ok: true,
      lines: [{ text: 'Col 1', box: { x: 0.1, y: 0.2, w: 0.3, h: 0.05 } }],
      blocks: [{ kind: 'paragraph', text: 'Col 1', region: 'body' }],
    });
    const res = await pAn;
    eq(res.ok, true);
    eq(res.blocks.length, 1);
    eq(res.blocks[0].text, 'Col 1');
  });
});

describe('BEL-469/470 与 BEL-471/BEL-518 TTS 协同校验', () => {
  test('Kokoro K4b（62.4 MB BML1）保留一键回退位，默认 Pokka 11 语 + Paradee-Thai 不污染可选大包', () => {
    const zh = CFG.MT_DEVICE_TTS_KOKORO_MODELS.find((m) => m.lang === 'zh');
    const en = CFG.MT_DEVICE_TTS_KOKORO_MODELS.find((m) => m.lang === 'en');
    ok(zh && en, '缺少 zh / en Kokoro 回退条目');
    eq(zh.files[0].path, 'kokoro-zh-en-k4b-bel471-v1.zip');
    eq(zh.files[0].size, 65464127);
    eq(en.files[0].path, 'kokoro-zh-en-k4b-bel471-v1.zip');
    ok(!CFG.MT_DEVICE_TTS_MODELS.some((m) => m.optional), '默认 MT_DEVICE_TTS_MODELS 不得包含可选大包');
    ok(SOURCES.files['kokoro-zh-en-k4b-bel471-v1.zip'], 'sources.json 应已登记 BEL-471 Kokoro K4b');
    ok(CADDY.includes('kokoro-zh-en-k4b-bel471-v1.zip'), 'Caddyfile.target 应已登记 BEL-471 Kokoro K4b');
  });
});
