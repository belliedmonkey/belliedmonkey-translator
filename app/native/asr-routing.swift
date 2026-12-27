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

    /// BEL-562：查询 Apple Silicon 性能核数（`hw.perflevel0.physicalcpu`），避免混入 E-Core 拖尾；
    /// 实测 M2 Pro（8P+4E）ORT 1.28.2 下必须再按引擎架构上限封顶（`MTAsrRouter.recommendedOrtThreads`），
    /// 严禁直接把全部物理核（12）甚至全部性能核（8）喂给单句 batch=1 ORT 线程池。
    static func performanceCoreCount() -> Int {
        var val: Int32 = 0
        var size = MemoryLayout<Int32>.size
        if sysctlbyname("hw.perflevel0.physicalcpu", &val, &size, nil, 0) == 0, val > 0 {
            return Int(val)
        }
        return max(1, ProcessInfo.processInfo.activeProcessorCount)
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

    /// BEL-562（M2 Pro 8P+4E 5 轮交叉实测编码）：
    /// 为 ORT / SherpaOnnxC 推荐单句推理线程数，严格以 `hw.perflevel0.physicalcpu` 为硬上界（杜绝 E-Core 拖尾）
    /// 并叠加架构封顶（CTC=2，桌面大包=4），规避 ORT 1.28.2 超过 4 线程时的 intra-op 屏障争抢退化。
    static func recommendedOrtThreads(pack: MTAsrPackKind, tier: MTHardwareTier, pCores: Int = MTHardwareCaps.performanceCoreCount()) -> Int {
        let safeP = max(1, pCores)
        let archCap: Int
        switch pack {
        case .packASenseVoice:
            archCap = 2
        case .packBWhisper:
            archCap = (tier == .desktopPro) ? 4 : 2
        case .euParakeet:
            archCap = (tier == .desktopPro) ? 4 : 2
        case .flagshipQwen3:
            archCap = 4
        }
        return min(archCap, safeP)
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

    /// 清洗 SenseVoice SentencePiece 在日语/中文汉字与假名间残留的多余空格（保留拉丁词间空格与韩语词间空格），
    /// 同时修复拉丁词与数字紧贴缺空格（如 `at830` → `at 830`）与 CTC 尾音节重复拼接伪影（如 `terminalminal` → `terminal`）。
    static func cleanCjkSpaces(_ raw: String, lang: String) -> String {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return "" }
        let b = baseCode(lang)
        var text = trimmed
        if b == "zh" || b == "ja" || b == "yue" || b.isEmpty {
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
            text = String(String.UnicodeScalarView(out))
        }
        return normalizeLatinArtifacts(normalizeStrayFullwidthPunct(text))
    }

    /// BEL-504 零成本微规则：多语 ASR 在纯拉丁/英文句偶吐中文全角标点（`，。！？；：`）时，
    /// 若整句不含任何 CJK（汉字/假名/谚文）字符，则归一化为 ASCII 半角标点并规整标点后空格，
    /// 避免污染下游英文翻译与 TTS 断句；含任意 CJK 字符时原样保留。
    static func normalizeStrayFullwidthPunct(_ s: String) -> String {
        guard !s.isEmpty else { return "" }
        for sc in s.unicodeScalars {
            let v = sc.value
            if (0x4E00...0x9FFF).contains(v)
                || (0x3400...0x4DBF).contains(v)
                || (0x3040...0x30FF).contains(v)
                || (0xAC00...0xD7AF).contains(v) {
                return s
            }
        }
        var hasFullwidth = false
        for ch in s {
            if ch == "，" || ch == "。" || ch == "！" || ch == "？" || ch == "；" || ch == "：" {
                hasFullwidth = true
                break
            }
        }
        guard hasFullwidth else { return s }
        let scalars = Array(s.unicodeScalars)
        var out = String()
        out.reserveCapacity(s.count)
        for i in 0..<scalars.count {
            let sc = scalars[i]
            let ascii: Character?
            switch sc.value {
            case 0xFF0C: ascii = ","
            case 0x3002: ascii = "."
            case 0xFF01: ascii = "!"
            case 0xFF1F: ascii = "?"
            case 0xFF1B: ascii = ";"
            case 0xFF1A: ascii = ":"
            default: ascii = nil
            }
            if let a = ascii {
                out.append(a)
                if i + 1 < scalars.count {
                    let next = scalars[i + 1]
                    if next != " " && next != "\t" && next != "\n"
                        && next != "\"" && next != "'" && next != ")" && next != "]" {
                        out.append(" ")
                    }
                }
            } else {
                out.unicodeScalars.append(sc)
            }
        }
        return out
    }

    /// 修复 CTC/BPE 在拉丁语种滚动窗上偶发的两个伪影：
    ///   1. 介词/单词与纯数字紧贴缺空格（如 `at830` → `at 830`，但保留常见型号如 `v3` / `5G` / `MP3`）；
    ///   2. 尾音节重复子词粘贴（如 `terminalminal` → `terminal`：≥4 字符后缀紧接自身重复）。
    static func normalizeLatinArtifacts(_ s: String) -> String {
        guard !s.isEmpty else { return "" }
        let tokens = s.split(separator: " ", omittingEmptySubsequences: false).map(String.init)
        var out: [String] = []
        out.reserveCapacity(tokens.count)
        for tok in tokens {
            guard !tok.isEmpty else { continue }
            // 拆分尾部标点，避免影响词尾检查
            var core = tok
            var trailingPunct = ""
            while let last = core.last, (last == "." || last == "," || last == "?" || last == "!" || last == ":" || last == ";") {
                trailingPunct.insert(last, at: trailingPunct.startIndex)
                core.removeLast()
            }
            // 1) 去尾音节重复（len >= 8 且末尾存在长度 >= 2 的连续重叠后缀 X + X，例如 terminal + minal 或 terminal + al）
            if core.count >= 8 && core.allSatisfy({ $0.isASCII && $0.isLetter }) {
                let chars = Array(core)
                let lower = Array(core.lowercased())
                let maxHalf = chars.count / 2
                if maxHalf >= 2 {
                    for subLen in stride(from: maxHalf, through: 2, by: -1) {
                        let aStart = chars.count - 2 * subLen
                        let bStart = chars.count - subLen
                        if Array(lower[aStart..<bStart]) == Array(lower[bStart..<chars.count]) {
                            core = String(chars[0..<bStart])
                            break
                        }
                    }
                }
            }
            // 2) 小写英文词 (>=2 字母) 紧接 >=2 位数字（如 at830 / on12）→ 插入空格
            if core.count >= 4 {
                let chars = Array(core)
                var splitAt: Int? = nil
                for i in 2..<(chars.count - 1) {
                    if chars[i].isASCII && chars[i].isNumber
                        && chars[0..<i].allSatisfy({ $0.isASCII && $0.isLetter && $0.isLowercase })
                        && chars[i..<chars.count].allSatisfy({ $0.isASCII && $0.isNumber }) {
                        splitAt = i
                        break
                    }
                }
                if let idx = splitAt {
                    core = String(chars[0..<idx]) + " " + String(chars[idx..<chars.count])
                }
            }
            out.append(core + trailingPunct)
        }
        return out.joined(separator: " ")
    }
}

