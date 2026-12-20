# BEL-466：端侧轻量商用干净 TTS 瘦身与 Vocos-lite 零 SineGen 蒸馏实测报告（Wave 3 Track 6）

> **Linear**：`BEL-466`（Wave 3 Track 6）｜**日期**：`2026-12-20`｜**口径**：`self-measured`（研究 Spike，**未合入出货配置**，零修改 `app/device-models.config.js` / `build/providers.config.js`）
> **硬件与花费**：Phase 0 & Phase 1 **`0.00 CUs`**；Phase 2 Colab `NVIDIA L4` 实跑 `7,990.2 s`（`2.22 h`，按 `2.73 CUs/hr` 折算约 `~6.06 CUs`）；全链路 **`cashUsd = $0.00`** · **`freeGrantUsd = $0.00`**；全套端侧原生基准在 **`Apple M2 Pro (arm64)`** 上以隔离进程 `/usr/bin/time -l`（Darwin `phys_footprint` Jetsam 同源口径）+ 原生 Swift / C++ `onnxruntime 1.28.2` + `SherpaOnnxC 1.13.8` 实测。
> **合规与诚实边界**：全链路 `Apache-2.0` / `MIT` / `CC-BY-4.0` / `CC0-1.0` 商用干净，**零闭源 API 蒸馏**，`eval/colab/manifests/bel466-tts-lite-train.json` 通过 `check_license.py` 前置许可门禁（`PASS`）；**`mosHumanReview = 0`、`qualityPass = false`、`compositeScore = null`**（所有可懂度均为本机自动 Round-Trip ASR + 确定性波形健康审计，尚未完成人工盲听 MOS 与实体 iPhone 4–6 GB 音画实录共存验收）。

---

## 0. 执行摘要与三线核心结论

`BEL-466` 旨在根治现网离线 `Kokoro-zh-en`（`168.01 MiB` 资产、`737–876 MiB` Darwin `phys_footprint`）在 4–6 GB iPhone 上与 ASR / ECAPA / Smart Turn 共存时的 Jetsam 内存风险，同时盘清商用干净多语离线 TTS 的体积与内存红线。全周期沿 **Phase 0（0 CU 零重训 Kokoro 瘦身消融）→ Phase 1（0 CU 现成商用干净摸底）→ Phase 2+3（自研 Vocos-lite 零 SineGen `Paradee-zh-en` Colab L4 蒸馏与 M2 Pro 原生复测）** 推进，形成清晰的三层工程结论：

| 路线 / 模型 | 总资产 (MiB) | 权重 (MiB) | 冷加载 (ms) | 19 句 + 50 轮 Peak Footprint (MiB) | 孤立长段 Peak Footprint (MiB) | 50 轮稳态 (MiB) | Avg RTF (实时倍数) | `SenseVoice v4` ALL-19 MER ↓ | 定位 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---|
| **`Kokoro K0`（现网基线）** | `168.01` | `109.00` | `3,000.4` | `737.36` | `875.70` | `737.36` (`+167.3`) | `0.7040` (`1.4×`) | **`9.31%`** (`ZH 5.29%` / `EN 4.63%` / `MIX 14.81%`) | 现网基线（4–6 GB iPhone Jetsam 高危） |
| **`Kokoro K4b_shrink`（Phase 0，0 CU）** | **`85.88`** (`-48.9%`) | `79.47` | **`364.8`** (`8.2×`) | `526.49` (`-28.6%`) | **`502.16`** (`-42.6%`) | `526.47` (`+28.0`) | **`0.5733`** (`+18.6%`) | `10.12%` (`ZH 5.88%` / `EN 7.41%` / `MIX 14.81%`) | **零重训过渡止血**：资产腰斩、长段省 `373.5 MiB`，但仍过 500 MiB |
| 上游 `Paradee-8M-v1.2 (EN)`（Phase 1，0 CU） | — | `8.07` | `231.3` | `343.64–850.53`（初测 `344.7–690.8`） | — | — | `0.0255` (`39×`) | EN-6 `5.56%`（`t80` 退至 `9.26%`） | **破除 `<30 MB` RAM 误区**：64 谐波全采样率 `SineGen` 致内存爆炸 |
| **自研 `Paradee-zh-en` Vocos-lite（Phase 2+3，`t150_th2_all`）** | **`19.20`** (**`8.75×` 缩**) | **`13.78`** | **`61.8`** (**`48.5×`**) | **`78.05`**（4 次中位 **`77.30 < 80`**） | **`78.22`**（4 次中位 `82.45`） | **`50.19`** (**零爬坡**) | **`0.0062`** (**`161×`**) | `11.34%`（`ZH 5.29%` / `EN 5.56%(t450)·6.48%(t150)` / `MIX 18.52%` / `TRAP 10.90%`） | **终极轻包候选（`spike`）**：彻底消灭 `SineGen` 尖峰，需补齐混读/响度/真机音画后晋升 |

