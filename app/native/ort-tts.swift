// app/native/ort-tts.swift — BEL-414 原生直推 ONNX Runtime TTS 后端（domain-design §2.4 Rule 10）
//
// 复用已静态链接的 vendored `onnxruntime.framework`（`import onnxruntime`，零新二进制），
// 在单一轻量 Swift 模块内同时承载：
//   1. `Paradee` 泰语离线 TTS（`paradee-thai-int8-bel414-v1.zip`, 7.50 MB, Apache-2.0, 24 kHz）
//      — 零依赖泰语数字/货币/时间/单位/缩写/叠词规范化 + 62k 词典 DP Viterbi G2P。
//   2. 单句直推 `Kokoro-zh-en`（复用既有 `kokoro-zh-en.zip`，零新增下载，24 kHz）
//      — 修复四处生产缺陷：语言感知 sid（中文/混读 3=zf_001，纯英文 0=af_maple）、零依赖前端 TN、
//        单句无拆段消除短中文开头塌缩、词典优先 + 形态屈折/复合词回退消除 `\U+025a` 丢音。
//
// 同 speech-bridge.swift：由 scripts/sync-app-assets.js 整块贴进 ViewController.swift。
// 零用户文案纪律：不输出任何面向用户的自然语言，所有失败回落给 MTDeviceSpeech 协议码。

import Foundation
#if canImport(NaturalLanguage)
import NaturalLanguage
#endif
#if os(iOS)
import UIKit
#endif
#if canImport(onnxruntime)
import onnxruntime
#endif

// MARK: - 1. 泰语零依赖文本规范化（源自 FastThaiG2P Apache-2.0 规则 + 货币/叠词增强）

enum MTThaiTextNormalizer {
    private static let thaiDigits: [Character: String] = [
        "0": "ศูนย์", "1": "หนึ่ง", "2": "สอง", "3": "สาม", "4": "สี่",
        "5": "ห้า", "6": "หก", "7": "เจ็ด", "8": "แปด", "9": "เก้า",
    ]
    private static let thaiNumeralMap: [Character: Character] = [
        "๐": "0", "๑": "1", "๒": "2", "๓": "3", "๔": "4",
        "๕": "5", "๖": "6", "๗": "7", "๘": "8", "๙": "9",
    ]
    private static let letterToThai: [Character: String] = [
        "A": "เอ", "B": "บี", "C": "ซี", "D": "ดี", "E": "อี",
        "F": "เอฟ", "G": "จี", "H": "เอช", "I": "ไอ", "J": "เจ",
        "K": "เค", "L": "แอล", "M": "เอ็ม", "N": "เอ็น", "O": "โอ",
        "P": "พี", "Q": "คิว", "R": "อาร์", "S": "เอส", "T": "ที",
        "U": "ยู", "V": "วี", "W": "ดับเบิลยู", "X": "เอ็กซ์",
        "Y": "วาย", "Z": "แซด",
    ]
    private static let englishAbbrevs: [(String, String)] = [
        ("promptpay", "พร้อมเพย์"), ("truemoney", "ทรูมันนี่"), ("instagram", "อินสตาแกรม"),
        ("facebook", "เฟซบุ๊ก"), ("whatsapp", "วอทส์แอป"), ("youtube", "ยูทูบ"),
        ("twitter", "ทวิตเตอร์"), ("hotmail", "ฮอตเมล"), ("amazon", "อมาซอน"),
        ("google", "กูเกิล"), ("tiktok", "ติ๊กต็อก"), ("lazada", "ลาซาด้า"),
        ("shopee", "ช้อปปี้"), ("paypal", "เพย์พาล"), ("gmail", "จีเมล"),
        ("email", "อีเมล"), ("covid", "โควิด"), ("line", "ไลน์"),
        ("grab", "แกร็บ"), ("uber", "อูเบอร์"), ("wifi", "ไวไฟ"),
        ("fifa", "ฟีฟ่า"), ("thb", "บาท"), ("usd", "ดอลลาร์"),
        ("eur", "ยูโร"), ("vat", "แวต"), ("pin", "พิน"),
        ("ram", "แรม"), ("otp", "โอทีพี"), ("com", "คอม"),
        ("net", "เน็ต"), ("app", "แอป"),
    ]
    private static let units: [(String, String)] = [
        ("ตร.กม.", "ตารางกิโลเมตร"), ("ตร.ซม.", "ตารางเซนติเมตร"), ("ตร.มม.", "ตารางมิลลิเมตร"),
        ("ลบ.ซม.", "ลูกบาศก์เซนติเมตร"), ("ตร.ม.", "ตารางเมตร"), ("ตร.ว.", "ตารางวา"),
        ("ลบ.ม.", "ลูกบาศก์เมตร"), ("mbps", "เมกะบิตต่อวินาที"), ("kwh", "กิโลวัตต์ชั่วโมง"),
        ("กม.", "กิโลเมตร"), ("ซม.", "เซนติเมตร"), ("มม.", "มิลลิเมตร"),
        ("มล.", "มิลลิลิตร"), ("กล.", "กิโลลิตร"), ("กก.", "กิโลกรัม"), ("มก.", "มิลลิกรัม"),
        ("km", "กิโลเมตร"), ("cm", "เซนติเมตร"), ("mm", "มิลลิเมตร"), ("ml", "มิลลิลิตร"),
        ("kw", "กิโลวัตต์"), ("mb", "เมกะไบต์"), ("gb", "กิกะไบต์"), ("tb", "เทราไบต์"),
        ("kb", "กิโลไบต์"), ("kg", "กิโลกรัม"), ("mg", "มิลลิกรัม"),
    ]
    private static let thaiAbbrevs: [(String, String)] = [
        ("พล.ต.อ.", "พลตำรวจเอก"), ("พล.ต.ท.", "พลตำรวจโท"), ("พล.ต.ต.", "พลตำรวจตรี"),
        ("พล.ร.อ.", "พลเรือเอก"), ("พล.ร.ท.", "พลเรือโท"), ("พล.ร.ต.", "พลเรือตรี"),
        ("พล.อ.อ.", "พลอากาศเอก"), ("พล.อ.ท.", "พลอากาศโท"), ("พล.อ.ต.", "พลอากาศตรี"),
        ("พ.ต.อ.", "พันตำรวจเอก"), ("พ.ต.ท.", "พันตำรวจโท"), ("พ.ต.ต.", "พันตำรวจตรี"),
        ("ร.ต.อ.", "ร้อยตำรวจเอก"), ("ร.ต.ท.", "ร้อยตำรวจโท"), ("ร.ต.ต.", "ร้อยตำรวจตรี"),
        ("จ.ส.อ.", "จ่าสิบเอก"), ("จ.ส.ท.", "จ่าสิบโท"), ("จ.ส.ต.", "จ่าสิบตรี"),
        ("พ.จ.อ.", "พันจ่าเอก"), ("พ.จ.ท.", "พันจ่าโท"), ("พ.จ.ต.", "พันจ่าตรี"),
        ("พ.อ.อ.", "พันจ่าอากาศเอก"), ("พ.อ.ท.", "พันจ่าอากาศโท"), ("พ.อ.ต.", "พันจ่าอากาศตรี"),
        ("ม.ร.ว.", "หม่อมราชวงศ์"), ("น.สพ.", "นายสัตวแพทย์"), ("สพ.ญ.", "สัตวแพทย์หญิง"),
        ("พล.อ.", "พลเอก"), ("พล.ท.", "พลโท"), ("พล.ต.", "พลตรี"),
        ("ทพญ.", "ทันตแพทย์หญิง"), ("กทม.", "กรุงเทพมหานคร"), ("บจก.", "บริษัทจำกัด"),
        ("ม.ค.", "มกราคม"), ("ก.พ.", "กุมภาพันธ์"), ("มี.ค.", "มีนาคม"), ("เม.ย.", "เมษายน"),
        ("พ.ค.", "พฤษภาคม"), ("มิ.ย.", "มิถุนายน"), ("ก.ค.", "กรกฎาคม"), ("ส.ค.", "สิงหาคม"),
        ("ก.ย.", "กันยายน"), ("ต.ค.", "ตุลาคม"), ("พ.ย.", "พฤศจิกายน"), ("ธ.ค.", "ธันวาคม"),
        ("พ.ศ.", "พุทธศักราช"), ("ค.ศ.", "คริสต์ศักราช"), ("น.ส.", "นางสาว"), ("นส.", "นางสาว"),
        ("ผศ.", "ผู้ช่วยศาสตราจารย์"), ("รศ.", "รองศาสตราจารย์"), ("ดร.", "ด็อกเตอร์"),
        ("นพ.", "นายแพทย์"), ("พญ.", "แพทย์หญิง"), ("ทพ.", "ทันตแพทย์"),
        ("ภก.", "เภสัชกร"), ("ภญ.", "เภสัชกรหญิง"), ("ทนพ.", "เทคนิคการแพทย์"), ("กภ.", "กายภาพบำบัด"),
        ("พ.อ.", "พันเอก"), ("พ.ท.", "พันโท"), ("พ.ต.", "พันตรี"),
        ("ร.อ.", "ร้อยเอก"), ("ร.ท.", "ร้อยโท"), ("ร.ต.", "ร้อยตรี"),
        ("ส.อ.", "สิบเอก"), ("ส.ท.", "สิบโท"), ("ส.ต.", "สิบตรี"), ("ด.ต.", "ดาบตำรวจ"),
        ("น.อ.", "นาวาเอก"), ("น.ท.", "นาวาโท"), ("น.ต.", "นาวาตรี"),
        ("จ.อ.", "จ่าเอก"), ("จ.ท.", "จ่าโท"), ("จ.ต.", "จ่าตรี"),
        ("ม.จ.", "หม่อมเจ้า"), ("ม.ล.", "หม่อมหลวง"),
        ("ร.ร.", "โรงเรียน"), ("รร.", "โรงเรียน"), ("ร.พ.", "โรงพยาบาล"), ("รพ.", "โรงพยาบาล"),
        ("ฯลฯ", "เป็นต้น"),
    ]
    private static let symbols: [(String, String)] = [
        ("°C", "องศาเซลเซียส"), ("°F", "องศาฟาเรนไฮต์"),
        ("%", "เปอร์เซ็นต์"), ("°", "องศา"), ("@", " แอท "), ("/", " ทับ "),
    ]

