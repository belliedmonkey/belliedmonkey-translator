# BEL-579 · Last Translation Benchmark (`LTBv1`) Binary Rule Verifier & Clean-Room BFE 1.1 Taxonomy Report

- **Date**: `2026-12-28`
- **Issue**: `BEL-579`
- **Provenance**: `self-measured` (new translations & verifier calls), `third-party` (`LTBv1` `data/v1.json` CC BY 4.0)
- **Spend**: **`$0.057992` BYOK actual** (`<= $0.10` cap; `$0.00` free credit; `deepseek-flash` billed at conservative Peak rate `$0.30/$1.20` per 1M)
- **Honesty locks**: `compositeScore = null`, `qualityPass = false`, **`semanticHumanReview = 0`**, `clientBundled = false`
- **Verdict**: **`adopt-with-caveat`** (adopt per-item `verification_rules[]` schema, `deepseek-flash` binary verifier, clean-room BFE 1.1 structural metadata, and `LTBv1` offline anti-saturation track; expand v2 slice to mix mid-difficulty items to unlock `>= 15 pp` inter-model spread beyond floor compression)

---

## 1. License, Clean-Room & Provenance Audit

| External Asset | License | Usage in This Repo | Hard Boundary |
|---|---|---|---|
| `zouhar/last-translation-benchmark` (`data/v1.json`, HF rev `a483825ddbe2d7756f5bdfb1e4f611bee9026c4c`, 89,844,904 B, SHA-256 `99fa3d547530b64b45fa3181811fba11281a013c53b9959091f770a5f6594b9f`) | **CC BY 4.0** | Stratified 51-item text-only slice (`eval/bench/datasets/ltbv1-bm-slice-v1.json`, SHA-256 `819bf50b...`) + 120 balanced calibration tuples (SHA-256 `a85f1ef3...`); base64 `source_media` stripped | Offline eval only; **never bundled** into app or browser extension |
| `zouharvi/last-translation-benchmark` scripts (`arXiv:2609.04173`) | **MIT** | Primary-source provenance audit only (`scripts/03a-prepare_release.py`) | Zero external Python runtime dependency |
| `Benchmarks' First Exam` (`BFE 1.1`, `arXiv:2612.02337`) | **`CC BY-NC-SA 4.0`** (paper prose & figures) | Clean-room structural band metadata (`eval/bench/lib/bfe-taxonomy.js`, `bench/results/bfe-taxonomy-v1.json`) written in our own words with citation only | Zero verbatim text, rubric wording, or figure copied |
| `Benchmark Radar` UI / restricted data | `AGPL-3.0` / non-commercial data | **Not used** | Zero files fetched or imported |

### Critical Primary-Source Provenance Catch (`scripts/03a-prepare_release.py:145`)

Inspection of the official MIT release script revealed that the released `translations[].verified` boolean array in `LTBv1` `data/v1.json` is **`verified_extra["Gemini 3.1 Pro"]` (`google/gemini-3.1-pro-preview` automated verifier output)** — **NOT** raw per-rule human verification annotations. Human peer review covers the submitted examples, `verification_rules[]`, and `human` reference translations (with `LTBv1-eval` filtering `human` to pass `>= 0.75` across verifiers). Every dataset and result JSON in this repo labels this explicitly as `ltbv1-released-verifier:gemini-3.1-pro-preview`.

---

## 2. Corpus Overlap with BelliedMonkey 12 Core Languages + `yue` / `zh-TW` / `zh-HK`

| Subset | Total Items | Text | Image | Audio | Video | `LTBv1-eval` Tagged |
|---|---:|---:|---:|---:|---:|---:|
| Full `LTBv1` (`data/v1.json`) | `3,456` | `3,244` | `164` | `47` | `1` | `911` |
| Loose BM-12+`yue`/`zh-TW` (incl. dialects/scripts) | `1,130` | `1,057` | `51` | `22` | `0` | `248` |
| **Strict BM-12+`yue`/`zh-TW`/`zh-HK`** (excl. Braille/Morse/IPA/niche dialects) | **`1,056`** | **`991`** | **`50`** | **`15`** | **`0`** | **`225`** |

