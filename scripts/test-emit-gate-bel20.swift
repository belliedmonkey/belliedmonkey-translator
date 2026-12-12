// scripts/test-emit-gate-bel20.swift — BEL-20 PLAN-v8 + 实现补遗真值表与状态机单测。
// 编译运行的对象是**生产源码** app/native/speech-bridge.swift 里的 MTDeviceEmitGate 本体（零复制）。
import Foundation

var failures = 0
var passed = 0

func check(_ cond: Bool, _ msg: String) {
    if cond {
        passed += 1
    } else {
        failures += 1
        FileHandle.standardError.write(("FAIL: " + msg + "\n").data(using: .utf8)!)
    }
}

final class FakeClock {
    private struct Entry {
        let id: Int
        let at: Double
        var cancelled: Bool
        let work: () -> Void
    }
    var nowMs: Double = 10_000.0
    private var nextId = 1
    private var entries: [Entry] = []

    func schedule(delaySec: Double, work: @escaping () -> Void) -> () -> Void {
        let id = nextId
        nextId += 1
        let at = nowMs + delaySec * 1000.0
        entries.append(Entry(id: id, at: at, cancelled: false, work: work))
        return { [weak self] in
            guard let self else { return }
            if let i = self.entries.firstIndex(where: { $0.id == id }) {
                self.entries[i].cancelled = true
            }
        }
    }

    func advance(_ deltaMs: Double) {
        let target = nowMs + deltaMs
        while true {
            var bestIdx: Int? = nil
            for i in entries.indices {
                if entries[i].cancelled { continue }
                if entries[i].at <= target {
                    if let bi = bestIdx {
                        if entries[i].at < entries[bi].at || (entries[i].at == entries[bi].at && entries[i].id < entries[bi].id) {
                            bestIdx = i
                        }
                    } else {
                        bestIdx = i
                    }
                }
            }
            guard let idx = bestIdx else { break }
            let e = entries.remove(at: idx)
            nowMs = max(nowMs, e.at)
            if !e.cancelled { e.work() }
        }
        nowMs = target
    }

    func pendingTimerCount() -> Int {
        entries.filter { !$0.cancelled }.count
    }
}

@available(macOS 26.0, iOS 26.0, *)
func makeTestGate(_ clk: FakeClock, holdMs: Double = 0.6, rescueSettleMs: Double = 2.0) -> MTDeviceEmitGate {
    MTDeviceEmitGate(
        holdMs: holdMs,
        rescueSettleMs: rescueSettleMs,
        nowMs: { clk.nowMs },
        scheduleAfter: { delay, fn in clk.schedule(delaySec: delay, work: fn) },
        dispatchEmit: { fn in fn() }
    )
}

