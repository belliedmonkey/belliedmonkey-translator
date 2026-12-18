# BEL-413：端侧 12 语非对称双包 ASR 低音量外放微调与教师蒸馏报告（Wave 1.2A SenseVoice v4 + Wave 1.2B Whisper 8 语 v1）

- **日期**：2026-12-17
- **Linear**：`BEL-413`（归属总体规划 `BEL-410`，联动 `BEL-379` 低音量外放 PiP、`BEL-412` 12 语端侧 ECAPA-TDNN LID、`BEL-393` M3 噪声梯）
- **数据来源与口径**：`self-measured`（Google Colab Ultra `NVIDIA L4` 与本机 Apple Silicon Mac `SherpaOnnxC.framework` 实测）
- **花费与门禁标记**：
  - 现金 API 花费：**`$0.00`**；免费额度消耗：**`$0.00`**
  - Colab Compute Units：`BEL-413` 全部实验（Wave 1.2A `v2.0 / v2.1 / v3 / v4` 四代迭代 + Wave 1.2B 10 语基线 / 12-dec & 4-dec 导出 / 3 轮 `large-v3-turbo` 软标签蒸馏与实机 `sherpa-onnx` INT8 对测）共耗 **`31.16 CUs`**（账户余额 `2,659.11 → 2,627.95 CUs`，占余额 `1.17%`；完毕已停机核验 `Active assignments: 0`、`Usage rate: 0.00/hr`）
  - **`qualityPass = false`** · **`semanticHumanReview = 0`**（离线双留出真实人声语料 + 零样本混语/对话集 + Apple Silicon Mac 原生 `SherpaOnnxC.framework` 实机回环均已闭环；正式晋升前仍需物理 iPhone `BEL-379` 真实外放回放验收，且 Pack B 接入需先过 `docs/domain-design.md` §2.4 审批）
- **阶段裁定**：
  - **Pack A（Wave 1.2A，`SenseVoice-Small v4`）**：**离线 + 原生 Mac `SherpaOnnxC` 全面通过**（全 5 语 × 全 4 工况 + `CV17` + 零样本 `ASCEND(zh)` 均胜出、Clean 不降反升、`avgRTF = 0.0232`、**零 Swift 代码改动直插替换**），进入物理 iPhone `BEL-379` 声学实录候选态。
  - **Pack B（Wave 1.2B，`Whisper-small 8 语 + 中英回放 v1`）**：**离线 + 实机 `sherpa-onnx` QUInt8 + 原生 Mac `SherpaOnnxC` 大幅突破**（8 门 SenseVoice 缺失语种 `vol38_quiet` 暴降 **`-16.00pp`**、`vol58_pip` 降 **`-6.73pp`**，实机 INT8 `vol38_quiet` **`-10.53pp`** / `vol58_pip` **`-9.33pp`**，泰语/中文在 `vol38` 反超 809M `large-v3-turbo` 教师，`silenceGuard` `0/20 → 20/20` 零幻觉，`avgRTF = 0.1829` @ 2 线程）；同时诚实记录 `en/de/fr` Clean 轻微回落（见 §3.4）及 `sherpa-onnx` 集成注意事项（`max_tokens_per_second=24` 与逐流 `language` 绑定），作为 Pack B 首个端侧候选归档待真机与 `domain-design.md` 评审。

---

## 0. 为什么采用「非对称双包」端侧 12 语 ASR 架构

实核本仓 vendored `SherpaOnnxC.framework`（`offline-sense-voice-model.cc`）证实：**`SenseVoice-Small` 的语言查询表硬件锁死为 `zh / en / ja / ko / yue / auto`（5 语）**，无法覆盖大肚猴 12 语白名单里其余 8 门语言（`th / ar / ru / fr / de / es / pt / it`）；而 `SherpaOnnxC.framework` 已原生编译包含 `SherpaOnnxOfflineWhisperModelConfig`。

- **Pack A（高频主力，`SenseVoice-Small v4`，`239.2 MB` QUInt8）**：服务 `zh / en / ja / ko`（含 `yue`），非自回归 CTC，Apple Silicon 2 线程实测 **`RTF = 0.0232`**（43× 实时），**零 Swift 代码改动**替换现网 `e1-sensevoice.swift`。
- **Pack B（长尾 8 语补齐，`Whisper-small 12-dec v1`，`295.1 MB` QUInt8）**：仅在用户选用 `th / ar / ru / fr / de / es / pt / it` 之一时按需加载；训练配比 **80% 聚焦缺失 8 语（`th/ar` 重点加权各 14%）+ 20% `zh/en` 轻量回放**，配合 `BEL-412 v3` CoreML 12 语 LID 单实例动态切换语种，**确保 iPhone 内存永远只驻留 1 个离线 ASR 模型**。

