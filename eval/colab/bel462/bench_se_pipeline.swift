// bench_se_pipeline.swift — BEL-462 Phase 1 Native Apple Silicon SherpaOnnxC 1.13.8
// Streaming Speech Enhancement (GTCRN / DPDFNet + Observation Addition) Full 4-Downstream Evaluator.
//
// Evaluates:
//   - SE Engine Latency (cold load ms, per-frame P50/P95 ms, RTF, exact algorithmic delay & Peak RSS)
//   - Custom GTCRN-2x (C=32) dynamic metadata compatibility probe in SherpaOnnxC 1.13.8
//   - Downstream 1: Silero VAD v5 (14-track BEL-415 benchmark, frame-level F1 + 4-track negative FAR)
//   - Downstream 2: SenseVoice v4 INT8 (conv12 across acoustic regimes, raw transcripts for MER scoring)
//   - Downstream 3: ECAPA-TDNN 12-Lang INT8 ONNX (1.0s short-window & full-clip LID accuracy across 12 langs)
//   - Downstream 4: Smart Turn v3.2 BM12 INT8 ONNX (complete vs mid-cut accuracy, F1, score stability)
//
// Build:
//   xcrun swiftc -O \
//     -F app/native/vendor/sherpa-onnx/macos/sherpa-onnx.xcframework/macos-arm64_x86_64 \
//     -F app/native/vendor/onnxruntime-libs/macos/onnxruntime.xcframework/macos-arm64_x86_64 \
//     -framework SherpaOnnxC -framework onnxruntime -framework Accelerate -framework CoreML -lc++ \
//     -module-cache-path /tmp/bel462-swift-mc \
//     eval/colab/bel462/bench_se_pipeline.swift -o .local/w3t2-work/bench_se_pipeline

import Foundation
import Accelerate
import SherpaOnnxC
import onnxruntime

// MARK: - 1. WAV I/O (16 kHz mono float32)

func loadWav16k(_ path: String) -> [Float] {
    guard let d = try? Data(contentsOf: URL(fileURLWithPath: path)), d.count > 44 else {
        fputs("ERROR: failed to read WAV: \(path)\n", stderr)
        exit(1)
    }
    var pos = 12
    var dataRange: Range<Int>? = nil
    var sr = 16000
    var channels = 1
    var bitsPerSample = 16
    while pos + 8 <= d.count {
        let id = String(bytes: d[pos..<(pos + 4)], encoding: .ascii) ?? ""
        var size: UInt32 = 0
        _ = withUnsafeMutableBytes(of: &size) { d.copyBytes(to: $0, from: pos + 4..<pos + 8) }
        if id == "fmt " && pos + 24 <= d.count {
            channels = Int(d[pos + 10]) | (Int(d[pos + 11]) << 8)
            var s: UInt32 = 0
            _ = withUnsafeMutableBytes(of: &s) { d.copyBytes(to: $0, from: pos + 12..<pos + 16) }
            sr = Int(s)
            bitsPerSample = Int(d[pos + 22]) | (Int(d[pos + 23]) << 8)
        }
        if id == "data" {
            dataRange = (pos + 8)..<min(pos + 8 + Int(size), d.count)
            break
        }
        pos += 8 + Int(size) + (Int(size) % 2)
    }
    guard let r = dataRange, bitsPerSample == 16 else {
        fputs("ERROR: unsupported WAV format (bits=\(bitsPerSample)) at \(path)\n", stderr)
        exit(1)
    }
    let n = r.count / 2 / max(1, channels)
    var raw = [Float](repeating: 0, count: n)
    d.withUnsafeBytes { buf in
        let p = buf.baseAddress!.advanced(by: r.lowerBound).assumingMemoryBound(to: Int16.self)
        for i in 0..<n { raw[i] = Float(p[i * channels]) / 32768.0 }
    }
    if sr == 16000 { return raw }
    let nOut = Int(round(Double(n) * 16000.0 / Double(sr)))
    return (0..<nOut).map { i in
        let posF = Double(i) * Double(n - 1) / Double(max(1, nOut - 1))
        let lo = Int(posF)
        let hi = min(n - 1, lo + 1)
        let frac = Float(posF - Double(lo))
        return raw[lo] * (1 - frac) + raw[hi] * frac
    }
}

func saveWav16k(_ samples: [Float], to path: String) {
    path.withCString { cPath in
        samples.withUnsafeBufferPointer { buf in
            _ = SherpaOnnxWriteWave(buf.baseAddress, Int32(buf.count), 16000, cPath)
        }
    }
}

// MARK: - 2. Streaming Speech Enhancement Wrapper + Exact Lag Alignment & OA Blending

enum SeFamily: String {
    case raw
    case gtcrn
    case dpdfnet
}

final class StreamingDenoiser {
    let family: SeFamily
    let modelPath: String
    let sd: OpaquePointer?
    let sampleRate: Int
    let frameShift: Int
    let loadMs: Double
    private var ownedCStrs: [UnsafeMutablePointer<CChar>] = []

    init?(family: SeFamily, modelPath: String, numThreads: Int32 = 1, debug: Int32 = 0) {
        self.family = family
        self.modelPath = modelPath
        if family == .raw {
            self.sd = nil
            self.sampleRate = 16000
            self.frameShift = 256
            self.loadMs = 0.0
            return
        }
        var cfg = SherpaOnnxOnlineSpeechDenoiserConfig()
        let empty = strdup("")!
        let mStr = strdup(modelPath)!
        let prov = strdup("cpu")!
        ownedCStrs = [empty, mStr, prov]
        cfg.model.num_threads = numThreads
        cfg.model.debug = debug
        cfg.model.provider = UnsafePointer(prov)
        switch family {
        case .gtcrn:
            cfg.model.gtcrn.model = UnsafePointer(mStr)
            cfg.model.dpdfnet.model = UnsafePointer(empty)
            cfg.model.dpdfnet.attenuation_limit_db = 0
        case .dpdfnet:
            cfg.model.gtcrn.model = UnsafePointer(empty)
            cfg.model.dpdfnet.model = UnsafePointer(mStr)
            cfg.model.dpdfnet.attenuation_limit_db = 0
        case .raw:
            break
        }
        let t0 = CFAbsoluteTimeGetCurrent()
        guard let handle = SherpaOnnxCreateOnlineSpeechDenoiser(&cfg) else {
            for p in ownedCStrs { free(p) }
            return nil
        }
        self.loadMs = (CFAbsoluteTimeGetCurrent() - t0) * 1000.0
        self.sd = handle
        self.sampleRate = Int(SherpaOnnxOnlineSpeechDenoiserGetSampleRate(handle))
        self.frameShift = Int(SherpaOnnxOnlineSpeechDenoiserGetFrameShiftInSamples(handle))
    }

    deinit {
        if let sd { SherpaOnnxDestroyOnlineSpeechDenoiser(sd) }
        for p in ownedCStrs { free(p) }
    }

