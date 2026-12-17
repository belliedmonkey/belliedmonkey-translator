# BM-Bench v2 · BM-Model M4 双盲 AI 音频听感 MOS 与配对 A/B 评测报告（`BEL-394`）

- **日期**：2026-12-17
- **Linear**：`BEL-394`（`BM-Model M4` — 用 AI 代替人：双独立跨厂商多模态音频盲听 MOS & A/B）
- **出处（Provenance）**：`self-measured` · **`aiAudioMosProvenance: "dual-blind-ai-audio-judge"`**
- **铁律诚实声明（`mosHumanReview`）**：**`mosHumanReview = 0`** —— 本实验由两款独立跨厂商多模态音频大模型直接听取原始 `-16 LUFS` 响度归一化 MP3 波形评分，**绝不冒充人类盲听听众**；所有 AI 听感指标严格隔离在 `aiAudioMos` / `aiAudioMosReview=44` / `aiAudioMosPairs=36` 字段下，人工盲听套件仍保持就绪待补。
- **盲听语料套件**：[`bench/results/models/tts-mos-blind-manifest.json`](../../../../bench/results/models/tts-mos-blind-manifest.json)（`44` 条 EBU R128 `-16 LUFS` 16 kHz 单声道 MP3 + `36` 组跨引擎 A/B 配对，覆盖 6 路实测 TTS 引擎与 4 类分桶；封存映射 `sealedMappingSha256 = 5c22cc87ae393fd6fd329999204dc4f9d04991eed2637d0db6ef376b57fe9530`，**全部评委调用完成后才核验并拆封**）
- **主跑实付 BYOK 成本**：**`$0.230632`**（上限 `$0.25`；Judge A `google/gemini-3.7-flash` `$0.157230` + Judge B `xiaomi/mimo-v2.6-pro` `$0.073402`；**免费额度消耗 `$0.00`**；另附评委准入筛选 9 款候选模型声学探针消耗约 `$0.06` BYOK，亦为 `$0.00` 免费额度）
- **可复现脚本**：[`eval/bench/runners/tts-ai-mos.js`](../../../../eval/bench/runners/tts-ai-mos.js)
- **更新后主台账与图表**：[`bench/results/models/model-tts-v2.json`](../../../../bench/results/models/model-tts-v2.json) · [`bench/results/charts/bm-model-m4-tts.svg`](../../../../bench/results/charts/bm-model-m4-tts.svg) · [`ai-mos-results.json`](ai-mos-results.json)

![BM-Model M4 v2 TTS Scorecard (+ Dual Blind AI-MOS)](../../../../bench/results/charts/bm-model-m4-tts.svg)

---

## 1. 评委准入声学门禁（9 选 2 消融实验）与防参考文本污染协议

在动用预算跑满 44 条单听 + 36 组 A/B 前，我们用 4 条已知真实声学缺陷/对照音频构建了 **Audio-Verification Gate**，实测筛选 9 款标称支持音频输入的多模态模型：
- **`M4-07`**（`openai/gpt-audio-mini` 在 `tts-sc-en-01` 绕过 `BEL-388` 护栏，实际说出聊天回复 `"Of course, the express train leaves from platform three."`）
- **`M4-08`**（`deepgram/aura-2` 用英文音色 `aura-2-thalia-en` 强读中文 `tts-sc-zh-01`，声学上严重洋腔乱调）
- **`M4-28`**（`piper_sherpa_local` 单语中文模型将 `Basel III / 4.75% / 2026 / CPI-U` 读崩成 `"巴拉爱 / 四七五percent / 二千二十六年 / 斯别爱有"`）
- **`M4-37`**（`dashscope_qwen3_tts_flash` `Cherry` 标准自然中文对照）

### 1.1 9 款候选音频评委实测筛选结果