- Strict BM pairs carry **`54,547` rule verdicts** (`18,456 True` / `36,091 False`, zero length mismatches).
- Special languages: `zh-TW` (`4` items, `1` in `LTBv1-eval`), `zh-HK` (`13`), `yue` (`6`), `pt` (`2`), **`th` (`1` image-only item `ID=96`, `0` text items)**.
- Top strict multimodal pairs (`source_media`, stats only — blobs not stored):
  - Image (`50`): `zh-CN→en` (`13`), `de→en` (`13`), `en→de` (`7`), `en→zh-CN` (`5`), `ar→en` (`4`), `th→en` (`1`), etc.
  - Audio (`15`): `zh-CN→en` (`9`), `de→en` (`2`), `en→zh-CN` (`2`), `fr→en` (`1`), `it→en` (`1`).

Frozen slice `eval/bench/datasets/ltbv1-bm-slice-v1.json`: **`51` text-only items / `74` binary rules** (`45` `LTBv1-eval` + `1` `zh-CN→zh-TW` + `1` `zh-TW→en` + `3` `yue→en` + `1` `fr→pt`), plus **`120` balanced calibration tuples** (`60 True / 60 False`, human capped at `15`).

---

## 3. L6 Meta-Evaluation: Binary Rule Verifier Calibration (`120` Balanced Tuples)

All `240` calibration calls returned HTTP 200 with **`0` parse failures** (`thinking:disabled` / `enable_thinking:false`, `temperature=0`). Reference labels are `ltbv1-released-verifier:gemini-3.1-pro-preview`.

| Verifier | Parsed | Agreement ↑ | Cohen's `κ` ↑ | **FP (漏杀)** ↓ | **FN (误杀)** ↓ | Precision | Recall | F1 | `human` (15) | `MT` (105) |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| **`deepseek-flash`** | `120/120` | **`90.8%`** | **`0.8167`** | `6.7%` (4/60) | `11.7%` (7/60) | `93.0%` | `88.3%` | `90.6%` | `93.3%` | `90.5%` |
| `dashscope-qwen-plus` | `120/120` | `78.3%` | `0.5667` | `5.0%` (3/60) | **`38.3%` (23/60)** | `92.5%` | `61.7%` | `74.0%` | `73.3%` | `79.0%` |
| `dual-AND` | `120/120` | `79.2%` | `0.5833` | **`1.7%` (1/60)** | `40.0%` (24/60) | `97.3%` | `60.0%` | `74.2%` | — | — |
| `dual-OR` | `120/120` | **`90.0%`** | `0.8000` | `10.0%` (6/60) | `10.0%` (6/60) | `90.0%` | `90.0%` | `90.0%` | — | — |

**Qualitative failure mode observed in `qwen-plus` (`FN = 38.3%`)**: `qwen-plus` exhibited logical self-contradiction on subtle pragmatic/reference rules — e.g., on `cal-211-0` (`ko→en`), it wrote `"Translation incorrectly says 'your wife' but P3 is male; '아내분' refers to P3's wife, so 'your wife' is inaccurate"`, and on `cal-2513-0` (`zh-CN→en`, `human`), it falsely flagged `"pretending to be lesbian"`. **`deepseek-flash` cleared `>= 85%` agreement (`90.8%`, `κ = 0.8167`) cleanly.**

---

## 4. Live `P_PAGE` Translation Results (`51` Items × `74` Rules, `N=1`, `$0.057992` Total BYOK)

Published `LTBv1` baselines on this exact 51-item slice (`ltbv1-released-verifier:gemini-3.1-pro-preview`): `human` **`100.0%`** (`51/51`), `Gemini 3.1 Pro` `9.8%` (`5/51`, rule `29.7%`), `GPT-5.6 Sol` / `Qwen 3.7 Plus` / `Deepseek V4 Pro` / `Claude Sonnet 4.5` `5.9%` (`3/51`), `Gemini 3.5 Flash Lite` `2.0%` (`1/51`), `Qwen 3.7 Flash` `0.0%` (`0/51`).

