// app/native/pokka-tts.swift — BEL-505 Phase 2 纯 Rust 流式多语端侧 TTS 后端（domain-design §2.4 规则 17）
//
// 架构不变量（domain-design §2.4 规则 17，2026-12-23 已评审通过 · 用户批准）：
//   1. 纯 Rust CPU + Apple Accelerate AMX（PokkaCore.xcframework，零 Metal GPU / 零着色器编译 / 零 iOS 锁屏 15s GPU 强杀）。
//   2. 仅使用无 Mimi 编码器的 pokka-mini-web（137 MiB / 11 核语）及可选 desktop_pro pokka-q8（480 MiB / 粤语），
//      绝不暴露任意参考音频声音克隆接口，仅允许经许可审计的内置音色预设。
//   3. 泰语（th）硬禁止走 Pokka，继续由 7.50 MiB Apache-2.0 MakHam Paradee（ort-tts.swift）独享。
//   4. 离线前端预归一化（MTPokkaTextNormalizer）：PokkaCore 1.0.5（NORMALIZER_VERSION = "5.0.2"）已接管
//      en/fr/es/pt/de 难句 TN；Swift 层严守 it/ru（含前置格）/ar 数字与 zh（10⁻¹² / Basel III / React 19）
//      及 en/yue 罗马数字增量，严禁双重展开，并保持中英混排整句直喂不变量（严禁按脚本边界短切分）；
//      同时对无句末标点输入自动补齐句号（Layer 1），并对孤立短词流式输出启用 220 ms 话后静音截断守卫
//      （MTPokkaShortWordSilenceGuard，Layer 2，BEL-538），彻底消除孤立词 EOS 漏检幻觉续说。
//   5. 许可红线（MTPokkaLicenseGuard）：永久拒绝 CC BY-SA 4.0 可选词典包（stress-ru/stress-uk/wikipron-*/xlit-*）；
//      日语 G2P 仅按需检查 8.1 MB BSD-3 ja.ucd 词典。
//   6. 单多语 TTS 驻留互斥（SYS-4）+ 120s 空闲驱逐（复用 MTAsrIdleEvictor）+ iOS 内存告警驱逐 +
//      malloc_zone_pressure_relief 显式页释放。
//
// 同 ort-tts.swift：由 scripts/sync-app-assets.js 贴入 ViewController.swift（紧邻 speech-bridge 之前）。
// 零用户文案纪律：不输出任何面向用户的自然语言，所有失败回落给 MTDeviceSpeech 协议码。

import Foundation
import Darwin.malloc
#if os(iOS)
import UIKit
#endif
#if canImport(PokkaCore) && arch(arm64)
import PokkaCore
#endif

// MARK: - 1. 许可红线守卫（硬禁 CC BY-SA 4.0 可选词典包）

enum MTPokkaLicenseGuard {
    static let forbiddenPackPrefixes: [String] = [
        "stress-ru",
        "stress-uk",
        "wikipron-",
        "xlit-",
    ]

    static let allowedOptionalDictPacks: Set<String> = [
        "ja.ucd",
        "en-us.ucd",
        "en-gb.ucd",
        "kokoro-en-us.ucd",
        "kokoro-en-gb.ucd",
    ]

    /// 校验词典/前端包文件名是否合法：任何命中 CC BY-SA 4.0 黑名单前缀的一律硬拒绝。
    static func isPermissivePackAllowed(_ filename: String) -> Bool {
        let lower = URL(fileURLWithPath: filename).lastPathComponent.lowercased()
        guard !lower.isEmpty else { return false }
        for bad in forbiddenPackPrefixes {
            if lower.hasPrefix(bad) { return false }
        }
        return true
    }
}

// MARK: - 2. 零依赖离线多语前端预归一化 & 混排整句防线（规则 17(c)/(d)）

enum MTPokkaTextNormalizer {
    private static let superscriptMap: [Character: String] = [
        "⁰": "0", "¹": "1", "²": "2", "³": "3", "⁴": "4",
        "⁵": "5", "⁶": "6", "⁷": "7", "⁸": "8", "⁹": "9",
        "⁻": "-", "⁺": "+",
    ]

    private static let zhDigits = ["零", "一", "二", "三", "四", "五", "六", "七", "八", "九"]

    static func intToZh(_ n: Int) -> String {
        if n < 0 { return "负" + intToZh(-n) }
        if n < 10 { return zhDigits[n] }
        if n < 20 { return "十" + (n % 10 == 0 ? "" : zhDigits[n % 10]) }
        if n < 100 {
            let t = n / 10, u = n % 10
            return zhDigits[t] + "十" + (u == 0 ? "" : zhDigits[u])
        }
        return String(n).compactMap { $0.wholeNumberValue.map { zhDigits[$0] } }.joined()
    }