// MARK: - 滚动草稿节流策略 & LocalAgreement-2 前缀防抖（domain-design §2.4 规则 12(d)）

struct MTRollingDraftPolicy: Equatable {
    let minSpeechSec: Double
    let intervalSec: Double
    let maxWindowSec: Double
    let maxBackoffIntervalSec: Double
    let degradeThresholdSec: Double
    let degradeConsecutive: Int

    init(minSpeechSec: Double,
         intervalSec: Double,
         maxWindowSec: Double,
         maxBackoffIntervalSec: Double = 4.0,
         degradeThresholdSec: Double = 1.2,
         degradeConsecutive: Int = 2) {
        self.minSpeechSec = minSpeechSec
        self.intervalSec = intervalSec
        self.maxWindowSec = maxWindowSec
        self.maxBackoffIntervalSec = max(intervalSec, maxBackoffIntervalSec)
        self.degradeThresholdSec = degradeThresholdSec
        self.degradeConsecutive = max(1, degradeConsecutive)
    }

    static let fast = MTRollingDraftPolicy(minSpeechSec: 0.60, intervalSec: 0.55, maxWindowSec: 8.0, maxBackoffIntervalSec: 4.0, degradeThresholdSec: 1.2, degradeConsecutive: 2)
    static let autoregressive = MTRollingDraftPolicy(minSpeechSec: 2.50, intervalSec: 1.60, maxWindowSec: 10.0, maxBackoffIntervalSec: 5.0, degradeThresholdSec: 3.0, degradeConsecutive: 2)

