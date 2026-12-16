# Public Evaluations & Experiment Index · 公开评测与实验总索引

> **Visual Scorecard & Five-Track Hub / 统一基准展示台**：[**`docs/benchmarks.md` (BM-Bench v1)**](benchmarks.md) —— 含自动生成的 SVG 战绩图、Before/After 对比、拒选大厂模型荣誉墙与本地复现命令（由 `bench/results/v1.23.6.json` 与 `build/perf-ledger.config.js` 确定性驱动）。

> **Why this page exists / 为什么公开这份总索引**
>
> BelliedMonkey Translator treats model selection, latency, ASR accuracy, and translation reliability as **measurable engineering decisions, not marketing copy**. Every completed benchmark, real-endpoint probe, end-to-end experiment, and **rejected model evaluation** is published here after scrubbing secrets and PII, and indexed directly from [`README.md`](../README.md) and [`README.zh-CN.md`](../README.zh-CN.md).
>
> 大肚猴翻译把模型选型、延迟、识别准确率与翻译可靠性当成**可复核的工程决策**，而不是宣传口号。所有已完成并核实的评测、真实端点探针、端到端实验，以及**测过决定不采用的否定结论**，脱敏去秘后统一归档于本仓库，由中英文 README 直接索引。

---

## Honesty & Reporting Rules · 诚实与口径原则

1. **Label every number by provenance / 标明出处**：区分「自测（self-measured）」「第三方公开榜（third-party）」「厂商自报（vendor-reported）」，绝不把厂商榜单直接写成我方实测。
2. **Keep negative results and self-corrections / 否定结果与更正永久留档**：被否决的模型（如 `Gemini 4 Live Translate`、`Gemini Transcribe Live 1`、`gemini-3.5-transcribe-live`、免费档中的 `DeepSeek Flash`）以及我们自己查出的评测脚本缺陷（如 B1 漏发 `enable_thinking:false`、B1b 提示词框架偏差、B2c 证实服务端无视 `seed`）一律如实留档，不删不美化。
3. **Never conflate component / research runs with product E2E / 不混口径**：研究脚本时延 ≠ 产品真机时延；组件分 ≠ 端到端通过；自动分（chrF2/BLEU/WER/CER/LLM Judge）≠ 语义人审（`semanticHumanReview=0` 与 `qualityPass=false` 必须明写）。
4. **Enforced by CI, not memory / 门禁守住索引**：`test/evaluations-index.test.js`、`test/models-index.test.js` 与 `test/perf-ledger.test.js` 在每次 `npm test` 校验索引完整、链接不死、台账与出货配置一致。规约正文见 [`AGENTS.md`](../AGENTS.md)「公开评测与实验台账」与 [`docs/conventions-digest.md`](conventions-digest.md)（`SUP-13`）。

---

## 1. Candidate Model Evaluations & Decisions · 候选模型评测与选型裁定

完整规则、入选判据与字段门禁（`test/models-index.test.js`）见 [`models/README.md`](../models/README.md)。

