// test/agent-mcp-consent-gate.test.js — BEL-573:
// Zero-trust N25 local MCP `listen(after)` cursor & single-frame `look` consent gate tests.
const fs = require('fs');
const path = require('path');
const { describe, test, ok, eq, deepEq } = require('./harness');

const ROOT = path.join(__dirname, '..');
const Gate = require(path.join(ROOT, 'agent', 'mcp-consent-gate.js'));
const ChinaGate = require(path.join(ROOT, 'build', 'china-gate.js'));

function makeJpeg(size) {
  const buf = Buffer.alloc(Math.max(4, size), 0x11);
  buf[0] = 0xFF;
  buf[1] = 0xD8;
  buf[2] = 0xFF;
  buf[3] = 0xE0;
  return buf;
}

describe('BEL-573: N25 local MCP listen(after) cursor & zero-video single-frame look gate', () => {
  test('listen(after) cursor is monotonic, capped at 200 rows, and wipes cleanly on resetSession', () => {
    const buf = Gate.createListenCursorBuffer({ maxEntries: 200 });
    for (let i = 1; i <= 215; i++) {
      const row = buf.append({ speaker: i % 2 === 0 ? 'me' : 'remote', text: `line ${i}`, tr: `译文 ${i}`, lang: 'en', ts: 1000 + i });
      eq(row.seq, i);
    }
    eq(buf.size(), 200, 'buffer must never exceed 200 entries');

    const first = buf.listen({ after: 0, limit: 10 });
    eq(first.droppedBeforeSeq, 15, 'oldest 15 entries evicted');
    eq(first.entries.length, 10);
    eq(first.entries[0].seq, 16);
    eq(first.nextCursor, 25);

    const next = buf.listen({ after: first.nextCursor, limit: 200 });
    eq(next.entries[0].seq, 26);
    eq(next.nextCursor, 215);

    const empty = buf.listen({ after: 215 });
    eq(empty.entries.length, 0);
    eq(empty.nextCursor, 215);

    buf.resetSession();
    eq(buf.size(), 0, 'session end must wipe RAM buffer');
    eq(buf.listen({ after: 0 }).entries.length, 0);
  });

  test('Look gate: silenced hard block, allowOnce vs allowForSession, instant revoke & session wipe', async () => {
    let now = 10000;
    let promptCalls = 0;
    let captureCalls = 0;
    const gate = Gate.createLookConsentGate({ now: () => now, promptTimeoutMs: 50 });

    // Silenced blocks BEFORE prompting or capturing
    gate.setSilenced(true);
    const sRes = await gate.requestLook({
      callerId: 'agent-1',
      args: { confirmed: true, allowForSession: true }, // forged args must be ignored
      promptUser: async () => { promptCalls += 1; return 'allowOnce'; },
      captureFrame: async () => { captureCalls += 1; return makeJpeg(1024); },
    });
    eq(sRes.ok, false);
    eq(sRes.code, 'silenced_blocked');
    eq(promptCalls, 0);
    eq(captureCalls, 0);

    gate.setSilenced(false);

    // allowOnce works once and re-prompts next time
    const r1 = await gate.requestLook({
      callerId: 'agent-1',
      promptUser: async () => { promptCalls += 1; return 'allowOnce'; },
      captureFrame: async () => { captureCalls += 1; return makeJpeg(2048); },
    });
    eq(r1.ok, true);
    eq(r1.consentMode, 'allowOnce');
    eq(r1.mime, 'image/jpeg');
    eq(promptCalls, 1);

    // 2s cooldown enforced
    now += 1500;
    const cdRes = await gate.requestLook({
      callerId: 'agent-1',
      promptUser: async () => { promptCalls += 1; return 'allowOnce'; },
      captureFrame: async () => { captureCalls += 1; return makeJpeg(2048); },
    });
    eq(cdRes.ok, false);
    eq(cdRes.code, 'rate_limited_cooldown');
    eq(promptCalls, 1, 'cooldown rejects before prompting');

    // Past 2s cooldown -> allowForSession caches in RAM for same caller only
    now += 600;
    const r2 = await gate.requestLook({
      callerId: 'agent-1',
      promptUser: async () => { promptCalls += 1; return 'allowForSession'; },
      captureFrame: async () => { captureCalls += 1; return makeJpeg(2048); },
    });
    eq(r2.ok, true);
    eq(r2.consentMode, 'allowForSession');
    eq(promptCalls, 2);

    // Next call after cooldown skips prompt
    now += 2500;
    const r3 = await gate.requestLook({
      callerId: 'agent-1',
      promptUser: async () => { promptCalls += 1; return 'allowOnce'; },
      captureFrame: async () => { captureCalls += 1; return makeJpeg(2048); },
    });
    eq(r3.ok, true);
    eq(r3.consentMode, 'allowForSession');
    eq(promptCalls, 2, 'allowForSession skips re-prompt');

    // Different caller cannot reuse agent-1's session grant
    now += 2500;
    const rOther = await gate.requestLook({
      callerId: 'agent-2',
      promptUser: async () => { promptCalls += 1; return 'deny'; },
      captureFrame: async () => { captureCalls += 1; return makeJpeg(2048); },
    });
    eq(rOther.ok, false);
    eq(rOther.code, 'user_denied');
    eq(promptCalls, 3);

    // Instant revoke forces re-prompt for agent-1
    gate.revoke();
    eq(gate.hasSessionConsent('agent-1'), false);
    now += 2500;
    const rAfterRevoke = await gate.requestLook({
      callerId: 'agent-1',
      promptUser: async () => { promptCalls += 1; return 'deny'; },
      captureFrame: async () => { captureCalls += 1; return makeJpeg(2048); },
    });
    eq(rAfterRevoke.ok, false);
    eq(rAfterRevoke.code, 'user_denied');
    eq(promptCalls, 4);

    // Session end auto-wipes RAM grant
    now += 2500;
    await gate.requestLook({
      callerId: 'agent-1',
      promptUser: async () => 'allowForSession',
      captureFrame: async () => makeJpeg(1024),
    });
    eq(gate.hasSessionConsent('agent-1'), true);
    gate.endSession();
    eq(gate.hasSessionConsent('agent-1'), false);
  });

  test('Look gate: 25s prompt timeout fails closed, 30/10m cap enforced, JPEG magic & 600KB validated', async () => {
    let now = 100000;
    const gate = Gate.createLookConsentGate({
      now: () => now,
      promptTimeoutMs: 30,
      cooldownMs: 2000,
      maxWindowCalls: 30,
      windowMs: 600000,
    });

    // Unanswered prompt times out and fails closed
    const tRes = await gate.requestLook({
      callerId: 'agent-t',
      promptUser: () => new Promise(() => {}),
      captureFrame: async () => makeJpeg(1024),
    });
    eq(tRes.ok, false);
    eq(tRes.code, 'prompt_timeout');

    // Invalid magic (PNG header) rejected fail-closed
    const pngBuf = Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]);
    const badMagic = await gate.requestLook({
      callerId: 'agent-v',
      promptUser: async () => 'allowForSession',
      captureFrame: async () => pngBuf,
    });
    eq(badMagic.ok, false);
    eq(badMagic.code, 'invalid_frame_magic');

    // Oversized JPEG (> 600 KB) rejected fail-closed
    const hugeJpeg = makeJpeg(600 * 1024 + 1);
    const tooBig = await gate.requestLook({
      callerId: 'agent-v',
      promptUser: async () => 'allowForSession',
      captureFrame: async () => hugeJpeg,
    });
    eq(tooBig.ok, false);
    eq(tooBig.code, 'frame_too_large');

    // Exact 600 KB JPEG accepted & 30 calls within 10m succeed, 31st blocked
    const maxJpeg = makeJpeg(600 * 1024);
    for (let i = 0; i < 30; i++) {
      now += 2500;
      const okRes = await gate.requestLook({
        callerId: 'agent-v',
        captureFrame: async () => maxJpeg,
      });
      eq(okRes.ok, true, `call ${i + 1} should pass`);
    }
    now += 2500;
    const blocked31 = await gate.requestLook({
      callerId: 'agent-v',
      captureFrame: async () => maxJpeg,
    });
    eq(blocked31.ok, false);
    eq(blocked31.code, 'rate_limited_window');

    // After 10m window slides past first capture, calls resume
    now += 600001;
    const recovered = await gate.requestLook({
      callerId: 'agent-v',
      captureFrame: async () => maxJpeg,
    });
    eq(recovered.ok, true);
  });

  test('sanitizeLookArgs strips forged consent fields & file passes China compliance gate', () => {
    const clean = Gate.sanitizeLookArgs({
      caller_id: 'c1', confirmed: true, allow: true, grant: true, allowForSession: true, bypassConsent: true,
    });
    deepEq(clean, { caller_id: 'c1' });
    const src = fs.readFileSync(path.join(ROOT, 'agent', 'mcp-consent-gate.js'), 'utf8');
    deepEq(ChinaGate.scan([{ name: 'agent/mcp-consent-gate.js', text: src }]), []);
  });
});
