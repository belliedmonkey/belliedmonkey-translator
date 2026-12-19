---
name: verify-learn-sync
description: Formally verify BelliedMonkey Translator's multi-device learning sync, watermark, user-delete, eviction, and compaction protocol using TLA+ (TLC) and real-code replay. Use whenever changing extension/learn/sync.js, extension/learn/chunk.js, extension/learn/store.js, extension/content/learn-model.js, or supabase/schema.sql (bt_chunks).
---

# Verify Learning Sync (Formal Verification)

This skill checks the lockless multi-device learning-sync protocol in TLA+ (`formal/learn-sync/LearnSync.tla`) and verifies concrete scenarios directly against the real JavaScript modules (`formal/learn-sync/replay-findings.js`).

Use this whenever a change touches sync push/pull watermarks, chunk replay, user deletes, eviction tombstones, compaction, or the `bt_chunks` schema.

## Coverage Record & Sync Commit

- **Last confirmed sync commit:** `3f4ea841b7af58bbdef21d440e1bdee489611f1d` (`BEL-406` Item 3 — 50 MB bounded `kind='reviews'` progress-only sync lane, `p` patch rows, dual push watermark `syncPushedAt` + `syncProgressPushedAt`, and 6th invariant `ProgressSyncsWhenFull`)
- **Covered files and functions:**
  - `extension/learn/sync.js` — `push`, `pushProgressOnly`, `packProgressChunks`, `pull`, `sync`, `compact`, `insert`
  - `extension/learn/chunk.js` — `build`, `buildProgress`, `replay`, `canRead`, `encOf`
  - `extension/learn/store.js` — `mergeBatch`, `applyProgress`, `applyDels`, `deleteItems`, `evictIfNeeded`, `recordReview`
  - `extension/content/learn-model.js` — `touchedAt`, `progressTouchedAt`, `mergeItem`, `mergeProgress`
  - `supabase/schema.sql` — `public.bt_chunks` (append-only server-assigned `seq`, no `UPDATE` policy) and `bt_enforce_quota` (50 MB content cap + bounded `kind='reviews'` `<= 64 KB`/chunk, `<= 55 MB` ceiling)

Check whether your change touches covered code before starting:

```bash
git diff 3f4ea841b7af58bbdef21d440e1bdee489611f1d..HEAD -- \
  extension/learn/sync.js \
  extension/learn/chunk.js \
  extension/learn/store.js \
  extension/content/learn-model.js \
  supabase/schema.sql
```

If that diff is non-empty, inspect every changed function against `formal/learn-sync/LearnSync.tla` before trusting a pass. **Move the sync commit forward only after you confirm that `LearnSync.tla` accurately describes the code at the new commit.**

## Properties Checked (All 6 + `NoDeadlock` Passing)

All 6 invariants and deadlock freedom hold exhaustively across all **537,751 distinct states** (`2,689,105` generated, depth 27) in `LearnSync.cfg` AND all **111,760 distinct states** (`551,780` generated, depth 21) in the 2-card mixed-quota config `LearnSyncQuotaMixed.cfg`, and pass on the real JS modules (`replay-findings.js`):

1. **`NoCompactionDataLoss`** — Compaction (`LearnSync.compact`) never erases a pushed, non-deleted card update from `bt_chunks` (guarded by `syncCursor >= highWater`, `!items.length`, and `!hasEverEvicted()`).
   - *User harm if broken:* Permanent loss of cards/progress across every device in the account.
2. **`NoPushWatermarkStranding`** — Advancing `syncPushedAt` (`Math.max(since, at > 0 ? at - 1 : 0)`) never strands an unpushed local card update or review written in the same millisecond behind the strict `>` watermark.
   - *User harm if broken:* Local study progress silently never uploads and devices permanently diverge.
3. **`NoDeletedReviewResurrection`** — Once a user deletes a card (`deleteItems` / `applyDels`), replaying an older chunk never puts its deleted review rows back into `reviews` (`LearnChunk.replay` filters `bundle.reviews` via `userDels`, and `LearnStore.applyDels` clears orphan reviews of evicted cards).
   - *User harm if broken:* Deleted privacy-sensitive history quietly comes back and inflates review counts.