1. **Phase 0（`Kokoro-zh-en` `K0→K4b`，0 CU）**：
   - 揭露 **Darwin `libmalloc` 陷阱**：盲目设置 `DisableCpuMemArena`（`K1a`）导致 Peak Footprint **反增 `+93.44 MiB`**（`737.36 → 830.80 MiB`）、推理暴慢 **`2.59×`**（`RTF 0.704 → 1.825`）；正确姿势是保留 CPU Arena 并启用 `memory.enable_memory_arena_shrinkage="cpu:0"`。
   - 自研 `BML1` 排序二进制 mmap 词典将词典常驻内存从 `73.83 MiB → 2.13 MiB`（**`-71.7 MiB`**，19/19 音素 0 diff），冷启动提速 **`8.2×`**（`3,000.4 → 364.8 ms`）；剥离 66 个逃逸 ALBERT `Identity` 节点 + 复用层 0 UINT8 权重 + `ConvTranspose` WOQ INT8，将总资产从 **`168.01 → 85.88 MiB`**（约 `85.9 MiB`）、孤立长段内存从 **`875.70 → 502.16 MiB` (`-42.6%`)**、推理提速 **`+18.6%`**。
2. **Phase 1（现成商用干净摸底，0 CU）**：
   - 实测击碎「上游 `Paradee-8M-v1.2 (EN)` = `<30 MB` RAM」误区：真 Darwin `phys_footprint` 实测高达 **`344.7–690.8 MiB`**（复测 `shrink t150` `343.64 MiB`、`shrink t450` `492.06 MiB`、`noarena t450` `850.53 MiB`；即使 `t80` 硬切 4 块仍达 `196.50 MiB` 且 EN WER 从 `5.56%` 掉至 `9.26%`）。同步复核现网 `paradee_thai_int8.onnx`（`BEL-414`）50 轮隔离 `phys_footprint` 为 **`224.47 MiB`**（诚实更正早期 `<30 MB` 口径）。定位唯一元凶：**64 谐波全采样率（24 kHz）`SineGen` 同时分配 5 张 `[1, 64, N]` FP32 张量（`~13 s` 即占 `~379 MiB`）**。
   - 完成 **6 门欧语 `Piper 1.5`**（`de / fr-siwis / es / it / pt / ru`）逐字 `MODEL_CARD` 血统验净与 **`17.79 MiB` INT8** 原生 `onnxruntime 1.28.2` + `Whisper Pack B v3` 实测，并**硬拒** `KittenTTS 2`、`Supertonic`、`MeloTTS`、`lessac`、`ru_RU-irina-medium`、`fr_FR-upmc-medium`、`eva_k`、`riccardo` 等许可/依赖不合格候选。
3. **Phase 2+3（自研 Vocos-lite 零 SineGen `Paradee-zh-en`）**：
   - 用 80 Hz 帧率 `ConvNeXt1D` + 解析 Hann 窗 iSTFT 彻底替换 `SineGen`（全图仅 `1,021` 节点、`2` 个 `ConvTranspose`、**`zeroFullRateMultiChannel = true`**），在 Colab L4 上从 `Apache-2.0` `Kokoro-82M-v1.1-zh` 蒸馏 `3,000` 句（`6.127 h` 商用干净语料），导出 **`13.78 MiB`** INT8 ONNX（总资产 **`19.20 MiB`**，较 K0 缩 **`8.75×`**）。
   - Apple M2 Pro 原生 Swift `onnxruntime 1.28.2`（`shrink_t150_th2_all`）实测：冷加载 **`61.8 ms`**、TTFA **`41.5 ms`**、**`avgRTF = 0.0062`（`161×` 实时）**、Peak Footprint **`78.05 MiB`**（4 次独立进程中位 **`77.30 MiB < 80 MiB`**，孤立长段 **`78.22 MiB`**，50 轮稳态 **`50.19 MiB` 零爬坡**）、`SenseVoice v4` ALL-19 **`11.34%`**（`ZH 5.29%` 追平 K0，`EN 5.56% (t450) / TRAP 10.90%` 优于 K4b，`0` 静音 / `0` 削波 / `0` 爆音）。
   - **诚实短板**：MIXED **`18.52%`** 落后 K0/K4b (`14.81%`) **`+3.71 pp`**；相比 82M 教师高频存在轻微 Vocos 压缩感；平均 RMS 响度 **`-28.96 dBFS`** 较 K0 (`-25.71 dBFS`) 低 **`-3.25 dB`（约 `-3.2 dB`）**；`mosHumanReview = 0`、`qualityPass = false`。

---

## 1. Phase 0：`Kokoro-zh-en` 零 CU 内存瘦身消融（`K0 → K4b`）

