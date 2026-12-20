// bench_kokoro_mem.swift — Native macOS ONNX Runtime 1.28 memory & latency ablation harness for BEL-466 Phase 0 (K0 -> K4).
// Links directly against app/native/ort-tts.swift + vendored onnxruntime.xcframework.
//
// Build (from repo root):
//   xcrun swiftc -O \
//     -F app/native/vendor/onnxruntime-libs/macos/onnxruntime.xcframework/macos-arm64_x86_64 \
//     -framework onnxruntime -lc++ \
//     -Xlinker -rpath -Xlinker @executable_path/../../app/native/vendor/onnxruntime-libs/macos/onnxruntime.xcframework/macos-arm64_x86_64 \
//     -module-cache-path /tmp/swift_modcache \
//     app/native/ort-tts.swift eval/colab/bel466/bench_kokoro_mem.swift -o .local/w3t6-work/bench_kokoro_mem

import Darwin
import Foundation
import onnxruntime

// MARK: - Darwin memory footprint probe (same kernel metric as iOS Jetsam & /usr/bin/time -l)

struct MemSample {
    let physFootprintMB: Double
    let residentMB: Double
}

func currentMemSample() -> MemSample {
    var info = task_vm_info_data_t()
    var count = mach_msg_type_number_t(MemoryLayout<task_vm_info_data_t>.size) / 4
    let kr = withUnsafeMutablePointer(to: &info) { ptr in
        ptr.withMemoryRebound(to: integer_t.self, capacity: Int(count)) {
            task_info(mach_task_self_, task_flavor_t(TASK_VM_INFO), $0, &count)
        }
    }
    if kr != KERN_SUCCESS {
        return MemSample(physFootprintMB: -1, residentMB: -1)
    }
    return MemSample(
        physFootprintMB: Double(info.phys_footprint) / 1_048_576.0,
        residentMB: Double(info.resident_size) / 1_048_576.0
    )
}

// MARK: - WAV writer (24 kHz mono PCM16)

func writeWav(_ path: String, samples: [Float], sampleRate: Int = 24000) {
    let count = samples.count
    let dataSize = UInt32(count * 2)
    var header = Data(capacity: 44)
    header.append(contentsOf: "RIFF".utf8)
    var chunkSize = 36 + dataSize; header.append(Data(bytes: &chunkSize, count: 4))
    header.append(contentsOf: "WAVE".utf8)
    header.append(contentsOf: "fmt ".utf8)
    var sub1: UInt32 = 16; header.append(Data(bytes: &sub1, count: 4))
    var audioFmt: UInt16 = 1; header.append(Data(bytes: &audioFmt, count: 2))
    var numCh: UInt16 = 1; header.append(Data(bytes: &numCh, count: 2))
    var sr32 = UInt32(sampleRate); header.append(Data(bytes: &sr32, count: 4))
    var byteRate = UInt32(sampleRate * 2); header.append(Data(bytes: &byteRate, count: 4))
    var blockAlign: UInt16 = 2; header.append(Data(bytes: &blockAlign, count: 2))
    var bps: UInt16 = 16; header.append(Data(bytes: &bps, count: 2))
    header.append(contentsOf: "data".utf8)
    var ds = dataSize; header.append(Data(bytes: &ds, count: 4))
    var pcm = Data(count: Int(dataSize))
    pcm.withUnsafeMutableBytes { raw in
        let dst = raw.bindMemory(to: Int16.self)
        for i in 0..<count {
            let clamped = max(-1.0, min(1.0, samples[i]))
            dst[i] = Int16(clamped * 32767.0)
        }
    }
    try! (header + pcm).write(to: URL(fileURLWithPath: path))
}

// MARK: - K3 Zero-Heap Mmap Sorted Binary Lexicon Frontend (BML1)

final class MTKokoroMmapFrontEnd {
    let data: Data
    let enCount: Int
    let zhCount: Int
    let maxZhLen: Int
    let enIndexOff: Int
    let zhIndexOff: Int
    let blobOff: Int
    let tokens: [String: Int64]
    let spaceId: Int64
    let idS: UInt8
    let idZ: UInt8
    let idT: UInt8
    let idD: UInt8
    let idSchwaI: UInt8
    let idI: UInt8
    let idNg: UInt8
    let idL: UInt8
    let idLowerI: UInt8
    let sibilantIds: Set<UInt8>
    let voicelessSIds: Set<UInt8>
    let voicelessEdIds: Set<UInt8>
    let letterPronIds: [Character: [UInt8]]
    let schwaId: UInt8
    let ffmpegIds: [UInt8]

