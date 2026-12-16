// eval/bench/runners/sa-batch-mac.swift — Non-interactive macOS 26+ Apple SpeechAnalyzer batch runner for BM-Model M3 (BEL-393).
//
// Uses the exact SpeechTranscriber configuration from app/native/speech-bridge.swift &
// eval/baselines/asr/product-asr-mac.swift (finalizeAndFinish(through: lastValidSample),
// per-range SegmentText concatenation) while supporting all Apple-supported target locales,
// honestly marking unsupported locales (e.g. th-TH) and recording per-item latency, RTF,
// timed final segments (for >10m long-audio drift), and process peak RSS (MB).
import Foundation
import AVFoundation
import CoreMedia
import Speech
import Darwin

struct CorpusItem: Decodable {
    let id: String
    let bucket: String
    let lang: String
    let locale: String
    let wavRel: String
    let durationSec: Double
}

struct CorpusManifest: Decodable {
    let items: [CorpusItem]
}

final class SegmentCollector {
    struct Piece {
        let start: Double
        let end: Double
        var text: String
        var conf: Double
        var alts: [String]
    }
    struct StreamEvent {
        let isFinal: Bool
        let text: String
        let start: Double
        let end: Double
        let wallMs: Double
        let fedAudioSec: Double
        let conf: Double
        let alts: [String]
    }
    private var pieces: [Piece] = []
    private var events: [StreamEvent] = []
    private let recordEvents: Bool
    private let dedupFinals: Bool
    private var lastFinal: (t0: Int, t1: Int, norm: String, atMs: Double)? = nil
    private(set) var nativeDedupDropped: Int = 0

    init(recordEvents: Bool = false, dedupFinals: Bool = false) {
        self.recordEvents = recordEvents
        self.dedupFinals = dedupFinals
    }

    func note(
        isFinal: Bool,
        text: String,
        start: Double,
        end: Double,
        wallMs: Double,
        fedAudioSec: Double,
        conf: Double,
        alts: [String]
    ) {
        if isFinal && dedupFinals {
            let t0 = Int(start * 1000.0)
            let t1 = Int(end * 1000.0)
            let norm = text.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
            if !norm.isEmpty {
                let prev = lastFinal
                let sameText = (prev?.norm == norm)
                let bothTs = (t1 > t0) && ((prev?.t1 ?? 0) > (prev?.t0 ?? 0))
                let tsClose = bothTs && t0 <= (prev?.t1 ?? 0) + 500
                let clearlyLater = bothTs && t0 >= (prev?.t1 ?? 0) + 1000
                let recentLong = sameText && prev != nil && (wallMs - prev!.atMs) <= 2500.0 && norm.count >= 8 && !clearlyLater
                let isDup = sameText && (tsClose || recentLong)
                if !isDup { lastFinal = (t0, t1, norm, wallMs) }
                if isDup {
                    nativeDedupDropped += 1
                    return
                }
            }
        }
        if recordEvents {
            events.append(StreamEvent(
                isFinal: isFinal,
                text: text,
                start: start,
                end: end,
                wallMs: (wallMs * 100.0).rounded() / 100.0,
                fedAudioSec: (fedAudioSec * 1000.0).rounded() / 1000.0,
                conf: (conf * 10000.0).rounded() / 10000.0,
                alts: alts))
        }
        guard isFinal else { return }
        if let idx = pieces.firstIndex(where: { $0.start == start && $0.end == end }) {
            pieces[idx].text = text
            pieces[idx].conf = conf
            pieces[idx].alts = alts
        } else {
            pieces.append(Piece(start: start, end: end, text: text, conf: conf, alts: alts))
        }
    }
    var fullText: String { pieces.map(\.text).joined() }
    var records: [[String: Any]] {
        pieces.map { [
            "start": ($0.start * 1000.0).rounded() / 1000.0,
            "end": ($0.end * 1000.0).rounded() / 1000.0,
            "text": $0.text,
            "conf": ($0.conf * 10000.0).rounded() / 10000.0,
            "alts": $0.alts,
        ] }
    }
    var eventRecords: [[String: Any]] {
        events.map { [
            "isFinal": $0.isFinal,
            "text": $0.text,
            "start": ($0.start * 1000.0).rounded() / 1000.0,
            "end": ($0.end * 1000.0).rounded() / 1000.0,
            "wallMs": $0.wallMs,
            "fedAudioSec": $0.fedAudioSec,
            "conf": $0.conf,
            "alts": $0.alts,
        ] }
    }
}