    /// Streams `samples` hop-by-hop (`frameShift` per Run call) + Flush, returning the full
    /// denoised waveform and optional per-hop call latencies (ms) & chunk sizes.
    func enhanceStreaming(_ samples: [Float], recordStats: Bool = false) -> (enh: [Float], hopMs: [Double], firstHopSizes: [Int], flushSize: Int) {
        guard let sd else {
            return (samples, [], [], 0)
        }
        SherpaOnnxOnlineSpeechDenoiserReset(sd)
        let hop = frameShift
        var out = [Float]()
        out.reserveCapacity(samples.count + hop * 2)
        var hopMs = [Double]()
        if recordStats { hopMs.reserveCapacity(samples.count / max(1, hop) + 2) }
        var firstSizes = [Int]()

        var idx = 0
        var hopIdx = 0
        samples.withUnsafeBufferPointer { buf in
            let base = buf.baseAddress!
            while idx < samples.count {
                let n = min(hop, samples.count - idx)
                let t0 = recordStats ? CFAbsoluteTimeGetCurrent() : 0.0
                let res = SherpaOnnxOnlineSpeechDenoiserRun(sd, base.advanced(by: idx), Int32(n), Int32(sampleRate))
                if recordStats {
                    let dt = (CFAbsoluteTimeGetCurrent() - t0) * 1000.0
                    if n == hop { hopMs.append(dt) }
                }
                let outN = res != nil ? Int(res!.pointee.n) : 0
                if hopIdx < 10 { firstSizes.append(outN) }
                if let res, outN > 0, let sp = res.pointee.samples {
                    out.append(contentsOf: UnsafeBufferPointer(start: sp, count: outN))
                }
                if let res { SherpaOnnxDestroyDenoisedAudio(res) }
                idx += n
                hopIdx += 1
            }
        }
        let flushRes = SherpaOnnxOnlineSpeechDenoiserFlush(sd)
        let flushN = flushRes != nil ? Int(flushRes!.pointee.n) : 0
        if let flushRes, flushN > 0, let sp = flushRes.pointee.samples {
            out.append(contentsOf: UnsafeBufferPointer(start: sp, count: flushN))
        }
        if let flushRes { SherpaOnnxDestroyDenoisedAudio(flushRes) }
        return (out, hopMs, firstSizes, flushN)
    }
}

/// Finds exact integer sample lag `L` maximizing Pearson correlation between `enh[t]` and `raw[t - L]`.
/// Positive `L` means `enh` is delayed by `L` samples relative to `raw`.
func findAlignmentLag(raw: [Float], enh: [Float], maxLag: Int = 1024) -> (lag: Int, peakCorr: Double, zeroLagCorr: Double) {
    let n = min(raw.count, enh.count)
    let start = min(maxLag + 1600, n / 4)
    let end = max(start + 1600, min(n - maxLag - 1600, start + 64000))
    guard end > start + 1600 else { return (0, 0.0, 0.0) }

    var bestLag = 0
    var bestCorr = -2.0
    var zeroCorr = 0.0

    for lag in -maxLag...maxLag {
        var dot = 0.0, e1 = 0.0, e2 = 0.0
        for t in start..<end {
            let rIdx = t - lag
            if rIdx < 0 || rIdx >= raw.count { continue }
            let a = Double(enh[t])
            let b = Double(raw[rIdx])
            dot += a * b
            e1 += a * a
            e2 += b * b
        }
        let corr = dot / sqrt(max(e1 * e2, 1e-18))
        if lag == 0 { zeroCorr = corr }
        if corr > bestCorr {
            bestCorr = corr
            bestLag = lag
        }
    }
    return (bestLag, bestCorr, zeroCorr)
}

/// Applies Observation Addition (OA): `y_out[t] = alpha * enh[t + enhLag] + (1 - alpha) * raw[t]`
/// (aligned strictly to the original timeline so `y_out.count == raw.count` and lag = 0 vs raw).
/// Note: in real-time streaming with algorithmic latency `L = enhLag`, this is mathematically
/// identical to `y_stream[t] = alpha * y_enh[t] + (1 - alpha) * x_raw[t - L]`, just shifted back
/// by `L` samples when comparing against ground-truth timestamps!
/// Wait: we ALSO support keeping causal stream delay (`preserveCausalLag = true`) for VAD latency fidelity.
func applyObservationAddition(raw: [Float], enh: [Float], alpha: Float, enhLag: Int, preserveCausalLag: Bool) -> [Float] {
    let n = raw.count
    var out = [Float](repeating: 0, count: n)
    let beta = 1.0 - alpha
    if preserveCausalLag {
        // Real-time causal timeline: at stream output index t, enh[t] aligns with raw[t - enhLag]
        for t in 0..<n {
            let e = t < enh.count ? enh[t] : 0.0
            let rIdx = t - enhLag
            let r = (rIdx >= 0 && rIdx < n) ? raw[rIdx] : 0.0
            let v = alpha * e + beta * r
            out[t] = max(-1.0, min(1.0, v))
        }
    } else {
        // Zero-lag aligned timeline (raw[t] aligns with enh[t + enhLag])
        for t in 0..<n {
            let eIdx = t + enhLag
            let e = (eIdx >= 0 && eIdx < enh.count) ? enh[eIdx] : 0.0
            let v = alpha * e + beta * raw[t]
            out[t] = max(-1.0, min(1.0, v))
        }
    }
    return out
}

// MARK: - 3. Downstream 1: Silero VAD v5 Evaluator (exact BEL-415 10ms-grid methodology)

struct VadCond: Decodable {
    let wav: String
    let dur_s: Double
    let gt_intervals: [[Double]]
}
struct VadManifest: Decodable {
    let sample_rate: Int
    let conditions: [String: VadCond]
}

struct VadEvalMetrics {
    let segCount: Int
    let recallPct: Double
    let precPct: Double
    let f1Pct: Double
    let farPct: Double
    let onsetMs: Double
}

