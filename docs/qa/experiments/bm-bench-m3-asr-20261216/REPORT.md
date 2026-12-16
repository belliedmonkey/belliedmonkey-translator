# BM-Bench v2 Wave 1 · BM-Model M3: Unified ASR / VAD / LID Model Benchmark

- **Date**: 2026-12-16 (Linear `BEL-393`)
- **Provenance**: `self-measured` · **Tracks**: `Track-P` (`public-open`), `Track-R` (`real-regression`, linked `BEL-379`), `Track-S` (`endpoint-stress`, `>10m` long audio)
- **Result Ledger**: [`bench/results/models/model-asr-v1.json`](../../../../bench/results/models/model-asr-v1.json) (`schema: belliedmonkey.bm-bench-model-asr.v1`, `compositeScore: null`)
- **Noise-Degradation Chart**: [`bench/results/charts/bm-model-m3-asr-noise.svg`](../../../../bench/results/charts/bm-model-m3-asr-noise.svg)
- **Frozen Corpus Manifest & Generator**: [`eval/bench/datasets/model-asr-public-v1.json`](../../../../eval/bench/datasets/model-asr-public-v1.json) + [`eval/bench/runners/build-asr-corpus.js`](../../../../eval/bench/runners/build-asr-corpus.js) (`68` standardized `16 kHz / 16-bit PCM mono` WAVs, `1,775.47 s` total; Wave 2 `BEL-396/397/401` shared corpus)
- **Unified Runner**: [`eval/bench/runners/model-asr.js`](../../../../eval/bench/runners/model-asr.js) (`npm run bench:asr`) + [`eval/bench/runners/sa-batch-mac.swift`](../../../../eval/bench/runners/sa-batch-mac.swift) + [`eval/bench/runners/local-asr-worker.py`](../../../../eval/bench/runners/local-asr-worker.py)
- **Total Spend**: **`$0.134634` USD BYOK** primary run (`$0.145634` session upper bound incl. `$0.011` aborted Gemini retry before Tier-1 100 RPD quota; hard cap `$0.30`; **`$0.00` free-credit spend**)
- **Human Audit Anchor**: `semanticHumanReview = 0`, `qualityPass = false` (automated WER/CER/MER/Entity-Recall aligned with `eval/baselines/asr/score.js` and `codeswitch-score.js`; never conflated with human blind evaluation or end-to-end UI playback).

![BM-Model M3 ASR Noise Degradation Curves](../../../../bench/results/charts/bm-model-m3-asr-noise.svg)

---

## 0. Executive Findings & Production Bugs Uncovered

1. **TWO High-Severity Live Production Bugs Caught in `gemini_transcribe` (`gemini-3.5-transcribe`)**:
   - **`PROD-STT-01` (`extension/content/request-shape.js:896`)**: `RequestShape.build('transcribe-gemini').extract(d)` returned empty string `""` on **`41/41` (`100%`)** live HTTP 200 transcriptions (`total_output_tokens > 0`), because Google Interactions API (`Api-Revision: 2026-05-20`) places transcript text under `d.steps[].content[].text` rather than `d.output_text` or `d.output`. File subtitles (`extractCuesGeminiWords`) still work because line 1023 walks `d.steps`, but `LearnSpeech.transcribe()` (Speaking exercises `说`) fails with `empty_transcript` after paying for tokens.
   - **`PROD-STT-02` (`extension/learn/speech-input.js:128-139`)**: `LearnSpeech.postAudio()` only encodes `audioDataUri` via `RequestShape.wantsAudioDataUri(fmt)` and never encodes `audioBase64` when `RequestShape.audioEncoding(fmt) === 'base64'`, causing `RequestShape.build('transcribe-gemini', ...)` to fail preflight with `error: 'no_audio'` (`0` requests sent). Selecting `gemini_transcribe` breaks both Speaking exercises and the Settings "Test" button before `fetch()`.
