// app/native/speaker-sv.swift — BEL-474 端侧低音量说话人声纹分离与本机自声抑制引擎（CAM++ v2 · domain-design §2.4 规则 16）
//
// 硬约束（零妥协）：
//   1. 仅消费 Branch A Raw 16 kHz PCM（严禁使用 GTCRN 降噪后的 Branch B 音频）；
//   2. 在线说话人聚类向量（192-dim float32）仅驻留易失内存（RAM），会话启动/停止或内存告警时逐元素清零并释放，
//      永不写盘、不入 IndexedDB/SQLite/Supabase/遥测/诊断/LearnStore；
//   3. 本机自声抑制（self-voice suppression）默认关闭（显式 opt-in），至少 3.0 s 有效人声录样，
//      仅存于应用沙盒 Library/Application Support/mt-speaker/self-voiceprint.bin 且强制标记 isExcludedFromBackup=true
//      （排除 iCloud/云备份），支持一键彻底擦除（先覆零再删文件并清零内存）；
//   4. 强制 ≥ 2.5 s（40,000 samples @ 16 kHz）有效语音窗硬门槛：短于 2.5 s 的碎句不新建簇、不更新质心，
//      通过易失环形缓冲累积至 ≥ 2.5 s 再提声纹，未达门槛时 stt-final 省略 speakerId/speakerConf；
//   5. 复用已 vendored 的 SherpaOnnxC.framework 1.13.8（零新增二进制），iOS 收到内存告警立即逐出释放内存。

import Foundation
#if !MT_SPEAKER_TEST_ONLY
import AVFoundation
#if os(iOS)
import UIKit
#endif
#if canImport(SherpaOnnx)
import SherpaOnnx
import SherpaOnnxC
#endif
#endif

// MARK: - 1. Pure-Swift Diarization Cluster Policy (Testable Standalone)

struct MTSpeakerClusterResult: Equatable {
    let speakerId: String
    let speakerConf: Float
    let createdNew: Bool
}

final class MTSpeakerClusterPolicy {
    static let sampleRate: Int = 16_000
    /// 规则 16 硬门槛：新建说话人簇与质心更新强制要求 ≥ 2.5 s（40,000 样本 @ 16 kHz）有效语音。
    static let defaultMinClusterWindowSamples: Int = 40_000
    /// 自声录样最小有效语音窗：≥ 3.0 s（48,000 样本 @ 16 kHz）。
    static let defaultEnrollMinSamples: Int = 48_000
    /// 易失短句环形缓冲上限：4.0 s（64,000 样本），避免单句碎片无限增长。
    static let defaultMaxRingSamples: Int = 64_000
    /// 标定余弦相似度阈值（BEL-474 v2 验证报告）。
    static let defaultTauJoin: Float = 0.35
    static let defaultTauSelf: Float = 0.45
    static let defaultMaxClusters: Int = 8

    struct Cluster {
        let id: String
        var centroid: [Float]
        var count: Int
    }

    let minClusterWindowSamples: Int
    let tauJoin: Float
    let tauSelf: Float
    let maxClusters: Int
    let maxRingSamples: Int

    private(set) var clusters: [Cluster] = []
    private(set) var lastSpeakerId: String? = nil
    private var shortAccum: [Float] = []
    private var selfEmbedding: [Float]? = nil
    var selfSuppressionEnabled: Bool = false

    init(
        minClusterWindowSamples: Int = MTSpeakerClusterPolicy.defaultMinClusterWindowSamples,
        tauJoin: Float = MTSpeakerClusterPolicy.defaultTauJoin,
        tauSelf: Float = MTSpeakerClusterPolicy.defaultTauSelf,
        maxClusters: Int = MTSpeakerClusterPolicy.defaultMaxClusters,
        maxRingSamples: Int = MTSpeakerClusterPolicy.defaultMaxRingSamples
    ) {
        self.minClusterWindowSamples = max(16_000, minClusterWindowSamples)
        self.tauJoin = tauJoin
        self.tauSelf = tauSelf
        self.maxClusters = max(1, maxClusters)
        self.maxRingSamples = max(self.minClusterWindowSamples, maxRingSamples)
    }