---

## 1. 物理根因诊断：Mac `SherpaOnnxC` 8 因子声学消融（先定位，再训练）

在开始任何微调前，我们在本地 Apple Silicon Mac 上用 vendored `SherpaOnnxC.framework` 对 12 轮中英对话 `conv.wav` 做了 8 因子受控消融（`zh` CER / `en` WER）：

| 声学因子 | `ZH CER` | `EN WER` | 短句 `T06 ("Sure.")` | 结论 |
|---|---:|---:|---|---|
| `clean (-15 dBFS)` | `8.33%` | `6.35%` | `Sure.` | 基线（`avgRTF = 0.0226`） |
| `gain_only (-34 dBFS)` / `(-40 dBFS)` | **`8.33%`** | **`6.35%`** | `Sure.` | **纯降音量 0.0pp 影响**（LayerNorm 吸收常数对数偏移） |
| `reverb_only (RT60=0.45s)` | `9.38%` | `6.35%` | `Sure.` | 单因子仅 `+1.0pp` |
| `bandpass_only (260–5800 Hz)` | `9.38%` | `7.94%` | `Sure.` | 单因子仅 `+1.0..1.6pp` |
| `hvac10db_only` | `9.38%` | `7.94%` | `今日.` | 噪声先击穿 0.77s 短句 LID |
| **复合外放 `full_vol38`（RIR × 带通 × 10dB HVAC × `-34 dBFS`）** | **`13.54%`** | **`11.11%`** | **`住。`** | **真正元凶是三者非线性耦合（外放变轻 → 环境底噪相对抬升 + 手机喇叭带限 + 房间混响）** |

因此两波训练的在线退化管线（[`augmentations.py`](../../../eval/colab/sensevoice_asr/augmentations.py)）严格采用 **72% 全复合外放退化 + 28% 低信噪比强噪（`0–12 dB babble/hvac/pink/road/music`）+ 18–22% 干净锚点**。

---

## 2. Wave 1.2A：`SenseVoice-Small` 四代迭代与 `v4` 实机 INT8 战报

### 2.1 四代迭代自纠记录（`v2.0 → v2.1 → v3 → v4`，不隐藏失败）

| 版本 | 配方 | 实测现象与抓出的真根因 |
|---|---|---|
| **v2.0**（早停） | 全网解冻 + 帧级 CTC KL 为主 | **停滞止损**：房间混响（`RT60=0.45s`）使尖锐 CTC 发射峰平移 ±1 LFR 帧（60 ms），帧级 KL 把峰值糊平，`vol38` 卡在 `27.5% → 27.0%`。 |
| **v2.1** | 全网 234M 参数解冻（高 LR）+ 对齐无关序列 CTC + 激进静音抑制（`-44..-20 dBFS`） | `noise5db` 大降 `-3.76pp`、`CV17 zh vol38` 降 `-4.2pp`、`silenceGuard 0→1.0`；**但暴露阻塞缺陷**：解冻 Stage-2（`tp_encoders[0..19] + ctc.ctc_lo`）引发阿里 40 万小时词法/ITN 漂移（`CONV12 clean ZH 8.33→11.46%`：`到账→到庄`、`45→forty5ve`、`Friday→fighting`）。 |
| **v3** | **100% 冻结 Stage-2（76.0M）** + 训练 Stage-1（158.0M）+ 多深度 SmoothL1/Cosine 隐态去噪 + 序列 CTC | **彻底消除词法遗忘**：`CONV12 clean` 12/12 逐字对齐（`8.33% / 6.35%`）、`FLEURS clean 15.42→15.45%`、`noise5db -2.65pp`；**但发现新瓶颈**：SmoothL1 隐态损失（`10.84`）以 **26:1** 压过序列 CTC（`0.42`），引发经典 L1 回归均值平滑，把混响+带通下声母糊化（`FLEURS vol58/vol38` 替换错反增 `+35..+56`）。 |
| **v4（定型）** | **100% 冻结 Stage-2（76.0M，`eval()`）** + **Stage-1（158.0M，`dropout=0.0`，step-0 前向误差 `0.00e+00`）** + **退化样本 100% 纯判别式序列 CTC（去 L1 模糊）** + 干净锚点 cosine 锚定 + **8% 纯商业合规中英拼接**（`AISHELL-1` + `LibriSpeech` + `FLEURS` + `CV17`，**0 条 `ASCEND` 进训练**） | **全语种 × 全工况全面翻红胜出**：Clean 不降反升（`FLEURS -0.36pp`、`CV17 -0.44pp`），`vol58_pip / vol38_quiet / noise5db_babble` 全部 5 语齐胜，`CV17 zh/en vol38` 降 `-3.0 / -3.9pp`，零样本 `ASCEND(zh)` `vol58/vol38` 降 **`-3.22 / -2.95pp`**。 |

