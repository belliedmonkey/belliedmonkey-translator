# BM-Bench v2 Wave 1 · BM-Learn L1: Foreign-Language Learning End-to-End Benchmark

- **Date**: 2026-12-16 (Linear `BEL-398`)
- **Provenance**: `self-measured` · **Tracks**: `Track-P` (`public-open`, L1.1/L1.2/L1.3), `Track-S` (`stress-simulation`, L1.4/L1.5/L1.6)
- **Composite Score**: `null` (every sub-module reported independently; never blended)
- **Artifacts**:
  - Frozen Public Dataset: [`eval/bench/datasets/learn-public-v1.json`](../../../../eval/bench/datasets/learn-public-v1.json) (`CC0-1.0`, zero PII, `itemsSha256: 5481c456d272…`)
  - Runner: [`eval/bench/runners/learn.js`](../../../../eval/bench/runners/learn.js) (`npm run bench:learn`)
  - Results Ledger: [`bench/results/learn-v1.json`](../../../../bench/results/learn-v1.json) (`belliedmonkey.bm-bench-learn.v1`)
  - Summary Chart: [`bench/results/charts/bm-learn-l1.svg`](../../../../bench/results/charts/bm-learn-l1.svg)
- **Total Spend**: **`$0.044238` USD BYOK** (`$0.043174` L1.2 AI Sentence Notes across 6 models × 24 sentences = 144 calls + `$0.001064` L1.3 Live STT control across 2 working channels × 4 clips = 8 calls + 4 OpenAI HTTP 401 probes; **`$0.00` free-credit spend**; hard cap `$0.20`)
- **Human Review Anchors**: `humanAuditCount = 0` (automated structural, verbatim-grounding, deterministic-grading, state-machine, and stress checks only; semantic gloss quality and real human learner ASR remain unreviewed).

---

## 0. Executive Summary & Real Production Findings

Running real BelliedMonkey production learning modules (`learn-model.js`, `learn-collector.js`, `learn/align.js`, `learn/notes.js`, `learn-exercises.js`, `learn/exercise-pack.js`, `learn/speech-input.js`, `learn-scheduler.js`, `src/app/driving-model.js`, `learn-driving.js`, `learn/store.js`, `learn/chunk.js`, `learn/sync.js`) uncovered **5 actionable production bugs/gaps** and **1 documented grading property**:

1. **[HIGH · L1.1] ASCII straight quote `"` in `OPENERS` silently detaches closing quotes & corrupts splits (`extension/content/learn-model.js:373`)**:
   - `OPENERS = /[“‘『「《〈(\[«‹（【"]+$/u` includes ambiguous straight ASCII `"`. When `Intl.Segmenter` breaks after an embedded straight-quoted question (`"why did the cache miss?" when...`) or dialogue attribution (`"Hold the line!" shouted the captain.`), Rule ③ rips the closing `"` off sentence `i` and prepends it to sentence `i+1` (`'"when latency spikes.'`, `'"shouted the captain.'`), breaking Rule ②b lowercase-continuation merge and producing **4/4 corrupted splits** on ASCII straight-quote pairs (`al-quote-05`..`08`). Curly typographic quotes (`“…”`) pass **4/4** cleanly.
2. **[HIGH · L1.4] FSRS Scheduler Ease-Hell & Unthrottled Backlog Avalanche (`extension/content/learn-scheduler.js:57-89, 230-244`)**:
   - Three consecutive lapses at a 24h cadence drop stability to `s = 0.02d` (29 min, next-day `R = 0.0052`) and ratchet difficulty to `d = 9.2`. Because `DELTA_D[2] = 0` never lowers `d` on `Good`, a trapped card requires **16 consecutive `Good` reviews** just to climb back to `s >= 1.0d`.
   - Simultaneously, `buildDeck()` unconditionally injects `MIX.fresh = 20%` new cards even when `dueCount` exceeds daily capacity and sorts due cards by ascending `R` (lowest-`R` zombie cards first), starving healthy cards at `R ≈ 0.85`. Over 180 days with fixed daily session budgets, peak due backlogs grew to **1,425** (Light), **6,401** (Heavy), and **1,307** (7-day lapse, never recovering).
