# Whisper-large-v3-turbo INT8（BEL-453 桌面旗舰候选，实测淘汰）

**来源**：`k2-fsa/sherpa-onnx` `asr-models` 官方归档 `sherpa-onnx-whisper-turbo.tar.bz2`（`563,790,207 B`，`sha256: b11acbbcd660b44a...`）
**任务**：ASR · 端侧 Mac / 高配 iPad Pro 旗舰 12 语离线识别候选（与 `Qwen3-ASR 0.6B INT8` 同场对决）
**许可**：MIT（上游源自第三方模型，中国版构建/文案须剥离上游品牌词）
**形态**：`sherpa-onnx 1.13.8` `OfflineWhisperModelConfig`（32 层编码器 + 4 层解码器动态 INT8，`988.59 MiB` 解压，`2.10–2.29 GB` `phys_footprint`）
**跑在哪**：设备本机（Apple Silicon Mac 实测）
**服务的面**：`BEL-453` 桌面旗舰 12 语 ASR 候选评估（未接入生产）
**实测**：**2026-12-19 Apple Silicon Mac 原生 `SherpaOnnxC 1.13.8` 实测（详报见 [`docs/qa/experiments/bel452-bel453-bigpacks-20261219/REPORT.md`](../docs/qa/experiments/bel452-bel453-bigpacks-20261219/REPORT.md)）暴露四项致命缺陷**：
1. **静音守卫 0/5 全败**：无论 auto 还是锁语、填充还是不填充，5/5 条静音/底噪均输出幻觉（`'you'` / `'Thank you.'` / `'Gracias.'` / 锁 `th` 死循环 `'ที่นี่...'` / 锁 `ar` 吐 4 次 `'ترجمة نانسي قنقر'`）。
2. **`6 tok/s` 硬上限仍截断**：即使显式传 `max_tokens_per_second="24"`，未填充泰语 6/6 条腰斩（CER `35.2%`），法语 `FR02` 也被截尾；套用 2× 尾静音填充后 `avgRTF` 暴涨至 `0.812 @ 2T / 0.464 @ 4T`。
3. **4 层解码器动态 INT8 严重退化多字节语种**：中文 CER 达 **`28.1%`**（实打实错漏字），日语丢汉字（`11.3%`），韩语丢音节（`8.1%`），泰语丢辅音。
4. **内存峰值最高**：`phys_footprint` 达 **`2.10–2.29 GB`**（比 `Qwen3-ASR 0.6B INT8` 高 400–600 MB），8 GB 移动端亦极易触发 Jetsam。
**结论**：**`rejected`**（2026-12-19 正式淘汰）—— 在速度、内存、精度、静音守卫与国区合规五个维度均被 `Qwen3-ASR 0.6B INT8` 全面碾压，`BEL-453` 锁定 `Qwen3-ASR 0.6B INT8`，不接入本模型。
**治理**：永久留档否定结果，避免后续重复评估股票版 `whisper-turbo` 动态 INT8；若未来需复议，前提必须是完成静音守卫微调 + 修复解码器量化退化 + 解除 `sherpa-onnx` `6 tok/s` 硬截断。
