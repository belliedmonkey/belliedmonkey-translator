# 模型推荐与实测台账

> **这份文件是生成的，不要手改。**
> 来源：`build/recommend.config.js`（建议）+ `build/perf-ledger.config.js`（证据）。
> 改内容请改那两份，然后跑 `node scripts/gen-model-recommendations.js`。

三张表的分工：**台账**记打过什么（永不过期，带日期）·**参数表**记该发哪些字段
（随厂商改协议而变）·**推荐单**记同一件事该选哪个（随新模型出现变得最快）。

## 轴

- **fast** —— 速度优先 —— 按实测墙钟时间选（同一段 870 字正文，每项两遍；并附 BM-Bench M2 / L1.2 实测 P50）
- **cheap** —— 便宜优先 —— 按实测单次成本选（并附 BM-Bench M2 每万字美元 / L1.2 每千卡美元实测）
- **default** —— 默认 —— 注册表里出货的那个，兼顾速度、稳定与「不用配就能用」
- **quality** —— 效果优先 —— chat 轴由 BM-Bench M2 实测支撑（36 条冻结 Track-P × N=3 双盲评委 + entity-check，semanticHumanReview=40 盲审标定）；notes 轴由 BM-Learn L1.2 实测支撑（24 条冻结 Track-P × 6 模型 = 144 实测卡，humanAuditCount=0）；speech 轴仍为未测判断（judgment，mosHumanReview=0）

## 推荐

### OpenRouter（国际版，一个 key）

**翻译**

| 轴 | 模型 | 依据 | 为什么 |
|---|---|---|---|
| default | `google/gemini-3.7-flash` | default | 注册表的 defaultModel。台账降档后 2.9–3.3 秒 / 思考 0。2026-12-16 BM-Bench M2 实测综合第一（89.8% ± 1.3pp）：P_PAGE 92.6%（P50 2494ms）、实时听译纠错 P_CORRECT 80.6%（领先第二名 +33.4pp，注：FLEURS 潜在重叠待非 FLEURS 音频复核）、P_SEG 100.0%，实付 $0.0316/万字。 |
| cheap | `google/gemini-3.1-flash-lite` | cost | 2026-12-16 BEL-386 已修复 `openrouter-thinking` 宽前缀误伤（将 `google/gemini` 收窄为 `google/gemini-3.7`，使本模型回落到无 reasoning 通行行）。修复前后 24 组 `P_PAGE+P_SEG` 配对实测：思考 token `5,535 → 0`（`-100%`）、P50 耗时 `1,529 → 1,036 ms`（`-32.2%`）、OpenRouter 实付 **`$0.0248 → $0.0109/万字`（便宜 56.0% / 2.27×）**，870 字正文 `$0.000698 → $0.000400` 且 `P_PAGE` 实体失误率不变。注：流式残句扣留（`P_SEG force=false`）仍弱于 `gemini-3.7-flash`。 |
| quality | `openai/gpt-5-mini` | quality | 2026-12-16 BM-Bench M2（`bm-bench-m2-mt-pareto-20261216`，`semanticHumanReview=0`）实测：**网页段落 `P_PAGE` 98.1% ± 1.5pp（并列第一）**、`entity-check` 失败率 3.0%、`威廉一世` 原文忠实度 3/3，实付 $0.0391/万字、P50 3722ms。**BEL-386 已修复实时断句预算饿死**：M2 暴露 512 token 预算在 `P_CORRECT` 上饿死 15/36（生产 `segCall` 亦用 512，实测 `P_SEG` 饿死 2/6）；将 `segCall` 预算抬至 `1536`（`passRow` 本为 `2000`）后复测 **`P_CORRECT@1536` 12/12 与 `P_SEG@1536` 6/6 全数 `finish=stop` 且格式 100% 合规**（非思考对照 `deepseek-v4-flash`/`qwen-plus` 新增 0 token）。因 `effort:low` 单句耗时仍需 3.0–8.2s，实时听译仍首选 `google/gemini-3.7-flash`。 |

**句子解析 / AI 题包（notesProvider / notesModel）**

| 轴 | 模型 | 依据 | 为什么 |
|---|---|---|---|
| default | `google/gemini-3.7-flash` | default | 注册表的 defaultModel（`notesProvider` 留空时默认跟随翻译引擎）。2026-12-16 BM-Learn L1.2（`bm-bench-l1-learn-20261216`，6 模型 × 24 条 EN/JA/ZH 冻结句 = 144 实测卡，`humanAuditCount=0`）实测：JSON 首通率 100%、Safari `und` 错边 0/6（全场 0/36）、严格原文扎根卡率 62.5%（15/24）/ 词条率 93.7%（177/189）、P50 3,000ms（P90 3,591ms）、OpenRouter 实付 $0.792/千卡（24 卡 $0.019001）。注：追求更高原文扎根率或更低单卡成本时，可在设置中单独覆盖 `notesProvider` / `notesModel`（如 DeepSeek `deepseek-v4-flash`：$0.164/千卡、P50 1,682ms）。 |

**转写（「说」题）**

| 轴 | 模型 | 依据 | 为什么 |
|---|---|---|---|
| default | `openai/gpt-4o-mini-transcribe` | default | 注册表的 defaultModel。实测（系统语音念「The quick brown fox…」）逐字转对，600–730ms、单次 $0.000035。 |
| cheap | `openai/whisper-large-v3` | cost | 单次 $0.0000064，比默认便宜 5 倍。**代价看得见**：同一段音频它把 The 听成了 a（返回 " a quick brown."），而默认那个逐字转对。转写要喂给「说」这一档评分，错一个词就是错一分 —— 便宜在这里不一定划算。 |

**朗读**

| 轴 | 模型 | 依据 | 为什么 |
|---|---|---|---|
| default | `deepgram/aura-2` | default | 注册表的 defaultModel，走已有的 speech-compat 形状。真宿主实测 1.8–2.6 秒、浏览器解码出 2.5–2.7 秒音频。90 个音色带语种后缀（en/es/nl/it/de/ja/fr）。**没有中文音色** —— 读中文要用下面那条或设备内置语音。 |
| quality | `openai/gpt-audio-mini` | judgment | **判断不是测量**。它是「带音频输出的对话模型」而不是专用 TTS：能念任何语言（含中文，aura-2 做不到），但也可能不照着念 —— 传输层为此加了 transcript 核对。真宿主实测 1.4 秒 / 290KB / 解码 6.05 秒。 |

### 千问AI平台 / DashScope（中国版，一个 key）

**翻译**

