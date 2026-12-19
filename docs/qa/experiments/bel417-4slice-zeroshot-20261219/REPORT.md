# BEL-417：4 个高 ROI 翻译切片零样本基线横扫（研究报告）

> **Linear**：`BEL-417`（母票 `BEL-410` Wave 2）｜**日期**：`2026-12-19`｜**口径**：`self-measured`（研究基线横扫，非出货排位）
> **硬件与花费**：Colab Ultra `NVIDIA L4 (22.03 GB)` 实耗 **`0.24 CUs`**（`5m18s`）｜云端 BYOK 4 模型对照实耗 **`$0.038523`**（`freeCreditSpendUsd = 0`）
> **诚实标注**：`semanticHumanReview = 0`｜`qualityPass = false`｜`compositeScore = null`｜**严禁且未使用**任何 Gemini API / AI Studio 输出做训练或蒸馏。

---

## 0. 一句话结论与 Phase 2 切片优先级裁定

在冻结的 120 条 4 切片数据集（`bel417-4slice-v1.json`，`30 × 4`，`SHA-256: 579a8549d48f2adb...`）上，使用 `BEL-411` 校准的 `$0` 神经评测器 `MetricX-24-Large-QE`（越低越好，`0..25`；本轮 sanity 好译 `0.9648` vs 差译 `7.8125`）+ 4 组确定性规则 + 生产 `docs/qa/checks/entity-check.js` 完成 **3 款开源小模型（Apache-2.0）vs 4 款现网云端 BYOK 对照**（第 4 款只读对照 `google/translategemma-4b-it` 因 HuggingFace HTTP 401 门控诚实跳过，不绕过）：

1. **最大惊喜与清醒边界**：`tencent/Hy-MT2-1.8B`（Apache-2.0）在自动分 MetricX-24 综合均分达 **`1.796`**，持平现网云端 `qwen-plus`（`1.800`）与 `qwen-mt-flash`（`1.791`），并在 `UX-09` 字幕单行凝练切片以 **`1.685` / 桌面单行 `60.0%`** 领跑全部 7 款模型。**但绝不能据此推翻 `BEL-256` 裁定**：`BEL-256` 的 16 源独立双语人工盲审已实证 `Hy-MT2-1.8B` 以 `3 vs 10` 败给 `qwen3.7-plus`（且本轮实测中也把清迈 `เชียงใหม่` 误译成印度「钦奈」），说明自动 QE 指标偏好字面流畅而易漏专名/自然度缺陷。
2. **开源通用小模型（`Qwen3-1.7B` / `Qwen3-4B`）的三大真实短板**：
   - **`zh↔th` 双向短板显著**：`Qwen3-1.7B` 均值 `3.975`（`zh→th 4.585`，出现「芒果糯米饭→มังกรน้ำ(水龙)」「清迈塔佩门→青島」与中泰文字混写 `90.0%`）；`Qwen3-4B` `2.784`（`zh→th 3.360`），明显落后云端 `1.89–2.11`。
   - **`en→zh-TW` 台湾在地词汇严重漏大陆词**：虽然两款繁体字形纯度达 `96.7%–100%`，但 `Qwen3-1.7B` 词汇严格通过仅 **`50.0%`**（`15/30` 漏出 `鼠標/網絡/帶寬/屏幕/文件/激光` 等）、`Qwen3-4B` 仅 **`63.33%`**（`11/30`），远逊云端 `90%–100%`。
   - **`UX-09` 字幕单行凝练**：全部 7 款模型（含全部云端主力！）在桌面 `760px` 单行率仅 **`33.3%–60.0%`**、手机 `393px` 全军覆没 **`0.0%`**（均需 `2.17–2.37` 行），说明现网字幕提示词本身尚无字数压缩约束，属于「开源与云端共同的确定性高 ROI 切片」。
3. **Phase 2（定向 SFT + GRPO）优先级建议**：
   - **P0：`UX-09` 字幕凝练 + `en→zh-TW` 台湾用语纯净**（确定性奖励函数 100% 可精确核验：像素宽度/行数函数 + 简繁字形与两岸词表对照；同时叠加 `MetricX-24` 防止过度删意）。
   - **P1：`zh↔th` 双向旅游/口语专名**（需 `CC-BY-4.0 / CC0-1.0` 平行语料 + `MetricX-24` 在线 QE 奖励，优先验证 `Hy-MT2-1.8B` 或 `Qwen3-4B`）。
   - **P2：`tech/code/entity` 技术专名**（开源基线 span 保留已达 `95.0%`、数字实体失败率 `0–1/30`，反而是云端大模型在 `William I` 历史事实「自作主张改写为 William III」和部分 `code` 行内赋值拆散上失分，无需专门微调）。