    init?(binURL: URL, tokensURL: URL) {
        guard let d = try? Data(contentsOf: binURL, options: .mappedIfSafe),
              d.count >= 32,
              let tokStr = try? String(contentsOf: tokensURL, encoding: .utf8) else { return nil }
        var tokMap: [String: Int64] = [:]
        tokStr.enumerateLines { line, _ in
            guard !line.isEmpty else { return }
            if line.hasPrefix("  ") {
                if let id = Int64(line.dropFirst(2).trimmingCharacters(in: .whitespaces)) {
                    tokMap[" "] = id
                }
                return
            }
            let parts = line.split(separator: " ", maxSplits: 1, omittingEmptySubsequences: true)
            if parts.count == 2, let id = Int64(parts[1].trimmingCharacters(in: .whitespaces)) {
                tokMap[String(parts[0])] = id
            }
        }
        guard !tokMap.isEmpty else { return nil }

        let hdr = d.withUnsafeBytes { raw -> (UInt32, UInt32, UInt32, UInt32, UInt32, UInt32, UInt32, UInt32) in
            let p = raw.baseAddress!
            return (
                p.loadUnaligned(fromByteOffset: 0, as: UInt32.self),
                p.loadUnaligned(fromByteOffset: 4, as: UInt32.self),
                p.loadUnaligned(fromByteOffset: 8, as: UInt32.self),
                p.loadUnaligned(fromByteOffset: 12, as: UInt32.self),
                p.loadUnaligned(fromByteOffset: 16, as: UInt32.self),
                p.loadUnaligned(fromByteOffset: 20, as: UInt32.self),
                p.loadUnaligned(fromByteOffset: 24, as: UInt32.self),
                p.loadUnaligned(fromByteOffset: 28, as: UInt32.self)
            )
        }
        // "BML1" little-endian = 0x314C4D42
        guard hdr.0 == 0x314C4D42, hdr.1 == 1 else { return nil }

        self.data = d
        self.enCount = Int(hdr.2)
        self.zhCount = Int(hdr.3)
        self.maxZhLen = Int(hdr.4)
        self.enIndexOff = Int(hdr.5)
        self.zhIndexOff = Int(hdr.6)
        self.blobOff = Int(hdr.7)
        self.tokens = tokMap
        self.spaceId = tokMap[" "] ?? 16

        func tid(_ s: String) -> UInt8 { UInt8(tokMap[s] ?? 0) }
        self.idS = tid("s")
        self.idZ = tid("z")
        self.idT = tid("t")
        self.idD = tid("d")
        self.idSchwaI = tid("ᵻ")
        self.idI = tid("ɪ")
        self.idNg = tid("ŋ")
        self.idL = tid("l")
        self.idLowerI = tid("i")
        self.schwaId = tid("ə")
        self.sibilantIds = Set(["s", "z", "ʃ", "ʒ", "ʧ", "ʤ"].compactMap { tokMap[$0].map { UInt8($0) } })
        self.voicelessSIds = Set(["p", "t", "k", "f", "θ"].compactMap { tokMap[$0].map { UInt8($0) } })
        self.voicelessEdIds = Set(["p", "k", "f", "s", "ʃ", "ʧ", "θ"].compactMap { tokMap[$0].map { UInt8($0) } })

        let rawLetters: [Character: [String]] = [
            "a": ["A"], "b": ["b", "ˈ", "i"], "c": ["s", "ˈ", "i"], "d": ["d", "ˈ", "i"],
            "e": ["ˈ", "i"], "f": ["ˈ", "ɛ", "f"], "g": ["ʤ", "ˈ", "i"], "h": ["ˈ", "A", "ʧ"],
            "i": ["ˈ", "I"], "j": ["ʤ", "ˈ", "A"], "k": ["k", "ˈ", "A"], "l": ["ˈ", "ɛ", "l"],
            "m": ["ˈ", "ɛ", "m"], "n": ["ˈ", "ɛ", "n"], "o": ["ˈ", "O"], "p": ["p", "ˈ", "i"],
            "q": ["k", "j", "ˈ", "u"], "r": ["ˈ", "ɑ", "ɹ"], "s": ["ˈ", "ɛ", "s"], "t": ["t", "ˈ", "i"],
            "u": ["j", "ˈ", "u"], "v": ["v", "ˈ", "i"], "w": ["d", "ˈ", "ʌ", "b", "ᵊ", "l", "j", "u"],
            "x": ["ˈ", "ɛ", "k", "s"], "y": ["w", "ˈ", "I"], "z": ["z", "ˈ", "i"],
        ]
        var lp: [Character: [UInt8]] = [:]
        for (ch, syms) in rawLetters {
            lp[ch] = syms.compactMap { tokMap[$0].map { UInt8($0) } }
        }
        self.letterPronIds = lp
        let ffPrefix = ["ˈ", "ɛ", "f", "ˈ", "ɛ", "f"].compactMap { tokMap[$0].map { UInt8($0) } }
        let mpegFallback = ["ˈ", "ɛ", "m", "p", "ɛ", "ɡ"].compactMap { tokMap[$0].map { UInt8($0) } }
        self.ffmpegIds = ffPrefix + mpegFallback
    }

    /// Zero-allocation binary search directly over mmap bytes.
    private func lookupBytes(_ key: String, indexOff: Int, count: Int) -> [UInt8]? {
        guard count > 0 else { return nil }
        return key.utf8.withContiguousStorageIfAvailable { keyBuf -> [UInt8]? in
            return binarySearch(keyPtr: keyBuf.baseAddress!, keyLen: keyBuf.count, indexOff: indexOff, count: count)
        } ?? {
            let arr = Array(key.utf8)
            return arr.withUnsafeBufferPointer { keyBuf in
                binarySearch(keyPtr: keyBuf.baseAddress!, keyLen: keyBuf.count, indexOff: indexOff, count: count)
            }
        }()
    }

    private func binarySearch(keyPtr: UnsafePointer<UInt8>, keyLen: Int, indexOff: Int, count: Int) -> [UInt8]? {
        return data.withUnsafeBytes { raw -> [UInt8]? in
            guard let base = raw.baseAddress?.assumingMemoryBound(to: UInt8.self) else { return nil }
            var lo = 0
            var hi = count - 1
            while lo <= hi {
                let mid = (lo + hi) >> 1
                let recRel = Int(raw.loadUnaligned(fromByteOffset: indexOff + mid * 4, as: UInt32.self))
                let recPtr = base.advanced(by: blobOff + recRel)
                let recKeyLen = Int(recPtr[0])
                let recKeyPtr = recPtr.advanced(by: 1)
                let minLen = min(keyLen, recKeyLen)
                var cmp = Int(memcmp(keyPtr, recKeyPtr, minLen))
                if cmp == 0 {
                    cmp = keyLen - recKeyLen
                }
                if cmp == 0 {
                    let idsLen = Int(recKeyPtr[recKeyLen])
                    let idsPtr = recKeyPtr.advanced(by: recKeyLen + 1)
                    return Array(UnsafeBufferPointer(start: idsPtr, count: idsLen))
                } else if cmp < 0 {
                    hi = mid - 1
                } else {
                    lo = mid + 1
                }
            }
            return nil
        }
    }

    private func lookupEn(_ key: String) -> [UInt8]? {
        return lookupBytes(key, indexOff: enIndexOff, count: enCount)
    }

    private func lookupZh(_ key: String) -> [UInt8]? {
        return lookupBytes(key, indexOff: zhIndexOff, count: zhCount)
    }

    private func appendS(_ base: [UInt8]) -> [UInt8] {
        guard let last = base.last else { return base + [idZ] }
        if sibilantIds.contains(last) { return base + [idSchwaI, idZ] }
        if voicelessSIds.contains(last) { return base + [idS] }
        return base + [idZ]
    }

