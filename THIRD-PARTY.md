# 第三方组件与许可（THIRD-PARTY）

本文件登记**随产品分发**的第三方组件及其许可。产品本体的许可见根 [`LICENSE`](LICENSE)：本分支为 GPL-3.0-or-later（唯一现行源码主轨）。原 MIT orphan 轨已于 2026-11 关闭，仅存历史。第三方组件不随产品本体换牌。

三处纪律：

1. **模型不打进 App 包**，运行期从我们的中继下载并按 sha256 校验（`app/device-models.config.js` 是唯一清单；
   真实托管地址只在服务端与 `deploy/` 里）。所以这里的"分发"指的是**我们托管它们**。
2. **换一个模型/库的版本或来源，必须同时更新本文件** —— 与 `build/perf-ledger.config.js` 一样，
   它是"这东西哪来的"的唯一答案。
3. 许可不明的组件不许用（例如 CC-BY-NC 的 `vits-mms-tha` 已于 2026-10-04 撤下，见下）。

## 端上模型（App，运行期下载）

| 组件 | 用途 | 许可 | 来源 |
|---|---|---|---|
| **SpeechBrain ECAPA VoxLingua107**（`speechbrain-ecapa-voxlingua107.zip`） | 语种识别（LID，§9.6.1.3 默认引擎） | **Apache-2.0** | 模型 `speechbrain/lang-id-voxlingua107-ecapa`；CoreML 版 `aufklarer/SpeechBrain-ECAPA-VoxLingua107-21M-CoreML`。**训练集 VoxLingua107 是 CC-BY-4.0**（数据集仅用于训练，不再随本产品分发） |
| **OpenAI Whisper tiny**（`sherpa-onnx-whisper-tiny.zip`） | 语种识别（LID，开发开关 `lidEngine='whisper'` 时才下载） | **MIT** | 模型 `openai/whisper`；ONNX 版 `csukuangfj/sherpa-onnx-whisper-tiny` |
| **Silero VAD**（`silero_vad.onnx`） | 判"这段是不是人在说话"，只把话音喂给 LID | **MIT** | `snakers4/silero-vad` |
| **Pokka Mini**（`pokka-mini-web-bel505-v1.zip` + 日语按需 `pokka-ja-ucd-bsd3-bel505-v1.ucd`） | 默认 11 语离线朗读（纯 Rust CPU+AMX，零 Metal） | **Apache-2.0**（模型与运行时）/ **BSD-3-Clause**（可选日语词典 `ja.ucd`） | `bgub/pokka`（`pokka-core`） |
| **MakHam Paradee-Thai**（`paradee-thai-int8-bel414-v1.zip`） | 泰语离线朗读（纯 ONNX Runtime 直推） | **Apache-2.0**（权重与 FastThaiG2P 词典；训练集署名 CC-BY-4.0） | MakHam Paradee INT8 |
| **Kokoro-82M K4b**（`kokoro-zh-en-k4b-bel471-v1.zip`） | 中英双语离线朗读一键回退包（纯 ONNX Runtime + 零堆 mmap `BML1` 词典） | **Apache-2.0** | `hexgrad/Kokoro-82M` |
| **Qwen3-TTS 0.6B**（`qwen3-tts-06b-8bit-bel471-v1.zip`） | Mac 旗舰离线朗读（仅 Apple Silicon ≥16 GB Mac 独立插件 `MTQwen3TTS.bundle`） | **Apache-2.0** | `Qwen/Qwen3-TTS`（8-bit MLX） |
| ~~**VITS MMS-tha**（`vits-mms-tha.zip`）~~ | ~~泰语朗读~~ | ~~**CC-BY-NC-4.0**~~ | **2026-10-04 已撤下**：非商用许可不适合作为正式默认包，行已在 `bt_model_sources` 置 `active=false`、中国版回落到系统语音。已由 Apache-2.0 Paradee-Thai 替代 |

## 端上运行时（App）

| 组件 | 用途 | 许可 | 来源 |
|---|---|---|---|
| **sherpa-onnx** | 离线 ASR / VAD / 降噪 / 声纹嵌入 / 可选 SLID 的推理封装（不用于 TTS） | **Apache-2.0** | `k2-fsa/sherpa-onnx`（本地 SwiftPM 包；零 GPL 合规构建**必须**以 `-DSHERPA_ONNX_ENABLE_TTS=OFF` 编译，彻底排除 `espeak-ng` 与 `ucd-tools`，见 `scripts/build-sherpa-no-espeak.sh`） |
| **PokkaCore** | 默认 11 语纯 Rust CPU+AMX 流式离线 TTS 运行时 | **Apache-2.0** | `bgub/pokka`（`scripts/build-pokka-xcframework.sh` / `scripts/fetch-native-deps.js --pokka`） |
| **ONNX Runtime** | 上述离线识别、Paradee/Kokoro TTS、ECAPA LID、Smart Turn 与标点切分的推理后端 | **MIT** | `microsoft/onnxruntime`（同上） |
| **Apple Core ML / NaturalLanguage / Vision** | 系统框架（不是第三方） | Apple SDK 条款 | 随 Xcode 提供，不重新分发 |

## 浏览器扩展（打包进分发物）

| 组件 | 用途 | 许可 | 位置 |
|---|---|---|---|
| **PDF.js** | 文档翻译里读 PDF | **Apache-2.0** | `extension/vendor/pdfjs/`（含 `LICENSE`） |
| **Figtree**（可变字重） | 界面字体 | **SIL OFL 1.1** | `extension/fonts/figtree-latin-var.woff2` + `OFL-Figtree.txt` |
| **Caprasimo** | 品牌字体 | **SIL OFL 1.1** | `extension/fonts/caprasimo-latin.woff2` + `OFL-Caprasimo.txt` |

## 服务端

服务端只跑我们自己的代码（Postgres / GoTrue / PostgREST / Caddy / Deno 都是**我们自己部署的运维组件**，
不随产品分发）。托管模型与许可登记在上表；`bt_model_sources` 表里只有**中继地址**，
真实托管地址在 `deploy/` 与 `bt-models` 服务里。

---

*最后更新：2026-12-24（BEL-525 Phase 2：退役遗留欧语 Piper 与 `SherpaOnnxOfflineTts`，登记 Pokka Mini / Paradee-Thai / Qwen3-TTS，并明确 `sherpa-onnx` 零 GPL 构建必须启用 `-DSHERPA_ONNX_ENABLE_TTS=OFF`）。*