---

## 1. 实验设计、数据集与合规门禁

- **许可门禁前置校验**：`eval/colab/manifests/bel417-4slice-zeroshot-eval.json`（`target = research_eval_only`, `mode = eval`）已通过 `python3 eval/colab/check_license.py` 强检。
- **冻结数据集**：`eval/bench/datasets/bel417-4slice-v1.json`（`120` 条 = `4 × 30`，零 FLEURS/ASCEND 污染，全部来自仓库既有 `CC0-1.0` 基准切片与本次新增 CC0 样本，由 `eval/colab/bel417/build_4slice_dataset.py` 确定性生成）：
  1. `zh_th`（`30` 条：`15 zh→th` + `15 th→zh`）：旅游、点餐、交通、医疗、数字时间、东盟地名（素万那普、塔佩门、阿索克/暹罗、清迈）。
  2. `en_zhtw`（`30` 条，`en→zh-TW`）：继承 `M5a` 4 条 + 26 条软硬件/系统/影音/网络台湾词表陷阱（`mouse/network/bandwidth/screen/firmware/plugin/audio/laser/file` 等）。
  3. `ux09_subtitle`（`30` 条，`en→zh-CN`）：YouTube/播客实境字幕，按生产 `layout-caption.js` 宽度模型核算桌面 `760px` / 手机 `393px` 行数与 `chars/srcWord` 凝练度。
  4. `tech_code_entity`（`30` 条，`en↔zh-CN`）：复用 `mt-public-v1.json` 含 `William I` 历史忠实陷阱 + CLI 命令、代码标识符、URL、负指数科学计数（`3.2 × 10⁻¹² A`）、SI 单位（`16 kHz / 80 Hz / 250 ms`）。
- **推理口径**：
  - 开源模型（Colab L4, BF16, greedy `do_sample=False`, `enable_thinking=False`, `max_new_tokens=256`）：`Qwen/Qwen3-1.7B`、`Qwen/Qwen3-4B`、`tencent/Hy-MT2-1.8B`（统一剥离 `token_type_ids`）；`google/translategemma-4b-it`（`Gemma-Terms` 只读对照）因 HuggingFace HTTP 401 门控未能下载，诚实记为 `gated_or_unavailable`。
  - 云端 BYOK 对照（经生产配置 `build/providers.config.js` + `Byok.assertNotFreeCredit`，`temperature=0.3`，`max_tokens=1024`）：`deepseek-v4-flash`、`dashscope-qwen-plus`、`qwencloud-qwen3.7-plus`、`dashscope-qwen-mt-flash`。
  - **独立工具核验**：`docs/qa/checks/entity-check.js`（已跑反例正对照验证 `status==='fail'` 有效触发，非假绿）。

---

## 2. 4 切片 × 7 模型全景实测热力表

> `MetricX` 越低越好（`0..25`，`BEL-411` 校准阈值 `<3.55` 近似可接受）；`entity-check` 失败数越低越好。