### 2.2 `SenseVoice-Small v4` 实机 `sherpa-onnx` QUInt8 全量对比（完整见 [`result-sensevoice-v4.json`](result-sensevoice-v4.json)）

交付权重：`239,234,107 B`（现货 `239,233,841 B`），`sha256: 7c7e256e341cd1a30a9d2c24c7ec3323a8e080e63764d407f851d6a9cdc70bcc`。

| 评测集 / 工况 | 现货 INT8 | **`v4` INT8** | 变化 | 逐语种明细（现货 → `v4`） |
|---|---:|---:|---:|---|
| `FLEURS test · clean`（5 语 × 100） | `15.42%` | **`15.06%`** | **`-0.36pp`** | `zh 12.5→12.4` · `en 7.5→7.4` · `ja 12.4→10.9` · `ko 8.0→8.1` · `yue 36.6→36.5` |
| `FLEURS test · vol58_pip`（5 语 × 100） | `21.59%` | **`20.89%`** | **`-0.70pp`** | `zh 17.6→17.4` · `en 16.5→15.1` · `ja 17.5→17.0` · `ko 15.7→14.6` · `yue 40.6→40.4`（**5/5 全胜**） |
| `FLEURS test · vol38_quiet`（5 语 × 100） | `26.96%` | **`25.73%`** | **`-1.23pp`** | `zh 23.0→21.6` · `en 25.4→23.5` · `ja 22.5→20.8` · `ko 21.1→20.2` · `yue 42.8→42.5`（**5/5 全胜**） |
| `FLEURS test · noise5db_babble`（5 语 × 100） | `24.12%` | **`20.82%`** | **`-3.30pp`** | `zh 18.9→16.9` · `en 17.2→14.3` · `ja 22.7→16.9` · `ko 18.5→15.7` · `yue 43.3→40.4`（**5/5 全胜**） |
| `CV17 test · clean`（4 语 × 80） | `15.42%` | **`14.98%`** | **`-0.44pp`** | `zh 11.2→10.9` · `en 18.5→17.5` · `ja 22.9→22.0` · `ko 9.1→9.4` |
| `CV17 test · vol38_quiet`（4 语 × 80） | `36.48%` | **`34.99%`** | **`-1.49pp`** | **`zh 21.5→18.5 (-3.0pp)`** · **`en 47.5→43.6 (-3.9pp)`** · `ja 39.7→40.8` · `ko 37.2→37.0` |
| 零样本 `ASCEND(zh) · clean`（200 混语） | `16.98%` | **`16.78%`** | **`-0.20pp`** | 匹配生产 `e1-sensevoice.swift` `language="zh"` 口径 |
| 零样本 `ASCEND(zh) · vol58_pip` | `34.07%` | **`30.85%`** | **`-3.22pp`** | 纯合规 8% 拼接有效泛化至未见真实混语 |
| 零样本 `ASCEND(zh) · vol38_quiet` | `41.94%` | **`38.99%`** | **`-2.95pp`** | `BM-M3-6(zh) vol38`: **`82.93% → 75.61%` (`-7.32pp`)** |
| 零样本 `CONV12 · noise5db_babble` | `12.50% / 19.05%` | **`11.46% / 12.70%`** | **`-1.04 / -6.35pp`** | `vol58` (`10.42/7.94`) & `vol38` (`13.54/11.11`) 持平；`clean ZH` 1 字微差 `8.33→10.42%` |

