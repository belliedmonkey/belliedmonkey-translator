// eval/bench/runners/vision-ocr-mac.swift — Real macOS Vision VNRecognizeTextRequest CLI for BM-Docs D2a.
// Mirrors app/native/screen-ocr.swift recognition parameters verbatim (accurate vs fast, auto-language,
// identical 10-language priority list, top-left normalized bounding box conversion 1 - b.maxY).
import Foundation
import AppKit
import ImageIO
import Vision

struct BoxOut: Codable {
    let x: Double
    let y: Double
    let w: Double
    let h: Double
}

struct LineOut: Codable {
    let text: String
    let confidence: Double
    let box: BoxOut
}

struct ImageResult: Codable {
    let id: String
    let path: String
    let ok: Bool
    let error: String?
    let width: Int
    let height: Int
    let latencyMs: Double
    let lineCount: Int
    let lines: [LineOut]
}

struct BatchInput: Codable {
    let id: String
    let path: String
}

struct OutputPayload: Codable {
    let engine: String
    let recognitionLevel: String
    let usesLanguageCorrection: Bool
    let automaticallyDetectsLanguage: Bool
    let recognitionLanguages: [String]
    let warmupMs: Double
    let results: [ImageResult]
}

let PROD_LANGUAGES = ["zh-Hans", "zh-Hant", "en-US", "ja-JP", "ko-KR", "fr-FR", "de-DE", "es-ES", "pt-BR", "ru-RU"]

func recognizeCGImage(_ cg: CGImage, level: VNRequestTextRecognitionLevel) throws -> [LineOut] {
    var lines: [LineOut] = []
    var reqErr: Error?
    let req = VNRecognizeTextRequest { r, err in
        if let err = err { reqErr = err; return }
        for o in (r.results as? [VNRecognizedTextObservation]) ?? [] {
            guard let top = o.topCandidates(1).first, !top.string.isEmpty else { continue }
            let b = o.boundingBox
            lines.append(LineOut(
                text: top.string,
                confidence: Double(top.confidence),
                box: BoxOut(
                    x: Double(b.minX),
                    y: Double(1.0 - b.maxY),
                    w: Double(b.width),
                    h: Double(b.height)
                )
            ))
        }
    }
    req.recognitionLevel = level
    req.usesLanguageCorrection = true
    if #available(macOS 13.0, *) { req.automaticallyDetectsLanguage = true }
    req.recognitionLanguages = PROD_LANGUAGES
    try VNImageRequestHandler(cgImage: cg, options: [:]).perform([req])
    if let err = reqErr { throw err }
    return lines
}

func makeWarmupImage() -> CGImage? {
    let width = 160, height = 40
    guard let rep = NSBitmapImageRep(
        bitmapDataPlanes: nil,
        pixelsWide: width,
        pixelsHigh: height,
        bitsPerSample: 8,
        samplesPerPixel: 4,
        hasAlpha: true,
        isPlanar: false,
        colorSpaceName: .deviceRGB,
        bytesPerRow: 0,
        bitsPerPixel: 0
    ) else { return nil }
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
    NSColor.white.setFill()
    NSRect(x: 0, y: 0, width: width, height: height).fill()
    ("warm up" as NSString).draw(
        at: NSPoint(x: 8, y: 10),
        withAttributes: [.font: NSFont.systemFont(ofSize: 18), .foregroundColor: NSColor.black]
    )
    NSGraphicsContext.restoreGraphicsState()
    return rep.cgImage
}

func loadCGImage(at path: String) -> CGImage? {
    let url = URL(fileURLWithPath: path)
    guard let src = CGImageSourceCreateWithURL(url as CFURL, nil) else { return nil }
    return CGImageSourceCreateImageAtIndex(src, 0, nil)
}

let args = CommandLine.arguments
var levelStr = "accurate"
var batchPath: String? = nil
var directPaths: [String] = []

var i = 1
while i < args.count {
    let a = args[i]
    if a == "--level", i + 1 < args.count {
        levelStr = args[i + 1]
        i += 2
    } else if a == "--batch", i + 1 < args.count {
        batchPath = args[i + 1]
        i += 2
    } else {
        directPaths.append(a)
        i += 1
    }
}

let level: VNRequestTextRecognitionLevel = (levelStr == "fast") ? .fast : .accurate
var inputs: [BatchInput] = []
if let bp = batchPath {
    let data = try Data(contentsOf: URL(fileURLWithPath: bp))
    inputs = try JSONDecoder().decode([BatchInput].self, from: data)
} else {
    for p in directPaths {
        let id = URL(fileURLWithPath: p).deletingPathExtension().lastPathComponent
        inputs.append(BatchInput(id: id, path: p))
    }
}

// Warm up Vision once (mirrors app/native/screen-ocr.swift prewarmIfNeeded)
let warmStart = CFAbsoluteTimeGetCurrent()
if let warmImg = makeWarmupImage() {
    _ = try? recognizeCGImage(warmImg, level: level)
}
let warmupMs = (CFAbsoluteTimeGetCurrent() - warmStart) * 1000.0

var results: [ImageResult] = []
for inp in inputs {
    guard let cg = loadCGImage(at: inp.path) else {
        results.append(ImageResult(
            id: inp.id, path: inp.path, ok: false, error: "failed to decode image",
            width: 0, height: 0, latencyMs: 0, lineCount: 0, lines: []
        ))
        continue
    }
    let t0 = CFAbsoluteTimeGetCurrent()
    do {
        let lines = try recognizeCGImage(cg, level: level)
        let ms = (CFAbsoluteTimeGetCurrent() - t0) * 1000.0
        results.append(ImageResult(
            id: inp.id, path: inp.path, ok: true, error: nil,
            width: cg.width, height: cg.height,
            latencyMs: (ms * 100.0).rounded() / 100.0,
            lineCount: lines.count, lines: lines
        ))
    } catch {
        let ms = (CFAbsoluteTimeGetCurrent() - t0) * 1000.0
        results.append(ImageResult(
            id: inp.id, path: inp.path, ok: false, error: String(describing: error),
            width: cg.width, height: cg.height,
            latencyMs: (ms * 100.0).rounded() / 100.0,
            lineCount: 0, lines: []
        ))
    }
}

let payload = OutputPayload(
    engine: "apple-vision-\(levelStr)",
    recognitionLevel: levelStr,
    usesLanguageCorrection: true,
    automaticallyDetectsLanguage: true,
    recognitionLanguages: PROD_LANGUAGES,
    warmupMs: (warmupMs * 100.0).rounded() / 100.0,
    results: results
)

let enc = JSONEncoder()
enc.outputFormatting = [.prettyPrinted, .sortedKeys]
let outData = try enc.encode(payload)
FileHandle.standardOutput.write(outData)
FileHandle.standardOutput.write(Data("\n".utf8))