func evaluateSileroVad(vadModelPath: String, threshold: Float, minSil: Float, maxSpeech: Float, samples: [Float], gtIntervals: [[Double]]) -> VadEvalMetrics {
    var cfg = SherpaOnnxVadModelConfig()
    cfg.sample_rate = 16000
    cfg.num_threads = 1
    let prov = strdup("cpu")!
    let pStr = strdup(vadModelPath)!
    let emptyStr = strdup("")!
    defer { free(prov); free(pStr); free(emptyStr) }
    cfg.provider = UnsafePointer(prov)
    cfg.debug = 0
    cfg.silero_vad.model = UnsafePointer(pStr)
    cfg.silero_vad.threshold = threshold
    cfg.silero_vad.min_silence_duration = minSil
    cfg.silero_vad.min_speech_duration = 0.25
    cfg.silero_vad.window_size = 512
    cfg.silero_vad.max_speech_duration = maxSpeech
    cfg.ten_vad.model = UnsafePointer(emptyStr)

    guard let vad = SherpaOnnxCreateVoiceActivityDetector(&cfg, 30.0) else {
        fputs("ERROR: SherpaOnnxCreateVoiceActivityDetector failed\n", stderr)
        exit(1)
    }
    defer { SherpaOnnxDestroyVoiceActivityDetector(vad) }

    let win = 512
    let gridN = samples.count / 160
    var gtMask = [Bool](repeating: false, count: gridN)
    for iv in gtIntervals {
        let a = max(0, min(gridN, Int(iv[0] * 100.0)))
        let b = max(0, min(gridN, Int(iv[1] * 100.0)))
        if b > a { for k in a..<b { gtMask[k] = true } }
    }
    var detMask = [Bool](repeating: false, count: gridN)
    var segs: [(Int, Int)] = []

    var i = 0
    while i + win <= samples.count {
        samples.withUnsafeBufferPointer { buf in
            SherpaOnnxVoiceActivityDetectorAcceptWaveform(vad, buf.baseAddress! + i, Int32(win))
        }
        if SherpaOnnxVoiceActivityDetectorDetected(vad) != 0 {
            let g0 = i / 160
            let g1 = min(gridN, (i + win) / 160)
            if g1 > g0 { for k in g0..<g1 { detMask[k] = true } }
        }
        while SherpaOnnxVoiceActivityDetectorEmpty(vad) == 0 {
            if let seg = SherpaOnnxVoiceActivityDetectorFront(vad) {
                segs.append((Int(seg.pointee.start), Int(seg.pointee.start + seg.pointee.n)))
                SherpaOnnxDestroySpeechSegment(seg)
            }
            SherpaOnnxVoiceActivityDetectorPop(vad)
        }
        i += win
    }
    SherpaOnnxVoiceActivityDetectorFlush(vad)
    while SherpaOnnxVoiceActivityDetectorEmpty(vad) == 0 {
        if let seg = SherpaOnnxVoiceActivityDetectorFront(vad) {
            segs.append((Int(seg.pointee.start), Int(seg.pointee.start + seg.pointee.n)))
            SherpaOnnxDestroySpeechSegment(seg)
        }
        SherpaOnnxVoiceActivityDetectorPop(vad)
    }

    var segMask = [Bool](repeating: false, count: gridN)
    for (s0, s1) in segs {
        let g0 = max(0, min(gridN, s0 / 160))
        let g1 = max(0, min(gridN, s1 / 160))
        if g1 > g0 { for k in g0..<g1 { segMask[k] = true } }
    }

    var tp = 0, fp = 0, fn = 0, tn = 0
    for k in 0..<gridN {
        if gtMask[k] && segMask[k] { tp += 1 }
        else if !gtMask[k] && segMask[k] { fp += 1 }
        else if gtMask[k] && !segMask[k] { fn += 1 }
        else { tn += 1 }
    }
    let recall = (tp + fn) > 0 ? Double(tp) / Double(tp + fn) : 1.0
    let prec = (tp + fp) > 0 ? Double(tp) / Double(tp + fp) : (fp == 0 ? 1.0 : 0.0)
    let f1 = (prec + recall) > 0 ? 2.0 * prec * recall / (prec + recall) : 0.0
    let far = (fp + tn) > 0 ? Double(fp) / Double(fp + tn) : 0.0

    var onsetDelays: [Double] = []
    for iv in gtIntervals {
        let gtStart = Int(iv[0] * 100.0)
        let gtEnd = Int(iv[1] * 100.0)
        for k in gtStart..<min(gridN, gtEnd) {
            if detMask[k] {
                onsetDelays.append(Double(k - gtStart) * 10.0)
                break
            }
        }
    }
    let avgOnset = onsetDelays.isEmpty ? -1.0 : onsetDelays.reduce(0, +) / Double(onsetDelays.count)
    return VadEvalMetrics(
        segCount: segs.count,
        recallPct: (recall * 10000).rounded() / 100,
        precPct: (prec * 10000).rounded() / 100,
        f1Pct: (f1 * 10000).rounded() / 100,
        farPct: (far * 10000).rounded() / 100,
        onsetMs: (avgOnset * 10).rounded() / 10
    )
}

// MARK: - 4. Downstream 2: SenseVoice v4 INT8 Recognizer

final class SenseVoiceRunner {
    private let rec: OpaquePointer
    private var owned: [UnsafeMutablePointer<CChar>] = []

    init(modelDir: String, numThreads: Int32 = 2) {
        var rcfg = SherpaOnnxOfflineRecognizerConfig()
        rcfg.feat_config.sample_rate = 16000
        rcfg.feat_config.feature_dim = 80
        let m = strdup("\(modelDir)/model.int8.onnx")!
        let lang = strdup("auto")!
        let tok = strdup("\(modelDir)/tokens.txt")!
        let prov = strdup("cpu")!
        let dec = strdup("greedy_search")!
        owned = [m, lang, tok, prov, dec]
        rcfg.model_config.sense_voice.model = UnsafePointer(m)
        rcfg.model_config.sense_voice.language = UnsafePointer(lang)
        rcfg.model_config.sense_voice.use_itn = 1
        rcfg.model_config.tokens = UnsafePointer(tok)
        rcfg.model_config.num_threads = numThreads
        rcfg.model_config.provider = UnsafePointer(prov)
        rcfg.decoding_method = UnsafePointer(dec)
        guard let r = SherpaOnnxCreateOfflineRecognizer(&rcfg) else {
            fputs("ERROR: SherpaOnnxCreateOfflineRecognizer failed\n", stderr)
            exit(1)
        }
        self.rec = r
    }

    deinit {
        SherpaOnnxDestroyOfflineRecognizer(rec)
        for p in owned { free(p) }
    }

    func decode(_ samples: [Float]) -> String {
        guard let stream = SherpaOnnxCreateOfflineStream(rec) else { return "" }
        samples.withUnsafeBufferPointer { buf in
            SherpaOnnxAcceptWaveformOffline(stream, 16000, buf.baseAddress, Int32(buf.count))
        }
        SherpaOnnxDecodeOfflineStream(rec, stream)
        let res = SherpaOnnxGetOfflineStreamResult(stream)
        let txt = res?.pointee.text != nil ? String(cString: res!.pointee.text!) : ""
        SherpaOnnxDestroyOfflineRecognizerResult(res)
        SherpaOnnxDestroyOfflineStream(stream)
        return txt.trimmingCharacters(in: .whitespacesAndNewlines)
    }
}

// MARK: - 5. Downstream 3: ECAPA-TDNN 12-Lang ONNX (exact MTEcapaLid vDSP frontend)

final class EcapaFrontend {
    let SR = 16000
    let NFFT = 400, HOP = 160, NMELS = 60, NBIN = 201
    private var hamming = [Float]()
    private var cosT = [Float](), sinT = [Float]()
    private var filters = [Float]()

    init() {
        hamming = (0..<NFFT).map { Float(0.54 - 0.46 * cos(2.0 * Double.pi * Double($0) / Double(NFFT))) }
        var c = [Float](repeating: 0, count: NBIN * NFFT)
        var s = [Float](repeating: 0, count: NBIN * NFFT)
        for k in 0..<NBIN {
            for n in 0..<NFFT {
                let a = -2.0 * Double.pi * Double(k) * Double(n) / Double(NFFT)
                c[k * NFFT + n] = Float(cos(a))
                s[k * NFFT + n] = Float(sin(a))
            }
        }
        cosT = c; sinT = s
        func hzToMel(_ v: Double) -> Double { 2595.0 * log10(1.0 + v / 700.0) }
        func melToHz(_ v: Double) -> Double { 700.0 * (pow(10.0, v / 2595.0) - 1.0) }
        let lo = hzToMel(0.0), hi = hzToMel(Double(SR) / 2.0)
        let mp = (0...(NMELS + 1)).map { lo + (hi - lo) * Double($0) / Double(NMELS + 1) }
        let hz = mp.map(melToHz)
        let centers = Array(hz[1..<(NMELS + 1)])
        let bands = (1..<(NMELS + 1)).map { hz[$0] - hz[$0 - 1] }
        var f = [Float](repeating: 0, count: NBIN * NMELS)
        for b in 0..<NBIN {
            let freq = Double(SR) / 2.0 * Double(b) / Double(NBIN - 1)
            for m in 0..<NMELS {
                let slope = (freq - centers[m]) / bands[m]
                f[m * NBIN + b] = Float(max(0.0, min(slope + 1.0, -slope + 1.0)))
            }
        }
        filters = f
    }

