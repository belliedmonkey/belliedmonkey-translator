// eval/colab/bel465/verify_macos_doclayout.swift
// Native Apple Silicon ONNX Runtime 1.28.2 C-API verifier & latency/RSS benchmark for BEL-465.
//
// Compiles directly against the app's vendored macOS onnxruntime.xcframework:
//   swiftc -O -parse-as-library \
//     -module-cache-path /tmp/swift-modcache \
//     -F app/native/vendor/onnxruntime-libs/macos/onnxruntime.xcframework/macos-arm64_x86_64 \
//     -framework onnxruntime -framework ImageIO -framework CoreGraphics -framework CoreML -framework Foundation \
//     -lc++ \
//     eval/colab/bel465/verify_macos_doclayout.swift \
//     -o .local/w3t5-work/verify_macos_doclayout
//
// Usage:
//   /usr/bin/time -l ./verify_macos_doclayout \
//     --model <path.onnx> --image <page.png> \
//     [--threads 4] [--ep cpu|coreml] [--warmup 3] [--runs 20]

import Foundation
import CoreGraphics
import ImageIO
import onnxruntime

struct TensorDesc: Codable {
    let name: String
    let elemType: Int32
    let dims: [Int64]
}

struct BenchReport: Codable {
    let modelPath: String
    let modelBytes: Int64
    let modelMB: Double
    let imagePath: String
    let imageWidth: Int
    let imageHeight: Int
    let ortVersion: String
    let ep: String
    let coremlAttached: Bool
    let coremlNote: String
    let intraThreads: Int32
    let mode: String
    let inputSize: Int
    let inputs: [TensorDesc]
    let outputs: [TensorDesc]
    let coldLoadMs: Double
    let warmupMs: Double
    let runs: Int
    let p50Ms: Double
    let p90Ms: Double
    let meanMs: Double
    let minMs: Double
    let maxMs: Double
    let preprocessMs: Double
    let sampleDetCount: Int
    let topScores: [Double]
}

func round2(_ v: Double) -> Double { (v * 100.0).rounded() / 100.0 }
func round4(_ v: Double) -> Double { (v * 10000.0).rounded() / 10000.0 }

func loadAndPreprocessImage(path: String, size: Int, imagenetNorm: Bool) -> (chw: [Float], origW: Int, origH: Int, prepMs: Double)? {
    let t0 = CFAbsoluteTimeGetCurrent()
    let url = URL(fileURLWithPath: path)
    guard let src = CGImageSourceCreateWithURL(url as CFURL, nil),
          let cg = CGImageSourceCreateImageAtIndex(src, 0, nil) else {
        return nil
    }
    let origW = cg.width
    let origH = cg.height
    let bytesPerRow = size * 4
    var rgba = [UInt8](repeating: 0, count: size * bytesPerRow)
    let cs = CGColorSpaceCreateDeviceRGB()
    let info = CGBitmapInfo.byteOrder32Big.rawValue | CGImageAlphaInfo.noneSkipLast.rawValue
    guard let ctx = CGContext(
        data: &rgba,
        width: size,
        height: size,
        bitsPerComponent: 8,
        bytesPerRow: bytesPerRow,
        space: cs,
        bitmapInfo: info
    ) else {
        return nil
    }
    ctx.interpolationQuality = .medium
    ctx.draw(cg, in: CGRect(x: 0, y: 0, width: size, height: size))

    let hw = size * size
    var chw = [Float](repeating: 0, count: 3 * hw)
    let inv255: Float = 1.0 / 255.0
    if imagenetNorm {
        let m0: Float = 0.485, m1: Float = 0.456, m2: Float = 0.406
        let s0: Float = 1.0 / 0.229, s1: Float = 1.0 / 0.224, s2: Float = 1.0 / 0.225
        for i in 0..<hw {
            let o = i * 4
            chw[i]          = (Float(rgba[o])     * inv255 - m0) * s0
            chw[hw + i]     = (Float(rgba[o + 1]) * inv255 - m1) * s1
            chw[2 * hw + i] = (Float(rgba[o + 2]) * inv255 - m2) * s2
        }
    } else {
        for i in 0..<hw {
            let o = i * 4
            chw[i]          = Float(rgba[o])     * inv255
            chw[hw + i]     = Float(rgba[o + 1]) * inv255
            chw[2 * hw + i] = Float(rgba[o + 2]) * inv255
        }
    }
    let prepMs = (CFAbsoluteTimeGetCurrent() - t0) * 1000.0
    return (chw, origW, origH, prepMs)
}