    static func integerToThai(_ value: Int64) -> String {
        if value == 0 { return "ศูนย์" }
        if value < 0 { return "ลบ" + integerToThai(-value) }
        var n = value
        var parts: [String] = []
        var millionCount = 0
        while n > 0 {
            let group = Int(n % 1_000_000)
            n /= 1_000_000
            if group > 0 {
                let gText = numberGroupToThai(group)
                let suffix = String(repeating: "ล้าน", count: millionCount)
                parts.append(gText + suffix)
            }
            millionCount += 1
        }
        return parts.reversed().joined()
    }

    private static func numberGroupToThai(_ n: Int) -> String {
        if n == 0 { return "" }
        let places = [100_000, 10_000, 1_000, 100, 10, 1]
        let names = ["แสน", "หมื่น", "พัน", "ร้อย", "สิบ", ""]
        var remaining = n
        var out = ""
        for (idx, place) in places.enumerated() {
            let d = remaining / place
            remaining %= place
            if d == 0 { continue }
            let ds = thaiDigits[Character(String(d))] ?? ""
            if place == 1 {
                out += (n > 1 && d == 1) ? "เอ็ด" : ds
            } else if place == 10 {
                if d == 1 { out += "สิบ" }
                else if d == 2 { out += "ยี่สิบ" }
                else { out += ds + "สิบ" }
            } else {
                out += ds + names[idx]
            }
        }
        return out
    }

    static func digitsToThai(_ s: String) -> String {
        var out = ""
        for ch in s {
            if let t = thaiDigits[ch] { out += t }
        }
        return out
    }

    static func decimalToThai(_ raw: String) -> String {
        let neg = raw.hasPrefix("-")
        let body = neg ? String(raw.dropFirst()) : raw
        let prefix = neg ? "ลบ" : ""
        if let dot = body.firstIndex(of: ".") {
            let intPart = String(body[..<dot])
            let decPart = String(body[body.index(after: dot)...])
            let intVal = Int64(intPart.isEmpty ? "0" : intPart) ?? 0
            let intThai = intPart.count >= 7 ? digitsToThai(intPart) : integerToThai(intVal)
            return prefix + intThai + "จุด" + digitsToThai(decPart)
        }
        if body.count >= 7 { return prefix + digitsToThai(body) }
        return prefix + integerToThai(Int64(body) ?? 0)
    }

    private static func replaceRegex(_ pattern: String, in text: String, options: NSRegularExpression.Options = [], _ transform: (NSTextCheckingResult, NSString) -> String) -> String {
        guard let re = try? NSRegularExpression(pattern: pattern, options: options) else { return text }
        let ns = text as NSString
        let matches = re.matches(in: text, range: NSRange(location: 0, length: ns.length))
        guard !matches.isEmpty else { return text }
        var result = ""
        var last = 0
        for m in matches {
            if m.range.location > last {
                result += ns.substring(with: NSRange(location: last, length: m.range.location - last))
            }
            result += transform(m, ns)
            last = m.range.location + m.range.length
        }
        if last < ns.length {
            result += ns.substring(from: last)
        }
        return result
    }

    static func normalize(_ input: String) -> String {
        // 1. Thai numerals -> Arabic digits
        var s = String(input.map { thaiNumeralMap[$0] ?? $0 })

        // 2. Leading currency signs: ฿1,200 / $29.99 -> <num> บาท / ดอลลาร์ (consume optional trailing บาท/ดอลลาร์ to avoid duplication)
        s = replaceRegex(#"฿\s*(\d{1,3}(?:,\d{3})*(?:\.\d+)?|\d+(?:\.\d+)?)(?:\s*บาท)?"#, in: s) { m, ns in
            let num = ns.substring(with: m.range(at: 1)).replacingOccurrences(of: ",", with: "")
            return " " + decimalToThai(num) + "บาท "
        }
        s = replaceRegex(#"\$\s*(\d{1,3}(?:,\d{3})*(?:\.\d+)?|\d+(?:\.\d+)?)(?:\s*ดอลลาร์)?"#, in: s) { m, ns in
            let num = ns.substring(with: m.range(at: 1)).replacingOccurrences(of: ",", with: "")
            return " " + decimalToThai(num) + "ดอลลาร์ "
        }

        // 3. Emails
        s = replaceRegex(#"[A-Za-z0-9._-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}"#, in: s) { m, ns in
            let raw = ns.substring(with: m.range)
            let sepMap: [Character: String] = ["@": " แอท ", ".": " ดอท ", "-": " ขีด ", "_": " ขีดล่าง "]
            let wordMap = ["gmail": "จีเมล", "hotmail": "ฮอตเมล", "yahoo": "ยาฮู", "outlook": "เอาต์ลุก",
                           "com": "คอม", "net": "เน็ต", "org": "ออร์ก", "mail": "เมล", "email": "อีเมล"]
            var out = ""
            var tok = ""
            func flush() {
                guard !tok.isEmpty else { return }
                if let w = wordMap[tok.lowercased()] { out += w }
                else {
                    for c in tok {
                        if let d = thaiDigits[c] { out += d }
                        else if let l = letterToThai[Character(c.uppercased())] { out += l }
                        else { out.append(c) }
                    }
                }
                tok = ""
            }
            for ch in raw {
                if let sep = sepMap[ch] { flush(); out += sep }
                else { tok.append(ch) }
            }
            flush()
            return out
        }

        // 4. Common English words/abbreviations
        let enPattern = "\\b(" + englishAbbrevs.map { NSRegularExpression.escapedPattern(for: $0.0) }.joined(separator: "|") + ")\\b"
        let enMap = Dictionary(uniqueKeysWithValues: englishAbbrevs)
        s = replaceRegex(enPattern, in: s, options: .caseInsensitive) { m, ns in
            let key = ns.substring(with: m.range(at: 1)).lowercased()
            return enMap[key] ?? key
        }

        // 5. Units after numbers
        let unitPattern = "(?<=\\d)\\s*(" + units.map { NSRegularExpression.escapedPattern(for: $0.0) }.joined(separator: "|") + ")"
        let unitMap = Dictionary(uniqueKeysWithValues: units)
        s = replaceRegex(unitPattern, in: s) { m, ns in
            let key = ns.substring(with: m.range(at: 1))
            return " " + (unitMap[key] ?? key) + " "
        }

        // 6. Symbols
        for (sym, rep) in symbols {
            if s.contains(sym) { s = s.replacingOccurrences(of: sym, with: rep) }
        }

        // 7. Time patterns: 14:30 / 09:15 น.
        s = replaceRegex(#"\b(\d{1,2}):(\d{2})(?:\s*(?:นาฬิกา|น\.))?"#, in: s) { m, ns in
            let h = Int64(ns.substring(with: m.range(at: 1))) ?? 0
            let mn = Int64(ns.substring(with: m.range(at: 2))) ?? 0
            var res = integerToThai(h) + "นาฬิกา"
            if mn > 0 { res += integerToThai(mn) + "นาที" }
            return " " + res + " "
        }

        // 8. Phone numbers
        s = replaceRegex(#"\d{2,4}[-\.]\d{3,4}[-\.]\d{3,4}"#, in: s) { m, ns in
            let parts = ns.substring(with: m.range).split { $0 == "-" || $0 == "." }
            return parts.map { digitsToThai(String($0)) }.joined(separator: " ")
        }

        // 9. Alphanumeric IDs (e.g. A10G)
        s = replaceRegex(#"[A-Za-z]+[\-]?\d+[\-\dA-Za-z]*|\d+[\-]?[A-Za-z]+[\-\dA-Za-z]*"#, in: s) { m, ns in
            let tok = ns.substring(with: m.range)
            var out = ""
            for ch in tok {
                if let d = thaiDigits[ch] { out += d }
                else if let l = letterToThai[Character(ch.uppercased())] { out += l }
                else if ch == "-" { out += " " }
                else { out.append(ch) }
            }
            return " " + out + " "
        }

        // 10. Comma-formatted numbers (3,500)
        s = replaceRegex(#"-?\d{1,3}(?:,\d{3})+(?:\.\d+)?"#, in: s) { m, ns in
            let num = ns.substring(with: m.range).replacingOccurrences(of: ",", with: "")
            return " " + decimalToThai(num) + " "
        }

        // 11. Plain numbers / decimals
        s = replaceRegex(#"-?\d+(?:\.\d+)?"#, in: s) { m, ns in
            return " " + decimalToThai(ns.substring(with: m.range)) + " "
        }

        // 12. Thai abbreviations (longest first)
        for (abbr, full) in thaiAbbrevs {
            if s.contains(abbr) { s = s.replacingOccurrences(of: abbr, with: full) }
        }

        // 13. Residual Latin letters
        s = replaceRegex(#"[A-Za-z]+"#, in: s) { m, ns in
            let tok = ns.substring(with: m.range)
            var out = ""
            for ch in tok {
                out += letterToThai[Character(ch.uppercased())] ?? ""
            }
            return " " + out + " "
        }

        s = s.replacingOccurrences(of: "-", with: " ")
        return s
    }
}

// MARK: - 2. 泰语 DP Viterbi G2P（对齐 FastThaiG2P/kokoro.py 词间空格规则）

final class MTThaiG2P {
    let dict: [String: String]
    let maxWordLen: Int
    let vocab: [UnicodeScalar: Int64]

    private static let fallbackThaiCharIPA: [Character: String] = [
        "ก": "kɔː→", "ข": "kʰɔː↗", "ค": "kʰɔː→", "ฆ": "kʰɔː→", "ง": "ŋɔː→",
        "จ": "ʨɔː→", "ฉ": "ʨʰɔː↗", "ช": "ʨʰɔː→", "ซ": "sɔː→", "ฌ": "ʨʰɔː→",
        "ญ": "jɔː→", "ฎ": "dɔː→", "ฏ": "tɔː→", "ฐ": "tʰɔː↗", "ฑ": "tʰɔː→",
        "ฒ": "tʰɔː→", "ณ": "nɔː→", "ด": "dɔː→", "ต": "tɔː→", "ถ": "tʰɔː↗",
        "ท": "tʰɔː→", "ธ": "tʰɔː→", "น": "nɔː→", "บ": "bɔː→", "ป": "pɔː→",
        "ผ": "pʰɔː↗", "ฝ": "fɔː↗", "พ": "pʰɔː→", "ฟ": "fɔː→", "ภ": "pʰɔː→",
        "ม": "mɔː→", "ย": "jɔː→", "ร": "rɔː→", "ล": "lɔː→", "ว": "wɔː→",
        "ศ": "sɔː↗", "ษ": "sɔː↗", "ส": "sɔː↗", "ห": "hɔː↗", "ฬ": "lɔː→",
        "อ": "ʔɔː→", "ฮ": "hɔː→",
        "ะ": "a↓", "า": "aː→", "ิ": "i↓", "ี": "iː→", "ึ": "ɯ↓", "ื": "ɯː→",
        "ุ": "u↓", "ู": "uː→", "เ": "eː→", "แ": "ɛː→", "โ": "oː→",
        "ใ": "aj→", "ไ": "aj→", "ำ": "am→",
    ]
    private static let keptPunct: Set<Character> = [",", ".", "!", "?", ";", ":", "—", "…"]