2. **Real Platform & Operational Hard Ceilings Observed Live**:
   - **Apple `SpeechAnalyzer` 5-Locale Cap (`SFSpeechErrorDomain Code=11`)**: After reserving 5 locales (`en-US`, `zh-CN`, `ja-JP`, `ko-KR`, `fr-FR`), macOS 27 rejected `de-DE` and `es-ES` with `"Too many allocated locales, 5 maximum"`. `th-TH` remains `unsupported` on Apple `SpeechTranscriber`.
   - **Google `gemini-3.5-transcribe` Tier-1 Rate Limits**: Hit live `HTTP 429` ceilings of **`10,000 input tokens/min`** (~400 audio-sec/min) and **`100 requests/day`**, leaving `41/68` items scored (including `6/6` clean EN, `6/6` clean ZH, `3/4` noisy EN, `1/4` noisy ZH, and a full **`10m 08.7s` EN long-audio pass at `2.30%` WER / `RTF 0.0293` / `-0.37pp` drift**).
   - **Local `Qwen3-ASR-0.6B-4bit` MLX Thai Hallucination Loop**: Despite crushing Apple SA on EN/ZH/code-switch and `>10m` stability (`$0`), `Qwen3-ASR-0.6B-4bit` mistranscribed `vol 58` Thai (`b4-vol58-th-01`) into **Vietnamese** (`100%` CER) and entered a **`12,663`-character infinite repetition loop** (`22,661%` CER) on alternating `ZH↔TH` turns (`b4-turn-zh-th-vol58`).
3. **Noise-Degradation Curves (`Clean → 20 → 10 → 5 dB` Real Human FLEURS, `±0.00 dB` RMS-Verified)**:
   - **English leader**: `openrouter_transcribe` (`openai/gpt-4o-mini-transcribe`, `$0.10/hr` exact billed) stayed virtually flat from Clean **`2.41%`** → 20 dB **`2.41%`** → 10 dB **`1.20%`** → 5 dB **`2.41%`**!
   - **Chinese & Code-Switch leader**: `qwen_asr` (`qwen-audio-3.0-asr-flash`, DashScope CN, `~$0.10/hr`) held ZH CER from **`0.00%`** → **`0.00%`** → **`0.76%`** → **`2.29%`** and led ASCEND human CS (`26.19%` MER, `90.9%` entity recall) and Tech CS (`3.13%` MER), though its `P90` latency spiked to **`8,093 ms`** (`P50 933 ms`).
   - **Best global cloud latency & bilingual-turn stability**: `qwencloud_asr` (`qwen3-asr-flash`, `GRANT_MODELS.stt`, `~$0.12/hr`) posted the fastest cloud `P50/P90` (**`650 / 756 ms`**) and dominated `vol 58` alternating bilingual turns (**`0.00%`** `EN↔ZH`, **`2.04%`** `ZH↔TH`).
   - **Classic `openai/whisper-1` (`$0.38/hr` exact billed) is dominated**: 3.8× costlier and 2–3× slower (`P50 2,031 ms`) than `gpt-4o-mini-transcribe` and `qwencloud_asr`, while degrading sharply on ZH under noise (`9.16% → 21.37%`, hitting **`50.0%` CER** on `babble_cafe` at 5 dB!).
   - **`babble_cafe` is the dominant Chinese ASR killer**: At SNR 5 dB, `road_car` low-freq rumble caused **`0.0%`** error on nearly all modern engines, whereas vocal-band `babble_cafe` drove ZH CER to `50.0%` (`whisper-1`), `40.6%` (`Apple SA`), `37.5%` (`Sherpa Zipformer`), and `21.9%` (`gpt-4o-mini-transcribe`), while `qwen_asr` (`6.25%`) and `qwencloud_asr` (`9.38%`) stayed resilient.
4. **Why Neural VAD (`Silero`) & Dual-Lane ECAPA LID Remain Non-Negotiable**:
   - Product fallback RMS VAD (`app/native/speech-bridge.swift:416`, `vadLevel = 0.012 = -38.42 dBFS`) jumped from **`0.00%`** silence false-alarm rate (Clean) → `13.91%` (20 dB) → **`91.28%`** (10 dB) → **`96.94%`** (5 dB), destroying pause-finalization under moderate noise (vs. `3.06%–4.28%` for a simple adaptive `+6 dB` floor). On quiet `-32 dBFS` pickup, speech recall fell to `49.9%` with **`0%`** pause-finalize hits.
   - Legacy `sherpa-onnx` Whisper-Tiny SLID (`MT_DEVICE_LID_WHISPER`) achieved `100%` on long 7–11s clips, **but dropped to `66.67%` (`4/6`) on 2.0s `vol 58` speech**, misclassifying real Chinese speech as **`th` (Thai)** and **`nn` (Norwegian Nynorsk)** — directly reproducing the `L-06` third-language failure mode guarded by `MTLidPolicy` (`18/18 PASS` live Swift verification).

