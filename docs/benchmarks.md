# BM-Bench v1 · BelliedMonkey Translator Benchmark Suite

> **Measure everything we ship — and publish everything we reject.**
>
> `BM-Bench` is BelliedMonkey Translator's open, reproducible engineering benchmark suite across **five independent tracks**: live model & endpoint behavior, real-time speech interpretation, bilingual web layout, structured document parsing, and native App UI responsiveness. Every chart on this page is generated deterministically from machine-checked JSON ledgers (`bench/results/v1.23.6.json` + `build/perf-ledger.config.js`), never hand-copied.

<p align="center">
  <img src="../bench/results/charts/bm-bench-wins.svg" alt="BM-Bench v1.23.6 Measured Before-vs-After Engineering Wins" width="860">
</p>

---

## 1. Design Principles & Three-Track Corpus Taxonomy

Traditional translation apps either publish cherry-picked marketing demos or blend unrelated metrics into one meaningless score. `BM-Bench` enforces four hard rules in CI (`test/bm-bench.test.js` & `test/evaluations-index.test.js`):

1. **No blended composite score (`compositeScore === null`)** — live speech latency, webpage layout geometry, document table fidelity, and LLM translation quality are never averaged into one number.
2. **Strict provenance on every number** — always labeled `self-measured`, `third-party`, or `vendor-reported`.
3. **Permanent archive for negative results & self-corrections** — models we rejected (`Gemini 4 Live Translate`, `Gemini Transcribe Live 1`, `Hy-MT2 1.8B`, `Apple TranslationSession .lowLatency`, `Deepgram Nova-3`) and bugs we found in our own eval scripts stay permanently on record.
4. **Three explicit dataset tracks (never conflated):**
   - **`Track-P` (`public-open`)** — frozen open-licensed corpora (CC BY 4.0 FLEURS, CC BY-SA 4.0 ASCEND & Wikipedia hardset, UK OGL v3.0 DOCX/PDF) that anyone can download and reproduce.
   - **`Track-R` (`real-regression`)** — redacted real-device and site regressions (physical iPhone non-diag emit-gate replays, 45 real-site DOM layout fixtures, low-volume LID). *Note: the privacy-first real-user production failure catalog (`eval/baselines/samples.json`, `samples-0`) remains strictly `0` and is tracked separately in [`docs/baselines/README.md`](baselines/README.md).*
   - **`Track-S` (`endpoint-stress`)** — live API thinking-token / parameter sweeps and 16-cell WKWebView / Swift `/perf` responsiveness matrices.

---

## 2. Five-Track Status Matrix (`v1.23.6`)