@available(macOS 26.0, iOS 26.0, *)
func runRulesSuite() {
    // ── #63: 4 条屈折精确对齐（严禁「去 e 加 ing」）──
    check(MTDeviceEmitGate.isInflection("make", "making") == false, "#63 isInflection(make, making) must be false")
    check(MTDeviceEmitGate.isInflection("send", "sending") == true, "#63 send/sending")
    check(MTDeviceEmitGate.isInflection("ship", "shipping") == true, "#63 ship/shipping doubling")
    check(MTDeviceEmitGate.isInflection("stop", "stopping") == true, "#63 stop/stopping doubling")
    check(MTDeviceEmitGate.isInflection("ship", "shipped") == true, "#63 ship/shipped doubling")
    check(MTDeviceEmitGate.isInflection("arrive", "arrived") == true, "#63 arrive/arrived +d")
    check(MTDeviceEmitGate.isInflection("decide", "decided") == true, "#63 decide/decided +d")
    check(MTDeviceEmitGate.isInflection("handcuff", "handcuffs") == false, "#63 -s is not inflection")
    check(MTDeviceEmitGate.isInflection("worki", "working") == false, "#63 worki/working is real trunc")
    check(MTDeviceEmitGate.isInflection("batc", "batch") == false, "#63 batc/batch is real trunc")
    check(MTDeviceEmitGate.isInflection("send", "send") == false, "#63 identical is not inflection")

    // Unicode 规范化
    check(MTDeviceEmitGate.normalizeWords("Café naïve résumé!") == ["cafe", "naive", "resume"], "unicode diacritics strip")
    check(MTDeviceEmitGate.normalizeWords("Mr. Smith arrived at 5 p.m.") == ["mr", "smith", "arrived", "at", "5", "p", "m"], "punctuation split")

    // ── 全部 65 条 PLAN-v7 / JUDGMENT-v7 / PLAN-v8 合成与对抗用例 ──
    let cases: [(String, String, String, Bool)] = [
        // Core S/Q/T
        ("S01", "she put the handcuffs away", "and insurance and she put handcuff", true),
        ("S03", "We can ship the first batch next Tuesday if the deposit arrives by Friday.", "by Friday we should check the contract", false),
        ("S07", "before she put the handcuffs away after", "xx she put handcuff", true),
        ("S08", "we need to check she put", "she put the box on the table", false),
        ("S09", "we can ship the first batch next Tuesday", "We can discuss pricing tomorrow", false),
        ("S10", "the time for dispatch is 45 days", "the time for lunch is noon", true),
        ("S16", "send", "We are sending the invoice today", false),
        ("Q01", "before she put the handcuffs away after", "yy she put handc", true),
        ("Q04", "by Friday", "please send the contract by Friday", true),
        ("T01", "she put the handcuffs away", "and she put handcuffs", true),
        ("T04", "we can ship the first batch next Tuesday", "We can batch the orders later", false),
        ("T06", "we can ship the first batch next Tuesday", "We can", true),
        ("T10", "ship", "we will be shipping", true),
        ("T11", "book", "we have books ready", true),
        ("T12", "she put the handcuffs away", "she put handcuffs away", true),
        ("T15", "she put the handcuffs away", "she put handc today", true),
        ("T16", "she put the handcuffs away", "she put it handcuff", false),
        // ADV A01-A20
        ("A01", "and she put the handcuffs away", "she put", false),
        ("A02", "we can send the first batch next Tuesday", "We can sending later today", false),
        ("A03", "we can send the first batch next Tuesday", "We can sending the extras now", false),
        ("A04", "she put the handcuffs away", "she put meet then she put handcuff", true),
        ("A05", "she put the handcuffs away", "she put meet then she put boxes", false),
        ("A06", "before she put the handcuffs away after", "xx she put", false),
        ("A07", "singing", "we heard sing today", false),
        ("A08", "we can working later", "We can worki now", true),
        ("A09", "make", "we are making lunch", false),
        ("A13", "try", "we are trying hard today", false),
        ("A15", "we told them she put the batch away", "she put batch on hold today", false),
        ("A19", "pay", "we are paying now today", false),
        ("A20", "we can ship the first batch next Tuesday", "We can shipping tomorrow morning", false),
        // U01-U18
        ("U01", "we can ship the first batch next Tuesday", "We can shipped the goods", false),
        ("U02", "we can start sending the first batch next Tuesday", "We can sending later today", false),
        ("U03", "she put the singing away", "and insurance and she put sing", false),
        ("U04", "before she put the singing away after", "xx she put sing", false),
        ("U05", "we can ship the first batch next Tuesday", "We can batch", true),
        ("U06", "we can ship the first batch next Tuesday", "We can batch next week", true),
        ("U07", "we can ship the first batch next Tuesday", "We can batch Tuesday morning", false),
        ("U08", "she put the handcuffs away", "she put handcuffs quickly today", false),
        ("U09", "she put the handcuffs away later", "she put handcuffs later", false),
        ("U10", "she put the handcuffs away", "she put handcuffs awa", false),
        ("U11", "she put the handcuffs away", "she put meet then she put", true),
        ("U12", "before she put the handcuffs away after", "she put it then she put handcuff", true),
        ("U13", "we can send the first batch next Tuesday", "We can meet then we can sending later", false),
        ("U14", "next Tuesday if the deposit arrives by Friday.", "by Friday we will pay the deposit", false),
        ("U15", "We can ship the first batch next Tuesday if needed.", "please confirm next Tuesday", false),
        ("U16", "we will send the samples by Friday if you agree", "the contract by Friday", false),
        ("U17", "we told them she put the box away", "yesterday she put", false),
        ("U18", "we can make the first batch", "We can making today", false),
        // JUDGMENT-v7 B02-B20 (#60-#62)
        ("B02", "she put the handcuffs away", "she put handcuffs handc", false),
        ("B03", "we can ship the first batch next Tuesday", "We can batch", true),
        ("B05", "she put the handcuffs away", "she put handcuff randomly today", true),
        ("B06", "before she put the batch away after", "xx she put batch", true),
        ("B07", "before she put the batch away after", "xx she put batch away today", true),
        ("B08", "before she put the handcuffs away after", "zz she put", false),
        ("B09", "we can ship the first batch next Tuesday", "We can shipped tomorrow", false),
        ("B10", "we can stop the first batch next Tuesday", "We can stopping tomorrow", false),
        ("B11", "ship", "tomorrow we will be shipping", true),
        ("B13", "we can ship the first batch next Tuesday", "We can batch next", true),
        ("B15", "we can ship the first batch next Tuesday", "We can batc later", true),
        ("B16", "we can ship the first batch next Tuesday", "We can batch later", false),
        ("B19", "we need to check she put", "she put it here", false),
        ("B20", "we can ship the first batch next Tuesday", "We can batch next month", true),
        // Unicode accents N1-N3
        ("N1", "café", "let us meet at the cafe", true),
        ("N2", "résumé", "send your resume today", false),
        ("N3", "naïve", "the naiv approach failed", true),
        // JUDGMENT-v8 C01-C20 anchors
        ("C05", "we can decide the schedule later", "We can decided tomorrow", false),
        ("C12", "she put the handcuffs away", "she put boxes then she put handcuffs awa", false),
        ("C13", "she put the handcuffs quickly", "she put boxes then she put handcuffs quick", true),
        ("C14", "we can ship batch send tomorrow", "We can batch sending later", false),
        ("C17", "for", "Need time for the contract", false),
        ("C18", "we ship batch", "ship batch today", false),
        ("C19", "before she put handcuffs", "xx she put handc", true),
        ("C20", "she put the batch orders", "she put batch order today", true),
    ]

    for (cid, em, p0, exp) in cases {
        let ew = MTDeviceEmitGate.normalizeWords(em)
        let pw = MTDeviceEmitGate.normalizeWords(p0)
        let got = MTDeviceEmitGate.matchesEmittedPair(ew, pw) != nil
        check(got == exp, "\(cid) expected \(exp), got \(got) (em=\(em), p0=\(p0))")
    }
}

