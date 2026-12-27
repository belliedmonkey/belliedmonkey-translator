// app/native/e1-sensevoice.swift — BEL-451 纯自托管端侧 ASR 管线（domain-design §2.4 规则 12）：
//   1. MTE1SenseVoice：Pack A（SenseVoice-Small v4，全 4 语 zh/en/ja/ko/yue，43× 实时，恒定内存流式下载解包）
//   2. MTSelfHostedTranscriber：彻底移除 Apple SpeechAnalyzer / DictationTranscriber / 5 名额限额后的统一识别会话：
//      - 唯一音频入口：MTAudioBridge.shared.micSink → Silero VAD v5 → MTUtteranceFinalizer → MTDeviceSmartTurn (BM12) + ECAPA LID
//      - 实时流式吐字：独立串行队列 Rolling Draft + MTRollingDraftStabilizer (LocalAgreement-2 稳定前缀防抖)
//      - 严格 Single-Offline-ASR-in-RAM 互斥驻留与内存告警自动逐出
//      - 零 @available(iOS 26.0, macOS 26.0, *)，原生下探至 iOS 16.4 / macOS 13.3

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

// MARK: - 音频/端点与封闭错误原因枚举（零自由文本）

enum MTE1VadLock {
    static let armName = "sil0.5_thr0.3_max8"
    static let minSilenceDuration: Float = 0.5
    static let threshold: Float = 0.3
    static let maxSpeechDuration: Float = 8.0
    static let minSpeechDuration: Float = 0.25
    static let windowSize: Int = 512
    static let sampleRate: Int32 = 16000
}

enum MTE1FallbackReason: String {
    case modelNotReady = "model_not_ready"
    case modelShaMismatch = "model_sha_mismatch"
    case downloadFailed = "download_failed"
    case loadFailed = "load_failed"
    case initTimeout = "init_timeout"
    case oom = "oom"
    case diskFull = "disk"
    case sherpaUnavailable = "sherpa_unavailable"
}

// MARK: - Pack A：SenseVoice-Small v4 宿主（Application Support/mt-sensevoice/，全 4 语 zh/en/ja/ko/yue）

#if canImport(SherpaOnnx)
final class MTE1SenseVoice {
    static let shared = MTE1SenseVoice()

