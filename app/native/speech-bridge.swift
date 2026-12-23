// app/native/speech-bridge.swift — 「对话 · 实时听译」与「实时字幕」纯自托管端侧原生桥（BEL-451 / domain-design §2.4 规则 12）：
// 全 12 语纯自托管离线转写（Pack A SenseVoice-Small v4 + Pack B Whisper-small v3 + 可选高阶大包，零 Apple SpeechAnalyzer / 零 5 名额限额 / iOS 16.4+ & macOS 13.3+）
// + 设备内置离线朗读（Paradee Thai / Kokoro-zh-en / 系统 AVSpeech）。
//
// 同 audio-bridge.swift：不是工程成员，由 scripts/sync-app-assets.js 整块贴进 ViewController.swift。
// 零文案纪律同样适用 —— 这里没有一个用户可见的字，状态与原因都是协议 id，文案在 JS/locale。
//
// ── 协议（app/native-speech.js 的 PROTOCOL 与这里逐字对表，npm test 钉住）──────────
//   JS → 原生：stt-probe {locales, senseVoiceModels?, whisperModels?, req?} · stt-assets {locales, senseVoiceModels?, whisperModels?, pack?, req?}
//             stt-start {locales, vadMs?, vadLevel?, senseVoiceModels?, whisperModels?, preferredPack?, emitPolicy?} · stt-stop · stt-cut
//             hw-caps · asr-remove {pack}
//             tts-probe {models} · tts-assets {models} · tts-speak {id, text, lang, rate?} · tts-stop · tts-open-system-voices · tts-remove {pack}
//             lid-probe {models} · lid-assets {models} · lid-pause · lid-resume
//             vad-probe {models} · vad-assets {models} · vad-reset {models, req}
//             turn-probe {models} · turn-assets {models} · se-probe {models} · se-assets {models}
//             doclayout-probe {models} · doclayout-assets {models} · doclayout-analyze {req, dataUri, lines?}
//             punct-probe {models} · punct-assets {models} · punct-segment {req, text, lang?, flush?} · network
//   原生 → JS：stt-state {state: ready|unsupported|failed|ended, reason?, assets?, supported?, hwCaps?, req?}
//             hw-caps {platform, ramGB, tier, isAppleSilicon, availableDiskBytes?, packDiskBytes?}
//             assets-progress {kind: stt|tts|lid|vad|turn|denoise|doclayout|punct, locale, fraction, state: downloading|installed|failed|missing|unsupported, reason?}
//             stt-partial {locale, text, conf, seg_id, lane, kind, range_quality, asr_pack}
//             stt-final {locale, text, conf, t0, t1, range_quality, seg_id, lane, kind, asr_pack}
//             tts-state {state: ready|assets|failed, langs, system?, systemLangs?, systemTiers?, ttsCapabilities?, installedPacks?, reason?} · tts-start {id} · tts-end {id} · tts-failed {id, reason} · tts-system-voices-open {ok, reason}
//             lid-state {state: ready|assets|failed} · vad-state {state: ready|assets|failed, reason?} · vad-reset-done {req}
//             turn-state {state: ready|assets|failed, reason?} · se-state {state: ready|assets|failed|unsupported, reason?}
//             doclayout-state {state: ready|assets|failed, reason?} · doclayout-result {req, ok, lines?, blocks?, reason?}
//             punct-state {state: ready|assets|failed|evicted, reason?} · punct-result {req, ok, segments?, tail?, holdTail?, tailHoldProb?, elapsedMs?, reason?} · network {kind}
import WebKit
import AVFoundation
import CryptoKit
import Network
#if os(macOS)
import AppKit
#elseif os(iOS)
import UIKit
#endif
#if canImport(SherpaOnnx)
import SherpaOnnx
import SherpaOnnxC
#endif

final class MTSpeechBridge: NSObject, WKScriptMessageHandler {

    static let shared = MTSpeechBridge()
    /// 通道名。JS 侧 `window.webkit.messageHandlers.mtSpeech` 与 sync-app-assets.js 的 install 行同一个字符串。
    static let channel = "mtSpeech"

    private weak var webView: WKWebView?
    private var transcriber: MTSelfHostedTranscriber?
    private var lockedPttLang: String? = nil     // BEL-370: PTT 激活侧语种，同步给 emitGate 防异侧串台覆盖
#if !CHINA
    /// 泰语 Grok STT 原生鉴权 WebSocket 会话（req → 会话）。key 只活在这里，close/失败即清。
    /// 编译门绑 flavor/CHINA（1.21.2）：intl Debug+Release 有；china 无。
    private var grokSessions: [String: MTGrokSttSession] = [:]
#endif
    private let speech = MTDeviceSpeech()
    private let system = MTSystemSpeech()      // 系统语音的原生后端（AVSpeechSynthesizer）：WebKit 只暴露 compact 档，增强/优质只有这里拿得到
    private let netMonitor = NWPathMonitor()
    private var netKind = "unknown"
    private var fgObserver: NSObjectProtocol?
    private var lastTtsModels: Any?
    private var hasProbedTts = false

    deinit {
        if let obs = fgObserver {
            NotificationCenter.default.removeObserver(obs)
        }
    }

    func install(webView: WKWebView) {
        self.webView = webView
        let ucc = webView.configuration.userContentController
        ucc.removeScriptMessageHandler(forName: MTSpeechBridge.channel)
        ucc.add(self, name: MTSpeechBridge.channel)
        speech.emit = { [weak self] in self?.emit($0) }
        system.emit = { [weak self] in self?.emit($0) }
#if canImport(SherpaOnnx)
        MTDeviceLid.shared.emit = { [weak self] in self?.emit($0) }
        MTDeviceVad.shared.emit = { [weak self] in self?.emit($0) }
#endif
        MTDeviceSmartTurn.shared.emitState = { [weak self] state, reason in
            var msg: [String: Any] = ["type": "turn-state", "state": state]
            if let r = reason, !r.isEmpty { msg["reason"] = r }
            self?.emit(msg)
        }
        MTDeviceSmartTurn.shared.emitProgress = { [weak self] frac, state, reason in
            var msg: [String: Any] = ["type": "assets-progress", "kind": "turn", "locale": "turn", "fraction": frac, "state": state]
            if let r = reason, !r.isEmpty { msg["reason"] = r }
            self?.emit(msg)
        }
        MTDeviceSpeechEnhancer.shared.emitState = { [weak self] state, reason in
            var msg: [String: Any] = ["type": "se-state", "state": state]
            if let r = reason, !r.isEmpty { msg["reason"] = r }
            self?.emit(msg)
        }
        MTDeviceSpeechEnhancer.shared.emitProgress = { [weak self] frac, state, reason in
            var msg: [String: Any] = ["type": "assets-progress", "kind": "denoise", "locale": "denoise", "fraction": frac, "state": state]
            if let r = reason, !r.isEmpty { msg["reason"] = r }
            self?.emit(msg)
        }
        MTDeviceDocLayout.shared.emitState = { [weak self] state, reason in
            var msg: [String: Any] = ["type": "doclayout-state", "state": state]
            if let r = reason, !r.isEmpty { msg["reason"] = r }
            self?.emit(msg)
        }
        MTDeviceDocLayout.shared.emitProgress = { [weak self] frac, state, reason in
            var msg: [String: Any] = ["type": "assets-progress", "kind": "doclayout", "locale": "doclayout", "fraction": frac, "state": state]
            if let r = reason, !r.isEmpty { msg["reason"] = r }
            self?.emit(msg)
        }
        MTDevicePunct.shared.emitState = { [weak self] state, reason in
            var msg: [String: Any] = ["type": "punct-state", "state": state]
            if let r = reason, !r.isEmpty { msg["reason"] = r }
            self?.emit(msg)
        }
        MTDevicePunct.shared.emitProgress = { [weak self] frac, state, reason in
            var msg: [String: Any] = ["type": "assets-progress", "kind": "punct", "locale": "punct", "fraction": frac, "state": state]
            if let r = reason, !r.isEmpty { msg["reason"] = r }
            self?.emit(msg)
        }
        MTDeviceSpeaker.shared.emitState = { [weak self] state, reason, hasSelf in
            var msg: [String: Any] = ["type": "speaker-state", "state": state, "hasSelf": hasSelf]
            if let r = reason, !r.isEmpty { msg["reason"] = r }
            self?.emit(msg)
        }
        MTDeviceSpeaker.shared.emitProgress = { [weak self] frac, state, reason in
            var msg: [String: Any] = ["type": "assets-progress", "kind": "speaker", "locale": "speaker", "fraction": frac, "state": state]
            if let r = reason, !r.isEmpty { msg["reason"] = r }
            self?.emit(msg)
        }
        MTDeviceSpeaker.shared.emitEnroll = { [weak self] res in
            self?.emit(res)
        }
        // BEL-455：后台异步回收残留 .staging-* 临时目录及 7 天以上过期 Background Assets 收件箱，不阻塞主线程。
        DispatchQueue.global(qos: .utility).async {
            let appSup = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            let roots = ["mt-tts", "mt-lid", "mt-vad", "mt-smart-turn", "mt-denoise", "mt-doclayout", "mt-punct", "mt-speaker", "mt-sensevoice", "mt-whisper", "mt-parakeet", "mt-qwen3-asr", "mt-asr-packs"]
                .map { appSup.appendingPathComponent($0, isDirectory: true) }
            MTStoragePreflight.gcOrphanStaging(in: roots)
            if let inbox = MTModelPreload.baInboxDirectory(appGroupId: MTVaultNames.group) {
                MTModelPreload.reapStaleInboxFiles(in: inbox)
            }
        }
        netMonitor.pathUpdateHandler = { [weak self] path in
            guard let self = self else { return }
            let kind = self.networkKind(path)
            self.netKind = kind
            self.emit(["type": "network", "kind": kind])
        }
        netMonitor.start(queue: DispatchQueue(label: "mt.speech.network"))
        // BEL-471 v2：切回前台时自动使系统语音缓存失效并重推最新挡位（用户在系统设置下载完 Enhanced/Premium 后切回即见）。
        if let oldObs = fgObserver {
            NotificationCenter.default.removeObserver(oldObs)
            fgObserver = nil
        }
#if os(macOS)
        fgObserver = NotificationCenter.default.addObserver(
            forName: NSApplication.didBecomeActiveNotification,
            object: nil,
            queue: .main
        ) { [weak self] _ in
            self?.refreshTtsOnForeground()
        }
#elseif os(iOS)
        fgObserver = NotificationCenter.default.addObserver(
            forName: UIApplication.willEnterForegroundNotification,
            object: nil,
            queue: .main
        ) { [weak self] _ in
            self?.refreshTtsOnForeground()
        }
#endif
    }

    private func refreshTtsOnForeground() {
        system.invalidateCache()
        guard hasProbedTts, webView != nil else { return }
        let modelsPayload = lastTtsModels
        system.langsAsync { [weak self] langs in
            guard let self else { return }
            let tiers = self.system.cachedTiersIfFresh() ?? [:]
            self.speech.probe(models: modelsPayload, systemLangs: langs, systemTiers: tiers)
        }
    }

    /// wifi / cellular / offline / unknown。只报接口种类，不报地址。
    private func networkKind(_ path: NWPath) -> String {
        if path.status != .satisfied { return "offline" }
        if path.usesInterfaceType(.cellular) { return "cellular" }
        if path.usesInterfaceType(.wifi) || path.usesInterfaceType(.wiredEthernet) { return "wifi" }
        return "unknown"
    }

    func userContentController(_ userContentController: WKUserContentController,
                               didReceive message: WKScriptMessage) {
        guard let body = message.body as? [String: Any], let type = body["type"] as? String else { return }
#if DEBUG
        let _sp = MTPerfSpans.begin("speech.msg")
        defer { MTPerfSpans.end(_sp, meta: type) }
#endif
        switch type {
        case "stt-probe":  sttProbe(body)
        case "diag-audio":
            // §0.4.1 诊断录音（2026-10-06）：JS 武装/收尾。文本 sidecar 只随音频包走。
            if let on = body["on"] as? Int, on == 1,
               let s = body["session"] as? String, let url = body["url"] as? String {
                MTDiagAudio.shared.arm(session: s, url: url)
            } else {
                MTDiagAudio.shared.disarm(sidecar: (body["sidecar"] as? String) ?? "")
            }
        case "stt-assets": sttAssets(body)
        case "hw-caps":    emitHwCaps()
        case "asr-remove": asrRemove(pack: (body["pack"] as? String) ?? "")
        case "stt-start":  sttStart(body)
        case "stt-stop":   sttStop()
#if !CHINA
        // 泰语 Grok STT 原生鉴权 WebSocket（WKWebView 不能自定义 Authorization 头）。
        // 编译门绑 flavor/CHINA（1.21.2）：intl Release 可跑；china 无 case。
        case "grok-stt-open":  grokSttOpen(body)
        case "grok-stt-pcm":   grokSttPcm(body)
        case "grok-stt-cut":   grokSttCut(body)
        case "grok-stt-close": grokSttClose(body)
#endif
        case "tts-probe":
            hasProbedTts = true
            let modelsPayload = body["models"]
            if modelsPayload != nil { lastTtsModels = modelsPayload }
            if let cached = system.cachedLangsIfFresh(), let tiers = system.cachedTiersIfFresh() {
                speech.probe(models: modelsPayload, systemLangs: cached, systemTiers: tiers)
            } else {
                system.langsAsync { [weak self] langs in
                    guard let self else { return }
                    let tiers = self.system.cachedTiersIfFresh() ?? [:]
                    self.speech.probe(models: modelsPayload, systemLangs: langs, systemTiers: tiers)
                }
            }
        case "tts-assets": speech.download(models: body["models"])
        case "tts-open-system-voices":
            let res = system.openSystemVoices()
            emit(["type": "tts-system-voices-open", "ok": res.ok, "reason": res.reason])
        case "tts-remove":
            let pack = (body["pack"] as? String) ?? ""
            ttsRemove(pack: pack)
#if canImport(SherpaOnnx)
        case "lid-probe":  MTDeviceLid.shared.probe(models: body["models"])
        case "lid-assets": MTDeviceLid.shared.install(models: body["models"])
        // 按住说 / 点一下（2026-10-08）：**这一句的语言由人指定**，语种判定整个让开。
        case "lid-pause":
            let locked = body["lang"] as? String
            lockedPttLang = locked
            transcriber?.setLockedLang(locked)
            MTDeviceLid.shared.pause()
        case "lid-resume":
            lockedPttLang = nil
            transcriber?.setLockedLang(nil)
            MTDeviceLid.shared.resume()
        // 松手 / 结束锁定时**立刻收口这一句**（不等 400ms 静音检测）—— 按住说的时间由人控制。
        case "stt-cut":
            transcriber?.cut()
        case "vad-probe":   MTDeviceVad.shared.probe(models: body["models"])
        case "vad-assets":  MTDeviceVad.shared.install(models: body["models"])
        // BEL-327：手动「删掉本地候选再下」的一次性出口（JS 侧限额，见 pack-unit.js）。
        case "vad-reset":   MTDeviceVad.shared.resetCandidate(models: body["models"], req: (body["req"] as? String) ?? "")
#else
        case "lid-probe":   emit(["type": "lid-state", "state": "unsupported", "reason": "runtime"])
        case "lid-pause":
            let locked = body["lang"] as? String
            lockedPttLang = locked
            transcriber?.setLockedLang(locked)
        case "lid-resume":
            lockedPttLang = nil
            transcriber?.setLockedLang(nil)
        case "stt-cut":
            transcriber?.cut()
        case "vad-probe":   emit(["type": "vad-state", "state": "unsupported", "reason": "runtime"])
#endif
        // BEL-415B：端侧 12 语语义轮次检测（Smart Turn BM12，缺包/卸载时静默回退 BEL-408 标准静默窗）。
        case "turn-probe":  MTDeviceSmartTurn.shared.probe(models: body["models"])
        case "turn-assets": MTDeviceSmartTurn.shared.install(models: body["models"])
        // BEL-470：端侧双分支流式语音降噪（GTCRN-2x C=32 v2，仅喂 Silero VAD v5 + Smart Turn BM12）。
        case "se-probe":    MTDeviceSpeechEnhancer.shared.probe(models: body["models"])
        case "se-assets":   MTDeviceSpeechEnhancer.shared.install(models: body["models"])
        // BEL-469：端侧文档与截图版面分析（Egret-Medium CoreML W8A16 CPU_AND_GPU + XY-Cut++）。
        case "doclayout-probe":  MTDeviceDocLayout.shared.probe(models: body["models"])
        case "doclayout-assets": MTDeviceDocLayout.shared.install(models: body["models"])
        case "doclayout-analyze":
            let req = (body["req"] as? String) ?? ""
            let dataUri = (body["dataUri"] as? String) ?? ""
            let ocrLines = (body["lines"] as? [[String: Any]]) ?? []
            MTDeviceDocLayout.shared.analyzeDataUrl(req: req, dataUrl: dataUri, ocrLines: ocrLines) { [weak self] res in
                self?.emit(res)
            }
        // BEL-472：端侧 12+1 语流式标点与边界切分器（零字符改写，不可用时回落 streamCutter）。
        case "punct-probe":  MTDevicePunct.shared.probe(models: body["models"])
        case "punct-assets": MTDevicePunct.shared.install(models: body["models"])
        case "punct-segment":
            let req = (body["req"] as? String) ?? ""
            let text = (body["text"] as? String) ?? ""
            let lang = (body["lang"] as? String) ?? "en"
            let flush = (body["flush"] as? Bool) ?? false
            MTDevicePunct.shared.segment(req: req, text: text, lang: lang, flush: flush) { [weak self] res in
                self?.emit(res)
            }
        // BEL-474：端侧说话人声纹分离与 opt-in 本机自声抑制（CAM++ v2，默认关闭，易失 RAM 聚类）。
        case "speaker-probe":  MTDeviceSpeaker.shared.probe(models: body["models"])
        case "speaker-assets": MTDeviceSpeaker.shared.install(models: body["models"])
        case "speaker-config":
            let on = (body["enabled"] as? Bool) ?? false
            let sup = (body["selfSuppression"] as? Bool) ?? false
            MTDeviceSpeaker.shared.configure(enabled: on, selfSuppression: sup)
        case "speaker-enroll-start":  MTDeviceSpeaker.shared.startEnroll()
        case "speaker-enroll-cancel": MTDeviceSpeaker.shared.cancelEnroll()
        case "speaker-clear-self":    MTDeviceSpeaker.shared.clearSelfVoiceprint()
        case "speaker-reset":         MTDeviceSpeaker.shared.resetSession()
        case "network":    emit(["type": "network", "kind": netKind])
        case "tts-speak":  if (body["backend"] as? String) == "system" { system.speak(body) } else { speech.speak(body) }
        case "tts-stop":   speech.stop(); system.stop()
        case "url-probe":  probeUrl(id: (body["id"] as? String) ?? "", url: (body["url"] as? String) ?? "")
        default: break
        }
    }

    private func strings(_ v: Any?) -> [String] { (v as? [Any])?.compactMap { $0 as? String } ?? [] }

    /// 硬件分档 + 磁盘空间快照（BEL-449 / BEL-455，异步读取磁盘不阻塞主线程）。
    private func emitHwCaps() {
        let caps = MTHardwareCaps.current()
        DispatchQueue.global(qos: .utility).async { [weak self] in
            let appSup = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            let avail = MTStoragePreflight.availableBytes(at: appSup)
            var sizes: [String: Int64] = [:]
#if canImport(SherpaOnnx)
            sizes[MTAsrPackKind.packASenseVoice.rawValue] = MTE1SenseVoice.shared.diskBytes()
            sizes[MTAsrPackKind.packBWhisper.rawValue] = MTE1Whisper.shared.diskBytes()
            sizes[MTAsrPackKind.euParakeet.rawValue] = MTE1Parakeet.shared.diskBytes()
            sizes[MTAsrPackKind.flagshipQwen3.rawValue] = MTE1Qwen3Asr.shared.diskBytes()
#endif
            var msg = caps.toDictionary(availableDiskBytes: avail, packDiskBytes: sizes)
            msg["type"] = "hw-caps"
            self?.emit(msg)
        }
    }

