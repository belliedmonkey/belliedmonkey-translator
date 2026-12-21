// app/native/smart-turn.swift — BEL-415B 端侧全 12 语语义轮次检测控制器（domain-design §2.4 Rule 11）
//
// 复用已静态链接的 vendored `onnxruntime.framework`（`import onnxruntime`，零新二进制），
// 在 `Silero VAD v5` + `BEL-408 MTUtteranceFinalizer` 之上叠挂非阻塞语义 End-of-Turn 状态机：
//   1. `MTWhisperMel8s`：使用 `Accelerate/vDSP` 计算精确 Whisper 80-mel 特征
//      （8 s 左补零右对齐、强制 `do_normalize=True`、`tail=0ms` 剥离尾静音）。
//   2. `MTSmartTurnOrtSession`：直推 `smart-turn-v3.2-bm12.int8.onnx`（9.80 MB，BSD-2-Clause，
//      2 线程 ~23 ms），在独立后台串行队列执行，绝不阻塞音频 tap 线程。
//   3. `MTSmartTurnStateMachine`：
//      - `Silero VAD v5` 250 ms 静默落沿处触发一次异步判别；
//      - 完句（`p >= 0.50`）提前收口省约 350 ms；
//      - 句中停顿/犹豫（`p < 0.50`）抑制 `.pause` 切点并延窗至 1,000 ms（总静默 1,250 ms）防 `badCut`；
//      - 绝不越过 `7 s` 软上限 / `12 s` 硬上限（PIT-61）；
//      - 模型未安装 / 未加载 / 内存告警释放 / 能量兜底时零开销透传，100% 保留 `BEL-408` 既有行为。
//
// 同 speech-bridge.swift：由 scripts/sync-app-assets.js 整块贴进 ViewController.swift。
// 零用户文案纪律：不输出任何面向用户的自然语言，所有状态码均为协议 id。

import Foundation
import Accelerate
import CryptoKit
#if os(iOS)
import UIKit
#endif
#if canImport(onnxruntime)
import onnxruntime
#endif

// MARK: - 1. Exact Whisper 80-Mel Feature Extractor (8 s, do_normalize=True, tail=0ms)

enum MTWhisperMel8s {
    static let sampleRate = 16_000
    static let maxSamples = 8 * sampleRate   // 128,000
    static let nFFT = 400
    static let hopLength = 160
    static let nFrames = 800
    static let nBins = nFFT / 2 + 1          // 201
    static let nMels = 80

    private final class Tables {
        let cosW: [Float]   // [400, 201] row-major, fused periodic Hann window
        let sinW: [Float]   // [400, 201] row-major, fused periodic Hann window (-sin)
        let melFB: [Float]  // [80, 201]  row-major, Slaney scale 0..8000 Hz

        init() {
            var hann = [Double](repeating: 0, count: nFFT)
            for n in 0..<nFFT {
                hann[n] = 0.5 - 0.5 * cos(2.0 * Double.pi * Double(n) / Double(nFFT))
            }
            var c = [Float](repeating: 0, count: nFFT * nBins)
            var s = [Float](repeating: 0, count: nFFT * nBins)
            let twoPiOverN = 2.0 * Double.pi / Double(nFFT)
            for n in 0..<nFFT {
                let w = hann[n]
                let row = n * nBins
                for k in 0..<nBins {
                    let ang = twoPiOverN * Double(k * n)
                    c[row + k] = Float(w * cos(ang))
                    s[row + k] = Float(-w * sin(ang))
                }
            }
            self.cosW = c
            self.sinW = s
            self.melFB = Tables.buildSlaneyMelFB()
        }

        private static func hzToMelSlaney(_ f: Double) -> Double {
            let fSp = 200.0 / 3.0
            let minLogHz = 1000.0
            if f >= minLogHz {
                return (minLogHz / fSp) + log(f / minLogHz) / (log(6.4) / 27.0)
            }
            return f / fSp
        }

        private static func melToHzSlaney(_ m: Double) -> Double {
            let fSp = 200.0 / 3.0
            let minLogHz = 1000.0
            let minLogMel = minLogHz / fSp
            if m >= minLogMel {
                return minLogHz * exp((log(6.4) / 27.0) * (m - minLogMel))
            }
            return m * fSp
        }

