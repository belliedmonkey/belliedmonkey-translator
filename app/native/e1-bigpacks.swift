// app/native/e1-bigpacks.swift — BEL-452（欧语大包 Parakeet TDT 0.6B v3）& BEL-453（旗舰 12 语 Qwen3-ASR 0.6B）。
//
// 架构红线（domain-design §2.4 规则 12(b)(c) + 2026-12-19 原生 Apple Silicon 实测裁定）：
//   1. 零二进制升级：直接复用仓库现役 vendored SherpaOnnxC 1.13.8 + onnxruntime 1.28.2。
//   2. Single-Offline-ASR-in-RAM：任意大包加载前强制卸载 Pack A / Pack B 及另一大包，严禁双大模型并驻。
//   3. Parakeet TDT 0.6B v3 INT8（BEL-452）：
//      - 覆盖 en/fr/de/es/it/pt/ru（6 欧语语义 WER 0.0%、36× 实时、静音守卫 6/6 全通过、CC-BY-4.0）。
//      - 硬件准入：high_spec（≥8 GB RAM）与 desktop_pro（Mac / ≥16 GB iPad Pro）；不回传语种，配合 ECAPA LID。
//   4. Qwen3-ASR 0.6B INT8（BEL-453）：
//      - 覆盖全 12 语（8.2× 实时、静音守卫 6/6 全通过、BEL-393 泰/阿零复读循环、Apache-2.0）。
//      - 硬件准入：仅 desktop_pro（Apple Silicon Mac / ≥16 GB iPad Pro）；严禁套用 Whisper 2× 尾静音填充。
//   5. Whisper-large-v3-turbo INT8 已因 0/5 静音幻觉、28.1% 中文 CER、6 tok/s 截断与 2.29 GB 峰值内存淘汰，不接入。
//
// 由 scripts/sync-app-assets.js 紧随 e1-whisper.swift 贴入 ViewController.swift。
import Foundation
#if os(iOS)
import UIKit
#endif
#if canImport(SherpaOnnx)
import SherpaOnnx
#endif

#if canImport(SherpaOnnx)

// MARK: - BEL-452：Parakeet TDT 0.6B v3 INT8（欧语大包，Application Support/mt-parakeet/）

final class MTE1Parakeet {
    static let shared = MTE1Parakeet()

    struct Model {
        struct File { let path: String; let url: String; let urlAlt: String?; let sha256: String; let size: Int }
        let dir: String
        let encoder: String
        let decoder: String
        let joiner: String
        let tokens: String
        let files: [File]
    }

    private let root: URL = {
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        return base.appendingPathComponent("mt-parakeet", isDirectory: true)
    }()

    private let stateLock = NSLock()
    private var models: [Model] = []
    private var recognizer: SherpaOnnxOfflineRecognizer?
    private var loadedDir: String = ""
    private var downloading = false
    /// BEL-509：停译空闲 120s 自动卸载 1.20 GB Parakeet 会话，释放常驻内存（macOS/iOS 均生效）。
    private lazy var idleEvictor = MTAsrIdleEvictor(timeoutSec: 120.0) { [weak self] in
        self?.unload()
    }

    private init() {
#if os(iOS)
        NotificationCenter.default.addObserver(
            forName: UIApplication.didReceiveMemoryWarningNotification,
            object: nil, queue: nil
        ) { [weak self] _ in self?.unload() }
#endif
    }

