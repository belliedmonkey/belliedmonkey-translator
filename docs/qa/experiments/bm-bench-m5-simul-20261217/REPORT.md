# BM-Bench v2 Wave 3 · `BM-Model M5`: Dedicated Text MT × Realtime SimulMT × End-to-End S2S Benchmark (`BEL-395`)

> **Honest Provenance & Governance Envelope (`SUP-13`)**
> - **Experiment ID**: `bm-bench-m5-simul-20261217` · **Linear**: `BEL-395` · **Date**: `2026-12-17`
> - **Strict Sub-Table Separation**: **`M5a` (Dedicated Text MT)** and **`M5b` (Realtime SimulMT & End-to-End S2S)** are reported in two strictly non-blended sub-tables (`compositeScore: null`).
> - **Execution & Silence**: **100% Silent Execution** (zero speaker playback, zero microphone capture). Live M5a calls ran over BYOK endpoints + free Google Web Translate; M5b Cascade `StreamLAAL` / `LAAL` was derived directly from committed silent Apple `SpeechAnalyzer` + production `listen-model.js` ledgers (`realtime-listen-v1.json`, `realtime-subtitles-v1.json`, `bm-bench-wave2-bugfix-rebench-20261217`).
> - **Provenance Taxonomy**: Every row is explicitly tagged `self-measured`, `archival-self-measured`, `vendor-reported`, or `unreachable`. Zero fabricated scores.
> - **Human Review Status**: **`semanticHumanReview: 0`**, **`qualityPass: false`** (automated calibrated dual blind LLM judges + deterministic `entity-check.js` + deterministic `zh-TW` Traditional-vs-Simplified purity gate are NOT a substitute for bilingual human review).
> - **Live Spend**: **`$0.118569 USD` BYOK** (`$0.009282` translations + `$0.109287` dual blind judges + `$0.00` probes; hard cap **`$0.35 USD`**) · **Free Credit Spend**: **`$0.00`** (`Byok.assertNotFreeCredit` enforced on every outbound request).
> - **Self-Correction (`2026-12-19`, `SUP-13`)**: The initial `2026-12-17` M5b row misattributed sister model `Gemini Transcribe Live 1` (`BEL-348`) `>10m WS 1008` failure (`0%`) to `Gemini 4 Live Translate` (`BEL-340`) and cited an estimated `~$1.51/hr` vendor rate. In reality `BEL-340` had `zh→en` long-session `n=0`, and follow-up `BEL-421` (`2026-12-18`) directly measured `gemini-4-live-translate` surviving a single `10.19m` `zh→en` session with **`0` disconnects (`100%`, `2nd/1st=0.992`, 424 resumption handles)** at an exact linear **`$2.205/hr`** (`25 in + 25 out` tok/s). The `rejected` verdict stands on accuracy, cost (`25–200×` cascade), one-way `targetLanguageCode` mismatch, CN unreachability, and cloud audio upload.
> - **Machine Ledger & Chart**: [`bench/results/models/model-simul-v1.json`](../../../../bench/results/models/model-simul-v1.json) · [`bench/results/charts/bm-model-m5-simul.svg`](../../../../bench/results/charts/bm-model-m5-simul.svg)

![BM-Model M5 Dedicated Text MT vs Realtime SimulMT and S2S](../../../../bench/results/charts/bm-model-m5-simul.svg)

---

## 1. Executive Summary & Actionable Findings

`BM-Model M5` answers two product architecture questions with hard numbers instead of vendor claims:
1. **M5a (Dedicated Text MT vs. Shipped General Chat LLMs & Free Google)**: Do specialized text-MT models (`qwen-mt-flash`, `qwen-mt-plus`, `qwen-mt-uni`, `doubao-seed-translation-250915`) beat BelliedMonkey's shipped General Chat LLMs (`deepseek-v4-flash`, `qwen3.7-plus`, `qwen-plus`) or the zero-config free Google Web Translate baseline across 6 language pairs (`en↔zh-CN`, `en→zh-TW`, `ja/ko/de/fr→zh-CN`)?
2. **M5b (Realtime SimulMT & End-to-End S2S vs. On-Device SA Cascade)**: Can cloud S2S (`Gemini 4 Live Translate`, `OpenAI Realtime`) or streaming SimulMT (`Hy-SimulMT`, `Confucius4-T3PO`) beat BelliedMonkey's post-`BEL-408` on-device Apple `SpeechAnalyzer` + `MTUtteranceFinalizer` cascade once latency (`StreamLAAL`/`LAAL`), `>10m` survival, hourly cost, China reachability, and on-device audio privacy are evaluated together?