| 轴 | 模型 | 依据 | 为什么 |
|---|---|---|---|
| default | `qwen-plus` | default | 注册表的 defaultModel。2026-12-16 BM-Bench M2 实测综合 76.9% ± 1.7pp（9 款模型第二）：P_PAGE 90.7%、P_CORRECT 47.2%、P_SEG 94.4%（格式 100% 合规），按公开目录价约 $0.0025/万字，思考 0。 |
| fast | `qwen-mt-flash` | latency | 2026-12-16（BEL-386）现网实测接替已 HTTP 404 下架的原默认 `qwen-mt-turbo`：870 字正文 **1,037–1,066 ms**（思考 0，快于 `qwen-mt-plus` 的 1,893–2,285 ms 与 `qwen-plus` 的 3,317 ms），6 条 `P_PAGE` 全 200（P50 **1,124 ms**、`entity-check` 1/6、`威廉一世` 忠实、`zh-TW` 繁中术语准确；更快的 `qwen-mt-lite` 751–770 ms 但把 `Traditional Chinese` 误译为「傳統中國」未采纳）。专用翻译模型不收 system 消息，实时听译纠错/断句请用通用快档 `qwen3.8-flash`（BM-Bench M2 `P_PAGE` 96.3%、P50 1,670 ms、约 `$0.0011/万字`）。 |
| quality | `qwen3.8-max` | quality | 2026-12-16 BM-Bench M2（`bm-bench-m2-mt-pareto-20261216`，`semanticHumanReview=0`）实测：DashScope 侧综合质量稳健（75.9% ± 1.7pp）、**P_PAGE 96.3% ± 1.5pp**、格式 100% 合规、`entity-check` 失败率仅 2.8%（全场最低之一）、`威廉一世` 原文忠实度 3/3，关思考后思考 0、约 $0.0116/万字、P50 3071ms。 |

**句子解析 / AI 题包（notesProvider / notesModel）**

| 轴 | 模型 | 依据 | 为什么 |
|---|---|---|---|
| default | `qwen-plus` | default | 注册表的 defaultModel（`notesProvider` 留空时默认继承 `qwen.defaultModel = qwen-plus`；该默认值同时保住翻译 M2 `P_SEG` 94.4% / `P_CORRECT` 47.2% 以及中国版免费额度中继契约，故不单方面改动）。2026-12-16 BM-Learn L1.2（`bm-bench-l1-learn-20261216`，144 实测卡，`humanAuditCount=0`）诚实读数：JSON 首通率 100%、Safari `und` 错边 0/6（全场 0/36），但严格原文扎根卡率仅 45.8%（11/24）/ 词条率 89.8%（158/176）、P50 6,637ms、约 $0.108/千卡。高频学习/解析用户建议在设置中单独覆盖 `notesModel` 为同 Key 的 `qwen3.8-max`（质量最高）或 `qwen3.8-flash`（更快更省），或独立选用 `deepseek-v4-flash`。 |
| quality | `qwen3.8-max` | quality | 2026-12-16 BM-Learn L1.2（`bm-bench-l1-learn-20261216`，6 模型 × 24 条 EN/JA/ZH 冻结句 = 144 实测卡，`humanAuditCount=0`）实测：**严格原文扎根率全场第一** —— 卡级 **87.5%（21/24）**、词条级 **98.0%（195/199）**，JSON 首通率 100%、Safari `und` 错边 0/6（全场 0/36）、P50 5,314ms（P90 6,638ms）、按公开目录价约 $0.404/千卡，复用同一把 DashScope Key（填 `notesModel = qwen3.8-max` 即可）。注：当前 `humanAuditCount=0`，释义与语法讲解质量尚未人工抽审。 |
| cheap | `qwen3.8-flash` | cost | 2026-12-16 BM-Learn L1.2（`bm-bench-l1-learn-20261216`，`humanAuditCount=0`）实测：按公开目录价约 **$0.040/千卡**（比 `qwen-plus` 的 $0.108/千卡便宜 **2.7×**），同时 P50 **2,701ms**（快 **2.46×**）、JSON 首通率 100%、Safari `und` 错边 0/6（全场 0/36）、严格原文扎根卡率 58.3%（14/24）/ 词条率 90.9%（159/175），复用同一把 DashScope Key（填 `notesModel = qwen3.8-flash` 即可）。 |
| fast | `qwen3.8-flash` | latency | 2026-12-16 BM-Learn L1.2（`bm-bench-l1-learn-20261216`）实测 DashScope 侧最快句子解析模型：P50 **2,701ms**（P90 3,273ms，比同平台默认 `qwen-plus` 的 6,637ms 快 **2.46×**，比 `qwen3.8-max` 的 5,314ms 快 1.97×），JSON 首通率 100%、思考 0、约 $0.040/千卡、严格原文扎根卡率 58.3%（14/24）/ 词条率 90.9%（159/175），复用同一把 DashScope Key。 |

**转写（「说」题）**

| 轴 | 模型 | 依据 | 为什么 |
|---|---|---|---|
| default | `qwen-audio-3.1-asr-flash` | default | 注册表的 defaultModel（2026-12-24 BEL-532 由 qwen-audio-3.0-asr-flash 升级）。同端点 transcribe-dashscope 实测 wav（1170ms）与 iOS Safari m4a（739–999ms）均 200，FLEURS 8 条均误 3.30%（优 3.0 的 4.05%）、均延迟 1594ms、遵守 system 术语表且静音 0 回声、按 token 计费更省。**不要换成 `qwen-audio-3.1-asr-flash-message`** —— 实测拒内联 base64 音频（HTTP 400 url error）。 |

**朗读**

| 轴 | 模型 | 依据 | 为什么 |
|---|---|---|---|
| default | `qwen3-tts-flash` | default | 注册表的 defaultModel（2026-12-16 BEL-388 替换已返回 HTTP 404 `Model not exist.` 的旧 `qwen-tts`）。现网实测中文 678ms API / 1473ms 含下载（119KB、24kHz WAV 2.48s），英文 Jennifer 812ms API / 1019ms 含下载（138KB、2.88s），13 个中/英/日/韩/欧多语种音色均 200。**不要换成 `qwen-audio-3.0-tts-flash`** —— 那个是 WebSocket 专属。 |

### DeepSeek（两个版本都有，自带 key）

**翻译**

| 轴 | 模型 | 依据 | 为什么 |
|---|---|---|---|
| default | `deepseek-v4-flash` | default | 注册表的 defaultModel，也是全仓验证基线。关思考后思考 0。2026-12-16 BM-Bench M2 实测：**网页段落 P_PAGE 98.1%（并列第一）**、**流式分句 P_SEG 100.0%（第一）**、**P50 979ms（全场最快）**、`entity-check` 失败率 2.8%、`威廉一世` 忠实度 3/3，约 $0.0045/万字；但对重度错字 ASR 纠错 `P_CORRECT` 偏弱（25.0%）。 |
| fast | `deepseek-v4-flash` | latency | **对话·实时听译的「修正 + 翻译」一次调用（T:/X: 两行契约，不是 870 字正文）**上量的：Mac p50 112 / p90 180 ms，标签合规 100%，本机转写修正后 zh CER 12.7% → 6.2%（有声书）、17.8% → 10.0%（对话），en WER 2.7% → 1.9% —— 2026-09-12 横扫 16 个候选里**最快也最准**。真机（iPhone 14 Pro，家用 Wi-Fi 无代理）同一调用 p50 811–941 ms，仍是手机上能连到的候选里最快的：dashscope qwen3.8-flash 960、qwen-plus 1125、OpenRouter mistral-small 1215、豆包 1842、glm-4-flash 2732 ms；OpenRouter 的 gemini-3.1-flash-lite / gpt-5-nano 对手机答 403「not available in your region」，Gemini / OpenAI 直连从手机根本连不上。专用翻译模型 qwen-mt-turbo 从手机 312 ms，但它做不了修正（不收 system 消息），只能当并行的临时译文腿。 |