| Model / 模型 | Task / 任务 | Date / 日期 | Ruling / 状态 | Key Measured Facts & Decision / 核心事实与裁定 | Record / 档案 |
|---|---|---|---|---|---|
| **Gemini 4 Live Translate** (BEL-340) | Real-time speech-to-speech / speech-to-text translation | 2026-12-03 – 12-12 | `rejected` | ACL `en→zh`: cascade chrF2 **34.04** / BLEU 52.45 vs Gemini **31.67** / 48.91; FLEURS `zh→en` (n=60): cascade **54.85** vs Gemini **47.05** (sentence chrF **43 vs 17**, truncation & mistranslations spotted); `$3.50/$21.00` per 1M; CN unreachable; `qualityPass=false`, `semanticHumanReview=0`. **Do not replace live-interpret cascade.** | [`models/gemini-4-live-translate.md`](../models/gemini-4-live-translate.md) |
| **Gemini Transcribe Live 1** (BEL-348) | Cloud streaming ASR | 2026-12-11 – 12-12 | `rejected` | Single session **cannot finish >10 min audio** (6 meetings required 16-segment multi-session stitch); S5 Chinese long audio `long2`/`long3` still threw WebSocket `1008`; AISHELL-4 Chinese meetings had noticeably higher deletions/error rate; conflicts with on-device live ASR (`domain-design §2.4`, `$0` cost, CN reachability); `qualityPass=false`, `semanticHumanReview=0`. **Keep on-device SA / Mac `e1_b1` for Live Subtitles.** | [`models/gemini-transcribe-1-live.md`](../models/gemini-transcribe-1-live.md) |
| **Audio8 ASR Infinite** | Self-hosted streaming ASR + semantic VAD (zh/en) | 2026-09-30 | `spike` | Apache-2.0, 4B (8.17 GB), native streaming + 8-class semantic VAD. Self-measured: not yet run (vendor claims AISHELL-1 1.75%, AISHELL-4 2.89%). Value hypothesis is turn-taking semantic VAD for conversation mode. | [`models/audio8-asr-infinite.md`](../models/audio8-asr-infinite.md) |
| **Confucius4-R2T2** | Self-hosted true-streaming append-only ASR (zh/en) | 2026-09-30 | `watch` | Code Apache-2.0, custom weight license (needs legal review); append-only stable prefix + GGUF/llama.cpp path. Self-measured: not yet run. | [`models/confucius4-r2t2.md`](../models/confucius4-r2t2.md) |
| **Confucius4-T3PO** | Self-hosted append-only streaming MT (zh↔en, 14B) | 2026-09-30 | `spike` | Code Apache-2.0, weight license unverified; append-only simultaneous translation targeting caption rewrite flicker. Self-measured: not yet run; must pass transport-format and real-latency gates before adoption. | [`models/confucius4-t3po.md`](../models/confucius4-t3po.md) |
| **Microsoft MAI-Voice-2.1** | Cloud TTS via OpenRouter (`speech-compat`, incl. zh) | 2026-10-02 | `candidate` | Proprietary (`$22 / 1M chars` vendor-listed), fills Chinese voice gap on `openrouter_speech`. Self-measured: not yet run (`/perf-tune` required before any promotion). | [`models/mai-voice-2.1.md`](../models/mai-voice-2.1.md) |
| **Hy-MT2 1.8B (GGUF)** (BEL-256 / BEL-91) | On-device 1.8B text translation | 2026-10-27 – 12-08 | `rejected` | 80/80 paired eval vs `qwen3.7-plus` (`$0.0291`); independent 16-source bilingual human blind review favored Qwen **10 vs 3** (`2` tie, `1` unsure); same-SA swap GEMBA `65.19` vs `76.42` / COMET `83.45` vs `85.04`. **Keep `qwen3.7-plus` / `qwen-plus` default.** | [`models/hy-mt2-1.8b.md`](../models/hy-mt2-1.8b.md) |
| **Apple TranslationSession (`.lowLatency`)** (BEL-31) | On-device system MT side-arm | 2026-10-25 – 10-26 | `rejected` | Mac & physical iPhone 14 Pro `zh↔en` (`n=100`): lagged `qwen3.7-plus` by `−1.14` (`86.77` vs `87.91`) on `zh→en` and `−4.30` (`85.32` vs `89.62`) on `en→zh`; cannot perform ASR error repair or custom prompts. | [`models/apple-translation-lowlatency.md`](../models/apple-translation-lowlatency.md) |
| **Qwen3-ASR (Mac MLX ± DFlash & MOSS)** (BEL-96/101/239) | Mac local offline ASR / long-file subtitles | 2026-10-28 – 11-10 | `parked` | 615 scored runs (`1.7B-8bit`, `0.6B-4bit`, `MOSS-Transcribe-Diarize`, 5 rounds × 41 clips, 0 errors) on M2 Pro; DFlash `BLOCKED` (silent no-op on quantized MLX); live interpret `NO-GO`, offline Mac video `CONDITIONAL`. | [`models/qwen3-asr-mlx.md`](../models/qwen3-asr-mlx.md) |
| **sherpa-onnx Multi-Lang ASR** (BEL-246) | On-device 12-language listen ASR | 2026-11-12 – 11-13 | `spike` | 2-pack minimal coverage (`734.3 MB` download / `~1.03 GB` unpacked); 12/12 languages × 30 synthetic clips 0 failures, RTF `0.059–0.117`, first partial `59–135 ms`; synthetic proves pipeline only, human-speech eval `HOLD`. | [`models/sherpa-multilang-asr.md`](../models/sherpa-multilang-asr.md) |

---

## 2. Reproducible QA & End-to-End Experiments · 可复现端到端与组件实验

总目录见 [`docs/qa/experiments/README.md`](qa/experiments/README.md)（所有实验均附 `MANIFEST.json`、`SHA256SUMS` 与脚本，隔离研究用途，**非产品排位或上线通行证**）。

