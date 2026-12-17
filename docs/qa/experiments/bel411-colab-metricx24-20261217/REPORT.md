# BEL-411 · Google AI Ultra Colab GPU 算力基建与 BM-Bench `$0` 神经评测器校准报告（MetricX-24-QE）

- **日期**：2026-12-17
- **工单**：BEL-411（归属总纲 BEL-410）
- **口径与边界**：`provenance: self-measured` · `freeCreditSpendUsd: 0` · `cashApiCostUsd: 0.00` · `semanticHumanReview: 40`（复用 `BEL-383` 冻结人工确认盲审集 `human-audit.csv`）· `qualityPass: false`（评测仪器校准与算力基建，非产品上线令）

## 0. Google AI Ultra Colab 实测基建盘点

| 维度 | 实测读数 | 说明 |
|---|---|---|
| 认证通路 | `google-colab-cli==0.8.1` + `--auth=adc`（4 scopes） | 无感 headless 自动化，零 Keychain 弹窗 |
| 实测可用 GPU | **NVIDIA L4**（22.03 GB VRAM，CC 8.9，bf16） | 12 vCPU · 52.96 GB RAM · 235.58 GB 可用盘 |
| 实测 CU 消耗速率 | **`2.73 CUs / hr`**（总计本次跑完 893×2 句对仅耗 **`0.19 CUs`**） | 远低于 A100；实测 A100 当时段短暂 HTTP 503，L4 稳定 33s 就绪 |
| 许可与合规关键发现 | `XCOMET-XL` / `wmt22-cometkiwi-da` 为 `CC-BY-NC-SA-4.0` 且 gated；**`google/metricx-24-hybrid-large-v2p6`（1.2B）与 `xl-v2p6`（3.7B）均为 `Apache-2.0` 且 ungated** | 已落地 `eval/colab/check_license.py` + `test/colab-license-gate.test.js`（4 项变异测试守住 Gemini 禁蒸馏、CC-BY-NC、隐私与国区合规） |
| Colab Python 3.13 踩坑与修补 | 预装 `transformers 5.24.1` 下 `AutoTokenizer` 撞 protobuf gencode 7.36.1 vs runtime 6.33.6 冲突 | 改用原生 C++ `sentencepiece.SentencePieceProcessor` 直载 `spiece.model` + 原生 `MT5ForConditionalGeneration`，零 pip 降级直跑 |

## 1. 核心仪器结论（直接指导 BEL-416 / BEL-417 GRPO RL 奖励选型）

1. **`metricx24_large_qe`（1.2B）在 40 条盲审锚点上全面优于 `metricx24_xl_qe`（3.7B）**：ROC-AUC **`0.8307` vs `0.7734`**，单阈值一致率 **`80.0%` vs `72.5%`**，联手 `$0` `entity-check.js` 达 **`82.5%`（33/40）一致率、缺陷召回 TPR `81.3%`（13/16）**，且推理快 **2.46×**（`84.01` vs `34.21 pairs/s`，893 句对仅 **`10.63s`**）。
2. **模型级排序与双盲 LLM 评委高度一致**：在 BM-Bench M2 9 款模型（972 调用）上 Spearman **`ρ = 0.8984`**；在 M2b 真声 SA 非 FLEURS 4 款模型（128 调用）上 Spearman **`ρ = 0.8000`**（准确将 `gemini-3.7-flash` 排第一）。
3. **诚实边界（不替代人工与双盲终审）**：`82.5%` 一致率仍低于双盲大 LLM 评委（`90.0%` / `87.5%` TPR），对个别微妙否定/法条术语仍会漏判。定位为 **大批量筛选与 GRPO 在线 RL 奖励函数（配合 `entity-check.js` 与格式硬校验）**，终审仍保留双盲评委 + 人工盲审。

---

# BEL-411 · BM-Bench `$0` Neural Evaluator Calibration Report (MetricX-24-QE)

