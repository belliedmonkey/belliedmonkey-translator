# BM-Bench v2 Wave 2 · `BEL-397`: `BM-Realtime R2` Full-Stack Realtime Subtitles Benchmark & `M2b` Real-SA Non-FLEURS v2

- **Date**: 2026-12-16
- **Linear**: `BEL-397`
- **Provenance**: `self-measured` (real on-device macOS Apple `SpeechAnalyzer` + unmodified production JS modules + live BYOK endpoints; **100% silent execution**, zero speaker playback and zero microphone capture)
- **Strict Separation**: `BM-Realtime R2` (`mode: 'subtitle'`, `segRouteMode: 'legacy'`, T/X correction path) is strictly separated from `BM-Realtime R1` (live interpretation `model` seg route). **`compositeScore: null`**.
- **Governance & Spend**:
  - **Combined BYOK Spend (`BEL-397`)**: **`$0.174788` USD** (`<= $0.25` hard cap) — `M2b Real-SA v2` **`$0.114498`** + `BM-Realtime R2` **`$0.060290`** (includes all diagnostic + final live MT & dual blind judge calls on disk; nothing hidden).
  - **Free Credit Spend**: **`$0.00`** (`eval/bench/lib/byok.js` hard-blocks `bmg_` / `grant` / `bt-relay`).
  - **Human Semantic Review**: **`semanticHumanReview = 0`**, **`qualityPass = false`**. A 20-row blind human review sheet is exported at [`human-review-sheet-20.md`](human-review-sheet-20.md).
- **Result Artifacts**:
  - R2 Subtitles Ledger: [`bench/results/realtime-subtitles-v1.json`](../../../../bench/results/realtime-subtitles-v1.json) (`schema: belliedmonkey.bm-bench-realtime-subtitles.v1`)
  - M2b Real-SA v2 Ledger: [`bench/results/models/model-mt-nonfleurs-v2.json`](../../../../bench/results/models/model-mt-nonfleurs-v2.json) (`schema: belliedmonkey.bm-bench-model-mt-nonfleurs.v2`; Wave 1 `model-mt-nonfleurs-v1.json` kept intact)
  - Frozen M2b v2 Dataset: [`eval/bench/datasets/p-correct-nonfleurs-v2.json`](../../../../eval/bench/datasets/p-correct-nonfleurs-v2.json) (`16` zero-FLEURS / zero-ASCEND items)
  - Visual Chart (headless-Chrome inspected, zero overlap/clipping): [`bench/results/charts/bm-realtime-r2-subtitles.svg`](../../../../bench/results/charts/bm-realtime-r2-subtitles.svg)

![BM-Realtime R2 & M2b Real-SA v2](../../../../bench/results/charts/bm-realtime-r2-subtitles.svg)

---

## §0 Executive Summary & Self-Correction Notes

1. **`M2b` Real-SA Non-FLEURS v2 shatters v1's 3-way 100% synthetic ceiling.**
   - Wave 1 Phase 2 (`model-mt-nonfleurs-v1.json`) injected synthetic homophone typos, causing 3 of 4 models to tie at `100.0%`.
   - Upgrading to **16 zero-FLEURS / zero-ASCEND items** rendered silently to RMS-verified SNR `12–15 dB` room/music audio (`audioOrigin: deterministic-tts-to-sa`) and transcribed by **real on-device Apple `SpeechAnalyzer`** (EN WER `14.85%` [`34/229`], ZH CER `18.19%` [`131/720`]) cleanly separated all 4 models (`128/128` live `P_CORRECT` calls, `218/218` dual blind judge verdicts):
     - **`google/gemini-3.7-flash` (`93.8% ± 3.1pp`)** > **`qwen3.8-max` (`87.5% ± 3.1pp`)** > **`qwen-plus` (`81.3% ± 0.0pp`)** > **`deepseek-v4-flash` (`75.0% ± 3.1pp`, fastest `P50 717 ms`)**.
   - **Causal Verdict (`real-sa-modest-gemini-lead-below-fleurs-gap`)**: `gemini-3.7-flash` genuinely leads noisy-ASR repair on zero-FLEURS text, but by **`+6.3pp`** over runner-up `qwen3.8-max` — far narrower than Phase 1 FLEURS's `+33.4pp` gap (`80.6%` vs `47.2%`), confirming both real ASR-repair strength and Phase 1 FLEURS overlap inflation.

