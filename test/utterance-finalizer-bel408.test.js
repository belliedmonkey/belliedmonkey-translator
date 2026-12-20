// test/utterance-finalizer-bel408.test.js — BEL-408 (PROD-R2-03):
// Verifies MTUtteranceFinalizer production structure, Silero VAD primary signal wiring,
// byte-for-byte parity between app/native/speech-bridge.swift and eval/bench/runners/sa-batch-mac.swift,
// and compiles+runs scripts/test-utterance-finalizer-bel408.swift against the real Swift class on macOS.
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');
const { describe, test, ok, eq } = require('./harness');

const ROOT = path.join(__dirname, '..');
const SWIFT_SRC = path.join(ROOT, 'app', 'native', 'speech-bridge.swift');
const SA_BATCH_SRC = path.join(ROOT, 'eval', 'bench', 'runners', 'sa-batch-mac.swift');
const SWIFT_HARNESS = path.join(ROOT, 'scripts', 'test-utterance-finalizer-bel408.swift');

const START_MARKER = '// MARK: - BEL-408 utterance finalizer';
const END_MARKER = '// MARK: - END BEL-408 utterance finalizer';

function extractFinalizerBlock(swiftText, label) {
  const a = swiftText.indexOf(START_MARKER);
  const b = swiftText.indexOf(END_MARKER);
  if (a < 0 || b <= a) {
    throw new Error(`${label} 中找不到 MTUtteranceFinalizer 区块锚点`);
  }
  return swiftText.slice(a, b + END_MARKER.length);
}

describe('BEL-408 (PROD-R2-03) · 原生 MTUtteranceFinalizer（Silero 主判 + 自适应底噪 + 软硬上限）', () => {
  const swift = fs.readFileSync(SWIFT_SRC, 'utf8');
  const saBatch = fs.readFileSync(SA_BATCH_SRC, 'utf8');

  test('结构不变量：feed 消费 Silero VAD 主信号与 finalizer，不再用裸 rms > vadLevel 驱动收口', () => {
    const prodBlock = extractFinalizerBlock(swift, 'speech-bridge.swift');
    ok(/final class MTUtteranceFinalizer/.test(prodBlock), '缺少 MTUtteranceFinalizer');
    ok(/func step\(rms: Double, dtMs: Double, fed: Int64, sileroSpeech: Bool\? = nil\)/.test(prodBlock),
      'MTUtteranceFinalizer 必须暴露纯函数 step(...) 供单测与生产共用');
    ok(/func manualCut\(fed: Int64\) -> Int64\?/.test(prodBlock), '缺少 manualCut(fed:)');

    const e1 = fs.readFileSync(path.join(ROOT, 'app', 'native', 'e1-sensevoice.swift'), 'utf8');
    const feedStart = e1.indexOf('private func feed(_ buffer: AVAudioPCMBuffer)');
    const feedEnd = e1.indexOf('private func runRollingDraft(', feedStart);
    ok(feedStart > 0 && feedEnd > feedStart, '找不到 MTSelfHostedTranscriber.feed');
    const feedBody = e1.slice(feedStart, feedEnd);
    ok(/sileroSpeech = MTDeviceVad\.shared\.lastSileroSignal/.test(feedBody),
      'feed() 未读取 MTDeviceVad.shared.lastSileroSignal');
    ok(/finalizer\.step\(rms: rms, dtMs: dtMs, fed: fedNow, sileroSpeech: sileroSpeech\)/.test(feedBody),
      'feed() 未调用 finalizer.step(...)');
    ok(!/if rms > vadLevel/.test(feedBody),
      'feed() 中不得残留裸 rms > vadLevel 分支');

    const vadStart = swift.indexOf('final class MTDeviceVad');
    const vadBody = swift.slice(vadStart);
    ok(/var lastSileroSignal: Bool\? \{ vad != nil \? lastSileroDetected : nil \}/.test(vadBody),
      'MTDeviceVad 未暴露 lastSileroSignal');
    ok(/lastSileroDetected = detected/.test(vadBody),
      'MTDeviceVad.accept 未记录原始 Silero detected 信号');
  });

  test('sa-batch-mac.swift 与 speech-bridge.swift 中的 MTUtteranceFinalizer 逐字节一致', () => {
    const prodBlock = extractFinalizerBlock(swift, 'speech-bridge.swift');
    const benchBlock = extractFinalizerBlock(saBatch, 'sa-batch-mac.swift');
    eq(benchBlock, prodBlock, 'sa-batch-mac.swift 的 MTUtteranceFinalizer 必须与生产 speech-bridge.swift 逐字节一致');
    ok(/finalizer\.step\(rms: chunkRms, dtMs: dtMs, fed: fed, sileroSpeech: nil\)/.test(saBatch),
      'sa-batch-mac.swift 的 streamBridge 回路必须经由 finalizer.step(...) 驱动');
  });

  test('真实 Swift MTUtteranceFinalizer 编译运行（T01-T16：静音/15dB/8dB/Silero/软硬上限/PIT-61/PTT）', () => {
    const hasSwiftc = process.platform === 'darwin'
      && spawnSync('which', ['swiftc'], { stdio: 'ignore' }).status === 0;
    if (!hasSwiftc) return;

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mt-bel408-finalizer-'));
    const cacheDir = path.join(os.tmpdir(), 'mt-swift-mc');
    fs.mkdirSync(cacheDir, { recursive: true });
    try {
      const slice = 'import Foundation\n\n' + extractFinalizerBlock(swift, 'speech-bridge.swift') + '\n';
      fs.writeFileSync(path.join(tmp, 'UtteranceFinalizer.swift'), slice, 'utf8');
      fs.copyFileSync(SWIFT_HARNESS, path.join(tmp, 'Tests.swift'));
      try {
        execFileSync('swiftc', [
          '-O', '-module-cache-path', cacheDir,
          'UtteranceFinalizer.swift', 'Tests.swift', '-o', 'run',
        ], { cwd: tmp, stdio: 'pipe' });
      } catch (e) {
        const msg = String(e.stderr || e.stdout || e.message);
        throw new Error('Swift 编译失败：\n' + msg.split('\n').slice(0, 25).join('\n'));
      }
      const out = execFileSync(path.join(tmp, 'run'), { cwd: tmp, encoding: 'utf8' });
      ok(/全部通过/.test(out), 'Swift 测试未全部通过：\n' + out);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