    static func intToEn(_ n: Int) -> String {
        if n < 0 { return "minus " + intToEn(-n) }
        let ones = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine",
                    "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen",
                    "seventeen", "eighteen", "nineteen"]
        let tens = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"]
        if n < 20 { return ones[n] }
        if n < 100 {
            let t = n / 10, u = n % 10
            return u == 0 ? tens[t] : "\(tens[t]) \(ones[u])"
        }
        if n < 1000 {
            let h = n / 100, r = n % 100
            return r == 0 ? "\(ones[h]) hundred" : "\(ones[h]) hundred \(intToEn(r))"
        }
        return String(n)
    }

    /// 展开 Unicode 上标（如 `10⁻¹²` → 中文 `十的负十二次方` / 英文 `ten to the minus twelve`）。
    static func expandSuperscripts(_ text: String, lang: String) -> String {
        var out = ""
        let chars = Array(text)
        var i = 0
        while i < chars.count {
            // 匹配 `<base><superscript+>`（例如 `10⁻¹²`）
            if chars[i].isNumber {
                var j = i
                var baseStr = ""
                while j < chars.count && chars[j].isNumber {
                    baseStr.append(chars[j])
                    j += 1
                }
                var k = j
                var expStr = ""
                while k < chars.count, let mapped = superscriptMap[chars[k]] {
                    expStr += mapped
                    k += 1
                }
                if !expStr.isEmpty, let baseVal = Int(baseStr), let expVal = Int(expStr) {
                    if lang == "zh" || lang == "yue" {
                        out += "\(intToZh(baseVal))的\(intToZh(expVal))次方"
                    } else {
                        let expSpoken = expVal < 0 ? "minus \(intToEn(-expVal))" : intToEn(expVal)
                        out += "\(intToEn(baseVal)) to the \(expSpoken)"
                    }
                    i = k
                    continue
                }
            }
            out.append(chars[i])
            i += 1
        }
        return out
    }

    /// 展开常见专名/术语后的罗马数字（如 `Basel III` → `Basel three`，盲听 P08 实抓修复；绝不误改孤立代词 `I`）。
    static func expandRomanNumerals(_ text: String) -> String {
        let pattern = "\\b(Basel|Phase|Stage|Tier|Wave|Part|Chapter|Version|Type|Level|Grade|Class|World War|Act|Section|Article|Volume|Book|Episode|Model|Mark|Series|Henry|Louis|Charles|Edward|George|Elizabeth|Pope|John Paul|Super Bowl)\\s+(II|III|IV|VI|VII|VIII|IX|XI|XII|V|X)\\b"
        guard let re = try? NSRegularExpression(pattern: pattern, options: []) else { return text }
        let romanMap: [String: String] = [
            "II": "two", "III": "three", "IV": "four", "V": "five",
            "VI": "six", "VII": "seven", "VIII": "eight", "IX": "nine",
            "X": "ten", "XI": "eleven", "XII": "twelve",
        ]
        let ns = text as NSString
        let matches = re.matches(in: text, range: NSRange(location: 0, length: ns.length))
        if matches.isEmpty { return text }
        var result = text
        for m in matches.reversed() {
            let prefix = ns.substring(with: m.range(at: 1))
            let roman = ns.substring(with: m.range(at: 2))
            if let word = romanMap[roman], let range = Range(m.range, in: result) {
                result.replaceSubrange(range, with: "\(prefix) \(word)")
            }
        }
        return result
    }

    // MARK: - 意大利语数字展开（补齐 normalizer.rs 透传）

    static func intToIt(_ n: Int) -> String {
        if n < 0 { return "meno " + intToIt(-n) }
        let units = ["zero", "uno", "due", "tre", "quattro", "cinque", "sei", "sette", "otto", "nove",
                     "dieci", "undici", "dodici", "tredici", "quattordici", "quindici", "sedici",
                     "diciassette", "diciotto", "diciannove"]
        let tens = ["", "", "venti", "trenta", "quaranta", "cinquanta", "sessanta", "settanta", "ottanta", "novanta"]
        if n < 20 { return units[n] }
        if n < 100 {
            let t = n / 10, u = n % 10
            if u == 0 { return tens[t] }
            let tStr = (u == 1 || u == 8) ? String(tens[t].dropLast()) : tens[t]
            return tStr + (u == 3 ? "tré" : units[u])
        }
        if n < 1000 {
            let h = n / 100, r = n % 100
            let hStr = (h == 1) ? "cento" : units[h] + "cento"
            return r == 0 ? hStr : hStr + intToIt(r)
        }
        if n < 1_000_000 {
            let th = n / 1000, r = n % 1000
            let thStr = (th == 1) ? "mille" : intToIt(th) + "mila"
            return r == 0 ? thStr : thStr + intToIt(r)
        }
        return String(n)
    }

    // MARK: - 俄语数字展开（含前置格年份 `в 2026 году` → `в две тысячи двадцать шестом году`）

    static func intToRu(_ n: Int, feminine: Bool = false) -> String {
        if n < 0 { return "минус " + intToRu(-n, feminine: feminine) }
        let units = ["ноль", feminine ? "одна" : "один", feminine ? "две" : "два", "три", "четыре",
                     "пять", "шесть", "семь", "восемь", "девять", "десять", "одиннадцать",
                     "двенадцать", "тринадцать", "четырнадцать", "пятнадцать", "шестнадцать",
                     "семнадцать", "восемнадцать", "девятнадцать"]
        let tens = ["", "", "двадцать", "тридцать", "сорок", "пятьдесят", "шестьдесят", "семьдесят", "восемьдесят", "девяносто"]
        let hundreds = ["", "сто", "двести", "триста", "четыреста", "пятьсот", "шестьсот", "семьсот", "восемьсот", "девятьсот"]
        if n < 20 { return units[n] }
        if n < 100 {
            let t = n / 10, u = n % 10
            return u == 0 ? tens[t] : "\(tens[t]) \(units[u])"
        }
        if n < 1000 {
            let h = n / 100, r = n % 100
            return r == 0 ? hundreds[h] : "\(hundreds[h]) \(intToRu(r, feminine: feminine))"
        }
        if n < 1_000_000 {
            let th = n / 1000, r = n % 1000
            let mod100 = th % 100, mod10 = th % 10
            let thWord: String
            if mod100 >= 11 && mod100 <= 19 { thWord = "тысяч" }
            else if mod10 == 1 { thWord = "тысяча" }
            else if mod10 >= 2 && mod10 <= 4 { thWord = "тысячи" }
            else { thWord = "тысяч" }
            let thStr = (th == 1) ? "тысяча" : "\(intToRu(th, feminine: true)) \(thWord)"
            return r == 0 ? thStr : "\(thStr) \(intToRu(r, feminine: feminine))"
        }
        return String(n)
    }

    private static func yearToRuPrepositional(_ y: Int) -> String {
        guard y >= 1900 && y <= 2099 else { return intToRu(y) }
        let ordPrep1_19 = [
            "", "первом", "втором", "третьем", "четвёртом", "пятом", "шестом", "седьмом",
            "восьмом", "девятом", "десятом", "одиннадцатом", "двенадцатом", "тринадцатом",
            "четырнадцатом", "пятнадцатом", "шестнадцатом", "семнадцатом", "восемнадцатом", "девятнадцатом",
        ]
        let ordPrepTens = ["", "", "двадцатом", "тридцатом", "сороковом", "пятидесятом",
                           "шестидесятом", "семидесятом", "восьмидесятом", "девяностом"]
        let tensCard = ["", "", "двадцать", "тридцать", "сорок", "пятьдесят",
                        "шестьдесят", "семьдесят", "восемьдесят", "девяносто"]
        let prefix = (y >= 2000) ? "две тысячи" : "тысяча девятьсот"
        let r = y % 100
        if r == 0 { return y == 2000 ? "двухтысячном" : "тысяча девятисотом" }
        if r < 20 { return "\(prefix) \(ordPrep1_19[r])" }
        let t = r / 10, u = r % 10
        if u == 0 { return "\(prefix) \(ordPrepTens[t])" }
        return "\(prefix) \(tensCard[t]) \(ordPrep1_19[u])"
    }

    // MARK: - 阿拉伯语数字展开（现代标准阿拉伯语 MSA，补齐 normalizer.rs 透传）

    static func intToAr(_ n: Int) -> String {
        if n < 0 { return "ناقص " + intToAr(-n) }
        let ones = ["صفر", "واحد", "اثنان", "ثلاثة", "أربعة", "خمسة", "ستة", "سبعة", "ثمانية", "تسعة",
                    "عشرة", "أحد عشر", "اثنا عشر", "ثلاثة عشر", "أربعة عشر", "خمسة عشر",
                    "ستة عشر", "سبعة عشر", "ثمانية عشر", "تسعة عشر"]
        let tens = ["", "", "عشرون", "ثلاثون", "أربعون", "خمسون", "ستون", "سبعون", "ثمانون", "تسعون"]
        let hundreds = ["", "مئة", "مئتان", "ثلاثمئة", "أربعمئة", "خمسمئة", "ستمئة", "سبعمئة", "ثمانمئة", "تسعمئة"]
        if n < 20 { return ones[n] }
        if n < 100 {
            let t = n / 10, u = n % 10
            return u == 0 ? tens[t] : "\(ones[u]) و\(tens[t])"
        }
        if n < 1000 {
            let h = n / 100, r = n % 100
            return r == 0 ? hundreds[h] : "\(hundreds[h]) و\(intToAr(r))"
        }
        if n < 10000 {
            let th = n / 1000, r = n % 1000
            let thStr: String
            if th == 1 { thStr = "ألف" }
            else if th == 2 { thStr = "ألفان" }
            else { thStr = "\(ones[th]) آلاف" }
            return r == 0 ? thStr : "\(thStr) و\(intToAr(r))"
        }
        return String(n)
    }

    private static func replaceRegex(_ text: String, pattern: String, options: NSRegularExpression.Options = [], transform: (NSTextCheckingResult, NSString) -> String?) -> String {
        guard let re = try? NSRegularExpression(pattern: pattern, options: options) else { return text }
        let ns = text as NSString
        let matches = re.matches(in: text, range: NSRange(location: 0, length: ns.length))
        if matches.isEmpty { return text }
        var out = text
        for m in matches.reversed() {
            if let repl = transform(m, ns), let r = Range(m.range, in: out) {
                out.replaceSubrange(r, with: repl)
            }
        }
        return out
    }

    /// 针对不同语种执行离线预归一化（职责边界：en/fr/es/pt/de 难句由 pokka-core 1.0.5 模块化 TN 处理；
    /// Swift 仅保留上游未覆全的 it/ru/ar 数字、zh 科学上标/罗马数字/混排拉丁尾随整数及 en/yue 罗马数字）。
    static func normalize(_ raw: String, lang: String) -> String {
        let l = lang.lowercased()
        var s = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        if s.isEmpty { return "" }

        // 1. Unicode 上标（10⁻¹² 等；不触碰 m²/m³/s² 等字母底数单位，留给 pokka-core 1.0.5）
        s = expandSuperscripts(s, lang: l)

        // 2. 常见专名罗马数字（Basel III 等，盲听 P08 实抓；pokka-core 1.0.5 亦未展开）
        if l == "zh" || l == "en" || l == "yue" {
            s = expandRomanNumerals(s)
        }

        // 3. 仅保留 pokka-core 1.0.5 未覆盖的语种增量（it/ru/ar + zh 混排尾随整数）；
        //    en/fr/es/pt/de 交由 Rust 1.0.5 normalizer，防止破坏千分位/日期/货币/版本号。
        switch l {
        case "it":
            s = replaceRegex(s, pattern: "(\\d+),(\\d+)%") { m, ns in
                guard let a = Int(ns.substring(with: m.range(at: 1))),
                      let b = Int(ns.substring(with: m.range(at: 2))) else { return nil }
                return "\(intToIt(a)) virgola \(intToIt(b)) per cento"
            }
            s = replaceRegex(s, pattern: "(\\d+)%") { m, ns in
                guard let a = Int(ns.substring(with: m.range(at: 1))) else { return nil }
                return "\(intToIt(a)) per cento"
            }
            s = replaceRegex(s, pattern: "(\\d+),(\\d+)") { m, ns in
                guard let a = Int(ns.substring(with: m.range(at: 1))),
                      let b = Int(ns.substring(with: m.range(at: 2))) else { return nil }
                return "\(intToIt(a)) virgola \(intToIt(b))"
            }
            s = replaceRegex(s, pattern: "\\b(\\d{1,6})\\b") { m, ns in
                guard let a = Int(ns.substring(with: m.range(at: 1))) else { return nil }
                return intToIt(a)
            }

        case "ru":
            // 优先匹配前置格年份 `в 2026 году`
            s = replaceRegex(s, pattern: "(?i)\\b(в)\\s+(\\d{4})\\s+(году)\\b") { m, ns in
                guard let y = Int(ns.substring(with: m.range(at: 2))) else { return nil }
                let prep = ns.substring(with: m.range(at: 1))
                let word = ns.substring(with: m.range(at: 3))
                return "\(prep) \(yearToRuPrepositional(y)) \(word)"
            }
            s = replaceRegex(s, pattern: "(\\d+)%") { m, ns in
                guard let a = Int(ns.substring(with: m.range(at: 1))) else { return nil }
                let mod100 = a % 100, mod10 = a % 10
                let pWord = (mod100 >= 11 && mod100 <= 19) ? "процентов" : (mod10 == 1 ? "процент" : (mod10 >= 2 && mod10 <= 4 ? "процента" : "процентов"))
                return "\(intToRu(a)) \(pWord)"
            }
            s = replaceRegex(s, pattern: "\\b(\\d{1,6})\\b") { m, ns in
                guard let a = Int(ns.substring(with: m.range(at: 1))) else { return nil }
                return intToRu(a)
            }

        case "ar":
            s = replaceRegex(s, pattern: "(\\d+)%") { m, ns in
                guard let a = Int(ns.substring(with: m.range(at: 1))) else { return nil }
                return "\(intToAr(a)) بالمئة"
            }
            s = replaceRegex(s, pattern: "\\b(\\d{1,4})\\b") { m, ns in
                guard let a = Int(ns.substring(with: m.range(at: 1))) else { return nil }
                return intToAr(a)
            }

        case "zh":
            // Stage-B 音画实录实抓（BEL-505）：中英混排紧跟拉丁词后的 ASCII 整数（如 React 19 / iOS 18）
            // 经 pokka-core zh normalizer 会含混读歪；展开为中文基数（React 十九）消除混排数字乱读。
            s = replaceRegex(s, pattern: "([A-Za-z][A-Za-z0-9._+-]*)\\s+(\\d{1,3})(?![.\\d%])") { m, ns in
                let word = ns.substring(with: m.range(at: 1))
                guard let num = Int(ns.substring(with: m.range(at: 2))) else { return nil }
                return "\(word) \(intToZh(num))"
            }

        default:
            break
        }

        // 4. Layer 1（BEL-538）：为缺少句末标点的输入幂等补齐句末标点（CJK 用 "。"，其余用 "."），
        //    消除 Pokka 自回归解码器在孤立英文短词（hi / east / Pooh / Henny 等）上的 EOS 漏检胡言乱语。
        s = ensureTerminalPunctuation(s, lang: l)

        return s
    }

    private static let terminalPunctuation: Set<Character> = [".", "!", "?", "。", "！", "？", "…", "؟", "۔"]
    private static let closingDelimiters: Set<Character> = ["\"", "'", "”", "’", "」", "』", "》", "）", "】", ")", "]", "}"]
    private static let clausePausePunctuation: Set<Character> = [",", "，", "、", ";", "；", ":", "：", "\n"]

    /// Layer 1（BEL-538）：幂等补齐句末终止标点（跳过尾部右引号/右括号判断是否已有终结标点）。
    /// 注意：日语（ja）走 `pokka_synth_stream_ja`（`encode_japanese` + `<ja:/>` 韵律边界），
    /// 实测人工追加 `"。"` 会破坏短词首音节声学条件（如「こんにちは」→ 乱读），故 ja 不追加人工句号、由 Layer 2 守卫兜底。
    static func ensureTerminalPunctuation(_ raw: String, lang: String) -> String {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return "" }
        let l = lang.lowercased()
        if l == "ja" { return trimmed }
        let chars = Array(trimmed)
        var idx = chars.count - 1
        while idx >= 0 && closingDelimiters.contains(chars[idx]) {
            idx -= 1
        }
        guard idx >= 0 else { return trimmed }
        if terminalPunctuation.contains(chars[idx]) {
            return trimmed
        }
        let isCjk = (l == "zh" || l == "yue")
        return trimmed + (isCjk ? "。" : ".")
    }

    /// Layer 2 激活判据（BEL-538）：仅对孤立短词/极短词组开启话后静音截断；
    /// 任何含句中停顿标点（逗号/顿号/分号/冒号/换行）、多句文本或正常句子一律返回 false，永不误切自然停顿。
    static func isShortIsolatedUtterance(_ raw: String, lang: String) -> Bool {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return false }
        if trimmed.contains(where: { clausePausePunctuation.contains($0) }) { return false }

        let stripSet = terminalPunctuation.union(closingDelimiters).union(
            Set<Character>(["(", "[", "{", "（", "【", "「", "『", "《", "“", "‘", "¡", "¿"])
        )
        var chars = Array(trimmed)
        while let first = chars.first, stripSet.contains(first) || first.isWhitespace {
            chars.removeFirst()
        }
        while let last = chars.last, stripSet.contains(last) || last.isWhitespace {
            chars.removeLast()
        }
        guard !chars.isEmpty else { return false }
        let core = String(chars)

        for i in 0..<chars.count {
            if terminalPunctuation.contains(chars[i]) {
                let hasTrailingSpace = (i + 1 < chars.count) && chars[i + 1].isWhitespace
                let isCjkTerm = (chars[i] == "。" || chars[i] == "！" || chars[i] == "？")
                if hasTrailingSpace || isCjkTerm { return false }
            }
        }

        let l = lang.lowercased()
        let hasCjkOrKanaOrHangul = core.unicodeScalars.contains { scalar in
            let v = scalar.value
            return (0x4E00...0x9FFF).contains(v) || (0x3400...0x4DBF).contains(v)
                || (0x3040...0x30FF).contains(v) || (0xAC00...0xD7AF).contains(v)
        }
        if hasCjkOrKanaOrHangul {
            let nonSpaceCount = core.filter { !$0.isWhitespace }.count
            let limit = (l == "ja" || l == "ko") ? 6 : 4
            return nonSpaceCount <= limit
        }

        let words = core.split { $0.isWhitespace }
        return words.count >= 1 && words.count <= 2 && core.count <= 18
    }

    /// 规则 17(d) 中英混排整句直喂不变量：
    /// 绝不按中英脚本边界短切分（防 19–58s EOS 复读跑飞）；仅当段落超长（> maxChars）时在句末标点切分，
    /// 且强制最小块下限（minChunkChars），确保短词如 `"PR"` / `"v3"` 永不单独送入 Pokka。
    static func splitSafeParagraphs(_ text: String, maxChars: Int = 220, minChunkChars: Int = 18) -> [String] {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return [] }
        if trimmed.count <= maxChars { return [trimmed] }

        let terminals: Set<Character> = ["。", "！", "？", ".", "!", "?", "\n", "；", ";"]
        var chunks: [String] = []
        var cur = ""
        for ch in trimmed {
            cur.append(ch)
            if terminals.contains(ch) && cur.trimmingCharacters(in: .whitespacesAndNewlines).count >= minChunkChars {
                if cur.count >= maxChars / 2 {
                    chunks.append(cur.trimmingCharacters(in: .whitespacesAndNewlines))
                    cur = ""
                }
            }
        }
        let tail = cur.trimmingCharacters(in: .whitespacesAndNewlines)
        if !tail.isEmpty {
            if let last = chunks.last, tail.count < minChunkChars {
                chunks[chunks.count - 1] = last + " " + tail
            } else {
                chunks.append(tail)
            }
        }
        return chunks.isEmpty ? [trimmed] : chunks
    }

    /// 日语上下文读音转 `<ja:...>` 假名音素序列（供 `pokka_synth_stream_ja` / `encode_japanese` 使用）。
    /// 利用 Apple 原生 `CFStringTokenizer`（零额外体积）完成汉字分词与假名转写，
    /// 修正高频助词/问候语读音（こんにちは→コンニチワ、こんばんは→コンバンワ、独立助词 は→ワ / へ→エ），
    /// 并按词界插入 `<ja:/>` 韵律短语边界，防止 raw UTF-8 汉字直喂触发 10s+ 乱读。
    static func japaneseReadingTokens(_ span: String) -> [String] {
        guard !span.isEmpty else { return [] }
        let cfStr = span as CFString
        let range = CFRange(location: 0, length: CFStringGetLength(cfStr))
        let locale = Locale(identifier: "ja_JP") as CFLocale
        let tokenizer = CFStringTokenizerCreate(nil, cfStr, range, kCFStringTokenizerUnitWord, locale)
        var tokens: [String] = []
        var wordCount = 0
        while CFStringTokenizerAdvanceToNextToken(tokenizer) != [] {
            let r = CFStringTokenizerGetCurrentTokenRange(tokenizer)
            let rawWord = (CFStringCreateWithSubstring(nil, cfStr, r) as String?) ?? ""
            var kana: String
            if rawWord == "こんにちは" {
                kana = "コンニチワ"
            } else if rawWord == "こんばんは" {
                kana = "コンバンワ"
            } else if rawWord == "は" {
                kana = "ワ"
            } else if rawWord == "へ" {
                kana = "エ"
            } else if let latin = CFStringTokenizerCopyCurrentTokenAttribute(
                tokenizer, kCFStringTokenizerAttributeLatinTranscription
            ) as? String {
                let mutable = NSMutableString(string: latin)
                CFStringTransform(mutable, nil, kCFStringTransformLatinKatakana, false)
                kana = mutable as String
            } else {
                let mutable = NSMutableString(string: rawWord)
                CFStringTransform(mutable, nil, kCFStringTransformHiraganaKatakana, false)
                kana = mutable as String
            }
            var emitted = 0
            for scalar in kana.unicodeScalars {
                let v = scalar.value
                let isPokkaJaKana = (0x30A1...0x30FA).contains(v) || v == 0x30FC || v == 0x30FD || v == 0x30FE
                if isPokkaJaKana {
                    tokens.append("<ja:\(Character(scalar))>")
                    emitted += 1
                }
            }
            if emitted > 0 {
                wordCount += 1
                if wordCount > 0 {
                    tokens.append("<ja:/>")
                }
            }
        }
        return tokens
    }
}