### Headline Conclusions

1. **M5a — `deepseek-v4-flash` matches dedicated MT speed while beating dedicated MT on completeness & contract versatility**:
   - **`deepseek-v4-flash`** (shipped BYOK Chat LLM control) achieved **`95.83%` (`23/24`)** dual-judge pass, **`100.0%` (`24/24`)** `entity-check.js` strict pass (only model to hit `100%`), **`4/4` (`100%`)** strict `zh-TW` script+lexical purity (`16/16` Taiwan IT terms, `0` leaks), and **`P50 362 ms / P90 454 ms`** (`$0.0055/10k chars`, Global + China direct) — while also supporting custom prompts (`BEL-322`), noisy-ASR `P_CORRECT`, and `P_SEG_PROMPT`.
   - **`qwen-mt-flash`** (shipped `qwen_mt` default, `BEL-386`) is the **fastest (`P50 335 ms / P90 375 ms`) and cheapest paid model (`$0.0019/10k chars`, 2.9× cheaper than DeepSeek)** with **`4/4` (`100%`) strict `zh-TW` purity** and `91.67%` (`22/24`) dual-judge pass — a strong pure-text webpage option, though structurally unable to accept custom prompts or ASR repair (`translate-compat` forbids `system` role).
   - **`qwen-mt-plus`** hit `95.83%` (`23/24`) and `4/4` `zh-TW` purity at `445 ms` / `$0.0058/10k chars` — slightly slower and pricier than `deepseek-v4-flash` without Chat LLM prompt flexibility.
2. **Three High-Impact Real-World Dedicated MT Defects Uncovered Live**:
   - **`doubao-seed-translation-250915` (`rejected`, archived in [`models/doubao-seed-translation.md`](../../../../models/doubao-seed-translation.md))**: Failed **`0/4` (`0%`)** on `zh-TW` purity under its only supported Traditional code (`zh-Hant`; `zh-TW` returns HTTP 400), leaking **14 distinct Mainland Simplified characters** (`业`, `软`, `溃`, `纤`, `络`, `输`, `迟`, `应`, `写`, `级`, `帧`, `体`, `换`, `办`) and Mainland terms (`操作系統`, `文件`, `打印機`) inside Traditional sentences; also suffered a **10× numeric drop** (`4,200억 원 → 420 亿韩元`) on Korean and a **hallucination** (`450 trajets quotidiens → 至今已安全运行 450 天`) on French (`79.17%` judge, `1,105 ms` P50, requires non-standard `/api/v3/responses` `translation_options` dialect).
   - **`qwen-mt-uni` (`wire-format.js` prefix collision + 100% `zh-TW` silent echo)**: Returned **`HTTP 400`** (`InvalidParameter: missing required field: input.target_lang`) on shipped `compatible-mode` `translate-compat` despite matching `wire-format.js`'s `qwen-mt` prefix; when measured via DashScope's native `/api/v1/services/aigc/multimodal-generation/generation` endpoint, it passed `en↔zh-CN`/`ja`/`ko` (`4/4` each) yet returned **`HTTP 200` + verbatim untranslated English source echo on `4/4` (`100%`) of `en→zh-TW`** (`zh-TW` / `zh-tw` / `Traditional Chinese` all echo; `zh-Hant`/`zh_tw`/`cht` return HTTP 400).
   - **`google-web-free` (`$0.00` baseline)**: Strong semantic baseline (`95.83%` judge, `4/4` `zh-TW` script purity, `$0.00`), but leaked Mainland terms (`硬件`, `視頻`, `質量`) on `m5-en-zhtw-04` (`3/4` lexical purity, `81.25%` Taiwan terms), ran **3.4–3.7× slower** (`P50 1,233 ms / P90 2,113 ms`), failed long-text GET probe at `16,000` chars (`HTTP 400` HTML error page; `2,000` & `6,000` chars returned HTTP 200), and is unreachable in mainland China.
