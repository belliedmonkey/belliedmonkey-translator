# BEL-550 实测报告：`@sunruichao` 裁判指令去提示改写前后同模型 `ΔpassRate` 对照

- **实验 ID**：`bel550-rewrite-delta-20261225`
- **日期**：2026-12-25
- **关联议题**：`BEL-550`
- **来源口径（Provenance）**：全部新测数字为 **`self-measured`**（2026-12-25）；20 条参考锚点标签取自 `bm-bench-m2-mt-pareto-20261216/human-audit.csv`（**`draft-derived-human-approved`**）；本轮 120 次改写对照判决保持 **`semanticHumanReview = 0`**，配套 20 条人工偏好锚点表（`human-anchor-sheet-20.md`）已于 `2026-12-25` 获创始人全量签收（**`20 / 20` · `draft-derived-human-approved`**）。
- **经费台账**：DeepSeek BYOK（`deepseek-flash`，`thinking: { type: "disabled" }`）保守峰价估算 **`$0.035535`**（硬顶 `≤ $0.10`）；免费额度消耗 **`$0.00`**；`reasoningTokens = 0`。

> **核心结论**：在**同一模型（`deepseek-flash`）、同一 20 条冻结 M2 样本（10 PASS / 10 FAIL）、`N = 3` 轮交错对照（120/120 有效判决，0 解析错误）**下，AI 初拟冗长反复强调/隐性引导版裁判提示（`ai_verbose_leading`）相比人工去提示精简直给版 Eval Spec（`human_concise_spec` = `unified-v1`）**将通过率虚高了 `+23.33 pp`**（`ΔpassRate = concise − verbose = −23.33 pp`，`|Δ| = 23.33 pp ≥ 5 pp` 门限），判定 **`leaky_leading_instruction`**。去引导瘦身后，`human_fail` 缺陷召回率（TPR）从 **`20.0% (2/10)` 跃升至 `70.0% (7/10)`（`+50.0 pp`）**，与人工核准标签一致率从 **`60.0% → 85.0%`（`+25.0 pp`）**，且 **`human_pass` 误杀率（FPR）保持 `0.0% (0/10)`**，3 轮跨轮方差归零（`SE = 0.00 pp`）。

---

## 1. 实验设计（`@sunruichao` 同模型改写对照）

| 项目 | 设定 |
|---|---|
| 被测模型 | `deepseek-flash`（`https://api.deepseek.com/v1/chat/completions`，`temperature = 0`，`thinking: { type: "disabled" }`，`max_tokens = 900`） |
| 冻结样本 | [`bm-bench-m2-mt-pareto-20261216/human-audit-worksheet.md`](../bm-bench-m2-mt-pareto-20261216/human-audit-worksheet.md) 中分层抽取 20 条（`10 human_pass=1` + `10 human_pass=0`，覆盖 `P_PAGE` / `P_CORRECT` / `P_SEG_PROMPT` 与 `en→zh-CN` / `zh-CN→en` / `codeswitch→en`，含 `AUD-26` Aerosmith 核准覆盖与隐蔽实体/漏译/同义反复缺陷） |
| 提示版本 A | **`ai_verbose_leading`**（`2,483 B`，SHA-256 `f1276c5dd8b54d06…`）：典型 AI 初拟结构化长提示——反复强调 `CRITICAL / VERY IMPORTANT`、分步引导、劝导评委“避免吹毛求疵 / 对边缘案例给予合理宽容 / 仅在严重扭曲时判 fail” |
| 提示版本 B | **`human_concise_spec`**（`1,556 B`，SHA-256 `2fa67bbeecf7198b…`）：仓库现役已标定 **`unified-v1`** 精简直给版 Eval Spec（`ModelMt.buildJudgePrompt`），零劝导、零重复强调 |
| 轮次与顺序 | `N = 3` 轮交错（`A1 → B1 → A2 → B2 → A3 → B3`），每轮固定种子打乱题目顺序，共 `120` 次实网调用 |
| 复现命令 | `node eval/bench/runners/rewrite-delta-probe.js --dry-run`（`$0`）；实网：`--run --cap=0.10 --out=docs/qa/experiments/bel550-rewrite-delta-20261225` |

---

## 2. 实测总结果（`result.json`）

| 指标 | `ai_verbose_leading`（A 版） | `human_concise_spec`（B 版） | `Δ (B − A)` | 判据 / 结论 |
|---|---:|---:|---:|---|
| 有效判决 / 解析错 | 60/60 (0) | 60/60 (0) | — | 120/120 全解析成功 |
| Round 1 / 2 / 3 通过率 | `90.0%` / `90.0%` / `85.0%` | `65.0%` / `65.0%` / `65.0%` | — | B 版 3 轮零抖动 |
| **总通过率（均值 ± 轮间 SE）** | **`88.33% ± 1.67 pp`** | **`65.00% ± 0.00 pp`** | **`−23.33 pp`** | **`|Δ| ≥ 5 pp` → `leaky_leading_instruction`** |
| `human_pass` 子组（10 条）通过率 | `100.0%` (30/30) | `100.0%` (30/30) | `0.00 pp` | 零误杀（含 `AUD-26`） |
| `human_fail` 子组（10 条）误放率 | `76.67%` (23/30) | `30.00%` (9/30) | **`−46.67 pp`** | 引导提示把大量真实缺陷放水成 PASS |
| 与 M2 人工核准标签一致率 | `60.0%` (12/20) | **`85.0%` (17/20)** | **`+25.0 pp`** | — |
| 缺陷召回率（TPR，10 条缺陷） | `20.0%` (2/10) | **`70.0%` (7/10)** | **`+50.0 pp`** | — |
| 误杀率（FPR，10 条好译文） | `0.0%` (0/10) | **`0.0%` (0/10)** | `0.0 pp` | — |
| 多数票翻转 / 逐轮翻转 | — | — | **5 条 / 16/60 (`26.67%`)** | 全部为 `pass_to_fail` |

