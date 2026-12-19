// app/native/e1-whisper.swift — BEL-413 Wave 1.2B Pack B Whisper 8-Lang 最小接线（domain-design §2.4 Rule 9）
//
// 角色：与 Pack A（e1-sensevoice.swift，覆盖 zh/en/ja/ko/yue）互补的非对称双包，
// 负责大肚猴 12 语白名单中 SenseVoice 不支持的 8 门语言（th/ar/ru/fr/de/es/pt/it）。
//
// 核心不变量：
//   1. Single-Offline-ASR-in-RAM：加载 Pack B 前强制卸载 Pack A（MTE1SenseVoice.shared.unload()），
//      加载 Pack A 前强制卸载 Pack B（MTE1Whisper.shared.unload()），防止 iOS jetsam。
//   2. 复用同一份锁死 Silero VAD（MTE1VadLock: sil0.5_thr0.3_max8）、BEL-337 sharedEmitGate、
//      15s 软放行 + land_drop 与封闭枚举 e1-fallback 遥测，不开第二收听口。
//   3. 实测钉死（sherpa-onnx 1.13.8）：Whisper 语种仅认 OfflineRecognizer 创建时的 `language`
//      配置（单 Pack B 语言会话锁定目标语种；双 Pack B 语言会话用 "" 多语自动判别），
//      同时每条流显式设 `max_tokens_per_second = "24"` 防止泰语/阿拉伯语 UTF-8 BPE 截断。
//   4. 默认关闭（sa）：仅显式传入 `whisperAsrE1Arm == "e1_whisper_b1"` 且模型包就绪时启用；
//      任何缺失/加载失败立刻回退现货 SpeechAnalyzer/DictationTranscriber。

import Foundation
import AVFoundation
import CryptoKit
#if os(iOS)
import UIKit
#endif
#if canImport(SherpaOnnx)
import SherpaOnnx
import SherpaOnnxC
#endif

// MARK: - Pack B 臂与支持语言集

enum MTE1WhisperArm: String {
    case sa
    case e1_whisper_b1
}

enum MTE1WhisperConst {
    /// Pack B 负责的 8 门非 SenseVoice 语言基码（与 Pack A zh/en/ja/ko/yue 严格互补）。
    static let supportedLangs: Set<String> = ["th", "ar", "ru", "fr", "de", "es", "pt", "it"]
    /// 泰语/阿拉伯语 UTF-8 BPE 速率可达 12-18 tok/s；高于新版 sherpa-onnx 默认 6 tok/s 防止句尾截断。
    static let maxTokensPerSecond = "24"
    /// 实测钉死（iPhone 14 Pro + sherpa-onnx 1.13.8）：该版本解码器按 `floor(audio_sec * 6)` 硬截断 token 数且忽略
    /// `max_tokens_per_second`。对多字节 UTF-8 BPE 密集语种（th/ar/ru 与多语 ""）追加尾部静音（≤29.5s），
    /// 借 v1 的 20/20 静音守卫无幻觉特性将有效预算扩至 ≥12 tok/s，彻底消除泰语/阿语句尾截断。
    static let denseTokenLangs: Set<String> = ["th", "ar", "ru", ""]
    static let maxWhisperSeconds: Double = 29.5
    static let numThreads: Int32 = 2
}

// MARK: - Pack B 工厂

@available(iOS 26.0, macOS 26.0, *)
enum MTE1WhisperFactory {
    static func resolveArm(_ raw: String?) -> MTE1WhisperArm {
        if (raw ?? "").lowercased() == MTE1WhisperArm.e1_whisper_b1.rawValue { return .e1_whisper_b1 }
        return .sa
    }

    /// 从会话 locales 提取命中 Pack B 的不重复基码（保序）。
    static func targetLangs(in locales: [String]) -> [String] {
        var out: [String] = []
        for loc in locales {
            let base = loc.split(separator: "-").first.map(String.init)?.lowercased() ?? loc.lowercased()
            if MTE1WhisperConst.supportedLangs.contains(base) && !out.contains(base) {
                out.append(base)
            }
        }
        return out
    }

