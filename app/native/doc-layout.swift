// app/native/doc-layout.swift — BEL-469 端侧文档与截图版面分析（domain-design §2.5 Rule 10）
//
// 架构红线（2026-12-20 BEL-465 / BEL-469 实测裁定）：
//   1. 纯本机离线（$0，像素绝不离开设备，绝不落盘）：
//      - 模型：微调 Docling Egret-Medium CoreML W8A16（egret_medium_w8a16_linear.mlmodelc + labels.json，17.15 MB zip，Apache-2.0 基座 + CC0 合成语料）。
//      - 强制计算单元：MLComputeUnits.cpuAndGPU（严禁 .all / ANE，因 grid_sampler_2d 切图会导致 2×–7× 减速）。
//   2. 瞬态驻留与内存驱逐：按需懒加载，15 秒空闲自动卸载，收到 iOS didReceiveMemoryWarningNotification 立即卸载；
//      绝不与实时听译 ASR 长期并驻内存。
//   3. XY-Cut++ 2D 阅读序 + 嵌套框 NMS 去重：
//      - y-band 容差 >= 0.35 × median_line_height，修复双栏/混排/暗色 IDE 截图错序。
//   4. 页眉 / 页脚 11.5% 边缘硬闸（UX-12 零正文误删）：
//      - 仅当 page_header 锚定顶部 11.5% 边缘带或 page_footer 锚定底部 11.5% 边缘带时标记 filteredHeaderFooter = true，
//        并由阅读器提供可一键展开还原的折叠胶囊，绝不静默丢正文。
//   5. code / formula 只读保护：输出 kind = "code" / "formula"，默认不送翻译、不消耗 API、不进复习库。
//   6. 零用户文案纪律：不输出任何面向用户的自然语言，仅回传协议码与结构化数据。
//
// 由 scripts/sync-app-assets.js 紧贴 screen-ocr.swift 之前贴入 ViewController.swift。

import Foundation
import CoreGraphics
import ImageIO
import CoreML
import Vision
#if os(iOS)
import UIKit
#endif

// MARK: - 1. XY-Cut++ 2D Reading-Order & Layout Solver (Pure Swift, testable standalone)

struct MTLayoutRect {
    let x: Double
    let y: Double
    let w: Double
    let h: Double

    var minX: Double { x }
    var minY: Double { y }
    var maxX: Double { x + w }
    var maxY: Double { y + h }
    var midX: Double { x + w * 0.5 }
    var midY: Double { y + h * 0.5 }
    var area: Double { max(0.0, w) * max(0.0, h) }

    func intersectionArea(_ other: MTLayoutRect) -> Double {
        let ix1 = max(minX, other.minX)
        let iy1 = max(minY, other.minY)
        let ix2 = min(maxX, other.maxX)
        let iy2 = min(maxY, other.maxY)
        guard ix2 > ix1 && iy2 > iy1 else { return 0.0 }
        return (ix2 - ix1) * (iy2 - iy1)
    }

    func iou(_ other: MTLayoutRect) -> Double {
        let inter = intersectionArea(other)
        guard inter > 0 else { return 0.0 }
        let union = area + other.area - inter
        return union > 0 ? inter / union : 0.0
    }

    /// Fraction of self covered by `container`.
    func containment(in container: MTLayoutRect) -> Double {
        let a = area
        guard a > 1e-9 else { return 0.0 }
        return intersectionArea(container) / a
    }

    func toDict() -> [String: Double] {
        ["x": x, "y": y, "w": w, "h": h]
    }
}

struct MTLayoutDetection {
    let classId: Int
    let label: String
    let score: Double
    let box: MTLayoutRect
}

struct MTOcrLineItem {
    let text: String
    let box: MTLayoutRect
    let raw: [String: Any]
}

enum MTXYCutSolver {
    /// Strict 11.5% top/bottom margin band for running header/footer filtering (0.000% body drop).
    static let headerFooterMargin: Double = 0.115
    static let yBandHeightRatio: Double = 0.35