        private static func buildSlaneyMelFB() -> [Float] {
            var allFreqs = [Double](repeating: 0, count: nBins)
            let nyquist = Double(sampleRate) / 2.0
            for k in 0..<nBins {
                allFreqs[k] = nyquist * Double(k) / Double(nBins - 1)
            }
            let mMin = hzToMelSlaney(0.0)
            let mMax = hzToMelSlaney(nyquist)
            var fPts = [Double](repeating: 0, count: nMels + 2)
            for i in 0..<(nMels + 2) {
                let m = mMin + (mMax - mMin) * Double(i) / Double(nMels + 1)
                fPts[i] = melToHzSlaney(m)
            }
            var fb = [Float](repeating: 0, count: nMels * nBins)
            for m in 0..<nMels {
                let fLeft = fPts[m]
                let fCenter = fPts[m + 1]
                let fRight = fPts[m + 2]
                let dLeft = fCenter - fLeft
                let dRight = fRight - fCenter
                let enorm = 2.0 / (fRight - fLeft)
                let row = m * nBins
                for k in 0..<nBins {
                    let fk = allFreqs[k]
                    let lower = (fk - fLeft) / dLeft
                    let upper = (fRight - fk) / dRight
                    let val = max(0.0, min(lower, upper)) * enorm
                    fb[row + k] = Float(val)
                }
            }
            return fb
        }
    }

    private static let tables = Tables()

    /// Strips trailing silence to uphold Smart Turn's mandatory `tail=0ms` contract.
    /// When `dropTailSamples > 0` (e.g. 4,000 samples for Silero's 250 ms `minSilenceDuration`),
    /// removes that fixed VAD lag first, then trims up to `maxExtraTrim` residual quiet tail
    /// while preserving `padSamples` (20 ms) of natural release.
    static func stripTrailingSilence(
        _ audio: [Float],
        dropTailSamples: Int = 0,
        maxExtraTrim: Int = 3_200,
        padSamples: Int = 320
    ) -> [Float] {
        guard !audio.isEmpty else { return [] }
        var end = audio.count
        if dropTailSamples > 0 && end > dropTailSamples + 3_200 {
            end -= dropTailSamples
        }
        var peak: Float = 0
        for i in 0..<end {
            let a = abs(audio[i])
            if a > peak { peak = a }
        }
        guard peak > 1e-6 else { return Array(audio.prefix(end)) }
        let thr = max(Float(0.008), peak * 0.05)
        let floorIdx = max(0, end - maxExtraTrim)
        var lastActive = end - 1
        while lastActive > floorIdx && abs(audio[lastActive]) <= thr {
            lastActive -= 1
        }
        let trimmedEnd = min(end, max(1, lastActive + 1 + padSamples))
        return Array(audio.prefix(trimmedEnd))
    }

