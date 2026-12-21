// app/native/qwen3-tts-plugin/MTQwen3TtsPlugin.swift — BEL-471 v2 Phase 2
// Mac-only (macOS 14.0+ arm64) Loadable Bundle 插件（Contents/PlugIns/MTQwen3TTS.bundle），
// 承载 Qwen3-TTS 0.6B 8-bit MLX 本地神经语音推理（Apache-2.0，10 语 9 音色，24 kHz）。
//
// 为什么隔离在独立 Bundle 中：
//   1. 主 Mac App 保持 MACOSX_DEPLOYMENT_TARGET = 13.3（build/os-floor.config.js 不可抬高），
//      iOS/iPadOS App 保持 16.4 且零 MLX 符号与体积。
//   2. 仅在 Apple Silicon + ≥16 GB RAM + macOS 14+ 的 Mac 上首次选用 Qwen3 朗读时懒加载，
//      其余用户 0 ms 冷启代价、0 字节 GPU 内存占用。
//   3. 严禁硬编码用户可见文案；错误以协议码回传给主 App。

import Foundation
import MLX
import MLXAudioCore
import MLXAudioTTS

@objc(MTQwen3TtsEngine)
public protocol MTQwen3TtsEngine: NSObjectProtocol {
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

@objc(MTQwen3TtsPlugin)
public final class MTQwen3TtsPlugin: NSObject, MTQwen3TtsEngine {
    private let stateLock = NSLock()
    private var loadedDir: String = ""
    private var model: Qwen3TTSModel?
    private var activeTask: Task<Void, Never>?

    private static let langMap: [String: String] = [
        "zh": "chinese",
        "en": "english",
        "ja": "japanese",
        "ko": "korean",
        "de": "german",
        "fr": "french",
        "es": "spanish",
        "it": "italian",
        "pt": "portuguese",
        "ru": "russian",
    ]

    private static let validVoices: Set<String> = [
        "Vivian", "Serena", "Uncle_Fu", "Ryan", "Aiden",
        "Ono_Anna", "Sohee", "Eric", "Dylan",
    ]

    public override init() {
        super.init()
        configureMetallibPathIfNeeded()
    }

    private func configureMetallibPathIfNeeded() {
        let bundle = Bundle(for: MTQwen3TtsPlugin.self)
        let fm = FileManager.default
        let candidates: [URL?] = [
            bundle.resourceURL?.appendingPathComponent("mlx-swift_Cmlx.bundle/Contents/Resources/default.metallib"),
            bundle.resourceURL?.appendingPathComponent("mlx-swift_Cmlx.bundle/default.metallib"),
            bundle.resourceURL?.appendingPathComponent("default.metallib"),
            bundle.resourceURL?.appendingPathComponent("mlx.metallib"),
            bundle.executableURL?.deletingLastPathComponent().appendingPathComponent("mlx.metallib"),
        ]
        for case let u? in candidates {
            if fm.fileExists(atPath: u.path) {
                setenv("MLX_METAL_LIBRARY_PATH", u.path, 0)
                break
            }
        }
    }

    private func resolveLanguage(_ code: String) -> String {
        let base = code.lowercased().split(separator: "-").first.map(String.init) ?? ""
        return Self.langMap[base] ?? "auto"
    }

    private func resolveVoice(_ raw: String) -> String {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        if Self.validVoices.contains(trimmed) { return trimmed }
        if let hit = Self.validVoices.first(where: { $0.caseInsensitiveCompare(trimmed) == .orderedSame }) {
            return hit
        }
        return "Vivian"
    }