// MARK: - 2.5 孤立短词话后静音截断守卫（BEL-538 Layer 2 · 纯 Swift 零权重）

/// 针对多语孤立短词（如 zh `"走"` / `"你好"`、fr `"oui"` / `"eau"`、de `"ja"` / `"gut"`、ko `"네"`）
/// 在补齐句号后仍可能出现「主词清晰读完 → 停顿 0.5–1.0s → 幻觉续说」的问题，按 20 ms（480 样本 @ 24 kHz）
/// 子帧实时监测能量：在累计检出 ≥ 100 ms 有声能量（RMS ≥ 0.015）后，若连续出现 ≥ 220 ms 低能量静音
/// （RMS < 0.008），立即于子帧边界平滑半余弦淡出（5 ms）并截断后续全部 PCM 块，绝不向播放器送出幻觉续说。
final class MTPokkaShortWordSilenceGuard {
    enum CutReason: Equatable {
        case none
        case postSpeechSilence
        case hardCap
    }

    static let sampleRate: Int = 24_000
    static let defaultFrameSamples: Int = 480        // 20 ms @ 24 kHz
    static let defaultMinVoicedSamples: Int = 2_400  // 100 ms
    static let defaultQuietCutoffSamples: Int = 5_280 // 220 ms
    static let defaultSingleWordCapSamples: Int = 43_200 // 1.8 s 安全上限
    static let defaultTwoWordCapSamples: Int = 52_800    // 2.2 s 双词/假名安全上限
    static let defaultSpeechRmsThreshold: Float = 0.015
    static let defaultSilenceRmsThreshold: Float = 0.008
    static let defaultSilenceFadeSamples: Int = 120  // 5 ms
    static let defaultHardCapFadeSamples: Int = 240  // 10 ms

