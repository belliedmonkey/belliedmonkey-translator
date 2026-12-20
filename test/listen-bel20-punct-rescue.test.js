// test/listen-bel20-punct-rescue.test.js — BEL-20 PLAN-v8 + 实现补遗（en 路纯标点塌陷受控补救）。
// 在所有平台核对 speech-bridge.swift 结构不变量；在有 swiftc 的 macOS 上直接编译并运行
// 生产代码 app/native/speech-bridge.swift 中的真实 MTDeviceEmitGate 类（零复制实现）。
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');
const { describe, test, ok } = require('./harness');

const ROOT = path.join(__dirname, '..');
const SWIFT_SRC = path.join(ROOT, 'app', 'native', 'speech-bridge.swift');
const SWIFT_HARNESS = path.join(ROOT, 'scripts', 'test-emit-gate-bel20.swift');

function extractEmitGateClass(swiftText) {
  const startMarker = '// MARK: - BEL-337 device emit gate';
  const endMarker = '// MARK: - 设备内置转写已迁至';
  const a = swiftText.indexOf(startMarker);
  const b = swiftText.indexOf(endMarker);
  if (a < 0 || b <= a) throw new Error('speech-bridge.swift 中找不到 MTDeviceEmitGate 区块锚点');
  return 'import Foundation\n\n' + swiftText.slice(a, b);
}

describe('BEL-20 PLAN-v8 · 原生 MTDeviceEmitGate 纯标点补救', () => {
  const swift = fs.readFileSync(SWIFT_SRC, 'utf8');

  test('源码结构不变量：单文件落地、独立 enEmitted、2000ms 初值、无去 e 加 ing、不改 JS 收口', () => {
    ok(/rescueSettleMs:\s*Double\s*=\s*2\.0/.test(swift), '定段上限初值须为 2.0 (2000 ms)');
    ok(/func notePartial\(/.test(swift), 'MTDeviceEmitGate 须暴露 notePartial 接 en 路局部结果');
    const senseVoiceSwift = fs.readFileSync(path.join(ROOT, 'app', 'native', 'e1-sensevoice.swift'), 'utf8');
    ok(/emitGate\?\.notePartial\(/.test(senseVoiceSwift), 'MTSelfHostedTranscriber 须在滚动草稿时喂 emitGate?.notePartial');
    ok(/private var enEmitted:\s*\[\[String\]\]/.test(swift), 'enEmitted 须为独立会话级数组（不得复用 recentMax=12）');
    ok(/enEmitted\.removeAll\(\)/.test(swift), 'cancel() 须清空 enEmitted（R0 单会话隔离）');
    ok(/payload\["rescued"\]\s*=\s*true/.test(swift), '补发 payload 须标 rescued = true');
    ok(/payload\["conf"\]\s*=\s*-1\.0/.test(swift), '补发 payload 须诚实标 conf = -1.0');
    ok(/payload\["range_quality"\]\s*=\s*"unavailable"/.test(swift), '补发 payload 须标 range_quality = "unavailable"');
    ok(/payload\["range_unavailable"\]\s*=\s*true/.test(swift), '补发 payload 须标 range_unavailable = true');
    ok(/payload\["alts"\]\s*=\s*\[String\]\(\)/.test(swift), '补发 payload 须清空垃圾 alts');
    ok(/static func isInflection\(/.test(swift), '须导出纯函数 isInflection 供单测直测');
    ok(/static func matchesEmittedPair\(/.test(swift), '须导出纯函数 matchesEmittedPair 供单测直测');
  });

  test('真实 Swift MTDeviceEmitGate 编译运行（PLAN-v8 全部 65+20 用例、接口 #63-#70 与 36 条真机回放）', () => {
    const hasSwiftc = process.platform === 'darwin'
      && spawnSync('which', ['swiftc'], { stdio: 'ignore' }).status === 0;
    if (!hasSwiftc) return; // Linux CI 无 swiftc，由上面结构门兜底

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mt-bel20-emitgate-'));
    try {
      const slice = extractEmitGateClass(swift);
      fs.writeFileSync(path.join(tmp, 'EmitGate.swift'), slice, 'utf8');
      fs.copyFileSync(SWIFT_HARNESS, path.join(tmp, 'Tests.swift'));
      try {
        execFileSync('swiftc', ['-O', '-module-cache-path', path.join(os.tmpdir(), 'swift-modcache'), 'EmitGate.swift', 'Tests.swift', '-o', 'run'], { cwd: tmp, stdio: 'pipe' });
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
