// app/native/bg-assets-ext/BackgroundAssetsExt.swift — BEL-455 Apple Background Assets 预装扩展
//
// 职责（domain-design §2.4 规则 12(f)）：
//   · 用户从 App Store 装完大肚猴翻译（尚未点开 App 时）或版本更新后，由系统在后台拉起本扩展；
//   · 严格按 flavor 域名白名单（国际版仅 api.belliedmonkey.cc，中国版仅 api.belliedmonkey.com，零第三方上游域）
//     校验清单中的预装模型（Pack A + 轻基础件），跳过 App Group 镜像戳已安装的包，实现「小版本更新零重下」；
//   · 下载完毕后直接将文件原子 move 到 `<AppGroup>/mt-ba-inbox/<dir>/<path>`，绝不在短命扩展进程里解压；
//   · 宿主 App 首次启动或进听译页时由 `MTModelPreload` 做 1 MiB 恒定内存流式 SHA-256 校验与 ZIP64/AAR 流式解包；
//   · iOS 16.4+ / macOS 13.3+ 全覆盖（与 `build/os-floor.config.js` 对齐，绝不用已弃用的 ODR）。

import Foundation

/// 纯 Foundation 决策策略（脱离 BackgroundAssets 运行时，供 `scripts/test-model-gate.swift` 直接编译单测）。
struct MTBackgroundAssetEntry: Codable, Equatable {
    let id: String
    let kind: String
    let dir: String
    let path: String
    let url: String
    let size: Int64
    let sha256: String
    let essential: Bool
}

struct MTBackgroundAssetManifest: Codable, Equatable {
    let schemaVersion: Int
    let flavor: String
    let assets: [MTBackgroundAssetEntry]
}

enum MTBackgroundAssetPolicy {
    static let defaultMaxTotalBytes: Int64 = 220 * 1024 * 1024  // 220 MiB 上限（Pack A 153 MiB + 基础件 < 15 MiB）
    static let inboxDirName = "mt-ba-inbox"
    static let installedMirrorDirName = "mt-ba-installed"

    /// 解析 `ba-manifest.json` 并按域名白名单、体积预算、安全文件名及已装状态过滤出真正需要调度的条目。
    static func selectDownloads(
        manifestData: Data,
        allowedHosts: Set<String>,
        expectedFlavor: String,
        groupContainerURL: URL?,
        maxTotalBytes: Int64 = defaultMaxTotalBytes
    ) -> [MTBackgroundAssetEntry] {
        guard let manifest = try? JSONDecoder().decode(MTBackgroundAssetManifest.self, from: manifestData) else {
            return []
        }
        guard manifest.schemaVersion == 1 else { return [] }
        if !expectedFlavor.isEmpty && manifest.flavor != expectedFlavor { return [] }

        let normalizedHosts = Set(allowedHosts.map { $0.lowercased() }.filter { !$0.isEmpty })
        guard !normalizedHosts.isEmpty else { return [] }

        let fm = FileManager.default
        var selected: [MTBackgroundAssetEntry] = []
        var seenIds = Set<String>()
        var totalBytes: Int64 = 0

        for item in manifest.assets {
            guard !item.id.isEmpty, !seenIds.contains(item.id) else { continue }
            guard isSafeSegment(item.dir), isSafeSegment(item.path) else { continue }
            guard item.size > 0, isHexSha256(item.sha256) else { continue }
            guard let url = URL(string: item.url),
                  url.scheme?.lowercased() == "https",
                  let host = url.host?.lowercased(),
                  normalizedHosts.contains(host) else {
                continue
            }

            // 1. 若宿主 App 已落盘该 sha256（App Group 镜像戳存在），小版本代码更新直接跳过，零重下。
            if let root = groupContainerURL {
                let stamp = root
                    .appendingPathComponent(installedMirrorDirName, isDirectory: true)
                    .appendingPathComponent(item.dir, isDirectory: true)
                    .appendingPathComponent(".installed-" + item.sha256.lowercased())
                if fm.fileExists(atPath: stamp.path) { continue }

                // 2. 若收件箱里已有同大小同路径文件等待宿主摄入，不重复拉取。
                let staged = inboxTargetURL(groupContainerURL: root, dir: item.dir, fileName: item.path)
                if let attrs = try? fm.attributesOfItem(atPath: staged.path),
                   let existingSize = (attrs[.size] as? NSNumber)?.int64Value,
                   existingSize == item.size {
                    continue
                }
            }

            guard totalBytes + item.size <= maxTotalBytes else { continue }
            totalBytes += item.size
            seenIds.insert(item.id)
            selected.append(item)
        }
        return selected
    }

    static func inboxTargetURL(groupContainerURL: URL, dir: String, fileName: String) -> URL {
        groupContainerURL
            .appendingPathComponent(inboxDirName, isDirectory: true)
            .appendingPathComponent(dir, isDirectory: true)
            .appendingPathComponent(fileName)
    }

    /// 下载标识符编码为 `<dir>::<fileName>`，确保 `finishedWithFileURL` 无状态即可还原落盘相对路径。
    static func makeIdentifier(dir: String, fileName: String) -> String {
        "\(dir)::\(fileName)"
    }

