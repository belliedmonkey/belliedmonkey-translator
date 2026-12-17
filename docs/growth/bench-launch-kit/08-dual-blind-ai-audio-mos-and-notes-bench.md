# Launch Post #08: Dual Cross-Vendor Blind AI-Audio MOS + Catching a 50% Cloud TTS Ghost-400 Bug & Auditing 144 AI Sentence-Notes Cards

- **Primary Visuals**: `bench/results/charts/bm-model-m4-tts.svg` + `bench/results/charts/bm-learn-l1.svg` (2× Retina PNGs via `npm run bench:export-png`)
- **Live Interactive Dashboards**: [`https://belliedmonkey.cc/benchmarks`](https://belliedmonkey.cc/benchmarks) (Global) · [`https://belliedmonkey.com/benchmarks`](https://belliedmonkey.com/benchmarks) (China edition)
- **Source Evidence**:
  - [`docs/qa/experiments/bm-bench-m4-ai-mos-20261217/REPORT.md`](../../qa/experiments/bm-bench-m4-ai-mos-20261217/REPORT.md) (`BEL-394`)
  - [`docs/qa/experiments/bel406-tts-investigation-20261217/REPORT.md`](../../qa/experiments/bel406-tts-investigation-20261217/REPORT.md) (`BEL-406`)
  - [`docs/qa/experiments/bm-bench-l1-learn-20261216/REPORT.md`](../../qa/experiments/bm-bench-l1-learn-20261216/REPORT.md) (`BEL-398`)
  - [`docs/model-recommendations.md`](../../model-recommendations.md) & [`test/bel406-notes-rec.test.js`](../../../test/bel406-notes-rec.test.js)
- **Channels**: Hacker News · X (EN thread) · Reddit (`r/LocalLLaMA`, `r/MachineLearning`, `r/ExperiencedDevs`) · V2EX · 知乎 · 掘金

---

## English Version (Deep-Dive Post — HN / Reddit / X)

### Hook / Title
**We Tested 9 Multimodal LLMs as Blind TTS Audio Judges (7 Failed), Built a Reference-Blind Dual AI-Audio MOS Protocol (`ρ = 1.00` vs RT-ASR), Forensically Isolated a 50% Singapore `istio-envoy` TTS HTTP 400 Bug (`54.2% → 100%`), and Audited 144 AI Sentence-Notes Cards**

### Part 1: Why 7 of 9 Multimodal Audio Models Fail as TTS Judges — and How Two-Stage Blind AI-Audio MOS Works (`BEL-394`)

Round-Trip ASR (`0% WER`) is great for catching dropped words, yet blind to prosody, currency symbols, and foreign accents. Human listening panels take weeks. Can multimodal audio LLMs act as a reproducible perceptual bridge — **while keeping `mosHumanReview = 0` strictly separated so AI scores never impersonate human listeners**?

Before spending a cent on our **44 `-16 LUFS` loudness-normalized tracks and 36 pairwise A/B matchups** across 6 shipped TTS channels (`bench/results/models/tts-mos-blind-manifest.json`), we built a **4-clip Audio-Verification Gate** with known ground-truth defects (`M4-07` chatbot hallucination, `M4-08` English voice mangling Mandarin, `M4-28` Piper mangling mixed EN/ZH numbers, `M4-37` clean Mandarin control) and probed **9 multimodal audio models**:

- **7 of 9 candidates were disqualified on the spot**:
  - `qwen3.8-omni-flash` & `mistralai/voxtral-small-24b-2507`: when given the reference text in the same prompt, strong language priors overwrote what was actually in the waveform — scoring mangled English-accented Chinese `4.0–5.0`.
  - `cn:qwen3-omni-flash` & `openai/gpt-audio-mini`: transcribed the chatbot hallucination verbatim (`"Of course, the express train leaves..."`) — and *still* gave it `5.0/5.0`!
  - `openai/gpt-audio`: translated clean Chinese audio into English and flagged the normal Mandarin control as a `1.5` hallucination.
  - `meta/muse-spark-open`: returned `[No audio waveform provided]`; `thinkingmachines/inkling-small` starved `max_tokens` with empty output.
- **2 independent cross-vendor judges passed — with `0/6` vendor overlap against our 6 TTS engines** (Apple, sherpa-onnx/Piper, Alibaba/Qwen ×2, Deepgram, OpenAI):
  - **Judge A**: `google/gemini-3.7-flash` (Google)
  - **Judge B**: `xiaomi/mimo-v2.6-pro` (Xiaomi)

#### The Key Methodological Fix: Reference-Blind Waveform First
Giving a multimodal model the reference text alongside the audio leaks its language prior into its ears. Splitting single-clip scoring into two stages solved it:
1. **Stage 1 (Reference-Blind Acoustic Audit)**: Send ONLY the `-16 LUFS` MP3 — **zero reference text, zero language hint**. The judge must transcribe/transliterate what it literally hears (`"Gu hau yi si, xing men ku ji chan..."`) and score `naturalness`, `prosody`, and `acoustic_cleanliness`.
2. **Stage 2 (Text-Only Alignment Adjudication)**: Compare the judge's own Stage-1 blind transcript against the reference text to score `pronunciation_fidelity`, ITU-T P.800 `overall_mos`, and fixed defect tags.
3. **Order-Swapped Pairwise A/B (`36` pairs × `2` judges)**: Judge A hears `(A, B)`, Judge B hears `(B, A)`, neutralizing order bias.

#### Measured Results (`$0.230632` BYOK · `$0.00` Free Credit · `aiAudioMosReview = 44` · **`mosHumanReview = 0`**)

| TTS Channel | Tier | `n` | **AI-MOS (`±SE`)** | **AI A/B Win (`W-L-T`)** | Wave 1 RT-ASR Accuracy | TTFA P50 |
|---|---|---:|---:|---:|---:|---:|
| **DashScope CN `qwen3-tts-flash`** | Cloud CN BYOK | 8 | **3.944 ± 0.232** | 57.69% (`15W-11L-0T`) | 98.75% | 1,821 ms |
| **QwenCloud Global `qwen3-tts-flash`** | Cloud Global BYOK | 5 *(pre-BEL-406)* | **3.790 ± 0.235** | 40.00% (`8W-12L-0T`) | 97.33% | 2,136 ms |
| **macOS `AVSpeechSynthesizer`** | On-Device (`$0`) | 8 | **3.594 ± 0.206** | **80.77%** (`21W-5L-0T`) | 97.04% | **412 ms** |
| **OpenRouter `openai/gpt-audio-mini`** | Cloud Global BYOK | 8 | **3.500 ± 0.346** *(ex-hallucination **3.821**)* | 54.17% (`13W-11L-0T`) | 88.72% | 711 ms |
| **Piper VITS (`sherpa-onnx` local)** | On-Device (`$0`) | 7 | **2.986 ± 0.252** | 27.27% (`6W-16L-0T`) | 78.57% | **371 ms** |
| **OpenRouter `deepgram/aura-2`** | Cloud Global BYOK | 8 | **2.563 ± 0.494** *(EN 3.72 / FR 4.25 / ZH 1.10)* | 34.62% (`9W-17L-0T`) | 60.41% | 518 ms |

- **Inter-judge reliability**: `Spearman ρ = 0.6819`, `Pearson r = 0.7878` (pronunciation fidelity `r = 0.8623`), `87.18%` within `≤ 1.0` MOS point, opposite-order A/B agreement **`75.00%`** (`27/36`, `Cohen's κ = 0.5061`).
- **Correlation with objective RT-ASR**: Clip-level `Spearman ρ = 0.7098` (`r = 0.8736`); **channel-level (`n=6`) `Spearman ρ = 1.0000`** (`r = 0.9682`) — all 6 channels ranked in exact agreement!
- **5 real perceptual defects caught despite `0.0% WER`**:
  1. `qwen3-tts-flash` (CN & Global) silently dropped `$` in `"$29.99 to $19.99"` (reading bare `"29.99"`), whereas `$0` `macOS AVSpeech` read `"twenty-nine dollars and ninety-nine cents"`. Both judges caught it; RT-ASR scored both `0% WER`.
  2. `deepgram/aura-2` mispronounced `"dropped"` as `"drubbed"` (`0% WER`).
  3. **Absolute MOS vs A/B scissors**: `$0` `macOS AVSpeech` ranked #3 in absolute MOS (`3.594`, slightly robotic) yet won **`80.77%`** of pairwise A/B (`21W-5L`) because it never hallucinated, never dropped `$`, and handled French/numbers cleanly.
  4. `openai/gpt-audio-mini`'s single escaped chatbot reply (`M4-07`) dragged its channel mean by `-0.321` (`3.821 → 3.500`) and went `0W-8L` across 4 A/B pairs.
  5. `macOS Tingting` misread `"重新跑一次"` as `"重心"` (`zhòngxīn`), and `DashScope Cherry` read `"CPI-U"` as `"CPI减U"`.
- **Honest limitations**: **`mosHumanReview = 0`** (AI-Audio MOS is explicitly isolated under `aiAudioMos*` fields; human blind player stays ready), and Judge A refused `5/44` benign Stage-1 clips (`HTTP 403 SAFETY` or `$0` empty output), logged honestly in `judgeFailures` with zero fabricated scores (36/36 A/B pairs completed normally).

---

### Part 2: Forensic Probe of the 50% Singapore `istio-envoy` Ghost-400 Bug (`54.2% → 100.0%`) & `0.70×` Guard (`BEL-406`)

Wave 1 (`BEL-394`) caught `maas.qwencloudapi.com` failing **`11/24` (`45.83%`)** of valid `qwen3-tts-flash` requests with `HTTP 400: Invalid voice specified`. Before writing a line of retry code, we ran **controlled Experiments A, B1a, B1b, B2, B3, B4, B5, and C across `148` total raw live calls** (`$0.010324` BYOK / `$0.00` free credit):

- **Falsified every client payload theory**: adding `language_type: "Auto"` (`50.0%` 400), explicit language (`75.0%` 400), SSE header `X-DashScope-SSE: enable` (`75.0%` 400 — proving our hosted `bt-relay` path hits the exact same upstream defect, so `BEL-235` stays frozen!), lowercase or legacy voices (`30.0%` 400), and `dashscope-intl.aliyuncs.com` (`0/1`) all failed identically.
- **Beijing control (`dashscope.aliyuncs.com`)**: **`28/28` (`0.0%` 400)** across two days.
- **Root cause**: Both global hosts terminate at Singapore (`ap-southeast-1`) `server: istio-envoy` (`x-dashscope-call-gateway: true`), where per-request load balancing sends ~50% of calls to broken backend replicas (`165–625 ms`, `$0` billed). Re-issuing the identical request hits a healthy replica with independent `p ≈ 0.50–0.60` (`1 - 0.5^k` binomial curve verified in Experiment C).
- **Surgical fix (`extension/learn/tts.js`, PR `#842`)**: Bounded immediate retry (`dashscopeVoiceRetries: 5`, jittered `120ms × (attempt+1)`) strictly scoped to `fmt === 'speech-dashscope' && status === 400 && !gcode` + valid voice + `InvalidParameter` / `invalid voice specified`, under the single existing `20s` deadline and never mutating the voice.
- **Live Before → After (all 24 Track-S items through `LearnTTS.getAudio()`)**: **`13/24 (54.17%) → 24/24 (100.00%)`** valid 24kHz `RIFF` WAV (`40` raw attempts / `16` transient 400s transparently recovered; wall clock P50 `2,800 ms`, max `3,893 ms`).

In the same PR, we closed `BEL-394`'s **`0.70×` short-answer escape** on `openai/gpt-audio-mini` (`"Excuse me, could you tell me which platform...?"` → `"Of course! The express train leaves from Platform 3."`) inside `extension/content/request-shape.js:parseAudioSse` via three orthogonal guards (unprompted conversational opener regex across EN/ZH/JA/KO, raised recall floor `0.45 → 0.62` for `>=20` letters, and shorter/equal-length question-turned-answer anchor guard): **`13/13` TDD**, **`0/24`** verbatim false positives, and live OpenRouter verification (`$0.003967`) blocking `tts-sc-en-01` & `tts-tr-chat-en-01` while passing `$29.99`/`10⁻¹²` verbatim WAVs.

---

### Part 3: Auditing 144 AI Sentence-Notes Cards — Why Strict Substring Rejection Would Have Been a Mistake (`BEL-406` Item 4)

In `BM-Learn L1.2` (`6` live BYOK models × `24` frozen EN/JA/ZH sentences = **`144` live cards**, `$0.043174` BYOK, **`humanAuditCount = 0`**):
- Every model achieved **`100%` JSON first-pass validity** and **`0/36` Safari `und` wrong-side errors**.
- Yet `49/144` cards failed strict exact-substring matching (`checkStrictSourceGrounded`) while passing production `LearnNotes.notesMatchSentence` (`some()`).

Should we tighten `notesMatchSentence` from `some()` to `every()`? **Before changing a line, we built a deterministic grounding taxonomy (`eval/bench/runners/learn.js`) and audited all frozen archived `ungroundedSamples` in `bench/results/learn-v1.json` (`test/bel406-notes-rec.test.js`)**:
- **`18/18` archived sample cards (`23/23` entries, `0` wrong-side or hallucinated entries)** were **100% benign learner value**:
  - Discontinuous collocation/grammar frames: `"Not only ... but also ..."`, `"与其……不如……"`, `"どれほど〜たところで"`, `"～が追いつかない"`.
  - Dictionary-form lemmas of inflected Japanese/English verbs: `"信頼を懸ける"` (in `"信頼を懸けて"`), `"見通す"` (`"見通せない"`), `"levy a charge"` (`"levy a peak-hour charge"`).
- **Verdict**: Keep `notesMatchSentence` as `some()` (tightening to `every()` would silently discard `12.5%–54.2%` of valid paid BYOK calls and strip out the exact correlative idioms learners need; `LearnModel.clozeTargets()` already safely skips non-verbatim targets).
- **Independent AI Sentence-Notes Recommendations shipped (`PR #843`)**: Rather than disturbing China's `qwen.defaultModel = 'qwen-plus'` (which protects M2 `P_SEG` `+22.2pp` and China's free-credit relay contract), we added a dedicated `capability: 'notes'` axis to `build/recommend.config.js` & `docs/model-recommendations.md`:
  - **Pareto best (Global & China)**: `deepseek-v4-flash` — **`1,682 ms` P50** (`3.95×` faster than `qwen-plus`), **`$0.164/1k` cards**, `75.0%` strict cards (`93.8%` entries).
  - **Highest strict grounding (same DashScope key)**: `qwen3.8-max` — **`87.5%` strict cards (`98.0%` entries)**, `5,314 ms`, `$0.404/1k`.
  - **Cheapest (same DashScope key)**: `qwen3.8-flash` — **`$0.040/1k` cards** (`2.7×` cheaper), **`2,701 ms`** (`2.46×` faster than `qwen-plus`).