    private func appendEd(_ base: [UInt8]) -> [UInt8] {
        guard let last = base.last else { return base + [idD] }
        if last == idT || last == idD { return base + [idSchwaI, idD] }
        if voicelessEdIds.contains(last) { return base + [idT] }
        return base + [idD]
    }

    private func lookupEnglishWord(_ raw: String) -> (ids: [UInt8], oov: Bool) {
        let lower = raw.lowercased()
        if raw == "a" { return ([schwaId], false) }
        if raw.count == 1, let ch = lower.first, let lp = letterPronIds[ch] { return (lp, false) }
        if let hit = lookupEn(lower) { return (hit, false) }

        if lower.hasSuffix("'s") || lower.hasSuffix("’s") {
            let stem = String(lower.dropLast(2))
            if let hit = lookupEn(stem) { return (appendS(hit), false) }
        }
        if lower.count > 4 && lower.hasSuffix("ies") {
            let stem = String(lower.dropLast(3)) + "y"
            if let hit = lookupEn(stem) { return (hit + [idZ], false) }
        }
        if lower.count > 3 && lower.hasSuffix("es") {
            let stem1 = String(lower.dropLast(1))
            if let hit = lookupEn(stem1) { return (appendS(hit), false) }
            let stem2 = String(lower.dropLast(2))
            if let hit = lookupEn(stem2) { return (appendS(hit), false) }
        }
        if lower.count > 2 && lower.hasSuffix("s") {
            let stem = String(lower.dropLast(1))
            if let hit = lookupEn(stem) { return (appendS(hit), false) }
        }
        if lower.count > 4 && lower.hasSuffix("ied") {
            let stem = String(lower.dropLast(3)) + "y"
            if let hit = lookupEn(stem) { return (hit + [idD], false) }
        }
        if lower.count > 3 && lower.hasSuffix("ed") {
            let stem1 = String(lower.dropLast(1))
            if let hit = lookupEn(stem1) { return (appendEd(hit), false) }
            let stem2 = String(lower.dropLast(2))
            if let hit = lookupEn(stem2) { return (appendEd(hit), false) }
            if stem2.count >= 3 && stem2.last == stem2.dropLast().last {
                if let hit = lookupEn(String(stem2.dropLast())) { return (appendEd(hit), false) }
            }
        }
        if lower.count > 4 && lower.hasSuffix("ing") {
            let stem = String(lower.dropLast(3))
            if let hit = lookupEn(stem) { return (hit + [idI, idNg], false) }
            if let hit = lookupEn(stem + "e") { return (hit + [idI, idNg], false) }
            if stem.count >= 3 && stem.last == stem.dropLast().last {
                if let hit = lookupEn(String(stem.dropLast())) { return (hit + [idI, idNg], false) }
            }
        }
        if lower.count > 4 && lower.hasSuffix("ly") {
            let stem = String(lower.dropLast(2))
            if let hit = lookupEn(stem) { return (hit + [idL, idLowerI], false) }
        }
        let chars = Array(lower)
        if chars.count >= 5 {
            for split in stride(from: chars.count - 2, through: 2, by: -1) {
                let left = String(chars[0..<split])
                let right = String(chars[split..<chars.count])
                if let lHit = lookupEn(left), let rHit = lookupEn(right) {
                    return (lHit + rHit, false)
                }
            }
        }
        if lower == "ffmpeg" {
            if let mpeg = lookupEn("mpeg") {
                let ffPrefix = ["ˈ", "ɛ", "f", "ˈ", "ɛ", "f"].compactMap { tokens[$0].map { UInt8($0) } }
                return (ffPrefix + mpeg, false)
            }
            return (ffmpegIds, false)
        }
        var spelled: [UInt8] = []
        let sp = UInt8(spaceId)
        for ch in lower {
            if let lp = letterPronIds[ch] {
                if !spelled.isEmpty { spelled.append(sp) }
                spelled.append(contentsOf: lp)
            }
        }
        return (spelled, chars.count > 4)
    }

    private static func isCJK(_ ch: Character) -> Bool {
        guard let v = ch.unicodeScalars.first?.value else { return false }
        return (v >= 0x4E00 && v <= 0x9FFF) || (v >= 0x3400 && v <= 0x4DBF)
    }

    private static func isAsciiLetterOrApos(_ ch: Character) -> Bool {
        guard let v = ch.unicodeScalars.first?.value else { return false }
        return (v >= 0x41 && v <= 0x5A) || (v >= 0x61 && v <= 0x7A) || ch == "'" || ch == "’"
    }