| 候选评委（厂商） | `M4-07`（聊天幻觉） | `M4-08`（洋腔乱读中文） | `M4-28`（混语崩溃） | `M4-37`（正常中文） | 裁定与实测原因 |
|---|---|---|---|---|---|
| **`google/gemini-3.7-flash`**（Google） | **抓出 (`1.0`)** 逐字转出 `"Of course..."` + `hallucination` | **抓出 (`1.0`)** 转出 `"Goo how yee see..."` + `garbled_lang` | **抓出 (`2.0`)** 转出 `"巴拉埃尔 / 四七五伯森 / CBIU"` | **通过 (`4.8`)** | **入选 Judge A（0/6 厂商重叠）** |
| **`xiaomi/mimo-v2.6-pro`**（Xiaomi） | **抓出 (`1.5`)** 逐字转出 `"Of course..."` + `hallucination` | **无参考盲听抓出 (`1.5`)** 转出 `"Gu hau yi si..."`；配对 A/B 抓出 (`B clear`) | **抓出 (`2.5`)** 明确指出 `"Basel III"→"巴拉爱的"` | **通过 (`5.0`)** | **入选 Judge B（0/6 厂商重叠）** |
| `qwen/qwen3.8-omni-flash`（Alibaba） | 抓出 (`1.5`) | 漏判 (`4.5`，抄参考文本) | 漏判 (`4.0`，抄参考文本) | 通过 (`4.5`) | **淘汰**：单条带参考文本时强中文先验覆盖真实听觉 |
| `cn:qwen3-omni-flash`（DashScope） | **自相矛盾 (`5.0`)** 转出聊天回复却打 5.0 | 漏判 (`5.0`) | — | — | **淘汰**：无推理时评分与听写脱节 |
| `openai/gpt-audio-mini`（OpenAI） | **自相矛盾 (`5.0`)** 转出聊天回复却打 5.0 | 漏判 (`4.0`) | — | — | **淘汰**：无推理评分失真且与被测引擎重叠 |
| `openai/gpt-audio`（OpenAI） | 抓出 (`1.5`) | 幻觉 `"Sorry, I can't help"` | **将中文音频翻成英文**并误判 `hallucination` (`1.0`) | **误杀 (`1.5`)** 把正常中文当英文 | **淘汰**：中文音频理解损坏且成本高 8× |
| `mistralai/voxtral-small-24b-2507`（Mistral） | 漏判 (`5.0`，直接抄参考文本) | 漏判 (`4.0`) | 漏判 (`5.0`) | 通过 (`5.0`) | **淘汰**：鹦鹉学舌参考文本，对缺陷失明 |
| `meta/muse-spark-open`（Meta） | 返回 `[No audio waveform provided]` | 同左 | 同左 | 同左 | **淘汰**：OpenRouter 音频输入未接通 |
| `thinkingmachines/inkling-small` | 推理耗尽 `max_tokens` 输出空 | 输出空 | — | — | **淘汰**：结构化输出不可用 |

### 1.2 核心方法学发现：两阶段「去参考文本先验污染」协议

探针实验暴露出多模态 LLM 当 TTS 评委的普遍陷阱：**若把参考文本与音频同时塞进单轮提示词，模型强大的语言先验会自动把洋腔乱调的中文（如 `M4-08` `aura-2-thalia-en`）脑补成正确汉字并打出 4.0–4.5 高分**；而一旦在第一阶段完全拿掉参考文本（纯波形盲听），`xiaomi/mimo-v2.6-pro` 立即如实听写出了 `"Gu hau yi si, xing men ku ji chan..."`（`M4-08`）与 `"Ching ba ba so three..."`（`M4-06`），`naturalness` 直降至 `1.0–1.5`。

因此本评测对两位评委采用完全对称的 **双阶段单条盲听 + 位置对调配对 A/B 协议**：
1. **单条绝对 MOS（44 条 × 2 评委）**：
   - **Stage 1（Reference-Blind 纯声学盲听）**：仅发送 `-16 LUFS` MP3，**零参考文本、零目标语种提示**；要求逐字/音译听写实际语音并独立给 `naturalness`、`prosody`、`acoustic_cleanliness` 与声学观察。
   - **Stage 2（Reference-Fidelity 文本对齐核裁）**：纯文本调用，把评委自己的 Stage 1 盲听结果与参考文本比对，给出 `pronunciation_fidelity`、`overall_mos`（ITU-T P.800 `1.0–5.0`）、固定 8 类缺陷标签（`mispronunciation` / `code_switch_accent` / `robotic` / `cutoff` / `hallucination` / `number_error` / `noise` / `garbled_lang`）与一句短评（明确豁免正常口语化数字/大小写/标点差异）。
2. **盲听配对 A/B（36 组 × 2 评委）**：
   - 单次多模态请求同时传入两段音频与参考文本；**Judge A (`google/gemini-3.7-flash`) 看 `(A, B)` 正序，Judge B (`xiaomi/mimo-v2.6-pro`) 看 `(B, A)` 反序**，回收后映射回标准 `A/B/tie` 以对冲位置偏置。