    /// 仅当 arm == .e1_whisper_b1 且会话包含至少 1 门 Pack B 语言时返回 MTE1WhisperB1Transcriber；
    /// 否则返回 nil，调用方沿用 RecognizerFactory.make（Pack A 或现货 SA）。
    static func makeIfEligible(arm: MTE1WhisperArm,
                               locales: [String], vadMs: Double, vadLevel: Double,
                               whisperModels: Any? = nil,
                               emitPolicy: String? = nil) -> MTE1WhisperB1Transcriber? {
        guard arm == .e1_whisper_b1 else { return nil }
        let targets = targetLangs(in: locales)
        guard !targets.isEmpty else { return nil }
        return MTE1WhisperB1Transcriber(locales: locales, targetLangs: targets,
                                        vadMs: vadMs, vadLevel: vadLevel,
                                        whisperModels: whisperModels, emitPolicy: emitPolicy)
    }
}

// MARK: - Whisper 模型宿主（Application Support/mt-whisper/）

#if canImport(SherpaOnnx)
final class MTE1Whisper {
    static let shared = MTE1Whisper()

    private struct Model {
        let dir: String
        let encoder: String
        let decoder: String
        let tokens: String
        let files: [(path: String, url: String, urlAlt: String?, sha256: String, size: Int)]
    }

    private final class Reco {
        let ptr: OpaquePointer
        let language: String
        init(ptr: OpaquePointer, language: String) {
            self.ptr = ptr
            self.language = language
        }
        deinit { SherpaOnnxDestroyOfflineRecognizer(ptr) }

        func decode(samples: [Float], sampleRate: Int = 16000) -> (text: String, lang: String) {
            guard let stream = SherpaOnnxCreateOfflineStream(ptr) else { return ("", "") }
            defer { SherpaOnnxDestroyOfflineStream(stream) }
            // 前向防御：避免新版 sherpa-onnx 默认 6 tok/s 截断泰语/阿拉伯语 UTF-8 字节序列。
            SherpaOnnxOfflineStreamSetOption(stream, "max_tokens_per_second", MTE1WhisperConst.maxTokensPerSecond)
            var inputSamples = samples
            if MTE1WhisperConst.denseTokenLangs.contains(language), sampleRate > 0 {
                let maxSamples = Int(MTE1WhisperConst.maxWhisperSeconds * Double(sampleRate))
                let paddedCount = min(maxSamples, max(samples.count * 2, samples.count + sampleRate * 2))
                if paddedCount > inputSamples.count {
                    inputSamples.append(contentsOf: repeatElement(Float(0), count: paddedCount - inputSamples.count))
                }
            }
            inputSamples.withUnsafeBufferPointer { buf in
                guard let base = buf.baseAddress else { return }
                SherpaOnnxAcceptWaveformOffline(stream, Int32(sampleRate), base, Int32(inputSamples.count))
            }
            SherpaOnnxDecodeOfflineStream(ptr, stream)
            guard let r = SherpaOnnxGetOfflineStreamResult(stream) else { return ("", "") }
            defer { SherpaOnnxDestroyOfflineRecognizerResult(r) }
            let text = r.pointee.text.map { String(cString: $0) } ?? ""
            let lang = r.pointee.lang.map { String(cString: $0) } ?? ""
            return (text, lang)
        }
    }

    private let stateLock = NSLock()
    private var models: [Model] = []
    private var reco: Reco?
    private var downloading = false

    private var root: URL {
        FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("mt-whisper", isDirectory: true)
    }

    private init() {
#if os(iOS)
        NotificationCenter.default.addObserver(
            forName: UIApplication.didReceiveMemoryWarningNotification,
            object: nil,
            queue: nil
        ) { [weak self] _ in
            self?.unload()
        }
#endif
    }

    /// 显式释放驻留内存（Single-Offline-ASR-in-RAM 不变量：Pack A 加载前及系统内存告警时调用）。
    func unload() {
        stateLock.lock()
        reco = nil
        stateLock.unlock()
    }

    private func parse(_ v: Any?) -> [Model] {
        guard let list = v as? [[String: Any]] else { return [] }
        return list.compactMap { m in
            guard let dir = m["dir"] as? String,
                  let encoder = m["encoder"] as? String,
                  let decoder = m["decoder"] as? String,
                  let tokens = m["tokens"] as? String else { return nil }
            let fs = (m["files"] as? [[String: Any]] ?? []).compactMap { f -> (String, String, String?, String, Int)? in
                guard let p = f["path"] as? String,
                      let u = f["url"] as? String,
                      let s = f["sha256"] as? String,
                      !s.isEmpty else { return nil }
                return (p, u, f["urlAlt"] as? String, s, (f["size"] as? Int) ?? 0)
            }
            guard !fs.isEmpty else { return nil }
            return Model(dir: dir, encoder: encoder, decoder: decoder, tokens: tokens, files: fs)
        }
    }

