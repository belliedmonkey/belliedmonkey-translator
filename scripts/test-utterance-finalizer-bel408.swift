// scripts/test-utterance-finalizer-bel408.swift — BEL-408 (PROD-R2-03) deterministic Swift unit tests.
// Compiles and executes directly against the production MTUtteranceFinalizer extracted from
// app/native/speech-bridge.swift (zero duplication, pure Foundation, no CoreAudio/AVAudioEngine).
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

func runSteps(
    _ fin: MTUtteranceFinalizer,
    frames: [(rms: Double, dtMs: Double, silero: Bool?)],
    sampleRate: Double = 16000.0,
    startFed: Int64 = 0
) -> (decisions: [(index: Int, timeMs: Double, decision: MTUtteranceCutDecision)], endFed: Int64, results: [MTUtteranceStepResult]) {
    var fed = startFed
    var tMs = 0.0
    var decisions: [(Int, Double, MTUtteranceCutDecision)] = []
    var results: [MTUtteranceStepResult] = []
    for (idx, f) in frames.enumerated() {
        let nFrames = Int64((f.dtMs / 1000.0 * sampleRate).rounded())
        fed += max(1, nFrames)
        tMs += f.dtMs
        let r = fin.step(rms: f.rms, dtMs: f.dtMs, fed: fed, sileroSpeech: f.silero)
        results.append(r)
        if let d = r.decision {
            decisions.append((idx, tMs, d))
        }
    }
    return (decisions, fed, results)
}

func makeFrames(count: Int, rms: Double, dtMs: Double = 100.0, silero: Bool? = nil) -> [(Double, Double, Bool?)] {
    Array(repeating: (rms, dtMs, silero), count: count)
}