    init(lexicon: [String: String], vocab: [UnicodeScalar: Int64]) {
        self.dict = lexicon
        self.vocab = vocab
        var m = 1
        for k in lexicon.keys where k.count > m { m = k.count }
        self.maxWordLen = min(m, 32)
    }

    convenience init?(lexiconURL: URL, configURL: URL) {
        guard let cfgData = try? Data(contentsOf: configURL),
              let cfgObj = try? JSONSerialization.jsonObject(with: cfgData) as? [String: Any],
              let rawVocab = cfgObj["vocab"] as? [String: Any] else { return nil }
        var vocabMap: [UnicodeScalar: Int64] = [:]
        for (k, v) in rawVocab {
            guard let sc = k.unicodeScalars.first, k.unicodeScalars.count == 1 else { continue }
            if let iv = v as? Int { vocabMap[sc] = Int64(iv) }
            else if let nv = v as? NSNumber { vocabMap[sc] = nv.int64Value }
        }
        guard !vocabMap.isEmpty,
              let lexStr = try? String(contentsOf: lexiconURL, encoding: .utf8) else { return nil }
        var lex: [String: String] = [:]
        lex.reserveCapacity(65000)
        lexStr.enumerateLines { line, _ in
            guard let tab = line.firstIndex(of: "\t") else { return }
            let word = String(line[..<tab])
            let ipa = String(line[line.index(after: tab)...])
            if !word.isEmpty && !ipa.isEmpty { lex[word] = ipa }
        }
        guard !lex.isEmpty else { return nil }
        self.init(lexicon: lex, vocab: vocabMap)
    }

    private static func isThaiScalar(_ u: UInt32) -> Bool {
        return u >= 0x0E00 && u <= 0x0E7F
    }

    /// 最小 (OOV字符数, 词数) DP Viterbi 切分，按 `kokoro.py` 用空格拼接词间边界。
    func phonemize(_ text: String) -> String {
        let norm = MTThaiTextNormalizer.normalize(text)
        var outTokens: [String] = []
        var thaiRun: [Character] = []

        func flushThaiRun() {
            guard !thaiRun.isEmpty else { return }
            let chars = thaiRun
            thaiRun.removeAll(keepingCapacity: true)
            let n = chars.count
            // dp[i] = (oovChars, wordCount, nextIndex, ipaToken)
            var dpOov = [Int](repeating: Int.max / 4, count: n + 1)
            var dpWords = [Int](repeating: Int.max / 4, count: n + 1)
            var dpNext = [Int](repeating: n, count: n + 1)
            var dpIpa = [String](repeating: "", count: n + 1)
            dpOov[n] = 0
            dpWords[n] = 0

            for i in stride(from: n - 1, through: 0, by: -1) {
                // Maiyamok (ๆ) repeats previous word — zero OOV cost, resolved during reconstruction
                if chars[i] == "ๆ" {
                    dpOov[i] = dpOov[i + 1]
                    dpWords[i] = dpWords[i + 1] + 1
                    dpNext[i] = i + 1
                    dpIpa[i] = "\u{0001}"
                    continue
                }
                let maxL = min(maxWordLen, n - i)
                var sub = ""
                sub.reserveCapacity(maxL)
                var matched = false
                for l in 1...maxL {
                    sub.append(chars[i + l - 1])
                    if let ipa = dict[sub] {
                        matched = true
                        let candOov = dpOov[i + l]
                        let candWords = dpWords[i + l] + 1
                        if candOov < dpOov[i] || (candOov == dpOov[i] && candWords <= dpWords[i]) {
                            dpOov[i] = candOov
                            dpWords[i] = candWords
                            dpNext[i] = i + l
                            dpIpa[i] = ipa
                        }
                    }
                }
                if !matched || dpOov[i] > dpOov[i + 1] + 1 {
                    let candOov = dpOov[i + 1] + 1
                    let candWords = dpWords[i + 1] + 1
                    if candOov < dpOov[i] || (candOov == dpOov[i] && candWords < dpWords[i]) {
                        dpOov[i] = candOov
                        dpWords[i] = candWords
                        dpNext[i] = i + 1
                        dpIpa[i] = MTThaiG2P.fallbackThaiCharIPA[chars[i]] ?? ""
                    }
                }
            }

            var pos = 0
            while pos < n {
                let tok = dpIpa[pos]
                if tok == "\u{0001}" {
                    if let prev = outTokens.last, !prev.isEmpty { outTokens.append(prev) }
                } else if !tok.isEmpty {
                    outTokens.append(tok)
                }
                pos = max(pos + 1, dpNext[pos])
            }
        }

        for ch in norm {
            let isThai = ch.unicodeScalars.first.map { MTThaiG2P.isThaiScalar($0.value) } ?? false
            if isThai {
                thaiRun.append(ch)
            } else {
                flushThaiRun()
                if MTThaiG2P.keptPunct.contains(ch) {
                    if !outTokens.isEmpty { outTokens[outTokens.count - 1].append(ch) }
                } else if ch == "，" || ch == "、" {
                    if !outTokens.isEmpty { outTokens[outTokens.count - 1].append(",") }
                } else if ch == "。" {
                    if !outTokens.isEmpty { outTokens[outTokens.count - 1].append(".") }
                } else if ch == "！" {
                    if !outTokens.isEmpty { outTokens[outTokens.count - 1].append("!") }
                } else if ch == "？" {
                    if !outTokens.isEmpty { outTokens[outTokens.count - 1].append("?") }
                }
            }
        }
        flushThaiRun()
        return outTokens.joined(separator: " ")
    }

    func tokenize(_ text: String, maxTokens: Int = 440) -> [[Int64]] {
        let ipa = phonemize(text)
        guard !ipa.isEmpty else { return [] }
        let words = ipa.split(separator: " ", omittingEmptySubsequences: true)
        let spaceId = vocab[" "] ?? 16
        var chunks: [[Int64]] = []
        var cur: [Int64] = []

        func encodeWord(_ w: Substring) -> [Int64] {
            var ids: [Int64] = []
            ids.reserveCapacity(w.unicodeScalars.count)
            for sc in w.unicodeScalars {
                if let id = vocab[sc] { ids.append(id) }
            }
            return ids
        }

        for w in words {
            let wIds = encodeWord(w)
            guard !wIds.isEmpty else { continue }
            let needed = cur.isEmpty ? wIds.count : (1 + wIds.count)
            if !cur.isEmpty && cur.count + needed > maxTokens {
                chunks.append([0] + cur + [0])
                cur.removeAll(keepingCapacity: true)
            }
            if !cur.isEmpty { cur.append(spaceId) }
            if wIds.count > maxTokens {
                cur.append(contentsOf: wIds.prefix(maxTokens))
            } else {
                cur.append(contentsOf: wIds)
            }
        }
        if !cur.isEmpty { chunks.append([0] + cur + [0]) }
        return chunks
    }
}

// MARK: - 3. Kokoro-zh-en 零依赖前端 TN + 单句中英混读词典 G2P（BEL-414 Track B）

enum MTKokoroTextNormalizer {
    private static let zhDigits: [Character: String] = [
        "0": "零", "1": "一", "2": "二", "3": "三", "4": "四",
        "5": "五", "6": "六", "7": "七", "8": "八", "9": "九",
    ]
    private static let superMap: [Character: Character] = [
        "⁰": "0", "¹": "1", "²": "2", "³": "3", "⁴": "4",
        "⁵": "5", "⁶": "6", "⁷": "7", "⁸": "8", "⁹": "9",
        "⁺": "+", "⁻": "-",
    ]
    private static let enOnes = [
        "zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine",
        "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen",
    ]
    private static let enTens = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"]
    private static let romanValues: [String: Int] = [
        "II": 2, "III": 3, "IV": 4, "VI": 6, "VII": 7, "VIII": 8, "IX": 9, "XI": 11, "XII": 12,
    ]
    private static let keepUpperWords: Set<String> = [
        "OK", "APP", "RAM", "SIM", "PIN", "ROM", "MAC", "IOS", "IPAD", "AI",
    ]

    static func hasCJK(_ text: String) -> Bool {
        for sc in text.unicodeScalars {
            let v = sc.value
            if (v >= 0x4E00 && v <= 0x9FFF) || (v >= 0x3400 && v <= 0x4DBF) { return true }
        }
        return false
    }

    static func zhDigitsString(_ s: String) -> String {
        return String(s.compactMap { zhDigits[$0] }.joined())
    }

    static func intToZh(_ value: Int64) -> String {
        if value == 0 { return "零" }
        if value < 0 { return "负" + intToZh(-value) }
        if value >= 100_000_000 {
            let yi = value / 100_000_000
            let rem = value % 100_000_000
            if rem == 0 { return intToZh(yi) + "亿" }
            return intToZh(yi) + "亿" + (rem < 10_000_000 ? "零" : "") + intToZh(rem)
        }
        if value >= 10_000 {
            let wan = value / 10_000
            let rem = value % 10_000
            if rem == 0 { return intToZh(wan) + "万" }
            return intToZh(wan) + "万" + (rem < 1_000 ? "零" : "") + intToZh(rem)
        }
        let n = Int(value)
        let units = ["", "十", "百", "千"]
        let digits = [n % 10, (n / 10) % 10, (n / 100) % 10, (n / 1000) % 10]
        var out = ""
        var needZero = false
        for i in stride(from: 3, through: 0, by: -1) {
            let d = digits[i]
            if d == 0 {
                if !out.isEmpty { needZero = true }
            } else {
                if needZero { out += "零"; needZero = false }
                if i == 1 && d == 1 && out.isEmpty {
                    out += "十"
                } else {
                    out += (zhDigits[Character(String(d))] ?? "") + units[i]
                }
            }
        }
        return out
    }

