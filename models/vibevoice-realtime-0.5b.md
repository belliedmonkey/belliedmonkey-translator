# VibeVoice Realtime 0.5B（MIT 0.5B GPU 英文流式 TTS · BEL-574）

**来源**：2026-12-27 上游仓库核验（`microsoft/VibeVoice` MIT 仓库中的 `VibeVoice-Realtime-0.5B` 流式语音合成模型）。
**任务**：TTS · 流式英文语音朗读候选（与现役/候选纯 CPU 端侧多语 TTS `Pokka Mini 1.0.5` 及 `Chotu-TTS v0.3` 对标）。
**许可**：**MIT**（代码与权重均为宽松 MIT 许可，与本仓库 GPL-3.0 主轨兼容）。
**形态**：`0.5B` 参数自回归/流式语音合成模型，面向 **GPU** 推理设计，**仅支持英文（EN-only，无中文及 12 核语覆盖）**。
**跑在哪**：需要 **GPU** 加速（服务端或高配桌面 GPU）；无法在普通 iPhone / Mac 纯 CPU 低内存预算下作为默认端侧朗读包运行，严禁进入浏览器扩展端。
**服务的面**：无可用产品落点——大肚猴主力语对以中英及 12 核语为主，无中文支持且需要 GPU 的 `0.5B` TTS 既不能服务移动端离线朗读，也不能替代多语云端/端侧方案。
**实测**：**我们未在本机实测（`self-measured = 0`，`mosHumanReview = 0`，`qualityPass = false`）**——因仅英文、需 GPU 且端到端延迟/体积/覆盖度均被已实测的 `Pokka Mini 1.0.5` 全面压制，不投入实测预算。以下为上游公开指标对比我方本机实测主力：
- **延迟与硬件门槛对比**：`VibeVoice Realtime 0.5B`（`vendor-reported`）在 GPU 上 TTFA 约 **`200–300 ms`**、仅覆盖英文（0 中文）；同维对比我方已本机实测的 Apache-2.0 纯 Rust 纯 CPU **`Pokka Mini 1.0.5`**（[`models/pokka-tts.md`](pokka-tts.md)）——仅 **`137 MiB`** 覆盖 **15 语（含中/英/日/韩/欧语）**，Apple M2 Pro 纯 CPU 零 Metal 流式 TTFA **`19.4 ms`（中文）/ `20.4 ms`（英文）**（快 **`10–15×`**）、`34.3–35.4× RT`、`224.5 MiB` 峰值内存，实体 iPhone 14 Pro 并发 TTFA `90–114 ms`（且 200 条难句 `SF-WER` 已降至 `11.40%`）。
- **超轻英文对照**：即便仅看纯英文极轻量槽位，我方亦已有实测 Apache-2.0 `Chotu-TTS v0.3`（`1.25 MB` ONNX，CPU TTFA `2.4–3.7 ms`，`34.5 MiB` 峰值内存）与 `nano-edge-tts-standalone v2.4`（`22.4 MiB`，CPU TTFA `15.2–43.8 ms`），全面碾压 GPU `0.5B` 方案。
**结论**：**`rejected`**（全面落后于已实测的 `Pokka Mini 1.0.5` 等纯 CPU 多语端侧方案）。拒选原因三点：① **仅英文、无中文**，不满足主力中英及 12 核语覆盖要求；② **依赖 GPU**、`0.5B` 体量过重，违背端侧纯 CPU 零 Metal 轻量化原则；③ GPU 端 `200–300 ms` TTFA 仍比 `Pokka Mini 1.0.5` 纯 CPU（`19–20 ms` Mac / `90–114 ms` iPhone）慢一个数量级。
**治理**：不进入 `app/device-models.config.js` 或 `build/tts.config.js`，不触碰 `docs/domain-design.md`；以 `rejected` 永久登记于 `models/README.md` 与 `docs/evaluations.md`（`SUP-13`），避免后续重复评估。
