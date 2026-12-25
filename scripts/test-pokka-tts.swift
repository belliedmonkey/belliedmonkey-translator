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

        // 11. BEL-538 Layer 1：无句末标点自动补句号（含引号/括号边界、阿语问号与全语种幂等）
        expectEq(MTPokkaTextNormalizer.normalize("hi", lang: "en"), "hi.", "en bare short word must append '.'")
        expectEq(MTPokkaTextNormalizer.normalize("east", lang: "en"), "east.", "en bare word must append '.'")
        expectEq(MTPokkaTextNormalizer.normalize("Hello (world)", lang: "en"), "Hello (world).", "trailing paren without terminal punct must append '.'")
        expectEq(MTPokkaTextNormalizer.normalize("He said \"hi.\"", lang: "en"), "He said \"hi.\"", "terminal punct inside quotes must not double")
        expectEq(MTPokkaTextNormalizer.normalize("走", lang: "zh"), "走。", "zh bare char must append '。'")
        expectEq(MTPokkaTextNormalizer.normalize("你好", lang: "zh"), "你好。", "zh bare word must append '。'")
        expectEq(MTPokkaTextNormalizer.normalize("他说「你好。」", lang: "zh"), "他说「你好。」", "zh terminal punct inside CJK quotes must not double")
        expectEq(MTPokkaTextNormalizer.normalize("こんにちは", lang: "ja"), "こんにちは", "ja bare greeting must NOT append synthetic '。' (encode_japanese <ja:/> boundary)")
        expectEq(MTPokkaTextNormalizer.normalize("네", lang: "ko"), "네.", "ko bare word must append '.'")
        expectEq(MTPokkaTextNormalizer.normalize("oui", lang: "fr"), "oui.", "fr bare word must append '.'")
        expectEq(MTPokkaTextNormalizer.normalize("مرحبا؟", lang: "ar"), "مرحبا؟", "ar question mark must not append extra '.'")
        expectEq(MTPokkaTextNormalizer.ensureTerminalPunctuation("hi.", lang: "en"), "hi.", "ensureTerminalPunctuation must be idempotent")

        // 12. BEL-538 Layer 2 激活判据：仅孤立短词触发，正常长句/多子句绝不误伤
        let shouldActivate: [(String, String)] = [
            ("hi.", "en"), ("east.", "en"), ("Pooh.", "en"), ("Henny.", "en"),
            ("entrepreneur.", "en"), ("ubiquitous.", "en"), ("ice cream.", "en"),
            ("走。", "zh"), ("你好。", "zh"), ("银行。", "zh"), ("人工智能。", "zh"),
            ("こんにちは。", "ja"), ("はい。", "ja"), ("네.", "ko"), ("안녕하세요.", "ko"),
            ("oui.", "fr"), ("eau.", "fr"), ("ja.", "de"), ("gut.", "de"),
        ]
        for (txt, lang) in shouldActivate {
            expect(MTPokkaTextNormalizer.isShortIsolatedUtterance(txt, lang: lang),
                   "Expected short isolated utterance guard ON for \(lang): \(txt)")
        }
        let mustNotActivate: [(String, String)] = [
            ("Hello, how are you today?", "en"),
            ("Please update the WebSocket heartbeat timeout from 15 seconds to 30 seconds.", "en"),
            ("Wait, really?", "en"),
            ("Hi. Bye.", "en"),
            ("这是一段正常的中文翻译句子。", "zh"),
            ("你好，世界。", "zh"),
            ("internationalization.", "en"),
            ("   ", "en"),
        ]
        for (txt, lang) in mustNotActivate {
            expect(!MTPokkaTextNormalizer.isShortIsolatedUtterance(txt, lang: lang),
                   "Expected short isolated utterance guard OFF for \(lang): \(txt)")
        }

        // 13. BEL-538 Layer 2 流式静音截断状态机：前导静音忽略、话后 220 ms 精确子帧截断 + 淡出 + 丢弃幻觉续说
        do {
            let guardObj = MTPokkaShortWordSilenceGuard()
            // 构造 24 kHz 合成波形：80 ms 前导静音 + 300 ms 正常语音(0.2) + 400 ms 静音 + 500 ms 幻觉续说(0.25)
            var pcm: [Float] = []
            pcm.append(contentsOf: [Float](repeating: 0.0, count: 1_920))     // 0..80 ms leading silence
            pcm.append(contentsOf: [Float](repeating: 0.2, count: 7_200))     // 80..380 ms target word
            pcm.append(contentsOf: [Float](repeating: 0.001, count: 9_600))   // 380..780 ms post-speech pause
            pcm.append(contentsOf: [Float](repeating: 0.25, count: 12_000))   // 780..1280 ms hallucinated babble

            var emitted: [Float] = []
            let chunkSize = 3_840 // 160 ms (= PokkaCore chunk_frames=2)
            var pos = 0
            while pos < pcm.count {
                let end = min(pos + chunkSize, pcm.count)
                let slice = Array(pcm[pos..<end])
                slice.withUnsafeBufferPointer { bp in
                    if let base = bp.baseAddress {
                        guardObj.filterChunk(base, count: slice.count) { outPtr, outLen in
                            emitted.append(contentsOf: UnsafeBufferPointer(start: outPtr, count: outLen))
                        }
                    }
                }
                pos = end
            }
            expect(guardObj.isCut && guardObj.cutReason == .postSpeechSilence,
                   "Silence guard must trigger .postSpeechSilence, got isCut=\(guardObj.isCut) reason=\(guardObj.cutReason)")
            // 预期在 80 ms + 300 ms + 220 ms = 600 ms（14,400 样本）处精确截断，绝不泄漏 780 ms 后的 0.25 幻觉段
            expect(emitted.count == 14_400, "Expected exact cutoff at 14400 samples (600ms), got \(emitted.count)")
            expect(emitted.last == 0.0, "Fade-out tail must end smoothly at 0.0, got \(emitted.last ?? -1)")
            expect(emitted.suffix(480).allSatisfy { abs($0) < 0.01 }, "Zero hallucinated babble samples may leak after cutoff")
        }

        // 14. BEL-538 Layer 2 边界保护：词内短停顿（160 ms < 220 ms）绝不误切 + 连续无静音跑飞受硬上限兜底
        do {
            // 词内 160 ms 停顿（如长词多音节清辅音间隙）：不得触发截断
            let guardIntact = MTPokkaShortWordSilenceGuard()
            var wordPcm: [Float] = []
            wordPcm.append(contentsOf: [Float](repeating: 0.18, count: 4_800)) // 200 ms syllable 1
            wordPcm.append(contentsOf: [Float](repeating: 0.0, count: 3_840))  // 160 ms < 220 ms gap
            wordPcm.append(contentsOf: [Float](repeating: 0.18, count: 4_800)) // 200 ms syllable 2
            var outCount = 0
            wordPcm.withUnsafeBufferPointer { bp in
                if let base = bp.baseAddress {
                    guardIntact.filterChunk(base, count: wordPcm.count) { _, n in outCount += n }
                }
            }
            expect(!guardIntact.isCut && outCount == wordPcm.count,
                   "160 ms internal gap must NOT prematurely cut a word, isCut=\(guardIntact.isCut) out=\(outCount)")

            // 连续无静音跑飞（3.0s 持续有声）：硬上限 1.8s（43,200 样本）平滑截断
            let guardCap = MTPokkaShortWordSilenceGuard(hardCapSamples: MTPokkaShortWordSilenceGuard.defaultSingleWordCapSamples)
            let runaway = [Float](repeating: 0.2, count: 72_000)
            var capOut: [Float] = []
            runaway.withUnsafeBufferPointer { bp in
                if let base = bp.baseAddress {
                    guardCap.filterChunk(base, count: runaway.count) { p, n in
                        capOut.append(contentsOf: UnsafeBufferPointer(start: p, count: n))
                    }
                }
            }
            expect(guardCap.isCut && guardCap.cutReason == .hardCap && capOut.count == 43_200,
                   "Continuous runaway must stop at hardCap (43200), got cut=\(guardCap.isCut) reason=\(guardCap.cutReason) n=\(capOut.count)")
            expect(capOut.last == 0.0, "Hard-cap fade-out must end at 0.0, got \(capOut.last ?? -1)")
        }

        // 15. 显式卸载安全（含 malloc_zone_pressure_relief）
        MTPokkaTtsManager.shared.unload()

        print("OK: all BEL-505/BEL-520/BEL-538 Pokka TTS native unit tests passed (15/15)")
    }
}