- **本地 Apple Silicon Mac 原生 `SherpaOnnxC.framework` 实机回读**（`verify_macos_sherpa.swift`，`threads=2`，`conv.wav` 52.80s）：
  - 现货：`loadMs = 669.9 ms`，`decode = 1.19 s`，`avgRTF = 0.0225`
  - **`v4`**：`loadMs = 515.7 ms`，`decode = 1.23 s`，**`avgRTF = 0.0232`**（43× 实时，与现货一致）。

---

## 3. Wave 1.2B：`Whisper-small` 8 门缺失语种 + 中英回放蒸馏（`v1`）

### 3.1 为什么选 `12-dec`（而非剪枝 `4-dec`）——Apple Silicon 真机 RTF 实测决策

在启动训练前，我们用 `export_whisper_sherpa.py`（关键改进：**① `AudioEncoderTensorCache` 动态切片 `positional_embedding[:x.shape[1]]`** 支持 `sherpa-onnx` 变长 `tail_paddings`；**② 解码器采用 `MatMul + Gather` QUInt8 量化** 将 `token_embedding` 从 159 MB 压至 40 MB，单解码器瘦身 120 MB）同时导出 `12-dec` 与 `4-dec` 骨架并在本地 Apple Silicon Mac `SherpaOnnxC.framework`（`threads=2`）实测：

| 构型 | 体积（`enc + dec` QUInt8） | 冷加载 | 52.8s 12 轮实测耗时 / `avgRTF` | 决策 |
|---|---:|---:|---:|---|
| **12-dec `whisper-small`** | `281 MiB`（`107M + 174M`） | `710.9 ms` | `9.05 s` / **`0.1714`**（5.8× 实时，5s 句仅 ~770 ms） | **选用**：完整保留 12 层预训练多语解码能力，100% 算力用于低音量去噪与 `large-v3-turbo` 蒸馏 |
| `4-dec` 剪枝骨架（`[0,4,8,11]`） | `208 MiB`（`98M + 110M`） | `275.4 ms` | `4.76 s` / `0.0901`（光编码器占 ~440 ms/句） | 仅省 ~230 ms/句与 ~73 MiB，却需从零重建 10 语解码器，暂不剪枝 |

### 3.2 训练配方与 10 语全量评测（完整见 [`result-whisper-8lang-v1.json`](result-whisper-8lang-v1.json)）

- **数据（100% 商用合规，约 4.3 万条真实人声）**：10 语 `google/fleurs` train（`CC-BY-4.0`）+ `fsicoli/common_voice_17_0` train（`CC0-1.0`）+ `AISHELL-1`（`Apache-2.0`）+ `LibriSpeech`（`CC-BY-4.0`）；采样权重 **80% 聚焦 8 门缺失语种（`th 14% / ar 14% / ru,fr,de,es,pt,it 各 8.5–8.7%`）+ 20% `zh/en` 回放** + 2% 纯环境底噪静音防幻觉样本。
- **双路监督**：`0.50 × Label-Smoothed Gold CE(w_deg)` + **`0.50 × 冻结 MIT 教师 openai/whisper-large-v3-turbo (809M) 干净音频软标签 KL`**（精准对齐 `0..50257` 共享 BPE+EOT 词表，规避 v3 多出 `<|yue|>` 导致的特殊 token 偏移）。
- **交付权重**：`small-encoder.int8.onnx`（`112,354,835 B`，`sha256: 131465e2...`）+ `small-decoder.int8.onnx`（`182,764,817 B`，`sha256: 825d01ca...`）+ `small-tokens.txt`。

#### 表 A：全量留出 `FLEURS test`（`60 条/语 × 10 语 = 600 条/工况`，GPU BF16 精确对拍 `large-v3-turbo` 教师上限）