    /// L2 归一化；若含非有限数或范数近零则返回 nil。
    static func l2Normalize(_ v: [Float]) -> [Float]? {
        guard !v.isEmpty else { return nil }
        var sumSq: Double = 0
        for x in v {
            guard x.isFinite else { return nil }
            let d = Double(x)
            sumSq += d * d
        }
        guard sumSq > 1e-12 else { return nil }
        let inv = Float(1.0 / sqrt(sumSq))
        return v.map { $0 * inv }
    }

    static func cosine(_ a: [Float], _ b: [Float]) -> Float {
        guard a.count == b.count, !a.isEmpty else { return -1.0 }
        var dot: Float = 0
        for i in 0..<a.count { dot += a[i] * b[i] }
        return max(-1.0, min(1.0, dot))
    }

    static func zeroArray(_ a: inout [Float]) {
        for i in 0..<a.count { a[i] = 0.0 }
        a.removeAll(keepingCapacity: false)
    }

    var hasSelfEmbedding: Bool { selfEmbedding != nil }
    var shortAccumCount: Int { shortAccum.count }

    func setSelfEmbedding(_ raw: [Float]?) {
        if var old = selfEmbedding {
            Self.zeroArray(&old)
            selfEmbedding = nil
        }
        if let raw, let norm = Self.l2Normalize(raw) {
            selfEmbedding = norm
        }
    }

    /// 会话开始/结束或内存告警时调用：逐元素覆零全部易失簇向量与短句音频缓冲。
    func resetSession() {
        for idx in 0..<clusters.count {
            Self.zeroArray(&clusters[idx].centroid)
        }
        clusters.removeAll(keepingCapacity: false)
        Self.zeroArray(&shortAccum)
        lastSpeakerId = nil
    }

    /// 累积短于 2.5 s 的 Branch A Raw 音频，达标后一次性吐出并清空缓冲；未达标返回 nil。
    func ingestUtteranceWindow(_ rawPcm16: [Float]) -> [Float]? {
        guard !rawPcm16.isEmpty else { return nil }
        if rawPcm16.count >= minClusterWindowSamples {
            Self.zeroArray(&shortAccum)
            return rawPcm16
        }
        shortAccum.append(contentsOf: rawPcm16)
        if shortAccum.count > maxRingSamples {
            let drop = shortAccum.count - maxRingSamples
            shortAccum.removeFirst(drop)
        }
        if shortAccum.count >= minClusterWindowSamples {
            let ready = shortAccum
            Self.zeroArray(&shortAccum)
            return ready
        }
        return nil
    }

    /// 对归一化声纹向量执行在线说话人判定与质心维护（严格遵守 ≥ 2.5 s 建簇/更新硬门）。
    func classify(embedding raw: [Float], activeSamples: Int) -> MTSpeakerClusterResult? {
        guard let emb = Self.l2Normalize(raw) else { return nil }
        let meetsWindow = activeSamples >= minClusterWindowSamples

        // 1. 优先检查 opt-in 本机自声抑制参考声纹
        if selfSuppressionEnabled, let selfEmb = selfEmbedding, selfEmb.count == emb.count {
            let simSelf = Self.cosine(emb, selfEmb)
            if simSelf >= tauSelf {
                lastSpeakerId = "self"
                return MTSpeakerClusterResult(
                    speakerId: "self",
                    speakerConf: max(0.0, min(1.0, simSelf)),
                    createdNew: false
                )
            }
        }

        // 2. 与既有会话簇做余弦匹配
        var bestIdx = -1
        var bestSim: Float = -2.0
        for (idx, c) in clusters.enumerated() where c.centroid.count == emb.count {
            let sim = Self.cosine(emb, c.centroid)
            if sim > bestSim {
                bestSim = sim
                bestIdx = idx
            }
        }

        if bestIdx >= 0 && bestSim >= tauJoin {
            // 仅当达 ≥ 2.5 s 有效窗才更新质心，防短句污染质心
            if meetsWindow {
                let n = Float(clusters[bestIdx].count)
                var updated = [Float](repeating: 0, count: emb.count)
                for i in 0..<emb.count {
                    updated[i] = (clusters[bestIdx].centroid[i] * n + emb[i]) / (n + 1.0)
                }
                if let norm = Self.l2Normalize(updated) {
                    clusters[bestIdx].centroid = norm
                    clusters[bestIdx].count += 1
                }
            }
            let id = clusters[bestIdx].id
            lastSpeakerId = id
            return MTSpeakerClusterResult(
                speakerId: id,
                speakerConf: max(0.0, min(1.0, bestSim)),
                createdNew: false
            )
        }

        // 3. 未达 ≥ 2.5 s 硬门槛：严禁新建簇，省略 speakerId/speakerConf
        guard meetsWindow else { return nil }

        // 4. 达到 ≥ 2.5 s 硬门槛：若未超簇上限则新建 spk_k；否则归入最近簇（不改写其质心）
        if clusters.count < maxClusters {
            let id = "spk_\(clusters.count + 1)"
            clusters.append(Cluster(id: id, centroid: emb, count: 1))
            lastSpeakerId = id
            return MTSpeakerClusterResult(speakerId: id, speakerConf: 1.0, createdNew: true)
        }
        if bestIdx >= 0 {
            let id = clusters[bestIdx].id
            lastSpeakerId = id
            return MTSpeakerClusterResult(
                speakerId: id,
                speakerConf: max(0.0, min(1.0, bestSim)),
                createdNew: false
            )
        }
        return nil
    }
}