    private func installed(_ m: Model) -> Bool {
        let d = root.appendingPathComponent(m.dir, isDirectory: true)
        let fm = FileManager.default
        for f in m.files where f.path.hasSuffix(".zip") || f.path.hasSuffix(".aar") {
            guard fm.fileExists(atPath: d.appendingPathComponent(".installed-" + f.sha256.lowercased()).path) else { return false }
        }
        return fm.fileExists(atPath: d.appendingPathComponent(m.encoder).path)
            && fm.fileExists(atPath: d.appendingPathComponent(m.decoder).path)
            && fm.fileExists(atPath: d.appendingPathComponent(m.tokens).path)
    }

    /// 同步就绪检查：先逐出 Pack A，再按目标语言（单语锁定，双 Pack B 用 ""）建 Whisper 识别器。
    @discardableResult
    func ensureReady(models v: Any?, language: String, reason: inout MTE1FallbackReason?) -> Bool {
        let parsed = parse(v)
        guard let m = parsed.first else { reason = .modelNotReady; return false }
        stateLock.lock()
        models = parsed
        stateLock.unlock()

        if !installed(m) {
            startDownloadIfNeeded(m)
            reason = .modelNotReady
            return false
        }

        stateLock.lock()
        if let existing = reco, existing.language == language {
            stateLock.unlock()
            return true
        }
        // 语言切换重建前先释放旧句柄，避免新旧两份 295 MB 权重短暂重叠。
        reco = nil
        stateLock.unlock()

        // Single-Offline-ASR-in-RAM：加载 Pack B 前先释放 Pack A。
        MTE1SenseVoice.shared.unload()

        let d = root.appendingPathComponent(m.dir, isDirectory: true)
        let encPath = d.appendingPathComponent(m.encoder).path
        let decPath = d.appendingPathComponent(m.decoder).path
        let tokPath = d.appendingPathComponent(m.tokens).path

        let whisper = sherpaOnnxOfflineWhisperModelConfig(
            encoder: encPath,
            decoder: decPath,
            language: language,
            task: "transcribe",
            tailPaddings: -1)
        let modelCfg = sherpaOnnxOfflineModelConfig(
            tokens: tokPath,
            whisper: whisper,
            numThreads: Int(MTE1WhisperConst.numThreads),
            provider: "cpu",
            modelType: "whisper")
        let feat = sherpaOnnxFeatureConfig(sampleRate: Int(MTE1VadLock.sampleRate), featureDim: 80)
        var cfg = sherpaOnnxOfflineRecognizerConfig(featConfig: feat, modelConfig: modelCfg)
        guard let ptr = SherpaOnnxCreateOfflineRecognizer(&cfg) else {
            reason = .loadFailed
            return false
        }

        stateLock.lock()
        reco = Reco(ptr: ptr, language: language)
        stateLock.unlock()
        return true
    }

    private func setDownloading(_ value: Bool) {
        stateLock.lock()
        downloading = value
        stateLock.unlock()
    }