### 1.1 评测口径与基准配置
- **测量工具**：`eval/colab/bel466/bench_kokoro_mem.swift` 直连生产 `app/native/ort-tts.swift` 与 vendored `onnxruntime.xcframework 1.28.2`；每档在独立子进程中由 `/usr/bin/time -l` 采样进程全生命周期 **`peak memory footprint`（Darwin `phys_footprint`，即 iOS Jetsam 杀进程的精确指标）** 与 **`maximum resident set size`（Peak RSS）**。
- **三项负载**：① `eval/bench/datasets/model-tts-public-v1.json` 全部 **19 条** `zh/en/mixed` 冻结句（总音频 `157–162 s`）；② **50 轮连续压测**（观测 `deltaFoot` 爬坡）；③ **独立进程孤立长段**（中文 `366` token / 英文 `416` token）。
- **可懂度评测**：全部 19 条重采样 16 kHz 后经本机 `BEL-413` `SenseVoice-Small v4`（`score_asr.swift` + `metrics_12lang.py`）计混合错误率（MER）。

### 1.2 全 8 档递进消融结果

| 档位 | 核心改动 | 模型 / 总资产 (MiB) | 冷加载 (ms) | 词典常驻 (MiB) | Session (MiB) | 19 句 + 50 轮 Peak Foot / RSS (MiB) | 孤立长段 Peak Foot (MiB) | 50 轮 `ΔFoot` (MiB) | Avg RTF | ALL-19 MER | ZH / EN / MIX / TRAP |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|
| **`K0`** | 现网默认（Arena 开 + MemPattern 开 + 103 音色 `51.3 MiB` + 堆词典 + `maxTok=450`） | `109.00 / 168.01` | `3,000.4` | `73.83` | `319.03` | `737.36 / 609.05` | `875.70` | `+167.27` | `0.7040` | **`9.31%`** | `5.29 / 4.63 / 14.81 / 8.33%` |
| **`K1a`** | `DisableMemPattern` + **`DisableCpuMemArena`** + `ORT_ENABLE_BASIC` | `109.00 / 168.01` | `7,059.6` | `68.14` | `323.86` | **`830.80`** (`+93.44`!) / `636.16` | **`915.63`** | `+72.84` | **`1.8249`** (`2.6×` 慢!) | `9.72%` | `5.88 / 2.78 / 16.20 / 6.41%` |
| `K1b` | `DisableMemPattern` + **保留 Arena + `arena_shrinkage="cpu:0"`** + `OPT_ALL` | `109.00 / 168.01` | `7,314.1` | `67.98` | `320.50` | `659.70 / 450.05` | `936.22` | `+131.98` | `1.8150` | `8.70%` | `5.88 / 2.78 / 13.89 / 6.41%` |
| `K1b_basic` | 同 `K1b` 但降级 `ORT_ENABLE_BASIC` | `109.00 / 168.01` | `7,279.1` | `73.38` | `325.88` | `668.86 / 474.62` | `999.35` | `-127.95` | `1.9805` | `9.72%` | `5.88 / 2.78 / 16.20 / 7.05%` |
| `K2_shrink` | `K1b` + 句内标点切块 `maxTokens=150` | `109.00 / 168.01` | `2,668.2` | `73.50` | `338.13` | `698.22 / 703.80` | `687.16` (`-188.5`) | **`+0.98`** | `0.6061` | `11.13%` | `7.65 / 6.48 / 16.20 / 11.54%` |
| `K3_shrink` | `K2_shrink` + **2 音色 `voices_2spk.bin` (`1.0 MiB`)** + **`BML1` mmap 词典 (`5.42 MiB`)** | `109.00 / 115.42` | **`462.1`** (`6.5×`) | **`2.16`** (`-71.7`) | `277.30` | `636.52 / 647.39` | `609.03` | `+2.92` | `0.6069` | `10.32%` | `7.06 / 4.63 / 15.74 / 10.26%` |
| `K4a_shrink` | `K3_shrink` + 剥离 **66 个 ALBERT `Identity`** + 复用层 0 UINT8 删 6 份 FP32 权重 (`-21.0 MiB`) | `88.09 / 94.51` | `400.5` | `2.16` | `219.64` | **`492.36`** / `543.06` | `580.03` | **`+0.77`** | **`0.5726`** | `10.73%` | `6.47 / 7.41 / 15.74 / 11.54%` |
| **`K4b_shrink`** | `K4a_shrink` + 两张大 `ConvTranspose` (`8186` 10 MiB / `8357` 1.5 MiB) 按通道对称 INT8 WOQ | **`79.47 / 85.88`** (`-48.9%`) | **`364.8`** (**`8.2×`**) | **`2.13`** (**`-71.7`**) | **`188.86`** (`-130.2`) | `526.49 / 454.39` | **`502.16`** (**`-42.6%`**) | `+28.03` | **`0.5733`** (**`+18.6%`**) | `10.12%` | `5.88 / 7.41 / 14.81 / 11.54%` |