| Experiment / 实验 | Date / 日期 | Scope / 评测对象 | Key Findings & Self-Corrections / 核心发现与自我纠偏 | Report / 报告 |
|---|---|---|---|---|
| **SA vs. SenseVoice 36-Item Component Study** | 2026-11-13 | 36 ear-checked items (FLEURS en/zh + ASCEND codeswitch) + partial LLM judge | SA: en WER `36/363`, zh CER `57/624`, codeswitch MER `24/42`; SV: en WER `29/363`, zh CER `57/624`, codeswitch MER `17/42` (zh totals tie, per-item errors differ). Official judge v1/v2 remain `partial`; `semanticHumanReview=0`; two early paid-entry packs failed offline re-verification and were recorded as FAIL. | [`sa-sv-36-llm-judge-20261113/INDEX.md`](qa/experiments/sa-sv-36-llm-judge-20261113/INDEX.md) |
| **E2E Baseline B1 (Gold vs. ASR Input)** | 2026-11-14 | 36 frozen items, `qwen3.7-plus` (`enable_thinking:false`), dual blind LLM judges | Bottleneck is upstream ASR, not MT: gold-transcript input passed **36/36** on all 7 dimensions, while product-ASR input dropped sharply. **Self-correction documented in §0**: v1 harness forgot `enable_thinking:false` and misattributed reasoning tokens; re-run with exact product payload (`CORRECTION-2026-11-18.md`). *(Condition B numbers superseded by B1b below.)* | [`e2e-b1-text-mt-20261114/REPORT.md`](qa/experiments/e2e-b1-text-mt-20261114/REPORT.md) |
| **E2E Baseline B1b (Unified Judge Prompt)** | 2026-11-18 | Re-judging the exact 72 frozen B1 translations with one prompt | **Self-correction**: removing condition B's extra "WHAT THE SYSTEM HEARD" framing block lifted B meaning preservation from `58.3%` → **`66.2%`** and item pass from `14/36` → **`22/36`** (A stayed `36/36`), proving asymmetric judge prompts inflate apparent ASR penalty. | [`e2e-b1b-unified-judge-20261118/REPORT.md`](qa/experiments/e2e-b1b-unified-judge-20261118/REPORT.md) |
| **E2E Baseline B1c (Judge Gold Calibration)** | 2026-11-18 | 50-item draft-derived gold sheet calibrating two LLM judges | Item-level TPR: `judge-a` **62.5%**, `judge-b` **82.3%**, union of either judge flagging an error covered **14/17**; all 3 missed errors were proper nouns / brands / titles (motivating deterministic entity checks). | [`e2e-b1c-judge-gold-20261118/REPORT.md`](qa/experiments/e2e-b1c-judge-gold-20261118/REPORT.md) |
| **E2E Chain B2 (Audio → SA → MT → Judge + Entity Check)** | 2026-11-18 | First real chain execution (audio in → translated text + deterministic entity/number check) | On-device SA reproduced **36/36 byte-for-byte** (`en` WER `9.92%`, `zh` CER `9.13%`, ASCEND MER `57.1%`); MT reproduced only `22/36` identically at `temperature=0` (aggregate pass held at `22/36`, noise floor `±2` items / `±5` pts). App UI rendering remains `待测`. | [`e2e-b2-chain-20261118/REPORT.md`](qa/experiments/e2e-b2-chain-20261118/REPORT.md) |
| **E2E B2c (MT Reproducibility & Noise Floor)** | 2026-11-18 | 120 calls across `temperature` & `seed` + 4× judge repeats on 6 items | **`seed` is accepted (HTTP 200) by the endpoint but ignored** (6 repeats yield 2–5 distinct translations even at `temperature=0`); LLM judges are stable at item level (`12/12` zero flips). Established repeated-sampling protocol (`N=3` → ±2 pts, `N=12` → ±1 pt) and tested aggregator `docs/qa/checks/repro-aggregate.js`. | [`e2e-b2c-noise-20261118/REPORT.md`](qa/experiments/e2e-b2c-noise-20261118/REPORT.md) |
| **BEL-20 / BEL-350 On-Device Listen Effect Gate (Non-Diag 4-Round)** | 2026-12-12 | Physical iPhone Intl (`DIAG_SYMS=0`), `zh/en` model route (`qwen3.7-plus` BYOK, `$0.0239`), 4 rounds (`adjPairs=15`) + 6-run longitudinal comparison | **`PASS-WITH-ACCEPT`** (scoped to iPhone Intl `zh/en` 5-metric engineering non-regression gate): `dup 0.00%`, `drop 0.76%` (vs `1.85%` prior tip / `4.08%` baseline), `badCut 0.00%`, `fallback 1.33%`, `lat.pass p50 2644 / p90 3269 ms`, `abbr2 4/4` at `rid=2`, `BEL-337 raw 0/82`. Residuals `E0/R0/B15/2A`, Mac `e1_b1` / CN / `DEV-01` recording (`BEL-365`), Thai overlap & `semanticHumanReview=0` (`BEL-366`) explicitly tracked. | [`bel20-nondiag-effect-gate-20261212/REPORT.md`](qa/experiments/bel20-nondiag-effect-gate-20261212/REPORT.md) |
| **BM-Bench M2: 9-Model App-Contract Translation Pareto** (`BEL-383`) | 2026-12-16 | 9 live models across 5 providers × 36 frozen `Track-P` items (`P_PAGE`/`P_CORRECT`/`P_SEG_PROMPT`) × `N=3` (`972` calls + `1,568` dual blind judge verdicts, `$0.9408` BYOK, `$0` free credit) | No single winner across contracts: `deepseek-v4-flash` ties #1 `P_PAGE` (`98.1%`, `979 ms`, `$0.0045/10k chars`) & #1 `P_SEG` (`100%`), `google/gemini-3.7-flash` leads overall (`89.8% ± 1.3pp`) & noisy-ASR `P_CORRECT` (`80.6%`, FLEURS overlap caveat noted), `qwen3.8-flash` hits `96.3%` `P_PAGE` at `$0.0011/10k`. Caught 4 real prod bugs (`gpt-5-mini` 41.7% `P_CORRECT` 512-tok starvation, `gemini-3.1-flash-lite` prefix-triggered `26k` thinking tokens, `kimi-k2.6` temp 0.3 HTTP 400, `qwen-mt-turbo` HTTP 404). `semanticHumanReview=0` (40-item blind sheet exported). | [`bm-bench-m2-mt-pareto-20261216/REPORT.md`](qa/experiments/bm-bench-m2-mt-pareto-20261216/REPORT.md) |
| **BEL-386: 4 M2-Caught Provider Parameter, Catalog & Budget Fixes (Before vs. After)** (`BEL-386`) | 2026-12-16 | 198 live POST probes + 3 live `/models` catalog audits across OpenRouter, Moonshot, DashScope, DeepSeek (`$0.1019` BYOK, `$0` free credit) | Verified fixes for all 4 M2 bugs: narrowing `openrouter-thinking` cut `gemini-3.1-flash-lite` thinking `5,535→0` and billed cost `$0.0248→$0.0109/10k` (`-56%`, P50 `-32%`); `kimi-fixed-temp` (`temperature:false`) fixed `kimi-k2.6`/`kimi-k3` HTTP 400 → 200 (`4/4` contracts); `qwen_mt` migrated off 404 `qwen-mt-turbo` to `zh-TW`-verified `qwen-mt-flash` (`1,052ms`, rejecting `qwen-mt-lite` for `zh-TW` mistranslation); raising prod `segCall` `512→1536` eliminated `gpt-5-mini` starvation (`P_SEG` `4/6→6/6`, `P_CORRECT` `12/12`, `+0` tok on non-thinking controls). `semanticHumanReview=0`. | [`bel386-provider-fixes-20261216/REPORT.md`](qa/experiments/bel386-provider-fixes-20261216/REPORT.md) |
| **BM-Bench v1 Phase 2: BM-Web, BM-Docs, M4 TTS & M2b Non-FLEURS Control** (`BEL-384`) | 2026-12-16 | `BM-Web` offline 60s subtitle sim (`$0`), `BM-Docs` OGL v3.0 extract + 16-unit live `deepseek-v4-flash` pass, `M4 TTS` 5 live channels + 2 unavailable OpenAI probes, `M2b` 12 non-FLEURS `P_CORRECT` items (`synthetic-sa-homophone-noise`) × 4 models × `N=2` (`96` calls + `152` dual judges; total **`$0.0872`** BYOK, `$0` free credit) | **M2b Non-FLEURS**: `gemini-3.7-flash`, `deepseek-v4-flash` (`692ms`, 3.1× faster) & `qwen3.8-max` tied **`100.0%`** (`qwen-plus` `83.3%`, UK OGL `33.3%`), implicating FLEURS overlap in Phase 1's `+33.4pp` gap (synthetic-ceiling caveat noted). **M4 TTS caught 2 prod bugs**: China shipped `qwen-tts` returned `6/6` HTTP 404 (`qwen3-tts-flash` proven `6/6` live CN fix at TTFA `1,922ms`), and `openai/gpt-audio-mini` chatted instead of reading verbatim on `3/6` calls (`1.53–2.03×`), slipping past `request-shape.js` `<0.4` guard. **BM-Web**: `100%` steady 60s hit, `0` silent drops, `100%` line-budget across `9,908` checks, `45/45` layout fixtures. **BM-Docs**: `3/4` live-verified OGL docs (`973` units; DWP HTTP 503 logged), `16/16` parity & `entity-check.js` strict ok. `semanticHumanReview=0`, `mosHumanReview=0`. | [`bm-bench-phase2-20261216/REPORT.md`](qa/experiments/bm-bench-phase2-20261216/REPORT.md) |
| **BEL-388 Live TTS Fixes & Entity-Check Negative-Exponent Verification** (`BEL-388`) | 2026-12-16 | China DashScope TTS (`qwen-tts` → `qwen3-tts-flash`, 13 voices), OpenRouter `openai/gpt-audio-mini` (`parseAudioSse` guard, 12 calls), & `entity-check.js` (`$0.0086` BYOK, `$0` free credit) | Confirmed China `qwen-tts` HTTP 404 `Model not exist.` (`232ms`) → migrated to `qwen3-tts-flash` HTTP 200 (`678–812ms` API / `1019–1473ms` w/ WAV download, 13/13 voices 200); hardened `parseAudioSse` with upper length bound, bigram overlap, and preamble/postscript guard rejecting real `1.00×–4.86×` chatbot replies (`spoken_mismatch`) while passing verbatim/numeric readings; added EN/ZH spoken negative-exponent support in `entity-check.js` while keeping wrong-sign/missing exponents failing. `semanticHumanReview=0`. | [`bel388-tts-entity-fixes-20261216/REPORT.md`](qa/experiments/bel388-tts-entity-fixes-20261216/REPORT.md) |
| **BM-Bench v2 `BM-Comp C1.1`: Webpage Bilingual/Layout Benchmark & Paid-Tier Official Vendor Dossier** (`BEL-401`) | 2026-12-16 | Master `C1.1`–`C1.5` black-box protocol + 12 frozen `C1.1` scenarios in real Chrome (`v1.23.7` built `dist/`, `$0.00` spend, `$0` free credit) + 14 URL-verified `vendor-reported`/`third-party` competitor benchmark dossiers | BelliedMonkey `v1.23.7` passed **`10/12`** (`8/10` Chrome DOM: `100%` bilingual source retention, `0` horizontal overflow, `100%` `UX-15` link/selection preservation, `0px` table bloat / `PIT-08` zero overlap, `435ms` 4,034-word first-viewport with tail deferred, `100%` 60s YT subtitle hit). Honestly surfaced **3 real gaps**: default `#56633f` on `#121212` dark mode = **`2.90:1`** (`< 4.5:1` WCAG AA; light `#ffffff` = `6.46:1`), mixed ZH + 22-char EN proper noun exceeded `FOREIGN_LETTER_FLOOR=8`, and unmarked `.katex-html` leaked into prompt text. Uninstalled competitor extensions honestly marked `pending-browser-install` (zero fabricated scores); mandatory `competitorStrengths` & `BAN-26`/China compliance gated. | [`bm-bench-c1-web-20261216/REPORT.md`](qa/experiments/bm-bench-c1-web-20261216/REPORT.md) |
| **BM-Bench v2 Wave 1 · BM-Learn L1: Foreign-Language Learning End-to-End Benchmark** (`BEL-398`) | 2026-12-16 | 6 independent sub-modules (`L1.1` Align/Collect `n=64` + `BAN-30`, `L1.2` live AI Sentence Notes `6` BYOK models × `24` EN/JA/ZH sentences = `144` calls, `L1.3` Write/Speak/Pack + `4`-clip live STT control, `L1.4` 180d FSRS sim, `L1.5` 20/50-card driving preload/playback, `L1.6` 1k/5k/10k sync + 50MB quota; total **`$0.044238`** BYOK, `$0.00` free credit, `humanAuditCount=0`, `compositeScore=null`) | **Caught 5 real prod bugs/gaps**: ① `L1.1` straight ASCII `"` in `learn-model.js` `OPENERS` corrupts `4/4` ASCII-quoted splits (curly quotes `4/4` ok; `BAN-30` 100% byte-identical, `+2.14ms`), plus Rule ① misses mid-sentence `Prof.`/`e.g.` (safe fallback); ② `L1.2` `100%` JSON first-pass & `0/36` Safari `und` wrong-side across all 6 models, led by `qwen3.8-max` (`87.5%` strict verbatim / `98.0%` entries) and `deepseek-v4-flash` (`75.0%`, `1,682ms`, `$0.164/1k`; CN default `qwen-plus` last at `45.8%` / `6,637ms`), while `notesMatchSentence` `some()` slipped `49/144` cards with lemmatized/discontinuous phrases; ③ `L1.3` Write `24/24`, Speak offline `24/24` (`The→a` `0.8889`), Pack `10/10`, live STT `qwen3-asr-flash` (`575ms`) & `qwen-audio-3.0-asr-flash` (`864ms`) both `4/4` (`1.0`); ④ `L1.4` 180d sim exposed FSRS ease-hell (`3` lapses → `s=0.02d`, `16` consecutive `Good` to reach `1d`) & unthrottled `MIX.fresh` backlog avalanche (`1,425`–`6,401` due); ⑤ `L1.5` `100%` offline cache hit / `0` stalls / `0` write violations (real 60-min device RSS Wave 2); ⑥ `L1.6` 10k sync `142ms`/`461ms` (`77.6 B/card`, `3.33 MB/yr` vs `§8.5` `3.6 MB/yr`), `BAN-34` `0/0` idle loop-free, 50MB `0` local drops while confirming prod `bt_enforce_quota()`/`sync.js` block progress-only reviews past 50MB. | [`bm-bench-l1-learn-20261216/REPORT.md`](qa/experiments/bm-bench-l1-learn-20261216/REPORT.md) |