    let frameSamples: Int
    let minVoicedSamples: Int
    let quietCutoffSamples: Int
    let hardCapSamples: Int
    let speechRmsThreshold: Float
    let silenceRmsThreshold: Float
    let silenceFadeSamples: Int
    let hardCapFadeSamples: Int

    private(set) var isCut: Bool = false
    private(set) var cutReason: CutReason = .none
    private(set) var emittedSamples: Int = 0
    private var voicedSamples: Int = 0
    private var consecutiveQuietSamples: Int = 0

    init(
        frameSamples: Int = MTPokkaShortWordSilenceGuard.defaultFrameSamples,
        minVoicedSamples: Int = MTPokkaShortWordSilenceGuard.defaultMinVoicedSamples,
        quietCutoffSamples: Int = MTPokkaShortWordSilenceGuard.defaultQuietCutoffSamples,
        hardCapSamples: Int = MTPokkaShortWordSilenceGuard.defaultSingleWordCapSamples,
        speechRmsThreshold: Float = MTPokkaShortWordSilenceGuard.defaultSpeechRmsThreshold,
        silenceRmsThreshold: Float = MTPokkaShortWordSilenceGuard.defaultSilenceRmsThreshold,
        silenceFadeSamples: Int = MTPokkaShortWordSilenceGuard.defaultSilenceFadeSamples,
        hardCapFadeSamples: Int = MTPokkaShortWordSilenceGuard.defaultHardCapFadeSamples
    ) {
        self.frameSamples = max(1, frameSamples)
        self.minVoicedSamples = max(0, minVoicedSamples)
        self.quietCutoffSamples = max(1, quietCutoffSamples)
        self.hardCapSamples = max(1, hardCapSamples)
        self.speechRmsThreshold = speechRmsThreshold
        self.silenceRmsThreshold = silenceRmsThreshold
        self.silenceFadeSamples = max(0, silenceFadeSamples)
        self.hardCapFadeSamples = max(0, hardCapFadeSamples)
    }

