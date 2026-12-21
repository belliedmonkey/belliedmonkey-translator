// scripts/test-model-gate.swift — BEL-327 下载前闸门真值表。
// 编译：`npm run test:model-gate`
//   swiftc app/native/model-gate.swift scripts/test-model-gate.swift -o "$TMPDIR/mt-model-gate"
// 这里跑的是**生产代码**（app/native/model-gate.swift），不是复制一份实现。
import Foundation
import CryptoKit
#if canImport(AppleArchive) && canImport(System)
import AppleArchive
import System
#endif

var failures = 0
func check(_ ok: Bool, _ msg: String) {
    if !ok {
        failures += 1
        FileHandle.standardError.write(("FAIL: " + msg + "\n").data(using: .utf8)!)
    }
}
func expectFailure(_ body: () throws -> Void) -> MTModelGateFailure? {
    do { try body(); return nil }
    catch let e as MTModelGateFailure { return e }
    catch { return nil }
}

@main
struct ModelGateTests {
    static func main() {
    let binary = Data([0x08, 0x07, 0x12, 0x03, 0x6F, 0x6E, 0x6E, 0x78, 0x00, 0x01])
    let html = "<!DOCTYPE html><html><body>502 Bad Gateway</body></html>".data(using: .utf8)!
    let json = "{\"error\":\"rate limited\"}".data(using: .utf8)!
    let expected: Int64 = 643_854

    // 1) HTTP 成功 + 正常 octet-stream + 大小正确 ⇒ 放行。
    do {
        try MTModelDownloadGate.validate(status: 200, mime: "application/octet-stream",
                                         expectedSize: expected, declaredLength: expected,
                                         actualSize: expected, head: binary)
        check(true, "")
    } catch { check(false, "正常模型被闸门拦住：\(error)") }

    // 2) HTTP 非 2xx ⇒ http:<code>（100...599），越界回退 http，绝不当模型去哈希。
    for code in [403, 404, 407, 502, 503] {
        if let f = expectFailure({
            try MTModelDownloadGate.validate(status: code, mime: "application/octet-stream",
                                             expectedSize: expected, declaredLength: 0,
                                             actualSize: expected, head: binary)
        }) {
            check(f == .http(code), "\(code) 应归 http(\(code))，实际 \(f)")
            check(f.protocolCode == "http:\(code)", "\(code) 协议码应为 http:\(code)，实际 \(f.protocolCode)")
            check(f.urlError.code == .badServerResponse, "\(code) 的 URLError 应为 badServerResponse")
        } else { check(false, "\(code) 没有被拒绝") }
    }
    for bad in [0, 99, 600, 999] {
        let f = MTModelGateFailure.http(bad)
        check(f.protocolCode == "http", "越界状态 \(bad) 协议码应回退 http，实际 \(f.protocolCode)")
    }

    // 3) HTTP 200 但 Content-Type 是 HTML ⇒ http，不能先哈希。
    if let f = expectFailure({
        try MTModelDownloadGate.validate(status: 200, mime: "text/html; charset=utf-8",
                                         expectedSize: expected, declaredLength: expected,
                                         actualSize: expected, head: html)
    }) {
        check(f.protocolCode == "http", "HTML 错误页协议码应为 http，实际 \(f.protocolCode)")
        if case .content = f { check(true, "") } else { check(false, "HTML 错误页应为 .content，实际 \(f)") }
    } else { check(false, "HTML Content-Type 没有被拒绝") }

    // 4) Content-Type 谎报 octet-stream，但正文是 HTML ⇒ 仍要按正文前缀拒绝。
    if let f = expectFailure({
        try MTModelDownloadGate.validate(status: 200, mime: "application/octet-stream",
                                         expectedSize: expected, declaredLength: expected,
                                         actualSize: expected, head: html)
    }) {
        check(f.protocolCode == "http", "伪装 octet-stream 的 HTML 应归 http")
    } else { check(false, "伪装 octet-stream 的 HTML 没有被正文前缀拦住") }

    // 5) 短响应 / 大小不符 ⇒ sha（既有 hash 分桶），不能当模型哈希。
    if let f = expectFailure({
        try MTModelDownloadGate.validate(status: 200, mime: "application/octet-stream",
                                         expectedSize: expected, declaredLength: expected,
                                         actualSize: 1_000, head: binary)
    }) {
        check(f.protocolCode == "sha", "短响应协议码应为 sha，实际 \(f.protocolCode)")
        check(f == .size(expected: expected, actual: 1_000), "短响应大小应精确记录，实际 \(f)")
        check(f.urlError.code == .cannotDecodeContentData, "短响应 URLError 应为 cannotDecodeContentData")
    } else { check(false, "短响应没有被拒绝") }

    // 6) 实际字节数对、但 HTTP 声明长度与清单不符 ⇒ sha（拿错了对象）。
    if let f = expectFailure({
        try MTModelDownloadGate.validate(status: 200, mime: "application/octet-stream",
                                         expectedSize: expected, declaredLength: 12,
                                         actualSize: expected, head: binary)
    }) {
        check(f.protocolCode == "sha", "声明长度不符应归 sha")
    } else { check(false, "声明长度不符没有被拒绝") }

    // 7) 清单大小未知（0）⇒ 不凭大小拒绝，只看 HTTP/MIME/正文。
    do {
        try MTModelDownloadGate.validate(status: 200, mime: "application/octet-stream",
                                         expectedSize: 0, declaredLength: -1,
                                         actualSize: 12, head: binary)
        check(true, "")
    } catch { check(false, "未知大小不应被大小阈值拒绝：\(error)") }

    // 7b) 断点续传的 206 只声明剩余字节；最终落盘大小才是整份判据。
    do {
        try MTModelDownloadGate.validate(status: 206, mime: "application/octet-stream",
                                         expectedSize: expected, declaredLength: 1024,
                                         actualSize: expected, head: binary)
        check(true, "")
    } catch { check(false, "206 续传不应拿剩余长度判整份：\(error)") }

    // 8) JSON 错误体（MIME 是 octet-stream）⇒ http。
    if let f = expectFailure({
        try MTModelDownloadGate.validate(status: 200, mime: "application/octet-stream",
                                         expectedSize: Int64(json.count), declaredLength: Int64(json.count),
                                         actualSize: Int64(json.count), head: json)
    }) {
        check(f.protocolCode == "http", "JSON 错误体应归 http")
    } else { check(false, "JSON 错误体没有被正文前缀拦住") }

    // 9) 落盘文件复核：短文件在 Data(contentsOf:)/sha256 之前就被拦住。
    let tmp = URL(fileURLWithPath: NSTemporaryDirectory())
        .appendingPathComponent("mt-model-gate-\(UUID().uuidString)")
    try? Data(repeating: 0x08, count: 10).write(to: tmp)
    if let f = expectFailure({
        try MTModelDownloadGate.validateDownloadedFile(tmp, expectedSize: expected)
    }) {
        check(f.protocolCode == "sha", "落盘短文件应归 sha，实际 \(f.protocolCode)")
    } else { check(false, "落盘短文件没有被拒绝") }
    try? FileManager.default.removeItem(at: tmp)

    // 10) 落盘 HTML（大小恰好对上）仍按正文拒绝。
    let tmp2 = URL(fileURLWithPath: NSTemporaryDirectory())
        .appendingPathComponent("mt-model-gate-\(UUID().uuidString)")
    try? html.write(to: tmp2)
    if let f = expectFailure({
        try MTModelDownloadGate.validateDownloadedFile(tmp2, expectedSize: Int64(html.count))
    }) {
        check(f.protocolCode == "http", "落盘 HTML 应归 http，实际 \(f.protocolCode)")
    } else { check(false, "落盘 HTML 没有被拒绝") }
    try? FileManager.default.removeItem(at: tmp2)

    // ─── BEL-455：磁盘空间预检 / 孤儿 staging 回收 / 流式 SHA-256 / 流式 ZIP64 & AppleArchive 解压 ───
    let workRoot = URL(fileURLWithPath: NSTemporaryDirectory())
        .appendingPathComponent("mt-bel455-test-\(UUID().uuidString)", isDirectory: true)
    let fm = FileManager.default
    try? fm.createDirectory(at: workRoot, withIntermediateDirectories: true)
    defer { try? fm.removeItem(at: workRoot) }

    // 11) 磁盘空间预检：正常大小放行，超大需求报 .diskFull (protocolCode == "disk")
    do {
        try MTStoragePreflight.requireSpace(at: workRoot, unpackedBytes: 1_048_576, minFloorBytes: 1_048_576)
        check(true, "")
    } catch { check(false, "1 MB 空间预检不应失败：\(error)") }
    if let f = expectFailure({
        try MTStoragePreflight.requireSpace(at: workRoot, unpackedBytes: Int64.max / 4)
    }) {
        check(f.protocolCode == "disk", "磁盘不足协议码应为 disk，实际 \(f.protocolCode)")
        check(f.urlError.code == .cannotWriteToFile, "磁盘不足 URLError 应为 cannotWriteToFile")
    } else { check(false, "超大磁盘需求未被 MTStoragePreflight 拦截") }

    // 12) 孤儿 .staging-* 回收 + 目录体积统计
    let goodDir = workRoot.appendingPathComponent("sensevoice-v4", isDirectory: true)
    let orphan1 = workRoot.appendingPathComponent(".staging-abc123", isDirectory: true)
    let orphan2 = workRoot.appendingPathComponent(".staging-def456", isDirectory: true)
    try? fm.createDirectory(at: goodDir, withIntermediateDirectories: true)
    try? fm.createDirectory(at: orphan1, withIntermediateDirectories: true)
    try? fm.createDirectory(at: orphan2, withIntermediateDirectories: true)
    try? Data(repeating: 0x42, count: 4096).write(to: goodDir.appendingPathComponent("model.onnx"))
    try? Data(repeating: 0x11, count: 8192).write(to: orphan1.appendingPathComponent("partial.onnx"))
    let cleaned = MTStoragePreflight.gcOrphanStaging(in: [workRoot])
    check(cleaned == 2, "应清理 2 个孤儿 staging 目录，实际 \(cleaned)")
    check(fm.fileExists(atPath: goodDir.appendingPathComponent("model.onnx").path), "正式模型目录不应被误删")
    check(!fm.fileExists(atPath: orphan1.path) && !fm.fileExists(atPath: orphan2.path), "孤儿 staging 未删净")
    check(MTStoragePreflight.directorySizeBytes(goodDir) == 4096, "目录大小统计应为 4096")

    // 13) 1 MiB 流式 SHA-256 与整块 CryptoKit.SHA256 逐字节一致（3.5 MiB 多块跨越）
    let bigBlobURL = workRoot.appendingPathComponent("blob35m.bin")
    var blobBytes = [UInt8](repeating: 0, count: 3_670_016)
    for i in 0..<blobBytes.count { blobBytes[i] = UInt8((i &* 31 &+ (i >> 9)) & 0xFF) }
    let blobData = Data(blobBytes)
    try? blobData.write(to: bigBlobURL)
    let expectedHash = SHA256.hash(data: blobData).map { String(format: "%02x", $0) }.joined()
    do {
        let gotHash = try MTStreamHash.sha256(fileAt: bigBlobURL, chunkBytes: 262_144)
        check(gotHash == expectedHash, "流式 SHA-256 应匹配：\(gotHash) vs \(expectedHash)")
        try MTStreamHash.verifyFile(bigBlobURL, expectedSha256: expectedHash, expectedSize: Int64(blobData.count))
    } catch { check(false, "流式 SHA-256 失败：\(error)") }

    // 14) 流式 ZIP 解压（STORE + 3.5 MiB DEFLATE + 嵌套目录 + zip-slip 防护）
    let zipURL = workRoot.appendingPathComponent("sample.zip")
    let zipSrc = workRoot.appendingPathComponent("zip-src", isDirectory: true)
    let zipOut = workRoot.appendingPathComponent("zip-out", isDirectory: true)
    try? fm.createDirectory(at: zipSrc.appendingPathComponent("sub/dir", isDirectory: true), withIntermediateDirectories: true)
    let smallTxt = "hello-store-entry-bel455\n".data(using: .utf8)!
    try? smallTxt.write(to: zipSrc.appendingPathComponent("sub/dir/readme.txt"))
    try? blobData.write(to: zipSrc.appendingPathComponent("weights.bin"))
    let pZip = Process()
    pZip.executableURL = URL(fileURLWithPath: "/usr/bin/zip")
    pZip.currentDirectoryURL = zipSrc
    pZip.arguments = ["-q", "-r", zipURL.path, "sub/dir/readme.txt", "weights.bin"]
    try? pZip.run(); pZip.waitUntilExit()
    if pZip.terminationStatus == 0 {
        do {
            try MTStreamArchive.extractZip(fileAt: zipURL, into: zipOut, chunkBytes: 65_536)
            let gotTxt = try Data(contentsOf: zipOut.appendingPathComponent("sub/dir/readme.txt"))
            let gotBig = try Data(contentsOf: zipOut.appendingPathComponent("weights.bin"))
            check(gotTxt == smallTxt, "流式解压小文件字节应一致")
            check(gotBig == blobData, "流式解压 3.5 MiB DEFLATE 文件字节应完全一致")
        } catch { check(false, "流式 ZIP 解压失败：\(error)") }
    } else {
        check(false, "/usr/bin/zip 构建测试归档失败")
    }

    // 15) 合成 ZIP64 扩展头 + zip-slip 条目安全校验
    func makeSyntheticZip64(entryName: String, payload: Data) -> Data {
        func w16(_ v: UInt16) -> Data { var x = v.littleEndian; return Data(bytes: &x, count: 2) }
        func w32(_ v: UInt32) -> Data { var x = v.littleEndian; return Data(bytes: &x, count: 4) }
        func w64(_ v: UInt64) -> Data { var x = v.littleEndian; return Data(bytes: &x, count: 8) }
        let nameData = Data(entryName.utf8)
        var d = Data()
        // Local file header (method 0 STORE)
        let localOff: UInt64 = 0
        d.append(w32(0x04034b50)); d.append(w16(45)); d.append(w16(0)); d.append(w16(0))
        d.append(w16(0)); d.append(w16(0)); d.append(w32(0))
        d.append(w32(UInt32(payload.count))); d.append(w32(UInt32(payload.count)))
        d.append(w16(UInt16(nameData.count))); d.append(w16(0))
        d.append(nameData); d.append(payload)
        let cdOff = UInt64(d.count)
        // Central directory header with 0xFFFFFFFF sentinels + ZIP64 extra field (0x0001)
        var extra = Data()
        extra.append(w16(0x0001)); extra.append(w16(24))
        extra.append(w64(UInt64(payload.count)))
        extra.append(w64(UInt64(payload.count)))
        extra.append(w64(localOff))
        var cd = Data()
        cd.append(w32(0x02014b50)); cd.append(w16(45)); cd.append(w16(45)); cd.append(w16(0)); cd.append(w16(0))
        cd.append(w16(0)); cd.append(w16(0)); cd.append(w32(0))
        cd.append(w32(0xFFFFFFFF)); cd.append(w32(0xFFFFFFFF))
        cd.append(w16(UInt16(nameData.count))); cd.append(w16(UInt16(extra.count))); cd.append(w16(0))
        cd.append(w16(0)); cd.append(w16(0)); cd.append(w32(0)); cd.append(w32(0xFFFFFFFF))
        cd.append(nameData); cd.append(extra)
        d.append(cd)
        let z64EocdOff = UInt64(d.count)
        // ZIP64 EOCD (56 bytes)
        d.append(w32(0x06064b50)); d.append(w64(44)); d.append(w16(45)); d.append(w16(45))
        d.append(w32(0)); d.append(w32(0)); d.append(w64(1)); d.append(w64(1))
        d.append(w64(UInt64(cd.count))); d.append(w64(cdOff))
        // ZIP64 EOCD Locator (20 bytes)
        d.append(w32(0x07064b50)); d.append(w32(0)); d.append(w64(z64EocdOff)); d.append(w32(1))
        // Standard EOCD with 0xFFFF / 0xFFFFFFFF sentinels
        d.append(w32(0x06054b50)); d.append(w16(0)); d.append(w16(0))
        d.append(w16(0xFFFF)); d.append(w16(0xFFFF))
        d.append(w32(0xFFFFFFFF)); d.append(w32(0xFFFFFFFF)); d.append(w16(0))
        return d
    }
    let z64Payload = Data("zip64-streaming-ok".utf8)
    let z64URL = workRoot.appendingPathComponent("z64.zip")
    let z64Out = workRoot.appendingPathComponent("z64-out", isDirectory: true)
    try? makeSyntheticZip64(entryName: "../../safe/nested.txt", payload: z64Payload).write(to: z64URL)
    do {
        try MTStreamArchive.extract(fileAt: z64URL, archiveName: "z64.zip", into: z64Out)
        let got = try Data(contentsOf: z64Out.appendingPathComponent("safe/nested.txt"))
        check(got == z64Payload, "ZIP64 解压内容应匹配")
        check(!fm.fileExists(atPath: workRoot.appendingPathComponent("safe/nested.txt").path), "zip-slip 路径穿越未被剥离")
    } catch { check(false, "ZIP64 解析与解包失败：\(error)") }

    // 16) AppleArchive (.aar LZFSE) 流式解包闭环
    #if canImport(AppleArchive) && canImport(System)
    let aarURL = workRoot.appendingPathComponent("pack.aar")
    let aarOut = workRoot.appendingPathComponent("aar-out", isDirectory: true)
    do {
        guard let dstStream = ArchiveByteStream.fileStream(
            path: FilePath(aarURL.path),
            mode: .writeOnly,
            options: [.create, .truncate],
            permissions: FilePermissions(rawValue: 0o644)
        ),
        let compStream = ArchiveByteStream.compressionStream(using: .lzfse, writingTo: dstStream),
        let encStream = ArchiveStream.encodeStream(writingTo: compStream) else {
            throw MTStreamArchive.Err.bad("aar-create")
        }
        try encStream.writeDirectoryContents(
            archiveFrom: FilePath(zipSrc.path),
            keySet: ArchiveHeader.FieldKeySet("TYP,PAT,DAT,MOD")!
        )
        try encStream.close(); try compStream.close(); try dstStream.close()
        check(MTStreamArchive.isAppleArchiveMagic(aarURL), "LZFSE .aar 魔数应被识别")
        try MTStreamArchive.extract(fileAt: aarURL, archiveName: "pack.aar", into: aarOut)
        let gotAarBig = try Data(contentsOf: aarOut.appendingPathComponent("weights.bin"))
        check(gotAarBig == blobData, "AppleArchive .aar 流式解压 3.5 MiB 文件字节应一致")
    } catch { check(false, "AppleArchive .aar 往返失败：\(error)") }
    #endif

    // 17) 截断损坏的 ZIP 必须拒绝
    let badZip = workRoot.appendingPathComponent("bad.zip")
    try? Data(repeating: 0x50, count: 64).write(to: badZip)
    var badThrew = false
    do { try MTStreamArchive.extractZip(fileAt: badZip, into: workRoot.appendingPathComponent("bad-out")) }
    catch { badThrew = true }
    check(badThrew, "损坏 ZIP 必须抛错")

    // 18) BEL-455 MTModelPreload：BA 收件箱 ZIP 预装 → 流式验签解包 + 消费删原文件
    do {
        let baInbox = workRoot.appendingPathComponent("ba-inbox", isDirectory: true)
        let bundlePre = workRoot.appendingPathComponent("bundle-preload", isDirectory: true)
        let nestedInboxDir = baInbox.appendingPathComponent("sherpa-onnx-sense-voice", isDirectory: true)
        try fm.createDirectory(at: nestedInboxDir, withIntermediateDirectories: true)
        try fm.createDirectory(at: bundlePre, withIntermediateDirectories: true)
        let inboxZip = nestedInboxDir.appendingPathComponent("pack-a.zip")
        try fm.copyItem(at: zipURL, to: inboxZip)
        let zipSha = try MTStreamHash.sha256(fileAt: inboxZip)
        let zipSz = ((try fm.attributesOfItem(atPath: inboxZip.path))[.size] as? NSNumber)?.int64Value ?? 0
        let dstDir = workRoot.appendingPathComponent("seeded-pack-a", isDirectory: true)
        let seeded = try MTModelPreload.seedArchiveIfAvailable(
            fileName: "pack-a.zip",
            dirName: "sherpa-onnx-sense-voice",
            expectedSha256: zipSha,
            expectedSize: zipSz,
            destinationDir: dstDir,
            searchRoots: [
                MTModelPreload.PreloadRoot(url: baInbox, consumeOnUse: true),
                MTModelPreload.PreloadRoot(url: bundlePre, consumeOnUse: false),
            ]
        )
        check(seeded, "BA 收件箱合法 ZIP 应直接预装成功")
        check(fm.fileExists(atPath: dstDir.appendingPathComponent(".installed-" + zipSha).path), "预装后应落 .installed-<sha256> 戳")
        check(!fm.fileExists(atPath: inboxZip.path), "BA 收件箱归档消费后应立即删除防双占空间")
        let gotBig = try Data(contentsOf: dstDir.appendingPathComponent("weights.bin"))
        check(gotBig == blobData, "BA 预装解压内容应逐字节一致")
    } catch { check(false, "场景 18 失败：\(error)") }

    // 19) BEL-455 MTModelPreload：只读 Bundle 预装应保留源文件不删
    do {
        let roRoot = workRoot.appendingPathComponent("ro-bundle-preload", isDirectory: true)
        let roNested = roRoot.appendingPathComponent("silero-vad", isDirectory: true)
        try fm.createDirectory(at: roNested, withIntermediateDirectories: true)
        let rawSrc = roNested.appendingPathComponent("silero_vad.onnx")
        let rawBytes = Data(repeating: 0x42, count: 4096)
        try rawBytes.write(to: rawSrc)
        let rawSha = try MTStreamHash.sha256(fileAt: rawSrc)
        let dstDir = workRoot.appendingPathComponent("seeded-vad", isDirectory: true)
        let dstFile = dstDir.appendingPathComponent("silero_vad.onnx")
        let seeded = try MTModelPreload.seedRawFileIfAvailable(
            fileName: "silero_vad.onnx",
            dirName: "silero-vad",
            expectedSha256: rawSha,
            expectedSize: Int64(rawBytes.count),
            destinationFile: dstFile,
            stampDir: dstDir,
            searchRoots: [MTModelPreload.PreloadRoot(url: roRoot, consumeOnUse: false)]
        )
        check(seeded, "Bundle 只读单文件模型应预装成功")
        check(fm.fileExists(atPath: rawSrc.path), "只读 Bundle 预装源文件绝不可被删除")
        check(fm.fileExists(atPath: dstDir.appendingPathComponent(".installed-" + rawSha).path), "单文件预装应落 .installed 戳")
        check((try? Data(contentsOf: dstFile)) == rawBytes, "单文件预装字节应一致")
    } catch { check(false, "场景 19 失败：\(error)") }

    // 20) BEL-455 MTModelPreload：SHA-256 过期/篡改的收件箱文件必须静默拒绝并清除，交网络兜底
    do {
        let staleInbox = workRoot.appendingPathComponent("stale-sha-inbox", isDirectory: true)
        try fm.createDirectory(at: staleInbox, withIntermediateDirectories: true)
        let badFile = staleInbox.appendingPathComponent("smart-turn.onnx")
        try Data(repeating: 0x99, count: 1024).write(to: badFile)
        let dstDir = workRoot.appendingPathComponent("seeded-turn", isDirectory: true)
        let seeded = try MTModelPreload.seedRawFileIfAvailable(
            fileName: "smart-turn.onnx",
            dirName: "smart-turn-bm12",
            expectedSha256: String(repeating: "a", count: 64),
            expectedSize: 1024,
            destinationFile: dstDir.appendingPathComponent("smart-turn.onnx"),
            stampDir: dstDir,
            searchRoots: [MTModelPreload.PreloadRoot(url: staleInbox, consumeOnUse: true)]
        )
        check(!seeded, "SHA 不匹配的收件箱文件必须返回 false 走网络兜底")
        check(!fm.fileExists(atPath: badFile.path), "SHA 不匹配的收件箱脏文件应被顺手清除")
    } catch { check(false, "场景 20 失败：\(error)") }

    // 21) BEL-455 MTModelPreload：超期 7 天收件箱孤儿文件清理（保留新鲜文件）
    do {
        let gcDir = workRoot.appendingPathComponent("inbox-gc", isDirectory: true)
        try fm.createDirectory(at: gcDir, withIntermediateDirectories: true)
        let oldFile = gcDir.appendingPathComponent("old.zip")
        let freshFile = gcDir.appendingPathComponent("fresh.zip")
        try Data("old".utf8).write(to: oldFile)
        try Data("fresh".utf8).write(to: freshFile)
        let tenDaysAgo = Date().addingTimeInterval(-10 * 86400)
        try fm.setAttributes([.modificationDate: tenDaysAgo], ofItemAtPath: oldFile.path)
        let reaped = MTModelPreload.reapStaleInboxFiles(in: gcDir, maxAgeSeconds: 7 * 86400)
        check(reaped == 1, "应回收 1 个过期文件，实测 \(reaped)")
        check(!fm.fileExists(atPath: oldFile.path), "超期文件应被清除")
        check(fm.fileExists(atPath: freshFile.path), "新鲜文件必须保留")
    } catch { check(false, "场景 21 失败：\(error)") }

    if failures > 0 {
        FileHandle.standardError.write(("\(failures) check(s) failed\n").data(using: .utf8)!)
        exit(1)
    }
    print("test-model-gate: 21 scenarios OK")
    }
}