- **GPU**: `NVIDIA L4` (22.03 GB VRAM)
- **Scored Unique Pairs**: `893` (expanded across `1100` frozen calls: `972` M2 + `128` M2b Real-SA)
- **Cash API Cost**: `$0.00` (Colab GPU + Apache-2.0 ungated weights; `$0.00` free-credit spend)
- **Human Anchor**: `n=40` blind human-confirmed M2 verdicts (`human-audit.csv`)

## Evaluator: `metricx24_large_qe` (`google/metricx-24-hybrid-large-v2p6-bfloat16`)

- **License**: `Apache-2.0` · **Elapsed**: `10.63s` (`84.01 pairs/s`)
- **Scale**: MetricX-24 `0..25` error score (**lower is better**)

### 1. Calibration vs. 40-Item Blind Human Audit (Compared to Dual LLM Judges `90.0%` Agree / `87.5%` w/ Entity TPR)

| Metric | Value |
|---|---:|
| Mean Error on Human PASS (`n=24`) | **2.178** |
| Mean Error on Human FAIL (`n=16`) | **5.752** |
| Defect Detection **ROC-AUC** | **0.8307** |
| Spearman `rho` (Error vs Human Fail) | **0.5614** |
| Point-Biserial Pearson `r` | **0.4812** |
| Best Single-Threshold Agreement (`thr=3.5469`) | **80.0%** (32/40, TPR 11/16, FPR 3/24) |
| Best Combined (`MetricX >= 3.5469` OR `$0` `entity-check.js`) | **82.5%** (33/40, TPR 13/16, FPR 4/24) |

### 2. BM-Bench M2 9-Model Ranking (Lower Error = Better)

- Model-level Spearman `rho` vs Dual LLM Judge: **`0.8984`**

| Rank | Model | Mean MetricX Error (± SE) | Dual LLM Judge Pass | `P_PAGE` | `P_CORRECT` | `P_SEG_PROMPT` |
|---:|---|---:|---:|---:|---:|---:|
| 1 | `dashscope-qwen-plus` | **2.250** ± 0.132 | 76.8% | 2.005 | 2.679 | 2.128 |
| 2 | `openrouter-gemini-3.7-flash` | **2.340** ± 0.143 | 89.8% | 2.377 | 2.311 | 2.287 |
| 3 | `dashscope-qwen3.8-flash` | **2.490** ± 0.152 | 75.0% | 2.346 | 2.979 | 1.948 |
| 4 | `deepseek-v4-flash` | **2.558** ± 0.141 | 74.1% | 2.535 | 2.930 | 1.883 |
| 5 | `dashscope-qwen3.8-max` | **2.588** ± 0.194 | 75.9% | 2.343 | 2.646 | 3.205 |
| 6 | `openrouter-gemini-3.1-flash-lite` | **3.012** ± 0.318 | 74.1% | 2.452 | 3.594 | 3.529 |
| 7 | `anthropic-claude-haiku-4-5` | **3.108** ± 0.256 | 74.1% | 2.559 | 3.312 | 4.350 |
| 8 | `qwencloud-qwen3.7-plus` | **3.424** ± 0.440 | 73.2% | 2.256 | 3.045 | 7.687 |
| 9 | `openrouter-gpt-5-mini` | **5.833** ± 0.706 | 68.5% | 2.760 | 11.641 | 3.436 |

### 3. BM-Bench M2b Real-SA 4-Model Ranking (Lower Error = Better)

- Model-level Spearman `rho` vs Dual LLM Judge: **`0.8`**

| Rank | Model | Mean MetricX Error (± SE) | Dual LLM Judge Pass | `P_PAGE` | `P_CORRECT` | `P_SEG_PROMPT` |
|---:|---|---:|---:|---:|---:|---:|
| 1 | `openrouter-gemini-3.7-flash` | **1.787** ± 0.174 | 93.8% | — | 1.787 | — |
| 2 | `dashscope-qwen-plus` | **1.929** ± 0.194 | 81.2% | — | 1.929 | — |
| 3 | `dashscope-qwen3.8-max` | **2.227** ± 0.370 | 87.5% | — | 2.227 | — |
| 4 | `deepseek-v4-flash` | **2.459** ± 0.354 | 75.0% | — | 2.459 | — |