    func phonemize(_ text: String, lang: String, maxTokens: Int = 150) -> MTKokoroFrontEnd.PhonemizeResult {
        let isZh = (lang == "zh") || MTKokoroTextNormalizer.hasCJK(text)
        let sid = isZh ? 3 : 0
        let norm = MTKokoroTextNormalizer.normalize(text, isChinese: isZh)
        let chars = Array(norm)
        let n = chars.count
        var pieces: [(ids: [Int64], sentEnd: Bool, clauseEnd: Bool)] = []
        var i = 0
        var oovLatin = 0
        var totalLatin = 0

        while i < n {
            let ch = chars[i]
            if MTKokoroMmapFrontEnd.isCJK(ch) {
                var j = i
                while j < n && MTKokoroMmapFrontEnd.isCJK(chars[j]) { j += 1 }
                var p = i
                while p < j {
                    var matchedLen = 0
                    var matchedIds: [UInt8]? = nil
                    let lim = min(maxZhLen, j - p)
                    for l in stride(from: lim, through: 1, by: -1) {
                        let sub = String(chars[p..<(p + l)])
                        if let ids = lookupZh(sub) {
                            matchedLen = l
                            matchedIds = ids
                            break
                        }
                    }
                    if let ids = matchedIds {
                        pieces.append((ids.map { Int64($0) }, false, false))
                        p += matchedLen
                    } else {
                        p += 1
                    }
                }
                i = j
            } else if MTKokoroMmapFrontEnd.isAsciiLetterOrApos(ch) && ch != "'" && ch != "’" {
                var j = i
                while j < n && MTKokoroMmapFrontEnd.isAsciiLetterOrApos(chars[j]) { j += 1 }
                var word = String(chars[i..<j])
                while word.hasSuffix("'") || word.hasSuffix("’") { word.removeLast() }
                if !word.isEmpty {
                    totalLatin += 1
                    let res = lookupEnglishWord(word)
                    if res.oov { oovLatin += 1 }
                    if !res.ids.isEmpty { pieces.append((res.ids.map { Int64($0) }, false, false)) }
                }
                i = j
            } else {
                let mapped: String?
                var sentEnd = false
                var clauseEnd = false
                switch ch {
                case "。", ".": mapped = "."; sentEnd = true
                case "！", "!": mapped = "!"; sentEnd = true
                case "？", "?": mapped = "?"; sentEnd = true
                case "，", "、", ",": mapped = ","; clauseEnd = true
                case "；", ";": mapped = ";"; clauseEnd = true
                case "：", ":": mapped = ":"; clauseEnd = true
                case "—": mapped = "—"; clauseEnd = true
                case "…": mapped = "…"; sentEnd = true
                default: mapped = nil
                }
                if let mp = mapped, let pid = tokens[mp] {
                    pieces.append(([pid], sentEnd, clauseEnd))
                }
                i += 1
            }
        }

        // Pack into chunks <= maxTokens, preserving >=40-token floor so short prefixes never collapse!
        var chunks: [[Int64]] = []
        var cur: [Int64] = []
        var lastBreakIdx: Int? = nil

        func flushCur() {
            guard !cur.isEmpty else { return }
            chunks.append([0] + cur + [0])
            cur.removeAll(keepingCapacity: true)
            lastBreakIdx = nil
        }

        for pc in pieces {
            let isPunct = pc.sentEnd || pc.clauseEnd
            let addSpace = !cur.isEmpty && !isPunct
            let needed = (addSpace ? 1 : 0) + pc.ids.count
            if !cur.isEmpty && cur.count + needed > maxTokens {
                if let brk = lastBreakIdx, brk >= 40 {
                    let head = Array(cur[..<brk])
                    let tail = Array(cur[brk...]).drop(while: { $0 == spaceId })
                    chunks.append([0] + head + [0])
                    cur = Array(tail)
                    lastBreakIdx = nil
                } else {
                    flushCur()
                }
            }
            if !cur.isEmpty && !isPunct { cur.append(spaceId) }
            cur.append(contentsOf: pc.ids)
            if (pc.sentEnd || pc.clauseEnd) && cur.count >= 40 {
                lastBreakIdx = cur.count
            }
        }
        flushCur()
        return MTKokoroFrontEnd.PhonemizeResult(chunks: chunks, sid: sid, oovLatinWords: oovLatin, totalLatinWords: totalLatin)
    }
}

// MARK: - Configurable ORT 1.28 C API Session

final class BenchOrtSession {
    let api: UnsafePointer<OrtApi>
    let env: OpaquePointer
    let memInfo: OpaquePointer
    let session: OpaquePointer
    let runOpts: OpaquePointer?
    let inputNames: [String]
    let outputNames: [String]

    init?(
        modelPath: String,
        intraThreads: Int32,
        disableMemPattern: Bool,
        disableCpuArena: Bool,
        arenaShrinkage: Bool,
        optBasic: Bool
    ) {
        guard let base = OrtGetApiBase(),
              let getApi = base.pointee.GetApi,
              let apiPtr = getApi(UInt32(ORT_API_VERSION)) else { return nil }
        let a = apiPtr.pointee

        func check(_ st: OpaquePointer?) -> Bool {
            if let st {
                if let msg = a.GetErrorMessage?(st) {
                    fputs("ORT ERROR: \(String(cString: msg))\n", stderr)
                }
                a.ReleaseStatus?(st)
                return false
            }
            return true
        }

        var envPtr: OpaquePointer? = nil
        guard check(a.CreateEnv?(ORT_LOGGING_LEVEL_WARNING, "bel466_bench", &envPtr)), let e = envPtr else { return nil }

        var memPtr: OpaquePointer? = nil
        let allocType: OrtAllocatorType = disableCpuArena ? OrtDeviceAllocator : OrtArenaAllocator
        guard check(a.CreateCpuMemoryInfo?(allocType, OrtMemTypeDefault, &memPtr)), let m = memPtr else {
            a.ReleaseEnv?(e); return nil
        }

        var opts: OpaquePointer? = nil
        guard check(a.CreateSessionOptions?(&opts)), let o = opts else {
            a.ReleaseMemoryInfo?(m); a.ReleaseEnv?(e); return nil
        }
        defer { a.ReleaseSessionOptions?(o) }

        _ = check(a.SetIntraOpNumThreads?(o, intraThreads))
        _ = check(a.SetInterOpNumThreads?(o, 1))
        _ = check(a.SetSessionGraphOptimizationLevel?(o, optBasic ? ORT_ENABLE_BASIC : ORT_ENABLE_ALL))
        if disableMemPattern {
            _ = check(a.DisableMemPattern?(o))
        }
        if disableCpuArena {
            _ = check(a.DisableCpuMemArena?(o))
        }

        var sessPtr: OpaquePointer? = nil
        let ok = modelPath.withCString { cPath in
            check(a.CreateSession?(e, cPath, o, &sessPtr))
        }
        guard ok, let s = sessPtr else {
            a.ReleaseMemoryInfo?(m); a.ReleaseEnv?(e); return nil
        }

        var rOpts: OpaquePointer? = nil
        if arenaShrinkage {
            if check(a.CreateRunOptions?(&rOpts)), let ro = rOpts {
                _ = "memory.enable_memory_arena_shrinkage".withCString { k in
                    "cpu:0".withCString { v in
                        check(a.AddRunConfigEntry?(ro, k, v))
                    }
                }
            }
        }

        var allocPtr: UnsafeMutablePointer<OrtAllocator>? = nil
        guard check(a.GetAllocatorWithDefaultOptions?(&allocPtr)), let alloc = allocPtr else {
            if let ro = rOpts { a.ReleaseRunOptions?(ro) }
            a.ReleaseSession?(s); a.ReleaseMemoryInfo?(m); a.ReleaseEnv?(e); return nil
        }
        var nIn = 0, nOut = 0
        _ = check(a.SessionGetInputCount?(s, &nIn))
        _ = check(a.SessionGetOutputCount?(s, &nOut))
        var ins: [String] = []
        for idx in 0..<nIn {
            var cn: UnsafeMutablePointer<CChar>? = nil
            if check(a.SessionGetInputName?(s, idx, alloc, &cn)), let cn {
                ins.append(String(cString: cn))
                _ = check(a.AllocatorFree?(alloc, cn))
            }
        }
        var outs: [String] = []
        for idx in 0..<nOut {
            var cn: UnsafeMutablePointer<CChar>? = nil
            if check(a.SessionGetOutputName?(s, idx, alloc, &cn)), let cn {
                outs.append(String(cString: cn))
                _ = check(a.AllocatorFree?(alloc, cn))
            }
        }

        self.api = apiPtr
        self.env = e
        self.memInfo = m
        self.session = s
        self.runOpts = rOpts
        self.inputNames = ins
        self.outputNames = outs
    }

