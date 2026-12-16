# BM-Bench v2 Wave 2 · `BM-Realtime R1` — Full-Stack Realtime Listen End-to-End Benchmark (`BEL-396`)

> **Honest Provenance & Governance Envelope (`SUP-13`)**
> - **Experiment ID**: `bm-bench-r1-listen-20261216` · **Linear**: `BEL-396` · **Date**: `2026-12-16`
> - **Execution Policy**: **100% Silent Execution** (zero Mac/iPhone speaker playback, zero microphone capture). Frozen 16 kHz PCM16 mono WAV files were fed silently into macOS on-device Apple `SpeechAnalyzer`, Swift `MTDeviceEmitGate`, unmodified production `src/app/listen-model.js`, live BYOK MT routes, and silent file-callback TTS (`AVSpeechSynthesizer` + DashScope CN `qwen3-tts-flash`).
> - **Provenance**: `self-measured` · **`compositeScore: null`** (never blended across tracks, languages, or SNR rungs) · **`semanticHumanReview: 0`** · **`qualityPass: false`** (automated dual blind LLM judges + deterministic `entity-check.js` are NOT a substitute for bilingual human review; a 36-item blind worksheet is exported at [`human-review-sheet-30.md`](human-review-sheet-30.md)).
> - **Live Spend**: **`$0.086268 USD`** BYOK (budget cap **`$0.30 USD`**, `budgetCapHit: false`) · **Free Credit Spend**: **`$0.00`** (`Byok.assertNotFreeCredit` enforced on every outbound request).
> - **Machine Ledger**: [`bench/results/realtime-listen-v1.json`](../../../../bench/results/realtime-listen-v1.json) · **Chart**: [`bench/results/charts/bm-realtime-r1-listen.svg`](../../../../bench/results/charts/bm-realtime-r1-listen.svg)

![BM-Realtime R1 Full-Stack Latency Waterfall and Stage Attribution](../../../../bench/results/charts/bm-realtime-r1-listen.svg)

---

## 1. Executive Summary

`BM-Realtime R1` benchmarks BelliedMonkey Translator's complete realtime Listen cascade — **`Audio → VAD → LID → ASR → EmitGate/Seg → MT → TTS → EchoGate`** — reusing the frozen Wave 1 `BEL-393` 68-clip corpus (`model-asr-public-v1`, `SHA-256 e37d11a9...`) and driving real unmodified production code (`app/native/speech-bridge.swift`, `app/native/lid-ecapa.swift`, `app/listen-core.js`, `src/app/listen-model.js`) across **three live BYOK production MT routes** (`deepseek-v4-flash`, Global default `qwen3.7-plus` via QwenCloud, China default `qwen-plus` via DashScope CN), **two live TTS channels** (macOS on-device `AVSpeechSynthesizer` `$0` vs. DashScope CN `qwen3-tts-flash`), and **two blind LLM judges** (`openai/gpt-4.1-mini` + `qwen/qwen3-235b-a22b-2507`, prompt `unified-v1`).

### Key Findings at a Glance

1. **Speed vs. Noisy-ASR Repair Pareto Across Production Routes (`Scenario B`, 8 paired FLEURS anchors × 5 stages)**:
   - On **Gold reference text**, all three routes pass **`100.0%`** under dual blind judges (`8/8` DeepSeek, `7/7` Qwen3.7-Plus, `8/8` Qwen-Plus CN) with **`100%` `entity-check.js` strict preservation**.
   - Under real **Apple `SpeechAnalyzer` Clean → 20 dB → 10 dB → 5 dB** noise degradation, **`dashscope-qwen-plus` (CN)** and **`qwencloud-qwen3.7-plus` (Global)** hold **`100.0%` on Clean** (`0.0 pp` upstream ASR loss) and **`87.5%` all the way to 5 dB**, repairing **`85.71%` (`18/21`)** and **`84.21%` (`16/19`)** of errorful ASR clips respectively with **`100%` entity strict OK** at every SNR rung.
   - **`deepseek-v4-flash`** is **1.9–2.7× faster** (`lat.pass` P50 **`1,155 ms`** vs. `2,163 ms` Qwen-Plus / `3,069 ms` Qwen3.7-Plus), cutting E2E speech latency (`lat.pass + AVSpeech TTFA`) to **`1,578 ms` P50**, but repairs only **`57.14%` (`12/21`)** of errorful ASR clips (`75.0%` Clean → `50.0%` 10 dB → `62.5%` 5 dB, `0/2` on 5 dB `babble_cafe`), and exhibits **chunk-boundary segmentation drift** on `b1-zh-1665` (passing Gold single-shot while failing chunked SA even at `0` ASR errors).
