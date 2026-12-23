# ZONOS3-Small（Zyphra）：61B-A3.9B Apache-2.0 统一语音多模态模型（云端前沿锚点）

**来源**：2026-12-23 官方发布与模型卡核验（[`Zyphra/ZONOS3-Small`](https://huggingface.co/Zyphra/ZONOS3-Small)、[`github.com/Zyphra/ZONOS3-Small`](https://github.com/Zyphra/ZONOS3-Small)、[官方博客](https://www.zyphra.com/our-work/zonos3-small)）；同源开源数据集 `Zyphra/ZONOS3-dataset` 与 `Zyphra/ZONOS3-Omni-Atlas`。
**任务**：TTS / ASR / 195 语语音翻译 / Omni 音频理解（单模型 Base Checkpoint，暴露完整 OpenAI 兼容端点 `/v1/audio/speech`、`/v1/audio/transcriptions`、`/v1/audio/translations`、`/v1/chat/completions` 与流式 WebSocket），作为 **`BM-Bench` 云端语音多模态前沿参考锚点**及潜在自托管 / 国际版 BYOK 候选
**许可**：**Apache-2.0**（权重与推理代码均为 Apache-2.0，`commercial-eligible · BYOK / self-hosted / benchmark-anchor`；无营收上限，兼容本仓库 GPL-3.0 协议边界）
**形态**：`61B` 总参 / `3.9B` 激活 Latent MoE（48 层，3:1 混合 Gated DeltaNet + 全局注意力，256 专家每 token 激活 8 个；ZAC 1 44.1 kHz 编解码 + 40,960 SuperBPE 词表；当前为 **Base Checkpoint**，后续待发 Post-trained 版）。硬件门槛：`q8` 约 `~73 GiB VRAM`（1× H100 80 GB）、`nvfp4` 约 `~40 GiB`、`bf16` 约 `~140 GiB`（2× H100）。
**跑在哪**：数据中心 GPU 自托管（`zonos3-serve` / SGLang / vLLM-Omni）或 Zyphra Cloud 托管；**绝非手机/笔记本端侧引擎**（端侧请对照同源 `ZONOS3-Mini` 886M/100M 激活，Apache-2.0，43 语）。
**服务的面**：仅作国际版极客自托管 / 未来 BYOK 统一语音端点观察与 `BM-Bench` 云端标杆（中国版不接入海外托管云）；当前不支持非 `1.0` 倍速调速（`speed` 固定 `1.0`，暂不适合外语学习 `0.8x` 慢速跟读）。
**实测**：**我们未在本机/云端实测（`self-measured = 0`、`semanticHumanReview = 0`、`mosHumanReview = 0`、`qualityPass = false`）**——因单卡 H100 门槛且 Zyphra Cloud 公开定价尚待明朗，以下均为官方与公开榜口径：
- **TTS（`vendor-reported`，ZTTS2-Eval Clean，WER ↓）**：35 语宏平均 **`4.84%`**（对比 23 个全覆盖系统 #1，优于 `Gemini-3.8-Flash` `5.61%`、`ZONOS3-Mini` `7.79%`）；中英平均 **`2.52%`**（#1）。WS 流式支持收到 3 词起播；单卡 H100 `q8` 已注册音色 TTFA p95 `70/115/175/220 ms`（1/4/8/16 并发）。
- **ASR（`third-party`，HF Open ASR Leaderboard v1.20.0，2026-12-18）**：10 语平均排名 **`10.8`**（**总榜 #3、开源 #1**，领先 `soniox/stt-async-v5` `23.3`、`whisper-large-v3` `26.7`）；8 语公共子集均错率 **`4.07%`**（开源 #1）。长音频英语 `10.20–10.27%` WER。
- **Omni 边界观察（`vendor-reported`）**：MMAU `74.9%` / MMAR `64.0%`（挂载 `Qwen4-35B-A3B` 工具模式跃升至 `81.1%` / `73.9%`）；独立推理能力有限，定位为强听觉感知与表达前端。
**结论**：**`watch`**（`BM-Bench` 云端前沿参考锚点；暂不介入默认免费路径）。触发重评条件：① Zyphra Cloud 公布透明按量定价；或 ② Post-trained 版发布并解除 `speed` 不可调限制。届时用冻结 91 条多语/粤繁/5 dB 强噪长流语料抽测 ASR/S2T/TTS 与实耗单价（严禁开放第三方音视频声音克隆）。
**治理**：不进入任何 `build/*.config.js` 或 `app/device-models.config.js`，不触碰 `docs/domain-design.md`；以 `watch` 登记于 `models/README.md` 与 `docs/evaluations.md`（`BEL-507`）。绝不因云端模型能力强而削弱免费离线端侧路径（`AGENTS.md` 规则 2/11）。
