// app/native/file-export-bridge.swift — macOS/iOS native file export bridge (BEL-435, domain-design §2.5 rule 7).
//
// Injected into ViewController.swift as a marker block by scripts/sync-app-assets.js.
// Channel: `mtFileExport`.
//   - macOS: NSSavePanel (allowedContentTypes restricted to .docx / .html) + atomic write.
//     Requires ENABLE_USER_SELECTED_FILES = readwrite on the macOS App target ONLY.
//   - iOS / iPadOS: atomic write to unique temp subdir -> UIActivityViewController
//     (with popoverPresentationController anchor for iPad) -> immediate temp cleanup on completion.
import Foundation
import UniformTypeIdentifiers
import WebKit
#if os(macOS)
import AppKit
#elseif os(iOS)
import UIKit
#endif

final class MTFileExport: NSObject, WKScriptMessageHandler {
    static let shared = MTFileExport()
    static let channel = "mtFileExport"
    private static let maxDecodedBytes = 50 * 1024 * 1024
    private static let allowedExtensions: Set<String> = ["docx", "html"]

    private weak var webView: WKWebView?

    func install(webView: WKWebView) {
        self.webView = webView
        let ucc = webView.configuration.userContentController
        ucc.removeScriptMessageHandler(forName: MTFileExport.channel)
        ucc.add(self, name: MTFileExport.channel)
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let body = message.body as? [String: Any],
              let id = body["id"] as? String, !id.isEmpty else { return }

        let rawName = (body["filename"] as? String) ?? ""
        guard let safe = Self.sanitizeFilename(rawName) else {
            reply(id: id, ok: false, canceled: false, code: "invalid_filename", message: "Only .docx and .html exports are allowed")
            return
        }

        guard let b64 = body["base64"] as? String, !b64.isEmpty else {
            reply(id: id, ok: false, canceled: false, code: "invalid_payload", message: "Empty export payload")
            return
        }
        // Reject oversized base64 strings before allocating decoded Data
        let maxBase64Chars = ((Self.maxDecodedBytes + 2) / 3) * 4 + 64
        guard b64.count <= maxBase64Chars, let data = Data(base64Encoded: b64) else {
            reply(id: id, ok: false, canceled: false, code: "payload_too_large", message: "Export payload exceeds 50 MB or is malformed")
            return
        }
        guard !data.isEmpty, data.count <= Self.maxDecodedBytes else {
            reply(id: id, ok: false, canceled: false, code: "payload_too_large", message: "Export payload exceeds 50 MB")
            return
        }

        DispatchQueue.main.async { [weak self] in
            guard let self = self else { return }
#if os(macOS)
            self.presentMacSavePanel(id: id, safeName: safe.name, ext: safe.ext, data: data)
#elseif os(iOS)
            self.presentIosShareSheet(id: id, safeName: safe.name, data: data)
#else
            self.reply(id: id, ok: false, canceled: false, code: "unsupported", message: "Unsupported platform")
#endif
        }
    }