@available(macOS 26.0, iOS 26.0, *)
func runStateMachineSuite() {
    // ── #64 & #65: abbr2 完整轨迹 + 2000ms 定段上限 + 补发 Payload 精确字段 ──
    do {
        let clk = FakeClock()
        let gate = makeTestGate(clk)
        var emitted: [[String: Any]] = []
        var diags: [(String, String)] = []
        gate.onRescueDiag = { k, t in diags.append((k, t)) }

        // 先正常发第 1 句 Mr. Smith
        gate.notePartial(locale: "en-US", text: "Mr. Smith arrived at 5 p.m. yesterday.")
        gate.offer(["type": "stt-final", "locale": "en-US", "text": "Mr. Smith arrived at", "conf": 0.99, "t0": 1380, "t1": 2700, "range_quality": "exact"]) { emitted.append($0) }
        gate.offer(["type": "stt-final", "locale": "en-US", "text": " 5 p.m. yesterday.", "conf": 0.86, "t0": 2700, "t1": 4194, "range_quality": "exact"]) { emitted.append($0) }
        check(emitted.count == 2, "#64 abbr1 emitted count == 2")

        // 第 2 句 Dr. Lee：partial 完整，zh 吐拉丁乱码被 script 拒，en 塌陷为 .........
        clk.advance(1200)
        gate.notePartial(locale: "en-US", text: "Dr. Lee will call at 9 AM tomorrow.")
        gate.offer(["type": "stt-final", "locale": "zh-CN", "text": "Dorgely will", "conf": 0.74, "t0": 5334, "t1": 6594, "range_quality": "exact"]) { emitted.append($0) }
        gate.offer(["type": "stt-final", "locale": "en-US", "text": ".........", "conf": 0.239, "t0": 5514, "t1": 8394, "alts": [".........", ",........"], "range_quality": "exact"]) { emitted.append($0) }

        clk.advance(1999)
        check(emitted.count == 2, "#64 must NOT emit before 2000ms (got \(emitted.count))")
        clk.advance(1)
        check(emitted.count == 3, "#64 must emit at 2000ms (got \(emitted.count))")
        if emitted.count == 3 {
            let r = emitted[2]
            check((r["type"] as? String) == "stt-final", "#65 type == stt-final")
            check((r["locale"] as? String) == "en-US", "#65 locale == en-US")
            check((r["text"] as? String) == "Dr. Lee will call at 9 AM tomorrow.", "#65 rescued text exact")
            check((r["conf"] as? Double) == -1.0, "#65 conf == -1.0 (got \(String(describing: r["conf"])))")
            check((r["rescued"] as? Bool) == true, "#65 rescued == true")
            check((r["alts"] as? [String])?.isEmpty == true, "#65 alts cleared to []")
            check((r["t0"] as? Int) == 5514 && (r["t1"] as? Int) == 8394, "#65 t0/t1 preserved")
            check((r["range_quality"] as? String) == "unavailable", "#65 range_quality == unavailable")
            check((r["range_unavailable"] as? Bool) == true, "#65 range_unavailable == true")
        }
        check(diags.contains(where: { $0.0 == "rescue-emit" }), "#64 diag recorded rescue-emit")

        // 补发已写入 enEmitted：同场若再次以相同 abbr2 塌陷应被 no-rescue-dup-emitted 挡住
        clk.advance(5000)
        gate.notePartial(locale: "en-US", text: "Dr. Lee will call at 9 AM tomorrow.")
        gate.offer(["type": "stt-final", "locale": "en-US", "text": "........", "conf": 0.2, "t0": 15000, "t1": 18000, "range_quality": "exact"]) { emitted.append($0) }
        clk.advance(2500)
        check(emitted.count == 3, "#65 rescued text appended to enEmitted blocks duplicate in same session")
        check(diags.contains(where: { $0.0 == "no-rescue-dup-emitted" }), "#65 diag recorded no-rescue-dup-emitted")
    }

    // ── #66: no-rescue-covered 任意正交叠（含交叠比 0.3 < sameStretch 0.5）──
    do {
        let clk = FakeClock()
        let gate = makeTestGate(clk)
        var emitted: [[String: Any]] = []
        var diags: [(String, String)] = []
        gate.onRescueDiag = { k, t in diags.append((k, t)) }

        gate.notePartial(locale: "en-US", text: "We should confirm the price soon.")
        gate.offer(["type": "stt-final", "locale": "en-US", "text": ",..", "conf": 0.01, "t0": 10000, "t1": 13000, "range_quality": "exact"]) { emitted.append($0) }
        // 中文晚到 24ms，与 punct 仅交叠 300ms（300/1000 = 0.3 < 0.5）
        clk.advance(24)
        gate.offer(["type": "stt-final", "locale": "zh-CN", "text": "我们需要先看一下样品", "conf": 0.95, "t0": 12700, "t1": 13700, "range_quality": "exact"]) { emitted.append($0) }
        check(clk.pendingTimerCount() == 0, "#66 zh 0.3 overlap cancels rescue timer immediately at emitNow")
        clk.advance(3000)
        check(emitted.count == 1 && (emitted[0]["locale"] as? String) == "zh-CN", "#66 zh 0.3 overlap cancels rescue")
        check(diags.contains(where: { $0.0 == "no-rescue-covered" }), "#66 diag no-rescue-covered")

        // 中文若先在 recent 中已放行，punct 到来时直接 covered 不建定时器
        clk.advance(3000)
        gate.offer(["type": "stt-final", "locale": "zh-CN", "text": "好的我们明天确认", "conf": 0.96, "t0": 20000, "t1": 22000, "range_quality": "exact"]) { emitted.append($0) }
        gate.notePartial(locale: "en-US", text: "Okay confirm tomorrow morning.")
        gate.offer(["type": "stt-final", "locale": "en-US", "text": ".", "conf": 0.4, "t0": 21500, "t1": 22500, "range_quality": "exact"]) { emitted.append($0) }
        check(clk.pendingTimerCount() == 0, "#66 already covered in recent schedules 0 rescue timers")
    }

    // ── #67: no-rescue-continued 边界（0 / +360 / +1000 取消；+1500 不取消；pending 仅 emitNow 取消）──
    do {
        for (dt, shouldCancel) in [(0, true), (120, true), (360, true), (1000, true), (1500, false)] {
            let clk = FakeClock()
            let gate = makeTestGate(clk)
            var emitted: [[String: Any]] = []
            gate.notePartial(locale: "en-US", text: "Ms. Chen will fly to Boston.")
            gate.offer(["type": "stt-final", "locale": "en-US", "text": "...", "conf": 0.01, "t0": 10000, "t1": 11000, "range_quality": "exact"]) { emitted.append($0) }
            clk.advance(100)
            // 使用不重叠词组的正常英文定稿
            gate.offer(["type": "stt-final", "locale": "en-US", "text": "Prof. Lin met Mr. Zhou at three.", "conf": 0.95, "t0": 11000 + dt, "t1": 13000 + dt, "range_quality": "exact"]) { emitted.append($0) }
            clk.advance(2500)
            let rescuedCount = emitted.filter { ($0["rescued"] as? Bool) == true }.count
            check(rescuedCount == (shouldCancel ? 0 : 1), "#67 dt=\(dt)ms expected cancel=\(shouldCancel), rescuedCount=\(rescuedCount)")
        }

        // pending 态 en 短词（conf 0.55 → hold 600ms）：在 +600ms emitNow 时取消补救
        let clk = FakeClock()
        let gate = makeTestGate(clk)
        var emitted: [[String: Any]] = []
        gate.notePartial(locale: "en-US", text: "Payment can be by letter of credit.")
        gate.offer(["type": "stt-final", "locale": "en-US", "text": "...", "conf": 0.001, "t0": 68595, "t1": 69735, "range_quality": "exact"]) { emitted.append($0) }
        gate.offer(["type": "stt-final", "locale": "en-US", "text": "Payment", "conf": 0.65, "t0": 69735, "t1": 70035, "range_quality": "exact"]) { emitted.append($0) }
        check(emitted.isEmpty, "#67 Payment held in pending")
        clk.advance(600)
        check(emitted.count == 1 && (emitted[0]["text"] as? String) == "Payment", "#67 Payment released at 600ms")
        clk.advance(2500)
        check(emitted.count == 1, "#67 pending release cancels rescue via no-rescue-continued")
    }

    // ── #68: P0 防退化覆写、consumed、TTL 2500ms、重音拉丁、CJK 拒收、非 en / Dictation 不补救 ──
    do {
        // 退化 partial "..." 不覆写好快照
        let clk = FakeClock()
        let gate = makeTestGate(clk)
        var emitted: [[String: Any]] = []
        gate.notePartial(locale: "en-US", text: "Ms. Chen will fly to Boston.")
        gate.notePartial(locale: "en-US", text: "...")
        gate.notePartial(locale: "en-US", text: "")
        gate.offer(["type": "stt-final", "locale": "en-US", "text": "........", "conf": 0.2, "t0": 5000, "t1": 8000, "range_quality": "exact"]) { emitted.append($0) }
        clk.advance(2000)
        check(emitted.count == 1 && (emitted[0]["text"] as? String) == "Ms. Chen will fly to Boston.", "#68 degrading partial must not clobber good P0")

        // 正常 en emitNow 消费旧快照，后续孤立尾标点 "." 不重发旧快照
        clk.advance(3000)
        gate.notePartial(locale: "en-US", text: "Prof. Lin arrived early.")
        gate.offer(["type": "stt-final", "locale": "en-US", "text": "Prof. Lin arrived early.", "conf": 0.95, "t0": 12000, "t1": 14000, "range_quality": "exact"]) { emitted.append($0) }
        gate.offer(["type": "stt-final", "locale": "en-US", "text": ".", "conf": 0.5, "t0": 15000, "t1": 15500, "range_quality": "exact"]) { emitted.append($0) }
        clk.advance(2500)
        check(emitted.count == 2, "#68 consumed P0 must not rescue trailing dot")

        // 过期 P0 (> 2500ms) 不补发
        clk.advance(1000)
        gate.notePartial(locale: "en-US", text: "Old stale partial text.")
        clk.advance(2600)
        gate.offer(["type": "stt-final", "locale": "en-US", "text": "........", "conf": 0.2, "t0": 25000, "t1": 27000, "range_quality": "exact"]) { emitted.append($0) }
        clk.advance(2500)
        check(emitted.count == 2, "#68 stale P0 (>2500ms) must not rescue")

        // 非 ASCII 重音拉丁词 "Été café" 应被接受，CJK 应被拒绝
        gate.notePartial(locale: "en-US", text: "Été")
        gate.notePartial(locale: "en-US", text: "包含中文")
        gate.offer(["type": "stt-final", "locale": "en-US", "text": "...", "conf": 0.2, "t0": 30000, "t1": 31500, "range_quality": "exact"]) { emitted.append($0) }
        clk.advance(2000)
        check(emitted.count == 3 && (emitted[2]["text"] as? String) == "Été", "#68 accented Latin accepted and CJK ignored")

        // zh-CN punct & Dictation punct & conf/script hard rejects 均不补救
        gate.notePartial(locale: "zh-CN", text: "今天天气不错")
        gate.offer(["type": "stt-final", "locale": "zh-CN", "text": "。", "conf": 0.7, "t0": 35000, "t1": 35500, "range_quality": "exact"]) { emitted.append($0) }
        gate.notePartial(locale: "en-US", text: "Dictation sentence here.")
        gate.offer(["type": "stt-final", "locale": "en-US", "text": "...", "conf": -1.0, "dictation": true, "range_unavailable": true, "range_quality": "unavailable"]) { emitted.append($0) }
        gate.offer(["type": "stt-final", "locale": "en-US", "text": "yesterday.", "conf": 0.25, "t0": 38000, "t1": 38800, "range_quality": "exact"]) { emitted.append($0) }
        clk.advance(2500)
        check(emitted.count == 3, "#68 zh punct / dictation punct / conf reject never trigger rescue")

        // 延迟 2000ms 的 rescue-emit 不得误消费等待期内新到达的下一句 partial (#68b)
        let clkNext = FakeClock()
        let gateNext = makeTestGate(clkNext)
        var outNext: [[String: Any]] = []
        gateNext.notePartial(locale: "en-US", text: "Ms. Chen will fly to Boston.")
        gateNext.offer(["type": "stt-final", "locale": "en-US", "text": "........", "conf": 0.2, "t0": 1000, "t1": 3000, "range_quality": "exact"]) { outNext.append($0) }
        clkNext.advance(1200)
        // 等待期内下一句新 partial 到达
        gateNext.notePartial(locale: "en-US", text: "Prof. Lin met Mr. Zhou at three.")
        clkNext.advance(800) // 2000ms：第一句 rescue-emit 放行
        check(outNext.count == 1 && (outNext[0]["text"] as? String) == "Ms. Chen will fly to Boston.", "#68b first rescue emits at 2000ms")
        clkNext.advance(200) // 下一句同样塌陷为 punct，距其 partial 仅 1000ms <= 2500ms
        gateNext.offer(["type": "stt-final", "locale": "en-US", "text": "........", "conf": 0.2, "t0": 6000, "t1": 8500, "range_quality": "exact"]) { outNext.append($0) }
        clkNext.advance(2000)
        check(outNext.count == 2 && (outNext[1]["text"] as? String) == "Prof. Lin met Mr. Zhou at three.", "#68b delayed rescue must not clobber fresh partial of next sentence")
    }

    // ── #69: enEmitted 独立于 recentMax=12（30 条后第 1 条仍能命中 no-rescue-dup-emitted）──
    do {
        let clk = FakeClock()
        let gate = makeTestGate(clk)
        var emitted: [[String: Any]] = []
        gate.offer(["type": "stt-final", "locale": "en-US", "text": "she put the handcuffs away", "conf": 0.98, "t0": 1000, "t1": 3000, "range_quality": "exact"]) { emitted.append($0) }
        for i in 1...29 {
            let t0 = 5000 + i * 3000
            gate.offer(["type": "stt-final", "locale": "en-US", "text": "unrelated sentence number \(i) alpha beta", "conf": 0.98, "t0": t0, "t1": t0 + 1500, "range_quality": "exact"]) { emitted.append($0) }
        }
        check(emitted.count == 30, "#69 30 en finals emitted (> recentMax=12)")
        clk.advance(2000)
        gate.notePartial(locale: "en-US", text: "and insurance and she put handcuff")
        gate.offer(["type": "stt-final", "locale": "en-US", "text": "........", "conf": 0.2, "t0": 200000, "t1": 203000, "range_quality": "exact"]) { emitted.append($0) }
        clk.advance(2500)
        check(emitted.count == 30, "#69 entry #1 still blocks duplicate via session-wide enEmitted after 30 emits")
    }

    // ── #70: flush() (E0) & cancel() (R0) 定时器归零 + 真实 DispatchQueue 冒烟 ──
    do {
        // flush() 冲出未覆盖补救
        let clk = FakeClock()
        let gate = makeTestGate(clk)
        var emitted: [[String: Any]] = []
        gate.notePartial(locale: "en-US", text: "Ms. Chen will fly to Boston at 8 a.m. Monday.")
        gate.offer(["type": "stt-final", "locale": "en-US", "text": "........", "conf": 0.2, "t0": 90000, "t1": 92500, "range_quality": "exact"]) { emitted.append($0) }
        clk.advance(500)
        check(emitted.isEmpty, "#70 not emitted yet at 500ms")
        gate.flush { emitted.append($0) }
        check(emitted.count == 1 && (emitted[0]["rescued"] as? Bool) == true, "#70 flush() emits eligible pending rescue (E0)")
        check(clk.pendingTimerCount() == 0, "#70 flush() cancels rescue timer")

        // cancel() 归零且不跨会话残留 (R0)
        let clk2 = FakeClock()
        let gate2 = makeTestGate(clk2)
        var emitted2: [[String: Any]] = []
        gate2.offer(["type": "stt-final", "locale": "en-US", "text": "she put the handcuffs away", "conf": 0.98, "t0": 1000, "t1": 3000, "range_quality": "exact"]) { emitted2.append($0) }
        gate2.notePartial(locale: "en-US", text: "Prof. Lin met Mr. Zhou at 3 p.m. in Boston.")
        gate2.offer(["type": "stt-final", "locale": "en-US", "text": "........", "conf": 0.2, "t0": 5000, "t1": 7500, "range_quality": "exact"]) { emitted2.append($0) }
        gate2.cancel()
        check(clk2.pendingTimerCount() == 0, "#70 cancel() cancels all timers")
        clk2.advance(5000)
        check(emitted2.count == 1, "#70 cancel() prevents any delayed rescue emit")
        // cancel() 也清空了 enEmitted（R0 单会话隔离）
        gate2.notePartial(locale: "en-US", text: "she put the handcuffs away")
        gate2.offer(["type": "stt-final", "locale": "en-US", "text": "........", "conf": 0.2, "t0": 10000, "t1": 12500, "range_quality": "exact"]) { emitted2.append($0) }
        clk2.advance(2000)
        check(emitted2.count == 2, "#70 cancel() clears enEmitted for clean next session")

        // 默认真实 DispatchQueue.main 构造器冒烟（确认生产默认路径无死锁且真触发）
        let realGate = MTDeviceEmitGate(holdMs: 0.03, rescueSettleMs: 0.06)
        var realOut: [[String: Any]] = []
        realGate.notePartial(locale: "en-US", text: "Dr. Lee will call at 9 AM tomorrow.")
        realGate.offer(["type": "stt-final", "locale": "en-US", "text": ".........", "conf": 0.2, "t0": 5514, "t1": 8394, "range_quality": "exact"]) { realOut.append($0) }
        let deadline = Date().addingTimeInterval(0.35)
        while realOut.isEmpty && Date() < deadline {
            RunLoop.main.run(until: Date().addingTimeInterval(0.01))
        }
        check(realOut.count == 1 && (realOut[0]["text"] as? String) == "Dr. Lee will call at 9 AM tomorrow.", "#70 real DispatchQueue.main path emits rescued P0")
        realGate.cancel()
    }
}