    /// 设置页一键删除指定端侧 ASR 模型包并回传最新磁盘快照（BEL-455）。
    private func asrRemove(pack: String) {
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
#if canImport(SherpaOnnx)
            if pack == MTAsrPackKind.packASenseVoice.rawValue {
                MTE1SenseVoice.shared.removeInstalled()
            } else if pack == MTAsrPackKind.packBWhisper.rawValue {
                MTE1Whisper.shared.removeInstalled()
            } else if pack == MTAsrPackKind.euParakeet.rawValue {
                MTE1Parakeet.shared.removeInstalled()
            } else if pack == MTAsrPackKind.flagshipQwen3.rawValue {
                MTE1Qwen3Asr.shared.removeInstalled()
            }
#endif
            self?.emitHwCaps()
        }
    }

    /// BEL-471 v2：设置页一键卸载单个端侧离线朗读包并回传最新 tts-state（仅当前设备生效）。
    private func ttsRemove(pack: String) {
        let modelsPayload = lastTtsModels
        speech.removePack(pack) { [weak self] _ in
            guard let self else { return }
            if let cached = self.system.cachedLangsIfFresh(), let tiers = self.system.cachedTiersIfFresh() {
                self.speech.probe(models: modelsPayload, systemLangs: cached, systemTiers: tiers)
            } else {
                self.system.langsAsync { [weak self] langs in
                    guard let self else { return }
                    let tiers = self.system.cachedTiersIfFresh() ?? [:]
                    self.speech.probe(models: modelsPayload, systemLangs: langs, systemTiers: tiers)
                }
            }
        }
    }

    // MARK: - 地址可用性探测（learning-design §9.6.1.1）

    /// Range 0-0 的 GET（有的托管不认 HEAD），5 s 超时；2xx 算可用。只回 ok / status，不下内容。
    private func probeUrl(id: String, url: String) {
        guard let u = URL(string: url), u.scheme == "https" else {
            emit(["type": "url-probe", "id": id, "ok": false, "status": 0]); return
        }
        var req = URLRequest(url: u, timeoutInterval: 5)
        req.setValue("bytes=0-0", forHTTPHeaderField: "Range")
        URLSession.shared.dataTask(with: req) { [weak self] _, resp, err in
            let code = (resp as? HTTPURLResponse)?.statusCode ?? 0
            let ok = err == nil && code >= 200 && code < 300
            DispatchQueue.main.async { self?.emit(["type": "url-probe", "id": id, "ok": ok, "status": code]) }
        }.resume()
    }

    // MARK: - 转写（纯自托管 12 语，零 Apple SpeechAnalyzer / 零 5 名额限额 / iOS 16.4+ & macOS 13.3+）

    private func sttProbe(_ body: [String: Any]) {
        let locales = strings(body["locales"])
            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
            .filter { !$0.isEmpty }
        let req = (body["req"] as? String) ?? ""
        let svModels = body["senseVoiceModels"]
        let whModels = body["whisperModels"]
        let caps = MTHardwareCaps.current()

        Task.detached(priority: .userInitiated) { [weak self] in
            guard let self else { return }
#if DEBUG
            let _sp = MTPerfSpans.begin("speech.sttProbe")
            defer { MTPerfSpans.end(_sp) }
#endif
#if canImport(SherpaOnnx)
            let supported = MTAsrRouter.supportedLocales
            let packAOk = MTE1SenseVoice.shared.isInstalled(models: svModels)
            let packBOk = MTE1Whisper.shared.isInstalled(models: whModels)
            var allInstalled = true
            var enginePicks: [String] = []
            var events: [[String: Any]] = []
            for id in locales {
                guard MTAsrRouter.isSupportedLocale(id) else {
                    let ev1: [String: Any] = ["type": "assets-progress", "kind": "stt", "locale": id, "fraction": 0, "state": "unsupported", "req": req]
                    let ev2: [String: Any] = ["type": "stt-state", "state": "unsupported", "reason": "locale", "supported": supported, "req": req]
                    let batch = events + [ev1, ev2]
                    await MainActor.run { [weak self] in
                        for msg in batch { self?.emit(msg) }
                    }
                    return
                }
                let base = MTAsrRouter.baseCode(id)
                let isPackA = MTAsrRouter.packALangs.contains(base)
                let ok = isPackA ? packAOk : packBOk
                enginePicks.append((isPackA ? "sv:" : "wh:") + id)
                if ok {
                    events.append(["type": "assets-progress", "kind": "stt", "locale": id, "fraction": 1, "state": "installed", "req": req])
                } else {
                    allInstalled = false
                    events.append(["type": "assets-progress", "kind": "stt", "locale": id, "fraction": 0, "state": "missing", "req": req])
                }
            }
            let appSup = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            let avail = MTStoragePreflight.availableBytes(at: appSup)
            let sizes: [String: Int64] = [
                MTAsrPackKind.packASenseVoice.rawValue: MTE1SenseVoice.shared.diskBytes(),
                MTAsrPackKind.packBWhisper.rawValue: MTE1Whisper.shared.diskBytes(),
                MTAsrPackKind.euParakeet.rawValue: MTE1Parakeet.shared.diskBytes(),
                MTAsrPackKind.flagshipQwen3.rawValue: MTE1Qwen3Asr.shared.diskBytes(),
            ]
            events.append([
                "type": "stt-state",
                "state": "ready",
                "assets": allInstalled ? "installed" : "missing",
                "supported": supported,
                "engines": enginePicks,
                "hwCaps": caps.toDictionary(availableDiskBytes: avail, packDiskBytes: sizes),
                "req": req,
            ])
            let finalBatch = events
            await MainActor.run { [weak self] in
                for msg in finalBatch { self?.emit(msg) }
            }
#else
            await MainActor.run { [weak self] in
                self?.emit(["type": "stt-state", "state": "unsupported", "reason": "sherpa_unavailable", "req": req])
            }
#endif
        }
    }

    private func sttAssets(_ body: [String: Any]) {
        let locales = strings(body["locales"])
        let req = (body["req"] as? String) ?? ""
        let svModels = body["senseVoiceModels"]
        let whModels = body["whisperModels"]
        let pkModels = body["parakeetModels"]
        let qwModels = body["qwen3Models"]
        let explicitPack = (body["pack"] as? String).flatMap { MTAsrPackKind(rawValue: $0) }

        Task { [weak self] in
            guard let self else { return }
#if canImport(SherpaOnnx)
            let packs: [MTAsrPackKind] = explicitPack.map { [$0] } ?? MTAsrRouter.requiredDefaultPacks(for: locales)
            for pack in packs {
                let targetLocales: [String] = locales.filter { loc in
                    let b = MTAsrRouter.baseCode(loc)
                    return (pack == .packASenseVoice) ? MTAsrRouter.packALangs.contains(b) : MTAsrRouter.packBOnlyLangs.contains(b)
                }
                let notifyLocales = targetLocales.isEmpty ? (locales.isEmpty ? [pack.rawValue] : [locales[0]]) : targetLocales
                var lastEmit = 0.0
                do {
                    let onProgress: (Double) -> Void = { [weak self] frac in
                        let now = Date().timeIntervalSince1970
                        guard frac >= 1.0 || now - lastEmit >= 0.25 else { return }
                        lastEmit = now
                        for loc in notifyLocales {
                            self?.emit(["type": "assets-progress", "kind": "stt", "locale": loc, "fraction": frac, "state": "downloading", "req": req])
                        }
                    }
                    switch pack {
                    case .packASenseVoice:
                        try await MTE1SenseVoice.shared.installAsync(models: svModels, progress: onProgress)
                    case .packBWhisper:
                        try await MTE1Whisper.shared.installAsync(models: whModels, progress: onProgress)
                    case .euParakeet:
                        try await MTE1Parakeet.shared.installAsync(models: pkModels, progress: onProgress)
                    case .flagshipQwen3:
                        try await MTE1Qwen3Asr.shared.installAsync(models: qwModels, progress: onProgress)
                    }
                    for loc in notifyLocales {
                        self.emit(["type": "assets-progress", "kind": "stt", "locale": loc, "fraction": 1, "state": "installed", "req": req])
                    }
                } catch {
                    let code = mtdlCode(error)
                    for loc in notifyLocales {
                        self.emit(["type": "assets-progress", "kind": "stt", "locale": loc, "fraction": 0, "state": "failed", "reason": code, "req": req])
                    }
                    self.emit(["type": "stt-state", "state": "ready", "assets": "missing", "reason": code, "req": req])
                    return
                }
            }
            self.emit(["type": "stt-state", "state": "ready", "assets": "installed", "supported": MTAsrRouter.supportedLocales, "req": req])
#else
            self.emit(["type": "stt-state", "state": "unsupported", "reason": "sherpa_unavailable", "req": req])
#endif
        }
    }

    private func sttStart(_ body: [String: Any]) {
        // 旧的一路静默停掉：`ended` 仅作 `stt-stop` 的回执，不在新 start 里误发。
        mtStopCurrentTranscriber(announce: false)
        let locales = strings(body["locales"])
        guard !locales.isEmpty else { emit(["type": "stt-state", "state": "failed", "reason": "locales"]); return }
        let vadMs = (body["vadMs"] as? Double) ?? 400
        let vadLevel = (body["vadLevel"] as? Double) ?? 0.012
        let emitPolicy = body["emitPolicy"] as? String
        let preferredPack = (body["preferredPack"] as? String).flatMap { MTAsrPackKind(rawValue: $0) }
        let runner = MTSelfHostedTranscriber(
            locales: locales,
            vadMs: vadMs,
            vadLevel: vadLevel,
            senseVoiceModels: body["senseVoiceModels"],
            whisperModels: body["whisperModels"],
            parakeetModels: body["parakeetModels"],
            qwen3Models: body["qwen3Models"],
            preferredPack: preferredPack,
            emitPolicy: emitPolicy)
        runner.emit = { [weak self] in self?.emit($0) }
        runner.setLockedLang(lockedPttLang)
        transcriber = runner
        runner.start()
    }

    private func sttStop() {
        mtStopCurrentTranscriber(announce: true)
    }

    /// 停掉当前 transcriber。`announce` = 是否回一条 `stt-state ended`（只有 stt-stop 要）。
    private func mtStopCurrentTranscriber(announce: Bool) {
        guard let t = transcriber else { return }
        transcriber = nil
        t.stop()
        if announce { emit(["type": "stt-state", "state": "ended"]) }
    }

#if !CHINA
    // MARK: - Grok STT 原生鉴权桥（intl；china 编译剥）

    /// 开一路原生 WebSocket。URL / model / sample_rate / language 都由 JS 拼好传进来；
    /// 这里只加上 Authorization 头，不复制任何业务常量。key 不落日志、不进回执。
    private func grokSttOpen(_ body: [String: Any]) {
        let req = (body["req"] as? String) ?? ""
        guard !req.isEmpty else { return }
        guard let urlString = body["url"] as? String,
              let url = URL(string: urlString),
              let scheme = url.scheme?.lowercased(), scheme == "wss" || scheme == "ws",
              let key = body["apiKey"] as? String, !key.isEmpty else {
            emit(["type": "grok-stt-event", "req": req, "kind": "error", "reason": "ws"])
            return
        }
        // 同一个 req 重开：静默收掉旧的，不向 JS 补发 close（否则会被当成一次掉线）。
        if let old = grokSessions.removeValue(forKey: req) { old.abandon() }
        let locale = (body["locale"] as? String) ?? ""
        let session = MTGrokSttSession(req: req, locale: locale, bridge: self)
        grokSessions[req] = session
        session.start(url: url, key: key)
    }

    /// PCM 是 JS 按 3200 字节整帧切好的 base64；原生只解码、发 binary，不再做帧逻辑。
    private func grokSttPcm(_ body: [String: Any]) {
        guard let req = body["req"] as? String,
              let b64 = body["pcm"] as? String,
              let data = Data(base64Encoded: b64), !data.isEmpty else { return }
        grokSessions[req]?.sendPcm(data)
    }

    private func grokSttCut(_ body: [String: Any]) {
        guard let req = body["req"] as? String else { return }
        grokSessions[req]?.cut()
    }

    private func grokSttClose(_ body: [String: Any]) {
        guard let req = body["req"] as? String else { return }
        grokSessions[req]?.closeByClient()
    }

    /// 会话收尾后从表里摘掉。按对象身份判断，避免同一 req 已被新会话占用时误删新的。
    fileprivate func grokSessionFinished(_ session: MTGrokSttSession) {
        if grokSessions[session.req] === session { grokSessions.removeValue(forKey: session.req) }
    }

    /// 原生 → JS 的统一事件出口：只带 req / kind / 协议字段，永不带 key。
    fileprivate func grokEmit(req: String, payload: [String: Any], locale: String) {
        var msg = payload
        msg["type"] = "grok-stt-event"
        msg["req"] = req
        if !locale.isEmpty { msg["locale"] = locale }
        emit(msg)
    }
#endif

    // MARK: - 原生 → JS

    fileprivate func emit(_ payload: [String: Any]) {
        guard let webView = self.webView,
              let data = try? JSONSerialization.data(withJSONObject: payload),
              let json = String(data: data, encoding: .utf8) else { return }
        DispatchQueue.main.async {
            webView.evaluateJavaScript(
                "window.NativeSpeech && window.NativeSpeech._fromNative(\(json))",
                completionHandler: nil)
        }
    }
}

#if !CHINA
// MARK: - Grok STT 原生鉴权会话（intl；china 编译剥）

/// 一路 Grok STT 的 URLSessionWebSocketTask。
/// 为什么在原生：WKWebView 的 WebSocket 不能自定义请求头，带不上 `Authorization: Bearer`。
/// 业务常量（URL / model / sample_rate / language）由 JS 拼好；这里不复制、不猜。
/// key 的卫生：只存在 `apiKey` 字段里，`finish` / `abandon` 立刻置 nil；不 os_log、不 print、
/// 不放进任何 emit 的 payload 或 reason（失败原因只有协议 id）。
private final class MTGrokSttSession {
    let req: String
    let locale: String
    private weak var bridge: MTSpeechBridge?
    private var task: URLSessionWebSocketTask?
    private var apiKey: String?
    private var closed = false
    private var ready = false
    private var emittedFinals = Set<String>()

    init(req: String, locale: String, bridge: MTSpeechBridge) {
        self.req = req
        self.locale = locale
        self.bridge = bridge
    }

    func start(url: URL, key: String) {
        apiKey = key
        var request = URLRequest(url: url)
        request.setValue("Bearer " + key, forHTTPHeaderField: "Authorization")
        let t = URLSession.shared.webSocketTask(with: request)
        task = t
        t.resume()
        receive()
    }

    func sendPcm(_ data: Data) {
        guard !closed, let t = task else { return }
        t.send(.data(data)) { [weak self] error in
            guard error != nil else { return }
            DispatchQueue.main.async { self?.fail("ws") }
        }
    }

    func cut() {
        sendJSON(["type": "finalize"])
    }

    func closeByClient() {
        guard !closed else { return }
        let t = task
        sendJSON(["type": "audio.done"])
        // 先回 close（JS 的句柄立刻失效），再给 audio.done 一点排空时间，之后收掉底层连接。
        finish(reason: "client", cancel: false)
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) {
            t?.cancel(with: .normalClosure, reason: nil)
        }
    }

    /// 静默丢弃（同一 req 重开时用）：不回 close，不惊动 JS。
    func abandon() {
        guard !closed else { return }
        closed = true
        apiKey = nil
        task?.cancel(with: .goingAway, reason: nil)
        task = nil
    }

    private func sendJSON(_ obj: [String: Any]) {
        guard !closed, let t = task,
              let data = try? JSONSerialization.data(withJSONObject: obj),
              let text = String(data: data, encoding: .utf8) else { return }
        t.send(.string(text)) { [weak self] error in
            guard error != nil else { return }
            DispatchQueue.main.async { self?.fail("ws") }
        }
    }

    private func finish(reason: String, cancel: Bool) {
        guard !closed else { return }
        closed = true
        apiKey = nil
        let t = task
        task = nil
        if cancel, let t = t { t.cancel(with: .normalClosure, reason: nil) }
        bridge?.grokEmit(req: req, payload: ["kind": "close", "reason": reason], locale: locale)
        bridge?.grokSessionFinished(self)
    }

    private func fail(_ reason: String) {
        guard !closed else { return }
        bridge?.grokEmit(req: req, payload: ["kind": "error", "reason": reason], locale: locale)
        finish(reason: "socket", cancel: true)
    }

    private func receive() {
        guard !closed, let t = task else { return }
        t.receive { [weak self] result in
            guard let self = self else { return }
            // 会话状态只在主线程上改（message handler 也在这里），避免 req 表与事件乱序。
            DispatchQueue.main.async {
                guard !self.closed else { return }
                switch result {
                case .failure:
                    self.fail("ws")
                case .success(let message):
                    self.handle(message)
                    self.receive()
                @unknown default:
                    break
                }
            }
        }
    }

    private func handle(_ message: URLSessionWebSocketTask.Message) {
        switch message {
        case .string(let text):
            handleText(text)
        case .data(let data):
            if let text = String(data: data, encoding: .utf8) { handleText(text) }
        @unknown default:
            break
        }
    }

    private func emit(_ kind: String, _ extra: [String: Any] = [:]) {
        var payload = extra
        payload["kind"] = kind
        bridge?.grokEmit(req: req, payload: payload, locale: locale)
    }

    /// 服务端 JSON 按与 JS 步 1 相同的口径映射成 ready / partial / final / error / close。
    private func handleText(_ text: String) {
        guard let data = text.data(using: .utf8),
              let raw = try? JSONSerialization.jsonObject(with: data),
              let msg = raw as? [String: Any] else { return }
        let type = (msg["type"] as? String) ?? ""
        switch type {
        case "transcript.created":
            if ready { return }
            ready = true
            emit("ready")
        case "transcript.partial":
            let body = (msg["text"] as? String) ?? ""
            var payload: [String: Any] = ["text": body, "speech_final": false]
            if let conf = number(msg["conf"]) ?? number(msg["confidence"]) { payload["conf"] = conf }
            addTiming(&payload, msg)
            if (msg["is_final"] as? Bool) == true {
                if !body.isEmpty { emittedFinals.insert(body) }
                payload["speech_final"] = (msg["speech_final"] as? Bool) ?? false
                emit("final", payload)
            } else {
                emit("partial", payload)
            }
        case "transcript.done":
            let body = (msg["text"] as? String) ?? ""
            if !body.isEmpty && !emittedFinals.contains(body) {
                emittedFinals.insert(body)
                var payload: [String: Any] = ["text": body, "speech_final": true]
                if let conf = number(msg["conf"]) ?? number(msg["confidence"]) { payload["conf"] = conf }
                addTiming(&payload, msg)
                emit("final", payload)
            }
            finish(reason: "done", cancel: true)
        case "error":
            // 服务端的 error 文本可能回显 key / 鉴权细节 —— 只报协议 id。
            emit("error", ["reason": "server"])
        default:
            break
        }
    }

    private func addTiming(_ payload: inout [String: Any], _ msg: [String: Any]) {
        guard let start = number(msg["start"]) else { return }
        payload["t0"] = start * 1000
        if let duration = number(msg["duration"]) { payload["t1"] = (start + duration) * 1000 }
    }

    private func number(_ value: Any?) -> Double? {
        if let n = value as? NSNumber { return n.doubleValue }
        if let d = value as? Double { return d }
        if let i = value as? Int { return Double(i) }
        return nil
    }
}
#endif


// MARK: - BEL-408 utterance finalizer (Silero VAD primary + adaptive noise-floor fallback + soft/hard cap)
// Pure Foundation state machine extracted from MTDeviceTranscriber.feed so unit tests
// (scripts/test-utterance-finalizer-bel408.swift) drive the exact production code without CoreAudio.
// Mirrored identically in eval/bench/runners/sa-batch-mac.swift.

enum MTUtteranceCutReason: Equatable {
    case pause
    case softCap
    case hardCap
}

struct MTUtteranceCutDecision: Equatable {
    let cut: Int64
    let reason: MTUtteranceCutReason
}

struct MTUtteranceStepResult {
    let decision: MTUtteranceCutDecision?
    let speechActive: Bool
    let rawSpeech: Bool
    let usedSilero: Bool
    let noiseFloor: Double
    let threshold: Double
}

final class MTUtteranceFinalizer {
    struct Config {
        var vadMs: Double = 400.0
        var vadLevel: Double = 0.012
        var pauseCutMs: Double = 150.0
        /// Soft utterance cap: once reached, finalize on the first live clause pause (`softPauseMs`).
        var maxUtterMs: Double = 7000.0
        /// Hard safety cap for uninterrupted monologues with zero pauses (PIT-61).
        var hardMaxUtterMs: Double = 12000.0
        var softPauseMs: Double = 250.0
        /// Speech hangover for adaptive energy fallback only (Silero already enforces 250ms minSilenceDuration).
        var hangoverMs: Double = 250.0
        /// Minimum raw speech duration (adaptive fallback only) to reject 100ms clicks/pops.
        var minSpeechMs: Double = 200.0
        var onsetRatio: Double = 1.65
        var holdRatio: Double = 1.30
        var floorMargin: Double = 0.004
        var floorWindowMs: Double = 2500.0
        var initFloorCap: Double = 0.032
        var maxNoiseFloor: Double = 0.052
        var recentPauseMaxAgeMs: Double = 1500.0

        init(
            vadMs: Double = 400.0,
            vadLevel: Double = 0.012,
            pauseCutMs: Double = 150.0,
            maxUtterMs: Double = 7000.0,
            hardMaxUtterMs: Double = 12000.0,
            softPauseMs: Double = 250.0,
            hangoverMs: Double = 250.0,
            minSpeechMs: Double = 200.0,
            onsetRatio: Double = 1.65,
            holdRatio: Double = 1.30,
            floorMargin: Double = 0.004,
            floorWindowMs: Double = 2500.0,
            initFloorCap: Double = 0.032,
            maxNoiseFloor: Double = 0.052,
            recentPauseMaxAgeMs: Double = 1500.0
        ) {
            self.vadMs = max(50.0, vadMs)
            self.vadLevel = max(0.0, vadLevel)
            self.pauseCutMs = min(max(50.0, pauseCutMs), self.vadMs)
            self.maxUtterMs = max(1000.0, maxUtterMs)
            self.hardMaxUtterMs = max(self.maxUtterMs, hardMaxUtterMs)
            self.softPauseMs = min(max(50.0, softPauseMs), self.vadMs)
            self.hangoverMs = max(0.0, hangoverMs)
            self.minSpeechMs = max(0.0, minSpeechMs)
            self.onsetRatio = max(1.0, onsetRatio)
            self.holdRatio = max(1.0, min(holdRatio, self.onsetRatio))
            self.floorMargin = max(0.0, floorMargin)
            self.floorWindowMs = max(500.0, floorWindowMs)
            self.initFloorCap = max(self.vadLevel, initFloorCap)
            self.maxNoiseFloor = max(self.initFloorCap, maxNoiseFloor)
            self.recentPauseMaxAgeMs = max(0.0, recentPauseMaxAgeMs)
        }
    }

    let config: Config
    private let lock = NSLock()
    private var floorWindow: [(rms: Double, dtMs: Double)] = []
    private var floorWindowTotalMs: Double = 0
    private var noiseFloor: Double = 0
    private var floorReady = false
    private var inSpeech = false
    private var hangoverLeftMs: Double = 0
    private var speechAccumMs: Double = 0
    private var quietMs: Double = 0
    private var utterMs: Double = 0
    private var spokeSinceFinalize = false
    private var pauseFed: Int64 = 0
    private var pauseAgeMs: Double = 0
    private var utterStartFed: Int64 = 0
    private var lastFinalizedCut: Int64 = 0

    init(config: Config = Config()) {
        self.config = config
    }

    convenience init(vadMs: Double, vadLevel: Double) {
        self.init(config: Config(vadMs: vadMs, vadLevel: vadLevel))
    }

    var currentNoiseFloor: Double {
        lock.lock(); defer { lock.unlock() }
        return noiseFloor
    }

