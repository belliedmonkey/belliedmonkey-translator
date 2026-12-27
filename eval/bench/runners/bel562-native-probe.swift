// eval/bench/runners/bel562-native-probe.swift — BEL-562 Native Apple Silicon SherpaOnnxC Probe
//
// Two deterministic native verification tasks on BelliedMonkey's vendored SherpaOnnxC + ORT runtime:
//   1. `--task tail-silence`: Appends 0.0s / 0.5s / 1.5s / 3.0s digital silence to real 16 kHz speech WAVs
//      and records raw decoded text before/after trailing silence flush (BEL-562 / GSREval #29).
//   2. `--task thread-bench`: Interleaved >=5-round Apple Silicon thread sweep comparing
//      threads = 1, 2, 4, hw.perflevel0.physicalcpu (P-Core), hw.physicalcpu (All-Core)
//      with 1 untimed warmup per arm, median/P50/P95/min-max range, error count, and exact-text parity.
//
// Build example (using vendored macOS xcframeworks):
//   xcrun swiftc -O \
//     -F <VENDOR>/sherpa-onnx/macos/sherpa-onnx.xcframework/macos-arm64_x86_64 \
//     -F <VENDOR>/onnxruntime-libs/macos/onnxruntime.xcframework/macos-arm64_x86_64 \
//     -framework SherpaOnnxC -framework onnxruntime -lc++ \
//     -Xlinker -rpath -Xlinker <VENDOR>/sherpa-onnx/macos/sherpa-onnx.xcframework/macos-arm64_x86_64 \
//     -Xlinker -rpath -Xlinker <VENDOR>/onnxruntime-libs/macos/onnxruntime.xcframework/macos-arm64_x86_64 \
//     eval/bench/runners/bel562-native-probe.swift -o /tmp/bel562-native-probe

import Foundation
import Darwin
import SherpaOnnxC

final class CStringArena {
    private var ptrs: [UnsafeMutablePointer<CChar>] = []
    func cstr(_ s: String) -> UnsafePointer<CChar> {
        let dup = strdup(s)!
        ptrs.append(dup)
        return UnsafePointer(dup)
    }
    deinit {
        for p in ptrs { free(p) }
    }
}

func monoMs() -> Double {
    Double(DispatchTime.now().uptimeNanoseconds) / 1_000_000.0
}

func sysctlInt(_ name: String) -> Int {
    var val: Int32 = 0
    var size = MemoryLayout<Int32>.size
    if sysctlbyname(name, &val, &size, nil, 0) == 0 {
        return Int(val)
    }
    return 0
}

func sysctlString(_ name: String) -> String {
    var size: Int = 0
    guard sysctlbyname(name, nil, &size, nil, 0) == 0, size > 0 else { return "unknown" }
    var buf = [CChar](repeating: 0, count: size)
    guard sysctlbyname(name, &buf, &size, nil, 0) == 0 else { return "unknown" }
    return String(cString: buf)
}

func currentMaxRssMb() -> Double {
    var ru = rusage()
    if getrusage(RUSAGE_SELF, &ru) == 0 {
        return (Double(ru.ru_maxrss) / (1024.0 * 1024.0) * 10.0).rounded() / 10.0
    }
    return 0.0
}

func percentile(_ sorted: [Double], _ p: Double) -> Double {
    guard !sorted.isEmpty else { return 0.0 }
    if sorted.count == 1 { return sorted[0] }
    let idx = p * Double(sorted.count - 1)
    let lo = Int(floor(idx))
    let hi = Int(ceil(idx))
    if lo == hi { return sorted[lo] }
    let frac = idx - Double(lo)
    return sorted[lo] * (1.0 - frac) + sorted[hi] * frac
}

func round1(_ v: Double) -> Double { (v * 10.0).rounded() / 10.0 }
func round2(_ v: Double) -> Double { (v * 100.0).rounded() / 100.0 }
func round4(_ v: Double) -> Double { (v * 10000.0).rounded() / 10000.0 }

struct InputClip {
    let id: String
    let lang: String
    let sampleRate: Int
    let samples: [Float]
    var audioSec: Double { sampleRate > 0 ? Double(samples.count) / Double(sampleRate) : 0.0 }
}

struct HardwareTopology: Codable {
    let model: String
    let physical_cpu: Int
    let logical_cpu: Int
    let p_cores: Int
    let e_cores: Int
    let sherpa_version: String
    let ort_version: String
}

