# Liquid AI `d1-omni-600M` & `d1-Omni-2B`（零输出单次前向裁判模型 · BEL-576）

**来源**：2026-12-28 Apple M2 Pro 原生 `llama.cpp 1.2.0 (b13368, Metal arm64)` `/v1/systemone` 端点 Phase 0 真机实测（Hugging Face [`LiquidAI/d1-omni-600M-GGUF`](https://huggingface.co/LiquidAI/d1-omni-600M-GGUF) · [`LiquidAI/d1-Omni-2B-GGUF`](https://huggingface.co/LiquidAI/d1-Omni-2B-GGUF)；承接 `BEL-576`，直接在 `BEL-547` 冻结 64 条 Layer-1 夹具上与云端 `gemini-decision-2` 同场对照；`$0.00` 现金 API / `$0.00` 免费额度）。
**任务**：本地 `$0` 零输出 Token（`output_tokens = 0`）单次前向评测裁判（离线评测基础设施 `eval/` 专用，检验能否平替云端 `gemini-decision-2` 做 Layer-1 二值硬伤门禁或 Layer-2 成对 A/B 预筛）。**严禁进入任何客户端运行时或浏览器扩展**。
**许可**：权重采用 **`LFM Open License v1.0`**（Apache-2.0 基底叠加 §5 `<$10M` 年营收门槛）——**不兼容公仓 GPL-3.0 随包分发**；仅可用于内部开发/离线 CI 评测脚本（不打包、不随客户端分发、不写入扩展代码）。
**形态**：GGUF 权重 + `llama-server /v1/systemone` 单次前向 JSON 接口（返回 `answers.<k>.noul` 概率或 `answers.<k>.choice` 离散分布，**`output_tokens = 0`**）：`d1-omni-600M-Q8_0 + mmproj` 磁盘 `639 MB`（活跃 `phys_footprint 423 MB` / RSS `863 MB`）；`d1-Omni-2B-Q4_K_M` 磁盘 `1,049 MB`（活跃 `phys_footprint 139 MB` / RSS `1,181 MB`）。
**跑在哪**：仅限研发机本机 Apple Silicon Mac（`llama.cpp 1.2.0 b13368` Metal，离线研发基准设施；绝不部署到用户设备或服务端）。
**服务的面**：仅服务于内部离线基准研发（`eval/bench/` 批量 Pairwise A/B 预筛参照）；不直接服务产品用户面。
**实测**：**`self-measured`（Apple M2 Pro 16 GB，macOS 27.0，`llama.cpp 1.2.0 b13368` Metal，全程 `thermal: nominal -> nominal`，`$0.00`，`output_tokens = 0`，`Pass^5 = 100%` 逐比特确定性，`semanticHumanReview = 0`，`qualityPass = false`）**：
- **在 `BEL-547` Exp 1 完整 64 条 Layer-1 硬伤集（`e2e-b1c` 50 条 + `BEL-540` 数量级 14 条）上同场对照云端 `gemini-decision-2`（Recall `91.7%` / FPR `7.5%` / `286.8 ms`）**：
  - **`d1-omni-600M-Q8_0`**（`98.8 ms` 中位，`423 MB` phys）：默认阈值 `0.5` Recall `95.8%`，但**误杀率（FPR）高达 `90.0%`**（`e2e-b1c` TNR 仅 `12.1%`，`BEL-540` FPR `100%`，总一致率 `42.2%`）；阈值扫描至 `0.15` 仍为 Recall `62.5%` / FPR `42.5%`——完全不可用。
  - **`d1-Omni-2B-Q4_K_M`**（`152.4 ms` 中位，`139 MB` phys）：默认阈值 `0.5` Recall `79.2%` / **FPR `82.5%`**（`e2e-b1c` TPR `76.5%` / TNR `18.2%`，`BEL-540` Recall `85.7%` / FPR `85.7%`，总一致率 `40.6%`）；阈值扫描 `0.35`（Recall `62.5%` / FPR `37.5%`）、`0.25`（Recall `33.3%` / FPR `17.5%`）、`0.15`（Recall `16.7%` / FPR `0.0%`）——**即使调低阈值也无法逼近 `gemini-decision-2`（`91.7%` / `7.5%`）的分离度**。
- **成对比较（`choice` 模式）表现分化**：同机 30 对双语忠实/缺陷 A/B 换序探测中，`d1-omni-600M` 仅 `16.7%` 一致率（`25/30` 位置偏置失败），而 **`d1-Omni-2B` 达到 `93.3%` 换序一致率（`28/30`，`0` 例选错，中位 `102.2 ms`、`\$0.00`）**，说明 `d1-Omni-2B` 擅长相对二选一（Pairwise），但单句绝对打分（`noul`）严重过度拒收。
**结论**：**`parked`**（**明确不替代** `BEL-547` 确定的「确定性规则 `entity-check.js` + 云端 `gemini-decision-2`」Layer-1 硬伤门禁；`d1-omni-600M` 全项淘汰；`d1-Omni-2B-Q4_K_M` 仅留作本机离线零成本 Pairwise A/B 批量预筛研发工具观察，严禁进客户端与发版门禁）。
**治理**：严禁进入 `build/`、`app/`、`extension/` 或公开发版门禁脚本；若后续在内部 `eval/` 试验本地 Layer-2 预筛，须保留云端 `gemini-decision-2` 与人工盲审复核作为最终发布口径。