    /// Computes `[80, 800]` float32 Whisper log-mel features matching
    /// `WhisperFeatureExtractor(chunk_length=8, do_normalize=True)`.
    static func extract(_ audio: [Float]) -> [Float] {
        let t = tables
        // 1. Right-align into 8 s buffer (left zero-padded if shorter; tail 8 s if longer).
        var x = [Float](repeating: 0, count: maxSamples)
        if audio.count >= maxSamples {
            let start = audio.count - maxSamples
            for i in 0..<maxSamples { x[i] = audio[start + i] }
        } else if !audio.isEmpty {
            let offset = maxSamples - audio.count
            for i in 0..<audio.count { x[offset + i] = audio[i] }
        }

        // 2. Mandatory `do_normalize = True` over all 128,000 samples (Double accumulators).
        var sum = 0.0
        for i in 0..<maxSamples { sum += Double(x[i]) }
        let mean = sum / Double(maxSamples)
        var varSum = 0.0
        for i in 0..<maxSamples {
            let d = Double(x[i]) - mean
            varSum += d * d
        }
        let invStd = 1.0 / sqrt(varSum / Double(maxSamples) + 1e-7)
        for i in 0..<maxSamples {
            x[i] = Float((Double(x[i]) - mean) * invStd)
        }

        // 3. Reflect pad (200, 200) -> 128,400 samples (exact numpy mode="reflect").
        let pad = nFFT / 2   // 200
        let paddedLen = maxSamples + 2 * pad
        var xp = [Float](repeating: 0, count: paddedLen)
        for k in 0..<pad {
            xp[k] = x[pad - k]
        }
        xp.withUnsafeMutableBufferPointer { dst in
            x.withUnsafeBufferPointer { src in
                dst.baseAddress!.advanced(by: pad).update(from: src.baseAddress!, count: maxSamples)
            }
        }
        let lastIdx = maxSamples - 2
        for k in 0..<pad {
            xp[pad + maxSamples + k] = x[lastIdx - k]
        }

        // 4. Pack 800 frames x 400 samples (hop = 160).
        var frames = [Float](repeating: 0, count: nFrames * nFFT)
        frames.withUnsafeMutableBufferPointer { dst in
            xp.withUnsafeBufferPointer { src in
                let dstBase = dst.baseAddress!
                let srcBase = src.baseAddress!
                for f in 0..<nFrames {
                    dstBase.advanced(by: f * nFFT).update(from: srcBase.advanced(by: f * hopLength), count: nFFT)
                }
            }
        }

        // 5. Exact 400-point real DFT via fused Hann-DFT vDSP_mmul: [800, 400] x [400, 201].
        let specCount = nFrames * nBins
        var re = [Float](repeating: 0, count: specCount)
        var im = [Float](repeating: 0, count: specCount)
        vDSP_mmul(frames, 1, t.cosW, 1, &re, 1, vDSP_Length(nFrames), vDSP_Length(nBins), vDSP_Length(nFFT))
        vDSP_mmul(frames, 1, t.sinW, 1, &im, 1, vDSP_Length(nFrames), vDSP_Length(nBins), vDSP_Length(nFFT))

        // Power spectrum: re^2 + im^2 -> [800, 201], transpose -> [201, 800].
        var reSq = [Float](repeating: 0, count: specCount)
        var imSq = [Float](repeating: 0, count: specCount)
        var mag2 = [Float](repeating: 0, count: specCount)
        vDSP_vsq(re, 1, &reSq, 1, vDSP_Length(specCount))
        vDSP_vsq(im, 1, &imSq, 1, vDSP_Length(specCount))
        vDSP_vadd(reSq, 1, imSq, 1, &mag2, 1, vDSP_Length(specCount))

        var mag2T = [Float](repeating: 0, count: specCount)
        vDSP_mtrans(mag2, 1, &mag2T, 1, vDSP_Length(nBins), vDSP_Length(nFrames))

        // 6. Mel projection: [80, 201] x [201, 800] -> [80, 800].
        let melCount = nMels * nFrames
        var mel = [Float](repeating: 0, count: melCount)
        vDSP_mmul(t.melFB, 1, mag2T, 1, &mel, 1, vDSP_Length(nMels), vDSP_Length(nFrames), vDSP_Length(nBins))

        // 7. log10(max(mel, 1e-10)), dynamic range clamp (max - 8.0), scale (lm + 4.0) / 4.0.
        var maxLog: Float = -Float.greatestFiniteMagnitude
        for i in 0..<melCount {
            let v = log10f(max(mel[i], 1e-10))
            mel[i] = v
            if v > maxLog { maxLog = v }
        }
        let minLog = maxLog - 8.0
        for i in 0..<melCount {
            let clamped = mel[i] < minLog ? minLog : mel[i]
            mel[i] = (clamped + 4.0) * 0.25
        }
        return mel
    }
}

// MARK: - 2. Direct ONNX Runtime Runner (reuses vendored onnxruntime.framework)

#if canImport(onnxruntime)
final class MTSmartTurnOrtSession {
    private let api: UnsafePointer<OrtApi>
    private let env: OpaquePointer
    private let memInfo: OpaquePointer
    private let session: OpaquePointer
    private let inputName: String
    private let outputName: String
    private let runLock = NSLock()