2. **Monotonic E2E Latency Waterfall & Cross-Validation Against Physical iPhone**:
   - True 16 kHz real-time paced Apple `SpeechAnalyzer` (`8` real-human FLEURS anchors): **`firstVisible` from word onset P50 `1,079 ms` / P90 `1,143 ms`** (`firstVisible` from audio start P50 `1,158 ms` / P90 `1,701 ms`), **post-speech `finalize` P50 `845 ms` / P90 `2,070 ms`**, peak RSS **`24.31 MB`** (vs. non-paced fast compute P50 `29 ms`, strictly segregated).
   - Silent TTS TTFA (`BAN-23` ≤3s gate **`100%` pass** on both): on-device macOS `AVSpeechSynthesizer` **`423 ms` P50 / `735 ms` P90 (`$0`)** vs. DashScope CN `qwen3-tts-flash` **`1,869 ms` P50 / `2,186 ms` P90 (`$0.001142` for 11 clips)** — a **`+1,446 ms` P50 cloud TTS tax**.
   - Live `qwencloud-qwen3.7-plus` `lat.pass` P50 (`3,069 ms`) aligns closely with the verified physical iPhone `BEL-20/350` non-diag (`DIAG_SYMS=0`) anchor (`2,644 ms` P50 / `3,269 ms` P90).
3. **4-Layer Echo-Gate (`Scenario D`) & Native EmitGate + 15-Min Endurance (`Scenario E`)**:
   - **Echo-Gate**: **`6/6 PASS`**, **`0/8` (`0.00%`) echo leaks** across Layer 1 (same-lang + cross-lang active playback), Layer 2 (`PIT-52` `ECHO_TAIL_MS=3000` + `ECHO_SIM=0.35`, `PIT-51` Thai space-less bigrams with `0` false positives on unrelated Thai), `BEL-369` delayed `attribCatchup`, Layer 3 (`spokenRecently` 60s), and Layer 4 (`>6 / 10s` loop fuse). Soft-limit (`≥20w`) post-TTS barge-in admitted in **`0 ms`**; short (`<20w`) post-TTS barge-in admitted in **`1,500 ms`** (`max(SEG_SPEAK_TAIL_MS 800ms, SEG_IDLE_MS 1500ms)`).
   - **Native Swift Gates**: `MTDeviceEmitGate` **`187/187 PASS`** (`scripts/test-emit-gate-bel20.swift`; CI/unit assertions, local optional device JSONLs absent in isolated worktree); `MTLidPolicy` **`18/18 PASS`** (`L-01..L-06`).
   - **15-Minute Continuous Endurance (`904 s`, `150` turns through unmodified `listen-model.js`)**: **`PASS`** — `150/150` rows emitted, **`0.00%` dup / drop / badCut / fallback / echoLeak**, `12/12` post-TTS echoes blocked, latency drift **`+14 ms`** (`541 → 555 ms`), RSS peak **`68.24 MB`** (`+0.67 MB` growth), `0` timers remaining after 31s drain.