    var currentUtterMs: Double {
        lock.lock(); defer { lock.unlock() }
        return utterMs
    }

    var hasPendingSpeech: Bool {
        lock.lock(); defer { lock.unlock() }
        return spokeSinceFinalize
    }

    func reset() {
        lock.lock(); defer { lock.unlock() }
        floorWindow.removeAll(keepingCapacity: true)
        floorWindowTotalMs = 0
        noiseFloor = 0
        floorReady = false
        inSpeech = false
        hangoverLeftMs = 0
        speechAccumMs = 0
        quietMs = 0
        utterMs = 0
        spokeSinceFinalize = false
        pauseFed = 0
        pauseAgeMs = 0
        utterStartFed = 0
        lastFinalizedCut = 0
    }

    private func updateNoiseFloorLocked(rms: Double, dtMs: Double) {
        let clampedRms = max(0.0, rms)
        floorWindow.append((clampedRms, dtMs))
        floorWindowTotalMs += dtMs
        while floorWindow.count > 1 && (floorWindowTotalMs - floorWindow[0].dtMs) >= config.floorWindowMs {
            floorWindowTotalMs -= floorWindow[0].dtMs
            floorWindow.removeFirst()
        }
        let sorted = floorWindow.map(\.rms).sorted()
        let qIdx = min(sorted.count - 1, max(0, Int(Double(sorted.count - 1) * 0.12)))
        let p90Idx = min(sorted.count - 1, max(0, Int(Double(sorted.count - 1) * 0.90)))
        let qVal = sorted[qIdx]
        let p90Val = sorted[p90Idx]
        let isStationaryNoise = (floorWindowTotalMs >= config.floorWindowMs * 0.8)
            && (p90Val <= config.maxNoiseFloor)
            && (p90Val <= max(qVal, 0.001) * 1.35)
        let scale = max(0.05, min(2.0, dtMs / 100.0))
        if !floorReady {
            noiseFloor = min(qVal, config.initFloorCap)
            floorReady = true
        } else if qVal < noiseFloor {
            let alphaDown = 1.0 - pow(0.50, scale)
            noiseFloor += (qVal - noiseFloor) * alphaDown
        } else if !spokeSinceFinalize || isStationaryNoise {
            let baseUp = (qVal <= noiseFloor * 1.45 || isStationaryNoise) ? 0.15 : 0.06
            let alphaUp = 1.0 - pow(1.0 - baseUp, scale)
            noiseFloor += (qVal - noiseFloor) * alphaUp
        } else {
            // Active modulated speech: ultra-slow upward drift so floor never chases voice energy.
            let alphaUp = 1.0 - pow(1.0 - 0.015, scale)
            noiseFloor += (qVal - noiseFloor) * alphaUp
        }
        noiseFloor = max(0.0, min(noiseFloor, config.maxNoiseFloor))
    }

    func step(rms: Double, dtMs: Double, fed: Int64, sileroSpeech: Bool? = nil) -> MTUtteranceStepResult {
        lock.lock(); defer { lock.unlock() }
        guard dtMs > 0, fed > 0 else {
            return MTUtteranceStepResult(decision: nil, speechActive: false, rawSpeech: false,
                                         usedSilero: sileroSpeech != nil, noiseFloor: noiseFloor, threshold: config.vadLevel)
        }
        updateNoiseFloorLocked(rms: rms, dtMs: dtMs)

        let onsetThr = max(config.vadLevel, noiseFloor * config.onsetRatio + config.floorMargin)
        let holdThr = max(config.vadLevel * 0.75, noiseFloor * config.holdRatio + config.floorMargin * 0.5)
        let activeThr = (inSpeech && spokeSinceFinalize) ? holdThr : onsetThr

        let usedSilero: Bool
        let rawSpeech: Bool
        let speechActive: Bool

        if let silero = sileroSpeech {
            // Silero VAD already enforces minSpeechDuration=0.25s and minSilenceDuration=0.25s.
            usedSilero = true
            rawSpeech = silero
            speechActive = silero
            inSpeech = silero
            hangoverLeftMs = 0
        } else {
            usedSilero = false
            rawSpeech = rms > activeThr
            if rawSpeech {
                inSpeech = true
                hangoverLeftMs = config.hangoverMs
                speechActive = true
            } else if hangoverLeftMs > 0 {
                hangoverLeftMs = max(0.0, hangoverLeftMs - dtMs)
                speechActive = true
                if hangoverLeftMs == 0 { inSpeech = false }
            } else {
                inSpeech = false
                speechActive = false
            }
        }

        if speechActive {
            quietMs = 0
            if usedSilero {
                spokeSinceFinalize = true
                speechAccumMs += dtMs
            } else if rawSpeech {
                speechAccumMs += dtMs
                if speechAccumMs >= config.minSpeechMs {
                    spokeSinceFinalize = true
                }
            }
            if spokeSinceFinalize {
                utterMs += dtMs
                if pauseFed > utterStartFed { pauseAgeMs += dtMs }
            }
        } else {
            quietMs += dtMs
            if spokeSinceFinalize {
                utterMs += dtMs
                if pauseFed > utterStartFed { pauseAgeMs += dtMs }
            } else {
                speechAccumMs = 0
            }
            if quietMs >= config.pauseCutMs {
                pauseFed = fed
                pauseAgeMs = 0
            }
        }

        guard spokeSinceFinalize else {
            return MTUtteranceStepResult(decision: nil, speechActive: speechActive, rawSpeech: rawSpeech,
                                         usedSilero: usedSilero, noiseFloor: noiseFloor, threshold: activeThr)
        }

        let byPause = quietMs >= config.vadMs
        let bySoftCap = (utterMs >= config.maxUtterMs) && (quietMs >= config.softPauseMs)
        let byHardCap = utterMs >= config.hardMaxUtterMs

        guard byPause || bySoftCap || byHardCap else {
            return MTUtteranceStepResult(decision: nil, speechActive: speechActive, rawSpeech: rawSpeech,
                                         usedSilero: usedSilero, noiseFloor: noiseFloor, threshold: activeThr)
        }

        let reason: MTUtteranceCutReason
        let rawCut: Int64
        if byPause {
            reason = .pause
            rawCut = fed
        } else if bySoftCap {
            reason = .softCap
            rawCut = fed
        } else {
            reason = .hardCap
            let hasRecentPause = (pauseFed > utterStartFed) && (pauseAgeMs <= config.recentPauseMaxAgeMs)
            rawCut = hasRecentPause ? pauseFed : fed
        }

        spokeSinceFinalize = false
        quietMs = 0
        utterMs = 0
        speechAccumMs = 0
        hangoverLeftMs = 0
        inSpeech = false
        pauseAgeMs = 0

        let maxCut = fed > 1 ? (fed - 1) : fed
        let cut = max(1, min(rawCut, maxCut))
        utterStartFed = cut
        guard cut > lastFinalizedCut else {
            return MTUtteranceStepResult(decision: nil, speechActive: speechActive, rawSpeech: rawSpeech,
                                         usedSilero: usedSilero, noiseFloor: noiseFloor, threshold: activeThr)
        }
        lastFinalizedCut = cut
        return MTUtteranceStepResult(decision: MTUtteranceCutDecision(cut: cut, reason: reason),
                                     speechActive: speechActive, rawSpeech: rawSpeech,
                                     usedSilero: usedSilero, noiseFloor: noiseFloor, threshold: activeThr)
    }

    /// Manual utterance cut (e.g. PTT release via `stt-cut`). Returns nil if no speech occurred (P-06).
    func manualCut(fed: Int64) -> Int64? {
        lock.lock(); defer { lock.unlock() }
        guard spokeSinceFinalize || speechAccumMs >= 80.0, fed > lastFinalizedCut else { return nil }
        spokeSinceFinalize = false
        quietMs = 0
        utterMs = 0
        speechAccumMs = 0
        hangoverLeftMs = 0
        inSpeech = false
        pauseAgeMs = 0
        utterStartFed = fed
        lastFinalizedCut = fed
        return fed
    }
}
// MARK: - END BEL-408 utterance finalizer


// MARK: - BEL-337 device emit gate (mirrors app/listen-core.js makeDeviceEmitGate)
// Decide-case fixture source of truth: test/fixtures/bel337-device-emit-decide.json (JS tests).
// Swift keeps the same hard gates + sameStretch winner rule; scoring uses script/length/conf
// without embedding filler-word dictionaries (zero-copy gate forbids those literals here).
// BEL-20 PLAN-v8 + 实现补遗：en 路纯标点塌陷（punct 硬拒）的受控 partial 补救、
// 2000 ms 定段上限初值、会话级独立 enEmitted 重叠防护（R1-R17 含 B15）、E0 / R0 生命周期。
// BEL-454：无 iOS 26 依赖，原生下探至 iOS 16.4 / macOS 13.3。
final class MTDeviceEmitGate {
    private let holdMs: Double
    private let rescueSettleMs: Double
    private let rescuePartialTtlMs: Double = 2500.0
    private let ellipsisCollapseTtlMs: Double = 12_000.0
    private let rescueContinuedGapMs: Int = 1000
    private let nowMsProvider: () -> Double
    private let scheduleAfterProvider: (Double, @escaping () -> Void) -> () -> Void
    private let dispatchEmitProvider: (@escaping () -> Void) -> Void
    private let lock = NSLock()
    private var pending: [Item] = []
    private var recent: [Item] = []
    private let recentMax = 12
    private let latinMinConf = 0.4
    private let stretchRatio = 0.5
    // BEL-350：跨语种（!en）覆盖英文补救候选的分层门槛（同语种 en 与 Dictation conf<0 仍任意正交叠即覆盖）。
    private let crossCoverStrongConf = 0.7
    private let crossCoverWeakFloorConf = 0.40
    private let crossCoverMergedRatio = 0.30
    // BEL-20 PLAN-v8 接口 5：独立会话级 enEmitted（绝不复用 recentMax = 12 的 recent）。
    private var enEmitted: [[String]] = []
    private var lastEnPartial: PartialSnap? = nil
    private var pendingRescues: [RescueCandidate] = []
    /// BEL-370: PTT 激活侧锁定语种（base code，如 "en"/"zh"；nil = 自动双语模式，与 BEL-20 基线完全一致）。
    private var lockedLang: String? = nil
    /// 只读诊断钩子（供单测 / Debug 观测原因码；默认 nil 零开销）。
    var onRescueDiag: ((String, String) -> Void)?

    private struct PartialSnap {
        let text: String
        let normWords: [String]
        let monoMs: Double
        var consumed: Bool
    }

    private final class RescueCandidate {
        let locale: String
        let p0: String
        let p0Words: [String]
        let t0: Int
        let t1: Int
        let basePayload: [String: Any]
        var active = true
        var cancelTimer: (() -> Void)?
        var weakCrossIntervals: [(Int, Int)] = []
        var weakCrossCjk = 0
        var weakCrossLetters = 0
        init(locale: String, p0: String, p0Words: [String], t0: Int, t1: Int, basePayload: [String: Any]) {
            self.locale = locale; self.p0 = p0; self.p0Words = p0Words
            self.t0 = t0; self.t1 = t1; self.basePayload = basePayload
        }
    }

    private final class Item {
        let locale: String
        let text: String
        let conf: Double
        let t0: Int?
        let t1: Int?
        var payload: [String: Any]
        var pending = false
        var emitted = false
        var dropped = false
        var cancelTimer: (() -> Void)?
        init(locale: String, text: String, conf: Double, t0: Int?, t1: Int?, payload: [String: Any]) {
            self.locale = locale; self.text = text; self.conf = conf
            self.t0 = t0; self.t1 = t1; self.payload = payload
        }
    }

    init(
        holdMs: Double,
        rescueSettleMs: Double = 2.0,
        nowMs: @escaping () -> Double = { Double(DispatchTime.now().uptimeNanoseconds) / 1_000_000.0 },
        scheduleAfter: @escaping (Double, @escaping () -> Void) -> () -> Void = { delay, fn in
            let work = DispatchWorkItem(block: fn)
            DispatchQueue.main.asyncAfter(deadline: .now() + delay, execute: work)
            return { work.cancel() }
        },
        dispatchEmit: @escaping (@escaping () -> Void) -> Void = { fn in DispatchQueue.main.async(execute: fn) }
    ) {
        self.holdMs = holdMs
        self.rescueSettleMs = rescueSettleMs
        self.nowMsProvider = nowMs
        self.scheduleAfterProvider = scheduleAfter
        self.dispatchEmitProvider = dispatchEmit
    }

    /// BEL-370: 识别多词英文半句塌陷成「单个英文词 + 省略号」(如 `Turn left right after the elevator.` -> `the...`)。
    /// 窄条件：尾随 >=2 个点或 `…`、零汉字、归一化后恰好 1 个拉丁词 `w`，且未消费、未过期的前序英文 partial
    /// 至少 3 词 / 12 字母并包含 `w`。不触碰 BEL-20 `#67`/`#68`/`#76`（无省略号或单词句点）。
    private func isSingleWordEllipsisCollapse(_ text: String, prior: PartialSnap?, now: Double) -> Bool {
        guard let snap = prior, !snap.consumed else { return false }
        guard (now - snap.monoMs) <= ellipsisCollapseTtlMs else { return false }
        guard snap.normWords.count >= 3, letterCount(snap.text) >= 12 else { return false }
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, cjkCount(trimmed) == 0 else { return false }
        guard trimmed.hasSuffix("..") || trimmed.unicodeScalars.last?.value == 0x2026 else { return false }
        let words = MTDeviceEmitGate.normalizeWords(trimmed)
        guard words.count == 1, let w = words.first, !w.isEmpty else { return false }
        return snap.normWords.contains(w)
    }

    /// BEL-370: 设置 PTT 激活侧语种，使异侧串台无法覆盖或击败用户显式选中的语种。
    func setLockedLang(_ lang: String?) {
        lock.lock(); defer { lock.unlock() }
        let b = lang.map { baseCode($0) } ?? ""
        lockedLang = b.isEmpty ? nil : b
    }

    /// BEL-20 PLAN-v8 接口 4：接收 en 路流式局部结果作为 P0 候选；空串/纯标点/含汉字/单词省略号塌陷不覆写好快照。
    func notePartial(locale: String, text: String) {
        guard baseCode(locale) == "en" else { return }
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, cjkCount(trimmed) == 0, hasLatinLetterStripped(trimmed) else { return }
        let words = MTDeviceEmitGate.normalizeWords(trimmed)
        guard !words.isEmpty else { return }
        lock.lock(); defer { lock.unlock() }
        let now = nowMsProvider()
        if isSingleWordEllipsisCollapse(trimmed, prior: lastEnPartial, now: now) { return }
        if let prev = lastEnPartial, prev.consumed {
            let age = now - prev.monoMs
            if words == prev.normWords && age < rescueSettleMs * 1000.0 { return }
            if age < 200.0 && (isWordPrefix(words, of: prev.normWords) || isWordSuffix(words, of: prev.normWords)) {
                return
            }
        }
        lastEnPartial = PartialSnap(text: trimmed, normWords: words, monoMs: now, consumed: false)
    }

