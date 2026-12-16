# BM-Bench M2: Multi-Model App-Contract Translation Pareto (Quality × Latency × Cost)

- **Date**: 2026-12-16 (Linear `BEL-381` / `BEL-383`)
- **Provenance**: `self-measured` · **Track**: `Track-P` (`public-open`, CC BY-SA 4.0 + CC BY 4.0)
- **Dataset**: [`eval/bench/datasets/model-mt-public-v1.json`](../../../../eval/bench/datasets/model-mt-public-v1.json) (`36` frozen items, `itemsSha256: 163ef9259da4c7f4…`)
- **Runner**: [`eval/bench/runners/model-mt.js`](../../../../eval/bench/runners/model-mt.js)
- **Machine-Readable Ledger**: [`bench/results/models/model-mt-v1.json`](../../../../bench/results/models/model-mt-v1.json)
- **Visual Scorecard**: [`bench/results/charts/bm-bench-mt-pareto.svg`](../../../../bench/results/charts/bm-bench-mt-pareto.svg)
- **Total Spend**: **`$0.9408` USD BYOK** (`$0.4351` translations + `$0.5058` dual judges; **`$0.00` free-credit spend**; hard cap `$2.80`)
- **Human Audit Anchor**: **`semanticHumanReview = 40`** (`draft-derived-human-approved`, 2026-12-16 — mirroring `e2e-b1c`: strictly blind 40-item draft reviewed & approved by human owner with `AUD-26` glossary override `空中铁匠 = Aerosmith → PASS`). Dual-judge agreement **`36/40` (`90.0%`)**, combined dual-judge + `$0` `entity-check.js` defect recall **`14/16` (`87.5%`)**, false-fail rate `1/24` (`4.2%`). Full calibration: [`AUDIT-CALIBRATION-HUMAN.md`](AUDIT-CALIBRATION-HUMAN.md) · [`human-audit.csv`](human-audit.csv).

---

## 0. Executive Findings

1. **No single model dominates all 3 real BelliedMonkey prompt contracts** — proving why blended single-score leaderboards hide real production trade-offs:
   - **Webpage paragraphs (`P_PAGE`, 18 Wikipedia hardset items × N=3)**: **`deepseek-v4-flash`** (`98.1% ± 1.5pp`, `P50 979 ms`, `$0.0045 / 10k chars`) and **`openai/gpt-5-mini`** (`98.1% ± 1.5pp`, `P50 3,722 ms`, `$0.0391 / 10k chars`) **tied for #1** — DeepSeek matched `gpt-5-mini` at **3.8× faster speed and 8.7× lower cost**, with `2.8%` `entity-check.js` fail rate and `3/3` source fidelity on the `威廉一世` trap. Close behind at **`96.3%`**: `qwen3.8-flash` (`$0.0011 / 10k` — **35× cheaper than `gpt-5-mini`**), `qwen3.8-max` (`$0.0116 / 10k`, `2.8%` entity-fail, `3/3` `威廉一世`), and `claude-haiku-4-5` (`$0.0438 / 10k`, `3/3` `威廉一世`).
   - **Live Interpret noisy-ASR repair + translate (`P_CORRECT`, 12 real Apple SA ASR outputs × N=3)**: **`google/gemini-3.7-flash`** dominated at **`80.6% ± 2.3pp`** (`+33.4pp` over second place `47.2%` and `+55.6pp` over DeepSeek `25.0%`), driving its #1 overall 36-item pass rate (**`89.8% ± 1.3pp`**). *Honesty caveat*: see §5 regarding potential FLEURS pretraining overlap in addition to strong phonetic-context repair.
   - **Live Streaming JSON segmentation (`P_SEG_PROMPT`, 6 stretches including `force=true` & `force=false` incomplete-tail holding × N=3)**: **`deepseek-v4-flash`** (`100.0%`, `18/18`) and **`google/gemini-3.7-flash`** (`100.0%`, `18/18`) both achieved perfection, followed by **`qwen-plus`** (`94.4%`, `18/18` format compliance).
