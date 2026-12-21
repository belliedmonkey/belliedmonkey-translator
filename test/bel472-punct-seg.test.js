// test/bel472-punct-seg.test.js — BEL-472 端侧 12+1 语标点与边界切分器 v2 回归门禁
//
// 钉死 domain-design.md §2.4 规则 15 + §2.9 规则 5 + D2 硬件分档：
//   1. MT_DEVICE_PUNCT 配置完整性、真实 SHA-256、双域中继合规（中国版零 .cc / 零第三方主机）、hostedReady=false 锁；
//   2. sync-app-assets.js BLOCKS 接入 mt-punct-seg，speech-bridge.swift / NativeSpeech 协议双向闭环；
//   3. D2 硬件分档策略：high_spec / desktop_pro 默认启用，standard / legacy 默认不强制启用；
//   4. 真实 Swift 编译（-warnings-as-errors）并执行 MTPunctTokenizer + MTPunctDecoder 真值表：
//      零字符改写守恒定律、12+1 语标点映射、泰语 \p{M} 变音符不劈断且零西文句点 `.`、缩写 NO_SPLIT_ABBR 不误切、HOLD_INCOMPLETE / tau_hold=0.26 未完留尾与 flush 释放。

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { describe, test, ok, eq } = require('./harness');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

const CFG = require(path.join(ROOT, 'app', 'device-models.config.js'));
const SOURCES = JSON.parse(read('deploy/models-relay/sources.json'));
const CADDY = read('deploy/models-relay/Caddyfile.target');
const SYNC_SRC = read('scripts/sync-app-assets.js');
const BRIDGE_SRC = read('app/native/speech-bridge.swift');
const PUNCT_SRC = read('app/native/punct-seg.swift');