    func offer(_ payload: [String: Any], emit: @escaping ([String: Any]) -> Void) {
        let locale = String(payload["locale"] as? String ?? "")
        let text = String(payload["text"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let conf = (payload["conf"] as? Double) ?? -1
        let t0 = payload["t0"] as? Int
        let t1 = payload["t1"] as? Int
        let item = Item(locale: locale, text: text, conf: conf, t0: t0, t1: t1, payload: payload)
        lock.lock(); defer { lock.unlock() }
        let now = nowMsProvider()
        if baseCode(item.locale) == "en", hasSpan(item),
           isSingleWordEllipsisCollapse(item.text, prior: lastEnPartial, now: now) {
            maybeSchedulePunctRescue(item, maxPartialAgeMs: ellipsisCollapseTtlMs, emit: emit)
            return
        }
        if let rejectReason = hardReject(item) {
            if rejectReason == "punct" { maybeSchedulePunctRescue(item, emit: emit) }
            return
        }
        if !hasSpan(item) { emitNow(item, emit: emit); return }
        if consider(item, emit: emit) { return }
        if !shouldHold(item) { emitNow(item, emit: emit); return }
        item.pending = true
        pending.append(item)
        item.cancelTimer = scheduleAfterProvider(holdMs) { [weak self] in
            guard let self else { return }
            self.lock.lock(); defer { self.lock.unlock() }
            guard item.pending, !item.dropped, !item.emitted else { return }
            if self.consider(item, emit: emit) { return }
            self.unpend(item)
            self.emitNow(item, emit: emit)
        }
    }

    func flush(emit: @escaping ([String: Any]) -> Void) {
        lock.lock(); defer { lock.unlock() }
        let snap = Array(pending)
        for it in snap {
            guard it.pending, !it.dropped, !it.emitted else { continue }
            if consider(it, emit: emit) { continue }
            unpend(it)
            emitNow(it, emit: emit)
        }
        // BEL-20 E0：冲出剩余未取消补救（先复核 covered 与 enEmitted）；不改 JS closeSocket()。
        let rescueSnap = pendingRescues
        pendingRescues.removeAll()
        for cand in rescueSnap {
            cand.cancelTimer?(); cand.cancelTimer = nil
            guard cand.active else { continue }
            cand.active = false
            finalizeRescueCandidate(cand, emit: emit)
        }
    }

    func cancel() {
        lock.lock(); defer { lock.unlock() }
        for it in pending { it.cancelTimer?(); it.cancelTimer = nil; it.pending = false }
        pending.removeAll()
        // BEL-20 R0：单会话彻底清理全部挂起补救定时器、enEmitted 与局部快照。
        for cand in pendingRescues { cand.cancelTimer?(); cand.cancelTimer = nil; cand.active = false }
        pendingRescues.removeAll()
        enEmitted.removeAll()
        lastEnPartial = nil
    }

    private func shouldHold(_ f: Item) -> Bool {
        if weakShape(f.text) { return true }
        if f.conf >= 0 && f.conf < 0.7 { return true }
        let letters = letterCount(f.text)
        if letters > 0 && letters <= 8 && cjkCount(f.text) == 0 { return true }
        return false
    }

    private func hardReject(_ f: Item) -> String? {
        let text = f.text
        if text.isEmpty { return "empty" }
        if !hasLetterOrNumber(text) { return "punct" }
        let want = scriptOfLocale(f.locale)
        let got = dominantScript(text)
        if let want, let got, want != got {
            if !(want == "Han" && got == "Kana") { return "script" }
        }
        if want == "Latin", f.conf >= 0, f.conf < latinMinConf {
            // BEL-370: PTT 显式锁定英文侧时，保留多词完整英文句（>=2 词且 >=8 字母），不因低置信静默丢句。
            if let locked = lockedLang, locked == baseCode(f.locale),
               MTDeviceEmitGate.normalizeWords(text).count >= 2, letterCount(text) >= 8 {
                return nil
            }
            return "conf"
        }
        return nil
    }

    private func hasSpan(_ f: Item) -> Bool {
        guard let a = f.t0, let b = f.t1, a < b else { return false }
        return true
    }

    private func sameStretch(_ a: Item, _ b: Item) -> Bool {
        guard let a0 = a.t0, let a1 = a.t1, let b0 = b.t0, let b1 = b.t1, a0 < a1, b0 < b1 else { return false }
        if !(a0 < b1 && b0 < a1) { return false }
        let dur = Double(min(a1, b1) - max(a0, b0))
        let shorter = Double(min(a1 - a0, b1 - b0))
        return shorter > 0 && dur / shorter >= stretchRatio
    }

    private func baseCode(_ locale: String) -> String {
        String(locale.lowercased().split(separator: "-").first ?? "")
    }

    private func peers(of f: Item) -> [Item] {
        var out: [Item] = []
        let fBase = baseCode(f.locale)
        for o in pending + recent {
            if o === f || o.dropped { continue }
            if baseCode(o.locale) == fBase { continue }
            if let locked = lockedLang, fBase == locked, baseCode(o.locale) != locked { continue }
            if !sameStretch(f, o) { continue }
            out.append(o)
        }
        return out
    }

    @discardableResult
    private func consider(_ f: Item, emit: @escaping ([String: Any]) -> Void) -> Bool {
        for _ in 0..<4 {
            guard !f.dropped, !f.emitted else { return true }
            let list = peers(of: f)
            if list.isEmpty { break }
            var best = list[0]
            for o in list where score(o) > score(best) { best = o }
            resolve(f, best, emit: emit)
        }
        return f.emitted || f.dropped
    }

    private func resolve(_ a: Item, _ b: Item, emit: @escaping ([String: Any]) -> Void) {
        let winner = score(a) >= score(b) ? a : b
        let loser = winner === a ? b : a
        drop(loser)
        if winner.pending { unpend(winner) }
        if !winner.emitted { emitNow(winner, emit: emit) }
    }

    private func emitNow(_ item: Item, emit: @escaping ([String: Any]) -> Void) {
        guard !item.emitted, !item.dropped else { return }
        item.emitted = true
        item.pending = false
        recent.append(item)
        if recent.count > recentMax { recent.removeFirst() }
        let isRescued = (item.payload["rescued"] as? Bool) == true
        let isEn = baseCode(item.locale) == "en"
        if isEn {
            let words = MTDeviceEmitGate.normalizeWords(item.text)
            if !words.isEmpty { enEmitted.append(words) }
            // 接口 4：仅正常 stt-final 放行时消费 lastEnPartial；延迟 2000ms 的补发自身已在建候选时消费，
            // 不得误消费等待期内新到达的下一句 partial。
            if !isRescued, var snap = lastEnPartial { snap.consumed = true; lastEnPartial = snap }
        }
        // BEL-20 接口 2 & 3 + BEL-350：任一放行项实时扫描 pendingRescues，命中合格 covered 或 en continued 立刻取消。
        if let i0 = item.t0, let i1 = item.t1, i0 < i1, !pendingRescues.isEmpty {
            let lockedOutCross = (lockedLang == "en" && !isEn)
            var keep: [RescueCandidate] = []
            for cand in pendingRescues {
                guard cand.active else { continue }
                if lockedOutCross {
                    keep.append(cand)
                    continue
                }
                if i0 < cand.t1 && cand.t0 < i1 {
                    if isImmediateCover(item) {
                        cand.active = false; cand.cancelTimer?(); cand.cancelTimer = nil
                        onRescueDiag?("no-rescue-covered", cand.p0)
                    } else if item.conf >= crossCoverWeakFloorConf {
                        cand.weakCrossIntervals.append((max(cand.t0, i0), min(cand.t1, i1)))
                        cand.weakCrossCjk += cjkCount(item.text)
                        cand.weakCrossLetters += letterCount(item.text)
                        if weakCrossThresholdMet(cand.t1 - cand.t0, intervals: cand.weakCrossIntervals,
                                                 cjk: cand.weakCrossCjk, letters: cand.weakCrossLetters) {
                            cand.active = false; cand.cancelTimer?(); cand.cancelTimer = nil
                            onRescueDiag?("no-rescue-covered", cand.p0)
                        } else {
                            keep.append(cand)
                        }
                    } else {
                        keep.append(cand)
                    }
                } else if isEn && i0 >= cand.t0 && i0 <= cand.t1 + rescueContinuedGapMs {
                    cand.active = false; cand.cancelTimer?(); cand.cancelTimer = nil
                    onRescueDiag?("no-rescue-continued", cand.p0)
                } else {
                    keep.append(cand)
                }
            }
            pendingRescues = keep
        }
        let payload = item.payload
        dispatchEmitProvider { emit(payload) }
    }

    private func drop(_ item: Item) {
        guard !item.dropped else { return }
        item.dropped = true
        if item.pending { unpend(item) }
    }

    private func unpend(_ item: Item) {
        if let i = pending.firstIndex(where: { $0 === item }) { pending.remove(at: i) }
        item.cancelTimer?(); item.cancelTimer = nil
        item.pending = false
    }

    private func score(_ f: Item) -> Double {
        let conf = f.conf >= 0 ? f.conf : 0.5
        if weakShape(f.text) { return 0.05 * conf }
        let cjk = cjkCount(f.text)
        if cjk >= 4 { return 1 + conf }
        let letters = letterCount(f.text)
        if letters >= 12 && conf >= 0.7 { return 1 + conf }
        if cjk >= 1 { return 0.4 + conf }
        return 0.4 + conf * 0.5
    }

    private func weakShape(_ text: String) -> Bool {
        let t = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if t.isEmpty { return true }
        if cjkCount(t) > 0 { return false }
        return letterCount(t) < 2
    }

    private func letterCount(_ text: String) -> Int {
        text.unicodeScalars.filter { CharacterSet.letters.contains($0) || CharacterSet.decimalDigits.contains($0) }.count
    }

    private func cjkCount(_ text: String) -> Int {
        text.unicodeScalars.filter { (0x4E00...0x9FFF).contains($0.value) }.count
    }

    private func hasLetterOrNumber(_ text: String) -> Bool { letterCount(text) > 0 }

    private func scriptOfLocale(_ locale: String) -> String? {
        // Tiny table (zero-copy allowlist). Unknown bases skip the script hard gate.
        let b = baseCode(locale)
        if b == "zh" { return "Han" }
        if b == "en" { return "Latin" }
        return nil
    }

    private func dominantScript(_ text: String) -> String? {
        if cjkCount(text) > 0 { return "Han" }
        if text.unicodeScalars.contains(where: { CharacterSet.letters.contains($0) && $0.value < 0x80 }) { return "Latin" }
        return nil
    }

    // MARK: - BEL-20 PLAN-v8 / BEL-350 纯标点塌陷受控补救、跨语种覆盖分层与 enEmitted 重叠防护

    private func isImmediateCover(_ item: Item) -> Bool {
        if baseCode(item.locale) == "en" { return true }
        if item.conf < 0 || item.conf >= crossCoverStrongConf { return true }
        if cjkCount(item.text) >= 4 { return true }
        return false
    }

    private static func mergedSpanMs(_ intervals: [(Int, Int)]) -> Int {
        guard !intervals.isEmpty else { return 0 }
        let sorted = intervals.sorted { $0.0 == $1.0 ? $0.1 < $1.1 : $0.0 < $1.0 }
        var total = 0
        var cur0 = sorted[0].0
        var cur1 = sorted[0].1
        for iv in sorted.dropFirst() {
            if iv.0 <= cur1 {
                if iv.1 > cur1 { cur1 = iv.1 }
            } else {
                total += cur1 - cur0
                cur0 = iv.0
                cur1 = iv.1
            }
        }
        return total + (cur1 - cur0)
    }

    private func weakCrossThresholdMet(_ candDur: Int, intervals: [(Int, Int)], cjk: Int, letters: Int) -> Bool {
        if cjk >= 4 { return true }
        if cjk == 0 && letters >= 8 { return true }
        guard candDur > 0 else { return false }
        return Double(MTDeviceEmitGate.mergedSpanMs(intervals)) / Double(candDur) >= crossCoverMergedRatio
    }

    private func evaluateRecentCover(_ t0: Int, _ t1: Int) -> (covered: Bool, intervals: [(Int, Int)], cjk: Int, letters: Int) {
        var intervals: [(Int, Int)] = []
        var cjk = 0
        var letters = 0
        for o in recent where !o.dropped {
            if lockedLang == "en", baseCode(o.locale) != "en" { continue }
            guard let o0 = o.t0, let o1 = o.t1, o0 < o1 else { continue }
            guard o0 < t1 && t0 < o1 else { continue }
            if isImmediateCover(o) { return (true, [], 0, 0) }
            if o.conf >= crossCoverWeakFloorConf {
                intervals.append((max(t0, o0), min(t1, o1)))
                cjk += cjkCount(o.text)
                letters += letterCount(o.text)
            }
        }
        let met = weakCrossThresholdMet(t1 - t0, intervals: intervals, cjk: cjk, letters: letters)
        return (met, intervals, cjk, letters)
    }

    private func maybeSchedulePunctRescue(_ item: Item, maxPartialAgeMs: Double? = nil, emit: @escaping ([String: Any]) -> Void) {
        guard baseCode(item.locale) == "en" else { return }
        guard let r0 = item.t0, let r1 = item.t1, r0 < r1 else { return }
        let recentCov = evaluateRecentCover(r0, r1)
        if recentCov.covered {
            onRescueDiag?("no-rescue-covered", item.text)
            return
        }
        guard var snap = lastEnPartial, !snap.consumed else { return }
        let ttl = maxPartialAgeMs ?? rescuePartialTtlMs
        guard (nowMsProvider() - snap.monoMs) <= ttl else { return }
        snap.consumed = true
        lastEnPartial = snap
        let cand = RescueCandidate(locale: item.locale, p0: snap.text, p0Words: snap.normWords,
                                   t0: r0, t1: r1, basePayload: item.payload)
        cand.weakCrossIntervals = recentCov.intervals
        cand.weakCrossCjk = recentCov.cjk
        cand.weakCrossLetters = recentCov.letters
        pendingRescues.append(cand)
        cand.cancelTimer = scheduleAfterProvider(rescueSettleMs) { [weak self] in
            guard let self else { return }
            self.lock.lock(); defer { self.lock.unlock() }
            guard cand.active else { return }
            cand.active = false
            cand.cancelTimer = nil
            if let i = self.pendingRescues.firstIndex(where: { $0 === cand }) { self.pendingRescues.remove(at: i) }
            self.finalizeRescueCandidate(cand, emit: emit)
        }
    }

    private func finalizeRescueCandidate(_ cand: RescueCandidate, emit: @escaping ([String: Any]) -> Void) {
        if weakCrossThresholdMet(cand.t1 - cand.t0, intervals: cand.weakCrossIntervals,
                                 cjk: cand.weakCrossCjk, letters: cand.weakCrossLetters)
            || evaluateRecentCover(cand.t0, cand.t1).covered {
            onRescueDiag?("no-rescue-covered", cand.p0)
            return
        }
        for ew in enEmitted {
            if MTDeviceEmitGate.matchesEmittedPair(ew, cand.p0Words) != nil {
                onRescueDiag?("no-rescue-dup-emitted", cand.p0)
                return
            }
        }
        // BEL-20 接口 1：诚实标 conf = -1.0、rescued = true、alts = []、range_unavailable = true（不编造 approx）。
        var payload = cand.basePayload
        payload["type"] = "stt-final"
        payload["locale"] = cand.locale
        payload["text"] = cand.p0
        payload["conf"] = -1.0
        payload["rescued"] = true
        payload["alts"] = [String]()
        payload["t0"] = cand.t0
        payload["t1"] = cand.t1
        payload["range_quality"] = "unavailable"
        payload["range_unavailable"] = true
        let rescuedItem = Item(locale: cand.locale, text: cand.p0, conf: -1.0,
                               t0: cand.t0, t1: cand.t1, payload: payload)
        onRescueDiag?("rescue-emit", cand.p0)
        emitNow(rescuedItem, emit: emit)
    }

    private func hasLatinLetterStripped(_ text: String) -> Bool {
        for s in text.decomposedStringWithCanonicalMapping.unicodeScalars {
            if s.properties.generalCategory == .nonspacingMark { continue }
            let v = s.value
            if (v >= 0x41 && v <= 0x5A) || (v >= 0x61 && v <= 0x7A) { return true }
        }
        return false
    }

    private func isWordPrefix(_ a: [String], of b: [String]) -> Bool {
        guard a.count <= b.count else { return false }
        for i in 0..<a.count where a[i] != b[i] { return false }
        return true
    }

    private func isWordSuffix(_ a: [String], of b: [String]) -> Bool {
        guard a.count <= b.count else { return false }
        let off = b.count - a.count
        for i in 0..<a.count where a[i] != b[off + i] { return false }
        return true
    }

    /// PLAN-v8 Unicode 规范化：NFD 去组合音标、小写、按字母/数字切词。
    static func normalizeWords(_ text: String) -> [String] {
        guard !text.isEmpty else { return [] }
        var stripped = ""
        stripped.unicodeScalars.reserveCapacity(text.unicodeScalars.count)
        for s in text.decomposedStringWithCanonicalMapping.unicodeScalars {
            if s.properties.generalCategory != .nonspacingMark { stripped.unicodeScalars.append(s) }
        }
        var words: [String] = []
        var cur = ""
        for s in stripped.lowercased().unicodeScalars {
            let cat = s.properties.generalCategory
            let isWordChar: Bool
            switch cat {
            case .uppercaseLetter, .lowercaseLetter, .titlecaseLetter, .modifierLetter, .otherLetter,
                 .decimalNumber, .letterNumber, .otherNumber:
                isWordChar = true
            default:
                isWordChar = false
            }
            if isWordChar {
                cur.unicodeScalars.append(s)
            } else if !cur.isEmpty {
                words.append(cur)
                cur = ""
            }
        }
        if !cur.isEmpty { words.append(cur) }
        return words
    }

    /// PLAN-v8 精确 4 条屈折判定（绝不写「去 e 加 ing」分支，make/making 返回 false）：
    /// 1) +ing  2) 末辅音双写 +ing  3) +ed 或 +d  4) 末辅音双写 +ed
    static func isInflection(_ a: String, _ b: String) -> Bool {
        if a.count == b.count { return false }
        let short = a.count < b.count ? a : b
        let long = a.count < b.count ? b : a
        guard let lastChar = short.last, let lastScalar = lastChar.unicodeScalars.first else { return false }
        if long == short + "ing" || long == short + "ed" || long == short + "d" { return true }
        let v = lastScalar.value
        let isConsonant = (v >= 0x61 && v <= 0x7A) && v != 0x61 && v != 0x65 && v != 0x69 && v != 0x6F && v != 0x75
        if isConsonant {
            let doubled = short + String(lastChar)
            if long == doubled + "ing" || long == doubled + "ed" { return true }
        }
        return false
    }

    private static func isTruncMatch(_ a: String, _ b: String) -> Bool {
        if a.count == b.count || min(a.count, b.count) < 4 { return false }
        let short = a.count < b.count ? a : b
        let long = a.count < b.count ? b : a
        guard long.hasPrefix(short) else { return false }
        return !isInflection(short, long)
    }

    private static func longestContiguousCommon(_ ew: [String], _ pw: [String]) -> Int {
        var best = 0
        for i in 0..<ew.count {
            for j in 0..<pw.count {
                var k = 0
                while i + k < ew.count && j + k < pw.count && ew[i + k] == pw[j + k] { k += 1 }
                if k > best { best = k }
            }
        }
        return best
    }

    /// 条件 3b / 条件 4 延续证据：
    /// 警示（B15/B16 不对称）：截断分支**无**再延续要求（保 S01/S07/Q01/T15）；
    /// 仅相同分支（p == w）要求 eq2 再延续（P0 在 p 后结束，或紧邻后一词 q 对 w' 相同/截断）。
    private static func has3bEvidence(_ ew: [String], _ pw: [String], pIdx: Int, eAfterStart: Int) -> Bool {
        guard pIdx < pw.count else { return false }
        let p = pw[pIdx]
        for wIdx in eAfterStart..<ew.count {
            let w = ew[wIdx]
            if min(p.count, w.count) < 4 { continue }
            if isTruncMatch(p, w) { return true }
            if p == w {
                if pIdx + 1 >= pw.count { return true }
                if wIdx + 1 < ew.count {
                    let q = pw[pIdx + 1]
                    let wNext = ew[wIdx + 1]
                    if q == wNext || isTruncMatch(q, wNext) { return true }
                }
            }
        }
        return false
    }

    /// PLAN-v8 规则 (a) 1-4（含多段任一段命中、条件 4 mid_p0end=false）与规则 (b) 1-2。
    static func matchesEmittedPair(_ ew: [String], _ pw: [String]) -> String? {
        guard !ew.isEmpty, !pw.isEmpty else { return nil }
        if ew.count == 1 {
            let w = ew[0]
            if w.count < 4 { return nil }
            let last = pw[pw.count - 1]
            if last.count >= 4 && (w == last || w.hasPrefix(last) || last.hasPrefix(w)) { return "b1" }
            if pw.count > 1 {
                for idx in 0..<(pw.count - 1) {
                    if isTruncMatch(w, pw[idx]) { return "b2" }
                }
            }
            return nil
        }
        let l = longestContiguousCommon(ew, pw)
        if l >= 3 { return "a1" }
        if l >= 2 && l == ew.count { return "a2" }
        if l == 2 {
            if ew.count >= 3 && pw.count >= 2 {
                for j in 0..<(pw.count - 1) where pw[j] == ew[0] && pw[j + 1] == ew[1] {
                    if j + 2 == pw.count { return "a3a" }
                    if has3bEvidence(ew, pw, pIdx: j + 2, eAfterStart: 2) { return "a3b" }
                }
            }
            if ew.count >= 4 && pw.count >= 2 {
                for i in 1..<(ew.count - 2) {
                    for j in 0..<(pw.count - 1) where pw[j] == ew[i] && pw[j + 1] == ew[i + 1] {
                        if has3bEvidence(ew, pw, pIdx: j + 2, eAfterStart: i + 2) { return "a4" }
                    }
                }
            }
        }
        return nil
    }
}

// MARK: - 设备内置转写已迁至 MTSelfHostedTranscriber（app/native/e1-sensevoice.swift，BEL-451）

// MARK: - 设备内置朗读（sherpa-onnx 离线模型）

/// 模型文件在 Application Support/mt-speech/<dir>/ 下；由 JS 给清单（url + sha256 + size），
/// 这里下载、校验、加载、合成、播放。任何系统上都编译（sherpa 是 iOS 15+），但只在 JS 探过之后才用。
final class MTDeviceSpeech {
    var emit: (([String: Any]) -> Void)?

    private struct Model {
        let lang: String; let dir: String
        let model: String; let tokens: String; let dataDir: String
        // 2026-10-03（高质量语音）：Kokoro 不是 vits 那一套。多出来的四样按 type 取，
        // 缺省即 vits（老条目逐字节不变）。BEL-471 v2 Phase 2 增加 optional 与 langs（支持 Qwen3 10 语与 6 欧语可选包）。
        let type: String
        let voices: String; let dictDir: String; let lexicon: String; let voiceLang: String
        let optional: Bool
        let langs: [String]
        let files: [(path: String, url: String, sha256: String, size: Int)]
    }
    private struct ModelKey: Hashable { let lang: String; let dir: String }
    private var modelsByKey: [ModelKey: Model] = [:]
    private var modelOrder: [ModelKey] = []
#if canImport(SherpaOnnx)
    private var loaded: [String: SherpaOnnxOfflineTtsWrapper] = [:]
#endif
    private let queue = DispatchQueue(label: "mt.speech.tts")
    private var engine: AVAudioEngine?
    private var player: AVAudioPlayerNode?
    private var timePitch: AVAudioUnitTimePitch?
    private var playerRate: Double = 0
    private var currentId = ""
    private var cancelled = false
    private var diskBytesCache: [String: Int64] = [:]

    private func registerModels(_ list: [Model]) {
        for m in list {
            let k = ModelKey(lang: m.lang, dir: m.dir)
            if modelsByKey[k] == nil { modelOrder.append(k) }
            modelsByKey[k] = m
        }
    }

    private func allModels() -> [Model] {
        modelOrder.compactMap { modelsByKey[$0] }
    }

    /// BEL-518：同语种多包路由（Paradee 泰语硬优先；显式 requestedPack 优先；自动默认 Pokka > Kokoro 回退 > Piper）。
    private func resolveModel(lang: String, requestedPack: String) -> Model? {
        let candidates = allModels().filter { $0.lang == lang && $0.type != "qwen3_mlx" && installed($0) }
        guard !candidates.isEmpty else { return nil }
        if !requestedPack.isEmpty, let exact = candidates.first(where: { $0.dir == requestedPack }) {
            return exact
        }
        let rank: (String) -> Int = { t in
            switch t {
            case "paradee": return 0
            case "pokka": return 1
            case "kokoro": return 2
            case "vits": return 3
            default: return 4
            }
        }
        return candidates.min(by: { rank($0.type) < rank($1.type) })
    }

    /// BEL-471 v2：设备本地 TTS 能力分档（Mac 旗舰 Qwen3-TTS 0.6B 严守 Apple Silicon + ≥16 GB + macOS 14+ 门禁）。
    static func ttsCapabilities() -> [String: Any] {
        let caps = MTHardwareCaps.current()
        let osMajor = ProcessInfo.processInfo.operatingSystemVersion.majorVersion
        let supportsFlagship = (caps.platform == "macos" && caps.isAppleSilicon && caps.ramGB >= 16 && osMajor >= 14)
        let reason: String
        if supportsFlagship {
            reason = ""
        } else if caps.platform != "macos" {
            reason = "not_macos"
        } else if !caps.isAppleSilicon {
            reason = "intel_mac"
        } else if caps.ramGB < 16 {
            reason = "ram_below_16gb"
        } else {
            reason = "os_below_14"
        }
        return [
            "platform": caps.platform,
            "ramGB": caps.ramGB,
            "isAppleSilicon": caps.isAppleSilicon,
            "tier": caps.tier.rawValue,
            "osMajor": osMajor,
            "recommendSystemTts": caps.tier == .legacy,
            "supportsMacFlagshipTts": supportsFlagship,
            "flagshipBundleReady": MTMacFlagshipTts.isRuntimeAvailable(),
            "macFlagshipReason": reason,
        ]
    }

    private func dirDiskBytes(_ dir: URL, dirName: String) -> Int64 {
        if let hit = diskBytesCache[dirName] { return hit }
        let fm = FileManager.default
        guard fm.fileExists(atPath: dir.path) else { return 0 }
        var total: Int64 = 0
        if let it = fm.enumerator(at: dir, includingPropertiesForKeys: [.isRegularFileKey, .fileSizeKey]) {
            for case let u as URL in it {
                if let vals = try? u.resourceValues(forKeys: [.isRegularFileKey, .fileSizeKey]),
                   vals.isRegularFile == true, let sz = vals.fileSize {
                    total += Int64(sz)
                }
            }
        }
        diskBytesCache[dirName] = total
        return total
    }

    /// 汇总已知 TTS 模型包的本机安装态与实际磁盘占用（按 dir 去重合并多语共享包，如 pokka-mini-web / kokoro-zh-en / qwen3-tts-06b）。
    func installedPacks() -> [[String: Any]] {
        var byDir: [String: (type: String, langs: Set<String>, installed: Bool)] = [:]
        for m in allModels() {
            let inst = installed(m)
            let covered = (m.type == "qwen3_mlx" && !m.langs.isEmpty) ? m.langs : [m.lang]
            if var cur = byDir[m.dir] {
                for l in covered { cur.langs.insert(l) }
                cur.installed = cur.installed || inst
                byDir[m.dir] = cur
            } else {
                byDir[m.dir] = (type: m.type, langs: Set(covered), installed: inst)
            }
        }
        var out: [[String: Any]] = []
        for dir in byDir.keys.sorted() {
            guard let info = byDir[dir] else { continue }
            let d = root.appendingPathComponent(dir, isDirectory: true)
            let bytes: Int64 = info.installed ? dirDiskBytes(d, dirName: dir) : 0
            out.append([
                "dir": dir,
                "type": info.type,
                "langs": info.langs.sorted(),
                "installed": info.installed,
                "bytes": bytes,
            ])
        }
        return out
    }

    /// 卸载单个端侧离线朗读包：先停播并驱逐常驻内存，再删目录释放空间。
    func removePack(_ pack: String, completion: @escaping (Bool) -> Void) {
        guard !pack.isEmpty, !pack.contains("/"), !pack.contains(".."), pack != "." else {
            DispatchQueue.main.async { completion(false) }
            return
        }
        stop()
        let targetDir = root.appendingPathComponent(pack, isDirectory: true)
        let affectedLangs = Array(Set(allModels().filter { $0.dir == pack }.map { $0.lang }))
        let isPokkaPack = allModels().contains { $0.dir == pack && $0.type == "pokka" } || allModels().isEmpty
        queue.async { [weak self] in
            guard let self else {
                DispatchQueue.main.async { completion(false) }
                return
            }
#if canImport(SherpaOnnx)
            self.loaded.removeValue(forKey: pack)
            for l in affectedLangs { self.loaded.removeValue(forKey: l) }
#endif
#if canImport(onnxruntime)
            MTOrtTtsManager.shared.evict(dirPath: targetDir.path)
#endif
            if isPokkaPack {
                MTPokkaTtsManager.shared.unload()
            }
            MTMacFlagshipTts.shared.evict(dirPath: targetDir.path)
            self.diskBytesCache.removeValue(forKey: pack)
            var removed = true
            if FileManager.default.fileExists(atPath: targetDir.path) {
                do {
                    try FileManager.default.removeItem(at: targetDir)
                } catch {
                    removed = false
                }
            }
            DispatchQueue.main.async {
                for l in affectedLangs {
                    self.emit?(["type": "assets-progress", "kind": "tts", "locale": l, "fraction": 0, "state": "missing"])
                }
                completion(removed)
            }
        }
    }

    private var root: URL {
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        return base.appendingPathComponent("mt-speech", isDirectory: true)
    }

    private func parse(_ v: Any?) -> [Model] {
        guard let list = v as? [[String: Any]] else { return [] }
        return list.compactMap { m in
            guard let lang = m["lang"] as? String, let dir = m["dir"] as? String,
                  let model = m["model"] as? String, let tokens = m["tokens"] as? String,
                  let dataDir = m["dataDir"] as? String, let files = m["files"] as? [[String: Any]] else { return nil }
            let fs = files.compactMap { f -> (String, String, String, Int)? in
                guard let p = f["path"] as? String, let u = f["url"] as? String, let s = f["sha256"] as? String else { return nil }
                return (p, u, s, (f["size"] as? Int) ?? 0)
            }
            let langsArr = (m["langs"] as? [Any])?.compactMap { $0 as? String } ?? [lang]
            return Model(lang: lang, dir: dir, model: model, tokens: tokens, dataDir: dataDir,
                         type: (m["type"] as? String) ?? "vits",
                         voices: (m["voices"] as? String) ?? "",
                         dictDir: (m["dictDir"] as? String) ?? "",
                         lexicon: (m["lexicon"] as? String) ?? "",
                         voiceLang: (m["kokoroLang"] as? String) ?? "",
                         optional: (m["optional"] as? Bool) ?? false,
                         langs: langsArr.isEmpty ? [lang] : langsArr,
                         files: fs)
        }
    }

    private func fileInstalled(_ f: (path: String, url: String, sha256: String, size: Int), in d: URL) -> Bool {
        let fm = FileManager.default
        if f.path.hasSuffix(".zip") || f.path.hasSuffix(".aar") {
            return fm.fileExists(atPath: d.appendingPathComponent(".installed-" + f.sha256.lowercased()).path)
        }
        let p = d.appendingPathComponent(f.path)
        guard let attrs = try? fm.attributesOfItem(atPath: p.path), (attrs[.size] as? Int) == f.size else { return false }
        return true
    }

    /// zip 条目（清单里 path 以 .zip 结尾）解到目录后留一个以 sha256 命名的安装戳；普通文件按大小判。
    /// 三个必需路径（模型 / tokens / 数据目录）也必须在 —— 半个模型等于没有。
    private func installed(_ m: Model) -> Bool {
        let d = root.appendingPathComponent(m.dir, isDirectory: true)
        let fm = FileManager.default
        for f in m.files {
            if !fileInstalled(f, in: d) { return false }
        }
        guard !m.files.isEmpty else { return false }
        let dataOk = m.dataDir.isEmpty || fm.fileExists(atPath: d.appendingPathComponent(m.dataDir).path)
        let lexOk: Bool
        if m.type == "paradee" && !m.lexicon.isEmpty {
            lexOk = fm.fileExists(atPath: d.appendingPathComponent(m.lexicon).path)
        } else if m.type == "kokoro" && m.lexicon.hasSuffix(".bin") {
            lexOk = fm.fileExists(atPath: d.appendingPathComponent(m.lexicon).path)
        } else {
            lexOk = true
        }
        return fm.fileExists(atPath: d.appendingPathComponent(m.model).path)
            && fm.fileExists(atPath: d.appendingPathComponent(m.tokens).path)
            && dataOk
            && lexOk
    }

    /// tts-state 同时带系统语音后端的可用语言（`system` / `systemLangs`）、各语种最高音质档（`systemTiers`）、
    /// 设备 TTS 硬件能力（`ttsCapabilities`）与已装离线包体积（`installedPacks`）。
    func probe(models v: Any?, systemLangs: [String], systemTiers: [String: [String: String]] = [:]) {
#if DEBUG
        let _sp = MTPerfSpans.begin("speech.ttsProbe")
        defer { MTPerfSpans.end(_sp) }
#endif
        let list = parse(v)
        registerModels(list)
        let caps = MTDeviceSpeech.ttsCapabilities()
        let packs = installedPacks()
#if canImport(SherpaOnnx)
        let requiredList = list.filter { !$0.optional }
        let checkList = requiredList.isEmpty ? list : requiredList
        let requiredReady = !checkList.isEmpty && checkList.allSatisfy { installed($0) }
        let langs = loadedLangs()
        var langInstalled: [String: Bool] = [:]
        var langOrder: [String] = []
        for m in list {
            if langInstalled[m.lang] == nil { langOrder.append(m.lang) }
            langInstalled[m.lang] = (langInstalled[m.lang] ?? false) || installed(m)
        }
        for l in langOrder {
            let ok = langInstalled[l] ?? false
            emit?(["type": "assets-progress", "kind": "tts", "locale": l, "fraction": ok ? 1 : 0, "state": ok ? "installed" : "missing"])
        }
        emit?([
            "type": "tts-state",
            "state": requiredReady ? "ready" : "assets",
            "langs": langs,
            "system": true,
            "systemLangs": systemLangs,
            "systemTiers": systemTiers,
            "ttsCapabilities": caps,
            "installedPacks": packs,
        ])
#else
        emit?([
            "type": "tts-state",
            "state": "failed",
            "reason": "no-engine",
            "langs": [],
            "system": true,
            "systemLangs": systemLangs,
            "systemTiers": systemTiers,
            "ttsCapabilities": caps,
            "installedPacks": packs,
        ])
#endif
    }

    /// 逐文件下载 + sha256 校验；任何一个不符 ⇒ 删掉、报 failed，绝不留半个模型。
    func download(models v: Any?) {
        let list = parse(v)
        registerModels(list)
        Task { [weak self] in
            guard let self else { return }
            for m in list where !installed(m) {
                let d = root.appendingPathComponent(m.dir, isDirectory: true)
                var done = 0
                let total = max(m.files.reduce(0) { $0 + $1.size }, 1)
                for f in m.files {
                    if self.fileInstalled(f, in: d) {
                        done += f.size
                        continue
                    }
                    let dst = d.appendingPathComponent(f.path)
                    do {
                        let unpackedEst = Int64(max(f.size * 2, f.size))
                        try MTStoragePreflight.requireSpace(at: d, unpackedBytes: unpackedEst)
                        try FileManager.default.createDirectory(at: dst.deletingLastPathComponent(), withIntermediateDirectories: true)
                        guard let url = URL(string: f.url) else { throw URLError(.badURL) }
                        let before = done
                        var lastEmit = 0.0
                        let emitFn = self.emit
                        let tmp = try await MTDeviceSpeech.fetch(url, expectedSize: Int64(f.size)) { frac in
                            // ≤ 4 次/秒：每个字节回调都过桥会把主线程淹掉
                            let now = Date().timeIntervalSince1970
                            guard now - lastEmit >= 0.25 else { return }
                            lastEmit = now
                            let fraction = (Double(before) + frac * Double(f.size)) / Double(total)
                            DispatchQueue.main.async { emitFn?(["type": "assets-progress", "kind": "tts", "locale": m.lang, "fraction": fraction, "state": "downloading"]) }
                        }
                        do {
                            try MTStreamHash.verifyFile(tmp, expectedSha256: f.sha256, expectedSize: Int64(f.size))
                        } catch {
                            try? FileManager.default.removeItem(at: tmp)
                            throw error
                        }
                        if f.path.hasSuffix(".zip") || f.path.hasSuffix(".aar") {
                            // BEL-455：恒定内存流式解压到同级暂存目录再原子换入，成功后留安装戳；归档本身不留。
                            let parent = d.deletingLastPathComponent()
                            try FileManager.default.createDirectory(at: parent, withIntermediateDirectories: true)
                            let stage = parent.appendingPathComponent(".staging-" + UUID().uuidString, isDirectory: true)
                            do {
                                try MTStreamArchive.extract(fileAt: tmp, archiveName: f.path, into: stage)
                                FileManager.default.createFile(atPath: stage.appendingPathComponent(".installed-" + f.sha256.lowercased()).path, contents: Data())
                                try self.commitStagingDir(stage, dest: d)
                                try? FileManager.default.removeItem(at: tmp)
                            } catch {
                                try? FileManager.default.removeItem(at: stage)
                                try? FileManager.default.removeItem(at: tmp)
                                throw error
                            }
                        } else {
                            try? FileManager.default.removeItem(at: dst)
                            try FileManager.default.moveItem(at: tmp, to: dst)
                        }
                        done += f.size
                        emit?(["type": "assets-progress", "kind": "tts", "locale": m.lang, "fraction": Double(done) / Double(total), "state": "downloading"])
                    } catch {
                        // **不删整个模型目录**（那会把同一次里已经下好的文件一起抹掉，下次从零再来 ——
                        // 而这一次失败很可能只是网络抖了一下），也**不把 `String(describing: error)` 送出去**
                        // —— 真机上那句「Error Domain=NSURLErrorDomain Code=-1005…」就是从这儿去的界面。
                        // 送协议码，人话由 JS 用既有 i18n 键拼（仓库的协议规矩：reasons 是 id，不是文案）。
                        emit?(["type": "assets-progress", "kind": "tts", "locale": m.lang,
                               "fraction": 0, "state": "failed", "reason": mtdlCode(error)])
                        emit?(["type": "tts-state", "state": "failed", "reason": "download", "langs": Array(self.loadedLangs())])
                        return
                    }
                }
                self.diskBytesCache.removeValue(forKey: m.dir)
                emit?(["type": "assets-progress", "kind": "tts", "locale": m.lang, "fraction": 1, "state": "installed"])
            }
            let langs = self.loadedLangs()
            self.emit?([
                "type": "tts-state",
                "state": "ready",
                "langs": langs,
                "ttsCapabilities": MTDeviceSpeech.ttsCapabilities(),
                "installedPacks": self.installedPacks(),
            ])
        }
    }

    /// 带进度的下载（一个模型就是一个几十到一百多 MB 的 zip，「下载完才回调」的接口会让进度条只有 0% 和 100% ——
    /// 2026-09-12 真机实测就是这样）。调用方限频。
    /// **2026-10-04 起走 `MTBackgroundDownloader`**（后台会话 + 断点续传 + 自动重试），
    /// 原因见那个类的注释 —— 真机上最小化 + 断网会以 -1005 收场，而 resume data 明明就在手边。
    static func fetch(_ url: URL, expectedSize: Int64? = nil, progress: @escaping (Double) -> Void) async throws -> URL {
        try await MTBackgroundDownloader.shared.fetch(url, expectedSize: expectedSize, progress: progress)
    }

    private func loadedLangs() -> [String] {
        var out = Set<String>()
        let flagshipAvail = MTMacFlagshipTts.isRuntimeAvailable()
        for m in allModels() where installed(m) {
            if m.type == "qwen3_mlx" {
                if flagshipAvail {
                    let covered = m.langs.isEmpty ? Array(MTMacFlagshipTts.supportedLangs) : m.langs
                    for l in covered { out.insert(l) }
                }
            } else {
                out.insert(m.lang)
            }
        }
        return out.sorted()
    }

    private func commitStagingDir(_ stage: URL, dest: URL) throws {
        if FileManager.default.fileExists(atPath: dest.path) {
            try? FileManager.default.removeItem(at: dest)
        }
        try FileManager.default.moveItem(at: stage, to: dest)
    }

    private func prepareBox(id: String, sampleRate: Double, playbackSpeed: Float = 1.0) -> MTSpeechChunkBox? {
        let player: AVAudioPlayerNode
        do { player = try self.ensurePlayer(rate: sampleRate, playbackSpeed: playbackSpeed) } catch {
            DispatchQueue.main.async { self.emit?(["type": "tts-failed", "id": id, "reason": mtdlCode(error)]) }
            return nil
        }
        let box = MTSpeechChunkBox(player: player, rate: sampleRate)
        box.ttsStream = "tts-\(id)"
        DispatchQueue.main.async { self.emit?(["type": "tts-debug", "id": id, "step": "player"]) }
        box.onFirst = { [weak self] in MTAudioBridge.shared.muteInput = true; self?.emit?(["type": "tts-start", "id": id]) }
        box.isCancelled = { [weak self] in self?.cancelled ?? true }
        return box
    }

    private func finishBox(_ box: MTSpeechChunkBox, id: String, n: Int) {
        DispatchQueue.main.async { self.emit?(["type": "tts-debug", "id": id, "step": "generated", "n": n]) }
        box.finish { [weak self] in
            guard let self else { return }
            MTAudioBridge.shared.muteInput = false
            guard self.currentId == id else { self.emit?(["type": "tts-debug", "id": id, "step": "stale"]); return }
            self.emit?(["type": "tts-end", "id": id])
        }
    }

    func speak(_ body: [String: Any]) {
        guard let id = body["id"] as? String, let text = body["text"] as? String, let lang = body["lang"] as? String else { return }
#if DEBUG
        let _sp = MTPerfSpans.begin("speech.ttsSpeak")
        defer { MTPerfSpans.end(_sp, meta: "device:" + lang) }
#endif
        let rate = (body["rate"] as? Double) ?? 1.0
        let requestedPack = (body["pack"] as? String) ?? ""
        let requestedVoice = (body["voice"] as? String) ?? ""
#if canImport(SherpaOnnx)
        // BEL-471 v2 Phase 2：Mac 旗舰 Qwen3-TTS 0.6B（Apple Silicon + ≥16 GB + macOS 14+，独立加载插件 MTQwen3TTS.bundle）。
        if let qm = allModels().first(where: { $0.type == "qwen3_mlx" && installed($0) }),
           MTMacFlagshipTts.isRuntimeAvailable() {
            let coversLang = qm.langs.contains(lang) || MTMacFlagshipTts.supportedLangs.contains(lang)
            let hasLightForLang = resolveModel(lang: lang, requestedPack: "") != nil
            let useFlagship = coversLang && (requestedPack == qm.dir || (requestedPack.isEmpty && !hasLightForLang))
            if useFlagship {
                cancelled = false
                currentId = id
                emit?(["type": "tts-debug", "id": id, "step": "speak"])
                queue.async { [self] in
                    // 单神经 TTS 内存互斥：切到 Qwen3 前先释放 ONNX / Sherpa 缓存，绝不同时常驻两套神经模型。
                    for k in Array(loaded.keys) { loaded.removeValue(forKey: k) }
#if canImport(onnxruntime)
                    MTOrtTtsManager.shared.unloadAll()
#endif
                    let d = root.appendingPathComponent(qm.dir, isDirectory: true)
                    let clampedSpeed = Float(max(0.5, min(2.0, rate)))
                    guard let box = self.prepareBox(id: id, sampleRate: 24000.0, playbackSpeed: clampedSpeed) else { return }
                    var totalN = 0
                    let sem = DispatchSemaphore(value: 0)
                    var synthOk = false
                    var failReason = "load"
                    MTMacFlagshipTts.shared.synthesize(
                        dir: d,
                        text: text,
                        voice: requestedVoice,
                        language: lang,
                        isCancelled: { [weak self] in self?.cancelled ?? true },
                        onChunk: { ptr, count, _ in
                            totalN += count
                            box.schedule(ptr, count)
                        },
                        completion: { ok, reason in
                            synthOk = ok
                            if !reason.isEmpty { failReason = reason }
                            sem.signal()
                        }
                    )
                    sem.wait()
                    if synthOk || self.cancelled {
                        self.finishBox(box, id: id, n: totalN)
                    } else {
                        MTAudioBridge.shared.muteInput = false
                        DispatchQueue.main.async { self.emit?(["type": "tts-failed", "id": id, "reason": failReason]) }
                    }
                }
                return
            }
        }

        guard let m = resolveModel(lang: lang, requestedPack: requestedPack) else { emit?(["type": "tts-failed", "id": id, "reason": "lang"]); return }
        cancelled = false
        currentId = id
        emit?(["type": "tts-debug", "id": id, "step": "speak"])
        queue.async { [self] in
            // 切回轻量离线包时主动释放 Mac 旗舰模型统一内存。
            MTMacFlagshipTts.shared.unload()
            let d = root.appendingPathComponent(m.dir, isDirectory: true)
            // BEL-505 / BEL-518（domain-design §2.4 规则 17）：纯 Rust CPU+AMX 流式多语 TTS（Pokka Mini 129 MiB）。
            // 硬内存不变量（SYS-4）：装载 Pokka 前必先驱逐 Kokoro / SherpaOnnx 驻留实例，严守单多语 TTS 驻留上限。
            if m.type == "pokka" {
                for k in Array(loaded.keys) { loaded.removeValue(forKey: k) }
#if canImport(onnxruntime)
                MTOrtTtsManager.shared.unloadKokoro()
#endif
                let clampedSpeed = Float(max(0.5, min(2.0, rate)))
                guard let box = self.prepareBox(id: id, sampleRate: 24000.0, playbackSpeed: clampedSpeed) else { return }
                let sharedDict = root.appendingPathComponent("pokka-ja-dict", isDirectory: true)
                let outcome = MTPokkaTtsManager.shared.synthesize(
                    dir: d,
                    lang: lang,
                    text: text,
                    sharedDictDir: sharedDict,
                    isCancelled: { [weak self] in self?.cancelled ?? true }
                ) { ptr, count in
                    box.schedule(ptr, count)
                }
                switch outcome {
                case .ok(let totalN):
                    self.finishBox(box, id: id, n: totalN)
                case .unavailable, .missingJaDict, .unsupportedLang, .failed:
                    MTAudioBridge.shared.muteInput = false
                    DispatchQueue.main.async { self.emit?(["type": "tts-failed", "id": id, "reason": "load"]) }
                }
                return
            }
            // SYS-4：切换到非 Pokka 多语后端（Kokoro / Sherpa）前先卸载 PokkaHandle。
            MTPokkaTtsManager.shared.unload()
#if canImport(onnxruntime)
            // BEL-414（domain-design §2.4 Rule 10）：Paradee 泰语（Apache-2.0 7.5 MB）直推 onnxruntime。
            if m.type == "paradee" {
                guard let box = self.prepareBox(id: id, sampleRate: 24000.0) else { return }
                var totalN = 0
                let ok = MTOrtTtsManager.shared.synthesizeParadee(
                    dir: d, modelFile: m.model, configFile: m.tokens, lexiconFile: m.lexicon,
                    text: text, speed: Float(rate),
                    isCancelled: { [weak self] in self?.cancelled ?? true }
                ) { chunk in
                    totalN += chunk.count
                    chunk.withUnsafeBufferPointer { ptr in
                        if let base = ptr.baseAddress { box.schedule(base, chunk.count) }
                    }
                }
                guard ok else {
                    MTAudioBridge.shared.muteInput = false
                    DispatchQueue.main.async { self.emit?(["type": "tts-failed", "id": id, "reason": "load"]) }
                    return
                }
                self.finishBox(box, id: id, n: totalN)
                return
            }
            // BEL-414 / BEL-471 v2：单句直推 Kokoro-zh-en（K4b 零堆 BML1 mmap + NLTokenizer + voices_7spk.bin）。
            // 硬 RSS 不变量（SYS-4）：直推装载前先驱逐 Sherpa 侧缓存，绝不同时驻留两份 Kokoro。
            if m.type == "kokoro" {
                for k in Array(loaded.keys) { loaded.removeValue(forKey: k) }
                guard let box = self.prepareBox(id: id, sampleRate: 24000.0) else { return }
                let outcome = MTOrtTtsManager.shared.synthesizeKokoro(
                    dir: d, modelFile: m.model, tokensFile: m.tokens, voicesFile: m.voices, lexiconFiles: m.lexicon,
                    lang: lang, text: text, speed: Float(rate),
                    isCancelled: { [weak self] in self?.cancelled ?? true }
                ) { chunk in
                    chunk.withUnsafeBufferPointer { ptr in
                        if let base = ptr.baseAddress { box.schedule(base, chunk.count) }
                    }
                }
                switch outcome {
                case .ok(let totalN):
                    self.finishBox(box, id: id, n: totalN)
                    return
                case .fallbackToSherpa, .failed:
                    // SYS-4：回退 SherpaOnnx 前必须先卸载直推 Kokoro，严守单 Kokoro 驻留上限。
                    MTOrtTtsManager.shared.unloadKokoro()
                    if m.dataDir.isEmpty || m.dictDir.isEmpty {
                        MTAudioBridge.shared.muteInput = false
                        DispatchQueue.main.async { self.emit?(["type": "tts-failed", "id": id, "reason": "load"]) }
                        return
                    }
                }
            }
#endif
            let tts: SherpaOnnxOfflineTtsWrapper
            let loadKey = (m.type == "kokoro") ? m.dir : lang
            if let t = loaded[loadKey] { tts = t } else {
                // 内存封顶（SYS-4）：单引擎驻留上限 —— 切换 Kokoro 或 6 门欧语 Piper 1.5 时先驱逐其余已驻留模型。
                for k in Array(loaded.keys) where k != loadKey { loaded.removeValue(forKey: k) }
#if canImport(onnxruntime)
                MTOrtTtsManager.shared.unloadKokoro()
#endif
                let model: SherpaOnnxOfflineTtsModelConfig
                var ruleFsts = ""
                if m.type == "kokoro" {
                    // Kokoro 多语回退路径（BEL-414 同步热修：挂载包内 FST + en-gb 避开 \U+025a）。
                    let k = sherpaOnnxOfflineTtsKokoroModelConfig(
                        model: d.appendingPathComponent(m.model).path,
                        voices: d.appendingPathComponent(m.voices).path,
                        tokens: d.appendingPathComponent(m.tokens).path,
                        dataDir: d.appendingPathComponent(m.dataDir).path,
                        dictDir: d.appendingPathComponent(m.dictDir).path,
                        lexicon: m.lexicon.split(separator: ",").map { d.appendingPathComponent(String($0)).path }.joined(separator: ","),
                        lang: m.voiceLang)
                    model = sherpaOnnxOfflineTtsModelConfig(kokoro: k, numThreads: 2)
                    let fsts = ["phone-zh.fst", "date-zh.fst", "number-zh.fst"]
                        .map { d.appendingPathComponent($0).path }
                        .filter { FileManager.default.fileExists(atPath: $0) }
                    ruleFsts = fsts.joined(separator: ",")
                } else {
                    let vits = sherpaOnnxOfflineTtsVitsModelConfig(
                        model: d.appendingPathComponent(m.model).path,
                        tokens: d.appendingPathComponent(m.tokens).path,
                        dataDir: m.dataDir.isEmpty ? "" : d.appendingPathComponent(m.dataDir).path)
                    model = sherpaOnnxOfflineTtsModelConfig(vits: vits, numThreads: 2)
                }
                var cfg = sherpaOnnxOfflineTtsConfig(model: model, ruleFsts: ruleFsts, maxNumSentences: 1)
                let t = SherpaOnnxOfflineTtsWrapper(config: &cfg)
                guard t.tts != nil else { DispatchQueue.main.async { self.emit?(["type": "tts-failed", "id": id, "reason": "load"]) }; return }
                loaded[loadKey] = t; tts = t
            }
            guard let box = self.prepareBox(id: id, sampleRate: Double(tts.sampleRate)) else { return }
            let cb: TtsCallbackWithArg = { samples, n, arg in
                let b = Unmanaged<MTSpeechChunkBox>.fromOpaque(arg!).takeUnretainedValue()
                if b.isCancelled() { return 0 }
                if let samples { b.schedule(samples, Int(n)) }
                return 1
            }
            let ptr = Unmanaged.passUnretained(box).toOpaque()
            let sid = (m.type == "kokoro") ? MTKokoroFrontEnd.speakerId(text: text, lang: lang) : 0
            let audio = tts.generateWithCallbackWithArg(text: text, callback: cb, arg: ptr, sid: sid, speed: Float(rate))
            let n = audio.audio != nil ? Int(audio.audio.pointee.n) : -1
            self.finishBox(box, id: id, n: n)
        }
#else
        emit?(["type": "tts-failed", "id": id, "reason": "no-engine"])
#endif
    }

    func stop() {
        cancelled = true
        let id = currentId
        currentId = ""
        player?.stop()
        player?.play()
        MTAudioBridge.shared.muteInput = false
        if !id.isEmpty { emit?(["type": "tts-end", "id": id]) }
    }

    private func ensurePlayer(rate: Double, playbackSpeed: Float = 1.0) throws -> AVAudioPlayerNode {
        if let p = player, let e = engine, e.isRunning, playerRate == rate {
            timePitch?.rate = max(0.5, min(2.0, playbackSpeed))
            return p
        }
        engine?.stop()
#if os(iOS)
        // 会话类别在听译期由 MTAudioBridge 钉为 .playAndRecord；若冷启后直接点设置「试听一句」或单卡朗读，
        // 默认 .soloAmbient 会被实体静音拨片吞声，故仅在非 .playAndRecord / .playback 时升为 .playback。
        let sess = AVAudioSession.sharedInstance()
        if sess.category != .playAndRecord && sess.category != .playback {
            try? sess.setCategory(.playback, mode: .spokenAudio, options: [.mixWithOthers])
        }
        try sess.setActive(true)
#endif
        let e = AVAudioEngine()
        let p = AVAudioPlayerNode()
        let tp = AVAudioUnitTimePitch()
        tp.pitch = 0
        tp.rate = max(0.5, min(2.0, playbackSpeed))
        let fmt = AVAudioFormat(standardFormatWithSampleRate: rate, channels: 1)
        e.attach(p)
        e.attach(tp)
        e.connect(p, to: tp, format: fmt)
        e.connect(tp, to: e.mainMixerNode, format: fmt)
        try e.start()
        p.play()
        engine = e; player = p; timePitch = tp; playerRate = rate
        return p
    }
}

/// 一次合成的块调度器：块一到就排进 playerNode；「播完」按**首块时刻 + 总时长**定时收口。
///
// ─── 系统语音的原生后端 ───────────────────────────────────────────────────────
/// 2026-09-13 真机实证：手机装了婷婷（增强）/ Han（优质）/ Ava（优质）等 16 个高档声音，原生
/// `AVSpeechSynthesisVoice.speechVoices()` 有 209 个，而 WKWebView 的 `speechSynthesis.getVoices()` 只有
/// 70 个、全是 compact / super-compact —— WebKit 那条路永远拿不到增强/优质档。所以 App 里的「设备内置语音」
/// （注册表 `browser`）经这里合成：按 优质 > 增强 > 默认 挑同语言的声音，走 App 自己的音频会话（锁屏可出声）。
/// 协议与 Piper 后端完全相同（tts-speak 带 `backend:"system"` → tts-start / tts-end / tts-failed），JS 不分。
///
/// **2026-10-05（#565 三轮）改走 `write()` 管线**：原来 `synth.speak(u)` 让系统在内部渲染播放，静麦只能
/// 跟着 delegate 回调（didStart/didFinish）走 —— 而那些回调比**实际出声**早/晚（真机：泰语念完仍被自己认成
/// 新句子），中文（Piper）那条自己渲染、自己排队、静麦对齐到「首块出声 + 总样本数」的路从不回声。
/// 现在 `write(_:toBuffer:)` 把合成出的 PCM 块交给**我们**，用与 Piper 完全相同的
/// `MTSpeechChunkBox` + `AVAudioPlayerNode` 播放 —— 系统语音从此走那条从不回声的通道。
final class MTSystemSpeech: NSObject {
    var emit: (([String: Any]) -> Void)?
    private var synth = AVSpeechSynthesizer()
    private var currentId = ""
    private var cancelled = false
    private var engine: AVAudioEngine?
    private var player: AVAudioPlayerNode?
    private var playerRate: Double = 0
    private let cacheLock = NSLock()
    private var cachedLangs: [String]?
    private var cachedTiers: [String: [String: String]]?
    private var cachedLangsAt: TimeInterval = 0
    private var langsWaiters: [([String]) -> Void] = []
    private let langsTtl: TimeInterval = 60.0

    private static func tierName(_ v: AVSpeechSynthesisVoice) -> String {
        switch v.quality {
        case .premium: return "premium"
        case .enhanced: return "enhanced"
        default: return "compact"
        }
    }

    private static func voiceScore(_ v: AVSpeechSynthesisVoice, want: String) -> Int {
        var n = tier(v) * 10
        let id = v.identifier
        if id.hasPrefix("com.apple.voice.") || id.contains("ttsbundle") { n += 2 }
        if id.hasPrefix("com.apple.eloquence.") || id.hasPrefix("com.apple.speech.synthesis.voice.") { n -= 5 }
        if !want.isEmpty && v.language.lowercased() == want { n += 1 }
        return n
    }

    /// 一次遍历枚举系统声音：同时算出可用语言清单 + 各语种当前已装最高档（premium / enhanced / compact）。
    private static func computeLangsAndTiers() -> ([String], [String: [String: String]]) {
        var seen = Set<String>()
        var best: [String: (score: Int, voice: AVSpeechSynthesisVoice)] = [:]
        for v in AVSpeechSynthesisVoice.speechVoices() {
            let base = v.language.split(separator: "-").first.map { String($0).lowercased() } ?? ""
            guard !base.isEmpty else { continue }
            seen.insert(base)
            let sc = voiceScore(v, want: "")
            if let cur = best[base] {
                if sc > cur.score { best[base] = (sc, v) }
            } else {
                best[base] = (sc, v)
            }
        }
        var tiers: [String: [String: String]] = [:]
        for (base, item) in best {
            tiers[base] = [
                "tier": tierName(item.voice),
                "voice": item.voice.name,
                "identifier": item.voice.identifier,
                "language": item.voice.language,
            ]
        }
        return (seen.sorted(), tiers)
    }

    private static func computeLangs() -> [String] {
        return computeLangsAndTiers().0
    }

    func invalidateCache() {
        cacheLock.lock()
        cachedLangs = nil
        cachedTiers = nil
        cachedLangsAt = 0
        cacheLock.unlock()
    }

    func cachedLangsIfFresh() -> [String]? {
        let now = ProcessInfo.processInfo.systemUptime
        cacheLock.lock()
        defer { cacheLock.unlock() }
        if let langs = cachedLangs, (now - cachedLangsAt) < langsTtl { return langs }
        return nil
    }

    func cachedTiersIfFresh() -> [String: [String: String]]? {
        let now = ProcessInfo.processInfo.systemUptime
        cacheLock.lock()
        defer { cacheLock.unlock() }
        if let tiers = cachedTiers, (now - cachedLangsAt) < langsTtl { return tiers }
        return nil
    }

    /// BEL-471 v2：macOS 官方一级跳系统「辅助功能 › 阅读与朗读 / 朗读内容」设置（Ventura–Tahoe 实测直达）；
    /// iOS/iPadOS 严禁私有 App-Prefs:（Guideline 2.5.1），返回 ios_manual_only。
    func openSystemVoices() -> (ok: Bool, reason: String) {
#if os(macOS)
        let candidates = [
            "x-apple.systempreferences:com.apple.Accessibility-Settings.extension?SpokenContent",
            "x-apple.systempreferences:com.apple.preference.universalaccess?SpokenContent",
        ]
        for raw in candidates {
            if let url = URL(string: raw), NSWorkspace.shared.open(url) {
                return (true, "")
            }
        }
        return (false, "open_failed")
#elseif os(iOS)
        return (false, "ios_manual_only")
#else
        return (false, "unsupported")
#endif
    }

    /// 后台计算系统语音语言清单与各语种最高音质档并缓存 60s（并发冷探针合并，避免主线程卡顿 80–104ms）。
    func langsAsync(_ completion: @escaping ([String]) -> Void) {
        if let cached = cachedLangsIfFresh(), cachedTiersIfFresh() != nil {
            completion(cached)
            return
        }
        cacheLock.lock()
        let shouldFetch = langsWaiters.isEmpty
        langsWaiters.append(completion)
        cacheLock.unlock()
        guard shouldFetch else { return }
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            let (result, tiers) = MTSystemSpeech.computeLangsAndTiers()
            guard let self else { return }
            let now = ProcessInfo.processInfo.systemUptime
            self.cacheLock.lock()
            self.cachedLangs = result
            self.cachedTiers = tiers
            self.cachedLangsAt = now
            let waiters = self.langsWaiters
            self.langsWaiters.removeAll()
            self.cacheLock.unlock()
            DispatchQueue.main.async {
                for w in waiters { w(result) }
            }
        }
    }

    /// 有声音的语言（小写、去地区），给 JS 判「这个语言原生能不能读」。
    func langs() -> [String] {
        if let cached = cachedLangsIfFresh() { return cached }
        let (result, tiers) = MTSystemSpeech.computeLangsAndTiers()
        let now = ProcessInfo.processInfo.systemUptime
        cacheLock.lock()
        cachedLangs = result
        cachedTiers = tiers
        cachedLangsAt = now
        cacheLock.unlock()
        return result
    }

    private static func tier(_ v: AVSpeechSynthesisVoice) -> Int {
        switch v.quality { case .premium: return 3; case .enhanced: return 2; default: return 1 }
    }
    /// 选声：用户在设置里点过的（identifier 与 WebKit 的 voiceURI 同一命名空间）最优先；否则同语言里
    /// 优质 > 增强 > 默认，正牌人声（com.apple.voice.* / ttsbundle）压过 eloquence / 音效声，地区全等再加一分。
    static func pick(lang: String, preferred: String) -> AVSpeechSynthesisVoice? {
        let all = AVSpeechSynthesisVoice.speechVoices()
        let want = lang.lowercased()
        let base = want.split(separator: "-").first.map(String.init) ?? want
        let cands = all.filter { $0.language.lowercased() == want || $0.language.lowercased().hasPrefix(base + "-") || $0.language.lowercased() == base }
        if !preferred.isEmpty, let v = cands.first(where: { $0.identifier == preferred }) { return v }
        func score(_ v: AVSpeechSynthesisVoice) -> Int {
            var n = tier(v) * 10
            let id = v.identifier
            if id.hasPrefix("com.apple.voice.") || id.contains("ttsbundle") { n += 2 }
            if id.hasPrefix("com.apple.eloquence.") || id.hasPrefix("com.apple.speech.synthesis.voice.") { n -= 5 }
            if v.language.lowercased() == want { n += 1 }
            return n
        }
        return cands.max { score($0) < score($1) }
    }

    func speak(_ body: [String: Any]) {
        guard let id = body["id"] as? String, let text = body["text"] as? String, let lang = body["lang"] as? String else { return }
#if DEBUG
        let _sp = MTPerfSpans.begin("speech.ttsSpeak")
        defer { MTPerfSpans.end(_sp, meta: "system:" + lang) }
#endif
        let rate = (body["rate"] as? Double) ?? 1.0
        let preferred = (body["voice"] as? String) ?? ""
        guard let voice = MTSystemSpeech.pick(lang: lang, preferred: preferred) else { emit?(["type": "tts-failed", "id": id, "reason": "lang"]); return }
        cancelled = false
        currentId = id
        synth.stopSpeaking(at: .immediate)   // 也终止在途的 write()（合成即刻停）
#if os(iOS)
        // 会话类别在听译期由 MTAudioBridge 钉为 .playAndRecord；冷启直接点「试听一句」时若仍为默认
        // .soloAmbient 会被实体静音拨片静音，故仅在非 .playAndRecord / .playback 时升为 .playback。
        let sess = AVAudioSession.sharedInstance()
        if sess.category != .playAndRecord && sess.category != .playback {
            try? sess.setCategory(.playback, mode: .spokenAudio, options: [.mixWithOthers])
        }
        try? sess.setActive(true)
#endif
        let u = AVSpeechUtterance(string: text)
        u.voice = voice
        u.rate = min(AVSpeechUtteranceMaximumSpeechRate, max(AVSpeechUtteranceMinimumSpeechRate, AVSpeechUtteranceDefaultSpeechRate * Float(rate)))
        // 与 Piper 同一条管线：write() 把合成的 PCM 块交给**我们**，排进自己的 AVAudioPlayerNode，
        // 静麦由 MTSpeechChunkBox 对齐到「首块出声 + 总样本数/采样率」—— 不再猜 delegate 回调的时机。
        var box: MTSpeechChunkBox?
        synth.write(u) { [weak self] buffer in
            guard let self else { return }
            // 空块 = 合成结束（write() 的收尾信号）
            guard let pcm = buffer as? AVAudioPCMBuffer, pcm.frameLength > 0, pcm.floatChannelData != nil else {
                box?.finish { MTAudioBridge.shared.muteInput = false
                    guard self.currentId == id else { return }
                    self.emit?(["type": "tts-end", "id": id]) }
                return
            }
            if self.cancelled { return }
            if box == nil {
                do {
                    let (p, r) = try self.ensurePlayer(rate: pcm.format.sampleRate)
                    let b = MTSpeechChunkBox(player: p, rate: r); b.ttsStream = "tts-\(id)"
                    b.onFirst = { MTAudioBridge.shared.muteInput = true; self.emit?(["type": "tts-start", "id": id]) }
                    b.isCancelled = { self.cancelled }
                    box = b
                } catch {
                    self.currentId = ""
                    self.emit?(["type": "tts-failed", "id": id, "reason": mtdlCode(error)])
                    return
                }
            }
            let n = Int(pcm.frameLength)
            let chs = Int(pcm.format.channelCount)
            if chs > 1 {
                var mono = [Float](repeating: 0, count: n)
                for c in 0..<chs {
                    let src = pcm.floatChannelData![c]
                    for i in 0..<n { mono[i] += src[i] / Float(chs) }
                }
                box?.schedule(mono, n)
            } else {
                box?.schedule(pcm.floatChannelData![0], n)
            }
        }
    }

    func stop() {
        cancelled = true
        let id = currentId
        currentId = ""
        synth.stopSpeaking(at: .immediate)
        player?.stop()
        player?.play()
        MTAudioBridge.shared.muteInput = false
        if !id.isEmpty { emit?(["type": "tts-end", "id": id]) }
    }

    /// 与 MTSpeech.ensurePlayer 同一套：引擎/播放器按**这一嗓音的采样率**建（write() 的块原样排入，
    /// 不做重采样 —— 采样率只有拿到第一块才知道，所以引擎在第一块到达时才建）。
    private func ensurePlayer(rate: Double) throws -> (AVAudioPlayerNode, Double) {
        if let p = player, let e = engine, e.isRunning, playerRate == rate { return (p, rate) }
        engine?.stop()
        let e = AVAudioEngine()
        let p = AVAudioPlayerNode()
        e.attach(p)
        e.connect(p, to: e.mainMixerNode, format: AVAudioFormat(standardFormatWithSampleRate: rate, channels: 1))
        try e.start()
        p.play()
        engine = e; player = p; playerRate = rate
        return (p, rate)
    }
}

/// 2026-09-12 真机实证：tts-start 发了、tts-end 永远不发，自动朗读的队列在第二句上永远等着（手点
/// 「朗读」只等开始所以看着正常）。真因是**生命周期**：box 是队列块里的局部量，generate 一返回就被
/// 释放，弱引用的完成回调全打在 nil 上 —— 不是音频会话的问题。现在回调与定时器都强引用 box 到落定。
/// 两个信号谁先到谁算，只落定一次：播放完成回调，和「首块出声时刻 + 总样本数 / 采样率」的定时器
/// （块比实时快得多地按序排入，所以这个估计是准的；回调若失灵也有它兜底）。
final class MTSpeechChunkBox {
    private let player: AVAudioPlayerNode
    private let rate: Double
    var ttsStream = "tts"   // §0.4.1 诊断录音：speak() 侧按语言+序号命名（mic 与 tts 区分、多轮不混）
    private var chunks = 0
    private var pending = 0
    private var frames = 0
    private var audibleFrames = 0
    private var firstAt: Date?
    private var finished = false
    private var settled = false
    private var onDone: (() -> Void)?
    private let lock = NSLock()
    var onFirst: (() -> Void)?
    var isCancelled: () -> Bool = { false }