---

## 3. Live Provider Parameter, Latency & Reachability Ledger · 真实端点参数与性能台账

> *"Parameters are measured against live endpoints, never copied from vendor docs."* — [`perf-tune`](../.claude/skills/perf-tune/SKILL.md)

- **Generated human-readable report / 自动生成的推荐与实测全表**：[`docs/model-recommendations.md`](model-recommendations.md)（由 `build/recommend.config.js` + `build/perf-ledger.config.js` 生成，含每次实测耗时、思考 token 变化、单次成本、拒绝原话与「我们没有测过的」诚实披露）。
- **Machine-checked evidence ledger / 门禁锁死的实测台账**：[`build/perf-ledger.config.js`](../build/perf-ledger.config.js) + 能力表 [`build/model-params.config.js`](../build/model-params.config.js)（门禁 [`test/perf-ledger.test.js`](../test/perf-ledger.test.js)）。
- **Coverage snapshot (as of 2026-12-16) / 覆盖快照（截至 2026-12-16）**：**79 real measurements across 16 API hosts** (`19 adopted` · `37 rejected` · `14 reachable` · `3 inferred` · `6 unreachable`), covering:
  - **Reasoning-token starvation & per-host parameter sweeps** (OpenAI, DeepSeek, Qwen/DashScope, QwenCloud, GLM/Z.ai, Kimi/Moonshot, Grok/xAI, Anthropic, MiniMax, Ark, OpenRouter — e.g., catching `o3-mini` HTTP 400 on `minimal`, GLM silently ignoring `reasoning_effort`, OpenRouter toggling reasoning *on* for non-thinking models, `qwen3.7-plus` `enable_thinking:false` saving 218 reasoning tokens per call).
  - **Real-endpoint ASR & TTS probes** (`scripts/asr-probe.js`, `scripts/asr-cors-probe.js`, `scripts/capability-probe.js` — including `whisper-1`, `gpt-live-transcribe`, `qwen-audio-3.0-asr-flash`, `gemini-3.5-transcribe` [en 29.8 min WER 2.9%, zh 19.9 min CER 12.0%], `gemini-3.5-transcribe-live` [`rejected`, free-tier throttled p90 97s], `deepgram/aura-2`, `qwen3-tts-flash` [replacing retired 404 `qwen-tts` on DashScope CN], and real-Chrome CORS verification).
  - **16-candidate Listen-Translate latency & repair sweep (2026-09-12)** across Mac and physical iPhone on residential Wi-Fi without proxy.

