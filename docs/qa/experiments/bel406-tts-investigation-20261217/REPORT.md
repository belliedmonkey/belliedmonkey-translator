# BEL-406 Investigation & Fix Report: QwenCloud Global TTS HTTP 400, `parseAudioSse` Guardrail, and Wave 1 Medium Follow-ups

- **Date**: 2026-12-17
- **Linear**: `BEL-406` (follow-up from `BEL-394` BM-Model M4 & `BEL-398` BM-Learn L1)
- **Provenance**: `self-measured` (live BYOK probes + deterministic TDD unit verification)
- **Dataset**: [`eval/bench/datasets/model-tts-public-v1.json`](../../../../eval/bench/datasets/model-tts-public-v1.json) (`Track-S`, 24 frozen sentences, SHA-256 `a2243b6e…`) & [`eval/bench/datasets/learn-public-v1.json`](../../../../eval/bench/datasets/learn-public-v1.json) (`Track-P`, L1.2 24 note sentences)
- **Total Live BYOK Spend**: **`$0.010324`** (DashScope/QwenCloud `$0.014/10k` list-rate est. `$0.006357` + exact OpenRouter `usage.cost` `$0.003967`; conservative upper bound at QwenCloud `$0.10/10k` list rate: **`$0.049377`**; hard cap `$0.10`; **`$0.00` free credit / `bmg_` relay**)
- **Human Audio/Semantic Audit (`semanticHumanReview` / `mosHumanReview`)**: `0` (verified HTTP status, headers, retry recovery, RIFF/WAV magic bytes, byte lengths, guard verdicts, and deterministic unit tests)
- **Scope Status**:
  - Items 5 (`.katex-html` + `FOREIGN_LETTER_FLOOR=8`) and 6 (RMS fallback VAD adaptive floor) were already fixed in `BEL-431` (PR `#840`) and `BEL-408` (PR `#836`).
  - **Items 1 & 2**: Root-caused, fixed with TDD, and live-verified Before vs. After in this commit.
  - **Items 3 & 4**: Root-caused and audited with concrete cross-repo / product recommendations (intentionally held for governance / human sign-off per `AGENTS.md` cross-repo deploy order and default-model rules).

---

## 1. Item 1 (FIXED) — QwenCloud Global `qwen3-tts-flash` Intermittent 45.8% HTTP 400 (`Invalid voice specified`)

### Root Cause (Proven Live via Controlled Experiments A / B / C)

Across **124 raw live HTTP calls** on 2026-12-17 (`84` diagnostic calls in Experiments A–C + `40` raw calls during 24-item live verification) plus `24` calls in `BEL-394` on 2026-12-16 (`148` total calls), **`maas.qwencloudapi.com`** (and `dashscope-intl.aliyuncs.com`) intermittently returned:

```json
{"code":"InvalidParameter","message":"Invalid voice specified, the requested voice does not exist or is not licensed for use—please select a supported voice."}
```

on **69/148 (`46.6%`)** of completely valid requests (`50.0%` in diagnostic Experiments A–C: `42/84`), while returning `HTTP 200` with valid 24 kHz WAV on `dashscope-result-sgp.oss-ap-southeast-1.aliyuncs.com` for the **exact same payload and voice** on adjacent calls.

All client-side payload hypotheses were falsified experimentally:

