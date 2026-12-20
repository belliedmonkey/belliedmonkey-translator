// eval/colab/bel464/bench_speaker_sv.swift
// Native macOS SherpaOnnxC 1.13.8 speaker embedding benchmark & batch extractor for BEL-464.
// Links directly against vendored `SherpaOnnx.swift` (`SherpaOnnxSpeakerEmbeddingExtractorWrapper`)
// and `SherpaOnnxC.xcframework 1.13.8` (`SherpaOnnxSpeakerEmbeddingManager`).
//
// Build (from repo root or worktree, pointing VENDOR at app/native/vendor):
//   xcrun swiftc -O -DSWIFT_PACKAGE \
//     -F "$VENDOR/sherpa-onnx/macos/sherpa-onnx.xcframework/macos-arm64_x86_64" \
//     -F "$VENDOR/onnxruntime-libs/macos/onnxruntime.xcframework/macos-arm64_x86_64" \
//     -framework SherpaOnnxC -framework onnxruntime -framework CoreML -lc++ \
//     -Xlinker -rpath -Xlinker "$VENDOR/sherpa-onnx/macos/sherpa-onnx.xcframework/macos-arm64_x86_64" \
//     -Xlinker -rpath -Xlinker "$VENDOR/onnxruntime-libs/macos/onnxruntime.xcframework/macos-arm64_x86_64" \
//     -module-cache-path /tmp/swift_modcache \
//     "$VENDOR/sherpa-onnx/Sources/SherpaOnnx/SherpaOnnx.swift" \
//     eval/colab/bel464/bench_speaker_sv.swift \
//     -o /tmp/bench_speaker_sv
//
// Modes:
//   1. Benchmark & Manager smoke + parity vectors:
//      bench_speaker_sv bench --model <m.onnx> --wav-15 <1.5s.wav> --wav-30 <3.0s.wav> \
//        [--threads 2] [--runs 20] [--manager-same <w.wav>] [--manager-diff <w.wav>] [--json-out <out.json>]
//   2. Batch embedding extraction (for EER / Self-Suppression / Diarization eval):
//      bench_speaker_sv extract --model <m.onnx> --manifest <in.jsonl> --out <emb.jsonl> [--threads 2]

import Foundation
import SherpaOnnxC

final class SpeakerEmbeddingManagerWrapper {
    let impl: OpaquePointer

    init?(dim: Int) {
        guard let p = SherpaOnnxCreateSpeakerEmbeddingManager(Int32(dim)) else { return nil }
        self.impl = p
    }

    deinit {
        SherpaOnnxDestroySpeakerEmbeddingManager(impl)
    }

    func add(name: String, embedding: [Float]) -> Bool {
        return name.withCString { cName in
            embedding.withUnsafeBufferPointer { buf in
                SherpaOnnxSpeakerEmbeddingManagerAdd(impl, cName, buf.baseAddress) == 1
            }
        }
    }

    func contains(name: String) -> Bool {
        return name.withCString { SherpaOnnxSpeakerEmbeddingManagerContains(impl, $0) == 1 }
    }

    var numSpeakers: Int {
        return Int(SherpaOnnxSpeakerEmbeddingManagerNumSpeakers(impl))
    }

    func verify(name: String, embedding: [Float], threshold: Float) -> Bool {
        return name.withCString { cName in
            embedding.withUnsafeBufferPointer { buf in
                SherpaOnnxSpeakerEmbeddingManagerVerify(impl, cName, buf.baseAddress, threshold) == 1
            }
        }
    }

    func search(embedding: [Float], threshold: Float) -> String? {
        return embedding.withUnsafeBufferPointer { buf in
            guard let cStr = SherpaOnnxSpeakerEmbeddingManagerSearch(impl, buf.baseAddress, threshold) else {
                return nil
            }
            defer { SherpaOnnxSpeakerEmbeddingManagerFreeSearch(cStr) }
            return String(cString: cStr)
        }
    }

    func bestMatches(embedding: [Float], threshold: Float, n: Int) -> [(name: String, score: Float)] {
        return embedding.withUnsafeBufferPointer { buf in
            guard let res = SherpaOnnxSpeakerEmbeddingManagerGetBestMatches(impl, buf.baseAddress, threshold, Int32(n)) else {
                return []
            }
            defer { SherpaOnnxSpeakerEmbeddingManagerFreeBestMatches(res) }
            let count = Int(res.pointee.count)
            guard count > 0, let matches = res.pointee.matches else { return [] }
            var out: [(String, Float)] = []
            out.reserveCapacity(count)
            for i in 0..<count {
                let m = matches[i]
                let name = m.name.map { String(cString: $0) } ?? ""
                out.append((name, m.score))
            }
            return out
        }
    }