struct PadDecodeEntry: Codable {
    let pad_sec: Double
    let fed_sec: Double
    let decode_ms: Double
    let text: String
    let detected_lang: String
}

struct TailSilenceItem: Codable {
    let id: String
    let lang: String
    let audio_sec: Double
    let base_text: String
    let base_decode_ms: Double
    let base_detected_lang: String
    let pads: [PadDecodeEntry]
}

struct TailSilenceReport: Codable {
    let task: String
    let engine_id: String
    let mode: String
    let language_mode: String
    let threads: Int
    let hardware: HardwareTopology
    let load_ms: Double
    let peak_rss_mb: Double
    let items: [TailSilenceItem]
}

struct ThreadRoundRecord: Codable {
    let round: Int
    let order_index: Int
    let load_ms: Double
    let total_decode_ms: Double
    let avg_rtf: Double
    let errors: Int
    let exact_matches_vs_ref: Int
    let utt_decode_ms: [Double]
}

struct ThreadArmSummary: Codable {
    let threads: Int
    let role: String
    let rounds: Int
    let errors: Int
    let exact_text_parity_pct: Double
    let load_ms_median: Double
    let total_decode_ms_median: Double
    let total_decode_ms_min: Double
    let total_decode_ms_max: Double
    let utt_p50_ms: Double
    let utt_p95_ms: Double
    let utt_min_ms: Double
    let utt_max_ms: Double
    let median_rtf: Double
    let speedup_vs_t1: Double
    let delta_pct_vs_t2: Double
    let round_records: [ThreadRoundRecord]
}

struct ThreadBenchReport: Codable {
    let task: String
    let engine_id: String
    let mode: String
    let language_mode: String
    let clip_count: Int
    let total_audio_sec: Double
    let rounds: Int
    let hardware: HardwareTopology
    let arms: [ThreadArmSummary]
    let peak_rss_mb: Double
}

func firstExisting(in dir: String, candidates: [String]) -> String {
    let fm = FileManager.default
    for c in candidates {
        let p = (dir as NSString).appendingPathComponent(c)
        if fm.fileExists(atPath: p) { return p }
    }
    fputs("ERROR: missing model file in \(dir); tried \(candidates)\n", stderr)
    exit(3)
}

final class RecognizerHandle {
    let ptr: OpaquePointer
    let mode: String
    let languageMode: String
    private let arena: CStringArena

