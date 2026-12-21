// app/native/model-gate.swift — BEL-327：下载校验前的「这不是模型正文」闸。
//
// 背景：模型通道（TTS / LID / VAD）过去拿到 fetch 的临时文件就直接 `Data(contentsOf:)`
// 再算 sha256。托管/中继在维护、限流或 WAF 拦截时可能回一个 **HTTP 200 的 HTML 错误页**
// 或一段被截短的正文字节；那些字节本来就不是模型，先把它们当模型去哈希只会把失败记成
// `hash`，把「拿错了正文」误归因成「模型坏了」。BEL-327 要求先看 HTTP、声明大小与
// Content-Type，再决定要不要哈希。
//
// 纯 Foundation / CryptoKit / Compression / AppleArchive，无 SherpaOnnx / UIKit 依赖：
// `scripts/test-model-gate.swift` 直接编译本文件跑真值表（npm run test:model-gate）。
// 加进 BLOCKS 后随 speech-bridge 一起贴进 ViewController.swift，不新增 Xcode target 文件。
import Foundation
import CryptoKit
import Compression
#if canImport(AppleArchive) && canImport(System)
import AppleArchive
import System
#endif

/// 闸门拒绝的四种形状。`protocolCode` 是送到界面/遥测的**协议码**（不是文案）：
///   · HTTP 非 2xx（100...599）→ `http:<code>`（如 `http:403` / `http:407` / `http:502`，不含 URL/代理/正文）
///   · 越界 HTTP 状态 / 明显非模型 Content-Type / HTML·JSON 错误页 → `http`
///   · 声明大小不符 / 短响应 / 实际字节数不符                       → `sha`
///   · 磁盘可用空间不足（BEL-455 预检，`required` / `available`）    → `disk`
/// 分别落到既有 `pack_download_fail` 的 `detail=http` / `detail=sha` / `detail=disk` 分桶；
/// 永远不是「先当模型哈希失败」或「写到一半崩溃」。
enum MTModelGateFailure: Error, Equatable {
    case http(Int)
    case content(String)
    case size(expected: Int64, actual: Int64)
    case diskFull(required: Int64, available: Int64)

    var protocolCode: String {
        switch self {
        case .http(let status):
            return (100...599).contains(status) ? "http:\(status)" : "http"
        case .content: return "http"
        case .size: return "sha"
        case .diskFull: return "disk"
        }
    }