    init?(modelPath: String, intraThreads: Int32 = 2) {
        guard let base = OrtGetApiBase(),
              let getApi = base.pointee.GetApi,
              let apiPtr = getApi(UInt32(ORT_API_VERSION)) else { return nil }
        let a = apiPtr.pointee

        func ok(_ st: OpaquePointer?) -> Bool {
            if let st { a.ReleaseStatus?(st); return false }
            return true
        }

        var envPtr: OpaquePointer? = nil
        guard ok(a.CreateEnv?(ORT_LOGGING_LEVEL_WARNING, "mt_smart_turn", &envPtr)), let e = envPtr else {
            return nil
        }
        var memPtr: OpaquePointer? = nil
        guard ok(a.CreateCpuMemoryInfo?(OrtArenaAllocator, OrtMemTypeDefault, &memPtr)), let m = memPtr else {
            a.ReleaseEnv?(e)
            return nil
        }
        var optsPtr: OpaquePointer? = nil
        guard ok(a.CreateSessionOptions?(&optsPtr)), let opts = optsPtr else {
            a.ReleaseMemoryInfo?(m); a.ReleaseEnv?(e)
            return nil
        }
        defer { a.ReleaseSessionOptions?(opts) }
        _ = ok(a.SetIntraOpNumThreads?(opts, intraThreads))
        _ = ok(a.SetInterOpNumThreads?(opts, 1))
        _ = ok(a.SetSessionGraphOptimizationLevel?(opts, ORT_ENABLE_ALL))

        var sessPtr: OpaquePointer? = nil
        let created = modelPath.withCString { cPath in
            ok(a.CreateSession?(e, cPath, opts, &sessPtr))
        }
        guard created, let s = sessPtr else {
            a.ReleaseMemoryInfo?(m); a.ReleaseEnv?(e)
            return nil
        }

        var allocPtr: UnsafeMutablePointer<OrtAllocator>? = nil
        guard ok(a.GetAllocatorWithDefaultOptions?(&allocPtr)), let alloc = allocPtr else {
            a.ReleaseSession?(s); a.ReleaseMemoryInfo?(m); a.ReleaseEnv?(e)
            return nil
        }

        var inC: UnsafeMutablePointer<CChar>? = nil
        var outC: UnsafeMutablePointer<CChar>? = nil
        guard ok(a.SessionGetInputName?(s, 0, alloc, &inC)), let ic = inC,
              ok(a.SessionGetOutputName?(s, 0, alloc, &outC)), let oc = outC else {
            if let ic = inC { _ = ok(a.AllocatorFree?(alloc, ic)) }
            if let oc = outC { _ = ok(a.AllocatorFree?(alloc, oc)) }
            a.ReleaseSession?(s); a.ReleaseMemoryInfo?(m); a.ReleaseEnv?(e)
            return nil
        }
        let inName = String(cString: ic)
        let outName = String(cString: oc)
        _ = ok(a.AllocatorFree?(alloc, ic))
        _ = ok(a.AllocatorFree?(alloc, oc))

        self.api = apiPtr
        self.env = e
        self.memInfo = m
        self.session = s
        self.inputName = inName
        self.outputName = outName
    }

    deinit {
        api.pointee.ReleaseSession?(session)
        api.pointee.ReleaseMemoryInfo?(memInfo)
        api.pointee.ReleaseEnv?(env)
    }

    /// Runs `smart-turn-v3.2-bm12.int8.onnx` on `[80, 800]` Whisper log-mel features
    /// and returns completion probability in `[0, 1]`.
    func predict(features: [Float]) -> Float? {
        guard features.count == MTWhisperMel8s.nMels * MTWhisperMel8s.nFrames else { return nil }
        runLock.lock()
        defer { runLock.unlock() }
        let a = api.pointee
        func ok(_ st: OpaquePointer?) -> Bool {
            if let st { a.ReleaseStatus?(st); return false }
            return true
        }
        var mutableFeats = features
        let dims: [Int64] = [1, Int64(MTWhisperMel8s.nMels), Int64(MTWhisperMel8s.nFrames)]
        var inTensor: OpaquePointer? = nil
        let byteLen = mutableFeats.count * MemoryLayout<Float>.size
        let created = mutableFeats.withUnsafeMutableBytes { raw in
            dims.withUnsafeBufferPointer { dPtr in
                ok(a.CreateTensorWithDataAsOrtValue?(
                    memInfo,
                    raw.baseAddress,
                    byteLen,
                    dPtr.baseAddress,
                    3,
                    ONNX_TENSOR_ELEMENT_DATA_TYPE_FLOAT,
                    &inTensor
                ))
            }
        }
        guard created, let inVal = inTensor else { return nil }
        defer { a.ReleaseValue?(inVal) }

        var outTensor: OpaquePointer? = nil
        let ran: Bool = inputName.withCString { cIn in
            outputName.withCString { cOut in
                let inNames: [UnsafePointer<CChar>?] = [cIn]
                let outNames: [UnsafePointer<CChar>?] = [cOut]
                let inVals: [OpaquePointer?] = [inVal]
                return inNames.withUnsafeBufferPointer { inNP in
                    outNames.withUnsafeBufferPointer { outNP in
                        inVals.withUnsafeBufferPointer { inVP in
                            ok(a.Run?(
                                session,
                                nil,
                                inNP.baseAddress,
                                inVP.baseAddress,
                                1,
                                outNP.baseAddress,
                                1,
                                &outTensor
                            ))
                        }
                    }
                }
            }
        }
        guard ran, let outVal = outTensor else { return nil }
        defer { a.ReleaseValue?(outVal) }

        var dataPtr: UnsafeMutableRawPointer? = nil
        guard ok(a.GetTensorMutableData?(outVal, &dataPtr)), let ptr = dataPtr else { return nil }
        let prob = ptr.assumingMemoryBound(to: Float.self).pointee
        guard prob.isFinite else { return nil }
        return max(0.0, min(1.0, prob))
    }

