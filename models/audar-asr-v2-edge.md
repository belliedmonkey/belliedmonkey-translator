# Audar-ASR-V2-Edge（AudarAI）：1.73 GiB Apple Silicon 阿/英端侧 ASR（前沿参考锚点，受限研究快照禁集成）

**来源**：2026-12-23 外部技术情报与一手 Hugging Face 仓库核验（[`audarai/Audar-ASR-V2-Edge`](https://huggingface.co/audarai/Audar-ASR-V2-Edge)，commit `0a037b20106d57c1a5b22928ab9c77a9609c433f`）；核验根 `LICENSE`、`NOTICE`、`README.md`、`weights/donor_config.json`、`weights/edge_manifest.json` 与 `eval/results/apple_silicon_native_latency.json`。
**任务**：ASR · 阿拉伯语（MSA + 方言）与英语本地离线识别，作为 **`benchmark-reference-only` 阿语端侧前沿参考锚点**（不限商用许可纳榜，严禁误晋升生产配置）
**许可**：**`benchmark-reference-only · non-commercial / restricted-research-snapshot`**。仓库 `README.md` 虽宣称 `AudarAI Community License v1.0`，但仓库根 **`LICENSE` 明文为**：`Restricted research snapshot. No public, redistribution, or commercial license is granted by this snapshot. Use is limited to separately authorized internal research and evaluation.`；`NOTICE` 同时声明训练语料含科研限用集 `MASC`/`SADA`/`MGB-2`（`No commercial usage rights are represented here.`），**与本仓库 GPL-3.0 发行与商店合规严格冲突，严禁内置或分发**。
**形态**：`1.73 GiB`（`1,771.7 MB`，725 个量化层，混合 4/6-bit MLX）：48 层 `aud_cohere` Conformer 编码器（`hidden=1280`）+ 剪枝 28 层 `aud_text` 解码器（`mlp_k_keep=2048`，词表 `151,936→103,872`；Embedding 6-bit、主干 4-bit）+ 4 路 8-bit 方言 LoRA 专家（`o0_casa`/`o1_masc`/`o2_sada`/`o3_en`，`ctc_weight=0.22` 单调 CTC 校验）。
**跑在哪**：Apple Silicon macOS（Python MLX 或 C++20/MLX 原生服务，二进制 `1.7 MB` / 冷启 `1.26 s` / **活跃 RSS `1.81 GB` / 空闲卸载 `0.08 GB`**）与 NVIDIA CUDA；**无 ONNX / SherpaOnnx / iOS / Android / Windows CPU 运行时**。
**服务的面**：仅覆盖 `ar` + `en` 两语（不覆盖其余 10 门核心语种），且仅限外部对标参考，不服务任何线上端侧或云端发行面。
**实测**：**我们未在本机实测（`self-measured = 0`、`semanticHumanReview = 0`、`qualityPass = false`）**——因仓库 `LICENSE` 禁止公开分发与商用，仅作外部前沿参考水位留档，以下均为 `vendor-reported`（未经过榜单官方复核）：
- **6 大阿拉伯语集（46,848 条，Python MLX `mode=ar`, `beam=4`）**：宏平均 **`17.60%` WER / `6.84%` CER**（CV18 `5.59%`、MASC Clean `8.78%`、MASC Noisy `19.75%`、MGB-2 `10.72%`、SADA `26.89%`、Casablanca `33.86%`）；**同源注脚**：训练集含 `MASC`/`SADA`/`MGB-2`（且 LoRA 专家与数据集同名），含域内红利。
- **原生运行时掉点实锤（`eval/results/apple_silicon_native_latency.json`，180 句）**：C++20 原生服务 WER **`19.55%`**，显著劣于 Python MLX **`16.04%`**（**`+3.51 pp`**，仅 `96/180` 逐字一致）；`auto` 模式静默退化为 `ar`。吞吐 `10.5× RT`（`beam=1`）/ `6.3× RT`（`beam=4`）。
- **对照我方现役自测阿语（`self-measured`，口径不同仅作参照）**：Pack B `Whisper-small-12lang-v3.1`（`186 MiB` 覆 12 语，FLEURS `ar` Clean `22.8%`）、桌面旗舰 `Qwen3-ASR-0.6B-int8`（Apache-2.0，`0.92 GiB` 磁盘 / `1.70 GB` `phys_footprint`，12 语全覆，阿语 WER **`7.5%`**）。
- **可洁净室借鉴工程思路**：① 活跃 `1.81 GB` → 空闲自动卸载压至 `0.08 GB`；② 词表+MLP 通道剪枝配 Embedding 6-bit / 主干 4-bit 混合量化；③ 声学路由动态切轻量 8-bit 方言 LoRA 与单调 CTC 校验；④ C++ 原生导出必跑同批音频 WER 回归门禁。
**结论**：**`rejected`**（仅作 `BM-Bench` 阿语端侧 ASR **`benchmark-reference-only`** 行业锚点，严禁集成）。双重否决：① 根 `LICENSE` 禁商用禁分发且含科研限用语料；② 仅覆阿/英 2 语、活跃内存高于我方 12 语 `Qwen3-ASR-0.6B-int8`（`1.81 GB` vs `1.70 GB`）且原生 C++ 掉点 `+3.51 pp`。
**治理**：不进入任何 `build/*.config.js` 或 `app/device-models.config.js`，不触碰 `docs/domain-design.md`；仅作为不限许可纳榜参考行登记于 `models/README.md` 与 `docs/evaluations.md`（`BEL-507`）。工程思路验证由独立任务追踪（洁净室基于 Apache-2.0 底座实现）。