4. **`NoUnreadableSkip`** — Encountering a chunk with an unsupported encryption envelope (`!LearnChunk.canRead`) never advances `syncCursor` past it, and `sync()` does not push on top of it.
   - *User harm if broken:* Upgrading later can never recover the skipped material.
5. **`NoEchoAfterSync`** — A card version received solely via `pull` (including `p` progress patches) is never re-uploaded on a subsequent `push` (BAN-34).
   - *User harm if broken:* Two devices ping-pong the entire corpus back into the 50 MB quota until uploads block.
6. **`ProgressSyncsWhenFull`** — At the 50 MB hard quota (`quotaFull`), progress patches (`p`), synced-card reviews (`r`), and deletes (`d`) still sync via the bounded `kind = 'reviews'` lane without resurrecting absent/deleted cards, without leaking unsynced-card reviews, and without advancing `syncPushedAt` over held unsynced cards (AGENTS.md Rule 7).
   - *User harm if broken:* Users at 50 MB either lose cross-device review progress or silently drop newly captured cards.

## How to Run

### 1. Fast one-command check (~5 s)

```bash
bash formal/learn-sync/check.sh
```

To run only the real-code Node replay against `extension/learn/*.js`:

```bash
bash formal/learn-sync/check.sh --replay
```

*(Requires Java 11+ and pinned `tla2tools.jar` v1.7.4 at `$HOME/.cache/tlaplus/tla2tools-1.7.4.jar` or `$TLA2TOOLS`; `check.sh` prints the exact one-line download command and verifies the SHA-256 checksum.)*

### 2. Read every TLA+ result with `/statechart`

Always interpret `formal/learn-sync/LearnSync.tla` results (using `formal/learn-sync/LearnSync.cfg` and `formal/learn-sync/LearnSync.view.mjs`) through the pstack **`/statechart`** skill. `/statechart` shows each invariant violation as its shortest path in plain words, and draws a state chart when a bounded model passes within the chart budget.

## Telling a Real Bug from a Modeling Error

1. **Never weaken an invariant to make TLC pass.**
2. When TLC reports a counterexample, read the exact step sequence with `/statechart` and replay each step 1-to-1 against the real JS modules in `formal/learn-sync/replay-findings.js` (or a scratch Node script using `test/harness.js`).
3. **If the real code reproduces the violation**, it is a real bug — report it with the step-by-step trace in the code's words.
4. **If the real code does NOT reproduce the violation**, treat the TLA+ model as wrong: compare the failing action in `LearnSync.tla` line-by-line against the JS/SQL source, fix the modeling discrepancy, and rerun.

## Updating the Verification After an Intended Code Change

1. Edit `formal/learn-sync/LearnSync.tla` so every modified action matches the new JS/SQL code at the exact `await` / transaction boundaries.
2. Run `bash formal/learn-sync/check.sh` and inspect the output with `/statechart`.
3. Verify any newly guarded property is **able to fail** by temporarily reverting or mutating the guard and watching TLC catch it.
4. Update the **Last confirmed sync commit** in this `SKILL.md` only after confirming the model describes the new `HEAD`.

## Scope, Bounds, and What Is Left Out

- **Model bounds (`LearnSync.cfg`):** `2` symmetric devices (`D1, D2`), `1` card (`c1`), `2` wall-clock ticks (`MaxTime = 2`), up to `2` pushed or future-encrypted chunks (`CompactAt = 2`, modeling `COMPACT_AT = 40`) plus `1` compaction snapshot (`MaxSeq = 3`), reviews at `t = 1`, eviction on at most `1` device at `t = 1`, user deletes on locally present cards at `t = 2`, at most `1` in-flight push at a time.
- **What is NOT modeled here:**
  - `LearnSync.ownerGate()`, `LearnAuth.bindCorpus()`, `takeRehome()` (multi-account switching / backend rehoming)
  - `learnRules` LWW synchronization (`g` rows) and multi-chunk `PUSH_BATCH` (200-card) partial-batch failures
  - `401` token refresh retries (`LearnSync.call`) and `autoSync()` throttle / `inflight` deduplication
  - Real IndexedDB transaction durability, browser crash mid-transaction, and `CompressionStream` wire encoding
  - Bugs requiring ≥ 3 devices, ≥ 2 distinct cards simultaneously, or ≥ 3 wall-clock ticks
