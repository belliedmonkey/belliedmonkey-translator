// scripts/test-stereo-phase-guard.swift — BEL-574 deterministic Swift DSP tests for MTStereoPhaseGuard.
// Compiles and executes directly against the production MTStereoPhaseGuard block extracted from
// app/native/audio-bridge.swift (zero duplication, pure Foundation).
import Foundation

var failures = 0
var passed = 0

func check(_ cond: Bool, _ msg: String) {
    if cond {
        passed += 1
    } else {
        failures += 1
        FileHandle.standardError.write(("FAIL: " + msg + "\n").data(using: .utf8)!)
    }
}

func energy(_ xs: [Float]) -> Double {
    var acc = 0.0
    for x in xs {
        let d = Double(x)
        acc += d * d
    }
    return acc
}

func runPlanar(_ leftIn: [Float], _ rightIn: [Float]) -> ([Float], MTStereoDownmixStats) {
    precondition(leftIn.count == rightIn.count)
    let n = leftIn.count
    var left = leftIn
    var right = rightIn
    var dst = [Float](repeating: 0, count: n)
    let stats: MTStereoDownmixStats = left.withUnsafeMutableBufferPointer { lb in
        right.withUnsafeMutableBufferPointer { rb in
            var ptrs: [UnsafeMutablePointer<Float>] = [lb.baseAddress!, rb.baseAddress!]
            return ptrs.withUnsafeMutableBufferPointer { chPtrs in
                dst.withUnsafeMutableBufferPointer { db in
                    MTStereoPhaseGuard.downmixToMono(
                        channelData: chPtrs.baseAddress!,
                        channels: 2,
                        frameCount: n,
                        interleaved: false,
                        destination: db.baseAddress!
                    )
                }
            }
        }
    }
    return (dst, stats)
}

func runInterleaved(_ leftIn: [Float], _ rightIn: [Float]) -> ([Float], MTStereoDownmixStats) {
    precondition(leftIn.count == rightIn.count)
    let n = leftIn.count
    var inter = [Float](repeating: 0, count: n * 2)
    for i in 0..<n {
        inter[i * 2] = leftIn[i]
        inter[i * 2 + 1] = rightIn[i]
    }
    var dst = [Float](repeating: 0, count: n)
    let stats: MTStereoDownmixStats = inter.withUnsafeMutableBufferPointer { ib in
        var ptrs: [UnsafeMutablePointer<Float>] = [ib.baseAddress!]
        return ptrs.withUnsafeMutableBufferPointer { chPtrs in
            dst.withUnsafeMutableBufferPointer { db in
                MTStereoPhaseGuard.downmixToMono(
                    channelData: chPtrs.baseAddress!,
                    channels: 2,
                    frameCount: n,
                    interleaved: true,
                    destination: db.baseAddress!
                )
            }
        }
    }
    return (dst, stats)
}

func runMono(_ samplesIn: [Float]) -> ([Float], MTStereoDownmixStats) {
    let n = samplesIn.count
    var src = samplesIn
    var dst = [Float](repeating: 0, count: n)
    let stats: MTStereoDownmixStats = src.withUnsafeMutableBufferPointer { sb in
        var ptrs: [UnsafeMutablePointer<Float>] = [sb.baseAddress!]
        return ptrs.withUnsafeMutableBufferPointer { chPtrs in
            dst.withUnsafeMutableBufferPointer { db in
                MTStereoPhaseGuard.downmixToMono(
                    channelData: chPtrs.baseAddress!,
                    channels: 1,
                    frameCount: n,
                    interleaved: false,
                    destination: db.baseAddress!
                )
            }
        }
    }
    return (dst, stats)
}

func runQuadPlanar(_ c0: [Float], _ c1: [Float], _ c2: [Float], _ c3: [Float]) -> ([Float], MTStereoDownmixStats) {
    let n = c0.count
    var a0 = c0, a1 = c1, a2 = c2, a3 = c3
    var dst = [Float](repeating: 0, count: n)
    let stats: MTStereoDownmixStats = a0.withUnsafeMutableBufferPointer { p0 in
        a1.withUnsafeMutableBufferPointer { p1 in
            a2.withUnsafeMutableBufferPointer { p2 in
                a3.withUnsafeMutableBufferPointer { p3 in
                    var ptrs: [UnsafeMutablePointer<Float>] = [p0.baseAddress!, p1.baseAddress!, p2.baseAddress!, p3.baseAddress!]
                    return ptrs.withUnsafeMutableBufferPointer { chPtrs in
                        dst.withUnsafeMutableBufferPointer { db in
                            MTStereoPhaseGuard.downmixToMono(
                                channelData: chPtrs.baseAddress!,
                                channels: 4,
                                frameCount: n,
                                interleaved: false,
                                destination: db.baseAddress!
                            )
                        }
                    }
                }
            }
        }
    }
    return (dst, stats)
}