| Experiment | Configuration | Endpoint | OK / Att | HTTP 400 Rate | Finding |
|---|---|---|---:|---:|---|
| **A (Repro)** | Exact prod `speech-dashscope` `{model, input:{text, voice}}`, 4 voices (`Jennifer`, `Cherry`, `Ono Anna`, `Sohee`) × 4 rounds | `maas.qwencloudapi.com` | **8/16** | **50.0%** | Every voice both succeeded and failed on identical payloads |
| **B1a (`Auto`)** | Added `input.language_type: "Auto"` (2 rounds × 4 voices) | `maas.qwencloudapi.com` | **4/8** | **50.0%** | `language_type: "Auto"` does NOT prevent HTTP 400 |
| **B1b (Explicit)** | Added explicit `"English"`/`"Chinese"`/`"Japanese"`/`"Korean"` (2 rounds × 4 voices) | `maas.qwencloudapi.com` | **2/8** | **75.0%** | Explicit `language_type` does NOT prevent HTTP 400 |
| **B2 (SSE Header)** | Added `X-DashScope-SSE: enable` + `language_type: "Auto"` (hosted `bt-relay` shape) | `maas.qwencloudapi.com` | **2/8** | **75.0%** | **Hosted `bt-relay` path hits the exact same upstream HTTP 400** (`event:error` / `:HTTP_STATUS/400`) |
| **B3 (Voices/Case)** | Lowercase (`jennifer`, `cherry`) + legacy/alt (`Chelsie`, `Ethan`, `Serena`, `Ryan`, `Aiden`) | `maas.qwencloudapi.com` | **7/10** | **30.0%** | Not voice- or case-specific (`Chelsie` returned 200 then 400; lowercase `cherry` returned 200) |
| **B4 (1.5s Delay)** | 1,500 ms inter-request delay (4 voices) | `maas.qwencloudapi.com` | 4/4 | 0.0% | Within random binomial spread (`0.5^4 = 6.25%`); retries in Exp C with 250–1000 ms recovered on next call |
| **B5 (Intl Host)** | Same `key_chat_qwencloud_global` against `dashscope-intl.aliyuncs.com` (`Cherry`) | `dashscope-intl.aliyuncs.com` | **0/1** | **100%** | Shares the exact Singapore `istio-envoy` gateway & same broken shard |
| **B5 (CN Control)** | `key_chat_qwen_china` on same 4 items/voices | `dashscope.aliyuncs.com` | **4/4** | **0.0%** | Beijing (`oss-cn-beijing`) is 100% healthy (`28/28` across 2 days) |
| **C (Retry Probe)** | Immediate retry on HTTP 400 `Invalid voice specified` (up to 3 retries, 250/500/1000 ms) | `maas.qwencloudapi.com` | **1st: 8/16 → ≤2: 12/16 → ≤3: 15/16 → ≤4: 15/16** | `50.0% → 6.25%` | Exact binomial `1 - 0.5^k` recovery (`#4 Sohee` hit 4 consecutive 400s = `6.25%`, motivating 5 retries) |

**Diagnosis**: Both `maas.qwencloudapi.com` and `dashscope-intl.aliyuncs.com` terminate at `server: istio-envoy` (`x-dashscope-call-gateway: true`) in Singapore (`ap-southeast-1`). Per-request Envoy load-balancing routes ~50% of calls to upstream `qwen3-tts-flash` backend replica(s) whose voice registry/licensing check fails before synthesis (`x-envoy-upstream-service-time: 165–625 ms`, `$0` billed). Re-issuing the identical HTTP request lands on a healthy replica with independent `p ≈ 0.50–0.60` probability per attempt.

### Shipped Surgical Fix (`extension/learn/tts.js`)

Added bounded immediate retry strictly scoped to `speech-dashscope` transient voice-400 rejections in `LearnTTS.fetchAudio`:
- **Strict scope**: Fires ONLY when `fmt === 'speech-dashscope'`, `resp.status === 400`, `!gcode` (never retries grant errors), the resolved voice is valid in the engine registry (or free-form when `e.voices` is null), and the response body matches `InvalidParameter` + `/invalid voice specified/i`.
- **Zero leakage**: Never retries `401 / 402 / 403 / 404 / 429 / 5xx`, non-voice `400`s, `speech-compat`, or `speech-audio-chat`.
- **Bounded budget**: Up to `dashscopeVoiceRetries: 5` retries (`6` total attempts; theoretical `1 - 0.49^6 = 98.6%` recovery) with short jittered linear backoff (`120 ms × (attempt + 1) + 0..40 ms`), all bounded under the single existing `RequestShape.timeoutMs()` deadline so hang protection (`20s` default) is strictly preserved.
- **No voice mutation**: Retries the exact same voice so language fidelity (`BEL-370`) never silently degrades to Mandarin `Cherry`.

### Before vs. After Live Proof (`maas.qwencloudapi.com`, All 24 Track-S Items, 2026-12-17)

Running all 24 `Track-S` items (`Jennifer`, `Cherry`, `Ono Anna`, `Sohee`, `Emilien`, `Lenn`, `Sonrisa`) end-to-end through production `LearnTTS.getAudio()` (including HTTPS OSS WAV download & `sniffAudioType`):

| Metric | Before (`BEL-394` 2026-12-16) | Live Raw 1st Attempt (2026-12-17) | **After Fix (`LearnTTS.getAudio()`, 2026-12-17)** |
|---|---:|---:|---:|
| End-to-End Success Rate | `13/24` (`54.17%`) | `13/24` (`54.17%`) | **`24/24` (`100.00%`)** |
| Failure Rate (HTTP 400) | `11/24` (`45.83%`) | `11/24` (`45.83%`) | **`0/24` (`0.00%`)** |
| Raw API Attempts / HTTP 400s | `24` / `11` (`45.8%`) | `24` / `11` (`45.8%`) | `40` / `16` (`40.0%`; `13` on att 1, `6` on att 2, `5` on att 3) |
| Valid `RIFF` WAV Output | `13/24` | — | **`24/24`** (`199,724–656,684 B`, all `audio/wav`) |
| Total Wall Clock (API + Retry + OSS WAV) | P50 `2,136 ms` *(13 ok only)* | — | P50 **`2,800 ms`**, P90 `3,358 ms`, Max `3,893 ms` |
| Billed Chars / Cost (`$0.014`–`$0.10/10k`) | — | — | `2,325` chars (`$0.003255` list / `<= $0.023250` upper; `$0.00` free credit) |