4. **Two Real Production Bugs Uncovered & Logged (Not Patched in Benchmark PR)**:
   - **`PROD-LISTEN-01` (High, `BEL-366` root cause)**: `app/listen-core.js:1990,2030-2038,2112-2130` (`peelCommittedPrefix` / `committedPrefixNormLen` / `normDupText`) is **100% blind to space-less Thai boundary overlaps** (`0/2` trimmed vs. `1/1` English control trimmed).
   - **`PROD-LISTEN-02` (Medium, Timer Hygiene)**: `src/app/listen-model.js:3539,3975` (`clockTimer` 1s `setInterval` keeps running on the `ended` summary screen until `leave()`) and `src/app/listen-model.js:4409` (`speakPump` `Promise.race` 30s `setTimeout` is never cleared when `speakOut()` wins, leaving `activeTimersAfterEnd4s=5`, `activeTimersAfterLeave1s=4` until 30s expiry).

---

## 2. Full-Stack Matrix Results (All Tracks & Scenarios Strictly Separated)

### Scenario A — Clean Bilingual Turns (`Track-P`: `zh↔en` Human FLEURS + `zh↔ja` + `zh↔th` Cloud Fallback)

*All `zh↔en` clips are real human FLEURS audio (`fleurs-public`, CC-BY-4.0, `n=10`); `ja`/`th` source clips are explicitly tagged `deterministic-tts-synthetic` (`n=4` per pair) and never blended with human FLEURS scores.*

| Language Pair & ASR Source | Route | OK / N | Dual-Judge Pass | `entity-check` Strict OK | Fallback | `lat.pass` P50 / P90 (ms) |
|---|---|---:|---:|---:|---:|---:|
| `zh↔en` (Human FLEURS, Apple SA) | `deepseek-v4-flash` | 10/10 | **60.0%** (6/10) | 100.0% | 0 | `1,015 / 3,759` |
| `zh↔en` (Human FLEURS, Apple SA) | `qwencloud-qwen3.7-plus` | 10/10 | **87.5%** (7/8)* | 100.0% | 1 | `3,069 / 6,669` |
| `zh↔en` (Human FLEURS, Apple SA) | `dashscope-qwen-plus` | 10/10 | **88.9%** (8/9)* | 100.0% | 0 | `1,968 / 5,241` |
| `zh↔ja` (Apple SA `ja-JP` + `zh-CN`) | `deepseek-v4-flash` | 4/4 | **100.0%** (4/4) | 100.0% | 0 | `1,007 / 2,478` |
| `zh↔ja` (Apple SA `ja-JP` + `zh-CN`) | `dashscope-qwen-plus` | 4/4 | **100.0%** (4/4) | 100.0% | 0 | `2,154 / 3,252` |
| `zh↔th` (Cloud BYOK ASR + SA `zh-CN`) | `deepseek-v4-flash` | 4/4 | **100.0%** (4/4) | 100.0% | 0 | `1,059 / 2,353` |
| `zh↔th` (Cloud BYOK ASR + SA `zh-CN`) | `dashscope-qwen-plus` | 4/4 | **100.0%** (4/4) | 100.0% | 0 | `2,257 / 3,468` |

*\*3 of 102 unique deduplicated translations received only 1 of 2 judge JSON responses due to transient OpenRouter timeouts; incomplete verdicts are excluded from `judged` rather than coerced.*

#### Apple `SpeechAnalyzer` Thai Gap & Live Cloud BYOK ASR Fallback (`th-TH`)

- **On-device probe**: Apple `SpeechTranscriber` `th-TH` = **`unsupported`** (`DictationTranscriber` = `supported`, not installed).
- **Cloud fallback measured (`3` Thai clips)**:
  - Global `qwencloud_asr` (`qwen3-asr-flash`): **`0.00%` CER on `3/3` clips** (`b1-th-01` `1,482 ms`, `b1-th-02` `763 ms`, `b4-vol58-th-01` `704 ms`).
  - China `qwen_asr` (`qwen-audio-3.0-asr-flash`): **`10.71%` CER** on `b1-th-01` (rendered Thai digits `๑๐`/`๓` instead of words `สิบ`/`สาม`, `1,220 ms`), **`6.06%` CER** on `b1-th-02` (dropped leading `ระบบ`, `1,027 ms`), **`0.00%` CER** on `b4-vol58-th-01` (`554 ms`).
