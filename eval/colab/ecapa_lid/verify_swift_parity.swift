// eval/colab/ecapa_lid/verify_swift_parity.swift — macOS CoreML parity & latency check for BEL-412
//
// Loads a compiled `<bundleDir>/SpeechBrainECAPAVoxLingua107.mlmodelc` + `<bundleDir>/labels.json`
// using the EXACT same MLDictionaryFeatureProvider("mel_features") contract as `app/native/lid-ecapa.swift`,
// tests both `.cpuOnly` (iOS background PiP mode per BEL-370) and `.all` (macOS ANE/GPU),
// measures real latency on 0.5s / 1.0s / 2.0s / 4.0s windows, and checks Python reference parity.
//
// Usage:
//   swift eval/colab/ecapa_lid/verify_swift_parity.swift <bundleDir> [refJson]

import Foundation
import CoreML

let args = CommandLine.arguments
guard args.count >= 2 else {
    fputs("Usage: swift verify_swift_parity.swift <bundleDir> [refJson]\n", stderr)
    exit(2)
}

let bundleDir = URL(fileURLWithPath: args[1], isDirectory: true)
let modelURL = bundleDir.appendingPathComponent("SpeechBrainECAPAVoxLingua107.mlmodelc", isDirectory: true)
let labelsURL = bundleDir.appendingPathComponent("labels.json")

guard FileManager.default.fileExists(atPath: modelURL.path) else {
    fputs("ERROR: missing \(modelURL.path)\n", stderr)
    exit(1)
}
guard let labelsData = try? Data(contentsOf: labelsURL),
      let labelsArr = try? JSONSerialization.jsonObject(with: labelsData) as? [[String: Any]] else {
    fputs("ERROR: missing or invalid labels.json\n", stderr)
    exit(1)
}

var codes = [String](repeating: "", count: labelsArr.count)
for item in labelsArr {
    if let i = item["id"] as? Int, let c = item["code"] as? String, i < codes.count {
        codes[i] = c
    }
}

func runBench(computeUnits: MLComputeUnits, label: String) -> [String: Any] {
    let cfg = MLModelConfiguration()
    cfg.computeUnits = computeUnits
    guard let model = try? MLModel(contentsOf: modelURL, configuration: cfg) else {
        fputs("ERROR: failed to load MLModel (\(label))\n", stderr)
        exit(1)
    }

    var windowResults: [String: Any] = [:]
    let windows = [("0.5s", 51), ("1.0s", 101), ("2.0s", 201), ("4.0s", 401)]
    for (wName, frames) in windows {
        let count = frames * 60
        guard let arr = try? MLMultiArray(shape: [1, NSNumber(value: frames), 60], dataType: .float32) else {
            fputs("ERROR: MLMultiArray alloc failed\n", stderr)
            exit(1)
        }
        let ptr = arr.dataPointer.bindMemory(to: Float.self, capacity: count)
        for i in 0..<count {
            ptr[i] = sin(Float(i) * 0.017) * 12.0 - 20.0
        }
        let prov = try! MLDictionaryFeatureProvider(dictionary: ["mel_features": MLFeatureValue(multiArray: arr)])
        // Warmup (plan compile)
        let tWarm0 = Date()
        let warmOut = try! model.prediction(from: prov)
        let warmMs = Date().timeIntervalSince(tWarm0) * 1000.0
        guard let outKey = warmOut.featureNames.first,
              let mv = warmOut.featureValue(for: outKey)?.multiArrayValue else {
            fputs("ERROR: missing output multiArray\n", stderr)
            exit(1)
        }
        if mv.count != codes.count {
            fputs("ERROR: output dim \(mv.count) != labels.json count \(codes.count)\n", stderr)
            exit(1)
        }
        var times: [Double] = []
        for _ in 0..<10 {
            let t0 = Date()
            _ = try! model.prediction(from: prov)
            times.append(Date().timeIntervalSince(t0) * 1000.0)
        }
        times.sort()
        let p50 = times[times.count / 2]
        var vals: [Double] = []
        for i in 0..<mv.count { vals.append(mv[i].doubleValue) }
        windowResults[wName] = [
            "frames": frames,
            "warmupMs": round(warmMs * 100) / 100,
            "steadyP50Ms": round(p50 * 100) / 100,
            "outputKey": outKey,
            "logProbs": vals.map { round($0 * 10000) / 10000 }
        ]
    }
    return ["mode": label, "windows": windowResults]
}

let cpuRes = runBench(computeUnits: .cpuOnly, label: "cpuOnly")
let allRes = runBench(computeUnits: .all, label: "all")

// Optional parity check against Python reference JSON if supplied
var parityMaxDiff: Double? = nil
if args.count >= 3 {
    let refURL = URL(fileURLWithPath: args[2])
    if let data = try? Data(contentsOf: refURL),
       let refObj = try? JSONSerialization.jsonObject(with: data) as? [String: [Double]],
       let cpuWin = cpuRes["windows"] as? [String: [String: Any]] {
        var worst = 0.0
        for (wName, refVec) in refObj {
            if let entry = cpuWin[wName], let gotVec = entry["logProbs"] as? [Double], gotVec.count == refVec.count {
                for i in 0..<refVec.count {
                    worst = max(worst, abs(gotVec[i] - refVec[i]))
                }
            }
        }
        parityMaxDiff = round(worst * 100000) / 100000
    }
}

let report: [String: Any] = [
    "bundleDir": bundleDir.path,
    "labelsCount": codes.count,
    "labels": codes,
    "cpuOnly": cpuRes["windows"]!,
    "all": allRes["windows"]!,
    "swiftVsPythonMaxAbsDiff": parityMaxDiff ?? -1.0
]
let jsonData = try! JSONSerialization.data(withJSONObject: report, options: [.prettyPrinted, .sortedKeys])
print(String(data: jsonData, encoding: .utf8)!)
