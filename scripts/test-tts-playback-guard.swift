// scripts/test-tts-playback-guard.swift — BEL-570 standalone native Swift verification
// Compile & run:
//   swiftc -parse-as-library app/native/tts-playback-guard.swift scripts/test-tts-playback-guard.swift -o "$TMPDIR/mt-bel570-test" && "$TMPDIR/mt-bel570-test"

import Foundation

@main
struct BEL570TestRunner {
    static var passed = 0
    static var failed = 0

    static func check(_ cond: Bool, _ msg: String) {
        if cond {
            passed += 1
        } else {
            failed += 1
            fputs("FAIL: \(msg)\n", stderr)
        }
    }

    static func main() {
        // 1. Duration watchdog: min(10s + 3*usual, 290s) runaway cap & <0.4*usual early stop
        do {
            let shortUsual = MTTTSDurationWatchdog.estimateUsualSeconds(for: "Hello world.", rate: 1.0)
            check(shortUsual >= 1.0, "Usual duration floor >= 1.0s")
            let capShort = MTTTSDurationWatchdog.maxAllowedSeconds(usualSeconds: 4.0)
            check(abs(capShort - 22.0) < 1e-6, "4s usual -> cap 22s, got \(capShort)")

            let capHuge = MTTTSDurationWatchdog.maxAllowedSeconds(usualSeconds: 120.0)
            check(abs(capHuge - 290.0) < 1e-6, "Hard ceiling must clamp at 290s, got \(capHuge)")

            let vRun = MTTTSDurationWatchdog.checkInFlight(elapsedSeconds: 22.5, usualSeconds: 4.0)
            if case .runawayAbort = vRun {
                check(true, "Runaway abort triggered above 10+3*usual")
            } else {
                check(false, "Expected .runawayAbort, got \(vRun)")
            }

            let vEarly = MTTTSDurationWatchdog.checkCompletion(playedSeconds: 1.2, usualSeconds: 6.0)
            if case .earlyStopSuspicious = vEarly {
                check(true, "Early stop <0.4*usual detected")
            } else {
                check(false, "Expected .earlyStopSuspicious, got \(vEarly)")
            }

            let vOk = MTTTSDurationWatchdog.checkCompletion(playedSeconds: 5.5, usualSeconds: 6.0)
            check(vOk == .healthy, "Normal playback should be healthy")
        }

        // 2. Sentence-boundary resume planner & receipt tracker
        do {
            let text = "Dr. Smith confirmed v2.1 is ready. We will ship on Friday! 请大家提前完成回归测试。"
            let sents = MTTTSSentenceResumePlanner.splitSentences(text)
            check(sents.count == 3, "Abbreviation/decimal must not split sentences, got \(sents.count): \(sents)")

            let tracker = MTTTSPlaybackReceiptTracker()
            tracker.begin(text: text, rate: 1.0)
            _ = tracker.recordProgress(playedSeconds: 2.5, completedSentences: 1)
            let tail = tracker.resumeTailForFallback()
            check(!tail.contains("Dr. Smith"), "Already completed sentence 1 must not repeat")
            check(tail.contains("We will ship on Friday!") && tail.contains("请大家提前完成回归测试。"),
                  "Remaining sentences must resume cleanly at sentence boundary: \(tail)")

            // Fraction-based fallback when completedSentences wasn't reported
            let fracTail = MTTTSSentenceResumePlanner.remainingText(
                fullText: "First sentence done here. Second sentence remains to be spoken.",
                playedSeconds: 4.5,
                usualSeconds: 10.0
            )
            check(fracTail == "Second sentence remains to be spoken.", "Fraction resume mismatch: \(fracTail)")
        }

        // 3. Live-Gated Original Audio Ducking Policy
        do {
            var duck = MTOriginalAudioDuckingPolicy(fullVolume: 1.0, duckedVolume: 0.2, releaseHoldMs: 350)
            check(duck.targetVolume(nowMs: 1000) == 1.0, "Idle volume must be 1.0")

            // TTS requested (synthesizing/buffering), NO live audio yet -> MUST NOT duck!
            duck.onTTSRequested()
            check(duck.targetVolume(nowMs: 1200) == 1.0, "Unconfirmed/synthesizing TTS must NOT duck video")

            // Live audio frame confirmed -> duck immediately
            duck.onLiveAudioFrame()
            check(duck.targetVolume(nowMs: 1300) == 0.2, "Confirmed live TTS must duck video to 0.2")

            // Error / abort / watchdog trip -> immediate snap back to 1.0 (zero release hold)
            duck.onAbortOrError()
            check(duck.targetVolume(nowMs: 1301) == 1.0, "Abort/error must snap volume back to 1.0 immediately")

            // Natural finish -> brief 350ms release hold, then 1.0
            duck.onTTSRequested()
            duck.onLiveAudioFrame()
            duck.onNaturalFinish(nowMs: 2000)
            check(duck.targetVolume(nowMs: 2200) == 0.2, "Natural finish holds briefly inside 350ms window")
            check(duck.targetVolume(nowMs: 2350) == 1.0, "Volume restores cleanly to 1.0 after releaseHoldMs")
        }

        print("BEL-570 tts-playback-guard: \(passed) passed, \(failed) failed")
        exit(failed == 0 ? 0 : 1)
    }
}