- **`BEL-366` Space-Less Thai Overlap Check**: Reproduced **`0/2`** Thai overlaps trimmed vs. **`1/1`** English control trimmed (details in §5 `PROD-LISTEN-01`).

---

### Scenario B — Graded Noise Degradation & Stage Attribution (`Track-P`, 8 Paired Real-Human FLEURS Anchors)

Exact same 8 real-human FLEURS utterances (`4 EN + 4 ZH`) fed through real `src/app/listen-model.js` across **5 paired stages**: `Gold Reference Text` vs. real Apple `SpeechAnalyzer` output on `Clean` / `SNR 20 dB` / `SNR 10 dB` / `SNR 5 dB` (`babble_cafe`, `road_car`, `room_reverb`, `music_bed`).

| Route (Flavor) | Gold Text | SA Clean | SA 20 dB | SA 10 dB | SA 5 dB | Upstream ASR Loss (5dB vs Gold) | MT Repair on Errorful SA | Entity Strict OK (Clean→5dB) |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| **`dashscope-qwen-plus`** (CN) | **100.0%** (8/8) | **100.0%** (8/8) | **87.5%** (7/8) | **87.5%** (7/8) | **87.5%** (7/8) | **`-12.5 pp`** | **`85.71%`** (18/21) | `100% → 100%` |
| **`qwencloud-qwen3.7-plus`** (Global) | **100.0%** (7/7) | **100.0%** (7/7) | **85.7%** (6/7) | **87.5%** (7/8) | **87.5%** (7/8) | **`-12.5 pp`** | **`84.21%`** (16/19) | `100% → 100%` |
| **`deepseek-v4-flash`** (Global/CN) | **100.0%** (8/8) | **75.0%** (6/8) | **75.0%** (6/8) | **50.0%** (4/8) | **62.5%** (5/8) | **`-37.5 pp`** | **`57.14%`** (12/21) | `100% → 87.5%` |

#### Breakdown by Noise Profile at SNR 5 dB (`n=2` per profile)

| Route | `babble_cafe` (5 dB) | `room_reverb` (5 dB) | `road_car` (5 dB) | `music_bed` (5 dB) |
|---|---:|---:|---:|---:|
| `dashscope-qwen-plus` | **50%** (1/2) | **100%** (2/2) | **100%** (2/2) | **100%** (2/2) |
| `qwencloud-qwen3.7-plus` | **50%** (1/2) | **100%** (2/2) | **100%** (2/2) | **100%** (2/2) |
| `deepseek-v4-flash` | **0%** (0/2) | **50%** (1/2) | **100%** (2/2) | **100%** (2/2) |

- **Primary noise failure mode**: `b3-zh-1660-babble_cafe-snr5` suffered `13` SA character errors (`babble_cafe` speech-band interference) and failed dual judges on **all 3 routes** — unrecoverable upstream ASR loss.
- **Full-stack segmentation drift caught (impossible in MT-only evals)**: On `b1-zh-1665`, `deepseek-v4-flash` passed Gold (`100%`) yet failed dual judges on both `asr_clean` and `asr_snr10` despite **`0` SA ASR errors**, because multi-chunk SA `finals[]` split the sentence differently inside the router than a single gold turn.

---

### Scenario C — Low-Volume `vol 58` (`-16 dBFS`), Quiet Pickup (`-32 dBFS`) & Short Utterances (`Track-R`, `BEL-379`)

