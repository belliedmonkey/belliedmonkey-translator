# 候选模型台账

**这里记的是「我们可能在产品里用到的模型」—— 不是出货的东西。** 每条一个文件，文件名即 slug。

## 与既有三层的分工（不要往这里塞它们的内容）

| 层 | 在哪 | 管什么 |
|---|---|---|
| **出货的引擎** | `build/providers.config.js` · `build/stt.config.js` · `build/tts.config.js` · `build/model-params.config.js` | **已经出货**的引擎 / 端点 / 模型参数，按**请求格式**分族（不按厂商），有门禁；运行时只读生成的 `*.gen.js` |
| **实测与推荐（翻译族）** | `build/recommend.config.js` + `build/perf-ledger.config.js` | 测过的**翻译**模型该选哪个（生成 `docs/model-recommendations.md`，不要手改那份） |
| **候选（本目录）** | `models/*.md` | **还没出货、我们在看**的模型：事实、许可、硬件下限、我们要不要把时间花在它身上、以及**我们为什么暂时不选它** |

**本目录不参与构建、不被运行时读**：它是台账，不是注册表。把一条候选**晋升**到出货，是
`docs/domain-design.md` 意义上的领域设计变更 —— 改哪个 config、要不要先过条款，写在每条自己的
「治理」一行里。

## 状态图例

| 状态 | 意思 |
|---|---|
| `candidate` | 刚记进来，只有事实 |
| `spike` | 决定花一点时间实测（spike 的内容与判据写在「结论」里） |
| `watch` | **我们不打算动手，在等一个触发条件**（条件写在「结论」里）—— 与 `parked` 的区别：`parked` 是我们自己判断眼下不值，`watch` 是**外部/上游条件还没到**（等某条裁定、等姊妹条的实测结论） |
| `adopted` | 已进出货注册表（**这时该条只留「当时的判断」，权威在 config 里**） |
| `parked` | 方向对，但眼下不值/没条件（写清什么时候再看） |
| `rejected` | 明确不用 —— **也要留档**，否则半年后有人会重新提一遍 |

## 入选判据（按顺序问，前两条是否决项）

1. **能不能不依赖我们的服务端**：端上跑，或**用户自己托管**。（`AGENTS.md` 规则 2：免费路径永远不依赖我们的服务端。）
2. **许可能不能自托管 / 随包分发**：Apache / MIT / OFL 一类 ✓；专有或「研究限定」要单独写清代价。
3. **硬件下限**对我们四个面（iPhone / iPad / Mac / 移植后的 Android）意味着什么 —— 端上跑不动就写「只能自托管」。
4. **中 / 英覆盖**：我们主力语对。别为长尾语种引入一条新的基础设施。
5. **实测数字必须是我们自己的**：数据集 + 指标 + 日期。**没测就写「我们没测过」**，厂商宣称照抄但要标明「未经我们复核」。
6. **晋升路径**：进哪个 config、要不要先过 `domain-design` 的哪一条。

## 索引