2. **`BM-Realtime R2` full-stack benchmark uncovered 6 real production subtitle bugs in unmodified code — led by a major `speech-bridge.swift` mid-stream `finalize(through:)` regression (`PROD-R2-03`).**
   - Running real on-device Apple `SpeechAnalyzer` at **exact 1.0× realtime pacing** (`--stream-bridge --pace-ms 100 --trail-silence-ms 500`, mirroring `app/native/speech-bridge.swift:1683-1699`) into unmodified `src/app/listen-model.js` (`mode: 'subtitle'`, `segRouteMode: 'legacy'`) + `app/listen-core.js` + `src/app/layout-caption.js` + live `deepseek-v4-flash` (`thinking: { type: 'disabled' }`):
     - **A/B Causal Proof of `PROD-R2-03`**: Against an identical zero-mid-cut Batch Apple SA control on the exact same 20 WAVs, `speech-bridge.swift`'s mid-stream `analyzer.finalize(through: cut)` (`rms > 0.012`, `vadMs = 400 ms`, `maxUtterMs = 5000 ms`) inflated Clean EN WER from **`4.82%` → `18.07%` (`+13.25pp`)**, Clean ZH CER from **`3.05%` → `8.40%` (`+5.35pp`)**, and Clean JA CER from **`7.02%` → `15.79%` (`+8.77pp`)**. Under `SNR 15 dB` and `SNR 8 dB` background music / dialogue (`music_bed`, `babble_cafe`, verified `±0.00 dB`), raw RMS stayed above `0.012` on **`100%`** of chunks, triggering **`100%` 5.0-second guillotine cuts** (`0` natural pause cuts) and collapsing E2E dual-judge pass rates to **`20%` (Clean) / `0%` (15 dB) / `0%` (8 dB)** despite `entity-check.js` staying `100% / 80% / 80%` and MT RTT P50 staying fast (`467 ms`).
     - **`PROD-R2-02` Blank-Bar Flashes**: `segBufferedText()` ignores `cutter.pending()` in `mode: 'subtitle'`, flashing the floating subtitle bar completely blank **`79` times across 20 clips** (`3.95` flashes/clip) and **`284` times across the 15-minute endurance stream**.
     - **15-Minute Endurance (`Track-S`, `915.88 s`)**: Real Apple SA processed `15.26 min` in **`23.74 s`** (`RTF 0.0259`, peak SA RSS **`60.41 MB`**); unmodified `listen-model.js` processed all `3,245` SA events (`214` final utterances, cleanly rolling-capped at `HISTORY_MAX = 200`, Node RSS `61.93 → 71.92 MB`) with **`0` silent dropped lines** and **`0` leaked timers** after session teardown.

