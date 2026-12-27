// app/native/echo-turn-guard.swift — BEL-569: Native App loudspeaker text-level
// acoustic echo filter + real-speech barge-in arbitrator + 0.8s/1.5s multilingual
// semantic turn committer (with 500ms settle / 2500ms burst cap / >600 char force
// split / 4s `continues` context carryover).
//
// Strictly native App only (pasted into ViewController.swift by sync-app-assets.js).
// Zero external dependencies (Foundation only), zero user-facing copy, zero models.

import Foundation

// MARK: - 1. Multilingual Text-Level Loudspeaker Echo & Barge-In Arbitrator

enum MTEchoDecision: Equatable {
    /// Normal transcript accepted (no active TTS echo conflict).
    case accept
    /// Real human speech sustained >= 600ms with low overlap (< 2/3) while TTS plays:
    /// interrupt active TTS immediately and accept user speech.
    case bargeIn(overlap: Double)
    /// Transcript matches active/recent loudspeaker TTS output (>= 2/3 token overlap):
    /// drop silently to prevent acoustic feedback loops.
    case dropEcho(overlap: Double)
    /// Short transient bleed (< 600ms) while TTS is actively speaking: suppress false barge-in.
    case suppressTransient(overlap: Double)
}

struct MTSpeechEchoRecord {
    let text: String
    let tokens: [String]
    let tokenSet: Set<String>
    let startedAtMs: Int64
    var endedAtMs: Int64?
}

final class MTSpeechEchoFilter {
    let minBargeInSustainedMs: Int64
    let echoOverlapThreshold: Double
    let tailWindowMs: Int64
    let maxHistory: Int

    private var records: [MTSpeechEchoRecord] = []
    private(set) var droppedEchoCount: Int = 0
    private(set) var bargeInCount: Int = 0

    init(
        minBargeInSustainedMs: Int64 = 600,
        echoOverlapThreshold: Double = 2.0 / 3.0,
        tailWindowMs: Int64 = 2500,
        maxHistory: Int = 12
    ) {
        self.minBargeInSustainedMs = minBargeInSustainedMs
        self.echoOverlapThreshold = echoOverlapThreshold
        self.tailWindowMs = tailWindowMs
        self.maxHistory = maxHistory
    }

    /// Multilingual tokenizer: CJK characters emit 1 token each; Latin/Cyrillic/Arabic/etc.
    /// sequences emit lowercased word tokens; punctuation and whitespace are stripped.
    static func tokenize(_ text: String) -> [String] {
        var out: [String] = []
        var currentWord = ""

        func flushWord() {
            if !currentWord.isEmpty {
                out.append(currentWord)
                currentWord = ""
            }
        }

        for scalar in text.lowercased().unicodeScalars {
            let v = scalar.value
            let isCJK =
                (0x4E00...0x9FFF).contains(v) ||
                (0x3400...0x4DBF).contains(v) ||
                (0x3040...0x30FF).contains(v) ||
                (0xAC00...0xD7AF).contains(v) ||
                (0xF900...0xFAFF).contains(v)
            if isCJK {
                flushWord()
                out.append(String(scalar))
            } else if CharacterSet.alphanumerics.contains(scalar) {
                currentWord.unicodeScalars.append(scalar)
            } else {
                flushWord()
            }
        }
        flushWord()
        return out
    }

    func noteTTSStarted(text: String, nowMs: Int64) {
        prune(nowMs: nowMs)
        let toks = Self.tokenize(text)
        guard !toks.isEmpty else { return }
        records.append(MTSpeechEchoRecord(
            text: text,
            tokens: toks,
            tokenSet: Set(toks),
            startedAtMs: nowMs,
            endedAtMs: nil
        ))
        if records.count > maxHistory {
            records.removeFirst(records.count - maxHistory)
        }
    }

    func noteTTSFinished(nowMs: Int64) {
        for idx in stride(from: records.count - 1, through: 0, by: -1) {
            if records[idx].endedAtMs == nil {
                records[idx].endedAtMs = nowMs
                break
            }
        }
    }

    func clearAll() {
        records.removeAll()
    }

    var isTTSActive: Bool {
        records.contains { $0.endedAtMs == nil }
    }