    /// Class-aware NMS + nested-box deduplication (closes BEL-465 D2b P1 edge case).
    static func deduplicate(_ dets: [MTLayoutDetection], iouThreshold: Double = 0.50, nestThreshold: Double = 0.85) -> [MTLayoutDetection] {
        let sorted = dets.sorted { $0.score > $1.score }
        var kept: [MTLayoutDetection] = []
        for cand in sorted {
            var suppressed = false
            for prev in kept {
                let iou = cand.box.iou(prev.box)
                if cand.classId == prev.classId && iou >= iouThreshold {
                    suppressed = true
                    break
                }
                // Nested box suppression across non-table structural classes when high containment
                let candInPrev = cand.box.containment(in: prev.box)
                let prevInCand = prev.box.containment(in: cand.box)
                if max(candInPrev, prevInCand) >= nestThreshold && cand.classId != 8 && prev.classId != 8 {
                    // Keep code/formula over generic text if confidence is close
                    let candProtected = (cand.classId == 2 || cand.classId == 12)
                    let prevProtected = (prev.classId == 2 || prev.classId == 12)
                    if !(candProtected && !prevProtected && cand.score >= 0.40) {
                        suppressed = true
                        break
                    }
                }
            }
            if !suppressed { kept.append(cand) }
        }
        return kept
    }

    /// Classifies whether a detection is an edge-anchored header/footer inside the 11.5% band.
    static func headerFooterRegion(for det: MTLayoutDetection, margin: Double = headerFooterMargin) -> String? {
        if det.label == "page_header" || det.classId == 5 {
            if det.box.maxY <= margin || (det.box.midY <= margin && det.box.maxY <= margin + 0.025) {
                return "header"
            }
            return nil
        }
        if det.label == "page_footer" || det.classId == 4 {
            let floor = 1.0 - margin
            if det.box.minY >= floor || (det.box.midY >= floor && det.box.minY >= floor - 0.025) {
                return "footer"
            }
            return nil
        }
        return nil
    }

    static func blockKind(for det: MTLayoutDetection) -> String {
        switch det.label {
        case "code": return "code"
        case "formula": return "formula"
        case "title", "section_header": return "heading"
        default: return "paragraph"
        }
    }

    /// Computes median box height for y-band tolerance (>= 0.35 * median_line_height).
    static func medianHeight(_ rects: [MTLayoutRect]) -> Double {
        let hs = rects.map { $0.h }.filter { $0 > 1e-4 }.sorted()
        guard !hs.isEmpty else { return 0.02 }
        return hs[hs.count / 2]
    }

    /// Recursive XY-Cut++ ordering returning index permutation into `rects`.
    static func orderIndices(_ rects: [MTLayoutRect], yBandTolerance: Double? = nil) -> [Int] {
        guard rects.count > 1 else { return Array(rects.indices) }
        let medH = medianHeight(rects)
        let yTol = max(0.004, yBandTolerance ?? (yBandHeightRatio * medH))
        let xGapMin = max(0.015, medH * 0.8)
        let yGapMin = max(0.006, yTol * 0.6)

        let colGapMin = max(xGapMin, 0.025)
        let colCoalesceMaxYGap = max(0.15, medH * 5.0)

        func verticalOverlap(_ a: [Int], _ b: [Int]) -> Bool {
            var aMin = Double.infinity, aMax = -Double.infinity
            for i in a {
                if rects[i].minY < aMin { aMin = rects[i].minY }
                if rects[i].maxY > aMax { aMax = rects[i].maxY }
            }
            var bMin = Double.infinity, bMax = -Double.infinity
            for i in b {
                if rects[i].minY < bMin { bMin = rects[i].minY }
                if rects[i].maxY > bMax { bMax = rects[i].maxY }
            }
            return min(aMax, bMax) > max(aMin, bMin)
        }

        func splitColumns(_ idxs: [Int]) -> [[Int]]? {
            guard let xGroups = splitAlongX(idxs, rects: rects, minGap: colGapMin) else { return nil }
            for i in 0..<xGroups.count {
                for j in (i + 1)..<xGroups.count {
                    if verticalOverlap(xGroups[i], xGroups[j]) {
                        return xGroups
                    }
                }
            }
            return nil
        }

        func groupMaxY(_ g: [Int]) -> Double {
            g.reduce(-Double.infinity) { max($0, rects[$1].maxY) }
        }
        func groupMinY(_ g: [Int]) -> Double {
            g.reduce(Double.infinity) { min($0, rects[$1].minY) }
        }

        func recurse(_ indices: [Int], depth: Int) -> [Int] {
            if indices.count <= 1 { return indices }
            if depth > 16 { return fallbackRowSort(indices, rects: rects, yTol: yTol) }

            // 1. Column-first XY-Cut++: when no full-width element bridges the vertical gutter
            //    AND columns overlap vertically, split columns first so left column completes
            //    top-to-bottom before right column (avoids row-interleaving on aligned paragraph gaps).
            if let xGroups = splitColumns(indices) {
                return xGroups.flatMap { recurse($0, depth: depth + 1) }
            }

            // 2. Horizontal Y-cut peels full-width titles/banners/footers; coalesce adjacent
            //    multi-column bands that share a clean vertical gutter before recursing.
            if let rawYGroups = splitAlongY(indices, rects: rects, minGap: yGapMin) {
                var merged: [[Int]] = []
                for g in rawYGroups {
                    if let prev = merged.last {
                        let gap = groupMinY(g) - groupMaxY(prev)
                        let combined = prev + g
                        if gap <= colCoalesceMaxYGap,
                           splitColumns(prev) != nil,
                           splitColumns(combined) != nil {
                            merged[merged.count - 1] = combined
                            continue
                        }
                    }
                    merged.append(g)
                }
                if merged.count > 1 {
                    return merged.flatMap { recurse($0, depth: depth + 1) }
                }
                if let xGroups = splitColumns(merged[0]) {
                    return xGroups.flatMap { recurse($0, depth: depth + 1) }
                }
                return rawYGroups.flatMap { recurse($0, depth: depth + 1) }
            }

            // 3. Non-overlapping vertical split or leaf y-band row sort.
            if let xGroups = splitAlongX(indices, rects: rects, minGap: xGapMin) {
                return xGroups.flatMap { recurse($0, depth: depth + 1) }
            }
            return fallbackRowSort(indices, rects: rects, yTol: yTol)
        }

        return recurse(Array(rects.indices), depth: 0)
    }