3. **[MEDIUM · L1.1] Mid-sentence abbreviations fail Rule ① (`extension/content/learn-model.js:429`)**:
   - Rule ① checks `!/\s/.test(s)`, which only repairs paragraph-initial abbreviations (`Dr.`) and misses mid-sentence abbreviations (`Prof.`, `e.g.`). Safely degrades to `keep_whole` (0 corruption, 2/8 recall loss in `decimals_semver_urls`).
4. **[MEDIUM · L1.2] `LearnNotes.notesMatchSentence` `some()` gate admits non-verbatim/lemmatized entries (`extension/learn/notes.js:255-262`)**:
   - All 6 live BYOK models passed `notesMatchSentence` **100%** (144/144) and achieved **0/36 Safari `und` wrong-side errors** (`PROMPT_VERSION = 2` holds). However, **49/144 cards** across the 6 models contained ≥1 discontinuous grammar template (`"Not only ... but also ..."`, `"与其……不如……"`, `"どれほど〜たところで"`) or dictionary-form lemma (`"信頼を懸ける"`, `"見通す"`) that fails exact substring matching in `LearnModel.clozeTargets()` (`learn-model.js:234`).
5. **[MEDIUM · L1.6] 50 MB server quota trigger blocks progress-only review pushes (`supabase/schema.sql:73-93` & `extension/learn/sync.js:220-237`)**:
   - Local integrity holds 100%: **0 silent data drops**, `syncPushedAt` watermark held, `quotaBlocked` pressure incremented, and `pull()` still succeeds when full. However, `AGENTS.md` Rule 7 & `docs/learning-design.md` §7.1 promise *"stop accepting new content, keep syncing progress"*. In current production code, `bt_enforce_quota()` rejects **all** inserts past 50 MB regardless of `kind` (no `kind='reviews'` exemption despite `bt_chunks_kind_check` permitting it), and `sync.js` never splits a progress-only chunk on SQLSTATE `53100`.
6. **[LOW · L1.3] `LearnExercises.speakScore` is recall-only (`extension/content/learn-exercises.js:164-203`)**:
   - Measures multiset/bigram recall of the original sentence without a precision or length-ratio penalty (`sp-16` target buried inside unrelated filler words scores `1.0` pass). Benign for honest self-study, noted for completeness.

---

## 1. L1.1 Align & Collect (`$0.00` · `Track-P` · `n = 64`)

Drives real `LearnModel.splitPair`, `LearnAlign.parseGroups` + `LearnModel.alignByGroups`, `LearnCollector`, and `TranslationCore.createEngine`.

| Category | Pairs | Exact Split / Keep | Safe Fallback (`keep_whole`) | Corrupted Split | Max Latency |
|---|---:|---:|---:|---:|---:|
| `clean_aligned` | 10 | **10** | 0 | 0 | 11.33 ms |
| `embedded_quoted_question` (4 curly + 4 ASCII `"`) | 8 | 4 *(4/4 curly)* | 0 | **4** *(4/4 ASCII `"`)* | 0.75 ms |
| `ellipsis_continuation` | 6 | **6** | 0 | 0 | 0.13 ms |
| `handle_and_digit_split` | 8 | **8** | 0 | 0 | 0.11 ms |
| `decimals_semver_urls` | 8 | 6 | 2 (`Prof.`, `e.g.`) | 0 | 0.06 ms |
| `single_letter_initials` | 5 | **5** | 0 | 0 | 0.07 ms |
| `citation_clusters` | 6 | 5 | 1 (`[.[aa]` ZH) | 0 | 0.12 ms |
| `mixed_en_zh_ja` | 5 | **5** | 0 | 0 | 0.04 ms |
| `mismatched_safe_fallback` (restructured / poison) | 6 | **6** (`100%`) | 0 | **0** | 0.05 ms |
| `oversized_over_10k` (>10,000 chars) | 2 | **2** (`100%`) | 0 | **0** | **0.15 ms** |
| **Total** | **64** | **57 (89.06%)** | **3 (4.69%)** | **4 (6.25%)** | — |