### Hosted Relay Companion Note (`BEL-235` Remains Frozen)
Inspection of the hosted `bt-relay` QwenCloud TTS branch confirms it sends `X-DashScope-SSE: enable` + `language_type: "Auto"` to `maas.qwencloudapi.com` with **zero retry** on HTTP 400. Experiment B2 proved that exact SSE request shape suffers the same upstream HTTP 400 (`2/8` OK, `6/8` HTTP 400). `BEL-235` (switching `grant_speech` to QwenCloud) remains frozen; before it is ever enabled, a companion bounded retry on upstream HTTP 400 `Invalid voice specified` must be added to `bt-relay`.

---

## 2. Item 2 (FIXED) — `openai/gpt-audio-mini` `parseAudioSse` Guardrail `1/5` Escape (`tts-sc-en-01`)

### Root Cause
In `BEL-394`, `openai/gpt-audio-mini` replied to `tts-sc-en-01` (`"Excuse me, could you tell me which platform the express train leaves from?"`) with `"Of course! The express train leaves from Platform 3."` (`0.70×` length, letter bigram recall `0.58`, precision `0.85`). It escaped `BEL-388`'s `parseAudioSse` (`extension/content/request-shape.js`) for three compounding reasons:
1. No unprompted conversational opener check existed for shorter/equal-length outputs.
2. The bigram recall floor (`0.45`) was too low for full sentences (`wantLetters.length >= 20`, where genuine verbatim readings—even with heavy numeric/abbreviation expansion—score `0.92–1.00`).
3. The head/tail anchor check was gated on `gotLetters.length > wantLetters.length + 4`, completely skipping shorter or equal-length answers (`"Yes, this is..."`, `"好的，去机场的快线..."`, `"The express train leaves from Platform 3."`).

### Shipped Surgical Fix (`extension/content/request-shape.js`)
Three orthogonal additions to `parseAudioSse` (ASCII + `\uXXXX` escapes, preserving zero CJK literals for `test/no-hardcoded-copy.test.js`):
1. **Unprompted conversational opener guard (`CHAT_OPENER_RE`)**: Blocks assistant openers (`Of course`, `Sure`, `Certainly`, `Yes`, `Okay`/`OK`, `Got it`, `I'm sorry`, `Here is`, `好的`, `当然`, `没问题`, `明白了`, `抱歉`, `はい`, `もちろん`, `네`, `물론입니다`, etc., excluding `No. <digit>` abbreviations) whenever `spoken` starts with one and `rawReq` does **not**.
2. **Raised recall floor for `wantLetters.length >= 20`**: `0.45 → 0.62` (keeps `0.45` for `10..19` and `0.35` for `6..9` so short abbreviations like `"Dr. Smith"` → `"Doctor Smith"` remain untouched).
3. **Shorter/equal-length prefix-free question-turned-answer guard**: When `wantLetters.length >= 16 && ov.recall < 0.85`, flags outputs whose opening anchor is missing/shifted (`headAt < 0 || headAt > leadSlack`) AND either extra answer words appear after `tail` (`tailExtra`) OR a question (`?`/`？`) was flipped to a statement with `tail` missing.

### Before vs. After Proof (Deterministic TDD + Live OpenRouter Control)
- **Deterministic suite (`test/bel406-tts-fixes.test.js` + `test/dashscope-asr.test.js`)**:
  - Catches `BEL-394` `tts-sc-en-01` (`0.70×`), short/equal-length EN/ZH/JA/KO opener replies, and prefix-free question-turned-answer rewrites (`100%` catch).
  - **Zero false positives (`0/24` Track-S verbatim + all numeric/currency/percentage/exponent/abbreviation expansions + legitimate inputs starting with `Of course!`/`Sure,`/`OK,`/`好的，`/`当然，` + period-ending verbatim questions)**.
