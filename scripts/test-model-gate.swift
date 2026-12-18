// scripts/test-model-gate.swift — BEL-327 下载前闸门真值表。
// 编译：`npm run test:model-gate`
//   swiftc app/native/model-gate.swift scripts/test-model-gate.swift -o "$TMPDIR/mt-model-gate"
// 这里跑的是**生产代码**（app/native/model-gate.swift），不是复制一份实现。
import Foundation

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

    if failures > 0 {
        FileHandle.standardError.write(("\(failures) check(s) failed\n").data(using: .utf8)!)
        exit(1)
    }
    print("test-model-gate: 11 scenarios OK")
    }
}