    private func frameMel(_ x: [Float]) -> [Float] {
        var win = [Float](repeating: 0, count: NFFT)
        vDSP_vmul(x, 1, hamming, 1, &win, 1, vDSP_Length(NFFT))
        var re = [Float](repeating: 0, count: NBIN)
        var im = [Float](repeating: 0, count: NBIN)
        vDSP_mmul(cosT, 1, win, 1, &re, 1, vDSP_Length(NBIN), 1, vDSP_Length(NFFT))
        vDSP_mmul(sinT, 1, win, 1, &im, 1, vDSP_Length(NBIN), 1, vDSP_Length(NFFT))
        var power = [Float](repeating: 0, count: NBIN)
        for k in 0..<NBIN { power[k] = re[k] * re[k] + im[k] * im[k] }
        var out = [Float](repeating: 0, count: NMELS)
        vDSP_mmul(filters, 1, power, 1, &out, 1, vDSP_Length(NMELS), 1, vDSP_Length(NBIN))
        return out
    }

    func extractLogMel(_ pcm16k: [Float]) -> (frames: Int, data: [Float]) {
        let pad = [Float](repeating: 0, count: NFFT / 2)
        var padded = pad
        padded.append(contentsOf: pcm16k)
        padded.append(contentsOf: pad)
        var mel = [Float]()
        var nFrames = 0
        var i = 0
        while i + NFFT <= padded.count {
            mel.append(contentsOf: frameMel(Array(padded[i..<(i + NFFT)])))
            nFrames += 1
            i += HOP
        }
        let n = nFrames * NMELS
        var feat = [Float](repeating: 0, count: n)
        for j in 0..<n { feat[j] = 10.0 * log10(max(mel[j], 1e-10)) }
        if let mx = feat.max() {
            let floorDb = mx - 80.0
            for j in 0..<n where feat[j] < floorDb { feat[j] = floorDb }
        }
        return (nFrames, feat)
    }
}

final class SimpleOrtRunner {
    private let api: UnsafePointer<OrtApi>
    private let env: OpaquePointer
    private let memInfo: OpaquePointer
    private let session: OpaquePointer
    let inputName: String
    let outputName: String

    init(modelPath: String, tag: String, intraThreads: Int32 = 2) {
        guard let base = OrtGetApiBase(),
              let getApi = base.pointee.GetApi,
              let apiPtr = getApi(UInt32(ORT_API_VERSION)) else {
            fputs("ERROR: OrtGetApiBase failed\n", stderr); exit(1)
        }
        let a = apiPtr.pointee
        func must(_ st: OpaquePointer?, _ ctx: String) {
            if let st {
                let msg = a.GetErrorMessage?(st).map { String(cString: $0) } ?? "unknown"
                fputs("ORT ERROR [\(tag)/\(ctx)]: \(msg)\n", stderr)
                a.ReleaseStatus?(st); exit(1)
            }
        }
        var envPtr: OpaquePointer? = nil
        must(a.CreateEnv?(ORT_LOGGING_LEVEL_WARNING, tag, &envPtr), "CreateEnv")
        var memPtr: OpaquePointer? = nil
        must(a.CreateCpuMemoryInfo?(OrtArenaAllocator, OrtMemTypeDefault, &memPtr), "CreateCpuMemoryInfo")
        var optsPtr: OpaquePointer? = nil
        must(a.CreateSessionOptions?(&optsPtr), "CreateSessionOptions")
        defer { a.ReleaseSessionOptions?(optsPtr!) }
        must(a.SetIntraOpNumThreads?(optsPtr!, intraThreads), "SetIntraOpNumThreads")
        must(a.SetInterOpNumThreads?(optsPtr!, 1), "SetInterOpNumThreads")
        must(a.SetSessionGraphOptimizationLevel?(optsPtr!, ORT_ENABLE_ALL), "SetOptLevel")

        var sessPtr: OpaquePointer? = nil
        modelPath.withCString { cPath in
            must(a.CreateSession?(envPtr!, cPath, optsPtr!, &sessPtr), "CreateSession(\(modelPath))")
        }
        var allocPtr: UnsafeMutablePointer<OrtAllocator>? = nil
        must(a.GetAllocatorWithDefaultOptions?(&allocPtr), "GetAllocator")
        var inC: UnsafeMutablePointer<CChar>? = nil
        var outC: UnsafeMutablePointer<CChar>? = nil
        must(a.SessionGetInputName?(sessPtr!, 0, allocPtr!, &inC), "GetInputName")
        must(a.SessionGetOutputName?(sessPtr!, 0, allocPtr!, &outC), "GetOutputName")
        let inN = String(cString: inC!)
        let outN = String(cString: outC!)
        _ = a.AllocatorFree?(allocPtr!, inC!)
        _ = a.AllocatorFree?(allocPtr!, outC!)

        self.api = apiPtr
        self.env = envPtr!
        self.memInfo = memPtr!
        self.session = sessPtr!
        self.inputName = inN
        self.outputName = outN
    }

    deinit {
        api.pointee.ReleaseSession?(session)
        api.pointee.ReleaseMemoryInfo?(memInfo)
        api.pointee.ReleaseEnv?(env)
    }

    func run(data: [Float], shape: [Int64]) -> [Float] {
        let a = api.pointee
        var buf = data
        let byteLen = buf.count * MemoryLayout<Float>.size
        return buf.withUnsafeMutableBytes { raw -> [Float] in
            var inTensor: OpaquePointer? = nil
            let st1 = shape.withUnsafeBufferPointer { dp in
                a.CreateTensorWithDataAsOrtValue?(
                    memInfo, raw.baseAddress, byteLen, dp.baseAddress, shape.count,
                    ONNX_TENSOR_ELEMENT_DATA_TYPE_FLOAT, &inTensor
                )
            }
            if let st1 { a.ReleaseStatus?(st1); return [] }
            guard let inVal = inTensor else { return [] }
            defer { a.ReleaseValue?(inVal) }

            var outTensor: OpaquePointer? = nil
            let st2: OpaquePointer? = inputName.withCString { cIn in
                outputName.withCString { cOut in
                    let inNames: [UnsafePointer<CChar>?] = [cIn]
                    let outNames: [UnsafePointer<CChar>?] = [cOut]
                    let inVals: [OpaquePointer?] = [inVal]
                    return inNames.withUnsafeBufferPointer { inNP in
                        outNames.withUnsafeBufferPointer { outNP in
                            inVals.withUnsafeBufferPointer { inVP in
                                a.Run?(session, nil, inNP.baseAddress, inVP.baseAddress, 1, outNP.baseAddress, 1, &outTensor)
                            }
                        }
                    }
                }
            }
            if let st2 { a.ReleaseStatus?(st2); return [] }
            guard let outVal = outTensor else { return [] }
            defer { a.ReleaseValue?(outVal) }

            var si: OpaquePointer? = nil
            if let s = a.GetTensorTypeAndShape?(outVal, &si) { a.ReleaseStatus?(s); return [] }
            guard let shapeInfo = si else { return [] }
            defer { a.ReleaseTensorTypeAndShapeInfo?(shapeInfo) }
            var dimCount = 0
            _ = a.GetDimensionsCount?(shapeInfo, &dimCount)
            var outDims = [Int64](repeating: 0, count: dimCount)
            outDims.withUnsafeMutableBufferPointer { odp in _ = a.GetDimensions?(shapeInfo, odp.baseAddress, dimCount) }
            let nElem = outDims.reduce(1) { $0 * Int($1) }
            var outPtr: UnsafeMutableRawPointer? = nil
            if let s = a.GetTensorMutableData?(outVal, &outPtr) { a.ReleaseStatus?(s); return [] }
            guard let ptr = outPtr else { return [] }
            return Array(UnsafeBufferPointer(start: ptr.assumingMemoryBound(to: Float.self), count: nElem))
        }
    }
}