    private static func splitAlongY(_ indices: [Int], rects: [MTLayoutRect], minGap: Double) -> [[Int]]? {
        let sorted = indices.sorted { rects[$0].minY < rects[$1].minY }
        var groups: [[Int]] = []
        var cur: [Int] = [sorted[0]]
        var curMaxY = rects[sorted[0]].maxY
        for idx in sorted.dropFirst() {
            let r = rects[idx]
            if r.minY - curMaxY >= minGap {
                groups.append(cur)
                cur = [idx]
                curMaxY = r.maxY
            } else {
                cur.append(idx)
                if r.maxY > curMaxY { curMaxY = r.maxY }
            }
        }
        groups.append(cur)
        return groups.count > 1 ? groups : nil
    }

    private static func splitAlongX(_ indices: [Int], rects: [MTLayoutRect], minGap: Double) -> [[Int]]? {
        let sorted = indices.sorted { rects[$0].minX < rects[$1].minX }
        var groups: [[Int]] = []
        var cur: [Int] = [sorted[0]]
        var curMaxX = rects[sorted[0]].maxX
        for idx in sorted.dropFirst() {
            let r = rects[idx]
            if r.minX - curMaxX >= minGap {
                groups.append(cur)
                cur = [idx]
                curMaxX = r.maxX
            } else {
                cur.append(idx)
                if r.maxX > curMaxX { curMaxX = r.maxX }
            }
        }
        groups.append(cur)
        return groups.count > 1 ? groups : nil
    }

    private static func fallbackRowSort(_ indices: [Int], rects: [MTLayoutRect], yTol: Double) -> [Int] {
        let byY = indices.sorted {
            let a = rects[$0], b = rects[$1]
            if abs(a.midY - b.midY) <= yTol { return a.minX < b.minX }
            return a.midY < b.midY
        }
        // Group into visual bands within yTol so minor baseline jitter never swaps adjacent columns.
        var bands: [[Int]] = []
        for idx in byY {
            if var last = bands.last, let firstIdx = last.first,
               abs(rects[idx].midY - rects[firstIdx].midY) <= yTol {
                last.append(idx)
                bands[bands.count - 1] = last
            } else {
                bands.append([idx])
            }
        }
        var out: [Int] = []
        for band in bands {
            out.append(contentsOf: band.sorted { rects[$0].minX < rects[$1].minX })
        }
        return out
    }