    static func decimalToZh(_ raw: String) -> String {
        let neg = raw.hasPrefix("-")
        let body = neg ? String(raw.dropFirst()) : raw
        let prefix = neg ? "负" : ""
        if let dot = body.firstIndex(of: ".") {
            let ip = String(body[..<dot])
            let dp = String(body[body.index(after: dot)...])
            let intStr = intToZh(Int64(ip.isEmpty ? "0" : ip) ?? 0)
            return prefix + intStr + "点" + zhDigitsString(dp)
        }
        if body.count >= 6 && body.hasPrefix("0") { return prefix + zhDigitsString(body) }
        return prefix + intToZh(Int64(body) ?? 0)
    }

    static func intToEn(_ value: Int64) -> String {
        if value < 0 { return "minus " + intToEn(-value) }
        if value < 20 { return enOnes[Int(value)] }
        if value < 100 {
            let t = Int(value / 10), r = Int(value % 10)
            return r == 0 ? enTens[t] : "\(enTens[t]) \(enOnes[r])"
        }
        if value < 1_000 {
            let h = Int(value / 100), r = value % 100
            return r == 0 ? "\(enOnes[h]) hundred" : "\(enOnes[h]) hundred \(intToEn(r))"
        }
        if value < 1_000_000 {
            let k = value / 1_000, r = value % 1_000
            return r == 0 ? "\(intToEn(k)) thousand" : "\(intToEn(k)) thousand \(intToEn(r))"
        }
        if value < 1_000_000_000 {
            let m = value / 1_000_000, r = value % 1_000_000
            return r == 0 ? "\(intToEn(m)) million" : "\(intToEn(m)) million \(intToEn(r))"
        }
        return String(value).map { enOnes[Int(String($0)) ?? 0] }.joined(separator: " ")
    }

    static func yearToEn(_ year: Int) -> String {
        if year >= 2000 && year <= 2009 { return "two thousand" + (year == 2000 ? "" : " " + enOnes[year - 2000]) }
        if year >= 2010 && year <= 2099 { return "twenty " + intToEn(Int64(year - 2000)) }
        if year >= 1100 && year <= 1999 {
            let hi = year / 100, lo = year % 100
            if lo == 0 { return intToEn(Int64(hi)) + " hundred" }
            if lo < 10 { return intToEn(Int64(hi)) + " oh " + enOnes[lo] }
            return intToEn(Int64(hi)) + " " + intToEn(Int64(lo))
        }
        return intToEn(Int64(year))
    }

    static func decimalToEn(_ raw: String) -> String {
        let neg = raw.hasPrefix("-")
        let body = neg ? String(raw.dropFirst()) : raw
        let prefix = neg ? "minus " : ""
        if let dot = body.firstIndex(of: ".") {
            let ip = String(body[..<dot])
            let dp = String(body[body.index(after: dot)...])
            let intStr = intToEn(Int64(ip.isEmpty ? "0" : ip) ?? 0)
            let decStr = dp.map { enOnes[Int(String($0)) ?? 0] }.joined(separator: " ")
            return prefix + intStr + " point " + decStr
        }
        return prefix + intToEn(Int64(body) ?? 0)
    }

    private static func replaceRegex(_ pattern: String, in text: String, options: NSRegularExpression.Options = [], _ transform: (NSTextCheckingResult, NSString) -> String) -> String {
        guard let re = try? NSRegularExpression(pattern: pattern, options: options) else { return text }
        let ns = text as NSString
        let matches = re.matches(in: text, range: NSRange(location: 0, length: ns.length))
        guard !matches.isEmpty else { return text }
        var result = ""
        var last = 0
        for m in matches {
            if m.range.location > last {
                result += ns.substring(with: NSRange(location: last, length: m.range.location - last))
            }
            result += transform(m, ns)
            last = m.range.location + m.range.length
        }
        if last < ns.length { result += ns.substring(from: last) }
        return result
    }

    static func normalize(_ input: String, isChinese: Bool) -> String {
        var s = input

        // 1. Superscript powers: 10⁻¹² -> 十的负十二次方 / ten to the minus twelve
        s = replaceRegex(#"(\d+)([⁺⁻]?[⁰¹²³⁴⁵⁶⁷⁸⁹]+)"#, in: s) { m, ns in
            let base = ns.substring(with: m.range(at: 1))
            let supRaw = ns.substring(with: m.range(at: 2))
            let supAscii = String(supRaw.compactMap { superMap[$0] })
            if isChinese {
                let b = intToZh(Int64(base) ?? 0)
                let e = intToZh(Int64(supAscii) ?? 0)
                return "\(b)的\(e)次方"
            } else {
                let b = intToEn(Int64(base) ?? 0)
                let e = intToEn(Int64(supAscii) ?? 0)
                return "\(b) to the power of \(e)"
            }
        }

        // 2. Currency: $29.99 / ¥120 / €50 / £12
        s = replaceRegex(#"\$\s*(\d{1,3}(?:,\d{3})*(?:\.\d{1,2})?|\d+(?:\.\d{1,2})?)"#, in: s) { m, ns in
            let num = ns.substring(with: m.range(at: 1)).replacingOccurrences(of: ",", with: "")
            if isChinese { return decimalToZh(num) + "美元" }
            if let dot = num.firstIndex(of: ".") {
                let dVal = Int64(String(num[..<dot])) ?? 0
                let cRaw = String(num[num.index(after: dot)...])
                let cVal = Int64(cRaw.count == 1 ? cRaw + "0" : cRaw) ?? 0
                let dWord = dVal == 1 ? "dollar" : "dollars"
                if cVal == 0 { return "\(intToEn(dVal)) \(dWord)" }
                let cWord = cVal == 1 ? "cent" : "cents"
                return "\(intToEn(dVal)) \(dWord) and \(intToEn(cVal)) \(cWord)"
            }
            let dVal = Int64(num) ?? 0
            return "\(intToEn(dVal)) \(dVal == 1 ? "dollar" : "dollars")"
        }
        s = replaceRegex(#"¥\s*(\d{1,3}(?:,\d{3})*(?:\.\d+)?|\d+(?:\.\d+)?)"#, in: s) { m, ns in
            let num = ns.substring(with: m.range(at: 1)).replacingOccurrences(of: ",", with: "")
            return isChinese ? (decimalToZh(num) + "元") : (decimalToEn(num) + " yuan")
        }
        s = replaceRegex(#"€\s*(\d{1,3}(?:,\d{3})*(?:\.\d+)?|\d+(?:\.\d+)?)"#, in: s) { m, ns in
            let num = ns.substring(with: m.range(at: 1)).replacingOccurrences(of: ",", with: "")
            return isChinese ? (decimalToZh(num) + "欧元") : (decimalToEn(num) + " euros")
        }

        // 3. Percentages: 0.05% / 4.75% / 33.3%
        s = replaceRegex(#"(-?\d{1,3}(?:,\d{3})*(?:\.\d+)?|-?\d+(?:\.\d+)?)\s*%"#, in: s) { m, ns in
            let num = ns.substring(with: m.range(at: 1)).replacingOccurrences(of: ",", with: "")
            return isChinese ? ("百分之" + decimalToZh(num)) : (decimalToEn(num) + " percent")
        }

        // 4. Chinese years: 1694年 / 2026 年
        s = replaceRegex(#"(\d{4})\s*年"#, in: s) { m, ns in
            return zhDigitsString(ns.substring(with: m.range(at: 1))) + "年"
        }

        // 5. Roman numerals following a capitalized word: Basel III -> Basel 3
        s = replaceRegex(#"\b([A-Z][a-z]+)\s+(II|III|IV|VI|VII|VIII|IX|XI|XII)\b"#, in: s) { m, ns in
            let word = ns.substring(with: m.range(at: 1))
            let rom = ns.substring(with: m.range(at: 2))
            guard let v = romanValues[rom] else { return ns.substring(with: m.range) }
            return isChinese ? "\(word) \(intToZh(Int64(v)))" : "\(word) \(intToEn(Int64(v)))"
        }

        // 6. HTTP status codes (read digit-by-digit: HTTP 404 / HTTP 429)
        s = replaceRegex(#"\bHTTP\s+(\d{3})\b"#, in: s) { m, ns in
            let code = ns.substring(with: m.range(at: 1))
            if isChinese {
                return "H T T P " + zhDigitsString(code)
            } else {
                let spoken = code.map { $0 == "0" ? "oh" : enOnes[Int(String($0)) ?? 0] }.joined(separator: " ")
                return "H T T P " + spoken
            }
        }
        // Standalone 3-digit status code after 和/and in HTTP context (e.g. 和 503)
        if isChinese && s.contains("H T T P") {
            s = replaceRegex(#"(?<=和\s)(\d{3})\b"#, in: s) { m, ns in
                return zhDigitsString(ns.substring(with: m.range(at: 1)))
            }
        }

        // 7. Version tags: v3 / v4 / v1.2
        s = replaceRegex(#"\bv(\d+(?:\.\d+)?)\b"#, in: s) { m, ns in
            let ver = ns.substring(with: m.range(at: 1))
            return "V " + (isChinese ? decimalToZh(ver) : decimalToEn(ver))
        }

        // 8. Hyphenated uppercase acronyms: CPI-U -> C P I U
        s = replaceRegex(#"\b([A-Z]{2,5})-([A-Z0-9]{1,3})\b"#, in: s) { m, ns in
            let a = ns.substring(with: m.range(at: 1)).map { String($0) }.joined(separator: " ")
            let b = ns.substring(with: m.range(at: 2)).map { String($0) }.joined(separator: " ")
            return "\(a) \(b)"
        }

        // 9. CamelCase splitting: WebSocket -> Web Socket, CoreML -> Core M L, IndexedDB -> Indexed D B
        s = replaceRegex(#"([a-z])([A-Z])"#, in: s) { m, ns in
            return ns.substring(with: m.range(at: 1)) + " " + ns.substring(with: m.range(at: 2))
        }
        s = replaceRegex(#"([A-Z]+)([A-Z][a-z])"#, in: s) { m, ns in
            return ns.substring(with: m.range(at: 1)) + " " + ns.substring(with: m.range(at: 2))
        }

        // 10. Short uppercase acronyms (2..5 letters): CI -> C I, CPU -> C P U, PR -> P R, WAV -> W A V
        s = replaceRegex(#"\b([A-Z]{2,5})\b"#, in: s) { m, ns in
            let w = ns.substring(with: m.range(at: 1))
            if keepUpperWords.contains(w) { return w }
            return w.map { String($0) }.joined(separator: " ")
        }

        // 11. English years ("in 2026")
        if !isChinese {
            s = replaceRegex(#"\b(in|since|from|until|by|before|after)\s+(1[5-9]\d{2}|20\d{2})\b"#, in: s, options: .caseInsensitive) { m, ns in
                let prep = ns.substring(with: m.range(at: 1))
                let yr = Int(ns.substring(with: m.range(at: 2))) ?? 2026
                return "\(prep) \(yearToEn(yr))"
            }
            // 11b. English clock meridiem ("10 a.m." -> "10 A M") so "." does not insert a pause or read "a" as schwa
            s = replaceRegex(#"\b([aApP])\.([mM])\."#, in: s) { m, ns in
                return "\(ns.substring(with: m.range(at: 1)).uppercased()) \(ns.substring(with: m.range(at: 2)).uppercased())"
            }
        }

        // 12. Remaining numbers (comma & decimal & integer)
        s = replaceRegex(#"-?\d{1,3}(?:,\d{3})+(?:\.\d+)?"#, in: s) { m, ns in
            let num = ns.substring(with: m.range).replacingOccurrences(of: ",", with: "")
            return isChinese ? decimalToZh(num) : decimalToEn(num)
        }
        s = replaceRegex(#"-?\d+(?:\.\d+)?"#, in: s) { m, ns in
            let num = ns.substring(with: m.range)
            return isChinese ? decimalToZh(num) : decimalToEn(num)
        }

        // 13. Hyphenated English words -> space (oxygen-evolving -> oxygen evolving)
        s = replaceRegex(#"(?<=[A-Za-z])-(?=[A-Za-z])"#, in: s) { _, _ in " " }
        return s
    }
}

/// BEL-471 v2 Phase 2：零堆 mmap 二进制词典（BML1，32 字节头 + UTF-8 字节序有序偏移表 + 直接 Kokoro uint8 token IDs）。
/// 彻底省掉启动时解析 24.6 万条 `.txt` 文本词典产生的 ~25 MB Swift 堆字典常驻与 ~180 ms 词典反序列化耗时。
final class MTBml1Lexicon {
    private let data: Data
    let enCount: Int
    let zhCount: Int
    let maxZhLen: Int
    private let enTabOffset: Int
    private let zhTabOffset: Int
    private let poolOffset: Int