    public func synthesize(
        modelDir: String,
        text: String,
        voice: String,
        language: String,
        isCancelled: @escaping () -> Bool,
        onChunk: @escaping (Data, Int32) -> Void,
        completion: @escaping (Bool, String) -> Void
    ) {
        let cleanText = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !cleanText.isEmpty else {
            completion(true, "")
            return
        }

        stateLock.lock()
        activeTask?.cancel()
        stateLock.unlock()

        let task = Task(priority: .userInitiated) { [weak self] in
            guard let self else {
                completion(false, "load")
                return
            }
            do {
                if isCancelled() || Task.isCancelled {
                    completion(true, "")
                    return
                }
                let tts = try await self.ensureModel(dirPath: modelDir)
                if isCancelled() || Task.isCancelled {
                    completion(true, "")
                    return
                }
                let spk = self.resolveVoice(voice)
                let langName = self.resolveLanguage(language)
                let sr = Int32(tts.sampleRate > 0 ? tts.sampleRate : 24000)
                let params = GenerateParameters(
                    maxTokens: 1200,
                    temperature: 0.7,
                    topP: 0.95,
                    repetitionPenalty: 1.05
                )
                let stream = tts.generateStream(
                    text: cleanText,
                    voice: spk,
                    refAudio: nil as MaterializedArray?,
                    refText: nil,
                    language: langName,
                    generationParameters: params,
                    streamingInterval: 2.0
                )
                // BEL-471 v2 Stage B 音频质量修复：
                // 1) 首段预缓冲 ≥ 3.0s（或短句整句收齐）再推流，消除 0.5s 切片下 GPU 稍慢于实时导致的句中 1.5s 死停；
                // 2) 全句统一固定 RMS 响度归一（目标 RMS 0.11 / 峰值上限 0.55，仅衰减不放大底噪），消除 Vivian 响度突跳；
                // 3) 首帧 10ms 余弦淡入 + 尾帧 5ms 余弦淡出，消除句首脉冲微点。
                let prebufferSamples = Int(sr) * 3
                let fadeInSamples = max(1, Int(sr) / 100)
                let fadeOutSamples = max(1, Int(sr) / 200)
                var prebuffer: [Float] = []
                var emittedFirst = false
                var utteranceGain: Float = 1.0
                var pendingTail: [Float]? = nil

                func computeUtteranceGain(_ buf: [Float]) -> Float {
                    guard !buf.isEmpty else { return 1.0 }
                    var sumSq: Double = 0
                    var peak: Float = 0
                    for x in buf {
                        let ax = abs(x)
                        if ax > peak { peak = ax }
                        sumSq += Double(x) * Double(x)
                    }
                    let rms = Float(sqrt(sumSq / Double(buf.count)))
                    var g: Float = 1.0
                    if rms > 0.11 { g = min(g, 0.11 / rms) }
                    if peak > 0.55 { g = min(g, 0.55 / peak) }
                    return max(0.35, min(1.0, g))
                }

                func emitPCM(_ raw: [Float], applyFadeIn: Bool, applyFadeOut: Bool) {
                    guard !raw.isEmpty else { return }
                    var out = raw
                    if utteranceGain < 0.999 {
                        for i in 0..<out.count {
                            let v = out[i] * utteranceGain
                            out[i] = max(-0.85, min(0.85, v))
                        }
                    }
                    if applyFadeIn {
                        let n = min(fadeInSamples, out.count)
                        for i in 0..<n {
                            let w = 0.5 - 0.5 * cos(Float.pi * Float(i) / Float(n))
                            out[i] *= w
                        }
                    }
                    if applyFadeOut {
                        let n = min(fadeOutSamples, out.count)
                        let start = out.count - n
                        for i in 0..<n {
                            let w = 0.5 + 0.5 * cos(Float.pi * Float(i) / Float(n))
                            out[start + i] *= w
                        }
                    }
                    let pcmData = out.withUnsafeBufferPointer { Data(buffer: $0) }
                    onChunk(pcmData, sr)
                }

                for try await event in stream {
                    if isCancelled() || Task.isCancelled {
                        break
                    }
                    if case .audio(let chunk) = event {
                        let samples = chunk.asArray(Float.self)
                        guard !samples.isEmpty else { continue }
                        if !emittedFirst {
                            prebuffer.append(contentsOf: samples)
                            if prebuffer.count >= prebufferSamples {
                                utteranceGain = computeUtteranceGain(prebuffer)
                                pendingTail = prebuffer
                                prebuffer.removeAll(keepingCapacity: false)
                                emittedFirst = true
                            }
                        } else {
                            if let prev = pendingTail {
                                emitPCM(prev, applyFadeIn: true, applyFadeOut: false)
                                pendingTail = nil
                            }
                            emitPCM(samples, applyFadeIn: false, applyFadeOut: false)
                        }
                    }
                }
                var emittedAny = emittedFirst
                if !(isCancelled() || Task.isCancelled) {
                    if !emittedFirst && !prebuffer.isEmpty {
                        utteranceGain = computeUtteranceGain(prebuffer)
                        emitPCM(prebuffer, applyFadeIn: true, applyFadeOut: true)
                        emittedAny = true
                    } else if let prev = pendingTail {
                        emitPCM(prev, applyFadeIn: true, applyFadeOut: true)
                        emittedAny = true
                    }
                }
                Memory.clearCache()
                if isCancelled() || Task.isCancelled {
                    completion(true, "")
                } else if emittedAny {
                    completion(true, "")
                } else {
                    completion(false, "load")
                }
            } catch {
                Memory.clearCache()
                if isCancelled() || Task.isCancelled {
                    completion(true, "")
                } else {
                    completion(false, "load")
                }
            }
        }
        stateLock.lock()
        activeTask = task
        stateLock.unlock()
    }

    private func ensureModel(dirPath: String) async throws -> Qwen3TTSModel {
        stateLock.lock()
        if let m = model, loadedDir == dirPath {
            stateLock.unlock()
            return m
        }
        model = nil
        loadedDir = ""
        stateLock.unlock()
        Memory.clearCache()

        // 限制 MLX 缓存上限（256 MB），避免长会话把 Unified Memory 撑爆。
        Memory.cacheLimit = 256 * 1024 * 1024
        let dirURL = URL(fileURLWithPath: dirPath, isDirectory: true)
        let loaded = try await Qwen3TTSModel.fromModelDirectory(dirURL)

        stateLock.lock()
        self.model = loaded
        self.loadedDir = dirPath
        stateLock.unlock()
        return loaded
    }

    public func unload() {
        stateLock.lock()
        activeTask?.cancel()
        activeTask = nil
        model = nil
        loadedDir = ""
        stateLock.unlock()
        Memory.clearCache()
    }
}