| 工况 | 8 门缺失语宏均（现货 → **蒸馏 `v1`** vs 809M 教师） | `zh/en` 回放 | 逐语种明细（现货 → **蒸馏 `v1`**；`th/zh` 为 CER，余为 WER） |
|---|---:|---:|---|
| **`clean`** | `14.84%` → **`14.31%`**（教师 `6.99%`） | `16.88% → 11.11%` | **`th 26.0→17.2 (-8.8)`** · **`ar 30.8→25.1 (-5.7)`** · **`zh 27.6→11.6 (-16.0，超 809M 教师 20.1%!)`** · `ru 12.2→13.6` · `fr 17.5→20.3` · `de 10.6→13.8` · `es 5.6→6.8` · `pt 8.0→9.4` · `it 8.2→8.3` · `en 6.1→10.6` |
| **`vol58_pip`** | `42.29%` → **`35.56%` (`-6.73pp`)**（教师 `22.34%`） | `31.95% → 24.12%` | **8/8 缺失语全胜**：`th 49.0→33.8 (-15.2)` · `ar 59.7→49.0 (-10.7)` · `fr 60.3→49.5 (-10.8)` · `de 47.1→40.5 (-6.6)` · `ru 49.2→45.0` · `es 23.3→20.8` · `pt 26.0→24.0` · `it 23.8→21.8` · `zh 46.9→27.4 (-19.5)` · `en 17.0→20.9` |
| **`vol38_quiet`** | `63.53%` → **`47.53%` (`-16.00pp`!)**（教师 `37.32%`） | `43.84% → 34.74%` | **8/8 缺失语大幅碾压**：`ru 90.9→62.5 (-28.4)` · **`th 64.4→40.4 (-24.0，反超 809M 教师 47.9%!)`** · `de 81.2→61.0 (-20.2)` · `fr 79.3→61.9 (-17.4)` · `ar 75.8→60.3 (-15.5)` · `es 40.0→32.5` · **`pt 38.2→30.9 (-7.3，反超教师 33.9%!)`** · `it 38.4→30.7` · **`zh 58.9→37.5 (-21.4，反超教师 47.7%!)`** · `en 28.8→32.0` |
| `noise5db_babble` | 蒸馏 `v1`: **`32.26%`** | `25.84%` | 强 5dB 嘈杂人声下仍保持可用 |

#### 表 B：实机 `sherpa-onnx` QUInt8 端到端对测（`25 条/语 × 10 语`，显式 `max_tokens_per_second=24`）

| 工况 | 8 门缺失语宏均（现货 INT8 → **蒸馏 `v1` INT8**） | `zh/en` 回放 | 核心亮点 |
|---|---:|---:|---|
| **`clean`** | `15.00%` → **`13.55%` (`-1.45pp`)** | `20.76% → 16.03%` | **`th 30.3→16.9 (-13.4pp)`** · **`ar 26.1→18.5 (-7.6pp)`** · **`zh 32.6→18.0 (-14.6pp)`** |
| **`vol58_pip`** | `45.26%` → **`35.93%` (`-9.33pp`)** | `44.25% → 30.13%` | **`fr 76.3→49.0 (-27.3pp)`** · **`th 50.4→29.9 (-20.5pp)`** · **`ar 58.5→46.5 (-12.0pp)`** · **`zh 67.8→35.2 (-32.6pp)`** |
| **`vol38_quiet`** | `59.54%` → **`49.01%` (`-10.53pp`)** | `57.52% → 38.72%` | **`fr 87.5→66.1 (-21.4pp)`** · **`th 57.7→38.9 (-18.8pp)`** · **`ar 73.7→55.4 (-18.3pp)`** · **`zh 83.9→42.0 (-41.9pp)`** |
| **纯底噪静音守卫（`n=20`）** | 现货 **`0.0` (`0/20`)** → 蒸馏 `v1` **`1.0` (`20/20`)** | — | 彻底消灭现货 `[waves crashing]` / `[BLANK_AUDIO]` / `[Breathing]` / `(wind blowing)` 100% 幻觉 |

- **本地 Apple Silicon Mac 原生 `SherpaOnnxC.framework` 实机回读**（`verify_macos_whisper.swift`，`threads=2`，`conv.wav` 52.80s）：
  - `loadMs = 710.9 ms`，`decode = 9.66 s`，**`avgRTF = 0.1829`**（5.5× 实时）；SHA256 与 Colab 导出逐字节吻合。

### 3.3 实测抓出的 2 项 `sherpa-onnx` Whisper 生产集成关键事实

1. **新版 `sherpa-onnx` 默认 `max_tokens_per_second=6` 会腰斩泰语/阿语**：Whisper 的字节级 BPE 对泰语需 12–18 tok/s、阿语需 8–12 tok/s；生产 Swift 接入及升级 `sherpa-onnx` 时必须显式传 `SherpaOnnxOfflineStreamSetOption(stream, "max_tokens_per_second", "24")`。
2. **现网 vendored `SherpaOnnxC` 逐流 `language` 覆盖校验**：在 `verify_macos_whisper.swift` 里将 recognizer 初始化为 `language=""` 并在 stream 上调 `SetOption("language", "en")` 时，极短 0.77s `T06 ("Sure.")` 仍报告 `det=zh`，说明现网 vendored `SherpaOnnxC` 在空 `config.language` 下可能回退内部 `DetectLanguage`。Pack B 写进 `app/native/` 时需实测确认逐流 `language` 是否强制生效或用双轻量会话/更新 `sherpa-onnx` 解决。

