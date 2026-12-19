// app/native/asr-routing.swift — BEL-449 / BEL-451 / BEL-452 / BEL-453：
// 去 Apple SpeechAnalyzer 后的纯 Foundation 核心决策层：
//   1. MTHardwareCaps：按运行时平台 + 物理内存 + 芯片架构分档（严禁硬编码机型字符串）
//   2. MTAsrRouter：12 语 66 语对确定性分包路由 + 语种幻觉白名单 + CJK 分词空格清洗
//   3. MTRollingDraftPolicy & MTRollingDraftStabilizer：滚动草稿节流 + LocalAgreement-2 稳定前缀防抖
//
// 纯 Foundation、无 SherpaOnnx / UIKit 强耦合：`scripts/test-asr-routing.swift` 直接编译验证。
// 由 scripts/sync-app-assets.js 紧随 model-gate.swift 贴入 ViewController.swift。
import Foundation
#if os(iOS)
import UIKit
#endif

// MARK: - 硬件分档能力（domain-design §2.4 规则 12(b)）

enum MTHardwareTier: String, Equatable {
    case legacy = "legacy"           // < 6 GB RAM（降级保护：自动用系统 AVSpeech 腾内存给 ASR）
    case standard = "standard"       // 6–7 GB RAM（基准 iPhone 14 Pro+；单 ASR 驻留）
    case highSpec = "high_spec"      // 8–15 GB RAM（iPhone 15 Pro+ / 16+ / M 系 iPad Pro；开放欧语大包）
    case desktopPro = "desktop_pro"  // Apple Silicon Mac / ≥16 GB iPad Pro（与 iOS 解耦，开放旗舰大包）
}

struct MTHardwareCaps: Equatable {
    let platform: String        // "ios" | "ipados" | "macos"
    let ramBytes: UInt64
    let ramGB: Int
    let isAppleSilicon: Bool
    let tier: MTHardwareTier

    /// 纯函数分档器（单测直接喂任意平台/内存组合，绝不硬编码机型名）。
    static func resolve(platform: String, ramBytes: UInt64, isAppleSilicon: Bool) -> MTHardwareCaps {
        let gb = Int((ramBytes &+ 536_870_912) / 1_073_741_824) // 四舍五入到整 GB（5.6–6.0 GB → 6）
        let tier: MTHardwareTier
        if (platform == "macos" && isAppleSilicon) || (platform == "ipados" && gb >= 16) {
            tier = .desktopPro
        } else if platform == "macos" && gb >= 16 {
            tier = .desktopPro
        } else if gb >= 8 {
            tier = .highSpec
        } else if gb >= 6 {
            tier = .standard
        } else {
            tier = .legacy
        }
        return MTHardwareCaps(platform: platform, ramBytes: ramBytes, ramGB: gb, isAppleSilicon: isAppleSilicon, tier: tier)
    }

    static func current() -> MTHardwareCaps {
        let plat: String
        #if os(macOS)
        plat = "macos"
        #elseif os(iOS)
        // UIDevice.current.userInterfaceIdiom 仅在主线程安全；若在后台则按保守 ios 兜底或同步读取
        if Thread.isMainThread {
            plat = (UIDevice.current.userInterfaceIdiom == .pad) ? "ipados" : "ios"
        } else {
            var isPad = false
            DispatchQueue.main.sync { isPad = (UIDevice.current.userInterfaceIdiom == .pad) }
            plat = isPad ? "ipados" : "ios"
        }
        #else
        plat = "ios"
        #endif
        let arm: Bool
        #if arch(arm64)
        arm = true
        #else
        arm = false
        #endif
        return resolve(platform: plat, ramBytes: ProcessInfo.processInfo.physicalMemory, isAppleSilicon: arm)
    }

    /// 跨桥发给 JS 的硬件与磁盘能力快照（零隐私字段，无机型序列号/UDID）。
    func toDictionary(availableDiskBytes: Int64? = nil, packDiskBytes: [String: Int64] = [:]) -> [String: Any] {
        var d: [String: Any] = [
            "platform": platform,
            "ramGB": ramGB,
            "isAppleSilicon": isAppleSilicon,
            "tier": tier.rawValue,
            "recommendSystemTts": tier == .legacy,
            "supportsEuLargePack": tier == .highSpec || tier == .desktopPro,
            "supportsFlagshipPack": tier == .desktopPro,
        ]
        if let avail = availableDiskBytes { d["availableDiskBytes"] = avail }
        if !packDiskBytes.isEmpty { d["packDiskBytes"] = packDiskBytes }
        return d
    }
}

