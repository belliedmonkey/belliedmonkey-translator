# BEL-403 & BEL-404 Before-vs-After Verification Report (ASCII Straight-Quote Split Repair + FSRS Ease-Hell & Backlog-Throttling Fixes)

- **Date**: 2026-12-16
- **Linear**: `BEL-403`, `BEL-404` (follow-ups from Wave 1 `BM-Learn L1` / `BEL-398` @ `2bdc99f0`)
- **Provenance**: `self-measured` · **Tracks**: `Track-P` (`L1.1`, `n=64` frozen CC0-1.0 dataset), `Track-S` (`L1.4`, 3 × 180-day seeded profiles)
- **Total Spend**: **`$0.00` USD** (`$0.00` BYOK, `$0.00` free credit — 100% deterministic offline code + real Chrome `test:learn`)
- **Human Review Anchors**: `humanAuditCount = 0` (`semanticHumanReview = 0` — deterministic split, reconciliation, scheduler simulation, and Chrome DOM/IDB gates only; Wave 1 live `L1.2`/`L1.3` ledger in `bench/results/learn-v1.json` preserved intact as baseline)
- **Artifacts**:
  - Wave 1 Baseline Ledger (`BEL-398`): [`bench/results/learn-v1.json`](../../../../bench/results/learn-v1.json)
  - Post-Fix Offline Benchmark Output: [`after-offline.json`](after-offline.json)
  - Regression Suite: [`test/bel403-bel404-learn-fixes.test.js`](../../../../test/bel403-bel404-learn-fixes.test.js)

---

## 1. BEL-403 — ASCII Straight-Quote Split Corruption (`extension/content/learn-model.js`)

### Root Cause
`OPENERS = /[“‘『「《〈(\[«‹（【"]+$/u` treated symmetric ASCII straight quote `"` as an unconditional tail opener. When `Intl.Segmenter` split after an embedded straight-quoted question/exclamation (`"why did the cache miss?" when latency spikes.`, `"Hold the line!" shouted the captain.`), Rule ③ detached the closing `"` onto the next segment (`'"when latency spikes.'`, `'"shouted the captain.'`), breaking Rule ②b lowercase-continuation merging and corrupting **4/4** ASCII-quoted pairs (`al-quote-05`..`08`) as well as adjacent quoted sentences (`He said, "Hello." "How are you?"` → `""How are you?"`).

Fixing straight-quote detachment also exposed a latent equal-count collision on `al-mis-03` (`He asked "ready?" before leaving. The train arrived early. Everyone boarded quickly.` vs. ZH over-splitting `？”然后` while merging S2+S3 into 1 → accidental `3 === 3` fast-path misalignment) and a narrow 4% `mergeDominates` ratio tie on `al-quote-05` (`1.153` vs. `1.105` on the 5-char continuation `这个问题。`).

### Shipped Changes
- Restricted `OPENERS` to unambiguous openers only (`[“‘『「《〈(\[«‹（【]+$`) and added `tailOpener(raw, s, priorOpen)` tracking cumulative `"` parity across committed segments: a single trailing `"` moves forward only when preceded by an unambiguous opener/whitespace or when it opens an unclosed quote (`open && (!hasTrailWs || segOdd)`), leaving closing `?"`/`!"`/`."` quotes intact while preserving genuine attached openers (`He slept."I...`, `他睡了。"我...`, `He said "Wait.""Why?"`, `He slept.("Hi")`).
- Added `hasInternalQuoteTerm(tail, counterpart)` and an equal-count collision guard in `splitPair`: when both sides match counts (`a.length === b.length >= 2`) yet one side ends at a `SOFT_MERGE_TAIL` while its paired counterpart continues internally past that quote, `splitPair` refuses the collision and returns `whole` (`al-mis-03` safe fallback preserved at `100%`).
- Permitted a bounded ratio tie (`mine <= 1.25 && mine <= bestAlt * 1.1`) in `mergeDominates` only when `hasInternalQuoteTerm` confirms internal quote continuation (`al-quote-05` splits cleanly 2:2 while all 5 reviewer poison cases remain rejected).

### Before vs. After (`BM-Learn L1.1`, `learn-public-v1.json`, `n = 64`)

| Metric | Before (`BEL-398` @ `2bdc99f0`) | After (`BEL-403`) | Delta |
|---|---:|---:|---|
| Exact Split / Keep-Whole (`n=64`) | `57 / 64` (`89.06%`) | **`61 / 64` (`95.31%`)** | **`+4` (`+6.25 pp`)** |
| Corrupted Splits (`n=64`) | `4 / 64` (`6.25%`) | **`0 / 64` (`0.00%`)** | **`-4` (`-100%`)** |
| `embedded_quoted_question` (4 curly + 4 ASCII `"`) | `4 / 8` exact (`4` corrupt) | **`8 / 8` exact (`0` corrupt)** | **4/4 ASCII fixed** |
| Safe Fallback (`keep_whole`) | `3 / 64` (`4.69%`) | `3 / 64` (`4.69%`) | Unchanged (`Prof.`, `e.g.`, `[.[aa]`) |
| `mismatched_safe_fallback` Specificity | `6 / 6` (`100%`) | **`6 / 6` (`100%`)** | `al-mis-03` guarded |
| `oversized_over_10k` (<50 ms) | `2 / 2` (`0.152 ms`) | **`2 / 2`** | Preserved |
| `BAN-30` Byte-Identical Sink Invariance | `true` (`0` leaks) | **`true` (`0` leaks)** | Preserved |