> Provenance: Self-measured · Date: 2026-12-17 · Dataset Tracks: Track-P / Track-S · `compositeScore=null` · `freeCreditSpendUsd=0` · M4 AI-MOS `aiAudioMosReview=44` / `36` pairs (`$0.230632` BYOK, **`mosHumanReview=0`**) · BEL-406 live probes `$0.010324` BYOK · L1.2 AI Notes `144` cards (`$0.043174` BYOK, **`humanAuditCount=0`**) · `realUserFailureSamples=0`.

---

## 中文版（深度工程复盘 — V2EX / 知乎 / 掘金）

### 标题候选
1. **我们筛了 9 款多模态模型当 TTS 盲听评委（淘汰 7 款），顺手抓出新加坡 `istio-envoy` 50% 幽灵 HTTP 400 并审计了 144 张 AI 句子解析卡**
2. **用双盲 AI 音频评委补齐 `0% WER` 的听感盲区 + 一次花 `$0.01` 破案 50% 云端 TTS 故障的实录（`BEL-394` / `BEL-406`）**

### 一、为什么 9 款多模态音频模型里 7 款当不好 TTS 评委？（`BEL-394`）

测 TTS 光看 Round-Trip ASR 的 `0% WER` 不够，但请真人工盲听周期太长。能不能用多模态音频大模型做可复现的听感桥接——同时**严守 `mosHumanReview = 0`，绝不拿 AI 打分冒充人类听众**？