| Track | Scope | Corpus | Status | Headline Self-Measured Facts | Full Evidence |
|---|---|---|---|---|---|
| **`BM-Model`** | Live API params, thinking-token tax, ASR/S2S, MT Pareto & TTS TTFA | `Track-P`, `Track-S` | `measured` (M1–M4 + M2b measured) | **79 live probes / 16 hosts**; **M2 9-model Pareto** (`$0.94` BYOK, `40`-item blind calibration `90.0%` agree / `87.5%` defect recall); **M2b Non-FLEURS Control** (`$0.071` BYOK): `gemini-3.7-flash`, `deepseek-v4-flash` (`692ms`) & `qwen3.8-max` tie **`100.0%`** (`qwen-plus` `83.3%`), implicating FLEURS overlap; **M4 TTS** (`$0.016` BYOK) caught CN `qwen-tts` 404 → `qwen3-tts-flash` (`13/13` voices 200) & `gpt-audio-mini` `3/6` chat-reply bypass (fixed in `BEL-388`) | [`bm-bench-phase2`](qa/experiments/bm-bench-phase2-20261216/REPORT.md) · [`bel388-tts-entity-fixes`](qa/experiments/bel388-tts-entity-fixes-20261216/REPORT.md) · [`bm-bench-m2-mt-pareto`](qa/experiments/bm-bench-m2-mt-pareto-20261216/REPORT.md) · [`docs/model-recommendations.md`](model-recommendations.md) · [`models/README.md`](../models/README.md) |
| **`BM-Realtime`** | Live Interpret & Live Subtitles E2E (kept separate) | `Track-P`, `Track-R` | `measured` (`zh/en` iPhone gate) | Physical iPhone (`DIAG_SYMS=0`, 4 rounds, `$0.0239`): `dup 0.00%`, `drop 4.08% → 0.76%`, `badCut 5.26% → 0.00%`, `fallback 10.53% → 1.33%`, `abbr2 1/4 → 4/4`, `lat.pass p50 2644 ms`; **218/218** Swift replay assertions | [`bel20-nondiag-effect-gate`](qa/experiments/bel20-nondiag-effect-gate-20261212/REPORT.md) · [`e2e-b2c-noise`](qa/experiments/e2e-b2c-noise-20261118/REPORT.md) |
| **`BM-Web`** | Bilingual webpages & video/podcast subtitles | `Track-P`, `Track-R` | `partial` (layout + 60s sim measured) | **45/45** real headless Chrome layout fixtures (`0` per-site selectors); **60s subtitle simulator** (`$0`, real `TranslationCore` + `SubtitleAdapter`): **`100%`** steady hit, `1,250ms` seek recovery, **`0`** silent drops, **`100%`** single-line budget across `9,908` checks, `0` same-lang leaks; 12-article CC BY-SA 4.0 corpus frozen | [`bm-bench-phase2`](qa/experiments/bm-bench-phase2-20261216/REPORT.md) · [`docs/baselines/forms/web.md`](baselines/forms/web.md) |
| **`BM-Docs`** | PDF, DOCX & OCR document reader | `Track-P` | `partial` (extract + 16-unit live MT) | Live extraction verified on **3/4 UK OGL v3.0 docs** (`973` units, `100%` anchor parity; DWP HTTP 503 logged); **16-unit `deepseek-v4-flash` pass** (`$0.0007` BYOK): **`16/16`** parity, **`7/7`** cell alignment, **`3/3`** list markers, **`16/16`** `entity-check.js` strict ok (`semanticHumanReview=0`) | [`bm-bench-phase2`](qa/experiments/bm-bench-phase2-20261216/REPORT.md) · [`docs/baselines/forms/documents.md`](baselines/forms/documents.md) |
| **`BM-UX`** | App UI responsiveness RT & Swift native `/perf` | `Track-S` | `measured` (12/16 Tier 0+1 cells) | Tier 0 1× **`74/74 OK` (`0 jank`, `0 LongTasks`)**; Mac Settings open **`185ms → 34ms` (`0 jank`, 5.4×)**; `tts-probe` main-thread **`85.9ms → 0.07ms` (1,400×)**; Keychain peak **`38.1ms → 0.03ms` (1,270×, `main=0`)** | [`docs/baselines/app-rt-before-after.md`](baselines/app-rt-before-after.md) |

---

## 3. Deep-Dive Charts (Generated from Source Ledgers)

### 3.1 Multi-Model App-Contract Translation Pareto (`BM-Model M2`, 10 Live Models)

Instead of quoting generic BLEU scores, `BM-Model M2` runs **9 live BYOK models across 4 providers** on BelliedMonkey's **3 exact production prompts** (`P_PAGE` webpage paragraphs, `P_CORRECT` real Apple SpeechAnalyzer noisy-ASR `T:/X:` repair+translate, and `P_SEG_PROMPT` streaming JSON segmentation with `force=true/false`) using our exact `build/model-params.config.js` request shapes, `N=3` repeats, deterministic `entity-check.js`, and calibrated dual blind judges (`openai/gpt-4.1-mini` + `qwen/qwen3-235b-a22b-2507`, **`$0.00` free credit**).

<p align="center">
  <img src="../bench/results/charts/bm-bench-mt-pareto.svg" alt="BM-Model M2 App-Contract Translation Quality vs Latency vs Cost Pareto" width="900">
</p>