    func predictAudio(_ activeSpeech16k: [Float]) -> Float? {
        let feats = MTWhisperMel8s.extract(activeSpeech16k)
        return predict(features: feats)
    }
}
#endif

// MARK: - 3. Pure Dynamic EOT State Machine (layer above BEL-408 MTUtteranceFinalizer)

enum MTSmartTurnVerdict: Equatable {
    case none
    case pending(epoch: Int)
    case complete(epoch: Int, prob: Float)
    case hold(epoch: Int, prob: Float)
}

final class MTSmartTurnStateMachine {
    struct Config {
        var threshold: Float = 0.50
        var minSpeechMs: Double = 300.0
        var vadSilenceTailSamples: Int = 4_000   // 250 ms Silero minSilenceDuration
        var holdExtraMs: Double = 600.0          // 400 ms + 600 ms = 1,000 ms post-Silero (1,250 ms total)
        var maxHoldUtterMs: Double = 7_000.0     // Never hold past BEL-408 7 s soft cap
        var maxBufferSamples: Int = MTWhisperMel8s.maxSamples + 4_800
    }

    let config: Config
    private let lock = NSLock()
    private var ring: [Float] = []
    private var prevSileroSpeech = false
    private var activeSpeechMs: Double = 0
    private var totalUtterMs: Double = 0
    private var hasSpeech = false
    private var epoch = 0
    private var verdict: MTSmartTurnVerdict = .none
    private var holding = false
    private var holdElapsedMs: Double = 0
    private var heldCut: Int64 = 0
    private var lastEmittedCut: Int64 = 0

    // Counters for diagnostics & tests (zero text/content).
    private(set) var earlyCuts = 0
    private(set) var holdExtensions = 0
    private(set) var holdResumes = 0
    private(set) var holdTimeouts = 0
    private(set) var lastProb: Float? = nil

    init(config: Config = Config()) {
        self.config = config
    }

    func resetUtterance() {
        lock.lock(); defer { lock.unlock() }
        clearUtteranceLocked(bumpEpoch: true)
    }

    func resetSession() {
        lock.lock(); defer { lock.unlock() }
        clearUtteranceLocked(bumpEpoch: true)
        lastEmittedCut = 0
        earlyCuts = 0
        holdExtensions = 0
        holdResumes = 0
        holdTimeouts = 0
        lastProb = nil
    }

    private func clearUtteranceLocked(bumpEpoch: Bool) {
        ring.removeAll(keepingCapacity: true)
        prevSileroSpeech = false
        activeSpeechMs = 0
        totalUtterMs = 0
        hasSpeech = false
        holding = false
        holdElapsedMs = 0
        heldCut = 0
        verdict = .none
        if bumpEpoch { epoch += 1 }
    }

    /// Delivers an async ORT prediction for `predEpoch`. Stale epochs are ignored.
    func deliverPrediction(epoch predEpoch: Int, prob: Float) {
        lock.lock(); defer { lock.unlock() }
        guard predEpoch == epoch else { return }
        lastProb = prob
        if prob >= config.threshold {
            verdict = .complete(epoch: predEpoch, prob: prob)
        } else {
            verdict = .hold(epoch: predEpoch, prob: prob)
        }
    }