    func remove(name: String) -> Bool {
        return name.withCString { SherpaOnnxSpeakerEmbeddingManagerRemove(impl, $0) == 1 }
    }
}

func loadWav16k(_ path: String, maxSamples: Int? = nil) -> [Float]? {
    guard let data = try? Data(contentsOf: URL(fileURLWithPath: path)), data.count > 44 else {
        return nil
    }
    var off = 12
    var numChannels = 1
    var sampleRate = 16000
    var bitsPerSample = 16
    var audioFormat = 1
    var pcmOffset: Int? = nil
    var pcmSize = 0

    while off + 8 <= data.count {
        let id = String(data: data.subdata(in: off..<(off + 4)), encoding: .ascii) ?? ""
        let sz = Int(data[off + 4])
            | (Int(data[off + 5]) << 8)
            | (Int(data[off + 6]) << 16)
            | (Int(data[off + 7]) << 24)
        off += 8
        if id == "fmt " && off + 16 <= data.count {
            audioFormat = Int(data[off]) | (Int(data[off + 1]) << 8)
            numChannels = Int(data[off + 2]) | (Int(data[off + 3]) << 8)
            sampleRate = Int(data[off + 4])
                | (Int(data[off + 5]) << 8)
                | (Int(data[off + 6]) << 16)
                | (Int(data[off + 7]) << 24)
            bitsPerSample = Int(data[off + 14]) | (Int(data[off + 15]) << 8)
        } else if id == "data" {
            pcmOffset = off
            pcmSize = min(data.count - off, max(0, sz))
            break
        }
        off += sz + (sz & 1)
    }

    guard let dOff = pcmOffset, pcmSize > 0, sampleRate == 16000 else {
        return nil
    }

    var mono: [Float]
    if audioFormat == 1 && bitsPerSample == 16 {
        let totalSamples = pcmSize / 2
        let frames = totalSamples / max(1, numChannels)
        mono = [Float](repeating: 0, count: frames)
        data.withUnsafeBytes { raw in
            let p = raw.baseAddress!.advanced(by: dOff).assumingMemoryBound(to: Int16.self)
            for i in 0..<frames {
                mono[i] = Float(p[i * numChannels]) / 32768.0
            }
        }
    } else if audioFormat == 3 && bitsPerSample == 32 {
        let totalSamples = pcmSize / 4
        let frames = totalSamples / max(1, numChannels)
        mono = [Float](repeating: 0, count: frames)
        data.withUnsafeBytes { raw in
            let p = raw.baseAddress!.advanced(by: dOff).assumingMemoryBound(to: Float.self)
            for i in 0..<frames {
                mono[i] = p[i * numChannels]
            }
        }
    } else {
        return nil
    }

    if let lim = maxSamples, lim > 0, mono.count > lim {
        return Array(mono.prefix(lim))
    }
    return mono
}

func makeExtractor(modelPath: String, numThreads: Int) -> (extractor: SherpaOnnxSpeakerEmbeddingExtractorWrapper, loadMs: Double)? {
    let t0 = CFAbsoluteTimeGetCurrent()
    var wrapper: SherpaOnnxSpeakerEmbeddingExtractorWrapper? = nil
    modelPath.withCString { cModel in
        "cpu".withCString { cProv in
            var cfg = SherpaOnnxSpeakerEmbeddingExtractorConfig(
                model: cModel,
                num_threads: Int32(numThreads),
                debug: 0,
                provider: cProv
            )
            let w = SherpaOnnxSpeakerEmbeddingExtractorWrapper(config: &cfg)
            if w.impl != nil {
                wrapper = w
            }
        }
    }
    let loadMs = (CFAbsoluteTimeGetCurrent() - t0) * 1000.0
    guard let ex = wrapper else { return nil }
    return (ex, loadMs)
}