- **WAV Energy & VAD Recall Audit (`8` Bucket-4 clips)**: Zero false silence pauses (`0/8`), `heardAny: true` (`8/8`). On `b4-vol58-zh-02` (`-16.33 dBFS`), `ListenCore` adaptive `noiseGate` recalled **`75.56%`** of active frames vs. **`55.56%`** for fixed native fallback RMS `vadLevel=0.012`; on `b4-quiet32-en-01` (`-32.00 dBFS`), adaptive recalled **`72.0%`** vs. fixed **`68.0%`**.
- **Apple `SpeechAnalyzer` Low-Volume Accuracy**:
  - `b4-vol58-en-01` (`-16 dBFS`): **`0.00%` WER** (`0/20`)
  - `b4-vol58-en-02` (`-16 dBFS`): **`17.65%` WER** (`3/17`, `7` fragmented finals)
  - `b4-vol58-zh-01` (`-16 dBFS`): **`0.00%` CER** (`0/28`)
  - `b4-vol58-zh-02` (`-16 dBFS`): **`11.54%` CER** (`3/26`, `8` fragmented finals)
  - `b4-quiet32-en-01` (`-32 dBFS`): **`0.00%` WER** (`0/20`)
- **Live E2E MT on Low-Volume Clips (`n=3` each)**: Both `deepseek-v4-flash` (`lat.pass` P50 `1,026 ms`) and `dashscope-qwen-plus` (`1,839 ms`) passed **`100%` (`3/3`)** dual judges and **`100%`** entity checks.
- **Dual-Lane Bilingual Turn-Taking (`b4-turn-en-zh-vol58`)**: Real dual-locale Apple SA (`en-US` + `zh-CN`) + real `listen-model.js` + live `deepseek-v4-flash` emitted **`4/4` turns** (`2` EN `them`, `2` ZH `me`, `0` fallbacks, `lat.pass` `445–1,555 ms`), faithfully preserving `"300 milliseconds"` and `"第三季度"`.
- **Short Utterance & Punct-Collapse Survival (`$0` real `listen-model.js` replay)**: **`5/5` (`100%`)** survived (`"Yes, please."` `conf=0.31`, `"Got it."` `conf=0.28`, `"好的。"` `conf=0.42`, `"谢谢。"` `conf=0.35`, and `"......"` punct-collapse partial rescue).
- **Native Swift `MTLidPolicy`**: **`18/18 PASS`** (`L-01..L-06`).

---

### Scenario D — 4-Layer Echo-Gate Stress (`$0` Deterministic Replay of `src/app/listen-model.js`)

| Check ID | Production Layer Exercised | Echoes Injected / Leaked | Result | Measured Detail |
|---|---|---:|---|---|
| `D1` | Layer 1 (`isConvSelfSpeaking` + `echo.playingLangs`) | 2 / 0 | **PASS** | Blocked same-lang ZH echo + cross-lang EN bleed (`"not here."`) during active TTS (`0` extra API calls) |
| `D2` | Layer 2 (`PIT-52` `ECHO_TAIL_MS=3000`, `ECHO_SIM=0.35`) | 3 / 0 | **PASS** | Blocked exact (`+500ms`), degraded reverb (`+2200ms`), and boundary (`+2900ms`) echoes; admitted genuine speech post-3s |
| `D3` | Layer 2 (`PIT-51` Thai space-less `NOSPACE_SCRIPT` bigram) | 2 / 0 | **PASS** | Blocked 2/2 mutated/partial Thai echoes; admitted unrelated Thai reply at `+1800ms` inside 3s tail (`0` false positives) |
| `D4` | Layer 1/2 (`BEL-369` `commitAttribCatchup` echo gate) | 1 / 0 | **PASS** | Blocked delayed empty-LID echo before `attribCatchup` commit (`echoDropped=1`, `leaks=0`) |
| `D5` | Layer 3 (`sq.spokenRecently` 60s) + Layer 4 (`>6 / 10s` fuse) | — | **PASS** | Layer 3 suppressed repeat TTS (`autoSkip=recent`); Layer 4 tripped `autoSpeakOff=true` after 6 distinct rapid turns in <10s |
| `D6` | Barge-In Recovery & Speakerphone Trade-Off | — | **PASS** | Soft-limit (`≥20w`) post-TTS barge-in admitted in **`0 ms`**; short (`<20w`) admitted in **`1,500 ms`** (`max(800, 1500)`); active-playback speech dropped by Layer 1 speakerphone guard (documented by design) |

