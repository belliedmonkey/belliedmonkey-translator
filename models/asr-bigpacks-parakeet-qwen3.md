# 端侧高阶大包 ASR（Parakeet TDT 0.6B v3 INT8 & Qwen3-ASR 0.6B INT8，BEL-452 / BEL-453）

**来源**：`k2-fsa/sherpa-onnx` `asr-models` 官方归档 —— 欧语高精大包 `sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8.tar.bz2`（`488,251,891 B`，`sha256: a2bc508667e10160...`，NVIDIA Parakeet TDT 0.6B v3）；桌面旗舰 12 语大包 `sherpa-onnx-qwen3-asr-0.6B-int8-2026-03-25.tar.bz2`（`878,702,423 B`，`sha256: 393f8a14e2f5fb96...`，Alibaba Qwen3-ASR 0.6B）
**任务**：ASR · 端侧高规格设备按需可选高精大包（`BEL-452` 欧语 7 语 `en/fr/de/es/it/pt/ru`；`BEL-453` 桌面/高配 iPad Pro 全 12 语统一识别）
**许可**：Parakeet 权重 CC-BY-4.0（需署名）+ 导出 Apache-2.0；Qwen3-ASR 权重与代码 Apache-2.0；两者均为商用干净许可、国区合规（零违禁品牌词）
**形态**：`sherpa-onnx 1.13.8` 原生 ONNX INT8（**零 framework 升级**）：Parakeet 为 `nemo_transducer`（`640.61 MiB` 解压，`1.16–1.20 GB` `phys_footprint`）；Qwen3-ASR 为 `OfflineQwen3ASRModelConfig`（`941.29 MiB` 解压，`1.70 GB` 常规 / `2.04 GB` @15s `phys_footprint`）
**跑在哪**：设备本机（按运行时内存硬分档：Parakeet 开放给 `high_spec` ≥8 GB RAM 与 `desktop_pro`；Qwen3-ASR 仅开放给 `desktop_pro` Apple Silicon Mac / ≥16 GB iPad Pro；6 GB 机型默认保持轻量双包以守 Jetsam 缓冲）
**服务的面**：App 实时听译与实时字幕可选高阶模型槽（设置页 C+B 混合「离线语音模型（高级）」折叠区 + `app/native/e1-bigpacks.swift` `MTE1Parakeet` / `MTE1Qwen3Asr`）
**实测**：**2026-12-19 Apple Silicon Mac 原生 `SherpaOnnxC 1.13.8` + `/usr/bin/time -l` 全量基准（详报见 [`docs/qa/experiments/bel452-bel453-bigpacks-20261219/REPORT.md`](../docs/qa/experiments/bel452-bel453-bigpacks-20261219/REPORT.md)）**：
- **Parakeet TDT 0.6B v3 INT8 (`BEL-452`)**：冷启 `1.01 s`，**27×–36× 实时**（`avgRTF 0.0279 @ 4T`），6 门欧语（`fr/de/es/it/pt/ru`）**语义 WER 全为 `0.0%`**，静音/底噪守卫 **6/6 PASS**（`-24 dB` 极轻法语 100% 准确），`phys_footprint 1.16–1.20 GB`。不填 `res->lang`，需配合 ECAPA LID 且严禁路由非欧语。
- **Qwen3-ASR 0.6B INT8 (`BEL-453`)**：冷启 `1.88 s`，**8.2× 实时**（`avgRTF 0.1221 @ 4T`），单模型覆盖全 12/12 语（`ZH 5.2%`、`JA 0.0%`、`KO 1.2%`、`TH 2.8%`、`AR 7.5%`、`FR/DE/ES 0.0%`），静音守卫 **6/6 PASS**，**`BEL-393` 泰/阿复读死循环 0 复现**；严禁套用 Whisper 2× 尾静音填充且保持 `max8s` VAD 切片上限。
**结论**：**`candidate`**（客户端运行时代码与分档路由已合入分支，待双域中继 / `bt_model_sources` 上架压缩包与实体 8 GB iPhone / Mac 端到端音画验收后置 `hostedReady=true` 晋升 `adopted`）
**治理**：按 `docs/domain-design.md` §2.4 规则 12(b)(c) 执行硬件分档与 `Single-Offline-ASR-in-RAM` 互斥驻留；严格遵守「先上传自托管镜像并校验 `.cc` / `.com` 中继与 `bt_model_sources` 回读，再开启 `hostedReady`」的发布顺序。