---

## 1. Frozen 5-Bucket Audio Corpus (`model-asr-public-v1.json`, Shared w/ Wave 2)

All 68 clips are standardized `16 kHz / 16-bit PCM mono WAV` (`1,775.47 s`, `56.82 MB` materialized in scratch; zero WAV binaries in git). Clean speech sources are normalized to broadcast `-20.0 dBFS` active RMS prior to PCM16 quantization (raw FLEURS float32 recordings ranged down to `-60.6 dBFS`!), and all 24 Bucket 3 noisy clips were verified at **`0.00 dB` max `|measured - target|` SNR error** (`tolerance ±0.25 dB`).

| Bucket | Track | Items | Audio Origin (Never Blended) | Duration | Primary Metrics |
|---|---|---:|---|---:|---|
| **B1 Clean Multilingual** | `Track-P` | 24 | 12 real human `google/fleurs` (CC-BY-4.0: 6 EN + 6 ZH) + 12 deterministic macOS `say` (CC0: 2 each JA/KO/TH/FR/DE/ES) | 155.3 s | EN/FR/DE/ES WER; ZH/JA/KO/TH CER; Entity Recall |
| **B2 Code-Switching** | `Track-P` | 10 | 6 real human `CAiRE/ASCEND` (CC-BY-SA-4.0) + 4 deterministic tech ZH+EN (CC0) | 38.7 s | Mixed-Error Rate (`MER` via `codeswitch-score.js`), Han/Latin split |
| **B3 Graded SNR Ladder** | `Track-P` | 24 | 8 real human FLEURS anchors (4 EN + 4 ZH) × 3 SNR rungs (`20 / 10 / 5 dB`) across 4 deterministic profiles (`babble_cafe`, `road_car`, `room_reverb`, `music_bed`) | 220.9 s | Paired Clean → 20 → 10 → 5 dB WER/CER curves |
| **B4 Low-Level `vol 58` & Turns** | `Track-R` (`BEL-379`) | 8 | 5 attenuated human FLEURS (`-16 dBFS` `vol 58` + `-32 dBFS` quiet) + 1 TH `-16 dBFS` + 2 bilingual multi-turn streams (`EN↔ZH`, `ZH↔TH`, `-16 dBFS`) | 112.1 s | VAD recall / FAR / pause-finalize, SLID accuracy, turn ASR |
| **B5 Long-Audio Stability** | `Track-S` | 2 | 2 continuous stitched real human FLEURS streams (`b5-long-en-10m`: `608.68 s` / 56 segs; `b5-long-zh-10m`: `611.56 s` / 50 segs) | 1,220.2 s | Full rate, 1st-vs-2nd half drift (`pp`), omission %, RTF, Peak RSS |

---

## 2. Bucket 3: Paired Real-Human SNR Noise-Degradation Curves (`Clean → 20 → 10 → 5 dB`)

Exact same **4 EN + 4 ZH real human FLEURS anchors** (`1660 babble_cafe`, `1661 road_car`, `1662 room_reverb`, `1665 music_bed`). Lower is better.

