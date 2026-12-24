// scripts/test-pokka-tts.swift — BEL-505 Phase 2 原生单元测试（与 asr-routing.swift + pokka-tts.swift 同编）
// 用法：swiftc -warnings-as-errors app/native/asr-routing.swift app/native/pokka-tts.swift scripts/test-pokka-tts.swift -o /tmp/test-pokka-tts && /tmp/test-pokka-tts

import Foundation

func expect(_ cond: Bool, _ msg: String) {
    if !cond {
        fputs("FAIL: \(msg)\n", stderr)
        exit(1)
    }
}

func expectEq(_ got: String, _ want: String, _ msg: String) {
    if got != want {
        fputs("FAIL: \(msg)\n  got:  \(got)\n  want: \(want)\n", stderr)
        exit(1)
    }
}

@main
struct TestPokkaTts {
    static func main() {
        // 1. 中文科学上标展开（10⁻¹²）
        let zhSup = MTPokkaTextNormalizer.normalize("精度达10⁻¹²，误差低于0.05%", lang: "zh")
        expect(zhSup.contains("十的负十二次方"), "zh 10^-12 must expand to 十的负十二次方, got: \(zhSup)")

        // 2. 罗马数字展开（盲听 P08 实抓：Basel III），同时绝不误伤英文代词 I
        let mixRoman = MTPokkaTextNormalizer.normalize("请把 Basel III 和 Phase II 发给团队", lang: "zh")
        expect(mixRoman.contains("Basel three") && mixRoman.contains("Phase two"), "Roman numerals must expand, got: \(mixRoman)")
        let enPronoun = MTPokkaTextNormalizer.normalize("I think I will upgrade to Version IV.", lang: "en")
        expect(enPronoun == "I think I will upgrade to Version four.", "English pronoun I must stay intact, got: \(enPronoun)")

        // 3. 意 / 俄（含前置格年份）/ 阿 离线数字与百分比展开（pokka-core 1.0.5 仍未覆盖）；
        //    同时校验 en/fr/es/pt/de 难句结构化标记原样透传给上游 Rust 1.0.5，避免双重展开或破坏千分位/日期。
        let itOut = MTPokkaTextNormalizer.normalize("Nel 2026 il sistema riduce la latenza del 50% a 90 km/h.", lang: "it")
        expect(itOut.contains("duemilaventisei") && itOut.contains("cinquanta per cento") && itOut.contains("km/h"), "Italian TN failed: \(itOut)")

        let ruOut = MTPokkaTextNormalizer.normalize("В 2026 году скорость выросла на 40% (120 km/h).", lang: "ru")
        expect(ruOut.contains("две тысячи двадцать шестом году") && ruOut.contains("сорок процентов") && ruOut.contains("km/h"), "Russian prepositional year TN failed: \(ruOut)")

        let arOut = MTPokkaTextNormalizer.normalize("ارتفعت الكفاءة بنسبة 35% في عام 2026.", lang: "ar")
        expect(arOut.contains("خمسة وثلاثون بالمئة") && arOut.contains("ألفان وستة وعشرون"), "Arabic TN failed: \(arOut)")

        let ptPassthrough = "O total é de R$ 1.234,56 em 14/03/2026 às 10:00 (v2.4.1, 33%)."
        expectEq(MTPokkaTextNormalizer.normalize(ptPassthrough, lang: "pt"), ptPassthrough,
                 "Portuguese structured text must pass through to pokka-core 1.0.5 untouched")
        let frPassthrough = "La commande 48213907 coûte 12,50 € le 14/03 à -3,5 °C (15 m²)."
        expectEq(MTPokkaTextNormalizer.normalize(frPassthrough, lang: "fr"), frPassthrough,
                 "French structured text (incl. m²) must pass through to pokka-core 1.0.5 untouched")
        let esPassthrough = "El pedido 48213907 vale 1.234,56 € el 14/03 (v3.10, 15 %)."
        expectEq(MTPokkaTextNormalizer.normalize(esPassthrough, lang: "es"), esPassthrough,
                 "Spanish structured text must pass through to pokka-core 1.0.5 untouched")
        let dePassthrough = "Bestellung 48213907 am 14.03. für 1.234,56 € (+49 30 79460018)."
        expectEq(MTPokkaTextNormalizer.normalize(dePassthrough, lang: "de"), dePassthrough,
                 "German structured text must pass through to pokka-core 1.0.5 untouched")

        // 4. 规则 17(d) 中英混排整句直喂不变量（绝不按脚本边界拆出短词 PR / v3）
        let mixedSent = "请把 WebSocket 的 heartbeat 超时时间从 15 秒调整到 30 秒，并重新跑一次 CI 流水线。"
        let segs = MTPokkaTextNormalizer.splitSafeParagraphs(mixedSent)
        expect(segs.count == 1 && segs[0] == mixedSent, "Mixed sentence must NOT be split at script boundaries: \(segs)")

        // 长段落仅在句末标点切分，且满足最小块下限
        let longPara = String(repeating: "这是一段用来验证长段落安全切分的测试句子，包含 API 与 v3 标记。", count: 8)
        let longSegs = MTPokkaTextNormalizer.splitSafeParagraphs(longPara, maxChars: 120, minChunkChars: 18)
        expect(longSegs.count >= 2, "Long paragraph should split at sentence terminals")
        expect(longSegs.allSatisfy { $0.count >= 18 }, "Every split chunk must meet minChunkChars floor: \(longSegs)")

        // 5. 规则 17(c) CC BY-SA 许可红线守卫
        expect(!MTPokkaLicenseGuard.isPermissivePackAllowed("stress-ru.ucd"), "Must block CC BY-SA stress-ru")
        expect(!MTPokkaLicenseGuard.isPermissivePackAllowed("stress-uk.ucd"), "Must block CC BY-SA stress-uk")
        expect(!MTPokkaLicenseGuard.isPermissivePackAllowed("wikipron-fr.ucd"), "Must block CC BY-SA wikipron-*")
        expect(!MTPokkaLicenseGuard.isPermissivePackAllowed("xlit-ar.ucd"), "Must block CC BY-SA xlit-*")
        expect(MTPokkaLicenseGuard.isPermissivePackAllowed("ja.ucd"), "Must allow BSD-3 ja.ucd")
        expect(MTPokkaLicenseGuard.isPermissivePackAllowed("en-us.ucd"), "Must allow Apache-2.0 en-us.ucd")

        // 6. 规则 17(b) 泰语硬禁止走 Pokka（必须留在 Paradee-Thai）
        let tmpDir = URL(fileURLWithPath: NSTemporaryDirectory()).appendingPathComponent("pokka-test-\(UUID().uuidString)")
        let thOutcome = MTPokkaTtsManager.shared.synthesize(dir: tmpDir, lang: "th", text: "199 บาท", isCancelled: { false }) { _, _ in }
        expect(thOutcome == .unsupportedLang, "Thai must be hard-refused by Pokka (reserved for Paradee-Thai)")

        // 7. 规则 17(c) 日语缺少按需 8.1 MB ja.ucd 时返回 .missingJaDict
        let jaOutcome = MTPokkaTtsManager.shared.synthesize(dir: tmpDir, lang: "ja", text: "こんにちは", isCancelled: { false }) { _, _ in }
        expect(jaOutcome == .missingJaDict, "Japanese without ja.ucd must return .missingJaDict")

        // 8. 日语 <ja:...> 假名音素序列转换（防止 raw UTF-8 汉字直喂触发 10s+ 乱读）
        let jaToks1 = MTPokkaTextNormalizer.japaneseReadingTokens("こんにちは、世界。")
        expect(jaToks1.contains("<ja:コ>") && jaToks1.contains("<ja:ワ>") && jaToks1.contains("<ja:セ>") && jaToks1.contains("<ja:カ>") && jaToks1.contains("<ja:イ>"),
               "Japanese reading tokens failed for greeting+kanji: \(jaToks1)")
        let jaToks2 = MTPokkaTextNormalizer.japaneseReadingTokens("今日はいい天気ですね。")
        expect(jaToks2.contains("<ja:キ>") && jaToks2.contains("<ja:テ>") && jaToks2.contains("<ja:ン>"),
               "Japanese reading tokens failed for particle+kanji: \(jaToks2)")

        // 9. Stage-B 音画实录实抓修复：中文混排拉丁词后紧跟整数（React 19 -> React 十九）
        let zhMixNum = MTPokkaTextNormalizer.normalize("中英混排测试：React 19 发布了，精度达到 10⁻¹²。", lang: "zh")
        expect(zhMixNum.contains("React 十九") && zhMixNum.contains("十的负十二次方"),
               "zh mixed Latin+integer must expand cleanly, got: \(zhMixNum)")

        // 10. 全语种幂等性守卫（确保二次调用零双重展开）
        let idempotencySamples: [(String, String)] = [
            ("zh", "中英混排测试：React 19 与 Basel III 发布，精度达 10⁻¹²，误差 0.05%，2026-12-24。"),
            ("en", "Version IV runs at 10⁻³ latency on 14/03/2026 for $1,234.56 (15% off, 12 m²)."),
            ("fr", "La commande 48213907 coûte 12,50 € le 14/03 à -3,5 °C (15 m/s²)."),
            ("es", "El total asciende a 1.234,56 € el 14/03/2026 (n.º 1, 3.er intento)."),
            ("pt", "O total é R$ 4.999,50 em 01/01/2027 com 33% e 100º cliente."),
            ("de", "Tel. +49 30 79460018, Preis 1.234,56 €, Version 2.4.1 am 14.03."),
            ("it", "Nel 2026 lo sconto sale al 12,5% a 90 km/h con 3 articoli."),
            ("ru", "В 2026 году скорость выросла на 40% (120 km/h, 3 обновления)."),
            ("ar", "ارتفعت الكفاءة بنسبة 35% في عام 2026 مع 4 ميزات."),
            ("yue", "請把 Phase II 同 10⁻⁶ 誤差發畀團隊，HK$198。"),
        ]
        for (lang, sample) in idempotencySamples {
            let once = MTPokkaTextNormalizer.normalize(sample, lang: lang)
            let twice = MTPokkaTextNormalizer.normalize(once, lang: lang)
            expectEq(twice, once, "normalize must be idempotent for lang=\(lang)")
        }

        // 11. 显式卸载安全（含 malloc_zone_pressure_relief）
        MTPokkaTtsManager.shared.unload()

        print("OK: all BEL-505/BEL-520 Pokka TTS native unit tests passed (11/11)")
    }
}
