# TEN VAD（324 KB / 127 KB INT8，BEL-415 实测否决）

**来源**：2026-12-18 调研与 Apple Silicon 原生 `SherpaOnnxC.framework 1.13.8` 实测（[BEL-415](https://linear.app/belliedmonkey/issue/BEL-415)，详报 [`docs/qa/experiments/bel415-vad-smart-turn-20261218/REPORT.md`](../docs/qa/experiments/bel415-vad-smart-turn-20261218/REPORT.md)，Colab `0.00 CUs` / 现金 `$0.00`）；权重来自 `TEN-framework/ten-vad`（`ten-vad.onnx` `324 KB` 与 `ten-vad.int8.onnx` `127 KB`）。
**任务**：VAD · 候选端侧超轻量语音活动检测（对标 `Silero VAD v4 / v5`）
**许可**：`Apache-2.0`
**形态**：单文件 ONNX（FP32 `324 KB` / INT8 `127 KB`），已验证可由仓库 vendored `SherpaOnnxC.framework 1.13.8` 的 `SherpaOnnxTenVadModelConfig` 直接加载运行。
**跑在哪**：设备本机（Apple Silicon 原生 `SherpaOnnxC.framework 1.13.8` 单线程 CPU 实测 `RTF = 0.00234–0.00319`）
**服务的面**：原计划评估用于 App 实时听译 / 实时字幕前级 VAD 替换
**实测**：**2026-12-18 14 轨道原生 `SherpaOnnxC 1.13.8` 实测（6 个工作点：`fp32 thr=0.30/0.38/0.42/0.50` + `int8 thr=0.30/0.50`，`qualityPass = false` · `semanticHumanReview = 0`）**：
- **全部工作点显著落后于 `Silero VAD v5`（`93.58%`）且未能超过现网 `Silero v4` 调优档（`83.23%`）**：最佳工作点 `ten_fp32 (thr=0.42)` 10 工况平均 F1 仅 **`77.72%`**（比 `Silero v5` 低 **`-15.86 pp`**）。
- **低阈值静音/噪声误报严重**：`thr=0.30` 下纯室内静音 FAR 高达 **`29.2%`**（INT8 更达 **`53.5%`**），`-20 dB` 粉红噪声 FAR 高达 **`26.8%`**（INT8 **`63.3%`**）。
- **高阈值低音量与抗噪召回崩塌**：拉升至 `thr=0.50` 虽可将静音 FAR 归零并压低 `babble_25dB` FAR 至 `28.3%`，但同时导致 `pink_5db` F1 跌至 **`51.8%`**、`vol38` 跌至 **`76.3%`**、`vol28` 超低音量跌至 **`28.9%`**（vs `Silero v5` `94.8%`，相差 **`65.9 pp`**）。
**结论**：**`rejected`**（不引入 `TEN VAD`；保留记录以防后续重复选型。同工单实测证实 `Silero VAD v5` 在低音量外放与强噪声场景下压倒性胜出且零代码改动直替）。
**治理**：不进任何 `config` 或 Swift 接线；仅在 `models/` 与 `docs/evaluations.md` 永久留档否定结论。
