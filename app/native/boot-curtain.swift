// app/native/boot-curtain.swift — Mac cold-start content, before WebKit paints.
//
// scripts/sync-app-assets.js pastes this into the generated ViewController.swift.
// The whole file is macOS-only. Edit it here and re-run `npm run app:sync`.
//
// A cold start of the build that only put the loading sentence in the document
// still opened onto a blank white content area. The title bar was already up.
// The sentence appeared later, on the cream page, and only then did home replace
// it. That white is the web view's own background: the document cannot paint
// until WebKit composites it, and by then the storyboard window is already
// visible. viewDidLoad has finished before those white frames — the window and
// its web view are on screen — so a curtain installed there is in the hierarchy
// for the whole interval.
//
// The curtain draws listen_prep_loading and nothing else. No percent template.
// It stays up until the page posts "painted", which the shell does only after
// the loading sentence has had a frame. Taking it down earlier uncovers white
// again. Strings are the locale table (same key as the page). They are compiled
// in because reading the bundle's script off disk before the curtain is up
// would reopen the blank interval this file exists to close.
#if os(macOS)
import AppKit
import WebKit

final class MTBootCurtainView: NSView {
    /// NSView.tag is get-only. The nib placeholder is an NSTextField, so the
    /// storyboard can store this integer on that control. This subclass reports
    /// the same integer from the getter. install and retire find either view by
    /// this mark or by the mt-boot-curtain identifier, and never assign tag.
    static let mark = 7701

    override var tag: Int { Self.mark }

    let label = NSTextField(labelWithString: "")
    var onAppearance: (() -> Void)?

    override init(frame frameRect: NSRect) {
        super.init(frame: frameRect)
        wantsLayer = true
        layer?.zPosition = 10
        label.translatesAutoresizingMaskIntoConstraints = false
        label.maximumNumberOfLines = 4
        label.lineBreakMode = .byWordWrapping
        label.font = .systemFont(ofSize: 17)
        label.alignment = .natural
        label.preferredMaxLayoutWidth = max(0, frameRect.width - 88)
        addSubview(label)
        NSLayoutConstraint.activate([
            label.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 44),
            label.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -44),
            label.topAnchor.constraint(equalTo: topAnchor, constant: 48),
        ])
    }

    required init?(coder: NSCoder) {
        fatalError("MTBootCurtainView is built in code")
    }

    override func layout() {
        super.layout()
        label.preferredMaxLayoutWidth = max(0, bounds.width - 88)
    }

    override func viewDidChangeEffectiveAppearance() {
        super.viewDidChangeEffectiveAppearance()
        onAppearance?()
    }

    func show(sentence: String, background: NSColor, foreground: NSColor) {
        label.stringValue = sentence
        label.textColor = foreground
        layer?.backgroundColor = background.cgColor
        layer?.isOpaque = true
    }
}

final class MTBootCurtain: NSObject, WKScriptMessageHandler {
    static let shared = MTBootCurtain()
    static let channel = "mtBootCurtain"

    // Light matches build/palette.config.js ramps.cream / ramps.ink.
    // Dark matches the app shell override in app/style.css, not the shared slate ramp.
    private static let lightBg: UInt32 = 0xF5EAD8
    private static let lightFg: UInt32 = 0x201E1D
    private static let darkBg: UInt32 = 0x2A211C
    private static let darkFg: UInt32 = 0xF7EFE6

    // Keyed like extension/_locales. test/boot-window-first-frame.test.js fails
    // if a locale's listen_prep_loading message is missing or has drifted.
    private static let lines: [String: String] = [
        "zh_CN": "正在读取设置与语言包…",
        "zh_TW": "正在讀取設定與語言包…",
        "en": "Reading settings and language packs…",
        "ja": "設定と言語パックを読み込んでいます…",
        "ko": "설정과 언어 팩을 읽는 중…",
        "fr": "Lecture des réglages et des packs de langue…",
        "de": "Einstellungen und Sprachpakete werden gelesen…",
        "es": "Leyendo ajustes y paquetes de idioma…",
        "hi": "सेटिंग और भाषा पैक पढ़े जा रहे हैं…",
        "ar": "جارٍ قراءة الإعدادات وحزم اللغات…",
        "pt_BR": "Lendo ajustes e pacotes de idioma…",
        "ru": "Чтение настроек и языковых пакетов…",
        "th": "กำลังอ่านการตั้งค่าและชุดภาษา…",
    ]