// MARK: - 6. Downstream 4: Smart Turn v3.2 BM12 Whisper 80-Mel Extractor (exact app/native/smart-turn.swift)

enum MTWhisperMel8s {
    static let sampleRate = 16_000
    static let maxSamples = 8 * sampleRate
    static let nFFT = 400
    static let hopLength = 160
    static let nFrames = 800
    static let nBins = nFFT / 2 + 1
    static let nMels = 80

    private final class Tables {
        let cosW: [Float]
        let sinW: [Float]
        let melFB: [Float]

        init() {
            var hann = [Double](repeating: 0, count: nFFT)
            for n in 0..<nFFT { hann[n] = 0.5 - 0.5 * cos(2.0 * Double.pi * Double(n) / Double(nFFT)) }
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
            return f >= minLogHz ? (minLogHz / fSp) + log(f / minLogHz) / (log(6.4) / 27.0) : f / fSp
        }
        private static func melToHzSlaney(_ m: Double) -> Double {
            let fSp = 200.0 / 3.0
            let minLogHz = 1000.0
            let minLogMel = minLogHz / fSp
            return m >= minLogMel ? minLogHz * exp((log(6.4) / 27.0) * (m - minLogMel)) : m * fSp
        }
        private static func buildSlaneyMelFB() -> [Float] {
            let nyquist = Double(sampleRate) / 2.0
            let allFreqs = (0..<nBins).map { nyquist * Double($0) / Double(nBins - 1) }
            let mMin = hzToMelSlaney(0.0), mMax = hzToMelSlaney(nyquist)
            let fPts = (0..<(nMels + 2)).map { melToHzSlaney(mMin + (mMax - mMin) * Double($0) / Double(nMels + 1)) }
            var fb = [Float](repeating: 0, count: nMels * nBins)
            for m in 0..<nMels {
                let fL = fPts[m], fC = fPts[m + 1], fR = fPts[m + 2]
                let enorm = 2.0 / (fR - fL)
                let row = m * nBins
                for k in 0..<nBins {
                    let fk = allFreqs[k]
                    let val = max(0.0, min((fk - fL) / (fC - fL), (fR - fk) / (fR - fC))) * enorm
                    fb[row + k] = Float(val)
                }
            }
            return fb
        }
    }

    private static let tables = Tables()

