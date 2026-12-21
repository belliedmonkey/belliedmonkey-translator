// app/native/denoise-gtcrn.swift — BEL-470 端侧双分支流式语音降噪（domain-design §2.4 Rule 13）
//
// 架构红线（2026-12-20 BEL-462 / BEL-470 实测裁定）：
//   1. 零二进制升级：直接复用已静态链接的 vendored SherpaOnnxC 1.13.8（SherpaOnnxOnlineSpeechDenoiser）。
//   2. 强制双分支拓扑（严禁喂 ASR 与 ECAPA LID）：
//      - Branch A（Raw，原样未动）直供 SenseVoice / Whisper / Parakeet / Qwen3-ASR 与 ECAPA 12-Lang LID；
//      - Branch B（GTCRN-2x C=32 v2，607 KB MIT + Observation Addition OA alpha=0.75，0-sample lag）
//        仅喂 Silero VAD v5 与 Smart Turn v3.2 BM12。
//   3. 零延迟对齐：SherpaOnnxOnlineSpeechDenoiser 内部做 256-sample STFT hop 缓冲且实测算法延迟 = 0 sample，
//      本模块用 FIFO rawDelayBuf 按实际吐出长度与原始样本逐点混音 `0.75 * enh + 0.25 * raw`。
//   4. 优雅降级与内存驱逐：未安装、加载失败或收到 iOS didReceiveMemoryWarningNotification 时立即卸载并
//      零开销透传 Branch A Raw，绝不阻塞听译启动。
//   5. 零用户可见文案纪律：只发协议码（se-state / assets-progress），不出现任何自然语言报错。
//
// 由 scripts/sync-app-assets.js 紧随 smart-turn.swift 贴入 ViewController.swift。

import Foundation
import CryptoKit
#if os(iOS)
import UIKit
#endif
#if canImport(SherpaOnnxC)
import SherpaOnnxC
#endif

final class MTDeviceSpeechEnhancer: @unchecked Sendable {
    static let shared = MTDeviceSpeechEnhancer()

    static let defaultOaAlpha: Float = 0.75
    static let sampleRate: Int32 = 16_000

    struct Model {
        struct File {
            let path: String
            let url: String
            let urlAlt: String?
            let sha256: String
            let size: Int
        }
        let dir: String
        let model: String
        let oaAlpha: Float
        let files: [File]
    }

    var emitState: ((String, String?) -> Void)?
    var emitProgress: ((Double, String, String?) -> Void)?

    private let root: URL = {
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        return base.appendingPathComponent("mt-denoise", isDirectory: true)
    }()

    private let lock = NSLock()
    private var modelSpec: Model?
    private var modelPathLoaded: String = ""
    private var oaAlpha: Float = MTDeviceSpeechEnhancer.defaultOaAlpha
    private var downloading = false
    private var rawDelayBuf: [Float] = []
#if canImport(SherpaOnnxC)
    private var denoiser: OpaquePointer?
#endif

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

    deinit {
        unload()
    }

    /// 供纯逻辑测试与 Branch B 调用的 Observation Addition 混音公式（0-sample 逐点对齐）。
    static func mixObservationAddition(enhanced: [Float], raw: [Float], alpha: Float = defaultOaAlpha) -> [Float] {
        let n = min(enhanced.count, raw.count)
        guard n > 0 else { return [] }
        let a = max(Float(0), min(Float(1), alpha))
        let b = 1.0 - a
        var out = [Float](repeating: 0, count: n)
        for i in 0..<n {
            let v = a * enhanced[i] + b * raw[i]
            out[i] = v.isFinite ? max(-1.0, min(1.0, v)) : raw[i]
        }
        return out
    }

    func parse(_ v: Any?) -> Model? {
        let d: [String: Any]
        if let arr = v as? [[String: Any]], let first = arr.first { d = first }
        else if let one = v as? [String: Any] { d = one }
        else { return nil }
        guard let dir = d["dir"] as? String, !dir.isEmpty,
              let model = d["model"] as? String, !model.isEmpty,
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
        let alphaNum = (d["oaAlpha"] as? Double) ?? (d["oaAlpha"] as? NSNumber)?.doubleValue ?? Double(MTDeviceSpeechEnhancer.defaultOaAlpha)
        let clampedAlpha = Float(max(0.0, min(1.0, alphaNum)))
        return Model(dir: dir, model: model, oaAlpha: clampedAlpha, files: files)
    }

