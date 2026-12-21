// app/native/punct-seg.swift — BEL-472 端侧 12+1 语流式标点与边界切分器（domain-design §2.4 Rule 15 + §2.9 Rule 5）
//
// 架构红线（2026-12-21 D2 人类批准试行）：
//   1. 纯本机离线（$0，文字绝不离开设备）：
//      - 模型：6 层 MiniLMv2-H384 INT8 ONNX（punct_12lang_6l_v2_int8.onnx 26.81 MiB + 42k vocab.tsv 1.02 MiB，MIT 基座，opset 17 / ir 8）。
//      - 运行时：复用现役 onnxruntime.framework 1.28.2（intraThreads=2, allow_spinning=0，零新二进制增量）。
//   2. 零改写与字符守恒硬不变量（Zero-Rewrite & Character-Conservation Law）：
//      - 纯边界/标点标注器，绝不改写、纠错、删除或重排输入中的任何非标点字符。
//      - 泰语/阿拉伯语组合变音符（\p{M}）边界强制前对齐（snapPastCombining），绝不往泰语注入西文句点 `.`。
//      - 运行时自检 verifyConservation 兜底：若出现任何非标点字符不守恒，立刻返回 ok=false 回落 streamCutter。
//   3. 硬件分档与内存告警逐出：
//      - high_spec (≥8 GB) / desktop_pro 默认启用；standard (6 GB) 留开关并在 30 分钟 Jetsam 压测后再默认开启。
//      - 收到 iOS didReceiveMemoryWarningNotification 立即卸载 OrtSession（~79 MiB 立即归还），回落 streamCutter。
//   4. 零用户文案纪律：不输出任何面向用户的自然语言，仅回传协议码与结构化切分结果。
//
// 由 scripts/sync-app-assets.js 贴入 ViewController.swift。

import Foundation
#if os(iOS)
import UIKit
#endif
#if canImport(onnxruntime)
import onnxruntime
#endif

// MARK: - 1. Pure-Swift SentencePiece Unigram Viterbi Tokenizer (Bit-Exact Parity with Python)

final class MTPunctTokenizer {
    private let table: [String: (id: Int32, score: Float)]
    private let maxPieceScalars: Int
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