3. **Benchmark Harness Self-Corrections Caught Before Final Run (Honest Audit Trail)**:
   - *Missing `caps.reasoning` in initial R2 diagnostic run*: First draft of `callLiveChat` omitted `thinking: { type: 'disabled' }` for `deepseek-v4-flash`, inflating completion tokens `10×` and causing `2` 2,000-token reasoning starvations on `SNR 8 dB`. Fixed to inject exact `ModelMt.paramsFor()` `caps.reasoning`; `pass P50` dropped `1,325 ms → 467 ms`, `failedLines` dropped `2 → 0`, and hourly DeepSeek cost dropped `$0.1694 → $0.0555/hr`.
   - *`ListenCore` virtual-clock isolation*: Loading `app/listen-core.js` outside the VM left `makeStreamCutter` (`STREAM_FLUSH_MS = 1200 ms`) and `makeIncremental` (`INC_WAIT_MS = 500 ms`) on host Node timers instead of the virtual clock, silently skipping `r2-clean-ja-02` flush. Fixed by executing `app/listen-core.js` and `extension/content/learn-rules.js` inside the same `vm.createContext` as `src/app/listen-model.js`.
   - *Uninitialized `AVAudioPCMBuffer` trailing silence*: Caught by reading [`human-review-sheet-20.md`](human-review-sheet-20.md) line-by-line, where unzeroed trailing silence frames caused Apple SA to emit spurious trailing `"you"` / `"はい"` tokens after `audioDurationSec`. Fixed by explicitly `memset`-zeroing every PCM channel in `sa-batch-mac.swift` and shortening trailing silence to `500 ms` (`> vadMs = 400 ms` without dead digital-zero hallucination).
   - *`HISTORY_MAX` rolling eviction in out-of-order tracking*: Fixed `computeRevisionChurn` to snapshot every emitted `(rid, text, tr)` before `HISTORY_MAX = 200` eviction and match via FIFO queues, eliminating false regression inflation on repeated endurance sentences.
   - *All cumulative API spend across diagnostic + final runs (`$0.060290` R2 + `$0.114498` M2b v2 = `$0.174788`) is reported in full without omitting prior calls.*

---

## §1 Part A — `M2b` Real-SA Non-FLEURS v2 (`model-mt-nonfleurs-v2.json`)

### 1.1 Dataset & Real On-Device Apple SA Baseline

- **Dataset**: [`eval/bench/datasets/p-correct-nonfleurs-v2.json`](../../../../eval/bench/datasets/p-correct-nonfleurs-v2.json) (`16` items = `8` EN→ZH-CN + `8` ZH-CN→EN; **`0` FLEURS**, **`0` ASCEND**).
  - Sources: `12` public items carried from `p-correct-nonfleurs-v1.json` (`3` UK OGL v3.0 + `9` Wikipedia CC BY-SA 4.0) + `4` new CC0-1.0 technical/news/proper-noun/numeric sentences (`nf-en-07`, `nf-en-08`, `nf-zh-07`, `nf-zh-08`).
- **Audio & Real SA Pipeline**: Synthesized silently via macOS `say -o` (zero speaker output, honestly tagged `audioOrigin: deterministic-tts-to-sa`), mixed deterministically with `music_bed` / `babble_cafe` at exact RMS-verified **SNR `12–15 dB`** (`maxAbsSnrErrorDb = 0.00 dB`), and transcribed by **real on-device Apple `SpeechAnalyzer`** (`sa-batch-mac.swift`, peak RSS `21.7 MB`):
  - **EN (8 items)**: Clean SA WER **`13.10%`** → Noisy (`12–15 dB`) SA WER **`14.85%` (`34/229`)**
  - **ZH (8 items)**: Clean SA CER **`16.53%`** → Noisy (`12–15 dB`) SA CER **`18.19%` (`131/720`)**
  - *Honest CER Caveat*: Four Wikipedia ZH items (`nf-zh-01/02/04/06`) preserved Traditional Chinese reference characters from `v1` while Apple `zh-CN` SA outputs Simplified Chinese, accounting for part of the raw `18.19%` character distance; actual ASR phonetic/proper-noun errors remain real and non-trivial across all 16 items.

### 1.2 Four-Model Live `P_CORRECT` Results (`N = 2`, Dual Blind Judges + `entity-check.js`)