- **LLM Alignment Guard (`LearnAlign.parseGroups` + `alignByGroups`)**: **`8/8` (`100%`)** fail-closed (rejects skipped/duplicate/out-of-order indices, single group, group mismatch, and `{"a":null}`).
- **Translation Sink Invariance (`BAN-30`, 24 EN→ZH paragraphs through real `TranslationCore.createEngine`)**:
  - Output SHA-256 **100% byte-identical** across Collector OFF, Collector ON (`62` sentence items flushed), and Throwing `chrome.storage.local` (`27049f3d4f62…`).
  - Overhead: **`+2.143 ms`** total (`+0.0893 ms / paragraph`).
  - Self-capture guard (`BAN-31`): **`100%`** blocked (`.mt-translation`, `#mt-*`, `[data-mt-skip-region]`, `translate="no"`).
  - Scroll-past (`300 ms < DWELL_MIN_MS`): **0** storage writes. `disable()` cleanup: **0** leaked observers, **0** leaked timers.

---

## 2. L1.2 AI Sentence Notes (`$0.043174` BYOK · `$0.00` Free Credit · `Track-P` · `n = 24`)

Drives real `LearnNotes.buildPrompt` (`PROMPT_VERSION = 2`), `RequestShape.build`, `WireFormat.formatFor`, `LearnNotes.parseNotes`, and `LearnNotes.notesMatchSentence` across 6 shipped BYOK models (`8 EN->ZH`, `8 JA->ZH`, `8 ZH->EN`; 6 cards sent with `lang: "und"` simulating Safari iOS captures).

| Model (`id`) | OK | JSON 1st-Pass | Schema Complete | Strict 100% Verbatim Cards | Verbatim Entries | Prod Gate (`some()`) | Gate Slips | Safari `und` Wrong-Side | P50 / P90 | Total Cost | Cost / 1k Cards |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| **`dashscope-qwen3.8-max`** | 24/24 | **100%** | **100%** | **87.50%** (21/24) | **97.99%** | 100% | **3** | **0/6** | 5,314 / 6,638 ms | `$0.009705` *(est)* | `$0.404` |
| **`deepseek-v4-flash`** | 24/24 | **100%** | **100%** | **75.00%** (18/24) | **93.84%** | 100% | 6 | **0/6** | **1,682 / 2,644 ms** | `$0.003940` *(est)* | **`$0.164`** |
| **`qwencloud-qwen3.7-plus`** | 24/24 | **100%** | **100%** | 66.67% (16/24) | 92.78% | 100% | 8 | **0/6** | 4,280 / 4,926 ms | `$0.006955` *(est)* | `$0.290` |
| **`openrouter-gemini-3.7-flash`** | 24/24 | **100%** | **100%** | 62.50% (15/24) | 93.65% | 100% | 9 | **0/6** | 3,000 / 3,591 ms | `$0.019001` *(OR)* | `$0.792` |
| **`dashscope-qwen3.8-flash`** | 24/24 | **100%** | **100%** | 58.33% (14/24) | 90.86% | 100% | 10 | **0/6** | 2,701 / 3,273 ms | **`$0.000970`** *(est)* | **`$0.040`** |
| **`dashscope-qwen-plus`** *(CN default)* | 24/24 | **100%** | **100%** | **45.83%** (11/24) | **89.77%** | 100% | **13** | **0/6** | 6,637 / 7,720 ms | `$0.002602` *(est)* | `$0.108` |

- **Pareto takeaway**: `dashscope-qwen3.8-max` leads verbatim fidelity (`87.5%` cards / `98.0%` entries), while `deepseek-v4-flash` delivers the strongest speed/cost/grounding Pareto point (`75.0%` cards / `93.8%` entries at **`1,682 ms`** P50 and **`$0.164/1k`** cards). Shipped CN default `dashscope-qwen-plus` ranked last on both verbatim grounding (`45.8%`) and latency (`6,637 ms`).

---