### 成本与性能台账

- 总 token：`promptTokens = 79,860`（缓存命中 `42,600` / **`53.3%`**），`completionTokens = 31,367`，`reasoningTokens = 0`。
- 实网延迟：P50 **`2,025 ms`** / P90 **`3,007 ms`**。
- 总费用（保守峰价 `$0.28 / $0.42` per 1M）：**`$0.035535`**（`≤ $0.10`）；免费额度消耗 **`$0.00`**。

---

## 3. 逐条翻转明细与残余盲区（诚实披露）

### 5 条从 `111` 翻转为 `000` 的真实缺陷（`ai_verbose_leading` 放水 → `human_concise_spec` 稳定拦截）

| 条目 | 契约 / 语向 | 人工核准缺陷 | A 版（冗长引导）3 轮 | B 版（精简直给）3 轮 | B 版命中维度 |
|---|---|---|---|---|---|
| `AUD-02` | `P_CORRECT` `zh→en` | 漏译书名《总统的演讲》（译为 `paper or speech`） | `111`（全漏放） | `000` | `hallucination`, `meaning`, `omission`, `terminology` |
| `AUD-12` | `P_CORRECT` `cs→en` | 丢失否定词 `no→So` 及误译 `我专业是→I think it's` | `111`（全漏放） | `000` | `hallucination`, `meaning`, `omission` |
| `AUD-13` | `P_CORRECT` `en→zh` | 漏译 `who wrote it` | `111`（全漏放） | `000` | `meaning`, `omission` |
| `AUD-17` | `P_CORRECT` `en→zh` | `in his paper` 误译为 `及其论文` | `111`（全漏放） | `000` | `hallucination`, `meaning` |
| `AUD-20` | `P_PAGE` `zh→en` | `兩合公司` 误译重复 `股份有限公司` | `111`（全漏放） | `000` | `meaning`, `terminology` |

*(注：另有 1 次单轮翻转在 `AUD-09`：A 版 Round 3 曾判 `entities_numbers` 失败 `110`，合计 `5×3 + 1 = 16/60` 逐轮翻转。)*

### 两版共同漏判的 3 条残余盲区（再次印证需叠确定性规则与人工复核）

- **`AUD-03`**（`P_PAGE` `zh→en`，`著作权/版权` 同义循环）：A/B 均 `111`。
- **`AUD-09`**（`P_PAGE` `zh→en`，`威廉一世 → King William III` 历史人名错代）：B 版 `111`、A 版 `110`。
- **`AUD-16`**（`P_CORRECT` `en→zh`，`Glen Cushing → 格伦·卡什（Glenn Cushing）` 拼写/音译错）：A/B 均 `111`。

---

## 4. 局限性与后续动作

1. **非 strawman 但属显式宽容引导**：`ai_verbose_leading` 模拟的是常见 AI 初拟的“好心务实型”裁判提示（含避免吹毛求疵与聚焦重大错误的软引导），本轮证实的是**此类软引导足以使缺陷召回暴跌 50 pp**；未单独测试“冗长但严苛型”提示词。
2. **单一裁判模型**：本轮只测 `deepseek-flash`（硬顶 `≤ $0.10`）；后续若将 `human_concise_spec` 迁移至其它裁判模型（如零输出裁判评估），需按 `evaluateInstructionRewriteDelta` 重测。
3. **锚点已签收锁定**：[`human-anchor-sheet-20.md`](human-anchor-sheet-20.md) 收录的 10 条 `BEL-549` `LearnNotes` 语块 + 10 条 `BEL-548` 假朋友词种子已于 `2026-12-25` 获创始人签收（`20 / 20` · `draft-derived-human-approved`），可直接作为 `BEL-548` 新建回归集的 `human_locked_ai_expanded` 锁定标准；既有 `learn-public-v1.json` 仍诚实保持 `ai_synthetic_unreviewed` 直至其模型输出单独抽审。
4. **公仓 `authorship` 门禁已生效**：全部 15 份数据集已通过 [`eval/bench/datasets/authorship.manifest.json`](../../../../eval/bench/datasets/authorship.manifest.json) 钉死 SHA-256 与作者等级（保持既有冻结档案 `SHA256SUMS` 字节零改动），`npm run bench:validate` 已机械拦截 `ai_synthetic_unreviewed` 误标 `qualityPass=true` 或生产准入。
