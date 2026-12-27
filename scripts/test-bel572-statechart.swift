// scripts/test-bel572-statechart.swift — BEL-572: Zero-cash deterministic
// end-to-end native Swift statechart integration suite across:
//   - MTSpeechEchoFilter + MTSemanticTurnCommitter (BEL-569)
//   - MTTTSDurationWatchdog + MTTTSPlaybackReceiptTracker + MTOriginalAudioDuckingPolicy (BEL-570)
//
// Compile & run:
//   swiftc -parse-as-library \
//     app/native/echo-turn-guard.swift \
//     app/native/tts-playback-guard.swift \
//     scripts/test-bel572-statechart.swift \
//     -o "$TMPDIR/mt-bel572-statechart" && "$TMPDIR/mt-bel572-statechart"

import Foundation

struct FakeTTSRequest: Equatable {
    let engine: String
    let text: String
}

final class FakeNativeSessionHarness {
    let echo = MTSpeechEchoFilter()
    let turn = MTSemanticTurnCommitter()
    let receipt = MTTTSPlaybackReceiptTracker()
    var duck = MTOriginalAudioDuckingPolicy(fullVolume: 1.0, duckedVolume: 0.22, releaseHoldMs: 350)

    var muted = false
    var committedTurns: [MTCommittedTurn] = []
    var ttsRequests: [FakeTTSRequest] = []
    var activeEngine: String = "primary_tts"

    func feedTranscript(speakerId: String, text: String, sustainedSpeechMs: Int64, nowMs: Int64) {
        guard !muted else { return }
        let decision = echo.evaluate(transcript: text, sustainedSpeechMs: sustainedSpeechMs, nowMs: nowMs)
        switch decision {
        case .dropEcho, .suppressTransient:
            return
        case .bargeIn:
            duck.onAbortOrError()
            committedTurns.append(contentsOf: turn.ingest(speakerId: speakerId, text: text, nowMs: nowMs))
        case .accept:
            committedTurns.append(contentsOf: turn.ingest(speakerId: speakerId, text: text, nowMs: nowMs))
        }
    }

    func tick(nowMs: Int64) {
        guard !muted else { return }
        if let c = turn.tick(nowMs: nowMs) {
            committedTurns.append(c)
        }
    }

    func startTTS(text: String, nowMs: Int64, engine: String = "primary_tts") {
        activeEngine = engine
        ttsRequests.append(FakeTTSRequest(engine: engine, text: text))
        echo.noteTTSStarted(text: text, nowMs: nowMs)
        receipt.begin(text: text, rate: 1.0)
        duck.onTTSRequested()
    }

    func confirmLiveAudio() {
        duck.onLiveAudioFrame()
    }

    func handleWatchdogProgress(playedSeconds: Double, completedSentences: Int?, nowMs: Int64) -> MTTTSWatchdogVerdict {
        let v = receipt.recordProgress(playedSeconds: playedSeconds, completedSentences: completedSentences)
        if case .runawayAbort = v {
            echo.noteTTSFinished(nowMs: nowMs)
            duck.onAbortOrError()
            let tail = receipt.resumeTailForFallback()
            if !tail.isEmpty {
                startTTS(text: tail, nowMs: nowMs + 1, engine: "fallback_tts")
            }
        }
        return v
    }

    func handleWatchdogCompletion(playedSeconds: Double, nowMs: Int64) -> MTTTSWatchdogVerdict {
        let v = receipt.recordCompletion(playedSeconds: playedSeconds)
        switch v {
        case .healthy:
            echo.noteTTSFinished(nowMs: nowMs)
            duck.onNaturalFinish(nowMs: nowMs)
        case .earlyStopSuspicious, .runawayAbort:
            echo.noteTTSFinished(nowMs: nowMs)
            duck.onAbortOrError()
            let tail = receipt.resumeTailForFallback()
            if !tail.isEmpty {
                startTTS(text: tail, nowMs: nowMs + 1, engine: "fallback_tts")
            }
        }
        return v
    }
}

@main
struct BEL572StatechartRunner {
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
        // Scenario A: Loudspeaker echo immunity + real human barge-in + live-gated ducking snap-back
        do {
            let h = FakeNativeSessionHarness()
            h.feedTranscript(speakerId: "remote", text: "We will finalize the budget tomorrow.", sustainedSpeechMs: 900, nowMs: 1000)
            h.tick(nowMs: 1800)
            check(h.committedTurns.count == 1, "Punctuated remote sentence commits at 0.8s")

            // TTS requested -> not live yet -> volume stays 1.0
            h.startTTS(text: "我们明天敲定最终预算方案。", nowMs: 1900)
            check(h.duck.targetVolume(nowMs: 1950) == 1.0, "Pending TTS must not duck video")

            // Live frame confirmed -> ducks to 0.22
            h.confirmLiveAudio()
            check(h.duck.targetVolume(nowMs: 2000) == 0.22, "Live TTS ducks video")

            // Loudspeaker acoustic bleed (>= 2/3 CJK overlap, 800ms sustained) -> MUST drop silently
            h.feedTranscript(speakerId: "remote", text: "明天敲定最终预算方案", sustainedSpeechMs: 800, nowMs: 2500)
            h.tick(nowMs: 4200)
            check(h.committedTurns.count == 1, "Loudspeaker echo must produce 0 re-committed turns")
            check(h.echo.isTTSActive, "Loudspeaker echo must not stop active TTS")
            check(h.duck.targetVolume(nowMs: 2600) == 0.22, "Loudspeaker echo must keep ducking stable")

            // Real human barge-in (650ms sustained, unrelated words) -> stops TTS & snaps volume back to 1.0
            h.feedTranscript(speakerId: "me", text: "Wait can we review the hiring plan first?", sustainedSpeechMs: 650, nowMs: 4300)
            check(!h.echo.isTTSActive, "Real human barge-in must interrupt active TTS")
            check(h.duck.targetVolume(nowMs: 4301) == 1.0, "Barge-in must snap video volume back to 1.0 immediately")
            h.tick(nowMs: 5100)
            check(h.committedTurns.count == 2 && h.committedTurns[1].speakerId == "me", "Barge-in turn commits cleanly")
        }