    func evaluate(transcript: String, sustainedSpeechMs: Int64, nowMs: Int64) -> MTEchoDecision {
        prune(nowMs: nowMs)
        let candidate = Self.tokenize(transcript)
        let activeNow = isTTSActive
        let relevant = records.filter { rec in
            if rec.endedAtMs == nil { return true }
            return nowMs - (rec.endedAtMs ?? nowMs) <= tailWindowMs
        }
        guard !relevant.isEmpty else { return .accept }
        guard !candidate.isEmpty else {
            return activeNow ? .suppressTransient(overlap: 0) : .accept
        }

        var maxOverlap = 0.0
        for rec in relevant {
            var hits = 0
            for tok in candidate where rec.tokenSet.contains(tok) {
                hits += 1
            }
            let ratio = Double(hits) / Double(candidate.count)
            if ratio > maxOverlap { maxOverlap = ratio }
        }

        // High token overlap (>= 2/3) with active or recent loudspeaker TTS is self-echo,
        // regardless of sustained duration.
        if maxOverlap >= echoOverlapThreshold {
            droppedEchoCount += 1
            return .dropEcho(overlap: maxOverlap)
        }

        if activeNow {
            if sustainedSpeechMs >= minBargeInSustainedMs {
                bargeInCount += 1
                noteTTSFinished(nowMs: nowMs)
                return .bargeIn(overlap: maxOverlap)
            }
            return .suppressTransient(overlap: maxOverlap)
        }

        return .accept
    }

    private func prune(nowMs: Int64) {
        records.removeAll { rec in
            guard let ended = rec.endedAtMs else { return false }
            return nowMs - ended > tailWindowMs * 4
        }
    }
}

// MARK: - 2. 0.8s / 1.5s Multilingual Semantic Turn Committer

enum MTTurnCommitReason: String, Equatable {
    case punctuatedSilence = "punctuated_silence"
    case unpunctuatedSilence = "unpunctuated_silence"
    case burstCap = "burst_cap"
    case forceLengthSplit = "force_length_split"
    case explicitFlush = "explicit_flush"
}

struct MTCommittedTurn: Equatable {
    let speakerId: String
    let text: String
    let committedAtMs: Int64
    let reason: MTTurnCommitReason
    let continues: Bool
    let priorContext: String?
}

final class MTSemanticTurnCommitter {
    let punctuatedSilenceMs: Int64
    let unpunctuatedSilenceMs: Int64
    let settleWindowMs: Int64
    let maxBurstWaitMs: Int64
    let maxBufferChars: Int
    let continuesWindowMs: Int64

    private static let terminalPunctuation: Set<Character> = [
        ".", "?", "!", "。", "？", "！", "؟", "۔", "।", "…"
    ]
    private static let abbreviations: Set<String> = [
        "mr.", "mrs.", "ms.", "dr.", "prof.", "sr.", "jr.", "st.",
        "vs.", "etc.", "e.g.", "i.e.", "u.s.", "u.k.", "no.", "fig."
    ]
    private static let splitBoundaries: Set<Character> = [
        ".", "?", "!", "。", "？", "！", "؟", "，", ",", ";", "；", "、", " "
    ]

    private var activeSpeaker: String = ""
    private var buffer: String = ""
    private var burstStartMs: Int64?
    private var lastUpdateMs: Int64?

    private var lastCommitSpeaker: String = ""
    private var lastCommitAtMs: Int64?
    private var lastCommitText: String = ""

    init(
        punctuatedSilenceMs: Int64 = 800,
        unpunctuatedSilenceMs: Int64 = 1500,
        settleWindowMs: Int64 = 500,
        maxBurstWaitMs: Int64 = 2500,
        maxBufferChars: Int = 600,
        continuesWindowMs: Int64 = 4000
    ) {
        self.punctuatedSilenceMs = punctuatedSilenceMs
        self.unpunctuatedSilenceMs = unpunctuatedSilenceMs
        self.settleWindowMs = settleWindowMs
        self.maxBurstWaitMs = maxBurstWaitMs
        self.maxBufferChars = maxBufferChars
        self.continuesWindowMs = continuesWindowMs
    }

    static func endsWithSentencePunctuation(_ raw: String) -> Bool {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let last = trimmed.last, terminalPunctuation.contains(last) else {
            return false
        }
        // Guard against common Latin abbreviations like "Dr." or "e.g."
        if last == "." {
            let lastToken = trimmed
                .split(whereSeparator: { $0.isWhitespace })
                .last
                .map { String($0).lowercased() } ?? ""
            if abbreviations.contains(lastToken) {
                return false
            }
        }
        return true
    }