    private func startDownloadIfNeeded(_ m: Model) {
        stateLock.lock()
        if downloading { stateLock.unlock(); return }
        downloading = true
        stateLock.unlock()

        Task {
            defer { self.setDownloading(false) }
            let d = root.appendingPathComponent(m.dir, isDirectory: true)
            var staging: URL?
            for f in m.files where f.path.hasSuffix(".zip") || f.path.hasSuffix(".aar") {
                do {
                    // BEL-455：下载前磁盘预检 + 1 MiB 流式 SHA-256 + 恒定内存流式解压。
                    let unpackedEst = Int64(max(f.size * 2, f.size))
                    try MTStoragePreflight.requireSpace(at: d, unpackedBytes: unpackedEst)
                    let candidates = [f.url, f.urlAlt].compactMap { $0 }.filter { !$0.isEmpty }
                    var fetchedTmp: URL?
                    var lastErr: Error = URLError(.badURL)
                    for raw in candidates {
                        guard let url = URL(string: raw) else { continue }
                        do {
                            let tmp = try await MTDeviceSpeech.fetch(url, expectedSize: Int64(f.size)) { _ in }
                            do {
                                try MTStreamHash.verifyFile(tmp, expectedSha256: f.sha256, expectedSize: Int64(f.size))
                            } catch {
                                try? FileManager.default.removeItem(at: tmp)
                                throw error
                            }
                            fetchedTmp = tmp
                            break
                        } catch {
                            lastErr = error
                        }
                    }
                    guard let tmp = fetchedTmp else { throw lastErr }
                    let parent = d.deletingLastPathComponent()
                    try FileManager.default.createDirectory(at: parent, withIntermediateDirectories: true)
                    let stage = parent.appendingPathComponent(".staging-" + UUID().uuidString, isDirectory: true)
                    staging = stage
                    try MTStreamArchive.extract(fileAt: tmp, archiveName: f.path, into: stage)
                    FileManager.default.createFile(
                        atPath: stage.appendingPathComponent(".installed-" + f.sha256.lowercased()).path,
                        contents: Data())
                    if FileManager.default.fileExists(atPath: d.path) {
                        try? FileManager.default.removeItem(at: d)
                    }
                    try FileManager.default.moveItem(at: stage, to: d)
                    staging = nil
                    try? FileManager.default.removeItem(at: tmp)
                } catch {
                    if let s = staging { try? FileManager.default.removeItem(at: s) }
                    return
                }
            }
        }
    }

    func decode(samples: [Float]) -> (text: String, lang: String)? {
        stateLock.lock()
        let r = reco
        stateLock.unlock()
        guard let r = r, !samples.isEmpty else { return nil }
        return r.decode(samples: samples)
    }
}
#endif

// MARK: - Pack B B1 会话：SA/Dictation partial + Whisper final（复用 MTE1SvVad + sharedEmitGate + land_drop）

@available(iOS 26.0, macOS 26.0, *)
final class MTE1WhisperB1Transcriber {
    var emit: (([String: Any]) -> Void)?
    private var sa: MTDeviceTranscriber?
    private let locales: [String]
    private let vadMs: Double
    private let vadLevel: Double
    private let emitPolicy: String?
    private let targetLangs: Set<String>
    private let pinnedLang: String
    private let sharedEmitGate: MTDeviceEmitGate?

    private var sessionLockedToSa = false
    private var directMicActive = false
    private var stopped = false
    private var lockedLang: String? = nil
    private var fallbackReason: MTE1FallbackReason?
    private var segSeq = 0
    private var emptyFinalStreak = 0
    private let emptyFinalLimit = 3
    private var passthrough = false
    private let waitSec: Double = 15.0
    private var pendingSince: Double?
    private var pendingSaFinals: [[String: Any]] = []
    private let pendingSaFinalLimit = 32
    private var passthroughReason: MTE1FallbackReason?
    private var passthroughAtFed16k: Int64 = 0
    private var whisperFinals = 0
    private var saFinalsSinceWhisper = 0
    private let lock = NSLock()
    private var fed16k: Int64 = 0
#if canImport(SherpaOnnx)
    private let vad = MTE1SvVad()
    private var whisperModels: Any?
#endif

