// app/native/safari-vault-handler.swift — Safari Web Extension 只读读取 MTVault 快照
// （BEL-440 · docs/learning-design.md §9.9）。
//
// 由 scripts/sync-app-assets.js 以标记块贴进 Shared (Extension)/SafariWebExtensionHandler.swift
// （紧随 mt-vault-names 标记块，复用同一份 MTVaultNames 常量，零第二份定义）。
//
// 纪律：
//   · 仅响应 `{ "type": "vault-pull" }`，其余消息返回 nil 让默认处理器继续；
//   · 只读，不写 App Group，不写 Keychain，不打任何 apiKey 日志；
//   · 快照不存在、JSON 损坏、或 provider 为空时一律返回 `{ ok: true, empty: true }`。
import Foundation

enum MTSafariVault {
    static func handle(_ message: Any?) -> [String: Any]? {
        guard let dict = message as? [String: Any],
              (dict["type"] as? String) == "vault-pull" else {
            return nil
        }
        guard let defaults = UserDefaults(suiteName: MTVaultNames.group),
              let json = defaults.string(forKey: MTVaultNames.snapshotKey),
              let data = json.data(using: .utf8),
              let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else {
            return ["ok": true, "empty": true]
        }
        let provider = ((obj["provider"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        if provider.isEmpty {
            return ["ok": true, "empty": true]
        }
        let (st, key) = MTVaultNames.keychainGet("apiKey")
        let apiKey = (st == errSecSuccess) ? (key ?? "") : ""
        return [
            "ok": true,
            "empty": false,
            "nonSecret": obj,
            "secret": ["apiKey": apiKey],
        ]
    }
}