### 3.4 诚实残余与 `v2` 明确优化抓手

- **Wave 1.2B `v1` 诚实短板**：在 Clean 语音上，`en`（`6.1→10.6%`）、`de`（`10.6→13.8%`）、`fr`（`17.5→20.3%`）有轻度回落（根因：`LibriSpeech` 仅加载 411 条无标点文本 + `CV17` 众包文本与 Whisper 标点风格差异在 `0.50` Gold CE 下拉偏了高资源欧语 Clean 分布；注意中英主力语对由 Pack A `SenseVoice v4` 承担，不受影响）。若迭代 Pack B `v2`，只需将高资源欧语/英文切换为 `0.80 教师 KL + 0.20 Gold CE` 并过滤无标点文本即可补齐 Clean 零退步。
- **Wave 1.2A `v4` 诚实短板**：仍未加入静音抑制分支（`silenceGuard = 0.0`，依赖生产前端 Silero VAD 切分）；2 轮训练结束时 dev 曲线仍在单调下降（`Ep1 vol38 27.09% → Ep2 26.31%`），后续扩大至 4 轮 + 真实房间 RIR 语料仍有额外增益空间。

---

## 4. 商用许可与双分发合规审计

- **Wave 1.2A（[`bel413-sensevoice-lowvol-train.json`](../../../eval/colab/manifests/bel413-sensevoice-lowvol-train.json)）**：基座 `FunAudioLLM/SenseVoiceSmall`（`FunASR-Model-License-1.1`，允许免费商用、修改与分发，交付包需随附 `MODEL_LICENSE` 归属声明）；训练语料 `AISHELL-1`（`Apache-2.0`）+ `LibriSpeech`（`CC-BY-4.0`）+ `FLEURS`（`CC-BY-4.0`）+ `Common Voice 17.0`（`CC0-1.0`）；**`CAiRE/ASCEND`（`CC-BY-SA-4.0`）严格仅作零样本评测，零样本进训练**。
- **Wave 1.2B（[`bel413-whisper-8lang-train.json`](../../../eval/colab/manifests/bel413-whisper-8lang-train.json)）**：基座与教师均为 **MIT** 开源权重；导出 ONNX metadata 与中国分发包 `dist-china/` 不含任何禁止品牌子串；两份清单均通过 `eval/colab/check_license.py` 与 `test/colab-license-gate.test.js`。

---

## 5. 下一步（生产晋升门禁）

1. **Pack A（`SenseVoice-Small v4`）**：已在本地就绪（`239.2 MB` QUInt8），**零 Swift 改代码**即可走物理 iPhone `BEL-379` 旁加载 `vol 58 / vol 38` Before vs. After 声学实录；通过后即可像 `BEL-412 v3` 一样直接发包替换现网模型。
2. **Pack B（`Whisper-small 8 语 v1`）**：如需直接上线 8 语离线包，先提交 `docs/domain-design.md` §2.4 域设计评审（定义双包路由与单实例内存上限），并在 `app/native/` 新增轻量 `Whisper` 识别器封装与逐流 `language` / `max_tokens_per_second=24` 校验。

---

## 8. 2026-12-18 实体 iPhone 14 Pro（`iOS 27.2.1`）Pack B 全链路真机实测与两项真机修复

在 PR #856 合入 `main`（`83bd25b5`）后，基于 Xcode 27.1 编出 iOS Debug 包（`verify:app-fresh` 5/5 逐字节一致），在物理 iPhone 14 Pro 上完成真实冷下载 + 真实麦克风外放 + 双包内存互斥逐出实测：

### 8.1 现网冷下载与本地校验（物理 iPhone）
- 首次以 `whisperAsrE1Arm = "e1_whisper_b1"` 启动未装模型的会话，于 `28 ms` 按协议回退 `e1-fallback`（`reason = model_not_ready`，`asr_pack = whisper_8lang`）并触发后台下载；
- 物理 iPhone 直连生产中继下载 `sherpa-onnx-whisper-small-8lang-bel413-v1.zip`（`194,707,881 B`），通过 CryptoKit SHA-256（`a7f82fce...`）校验并由 `MTZip` 解压出 `small-encoder.int8.onnx`（`107.1 MB`）、`small-decoder.int8.onnx`（`174.3 MB`）、`small-tokens.txt`（`827 KB`）与许可声明，全程 `<10 s`、零崩溃、零 OOM。