final class DocLayoutOrtRunner {
    let api: UnsafePointer<OrtApi>
    let env: OpaquePointer
    let memInfo: OpaquePointer
    let session: OpaquePointer
    let ortVersion: String
    let coldLoadMs: Double
    let coremlAttached: Bool
    let coremlNote: String
    let inputs: [TensorDesc]
    let outputs: [TensorDesc]

    init?(modelPath: String, intraThreads: Int32, useCoreML: Bool) {
        let t0 = CFAbsoluteTimeGetCurrent()
        guard let base = OrtGetApiBase(),
              let getApi = base.pointee.GetApi,
              let apiPtr = getApi(UInt32(ORT_API_VERSION)) else {
            fputs("ERROR: OrtGetApiBase/GetApi failed\n", stderr)
            return nil
        }
        let ver = base.pointee.GetVersionString?().map { String(cString: $0) } ?? "unknown"
        let a = apiPtr.pointee

        func check(_ st: OpaquePointer?, _ ctx: String) -> Bool {
            if let st {
                let msg = a.GetErrorMessage?(st).map { String(cString: $0) } ?? "unknown"
                fputs("ORT ERROR [\(ctx)]: \(msg)\n", stderr)
                a.ReleaseStatus?(st)
                return false
            }
            return true
        }

        var envPtr: OpaquePointer? = nil
        guard check(a.CreateEnv?(ORT_LOGGING_LEVEL_ERROR, "bel465_doclayout", &envPtr), "CreateEnv"),
              let e = envPtr else { return nil }
        var memPtr: OpaquePointer? = nil
        guard check(a.CreateCpuMemoryInfo?(OrtArenaAllocator, OrtMemTypeDefault, &memPtr), "CreateCpuMemoryInfo"),
              let m = memPtr else {
            a.ReleaseEnv?(e)
            return nil
        }
        var optsPtr: OpaquePointer? = nil
        guard check(a.CreateSessionOptions?(&optsPtr), "CreateSessionOptions"), let opts = optsPtr else {
            a.ReleaseMemoryInfo?(m); a.ReleaseEnv?(e)
            return nil
        }
        defer { a.ReleaseSessionOptions?(opts) }

        _ = check(a.SetIntraOpNumThreads?(opts, intraThreads), "SetIntraOpNumThreads")
        _ = check(a.SetInterOpNumThreads?(opts, 1), "SetInterOpNumThreads")
        _ = check(a.SetSessionGraphOptimizationLevel?(opts, ORT_ENABLE_ALL), "SetGraphOpt")

        var cmAttached = false
        var cmNote = "disabled"
        if useCoreML {
            // Try appending CoreML EP via standard SessionOptionsAppendExecutionProvider("CoreML", ...)
            let keys = ["ModelFormat", "MLComputeUnits", "RequireStaticInputShapes"]
            let vals = ["MLProgram", "ALL", "0"]
            let cKeys = keys.map { strdup($0) }
            let cVals = vals.map { strdup($0) }
            defer {
                for p in cKeys { free(p) }
                for p in cVals { free(p) }
            }
            let st: OpaquePointer? = "CoreML".withCString { cName in
                cKeys.withUnsafeBufferPointer { kp in
                    cVals.withUnsafeBufferPointer { vp in
                        let kConst = UnsafePointer<UnsafePointer<CChar>?>(OpaquePointer(kp.baseAddress!))
                        let vConst = UnsafePointer<UnsafePointer<CChar>?>(OpaquePointer(vp.baseAddress!))
                        return a.SessionOptionsAppendExecutionProvider?(opts, cName, kConst, vConst, keys.count)
                    }
                }
            }
            if let st {
                cmNote = a.GetErrorMessage?(st).map { String(cString: $0) } ?? "CoreML EP unavailable"
                a.ReleaseStatus?(st)
            } else {
                cmAttached = true
                cmNote = "MLProgram/ALL"
            }
        }

        var sessPtr: OpaquePointer? = nil
        let created = modelPath.withCString { cPath in
            check(a.CreateSession?(e, cPath, opts, &sessPtr), "CreateSession")
        }
        guard created, let s = sessPtr else {
            a.ReleaseMemoryInfo?(m); a.ReleaseEnv?(e)
            return nil
        }
        let loadMs = (CFAbsoluteTimeGetCurrent() - t0) * 1000.0

        var allocPtr: UnsafeMutablePointer<OrtAllocator>? = nil
        guard check(a.GetAllocatorWithDefaultOptions?(&allocPtr), "GetAllocator"), let alloc = allocPtr else {
            a.ReleaseSession?(s); a.ReleaseMemoryInfo?(m); a.ReleaseEnv?(e)
            return nil
        }

        func inspectAll(isInput: Bool) -> [TensorDesc] {
            var count: Int = 0
            if isInput {
                _ = check(a.SessionGetInputCount?(s, &count), "GetInputCount")
            } else {
                _ = check(a.SessionGetOutputCount?(s, &count), "GetOutputCount")
            }
            var out: [TensorDesc] = []
            for idx in 0..<count {
                var nameC: UnsafeMutablePointer<CChar>? = nil
                let nst = isInput
                    ? a.SessionGetInputName?(s, idx, alloc, &nameC)
                    : a.SessionGetOutputName?(s, idx, alloc, &nameC)
                guard check(nst, "GetName"), let nc = nameC else { continue }
                let name = String(cString: nc)
                _ = check(a.AllocatorFree?(alloc, nc), "AllocatorFree")

                var tiPtr: OpaquePointer? = nil
                let tst = isInput
                    ? a.SessionGetInputTypeInfo?(s, idx, &tiPtr)
                    : a.SessionGetOutputTypeInfo?(s, idx, &tiPtr)
                guard check(tst, "GetTypeInfo"), let ti = tiPtr else { continue }
                defer { a.ReleaseTypeInfo?(ti) }

                var tensorInfo: OpaquePointer? = nil
                guard check(a.CastTypeInfoToTensorInfo?(ti, &tensorInfo), "CastTensorInfo"),
                      let tinfo = tensorInfo else { continue }
                var elemType = ONNX_TENSOR_ELEMENT_DATA_TYPE_UNDEFINED
                _ = check(a.GetTensorElementType?(tinfo, &elemType), "GetElemType")
                var dimCount: Int = 0
                _ = check(a.GetDimensionsCount?(tinfo, &dimCount), "GetDimCount")
                var dims = [Int64](repeating: 0, count: dimCount)
                dims.withUnsafeMutableBufferPointer { dp in
                    _ = check(a.GetDimensions?(tinfo, dp.baseAddress, dimCount), "GetDims")
                }
                out.append(TensorDesc(name: name, elemType: Int32(elemType.rawValue), dims: dims))
            }
            return out
        }

        self.api = apiPtr
        self.env = e
        self.memInfo = m
        self.session = s
        self.ortVersion = ver
        self.coldLoadMs = loadMs
        self.coremlAttached = cmAttached
        self.coremlNote = cmNote
        self.inputs = inspectAll(isInput: true)
        self.outputs = inspectAll(isInput: false)
    }