// MARK: - 2. Opt-in Local Self-Voiceprint Store (Excluded From iCloud/Cloud Sync)

final class MTSelfVoiceprintStore {
    static let magic: [UInt8] = [0x4D, 0x54, 0x56, 0x32] // "MTV2"
    static let expectedDim: Int = 192
    let fileURL: URL

    init(directory: URL) {
        self.fileURL = directory.appendingPathComponent("self-voiceprint.bin")
    }

    var exists: Bool {
        FileManager.default.fileExists(atPath: fileURL.path)
    }

    /// 写入归一化 192-dim 声纹向量，并强制对目录与文件设 `isExcludedFromBackup = true`。
    func save(embedding raw: [Float]) throws {
        guard raw.count == Self.expectedDim,
              let norm = MTSpeakerClusterPolicy.l2Normalize(raw) else {
            throw NSError(domain: "MTSelfVoiceprintStore", code: 1, userInfo: [NSLocalizedDescriptionKey: "invalid embedding"])
        }
        let dir = fileURL.deletingLastPathComponent()
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        try markExcludedFromBackup(dir)

        var data = Data(capacity: 8 + norm.count * 4)
        data.append(contentsOf: Self.magic)
        var dimLE = UInt32(norm.count).littleEndian
        withUnsafeBytes(of: &dimLE) { data.append(contentsOf: $0) }
        for f in norm {
            var bitsLE = f.bitPattern.littleEndian
            withUnsafeBytes(of: &bitsLE) { data.append(contentsOf: $0) }
        }
        try data.write(to: fileURL, options: [.atomic])
        try markExcludedFromBackup(fileURL)
    }

    func load() -> [Float]? {
        guard let data = try? Data(contentsOf: fileURL),
              data.count == 8 + Self.expectedDim * 4 else { return nil }
        guard Array(data.prefix(4)) == Self.magic else { return nil }
        let dim = data.subdata(in: 4..<8).withUnsafeBytes {
            UInt32(littleEndian: $0.load(as: UInt32.self))
        }
        guard Int(dim) == Self.expectedDim else { return nil }
        var out = [Float](repeating: 0, count: Self.expectedDim)
        for i in 0..<Self.expectedDim {
            let off = 8 + i * 4
            let bits = data.subdata(in: off..<(off + 4)).withUnsafeBytes {
                UInt32(littleEndian: $0.load(as: UInt32.self))
            }
            let f = Float(bitPattern: bits)
            guard f.isFinite else { return nil }
            out[i] = f
        }
        return MTSpeakerClusterPolicy.l2Normalize(out)
    }

    /// 一键彻底擦除：先以零字节覆盖原文件，再删除文件。
    @discardableResult
    func clear() -> Bool {
        let fm = FileManager.default
        guard fm.fileExists(atPath: fileURL.path) else { return true }
        if let attr = try? fm.attributesOfItem(atPath: fileURL.path),
           let sz = attr[.size] as? Int, sz > 0 {
            let zeros = Data(count: sz)
            try? zeros.write(to: fileURL, options: [])
        }
        return (try? fm.removeItem(at: fileURL)) != nil
    }

