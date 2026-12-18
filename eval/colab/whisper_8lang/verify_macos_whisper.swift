// verify_macos_whisper.swift — Native macOS SherpaOnnxC verification harness for BEL-413 Wave 1.2B Whisper.
// Verifies encoder.int8.onnx + decoder.int8.onnx + tokens.txt AND per-stream dynamic language switching
// (`SherpaOnnxOfflineStreamSetOption(stream, "language", lang)`) directly on the app's vendored SherpaOnnxC.

import Foundation
import SherpaOnnxC

func loadWav16k(_ path: String) -> [Float]? {
    guard let data = try? Data(contentsOf: URL(fileURLWithPath: path)), data.count > 44 else { return nil }
    var off = 12
    while off + 8 <= data.count {
        let id = String(data: data.subdata(in: off..<(off + 4)), encoding: .ascii) ?? ""
        let sz = Int(data[off + 4]) | (Int(data[off + 5]) << 8) | (Int(data[off + 6]) << 16) | (Int(data[off + 7]) << 24)
        off += 8
        if id == "data" {
            let end = min(data.count, off + sz)
            let count = (end - off) / 2
            var out = [Float](repeating: 0, count: count)
            data.withUnsafeBytes { raw in
                let p = raw.baseAddress!.advanced(by: off).assumingMemoryBound(to: Int16.self)
                for i in 0..<count {
                    out[i] = Float(p[i]) / 32768.0
                }
            }
            return out
        }
        off += sz + (sz & 1)
    }
    return nil
}

let args = CommandLine.arguments
guard args.count >= 4 else {
    fputs("Usage: verify_macos_whisper <model_dir> <prefix> <tsv_path_or_conv12_dir> [num_threads]\n", stderr)
    exit(2)
}
let modelDir = args[1]
let prefix = args[2]
let inputSpec = args[3]
let numThreads = args.count >= 5 ? (Int32(args[4]) ?? 2) : 2

let encPath = (modelDir as NSString).appendingPathComponent("\(prefix)-encoder.int8.onnx")
let decPath = (modelDir as NSString).appendingPathComponent("\(prefix)-decoder.int8.onnx")
let tokPath = (modelDir as NSString).appendingPathComponent("\(prefix)-tokens.txt")

let tLoad0 = CFAbsoluteTimeGetCurrent()
var cfg = SherpaOnnxOfflineRecognizerConfig()
cfg.feat_config.sample_rate = 16000
cfg.feat_config.feature_dim = 80
cfg.model_config.num_threads = numThreads
cfg.model_config.debug = 0
cfg.model_config.whisper.tail_paddings = -1

let ptr: OpaquePointer? = encPath.withCString { cEnc in
    decPath.withCString { cDec in
        tokPath.withCString { cTok in
            "".withCString { cEmptyLang in
                "transcribe".withCString { cTask in
                    "cpu".withCString { cProv in
                        "whisper".withCString { cType in
                            "greedy_search".withCString { cMethod in
                                cfg.model_config.whisper.encoder = cEnc
                                cfg.model_config.whisper.decoder = cDec
                                cfg.model_config.whisper.language = cEmptyLang
                                cfg.model_config.whisper.task = cTask
                                cfg.model_config.tokens = cTok
                                cfg.model_config.provider = cProv
                                cfg.model_config.model_type = cType
                                cfg.decoding_method = cMethod
                                return SherpaOnnxCreateOfflineRecognizer(&cfg)
                            }
                        }
                    }
                }
            }
        }
    }
}

guard let reco = ptr else {
    fputs("ERROR: SherpaOnnxCreateOfflineRecognizer failed for Whisper \(modelDir)/\(prefix)\n", stderr)
    exit(1)
}
defer { SherpaOnnxDestroyOfflineRecognizer(reco) }
let loadMs = (CFAbsoluteTimeGetCurrent() - tLoad0) * 1000.0
print(String(format: "LOADED whisper=%@/%@ threads=%d loadMs=%.1f", modelDir, prefix, numThreads, loadMs))

var items: [(String, String, String)] = []
var isDir: ObjCBool = false
if FileManager.default.fileExists(atPath: inputSpec, isDirectory: &isDir), isDir.boolValue {
    for i in 1...12 {
        let wp = (inputSpec as NSString).appendingPathComponent("s\(i).wav")
        items.append((String(format: "T%02d", i), i % 2 == 1 ? "zh" : "en", wp))
    }
} else if let txt = try? String(contentsOfFile: inputSpec, encoding: .utf8) {
    for line in txt.split(separator: "\n") {
        let parts = line.split(separator: "\t").map(String.init)
        if parts.count >= 3 {
            items.append((parts[0], parts[1], parts[2]))
        }
    }
}

var totalAudioSec = 0.0
var totalDecodeSec = 0.0
for (uid, langHint, wp) in items {
    guard let samples = loadWav16k(wp) else { continue }
    let audioSec = Double(samples.count) / 16000.0
    let t0 = CFAbsoluteTimeGetCurrent()
    guard let stream = SherpaOnnxCreateOfflineStream(reco) else { continue }
    if !langHint.isEmpty {
        "language".withCString { cKey in
            langHint.withCString { cVal in
                SherpaOnnxOfflineStreamSetOption(stream, cKey, cVal)
            }
        }
    }
    "max_tokens_per_second".withCString { cKey in
        "24".withCString { cVal in
            SherpaOnnxOfflineStreamSetOption(stream, cKey, cVal)
        }
    }
    samples.withUnsafeBufferPointer { buf in
        SherpaOnnxAcceptWaveformOffline(stream, 16000, buf.baseAddress, Int32(samples.count))
    }
    SherpaOnnxDecodeOfflineStream(reco, stream)
    let res = SherpaOnnxGetOfflineStreamResult(stream)
    let dt = CFAbsoluteTimeGetCurrent() - t0
    let text = res?.pointee.text.map { String(cString: $0) } ?? ""
    let detLang = res?.pointee.lang.map { String(cString: $0) } ?? ""
    if let r = res { SherpaOnnxDestroyOfflineRecognizerResult(r) }
    SherpaOnnxDestroyOfflineStream(stream)

    totalAudioSec += audioSec
    totalDecodeSec += dt
    print(String(format: "%@ hint=%@ det=%@ dur=%.2fs ms=%6.1f rtf=%.3f text=%@",
                 uid, langHint, detLang, audioSec, dt * 1000.0, dt / max(audioSec, 0.001), text))
}
print(String(format: "TOTAL n=%d audio=%.2fs decode=%.2fs avgRTF=%.4f",
             items.count, totalAudioSec, totalDecodeSec, totalDecodeSec / max(totalAudioSec, 0.001)))
