// verify_macos_punct.swift — Native Apple Silicon ONNX Runtime 1.28.2 verifier & benchmark for BEL-463.
//
// Compiles directly against vendored `onnxruntime.framework` (1.28.2, zero CocoaPods, zero Python at runtime):
//   swiftc -O -parse-as-library \
//     -module-cache-path /tmp/swift-modcache-bel463 \
//     -F app/native/vendor/onnxruntime-libs/macos/onnxruntime.xcframework/macos-arm64_x86_64 \
//     -framework onnxruntime -framework Foundation -lc++ \
//     -Xlinker -rpath -Xlinker "$PWD/app/native/vendor/onnxruntime-libs/macos/onnxruntime.xcframework/macos-arm64_x86_64" \
//     eval/colab/bel463/verify_macos_punct.swift \
//     -o .local/w3t3-work/verify_macos_punct
//
// Modes:
//   1. Full matrix benchmark + tokenizer self-test:
//      verify_macos_punct --bench <model.onnx> [--vocab <vocab.tsv>] [--lengths 32,64,128] [--threads 1,2,4] [--warmup 15] [--iters 80] [--json-out <out.json>]
//   2. Isolated single-session run (for clean `/usr/bin/time -l` Peak RSS & cold load measurement):
//      verify_macos_punct --single <model.onnx> [--vocab <vocab.tsv>] --len 64 --threads 2 --warmup 10 --iters 60

import Foundation
import Darwin
import onnxruntime

// MARK: - 1. Pure-Swift SentencePiece Unigram Viterbi Tokenizer (Flat UTF-8 Hash Table, Zero-Rewrite Spans)

final class SPUnigramTokenizer {
    private var table: [String: (id: Int32, score: Float)] = [:]
    private var maxPieceScalars: Int = 1
    let bosId: Int64
    let padId: Int64
    let eosId: Int64
    let unkId: Int64
    let vocabSize: Int
    private let metaspaceScalar = UnicodeScalar(0x2581)! // '▁'

    struct Encoded {
        let inputIds: [Int64]
        let attentionMask: [Int64]
        /// Inclusive-exclusive Unicode scalar span in the original raw string for each token.
        /// Special tokens (`<s>`, `</s>`) carry (-1, -1).
        let scalarSpans: [(Int, Int)]
    }

    init(tsvPath: String) throws {
        let content = try String(contentsOfFile: tsvPath, encoding: .utf8)
        var bos: Int64 = 0
        var pad: Int64 = 1
        var eos: Int64 = 2
        var unk: Int64 = 3
        var maxId = -1
        var maxLen = 1

        var dict: [String: (id: Int32, score: Float)] = [:]
        dict.reserveCapacity(32_768)

        content.enumerateLines { line, _ in
            guard !line.isEmpty else { return }
            let cols = line.split(separator: "\t", maxSplits: 2, omittingEmptySubsequences: false)
            guard cols.count >= 3, let tid = Int(cols[0]), let sc = Float(cols[2]) else { return }
            let piece = String(cols[1])
            if tid > maxId { maxId = tid }
            switch piece {
            case "<s>": bos = Int64(tid); return
            case "<pad>": pad = Int64(tid); return
            case "</s>": eos = Int64(tid); return
            case "<unk>": unk = Int64(tid); return
            case "<mask>": return
            default: break
            }
            dict[piece] = (Int32(tid), sc)
            let sl = piece.unicodeScalars.count
            if sl > maxLen { maxLen = sl }
        }

        self.table = dict
        self.maxPieceScalars = min(maxLen, 32)
        self.bosId = bos
        self.padId = pad
        self.eosId = eos
        self.unkId = unk
        self.vocabSize = max(0, maxId + 1)
    }