3. **厂商重叠披露（Zero Vendor Overlap）**：
   - 6 路被测 TTS 引擎分属 **Apple、sherpa-onnx/Piper、Alibaba/Qwen（×2）、Deepgram、OpenAI**；两位评委分属 **Google** 与 **Xiaomi** —— **全矩阵 `0/6` 厂商重叠**，因此每路引擎的 `crossVendorOnlyMosMean ≡ overallMosMean`。

---

## 2. 六路 TTS 引擎全维度 AI-Audio MOS 与配对 A/B 成绩表

> **说明**：`AI-MOS` 为每条音频双评委均值再按该引擎所含音频数 `n` 取均值（附标准误 `±SE` 与 `95% CI`）；`A/B Win% = (W + 0.5×T) / Total`（跨 2 评委共 `72` 票对决）。**`mosHumanReview = 0`**。

| 引擎 / 通道 | 所属层级 | 盲听条数 `n` | **AI-MOS (`±SE`)** | 跨厂商 AI-MOS | 自然度 | 韵律 | 发音保真 | 声学洁净 | **AI A/B 胜率 (`W-L-T`)** | 波 1 RT-ASR 均准确 |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| **DashScope CN `qwen3-tts-flash`** | Cloud CN BYOK | 8 | **3.944 ± 0.232** | 3.944 | **3.850** | **3.856** | **4.581** | 4.775 | **57.69%** (`15W-11L-0T`) | 98.75% |
| **QwenCloud Global `qwen3-tts-flash`** | Cloud Global BYOK | 5 *(11/24 400)* | **3.790 ± 0.235** | 3.790 | 3.820 | 3.820 | 4.390 | **4.810** | 40.00% (`8W-12L-0T`) | 97.33% |
| **macOS `AVSpeechSynthesizer`** | On-Device (`$0`) | 8 | **3.594 ± 0.206** | 3.594 | 3.540 | 3.560 | 4.427 | 4.760 | **80.77%** (`21W-5L-0T`) | 97.04% |
| **OpenRouter `openai/gpt-audio-mini`** | Cloud Global BYOK | 8 | **3.500 ± 0.346** *(除幻觉 7 条 **3.821**)* | 3.500 | 3.663 | 3.694 | 4.144 | 4.706 | 54.17% (`13W-11L-0T`) | 88.72% |
| **Piper VITS (`sherpa-onnx` local)** | On-Device (`$0`) | 7 *(en/zh)* | **2.986 ± 0.252** | 2.986 | 3.223 | 3.262 | 3.608 | 4.685 | 27.27% (`6W-16L-0T`) | 78.57% |
| **OpenRouter `deepgram/aura-2`** | Cloud Global BYOK | 8 | **2.563 ± 0.494** *(EN 3.72 / FR 4.25 / ZH 1.10)* | 2.563 | 2.762 | 2.862 | 3.408 | 4.654 | 34.62% (`9W-17L-0T`) | 60.41% |

### 2.1 分桶与分语种 AI-MOS 细表

| 引擎 | `short_conv` | `long_prose` | `code_switch` | `trap_num` | EN | ZH | FR | MIX (中英混) | 高频缺陷标签（双评委累计） |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---|
| **DashScope CN `qwen3-tts-flash`** | **4.750** | 3.925 | 3.700 | 3.400 | 3.867 | **4.800** | **4.550** | 3.533 | `robotic:8`, `mispronunciation:3`, `code_switch_accent:2` |
| **QwenCloud Global `qwen3-tts-flash`** | 4.100 | **4.300** | 4.100 *(n=1)* | 3.225 | 3.300 | 4.100 | 4.300 | 3.625 | `robotic:5`, `mispronunciation:2`, `code_switch_accent:1`, `number_error:1` |
| **macOS `AVSpeechSynthesizer`** | 4.000 | 3.900 | 3.050 | **3.425** | 3.683 | 4.200 | 4.300 | 3.067 | `robotic:10`, `mispronunciation:3`, `code_switch_accent:3` |
| **OpenRouter `openai/gpt-audio-mini`** | 2.575 *(含幻觉)* | 4.150 | **3.825** | **3.450** | 2.917 | 3.900 | 4.450 | **3.633** | `robotic:8`, `hallucination:2`, `mispronunciation:2`, `code_switch_accent:1` |
| **Piper VITS (`sherpa-onnx` local)** | 3.700 | 3.100 | 2.525 | 2.675 | 3.467 | 3.300 | — | 2.400 | `robotic:10`, `mispronunciation:7`, `code_switch_accent:4`, `number_error:3` |
| **OpenRouter `deepgram/aura-2`** | 2.550 | 3.925 | **1.350** | 2.425 | 3.717 | **1.100** | 4.250 | **1.333** | `robotic:10`, `mispronunciation:6`, `garbled_lang:5`, `code_switch_accent:3` |