**句子解析 / AI 题包（notesProvider / notesModel）**

| 轴 | 模型 | 依据 | 为什么 |
|---|---|---|---|
| default | `deepseek-v4-flash` | default | 注册表的 defaultModel，也是 2026-12-16 BM-Learn L1.2（`bm-bench-l1-learn-20261216`，6 模型 × 24 条 EN/JA/ZH 冻结句 = 144 实测卡，`humanAuditCount=0`）实测**速度 / 成本 / 扎根率综合帕累托最优**：P50 **1,682ms**（P90 2,644ms，比 `qwen-plus` 快 **3.95×**）、按公开目录价约 **$0.164/千卡**、严格原文扎根卡率 **75.0%（18/24）** / 词条率 **93.8%（198/211）**、JSON 首通率 100%、Safari `und` 错边 0/6（全场 0/36）、思考 0。国际版与中国版均可通过独立配置 `notesProvider = deepseek` 选用。 |
| fast | `deepseek-v4-flash` | latency | 2026-12-16 BM-Learn L1.2（`bm-bench-l1-learn-20261216`）实测全场最快句子解析 P50：**1,682ms**（P90 2,644ms，比 `qwen3.8-flash` 的 2,701ms 快 1.61×、比 `qwen3.8-max` 的 5,314ms 快 3.16×、比 `qwen-plus` 的 6,637ms 快 **3.95×**），JSON 首通率 100%、思考 0、严格原文扎根卡率 75.0%（18/24）/ 词条率 93.8%（198/211）、约 $0.164/千卡。 |

## 质量实测状态与我们**尚未**测过的

- **翻译质量（M2 40 条盲审标定完成 · M2b 真实设备 ASR 对照完成）。** 2026-12-16 已完成 BM-Bench M2（9 款模型 × 36 条冻结 `Track-P` 样本 × `N=3` 重复，972 次翻译调用 + 1,568 次双盲评委 + `entity-check.js`，详见 `docs/qa/experiments/bm-bench-m2-mt-pareto-20261216/REPORT.md` 与 `docs/benchmarks.md`），并已完成 40 条盲审标定（`semanticHumanReview=40`，`draft-derived-human-approved`：双评委一致率 90.0%，配合 `entity-check.js` 缺陷召回率 87.5%）。另完成 M2b Real-SA v2（`BEL-397`，16 条零 FLEURS/ASCEND 样本经真实 Apple SpeechAnalyzer 产生实错 × `N=2`，`semanticHumanReview=0`）。因此 `chat` 的 `quality` 轴升级为 `basis: quality`。
- **句子解析 / AI 题包（BM-Learn L1.2 144 卡自动化实测完成 · `humanAuditCount=0`）。** 2026-12-16 已完成 BM-Learn L1.2（`bm-bench-l1-learn-20261216`，6 款模型 × 24 条 EN/JA/ZH 冻结句 = 144 实测卡，JSON 首通率 100%、Safari `und` 错边 0/36），因此 `notes` 的 `quality` 轴升级为 `basis: quality`；但 **`humanAuditCount=0`**（释义准确性与语法讲解质量尚未人工抽审）。
- **转写准确率（宽口音 / 噪声）。** 公开 FLEURS / ASCEND 与 BM-Model M3（68 条清洁与加噪样本，`semanticHumanReview=0`）已有专项对比，但真实多口音与强混响人声仍待扩展。
- **朗读音质（M4 双盲 AI 音频 MOS 已测 · 人工 MOS 待补）。** `BEL-394` M4 v2 已完成双盲 AI 音频评委打分（`aiAudioMosReview=44` 条音轨、`aiAudioMosPairs=36` 组配对，跨厂商零重叠双评委，Spearman ρ = 0.6819 / Pearson r = 0.7878），但人工听感盲听仍为 **`mosHumanReview=0`**（盲听工具包已就绪），因此 `speech` 的 `quality` 轴仍锁定 `basis: judgment`。

## 实测台账（全部）

共 82 行。结局的含义见 `build/perf-ledger.config.js` 的文件头。

### `api.openai.com`

| 模型 | 日期 | 结局 | 数字 | 采纳的参数 | 说明 |
|---|---|---|---|---|---|
| `gpt-5-mini` | 2026-08-20 | ✅ 采纳 | 基线 27786ms · 思考 2000tok · 降档后 5580ms | `{"reasoning_effort":"minimal"}` | 不发时预算被思考吃光：finish=length、正文 0 字，用户看到「翻译失败」且重试永远同样失败 |
| `gpt-5-nano` | 2026-08-20 | ✅ 采纳 | 基线 2147ms · 降档后 794ms | `{"reasoning_effort":"minimal"}` | 与 gpt-5-mini 同族，同一行覆盖；短输入上也快 2.7 倍 |
| `o3-mini` | 2026-08-20 | ✅ 采纳 | 基线 5782ms · 降档后 2785ms | `{"reasoning_effort":"low"}` | 不发时慢一倍；而 gpt-5 系那个 minimal 在这里直接 400，合成一行会打断一条能用的路 |
| `o4-mini` | 2026-08-20 | ✅ 采纳 | 基线 3332ms · 降档后 2642ms | `{"reasoning_effort":"low"}` | 同 o3-mini |
| `whisper-1` | 2026-09-06 | 🔵 可达（参数未扫） | 基线 89690ms | — | 文件式转写（verbose_json + segment/word 时间戳）：英文 12 分钟 38.3s / WER 2.5%，29.8 分钟 89.7s（另一次 92.5s，贴着 90s 的线）/ WER 2.1%；中文 12.6 分钟 46.7s / CER 7.7%，19.9 分钟 70.4s / CER 11.0%（含 LibriVox 片头片尾约 1 个点）。segment 边界不按句子切（原始句界命中 36%），按句末标点重切后 95%。gpt-transcribe 拒绝 verbose_json（"not compatible with model"），没有时间戳，做不了字幕。**参数层面没扫过** —— 转写这条路没有可调参数。 |
| `gpt-live-transcribe` | 2026-09-06 | 🔵 可达（参数未扫） | 基线 2238ms | — | Realtime 流式转写（wss://api.openai.com/v1/realtime?intent=transcription，子协议 openai-insecure-api-key 鉴权，pcm 24k，turn_detection 必须为 null）：逐词 delta 带标点，按句末标点切句后 —— 英文 12 分钟滞后 p50 1.78s / p90 2.24s / max 3.2s、WER 3.7%、99.2% 句子以标点闭合、0 断流；中文 12.6 分钟 p50 1.83s / p90 2.45s / max 3.5s、CER 3.9%、98.8%、0 断流。ms 记的是英文 p90 滞后。真 Chrome 页面源握手成功（scripts/asr-cors-probe.js）。**delay 档位 A/B（3 分钟英文，同一段）**：默认 p50 1.72s / p90 2.63s；low 0.78s / 2.29s；**minimal 0.18s / 0.35s**，三档 WER 相同（11.3%，3 分钟样本含 LibriVox 片头） ⇒ 注册表 liveParams 写 minimal。medium/high/xhigh 未扫（只会更慢）。 |