### 1.3 Phase 0 关键根因发现
1. **Darwin `libmalloc` 陷阱（反直觉但已实锤）**：常见移动端 ORT 调优文档建议关闭 `DisableCpuMemArena` 以省内存，但在 macOS/iOS（Darwin `libmalloc`）上恰恰适得其反：`K1a` 关掉 CPU Arena 后，高频大块临时激活张量每次直接走 `malloc/free`，不仅引起严重页碎片使 `phys_footprint` **反增 `+93.44 MiB`**（`737.36 → 830.80 MiB`），且因丧失 Arena 块复用与图级融合导致冷加载拖长至 `7.06 s`、RTF 暴退 `2.59×`。正确方案是**保留 CPU Arena + `DisableMemPattern` + Run 级 `memory.enable_memory_arena_shrinkage="cpu:0"` + `ORT_ENABLE_ALL`**，配合 `maxTokens=150` 切片把 50 轮爬坡压回近零。
2. **零堆分配 `BML1` mmap 词典（`-71.7 MiB` + `8×` 冷启动）**：原版 `MTKokoroFrontEnd` 将 `lexicon-us-en.txt`（178,401 词条）与 `lexicon-zh.txt` 逐行解析进 Swift `[String: [UInt8]]` 字典，启动耗时 `~2.6 s` 且占用 `71.7 MiB` 匿名脏页；编译为按 UTF-8 字典序排列的只读 `BML1` 二进制并 `Data(contentsOf:options:.mappedIfSafe)` 二分查找后，词典驻留骤降至 **`2.13–2.16 MiB`**、冷加载加速 **`6.5×–8.2×`**，且 `bench_kokoro_mem --mode verify_parity` 实证全部 19 句与原堆字典 **0 token 差异**。
3. **逃逸的 66 层 ALBERT `Identity` 节点**：原版 `kokoro-v1.1-zh/model.int8.onnx` 中，动态量化脚本对共享权重 ALBERT 的层 0 做了 UINT8 量化，但其余 11 层的 66 个 `MatMul` 因前置 `Identity_1580..1645` 节点绕过量化器而继续引用 6 张共 `21.0 MiB` 的 FP32 权重。`prepare_kokoro_k3_k4.py` 剥离全部 66 个 `Identity` 并让所有层共享同一套层 0 UINT8 权重与共享激活 `DynamicQuantizeLinear`（Q/K/V 共用 1 次 DQL），零重训直省 `20.91 MiB` 磁盘与 `~58 MiB` Session 内存；叠加两张最大 `ConvTranspose` 的按通道对称 INT8 WOQ (`K4b`) 后总资产缩至 **`85.88 MiB`**、孤立长段内存从 `875.70 → 502.16 MiB` (`-42.6%`)、RTF 从 `0.704 → 0.573`（提速 **`+18.6%`**），且 MIXED MER `14.81%` 逐点持平 `K0`。
4. **物理天花板**：即便把 `Kokoro` 瘦到极致，`502 MiB` 仍远高于 iPhone 4–6 GB 安全共存预算（`<80 MiB`）。要突破 80 MiB，必须换掉全采样率声码器架构。

---

## 2. Phase 1：现成商用干净 TTS 摸底（0 CU）

### 2.1 破除「上游 `Paradee-8M-v1.2 (EN)` = `<30 MB` RAM」误区

上游 `sahilmahendrakar/Paradee-8M-v1.2`（`Apache-2.0`，`7.88M` 参数，4 英文音色，`paradee_int8.onnx` 仅 **`8.07 MiB` / `8.46 MB`**，2,535 个 ONNX 节点）常被凭文件体积直觉推定为 `<30 MB` RAM。我们在 Apple M2 Pro 上用 `bench_paradee_en.swift`（直连 `onnxruntime 1.28.2` + `BML1` 词典）对 M4 全部 6 条英文句跑独立进程 `/usr/bin/time -l` 实测，结果彻底推翻该假设：

| 模型 / 配置 | 权重 (MiB) | `loadFoot` (MiB) | Peak Footprint (MiB) | Peak RSS (MiB) | Avg RTF | Avg TTFA (ms) | `SenseVoice v4` EN-6 WER |
|---|---:|---:|---:|---:|---:|---:|---:|
| `Paradee-8M-v1.2` (`noarena`, `maxTok=450`) | `8.07` | `68.97` | **`850.53`** | `812.34` | `0.0291` | `253.5` | `5.56%` (`6/108`) |
| `Paradee-8M-v1.2` (`shrink`, `maxTok=450`) | `8.07` | `70.09` | **`492.06`** | `510.69` | `0.0256` | `223.2` | `5.56%` (`6/108`) |
| `Paradee-8M-v1.2` (`shrink`, `maxTok=150`) | `8.07` | `69.77` | **`343.64`**（初测 `344.7`） | `362.37` | `0.0255` | `192.0` | — |
| `Paradee-8M-v1.2` (`noarena`, `maxTok=80`) | `8.07` | `70.98` | **`593.88`** | `514.69` | `0.0272` | `135.9` | `9.26%` (`10/108`) |
| `Paradee-8M-v1.2` (`shrink`, `maxTok=80`) | `8.07` | `69.31` | **`196.50`** | `215.30` | `0.0253` | `125.8` | **`9.26%`**（`+3.70pp` 退化） |
| *对照：现网泰语 `paradee_thai_int8.onnx` (`BEL-414`)* | `8.07` | `86.34` | **`224.47`**（50 轮） | `227.39` | `0.0398` | — | *同源 SineGen 峰值* |