    init(player: AVAudioPlayerNode, rate: Double) { self.player = player; self.rate = rate }

    func schedule(_ samples: UnsafePointer<Float>, _ n: Int) {
        guard n > 0, let fmt = AVAudioFormat(standardFormatWithSampleRate: rate, channels: 1) else { return }
        // BEL-380：定位本块最后一个有声样本，既剔除整句缓冲末尾 0.5–1.5s 尾随静音，
        // 也在流式分块时按实际有声尾部估算 finish() 剩余时长，避免「播放中」滞留。
        var lastAudible = -1
        let threshold: Float = 0.003
        for i in stride(from: n - 1, through: 0, by: -1) {
            if abs(samples[i]) > threshold {
                lastAudible = i
                break
            }
        }
        let tailFrames = Int(rate * 0.12)
        // 仅对整句大块（≥0.5s，如 Kokoro/Piper 一次产出）裁掉尾随静音；流式小块保留句间停顿。
        let keep: Int = (n >= Int(rate * 0.5) && lastAudible >= 0) ? min(n, lastAudible + 1 + tailFrames) : n
        guard keep > 0, let buf = AVAudioPCMBuffer(pcmFormat: fmt, frameCapacity: AVAudioFrameCount(keep)) else { return }
        buf.frameLength = AVAudioFrameCount(keep)
        memcpy(buf.floatChannelData![0], samples, keep * MemoryLayout<Float>.size)
        // §0.4.1 诊断录音（2026-10-06）：TTS 合成 PCM 的采集点 —— 所有引擎（vits/kokoro/
        // 系统语音）都经这里进播放器。默认关，写失败静默。
        MTDiagAudio.shared.write(ttsStream, buf)
        lock.lock()
        let baseFrame = frames
        chunks += 1; pending += 1; frames += keep
        if lastAudible >= 0 {
            audibleFrames = min(frames, baseFrame + lastAudible + 1 + tailFrames)
        }
        let first = chunks == 1
        if first { firstAt = Date() }
        lock.unlock()
        if first { DispatchQueue.main.async { self.onFirst?() } }
        // 强引用：box 是 speak() 那个队列块里的局部量，generate 一返回它就会被释放 —— 弱引用的回调
        // 与定时器全都打在 nil 上，tts-end 永远不发（2026-09-12 真机抓到：tts-start 有、tts-end 无）。
        // 回调持有它到播放结束为止，之后随之释放，不泄漏。
        player.scheduleBuffer(buf, completionCallbackType: .dataPlayedBack) { _ in self.played() }
    }

