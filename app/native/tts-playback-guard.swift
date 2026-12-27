// app/native/tts-playback-guard.swift — BEL-570: Native App TTS duration
// watchdog (min(10s + 3x usual, 290s) runaway cap & <0.4x early-stop detection),
// sentence-boundary resume planner, playback receipt tracker, and live-gated
// original audio ducking policy.
//
// Strictly native App only (pasted into ViewController.swift by sync-app-assets.js).
// Zero external dependencies (Foundation only), zero user-facing copy, zero models.

import Foundation

// MARK: - 1. TTS Duration Watchdog (Runaway Cap + Early-Stop Guard)

enum MTTTSWatchdogVerdict: Equatable {
    case healthy
    case runawayAbort(elapsedSeconds: Double, maxSeconds: Double)
    case earlyStopSuspicious(playedSeconds: Double, minExpectedSeconds: Double)
}

struct MTTTSDurationWatchdog {
    static let hardCeilingSeconds: Double = 290.0
    static let runawayPaddingSeconds: Double = 10.0
    static let runawayMultiplier: Double = 3.0
    static let earlyStopRatio: Double = 0.4
    static let earlyStopMinUsualSeconds: Double = 2.0

    /// Estimate natural spoken duration (seconds) across Latin + CJK text at `rate`.
    static func estimateUsualSeconds(for text: String, rate: Double = 1.0) -> Double {
        let clampedRate = max(0.5, min(2.5, rate))
        var cjkCount = 0
        var latinWords = 0
        var inWord = false

        for scalar in text.unicodeScalars {
            let v = scalar.value
            let isCJK =
                (0x4E00...0x9FFF).contains(v) ||
                (0x3400...0x4DBF).contains(v) ||
                (0x3040...0x30FF).contains(v) ||
                (0xAC00...0xD7AF).contains(v)
            if isCJK {
                if inWord { latinWords += 1; inWord = false }
                cjkCount += 1
            } else if CharacterSet.alphanumerics.contains(scalar) {
                inWord = true
            } else if inWord {
                latinWords += 1
                inWord = false
            }
        }
        if inWord { latinWords += 1 }

        let rawSeconds = (Double(cjkCount) / 4.2) + (Double(latinWords) / 2.5)
        return max(1.0, rawSeconds / clampedRate)
    }

    static func maxAllowedSeconds(usualSeconds: Double) -> Double {
        min(runawayPaddingSeconds + runawayMultiplier * max(1.0, usualSeconds), hardCeilingSeconds)
    }

    /// Evaluate streaming or in-flight playback duration against runaway cap.
    static func checkInFlight(elapsedSeconds: Double, usualSeconds: Double) -> MTTTSWatchdogVerdict {
        let cap = maxAllowedSeconds(usualSeconds: usualSeconds)
        if elapsedSeconds > cap {
            return .runawayAbort(elapsedSeconds: elapsedSeconds, maxSeconds: cap)
        }
        return .healthy
    }

    /// Evaluate completed audio duration against both runaway cap and early-stop floor.
    static func checkCompletion(playedSeconds: Double, usualSeconds: Double) -> MTTTSWatchdogVerdict {
        let cap = maxAllowedSeconds(usualSeconds: usualSeconds)
        if playedSeconds > cap {
            return .runawayAbort(elapsedSeconds: playedSeconds, maxSeconds: cap)
        }
        if usualSeconds >= earlyStopMinUsualSeconds {
            let floor = usualSeconds * earlyStopRatio
            if playedSeconds < floor {
                return .earlyStopSuspicious(playedSeconds: playedSeconds, minExpectedSeconds: floor)
            }
        }
        return .healthy
    }
}

// MARK: - 2. Sentence-Boundary Resume Planner & Receipt Tracker

struct MTTTSSentenceResumePlanner {
    private static let terminators: Set<Character> = [
        ".", "?", "!", "。", "？", "！", "؟", "۔", "।", "…"
    ]
    private static let abbreviations: Set<String> = [
        "mr.", "mrs.", "ms.", "dr.", "prof.", "sr.", "jr.", "st.",
        "vs.", "etc.", "e.g.", "i.e.", "u.s.", "u.k.", "no.", "fig."
    ]

    /// Split multilingual utterance into clean sentence units without splitting abbreviations.
    static func splitSentences(_ text: String) -> [String] {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return [] }