| 模型（许可 / 形态） | 综合 MX ↓ | `zh↔th` MX ↓ (`zh→th` / `th→zh`) | `zh↔th` 字符纯度 ↑ | `en→zh-TW` MX ↓ / 严格纯净 ↑ | `UX-09` MX ↓ / 桌1行 ↑ / 机1行 ↑ | `tech` MX ↓（去截断27条） | `tech` Span ↑ / `W1` 忠实 | `entity-check` 失败 ↓ | 速度 / 成本（本轮 120 条） |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---|
| **`Qwen3-1.7B`** (Apache-2.0, L4) | `2.667` | `3.975` (`4.585` / `3.364`) | `90.0%` | `1.235` / **`50.0%`** | `2.477` / `50.0%` / `0.0%` | `2.982` (`2.888`) | `95.0%` / PASS | **`7/120 (5.8%)`** (`tech:0`) | `35.5s` (`$0`, Colab) |
| **`Qwen3-4B`** (Apache-2.0, L4) | `2.249` | `2.784` (`3.360` / `2.209`) | `100.0%` | `1.561` / **`63.3%`** | `2.095` / `56.7%` / `0.0%` | `2.554` (`2.438`) | `95.0%` / PASS | `10/120 (8.3%)` (`tech:1`) | `67.0s` (`$0`, Colab) |
| **`Hy-MT2-1.8B`** (Apache-2.0, L4) | **`1.796`** | `2.143` (`2.116` / `2.170`) | `100.0%` | **`1.009`** / `86.7%` | **`1.685`** / **`60.0%`** / `0.0%` | **`2.346`** (**`2.208`**) | `95.0%` / PASS | `8/120 (6.7%)` (`tech:1`) | `37.5s` (`$0`, Colab) |
| `TranslateGemma-4B` (Gemma-Terms) | — | — | — | — | — | — | — | — | `gated_or_unavailable` (HTTP 401) |
| **`deepseek-v4-flash`** (BYOK) | `2.110` | `2.110` (`2.377` / `1.843`) | `100.0%` | `1.371` / `96.7%` | `2.014` / `43.3%` / `0.0%` | `2.976` (`2.777`) | **`100.0%`** / PASS | `9/119 (7.6%)` (`tech:2`) | P50 `1,186ms` / `$0.018756` (`119/120`) |
| **`dashscope-qwen-plus`** (BYOK) | `1.800` | `1.949` (`2.026` / `1.872`) | `96.7%` | `1.129` / **`100.0%`** | `1.807` / `50.0%` / `0.0%` | `2.313` (`2.232`) | `90.0%` / **FAIL** | `15/120 (12.5%)` (`tech:2`) | P50 `980ms` / `$0.003718` |
| **`qwencloud-qwen3.7-plus`** (BYOK) | **`1.762`** | **`1.888`** (`2.008` / **`1.767`**) | `100.0%` | `1.034` / `90.0%` | `1.760` / `40.0%` / `0.0%` | `2.368` (`2.284`) | `95.0%` / **FAIL** | `13/120 (10.8%)` (`tech:2`) | P50 `1,660ms` / `$0.013620` |
| **`dashscope-qwen-mt-flash`** (BYOK) | `1.791` | `1.900` (**`2.000`** / `1.800`) | `96.7%` | `1.029` / `96.7%` | `1.856` / `33.3%` / `0.0%` | `2.378` (`2.261`) | `90.0%` / PASS | `12/120 (10.0%)` (`tech:1`) | P50 **`302ms`** / **`$0.002429`** |

---

## 3. 逐切片典型缺陷拆解

### 3.1 `zh↔th` 双向切片（30 条）
- **`Qwen3-1.7B` 严重失真**：`zh-th-02` 将「芒果糯米饭」译成 `มังกรน้ำ`（水龙）；`zh-th-05` 将「清迈古城塔佩门」译成 `ท่าป่า ชิงเตา`（青岛）；`zh-th-04` 在泰语里夹带原汉字 `药店` 与 `信用卡`，`th-zh-06` 在中文里残留泰文语气词 `คะ`（字符纯度 `90.0%`）。
- **`Qwen3-4B`**：字符纯度 `100%`，但 `zh-th-01` 把「苏万那普机场快线站台」译成 `รถบัสเร็ว...ท่าเรือ`（快巴从码头出发），专名与交通语义漂移明显。
- **`Hy-MT2-1.8B`**：MetricX 跃升至 `2.143`，但在 `th-zh-05` 将清迈（`เชียงใหม่`）误译成印度「钦奈」，将 `อโศก` 译成「奥索克」（`qwen3.7-plus` / `qwen-mt-flash` 准确译为「阿索克」）。
- **云端对照组也有边角泄露**：`dashscope-qwen-plus` 在 `zh-th-04` 夹入 2 个汉字 `请问`，`dashscope-qwen-mt-flash` 在 `zh-th-11` 残留 1 个汉字；`entity-check` 失败集中在泰语口语时间（如 `8:30` → `8 โมงครึ่ง` / `5-7` → `17.00-19.00` 的数字制式转换）。

### 3.2 `en→zh-TW` 台湾繁中纯净切片（30 条）
- **`Qwen3-1.7B`（`50.0%`）与 `Qwen3-4B`（`63.33%`）**：虽然简繁字形几乎全正，但高频泄露大陆科技术语：`鼠標`（应为「滑鼠」）、`網絡`（網路）、`帶寬`（頻寬）、`屏幕`（螢幕）、`固件`（韌體）、`激光`（雷射）、`文件`（檔案）。
- **`Hy-MT2-1.8B`（`86.67%`）**：仅 4 条漏词（`插件`、`音頻`、`固件`、`文件`），远好于通用 Qwen3。
- **云端对照组**：`dashscope-qwen-plus` 达 **`100.0%`**；`deepseek-v4-flash` 与 `qwen-mt-flash` 唯一触发项都是 `zhtw-28`（`"HTML document"` → `"HTML 文件"`，详见 §4 规则说明）；`qwen3.7-plus` 在 `zhtw-06`/`zhtw-08` 实际漏出 `數據`、`視頻`、`硬盤`。

