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
    }
    private var pieces: [Piece] = []
    func note(isFinal: Bool, text: String, start: Double, end: Double) {
        guard isFinal else { return }
        if let idx = pieces.firstIndex(where: { $0.start == start && $0.end == end }) {
            pieces[idx].text = text
        } else {
            pieces.append(Piece(start: start, end: end, text: text))
        }
    }
    var fullText: String { pieces.map(\.text).joined() }
    var records: [[String: Any]] {
        pieces.map { ["start": $0.start, "end": $0.end, "text": $0.text] }
    }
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

    static func transcribeFile(url: URL, localeId: String) async throws -> (text: String, segments: [[String: Any]]) {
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

        let reader: Task<(String, [[String: Any]]), Error> = Task {
            let collector = SegmentCollector()
            for try await result in speech.results {
                collector.note(
                    isFinal: result.isFinal,
                    text: String(result.text.characters),
                    start: result.range.start.seconds,
                    end: result.range.end.seconds)
            }
            return (collector.fullText, collector.records)
        }

        guard let converter = AVAudioConverter(from: file.processingFormat, to: fmt) else {
            cont.finish()
            throw NSError(domain: "sa-batch", code: 4, userInfo: [NSLocalizedDescriptionKey: "converter nil"])
        }
        guard let inBuf = AVAudioPCMBuffer(pcmFormat: file.processingFormat, frameCapacity: 8192) else {
            cont.finish()
            throw NSError(domain: "sa-batch", code: 5, userInfo: [NSLocalizedDescriptionKey: "inBuf nil"])
        }

        var fed: Int64 = 0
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
            let cap = AVAudioFrameCount(Double(inBuf.frameLength) * fmt.sampleRate / file.processingFormat.sampleRate) + 16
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
            }
            if st == .endOfStream { break readLoop }
            if st == .error {
                cont.finish()
                throw NSError(domain: "sa-batch", code: 6, userInfo: [NSLocalizedDescriptionKey: "converter error"])
            }
        }
        cont.finish()
        guard fed > 0 else {
            throw NSError(domain: "sa-batch", code: 8, userInfo: [NSLocalizedDescriptionKey: "zero frames fed"])
        }
        let through = CMTime(value: fed - 1, timescale: CMTimeScale(fmt.sampleRate))
        try await analyzer.finalizeAndFinish(through: through)
        return try await reader.value
    }

    static func run() async -> Int32 {
        let args = CommandLine.arguments
        guard let mIdx = args.firstIndex(of: "--manifest"), mIdx + 1 < args.count,
              let cIdx = args.firstIndex(of: "--corpus-dir"), cIdx + 1 < args.count,
              let oIdx = args.firstIndex(of: "--out"), oIdx + 1 < args.count else {
            fputs("usage: sa-batch-mac --manifest <MANIFEST.json> --corpus-dir <dir> --out <out.json>\n", stderr)
            return 2
        }
        let manifestURL = URL(fileURLWithPath: args[mIdx + 1])
        let corpusURL = URL(fileURLWithPath: args[cIdx + 1], isDirectory: true)
        let outURL = URL(fileURLWithPath: args[oIdx + 1])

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
                do {
                    let out = try await transcribeFile(url: wavURL, localeId: loc)
                    let wallMs = Double(DispatchTime.now().uptimeNanoseconds - t0) / 1_000_000.0
                    let rtf = item.durationSec > 0 ? (wallMs / 1000.0) / item.durationSec : 0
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
                    if item.bucket == "B5_long_audio_stability" {
                        row["segments"] = out.segments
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