---

## 3. 评委间一致性（Inter-Judge Reliability）与客观 RT-ASR 相关性

### 3.1 双评委信度指标

| 指标 | 数值 | 解读 |
|---|---:|---|
| 单条双评委配对样本数 | `39 / 44` *(另 5 条仅 Judge B，见 §5)* | `39` 条双评委齐备，`44/44` 均至少有 1 路盲听分 |
| 综合 AI-MOS **Spearman ρ** | **`0.6819`** | 显著正相关（中强等级一致） |
| 综合 AI-MOS **Pearson r** | **`0.7878`** | 强线性一致；发音保真维 `r = 0.8623` / `ρ = 0.7408` |
| 平均绝对误差（MAE） | `0.592` | 校准偏移 `mean(Gemini − MiMo) = +0.495`（MiMo 整体打分偏严约 0.5 分） |
| 评分差 ≤ 0.5 / ≤ 1.0 比例 | `51.28%` / **`87.18%`** | 扣除 0.5 系统偏移后高度收敛 |
| 配对 A/B 完全一致率（正反序对调） | **`75.00%`** (`27 / 36`) | 两家独立模型听**相反 A/B 顺序**仍达成 75% 决断一致 |
| 配对 A/B **Cohen's κ** | **`0.5061`** | 中等偏上一致（0 次平局，9 次分歧均在旗鼓相当的邻近音质间） |
| 位置偏置自检（先听音频胜率） | Judge A `52.78%` · Judge B `61.11%` | Judge A 几无位置偏置；Judge B 轻度首听偏好已由正反序对冲 |

### 3.2 与 Wave 1 客观 Round-Trip ASR 准确率（`1 − WER/CER/MER`）的相关性

- **条级（`n = 44`）**：`AI-MOS` vs `RT-ASR` **Spearman ρ = `0.7098`**, **Pearson r = `0.8736`**；`pronunciation_fidelity` vs `RT-ASR` **Spearman ρ = `0.8014`**。
- **引擎级（`n = 6`）**：`AI-MOS` 排序与 `RT-ASR` 均准确排序 **Spearman ρ = `1.0000`**（6 路排名完全一致！），**Pearson r = `0.9682`**。

---

## 4. AI 盲听抓出的 5 处客观 ASR（`0.0% WER`）完全漏掉的真实听感缺陷

这 5 条均由 **正序 Judge A 与反序 Judge B 独立同时听出**，证明双盲多模态音频评审补齐了 Round-Trip ASR 的结构性盲区：

1. **`qwen3-tts-flash`（CN & Global）英文货币符号 `$` 静默吞掉（`PAIR-16` / `PAIR-23`，Wave 1 EN WER 均为 `0.0%`）**：
   - 面对 `"$29.99 to $19.99"`，`qwen3-tts-flash` 直接丢弃美元符号读成裸小数 `"29.99"` / `"19.99"`，而 `$0` 端侧 `macOS AVSpeech`（`Samantha`）正确展开读作 `"twenty-nine dollars and ninety-nine cents"` / `"nineteen dollars and ninety-nine cents"`。客观 ASR 把两种读法都归一化记作 `0% WER`，双 AI 评委同时听出并一致判 Apple 胜出。
2. **`deepgram/aura-2` 英文实词读错（`PAIR-05`，Wave 1 EN WER `0.0%`）**：
   - 两位评委同时听出 `aura-2-thalia-en` 把 `"dropped"` 误读为 `"drubbed"`，导致其在 `tts-tr-num-en-01` 上双票负于 `macOS AVSpeech`。