    /// Evaluates one audio step layered cleanly on top of `BEL-408 MTUtteranceFinalizer`.
    /// Returns the cut position (`Int64`) to finalize, or `nil` to keep listening.
    /// When `enabled == false` or `sileroSpeech == nil`, passes `stepDecisionCut` through verbatim.
    func observe(
        pcm16: [Float]?,
        dtMs: Double,
        fed: Int64,
        sileroSpeech: Bool?,
        stepDecisionCut: Int64?,
        stepDecisionIsCap: Bool,
        enabled: Bool,
        manualCut: () -> Int64?,
        dispatchInfer: (_ epoch: Int, _ activeSpeech16k: [Float]) -> Void
    ) -> Int64? {
        lock.lock()
        guard enabled, let silero = sileroSpeech else {
            let passthrough = stepDecisionCut
            if let c = passthrough, c > lastEmittedCut { lastEmittedCut = c }
            clearUtteranceLocked(bumpEpoch: true)
            lock.unlock()
            return passthrough
        }

        // 1. Track speech ring buffer and hold cancellation on speech resumption.
        if let pcm = pcm16, !pcm.isEmpty {
            if silero || hasSpeech {
                ring.append(contentsOf: pcm)
                if ring.count > config.maxBufferSamples {
                    ring.removeFirst(ring.count - config.maxBufferSamples)
                }
            }
        }

        var inferJob: (Int, [Float])? = nil

        if silero {
            if holding {
                // Speaker resumed within mid-sentence hold window -> cancel held pause cut!
                holding = false
                holdElapsedMs = 0
                heldCut = 0
                holdResumes += 1
            }
            if case .pending = verdict { epoch += 1; verdict = .none }
            else if case .complete = verdict { epoch += 1; verdict = .none }
            else if case .hold = verdict { epoch += 1; verdict = .none }

            hasSpeech = true
            activeSpeechMs += dtMs
            totalUtterMs += dtMs
        } else {
            if hasSpeech {
                totalUtterMs += dtMs
            }
            // Falling edge of Silero VAD (after Silero's 250 ms minSilenceDuration):
            // trigger exactly one async Smart Turn inference for this pause.
            if prevSileroSpeech && hasSpeech && activeSpeechMs >= config.minSpeechMs && totalUtterMs < config.maxHoldUtterMs {
                epoch += 1
                let myEpoch = epoch
                verdict = .pending(epoch: myEpoch)
                let activeAudio = MTWhisperMel8s.stripTrailingSilence(
                    ring,
                    dropTailSamples: config.vadSilenceTailSamples
                )
                if activeAudio.count >= 3_200 {
                    inferJob = (myEpoch, activeAudio)
                } else {
                    verdict = .none
                }
            }
        }
        prevSileroSpeech = silero

        // 2. Unconditional safety caps (7 s softCap / 12 s hardCap): NEVER hold.
        if let cut = stepDecisionCut, stepDecisionIsCap {
            clearUtteranceLocked(bumpEpoch: true)
            if cut > lastEmittedCut { lastEmittedCut = cut }
            lock.unlock()
            if let (ep, audio) = inferJob { _ = (ep, audio) } // do not dispatch on cap cut
            return cut
        }

        // 3. Early finalize when Smart Turn confirmed complete (p >= 0.50) before finalizer's 400 ms pause.
        if !silero && hasSpeech && stepDecisionCut == nil {
            if case .complete = verdict {
                lock.unlock()
                let early = manualCut()
                lock.lock()
                if let c = early, c > lastEmittedCut {
                    lastEmittedCut = c
                    earlyCuts += 1
                    clearUtteranceLocked(bumpEpoch: true)
                    lock.unlock()
                    return c
                }
            }
        }

        // 4. Handle active hold timeout when speaker stays silent after finalizer suppressed `.pause`.
        if holding && !silero {
            holdElapsedMs += dtMs
            if holdElapsedMs >= config.holdExtraMs || totalUtterMs >= config.maxHoldUtterMs {
                let candidate = max(heldCut, fed > 1 ? fed - 1 : fed)
                let cut = candidate > lastEmittedCut ? candidate : nil
                if let c = cut {
                    lastEmittedCut = c
                    holdTimeouts += 1
                }
                clearUtteranceLocked(bumpEpoch: true)
                lock.unlock()
                return cut
            }
        }

        // 5. Handle `finalizer.step()` `.pause` decision at quietMs == 400 ms.
        if let cut = stepDecisionCut {
            if case .hold = verdict, totalUtterMs < config.maxHoldUtterMs {
                holding = true
                holdElapsedMs = 0
                heldCut = cut
                holdExtensions += 1
                lock.unlock()
                if let (ep, audio) = inferJob { dispatchInfer(ep, audio) }
                return nil
            }
            clearUtteranceLocked(bumpEpoch: true)
            if cut > lastEmittedCut { lastEmittedCut = cut }
            lock.unlock()
            return cut
        }

        lock.unlock()
        if let (ep, audio) = inferJob {
            dispatchInfer(ep, audio)
        }
        return nil
    }