| Model | Overall (`36 × N=3`) | `P_PAGE` (`18`) | `P_CORRECT` (`12`) | `P_SEG` (`6`) | `P_PAGE` P50 | Cost / 10k src chars | `entity-check` Fail | `威廉一世` Fidelity |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| **`google/gemini-3.7-flash`** *(OpenRouter)* | **89.8% ± 1.3pp** | 92.6% | **80.6%** *(see note)* | **100.0%** | 2,494 ms | `$0.0316` *(OR)* | 7.4% | 1/3 |
| **`google/gemini-helium`** *(OpenRouter, `minimal`)* | **79.6% ± 1.3pp** | 90.7% | 61.1% | 83.3% *(judge-a `Aerosmith`)* | 1,767 ms | `$0.0537` *(OR)* | 5.6% | 2/3 |
| **`qwen-plus`** *(DashScope)* | **76.9% ± 1.7pp** | 90.7% | 47.2% | 94.4% | 3,317 ms | `$0.0025` *(est)* | 5.6% | 0/3 |
| **`qwen3.8-max`** *(DashScope)* | **75.9% ± 1.7pp** | 96.3% | 47.2% | 72.2% | 3,071 ms | `$0.0116` *(est)* | **2.8%** | **3/3** |
| **`qwen3.8-flash`** *(DashScope)* | **75.0% ± 1.5pp** | 96.3% | 44.4% | 72.2% | 1,670 ms | **`$0.0011`** *(est)* | 8.3% | 0/3 |
| **`deepseek-v4-flash`** *(DeepSeek)* | **74.1% ± 1.3pp** | **98.1%** | 25.0% | **100.0%** | **979 ms** | `$0.0045` *(est)* | **2.8%** | **3/3** |
| **`google/gemini-3.1-flash-lite`** *(OpenRouter)* | **74.1% ± 1.9pp** | 87.0% | 47.2% | 88.9% | 1,786 ms | `$0.0253` *(OR)* | 6.5% | 0/3 |
| **`qwen3.7-plus`** *(QwenCloud)* | **73.1% ± 1.7pp** | 94.4% | 41.7% | 72.2% | 3,119 ms | `$0.0099` *(est)* | 11.1% | 0/3 |
| **`openai/gpt-5-mini`** *(OpenRouter)* | **68.5% ± 1.3pp** | **98.1%** | **16.7%** *(starved)* | 83.3% | 3,722 ms | `$0.0391` *(OR)* | 3.0% | **3/3** |

- **5 live production bugs caught by running M1/M2**:
  1. `openai/gpt-5-mini` (OpenRouter) starved `15/36` (`41.7%`) of `512`-token `P_CORRECT` calls on reasoning (`448–512` thinking tokens, 9 completely empty outputs).
  2. `google/gemini-3.1-flash-lite` matched `openrouter-thinking`'s `'google/gemini'` prefix, silently turning reasoning ON (`26,291` thinking tokens, inflating cost to `$0.0253/10k` and truncating a `P_SEG_PROMPT` JSON).
  3. `moonshot-kimi-k2.6` rejected our `temperature: 0.3` default (`HTTP 400: only 0.6 is allowed`).
  4. `dashscope-qwen-mt-turbo` returned `HTTP 404 model_not_found` on live DashScope.
  5. `google/gemini-helium` (OpenRouter) & `gemini-helium` (Direct) untuned starved the `2,000`-token translation budget (`HTTP 200`, `finish=length`, `0` output chars, `11.7s` / `$0.0154`); explicit `effort: minimal` zeroed thinking (`0/164` calls) and cut cost `7.2×` ([`bm-bench-gemini-helium-20261219/REPORT.md`](qa/experiments/bm-bench-gemini-helium-20261219/REPORT.md)).
- **Honesty caveats**: M2 baseline 9 models carry `semanticHumanReview = 40` (`draft-derived-human-approved`, `36/40 = 90.0%` dual-judge agreement, `14/16 = 87.5%` combined defect recall with `entity-check.js`, see [`AUDIT-CALIBRATION-HUMAN.md`](qa/experiments/bm-bench-m2-mt-pareto-20261216/AUDIT-CALIBRATION-HUMAN.md)); incremental `google/gemini-helium` (2026-12-19) carries `semanticHumanReview = 0` of its own under the same calibrated dual judges. **Phase 2 M2b Non-FLEURS Control follow-up** (`12` zero-FLEURS items × `4` models × `N=2`, `$0.0709` BYOK, `asrSource=synthetic-sa-homophone-noise`, `semanticHumanReview=0`): `google/gemini-3.7-flash`, `deepseek-v4-flash` (`692ms`, 3.1× faster) & `dashscope-qwen3.8-max` all tied at **`100.0%`** (`qwen-plus` `83.3%`, UK OGL `33.3%`), strongly implicating FLEURS overlap in Phase 1's `+33.4pp` gap (synthetic-ceiling caveat noted). Full reports: [`bm-bench-m2-mt-pareto-20261216/REPORT.md`](qa/experiments/bm-bench-m2-mt-pareto-20261216/REPORT.md) · [`bm-bench-phase2-20261216/REPORT.md`](qa/experiments/bm-bench-phase2-20261216/REPORT.md) · [`bm-bench-gemini-helium-20261219/REPORT.md`](qa/experiments/bm-bench-gemini-helium-20261219/REPORT.md).