    /// Combines Egret layout detections with Vision OCR lines into ordered lines + structured blocks.
    /// Guarantee: UX-12 zero silent drop — every OCR line appears in either a layout block or a fallback body block.
    static func assemble(
        detections: [MTLayoutDetection],
        ocrLines: [MTOcrLineItem],
        headerFooterMargin: Double = headerFooterMargin
    ) -> (lines: [[String: Any]], blocks: [[String: Any]]) {
        guard !ocrLines.isEmpty else { return ([], []) }
        let cleanDets = deduplicate(detections)
        guard !cleanDets.isEmpty else {
            let order = orderIndices(ocrLines.map { $0.box })
            let ordered = order.map { ocrLines[$0] }
            let outLines = ordered.map { $0.raw }
            let joined = ordered.map { $0.text }.joined(separator: "\n")
            let blk: [String: Any] = ["kind": "paragraph", "text": joined, "region": "body"]
            return (outLines, joined.isEmpty ? [] : [blk])
        }

        var assignedLines: [[MTOcrLineItem]] = Array(repeating: [], count: cleanDets.count)
        var unmatched: [MTOcrLineItem] = []

        for line in ocrLines {
            var bestIdx = -1
            var bestScore = 0.0
            for (i, det) in cleanDets.enumerated() {
                if det.label == "picture" { continue }
                let cont = line.box.containment(in: det.box)
                let iou = line.box.iou(det.box)
                let metric = max(cont, iou)
                if metric >= 0.35 && metric > bestScore {
                    bestScore = metric
                    bestIdx = i
                }
            }
            if bestIdx >= 0 {
                assignedLines[bestIdx].append(line)
            } else {
                unmatched.append(line)
            }
        }

        struct RawRegion {
            let box: MTLayoutRect
            let kind: String
            let region: String
            let filteredHeaderFooter: Bool
            let lines: [MTOcrLineItem]
        }

        var regions: [RawRegion] = []
        for (i, det) in cleanDets.enumerated() {
            let lines = assignedLines[i]
            guard !lines.isEmpty else { continue }
            let lineOrder = orderIndices(lines.map { $0.box })
            let sortedLines = lineOrder.map { lines[$0] }
            let hf = headerFooterRegion(for: det, margin: headerFooterMargin)
            let kind = (hf != nil) ? "paragraph" : blockKind(for: det)
            regions.append(RawRegion(
                box: det.box,
                kind: kind,
                region: hf ?? "body",
                filteredHeaderFooter: hf != nil,
                lines: sortedLines
            ))
        }

        // Preserve any unmatched OCR lines in XY-Cut++ order (UX-12: never silently drop text).
        if !unmatched.isEmpty {
            let uOrder = orderIndices(unmatched.map { $0.box })
            for idx in uOrder {
                let ln = unmatched[idx]
                regions.append(RawRegion(
                    box: ln.box,
                    kind: "paragraph",
                    region: "body",
                    filteredHeaderFooter: false,
                    lines: [ln]
                ))
            }
        }

        // Order header bands, body (XY-Cut++ 2D), and footer bands separately so
        // edge-anchored running headers/footers never interleave with body columns.
        let headerIdxs = regions.indices.filter { regions[$0].region == "header" }
        let bodyIdxs = regions.indices.filter { regions[$0].region != "header" && regions[$0].region != "footer" }
        let footerIdxs = regions.indices.filter { regions[$0].region == "footer" }
        let ordHeader = orderIndices(headerIdxs.map { regions[$0].box }).map { headerIdxs[$0] }
        let ordBody = orderIndices(bodyIdxs.map { regions[$0].box }).map { bodyIdxs[$0] }
        let ordFooter = orderIndices(footerIdxs.map { regions[$0].box }).map { footerIdxs[$0] }
        let regOrder = ordHeader + ordBody + ordFooter
        var outLines: [[String: Any]] = []
        var outBlocks: [[String: Any]] = []

        for idx in regOrder {
            let r = regions[idx]
            let isCodeOrFormula = (r.kind == "code" || r.kind == "formula")
            let joiner = isCodeOrFormula ? "\n" : " "
            let text = r.lines.map { $0.text }.joined(separator: joiner).trimmingCharacters(in: .whitespacesAndNewlines)
            guard !text.isEmpty else { continue }
            if !r.filteredHeaderFooter {
                for ln in r.lines {
                    var item = ln.raw
                    item["kind"] = r.kind
                    outLines.append(item)
                }
            }
            var blk: [String: Any] = [
                "kind": r.kind,
                "text": text,
                "region": r.region,
                "box": r.box.toDict(),
            ]
            if r.kind == "heading" { blk["heading"] = true }
            if r.filteredHeaderFooter { blk["filteredHeaderFooter"] = true }
            outBlocks.append(blk)
        }

        return (outLines, outBlocks)
    }
}

// MARK: - 2. On-Device CoreML Egret-Medium Controller (CPU_AND_GPU, Transient Residency)

final class MTDeviceDocLayout: @unchecked Sendable {
    static let shared = MTDeviceDocLayout()

    struct Model {
        struct File {
            let path: String
            let url: String
            let urlAlt: String?
            let sha256: String
            let size: Int
        }
        let dir: String
        let model: String
        let labels: String
        let inputSize: Int
        let headerFooterMargin: Double
        let files: [File]
    }

    static let defaultId2Label: [Int: String] = [
        0: "caption", 1: "footnote", 2: "formula", 3: "list_item",
        4: "page_footer", 5: "page_header", 6: "picture", 7: "section_header",
        8: "table", 9: "text", 10: "title", 11: "document_index",
        12: "code", 13: "checkbox_selected", 14: "checkbox_unselected",
        15: "form", 16: "key_value_region",
    ]

