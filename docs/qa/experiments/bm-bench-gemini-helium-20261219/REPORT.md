# BM-Bench M1/M2/M2b/M5a: Gemini Helium (`google/gemini-helium`) 翻译 LLM 实测报告

- **日期**：2026-12-19（Linear `BEL-456`）
- **来源口径**：`self-measured` · **赛道**：`Track-S`（M1 参数探针）+ `Track-P`（M2 / M2b v2 / M5a 冻结公开语料）
- **被测模型**：`google/gemini-helium`（OpenRouter，主跑精确 `usage.cost`）& `gemini-helium`（Gemini Direct `generativelanguage.googleapis.com/v1beta/openai/chat/completions`，M1 参数核验）
- **公开定价**：输入 `$1.50 / 1M tokens` · 输出（含思考）`$7.50 / 1M tokens` · 缓存输入 `$0.075 / 1M tokens`
- **实测总开销**：**`$0.3180` USD BYOK**（M1 `$0.0444` + M2 `$0.1926` + M2b v2 `$0.0547` + M5a `$0.0263`；**`$0.00` 免费额度**）
- **人审与合分声明**：`semanticHumanReview = 0`（复用 2026-12-16 40 条盲审标定的同一对双盲评委 `openai/gpt-4.1-mini` + `qwen/qwen3-235b-a22b-2507`，`unified-v1` SHA `2fa67bbe`，配合确定性 `$0` `entity-check.js` 与 `checkZhTwPurity`），`compositeScore = null`，`qualityPass = false`
- **机读产物**：[`result.json`](result.json) · 更新后的 10 模型总台账 [`bench/results/models/model-mt-v1.json`](../../../../bench/results/models/model-mt-v1.json) · Pareto 图 [`bench/results/charts/bm-bench-mt-pareto.svg`](../../../../bench/results/charts/bm-bench-mt-pareto.svg)

---

## 0. 核心结论与选型裁定

1. **上线即抓出未调优预算饿死缺陷（M1），已落地窄前缀 `minimal` 防护**：
   - 未发推理参数时，`google/gemini-helium`（OpenRouter）与 `gemini-helium`（Gemini Direct）在 870 字维基长段（`max_tokens=2000`）上均触发 **`HTTP 200` + `finish_reason=length` + 正文 `0` 字**（OpenRouter 首遍 `11,735 ms`、`think=2,000/2,000`、`$0.015435`；Direct 首遍 `8,899 ms`）。
   - 显式下发 `reasoning: { effort: 'minimal' }`（OpenRouter）或 `reasoning_effort: 'minimal'`（Gemini Direct）后，思考稳定归零（**后续 M2 / M2b / M5a 共 164/164 次调用 `reasoningTokens === 0`、零饿死**），单段耗时压至 `1.89–2.96s`（提速 ~5–6×），单次费用降 **~7.2×**（`$0.0154 → $0.00211`）。
   - `effort: 'low'` 在 OpenRouter 仍偶发思考（`195 tok` / `$0.003525`）；`effort: 'none'` 与 `enabled: false` 在 OpenRouter 均直接返回 `HTTP 400`（`Reasoning is mandatory for this endpoint and cannot be disabled.`）。已在 `build/model-params.config.js`（`openrouter-gemini-minimal`、`gemini-helium-compat`）与 `build/perf-ledger.config.js` 落地窄前缀兜底，与 `BEL-443` 动态目录一致。