@main
enum StereoPhaseGuardTests {
    static func main() {
        let n = 1024
        let sampleRate = 48000.0
        var sine = [Float](repeating: 0, count: n)
        var orth = [Float](repeating: 0, count: n)
        for i in 0..<n {
            let t = Double(i) / sampleRate
            // Multi-harmonic speech-like waveform + orthogonal cosine
            let s = 0.25 * sin(2.0 * .pi * 440.0 * t) + 0.15 * sin(2.0 * .pi * 880.0 * t)
            let c = 0.25 * cos(2.0 * .pi * 440.0 * t) + 0.15 * cos(2.0 * .pi * 880.0 * t)
            sine[i] = Float(s)
            orth[i] = Float(c)
        }
        let eSine = energy(sine)

        // 1) Full inverted stereo (R = -L): planar & interleaved must retain >= 95% energy & nonzero == true
        do {
            let neg = sine.map { -$0 }
            let (outP, stP) = runPlanar(sine, neg)
            let retP = energy(outP) / eSine
            check(stP.phaseCancelled, "T1a planar R=-L must trigger phaseCancelled")
            check(stP.nonzero, "T1a planar R=-L must report nonzero == true (no false onSilent)")
            check(stP.selectedChannel == 0, "T1a equal-energy R=-L should select left (0)")
            check(stP.correlation < -0.99, "T1a corr should be ~-1.0, got \(stP.correlation)")
            check(stP.lossDb > 40.0, "T1a lossDb should be huge, got \(stP.lossDb)")
            check(retP >= 0.95, "T1a energy retention must be >= 95%, got \(retP)")

            let (outI, stI) = runInterleaved(sine, neg)
            let retI = energy(outI) / eSine
            check(stI.phaseCancelled && stI.nonzero && stI.selectedChannel == 0, "T1b interleaved R=-L failed")
            check(retI >= 0.95, "T1b interleaved energy retention must be >= 95%, got \(retI)")
            var maxDiff: Float = 0
            for i in 0..<n { maxDiff = max(maxDiff, abs(outP[i] - outI[i])) }
            check(maxDiff < 1e-6, "T1b planar and interleaved outputs must match identically")
        }

        // 2) Partial inverted stereo: R = -0.85 * L (L stronger) & L = 0.5 * s, R = -0.9 * s (R stronger)
        do {
            let rScaled = sine.map { Float(-0.85) * $0 }
            let (outP, stP) = runPlanar(sine, rScaled)
            let retP = energy(outP) / eSine
            check(stP.phaseCancelled && stP.nonzero, "T2a R=-0.85*L must trigger fallback and stay nonzero")
            check(stP.selectedChannel == 0, "T2a L stronger should pick channel 0")
            check(stP.lossDb > 6.0 && stP.correlation < -0.5, "T2a thresholds not met")
            check(retP >= 0.95, "T2a energy retention >= 95%, got \(retP)")

            // Higher-energy right channel must be chosen when E_R > E_L
            let lWeak = sine.map { Float(0.5) * $0 }
            let rStrong = sine.map { Float(-0.9) * $0 }
            let (outR, stR) = runInterleaved(lWeak, rStrong)
            let retR = energy(outR) / energy(rStrong)
            check(stR.phaseCancelled && stR.nonzero, "T2b R-dominant inverted must trigger fallback")
            check(stR.selectedChannel == 1, "T2b stronger R must pick channel 1, got \(stR.selectedChannel)")
            check(retR >= 0.95, "T2b R-dominant energy retention >= 95%, got \(retR)")
        }

        // 3) Partially correlated inverted stereo (corr ≈ -0.85 with orthogonal component)
        do {
            let alpha = -0.85
            let beta = (1.0 - alpha * alpha).squareRoot()
            var right = [Float](repeating: 0, count: n)
            for i in 0..<n {
                right[i] = Float(alpha * Double(sine[i]) + beta * Double(orth[i]))
            }
            let (out, st) = runPlanar(sine, right)
            let maxE = max(energy(sine), energy(right))
            let ret = energy(out) / maxE
            check(st.phaseCancelled && st.nonzero, "T3 corr=-0.85 must trigger phase guard")
            check(st.correlation < -0.80 && st.correlation > -0.90, "T3 corr should be ~-0.85, got \(st.correlation)")
            check(st.lossDb > 6.0, "T3 lossDb should exceed 6 dB, got \(st.lossDb)")
            check(ret >= 0.95, "T3 energy retention >= 95%, got \(ret)")
        }

        // 4) Normal identical & correlated stereo: zero distortion vs (L + R) / 2, phaseCancelled == false
        do {
            let (outId, stId) = runPlanar(sine, sine)
            check(!stId.phaseCancelled && stId.nonzero && stId.selectedChannel == -1, "T4a identical stereo must not fallback")
            var maxDiff: Float = 0
            for i in 0..<n { maxDiff = max(maxDiff, abs(outId[i] - sine[i])) }
            check(maxDiff < 1e-6, "T4a identical stereo must have zero distortion (maxDiff=\(maxDiff))")

            var corrRight = [Float](repeating: 0, count: n)
            for i in 0..<n { corrRight[i] = Float(0.8 * Double(sine[i]) + 0.6 * Double(orth[i])) }
            let (outCorr, stCorr) = runInterleaved(sine, corrRight)
            check(!stCorr.phaseCancelled && stCorr.nonzero && stCorr.selectedChannel == -1, "T4b normal correlated stereo must not fallback")
            var maxDiff2: Float = 0
            for i in 0..<n {
                let expected = Float(0.5 * (Double(sine[i]) + Double(corrRight[i])))
                maxDiff2 = max(maxDiff2, abs(outCorr[i] - expected))
            }
            check(maxDiff2 < 1e-6, "T4b correlated stereo must match (L+R)/2 with zero distortion")

            // Uncorrelated stereo (corr ≈ 0, lossDb ≈ 3 dB): must preserve (L+R)/2
            let (outUncorr, stUncorr) = runPlanar(sine, orth)
            check(!stUncorr.phaseCancelled && stUncorr.nonzero, "T4c uncorrelated stereo must keep (L+R)/2")
            var maxDiffUncorr: Float = 0
            for i in 0..<n {
                let expected = Float(0.5 * (Double(sine[i]) + Double(orth[i])))
                maxDiffUncorr = max(maxDiffUncorr, abs(outUncorr[i] - expected))
            }
            check(maxDiffUncorr < 1e-6, "T4c uncorrelated stereo must match (L+R)/2 exactly")

            // Mild negative correlation (corr = -0.3): must NOT trigger guard
            let alpha = -0.3
            let beta = (1.0 - alpha * alpha).squareRoot()
            var mildNeg = [Float](repeating: 0, count: n)
            for i in 0..<n { mildNeg[i] = Float(alpha * Double(sine[i]) + beta * Double(orth[i])) }
            let (_, stMild) = runPlanar(sine, mildNeg)
            check(!stMild.phaseCancelled && stMild.nonzero, "T4d mild corr=-0.3 must not falsely trigger")
        }

        // 5) Mono, 4-channel, and exact silence / sub-noise-floor buffers
        do {
            let (outMono, stMono) = runMono(sine)
            check(!stMono.phaseCancelled && stMono.nonzero && stMono.selectedChannel == -1, "T5a mono passthrough failed")
            var maxDiff: Float = 0
            for i in 0..<n { maxDiff = max(maxDiff, abs(outMono[i] - sine[i])) }
            check(maxDiff == 0, "T5a mono must be exact copy")

            let zeros = [Float](repeating: 0, count: n)
            let (outSil, stSil) = runPlanar(zeros, zeros)
            check(!stSil.phaseCancelled && !stSil.nonzero, "T5b silence must report nonzero == false and no fallback")
            check(energy(outSil) == 0, "T5b silence output must stay zero")

            // Sub-noise-floor inverted stereo (amplitude 1e-5 => energy/sample = 1e-10 < 1e-8) must NOT trigger fallback
            let tinyL = [Float](repeating: 1e-5, count: n)
            let tinyR = [Float](repeating: -1e-5, count: n)
            let (_, stTiny) = runPlanar(tinyL, tinyR)
            check(!stTiny.phaseCancelled && !stTiny.nonzero, "T5c sub-noise-floor inverted signal must not trigger fallback")

            // 4-channel downmix preserves standard arithmetic average across all 4 channels
            let (outQ, stQ) = runQuadPlanar(sine, orth, sine, zeros)
            check(!stQ.phaseCancelled && stQ.nonzero && stQ.selectedChannel == -1, "T5d 4ch downmix failed")
            var maxQDiff: Float = 0
            for i in 0..<n {
                let expected = (sine[i] + orth[i] + sine[i] + zeros[i]) / 4.0
                maxQDiff = max(maxQDiff, abs(outQ[i] - expected))
            }
            check(maxQDiff < 1e-6, "T5d 4ch average mismatch")
        }

        if failures > 0 {
            FileHandle.standardError.write(("\(failures) check(s) failed (\(passed) passed)\n").data(using: .utf8)!)
            exit(1)
        }
        print("test-stereo-phase-guard: \(passed) checks OK")
    }
}