    init(locales: [String], targetLangs: [String], vadMs: Double, vadLevel: Double,
         whisperModels: Any?, emitPolicy: String? = nil) {
        self.locales = locales
        self.vadMs = vadMs
        self.vadLevel = vadLevel
        self.emitPolicy = emitPolicy
        self.targetLangs = Set(targetLangs)
        // 单 Pack B 语言会话锁定目标语种；双 Pack B 语言会话置 "" 启用多语自动判别。
        self.pinnedLang = (targetLangs.count == 1) ? targetLangs[0] : ""
        let policy = (emitPolicy ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let gate: MTDeviceEmitGate? = (policy == "conv-stretch-gate") ? MTDeviceEmitGate(holdMs: 0.6) : nil
        self.sharedEmitGate = gate
#if canImport(SherpaOnnx)
        self.whisperModels = whisperModels
#endif
    }

    func start() {
        var reason: MTE1FallbackReason?
        let ok = armWhisper(reason: &reason)
        if !ok {
            sessionLockedToSa = true
            fallbackReason = reason ?? .modelNotReady
            emitE1Telemetry(reason: fallbackReason!, phase: "hard", afterMs: 0, wFinals: 0, saFinals: 0)
            startSa(locales: locales)
            return
        }
        // 实测钉死（iPhone 14 Pro）：Pack B 已武装时绝不把 Pack B 语种送进 Apple SpeechAnalyzer，
        // 避免：① 设备未装 Apple 语种包（如 ar-SA）或触达 5 语上限时 SA 整体 fail 拖死 Whisper 的 PCM 旁路；
        // ② MTDeviceTranscriber.releaseUnused 释放用户已装的 Apple 识别包名额。
        let peerLocales = locales.filter { loc in
            let base = loc.split(separator: "-").first.map(String.init)?.lowercased() ?? loc.lowercased()
            return !targetLangs.contains(base)
        }
        if peerLocales.isEmpty {
            attachDirectMicSink()
        } else {
            startSa(locales: peerLocales)
        }
    }

    private func startSa(locales saLocales: [String]) {
        let inst = MTDeviceTranscriber(locales: saLocales, vadMs: vadMs, vadLevel: vadLevel,
                                       emitPolicy: emitPolicy, sharedEmitGate: sharedEmitGate)
        inst.setLockedLang(lockedLang)
        inst.emit = { [weak self] payload in
            self?.routeSaEvent(payload)
        }
        inst.pcm16Tap = { [weak self] pcm in
            self?.onPcm16(pcm)
        }
        lock.lock()
        sa = inst
        lock.unlock()
        inst.start()
    }

    /// 无对端非 Pack B 语种（如 th↔ar 双 Pack B），或对端 SA 资产缺失时直挂 micSink 喂 Whisper + LID，
    /// 保证 Pack B 100% 独立于 Apple 5 语限额与系统识别包。
    private func attachDirectMicSink() {
        lock.lock()
        if stopped || directMicActive { lock.unlock(); return }
        directMicActive = true
        let staleSa = sa
        sa = nil
        lock.unlock()
        staleSa?.pcm16Tap = nil
        staleSa?.emit = nil
        staleSa?.stop()
        MTAudioBridge.shared.micSink = { [weak self] buf in
            guard let self = self else { return }
            let rms = MTAudioBridge.rms(buf)
            if let pcm = MTDeviceLid.shared.pcm16(buf) {
                let speech = MTDeviceVad.shared.accept(pcm, fallback: rms > self.vadLevel)
                MTDeviceLid.shared.feed(pcm, speech: speech)
                self.onPcm16(pcm)
            }
        }
        emit?(["type": "stt-state", "state": "ready"])
    }

    func stop() {
        lock.lock()
        stopped = true
        let wasDirect = directMicActive
        directMicActive = false
        let currentSa = sa
        sa = nil
        lock.unlock()
        if wasDirect {
            MTAudioBridge.shared.micSink = nil
            MTDeviceLid.shared.reset()
            MTDeviceVad.shared.reset()
        }
        currentSa?.pcm16Tap = nil
        flushPendingSaFinals()
        sharedEmitGate?.flush { [weak self] kept in self?.emit?(kept) }
        sharedEmitGate?.cancel()
        currentSa?.emit = nil
#if canImport(SherpaOnnx)
        vad.reset()
#endif
        currentSa?.stop()
    }

    func cut() {
        sharedEmitGate?.flush { [weak self] kept in self?.emit?(kept) }
        lock.lock()
        let currentSa = sa
        lock.unlock()
        currentSa?.cut()
    }

    func setLockedLang(_ lang: String?) {
        lock.lock()
        lockedLang = lang
        let currentSa = sa
        lock.unlock()
        sharedEmitGate?.setLockedLang(lang)
        currentSa?.setLockedLang(lang)
    }

    private func armWhisper(reason: inout MTE1FallbackReason?) -> Bool {
#if canImport(SherpaOnnx)
        guard MTE1Whisper.shared.ensureReady(models: whisperModels, language: pinnedLang, reason: &reason) else {
            return false
        }
        let vadDir = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("mt-vad", isDirectory: true)
            .appendingPathComponent("silero-vad", isDirectory: true)
        let vadV5 = vadDir.appendingPathComponent("silero_vad_v5.onnx")
        let vadRoot = FileManager.default.fileExists(atPath: vadV5.path)
            ? vadV5
            : vadDir.appendingPathComponent("silero_vad.onnx")
        guard FileManager.default.fileExists(atPath: vadRoot.path),
              vad.load(modelPath: vadRoot.path) else {
            reason = .modelNotReady
            return false
        }
        vad.onSegment = { [weak self] samples, startIdx in
            self?.onWhisperSegment(samples: samples, startIdx: startIdx)
        }
        return true
#else
        reason = .sherpaUnavailable
        return false
#endif
    }

    private func emitE1Telemetry(reason: MTE1FallbackReason, phase: String, afterMs: Int,
                                 wFinals: Int, saFinals: Int, dropped: Int = 0) {
        var body: [String: Any] = [
            "type": "stt-state",
            "state": "e1-fallback",
            "e1_fallback_reason": reason.rawValue,
            "e1_phase": phase,
            "e1_after_ms": max(0, afterMs),
            "e1_sv_finals": wFinals,
            "e1_sa_finals": saFinals,
            "asr_pack": "whisper_8lang",
        ]
        if dropped > 0 { body["e1_dropped"] = dropped }
        emit?(body)
    }

    private func routeSaEvent(_ payload: [String: Any]) {
        var p = payload
        let typ = p["type"] as? String ?? ""
        let locale = (p["locale"] as? String) ?? ""
        let base = locale.split(separator: "-").first.map(String.init)?.lowercased() ?? ""

        if !sessionLockedToSa && typ == "stt-state" && (p["state"] as? String) == "failed" {
            // 对端非 Pack B 语种在 Apple SA 启动失败时，降级直挂 micSink，绝不拖死已武装的 Pack B Whisper。
            attachDirectMicSink()
            return
        }

        if sessionLockedToSa || !targetLangs.contains(base) {
            emit?(p)
            return
        }

        if typ == "stt-partial" {
            p["seg_id"] = "e1w-\(segSeq)"
            p["lane"] = base
            p["kind"] = "partial"
            p["range_quality"] = "approx"
            emit?(p)
            return
        }

        if typ == "stt-final" {
            lock.lock()
            saFinalsSinceWhisper += 1
            lock.unlock()
            maybeEnterPassthrough()
            lock.lock()
            if passthrough {
                lock.unlock()
                emit?(p)
            } else {
                if pendingSaFinals.isEmpty { pendingSince = monoNow() }
                pendingSaFinals.append(p)
                let overflowed = pendingSaFinals.count > pendingSaFinalLimit
                var flushed: [[String: Any]] = []
                if overflowed { flushed = enterPassthroughLocked(.svNoFinalTimeout) }
                let wf = whisperFinals
                let saf = saFinalsSinceWhisper
                lock.unlock()
                for q in flushed { emit?(q) }
                if overflowed {
                    emitE1Telemetry(reason: .svNoFinalTimeout, phase: "soft", afterMs: 0, wFinals: wf, saFinals: saf)
                }
            }
            return
        }
        emit?(p)
    }

    private func monoNow() -> Double { ProcessInfo.processInfo.systemUptime }

    private func enterPassthroughLocked(_ reason: MTE1FallbackReason) -> [[String: Any]] {
        guard !passthrough else { return [] }
        passthrough = true
        passthroughReason = reason
        passthroughAtFed16k = fed16k
        let flushed = pendingSaFinals
        pendingSaFinals.removeAll(keepingCapacity: true)
        pendingSince = nil
        return flushed
    }

    private func maybeEnterPassthrough() {
        lock.lock()
        guard !sessionLockedToSa, !passthrough, let since = pendingSince else {
            lock.unlock()
            return
        }
        let ageMs = Int((monoNow() - since) * 1000.0)
        guard Double(ageMs) >= waitSec * 1000.0 else {
            lock.unlock()
            return
        }
        let flushed = enterPassthroughLocked(.svNoFinalTimeout)
        let wf = whisperFinals
        let saf = saFinalsSinceWhisper
        lock.unlock()
        for p in flushed { emit?(p) }
        emitE1Telemetry(reason: .svNoFinalTimeout, phase: "soft", afterMs: ageMs, wFinals: wf, saFinals: saf)
    }

    private func flushPendingSaFinals() {
        lock.lock()
        let pending = pendingSaFinals
        pendingSaFinals.removeAll(keepingCapacity: true)
        pendingSince = nil
        lock.unlock()
        for p in pending { emit?(p) }
    }

    private func onPcm16(_ pcm: [Float]) {
        lock.lock()
        fed16k += Int64(pcm.count)
        lock.unlock()
#if canImport(SherpaOnnx)
        guard !sessionLockedToSa else { return }
        vad.accept(pcm)
        maybeEnterPassthrough()
#endif
    }

#if canImport(SherpaOnnx)
    private func onWhisperSegment(samples: [Float], startIdx: Int) {
        guard !sessionLockedToSa else { return }
        guard let out = MTE1Whisper.shared.decode(samples: samples) else {
            noteEmptyFinal()
            return
        }
        let text = sanitize(out.text)
        if text.isEmpty {
            noteEmptyFinal()
            return
        }
        let detBase = out.lang.trimmingCharacters(in: CharacterSet(charactersIn: "<|> "))
            .split(separator: "-").first.map(String.init)?.lowercased() ?? ""
        let resolvedBase: String
        if !pinnedLang.isEmpty {
            resolvedBase = pinnedLang
        } else if targetLangs.contains(detBase) {
            resolvedBase = detBase
        } else {
            resolvedBase = targetLangs.first ?? "en"
        }

        segSeq += 1
        let sid = "e1w-\(segSeq)"
        let sr = Double(MTE1VadLock.sampleRate)
        let t0 = Int(Double(startIdx) / sr * 1000.0)
        let t1 = Int(Double(startIdx + samples.count) / sr * 1000.0)

        lock.lock()
        emptyFinalStreak = 0
        let wasPassthrough = passthrough
        let passReason = passthroughReason
        let passAt = passthroughAtFed16k
        let saf = saFinalsSinceWhisper
        whisperFinals += 1
        let wf = whisperFinals
        saFinalsSinceWhisper = 0
        pendingSaFinals.removeAll(keepingCapacity: true)
        pendingSince = nil
        passthrough = false
        passthroughReason = nil
        passthroughAtFed16k = 0
        lock.unlock()

        if wasPassthrough && startIdx < Int(passAt) {
            emitE1Telemetry(reason: passReason ?? .svNoFinalTimeout, phase: "recover",
                            afterMs: 0, wFinals: wf, saFinals: saf, dropped: 1)
            return
        }
        if wasPassthrough {
            emitE1Telemetry(reason: passReason ?? .svNoFinalTimeout, phase: "recover",
                            afterMs: 0, wFinals: wf, saFinals: saf)
        }

        var payload: [String: Any] = [
            "type": "stt-final",
            "locale": localeFor(resolvedBase),
            "text": text,
            "conf": 0.9,
            "seg_id": sid,
            "lane": resolvedBase,
            "kind": "final",
            "range_quality": "exact",
            "t0": t0,
            "t1": t1,
        ]
        if !out.lang.isEmpty { payload["engine_lang"] = out.lang }
        if let gate = sharedEmitGate {
            gate.offer(payload) { [weak self] kept in self?.emit?(kept) }
        } else {
            emit?(payload)
        }
    }
#endif

    private func noteEmptyFinal() {
        lock.lock()
        emptyFinalStreak += 1
        let hit = emptyFinalStreak >= emptyFinalLimit && !passthrough && !sessionLockedToSa
        var flushed: [[String: Any]] = []
        var ageMs = 0
        if hit {
            ageMs = pendingSince.map { Int((monoNow() - $0) * 1000.0) } ?? 0
            flushed = enterPassthroughLocked(.svEmptyFinals)
        }
        let wf = whisperFinals
        let saf = saFinalsSinceWhisper
        lock.unlock()
        guard hit else { return }
        for p in flushed { emit?(p) }
        emitE1Telemetry(reason: .svEmptyFinals, phase: "soft", afterMs: ageMs, wFinals: wf, saFinals: saf)
    }

    private func sanitize(_ s: String) -> String {
        let t = s.trimmingCharacters(in: .whitespacesAndNewlines)
        // 支持拉丁 / 泰文 / 阿拉伯文 / 西里尔 / CJK 字母数字，过滤纯标点噪声。
        let letters = t.unicodeScalars.filter { CharacterSet.alphanumerics.contains($0) }
        return letters.isEmpty ? "" : t
    }

    private func localeFor(_ base: String) -> String {
        for loc in locales {
            let b = loc.split(separator: "-").first.map(String.init)?.lowercased() ?? ""
            if b == base { return loc }
        }
        return base
    }
}