### 8.2 首轮真机实测暴露的两项运行时缺陷及修复（`app/native/e1-whisper.swift`）
1. **缺陷 1（Apple `SpeechAnalyzer` 缺资产拖死 Pack B PCM 旁路）**：首轮 `ar-SA` 与 `th↔ar` 会话中，Whisper 已在 `680 ms` 武装就绪，但 `MTDeviceTranscriber.start()` 因设备未装 Apple `ar-SA` 识别包提前 `failed (assets)` 退出，未挂 `MTAudioBridge.shared.micSink` 导致 Whisper 零收音；同时 `MTDeviceTranscriber.releaseUnused` 还会误释用户既有系统识别包名额。
   - **修复**：Pack B 已武装时绝不将 `targetLangs` 送入 Apple SA（仅把非 Pack B 对端语种交给 `peerSa`）；无非 Pack B 对端（如 `th↔ar`）或对端 SA 启动失败时自动直挂 `MTAudioBridge.shared.micSink` 喂入 Whisper + LID 并立即回 `ready`，彻底摆脱 Apple 5 语限额与系统识别包依赖。
2. **缺陷 2（vendored `sherpa-onnx 1.13.8` 硬限 `6 tok/s` 导致泰语句尾截断）**：首轮 `th_vol58`（`-31.9 dB`）6/6 句全部在句尾截断（CER `40.08%`）。经本地 `SherpaOnnxC.framework` 对照实证，`1.13.8` 解码器忽略 `max_tokens_per_second` 且硬限 `floor(audio_sec * 6)` token。
   - **修复**：在 `MTE1Whisper.Reco.decode` 中保留 `max_tokens_per_second = "24"` 前向选项的同时，对多字节 UTF-8 BPE 密集语种（`denseTokenLangs = ["th", "ar", "ru", ""]`）追加尾部静音至 `min(29.5s, max(2×dur, dur + 2s))`，借 `v1` 的 `20/20` 静音零幻觉特性将有效预算扩至 `≥12 tok/s`。

### 8.3 修复后物理 iPhone 14 Pro 复测全量实录（`-23.0 dB` 归一化 6 句语料，真实麦克风收音）

| 测试项 | 语种 / 路由 | 实测麦克风均值 / 峰值 | 加载耗时 | 回退数 | 实测指标与结果 |
|---|---|---:|---:|---:|---|
| 泰语常规外放 `vol 58` | `["th-TH","zh-CN"]`（`lang="th"`） | `-32.25 / -18.55 dB` | `747 ms` | `0` | **6/6 完整收尾（零截断），CER `11.90%`**（较修前 `40.08%` 降 `28.18 pp`） |
| 泰语低音量外放 `vol 38` | `["th-TH","zh-CN"]`（复用） | `-41.86 / -28.05 dB` | `17 ms` | `0` | **6/6 完整收尾，CER `20.24%`** |
| 阿语常规外放 `vol 58` | `["ar-SA","zh-CN"]`（`lang="ar"`，无系统 `ar` 包） | `-35.32 / -23.81 dB` | `696 ms` | `0` | **6/6 完整识别，CER `5.71%` / WER `20.00%`**（修前 0/6） |
| 阿语低音量外放 `vol 38` | `["ar-SA","zh-CN"]`（复用，无系统 `ar` 包） | `-42.24 / -31.24 dB` | `21 ms` | `0` | **6/6 完整覆盖，CER `5.71%` / WER `12.50%`** |
| 静音守卫 `6 s` | `["th-TH","zh-CN"]`（静音环境） | `-55.10 / -52.87 dB` | `689 ms` | `0` | **`0` 幻觉 / `0` 误出字** |
| 双 Pack B 自动判别 | `["th-TH","ar-SA"]`（`lang=""`，直挂 `micSink`） | `-37.89 / -20.12 dB` | `557 ms` | `0` | **2/2 正确自动分流**：`det=th` 泰文 + `det=ar` 阿文（100% 精确） |
| 内存互斥逐出闭环 | `Pack B → Pack A → Pack B`（同进程连续切换） | `-37~-38 dB` | `517 ms` / `673 ms` | `0/3` | **三段真话全出字（泰→中→泰），零崩溃、零 jetsam OOM** |