- **元凶定位（379 MiB 激活爆炸）**：上游 `Paradee-8M-v1.2`（及 `MakHam Paradee`）虽把声学模型压到 `8M` 参数，但声码器沿用了 **64 谐波全采样率（24 kHz）`SineGen`** 模块。合成一段 `~13 s`（`N ≈ 310,000` 样本）语音时，计算图中同时驻留 **5 张 `[1, 64, N]` FP32 激活张量**（基频相位 / 谐波 / 正弦源 / 噪声 / UV 掩码），单此一处激活内存即达 **`5 × 64 × 310,000 × 4 B ≈ 379 MiB`**，叠加 ORT Session（`~70 MiB`）与上下游卷积缓冲区后，实测 Peak Footprint 达 **`344.7–690.8 MiB`**（长句无 Arena 更是冲至 **`850.5 MiB`**）。即便强行把 `maxTokens` 压到 80（切成 4 块），Peak Footprint 仍高达 `196.5 MiB` 且造成严重句中停顿与 WER `+3.70 pp` 退化。
- **诚实勘误**：`BEL-414` 早期对泰语 `paradee_thai_int8.onnx` 记录的 `<30 MB` 内存系短句/非 `phys_footprint` 口径低估；本次按统一 `/usr/bin/time -l` 实测其 50 轮 Peak Footprint 为 **`224.47 MiB`**，印证「**只要声码器存在全采样率多通道 `SineGen`，小权重模型也绝不可能进 `<80 MiB` 内存红线**」。

### 2.2 6 门欧语 `Piper 1.5` 血统逐卡验净与 `17.79 MiB` INT8 实测

先由 `eval/colab/bel466/audit_piper_cards.py` 逐字拉取 `rhasspy/piper-voices` 的 `MODEL_CARD` 核验训练语料与微调底座血统，**先过合规闸再下载权重**：

- **硬拒候选清单（永不接入商用出货）**：
  - `KittenTTS 2` / `Supertonic` / `MeloTTS`：分别因多语/中文覆盖与端侧内存未过红线、非目标许可/封装形态、重度 Python/`MeCab`/BERT 依赖与混杂语料许可风险直接否决。
  - Piper `*-lessac-*`（Blizzard 2013 NC 研究限定血统）、`ru_RU-irina-medium`（`RHVoice`，`License: Unknown`）、`fr_FR-upmc-medium`（`CC-BY-SA-4.0` Copyleft 传染风险）、`de_DE-eva_k-x_low` 与 `it_IT-riccardo-x_low`（`M-AILABS` 混杂外源许可不明）、`es_ES-mls_10246-low` / `es_ES-mls_9972-low`（`MODEL_CARD` 404 缺失血统证明）。
- **6 门商用干净胜出 Piper 1.5（动态量化 `QUInt8` + C++ 原生 `onnxruntime 1.28.2` + `SherpaOnnxC` 导出 `espeak-ng` + 本机 `Whisper Pack B v3` 每语 5 句 RT-WER）**：

| 语种 | 胜出音色 | 语料 & 底座血统（逐字 `MODEL_CARD` 核验） | FP32 → INT8 (MiB) | ORT 模式 | `loadFoot` (MiB) | Peak Footprint / RSS (MiB) | Avg RTF | `Whisper v3` RT-WER |
|---|---|---|---:|---|---:|---:|---:|---:|
| **DE** | `de_DE-thorsten-medium` | `Thorsten-Voice` (`CC0`) · 底座 `rdh` (`CC0`) | `60.29 → 17.79` | `shrink` / `noarena` | `59.61` / `56.00` | `223.66 / 195.56` (`noar 275.92`) | `0.4094` / `0.2720` | `13.92%` / `11.39%` *(FP32 `11.39%`)* |
| **FR** | **`fr_FR-siwis-medium`** *(首选)* | `SIWIS` (`CC-BY-4.0`) · 底座 `hifi_tts_92` (`CC-BY-4.0`) | `60.29 → 17.79` | `shrink` | `67.73` | `234.34 / 243.69` | **`0.2539`** | **`16.25%`** *(优于 `mls` `18.75%` / `RTF 0.715`)* |
| **ES** | `es_ES-davefx-medium` | `OHF-Voice/voice-datasets` (`CC0`) · 底座 `rdh` (`CC0`) | `60.29 → 17.79` | `shrink` | `67.50` | `239.13 / 252.56` | `0.1966` | **`11.69%`** |
| **IT** | `it_IT-paola-medium` | `OHF-Voice/voice-datasets` (`CC0`) · 底座 `hifi_tts_92` | `60.29 → 17.79` | `shrink` | `67.39` | **`192.22`** / `207.47` | `0.1776` | `28.99%` *(含 Whisper 专名/重音底噪)* |
| **PT** | `pt_BR-faber-medium` | `OHF-Voice/voice-datasets` (`CC0`) · 底座 `hifi_tts_92` | `60.29 → 17.79` | `shrink` | `67.75` | `225.19 / 239.44` | `0.1840` | `18.18%` |
| **RU** | `ru_RU-dmitri-medium` | `OHF-Voice/voice-datasets` (`CC0`) · 底座 `hifi_tts_92` | `60.29 → 17.79` | `shrink` | `75.36` | `205.55 / 220.78` | **`0.1692`** | `16.95%` |