2. **翻译场景综合处于帕累托劣势（`pareto-dominated-for-translation`）——不替换现有默认引擎**：
   - **BM-Model M2（36 条三契约 × N=3）**：综合 **`79.6% ± 1.3pp`** 排第 **2/10**（仅次于 `google/gemini-3.7-flash` 的 **`89.8% ± 1.3pp`**，落后 `-10.2pp`），`P_PAGE` **`90.7%`** 排第 8/10（落后 `deepseek-v4-flash` `98.1%` 达 `-7.4pp`），`P_CORRECT` **`61.1%`** 排第 2/10，`P_SEG` 严格双评委 **`83.3%`**（格式合规 **`100.0%`**，唯一扣分项为 `judge-a` 误判 `Aerosmith → 史密斯飞船乐队`，见 §2.1）。
   - **成本硬伤**：即便 `effort: minimal` 把思考压到 `0`，`$1.50 / $7.50` 单价仍使其成为**全套评测最贵模型**——M2 实付 **`$0.0537 / 万字`**（比 `gemini-3.7-flash` 贵 **1.70×**、比 `deepseek-v4-flash` 贵 **11.9×**、比 `qwen3.8-flash` 贵 **48.8×**），M2b **`$0.0852 / 万字`**，M5a **`$0.0570 / 万字`**。
   - **唯一优势**：相比 `gemini-3.7-flash`，P50 提速 **26%–29%**（M2 `1,767 ms` vs `2,494 ms`；M2b `2,035 ms` vs `2,737 ms`），零 FLEURS 实机 SA 纠错 **`90.6% ± 2.2pp`** 与 `gemini-3.7-flash`（`93.8% ± 3.1pp`）在 `2×SE` 内统计打平，M5a 6 语对达 **`95.83%`**、实体零错（`0/24`）且繁中纯净 **`4/4`（100%）**。
   - **产品建议**：维持 `google/gemini-3.7-flash`（OpenRouter 默认）与 `deepseek-v4-flash` / `qwen3.8-flash`（高速低价基线）不变；保留 `build/model-params.config.js` 的 `minimal` 窄前缀行，保障手动填 `gemini-helium` 的 BYOK 用户不撞预算饿死。

---

## 1. M1 思考税与参数实测（870 字维基正文，`max_tokens=2000`，每组 2 遍）

| 端点 | 参数候选 | Rep 1 / Rep 2 耗时 | HTTP / `finish` | `think` tok | 正文字数 | OpenRouter 实付 | 结论 |
|---|---|---:|---|---:|---:|---:|---|
| `openrouter.ai` (`google/gemini-helium`) | 基线（无 `reasoning`） | `11,735` / `10,953 ms` | `200 length` / `200 stop` | **`2,000`** / `1,702` | **`0` (饿死)** / `285` | `$0.015435` / `$0.014865` | 预算饿死 |
| `openrouter.ai` (`google/gemini-helium`) | **`reasoning:{effort:'minimal'}`** | **`1,894` / `2,958 ms`** | `200 stop` / `200 stop` | **`0` / `0`** | `289` / `298` | **`$0.002107` / `$0.002145`** | **adopted** |
| `openrouter.ai` (`google/gemini-helium`) | `reasoning:{effort:'low'}` | `3,665` / `1,948 ms` | `200 stop` / `200 stop` | `195` / `0` | `283` / `292` | `$0.003525` / `$0.002115` | 仍偶发思考 |
| `openrouter.ai` (`google/gemini-helium`) | `reasoning:{effort:'none'}` / `enabled:false` | `105–116 ms` | **`400`** | — | `0` | — | `Reasoning is mandatory` |
| `openrouter.ai` (`google/gemini-helium`) | `reasoning_effort:'minimal'`（顶层） | `1,878` / `1,899 ms` | `200 stop` / `200 stop` | `0` / `0` | `291` / `288` | `$0.002077` / `$0.002107` | 有效；沿用嵌套规范 |
| `generativelanguage.googleapis.com` (`gemini-helium`) | 基线（无 `reasoning_effort`） | `8,899` / `7,352 ms` | `200 length` / `200 stop` | `n/a` | **`0` (饿死)** / `289` | `n/a` | 预算饿死 |
| `generativelanguage.googleapis.com` (`gemini-helium`) | **`reasoning_effort:'minimal'`** | **`2,072` / `2,230 ms`** | `200 stop` / `200 stop` | `n/a` | `287` / `289` | `n/a` | **adopted** |
| `generativelanguage.googleapis.com` (`gemini-helium`) | `reasoning_effort:'low'` | `2,665` / `2,429 ms` | `200 stop` / `200 stop` | `n/a` | `293` / `291` | `n/a` | 略慢 |
| `generativelanguage.googleapis.com` (`gemini-helium`) | `reasoning_effort:'none'` | `2,149` / `1,791 ms` | `200 stop` / `200 stop` | `n/a` | `286` / `295` | `n/a` | 旧型号 400，改用 `minimal` |