**Aggregate**: **`6/6 PASS`** · **`0/8` (`0.00%`) echo leak rate**.

---

### Scenario E — Native Swift `MTDeviceEmitGate` + 15-Minute Continuous Endurance (`Track-S`)

- **Swift `MTDeviceEmitGate`** (`app/native/speech-bridge.swift` + `scripts/test-emit-gate-bel20.swift`): **`187/187 PASS`** (`0` failures, `8.36 s` compile+run; note: optional private device JSONL replays `31` extra assertions live outside the git worktree, so clean repo replay runs the full `187` built-in suite).
- **15-Minute Continuous Session Endurance** (`904 s` simulated through unmodified `src/app/listen-model.js`, `150` bilingual turns + `15` partial collapses + `10` dual-lane crosstalk rivals + `12` post-TTS echo injections):
  - **Engineering rates**: `150/150` rows emitted, **`dup 0.00%`**, **`drop 0.00%`**, **`badCut 0.00%`**, **`fallback 0.00%`**, **`echoLeak 0.00%`** (`12/12` blocked), history buffer cap `≤ 200` held (`150`).
  - **Latency stability**: First-half P50 **`541 ms`** → second-half P50 **`555 ms`** (**`+14 ms` drift**, zero degradation).
  - **Memory & timers**: RSS **`67.57 → 68.24 MB`** (`+0.67 MB`, peak `68.24 MB`), JS heap **`12.50 → 14.90 MB`** (`+2.40 MB`), `segPhaseAfterEnd: "closed"`, `segPendingBufsAfterEnd: 0`, `leakedActiveTimersAfterEnd: 0` (after 31s drain — while exposing `PROD-LISTEN-02` at +4s after `end()` and +1s after `leave()`).

---

## 3. Monotonic Latency Waterfall & Hourly BYOK Operating Cost

*Clock origin: `uptimeNanoseconds` for 16 kHz real-time paced Apple SA; wall-clock ms for live BYOK MT and silent TTS callbacks. Fast non-paced SA compute (`firstVolatileComputeMs` P50 `29 ms` / P90 `46 ms`) is NEVER blended with paced real-time latency.*

| Stage / Full-Stack Path | P50 (ms) | P90 (ms) | P99 (ms) | N | Notes |
|---|---:|---:|---:|---:|---|
| Apple SA `firstVisible` (16 kHz paced, from word onset) | **1,079** | **1,143** | 1,143 | 8 | Real-human FLEURS anchors |
| Apple SA `firstVisible` (16 kHz paced, from audio start) | **1,158** | **1,701** | 1,701 | 8 | Includes leading silence |
| Apple SA `finalize` (16 kHz paced, post-speech end) | **845** | **2,070** | 2,070 | 8 | Endpointing tail |
| On-Device TTS TTFA (`macos_avspeech`, `$0`) | **423** | **735** | 744 | 15 | `100%` `BAN-23` ≤3s |
| Cloud CN TTS TTFA (`dashscope_qwen3_tts_flash`) | **1,869** | **2,186** | 2,186 | 11 | `100%` `BAN-23` ≤3s (`apiMs` P50 `1,696`) |
| `deepseek-v4-flash` `lat.pass` → **`e2eSpeech (AVSpeech)`** | 1,155 → **1,578** | 4,099 → **4,834** | 5,850 → **6,594** | 53 | `+1,500ms` if `SEG_IDLE_MS` triggered (`3,078` P50) |
| `dashscope-qwen-plus` `lat.pass` → **`e2eSpeech (AVSpeech)`** | 2,163 → **2,586** | 4,943 → **5,678** | 7,158 → **7,902** | 53 | China default MT + `$0` system TTS |
| `dashscope-qwen-plus` `lat.pass` → **`e2eSpeech (Qwen3-TTS)`** | 2,163 → **4,032** | 4,943 → **7,129** | 7,158 → **9,344** | 53 | China default MT + cloud `qwen3-tts-flash` |
| `qwencloud-qwen3.7-plus` `lat.pass` → **`e2eSpeech (AVSpeech)`** | 3,069 → **3,492** | 8,732 → **9,467** | 9,052 → **9,796** | 42 | Global default MT + `$0` system TTS |
| **Physical iPhone Anchor (`BEL-20/350`, 2026-12-12)** | **2,644** | **3,269** | — (max 5,122) | 75 | Non-diag `DIAG_SYMS=0`, `qwen3.7-plus` `lat.pass` |