    func isExcludedFromBackup() -> Bool {
        guard let rv = try? fileURL.resourceValues(forKeys: [.isExcludedFromBackupKey]) else { return false }
        return rv.isExcludedFromBackup == true
    }

    private func markExcludedFromBackup(_ url: URL) throws {
        var mutable = url
        var rv = URLResourceValues()
        rv.isExcludedFromBackup = true
        try mutable.setResourceValues(rv)
    }
}

// MARK: - 3. Host Singleton (MTDeviceSpeaker)

#if !MT_SPEAKER_TEST_ONLY
final class MTDeviceSpeaker: @unchecked Sendable {
    static let shared = MTDeviceSpeaker()

    var emitState: ((String, String?, Bool) -> Void)?
    var emitProgress: ((Double, String, String?) -> Void)?
    var emitEnroll: (([String: Any]) -> Void)?

    struct FileSpec {
        let path: String
        let url: String
        let size: Int
        let sha256: String
    }

    struct ModelSpec {
        let dir: String
        let model: String
        let minWindowSamples: Int
        let enrollMinSamples: Int
        let tauJoin: Float
        let tauSelf: Float
        let files: [FileSpec]
    }

    private let inferQueue = DispatchQueue(label: "mt.speaker.infer", qos: .userInitiated)
    private let stateLock = NSLock()
    private var spec: ModelSpec?
    private var policy = MTSpeakerClusterPolicy()
    private var enabled: Bool = false
    private var selfSuppressionEnabled: Bool = false
    private var enrolling: Bool = false
    private var enrollBuf: [Float] = []
    private var enrollTargetSamples: Int = MTSpeakerClusterPolicy.defaultEnrollMinSamples
    private var lastEnrollProgressAt: TimeInterval = 0
    private var enrollSpeechHangoverUntil: TimeInterval = 0
#if canImport(SherpaOnnx)
    private var extractor: SherpaOnnxSpeakerEmbeddingExtractorWrapper?
#endif
    private var memObserver: NSObjectProtocol?

    private init() {
        let store = selfStore
        if let saved = store.load() {
            policy.setSelfEmbedding(saved)
        }
#if os(iOS)
        memObserver = NotificationCenter.default.addObserver(
            forName: UIApplication.didReceiveMemoryWarningNotification,
            object: nil,
            queue: nil
        ) { [weak self] _ in
            self?.evictForMemoryWarning()
        }
#endif
    }

    private var root: URL {
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
            ?? FileManager.default.temporaryDirectory
        return base.appendingPathComponent("mt-speaker", isDirectory: true)
    }

    private var selfStore: MTSelfVoiceprintStore {
        MTSelfVoiceprintStore(directory: root)
    }

    var isReady: Bool {
        stateLock.lock()
        defer { stateLock.unlock() }
#if canImport(SherpaOnnx)
        return extractor != nil
#else
        return false
#endif
    }

    var isActive: Bool {
        stateLock.lock()
        defer { stateLock.unlock() }
#if canImport(SherpaOnnx)
        return enabled && extractor != nil
#else
        return false
#endif
    }

    var hasSelfVoiceprint: Bool {
        stateLock.lock()
        defer { stateLock.unlock() }
        return policy.hasSelfEmbedding || selfStore.exists
    }