    /// Encode raw text with exact Viterbi Unigram DP and track original scalar spans (0-char rewrite).
    func encode(_ raw: String, maxLen: Int = 256) -> Encoded {
        let rawScalars = Array(raw.unicodeScalars)
        if rawScalars.isEmpty {
            return Encoded(inputIds: [bosId, eosId], attentionMask: [1, 1], scalarSpans: [(-1, -1), (-1, -1)])
        }

        var normScalars: [UnicodeScalar] = []
        var rawStartOf: [Int] = []
        var rawEndOf: [Int] = []
        normScalars.reserveCapacity(rawScalars.count + 2)
        rawStartOf.reserveCapacity(rawScalars.count + 2)
        rawEndOf.reserveCapacity(rawScalars.count + 2)

        var idx = 0
        while idx < rawScalars.count && CharacterSet.whitespacesAndNewlines.contains(rawScalars[idx]) {
            idx += 1
        }
        if idx < rawScalars.count {
            normScalars.append(metaspaceScalar)
            rawStartOf.append(idx)
            rawEndOf.append(idx)
        }
        var inSpace = false
        while idx < rawScalars.count {
            let sc = rawScalars[idx]
            if CharacterSet.whitespacesAndNewlines.contains(sc) {
                if !inSpace {
                    normScalars.append(metaspaceScalar)
                    rawStartOf.append(idx)
                    rawEndOf.append(idx + 1)
                    inSpace = true
                } else if !rawEndOf.isEmpty {
                    rawEndOf[rawEndOf.count - 1] = idx + 1
                }
            } else {
                inSpace = false
                normScalars.append(sc)
                rawStartOf.append(idx)
                rawEndOf.append(idx + 1)
            }
            idx += 1
        }
        if normScalars.count > 1 && normScalars.last == metaspaceScalar {
            normScalars.removeLast()
            rawStartOf.removeLast()
            rawEndOf.removeLast()
        }

        let normStr = String(String.UnicodeScalarView(normScalars))
        let sv = normStr.unicodeScalars
        var strIndices: [String.UnicodeScalarView.Index] = []
        strIndices.reserveCapacity(normScalars.count + 1)
        var curIdx = sv.startIndex
        for _ in 0..<normScalars.count {
            strIndices.append(curIdx)
            curIdx = sv.index(after: curIdx)
        }
        strIndices.append(sv.endIndex)

        let n = normScalars.count
        var bestScore = [Float](repeating: -.infinity, count: n + 1)
        var bestPrev = [Int](repeating: -1, count: n + 1)
        var bestTok = [Int32](repeating: Int32(unkId), count: n + 1)
        bestScore[0] = 0.0
        let unkPenalty: Float = -25.0

        for i in 0..<n {
            let baseScore = bestScore[i]
            guard baseScore.isFinite else { continue }
            var matchedAny = false
            let lim = min(n, i + maxPieceScalars)
            for j in (i + 1)...lim {
                let sub = String(sv[strIndices[i]..<strIndices[j]])
                if let entry = table[sub] {
                    matchedAny = true
                    let cand = baseScore + entry.score
                    if cand > bestScore[j] {
                        bestScore[j] = cand
                        bestPrev[j] = i
                        bestTok[j] = entry.id
                    }
                }
            }
            if !matchedAny || bestScore[i + 1] == -.infinity {
                let cand = baseScore + unkPenalty
                if cand > bestScore[i + 1] {
                    bestScore[i + 1] = cand
                    bestPrev[i + 1] = i
                    bestTok[i + 1] = Int32(unkId)
                }
            }
        }

        var revIds: [Int64] = []
        var revSpans: [(Int, Int)] = []
        var cur = n
        while cur > 0 {
            let prev = bestPrev[cur]
            guard prev >= 0 else { break }
            let tok = Int64(bestTok[cur])
            var s0 = rawStartOf[prev]
            var s1 = rawEndOf[cur - 1]
            if normScalars[prev] == metaspaceScalar && prev + 1 < cur {
                s0 = rawStartOf[prev + 1]
            }
            if s1 < s0 { s1 = s0 }
            revIds.append(tok)
            revSpans.append((s0, s1))
            cur = prev
        }
        revIds.reverse()
        revSpans.reverse()

        let budget = max(0, maxLen - 2)
        if revIds.count > budget {
            revIds = Array(revIds.prefix(budget))
            revSpans = Array(revSpans.prefix(budget))
        }

        var ids: [Int64] = [bosId]
        var spans: [(Int, Int)] = [(-1, -1)]
        ids.append(contentsOf: revIds)
        spans.append(contentsOf: revSpans)
        ids.append(eosId)
        spans.append((-1, -1))
        let mask = [Int64](repeating: 1, count: ids.count)
        return Encoded(inputIds: ids, attentionMask: mask, scalarSpans: spans)
    }