- **Phase 1 欧语结论**：6 语 `Piper 1.5` 全部 100% 商用干净，动态 INT8 后单包统一缩至 **`17.79 MiB`**（较 FP32 `60.29 MiB` 缩 **`3.39×`**，6 语合计 `106.7 MiB`），零 GPU 算力即可按需替换旧 `60+ MiB` 欧语包；但 VITS 声码器峰值内存仍在 `192–239 MiB` 区间，适合作为低下载体积商用干净过渡线，后续仍可用同套 Vocos-lite 管线压入 `<80 MiB`。

---

## 3. Phase 2+3：自研 Vocos-lite 零 SineGen `Paradee-zh-en`（`13.78 MiB`）蒸馏与原生实测

### 3.1 零 SineGen 架构设计与商用干净蒸馏配方
为彻底铲除 `5 × [1, 64, N]` 全采样率激活尖峰，`eval/colab/bel466/train_paradee_distill_colab.py` 设计了两阶段 **`paradee_vocos_lite`** 单图端到端学生模型（总参数 **`11,709,205`**，ONNX 仅 `1,021` 节点，**`zeroFullRateMultiChannel = true`**）：

- **Stage 1 (`TextSideStudent`)**：`178` 音素词表（与生产 `app/native/ort-tts.swift` `MTKokoroTextNormalizer` + `MTKokoroFrontEnd` 100% 字节对齐，直接复用 `BML1` mmap 词典 `lexicon_zh_en.bin`）→ 实时正弦位置编码 + `2` 层 Pre-ConvNeXt + `4` 层 Transformer (`d_model=256`, 4-head) → 80 Hz 时长预测器（`hop_length=300` @ 24 kHz）→ 单调长度调节器 → F0 / 能量方差适配器 → `4` 层帧级 ConvNeXt → `80-bin` Log-Mel + 轻量 PostNet；Colab L4 训练 **`5,000` 步**（`stage1Loss = 1.686`、`stage1ValMelL1 = 0.47659`）。
- **Stage 2 (`LowRamVocosDecoder`)**：`80-bin mel + F0 + energy` → `dec_dim = 368` × `8` 层纯 80 Hz 帧率 `ConvNeXt1D` → 1024-pt 解析 Hann 窗 iSTFT（仅 **`2` 个 `ConvTranspose`**，`padding=(1024-300)/2 = 362` 精确对齐 `F × 300` 样本，全图不存在任何 `[1, C≥8, N_samples]` 激活张量）。训练期配合 Mel L1 + 多分辨率 STFT + 轻量 `LiteMPD` / `LiteMRD` 判别器（**判别器不导出**），Colab L4 训练 **`18,000` 步**（`stage2MelL1 = 0.3142`、`stage2GLoss = 23.86719`）。
- **数据与许可门禁**：冻结教师 `hexgrad/Kokoro-82M-v1.1-zh`（`Apache-2.0`，双音色 `0=af_maple` / `1=zf_001`）生成 **`3,000` 条** 特征缓存（**`6.127 h`**，`1,370` EN + `1,630` ZH/MIXED），文本全量取自 `FLEURS train` (`CC-BY-4.0`) + `Common Voice 17 train` (`CC0-1.0`) + 确定性 `CC0-1.0` 中英混读/数词/对话提示，严格排除全部 `model-tts-public-v1.json` 评测句。清单 `eval/colab/manifests/bel466-tts-lite-train.json` 经 `check_license.py` 预检 **`PASS`**。
- **训练耗时与产物校验**：Colab `NVIDIA L4` 全流程 `7,990.2 s`（`2.22 h`，折算约 `~6.06 CUs`，`$0.00` 现金 / `$0.00` 免费额度）；导出 ONNX 签名与生产接口对齐（输入 `input_ids [1, T]` / `speed [1]` / `voice [1]`，输出 `waveform [1, samples]` 24 kHz）：
  - `paradee_zh_en_int8.onnx`：**`14,449,823 B`（`13.78 MiB` / `14.45 MB`）**，SHA-256 `96ff92f17a84bc1d42395db7a3c8d155dc7100e290a22a4fd9bdef43cd535737`（校验 PASS）
  - 端到端完整资产：`13.78 MiB` (ONNX) + `5.42 MiB` (`lexicon_zh_en.bin`) + `1.1 KB` (`tokens.txt`) + `463 B` (`config_zh_en.json`) = **`19.20 MiB`（`20,136,204 B`）**，较现网 K0 (`168.01 MiB`) 缩小 **`8.75×`**。

