# Qwen3-ASR（Mac MLX 1.7B / 0.6B ± DFlash & MOSS-Transcribe-Diarize）

**来源**：`mlx-community/Qwen3-ASR-1.7B-8bit`、`mlx-community/Qwen3-ASR-0.6B-4bit`、`wilsonzheng0327/Qwen3-ASR-*-dflash` 与 `OpenMOSS-Team/MOSS-Transcribe-Diarize`（2026-10-28～11-10 经 [BEL-96](https://linear.app/belliedmonkey/issue/BEL-96/研究-qwen3-asr-17b-mac-听译字幕可行性research-only)、[BEL-101](https://linear.app/belliedmonkey/issue/BEL-101/评估-字幕离线-asrqwen3-asr-端侧-mac)、[BEL-102](https://linear.app/belliedmonkey/issue/BEL-102/独立-demo-qwen3-asr-字幕离线mac-mlx-仍-接线) 与 [BEL-239](https://linear.app/belliedmonkey/issue/BEL-239/独立对照评测-本地-asrqwen3-17b06b-dflash-moss-transcribe-diarize) 在 Apple M2 Pro 16 GB 上独立实测）
**任务**：ASR · 本机离线转写 / 长录音与本地视频字幕（同时核验实时流式增量可行性）
**许可**：上游代码与官方权重 Apache-2.0（第三方 MLX 量化权重分发须锁 revision 与 SHA-256 或自建量化）
**形态**：Mac Apple Silicon MLX 本地大模型：`1.7B-8bit`（约 2.47 GB）、`0.6B-4bit`（约 713 MB）、`MOSS-Transcribe-Diarize`（约 1.83 GB）
**跑在哪**：仅限 **Apple Silicon Mac** 本机（内存与包体超出 iPhone 轻量化限制）
**服务的面**：Mac 本地视频离线字幕候选（`adjacent-mac-offline-file`）；明确排除 iPhone 与实时对话主链
**实测**：**我们已于 2026-11-10 在 Apple M2 Pro (16 GB) 完成 5 配置对照与流式能力核验（[BEL-239](https://linear.app/belliedmonkey/issue/BEL-239/独立对照评测-本地-asrqwen3-17b06b-dflash-moss-transcribe-diarize)，QD 裁定 `ACCEPT-PARTIAL`）**，保留 `qualityPass=false`、`semanticHumanReview=0`：
- **可运行 3 配置完成 615 次计分转写**：`1.7B-8bit`、`0.6B-4bit`、`MOSS-Transcribe-Diarize` 各自按轮转顺序跑完 5 轮 × 41 条语料（38 条自然短句含 FLEURS 36/36 + 3 条拼接长句），`n_error = 0`、`n_empty = 0`，无超时。
- **DFlash 加速配置双双阻塞（`BLOCKED`）**：`1.7B-dflash` 与 `0.6B-dflash` 在 `mlx-audio 0.6.5 / mlx 0.32.4` 上不兼容量化 MLX 路径，`draft=` 参数为**静默 no-op**，未宣称加速生效。
- **关键局限**：自然长录音与说话人分离（diarization）无真金标覆盖；无 ITN 数字格式混杂影响 MOSS 可比性；`BEL-101` 已早先裁定：**实时听译 `NO-GO`**，离线字幕仅 `CONDITIONAL`（独立 demo 轨，不替换端侧 `Apple SpeechAnalyzer` / `SenseVoice`）。
**结论**：**`parked`**（2026-11-10 裁定留档暂缓）—— **不接入实时听译，不替换现行端侧 ASR；Mac 离线视频字幕保持搁置待需求验证**。包体（713 MB–2.47 GB）与 Python/MLX 运行时依赖过重，DFlash 量化路径不通，且当前产品主战场在实时听译/网页/文档。待 Mac 离线长视频字幕成为高优用户需求且原生 Swift/CoreML 或稳定 MLX 运行时成熟后再重启。
**治理**：接入独立离线转写运行时需新立包体/分发与依赖审查（`docs/domain-design.md` §2.4）。本条以 `parked` 留档。
