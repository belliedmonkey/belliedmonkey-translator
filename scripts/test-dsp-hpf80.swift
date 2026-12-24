// scripts/test-dsp-hpf80.swift — BEL-533 纯 DSP 4 阶 Butterworth 80 Hz 高通 + 双路 VAD 并集验证
// 零模型、零依赖、逐样本有状态（按块处理与整段处理逐样本一致）。
import Foundation

struct BiquadHPF {
    let b0, b1, b2, a1, a2: Double
    var x1: Double = 0, x2: Double = 0, y1: Double = 0, y2: Double = 0

    init(sampleRate: Double, cutoffHz: Double, q: Double) {
        let w0 = 2.0 * Double.pi * cutoffHz / sampleRate
        let cosw0 = cos(w0)
        let sinw0 = sin(w0)
        let alpha = sinw0 / (2.0 * q)
        let a0 = 1.0 + alpha
        self.b0 = ((1.0 + cosw0) / 2.0) / a0
        self.b1 = (-(1.0 + cosw0)) / a0
        self.b2 = ((1.0 + cosw0) / 2.0) / a0
        self.a1 = (-2.0 * cosw0) / a0
        self.a2 = (1.0 - alpha) / a0
    }

    mutating func process(_ x: Double) -> Double {
        let y = b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2
        x2 = x1; x1 = x; y2 = y1; y1 = y
        return y
    }
}

struct MTButterworthHPF80 {
    private var stage1: BiquadHPF
    private var stage2: BiquadHPF
    private var initializedDC = false
    private var dcOffset: Double = 0.0
    private let sampleRate: Double

    init(sampleRate: Double = 16000.0, cutoffHz: Double = 80.0) {
        self.sampleRate = sampleRate
        // 4th-order Butterworth pole Q factors: 1/(2*cos(pi/8)), 1/(2*cos(3*pi/8))
        self.stage1 = BiquadHPF(sampleRate: sampleRate, cutoffHz: cutoffHz, q: 0.541196100146197)
        self.stage2 = BiquadHPF(sampleRate: sampleRate, cutoffHz: cutoffHz, q: 1.3065629648763766)
    }

    mutating func process(_ samples: [Float]) -> [Float] {
        guard !samples.isEmpty else { return [] }
        if !initializedDC {
            let n = min(samples.count, Int(sampleRate * 0.02))
            var sum = 0.0
            for i in 0..<n { sum += Double(samples[i]) }
            dcOffset = sum / Double(max(1, n))
            initializedDC = true
        }
        var out = [Float](repeating: 0, count: samples.count)
        for i in 0..<samples.count {
            let x = Double(samples[i]) - dcOffset
            let y1 = stage1.process(x)
            out[i] = Float(stage2.process(y1))
        }
        return out
    }

    static func mergeVad(_ rawMask: [Bool], _ hpMask: [Bool]) -> [Bool] {
        let n = min(rawMask.count, hpMask.count)
        var res = [Bool](repeating: false, count: n)
        for i in 0..<n { res[i] = rawMask[i] || hpMask[i] }
        return res
    }
}

func assertTrue(_ cond: Bool, _ msg: String) {
    if !cond { fputs("FAIL: \(msg)\n", stderr); exit(1) }
}

let sr = 16000.0
let n = 16000

// 1. Frequency response verification against 4th-order Butterworth 80Hz spec
func gainDB(_ freq: Double) -> Double {
    var sig = [Float](repeating: 0, count: n)
    for i in 0..<n { sig[i] = Float(sin(2.0 * Double.pi * freq * Double(i) / sr)) }
    var f = MTButterworthHPF80(sampleRate: sr, cutoffHz: 80.0)
    let out = f.process(sig)
    var pIn = 0.0, pOut = 0.0
    for i in (n / 4)..<n {
        pIn += Double(sig[i] * sig[i])
        pOut += Double(out[i] * out[i])
    }
    return 10.0 * log10((pOut + 1e-18) / (pIn + 1e-18))
}

let db50 = gainDB(50), db60 = gainDB(60), db80 = gainDB(80), db100 = gainDB(100), db200 = gainDB(200)
print(String(format: "HPF80 Swift response: 50Hz=%.2fdB 60Hz=%.2fdB 80Hz=%.2fdB 100Hz=%.2fdB 200Hz=%.2fdB", db50, db60, db80, db100, db200))
assertTrue(abs(db50 - (-16.43)) < 0.2, "50Hz expected ~-16.43dB")
assertTrue(abs(db60 - (-10.41)) < 0.2, "60Hz expected ~-10.41dB")
assertTrue(abs(db80 - (-3.01)) < 0.1, "80Hz expected ~-3.01dB")
assertTrue(abs(db100 - (-0.67)) < 0.1, "100Hz expected ~-0.67dB")
assertTrue(abs(db200) < 0.05, "200Hz expected ~0.00dB")

// 2. Streaming chunked vs whole-buffer byte-exact continuity
var fullSig = [Float](repeating: 0, count: 4800)
for i in 0..<fullSig.count {
    fullSig[i] = 0.25 + 0.3 * Float(sin(2.0 * .pi * 50.0 * Double(i) / sr)) + 0.2 * Float(sin(2.0 * .pi * 440.0 * Double(i) / sr))
}
var whole = MTButterworthHPF80()
let wholeOut = whole.process(fullSig)

var streamed = MTButterworthHPF80()
var streamOut: [Float] = []
var off = 0
while off < fullSig.count {
    let end = min(fullSig.count, off + 320)
    streamOut.append(contentsOf: streamed.process(Array(fullSig[off..<end])))
    off = end
}
assertTrue(wholeOut.count == streamOut.count, "length mismatch")
for i in 0..<wholeOut.count {
    assertTrue(abs(wholeOut[i] - streamOut[i]) < 1e-6, "streaming continuity drift at \(i)")
}

// 3. vad.Merge preserves 100% of raw detections while adding HPF rescues
let merged = MTButterworthHPF80.mergeVad([true, false, false, true], [false, true, false, true])
assertTrue(merged == [true, true, false, true], "vad.Merge union failed")
print("ALL BEL-533 Swift DSP HPF80 assertions PASSED.")
