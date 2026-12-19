# BEL-452 & BEL-453 · 端侧高阶大包原生 Apple Silicon 实测报告（Parakeet TDT 0.6B v3 vs Qwen3-ASR 0.6B vs Whisper-large-v3-turbo）

- **日期**：2026-12-19
- **关联工单**：`BEL-452`（欧语高精大包）、`BEL-453`（Mac / ≥16 GB iPad Pro 旗舰大包）、`BEL-448`（全面去 Apple `SpeechAnalyzer`）
- **实测环境**：Apple M2 Pro / 16 GB RAM / macOS，直接链接仓库现役 vendored **`SherpaOnnxC 1.13.8` + `onnxruntime 1.28.2`**（**零二进制升级**），内存以 `/usr/bin/time -l` 实测 `maxRSS` 与 `peak memory footprint`（`phys_footprint`）双指标为准。
- **现金花费**：`$0.00` BYOK / `$0.00` 免费额度 / `0.00 CUs` Colab。
- **人审口径**：`semanticHumanReview=0`、`qualityPass=false`（组件级客观 WER/CER + 静音守卫 + 性能/内存准入，非产品真机端到端人审）。
- **原始机器读数**：[`bench_summary.json`](bench_summary.json)

## 1. 选型裁定摘要

| 候选模型 | 工单 | 压缩包 / 解压大小 | 许可 & 国区合规 | 速度 (`avgRTF` 4T) | `phys_footprint` | 静音守卫 | 裁定 |
|---|---|---|---|---|---|---|---|
| **Parakeet TDT 0.6B v3 INT8** | `BEL-452` | `465.63 MiB` / `640.61 MiB` | CC-BY-4.0（0 禁词命中） | **`0.0279`** (**36× 实时**) | `1.16–1.20 GB` | **6/6 PASS** | **`candidate`（欧语大包首选）** — 6 欧语语义 WER **0.0%**，准入 `high_spec` (≥8 GB) & `desktop_pro` |
| **Qwen3-ASR 0.6B INT8** | `BEL-453` | `838.00 MiB` / `941.29 MiB` | Apache-2.0（阿里系国区合规） | **`0.1221`** (**8.2× 实时**) | `1.70 GB`（15s `2.04 GB`） | **6/6 PASS** | **`candidate`（旗舰 12 语首选）** — 压倒性胜出，`BEL-393` 泰/阿复读 **0 复现**，准入 `desktop_pro` |
| **Whisper-large-v3-turbo INT8** | `BEL-453` | `537.67 MiB` / `988.59 MiB` | MIT（上游品牌须剥离） | `0.3339`（2×填充 `0.4642`） | **`2.10–2.29 GB`** | **0/5 FAIL** | **`rejected`（正式淘汰）** — 静音全幻觉、ZH CER 退化至 `28.1%`、`6 tok/s` 硬上限仍截断、内存最高 |

## 2. 12 语实测精度对照（`T=4`，原始 / 归一化 WER 或 CER）

> 归一化仅统一阿语音符/Alif、俄语 `ё/е` 与阿拉伯/拼写数字（与原始指标并列披露，绝不隐瞒）。

| 语种 | 指标 | 样本数 | Parakeet TDT 0.6B v3 | Qwen3-ASR 0.6B INT8 | Whisper-turbo (无填充) | Whisper-turbo (2×填充) |
|---|---|---:|---|---|---|---|
| EN | WER | 6 | 7.9% / **4.8%** | **4.8% / 4.8%** | 7.9% / 4.8% | 7.9% / 4.8% |
| FR | WER | 2 | 8.3% / **0.0%** | **0.0% / 0.0%** | 12.5% / 4.3% | 4.2% / 0.0% |
| DE | WER | 2 | 5.3% / **0.0%** | **0.0% / 0.0%** | 5.3% / 0.0% | 5.3% / 0.0% |
| ES | WER | 2 | 3.9% / **0.0%** | **0.0% / 0.0%** | 3.9% / 0.0% | 3.9% / 0.0% |
| IT | WER | 2 | 4.8% / **0.0%** | 4.8% / 4.8% | 9.5% / 4.8% | 9.5% / 4.8% |
| PT | WER | 2 | 4.0% / **0.0%** | 4.0% / 4.0% | 4.0% / 0.0% | 4.0% / 0.0% |
| RU | WER | 2 | 11.1% / **0.0%** | 11.1% / 5.6% | 11.1% / 0.0% | 11.1% / 0.0% |
| ZH | CER | 6 | 不支持 | **5.2% / 5.2%** | 28.1% / 28.9% | 27.1% / 27.8% |
| JA | CER | 4 | 不支持 | **4.7% / 0.0%** | 11.3% / 6.6% | 11.3% / 6.6% |
| KO | CER | 4 | 不支持 | **1.2% / 1.2%** | 8.1% / 2.3% | 8.1% / 2.3% |
| TH | CER | 6 | 不支持 | **2.8% / 2.8%** | 35.2% / 35.2% | 8.3% / 8.3% |
| AR | WER | 6 | 不支持 | 12.5% / **7.5%** | 5.0% / 2.5% | 5.0% / 2.5% |

## 3. 关键工程发现与红线

1. **Parakeet TDT 0.6B v3 INT8**：必须配合 ECAPA LID（本身不填 `res->lang`）；仅路由 `{en, fr, de, es, it, pt, ru}`（严禁喂入 CJK/泰/阿）；严格遵守 `Single-Offline-ASR-in-RAM` 与 `max8s` VAD 切片；默认准入 `high_spec`（≥8 GB RAM）与 `desktop_pro`（6 GB 机型待真机 30 分钟长跑压测前不放开）。
2. **Qwen3-ASR 0.6B INT8**：`BEL-393` 泰语/阿语复读死循环在 `SherpaOnnxC 1.13.8` ONNX 实测中 **0 复现**（6 条未填充 + 6 条填充 + 8s/15s 长段均稳定）；**严禁套用 Whisper 的 2× 尾静音填充**（在 2× 填充 `AR06` 样本中检出 1 个泰文字符渗漏，未填充完全干净）；VAD 切片硬封顶 ≤8–10s 以免触及 `max_total_len=512` 与 `2 GB+` footprint；仅开放给 `desktop_pro`（Apple Silicon Mac / ≥16 GB iPad Pro）。
3. **Whisper-large-v3-turbo INT8 淘汰根因**：4 层 INT8 解码器导致中文/日/韩/泰严重错漏字，静音守卫 0/5 全部幻觉（锁 `th` 死循环、锁 `ar` 吐字幕署名），且 `sherpa-onnx 1.13.8` 硬编码 `6 tok/s` 截断上限令 `max_tokens_per_second="24"` 失效、2× 填充后 RTF 退化至 `0.46–0.81` 且内存高达 `2.29 GB`。