@main
enum Bel408FinalizerTestMain {
    static func main() {
// ── T01: Pure silence & stationary 15 dB / 8 dB background noise produce 0 false cuts ──
do {
    let finClean = MTUtteranceFinalizer()
    let rClean = runSteps(finClean, frames: makeFrames(count: 150, rms: 0.001))
    check(rClean.decisions.isEmpty, "T01 clean silence must produce 0 cuts (got \(rClean.decisions.count))")
    check(!finClean.hasPendingSpeech, "T01 clean silence must not arm pending speech")

    // Stationary 15 dB music/cafe noise (~0.017 RMS, strictly > 0.012!)
    let fin15 = MTUtteranceFinalizer()
    var noise15: [(Double, Double, Bool?)] = []
    for i in 0..<150 {
        let rms = 0.017 + 0.0018 * sin(Double(i) * 0.7)
        noise15.append((rms, 100.0, nil))
    }
    let r15 = runSteps(fin15, frames: noise15)
    check(r15.decisions.isEmpty, "T01 stationary 15 dB noise must produce 0 guillotine cuts (got \(r15.decisions.count))")
    check(fin15.currentNoiseFloor >= 0.014 && fin15.currentNoiseFloor <= 0.020,
          "T01 15 dB noise floor should track ~0.016 (got \(fin15.currentNoiseFloor))")

    // Stationary 8 dB cafe/music noise (~0.036 RMS, 3x above old 0.012!)
    let fin8 = MTUtteranceFinalizer()
    var noise8: [(Double, Double, Bool?)] = []
    for i in 0..<150 {
        let rms = 0.035 + 0.003 * sin(Double(i) * 0.9)
        noise8.append((rms, 100.0, nil))
    }
    let r8 = runSteps(fin8, frames: noise8)
    check(r8.decisions.isEmpty, "T01 stationary 8 dB noise must produce 0 guillotine cuts (got \(r8.decisions.count))")
    check(fin8.currentNoiseFloor >= 0.030 && fin8.currentNoiseFloor <= 0.040,
          "T01 8 dB noise floor should track ~0.033 (got \(fin8.currentNoiseFloor))")
}

// ── T02: Short clean utterance finalizes promptly on pause (BEL-20 turn-taking contract) ──
do {
    let fin = MTUtteranceFinalizer(vadMs: 400.0, vadLevel: 0.012)
    let frames = makeFrames(count: 5, rms: 0.002)
        + makeFrames(count: 15, rms: 0.085) // 1.5s speech (ends at 2000ms)
        + makeFrames(count: 12, rms: 0.002) // 1.2s silence
    let res = runSteps(fin, frames: frames)
    check(res.decisions.count == 1, "T02 short clean utterance must finalize once (got \(res.decisions.count))")
    if let d = res.decisions.first {
        check(d.decision.reason == .pause, "T02 must finalize via .pause (got \(d.decision.reason))")
        // 2000ms speech end + 250ms hangover (3 frames @ 100ms = 300ms) + 400ms vadMs = 2700ms
        check(d.timeMs >= 2600.0 && d.timeMs <= 2800.0,
              "T02 short utterance finalize latency expected 600-800ms after speech end (got \(d.timeMs - 2000.0)ms)")
    }
}

// ── T03: Transient 100ms click + decaying tail below vadLevel must NOT arm false finalize ──
do {
    let fin = MTUtteranceFinalizer()
    let frames: [(Double, Double, Bool?)] =
        [(0.002, 100, nil), (0.002, 100, nil), (0.022, 100, nil), (0.011, 100, nil)]
        + makeFrames(count: 12, rms: 0.006)
    let res = runSteps(fin, frames: frames)
    check(res.decisions.isEmpty, "T03 100ms click + 0.011 tail must not trigger bogus finalize (got \(res.decisions.count))")
}

// ── T04: Mid-sentence 400ms breath pause does NOT prematurely cut; end silence does ──
do {
    let fin = MTUtteranceFinalizer(vadMs: 400.0, vadLevel: 0.012)
    let frames = makeFrames(count: 5, rms: 0.003)
        + makeFrames(count: 35, rms: 0.090) // 3.5s first clause
        + makeFrames(count: 4, rms: 0.007)  // 400ms breath pause (r2-clean-en-1660/1665)
        + makeFrames(count: 25, rms: 0.085) // 2.5s second clause (ends at 6900ms)
        + makeFrames(count: 12, rms: 0.003) // 1.2s end silence
    let res = runSteps(fin, frames: frames)
    check(res.decisions.count == 1, "T04 400ms mid-sentence breath must not split sentence (got \(res.decisions.count) cuts)")
    if let d = res.decisions.first {
        check(d.timeMs >= 7400.0, "T04 single finalize must occur after sentence end at 6900ms (got \(d.timeMs)ms)")
        check(d.decision.reason == .pause || d.decision.reason == .softCap,
              "T04 must finalize via pause/softCap, not hardCap (got \(d.decision.reason))")
    }
}

// ── T05: Speech under 15 dB background noise finalizes cleanly via pause (0 hard cuts) ──
do {
    let fin = MTUtteranceFinalizer()
    let frames = makeFrames(count: 10, rms: 0.016)
        + makeFrames(count: 30, rms: 0.075) // 3.0s speech over 15 dB bed
        + makeFrames(count: 12, rms: 0.017) // 1.2s return to 15 dB bed
    let res = runSteps(fin, frames: frames)
    check(res.decisions.count == 1, "T05 15 dB speech+pause must finalize once (got \(res.decisions.count))")
    if let d = res.decisions.first {
        check(d.decision.reason == .pause, "T05 15 dB speech must finalize via .pause (got \(d.decision.reason))")
    }
}

// ── T06: Speech under 8 dB cafe/babble noise with soft syllables (Schmitt hold) ──
do {
    let fin = MTUtteranceFinalizer()
    // 1.5s 8 dB cafe bed (~0.034), then speech with alternating strong (0.095) and soft (0.054) syllables, then 1.2s cafe bed
    var speech8: [(Double, Double, Bool?)] = []
    for i in 0..<30 {
        speech8.append((i % 3 == 2 ? 0.054 : 0.095, 100.0, nil))
    }
    let frames = makeFrames(count: 15, rms: 0.034) + speech8 + makeFrames(count: 12, rms: 0.035)
    let res = runSteps(fin, frames: frames)
    check(res.decisions.count == 1, "T06 8 dB speech with soft syllables must finalize once at end (got \(res.decisions.count))")
    if let d = res.decisions.first {
        check(d.decision.reason == .pause, "T06 8 dB speech must finalize via .pause (got \(d.decision.reason))")
        check(d.timeMs >= 5000.0, "T06 must not falsely cut mid-speech on soft 0.054 syllables (cut at \(d.timeMs)ms)")
    }
}

// ── T07: Silero VAD primary signal overrides raw RMS in both directions ──
do {
    // 7a: High RMS noise (0.08) with Silero=false -> 0 cuts
    let finA = MTUtteranceFinalizer()
    let rA = runSteps(finA, frames: makeFrames(count: 100, rms: 0.080, silero: false))
    check(rA.decisions.isEmpty, "T07a Silero=false must suppress high-RMS non-speech noise (got \(rA.decisions.count))")
    check(rA.results.allSatisfy { $0.usedSilero && !$0.speechActive }, "T07a must report usedSilero=true, speechActive=false")

    // 7b: Quiet speech (rms=0.005 < vadLevel) with Silero=true -> arms immediately & cuts at exact vadMs=400ms
    let finB = MTUtteranceFinalizer(vadMs: 400.0, vadLevel: 0.012)
    let framesB = makeFrames(count: 10, rms: 0.005, silero: true)  // 1.0s quiet speech
        + makeFrames(count: 6, rms: 0.005, silero: false)          // 600ms silence
    let rB = runSteps(finB, frames: framesB)
    check(rB.decisions.count == 1, "T07b Silero=true quiet speech must finalize once (got \(rB.decisions.count))")
    if let d = rB.decisions.first {
        check(d.decision.reason == .pause, "T07b must finalize via .pause")
        // No extra hangover stacked on Silero: exact 400ms after silero flips false (1000 + 400 = 1400ms)
        check(abs(d.timeMs - 1400.0) < 1.0, "T07b Silero finalize must fire at exact vadMs=400ms (got \(d.timeMs)ms)")
    }

    // 7c: Loud 8 dB background (rms=0.045 continuous) with Silero speech then Silero silence
    let finC = MTUtteranceFinalizer(vadMs: 400.0, vadLevel: 0.012)
    let framesC = makeFrames(count: 20, rms: 0.045, silero: true)
        + makeFrames(count: 5, rms: 0.045, silero: false)
    let rC = runSteps(finC, frames: framesC)
    check(rC.decisions.count == 1 && rC.decisions[0].decision.reason == .pause && abs(rC.decisions[0].timeMs - 2400.0) < 1.0,
          "T07c Silero pause under loud 0.045 noise must finalize via .pause at 2400ms")
}

// ── T08: Soft cap (7s) waits for first live clause pause (250ms post-hangover) ──
do {
    let fin = MTUtteranceFinalizer()
    let frames = makeFrames(count: 5, rms: 0.002)
        + makeFrames(count: 72, rms: 0.085) // 7.2s continuous speech (> 7s soft cap, < 12s hard cap)
        + makeFrames(count: 6, rms: 0.002)  // 600ms pause (250ms hangover -> 300ms quiet >= 250ms softPauseMs)
        + makeFrames(count: 10, rms: 0.085) // next clause resumes
    let res = runSteps(fin, frames: frames)
    check(res.decisions.count == 1, "T08 soft cap + live clause pause must finalize once (got \(res.decisions.count))")
    if let d = res.decisions.first {
        check(d.decision.reason == .softCap, "T08 must finalize via .softCap (got \(d.decision.reason))")
        // 500ms lead + 7200ms speech + 300ms hangover + 300ms softPause = 8300ms
        check(d.timeMs >= 8100.0 && d.timeMs <= 8400.0, "T08 softCap should fire promptly on live clause pause (got \(d.timeMs)ms)")
    }
}

// ── T09: Hard safety cap (12s) bounds uninterrupted monologue (PIT-61) & prefers recent pause valley ──
do {
    // 9a: Completely uninterrupted 15s monologue -> hardCap at 12s
    let finA = MTUtteranceFinalizer()
    let rA = runSteps(finA, frames: makeFrames(count: 150, rms: 0.085))
    check(rA.decisions.count == 1, "T09a uninterrupted 15s speech must trigger 1 hardCap cut (got \(rA.decisions.count))")
    if let d = rA.decisions.first {
        check(d.decision.reason == .hardCap, "T09a must be .hardCap (got \(d.decision.reason))")
        // minSpeechMs=200ms arms on frame 2 (200ms), utterMs starts at 100ms on frame 2 -> hits 12000ms at 12100ms
        check(d.timeMs >= 11900.0 && d.timeMs <= 12300.0, "T09a hardCap expected near 12s (got \(d.timeMs)ms)")
    }

    // 9b: Continuous monologue with a recent 200ms pause valley (via Silero=false) 600ms before hardCap -> cuts at pauseFed!
    let finB = MTUtteranceFinalizer()
    let framesB = makeFrames(count: 112, rms: 0.085, silero: true)  // 11.2s speech
        + makeFrames(count: 2, rms: 0.005, silero: false)           // 200ms pause valley (>= pauseCutMs=150ms, < softPauseMs=250ms) ending at 11.4s
        + makeFrames(count: 10, rms: 0.085, silero: true)           // speech resumes; hardCap hits at 12.0s (pauseAge = 600ms <= 1500ms)
    let rB = runSteps(finB, frames: framesB, sampleRate: 16000.0)
    check(rB.decisions.count == 1, "T09b hardCap with recent pause valley must cut once (got \(rB.decisions.count))")
    if let d = rB.decisions.first {
        check(d.decision.reason == .hardCap, "T09b reason must be .hardCap")
        let expectedPauseFed = Int64(114 * 1600) // 11.4s
        check(d.decision.cut == expectedPauseFed,
              "T09b hardCap must prefer recent pause valley at \(expectedPauseFed) (got \(d.decision.cut))")
    }

    // 9c: Stale pause valley (> 1500ms old) must NOT rewind multi-seconds into already-decoded speech
    let finC = MTUtteranceFinalizer()
    let framesC = makeFrames(count: 50, rms: 0.085, silero: true)   // 5.0s speech
        + makeFrames(count: 2, rms: 0.005, silero: false)           // 200ms dip at 5.2s (6.8s before hardCap!)
        + makeFrames(count: 72, rms: 0.085, silero: true)           // speech continues to 12.4s
    let rC = runSteps(finC, frames: framesC, sampleRate: 16000.0)
    check(rC.decisions.count == 1, "T09c hardCap with stale pause must cut once")
    if let d = rC.decisions.first {
        let stalePauseFed = Int64(52 * 1600)
        check(d.decision.cut > stalePauseFed + 80_000,
              "T09c must NOT rewind to stale pause valley at 5.2s (cut=\(d.decision.cut))")
    }
}

// ── T10: Leading silence does NOT consume utterMs (r2-clean-zh-1661 regression) ──
do {
    let fin = MTUtteranceFinalizer()
    let frames = makeFrames(count: 45, rms: 0.001)  // 4.5s leading silence
        + makeFrames(count: 40, rms: 0.085)         // 4.0s speech (ends at 8500ms)
        + makeFrames(count: 10, rms: 0.001)         // 1.0s trailing silence
    let res = runSteps(fin, frames: frames)
    check(res.decisions.count == 1 && res.decisions[0].decision.reason == .pause,
          "T10 4.5s leading silence + 4.0s speech must finalize via .pause, not cap (got \(res.decisions))")
    if let d = res.decisions.first {
        check(d.timeMs >= 9000.0, "T10 must not cut mid-speech during 4.0s utterance (cut at \(d.timeMs)ms)")
    }
}

// ── T11: Mid-speech cold start detects speech immediately on frame 0 (initFloorCap) ──
do {
    let fin = MTUtteranceFinalizer()
    let frames = makeFrames(count: 20, rms: 0.090) + makeFrames(count: 10, rms: 0.002)
    let res = runSteps(fin, frames: frames)
    check(res.results[0].rawSpeech == true, "T11 mid-speech cold start (0.09) must detect speech on frame 0")
    check(res.decisions.count == 1 && res.decisions[0].decision.reason == .pause,
          "T11 mid-speech cold start must finalize cleanly on trailing pause")
}

// ── T12: Sudden ambient noise jump (quiet 0.002 -> loud cafe 0.035) adapts without recurring guillotine loop ──
do {
    let fin = MTUtteranceFinalizer()
    let frames = makeFrames(count: 20, rms: 0.002)  // 2s quiet room
        + makeFrames(count: 180, rms: 0.035)        // 18s sudden cafe background (no human speech)
    let res = runSteps(fin, frames: frames)
    // At most 1 transient transition finalize while floor adapts (~2.5s), NEVER repeated 5s/12s guillotines!
    check(res.decisions.count <= 1, "T12 sudden noise jump must adapt cleanly (<=1 cut over 18s, got \(res.decisions.count))")
    check(fin.currentNoiseFloor >= 0.028, "T12 noiseFloor must adapt toward 0.035 (got \(fin.currentNoiseFloor))")
    check(res.results.last?.rawSpeech == false, "T12 settled cafe noise must read rawSpeech=false")
}

// ── T13: Buffer-duration invariance (50ms vs 85.3ms CoreAudio vs 100ms) ──
do {
    var cutTimes: [Double] = []
    for dt in [50.0, 85.333, 100.0] {
        let fin = MTUtteranceFinalizer()
        let leadN = Int((500.0 / dt).rounded())
        let spN = Int((2000.0 / dt).rounded())
        let silN = Int((1200.0 / dt).rounded())
        let frames = makeFrames(count: leadN, rms: 0.002, dtMs: dt)
            + makeFrames(count: spN, rms: 0.085, dtMs: dt)
            + makeFrames(count: silN, rms: 0.002, dtMs: dt)
        let res = runSteps(fin, frames: frames)
        check(res.decisions.count == 1 && res.decisions[0].decision.reason == .pause,
              "T13 dt=\(dt)ms must finalize once via .pause")
        if let d = res.decisions.first { cutTimes.append(d.timeMs) }
    }
    if cutTimes.count == 3 {
        let spread = (cutTimes.max() ?? 0) - (cutTimes.min() ?? 0)
        check(spread <= 200.0, "T13 cut timing across 50/85.3/100ms chunks must stay within 200ms (got \(cutTimes), spread=\(spread))")
    }
}

// ── T14: manualCut (PTT stt-cut) respects P-06 (no speech -> nil) and cuts immediately on speech ──
do {
    let fin = MTUtteranceFinalizer()
    let rSil = runSteps(fin, frames: makeFrames(count: 10, rms: 0.002))
    check(fin.manualCut(fed: rSil.endFed) == nil, "T14 P-06: manualCut on silence must return nil")

    // Brief 100ms spoken "Hi" + immediate PTT release
    let rHi = runSteps(fin, frames: [(0.080, 100.0, nil)], startFed: rSil.endFed)
    let c1 = fin.manualCut(fed: rHi.endFed)
    check(c1 == rHi.endFed, "T14 manualCut after 100ms spoken word must cut at fed")
    check(fin.manualCut(fed: rHi.endFed + 1600) == nil, "T14 second manualCut without new speech must return nil")
}

// ── T15: reset() clears all state cleanly & cuts remain strictly monotonic ──
do {
    let fin = MTUtteranceFinalizer()
    let r1 = runSteps(fin, frames: makeFrames(count: 15, rms: 0.085) + makeFrames(count: 10, rms: 0.002))
    check(r1.decisions.count == 1, "T15 first session produces 1 cut")
    let r2 = runSteps(fin, frames: makeFrames(count: 15, rms: 0.085) + makeFrames(count: 10, rms: 0.002), startFed: r1.endFed)
    check(r2.decisions.count == 1 && r2.decisions[0].decision.cut > r1.decisions[0].decision.cut,
          "T15 consecutive cuts must be strictly monotonic")
    fin.reset()
    check(fin.currentNoiseFloor == 0 && fin.currentUtterMs == 0 && !fin.hasPendingSpeech,
          "T15 reset() must clear floor, utterMs, and pending speech")
    // After reset(), a new session starting from fed=0 can emit cuts again
    let r3 = runSteps(fin, frames: makeFrames(count: 15, rms: 0.085) + makeFrames(count: 10, rms: 0.002), startFed: 0)
    check(r3.decisions.count == 1, "T15 after reset(), fresh session from fed=0 must finalize normally")
}

// ── T16: Custom vadMs=600 (conv/model contract) waits full 600ms post-hangover ──
do {
    let fin = MTUtteranceFinalizer(vadMs: 600.0, vadLevel: 0.012)
    let frames = makeFrames(count: 15, rms: 0.085, silero: true)  // 1500ms speech
        + makeFrames(count: 5, rms: 0.002, silero: false)         // 500ms silence (< 600ms!)
        + makeFrames(count: 3, rms: 0.002, silero: false)         // reaches 600ms at 2100ms
    let res = runSteps(fin, frames: frames)
    check(res.decisions.count == 1 && abs(res.decisions[0].timeMs - 2100.0) < 1.0,
          "T16 vadMs=600 must wait full 600ms after silero silence (got \(res.decisions))")
}

if failures > 0 {
    FileHandle.standardError.write(("失败 \(failures) 项（通过 \(passed) 项）\n").data(using: .utf8)!)
    exit(1)
}
print("BEL-408 MTUtteranceFinalizer Swift 单测全部通过：\(passed)/\(passed) 项 ✓")
    }
}