---

## 4. Per-Form Baseline Architecture & Offline Harness · 分形态端到端基线协议与离线夹具

总索引见 [`docs/baselines/README.md`](baselines/README.md)（当前定位：**源码清点、冻结口径与离线复核夹具**；端到端质量/延迟/成本仍诚实标为 `待测`，真实用户失败样本为 `0`）。

| Artifact / 文档与工具 | What It Covers / 内容与用途 |
|---|---|
| [`docs/baselines/inventory.md`](baselines/inventory.md) | 12 business forms × 11 pipeline stages (**132 cells**: 54 applicable / 71 N/A / 7 pending), verified against live source via `node eval/baselines/check.js`. |
| [`docs/baselines/protocol.md`](baselines/protocol.md) | Staged attribution, quality/latency/cost rules, and the extract-only offline runner (`node eval/baselines/runner/run.js --mode extract`; `--mode translate` refused by design). |
| [`docs/baselines/competitive-protocol.md`](baselines/competitive-protocol.md) | Master `BM-Comp C1` competitive black-box protocol (`C1.1`–`C1.5`), three-lane provenance isolation (`self-measured` / `verified-product-spec` / `vendor-reported`), mandatory `competitorStrengths`, and `BAN-26` + China `.com` compliance rules. |
| [`docs/baselines/default-chain-plan.md`](baselines/default-chain-plan.md) | Default Mac/iOS chain measurement plan (`sa` vs `e1_b1` SenseVoice), monotonic-clock definitions, and 30-item blind-judge sampling design. |
| [`docs/baselines/asr-public.md`](baselines/asr-public.md) · [`docs/baselines/reviewed-36.md`](baselines/reviewed-36.md) · [`docs/baselines/asr-file-pits.md`](baselines/asr-file-pits.md) | Frozen public FLEURS (16-sentence & 30-sentence) + ASCEND (6-sentence) ASR references, ear-check audits ([`zh1663-ear.md`](baselines/zh1663-ear.md), [`ascend-ear.md`](baselines/ascend-ear.md), [`fleurs-candidate-ear.md`](baselines/fleurs-candidate-ear.md)), and SA file-runner pits. |
| [`docs/baselines/forms/realtime.md`](baselines/forms/realtime.md) · [`forms/web.md`](baselines/forms/web.md) · [`forms/documents.md`](baselines/forms/documents.md) | Independent per-form protocols for Realtime (live interpret & live captions kept separate), Web (text + 4 media paths), and Documents (including licensed public DOCX/PDF sets v1 & v2). |
| [`docs/baselines/attribution.md`](baselines/attribution.md) · [`regression.md`](baselines/regression.md) · [`samples.md`](baselines/samples.md) · [`llm-judge.md`](baselines/llm-judge.md) | Stage-level error amplification rules, 3-axis regression governance, consent/redaction rules, and LLM-judge protocol. |

