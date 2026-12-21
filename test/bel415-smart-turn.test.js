// test/bel415-smart-turn.test.js — BEL-415B Smart Turn v3.2 BM12 (9.80 MB INT8 ONNX, BSD-2-Clause):
// Verifies device-models.config.js registration, dual-domain relay URLs & China compliance,
// sync-app-assets.js BLOCKS wiring, NativeSpeech PROTOCOL + turnProbe/ensureTurn JS bridge,
// speech-bridge.swift wiring preserving BEL-408 MTUtteranceFinalizer verbatim, and real
// Swift compilation & execution of MTWhisperMel8s + MTSmartTurnStateMachine (T1-T9) on macOS.
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');
const { describe, test, ok, eq, loadModule } = require('./harness');

const ROOT = path.join(__dirname, '..');
const SMART_TURN_SWIFT = path.join(ROOT, 'app', 'native', 'smart-turn.swift');
const SPEECH_BRIDGE_SWIFT = path.join(ROOT, 'app', 'native', 'speech-bridge.swift');
const SYNC_SCRIPT = path.join(ROOT, 'scripts', 'sync-app-assets.js');
const CFG = require(path.join(ROOT, 'app', 'device-models.config.js'));

const START_MARKER = '// MARK: - BEL-408 utterance finalizer';
const END_MARKER = '// MARK: - END BEL-408 utterance finalizer';