在跑满 **44 条 `-16 LUFS` 归一化音频 + 36 组配对 A/B** 之前，我们先拿 4 条已知真缺陷音频（聊天幻觉、英文音色洋腔乱读中文、中英混读数字崩坏、正常中文对照）做准入门禁，筛了 9 款模型：
- **当场淘汰 7 款**：把参考文本和音频塞在同一轮里时，`qwen3.8-omni-flash`、`voxtral-small-24b` 的语言先验直接覆盖耳朵，给洋腔乱调的中文打了 `4.0–5.0`；`gpt-audio-mini` 和 `cn:qwen3-omni-flash` 逐字听写出了聊天幻觉却依然打 `5.0`；`gpt-audio` 甚至把正常中文翻成英文并误杀为 `1.5` 分幻觉。
- **最终入选 2 位且与 6 路被测 TTS 引擎 `0/6` 厂商重叠**：**`google/gemini-3.7-flash`**（Google）+ **`xiaomi/mimo-v2.6-pro`**（Xiaomi）。
- **核心破局：两阶段「去参考文本先验污染」协议** —— 第一阶段**只给纯波形，零参考文本、零语种提示**，逼评委如实听写并评自然度/韵律；第二阶段纯文本比对盲听转写与参考文本；配对 A/B 采用 `(A, B)` 与 `(B, A)` 正反序对调消除位置偏置。