    private func parse(_ v: Any?) -> ModelSpec? {
        let arr = (v as? [[String: Any]]) ?? (v.flatMap { [$0 as? [String: Any]].compactMap { $0 } } ?? [])
        guard let d = arr.first,
              let dir = d["dir"] as? String, !dir.isEmpty,
              let model = d["model"] as? String, !model.isEmpty,
              let fs = d["files"] as? [[String: Any]], !fs.isEmpty else { return nil }
        let minSec = (d["minWindowSec"] as? NSNumber)?.doubleValue ?? 2.5
        let enrollSec = (d["enrollMinSec"] as? NSNumber)?.doubleValue ?? 3.0
        let tauJoin = (d["tauJoin"] as? NSNumber)?.floatValue ?? MTSpeakerClusterPolicy.defaultTauJoin
        let tauSelf = (d["tauSelf"] as? NSNumber)?.floatValue ?? MTSpeakerClusterPolicy.defaultTauSelf
        var files: [FileSpec] = []
        for f in fs {
            guard let p = f["path"] as? String, !p.isEmpty,
                  let u = f["url"] as? String, !u.isEmpty,
                  let sz = (f["size"] as? NSNumber)?.intValue, sz > 0,
                  let sha = f["sha256"] as? String, sha.count == 64 else { return nil }
            files.append(FileSpec(path: p, url: u, size: sz, sha256: sha))
        }
        return ModelSpec(
            dir: dir,
            model: model,
            minWindowSamples: max(MTSpeakerClusterPolicy.defaultMinClusterWindowSamples, Int(minSec * 16000.0)),
            enrollMinSamples: max(MTSpeakerClusterPolicy.defaultEnrollMinSamples, Int(enrollSec * 16000.0)),
            tauJoin: tauJoin,
            tauSelf: tauSelf,
            files: files
        )
    }

    private func installed(_ m: ModelSpec) -> Bool {
        let d = root.appendingPathComponent(m.dir, isDirectory: true)
        let fm = FileManager.default
        guard fm.fileExists(atPath: d.appendingPathComponent(m.model).path) else { return false }
        for f in m.files {
            if !fm.fileExists(atPath: d.appendingPathComponent(".installed-" + f.sha256.lowercased()).path) {
                return false
            }
        }
        return true
    }

    func probe(models v: Any?) {
        guard let m = parse(v) else {
            emitState?("assets", "spec", hasSelfVoiceprint)
            return
        }
        stateLock.lock()
        spec = m
        let savedSelf = selfStore.load()
        let nextPolicy = MTSpeakerClusterPolicy(
            minClusterWindowSamples: m.minWindowSamples,
            tauJoin: m.tauJoin,
            tauSelf: m.tauSelf
        )
        nextPolicy.selfSuppressionEnabled = selfSuppressionEnabled
        nextPolicy.setSelfEmbedding(savedSelf)
        policy.resetSession()
        policy = nextPolicy
        enrollTargetSamples = m.enrollMinSamples
        stateLock.unlock()

        if installed(m) {
            if isReady {
                emitState?("ready", nil, hasSelfVoiceprint)
            } else {
                inferQueue.async { [weak self] in
                    guard let self else { return }
                    let ok = self.load()
                    DispatchQueue.main.async {
                        self.emitState?(ok ? "ready" : "failed", ok ? nil : "load", self.hasSelfVoiceprint)
                    }
                }
            }
        } else {
            emitState?("assets", nil, hasSelfVoiceprint)
        }
    }

