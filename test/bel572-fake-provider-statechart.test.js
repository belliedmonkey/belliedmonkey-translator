// test/bel572-fake-provider-statechart.test.js — BEL-572:
// Zero-cash deterministic fake-provider integration suite covering:
//   1) Rate-limit lossless failover (429 RPD day cooldown -> PST midnight) + resting primary skip
//   2) goAway sentence-boundary & deadline graceful reconnect with zero dropped chunks
//   3) Live-gated original video ducking under synthesis failure/abort/natural finish
//   4) End-to-end zero-key error sanitization across UpstreamCooldown & TranslationAPI.serverSays
//   5) Native Swift deterministic end-to-end statechart (echo + turn + TTS watchdog + ducking)
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const { execFileSync } = require('child_process');
const { describe, test, ok, eq, deepEq } = require('./harness');

const ROOT = path.join(__dirname, '..');
const UC = require(path.join(ROOT, 'extension', 'content', 'upstream-cooldown.js'));
const Duck = require(path.join(ROOT, 'extension', 'content', 'live-ducking-guard.js'));

const hasSwiftc = (() => {
  try { execFileSync('which', ['swiftc'], { stdio: 'ignore' }); return true; } catch (_) { return false; }
})();

describe('BEL-572: Zero-cash deterministic fake-provider statechart suite', () => {
  test('Scenario 1: RPD 429 lossless failover skips resting primary until exact PST midnight', async () => {
    // 2026-12-27 23:00 PST (2026-12-28T07:00:00Z) -> 1 hour before PST midnight
    let now = Date.parse('2026-12-28T07:00:00Z');
    const pstMidnight = Date.parse('2026-12-28T08:00:00Z');
    const pool = UC.createCooldownPool(['primary_cloud', 'backup_cloud'], {
      now: () => now,
      fastTimeoutMs: 5000,
      soloTimeoutMs: 12000,
    });

    const counters = { primary_cloud: 0, backup_cloud: 0 };
    let primaryExhausted = true;

    async function callFake(route, ctx) {
      counters[route] += 1;
      if (route === 'primary_cloud' && primaryExhausted) {
        eq(ctx.timeoutMs, 5000, 'primary with live backup must run with 5s fast timeout');
        const err = new Error('Quota exceeded: requests per day (RPD) limit reached');
        err.status = 429;
        throw err;
      }
      return `${route}:ok:${ctx.timeoutMs}`;
    }

    // Turn 1 hits primary 429 RPD -> fails over losslessly to backup (solo 12s)
    const r1 = await pool.executeWithFailover(callFake);
    eq(r1.route, 'backup_cloud');
    eq(r1.value, 'backup_cloud:ok:12000');
    eq(counters.primary_cloud, 1);
    eq(counters.backup_cloud, 1);

    // Turns 2..6 during remaining 59 minutes before PST midnight skip resting primary completely
    for (let i = 0; i < 5; i++) {
      now += 10 * 60000;
      const r = await pool.executeWithFailover(callFake);
      eq(r.route, 'backup_cloud');
    }
    eq(counters.primary_cloud, 1, 'resting primary must NEVER be probed during daily cooldown');
    eq(counters.backup_cloud, 6);

    // At exact PST midnight (08:00:00Z), primary wakes up and resumes serving with 5s timeout
    now = pstMidnight;
    primaryExhausted = false;
    const r7 = await pool.executeWithFailover(callFake);
    eq(r7.route, 'primary_cloud');
    eq(r7.value, 'primary_cloud:ok:5000');
    eq(counters.primary_cloud, 2);
  });

  test('Scenario 2: goAway sentence-boundary & deadline reconnect preserves 100% of buffered chunks', () => {
    let now = 5000;
    const gate = UC.createGracefulReconnectGate({ maxDrainMs: 1500, now: () => now });
    const delivered = [];

    function onChunk(chunk, isSentenceEnd) {
      if (gate.isArmed()) {
        gate.enqueueChunk(chunk);
        if (gate.shouldSwapNow(isSentenceEnd, now)) {
          gate.beginSwap();
          const replayed = gate.completeSwap();
          for (const item of replayed) delivered.push('replayed:' + item);
        }
      } else {
        delivered.push('direct:' + chunk);
      }
    }

    onChunk('u1', true);
    gate.onGoAway(now);
    now += 300;
    onChunk('u2-part1', false);
    eq(gate.bufferedCount(), 1, 'mid-sentence waits for boundary');
    now += 400;
    onChunk('u2-part2.', true);
    eq(gate.bufferedCount(), 0, 'clean boundary drains buffer completely');
    deepEq(delivered, ['direct:u1', 'replayed:u2-part1', 'replayed:u2-part2.']);

    // Runaway unpunctuated stream still swaps at 1500ms deadline without drops
    delivered.length = 0;
    gate.onGoAway(now);
    onChunk('run1', false);
    now += 1500;
    onChunk('run2', false);
    deepEq(delivered, ['replayed:run1', 'replayed:run2']);
  });

  test('Scenario 3: Live-gated video ducking never stays stuck muted on TTS failure or retry', async () => {
    let now = 1000;
    const duck = Duck.createLiveDuckingGuard({ fullVolume: 1.0, duckedVolume: 0.25, releaseHoldMs: 300 });
    const pool = UC.createCooldownPool(['tts_a', 'tts_b'], { now: () => now });

    // Primary synthesis fails before producing live audio -> volume stays 1.0 throughout
    duck.onRequested();
    eq(duck.targetVolume(now), 1.0);
    const res = await pool.executeWithFailover(async (route) => {
      if (route === 'tts_a') {
        const e = new Error('503 backend overloaded');
        e.status = 503;
        throw e;
      }
      return 'pcm-frames';
    });
    eq(res.route, 'tts_b');
    eq(duck.targetVolume(now + 50), 1.0, 'Still 1.0 until live audio frame plays');

    // Live frame confirmed -> ducks
    duck.onLiveAudio();
    eq(duck.targetVolume(now + 100), 0.25);

    // Mid-playback watchdog abort -> immediate snap back to 1.0
    duck.onAbortOrError();
    eq(duck.targetVolume(now + 101), 1.0);
  });

  test('Scenario 4: Zero-key error sanitization across UpstreamCooldown & TranslationAPI.sanitizeError', () => {
    const apiCode = fs.readFileSync(path.join(ROOT, 'extension', 'content', 'translation-api.js'), 'utf8');
    const ctx = {
      console, Date, Math, Map, Set, WeakMap, Promise, Error, URL, setTimeout, clearTimeout,
      UpstreamCooldown: UC,
      RequestShape: { DEFAULT_MAX_OUT_TRANSLATION: 2000, timeoutMs: () => 5000, maxConcurrent: () => 2, ready: async () => {} },
      WireFormat: { hostOf: () => '' },
      EngineState: { byId: () => null, defaultId: () => 'deepseek', resolve: (x) => x, entry: () => ({}) },
    };
    vm.runInNewContext(apiCode, ctx);
    const fakeGoogleKey = ['AIza', 'SySecretBEL572Key'].join('');
    const fakeSkKey = ['sk-or', '-v1-deadbeef12345678'].join('');
    const fakeGrant = ['bmg_', 'secret_token_99'].join('');
    const secretPayload = JSON.stringify({
      error: {
        message: `Upstream https://gateway.example/v1/chat?api_key=${fakeGoogleKey} rejected Bearer ${fakeSkKey} and ${fakeGrant}`,
      },
    });
    const rawMsg = ctx.TranslationAPI.serverSays(secretPayload);
    const out = ctx.TranslationAPI.sanitizeError(rawMsg, { stripUrls: false });
    ok(!out.includes('AIzaSySecretBEL572Key'), 'AIza key leaked in sanitizeError: ' + out);
    ok(!out.includes('sk-or-v1-deadbeef'), 'sk key leaked in sanitizeError: ' + out);
    ok(!out.includes('bmg_secret_token_99'), 'bmg token leaked in sanitizeError: ' + out);
    ok(out.includes('[redacted'), 'redaction marker present: ' + out);
  });

  test('Scenario 5: Native Swift end-to-end deterministic statechart (echo + turn + TTS watchdog + ducking)', () => {
    if (!hasSwiftc) { ok(true, 'skip: swiftc unavailable'); return; }
    const bin = path.join(os.tmpdir(), `mt-bel572-${process.pid}`);
    try {
      execFileSync('swiftc', [
        '-parse-as-library',
        path.join(ROOT, 'app', 'native', 'echo-turn-guard.swift'),
        path.join(ROOT, 'app', 'native', 'tts-playback-guard.swift'),
        path.join(ROOT, 'scripts', 'test-bel572-statechart.swift'),
        '-o', bin,
      ], { cwd: ROOT, stdio: 'pipe' });
      const out = execFileSync(bin, [], { cwd: ROOT, encoding: 'utf8' });
      ok(out.includes('0 failed'), 'Swift BEL-572 statechart failed: ' + out);
    } finally {
      try { fs.unlinkSync(bin); } catch (_) {}
    }
  });
});
