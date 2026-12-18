// app/native/model-gate.swift — BEL-327：下载校验前的「这不是模型正文」闸。
//
// 背景：模型通道（TTS / LID / VAD）过去拿到 fetch 的临时文件就直接 `Data(contentsOf:)`
// 再算 sha256。托管/中继在维护、限流或 WAF 拦截时可能回一个 **HTTP 200 的 HTML 错误页**
// 或一段被截短的正文字节；那些字节本来就不是模型，先把它们当模型去哈希只会把失败记成
// `hash`，把「拿错了正文」误归因成「模型坏了」。BEL-327 要求先看 HTTP、声明大小与
// Content-Type，再决定要不要哈希。
//
// 纯 Foundation、无 SherpaOnnx / UIKit 依赖：`scripts/test-model-gate.swift` 直接编译
// 本文件跑真值表（npm run test:model-gate）。加进 BLOCKS 后随 speech-bridge 一起贴进
// ViewController.swift，不新增 Xcode target 文件。
import Foundation

/// 闸门拒绝的三种形状。`protocolCode` 是送到界面/遥测的**协议码**（不是文案）：
///   · HTTP 非 2xx（100...599）→ `http:<code>`（如 `http:403` / `http:407` / `http:502`，不含 URL/代理/正文）
///   · 越界 HTTP 状态 / 明显非模型 Content-Type / HTML·JSON 错误页 → `http`
///   · 声明大小不符 / 短响应 / 实际字节数不符                       → `sha`
/// 两者分别落到既有 `pack_download_fail` 的 `detail=http`（reason=network）与
/// `detail=sha`（reason=hash）分桶；永远不是「先当模型哈希失败」。
enum MTModelGateFailure: Error, Equatable {
    case http(Int)
    case content(String)
    case size(expected: Int64, actual: Int64)

    var protocolCode: String {
        switch self {
        case .http(let status):
            return (100...599).contains(status) ? "http:\(status)" : "http"
        case .content: return "http"
        case .size: return "sha"
        }
    }

    /// 下载器/`mtdlCode` 只认这个映射；测试同时钉住协议码与 URLError 形状。
    var urlError: URLError {
        switch self {
        case .http, .content: return URLError(.badServerResponse)
        case .size: return URLError(.cannotDecodeContentData)
        }
    }
}

struct MTModelDownloadGate {
    static let prefixBytes = 512

    /// 明显不是模型正文的 MIME。保守：只拒 text/* 以及带 html/xml/json 的类型；
    /// `application/octet-stream`、`application/zip`、`application/onnx`、缺失都放行。
    static func isObviousNonModelMIME(_ mime: String?) -> Bool {
        guard var m = mime?.lowercased() else { return false }
        if let semi = m.firstIndex(of: ";") { m = String(m[..<semi]) }
        m = m.trimmingCharacters(in: .whitespacesAndNewlines)
        if m.isEmpty { return false }
        if m.hasPrefix("text/") { return true }
        if m.contains("html") || m.contains("xml") || m.contains("json") { return true }
        return false
    }

    /// MIME 可以撒谎：再看正文最前面的非空白字节是不是 HTML / XML / JSON 错误体。
    /// ONNX / zip 是二进制，前 512 字节不会被这几条前缀误判。
    static func looksLikeTextErrorPage(_ head: Data) -> Bool {
        var bytes = [UInt8](head.prefix(prefixBytes))
        if bytes.count >= 3 && bytes[0] == 0xEF && bytes[1] == 0xBB && bytes[2] == 0xBF {
            bytes.removeFirst(3)               // UTF-8 BOM
        }
        var i = 0
        while i < bytes.count {
            let b = bytes[i]
            if b == 0x20 || b == 0x09 || b == 0x0A || b == 0x0D || b == 0x0C { i += 1 } else { break }
        }
        guard i < bytes.count else { return false }
        let text = String(decoding: bytes[i...], as: UTF8.self).lowercased()
        let markers = [
            "<!doctype html", "<html", "<head", "<body", "<?xml",
            "{\"error\"", "{\"message\"", "{\"status\"", "{\"errors\"",
        ]
        return markers.contains { text.hasPrefix($0) }
    }

    /// 下载完成后的唯一判据。`expectedSize <= 0` 表示清单没给大小（例如系统 ASR 包），
    /// 这时只查 HTTP / MIME / 正文前缀，不拿未知大小做拒绝理由。
    static func validate(status: Int, mime: String?, expectedSize: Int64,
                         declaredLength: Int64 = -1, actualSize: Int64,
                         head: Data) throws {
        guard (200..<300).contains(status) else { throw MTModelGateFailure.http(status) }
        if isObviousNonModelMIME(mime) {
            throw MTModelGateFailure.content(String(describing: mime ?? ""))
        }
        if looksLikeTextErrorPage(head) {
            throw MTModelGateFailure.content("text-prefix")
        }
        if expectedSize > 0 {
            // HTTP 自己声明的长度与清单不符 ⇒ 服务器给的不是我们要的那一份。
            // 206/断点续传时声明的是**剩余**字节，不是整份大小，不能用它判整份。
            if status == 200 && declaredLength > 0 && declaredLength != expectedSize {
                throw MTModelGateFailure.size(expected: expectedSize, actual: declaredLength)
            }
            // 落盘字节数（短响应 / 半截文件）必须在哈希之前被拦住。
            if actualSize != expectedSize {
                throw MTModelGateFailure.size(expected: expectedSize, actual: actualSize)
            }
        }
    }

    /// VAD 的 install 在 `Data(contentsOf:)` + sha256 之前再走一遍（fetch 已查过响应头，
    /// 这里查落盘文件本身；两处共用同一张真值表）。
    static func validateDownloadedFile(_ url: URL, expectedSize: Int64,
                                       status: Int = 200, mime: String? = nil) throws {
        let fm = FileManager.default
        guard let a = try? fm.attributesOfItem(atPath: url.path),
              let n = (a[.size] as? NSNumber)?.int64Value else {
            throw MTModelGateFailure.size(expected: expectedSize, actual: 0)
        }
        try validate(status: status, mime: mime, expectedSize: expectedSize,
                     actualSize: n, head: readHead(url))
    }

    static func readHead(_ url: URL, limit: Int = prefixBytes) -> Data {
        guard let fh = try? FileHandle(forReadingFrom: url) else { return Data() }
        defer { try? fh.close() }
        return (try? fh.read(upToCount: limit)) ?? Data()
    }
}