### 3.2 Hidden Thinking-Token Tax Across Live LLM APIs (`BM-Model M1`)

Across 79 live probes on 15 API hosts, untuned defaults on reasoning-capable models routinely starve our output token budget (`HTTP 200`, `0` output characters) or stall for 20–120 seconds. Worse, **the parameter syntax is host-dependent and sometimes inverted**: sending OpenRouter's `reasoning: { effort: "low" }` to non-thinking models (`deepseek-v4-flash`, `ernie`, `mistral-small`) actually *turned thinking ON* and made them 2–3× slower.

<p align="center">
  <img src="../bench/results/charts/bm-bench-thinking-tax.svg" alt="Hidden Thinking-Token Tax Across Live Translation APIs" width="860">
</p>

### 3.3 Why We Rejected Flagship S2S & Local Models (`BM-Model M3`)

We test flagship launches against our shipped routes before adopting them — and keep every rejection public with exact datasets, costs, and caveats:

<p align="center">
  <img src="../bench/results/charts/bm-bench-rejected-vs-cascade.svg" alt="Head-to-Head Evaluations Behind Rejected Models" width="860">
</p>

| Candidate | Task | Verdict | Key Measured Reason | Record |
|---|---|---|---|---|
| **Gemini 4 Live Translate** | Real-time S2S translation | `rejected` | Trailed our research cascade (`BEL-340`, Shot 1 used cloud Qwen RT ASR — not on-device Apple SA) on ACL `en→zh` (`31.67` vs `34.04` chrF2) and FLEURS `zh→en` (`47.05` vs `54.85`, sentence win `17 vs 43`); `$2.21/hr` (`$21/1M` output); one-way `targetLanguageCode` only; unreachable in mainland China | [`models/gemini-4-live-translate.md`](../models/gemini-4-live-translate.md) |
| **Gemini Transcribe Live 1** | Cloud streaming ASR | `rejected` | Single session failed >10 min audio (6 meetings required 16-segment stitch); Chinese long audio threw WebSocket `1008`; higher deletions on AISHELL-4 vs `$0` on-device ASR | [`models/gemini-transcribe-1-live.md`](../models/gemini-transcribe-1-live.md) |
| **Hy-MT2 1.8B (GGUF)** | Local 1.8B text MT | `rejected` | 80/80 paired eval + 16-source bilingual human blind review favored `qwen3.7-plus` **10 to 3** (`2` tie, `1` unsure); same-SA GEMBA lagged `65.19` vs `76.42` | [`models/hy-mt2-1.8b.md`](../models/hy-mt2-1.8b.md) |
| **Apple TranslationSession (`.lowLatency`)** | On-device system MT side-arm | `rejected` | Lagged `qwen3.7-plus` on Mac & iPhone 14 Pro (`en→zh` COMET `85.32` vs `89.62`, `−4.30`) and cannot correct upstream ASR errors | [`models/apple-translation-lowlatency.md`](../models/apple-translation-lowlatency.md) |
| **Deepgram Nova-3** | Auto-language media STT | `rejected` | Returned `HTTP 200` with empty text for Chinese without `language=zh` and dropped Chinese in code-switching under `language=multi` | [`docs/model-recommendations.md`](model-recommendations.md) |

### 3.4 Cloud Realtime Voice Big-3 Head-to-Head (`BEL-418` / `BEL-421` / `BEL-422`, 2026-12-18)

We ran **Soniox (`stt-rt-v6`)**, **Google Gemini Live (`gemini-live-1` & `gemini-4-live-translate`)**, and **OpenAI GPT Realtime (`gpt-realtime-translate` & `gpt-realtime-2.1-mini` S2T/S2S)** on the exact same frozen 91-clip 16 kHz PCM16 corpus (Core 60 multilingual / code-switching / 5–10 dB noise / `-32 dBFS` / real HK Cantonese / prompt-injection adversarial / `zh-TW` purity + 10m/15.3m endurance + 60s silence & 170s idle probes; **`$5.92`** BYOK actual / **`$0.00`** free credit; **`semanticHumanReview = 0`**, **`qualityPass = false`**, calibrated with a **36-item / 191-candidate isolated read-only AI blind audit** at **`89.0%` agreement / `κ = 0.779`**).