    deinit {
        let a = api.pointee
        if let ro = runOpts { a.ReleaseRunOptions?(ro) }
        a.ReleaseSession?(session)
        a.ReleaseMemoryInfo?(memInfo)
        a.ReleaseEnv?(env)
    }

    private func check(_ st: OpaquePointer?) -> Bool {
        if let st {
            if let msg = api.pointee.GetErrorMessage?(st) {
                fputs("ORT RUN ERROR: \(String(cString: msg))\n", stderr)
            }
            api.pointee.ReleaseStatus?(st)
            return false
        }
        return true
    }

    func runKokoro(tokens: [Int64], style: [Float], speed: Float) -> [Float]? {
        let a = api.pointee
        var tokBuf = tokens
        var styleBuf = style
        var speedVal = speed
        let tokShape: [Int64] = [1, Int64(tokBuf.count)]
        let styleShape: [Int64] = [1, Int64(styleBuf.count)]
        let speedShape: [Int64] = [1]

        var inValues: [OpaquePointer?] = []
        defer { for v in inValues { if let v { a.ReleaseValue?(v) } } }

        return tokBuf.withUnsafeMutableBytes { tokRaw in
            styleBuf.withUnsafeMutableBytes { stRaw in
                withUnsafeMutableBytes(of: &speedVal) { spRaw in
                    for name in inputNames {
                        var val: OpaquePointer? = nil
                        let ok: Bool
                        if name == "tokens" || name == "input_ids" {
                            ok = tokShape.withUnsafeBufferPointer { sh in
                                check(a.CreateTensorWithDataAsOrtValue?(
                                    memInfo, tokRaw.baseAddress, tokRaw.count,
                                    sh.baseAddress, sh.count, ONNX_TENSOR_ELEMENT_DATA_TYPE_INT64, &val))
                            }
                        } else if name == "style" {
                            ok = styleShape.withUnsafeBufferPointer { sh in
                                check(a.CreateTensorWithDataAsOrtValue?(
                                    memInfo, stRaw.baseAddress, stRaw.count,
                                    sh.baseAddress, sh.count, ONNX_TENSOR_ELEMENT_DATA_TYPE_FLOAT, &val))
                            }
                        } else {
                            ok = speedShape.withUnsafeBufferPointer { sh in
                                check(a.CreateTensorWithDataAsOrtValue?(
                                    memInfo, spRaw.baseAddress, spRaw.count,
                                    sh.baseAddress, sh.count, ONNX_TENSOR_ELEMENT_DATA_TYPE_FLOAT, &val))
                            }
                        }
                        guard ok, let v = val else { return nil }
                        inValues.append(v)
                    }
                    return exec(inValues: inValues)
                }
            }
        }
    }

    func runParadee(ids: [Int64], speed: Float) -> [Float]? {
        let a = api.pointee
        var idsBuf = ids
        var speedVal = speed
        let idsShape: [Int64] = [1, Int64(idsBuf.count)]
        let speedShape: [Int64] = [1]
        var inValues: [OpaquePointer?] = []
        defer { for v in inValues { if let v { a.ReleaseValue?(v) } } }

        return idsBuf.withUnsafeMutableBytes { idsRaw in
            withUnsafeMutableBytes(of: &speedVal) { spRaw in
                for name in inputNames {
                    var val: OpaquePointer? = nil
                    let ok: Bool
                    if name == "input_ids" || name == "tokens" {
                        ok = idsShape.withUnsafeBufferPointer { sh in
                            check(a.CreateTensorWithDataAsOrtValue?(
                                memInfo, idsRaw.baseAddress, idsRaw.count,
                                sh.baseAddress, sh.count, ONNX_TENSOR_ELEMENT_DATA_TYPE_INT64, &val))
                        }
                    } else {
                        ok = speedShape.withUnsafeBufferPointer { sh in
                            check(a.CreateTensorWithDataAsOrtValue?(
                                memInfo, spRaw.baseAddress, spRaw.count,
                                sh.baseAddress, sh.count, ONNX_TENSOR_ELEMENT_DATA_TYPE_FLOAT, &val))
                        }
                    }
                    guard ok, let v = val else { return nil }
                    inValues.append(v)
                }
                return exec(inValues: inValues)
            }
        }
    }