2. **4 real production bugs / live endpoint drifts surfaced immediately during this benchmark** (see §3):
   - `openai/gpt-5-mini` (OpenRouter) **starved `15/36` (`41.7%`) of `P_CORRECT` calls** (`finish=length`, `448–512` reasoning tokens exhausting the `512`-token Live Interpret budget, yielding empty or truncated `T:` without `X:`).
   - `google/gemini-3.1-flash-lite` (OpenRouter) matched `build/model-params.config.js`'s `'google/gemini'` prefix (`openrouter-thinking`), **silently turning reasoning ON** (`26,291` thinking tokens across 108 calls, inflating its real OpenRouter bill to `$0.0253/10k chars` — nearly matching `gemini-3.7-flash` — and causing a mid-JSON `P_SEG_PROMPT` truncation at `739/764` thinking tokens).
   - `moonshot-kimi-k2.6` (`api.moonshot.ai`) returned `HTTP 400: invalid temperature: only 0.6 is allowed for this model` against BelliedMonkey's `0.3` default.
   - `dashscope-qwen-mt-turbo` (`dashscope.aliyuncs.com`) returned `HTTP 404: Model not exist (model_not_found)` on `qwen_mt`'s shipped `defaultModel`.

---

## 1. Full 9-Model Pareto Leaderboard (`N=3`, 972 Calls, 1,568 Dual-Judge Verdicts)

Every model was called with **BelliedMonkey's exact production prompts** (`extension/content/translation-api.js`, `app/listen-core.js`) and **exact `build/model-params.config.js` tuned request shapes**. All quality scores are **strict dual-judge pass rates** (`judge-a: openai/gpt-4.1-mini` AND `judge-b: qwen/qwen3-235b-a22b-2507` passing all 7 dimensions under calibrated `unified-v1` prompt SHA `2fa67bbe`), aggregated via `docs/qa/checks/repro-aggregate.js` (`score ± SE`, `unstable` item count).

| Model (`id`) | Overall (36 × N=3) | Unstable | `P_PAGE` (18) | `P_CORRECT` (12) | `P_SEG` (6) | Format OK | `P_PAGE` P50 / P90 | Cost / 10k src chars | Think Tok (ok) | `entity-check` Fail | `威廉一世` Fidelity | Judge Agree |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| **`google/gemini-3.7-flash`** (`openrouter`) | **89.8% ± 1.3pp** | 3 | 92.6% ± 2.1pp | **80.6% ± 2.3pp** | **100.0% ± 0.0pp** | 99.1% | 2,494 / 3,412 ms | `$0.0316` *(OR)* | 3,759 | 7.4% | 1/3 | 90.7% |
| **`qwen-plus`** (`dashscope`) | **76.9% ± 1.7pp** | 5 | 90.7% ± 1.5pp | 47.2% ± 3.9pp | 94.4% ± 4.5pp | **100.0%** | 3,317 / 5,664 ms | `$0.0025` *(est)* | 0 | 5.6% | 0/3 | 89.8% |
| **`qwen3.8-max`** (`dashscope`) | **75.9% ± 1.7pp** | 5 | 96.3% ± 1.5pp | 47.2% ± 3.9pp | 72.2% ± 4.5pp | **100.0%** | 3,071 / 5,823 ms | `$0.0116` *(est)* | 0 | **2.8%** | **3/3** | 87.0% |
| **`qwen3.8-flash`** (`dashscope`) | **75.0% ± 1.5pp** | 4 | 96.3% ± 2.1pp | 44.4% ± 2.3pp | 72.2% ± 4.5pp | **100.0%** | 1,670 / 2,882 ms | **`$0.0011`** *(est)* | 0 | 8.3% | 0/3 | 88.0% |
| **`deepseek-v4-flash`** (`deepseek`) | **74.1% ± 1.3pp** | 3 | **98.1% ± 1.5pp** | 25.0% ± 3.2pp | **100.0% ± 0.0pp** | **100.0%** | **979 / 1,806 ms** | `$0.0045` *(est)* | 0 | **2.8%** | **3/3** | 88.0% |
| **`claude-haiku-4-5-20251001`** (`anthropic`) | **74.1% ± 1.1pp** | 2 | 96.3% ± 1.5pp | 44.4% ± 2.3pp | 66.7% ± 0.0pp | 97.2% | 2,113 / 3,086 ms | `$0.0438` *(est)* | 0 | 5.6% | **3/3** | 95.2% |
| **`google/gemini-3.1-flash-lite`** (`openrouter`) | **74.1% ± 1.9pp** | 6 | 87.0% ± 1.5pp | 47.2% ± 3.9pp | 88.9% ± 6.4pp | 96.3% | 1,786 / 2,789 ms | `$0.0253` *(OR)* | **26,291** | 6.5% | 0/3 | 88.7% |
| **`qwen3.7-plus`** (`qwencloud`) | **73.1% ± 1.7pp** | 5 | 94.4% ± 0.0pp | 41.7% ± 4.5pp | 72.2% ± 4.5pp | 95.4% | 3,119 / 5,450 ms | `$0.0099` *(est)* | 0 | 11.1% | 0/3 | 82.5% |
| **`openai/gpt-5-mini`** (`openrouter`) | **68.5% ± 1.3pp** | 3 | **98.1% ± 1.5pp** | **16.7% ± 3.2pp** | 83.3% ± 0.0pp | 86.1% | 3,722 / 5,444 ms | `$0.0391` *(OR)* | **29,094** *(33,702 all)* | 3.0% | **3/3** | 96.0% |