    static func parseIdentifier(_ identifier: String) -> (dir: String, fileName: String)? {
        let parts = identifier.components(separatedBy: "::")
        guard parts.count == 2, isSafeSegment(parts[0]), isSafeSegment(parts[1]) else { return nil }
        return (parts[0], parts[1])
    }

    /// 原子移入 App Group 收件箱（不拷贝、不解压，严守 Apple BackgroundAssets 磁盘/时间约束）。
    @discardableResult
    static func moveFinishedFile(from sourceURL: URL, identifier: String, groupContainerURL: URL) -> Bool {
        guard let parsed = parseIdentifier(identifier) else { return false }
        let dst = inboxTargetURL(groupContainerURL: groupContainerURL, dir: parsed.dir, fileName: parsed.fileName)
        let fm = FileManager.default
        do {
            try fm.createDirectory(at: dst.deletingLastPathComponent(), withIntermediateDirectories: true)
            if fm.fileExists(atPath: dst.path) {
                try? fm.removeItem(at: dst)
            }
            try fm.moveItem(at: sourceURL, to: dst)
            return true
        } catch {
            return false
        }
    }

    private static func isSafeSegment(_ s: String) -> Bool {
        guard !s.isEmpty, s != ".", s != "..", !s.contains("/"), !s.contains("\\"), !s.contains("..") else {
            return false
        }
        return true
    }

    private static func isHexSha256(_ s: String) -> Bool {
        guard s.count == 64 else { return false }
        for scalar in s.unicodeScalars {
            let v = scalar.value
            let ok = (v >= 48 && v <= 57) || (v >= 65 && v <= 70) || (v >= 97 && v <= 102)
            if !ok { return false }
        }
        return true
    }
}

#if canImport(BackgroundAssets) && !MT_BA_POLICY_ONLY
import BackgroundAssets
import ExtensionFoundation

@main
@available(iOS 16.4, macOS 13.3, *)
struct MTBackgroundAssetsDownloader: BADownloaderExtension {

    init() {}

    private var appGroupId: String {
        if let configured = Bundle.main.object(forInfoDictionaryKey: "MTAppGroupIdentifier") as? String,
           !configured.isEmpty {
            return configured
        }
        let me = Bundle.main.bundleIdentifier ?? ""
        if Bundle.main.bundleURL.pathExtension == "appex", let dot = me.lastIndex(of: ".") {
            return "group." + String(me[me.startIndex..<dot])
        }
        return "group." + me
    }

    private var allowedHosts: Set<String> {
        if let arr = Bundle.main.object(forInfoDictionaryKey: "MTBADownloadAllowedDomains") as? [String], !arr.isEmpty {
            return Set(arr)
        }
#if CHINA
        return ["api.belliedmonkey.com"]
#else
        return ["api.belliedmonkey.cc"]
#endif
    }

    private var expectedFlavor: String {
#if CHINA
        return "china"
#else
        return "global"
#endif
    }

    func downloads(
        for request: BAContentRequest,
        manifestURL: URL,
        extensionInfo: BAAppExtensionInfo
    ) -> Set<BADownload> {
        guard request == .install || request == .update || request == .periodic else {
            return []
        }
        guard let data = try? Data(contentsOf: manifestURL) else { return [] }
        let groupURL = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: appGroupId)
        let budget = extensionInfo.restrictedDownloadSizeRemaining.map(Int64.init) ?? MTBackgroundAssetPolicy.defaultMaxTotalBytes
        let entries = MTBackgroundAssetPolicy.selectDownloads(
            manifestData: data,
            allowedHosts: allowedHosts,
            expectedFlavor: expectedFlavor,
            groupContainerURL: groupURL,
            maxTotalBytes: min(budget, MTBackgroundAssetPolicy.defaultMaxTotalBytes)
        )
        var downloads = Set<BADownload>()
        for entry in entries {
            guard let url = URL(string: entry.url) else { continue }
            var req = URLRequest(url: url)
            req.httpMethod = "GET"
            let identifier = MTBackgroundAssetPolicy.makeIdentifier(dir: entry.dir, fileName: entry.path)
            // 非 essential 后台静默拉取，避免在弱网下卡死 App Store 首次打开。
            let dl = BAURLDownload(
                identifier: identifier,
                request: req,
                essential: false,
                fileSize: Int(entry.size),
                applicationGroupIdentifier: appGroupId,
                priority: entry.essential ? .max : .default
            )
            downloads.insert(dl)
        }
        return downloads
    }

    func backgroundDownload(_ download: BADownload, finishedWithFileURL fileURL: URL) {
        guard let groupURL = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: appGroupId) else {
            return
        }
        _ = MTBackgroundAssetPolicy.moveFinishedFile(
            from: fileURL,
            identifier: download.identifier,
            groupContainerURL: groupURL
        )
    }

    func backgroundDownload(_ download: BADownload, failedWithError error: Error) {
        // 后台预装失败保持静默；用户首次进入听译页时主 App 走既有双域 302 中继兜底下载。
    }
}
#endif