    /// Feed incremental ASR transcript for a speaker. Returns any immediately committed turns
    /// (for example when speaker switches or buffer exceeds `maxBufferChars`).
    func ingest(speakerId: String, text: String, nowMs: Int64) -> [MTCommittedTurn] {
        let cleaned = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !cleaned.isEmpty else { return [] }

        var emitted: [MTCommittedTurn] = []
        if !buffer.isEmpty && speakerId != activeSpeaker {
            if let flushed = commitBuffer(reason: .explicitFlush, nowMs: nowMs) {
                emitted.append(flushed)
            }
        }

        if buffer.isEmpty {
            activeSpeaker = speakerId
            burstStartMs = nowMs
            buffer = cleaned
        } else {
            // Merge incremental revision or append new clause cleanly.
            if cleaned.hasPrefix(buffer) {
                buffer = cleaned
            } else {
                let needsSpace = needsInterWordSpace(lhs: buffer, rhs: cleaned)
                buffer = needsSpace ? "\(buffer) \(cleaned)" : "\(buffer)\(cleaned)"
            }
        }
        lastUpdateMs = nowMs

        while buffer.count > maxBufferChars {
            emitted.append(forceSplitHead(nowMs: nowMs))
        }
        return emitted
    }

    /// Poll silence/settle/cap timers at `nowMs`.
    func tick(nowMs: Int64) -> MTCommittedTurn? {
        guard !buffer.isEmpty, let lastUpd = lastUpdateMs, let startMs = burstStartMs else {
            return nil
        }
        let silenceMs = nowMs - lastUpd
        let burstAgeMs = nowMs - startMs
        let hasPunct = Self.endsWithSentencePunctuation(buffer)

        // Enforce 500ms settle floor unless the 2500ms burst cap is hit.
        if burstAgeMs >= maxBurstWaitMs && silenceMs >= settleWindowMs {
            return commitBuffer(reason: .burstCap, nowMs: nowMs)
        }
        if burstAgeMs >= maxBurstWaitMs + settleWindowMs {
            return commitBuffer(reason: .burstCap, nowMs: nowMs)
        }

        let targetSilence = hasPunct ? punctuatedSilenceMs : unpunctuatedSilenceMs
        let effectiveWait = max(settleWindowMs, targetSilence)
        if silenceMs >= effectiveWait {
            return commitBuffer(
                reason: hasPunct ? .punctuatedSilence : .unpunctuatedSilence,
                nowMs: nowMs
            )
        }
        return nil
    }

    func flush(nowMs: Int64) -> MTCommittedTurn? {
        commitBuffer(reason: .explicitFlush, nowMs: nowMs)
    }

    var pendingBuffer: String { buffer }

    private func forceSplitHead(nowMs: Int64) -> MTCommittedTurn {
        let chars = Array(buffer)
        let target = min(maxBufferChars, chars.count)
        let minSplit = max(1, target / 2)
        var splitAt = target
        for idx in stride(from: target - 1, through: minSplit, by: -1) {
            if Self.splitBoundaries.contains(chars[idx]) {
                splitAt = idx + 1
                break
            }
        }
        let head = String(chars[0..<splitAt]).trimmingCharacters(in: .whitespacesAndNewlines)
        let tail = String(chars[splitAt..<chars.count]).trimmingCharacters(in: .whitespacesAndNewlines)
        let turn = buildCommit(speakerId: activeSpeaker, text: head, reason: .forceLengthSplit, nowMs: nowMs)
        buffer = tail
        burstStartMs = tail.isEmpty ? nil : nowMs
        lastUpdateMs = tail.isEmpty ? nil : nowMs
        return turn
    }

    private func commitBuffer(reason: MTTurnCommitReason, nowMs: Int64) -> MTCommittedTurn? {
        let text = buffer.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else {
            buffer = ""
            burstStartMs = nil
            lastUpdateMs = nil
            return nil
        }
        let turn = buildCommit(speakerId: activeSpeaker, text: text, reason: reason, nowMs: nowMs)
        buffer = ""
        burstStartMs = nil
        lastUpdateMs = nil
        return turn
    }

    private func buildCommit(
        speakerId: String,
        text: String,
        reason: MTTurnCommitReason,
        nowMs: Int64
    ) -> MTCommittedTurn {
        let continues: Bool
        let priorContext: String?
        if let prevAt = lastCommitAtMs,
           lastCommitSpeaker == speakerId,
           (nowMs - prevAt) <= continuesWindowMs {
            continues = true
            priorContext = lastCommitText
        } else {
            continues = false
            priorContext = nil
        }
        lastCommitSpeaker = speakerId
        lastCommitAtMs = nowMs
        lastCommitText = text
        return MTCommittedTurn(
            speakerId: speakerId,
            text: text,
            committedAtMs: nowMs,
            reason: reason,
            continues: continues,
            priorContext: priorContext
        )
    }

    private func needsInterWordSpace(lhs: String, rhs: String) -> Bool {
        guard let a = lhs.unicodeScalars.last, let b = rhs.unicodeScalars.first else { return false }
        let aAscii = a.isASCII && CharacterSet.alphanumerics.contains(a)
        let bAscii = b.isASCII && CharacterSet.alphanumerics.contains(b)
        return aAscii && bAscii
    }
}