| Engine (`deployment`) | OK / Att | EN Clean | EN 20 dB | EN 10 dB | EN 5 dB | ZH Clean | ZH 20 dB | ZH 10 dB | ZH 5 dB | P50 / P90 (ms) | $/Audio Hr |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| **`apple_speech_analyzer`** *(on-device `$0`)* | 61/68 *(7 unsup)* | 4.82% | 7.23% | 9.64% | 10.84% | 3.05% | 5.34% | 9.16% | 12.21% | **218 / 320** | **$0.00** |
| **`qwen3_asr_06b_mlx`** *(on-device `$0`)* | **68/68** | 3.61% | 3.61% | 8.43% | 8.43% | 0.76% | 0.76% | 3.82% | **3.05%** | **231 / 312** | **$0.00** |
| **`sherpa_zipformer_multilang`** *(on-device `$0`)* | 60/68 *(8 unsup)* | 18.07% | 19.28% | 30.12% | 19.28% | 19.85% | 35.11% | 39.69% | 30.53% | 506 / 919 | **$0.00** |
| **`qwen_asr`** *(`qwen-audio-3.0-asr-flash`, CN)* | **66/66** | 6.02% | 3.61% | 3.61% | 3.61% | **0.00%** | **0.00%** | **0.76%** | **2.29%** | 933 / 8,093 | `$0.102` *(est)* |
| **`qwencloud_asr`** *(`qwen3-asr-flash`, Global)* | **66/66** | 7.23% | 7.23% | 7.23% | 9.64% | 3.05% | 3.05% | 3.82% | 5.34% | **650 / 756** | `$0.120` *(est)* |
| **`openrouter_transcribe`** *(`gpt-4o-mini-transcribe`)* | **66/66** | **2.41%** | **2.41%** | **1.20%** | **2.41%** | 3.05% | 4.58% | 5.34% | 8.40% | 988 / 1,386 | **`$0.101`** *(OR)* |
| **`openrouter_whisper_1`** *(`whisper-1`, OR ref)* | **66/66** | 4.82% | 3.61% | 4.82% | 4.82% | 9.16% | 9.92% | 12.98% | 21.37% | 2,031 / 2,774 | `$0.383` *(OR)* |
| **`gemini_transcribe`** *(`gemini-3.5-transcribe`)* | 41/68 *(429)* | 3.61% | 3.39%* `(3/4)` | 3.39%* `(3/4)` | 3.39%* `(3/4)` | 2.29% | 3.13%* `(1/4)` | 0.00%* `(1/4)` | 0.00%* `(1/4)` | 3,378 / 3,767 | `$0.094` *(est)* |
| **`openai_transcribe`** *(OpenAI Direct)* | `probed-unavail` | — | — | — | — | — | — | — | — | — | `$0.00` *(HTTP 401)* |

*\*`gemini_transcribe` hit Google Tier-1 HTTP 429 (`10,000 input tokens/min` & `100 requests/day`); partial noisy counts are flagged explicitly and must not be compared directly to `4/4` cells.*

### Per-Profile Noise Breakdown at SNR 5 dB (EN WER / ZH CER)

| Engine | `babble_cafe` (EN / ZH) | `road_car` (EN / ZH) | `room_reverb` (EN / ZH) | `music_bed` (EN / ZH) |
|---|---:|---:|---:|---:|
| **`apple_speech_analyzer`** | 17.65% / **40.63%** | 0.00% / 0.00% | **18.18%** / 5.88% | 8.33% / 2.70% |
| **`qwen3_asr_06b_mlx`** | 0.00% / 12.50% | 0.00% / 0.00% | 4.55% / 0.00% | **25.00%** / 0.00% |
| **`sherpa_zipformer_multilang`** | 11.76% / **37.50%** | 5.00% / 21.43% | 22.73% / 38.24% | 33.33% / 24.32% |
| **`qwen_asr` (CN)** | **0.00% / 6.25%** | 0.00% / 3.57% | 4.55% / 0.00% | 8.33% / 0.00% |
| **`qwencloud_asr` (Global)** | 0.00% / 9.38% | 0.00% / 0.00% | 4.55% / 0.00% | **29.17%** / 10.81% |
| **`openrouter_transcribe`** | 0.00% / 21.88% | 0.00% / 0.00% | 4.55% / 0.00% | 4.17% / 10.81% |
| **`openrouter_whisper_1`** | 0.00% / **50.00%** | 0.00% / 0.00% | 18.18% / 0.00% | 0.00% / **32.43%** |

---

## 3. Bucket 1 (Clean 8-Language) & Bucket 2 (Code-Switching)

Human FLEURS (EN/ZH) and synthetic TTS (JA/KO/TH/FR/DE/ES) are kept strictly separated; ASCEND human CS (6) and Technical synthetic CS (4) are kept strictly separated.