3. **M5b — On-Device Apple `SpeechAnalyzer` Cascade beats Cloud S2S on every engineering red-line except first-packet streaming onset**:
   - Post-`BEL-408` `MTUtteranceFinalizer` lifted `R2` Live Subtitles to **`85.0%` E2E pass (`100%` Clean / `80%` 15 dB / `60%` 8 dB)**, **`100%` 15-minute survival (`915.88s`, `0` drops, `0` guillotine cuts)**, **`$0.0555/hr`** (`$0.0244/hr` CN `qwen-plus`), **China direct reachability**, and **`audioLeavesDevice: false`**.
   - Whole-sentence cascade `LAAL` on 3s/5s conversational turns is **`4.27s / 6.27s`** (`R2` Subtitles DeepSeek; `firstVisible` source text appears at **`1.30s`**) and **`5.00s–6.91s`** (`R1` Listen DeepSeek / `qwen3.7-plus`; `firstVisible` **`1.08s`**), trading higher whole-sentence lagging for zero mid-sentence guillotine corruption (pre-`BEL-408` 5s guillotine had lower `3.69s` `StreamLAAL` only by chopping clips into broken fragments at `10%` E2E pass!).
   - By contrast, `Gemini 4 Live Translate` (`BEL-340`, `rejected`) posted fast Core A audio `startOffset` (`1.34s`) and survived `10.19m` cleanly in follow-up `BEL-421` (`0` disconnects, `2nd/1st=0.992`; correcting an earlier M5b note that misattributed sister `BEL-348` `gemini-transcribe-1-live`'s WS `1008` fail), yet lost head-to-head quality (`31.67 vs 34.04` ACL vs research cascade, `47.05 vs 54.85` FLEURS `17 vs 43`; `BEL-421` Gap 40 `50%` & 10m `4/8` alignment-corrected / `2/8` raw), costs **`$2.21/hr`** (`25–200×` cascade, exact linear `25 in + 25 out` tok/s), supports only one-way `targetLanguageCode`, is CN unreachable, and streams user audio to the cloud (`audioLeavesDevice: true`). `OpenAI Realtime` (`gpt-realtime`) is `unreachable-direct-401` (deactivated direct key; `0` realtime models on OpenRouter), with vendor-reported list pricing `~$3.45/hr` (`$32/$64` per 1M audio tokens) and zero fabricated quality scores.

---

## 2. Sub-Table A (`M5a`): Dedicated Text MT vs. Controls (`24` Frozen Sentences × `6` Pairs)

- **Dataset**: [`eval/bench/datasets/model-simul-v1.json`](../../../../eval/bench/datasets/model-simul-v1.json) (`Track-P`, `CC0-1.0`, `itemCount=24`, `itemsSha256: 5cf46f400909f4ff…`): `4` each of `en→zh-CN`, `zh-CN→en`, `en→zh-TW` (explicit Taiwan Traditional Chinese script + lexical gate), `ja→zh-CN`, `ko→zh-CN`, and `de/fr→zh-CN` (`2 de + 2 fr`).
- **Judges**: Calibrated dual blind judges `openai/gpt-4.1-mini` + `qwen/qwen3-235b-a22b-2507` (`unified-v1-multilang`, `376/376` complete verdicts, `24/24` on all 8 live models).

### 2.1 Live Measured Models (`self-measured`, 2026-12-17)

| Model (`id`) | Category | Dual-Judge Pass | Judge Agree | `entity-check` Strict / No-Fail | `zh-TW` Script / Lex / Strict | TW Terms (16) | Echoes | P50 / P90 (ms) | Cost / 10k chars | CN Direct | Custom Prompt / ASR Repair |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|:---:|:---:|
| **`deepseek-v4-flash`** | Chat LLM Control | **95.8%** (23/24) | 95.8% | **100.0% / 100.0%** | **4/4 · 4/4 · 4/4** | **100.0%** | 0 | **362 / 454** | `$0.0055` | YES | YES / YES |
| **`dashscope-qwen-mt-plus`** | Dedicated MT | **95.8%** (23/24) | 100.0% | 83.3% / 91.7% | **4/4 · 4/4 · 4/4** | **100.0%** | 0 | 445 / 505 | `$0.0058` | YES | NO / NO |
| **`google-web-free`** | Free Web MT (`$0`) | **95.8%** (23/24) | 95.8% | 87.5% / 95.8% | 4/4 · **3/4** · 3/4 | 81.3% | 0 | 1,233 / 2,113 | **`$0.0000`** | NO | NO / NO |
| **`dashscope-qwen-plus`** | Chat LLM (CN Def) | **95.8%** (23/24) | 95.8% | 87.5% / 91.7% | **4/4 · 4/4** · 3/4* | 93.8% | 0 | 1,300 / 1,467 | `$0.0029` | YES | YES / YES |
| **`qwencloud-qwen3.7-plus`** | Chat LLM (GLB Def) | **95.8%** (23/24) | 95.8% | 83.3% / 91.7% | **4/4 · 4/4 · 4/4** | **100.0%** | 0 | 1,639 / 1,907 | `$0.0107` | NO | YES / YES |
| **`dashscope-qwen-mt-flash`** | Dedicated MT (Shipped) | 91.7% (22/24) | 91.7% | 87.5% / 91.7% | **4/4 · 4/4 · 4/4** | **100.0%** | 0 | **335 / 375** | **`$0.0019`** | YES | NO / NO |
| **`dashscope-qwen-mt-uni`** | Dedicated MT (Native) | 79.2% (19/24) | 87.5% | 70.8% / 75.0% | **0/4 · 0/4 · 0/4** | **0.0%** | **4** | 520 / 791 | `$0.0070` | YES | NO / NO |
| **`ark-doubao-seed-translation-250915`** | Dedicated MT (Ark) | 79.2% (19/24) | 83.3% | 79.2% / 87.5% | **0/4 · 0/4 · 0/4** | 37.5% | 0 | 1,105 / 1,192 | `$0.0032` | YES | NO / NO |

*\*`dashscope-qwen-plus` passed `4/4` script purity and `4/4` lexical purity (zero Mainland leaks); on `m5-en-zhtw-04` it rendered `video capture` as valid Taiwan term `影像擷取` instead of `影片/視訊`, which missed the narrow `expectedTerms` keyword list.*

### 2.2 Per-Pair Dual-Judge Breakdown (`pass/4`)

| Model | `en→zh-CN` | `zh-CN→en` | `en→zh-TW` | `ja→zh-CN` | `ko→zh-CN` | `de/fr→zh-CN` |
|---|---:|---:|---:|---:|---:|---:|
| `deepseek-v4-flash` | 4/4 | 4/4 | 4/4 | 4/4 | 4/4 | 3/4† |
| `dashscope-qwen-mt-plus` | 4/4 | 4/4 | 4/4 | 4/4 | 4/4 | 3/4† |
| `google-web-free` | 4/4 | 4/4 | 4/4 | 4/4 | 4/4 | 3/4† |
| `qwencloud-qwen3.7-plus` | 4/4 | 4/4 | 4/4 | 4/4 | 4/4 | 3/4† |
| `dashscope-qwen-plus` | 4/4 | 4/4 | 4/4 | 4/4 | 4/4 | 3/4 (real DE polarity inversion!) |
| `dashscope-qwen-mt-flash` | 4/4 | 4/4 | 3/4 | 4/4 | 4/4 | 3/4† |
| `dashscope-qwen-mt-uni` | 4/4 | 4/4 | **0/4** (4/4 echo) | 4/4 | 4/4 | 3/4 (broken DE syntax) |
| `ark-doubao-seed-translation-250915` | 4/4 | 4/4 | **2/4** (4/4 simp leak) | 4/4 | **3/4** (10× KRW bug) | **2/4** (FR 450-day halluc.) |

*†Honest Judge Calibration Discovery (`m5-de-zhcn-02`): On `"verschob ... nicht über den 30. November hinaus"` ("did NOT postpone past Nov 30"), `deepseek-v4-flash`, `qwen-mt-plus`, `qwen-mt-flash`, `google-web-free`, and `qwen3.7-plus` ALL translated the negation accurately (`并未推迟至11月30日之后`), whereas `judge-b` (`qwen/qwen3-235b-a22b-2507`) misread the German negation and falsely failed them (while `qwen-plus` genuinely inverted polarity to `仍将…推迟至11月30日之后` and `qwen-mt-uni` emitted broken `推迟到30日之后。 直到十一月。`). Raw dual-judge scores are preserved unmodified per `SUP-13`.*

### 2.3 Explicit `en→zh-TW` Traditional Purity Audit (4 Sentences × 16 Taiwan Terms)

| Model | Script Pure | Lexical Pure | Simplified Chars Leaked | Mainland Lexical Leaks | Notable Excerpt |
|---|---:|---:|---|---|---|
| `deepseek-v4-flash` / `qwen3.7-plus` / `qwen-mt-flash` / `qwen-mt-plus` | **4/4** | **4/4** | `[]` | `[]` | `企業軟體…台北伺服器…64 GB 記憶體…250,000 筆資料庫記錄` / `無線滑鼠…4K 螢幕` / `作業系統…預設…檔案…硬碟` / `影片擷取硬體…印表機` |
| `dashscope-qwen-plus` | **4/4** | **4/4** | `[]` | `[]` | Uses valid TW `影像擷取硬體…畫質…雷射印表機` |
| `google-web-free` | **4/4** | **3/4** | `[]` | `硬件`, `視頻`, `質量` | `m5-en-zhtw-04`: `升級了視頻捕獲硬件，以提高 60 fps 的流質量，但並未更換辦公室激光印表機` |
| `ark-doubao-seed-translation-250915` | **0/4** | **0/4** | **`业, 软, 溃, 纤, 络, 输, 迟, 应, 写, 级, 帧, 体, 换, 办`** (14 chars!) | `操作系統`, `文件`, `打印機` | `m5-en-zhtw-01`: `企业软件在台北伺服器…因記憶體使用超過 64GB 而崩溃了` |
| `dashscope-qwen-mt-uni` | **0/4** | **0/4** | *(4/4 English source echo!)* | *(untranslated)* | `m5-en-zhtw-01`: `The enterprise software crashed after the Taipei server ran out of 64 GB memory…` |

### 2.4 Protocol & Compatibility Probes (`$0.00`)

| Probe | Endpoint | HTTP | Observed Behavior |
|---|---|---:|---|
| `qwen-mt-uni` via shipped `translate-compat` | `dashscope.aliyuncs.com/compatible-mode/v1/chat/completions` | **`400`** | `InvalidParameter: missing required field: input.target_lang` — exposes `wire-format.js` `qwen-mt` prefix mismatch |
| `doubao-seed-translation` bare alias | `ark.cn-beijing.volces.com/api/v3/responses` | **`404`** | `InvalidEndpointOrModel.NotFound` — dated ID `doubao-seed-translation-250915` required |
| `doubao-seed-translation-250915` `/chat/completions` | `ark.cn-beijing.volces.com/api/v3/chat/completions` | **`400`** | `the requested model doubao-seed-translation-250915 does not support this api` |
| `doubao-seed-translation-250915` `target_language: "zh-TW"` | `ark.cn-beijing.volces.com/api/v3/responses` | **`400`** | `Target Language 'zh-TW' not supported !` (only `zh-Hant` accepted) |
| `google-web-free` long-text GET URI ceiling | `translate.googleapis.com/translate_a/single?client=gtx…` | `200 / 200 / 400` | `2,000` chars (`514 ms`, `1,151` out) & `6,000` chars (`212 ms`, `3,445` out) OK; **`16,000` chars → `HTTP 400` HTML error** |

### 2.5 Archival On-Device Dedicated MT Controls (`archival-self-measured`, `$0.00`, zero re-inference)

| Model | Provenance | Ruling | Key Archival Findings | Source |
|---|---|---|---|---|
| **`Apple TranslationSession (.lowLatency)`** | `archival-self-measured` | `rejected` (`BEL-31`) | Mac & physical iPhone 14 Pro `zh↔en` (`n=100`): lagged `qwen3.7-plus` by `-1.14` (`86.77` vs `87.91`) on `zh→en` and `-4.30` (`85.32` vs `89.62`) on `en→zh`; `$0`, CN reachable, cannot do ASR repair or custom prompts. | [`models/apple-translation-lowlatency.md`](../../../../models/apple-translation-lowlatency.md) |
| **`Hy-MT2 1.8B (GGUF)`** | `archival-self-measured` | `rejected` (`BEL-256` / `BEL-91`) | 80/80 paired eval vs `qwen3.7-plus`: independent bilingual human blind review lost **`3 vs 10`** (`2` tie, `1` unsure); same-SA swap GEMBA `65.19` vs `76.42` / COMET `83.45` vs `85.04`; `$0` (~440 MB 4-bit vendor-reported), CN reachable. | [`models/hy-mt2-1.8b.md`](../../../../models/hy-mt2-1.8b.md) |

---

## 3. Sub-Table B (`M5b`): Realtime SimulMT & End-to-End S2S vs. Cascade Baseline (Strictly Separate)

### 3.1 `StreamLAAL` / `LAAL` Methodology

We implement Papi et al. (2022) **Length-Adaptive Average Lagging (`LAAL` / `StreamLAAL`, ms)**:
$$\text{LAAL} = \frac{1}{\tau} \sum_{i=1}^{\tau} \left( d(y_i) - \frac{(i - 1)\cdot T}{\max(|Y|, |Y^*|)} \right), \quad \tau = \min\{i : d(y_i) \ge T\}$$
where $T$ is utterance speech duration (ms) and $d(y_i)$ is target token emission time measured from speech onset.
- **Pre-`BEL-408` R2 Subtitles (`realtime-subtitles-v1.json`, `n=20` real-human clips, median `8.33s`)**: multi-segment `StreamLAAL` P50 = **`3,685 ms`** (`P90 5,093 ms`) — achieved *only* because the broken 5s guillotine chopped sentences mid-word (`47` fragments), collapsing E2E dual-judge pass to **`10.0%`**.
- **Post-`BEL-408` `MTUtteranceFinalizer` (`rebench-summary.json`, `22` whole sentences across `20` clips)**: Source ASR `firstVisible` stays **`1,300 ms`** P50, post-EOS MT `lat.pass` drops to **`428 ms`** P50, whole-sentence `firstTranslated` P50 is **`8,181 ms`** on `8.33s` clips (and **`4,273 ms` / `6,273 ms`** normalized `LAAL` for 3s / 5s conversational turns), while E2E dual-judge pass rockets **`10% → 85%`** (`Clean 100%`) with `0` guillotine cuts and `0` blank-bar flashes!

### 3.2 Engineering Red-Lines & Head-to-Head Comparison

| System | Provenance | Ruling | Source 1st-Token / Lag (`LAAL`) | Quality Evidence | `>10m` Survival | Cost (`USD/hr`) | CN Direct | `audioLeavesDevice` |
|---|---|---|---|---|---:|---:|:---:|:---:|
| **BM Cascade · Live Subtitles (Post-`BEL-408`)** (`SA + Finalizer + DeepSeek`) | `self-measured` | `shipped-baseline` | `1stVis 1.30s` · `LAAL 4.27s (3s) / 6.27s (5s) / 8.18s (R2)` · `pass 0.43s` | **R2 E2E `85.0%`** (`100%` Clean / `80%` 15dB / `60%` 8dB), `0` blank, `0` guillotine | **`100%`** (`915.88s`, `0` drops) | **`$0.0555/hr`** (`$0.0244` CN Qwen+) | **YES** | **`false`** |
| **BM Cascade · Listen (`qwen3.7-plus` Global)** (`SA + EmitGate + Qwen3.7+ + AVSpeech`) | `self-measured` | `shipped-global-default` | `1stVis 1.08s` · `LAAL 6.91s (3s) / 8.91s (5s)` · `pass 3.07s` (`iPhone 2.64s`) | **R1 `100%` Clean / `87.5%` 5dB** (`84.2%` ASR repair), iPhone `dup 0% / drop 0.76%` | **`100%`** (`904s`, `0` timers) | **`$0.052–$0.087/hr`** (CN twin `$0.011–$0.019`) | NO *(CN twin YES)* | **`false`** |
| **BM Cascade · Listen (`deepseek-v4-flash`)** (`SA + EmitGate + DeepSeek + AVSpeech`) | `self-measured` | `shipped-byok-fast` | `1stVis 1.08s` · `LAAL 5.00s (3s) / 7.00s (5s)` · `E2E speech 1.58s` | R1 `75.0%` Clean / `62.5%` 5dB (`57.1%` ASR repair) | **`100%`** (`904s`, `0` timers) | **`$0.024–$0.040/hr`** | **YES** | **`false`** |
| **`Gemini 4 Live Translate`** (`BEL-340` / `BEL-421`) | `archival-self-measured` | `rejected` | `audio startOffset 1.34s` (Core A `n=12`) | ACL `31.67` vs research cascade `34.04`; FLEURS `47.05` vs `54.85` (**`17 vs 43`** loss); `BEL-421` 10m `4/8` corrected (`2/8` raw) | **`100%`** (`BEL-421` `10.19m`, `0` drops; *corrected from `BEL-348`*) | **`$2.21/hr`** *(`BEL-421` linear `25+25` tok/s)* | **NO** | **`true`** |
| **`OpenAI Realtime`** (`gpt-realtime` / `gpt-4o-realtime-preview`) | `unreachable` + `vendor-reported` | `unreachable-not-evaluated` | *unmeasured* (`HTTP 401` deactivated direct key; OpenRouter `0` realtime models) | *null (zero fabricated scores)* | *null* *(vendor 30–60m WS cap)* | `$3.45/hr` *(vendor `$32/$64` per 1M; mini `$1.08/hr`)* | **NO** | **`true`** |
| **`Hy-SimulMT` / `Hy-MT2 1.8B`** (`BEL-91` / `BEL-256`) | `archival-self-measured` | `rejected` | `cascade-seg-LAAL 5.25s` vs `5.13s` (`BEL-91` swap ≠ streaming audio policy) | `BEL-256` human blind **`3 vs 10`** loss; `BEL-91` GEMBA `65.19` vs `76.42` | *unmeasured* (local GGUF) | **`$0.00/hr`** (~440 MB local) | **YES** | **`false`** |
| **`Confucius4-T3PO` (14B)** | `vendor-reported` | `spike` | *not self-measured* (`low/native/high` READ/WRITE append-only) | *not self-measured* (vendor plots only; weight license unverified) | *unmeasured* | GPU self-host | **YES** *(self-host)* | **`false`** *(w/ local ASR)* |

*Catalog Watchlist (discovered 2026-12-17 via DashScope CN `/models`): `qwen3-livetranslate-flash`, `qwen3.5-livetranslate-flash-realtime`, `qwen3.8-livetranslate-flash-realtime` — unmeasured in M5b (cloud WebSocket S2S with `audioLeavesDevice: true`), logged for future `BEL-395` follow-up if needed.*

---

## 4. 48-Hour New Flagship Fast-Track Template

Any newly launched dedicated MT or SimulMT flagship can be evaluated against the exact frozen 24-sentence M5a set in one command:

```bash
# Offline dry-run ($0): verify dataset SHA-256, request shaping, zh-TW gate & cost estimate
npm run bench:simul -- --mode mt --dry-run --candidate qwen_mt:qwen-mt-plus
npm run bench:simul -- --mode mt --dry-run --candidate ark:doubao-seed-translation-250915
npm run bench:simul -- --mode s2s --dry-run

# Live single-candidate fast-track (~$0.011 BYOK, $0 free credit)
npm run bench:simul -- --mode mt --run --judge --aggregate --cap=0.10 --candidate <provider:model>
```

---

## 5. Honest Methodological Caveats & Limitations

1. **`semanticHumanReview = 0`, `qualityPass = false`**: Dual blind LLM judges + deterministic checks (`entity-check.js`, `checkZhTwPurity`) are automated triage gates, not human semantic sign-off. As exposed on `m5-de-zhcn-02`, `judge-b` (`qwen3-235b`) misread a German negation (`nicht über den 30. November hinaus`), proving why human review remains mandatory before quality claims.
2. **Mechanical `entity-check.js` False Positives Observed (Preserved Unmodified)**:
   - Several models naturally rendered `250,000` as `25萬` in `zh-TW` (Traditional `萬` is absent from `entity-check.js`'s Simplified `MEASURES` list) and `5시 20분` as `5:20` (parsed as ratio `5:20` instead of `5` and `20`), plus `120 kW → 120千瓦` triggered `mostlyCjk` Latin-token `warn` on Japanese. Only `deepseek-v4-flash` kept exact Arabic digits/units across all 24 items (`100%` strict OK).
3. **Single-Draw `N=1` Variance**: M5a ran `N=1` on 24 sentences to stay well below `$0.35` (`$0.1186` actual); differences within `1` item (`±4.2pp`) are within single-draw noise, whereas deterministic `zh-TW` failures (`0/4` on `doubao-seed-translation-250915` and `qwen-mt-uni`), 10× KRW numeric error, French hallucination, and HTTP 400/404 protocol drifts are hard, reproducible defects.
4. **Cost Ledger**: Translations `$0.009282` + Dual Blind Judges `$0.109287` + Protocol Probes `$0.000000` = **`$0.118569` USD BYOK** (`cap $0.35`, **`$0.00` free credit**).
