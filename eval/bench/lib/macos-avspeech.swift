// eval/bench/lib/macos-avspeech.swift — On-device macOS AVSpeechSynthesizer TTS benchmark helper.
// Uses AVSpeechSynthesizer.write(_:toBufferCallback:) — the exact Apple framework used by
// app/native/speech-bridge.swift (MTSystemSpeech) — pumping RunLoop.main so callbacks fire
// promptly, capturing real TTFA (first non-empty PCM buffer), total synthesis time, and WAV output.
//
// Usage:
//   macos-avspeech <manifest.tsv>
// Where manifest.tsv has lines: <id>\t<lang>\t<voiceNameOrEmpty>\t<out.wav>\t<text>

import AVFoundation
import Foundation

func jsonEscape(_ s: String) -> String {
  var out = "\""
  for scalar in s.unicodeScalars {
    switch scalar {
    case "\"": out += "\\\""
    case "\\": out += "\\\\"
    case "\n": out += "\\n"
    case "\r": out += "\\r"
    case "\t": out += "\\t"
    default:
      if scalar.value < 0x20 {
        out += String(format: "\\u%04x", scalar.value)
      } else {
        out.unicodeScalars.append(scalar)
      }
    }
  }
  out += "\""
  return out
}

let noveltyPatterns = [
  "albert", "bad news", "bahh", "bells", "boing", "bubbles", "cellos", "eddy",
  "flo", "good news", "grandma", "grandpa", "jester", "junior", "kathy", "organ",
  "ralph", "reed", "rocko", "sandy", "shelley", "superstar", "trinoids",
  "whisper", "wobble", "zarvox"
]

func isNoveltyVoice(_ v: AVSpeechSynthesisVoice) -> Bool {
  let s = (v.name + " " + v.identifier).lowercased()
  if s.contains("com.apple.eloquence.") { return true }
  for p in noveltyPatterns {
    if s.contains(p) { return true }
  }
  return false
}

let preferredNames: [String: [String]] = [
  "en": ["samantha", "ava", "allison", "alex", "daniel", "karen"],
  "zh": ["tingting", "ting-ting", "meijia", "sinji"],
  "ja": ["kyoko", "otoya"],
  "ko": ["yuna"],
  "fr": ["thomas", "amélie", "amelie", "audrey"],
  "de": ["anna", "petra", "markus"],
  "es": ["mónica", "monica", "paulina", "jorge"],
]

func pickVoice(lang: String, requestedName: String) -> AVSpeechSynthesisVoice? {
  let all = AVSpeechSynthesisVoice.speechVoices()
  if !requestedName.isEmpty {
    if let exact = all.first(where: { $0.name.caseInsensitiveCompare(requestedName) == .orderedSame }) {
      return exact
    }
  }
  let base = lang.lowercased().replacingOccurrences(of: "_", with: "-").split(separator: "-").first.map(String.init) ?? "en"
  let wantBase = (base == "mixed") ? "zh" : base
  let matches = all.filter {
    let vb = $0.language.lowercased().replacingOccurrences(of: "_", with: "-").split(separator: "-").first.map(String.init) ?? ""
    return vb == wantBase
  }
  if matches.isEmpty {
    return AVSpeechSynthesisVoice(language: wantBase == "zh" ? "zh-CN" : wantBase)
  }
  let prefList = preferredNames[wantBase] ?? []
  var best: AVSpeechSynthesisVoice? = nil
  var bestScore = Int.min
  for v in matches {
    var score = 0
    if v.quality == .premium { score += 16 }
    else if v.quality == .enhanced { score += 8 }
    if isNoveltyVoice(v) { score -= 64 }
    let lname = v.name.lowercased()
    if let idx = prefList.firstIndex(where: { lname.contains($0) }) {
      score += (20 - idx * 2)
    }
    if wantBase == "en" && v.language.lowercased() == "en-us" { score += 3 }
    if wantBase == "zh" && v.language.lowercased() == "zh-cn" { score += 3 }
    if wantBase == "es" && (v.language.lowercased() == "es-es" || v.language.lowercased() == "es-mx") { score += 2 }
    if wantBase == "fr" && v.language.lowercased() == "fr-fr" { score += 2 }
    if score > bestScore {
      bestScore = score
      best = v
    }
  }
  return best ?? matches.first
}

func nowMs() -> Double {
  return Double(DispatchTime.now().uptimeNanoseconds) / 1_000_000.0
}

final class SynthDelegate: NSObject, AVSpeechSynthesizerDelegate {
  var didFinish = false
  func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didFinish utterance: AVSpeechUtterance) {
    didFinish = true
  }
  func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didCancel utterance: AVSpeechUtterance) {
    didFinish = true
  }
}

