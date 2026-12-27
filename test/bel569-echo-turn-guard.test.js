// test/bel569-echo-turn-guard.test.js — BEL-569:
//   1) sync-app-assets.js BLOCKS wires mt-echo-turn-guard after mt-smart-turn idempotently
//   2) China-gate & boundary hygiene (zero foreign brands, zero models in extension)
//   3) Native Swift compilation & runtime verification of MTSpeechEchoFilter + MTSemanticTurnCommitter
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { describe, test, ok, eq, deepEq } = require('./harness');

const ROOT = path.join(__dirname, '..');
const { BLOCKS, patchMarkerBlockSwift } = require(path.join(ROOT, 'scripts', 'sync-app-assets.js'));
const ChinaGate = require(path.join(ROOT, 'build', 'china-gate.js'));

const hasSwiftc = (() => {
  try { execFileSync('which', ['swiftc'], { stdio: 'ignore' }); return true; } catch (_) { return false; }
})();

describe('BEL-569: Native loudspeaker echo filter & 0.8s/1.5s semantic turn committer', () => {
  test('sync-app-assets BLOCKS wires mt-echo-turn-guard after mt-smart-turn idempotently', () => {
    const iTurn = BLOCKS.findIndex((b) => b.name === 'mt-smart-turn');
    const iEcho = BLOCKS.findIndex((b) => b.name === 'mt-echo-turn-guard' && b.src === 'echo-turn-guard.swift');
    ok(iTurn >= 0 && iEcho > iTurn, 'mt-echo-turn-guard must follow mt-smart-turn in BLOCKS');

    const swiftSrc = fs.readFileSync(path.join(ROOT, 'app', 'native', 'echo-turn-guard.swift'), 'utf8');
    deepEq(ChinaGate.scan([{ name: 'app/native/echo-turn-guard.swift', text: swiftSrc }]), []);

    const stubVC = 'import Foundation\nimport WebKit\nclass ViewController {}\n';
    const r1 = patchMarkerBlockSwift(stubVC, swiftSrc, BLOCKS[iEcho]);
    ok(r1.swift.includes('final class MTSpeechEchoFilter'), 'MTSpeechEchoFilter pasted into ViewController');
    ok(r1.swift.includes('final class MTSemanticTurnCommitter'), 'MTSemanticTurnCommitter pasted into ViewController');
    const r2 = patchMarkerBlockSwift(r1.swift, swiftSrc, BLOCKS[iEcho]);
    eq(r2.swift, r1.swift, 'patchMarkerBlockSwift must be idempotent');
  });

  test('Swift standalone harness compiles and passes all BEL-569 echo/barge-in/turn invariants', () => {
    if (!hasSwiftc) { ok(true, 'skip: swiftc unavailable'); return; }
    const bin = path.join(os.tmpdir(), `mt-bel569-${process.pid}`);
    try {
      execFileSync('swiftc', [
        '-parse-as-library',
        path.join(ROOT, 'app', 'native', 'echo-turn-guard.swift'),
        path.join(ROOT, 'scripts', 'test-echo-turn-guard.swift'),
        '-o', bin,
      ], { cwd: ROOT, stdio: 'pipe' });
      const out = execFileSync(bin, [], { cwd: ROOT, encoding: 'utf8' });
      ok(out.includes('0 failed'), 'Swift harness failed: ' + out);
    } finally {
      try { fs.unlinkSync(bin); } catch (_) {}
    }
  });
});