    var emitState: ((String, String?) -> Void)?
    var emitProgress: ((Double, String, String?) -> Void)?

    private let root: URL = {
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        return base.appendingPathComponent("mt-doclayout", isDirectory: true)
    }()

    private let lock = NSLock()
    private let workQueue = DispatchQueue(label: "mt.doclayout.coreml", qos: .userInitiated)
    private var modelSpec: Model?
    private var loadedModel: MLModel?
    private var loadedPath: String = ""
    private var id2label: [Int: String] = MTDeviceDocLayout.defaultId2Label
    private var downloading = false
    private var idleWorkItem: DispatchWorkItem?
    private let idleUnloadDelaySec: TimeInterval = 15.0

    private init() {
#if os(iOS)
        NotificationCenter.default.addObserver(
            forName: UIApplication.didReceiveMemoryWarningNotification,
            object: nil,
            queue: nil
        ) { [weak self] _ in
            self?.unload()
        }
#endif
    }

    func parse(_ v: Any?) -> Model? {
        let d: [String: Any]
        if let arr = v as? [[String: Any]], let first = arr.first { d = first }
        else if let one = v as? [String: Any] { d = one }
        else { return nil }
        guard let dir = d["dir"] as? String, !dir.isEmpty,
              let model = d["model"] as? String, !model.isEmpty,
              let fs = d["files"] as? [[String: Any]], !fs.isEmpty else { return nil }
        let files: [Model.File] = fs.compactMap { f in
            guard let p = f["path"] as? String, !p.isEmpty,
                  let u = f["url"] as? String, !u.isEmpty,
                  let s = f["sha256"] as? String, !s.isEmpty else { return nil }
            let alt = (f["urlAlt"] as? String).flatMap { $0.isEmpty ? nil : $0 }
            let sz = (f["size"] as? Int) ?? (f["size"] as? NSNumber)?.intValue ?? 0
            return Model.File(path: p, url: u, urlAlt: alt, sha256: s, size: sz)
        }
        guard !files.isEmpty else { return nil }
        let labels = (d["labels"] as? String).flatMap { $0.isEmpty ? nil : $0 } ?? "labels.json"
        let inSize = (d["inputSize"] as? Int) ?? (d["inputSize"] as? NSNumber)?.intValue ?? 640
        let margin = (d["headerFooterMargin"] as? Double) ?? (d["headerFooterMargin"] as? NSNumber)?.doubleValue ?? MTXYCutSolver.headerFooterMargin
        return Model(dir: dir, model: model, labels: labels, inputSize: inSize, headerFooterMargin: margin, files: files)
    }

    private func installed(_ m: Model) -> Bool {
        let d = root.appendingPathComponent(m.dir, isDirectory: true)
        let fm = FileManager.default
        guard fm.fileExists(atPath: d.appendingPathComponent(m.model).path) else { return false }
        for f in m.files {
            if !fm.fileExists(atPath: d.appendingPathComponent(".installed-" + f.sha256.lowercased()).path) {
                return false
            }
        }
        return true
    }

    /// Checks whether a compiled model exists on disk (even if lazily unloaded from RAM).
    var isInstalledOnDisk: Bool {
        lock.lock()
        let spec = modelSpec
        lock.unlock()
        if let m = spec { return installed(m) }
        let defaultDir = root.appendingPathComponent("doclayout-egret-medium", isDirectory: true)
        return FileManager.default.fileExists(atPath: defaultDir.appendingPathComponent("egret_medium_w8a16_linear.mlmodelc").path)
    }

    func unload() {
        lock.lock()
        idleWorkItem?.cancel()
        idleWorkItem = nil
        loadedModel = nil
        loadedPath = ""
        lock.unlock()
    }

    private func scheduleIdleUnload() {
        lock.lock()
        idleWorkItem?.cancel()
        let item = DispatchWorkItem { [weak self] in self?.unload() }
        idleWorkItem = item
        lock.unlock()
        workQueue.asyncAfter(deadline: .now() + idleUnloadDelaySec, execute: item)
    }