describe('BEL-472 · MT_DEVICE_PUNCT 配置、双域合规与中继目标稿', () => {
  test('MT_DEVICE_PUNCT / MT_DEVICE_SENSEVOICE v5.1 实值锚点、hostedReady=true 解锁与双域中继隔离（BAN-22）', () => {
    const g = CFG.mtDevicePunctFor('global');
    const c = CFG.mtDevicePunctFor('china');
    eq(g.kind, 'punct');
    eq(g.dir, 'punct-12lang-v2');
    eq(g.model, 'punct_12lang_6l_v2_int8.onnx');
    eq(g.vocab, 'vocab.tsv');
    eq(g.tauHold, 0.26);
    eq(g.hostedReady, true, '三路镜像与双域 302 中继回读验真后已解锁 hostedReady=true');
    eq(JSON.stringify(g.defaultTiers), JSON.stringify(['high_spec', 'desktop_pro']));

    const svG = CFG.mtDeviceSenseVoiceFor('global');
    const svC = CFG.mtDeviceSenseVoiceFor('china');
    eq(svG.files[0].path, 'sherpa-onnx-sense-voice-zh-en-ja-ko-yue-bel473-v51.zip');
    eq(svG.files[0].size, 160284411);
    eq(svG.files[0].sha256, 'd4ccb57add2b548bcbadb57bacb40e0e46b8dfc13ddb84ca933030c81f04d994');
    eq(svG.files[0].url, 'https://api.belliedmonkey.cc/models/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-bel473-v51.zip');
    eq(svC.files[0].url, 'https://api.belliedmonkey.com/models/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-bel473-v51.zip');

    eq(g.files.length, 1);
    eq(g.files[0].path, 'punct-12lang-6l-v2-int8-bel472.zip');
    eq(g.files[0].size, 23063395);
    eq(g.files[0].sha256, 'a819db02a701a50fbef9e941e1c90830f408264e9775847a50afc5d7b7b332d9');
    eq(g.files[0].url, 'https://api.belliedmonkey.cc/models/punct-12lang-6l-v2-int8-bel472.zip');
    eq(g.files[0].urlAlt, 'https://api.belliedmonkey.cc/models/punct-12lang-6l-v2-int8-bel472.zip?src=other');
    eq(c.files[0].url, 'https://api.belliedmonkey.com/models/punct-12lang-6l-v2-int8-bel472.zip');
    eq(c.files[0].urlAlt, 'https://api.belliedmonkey.com/models/punct-12lang-6l-v2-int8-bel472.zip?src=other');
    ok(!c.files[0].url.includes('belliedmonkey.cc'), 'china flavor 不得含 .cc 域名');

    ok(SOURCES.files['punct-12lang-6l-v2-int8-bel472.zip'], 'sources.json 缺 BEL-472 punct 条目');
    ok(CADDY.includes('handle /models/punct-12lang-6l-v2-int8-bel472.zip'), 'Caddyfile.target 缺 BEL-472 punct handle');
    ok(SOURCES.files['sherpa-onnx-sense-voice-zh-en-ja-ko-yue-bel473-v51.zip'], 'sources.json 缺 BEL-473 v5.1 条目');
    ok(CADDY.includes('handle /models/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-bel473-v51.zip'), 'Caddyfile.target 缺 BEL-473 v5.1 handle');
  });

  test('sync-app-assets.js、speech-bridge.swift 与 punct-seg.swift 接线及内存告警逐出', () => {
    ok(SYNC_SRC.includes("name: 'mt-punct-seg'") && SYNC_SRC.includes("src: 'punct-seg.swift'"), 'sync-app-assets 缺 mt-punct-seg');
    ok(BRIDGE_SRC.includes('case "punct-probe":') && BRIDGE_SRC.includes('case "punct-assets":') && BRIDGE_SRC.includes('case "punct-segment":'));
    ok(BRIDGE_SRC.includes('MTDevicePunct.shared.emitState') && BRIDGE_SRC.includes('MTDevicePunct.shared.emitProgress'));
    ok(PUNCT_SRC.includes('didReceiveMemoryWarningNotification') && PUNCT_SRC.includes('evictForMemoryWarning'));
    ok(PUNCT_SRC.includes('verifyConservation'), '必须包含运行时零字符改写守恒自检');
  });

  test('NativeSpeech punctProbe / ensurePunct / punctSegment / punctDefaultEnabledForTier 协议闭环', async () => {
    const posted = [];
    const vm = require('vm');
    const ctx = {
      window: {
        webkit: {
          messageHandlers: {
            mtSpeech: { postMessage: (m) => posted.push(m) },
          },
        },
      },
      setTimeout,
      clearTimeout,
      Date,
      console,
    };
    vm.runInNewContext(read('app/native-speech.js'), ctx);
    const NS = ctx.NativeSpeech;
    ok(NS.PROTOCOL.toNative.includes('punct-probe') && NS.PROTOCOL.toNative.includes('punct-assets') && NS.PROTOCOL.toNative.includes('punct-segment'));
    ok(NS.PROTOCOL.fromNative.includes('punct-state') && NS.PROTOCOL.fromNative.includes('punct-result'));

    eq(NS.punctDefaultEnabledForTier('high_spec'), true);
    eq(NS.punctDefaultEnabledForTier('desktop_pro'), true);
    eq(NS.punctDefaultEnabledForTier('standard'), false);
    eq(NS.punctDefaultEnabledForTier('legacy'), false);

    const pProbe = NS.punctProbe(CFG.mtDevicePunctFor('global'));
    eq(posted[posted.length - 1].type, 'punct-probe');
    NS._fromNative({ type: 'punct-state', state: 'ready' });
    const rProbe = await pProbe;
    eq(rProbe.ok, true);

    const pSeg = NS.punctSegment('hello world how are you', { lang: 'en-US', flush: false, timeoutMs: 2000 });
    const sent = posted[posted.length - 1];
    eq(sent.type, 'punct-segment');
    eq(sent.lang, 'en-US');
    eq(sent.flush, false);
    NS._fromNative({
      type: 'punct-result',
      req: sent.req,
      ok: true,
      segments: ['hello world.'],
      tail: 'how are you',
      holdTail: true,
      tailHoldProb: 0.82,
      elapsedMs: 5,
    });
    const rSeg = await pSeg;
    eq(rSeg.ok, true);
    eq(rSeg.segments[0], 'hello world.');
    eq(rSeg.tail, 'how are you');
    eq(rSeg.holdTail, true);

    // 内存逐出状态正确回写，不阻塞后续回退 streamCutter
    NS._fromNative({ type: 'punct-state', state: 'evicted', reason: 'memory' });
    eq(NS.punctResult().ok, false);
    eq(NS.punctResult().reason, 'memory');
  });
});

