---
name: verify-translation-core
description: Formally verify BelliedMonkey Translator's TranslationCore engine state machine (retry, 120s stall watchdog, timeout circuit breaker, halt, reset/retry epoch isolation, tracked timers, and UX-12 no-silent-drop) using TLA+ (TLC) and real-code replay. Use whenever changing extension/content/translation-core.js or engine lifecycle callers in extension/content/subtitle-adapter.js and extension/content/content-webpage.js.
---

# Verify TranslationCore Engine (Formal Verification)

This skill checks the shared translation engine state machine in TLA+ (`formal/translation-core/TranslationCore.tla`) and verifies concrete concurrency scenarios directly against the real `extension/content/translation-core.js` module (`formal/translation-core/replay-findings.js`).

Use this whenever a change touches `createEngine` (`pump`, `stateOf`, `retry`, `reset`, `enterHalt`, `classifyFail`, epoch/`_reqSeq` guards, tracked timers, stall watchdog, `RETRY_GAP_MS` cooldown, `TIMEOUT_STREAK_MAX`, or `HALT_IMMEDIATE`) or how adapters call `engine.reset()` / `engine.retry()`.

## Coverage Record & Sync Commit

- **Last confirmed sync commit:** `6bc8974284c83c0828b75a3b52b3a8bb636fb095` (`v1.23.6` — verified `b2cc3df0` + `61d03b85` Single Retry Owner `2-A` through `HEAD`)
- **Covered files and functions:**
  - `extension/content/translation-core.js` — `createEngine` (`pump`, `stateOf`, `retry`, `reset`, `enterHalt`, `noteFail`, `classifyFail`, `epoch`/`_reqSeq` guards, tracked timers, `WINDOW.MAX_RETRIES = 2`, `Retry-After` / bounded jitter cooldown, `HALT_IMMEDIATE`)
  - `extension/content/subtitle-adapter.js` — `updateSettings` / `tick` / `acquireVia` (`engine.reset()`), retry click handler (`engine.retry()`)
  - `extension/content/content-webpage.js` — `translate` (`maxRetries: 1`), retry click handler (`engine.retry()`)
  - `extension/content/translation-api.js` — `translate` (`opts.maxRetries` passthrough; adapters pass `maxRetries: 1` so `TranslationCore` stays Single Retry Owner)

Check whether your change touches covered code before starting:

```bash
git diff 6bc8974284c83c0828b75a3b52b3a8bb636fb095..HEAD -- \
  extension/content/translation-core.js \
  extension/content/subtitle-adapter.js \
  extension/content/content-webpage.js \
  extension/content/translation-api.js
```

If that diff is non-empty, inspect every changed transition against `formal/translation-core/TranslationCore.tla` before trusting a pass. **Move the sync commit forward only after you confirm that `TranslationCore.tla` accurately describes the code at the new commit.**

## Properties Checked (All 5 TLA+ + `NoDeadlock` & 6 Real-Code Checks Passing)

All 5 invariants and deadlock freedom hold exhaustively across all **3,842 distinct states** in TLC (`TranslationCore.cfg`, < 1 s) and all **6 real-code checks** pass on the real `extension/content/translation-core.js` (`replay-findings.js`, including `[6] SingleRetryOwner` for `WINDOW.MAX_RETRIES === 2` + `Retry-After` bounded retry):

1. **`NoSilentDropAfterRequest`** *(UX-12, `translation-core.js`)* — Once `pump()` has sent a request for a unit in the current epoch, it can never silently settle into "nothing to show" (`_done = true` with empty `tr` and `_err = false`).
   - *User harm if broken:* Paragraphs silently vanish with no translation, no error text, and no retry button.
2. **`NoStaleTranslationAfterReset`** — After `reset()` (such as switching `targetLang` or toggling off/on), a stale in-flight response from an earlier reset generation never populates `it.tr` (guarded by `epoch` + per-unit `_reqSeq`).
   - *User harm if broken:* Switching target language (e.g., `zh-CN` → `ja`) displays stale Chinese text in a Japanese session.