### `api.deepseek.com`

| 模型 | 日期 | 结局 | 数字 | 采纳的参数 | 说明 |
|---|---|---|---|---|---|
| `deepseek-v4-flash` | 2026-08-20 | ✅ 采纳 | 基线 3549ms · 思考 278tok · 降档后 1126ms | `{"thinking":{"type":"disabled"}}` | **注册表默认模型**，也是我们的验证基线 —— 它一直在为每个段落思考。关掉快 3.2 倍 |
| `deepseek-reasoner` | 2026-08-20 | ✅ 采纳 | 基线 3506ms · 思考 226tok · 降档后 1296ms | `{"thinking":{"type":"disabled"}}` | 同 host 通行；reasoning_effort 在这里无效，只有 thinking 开关有用 |

### `open.bigmodel.cn`

| 模型 | 日期 | 结局 | 数字 | 采纳的参数 | 说明 |
|---|---|---|---|---|---|
| `glm-4.6` | 2026-08-20 | ✅ 采纳 | 基线 24833ms · 思考 1995tok · 降档后 1410ms | `{"thinking":{"type":"disabled"}}` | 与 gpt-5-mini 同一种坏法：预算被思考吃光、正文 0 字，用户看到「翻译失败」 |
| `glm-4-flash` | 2026-08-20 | ✅ 采纳 | 基线 4660ms · 思考 0tok · 降档后 5554ms | `{"thinking":{"type":"disabled"}}` | 注册表默认模型，本身不思考；这一行记的是「host 通行不会打断它」 |

### `api.z.ai`

| 模型 | 日期 | 结局 | 数字 | 采纳的参数 | 说明 |
|---|---|---|---|---|---|
| `glm-4.6` | 2026-08-20 | ✅ 采纳 | 降档后 1444ms | `{"thinking":{"type":"disabled"}}` | 与 open.bigmodel.cn 同一套 paas/v4，同一行两个 host；这里补的是「z.ai 也接受且生效」 |

### `dashscope.aliyuncs.com`