    func install(models v: Any?) {
        guard let m = parse(v) else {
            emitProgress?(0.0, "failed", "spec")
            emitState?("failed", "spec", hasSelfVoiceprint)
            return
        }
        stateLock.lock()
        spec = m
        stateLock.unlock()
        Task { [weak self] in
            guard let self else { return }
            if !self.installed(m) {
                let d = self.root.appendingPathComponent(m.dir, isDirectory: true)
                let preloadRoots = MTModelPreload.defaultSearchRoots(appGroupId: MTVaultNames.group)
                for f in m.files {
                    do {
                        if try MTModelPreload.seedArchiveIfAvailable(
                            fileName: f.path,
                            dirName: m.dir,
                            expectedSha256: f.sha256,
                            expectedSize: Int64(f.size),
                            destinationDir: d,
                            searchRoots: preloadRoots,
                            appGroupId: MTVaultNames.group
                        ) {
                            DispatchQueue.main.async { self.emitProgress?(0.95, "downloading", nil) }
                            continue
                        }
                        let unpackedEst = max(Int64(f.size) * 2, 24 * 1024 * 1024)
                        try MTStoragePreflight.requireSpace(at: d, unpackedBytes: unpackedEst)
                        try FileManager.default.createDirectory(at: d, withIntermediateDirectories: true)
                        guard let url = URL(string: f.url) else { throw URLError(.badURL) }
                        var lastEmit = 0.0
                        let tmp = try await MTDeviceSpeech.fetch(url, expectedSize: Int64(f.size)) { frac in
                            let now = Date().timeIntervalSince1970
                            guard now - lastEmit >= 0.25 else { return }
                            lastEmit = now
                            DispatchQueue.main.async { self.emitProgress?(frac * 0.9, "downloading", nil) }
                        }
                        do {
                            try MTStreamHash.verifyFile(tmp, expectedSha256: f.sha256, expectedSize: Int64(f.size))
                        } catch {
                            try? FileManager.default.removeItem(at: tmp)
                            throw error
                        }
                        let staging = d.deletingLastPathComponent().appendingPathComponent(".staging-\(m.dir)-\(UUID().uuidString)", isDirectory: true)
                        try FileManager.default.createDirectory(at: staging, withIntermediateDirectories: true)
                        do {
                            try MTStreamArchive.extract(fileAt: tmp, archiveName: f.path, into: staging)
                            try? FileManager.default.removeItem(at: tmp)
                            try FileManager.default.createDirectory(at: d, withIntermediateDirectories: true)
                            let items = try FileManager.default.contentsOfDirectory(at: staging, includingPropertiesForKeys: nil)
                            for item in items {
                                let dst = d.appendingPathComponent(item.lastPathComponent)
                                try? FileManager.default.removeItem(at: dst)
                                try FileManager.default.moveItem(at: item, to: dst)
                            }
                            try? FileManager.default.removeItem(at: staging)
                        } catch {
                            try? FileManager.default.removeItem(at: tmp)
                            try? FileManager.default.removeItem(at: staging)
                            throw error
                        }
                        FileManager.default.createFile(
                            atPath: d.appendingPathComponent(".installed-" + f.sha256.lowercased()).path,
                            contents: Data()
                        )
                        MTModelPreload.recordInstalledMirror(appGroupId: MTVaultNames.group, dirName: m.dir, sha256: f.sha256)
                    } catch {
                        let code = mtdlCode(error)
                        DispatchQueue.main.async {
                            self.emitProgress?(0.0, "failed", code)
                            self.emitState?("failed", code, self.hasSelfVoiceprint)
                        }
                        return
                    }
                }
            }
            let ok = self.load()
            DispatchQueue.main.async {
                if ok {
                    self.emitProgress?(1.0, "installed", nil)
                    self.emitState?("ready", nil, self.hasSelfVoiceprint)
                } else {
                    self.emitProgress?(0.0, "failed", "load")
                    self.emitState?("failed", "load", self.hasSelfVoiceprint)
                }
            }
        }
    }

    @discardableResult
    func load() -> Bool {
#if canImport(SherpaOnnx)
        stateLock.lock()
        let m = spec
        stateLock.unlock()
        guard let m, installed(m) else { return false }
        let modelPath = root.appendingPathComponent(m.dir, isDirectory: true)
            .appendingPathComponent(m.model).path
        var cfg = sherpaOnnxSpeakerEmbeddingExtractorConfig(
            model: modelPath,
            numThreads: 2,
            debug: 0,
            provider: "cpu"
        )
        let ext = SherpaOnnxSpeakerEmbeddingExtractorWrapper(config: &cfg)
        guard ext.impl != nil, ext.dim == MTSelfVoiceprintStore.expectedDim else { return false }
        stateLock.lock()
        extractor = ext
        stateLock.unlock()
        return true
#else
        return false
#endif
    }

    func configure(enabled: Bool, selfSuppression: Bool) {
        stateLock.lock()
        self.enabled = enabled
        self.selfSuppressionEnabled = selfSuppression
        policy.selfSuppressionEnabled = selfSuppression
        if !enabled {
            policy.resetSession()
        }
        stateLock.unlock()
        emitState?(isReady ? "ready" : "assets", nil, hasSelfVoiceprint)
    }

    /// 会话开始/结束时必调：立刻覆零并清空所有易失声纹聚类状态与录样暂存。
    func resetSession() {
        stateLock.lock()
        policy.resetSession()
        MTSpeakerClusterPolicy.zeroArray(&enrollBuf)
        enrolling = false
        lastEnrollProgressAt = 0
        enrollSpeechHangoverUntil = 0
        stateLock.unlock()
        MTAudioBridge.shared.stopStandaloneEnrollMic()
    }

