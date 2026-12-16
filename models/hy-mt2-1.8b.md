# Hy-MT2 1.8B（腾讯混元端侧翻译模型）

**来源**：https://github.com/Tencent-Hunyuan/Hy-MT2 —— Tencent Hunyuan `Hy-MT2-1.8B`（官方 GGUF 端侧翻译模型；2026-10-27 经 [BEL-91](https://linear.app/belliedmonkey/issue/BEL-91/hy-simulmt-vs-现听译中英同场评测对齐-realsigembastreamlaal) 同 ASR 换 MT 对照，2026-11-12～12-08 经 [BEL-256](https://linear.app/belliedmonkey/issue/BEL-256/研究评测-hy-mt2-18b-与现有翻译模型的同输入离线对照) 完成 80/80 同输入配对与双语盲审，2026-12-08 用户裁定结案）
**任务**：文本翻译（中 ↔ 英等端侧离线机器翻译；不是 ASR，不替代语音识别阶段）
**许可**：代码与已核权重文本为 Apache-2.0（配套公开集 IFMTBench 另为 CC-BY-4.0，分发归因分开）
**形态**：1.8B 端侧量化文本模型（官方 GGUF，厂商自报 4-bit 约 440 MB；厂商自报值不作我方实测）
**跑在哪**：端侧本机（Mac / 手机本地推理）或自托管，无需我方服务器
**服务的面**：文本翻译候选（对照现行免费额度默认翻译模型 `qwen3.7-plus` / `qwen-plus`）
**实测**：**我们已完成两轮独立同输入对照（[BEL-91](https://linear.app/belliedmonkey/issue/BEL-91/hy-simulmt-vs-现听译中英同场评测对齐-realsigembastreamlaal) 与 [BEL-256](https://linear.app/belliedmonkey/issue/BEL-256/研究评测-hy-mt2-18b-与现有翻译模型的同输入离线对照)）**，均维持 `qualityPass=false`（研究对照，非全链路验收）：
- **同输入 80/80 配对对照（`BEL-256`，2026-11-24～12-08）**：`Hy-MT2-1.8B` 本地 80/80 vs `qwen3.7-plus`（`qwencloud`）80/80 同输入配对完成（0 失败，Qwen 实费 `$0.0291456` / 帽 `$0.10`，事后实际输入均 `≤ 1024` token、输出 `≤ 512` token）。**2026-12-01 独立双语人工盲审揭盲（16 源）**：偏 Qwen **10** / 偏 Hy-MT2 **3** / 平 **2** / 不确定 **1**。
- **同 ASR 换 MT 对照（`BEL-91`，2026-10-27，FLEURS `n=13/向`）**：固定同一份端侧 `SpeechAnalyzer` 切段输出，Arm A（`SA → qwen-plus`）**GEMBA≈ 76.42 / COMET 85.04 / cascade-segment-LAAL 5.13s**，高于 Arm B（`SA → Hy-MT2`）**GEMBA≈ 65.19 / COMET 83.45 / LAAL 5.25s**（注：此处对比为级联文本 MT 替换，≠ `Hy-SimulMT` 端到端流式同传）。
**结论**：**`rejected`**（2026-12-08 用户裁定）—— **不切换产品默认翻译模型，保持现行 `qwen3.7-plus` / `qwen-plus` 默认路径**。在两轮独立同输入对照与人工双语盲审中，`Hy-MT2-1.8B` 均明显落后于现行云端默认档（人审 3:10、GEMBA 差距 11.2 分）；其端侧离线优势不足以抵消当前主力场景下的译文质量损失。后续仅当纯离线移动翻译被立项为独立可选档位、或下一代小模型在同输入盲审中追平现行默认时再重开评估。
**治理**：默认翻译模型切换涉及 `build/grant-models.config.js` / `build/providers.config.js` 与端侧包体积治理（`docs/domain-design.md` §7）。本条以 `rejected` 永久留档，避免重复评估。