    init?(mode: String, modelDir: String, threads: Int, languageOverride: String, whisperPrefix: String, languageMode: String) {
        self.mode = mode
        self.languageMode = languageMode
        self.arena = CStringArena()
        var cfg = SherpaOnnxOfflineRecognizerConfig()
        memset(&cfg, 0, MemoryLayout<SherpaOnnxOfflineRecognizerConfig>.size)
        cfg.feat_config.sample_rate = 16000
        cfg.feat_config.feature_dim = 80
        cfg.model_config.num_threads = Int32(threads)
        cfg.model_config.provider = arena.cstr("cpu")
        cfg.model_config.debug = 0
        cfg.decoding_method = arena.cstr("greedy_search")
        cfg.max_active_paths = 4

        switch mode {
        case "sensevoice":
            let model = firstExisting(in: modelDir, candidates: ["model.int8.onnx", "model.onnx"])
            let tokens = firstExisting(in: modelDir, candidates: ["tokens.txt"])
            let svLang = languageOverride.isEmpty ? "auto" : languageOverride
            cfg.model_config.sense_voice.model = arena.cstr(model)
            cfg.model_config.sense_voice.language = arena.cstr(svLang)
            cfg.model_config.sense_voice.use_itn = 1
            cfg.model_config.tokens = arena.cstr(tokens)
            cfg.model_config.model_type = arena.cstr("sense_voice")
        case "whisper":
            let pfx = whisperPrefix.isEmpty ? "small" : whisperPrefix
            let enc = firstExisting(in: modelDir, candidates: ["\(pfx)-encoder.int8.onnx", "encoder.int8.onnx"])
            let dec = firstExisting(in: modelDir, candidates: ["\(pfx)-decoder.int8.onnx", "decoder.int8.onnx"])
            let tok = firstExisting(in: modelDir, candidates: ["\(pfx)-tokens.txt", "tokens.txt"])
            cfg.model_config.whisper.encoder = arena.cstr(enc)
            cfg.model_config.whisper.decoder = arena.cstr(dec)
            cfg.model_config.whisper.language = arena.cstr(languageOverride)
            cfg.model_config.whisper.task = arena.cstr("transcribe")
            cfg.model_config.whisper.tail_paddings = -1
            cfg.model_config.tokens = arena.cstr(tok)
            cfg.model_config.model_type = arena.cstr("whisper")
        case "parakeet":
            let enc = firstExisting(in: modelDir, candidates: ["encoder.int8.onnx", "encoder.onnx"])
            let dec = firstExisting(in: modelDir, candidates: ["decoder.int8.onnx", "decoder.onnx"])
            let joi = firstExisting(in: modelDir, candidates: ["joiner.int8.onnx", "joiner.onnx"])
            let tok = firstExisting(in: modelDir, candidates: ["tokens.txt"])
            cfg.model_config.transducer.encoder = arena.cstr(enc)
            cfg.model_config.transducer.decoder = arena.cstr(dec)
            cfg.model_config.transducer.joiner = arena.cstr(joi)
            cfg.model_config.tokens = arena.cstr(tok)
            cfg.model_config.model_type = arena.cstr("nemo_transducer")
        case "qwen3":
            let cf = firstExisting(in: modelDir, candidates: ["conv_frontend.onnx", "conv_frontend.int8.onnx"])
            let enc = firstExisting(in: modelDir, candidates: ["encoder.int8.onnx", "encoder.onnx"])
            let dec = firstExisting(in: modelDir, candidates: ["decoder.int8.onnx", "decoder.onnx"])
            let tokDir = firstExisting(in: modelDir, candidates: ["tokenizer"])
            cfg.feat_config.feature_dim = 128
            cfg.model_config.qwen3_asr.conv_frontend = arena.cstr(cf)
            cfg.model_config.qwen3_asr.encoder = arena.cstr(enc)
            cfg.model_config.qwen3_asr.decoder = arena.cstr(dec)
            cfg.model_config.qwen3_asr.tokenizer = arena.cstr(tokDir)
            cfg.model_config.qwen3_asr.max_total_len = 512
            cfg.model_config.qwen3_asr.max_new_tokens = 128
            cfg.model_config.qwen3_asr.temperature = 1e-6
            cfg.model_config.qwen3_asr.top_p = 0.8
            cfg.model_config.qwen3_asr.seed = 42
            cfg.model_config.qwen3_asr.hotwords = arena.cstr("")
            cfg.model_config.tokens = arena.cstr("")
            cfg.model_config.model_type = arena.cstr("")
        default:
            fputs("ERROR: unsupported mode \(mode)\n", stderr)
            exit(2)
        }

        guard let created = SherpaOnnxCreateOfflineRecognizer(&cfg) else {
            return nil
        }
        self.ptr = created
    }

    deinit {
        SherpaOnnxDestroyOfflineRecognizer(ptr)
    }

    func decode(samples: [Float], sampleRate: Int, clipLang: String) -> (text: String, lang: String, ms: Double, ok: Bool) {
        guard let stream = SherpaOnnxCreateOfflineStream(ptr) else {
            return ("", "", 0.0, false)
        }
        defer { SherpaOnnxDestroyOfflineStream(stream) }
        if mode == "whisper" {
            SherpaOnnxOfflineStreamSetOption(stream, "max_tokens_per_second", "24")
            if languageMode == "per-item" && !clipLang.isEmpty {
                "language".withCString { cKey in
                    clipLang.withCString { cVal in
                        SherpaOnnxOfflineStreamSetOption(stream, cKey, cVal)
                    }
                }
            }
        }
        var feed = samples
        if mode == "qwen3" && feed.count > 160_000 {
            feed = Array(feed.suffix(160_000))
        }
        let t0 = monoMs()
        feed.withUnsafeBufferPointer { buf in
            if let base = buf.baseAddress {
                SherpaOnnxAcceptWaveformOffline(stream, Int32(sampleRate), base, Int32(buf.count))
            }
        }
        SherpaOnnxDecodeOfflineStream(ptr, stream)
        let dt = monoMs() - t0
        var text = ""
        var detLang = ""
        if let res = SherpaOnnxGetOfflineStreamResult(stream) {
            text = res.pointee.text.map { String(cString: $0) } ?? ""
            detLang = res.pointee.lang.map { String(cString: $0) } ?? ""
            SherpaOnnxDestroyOfflineRecognizerResult(res)
        }
        return (text.trimmingCharacters(in: .whitespacesAndNewlines), detLang, dt, true)
    }
}