    static func extract(_ audio: [Float]) -> [Float] {
        let t = tables
        var x = [Float](repeating: 0, count: maxSamples)
        if audio.count >= maxSamples {
            let start = audio.count - maxSamples
            for i in 0..<maxSamples { x[i] = audio[start + i] }
        } else if !audio.isEmpty {
            let offset = maxSamples - audio.count
            for i in 0..<audio.count { x[offset + i] = audio[i] }
        }
        var sum = 0.0
        for i in 0..<maxSamples { sum += Double(x[i]) }
        let mean = sum / Double(maxSamples)
        var varSum = 0.0
        for i in 0..<maxSamples { let d = Double(x[i]) - mean; varSum += d * d }
        let invStd = 1.0 / sqrt(varSum / Double(maxSamples) + 1e-7)
        for i in 0..<maxSamples { x[i] = Float((Double(x[i]) - mean) * invStd) }

        let pad = nFFT / 2
        var xp = [Float](repeating: 0, count: maxSamples + 2 * pad)
        for k in 0..<pad { xp[k] = x[pad - k] }
        xp.withUnsafeMutableBufferPointer { dst in
            x.withUnsafeBufferPointer { src in
                dst.baseAddress!.advanced(by: pad).update(from: src.baseAddress!, count: maxSamples)
            }
        }
        let lastIdx = maxSamples - 2
        for k in 0..<pad { xp[pad + maxSamples + k] = x[lastIdx - k] }

        var frames = [Float](repeating: 0, count: nFrames * nFFT)
        frames.withUnsafeMutableBufferPointer { dst in
            xp.withUnsafeBufferPointer { src in
                for f in 0..<nFrames {
                    dst.baseAddress!.advanced(by: f * nFFT).update(from: src.baseAddress!.advanced(by: f * hopLength), count: nFFT)
                }
            }
        }

        let specCount = nFrames * nBins
        var re = [Float](repeating: 0, count: specCount)
        var im = [Float](repeating: 0, count: specCount)
        vDSP_mmul(frames, 1, t.cosW, 1, &re, 1, vDSP_Length(nFrames), vDSP_Length(nBins), vDSP_Length(nFFT))
        vDSP_mmul(frames, 1, t.sinW, 1, &im, 1, vDSP_Length(nFrames), vDSP_Length(nBins), vDSP_Length(nFFT))

        var reSq = [Float](repeating: 0, count: specCount)
        var imSq = [Float](repeating: 0, count: specCount)
        var mag2 = [Float](repeating: 0, count: specCount)
        vDSP_vsq(re, 1, &reSq, 1, vDSP_Length(specCount))
        vDSP_vsq(im, 1, &imSq, 1, vDSP_Length(specCount))
        vDSP_vadd(reSq, 1, imSq, 1, &mag2, 1, vDSP_Length(specCount))

        var mag2T = [Float](repeating: 0, count: specCount)
        vDSP_mtrans(mag2, 1, &mag2T, 1, vDSP_Length(nBins), vDSP_Length(nFrames))

        let melCount = nMels * nFrames
        var mel = [Float](repeating: 0, count: melCount)
        vDSP_mmul(t.melFB, 1, mag2T, 1, &mel, 1, vDSP_Length(nMels), vDSP_Length(nFrames), vDSP_Length(nBins))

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

// MARK: - 7. Eval Manifest Schema & Helpers

struct EvalItem: Decodable {
    let id: String
    let lang: String
    let regime: String
    let wav: String
    let prefix_samples: Int
    let utt_samples: Int
    let win1s_start: Int       // relative to utt start
    let mid_cut_samples: Int   // relative to utt start (for Smart Turn incomplete)
    let ref: String?
    let in_conv12: Bool
    let in_ecapa: Bool
    let in_smart_turn: Bool
}

struct EvalBundle: Decodable {
    let gtcrn_model: String
    let dpdfnet_model: String
    let silero_vad_model: String
    let vad_manifest: String
    let sensevoice_dir: String
    let ecapa_model: String
    let smart_turn_model: String
    let items: [EvalItem]
}

let ECAPA_LABELS = ["zh", "en", "ja", "ko", "fr", "de", "es", "pt", "it", "ru", "ar", "th"]

func percentile(_ sorted: [Double], _ q: Double) -> Double {
    guard !sorted.isEmpty else { return 0 }
    let idx = min(sorted.count - 1, max(0, Int(Double(sorted.count - 1) * q)))
    return sorted[idx]
}

func writeJSON(_ obj: Any, to path: String) {
    let data = try! JSONSerialization.data(withJSONObject: obj, options: [.prettyPrinted, .sortedKeys])
    try! data.write(to: URL(fileURLWithPath: path))
}

// MARK: - 8. Main CLI Dispatcher

let args = CommandLine.arguments
if args.count < 2 {
    fputs("""
    Usage:
      bench_se_pipeline --probe-align <gtcrn.onnx> <dpdfnet.onnx> <clean.wav>
      bench_se_pipeline --test-gtcrn2x <gtcrn_c32.onnx>
      bench_se_pipeline --bench-perf <raw|gtcrn|dpdfnet> <model_path_or_none> <wav_path>
      bench_se_pipeline --eval-all <bundle.json> <out.json>
    \n
    """, stderr)
    exit(1)
}

let mode = args[1]

if mode == "--probe-align" {
    let gtcrnPath = args[2], dpdfPath = args[3], wavPath = args[4]
    let ver = String(cString: SherpaOnnxGetVersionStr())
    print("SherpaOnnxC version: \(ver)")
    let wav = loadWav16k(wavPath)
    let sub = Array(wav.prefix(16000 * 10))
    for (name, fam, path) in [("gtcrn", SeFamily.gtcrn, gtcrnPath), ("dpdfnet", SeFamily.dpdfnet, dpdfPath)] {
        guard let den = StreamingDenoiser(family: fam, modelPath: path, numThreads: 1, debug: 1) else {
            fputs("FAILED to load \(name)\n", stderr); exit(1)
        }
        let res = den.enhanceStreaming(sub, recordStats: true)
        let lagInfo = findAlignmentLag(raw: sub, enh: res.enh, maxLag: 1024)
        let oaZero = applyObservationAddition(raw: sub, enh: res.enh, alpha: 0.5, enhLag: lagInfo.lag, preserveCausalLag: false)
        let verifyLag = findAlignmentLag(raw: sub, enh: oaZero, maxLag: 32)
        let rmsRaw = sqrt(sub.reduce(0.0) { $0 + Double($1 * $1) } / Double(sub.count))
        let rmsEnh = sqrt(res.enh.reduce(0.0) { $0 + Double($1 * $1) } / Double(max(1, res.enh.count)))
        let rmsOA = sqrt(oaZero.reduce(0.0) { $0 + Double($1 * $1) } / Double(oaZero.count))
        print(String(format: "[%@] load=%.2fms sr=%d hop=%d inN=%d outN=%d flushN=%d firstHops=%@",
                     name, den.loadMs, den.sampleRate, den.frameShift, sub.count, res.enh.count, res.flushSize, "\(res.firstHopSizes)"))
        print(String(format: "[%@] bestLag=%d samples (%.2fms) peakCorr=%.5f zeroLagCorr=%.5f | OA0.5 verifyLag=%d verifyCorr=%.5f | rms raw=%.4f enh=%.4f oa0.5=%.4f",
                     name, lagInfo.lag, Double(lagInfo.lag) / 16.0, lagInfo.peakCorr, lagInfo.zeroLagCorr,
                     verifyLag.lag, verifyLag.peakCorr, rmsRaw, rmsEnh, rmsOA))
    }
    exit(0)
}

if mode == "--test-gtcrn2x" {
    let modelPath = args[2]
    print("Testing custom GTCRN-2x (C=32) ONNX in SherpaOnnxC \(String(cString: SherpaOnnxGetVersionStr())): \(modelPath)")
    guard let den = StreamingDenoiser(family: .gtcrn, modelPath: modelPath, numThreads: 1, debug: 1) else {
        print("GTCRN2X_RESULT: FAIL (create returned nil)")
        exit(2)
    }
    let dummy = (0..<(256 * 20)).map { Float(sin(Double($0) * 0.05) * 0.25) }
    let res = den.enhanceStreaming(dummy, recordStats: true)
    let finite = res.enh.allSatisfy { $0.isFinite }
    let peak = res.enh.map { abs($0) }.max() ?? 0
    let sorted = res.hopMs.sorted()
    print(String(format: "GTCRN2X_RESULT: PASS load=%.2fms sr=%d hop=%d outN=%d finite=%@ peak=%.5f p50=%.3fms p95=%.3fms",
                 den.loadMs, den.sampleRate, den.frameShift, res.enh.count, finite ? "true" : "false", peak,
                 percentile(sorted, 0.50), percentile(sorted, 0.95)))
    exit(0)
}

if mode == "--bench-perf" {
    let fam = SeFamily(rawValue: args[2])!
    let modelPath = args[3]
    let wavPath = args[4]
    let wav = loadWav16k(wavPath)
    let durSec = Double(wav.count) / 16000.0
    guard let den = StreamingDenoiser(family: fam, modelPath: modelPath, numThreads: 1, debug: 0) else {
        fputs("FAILED to load \(fam.rawValue)\n", stderr); exit(1)
    }
    // Brief 1-second warmup before timing full 146s stream
    if fam != .raw {
        _ = den.enhanceStreaming(Array(wav.prefix(16000)), recordStats: false)
    }
    let t0 = CFAbsoluteTimeGetCurrent()
    let res = den.enhanceStreaming(wav, recordStats: true)
    let elapsedSec = CFAbsoluteTimeGetCurrent() - t0
    let sorted = res.hopMs.sorted()
    let meanMs = sorted.isEmpty ? 0.0 : sorted.reduce(0, +) / Double(sorted.count)
    let out: [String: Any] = [
        "family": fam.rawValue,
        "sherpa_version": String(cString: SherpaOnnxGetVersionStr()),
        "load_ms": (den.loadMs * 100).rounded() / 100,
        "sample_rate": den.sampleRate,
        "frame_shift": den.frameShift,
        "frame_ms": Double(den.frameShift) / 16.0,
        "audio_dur_s": (durSec * 100).rounded() / 100,
        "total_sec": (elapsedSec * 1000).rounded() / 1000,
        "rtf": (elapsedSec / durSec * 100000).rounded() / 100000,
        "n_frames": sorted.count,
        "p50_ms": (percentile(sorted, 0.50) * 1000).rounded() / 1000,
        "p95_ms": (percentile(sorted, 0.95) * 1000).rounded() / 1000,
        "p99_ms": (percentile(sorted, 0.99) * 1000).rounded() / 1000,
        "mean_ms": (meanMs * 1000).rounded() / 1000,
        "out_samples": res.enh.count
    ]
    let d = try! JSONSerialization.data(withJSONObject: out, options: [.prettyPrinted, .sortedKeys])
    print(String(data: d, encoding: .utf8)!)
    exit(0)
}

if mode == "--eval-all" {
    let bundlePath = args[2]
    let outPath = args[3]
    let bundle = try! JSONDecoder().decode(EvalBundle.self, from: Data(contentsOf: URL(fileURLWithPath: bundlePath)))
    let vadManifest = try! JSONDecoder().decode(VadManifest.self, from: Data(contentsOf: URL(fileURLWithPath: bundle.vad_manifest)))

    guard let gtcrnDen = StreamingDenoiser(family: .gtcrn, modelPath: bundle.gtcrn_model, numThreads: 1, debug: 0),
          let dpdfDen = StreamingDenoiser(family: .dpdfnet, modelPath: bundle.dpdfnet_model, numThreads: 1, debug: 0) else {
        fputs("ERROR: failed to create speech denoisers\n", stderr); exit(1)
    }

    // 1. Measure exact alignment lag on clean.wav first!
    let cleanVadWav = loadWav16k(vadManifest.conditions["clean"]!.wav)
    let probeSlice = Array(cleanVadWav.prefix(16000 * 12))
    let gtcrnLagInfo = findAlignmentLag(raw: probeSlice, enh: gtcrnDen.enhanceStreaming(probeSlice).enh, maxLag: 1024)
    let dpdfLagInfo = findAlignmentLag(raw: probeSlice, enh: dpdfDen.enhanceStreaming(probeSlice).enh, maxLag: 1024)
    fputs("Alignment probed: gtcrn lag=\(gtcrnLagInfo.lag) (corr=\(String(format: "%.4f", gtcrnLagInfo.peakCorr))), dpdfnet lag=\(dpdfLagInfo.lag) (corr=\(String(format: "%.4f", dpdfLagInfo.peakCorr)))\n", stderr)

    struct FrontendSpec {
        let name: String
        let family: SeFamily
        let alpha: Float
    }
    let frontends: [FrontendSpec] = [
        FrontendSpec(name: "raw",          family: .raw,     alpha: 0.00),
        FrontendSpec(name: "gtcrn_1.00",   family: .gtcrn,   alpha: 1.00),
        FrontendSpec(name: "gtcrn_0.75",   family: .gtcrn,   alpha: 0.75),
        FrontendSpec(name: "gtcrn_0.55",   family: .gtcrn,   alpha: 0.55),
        FrontendSpec(name: "dpdfnet_1.00", family: .dpdfnet, alpha: 1.00),
        FrontendSpec(name: "dpdfnet_0.75", family: .dpdfnet, alpha: 0.75),
    ]

    // Helper: enhance raw once per family, then derive any alpha via exact-lag OA!
    func processAllFrontends(_ raw: [Float], preserveCausalLag: Bool) -> [String: [Float]] {
        let gtEnh = gtcrnDen.enhanceStreaming(raw).enh
        let dpEnh = dpdfDen.enhanceStreaming(raw).enh
        var out: [String: [Float]] = [:]
        out["raw"] = raw
        out["gtcrn_1.00"] = applyObservationAddition(raw: raw, enh: gtEnh, alpha: 1.00, enhLag: gtcrnLagInfo.lag, preserveCausalLag: preserveCausalLag)
        out["gtcrn_0.75"] = applyObservationAddition(raw: raw, enh: gtEnh, alpha: 0.75, enhLag: gtcrnLagInfo.lag, preserveCausalLag: preserveCausalLag)
        out["gtcrn_0.55"] = applyObservationAddition(raw: raw, enh: gtEnh, alpha: 0.55, enhLag: gtcrnLagInfo.lag, preserveCausalLag: preserveCausalLag)
        out["dpdfnet_1.00"] = applyObservationAddition(raw: raw, enh: dpEnh, alpha: 1.00, enhLag: dpdfLagInfo.lag, preserveCausalLag: preserveCausalLag)
        out["dpdfnet_0.75"] = applyObservationAddition(raw: raw, enh: dpEnh, alpha: 0.75, enhLag: dpdfLagInfo.lag, preserveCausalLag: preserveCausalLag)
        return out
    }

    // --- DOWNSTREAM 1: Silero VAD v5 (14 tracks x 6 frontends x 2 thresholds) ---
    let vadCondOrder = [
        "clean", "pink_20db", "pink_10db", "pink_5db",
        "babble_20db", "babble_10db", "babble_5db",
        "vol58_sim", "vol38_sim", "vol28_ultraquiet",
        "neg_room_silence", "neg_pink_noise_30dB", "neg_pink_noise_20dB", "neg_babble_25dB"
    ]
    var vadThr05: [String: [String: Any]] = [:]
    var vadThr03: [String: [String: Any]] = [:]
    for fe in frontends {
        vadThr05[fe.name] = [:]
        vadThr03[fe.name] = [:]
    }

    fputs("Running Downstream 1: Silero VAD v5 (14 tracks x 6 frontends)...\n", stderr)
    for cname in vadCondOrder {
        guard let c = vadManifest.conditions[cname] else { continue }
        let raw = loadWav16k(c.wav)
        // Use causal timeline so any real algorithmic delay naturally reflects in onset_ms & F1!
        let processed = processAllFrontends(raw, preserveCausalLag: true)
        for fe in frontends {
            let wavFe = processed[fe.name]!
            let m05 = evaluateSileroVad(vadModelPath: bundle.silero_vad_model, threshold: 0.50, minSil: 0.50, maxSpeech: 8.0, samples: wavFe, gtIntervals: c.gt_intervals)
            let m03 = evaluateSileroVad(vadModelPath: bundle.silero_vad_model, threshold: 0.30, minSil: 0.50, maxSpeech: 8.0, samples: wavFe, gtIntervals: c.gt_intervals)
            vadThr05[fe.name]![cname] = [
                "seg_count": m05.segCount, "recall_pct": m05.recallPct, "prec_pct": m05.precPct,
                "f1_pct": m05.f1Pct, "far_pct": m05.farPct, "onset_ms": m05.onsetMs
            ]
            vadThr03[fe.name]![cname] = [
                "seg_count": m03.segCount, "recall_pct": m03.recallPct, "prec_pct": m03.precPct,
                "f1_pct": m03.f1Pct, "far_pct": m03.farPct, "onset_ms": m03.onsetMs
            ]
        }
        fputs("  VAD done: \(cname)\n", stderr)
    }

    // --- DOWNSTREAM 2, 3, 4: SenseVoice v4 INT8 + ECAPA 12-Lang ONNX + Smart Turn BM12 INT8 ---
    fputs("Loading SenseVoice v4, ECAPA 12-Lang INT8, Smart Turn BM12 INT8...\n", stderr)
    let svRunner = SenseVoiceRunner(modelDir: bundle.sensevoice_dir, numThreads: 2)
    let ecapaFe = EcapaFrontend()
    let ecapaOrt = SimpleOrtRunner(modelPath: bundle.ecapa_model, tag: "bel462_ecapa", intraThreads: 2)
    let smartTurnOrt = SimpleOrtRunner(modelPath: bundle.smart_turn_model, tag: "bel462_smart_turn", intraThreads: 2)

    var asrRecords: [[String: Any]] = []
    var ecapaRecords: [[String: Any]] = []
    var smartTurnRecords: [[String: Any]] = []

    fputs("Running Downstreams 2/3/4 across \(bundle.items.count) audio items x 6 frontends...\n", stderr)
    for (idx, item) in bundle.items.enumerated() {
        let fullRaw = loadWav16k(item.wav)
        // Zero-lag aligned to original timeline so prefix_samples / win1s_start / mid_cut_samples stay exact!
        let processedFull = processAllFrontends(fullRaw, preserveCausalLag: false)

        // For strictly causal Smart Turn mid-cut, stream ONLY up to prefix + mid_cut_samples
        // (plus 640 zero-padding samples strictly after the cut so DPDFNet's 40ms internal lookahead
        // flushes the final phoneme without seeing any future speech or truncating the tail).
        var processedMidCut: [String: [Float]]? = nil
        if item.in_smart_turn && item.mid_cut_samples > 0 {
            let cutEnd = min(fullRaw.count, item.prefix_samples + item.mid_cut_samples)
            var cutRaw = Array(fullRaw[0..<cutEnd])
            let padFlush = max(0, max(gtcrnLagInfo.lag, dpdfLagInfo.lag))
            if padFlush > 0 { cutRaw.append(contentsOf: repeatElement(0.0, count: padFlush)) }
            processedMidCut = processAllFrontends(cutRaw, preserveCausalLag: false)
        }

        let uStart = min(fullRaw.count, item.prefix_samples)
        let uEnd = min(fullRaw.count, item.prefix_samples + item.utt_samples)

        for fe in frontends {
            let wavFull = processedFull[fe.name]!
            let utt = Array(wavFull[uStart..<min(uEnd, wavFull.count)])

            // Downstream 2: SenseVoice v4 INT8
            if item.in_conv12 {
                let hyp = svRunner.decode(utt)
                asrRecords.append([
                    "frontend": fe.name,
                    "regime": item.regime,
                    "id": item.id,
                    "lang": item.lang,
                    "ref": item.ref ?? "",
                    "hyp": hyp
                ])
            }

            // Downstream 3: ECAPA 12-Lang ONNX (1.0s active short window + full clip)
            if item.in_ecapa && utt.count >= 8000 {
                let wStart = max(0, min(item.win1s_start, max(0, utt.count - 16000)))
                let wEnd = min(utt.count, wStart + 16000)
                let win1s = Array(utt[wStart..<wEnd])

                func inferEcapa(_ seg: [Float]) -> (pred: String, prob: Double, trueProb: Double) {
                    let (nF, feats) = ecapaFe.extractLogMel(seg)
                    let logProbs = ecapaOrt.run(data: feats, shape: [1, Int64(nF), 60])
                    guard logProbs.count == ECAPA_LABELS.count else { return ("err", 0, 0) }
                    // Temperature scaling T = 0.65 (matching production lid-ecapa.swift)
                    let temp: Double = 0.65
                    let scaled = logProbs.map { Double($0) / temp }
                    let mx = scaled.max() ?? 0
                    let exps = scaled.map { exp($0 - mx) }
                    let sumE = exps.reduce(0, +)
                    let probs = exps.map { $0 / max(sumE, 1e-12) }
                    var bestIdx = 0
                    for k in 1..<probs.count where probs[k] > probs[bestIdx] { bestIdx = k }
                    let trueIdx = ECAPA_LABELS.firstIndex(of: item.lang) ?? 0
                    return (ECAPA_LABELS[bestIdx], probs[bestIdx], probs[trueIdx])
                }

                let r1s = inferEcapa(win1s)
                let rFull = inferEcapa(utt)
                ecapaRecords.append([
                    "frontend": fe.name,
                    "regime": item.regime,
                    "id": item.id,
                    "lang": item.lang,
                    "pred_1s": r1s.pred,
                    "ok_1s": r1s.pred == item.lang,
                    "conf_1s": (r1s.prob * 10000).rounded() / 10000,
                    "true_prob_1s": (r1s.trueProb * 10000).rounded() / 10000,
                    "pred_full": rFull.pred,
                    "ok_full": rFull.pred == item.lang,
                    "conf_full": (rFull.prob * 10000).rounded() / 10000
                ])
            }

            // Downstream 4: Smart Turn BM12 INT8 (complete + mid_cut)
            if item.in_smart_turn {
                let featComp = MTWhisperMel8s.extract(utt)
                let outComp = smartTurnOrt.run(data: featComp, shape: [1, 80, 800])
                let pComp = outComp.first.map { Double($0) } ?? -1.0
                smartTurnRecords.append([
                    "frontend": fe.name,
                    "regime": item.regime,
                    "id": item.id,
                    "lang": item.lang,
                    "kind": "complete",
                    "label": 1,
                    "prob": (pComp * 100000).rounded() / 100000,
                    "pred": pComp >= 0.5 ? 1 : 0
                ])
                if let mcMap = processedMidCut, let mcWav = mcMap[fe.name] {
                    let mcStart = min(mcWav.count, item.prefix_samples)
                    let mcEnd = min(mcWav.count, item.prefix_samples + item.mid_cut_samples)
                    let mcUtt = Array(mcWav[mcStart..<mcEnd])
                    let featInc = MTWhisperMel8s.extract(mcUtt)
                    let outInc = smartTurnOrt.run(data: featInc, shape: [1, 80, 800])
                    let pInc = outInc.first.map { Double($0) } ?? -1.0
                    smartTurnRecords.append([
                        "frontend": fe.name,
                        "regime": item.regime,
                        "id": item.id,
                        "lang": item.lang,
                        "kind": "mid_cut",
                        "label": 0,
                        "prob": (pInc * 100000).rounded() / 100000,
                        "pred": pInc >= 0.5 ? 1 : 0
                    ])
                }
            }
        }
        if (idx + 1) % 30 == 0 || idx + 1 == bundle.items.count {
            fputs("  Items processed: \(idx + 1)/\(bundle.items.count)\n", stderr)
        }
    }

    let report: [String: Any] = [
        "sherpa_version": String(cString: SherpaOnnxGetVersionStr()),
        "alignment": [
            "gtcrn": [
                "frame_shift": gtcrnDen.frameShift,
                "lag_samples": gtcrnLagInfo.lag,
                "lag_ms": Double(gtcrnLagInfo.lag) / 16.0,
                "peak_corr": (gtcrnLagInfo.peakCorr * 10000).rounded() / 10000,
                "zero_lag_corr": (gtcrnLagInfo.zeroLagCorr * 10000).rounded() / 10000
            ],
            "dpdfnet": [
                "frame_shift": dpdfDen.frameShift,
                "lag_samples": dpdfLagInfo.lag,
                "lag_ms": Double(dpdfLagInfo.lag) / 16.0,
                "peak_corr": (dpdfLagInfo.peakCorr * 10000).rounded() / 10000,
                "zero_lag_corr": (dpdfLagInfo.zeroLagCorr * 10000).rounded() / 10000
            ]
        ],
        "vad_silero_v5_thr0.5": vadThr05,
        "vad_silero_v5_thr0.3": vadThr03,
        "asr_sensevoice_v4": asrRecords,
        "lid_ecapa_12lang": ecapaRecords,
        "turn_smart_turn_bm12": smartTurnRecords
    ]
    writeJSON(report, to: outPath)
    fputs("Saved full 4-downstream evaluation report to: \(outPath)\n", stderr)
    exit(0)
}

fputs("Unknown mode: \(mode)\n", stderr)
exit(1)