### Estimated BYOK Operating Cost (`USD / Hour`)

| Route | Avg Tokens / Turn (In / Out) | Avg MT / Turn | On-Device ASR + `$0` TTS (180 / 300 turns/hr) | + Cloud CN TTS (180 / 300 turns/hr) | + Cloud Thai ASR (180 turns/hr) |
|---|---:|---:|---:|---:|---:|
| **`dashscope-qwen-plus`** (CN) | 393 / 73 | `$0.000064` | **`$0.011 / $0.019`** | `$0.030 / $0.051` | `$0.137` |
| **`deepseek-v4-flash`** (Global/CN) | 362 / 76 | `$0.000133` | **`$0.024 / $0.040`** | `$0.043 / $0.072` | `$0.150` |
| **`qwencloud-qwen3.7-plus`** (Global) | 406 / 106 | `$0.000290` | **`$0.052 / $0.087`** | `$0.073 / $0.121` | `$0.178` |

---

## 4. Verified Physical-Device Non-Diag Baseline (`BEL-20 / BEL-350`)

Cross-referenced cleanly in `bench/results/realtime-listen-v1.json` (`physicalDeviceBaseline`, `provenance: "self-measured"`, `date: "2026-12-12"`):

- **Surface**: Physical iPhone International (`DIAG_SYMS=0`, `TB_SYMS=1`), commit `45cb67d9 / 65fc29ab`, `qwen3.7-plus` BYOK, 4 rounds (`zh/en`), **`PASS-WITH-ACCEPT`** (engineering non-regression gate).
- **Metrics**: `dup 0.00%` (`0/15`), `drop 0.76%` (`1/131`), `badCut 0.00%` (`0/75`), `fallback 1.33%` (`1/75`), `lat.pass` P50 **`2,644 ms`** / P90 **`3,269 ms`** (max `5,122 ms`), `abbr2 4/4` (`100%` at `rid=2`), `BEL-337` raw punct `0/82`, `zh/th` round-4 overlap dup `1`.
- **Evidence**: [`docs/qa/experiments/bel20-nondiag-effect-gate-20261212/REPORT.md`](../bel20-nondiag-effect-gate-20261212/REPORT.md) (`$0.0239` BYOK, `$0.00` free credit, `semanticHumanReview=0`).

---

## 5. Real Production Bugs Uncovered

| Bug ID | Severity | Linked Issue | Component | Concrete Evidence & Root Cause |
|---|---|---|---|---|
| **`PROD-LISTEN-01`** | **High** | `BEL-366` | `app/listen-core.js:1990, 2030-2038, 2112-2130` | **Space-less Thai boundary overlap blind spot**: `peelCommittedPrefix` trimmed **`0/2`** real `BEL-20/350` round-4 Thai overlaps (`เดี๋ยวเราเจอกันตอนบ่าย` → `ตอนบ่ายสามโมงนะครับ`; `ประชุมกันตอนบ่าย` → `บ่าย 3 โมงที่ห้องประชุม`) while trimming `1/1` English control. Root cause: ① `normDupText` strips Unicode `\p{M}` Thai combining vowel/tone marks; ② `committedPrefixNormLen` requires non-letter boundaries on both sides (impossible in space-less Thai); ③ `alignTokens` splits CJK char-by-char but omits `NOSPACE_SCRIPT` (Thai/Lao/Khmer/Myanmar). |
| **`PROD-LISTEN-02`** | **Medium** | `BEL-396` | `src/app/listen-model.js:3539, 3975, 4409` | **Uncancelled timers past `end()` / `leave()`**: ① `end()` never clears `clockTimer = setInterval(paintClock, 1000)` (only `leave()` / `abortOnSignOut()` clear it), so `paintClock` keeps ticking on the Session Summary screen; ② `speakPump()` creates a 30-second `Promise.race` `setTimeout` on every auto-spoken turn and never clears it when `speakOut()` resolves, leaving `activeTimersAfterEnd4s=5` and `activeTimersAfterLeave1s=4` until 30s expiry (`leakedActiveTimersAfterEnd=0` after 31s). |