@available(macOS 26.0, iOS 26.0, *)
func runBatch36ReplayIfAvailable() {
    let qaRoot = ProcessInfo.processInfo.environment["MT_BEL20_QA_DIR"] ?? (NSHomeDirectory() + "/qa")
    let path = qaRoot + "/bel20-abbr2-fix-plan-20261212/work-v8/recompute-v8.json"
    guard FileManager.default.fileExists(atPath: path),
          let data = try? Data(contentsOf: URL(fileURLWithPath: path)),
          let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
          let records = obj["records"] as? [[String: Any]] else {
        return
    }
    check(records.count == 36, "batch36 loaded 36 records")
    var counts: [String: Int] = ["rescue-emit": 0, "no-rescue-covered": 0, "no-rescue-continued": 0, "no-rescue-dup-emitted": 0]
    let diagDir = qaRoot + "/bel20-emitgate-diag-run-20261211/captures-gate"
    let gateFiles: [String: String] = [
        "r1": "caf203f3-round1-zhen__mt-emitgate-diag-20261211-160237.jsonl",
        "r2": "caf203f3-round2-zhen__mt-emitgate-diag-20261211-160532.jsonl",
        "r3": "caf203f3-round3-zhen__mt-emitgate-diag-20261211-160823.jsonl",
        "r4": "caf203f3-round4-zhen__mt-emitgate-diag-20261211-161118.jsonl",
    ]
    var passesByRound: [String: [[String: Any]]] = [:]
    for (r, fn) in gateFiles {
        let full = diagDir + "/" + fn
        guard let txt = try? String(contentsOfFile: full, encoding: .utf8) else { continue }
        var ps: [[String: Any]] = []
        for line in txt.split(separator: "\n") {
            guard let d = line.data(using: .utf8),
                  let j = try? JSONSerialization.jsonObject(with: d) as? [String: Any],
                  (j["session"] as? Int) == 2,
                  (j["phase"] as? String) == "decide",
                  (j["verdict"] as? String) == "pass" else { continue }
            ps.append(j)
        }
        passesByRound[r] = ps
    }
    guard passesByRound.count == 4 else { return }

    // 对每一轮逐条回放真实的 en-US punct 硬拒（按原 mono_ms 相对时序喂入 MTDeviceEmitGate）
    for r in ["r1", "r2", "r3", "r4"] {
        let passes = passesByRound[r] ?? []
        let rRecs = records.filter { ($0["round"] as? String) == r }
        for rec in rRecs {
            let gid = rec["gid"] as? Int ?? -1
            let t0 = rec["t0"] as? Int ?? 0
            let t1 = rec["t1"] as? Int ?? 0
            let p0 = rec["p0"] as? String ?? ""
            let punctText = rec["text"] as? String ?? "."
            let expectedReason = rec["reason"] as? String ?? ""

            // 从对应 round 的 gate 文件取该 gid 的真实 mono_ms
            let full = diagDir + "/" + (gateFiles[r] ?? "")
            var punctMono = 0.0
            if let txt = try? String(contentsOfFile: full, encoding: .utf8) {
                for line in txt.split(separator: "\n") {
                    if let d = line.data(using: .utf8),
                       let j = try? JSONSerialization.jsonObject(with: d) as? [String: Any],
                       (j["session"] as? Int) == 2,
                       (j["phase"] as? String) == "decide",
                       (j["gid"] as? Int) == gid {
                        punctMono = (j["mono_ms"] as? Double) ?? 0.0
                        break
                    }
                }
            }

            let clk = FakeClock()
            let gate = makeTestGate(clk)
            var diagReason: String? = nil
            gate.onRescueDiag = { reason, _ in if diagReason == nil { diagReason = reason } }

            // 先注入该 punct 之前的所有 pass（作为已放行历史与 enEmitted）
            for p in passes where ((p["mono_ms"] as? Double) ?? 0) < punctMono {
                var pl: [String: Any] = [
                    "type": "stt-final",
                    "locale": p["locale"] as? String ?? "",
                    "text": p["text"] as? String ?? "",
                    "conf": 0.95,
                    "range_quality": "exact",
                ]
                if let pt0 = p["t0"] as? Int, let pt1 = p["t1"] as? Int { pl["t0"] = pt0; pl["t1"] = pt1 }
                gate.offer(pl) { _ in }
                clk.advance(700)
            }
            // 再设置触发时刻的 P0 并送入该 punct
            clk.advance(250)
            if !p0.isEmpty { gate.notePartial(locale: "en-US", text: p0) }
            gate.offer([
                "type": "stt-final", "locale": "en-US", "text": punctText,
                "conf": 0.2, "t0": t0, "t1": t1, "range_quality": "exact",
            ]) { _ in }

            // 再按真实相对时间喂入之后 2000ms 内到达的 pass（覆盖晚到的 zh/en）
            let later = passes
                .filter { let m = ($0["mono_ms"] as? Double) ?? 0; return m >= punctMono && m <= punctMono + 2000.0 }
                .sorted { (($0["mono_ms"] as? Double) ?? 0) < (($1["mono_ms"] as? Double) ?? 0) }
            var curOffset = 0.0
            for p in later {
                let off = max(0.0, ((p["mono_ms"] as? Double) ?? punctMono) - punctMono)
                if off > curOffset { clk.advance(off - curOffset); curOffset = off }
                var pl: [String: Any] = [
                    "type": "stt-final",
                    "locale": p["locale"] as? String ?? "",
                    "text": p["text"] as? String ?? "",
                    "conf": 0.95,
                    "range_quality": "exact",
                ]
                if let pt0 = p["t0"] as? Int, let pt1 = p["t1"] as? Int { pl["t0"] = pt0; pl["t1"] = pt1 }
                gate.offer(pl) { _ in }
            }
            clk.advance(max(0.0, 2100.0 - curOffset))

            let got = diagReason ?? "none"
            counts[got, default: 0] += 1
            check(got == expectedReason, "batch36 \(r) gid=\(gid) expected \(expectedReason), got \(got)")
        }
    }
    check(counts["rescue-emit"] == 5, "batch36 rescue-emit == 5 (got \(counts["rescue-emit"] ?? -1))")
    check(counts["no-rescue-covered"] == 20, "batch36 covered == 20 (got \(counts["no-rescue-covered"] ?? -1))")
    check(counts["no-rescue-continued"] == 9, "batch36 continued == 9 (got \(counts["no-rescue-continued"] ?? -1))")
    check(counts["no-rescue-dup-emitted"] == 2, "batch36 dup-emitted == 2 (got \(counts["no-rescue-dup-emitted"] ?? -1))")
}

@main
struct EmitGateBel20Tests {
    static func main() {
        if #available(macOS 26.0, iOS 26.0, *) {
            runRulesSuite()
            runStateMachineSuite()
            runBatch36ReplayIfAvailable()
        } else {
            FileHandle.standardError.write("SKIP: macOS 26+ required\n".data(using: .utf8)!)
            exit(1)
        }
        if failures > 0 {
            FileHandle.standardError.write("BEL-20 Swift EmitGate: \(failures) failed, \(passed) passed\n".data(using: .utf8)!)
            exit(1)
        }
        print("✓ BEL-20 Swift MTDeviceEmitGate 全部通过（\(passed) 断言）")
    }
}