    /// 下载器/`mtdlCode` 只认这个映射；测试同时钉住协议码与 URLError 形状。
    var urlError: URLError {
        switch self {
        case .http, .content: return URLError(.badServerResponse)
        case .size: return URLError(.cannotDecodeContentData)
        case .diskFull: return URLError(.cannotWriteToFile)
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

// MARK: - BEL-455：恒定内存流式 SHA-256、磁盘空间预检与流式 ZIP64 / AppleArchive 解压

/// 1 MiB 分块流式 SHA-256（峰值 RAM 增量 ~1 MiB；替代全量 `Data(contentsOf:)` 防止大包 Jetsam）。
enum MTStreamHash {
    static let defaultChunkBytes = 1_048_576

    static func sha256(fileAt url: URL, chunkBytes: Int = defaultChunkBytes) throws -> String {
        let fh = try FileHandle(forReadingFrom: url)
        defer { try? fh.close() }
        var hasher = SHA256()
        let step = max(4096, chunkBytes)
        while true {
            var done = false
            try autoreleasepool {
                guard let chunk = try fh.read(upToCount: step), !chunk.isEmpty else {
                    done = true
                    return
                }
                hasher.update(data: chunk)
            }
            if done { break }
        }
        return hasher.finalize().map { String(format: "%02x", $0) }.joined()
    }

    /// 落盘闸门 + 流式 SHA-256 一步校验；任何不符抛 `MTModelGateFailure` 或 `cannotDecodeContentData`。
    static func verifyFile(_ url: URL, expectedSha256: String, expectedSize: Int64 = 0) throws {
        try MTModelDownloadGate.validateDownloadedFile(url, expectedSize: expectedSize)
        let digest = try sha256(fileAt: url)
        guard digest == expectedSha256.lowercased() else {
            throw URLError(.cannotDecodeContentData)
        }
    }
}

/// 磁盘空间预检、目录体积统计与孤儿 `.staging-*` 垃圾回收（BEL-455）。
enum MTStoragePreflight {
    static let defaultSafetyMargin: Double = 1.5
    static let defaultMinFloorBytes: Int64 = 104_857_600 // 100 MiB

    /// 读取目标路径所在卷的可用空间（优先 `volumeAvailableCapacityForImportantUsageKey`）。
    static func availableBytes(at dir: URL) -> Int64? {
        let fm = FileManager.default
        var probe = dir
        while !fm.fileExists(atPath: probe.path) {
            let parent = probe.deletingLastPathComponent()
            if parent.path == probe.path { break }
            probe = parent
        }
        if let vals = try? probe.resourceValues(forKeys: [.volumeAvailableCapacityForImportantUsageKey]),
           let imp = vals.volumeAvailableCapacityForImportantUsage, imp > 0 {
            return imp
        }
        if let vals = try? probe.resourceValues(forKeys: [.volumeAvailableCapacityKey]),
           let cap = vals.volumeAvailableCapacity {
            return Int64(cap)
        }
        return nil
    }

    /// 下载或解压前硬门：剩余空间必须 `>= max(minFloorBytes, unpackedBytes * safetyMargin)`。
    static func requireSpace(at dir: URL,
                             unpackedBytes: Int64,
                             safetyMargin: Double = defaultSafetyMargin,
                             minFloorBytes: Int64 = defaultMinFloorBytes) throws {
        let scaled = Int64(Double(max(0, unpackedBytes)) * max(1.0, safetyMargin))
        let required = max(minFloorBytes, scaled)
        guard let avail = availableBytes(at: dir) else { return }
        if avail < required {
            throw MTModelGateFailure.diskFull(required: required, available: avail)
        }
    }

    /// 清理因进程被杀或断电残留的 `.staging-*` 临时目录，绝不碰正式模型目录。
    @discardableResult
    static func gcOrphanStaging(in roots: [URL]) -> Int {
        let fm = FileManager.default
        var removed = 0
        for root in roots {
            guard let items = try? fm.contentsOfDirectory(at: root, includingPropertiesForKeys: nil) else { continue }
            for item in items where item.lastPathComponent.hasPrefix(".staging-") {
                if (try? fm.removeItem(at: item)) != nil { removed += 1 }
            }
        }
        return removed
    }

    /// 递归计算模型目录磁盘占用（字节），供设置页空间管理与一键清理展示。
    static func directorySizeBytes(_ dir: URL) -> Int64 {
        let fm = FileManager.default
        guard let en = fm.enumerator(at: dir, includingPropertiesForKeys: [.isRegularFileKey, .fileSizeKey]) else {
            return 0
        }
        var total: Int64 = 0
        for case let url as URL in en {
            guard let vals = try? url.resourceValues(forKeys: [.isRegularFileKey, .fileSizeKey]),
                  vals.isRegularFile == true,
                  let sz = vals.fileSize else { continue }
            total += Int64(sz)
        }
        return total
    }
}

/// 恒定内存流式归档解压器（BEL-455）：
/// - 支持标准 ZIP 与 ZIP64（`FileHandle` 随机定位 + `256 KiB` `compression_stream` 流式解压，峰值 RAM ≤ 4 MiB）；
/// - 支持 AppleArchive `.aar`（`LZFSE` / `LZMA`，适配 Apple-Hosted `Background Assets`）；
/// - 严格防 zip-slip 路径穿越，不把整包载入内存。
enum MTStreamArchive {
    struct ZipEntry {
        let name: String
        let method: UInt16
        let compSize: UInt64
        let size: UInt64
        let localOffset: UInt64
    }

    enum Err: Error, Equatable {
        case bad(String)
        case unsupportedFormat(String)
    }

    static let defaultChunkBytes = 262_144 // 256 KiB

    /// 统一入口：根据扩展名与魔数自动分发 `.aar`（AppleArchive）或 `.zip`（ZIP / ZIP64）。
    static func extract(fileAt url: URL, archiveName: String = "", into dir: URL) throws {
        let lower = archiveName.isEmpty ? url.lastPathComponent.lowercased() : archiveName.lowercased()
        if lower.hasSuffix(".aar") || isAppleArchiveMagic(url) {
            try extractAppleArchive(fileAt: url, into: dir)
            return
        }
        try extractZip(fileAt: url, into: dir)
    }

    static func isAppleArchiveMagic(_ url: URL) -> Bool {
        let head = MTModelDownloadGate.readHead(url, limit: 4)
        guard head.count == 4 else { return false }
        let b = [UInt8](head)
        // Raw AppleArchive: "AA01" / "YAA1"; compressed AppleArchive: "pbz*" (pbze/pbzx/pbzl/pbzb), LZFSE "bvx*", LZMA 0xFD377A58
        if b == [0x41, 0x41, 0x30, 0x31] || b == [0x59, 0x41, 0x41, 0x31] { return true }
        if b[0] == 0x70 && b[1] == 0x62 && b[2] == 0x7A { return true } // pbze / pbzx / pbzl / pbzb
        if b[0] == 0x62 && b[1] == 0x76 && b[2] == 0x78 { return true } // bvx2 / bvx- / bvxn
        if b == [0xFD, 0x37, 0x7A, 0x58] { return true } // xz / lzma
        return false
    }

    static func extractAppleArchive(fileAt url: URL, into dir: URL) throws {
        #if canImport(AppleArchive) && canImport(System)
        let fm = FileManager.default
        try fm.createDirectory(at: dir, withIntermediateDirectories: true)
        guard let src = ArchiveByteStream.fileStream(
            path: FilePath(url.path),
            mode: .readOnly,
            options: [],
            permissions: FilePermissions(rawValue: 0o644)
        ) else { throw Err.bad("aar-open") }
        defer { try? src.close() }

        let head = MTModelDownloadGate.readHead(url, limit: 4)
        let b = [UInt8](head)
        let isRawAAR = (b == [0x41, 0x41, 0x30, 0x31] || b == [0x59, 0x41, 0x41, 0x31])
        let byteStream: ArchiveByteStream
        var decomp: ArchiveByteStream?
        if isRawAAR {
            byteStream = src
        } else {
            guard let d = ArchiveByteStream.decompressionStream(readingFrom: src) else {
                throw Err.bad("aar-decomp")
            }
            decomp = d
            byteStream = d
        }
        defer { try? decomp?.close() }

        guard let decode = ArchiveStream.decodeStream(readingFrom: byteStream) else {
            throw Err.bad("aar-decode")
        }
        defer { try? decode.close() }

        guard let extract = ArchiveStream.extractStream(
            extractingTo: FilePath(dir.path),
            flags: [.ignoreOperationNotPermitted]
        ) else { throw Err.bad("aar-extract") }
        defer { try? extract.close() }

        _ = try ArchiveStream.process(readingFrom: decode, writingTo: extract)
        #else
        throw Err.unsupportedFormat("AppleArchive unavailable")
        #endif
    }

    private static func u16(_ d: Data, _ i: Int) -> UInt16 {
        UInt16(d[i]) | (UInt16(d[i + 1]) << 8)
    }

    private static func u32(_ d: Data, _ i: Int) -> UInt32 {
        UInt32(u16(d, i)) | (UInt32(u16(d, i + 2)) << 16)
    }

    private static func u64(_ d: Data, _ i: Int) -> UInt64 {
        UInt64(u32(d, i)) | (UInt64(u32(d, i + 4)) << 32)
    }

    private static func readExact(_ fh: FileHandle, offset: UInt64, count: Int) throws -> Data {
        try fh.seek(toOffset: offset)
        guard count > 0 else { return Data() }
        var out = Data()
        out.reserveCapacity(count)
        while out.count < count {
            guard let chunk = try fh.read(upToCount: count - out.count), !chunk.isEmpty else {
                throw Err.bad("eof")
            }
            out.append(chunk)
        }
        return out
    }

    /// 仅读取中央目录（通常数 KB），解析所有条目元数据（完整支持 ZIP64）。
    static func zipEntries(fileAt url: URL) throws -> [ZipEntry] {
        let fh = try FileHandle(forReadingFrom: url)
        defer { try? fh.close() }
        return try zipEntries(handle: fh, fileSize: fileSize(of: url))
    }

    private static func fileSize(of url: URL) throws -> UInt64 {
        let attrs = try FileManager.default.attributesOfItem(atPath: url.path)
        guard let sz = (attrs[.size] as? NSNumber)?.uint64Value else { throw Err.bad("stat") }
        return sz
    }

    static func zipEntries(handle fh: FileHandle, fileSize: UInt64) throws -> [ZipEntry] {
        guard fileSize >= 22 else { throw Err.bad("eocd") }
        let tailLen = Int(min(fileSize, UInt64(22 + 65_535)))
        let tailStart = fileSize - UInt64(tailLen)
        let tail = try readExact(fh, offset: tailStart, count: tailLen)

        var eocdRel = -1
        var i = tail.count - 22
        while i >= 0 {
            if u32(tail, i) == 0x06054b50 { eocdRel = i; break }
            i -= 1
        }
        guard eocdRel >= 0 else { throw Err.bad("eocd") }

        var count = UInt64(u16(tail, eocdRel + 10))
        var cdSize = UInt64(u32(tail, eocdRel + 12))
        var cdOffset = UInt64(u32(tail, eocdRel + 16))

        // ZIP64 EOCD Locator（0x07064b50，紧邻 EOCD 前 20 字节）
        let eocdAbs = tailStart + UInt64(eocdRel)
        if (count == 0xFFFF || cdSize == 0xFFFFFFFF || cdOffset == 0xFFFFFFFF), eocdAbs >= 20 {
            let loc = try readExact(fh, offset: eocdAbs - 20, count: 20)
            if u32(loc, 0) == 0x07064b50 {
                let z64Off = u64(loc, 8)
                guard z64Off + 56 <= fileSize else { throw Err.bad("zip64-eocd") }
                let z64 = try readExact(fh, offset: z64Off, count: 56)
                guard u32(z64, 0) == 0x06064b50 else { throw Err.bad("zip64-sig") }
                count = u64(z64, 32)
                cdSize = u64(z64, 40)
                cdOffset = u64(z64, 48)
            }
        }

        guard cdOffset <= fileSize, cdSize <= fileSize - cdOffset, cdSize <= 64 * 1024 * 1024 else {
            throw Err.bad("cdir-range")
        }
        let cd = try readExact(fh, offset: cdOffset, count: Int(cdSize))
        var out: [ZipEntry] = []
        out.reserveCapacity(Int(min(count, 16_384)))
        var p = 0
        for _ in 0..<count {
            guard p + 46 <= cd.count, u32(cd, p) == 0x02014b50 else { throw Err.bad("cdir") }
            let method = u16(cd, p + 10)
            var comp = UInt64(u32(cd, p + 20))
            var size = UInt64(u32(cd, p + 24))
            let nlen = Int(u16(cd, p + 28))
            let xlen = Int(u16(cd, p + 30))
            let clen = Int(u16(cd, p + 32))
            var off = UInt64(u32(cd, p + 42))
            guard p + 46 + nlen + xlen + clen <= cd.count else { throw Err.bad("cdir-trunc") }
            guard let name = String(data: cd.subdata(in: (p + 46)..<(p + 46 + nlen)), encoding: .utf8) else {
                throw Err.bad("name")
            }

            // 解析 ZIP64 扩展字段（tag 0x0001，PKWARE APPNOTE §4.5.3 固定顺序）
            if comp == 0xFFFFFFFF || size == 0xFFFFFFFF || off == 0xFFFFFFFF {
                let xStart = p + 46 + nlen
                let xEnd = xStart + xlen
                var xp = xStart
                while xp + 4 <= xEnd {
                    let tag = u16(cd, xp)
                    let sz = Int(u16(cd, xp + 2))
                    xp += 4
                    guard xp + sz <= xEnd else { break }
                    if tag == 0x0001 {
                        var fp = xp
                        if size == 0xFFFFFFFF, fp + 8 <= xp + sz { size = u64(cd, fp); fp += 8 }
                        if comp == 0xFFFFFFFF, fp + 8 <= xp + sz { comp = u64(cd, fp); fp += 8 }
                        if off == 0xFFFFFFFF, fp + 8 <= xp + sz { off = u64(cd, fp); fp += 8 }
                        break
                    }
                    xp += sz
                }
            }

            out.append(ZipEntry(name: name, method: method, compSize: comp, size: size, localOffset: off))
            p += 46 + nlen + xlen + clen
        }
        return out
    }

    /// 恒定内存流式解包 ZIP / ZIP64（支持 method 0 STORE 与 method 8 raw DEFLATE）。
    static func extractZip(fileAt url: URL, into dir: URL, chunkBytes: Int = defaultChunkBytes) throws {
        let fm = FileManager.default
        try fm.createDirectory(at: dir, withIntermediateDirectories: true)
        let rootStd = dir.standardizedFileURL.path
        let rootPrefix = rootStd.hasSuffix("/") ? rootStd : rootStd + "/"

        let fh = try FileHandle(forReadingFrom: url)
        defer { try? fh.close() }
        let totalFileSize = try fileSize(of: url)
        let entries = try zipEntries(handle: fh, fileSize: totalFileSize)

        let step = max(16_384, chunkBytes)
        let srcBuf = UnsafeMutablePointer<UInt8>.allocate(capacity: step)
        let dstBuf = UnsafeMutablePointer<UInt8>.allocate(capacity: step)
        defer {
            srcBuf.deallocate()
            dstBuf.deallocate()
        }

        for e in entries {
            // 严格防 zip-slip：拒绝空段、`.`、`..`，并复核标准化目标路径仍在 dir 内。
            let parts = e.name.split(separator: "/").filter { $0 != ".." && $0 != "." && !$0.isEmpty }
            guard !parts.isEmpty else { continue }
            let clean = parts.joined(separator: "/")
            let dst = dir.appendingPathComponent(clean)
            let dstStd = dst.standardizedFileURL.path
            guard dstStd == rootStd || dstStd.hasPrefix(rootPrefix) else { throw Err.bad("zip-slip") }

            if e.name.hasSuffix("/") {
                try fm.createDirectory(at: dst, withIntermediateDirectories: true)
                continue
            }
            try fm.createDirectory(at: dst.deletingLastPathComponent(), withIntermediateDirectories: true)

            guard e.localOffset + 30 <= totalFileSize else { throw Err.bad("local") }
            let lhdr = try readExact(fh, offset: e.localOffset, count: 30)
            guard u32(lhdr, 0) == 0x04034b50 else { throw Err.bad("local") }
            let nlen = UInt64(u16(lhdr, 26))
            let xlen = UInt64(u16(lhdr, 28))
            let dataStart = e.localOffset + 30 + nlen + xlen
            guard dataStart <= totalFileSize, e.compSize <= totalFileSize - dataStart else {
                throw Err.bad("range")
            }

            if fm.fileExists(atPath: dst.path) { try? fm.removeItem(at: dst) }
            guard fm.createFile(atPath: dst.path, contents: nil) else { throw Err.bad("create") }
            let outFh = try FileHandle(forWritingTo: dst)
            defer { try? outFh.close() }

            if e.size == 0 { continue }
            try fh.seek(toOffset: dataStart)

            if e.method == 0 {
                guard e.compSize == e.size else { throw Err.bad("store-size") }
                var remaining = e.compSize
                while remaining > 0 {
                    let want = Int(min(UInt64(step), remaining))
                    try autoreleasepool {
                        guard let chunk = try fh.read(upToCount: want), chunk.count == want else {
                            throw Err.bad("eof")
                        }
                        try outFh.write(contentsOf: chunk)
                    }
                    remaining -= UInt64(want)
                }
            } else if e.method == 8 {
                var stream = compression_stream(
                    dst_ptr: dstBuf,
                    dst_size: step,
                    src_ptr: srcBuf,
                    src_size: 0,
                    state: nil
                )
                let initStatus = compression_stream_init(&stream, COMPRESSION_STREAM_DECODE, COMPRESSION_ZLIB)
                guard initStatus == COMPRESSION_STATUS_OK else { throw Err.bad("inflate-init") }
                defer { compression_stream_destroy(&stream) }

                var remaining = e.compSize
                var written: UInt64 = 0
                var finished = false
                while !finished {
                    var status: compression_status = COMPRESSION_STATUS_OK
                    try autoreleasepool {
                        if stream.src_size == 0 && remaining > 0 {
                            let want = Int(min(UInt64(step), remaining))
                            guard let chunk = try fh.read(upToCount: want), chunk.count == want else {
                                throw Err.bad("eof")
                            }
                            chunk.copyBytes(to: srcBuf, count: want)
                            stream.src_ptr = UnsafePointer(srcBuf)
                            stream.src_size = want
                            remaining -= UInt64(want)
                        }
                        stream.dst_ptr = dstBuf
                        stream.dst_size = step
                        let flags = (remaining == 0) ? Int32(COMPRESSION_STREAM_FINALIZE.rawValue) : 0
                        status = compression_stream_process(&stream, flags)
                        let produced = step - stream.dst_size
                        if produced > 0 {
                            let outData = Data(bytesNoCopy: dstBuf, count: produced, deallocator: .none)
                            try outFh.write(contentsOf: outData)
                            written += UInt64(produced)
                        }
                    }
                    switch status {
                    case COMPRESSION_STATUS_OK:
                        if remaining == 0 && stream.src_size == 0 && stream.dst_size == step {
                            // 防止损坏流在无输出无输入时死循环
                            let fin = compression_stream_process(&stream, Int32(COMPRESSION_STREAM_FINALIZE.rawValue))
                            let produced = step - stream.dst_size
                            if produced > 0 {
                                try outFh.write(contentsOf: Data(bytesNoCopy: dstBuf, count: produced, deallocator: .none))
                                written += UInt64(produced)
                            }
                            if fin == COMPRESSION_STATUS_END { finished = true }
                            else { throw Err.bad("inflate-stall") }
                        }
                    case COMPRESSION_STATUS_END:
                        finished = true
                    default:
                        throw Err.bad("inflate")
                    }
                }
                guard written == e.size else { throw Err.bad("inflate-size") }
            } else {
                throw Err.bad("method")
            }
        }
    }
}

// MARK: - BEL-455：零摩擦预装管线（Background Assets App Group 收件箱 + Bundle 预装目录）

/// 统一预装投递器：
///   1. 优先扫描 App Group Background Assets 收件箱（`<AppGroup>/mt-ba-inbox/`，消费后自动删除防双占空间）；
///   2. 其次扫描 App Bundle 内置预装目录（`<Bundle>/mt-preload/`，如 Mac 直装 DMG 内置 Pack A 或 iOS <25 MB 轻基础件，只读不删）；
///   3. 任何候选必须先通过 `MTStreamHash.verifyFile`（1 MiB 恒定内存流式 SHA-256 + 体积/报文头闸），校验不符静默跳过走网络兜底；
///   4. 通过后以恒定内存流式解压/原子落盘，并向 App Group 写入 0 字节 `.installed-<sha256>` 镜像戳，供 `BADownloaderExtension` 在小版本更新时零重下跳过。
enum MTModelPreload {
    struct PreloadRoot {
        let url: URL
        let consumeOnUse: Bool
    }

    static let inboxDirName = "mt-ba-inbox"
    static let installedMirrorDirName = "mt-ba-installed"
    static let bundlePreloadDirName = "mt-preload"

    static func appGroupContainerURL(appGroupId: String?) -> URL? {
        guard let gid = appGroupId, !gid.isEmpty else { return nil }
        return FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: gid)
    }

    static func baInboxDirectory(appGroupId: String?) -> URL? {
        appGroupContainerURL(appGroupId: appGroupId)?
            .appendingPathComponent(inboxDirName, isDirectory: true)
    }

    static func baInstalledMirrorDir(appGroupId: String?, dirName: String) -> URL? {
        guard !dirName.isEmpty, !dirName.contains(".."), !dirName.contains("/") else { return nil }
        return appGroupContainerURL(appGroupId: appGroupId)?
            .appendingPathComponent(installedMirrorDirName, isDirectory: true)
            .appendingPathComponent(dirName, isDirectory: true)
    }

    /// 供主 App 落盘模型后镜像 0 字节安装戳，让 `BADownloaderExtension` 后续更新直接跳过已装权重。
    static func recordInstalledMirror(appGroupId: String?, dirName: String, sha256: String) {
        let cleanSha = sha256.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard !cleanSha.isEmpty, let dir = baInstalledMirrorDir(appGroupId: appGroupId, dirName: dirName) else { return }
        let fm = FileManager.default
        try? fm.createDirectory(at: dir, withIntermediateDirectories: true)
        fm.createFile(atPath: dir.appendingPathComponent(".installed-" + cleanSha).path, contents: Data())
    }

    /// 供主 App 删包时同步清掉镜像戳。
    static func clearInstalledMirror(appGroupId: String?, dirName: String) {
        guard let dir = baInstalledMirrorDir(appGroupId: appGroupId, dirName: dirName) else { return }
        try? FileManager.default.removeItem(at: dir)
    }

    static func defaultSearchRoots(appGroupId: String?, bundleResourceURL: URL? = Bundle.main.resourceURL) -> [PreloadRoot] {
        var out: [PreloadRoot] = []
        if let inbox = baInboxDirectory(appGroupId: appGroupId) {
            out.append(PreloadRoot(url: inbox, consumeOnUse: true))
        }
        if let res = bundleResourceURL {
            out.append(PreloadRoot(url: res.appendingPathComponent(bundlePreloadDirName, isDirectory: true), consumeOnUse: false))
        }
        return out
    }

    /// 按目录结构 `<root>/<dirName>/<fileName>` → 扁平 `<root>/<fileName>` 顺序查找预装候选。
    static func findCandidate(fileName: String, dirName: String, in roots: [PreloadRoot]) -> (url: URL, consumeOnUse: Bool)? {
        guard !fileName.isEmpty, !fileName.contains(".."), !fileName.contains("/") else { return nil }
        let fm = FileManager.default
        for r in roots {
            if !dirName.isEmpty && !dirName.contains("..") && !dirName.contains("/") {
                let nested = r.url.appendingPathComponent(dirName, isDirectory: true).appendingPathComponent(fileName)
                if fm.fileExists(atPath: nested.path) {
                    return (nested, r.consumeOnUse)
                }
            }
            let flat = r.url.appendingPathComponent(fileName)
            if fm.fileExists(atPath: flat.path) {
                return (flat, r.consumeOnUse)
            }
        }
        return nil
    }

    /// 若本地预装目录存在与 `expectedSha256` 逐字节吻合的 `.zip`/`.aar` 归档，则恒定内存流式解压并原子换入 `destinationDir`。
    /// - Returns: `true` 表示已从本地预装完成（调用方可跳过网络下载）；`false` 表示无可用预装（或版本过期已自动清理），应走网络兜底。
    @discardableResult
    static func seedArchiveIfAvailable(
        fileName: String,
        dirName: String,
        expectedSha256: String,
        expectedSize: Int64,
        destinationDir: URL,
        searchRoots: [PreloadRoot],
        appGroupId: String? = nil
    ) throws -> Bool {
        guard let hit = findCandidate(fileName: fileName, dirName: dirName, in: searchRoots) else {
            return false
        }
        let fm = FileManager.default
        do {
            try MTStreamHash.verifyFile(hit.url, expectedSha256: expectedSha256, expectedSize: expectedSize)
        } catch {
            // 收件箱里的过期/残损归档立即清掉，改走网络下载新版本；只读 Bundle 绝不删。
            if hit.consumeOnUse { try? fm.removeItem(at: hit.url) }
            return false
        }
        let unpackedEst = max(expectedSize * 2, expectedSize)
        try MTStoragePreflight.requireSpace(at: destinationDir, unpackedBytes: unpackedEst)
        let parent = destinationDir.deletingLastPathComponent()
        try fm.createDirectory(at: parent, withIntermediateDirectories: true)
        let stage = parent.appendingPathComponent(".staging-" + UUID().uuidString, isDirectory: true)
        do {
            try MTStreamArchive.extract(fileAt: hit.url, archiveName: fileName, into: stage)
            fm.createFile(
                atPath: stage.appendingPathComponent(".installed-" + expectedSha256.lowercased()).path,
                contents: Data()
            )
            if fm.fileExists(atPath: destinationDir.path) {
                try? fm.removeItem(at: destinationDir)
            }
            try fm.moveItem(at: stage, to: destinationDir)
        } catch {
            try? fm.removeItem(at: stage)
            throw error
        }
        if hit.consumeOnUse {
            try? fm.removeItem(at: hit.url)
        }
        recordInstalledMirror(appGroupId: appGroupId, dirName: dirName, sha256: expectedSha256)
        return true
    }

    /// 若本地预装目录存在与 `expectedSha256` 逐字节吻合的单文件模型（如 `.onnx`），则原子落盘并写 `.installed-<sha256>`。
    @discardableResult
    static func seedRawFileIfAvailable(
        fileName: String,
        dirName: String,
        expectedSha256: String,
        expectedSize: Int64,
        destinationFile: URL,
        stampDir: URL,
        searchRoots: [PreloadRoot],
        appGroupId: String? = nil
    ) throws -> Bool {
        guard let hit = findCandidate(fileName: fileName, dirName: dirName, in: searchRoots) else {
            return false
        }
        let fm = FileManager.default
        do {
            try MTStreamHash.verifyFile(hit.url, expectedSha256: expectedSha256, expectedSize: expectedSize)
        } catch {
            if hit.consumeOnUse { try? fm.removeItem(at: hit.url) }
            return false
        }
        try MTStoragePreflight.requireSpace(at: stampDir, unpackedBytes: max(expectedSize, 0))
        try fm.createDirectory(at: stampDir, withIntermediateDirectories: true)
        let stageFile = stampDir.appendingPathComponent(".staging-" + UUID().uuidString + "-" + fileName)
        do {
            if hit.consumeOnUse {
                try fm.moveItem(at: hit.url, to: stageFile)
            } else {
                try fm.copyItem(at: hit.url, to: stageFile)
            }
            if fm.fileExists(atPath: destinationFile.path) {
                try? fm.removeItem(at: destinationFile)
            }
            try fm.moveItem(at: stageFile, to: destinationFile)
            fm.createFile(
                atPath: stampDir.appendingPathComponent(".installed-" + expectedSha256.lowercased()).path,
                contents: Data()
            )
        } catch {
            try? fm.removeItem(at: stageFile)
            throw error
        }
        recordInstalledMirror(appGroupId: appGroupId, dirName: dirName, sha256: expectedSha256)
        return true
    }

    /// App 启动时清扫超过 `maxAgeSeconds`（默认 7 天）仍未被消费的过期收件箱残留文件。
    @discardableResult
    static func reapStaleInboxFiles(in inboxDir: URL, maxAgeSeconds: TimeInterval = 7 * 86400, now: Date = Date()) -> Int {
        let fm = FileManager.default
        guard fm.fileExists(atPath: inboxDir.path),
              let en = fm.enumerator(at: inboxDir, includingPropertiesForKeys: [.isRegularFileKey, .contentModificationDateKey], options: [.skipsHiddenFiles]) else {
            return 0
        }
        var removed = 0
        for case let item as URL in en {
            guard let vals = try? item.resourceValues(forKeys: [.isRegularFileKey, .contentModificationDateKey]),
                  vals.isRegularFile == true else { continue }
            let mtime = vals.contentModificationDate ?? Date.distantPast
            if now.timeIntervalSince(mtime) >= maxAgeSeconds {
                if (try? fm.removeItem(at: item)) != nil {
                    removed += 1
                }
            }
        }
        return removed
    }
}
