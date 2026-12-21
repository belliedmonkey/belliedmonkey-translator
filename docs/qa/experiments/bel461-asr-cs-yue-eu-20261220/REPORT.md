# BEL-461 端侧 ASR 专项强化（SenseVoice-Small v5 混语/粤语校准/静音防幻觉 + Parakeet TDT 0.6B v3 低音量探测与 Encoder-LoRA 消融）

> **日期**：2026-12-20 ｜ **母票 / 子票**：`BEL-460` / `BEL-461`（Wave 3 Track 1）  
> **出处与口径**：`provenance = self-measured` · `cashUsd = $0.00` · `freeGrantUsd = $0.00` · `semanticHumanReview = 0` · `qualityPass = false` · `compositeScore = null`  
> **算力收据**：Google AI Ultra Colab `NVIDIA L4`（Wave 3 全部 6 路合计实耗 **`24.20 CUs`**，结余 `2566.42 CUs`，收尾核验 `Active assignments: 0` / `Usage rate: 0.00/hr`）+ Apple M2 Pro 原生 `SherpaOnnxC.framework 1.13.8` 实测。  
> **合规门禁**：3 份许可清单（[`bel461-sensevoice-v5-train.json`](../../../../eval/colab/manifests/bel461-sensevoice-v5-train.json)、[`bel461-parakeet-lowvol-train.json`](../../../../eval/colab/manifests/bel461-parakeet-lowvol-train.json)、[`bel461-ascend-eval.json`](../../../../eval/colab/manifests/bel461-ascend-eval.json)）全部通过 `python3 eval/colab/check_license.py`；`CAiRE/ASCEND`（`CC-BY-SA-4.0`）**严格仅作零样本只读评测，零条进训练**；零用户数据、零闭源 API 蒸馏、零中国合规禁用品牌。

---

## 0. 一句话结论

1. **Track 1A（`SenseVoice-Small v5`，`239.2 MB` INT8，零 Swift 改动）→ `spike`（核心 3 项痛点全破，但单语 FLEURS 存在诚实权衡，待 v5.1 合入真实 RIR/MUSAN 池）**：
   - **根治粤语指标假警报**：Phase 1 审出 `FLEURS yue_hant_hk test` 表面 `37.6%–43.3%` CER 中有 **`26.8–29.5 pp`** 是「参考繁体 vs 模型输出简体」正字法错位；OpenCC `t2s` 校准后真实粤语 CER 仅 `8.15%–8.98%`（Clean）与 `15.17%–18.50%`（`vol38_quiet`）。
   - **彻底解决 `v4` 静音幻觉**：`silenceGuard` 从 **`0/20 (0%) → 20/20 (100%)`**（`auto` 模式 **`20/20 <|nospeech|>`**）、Mac 原生实测 `silence_probe` **`0/5 → 5/5 (100%)`**，同时短口语 `T05 "好的。"(0.66s)` 与 `T06 "Sure."(0.77s)` 100% 保活。
   - **逆转 `v4` 的 `ASCEND(auto)` 混语退步**：零样本 `ASCEND(auto) vol58_pip` 从 `32.86% → 29.85% (-3.01 pp)`、`vol38_quiet` 从 **`41.25% → 37.55% (-3.70 pp)`**、`BM-M3-6(auto) vol38` 暴降 **`-9.75 pp`**（`70.73% → 60.98%`）；`ASCEND(zh)` 全 3 档同步大降 **`-1.40 / -2.04 / -3.18 pp`**（`BM-M3-6(zh) vol38 -9.76 pp`）。
   - **诚实权衡**：因本轮使用 `--skip-slr-download`（仅合成 RIR/噪声）且把 22% 采样预算转向 19% 混语 + 3% 静音负样本，5 语单语 `FLEURS` 较 `v4` 轻微回落（`clean +0.39 pp`、`vol58 +0.83 pp`、`vol38 +1.51 pp`，但 `noise5db` 仍优于 shipped `-2.25 pp`），故暂标 `spike`、不直接替换 `v4`。