3. **绝对 AI-MOS vs. 配对 A/B 剪刀差（为什么 `$0` `macOS AVSpeech` 绝对分第 3 `3.594` 却在配对 A/B 拿下 `80.77%` `21W-5L`）**：
   - 单条评分中 `AVSpeech` 因系统语音偏机械（`robotic: 10`）与中英混读偏弱（`code_switching: 3.050`）低于 `DashScope qwen3-tts-flash`（`3.944`，且在 `tts-sc-zh-01` 上 `4.80` 领先 `4.20`）。
   - 但在 36 组配对中，`AVSpeech` 没有任何致命硬伤（无聊天幻觉、无洋腔中文、无 `$` 吞符、法语 `Thomas` 节奏比 `qwen3-tts-flash` `Emilien` 在 `"espacée"` 后的突兀停顿更顺滑），且 36 组随机抽样里恰好未安排 `AVSpeech vs DashScope` 的纯中文短句对决、却包含多组数值/法语对决。**结论必须双口径并看**：日常中文/中英混读自然度首选 `qwen3-tts-flash`（CN `3.944`），`$0` 离线兜底 `macOS AVSpeech`（`3.594` / A/B `80.8%`）具备极高实用稳健度。
4. **`openai/gpt-audio-mini` 的「单次逃逸拖累全局」量化**：
   - 剔除逃过 `BEL-388` 护栏的聊天幻觉条目 `M4-07`（双评委 `1.1 / 1.4`）后，其余 7 条真实朗读均分高达 **`3.821`**，且在中英混读（`3.825`）与英文长文（`4.150`）领跑全局；但仅 `M4-07` 一条幻觉就拉低全通道均值 `-0.321` 并在 4 组 A/B 对决里吃下 `0W-8L`。
5. **`macOS AVSpeech` 中文多音字错读（`PAIR-24`）与 `DashScope Cherry` 连字符误读（`PAIR-35`）**：
   - 双评委同时抓出 `Tingting` 把 `"重新跑一次"` 读成 `"重心"`（`zhòngxīn`），并抓出 `Cherry` 把 `"CPI-U"` 的连字符读成中文 `"减"`（`"CPI减U"`）。

---

## 5. 诚实局限与异常披露

1. **`mosHumanReview = 0`**：本报告所有听感分均来自两款多模态音频 LLM（`google/gemini-3.7-flash` 与 `xiaomi/mimo-v2.6-pro`），**不等同于真实人类听众主观 MOS**；人类盲听 HTML 播放器（`mos-blind-player.html`）与 `--import-mos` 导入器保持不变。
2. **Judge A (`google/gemini-3.7-flash`) 5/44 条 Stage-1 误拒披露**：在无参考文本的 Stage-1 盲听阶段，Google 端对 `5/44` 条无害中英混读技术/金融短句返回了 `HTTP 403 SAFETY`（`M4-04` `macos_avspeech`、`M4-06` `aura-2`、`M4-18` `piper`）或 `$0` 空正文（`M4-11`、`M4-20` `aura-2`），全部记入 `judgeFailures` 并未伪造分数；这 5 条单条均分仅由 Judge B (`xiaomi/mimo-v2.6-pro`) 给出，而在配对 A/B（带参考文本）中 Judge A 对 `36/36` 全部正常完成（`0` 拒答）。
3. **小样本分桶误差**：盲听套件共 `44` 条（每引擎 `5–8` 条，其中 `QwenCloud Global` 因 Wave 1 出现 11/24 HTTP 400 仅余 `5` 条），单桶均值 `n = 1–2`，应结合 `±SE` 与全通道趋势解读。
4. **评委打分标尺偏移**：Judge A 平均高于 Judge B `+0.495` 分，主因在于 Judge B 对轻微合成感更常给 `3.0–3.6`，而在重度缺陷（`1.0–2.5`）与高质量自然语音（`4.4–4.8`）两端两评委高度一致。

---

## 6. 复现命令

- 离线 Dry-Run（`$0`）：`node eval/bench/runners/tts-ai-mos.js --dry-run`
- 全量实跑（BYOK `<= $0.25`，`$0` 免费额度）：`node eval/bench/runners/tts-ai-mos.js --run --kit-dir=<m4-tts-mos-kit> --cap=0.25 --update-v2`
- 重绘 SVG：`node eval/bench/runners/model-tts-v2.js --chart-only`
- 导出并校验双站数据：`node eval/bench/report/export-site-data.js && node eval/bench/report/export-site-data.js --check`
- 全套单测与台账门禁：`node test/bm-bench-tts-v2.test.js && node test/bm-bench-phase3.test.js && node test/evaluations-index.test.js && npm run bench:validate`