    private static func sanitizeFilename(_ raw: String) -> (name: String, ext: String)? {
        let base = URL(fileURLWithPath: raw).lastPathComponent
            .trimmingCharacters(in: .whitespacesAndNewlines)
        guard !base.isEmpty, !base.contains("/"), !base.contains("\\"), !base.contains(".."), !base.hasPrefix(".") else {
            return nil
        }
        let cleaned = base.unicodeScalars.filter { $0.value >= 0x20 && $0.value != 0x7F }
        let safeName = String(String.UnicodeScalarView(cleaned))
        let ext = URL(fileURLWithPath: safeName).pathExtension.lowercased()
        guard !safeName.isEmpty, allowedExtensions.contains(ext) else { return nil }
        return (safeName, ext)
    }

#if os(macOS)
    private func presentMacSavePanel(id: String, safeName: String, ext: String, data: Data) {
        let panel = NSSavePanel()
        panel.canCreateDirectories = true
        panel.nameFieldStringValue = safeName
        if ext == "html" {
            panel.allowedContentTypes = [UTType.html]
        } else if let docxType = UTType(filenameExtension: "docx") {
            panel.allowedContentTypes = [docxType]
        } else {
            panel.allowedContentTypes = [UTType.data]
        }

        let finish: (NSApplication.ModalResponse) -> Void = { [weak self] response in
            guard let self = self else { return }
            guard response == .OK, let dest = panel.url else {
                self.reply(id: id, ok: false, canceled: true, code: "canceled", message: nil)
                return
            }
            do {
                try data.write(to: dest, options: .atomic)
                self.reply(id: id, ok: true, canceled: false, code: nil, message: nil)
            } catch {
                self.reply(id: id, ok: false, canceled: false, code: "write_failed", message: error.localizedDescription)
            }
        }

        if let window = self.webView?.window {
            panel.beginSheetModal(for: window, completionHandler: finish)
        } else {
            finish(panel.runModal())
        }
    }
#endif

#if os(iOS)
    private func topPresenter() -> UIViewController? {
        var root = self.webView?.window?.rootViewController
        if root == nil {
            root = UIApplication.shared.connectedScenes
                .compactMap { $0 as? UIWindowScene }
                .flatMap { $0.windows }
                .first(where: { $0.isKeyWindow })?.rootViewController
        }
        var cur = root
        while let presented = cur?.presentedViewController {
            cur = presented
        }
        return cur
    }

    private func presentIosShareSheet(id: String, safeName: String, data: Data) {
        let fm = FileManager.default
        let tempDir = fm.temporaryDirectory.appendingPathComponent("mt-export-\(UUID().uuidString)", isDirectory: true)
        let fileURL = tempDir.appendingPathComponent(safeName)
        do {
            try fm.createDirectory(at: tempDir, withIntermediateDirectories: true)
            try data.write(to: fileURL, options: .atomic)
        } catch {
            try? fm.removeItem(at: tempDir)
            reply(id: id, ok: false, canceled: false, code: "write_failed", message: error.localizedDescription)
            return
        }

        guard let presenter = topPresenter() else {
            try? fm.removeItem(at: tempDir)
            reply(id: id, ok: false, canceled: false, code: "no_presenter", message: "No active window to present share sheet")
            return
        }

        let activity = UIActivityViewController(activityItems: [fileURL], applicationActivities: nil)
        if let pop = activity.popoverPresentationController {
            let anchorView = self.webView ?? presenter.view
            pop.sourceView = anchorView
            let bounds = anchorView?.bounds ?? CGRect(x: 0, y: 0, width: 320, height: 320)
            pop.sourceRect = CGRect(x: max(16, bounds.width - 72), y: 56, width: 1, height: 1)
            pop.permittedArrowDirections = [.up, .any]
        }
        activity.completionWithItemsHandler = { [weak self] _, completed, _, activityError in
            try? FileManager.default.removeItem(at: tempDir)
            guard let self = self else { return }
            if let err = activityError {
                self.reply(id: id, ok: false, canceled: false, code: "share_failed", message: err.localizedDescription)
            } else if completed {
                self.reply(id: id, ok: true, canceled: false, code: nil, message: nil)
            } else {
                self.reply(id: id, ok: false, canceled: true, code: "canceled", message: nil)
            }
        }
        presenter.present(activity, animated: true, completion: nil)
    }
#endif

    private func reply(id: String, ok: Bool, canceled: Bool, code: String?, message: String?) {
        var payload: [String: Any] = [
            "id": id,
            "ok": ok,
            "canceled": canceled,
        ]
        if let code = code { payload["code"] = code }
        if let message = message { payload["message"] = message }
        let data = try? JSONSerialization.data(withJSONObject: payload, options: [])
        let arg = data.flatMap { String(data: $0, encoding: .utf8) }
            ?? "{\"id\":\"\",\"ok\":false,\"canceled\":false,\"code\":\"encode_failed\"}"
        let js = "(function(){var m=\(arg);if(window.AppFileExport&&window.AppFileExport.onNative)window.AppFileExport.onNative(m);})()"
        DispatchQueue.main.async { [weak self] in
            self?.webView?.evaluateJavaScript(js, completionHandler: nil)
        }
    }
}