    private func installed(_ m: Model) -> Bool {
        let d = root.appendingPathComponent(m.dir, isDirectory: true)
        let fm = FileManager.default
        let p = d.appendingPathComponent(m.model)
        guard fm.fileExists(atPath: p.path) else { return false }
        for f in m.files {
            if !fm.fileExists(atPath: d.appendingPathComponent(".installed-" + f.sha256.lowercased()).path) {
                return false
            }
        }
        return true
    }

    var isReady: Bool {
        lock.lock()
        defer { lock.unlock() }
#if canImport(SherpaOnnxC)
        return denoiser != nil
#else
        return false
#endif
    }

    func unload() {
        lock.lock()
#if canImport(SherpaOnnxC)
        if let dn = denoiser {
            SherpaOnnxDestroyOnlineSpeechDenoiser(dn)
            denoiser = nil
        }
#endif
        modelPathLoaded = ""
        rawDelayBuf.removeAll(keepingCapacity: false)
        lock.unlock()
    }

    /// 每次会话 start()/stop() 调用：重建在线降噪状态并清空 FIFO，绝不跨会话泄漏状态。
    func reset() {
        lock.lock()
        rawDelayBuf.removeAll(keepingCapacity: true)
#if canImport(SherpaOnnxC)
        let path = modelPathLoaded
        if let dn = denoiser {
            SherpaOnnxDestroyOnlineSpeechDenoiser(dn)
            denoiser = nil
        }
        if !path.isEmpty, FileManager.default.fileExists(atPath: path) {
            denoiser = Self.createDenoiserLocked(modelPath: path)
        }
#endif
        lock.unlock()
    }

#if canImport(SherpaOnnxC)
    private static func createDenoiserLocked(modelPath: String) -> OpaquePointer? {
        var cfg = SherpaOnnxOnlineSpeechDenoiserConfig()
        return modelPath.withCString { cPath in
            "cpu".withCString { cProv in
                cfg.model.gtcrn.model = cPath
                cfg.model.num_threads = 1
                cfg.model.provider = cProv
                cfg.model.debug = 0
                return SherpaOnnxCreateOnlineSpeechDenoiser(&cfg)
            }
        }
    }
#endif

    @discardableResult
    private func loadIfInstalled(_ m: Model) -> Bool {
        guard installed(m) else { return false }
        let path = root.appendingPathComponent(m.dir, isDirectory: true)
            .appendingPathComponent(m.model).path
#if canImport(SherpaOnnxC)
        lock.lock()
        defer { lock.unlock() }
        oaAlpha = m.oaAlpha
        if denoiser != nil && modelPathLoaded == path { return true }
        if let old = denoiser {
            SherpaOnnxDestroyOnlineSpeechDenoiser(old)
            denoiser = nil
        }
        rawDelayBuf.removeAll(keepingCapacity: false)
        guard let created = Self.createDenoiserLocked(modelPath: path) else {
            modelPathLoaded = ""
            return false
        }
        denoiser = created
        modelPathLoaded = path
        return true
#else
        return false
#endif
    }

    func probe(models v: Any?) {
        guard let m = parse(v) else {
            emitState?("failed", "bad-manifest")
            return
        }
        lock.lock()
        modelSpec = m
        oaAlpha = m.oaAlpha
        lock.unlock()
#if canImport(SherpaOnnxC)
        if installed(m) {
            let loaded = loadIfInstalled(m)
            emitProgress?(1.0, "installed", nil)
            emitState?(loaded ? "ready" : "failed", loaded ? nil : "load")
        } else {
            emitProgress?(0.0, "missing", nil)
            emitState?("assets", nil)
        }
#else
        emitState?("unsupported", "runtime")
#endif
    }