    static func recommendedHardCapSamples(for text: String, lang: String) -> Int {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        let l = lang.lowercased()
        if l == "ja" || l == "ko" {
            return trimmed.count > 4 ? defaultTwoWordCapSamples : defaultSingleWordCapSamples
        }
        let words = trimmed.split { $0.isWhitespace }
        return words.count >= 2 ? defaultTwoWordCapSamples : defaultSingleWordCapSamples
    }

    /// 过滤一个流式 PCM 块并转发给播放器，返回本次实际发出的样本数。
    /// 未触发截断时零拷贝直推原始指针；触发截断时仅拷贝截断前有效样本并施加半余弦淡出。
    @discardableResult
    func filterChunk(
        _ ptr: UnsafePointer<Float>,
        count: Int,
        emit: (UnsafePointer<Float>, Int) -> Void
    ) -> Int {
        guard !isCut, count > 0 else { return 0 }

        var offset = 0
        while offset < count {
            let remainingCap = hardCapSamples - (emittedSamples + offset)
            if remainingCap <= 0 {
                return finishWithFade(ptr, keepCount: offset, fadeLen: hardCapFadeSamples, reason: .hardCap, emit: emit)
            }
            let subLen = min(frameSamples, min(count - offset, remainingCap))
            let rms = Self.computeRms(ptr.advanced(by: offset), count: subLen)

            if voicedSamples < minVoicedSamples {
                if rms >= speechRmsThreshold {
                    voicedSamples += subLen
                }
            } else {
                if rms < silenceRmsThreshold {
                    consecutiveQuietSamples += subLen
                    if consecutiveQuietSamples >= quietCutoffSamples {
                        let keepCount = offset + subLen
                        return finishWithFade(ptr, keepCount: keepCount, fadeLen: silenceFadeSamples, reason: .postSpeechSilence, emit: emit)
                    }
                } else {
                    consecutiveQuietSamples = 0
                }
            }

            offset += subLen
            if emittedSamples + offset >= hardCapSamples {
                return finishWithFade(ptr, keepCount: offset, fadeLen: hardCapFadeSamples, reason: .hardCap, emit: emit)
            }
        }

        emittedSamples += count
        emit(ptr, count)
        return count
    }