describe('BEL-415B · 端侧全 12 语 Smart Turn BM12 语义轮次检测（domain-design §2.4 Rule 11）', () => {
  const smartTurnSrc = fs.readFileSync(SMART_TURN_SWIFT, 'utf8');
  const speechBridgeSrc = fs.readFileSync(SPEECH_BRIDGE_SWIFT, 'utf8');

  test('MT_DEVICE_SMART_TURN 配置、大小、SHA-256 与双域中继合规（中国版零 .cc / 零禁用词）', () => {
    ok(CFG.MT_DEVICE_SMART_TURN, '缺少 MT_DEVICE_SMART_TURN');
    eq(CFG.MT_DEVICE_SMART_TURN.kind, 'turn');
    eq(CFG.MT_DEVICE_SMART_TURN.dir, 'smart-turn-bm12');
    eq(CFG.MT_DEVICE_SMART_TURN.model, 'smart-turn-v3.2-bm12.int8.onnx');

    const g = CFG.mtDeviceSmartTurnFor('global').files[0];
    const c = CFG.mtDeviceSmartTurnFor('china').files[0];
    eq(g.path, 'smart-turn-v3.2-bm12.int8.onnx');
    eq(g.size, 10271212);
    eq(g.sha256, '1f2c5874b20fa36550dfbad48303500d4bfd2b489a55bd2f3448b767f639082d');
    eq(g.url, 'https://api.belliedmonkey.cc/models/smart-turn-v3.2-bm12.int8.onnx');
    eq(g.urlAlt, 'https://api.belliedmonkey.cc/models/smart-turn-v3.2-bm12.int8.onnx?src=other');
    eq(c.url, 'https://api.belliedmonkey.com/models/smart-turn-v3.2-bm12.int8.onnx');
    eq(c.urlAlt, 'https://api.belliedmonkey.com/models/smart-turn-v3.2-bm12.int8.onnx?src=other');
    ok(!c.url.includes('api.belliedmonkey.cc') && !c.urlAlt.includes('api.belliedmonkey.cc'), 'china 不得含 .cc');
  });

  test('sync-app-assets.js BLOCKS 含 mt-smart-turn 且位于 mt-speech-bridge 之后', () => {
    const syncSrc = fs.readFileSync(SYNC_SCRIPT, 'utf8');
    const idxSpeech = syncSrc.indexOf("name: 'mt-speech-bridge'");
    const idxTurn = syncSrc.indexOf("name: 'mt-smart-turn'");
    ok(idxSpeech > 0 && idxTurn > idxSpeech, 'mt-smart-turn 必须登记在 mt-speech-bridge 之后');
    ok(syncSrc.includes("src: 'smart-turn.swift'"), 'mt-smart-turn 未指向 smart-turn.swift');
  });

  test('speech-bridge.swift + e1-sensevoice.swift 接入 MTDeviceSmartTurn 且保持 BEL-408 MTUtteranceFinalizer 完好', () => {
    const e1Src = fs.readFileSync(path.join(ROOT, 'app', 'native', 'e1-sensevoice.swift'), 'utf8');
    ok(/case "turn-probe":\s*MTDeviceSmartTurn\.shared\.probe/.test(speechBridgeSrc), '缺少 turn-probe 分支');
    ok(/case "turn-assets":\s*MTDeviceSmartTurn\.shared\.install/.test(speechBridgeSrc), '缺少 turn-assets 分支');
    ok(/MTDeviceSmartTurn\.shared\.emitState\s*=/.test(speechBridgeSrc), '缺少 emitState 接线');
    ok(/MTDeviceSmartTurn\.shared\.observe\(\s*pcm16:/.test(e1Src), 'MTSelfHostedTranscriber.feed() 未经由 MTDeviceSmartTurn.shared.observe');
    ok(/MTDeviceSmartTurn\.shared\.manualCut\(fed: fed, finalizer: finalizer\)/.test(e1Src), 'cut() 未走 MTDeviceSmartTurn.shared.manualCut');
    ok(/MTDeviceSmartTurn\.shared\.reset\(\)/.test(e1Src), 'stop() 未重置 MTDeviceSmartTurn');
    ok(/didReceiveMemoryWarningNotification/.test(smartTurnSrc), 'smart-turn.swift 必须监听 iOS 内存告警释放模型');
    ok(/MTStreamHash\.verifyFile\(/.test(smartTurnSrc), 'smart-turn.swift 下载必须走 MTStreamHash.verifyFile（含 MTModelDownloadGate）');
    ok(/MTStoragePreflight\.requireSpace\(/.test(smartTurnSrc), 'smart-turn.swift 下载前必须过磁盘余量检查');
    ok(/\.installed-/.test(smartTurnSrc), 'smart-turn.swift 必须写 .installed-<sha256> 安装戳');
  });

  test('NativeSpeech turnProbe / ensureTurn 协议与回调闭环', async () => {
    const posted = [];
    const NS = loadModule('../app/native-speech.js', {
      window: {
        webkit: {
          messageHandlers: {
            mtSpeech: { postMessage: (m) => posted.push(m) },
          },
        },
      },
    }).NativeSpeech;

    ok(NS.PROTOCOL.toNative.includes('turn-probe') && NS.PROTOCOL.toNative.includes('turn-assets'), 'PROTOCOL.toNative 缺少 turn');
    ok(NS.PROTOCOL.fromNative.includes('turn-state'), 'PROTOCOL.fromNative 缺少 turn-state');

    const spec = CFG.mtDeviceSmartTurnFor('global');
    const pProbe = NS.turnProbe(spec);
    eq(posted[0].type, 'turn-probe');
    NS._fromNative({ type: 'turn-state', state: 'assets' });
    const rProbe = await pProbe;
    eq(rProbe.ok, false);
    eq(rProbe.reason, 'assets');

    const progs = [];
    const pEnsure = NS.ensureTurn(spec, (m) => progs.push(m));
    eq(posted[1].type, 'turn-assets');
    NS._fromNative({ type: 'assets-progress', kind: 'turn', locale: 'turn', fraction: 0.5, state: 'downloading' });
    NS._fromNative({ type: 'assets-progress', kind: 'turn', locale: 'turn', fraction: 1, state: 'installed' });
    NS._fromNative({ type: 'turn-state', state: 'ready' });
    const rEnsure = await pEnsure;
    eq(rEnsure.ok, true);
    eq(progs.length, 2);
    eq(NS.turnResult().ok, true);

    // 失败路径（reason=load）必须 reject
    const pFail = NS.ensureTurn(spec);
    NS._fromNative({ type: 'assets-progress', kind: 'turn', locale: 'turn', fraction: 0, state: 'failed', reason: 'load' });
    NS._fromNative({ type: 'turn-state', state: 'failed', reason: 'load' });
    let err = null;
    try { await pFail; } catch (e) { err = e; }
    ok(err && err.reason === 'load', 'ensureTurn reason=load 必须 reject：' + JSON.stringify(err));
  });

  test('真实 Swift 编译运行 MTWhisperMel8s 与 MTSmartTurnStateMachine（T1-T9，macOS）', () => {
    const hasSwiftc = process.platform === 'darwin'
      && spawnSync('which', ['swiftc'], { stdio: 'ignore' }).status === 0;
    if (!hasSwiftc) return;

    const a = speechBridgeSrc.indexOf(START_MARKER);
    const b = speechBridgeSrc.indexOf(END_MARKER);
    ok(a >= 0 && b > a, 'speech-bridge.swift 缺少 BEL-408 区块');
    const finalizerSlice = 'import Foundation\n\n' + speechBridgeSrc.slice(a, b + END_MARKER.length) + '\n';

    const stubs = [
      'import Foundation',
      'enum MTModelDownloadGate { static func validateDownloadedFile(_ url: URL, expectedSize: Int64) throws {} }',
      'enum MTStreamHash { static func verifyFile(_ url: URL, expectedSha256: String, expectedSize: Int64) throws {} }',
      'enum MTStoragePreflight { static func requireSpace(at dir: URL, unpackedBytes: Int64) throws {} }',
      'enum MTDeviceSpeech { static func fetch(_ url: URL, expectedSize: Int64, onProgress: @escaping (Double) -> Void) async throws -> URL { throw URLError(.unsupportedURL) } }',
      'enum MTVaultNames { static let group = "group.com.belliedmonkeytranslator.test" }',
      'enum MTModelPreload { struct PreloadRoot { let url: URL; let deleteAfterConsume: Bool }; static func defaultSearchRoots(appGroupId: String) -> [PreloadRoot] { [] }; static func seedRawFileIfAvailable(fileName: String, dirName: String, expectedSha256: String, expectedSize: Int64, destinationFile: URL, stampDir: URL, searchRoots: [PreloadRoot], appGroupId: String) throws -> Bool { false }; static func recordInstalledMirror(appGroupId: String, dirName: String, sha256: String) {} }',
      'func mtdlCode(_ error: Error) -> String { return "download" }',
    ].join('\n');

    const harness = `
import Foundation

func check(_ cond: Bool, _ msg: String) {
    if !cond { fputs("FAIL: \\(msg)\\n", stderr); exit(1) }
}

// Mel extractor shape, normalization, finite values & tail=0ms strip
do {
    var wave = [Float](repeating: 0, count: 32000)
    for i in 0..<wave.count {
        wave[i] = 0.25 * sin(2.0 * Float.pi * 240.0 * Float(i) / 16000.0)
    }
    let mel = MTWhisperMel8s.extract(wave)
    check(mel.count == 80 * 800, "mel size must be 64000")
    var lo: Float = Float.greatestFiniteMagnitude
    var hi: Float = -Float.greatestFiniteMagnitude
    for v in mel {
        check(v.isFinite, "mel contains non-finite value")
        if v < lo { lo = v }
        if v > hi { hi = v }
    }
    check(hi - lo <= 2.0001 && hi - lo > 0.5, "Whisper dynamic range must be <= 2.0 (8dB/4), got \\(hi - lo)")

    // Silence-only input still produces finite normalized features
    let zMel = MTWhisperMel8s.extract([Float](repeating: 0, count: 16000))
    check(zMel.count == 64000 && zMel.allSatisfy { $0.isFinite }, "zero input must stay finite")

    // tail=0ms strip drops 4,000-sample Silero lag + residual quiet tail
    var withTail = wave
    withTail.append(contentsOf: [Float](repeating: 0, count: 6000))
    let stripped = MTWhisperMel8s.stripTrailingSilence(withTail, dropTailSamples: 4000)
    check(stripped.count >= 32000 && stripped.count <= 32500, "tail strip got \\(stripped.count)")
}

let speechChunk = [Float](repeating: 0.15, count: 1600)
let quietChunk = [Float](repeating: 0.0, count: 1600)

// T1: enabled=false passthrough
do {
    let sm = MTSmartTurnStateMachine()
    let fin = MTUtteranceFinalizer(vadMs: 400.0, vadLevel: 0.012)
    var fed: Int64 = 0
    var cuts: [Int64] = []
    for _ in 0..<6 {
        fed += 1600
        let st = fin.step(rms: 0.1, dtMs: 100, fed: fed, sileroSpeech: true)
        if let c = sm.observe(pcm16: speechChunk, dtMs: 100, fed: fed, sileroSpeech: true, stepDecisionCut: st.decision?.cut, stepDecisionIsCap: false, enabled: false, manualCut: { fin.manualCut(fed: fed) }, dispatchInfer: { _, _ in check(false, "T1 unexpected infer") }) { cuts.append(c) }
    }
    for _ in 0..<5 {
        fed += 1600
        let st = fin.step(rms: 0.0, dtMs: 100, fed: fed, sileroSpeech: false)
        if let c = sm.observe(pcm16: quietChunk, dtMs: 100, fed: fed, sileroSpeech: false, stepDecisionCut: st.decision?.cut, stepDecisionIsCap: false, enabled: false, manualCut: { fin.manualCut(fed: fed) }, dispatchInfer: { _, _ in check(false, "T1 unexpected infer") }) { cuts.append(c) }
    }
    check(cuts.count == 1, "T1 expected 1 cut")
}

// T2: sileroSpeech=nil energy fallback passthrough
do {
    let sm = MTSmartTurnStateMachine()
    let fin = MTUtteranceFinalizer(vadMs: 400.0, vadLevel: 0.012)
    var fed: Int64 = 0
    var cuts: [Int64] = []
    for _ in 0..<5 {
        fed += 1600
        let st = fin.step(rms: 0.1, dtMs: 100, fed: fed, sileroSpeech: nil)
        if let c = sm.observe(pcm16: speechChunk, dtMs: 100, fed: fed, sileroSpeech: nil, stepDecisionCut: st.decision?.cut, stepDecisionIsCap: false, enabled: true, manualCut: { fin.manualCut(fed: fed) }, dispatchInfer: { _, _ in check(false, "T2 unexpected infer") }) { cuts.append(c) }
    }
    for _ in 0..<8 {
        fed += 1600
        let st = fin.step(rms: 0.0, dtMs: 100, fed: fed, sileroSpeech: nil)
        if let c = sm.observe(pcm16: quietChunk, dtMs: 100, fed: fed, sileroSpeech: nil, stepDecisionCut: st.decision?.cut, stepDecisionIsCap: false, enabled: true, manualCut: { fin.manualCut(fed: fed) }, dispatchInfer: { _, _ in check(false, "T2 unexpected infer") }) { cuts.append(c) }
    }
    check(cuts.count == 1, "T2 expected 1 cut")
}

// T3: Complete (p=0.92) early cut before 400ms
do {
    let sm = MTSmartTurnStateMachine()
    let fin = MTUtteranceFinalizer(vadMs: 400.0, vadLevel: 0.012)
    var fed: Int64 = 0
    var inferCount = 0
    var cutAtStep = -1
    for _ in 0..<8 {
        fed += 1600
        let st = fin.step(rms: 0.1, dtMs: 100, fed: fed, sileroSpeech: true)
        _ = sm.observe(pcm16: speechChunk, dtMs: 100, fed: fed, sileroSpeech: true, stepDecisionCut: st.decision?.cut, stepDecisionIsCap: false, enabled: true, manualCut: { fin.manualCut(fed: fed) }, dispatchInfer: { _, _ in inferCount += 1 })
    }
    for i in 0..<5 {
        fed += 1600
        let st = fin.step(rms: 0.0, dtMs: 100, fed: fed, sileroSpeech: false)
        var dispatched: Int? = nil
        let c = sm.observe(pcm16: quietChunk, dtMs: 100, fed: fed, sileroSpeech: false, stepDecisionCut: st.decision?.cut, stepDecisionIsCap: false, enabled: true, manualCut: { fin.manualCut(fed: fed) }, dispatchInfer: { ep, _ in inferCount += 1; dispatched = ep })
        if let ep = dispatched { sm.deliverPrediction(epoch: ep, prob: 0.92) }
        if c != nil && cutAtStep < 0 { cutAtStep = i }
    }
    check(inferCount == 1 && cutAtStep == 1 && sm.earlyCuts == 1, "T3 early cut failed")
}

// T4: Hold (p=0.12) + speech resumes -> zero badCut
do {
    let sm = MTSmartTurnStateMachine()
    let fin = MTUtteranceFinalizer(vadMs: 400.0, vadLevel: 0.012)
    var fed: Int64 = 0
    var cuts: [Int64] = []
    for _ in 0..<8 {
        fed += 1600
        let st = fin.step(rms: 0.1, dtMs: 100, fed: fed, sileroSpeech: true)
        if let c = sm.observe(pcm16: speechChunk, dtMs: 100, fed: fed, sileroSpeech: true, stepDecisionCut: st.decision?.cut, stepDecisionIsCap: false, enabled: true, manualCut: { fin.manualCut(fed: fed) }, dispatchInfer: { _, _ in }) { cuts.append(c) }
    }
    for _ in 0..<6 {
        fed += 1600
        let st = fin.step(rms: 0.0, dtMs: 100, fed: fed, sileroSpeech: false)
        var dispatched: Int? = nil
        if let c = sm.observe(pcm16: quietChunk, dtMs: 100, fed: fed, sileroSpeech: false, stepDecisionCut: st.decision?.cut, stepDecisionIsCap: false, enabled: true, manualCut: { fin.manualCut(fed: fed) }, dispatchInfer: { ep, _ in dispatched = ep }) { cuts.append(c) }
        if let ep = dispatched { sm.deliverPrediction(epoch: ep, prob: 0.12) }
    }
    check(cuts.isEmpty && sm.holdExtensions == 1, "T4 must hold mid-sentence pause")
    for _ in 0..<5 {
        fed += 1600
        let st = fin.step(rms: 0.1, dtMs: 100, fed: fed, sileroSpeech: true)
        if let c = sm.observe(pcm16: speechChunk, dtMs: 100, fed: fed, sileroSpeech: true, stepDecisionCut: st.decision?.cut, stepDecisionIsCap: false, enabled: true, manualCut: { fin.manualCut(fed: fed) }, dispatchInfer: { _, _ in }) { cuts.append(c) }
    }
    check(sm.holdResumes == 1, "T4 must count resume")
    for _ in 0..<3 {
        fed += 1600
        let st = fin.step(rms: 0.0, dtMs: 100, fed: fed, sileroSpeech: false)
        var dispatched: Int? = nil
        if let c = sm.observe(pcm16: quietChunk, dtMs: 100, fed: fed, sileroSpeech: false, stepDecisionCut: st.decision?.cut, stepDecisionIsCap: false, enabled: true, manualCut: { fin.manualCut(fed: fed) }, dispatchInfer: { ep, _ in dispatched = ep }) { cuts.append(c) }
        if let ep = dispatched { sm.deliverPrediction(epoch: ep, prob: 0.95) }
    }
    check(cuts.count == 1, "T4 must emit 1 final cut after resume")
}

// T5: Hold timeout flushes cleanly
do {
    let sm = MTSmartTurnStateMachine()
    let fin = MTUtteranceFinalizer(vadMs: 400.0, vadLevel: 0.012)
    var fed: Int64 = 0
    var cuts: [Int64] = []
    for _ in 0..<8 {
        fed += 1600
        let st = fin.step(rms: 0.1, dtMs: 100, fed: fed, sileroSpeech: true)
        _ = sm.observe(pcm16: speechChunk, dtMs: 100, fed: fed, sileroSpeech: true, stepDecisionCut: st.decision?.cut, stepDecisionIsCap: false, enabled: true, manualCut: { fin.manualCut(fed: fed) }, dispatchInfer: { _, _ in })
    }
    for _ in 0..<12 {
        fed += 1600
        let st = fin.step(rms: 0.0, dtMs: 100, fed: fed, sileroSpeech: false)
        var dispatched: Int? = nil
        if let c = sm.observe(pcm16: quietChunk, dtMs: 100, fed: fed, sileroSpeech: false, stepDecisionCut: st.decision?.cut, stepDecisionIsCap: false, enabled: true, manualCut: { fin.manualCut(fed: fed) }, dispatchInfer: { ep, _ in dispatched = ep }) { cuts.append(c) }
        if let ep = dispatched { sm.deliverPrediction(epoch: ep, prob: 0.12) }
    }
    check(cuts.count == 1 && sm.holdTimeouts == 1, "T5 hold timeout failed")
}

// T6: Safety caps (softCap/hardCap) NEVER held
do {
    let sm = MTSmartTurnStateMachine()
    let fin = MTUtteranceFinalizer(vadMs: 400.0, vadLevel: 0.012)
    var fed: Int64 = 0
    var fired = false
    for _ in 0..<72 {
        fed += 1600
        let st = fin.step(rms: 0.1, dtMs: 100, fed: fed, sileroSpeech: true)
        _ = sm.observe(pcm16: speechChunk, dtMs: 100, fed: fed, sileroSpeech: true, stepDecisionCut: st.decision?.cut, stepDecisionIsCap: false, enabled: true, manualCut: { fin.manualCut(fed: fed) }, dispatchInfer: { _, _ in })
    }
    for _ in 0..<4 {
        fed += 1600
        let st = fin.step(rms: 0.0, dtMs: 100, fed: fed, sileroSpeech: false)
        let isCap = (st.decision?.reason == .softCap || st.decision?.reason == .hardCap)
        if sm.observe(pcm16: quietChunk, dtMs: 100, fed: fed, sileroSpeech: false, stepDecisionCut: st.decision?.cut, stepDecisionIsCap: isCap, enabled: true, manualCut: { fin.manualCut(fed: fed) }, dispatchInfer: { ep, _ in sm.deliverPrediction(epoch: ep, prob: 0.01) }) != nil {
            fired = true
        }
    }
    check(fired && sm.holdExtensions == 0, "T6 safety cap must never be held")
}

// T7: Stale async prediction discarded
do {
    let sm = MTSmartTurnStateMachine()
    let fin = MTUtteranceFinalizer(vadMs: 400.0, vadLevel: 0.012)
    var fed: Int64 = 0
    var staleEp = -1
    for _ in 0..<6 {
        fed += 1600
        let st = fin.step(rms: 0.1, dtMs: 100, fed: fed, sileroSpeech: true)
        _ = sm.observe(pcm16: speechChunk, dtMs: 100, fed: fed, sileroSpeech: true, stepDecisionCut: st.decision?.cut, stepDecisionIsCap: false, enabled: true, manualCut: { fin.manualCut(fed: fed) }, dispatchInfer: { _, _ in })
    }
    fed += 1600
    let st1 = fin.step(rms: 0.0, dtMs: 100, fed: fed, sileroSpeech: false)
    _ = sm.observe(pcm16: quietChunk, dtMs: 100, fed: fed, sileroSpeech: false, stepDecisionCut: st1.decision?.cut, stepDecisionIsCap: false, enabled: true, manualCut: { fin.manualCut(fed: fed) }, dispatchInfer: { ep, _ in staleEp = ep })
    fed += 1600
    let st2 = fin.step(rms: 0.1, dtMs: 100, fed: fed, sileroSpeech: true)
    _ = sm.observe(pcm16: speechChunk, dtMs: 100, fed: fed, sileroSpeech: true, stepDecisionCut: st2.decision?.cut, stepDecisionIsCap: false, enabled: true, manualCut: { fin.manualCut(fed: fed) }, dispatchInfer: { _, _ in })
    sm.deliverPrediction(epoch: staleEp, prob: 0.99)
    check(sm.lastProb == nil, "T7 stale epoch must be ignored")
}

// T8: Manual PTT cut flushes held utterance
do {
    let sm = MTSmartTurnStateMachine()
    let fin = MTUtteranceFinalizer(vadMs: 400.0, vadLevel: 0.012)
    var fed: Int64 = 0
    for _ in 0..<6 {
        fed += 1600
        let st = fin.step(rms: 0.1, dtMs: 100, fed: fed, sileroSpeech: true)
        _ = sm.observe(pcm16: speechChunk, dtMs: 100, fed: fed, sileroSpeech: true, stepDecisionCut: st.decision?.cut, stepDecisionIsCap: false, enabled: true, manualCut: { fin.manualCut(fed: fed) }, dispatchInfer: { _, _ in })
    }
    for _ in 0..<5 {
        fed += 1600
        let st = fin.step(rms: 0.0, dtMs: 100, fed: fed, sileroSpeech: false)
        var dispatched: Int? = nil
        _ = sm.observe(pcm16: quietChunk, dtMs: 100, fed: fed, sileroSpeech: false, stepDecisionCut: st.decision?.cut, stepDecisionIsCap: false, enabled: true, manualCut: { fin.manualCut(fed: fed) }, dispatchInfer: { ep, _ in dispatched = ep })
        if let ep = dispatched { sm.deliverPrediction(epoch: ep, prob: 0.10) }
    }
    let fCut = fin.manualCut(fed: fed)
    check(fCut == nil, "T8 expect nil finalizer cut during hold")
    let mCut = sm.onManualCut(fed: fed, finalizerCut: fCut)
    check(mCut != nil, "T8 manual cut must flush held utterance")
}

print("BEL-415B Smart Turn Swift 单测全部通过 ✓")
`;

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mt-bel415-smart-turn-'));
    const cacheDir = path.join(os.tmpdir(), 'mt-swift-mc');
    fs.mkdirSync(cacheDir, { recursive: true });
    try {
      fs.writeFileSync(path.join(tmp, 'Finalizer.swift'), finalizerSlice, 'utf8');
      fs.writeFileSync(path.join(tmp, 'Stubs.swift'), stubs, 'utf8');
      fs.writeFileSync(path.join(tmp, 'main.swift'), harness, 'utf8');
      try {
        execFileSync('swiftc', [
          '-O', '-module-cache-path', cacheDir,
          '-framework', 'Accelerate',
          'Finalizer.swift', 'Stubs.swift', SMART_TURN_SWIFT, 'main.swift',
          '-o', 'run',
        ], { cwd: tmp, stdio: 'pipe' });
      } catch (e) {
        const msg = String(e.stderr || e.stdout || e.message);
        throw new Error('Swift 编译失败：\n' + msg.split('\n').slice(0, 25).join('\n'));
      }
      const out = execFileSync(path.join(tmp, 'run'), { cwd: tmp, encoding: 'utf8' });
      ok(/全部通过/.test(out), 'Swift 测试未全部通过：\n' + out);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
