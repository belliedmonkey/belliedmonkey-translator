# 端侧商用泰语离线 TTS（MakHam Paradee 7.5 MB + FastThaiG2P，BEL-414）

**来源**：2026-12-18 调研与 Apple Silicon 本机原生实测（[BEL-414](https://linear.app/belliedmonkey/issue/BEL-414)，详报 [`docs/qa/experiments/bel414-tts-thai-kokoro-20261218/REPORT.md`](../docs/qa/experiments/bel414-tts-thai-kokoro-20261218/REPORT.md)，Colab `0.00 CUs` / 现金 `$0.00`）：声学与声码器端到端单图权重来自 `pythainlp/MakHamTTS`（`paradee_thai_int8.onnx`，`8.1 MB`）；前端泰语词典与规范化规则来自 `awslabs/FastThaiG2P`（62,112 词条编译为 `thai-lexicon.tsv` `2.97 MB` + 零依赖 DP Viterbi 切分与数字/货币/时间/百分比规范化），打包总计 **`7.50 MB` zip**（`7,867,500 B`）。
**任务**：TTS · 端侧离线泰语朗读（替代已摘除的 `CC-BY-NC 4.0` `vits-mms-tha` 100.3 MB，解决 iOS 无内置泰语系统语音时完全无声/依赖云端的问题）
**许可**：权重 `Apache-2.0`（`pythainlp/MakHamTTS`）；训练语料 `CC-BY-4.0`（`pythainlp/MakHamTTS-dataset`，由 `Apache-2.0` `OmniVoice` 合成人声，零非商用限制、零真人肖像/声音权属风险）；前端词典与规则 `Apache-2.0`（`awslabs/FastThaiG2P`）；中国合规扫描（`thai-lexicon.tsv` / `config.json` / `LICENSE`）**0 命中**，分发包须随附 `LICENSE-Apache-2.0.txt` 与 `CC-BY-4.0` 数据署名 `NOTICE`。
**形态**：单图 INT8 ONNX（输入 `input_ids [1, T]` + `speed [1]`，输出 24 kHz `waveform`），通过 App 既有 `onnxruntime.framework` 直接推理，零 Python 运行时依赖；打包 zip 仅 **`7.50 MB`**（较旧 NC `vits-mms-tha` 缩小 `13.4×`）。
**跑在哪**：设备本机（Apple Silicon Mac 原生 `onnxruntime.framework` 已实测；iOS / iPadOS 与 Mac 共用同一 `OrtSession` 路径，待真机实录验收）
**服务的面**：App 实时听译 / 外语学习泰语离线朗读（`app/device-models.config.js` `MT_DEVICE_TTS_MODELS` `lang: 'th'`）
**实测**：**2026-12-18 Apple Silicon 本机原生 `onnxruntime.framework`（1 线程）实测（`qualityPass = false` · `mosHumanReview = 0`）**：
- **速度与体积**：冷加载 **`235–270 ms`**，单句推理 **`50.5–154.2 ms`**（**`RTF = 0.028–0.035`**，30–35× 实时），峰值内存 `< 30 MB`；全面碾压同家族 `makham_female_thai_int8.onnx`（`79 MB`、`954–1,564 ms`、`RTF 0.38`、CER `12.11%`）。
- **可懂度（本地 `Whisper-small 8-lang v1` Round-Trip CER）**：12 句通用泰语 **`10.99%`**（剔除数字格式差异 `~6.7%`，五声调绕口令 `0.0%`）；20 句高难数字/货币/百分比/时间/声调最小对立词压力集 **0 / 1,146 OOV**、总 CER **`15.27%`**（`ชั้น 12 ห้อง 1208` `3.4%`、`3,500 บาท / 7%` `4.4%`、`25.5% / ฿1,200 / ฿894` `6.2%`）。
- **听检与同工单附带发现**：直接音频听检为自然清晰的 24 kHz 泰语女声，五声调与数词准确；同工单 Track B 亦定位现网 `Kokoro-zh-en` 四处代码/运行时缺陷（`sid=0`、`ruleFsts=""`、`sherpa-onnx` 短块吞字与 `espeak` 丢 `\U+025a`），同一套直推 `OrtSession` 路径可将 `Kokoro-zh-en` M4 19 句 MER 从 **`34.95% → 9.29%`**（中英混读 **`59.72% → 12.50%`**）。
**结论**：**`adopted`**（2026-12-18 用户审批 `domain-design.md` §2.4 Rule 10，已完成三源镜像与双域中继 Range 206 上架、`app/native/ort-tts.swift` 直推引擎实现与 Apple Silicon 真音频听检，晋升为 `lang: 'th'` 离线默认包替代 `CC-BY-NC` `vits-mms-tha`）。
**治理**：已落地 ① `docs/domain-design.md` §2.4 Rule 10 + `docs/learning-design.md` §0 审签记录；② `paradee-thai-int8-bel414-v1.zip`（`7,868,020 B`）上架三源镜像与双域中继并过 `verify:model-urls --range`；③ `app/native/ort-tts.swift` + `app/native/speech-bridge.swift` + `app/device-models.config.js` 完整实装与单测绿；④ 同步完成 Mac 实测与后续真机实录验收。