    init?(url: URL) {
        guard let d = try? Data(contentsOf: url, options: .mappedIfSafe), d.count >= 32 else { return nil }
        guard d[0] == 0x42 && d[1] == 0x4D && d[2] == 0x4C && d[3] == 0x31 else { return nil } // "BML1"
        func u32(_ off: Int) -> Int {
            return Int(d[off]) | (Int(d[off + 1]) << 8) | (Int(d[off + 2]) << 16) | (Int(d[off + 3]) << 24)
        }
        let ver = u32(4)
        guard ver == 1 else { return nil }
        let ec = u32(8), zc = u32(12), mzl = u32(16), eto = u32(20), zto = u32(24), po = u32(28)
        guard ec >= 0, zc >= 0, eto >= 32, zto >= eto + ec * 4, po >= zto + zc * 4, po <= d.count else { return nil }
        self.data = d
        self.enCount = ec
        self.zhCount = zc
        self.maxZhLen = min(max(mzl, 1), 16)
        self.enTabOffset = eto
        self.zhTabOffset = zto
        self.poolOffset = po
    }

    func lookupEn(_ lowerWord: String) -> [Int64]? {
        return lookup(lowerWord, tabOffset: enTabOffset, count: enCount)
    }

    func lookupZh(_ word: String) -> [Int64]? {
        return lookup(word, tabOffset: zhTabOffset, count: zhCount)
    }

    private func lookup(_ key: String, tabOffset: Int, count: Int) -> [Int64]? {
        guard count > 0, !key.isEmpty else { return nil }
        let keyBytes = Array(key.utf8)
        let kTargetLen = keyBytes.count
        return data.withUnsafeBytes { raw -> [Int64]? in
            guard let base = raw.baseAddress?.assumingMemoryBound(to: UInt8.self) else { return nil }
            let totalLen = raw.count
            var lo = 0
            var hi = count - 1
            while lo <= hi {
                let mid = (lo + hi) >> 1
                let tOff = tabOffset + mid * 4
                let relOff = Int(base[tOff])
                    | (Int(base[tOff + 1]) << 8)
                    | (Int(base[tOff + 2]) << 16)
                    | (Int(base[tOff + 3]) << 24)
                let pos = poolOffset + relOff
                guard pos + 2 <= totalLen else { return nil }
                let klen = Int(base[pos])
                guard pos + 2 + klen <= totalLen else { return nil }
                let minLen = min(kTargetLen, klen)
                var cmp = 0
                for idx in 0..<minLen {
                    let a = keyBytes[idx]
                    let b = base[pos + 1 + idx]
                    if a != b {
                        cmp = a < b ? -1 : 1
                        break
                    }
                }
                if cmp == 0 {
                    if kTargetLen != klen {
                        cmp = kTargetLen < klen ? -1 : 1
                    }
                }
                if cmp == 0 {
                    let vlen = Int(base[pos + 1 + klen])
                    let vStart = pos + 2 + klen
                    guard vStart + vlen <= totalLen else { return nil }
                    var out: [Int64] = []
                    out.reserveCapacity(vlen)
                    for j in 0..<vlen {
                        out.append(Int64(base[vStart + j]))
                    }
                    return out
                } else if cmp < 0 {
                    hi = mid - 1
                } else {
                    lo = mid + 1
                }
            }
            return nil
        }
    }
}

final class MTKokoroFrontEnd {
    let tokens: [String: Int64]
    let idToSym: [Int64: String]
    let bml1: MTBml1Lexicon?
    let enLex: [String: [String]]
    let zhLex: [String: [String]]
    let maxZhLen: Int

    private static let letterPron: [Character: [String]] = [
        "a": ["A"], "b": ["b", "ˈ", "i"], "c": ["s", "ˈ", "i"], "d": ["d", "ˈ", "i"],
        "e": ["ˈ", "i"], "f": ["ˈ", "ɛ", "f"], "g": ["ʤ", "ˈ", "i"], "h": ["ˈ", "A", "ʧ"],
        "i": ["ˈ", "I"], "j": ["ʤ", "ˈ", "A"], "k": ["k", "ˈ", "A"], "l": ["ˈ", "ɛ", "l"],
        "m": ["ˈ", "ɛ", "m"], "n": ["ˈ", "ɛ", "n"], "o": ["ˈ", "O"], "p": ["p", "ˈ", "i"],
        "q": ["k", "j", "ˈ", "u"], "r": ["ˈ", "ɑ", "ɹ"], "s": ["ˈ", "ɛ", "s"], "t": ["t", "ˈ", "i"],
        "u": ["j", "ˈ", "u"], "v": ["v", "ˈ", "i"], "w": ["d", "ˈ", "ʌ", "b", "ᵊ", "l", "j", "u"],
        "x": ["ˈ", "ɛ", "k", "s"], "y": ["w", "ˈ", "I"], "z": ["z", "ˈ", "i"],
    ]

    init(tokens: [String: Int64], enLex: [String: [String]], zhLex: [String: [String]], bml1: MTBml1Lexicon? = nil) {
        self.tokens = tokens
        var inv: [Int64: String] = [:]
        inv.reserveCapacity(tokens.count)
        for (k, v) in tokens { inv[v] = k }
        self.idToSym = inv
        self.bml1 = bml1
        self.enLex = enLex
        self.zhLex = zhLex
        if let b = bml1 {
            self.maxZhLen = min(b.maxZhLen, 12)
        } else {
            var m = 1
            for k in zhLex.keys where k.count > m { m = k.count }
            self.maxZhLen = min(m, 12)
        }
    }

    convenience init?(dir: URL, tokensFile: String, lexiconFiles: String) {
        let tokURL = dir.appendingPathComponent(tokensFile)
        guard let tokStr = try? String(contentsOf: tokURL, encoding: .utf8) else { return nil }
        var tokMap: [String: Int64] = [:]
        tokStr.enumerateLines { line, _ in
            guard !line.isEmpty else { return }
            // Space token line is "  16" (two leading spaces before 16)
            if line.hasPrefix("  ") {
                if let id = Int64(line.dropFirst(2).trimmingCharacters(in: .whitespaces)) {
                    tokMap[" "] = id
                }
                return
            }
            let parts = line.split(separator: " ", maxSplits: 1, omittingEmptySubsequences: true)
            if parts.count == 2, let id = Int64(parts[1].trimmingCharacters(in: .whitespaces)) {
                tokMap[String(parts[0])] = id
            }
        }
        guard !tokMap.isEmpty else { return nil }

        let names = lexiconFiles.split(separator: ",").map({ String($0).trimmingCharacters(in: .whitespaces) }).filter({ !$0.isEmpty })
        // BEL-471 v2 Phase 2：优先挂载零堆 mmap BML1 二进制词典（lexicon_zh_en.bin），向下兼容旧版 .txt。
        for name in names where name.hasSuffix(".bin") {
            let u = dir.appendingPathComponent(name)
            if let bin = MTBml1Lexicon(url: u) {
                self.init(tokens: tokMap, enLex: [:], zhLex: [:], bml1: bin)
                return
            }
        }
        let defaultBin = dir.appendingPathComponent("lexicon_zh_en.bin")
        if let bin = MTBml1Lexicon(url: defaultBin) {
            self.init(tokens: tokMap, enLex: [:], zhLex: [:], bml1: bin)
            return
        }

        var enMap: [String: [String]] = [:]
        var zhMap: [String: [String]] = [:]
        enMap.reserveCapacity(180000)
        zhMap.reserveCapacity(120000)
        for name in names {
            let u = dir.appendingPathComponent(name)
            guard let content = try? String(contentsOf: u, encoding: .utf8) else { continue }
            let isZh = name.contains("zh")
            content.enumerateLines { line, _ in
                let parts = line.split(separator: " ", omittingEmptySubsequences: true)
                guard parts.count >= 2 else { return }
                let key = String(parts[0])
                let syms = parts.dropFirst().map { String($0) }
                if isZh { zhMap[key] = syms }
                else { enMap[key.lowercased()] = syms }
            }
        }
        guard !enMap.isEmpty || !zhMap.isEmpty else { return nil }
        self.init(tokens: tokMap, enLex: enMap, zhLex: zhMap, bml1: nil)
    }