    private func finishWithFade(
        _ ptr: UnsafePointer<Float>,
        keepCount: Int,
        fadeLen: Int,
        reason: CutReason,
        emit: (UnsafePointer<Float>, Int) -> Void
    ) -> Int {
        isCut = true
        cutReason = reason
        guard keepCount > 0 else { return 0 }
        var buf = Array(UnsafeBufferPointer(start: ptr, count: keepCount))
        let n = min(fadeLen, keepCount)
        if n > 0 {
            let start = keepCount - n
            for i in 0..<n {
                let t = Float(i + 1) / Float(n)
                let gain = 0.5 * (1.0 + cosf(Float.pi * t))
                buf[start + i] *= gain
            }
        }
        emittedSamples += keepCount
        buf.withUnsafeBufferPointer { bp in
            if let base = bp.baseAddress {
                emit(base, keepCount)
            }
        }
        return keepCount
    }

    private static func computeRms(_ ptr: UnsafePointer<Float>, count: Int) -> Float {
        guard count > 0 else { return 0 }
        var sumSq: Float = 0
        for i in 0..<count {
            let v = ptr[i]
            sumSq += v * v
        }
        return sqrtf(sumSq / Float(count))
    }
}

// MARK: - 3. Pokka 纯 Rust CPU+AMX 流式管理器（规则 17(a)/(b)/(c)/(e)）