    deinit {
        api.pointee.ReleaseSession?(session)
        api.pointee.ReleaseMemoryInfo?(memInfo)
        api.pointee.ReleaseEnv?(env)
    }

    func runOnce(chw: [Float], inputSize: Int, origW: Int, origH: Int, isPP: Bool) -> (detCount: Int, topScores: [Double])? {
        let a = api.pointee
        func ok(_ st: OpaquePointer?) -> Bool {
            if let st {
                let msg = a.GetErrorMessage?(st).map { String(cString: $0) } ?? "err"
                fputs("ORT RUN ERROR: \(msg)\n", stderr)
                a.ReleaseStatus?(st)
                return false
            }
            return true
        }

        var imgBuf = chw
        let imgDims: [Int64] = [1, 3, Int64(inputSize), Int64(inputSize)]
        var sfBuf: [Float] = [Float(inputSize) / Float(origH), Float(inputSize) / Float(origW)]
        let sfDims: [Int64] = [1, 2]

        return imgBuf.withUnsafeMutableBytes { imgRaw in
            sfBuf.withUnsafeMutableBytes { sfRaw -> (Int, [Double])? in
                var imgVal: OpaquePointer? = nil
                let okImg = imgDims.withUnsafeBufferPointer { dp in
                    ok(a.CreateTensorWithDataAsOrtValue?(
                        memInfo, imgRaw.baseAddress, imgRaw.count,
                        dp.baseAddress, 4, ONNX_TENSOR_ELEMENT_DATA_TYPE_FLOAT, &imgVal
                    ))
                }
                guard okImg, let iv = imgVal else { return nil }
                defer { a.ReleaseValue?(iv) }

                var sfVal: OpaquePointer? = nil
                if isPP {
                    let okSf = sfDims.withUnsafeBufferPointer { dp in
                        ok(a.CreateTensorWithDataAsOrtValue?(
                            memInfo, sfRaw.baseAddress, sfRaw.count,
                            dp.baseAddress, 2, ONNX_TENSOR_ELEMENT_DATA_TYPE_FLOAT, &sfVal
                        ))
                    }
                    guard okSf, sfVal != nil else { return nil }
                }
                defer { if let sv = sfVal { a.ReleaseValue?(sv) } }

                let inNameStrs = inputs.map { $0.name }
                let outNameStrs = outputs.map { $0.name }
                let cInNames = inNameStrs.map { strdup($0) }
                let cOutNames = outNameStrs.map { strdup($0) }
                defer {
                    for p in cInNames { free(p) }
                    for p in cOutNames { free(p) }
                }

                var inVals: [OpaquePointer?] = []
                for nm in inNameStrs {
                    if nm.lowercased().contains("scale") {
                        inVals.append(sfVal)
                    } else {
                        inVals.append(iv)
                    }
                }
                var outVals = [OpaquePointer?](repeating: nil, count: outNameStrs.count)

                let inCount = inVals.count
                let outCount = outVals.count
                let ran: Bool = cInNames.withUnsafeBufferPointer { inNP in
                    cOutNames.withUnsafeBufferPointer { outNP in
                        inVals.withUnsafeBufferPointer { inVP in
                            outVals.withUnsafeMutableBufferPointer { outVP in
                                let cInP = UnsafePointer<UnsafePointer<CChar>?>(OpaquePointer(inNP.baseAddress!))
                                let cOutP = UnsafePointer<UnsafePointer<CChar>?>(OpaquePointer(outNP.baseAddress!))
                                return ok(a.Run?(
                                    session, nil,
                                    cInP, inVP.baseAddress, inCount,
                                    cOutP, outCount, outVP.baseAddress
                                ))
                            }
                        }
                    }
                }
                defer {
                    for v in outVals {
                        if let v { a.ReleaseValue?(v) }
                    }
                }
                guard ran, let o0 = outVals[0] else { return nil }

                var siPtr: OpaquePointer? = nil
                guard ok(a.GetTensorTypeAndShape?(o0, &siPtr)), let si = siPtr else { return nil }
                defer { a.ReleaseTensorTypeAndShapeInfo?(si) }
                var dc = 0
                _ = ok(a.GetDimensionsCount?(si, &dc))
                var dims = [Int64](repeating: 0, count: dc)
                dims.withUnsafeMutableBufferPointer { dp in _ = ok(a.GetDimensions?(si, dp.baseAddress, dc)) }
                let total = dims.reduce(1) { $0 * Int($1) }
                var dataPtr: UnsafeMutableRawPointer? = nil
                guard ok(a.GetTensorMutableData?(o0, &dataPtr)), let ptr = dataPtr else { return nil }
                let floats = UnsafeBufferPointer(start: ptr.assumingMemoryBound(to: Float.self), count: total)

                if isPP {
                    // PP-DocLayout output0: [M, 6] -> [cls_id, score, x1, y1, x2, y2]
                    let rows = total / 6
                    var valid = rows
                    if outVals.count >= 2, let o1 = outVals[1] {
                        var p1: UnsafeMutableRawPointer? = nil
                        if ok(a.GetTensorMutableData?(o1, &p1)), let cp = p1 {
                            valid = min(rows, Int(cp.assumingMemoryBound(to: Int32.self).pointee))
                        }
                    }
                    var scores: [Double] = []
                    for r in 0..<valid {
                        let sc = Double(floats[r * 6 + 1])
                        if sc >= 0.30 { scores.append(sc) }
                    }
                    scores.sort(by: >)
                    return (scores.count, Array(scores.prefix(5)).map(round4))
                } else {
                    // Egret-Medium output0: logits [1, Q, C]
                    let q = dims.count >= 2 ? Int(dims[1]) : 300
                    let c = dims.count >= 3 ? Int(dims[2]) : 17
                    var scores: [Double] = []
                    for i in 0..<q {
                        var best: Float = -1e9
                        let base = i * c
                        for j in 0..<c {
                            let v = floats[base + j]
                            if v > best { best = v }
                        }
                        let prob = 1.0 / (1.0 + exp(-Double(best)))
                        if prob >= 0.35 { scores.append(prob) }
                    }
                    scores.sort(by: >)
                    return (scores.count, Array(scores.prefix(5)).map(round4))
                }
            }
        }
    }
}