---

## 2. BEL-404 — FSRS Ease-Hell & 180-Day Backlog Avalanche (`extension/content/learn-scheduler.js`)

### Root Cause
1. **Sub-day stability trap + Ease-Hell**: `S_MIN = 0.02 d` (~29 min) allowed 3 consecutive daily lapses to crash stability to `0.02 d` (next-day `R = 0.0052`) and ratchet difficulty to `d = 9.2` (`DELTA_D = [1.2, 0.35, 0, -0.5]`). With `DELTA_D[2] === 0`, `Good` never lowered `d`, requiring **16 consecutive `Good` reviews** to recover `s >= 1.0 d`.
2. **Unthrottled new-card injection**: `buildDeck()` unconditionally injected `MIX.fresh = 20%` new cards even under heavy overdue backlogs, snowballing 180-day peaks to `1,425` (Light), `6,401` (Heavy), and `1,307` (7d-lapse, unrecovered) with `0` graduated `known` cards across all three profiles.

### Shipped Changes (`extension/content/learn-scheduler.js` + `docs/learning-design.md` §5)
- Raised `S_MIN` from `0.02` → **`0.15` days** (matching `S0[0]`, ~3.6 h) so repeated lapses cannot collapse next-day recall probability toward zero.
- Updated `DELTA_D` from `[1.2, 0.35, 0, -0.5]` → **`[1.0, 0.3, -0.15, -0.5]`** so `Good` reviews gradually ease difficulty out of ease-hell.
- Added continuous relearning graduation floor `RELEARN_BASE = 0.45`: passing recalls (`g >= 1`) grow from `base = max(prev.s, S0[g] * RELEARN_BASE)` instead of multiplying from sub-day micro-stabilities, preserving grade monotonicity, difficulty ordering, late-review bonus, and continuity across `s = 1.0`.
- Added backlog-aware fresh-card throttling (`BACKLOG_THROTTLE_MULT = 2`) in `buildDeck()`: leaves normal-load sessions (`learning.length <= deckSize`) 100% unchanged, tapers `nFresh` linearly across `deckSize..2*deckSize`, and pauses new cards (`nFresh = 0`) at `>= 2*deckSize` overdue so sessions clear overdue debt first.

### Before vs. After (`BM-Learn L1.4`, 180-Day Seeded Simulation)

| Metric | Before (`BEL-398` @ `2bdc99f0`) | After (`BEL-404`) | Delta |
|---|---:|---:|---|
| **Ease-Hell Probe** (`3` daily lapses → `s`) | `0.02 d` (29 min) | **`0.15 d`** (3.6 h) | **`7.5×`** floor |
| Ease-Hell `d` after 3 lapses | `9.2` | **`8.8`** | `-0.4` |
| Ease-Hell next-day `R` | `0.0052` | **`0.4954`** | **`95×`** |
| **Consecutive `Good` reps to `s >= 1.0 d`** | **`16`** | **`2`** *(≤ 3 even at `d=10`)* | **`-87.5%`** |
| **Light (`10/day`, `deck=20`) 90d / 180d Peak Due** | `705` / **`1,425`** | **`54` / `67`** | **`-92.3%` / `-95.3%`** |
| Light 180d End Due · Known · Mean `s` | `1,433` · `0` · `1.77 d` | **`54` · `8` · `57.69 d`** | **`32.6×` mean `s`** |
| **Heavy (`50/day`, `deck=60`) 90d / 180d Peak Due** | `3,171` / **`6,401`** | **`168` / `189`** | **`-94.7%` / `-97.0%`** |
| Heavy 180d End Due · Known · Mean `s` | `6,440` · `0` · `1.63 d` | **`171` · `80` · `57.18 d`** | **`35.1×` mean `s`** |
| **7d-Lapse (`15/day`, `deck=20`) 90d / 180d Peak Due** | `649` / **`1,307`** | **`141` / `179`** | **`-78.3%` / `-86.3%`** |
| **7d-Lapse Recovery Days** | `null` *(Unrecovered)* | **`7 days`** | **Recovers in 7d** |
| 7d-Lapse 180d End Due · Known · Mean `s` | `1,315` · `0` · `1.63 d` | **`40` · `10` · `53.42 d`** | **`32.8×` mean `s`** |
| Daily New Cap / Source-Run Violations | `0` / `0` | **`0` / `0`** | Preserved |
| UTC Rollover · `preview===apply` · Practice Asymmetry | `4/4` · `true` · `true` | **`4/4` · `true` · `true`** | Preserved |
| Read → Listen/Speak → Write Unlock | `4.39 d` → `41.18 d` | **`4.39 d` → `43.14 d`** | Deterministic |

---

## 3. Local Reproduction

```bash
node eval/bench/runners/learn.js --offline --no-chart --out docs/qa/experiments/bel403-404-learn-fixes-20261216/after-offline.json
MT_ALLOW_PLACEHOLDER_BACKEND=1 node build.js
npm run bench:validate
npm run test:learn
CI=1 npm test
```
