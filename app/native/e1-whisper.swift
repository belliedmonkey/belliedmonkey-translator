// app/native/e1-whisper.swift — BEL-413 / BEL-450 / BEL-451 Pack B Whisper 12-Lang 宿主（domain-design §2.4 规则 12）：
//
// 角色：负责大肚猴 12 语白名单中非 SenseVoice 8 门语言（th/ar/ru/fr/de/es/pt/it）以及跨包双语回放
// （BEL-450 v3 全 4 语 zh/en/ja/ko 回放，消灭跨包韩/日灾难性遗忘），与 Pack A 严格互斥驻留内存。
//
// 核心不变量：
//   1. Single-Offline-ASR-in-RAM：加载 Pack B 前强制卸载 Pack A（MTE1SenseVoice.shared.unload()），
//      加载 Pack A 前强制卸载 Pack B（MTE1Whisper.shared.unload()），防止 iOS jetsam。
//   2. 实测钉死（iPhone 14 Pro + sherpa-onnx 1.13.8）：该版本解码器按 `floor(audio_sec * 6)` 硬截断 token 数，
//      对多字节 UTF-8 BPE 密集语种（th/ar/ru 与多语 ""）追加尾部静音（≤29.5s），借 20/20 零幻觉特性将有效预算扩至 ≥12 tok/s。
//   3. 恒定内存流式下载校验解包（BEL-455：MTStoragePreflight + MTStreamHash + MTStreamArchive），支持一键删除与磁盘体积统计。
//   4. 零 Apple SpeechAnalyzer / 零 @available(iOS 26.0, macOS 26.0, *)，原生下探至 iOS 16.4 / macOS 13.3。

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

enum MTE1WhisperConst {
    /// Pack B 专属的 8 门非 SenseVoice 语言基码（v3 同时完整回放 zh/en/ja/ko 以支撑跨包单驻留双语）。
    static let supportedLangs: Set<String> = ["th", "ar", "ru", "fr", "de", "es", "pt", "it"]
    /// 前向防御选项：新版 sherpa-onnx 默认 6 tok/s 会截断泰语/阿语 UTF-8 BPE。
    static let maxTokensPerSecond = "24"
    /// 实测钉死（sherpa-onnx 1.13.8）：对密集 UTF-8 BPE 语种及多语自动模式追加尾部静音扩充预算。
    static let denseTokenLangs: Set<String> = ["th", "ar", "ru", ""]
    static let maxWhisperSeconds: Double = 29.5
    static let numThreads: Int32 = 2
}

// MARK: - Pack B Whisper 模型宿主（Application Support/mt-whisper/）

#if canImport(SherpaOnnx)
final class MTE1Whisper {
    static let shared = MTE1Whisper()

    struct Model {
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

    var root: URL {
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

    func isInstalled(models v: Any?) -> Bool {
        let parsed = parse(v)
        if let m = parsed.first {
            stateLock.withLock { models = parsed }
            return installed(m)
        }
        let d = root.appendingPathComponent("sherpa-onnx-whisper-small-8lang", isDirectory: true)
        let fm = FileManager.default
        return fm.fileExists(atPath: d.appendingPathComponent("small-encoder.int8.onnx").path)
            && fm.fileExists(atPath: d.appendingPathComponent("small-decoder.int8.onnx").path)
            && fm.fileExists(atPath: d.appendingPathComponent("small-tokens.txt").path)
    }

    func diskBytes() -> Int64 {
        MTStoragePreflight.directorySizeBytes(root)
    }

    @discardableResult
    func removeInstalled() -> Bool {
        unload()
        let fm = FileManager.default
        guard fm.fileExists(atPath: root.path) else { return true }
        return (try? fm.removeItem(at: root)) != nil
    }

    func installAsync(models v: Any?, progress: @escaping (Double) -> Void) async throws {
        let parsed = parse(v)
        guard let m = parsed.first else { throw URLError(.badURL) }
        stateLock.withLock { models = parsed }
        if installed(m) { progress(1.0); return }
        try await downloadAndInstall(m, progress: progress)
    }

    /// 同步就绪检查：先逐出 Pack A，再按目标语言（单语锁定，双语用 ""）建 Whisper 识别器。
    @discardableResult
    func ensureReady(models v: Any?, language: String, reason: inout MTE1FallbackReason?) -> Bool {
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

        stateLock.lock()
        if let existing = reco, existing.language == language {
            stateLock.unlock()
            return true
        }
        reco = nil
        stateLock.unlock()

        // Single-Offline-ASR-in-RAM：加载 Pack B 前先释放所有其它离线 ASR 实例。
        MTE1SenseVoice.shared.unload()
        MTE1Parakeet.shared.unload()
        MTE1Qwen3Asr.shared.unload()

        let d = root.appendingPathComponent(m.dir, isDirectory: true)
        let encPath = d.appendingPathComponent(m.encoder).path
        let decPath = d.appendingPathComponent(m.decoder).path
        let tokPath = d.appendingPathComponent(m.tokens).path

        let whisperCfg = sherpaOnnxOfflineWhisperModelConfig(
            encoder: encPath,
            decoder: decPath,
            language: language,
            task: "transcribe",
            tailPaddings: -1)
        let modelCfg = sherpaOnnxOfflineModelConfig(
            tokens: tokPath,
            whisper: whisperCfg,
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
        for f in m.files where f.path.hasSuffix(".zip") || f.path.hasSuffix(".aar") {
            do {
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
