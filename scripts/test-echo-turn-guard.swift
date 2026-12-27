// scripts/test-echo-turn-guard.swift — BEL-569 standalone native Swift verification
// Compile & run:
//   swiftc -parse-as-library app/native/echo-turn-guard.swift scripts/test-echo-turn-guard.swift -o "$TMPDIR/mt-bel569-test" && "$TMPDIR/mt-bel569-test"

import Foundation

@main
struct BEL569TestRunner {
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
        // 1. Loudspeaker self-echo drop (Latin + CJK + mixed >= 2/3 overlap)
        do {
            let f = MTSpeechEchoFilter()
            f.noteTTSStarted(text: "Please send the quarterly report before Friday afternoon.", nowMs: 1000)

            // Exact/partial acoustic bleed with >= 2/3 overlap even when sustained >= 600ms -> MUST drop echo
            let d1 = f.evaluate(
                transcript: "send the quarterly report before Friday",
                sustainedSpeechMs: 850,
                nowMs: 1900
            )
            if case .dropEcho(let ov) = d1 {
                check(ov >= 2.0 / 3.0, "Latin echo overlap should be >= 2/3, got \(ov)")
            } else {
                check(false, "Expected .dropEcho for Latin loudspeaker bleed, got \(d1)")
            }
            check(f.isTTSActive, "Self-echo must NOT interrupt active TTS")

            // Short noise (< 600ms) with low overlap during active TTS -> suppress transient
            let d2 = f.evaluate(transcript: "uh wait", sustainedSpeechMs: 250, nowMs: 2100)
            if case .suppressTransient = d2 {
                check(true, "Transient suppressed")
            } else {
                check(false, "Expected .suppressTransient, got \(d2)")
            }
            check(f.isTTSActive, "Short noise must NOT barge-in")

            // Real human speech (>= 600ms, low overlap) -> barge-in and stop active TTS
            let d3 = f.evaluate(
                transcript: "Hold on can we change the deployment date to Monday",
                sustainedSpeechMs: 650,
                nowMs: 2800
            )
            if case .bargeIn(let ov) = d3 {
                check(ov < 2.0 / 3.0, "Barge-in overlap should be < 2/3, got \(ov)")
            } else {
                check(false, "Expected .bargeIn, got \(d3)")
            }
            check(!f.isTTSActive, "Real barge-in must mark TTS finished")

            // CJK loudspeaker echo inside tail window (2500ms after TTS ends) -> dropEcho
            f.noteTTSStarted(text: "我们明天上午十点准时开产品评审会。", nowMs: 5000)
            f.noteTTSFinished(nowMs: 6500)
            let d4 = f.evaluate(transcript: "明天上午十点准时开产品评审会", sustainedSpeechMs: 700, nowMs: 7800)
            if case .dropEcho = d4 {
                check(true, "CJK tail echo dropped")
            } else {
                check(false, "Expected .dropEcho for CJK tail echo, got \(d4)")
            }

            // Outside tail window (> 2500ms after TTS ends) -> accept even same phrase
            let d5 = f.evaluate(transcript: "明天上午十点准时开产品评审会", sustainedSpeechMs: 700, nowMs: 9500)
            check(d5 == .accept, "After tail window expires, transcript should be accepted")
        }

        // 2. 0.8s punctuated vs 1.5s unpunctuated semantic turn commit + abbreviations
        do {
            let tc = MTSemanticTurnCommitter()
            let imm = tc.ingest(speakerId: "remote", text: "We shipped the release today.", nowMs: 1000)
            check(imm.isEmpty, "Normal short sentence should not force-commit immediately")
            check(tc.tick(nowMs: 1799) == nil, "Punctuated silence < 800ms must wait")
            let c1 = tc.tick(nowMs: 1800)
            check(c1?.reason == .punctuatedSilence, "800ms punctuated silence must commit")
            check(c1?.continues == false, "First commit must have continues=false")

            // Abbreviation "Dr." must NOT trigger early 800ms commit
            _ = tc.ingest(speakerId: "remote", text: "Let us ask Dr.", nowMs: 2000)
            check(tc.tick(nowMs: 2900) == nil, "Abbreviation 'Dr.' must NOT trigger 0.8s punctuated commit")
            let c2 = tc.tick(nowMs: 3500)
            check(c2?.reason == .unpunctuatedSilence, "Unpunctuated/abbreviation buffer commits at 1.5s")
            check(c2?.continues == true, "Commit within 4000ms for same speaker must set continues=true")
            check(c2?.priorContext == "We shipped the release today.", "Prior context must carry over")

            // CJK punctuation (？) commits at 800ms; after >4000ms continues resets to false
            _ = tc.ingest(speakerId: "remote", text: "请问下周还能加需求吗？", nowMs: 8000)
            check(tc.tick(nowMs: 8799) == nil, "CJK punctuation waits until 800ms")
            let c3 = tc.tick(nowMs: 8800)
            check(c3?.reason == .punctuatedSilence, "CJK punctuation commits at 800ms")
            check(c3?.continues == false, "Gap > 4000ms must clear continues flag")
        }

        // 3. 500ms settle / 2500ms burst cap + >600 char force-split + speaker switch flush
        do {
            let tc = MTSemanticTurnCommitter()
            _ = tc.ingest(speakerId: "s1", text: "First clause", nowMs: 1000)
            _ = tc.ingest(speakerId: "s1", text: "First clause and second clause", nowMs: 2200)
            _ = tc.ingest(speakerId: "s1", text: "First clause and second clause and third", nowMs: 3100)
            // Burst age = 2500ms at t=3500, silence = 400ms (< 500ms settle) -> wait
            check(tc.tick(nowMs: 3500) == nil, "Burst cap respects 500ms settle")
            // At t=3600 silence=500ms & burstAge=2600ms >= 2500ms -> commit via burstCap
            let cap = tc.tick(nowMs: 3600)
            check(cap?.reason == .burstCap, "Burst cap commits once settle elapses")

            // Long > 600 char monologue force-splits cleanly at boundary
            let sentence = String(repeating: "This is a long continuous meeting monologue segment, ", count: 14)
            check(sentence.count > 600, "Test fixture must exceed 600 chars")
            let splits = tc.ingest(speakerId: "s1", text: sentence, nowMs: 5000)
            check(!splits.isEmpty, "Buffer > 600 chars must immediately force-split")
            check(splits[0].reason == .forceLengthSplit, "Split reason must be forceLengthSplit")
            check(splits[0].text.count <= 600 && splits[0].text.count >= 300, "Split chunk length must stay bounded")

            // Speaker switch flushes previous speaker's remaining tail cleanly
            let sw = tc.ingest(speakerId: "s2", text: "Thanks!", nowMs: 5500)
            check(sw.count == 1 && sw[0].speakerId == "s1", "Speaker switch flushes prior speaker buffer")
            let s2Commit = tc.tick(nowMs: 6300)
            check(s2Commit?.speakerId == "s2" && s2Commit?.continues == false, "New speaker must NOT inherit prior speaker's continues flag")
        }

        print("BEL-569 echo-turn-guard: \(passed) passed, \(failed) failed")
        exit(failed == 0 ? 0 : 1)
    }
}