| 模型 | 任务 | 跑在哪 | 许可 | 状态 | 记入 |
|---|---|---|---|---|---|
| [Audio8 ASR Infinite](audio8-asr-infinite.md) | ASR · 流式（中 / 英） | 自托管（需 GPU） | Apache-2.0 | `spike` | 2026-09-30 |
| [Confucius4-R2T2](confucius4-r2t2.md) | ASR · 真流式（中 / 英） | 自托管（GPU；另有 GGUF / llama.cpp） | 代码 Apache-2.0 · **权重自定义许可** | `watch` | 2026-09-30 |
| [Confucius4-T3PO](confucius4-t3po.md) | 同传 · 文本流式（中 ↔ 英） | 自托管（14B，需 GPU） | 代码 Apache-2.0 · **权重许可未核实** | `spike` | 2026-09-30 |
| [Microsoft MAI-Voice-2.1](mai-voice-2.1.md) | TTS · 朗读（多语种，**含中文**） | OpenRouter 托管（专有，不自托管） | 专有 | `candidate` | 2026-10-02 |
| [Gemini 4 Live Translate](gemini-4-live-translate.md) | 实时语音翻译（端到端） | Google 云端（Live API v1beta） | 专有（国区不可达） | `rejected` | 2026-12-12 |
| [Gemini Transcribe Live 1](gemini-transcribe-1-live.md) | ASR · 云端流式（多语种） | Google 云端（WebSocket） | 专有（国区不可达） | `rejected` | 2026-12-12 |
| [Hy-MT2 1.8B](hy-mt2-1.8b.md) | 文本翻译（端侧 1.8B） | 本机离线（GGUF） | Apache-2.0 | `rejected` | 2026-12-16 |
| [Apple TranslationSession (.lowLatency)](apple-translation-lowlatency.md) | 文本翻译（系统低延迟副臂） | Apple 设备本机 | 专有（系统内置） | `rejected` | 2026-12-16 |
| [Qwen3-ASR (Mac MLX ± DFlash)](qwen3-asr-mlx.md) | ASR · 离线长音频/本地视频 | Apple Silicon Mac（MLX） | Apache-2.0（量化权重待锁） | `parked` | 2026-12-16 |
| [sherpa-onnx 多语流式 ASR 族](sherpa-multilang-asr.md) | ASR · 端侧 12 语覆盖 | 设备本机（ONNX，2 包 ~1 GB） | Apache-2.0（分包核验） | `spike` | 2026-12-16 |
| [Doubao Seed Translation (`doubao-seed-translation-250915`)](doubao-seed-translation.md) | 专用文本翻译（火山方舟 Responses 方言） | 火山方舟云端（大陆可达） | 专有 | `rejected` | 2026-12-17 |
| [ECAPA-TDNN 12-Lang 微调 LID](ecapa-12lang-lid.md) | LID · 端侧 12 语低音量/短窗 | 设备本机（CoreML `.mlmodelc`，40.84 MB） | 基座 Apache-2.0 · 语料 CC-BY-4.0 / CC0-1.0 | `adopted` | 2026-12-17 |
| [端侧 12 语非对称双包 ASR（SenseVoice v4 + Whisper 8 语 v1/v2）](asr-twopack-lowvol.md) | ASR · 端侧 12 语低音量外放双包 | 设备本机（`sherpa-onnx` QUInt8，Pack A 239 MB / Pack B 295 MB） | FunASR-1.1 / MIT · 语料 Apache-2.0 / CC-BY-4.0 / CC0-1.0 | `adopted` | 2026-12-17 |
| [Soniox Real-Time (`stt-rt-v6`)](soniox-stt-rt-v6.md) | ASR · 云端流式 STT + 单/双向文本同传 | Soniox 云端（WebSocket，国区不可达） | 专有（零训模·内存瞬态） | `parked` | 2026-12-18 |
| [Gemini Live 1 (`gemini-live-1`)](gemini-live-1.md) | 实时语音对话 / 语音同传（S2S） | Google 云端（Live API v1beta，国区不可达） | 专有 | `rejected` | 2026-12-18 |
| [OpenAI GPT Realtime Translate (`gpt-realtime-translate`)](openai-gpt-realtime-translate.md) | 专用平价实时语音翻译（S2S） | OpenAI 云端（`/v1/realtime/translations`，国区不可达） | 专有 | `rejected` | 2026-12-18 |
| [OpenAI GPT Realtime 2.1 Mini (`gpt-realtime-2.1-mini`)](openai-gpt-realtime-2.1-mini.md) | 云端实时语音到文本（S2T）/ 语音（S2S） | OpenAI 云端（`/v1/realtime`，国区不可达） | 专有 | `parked` | 2026-12-18 |
| [Silero VAD v5（2.2 MB 直替 v4）](vad-silero-v5.md) | VAD · 端侧实时听译语音检测 | 设备本机（`sherpa-onnx` ONNX，2.21 MB） | MIT | `adopted` | 2026-12-18 |
| [TEN VAD（324 KB / 127 KB INT8）](ten-vad.md) | VAD · 候选超轻量语音检测 | 设备本机（`sherpa-onnx` ONNX，324 KB / 127 KB） | Apache-2.0 | `rejected` | 2026-12-18 |
| [Smart Turn v3.2 BM12（9.80 MB 全 12 语 INT8 ONNX）](smart-turn-v3.md) | 语义轮次检测（End-of-Turn，全 12 语） | 设备本机（`onnxruntime` INT8，9.80 MB） | BSD-2-Clause · 语料 CC-BY-4.0 / CC0-1.0 | `adopted` | 2026-12-18 |
| [MakHam Paradee 泰语离线 TTS（7.5 MB + FastThaiG2P）](tts-thai-makham-paradee.md) | TTS · 端侧离线泰语朗读（24 kHz） | 设备本机（`onnxruntime` INT8，7.50 MB zip） | 权重与词典 Apache-2.0 · 语料 CC-BY-4.0（OmniVoice 合成） | `adopted` | 2026-12-18 |
| [Qwen3-0.6B / 1.7B 契约专精微调（P_SEG & L1.2 SFT+GRPO）](qwen3-contract-rlvr.md) | 契约 LLM · `P_SEG` 流式断句与 `L1.2` 学习卡片解析 | Apple Silicon Mac（MLX `331–934 MB`）/ 自托管 | 基座与教师 Apache-2.0 · 语料 CC-BY-4.0 / CC0-1.0 | `rejected` | 2026-12-19 |
| [端侧高阶大包 ASR（Parakeet TDT 0.6B v3 & Qwen3-ASR 0.6B）](asr-bigpacks-parakeet-qwen3.md) | ASR · 欧语高精大包 + 桌面旗舰 12 语 | 设备本机（`sherpa-onnx` INT8，Parakeet 641 MiB / Qwen3 941 MiB） | CC-BY-4.0 / Apache-2.0 | `candidate` | 2026-12-19 |
| [Whisper-large-v3-turbo INT8（BEL-453 桌面候选）](asr-whisper-large-v3-turbo.md) | ASR · 桌面旗舰 12 语候选 | 设备本机（`sherpa-onnx` INT8，989 MiB / 2.29 GB footprint） | MIT | `rejected` | 2026-12-19 |