| Active Route | Calls | P50 / P90 (ms) | Tr Cost (USD) | **`deepseek-flash` Verifier** (Item / Rule) | `qwen-plus` Verifier (Item / Rule) | Cross-Vendor Only | `dual-AND` Strict (Item / Rule) |
|---|---:|---:|---:|---:|---:|---:|---:|
| **`deepseek-flash`** | `51/51` | **`395 / 634`** | `$0.003570` | `5.9%` (`3/51`) / **`24.3%`** (`18/74`) | `7.8%` (`4/51`) / `23.0%` (`17/74`) | `7.8%` (`4/51`) | `3.9%` (`2/51`) / **`20.3%`** (`15/74`) |
| **`dashscope-qwen3.8-max`** | `51/51` | `1,018 / 1,939` | `$0.005009` | **`11.8%` (`6/51`)** / `23.0%` (`17/74`) | `7.8%` (`4/51`) / `16.2%` (`12/74`) | **`11.8%` (`6/51`)** | `3.9%` (`2/51`) / `12.2%` (`9/74`) |
| **`dashscope-qwen-plus`** | `51/51` | `723 / 1,781` | **`$0.001162`** | `2.0%` (`1/51`) / `13.5%` (`10/74`) | `5.9%` (`3/51`) / `14.9%` (`11/74`) | `2.0%` (`1/51`) | `2.0%` (`1/51`) / `12.2%` (`9/74`) |

- **Notable qualitative catches**:
  - `ltb-2377` (`zh-CN→zh-TW`, `丑时出生的丑角在后台扮丑时，发现道具钟表的发条坏了。`): `qwen3.8-max` and `qwen-plus` correctly converted `扮丑 → 扮醜` (`4/4` rules passed), while `deepseek-flash` left `扮丑` unconverted (caught!).
  - `ltb-4709` (`fr→pt`, `C'est un T2 avec un grand séjour.`): all 3 models missed the French→Portuguese housing-term shift (`T2` = 1-bedroom in France vs. 2-bedroom in Portugal).
- **Spend breakdown**: `deepseek-flash` `$0.039745` (Peak rate conservative) + `dashscope-qwen-plus` `$0.013238` + `dashscope-qwen3.8-max` `$0.005009` = **`$0.057992`** (`837` calls, `0` errors, `0` thinking tokens, **`$0.00` free credit**).

---

## 5. Honest Verdict & Caveats (`adopt-with-caveat`)

| Exit Criterion | Measured | Result |
|---|---|---|
| Strict BM `LTBv1-eval` overlap `>= 30` items | **`225`** items (`1,056` strict all-modalities) | **PASS** |
| Break `>= 95%` saturation ceiling | Max **`11.8%`** (`deepseek-flash` verifier) / **`3.9%`** (`dual-AND`) | **PASS** |
| Verifier agreement `>= 85%` vs. LTBv1 released `verified` | **`90.8%`** (`deepseek-flash`, `κ = 0.8167`) | **PASS** (note provenance is `Gemini 3.1 Pro` verifier, not raw human) |
| Spread `>= 15 pp` | vs. `human` (`100%`): **`88.2–96.1 pp`**; **among the 3 live routes alone**: **`9.8 pp`** (`deepseek-flash` verifier) / **`1.9 pp`** (`dual-AND`) | **FLOOR EFFECT CAVEAT** |

**Why `adopt-with-caveat`**: Selecting the hardest tail of `LTBv1-eval` pushed all 3 routes into a `2%–12%` floor, compressing inter-model spread to `9.8 pp` (`< 15 pp`). For `v2`, expand the regression slice to include mid-difficulty `LTBv1` items (10%–70% published pass rate) or all `225` strict `LTBv1-eval` items, run `N >= 3` repeats per model (this Phase 0 used `N=1` to respect `<= $0.10`), and perform a small fresh blind human audit (`semanticHumanReview=0` today).
