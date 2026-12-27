// test/bel570-tts-playback-guard.test.js — BEL-570:
//   1) sync-app-assets BLOCKS wires mt-tts-playback-guard cleanly & idempotently
//   2) Native Swift watchdog (runaway min(10+3x, 290s) + <0.4x early-stop),
//      sentence-boundary resume & live-gated ducking compile and pass
//   3) Pure JS live-ducking-guard enforces live-gated invariant & China-gate cleanliness
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { describe, test, ok, eq, deepEq } = require('./harness');

const ROOT = path.join(__dirname, '..');
const { BLOCKS, patchMarkerBlockSwift } = require(path.join(ROOT, 'scripts', 'sync-app-assets.js'));
const Duck = require(path.join(ROOT, 'extension', 'content', 'live-ducking-guard.js'));
const ChinaGate = require(path.join(ROOT, 'build', 'china-gate.js'));

const hasSwiftc = (() => {
  try { execFileSync('which', ['swiftc'], { stdio: 'ignore' }); return true; } catch (_) { return false; }
})();

describe('BEL-570: TTS duration watchdog, sentence-boundary resume & live-gated ducking', () => {
  test('sync-app-assets BLOCKS wires mt-tts-playback-guard after mt-pokka-tts idempotently', () => {
    const iPokka = BLOCKS.findIndex((b) => b.name === 'mt-pokka-tts');
    const iGuard = BLOCKS.findIndex((b) => b.name === 'mt-tts-playback-guard' && b.src === 'tts-playback-guard.swift');
    ok(iPokka >= 0 && iGuard > iPokka, 'mt-tts-playback-guard must follow mt-pokka-tts in BLOCKS');

    const swiftSrc = fs.readFileSync(path.join(ROOT, 'app', 'native', 'tts-playback-guard.swift'), 'utf8');
    deepEq(ChinaGate.scan([{ name: 'app/native/tts-playback-guard.swift', text: swiftSrc }]), []);

    const stubVC = 'import Foundation\nimport WebKit\nclass ViewController {}\n';
    const r1 = patchMarkerBlockSwift(stubVC, swiftSrc, BLOCKS[iGuard]);
    ok(r1.swift.includes('struct MTTTSDurationWatchdog'), 'MTTTSDurationWatchdog pasted into ViewController');
    ok(r1.swift.includes('struct MTOriginalAudioDuckingPolicy'), 'MTOriginalAudioDuckingPolicy pasted into ViewController');
    const r2 = patchMarkerBlockSwift(r1.swift, swiftSrc, BLOCKS[iGuard]);
    eq(r2.swift, r1.swift, 'patchMarkerBlockSwift must be idempotent');
  });

  test('Swift standalone harness compiles and passes all BEL-570 TTS watchdog & ducking invariants', () => {
    if (!hasSwiftc) { ok(true, 'skip: swiftc unavailable'); return; }
    const bin = path.join(os.tmpdir(), `mt-bel570-${process.pid}`);
    try {
      execFileSync('swiftc', [
        '-parse-as-library',
        path.join(ROOT, 'app', 'native', 'tts-playback-guard.swift'),
        path.join(ROOT, 'scripts', 'test-tts-playback-guard.swift'),
        '-o', bin,
      ], { cwd: ROOT, stdio: 'pipe' });
      const out = execFileSync(bin, [], { cwd: ROOT, encoding: 'utf8' });
      ok(out.includes('0 failed'), 'Swift harness failed: ' + out);
    } finally {
      try { fs.unlinkSync(bin); } catch (_) {}
    }
  });

  test('JS LiveDuckingGuard enforces live-gated invariant and passes China compliance gate', () => {
    const jsSrc = fs.readFileSync(path.join(ROOT, 'extension', 'content', 'live-ducking-guard.js'), 'utf8');
    deepEq(ChinaGate.scan([{ name: 'extension/content/live-ducking-guard.js', text: jsSrc }]), []);

    const g = Duck.createLiveDuckingGuard({ fullVolume: 1.0, duckedVolume: 0.2, releaseHoldMs: 300 });
    eq(g.targetVolume(1000), 1.0);
    // Requested / synthesizing without live audio -> NEVER ducks
    g.onRequested();
    eq(g.targetVolume(1100), 1.0);
    eq(g.isDucked(1100), false);
    // Live audio arrives -> ducks
    g.onLiveAudio();
    eq(g.targetVolume(1200), 0.2);
    eq(g.isDucked(1200), true);
    // Abort / error -> snaps back immediately (zero hold)
    g.onAbortOrError();
    eq(g.targetVolume(1201), 1.0);
    // Natural finish holds for 300ms then restores
    g.onRequested();
    g.onLiveAudio();
    g.onNaturalFinish(2000);
    eq(g.targetVolume(2150), 0.2);
    eq(g.targetVolume(2300), 1.0);
  });
});