## 3. L1.3 Exercises & Grading (`$0.001064` Live STT BYOK · `Track-P`)

- **Write Grading (`LearnModel.clozeCheck` + `clozeFor` + `gradeGate`, `n = 24`)**: **`24/24` (`100%`)** boundary accuracy (`0%` false accept, `0%` false reject), **`24/24` (`100%`)** verbatim cloze reconstruction across EN/JA/ZH, deterministic knowledge-point rotation verified.
- **Speak Grading Offline (`LearnExercises.speakScore` + `gradeGate`, `n = 24`, `mode: offline-simulated`)**: **`24/24` (`100%`)** band accuracy (`0%` false reject, `0%` false accept). Classic `build/stt.config.js` `The -> a` regression (`sp-03`) scores **`0.8889`** (`middle` band `[0,1,2,3]`, dropping out of auto-pass `>= 0.9`).
- **Exercise-Pack Validity (`LearnExercisePack.parsePack` + `mcqFrom` + `listenPickFrom`, `n = 10`)**: **`10/10` (`100%`)** mechanical guard compliance (`100%` poison distractor strip, `100%` heard-foil strip, `100%` invalid comprehension strip, `100%` hallucinated `accept` key strip, `12/12` rotation determinism & MCQ answer uniqueness).
- **Live STT Control (`mode: live-stt`, local macOS `say` + `ffmpeg` 16kHz mono WAV → real `LearnSpeech.transcribe`, `n = 4` clips [2 EN, 2 ZH])**:
  - `qwencloud-qwen3-asr-flash` (`transcribe-chat-audio`): **`4/4` OK**, **`4/4` (`100%`) `speakScore = 1.0`**, P50 **`575 ms`**, `$0.000532`.
  - `dashscope-qwen-asr` (`qwen-audio-3.0-asr-flash`, `transcribe-dashscope`): **`4/4` OK**, **`4/4` (`100%`) `speakScore = 1.0`**, P50 **`864 ms`**, `$0.000532`.
  - `openai-whisper-1` (`key_stt_openai_transcribe`): `0/4` `HTTP 401` (deactivated local OpenAI key, `$0.00`; honestly logged).

---

## 4. L1.4 FSRS / Forgetting-Curve Scheduler (`$0.00` · `Track-S` · 90d & 180d)

| Profile | `dailyNew` / `deckSize` | Cap Violations | Peak Due (90d) | Peak Due (180d) | Known (180d) | Mean Stability (180d) | 7d-Lapse Recovery |
|---|---:|---:|---:|---:|---:|---:|---:|
| `light_10_per_day` (2 sess/day) | `10` / `20` | **0** | 645 | **1,425** | 0 | 1.77 d | — |
| `heavy_50_per_day` (3 sess/day) | `50` / `60` | **0** | 3,171 | **6,401** | 0 | 1.63 d | — |
| `lapse_7d_comeback` (2 sess/day, 2×7d lapse) | `15` / `20` | **0** | 649 | **1,307** | 0 | 1.63 d | **Unrecovered** |

- **UTC Day-Boundary Stability**: **`4/4` (`100%`)** exact (`23:59:59.999Z` vs `00:00:00.000Z`; excludes `practice` & `extra` rows).
- **Read → Listen/Speak → Write Progression**: Deterministic cohort unlock **`4.39 d` (Listen/Speak)** → **`41.18 d` (Write)**; skill freshness expiry (`s × 1.5 d`), `practiceOutcome` asymmetry, and `previewIntervals === applyReview` all **`100%` exact**.
- **Ease-Hell Probe**: 3 consecutive daily lapses → `s = 0.02 d`, `d = 9.2`, next-day `R = 0.0052` → requires **`16` consecutive `Good` reviews** to reach `s >= 1.0 d`.

---

## 5. L1.5 Driving / Podcast Preload & Playback (`$0.00` · `Track-S`)

Drives real `src/app/driving-model.js` (bundled via esbuild) + `LearnDriving` + `speech-chunks.js`.