---

## 2. BM-Model M2：10 模型应用契约翻译 Pareto（36 条冻结 `Track-P` × `N=3`）

复用 `.local/bm-bench-m2-cache/` 既有 9 款模型与统一评委缓存，新增 `openrouter-gemini-helium` 108 次调用（0 失败）与 182 次新双盲评委（0 失败，增量总耗 **`$0.1926`** BYOK）。

| Model (`id`) | Overall (`36 × N=3`) | `P_PAGE` (`18`) | `P_CORRECT` (`12`) | `P_SEG` (`6`) | Format OK | `P_PAGE` P50 | Cost / 10k chars | Think Tok | `entity-check` Fail | `威廉一世` |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| **`google/gemini-3.7-flash`** *(OR)* | **89.8% ± 1.3pp** | 92.6% | **80.6%** | **100.0%** | 99.1% | 2,494 ms | `$0.0316` *(OR)* | 3,759 | 7.4% | 1/3 |
| **`google/gemini-helium`** *(OR, minimal)* | **79.6% ± 1.3pp** | 90.7% | **61.1%** | 83.3% *(见 §2.1)* | **100.0%** | **1,767 ms** | **`$0.0537`** *(OR)* | **0** | 5.6% | 2/3 |
| `qwen-plus` *(DashScope)* | 76.9% ± 1.7pp | 90.7% | 47.2% | 94.4% | **100.0%** | 3,317 ms | `$0.0025` *(est)* | 0 | 5.6% | 0/3 |
| `qwen3.8-max` *(DashScope)* | 75.9% ± 1.7pp | 96.3% | 47.2% | 72.2% | **100.0%** | 3,071 ms | `$0.0116` *(est)* | 0 | **2.8%** | **3/3** |
| `qwen3.8-flash` *(DashScope)* | 75.0% ± 1.5pp | 96.3% | 44.4% | 72.2% | **100.0%** | 1,670 ms | **`$0.0011`** *(est)* | 0 | 8.3% | 0/3 |
| `deepseek-v4-flash` *(DeepSeek)* | 74.1% ± 1.3pp | **98.1%** | 25.0% | **100.0%** | **100.0%** | **979 ms** | `$0.0045` *(est)* | 0 | **2.8%** | **3/3** |
| `claude-haiku-4-5-20251001` *(Anthropic)* | 74.1% ± 1.1pp | 96.3% | 44.4% | 66.7% | 97.2% | 2,113 ms | `$0.0438` *(est)* | 0 | 5.6% | **3/3** |
| `google/gemini-3.1-flash-lite` *(OR)* | 74.1% ± 1.9pp | 87.0% | 47.2% | 88.9% | 96.3% | 1,786 ms | `$0.0253` *(OR)* | 26,291 | 6.5% | 0/3 |
| `qwen3.7-plus` *(QwenCloud)* | 73.1% ± 1.7pp | 94.4% | 41.7% | 72.2% | 95.4% | 3,119 ms | `$0.0099` *(est)* | 0 | 11.1% | 0/3 |
| `openai/gpt-5-mini` *(OR)* | 68.5% ± 1.3pp | **98.1%** | 16.7% *(starved)* | 83.3% | 86.1% | 3,722 ms | `$0.0391` *(OR)* | 29,094 | 3.0% | **3/3** |