describe('BEL-472 · Swift MTPunctTokenizer & MTPunctDecoder 原生编译与零改写真值表', () => {
  test('swiftc -D MT_PUNCT_TEST_ONLY -warnings-as-errors 编译并验证 12+1 语守恒/泰语/缩写/未完留尾', () => {
    const hasSwiftc = process.platform === 'darwin'
      && spawnSync('which', ['swiftc'], { stdio: 'ignore' }).status === 0;
    if (!hasSwiftc) return;

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mt-punct-swift-'));
    const harnessPath = path.join(tmp, 'main.swift');
    const binPath = path.join(tmp, 'test-punct');

    const harness = `
import Foundation

func check(_ cond: Bool, _ msg: String) {
    if !cond { fputs("FAIL: \\(msg)\\n", stderr); exit(1) }
}

// 1. Synthetic vocab covering EN, ZH, TH (with combining marks), AR, JA, abbreviations
let tsv = [
    "0\\t<s>\\t0.0",
    "1\\t<pad>\\t0.0",
    "2\\t</s>\\t0.0",
    "3\\t<unk>\\t0.0",
    "4\\t\\u{2581}Dr.\\t-1.0",
    "5\\t\\u{2581}Smith\\t-1.0",
    "6\\t\\u{2581}arrived\\t-1.0",
    "7\\t\\u{2581}Are\\t-1.0",
    "8\\t\\u{2581}you\\t-1.0",
    "9\\t\\u{2581}ready\\t-1.0",
    "10\\t\\u{2581}because\\t-1.0",
    "11\\t\\u{2581}we\\t-1.0",
    "12\\t\\u{2581}你好\\t-1.0",
    "13\\t吗\\t-1.0",
    "14\\t今天\\t-1.0",
    "15\\t很好\\t-1.0",
    "16\\t\\u{2581}วันนี้\\t-1.0",
    "17\\tฝนตก\\t-1.0",
    "18\\tพรุ่งนี้\\t-1.0",
    "19\\tดี\\t-1.0",
    "20\\t\\u{2581}كيف\\t-1.0",
    "21\\t\\u{2581}حالك\\t-1.0",
    "22\\t，\\t-1.0",
    "23\\t。\\t-1.0",
    "24\\t我们\\t-1.0",
    "25\\t开会\\t-1.0",
    "26\\t\\u{2581}今天\\t-1.0",
].joined(separator: "\\n")

let tok = MTPunctTokenizer(tsvContent: tsv)
check(tok.vocabSize == 27, "vocabSize mismatch: \\(tok.vocabSize)")

// T1: Abbreviation NO_SPLIT_ABBR must NOT split at Dr., QMARK ends sentence 2, HOLD_INCOMPLETE holds tail
do {
    let raw = "Dr. Smith arrived Are you ready because we"
    let enc = tok.encode(raw)
    // tokens: <s>, Dr.(4), Smith(5), arrived(6), Are(7), you(8), ready(9), because(10), we(11), </s>
    check(enc.inputIds.count == 10, "T1 token count \\(enc.inputIds.count)")
    let labels = [0, 5, 0, 2, 0, 0, 3, 0, 4, 0] // Dr.=NO_SPLIT_ABBR, arrived=PERIOD, ready=QMARK, we=HOLD
    let out = MTPunctDecoder.decode(raw: raw, spans: enc.scalarSpans, labels: labels, tailHoldLogit: 1.5, lang: "en-US", flush: false)
    check(out != nil, "T1 decode returned nil")
    check(out!.segments == ["Dr. Smith arrived.", "Are you ready?"], "T1 segments: \\(out!.segments)")
    check(out!.tail == "because we" && out!.holdTail == true, "T1 tail: \\(out!.tail)")

    // When flush=true, tail releases as final segment with zero character loss
    let flushed = MTPunctDecoder.decode(raw: raw, spans: enc.scalarSpans, labels: labels, tailHoldLogit: 1.5, lang: "en-US", flush: true)
    check(flushed != nil && flushed!.segments.count == 3 && flushed!.tail.isEmpty, "T1 flush failed")
}

// T2: Chinese punctuation mapping (？ and 。) + zero character rewrite
do {
    let raw = "你好吗今天很好"
    let enc = tok.encode(raw)
    // <s>, 你好, 吗, 今天, 很好, </s>
    check(enc.inputIds.count == 6, "T2 count \\(enc.inputIds.count)")
    let labels = [0, 0, 3, 0, 2, 0]
    let out = MTPunctDecoder.decode(raw: raw, spans: enc.scalarSpans, labels: labels, tailHoldLogit: -2.0, lang: "zh-CN", flush: true)
    check(out != nil && out!.segments == ["你好吗？", "今天很好。"], "T2 zh segments: \\(String(describing: out?.segments))")
}

// T3: Thai combining marks (\\p{M}) MUST NEVER be split and ZERO Western '.' injected into Thai!
do {
    let raw = "วันนี้ฝนตกพรุ่งนี้ดี"
    let enc = tok.encode(raw)
    let labels = [0, 0, 2, 0, 2, 0] // PERIOD boundaries in Thai become clean segment breaks with NO '.'
    let out = MTPunctDecoder.decode(raw: raw, spans: enc.scalarSpans, labels: labels, tailHoldLogit: -3.0, lang: "th-TH", flush: true)
    check(out != nil, "T3 thai decode nil")
    check(out!.segments == ["วันนี้ฝนตก", "พรุ่งนี้ดี"], "T3 thai segments: \\(out!.segments)")
    for s in out!.segments {
        check(!s.contains(".") && !s.contains(","), "T3 leaked Western punct into Thai: \\(s)")
    }
    // Verify snapPastCombining directly on mid-combining cut ("วันนี้" = ว + น + ั + น + ี + ้)
    let thScalars = Array("วันนี้".unicodeScalars)
    let snapped = MTPunctTokenizer.snapPastCombining(thScalars, 4) // right after 'ี', before tone mark '้'
    check(snapped == thScalars.count, "T3 snapPastCombining failed to include Thai tone mark")
}

// T4: Arabic question mark '؟'
do {
    let raw = "كيف حالك"
    let enc = tok.encode(raw)
    let labels = [0, 0, 3, 0]
    let out = MTPunctDecoder.decode(raw: raw, spans: enc.scalarSpans, labels: labels, tailHoldLogit: -2.0, lang: "ar-SA", flush: true)
    check(out != nil && out!.segments == ["كيف حالك؟"], "T4 ar segments: \\(String(describing: out?.segments))")
}

// T5: Hardware tier default policy (D2)
check(MTPunctDecoder.defaultEnabledForTier("high_spec") == true, "T5 high_spec")
check(MTPunctDecoder.defaultEnabledForTier("desktop_pro") == true, "T5 desktop_pro")
check(MTPunctDecoder.defaultEnabledForTier("standard") == false, "T5 standard")
check(MTPunctDecoder.defaultEnabledForTier("legacy") == false, "T5 legacy")

// T6: Conservation check rejects any character mutation
check(MTPunctDecoder.verifyConservation(raw: "Hello 1.5 world", segments: ["Hello 1.5 world."], tail: "") == true, "T6 valid")
check(MTPunctDecoder.verifyConservation(raw: "Hello 1.5 world", segments: ["Hello 1.6 world."], tail: "") == false, "T6 mutation must fail")

// T7: SenseVoice ITN already-punctuated ZH text MUST NOT double-insert commas (，，)
do {
    let raw = "今天，我们开会"
    let enc = tok.encode(raw)
    // <s>, 今天, ，, 我们, 开会, </s>
    check(enc.inputIds.count == 6, "T7 count \\(enc.inputIds.count)")
    // Model predicts COMMA on 今天 (right before existing '，') and PERIOD on 开会
    let labels = [0, 1, 0, 0, 2, 0]
    let out = MTPunctDecoder.decode(raw: raw, spans: enc.scalarSpans, labels: labels, tailHoldLogit: -2.0, lang: "zh-CN", flush: true)
    check(out != nil, "T7 decode nil")
    check(out!.segments == ["今天，我们开会。"], "T7 ITN double-comma leak: \\(out!.segments)")
    for s in out!.segments {
        check(!s.contains("，，"), "T7 leaked double comma: \\(s)")
    }
}

// T8: SenseVoice ITN already-punctuated period MUST NOT double-insert (。。) or leave stray leading '。'
do {
    let raw = "今天很好。我们开会"
    let enc = tok.encode(raw)
    // <s>, 今天, 很好, 。, 我们, 开会, </s>
    check(enc.inputIds.count == 7, "T8 count \\(enc.inputIds.count)")
    // Model predicts PERIOD on 很好 (right before existing '。') and PERIOD on 开会
    let labels = [0, 0, 2, 0, 0, 2, 0]
    let out = MTPunctDecoder.decode(raw: raw, spans: enc.scalarSpans, labels: labels, tailHoldLogit: -2.0, lang: "zh-CN", flush: true)
    check(out != nil, "T8 decode nil")
    check(out!.segments == ["今天很好。", "我们开会。"], "T8 ITN period split mismatch: \\(out!.segments)")
}

// T9: Defensive Rule 15 script guard — Thai scalars MUST NEVER get Western '.' even if lang defaults to 'en' or ''
do {
    let raw = "วันนี้ฝนตกพรุ่งนี้ดี"
    let enc = tok.encode(raw)
    let labels = [0, 0, 2, 0, 2, 0]
    for fallbackLang in ["", "en", "auto"] {
        let out = MTPunctDecoder.decode(raw: raw, spans: enc.scalarSpans, labels: labels, tailHoldLogit: -3.0, lang: fallbackLang, flush: true)
        check(out != nil, "T9 thai fallback decode nil for \\(fallbackLang)")
        check(out!.segments == ["วันนี้ฝนตก", "พรุ่งนี้ดี"], "T9 thai fallback segments for \\(fallbackLang): \\(out!.segments)")
        for s in out!.segments {
            check(!s.contains(".") && !s.contains(","), "T9 leaked Western punct for \\(fallbackLang): \\(s)")
        }
    }
}

print("MT_PUNCT_SWIFT_OK")
`;

    try {
      fs.writeFileSync(harnessPath, harness);
      const comp = spawnSync('xcrun', [
        'swiftc', '-D', 'MT_PUNCT_TEST_ONLY', '-warnings-as-errors',
        path.join(ROOT, 'app', 'native', 'punct-seg.swift'),
        harnessPath,
        '-o', binPath,
      ], { encoding: 'utf8', timeout: 60000 });
      eq(comp.status, 0, `Swift 编译失败:\n${comp.stderr}`);
      const run = spawnSync(binPath, [], { encoding: 'utf8', timeout: 15000 });
      eq(run.status, 0, `Swift 运行失败:\n${run.stderr}`);
      ok(run.stdout.includes('MT_PUNCT_SWIFT_OK'));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