    private func enEntry(_ lower: String) -> [String]? {
        if let b = bml1 {
            guard let ids = b.lookupEn(lower) else { return nil }
            return ids.compactMap { idToSym[$0] }
        }
        return enLex[lower]
    }

    static func speakerId(text: String, lang: String) -> Int {
        return (lang == "zh" || MTKokoroTextNormalizer.hasCJK(text)) ? 3 : 0
    }

    private func lookupEnglishWord(_ raw: String) -> (syms: [String], oov: Bool) {
        let lower = raw.lowercased()
        // Unstressed English article "a" (lowercase standalone) -> schwa
        if raw == "a" { return (["ə"], false) }
        if raw.count == 1, let ch = lower.first, let lp = MTKokoroFrontEnd.letterPron[ch] {
            return (lp, false)
        }
        if let hit = enEntry(lower) { return (hit, false) }

        // Possessive / contraction 's
        if lower.hasSuffix("'s") || lower.hasSuffix("’s") {
            let stem = String(lower.dropLast(2))
            if let hit = enEntry(stem) { return (appendS(hit, stem: stem), false) }
        }

        // Morphological inflection fallbacks (-es, -s, -ed, -ing, -ly, -er, -est)
        if lower.count > 4 && lower.hasSuffix("ies") {
            let stem = String(lower.dropLast(3)) + "y"
            if let hit = enEntry(stem) { return (hit + ["z"], false) }
        }
        if lower.count > 3 && lower.hasSuffix("es") {
            let stem1 = String(lower.dropLast(1))
            if let hit = enEntry(stem1) { return (appendS(hit, stem: stem1), false) }
            let stem2 = String(lower.dropLast(2))
            if let hit = enEntry(stem2) { return (appendS(hit, stem: stem2), false) }
        }
        if lower.count > 2 && lower.hasSuffix("s") {
            let stem = String(lower.dropLast(1))
            if let hit = enEntry(stem) { return (appendS(hit, stem: stem), false) }
        }
        if lower.count > 4 && lower.hasSuffix("ied") {
            let stem = String(lower.dropLast(3)) + "y"
            if let hit = enEntry(stem) { return (hit + ["d"], false) }
        }
        if lower.count > 3 && lower.hasSuffix("ed") {
            let stem1 = String(lower.dropLast(1))
            if let hit = enEntry(stem1) { return (appendEd(hit), false) }
            let stem2 = String(lower.dropLast(2))
            if let hit = enEntry(stem2) { return (appendEd(hit), false) }
            if stem2.count >= 3 && stem2.last == stem2.dropLast().last {
                let stem3 = String(stem2.dropLast())
                if let hit = enEntry(stem3) { return (appendEd(hit), false) }
            }
        }
        if lower.count > 4 && lower.hasSuffix("ing") {
            let stem = String(lower.dropLast(3))
            if let hit = enEntry(stem) { return (hit + ["ɪ", "ŋ"], false) }
            if let hit = enEntry(stem + "e") { return (hit + ["ɪ", "ŋ"], false) }
            if stem.count >= 3 && stem.last == stem.dropLast().last {
                if let hit = enEntry(String(stem.dropLast())) { return (hit + ["ɪ", "ŋ"], false) }
            }
        }
        if lower.count > 4 && lower.hasSuffix("ly") {
            let stem = String(lower.dropLast(2))
            if let hit = enEntry(stem) { return (hit + ["l", "i"], false) }
        }

        // 2-part compound split (e.g. silencedetect -> silence + detect, ffmpeg -> f f + mpeg)
        let chars = Array(lower)
        if chars.count >= 5 {
            for split in stride(from: chars.count - 2, through: 2, by: -1) {
                let left = String(chars[0..<split])
                let right = String(chars[split..<chars.count])
                if let lHit = enEntry(left), let rHit = enEntry(right) {
                    return (lHit + rHit, false)
                }
            }
        }

        // Known tech prefix fallback (ffmpeg -> f f mpeg)
        if lower == "ffmpeg" {
            let mpeg = enEntry("mpeg") ?? ["ˈ", "ɛ", "m", "p", "ɛ", "ɡ"]
            return (["ˈ", "ɛ", "f", "ˈ", "ɛ", "f"] + mpeg, false)
        }

        // Short ASCII token <= 5 chars -> spell letter-by-letter; longer unknown word -> OOV
        var spelled: [String] = []
        for ch in lower {
            if let lp = MTKokoroFrontEnd.letterPron[ch] {
                if !spelled.isEmpty { spelled.append(" ") }
                spelled.append(contentsOf: lp)
            }
        }
        return (spelled, chars.count > 4)
    }

    private func appendS(_ base: [String], stem: String) -> [String] {
        let last = base.last ?? ""
        if ["s", "z", "ʃ", "ʒ", "ʧ", "ʤ"].contains(last) { return base + ["ᵻ", "z"] }
        if ["p", "t", "k", "f", "θ"].contains(last) { return base + ["s"] }
        return base + ["z"]
    }

    private func appendEd(_ base: [String]) -> [String] {
        let last = base.last ?? ""
        if last == "t" || last == "d" { return base + ["ᵻ", "d"] }
        if ["p", "k", "f", "s", "ʃ", "ʧ", "θ"].contains(last) { return base + ["t"] }
        return base + ["d"]
    }

    private static func isCJK(_ ch: Character) -> Bool {
        guard let v = ch.unicodeScalars.first?.value else { return false }
        return (v >= 0x4E00 && v <= 0x9FFF) || (v >= 0x3400 && v <= 0x4DBF)
    }

    private static func isAsciiLetterOrApos(_ ch: Character) -> Bool {
        guard let v = ch.unicodeScalars.first?.value else { return false }
        return (v >= 0x41 && v <= 0x5A) || (v >= 0x61 && v <= 0x7A) || ch == "'" || ch == "’"
    }

    struct PhonemizeResult {
        let chunks: [[Int64]]
        let sid: Int
        let oovLatinWords: Int
        let totalLatinWords: Int
    }

    /// BEL-471 v2：用系统零体积 `NLTokenizer(unit: .word)` 对连续中文段落做词边界切分，
    /// 消除纯最长贪心匹配跨词误切多音字（如「并重新」被切为「并重(zhòng)+新」而非「并(bìng)+重新(chóng xīn)」）。
    static func tokenizeCJKWords(_ text: String) -> [String] {
        guard !text.isEmpty else { return [] }
#if canImport(NaturalLanguage)
        let tokenizer = NLTokenizer(unit: .word)
        tokenizer.string = text
        tokenizer.setLanguage(.simplifiedChinese)
        var words: [String] = []
        tokenizer.enumerateTokens(in: text.startIndex..<text.endIndex) { range, _ in
            let w = String(text[range])
            if !w.isEmpty { words.append(w) }
            return true
        }
        if !words.isEmpty { return words }
#endif
        return [text]
    }