| Model | Provider | M2b v2 Real SA (`n=16, N=2`) | `en→zh-CN` (`n=8`) | `zh→en` (`n=8`) | M2b v1 Synth (`n=12`) | Phase 1 FLEURS (`n=12`) | Fmt OK | `acceptCorr` | `entityCheck` Fail | P50 / P90 RTT |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| **`google/gemini-3.7-flash`** | OpenRouter | **`93.8% ± 3.1pp`** | `87.5%` | **`100.0%`** | `100.0%` | `80.6%` | `100%` | `93.75%` | **`0.00%`** | `2,737 / 4,878 ms` |
| **`qwen3.8-max`** | DashScope CN | **`87.5% ± 3.1pp`** | `87.5%` | `87.5%` | `100.0%` | `47.2%` | `100%` | `93.75%` | `6.25%` | `2,391 / 2,980 ms` |
| **`qwen-plus`** | DashScope CN | **`81.3% ± 0.0pp`** | `75.0%` | `87.5%` | `83.3%` | `47.2%` | `100%` | `87.50%` | **`0.00%`** | `2,774 / 3,619 ms` |
| **`deepseek-v4-flash`** | DeepSeek | **`75.0% ± 3.1pp`** | `75.0%` | `75.0%` | `100.0%` | `25.0%` | `100%` | `87.50%` | `6.25%` | **`717 / 1,218 ms`** |

- **Spend**: `$0.114498` USD (`$0.044233` across `128/128` translations + `$0.070265` across `218/218` dual blind judge calls, `$0.00` free credit).
- **Takeaway**: Real Apple SA errors cleanly break the v1 synthetic ceiling (`93.8% / 87.5% / 81.3% / 75.0%` instead of a 3-way `100%` tie). `gemini-3.7-flash` keeps #1 on genuine noisy-ASR repair (`+6.3pp` over `qwen3.8-max`, `0%` entity fail), while `deepseek-v4-flash` trades `-18.8pp` repair accuracy for **`3.8×` lower latency (`717 ms` P50)** — directly explaining why real-time subtitles benefit from a fast default paired with upstream ASR quality fixes (`PROD-R2-03`).

---

## §2 Part B — `BM-Realtime R2` Full-Stack Subtitles (`realtime-subtitles-v1.json`)

### 2.1 Test Matrix & Provenance

- **20 Short E2E Clips (`Track-P`, `185.75 s` total speech)**:
  - **Clean (`n = 10`)**: `4` EN→ZH-CN (`b1-en-1660/1661/1662/1665`, `real-human-fleurs`) + `4` ZH-CN→EN (`b1-zh-1660/1661/1662/1665`, `real-human-fleurs`) + `2` JA→ZH-CN (`b1-ja-01/02`, honestly tagged `deterministic-tts-to-sa` from shared Wave 1 corpus).
  - **SNR 15 dB (`n = 5`)**: Deterministic RMS-verified mixing (`±0.00 dB`, tol `<= 0.25 dB`) with `music_bed` (background music) and `babble_cafe` (film/podcast dialogue noise) across EN/ZH/JA.
  - **SNR 8 dB (`n = 5`)**: Heavy `music_bed` and `babble_cafe` mixing (`±0.00 dB`) across EN/ZH/JA.
- **Pipeline Under Test**: Real on-device Apple `SpeechAnalyzer` (`sa-batch-mac.swift --stream-bridge --pace-ms 100 --trail-silence-ms 500`, exact `speech-bridge.swift` VAD/finalize logic) → unmodified `src/app/listen-model.js` (`mode: 'subtitle'`, `segRouteMode: 'legacy'`) + `app/listen-core.js` + live BYOK `deepseek-v4-flash` (`thinking: { type: 'disabled' }`) → `entity-check.js` + calibrated dual blind judges (`unified-v1`, SHA `2fa67bbe`, `40/40` complete, `90.0%` inter-judge agreement).

### 2.2 Per-Condition Latency, Churn, ASR & E2E Accuracy Table