        // Scenario B: Runaway TTS abort + early-stop sentence-boundary fallback resume
        do {
            let h = FakeNativeSessionHarness()
            let multi = "First item is approved. Second item needs review. Third item ships next week."
            h.startTTS(text: multi, nowMs: 1000, engine: "primary_tts")
            h.confirmLiveAudio()
            check(h.duck.targetVolume(nowMs: 1200) == 0.22, "Ducked during primary playback")

            // Primary hangs past runaway cap after finishing sentence 1
            let cap = MTTTSDurationWatchdog.maxAllowedSeconds(usualSeconds: h.receipt.usualSeconds)
            let vRun = h.handleWatchdogProgress(playedSeconds: cap + 1.0, completedSentences: 1, nowMs: 30000)
            if case .runawayAbort = vRun {
                check(true, "Runaway watchdog tripped")
            } else {
                check(false, "Expected .runawayAbort, got \(vRun)")
            }
            check(h.duck.targetVolume(nowMs: 30001) == 1.0, "Fallback pending must not duck before live audio")
            check(h.ttsRequests.count == 2 && h.ttsRequests[1].engine == "fallback_tts", "Fallback TTS dispatched")
            check(!h.ttsRequests[1].text.contains("First item"), "Completed sentence 1 must not replay")
            check(h.ttsRequests[1].text == "Second item needs review. Third item ships next week.",
                  "Fallback must resume at exact sentence boundary, got: \(h.ttsRequests[1].text)")

            // Early stop (< 0.4 * usual) on a fresh multi-sentence playback triggers fallback resume
            let h2 = FakeNativeSessionHarness()
            h2.startTTS(text: "Alpha stage passed all security checks smoothly. Beta rollout begins right after lunch today.", nowMs: 1000)
            h2.confirmLiveAudio()
            let vEarly = h2.handleWatchdogCompletion(playedSeconds: 0.5, nowMs: 1600)
            if case .earlyStopSuspicious = vEarly {
                check(true, "Early stop detected")
            } else {
                check(false, "Expected .earlyStopSuspicious, got \(vEarly)")
            }
            check(h2.ttsRequests.count == 2 && h2.ttsRequests[1].engine == "fallback_tts", "Early stop dispatches fallback")
            check(h2.duck.targetVolume(nowMs: 1601) == 1.0, "Early stop snaps ducking back to 1.0 immediately")
        }

        // Scenario C: Muted / idle zero-cost degradation
        do {
            let h = FakeNativeSessionHarness()
            h.muted = true
            h.feedTranscript(speakerId: "remote", text: "Should be completely ignored while muted.", sustainedSpeechMs: 1200, nowMs: 1000)
            h.tick(nowMs: 3000)
            check(h.committedTurns.isEmpty, "Muted session must commit 0 turns")
            check(h.ttsRequests.isEmpty, "Muted session must trigger 0 TTS calls")
            check(h.duck.targetVolume(nowMs: 3000) == 1.0, "Muted session never ducks volume")
        }

        // Scenario D: Long monologue >600 chars + 4s continues + speaker switch flush
        do {
            let h = FakeNativeSessionHarness()
            let longSpeech = String(repeating: "We must keep latency low across every language pair, ", count: 14)
            h.feedTranscript(speakerId: "host", text: longSpeech, sustainedSpeechMs: 5000, nowMs: 1000)
            check(h.committedTurns.count >= 1 && h.committedTurns[0].reason == .forceLengthSplit,
                  "Monologue >600 chars force-splits immediately")

            h.feedTranscript(speakerId: "host", text: "and verify zero regressions.", sustainedSpeechMs: 600, nowMs: 3000)
            h.tick(nowMs: 3800)
            let lastHost = h.committedTurns.last!
            check(lastHost.continues == true && lastHost.priorContext != nil,
                  "Follow-up within 4s carries continues=true & priorContext")

            h.feedTranscript(speakerId: "guest", text: "Agreed.", sustainedSpeechMs: 500, nowMs: 4200)
            h.tick(nowMs: 5000)
            let guestTurn = h.committedTurns.last!
            check(guestTurn.speakerId == "guest" && guestTurn.continues == false,
                  "Speaker change resets continues=false")
        }

        print("BEL-572 native statechart: \(passed) passed, \(failed) failed")
        exit(failed == 0 ? 0 : 1)
    }
}
