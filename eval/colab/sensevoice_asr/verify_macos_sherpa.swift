// verify_macos_sherpa.swift — Native macOS SherpaOnnxC verification harness for BEL-413 SenseVoice-Small v2.
// Compiles directly against the app's vendored `app/native/vendor/sherpa-onnx/macos/sherpa-onnx.xcframework`
// so ONNX opset / QUInt8 quantization / metadata / Apple Silicon CPU RTF are verified on the real runtime.
//
// Build & run:
//   xcrun swiftc -O \
//     -F app/native/vendor/sherpa-onnx/macos/sherpa-onnx.xcframework/macos-arm64_x86_64 \
//     -F app/native/vendor/onnxruntime-libs/macos/onnxruntime.xcframework/macos-arm64_x86_64 \
//     -framework SherpaOnnxC -framework onnxruntime -lc++ \
//     -Xlinker -rpath -Xlinker app/native/vendor/sherpa-onnx/macos/sherpa-onnx.xcframework/macos-arm64_x86_64 \
//     -Xlinker -rpath -Xlinker app/native/vendor/onnxruntime-libs/macos/onnxruntime.xcframework/macos-arm64_x86_64 \
//     -module-cache-path /tmp/swift_modcache \
//     eval/colab/sensevoice_asr/verify_macos_sherpa.swift -o /tmp/verify_macos_sherpa
//   /tmp/verify_macos_sherpa <model_dir> <wav_dir> [zh|auto]

import Foundation
import SherpaOnnxC

func loadWav16k(_ path: String) -> [Float]? {
    guard let data = try? Data(contentsOf: URL(fileURLWithPath: path)), data.count > 44 else { return nil }
    // Locate "data" chunk in RIFF WAV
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
guard args.count >= 3 else {
    fputs("Usage: verify_macos_sherpa <model_dir> <wav_dir> [zh|auto]\n", stderr)
    exit(2)
}
let modelDir = args[1]
let wavDir = args[2]
let langHint = args.count >= 4 ? args[3] : "zh"

let modelPath = (modelDir as NSString).appendingPathComponent("model.int8.onnx")
let tokensPath = (modelDir as NSString).appendingPathComponent("tokens.txt")

let tLoad0 = CFAbsoluteTimeGetCurrent()
var cfg = SherpaOnnxOfflineRecognizerConfig()
cfg.feat_config.sample_rate = 16000
cfg.feat_config.feature_dim = 80
cfg.model_config.num_threads = 2
cfg.model_config.debug = 0
cfg.model_config.sense_voice.use_itn = 1

let ptr: OpaquePointer? = modelPath.withCString { cModel in
    tokensPath.withCString { cTokens in
        langHint.withCString { cLang in
            "cpu".withCString { cProv in
                "sense_voice".withCString { cType in
                    "greedy_search".withCString { cDec in
                        cfg.model_config.sense_voice.model = cModel
                        cfg.model_config.sense_voice.language = cLang
                        cfg.model_config.tokens = cTokens
                        cfg.model_config.provider = cProv
                        cfg.model_config.model_type = cType
                        cfg.decoding_method = cDec
                        return SherpaOnnxCreateOfflineRecognizer(&cfg)
                    }
                }
            }
        }
    }
}

guard let reco = ptr else {
    fputs("ERROR: SherpaOnnxCreateOfflineRecognizer returned nil for \(modelPath)\n", stderr)
    exit(1)
}
defer { SherpaOnnxDestroyOfflineRecognizer(reco) }
let loadMs = (CFAbsoluteTimeGetCurrent() - tLoad0) * 1000.0
print(String(format: "LOADED model=%@ lang=%@ loadMs=%.1f", modelPath, langHint, loadMs))

var totalAudioSec = 0.0
var totalDecodeSec = 0.0

for i in 1...12 {
    let wp = (wavDir as NSString).appendingPathComponent("s\(i).wav")
    guard let samples = loadWav16k(wp) else { continue }
    let audioSec = Double(samples.count) / 16000.0
    let t0 = CFAbsoluteTimeGetCurrent()
    guard let stream = SherpaOnnxCreateOfflineStream(reco) else { continue }
    samples.withUnsafeBufferPointer { buf in
        SherpaOnnxAcceptWaveformOffline(stream, 16000, buf.baseAddress, Int32(samples.count))
    }
    SherpaOnnxDecodeOfflineStream(reco, stream)
    let res = SherpaOnnxGetOfflineStreamResult(stream)
    let dt = CFAbsoluteTimeGetCurrent() - t0
    let text = res?.pointee.text.map { String(cString: $0) } ?? ""
    let lang = res?.pointee.lang.map { String(cString: $0) } ?? ""
    if let r = res { SherpaOnnxDestroyOfflineRecognizerResult(r) }
    SherpaOnnxDestroyOfflineStream(stream)

    totalAudioSec += audioSec
    totalDecodeSec += dt
    print(String(format: "T%02d dur=%.2fs ms=%5.1f rtf=%.3f lang=%@ text=%@", i, audioSec, dt * 1000.0, dt / max(audioSec, 0.001), lang, text))
}
print(String(format: "TOTAL audio=%.2fs decode=%.2fs avgRTF=%.4f", totalAudioSec, totalDecodeSec, totalDecodeSec / max(totalAudioSec, 0.001)))