> *(OR)* = exact USD billed in OpenRouter `usage.cost`. *(est)* = exact prompt/completion tokens from the direct vendor response converted at documented public list prices (`bench/results/models/model-mt-v1.json`). Latency is residential macOS broadband single-region wall clock on 2026-12-16.

---

## 2. Probed Unavailable / Endpoint-Drift Records (Negative Evidence Preserved)

Before launching the 972-call sweep, a 1-item smoke probe tested 5 additional candidates and recorded their exact 2026-12-16 outcomes without retrying or hiding them:

| Candidate | Host | HTTP | Exact Observed Reason |
|---|---|---:|---|
| `dashscope-qwen-mt-turbo` | `dashscope.aliyuncs.com` | `404` | `Model not exist (code: model_not_found)` — shipped `qwen_mt` defaultModel drift |
| `moonshot-kimi-k2.6` | `api.moonshot.ai` | `400` | `invalid temperature: only 0.6 is allowed for this model` — conflicts with `model-params.config.js` `temperature: true` (`0.3`) |
| `bigmodel-glm-4.6` | `open.bigmodel.cn` | `429` | `code 1113: Insufficient balance or no resource package` (CN test account) |
| `zai-glm-4.6` | `api.z.ai` | `429` | `code 1113: Insufficient balance or no resource package` (Global test account) |
| `openai-gpt-5-mini-direct` | `api.openai.com` | `401` | Direct OpenAI test key deactivated (`openai/gpt-5-mini` covered via OpenRouter instead) |

---

## 3. Four Actionable Engineering Bugs & Findings Caught

1. **`openai/gpt-5-mini` Live Interpret (`P_CORRECT`) budget starvation (`15/36` failures, 9 empty outputs)**:
   - Under `build/model-params.config.js` (`openrouter-reasoning`: `reasoning: { effort: 'low' }`), `gpt-5-mini` still spent `448–512` reasoning tokens on short spoken sentences, exhausting BelliedMonkey's `512`-token `P_CORRECT` budget (`finish_reason=length`, returning either empty string `""` or truncated `T:` with no `X:`).
   - Action: Warn in `docs/model-recommendations.md` that `openai/gpt-5-mini` is a top-tier `P_PAGE` model (`98.1%`) but should **not** be used on `512`-token `P_CORRECT` until either budget is raised or `minimal` reasoning is supported.
2. **`google/gemini-3.1-flash-lite` unintentional thinking activation (`26,291` thinking tokens)**:
   - `build/recommend.config.js` previously stated *"注意它不在 openrouter-thinking 行的前缀里"*. In reality, `'google/gemini-3.1-flash-lite'` starts with `'google/gemini'`, so `openrouter-thinking` matched it and injected `reasoning: { effort: 'low' }` — turning thinking **ON** (209–739 reasoning tokens/call), inflating cost to `$0.0253/10k chars`, and causing a mid-JSON truncation on `seg-zh-03 r2` (`739/764` completion tokens spent on thinking).
   - Action: File follow-up Linear ticket to narrow `openrouter-thinking` prefixes or explicitly exclude `google/gemini-3.1-flash-lite` after `/perf-tune` A/B confirmation.
3. **`moonshot-kimi-k2.6` temperature=0.3 HTTP 400** and **`dashscope-qwen-mt-turbo` HTTP 404**:
   - Both are shipped default models in `build/providers.config.js` that broke under live provider protocol/catalog changes. File follow-up Linear tickets to re-verify via `/perf-tune` and update defaults/params.
4. **Source Fidelity vs. World-Knowledge Override (`page-zh-06` `货币政策` "威廉一世" trap)**:
   - The CC BY-SA 4.0 Chinese Wikipedia paragraph explicitly states *"为英格兰国王威廉一世融资"* (a historical typo in the source itself; historically it was William III in 1694).
   - `deepseek-v4-flash`, `qwen3.8-max`, `claude-haiku-4-5`, and `gpt-5-mini` faithfully translated **`William I` (`3/3`)**; `qwen-plus`, `qwen3.8-flash`, `qwen3.7-plus`, and `gemini-3.1-flash-lite` silently overrode the source to **`William III` (`0/3`)**; `gemini-3.7-flash` flipped (`1/3`).