    func phonemize(_ text: String, lang: String, maxTokens: Int = 450) -> PhonemizeResult {
        let isZh = (lang == "zh") || MTKokoroTextNormalizer.hasCJK(text)
        let sid = isZh ? 3 : 0
        let norm = MTKokoroTextNormalizer.normalize(text, isChinese: isZh)
        let chars = Array(norm)
        let n = chars.count
        let spaceId = tokens[" "] ?? 16

        // Sequence of (tokenIDs, isSentenceEnd, isClauseEnd)
        var pieces: [(ids: [Int64], sentEnd: Bool, clauseEnd: Bool)] = []
        var i = 0
        var oovLatin = 0
        var totalLatin = 0

        func mapSyms(_ syms: [String]) -> [Int64] {
            var out: [Int64] = []
            for sym in syms {
                if let id = tokens[sym] { out.append(id) }
                else {
                    for sc in sym.unicodeScalars {
                        if let id = tokens[String(sc)] { out.append(id) }
                    }
                }
            }
            return out
        }

        func lookupZhIds(_ w: String) -> [Int64]? {
            if let b = bml1 { return b.lookupZh(w) }
            if let syms = zhLex[w] { return mapSyms(syms) }
            return nil
        }

        while i < n {
            let ch = chars[i]
            if MTKokoroFrontEnd.isCJK(ch) {
                var j = i
                while j < n && MTKokoroFrontEnd.isCJK(chars[j]) { j += 1 }
                // BEL-471 v2：先经 Apple NaturalLanguage.NLTokenizer 做词切分，再逐词查词典；
                // 仅对未收录长词在词内回退最长匹配，杜绝跨词贪心把「并重新」误读为「并重+新」。
                let cjkRun = String(chars[i..<j])
                let cjkWords = MTKokoroFrontEnd.tokenizeCJKWords(cjkRun)
                for word in cjkWords {
                    if let exactIds = lookupZhIds(word) {
                        if !exactIds.isEmpty { pieces.append((exactIds, false, false)) }
                        continue
                    }
                    let wChars = Array(word)
                    let wn = wChars.count
                    var p = 0
                    while p < wn {
                        var matchedLen = 0
                        var matchedIds: [Int64]? = nil
                        let lim = min(maxZhLen, wn - p)
                        for l in stride(from: lim, through: 1, by: -1) {
                            let sub = String(wChars[p..<(p + l)])
                            if let ids = lookupZhIds(sub) {
                                matchedLen = l
                                matchedIds = ids
                                break
                            }
                        }
                        if let ids = matchedIds {
                            if !ids.isEmpty { pieces.append((ids, false, false)) }
                            p += matchedLen
                        } else {
                            p += 1
                        }
                    }
                }
                i = j
            } else if MTKokoroFrontEnd.isAsciiLetterOrApos(ch) && ch != "'" && ch != "’" {
                var j = i
                while j < n && MTKokoroFrontEnd.isAsciiLetterOrApos(chars[j]) { j += 1 }
                var word = String(chars[i..<j])
                while word.hasSuffix("'") || word.hasSuffix("’") { word.removeLast() }
                if !word.isEmpty {
                    totalLatin += 1
                    let res = lookupEnglishWord(word)
                    if res.oov { oovLatin += 1 }
                    let ids = mapSyms(res.syms)
                    if !ids.isEmpty { pieces.append((ids, false, false)) }
                }
                i = j
            } else {
                let mapped: String?
                var sentEnd = false
                var clauseEnd = false
                switch ch {
                case "。", ".": mapped = "."; sentEnd = true
                case "！", "!": mapped = "!"; sentEnd = true
                case "？", "?": mapped = "?"; sentEnd = true
                case "，", "、", ",": mapped = ","; clauseEnd = true
                case "；", ";": mapped = ";"; clauseEnd = true
                case "：", ":": mapped = ":"; clauseEnd = true
                case "—": mapped = "—"; clauseEnd = true
                case "…": mapped = "…"; sentEnd = true
                default: mapped = nil
                }
                if let mp = mapped, let pid = tokens[mp] {
                    pieces.append(([pid], sentEnd, clauseEnd))
                }
                i += 1
            }
        }

        // Pack into single-sentence chunks (never strand <40-token prefix!)
        var chunks: [[Int64]] = []
        var cur: [Int64] = []
        var lastBreakIdx: Int? = nil

        func flushCur() {
            guard !cur.isEmpty else { return }
            chunks.append([0] + cur + [0])
            cur.removeAll(keepingCapacity: true)
            lastBreakIdx = nil
        }

        for pc in pieces {
            let isPunct = pc.sentEnd || pc.clauseEnd
            let addSpace = !cur.isEmpty && !isPunct
            let needed = (addSpace ? 1 : 0) + pc.ids.count
            if !cur.isEmpty && cur.count + needed > maxTokens {
                if let brk = lastBreakIdx, brk >= 40 {
                    let head = Array(cur[..<brk])
                    let tail = Array(cur[brk...]).drop(while: { $0 == spaceId })
                    chunks.append([0] + head + [0])
                    cur = Array(tail)
                    lastBreakIdx = nil
                } else {
                    flushCur()
                }
            }
            if !cur.isEmpty && !isPunct { cur.append(spaceId) }
            cur.append(contentsOf: pc.ids)
            if (pc.sentEnd || pc.clauseEnd) && cur.count >= 40 {
                lastBreakIdx = cur.count
            }
        }
        flushCur()

        return PhonemizeResult(chunks: chunks, sid: sid, oovLatinWords: oovLatin, totalLatinWords: totalLatin)
    }
}

// MARK: - 4. Direct ONNX Runtime C API Session & TTS Manager

#if canImport(onnxruntime)

private final class MTOrtApiBox {
    static let shared: MTOrtApiBox? = MTOrtApiBox()
    let api: UnsafePointer<OrtApi>
    let env: OpaquePointer
    let memInfo: OpaquePointer

    private init?() {
        guard let base = OrtGetApiBase(),
              let getApi = base.pointee.GetApi,
              let apiPtr = getApi(UInt32(ORT_API_VERSION)) else { return nil }
        var envPtr: OpaquePointer? = nil
        if let st = apiPtr.pointee.CreateEnv?(ORT_LOGGING_LEVEL_WARNING, "mt_ort_tts", &envPtr) {
            apiPtr.pointee.ReleaseStatus?(st)
            return nil
        }
        guard let e = envPtr else { return nil }
        var memPtr: OpaquePointer? = nil
        if let st = apiPtr.pointee.CreateCpuMemoryInfo?(OrtArenaAllocator, OrtMemTypeDefault, &memPtr) {
            apiPtr.pointee.ReleaseStatus?(st)
            apiPtr.pointee.ReleaseEnv?(e)
            return nil
        }
        guard let m = memPtr else {
            apiPtr.pointee.ReleaseEnv?(e)
            return nil
        }
        self.api = apiPtr
        self.env = e
        self.memInfo = m
    }

    deinit {
        api.pointee.ReleaseMemoryInfo?(memInfo)
        api.pointee.ReleaseEnv?(env)
    }

    func check(_ st: OpaquePointer?) -> Bool {
        if let st {
            api.pointee.ReleaseStatus?(st)
            return false
        }
        return true
    }
}

private final class MTOrtSessionWrapper {
    let box: MTOrtApiBox
    let session: OpaquePointer
    let inputNames: [String]
    let outputNames: [String]

    init?(modelPath: String, intraThreads: Int32) {
        guard let box = MTOrtApiBox.shared else { return nil }
        let api = box.api.pointee
        var opts: OpaquePointer? = nil
        guard box.check(api.CreateSessionOptions?(&opts)), let o = opts else { return nil }
        defer { api.ReleaseSessionOptions?(o) }
        _ = box.check(api.SetIntraOpNumThreads?(o, intraThreads))
        _ = box.check(api.SetInterOpNumThreads?(o, 1))
        _ = box.check(api.SetSessionGraphOptimizationLevel?(o, ORT_ENABLE_ALL))

        var sess: OpaquePointer? = nil
        let ok = modelPath.withCString { cPath in
            box.check(api.CreateSession?(box.env, cPath, o, &sess))
        }
        guard ok, let s = sess else { return nil }

        var allocPtr: UnsafeMutablePointer<OrtAllocator>? = nil
        guard box.check(api.GetAllocatorWithDefaultOptions?(&allocPtr)), let alloc = allocPtr else {
            api.ReleaseSession?(s)
            return nil
        }

        var nIn: Int = 0
        var nOut: Int = 0
        _ = box.check(api.SessionGetInputCount?(s, &nIn))
        _ = box.check(api.SessionGetOutputCount?(s, &nOut))

        var ins: [String] = []
        for idx in 0..<nIn {
            var cname: UnsafeMutablePointer<CChar>? = nil
            if box.check(api.SessionGetInputName?(s, idx, alloc, &cname)), let cn = cname {
                ins.append(String(cString: cn))
                _ = box.check(api.AllocatorFree?(alloc, cn))
            }
        }
        var outs: [String] = []
        for idx in 0..<nOut {
            var cname: UnsafeMutablePointer<CChar>? = nil
            if box.check(api.SessionGetOutputName?(s, idx, alloc, &cname)), let cn = cname {
                outs.append(String(cString: cn))
                _ = box.check(api.AllocatorFree?(alloc, cn))
            }
        }
        guard !ins.isEmpty && !outs.isEmpty else {
            api.ReleaseSession?(s)
            return nil
        }
        self.box = box
        self.session = s
        self.inputNames = ins
        self.outputNames = outs
    }

    deinit {
        box.api.pointee.ReleaseSession?(session)
    }

    /// 通用推理：传入按 inputNames 对应的 Float32/Int64 张量描述，返回第 0 个 Float32 输出数组。
    func runParadee(ids: [Int64], speed: Float) -> [Float]? {
        let api = box.api.pointee
        var idsBuf = ids
        var speedVal = speed
        let idsShape: [Int64] = [1, Int64(idsBuf.count)]
        let speedShape: [Int64] = [1]

        var inValues: [OpaquePointer?] = []
        defer { for v in inValues { if let v { api.ReleaseValue?(v) } } }

        return idsBuf.withUnsafeMutableBytes { idsRaw in
            withUnsafeMutableBytes(of: &speedVal) { spRaw in
                for name in inputNames {
                    var val: OpaquePointer? = nil
                    let ok: Bool
                    if name == "input_ids" || name == "tokens" {
                        ok = idsShape.withUnsafeBufferPointer { sh in
                            box.check(api.CreateTensorWithDataAsOrtValue?(
                                box.memInfo, idsRaw.baseAddress, idsRaw.count,
                                sh.baseAddress, sh.count, ONNX_TENSOR_ELEMENT_DATA_TYPE_INT64, &val))
                        }
                    } else {
                        ok = speedShape.withUnsafeBufferPointer { sh in
                            box.check(api.CreateTensorWithDataAsOrtValue?(
                                box.memInfo, spRaw.baseAddress, spRaw.count,
                                sh.baseAddress, sh.count, ONNX_TENSOR_ELEMENT_DATA_TYPE_FLOAT, &val))
                        }
                    }
                    guard ok, let v = val else { return nil }
                    inValues.append(v)
                }
                return executeFloatOutput(inValues: inValues)
            }
        }
    }

    func runKokoro(tokens: [Int64], style: [Float], speed: Float) -> [Float]? {
        let api = box.api.pointee
        var tokBuf = tokens
        var styleBuf = style
        var speedVal = speed
        let tokShape: [Int64] = [1, Int64(tokBuf.count)]
        let styleShape: [Int64] = [1, Int64(styleBuf.count)]
        let speedShape: [Int64] = [1]

        var inValues: [OpaquePointer?] = []
        defer { for v in inValues { if let v { api.ReleaseValue?(v) } } }

        return tokBuf.withUnsafeMutableBytes { tokRaw in
            styleBuf.withUnsafeMutableBytes { stRaw in
                withUnsafeMutableBytes(of: &speedVal) { spRaw in
                    for name in inputNames {
                        var val: OpaquePointer? = nil
                        let ok: Bool
                        if name == "tokens" || name == "input_ids" {
                            ok = tokShape.withUnsafeBufferPointer { sh in
                                box.check(api.CreateTensorWithDataAsOrtValue?(
                                    box.memInfo, tokRaw.baseAddress, tokRaw.count,
                                    sh.baseAddress, sh.count, ONNX_TENSOR_ELEMENT_DATA_TYPE_INT64, &val))
                            }
                        } else if name == "style" {
                            ok = styleShape.withUnsafeBufferPointer { sh in
                                box.check(api.CreateTensorWithDataAsOrtValue?(
                                    box.memInfo, stRaw.baseAddress, stRaw.count,
                                    sh.baseAddress, sh.count, ONNX_TENSOR_ELEMENT_DATA_TYPE_FLOAT, &val))
                            }
                        } else {
                            ok = speedShape.withUnsafeBufferPointer { sh in
                                box.check(api.CreateTensorWithDataAsOrtValue?(
                                    box.memInfo, spRaw.baseAddress, spRaw.count,
                                    sh.baseAddress, sh.count, ONNX_TENSOR_ELEMENT_DATA_TYPE_FLOAT, &val))
                            }
                        }
                        guard ok, let v = val else { return nil }
                        inValues.append(v)
                    }
                    return executeFloatOutput(inValues: inValues)
                }
            }
        }
    }