| Condition | Clips / Rows | Batch SA Control (EN / ZH / JA) | Prod Stream-Bridge SA (EN / ZH / JA) | `lat.firstVisible` P50 / P90 | `lat.pass` P50 / P90 | `lat.e2eStable` P50 / P90 | `revisionChurn` Mean / P90 | Blank-Bar Flashes | `MaxUtter%` (5s Guillotine) | `entity-check` No-Fail | Dual Judge E2E Pass | Silent Drops |
|---|---:|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| **Clean** | `10` / `21` | `4.82%` / `3.05%` / `7.02%` | **`18.07%`** / **`8.40%`** / **`15.79%`** | `1,100` / `1,800 ms` | `491` / `789 ms` | `494` / `1,019 ms` | `18.86×` / `26.0×` | **`36`** | `42.9%` (`70.0%` > 0.012) | `100.0%` (`10/10`) | **`20.0%`** (`2/10`) | `0` |
| **SNR 15 dB** | `5` / `14` | `7.32%` / `4.35%` / `11.11%` | **`26.83%`** / **`10.14%`** / `11.11%` | `2,000` / `2,000 ms` | `454` / `646 ms` | `456` / `534 ms` | `14.78×` / `16.5×` | **`22`** | **`100.0%`** (`100%` > 0.012) | `80.0%` (`4/5`) | **`0.0%`** (`0/5`) | `0` |
| **SNR 8 dB** | `5` / `12` | `9.76%` / `17.39%` / `11.11%` | **`29.27%`** / **`23.19%`** / `11.11%` | `2,000` / `2,000 ms` | `409` / `496 ms` | `499` / `511 ms` | `16.30×` / `17.5×` | **`21`** | **`100.0%`** (`100%` > 0.012) | `80.0%` (`4/5`) | **`0.0%`** (`0/5`) | `0` |
| **Overall** | `20` / `47` | — | — | **`1,300` / `2,000 ms`** | **`467` / `719 ms`** | **`494` / `1,205 ms`** | **`17.20×` / `20.0×`** | **`79`** | — | `90.0%` (`18/20`) | **`10.0%`** (`2/20`) | **`0`** |

### 2.3 Projected BYOK Cost per Hour of Subtitles

Measured live token rate across `185.75 s` (`47` subtitle rows): `8,451` prompt tokens + `1,183` completion tokens → **`163,791` prompt + `22,928` completion tokens/hour** (`thinking` disabled):

| Model | Provider / Role | Projected BYOK `$/hour` |
|---|---|---:|
| `qwen3.8-flash` | DashScope CN | **`$0.0098 / hr`** |
| `qwen-plus` | DashScope CN default | **`$0.0244 / hr`** |
| `deepseek-v4-flash` | DeepSeek BYOK (measured live) | **`$0.0555 / hr`** |
| `qwen3.7-plus` | QwenCloud Global | **`$0.0930 / hr`** |
| `google/gemini-3.7-flash` | OpenRouter | **`$0.1065 / hr`** |

---

## §3 Part C — `> 15-Minute` Long-Stream Endurance (`Track-S`, `915.88 s`)

- **Audio**: `915.88 s` (`15.26 min`, `>= 900 s`) continuous EN speech stitched from Wave 1 `b5-long-en-10m` in scratch (`audioOrigin: real-human-fleurs-stitched`; zero WAVs committed to git).
- **MT Cost**: `$0.00` (deterministic offline mock MT isolates SA + JS state-machine endurance stability without burning API spend).
- **Measured Endurance Results**:
  - **Apple `SpeechAnalyzer` (`sa-batch-mac.swift --stream-bridge`)**: Wall time **`23.74 s`** (**`RTF 0.0259`**, `38.6×` faster than realtime), Peak SA RSS **`60.41 MB`**, **`3,245`** streaming events (`2,786` volatile + `459` final), `184` pause finalizes + `78` `maxUtterMs` finalizes, `0` native dedup errors.
  - **Production `src/app/listen-model.js` (`mode: 'subtitle'`)**: JS replay wall **`105 ms`**, Node RSS **`61.93 → 71.92 MB`** (`+9.99 MB` across 15.26 min of subtitles), **`214` final utterances emitted** and cleanly rolling-capped to **`200` retained rows** (`HISTORY_MAX = 200`), `revisionChurn` **`14.78×`** (`3,162` visible updates), **`284` blank-bar flashes (`PROD-R2-02`)**, **`0` silent dropped lines**, **`0` failed lines**, **`0` leaked timers** after `end()` + `leave()`.