    private func settle() {
        lock.lock(); let go = !settled && finished; if go { settled = true }; let cb = onDone; lock.unlock()
        if go { DispatchQueue.main.async { cb?() } }
    }
    private func played() {
        lock.lock(); pending -= 1; let done = finished && pending <= 0; lock.unlock()
        if done { settle() }
    }

    func finish(_ done: @escaping () -> Void) {
        lock.lock()
        onDone = done; finished = true
        let readyNow = chunks == 0 || pending <= 0
        let effectiveFrames = audibleFrames > 0 ? min(frames, audibleFrames) : frames
        let remaining = max(0, Double(effectiveFrames) / rate - (firstAt.map { Date().timeIntervalSince($0) } ?? 0))
        lock.unlock()
        if readyNow { settle(); return }
        DispatchQueue.main.asyncAfter(deadline: .now() + remaining + 0.08) { self.settle() }   // 同上：强引用
    }
}

// MARK: - 最小 zip 解包（stored / deflate），给离线模型包用
//
// Foundation 没有解 zip 的 API；模型包一个 60 MB 的 onnx + 三百多个 espeak 小文件，逐文件下载不像话。
// 这里只认 zip 的中央目录（名字、方法、压缩/原始大小、本地头偏移），deflate 用系统的 Compression
// 框架（raw deflate = COMPRESSION_ZLIB 的 buffer 接口）。不认加密、不认 zip64 —— 模型包不需要。
import Compression

enum MTZip {
    struct Entry { let name: String; let method: UInt16; let compSize: Int; let size: Int; let offset: Int }
    enum Err: Error { case bad(String) }