// MARK: - 12 语确定性分包路由（domain-design §2.4 规则 12(c)）

enum MTAsrPackKind: String, Equatable {
    case packASenseVoice = "sensevoice_4lang"
    case packBWhisper = "whisper_12lang"
    case euParakeet = "parakeet_tdt_eu"
    case flagshipQwen3 = "qwen3_asr"

    /// 非自回归 CTC / TDT 模型推理极快（RTF ≤ 0.06），支持 550 ms 高频滚动草稿。
    var isFastRolling: Bool {
        switch self {
        case .packASenseVoice, .euParakeet: return true
        case .packBWhisper, .flagshipQwen3: return false
        }
    }
}

struct MTAsrRoutePlan: Equatable {
    let pack: MTAsrPackKind
    /// 传给底层识别器的语言提示：单语/锁定时为具体短码（如 "fr"/"zh"），双语 Pack A 为 "auto"，双语 Pack B 为 ""。
    let engineLang: String
    let activeBases: [String]
    let isFastRolling: Bool
}

enum MTAsrRouter {
    /// 大肚猴 12 语标准 BCP-47 清单（与 build/langs.config.js 对齐，永不依赖 Apple SpeechAnalyzer 探针）。
    static let supportedLocales: [String] = [
        "ar-SA", "de-DE", "en-US", "es-ES", "fr-FR", "it-IT",
        "ja-JP", "ko-KR", "pt-BR", "ru-RU", "th-TH", "zh-CN", "zh-TW"
    ]

    static let packALangs: Set<String> = ["zh", "en", "ja", "ko", "yue"]
    static let packBOnlyLangs: Set<String> = ["th", "ar", "ru", "fr", "de", "es", "pt", "it"]
    static let all12Langs: Set<String> = packALangs.union(packBOnlyLangs)
    /// NVIDIA Parakeet TDT 0.6B v3 覆盖的 7 门欧语 + 英语（BEL-452 实测 6 语语义 WER 0.0%，36× 实时）。
    static let euParakeetLangs: Set<String> = ["en", "fr", "de", "es", "pt", "it", "ru"]
    /// Qwen3-ASR 0.6B INT8（BEL-453 Apple Silicon SherpaOnnxC 1.13.8 实测全 12 语 0 复读循环：
    /// th CER 2.8%、ar WER 7.5%、静音守卫 6/6 全通过；严禁套用 Whisper 2× 尾静音填充）。
    static let qwen3WhitelistLangs: Set<String> = all12Langs

    static func baseCode(_ locale: String) -> String {
        let s = locale.trimmingCharacters(in: CharacterSet(charactersIn: "<|> \t\n\r"))
        return s.split(whereSeparator: { $0 == "-" || $0 == "_" }).first.map(String.init)?.lowercased() ?? s.lowercased()
    }

    static func isSupportedLocale(_ locale: String) -> Bool {
        all12Langs.contains(baseCode(locale))
    }

