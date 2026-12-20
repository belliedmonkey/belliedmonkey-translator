// bench_paradee_en.swift — Native macOS ORT 1.28 benchmark for sahilmahendrakar/Paradee-8M-v1.2 (EN, Apache-2.0).
// Uses MTKokoroTextNormalizer + zero-heap mmap lexicon (BML1) directly against vendored onnxruntime.xcframework.
//
// Build (from repo root):
//   xcrun swiftc -O \
//     -F app/native/vendor/onnxruntime-libs/macos/onnxruntime.xcframework/macos-arm64_x86_64 \
//     -framework onnxruntime -lc++ \
//     -Xlinker -rpath -Xlinker @executable_path/../../app/native/vendor/onnxruntime-libs/macos/onnxruntime.xcframework/macos-arm64_x86_64 \
//     -module-cache-path /tmp/swift_modcache \
//     app/native/ort-tts.swift eval/colab/bel466/bench_paradee_en.swift -o .local/w3t6-work/bench_paradee_en

import Darwin
import Foundation
import onnxruntime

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
    guard kr == KERN_SUCCESS else { return MemSample(physFootprintMB: -1, residentMB: -1) }
    return MemSample(
        physFootprintMB: Double(info.phys_footprint) / 1_048_576.0,
        residentMB: Double(info.resident_size) / 1_048_576.0
    )
}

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

final class ParadeeEnSession {
    let api: UnsafePointer<OrtApi>
    let env: OpaquePointer
    let memInfo: OpaquePointer
    let session: OpaquePointer
    let runOpts: OpaquePointer?
    let inputNames: [String]
    let outputNames: [String]

    init?(modelPath: String, intraThreads: Int32 = 1, arenaShrink: Bool = false) {
        guard let base = OrtGetApiBase(),
              let getApi = base.pointee.GetApi,
              let apiPtr = getApi(UInt32(ORT_API_VERSION)) else { return nil }
        let a = apiPtr.pointee
        func check(_ st: OpaquePointer?) -> Bool {
            if let st {
                if let msg = a.GetErrorMessage?(st) { fputs("ORT ERR: \(String(cString: msg))\n", stderr) }
                a.ReleaseStatus?(st)
                return false
            }
            return true
        }
        var envPtr: OpaquePointer? = nil
        guard check(a.CreateEnv?(ORT_LOGGING_LEVEL_WARNING, "paradee_en", &envPtr)), let e = envPtr else { return nil }
        var memPtr: OpaquePointer? = nil
        let allocType: OrtAllocatorType = arenaShrink ? OrtArenaAllocator : OrtDeviceAllocator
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
        _ = check(a.SetSessionGraphOptimizationLevel?(o, ORT_ENABLE_BASIC))
        _ = check(a.DisableMemPattern?(o))
        if !arenaShrink {
            _ = check(a.DisableCpuMemArena?(o))
        }

        var sessPtr: OpaquePointer? = nil
        guard modelPath.withCString({ check(a.CreateSession?(e, $0, o, &sessPtr)) }), let s = sessPtr else {
            a.ReleaseMemoryInfo?(m); a.ReleaseEnv?(e); return nil
        }
        var roPtr: OpaquePointer? = nil
        if arenaShrink, check(a.CreateRunOptions?(&roPtr)), let ro = roPtr {
            _ = "memory.enable_memory_arena_shrinkage".withCString { k in
                "cpu:0".withCString { v in check(a.AddRunConfigEntry?(ro, k, v)) }
            }
        }
        var allocPtr: UnsafeMutablePointer<OrtAllocator>? = nil
        guard check(a.GetAllocatorWithDefaultOptions?(&allocPtr)), let alloc = allocPtr else {
            if let ro = roPtr { a.ReleaseRunOptions?(ro) }
            a.ReleaseSession?(s); a.ReleaseMemoryInfo?(m); a.ReleaseEnv?(e); return nil
        }
        var nIn = 0, nOut = 0
        _ = check(a.SessionGetInputCount?(s, &nIn))
        _ = check(a.SessionGetOutputCount?(s, &nOut))
        var ins: [String] = []
        for i in 0..<nIn {
            var cn: UnsafeMutablePointer<CChar>? = nil
            if check(a.SessionGetInputName?(s, i, alloc, &cn)), let cn {
                ins.append(String(cString: cn))
                _ = check(a.AllocatorFree?(alloc, cn))
            }
        }
        var outs: [String] = []
        for i in 0..<nOut {
            var cn: UnsafeMutablePointer<CChar>? = nil
            if check(a.SessionGetOutputName?(s, i, alloc, &cn)), let cn {
                outs.append(String(cString: cn))
                _ = check(a.AllocatorFree?(alloc, cn))
            }
        }
        self.api = apiPtr; self.env = e; self.memInfo = m; self.session = s; self.runOpts = roPtr
        self.inputNames = ins; self.outputNames = outs
    }