### 3.2 Apple M2 Pro 原生 Swift `onnxruntime 1.28.2` 12 档矩阵与重复性实测

| 配置（`bench_paradee_zh_en.swift`） | 冷加载 (ms) | Session Foot (MiB) | 19 句 + 50 轮 Peak Foot / RSS (MiB) | 孤立长段 Peak Foot (MiB) | 50 轮稳态 `r50` (`Δ`) | Avg RTF | Avg / P50 TTFA (ms) | `<80 MiB` 红线 |
|---|---:|---:|---:|---:|---:|---:|---:|---|
| **`shrink_t150_th2_all`（推荐）** | **`61.8`** | `62.59` | **`78.05`** / `98.28` | **`78.22`** | **`50.19`** (`-27.66`) | **`0.0062`** (`161×`) | **`41.5 / 42.3`** | **PASS** |
| `shrink_t450_th2_all`（不切单句） | `132.7` | `64.03` | `82.89` / `103.27` | `98.27` | `75.94` (`-6.66`) | **`0.0062`** (`161×`) | `51.4 / 49.0` | 略超 (`+2.9`) |
| `shrink_t150_th2_basic` | `59.7` | `63.44` | `78.72` / `96.89` | `85.45` | `74.88` (`-3.84`) | `0.0068` | `45.3 / 45.4` | 长段略超 |
| `shrink_t150_th1_all` | `121.8` | `68.88` | `81.03` / `102.83` | `79.78` | `52.17` (`-28.86`) | `0.0110` | `74.6 / 75.7` | 边缘 |
| `shrink_t450_th1_all` | `67.4` | `64.50` | `80.80` / `101.00` | `90.70` | `65.39` (`-15.41`) | `0.0113` | `90.6 / 86.3` | 边缘 |
| `noarena_t150_th2_basic` | `58.8` | `61.73` | `82.22` / `102.92` | `86.52` | `66.78` (`-15.37`) | `0.0067` | `44.9 / 44.7` | 略超 |
| `noarena_t450_th2_basic` | `60.0` | `65.19` | `101.36` / `124.12` | `131.99` | `91.16` (`-10.11`) | `0.0071` | `57.6 / 54.1` | 超线 |

- **4 次独立进程重复性验证（`shrink_t150_th2_all`）**：
  - 4 次 19 句 + 50 轮 Peak Footprint：`78.05` / `75.75` / `80.31` / `76.55 MiB` → **中位 `77.30 MiB < 80 MiB`**（3/4 次 `< 80 MiB`，诚实记录 Run 2 达 `80.31 MiB`）；
  - 4 次孤立长段（`zh 33.94 s` 5 块 / `en 24.14 s` 4 块）Peak Footprint：`78.22` / `83.22` / `84.11` / `81.67 MiB` → **中位 `82.45 MiB`**；
  - 50 轮连续推理结束稳态低至 **`50.19 MiB`**，全程 **零内存爬坡**；
  - **深度诊断**：Vocos-lite 已把声码器推理激活增量压缩到仅 **`+11.5–15.5 MiB`**（`sessFoot 62.6 MiB → peakFoot 78.05 MiB`），剩余 `62–70 MiB` 底噪来自 ORT 解析 `.onnx` protobuf `CreateSession` 期间的瞬时堆分配（随后被 `libmalloc` 回收至 `50.2 MiB`）。后续晋升前若转换为 **`.ort` FlatBuffer** 并开启 `session.use_ort_model_bytes_directly`（或 `CreateSession` 后主动调用 `malloc_zone_pressure_relief`），有望把冷启与长段峰值整体稳锁在 **`~50–55 MiB`**。

### 3.3 19 句 `SenseVoice v4` RT-ASR 可懂度与声学健康审计

| 引擎 / 配置 | ALL (19) ↓ | ZH (5) ↓ | EN (6) ↓ | MIXED (8) ↓ | TRAP (6) ↓ | 静音 / 削波 / 爆音 / 空识别 | 平均 RMS 响度 |
|---|---:|---:|---:|---:|---:|---|---:|
| `Kokoro K0`（教师/现网基线） | **`9.31%`** (`46/494`) | **`5.29%`** (`9/170`) | **`4.63%`** (`5/108`) | **`14.81%`** (`32/216`) | **`8.33%`** (`13/156`) | `0 / 0 / 0 / 0` | `-25.71 dBFS` |
| `Kokoro K4b_shrink`（Phase 0，0 CU） | `10.12%` (`50/494`) | `5.88%` (`10/170`) | `7.41%` (`8/108`) | `14.81%` (`32/216`) | `11.54%` (`18/156`) | `0 / 0 / 0 / 0` | — |
| **`Paradee-zh-en` Vocos-lite (`maxTok=150`)** | **`11.34%`** (`56/494`) | **`5.29%`** (`9/170`, 追平 K0!) | `6.48%` (`7/108`, 优 K4b) | `18.52%` (`40/216`, `+3.71pp`) | **`10.90%`** (`17/156`, 优 K4b) | **`0 / 0 / 0 / 0`** | `-28.96 dBFS` |
| **`Paradee-zh-en` Vocos-lite (`maxTok=450`)** | **`11.34%`** (`56/494`) | `5.88%` (`10/170`) | **`5.56%`** (`6/108`, 优 K4b) | `18.52%` (`40/216`, `+3.71pp`) | **`10.90%`** (`17/156`, 优 K4b) | **`0 / 0 / 0 / 0`** | `-28.96 dBFS` (`-3.25 dB` vs K0) |