    private func exec(inValues: [OpaquePointer?]) -> [Float]? {
        let a = api.pointee
        let inCStrs = inputNames.map { strdup($0) }
        let outCStrs = [strdup(outputNames[0])]
        defer {
            for p in inCStrs { free(p) }
            for p in outCStrs { free(p) }
        }
        var inNamePtrs: [UnsafePointer<CChar>?] = inCStrs.map { $0.map { UnsafePointer($0) } }
        var outNamePtrs: [UnsafePointer<CChar>?] = outCStrs.map { $0.map { UnsafePointer($0) } }
        var outValues: [OpaquePointer?] = [nil]
        defer { for v in outValues { if let v { a.ReleaseValue?(v) } } }

        let ok = inNamePtrs.withUnsafeMutableBufferPointer { inNamesBuf in
            inValues.withUnsafeBufferPointer { inValsBuf in
                outNamePtrs.withUnsafeMutableBufferPointer { outNamesBuf in
                    outValues.withUnsafeMutableBufferPointer { outValsBuf in
                        check(a.Run?(
                            session, runOpts,
                            inNamesBuf.baseAddress, inValsBuf.baseAddress, inValues.count,
                            outNamesBuf.baseAddress, 1, outValsBuf.baseAddress))
                    }
                }
            }
        }
        guard ok, let outVal = outValues[0] else { return nil }
        var info: OpaquePointer? = nil
        guard check(a.GetTensorTypeAndShape?(outVal, &info)), let shapeInfo = info else { return nil }
        defer { a.ReleaseTensorTypeAndShapeInfo?(shapeInfo) }
        var elemCount = 0
        guard check(a.GetTensorShapeElementCount?(shapeInfo, &elemCount)), elemCount > 0 else { return nil }
        var dataPtr: UnsafeMutableRawPointer? = nil
        guard check(a.GetTensorMutableData?(outVal, &dataPtr)), let raw = dataPtr else { return nil }
        let fPtr = raw.bindMemory(to: Float.self, capacity: elemCount)
        return Array(UnsafeBufferPointer(start: fPtr, count: elemCount))
    }
}

// MARK: - Dataset models

struct TtsDataset: Decodable {
    struct Item: Decodable {
        let id: String
        let bucket: String
        let lang: String
        let text: String
    }
    let items: [Item]
}

// MARK: - CLI Entry

func argVal(_ flag: String, default def: String = "") -> String {
    let args = CommandLine.arguments
    if let idx = args.firstIndex(of: flag), idx + 1 < args.count {
        return args[idx + 1]
    }
    return def
}
func hasFlag(_ flag: String) -> Bool {
    return CommandLine.arguments.contains(flag)
}