    func install(models v: Any?) {
        guard let m = parse(v) else {
            emitState?("failed", "bad-manifest")
            return
        }
        lock.lock()
        modelSpec = m
        oaAlpha = m.oaAlpha
        if downloading {
            lock.unlock()
            return
        }
        downloading = true
        lock.unlock()

        Task { [weak self] in
            guard let self else { return }
            defer {
                self.lock.withLock { self.downloading = false }
            }
            if self.installed(m) {
                let ok = self.loadIfInstalled(m)
                self.emitProgress?(1.0, "installed", nil)
                self.emitState?(ok ? "ready" : "failed", ok ? nil : "load")
                return
            }
            let d = self.root.appendingPathComponent(m.dir, isDirectory: true)
            let total = max(m.files.reduce(0) { $0 + $1.size }, 1)
            let preloadRoots = MTModelPreload.defaultSearchRoots(appGroupId: MTVaultNames.group)
            var done = 0
            for f in m.files {
                let dst = d.appendingPathComponent(f.path)
                if (try? MTModelPreload.seedRawFileIfAvailable(
                    fileName: f.path,
                    dirName: m.dir,
                    expectedSha256: f.sha256,
                    expectedSize: Int64(f.size),
                    destinationFile: dst,
                    stampDir: d,
                    searchRoots: preloadRoots,
                    appGroupId: MTVaultNames.group
                )) == true {
                    done += f.size
                    continue
                }
                let urls = [f.url, f.urlAlt].compactMap { $0 }.compactMap { URL(string: $0) }
                guard !urls.isEmpty else {
                    self.emitProgress?(0, "failed", "bad-url")
                    self.emitState?("failed", "bad-url")
                    return
                }
                let before = done
                var tmpFile: URL?
                var lastErr: Error = URLError(.cannotLoadFromNetwork)
                for url in urls {
                    do {
                        let dl = try await MTDeviceSpeech.fetch(url, expectedSize: Int64(f.size)) { frac in
                            let overall = (Double(before) + frac * Double(f.size)) / Double(total)
                            DispatchQueue.main.async {
                                self.emitProgress?(min(0.98, overall), "downloading", nil)
                            }
                        }
                        try MTStreamHash.verifyFile(dl, expectedSha256: f.sha256, expectedSize: Int64(f.size))
                        tmpFile = dl
                        break
                    } catch {
                        lastErr = error
                    }
                }
                guard let verified = tmpFile else {
                    let code = mtdlCode(lastErr)
                    self.emitProgress?(0, "failed", code)
                    self.emitState?("failed", code)
                    return
                }
                do {
                    try FileManager.default.createDirectory(at: d, withIntermediateDirectories: true)
                    try? FileManager.default.removeItem(at: dst)
                    try FileManager.default.moveItem(at: verified, to: dst)
                    FileManager.default.createFile(
                        atPath: d.appendingPathComponent(".installed-" + f.sha256.lowercased()).path,
                        contents: Data()
                    )
                    MTModelPreload.recordInstalledMirror(appGroupId: MTVaultNames.group, dirName: m.dir, sha256: f.sha256)
                } catch {
                    try? FileManager.default.removeItem(at: verified)
                    let code = mtdlCode(error)
                    self.emitProgress?(0, "failed", code)
                    self.emitState?("failed", code)
                    return
                }
                done += f.size
            }
            let ok = self.loadIfInstalled(m)
            self.emitProgress?(1.0, ok ? "installed" : "failed", ok ? nil : "load")
            self.emitState?(ok ? "ready" : "failed", ok ? nil : "load")
        }
    }

    /// Branch B 流式降噪入口（仅喂 Silero VAD v5 与 Smart Turn BM12，绝不喂 ASR 与 ECAPA LID）。
    /// 未加载或出错时零开销原样返回 Branch A Raw PCM。
    func enhanceBranchB(_ rawPcm: [Float]) -> [Float] {
        guard !rawPcm.isEmpty else { return rawPcm }
#if canImport(SherpaOnnxC)
        lock.lock()
        defer { lock.unlock() }
        guard let dn = denoiser else { return rawPcm }
        rawDelayBuf.append(contentsOf: rawPcm)
        // 防御性上界：STFT hop 最大缓冲 < 2048 样本，超过说明上游异常，自动对齐尾部。
        if rawDelayBuf.count > 16_000 {
            rawDelayBuf.removeFirst(rawDelayBuf.count - 16_000)
        }
        let outPtr = rawPcm.withUnsafeBufferPointer { buf in
            SherpaOnnxOnlineSpeechDenoiserRun(dn, buf.baseAddress, Int32(buf.count), Self.sampleRate)
        }
        guard let out = outPtr else {
            // 首帧不足 512 样本预热期：暂不输出重复样本，待下一块完整 STFT 帧到达后逐点 0-lag 对齐输出。
            return []
        }
        defer { SherpaOnnxDestroyDenoisedAudio(out) }
        let outN = Int(out.pointee.n)
        guard outN > 0, let samplesPtr = out.pointee.samples else { return [] }
        let enh = Array(UnsafeBufferPointer(start: samplesPtr, count: outN))
        let take = min(outN, rawDelayBuf.count)
        guard take > 0 else { return enh }
        let rawAligned = Array(rawDelayBuf.prefix(take))
        rawDelayBuf.removeFirst(take)
        return Self.mixObservationAddition(enhanced: enh, raw: rawAligned, alpha: oaAlpha)
#else
        return rawPcm
#endif
    }
}