// MARK: - CLI Parsing
var task = ""
var mode = ""
var engineId = ""
var modelDir = ""
var manifestPath = ""
var outPath = ""
var whisperPrefix = "small"
var languageMode = "auto" // "auto" | "per-item"
var languageOverride = ""
var threads = 2
var rounds = 5
var threadListRaw = ""
var maxClips = 0

let args = CommandLine.arguments
var i = 1
while i < args.count {
    let a = args[i]
    func next() -> String {
        i += 1
        guard i < args.count else { fputs("Missing value for \(a)\n", stderr); exit(2) }
        return args[i]
    }
    switch a {
    case "--task": task = next()
    case "--mode": mode = next()
    case "--engine-id": engineId = next()
    case "--model-dir": modelDir = next()
    case "--manifest": manifestPath = next()
    case "--out": outPath = next()
    case "--whisper-prefix": whisperPrefix = next()
    case "--lang-mode": languageMode = next()
    case "--language": languageOverride = next()
    case "--threads": threads = Int(next()) ?? 2
    case "--rounds": rounds = max(1, Int(next()) ?? 5)
    case "--thread-list": threadListRaw = next()
    case "--max-clips": maxClips = Int(next()) ?? 0
    default:
        fputs("Unknown arg: \(a)\n", stderr)
        exit(2)
    }
    i += 1
}

if task.isEmpty || mode.isEmpty || modelDir.isEmpty || manifestPath.isEmpty {
    fputs("Usage: bel562-native-probe --task tail-silence|thread-bench --mode sensevoice|whisper|parakeet|qwen3 --model-dir DIR --manifest TSV [--out JSON]\n", stderr)
    exit(2)
}
if engineId.isEmpty { engineId = mode }

let pCores = max(1, sysctlInt("hw.perflevel0.physicalcpu"))
let eCores = max(0, sysctlInt("hw.perflevel1.physicalcpu"))
let physCores = max(1, sysctlInt("hw.physicalcpu"))
let logCores = max(1, sysctlInt("hw.logicalcpu"))
let hw = HardwareTopology(
    model: sysctlString("hw.model"),
    physical_cpu: physCores,
    logical_cpu: logCores,
    p_cores: pCores,
    e_cores: eCores,
    sherpa_version: SherpaOnnxGetVersionStr().map { String(cString: $0) } ?? "unknown",
    ort_version: SherpaOnnxGetOnnxruntimeVersionStr().map { String(cString: $0) } ?? "unknown"
)

// Load all WAV clips into memory once so disk I/O never skews decode timing.
let rawManifest = try String(contentsOfFile: manifestPath, encoding: .utf8)
var clips: [InputClip] = []
for line in rawManifest.split(whereSeparator: \.isNewline) {
    let s = line.trimmingCharacters(in: .whitespaces)
    if s.isEmpty || s.hasPrefix("#") { continue }
    let parts = s.split(separator: "\t", omittingEmptySubsequences: false)
    guard parts.count >= 3 else { continue }
    let cid = String(parts[0])
    let clang = String(parts[1])
    let wavPath = String(parts[2])
    guard let wave = SherpaOnnxReadWave(wavPath) else {
        fputs("WARNING: skipping unreadable WAV \(cid)\n", stderr)
        continue
    }
    let sr = Int(wave.pointee.sample_rate)
    let n = Int(wave.pointee.num_samples)
    let samples = Array(UnsafeBufferPointer(start: wave.pointee.samples, count: n))
    SherpaOnnxFreeWave(wave)
    clips.append(InputClip(id: cid, lang: clang, sampleRate: sr, samples: samples))
    if maxClips > 0 && clips.count >= maxClips { break }
}

guard !clips.isEmpty else {
    fputs("ERROR: no clips loaded from manifest\n", stderr)
    exit(4)
}

let enc = JSONEncoder()
enc.outputFormatting = [.prettyPrinted, .sortedKeys]