final class FedAudioClock {
    private let lock = NSLock()
    private var sec: Double = 0
    func set(_ v: Double) {
        lock.lock()
        sec = v
        lock.unlock()
    }
    func get() -> Double {
        lock.lock()
        let v = sec
        lock.unlock()
        return v
    }
}

func bufferRms(_ buffer: AVAudioPCMBuffer) -> Double {
    let n = Int(buffer.frameLength)
    guard n > 0 else { return 0 }
    if let ch = buffer.floatChannelData?[0] {
        var acc = 0.0
        for i in 0..<n {
            let v = Double(ch[i])
            acc += v * v
        }
        return sqrt(acc / Double(n))
    }
    if let ch = buffer.int16ChannelData?[0] {
        var acc = 0.0
        for i in 0..<n {
            let v = Double(ch[i]) / 32768.0
            acc += v * v
        }
        return sqrt(acc / Double(n))
    }
    return 0
}

func peakRssMb() -> Double {
    var ru = rusage()
    if getrusage(RUSAGE_SELF, &ru) == 0 {
        return (Double(ru.ru_maxrss) / (1024.0 * 1024.0) * 100.0).rounded() / 100.0
    }
    return 0
}

func isNilObjCError(_ error: Error) -> Bool {
    let ns = error as NSError
    return ns.domain == "Foundation._GenericObjCError" && ns.code == 0 && String(describing: error) == "nilError"
}

@available(macOS 26.0, *)
enum SABatchRunner {
    static func speechModule(_ locale: Locale) -> SpeechTranscriber {
        SpeechTranscriber(
            locale: locale,
            transcriptionOptions: [],
            reportingOptions: [.volatileResults, .fastResults, .alternativeTranscriptions],
            attributeOptions: [.audioTimeRange, .transcriptionConfidence])
    }

    static func statusName(_ st: AssetInventory.Status) -> String {
        switch st {
        case .installed: return "installed"
        case .supported: return "supported"
        case .unsupported: return "unsupported"
        case .downloading: return "downloading"
        default: return "unknown"
        }
    }

    static func primaryLocaleId(_ raw: String) -> String {
        return raw.split(separator: ",").first.map(String.init) ?? raw
    }

    static func prepareLocale(_ localeId: String) async -> (installed: Bool, status: String, detail: String) {
        let locale = Locale(identifier: localeId)
        let mod = speechModule(locale)
        let before = await AssetInventory.status(forModules: [mod])
        if before == .installed { return (true, "installed", "") }
        if before != .supported {
            return (false, statusName(before), "Apple SpeechTranscriber locale \(localeId) status=\(statusName(before))")
        }
        do {
            if let req = try await AssetInventory.assetInstallationRequest(supporting: [mod]) {
                try await req.downloadAndInstall()
            }
            let after = await AssetInventory.status(forModules: [mod])
            return (after == .installed, statusName(after), after == .installed ? "" : "post-request status=\(statusName(after))")
        } catch {
            return (false, "install-error", String(describing: error))
        }
    }

    struct TranscribeOutput {
        let text: String
        let segments: [[String: Any]]
        let events: [[String: Any]]
        let finalizeStats: [String: Any]
    }

    static func transcribeFile(
        url: URL,
        localeId: String,
        includeEvents: Bool = false,
        streamBridge: Bool = false,
        paceMs: UInt64 = 0,
        trailSilenceMs: UInt64 = 0
    ) async throws -> TranscribeOutput {
        let locale = Locale(identifier: localeId)
        let file = try AVAudioFile(forReading: url)
        let speech = speechModule(locale)
        let module: any SpeechModule = speech
        guard let fmt = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [module]) else {
            throw NSError(domain: "sa-batch", code: 2, userInfo: [NSLocalizedDescriptionKey: "bestAvailableAudioFormat nil"])
        }
        let (stream, cont) = AsyncStream<AnalyzerInput>.makeStream()
        let analyzer = SpeechAnalyzer(
            inputSequence: stream,
            modules: [module],
            options: nil,
            analysisContext: AnalysisContext(),
            volatileRangeChangedHandler: nil)
        try await analyzer.prepareToAnalyze(in: fmt)