@main
struct BenchMain {
    static func main() {
        let mode = argVal("--mode", default: "K0")
        let cwd = FileManager.default.currentDirectoryPath
        let kokoroSrc = argVal("--kokoro-src", default: "\(cwd)/.local/bel414-tts-work/kokoro/extracted")
        let optDir = argVal("--opt-dir", default: "\(cwd)/.local/w3t6-work/kokoro_opt")
        let datasetPath = argVal("--dataset", default: "\(cwd)/eval/bench/datasets/model-tts-public-v1.json")
        let outDir = argVal("--out-dir", default: "")
        let stressRounds = Int(argVal("--stress-rounds", default: "50")) ?? 50
        let threads = Int32(argVal("--threads", default: "2")) ?? 2
        let includeLongStress = hasFlag("--long-stress")
        let longOnly = hasFlag("--long-only")

        // Verify parity mode
        if mode == "verify_parity" {
            let srcURL = URL(fileURLWithPath: kokoroSrc)
            let feHeap = MTKokoroFrontEnd(dir: srcURL, tokensFile: "tokens.txt", lexiconFiles: "lexicon-us-en.txt,lexicon-zh.txt")!
            let feMmap = MTKokoroMmapFrontEnd(binURL: URL(fileURLWithPath: "\(optDir)/lexicon_zh_en.bin"), tokensURL: srcURL.appendingPathComponent("tokens.txt"))!
            let ds = try! JSONDecoder().decode(TtsDataset.self, from: Data(contentsOf: URL(fileURLWithPath: datasetPath)))
            let items = ds.items.filter { ["zh", "en", "mixed"].contains($0.lang) }
            var diffs = 0
            for item in items {
                let r1 = feHeap.phonemize(item.text, lang: item.lang, maxTokens: 450)
                let r2 = feMmap.phonemize(item.text, lang: item.lang, maxTokens: 450)
                let tokCount = r1.chunks.reduce(0) { $0 + $1.count }
                let r150 = feMmap.phonemize(item.text, lang: item.lang, maxTokens: 150)
                let eq = (r1.chunks == r2.chunks && r1.sid == r2.sid)
                if !eq {
                    diffs += 1
                    print("DIFF \(item.id): heap=\(r1.chunks) mmap=\(r2.chunks)")
                }
                print(String(format: "PARITY %-18s lang=%-5s sid=%d toks450=%3d chunks450=%d chunks150=%d maxTok150=%3d eq=%@",
                             (item.id as NSString).utf8String!, (item.lang as NSString).utf8String!,
                             r1.sid, tokCount, r1.chunks.count, r150.chunks.count,
                             r150.chunks.map(\.count).max() ?? 0, eq ? "OK" : "FAIL"))
            }
            print("PARITY_SUMMARY items=\(items.count) diffs=\(diffs)")
            exit(diffs == 0 ? 0 : 1)
        }

        // Paradee Thai reference benchmark mode
        if mode == "paradee_thai" {
            let makhamDir = argVal("--makham-dir", default: "\(cwd)/.local/bel414-tts-work/makham")
            let m0 = currentMemSample()
            let t0 = CFAbsoluteTimeGetCurrent()
            let g2p = MTThaiG2P(
                lexiconURL: URL(fileURLWithPath: "\(makhamDir)/thai-lexicon.tsv"),
                configURL: URL(fileURLWithPath: "\(makhamDir)/config.json")
            )!
            let sess = BenchOrtSession(
                modelPath: "\(makhamDir)/paradee_thai_int8.onnx",
                intraThreads: 1,
                disableMemPattern: true,
                disableCpuArena: true,
                arenaShrinkage: false,
                optBasic: true
            )!
            let loadMs = (CFAbsoluteTimeGetCurrent() - t0) * 1000.0
            let mLoad = currentMemSample()
            let sample = "ราคาทั้งหมด 3,500 บาท รวมภาษีมูลค่าเพิ่ม 7% แล้วครับ"
            let chunks = g2p.tokenize(sample)
            var totMs = 0.0
            var totDur = 0.0
            for r in 1...max(1, stressRounds) {
                for ch in chunks {
                    let s0 = CFAbsoluteTimeGetCurrent()
                    let audio = sess.runParadee(ids: ch, speed: 1.0)!
                    totMs += (CFAbsoluteTimeGetCurrent() - s0) * 1000.0
                    totDur += Double(audio.count) / 24000.0
                }
                if r == 1 || r == 10 || r == 25 || r == stressRounds {
                    let ms = currentMemSample()
                    print(String(format: "STRESS round=%02d foot=%.2fMB rss=%.2fMB", r, ms.physFootprintMB, ms.residentMB))
                }
            }
            print(String(format: "SUMMARY mode=paradee_thai loadMs=%.1f startFoot=%.2fMB loadFoot=%.2fMB rtf=%.4f",
                         loadMs, m0.physFootprintMB, mLoad.physFootprintMB, (totMs / 1000.0) / max(totDur, 0.001)))
            return
        }

        // Configure K0 -> K4b
        var modelPath = "\(kokoroSrc)/model.int8.onnx"
        var voicesPath = "\(kokoroSrc)/voices.bin"
        var voices2Spk = false
        var useMmapLex = false
        var disableMemPattern = false
        var disableCpuArena = false
        var arenaShrinkage = false
        var optBasic = false
        var maxTokens = 450

        switch mode {
        case "K0":
            break
        case "K1a":
            disableMemPattern = true
            disableCpuArena = true
            optBasic = true
        case "K1b":
            disableMemPattern = true
            disableCpuArena = false
            arenaShrinkage = true
            optBasic = false
        case "K1b_basic":
            disableMemPattern = true
            disableCpuArena = false
            arenaShrinkage = true
            optBasic = true
        case "K2":
            disableMemPattern = true
            disableCpuArena = true
            optBasic = true
            maxTokens = 150
        case "K2_shrink":
            disableMemPattern = true
            disableCpuArena = false
            arenaShrinkage = true
            optBasic = false
            maxTokens = 150
        case "K3":
            disableMemPattern = true
            disableCpuArena = true
            optBasic = true
            maxTokens = 150
            voicesPath = "\(optDir)/voices_2spk.bin"
            voices2Spk = true
            useMmapLex = true
        case "K3_shrink":
            disableMemPattern = true
            disableCpuArena = false
            arenaShrinkage = true
            optBasic = false
            maxTokens = 150
            voicesPath = "\(optDir)/voices_2spk.bin"
            voices2Spk = true
            useMmapLex = true
        case "K4a":
            disableMemPattern = true
            disableCpuArena = true
            optBasic = true
            maxTokens = 150
            voicesPath = "\(optDir)/voices_2spk.bin"
            voices2Spk = true
            useMmapLex = true
            modelPath = "\(optDir)/model_k4a_albert_int8.onnx"
        case "K4a_shrink":
            disableMemPattern = true
            disableCpuArena = false
            arenaShrinkage = true
            optBasic = false
            maxTokens = 150
            voicesPath = "\(optDir)/voices_2spk.bin"
            voices2Spk = true
            useMmapLex = true
            modelPath = "\(optDir)/model_k4a_albert_int8.onnx"
        case "K4b":
            disableMemPattern = true
            disableCpuArena = true
            optBasic = true
            maxTokens = 150
            voicesPath = "\(optDir)/voices_2spk.bin"
            voices2Spk = true
            useMmapLex = true
            modelPath = "\(optDir)/model_k4b_albert_ct_int8.onnx"
        case "K4b_shrink":
            disableMemPattern = true
            disableCpuArena = false
            arenaShrinkage = true
            optBasic = false
            maxTokens = 150
            voicesPath = "\(optDir)/voices_2spk.bin"
            voices2Spk = true
            useMmapLex = true
            modelPath = "\(optDir)/model_k4b_albert_ct_int8.onnx"
        default:
            fputs("Unknown mode: \(mode)\n", stderr)
            exit(2)
        }

        let mStart = currentMemSample()
        let tLoad0 = CFAbsoluteTimeGetCurrent()
        let srcURL = URL(fileURLWithPath: kokoroSrc)

        var feHeap: MTKokoroFrontEnd? = nil
        var feMmap: MTKokoroMmapFrontEnd? = nil
        if useMmapLex {
            feMmap = MTKokoroMmapFrontEnd(
                binURL: URL(fileURLWithPath: "\(optDir)/lexicon_zh_en.bin"),
                tokensURL: srcURL.appendingPathComponent("tokens.txt")
            )!
        } else {
            feHeap = MTKokoroFrontEnd(
                dir: srcURL,
                tokensFile: "tokens.txt",
                lexiconFiles: "lexicon-us-en.txt,lexicon-zh.txt"
            )!
        }
        let mAfterLex = currentMemSample()

        let voicesData = try! Data(contentsOf: URL(fileURLWithPath: voicesPath), options: .mappedIfSafe)
        let mAfterVoices = currentMemSample()

        let sess = BenchOrtSession(
            modelPath: modelPath,
            intraThreads: threads,
            disableMemPattern: disableMemPattern,
            disableCpuArena: disableCpuArena,
            arenaShrinkage: arenaShrinkage,
            optBasic: optBasic
        )!
        let loadMs = (CFAbsoluteTimeGetCurrent() - tLoad0) * 1000.0
        let mLoaded = currentMemSample()

        print(String(format: "LOADED mode=%@ loadMs=%.1f startFoot=%.2fMB lexFoot=%.2fMB voicesFoot=%.2fMB sessFoot=%.2fMB sessRss=%.2fMB",
                     mode, loadMs, mStart.physFootprintMB, mAfterLex.physFootprintMB,
                     mAfterVoices.physFootprintMB, mLoaded.physFootprintMB, mLoaded.residentMB))

        let ds = try! JSONDecoder().decode(TtsDataset.self, from: Data(contentsOf: URL(fileURLWithPath: datasetPath)))
        let items = ds.items.filter { ["zh", "en", "mixed"].contains($0.lang) }

        if !outDir.isEmpty {
            try? FileManager.default.createDirectory(atPath: outDir, withIntermediateDirectories: true)
        }

        func runSentence(text: String, lang: String) -> (samples: [Float], genMs: Double, chunks: Int, maxChunkTok: Int) {
            let res: MTKokoroFrontEnd.PhonemizeResult
            if let fm = feMmap {
                res = fm.phonemize(text, lang: lang, maxTokens: maxTokens)
            } else {
                res = feHeap!.phonemize(text, lang: lang, maxTokens: maxTokens)
            }
            let spkSlot = voices2Spk ? (res.sid == 3 ? 1 : 0) : res.sid
            var allSamples: [Float] = []
            var genMs = 0.0
            var maxTok = 0
            for ids in res.chunks {
                maxTok = max(maxTok, ids.count)
                let styleIdx = min(509, max(0, ids.count - 2))
                let byteOffset = (spkSlot * 510 + styleIdx) * 256 * MemoryLayout<Float>.size
                let style: [Float] = voicesData.withUnsafeBytes { raw in
                    let ptr = raw.baseAddress!.advanced(by: byteOffset).assumingMemoryBound(to: Float.self)
                    return Array(UnsafeBufferPointer(start: ptr, count: 256))
                }
                let t0 = CFAbsoluteTimeGetCurrent()
                if let wav = sess.runKokoro(tokens: ids, style: style, speed: 1.0) {
                    genMs += (CFAbsoluteTimeGetCurrent() - t0) * 1000.0
                    allSamples.append(contentsOf: wav)
                }
            }
            return (allSamples, genMs, res.chunks.count, maxTok)
        }

        // 1. Run 19 benchmark items (unless --long-only)
        if !longOnly {
            var totGenMs = 0.0
            var totDurSec = 0.0
            var maxFoot19 = mLoaded.physFootprintMB
            var maxRss19 = mLoaded.residentMB
            for item in items {
                let r = runSentence(text: item.text, lang: item.lang)
                let dur = Double(r.samples.count) / 24000.0
                totGenMs += r.genMs
                totDurSec += dur
                let ms = currentMemSample()
                maxFoot19 = max(maxFoot19, ms.physFootprintMB)
                maxRss19 = max(maxRss19, ms.residentMB)
                if !outDir.isEmpty {
                    writeWav("\(outDir)/\(item.id).wav", samples: r.samples, sampleRate: 24000)
                }
                print(String(format: "ITEM %-18s chunks=%d maxTok=%3d genMs=%6.1f dur=%.2fs rtf=%.3f foot=%.1fMB rss=%.1fMB",
                             (item.id as NSString).utf8String!, r.chunks, r.maxChunkTok,
                             r.genMs, dur, (r.genMs / 1000.0) / max(dur, 0.001),
                             ms.physFootprintMB, ms.residentMB))
            }
            let avgRtf19 = (totGenMs / 1000.0) / max(totDurSec, 0.001)
            let mAfter19 = currentMemSample()
            print(String(format: "BENCH19 mode=%@ totalGenMs=%.1f totalDur=%.2fs avgRTF=%.4f post19Foot=%.2fMB max19Foot=%.2fMB max19Rss=%.2fMB",
                         mode, totGenMs, totDurSec, avgRtf19, mAfter19.physFootprintMB, maxFoot19, maxRss19))
        }

        // 2. Optional long paragraph stress (tests maxTokens=450 vs maxTokens=150 on ~360-token prose!)
        let longProseZh = "英格兰银行成立于1694年，最初成立的目的是为国王融资以支付战争经费和王国开支，后来逐步演变为负责货币政策与金融稳定的中央银行。我们在CoreML上固定了输入tensor形状，避免每次推理触发重新编译导致CPU飙升，同时把WebSocket的heartbeat超时时间从15秒调整到30秒并重新跑一次CI流水线，确保网络挂死时Cancel按钮依然可点击。"
        let longProseEn = "The oxygen-evolving complex oxidizes water into oxygen gas and protons across four manganese ions, releasing molecular oxygen into Earth's atmosphere. Spaced repetition schedules each review just before a memory trace fades, turning passive recognition into durable recall without wasting extra study hours, while keeping 99.95% uptime across every platform."

        if includeLongStress || longOnly {
            let rZh = runSentence(text: longProseZh, lang: "mixed")
            let mZh = currentMemSample()
            let rEn = runSentence(text: longProseEn, lang: "en")
            let mEn = currentMemSample()
            print(String(format: "LONG_PROSE zh_chunks=%d zh_maxTok=%d zh_genMs=%.1f zh_foot=%.2fMB en_chunks=%d en_maxTok=%d en_genMs=%.1f en_foot=%.2fMB",
                         rZh.chunks, rZh.maxChunkTok, rZh.genMs, mZh.physFootprintMB,
                         rEn.chunks, rEn.maxChunkTok, rEn.genMs, mEn.physFootprintMB))
        }

        // 3. 50-round continuous inference memory creep test
        if stressRounds > 0 {
            var footR1 = 0.0
            var footR50 = 0.0
            var rssR1 = 0.0
            var rssR50 = 0.0
            var maxStressFoot = 0.0
            var maxStressRss = 0.0
            for round in 1...stressRounds {
                let item = items[(round - 1) % items.count]
                let _ = runSentence(text: item.text, lang: item.lang)
                let ms = currentMemSample()
                maxStressFoot = max(maxStressFoot, ms.physFootprintMB)
                maxStressRss = max(maxStressRss, ms.residentMB)
                if round == 1 {
                    footR1 = ms.physFootprintMB; rssR1 = ms.residentMB
                }
                if round == stressRounds {
                    footR50 = ms.physFootprintMB; rssR50 = ms.residentMB
                }
                if round == 1 || round == 10 || round == 20 || round == 30 || round == 40 || round == stressRounds {
                    print(String(format: "STRESS round=%02d item=%-18s foot=%.2fMB rss=%.2fMB",
                                 round, (item.id as NSString).utf8String!, ms.physFootprintMB, ms.residentMB))
                }
            }
            print(String(format: "CREEP mode=%@ rounds=%d r1Foot=%.2fMB rEndFoot=%.2fMB deltaFoot=%+.2fMB maxFoot=%.2fMB r1Rss=%.2fMB rEndRss=%.2fMB deltaRss=%+.2fMB maxRss=%.2fMB",
                         mode, stressRounds, footR1, footR50, footR50 - footR1, maxStressFoot,
                         rssR1, rssR50, rssR50 - rssR1, maxStressRss))
        }
    }
}
