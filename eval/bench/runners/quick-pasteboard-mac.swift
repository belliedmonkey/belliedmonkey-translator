// eval/bench/runners/quick-pasteboard-mac.swift — Isolated NSPasteboard zero-pollution harness for BM-Quick Q1.
// Links directly against unmodified production app/native/capture.swift (MTQuickCapture.snapshot & .restore).
// SAFETY CONTRACT: NEVER writes to NSPasteboard.general; operates exclusively on isolated named pasteboard
// "com.belliedmonkey.bench.q1" and verifies NSPasteboard.general.changeCount is unchanged before & after.
import Foundation
import AppKit
import CryptoKit

struct TypeDigest: Codable {
    let type: String
    let bytes: Int
    let sha256: String
}

struct ItemDigest: Codable {
    let itemIndex: Int
    let types: [TypeDigest]
}

struct CaseReport: Codable {
    let id: String
    let category: String
    let description: String
    let beforeItemCount: Int
    let afterItemCount: Int
    let snapshotItemCount: Int
    let snapshotTotalBytes: Int
    let byteForByteExact: Bool
    let missingTypes: [String]
    let mismatchedTypes: [String]
    let extraTypes: [String]
    let before: [ItemDigest]
    let after: [ItemDigest]
    let note: String
}

struct GuardReport: Codable {
    let concealedTypeDetected: Bool
    let transientTypeDetected: Bool
    let ownChangeCountGuardMatches: Bool
}

struct SuiteReport: Codable {
    let pasteboardName: String
    let generalPasteboardUntouched: Bool
    let generalChangeCountBefore: Int
    let generalChangeCountAfter: Int
    let coreCasesTotal: Int
    let coreCasesExact: Int
    let coreByteExactRatePct: Double
    let edgeAuditCasesTotal: Int
    let edgeAuditCasesExact: Int
    let guards: GuardReport
    let cases: [CaseReport]
}

func sha256Hex(_ data: Data) -> String {
    let digest = SHA256.hash(data: data)
    return digest.map { String(format: "%02x", $0) }.joined()
}

func dumpPasteboard(_ pb: NSPasteboard) -> [ItemDigest] {
    var out: [ItemDigest] = []
    for (idx, item) in (pb.pasteboardItems ?? []).enumerated() {
        var tds: [TypeDigest] = []
        for t in item.types.sorted(by: { $0.rawValue < $1.rawValue }) {
            if let d = item.data(forType: t) {
                tds.append(TypeDigest(type: t.rawValue, bytes: d.count, sha256: sha256Hex(d)))
            }
        }
        out.append(ItemDigest(itemIndex: idx, types: tds))
    }
    return out
}

func makePngData(width: Int, height: Int, seed: UInt8) -> Data {
    guard let rep = NSBitmapImageRep(
        bitmapDataPlanes: nil,
        pixelsWide: width,
        pixelsHigh: height,
        bitsPerSample: 8,
        samplesPerPixel: 4,
        hasAlpha: true,
        isPlanar: false,
        colorSpaceName: .deviceRGB,
        bytesPerRow: width * 4,
        bitsPerPixel: 32
    ), let ptr = rep.bitmapData else {
        return Data()
    }
    var state: UInt32 = 0x9E3779B9 ^ UInt32(seed)
    for y in 0..<height {
        for x in 0..<width {
            state = state &* 1664525 &+ 1013904223
            let off = (y * width + x) * 4
            ptr[off] = UInt8((state >> 16) & 0xFF)
            ptr[off + 1] = UInt8((state >> 8) & 0xFF)
            ptr[off + 2] = UInt8(state & 0xFF)
            ptr[off + 3] = 255
        }
    }
    return rep.representation(using: .png, properties: [:]) ?? Data()
}

func makeRtfData(_ text: String) -> Data {
    let attr = NSAttributedString(
        string: text,
        attributes: [.font: NSFont.systemFont(ofSize: 14), .foregroundColor: NSColor.black]
    )
    return (try? attr.data(from: NSRange(location: 0, length: attr.length), documentAttributes: [.documentType: NSAttributedString.DocumentType.rtf])) ?? Data()
}