if task == "tail-silence" {
    let tLoad0 = monoMs()
    guard let reco = RecognizerHandle(
        mode: mode, modelDir: modelDir, threads: threads,
        languageOverride: languageOverride, whisperPrefix: whisperPrefix, languageMode: languageMode
    ) else {
        fputs("ERROR: failed to create recognizer for \(engineId)\n", stderr)
        exit(5)
    }
    let loadMs = round1(monoMs() - tLoad0)
    let padDurations: [Double] = [0.5, 1.5, 3.0]
    var items: [TailSilenceItem] = []

    for clip in clips {
        let base = reco.decode(samples: clip.samples, sampleRate: clip.sampleRate, clipLang: clip.lang)
        var padEntries: [PadDecodeEntry] = []
        for padSec in padDurations {
            let extra = Int((padSec * Double(clip.sampleRate)).rounded())
            var padded = clip.samples
            padded.append(contentsOf: repeatElement(Float(0), count: extra))
            let dec = reco.decode(samples: padded, sampleRate: clip.sampleRate, clipLang: clip.lang)
            let fedSec = Double(padded.count) / Double(max(1, clip.sampleRate))
            padEntries.append(PadDecodeEntry(
                pad_sec: padSec,
                fed_sec: round2(fedSec),
                decode_ms: round1(dec.ms),
                text: dec.text,
                detected_lang: dec.lang
            ))
        }
        items.append(TailSilenceItem(
            id: clip.id,
            lang: clip.lang,
            audio_sec: round2(clip.audioSec),
            base_text: base.text,
            base_decode_ms: round1(base.ms),
            base_detected_lang: base.lang,
            pads: padEntries
        ))
        print(String(format: "[tail-silence] %@ %@ (%.2fs) base=%@ | +3.0s=%@",
                     engineId, clip.id, clip.audioSec,
                     String(base.text.prefix(48)),
                     String((padEntries.last?.text ?? "").prefix(48))))
    }

    let report = TailSilenceReport(
        task: "tail-silence",
        engine_id: engineId,
        mode: mode,
        language_mode: languageMode,
        threads: threads,
        hardware: hw,
        load_ms: loadMs,
        peak_rss_mb: currentMaxRssMb(),
        items: items
    )
    let data = try enc.encode(report)
    if !outPath.isEmpty {
        try data.write(to: URL(fileURLWithPath: outPath))
    } else {
        print(String(data: data, encoding: .utf8) ?? "")
    }
} else if task == "thread-bench" {
    var threadList: [Int]
    if !threadListRaw.isEmpty {
        threadList = threadListRaw.split(separator: ",").compactMap { Int($0.trimmingCharacters(in: .whitespaces)) }.filter { $0 > 0 }
    } else {
        let list = [1, 2, 4, pCores, physCores]
        var dedup: [Int] = []
        for t in list where !dedup.contains(t) { dedup.append(t) }
        threadList = dedup
    }

    let totalAudioSec = clips.reduce(0.0) { $0 + $1.audioSec }
    var refTexts: [String: String] = [:]
    var perThreadRounds: [Int: [ThreadRoundRecord]] = [:]
    for t in threadList { perThreadRounds[t] = [] }

    // Reference pass at threads=2 (or first arm) for exact-text parity check
    let refThreads = threadList.contains(2) ? 2 : threadList[0]
    do {
        guard let refReco = RecognizerHandle(
            mode: mode, modelDir: modelDir, threads: refThreads,
            languageOverride: languageOverride, whisperPrefix: whisperPrefix, languageMode: languageMode
        ) else {
            fputs("ERROR: failed to create reference recognizer\n", stderr)
            exit(5)
        }
        for clip in clips {
            let r = refReco.decode(samples: clip.samples, sampleRate: clip.sampleRate, clipLang: clip.lang)
            refTexts[clip.id] = r.text
        }
    }

    // Interleaved rotated rounds (eliminates thermal / ordering bias per pstack benchmark-checklist)
    for roundIdx in 0..<rounds {
        let nArms = threadList.count
        for orderIdx in 0..<nArms {
            let tCount = threadList[(orderIdx + roundIdx) % nArms]
            let tLoad0 = monoMs()
            guard let reco = RecognizerHandle(
                mode: mode, modelDir: modelDir, threads: tCount,
                languageOverride: languageOverride, whisperPrefix: whisperPrefix, languageMode: languageMode
            ) else {
                perThreadRounds[tCount]?.append(ThreadRoundRecord(
                    round: roundIdx + 1, order_index: orderIdx, load_ms: 0, total_decode_ms: 0,
                    avg_rtf: 0, errors: clips.count, exact_matches_vs_ref: 0, utt_decode_ms: []
                ))
                continue
            }
            let loadMs = round1(monoMs() - tLoad0)
            // 1 untimed warmup pass to prime ORT thread pool & caches
            _ = reco.decode(samples: clips[0].samples, sampleRate: clips[0].sampleRate, clipLang: clips[0].lang)

            var uttMs: [Double] = []
            var totalDecMs = 0.0
            var errs = 0
            var matches = 0
            for clip in clips {
                let r = reco.decode(samples: clip.samples, sampleRate: clip.sampleRate, clipLang: clip.lang)
                if !r.ok { errs += 1 }
                if r.text == refTexts[clip.id] { matches += 1 }
                uttMs.append(round1(r.ms))
                totalDecMs += r.ms
            }
            let avgRtf = totalAudioSec > 0 ? (totalDecMs / 1000.0) / totalAudioSec : 0.0
            perThreadRounds[tCount]?.append(ThreadRoundRecord(
                round: roundIdx + 1,
                order_index: orderIdx,
                load_ms: loadMs,
                total_decode_ms: round1(totalDecMs),
                avg_rtf: round4(avgRtf),
                errors: errs,
                exact_matches_vs_ref: matches,
                utt_decode_ms: uttMs
            ))
            print(String(format: "[thread-bench] %@ R%d/%d T=%2d load=%5.1fms total=%7.1fms rtf=%.4f parity=%d/%d errs=%d",
                         engineId, roundIdx + 1, rounds, tCount, loadMs, totalDecMs, avgRtf, matches, clips.count, errs))
        }
    }

    // Aggregate per thread arm
    var medians: [Int: Double] = [:]
    for t in threadList {
        let recs = perThreadRounds[t] ?? []
        let totals = recs.map { $0.total_decode_ms }.sorted()
        medians[t] = percentile(totals, 0.5)
    }
    let t1Median = medians[1] ?? medians[threadList[0]] ?? 1.0
    let t2Median = medians[2] ?? t1Median

    var arms: [ThreadArmSummary] = []
    for t in threadList {
        let recs = perThreadRounds[t] ?? []
        let totals = recs.map { $0.total_decode_ms }.sorted()
        let loads = recs.map { $0.load_ms }.sorted()
        let allUtts = recs.flatMap { $0.utt_decode_ms }.sorted()
        let medTotal = percentile(totals, 0.5)
        let medRtf = totalAudioSec > 0 ? (medTotal / 1000.0) / totalAudioSec : 0.0
        let totalErrs = recs.reduce(0) { $0 + $1.errors }
        let totalMatches = recs.reduce(0) { $0 + $1.exact_matches_vs_ref }
        let totalChecks = max(1, recs.count * clips.count)
        let role: String
        if t == pCores && t == physCores { role = "p_and_all_cores" }
        else if t == pCores { role = "p_cores_only" }
        else if t == physCores { role = "all_physical_cores" }
        else if t == 2 { role = "prod_default_mobile" }
        else if t == 4 { role = "prod_default_desktop_bigpack" }
        else { role = "fixed_\(t)" }

        let speedup = medTotal > 0 ? t1Median / medTotal : 0.0
        let deltaVsT2 = t2Median > 0 ? ((medTotal - t2Median) / t2Median) * 100.0 : 0.0

        arms.append(ThreadArmSummary(
            threads: t,
            role: role,
            rounds: recs.count,
            errors: totalErrs,
            exact_text_parity_pct: round2(Double(totalMatches) / Double(totalChecks) * 100.0),
            load_ms_median: round1(percentile(loads, 0.5)),
            total_decode_ms_median: round1(medTotal),
            total_decode_ms_min: round1(totals.first ?? 0),
            total_decode_ms_max: round1(totals.last ?? 0),
            utt_p50_ms: round1(percentile(allUtts, 0.5)),
            utt_p95_ms: round1(percentile(allUtts, 0.95)),
            utt_min_ms: round1(allUtts.first ?? 0),
            utt_max_ms: round1(allUtts.last ?? 0),
            median_rtf: round4(medRtf),
            speedup_vs_t1: round2(speedup),
            delta_pct_vs_t2: round2(deltaVsT2),
            round_records: recs
        ))
    }

    let report = ThreadBenchReport(
        task: "thread-bench",
        engine_id: engineId,
        mode: mode,
        language_mode: languageMode,
        clip_count: clips.count,
        total_audio_sec: round2(totalAudioSec),
        rounds: rounds,
        hardware: hw,
        arms: arms,
        peak_rss_mb: currentMaxRssMb()
    )
    let data = try enc.encode(report)
    if !outPath.isEmpty {
        try data.write(to: URL(fileURLWithPath: outPath))
    } else {
        print(String(data: data, encoding: .utf8) ?? "")
    }
} else {
    fputs("ERROR: unknown task \(task)\n", stderr)
    exit(2)
}