final class MTPokkaTtsManager {
    static let shared = MTPokkaTtsManager()

    /// 规则 17(a) 经审计内置音色表（无 Mimi 编码器，严禁暴露任意声音克隆）。
    static let curatedVoices: [String: (lang: String, variety: String, voice: String)] = [
        "zh": ("zh", "zh", "zh"),
        "en": ("en", "en-us", "en-us-f"),
        "ja": ("ja", "ja", "ja-f"),
        "ko": ("ko", "ko", "ko-f"),
        "es": ("es", "es", "es"),
        "fr": ("fr", "fr", "fr"),
        "de": ("de", "de", "de"),
        "it": ("it", "it", "it"),
        "pt": ("pt", "pt", "pt"),
        "ru": ("ru", "ru", "ru-f"),
        "ar": ("ar", "ar", "ar"),
        "yue": ("yue", "yue", "yue"),
    ]

    /// 规则 17(b) 泰语硬禁止走 Pokka（必须保留 7.50 MiB Apache-2.0 Paradee-Thai）。
    static let forbiddenLangs: Set<String> = ["th"]

    enum Outcome: Equatable {
        case ok(Int)
        case unavailable
        case unsupportedLang
        case missingJaDict
        case failed(String)
    }

    private let lock = NSLock()
    private var idleEvictor: MTAsrIdleEvictor!
    private var loadedDirPath: String = ""
#if canImport(PokkaCore) && arch(arm64)
    private var handle: OpaquePointer?
#endif