    func parse(_ v: Any?) -> [Model] {
        let arr: [[String: Any]]
        if let a = v as? [[String: Any]] { arr = a }
        else if let d = v as? [String: Any] { arr = [d] }
        else { return [] }
        return arr.compactMap { d in
            guard let dir = d["dir"] as? String, !dir.isEmpty,
                  let enc = d["encoder"] as? String, !enc.isEmpty,
                  let dec = d["decoder"] as? String, !dec.isEmpty,
                  let join = d["joiner"] as? String, !join.isEmpty,
                  let tok = d["tokens"] as? String, !tok.isEmpty,
                  let fs = d["files"] as? [[String: Any]], !fs.isEmpty else { return nil }
            let files: [Model.File] = fs.compactMap { f in
                guard let p = f["path"] as? String, !p.isEmpty,
                      let u = f["url"] as? String, !u.isEmpty,
                      let s = f["sha256"] as? String, !s.isEmpty else { return nil }
                let alt = (f["urlAlt"] as? String).flatMap { $0.isEmpty ? nil : $0 }
                let sz = (f["size"] as? Int) ?? (f["size"] as? NSNumber)?.intValue ?? 0
                return Model.File(path: p, url: u, urlAlt: alt, sha256: s, size: sz)
            }
            guard !files.isEmpty else { return nil }
            return Model(dir: dir, encoder: enc, decoder: dec, joiner: join, tokens: tok, files: files)
        }
    }

    func unload() {
        idleEvictor.cancel()
        stateLock.withLock {
            recognizer = nil
            loadedDir = ""
        }
    }

    func installed(_ m: Model) -> Bool {
        let d = root.appendingPathComponent(m.dir, isDirectory: true)
        let fm = FileManager.default
        guard fm.fileExists(atPath: d.appendingPathComponent(m.encoder).path),
              fm.fileExists(atPath: d.appendingPathComponent(m.decoder).path),
              fm.fileExists(atPath: d.appendingPathComponent(m.joiner).path),
              fm.fileExists(atPath: d.appendingPathComponent(m.tokens).path) else { return false }
        for f in m.files {
            if !fm.fileExists(atPath: d.appendingPathComponent(".installed-" + f.sha256.lowercased()).path) {
                return false
            }
        }
        return true
    }