---

## 5. Effect vs. Industry Waterline · 周期效果与业界水位快照

- [`docs/benchmark-waterlevel.md`](benchmark-waterlevel.md) — **2026-11 monthly snapshot** (historical reference; not re-measured under the newer per-form protocol):
  - Translation: `qwen-plus` App-contract COMET **88.8** (1,600 sentences, self-measured), prod sample **85.0**; explicit rejection of `qwen-flash` / `DeepSeek Flash` on severe errors.
  - ASR: same-set SA (`zh` CER **6.3**, `en` WER **6.8**) vs. SenseVoice (better on zh/en, SA better on ja/ko/yue → no wholesale swap); Thai Grok streaming archdemo CER **9.66%**, 0 drops (shipped in 1.21.2 intl, peeled from CN).
  - Interpret latency: Debug App mic `zh` first-volatile p50 **1.32s** (p90 **2.19s**).
  - Explicit "Not shipping soon" list so rejected ideas stay visible.

---

## 6. Listen Cascade Segmentation Contract & On-Device Verification · 实时听译分句契约与端侧验证

- [`docs/cascade-segment-contract.md`](cascade-segment-contract.md) — Formal segmentation & emit-gate contract for live interpretation (`BEL-20`), separating `model` semantic segmentation from `legacy` punctuation/idle segmentation and defining intake order, `shortForce`, and fragment guards.
- [`docs/status/bel20-effect-baseline-9a9cad9b.md`](status/bel20-effect-baseline-9a9cad9b.md) · [`docs/qa/experiments/bel20-nondiag-effect-gate-20261212/REPORT.md`](qa/experiments/bel20-nondiag-effect-gate-20261212/REPORT.md) — Opening structural baseline + 2026-12-12 4-round clean non-diag iPhone effect-gate closeout (**`PASS-WITH-ACCEPT`**, scoped to iPhone Intl `zh/en` model-route 5-metric non-regression gate; Mac `e1_b1` / CN / `DEV-01` visual recording in `BEL-365`, Thai overlap & `semanticHumanReview=0` in `BEL-366`).
- Deterministic native Swift replay suite: [`scripts/test-emit-gate-bel20.swift`](../scripts/test-emit-gate-bel20.swift) (verifying `MTDeviceEmitGate` punct-collapse rescue and tiered cross-lane `no-rescue-covered` noise qualification across unit cases and physical-device transcript replays from `BEL-20` / `BEL-350`; **218/218** local / 147/147 CI assertions passing).