@main
struct VerifyMacosDocLayout {
    static func main() {
        let args = CommandLine.arguments
        var modelPath = ""
        var imagePath = ""
        var threads: Int32 = 4
        var ep = "cpu"
        var warmup = 3
        var runs = 20

        var i = 1
        while i < args.count {
            switch args[i] {
            case "--model":
                if i + 1 < args.count { modelPath = args[i + 1]; i += 2 } else { i += 1 }
            case "--image":
                if i + 1 < args.count { imagePath = args[i + 1]; i += 2 } else { i += 1 }
            case "--threads":
                if i + 1 < args.count { threads = Int32(args[i + 1]) ?? 4; i += 2 } else { i += 1 }
            case "--ep":
                if i + 1 < args.count { ep = args[i + 1].lowercased(); i += 2 } else { i += 1 }
            case "--warmup":
                if i + 1 < args.count { warmup = Int(args[i + 1]) ?? 3; i += 2 } else { i += 1 }
            case "--runs":
                if i + 1 < args.count { runs = Int(args[i + 1]) ?? 20; i += 2 } else { i += 1 }
            default:
                i += 1
            }
        }

        guard !modelPath.isEmpty, !imagePath.isEmpty else {
            fputs("Usage: verify_macos_doclayout --model <onnx> --image <png> [--threads 4] [--ep cpu|coreml] [--warmup 3] [--runs 20]\n", stderr)
            exit(2)
        }

        let attrs = try? FileManager.default.attributesOfItem(atPath: modelPath)
        let modelBytes = (attrs?[.size] as? NSNumber)?.int64Value ?? 0

        guard let runner = DocLayoutOrtRunner(modelPath: modelPath, intraThreads: threads, useCoreML: ep == "coreml") else {
            exit(1)
        }

        let isPP = runner.inputs.count >= 2 && runner.inputs.contains(where: { $0.name.lowercased().contains("scale") })
        let imgIn = runner.inputs.first(where: { !$0.name.lowercased().contains("scale") }) ?? runner.inputs[0]
        let inputSize = (imgIn.dims.count >= 4 && imgIn.dims[2] > 0) ? Int(imgIn.dims[2]) : 640

        guard let prep = loadAndPreprocessImage(path: imagePath, size: inputSize, imagenetNorm: isPP) else {
            fputs("ERROR: failed to load image \(imagePath)\n", stderr)
            exit(1)
        }

        var lastDet = (0, [Double]())
        let tw0 = CFAbsoluteTimeGetCurrent()
        for _ in 0..<max(1, warmup) {
            guard let res = runner.runOnce(chw: prep.chw, inputSize: inputSize, origW: prep.origW, origH: prep.origH, isPP: isPP) else {
                exit(1)
            }
            lastDet = res
        }
        let warmupMs = (CFAbsoluteTimeGetCurrent() - tw0) * 1000.0

        var times: [Double] = []
        times.reserveCapacity(runs)
        for _ in 0..<max(1, runs) {
            let t0 = CFAbsoluteTimeGetCurrent()
            guard let res = runner.runOnce(chw: prep.chw, inputSize: inputSize, origW: prep.origW, origH: prep.origH, isPP: isPP) else {
                exit(1)
            }
            let ms = (CFAbsoluteTimeGetCurrent() - t0) * 1000.0
            times.append(ms)
            lastDet = res
        }
        times.sort()
        let p50 = times[min(times.count - 1, times.count / 2)]
        let p90 = times[min(times.count - 1, Int(Double(times.count - 1) * 0.90))]
        let mean = times.reduce(0.0, +) / Double(times.count)

        let report = BenchReport(
            modelPath: modelPath,
            modelBytes: modelBytes,
            modelMB: round2(Double(modelBytes) / (1024.0 * 1024.0)),
            imagePath: imagePath,
            imageWidth: prep.origW,
            imageHeight: prep.origH,
            ortVersion: runner.ortVersion,
            ep: ep,
            coremlAttached: runner.coremlAttached,
            coremlNote: runner.coremlNote,
            intraThreads: threads,
            mode: isPP ? "pp-doclayout" : "dfine-egret",
            inputSize: inputSize,
            inputs: runner.inputs,
            outputs: runner.outputs,
            coldLoadMs: round2(runner.coldLoadMs),
            warmupMs: round2(warmupMs),
            runs: runs,
            p50Ms: round2(p50),
            p90Ms: round2(p90),
            meanMs: round2(mean),
            minMs: round2(times.first ?? 0.0),
            maxMs: round2(times.last ?? 0.0),
            preprocessMs: round2(prep.prepMs),
            sampleDetCount: lastDet.0,
            topScores: lastDet.1
        )
        let enc = JSONEncoder()
        enc.outputFormatting = [.prettyPrinted, .sortedKeys]
        if let data = try? enc.encode(report), let s = String(data: data, encoding: .utf8) {
            print(s)
        }
    }
}