2. **Track 1B（`Parakeet TDT 0.6B v3` 欧语低音量）→ Gated AGC 零成本有效，合成 RIR + 冻结 Joiner KL `Encoder-LoRA` 明确 `rejected`（不替换出货编码器）**：
   - **零成本受控 Gated AGC**（`-45 < activeRMS < -18 dBFS → -18 dBFS`，峰值限幅 `0.95`）：原生 Mac `SherpaOnnxC` 60 句测试 `SIL 5/5`、`clean 4.79%` 零改动、`vol38_quiet` 降 **`-1.22 pp`**（`23.41% → 22.19%`）；Colab 280 句 `ultraquiet_m30db` 从 `5.04% → 4.81%` 完整恢复至 `clean 4.82%`。
   - **打通 NeMo → 单文件 `encoder.int8.onnx` 重导出工程闭环**：解决 >2 GiB FP32 protobuf 溢出（外部权重临时目录 → 动态 QUInt8 单文件 `653.4 MB` → 完整保留 11 项 `sherpa-onnx` TDT metadata），数值对齐 `cosine = 1.000000`、`sherpa-onnx` 端到端 WER 持平 `4.45% == 4.45%`。
   - **诚实否定结果（Encoder-LoRA v1 不采用）**：216 层 `r=16` FastConformer Encoder-LoRA（`--skip-slr-download` 仅合成 RIR/噪声 + 4 个固定探针 token 冻结 Joiner Logit KL）虽然在 `noise5db_babble` 两端齐胜（Colab `-0.29 pp`、Mac **`-1.11 pp`**）且 `SIL 5/5`，但在 `clean`（`+0.29/+0.34 pp`）、`vol58_pip`（`+1.30/+1.79 pp`）与 `vol38_quiet`（`+0.19/+0.45 pp`）两端一致退化。**定论：保留出货 `Parakeet TDT 0.6B v3` + Gated AGC；未来 LoRA v2 必须改用真实转写文本的监督 TDT Loss + 真实 `SLR28 RIR / MUSAN` 噪声池。**

---

## 1. Track 1A：`SenseVoice-Small v5` 全量对照实测

### 1.1 粤语 `FLEURS yue_hant_hk test`（`n=100`）OpenCC `t2s` 正字法校准

| 模型 | `clean` Raw → `t2s` | `vol58_pip` Raw → `t2s` | `vol38_quiet` Raw → `t2s` | `noise5db` Raw → `t2s` | 简繁虚高差 |
|---|---|---|---|---|---|
| 出货 `shipped` | `37.61%` → **`8.15%`** | `40.46%` → `12.26%` | `43.33%` → `16.47%` | `43.14%` → `16.31%` | `26.8–29.5 pp` |
| `BEL-413 v4` | `37.55%` → `8.22%` | `39.06%` → **`10.97%`** | `42.04%` → **`15.17%`** | `40.90%` → **`13.18%`** | `26.9–29.3 pp` |
| **`BEL-461 v5`** | `37.33%` → `8.98%` | `41.62%` → `15.06%` | `43.76%` → `18.50%` | `42.37%` → `16.49%` | `25.3–28.4 pp` |

- `CV17 yue` 留出集（`n=80`）：`v5` `clean` `30.61% → t2s 8.59%`，`vol38_quiet` `40.58% → t2s 21.16%`。

### 1.2 零样本 `CAiRE/ASCEND`（200 句真实中英混语，零条进训练）+ 静音防幻觉