- **Live OpenRouter BYOK check (`openai/gpt-audio-mini`, `$0.003967` exact `usage.cost`, `$0.00` free credit)**:
  - `tts-sc-en-01` (live hallucination `"Which platform the express train leaves from? Unfortunately, I can't provide..."`): **BLOCKED (`spoken_mismatch`)**.
  - `tts-tr-chat-en-01` (live hallucination `"I'm here to help. The HTTP 404 error..."`): **BLOCKED (`spoken_mismatch`)**.
  - `tts-tr-num-en-01` (`$29.99 / $19.99 / 2026 / 33.3% / 99.95%`): **PASS (`482,444 B` WAV)**.
  - `tts-tr-num-zh-01` (`1915 / 10⁻¹² / 0.05%`): **PASS (`636,044 B` WAV)**.

---

## 3. Item 3 (AUDIT & CROSS-REPO PLAN) — 50 MB Hard Quota Blocks Progress-Only Sync (`AGENTS.md` Rule 7)

### Exact Root-Cause Diagnosis
1. **Schema (`supabase/schema.sql:24-99`, mirrored in hosted schema)**:
   - `public.bt_chunks` defines `kind text not null default 'bundle'` with `check (kind in ('bundle', 'cards', 'reviews', 'sources'))`.
   - `public.bt_enforce_quota()` sums `octet_length(blob)` across all rows for `new.user_id` and raises SQLSTATE `53100` whenever `used + octet_length(new.blob) > 50 MB` — **regardless of `new.kind`** (`'reviews'` has zero exemption).
2. **Client Sync (`extension/learn/sync.js:158-240`)**:
   - Every upload calls `insert('bundle', blob, 0)`; `kind = 'reviews'` has zero callers.
   - `sync.js` keeps a single shared watermark `syncPushedAt`; on `53100`, it preserves `syncPushedAt` (zero silent drops) and bumps `quotaBlocked`, blocking both new cards and review progress.
3. **Critical Wire-Format Discovery (`extension/learn/store.js:218-223`, `extension/learn/chunk.js:55-60, 224-239`)**:
   - Replaying `r` rows calls `LearnStore.recordReview()` (history log only) and **does NOT update `item.sched`, `item.state`, `item.starred`, or `item.skills`** on the receiving device! Scheduling progress currently travels only inside full `c` rows (with immutable `text`/`tr`/`anchor`).
   - Additionally, `LearnChunk.build([], sources, revs, ...)` filters `revs` by `cardIds` and drops all reviews when `cards` is empty.

### Ready-to-Execute Cross-Repo Fix Plan (Strict Deploy Order)
*(Not modified in this PR per cross-repo deploy-order governance and mandatory human domain-design review.)*

1. **Step 1 — Domain Design Review (`docs/learning-design.md` §8.4)**:
   - Add additive JSONL row kind `p` (`{ t: 'p', v: { id, sched, state, starred, skills, lastSeenAt } }` — progress patch for existing cards, zero text/anchor; old clients safely skip unknown `t`).
   - Specify bounded anti-abuse headroom for `kind = 'reviews'` in `bt_enforce_quota()` (so `kind = 'reviews'` cannot be abused to bypass the 50 MB file-host cap).
2. **Step 2 — Hosted DB Migration FIRST (Tokyo Supabase + China Postgres), then Mirror `supabase/schema.sql`**:
   - Update `bt_enforce_quota()`: keep 50 MB hard cap for `new.kind <> 'reviews'`; for `new.kind = 'reviews'`, allow up to `octet_length(new.blob) <= 65536` (64 KB/chunk) AND `reviews_used + octet_length(new.blob) <= 5 MB` headroom (55 MB absolute ceiling).
3. **Step 3 — Client Implementation (`chunk.js`, `store.js`, `sync.js`)**:
   - Support `t: 'p'` replay in `chunk.js` / `store.js` (merges `sched`/`state`/`starred`/`skills`/`syncedAt` onto existing local items only; never creates textless cards; honors `userDels`).
   - Add split progress watermark `syncProgressPushedAt` in `sync.js`. On `insert('bundle', ...)` SQLSTATE `53100`: keep `syncPushedAt` untouched (protecting blocked new cards), emit a compact `kind = 'reviews'` chunk containing `p` patches for already-synced cards (`it.syncedAt > 0`), unsynced `revs`, `delsDue`, and `rulesDue`, and advance ONLY `syncProgressPushedAt = Math.max(progressSince, at - 1)`.
4. **Step 4 — Formal Verification (`verify-learn-sync`)**:
   - Extend `formal/learn-sync/LearnSync.tla` with `QuotaFull`, `kind = 'reviews'` fallback, split watermarks, and a 6th invariant `ProgressSyncsWhenFull`; verify all 6 invariants + `NoDeadlock` pass TLC (`bash formal/learn-sync/check.sh`) and `replay-findings.js`.