    static func forPack(_ pack: MTAsrPackKind) -> MTRollingDraftPolicy {
        pack.isFastRolling ? .fast : .autoregressive
    }

    /// BEL-562 自适应 2x 墙钟退避：单次草稿解码偏慢时把间隔拉大至 `2 * lastDecodeWallSec`（上限 `maxBackoffIntervalSec`），
    /// 从结构上将草稿重解码 CPU 占空比封顶在 <= 50%。
    func effectiveIntervalSec(lastDecodeWallSec: Double) -> Double {
        let w = max(0.0, lastDecodeWallSec)
        return min(maxBackoffIntervalSec, max(intervalSec, w * 2.0))
    }

    func shouldFire(speechSec: Double,
                    elapsedSinceLastSec: Double,
                    isBusy: Bool,
                    finalPending: Bool,
                    lastDecodeWallSec: Double = 0.0,
                    consecutiveSlowCount: Int = 0) -> Bool {
        guard !isBusy && !finalPending else { return false }
        guard consecutiveSlowCount < degradeConsecutive else { return false }
        guard speechSec >= minSpeechSec else { return false }
        return elapsedSinceLastSec >= effectiveIntervalSec(lastDecodeWallSec: lastDecodeWallSec)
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

        // 剥离滑动窗末尾常见的临时句末标点后再比对前缀，避免 "flight to." 因临时句号锁死半句。
        let hypNorm = Self.stripTrailingSentencePunct(hyp)
        if !lastHyp.isEmpty {
            let lcp = Self.boundarySafeLCP(Self.stripTrailingSentencePunct(lastHyp), hypNorm)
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
        // 空格分词语言（英文/欧语/俄/阿）：按词边界对齐，绝不按字符下标腰斩单词（防止 toparts / terminalmin / Teral 2）。
        if Self.isSpaceDelimitedText(committedPrefix) || Self.isSpaceDelimitedText(hyp) {
            return Self.mergeSpaceDelimited(committed: &committedPrefix, hyp: hyp)
        }
        // CJK / 泰语按字符对齐：保住已锁定前缀，只拼接最新假设超出前缀长度后的尾部。
        if hyp.count <= committedPrefix.count {
            return committedPrefix
        }
        let tailStart = hyp.index(hyp.startIndex, offsetBy: committedPrefix.count)
        let tail = String(hyp[tailStart...])
        return committedPrefix + tail
    }

    private static func stripTrailingSentencePunct(_ s: String) -> String {
        var end = s.endIndex
        while end > s.startIndex {
            let prev = s.index(before: end)
            let ch = s[prev]
            if ch == "." || ch == "。" || ch == "," || ch == "，" || ch == "!" || ch == "！" || ch == "?" || ch == "？" {
                end = prev
            } else {
                break
            }
        }
        return String(s[..<end])
    }

    private static func isSpaceDelimitedText(_ s: String) -> Bool {
        var hasSpace = false
        for ch in s {
            if isNonSpaceScriptChar(ch) { return false }
            if ch == " " { hasSpace = true }
        }
        return hasSpace
    }

    /// 空格分词语言的词级防抖合并：
    /// - 若只是已锁前缀内轻微单字抖动（如 "We can" vs "We cam"，词数相近且首字母一致），保住已锁词前缀并接上词对齐后的完整尾词；
    /// - 若模型推翻重解了已锁尾词（如 "flight to" -> "flight departs"，两词完全不相似），把锁退回到真实公共词前缀并展示完整新句，绝不拼出半词乱码。
    private static func mergeSpaceDelimited(committed: inout String, hyp: String) -> String {
        let cWords = committed.split(whereSeparator: { $0.isWhitespace }).map(String.init)
        let hWords = hyp.split(whereSeparator: { $0.isWhitespace }).map(String.init)
        guard !cWords.isEmpty else { return hyp }
        if hWords.count <= cWords.count {
            return committed.trimmingCharacters(in: .whitespaces)
        }
        var matchCount = 0
        while matchCount < cWords.count && matchCount < hWords.count && cWords[matchCount] == hWords[matchCount] {
            matchCount += 1
        }
        // 检查首个分歧词是轻微单字抖动（长度差 <= 1 且前缀重合 >= 50%）还是模型实质改词
        let minorJitter: Bool = {
            guard matchCount < cWords.count, matchCount < hWords.count else { return false }
            let a = Array(cWords[matchCount].lowercased())
            let b = Array(hWords[matchCount].lowercased())
            guard abs(a.count - b.count) <= 1, min(a.count, b.count) >= 2 else { return false }
            var same = 0
            for i in 0..<min(a.count, b.count) where a[i] == b[i] { same += 1 }
            return same * 2 >= max(a.count, b.count)
        }()
        if minorJitter {
            let prefix = committed.hasSuffix(" ") ? committed : (committed + " ")
            let tail = hWords[cWords.count...].joined(separator: " ")
            return tail.isEmpty ? committed.trimmingCharacters(in: .whitespaces) : (prefix + tail)
        }
        // 实质改词（如 "to" -> "departs"）：回退锁到真实匹配词边界，透出干净完整新假设
        committed = matchCount > 0 ? (cWords[0..<matchCount].joined(separator: " ") + " ") : ""
        return hyp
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

// MARK: - BEL-509：大包离线 ASR 空闲权重自动卸载定时器（压低停译常驻内存）

/// 线程安全的可重置空闲驱逐器：每次识别/就绪调用 `touch()` 续期；
/// 停译超 `timeoutSec`（默认 120s）未再调用时自动执行 `onEvict` 释放大模型会话。
final class MTAsrIdleEvictor {
    private let lock = NSLock()
    private let queue: DispatchQueue
    private let timeoutSec: Double
    private let onEvict: () -> Void
    private var workItem: DispatchWorkItem?
    private var generation: UInt64 = 0

    init(timeoutSec: Double = 120.0,
         queue: DispatchQueue = DispatchQueue.global(qos: .utility),
         onEvict: @escaping () -> Void) {
        self.timeoutSec = max(0.01, timeoutSec)
        self.queue = queue
        self.onEvict = onEvict
    }

    func touch() {
        let delay = timeoutSec
        lock.withLock {
            workItem?.cancel()
            generation &+= 1
            let gen = generation
            let item = DispatchWorkItem { [weak self] in
                guard let self else { return }
                let shouldFire: Bool = self.lock.withLock {
                    guard self.generation == gen else { return false }
                    self.workItem = nil
                    return true
                }
                if shouldFire { self.onEvict() }
            }
            workItem = item
            queue.asyncAfter(deadline: .now() + delay, execute: item)
        }
    }

    func cancel() {
        lock.withLock {
            generation &+= 1
            workItem?.cancel()
            workItem = nil
        }
    }
}

// MARK: - BEL-574：有界贪心复读循环检测与重试恢复（纯 Foundation，零外部依赖）

/// 可复用的自回归解码复读循环检测与有界重试恢复器：
///   - 检测周期 `1...32` 的连续重复块（周期 1 需 ≥6 次、周期 2...8 需 ≥4 次、周期 9...32 需 ≥3 次）；
///   - 返回精确的循环起始前缀下标 `loopStartIndex`（保留首份合法片段）与待禁用的循环起始 token `bannedToken`；
///   - 在有界重试（默认 `maxRetries = 2`）内复用已编码音频特征，按位置累加禁用列表，全部重试仍循环则回退至前缀截断；
///   - 提供脚本感知文本段后置守护 `sanitizeRepeatedText`，对正常自然重复保持 0% 误触发且原样逐字节透传。
enum MTRepetitionLoopGuard {
    static let defaultMaxPeriod: Int = 32
    static let defaultMaxRetries: Int = 2

    struct LoopMatch<Token: Equatable>: Equatable {
        let period: Int
        let repeatCount: Int
        /// 重复块首次出现的下标。
        let firstOccurrenceIndex: Int
        /// 循环重复起始下标（`firstOccurrenceIndex + period`，截断至此保留首份合法片段并在该位禁用 `bannedToken`）。
        let loopStartIndex: Int
        /// 循环块的首个 token，用于重试时在 `loopStartIndex` 处屏蔽。
        let bannedToken: Token
    }

    struct RecoveryResult<Token: Equatable>: Equatable {
        let tokens: [Token]
        let loopDetected: Bool
        let recoveredByRetry: Bool
        let truncatedFallback: Bool
        let retriesUsed: Int
        let firstMatch: LoopMatch<Token>?
    }

    static func minRepeats(forPeriod period: Int) -> Int? {
        if period == 1 { return 6 }
        if (2...8).contains(period) { return 4 }
        if (9...32).contains(period) { return 3 }
        return nil
    }

    /// 在线步进解码尾部检测：仅检查当前序列末尾是否已形成重复周期，单步复杂度 O(maxPeriod)。
    static func detectTrailingLoop<T: Equatable>(
        in tokens: [T],
        maxPeriod: Int = defaultMaxPeriod
    ) -> LoopMatch<T>? {
        let n = tokens.count
        guard n >= 6, maxPeriod >= 1 else { return nil }
        let capP = min(min(maxPeriod, 32), n / 3)
        for p in 1...capP {
            guard let need = minRepeats(forPeriod: p), n >= p * need else { continue }
            let blockStart = n - p
            if tokens[blockStart] != tokens[blockStart - p] { continue }
            var reps = 1
            while blockStart - reps * p >= 0 {
                let prevStart = blockStart - reps * p
                var same = true
                for k in 0..<p {
                    if tokens[prevStart + k] != tokens[blockStart + k] {
                        same = false
                        break
                    }
                }
                if !same { break }
                reps += 1
            }
            if reps >= need {
                let firstIdx = n - reps * p
                let loopStart = firstIdx + p
                return LoopMatch(
                    period: p,
                    repeatCount: reps,
                    firstOccurrenceIndex: firstIdx,
                    loopStartIndex: loopStart,
                    bannedToken: tokens[loopStart]
                )
            }
        }
        return nil
    }

    /// 全序列扫描：按最早起始下标、最小原始周期定位任意连续重复循环（含句尾带标点/EOS 的场景）。
    static func detectLoop<T: Equatable>(
        in tokens: [T],
        maxPeriod: Int = defaultMaxPeriod
    ) -> LoopMatch<T>? {
        let n = tokens.count
        guard n >= 6, maxPeriod >= 1 else { return nil }
        let capP = min(min(maxPeriod, 32), n / 3)
        for i in 0..<n {
            for p in 1...capP {
                guard let need = minRepeats(forPeriod: p), i + p * need <= n else { continue }
                if tokens[i] != tokens[i + p] { continue }
                var reps = 1
                while i + (reps + 1) * p <= n {
                    let base = i + reps * p
                    var same = true
                    for k in 0..<p {
                        if tokens[i + k] != tokens[base + k] {
                            same = false
                            break
                        }
                    }
                    if !same { break }
                    reps += 1
                }
                if reps >= need {
                    let loopStart = i + p
                    return LoopMatch(
                        period: p,
                        repeatCount: reps,
                        firstOccurrenceIndex: i,
                        loopStartIndex: loopStart,
                        bannedToken: tokens[loopStart]
                    )
                }
            }
        }
        return nil
    }

    /// 整句序列解码器的有界重试恢复：只编码一次音频特征并在最多 `maxRetries` 轮重试中复用。
    static func decodeWithBoundedRecovery<Features, Token: Hashable>(
        maxRetries: Int = defaultMaxRetries,
        maxPeriod: Int = defaultMaxPeriod,
        encodeAudio: () -> Features,
        decode: (_ features: Features, _ prefix: [Token], _ bannedAtNext: Set<Token>) -> [Token]
    ) -> RecoveryResult<Token> {
        let features = encodeAudio()
        var current = decode(features, [], [])
        guard var match = detectLoop(in: current, maxPeriod: maxPeriod) else {
            return RecoveryResult(
                tokens: current,
                loopDetected: false,
                recoveredByRetry: false,
                truncatedFallback: false,
                retriesUsed: 0,
                firstMatch: nil
            )
        }
        let firstMatch = match
        let limit = max(0, maxRetries)
        var bannedByIndex: [Int: Set<Token>] = [:]
        var retriesUsed = 0

        for attempt in 1...max(1, limit) {
            if limit == 0 { break }
            retriesUsed = attempt
            bannedByIndex[match.loopStartIndex, default: []].insert(match.bannedToken)
            let prefix = Array(current[0..<match.loopStartIndex])
            let banned = bannedByIndex[match.loopStartIndex] ?? []
            let retried = decode(features, prefix, banned)
            if let nextMatch = detectLoop(in: retried, maxPeriod: maxPeriod) {
                current = retried
                match = nextMatch
            } else {
                return RecoveryResult(
                    tokens: retried,
                    loopDetected: true,
                    recoveredByRetry: true,
                    truncatedFallback: false,
                    retriesUsed: retriesUsed,
                    firstMatch: firstMatch
                )
            }
        }

        // 所有重试均仍复读：回退至无循环前缀截断（持续削减直到保证零残余循环）。
        var truncated = Array(current[0..<match.loopStartIndex])
        while let rem = detectLoop(in: truncated, maxPeriod: maxPeriod) {
            truncated = Array(truncated[0..<rem.loopStartIndex])
        }
        return RecoveryResult(
            tokens: truncated,
            loopDetected: true,
            recoveredByRetry: false,
            truncatedFallback: true,
            retriesUsed: retriesUsed,
            firstMatch: firstMatch
        )
    }

    /// 步进式自回归解码器的有界重试恢复：每步用 `detectTrailingLoop` 及时止损，编码特征仅计算一次并全程复用。
    static func decodeGreedyWithBoundedRecovery<Features, Token: Hashable>(
        maxSteps: Int,
        eosToken: Token,
        maxRetries: Int = defaultMaxRetries,
        maxPeriod: Int = defaultMaxPeriod,
        encodeAudio: () -> Features,
        nextToken: (_ features: Features, _ prefix: [Token], _ banned: Set<Token>) -> Token
    ) -> RecoveryResult<Token> {
        let features = encodeAudio()
        let limit = max(0, maxRetries)
        let stepCap = max(1, maxSteps)
        var bannedByIndex: [Int: Set<Token>] = [:]
        var prefix: [Token] = []
        var firstMatch: LoopMatch<Token>? = nil
        var lastSeq: [Token] = []
        var lastMatch: LoopMatch<Token>? = nil
        var retriesUsed = 0

        for attempt in 0...limit {
            var seq = prefix
            var hitMatch: LoopMatch<Token>? = nil
            while seq.count < stepCap {
                let banned = bannedByIndex[seq.count] ?? []
                let tok = nextToken(features, seq, banned)
                if tok == eosToken { break }
                seq.append(tok)
                if let m = detectTrailingLoop(in: seq, maxPeriod: maxPeriod) {
                    hitMatch = m
                    break
                }
            }
            if hitMatch == nil {
                hitMatch = detectLoop(in: seq, maxPeriod: maxPeriod)
            }
            guard let match = hitMatch else {
                return RecoveryResult(
                    tokens: seq,
                    loopDetected: attempt > 0,
                    recoveredByRetry: attempt > 0,
                    truncatedFallback: false,
                    retriesUsed: retriesUsed,
                    firstMatch: firstMatch
                )
            }
            if firstMatch == nil { firstMatch = match }
            lastSeq = seq
            lastMatch = match
            if attempt < limit {
                retriesUsed = attempt + 1
                bannedByIndex[match.loopStartIndex, default: []].insert(match.bannedToken)
                prefix = Array(seq[0..<match.loopStartIndex])
            }
        }

        var truncated = lastMatch.map { Array(lastSeq[0..<$0.loopStartIndex]) } ?? lastSeq
        while let rem = detectLoop(in: truncated, maxPeriod: maxPeriod) {
            truncated = Array(truncated[0..<rem.loopStartIndex])
        }
        return RecoveryResult(
            tokens: truncated,
            loopDetected: true,
            recoveredByRetry: false,
            truncatedFallback: true,
            retriesUsed: retriesUsed,
            firstMatch: firstMatch
        )
    }

    private struct TextUnit {
        let norm: String
        let end: String.Index
    }

    private static func isNonSpaceScriptScalar(_ v: UInt32) -> Bool {
        return (0x4E00...0x9FFF).contains(v)
            || (0x3400...0x4DBF).contains(v)
            || (0x3040...0x30FF).contains(v)
            || (0x0E00...0x0E7F).contains(v)
            || (0xF900...0xFAFF).contains(v)
    }

    private static func tokenizeTextUnits(_ text: String) -> [TextUnit] {
        var units: [TextUnit] = []
        var idx = text.startIndex
        let end = text.endIndex
        while idx < end {
            let ch = text[idx]
            let nextIdx = text.index(after: idx)
            guard let firstScalar = ch.unicodeScalars.first else {
                idx = nextIdx
                continue
            }
            if isNonSpaceScriptScalar(firstScalar.value) {
                units.append(TextUnit(norm: String(ch), end: nextIdx))
                idx = nextIdx
                continue
            }
            if ch.isLetter || ch.isNumber {
                var cur = nextIdx
                while cur < end {
                    let c2 = text[cur]
                    if let s2 = c2.unicodeScalars.first, isNonSpaceScriptScalar(s2.value) {
                        break
                    }
                    if c2.isLetter || c2.isNumber {
                        cur = text.index(after: cur)
                    } else if (c2 == "'" || c2 == "’" || c2 == "-"),
                              case let after = text.index(after: cur),
                              after < end,
                              (text[after].isLetter || text[after].isNumber) {
                        cur = after
                    } else {
                        break
                    }
                }
                let word = String(text[idx..<cur]).precomposedStringWithCanonicalMapping.lowercased()
                units.append(TextUnit(norm: word, end: cur))
                idx = cur
                continue
            }
            idx = nextIdx
        }
        return units
    }

    /// 文本段级后置复读守护：用于外部 C++ 解码器（如 SherpaOnnx Whisper / Qwen3-ASR）产出文本后的确定性截断止损。
    /// 正常无复读（含自然口语重复）时零改写原样返回。
    static func sanitizeRepeatedText(
        _ text: String,
        lang: String = "",
        maxPeriod: Int = defaultMaxPeriod
    ) -> (text: String, truncated: Bool, match: LoopMatch<String>?) {
        _ = lang
        guard !text.isEmpty else { return (text, false, nil) }
        let units = tokenizeTextUnits(text)
        guard units.count >= 6 else { return (text, false, nil) }
        let norms = units.map { $0.norm }
        guard let match = detectLoop(in: norms, maxPeriod: maxPeriod) else {
            return (text, false, nil)
        }
        guard match.loopStartIndex > 0, match.loopStartIndex <= units.count else {
            return (text, false, nil)
        }
        var cutEnd = units[match.loopStartIndex - 1].end
        if cutEnd < text.endIndex {
            let nextChar = text[cutEnd]
            if nextChar == "." || nextChar == "!" || nextChar == "?"
                || nextChar == "。" || nextChar == "！" || nextChar == "？" {
                cutEnd = text.index(after: cutEnd)
            }
        }
        let cleaned = String(text[..<cutEnd]).trimmingCharacters(in: .whitespacesAndNewlines)
        return (cleaned, true, match)
    }
}