| [端侧 ASR Wave 3+ 强化（SenseVoice v5 → v5.1 真实 MIT-IR/混语/静音守卫 + Parakeet LoRA 对照）](asr-wave3-cs-parakeet-lowvol.md) | ASR · 混语/粤语校准/静音防幻觉 + 欧语低音量 | 设备本机（`sherpa-onnx` QUInt8，`239.2 MB` / `653.4 MB`） | FunASR-1.1 / CC-BY-4.0 · 语料 Apache-2.0 / CC-BY-4.0 / CC0-1.0 / MIT | `spike` | 2026-12-20 |
| [GTCRN-2x C=32 商用干净流式音频增强（607 KB MIT ONNX）](denoise-gtcrn-clean.md) | 音频增强 · 16 kHz 流式降噪/去混响（双分支仅喂 VAD + Smart Turn） | 设备本机（`SherpaOnnxC 1.13.8` 原生 `0.69 ms/帧`，`RTF 0.044`，`+30 MiB`） | MIT 从零训练 · 语料 CC-BY-4.0 / CC0-1.0 / Apache-2.0 / MIT | `spike` | 2026-12-20 |
| [mMiniLMv2-6L 端侧 12+1 语流式标点与句界切分器（v2 `42k` `26.81 MiB` INT8 ONNX）](punct-12lang-minilm.md) | 标点恢复与流式句界切分（全 12+1 语，零字符改写） | 设备本机（`onnxruntime` INT8，`26.81 MiB`，单会话 `78.74 MiB`） | 学生与教师 MIT · 语料 CC-BY-4.0 / CC0-1.0 / Apache-2.0 | `spike` | 2026-12-20 |
| [3D-Speaker CAM++ 低音量说话人声纹微调（BEL-464 v1 → BEL-474 v2，已验证待域审）](speaker-sv-campplus.md) | 说话人声纹 · 自声抑制 & 同语种在线聚簇（中 / 英） | 设备本机（`SherpaOnnxC 1.13.8` ONNX，v2 移动主荐 `int8_sel_w8a32 8.99 MB` / 桌面 `w16a32 14.59 MB`） | 基座 Apache-2.0 · 语料 CC-BY-4.0 / CC0-1.0 / MIT | `spike` | 2026-12-20 |
| [Docling Layout Egret-Medium 微调版（19.35 MB CoreML W8A16 / 20.97 MB ONNX QInt8）](doclayout-egret-medium.md) | 文档版面分析与 2D 阅读顺序恢复（`XY-Cut++`） | 设备本机（CoreML `CPU_AND_GPU` `24.38 ms` / ONNX `QInt8` 备选） | 基座 Apache-2.0 · 合成语料 CC0-1.0 | `spike` | 2026-12-20 |
| [Paradee-zh-en Vocos-lite v1/v2 超轻量离线 TTS（13.78 MiB + Kokoro K4b / 欧语 Piper 1.5 · BEL-466 / BEL-471）](tts-paradee-vocos-zh-en.md) | TTS · 端侧离线中英双语（及 6 欧语）超低内存朗读（24 kHz） | 设备本机（`onnxruntime` INT8，总资产 `19.20 MiB`） | 权重与教师 Apache-2.0 / MIT · 语料 CC-BY-4.0 / CC0-1.0 | `spike` | 2026-12-20 |
| [NeuTTS Mini 1（Neuphonic，端侧 TTS 外部参照）](neutts-mini-1.md) | TTS · 端侧 9 语流式朗读（外部参照行） | 设备本机（GGML C++20 / 可选 ANE；无 WASM） | `NeuTTS Open License v1.1`（`$1M` 年营收受限，不兼容 GPL-3.0） | `rejected` | 2026-12-23 |
| [Audar-ASR-V2-Edge（AudarAI，阿/英端侧 ASR 前沿参考锚点）](audar-asr-v2-edge.md) | ASR · 阿/英端侧识别（`benchmark-reference-only`） | Apple Silicon Mac MLX / CUDA | 受限研究快照（禁商用禁分发，含 `MASC`/`SADA`/`MGB-2`） | `rejected` | 2026-12-23 |
| [ZONOS3-Small（Zyphra，61B-A3.9B 云端统一语音锚点）](zonos3-small.md) | TTS / ASR / 195 语 S2T / Omni（云端锚点） | 数据中心 GPU（1× H100 80 GB）/ Zyphra Cloud | Apache-2.0（`BYOK / self-hosted`） | `watch` | 2026-12-23 |
| [Xing-Audio-DialectASR（星辰，~1.1B 粤语/方言 ASR）](xing-audio-dialectasr.md) | ASR · 普通话 + 10 大方言（重点粤语） | GPU（Colab T4 `4.49 GiB` VRAM，RTF `0.32–0.60`） | Apache-2.0（**禁抓** `CC BY-NC` URL 索引） | `watch` | 2026-12-23 |
| [Chotu-TTS v0.3（KingNish，1.25 MB 英文流式 ONNX）](chotu-tts-v03.md) | TTS · 英文超微流式（扩展/旧机兜底，BEL-506） | 设备本机（ORT `1.28.2` `34.5 MiB`）/ 扩展 WASM | Apache-2.0（禁带 `uccharan` `CC BY-SA` 包） | `candidate` | 2026-12-23 |
| [Pokka 1.0 & Pokka Mini（bgub，137 MiB 15 语纯 Rust TTS）](pokka-tts.md) | TTS · 15/25 语端侧流式主力（BEL-503 / BEL-505 / BEL-520） | 设备本机（纯 Rust XCFramework `1.0.5` CPU，零 Metal）/ WASM | Apache-2.0（无 Mimi 禁克隆，国区 0 禁词） | `candidate` | 2026-12-24 |
| [Darian Clear（AustinAWay，756K MIT 纯 C++17 / 0.91 MiB WASM）](darian-clear-tts.md) | TTS · 英文超微流式（扩展不引模型·仅留 App 极低内存储备，BEL-551） | 原生 App（arm64 `2.13 MiB`；WASM `0.914 MiB` 仅留档不进扩展） | MIT + CMUdict（零 `espeak`、零 ORT） | `parked` | 2026-12-25 |
| [nano-edge-tts-standalone v2.4（drmhse，3.27M 英文 ONNX）](nano-edge-tts-v24.md) | TTS · 英文高自然度可选包（BEL-551） | 设备本机（ORT `1.28.2` 分块 `64–73 MiB`） | Apache-2.0（**禁带 `espeak-*.tsv.gz`**，改接 `uccharan`） | `candidate` | 2026-12-25 |
| [erogol Small CPU TTS 47 榜参考锚点（9 款，BEL-551）](tts-erogol-cpu-bench-anchors.md) | TTS · 外部纯 CPU 基准参照（`benchmark-reference-only`） | `x86_64-avx2-fma` 外部榜（不随包） | GPL-3.0 / PolyForm-NC / CC-BY-NC / Apache-2.0（分列） | `rejected` | 2026-12-25 |
| [Telegram TinyASR（INT4-g64 75 语 ASR）& `tinylid`（3.88 MiB / 78 语 LID · BEL-561）](telegram-tinyasr.md) | ASR（非 Cohere 语种选装备选）+ LID（78 语，不替 ECAPA） | 原生 App 本机纯 CPU（`libtinyasr.a` `30–38 MiB`/包，禁进扩展 WASM） | GPL-3.0-or-later（`TelegramMessenger` §7 版权主体待澄清 + `YODAS v3` `CC BY 3.0` 署名） | `parked` | 2026-12-27 |
| [VibeVoice ASR BitNet（1.58-bit `VibeASR.cpp` · BEL-574 / BEL-575）](vibevoice-asr-bitnet.md) | ASR · 离线批处理（`<4 min` 上限，非流式） | 桌面纯 CPU（`1.62 GB`；M2 Pro 12.6s `3.67 GB` / 60s `12.49 GB` / 180s OOM 崩溃，禁进移动/扩展） | MIT | `rejected` | 2026-12-27 |
| [VibeVoice ASR Streaming（1.5B / 7B GPU 流式多说话人 · BEL-574）](vibevoice-asr-streaming.md) | ASR · 多说话人流式（10 语，8m 上限） | 自托管 GPU / `vLLM`（`3.5 s` 首包，不可端侧跑） | MIT | `parked` | 2026-12-27 |
| [VibeVoice Realtime 0.5B（MIT GPU 英文流式 TTS · BEL-574）](vibevoice-realtime-0.5b.md) | TTS · 英文单语流式（无中文） | GPU（`0.5B`、`200–300 ms` TTFA，弱于纯 CPU `Pokka Mini 1.0.5`） | MIT | `rejected` | 2026-12-27 |

## 每条必须有的字段（`test/models-index.test.js` 会拦）

`来源` · `任务` · `许可` · `形态` · `跑在哪` · `服务的面` · `实测` · `结论` · `治理`

写法是 `**字段**：值`（值不能为空）。字段固定下来是为了**晋升那天可以逐字搬进 config**，
而不是每次重新组织一遍。加字段可以，删字段要连带改门禁。