    private func ensureLoaded() -> (model: MLModel, inputSize: Int, margin: Double, labels: [Int: String])? {
        lock.lock()
        let spec = modelSpec
        if let cur = loadedModel {
            let sz = spec?.inputSize ?? 640
            let mg = spec?.headerFooterMargin ?? MTXYCutSolver.headerFooterMargin
            let lbl = id2label
            lock.unlock()
            scheduleIdleUnload()
            return (cur, sz, mg, lbl)
        }
        lock.unlock()

        let dirName = spec?.dir ?? "doclayout-egret-medium"
        let modelFile = spec?.model ?? "egret_medium_w8a16_linear.mlmodelc"
        let labelsFile = spec?.labels ?? "labels.json"
        let inSize = spec?.inputSize ?? 640
        let margin = spec?.headerFooterMargin ?? MTXYCutSolver.headerFooterMargin

        let d = root.appendingPathComponent(dirName, isDirectory: true)
        let mcURL = d.appendingPathComponent(modelFile)
        guard FileManager.default.fileExists(atPath: mcURL.path) else { return nil }

        // Parse labels.json if present; fallback to built-in 17-class Docling table.
        var parsedLabels = MTDeviceDocLayout.defaultId2Label
        if let data = try? Data(contentsOf: d.appendingPathComponent(labelsFile)),
           let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
           let rawMap = obj["id2label"] as? [String: String] {
            var map: [Int: String] = [:]
            for (k, v) in rawMap {
                if let idx = Int(k) { map[idx] = v }
            }
            if !map.isEmpty { parsedLabels = map }
        }

        // MANDATORY compute units: CPU_AND_GPU (ANE/.all is forbidden per domain-design §2.5 Rule 10).
        let cfg = MLModelConfiguration()
        cfg.computeUnits = .cpuAndGPU
        guard let mlModel = try? MLModel(contentsOf: mcURL, configuration: cfg) else { return nil }

        lock.lock()
        loadedModel = mlModel
        loadedPath = mcURL.path
        id2label = parsedLabels
        lock.unlock()
        scheduleIdleUnload()
        return (mlModel, inSize, margin, parsedLabels)
    }

    func probe(models v: Any?) {
        guard let m = parse(v) else {
            emitState?("failed", "bad-manifest")
            return
        }
        lock.lock()
        modelSpec = m
        lock.unlock()
        if installed(m) {
            emitProgress?(1.0, "installed", nil)
            emitState?("ready", nil)
        } else {
            emitProgress?(0.0, "missing", nil)
            emitState?("assets", nil)
        }
    }

    func install(models v: Any?) {
        guard let m = parse(v) else {
            emitState?("failed", "bad-manifest")
            return
        }
        lock.lock()
        modelSpec = m
        if downloading {
            lock.unlock()
            return
        }
        downloading = true
        lock.unlock()

        Task { [weak self] in
            guard let self else { return }
            defer {
                self.lock.withLock { self.downloading = false }
            }
            if self.installed(m) {
                self.emitProgress?(1.0, "installed", nil)
                self.emitState?("ready", nil)
                return
            }
            let d = self.root.appendingPathComponent(m.dir, isDirectory: true)
            let total = max(m.files.reduce(0) { $0 + $1.size }, 1)
            var done = 0
            for f in m.files {
                let unpackedEst = Int64(max(f.size * 2, 48 * 1024 * 1024))
                do {
                    try MTStoragePreflight.requireSpace(at: d, unpackedBytes: unpackedEst)
                } catch {
                    let code = mtdlCode(error)
                    self.emitProgress?(0, "failed", code)
                    self.emitState?("failed", code)
                    return
                }
                let urls = [f.url, f.urlAlt].compactMap { $0 }.compactMap { URL(string: $0) }
                guard !urls.isEmpty else {
                    self.emitProgress?(0, "failed", "bad-url")
                    self.emitState?("failed", "bad-url")
                    return
                }
                let before = done
                var tmpFile: URL?
                var lastErr: Error = URLError(.cannotLoadFromNetwork)
                for url in urls {
                    do {
                        let dl = try await MTDeviceSpeech.fetch(url, expectedSize: Int64(f.size)) { frac in
                            let overall = (Double(before) + frac * Double(f.size)) / Double(total)
                            DispatchQueue.main.async {
                                self.emitProgress?(min(0.95, overall), "downloading", nil)
                            }
                        }
                        try MTStreamHash.verifyFile(dl, expectedSha256: f.sha256, expectedSize: Int64(f.size))
                        tmpFile = dl
                        break
                    } catch {
                        lastErr = error
                    }
                }
                guard let archiveFile = tmpFile else {
                    let code = mtdlCode(lastErr)
                    self.emitProgress?(0, "failed", code)
                    self.emitState?("failed", code)
                    return
                }
                let parent = d.deletingLastPathComponent()
                let stage = parent.appendingPathComponent(".staging-" + UUID().uuidString, isDirectory: true)
                do {
                    try FileManager.default.createDirectory(at: parent, withIntermediateDirectories: true)
                    try MTStreamArchive.extract(fileAt: archiveFile, archiveName: f.path, into: stage)
                    FileManager.default.createFile(
                        atPath: stage.appendingPathComponent(".installed-" + f.sha256.lowercased()).path,
                        contents: Data()
                    )
                    if FileManager.default.fileExists(atPath: d.path) {
                        try? FileManager.default.removeItem(at: d)
                    }
                    try FileManager.default.moveItem(at: stage, to: d)
                    try? FileManager.default.removeItem(at: archiveFile)
                } catch {
                    try? FileManager.default.removeItem(at: stage)
                    try? FileManager.default.removeItem(at: archiveFile)
                    let code = mtdlCode(error)
                    self.emitProgress?(0, "failed", code)
                    self.emitState?("failed", code)
                    return
                }
                done += f.size
            }
            self.emitProgress?(1.0, "installed", nil)
            self.emitState?("ready", nil)
        }
    }