3. **`NoStaleHaltAfterRecovery`** — After `reset()` or halt-unlocking `retry()` starts a new epoch, a stale in-flight failure from an earlier epoch never re-halts the new run.
   - *User harm if broken:* Fixing a key or switching providers immediately gets killed by an old request's `credit_exhausted`/`auth` rejection.
4. **`NoDuplicateInflightInSameEpoch`** — At most one `translate()` request per unit is in flight within the current epoch at any time (stale `RETRY_GAP_MS` timers are cancelled via tracked timer sets and guarded by `isStale()`).
   - *User harm if broken:* A stale cooldown timer clears `_fetching` mid-flight and lets `pump()` double-charge the user's API key/grant for the same sentence.
5. **`TimeoutHaltMatchesStreak`** — `haltCode = 'timeout'` only fires when `timeoutStreak >= TIMEOUT_STREAK_MAX`; neither the 120 s `stalled` watchdog nor non-timeout `http` errors can trip it.
   - *User harm if broken:* A single hung promise or transient HTTP error shuts down translation for the whole page.

## How to Run

### 1. Fast one-command check (< 2 s)

```bash
bash formal/translation-core/check.sh
```

To run only the real-code Node replay against `extension/content/translation-core.js`:

```bash
bash formal/translation-core/check.sh --replay
```

*(Requires Java 11+ and pinned `tla2tools.jar` v1.7.4 at `$HOME/.cache/tlaplus/tla2tools-1.7.4.jar` or `$TLA2TOOLS`; `check.sh` prints the exact one-line download command and verifies the SHA-256 checksum.)*

### 2. Read every TLA+ result with `/statechart`

Always interpret `formal/translation-core/TranslationCore.tla` results (using `formal/translation-core/TranslationCore.cfg` and `formal/translation-core/TranslationCore.view.mjs`) through the pstack **`/statechart`** skill. `/statechart` extracts each broken invariant's shortest path in plain words and draws a state chart when a passing model fits the chart budget.

## Telling a Real Bug from a Modeling Error

1. **Never weaken an invariant to make TLC pass.**
2. When TLC reports a counterexample, read the step sequence with `/statechart` and replay each step 1-to-1 against `extension/content/translation-core.js` in `formal/translation-core/replay-findings.js`.
3. **If the real code reproduces the violation**, it is a real bug — report it with the step-by-step trace in the code's words.
4. **If the real code does NOT reproduce the violation**, fix `TranslationCore.tla` so it matches the real JS code and rerun.

## Updating the Verification After an Intended Code Change

1. Update `formal/translation-core/TranslationCore.tla` so every action matches `createEngine` in `extension/content/translation-core.js`.
2. Run `bash formal/translation-core/check.sh` and inspect the result with `/statechart`.
3. Verify any modified guard is **able to fail** by temporarily reverting or mutating the guard and confirming TLC catches the regression.
4. Advance **Last confirmed sync commit** in this `SKILL.md` only after confirming the model matches the new `HEAD`.

## Scope, Bounds, and What Is Left Out

- **Model bounds (`TranslationCore.cfg`):** `2` symmetric active units (`u1, u2`), `MaxEpoch = 2`, `MaxRetries = 2` (exact match to `WINDOW.MAX_RETRIES = 2`, Single Retry Owner `2-A`), `TimeoutStreakMax = 2` (models `WINDOW.TIMEOUT_STREAK_MAX = 5`), `MaxReqs = 3` total `translate()` calls.
- **What is NOT modeled here:**
  - Browser language detector async wait queue (`MAX_DETECT_WAITS` / `detect()`)
  - Cross-run 400/429 `failStreak` map (`FAIL_STREAK_MAX = 3` with 10-minute decay, `noteRunFailure`) and `onFail` per-run deduplication (`failCodes`)
  - `preflight` and `retryable === false` immediate-error branches, `provider_402` UI-code mapping, exact `Retry-After`/jitter millisecond distributions (abstracted via nondeterministic `CooldownFire`), and `createSubtitleEngine` `activeAt`/`GRACE_MS`/`HOLD_MS` time-window slicing
  - DOM rendering (`content-webpage.js`, `subtitle-adapter.js`) and transport single-attempt enforcement (`maxRetries: 1`) inside `translation-api.js`