### §2.1 M2 失败案例解剖（22/108 次双评委未过）
- **`P_SEG_PROMPT`（3/18 未过，全在同一条 `seg-en-03`）**：模型 100% 遵守 JSON 与 `remainderHeld=true` 契约，将 `Aerosmith` 译为大陆通用乐队名 **`史密斯飞船乐队`**。`judge-b`（`qwen3-235b`）3/3 通过，而 **`judge-a`（`gpt-4.1-mini`）3/3 误判**为「非标准译名」（与 40 条盲审 `AUD-26` `空中铁匠` 覆写互为镜像）。为保证 10 模型横向口径公平，官方台账保留严格双评委原值（`P_SEG 83.3%` / 综合 `79.6%`），此处透明标注真实分句表现等价 `100.0%`（综合等价 `82.4%`）。
- **`P_PAGE`（5/54 未过）**：`page-zh-02`（3/3，将台湾公司法「兩合公司」误译为 `unlimited companies with limited liability shareholders`）、`page-zh-03`（1/3，将「無人居住的出租單位」误译为 `owner-occupied housing units`）、`page-zh-06`（1/3，将原文「威廉一世」擅自改写为 `King William III`）。
- **`P_CORRECT`（14/36 未过）**：`corr-en-03`（3/3，未能从 `"world safe for you"` 还原德语 `word "Sie" for you`）、`corr-en-05`（3/3，将 `"for Serenhu Roi"` 臆译为「原因」而非 `who wrote it`）、`corr-zh-01`（3/3，「地下深穴」ASR 错词译成 `underground ice caves`）、`corr-cs-01`（3/3，混语加词 `Then I think`）、`corr-zh-05`（2/3，将「拉力五倍」作用域扩大到游泳和跳远）。

---

## 3. BM-Model M2b：零 FLEURS 实机 Apple SpeechAnalyzer 纠错对照（16 条 × `N=2`）

同一套冻结 [`eval/bench/datasets/p-correct-nonfleurs-v2.json`](../../../../eval/bench/datasets/p-correct-nonfleurs-v2.json)（EN WER `14.85%` / ZH CER `18.19%`，零 FLEURS / 零 ASCEND），实耗 **`$0.0547` BYOK**（`model-mt-nonfleurs-v2.json` 保持 Wave 2 冻结 SHA 不动）。

| Model (`id`) | Overall (`16 × N=2`) | `en→zh-CN` | `zh-CN→en` | P50 耗时 | Cost / 10k chars | Think Tok | `entity-check` Fail |
|---|---:|---:|---:|---:|---:|---:|---:|
| `openrouter-gemini-3.7-flash` *(Wave 2)* | **93.8% ± 3.1pp** | 87.5% | 100.0% | 2,737 ms | `$0.0704` *(OR)* | 3,458 | **0/32** |
| **`openrouter-gemini-helium`** *(2026-12-19, minimal)* | **90.6% ± 2.2pp** | 87.5% | 93.8% | **2,035 ms** | **`$0.0852`** *(OR)* | **0** | 1/32 (`3.1%`) |
| `dashscope-qwen3.8-max` *(Wave 2)* | 87.5% ± 3.1pp | 87.5% | 87.5% | 2,391 ms | `$0.0183` *(est)* | 0 | 2/32 |
| `dashscope-qwen-plus` *(Wave 2)* | 81.3% ± 0.0pp | 75.0% | 87.5% | 2,774 ms | **`$0.0039`** *(est)* | 0 | **0/32** |
| `deepseek-v4-flash` *(Wave 2)* | 75.0% ± 3.1pp | 62.5% | 87.5% | **717 ms** | `$0.0068` *(est)* | 0 | 2/32 |

- **结论**：排除 FLEURS 语料重叠后，`gemini-helium`（`90.6% ± 2.2pp`）与 `gemini-3.7-flash`（`93.8% ± 3.1pp`）在 `2×SE` 内统计打平（仅 `nf-en-05` 2/2 拆句误译与 `nf-zh-07` 1/2 `reduced by six times`），速度比 `3.7-flash` 快 **26%** 且 0 思考 token，但成本仍高 **21%**（比 `qwen3.8-max` 贵 4.6×）。