    private init() {
        self.idleEvictor = MTAsrIdleEvictor(timeoutSec: 120.0) { [weak self] in
            self?.unload()
        }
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

    static var isRuntimeLinked: Bool {
#if canImport(PokkaCore) && arch(arm64)
        return true
#else
        return false
#endif
    }

    /// 检查按需 8.1 MB BSD-3 日语词典（ja.ucd）是否就位，且未混入 CC BY-SA 禁包。
    static func hasJapaneseDict(bundleDir: URL, sharedDictDir: URL? = nil) -> Bool {
        let fm = FileManager.default
        let candidates = [
            bundleDir.appendingPathComponent("ja.ucd"),
            bundleDir.appendingPathComponent("assets/ja.ucd"),
            sharedDictDir?.appendingPathComponent("ja.ucd"),
        ].compactMap { $0 }
        return candidates.contains { url in
            MTPokkaLicenseGuard.isPermissivePackAllowed(url.lastPathComponent)
                && fm.fileExists(atPath: url.path)
        }
    }

    /// 显式释放纯 Rust PokkaHandle，并触发 malloc_zone_pressure_relief 归还页缓存（规则 17(e)）。
    func unload() {
        idleEvictor.cancel()
        lock.lock()
#if canImport(PokkaCore) && arch(arm64)
        if let h = handle {
            pokka_free_bundle(h)
            handle = nil
        }
#endif
        loadedDirPath = ""
        lock.unlock()
        malloc_zone_pressure_relief(nil, 0)
    }

    /// 流式合成（24 kHz 单声道 Float32 PCM 逐块回调；纯 CPU+AMX，零 Metal GPU）。
    func synthesize(
        dir: URL,
        lang: String,
        text: String,
        sharedDictDir: URL? = nil,
        isCancelled: @escaping () -> Bool,
        onChunk: @escaping (UnsafePointer<Float>, Int) -> Void
    ) -> Outcome {
        let normLang = lang.lowercased()
        if MTPokkaTtsManager.forbiddenLangs.contains(normLang) { return .unsupportedLang }
        guard let preset = MTPokkaTtsManager.curatedVoices[normLang] else { return .unsupportedLang }
        if normLang == "ja" && !MTPokkaTtsManager.hasJapaneseDict(bundleDir: dir, sharedDictDir: sharedDictDir) {
            return .missingJaDict
        }
#if canImport(PokkaCore) && arch(arm64)
        lock.lock()
        if handle == nil || loadedDirPath != dir.path {
            if let old = handle {
                pokka_free_bundle(old)
                handle = nil
            }
            // q8_flow = false → pokka-mini-web 纯 CPU+AMX；不传任何 Metal/GPU 参数
            let loaded = pokka_load_bundle(dir.path, false)
            guard let loaded else {
                loadedDirPath = ""
                lock.unlock()
                return .failed("load")
            }
            handle = loaded
            loadedDirPath = dir.path
        }
        guard let activeHandle = handle else {
            lock.unlock()
            return .failed("load")
        }
        idleEvictor.touch()

        let normalized = MTPokkaTextNormalizer.normalize(text, lang: normLang)
        let paragraphs = MTPokkaTextNormalizer.splitSafeParagraphs(normalized)
        var totalSamples = 0

        final class StreamCtx {
            let isCancelled: () -> Bool
            let silenceGuard: MTPokkaShortWordSilenceGuard?
            let onChunk: (UnsafePointer<Float>, Int) -> Void
            var samples = 0
            init(
                isCancelled: @escaping () -> Bool,
                silenceGuard: MTPokkaShortWordSilenceGuard?,
                onChunk: @escaping (UnsafePointer<Float>, Int) -> Void
            ) {
                self.isCancelled = isCancelled
                self.silenceGuard = silenceGuard
                self.onChunk = onChunk
            }
            func handleChunk(_ ptr: UnsafePointer<Float>, _ len: Int) {
                if isCancelled() { return }
                if let guardObj = silenceGuard {
                    if guardObj.isCut { return }
                    samples += guardObj.filterChunk(ptr, count: len, emit: onChunk)
                } else {
                    samples += len
                    onChunk(ptr, len)
                }
            }
        }

        for rawPara in paragraphs {
            if isCancelled() { break }
            let para = MTPokkaTextNormalizer.ensureTerminalPunctuation(rawPara, lang: normLang)
            let guardObj: MTPokkaShortWordSilenceGuard? =
                (paragraphs.count == 1 && MTPokkaTextNormalizer.isShortIsolatedUtterance(para, lang: normLang))
                ? MTPokkaShortWordSilenceGuard(
                    hardCapSamples: MTPokkaShortWordSilenceGuard.recommendedHardCapSamples(for: para, lang: normLang)
                  )
                : nil
            let ctx = StreamCtx(isCancelled: isCancelled, silenceGuard: guardObj, onChunk: onChunk)
            let userPtr = Unmanaged.passUnretained(ctx).toOpaque()
            var stats = PokkaStats(steps: 0, total_samples: 0, prefill_ms: 0, ttfa_ms: 0, total_ms: 0)
            let rc: Int32
            if normLang == "ja" {
                rc = pokka_synth_stream_ja(
                    activeHandle,
                    preset.voice,
                    para,
                    2,
                    { spanPtr, outBuf, outCap, _ in
                        guard let spanPtr, let outBuf, outCap > 1 else { return 0 }
                        let span = String(cString: spanPtr)
                        let joined = MTPokkaTextNormalizer.japaneseReadingTokens(span).joined(separator: " ")
                        let bytes = Array(joined.utf8)
                        let n = min(bytes.count, outCap - 1)
                        guard n > 0 else {
                            outBuf[0] = 0
                            return 0
                        }
                        for i in 0..<n {
                            outBuf[i] = CChar(bitPattern: bytes[i])
                        }
                        outBuf[n] = 0
                        return Int32(n)
                    },
                    nil,
                    { ptr, len, ud in
                        guard let ptr, let ud, len > 0 else { return }
                        let c = Unmanaged<StreamCtx>.fromOpaque(ud).takeUnretainedValue()
                        c.handleChunk(ptr, Int(len))
                    },
                    userPtr,
                    &stats
                )
            } else {
                rc = pokka_synth_stream(
                    activeHandle,
                    preset.lang,
                    preset.variety,
                    preset.voice,
                    para,
                    2,
                    { ptr, len, ud in
                        guard let ptr, let ud, len > 0 else { return }
                        let c = Unmanaged<StreamCtx>.fromOpaque(ud).takeUnretainedValue()
                        c.handleChunk(ptr, Int(len))
                    },
                    userPtr,
                    &stats
                )
            }
            let cutByGuard = ctx.silenceGuard?.isCut ?? false
            if rc != 0 && !isCancelled() && !cutByGuard {
                lock.unlock()
                return .failed("synth")
            }
            totalSamples += ctx.samples
        }
        idleEvictor.touch()
        lock.unlock()
        return .ok(totalSamples)
#else
        return .unavailable
#endif
    }
}