<p align="center">
  <img src="../bench/results/charts/bm-realtime-big3-pareto.svg" alt="Cloud Realtime Voice Big-3 Short-Clip Quality vs 10m/15m Real Cost & Continuity Cliff" width="900">
</p>

<p align="center">
  <img src="../bench/results/charts/bm-realtime-big3-pitfalls.svg" alt="Seven Production Pitfalls Proven Live Across Soniox, Gemini Live, and OpenAI GPT Realtime" width="900">
</p>

- **Full reproducible report & ledger**: [`docs/qa/experiments/bm-bench-realtime-big3-20261218/REPORT.md`](qa/experiments/bm-bench-realtime-big3-20261218/REPORT.md) · [`bench/results/models/realtime-big3-v1.json`](../bench/results/models/realtime-big3-v1.json)
- **Ready-to-post bilingual growth kit (X / HN / V2EX / 知乎)**: [`docs/growth/bench-launch-kit/10-realtime-voice-big3-head-to-head.md`](growth/bench-launch-kit/10-realtime-voice-big3-head-to-head.md)

### 3.5 Offline TTS Hard-Sentence Regression & HF Open TTS Leaderboard Anchors (`BM-Bench Track-P`, `BEL-520`, 2026-12-24)

To keep offline TTS text normalization honest on real structured inputs, `BM-Bench Track-P` now freezes [`eval/bench/datasets/tts-hard-sentences-v1.json`](../eval/bench/datasets/tts-hard-sentences-v1.json) — **200 parallel items** (`2` per category × `20` categories × `5` langs `en/fr/es/pt/de`) sampled from [`hf-audio/gradium-hard-sentences-202610`](https://huggingface.co/datasets/hf-audio/gradium-hard-sentences-202610) (`CC BY 4.0`, attribution: Gradium 2026), paired with a **separate 32-item `CC0-1.0` 8-language companion set** (`zh/ja/ko/it/ru/ar/th/yue`) so 5-lang averages never mask non-covered languages.

#### Self-Measured: `PokkaCore 1.0.4 → 1.0.5` on Live Shipped `pokka-mini-web-bel505-v1.zip` (`135,163,535 B`, `$0.00`, `mosHumanReview = 0`)

- Pure CPU + Apple Accelerate AMX (zero Metal, zero Mimi cloning); XCFramework zip `+1.19 MiB` (`28.64 → 29.89 MB`, inside `<= +5 MB` gate, live on `device-models-3`); zero model re-upload needed; physical iPhone 14 Pro concurrent soak w/ `SenseVoice v4` + `pt_hard_v105` (`90.0 ms` TTFA / `11.0× RT`): **`527.39 MiB`** peak (`17.17%` Jetsam, `2,544.61 MiB` headroom), 15-cycle soak `175.67 MiB` steady (`+0.00 MiB` leak), `ja` TTFA **`72.5 ms` (`11.2× RT`)**.
- **Spoken-Form Normalized WER (`SF-WER`, `Parakeet TDT 0.6B v3`, ↓)** — both `ref` and `hyp` normalized with `pokka-core 1.0.5` (`NORMALIZER_VERSION = "5.0.2"`) to eliminate raw-digit vs spelled-word length distortion (self-normalizer circularity noted):

| Language (`n=40` each) | `v1.0.4` `SF-WER` | `v1.0.5` `SF-WER` | Delta (`pp`) | Note |
|---|---:|---:|---:|---|
| **`en`** | `23.88%` | **`5.22%`** | **`-18.66`** | Raw WER rose `65.92% → 74.16%` purely from spelling out dates/numbers |
| **`es`** | `39.77%` | **`8.60%`** | **`-31.17`** | `n.º 2026-0417` fixed (`84.6% → 0.0%`) |
| **`de`** | `38.19%` | **`11.37%`** | **`-26.82`** | `0,07 $` (`100% → 0%`), `09.10.2026` (`111% → 11%`) |
| **`fr`** | `27.53%` | **`14.76%`** | **`-12.77`** | `±0,5 %` & digit-by-digit phones fixed |
| **`pt` (raw → `1.0.5`)** | `36.00%` | **`16.22%`** | **`-19.78`** | Removing Swift `case "pt":` beat old Swift ablation **`24.67% → 16.22%`** (`-8.45 pp`, `17W/20T/3L`) |
| **5-lang Overall (`200`)** | **`32.95%`** | **`11.40%`** | **`-21.55`** | Paired **`117W / 76T / 7L`**; `currency/plain_dates/quantities/units` **`0.00%`** |

- **Separate 8-lang Companion Suite (`CC0-1.0`, never blended)**: `it/ru/ar` pass cleanly via Swift TN + Rust `1.0.5` `km/h`; `zh` fixes `10⁻¹²` & `React 19` (`v3.10` caught as `"V 三雕式"`); `ja` flags `¥1,234 / 07:05 / -3.5°C` follow-up gaps; `th` remains hard-refused (permanently `Paradee-Thai`); `yue` targets optional `desktop_pro` `pokka-q8`. Full report: [`bel520-pokka-v105-hardset-20261224/REPORT.md`](qa/experiments/bel520-pokka-v105-hardset-20261224/REPORT.md).

#### Third-Party Reference Anchors: Hugging Face Open TTS Leaderboard (`third-party`, 2026-12-23, 198 evals, built-in voices / no cloning)

*(Benchmark inclusion is decoupled from commercial shipping eligibility per project governance.)*

| Model | 10-Lang Err ↓ | A100 TTFA ↓ | EN (Apache-2.0) ↓ | 5-Lang Hard ↓ | License / Shipping Status |
|---|---:|---:|---:|---:|---|
| **Pokka** (421M) | **`3.03%` (#1)** | `13.5 ms` (#3) | **`1.44%` (#1)** | **`6.25%` (#1)** | Apache-2.0 · optional `desktop_pro` (`yue #1: 1.08%`, `th #3: 3.06%`) |
| **Pokka Mini** (120M) | **`3.09%` (#2)** | **`5.1 ms` (#1)** | **`1.50%` (#2)** | **`6.83%` (#2)** | Apache-2.0 · default 11-lang offline TTS (no Mimi) |
| **OmniVoice** (0.6B) | `3.51%` (#3) | — | — | — | `benchmark-reference-only · non-commercial` (CC BY-NC 4.0) |
| **Drama-3** (35B) | `4.43%` (#4) | — | — | — | `benchmark-reference-only · non-commercial` (35B server-class) |
| **VoxCPM2** (2B) | `5.26%` (#5) | — | — | `18.21%` (#4) | Apache-2.0 · server/desktop anchor |
| **Qwen3-TTS 1.7B** | `5.59%` (#7) | `22.0 ms` (#7) | — | — | Apache-2.0 · server/desktop anchor |
| **ZONOS3-Mini** | — | `12.1 ms` (#2) | `2.48%` (#6) | `14.22%` (#3) | Apache-2.0 · comparison anchor (`1.06 GB` GGUF excluded from mobile default) |
| **Paradee-8M-v1.3** (8.5 MB, 4-lang) | — | — | `1.93%` (#4) | — | Apache-2.0 · ultra-light English comparison anchor |
| **`phonon-40m-de` / `phonon-40m-es`** | — | — | — | — | `benchmark-reference-only · non-commercial` (CC BY-NC 4.0; DE `1.98%` #1, ES `1.90%` #1) |
| **`neutts-mini-1`** (9-lang) | — | — | — | — | `benchmark-reference-only · $1M ARR cap` (ES `2.12%` #2 vs Pokka Mini `2.30%` #3) |

---

## 4. Scientific Eval Lessons Baked Into `BM-Bench`

Six hard-won methodology findings from our reproducible QA experiments ([`docs/qa/experiments/README.md`](qa/experiments/README.md)) govern every future benchmark run:

1. **Upstream ASR is the dominant bottleneck (`e2e-b1`)** — Gold-transcript input passed `36/36`, whereas product-ASR input fell to `22/36`. Every end-to-end speech run logs intermediate ASR text for stage attribution.
2. **Asymmetric judge prompts bias scores by ~8pp (`e2e-b1b`)** — Showing an extra "WHAT THE SYSTEM HEARD" block only to the ASR arm depressed meaning preservation from `66.2%` to `58.3%` (`14/36` vs `22/36`). All A/B judges use byte-identical prompts.
3. **LLM judges have a systematic proper-noun blind spot (`e2e-b1c` / `e2e-b2`)** — Even with two independent judges (union TPR `14/17`), all 3 misses were names, brands, and titles. Deterministic [`entity-check.js`](qa/checks/entity-check.js) runs at `$0` on every sample and caught `Glen Cushing → 格伦·卡辛` missed by both judges on gold input.
4. **`seed=42` at `temperature=0` is ignored by live LLM APIs (`e2e-b2c`)** — 120 live probes proved endpoints accept `seed` with HTTP 200 yet return 2–5 distinct outputs in 6 repeats (`SE = ±3.4pp` at `N=1`). Formal MT runs require `N≥3` repeats aggregated via [`repro-aggregate.js`](qa/checks/repro-aggregate.js) reporting `mean ± SE` and `unstableItems`.
5. **Offline file harnesses mismeasure live streaming latency (`BEL-112`)** — File-fed SpeechAnalyzer measured `~12s` while real Debug App mic measured `p50 1.32s / p90 2.19s`. Live latency is only measured on clean non-diagnostic builds (`DIAG_SYMS=0`).
6. **Honest boundaries beat inflated claims (`SUP-13`)** — Every suite explicitly states what is *not* yet covered (`semanticHumanReview` counts, Tier 2 USB real-device RT pending, M2 40-item blind human sheet queued, M4 TTS MOS planned).
7. **Consecutive `Pass^k` reliability & 100-utterance snowball risk (`BEL-530`)** — Mean `passRate` hides unstable flip-flop items. Offline `$0` replay of M2 (`N=3`) via [`repro-aggregate.js`](qa/checks/repro-aggregate.js) and [`audit-eval-hardening.js`](../eval/bench/runners/audit-eval-hardening.js) (`bench/results/eval-hardening-v1.json`) revealed a **`−10.2 pp`** drop on `openrouter-gemini-3.1-flash-lite` (`74.1%` mean → `63.9%` `Pass^3`, `6` unstable items) and inverted mid-pack rankings (`deepseek-v4-flash` tied `qwen-plus`/`qwen3.8-max` at `69.4%` `Pass^3` with fewer unstable items); on `BM-Realtime`, `dropRate` `4.08% → 0.76%` translates to a `100`-utterance session failure probability of `98.4% → 53.4%` (`1 − (1−p)^100`), while `badCut` `5.26% → 0.00%` dropped session risk from `99.5% → 0.0%`.
8. **Bidirectional judge audit (FP/FN) + binary release gate vs. order-swapped Pairwise (`BEL-530`)** — Release gates stay strictly binary (7-dimension all-pass checklist + `$0` `entity-check.js` hard veto — never a blended `1–5` average). Judge calibrations (`reconcile-audit.js`) report stratified **False-Pass / 误放** (`3/16 = 18.8%` dual judges → `2/16 = 12.5%` with `entity-check.js`; `judge-a` alone `10/16 = 62.5%`) and **False-Fail / 误杀** (`1/24 = 4.2%`) alongside verdict-stratum error rates. Post-gate subjective tie-breaking uses blind Pairwise comparison with mandatory **A/B order swap** (`aggregatePairwiseSwap`, `minConsistency ≥ 85%`), discarding position-biased flips.
9. **Living corpus quarantine registry (`BEL-530`)** — Contaminated, ambiguous, or superseded benchmark items are tracked explicitly in [`eval/bench/datasets/quarantined-items.json`](../eval/bench/datasets/quarantined-items.json) (machine-validated by `npm run bench:validate`), formally quarantining Phase 1 FLEURS `P_CORRECT` overlap (`Q-01`), pinning `AUD-26` (`Q-02`), and marking synthetic `M2b v1` superseded by real-SA `M2b v2` (`Q-03`).
10. **Single-variable harness ablation gate against `HarnessTax` (`BEL-530`)** — Every prompt, TN, or harness change is evaluated at fixed model + corpus via `evaluateHarnessAblation()`: any change that regresses `Pass^k` OR inflates cost `> 1.5×` for `< +5 pp` `Pass^k` gain is rejected (validated against the real `BEL-386` thinking-prefix fix: `0.44×` cost / `0.68×` latency at non-negative `Pass^k` → `adopt_cost_win`). Every model decision card reports the full **6-tuple** (`taskSuccessPct`, `consecutivePassPowKPct`, `unitCost`, `latency`, `sideEffects`, `humanFallbackNote`).

---

## 5. Reproducing & Verifying Locally

Zero external dependencies beyond Node.js ≥ 20:

```bash
npm run bench:status          # Print all 5 BM-Bench tracks, Phase 2 ledgers & Phase 3 toolchain status
npm run bench:validate        # Validate schema, history baseline, SVG charts & dual-site JSON bundles
npm run bench:build           # Regenerate bench/results/charts/*.svg from source ledgers
npm run bench:diff            # Compare version ledgers (--from / --to / --format md|json / --svg <path>)
npm run bench:site-data       # Export deterministic global & China-compliant JSON site bundles (--check)
npm run bench:marketing -- --stdout  # Generate growth-spec-guarded multi-channel release drafts
npm run bench:model -- --candidate deepseek-v4-flash --dry-run  # 48h Day-1 candidate plan ($0)
npm run bench:export-png      # Render 2x Retina PNG scorecards to bench/results/charts/png/ (gitignored)
npm run bench:web -- --dry-run       # Verify BM-Web offline 60s subtitle simulator & corpus ($0)
npm run bench:docs -- --dry-run      # Verify BM-Docs UK OGL v3.0 frozen catalog ($0)
npm run bench:tts -- --dry-run       # Verify M4 TTS channels & $0 free-credit guard
npm run bench:nonfleurs -- --dry-run # Verify M2b zero-FLEURS P_CORRECT control set ($0)
node eval/baselines/check.js  # Verify 12x11 source wiring inventory & BEL-251 audit locks
npm test                      # Run full unit suite incl. bm-bench, bm-bench-phase2 & bm-bench-phase3
```

### Submitting a Community Model Benchmark PR

Want to benchmark a new LLM, ASR, or TTS model against our exact prompts, wire formats, and `build/model-params.config.js` rules? Follow the full step-by-step guide in [**`bench/CONTRIBUTING.md`**](../bench/CONTRIBUTING.md) and open a PR using [`.github/PULL_REQUEST_TEMPLATE/model-benchmark.md`](../.github/PULL_REQUEST_TEMPLATE/model-benchmark.md):
1. Preview your exact call plan and estimated budget offline at `$0.00`: `npm run bench:model -- --candidate <slug> --dry-run` (or `node scripts/perf-probe.js` for endpoint parameters).
2. Run with your **own BYOK key** (`freeCreditSpendUsd === 0`; `grant` / `bmg_` tokens are hard-blocked), `N ≥ 3` repeats (`mean ± SE`), and deterministic `entity-check.js`.
3. Scrub all API keys, personal paths, and PII, archive `REPORT.md` + `result.json` + `MANIFEST.json` + `SHA256SUMS`, and verify `npm run bench:build && npm run bench:site-data && npm run bench:validate && npm run boundary`. Both positive and negative results are welcome.

---

## 6. Full Archive Index

- **Community model benchmark PR guide**: [`bench/CONTRIBUTING.md`](../bench/CONTRIBUTING.md) · PR template: [`.github/PULL_REQUEST_TEMPLATE/model-benchmark.md`](../.github/PULL_REQUEST_TEMPLATE/model-benchmark.md)
- **Master catalog of all 7 evaluation tracks**: [`docs/evaluations.md`](evaluations.md)
- **Live provider parameter & latency ledger (79 probes)**: [`docs/model-recommendations.md`](model-recommendations.md)
- **Candidate & rejected model records**: [`models/README.md`](../models/README.md)
- **Reproducible QA & E2E experiments**: [`docs/qa/experiments/README.md`](qa/experiments/README.md)
- **App responsiveness RT before-vs-after report**: [`docs/baselines/app-rt-before-after.md`](baselines/app-rt-before-after.md)
- **12×11 wiring inventory & real-user-failure audit protocol**: [`docs/baselines/README.md`](baselines/README.md)
- **Historical 2026-11 industry waterline snapshot**: [`docs/benchmark-waterlevel.md`](benchmark-waterlevel.md)
