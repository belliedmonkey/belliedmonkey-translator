// scripts/test-asr-routing.swift — BEL-449 / BEL-451 硬件分档、66 语对分包路由与滚动草稿防抖单测。
// 编译运行：swiftc -warnings-as-errors app/native/asr-routing.swift scripts/test-asr-routing.swift -o "$TMPDIR/mt-asr-routing" && "$TMPDIR/mt-asr-routing"
import Foundation

var failures = 0
func check(_ ok: Bool, _ msg: String) {
    if !ok {
        failures += 1
        FileHandle.standardError.write(("FAIL: " + msg + "\n").data(using: .utf8)!)
    }
}

@main
struct AsrRoutingTests {
    static func main() {
        let GB: UInt64 = 1_073_741_824

        // 1) 硬件分档：绝不硬编码机型名，只按平台 + 物理内存 + 架构
        let iphone13 = MTHardwareCaps.resolve(platform: "ios", ramBytes: 4 * GB, isAppleSilicon: true)
        check(iphone13.tier == .legacy && iphone13.ramGB == 4, "4GB iOS 应为 legacy")
        // iPhone 14 Pro 实际物理上报常为 ~5.6-5.9 GB，须四舍五入进 standard (6 GB)
        let iphone14Pro = MTHardwareCaps.resolve(platform: "ios", ramBytes: UInt64(5.7 * Double(GB)), isAppleSilicon: true)
        check(iphone14Pro.tier == .standard && iphone14Pro.ramGB == 6, "5.7GB iPhone 14 Pro 应归 standard")
        let iphone15Pro = MTHardwareCaps.resolve(platform: "ios", ramBytes: 8 * GB, isAppleSilicon: true)
        check(iphone15Pro.tier == .highSpec && iphone15Pro.ramGB == 8, "8GB iOS 应为 high_spec")
        let ipadPro16 = MTHardwareCaps.resolve(platform: "ipados", ramBytes: 16 * GB, isAppleSilicon: true)
        check(ipadPro16.tier == .desktopPro, "16GB iPad Pro 应为 desktop_pro")
        let macM2 = MTHardwareCaps.resolve(platform: "macos", ramBytes: 16 * GB, isAppleSilicon: true)
        check(macM2.tier == .desktopPro, "Apple Silicon Mac 应为 desktop_pro")
        let macDict = macM2.toDictionary(availableDiskBytes: 20_000_000_000)
        check((macDict["supportsFlagshipPack"] as? Bool) == true, "Mac 应开放旗舰档")
        check((iphone14Pro.toDictionary()["supportsFlagshipPack"] as? Bool) == false, "6GB iPhone 不应开放 Mac 旗舰档")

        // 2) 全 12 语 66 语对路由完整性
        let all12 = ["zh-CN", "en-US", "ja-JP", "ko-KR", "th-TH", "ar-SA", "ru-RU", "fr-FR", "de-DE", "es-ES", "pt-BR", "it-IT"]
        var pairCount = 0
        for i in 0..<all12.count {
            for j in (i + 1)..<all12.count {
                pairCount += 1
                let plan = MTAsrRouter.route(locales: [all12[i], all12[j]])
                let b1 = MTAsrRouter.baseCode(all12[i]), b2 = MTAsrRouter.baseCode(all12[j])
                let bothPackA = MTAsrRouter.packALangs.contains(b1) && MTAsrRouter.packALangs.contains(b2)
                if bothPackA {
                    check(plan.pack == .packASenseVoice && plan.engineLang == "auto" && plan.isFastRolling,
                          "纯 Pack A 语对 \(b1)-\(b2) 应走 SenseVoice auto")
                } else {
                    check(plan.pack == .packBWhisper && plan.engineLang == "" && !plan.isFastRolling,
                          "含 8 语语对 \(b1)-\(b2) 应单驻留走 Whisper 12-lang")
                }
            }
        }
        check(pairCount == 66, "应覆盖全部 66 个无序语对，实际 \(pairCount)")

        // 3) 单语实时字幕模式应锁定具体语种
        let subZh = MTAsrRouter.route(locales: ["zh-CN"])
        check(subZh.pack == .packASenseVoice && subZh.engineLang == "zh", "单语中文应锁定 zh")
        let subTh = MTAsrRouter.route(locales: ["th-TH"])
        check(subTh.pack == .packBWhisper && subTh.engineLang == "th", "单语泰语应锁定 th")

        // 4) 欧语大包与 Mac 旗舰大包路由（BEL-452 / BEL-453 实测硬件档裁定）
        let euAutoHighSpec = MTAsrRouter.route(
            locales: ["en-US", "fr-FR"],
            tier: .highSpec,
            preferredPack: nil,
            installedPacks: [.packASenseVoice, .packBWhisper, .euParakeet]
        )
        check(euAutoHighSpec.pack == .euParakeet && euAutoHighSpec.isFastRolling, "8GB+ 装了欧语大包时 en↔fr 自动优先走 Parakeet TDT")

        let euBlockedOn6GB = MTAsrRouter.route(
            locales: ["en-US", "fr-FR"],
            tier: .standard,
            preferredPack: .euParakeet,
            installedPacks: [.packASenseVoice, .packBWhisper, .euParakeet]
        )
        check(euBlockedOn6GB.pack == .packBWhisper, "6GB standard 默认不激活 1.18GB Parakeet（保护 jetsam 缓冲）")

        let qwenOk = MTAsrRouter.route(
            locales: ["zh-CN", "en-US"],
            tier: .desktopPro,
            preferredPack: .flagshipQwen3,
            installedPacks: [.packASenseVoice, .packBWhisper, .flagshipQwen3]
        )
        check(qwenOk.pack == .flagshipQwen3, "Mac 选 Qwen3 处理 zh↔en 应生效")

        // BEL-453 Apple Silicon SherpaOnnxC 1.13.8 实测：Qwen3-ASR 0.6B 泰语 CER 2.8% / 0 复读循环
        let qwenThaiAllowedOnMac = MTAsrRouter.route(
            locales: ["th-TH", "zh-CN"],
            tier: .desktopPro,
            preferredPack: .flagshipQwen3,
            installedPacks: [.packASenseVoice, .packBWhisper, .flagshipQwen3]
        )
        check(qwenThaiAllowedOnMac.pack == .flagshipQwen3, "BEL-453 实测 Qwen3 0.6B 泰语 0 循环，Mac 旗舰档应放行全 12 语")

        let qwenBlockedOnPhone = MTAsrRouter.route(
            locales: ["fr-FR", "zh-CN"],
            tier: .highSpec,
            preferredPack: .flagshipQwen3,
            installedPacks: [.packASenseVoice, .packBWhisper, .flagshipQwen3]
        )
        check(qwenBlockedOnPhone.pack == .packBWhisper, "8GB iPhone 不应路由到 desktop_pro 旗舰 Qwen3（1.7–2.0 GB footprint）")

        // 5) CJK SentencePiece 空格清洗（保留英文/韩文词间空格）
        check(MTAsrRouter.cleanCjkSpaces("おはよう ござ、います、今日 の 会議は", lang: "ja") == "おはようござ、います、今日の会議は",
              "日语假名/汉字间多余空格应被清洗")
        check(MTAsrRouter.cleanCjkSpaces("안녕 세요 오늘 회의는", lang: "ko") == "안녕 세요 오늘 회의는",
              "韩语词间空格必须保留")
        check(MTAsrRouter.cleanCjkSpaces("We ship next Tuesday", lang: "en") == "We ship next Tuesday",
              "英语词间空格必须保留")
        check(MTAsrRouter.cleanCjkSpaces("The morning flight departs at830 from terminalminal 2.", lang: "en") == "The morning flight departs at 830 from terminal 2.",
              "应修复拉丁词+数字缺空格(at830)与CTC尾音节重复(terminalminal)")
        check(MTAsrRouter.cleanCjkSpaces("from terminalal 2.", lang: "en") == "from terminal 2.",
              "应修复 2 字符尾音节重复(terminalal)")
        check(MTAsrRouter.cleanCjkSpaces("Whisper v3 and MP3 ready", lang: "en") == "Whisper v3 and MP3 ready",
              "不得误拆型号名 v3 / MP3")

        // 6) 滚动草稿节流策略
        let fastPol = MTRollingDraftPolicy.forPack(.packASenseVoice)
        check(!fastPol.shouldFire(speechSec: 0.4, elapsedSinceLastSec: 1.0, isBusy: false, finalPending: false), "fast <0.6s 不触发")
        check(fastPol.shouldFire(speechSec: 0.7, elapsedSinceLastSec: 0.6, isBusy: false, finalPending: false), "fast 0.7s/0.6s 应触发")
        check(!fastPol.shouldFire(speechSec: 2.0, elapsedSinceLastSec: 2.0, isBusy: true, finalPending: false), "busy 时丢弃")
        check(!fastPol.shouldFire(speechSec: 2.0, elapsedSinceLastSec: 2.0, isBusy: false, finalPending: true), "finalPending 时抢占让路")

        let slowPol = MTRollingDraftPolicy.forPack(.packBWhisper)
        check(!slowPol.shouldFire(speechSec: 2.0, elapsedSinceLastSec: 2.0, isBusy: false, finalPending: false), "Whisper 短句 <2.5s 直接等 final")
        check(slowPol.shouldFire(speechSec: 2.6, elapsedSinceLastSec: 1.7, isBusy: false, finalPending: false), "Whisper 长句 ≥2.5s 低频触发")

        // 6b) BEL-562 自适应 2x 墙钟耗时退避与 P-Core 架构封顶策略
        check(abs(fastPol.effectiveIntervalSec(lastDecodeWallSec: 0.1) - 0.55) < 1e-6, "快解码应保持 base 0.55s")
        check(abs(fastPol.effectiveIntervalSec(lastDecodeWallSec: 0.5) - 1.0) < 1e-6, "0.5s 慢解码应拉大至 2x = 1.0s")
        check(!fastPol.shouldFire(speechSec: 2.0, elapsedSinceLastSec: 0.8, isBusy: false, finalPending: false, lastDecodeWallSec: 0.5), "2x 退避期间应抑制提前重解码")
        check(fastPol.shouldFire(speechSec: 2.0, elapsedSinceLastSec: 1.05, isBusy: false, finalPending: false, lastDecodeWallSec: 0.5), "满 2x 退避后应放行")
        check(!fastPol.shouldFire(speechSec: 4.0, elapsedSinceLastSec: 5.0, isBusy: false, finalPending: false, lastDecodeWallSec: 1.5, consecutiveSlowCount: 2), "连续 2 次超载应自动降级草稿通道")
        check(MTHardwareCaps.performanceCoreCount() >= 1, "performanceCoreCount 应 >= 1")
        check(MTAsrRouter.recommendedOrtThreads(pack: .packASenseVoice, tier: .desktopPro, pCores: 8) == 2, "SenseVoice 8P 仍应封顶 2 线程防 ORT 争抢")
        check(MTAsrRouter.recommendedOrtThreads(pack: .euParakeet, tier: .desktopPro, pCores: 8) == 4, "Parakeet desktopPro 应封顶 4 线程")
        check(MTAsrRouter.recommendedOrtThreads(pack: .packBWhisper, tier: .desktopPro, pCores: 8) == 4, "Whisper desktopPro 应封顶 4 线程")
        check(MTAsrRouter.recommendedOrtThreads(pack: .euParakeet, tier: .highSpec, pCores: 2) == 2, "2P 移动设备不得超过 P-Core 数")

        // 7) LocalAgreement-2 稳定前缀防抖（英文词边界 + 中文字符边界 + 抖动不倒退）
        let stab = MTRollingDraftStabilizer()
        check(stab.update("We can shi") == "We can shi", "首帧直接透出")
        check(stab.committedPrefix == "", "首帧尚未双次确认，不锁前缀")
        let s2 = stab.update("We can ship the first")
        check(s2 == "We can ship the first", "次帧推进")
        check(stab.committedPrefix == "We can ", "英文应只锁到词边界 'We can '，不锁半词 'shi'")
        // 假设第 3 帧前部轻微抖动把 "We can" 改写成 "We cam"，已锁前缀应稳住不跳回
        let s3 = stab.update("We cam ship the first batch")
        check(s3 == "We can ship the first batch", "抖动帧应按词对齐稳住已锁前缀且不截词，实际：\(s3)")
        stab.reset()
        check(stab.committedPrefix == "" && stab.lastHyp == "", "reset 应彻底清空")

        // Stage-B 实录回归：SenseVoice 英文滚动草稿 "flight to." -> "flight to parts of8." -> "flight departs at 8:30 from Terminal 2."
        // 绝不得按字符下标腰斩单词拼出 "toparts" / "terminalmin" / "Teral 2"
        _ = stab.update("The morning flight to.")
        _ = stab.update("The morning flight to parts of8.")
        let sFixed = stab.update("The morning flight departs at 8:30 from Terminal 2.")
        check(sFixed == "The morning flight departs at 8:30 from Terminal 2.", "模型改词时应干净回退到公共词前缀并展示完整新句，实际：\(sFixed)")
        check(!sFixed.contains("toparts") && !sFixed.contains("Teral"), "绝不得拼出半词乱码")
        stab.reset()

        // 中文字符级稳定前缀
        _ = stab.update("今天天气真不错")
        let zh2 = stab.update("今天天气真不错，我们去散步")
        check(stab.committedPrefix == "今天天气真不错" && zh2 == "今天天气真不错，我们去散步", "中文字符级前缀应精确锁定")

        // 8) BEL-504：无中文时的全角标点归一化（纯拉丁/英文句转半角；含任意 CJK 字符原样保留）
        check(MTAsrRouter.cleanCjkSpaces("Hello，world。How are you？Fine！Note：A；B", lang: "en") == "Hello, world. How are you? Fine! Note: A; B",
              "纯英文句中的全角中文标点应转为 ASCII 半角并规整空格")
        check(MTAsrRouter.cleanCjkSpaces("Excuse me， could you help？", lang: "en") == "Excuse me, could you help?",
              "全角标点后已有空格时不得产生双空格")
        check(MTAsrRouter.cleanCjkSpaces("今天我们测试 WebSocket，延迟很低。", lang: "zh") == "今天我们测试 WebSocket，延迟很低。",
              "含中文混排句必须保留中文全角标点")
        check(MTAsrRouter.cleanCjkSpaces("次の新幹線は何番ホームですか？", lang: "ja") == "次の新幹線は何番ホームですか？",
              "日语全角标点必须保留")

        // 9) BEL-509：MTAsrIdleEvictor 空闲自动卸载定时器（续期防误杀 + 超时必触发 + cancel 不触发）
        var evictCount = 0
        let evLock = NSLock()
        let sema = DispatchSemaphore(value: 0)
        let ev = MTAsrIdleEvictor(timeoutSec: 0.08) {
            evLock.withLock { evictCount += 1 }
            sema.signal()
        }
        ev.touch()
        usleep(45_000)
        ev.touch() // 续期一次
        usleep(45_000)
        check(evLock.withLock { evictCount } == 0, "续期后不应提前触发空闲卸载")
        let waited = sema.wait(timeout: .now() + 0.5)
        check(waited == .success && evLock.withLock { evictCount } == 1, "超空闲窗口后应准确触发 1 次卸载")
        ev.touch()
        ev.cancel()
        usleep(140_000)
        check(evLock.withLock { evictCount } == 1, "cancel 后不得再次触发卸载")

        if failures > 0 {
            FileHandle.standardError.write(("\(failures) check(s) failed\n").data(using: .utf8)!)
            exit(1)
        }
        print("test-asr-routing: all scenarios OK")
    }
}
