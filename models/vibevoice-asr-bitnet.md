# VibeVoice ASR BitNet（1.58-bit `VibeASR.cpp` · BEL-574 / BEL-575）

**来源**：2026-12-27 外部技术情报与上游仓核验（`microsoft/VibeVoice` MIT 上游体系及 `VibeASR.cpp` 1.58-bit BitNet 量化移植，含上游 Issue `#6` 长音频内存/复读失控与 Issue `#7` 繁体中文 `zh-TW` 口音退化报告）；本仓尚未跑通本机实测，已另立 `BEL-575` 跟踪 Apple Silicon Phase 0 独立实测复现。
**任务**：ASR · 纯 CPU 离线批处理转写候选（1.58-bit 极低位宽量化，评估其是否适用于移动/桌面实时听译或本地长录音离线字幕）。
**许可**：**MIT**（代码与权重均为 MIT，与本仓库 GPL-3.0 主轨兼容，零商业营收限制）。
**形态**：1.58-bit BitNet 权重约 **`1.58 GB`**，纯 C++ 离线批处理形态（**非流式**，整段输入后离线解码）；训练/有效上下文窗口低于 **4 分钟**；上游明确拒绝/不支持 Windows MSVC 构建。
**跑在哪**：仅限桌面纯 CPU 离线批处理（Apple Silicon / Linux x86_64）；体量（`1.58 GB` 权重 + 运行时激活）与非流式形态彻底不适配 iOS 6–8 GB 移动端 Jetsam 预算，且严禁以 WASM 形式进入浏览器扩展（2026-12-25 核心边界）。
**服务的面**：原评估用于端侧离线 ASR 备选；因非流式、速度慢于现役全系端侧引擎、长音频内存失控与口音退化，**不服务实时听译、实时字幕或移动端任何表面**。
**实测**：**我们尚未在本机实测（`self-measured = 0`，`semanticHumanReview = 0`，`qualityPass = false`；`BEL-575` Phase 0 本机复现待执行）**。以下为上游与第三方公开报告数字，**未经我方复核**：
- **吞吐对比（`third-party` / `vendor-reported`）**：Apple M4 4 线程 `RTF ≈ 0.21`（约 `4.8×` 实时），显著慢于我方现役纯端侧自测引擎——`SenseVoice-Small v4`（`RTF 0.023`，`43×` 实时）、`Parakeet TDT 0.6B v3 INT8`（`RTF 0.028`，`36×` 实时）与 `Qwen3-ASR 0.6B INT8`（`RTF 0.12`，`8.2×` 实时）。
- **长音频崩塌（`VibeASR.cpp` Issue `#6`）**：因模型训练上限 `< 4 min`，输入 **5 分钟**长音频时出现严重特征漂移、无限复读循环，峰值 RSS 暴涨至约 **`66 GB`**，彻底不适用于会议/视频长音频离线转写。
- **量化口音边缘退化（`VibeASR.cpp` Issue `#7`）**：1.58-bit 极端量化在标准普通话上看似接近基线，但在台湾腔中文（`zh-TW`）等边缘口音上出现 **`~2×` 错误率劣化**（已据此在 `BEL-574` 沉淀 `eval/bench/lib/asr-quant-long-audit.js` 口音边缘回归门禁与长音频漂移/内存扩展门禁）。
- **平台构建缺陷**：上游明确拒接 Windows MSVC 适配；且离线批处理形态无法满足实时听译亚秒级滚动草稿需求。
**结论**：**`rejected`**（针对实时听译、实时字幕与移动端全面淘汰；保留 `BEL-575` Phase 0 在 Apple Silicon Mac 上做低成本本机复测以实证记录 `#6/#7` 与 M2 Pro 实测延迟/内存基线，不作为集成前置）。拒选原因：① 仅离线批处理、无流式能力；② `1.58 GB` 权重且 5 分钟音频 RSS 飙至 `66 GB`（`< 4 min` 上限）；③ 1.58-bit 量化引发 `zh-TW` `~2×` 边缘口音塌陷；④ M4 4T `RTF 0.21` 全面落后于现役 `SenseVoice v4` / `Parakeet TDT 0.6B v3` / `Qwen3-ASR 0.6B`。
**治理**：不进入 `app/device-models.config.js` 或 `build/stt.config.js`，严禁进入 `extension/`；以 `rejected` 永久登记于 `models/README.md` 与 `docs/evaluations.md`（`SUP-13`），待 `BEL-575` Phase 0 实测完成后补充本机 `self-measured` 读数留档。