    func isInstalled(models v: Any?) -> Bool {
        let parsed = parse(v)
        if let m = parsed.first {
            stateLock.withLock { models = parsed }
            return installed(m)
        }
        let d = root.appendingPathComponent("sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8", isDirectory: true)
        let fm = FileManager.default
        return fm.fileExists(atPath: d.appendingPathComponent("encoder.int8.onnx").path)
            && fm.fileExists(atPath: d.appendingPathComponent("decoder.int8.onnx").path)
            && fm.fileExists(atPath: d.appendingPathComponent("joiner.int8.onnx").path)
            && fm.fileExists(atPath: d.appendingPathComponent("tokens.txt").path)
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

    @discardableResult
    func ensureReady(models v: Any?, reason: inout MTE1FallbackReason?) -> Bool {
        let parsed = parse(v)
        let effectiveModel: Model?
        if let m = parsed.first {
            stateLock.withLock { models = parsed }
            effectiveModel = m
        } else {
            effectiveModel = stateLock.withLock { models.first }
        }
        guard let m = effectiveModel else {
            reason = .modelNotReady
            return false
        }
        let d = root.appendingPathComponent(m.dir, isDirectory: true)
        let alreadyReady = stateLock.withLock { recognizer != nil && loadedDir == d.path }
        if alreadyReady {
            idleEvictor.touch()
            return true
        }
        guard installed(m) else {
            reason = .modelNotReady
            return false
        }
        // Single-Offline-ASR-in-RAM：加载 Parakeet 前强制逐出所有其它离线 ASR 实例。
        MTE1SenseVoice.shared.unload()
        MTE1Whisper.shared.unload()
        MTE1Qwen3Asr.shared.unload()

        let threads = (MTHardwareCaps.current().tier == .desktopPro) ? 4 : 2
        let feat = sherpaOnnxFeatureConfig(sampleRate: Int(MTE1VadLock.sampleRate), featureDim: 80)
        let td = sherpaOnnxOfflineTransducerModelConfig(
            encoder: d.appendingPathComponent(m.encoder).path,
            decoder: d.appendingPathComponent(m.decoder).path,
            joiner: d.appendingPathComponent(m.joiner).path)
        let modelCfg = sherpaOnnxOfflineModelConfig(
            tokens: d.appendingPathComponent(m.tokens).path,
            transducer: td,
            numThreads: threads,
            provider: "cpu",
            modelType: "nemo_transducer")
        var cfg = sherpaOnnxOfflineRecognizerConfig(featConfig: feat, modelConfig: modelCfg)
        let rec = SherpaOnnxOfflineRecognizer(config: &cfg)
        stateLock.withLock {
            recognizer = rec
            loadedDir = d.path
        }
        idleEvictor.touch()
        return true
    }

    private func downloadAndInstall(_ m: Model, progress: @escaping (Double) -> Void) async throws {
        let already = stateLock.withLock {
            if downloading { return true }
            downloading = true
            return false
        }
        if already { return }
        defer { stateLock.withLock { downloading = false } }

        let d = root.appendingPathComponent(m.dir, isDirectory: true)
        let total = max(m.files.reduce(0) { $0 + $1.size }, 1)
        var done = 0
        for f in m.files {
            let unpackedEst = Int64(max(f.size * 2, 700 * 1024 * 1024))
            try MTStoragePreflight.requireSpace(at: d, unpackedBytes: unpackedEst)
            let before = done
            let urls = [f.url, f.urlAlt].compactMap { $0 }.compactMap { URL(string: $0) }
            guard !urls.isEmpty else { throw URLError(.badURL) }
            var tmp: URL?
            var lastErr: Error = URLError(.cannotLoadFromNetwork)
            for url in urls {
                do {
                    let dl = try await MTDeviceSpeech.fetch(url, expectedSize: Int64(f.size)) { frac in
                        let overall = (Double(before) + frac * Double(f.size)) / Double(total)
                        progress(min(0.95, overall))
                    }
                    try MTStreamHash.verifyFile(dl, expectedSha256: f.sha256, expectedSize: Int64(f.size))
                    tmp = dl
                    break
                } catch {
                    lastErr = error
                }
            }
            guard let archiveFile = tmp else { throw lastErr }
            let parent = d.deletingLastPathComponent()
            try FileManager.default.createDirectory(at: parent, withIntermediateDirectories: true)
            let stage = parent.appendingPathComponent(".staging-" + UUID().uuidString, isDirectory: true)
            do {
                try MTStreamArchive.extract(fileAt: archiveFile, archiveName: f.path, into: stage)
                FileManager.default.createFile(
                    atPath: stage.appendingPathComponent(".installed-" + f.sha256.lowercased()).path,
                    contents: Data())
                if FileManager.default.fileExists(atPath: d.path) { try? FileManager.default.removeItem(at: d) }
                try FileManager.default.moveItem(at: stage, to: d)
                try? FileManager.default.removeItem(at: archiveFile)
            } catch {
                try? FileManager.default.removeItem(at: stage)
                try? FileManager.default.removeItem(at: archiveFile)
                throw error
            }
            done += f.size
            progress(min(1.0, Double(done) / Double(total)))
        }
    }

    /// BEL-470 / BEL-461 Scoped Pre-Parakeet Gated AGC（domain-design §2.4 Rule 13）：
    /// 仅作用于 Parakeet TDT 0.6B v3（严禁前置到 SenseVoice 或 ECAPA）。
    /// - 静音 / 极低噪声（activeRMS <= -45.0 dBFS）与正常音量（activeRMS >= -18.0 dBFS）严格原样透传（SIL 5/5 零幻觉）；
    /// - 低音量人声（-45.0 < activeRMS < -18.0 dBFS）线性抬升至 -18.0 dBFS，叠加比例峰值限幅 0.95 防削顶。
    static func applyScopedGatedAgc(_ samples: [Float]) -> [Float] {
        guard !samples.isEmpty else { return samples }
        let frameLen = 320   // 20 ms @ 16 kHz
        let gateLin: Double = 0.005623413251903491   // 10^(-45.0 / 20.0)
        let targetLin: Double = 0.12589254117941673  // 10^(-18.0 / 20.0)
        let peakCeiling: Double = 0.95

        var activeEnergySum: Double = 0
        var activeSampleCount = 0
        var peak: Double = 0

        var idx = 0
        let total = samples.count
        while idx < total {
            let end = min(total, idx + frameLen)
            var frameSq: Double = 0
            for j in idx..<end {
                let a = abs(Double(samples[j]))
                if a > peak { peak = a }
                frameSq += a * a
            }
            let cnt = end - idx
            let frameRms = sqrt(frameSq / Double(max(cnt, 1)))
            if frameRms > gateLin {
                activeEnergySum += frameSq
                activeSampleCount += cnt
            }
            idx = end
        }
        // 静音保护：无有效语音帧或有效总长 < 100 ms（1600 样本）时原样透传。
        guard activeSampleCount >= 1600, peak > 1e-6 else { return samples }
        let activeRms = sqrt(activeEnergySum / Double(activeSampleCount))
        guard activeRms > gateLin && activeRms < targetLin else { return samples }

        let desiredGain = targetLin / activeRms
        let limitedGain = Float(min(desiredGain, peakCeiling / peak))
        guard limitedGain > 1.001 else { return samples }

        var out = [Float](repeating: 0, count: total)
        for i in 0..<total {
            out[i] = max(-1.0, min(1.0, samples[i] * limitedGain))
        }
        return out
    }

    func decode(samples: [Float]) -> (text: String, lang: String)? {
        let rec = stateLock.withLock { recognizer }
        guard let rec, !samples.isEmpty else { return nil }
        idleEvictor.touch()
        let prepared = MTE1Parakeet.applyScopedGatedAgc(samples)
        let res = rec.decode(samples: prepared, sampleRate: Int(MTE1VadLock.sampleRate))
        let txt = res.text.trimmingCharacters(in: .whitespacesAndNewlines)
        return (txt, "")
    }
}

// MARK: - BEL-453：Qwen3-ASR 0.6B INT8（Mac / ≥16 GB iPad Pro 旗舰全 12 语，Application Support/mt-qwen3-asr/）

final class MTE1Qwen3Asr {
    static let shared = MTE1Qwen3Asr()