    /// Snap a scalar cut index past trailing Unicode combining marks (\p{M}) for Thai/Arabic safety.
    static func snapPastCombining(_ scalars: [UnicodeScalar], _ idx: Int) -> Int {
        var i = max(0, min(idx, scalars.count))
        while i < scalars.count {
            let cat = scalars[i].properties.generalCategory
            if cat == .nonspacingMark || cat == .spacingMark || cat == .enclosingMark {
                i += 1
            } else {
                break
            }
        }
        return i
    }
}

// MARK: - 2. High-Resolution Wall & Process CPU Timers

func nowProcessCpuMs() -> Double {
    var ts = timespec()
    clock_gettime(CLOCK_PROCESS_CPUTIME_ID, &ts)
    return Double(ts.tv_sec) * 1000.0 + Double(ts.tv_nsec) / 1_000_000.0
}

func currentLoadAvg1m() -> Double {
    var avgs = [Double](repeating: 0, count: 3)
    let n = getloadavg(&avgs, 3)
    return n >= 1 ? avgs[0] : -1.0
}

// MARK: - 3. Direct ONNX Runtime 1.28.2 C-API Session

final class MTPunctOrtSession {
    private let api: UnsafePointer<OrtApi>
    private let env: OpaquePointer
    private let memInfo: OpaquePointer
    private let session: OpaquePointer
    let loadMs: Double
    let loadCpuMs: Double

    init(modelPath: String, intraThreads: Int32, allowSpinning: Bool = false) throws {
        let t0 = CFAbsoluteTimeGetCurrent()
        let c0 = nowProcessCpuMs()
        guard let base = OrtGetApiBase(),
              let getApi = base.pointee.GetApi,
              let apiPtr = getApi(UInt32(ORT_API_VERSION)) else {
            throw NSError(domain: "MTPunctOrt", code: 1, userInfo: [NSLocalizedDescriptionKey: "OrtGetApiBase failed"])
        }
        let a = apiPtr.pointee

        func check(_ st: OpaquePointer?, _ label: String) throws {
            if let st {
                let msg = a.GetErrorMessage?(st).map { String(cString: $0) } ?? "unknown ORT error"
                a.ReleaseStatus?(st)
                throw NSError(domain: "MTPunctOrt", code: 2, userInfo: [NSLocalizedDescriptionKey: "\(label): \(msg)"])
            }
        }

        var envPtr: OpaquePointer? = nil
        try check(a.CreateEnv?(ORT_LOGGING_LEVEL_WARNING, "mt_punct_bench", &envPtr), "CreateEnv")
        guard let e = envPtr else {
            throw NSError(domain: "MTPunctOrt", code: 3, userInfo: [NSLocalizedDescriptionKey: "nil OrtEnv"])
        }

        var memPtr: OpaquePointer? = nil
        do {
            try check(a.CreateCpuMemoryInfo?(OrtArenaAllocator, OrtMemTypeDefault, &memPtr), "CreateCpuMemoryInfo")
        } catch {
            a.ReleaseEnv?(e)
            throw error
        }
        guard let m = memPtr else {
            a.ReleaseEnv?(e)
            throw NSError(domain: "MTPunctOrt", code: 4, userInfo: [NSLocalizedDescriptionKey: "nil OrtMemoryInfo"])
        }

        var optsPtr: OpaquePointer? = nil
        do {
            try check(a.CreateSessionOptions?(&optsPtr), "CreateSessionOptions")
        } catch {
            a.ReleaseMemoryInfo?(m); a.ReleaseEnv?(e)
            throw error
        }
        guard let opts = optsPtr else {
            a.ReleaseMemoryInfo?(m); a.ReleaseEnv?(e)
            throw NSError(domain: "MTPunctOrt", code: 5, userInfo: [NSLocalizedDescriptionKey: "nil SessionOptions"])
        }
        defer { a.ReleaseSessionOptions?(opts) }

        try check(a.SetIntraOpNumThreads?(opts, intraThreads), "SetIntraOpNumThreads")
        try check(a.SetInterOpNumThreads?(opts, 1), "SetInterOpNumThreads")
        try check(a.SetSessionGraphOptimizationLevel?(opts, ORT_ENABLE_ALL), "SetGraphOptLevel")
        if !allowSpinning {
            let spinKey = "session.intra_op.allow_spinning"
            let spinVal = "0"
            let stSpin: OpaquePointer? = spinKey.withCString { k in
                spinVal.withCString { v in
                    a.AddSessionConfigEntry?(opts, k, v)
                }
            }
            try check(stSpin, "AddSessionConfigEntry(allow_spinning)")
        }

        var sessPtr: OpaquePointer? = nil
        do {
            let st: OpaquePointer? = modelPath.withCString { cPath in
                a.CreateSession?(e, cPath, opts, &sessPtr)
            }
            try check(st, "CreateSession(\(modelPath))")
        } catch {
            a.ReleaseMemoryInfo?(m); a.ReleaseEnv?(e)
            throw error
        }
        guard let s = sessPtr else {
            a.ReleaseMemoryInfo?(m); a.ReleaseEnv?(e)
            throw NSError(domain: "MTPunctOrt", code: 6, userInfo: [NSLocalizedDescriptionKey: "nil OrtSession"])
        }

        self.api = apiPtr
        self.env = e
        self.memInfo = m
        self.session = s
        self.loadMs = (CFAbsoluteTimeGetCurrent() - t0) * 1000.0
        self.loadCpuMs = nowProcessCpuMs() - c0
    }