    /// Manual cut (PTT release): flushes any held utterance even if `finalizer.manualCut` returned nil.
    func onManualCut(fed: Int64, finalizerCut: Int64?) -> Int64? {
        lock.lock(); defer { lock.unlock() }
        let out: Int64?
        if let c = finalizerCut, c > lastEmittedCut {
            out = c
        } else if holding {
            let candidate = max(heldCut, fed > 1 ? fed - 1 : fed)
            out = candidate > lastEmittedCut ? candidate : nil
        } else {
            out = nil
        }
        if let c = out { lastEmittedCut = c }
        clearUtteranceLocked(bumpEpoch: true)
        return out
    }
}

// MARK: - 4. Device Asset Manager & Shared Runtime Bridge

final class MTDeviceSmartTurn: @unchecked Sendable {
    static let shared = MTDeviceSmartTurn()

    var emitState: ((_ state: String, _ reason: String?) -> Void)?
    var emitProgress: ((_ fraction: Double, _ state: String, _ reason: String?) -> Void)?

    private struct ModelSpec {
        let dir: String
        let model: String
        let files: [(path: String, url: String, sha256: String, size: Int)]
    }

    private let loadLock = NSLock()
    private let inferQueue = DispatchQueue(label: "mt.smartturn", qos: .userInitiated)
    private var specs: [ModelSpec] = []
    private var memObserver: NSObjectProtocol?
    let stateMachine = MTSmartTurnStateMachine()

#if canImport(onnxruntime)
    private var runner: MTSmartTurnOrtSession?
#endif

    private var root: URL {
        FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("mt-smartturn", isDirectory: true)
    }

    private init() {
#if os(iOS)
        memObserver = NotificationCenter.default.addObserver(
            forName: UIApplication.didReceiveMemoryWarningNotification,
            object: nil,
            queue: nil
        ) { [weak self] _ in
            self?.unload()
        }
#endif
    }

    var isReady: Bool {
        loadLock.lock(); defer { loadLock.unlock() }
#if canImport(onnxruntime)
        return runner != nil
#else
        return false
#endif
    }

    private func parse(_ v: Any?) -> [ModelSpec] {
        guard let list = v as? [[String: Any]] else { return [] }
        return list.compactMap { m in
            guard let dir = m["dir"] as? String, let model = m["model"] as? String else { return nil }
            let fs = (m["files"] as? [[String: Any]] ?? []).compactMap { f -> (String, String, String, Int)? in
                guard let p = f["path"] as? String, let u = f["url"] as? String, let s = f["sha256"] as? String else { return nil }
                return (p, u, s, (f["size"] as? Int) ?? 0)
            }
            return ModelSpec(dir: dir, model: model, files: fs)
        }
    }

    private func installed(_ m: ModelSpec) -> Bool {
        guard !m.files.isEmpty else { return false }
        let fm = FileManager.default
        let d = root.appendingPathComponent(m.dir, isDirectory: true)
        for f in m.files {
            guard fm.fileExists(atPath: d.appendingPathComponent(".installed-" + f.sha256.lowercased()).path) else { return false }
            let p = d.appendingPathComponent(f.path)
            guard let a = try? fm.attributesOfItem(atPath: p.path),
                  (a[.size] as? NSNumber)?.int64Value == Int64(f.size) else { return false }
        }
        return fm.fileExists(atPath: d.appendingPathComponent(m.model).path)
    }

    func probe(models v: Any?) {
        let parsed = parse(v)
        loadLock.lock()
        specs = parsed
        loadLock.unlock()
        let ok = parsed.contains(where: installed)
        emitProgress?(ok ? 1.0 : 0.0, ok ? "installed" : "missing", nil)
        if ok {
            DispatchQueue.global(qos: .userInitiated).async { [weak self] in _ = self?.load() }
        } else {
            emitState?("assets", nil)
        }
    }