    private weak var webView: WKWebView?
    private var curtain: MTBootCurtainView?
    private var handlerAdded = false

    private override init() { super.init() }

    /// Same resolution as PageText before stored uiLang arrives: the system
    /// language, zh* → zh_CN, otherwise the matching base, otherwise zh_CN.
    static func sentence(for languageTag: String) -> String {
        let s = languageTag.replacingOccurrences(of: "-", with: "_")
        if let hit = lines[s] { return hit }
        let base = s.split(separator: "_").first.map(String.init) ?? ""
        if base == "zh" { return lines["zh_CN"] ?? lines["zh_TW"] ?? "" }
        if let hit = lines[base] { return hit }
        if let pair = lines.first(where: { $0.key.split(separator: "_").first.map(String.init) == base }) {
            return pair.value
        }
        return lines["zh_CN"] ?? ""
    }

    func install(hostView: NSView, webView: WKWebView) {
        self.webView = webView
        if curtain == nil {
            for sub in hostView.subviews where sub.tag == MTBootCurtainView.mark || sub.identifier?.rawValue == "mt-boot-curtain" {
                sub.removeFromSuperview()
            }
            let view = MTBootCurtainView(frame: hostView.bounds)
            view.identifier = NSUserInterfaceItemIdentifier("mt-boot-curtain")
            view.autoresizingMask = [.width, .height]
            view.onAppearance = { [weak self] in self?.applyColors() }
            if webView.superview === hostView {
                hostView.addSubview(view, positioned: .above, relativeTo: webView)
            } else {
                hostView.addSubview(view)
            }
            view.wantsLayer = true
            view.layer?.zPosition = 10
            webView.wantsLayer = true
            webView.layer?.zPosition = 0
            curtain = view
        }
        applyColors()
        curtain?.layoutSubtreeIfNeeded()
        // The storyboard web view is hidden so a nib draw is not a white page.
        // Unhide only once the curtain is in front of it.
        webView.isHidden = false
        if !handlerAdded {
            webView.configuration.userContentController.add(self, name: Self.channel)
            handlerAdded = true
        }
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.name == Self.channel else { return }
        guard let body = message.body as? String, body == "painted" else { return }
        retire()
    }

    private func retire() {
        let host = curtain?.superview ?? webView?.superview
        curtain?.removeFromSuperview()
        curtain = nil
        host?.subviews.filter { $0.tag == MTBootCurtainView.mark || $0.identifier?.rawValue == "mt-boot-curtain" }.forEach { $0.removeFromSuperview() }
        webView?.isHidden = false
    }

    private func applyColors() {
        guard let curtain = curtain else { return }
        let dark = NSApp.effectiveAppearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua
        let bg = Self.rgb(dark ? Self.darkBg : Self.lightBg)
        let fg = Self.rgb(dark ? Self.darkFg : Self.lightFg)
        let text = Self.sentence(for: Locale.preferredLanguages.first ?? "zh-CN")
        curtain.show(sentence: text, background: bg, foreground: fg)
        let host = curtain.superview
        host?.wantsLayer = true
        host?.layer?.backgroundColor = bg.cgColor
        host?.window?.backgroundColor = bg
    }

    private static func rgb(_ hex: UInt32) -> NSColor {
        let r = CGFloat((hex >> 16) & 0xff) / 255
        let g = CGFloat((hex >> 8) & 0xff) / 255
        let b = CGFloat(hex & 0xff) / 255
        return NSColor(srgbRed: r, green: g, blue: b, alpha: 1)
    }
}
#endif