    deinit {
        api.pointee.ReleaseSession?(session)
        api.pointee.ReleaseMemoryInfo?(memInfo)
        api.pointee.ReleaseEnv?(env)
    }

    struct RunResult {
        let tokenLogitsCount: Int
        let tailHoldLogit: Float
        let finite: Bool
        let wallMs: Double
        let cpuMs: Double
    }

    func run(inputIds: [Int64], attentionMask: [Int64]) throws -> RunResult {
        let seqLen = inputIds.count
        precondition(attentionMask.count == seqLen)
        let a = api.pointee

        func check(_ st: OpaquePointer?, _ label: String) throws {
            if let st {
                let msg = a.GetErrorMessage?(st).map { String(cString: $0) } ?? "unknown ORT error"
                a.ReleaseStatus?(st)
                throw NSError(domain: "MTPunctOrt", code: 10, userInfo: [NSLocalizedDescriptionKey: "\(label): \(msg)"])
            }
        }

        var idsBuf = inputIds
        var maskBuf = attentionMask
        let dims: [Int64] = [1, Int64(seqLen)]
        let byteLen = seqLen * MemoryLayout<Int64>.size

        var idsTensor: OpaquePointer? = nil
        var maskTensor: OpaquePointer? = nil

        let st1: OpaquePointer? = idsBuf.withUnsafeMutableBytes { raw in
            dims.withUnsafeBufferPointer { dPtr in
                a.CreateTensorWithDataAsOrtValue?(
                    memInfo, raw.baseAddress, byteLen, dPtr.baseAddress, 2,
                    ONNX_TENSOR_ELEMENT_DATA_TYPE_INT64, &idsTensor
                )
            }
        }
        try check(st1, "CreateIdsTensor")
        guard let idsVal = idsTensor else {
            throw NSError(domain: "MTPunctOrt", code: 11, userInfo: [NSLocalizedDescriptionKey: "nil idsVal"])
        }
        defer { a.ReleaseValue?(idsVal) }

        let st2: OpaquePointer? = maskBuf.withUnsafeMutableBytes { raw in
            dims.withUnsafeBufferPointer { dPtr in
                a.CreateTensorWithDataAsOrtValue?(
                    memInfo, raw.baseAddress, byteLen, dPtr.baseAddress, 2,
                    ONNX_TENSOR_ELEMENT_DATA_TYPE_INT64, &maskTensor
                )
            }
        }
        try check(st2, "CreateMaskTensor")
        guard let maskVal = maskTensor else {
            throw NSError(domain: "MTPunctOrt", code: 12, userInfo: [NSLocalizedDescriptionKey: "nil maskVal"])
        }
        defer { a.ReleaseValue?(maskVal) }

        var outVals: [OpaquePointer?] = [nil, nil]
        let t0 = CFAbsoluteTimeGetCurrent()
        let c0 = nowProcessCpuMs()
        let runSt: OpaquePointer? = "input_ids".withCString { cIds in
            "attention_mask".withCString { cMask in
                "token_logits".withCString { cTokOut in
                    "tail_hold_logit".withCString { cHoldOut in
                        let inNames: [UnsafePointer<CChar>?] = [cIds, cMask]
                        let outNames: [UnsafePointer<CChar>?] = [cTokOut, cHoldOut]
                        let inVals: [OpaquePointer?] = [idsVal, maskVal]
                        return inNames.withUnsafeBufferPointer { inNP in
                            outNames.withUnsafeBufferPointer { outNP in
                                inVals.withUnsafeBufferPointer { inVP in
                                    outVals.withUnsafeMutableBufferPointer { outVP in
                                        a.Run?(
                                            session, nil,
                                            inNP.baseAddress, inVP.baseAddress, 2,
                                            outNP.baseAddress, 2, outVP.baseAddress
                                        )
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
        let wallMs = (CFAbsoluteTimeGetCurrent() - t0) * 1000.0
        let cpuMs = nowProcessCpuMs() - c0
        try check(runSt, "SessionRun")

        guard let tokOut = outVals[0], let holdOut = outVals[1] else {
            if let v = outVals[0] { a.ReleaseValue?(v) }
            if let v = outVals[1] { a.ReleaseValue?(v) }
            throw NSError(domain: "MTPunctOrt", code: 13, userInfo: [NSLocalizedDescriptionKey: "missing outputs"])
        }
        defer {
            a.ReleaseValue?(tokOut)
            a.ReleaseValue?(holdOut)
        }

        var tokData: UnsafeMutableRawPointer? = nil
        var holdData: UnsafeMutableRawPointer? = nil
        try check(a.GetTensorMutableData?(tokOut, &tokData), "GetTokData")
        try check(a.GetTensorMutableData?(holdOut, &holdData), "GetHoldData")
        guard let tPtr = tokData?.assumingMemoryBound(to: Float.self),
              let hPtr = holdData?.assumingMemoryBound(to: Float.self) else {
            throw NSError(domain: "MTPunctOrt", code: 14, userInfo: [NSLocalizedDescriptionKey: "nil output data"])
        }

        let tokCount = seqLen * 6
        var allFinite = hPtr.pointee.isFinite
        if allFinite {
            for i in 0..<tokCount {
                if !tPtr[i].isFinite { allFinite = false; break }
            }
        }
        return RunResult(
            tokenLogitsCount: tokCount,
            tailHoldLogit: hPtr.pointee,
            finite: allFinite,
            wallMs: wallMs,
            cpuMs: cpuMs
        )
    }
}

// MARK: - 4. Stats & CLI Harness

func percentile(_ sorted: [Double], _ p: Double) -> Double {
    guard !sorted.isEmpty else { return 0.0 }
    let idx = min(sorted.count - 1, max(0, Int(ceil(p * Double(sorted.count))) - 1))
    return sorted[idx]
}

func makeSyntheticInput(seqLen: Int, vocabSize: Int = 28_000) -> ([Int64], [Int64]) {
    var ids = [Int64](repeating: 0, count: seqLen)
    let mask = [Int64](repeating: 1, count: seqLen)
    ids[0] = 0
    var state: UInt64 = 0x463_1234_5678
    for i in 1..<(seqLen - 1) {
        state = state &* 6364136223846793005 &+ 1442695040888963407
        let tok = Int64((state >> 16) % UInt64(max(10, vocabSize - 4))) + 4
        ids[i] = tok
    }
    ids[seqLen - 1] = 2
    return (ids, mask)
}

func runTokenizerSelfTest(vocabPath: String) throws -> [String: Any] {
    let t0 = CFAbsoluteTimeGetCurrent()
    let tok = try SPUnigramTokenizer(tsvPath: vocabPath)
    let loadMs = (CFAbsoluteTimeGetCurrent() - t0) * 1000.0

    let samples: [(String, String)] = [
        ("en", "Mr. Zhang arrived at 5:30 p.m. Today v1.24 is ready"),
        ("zh", "你好吗今天的离线模型已经完成了"),
        ("th", "ดร. สมชาย วันนี้ฝนตกหนักพรุ่งนี้อากาศดี"),
        ("de", "z.B. 3.14 v1.24"),
        ("ru", "т.е. 3.14"),
        ("ar", "د. أحمد"),
    ]

    var sampleReports: [[String: Any]] = []
    let tBench0 = CFAbsoluteTimeGetCurrent()
    let loops = 200
    for _ in 0..<loops {
        for (_, text) in samples {
            _ = tok.encode(text)
        }
    }
    let avgTokUs = ((CFAbsoluteTimeGetCurrent() - tBench0) * 1_000_000.0) / Double(loops * samples.count)

    for (lang, text) in samples {
        let enc = tok.encode(text)
        let scalars = Array(text.unicodeScalars)
        var prevEnd = 0
        var spansValid = true
        for (st, ed) in enc.scalarSpans {
            if st == -1 && ed == -1 { continue }
            if st < 0 || ed > scalars.count || st > ed || st < prevEnd {
                spansValid = false
            }
            let safeCut = SPUnigramTokenizer.snapPastCombining(scalars, ed)
            if safeCut < scalars.count {
                let cat = scalars[safeCut].properties.generalCategory
                if cat == .nonspacingMark || cat == .spacingMark || cat == .enclosingMark {
                    spansValid = false
                }
            }
            prevEnd = max(prevEnd, ed)
        }
        precondition(spansValid, "Tokenizer span safety failed on \(lang)")
        sampleReports.append([
            "lang": lang,
            "num_tokens": enc.inputIds.count,
            "spans_valid": spansValid,
        ])
    }

    return [
        "vocab_size": tok.vocabSize,
        "vocab_load_ms": (loadMs * 100).rounded() / 100,
        "avg_tokenize_us": (avgTokUs * 10).rounded() / 10,
        "samples": sampleReports,
    ]
}

@main
struct VerifyMacOSPunct {
    static func main() {
        do {
            let args = Array(CommandLine.arguments.dropFirst())
            var mode = "bench"
            var modelPath = ""
            var vocabPath = ""
            var lengths = [32, 64, 128]
            var threadsList = [1, 2, 4]
            var warmup = 15
            var iters = 80
            var allowSpinning = false
            var jsonOut = ""

            var i = 0
            while i < args.count {
                switch args[i] {
                case "--bench":
                    mode = "bench"
                    i += 1
                    if i < args.count { modelPath = args[i] }
                case "--single":
                    mode = "single"
                    i += 1
                    if i < args.count { modelPath = args[i] }
                case "--vocab":
                    i += 1
                    if i < args.count { vocabPath = args[i] }
                case "--lengths":
                    i += 1
                    if i < args.count {
                        lengths = args[i].split(separator: ",").compactMap { Int($0) }
                    }
                case "--len":
                    i += 1
                    if i < args.count, let v = Int(args[i]) { lengths = [v] }
                case "--threads":
                    i += 1
                    if i < args.count {
                        threadsList = args[i].split(separator: ",").compactMap { Int($0) }
                    }
                case "--warmup":
                    i += 1
                    if i < args.count, let v = Int(args[i]) { warmup = v }
                case "--iters":
                    i += 1
                    if i < args.count, let v = Int(args[i]) { iters = v }
                case "--spin":
                    allowSpinning = true
                case "--json-out":
                    i += 1
                    if i < args.count { jsonOut = args[i] }
                default:
                    break
                }
                i += 1
            }

            guard !modelPath.isEmpty else {
                fputs("Usage: verify_macos_punct --bench|--single <model.onnx> [--vocab vocab.tsv] [--lengths 32,64,128] [--threads 1,2,4]\n", stderr)
                exit(2)
            }

            let attrs = try FileManager.default.attributesOfItem(atPath: modelPath)
            let fileBytes = (attrs[.size] as? NSNumber)?.int64Value ?? 0
            let fileMiB = Double(fileBytes) / (1024.0 * 1024.0)
            let hostLoad = currentLoadAvg1m()

            var tokReport: [String: Any]? = nil
            if !vocabPath.isEmpty {
                tokReport = try runTokenizerSelfTest(vocabPath: vocabPath)
            }

            var cells: [[String: Any]] = []
            var loadByThreads: [String: Any] = [:]

            for t in threadsList {
                let sess = try MTPunctOrtSession(modelPath: modelPath, intraThreads: Int32(t), allowSpinning: allowSpinning)
                loadByThreads["\(t)T"] = [
                    "wall_ms": (sess.loadMs * 100).rounded() / 100,
                    "cpu_ms": (sess.loadCpuMs * 100).rounded() / 100,
                ]
                for seqLen in lengths {
                    let (ids, mask) = makeSyntheticInput(seqLen: seqLen)
                    for _ in 0..<warmup {
                        let r = try sess.run(inputIds: ids, attentionMask: mask)
                        precondition(r.finite && r.tokenLogitsCount == seqLen * 6, "Invalid ORT output")
                    }
                    var wallTimes: [Double] = []
                    var cpuTimes: [Double] = []
                    wallTimes.reserveCapacity(iters)
                    cpuTimes.reserveCapacity(iters)
                    var lastHold: Float = 0
                    for _ in 0..<iters {
                        let r = try sess.run(inputIds: ids, attentionMask: mask)
                        precondition(r.finite, "Non-finite ORT output")
                        wallTimes.append(r.wallMs)
                        cpuTimes.append(r.cpuMs)
                        lastHold = r.tailHoldLogit
                    }
                    wallTimes.sort()
                    cpuTimes.sort()
                    let minMs = wallTimes.first ?? 0.0
                    let p50 = percentile(wallTimes, 0.50)
                    let p90 = percentile(wallTimes, 0.90)
                    let p99 = percentile(wallTimes, 0.99)
                    let mean = wallTimes.reduce(0.0, +) / Double(wallTimes.count)
                    let cpuP50 = percentile(cpuTimes, 0.50)
                    let cpuP90 = percentile(cpuTimes, 0.90)
                    print(String(
                        format: "MODEL=%@ (%.2f MiB) T=%d L=%3d loadWall=%5.2fms loadCpu=%5.2fms | wall min=%5.2f P50=%5.2f P90=%5.2fms | cpu P50=%5.2f P90=%5.2fms | hold=%.4f",
                        (modelPath as NSString).lastPathComponent, fileMiB, t, seqLen,
                        sess.loadMs, sess.loadCpuMs, minMs, p50, p90, cpuP50, cpuP90, lastHold
                    ))
                    cells.append([
                        "threads": t,
                        "seq_len": seqLen,
                        "load_wall_ms": (sess.loadMs * 100).rounded() / 100,
                        "load_cpu_ms": (sess.loadCpuMs * 100).rounded() / 100,
                        "wall_min_ms": (minMs * 1000).rounded() / 1000,
                        "wall_p50_ms": (p50 * 1000).rounded() / 1000,
                        "wall_p90_ms": (p90 * 1000).rounded() / 1000,
                        "wall_p99_ms": (p99 * 1000).rounded() / 1000,
                        "wall_mean_ms": (mean * 1000).rounded() / 1000,
                        "cpu_p50_ms": (cpuP50 * 1000).rounded() / 1000,
                        "cpu_p90_ms": (cpuP90 * 1000).rounded() / 1000,
                        "iters": iters,
                    ])
                }
            }

            if let tr = tokReport {
                print(String(
                    format: "TOKENIZER vocab=%d loadMs=%.2f avgTokenizeUs=%.1f spansValid=true",
                    tr["vocab_size"] as? Int ?? 0,
                    tr["vocab_load_ms"] as? Double ?? 0,
                    tr["avg_tokenize_us"] as? Double ?? 0
                ))
            }

            if !jsonOut.isEmpty {
                var payload: [String: Any] = [
                    "mode": mode,
                    "model_path": modelPath,
                    "model_bytes": fileBytes,
                    "model_mib": (fileMiB * 1000).rounded() / 1000,
                    "ort_api_version": Int(ORT_API_VERSION),
                    "allow_spinning": allowSpinning,
                    "host_loadavg_1m": (hostLoad * 100).rounded() / 100,
                    "load_ms_by_threads": loadByThreads,
                    "cells": cells,
                ]
                if let tr = tokReport {
                    payload["tokenizer"] = tr
                }
                let data = try JSONSerialization.data(withJSONObject: payload, options: [.prettyPrinted, .sortedKeys])
                try data.write(to: URL(fileURLWithPath: jsonOut))
            }
        } catch {
            fputs("ERROR: \(error)\n", stderr)
            exit(1)
        }
    }
}