---

## §4 Part D — Display Contract & Three-Form-Factor Verification

1. **Responsive Layout Module (`src/app/layout-caption.js`, `6/6` = `100%` PASS)**:
   - Narrow (`iPhone 393×852 < 720px`): `chrome = compactPipPath`, `band = ""` (`PASS`).
   - Wide · iPad split (`438×1024 < 520pt`): `chrome = captionDesk`, `band = deskNarrow` (`PASS`).
   - Wide · iPad full (`768×1024` & `520pt` boundary): `chrome = captionDesk`, `band = deskWide` (`PASS`).
   - Wide · Mac (`1280×800 >= 720px`, `macLike = true`): `chrome = compactPipPath` (floating `MTSubtitleBar`), `band = ""` (`PASS`).
   - Non-subtitle conversation fallback: `compactPipPath` (`PASS`).
2. **Mac Floating Bar Line/Char Budget (`app/native/subtitle-bar.swift`, `47` live displayed subtitle rows)**:
   - Default `760 pt` (`innerMaxWidth = 716 pt`) at **`0.85×` / `1.0×` / `1.2×`**: **`100.0%` (`47/47`)** of translations fit within the 2-line budget (`0` tail truncations); **`95.74%` (`45/47`)** of originals fit within 1 line at `1.0×` (`byTruncatingHead` cleanly protects the 2 remaining long lines).
   - Minimum `320 pt` width (`innerMaxWidth = 276 pt`, `1.0×`): `59.57%` (`28/47`) within 2 lines (`19` cleanly tail-truncated with `truncatesLastVisibleLine = true`), `53.19%` originals within 1 line.
3. **Static Native Surface Audit (`100%` PASS)**:
   - `app/native/subtitle-bar.swift`: `.nonactivatingPanel` + `.floating` + `.fullScreenAuxiliary`, `trLabel.maximumNumberOfLines = 2` (`truncatesLastVisibleLine = true`), `origLabel.maximumNumberOfLines = 1` (`.byTruncatingHead`), `preferredMaxLayoutWidth = maxW`, alphanumeric meaningful-text filter, click-through escape menu, zero hardcoded copy.
   - `app/native/subtitle-pip.swift`: `canStartPictureInPictureAutomaticallyFromInline = true`, 4:5 `640×800` default aspect, `finals.count > 12` ring buffer, `pageSize = 3` skip pagination, alphanumeric filter, empty onboarding guard, 2× HiDPI resize redraw.
   - *Honest Scope Disclosure*: Live Mac Core Audio `ScreenCaptureKit` system-audio tap and physical iPhone `AVPictureInPictureController` visual/audio capture belong to a daytime `verify-app` (`DEV-01`) session and are NOT claimed here.

---

## §5 Part E — Six Real Production Subtitle Bugs Uncovered (Unmodified Code)

