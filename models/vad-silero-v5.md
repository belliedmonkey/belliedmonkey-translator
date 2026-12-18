# Silero VAD v5（2.2 MB MIT，零改动直替现网 v4，BEL-415）

**来源**：2026-12-18 调研与 Apple Silicon 原生 `SherpaOnnxC.framework 1.13.8` 实测（[BEL-415](https://linear.app/belliedmonkey/issue/BEL-415)，详报 [`docs/qa/experiments/bel415-vad-smart-turn-20261218/REPORT.md`](../docs/qa/experiments/bel415-vad-smart-turn-20261218/REPORT.md)，Colab `0.00 CUs` / 现金 `$0.00`）；权重来自 `snakers4/silero-vad` 官方 v5 ONNX（`silero_vad_v5.onnx`，`2,313,101 B` / `2.21 MB`）。
**任务**：VAD · 端侧实时听译与字幕语音活动检测（直替现网 `MT_DEVICE_VAD` 中的 `silero_vad.onnx` v4 `629 KB`）
**许可**：`MIT`（允许免费商用、修改与随中继按需分发，中国合规 0 风险）
**形态**：单文件 ONNX（`2.21 MB`，`window_size = 512 @ 16 kHz`），与现网 `SherpaOnnxSileroVadModelConfig` 完全接口兼容，**0 行 Swift 代码改动**即可直替。
**跑在哪**：设备本机（Apple Silicon 原生 `SherpaOnnxC.framework 1.13.8` 单线程 CPU 已实测 `RTF = 0.00305`，即 328× 实时；iOS 与 macOS 共用同一路径）
**服务的面**：App 实时听译 / 实时字幕前级 VAD（`MTDeviceLid`、`MTUtteranceFinalizer`、`MTE1SenseVoice` 与 `Pack B Whisper` 全管线共享）
**实测**：**2026-12-18 14 轨道原生 `SherpaOnnxC 1.13.8` 帧级 F1/FAR + 下游 12 轮 `SenseVoice v4` 真值 ASR 实测（`qualityPass = false` · `semanticHumanReview = 0`）**：
- **帧级 VAD 全面碾压现网 v4 与 TEN VAD**：10 语音工况平均 F1 **`93.58%`（`thr=0.5`）** / **`92.90%`（`thr=0.3`）** vs 现网 `v4 (thr=0.3)` **`79.30%`**（**`+14.28 pp`**）vs 最佳 `TEN VAD` `77.72%`；核心痛点工况：`vol58` **`80.8% → 97.0%` (`+16.2 pp`)**、`vol38` **`81.4% → 97.1%` (`+15.7 pp`)**、`vol28` 超低音量 **`50.7% → 94.8%` (`+44.1 pp`)**、`pink_5db` **`88.5% → 96.7%` (`+8.2 pp`)**、`babble_10db` **`74.2% → 87.6%` (`+13.4 pp`)**；纯静音与 `-20 dB` 粉红噪声 FAR **`0.0%`**。
- **下游 `SenseVoice v4` 12 轮真值 ASR 实测**：彻底消除现网 `v4` 在 `vol58/vol38` 下将 12 轮黏成 7/6 轮的缺陷（5 种工况全稳 **`12/12` 轮**），并将 `vol28` 端到端 MER 腰斩（**`25.16% → 12.58%`，`-12.58 pp`**），同时 `vol38`（`9.43% → 8.18%`）与 `pink_5db`（`10.69% → 8.81%`）双双优于现网。
**结论**：**`adopted`**（2026-12-18 用户审批晋升直替现网 `MT_DEVICE_VAD`，已完成 GitHub Releases / HuggingFace / ModelScope 三源上架、`api.belliedmonkey.cc` + `api.belliedmonkey.com` 双域中继 Range 206 实测与客户端清单晋升）。
**治理**：替换权重不改领域架构，已完成 ① 上传 `silero_vad_v5.onnx` 至三源镜像与双域中继并过 `verify:model-urls --range`；② 更新 `app/device-models.config.js` `MT_DEVICE_VAD`（新文件名 `silero_vad_v5.onnx` 避免与 `bt_model_sources` 旧行冲突）及 `e1-sensevoice.swift` / `e1-whisper.swift` 优先读 v5 兼容旧 v4；③ 后续随版发版与真机复核。