## Evaluator: `metricx24_xl_qe` (`google/metricx-24-hybrid-xl-v2p6-bfloat16`)

- **License**: `Apache-2.0` · **Elapsed**: `26.1s` (`34.21 pairs/s`)
- **Scale**: MetricX-24 `0..25` error score (**lower is better**)

### 1. Calibration vs. 40-Item Blind Human Audit (Compared to Dual LLM Judges `90.0%` Agree / `87.5%` w/ Entity TPR)

| Metric | Value |
|---|---:|
| Mean Error on Human PASS (`n=24`) | **2.356** |
| Mean Error on Human FAIL (`n=16`) | **4.230** |
| Defect Detection **ROC-AUC** | **0.7734** |
| Spearman `rho` (Error vs Human Fail) | **0.4642** |
| Point-Biserial Pearson `r` | **0.4733** |
| Best Single-Threshold Agreement (`thr=3.2344`) | **72.5%** (29/40, TPR 9/16, FPR 4/24) |
| Best Combined (`MetricX >= 3.2344` OR `$0` `entity-check.js`) | **75.0%** (30/40, TPR 11/16, FPR 5/24) |

### 2. BM-Bench M2 9-Model Ranking (Lower Error = Better)

- Model-level Spearman `rho` vs Dual LLM Judge: **`0.8984`**

| Rank | Model | Mean MetricX Error (± SE) | Dual LLM Judge Pass | `P_PAGE` | `P_CORRECT` | `P_SEG_PROMPT` |
|---:|---|---:|---:|---:|---:|---:|
| 1 | `dashscope-qwen-plus` | **2.272** ± 0.107 | 76.8% | 2.151 | 2.455 | 2.268 |
| 2 | `openrouter-gemini-3.7-flash` | **2.364** ± 0.128 | 89.8% | 2.523 | 2.095 | 2.421 |
| 3 | `dashscope-qwen3.8-flash` | **2.579** ± 0.129 | 75.0% | 2.563 | 2.774 | 2.240 |
| 4 | `deepseek-v4-flash` | **2.649** ± 0.125 | 74.1% | 2.693 | 2.841 | 2.135 |
| 5 | `dashscope-qwen3.8-max` | **2.942** ± 0.255 | 75.9% | 2.588 | 2.634 | 4.621 |
| 6 | `openrouter-gemini-3.1-flash-lite` | **2.962** ± 0.272 | 74.1% | 2.663 | 3.094 | 3.591 |
| 7 | `anthropic-claude-haiku-4-5` | **3.115** ± 0.240 | 74.1% | 2.728 | 2.800 | 4.909 |
| 8 | `qwencloud-qwen3.7-plus` | **3.463** ± 0.427 | 73.2% | 2.534 | 2.624 | 7.928 |
| 9 | `openrouter-gpt-5-mini` | **5.765** ± 0.667 | 68.5% | 3.069 | 10.252 | 4.878 |

### 3. BM-Bench M2b Real-SA 4-Model Ranking (Lower Error = Better)

- Model-level Spearman `rho` vs Dual LLM Judge: **`0.8`**

| Rank | Model | Mean MetricX Error (± SE) | Dual LLM Judge Pass | `P_PAGE` | `P_CORRECT` | `P_SEG_PROMPT` |
|---:|---|---:|---:|---:|---:|---:|
| 1 | `openrouter-gemini-3.7-flash` | **1.894** ± 0.233 | 93.8% | — | 1.894 | — |
| 2 | `dashscope-qwen-plus` | **1.943** ± 0.286 | 81.2% | — | 1.943 | — |
| 3 | `dashscope-qwen3.8-max` | **2.211** ± 0.324 | 87.5% | — | 2.211 | — |
| 4 | `deepseek-v4-flash` | **2.883** ± 0.370 | 75.0% | — | 2.883 | — |