    /// 66 语对（及单语实时字幕）确定性路由：
    ///   1. 若用户显式选择并已安装高阶包且覆盖当前全部语种（且满足白名单与硬件档）→ 优先走高阶包；
    ///   2. 否则若全部语种 ⊆ {zh, en, ja, ko, yue} → Pack A (`SenseVoice-Small v4`)；
    ///   3. 否则（含任意 8 门非 SenseVoice 语种）→ 单驻留 Pack B (`Whisper-small v3` 全 12 语回放)。
    static func route(locales: [String],
                      tier: MTHardwareTier = .standard,
                      preferredPack: MTAsrPackKind? = nil,
                      installedPacks: Set<MTAsrPackKind> = [.packASenseVoice, .packBWhisper]) -> MTAsrRoutePlan {
        var bases: [String] = []
        for loc in locales {
            let b = baseCode(loc)
            if !b.isEmpty && !bases.contains(b) { bases.append(b) }
        }
        if bases.isEmpty { bases = ["zh"] }
        let baseSet = Set(bases)
        let singleBase = (bases.count == 1) ? bases[0] : nil

        // 1) 可选高阶大包命中（仅在已安装 + 硬件档允许 + 覆盖全部语种时激活）
        if let pref = preferredPack, installedPacks.contains(pref) {
            switch pref {
            case .euParakeet:
                if (tier == .highSpec || tier == .desktopPro) && baseSet.isSubset(of: euParakeetLangs) {
                    return MTAsrRoutePlan(pack: .euParakeet, engineLang: singleBase ?? "", activeBases: bases, isFastRolling: true)
                }
            case .flagshipQwen3:
                if tier == .desktopPro && baseSet.isSubset(of: qwen3WhitelistLangs) {
                    return MTAsrRoutePlan(pack: .flagshipQwen3, engineLang: singleBase ?? "", activeBases: bases, isFastRolling: false)
                }
            case .packASenseVoice, .packBWhisper:
                break
            }
        }

        // 2) 自动档：高规格/桌面已装高阶大包时按场景自动生效
        //    - ≥8 GB（high_spec / desktop_pro）装了欧语大包且当前会话完全落在欧语+英（且含至少一门欧语）→ 优先 Parakeet TDT（36× 实时，0% 语义 WER）
        //    - desktop_pro 装了 Qwen3-ASR 0.6B 旗舰大包 → 自动接管全 12 语
        if preferredPack == nil && (tier == .highSpec || tier == .desktopPro) && installedPacks.contains(.euParakeet)
            && baseSet.isSubset(of: euParakeetLangs) && !baseSet.isDisjoint(with: packBOnlyLangs) {
            return MTAsrRoutePlan(pack: .euParakeet, engineLang: singleBase ?? "", activeBases: bases, isFastRolling: true)
        }
        if preferredPack == nil && tier == .desktopPro && installedPacks.contains(.flagshipQwen3)
            && baseSet.isSubset(of: qwen3WhitelistLangs) {
            return MTAsrRoutePlan(pack: .flagshipQwen3, engineLang: singleBase ?? "", activeBases: bases, isFastRolling: false)
        }

        // 3) Pack A：纯 zh/en/ja/ko/yue 语对（43× 实时）
        if baseSet.isSubset(of: packALangs) {
            let engLang = singleBase ?? "auto"
            return MTAsrRoutePlan(pack: .packASenseVoice, engineLang: engLang, activeBases: bases, isFastRolling: true)
        }

        // 4) Pack B：含任意 th/ar/ru/fr/de/es/pt/it（全 12 语回放，单驻留零切包卡顿）
        return MTAsrRoutePlan(pack: .packBWhisper, engineLang: singleBase ?? "", activeBases: bases, isFastRolling: false)
    }

    /// 将当前会话 locale 列表映射到缺失需要下载的最小 ASR 包集合（顺序固定）。
    static func requiredDefaultPacks(for locales: [String]) -> [MTAsrPackKind] {
        var bases: [String] = []
        for loc in locales {
            let b = baseCode(loc)
            if !b.isEmpty && !bases.contains(b) { bases.append(b) }
        }
        let baseSet = Set(bases)
        var need: [MTAsrPackKind] = []
        if !baseSet.isDisjoint(with: packALangs) { need.append(.packASenseVoice) }
        if !baseSet.isDisjoint(with: packBOnlyLangs) { need.append(.packBWhisper) }
        return need.isEmpty ? [.packASenseVoice] : need
    }

    /// 清洗 SenseVoice SentencePiece 在日语/中文汉字与假名间残留的多余空格（保留拉丁词间空格与韩语词间空格）。
    static func cleanCjkSpaces(_ raw: String, lang: String) -> String {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return "" }
        let b = baseCode(lang)
        guard b == "zh" || b == "ja" || b == "yue" || b.isEmpty else { return trimmed }
        let scalars = Array(trimmed.unicodeScalars)
        var out: [UnicodeScalar] = []
        out.reserveCapacity(scalars.count)
        func isHanOrKana(_ s: UnicodeScalar) -> Bool {
            let v = s.value
            return (0x4E00...0x9FFF).contains(v)
                || (0x3400...0x4DBF).contains(v)
                || (0x3040...0x309F).contains(v) // Hiragana
                || (0x30A0...0x30FF).contains(v) // Katakana
                || (0x3000...0x303F).contains(v) // CJK punctuation
                || (0xFF00...0xFFEF).contains(v) // Fullwidth punct
        }
        for i in 0..<scalars.count {
            let c = scalars[i]
            if c == " ", !out.isEmpty, i + 1 < scalars.count {
                let prev = out[out.count - 1]
                let next = scalars[i + 1]
                if isHanOrKana(prev) && isHanOrKana(next) {
                    continue
                }
            }
            out.append(c)
        }
        return String(String.UnicodeScalarView(out))
    }
}