| Engine | B1 Human EN WER (6) | B1 Human ZH CER (6) | B1 Synth JA / KO / TH CER | B1 Synth FR / DE / ES WER | B2 Human ASCEND MER (6) | B2 Synth Tech CS MER (4) | Entity Recall (EN / ZH / Tech CS) |
|---|---:|---:|---:|---:|---:|---:|---:|
| **`apple_speech_analyzer`** | 5.74% | 3.65% | 7.0% / 7.9% / `unsup` | 16.0% / `cap5` / `cap5` | 59.52% | 18.75% | 72.7% / 90.0% / 43.8% |
| **`qwen3_asr_06b_mlx`** | 2.46% | 0.52% | 8.8% / 1.6% / 22.1% | 4.0% / 17.4% / 0.0% | 33.33% | 14.58% | **100%** / **100%** / 62.5% |
| **`sherpa_zipformer_multilang`** | 15.57% | 20.83% | 10.5% / `unsup` / 13.9% | `unsup` | 54.76% | 30.21% | 63.6% / 60.0% / 6.3% |
| **`qwen_asr` (CN)** | 4.10% | **0.00%** | 5.3% / 6.4% / 8.2% | 0.0% / 4.4% / 0.0% | **26.19%** | **3.13%** | 90.9% / **100%** / 93.8% |
| **`qwencloud_asr` (Global)** | 5.74% | 2.08% | **0.0% / 0.0% / 0.0%** | **0.0%** / 4.4% / **0.0%** | **26.19%** | 9.38% | 90.9% / 90.0% / 75.0% |
| **`openrouter_transcribe`** | **1.64%** | 4.69% | 5.3% / **0.0% / 0.0%** | **0.0%** / 4.4% / **0.0%** | 47.62% | 9.38% | **100%** / 80.0% / 75.0% |
| **`openrouter_whisper_1`** | 4.10% | 6.77% | 5.3% / 6.4% / 12.3% | 12.0% / 13.0% / 6.5% | 38.10% | 22.92% | 81.8% / 90.0% / 87.5% |
| **`gemini_transcribe`** | 3.28% | 3.13% | 0.0%* / 13.3%* / *(429)* | *(429)* | 62.50%* | 9.38% | **100%** / **100%** / **100%** |

---

## 4. Bucket 4 (`vol 58` Low-Level, VAD & LID — Linked to `BEL-379`)

### 4.1 Low-Volume & Bilingual Turn-Taking ASR

| Engine | `vol 58` EN (`-16 dBFS`) | `vol 58` ZH (`-16 dBFS`) | `vol 58` TH (`-16 dBFS`) | Quiet EN (`-32 dBFS`) | Multi-Turn `EN↔ZH` (`-16 dBFS`) | Multi-Turn `ZH↔TH` (`-16 dBFS`) |
|---|---:|---:|---:|---:|---:|---:|
| **`apple_speech_analyzer`** | 8.11% | 5.56% | `unsup` | **0.00%** | 70.18% *(single-locale)* | 38.78% *(single-locale)* |
| **`qwen3_asr_06b_mlx`** | **0.00%** | **0.00%** | **100.0%** *(Vietnamese!)* | **0.00%** | 3.51% | **22,661%** *(12.6k-char loop!)* |
| **`sherpa_zipformer_multilang`** | 32.43% | 64.81% | 10.71% | 25.00% | 26.32% | 57.14% |
| **`qwen_asr` (CN)** | **0.00%** | **0.00%** | **0.00%** | **0.00%** | 66.67% | 14.29% |
| **`qwencloud_asr` (Global)** | **0.00%** | **0.00%** | **0.00%** | **0.00%** | **0.00%** | **2.04%** |
| **`openrouter_transcribe`** | **0.00%** | **0.00%** | **0.00%** | **0.00%** | 3.51% | 63.27% |
| **`openrouter_whisper_1`** | 2.70% | 1.85% | 10.71% | **0.00%** | 29.82% | 53.06% |
| **`gemini_transcribe`** | 2.70% | 5.56% | 23.21% | **0.00%** | 29.82% | 67.35% |

### 4.2 Product Energy-Gate Fallback VAD (`speech-bridge.swift:415-416, 1661-1689`)

- **Bucket 3 Noise Ladder False-Alarm Rate (Non-Speech Frames, `n=1,308`)**:
  - Product RMS Gate (`vadLevel = 0.012 = -38.42 dBFS`): Clean **`0.00%`** → SNR 20 dB **`13.91%`** → SNR 10 dB **`91.28%`** → SNR 5 dB **`96.94%`** (pause-finalize collapses!).
  - Adaptive Floor Baseline (`+6 dB` over 10th-percentile floor): Clean `11.54%` → SNR 20 dB **`3.29%`** → SNR 10 dB **`3.06%`** → SNR 5 dB **`4.28%`**.