    /// BEL-455：优先走文件流式解包（恒定内存，支持 ZIP64 与 AppleArchive `.aar`）。
    static func extract(fileAt url: URL, archiveName: String = "", into dir: URL) throws {
        try MTStreamArchive.extract(fileAt: url, archiveName: archiveName, into: dir)
    }

    static func extract(_ data: Data, into dir: URL) throws {
        let fm = FileManager.default
        try fm.createDirectory(at: dir, withIntermediateDirectories: true)
        for e in try entries(data) {
            // 防 zip-slip：条目名不许跳出目录
            let clean = e.name.split(separator: "/").filter { $0 != ".." && $0 != "." && !$0.isEmpty }.joined(separator: "/")
            guard !clean.isEmpty else { continue }
            let dst = dir.appendingPathComponent(clean)
            if e.name.hasSuffix("/") { try fm.createDirectory(at: dst, withIntermediateDirectories: true); continue }
            try fm.createDirectory(at: dst.deletingLastPathComponent(), withIntermediateDirectories: true)
            let body = try payload(data, e)
            try body.write(to: dst, options: .atomic)
        }
    }

    private static func u16(_ d: Data, _ i: Int) -> Int { Int(d[i]) | (Int(d[i + 1]) << 8) }
    private static func u32(_ d: Data, _ i: Int) -> Int { u16(d, i) | (u16(d, i + 2) << 16) }

    static func entries(_ d: Data) throws -> [Entry] {
        // End of central directory：从尾部找签名 0x06054b50
        var eocd = -1
        var i = d.count - 22
        let stop = max(0, d.count - 22 - 65_536)
        while i >= stop { if u32(d, i) == 0x06054b50 { eocd = i; break }; i -= 1 }
        guard eocd >= 0 else { throw Err.bad("eocd") }
        let count = u16(d, eocd + 10), cdOff = u32(d, eocd + 16)
        var out: [Entry] = []
        var p = cdOff
        for _ in 0..<count {
            guard p + 46 <= d.count, u32(d, p) == 0x02014b50 else { throw Err.bad("cdir") }
            let method = UInt16(u16(d, p + 10)), comp = u32(d, p + 20), size = u32(d, p + 24)
            let nlen = u16(d, p + 28), xlen = u16(d, p + 30), clen = u16(d, p + 32), off = u32(d, p + 42)
            guard p + 46 + nlen <= d.count, let name = String(data: d.subdata(in: (p + 46)..<(p + 46 + nlen)), encoding: .utf8) else { throw Err.bad("name") }
            out.append(Entry(name: name, method: method, compSize: comp, size: size, offset: off))
            p += 46 + nlen + xlen + clen
        }
        return out
    }

    static func payload(_ d: Data, _ e: Entry) throws -> Data {
        guard e.offset + 30 <= d.count, u32(d, e.offset) == 0x04034b50 else { throw Err.bad("local") }
        let nlen = u16(d, e.offset + 26), xlen = u16(d, e.offset + 28)
        let start = e.offset + 30 + nlen + xlen
        guard start + e.compSize <= d.count else { throw Err.bad("range") }
        let raw = d.subdata(in: start..<(start + e.compSize))
        if e.method == 0 { return raw }
        guard e.method == 8 else { throw Err.bad("method") }
        if e.size == 0 { return Data() }
        var out = Data(count: e.size)
        let n = out.withUnsafeMutableBytes { (dst: UnsafeMutableRawBufferPointer) -> Int in
            raw.withUnsafeBytes { (src: UnsafeRawBufferPointer) -> Int in
                compression_decode_buffer(dst.bindMemory(to: UInt8.self).baseAddress!, e.size,
                                          src.bindMemory(to: UInt8.self).baseAddress!, raw.count, nil, COMPRESSION_ZLIB)
            }
        }
        guard n == e.size else { throw Err.bad("inflate") }
        return out
    }
}

/// 下载委托：进度按字节比例回调；完成时把临时文件挪到自己的位置再落定（回调返回后系统就删它）。
/// 后台可续传的下载器（2026-10-04，真机 -1005 之后）。
///
/// 为什么不是「起一个一次性会话、下完就丢」：那个会话活在调用栈里，App 一挂起就被冻住 ——
/// 真机上最小化 + 断网收场是 `NSURLErrorDomain -1005`，而 UserInfo 里**明明带着 11862 字节的
/// `NSURLSessionDownloadTaskResumeData`**，我们却既没用它、也没给用户留出路（停在一个失败态等人再点）。
///
/// 所以：① **background** 配置的会话 —— 传输由系统守护进程代跑，App 挂起/被回收都不影响；
/// ② 失败先留 **resume data**，再按退避**自动重试**（只有网络类才重试：校验不过、HTTP 4xx 重试一万次也一样）；
/// ③ 重试期间**不动界面**（不发明细、也不报失败）⇒ 用户看到的是「还在下」。
///
/// 不往界面送任何错误原文 —— 只送协议码（见 `mtdlCode`），人话由 JS 用既有 i18n 键拼。
final class MTBackgroundDownloader: NSObject, URLSessionDownloadDelegate {
    static let shared = MTBackgroundDownloader()

    private struct Job {
        let url: URL
        let expectedSize: Int64?            // BEL-327：清单声明大小（nil/0 = 未知）
        let progress: (Double) -> Void
        let completion: (Result<URL, Error>) -> Void
        let attempt: Int
    }

    private var jobs: [Int: Job] = [:]
    private let q = DispatchQueue(label: "mt.speech.download")
    private var session: URLSession!

    /// 重试节奏：2s / 5s / 15s / 60s / 120s，之后每 5 分钟，最多 20 次（≈ 100 分钟）。
    /// 为什么给这么长：这两个包是**首启硬门**，而网络中断常是过隧道/切网，几十秒就回来。
    private static let backoff: [TimeInterval] = [2, 5, 15, 60, 120]
    private static let maxAttempts = 20

    private override init() {
        super.init()
        let cfg = URLSessionConfiguration.background(withIdentifier: "com.belliedmonkeytranslator.mt-speech.download")
        cfg.isDiscretionary = false          // 「蜂窝也行，你自己定」⇒ 不等 Wi-Fi
        cfg.sessionSendsLaunchEvents = true
        cfg.waitsForConnectivity = true      // 系统等到网络回来自动继续，不必我们轮询
        cfg.timeoutIntervalForResource = 3600
        session = URLSession(configuration: cfg, delegate: self, delegateQueue: nil)
    }

    /// `expectedSize` 来自清单（`files[].size`）。给了就在返回临时文件之前核对 HTTP 状态、
    /// Content-Type、声明长度与实际字节数；BEL-327 要的是「不是模型正文就别拿去哈希」。
    func fetch(_ url: URL, expectedSize: Int64? = nil, progress: @escaping (Double) -> Void) async throws -> URL {
        try await withCheckedThrowingContinuation { c in
            q.async {
                self.start(url, attempt: 0, resumeData: nil, expectedSize: expectedSize, progress: progress) { r in c.resume(with: r) }
            }
        }
    }

    private func start(_ url: URL, attempt: Int, resumeData: Data?, expectedSize: Int64?, progress: @escaping (Double) -> Void,
                       completion: @escaping (Result<URL, Error>) -> Void) {
        let task: URLSessionDownloadTask
        if let rd = resumeData, !rd.isEmpty {
            task = session.downloadTask(withResumeData: rd)   // ← 断点续传：接着下，不从零开始
        } else {
            task = session.downloadTask(with: url)
        }
        jobs[task.taskIdentifier] = Job(url: url, expectedSize: expectedSize, progress: progress, completion: completion, attempt: attempt)
        task.resume()
    }

    private func settle(_ task: URLSessionTask, _ r: Result<URL, Error>) {
        var job: Job?
        q.sync { job = jobs.removeValue(forKey: task.taskIdentifier) }
        job?.completion(r)
    }

    func urlSession(_ s: URLSession, downloadTask: URLSessionDownloadTask,
                    didWriteData bytesWritten: Int64, totalBytesWritten: Int64, totalBytesExpectedToWrite: Int64) {
        var p: ((Double) -> Void)?
        q.sync { p = jobs[downloadTask.taskIdentifier]?.progress }
        guard totalBytesExpectedToWrite > 0, let p else { return }
        p(Double(totalBytesWritten) / Double(totalBytesExpectedToWrite))
    }

    func urlSession(_ s: URLSession, downloadTask: URLSessionDownloadTask, didFinishDownloadingTo location: URL) {
        var job: Job?
        q.sync { job = jobs[downloadTask.taskIdentifier] }
        let status = (downloadTask.response as? HTTPURLResponse)?.statusCode ?? 0
        let mime = downloadTask.response?.mimeType
        let declared = downloadTask.response?.expectedContentLength ?? -1
        let attrs = try? FileManager.default.attributesOfItem(atPath: location.path)
        let actual = (attrs?[.size] as? NSNumber)?.int64Value ?? 0
        // BEL-327：先过闸（HTTP / 明显非模型 Content-Type / 大小 / 短响应），再交给
        // 调用方的 Data(contentsOf:)+sha256。闸门失败在这里就删临时文件并收尾。
        do {
            try MTModelDownloadGate.validate(status: status, mime: mime,
                                             expectedSize: job?.expectedSize ?? 0,
                                             declaredLength: declared, actualSize: actual,
                                             head: MTModelDownloadGate.readHead(location))
        } catch {
            try? FileManager.default.removeItem(at: location)
            settle(downloadTask, .failure(error)); return
        }
        let keep = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        do { try FileManager.default.moveItem(at: location, to: keep); settle(downloadTask, .success(keep)) }
        catch { settle(downloadTask, .failure(error)) }
    }

    func urlSession(_ s: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        guard let error else { return }
        var job: Job?
        q.sync { job = jobs[task.taskIdentifier] }
        guard let job else { return }
        guard mtdlRetryable(error), job.attempt + 1 < Self.maxAttempts else {
            if let status = (task.response as? HTTPURLResponse)?.statusCode,
               (100...599).contains(status), !(200..<300).contains(status) {
                settle(task, .failure(MTModelGateFailure.http(status))); return
            }
            settle(task, .failure(error)); return
        }
        // 手边的 resume data —— 真机上就是这个字段带着 11862 字节，以前被我们丢掉了。
        let rd = (error as NSError).userInfo[NSURLSessionDownloadTaskResumeData] as? Data
        let n = job.attempt + 1
        let delay = (n - 1) < Self.backoff.count ? Self.backoff[n - 1] : 300
        q.asyncAfter(deadline: .now() + delay) {
            self.q.sync { _ = self.jobs.removeValue(forKey: task.taskIdentifier) }
            self.start(job.url, attempt: n, resumeData: rd, expectedSize: job.expectedSize, progress: job.progress) { r in job.completion(r) }
        }
    }
}

/// 可重试的失败：网络类。校验不过、HTTP 4xx 这类重试没有意义（重试一万次也一样）。
private func mtdlRetryable(_ error: Error) -> Bool {
    let e = error as NSError
    guard e.domain == NSURLErrorDomain else { return false }
    switch e.code {
    case NSURLErrorNetworkConnectionLost, NSURLErrorNotConnectedToInternet,
         NSURLErrorTimedOut, NSURLErrorCannotConnectToHost, NSURLErrorCannotFindHost,
         NSURLErrorDataNotAllowed, NSURLErrorSecureConnectionFailed,
         NSURLErrorDNSLookupFailed, NSURLErrorInternationalRoamingOff:
        return true
    default: return false
    }
}

/// 下载失败 ⇒ **协议码**（不是文案、也不是系统原文）。人话由 JS 用既有 i18n 键拼。
func mtdlCode(_ error: Error) -> String {
    // BEL-327：下载闸门自己的归因（http / sha）优先。非 2xx / 非模型正文 = http；
    // 声明大小不符 / 短响应 = sha（既有 hash 分桶）。
    if let gate = error as? MTModelGateFailure { return gate.protocolCode }
    let e = error as NSError
    guard e.domain == NSURLErrorDomain else { return "load" }
    switch e.code {
    case NSURLErrorCannotDecodeContentData:
        return "sha"                       // 我校验对不上（download() 里自己抛的）
    case NSURLErrorNetworkConnectionLost, NSURLErrorNotConnectedToInternet,
         NSURLErrorTimedOut, NSURLErrorCannotConnectToHost, NSURLErrorCannotFindHost,
         NSURLErrorDataNotAllowed, NSURLErrorDNSLookupFailed, NSURLErrorInternationalRoamingOff:
        return "offline"
    case NSURLErrorBadServerResponse, NSURLErrorBadURL, NSURLErrorUnsupportedURL:
        return "http"
    default:
        return "load"
    }
}

// MARK: - 语种识别（LID，§9.6.1.3，2026-10-07）

/// 端上 LID：sherpa-onnx 的 SLID（whisper tiny）。听译里「这段是哪门语言」由它判 ——
/// **取代手写文字系 / 置信度那套规则**（那条路在「两路识别器都给同一段音频两种解读」时没有判据）。
/// 同一段麦克风 PCM（`micSink`）顺手喂进来，逐句判定，把语言码发给 JS（`lid-result {lang}`）。
/// 模型与 TTS 同一条下载/校验通道（sha256 钉住），落在 Application Support/mt-lid/<dir>/。
#if canImport(SherpaOnnx)
final class MTDeviceLid {
    static let shared = MTDeviceLid()
    var emit: (([String: Any]) -> Void)?

    private struct Model {
        let dir: String
        let encoder: String
        let decoder: String
        let files: [(path: String, url: String, sha256: String, size: Int)]
        let engine: String              // "ecapa"（**默认**：SpeechBrain ECAPA CoreML）| "whisper"（开发开关，sherpa SLID）
        let trace: Bool                 // 只记录：开时发 lid-trace（开发开关，不改行为）
        let cpuOnly: Bool               // ECAPA：只走 CPU（排查计算单元争用）
        let langs: [String]             // ECAPA：只比用户选的这两门
        let threshold: Float            // ECAPA：|LLR| 过它才定
        let rewriteFix: Bool            // ECAPA：轻量修正开关（`lidRewriteFix`，L-16 做对比用）
    }
    private var models: [Model] = []
    private var slid: SherpaOnnxSpokenLanguageIdentificationWrapper?
    private var ecapa: MTEcapaLid?      // 见 app/native/lid-ecapa.swift（默认 LID 引擎）
    private var lastTraceSeq = 0        // 已发出的 lid-trace 判定序号（去重）
    /// 每路的 partial 改写次数（本句内）与最近一条 final 的 conf —— 轻量修正用（用户拍板 ③）。
    private var partialCount: [String: Int] = [:]
    private var partialLast: [String: String] = [:]
    private var finalConf: [String: Double] = [:]

    /// 由转写器在每条 partial/final 上调用（**只记录**，不影响识别）。
    func noteText(locale: String, isFinal: Bool, conf: Double, text: String) {
        q.async { [weak self] in
            guard let self else { return }
            let b = String(locale.split(separator: "-").first ?? "").lowercased()
            if isFinal { self.finalConf[b] = conf; return }
            // 「改写次数」= 该路 partial 文本**变过多少次**（不是条数）—— 稳定的一路改得少。
            if self.partialLast[b] != text { self.partialLast[b] = text; self.partialCount[b, default: 0] += 1 }
        }
    }
    /// 按住说 / 点一下期间**暂停判定**（2026-10-08）：语言由人指定，判词只会是噪声。
    /// 暂停不是「关掉」—— 音频照常喂进来，只是不判、不发事件；恢复后从下一句重新累积。
    private var paused = false
    private let q = DispatchQueue(label: "mt.lid")
    private var buf: [Float] = []                 // 本句累计的 16k 单声道
    private let maxSamples = 16000 * 20           // 只留最近 20s（模型也只用 <30s）
    private var conv: AVAudioConverter?
    private var lastLive = 0.0        // 上一次「边说边判」的时刻
    private let latestLangLock = NSLock()
    private var _latestDecidedLang = ""
    /// 供纯自托管转写器线程安全读取最近一次 ECAPA/SLID 语种判词（零队列阻塞）。
    var latestDecidedLang: String {
        latestLangLock.lock(); defer { latestLangLock.unlock() }
        return _latestDecidedLang
    }
    private var lastLang = "" {         // 上一次判出的语言（变了才发 lid-live）
        didSet {
            latestLangLock.lock()
            _latestDecidedLang = lastLang
            latestLangLock.unlock()
        }
    }
    private var sawSpeech = false     // 本句累计里有没有过话音（静音不判）
    private var quietRun = 0          // 连续没话音的样本数（超过阈值就不再累计）
    private let fmt16 = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: 16000, channels: 1, interleaved: false)
    private var root: URL {
        FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("mt-lid", isDirectory: true)
    }

    private func parse(_ v: Any?) -> [Model] {
        guard let list = v as? [[String: Any]] else { return [] }
        return list.compactMap { m in
            guard let dir = m["dir"] as? String else { return nil }
            let engine = (m["engine"] as? String) ?? "whisper"
            let langs = (m["langs"] as? [String]) ?? []
            let threshold = Float((m["threshold"] as? Double) ?? 6.0)
            let fs = (m["files"] as? [[String: Any]] ?? []).compactMap { f -> (String, String, String, Int)? in
                guard let p = f["path"] as? String, let u = f["url"] as? String, let s = f["sha256"] as? String else { return nil }
                return (p, u, s, (f["size"] as? Int) ?? 0)
            }
            // ECAPA 的产物是一个 .mlmodelc 目录，没有 encoder/decoder 两个文件名
            let cpuOnly = (m["cpuOnly"] as? Bool) ?? false
            let trace = (m["trace"] as? Bool) ?? false
            let rewriteFix = (m["rewriteFix"] as? Bool) ?? true
            if engine == "ecapa" { return Model(dir: dir, encoder: "", decoder: "", files: fs, engine: engine, trace: trace, cpuOnly: cpuOnly, langs: langs, threshold: threshold, rewriteFix: rewriteFix) }
            guard let enc = m["encoder"] as? String, let dec = m["decoder"] as? String else { return nil }
            return Model(dir: dir, encoder: enc, decoder: dec, files: fs, engine: engine, trace: trace, cpuOnly: cpuOnly, langs: langs, threshold: threshold, rewriteFix: rewriteFix)
        }
    }
    private func installed(_ m: Model) -> Bool {
        let d = root.appendingPathComponent(m.dir, isDirectory: true)
        let fm = FileManager.default
        for f in m.files where f.path.hasSuffix(".zip") || f.path.hasSuffix(".aar") {
            guard fm.fileExists(atPath: d.appendingPathComponent(".installed-" + f.sha256.lowercased()).path) else { return false }
        }
        if m.engine == "ecapa" {
            // BEL-454：优先识别跨 OS ONNX (`ecapa_12lang_v3.onnx`)，同时兼容旧版 CoreML `.mlmodelc` 目录。
            let hasOnnx = fm.fileExists(atPath: d.appendingPathComponent("ecapa_12lang_v3.onnx").path)
            let hasCoreML = fm.fileExists(atPath: d.appendingPathComponent("SpeechBrainECAPAVoxLingua107.mlmodelc").path)
            return (hasOnnx || hasCoreML)
                && fm.fileExists(atPath: d.appendingPathComponent("labels.json").path)
        }
        return !m.files.isEmpty
            && fm.fileExists(atPath: d.appendingPathComponent(m.encoder).path)
            && fm.fileExists(atPath: d.appendingPathComponent(m.decoder).path)
    }

    func probe(models v: Any?) {
        let parsed = parse(v)
        let ok = parsed.contains(where: installed)
        emit?(["type": "assets-progress", "kind": "lid", "locale": "lid", "fraction": ok ? 1 : 0,
               "state": ok ? "installed" : "missing"])
        emit?(["type": "lid-state", "state": ok ? "ready" : "assets"])
        q.async { [weak self] in
            guard let self else { return }
            self.models = parsed
            if ok { self.load() }
        }
    }

    /// 逐文件下载 + sha256 校验（与 `MTDeviceSpeech.download` 同一形状）。
    func install(models v: Any?) {
        models = parse(v)
        Task { [weak self] in
            guard let self else { return }
            for m in self.models where !self.installed(m) {
                let d = self.root.appendingPathComponent(m.dir, isDirectory: true)
                var done = 0
                let total = max(m.files.reduce(0) { $0 + $1.size }, 1)
                var staging: URL?
                for f in m.files {
                    do {
                        let unpackedEst = Int64(max(f.size * 2, f.size))
                        try MTStoragePreflight.requireSpace(at: d, unpackedBytes: unpackedEst)
                        guard let url = URL(string: f.url) else { throw URLError(.badURL) }
                        let before = done
                        var lastEmit = 0.0
                        let emitFn = self.emit
                        let tmp = try await MTDeviceSpeech.fetch(url, expectedSize: Int64(f.size)) { frac in
                            let now = Date().timeIntervalSince1970
                            guard now - lastEmit >= 0.25 else { return }
                            lastEmit = now
                            let fraction = (Double(before) + frac * Double(f.size)) / Double(total)
                            DispatchQueue.main.async { emitFn?(["type": "assets-progress", "kind": "lid", "locale": "lid", "fraction": fraction, "state": "downloading"]) }
                        }
                        do {
                            try MTStreamHash.verifyFile(tmp, expectedSha256: f.sha256, expectedSize: Int64(f.size))
                        } catch {
                            try? FileManager.default.removeItem(at: tmp)
                            throw error
                        }
                        // M-05 / H5 / BEL-455：**流式校验通过 → 流式解到同级暂存目录 → 原子换入**。
                        let parent = d.deletingLastPathComponent()
                        try FileManager.default.createDirectory(at: parent, withIntermediateDirectories: true)
                        let stage = parent.appendingPathComponent(".staging-" + UUID().uuidString, isDirectory: true)
                        staging = stage
                        try MTStreamArchive.extract(fileAt: tmp, archiveName: f.path, into: stage)
                        FileManager.default.createFile(atPath: stage.appendingPathComponent(".installed-" + f.sha256.lowercased()).path, contents: Data())
                        if FileManager.default.fileExists(atPath: d.path) { try? FileManager.default.removeItem(at: d) }
                        try FileManager.default.moveItem(at: stage, to: d)
                        staging = nil
                        try? FileManager.default.removeItem(at: tmp)
                        done += f.size
                        emit?(["type": "assets-progress", "kind": "lid", "locale": "lid", "fraction": Double(done) / Double(total), "state": "downloading"])
                    } catch {
                        if let s = staging { try? FileManager.default.removeItem(at: s) }
                        emit?(["type": "assets-progress", "kind": "lid", "locale": "lid", "fraction": 0, "state": "failed", "reason": mtdlCode(error)])
                        emit?(["type": "lid-state", "state": "failed"])
                        return
                    }
                }
                emit?(["type": "assets-progress", "kind": "lid", "locale": "lid", "fraction": 1, "state": "installed"])
            }
            emit?(["type": "lid-state", "state": "ready"])
            load()
        }
    }

