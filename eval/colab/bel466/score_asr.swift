// score_asr.swift — Unified native macOS SherpaOnnxC Round-Trip ASR scorer (SenseVoice v4 + Whisper Pack B v3).
//
// Build (from repo root):
//   xcrun swiftc -O \
//     -F app/native/vendor/sherpa-onnx/macos/sherpa-onnx.xcframework/macos-arm64_x86_64 \
//     -F app/native/vendor/onnxruntime-libs/macos/onnxruntime.xcframework/macos-arm64_x86_64 \
//     -framework SherpaOnnxC -framework onnxruntime -lc++ \
//     -Xlinker -rpath -Xlinker @executable_path/../../app/native/vendor/sherpa-onnx/macos/sherpa-onnx.xcframework/macos-arm64_x86_64 \
//     -Xlinker -rpath -Xlinker @executable_path/../../app/native/vendor/onnxruntime-libs/macos/onnxruntime.xcframework/macos-arm64_x86_64 \
//     -module-cache-path /tmp/swift_modcache \
//     eval/colab/bel466/score_asr.swift -o .local/w3t6-work/score_asr
//
// Usage:
//   score_asr sensevoice <model_dir> <manifest.tsv> <out.json>
//   score_asr whisper    <model_dir> <manifest.tsv> <out.json>
// Where manifest.tsv lines are: <id>\t<lang>\t<wav_16k_path>

import Foundation
import SherpaOnnxC

func loadWav16k(_ path: String) -> [Float] {
    guard let data = try? Data(contentsOf: URL(fileURLWithPath: path)), data.count > 44 else { return [] }
    var off = 12
    while off + 8 <= data.count {
        let id = String(data: data[off..<(off + 4)], encoding: .ascii) ?? ""
        let sz = Int(data.withUnsafeBytes { $0.loadUnaligned(fromByteOffset: off + 4, as: UInt32.self) })
        off += 8
        if id == "data" {
            let count = min(sz / 2, (data.count - off) / 2)
            var out = [Float](repeating: 0, count: count)
            data.withUnsafeBytes { raw in
                let p = raw.baseAddress!.advanced(by: off).assumingMemoryBound(to: Int16.self)
                for i in 0..<count { out[i] = Float(p[i]) / 32768.0 }
            }
            return out
        }
        off += sz + (sz & 1)
    }
    return []
}

let args = CommandLine.arguments
guard args.count >= 5 else {
    fputs("Usage: score_asr <sensevoice|whisper> <model_dir> <manifest.tsv> <out.json>\n", stderr)
    exit(2)
}

let engine = args[1]
let modelDir = args[2]
let manifestPath = args[3]
let outJsonPath = args[4]

var cfg = SherpaOnnxOfflineRecognizerConfig()
cfg.feat_config.sample_rate = 16000
cfg.feat_config.feature_dim = 80
cfg.model_config.num_threads = 2
cfg.model_config.debug = 0
cfg.model_config.provider = UnsafePointer(strdup("cpu")!)
cfg.decoding_method = UnsafePointer(strdup("greedy_search")!)

if engine == "sensevoice" {
    cfg.model_config.sense_voice.model = UnsafePointer(strdup("\(modelDir)/model.int8.onnx")!)
    cfg.model_config.sense_voice.language = UnsafePointer(strdup("auto")!)
    cfg.model_config.sense_voice.use_itn = 1
    cfg.model_config.tokens = UnsafePointer(strdup("\(modelDir)/tokens.txt")!)
} else if engine == "whisper" {
    cfg.model_config.whisper.encoder = UnsafePointer(strdup("\(modelDir)/small-encoder.int8.onnx")!)
    cfg.model_config.whisper.decoder = UnsafePointer(strdup("\(modelDir)/small-decoder.int8.onnx")!)
    cfg.model_config.whisper.language = UnsafePointer(strdup("")!)
    cfg.model_config.whisper.task = UnsafePointer(strdup("transcribe")!)
    cfg.model_config.whisper.tail_paddings = -1
    cfg.model_config.tokens = UnsafePointer(strdup("\(modelDir)/small-tokens.txt")!)
    cfg.model_config.model_type = UnsafePointer(strdup("whisper")!)
} else {
    fputs("Unknown engine: \(engine)\n", stderr)
    exit(2)
}

guard let rec = SherpaOnnxCreateOfflineRecognizer(&cfg) else {
    fputs("ERROR: failed to create recognizer for \(engine) at \(modelDir)\n", stderr)
    exit(1)
}
defer { SherpaOnnxDestroyOfflineRecognizer(rec) }

let manifestTxt = try! String(contentsOfFile: manifestPath, encoding: .utf8)
var outMap: [String: String] = [:]

for rawLine in manifestTxt.split(separator: "\n") {
    let parts = rawLine.split(separator: "\t").map(String.init)
    guard parts.count >= 3 else { continue }
    let uid = parts[0]
    let lang = parts[1]
    let wavPath = parts[2]
    let wav = loadWav16k(wavPath)
    guard !wav.isEmpty else {
        outMap[uid] = ""
        continue
    }
    guard let st = SherpaOnnxCreateOfflineStream(rec) else { continue }
    if engine == "whisper" && !lang.isEmpty {
        "language".withCString { ck in
            lang.withCString { cv in
                SherpaOnnxOfflineStreamSetOption(st, ck, cv)
            }
        }
        "max_tokens_per_second".withCString { ck in
            "24".withCString { cv in
                SherpaOnnxOfflineStreamSetOption(st, ck, cv)
            }
        }
    }
    wav.withUnsafeBufferPointer { SherpaOnnxAcceptWaveformOffline(st, 16000, $0.baseAddress, Int32($0.count)) }
    SherpaOnnxDecodeOfflineStream(rec, st)
    let r = SherpaOnnxGetOfflineStreamResult(st)
    let txt = r?.pointee.text.map { String(cString: $0) } ?? ""
    if let r { SherpaOnnxDestroyOfflineRecognizerResult(r) }
    SherpaOnnxDestroyOfflineStream(st)
    outMap[uid] = txt.trimmingCharacters(in: .whitespacesAndNewlines)
}

let jsonData = try! JSONSerialization.data(withJSONObject: outMap, options: [.prettyPrinted, .sortedKeys])
try! jsonData.write(to: URL(fileURLWithPath: outJsonPath))
print("SCORED \(outMap.count) items -> \(outJsonPath)")