func synthesizeOne(id: String, lang: String, reqVoice: String, outPath: String, text: String) -> String {
  let synth = AVSpeechSynthesizer()
  let delegate = SynthDelegate()
  synth.delegate = delegate
  let utt = AVSpeechUtterance(string: text)
  let voice = pickVoice(lang: lang, requestedName: reqVoice)
  utt.voice = voice
  utt.rate = AVSpeechUtteranceDefaultSpeechRate

  let voiceLabel = voice.map { "\($0.name) (\($0.language), q=\($0.quality.rawValue))" } ?? "default"

  let t0 = nowMs()
  var ttfaMs: Double = -1.0
  var lastBufMs: Double = -1.0
  var totalFrames: Int64 = 0
  var sampleRate: Double = 0
  var channels: Int = 0
  var audioFile: AVAudioFile? = nil
  var writeErr: String? = nil
  var chunks = 0
  var finished = false
  let lock = NSLock()

  synth.write(utt) { buffer in
    lock.lock()
    defer { lock.unlock() }
    if finished { return }
    guard let pcm = buffer as? AVAudioPCMBuffer else { return }
    if pcm.frameLength == 0 {
      finished = true
      audioFile = nil
      return
    }
    let now = nowMs()
    if ttfaMs < 0 { ttfaMs = now - t0 }
    lastBufMs = now
    chunks += 1
    if audioFile == nil {
      sampleRate = pcm.format.sampleRate
      channels = Int(pcm.format.channelCount)
      let url = URL(fileURLWithPath: outPath)
      try? FileManager.default.removeItem(at: url)
      let settings: [String: Any] = [
        AVFormatIDKey: kAudioFormatLinearPCM,
        AVSampleRateKey: pcm.format.sampleRate,
        AVNumberOfChannelsKey: pcm.format.channelCount,
        AVLinearPCMBitDepthKey: 16,
        AVLinearPCMIsBigEndianKey: false,
        AVLinearPCMIsFloatKey: false,
        AVLinearPCMIsNonInterleaved: false,
      ]
      do {
        audioFile = try AVAudioFile(
          forWriting: url,
          settings: settings,
          commonFormat: pcm.format.commonFormat,
          interleaved: pcm.format.isInterleaved
        )
      } catch {
        writeErr = "open_wav_failed: \(error.localizedDescription)"
        finished = true
        return
      }
    }
    if let af = audioFile {
      do {
        try af.write(from: pcm)
        totalFrames += Int64(pcm.frameLength)
      } catch {
        writeErr = "write_pcm_failed: \(error.localizedDescription)"
        finished = true
        audioFile = nil
      }
    }
  }

  let deadline = Date().addingTimeInterval(15.0)
  while Date() < deadline {
    RunLoop.current.run(mode: .default, before: Date().addingTimeInterval(0.02))
    lock.lock()
    let isDone = finished || delegate.didFinish || (chunks > 0 && lastBufMs > 0 && (nowMs() - lastBufMs) > 600.0)
    if isDone {
      finished = true
      audioFile = nil
    }
    lock.unlock()
    if isDone { break }
  }

  lock.lock()
  let totalMs = (lastBufMs > 0 ? lastBufMs : nowMs()) - t0
  audioFile = nil
  let errCopy = writeErr
  let framesCopy = totalFrames
  let srCopy = sampleRate
  let chCopy = channels
  let chunksCopy = chunks
  let ttfaCopy = ttfaMs
  lock.unlock()

  if let err = errCopy {
    return "{\"event\":\"item\",\"id\":\(jsonEscape(id)),\"ok\":false,\"voice\":\(jsonEscape(voiceLabel)),\"ttfaMs\":null,\"totalMs\":\(String(format: "%.1f", totalMs)),\"error\":\(jsonEscape(err))}"
  }
  if framesCopy == 0 || srCopy <= 0 {
    synth.stopSpeaking(at: .immediate)
    return "{\"event\":\"item\",\"id\":\(jsonEscape(id)),\"ok\":false,\"voice\":\(jsonEscape(voiceLabel)),\"ttfaMs\":null,\"totalMs\":\(String(format: "%.1f", totalMs)),\"error\":\"empty_audio\"}"
  }
  let durSec = Double(framesCopy) / srCopy
  let ttfa = ttfaCopy >= 0 ? ttfaCopy : totalMs
  return "{\"event\":\"item\",\"id\":\(jsonEscape(id)),\"ok\":true,\"voice\":\(jsonEscape(voiceLabel)),\"ttfaMs\":\(String(format: "%.1f", ttfa)),\"totalMs\":\(String(format: "%.1f", totalMs)),\"durationSec\":\(String(format: "%.3f", durSec)),\"sampleRate\":\(Int(srCopy)),\"channels\":\(chCopy),\"frames\":\(framesCopy),\"chunks\":\(chunksCopy)}"
}

guard CommandLine.arguments.count >= 2 else {
  fputs("Usage: macos-avspeech <manifest.tsv>\n", stderr)
  exit(2)
}

let manifestPath = CommandLine.arguments[1]
guard let content = try? String(contentsOfFile: manifestPath, encoding: .utf8) else {
  fputs("Cannot read manifest: \(manifestPath)\n", stderr)
  exit(1)
}

for rawLine in content.split(separator: "\n", omittingEmptySubsequences: true) {
  let line = String(rawLine).trimmingCharacters(in: CharacterSet(charactersIn: "\r"))
  if line.isEmpty { continue }
  let parts = line.split(separator: "\t", maxSplits: 4, omittingEmptySubsequences: false).map(String.init)
  guard parts.count == 5 else { continue }
  let res = synthesizeOne(id: parts[0], lang: parts[1], reqVoice: parts[2], outPath: parts[3], text: parts[4])
  print(res)
  fflush(stdout)
}