        let tStart = DispatchTime.now().uptimeNanoseconds
        let fedClock = FedAudioClock()

        let reader: Task<(String, [[String: Any]], [[String: Any]], Int), Error> = Task {
            let collector = SegmentCollector(recordEvents: includeEvents, dedupFinals: streamBridge)
            for try await result in speech.results {
                var n = 0
                var sum = 0.0
                for run in result.text.runs {
                    if let c = run.transcriptionConfidence {
                        sum += c
                        n += 1
                    }
                }
                let conf = n > 0 ? sum / Double(n) : -1.0
                let alts: [String] = result.isFinal
                    ? Array(result.alternatives.dropFirst().prefix(3).map { String($0.characters) })
                    : []
                let wallMs = Double(DispatchTime.now().uptimeNanoseconds - tStart) / 1_000_000.0
                collector.note(
                    isFinal: result.isFinal,
                    text: String(result.text.characters),
                    start: result.range.start.seconds,
                    end: result.range.end.seconds,
                    wallMs: wallMs,
                    fedAudioSec: fedClock.get(),
                    conf: conf,
                    alts: alts)
            }
            return (collector.fullText, collector.records, collector.eventRecords, collector.nativeDedupDropped)
        }

        guard let converter = AVAudioConverter(from: file.processingFormat, to: fmt) else {
            cont.finish()
            throw NSError(domain: "sa-batch", code: 4, userInfo: [NSLocalizedDescriptionKey: "converter nil"])
        }
        let chunkFrames: AVAudioFrameCount = streamBridge
            ? max(256, AVAudioFrameCount(file.processingFormat.sampleRate * 0.1))
            : 8192
        guard let inBuf = AVAudioPCMBuffer(pcmFormat: file.processingFormat, frameCapacity: chunkFrames) else {
            cont.finish()
            throw NSError(domain: "sa-batch", code: 5, userInfo: [NSLocalizedDescriptionKey: "inBuf nil"])
        }

        var fed: Int64 = 0
        // Exact production speech-bridge.swift:415-416,1394-1399,1681-1701 finalization state machine
        let vadLevel: Double = 0.012
        let vadMs: Double = 400.0
        let pauseCutMs: Double = 150.0
        let maxUtterMs: Double = 5000.0
        var quietFrames: Int64 = 0
        var utterMs: Double = 0
        var spokeSinceFinalize = false
        var pauseFed: Int64 = 0
        var utterStartFed: Int64 = 0
        var lastFinalizedCut: Int64 = 0
        var finalizeTasks: [Task<Void, Never>] = []
        var finalizeByPauseCount = 0
        var finalizeByMaxUtterCount = 0
        var chunksTotal = 0
        var chunksAboveVad = 0
        var speechOnsetSec: Double? = nil