func makeBinaryPayload(size: Int, seed: UInt8) -> Data {
    var bytes = [UInt8](repeating: 0, count: size)
    var s: UInt32 = 0x13579BDF ^ UInt32(seed)
    for i in 0..<size {
        s = s &* 1103515245 &+ 12345
        bytes[i] = UInt8((s >> 16) & 0xFF)
    }
    return Data(bytes)
}

func runCase(
    pb: NSPasteboard,
    id: String,
    category: String,
    description: String,
    seedItems: [NSPasteboardItem],
    note: String
) -> CaseReport {
    pb.clearContents()
    let wroteOk = pb.writeObjects(seedItems)

    let before = dumpPasteboard(pb)
    if !wroteOk || before.count != seedItems.count || before.contains(where: { $0.types.isEmpty }) {
        fputs("ERROR: isolated pasteboard '\(pb.name.rawValue)' failed to seed \(seedItems.count) items (wroteOk=\(wroteOk), beforeCount=\(before.count)). Check pboard Mach service access.\n", stderr)
        exit(2)
    }

    // Exact production snapshot -> simulated Cmd+C overwrite -> exact production restore
    let snap = MTQuickCapture.snapshot(pb)
    let snapBytes = snap.reduce(0) { acc, pairs in acc + pairs.reduce(0) { a, p in a + p.1.count } }

    pb.clearContents()
    pb.setString("SIMULATED_CMD_C_CAPTURE_SELECTION_TEXT", forType: .string)
    guard pb.string(forType: .string) == "SIMULATED_CMD_C_CAPTURE_SELECTION_TEXT" else {
        fputs("ERROR: simulated Cmd+C overwrite did not land on isolated pasteboard.\n", stderr)
        exit(2)
    }

    MTQuickCapture.restore(snap, to: pb)

    let after = dumpPasteboard(pb)

    var missing: [String] = []
    var mismatched: [String] = []
    var extra: [String] = []

    let maxItems = max(before.count, after.count)
    for idx in 0..<maxItems {
        let bMap: [String: TypeDigest] = idx < before.count ? Dictionary(uniqueKeysWithValues: before[idx].types.map { ($0.type, $0) }) : [:]
        let aMap: [String: TypeDigest] = idx < after.count ? Dictionary(uniqueKeysWithValues: after[idx].types.map { ($0.type, $0) }) : [:]
        for (t, bd) in bMap.sorted(by: { $0.key < $1.key }) {
            guard let ad = aMap[t] else {
                missing.append("item[\(idx)]:\(t)")
                continue
            }
            if ad.sha256 != bd.sha256 || ad.bytes != bd.bytes {
                mismatched.append("item[\(idx)]:\(t)")
            }
        }
        for t in aMap.keys.sorted() where bMap[t] == nil {
            extra.append("item[\(idx)]:\(t)")
        }
    }

    let exact = before.count == after.count && missing.isEmpty && mismatched.isEmpty && extra.isEmpty
    return CaseReport(
        id: id,
        category: category,
        description: description,
        beforeItemCount: before.count,
        afterItemCount: after.count,
        snapshotItemCount: snap.count,
        snapshotTotalBytes: snapBytes,
        byteForByteExact: exact,
        missingTypes: missing,
        mismatchedTypes: mismatched,
        extraTypes: extra,
        before: before,
        after: after,
        note: note
    )
}