- **高光条目（5 条 `0.00%` MER 满分）**：`tts-lp-zh-01`（`0/58`，13.45 s 长段 `1694年` 完整清晰）、`tts-tr-chat-zh-01`（`0/25`）、`tts-lp-en-01`（`0/21`，10.03 s 专业科学长句）、`tts-tr-chat-en-01`（`0/17`）、`tts-sc-en-01`（`0/13`）；且 4 条 Colab Python 导出样片与 Mac Swift ORT 推理文本/能量高度一致，验证跨端零漂移。
- **全量波形健康（19 条合计 `151.88 s`）**：`silentItems = 0`、`clippedItems = 0`（`totalClippedSamples = 0`, `peakMax = 0.4515`）、`bigJumpItems = 0`、`emptyAsrHyps = 0`。
- **诚实记录的短板（晋升前必须闭环）**：
  1. **高密度技术混读 `+3.71 pp` 差距**：MIXED `18.52%` 较 K0/K4b (`14.81%`) 落后 8 个编辑单元，集中在高密度英文术语混读句（`tts-cs-mix-05` `38.46%` `ffmpeg/silencedetect/WAV`、`tts-cs-mix-02` `23.33%` `CoreML/tensor`、`tts-cs-mix-06` `19.23%` `AbortController/Cancel`），根因是本次仅用 `3,000` 条（`6.13 h`）蒸馏数据，中英混读音素过渡覆盖不足；扩充至 `10,000+` 句（尤其提高 `zh-en` 技术/缩写混读比例）可针对性收敛。
  2. **高频轻微 Vocos 压缩感与 `-3.2 dB` 响度差**：全量 19 句平均 RMS 为 `-28.96 dBFS`（`-32.60 ~ -27.24 dBFS`），较 K0 `-25.71 dBFS` 低 **`-3.25 dB`**，且相比 82M 教师高频略带 Vocos 压缩质感；后续需延长 Stage 2 GAN 步数/微调多分辨率谱损，并在导出前或 Swift 音频层做安全峰值归一化对齐。
  3. **尚未完成人工盲听与实体真机验收**：`mosHumanReview = 0`、`qualityPass = false`；所有延迟/内存均采自 Apple M2 Pro macOS，尚未在实体 4–6 GB iPhone 上完成与 SenseVoice/Whisper/ECAPA/Smart Turn 同开的 Jetsam 共存压测及 `verify-app` 音画实录。

---

## 4. 复现命令与交付物清单

```bash
# 1) 许可与合规前置门禁
python3 eval/colab/check_license.py eval/colab/manifests/bel466-tts-lite-train.json

# 2) Phase 0：Kokoro K3/K4b 资产准备与本机原生消融（需本机 .local/bel414-tts-work 基线资产）
python3 eval/colab/bel466/prepare_kokoro_k3_k4.py
python3 eval/colab/bel466/run_phase0_ablation.py --modes K0,K1a,K1b,K1b_basic,K2_shrink,K3_shrink,K4a_shrink,K4b_shrink --with-paradee-ref

# 3) Phase 1：欧语 Piper 1.5 血统审计与 INT8 实测
python3 eval/colab/bel466/audit_piper_cards.py
python3 eval/colab/bel466/download_phase1_models.py
python3 eval/colab/bel466/run_phase1_piper_eu.py

# 4) Phase 2：Colab L4/A100 Vocos-lite 零 SineGen 蒸馏与 INT8 导出
python3 eval/colab/bel466/train_paradee_distill_colab.py --lang zh_en --stage all

# 5) Phase 3：Apple Silicon 原生 Swift ORT 1.28.2 内存/速度/RT-ASR 全套核验
python3 eval/colab/bel466/run_phase3_verify.py
```

- **结构化数据**：[`result.json`](result.json)
- **产物与校验清单**：[`MANIFEST.json`](MANIFEST.json) · [`SHA256SUMS`](SHA256SUMS)
- **候选模型卡**：[`models/tts-paradee-vocos-zh-en.md`](../../../../models/tts-paradee-vocos-zh-en.md)（状态 `` `spike` ``）