func extractEmbedding(_ extractor: SherpaOnnxSpeakerEmbeddingExtractorWrapper, samples: [Float]) -> (emb: [Float], ms: Double) {
    let t0 = CFAbsoluteTimeGetCurrent()
    let stream = extractor.createStream()
    stream.acceptWaveform(samples: samples, sampleRate: 16000)
    stream.inputFinished()
    let emb = extractor.compute(stream: stream)
    let ms = (CFAbsoluteTimeGetCurrent() - t0) * 1000.0
    return (emb, ms)
}

func l2Normalize(_ v: [Float]) -> [Float] {
    var sumSq: Double = 0.0
    for x in v { sumSq += Double(x) * Double(x) }
    let norm = Float(sqrt(sumSq) + 1e-12)
    return v.map { $0 / norm }
}

func cosine(_ a: [Float], _ b: [Float]) -> Float {
    guard a.count == b.count, !a.isEmpty else { return 0 }
    var dot: Double = 0
    var na: Double = 0
    var nb: Double = 0
    for i in 0..<a.count {
        let x = Double(a[i])
        let y = Double(b[i])
        dot += x * y
        na += x * x
        nb += y * y
    }
    return Float(dot / (sqrt(na) * sqrt(nb) + 1e-12))
}

func percentile(_ sorted: [Double], p: Double) -> Double {
    guard !sorted.isEmpty else { return 0 }
    let idx = min(sorted.count - 1, max(0, Int(ceil(p * Double(sorted.count))) - 1))
    return sorted[idx]
}

func parseArgs(_ args: [String]) -> (cmd: String, flags: [String: String]) {
    guard args.count >= 2 else { return ("", [:]) }
    let cmd = args[1]
    var flags: [String: String] = [:]
    var i = 2
    while i < args.count {
        let a = args[i]
        if a.hasPrefix("--"), i + 1 < args.count {
            flags[String(a.dropFirst(2))] = args[i + 1]
            i += 2
        } else {
            i += 1
        }
    }
    return (cmd, flags)
}