        readLoop: while true {
            if file.framePosition >= file.length { break }
            do {
                try file.read(into: inBuf)
            } catch {
                if file.framePosition >= file.length && isNilObjCError(error) { break }
                cont.finish()
                throw error
            }
            if inBuf.frameLength == 0 { break }
            let chunkRms = streamBridge ? bufferRms(inBuf) : 0
            let chunkInFrames = Int64(inBuf.frameLength)
            let chunkSr = file.processingFormat.sampleRate
            let cap = AVAudioFrameCount(Double(inBuf.frameLength) * fmt.sampleRate / chunkSr) + 16
            guard let out = AVAudioPCMBuffer(pcmFormat: fmt, frameCapacity: cap) else {
                cont.finish()
                throw NSError(domain: "sa-batch", code: 5, userInfo: [NSLocalizedDescriptionKey: "outBuf nil"])
            }
            var consumed = false
            var convErr: NSError?
            let st = converter.convert(to: out, error: &convErr) { _, status in
                if consumed { status.pointee = .noDataNow; return nil }
                consumed = true
                status.pointee = .haveData
                return inBuf
            }
            if let convErr { cont.finish(); throw convErr }
            if out.frameLength > 0 {
                let start = fed
                let frames = Int64(out.frameLength)
                cont.yield(AnalyzerInput(buffer: out, bufferStartTime: CMTime(value: start, timescale: CMTimeScale(fmt.sampleRate))))
                fed += frames
                let fedSec = Double(fed) / fmt.sampleRate
                fedClock.set(fedSec)

                if streamBridge {
                    chunksTotal += 1
                    if speechOnsetSec == nil && chunkRms >= 0.004 {
                        speechOnsetSec = Double(start) / fmt.sampleRate
                    }
                    utterMs += Double(chunkInFrames) / chunkSr * 1000.0
                    if chunkRms > vadLevel {
                        chunksAboveVad += 1
                        quietFrames = 0
                        spokeSinceFinalize = true
                    } else {
                        quietFrames += chunkInFrames
                    }
                    let quietMs = Double(quietFrames) / chunkSr * 1000.0
                    if quietMs >= pauseCutMs { pauseFed = fed }
                    let byPause = quietMs >= vadMs
                    if spokeSinceFinalize && (byPause || utterMs >= maxUtterMs) {
                        spokeSinceFinalize = false
                        quietFrames = 0
                        utterMs = 0
                        if byPause { finalizeByPauseCount += 1 } else { finalizeByMaxUtterCount += 1 }
                        let rawCut = byPause ? fed : (pauseFed > utterStartFed ? pauseFed : fed)
                        let cut = max(1, min(rawCut, fed - 1))
                        utterStartFed = cut
                        if cut > lastFinalizedCut {
                            lastFinalizedCut = cut
                            let through = CMTime(value: cut, timescale: CMTimeScale(fmt.sampleRate))
                            finalizeTasks.append(Task { try? await analyzer.finalize(through: through) })
                        }
                    }
                    if paceMs > 0 {
                        try? await Task.sleep(nanoseconds: paceMs * 1_000_000)
                    }
                }
            }
            if st == .endOfStream { break readLoop }
            if st == .error {
                cont.finish()
                throw NSError(domain: "sa-batch", code: 6, userInfo: [NSLocalizedDescriptionKey: "converter error"])
            }
        }
        // Optional trailing silence (e.g. 1500ms) after clip end so mid-stream SA decoding
        // settles naturally like live speech without altering the RMS-verified WAV file.
        // Excluded from chunksTotal/chunksAboveVadPct so VAD stats reflect exact clip audio.
        if streamBridge && trailSilenceMs > 0 {
            let trailStepFrames = AVAudioFrameCount(fmt.sampleRate * 0.1)
            let steps = Int((trailSilenceMs + 99) / 100)
            for _ in 0..<steps {
                guard let zBuf = AVAudioPCMBuffer(pcmFormat: fmt, frameCapacity: trailStepFrames) else { break }
                zBuf.frameLength = trailStepFrames
                let nCh = Int(fmt.channelCount)
                let nFr = Int(trailStepFrames)
                if let fch = zBuf.floatChannelData {
                    for c in 0..<nCh { memset(fch[c], 0, nFr * MemoryLayout<Float>.size) }
                } else if let ich = zBuf.int16ChannelData {
                    for c in 0..<nCh { memset(ich[c], 0, nFr * MemoryLayout<Int16>.size) }
                } else if let i32 = zBuf.int32ChannelData {
                    for c in 0..<nCh { memset(i32[c], 0, nFr * MemoryLayout<Int32>.size) }
                }
                let start = fed
                cont.yield(AnalyzerInput(buffer: zBuf, bufferStartTime: CMTime(value: start, timescale: CMTimeScale(fmt.sampleRate))))
                fed += Int64(trailStepFrames)
                fedClock.set(Double(fed) / fmt.sampleRate)
                quietFrames += Int64(file.processingFormat.sampleRate * 0.1)
                let quietMs = Double(quietFrames) / file.processingFormat.sampleRate * 1000.0
                if quietMs >= pauseCutMs { pauseFed = fed }
                if spokeSinceFinalize && quietMs >= vadMs {
                    spokeSinceFinalize = false
                    quietFrames = 0
                    utterMs = 0
                    let cut = max(1, min(fed - 1, fed))
                    utterStartFed = cut
                    if cut > lastFinalizedCut {
                        lastFinalizedCut = cut
                        let through = CMTime(value: cut, timescale: CMTimeScale(fmt.sampleRate))
                        finalizeTasks.append(Task { try? await analyzer.finalize(through: through) })
                    }
                }
                if paceMs > 0 {
                    try? await Task.sleep(nanoseconds: paceMs * 1_000_000)
                }
            }
        }
        cont.finish()
        guard fed > 0 else {
            throw NSError(domain: "sa-batch", code: 8, userInfo: [NSLocalizedDescriptionKey: "zero frames fed"])
        }
        if streamBridge {
            // Drain or cancel mid-stream finalize tasks cleanly before final end-of-input flush
            for t in finalizeTasks { t.cancel() }
            try await analyzer.finalizeAndFinishThroughEndOfInput()
        } else {
            let through = CMTime(value: fed - 1, timescale: CMTimeScale(fmt.sampleRate))
            try await analyzer.finalizeAndFinish(through: through)
        }
        let (fullText, segments, events, nativeDedupDropped) = try await reader.value
        let finalizeStats: [String: Any] = [
            "streamBridge": streamBridge,
            "vadLevel": vadLevel,
            "vadMs": vadMs,
            "maxUtterMs": maxUtterMs,
            "finalizeByPauseCount": finalizeByPauseCount,
            "finalizeByMaxUtterCount": finalizeByMaxUtterCount,
            "chunksTotal": chunksTotal,
            "chunksAboveVadLevel": chunksAboveVad,
            "chunksAboveVadPct": chunksTotal > 0 ? ((Double(chunksAboveVad) / Double(chunksTotal)) * 10000.0).rounded() / 100.0 : 0,
            "speechOnsetSec": speechOnsetSec != nil ? ((speechOnsetSec! * 1000.0).rounded() / 1000.0) : NSNull(),
            "nativeDedupDropped": nativeDedupDropped,
        ]
        return TranscribeOutput(text: fullText, segments: segments, events: events, finalizeStats: finalizeStats)
    }

    static func run() async -> Int32 {
        let args = CommandLine.arguments
        guard let mIdx = args.firstIndex(of: "--manifest"), mIdx + 1 < args.count,
              let cIdx = args.firstIndex(of: "--corpus-dir"), cIdx + 1 < args.count,
              let oIdx = args.firstIndex(of: "--out"), oIdx + 1 < args.count else {
            fputs("usage: sa-batch-mac --manifest <MANIFEST.json> --corpus-dir <dir> --out <out.json> [--include-events] [--stream-bridge] [--pace-ms <N>]\n", stderr)
            return 2
        }
        let manifestURL = URL(fileURLWithPath: args[mIdx + 1])
        let corpusURL = URL(fileURLWithPath: args[cIdx + 1], isDirectory: true)
        let outURL = URL(fileURLWithPath: args[oIdx + 1])
        let includeEvents = args.contains("--include-events")
        let streamBridge = args.contains("--stream-bridge")
        var paceMs: UInt64 = 0
        if let pIdx = args.firstIndex(of: "--pace-ms"), pIdx + 1 < args.count, let v = UInt64(args[pIdx + 1]) {
            paceMs = v
        }
        var trailSilenceMs: UInt64 = 0
        if let tIdx = args.firstIndex(of: "--trail-silence-ms"), tIdx + 1 < args.count, let v = UInt64(args[tIdx + 1]) {
            trailSilenceMs = v
        }

        do {
            let manifest = try JSONDecoder().decode(CorpusManifest.self, from: Data(contentsOf: manifestURL))
            var uniqueLocales: [String] = []
            for item in manifest.items {
                let loc = primaryLocaleId(item.locale)
                if !uniqueLocales.contains(loc) { uniqueLocales.append(loc) }
            }

            var localeReadiness: [String: [String: Any]] = [:]
            var readySet: Set<String> = []
            for loc in uniqueLocales {
                let res = await prepareLocale(loc)
                localeReadiness[loc] = [
                    "installed": res.installed,
                    "status": res.status,
                    "detail": res.detail,
                ]
                if res.installed { readySet.insert(loc) }
            }

            var results: [[String: Any]] = []
            for item in manifest.items {
                let loc = primaryLocaleId(item.locale)
                if !readySet.contains(loc) {
                    results.append([
                        "id": item.id,
                        "bucket": item.bucket,
                        "locale": loc,
                        "status": "unsupported-locale",
                        "hypothesis": NSNull(),
                        "wallMs": 0,
                        "audioDurationSec": item.durationSec,
                        "rtf": NSNull(),
                        "error": localeReadiness[loc]?["detail"] as? String ?? "unsupported locale",
                    ])
                    continue
                }
                let wavURL = corpusURL.appendingPathComponent(item.wavRel)
                let t0 = DispatchTime.now().uptimeNanoseconds
                if streamBridge {
                    fputs("[sa-stream] start \(item.id) (\(loc), \(item.durationSec)s)\n", stderr)
                }
                do {
                    let out = try await transcribeFile(
                        url: wavURL,
                        localeId: loc,
                        includeEvents: includeEvents,
                        streamBridge: streamBridge,
                        paceMs: paceMs,
                        trailSilenceMs: trailSilenceMs)
                    let wallMs = Double(DispatchTime.now().uptimeNanoseconds - t0) / 1_000_000.0
                    let rtf = item.durationSec > 0 ? (wallMs / 1000.0) / item.durationSec : 0
                    if streamBridge {
                        fputs("[sa-stream] done \(item.id) wallMs=\(Int(wallMs)) events=\(out.events.count) segs=\(out.segments.count)\n", stderr)
                    }
                    var row: [String: Any] = [
                        "id": item.id,
                        "bucket": item.bucket,
                        "locale": loc,
                        "status": "ok",
                        "hypothesis": out.text,
                        "wallMs": (wallMs * 100.0).rounded() / 100.0,
                        "audioDurationSec": item.durationSec,
                        "rtf": (rtf * 10000.0).rounded() / 10000.0,
                        "segmentCount": out.segments.count,
                        "rssMb": peakRssMb(),
                    ]
                    if item.bucket == "B5_long_audio_stability" || includeEvents {
                        row["segments"] = out.segments
                    }
                    if includeEvents {
                        row["events"] = out.events
                    }
                    if streamBridge {
                        row["finalizeStats"] = out.finalizeStats
                    }
                    results.append(row)
                } catch {
                    let wallMs = Double(DispatchTime.now().uptimeNanoseconds - t0) / 1_000_000.0
                    results.append([
                        "id": item.id,
                        "bucket": item.bucket,
                        "locale": loc,
                        "status": "error",
                        "hypothesis": NSNull(),
                        "wallMs": (wallMs * 100.0).rounded() / 100.0,
                        "audioDurationSec": item.durationSec,
                        "rtf": NSNull(),
                        "error": String(describing: error),
                    ])
                }
            }

            let payload: [String: Any] = [
                "engine": "apple_speech_analyzer",
                "ok": true,
                "peakRssMb": peakRssMb(),
                "localeReadiness": localeReadiness,
                "results": results,
            ]
            let data = try JSONSerialization.data(withJSONObject: payload, options: [.prettyPrinted, .sortedKeys])
            try data.write(to: outURL, options: .atomic)
            return 0
        } catch {
            fputs("sa-batch-mac failed: \(error)\n", stderr)
            return 2
        }
    }
}

if #available(macOS 26.0, *) {
    Task {
        let code = await SABatchRunner.run()
        exit(code)
    }
    dispatchMain()
} else {
    fputs("macOS 26+ required\n", stderr)
    exit(2)
}