| Deck Size | `preloadPlan` Net Calls | `audioKeys()` / `getAudio()` | Preload Wall (4 workers) | Speedup vs Serial | Duplicate TTS / Notes | Re-plan Missing | Segments Spoken | Playback Cache Hit | Playback Net Fetches | Silent Stalls | Write-Nothing Violations |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| **20 cards** | **0** | **1 / 0** | 69.61 ms | 1.98× | **0 / 0** | **0** | 221 | **100.0%** | **0** | **0** | **0** |
| **50 cards** | **0** | **1 / 0** | 156.08 ms | 2.04× | **0 / 0** | **0** | 551 | **100.0%** | **0** | **0** | **0** |

- **State-Machine Invariants (`LearnDriving.reduce` + `nativeEvent` + `peekNext`)**: **`6/6` (`100%`)** pass (shuffle permutation without dupes, non-destructive `peekNext`, per-card vs fatal TTS failure split, pause → explain → paused return, interrupt no auto-resume, headphone unplug pause).
- **Honest Scope Note**: Real iOS/macOS 60-minute background audio session RSS, AVAudioSession interruptions, and lock-screen artwork bridges remain Wave 2 / Tier 2 physical-device scope.

---

## 6. L1.6 Multi-Device Sync & 50 MB Quota Stress (`$0.00` · `Track-S`)

Drives real `extension/learn/store.js` + `extension/learn/chunk.js` (native `CompressionStream('deflate-raw')`) + `extension/learn/sync.js` against a deterministic in-memory IndexedDB & PostgREST `bt_chunks` server enforcing `supabase/schema.sql`'s exact `bt_enforce_quota()` trigger.

| Corpus Scale | Sources / Reviews | Chunks (`200/chunk`) | Full Push | Full Pull | Incr +50 Push / Pull | Raw JSONL | Compressed (`deflate-raw`) | Ratio | Bytes / Card |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| **1,000 cards** | 34 / 668 | 5 | 16.08 ms | 20.71 ms | 1.77 / 1.85 ms | 682 KB | 54.9 KB | 12.42× | 54.94 B |
| **5,000 cards** | 167 / 3,334 | 25 | 66.46 ms | 155.91 ms | 7.81 / 6.44 ms | 3.42 MB | 370.1 KB | 9.24× | 74.02 B |
| **10,000 cards** | 334 / 6,668 | 50 | **141.53 ms** | **460.71 ms** | **11.93 / 9.18 ms** | 6.84 MB | 775.9 KB | 8.82× | **77.59 B** |

- **Storage Model Cross-Check (`docs/learning-design.md` §8.5 / §8.2)**: At `77.59 B/card` compressed × `45,000` captures/yr → **`3,409.7 KB/yr` (`3.33 MB/yr`, ~15 years to 50 MB)** vs doc estimate **`3.6 MB/yr` (~14 years)** (`-7.5%` delta; real higher-entropy prose will sit slightly closer to `3.6 MB/yr`).
- **Concurrent Two-Device Edits + Tombstone Deletes**: `200` initial cards + `30` concurrent edits (`10` overlapping LWW timestamp races) + `15` deletes + `30` new cards → **`215/215` exact convergence**, **`0` silent data loss**, **`0` resurrected deletes**, **`0` duplicate reviews**.
- **Watermark Loop Freedom (`BAN-34`)**: **3/3 consecutive idle syncs** on BOTH Device A and Device B produced **`0` pulled cards, `0` pulled reviews, `0` pushed cards, `0` pushed reviews, `0` chunks**.
- **50 MB Hard-Quota Stress (`52,428,800 B`, SQLSTATE `53100`)**: Rejected with `e.code === 'quota'`, **`0` local silent data drops** (all `70` cards intact), `syncPushedAt` watermark held, `quotaBlocked = 1` surfaced, `pull()` still succeeds — while confirming the real production gap that progress-only review pushes are also blocked at 50 MB.

---

## 7. Local Reproduction

```bash
npm run bench:learn -- --dry-run
npm run bench:learn -- --offline
npm run bench:learn -- --live-notes --cap=0.20
npm run bench:validate
```