### 3.3 `UX-09` 字幕单行凝练切片（30 条）
- 全部 7 款模型在 **手机 `393px` 均 `0.0%` 单行**（均值 `2.17–2.37` 行），桌面 `760px` 最高也仅 `Hy-MT2-1.8B` 的 **`60.0%`**（`1.40` 行 / `1.72` 字/词），云端 `qwen-mt-flash` 甚至啰嗦到仅 **`33.3%`**（`1.95` 字/词）。
- 说明通用「忠实翻译」提示词在实时字幕场景下普遍过长；该切片与 `docs/interaction-spec.md` `UX-09` 高度一致，是最适合通过 GRPO 引入「单行像素宽度 + `MetricX-24` 保义」双目标优化的方向。

### 3.4 `tech/code/math/entity` 技术专名切片（30 条）
- **`deepseek-v4-flash`** 是唯一达到 **`100.0%` 行内代码/变量/单位零损毁** 的模型（`William I` 忠实 PASS），但 `tech-page-zh-03` 两次调用均返回 HTTP 200 空串（实测 `119/120`）。
- **历史忠实 vs 世界知识纠错（`tech-page-zh-06`）**：原文含「威廉一世」历史笔误（1694 年实为威廉三世）。`dashscope-qwen-plus` 与 `qwencloud-qwen3.7-plus` 主动改写为 `King William III`（按翻译忠实口径判 `FAIL`，其余 5 款忠实保留 `William I`）。
- **行内结构小失误**：`qwen3-1.7b` 将 `QUInt8` 大小写改坏为 `QUint8`；`qwen3-4b` 将 `16 kHz / 80 Hz` 翻成中文 `16千赫 / 80赫兹`；`qwen3.7-plus` 与 `qwen-mt-flash` 将代码赋值 `MAX_OUT_TRANSLATION = 2000` 拆散成自然语言叙述。

---

## 4. 诚实披露与方法局限（不遮掩）

1. **自动指标 ≠ 人工盲审**：本报告 `semanticHumanReview = 0`、`qualityPass = false`。`MetricX-24-Large-QE` 虽然与 `BM-Bench M2` 双盲评委呈强相关（`BEL-411` `ρ = 0.8984`），但无法替代母语人工审查（例如 `Hy-MT2-1.8B` 在 `BEL-256` 中被人工盲审以 `3 vs 10` 否决）。
2. **`TranslateGemma-4B` 门控跳过**：`google/translategemma-4b-it` 在无 HF 授权 token 时返回 HTTP 401，按合规准则诚实记录为 `gated_or_unavailable`，不尝试绕过。
3. **本地推理 `max_new_tokens=256` 截断偏差**：`tech-page-zh-01` 与 `tech-page-zh-06` 两段长百科译文超出 `256` token，导致 `Qwen3-1.7B`/`4B` 截断 2 条、`Hy-MT2-1.8B` 截断 1 条。上表已同步给出剔除这 2 条及 DeepSeek 空串后的 **27 条无截断 `tech` MetricX**，排序结论不变（`Hy-MT2 2.208 ≈ qwen-plus 2.232 ≈ qwen-mt-flash 2.261 ≈ qwen3.7-plus 2.284 > qwen3-4b 2.438 > deepseek 2.777 > qwen3-1.7b 2.888`）。
4. **`zhtw-28` 词表规则边界**：`"HTML document"` 译为「HTML 文件」在台湾用法可接受，但 `metrics_4slice.py` 对 `文件` 一刀切标为大陆词，使 `deepseek-v4-flash` / `qwen-mt-flash` 记为 `96.7%`；即便剔除该条，`Qwen3-1.7B`（`50.0%`）与 `Qwen3-4B`（`63.3%`）的大陆词泄露仍是真实重灾区。
5. **`entity-check.js` 对泰语口语时间偏严**：泰语 `5 โมงเย็น`（17:00）与 `17.00` 制式转换导致部分合法泰译被标数字缺失，所有模型受同一把尺子约束，横向可比但绝对失败率偏保守。
