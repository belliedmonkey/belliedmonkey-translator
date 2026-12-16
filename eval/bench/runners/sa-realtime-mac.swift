// eval/bench/runners/sa-realtime-mac.swift — Silent macOS 26+ Apple SpeechAnalyzer realtime benchmark harness for BM-Realtime R1 (BEL-396).
//
// 100% SILENT: reads WAV files directly via AVAudioFile and feeds AsyncStream<AnalyzerInput>.
// Zero speakers, zero microphone access.
// Mirrors production app/native/speech-bridge.swift (MTDeviceTranscriber):
//   - SpeechTranscriber(..., reportingOptions: [.volatileResults, .fastResults, .alternativeTranscriptions],
//                       attributeOptions: [.audioTimeRange, .transcriptionConfidence])
//   - Captures first-volatile timing, per-final {text, t0, t1, conf, wallMs}, and peak RSS (MB).
//   - Separates fast file-feed timing from true 16 kHz real-time paced streaming (--pace-ids),
//     per docs/baselines/default-chain-plan.md ("文件快推和 16 kHz 实时送入是两列").
//   - Supports simultaneous dual-locale SpeechAnalyzer (--dual-ids) for bilingual turn-taking (en-US + zh-CN).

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

final class RealtimeCollector {
    struct FinalPiece {
        let locale: String
        let startMs: Int
        let endMs: Int
        var text: String
        var conf: Double
        var wallMs: Double
    }
    private let lock = NSLock()
    private var pieces: [FinalPiece] = []
    private var firstVolatileWallMs: Double? = nil
    private var firstVolatileText: String = ""
    private var volatileCount: Int = 0
    private var lastFinalWallMs: Double? = nil

    func note(locale: String, isFinal: Bool, text: String, startSec: Double, endSec: Double, conf: Double, wallMs: Double) {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        lock.lock()
        defer { lock.unlock() }
        if !trimmed.isEmpty && firstVolatileWallMs == nil {
            firstVolatileWallMs = wallMs
            firstVolatileText = trimmed
        }
        if !isFinal {
            if !trimmed.isEmpty { volatileCount += 1 }
            return
        }
        lastFinalWallMs = wallMs
        let t0 = Int((startSec * 1000.0).rounded())
        let t1 = Int((endSec * 1000.0).rounded())
        if let idx = pieces.firstIndex(where: { $0.locale == locale && $0.startMs == t0 && $0.endMs == t1 }) {
            pieces[idx].text = text
            pieces[idx].conf = conf
            pieces[idx].wallMs = wallMs
        } else {
            pieces.append(FinalPiece(locale: locale, startMs: t0, endMs: t1, text: text, conf: conf, wallMs: wallMs))
        }
    }