    deinit {
        let a = api.pointee
        if let ro = runOpts { a.ReleaseRunOptions?(ro) }
        a.ReleaseSession?(session); a.ReleaseMemoryInfo?(memInfo); a.ReleaseEnv?(env)
    }

    func run(ids: [Int64], speed: Float = 1.0, voice: Int64 = 0) -> [Float]? {
        let a = api.pointee
        func check(_ st: OpaquePointer?) -> Bool {
            if let st {
                if let msg = a.GetErrorMessage?(st) { fputs("ORT RUN ERR: \(String(cString: msg))\n", stderr) }
                a.ReleaseStatus?(st); return false
            }
            return true
        }
        var idsBuf = ids
        var speedVal = speed
        var voiceVal = voice
        let idsShape: [Int64] = [1, Int64(idsBuf.count)]
        let oneShape: [Int64] = [1]
        var inValues: [OpaquePointer?] = []
        defer { for v in inValues { if let v { a.ReleaseValue?(v) } } }

        return idsBuf.withUnsafeMutableBytes { idsRaw in
            withUnsafeMutableBytes(of: &speedVal) { spRaw in
                withUnsafeMutableBytes(of: &voiceVal) { vRaw in
                    for name in inputNames {
                        var val: OpaquePointer? = nil
                        let ok: Bool
                        if name == "input_ids" || name == "tokens" {
                            ok = idsShape.withUnsafeBufferPointer { sh in
                                check(a.CreateTensorWithDataAsOrtValue?(
                                    memInfo, idsRaw.baseAddress, idsRaw.count,
                                    sh.baseAddress, sh.count, ONNX_TENSOR_ELEMENT_DATA_TYPE_INT64, &val))
                            }
                        } else if name == "voice" {
                            ok = oneShape.withUnsafeBufferPointer { sh in
                                check(a.CreateTensorWithDataAsOrtValue?(
                                    memInfo, vRaw.baseAddress, vRaw.count,
                                    sh.baseAddress, sh.count, ONNX_TENSOR_ELEMENT_DATA_TYPE_INT64, &val))
                            }
                        } else {
                            ok = oneShape.withUnsafeBufferPointer { sh in
                                check(a.CreateTensorWithDataAsOrtValue?(
                                    memInfo, spRaw.baseAddress, spRaw.count,
                                    sh.baseAddress, sh.count, ONNX_TENSOR_ELEMENT_DATA_TYPE_FLOAT, &val))
                            }
                        }
                        guard ok, let v = val else { return nil }
                        inValues.append(v)
                    }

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

                    let runOk = inNamePtrs.withUnsafeMutableBufferPointer { inB in
                        inValues.withUnsafeBufferPointer { valB in
                            outNamePtrs.withUnsafeMutableBufferPointer { outB in
                                outValues.withUnsafeMutableBufferPointer { ovB in
                                    check(a.Run?(session, runOpts, inB.baseAddress, valB.baseAddress, inValues.count,
                                                 outB.baseAddress, 1, ovB.baseAddress))
                                }
                            }
                        }
                    }
                    guard runOk, let outVal = outValues[0] else { return nil }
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
        }
    }
}

// Compact BML1 mmap EN-only reader (shares lexicon_zh_en.bin, zero Swift dict heap)
final class EnMmapFrontEnd {
    let data: Data
    let enCount: Int
    let enIndexOff: Int
    let blobOff: Int
    let tokens: [String: Int64]
    let spaceId: Int64
    let idS: UInt8, idZ: UInt8, idT: UInt8, idD: UInt8, idSchwaI: UInt8, idI: UInt8, idNg: UInt8, idL: UInt8, idLowerI: UInt8, schwaId: UInt8
    let sibilantIds: Set<UInt8>, voicelessSIds: Set<UInt8>, voicelessEdIds: Set<UInt8>
    let letterPronIds: [Character: [UInt8]]

    init?(binURL: URL, configURL: URL) {
        guard let d = try? Data(contentsOf: binURL, options: .mappedIfSafe), d.count >= 32,
              let cfgData = try? Data(contentsOf: configURL),
              let cfgObj = try? JSONSerialization.jsonObject(with: cfgData) as? [String: Any],
              let rawVocab = cfgObj["vocab"] as? [String: Any] else { return nil }
        var tokMap: [String: Int64] = [:]
        for (k, v) in rawVocab {
            if let iv = v as? Int { tokMap[k] = Int64(iv) }
            else if let nv = v as? NSNumber { tokMap[k] = nv.int64Value }
        }
        let hdr = d.withUnsafeBytes { raw -> (UInt32, UInt32, UInt32, UInt32, UInt32) in
            let p = raw.baseAddress!
            return (
                p.loadUnaligned(fromByteOffset: 0, as: UInt32.self),
                p.loadUnaligned(fromByteOffset: 4, as: UInt32.self),
                p.loadUnaligned(fromByteOffset: 8, as: UInt32.self),
                p.loadUnaligned(fromByteOffset: 20, as: UInt32.self),
                p.loadUnaligned(fromByteOffset: 28, as: UInt32.self)
            )
        }
        guard hdr.0 == 0x314C4D42, hdr.1 == 1 else { return nil }
        self.data = d; self.enCount = Int(hdr.2); self.enIndexOff = Int(hdr.3); self.blobOff = Int(hdr.4)
        self.tokens = tokMap; self.spaceId = tokMap[" "] ?? 16
        func tid(_ s: String) -> UInt8 { UInt8(tokMap[s] ?? 0) }
        self.idS = tid("s"); self.idZ = tid("z"); self.idT = tid("t"); self.idD = tid("d")
        self.idSchwaI = tid("ᵻ"); self.idI = tid("ɪ"); self.idNg = tid("ŋ"); self.idL = tid("l")
        self.idLowerI = tid("i"); self.schwaId = tid("ə")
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
        for (ch, syms) in rawLetters { lp[ch] = syms.compactMap { tokMap[$0].map { UInt8($0) } } }
        self.letterPronIds = lp
    }

    private func lookupEn(_ key: String) -> [UInt8]? {
        let arr = Array(key.utf8)
        return arr.withUnsafeBufferPointer { keyBuf -> [UInt8]? in
            data.withUnsafeBytes { raw -> [UInt8]? in
                guard let base = raw.baseAddress?.assumingMemoryBound(to: UInt8.self) else { return nil }
                var lo = 0, hi = enCount - 1
                while lo <= hi {
                    let mid = (lo + hi) >> 1
                    let recRel = Int(raw.loadUnaligned(fromByteOffset: enIndexOff + mid * 4, as: UInt32.self))
                    let recPtr = base.advanced(by: blobOff + recRel)
                    let recKeyLen = Int(recPtr[0])
                    let recKeyPtr = recPtr.advanced(by: 1)
                    var cmp = Int(memcmp(keyBuf.baseAddress!, recKeyPtr, min(keyBuf.count, recKeyLen)))
                    if cmp == 0 { cmp = keyBuf.count - recKeyLen }
                    if cmp == 0 {
                        let idsLen = Int(recKeyPtr[recKeyLen])
                        return Array(UnsafeBufferPointer(start: recKeyPtr.advanced(by: recKeyLen + 1), count: idsLen))
                    } else if cmp < 0 { hi = mid - 1 } else { lo = mid + 1 }
                }
                return nil
            }
        }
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

    private func lookupWord(_ raw: String) -> [UInt8] {
        let lower = raw.lowercased()
        if raw == "a" { return [schwaId] }
        if raw.count == 1, let ch = lower.first, let lp = letterPronIds[ch] { return lp }
        if let hit = lookupEn(lower) { return hit }
        if lower.hasSuffix("'s") || lower.hasSuffix("’s"), let hit = lookupEn(String(lower.dropLast(2))) { return appendS(hit) }
        if lower.count > 4 && lower.hasSuffix("ies"), let hit = lookupEn(String(lower.dropLast(3)) + "y") { return hit + [idZ] }
        if lower.count > 3 && lower.hasSuffix("es") {
            if let hit = lookupEn(String(lower.dropLast(1))) { return appendS(hit) }
            if let hit = lookupEn(String(lower.dropLast(2))) { return appendS(hit) }
        }
        if lower.count > 2 && lower.hasSuffix("s"), let hit = lookupEn(String(lower.dropLast(1))) { return appendS(hit) }
        if lower.count > 4 && lower.hasSuffix("ied"), let hit = lookupEn(String(lower.dropLast(3)) + "y") { return hit + [idD] }
        if lower.count > 3 && lower.hasSuffix("ed") {
            if let hit = lookupEn(String(lower.dropLast(1))) { return appendEd(hit) }
            if let hit = lookupEn(String(lower.dropLast(2))) { return appendEd(hit) }
        }
        if lower.count > 4 && lower.hasSuffix("ing") {
            let stem = String(lower.dropLast(3))
            if let hit = lookupEn(stem) { return hit + [idI, idNg] }
            if let hit = lookupEn(stem + "e") { return hit + [idI, idNg] }
        }
        if lower.count > 4 && lower.hasSuffix("ly"), let hit = lookupEn(String(lower.dropLast(2))) { return hit + [idL, idLowerI] }
        var spelled: [UInt8] = []
        for ch in lower {
            if let lp = letterPronIds[ch] {
                if !spelled.isEmpty { spelled.append(UInt8(spaceId)) }
                spelled.append(contentsOf: lp)
            }
        }
        return spelled
    }

    func tokenize(_ text: String, maxTokens: Int = 450) -> [[Int64]] {
        let norm = MTKokoroTextNormalizer.normalize(text, isChinese: false)
        let chars = Array(norm)
        let n = chars.count
        var pieces: [(ids: [Int64], punct: Bool)] = []
        var i = 0
        while i < n {
            let ch = chars[i]
            let v = ch.unicodeScalars.first?.value ?? 0
            let isLetter = (v >= 0x41 && v <= 0x5A) || (v >= 0x61 && v <= 0x7A)
            if isLetter {
                var j = i
                while j < n {
                    let u = chars[j].unicodeScalars.first?.value ?? 0
                    if (u >= 0x41 && u <= 0x5A) || (u >= 0x61 && u <= 0x7A) || chars[j] == "'" || chars[j] == "’" { j += 1 }
                    else { break }
                }
                var word = String(chars[i..<j])
                while word.hasSuffix("'") || word.hasSuffix("’") { word.removeLast() }
                if !word.isEmpty {
                    let ids = lookupWord(word).map { Int64($0) }
                    if !ids.isEmpty { pieces.append((ids, false)) }
                }
                i = j
            } else {
                let mapped: String? = [",": ",", ".": ".", "!": "!", "?": "?", ";": ";", ":": ":", "—": "—", "…": "…"][String(ch)]
                if let mp = mapped, let pid = tokens[mp] { pieces.append(([pid], true)) }
                i += 1
            }
        }
        var chunks: [[Int64]] = []
        var cur: [Int64] = []
        for pc in pieces {
            let addSp = !cur.isEmpty && !pc.punct
            if !cur.isEmpty && cur.count + (addSp ? 1 : 0) + pc.ids.count > maxTokens {
                chunks.append([0] + cur + [0])
                cur.removeAll(keepingCapacity: true)
            }
            if !cur.isEmpty && !pc.punct { cur.append(spaceId) }
            cur.append(contentsOf: pc.ids)
        }
        if !cur.isEmpty { chunks.append([0] + cur + [0]) }
        return chunks
    }
}

struct TtsDataset: Decodable {
    struct Item: Decodable { let id: String; let bucket: String; let lang: String; let text: String }
    let items: [Item]
}

@main
struct ParadeeEnMain {
    static func main() {
        let cwd = FileManager.default.currentDirectoryPath
        let work = "\(cwd)/.local/w3t6-work"
        let dsPath = "\(cwd)/eval/bench/datasets/model-tts-public-v1.json"
        let modelPath = "\(work)/paradee_en/onnx/paradee_int8.onnx"
        let configPath = "\(work)/paradee_en/config.json"
        let lexPath = "\(work)/kokoro_opt/lexicon_zh_en.bin"
        let outDir = "\(work)/paradee_en/wav_en6"
        try? FileManager.default.createDirectory(atPath: outDir, withIntermediateDirectories: true)

        let args = CommandLine.arguments
        let voiceIdx: Int64 = (args.firstIndex(of: "--voice").flatMap { Int64(args[$0 + 1]) }) ?? 0
        let threads: Int32 = (args.firstIndex(of: "--threads").flatMap { Int32(args[$0 + 1]) }) ?? 1
        let maxToks: Int = (args.firstIndex(of: "--max-tokens").flatMap { Int(args[$0 + 1]) }) ?? 450
        let customOut = args.firstIndex(of: "--out-dir").map { args[$0 + 1] } ?? outDir
        try? FileManager.default.createDirectory(atPath: customOut, withIntermediateDirectories: true)

        let arenaShrink = args.contains("--shrink")
        let m0 = currentMemSample()
        let t0 = CFAbsoluteTimeGetCurrent()
        let fe = EnMmapFrontEnd(binURL: URL(fileURLWithPath: lexPath), configURL: URL(fileURLWithPath: configPath))!
        let sess = ParadeeEnSession(modelPath: modelPath, intraThreads: threads, arenaShrink: arenaShrink)!
        let loadMs = (CFAbsoluteTimeGetCurrent() - t0) * 1000.0
        let mLoad = currentMemSample()
        print(String(format: "LOADED paradee_en voice=%lld threads=%d inputs=%@ outputs=%@ loadMs=%.1f startFoot=%.2fMB loadFoot=%.2fMB loadRss=%.2fMB",
                     voiceIdx, threads, sess.inputNames.joined(separator: ","), sess.outputNames.joined(separator: ","),
                     loadMs, m0.physFootprintMB, mLoad.physFootprintMB, mLoad.residentMB))

        let ds = try! JSONDecoder().decode(TtsDataset.self, from: Data(contentsOf: URL(fileURLWithPath: dsPath)))
        let enItems = ds.items.filter { $0.lang == "en" }

        var totGenMs = 0.0
        var totDur = 0.0
        var ttfas: [Double] = []
        for item in enItems {
            let chunks = fe.tokenize(item.text, maxTokens: maxToks)
            var allWav: [Float] = []
            var itemMs = 0.0
            var firstChunkMs = 0.0
            for (ci, ids) in chunks.enumerated() {
                let s0 = CFAbsoluteTimeGetCurrent()
                let wav = sess.run(ids: ids, speed: 1.0, voice: voiceIdx)!
                let dt = (CFAbsoluteTimeGetCurrent() - s0) * 1000.0
                if ci == 0 { firstChunkMs = dt }
                itemMs += dt
                allWav.append(contentsOf: wav)
            }
            let dur = Double(allWav.count) / 24000.0
            totGenMs += itemMs
            totDur += dur
            ttfas.append(firstChunkMs)
            writeWav("\(customOut)/\(item.id).wav", samples: allWav, sampleRate: 24000)
            let ms = currentMemSample()
            print(String(format: "ITEM %-18s chunks=%d maxTok=%3d ttfaMs=%5.1f genMs=%5.1f dur=%.2fs rtf=%.4f foot=%.2fMB rss=%.2fMB",
                         (item.id as NSString).utf8String!, chunks.count, chunks.map(\.count).max() ?? 0,
                         firstChunkMs, itemMs, dur, (itemMs / 1000.0) / max(dur, 0.001),
                         ms.physFootprintMB, ms.residentMB))
        }
        let avgRtf = (totGenMs / 1000.0) / max(totDur, 0.001)
        let avgTtfa = ttfas.reduce(0, +) / Double(max(1, ttfas.count))
        let maxTtfa = ttfas.max() ?? 0.0
        print(String(format: "SUMMARY n=%d totalGenMs=%.1f totalDur=%.2fs avgRTF=%.4f avgTTFA=%.1fms maxTTFA=%.1fms",
                     enItems.count, totGenMs, totDur, avgRtf, avgTtfa, maxTtfa))
    }
}