    func startEnroll() {
        stateLock.lock()
        MTSpeakerClusterPolicy.zeroArray(&enrollBuf)
        enrolling = true
        lastEnrollProgressAt = 0
        enrollSpeechHangoverUntil = 0
        stateLock.unlock()
        emitEnroll?([
            "type": "speaker-enroll-result",
            "state": "recording",
            "ok": false,
            "progress": 0.0,
            "seconds": 0.0,
            "rms": 0.0,
            "hasSelf": hasSelfVoiceprint,
        ])
        MTAudioBridge.shared.startStandaloneEnrollMic(
            onBuffer: { [weak self] buffer in
                guard let self else { return }
                let nowSec = Date().timeIntervalSince1970
                let rms = MTAudioBridge.rms(buffer)
                let isSpeech: Bool
                self.stateLock.lock()
                if rms > 0.006 {
                    self.enrollSpeechHangoverUntil = nowSec + 0.35
                    isSpeech = true
                } else {
                    isSpeech = nowSec <= self.enrollSpeechHangoverUntil
                }
                self.stateLock.unlock()
                guard let pcm = MTDeviceLid.shared.pcm16(buffer), !pcm.isEmpty else { return }
                // BEL-474：设置页独立录样同样严格只消费 Branch A Raw 16 kHz PCM（绝不走 GTCRN Branch B）。
                self.captureEnrollFrame(pcm, speech: isSpeech, rms: rms)
            },
            onDenied: { [weak self] in
                guard let self else { return }
                self.stateLock.lock()
                self.enrolling = false
                MTSpeakerClusterPolicy.zeroArray(&self.enrollBuf)
                self.lastEnrollProgressAt = 0
                self.enrollSpeechHangoverUntil = 0
                self.stateLock.unlock()
                DispatchQueue.main.async {
                    self.emitEnroll?([
                        "type": "speaker-enroll-result",
                        "state": "denied",
                        "ok": false,
                        "reason": "denied",
                        "hasSelf": self.hasSelfVoiceprint,
                    ])
                }
            }
        )
    }

    func cancelEnroll() {
        stateLock.lock()
        enrolling = false
        MTSpeakerClusterPolicy.zeroArray(&enrollBuf)
        lastEnrollProgressAt = 0
        enrollSpeechHangoverUntil = 0
        stateLock.unlock()
        MTAudioBridge.shared.stopStandaloneEnrollMic()
        emitEnroll?([
            "type": "speaker-enroll-result",
            "state": "cancelled",
            "ok": false,
            "hasSelf": hasSelfVoiceprint,
        ])
    }

    /// 仅在用户主动触发自声录样时接收 Branch A Raw 有效语音帧，集满 ≥ 3.0 s 后本地计算并保存自声声纹。
    func captureEnrollFrame(_ rawPcm16: [Float], speech: Bool, rms: Double = 0.05) {
        guard !rawPcm16.isEmpty else { return }
        var finishedSamples: [Float]? = nil
        var progressEmit: (Double, Double, Double)? = nil
        let nowSec = Date().timeIntervalSince1970
        stateLock.lock()
        if enrolling {
            if speech {
                enrollBuf.append(contentsOf: rawPcm16)
            }
            if enrollBuf.count >= enrollTargetSamples {
                finishedSamples = enrollBuf
                MTSpeakerClusterPolicy.zeroArray(&enrollBuf)
                enrolling = false
                lastEnrollProgressAt = 0
            } else if nowSec - lastEnrollProgressAt >= 0.16 {
                lastEnrollProgressAt = nowSec
                let sec = Double(enrollBuf.count) / Double(MTSpeakerClusterPolicy.sampleRate)
                let frac = min(0.99, Double(enrollBuf.count) / Double(max(1, enrollTargetSamples)))
                progressEmit = (frac, sec, rms)
            }
        }
        stateLock.unlock()

        if let (frac, sec, level) = progressEmit {
            DispatchQueue.main.async { [weak self] in
                guard let self else { return }
                self.emitEnroll?([
                    "type": "speaker-enroll-result",
                    "state": "recording",
                    "ok": false,
                    "progress": frac,
                    "seconds": sec,
                    "rms": level,
                    "hasSelf": self.hasSelfVoiceprint,
                ])
            }
        }

        if let samples = finishedSamples {
            DispatchQueue.main.async {
                MTAudioBridge.shared.stopStandaloneEnrollMic()
            }
            inferQueue.async { [weak self] in
                guard let self else { return }
                let ok = self.enrollSelf(rawPcm16: samples)
                var mutable = samples
                MTSpeakerClusterPolicy.zeroArray(&mutable)
                DispatchQueue.main.async {
                    self.emitEnroll?([
                        "type": "speaker-enroll-result",
                        "state": ok ? "enrolled" : "failed",
                        "ok": ok,
                        "progress": ok ? 1.0 : 0.0,
                        "seconds": ok ? Double(self.enrollTargetSamples) / Double(MTSpeakerClusterPolicy.sampleRate) : 0.0,
                        "hasSelf": self.hasSelfVoiceprint,
                    ])
                    self.emitState?(self.isReady ? "ready" : "assets", nil, self.hasSelfVoiceprint)
                }
            }
        }
    }