---

## 7. App UX Responsiveness & Native RT Benchmarks (`BM-UX`, BEL-339 / BEL-361–364) · 交互响应 RT 与原生主线程基线

- **Before-vs-After Verification Report / 优化前后实测对比总报告**：[`docs/baselines/app-rt-before-after.md`](baselines/app-rt-before-after.md)（优化前基线：[`docs/baselines/app-rt-baseline-pre-opt.md`](baselines/app-rt-baseline-pre-opt.md)）。
- **Measured Coverage (`$0.00` offline backend, 12/16 cells MEASURED)**：Tier 0 Headless Chrome CDP (`1×` + `4×` CPU throttle, 4/4 cells) + Tier 1 iOS Simulator Debug WKWebView + Swift `/perf` (4/4 cells) + Tier 1 Mac App Debug WKWebView + Swift `/perf` (4/4 cells); Tier 2 USB real devices (4 cells) honestly marked `UNMEASURED`.
- **Key Measured Wins (`v1.23.6`)**：
  - Tier 0 `1×`: **`74/74 ALL OK` · `0 BREACH` · `0 JANK` · `0 LongTasks`**（优化前 `4 JANK / 4 LongTasks`）；Tier 0 `4×` `drive_enter` P99 **`195–198 ms → 68–71 ms`**（`0 BREACH`、`0 LongTasks`）；
  - Native Swift `speech.msg(tts-probe)` 主线程阻塞：Mac **`80.5–103.8 ms → 0.07 ms`（1,400×）**、iOS Sim **`22.3–72.5 ms → 0.03–0.05 ms`（450–2,400×）**；
  - Native Swift `secureStore.msg(secure-get)` 冷 Keychain 主线程峰值：Mac **`38.09 ms → 0.02–0.03 ms`（1,270×，`secureStore.io` `main=0` 100% 离主线程）**；
  - Native WKWebView `gear_open_settings` P90：Mac China **`181–185 ms (8–9 jank) → 33.6–34.0 ms (0 jank)`（5.4×）**、Mac Global Wide **`136.8 ms (5 jank) → 34.2 ms (0 jank)`（4.0×）**。