- **Bucket 4 Threshold Sweep (`vol 58` `-16 dBFS` & Quiet `-32 dBFS`)**:
  - At `vadLevel = 0.012` (prod default): `vol 58` bilingual turns achieved `83.6%` speech recall / `0%` silence FAR / `100%` pause-finalize, whereas quiet `-32 dBFS` pickup dropped to **`49.9%` speech recall** and **`0.0%` pause-finalize hit rate**.

### 4.3 LID Verification (`MTLidPolicy` Swift Gate + Legacy Whisper-Tiny SLID)

- **`MTLidPolicy` Swift Suite (`app/native/lid-ecapa.swift` + `scripts/test-lid-policy.swift`)**: **`18/18 PASS`** (`L-01..L-06`, 0 failures).
- **Whisper-Tiny SLID (`MT_DEVICE_LID_WHISPER`, `P50 183 ms`, `Peak RSS 180.6 MB`)**:
  - Bucket 1 Clean 8-lang (full clips): **`100.0%` (`24/24`)**; Bucket 3 SNR 20/10/5 dB (full clips): **`100.0%` (`24/24`)**.
  - Bucket 4 `vol 58` **2.0-second speech window**: dropped to **`66.67%` (`4/6`)** — `b4-vol58-zh-01` misclassified as **`th` (Thai)** and `b4-vol58-zh-02` misclassified as **`nn` (Norwegian Nynorsk)**!
  - Bucket 4 Bilingual Turns: `1.0s` window **`87.5%` (`7/8`)**, full turn **`100.0%` (`8/8`)**.

---

## 5. Bucket 5: Long-Audio Stability (`> 10 min` Continuous Real-Human Streams)

| Engine | Stream | Duration | Status | Full Rate | 1st Half → 2nd Half | Drift | Omission Rate | Len Ratio | Wall Time | RTF | Peak RSS | Disconnects |
|---|---|---:|---|---:|---|---:|---:|---:|---:|---:|---:|---:|
| **`apple_speech_analyzer`** (`$0`) | `b5-long-en-10m` | 608.7 s | **ok** | **5.67%** | 6.62% → 4.72% | `-1.90pp` | **0.66%** | 0.994 | **7.74 s** | **0.0127** | **37.2 MB** | **0** |
| **`apple_speech_analyzer`** (`$0`) | `b5-long-zh-10m` | 611.6 s | **ok** | 11.63% | 11.66% → 11.60% | **`-0.06pp`** | 7.13% | 0.931 | **10.28 s** | **0.0168** | **38.8 MB** | **0** |
| **`qwen3_asr_06b_mlx`** (`$0`) | `b5-long-en-10m` | 608.7 s | **ok** | **5.09%** | 4.97% → 5.21% | `+0.24pp` | **0.90%** | 1.002 | 12.79 s | 0.0210 | 648.7 MB | **0** |
| **`qwen3_asr_06b_mlx`** (`$0`) | `b5-long-zh-10m` | 611.6 s | **ok** | **8.68%** | 10.16% → 10.63% | `+0.47pp` | 6.81% | 0.936 | 12.96 s | 0.0212 | 648.7 MB | **0** |
| **`sherpa_zipformer_multilang`** (`$0`) | `b5-long-en-10m` | 608.7 s | **ok** | 33.58% | 36.26% → 30.94% | `-5.31pp` | 24.47% | 0.767 | 39.41 s | 0.0647 | 775.0 MB | **0** |
| **`sherpa_zipformer_multilang`** (`$0`) | `b5-long-zh-10m` | 611.6 s | **ok** | 25.24% | 28.98% → 24.70% | `-4.28pp` | 11.47% | 0.923 | 41.49 s | 0.0678 | 775.0 MB | **0** |
| **`gemini_transcribe`** *(cloud)* | `b5-long-en-10m` | 608.7 s | **ok** | **2.30%** | 2.48% → 2.12% | **`-0.37pp`** | **0.57%** | 0.994 | 17.82 s | 0.0293 | — | **0** |
| **`gemini_transcribe`** *(cloud)* | `b5-long-zh-10m` | 611.6 s | `http-429` | — | *(Tier-1 10k TPM limit)* | — | — | — | — | — | — | 1 (`429`) |

---

## 6. Historical On-Device Archives (Honestly Separated, Not Blended)