**实测结果（主跑 `$0.230632` BYOK / `$0.00` 免费额度 / `aiAudioMosReview=44` / `mosHumanReview=0`）**：
- 双评委一致性：`Spearman ρ = 0.6819`、`Pearson r = 0.7878`、正反序 A/B 一致率 **`75.00%`**（`κ = 0.5061`）；与客观 RT-ASR 准确率的**引擎级排序 `Spearman ρ = 1.0000`**（6 路全序完全一致）！
- 单条 AI-MOS：DashScope 中国版 `qwen3-tts-flash` **`3.944`** > QwenCloud `3.790` > `$0` `macOS AVSpeech` **`3.594`**（配对 A/B 胜率 **`80.77%`**，`412ms` TTFA）> `gpt-audio-mini` `3.500`（除单条幻觉 `3.821`）> `Piper` `2.986` > `Aura-2` `2.563`（EN `3.72`/FR `4.25` vs ZH `1.10`）。
- **抓出 5 处 `0% WER` 漏掉的真实听感缺陷**：`qwen3-tts-flash` 英文吞掉美元符号 `$`（把 `$29.99` 读成裸 `29.99`）；`aura-2` 把 `dropped` 读成 `drubbed`；`macOS Tingting` 把「重新」读成「重心」；`Cherry` 把 `CPI-U` 读成「CPI减U」；以及 `gpt-audio-mini` 单条幻觉拖低全局 `-0.321` 且在 A/B 中吞下 `0W-8L`。
- **诚实披露**：`mosHumanReview = 0`；Judge A 在无参考 Stage 1 对 `5/44` 条无害技术短句误拒（`HTTP 403 SAFETY` 或空正文），全部记入 `judgeFailures`，未伪造任何分数。