        var sentences: [String] = []
        var current = ""
        let chars = Array(trimmed)
        var i = 0
        while i < chars.count {
            let ch = chars[i]
            current.append(ch)
            if terminators.contains(ch) {
                var isAbbrev = false
                if ch == "." {
                    let lastTok = current
                        .split(whereSeparator: { $0.isWhitespace })
                        .last
                        .map { String($0).lowercased() } ?? ""
                    if abbreviations.contains(lastTok) {
                        isAbbrev = true
                    }
                    // Guard decimal numbers like 3.14
                    if i > 0 && i + 1 < chars.count && chars[i - 1].isNumber && chars[i + 1].isNumber {
                        isAbbrev = true
                    }
                }
                if !isAbbrev {
                    let s = current.trimmingCharacters(in: .whitespacesAndNewlines)
                    if !s.isEmpty { sentences.append(s) }
                    current = ""
                }
            }
            i += 1
        }
        let tail = current.trimmingCharacters(in: .whitespacesAndNewlines)
        if !tail.isEmpty { sentences.append(tail) }
        return sentences
    }

    /// Compute remaining unplayed text starting at a clean sentence boundary after an
    /// early stop or fallback switch.
    static func remainingText(
        fullText: String,
        completedSentenceCount: Int? = nil,
        playedSeconds: Double = 0,
        usualSeconds: Double = 0
    ) -> String {
        let sentences = splitSentences(fullText)
        guard !sentences.isEmpty else { return "" }

        if let done = completedSentenceCount {
            let start = max(0, min(done, sentences.count))
            return sentences[start...].joined(separator: " ")
        }

        guard playedSeconds > 0, usualSeconds > 0 else {
            return sentences.joined(separator: " ")
        }

        // Map played fraction to sentence boundaries weighted by sentence length.
        let weights = sentences.map { max(1, $0.count) }
        let totalWeight = Double(weights.reduce(0, +))
        let playedFraction = max(0.0, min(1.0, playedSeconds / usualSeconds))
        let targetWeight = playedFraction * totalWeight

        var acc = 0.0
        var resumeIdx = 0
        for (idx, w) in weights.enumerated() {
            let nextAcc = acc + Double(w)
            // Only skip a sentence when at least 85% of it has been heard.
            if targetWeight >= acc + Double(w) * 0.85 {
                resumeIdx = idx + 1
            } else {
                break
            }
            acc = nextAcc
        }
        if resumeIdx >= sentences.count { return "" }
        return sentences[resumeIdx...].joined(separator: " ")
    }
}

final class MTTTSPlaybackReceiptTracker {
    private(set) var fullText: String = ""
    private(set) var sentences: [String] = []
    private(set) var completedSentences: Int = 0
    private(set) var playedSeconds: Double = 0
    private(set) var usualSeconds: Double = 1.0

    func begin(text: String, rate: Double = 1.0) {
        fullText = text
        sentences = MTTTSSentenceResumePlanner.splitSentences(text)
        completedSentences = 0
        playedSeconds = 0
        usualSeconds = MTTTSDurationWatchdog.estimateUsualSeconds(for: text, rate: rate)
    }

    func recordProgress(playedSeconds: Double, completedSentences: Int? = nil) -> MTTTSWatchdogVerdict {
        self.playedSeconds = max(0, playedSeconds)
        if let done = completedSentences {
            self.completedSentences = max(self.completedSentences, min(done, sentences.count))
        }
        return MTTTSDurationWatchdog.checkInFlight(elapsedSeconds: self.playedSeconds, usualSeconds: usualSeconds)
    }

    func recordCompletion(playedSeconds: Double) -> MTTTSWatchdogVerdict {
        self.playedSeconds = max(0, playedSeconds)
        let verdict = MTTTSDurationWatchdog.checkCompletion(playedSeconds: self.playedSeconds, usualSeconds: usualSeconds)
        if verdict == .healthy {
            completedSentences = sentences.count
        }
        return verdict
    }

    func resumeTailForFallback() -> String {
        if completedSentences > 0 {
            return MTTTSSentenceResumePlanner.remainingText(
                fullText: fullText,
                completedSentenceCount: completedSentences
            )
        }
        return MTTTSSentenceResumePlanner.remainingText(
            fullText: fullText,
            playedSeconds: playedSeconds,
            usualSeconds: usualSeconds
        )
    }
}

// MARK: - 3. Live-Gated Original Audio Ducking Policy

struct MTOriginalAudioDuckingPolicy {
    let fullVolume: Double
    let duckedVolume: Double
    let releaseHoldMs: Int64

    private(set) var ttsActive: Bool = false
    private(set) var liveAudioConfirmed: Bool = false
    private(set) var lastNaturalEndMs: Int64?

    init(fullVolume: Double = 1.0, duckedVolume: Double = 0.22, releaseHoldMs: Int64 = 350) {
        self.fullVolume = fullVolume
        self.duckedVolume = max(0.05, min(1.0, duckedVolume))
        self.releaseHoldMs = max(0, releaseHoldMs)
    }

    /// Synthesis queued or started, but real audio frames have not yet arrived.
    /// Invariant: volume MUST remain at fullVolume until live audio is confirmed.
    mutating func onTTSRequested() {
        ttsActive = true
        liveAudioConfirmed = false
        lastNaturalEndMs = nil
    }

    /// Real non-silent TTS audio frame confirmed on output device.
    mutating func onLiveAudioFrame() {
        if ttsActive {
            liveAudioConfirmed = true
            lastNaturalEndMs = nil
        }
    }

    /// Natural playback end: keep smooth brief release hold only if live audio actually played.
    mutating func onNaturalFinish(nowMs: Int64) {
        let wasLive = liveAudioConfirmed
        ttsActive = false
        liveAudioConfirmed = false
        lastNaturalEndMs = wasLive ? nowMs : nil
    }

    /// Abort, stall, watchdog trip, error, or mute: snap immediately back to fullVolume (0 hold).
    mutating func onAbortOrError() {
        ttsActive = false
        liveAudioConfirmed = false
        lastNaturalEndMs = nil
    }

    func targetVolume(nowMs: Int64) -> Double {
        if ttsActive && liveAudioConfirmed {
            return duckedVolume
        }
        if let endMs = lastNaturalEndMs, (nowMs - endMs) < releaseHoldMs {
            return duckedVolume
        }
        return fullVolume
    }
}