func runBench(flags: [String: String]) {
    guard let modelPath = flags["model"],
          let wav15Path = flags["wav-15"],
          let wav30Path = flags["wav-30"] else {
        fputs("Usage: bench_speaker_sv bench --model <m.onnx> --wav-15 <1.5s.wav> --wav-30 <3.0s.wav> [--threads 2] [--runs 20] [--manager-same <w.wav>] [--manager-diff <w.wav>] [--json-out <out.json>]\n", stderr)
        exit(2)
    }
    let numThreads = Int(flags["threads"] ?? "2") ?? 2
    let runs = Int(flags["runs"] ?? "20") ?? 20

    let sherpaVer = SherpaOnnxGetVersionStr().map { String(cString: $0) } ?? "unknown"
    let ortVer = SherpaOnnxGetOnnxruntimeVersionStr().map { String(cString: $0) } ?? "unknown"

    guard let wav15 = loadWav16k(wav15Path, maxSamples: 24000),
          let wav30 = loadWav16k(wav30Path, maxSamples: 48000) else {
        fputs("ERROR: failed to load wav-15 or wav-30\n", stderr)
        exit(1)
    }

    guard let (extractor, loadMs) = makeExtractor(modelPath: modelPath, numThreads: numThreads) else {
        fputs("ERROR: SherpaOnnxCreateSpeakerEmbeddingExtractor failed for \(modelPath)\n", stderr)
        exit(1)
    }
    let dim = extractor.dim
    guard dim > 0 else {
        fputs("ERROR: invalid embedding dim \(dim)\n", stderr)
        exit(1)
    }

    // Warmup
    let warm15 = extractEmbedding(extractor, samples: wav15)
    let warm30 = extractEmbedding(extractor, samples: wav30)
    guard warm15.emb.count == dim, warm30.emb.count == dim else {
        fputs("ERROR: empty or mismatched embedding output\n", stderr)
        exit(1)
    }
    // Check NaN / Inf
    for v in warm15.emb + warm30.emb {
        if !v.isFinite {
            fputs("ERROR: non-finite embedding value detected\n", stderr)
            exit(1)
        }
    }

    var times15: [Double] = []
    var times30: [Double] = []
    times15.reserveCapacity(runs)
    times30.reserveCapacity(runs)
    for _ in 0..<runs {
        times15.append(extractEmbedding(extractor, samples: wav15).ms)
    }
    for _ in 0..<runs {
        times30.append(extractEmbedding(extractor, samples: wav30).ms)
    }
    times15.sort()
    times30.sort()

    // Manager end-to-end verification
    var managerReport: [String: Any] = ["tested": false]
    if let mgr = SpeakerEmbeddingManagerWrapper(dim: dim) {
        let added = mgr.add(name: "self_spk", embedding: warm30.emb)
        var sameCos: Float = 1.0
        var diffCos: Float = 0.0
        var sameVerify = false
        var diffVerify = false
        var searchSame: String = ""
        var bestScoreSame: Float = 0.0

        let sameSamples = flags["manager-same"].flatMap { loadWav16k($0) } ?? wav15
        let sameEmb = extractEmbedding(extractor, samples: sameSamples).emb
        sameCos = cosine(warm30.emb, sameEmb)
        sameVerify = mgr.verify(name: "self_spk", embedding: sameEmb, threshold: 0.5)
        searchSame = mgr.search(embedding: sameEmb, threshold: 0.5) ?? ""
        if let top = mgr.bestMatches(embedding: sameEmb, threshold: 0.0, n: 1).first {
            bestScoreSame = top.score
        }

        if let diffPath = flags["manager-diff"], let diffSamples = loadWav16k(diffPath) {
            let diffEmb = extractEmbedding(extractor, samples: diffSamples).emb
            diffCos = cosine(warm30.emb, diffEmb)
            diffVerify = mgr.verify(name: "self_spk", embedding: diffEmb, threshold: 0.5)
        }

        let containsBefore = mgr.contains(name: "self_spk")
        let countBefore = mgr.numSpeakers
        let removed = mgr.remove(name: "self_spk")
        let countAfter = mgr.numSpeakers

        managerReport = [
            "tested": true,
            "addOk": added,
            "containsBeforeRemove": containsBefore,
            "countBeforeRemove": countBefore,
            "removeOk": removed,
            "countAfterRemove": countAfter,
            "sameCosine": Double(sameCos),
            "managerBestMatchScore": Double(bestScoreSame),
            "sameVerifyAt05": sameVerify,
            "searchSameAt05": searchSame,
            "diffCosine": Double(diffCos),
            "diffVerifyAt05": diffVerify,
        ]
    }

    let fileBytes = (try? FileManager.default.attributesOfItem(atPath: modelPath)[.size] as? NSNumber)?.intValue ?? 0
    let result: [String: Any] = [
        "sherpaOnnxVersion": sherpaVer,
        "onnxruntimeVersion": ortVer,
        "modelPath": modelPath,
        "modelBytes": fileBytes,
        "modelMB": (Double(fileBytes) / 1_000_000.0 * 100.0).rounded() / 100.0,
        "modelMiB": (Double(fileBytes) / 1_048_576.0 * 100.0).rounded() / 100.0,
        "numThreads": numThreads,
        "dim": dim,
        "coldLoadMs": (loadMs * 100.0).rounded() / 100.0,
        "warmup15Ms": (warm15.ms * 100.0).rounded() / 100.0,
        "warmup30Ms": (warm30.ms * 100.0).rounded() / 100.0,
        "runs": runs,
        "lat15sMs": [
            "p50": (percentile(times15, p: 0.50) * 100.0).rounded() / 100.0,
            "p95": (percentile(times15, p: 0.95) * 100.0).rounded() / 100.0,
            "mean": ((times15.reduce(0, +) / Double(times15.count)) * 100.0).rounded() / 100.0,
            "min": ((times15.first ?? 0) * 100.0).rounded() / 100.0,
            "max": ((times15.last ?? 0) * 100.0).rounded() / 100.0,
        ],
        "lat30sMs": [
            "p50": (percentile(times30, p: 0.50) * 100.0).rounded() / 100.0,
            "p95": (percentile(times30, p: 0.95) * 100.0).rounded() / 100.0,
            "mean": ((times30.reduce(0, +) / Double(times30.count)) * 100.0).rounded() / 100.0,
            "min": ((times30.first ?? 0) * 100.0).rounded() / 100.0,
            "max": ((times30.last ?? 0) * 100.0).rounded() / 100.0,
        ],
        "manager": managerReport,
        "emb15Norm": l2Normalize(warm15.emb).map { Double($0) },
        "emb30Norm": l2Normalize(warm30.emb).map { Double($0) },
    ]

    let jsonData = try! JSONSerialization.data(withJSONObject: result, options: [.prettyPrinted, .sortedKeys])
    if let outPath = flags["json-out"] {
        try! jsonData.write(to: URL(fileURLWithPath: outPath))
    }
    let summary: [String: Any] = [
        "sherpa": sherpaVer,
        "ort": ortVer,
        "model": (modelPath as NSString).lastPathComponent,
        "dim": dim,
        "coldLoadMs": result["coldLoadMs"]!,
        "lat15sMs": result["lat15sMs"]!,
        "lat30sMs": result["lat30sMs"]!,
        "managerOk": (managerReport["addOk"] as? Bool ?? false) && (managerReport["removeOk"] as? Bool ?? false),
    ]
    let sumData = try! JSONSerialization.data(withJSONObject: summary, options: [.sortedKeys])
    print(String(data: sumData, encoding: .utf8)!)
}