- **SenseVoice INT8 (`e1_b1`, `status: "not-cached-locally"`)** — archived `2026-11-13` ([`sa-sv-36-llm-judge-20261113/INDEX.md`](../sa-sv-36-llm-judge-20261113/INDEX.md), [`mac-sv-36-f6ec838b-2026-11-13.json`](../../../../eval/baselines/asr/mac-sv-36-f6ec838b-2026-11-13.json)): `reviewed-36` EN WER `7.99%` (`29/363`), ZH CER `9.13%` (`57/624`), ASCEND MER `40.48%` (`17/42`).
- **SpeechBrain ECAPA-TDNN VoxLingua107 (`status: "not-cached-locally"`)** — archived `2026-10-08` ([`app/device-models.config.js`](../../../../app/device-models.config.js)): 1.0s two-way `98.3%`, single inference `5–15 ms`, `1` flip/session vs `27–36` for Whisper-Tiny; `MTLidPolicy` Swift boundary suite (`18/18`) re-verified live on `2026-12-16`.
- **Silero VAD ONNX (`status: "not-cached-locally"`)** — archived `2026-10-07` ([`docs/learning-design.md`](../../../learning-design.md) §9.6.1.4 & `BEL-19` `MTE1VadLock sil0.5_thr0.3_max8`).
- **Qwen3-ASR 1.7B-8bit & MOSS-Transcribe-Diarize (`BEL-239`)** — archived `2026-11-10` ([`models/qwen3-asr-mlx.md`](../../../../models/qwen3-asr-mlx.md)): `615` scored runs, `0` errors, `DFlash BLOCKED`.

---

## 7. Cost Ledger & Reproduction

| Engine | Calls OK / Att | BYOK Spend (USD) | Cost Source | Free-Credit Spend |
|---|---:|---:|---|---:|
| On-Device (`Apple SA`, `Qwen3-ASR 0.6B MLX`, `Sherpa Zipformer`, `Whisper-Tiny SLID`, `RMS VAD`, `MTLidPolicy`) | 249 / 264 | **`$0.000000`** | On-device | `$0.00` |
| `qwen_asr` (`qwen-audio-3.0-asr-flash`, CN) | 66 / 66 | `$0.015779` | Estimated list rate | `$0.00` |
| `qwencloud_asr` (`qwen3-asr-flash`, Global) | 66 / 66 | `$0.018480` | Estimated list rate | `$0.00` |
| `openrouter_transcribe` (`gpt-4o-mini-transcribe`) | 66 / 66 | `$0.015526` | Exact OpenRouter billed | `$0.00` |
| `openrouter_whisper_1` (`whisper-1`, OR) | 66 / 66 | `$0.059000` | Exact OpenRouter billed | `$0.00` |
| `gemini_transcribe` (`gemini-3.5-transcribe`) | 41 / 68 | `$0.025849` *(+`~$0.011` aborted retry)* | Estimated list rate | `$0.00` |
| `openai_transcribe` (Direct `whisper-1`) | 0 / 1 (`HTTP 401`) | `$0.000000` | Deactivated key probe | `$0.00` |
| **Primary Run Total (Session Upper Bound)** | **305 cloud + 249 local** | **`$0.134634` (`$0.145634` upper bound)** | **Cap `$0.30`** | **`$0.00`** |

```bash
npm run bench:asr -- --dry-run
node eval/bench/runners/build-asr-corpus.js --out /tmp/bm-bench-asr-corpus-v1
npm run bench:asr -- --run --cap=0.30 --corpus /tmp/bm-bench-asr-corpus-v1
npm run bench:validate
node test/bm-bench-asr.test.js
```

### Recommended Follow-Up Engineering Tickets (Out of Scope for Benchmark Commit)
1. **Fix `PROD-STT-01` (`extension/content/request-shape.js:896`)**: Make `transcribe-gemini` `extract(d)` walk `d.steps[].content[].text` as fallback when `d.output_text` / `d.output` are absent.
2. **Fix `PROD-STT-02` (`extension/learn/speech-input.js:128-139`)**: Pass `audioBase64` and `audioMime` when `RequestShape.audioEncoding(fmt) === 'base64'` so `gemini_transcribe` works in Speaking exercises and Settings Test.
3. **Evaluate adaptive noise-floor fallback in `MTDeviceVad`**: When `silero_vad.onnx` is unavailable, replace static `rms > 0.012` with adaptive floor tracking so moderate `10–20 dB` ambient noise does not trigger `91–97%` silence false alarms.