| 模型 | 日期 | 结局 | 数字 | 采纳的参数 | 说明 |
|---|---|---|---|---|---|
| `qwen-plus` | 2026-08-20 | ⬜ 测过不写 | 基线 3175ms · 思考 0tok · 降档后 3819ms | — | 默认就不思考，没有可关的东西。加了参数也一样 —— 写进表只会是一个要跟着厂商改的负担 |
| `qwen3-max` | 2026-08-20 | ⬜ 测过不写 | 基线 3938ms · 思考 0tok · 降档后 4017ms | — | 同 qwen-plus，默认不思考 |
| `qwen-mt-turbo` | 2026-12-16 | ⚠️ 打不到 | — | — | 2026-12-16（BEL-386）现网探针与目录检查（GET /compatible-mode/v1/models，197 模型）证实已下架：HTTP 404 Model not exist（code: model_not_found）。历史记录（2026-08-20）：曾为翻译专用最快档（383ms、思考 0）。注册表 qwen_mt 默认模型与推荐快档已迁至实测可用的 qwen-mt-flash。 |
| `qwen-mt-flash` | 2026-12-16 | ⬜ 测过不写 | 基线 1052ms · 思考 0tok · 降档后 1063ms | — | 翻译专用模型（translate-compat，2026-12-16 接替已 404 下架的 qwen-mt-turbo 成为 qwen_mt 默认模型），本身不思考，无需推理参数；安全性检查 200 证实 host 通行行不会打断它。 |
| `qwen-mt-lite` | 2026-12-16 | ⬜ 测过不写 | 基线 761ms · 思考 0tok · 降档后 691ms | — | 翻译专用模型，最快（677–770ms）且不思考，无需推理参数；但 zh-TW 术语误译（「傳統中國」）使其不适合作为 qwen_mt 默认值。 |
| `qwen-mt-plus` | 2026-12-16 | ⬜ 测过不写 | 基线 2089ms · 思考 0tok · 降档后 1947ms | — | 翻译专用模型，本身不思考，无需推理参数；速度慢于 qwen-mt-flash（2089ms vs 1052ms）且在 6 条 P_PAGE 抽测中 entity-fail 更高（2/6 vs 1/6）。 |
| `qwen-mt-uni` | 2026-12-16 | ⚠️ 打不到 | — | — | 2026-12-16 在 DashScope /v1/models 目录中存在，但走 translate-compat（translation_options）直接 HTTP 400：InvalidParameter: missing required field: input.target_lang —— 与现行 translate-compat 请求形状不兼容。 |
| `qwen-audio-3.0-asr-flash-streaming` | 2026-09-07 | 🔵 可达（参数未扫） | 基线 1558ms | — | 流式转写（ws-duplex：wss://dashscope.aliyuncs.com/api-ws/v1/inference，run-task/duplex 协议，pcm 16k 二进制帧，result-generated 逐句、sentence_end 定稿）：英文 12 分钟滞后 p50 1.20s / p90 1.56s / max 1.81s、WER 3.6%、100% 句子以标点闭合、0 断流；中文 12 分钟 p50 1.03s / p90 1.42s / max 1.72s、CER 5.2%、98.1%、0 断流。ms 记英文 p90 滞后。厂商按停顿切「句」（平均 36–50 token，常含两三句），中间态是累计文本带标点 ⇒ 产品侧用 interimCutter 提前放句。鉴权：握手 URL `?api_key=` 通过，`?apikey=`、`?Authorization=`、子协议各种写法都被拒；真 Chrome 页面源握手 + task-started 成功（scripts/asr-cors-probe.js）。**参数层面没扫过**（language_hints / 热词 / 标点参数未试）。 |
| `qwen3.8-max` | 2026-08-30 | 🔵 可达（参数未扫） | 基线 1978ms | — | 能力探针（短句）：1.9–2.0 秒 / 131 出参 tok。长正文的**参数层面没扫过** —— 但它落在 dashscope 通行行里，会收到 enable_thinking:false（那一行由 glm-4.6 等四个模型的实测支撑）。 |
| `qwen-audio-3.0-asr-flash` | 2026-08-30 | 🔵 可达（参数未扫） | 基线 351ms | — | 转写可达性（真 Chrome 扩展页）：351–488ms，wav 与 m4a 都逐字转对。走 transcribe-dashscope 形状（JSON + base64 data URI）。2026-12-24（BEL-532）对照实测 FLEURS 8 条均误 4.05% / 1736ms，且无视 inline system 术语表；默认已升级为 qwen-audio-3.1-asr-flash。**参数层面没扫过**。 |
| `qwen-audio-3.1-asr-flash` | 2026-12-24 | 🔵 可达（参数未扫） | 基线 739ms | — | 2026-12-24（BEL-532）替换中国版默认 qwen-audio-3.0-asr-flash：完全兼容现役 transcribe-dashscope（wav 与 iOS Safari m4a 均 200 且自带词级时间戳），FLEURS 8 条均误 3.30%（-0.75 pp，韩语 9.1%→3.0%）、延迟 1594ms（快于 3.0 的 1736ms）、Token 计费更省，且遵守 inline system 术语表同时静音零回声（瑕疵：1 条混语样本偶发吞句首）。**参数层面没扫过**。 |
| `qwen-audio-3.1-asr-flash-message` | 2026-12-24 | ⬜ 测过不写 | 基线 500ms | — | 2026-12-24（BEL-532）北京与国际端点实测对内联 data:audio/wav;base64,… 均返回 HTTP 400 url error，要求公网 URL，不适用于扩展/App 免上传音频路径，明确不选用。 |
| `qwen3-asr-flash` | 2026-12-24 | 🔵 可达（参数未扫） | 基线 1461ms | — | 2026-12-24（BEL-532）FLEURS 8 条均误 2.84% / 1461ms、术语命中强，但实网 100% 复现纯静音输入原文复读全部 14 个 system 术语回声；带词表使用前必须绑定 BEL-533 非语音回声守卫。**参数层面没扫过**。 |
| `qwen-tts` | 2026-12-16 | ⚠️ 打不到 | — | — | 2026-12-16（BEL-388）现网实测 HTTP 404（232ms），服务端原话 `InvalidParameter`: `Model not exist.` —— 旧型号已从 DashScope 下架，不再可用（历史记录：2026-08-30 曾实测 2004ms / 148844B WAV 可达；默认已迁至同端点 `qwen3-tts-flash`）。 |
| `qwen3-tts-flash` | 2026-12-16 | 🔵 可达（参数未扫） | 基线 678ms | — | 2026-12-16（BEL-388）替换已 404 的 `qwen-tts`：两步链路（`output.audio.url` 回 `http://` 升 `https://` 可直接下载 24kHz mono 16-bit WAV），API 678–812ms、含下载总计 1019–1473ms，参考目录价约 ¥0.8/万字符（本次探针 13 音色含中英完整下载合计 128 字符 ≈ $0.0014）；13 个音色（Cherry/Serena/Ethan/Chelsie/Jennifer/Ono Anna/Sohee/Emilien/Lenn/Sonrisa/Dolce/Alek/Andre）逐一实测 HTTP 200。**参数层面没扫过**。 |
| `glm-4.6` | 2026-08-30 | ✅ 采纳 | 基线 68902ms · 思考 3623tok · 降档后 4161ms | `{"enable_thinking":false}` | 这一轮最贵的一条：一段 870 字正文基线要 **68.9 秒**、思考 3623 tok；enable_thinking:false 之后 4.2 秒、思考归零，译文长度不变 —— **快 17 倍**。六种拼法里只有这一种有效，其余五种要么被无视、要么让它思考得更多。教程讲的正是「一个千问 Key 打多厂商模型」，用户一旦手动换到 glm-4.6 就会撞上这 68 秒，而没有任何地方会告诉他为什么慢。 |
| `kimi-k3` | 2026-08-30 | ✅ 采纳 | 基线 24365ms · 思考 805tok · 降档后 6498ms | `{"enable_thinking":false}` | 基线 24.4 秒 / 思考 805 tok → 6.6 秒 / 思考 0，快 3.7 倍。四种拼法有效，选 enable_thinking:false 是因为它同时是 glm-4.6 唯一有效的那一种 —— 一个网关一行，比按模型分叉更不容易漏。 |
| `qwen3.8-flash` | 2026-08-30 | ✅ 采纳 | 基线 21247ms · 思考 2365tok · 降档后 2023ms | `{"enable_thinking":false}` | 基线抖得厉害（21.2 秒 / 思考 2365，与 4.0 秒 / 思考 217 两次），正说明「思考多少」不由输入决定 —— 这也是墙钟时间证据力最弱的原因。降档后稳定在 2.2 秒 / 思考 0。 |
| `deepseek-v4-flash-0731` | 2026-08-30 | ✅ 采纳 | 基线 16506ms · 思考 1410tok · 降档后 2624ms | `{"enable_thinking":false}` | 基线 16.5 秒 / 思考 1410 → 2.6 秒 / 思考 0，快 6.3 倍。顺带拿到一条服务端拒绝原话：这个端点的 reasoning_effort 不收 minimal（只收 low/medium/high/xhigh/max）—— 那正是「写 false 必须有引文」要的那种证据。 |

### `maas.qwencloudapi.com`

| 模型 | 日期 | 结局 | 数字 | 采纳的参数 | 说明 |
|---|---|---|---|---|---|
| `qwen3.7-plus` | 2026-11-10 | ✅ 采纳 | — | `{"enable_thinking":false}` | 不钉会思考（218 completion tok）；钉后 200、completion 1 tok、reasoning 0 —— 翻译不该为每段付思考成本 |
| `qwen3.8-flash` | 2026-12-17 | ✅ 采纳 | 基线 25100ms · 思考 2461tok · 降档后 1944ms | `{"enable_thinking":false}` | 不钉会思考 2,461 tok（25.1 秒）；钉 enable_thinking:false 后思考归零、长段提速 37%，BM-Bench M2 75.0% 反超 qwen3.7-plus |
| `qwen3-tts-flash` | 2026-11-10 | 🔵 可达（参数未扫） | — | — | 形状可达：回 OSS URL 而不是字节，现有 speech-dashscope 够用。音色与参数层面没扫过 |
| `qwen3-asr-flash` | 2026-11-10 | 🔵 可达（参数未扫） | — | — | chat/completions + input_audio 200 并回正确文本；语言字段等参数层面没扫过 |

### `openrouter.ai`