    struct Model {
        struct File { let path: String; let url: String; let urlAlt: String?; let sha256: String; let size: Int }
        let dir: String
        let convFrontend: String
        let encoder: String
        let decoder: String
        let tokenizerDir: String
        let files: [File]
    }

    private let root: URL = {
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        return base.appendingPathComponent("mt-qwen3-asr", isDirectory: true)
    }()

    private let stateLock = NSLock()
    private var models: [Model] = []
    private var recognizer: SherpaOnnxOfflineRecognizer?
    private var loadedDir: String = ""
    private var downloading = false
    /// BEL-509：停译空闲 120s 自动卸载 1.20 GB Parakeet 会话，释放常驻内存（macOS/iOS 均生效）。
    private lazy var idleEvictor = MTAsrIdleEvictor(timeoutSec: 120.0) { [weak self] in
        self?.unload()
    }

    private init() {
#if os(iOS)
        NotificationCenter.default.addObserver(
            forName: UIApplication.didReceiveMemoryWarningNotification,
            object: nil, queue: nil
        ) { [weak self] _ in self?.unload() }
#endif
    }

    func parse(_ v: Any?) -> [Model] {
        let arr: [[String: Any]]
        if let a = v as? [[String: Any]] { arr = a }
        else if let d = v as? [String: Any] { arr = [d] }
        else { return [] }
        return arr.compactMap { d in
            guard let dir = d["dir"] as? String, !dir.isEmpty,
                  let conv = d["convFrontend"] as? String, !conv.isEmpty,
                  let enc = d["encoder"] as? String, !enc.isEmpty,
                  let dec = d["decoder"] as? String, !dec.isEmpty,
                  let tokDir = d["tokenizerDir"] as? String, !tokDir.isEmpty,
                  let fs = d["files"] as? [[String: Any]], !fs.isEmpty else { return nil }
            let files: [Model.File] = fs.compactMap { f in
                guard let p = f["path"] as? String, !p.isEmpty,
                      let u = f["url"] as? String, !u.isEmpty,
                      let s = f["sha256"] as? String, !s.isEmpty else { return nil }
                let alt = (f["urlAlt"] as? String).flatMap { $0.isEmpty ? nil : $0 }
                let sz = (f["size"] as? Int) ?? (f["size"] as? NSNumber)?.intValue ?? 0
                return Model.File(path: p, url: u, urlAlt: alt, sha256: s, size: sz)
            }
            guard !files.isEmpty else { return nil }
            return Model(dir: dir, convFrontend: conv, encoder: enc, decoder: dec, tokenizerDir: tokDir, files: files)
        }
    }