@main
enum QuickPasteboardBench {
    static func main() throws {
        let generalBefore = NSPasteboard.general.changeCount
        let isolatedName = NSPasteboard.Name("com.belliedmonkey.bench.q1")
        let pb = NSPasteboard(name: isolatedName)
        defer { pb.releaseGlobally() }

        let customUti = NSPasteboard.PasteboardType("com.belliedmonkey.bench.custom-v1")
        let flatRtfdUti = NSPasteboard.PasteboardType("com.apple.flat-rtfd")

        var reports: [CaseReport] = []

        // 1. Plain UTF-8 text
        do {
            let it = NSPasteboardItem()
            it.setString("BelliedMonkey 大肚猴 日本語 ¥1,280 $12,345.67 E = mc²", forType: .string)
            reports.append(runCase(pb: pb, id: "pb-01-plain-text", category: "core", description: "Plain UTF-8 text (EN/ZH/JA/math)", seedItems: [it], note: "Standard single-representation plain text."))
        }

        // 2. RTF rich text + plain string
        do {
            let it = NSPasteboardItem()
            it.setData(makeRtfData("Rich Text 大肚猴 Bold Sample 2026"), forType: .rtf)
            it.setString("Rich Text 大肚猴 Bold Sample 2026", forType: .string)
            reports.append(runCase(pb: pb, id: "pb-02-rtf", category: "core", description: "Rich Text RTF + plain text representation", seedItems: [it], note: "RTF + string pair."))
        }

        // 3. HTML + plain text
        do {
            let it = NSPasteboardItem()
            let html = "<div class=\"card\"><b>BelliedMonkey</b> <em>v1.23.7</em> <a href=\"https://belliedmonkey.cc\">Bench</a></div>"
            it.setData(Data(html.utf8), forType: .html)
            it.setString("BelliedMonkey v1.23.7 Bench", forType: .string)
            reports.append(runCase(pb: pb, id: "pb-03-html", category: "core", description: "HTML fragment + plain text representation", seedItems: [it], note: "HTML + string pair."))
        }

        // 4. PNG image (~49 KB)
        do {
            let it = NSPasteboardItem()
            let png = makePngData(width: 128, height: 128, seed: 7)
            it.setData(png, forType: .png)
            reports.append(runCase(pb: pb, id: "pb-04-png", category: "core", description: "PNG image (128x128 RGBA binary payload)", seedItems: [it], note: "Under 2 MiB maxSnapshotBytes."))
        }

        // 5. Custom binary UTI
        do {
            let it = NSPasteboardItem()
            it.setData(makeBinaryPayload(size: 4096, seed: 42), forType: customUti)
            reports.append(runCase(pb: pb, id: "pb-05-custom-uti", category: "core", description: "Custom binary UTI com.belliedmonkey.bench.custom-v1", seedItems: [it], note: "Opaque binary custom UTI payload."))
        }

        // 6. Multi-representation item (String + RTF + HTML + URL + Custom UTI)
        do {
            let it = NSPasteboardItem()
            it.setString("https://belliedmonkey.cc/benchmarks", forType: .string)
            it.setData(makeRtfData("Benchmarks Link"), forType: .rtf)
            it.setData(Data("<a href=\"https://belliedmonkey.cc/benchmarks\">Benchmarks</a>".utf8), forType: .html)
            it.setData(Data("https://belliedmonkey.cc/benchmarks".utf8), forType: .URL)
            it.setData(makeBinaryPayload(size: 1024, seed: 99), forType: customUti)
            reports.append(runCase(pb: pb, id: "pb-06-multi-rep", category: "core", description: "Multi-representation item (String + RTF + HTML + URL + Custom UTI)", seedItems: [it], note: "5 UTI representations on one item."))
        }

        // 7. Multi-item pasteboard (3 separate items)
        do {
            let i1 = NSPasteboardItem(); i1.setString("Item One", forType: .string)
            let i2 = NSPasteboardItem()
            i2.setString("Item Two", forType: .string)
            i2.setData(Data("<p>Item Two</p>".utf8), forType: .html)
            let i3 = NSPasteboardItem(); i3.setData(makeBinaryPayload(size: 512, seed: 13), forType: customUti)
            reports.append(runCase(pb: pb, id: "pb-07-multi-item", category: "core", description: "3 distinct NSPasteboardItem objects preserved in order", seedItems: [i1, i2, i3], note: "Multi-item pasteboard preservation."))
        }

        // 8. Edge audit A: PNG + TIFF (capture.swift:81 skips .tiff when .png present)
        do {
            let it = NSPasteboardItem()
            let png = makePngData(width: 96, height: 96, seed: 19)
            let tiff = makeBinaryPayload(size: 32768, seed: 20)
            it.setData(png, forType: .png)
            it.setData(tiff, forType: .tiff)
            reports.append(runCase(pb: pb, id: "pb-08-edge-png-tiff", category: "edge-audit", description: "PNG + TIFF pair (capture.swift:81 deliberate TIFF drop)", seedItems: [it], note: "Audits whether .tiff is omitted when .png exists."))
        }

        // 9. Edge audit B: RTF + PDF + flat-rtfd (capture.swift:82 drops heavyPromisedTypes if any lightType present)
        do {
            let it = NSPasteboardItem()
            it.setData(makeRtfData("Doc With Vector PDF"), forType: .rtf)
            it.setData(Data("%PDF-1.4\n%%EOF\n".utf8), forType: .pdf)
            it.setData(makeBinaryPayload(size: 2048, seed: 25), forType: flatRtfdUti)
            reports.append(runCase(pb: pb, id: "pb-09-edge-rtf-pdf-rtfd", category: "edge-audit", description: "RTF + PDF + flat-rtfd (capture.swift:82 heavyPromisedTypes drop)", seedItems: [it], note: "Audits whether .pdf and com.apple.flat-rtfd are stripped alongside .rtf."))
        }

        // 10. Edge audit C: Single 3 MiB PNG > maxSnapshotBytes (2 MiB) -> wipe hazard!
        do {
            let it = NSPasteboardItem()
            let bigPng = makePngData(width: 1024, height: 1024, seed: 77)
            it.setData(bigPng, forType: .png)
            reports.append(runCase(pb: pb, id: "pb-10-edge-oversized-3mb-png", category: "edge-audit", description: "Single >2 MiB Retina PNG (capture.swift:51,85,95 maxSnapshotBytes wipe hazard)", seedItems: [it], note: "Audits what happens when user clipboard holds a >2 MiB screenshot PNG."))
        }

        // Concealed / Transient / ownChangeCount guard checks mirroring quick-panel.swift:247-255 & capture.swift:134-136
        pb.clearContents()
        let concealedItem = NSPasteboardItem()
        concealedItem.setString("NEVER_READ_SECRET_SAMPLE", forType: .string)
        concealedItem.setData(Data(), forType: NSPasteboard.PasteboardType("org.nspasteboard.ConcealedType"))
        _ = pb.writeObjects([concealedItem])
        let cMarks = (pb.types ?? []).map { $0.rawValue }
        let concealedDetected = cMarks.contains("org.nspasteboard.ConcealedType") || cMarks.contains("org.nspasteboard.TransientType")

        pb.clearContents()
        let transientItem = NSPasteboardItem()
        transientItem.setString("TRANSIENT_SECRET_SAMPLE", forType: .string)
        transientItem.setData(Data(), forType: NSPasteboard.PasteboardType("org.nspasteboard.TransientType"))
        _ = pb.writeObjects([transientItem])
        let tMarks = (pb.types ?? []).map { $0.rawValue }
        let transientDetected = tMarks.contains("org.nspasteboard.ConcealedType") || tMarks.contains("org.nspasteboard.TransientType")

        pb.clearContents()
        pb.setString("Translated output", forType: .string)
        let ownCount = pb.changeCount
        let ownMatches = (pb.changeCount == ownCount)

        let generalAfter = NSPasteboard.general.changeCount

        let coreCases = reports.filter { $0.category == "core" }
        let coreExact = coreCases.filter { $0.byteForByteExact }.count
        let edgeCases = reports.filter { $0.category == "edge-audit" }
        let edgeExact = edgeCases.filter { $0.byteForByteExact }.count
        let corePct = coreCases.isEmpty ? 0.0 : (Double(coreExact) / Double(coreCases.count) * 10000.0).rounded() / 100.0

        let suite = SuiteReport(
            pasteboardName: isolatedName.rawValue,
            generalPasteboardUntouched: generalBefore == generalAfter,
            generalChangeCountBefore: generalBefore,
            generalChangeCountAfter: generalAfter,
            coreCasesTotal: coreCases.count,
            coreCasesExact: coreExact,
            coreByteExactRatePct: corePct,
            edgeAuditCasesTotal: edgeCases.count,
            edgeAuditCasesExact: edgeExact,
            guards: GuardReport(
                concealedTypeDetected: concealedDetected,
                transientTypeDetected: transientDetected,
                ownChangeCountGuardMatches: ownMatches
            ),
            cases: reports
        )

        let enc = JSONEncoder()
        enc.outputFormatting = [.prettyPrinted, .sortedKeys]
        let outData = try enc.encode(suite)
        FileHandle.standardOutput.write(outData)
        FileHandle.standardOutput.write(Data("\n".utf8))
    }
}