    // MARK: - In-Memory CoreML Inference (Zero Disk Writes)

    private static func makePixelValuesArray(from image: CGImage, size: Int) -> MLMultiArray? {
        let bytesPerRow = size * 4
        var rgba = [UInt8](repeating: 0, count: size * bytesPerRow)
        let cs = CGColorSpaceCreateDeviceRGB()
        let info = CGBitmapInfo.byteOrder32Big.rawValue | CGImageAlphaInfo.noneSkipLast.rawValue
        guard let ctx = CGContext(
            data: &rgba, width: size, height: size,
            bitsPerComponent: 8, bytesPerRow: bytesPerRow,
            space: cs, bitmapInfo: info
        ) else { return nil }
        ctx.interpolationQuality = .medium
        ctx.draw(image, in: CGRect(x: 0, y: 0, width: size, height: size))

        guard let arr = try? MLMultiArray(shape: [1, 3, NSNumber(value: size), NSNumber(value: size)], dataType: .float32) else {
            return nil
        }
        let ptr = arr.dataPointer.assumingMemoryBound(to: Float.self)
        let hw = size * size
        let inv255: Float = 1.0 / 255.0
        for i in 0..<hw {
            let o = i * 4
            ptr[i]          = Float(rgba[o])     * inv255
            ptr[hw + i]     = Float(rgba[o + 1]) * inv255
            ptr[2 * hw + i] = Float(rgba[o + 2]) * inv255
        }
        return arr
    }

    private static func readFloat(_ arr: MLMultiArray, index: Int) -> Double {
        if arr.dataType == .float32 {
            return Double(arr.dataPointer.assumingMemoryBound(to: Float.self)[index])
        }
        if arr.dataType == .double {
            return arr.dataPointer.assumingMemoryBound(to: Double.self)[index]
        }
        return arr[index].doubleValue
    }

    func detect(cgImage: CGImage, scoreThreshold: Double = 0.35) -> (dets: [MTLayoutDetection], margin: Double)? {
        guard let loaded = ensureLoaded() else { return nil }
        guard let inputArr = Self.makePixelValuesArray(from: cgImage, size: loaded.inputSize) else { return nil }
        let inName = loaded.model.modelDescription.inputDescriptionsByName.keys.first ?? "pixel_values"
        guard let provider = try? MLDictionaryFeatureProvider(dictionary: [inName: MLFeatureValue(multiArray: inputArr)]),
              let out = try? loaded.model.prediction(from: provider),
              let logitsArr = out.featureValue(for: "logits")?.multiArrayValue,
              let boxesArr = out.featureValue(for: "pred_boxes")?.multiArrayValue else {
            return nil
        }

        let lShape = logitsArr.shape.map { $0.intValue }
        let q = lShape.count >= 2 ? lShape[1] : 300
        let c = lShape.count >= 3 ? lShape[2] : 17
        var dets: [MTLayoutDetection] = []
        dets.reserveCapacity(32)

        for i in 0..<q {
            var bestCls = 0
            var bestLogit = -1e9
            let base = i * c
            for j in 0..<c {
                let v = Self.readFloat(logitsArr, index: base + j)
                if v > bestLogit {
                    bestLogit = v
                    bestCls = j
                }
            }
            let prob = 1.0 / (1.0 + exp(-max(-50.0, min(50.0, bestLogit))))
            guard prob >= scoreThreshold else { continue }

            let bBase = i * 4
            let cx = Self.readFloat(boxesArr, index: bBase)
            let cy = Self.readFloat(boxesArr, index: bBase + 1)
            let bw = max(0.0, Self.readFloat(boxesArr, index: bBase + 2))
            let bh = max(0.0, Self.readFloat(boxesArr, index: bBase + 3))
            let x1 = max(0.0, min(1.0, cx - bw * 0.5))
            let y1 = max(0.0, min(1.0, cy - bh * 0.5))
            let x2 = max(x1, min(1.0, cx + bw * 0.5))
            let y2 = max(y1, min(1.0, cy + bh * 0.5))
            guard x2 - x1 > 0.005, y2 - y1 > 0.005 else { continue }
            let label = loaded.labels[bestCls] ?? "text"
            dets.append(MTLayoutDetection(
                classId: bestCls,
                label: label,
                score: prob,
                box: MTLayoutRect(x: x1, y: y1, w: x2 - x1, h: y2 - y1)
            ))
        }
        return (dets, loaded.margin)
    }