---

## 6. Exact BYOK Spend Ledger & Honest Scope Boundaries

| Spend Category | Calls | Exact Cost (USD) | Free Credit (USD) |
|---|---:|---:|---:|
| MT — `deepseek-v4-flash` | — | `$0.007446` | `$0.00` |
| MT — `qwencloud-qwen3.7-plus` | — | `$0.012172` | `$0.00` |
| MT — `dashscope-qwen-plus` | — | `$0.003369` | `$0.00` |
| MT Subtotal (all 3 routes + dual-lane) | 214 | `$0.022987` | `$0.00` |
| Cloud BYOK Thai ASR (`qwencloud_asr` + `qwen_asr`) | 6 | `$0.001304` | `$0.00` |
| Cloud CN TTS (`dashscope_qwen3_tts_flash`) | 11 | `$0.001142` | `$0.00` |
| Dual Blind LLM Judges (`gpt-4.1-mini` + `qwen3-235b-a22b-2507`) | 204 | `$0.060835` | `$0.00` |
| On-Device Apple `SpeechAnalyzer` + `AVSpeechSynthesizer` + Swift + Endurance | — | `$0.000000` | `$0.00` |
| **Total** | **435** | **`$0.086268`** | **`$0.00`** |

### Honest Limitations & Deferred Physical-Room Scope

1. **No Live Speaker-to-Mic Acoustic Room Reverb**: Late-evening silent policy prohibited playing speakers or opening the mic; acoustic speaker-to-mic echo cancellation on physical iPhone/Mac hardware is deferred to daytime sound-on verification.
2. **`semanticHumanReview = 0` & `qualityPass = false`**: Automated dual judges (`99/102` complete) and `entity-check.js` provide directional signal only; 36 blinded real outputs await bilingual human scoring in [`human-review-sheet-30.md`](human-review-sheet-30.md).
3. **Remaining `BEL-365` Physical Device Scope**: Mac International `zh` `e1_b1` (SenseVoice) arm, China-flavor physical iPhone replay, and `DEV-01` QuickTime + screencapture + `ffmpeg fps=2` synchronized A/V recording remain tracked under `BEL-365`.
4. **Endurance Virtual Clock**: The 15-minute endurance run exercises unmodified `src/app/listen-model.js` and `app/listen-core.js` with deterministic virtual time (`904 s` simulated in `56 ms` wall time) rather than 15 wall-clock minutes of live CoreAudio streaming.

---

## 7. Reproduction Commands

```bash
# 1. Zero-cost dry-run plan inspection
npm run bench:realtime-listen -- --dry-run

# 2. Zero-cost offline deterministic suite (Swift EmitGate + LID + 4-Layer Echo-Gate + BEL-366 + 15-min Endurance)
npm run bench:realtime-listen -- --offline

# 3. Full 100% silent live benchmark (requires BYOK keys in .local/keys.md & Wave 1 frozen corpus)
node eval/bench/runners/realtime-listen.js --run --cap=0.30 --corpus <path-to-bm-bench-asr-corpus-v1>

# 4. Validate ledgers, SVG charts & unit tests
npm run bench:validate
node --test test/bm-bench-r1-listen.test.js
```