    init(tsvContent: String) {
        var bos: Int64 = 0
        var pad: Int64 = 1
        var eos: Int64 = 2
        var unk: Int64 = 3
        var maxId = -1
        var maxLen = 1

        var dict: [String: (id: Int32, score: Float)] = [:]
        dict.reserveCapacity(48_000)

        tsvContent.enumerateLines { line, _ in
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

    convenience init(tsvPath: String) throws {
        let content = try String(contentsOfFile: tsvPath, encoding: .utf8)
        self.init(tsvContent: content)
    }

    /// Encode raw text with exact Viterbi Unigram DP and track original Unicode scalar spans (0-char rewrite).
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

// MARK: - 2. Pure-Swift Zero-Rewrite Boundary & Punctuation Decoder (12+1 Languages)

enum MTPunctLabel: Int {
    case none = 0           // O
    case comma = 1          // COMMA
    case period = 2         // PERIOD
    case qmark = 3          // QMARK
    case holdIncomplete = 4 // HOLD_INCOMPLETE
    case noSplitAbbr = 5    // NO_SPLIT_ABBR
}

struct MTPunctDecodeOutput {
    let segments: [String]
    let tail: String
    let holdTail: Bool
    let tailHoldProb: Float
}

enum MTPunctDecoder {
    /// Calibrated sigmoid threshold from BEL-472 `model_meta.json` (`tau_hold = 0.26`).
    static let defaultTauHold: Float = 0.26

    static func sigmoid(_ x: Float) -> Float {
        if x >= 0 {
            let e = exp(-x)
            return 1.0 / (1.0 + e)
        } else {
            let e = exp(x)
            return e / (1.0 + e)
        }
    }

    static func baseLang(_ lang: String) -> String {
        let lower = lang.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard !lower.isEmpty else { return "en" }
        return lower.split(whereSeparator: { $0 == "-" || $0 == "_" }).first.map(String.init) ?? lower
    }

    /// Hardware-tier default enablement policy (BEL-472 D2):
    /// `high_spec` (>= 8 GB) & `desktop_pro` default-on; `standard` (6 GB) & `legacy` opt-in.
    static func defaultEnabledForTier(_ tier: String) -> Bool {
        tier == "high_spec" || tier == "desktop_pro"
    }

    private static let trailingPunctChars: Set<UnicodeScalar> = Set(
        ".,?!;:，。？！；：、؟…".unicodeScalars
    )

    private static func punctGlyph(for label: MTPunctLabel, langBase: String) -> String {
        switch label {
        case .comma:
            switch langBase {
            case "zh", "yue": return "，"
            case "ja": return "、"
            case "ar": return "،"
            case "th": return "" // Thai never inserts Western/CJK commas
            default: return ","
            }
        case .period:
            switch langBase {
            case "zh", "yue", "ja": return "。"
            case "th": return "" // Thai sentence boundaries are whitespace, NEVER Western '.'
            default: return "."
            }
        case .qmark:
            switch langBase {
            case "zh", "yue", "ja": return "？"
            case "ar": return "؟"
            case "th": return "" // Thai does not append Western '?'
            default: return "?"
            }
        case .none, .holdIncomplete, .noSplitAbbr:
            return ""
        }
    }

    private static func alreadyEndsWithPunct(_ slice: String) -> Bool {
        guard let last = slice.unicodeScalars.reversed().first(where: { !CharacterSet.whitespacesAndNewlines.contains($0) }) else {
            return false
        }
        return trailingPunctChars.contains(last)
    }

    /// Forward lookahead for already-punctuated ASR streams (e.g. SenseVoice ITN):
    /// returns true when the next non-whitespace scalar at `idx` is already punctuation,
    /// preventing duplicate punctuation injection (such as `，，` or `。。`).
    private static func nextScalarIsPunct(_ scalars: [UnicodeScalar], from idx: Int) -> Bool {
        var j = idx
        while j < scalars.count && CharacterSet.whitespacesAndNewlines.contains(scalars[j]) {
            j += 1
        }
        guard j < scalars.count else { return false }
        return trailingPunctChars.contains(scalars[j])
    }

    /// Defensive Rule 15 script guard: even when `lang` is auto/empty/en on mixed speech,
    /// never append Western/CJK punctuation immediately after a Thai Unicode scalar (`U+0E00...U+0E7F`).
    private static func endsWithThaiScript(_ slice: String) -> Bool {
        guard let last = slice.unicodeScalars.reversed().first(where: { !CharacterSet.whitespacesAndNewlines.contains($0) }) else {
            return false
        }
        return last.value >= 0x0E00 && last.value <= 0x0E7F
    }

    /// Decode token labels + tail_hold_logit into zero-rewrite segments and optional incomplete tail.
    static func decode(
        raw: String,
        spans: [(Int, Int)],
        labels: [Int],
        tailHoldLogit: Float,
        lang: String,
        flush: Bool,
        tauHold: Float = defaultTauHold
    ) -> MTPunctDecodeOutput? {
        let scalars = Array(raw.unicodeScalars)
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        let prob = sigmoid(tailHoldLogit)
        if trimmed.isEmpty {
            return MTPunctDecodeOutput(segments: [], tail: "", holdTail: false, tailHoldProb: prob)
        }
        guard spans.count == labels.count else { return nil }

        let langBase = baseLang(lang)
        var segments: [String] = []
        var curBuf = ""
        var cursor = 0
        var lastRealLabel: MTPunctLabel = .none

        // Walk content tokens (skip BOS/EOS where span == (-1, -1))
        for i in 0..<spans.count {
            let (s0, s1) = spans[i]
            if s0 < 0 || s1 < 0 || s1 > scalars.count { continue }
            let cut = MTPunctTokenizer.snapPastCombining(scalars, max(cursor, s1))
            let lbl = MTPunctLabel(rawValue: labels[i]) ?? .none
            lastRealLabel = lbl

            // Append raw slice up to `cut` untouched (zero character rewrite)
            if cut > cursor {
                curBuf.append(String(String.UnicodeScalarView(scalars[cursor..<cut])))
                cursor = cut
            }

            switch lbl {
            case .noSplitAbbr, .none, .holdIncomplete:
                break
            case .comma:
                let glyph = punctGlyph(for: .comma, langBase: langBase)
                if !glyph.isEmpty
                    && !alreadyEndsWithPunct(curBuf)
                    && !nextScalarIsPunct(scalars, from: cursor)
                    && !endsWithThaiScript(curBuf)
                {
                    curBuf.append(glyph)
                }
            case .period, .qmark:
                if nextScalarIsPunct(scalars, from: cursor) {
                    // Consume existing raw trailing punctuation into the closing segment
                    // so we neither double-insert nor leave stray leading punct on the next segment.
                    var j = cursor
                    while j < scalars.count && CharacterSet.whitespacesAndNewlines.contains(scalars[j]) {
                        j += 1
                    }
                    let punctStart = j
                    while j < scalars.count && trailingPunctChars.contains(scalars[j]) {
                        j += 1
                    }
                    if j > punctStart {
                        curBuf.append(String(String.UnicodeScalarView(scalars[cursor..<j])))
                        cursor = j
                    }
                } else {
                    let glyph = punctGlyph(for: lbl, langBase: langBase)
                    if !glyph.isEmpty && !alreadyEndsWithPunct(curBuf) && !endsWithThaiScript(curBuf) {
                        curBuf.append(glyph)
                    }
                }
                let seg = curBuf.trimmingCharacters(in: .whitespacesAndNewlines)
                if !seg.isEmpty {
                    segments.append(seg)
                }
                curBuf = ""
                // Advance cursor past whitespace separating sentences so next segment starts cleanly
                while cursor < scalars.count && CharacterSet.whitespacesAndNewlines.contains(scalars[cursor]) {
                    cursor += 1
                }
            }
        }

        // Preserve any remaining suffix beyond maxLen budget untouched (character-conservation law!)
        if cursor < scalars.count {
            curBuf.append(String(String.UnicodeScalarView(scalars[cursor..<scalars.count])))
        }

        let rem = curBuf.trimmingCharacters(in: .whitespacesAndNewlines)
        var tail = ""
        var holdTail = false
        if !rem.isEmpty {
            let shouldHold = !flush && (prob >= tauHold || lastRealLabel == .holdIncomplete)
            if shouldHold {
                tail = rem
                holdTail = true
            } else {
                segments.append(rem)
            }
        }

        // Hard invariant self-check: non-punctuation characters must be 100% conserved in exact order
        guard verifyConservation(raw: raw, segments: segments, tail: tail) else {
            return nil
        }

        return MTPunctDecodeOutput(segments: segments, tail: tail, holdTail: holdTail, tailHoldProb: prob)
    }

    /// Character-conservation verifier: strips whitespace & punctuation and compares remaining Unicode scalars byte-for-byte.
    static func verifyConservation(raw: String, segments: [String], tail: String) -> Bool {
        func canonical(_ s: String) -> [UInt32] {
            var out: [UInt32] = []
            out.reserveCapacity(s.unicodeScalars.count)
            for sc in s.unicodeScalars {
                if CharacterSet.whitespacesAndNewlines.contains(sc) { continue }
                if trailingPunctChars.contains(sc) { continue }
                out.append(sc.value)
            }
            return out
        }
        let joined = segments.joined(separator: " ") + (tail.isEmpty ? "" : " " + tail)
        return canonical(raw) == canonical(joined)
    }
}

// MARK: - 3. Direct ONNX Runtime 1.28.2 C-API Session

#if canImport(onnxruntime)
final class MTPunctOrtSession {
    private let api: UnsafePointer<OrtApi>
    private let env: OpaquePointer
    private let memInfo: OpaquePointer
    private let session: OpaquePointer

    init(modelPath: String, intraThreads: Int32 = 2) throws {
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
        try check(a.CreateEnv?(ORT_LOGGING_LEVEL_WARNING, "mt_punct_v2", &envPtr), "CreateEnv")
        guard let e = envPtr else {
            throw NSError(domain: "MTPunctOrt", code: 3, userInfo: [NSLocalizedDescriptionKey: "nil OrtEnv"])
        }

        var memPtr: OpaquePointer? = nil
        do {
            try check(a.CreateCpuMemoryInfo?(OrtArenaAllocator, OrtMemTypeDefault, &memPtr), "CreateCpuMemoryInfo")
        } catch {
            a.ReleaseEnv?(e); throw error
        }
        guard let m = memPtr else {
            a.ReleaseEnv?(e)
            throw NSError(domain: "MTPunctOrt", code: 4, userInfo: [NSLocalizedDescriptionKey: "nil OrtMemoryInfo"])
        }

        var optsPtr: OpaquePointer? = nil
        do {
            try check(a.CreateSessionOptions?(&optsPtr), "CreateSessionOptions")
        } catch {
            a.ReleaseMemoryInfo?(m); a.ReleaseEnv?(e); throw error
        }
        guard let opts = optsPtr else {
            a.ReleaseMemoryInfo?(m); a.ReleaseEnv?(e)
            throw NSError(domain: "MTPunctOrt", code: 5, userInfo: [NSLocalizedDescriptionKey: "nil SessionOptions"])
        }
        defer { a.ReleaseSessionOptions?(opts) }

        try check(a.SetIntraOpNumThreads?(opts, intraThreads), "SetIntraOpNumThreads")
        try check(a.SetInterOpNumThreads?(opts, 1), "SetInterOpNumThreads")
        try check(a.SetSessionGraphOptimizationLevel?(opts, ORT_ENABLE_ALL), "SetGraphOptLevel")
        let spinKey = "session.intra_op.allow_spinning"
        let spinVal = "0"
        let stSpin: OpaquePointer? = spinKey.withCString { k in
            spinVal.withCString { v in a.AddSessionConfigEntry?(opts, k, v) }
        }
        try check(stSpin, "AddSessionConfigEntry")

        var sessPtr: OpaquePointer? = nil
        do {
            let st: OpaquePointer? = modelPath.withCString { cPath in
                a.CreateSession?(e, cPath, opts, &sessPtr)
            }
            try check(st, "CreateSession")
        } catch {
            a.ReleaseMemoryInfo?(m); a.ReleaseEnv?(e); throw error
        }
        guard let s = sessPtr else {
            a.ReleaseMemoryInfo?(m); a.ReleaseEnv?(e)
            throw NSError(domain: "MTPunctOrt", code: 6, userInfo: [NSLocalizedDescriptionKey: "nil OrtSession"])
        }

        self.api = apiPtr
        self.env = e
        self.memInfo = m
        self.session = s
    }

    deinit {
        api.pointee.ReleaseSession?(session)
        api.pointee.ReleaseMemoryInfo?(memInfo)
        api.pointee.ReleaseEnv?(env)
    }

    func infer(inputIds: [Int64], attentionMask: [Int64]) throws -> (labels: [Int], tailHoldLogit: Float) {
        let seqLen = inputIds.count
        guard seqLen > 0, attentionMask.count == seqLen else {
            throw NSError(domain: "MTPunctOrt", code: 9, userInfo: [NSLocalizedDescriptionKey: "invalid seqLen"])
        }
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

        var maskTensor: OpaquePointer? = nil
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

        let tailHoldLogit = hPtr.pointee
        guard tailHoldLogit.isFinite else {
            throw NSError(domain: "MTPunctOrt", code: 15, userInfo: [NSLocalizedDescriptionKey: "non-finite tailHoldLogit"])
        }

        var labels = [Int](repeating: 0, count: seqLen)
        for s in 0..<seqLen {
            var bestC = 0
            var bestV = tPtr[s * 6]
            guard bestV.isFinite else {
                throw NSError(domain: "MTPunctOrt", code: 16, userInfo: [NSLocalizedDescriptionKey: "non-finite token logit"])
            }
            for c in 1..<6 {
                let v = tPtr[s * 6 + c]
                guard v.isFinite else {
                    throw NSError(domain: "MTPunctOrt", code: 16, userInfo: [NSLocalizedDescriptionKey: "non-finite token logit"])
                }
                if v > bestV {
                    bestV = v
                    bestC = c
                }
            }
            labels[s] = bestC
        }
        return (labels, tailHoldLogit)
    }
}
#endif

// MARK: - 4. Host Singleton (MTDevicePunct)

#if !MT_PUNCT_TEST_ONLY
final class MTDevicePunct: @unchecked Sendable {
    static let shared = MTDevicePunct()

    var emitState: ((String, String?) -> Void)?
    var emitProgress: ((Double, String, String?) -> Void)?

    struct FileSpec {
        let path: String
        let url: String
        let size: Int
        let sha256: String
    }

    struct ModelSpec {
        let dir: String
        let model: String
        let vocab: String
        let tauHold: Float
        let files: [FileSpec]
    }

    private let inferQueue = DispatchQueue(label: "mt.punct.infer", qos: .userInitiated)
    private let stateLock = NSLock()
    private var spec: ModelSpec?
    private var tokenizer: MTPunctTokenizer?
#if canImport(onnxruntime)
    private var ortSession: MTPunctOrtSession?
#endif
    private var memObserver: NSObjectProtocol?

    private init() {
#if os(iOS)
        memObserver = NotificationCenter.default.addObserver(
            forName: UIApplication.didReceiveMemoryWarningNotification,
            object: nil,
            queue: nil
        ) { [weak self] _ in
            self?.evictForMemoryWarning()
        }
#endif
    }

    private var root: URL {
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
            ?? FileManager.default.temporaryDirectory
        return base.appendingPathComponent("mt-punct", isDirectory: true)
    }

    private func parse(_ v: Any?) -> ModelSpec? {
        let arr = (v as? [[String: Any]]) ?? (v.flatMap { [$0 as? [String: Any]].compactMap { $0 } } ?? [])
        guard let d = arr.first,
              let dir = d["dir"] as? String, !dir.isEmpty,
              let model = d["model"] as? String, !model.isEmpty,
              let vocab = d["vocab"] as? String, !vocab.isEmpty,
              let fs = d["files"] as? [[String: Any]], !fs.isEmpty else { return nil }
        let tau = (d["tauHold"] as? NSNumber)?.floatValue ?? MTPunctDecoder.defaultTauHold
        var files: [FileSpec] = []
        for f in fs {
            guard let p = f["path"] as? String, !p.isEmpty,
                  let u = f["url"] as? String, !u.isEmpty,
                  let sz = (f["size"] as? NSNumber)?.intValue, sz > 0,
                  let sha = f["sha256"] as? String, sha.count == 64 else { return nil }
            files.append(FileSpec(path: p, url: u, size: sz, sha256: sha))
        }
        return ModelSpec(dir: dir, model: model, vocab: vocab, tauHold: tau, files: files)
    }

    private func installed(_ m: ModelSpec) -> Bool {
        let d = root.appendingPathComponent(m.dir, isDirectory: true)
        let fm = FileManager.default
        guard fm.fileExists(atPath: d.appendingPathComponent(m.model).path),
              fm.fileExists(atPath: d.appendingPathComponent(m.vocab).path) else { return false }
        for f in m.files {
            if !fm.fileExists(atPath: d.appendingPathComponent(".installed-" + f.sha256.lowercased()).path) {
                return false
            }
        }
        return true
    }

    var isReady: Bool {
        stateLock.lock()
        defer { stateLock.unlock() }
#if canImport(onnxruntime)
        return ortSession != nil && tokenizer != nil
#else
        return false
#endif
    }

    func probe(models v: Any?) {
        guard let m = parse(v) else {
            emitState?("assets", "spec")
            return
        }
        stateLock.lock()
        spec = m
        stateLock.unlock()
        if installed(m) {
            if isReady {
                emitState?("ready", nil)
            } else {
                inferQueue.async { [weak self] in
                    guard let self else { return }
                    let ok = self.load()
                    DispatchQueue.main.async {
                        self.emitState?(ok ? "ready" : "failed", ok ? nil : "load")
                    }
                }
            }
        } else {
            emitState?("assets", nil)
        }
    }

    func install(models v: Any?) {
        guard let m = parse(v) else {
            emitProgress?(0.0, "failed", "spec")
            emitState?("failed", "spec")
            return
        }
        stateLock.lock()
        spec = m
        stateLock.unlock()
        Task { [weak self] in
            guard let self else { return }
            if !self.installed(m) {
                let d = self.root.appendingPathComponent(m.dir, isDirectory: true)
                let preloadRoots = MTModelPreload.defaultSearchRoots(appGroupId: MTVaultNames.group)
                for f in m.files {
                    do {
                        if try MTModelPreload.seedArchiveIfAvailable(
                            fileName: f.path,
                            dirName: m.dir,
                            expectedSha256: f.sha256,
                            expectedSize: Int64(f.size),
                            destinationDir: d,
                            searchRoots: preloadRoots,
                            appGroupId: MTVaultNames.group
                        ) {
                            DispatchQueue.main.async { self.emitProgress?(0.95, "downloading", nil) }
                            continue
                        }
                        let unpackedEst = max(Int64(f.size) * 2, 48 * 1024 * 1024)
                        try MTStoragePreflight.requireSpace(at: d, unpackedBytes: unpackedEst)
                        try FileManager.default.createDirectory(at: d, withIntermediateDirectories: true)
                        guard let url = URL(string: f.url) else { throw URLError(.badURL) }
                        var lastEmit = 0.0
                        let tmp = try await MTDeviceSpeech.fetch(url, expectedSize: Int64(f.size)) { frac in
                            let now = Date().timeIntervalSince1970
                            guard now - lastEmit >= 0.25 else { return }
                            lastEmit = now
                            DispatchQueue.main.async { self.emitProgress?(frac * 0.9, "downloading", nil) }
                        }
                        do {
                            try MTStreamHash.verifyFile(tmp, expectedSha256: f.sha256, expectedSize: Int64(f.size))
                        } catch {
                            try? FileManager.default.removeItem(at: tmp)
                            throw error
                        }
                        let staging = d.deletingLastPathComponent().appendingPathComponent(".staging-\(m.dir)-\(UUID().uuidString)", isDirectory: true)
                        try FileManager.default.createDirectory(at: staging, withIntermediateDirectories: true)
                        do {
                            try MTStreamArchive.extract(fileAt: tmp, archiveName: f.path, into: staging)
                            try? FileManager.default.removeItem(at: tmp)
                            try FileManager.default.createDirectory(at: d, withIntermediateDirectories: true)
                            let items = try FileManager.default.contentsOfDirectory(at: staging, includingPropertiesForKeys: nil)
                            for item in items {
                                let dst = d.appendingPathComponent(item.lastPathComponent)
                                try? FileManager.default.removeItem(at: dst)
                                try FileManager.default.moveItem(at: item, to: dst)
                            }
                            try? FileManager.default.removeItem(at: staging)
                        } catch {
                            try? FileManager.default.removeItem(at: tmp)
                            try? FileManager.default.removeItem(at: staging)
                            throw error
                        }
                        FileManager.default.createFile(
                            atPath: d.appendingPathComponent(".installed-" + f.sha256.lowercased()).path,
                            contents: Data()
                        )
                        MTModelPreload.recordInstalledMirror(appGroupId: MTVaultNames.group, dirName: m.dir, sha256: f.sha256)
                    } catch {
                        let code = mtdlCode(error)
                        DispatchQueue.main.async {
                            self.emitProgress?(0.0, "failed", code)
                            self.emitState?("failed", code)
                        }
                        return
                    }
                }
            }
            let ok = self.load()
            DispatchQueue.main.async {
                if ok {
                    self.emitProgress?(1.0, "installed", nil)
                    self.emitState?("ready", nil)
                } else {
                    self.emitProgress?(0.0, "failed", "load")
                    self.emitState?("failed", "load")
                }
            }
        }
    }

    @discardableResult
    func load() -> Bool {
        stateLock.lock()
        let curSpec = spec
#if canImport(onnxruntime)
        if ortSession != nil && tokenizer != nil {
            stateLock.unlock()
            return true
        }
#endif
        stateLock.unlock()

        guard let m = curSpec, installed(m) else { return false }
#if canImport(onnxruntime)
        let d = root.appendingPathComponent(m.dir, isDirectory: true)
        let modelPath = d.appendingPathComponent(m.model).path
        let vocabPath = d.appendingPathComponent(m.vocab).path
        do {
            let tok = try MTPunctTokenizer(tsvPath: vocabPath)
            let sess = try MTPunctOrtSession(modelPath: modelPath, intraThreads: 2)
            stateLock.lock()
            self.tokenizer = tok
            self.ortSession = sess
            stateLock.unlock()
            return true
        } catch {
            return false
        }
#else
        return false
#endif
    }

    func unload() {
        stateLock.lock()
        tokenizer = nil
#if canImport(onnxruntime)
        ortSession = nil
#endif
        stateLock.unlock()
    }

    func evictForMemoryWarning() {
        let wasLoaded = isReady
        unload()
        if wasLoaded {
            DispatchQueue.main.async { [weak self] in
                self?.emitState?("evicted", "memory")
            }
        }
    }

    func segment(
        req: String,
        text: String,
        lang: String,
        flush: Bool,
        completion: @escaping ([String: Any]) -> Void
    ) {
        let t0 = CFAbsoluteTimeGetCurrent()
        inferQueue.async { [weak self] in
            guard let self else {
                DispatchQueue.main.async {
                    completion(["type": "punct-result", "req": req, "ok": false, "reason": "unloaded"])
                }
                return
            }
            self.stateLock.lock()
            let curSpec = self.spec
            let tok = self.tokenizer
#if canImport(onnxruntime)
            let sess = self.ortSession
#endif
            self.stateLock.unlock()

#if canImport(onnxruntime)
            guard let tok, let sess else {
                DispatchQueue.main.async {
                    completion(["type": "punct-result", "req": req, "ok": false, "reason": "not-loaded"])
                }
                return
            }
            let enc = tok.encode(text, maxLen: 256)
            do {
                let res = try sess.infer(inputIds: enc.inputIds, attentionMask: enc.attentionMask)
                let tau = curSpec?.tauHold ?? MTPunctDecoder.defaultTauHold
                guard let decoded = MTPunctDecoder.decode(
                    raw: text,
                    spans: enc.scalarSpans,
                    labels: res.labels,
                    tailHoldLogit: res.tailHoldLogit,
                    lang: lang,
                    flush: flush,
                    tauHold: tau
                ) else {
                    DispatchQueue.main.async {
                        completion(["type": "punct-result", "req": req, "ok": false, "reason": "conservation"])
                    }
                    return
                }
                let elapsedMs = Int(((CFAbsoluteTimeGetCurrent() - t0) * 1000.0).rounded())
                DispatchQueue.main.async {
                    completion([
                        "type": "punct-result",
                        "req": req,
                        "ok": true,
                        "segments": decoded.segments,
                        "tail": decoded.tail,
                        "holdTail": decoded.holdTail,
                        "tailHoldProb": Double(decoded.tailHoldProb),
                        "elapsedMs": elapsedMs,
                    ])
                }
            } catch {
                DispatchQueue.main.async {
                    completion(["type": "punct-result", "req": req, "ok": false, "reason": "infer"])
                }
            }
#else
            DispatchQueue.main.async {
                completion(["type": "punct-result", "req": req, "ok": false, "reason": "unsupported"])
            }
#endif
        }
    }
}
#endif
