// app/native/mac-flagship-tts.swift — BEL-471 v2 Phase 2
// 主 App 侧（macOS 13.3 兼容）的 Mac 旗舰 Qwen3-TTS 0.6B 动态加载桥。
//
// 关键不变量：
//   1. 绝不在主 App 中 import MLX / MLXAudioTTS（保持 macOS 13.3 与 iOS 16.4 下限，零 iOS 链接）。
//   2. 仅在 `#if os(macOS) && arch(arm64)` + `if #available(macOS 14.0, *)` + RAM ≥ 16 GB 下
//      按需从 `Contents/PlugIns/MTQwen3TTS.bundle` 懒加载 `MTQwen3TtsPlugin`。
//   3. 单神经 TTS 内存互斥：启用前调用方先驱逐 ONNX/Sherpa TTS；空闲 5 分钟或删包时主动 unload()
//      触发 `Memory.clearCache()` 归还 Apple Silicon 统一内存。

import Foundation

#if os(macOS) && arch(arm64)
@objc(MTQwen3TtsEngine)
protocol MTQwen3TtsEngine: NSObjectProtocol {
    func synthesize(
        modelDir: String,
        text: String,
        voice: String,
        language: String,
        isCancelled: @escaping () -> Bool,
        onChunk: @escaping (Data, Int32) -> Void,
        completion: @escaping (Bool, String) -> Void
    )
    func unload()
}
#endif

final class MTMacFlagshipTts {
    static let shared = MTMacFlagshipTts()

    static let supportedLangs: Set<String> = ["zh", "en", "ja", "ko", "de", "fr", "es", "it", "pt", "ru"]
    static let bundleName = "MTQwen3TTS.bundle"
    private let idleTimeoutSec: TimeInterval = 300.0

    private let lock = NSLock()
    private var loadedDirPath: String = ""
    private var idleWorkItem: DispatchWorkItem?
#if os(macOS) && arch(arm64)
    private var pluginBundle: Bundle?
    private var engine: MTQwen3TtsEngine?
#endif

    private init() {}

    /// 本机 App 包内是否携带 MTQwen3TTS.bundle 且满足 Apple Silicon + ≥16 GB + macOS 14+ 硬件门槛。
    static func isRuntimeAvailable() -> Bool {
#if os(macOS) && arch(arm64)
        let caps = MTHardwareCaps.current()
        let osMajor = ProcessInfo.processInfo.operatingSystemVersion.majorVersion
        guard caps.platform == "macos", caps.isAppleSilicon, caps.ramGB >= 16, osMajor >= 14 else {
            return false
        }
        return pluginBundleURL() != nil
#else
        return false
#endif
    }

    static func pluginBundleURL() -> URL? {
#if os(macOS) && arch(arm64)
        let fm = FileManager.default
        if let plugIns = Bundle.main.builtInPlugInsURL {
            let u = plugIns.appendingPathComponent(bundleName, isDirectory: true)
            if fm.fileExists(atPath: u.path) { return u }
        }
        let sibling = Bundle.main.bundleURL.appendingPathComponent("Contents/PlugIns/" + bundleName, isDirectory: true)
        if fm.fileExists(atPath: sibling.path) { return sibling }
#endif
        return nil
    }

    private func rescheduleIdleUnload() {
        lock.lock()
        idleWorkItem?.cancel()
        let work = DispatchWorkItem { [weak self] in
            self?.unload()
        }
        idleWorkItem = work
        lock.unlock()
        DispatchQueue.global(qos: .utility).asyncAfter(deadline: .now() + idleTimeoutSec, execute: work)
    }

    func synthesize(
        dir: URL,
        text: String,
        voice: String,
        language: String,
        isCancelled: @escaping () -> Bool,
        onChunk: @escaping (UnsafePointer<Float>, Int, Double) -> Void,
        completion: @escaping (Bool, String) -> Void
    ) {
#if os(macOS) && arch(arm64)
        guard #available(macOS 14.0, *) else {
            completion(false, "unsupported")
            return
        }
        guard let eng = loadEngineIfNeeded() else {
            completion(false, "unsupported")
            return
        }
        lock.lock()
        idleWorkItem?.cancel()
        idleWorkItem = nil
        loadedDirPath = dir.path
        lock.unlock()

        eng.synthesize(
            modelDir: dir.path,
            text: text,
            voice: voice,
            language: language,
            isCancelled: isCancelled,
            onChunk: { pcmData, sampleRate in
                let count = pcmData.count / MemoryLayout<Float>.size
                guard count > 0 else { return }
                pcmData.withUnsafeBytes { raw in
                    guard let ptr = raw.baseAddress?.assumingMemoryBound(to: Float.self) else { return }
                    onChunk(ptr, count, Double(sampleRate > 0 ? sampleRate : 24000))
                }
            },
            completion: { [weak self] ok, reason in
                self?.rescheduleIdleUnload()
                completion(ok, reason)
            }
        )
#else
        completion(false, "unsupported")
#endif
    }

    func evict(dirPath: String) {
        lock.lock()
        let match = loadedDirPath.isEmpty || loadedDirPath == dirPath
        lock.unlock()
        if match { unload() }
    }

    func unload() {
        lock.lock()
        idleWorkItem?.cancel()
        idleWorkItem = nil
        loadedDirPath = ""
#if os(macOS) && arch(arm64)
        let eng = engine
        engine = nil
#endif
        lock.unlock()
#if os(macOS) && arch(arm64)
        eng?.unload()
#endif
    }

#if os(macOS) && arch(arm64)
    private func loadEngineIfNeeded() -> MTQwen3TtsEngine? {
        lock.lock()
        if let cur = engine {
            lock.unlock()
            return cur
        }
        lock.unlock()

        guard let url = Self.pluginBundleURL(), let bundle = Bundle(url: url) else {
            return nil
        }
        if !bundle.isLoaded {
            do {
                try bundle.loadAndReturnError()
            } catch {
                return nil
            }
        }
        guard let cls = (bundle.principalClass ?? NSClassFromString("MTQwen3TtsPlugin")) as? NSObject.Type else {
            return nil
        }
        let instance = cls.init()
        guard let eng = instance as? MTQwen3TtsEngine else {
            return nil
        }
        lock.lock()
        pluginBundle = bundle
        engine = eng
        lock.unlock()
        return eng
    }
#endif
}