    private static func parseOcrLines(_ rawLines: [[String: Any]]) -> [MTOcrLineItem] {
        rawLines.compactMap { raw in
            guard let text = raw["text"] as? String, !text.isEmpty,
                  let b = raw["box"] as? [String: Any] else { return nil }
            let num = { (k: String) -> Double in
                (b[k] as? Double) ?? (b[k] as? NSNumber)?.doubleValue ?? 0.0
            }
            let rect = MTLayoutRect(x: num("x"), y: num("y"), w: num("w"), h: num("h"))
            return MTOcrLineItem(text: text, box: rect, raw: raw)
        }
    }

    /// Runs Vision `.accurate` OCR strictly in memory when caller supplies only a page/image CGImage.
    private static func recognizeVisionLines(_ image: CGImage) -> [[String: Any]] {
        var lines: [[String: Any]] = []
        let req = VNRecognizeTextRequest { r, _ in
            for o in (r.results as? [VNRecognizedTextObservation]) ?? [] {
                guard let s = o.topCandidates(1).first?.string, !s.isEmpty else { continue }
                let b = o.boundingBox
                lines.append(["text": s, "box": ["x": b.minX, "y": 1 - b.maxY, "w": b.width, "h": b.height]])
            }
        }
        req.recognitionLevel = .accurate
        req.usesLanguageCorrection = true
        if #available(iOS 16.0, macOS 13.0, *) { req.automaticallyDetectsLanguage = true }
        req.recognitionLanguages = ["zh-Hans", "zh-Hant", "en-US", "ja-JP", "ko-KR", "fr-FR", "de-DE", "es-ES", "pt-BR", "ru-RU"]
        try? VNImageRequestHandler(cgImage: image, options: [:]).perform([req])
        return lines
    }

    /// Synchronous in-memory analysis (called from MTScreenShot.recognize background queue).
    func analyze(cgImage: CGImage, ocrLines: [[String: Any]]) -> (lines: [[String: Any]], blocks: [[String: Any]])? {
        guard isInstalledOnDisk else { return nil }
        let rawLines = ocrLines.isEmpty ? Self.recognizeVisionLines(cgImage) : ocrLines
        let items = Self.parseOcrLines(rawLines)
        guard !items.isEmpty else { return nil }
        guard let detected = detect(cgImage: cgImage) else { return nil }
        return MTXYCutSolver.assemble(
            detections: detected.dets,
            ocrLines: items,
            headerFooterMargin: detected.margin
        )
    }

    /// Async data-URI analysis for Host App Document Reader (in-memory decode, zero disk writes).
    func analyzeDataUrl(req: String, dataUrl: String, ocrLines: [[String: Any]], done: @escaping ([String: Any]) -> Void) {
        workQueue.async { [weak self] in
            guard let self else {
                done(["type": "doclayout-result", "req": req, "ok": false, "reason": "unavailable"])
                return
            }
            guard self.isInstalledOnDisk else {
                done(["type": "doclayout-result", "req": req, "ok": false, "reason": "assets"])
                return
            }
            let b64: String
            if let comma = dataUrl.firstIndex(of: ",") {
                b64 = String(dataUrl[dataUrl.index(after: comma)...])
            } else {
                b64 = dataUrl
            }
            guard let imgData = Data(base64Encoded: b64, options: .ignoreUnknownCharacters),
                  let src = CGImageSourceCreateWithData(imgData as CFData, nil),
                  let cgImage = CGImageSourceCreateImageAtIndex(src, 0, nil) else {
                done(["type": "doclayout-result", "req": req, "ok": false, "reason": "bad-image"])
                return
            }
            guard let res = self.analyze(cgImage: cgImage, ocrLines: ocrLines) else {
                done(["type": "doclayout-result", "req": req, "ok": false, "reason": "load"])
                return
            }
            done([
                "type": "doclayout-result",
                "req": req,
                "ok": true,
                "lines": res.lines,
                "blocks": res.blocks,
            ])
        }
    }
}