func runExtract(flags: [String: String]) {
    guard let modelPath = flags["model"],
          let manifestPath = flags["manifest"],
          let outPath = flags["out"] else {
        fputs("Usage: bench_speaker_sv extract --model <m.onnx> --manifest <in.jsonl> --out <emb.jsonl> [--threads 2]\n", stderr)
        exit(2)
    }
    let numThreads = Int(flags["threads"] ?? "2") ?? 2
    guard let (extractor, loadMs) = makeExtractor(modelPath: modelPath, numThreads: numThreads) else {
        fputs("ERROR: failed to create extractor for \(modelPath)\n", stderr)
        exit(1)
    }
    guard let content = try? String(contentsOfFile: manifestPath, encoding: .utf8) else {
        fputs("ERROR: cannot read manifest \(manifestPath)\n", stderr)
        exit(1)
    }

    FileManager.default.createFile(atPath: outPath, contents: nil)
    guard let fh = FileHandle(forWritingAtPath: outPath) else {
        fputs("ERROR: cannot open output \(outPath)\n", stderr)
        exit(1)
    }
    defer { try? fh.close() }

    var count = 0
    var failed = 0
    var totalMs = 0.0
    let lines = content.split(separator: "\n", omittingEmptySubsequences: true)

    for line in lines {
        guard let data = line.data(using: .utf8),
              let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let id = obj["id"] as? String,
              let wavPath = obj["wav_path"] as? String else {
            failed += 1
            continue
        }
        let maxSec = obj["max_sec"] as? Double
        let startSec = obj["start_sec"] as? Double ?? 0.0
        guard var samples = loadWav16k(wavPath) else {
            failed += 1
            continue
        }
        let startIdx = min(samples.count, max(0, Int(round(startSec * 16000.0))))
        if startIdx > 0 {
            samples = Array(samples[startIdx...])
        }
        if let msLimit = maxSec, msLimit > 0 {
            let maxN = Int(round(msLimit * 16000.0))
            if samples.count > maxN {
                samples = Array(samples.prefix(maxN))
            }
        }
        let (emb, ms) = extractEmbedding(extractor, samples: samples)
        if emb.isEmpty || emb.contains(where: { !$0.isFinite }) {
            failed += 1
            continue
        }
        let normEmb = l2Normalize(emb)
        let rec: [String: Any] = [
            "id": id,
            "dim": normEmb.count,
            "dur_sec": (Double(samples.count) / 16000.0 * 1000.0).rounded() / 1000.0,
            "ms": (ms * 100.0).rounded() / 100.0,
            "embedding": normEmb.map { Double($0) },
        ]
        var lineData = try! JSONSerialization.data(withJSONObject: rec, options: [])
        lineData.append(0x0A)
        fh.write(lineData)
        count += 1
        totalMs += ms
    }

    let summary: [String: Any] = [
        "model": (modelPath as NSString).lastPathComponent,
        "dim": extractor.dim,
        "coldLoadMs": (loadMs * 100.0).rounded() / 100.0,
        "extracted": count,
        "failed": failed,
        "avgMs": count > 0 ? ((totalMs / Double(count)) * 100.0).rounded() / 100.0 : 0.0,
    ]
    let sumData = try! JSONSerialization.data(withJSONObject: summary, options: [.sortedKeys])
    print(String(data: sumData, encoding: .utf8)!)
}

@main
struct BenchSpeakerSV {
    static func main() {
        let (cmd, flags) = parseArgs(CommandLine.arguments)
        switch cmd {
        case "bench":
            runBench(flags: flags)
        case "extract":
            runExtract(flags: flags)
        default:
            fputs("Usage: bench_speaker_sv <bench|extract> ...\n", stderr)
            exit(2)
        }
    }
}