---

## 4. Item 4 (AUDIT & RECOMMENDATION) — China AI Sentence Notes Default & `notesMatchSentence`

### Diagnosis A: `notesMatchSentence` (`extension/learn/notes.js:255-262`)
- In BM-Learn L1.2 (`144` live cards across 6 models), `notesMatchSentence` achieved **`0/36` Safari `und` wrong-side errors** (`PROMPT_VERSION = 2` holds 100%).
- Inspection of the `49/144` cards that failed strict exact-substring matching (`checkStrictSourceGrounded`) shows they are overwhelmingly **legitimate, high-value learner entries**, not hallucinations:
  - **Discontinuous collocation/grammar frames**: `"Not only ... but also ..."`, `"hold ... against"`, `"与其……不如……"`, `"どれほど〜たところで"`, `"～が追いつかない"`, `"move to do sth"`.
  - **Dictionary-form lemmas of inflected Japanese/English words**: `"信頼を懸ける"` (in `"信頼を懸けて"`), `"交渉に臨む"` (`"交渉に臨み"`), `"見通す"` (`"見通せない"`), `"levy a charge"` (`"levy a peak-hour charge"`).
- **Verdict**: Do **NOT** tighten `notesMatchSentence` to `every()` (would reject `12.5%–54.2%` of valid paid BYOK calls) and do **NOT** blindly strip non-verbatim phrase entries (would erase the exact idioms/correlative constructions learners need most). `LearnModel.clozeTargets()` (`extension/content/learn-model.js:235`) already safely skips non-verbatim targets during cloze generation. Keep `notesMatchSentence` as-is (`test/learn-notes.test.js:194-202`), and in future L1.2 benchmark revisions distinguish true translation-side contamination from benign lemmas/discontinuous frames.

### Diagnosis B: China AI Sentence Notes Default (`qwen-plus` vs. `qwen3.8-flash` / `qwen3.8-max` / `deepseek-v4-flash`)
- AI Sentence Notes (`LearnNotes.resolveConfig`, `extension/learn/notes.js:29-39`) has no separate default model; when `notesProvider === ''`, it inherits the translation engine wholesale.
- In `build/providers.config.js:119, 257-261`, China `qwen.defaultModel = 'qwen-plus'` AND **`grant.defaultModel.china` directly inherits `qwen.defaultModel`** (coupled to the China relay's `GRANT_MODELS.chat`; changing it unilaterally would cause `HTTP 403 model_not_allowed` on China free-credit requests!).
- Cross-benchmark comparison (BM-Bench M2 Translation + L1.2 AI Notes):

| Model | Provider / Key | M2 Overall | M2 `P_PAGE` | M2 `P_CORRECT` | M2 `P_SEG` | L1.2 Strict Cards | L1.2 Strict Entries | L1.2 P50 | L1.2 $/1k Cards |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|
| **`qwen-plus`** *(CN `qwen` + grant default)* | DashScope | **76.9%** | 90.7% | **47.2%** | **94.4%** | 45.8% | 89.8% | 6,637 ms | `$0.108` |
| **`qwen3.8-flash`** | DashScope *(same key)* | 75.0% | **96.3%** | 44.4% | 72.2% | 58.3% | 90.9% | 2,701 ms | **`$0.040`** |
| **`qwen3.8-max`** | DashScope *(same key)* | 75.9% | **96.3%** | **47.2%** | 72.2% | **87.5%** | **98.0%** | 5,314 ms | `$0.404` |
| **`deepseek-v4-flash`** | DeepSeek *(separate key)* | 74.1% | **98.1%** | 25.0% | **100.0%** | 75.0% | 93.8% | **1,682 ms** | `$0.164` |

- **Recommendation (awaiting human sign-off; no shipped provider defaults altered)**:
  1. Keep `qwen.defaultModel = 'qwen-plus'` for China translation + CN grant (preserves M2 `P_SEG` `+22.2pp` lead over `qwen3.8-*`, `P_CORRECT` `+22.2pp` lead over DeepSeek, and zero relay drift).
  2. Recommend documenting an explicit **Sentence Notes (`notesProvider`/`notesModel`)** recommendation in `docs/model-recommendations.md` (and optionally `build/recommend.config.js` after approval): **`deepseek-v4-flash`** (Pareto best: `1,682 ms` P50, `$0.164/1k`, `75.0%` strict cards) or on DashScope **`qwen3.8-max`** (highest grounding `87.5%`) / **`qwen3.8-flash`** (`2.46×` faster, `2.7×` cheaper than `qwen-plus`).
