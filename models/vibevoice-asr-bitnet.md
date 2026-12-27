# VibeVoice ASR BitNet（1.58-bit `VibeASR.cpp` · BEL-574 / BEL-575）

**来源**：2026-12-27 外部技术情报与上游仓核验（`microsoft/VibeVoice` MIT 上游体系及 `microsoft/VibeASR.cpp` 1.58-bit BitNet 量化移植），并于 2026-12-27 在 **Apple M2 Pro（8P+4E=12 核、16 GB RAM、macOS arm64）** 完成 `BEL-575` Phase 0 本机原生 C++ Release 实测（`$0.00` 现金 API 费用）。
**任务**：ASR · 纯 CPU 离线批处理转写候选（1.58-bit 极低位宽量化，评估其是否适用于移动/桌面实时听译或本地长录音离线字幕）。
**许可**：**MIT**（代码与权重均为 MIT，与本仓库 GPL-3.0 主轨兼容，零商业营收限制）。
**形态**：1.58-bit BitNet 权重两文件共 **`1.62 GB`**（`vibeasr-vae-encoder-i8_s.gguf` `671 MB` + `vibeasr-lm-i2_s-embed-q6_k.gguf` `947 MB`），纯 C++ 离线批处理形态（**非流式**，整段输入后离线解码）；训练/有效上下文窗口低于 **4 分钟**；上游明确拒绝/不支持 Windows MSVC 构建。
**跑在哪**：仅限桌面纯 CPU 离线批处理（Apple Silicon / Linux x86_64）；实测 12.64 s 短句峰值 footprint 即达 **`3.67 GB`**、60 s 音频暴涨至 **`12.49 GB`**、180 s 直接触发 16 GB Mac OOM 强杀与整机重启，彻底不适配 iOS 6–8 GB 移动端 Jetsam 预算与 16 GB 桌面长音频，且严禁以 WASM 形式进入浏览器扩展（2026-12-25 核心边界）。
**服务的面**：原评估用于端侧离线 ASR / 远场英文对照；因非流式、吞吐慢于现役全系端侧引擎、长音频线性内存爆炸、日语串扰跨语种幻觉与缺少原生说话人分离，**不服务实时听译、实时字幕、移动端或长录音离线转写任何表面**。
**实测**：**已完成 Apple M2 Pro 原生本机 Phase 0 实测（`self-measured`，`$0.00` 现金 API，`semanticHumanReview = 0`，`qualityPass = false`）**：
- **线程扩展扫描（12.64 s 真实人声英文音频 × 5 轮交错，`VibeASR.cpp` Release arm64）**：
  - `1T`：中位 `RTF = 1.1137`（`[1.0493–1.8734]`，`14,077.4 ms`，峰值 footprint `3,670.1 MB`）——**单核无法实时**；
  - `2T`：中位 `RTF = 0.6522`（`[0.5274–0.8389]`，`8,244.2 ms`，`3,669.6 MB`）；
  - `4T`：中位 `RTF = 0.4628`（`[0.4358–0.6248]`，`5,850.2 ms`，`3,671.1 MB`）；
  - `6T`：中位 `RTF = 0.3947`（`[0.2739–0.4381]`，`4,989.5 ms`，`3,669.6 MB`）；
  - `8T`：中位 `RTF = 0.3416`（`[0.2921–0.6260]`，`4,317.3 ms`，`3,668.0 MB`）。
  - 即使 4T–8T，仍比本仓现役纯端侧自测引擎 `SenseVoice-Small v4`（`RTF 0.023`）慢 **15×–20×**、比 `Parakeet TDT 0.6B v3 INT8`（`RTF 0.028`）慢 **12×–16×**、比 `Qwen3-ASR 0.6B INT8`（`RTF 0.12`）慢 **2.8×–3.9×**。
- **多语真实人声与噪声回归（CC-BY-4.0 FLEURS 8 条 × 5 轮 @ 4T）**：英文低音量 `-18 dB` 与 `12 dB` 嘈杂人声均拿下 `0.0%` WER（`0.5306×` / `0.3931×` RTF），英文标准句 `5.88%` / 专有名词句 `21.43%` WER；中文标准 `6.12%` / `-18 dB` `8.70%` CER；**日语 SOV 否定长句劣化至 `29.31%` CER，日语 `12 dB` 串扰直接发生跨语种崩盘（`223.44%` CER，输出西班牙语幻觉 `'Ese era el objeto del río Clarembasta...'`）**。
- **说话人分离证伪与热词探针**：`--prompt-format json` 实测返回空串（`hasSpeaker = false`，`text = ""`），证实 1.5B BitNet 不具备多说话人分离与时间戳能力；`--context` 热词注入有效（专有名词 WER `21.43% → 14.29%`，中英混读 MER `14.29% → 0.0%`）。
- **无 VAD 非语音幻觉（GSREval 10 条 × 10 s = 100 s）**：`9/10` 静音/噪声输出空串，但 `120 Hz + 240 Hz` 低频嗡声触发整句英文幻觉（`"I was just about to say, I think it's a good idea to pause t"`），原始未门控 **HTR = `10.0%`（`1/10`）**。
- **普通话 vs 台湾腔对照与上游复现**：合成 `macOS say` 4 对探测（Tingting vs Meijia，相对简体参考均值 `3.90%` vs `2.94%`）证实所有 `zh-TW` 输入均被强制转简体（无法直出繁体），且合成语音不能替代真实台湾口音人类语料（上游 `VibeASR.cpp#7` 真实 `zh-TW` 人声 CER 翻倍至 `33.4%` 仍具参考警戒意义）。
- **长音频线性内存爆炸真机实锤（复现 `VibeASR.cpp#6`）**：**仅 `60 s` 英文音频**，峰值 memory footprint 即从 `12.64 s` 的 `3.67 GB` 暴涨 **`3.48×`** 至 **`12,787.9 MB`（`12.49 GB`）**（`max_rss 3,982.7 MB`，约 `8.8 GB` 压入压缩内存/swap，增速约 `~192 MB/s`），同时 `RTF` 从 `0.4628` 恶化至 **`0.875`**；**`180 s`（3 分钟）英文音频**直接被内核 **`SIGKILL`（`rc=-9`）OOM 强杀并触发 16 GB Mac 整机宕机重启**，彻底证伪「1.58 GB 跑 60 分钟长音频」的宣传。
**结论**：**`rejected`（Phase 0 实测终裁淘汰）**。拒选原因：① 仅离线批处理、无流式能力且 1.5B 无法输出 JSON 说话人分离/时间戳；② `12.64 s` 即占 `3.67 GB`、`60 s` 暴涨至 `12.49 GB`、`180 s` 直接 OOM 击穿 16 GB Mac；③ 日语 `12 dB` 串扰跨语种幻觉（`223.44%` CER）且裸低频嗡声 `10.0%` HTR、强转简体；④ M2 Pro 4T `RTF 0.4628` 全面落后现役 `SenseVoice v4` / `Parakeet TDT 0.6B v3` / `Qwen3-ASR 0.6B` 达 `3.9×–20×`；⑤ 上游拒接 Windows MSVC。仅保留其纯 MIT 工程防线与评测方法（已在 `BEL-574` 洁净室落地 `MTStereoPhaseGuard`、`MTRepetitionLoopGuard` 与 `asr-quant-long-audit.js`）。
**治理**：永久 `rejected`，不进入 `app/device-models.config.js` 或 `build/stt.config.js`，严禁进入 `extension/`；本机 `BEL-575` Phase 0 实测数据已登记于本档案、`models/README.md` 与 `docs/evaluations.md`（`SUP-13`）。