    func unload() {
        idleEvictor.cancel()
        stateLock.withLock {
            recognizer = nil
            loadedDir = ""
        }
    }

    func installed(_ m: Model) -> Bool {
        let d = root.appendingPathComponent(m.dir, isDirectory: true)
        let fm = FileManager.default
        guard fm.fileExists(atPath: d.appendingPathComponent(m.convFrontend).path),
              fm.fileExists(atPath: d.appendingPathComponent(m.encoder).path),
              fm.fileExists(atPath: d.appendingPathComponent(m.decoder).path),
              fm.fileExists(atPath: d.appendingPathComponent(m.tokenizerDir).path) else { return false }
        for f in m.files {
            if !fm.fileExists(atPath: d.appendingPathComponent(".installed-" + f.sha256.lowercased()).path) {
                return false
            }
        }
        return true
    }

    func isInstalled(models v: Any?) -> Bool {
        let parsed = parse(v)
        if let m = parsed.first {
            stateLock.withLock { models = parsed }
            return installed(m)
        }
        let d = root.appendingPathComponent("sherpa-onnx-qwen3-asr-0.6B-int8", isDirectory: true)
        let fm = FileManager.default
        return fm.fileExists(atPath: d.appendingPathComponent("conv_frontend.onnx").path)
            && fm.fileExists(atPath: d.appendingPathComponent("encoder.int8.onnx").path)
            && fm.fileExists(atPath: d.appendingPathComponent("decoder.int8.onnx").path)
            && fm.fileExists(atPath: d.appendingPathComponent("tokenizer").path)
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

    @discardableResult
    func ensureReady(models v: Any?, reason: inout MTE1FallbackReason?) -> Bool {
        // 硬件护栏（BEL-453 实测 phys_footprint 1.70–2.04 GB）：仅 desktop_pro 允许加载。
        guard MTHardwareCaps.current().tier == .desktopPro else {
            reason = .loadFailed
            return false
        }
        let parsed = parse(v)
        let effectiveModel: Model?
        if let m = parsed.first {
            stateLock.withLock { models = parsed }
            effectiveModel = m
        } else {
            effectiveModel = stateLock.withLock { models.first }
        }
        guard let m = effectiveModel else {
            reason = .modelNotReady
            return false
        }
        let d = root.appendingPathComponent(m.dir, isDirectory: true)
        let alreadyReady = stateLock.withLock { recognizer != nil && loadedDir == d.path }
        if alreadyReady {
            idleEvictor.touch()
            return true
        }
        guard installed(m) else {
            reason = .modelNotReady
            return false
        }
        // Single-Offline-ASR-in-RAM：加载 Qwen3-ASR 前强制逐出所有其它离线 ASR 实例。
        MTE1SenseVoice.shared.unload()
        MTE1Whisper.shared.unload()
        MTE1Parakeet.shared.unload()

        let feat = sherpaOnnxFeatureConfig(sampleRate: Int(MTE1VadLock.sampleRate), featureDim: 128)
        let qwenCfg = sherpaOnnxOfflineQwen3ASRModelConfig(
            convFrontend: d.appendingPathComponent(m.convFrontend).path,
            encoder: d.appendingPathComponent(m.encoder).path,
            decoder: d.appendingPathComponent(m.decoder).path,
            tokenizer: d.appendingPathComponent(m.tokenizerDir).path,
            maxTotalLen: 512,
            maxNewTokens: 128,
            temperature: 1e-6,
            topP: 0.8)
        let modelCfg = sherpaOnnxOfflineModelConfig(
            tokens: "",
            numThreads: 4,
            provider: "cpu",
            qwen3Asr: qwenCfg)
        var cfg = sherpaOnnxOfflineRecognizerConfig(featConfig: feat, modelConfig: modelCfg)
        let rec = SherpaOnnxOfflineRecognizer(config: &cfg)
        stateLock.withLock {
            recognizer = rec
            loadedDir = d.path
        }
        idleEvictor.touch()
        return true
    }

    private func downloadAndInstall(_ m: Model, progress: @escaping (Double) -> Void) async throws {
        let already = stateLock.withLock {
            if downloading { return true }
            downloading = true
            return false
        }
        if already { return }
        defer { stateLock.withLock { downloading = false } }

        let d = root.appendingPathComponent(m.dir, isDirectory: true)
        let total = max(m.files.reduce(0) { $0 + $1.size }, 1)
        var done = 0
        for f in m.files {
            let unpackedEst = Int64(max(f.size * 2, 1_050 * 1024 * 1024))
            try MTStoragePreflight.requireSpace(at: d, unpackedBytes: unpackedEst)
            let before = done
            let urls = [f.url, f.urlAlt].compactMap { $0 }.compactMap { URL(string: $0) }
            guard !urls.isEmpty else { throw URLError(.badURL) }
            var tmp: URL?
            var lastErr: Error = URLError(.cannotLoadFromNetwork)
            for url in urls {
                do {
                    let dl = try await MTDeviceSpeech.fetch(url, expectedSize: Int64(f.size)) { frac in
                        let overall = (Double(before) + frac * Double(f.size)) / Double(total)
                        progress(min(0.95, overall))
                    }
                    try MTStreamHash.verifyFile(dl, expectedSha256: f.sha256, expectedSize: Int64(f.size))
                    tmp = dl
                    break
                } catch {
                    lastErr = error
                }
            }
            guard let archiveFile = tmp else { throw lastErr }
            let parent = d.deletingLastPathComponent()
            try FileManager.default.createDirectory(at: parent, withIntermediateDirectories: true)
            let stage = parent.appendingPathComponent(".staging-" + UUID().uuidString, isDirectory: true)
            do {
                try MTStreamArchive.extract(fileAt: archiveFile, archiveName: f.path, into: stage)
                FileManager.default.createFile(
                    atPath: stage.appendingPathComponent(".installed-" + f.sha256.lowercased()).path,
                    contents: Data())
                if FileManager.default.fileExists(atPath: d.path) { try? FileManager.default.removeItem(at: d) }
                try FileManager.default.moveItem(at: stage, to: d)
                try? FileManager.default.removeItem(at: archiveFile)
            } catch {
                try? FileManager.default.removeItem(at: stage)
                try? FileManager.default.removeItem(at: archiveFile)
                throw error
            }
            done += f.size
            progress(min(1.0, Double(done) / Double(total)))
        }
    }

    /// 严禁套用 Whisper 2× 尾静音填充（BEL-453 实测填充反而诱发跨语种渗漏且拉高内存）。
    func decode(samples: [Float]) -> (text: String, lang: String)? {
        let rec = stateLock.withLock { recognizer }
        guard let rec, !samples.isEmpty else { return nil }
        idleEvictor.touch()
        // VAD 8s 硬上限保护：单次送入上限 10s（160,000 samples），避免 max_total_len=512 溢出与 footprint 飙升。
        let capped = samples.count > 160_000 ? Array(samples.suffix(160_000)) : samples
        let res = rec.decode(samples: capped, sampleRate: Int(MTE1VadLock.sampleRate))
        let txt = res.text.trimmingCharacters(in: .whitespacesAndNewlines)
        return (txt, "")
    }
}

#endif