    struct Model {
        let dir: String
        let model: String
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
            samples.withUnsafeBufferPointer { buf in
                guard let base = buf.baseAddress else { return }
                SherpaOnnxAcceptWaveformOffline(stream, Int32(sampleRate), base, Int32(samples.count))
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

    /// 显式释放驻留内存（Single-Offline-ASR-in-RAM 不变量：Pack B 加载前及系统内存告警时调用）。
    func unload() {
        stateLock.lock()
        reco = nil
        stateLock.unlock()
    }

    var root: URL {
        FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("mt-sensevoice", isDirectory: true)
    }

    private func parse(_ v: Any?) -> [Model] {
        guard let list = v as? [[String: Any]] else { return [] }
        return list.compactMap { m in
            guard let dir = m["dir"] as? String,
                  let model = m["model"] as? String,
                  let tokens = m["tokens"] as? String else { return nil }
            let fs = (m["files"] as? [[String: Any]] ?? []).compactMap { f -> (String, String, String?, String, Int)? in
                guard let p = f["path"] as? String, let u = f["url"] as? String, let s = f["sha256"] as? String else { return nil }
                return (p, u, f["urlAlt"] as? String, s, (f["size"] as? Int) ?? 0)
            }
            return Model(dir: dir, model: model, tokens: tokens, files: fs)
        }
    }

    private func installed(_ m: Model) -> Bool {
        let d = root.appendingPathComponent(m.dir, isDirectory: true)
        let fm = FileManager.default
        for f in m.files where f.path.hasSuffix(".zip") || f.path.hasSuffix(".aar") {
            guard fm.fileExists(atPath: d.appendingPathComponent(".installed-" + f.sha256.lowercased()).path) else { return false }
        }
        return fm.fileExists(atPath: d.appendingPathComponent(m.model).path)
            && fm.fileExists(atPath: d.appendingPathComponent(m.tokens).path)
    }

    /// 探针用：纯磁盘检查，不触发下载，不建识别器。
    func isInstalled(models v: Any?) -> Bool {
        let parsed = parse(v)
        if let m = parsed.first {
            stateLock.withLock { models = parsed }
            return installed(m)
        }
        // 容错：未传清单时扫描已知默认目录是否存在有效模型文件（供快速探针）。
        let d = root.appendingPathComponent("sherpa-onnx-sense-voice", isDirectory: true)
        let fm = FileManager.default
        return fm.fileExists(atPath: d.appendingPathComponent("model.int8.onnx").path)
            && fm.fileExists(atPath: d.appendingPathComponent("tokens.txt").path)
    }

    func diskBytes() -> Int64 {
        MTStoragePreflight.directorySizeBytes(root)
    }

    /// 一键清理（设置页空间管理）。
    @discardableResult
    func removeInstalled() -> Bool {
        unload()
        MTModelPreload.clearInstalledMirror(appGroupId: MTVaultNames.group, dirName: "sherpa-onnx-sense-voice")
        let fm = FileManager.default
        guard fm.fileExists(atPath: root.path) else { return true }
        return (try? fm.removeItem(at: root)) != nil
    }

    /// 供 `stt-assets` 显式调用的带进度流式安装（BEL-455 恒定内存 + 磁盘预检 + 备源回退）。
    func installAsync(models v: Any?, progress: @escaping (Double) -> Void) async throws {
        let parsed = parse(v)
        guard let m = parsed.first else { throw URLError(.badURL) }
        stateLock.withLock { models = parsed }
        if installed(m) { progress(1.0); return }
        try await downloadAndInstall(m, progress: progress)
    }

    /// 同步就绪检查：按目标 language（单语 "zh"/"en"/"ja"/"ko" 或双语 "auto"）武装识别器。
    @discardableResult
    func ensureReady(models v: Any?, language: String = "auto", reason: inout MTE1FallbackReason?) -> Bool {
        let parsed = parse(v)
        let effectiveModel: Model?
        if let m = parsed.first {
            stateLock.withLock { models = parsed }
            effectiveModel = m
        } else {
            stateLock.lock(); effectiveModel = models.first; stateLock.unlock()
        }
        guard let m = effectiveModel else {
            reason = .modelNotReady
            return false
        }
        if !installed(m) {
            startDownloadIfNeeded(m)
            reason = .modelNotReady
            return false
        }
        let targetLang = language.isEmpty ? "auto" : language
        stateLock.lock()
        if let existing = reco, existing.language == targetLang {
            stateLock.unlock()
            return true
        }
        // 切语言重建前先释放旧句柄，避免两份 239 MB 权重重叠。
        reco = nil
        stateLock.unlock()

        // Single-Offline-ASR-in-RAM：加载 Pack A 前先释放所有其它离线 ASR 实例，防 iOS jetsam。
        MTE1Whisper.shared.unload()
        MTE1Parakeet.shared.unload()
        MTE1Qwen3Asr.shared.unload()

        let d = root.appendingPathComponent(m.dir, isDirectory: true)
        let sv = sherpaOnnxOfflineSenseVoiceModelConfig(
            model: d.appendingPathComponent(m.model).path,
            language: targetLang,
            useInverseTextNormalization: true)
        let modelCfg = sherpaOnnxOfflineModelConfig(
            tokens: d.appendingPathComponent(m.tokens).path,
            numThreads: 2,
            provider: "cpu",
            modelType: "sense_voice",
            senseVoice: sv)
        let feat = sherpaOnnxFeatureConfig()
        var cfg = sherpaOnnxOfflineRecognizerConfig(featConfig: feat, modelConfig: modelCfg)
        guard let ptr = SherpaOnnxCreateOfflineRecognizer(&cfg) else {
            reason = .loadFailed
            return false
        }
        stateLock.lock()
        reco = Reco(ptr: ptr, language: targetLang)
        stateLock.unlock()
        return true
    }

    private func setDownloading(_ v: Bool) {
        stateLock.lock(); downloading = v; stateLock.unlock()
    }

    private func startDownloadIfNeeded(_ m: Model) {
        stateLock.lock()
        if downloading { stateLock.unlock(); return }
        downloading = true
        stateLock.unlock()
        Task {
            defer { self.setDownloading(false) }
            try? await self.downloadAndInstall(m) { _ in }
        }
    }

    private func downloadAndInstall(_ m: Model, progress: @escaping (Double) -> Void) async throws {
        let d = root.appendingPathComponent(m.dir, isDirectory: true)
        var staging: URL?
        let preloadRoots = MTModelPreload.defaultSearchRoots(appGroupId: MTVaultNames.group)
        for f in m.files where f.path.hasSuffix(".zip") || f.path.hasSuffix(".aar") {
            do {
                // BEL-455：优先消费 Background Assets App Group 收件箱或 Bundle 预装包（零流量、恒定内存流式解压）。
                if try MTModelPreload.seedArchiveIfAvailable(
                    fileName: f.path,
                    dirName: m.dir,
                    expectedSha256: f.sha256,
                    expectedSize: Int64(f.size),
                    destinationDir: d,
                    searchRoots: preloadRoots,
                    appGroupId: MTVaultNames.group
                ) {
                    progress(1.0)
                    continue
                }
                let unpackedEst = Int64(max(f.size * 2, f.size))
                try MTStoragePreflight.requireSpace(at: d, unpackedBytes: unpackedEst)
                let candidates = [f.url, f.urlAlt].compactMap { $0 }.filter { !$0.isEmpty }
                var fetchedTmp: URL?
                var lastErr: Error = URLError(.badURL)
                for raw in candidates {
                    guard let url = URL(string: raw) else { continue }
                    do {
                        let tmp = try await MTDeviceSpeech.fetch(url, expectedSize: Int64(f.size)) { frac in
                            progress(min(0.95, max(0.0, frac * 0.95)))
                        }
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
                        if error is MTModelGateFailure { throw error }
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
                MTModelPreload.recordInstalledMirror(appGroupId: MTVaultNames.group, dirName: m.dir, sha256: f.sha256)
                progress(1.0)
            } catch {
                if let s = staging { try? FileManager.default.removeItem(at: s) }
                throw error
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

// MARK: - 统一纯自托管实时转写器（BEL-451：零 Apple SA、滚动草稿 + LocalAgreement-2 + Smart Turn BM12）

final class MTSelfHostedTranscriber {
    var emit: (([String: Any]) -> Void)?

    private let locales: [String]
    private let vadLevel: Double
    private let senseVoiceModels: Any?
    private let whisperModels: Any?
    private let parakeetModels: Any?
    private let qwen3Models: Any?
    private let preferredPack: MTAsrPackKind?
    private let emitGate: MTDeviceEmitGate?
    private let finalizer: MTUtteranceFinalizer

    private let setupQueue = DispatchQueue(label: "mt.asr.setup", qos: .userInitiated)
    private let decodeQueue = DispatchQueue(label: "mt.asr.decode", qos: .userInitiated)
    private let bufLock = NSLock()

    private var activePlan: MTAsrRoutePlan
    private var draftPolicy: MTRollingDraftPolicy
    private let stabilizer = MTRollingDraftStabilizer()

    // 音频状态（bufLock 保护，仅微秒级持有）
    private var stopped = false
    private var fedSamples: Int64 = 0
    private var preRoll: [Float] = []
    private let preRollCap = 8000               // 500 ms @ 16 kHz，保住句首轻辅音/短起音（如 "Sure,"）
    private var utterBuf: [Float] = []
    private let utterCap = 224_000              // 14 s 上限（~0.9 MB），防长独白内存膨胀
    private var utterStartFed: Int64 = 0
    private var utteranceEpoch: Int = 0
    private var draftBusy = false
    private var finalPending = false
    private var lastDraftAt: Double = 0
    private var lastDraftWallSec: Double = 0
    private var consecutiveSlowDrafts: Int = 0
    private var segSeq: Int = 0
    private var lockedLang: String? = nil

    init(locales: [String],
         vadMs: Double,
         vadLevel: Double,
         senseVoiceModels: Any? = nil,
         whisperModels: Any? = nil,
         parakeetModels: Any? = nil,
         qwen3Models: Any? = nil,
         preferredPack: MTAsrPackKind? = nil,
         emitPolicy: String? = nil) {
        self.locales = locales
        self.vadLevel = vadLevel
        self.senseVoiceModels = senseVoiceModels
        self.whisperModels = whisperModels
        self.parakeetModels = parakeetModels
        self.qwen3Models = qwen3Models
        self.preferredPack = preferredPack
        self.finalizer = MTUtteranceFinalizer(vadMs: vadMs, vadLevel: vadLevel)
        self.emitGate = (emitPolicy == "conv-stretch-gate") ? MTDeviceEmitGate(holdMs: 0.6) : nil
        let caps = MTHardwareCaps.current()
        var installed: Set<MTAsrPackKind> = [.packASenseVoice, .packBWhisper]
#if canImport(SherpaOnnx)
        if MTE1Parakeet.shared.isInstalled(models: parakeetModels) { installed.insert(.euParakeet) }
        if MTE1Qwen3Asr.shared.isInstalled(models: qwen3Models) { installed.insert(.flagshipQwen3) }
#endif
        let plan = MTAsrRouter.route(locales: locales, tier: caps.tier, preferredPack: preferredPack, installedPacks: installed)
        self.activePlan = plan
        self.draftPolicy = MTRollingDraftPolicy.forPack(plan.pack)
        self.preRoll.reserveCapacity(preRollCap + 1024)
        self.utterBuf.reserveCapacity(32_000)
    }

    func start() {
        setupQueue.async { [weak self] in
            guard let self else { return }
            self.bufLock.lock()
            let alreadyStopped = self.stopped
            let plan = self.activePlan
            self.bufLock.unlock()
            guard !alreadyStopped else { return }

#if canImport(SherpaOnnx)
            var reason: MTE1FallbackReason?
            let armed: Bool
            switch plan.pack {
            case .packASenseVoice:
                armed = MTE1SenseVoice.shared.ensureReady(
                    models: self.senseVoiceModels,
                    language: plan.engineLang,
                    reason: &reason)
            case .packBWhisper:
                armed = MTE1Whisper.shared.ensureReady(
                    models: self.whisperModels,
                    language: plan.engineLang,
                    reason: &reason)
            case .euParakeet:
                armed = MTE1Parakeet.shared.ensureReady(
                    models: self.parakeetModels,
                    reason: &reason)
            case .flagshipQwen3:
                armed = MTE1Qwen3Asr.shared.ensureReady(
                    models: self.qwen3Models,
                    reason: &reason)
            }
            guard armed else {
                let failCode = (reason == .modelNotReady) ? "assets" : (reason?.rawValue ?? "load")
                self.emit?([
                    "type": "stt-state",
                    "state": "failed",
                    "reason": failCode,
                    "asr_pack": plan.pack.rawValue,
                ])
                return
            }

            self.bufLock.lock()
            if self.stopped {
                self.bufLock.unlock()
                return
            }
            self.finalizer.reset()
            MTDeviceSmartTurn.shared.reset()
            MTDeviceSpeechEnhancer.shared.reset()
            MTDeviceSpeaker.shared.resetSession()
            self.bufLock.unlock()

            MTAudioBridge.shared.micSink = { [weak self] buffer in
                self?.feed(buffer)
            }
            self.emit?([
                "type": "stt-state",
                "state": "ready",
                "asr_pack": plan.pack.rawValue,
                "rolling": plan.isFastRolling,
            ])
#else
            self.emit?([
                "type": "stt-state",
                "state": "unsupported",
                "reason": MTE1FallbackReason.sherpaUnavailable.rawValue,
            ])
#endif
        }
    }

    func setLockedLang(_ lang: String?) {
        bufLock.lock()
        lockedLang = lang.map { MTAsrRouter.baseCode($0) }
        bufLock.unlock()
        emitGate?.setLockedLang(lang)
    }

    func cut() {
        emitGate?.flush { [weak self] kept in self?.emit?(kept) }
        bufLock.lock()
        let isStopped = stopped
        let fed = fedSamples
        bufLock.unlock()
        guard !isStopped else { return }
        if let at = MTDeviceSmartTurn.shared.manualCut(fed: fed, finalizer: finalizer) {
            finalizeUtterance(cutSample: at)
            MTDeviceLid.shared.finish()
        }
    }

    func stop() {
        bufLock.lock()
        stopped = true
        utteranceEpoch += 1
        utterBuf.removeAll(keepingCapacity: false)
        preRoll.removeAll(keepingCapacity: false)
        draftBusy = false
        finalPending = false
        lastDraftWallSec = 0
        consecutiveSlowDrafts = 0
        bufLock.unlock()

        MTAudioBridge.shared.micSink = nil
        finalizer.reset()
        MTDeviceLid.shared.reset()
        MTDeviceVad.shared.reset()
        MTDeviceSmartTurn.shared.reset()
        MTDeviceSpeechEnhancer.shared.reset()
        MTDeviceSpeaker.shared.resetSession()
        emitGate?.flush { [weak self] kept in self?.emit?(kept) }
        emitGate?.cancel()
        decodeQueue.async { [weak self] in
            self?.stabilizer.reset()
        }
    }

    // MARK: - 实时音频前级（Tap 线程：零阻塞、零推理）

    private func feed(_ buffer: AVAudioPCMBuffer) {
#if canImport(SherpaOnnx)
        let rms = MTAudioBridge.rms(buffer)
        guard let pcm = MTDeviceLid.shared.pcm16(buffer), !pcm.isEmpty else { return }
        // BEL-470 双分支拓扑（domain-design §2.4 Rule 13）：
        //   Branch A（pcm，原始未动）→ ASR（preRoll / utterBuf）与 ECAPA 12-Lang LID；
        //   Branch B（vadPcm，GTCRN-2x OA alpha=0.75，未安装时零开销透传 raw）→ 仅喂 Silero VAD v5 与 Smart Turn BM12。
        let vadPcm = MTDeviceSpeechEnhancer.shared.enhanceBranchB(pcm)
        let speech = MTDeviceVad.shared.accept(vadPcm, fallback: rms > vadLevel)
        let sileroSpeech = MTDeviceVad.shared.lastSileroSignal
        MTDeviceLid.shared.feed(pcm, speech: speech)
        // BEL-474：自声录样同样严格只消费 Branch A Raw（仅在用户主动触发录样时接收，平时零开销）。
        MTDeviceSpeaker.shared.captureEnrollFrame(pcm, speech: speech)

        let dtMs = Double(pcm.count) / 16.0
        var shouldFinalizeCut: Int64? = nil
        var draftSnapshot: ([Float], Int, MTAsrRoutePlan)? = nil

        bufLock.lock()
        if stopped {
            bufLock.unlock()
            return
        }
        fedSamples += Int64(pcm.count)
        let fedNow = fedSamples
        let step = finalizer.step(rms: rms, dtMs: dtMs, fed: fedNow, sileroSpeech: sileroSpeech)

        if finalizer.hasPendingSpeech || step.speechActive {
            if utterBuf.isEmpty {
                utterStartFed = max(0, fedNow - Int64(pcm.count) - Int64(preRoll.count))
                if !preRoll.isEmpty {
                    utterBuf.append(contentsOf: preRoll)
                    preRoll.removeAll(keepingCapacity: true)
                }
                lastDraftAt = ProcessInfo.processInfo.systemUptime
            }
            if utterBuf.count < utterCap {
                let avail = utterCap - utterBuf.count
                if pcm.count <= avail {
                    utterBuf.append(contentsOf: pcm)
                } else {
                    utterBuf.append(contentsOf: pcm.prefix(avail))
                }
            }
        } else {
            // 纯静音态保留 200 ms 环形 pre-roll，保住开口首音节。
            preRoll.append(contentsOf: pcm)
            if preRoll.count > preRollCap {
                preRoll.removeFirst(preRoll.count - preRollCap)
            }
        }

        let turnPcm = vadPcm.isEmpty ? pcm : vadPcm
        if let cut = MTDeviceSmartTurn.shared.observe(
            pcm16: turnPcm, dtMs: dtMs, fed: fedNow,
            sileroSpeech: sileroSpeech, step: step, finalizer: finalizer
        ) {
            shouldFinalizeCut = cut
        } else if !utterBuf.isEmpty {
            let speechSec = Double(utterBuf.count) / 16000.0
            let now = ProcessInfo.processInfo.systemUptime
            if draftPolicy.shouldFire(
                speechSec: speechSec,
                elapsedSinceLastSec: now - lastDraftAt,
                isBusy: draftBusy,
                finalPending: finalPending,
                lastDecodeWallSec: lastDraftWallSec,
                consecutiveSlowCount: consecutiveSlowDrafts
            ) {
                draftBusy = true
                lastDraftAt = now
                let maxSamples = Int(draftPolicy.maxWindowSec * 16000.0)
                let slice = utterBuf.count > maxSamples ? Array(utterBuf.suffix(maxSamples)) : utterBuf
                draftSnapshot = (slice, utteranceEpoch, activePlan)
            }
        }
        bufLock.unlock()

        if let cut = shouldFinalizeCut {
            finalizeUtterance(cutSample: cut)
            MTDeviceLid.shared.finish()
        } else if let (samples, epoch, plan) = draftSnapshot {
            runRollingDraft(samples: samples, epoch: epoch, plan: plan)
        }
#endif
    }

#if canImport(SherpaOnnx)
    private func runRollingDraft(samples: [Float], epoch: Int, plan: MTAsrRoutePlan) {
        decodeQueue.async { [weak self] in
            guard let self else { return }
            defer {
                self.bufLock.lock()
                self.draftBusy = false
                self.bufLock.unlock()
            }
            self.bufLock.lock()
            let stale = self.stopped || self.finalPending || (epoch != self.utteranceEpoch)
            let locked = self.lockedLang
            let curSeq = self.segSeq + 1
            self.bufLock.unlock()
            guard !stale else { return }

            // 与定稿一致在尾部补 160 ms 静音，避免 CTC 在截断音节上吐出半词/复读伪影（如 Termin / terminalminal）。
            var padded = samples
            padded.append(contentsOf: repeatElement(Float(0), count: 2560))
            let tDec0 = ProcessInfo.processInfo.systemUptime
            guard let out = self.decodeWithPlan(plan, samples: padded) else { return }
            let wallSec = max(0.0, ProcessInfo.processInfo.systemUptime - tDec0)
            self.bufLock.lock()
            self.lastDraftWallSec = wallSec
            if wallSec >= self.draftPolicy.degradeThresholdSec {
                self.consecutiveSlowDrafts += 1
            } else if wallSec <= self.draftPolicy.degradeThresholdSec * 0.7 {
                self.consecutiveSlowDrafts = 0
            }
            self.bufLock.unlock()

            // 推理返回后再次检查 epoch，杜绝旧草稿覆写已定稿句子。
            self.bufLock.lock()
            let staleAfter = self.stopped || self.finalPending || (epoch != self.utteranceEpoch)
            self.bufLock.unlock()
            guard !staleAfter else { return }

            let resolvedBase = self.resolveBaseLang(locked: locked, plan: plan, engineLang: out.lang)
            let cleaned = MTAsrRouter.cleanCjkSpaces(out.text, lang: resolvedBase)
            let deduped = MTRepetitionLoopGuard.sanitizeRepeatedText(cleaned, lang: resolvedBase).text
            let sanitized = self.sanitize(deduped)
            guard !sanitized.isEmpty else { return }

            let stableText = self.stabilizer.update(sanitized)
            guard !stableText.isEmpty else { return }

            let loc = self.localeFor(resolvedBase)
            MTDeviceLid.shared.noteText(locale: loc, isFinal: false, conf: -1, text: stableText)
            self.emitGate?.notePartial(locale: loc, text: stableText)
            self.emit?([
                "type": "stt-partial",
                "locale": loc,
                "text": stableText,
                "conf": -1,
                "seg_id": "sh-\(curSeq)",
                "lane": resolvedBase,
                "kind": "partial",
                "range_quality": "approx",
                "asr_pack": plan.pack.rawValue,
            ])
        }
    }

    private func finalizeUtterance(cutSample: Int64) {
        bufLock.lock()
        guard !stopped else { bufLock.unlock(); return }
        utteranceEpoch += 1
        let samples = utterBuf
        let startFed = utterStartFed
        utterBuf.removeAll(keepingCapacity: true)
        preRoll.removeAll(keepingCapacity: true)
        guard !samples.isEmpty else {
            bufLock.unlock()
            return
        }
        finalPending = true
        lastDraftWallSec = 0
        consecutiveSlowDrafts = 0
        segSeq += 1
        let sid = "sh-\(segSeq)"
        let plan = activePlan
        let locked = lockedLang
        bufLock.unlock()

        // 末尾补 160 ms 静音，保证 CTC/Whisper 尾音节完整吐出。
        var padded = samples
        padded.append(contentsOf: repeatElement(Float(0), count: 2560))

        let t0 = Int(Double(startFed) / 16.0)
        let t1 = max(t0 + 1, Int(Double(max(cutSample, startFed + Int64(samples.count))) / 16.0))

        decodeQueue.async { [weak self] in
            guard let self else { return }
            defer {
                self.stabilizer.reset()
                self.bufLock.lock()
                self.finalPending = false
                self.bufLock.unlock()
            }
            self.bufLock.lock()
            let isStopped = self.stopped
            self.bufLock.unlock()
            guard !isStopped else { return }

            guard let out = self.decodeWithPlan(plan, samples: padded) else { return }
            let resolvedBase = self.resolveBaseLang(locked: locked, plan: plan, engineLang: out.lang)
            let cleaned = MTAsrRouter.cleanCjkSpaces(out.text, lang: resolvedBase)
            let deduped = MTRepetitionLoopGuard.sanitizeRepeatedText(cleaned, lang: resolvedBase).text
            let text = self.sanitize(deduped)
            guard !text.isEmpty else { return }

            let loc = self.localeFor(resolvedBase)
            MTDeviceLid.shared.noteText(locale: loc, isFinal: true, conf: 0.9, text: text)

            var payload: [String: Any] = [
                "type": "stt-final",
                "locale": loc,
                "text": text,
                "conf": 0.9,
                "seg_id": sid,
                "lane": resolvedBase,
                "kind": "final",
                "range_quality": "exact",
                "t0": t0,
                "t1": t1,
                "asr_pack": plan.pack.rawValue,
            ]
            if !out.lang.isEmpty { payload["engine_lang"] = out.lang }
            // BEL-474（规则 16）：可选增量说话人标签，仅消费 Branch A Raw `samples`（严禁 GTCRN Branch B），
            // 未开启/未装/逐出/短于 2.5 s 硬门槛时省略字段，Collector 忽略。
            if let spk = MTDeviceSpeaker.shared.identifyUtterance(rawPcm16: samples) {
                payload["speakerId"] = spk.speakerId
                payload["speakerConf"] = spk.speakerConf
            }
            if let gate = self.emitGate {
                gate.offer(payload) { [weak self] kept in self?.emit?(kept) }
            } else {
                self.emit?(payload)
            }
        }
    }

    private func decodeWithPlan(_ plan: MTAsrRoutePlan, samples: [Float]) -> (text: String, lang: String)? {
        switch plan.pack {
        case .packASenseVoice:
            return MTE1SenseVoice.shared.decode(samples: samples)
        case .packBWhisper:
            return MTE1Whisper.shared.decode(samples: samples)
        case .euParakeet:
            return MTE1Parakeet.shared.decode(samples: samples)
        case .flagshipQwen3:
            return MTE1Qwen3Asr.shared.decode(samples: samples)
        }
    }
#endif

    private func resolveBaseLang(locked: String?, plan: MTAsrRoutePlan, engineLang: String) -> String {
        if let l = locked, !l.isEmpty { return l }
        if plan.activeBases.count == 1 { return plan.activeBases[0] }
        let det = MTAsrRouter.baseCode(engineLang)
        if !det.isEmpty && plan.activeBases.contains(det) { return det }
        let lid = MTAsrRouter.baseCode(MTDeviceLid.shared.latestDecidedLang)
        if !lid.isEmpty && plan.activeBases.contains(lid) { return lid }
        return plan.activeBases.first ?? "zh"
    }

    private func sanitize(_ s: String) -> String {
        let t = s.trimmingCharacters(in: .whitespacesAndNewlines)
        let letters = t.unicodeScalars.filter { CharacterSet.alphanumerics.contains($0) }
        return letters.isEmpty ? "" : t
    }

    private func localeFor(_ base: String) -> String {
        for loc in locales {
            if MTAsrRouter.baseCode(loc) == base { return loc }
        }
        return base
    }
}