| 模型 | 日期 | 结局 | 数字 | 采纳的参数 | 说明 |
|---|---|---|---|---|---|
| `openai/gpt-5-mini` | 2026-08-21 | ✅ 采纳 | 基线 14951ms · 思考 1168tok · 降档后 4694ms | `{"reasoning":{"effort":"low"}}` | 第四种拼法：这个网关用嵌套 reasoning:{effort}，与 OpenAI 顶层字符串、GLM/DeepSeek 的 thinking 都不同。⚠️ 这一行被**重新验过一次**：同 host 的 minimax/minimax-m2 露出基线抖动 2.4 倍之后，本行原来的 n=1 证据就不够格了。复验后区间不重叠，结论保留 —— 规矩要先用在自己已经采纳的行上，否则它只是装饰 |
| `deepseek/deepseek-r1` | 2026-08-20 | ✅ 采纳 | 基线 10401ms · 思考 466tok · 降档后 22584ms | `{"reasoning":{"effort":"low"}}` | 同 host 通行行；思考 466→237tok |
| `qwen/qwen3.8-27b` | 2026-08-20 | ⬜ 测过不写 | 基线 2169ms · 思考 0tok · 降档后 2106ms | — | 本身不思考；这一行记的是「host 通行不会打断它」，不是它自己需要什么参数 |
| `minimax/minimax-m2` | 2026-08-21 | ⬜ 测过不写 | 基线 5940ms · 思考 496tok · 降档后 6257ms | — | 证明不了有效果。⚠️ 这一行同时是**工具自己的一次翻车记录**：单次采样下五个候选思考量落在 233–264，perf-probe 按最小的那个推荐了 enable_thinking:false —— 一个大概率没生效的参数。多跑几遍才看出那只是噪声。工具与 skill 已据此各加一条判据：候选相差 <15% 时不给自信结论，先测基线抖动 |
| `deepseek/deepseek-v4-flash` | 2026-08-21 | ⬜ 测过不写 | 思考 0tok | — | ⚠️ **反了**：基线不思考，加了参数反而思考 78–233 tok（2026-08-21 全家扫，19 个厂商代表） |
| `baidu/ernie-4.5-vl-424b-a47b` | 2026-08-21 | ⬜ 测过不写 | 思考 0tok | — | ⚠️ **反了**：0 → 372–535 tok，且耗时 4.6s → 13–16s（2026-08-21 全家扫，19 个厂商代表） |
| `mistralai/mistral-small-2603` | 2026-08-21 | ⬜ 测过不写 | 思考 0tok | — | ⚠️ **反了**：0 → 529 tok，2.4s → 5.4s（2026-08-21 全家扫，19 个厂商代表） |
| `amazon/nova-2-lite-v1` | 2026-08-21 | ⬜ 测过不写 | 思考 0tok | — | 基线不思考；加了参数也几乎没思考，但耗时 1.5s → 4.4s（2026-08-21 全家扫，19 个厂商代表） |
| `perplexity/sonar-reasoning-pro` | 2026-08-21 | ⬜ 测过不写 | 思考 0tok | — | 两边都不报推理 token（2026-08-21 全家扫，19 个厂商代表） |
| `xiaomi/mimo-v2.5` | 2026-08-21 | ⬜ 测过不写 | 思考 0tok | — | 两边都不报推理 token（2026-08-21 全家扫，19 个厂商代表） |
| `qwen/qwen3.7-flash` | 2026-08-21 | ⬜ 测过不写 | 思考 2401tok | — | 区间重叠，分不出（2026-08-21 全家扫，19 个厂商代表） |
| `minimax/minimax-m2.5` | 2026-08-21 | ⬜ 测过不写 | 思考 443tok | — | 区间重叠，分不出（2026-08-21 全家扫，19 个厂商代表） |
| `bytedance-seed/seed-1.6-flash` | 2026-08-21 | ⬜ 测过不写 | 思考 829tok | — | 区间重叠（略偏高）。⚠️ 这是豆包家族，但走的是网关，填不上 ark 自家端点那张欠条（2026-08-21 全家扫，19 个厂商代表） |
| `x-ai/grok-build-0.1` | 2026-08-21 | ⬜ 测过不写 | 思考 1564tok | — | ⚠️ **反了**：思考变多。与 api.x.ai 自家端点上「效果不一致」的结论方向一致（2026-08-21 全家扫，19 个厂商代表） |
| `tencent/hy3` | 2026-08-21 | ⬜ 测过不写 | 思考 1953tok | — | 区间重叠，分不出；且该模型基线就要 22–30 秒（2026-08-21 全家扫，19 个厂商代表） |
| `stepfun/step-3.5-flash` | 2026-08-21 | ⬜ 测过不写 | 思考 613tok | — | 区间重叠，分不出（2026-08-21 全家扫，19 个厂商代表） |
| `meituan/longcat-2.0` | 2026-08-21 | ⬜ 测过不写 | 思考 40tok | — | ⚠️ **反了**：思考变多（2026-08-21 全家扫，19 个厂商代表） |
| `inclusionai/ling-3.0-flash` | 2026-08-21 | ⬜ 测过不写 | 思考 458tok | — | 区间重叠且候选方差极大（38–1161），分不出（2026-08-21 全家扫，19 个厂商代表） |
| `z-ai/glm-4.7-flash` | 2026-08-21 | ⬜ 测过不写 | 思考 2108tok | — | ⚠️ 基线耗时 18.7–97.8 秒；候选有一次 200 但正文为空（饿死特征）。这个模型在网关上不适合做翻译（2026-08-21 全家扫，19 个厂商代表） |
| `moonshotai/kimi-k2.5` | 2026-08-21 | ⬜ 测过不写 | 思考 1083tok | — | 候选超时（>120 秒）。基线本身也要 29–45 秒（2026-08-21 全家扫，19 个厂商代表） |
| `nvidia/nemotron-3.5-lightning` | 2026-08-21 | ⬜ 测过不写 | 思考 0tok | — | 基线不思考；候选两次都 200 但正文为空（2026-08-21 全家扫，19 个厂商代表） |
| `upstage/solar-pro4` | 2026-08-21 | ⬜ 测过不写 | 思考 0tok | — | 基线不思考；候选两次都 200 但正文为空（2026-08-21 全家扫，19 个厂商代表） |
| `meta/muse-glimmer-30b` | 2026-08-21 | ⬜ 测过不写 | 思考 757tok | — | **唯一一个区间不重叠的**。但一个孤例不足以支撑 host 通行行，而 meta/ 前缀也不是我们会去匹配的家族（2026-08-21 全家扫，19 个厂商代表） |
| `google/gemini-3.1-flash-lite` | 2026-12-16 | ⬜ 测过不写 | 基线 1906ms · 思考 0tok · 降档后 1756ms | — | ⚠️ **反了（BEL-386）**：基线默认就不思考（default_effort:minimal，0 tok），发 reasoning:{effort:low} 反而开启推理（201–204 tok / BM-Bench M2 烧掉 26,291 tok）。已将 openrouter-thinking 前缀收窄为 google/gemini-3.7，使本模型回落到无 reasoning 的 openrouter 通行行；显式 reasoning:{enabled:false} 亦 0 思考（供 BEL-320 目录开关安全使用）。 |
| `openai/gpt-4o-mini-transcribe` | 2026-08-30 | 🔵 可达（参数未扫） | 基线 600ms | — | 转写可达性：600–730ms、单次 $0.000035。用系统语音念的「The quick brown fox…」逐字转对；wav 与 m4a（iOS Safari 实际产出的容器）都通过。**参数层面没扫过** —— 转写这条路目前也没有可调参数。 |
| `openai/whisper-large-v3` | 2026-08-30 | 🔵 可达（参数未扫） | 基线 1774ms | — | 转写可达性：1774ms、单次 $0.0000064（比 gpt-4o-mini-transcribe 便宜 5 倍）。**但同一段音频它把 The 听成了 a**（返回 " a quick brown."）。**参数层面没扫过**。 |
| `deepgram/aura-2` | 2026-08-30 | 🔵 可达（参数未扫） | 基线 1765ms | — | 朗读可达性（真 Chrome 扩展页）：1765ms、16128 字节、浏览器解码出 2.688 秒音频。90 个音色带语种后缀，无中文。⚠️ 不发 response_format 时它声明 Content-Type: audio/pcm 而 body 是 RIFF —— tts.js 的 sniffAudioType() 按魔数纠正。**参数层面没扫过**。 |
| `openai/gpt-audio-mini` | 2026-08-30 | 🔵 可达（参数未扫） | 基线 1411ms | — | 朗读可达性（真 Chrome 扩展页）：1411ms、290444 字节 WAV、浏览器解码 6.05 秒。走 speech-audio-chat 形状（stream:true + pcm16，自己补 WAV 头）。**参数层面没扫过**。 |
| `google/gemini-3.7-flash` | 2026-12-16 | ✅ 采纳 | 基线 13329ms · 思考 1369tok · 降档后 3152ms | `{"reasoning":{"effort":"low"}}` | 为「官网教程推荐哪个模型」而测，真 key。基线每段思考 1369 tok / 13.3 秒（2026-12-16 复核 782 tok / 8.1s）；降档后思考归零、2.9–3.3 秒，译文长度不变 —— 快 3–4 倍。2026-12-16（BEL-386）将 openrouter-thinking 前缀从 google/gemini 收窄为 google/gemini-3.7，既保住本模型降档，又不误伤默认不思考的 flash-lite。 |
| `google/gemini-helium` | 2026-12-19 | ✅ 采纳 | 基线 11735ms · 思考 2000tok · 降档后 1878ms | `{"reasoning":{"effort":"minimal"}}` | 默认思考会把 2000 预算吃光返回 HTTP 200 正文 0 字（11.7s / $0.0154）；降到 minimal 后思考稳定归零、1.9–3.0s、$0.0021（降本 7.2 倍），且仅匹配 google/gemini-helium 前缀不伤其它模型 |
| `openai/gpt-oss-120b` | 2026-08-30 | ⬜ 测过不写 | 基线 2294ms · 思考 37tok · 降档后 1541ms | — | 同一轮的翻译候选。它**基线本来就几乎不思考**（19–37 tok），降档没有可拿的收益，而 minimal 反而让它思考得更多。测过、决定不写 —— 记下来是为了下一个人不会照文档把它补进参数表。同轮另一个发现：deepseek/deepseek-v4-flash-latest 被网关判为「is not a valid model ID」，那是模型清单里带 ~ 前缀的条目，不能当模型名用。 |
| `deepgram/nova-3` | 2026-09-09 | ⬜ 测过不写 | — | — | 走 /audio/transcriptions。英文很好（3.6s 音频 $0.00026，约 $0.26/小时，比 whisper 便宜）且 verbose_json 带 segments。**但非英语上不可用**，三种参数各坏一种：不带 language ⇒ 中文回 **HTTP 200 而 text 为空**（静默失败，最坏的一种）；`language=zh` ⇒ 正确；`language=multi` ⇒ 中文变成乱码「你好、我情めいじゃ、甚tien tien chi hen buzón」，中英混说的音频里**整段中文被丢掉**只留英文；`detect_language=true` ⇒ 仍然空。而字幕那条路（asr-source.js:359）**故意不发 language** —— 媒体的语言无从得知，那是设计裁定不是疏漏。所以钉它等于让所有非英语媒体静默无字幕。同一段音频 openai/whisper-1 不带任何参数就把中英三段全部转对。⇒ 免费额度的转写档保持 openai/gpt-4o-mini-transcribe。 |

