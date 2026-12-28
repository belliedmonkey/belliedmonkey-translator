// test/bel571-upstream-cooldown.test.js — BEL-571:
//   1) 5-class upstream trouble classifier (day PST midnight / minute 60s /
//      quota backoff / refused spent / other)
//   2) UpstreamCooldownPool 5s/12s dynamic failover timeout + resting primary skip
//   3) GracefulReconnectGate goAway sentence-boundary & deadline lossless flush
//   4) Credential/URL sanitization in UpstreamCooldown & TranslationAPI.serverSays
//   5) OpenAI 2027-01-06 / 2027-01-20 / 2027-02-26 audio deprecation audit invariants
const fs = require('fs');
const path = require('path');
const { describe, test, ok, eq, deepEq } = require('./harness');

const ROOT = path.join(__dirname, '..');
const UC = require(path.join(ROOT, 'extension', 'content', 'upstream-cooldown.js'));
const ChinaGate = require(path.join(ROOT, 'build', 'china-gate.js'));

describe('BEL-571: 5-class upstream cooldown, fast failover & error sanitizer', () => {
  test('nextPacificMidnightMs computes fixed UTC-8 midnight across UTC boundaries', () => {
    // 2026-12-27 10:00Z = 2026-12-27 02:00 PST -> next PST midnight is 2026-12-28 08:00Z
    eq(
      UC.nextPacificMidnightMs(Date.parse('2026-12-27T10:00:00Z')),
      Date.parse('2026-12-28T08:00:00Z'),
    );
    // 2026-12-28 07:59:00Z = 2026-12-27 23:59 PST -> 1 minute later is 2026-12-28 08:00Z
    eq(
      UC.nextPacificMidnightMs(Date.parse('2026-12-28T07:59:00Z')),
      Date.parse('2026-12-28T08:00:00Z'),
    );
    // Exactly at PST midnight 2026-12-28 08:00:00Z -> next PST midnight is +24h
    eq(
      UC.nextPacificMidnightMs(Date.parse('2026-12-28T08:00:00Z')),
      Date.parse('2026-12-29T08:00:00Z'),
    );
  });

  test('classifyUpstreamTrouble distinguishes all 5 failure classes cleanly', () => {
    const t0 = Date.parse('2026-12-27T10:00:00Z');

    const refused = UC.classifyUpstreamTrouble(401, 'Invalid API key', null, t0);
    eq(refused.kind, 'refused');
    eq(refused.spent, true);
    eq(refused.cooldownUntilMs, Infinity);

    const refused403 = UC.classifyUpstreamTrouble(403, 'Forbidden', null, t0);
    eq(refused403.kind, 'refused');
    eq(refused403.spent, true);

    const quota1 = UC.classifyUpstreamTrouble(402, 'Insufficient quota', null, t0, 1);
    const quota2 = UC.classifyUpstreamTrouble(429, 'You exceeded your current quota', null, t0, 2);
    eq(quota1.kind, 'quota');
    eq(quota1.cooldownMs, 5 * 60000);
    eq(quota2.kind, 'quota');
    eq(quota2.cooldownMs, 10 * 60000);

    const day = UC.classifyUpstreamTrouble(429, 'Rate limit reached for requests per day (RPD)', null, t0);
    eq(day.kind, 'day');
    eq(day.spent, false);
    eq(day.cooldownUntilMs, Date.parse('2026-12-28T08:00:00Z'));

    const minFloor = UC.classifyUpstreamTrouble(429, 'Too many requests', '15', t0);
    eq(minFloor.kind, 'minute');
    eq(minFloor.cooldownMs, 60000);

    const minRetry = UC.classifyUpstreamTrouble(429, 'Too many requests', '95', t0);
    eq(minRetry.kind, 'minute');
    eq(minRetry.cooldownMs, 95000);

    const other = UC.classifyUpstreamTrouble(503, 'Service unavailable', null, t0, 1);
    eq(other.kind, 'other');
    eq(other.cooldownMs, 10000);
  });

  test('UpstreamCooldownPool uses 5s with backup vs 12s solo and skips resting primary', async () => {
    let now = Date.parse('2026-12-27T10:00:00Z');
    const pool = UC.createCooldownPool(['primary', 'backup'], {
      now: () => now,
      fastTimeoutMs: 5000,
      soloTimeoutMs: 12000,
    });

    eq(pool.timeoutFor('primary'), 5000, 'primary with live backup must get 5s');
    eq(pool.timeoutFor('backup'), 5000, 'backup with live primary must get 5s');

    const calls = [];
    const r1 = await pool.executeWithFailover(async (route, ctx) => {
      calls.push({ route, timeoutMs: ctx.timeoutMs });
      if (route === 'primary') {
        const e = new Error('Too many requests per minute');
        e.status = 429;
        throw e;
      }
      return 'ok-from-backup';
    });
    eq(r1.route, 'backup');
    eq(r1.value, 'ok-from-backup');
    deepEq(calls, [
      { route: 'primary', timeoutMs: 5000 },
      { route: 'backup', timeoutMs: 12000 },
    ], 'after primary enters cooldown, backup becomes solo and gets 12s');

    // Second call 30s later must skip resting primary completely
    now += 30000;
    calls.length = 0;
    const r2 = await pool.executeWithFailover(async (route, ctx) => {
      calls.push({ route, timeoutMs: ctx.timeoutMs });
      return 'ok-second';
    });
    eq(r2.route, 'backup');
    deepEq(calls, [{ route: 'backup', timeoutMs: 12000 }], 'resting primary must be skipped');

    // After 61s primary recovers
    now += 31000;
    eq(pool.isAvailable('primary'), true);
    eq(pool.timeoutFor('primary'), 5000);
  });

  test('GracefulReconnectGate buffers goAway chunks until sentence boundary or 1500ms deadline', () => {
    let now = 10000;
    const gate = UC.createGracefulReconnectGate({ maxDrainMs: 1500, now: () => now });
    eq(gate.isArmed(), false);
    eq(gate.enqueueChunk('unarmed'), false);

    gate.onGoAway(now);
    eq(gate.isArmed(), true);
    eq(gate.enqueueChunk('chunk-1'), true);
    eq(gate.shouldSwapNow(false, now + 500), false, 'mid-sentence before deadline must wait');
    eq(gate.shouldSwapNow(true, now + 500), true, 'clean sentence boundary triggers immediate swap');

    gate.beginSwap();
    eq(gate.enqueueChunk('chunk-2'), true);
    const drained = gate.completeSwap();
    deepEq(drained, ['chunk-1', 'chunk-2'], 'zero chunks dropped across swap');
    eq(gate.isArmed(), false);

    // Deadline fallback when no sentence boundary arrives
    gate.onGoAway(20000);
    gate.enqueueChunk('long-run-1');
    eq(gate.shouldSwapNow(false, 21499), false);
    eq(gate.shouldSwapNow(false, 21500), true, '1500ms deadline forces graceful swap');
    deepEq(gate.completeSwap(), ['long-run-1']);
  });

  test('sanitizeUpstreamError scrubs keys, Bearer tokens, and query strings (China-gate clean)', () => {
    const fakeGoogleKey = ['AIza', 'SySecretKey123456789'].join('');
    const fakeSkKey = ['sk-or', '-v1-secret987654321'].join('');
    const fakeGrant = ['bmg_', 'grant12345'].join('');
    const raw = `POST https://relay.example.com/v1/chat?key=${fakeGoogleKey} failed: Authorization Bearer ${fakeSkKey} and token ${fakeGrant}`;
    const stripped = UC.sanitizeUpstreamError(raw);
    ok(!stripped.includes('AIzaSy'), 'AIza leaked');
    ok(!stripped.includes('sk-or-v1'), 'sk key leaked');
    ok(!stripped.includes('bmg_grant12345'), 'bmg token leaked');
    ok(!stripped.includes('relay.example.com'), 'URL leaked when stripUrls=true');

    const keepHost = UC.sanitizeUpstreamError(raw, { stripUrls: false });
    ok(keepHost.includes('https://relay.example.com/v1/chat?[redacted]'), 'host preserved without query');
    ok(!keepHost.includes('AIzaSy'), 'query key leaked');
    ok(!keepHost.includes('sk-or-v1'), 'Bearer key leaked');

    // Must remain 100% clean for China compliance gate
    const src = fs.readFileSync(path.join(ROOT, 'extension', 'content', 'upstream-cooldown.js'), 'utf8');
    deepEq(ChinaGate.scan([{ name: 'extension/content/upstream-cooldown.js', text: src }]), []);
  });

  test('OpenAI 2027-01-06 / 2027-01-20 / 2027-02-26 deprecation audit invariants hold', () => {
    const grantModels = require(path.join(ROOT, 'build', 'grant-models.config.js'));
    const tts = require(path.join(ROOT, 'build', 'tts.config.js'));
    const stt = require(path.join(ROOT, 'build', 'stt.config.js'));
    const deprecatedRe = /\b(tts-1|tts-1-hd|gpt-4o-mini-tts|gpt-audio-mini|whisper-1|gpt-4o-transcribe|gpt-4o-mini-transcribe)\b/i;

    // Hosted grant models must have ZERO deprecated OpenAI audio models
    for (const [k, v] of Object.entries(grantModels)) {
      ok(!deprecatedRe.test(String(v)), `grant-models.${k} uses deprecated model: ${v}`);
    }
    // China flavor TTS/STT must have ZERO deprecated OpenAI audio models
    for (const e of [...tts, ...stt].filter((x) => (x.flavors || []).includes('china'))) {
      ok(!deprecatedRe.test(String(e.defaultModel || '')), `China entry ${e.id} uses deprecated model`);
    }
    // Audit doc exists and names all 4 impacted global BYOK entries + shutdown dates
    const auditDoc = fs.readFileSync(path.join(ROOT, 'docs', 'openai-audio-deprecation-audit.md'), 'utf8');
    for (const token of ['2027-01-06', '2027-01-20', '2027-02-26', 'openai_speech', 'openrouter_audio', 'openai_transcribe', 'openrouter_transcribe']) {
      ok(auditDoc.includes(token), `audit doc missing ${token}`);
    }
  });
});