| 评测切片 | 出货 `shipped` | `BEL-413 v4` | **`BEL-461 v5`** | `v5 vs v4` | `v5 vs shipped` |
|---|---:|---:|---:|---:|---:|
| **`silenceGuard`（20 条纯噪/静音，`zh` / `auto`）** | `0/20` | `0/20 (0%)` | **`20/20 (100%) / 20/20 (<\|nospeech\|>)`** | **`+100.0 pp`** | **`+100.0 pp`** |
| **Mac 原生 `silence_probe`（5 条实测）** | `0/5` | `0/5` | **`5/5 (100%)`**（短句 `T05/T06` 全保留） | **`+100.0 pp`** | **`+100.0 pp`** |
| `ASCEND(auto) · clean` | `16.08%` | `16.26%` | `16.52%` | `+0.26 pp` | `+0.44 pp` |
| **`ASCEND(auto) · vol58_pip`** | `32.51%` | `32.86%` *(退步)* | **`29.85%`** | **`-3.01 pp`** | **`-2.66 pp`** |
| **`ASCEND(auto) · vol38_quiet`** | `40.62%` | `41.25%` *(退步)* | **`37.55%`** | **`-3.70 pp`** | **`-3.07 pp`** |
| **`BM-M3-6(auto) · vol38_quiet`** | `58.54%` | `70.73%` | **`60.98%`** | **`-9.75 pp`** | `+2.44 pp` |
| **`ASCEND(zh) · clean`** | `16.98%` | `16.78%` | **`15.38%`** | **`-1.40 pp`** | **`-1.60 pp`** |
| **`ASCEND(zh) · vol58_pip`** | `34.07%` | `30.85%` | **`28.81%`** | **`-2.04 pp`** | **`-5.26 pp`** |
| **`ASCEND(zh) · vol38_quiet`** | `41.94%` | `38.99%` | **`35.81%`** | **`-3.18 pp`** | **`-6.13 pp`** |
| **`BM-M3-6(zh) · vol38_quiet`** | `82.93%` | `75.61%` | **`65.85%`** | **`-9.76 pp`** | **`-17.08 pp`** |

### 1.3 5 语单语 `FLEURS test` 诚实权衡对照与原生 Mac 性能

| `FLEURS 5-Lang`（`zh/en/ja/ko/yue`） | 出货 `shipped` | `BEL-413 v4` | `BEL-461 v5` Raw（`t2s` 校准） | `v5 vs v4`（诚实记录） |
|---|---:|---:|---:|---:|
| `clean` | `15.42%` | **`15.06%`** | `15.45%`（`9.78%`） | `+0.39 pp` |
| `vol58_pip` | `21.59%` | **`20.89%`** | `21.72%`（`16.40%`） | `+0.83 pp` |
| `vol38_quiet` | `26.96%` | **`25.73%`** | `27.24%`（`22.19%`） | `+1.51 pp` |
| `noise5db_babble` | `24.12%` | **`20.82%`** | `21.87%`（`16.69%`） | `+1.05 pp`（仍优 shipped `-2.25 pp`） |

- **Apple M2 Pro 原生 `SherpaOnnxC 1.13.8`**：`model.int8.onnx`（`239,234,107 B`，SHA-256 `7fc60acf95941fa03833e9492ff26b298e564e964f9794353885d3317de3acf6`）零改动直载，空载独立测得 `loadMs = 577.5 ms`、`avgRTF = 0.0227`（44× 实时）、Peak Footprint `590.9 MiB`、`silence_probe 5/5`、`CONV12` 短句 `T05 "好的。"` / `T06 "Sure."` 全召回。

---

## 2. Track 1B：`Parakeet TDT 0.6B v3` 探测、重导出对齐与 Encoder-LoRA 否定对照

### 2.1 NeMo → `SherpaOnnxC` 单文件 `encoder.int8.onnx` 重导出对齐

- 解决 Parakeet 0.6B FP32 编码器（~2.4 GB > protobuf 2 GiB 上限）保存报错：先将 FP32 导出至独立临时外部权重目录，再动态量化为自包含单文件 `encoder.int8.onnx`（`653,398,889 B`），随后逐条回写全部 11 项 `sherpa-onnx` TDT metadata。
- 对齐结果（`bel461_parakeet_parity.json`）：`nemo_fp32_vs_onnx_max_abs_diff = 2e-6`，`fp32_cosine = 1.0`，`reexported_int8_vs_shipped_int8_cosine = 1.0`，`sherpa-onnx` 7 欧语 14 句端到端 WER **`4.45% == 4.45%`**（`13/14` 逐字一致），`parity_pass = true`。