---

## Governance · 如何新增评测（项目规范）

每完成一项模型选型评测、性能/延迟实验或端到端基线跑次（无论最终裁定是 **采用 / 否决 / 搁置 / 观察**），均须按 [`AGENTS.md`](../AGENTS.md)「公开评测与实验台账」执行：

1. **去敏留证**：清除所有密钥、令牌、邮箱、原始设备 UDID 与私域内部路径。
2. **对号落账**：
   - 候选模型调研/评测 → 新增或更新 `models/<slug>.md` 并登记到 `models/README.md`；
   - 真实端点参数/耗时/可达性实测 → 跑 `/perf-tune` 落 `build/perf-ledger.config.js` 并重新生成 `docs/model-recommendations.md`；
   - 可复现组件/端到端实验 → 落 `docs/qa/experiments/<exp-id>/` 并登记到 `docs/qa/experiments/README.md`；
   - 分形态基线协议/参考集 → 落 `docs/baselines/` 与 `eval/baselines/`。
3. **挂入总索引**：在本文件 `docs/evaluations.md` 对应章节补充摘要、边界声明与相对链接（`README.md` 与 `README.zh-CN.md` 始终直链本页）。
4. **同步 Linear 与门禁**：同步更新对应 Linear 工单（`SUP-12`），并通过 `npm test`（含 `test/evaluations-index.test.js`、`test/models-index.test.js`、`test/perf-ledger.test.js`）。