### 二、花 `$0.01` 破案新加坡 `istio-envoy` 50% 幽灵 HTTP 400（`54.2% → 100.0%`）与 `0.70×` 短答封堵（`BEL-406`）

Wave 1 抓出 QwenCloud 国际版 `maas.qwencloudapi.com` 在 24 条标准语料上高达 **`11/24`（`45.83%`）** 返回 `HTTP 400: Invalid voice specified`。我们没拍脑袋加重试，而是先跑了 A/B1–B5/C 控制变量实验（累计 148 次原始调用，`$0.010324` BYOK）：
- 证伪了所有客户端载荷假说：加 `language_type: "Auto"`（`50%` 400）、显式语种（`75%` 400）、SSE 模式（`75%` 400，同时实锤托管中继同病，因此 `BEL-235` 继续冻结）、换音色/大小写（`30%` 400）与 `dashscope-intl.aliyuncs.com` 全都复现；而北京 `dashscope.aliyuncs.com` 对照 **`28/28`（`0.0%` 400）** 100% 健康。
- 实锤根因：新加坡（`ap-southeast-1`）`istio-envoy` 网关按请求负载均衡，把约 50% 请求打到音色许可校验异常的下游副本（`165–625ms`，不计费）。同载荷重试服从独立二项恢复 `1 - 0.5^k`。
- 修复与复验（`extension/learn/tts.js`，PR `#842`）：仅对 `speech-dashscope` 的合法音色 + 非额度错误 + `InvalidParameter / invalid voice specified` 做最多 `5` 次有界短退避重试（绝不串音色、严格受原 20 秒总超时约束）。全量 24 条端到端 `LearnTTS.getAudio()` 从 **`13/24 (54.17%) → 24/24 (100.00%)`** 合法 WAV（P50 `2,800ms`）。
- 同步在 `extension/content/request-shape.js:parseAudioSse` 补齐三道正交护栏（跨 EN/ZH/JA/KO 对话开场白正则、长句召回下限 `0.45 → 0.62`、等长/偏短问转答守卫），封死 `gpt-audio-mini` 的 `0.70×` 逃逸，TDD `13/13` 且 `0/24` 正常句误杀。