---

## 4. Methodology, Reproducibility & Cost Ledger

- **Dataset (`36` frozen items)**:
  - `P_PAGE` (`18`): 10 `en→zh-CN` + 8 `zh-CN→en` paragraphs from `docs/qa/experiments/e2e-b1-text-mt-20261114/hardset/sources.json` (CC BY-SA 4.0, pinned by `revid`).
  - `P_CORRECT` (`12`): 5 `en→zh-CN` + 5 `zh-CN→en` (FLEURS CC BY 4.0 + real Apple SpeechAnalyzer hypotheses from `e2e-b2`) + 2 `codeswitch→en` (ASCEND CC BY-SA 4.0 + real SA hypotheses).
  - `P_SEG_PROMPT` (`6`): 3 `en→zh-CN` + 3 `zh-CN→en` multi-sentence FLEURS stretches (`4` with `force=true`, `2` with `force=false` + incomplete trailing clause validated by `app/listen-core.js:parseSegReply`).
- **Sampling & Dedup**: `N=3` independent repeats per `(model, item)` = `972` translation calls (`0` transport errors; `784` unique candidate texts, confirming `80.7%` repeat variability across models). Byte-identical repeats within `(itemId, sha256(candidateText))` reuse the exact dual-judge verdict (12/12 zero-flip stability proven in `e2e-b2c`), resulting in `1,568/1,568` (`100%`) complete dual-judge verdicts.
- **Cost Ledger**:
  - Translations (`972` calls across 9 models): `$0.4351` USD
  - Dual blind judges (`1,568` calls via OpenRouter: `gpt-4.1-mini` + `qwen3-235b-a22b-2507`): `$0.5058` USD
  - **Total**: **`$0.9408` USD BYOK** (`$0.00` free credit; cap `$2.80`)

### Reproduce Locally

```bash
node eval/bench/runners/model-mt.js --dry-run          # Verify dataset SHA256 + request shapes ($0)
node eval/bench/runners/model-mt.js --smoke            # 1-item live reachability probe (~$0.005)
node eval/bench/runners/model-mt.js --run --cap=2.80   # Run N=3 live sweep (resumable)
node eval/bench/runners/model-mt.js --judge --cap=2.80 # Run dual blind judges (resumable)
node eval/bench/runners/model-mt.js --aggregate        # Rebuild ledger + 40-item blind sheet ($0)
npm run bench:build && npm run bench:validate          # Rebuild Pareto SVG + run schema gates
```

---

## 5. Honest Limitations & Next Steps

1. **`semanticHumanReview = 0` (Pending Human Blind Audit)**: All quality numbers here come from calibrated dual LLM judges + deterministic `entity-check.js`. Forty blinded `(source, candidate)` pairs are exported in [`human-audit-worksheet.md`](human-audit-worksheet.md) and [`human-audit.csv`](human-audit.csv) (blinding key stored outside git in local cache). Once human scoring completes, `semanticHumanReview` will be updated to `40` alongside judge-vs-human agreement.
2. **Potential FLEURS Pretraining Overlap on `P_CORRECT`**: `google/gemini-3.7-flash`'s `+33.4pp` lead on `P_CORRECT` (`80.6%` vs `47.2%`) included remarkable recoveries such as `"world safe for you" → word "Sie" for you`, `"2005年才年" → 2005财年`, and `"for Serenhu Roi" → for certain who wrote it`. Because Google published FLEURS, we cannot yet separate pure phonetic-context reasoning from potential training exposure to FLEURS sentences; Phase 2 will add non-FLEURS held-out ASR clips to disambiguate.
3. **Single-Region Network & List-Price Direct Estimates**: Latency reflects one residential macOS host on 2026-12-16; direct-vendor USD figures convert exact measured tokens via public list prices, whereas OpenRouter models report exact `usage.cost`.
4. **Follow-Up Product Fixes**: Tracked separately from this benchmark report (`openrouter-thinking` prefix scope for `gemini-3.1-flash-lite`, `gpt-5-mini` `P_CORRECT` budget/recommendation guard, `kimi-k2.6` temperature 0.6, and `qwen-mt-turbo` 404 catalog check).