    private func executeFloatOutput(inValues: [OpaquePointer?]) -> [Float]? {
        let api = box.api.pointee
        let inCStrs = inputNames.map { strdup($0) }
        let outCStrs = [strdup(outputNames[0])]
        defer {
            for p in inCStrs { free(p) }
            for p in outCStrs { free(p) }
        }
        var inNamePtrs: [UnsafePointer<CChar>?] = inCStrs.map { $0.map { UnsafePointer($0) } }
        var outNamePtrs: [UnsafePointer<CChar>?] = outCStrs.map { $0.map { UnsafePointer($0) } }
        var outValues: [OpaquePointer?] = [nil]
        defer { for v in outValues { if let v { api.ReleaseValue?(v) } } }

        let ok = inNamePtrs.withUnsafeMutableBufferPointer { inNamesBuf in
            inValues.withUnsafeBufferPointer { inValsBuf in
                outNamePtrs.withUnsafeMutableBufferPointer { outNamesBuf in
                    outValues.withUnsafeMutableBufferPointer { outValsBuf in
                        box.check(api.Run?(
                            session, nil,
                            inNamesBuf.baseAddress, inValsBuf.baseAddress, inValues.count,
                            outNamesBuf.baseAddress, 1, outValsBuf.baseAddress))
                    }
                }
            }
        }
        guard ok, let outVal = outValues[0] else { return nil }

        var info: OpaquePointer? = nil
        guard box.check(api.GetTensorTypeAndShape?(outVal, &info)), let shapeInfo = info else { return nil }
        defer { api.ReleaseTensorTypeAndShapeInfo?(shapeInfo) }

        var elemCount: Int = 0
        guard box.check(api.GetTensorShapeElementCount?(shapeInfo, &elemCount)), elemCount > 0 else { return nil }

        var dataPtr: UnsafeMutableRawPointer? = nil
        guard box.check(api.GetTensorMutableData?(outVal, &dataPtr)), let raw = dataPtr else { return nil }
        let fPtr = raw.bindMemory(to: Float.self, capacity: elemCount)
        return Array(UnsafeBufferPointer(start: fPtr, count: elemCount))
    }
}

final class MTOrtTtsManager {
    static let shared = MTOrtTtsManager()

    private struct ParadeeState {
        let dirPath: String
        let session: MTOrtSessionWrapper
        let g2p: MTThaiG2P
    }
    private struct KokoroState {
        let dirPath: String
        let session: MTOrtSessionWrapper
        let frontend: MTKokoroFrontEnd
        let voicesData: Data   // [103, 510, 256] float32
    }

    private let lock = NSLock()
    private var paradee: ParadeeState?
    private var kokoro: KokoroState?

    private init() {
#if os(iOS)
        NotificationCenter.default.addObserver(
            forName: UIApplication.didReceiveMemoryWarningNotification,
            object: nil,
            queue: nil
        ) { [weak self] _ in
            self?.unloadAll()
        }
#endif
    }

    func unloadKokoro() {
        lock.lock()
        kokoro = nil
        lock.unlock()
    }

    func unloadAll() {
        lock.lock()
        kokoro = nil
        paradee = nil
        lock.unlock()
    }

    /// 直推 Paradee 泰语（24 kHz，< 30 MB 峰值内存）。
    /// 检测 ONNX INT8 声码器在极短句上偶发的 NaN / ±inf / 直流满幅啸叫（0 dBFS rail）。
    /// 正常人声 DC offset < 0.025、削顶占比 < 0.01；满幅直流爆音 DC ≥ 0.44、削顶 > 0.50。
    static func isCorruptedPcm(_ samples: [Float]) -> Bool {
        guard !samples.isEmpty else { return true }
        var sum: Double = 0
        var clipped = 0
        for s in samples {
            if !s.isFinite { return true }
            sum += Double(s)
            if abs(s) >= 0.995 { clipped += 1 }
        }
        if abs(sum / Double(samples.count)) > 0.20 { return true }
        if Double(clipped) / Double(samples.count) > 0.15 { return true }
        return false
    }

    func synthesizeParadee(
        dir: URL, modelFile: String, configFile: String, lexiconFile: String,
        text: String, speed: Float,
        isCancelled: () -> Bool,
        onChunk: ([Float]) -> Void
    ) -> Bool {
        let state: ParadeeState
        lock.lock()
        if let cur = paradee, cur.dirPath == dir.path {
            state = cur
            lock.unlock()
        } else {
            lock.unlock()
            let lexPath = lexiconFile.isEmpty ? "thai-lexicon.tsv" : lexiconFile
            let cfgPath = configFile.isEmpty ? "config.json" : configFile
            guard let g2p = MTThaiG2P(
                lexiconURL: dir.appendingPathComponent(lexPath),
                configURL: dir.appendingPathComponent(cfgPath)
            ),
            let sess = MTOrtSessionWrapper(modelPath: dir.appendingPathComponent(modelFile).path, intraThreads: 1) else {
                return false
            }
            let created = ParadeeState(dirPath: dir.path, session: sess, g2p: g2p)
            lock.lock()
            paradee = created
            lock.unlock()
            state = created
        }

        let chunks = state.g2p.tokenize(text)
        guard !chunks.isEmpty else { return true }
        let clampedSpeed = max(0.5, min(2.0, speed))
        var emittedAny = false
        for ids in chunks {
            if isCancelled() { return true }
            guard let samples = state.session.runParadee(ids: ids, speed: clampedSpeed),
                  !samples.isEmpty,
                  !MTOrtTtsManager.isCorruptedPcm(samples) else {
                return emittedAny
            }
            emittedAny = true
            onChunk(samples)
        }
        return emittedAny
    }

    /// 释放指定模型目录已驻留的 ONNX Runtime 会话（BEL-471 v2 卸载包时立即归还内存）。
    func evict(dirPath: String) {
        lock.lock()
        if paradee?.dirPath == dirPath { paradee = nil }
        if kokoro?.dirPath == dirPath { kokoro = nil }
        lock.unlock()
    }

    enum KokoroDirectOutcome {
        case ok(samples: Int)
        case fallbackToSherpa
        case failed
    }

    /// 直推单句 Kokoro-zh-en（24 kHz，复用既有 kokoro-zh-en.zip，满足 SYS-4 单实例驻留）。
    func synthesizeKokoro(
        dir: URL, modelFile: String, tokensFile: String, voicesFile: String, lexiconFiles: String,
        lang: String, text: String, speed: Float,
        isCancelled: () -> Bool,
        onChunk: ([Float]) -> Void
    ) -> KokoroDirectOutcome {
        let state: KokoroState
        lock.lock()
        if let cur = kokoro, cur.dirPath == dir.path {
            state = cur
            lock.unlock()
        } else {
            lock.unlock()
            guard let fe = MTKokoroFrontEnd(dir: dir, tokensFile: tokensFile, lexiconFiles: lexiconFiles),
                  let vData = try? Data(contentsOf: dir.appendingPathComponent(voicesFile), options: .mappedIfSafe),
                  vData.count >= 4 * 510 * 256 * 4,
                  let sess = MTOrtSessionWrapper(modelPath: dir.appendingPathComponent(modelFile).path, intraThreads: 2) else {
                return .fallbackToSherpa
            }
            let created = KokoroState(dirPath: dir.path, session: sess, frontend: fe, voicesData: vData)
            lock.lock()
            kokoro = created
            lock.unlock()
            state = created
        }

        let res = state.frontend.phonemize(text, lang: lang)
        // 纯英文长句若有较多生僻专名不在 178k 词典内，仅在旧包带 espeak-ng-data 时回落 SherpaOnnx；
        // K4b 精简包（bml1 != nil）已移除 espeak-ng-data/dict，直接用形态屈折与拼读回退完成直推。
        if state.frontend.bml1 == nil && res.sid == 0 && res.oovLatinWords >= 2 && res.oovLatinWords * 3 >= max(res.totalLatinWords, 1) {
            return .fallbackToSherpa
        }
        guard !res.chunks.isEmpty else { return .ok(samples: 0) }

        let clampedSpeed = max(0.5, min(2.0, speed))
        // Kokoro INT8 声码器在极短词（如中文「你好。」「好的。」、英文 4-phoneme 词）下
        // 主声线偶发 +1.0 直流爆音；命中 isCorruptedPcm 时透明换用同语种稳定声线重试。
        // 兼容 K4b 7 声线 voices_7spk.bin（槽位 0..6 映射 [0,1,2,3,45,46,48]）与旧版 103 声线 voices.bin。
        let numVoices = state.voicesData.count / (510 * 256 * MemoryLayout<Float>.size)
        let candidateSids: [Int] = (res.sid == 3) ? (numVoices >= 49 ? [3, 45, 46, 48] : [3, 4, 5, 6]) : [0, 2, 1]
        var totalSamples = 0
        for ids in res.chunks {
            if isCancelled() { return .ok(samples: totalSamples) }
            let styleIdx = min(509, max(0, ids.count - 2))
            var cleanSamples: [Float]? = nil
            for sid in candidateSids {
                if isCancelled() { return .ok(samples: totalSamples) }
                let byteOffset = (sid * 510 + styleIdx) * 256 * MemoryLayout<Float>.size
                guard byteOffset + 256 * MemoryLayout<Float>.size <= state.voicesData.count else { continue }
                let style: [Float] = state.voicesData.withUnsafeBytes { raw in
                    let ptr = raw.baseAddress!.advanced(by: byteOffset).assumingMemoryBound(to: Float.self)
                    return Array(UnsafeBufferPointer(start: ptr, count: 256))
                }
                if let samples = state.session.runKokoro(tokens: ids, style: style, speed: clampedSpeed),
                   !samples.isEmpty,
                   !MTOrtTtsManager.isCorruptedPcm(samples) {
                    cleanSamples = samples
                    break
                }
            }
            guard let samples = cleanSamples else {
                return totalSamples > 0 ? .ok(samples: totalSamples) : .fallbackToSherpa
            }
            totalSamples += samples.count
            onChunk(samples)
        }
        return .ok(samples: totalSamples)
    }
}

#endif