---

## 4. BM-Model M5a：6 语对多语言与繁中纯净门（24 条 CC0-1.0）

同一套冻结 [`eval/bench/datasets/model-simul-v1.json`](../../../../eval/bench/datasets/model-simul-v1.json)（`en↔zh-CN` / `en→zh-TW` / `ja/ko/de/fr→zh-CN`），实耗 **`$0.0263` BYOK**（`model-simul-v1.json` 保持 Wave 3 冻结 SHA 不动）。

| Model (`id`) | 双评委通过 | `entity-check` 零错 | `zh-TW` 纯净门 | P50 耗时 | Cost / 10k chars |
|---|---:|---:|---:|---:|---:|
| **`openrouter-gemini-helium`** *(2026-12-19, minimal)* | **95.83% (23/24)** | **100.0% (0 fail)** | **4/4 (100% TW 术语)** | 1,052 ms | **`$0.0570`** *(OR)* |
| `deepseek-v4-flash` *(Wave 3)* | **95.83% (23/24)** | **100.0% (0 fail)** | **4/4 (100%)** | **362 ms** | `$0.0055` *(est)* |
| `dashscope-qwen-mt-plus` *(Wave 3)* | **95.83% (23/24)** | 91.67% | **4/4 (100%)** | 445 ms | `$0.0058` *(est)* |
| `qwencloud-qwen3.7-plus` *(Wave 3)* | **95.83% (23/24)** | 91.67% | **4/4 (100%)** | 1,639 ms | `$0.0107` *(est)* |
| `dashscope-qwen-plus` *(Wave 3)* | **95.83% (23/24)** | 91.67% | 3/4 (93.75%) | 1,300 ms | `$0.0029` *(est)* |
| `google-web-free` *(Wave 3)* | **95.83% (23/24)** | 95.83% | 3/4 (81.25%) | 1,233 ms | **`$0.0000`** |
| `dashscope-qwen-mt-flash` *(Wave 3)* | 91.67% (22/24) | 91.67% | **4/4 (100%)** | **335 ms** | `$0.0019` *(est)* |
| `ark-doubao-seed-translation-250915` *(Wave 3, rejected)* | 79.17% (19/24) | 87.5% | 0/4 (37.5%) | 1,105 ms | `$0.0032` *(est)* |

- **明细**：`en→zh-CN` 4/4、`zh-CN→en` 4/4、`en→zh-TW` 4/4（0 简字泄露、0 大陆 IT 词泄露、100% 台湾术语命中）、`ja→zh-CN` 4/4、`ko→zh-CN` 4/4、`fr→zh-CN` 2/2、`de→zh-CN` 1/2（唯一未过项 `m5-de-zhcn-02`，`judge-b` 判德语否定范围 `nicht über den 30. November hinaus` 偏差，`judge-a` 通过）。质量与 `deepseek-v4-flash` 持平，但费用高 **10.3×**、延迟慢 **2.9×**。

---

## 5. 诚实边界与局限

1. **`semanticHumanReview = 0`**：Gemini Helium 全部输出经 40 条盲审标定的双盲评委（90.0% 一致率）+ 确定性 `entity-check.js` / `checkZhTwPurity` 评估，尚未对 Helium 单独新增人工盲审抽样。
2. **仅评测 `effort: minimal`**：M1 实证基线默认档位会饿死 2,000-token 预算且单段费用暴涨至 `$0.0154`，即便 `minimal` 亦已是全套最贵模型（`$0.0537/万字`），故未再扫 `low/medium/high`。
3. **跨日单区时延**：基线 9 模型测于 2026-12-16、Gemini Helium 测于 2026-12-19，均为同一住宅宽带 macOS 宿主经 OpenRouter 单区路由，非全球 CDN 均值。