    func snapshot() -> (fullText: String, firstVolatileWallMs: Double?, firstVolatileText: String, volatileCount: Int, lastFinalWallMs: Double?, finals: [[String: Any]]) {
        lock.lock()
        defer { lock.unlock() }
        let sorted = pieces.sorted { ($0.startMs, $0.endMs) < ($1.startMs, $1.endMs) }
        let fullText = sorted.map(\.text).joined()
        let finals: [[String: Any]] = sorted.map {
            [
                "locale": $0.locale,
                "text": $0.text,
                "t0": $0.startMs,
                "t1": $0.endMs,
                "conf": ($0.conf * 10000.0).rounded() / 10000.0,
                "wallMs": ($0.wallMs * 100.0).rounded() / 100.0,
                "range_quality": ($0.endMs > $0.startMs) ? "exact" : "unavailable",
            ]
        }
        return (fullText, firstVolatileWallMs, firstVolatileText, volatileCount, lastFinalWallMs, finals)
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

// Compute active speech onset & end (ms) from 16-bit PCM WAV using 20ms frame RMS > 0.01 (-40 dBFS)
func speechBoundsMs(wavURL: URL) -> (onsetMs: Double, endMs: Double) {
    guard let file = try? AVAudioFile(forReading: wavURL) else { return (0, 0) }
    let sr = file.processingFormat.sampleRate
    let totalFrames = AVAudioFrameCount(file.length)
    guard totalFrames > 0, let buf = AVAudioPCMBuffer(pcmFormat: file.processingFormat, frameCapacity: totalFrames) else {
        return (0, 0)
    }
    do { try file.read(into: buf) } catch { return (0, 0) }
    guard let ch = buf.floatChannelData?[0] else { return (0, 0) }
    let n = Int(buf.frameLength)
    let win = max(1, Int(sr * 0.02)) // 20ms window
    var onsetMs: Double? = nil
    var endMs: Double = Double(n) / sr * 1000.0
    var pos = 0
    while pos + win <= n {
        var acc: Double = 0
        for i in pos..<(pos + win) {
            let v = Double(ch[i])
            acc += v * v
        }
        let rms = sqrt(acc / Double(win))
        if rms >= 0.01 {
            let tMs = Double(pos) / sr * 1000.0
            if onsetMs == nil { onsetMs = tMs }
            endMs = Double(pos + win) / sr * 1000.0
        }
        pos += win
    }
    return (((onsetMs ?? 0) * 100.0).rounded() / 100.0, (endMs * 100.0).rounded() / 100.0)
}

@available(macOS 26.0, *)
enum SARealtimeRunner {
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

    static func meanConfidence(_ r: SpeechTranscriber.Result) -> Double {
        var n = 0
        var sum = 0.0
        for run in r.text.runs {
            if let c = run.transcriptionConfidence {
                sum += c
                n += 1
            }
        }
        return n > 0 ? (sum / Double(n)) : -1.0
    }

    static func probeLocale(_ localeId: String) async -> (installed: Bool, status: String, dictationStatus: String, detail: String) {
        let locale = Locale(identifier: localeId)
        let mod = speechModule(locale)
        let st = await AssetInventory.status(forModules: [mod])
        let dictMod = DictationTranscriber(locale: locale, preset: .progressiveLongDictation)
        let dictSt = await AssetInventory.status(forModules: [dictMod])
        if st == .installed {
            return (true, "installed", statusName(dictSt), "")
        }
        if st != .supported {
            return (false, statusName(st), statusName(dictSt), "SpeechTranscriber \(localeId) status=\(statusName(st)), DictationTranscriber status=\(statusName(dictSt))")
        }
        do {
            if let req = try await AssetInventory.assetInstallationRequest(supporting: [mod]) {
                try await req.downloadAndInstall()
            }
            let after = await AssetInventory.status(forModules: [mod])
            return (after == .installed, statusName(after), statusName(dictSt), after == .installed ? "" : "post-request status=\(statusName(after))")
        } catch {
            return (false, "install-error", statusName(dictSt), String(describing: error))
        }
    }

    static func transcribeFile(url: URL, localeIds: [String], paced: Bool) async throws -> (
        fullText: String,
        firstVolatileWallMs: Double?,
        firstVolatileText: String,
        volatileCount: Int,
        lastFinalWallMs: Double?,
        finals: [[String: Any]],
        wallMs: Double,
        speechOnsetMs: Double,
        speechEndMs: Double
    ) {
        let bounds = speechBoundsMs(wavURL: url)
        let file = try AVAudioFile(forReading: url)
        let speechMods: [(String, SpeechTranscriber)] = localeIds.map { ($0, speechModule(Locale(identifier: $0))) }
        let anyMods: [any SpeechModule] = speechMods.map { $0.1 }
        guard let fmt = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: anyMods) else {
            throw NSError(domain: "sa-realtime", code: 2, userInfo: [NSLocalizedDescriptionKey: "bestAvailableAudioFormat nil"])
        }

        let (stream, cont) = AsyncStream<AnalyzerInput>.makeStream()
        let analyzer = SpeechAnalyzer(
            inputSequence: stream,
            modules: anyMods,
            options: nil,
            analysisContext: AnalysisContext(),
            volatileRangeChangedHandler: nil)
        try await analyzer.prepareToAnalyze(in: fmt)

        let collector = RealtimeCollector()
        let t0Ns = DispatchTime.now().uptimeNanoseconds

        var readers: [Task<Void, Error>] = []
        for (loc, mod) in speechMods {
            readers.append(Task {
                for try await result in mod.results {
                    let wallMs = Double(DispatchTime.now().uptimeNanoseconds - t0Ns) / 1_000_000.0
                    collector.note(
                        locale: loc,
                        isFinal: result.isFinal,
                        text: String(result.text.characters),
                        startSec: result.range.start.seconds,
                        endSec: result.range.end.seconds,
                        conf: meanConfidence(result),
                        wallMs: wallMs)
                }
            })
        }

        guard let converter = AVAudioConverter(from: file.processingFormat, to: fmt) else {
            cont.finish()
            throw NSError(domain: "sa-realtime", code: 4, userInfo: [NSLocalizedDescriptionKey: "converter nil"])
        }
        // In paced mode, feed 100ms frames (1600 samples @ 16kHz) matching live mic chunking
        let chunkFrames: AVAudioFrameCount = paced
            ? AVAudioFrameCount(max(256, Int(file.processingFormat.sampleRate * 0.10)))
            : 8192
        guard let inBuf = AVAudioPCMBuffer(pcmFormat: file.processingFormat, frameCapacity: chunkFrames) else {
            cont.finish()
            throw NSError(domain: "sa-realtime", code: 5, userInfo: [NSLocalizedDescriptionKey: "inBuf nil"])
        }

        var fed: Int64 = 0
        readLoop: while true {
            if file.framePosition >= file.length { break }
            inBuf.frameLength = chunkFrames
            do {
                try file.read(into: inBuf, frameCount: chunkFrames)
            } catch {
                if file.framePosition >= file.length && isNilObjCError(error) { break }
                cont.finish()
                throw error
            }
            if inBuf.frameLength == 0 { break }
            let cap = AVAudioFrameCount(Double(inBuf.frameLength) * fmt.sampleRate / file.processingFormat.sampleRate) + 16
            guard let out = AVAudioPCMBuffer(pcmFormat: fmt, frameCapacity: cap) else {
                cont.finish()
                throw NSError(domain: "sa-realtime", code: 5, userInfo: [NSLocalizedDescriptionKey: "outBuf nil"])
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
                if paced {
                    let targetElapsedNs = UInt64(Double(fed) / fmt.sampleRate * 1_000_000_000.0)
                    let actualElapsedNs = DispatchTime.now().uptimeNanoseconds - t0Ns
                    if targetElapsedNs > actualElapsedNs {
                        try? await Task.sleep(nanoseconds: targetElapsedNs - actualElapsedNs)
                    }
                }
            }
            if st == .endOfStream { break readLoop }
            if st == .error {
                cont.finish()
                throw NSError(domain: "sa-realtime", code: 6, userInfo: [NSLocalizedDescriptionKey: "converter error"])
            }
        }
        cont.finish()
        guard fed > 0 else {
            throw NSError(domain: "sa-realtime", code: 8, userInfo: [NSLocalizedDescriptionKey: "zero frames fed"])
        }
        let through = CMTime(value: fed - 1, timescale: CMTimeScale(fmt.sampleRate))
        try await analyzer.finalizeAndFinish(through: through)
        for rd in readers { try await rd.value }
        let totalWallMs = Double(DispatchTime.now().uptimeNanoseconds - t0Ns) / 1_000_000.0
        let snap = collector.snapshot()
        return (
            snap.fullText,
            snap.firstVolatileWallMs,
            snap.firstVolatileText,
            snap.volatileCount,
            snap.lastFinalWallMs,
            snap.finals,
            totalWallMs,
            bounds.onsetMs,
            bounds.endMs
        )
    }

    static func run() async -> Int32 {
        let args = CommandLine.arguments
        guard let mIdx = args.firstIndex(of: "--manifest"), mIdx + 1 < args.count,
              let cIdx = args.firstIndex(of: "--corpus-dir"), cIdx + 1 < args.count,
              let oIdx = args.firstIndex(of: "--out"), oIdx + 1 < args.count else {
            fputs("usage: sa-realtime-mac --manifest <MANIFEST.json> --corpus-dir <dir> --out <out.json> [--ids a,b] [--pace-ids c,d] [--dual-ids e]\n", stderr)
            return 2
        }
        let manifestURL = URL(fileURLWithPath: args[mIdx + 1])
        let corpusURL = URL(fileURLWithPath: args[cIdx + 1], isDirectory: true)
        let outURL = URL(fileURLWithPath: args[oIdx + 1])

        let idFilter: Set<String>? = {
            if let idx = args.firstIndex(of: "--ids"), idx + 1 < args.count {
                return Set(args[idx + 1].split(separator: ",").map(String.init).filter { !$0.isEmpty })
            }
            return nil
        }()
        let paceIds: Set<String> = {
            if let idx = args.firstIndex(of: "--pace-ids"), idx + 1 < args.count {
                return Set(args[idx + 1].split(separator: ",").map(String.init).filter { !$0.isEmpty })
            }
            return []
        }()
        let dualIds: Set<String> = {
            if let idx = args.firstIndex(of: "--dual-ids"), idx + 1 < args.count {
                return Set(args[idx + 1].split(separator: ",").map(String.init).filter { !$0.isEmpty })
            }
            return []
        }()

        do {
            let manifest = try JSONDecoder().decode(CorpusManifest.self, from: Data(contentsOf: manifestURL))
            let items = idFilter == nil ? manifest.items : manifest.items.filter { idFilter!.contains($0.id) }

            var uniqueLocales: [String] = []
            for item in items {
                let locs = item.locale.split(separator: ",").map(String.init)
                for loc in locs where !uniqueLocales.contains(loc) {
                    uniqueLocales.append(loc)
                }
            }

            var localeReadiness: [String: [String: Any]] = [:]
            var readySet: Set<String> = []
            for loc in uniqueLocales {
                let res = await probeLocale(loc)
                localeReadiness[loc] = [
                    "installed": res.installed,
                    "status": res.status,
                    "dictationStatus": res.dictationStatus,
                    "detail": res.detail,
                ]
                if res.installed { readySet.insert(loc) }
            }

            var fastResults: [[String: Any]] = []
            for item in items {
                let wantLocales = dualIds.contains(item.id)
                    ? item.locale.split(separator: ",").map(String.init)
                    : [primaryLocaleId(item.locale)]
                let availLocales = wantLocales.filter { readySet.contains($0) }
                if availLocales.isEmpty {
                    let loc0 = wantLocales.first ?? item.locale
                    fastResults.append([
                        "id": item.id,
                        "bucket": item.bucket,
                        "locales": wantLocales,
                        "mode": dualIds.contains(item.id) ? "dual-fast" : "single-fast",
                        "status": "unsupported-locale",
                        "hypothesis": NSNull(),
                        "finals": [],
                        "wallMs": 0,
                        "audioDurationSec": item.durationSec,
                        "error": localeReadiness[loc0]?["detail"] as? String ?? "unsupported locale",
                    ])
                    continue
                }
                let wavURL = corpusURL.appendingPathComponent(item.wavRel)
                do {
                    let out = try await transcribeFile(url: wavURL, localeIds: availLocales, paced: false)
                    let rtf = item.durationSec > 0 ? (out.wallMs / 1000.0) / item.durationSec : 0
                    let fvCompute: Any = out.firstVolatileWallMs.map { ($0 * 100.0).rounded() / 100.0 } ?? NSNull()
                    let row: [String: Any] = [
                        "id": item.id,
                        "bucket": item.bucket,
                        "locales": availLocales,
                        "mode": availLocales.count > 1 ? "dual-fast" : "single-fast",
                        "status": "ok",
                        "hypothesis": out.fullText,
                        "firstVolatileComputeMs": fvCompute,
                        "firstVolatileText": out.firstVolatileText,
                        "volatileCount": out.volatileCount,
                        "finals": out.finals,
                        "wallMs": (out.wallMs * 100.0).rounded() / 100.0,
                        "audioDurationSec": item.durationSec,
                        "speechOnsetMs": out.speechOnsetMs,
                        "speechEndMs": out.speechEndMs,
                        "rtf": (rtf * 10000.0).rounded() / 10000.0,
                        "rssMb": peakRssMb(),
                    ]
                    fastResults.append(row)
                } catch {
                    fastResults.append([
                        "id": item.id,
                        "bucket": item.bucket,
                        "locales": availLocales,
                        "mode": availLocales.count > 1 ? "dual-fast" : "single-fast",
                        "status": "error",
                        "hypothesis": NSNull(),
                        "finals": [],
                        "error": String(describing: error),
                    ])
                }
            }

            var pacedResults: [[String: Any]] = []
            for item in items where paceIds.contains(item.id) {
                let loc = primaryLocaleId(item.locale)
                if !readySet.contains(loc) { continue }
                let wavURL = corpusURL.appendingPathComponent(item.wavRel)
                do {
                    let out = try await transcribeFile(url: wavURL, localeIds: [loc], paced: true)
                    let firstFinalT0Ms: Double? = (out.finals.first?["t0"] as? Int).map(Double.init)
                    let firstVisible: Any = out.firstVolatileWallMs.map { max(0, (($0 - out.speechOnsetMs) * 100.0).rounded() / 100.0) } ?? NSNull()
                    let firstVisibleFromWord: Any = {
                        guard let fv = out.firstVolatileWallMs, let ft0 = firstFinalT0Ms else { return NSNull() }
                        return max(0, ((fv - ft0) * 100.0).rounded() / 100.0)
                    }()
                    let finalizeDelay: Any = out.lastFinalWallMs.map { max(0, (($0 - out.speechEndMs) * 100.0).rounded() / 100.0) } ?? NSNull()
                    let fvWall: Any = out.firstVolatileWallMs.map { ($0 * 100.0).rounded() / 100.0 } ?? NSNull()
                    let lfWall: Any = out.lastFinalWallMs.map { ($0 * 100.0).rounded() / 100.0 } ?? NSNull()
                    let prow: [String: Any] = [
                        "id": item.id,
                        "bucket": item.bucket,
                        "locale": loc,
                        "mode": "realtime-paced-16khz",
                        "status": "ok",
                        "hypothesis": out.fullText,
                        "speechOnsetMs": out.speechOnsetMs,
                        "speechEndMs": out.speechEndMs,
                        "firstFinalT0Ms": firstFinalT0Ms ?? NSNull(),
                        "firstVolatileWallMs": fvWall,
                        "firstVisiblePacedMs": firstVisible,
                        "firstVisibleFromWordMs": firstVisibleFromWord,
                        "firstVolatileText": out.firstVolatileText,
                        "volatileCount": out.volatileCount,
                        "lastFinalWallMs": lfWall,
                        "finalizePacedMs": finalizeDelay,
                        "wallMs": (out.wallMs * 100.0).rounded() / 100.0,
                        "audioDurationSec": item.durationSec,
                        "finalsCount": out.finals.count,
                        "rssMb": peakRssMb(),
                    ]
                    pacedResults.append(prow)
                } catch {
                    pacedResults.append([
                        "id": item.id,
                        "bucket": item.bucket,
                        "locale": loc,
                        "mode": "realtime-paced-16khz",
                        "status": "error",
                        "error": String(describing: error),
                    ])
                }
            }

            let payload: [String: Any] = [
                "engine": "apple_speech_analyzer_realtime",
                "silent": true,
                "ok": true,
                "peakRssMb": peakRssMb(),
                "localeReadiness": localeReadiness,
                "fastResults": fastResults,
                "pacedResults": pacedResults,
            ]
            let data = try JSONSerialization.data(withJSONObject: payload, options: [.prettyPrinted, .sortedKeys])
            try data.write(to: outURL, options: .atomic)
            return 0
        } catch {
            fputs("sa-realtime-mac failed: \(error)\n", stderr)
            return 2
        }
    }
}

if #available(macOS 26.0, *) {
    Task {
        let code = await SARealtimeRunner.run()
        exit(code)
    }
    dispatchMain()
} else {
    fputs("macOS 26+ required\n", stderr)
    exit(2)
}