### 2.2 全 5 工况 Before / After 双端对照（Colab 280 句 7 欧语 + Mac 原生 `SherpaOnnxC` 60 句）

| 工况 | Colab 7-EU (`280` 句) `Shipped Raw / AGC` | Colab 7-EU `LoRA Raw / AGC` | Mac 原生 `SherpaOnnxC` (`60` 句) `Shipped Raw / AGC` | Mac 原生 `LoRA Raw / AGC` | 结论 |
|---|---:|---:|---:|---:|---|
| `SIL` 静音守卫 | `5/5` / `5/5` | `5/5` / `5/5` | `5/5` / `5/5` | `5/5` / `5/5` | 全部零幻觉 |
| `clean` | **`4.82%`** / `4.82%` | `5.11%` / `5.11%` | **`4.79%`** / `4.79%` | `5.13%` / `5.13%` | LoRA 轻退 `+0.29/+0.34 pp` |
| `vol58_pip` | `12.71%` / **`12.66%`** | `14.01%` / `14.03%` | `13.71%` / **`13.60%`** | `15.50%` / `14.38%` | LoRA 退化 `+1.30/+1.79 pp` |
| `vol38_quiet` | `21.66%` / **`21.47%`** | `21.85%` / `22.39%` | `23.41%` / **`22.19%`** | `23.86%` / `24.97%` | **AGC 有效 `-1.22 pp`**；LoRA 退化 |
| **`noise5db_babble`** | `14.89%` / `14.84%` | **`14.60%` / `14.57%`** | `16.05%` / `15.94%` | **`15.05%` / `14.83%`** | **LoRA 唯一双端胜出 `-0.29/-1.11 pp`** |
| `ultraquiet_m30db` | `5.04%` / **`4.81%`** | `5.06%` / `4.79%` | `4.79%` / **`4.68%`** | `4.79%` / `5.13%` | AGC 零成本恢复至 Clean 水平 |

- Mac 原生 `SherpaOnnxC 1.13.8`（4 线程）实测 LoRA 融合编码器（SHA-256 `c2179423ba250a21aaa8ae7705cad2d22db3b33419c193b5d12839997bb55cd5`）：`RTF = 0.0973–0.2284`，峰值 RSS `707.9–834.2 MB`，**工程零改动替换链路完全跑通**。
- **根因诊断（为何本轮 LoRA 配方不采用）**：① `--skip-slr-download` 仅用合成 RIR/白粉噪声，与真实扬声器带限混响分布错配；② 用 4 个固定哑探针 token `[10, 42, 128, 512]` 做冻结 Joiner Logit KL 缺乏真实文本的 TDT 对齐梯度，导致编码器在真实说话人外放频响上轻度偏移。后续若重做 Parakeet LoRA v2，必须切换为**真实转写文本 TDT 监督损失 + 真实 OpenSLR `SLR28 RIR` / `MUSAN` 噪声池**。

---

## 3. 治理与下一步

- 本轮严格停留在研究归档层，**零修改** `app/device-models.config.js`、`build/providers.config.js`、`eval/colab/license-policy.json` 或生产 Swift 代码。
- **Track 1A 下一步**：立项 `v5.1`（在 `v5` 19% 双前缀混语 + 3% `<|nospeech|>` 基础上接入真实 `SLR28 RIR + MUSAN` 池与 4 轮余弦调度，追平 `v4` 5 语单语下限后再送审 `docs/domain-design.md` §2.4 与真机 `verify-app`）。
- **Track 1B 下一步**：零成本 Gated AGC 可按需随 `MTDeviceTranscriber` 领域评审纳入前置信号链；Parakeet 权重继续沿用出货 `0.6B v3`，本轮合成 KL LoRA 永久留作否定基线。