### `generativelanguage.googleapis.com`

| 模型 | 日期 | 结局 | 数字 | 采纳的参数 | 说明 |
|---|---|---|---|---|---|
| `gemini-3.5-transcribe` | 2026-09-06 | 🔵 可达（参数未扫） | 基线 69362ms | — | 文件式转写（Interactions 接口，JSON 内联 base64，mode 必须 verbatim —— smart 与时间戳互斥，服务端原话 "Transcription mode SMART is incompatible with timestamps"）：英文 12 分钟 51.3s / WER 3.8%，29.8 分钟 69.4s / WER 2.9%（比 whisper-1 的 89.7s 快）；中文 19.9 分钟 59.0s / CER 12.0%（贴着 12% 的线）。词级时间戳与 whisper-1 参照 p90 差 220–260ms；按词切 cue 后句界命中 95–97%。usage 只报音频 token（12 分钟 18000 tok）。真 Chrome 页面源 POST 可读（CORS 放行）。**参数层面没扫过**（diarization、language_codes 未试）。 |
| `gemini-3.5-transcribe-live` | 2026-09-06 | ⬜ 测过不写 | 基线 2042ms · 降档后 8637ms | — | 流式转写（ws-bidi）。首轮（vendor final 计）：滞后 p50 1.5s / p90 2.0s、WER 4.1%，但 final 是段落级（12 分钟 21 条、平均 98 token），字幕不可用；改从 interim 切句后，免费档 interim 被限流（两路并发时直接 1011 "Resource has been exhausted"），无法达到 p90 ≤ 2.5s。**免费档下不过线**；付费档未测。ms 记首轮 p90。 |
| `gemini-3.6-flash` | 2026-08-20 | ⬜ 测过不写 | 基线 7542ms · 降档后 2040ms | — | 出参 token 基本不变，没有可测量的收益；期间多次 503（high demand），所以按 token 而非墙钟下结论 |
| `gemini-helium` | 2026-12-19 | ✅ 采纳 | 基线 8899ms · 降档后 2072ms | `{"reasoning_effort":"minimal"}` | 兼容端点直连 gemini-helium 基线会出现 finish=length 正文 0 字预算饿死；显式 reasoning_effort:minimal 后两遍均 2.1–2.2s 稳定出文 287–289 字、零饿死 |

### `dashscope-intl.aliyuncs.com`

| 模型 | 日期 | 结局 | 数字 | 采纳的参数 | 说明 |
|---|---|---|---|---|---|
| `glm-4.6` | 2026-08-30 | 🟣 继承 | — | — | 同厂商不同域：国际站与境内站共用 model-params 的 dashscope 行，key 按区域绑定所以手上这把打不到它。境内站已实测 adopted（68.9 秒 → 4.2 秒），按继承规则沿用。手上有国际站 key 时应实测覆盖。 |
| `qwen-plus` | 2026-08-21 | 🟣 继承 | — | — | 同一套 compatible-mode 接口，与源 host 共享 model-params 行。源端实测 rejected（qwen-plus 与 qwen3-max 基线思考均为 0，加 enable_thinking:false 无变化），本域按同结论处理 —— 即 reasoning 一列留空 —— 直到拿到该域的 key 实测 |