| ID | Severity | File & Line | Root Cause | Measured Evidence in This Run |
|---|---|---|---|---|
| **`PROD-R2-03`** | **High** | `app/native/speech-bridge.swift:1683-1699` | Mid-stream `analyzer.finalize(through: cut)` triggers on raw `rms > 0.012` (`-38.4 dBFS`, ignoring Silero neural VAD already computed on line 1661) and `maxUtterMs = 5000 ms`. Under background music/dialogue (`15 dB`/`8 dB`), RMS never drops below `0.012` → `100%` 5.0s guillotine cuts. Worse, A/B against Batch SA proves mid-stream `finalize(through:)` degrades Apple SA right-context decoding across the cut boundary and inserts spurious `.`/`。` mid-word (`中。过`, `京都へ向けて。出発します。`, `determinism., , ,`). | Clean EN WER **`4.82%` → `18.07%`**, ZH CER **`3.05%` → `8.40%`**, JA CER **`7.02%` → `15.79%`**; SNR 15/8 dB `chunks > 0.012` = **`100%`**, `MaxUtter` cuts = **`100%`**, E2E judge pass collapsed to `20% / 0% / 0%`. |
| **`PROD-R2-02`** | **High** | `src/app/listen-model.js:2428-2448,2900-2919` | `segBufferedText()` only reads `seg.pending()` (null in `mode: 'subtitle'` since `segRoute === 'legacy'`) and ignores `cutter.pending()`. When a non-terminal final enters `cutter`, `intakeFinal` deletes `partialBy[base]` and calls `refreshPartial()` → `subShow('', '', true)`. | **`79` blank-bar flashes** across 20 short clips (`3.95`/clip) and **`284` blank-bar flashes** across the 15-minute endurance stream, flashing the bar back to `"正在听系统声音…"` for up to `1.2 s`. |
| **`PROD-R2-01`** | **High** | `src/app/listen-model.js:2448,3526` | `refreshPartial()` hardcodes `subShow(partial, '', true)`, wiping any visible incremental `partialTr` back to `""` on the next volatile token; `inc.result` (`line 3526`) checks `if (text === partialRec)`, silently discarding paid incremental translations whenever any new volatile token arrives during API RTT. | Confirmed in deterministic offline trace (`incTranslateCalls = 1, incDiscardedOrOverwritten = 1`) and in live partial-pause windows. |
| **`PROD-R2-04`** | **Medium** | `src/app/listen-model.js:3123-3136` | `subFinal(row)` has no monotonic `rid` ordering guard against concurrent `passRow` completions. | **`1` live out-of-order regression** observed on `r2-clean-en-1665` when an earlier utterance's DeepSeek response resolved slower than the next utterance, overwriting `MTSubtitleBar` backwards. |
| **`PROD-R2-05`** | **Low** | `src/app/listen-model.js:3215` | `subtitleLabels()` substitutes `cfg.otherLang` (target translation language) instead of `cfg.myLang` (video ASR language) into `'正在下载{lang}识别资产 · {pct}%'`. | Observed live string **`"正在下载中文识别资产 · {pct}%"`** while initializing an **English → Chinese** subtitle session. |
| **`PROD-R2-06`** | **Low** | `app/listen-core.js:1552` | `makeStreamCutter`'s `TERM` regex lacks the `SEG_ABBR` abbreviation whitelist used in `hardCutSentences`. | Confirmed `Mr.` / `Dr.` / `p.m.` / `U.S.` split mid-sentence into standalone micro-subtitle rows and extra MT calls. |

---

## §6 Reproduction Commands

```bash
# 1. Offline & Dry-Run checks ($0.00, 100% silent, CI-safe)
node eval/bench/runners/realtime-subtitles.js --dry-run
node eval/bench/runners/realtime-subtitles.js --offline
node eval/bench/runners/model-mt-nonfleurs-v2.js --dry-run

# 2. Full Live Wave 2 BEL-397 Execution (macOS 26+ Apple SA + BYOK keys, <= $0.25 cap, $0 free credit)
node eval/bench/runners/model-mt-nonfleurs-v2.js --run --cap=0.15
node eval/bench/runners/realtime-subtitles.js --run --cap=0.25 --corpus-dir <wave1-asr-corpus-dir>

# 3. Validation, hygiene & test suite
npm run bench:validate
npm run boundary
gitleaks dir . --no-banner --redact -c .gitleaks.toml --exit-code 1
CI=1 npm test
```