### 三、审计 144 张 AI 句子解析卡：为什么不能一刀切收紧校验，而应该把「解析模型推荐」独立出来（`BEL-406` Item 4）

`BM-Learn L1.2` 实测 6 款模型 × 24 句 = `144` 张卡（`$0.043174` BYOK，`humanAuditCount = 0`）：全部达到 `100%` JSON 首通与 `0/36` Safari `und` 错边，但有 `49/144` 张未通过严格逐字子串检查。

我们在 `eval/bench/runners/learn.js` 写了确定性扎根分类器，回头审计 `bench/results/learn-v1.json` 归档的全部非逐字样本（`test/bel406-notes-rec.test.js`）：**`18/18` 张样本卡（`23/23` 词条，`0` 条幻觉或错边泄露）全部是学习者最需要的高价值内容**——包括不连续搭配框架（`"Not only ... but also ..."`、`"与其……不如……"`、`"どれほど〜たところで"`）与日/英语动词词典原型（`"信頼を懸ける"`、`"見通す"`、`"levy a charge"`）。若盲目把 `notesMatchSentence` 从 `some()` 收紧为 `every()`，会误杀 `12.5%–54.2%` 的付费有效调用。

因此 PR `#843` 保留 `some()` 校验与国内 `qwen.defaultModel = qwen-plus`（保住 M2 `P_SEG` `+22.2pp` 与国内免费额度中继契约），同时在 `build/recommend.config.js` 和 `docs/model-recommendations.md` 正式新增独立的 **`notesProvider` / `notesModel` 句子解析推荐轴**：
- **综合帕累托最优（国际 & 中国）**：`deepseek-v4-flash` —— P50 **`1,682 ms`**（比 `qwen-plus` 快 `3.95×`）、**`$0.164/千卡`**、严格扎根 `75.0%`（词条 `93.8%`）；
- **同把 DashScope Key 最高严格扎根**：`qwen3.8-max` —— **`87.5%`** 卡 / **`98.0%`** 词条（`5,314 ms`，`$0.404/千卡`）；
- **同把 DashScope Key 最省最快**：`qwen3.8-flash` —— **`$0.040/千卡`**（便宜 `2.7×`）、**`2,701 ms`**（快 `2.46×`）。

> 数据口径：Self-measured（自测）· Date: 2026-12-17 · Dataset Track: Track-P / Track-S · `compositeScore=null` · `freeCreditSpendUsd=0` · M4 AI-MOS `aiAudioMosReview=44` 条 / `36` 对（`$0.230632` BYOK，**`mosHumanReview=0`**）· BEL-406 探针 `$0.010324` BYOK · L1.2 AI 解析 `144` 卡（`$0.043174` BYOK，**`humanAuditCount=0`**）· `realUserFailureSamples=0`。