    @discardableResult
    func enrollSelf(rawPcm16: [Float]) -> Bool {
        guard rawPcm16.count >= MTSpeakerClusterPolicy.defaultEnrollMinSamples else { return false }
        guard let emb = extractEmbedding(rawPcm16: rawPcm16) else { return false }
        do {
            try selfStore.save(embedding: emb)
            stateLock.lock()
            policy.setSelfEmbedding(emb)
            stateLock.unlock()
            return true
        } catch {
            return false
        }
    }

    /// 一键彻底删除本机自声声纹（文件先覆零再 unlink + 内存向量清零）。
    func clearSelfVoiceprint() {
        let ok = selfStore.clear()
        stateLock.lock()
        policy.setSelfEmbedding(nil)
        selfSuppressionEnabled = false
        policy.selfSuppressionEnabled = false
        stateLock.unlock()
        emitEnroll?([
            "type": "speaker-enroll-result",
            "state": "cleared",
            "ok": ok,
            "hasSelf": false,
        ])
        emitState?(isReady ? "ready" : "assets", nil, false)
    }

    /// iOS 内存告警即时逐出：释放 ONNX 提取器与全部易失会话向量（回收 ~94 MiB），不中断转写主链路。
    func evictForMemoryWarning() {
        stateLock.lock()
#if canImport(SherpaOnnx)
        extractor = nil
#endif
        policy.resetSession()
        MTSpeakerClusterPolicy.zeroArray(&enrollBuf)
        enrolling = false
        lastEnrollProgressAt = 0
        enrollSpeechHangoverUntil = 0
        stateLock.unlock()
        MTAudioBridge.shared.stopStandaloneEnrollMic()
        DispatchQueue.main.async {
            self.emitState?("evicted", "memory", self.hasSelfVoiceprint)
        }
    }

    /// 对一句已收口的 Branch A Raw 16 kHz PCM 做说话人识别（同步在 decodeQueue 上调用；< 2.5 s 累积或省略）。
    func identifyUtterance(rawPcm16: [Float]) -> (speakerId: String, speakerConf: Double)? {
        guard isActive, !rawPcm16.isEmpty else { return nil }
        stateLock.lock()
        let window = policy.ingestUtteranceWindow(rawPcm16)
        stateLock.unlock()
        guard let readySamples = window else { return nil }
        guard let emb = extractEmbedding(rawPcm16: readySamples) else { return nil }
        stateLock.lock()
        let res = policy.classify(embedding: emb, activeSamples: readySamples.count)
        stateLock.unlock()
        guard let res else { return nil }
        return (res.speakerId, Double(res.speakerConf))
    }

    private func extractEmbedding(rawPcm16: [Float]) -> [Float]? {
#if canImport(SherpaOnnx)
        stateLock.lock()
        let ext = extractor
        stateLock.unlock()
        guard let ext else { return nil }
        let stream = ext.createStream()
        stream.acceptWaveform(samples: rawPcm16, sampleRate: MTSpeakerClusterPolicy.sampleRate)
        stream.inputFinished()
        let raw = ext.compute(stream: stream)
        guard raw.count == MTSelfVoiceprintStore.expectedDim else { return nil }
        return MTSpeakerClusterPolicy.l2Normalize(raw)
#else
        return nil
#endif
    }
}
#endif