    /// 建 SLID（模型装好了才有；幂等）。
    func load() {
        if let m = models.first(where: { installed($0) && $0.engine == "ecapa" }) {
            guard ecapa == nil else { return }
            let d = root.appendingPathComponent(m.dir, isDirectory: true)
            let e = MTEcapaLid()
            if e.load(dir: d, langs: m.langs, threshold: m.threshold, cpuOnly: m.cpuOnly, rewriteFix: m.rewriteFix) {
                e.trace = m.trace
                ecapa = e
                emit?(["type": "lid-state", "state": "ready", "engine": "ecapa"])
            } else {
                emit?(["type": "lid-state", "state": "assets", "engine": "ecapa"])
            }
            return
        }
        guard slid == nil, let m = models.first(where: installed) else { return }
        let d = root.appendingPathComponent(m.dir, isDirectory: true)
        let w = sherpaOnnxSpokenLanguageIdentificationWhisperConfig(
            encoder: d.appendingPathComponent(m.encoder).path,
            decoder: d.appendingPathComponent(m.decoder).path)
        var c = sherpaOnnxSpokenLanguageIdentificationConfig(whisper: w)
        slid = SherpaOnnxSpokenLanguageIdentificationWrapper(config: &c)
    }

    func reset() { q.async { [weak self] in
        self?.buf.removeAll(keepingCapacity: true)
        self?.lastLang = ""
        self?.lastLive = 0
        self?.sawSpeech = false
        self?.quietRun = 0
        self?.ecapa?.reset()
    } }

    /// 暂停 / 恢复判定（按住说期间）。回一条 `lid-paused` 供 DiagLog 与测试断言。
    func pause() {
        q.async { [weak self] in
            guard let self else { return }
            self.paused = true
            self.buf.removeAll(keepingCapacity: true)   // 丢掉没判完的半句：它属于「上一句」
            self.ecapa?.reset()
            DispatchQueue.main.async { self.emit?(["type": "lid-paused", "on": 1]) }
        }
    }
    func resume() {
        q.async { [weak self] in
            guard let self else { return }
            self.paused = false
            self.lastLang = ""                          // 恢复后重新判（判词不会沿用暂停前那句）
            self.buf.removeAll(keepingCapacity: true)
            self.ecapa?.reset()
            DispatchQueue.main.async { self.emit?(["type": "lid-paused", "on": 0]) }
        }
    }

    /// 麦克风 PCM（tap 的原生格式）→ 16k 单声道 Float32。
    /// **必须在 tap 线程里调用**：`bufIn` 与转换缓冲都只在这个回调里有效，所以这里直接把样本拷成数组。
    func pcm16(_ bufIn: AVAudioPCMBuffer) -> [Float]? {
        guard let t = fmt16, bufIn.frameLength > 0 else { return nil }
        if conv == nil || conv?.inputFormat != bufIn.format { conv = AVAudioConverter(from: bufIn.format, to: t) }
        guard let c = conv else { return nil }
        let cap = AVAudioFrameCount(Double(bufIn.frameLength) * t.sampleRate / max(1, bufIn.format.sampleRate)) + 64
        guard let out = AVAudioPCMBuffer(pcmFormat: t, frameCapacity: cap) else { return nil }
        var err: NSError?
        var consumed = false
        c.convert(to: out, error: &err) { _, st in
            if consumed { st.pointee = .noDataNow; return nil }
            consumed = true; st.pointee = .haveData; return bufIn
        }
        guard err == nil, out.frameLength > 0, let ch = out.floatChannelData else { return nil }
        return [Float](UnsafeBufferPointer(start: ch[0], count: Int(out.frameLength)))
    }

    /// 喂一段 16k 单声道。`speech` 由 VAD 判（拿不到 VAD 时退化为能量门）；
    /// **`pcm` 必须已经在 tap 线程上拷好**（见 `pcm16`）。
    /// **只累计话音**：把静音/房间噪声一起累计进去会把 whisper SLID 的判词带跑
    /// （实测：10 s 噪声 + 7 s 泰语 ⇒ `sq`；只喂话音 ⇒ `th`）。
    func feed(_ pcm: [Float], speech: Bool) {
        guard !pcm.isEmpty else { return }
        q.async { [weak self] in
            guard let self else { return }
            guard !self.paused else { return }   // 按住说期间不判（语言由人指定）
            // ── 默认引擎：ECAPA（只比两门、从开口累积、|LLR| 过阈值才定）──
            if let e = self.ecapa {
                let chunk = pcm
                if speech { self.quietRun = 0 } else { self.quietRun += chunk.count }
                guard speech || self.quietRun <= 4000 else { return }   // 与 whisper 那条路同一个话音门
                // 只记录（2026-10-08 用户 15:35）：开了 trace 就每次判定发一条 lid-trace，
                // 带每一档窗长的 LLR / 两门 log 概率 / 话音与喂入量 / 当前判词。**不改行为**。
                e.rewrites = self.partialCount
                let tr = e.feed(chunk, speech: speech)
                // 只在**新判定**时发（否则同一行会被每次 feed 重发几十遍）
                if e.trace, let row = e.lastTrace, (row["seq"] as? Int) != self.lastTraceSeq {
                    self.lastTraceSeq = (row["seq"] as? Int) ?? 0
                    var m = row
                    m["type"] = "lid-trace"
                    m["quietMs"] = Int(Double(self.quietRun) / 16)
                    m["modelMs"] = e.lastModelMs
                    DispatchQueue.main.async { self.emit?(m) }
                }
                if let d = tr, d.lang != self.lastLang {
                    self.lastLang = d.lang
                    let feMs = e.lastFrontendMs, modelMs = e.lastModelMs, n = e.judgeCount
                    let feTotal = e.feTotalMs, fr = e.frameCount
                    DispatchQueue.main.async { self.emit?(["type": "lid-live", "lang": d.lang, "llr": Double(d.llr),
                        "engine": "ecapa", "modelMs": modelMs, "feMs": feMs, "judges": n, "speechMs": Int(d.speechSec * 1000), "feTotalMs": feTotal, "frames": fr]) }
                }
                return
            }
            guard let slid = self.slid else { return }
            let chunk = pcm
            if speech { self.quietRun = 0 } else { self.quietRun += chunk.count }
            guard speech || self.quietRun <= 4000 else { return }   // 停顿 >0.25 s 就不再累计（话音尾巴留一点）
            self.buf.append(contentsOf: chunk)
            if self.buf.count > self.maxSamples { self.buf.removeFirst(self.buf.count - self.maxSamples) }
            if speech { self.sawSpeech = true }
            // 边说边判（半句要归属就得在**本句进行中**知道语言）：**≥0.5s 有话音就判**，每 0.5s 一次，
            // 语言变了才发。为什么敢从 2s 降到 0.5s（2026-10-07 用户拍）：**现在只在用户选的两门里选** ——
            // 判词落在第三门上等于「还没判出来」（JS 侧 `lidPair()` 会丢掉），所以早判不会引入错答案，
            // 只让「落在两门里」的那一刻更早到（实测第一句预览从 ~3.5s 提前到 ~0.5–1s）。
            let now = Date().timeIntervalSince1970
            guard self.buf.count >= 8000, self.sawSpeech, now - self.lastLive >= 0.5 else { return }
            self.lastLive = now
            let tDec = Date()
            let lang = slid.decode(samples: self.buf, sampleRate: 16000).lang
            let decMs = Date().timeIntervalSince(tDec) * 1000      // 与 ECAPA 同条件对比用
            let bufMs = self.buf.count / 16
            if lang != self.lastLang {
                self.lastLang = lang
                DispatchQueue.main.async { self.emit?(["type": "lid-live", "lang": lang, "engine": "whisper", "modelMs": decMs, "speechMs": bufMs]) }
            }
        }
    }

    /// 切后台进 PiP / 音频引擎重配时清掉未结算句缓冲（保留 `lastLang` / `ecapa.lastDecided`）。
    func resetUtterance() {
        q.async { [weak self] in
            guard let self else { return }
            self.buf.removeAll(keepingCapacity: true)
            self.partialCount = [:]; self.partialLast = [:]
            self.sawSpeech = false
            self.quietRun = 0
            self.ecapa?.resetPendingUtterance()
        }
    }

    /// 一句结束（与识别器 `finalize(through:)` 同一时刻）：判一次语言发给 JS。
    func finish() {
        q.async { [weak self] in
            guard let self else { return }
            let samples = self.buf
            let counts = self.partialCount                 // BEL-370: 先取值再清零，修复 e.rewrites 恒空 bug
            self.buf.removeAll(keepingCapacity: true)      // 不论判不判，本句到此为止
            self.partialCount = [:]; self.partialLast = [:]   // 改写次数按句清零（L-05 核实过：**按句清零**）
            self.lastLive = Date().timeIntervalSince1970
            self.sawSpeech = false
            self.quietRun = 0
            if self.paused { self.ecapa?.reset(); return }   // 按住说期间不判、也不发判词
            if let e = self.ecapa {
                // ECAPA 的累积在引擎里；这里只做「一句到此为止」的结算
                e.rewrites = counts                         // 轻量修正用（本句两路的改写次数）
                if let d = e.finish() {
                    self.lastLang = d.lang
                    let feMs = e.lastFrontendMs, modelMs = e.lastModelMs, n = e.judgeCount
                    let feTotal = e.feTotalMs, fr = e.frameCount
                    DispatchQueue.main.async { self.emit?(["type": "lid-result", "lang": d.lang, "ms": Int(d.speechSec * 1000),
                        "llr": Double(d.llr), "engine": "ecapa", "modelMs": modelMs, "feMs": feMs, "judges": n, "speechMs": Int(d.speechSec * 1000), "feTotalMs": feTotal, "frames": fr]) }
                }
                return
            }
            guard let slid = self.slid, samples.count >= 8000 else { self.lastLang = ""; return }   // <0.5s 不判
            let tDec = Date()
            let lang = slid.decode(samples: samples, sampleRate: 16000).lang
            let decMs = Date().timeIntervalSince(tDec) * 1000
            self.lastLang = lang          // 下一句的 live 从这句的结论起步（同语言不再重复报）
            DispatchQueue.main.async { self.emit?(["type": "lid-result", "lang": lang, "ms": samples.count / 16, "engine": "whisper", "modelMs": decMs, "speechMs": samples.count / 16]) }
        }
    }
}
#endif

// MARK: - 语音活动检测（VAD，2026-10-07）

/// silero VAD：判「这一段到底是不是人在说话」。听译里只用它做一件事 —— **只把话音喂给 LID**。
/// 为什么需要它（2026-10-07 真泰语多人对谈实测）：演播室背景乐 + 多人交叠 + 低电平的音频上，
/// whisper SLID 的判词会在十几门语言之间乱跳（`zh→th→ko→fr→ja→es→la→ru→ur…`），而判错一次就让
/// 错语言那一路的定稿上屏（实测出 `那你你给我们也不` / `乌克兰。` 这种中文垃圾行）。
/// **拿不到它不影响听译**：`accept` 会退回调用方给的能量门判据（原来的行为）。
#if canImport(SherpaOnnx)
final class MTDeviceVad {
    static let shared = MTDeviceVad()
    var emit: (([String: Any]) -> Void)?

    private struct Model {
        let dir: String
        let model: String
        let files: [(path: String, url: String, sha256: String, size: Int)]
    }
    private let loadLock = NSLock()
    private var models: [Model] = []
    private var vad: OpaquePointer?
    private var pending: [Float] = []          // 不足一个窗的尾巴
    private var lastSpeech = 0.0
    private var lastSileroDetected: Bool? = nil
    /// BEL-408: Silero 模型已就绪时返回最近一次 `accept` 的原始人声判定（不含 LID 0.6s 尾延）；未就绪返回 nil。
    var lastSileroSignal: Bool? { vad != nil ? lastSileroDetected : nil }
    private let window = 512                   // silero 的固定窗（16k）
    private let hangover: Double = 0.6         // 说完 0.6s 内仍算「在人声里」（留给 LID 语尾）
    private var root: URL {
        FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("mt-vad", isDirectory: true)
    }

    private func parse(_ v: Any?) -> [Model] {
        guard let list = v as? [[String: Any]] else { return [] }
        return list.compactMap { m in
            guard let dir = m["dir"] as? String, let model = m["model"] as? String else { return nil }
            let fs = (m["files"] as? [[String: Any]] ?? []).compactMap { f -> (String, String, String, Int)? in
                guard let p = f["path"] as? String, let u = f["url"] as? String, let s = f["sha256"] as? String else { return nil }
                return (p, u, s, (f["size"] as? Int) ?? 0)
            }
            return Model(dir: dir, model: model, files: fs)
        }
    }
    /// BEL-327：与 LID 同一条安装戳判据 —— 只有**下载后哈希通过**才写
    /// `.installed-<sha256>`，`installed()` 必须见到这枚戳。只比大小会放过同大小的
    /// 残件（托管错误页/半截文件恰好同尺寸时永远跳过再下）。
    private func installed(_ m: Model) -> Bool {
        guard !m.files.isEmpty else { return false }
        let fm = FileManager.default
        let d = root.appendingPathComponent(m.dir, isDirectory: true)
        for f in m.files {
            guard fm.fileExists(atPath: d.appendingPathComponent(".installed-" + f.sha256.lowercased()).path) else { return false }
            let p = d.appendingPathComponent(f.path)
            guard let a = try? fm.attributesOfItem(atPath: p.path),
                  (a[.size] as? NSNumber)?.int64Value == Int64(f.size) else { return false }
        }
        return fm.fileExists(atPath: d.appendingPathComponent(m.model).path)
    }

    func probe(models v: Any?) {
        let parsed = parse(v)
        loadLock.lock()
        models = parsed
        loadLock.unlock()
        let ok = parsed.contains(where: installed)
        emit?(["type": "assets-progress", "kind": "vad", "locale": "vad", "fraction": ok ? 1 : 0, "state": ok ? "installed" : "missing"])
        // 只有检测器真建起来才发 ready；没装则是 assets，建失败由 load() 发 failed/load。
        // 不在主线程同步实例化 ONNX 检测器，派发到后台队列构建。
        if ok {
            DispatchQueue.global(qos: .userInitiated).async { [weak self] in _ = self?.load() }
        } else {
            emit?(["type": "vad-state", "state": "assets"])
        }
    }

    /// 单文件下载 + sha256 校验（与 LID 同形，但它是一个普通文件，不是 zip）。
    func install(models v: Any?) {
        models = parse(v)
        Task { [weak self] in
            guard let self else { return }
            for m in self.models where !self.installed(m) {
                let d = self.root.appendingPathComponent(m.dir, isDirectory: true)
                let preloadRoots = MTModelPreload.defaultSearchRoots(appGroupId: MTVaultNames.group)
                for f in m.files {
                    do {
                        let dst = d.appendingPathComponent(f.path)
                        if try MTModelPreload.seedRawFileIfAvailable(
                            fileName: f.path,
                            dirName: m.dir,
                            expectedSha256: f.sha256,
                            expectedSize: Int64(f.size),
                            destinationFile: dst,
                            stampDir: d,
                            searchRoots: preloadRoots,
                            appGroupId: MTVaultNames.group
                        ) {
                            continue
                        }
                        try MTStoragePreflight.requireSpace(at: d, unpackedBytes: Int64(f.size))
                        try FileManager.default.createDirectory(at: d, withIntermediateDirectories: true)
                        guard let url = URL(string: f.url) else { throw URLError(.badURL) }
                        var lastEmit = 0.0
                        let emitFn = self.emit
                        let tmp = try await MTDeviceSpeech.fetch(url, expectedSize: Int64(f.size)) { frac in
                            let now = Date().timeIntervalSince1970
                            guard now - lastEmit >= 0.25 else { return }
                            lastEmit = now
                            DispatchQueue.main.async { emitFn?(["type": "assets-progress", "kind": "vad", "locale": "vad", "fraction": frac, "state": "downloading"]) }
                        }
                        // BEL-327 / BEL-455：落盘闸门 + 1 MiB 流式 SHA-256 一步校验。
                        do {
                            try MTStreamHash.verifyFile(tmp, expectedSha256: f.sha256, expectedSize: Int64(f.size))
                        } catch {
                            try? FileManager.default.removeItem(at: tmp)
                            throw error
                        }
                        try? FileManager.default.removeItem(at: dst)
                        try FileManager.default.moveItem(at: tmp, to: dst)
                        // 哈希通过才落戳（LID/TTS 同一条 `.installed-<sha256>` 约定）。
                        FileManager.default.createFile(atPath: d.appendingPathComponent(".installed-" + f.sha256.lowercased()).path, contents: Data())
                        MTModelPreload.recordInstalledMirror(appGroupId: MTVaultNames.group, dirName: m.dir, sha256: f.sha256)
                    } catch {
                        emit?(["type": "assets-progress", "kind": "vad", "locale": "vad", "fraction": 0, "state": "failed", "reason": mtdlCode(error)])
                        emit?(["type": "vad-state", "state": "failed", "reason": mtdlCode(error)])
                        return
                    }
                }
                emit?(["type": "assets-progress", "kind": "vad", "locale": "vad", "fraction": 1, "state": "installed"])
            }
            // 装载器失败会自己发 `vad-state failed reason=load`；这里不再抢发 ready。
            guard models.contains(where: installed) else {
                emit?(["type": "vad-state", "state": "assets"])
                return
            }
            _ = load()
        }
    }

    /// 建检测器（幂等）。返回 false 只有两种可能：没装（assets）或 sherpa 建失败（load）。
    /// BEL-327：建失败必须发 `reason=load`，且**不能先发 ready** —— 否则 JS 侧会先看到
    /// 「VAD 已就绪」，随后只拿到能量门兜底，却没有任何失败事件可归因。
    @discardableResult
    func load() -> Bool {
        loadLock.lock()
        defer { loadLock.unlock() }
        guard let m = models.first(where: installed) else { return false }
        if vad != nil {
            emit?(["type": "vad-state", "state": "ready"])
            return true
        }
        let p = root.appendingPathComponent(m.dir, isDirectory: true).appendingPathComponent(m.model).path
        let silero = sherpaOnnxSileroVadModelConfig(model: p, threshold: 0.5, minSilenceDuration: 0.25,
                                                    minSpeechDuration: 0.25, windowSize: 512, maxSpeechDuration: 5.0)
        var c = sherpaOnnxVadModelConfig(sileroVad: silero, sampleRate: 16000, numThreads: 1)
        guard let v = SherpaOnnxCreateVoiceActivityDetector(&c, 30.0) else {
            vad = nil
            emit?(["type": "assets-progress", "kind": "vad", "locale": "vad", "fraction": 0, "state": "failed", "reason": "load"])
            emit?(["type": "vad-state", "state": "failed", "reason": "load"])
            return false
        }
        vad = v
        pending.removeAll(keepingCapacity: true)
        lastSpeech = 0
        emit?(["type": "vad-state", "state": "ready"])
        return true
    }

    /// BEL-327：手动重试的「删掉本地候选再下」出口。只删 VAD 自己的目录（模型 + 安装戳），
    /// 不碰 LID/TTS；JS 侧用一次限额保证它不会被连点成无限重载。
    func resetCandidate(models v: Any?, req: String) {
        loadLock.lock()
        defer { loadLock.unlock() }
        models = parse(v)
        if let v = vad { SherpaOnnxDestroyVoiceActivityDetector(v) }
        vad = nil
        pending.removeAll(keepingCapacity: true)
        lastSpeech = 0
        lastSileroDetected = nil
        for m in models {
            let d = root.appendingPathComponent(m.dir, isDirectory: true)
            try? FileManager.default.removeItem(at: d)
        }
        emit?(["type": "vad-reset-done", "req": req])
    }

    func reset() {
        pending.removeAll(keepingCapacity: true)
        lastSpeech = 0
        lastSileroDetected = nil
        if let v = vad { SherpaOnnxVoiceActivityDetectorReset(v) }
    }

    /// tap 线程调用。返回「此刻算不算在人声里」。**没装/没建成 ⇒ 返回调用方的 `fallback`**。
    func accept(_ pcm: [Float], fallback: Bool) -> Bool {
        guard let v = vad else { return fallback }
        pending.append(contentsOf: pcm)
        var i = 0
        while pending.count - i >= window {
            pending.withUnsafeBufferPointer { p in
                SherpaOnnxVoiceActivityDetectorAcceptWaveform(v, p.baseAddress! + i, Int32(window))
            }
            i += window
        }
        if i > 0 { pending.removeFirst(i) }
        // 段队列必须排空：只查 Detected 不排空的话，内部段只涨不落（内存）。
        while SherpaOnnxVoiceActivityDetectorEmpty(v) == 0 {
            if let seg = SherpaOnnxVoiceActivityDetectorFront(v) { SherpaOnnxDestroySpeechSegment(seg) }
            SherpaOnnxVoiceActivityDetectorPop(v)
        }
        let now = Date().timeIntervalSince1970
        let detected = SherpaOnnxVoiceActivityDetectorDetected(v) != 0
        lastSileroDetected = detected
        if detected { lastSpeech = now }
        return detected || (now - lastSpeech) < hangover
    }
}
#endif