    func install(models v: Any?) {
        let parsed = parse(v)
        loadLock.lock()
        specs = parsed
        loadLock.unlock()
        Task { [weak self] in
            guard let self else { return }
            let preloadRoots = MTModelPreload.defaultSearchRoots(appGroupId: MTVaultNames.group)
            for m in parsed where !self.installed(m) {
                let d = self.root.appendingPathComponent(m.dir, isDirectory: true)
                for f in m.files {
                    do {
                        let dst = d.appendingPathComponent(f.path)
                        if try MTModelPreload.seedRawFileIfAvailable(
                            fileName: f.path,
                            dirName: m.dir,
                            expectedSha256: f.sha256,
                            expectedSize: Int64(f.size),
                            destinationFile: dst,
                            stampDir: d,
                            searchRoots: preloadRoots,
                            appGroupId: MTVaultNames.group
                        ) {
                            continue
                        }
                        try MTStoragePreflight.requireSpace(at: d, unpackedBytes: Int64(f.size))
                        try FileManager.default.createDirectory(at: d, withIntermediateDirectories: true)
                        guard let url = URL(string: f.url) else { throw URLError(.badURL) }
                        var lastEmit = 0.0
                        let tmp = try await MTDeviceSpeech.fetch(url, expectedSize: Int64(f.size)) { frac in
                            let now = Date().timeIntervalSince1970
                            guard now - lastEmit >= 0.25 else { return }
                            lastEmit = now
                            DispatchQueue.main.async { self.emitProgress?(frac, "downloading", nil) }
                        }
                        do {
                            try MTStreamHash.verifyFile(tmp, expectedSha256: f.sha256, expectedSize: Int64(f.size))
                        } catch {
                            try? FileManager.default.removeItem(at: tmp)
                            throw error
                        }
                        try? FileManager.default.removeItem(at: dst)
                        try FileManager.default.moveItem(at: tmp, to: dst)
                        FileManager.default.createFile(
                            atPath: d.appendingPathComponent(".installed-" + f.sha256.lowercased()).path,
                            contents: Data()
                        )
                        MTModelPreload.recordInstalledMirror(appGroupId: MTVaultNames.group, dirName: m.dir, sha256: f.sha256)
                    } catch {
                        let code = mtdlCode(error)
                        self.emitProgress?(0.0, "failed", code)
                        self.emitState?("failed", code)
                        return
                    }
                }
                self.emitProgress?(1.0, "installed", nil)
            }
            guard parsed.contains(where: self.installed) else {
                self.emitState?("assets", nil)
                return
            }
            _ = self.load()
        }
    }

    @discardableResult
    func load() -> Bool {
        loadLock.lock()
        defer { loadLock.unlock() }
#if canImport(onnxruntime)
        guard let m = specs.first(where: installed) else { return false }
        if runner != nil {
            emitState?("ready", nil)
            return true
        }
        let path = root.appendingPathComponent(m.dir, isDirectory: true).appendingPathComponent(m.model).path
        guard let sess = MTSmartTurnOrtSession(modelPath: path, intraThreads: 2) else {
            runner = nil
            emitProgress?(0.0, "failed", "load")
            emitState?("failed", "load")
            return false
        }
        runner = sess
        emitState?("ready", nil)
        return true
#else
        emitState?("unsupported", "no-engine")
        return false
#endif
    }

    func unload() {
        loadLock.lock()
#if canImport(onnxruntime)
        runner = nil
#endif
        loadLock.unlock()
        stateMachine.resetUtterance()
    }

    func reset() {
        stateMachine.resetSession()
        // If previously evicted under memory pressure while installed on disk, lazily reload in background.
        if !isReady {
            loadLock.lock()
            let canReload = specs.contains(where: installed)
            loadLock.unlock()
            if canReload {
                DispatchQueue.global(qos: .userInitiated).async { [weak self] in _ = self?.load() }
            }
        }
    }

    func observe(
        pcm16: [Float]?,
        dtMs: Double,
        fed: Int64,
        sileroSpeech: Bool?,
        step: MTUtteranceStepResult,
        finalizer: MTUtteranceFinalizer
    ) -> Int64? {
        let ready = isReady
        let isCap: Bool
        if let reason = step.decision?.reason {
            isCap = (reason == .softCap || reason == .hardCap)
        } else {
            isCap = false
        }
        return stateMachine.observe(
            pcm16: pcm16,
            dtMs: dtMs,
            fed: fed,
            sileroSpeech: sileroSpeech,
            stepDecisionCut: step.decision?.cut,
            stepDecisionIsCap: isCap,
            enabled: ready,
            manualCut: { finalizer.manualCut(fed: fed) },
            dispatchInfer: { [weak self] ep, activeAudio in
                guard let self else { return }
                self.inferQueue.async { [weak self] in
                    guard let self else { return }
#if canImport(onnxruntime)
                    self.loadLock.lock()
                    let sess = self.runner
                    self.loadLock.unlock()
                    guard let sess, let prob = sess.predictAudio(activeAudio) else { return }
                    self.stateMachine.deliverPrediction(epoch: ep, prob: prob)
#endif
                }
            }
        )
    }

    func manualCut(fed: Int64, finalizer: MTUtteranceFinalizer) -> Int64? {
        let finCut = finalizer.manualCut(fed: fed)
        return stateMachine.onManualCut(fed: fed, finalizerCut: finCut)
    }
}