### `api.x.ai`

| 模型 | 日期 | 结局 | 数字 | 采纳的参数 | 说明 |
|---|---|---|---|---|---|
| `grok-4-fast` | 2026-08-20 | ⬜ 测过不写 | 基线 10176ms · 思考 858tok · 降档后 8255ms | — | 本型号有改善，但同 host 的 grok-3-mini 反而变差（624→969tok），效果不一致；且四次长段全部 finish=stop、271–283 字，没有饿死风险。不稳定的值是维护负担，不是知识 |
| `grok-3-mini` | 2026-08-20 | ⬜ 测过不写 | 基线 8535ms · 思考 624tok · 降档后 9428ms | — | 加了参数反而更慢更费；见 grok-4-fast 那行 |

### `api.minimax.io`

| 模型 | 日期 | 结局 | 数字 | 采纳的参数 | 说明 |
|---|---|---|---|---|---|
| `MiniMax-M2` | 2026-08-21 | ⬜ 测过不写 | 基线 4777ms · 思考 1082tok · 降档后 6417ms | — | 区间重叠，分不出。⚠️ 但这一轮挖出产品 bug（已修 + 加回归）：OpenAI 兼容口上该模型把思考写进正文（<think>…</think>），261 字符输入换回 693 字符 —— 不剥就会把一段英文思考独白当译文渲染，而 isTranslated 只看非空，没有任何一方会报错。 另注：真正能用的 host 是 api.minimax.io（用户给出），不是表里原先写的 api.minimax.chat / api.minimaxi.com —— 后两者本轮 key 被拒，未能打通。 |

### `ark.cn-beijing.volces.com`

| 模型 | 日期 | 结局 | 数字 | 采纳的参数 | 说明 |
|---|---|---|---|---|---|
| `doubao-seed-2-1-turbo-260628` | 2026-08-21 | ✅ 采纳 | 基线 120003ms · 降档后 4750ms | `{"thinking":{"type":"disabled"}}` | 基线 120 秒超时而候选 4.9 秒成功 —— 不加参数这个模型没法用于翻译。 ⚠️ 这一轮同时暴露了工具的一个判断错误并据此修掉：它按「基线一次都没成功」建议了 unreachable，而五个候选明明成功了。基线失败不等于端点打不通 —— 候选成功时那是「基线本身不可用」，是 adopted 的**最强**证据，不是欠条。 |
| `doubao-seed-translation-250915` | 2026-08-21 | ⚠️ 打不到 | — | — | 翻译专用模型（与 qwen-mt 同类），账号里未开通：「Your account … has not activated the model」。**用户 2026-08-21 明确决定暂不开通**，所以这不是一张待办欠条，而是一个已作出的选择 —— 记在这里是为了下一个人不要再去追它。（若将来开通：通用模型上那个 120 秒基线说明这一档很可能便宜且快得多，而它也可能像 qwen-mt 一样有自己的请求契约，需要单独做形状。） |
| `(历史记录：三次问错问题)` | 2026-08-20 | ⚠️ 打不到 | — | — | 真因是**账号未开通模型**，不是 key 或 id 有问题：「Your account … has not activated the model doubao-seed-translation-250915」。 排查路径值得记下来，因为我前两次都问错了问题：① 一开始凭印象猜 id（doubao-seed-1.6 / doubao-pro-32k），全是 404 —— 而豆包的id 用**连字符不用点**，且要带日期后缀；② 直到去打 GET /api/v3/models 才拿到真实目录（130 个，未下线 61 个）——**同样的教训 kimi 那次已经教过一遍：先问 API 它有什么，别猜**；③ 用目录里的 name（doubao-seed-2-1-turbo）仍 404，要用 id（…-260628）才换来那句「has not activated」。⚠️ /models 列的是目录（能看见），不等于已开通（能调用）。 待用户在控制台开通后重测；建议优先 doubao-seed-translation-250915（翻译专用模型，与 qwen-mt 同类）与 doubao-seed-2-1-turbo-260628（通用快档，做基线对照）。 |

### `api.moonshot.cn`

| 模型 | 日期 | 结局 | 数字 | 采纳的参数 | 说明 |
|---|---|---|---|---|---|
| `moonshot-v1-8k` | 2026-08-21 | 🟣 继承 | — | `{"thinking":{"type":"disabled"}}` | 同厂不同域，与 api.moonshot.ai 共享 model-params 行。源端实测：基线两次里饿死一次，thinking:disabled 后思考 1999→1 tok、快约 8 倍。本域按同结论处理，直到拿到 .cn 的 key 实测。 ⚠️ 另有一个**未决**的问题：国际站的 moonshot-v1-8k 已下架，本域的 defaultModel 仍是它 —— 那个值没有 key 可验，改与不改都是猜，所以保持原样并记在这里。 |

### `api.moonshot.ai`

| 模型 | 日期 | 结局 | 数字 | 采纳的参数 | 说明 |
|---|---|---|---|---|---|
| `kimi-k2.6` | 2026-12-16 | ✅ 采纳 | 基线 27275ms · 思考 1999tok · 降档后 3348ms | `{"thinking":{"type":"disabled"}}` | 基线会饿死/33.6s 思考 1407 tok，只有 thinking:disabled 有效（快 6.6–8 倍）。2026-12-16（BEL-386）现网复测发现服务端新增固定温度约束：发默认 temperature:0.3 直接 HTTP 400（"invalid temperature: only 0.6 is allowed for this model"，kimi-k3 同报）；在 kimi-fixed-temp 设 temperature:false 省去温度后，kimi-k2.6（5.0s / 思考 1 tok，三契约 4/4 通过）与 kimi-k3（1.9s / 思考 0）均恢复 HTTP 200。 |
| `moonshot-v1-8k` | 2026-08-21 | ⚠️ 打不到 | — | — | 404 Not found the model moonshot-v1-8k or Permission denied —— 该型号已从国际站下架。这一行记的不是参数结论，是「注册表默认模型失效」这个事实本身。 |

### `1320551096-7zvs1q2ggu.ap-beijing.tencentscf.com`

| 模型 | 日期 | 结局 | 数字 | 采纳的参数 | 说明 |
|---|---|---|---|---|---|
| `qwen-plus` | 2026-10-01 | 🔵 可达（参数未扫） | 基线 100ms | — | 中国版额度的境内中继；额度翻转（grant.china.ready）依赖它。延迟从境内量（判据 <1 s）。2026-11-16 迁到新 trigger（本行 host），控制面 100 ms 基线沿用旧函数，**参数层面一次都没扫过** —— 它转发的是 qwen-plus，参数结论在 dashscope 那一行 |

---

怎么增补：新平台/新模型跑 `node scripts/capability-probe.js <平台>`（横扫可达性），
要调参数跑 `/perf-tune` → `node scripts/perf-probe.js`（纵扫参数）。两者都产出可直接
粘进台账的草稿。台账变了之后重跑本生成器。
