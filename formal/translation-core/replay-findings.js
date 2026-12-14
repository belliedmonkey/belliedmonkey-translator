// Replay all 3 TLC counterexamples and 2 passing guards directly against the REAL
// extension/content/translation-core.js module.
//
// Run: node formal/translation-core/replay-findings.js

const path = require('path');
const assert = require('assert');
const ROOT = path.join(__dirname, '..', '..');
const { loadModule } = require(path.join(ROOT, 'test/harness'));

function loadCore() {
  return loadModule('translation-core.js', {
    window: {},
    setTimeout,
    clearTimeout,
    Date,
  }).TranslationCore;
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function deferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

async function main() {
  const TC = loadCore();

  // ── 1. NoStaleTranslationAfterReset (3 steps) ──
  {
    const req1 = deferred();
    const req2 = deferred();
    let targetLang = 'zh-CN';
    let calls = 0;
    const eng = TC.createEngine({
      targetLang: () => targetLang,
      translate: () => (++calls === 1 ? req1.promise : req2.promise),
      window: { MAX_PER_TICK: 6, MAX_RETRIES: 2, RETRY_GAP_MS: 20, STALL_MS: 5000, TIMEOUT_STREAK_MAX: 2 },
    });
    const units = [{ text: 'Hello world' }];
    eng.setUnits(units);

    eng.pump();
    assert.strictEqual(calls, 1);
    targetLang = 'ja';
    eng.reset();
    req1.resolve('旧中文译文');
    await wait(10);

    assert.strictEqual(units[0].tr, '', 'stale pre-reset translation must not overwrite new epoch');
    console.log('[1] NoStaleTranslationAfterReset: PASS', { targetLangNow: targetLang, displayedTr: units[0].tr });
  }

  // ── 2. NoStaleHaltAfterRecovery (3 steps) ──
  {
    const req1 = deferred();
    const req2 = deferred();
    let calls = 0;
    const eng = TC.createEngine({
      translate: () => (++calls === 1 ? req1.promise : req2.promise),
      window: { MAX_PER_TICK: 6, MAX_RETRIES: 2, RETRY_GAP_MS: 20, STALL_MS: 5000, TIMEOUT_STREAK_MAX: 2 },
    });
    const units = [{ text: 'Hello world' }];
    eng.setUnits(units);

    eng.pump();
    eng.reset();
    assert.strictEqual(eng.halted, false);
    const oldErr = new Error('exhausted');
    oldErr.code = 'credit_exhausted';
    req1.reject(oldErr);
    await wait(10);

    assert.strictEqual(eng.halted, false, 'stale pre-reset rejection must not re-halt new epoch');
    console.log('[2] NoStaleHaltAfterRecovery: PASS', { halted: eng.halted, haltCode: eng.haltCode });
  }

  // ── 3. NoDuplicateInflightInSameEpoch (6 steps) ──
  {
    const req1 = deferred();
    const req2 = deferred();
    const req3 = deferred();
    const reqs = [req1, req2, req3];
    let calls = 0;
    let epoch2Calls = 0;
    let inEpoch2 = false;
    const eng = TC.createEngine({
      translate: () => {
        if (inEpoch2) epoch2Calls++;
        return reqs[calls++].promise;
      },
      window: { MAX_PER_TICK: 6, MAX_RETRIES: 2, RETRY_GAP_MS: 40, STALL_MS: 5000, TIMEOUT_STREAK_MAX: 2 },
    });
    const units = [{ text: 'Hello world' }];
    eng.setUnits(units);

    eng.pump();
    req1.resolve('旧译文');
    await wait(5);
    inEpoch2 = true;
    eng.reset();
    eng.pump();
    assert.strictEqual(epoch2Calls, 1);
    await wait(55);
    eng.pump();

    assert.strictEqual(epoch2Calls, 1, 'stale RETRY_GAP_MS timer must not allow duplicate in-flight request');
    console.log('[3] NoDuplicateInflightInSameEpoch: PASS', { epoch2ConcurrentCalls: epoch2Calls });
    req2.resolve('訳文2');
    await wait(55);
  }

  // ── 4. NoSilentDropAfterRequest (UX-12) ──
  {
    const eng = TC.createEngine({
      translate: async () => '',
      window: { MAX_PER_TICK: 6, MAX_RETRIES: 2, RETRY_GAP_MS: 5, STALL_MS: 5000, TIMEOUT_STREAK_MAX: 2 },
    });
    const units = [{ text: 'Empty response must show error, never silent nothing' }];
    eng.setUnits(units);
    eng.pump();
    await wait(15);
    const st = eng.stateOf(units[0]);
    assert.strictEqual(st.state, 'error', 'empty translation after request must enter error state (UX-12)');
    assert.strictEqual(st.translation, '');
    console.log('[4] NoSilentDropAfterRequest (UX-12): PASS', st);
  }

  // ── 5. TimeoutHaltMatchesStreak (stalled/http never trip timeout halt) ──
  {
    const eng = TC.createEngine({
      translate: () => new Promise(() => {}),
      window: { MAX_PER_TICK: 1, MAX_RETRIES: 1, RETRY_GAP_MS: 5, STALL_MS: 20, TIMEOUT_STREAK_MAX: 2 },
    });
    const units = [{ text: 'first' }, { text: 'second' }];
    eng.setUnits(units);
    eng.pump();
    await wait(35);
    eng.pump();
    await wait(35);
    assert.strictEqual(units[0]._err, true);
    assert.strictEqual(units[1]._err, true);
    assert.strictEqual(eng.halted, false, '120s stalled watchdog must never trip timeout-streak halt');
    console.log('[5] TimeoutHaltMatchesStreak: PASS', { halted: eng.halted, haltCode: eng.haltCode });
  }

  // ── 6. SingleRetryOwner (2-A): WINDOW.MAX_RETRIES === 2 & Retry-After bounded retry ──
  {
    assert.strictEqual(TC.WINDOW.MAX_RETRIES, 2, 'WINDOW.MAX_RETRIES must be 2 (Single Retry Owner)');
    let attempts = 0;
    const eng = TC.createEngine({
      translate: async () => {
        attempts++;
        const e = new Error('502 Bad Gateway');
        e.status = 502;
        e.retryAfter = 15;
        throw e;
      },
      window: { MAX_PER_TICK: 6, RETRY_GAP_MS: 5, STALL_MS: 5000 },
    });
    const units = [{ text: 'Single retry owner check' }];
    eng.setUnits(units);
    eng.pump();
    await wait(5);
    assert.strictEqual(attempts, 1, 'attempt 1 sent');
    assert.strictEqual(units[0]._err, undefined, 'not errored yet after attempt 1');
    await wait(25);
    eng.pump();
    await wait(15);
    assert.strictEqual(attempts, 2, 'attempt 2 sent after Retry-After cooldown');
    assert.strictEqual(units[0]._err, true, 'unit settles to error right after MAX_RETRIES=2');
    console.log('[6] SingleRetryOwner (WINDOW.MAX_RETRIES=2 + Retry-After): PASS', { attempts, err: units[0]._err });
  }

  console.log('\nAll 6 real-code TranslationCore invariants PASS.');
}

main().catch((e) => { console.error(e); process.exit(1); });