// MARK: - 滚动草稿节流策略 & LocalAgreement-2 前缀防抖（domain-design §2.4 规则 12(d)）

struct MTRollingDraftPolicy: Equatable {
    let minSpeechSec: Double
    let intervalSec: Double
    let maxWindowSec: Double

    static let fast = MTRollingDraftPolicy(minSpeechSec: 0.60, intervalSec: 0.55, maxWindowSec: 8.0)
    static let autoregressive = MTRollingDraftPolicy(minSpeechSec: 2.50, intervalSec: 1.60, maxWindowSec: 10.0)

    static func forPack(_ pack: MTAsrPackKind) -> MTRollingDraftPolicy {
        pack.isFastRolling ? .fast : .autoregressive
    }

    func shouldFire(speechSec: Double, elapsedSinceLastSec: Double, isBusy: Bool, finalPending: Bool) -> Bool {
        guard !isBusy && !finalPending else { return false }
        guard speechSec >= minSpeechSec else { return false }
        return elapsedSinceLastSec >= intervalSec
    }
}

/// LocalAgreement-2 滚动草稿稳定器：
/// 连续两次滚动假设重合的最长公共前缀自动锁定为 `committedPrefix`，
/// 防止滑动窗重解时句首/句中已确认文字反复闪烁跳变；定稿（`stt-final`）时清空。
final class MTRollingDraftStabilizer {
    private(set) var committedPrefix: String = ""
    private(set) var lastHyp: String = ""

    func reset() {
        committedPrefix = ""
        lastHyp = ""
    }

    /// 喂入最新一次滚动假设，返回稳定后的展示草稿文本。
    func update(_ rawHyp: String) -> String {
        let hyp = rawHyp.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !hyp.isEmpty else { return committedPrefix }

        if !lastHyp.isEmpty {
            let lcp = Self.boundarySafeLCP(lastHyp, hyp)
            if lcp.count > committedPrefix.count && lcp.hasPrefix(committedPrefix) {
                committedPrefix = lcp
            }
        }
        lastHyp = hyp

        if committedPrefix.isEmpty {
            return hyp
        }
        if hyp.hasPrefix(committedPrefix) {
            return hyp
        }
        // 新假设在已锁定前缀内发生轻微抖动：保住已锁定前缀，只拼接最新假设超出前缀长度后的尾部。
        if hyp.count <= committedPrefix.count {
            return committedPrefix
        }
        let tailStart = hyp.index(hyp.startIndex, offsetBy: committedPrefix.count)
        let tail = String(hyp[tailStart...])
        return committedPrefix + tail
    }

    /// 词边界/字符边界安全的最长公共前缀：
    /// 对拉丁/西里尔/阿拉伯等空格分词语言回退到最近词边界，避免锁死半个单词；对 CJK/泰语按字符对齐。
    static func boundarySafeLCP(_ a: String, _ b: String) -> String {
        let ca = Array(a)
        let cb = Array(b)
        let lim = min(ca.count, cb.count)
        var k = 0
        while k < lim && ca[k] == cb[k] { k += 1 }
        if k == 0 { return "" }
        // 若正好停在两个字符串的末尾，或下一字符为空白/标点，直接返回。
        let atEnd = (k == ca.count && k == cb.count)
        let nextIsBreak: Bool = {
            if k < ca.count && (ca[k].isWhitespace || ca[k].isPunctuation) { return true }
            if k < cb.count && (cb[k].isWhitespace || cb[k].isPunctuation) { return true }
            return false
        }()
        let prev = ca[k - 1]
        if atEnd || nextIsBreak || isNonSpaceScriptChar(prev) || prev.isWhitespace || prev.isPunctuation {
            return String(ca[0..<k])
        }
        // 拉丁/空格分词语言停在单词中间：退回最近的空白/标点边界。
        var back = k - 1
        while back > 0 && !ca[back].isWhitespace && !ca[back].isPunctuation {
            back -= 1
        }
        if back == 0 && !ca[0].isWhitespace && !ca[0].isPunctuation {
            return ""
        }
        return String(ca[0...back])
    }

    private static func isNonSpaceScriptChar(_ ch: Character) -> Bool {
        guard let sc = ch.unicodeScalars.first else { return false }
        let v = sc.value
        return (0x4E00...0x9FFF).contains(v)
            || (0x3400...0x4DBF).contains(v)
            || (0x3040...0x30FF).contains(v)
            || (0x0E00...0x0E7F).contains(v) // Thai
    }
}
