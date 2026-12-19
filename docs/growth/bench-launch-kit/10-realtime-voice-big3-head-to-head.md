# Launch Post 10: We Benchmarked Soniox vs. Gemini Live vs. OpenAI GPT Realtime on the Exact Same 91 Audio Clips — And Caught 6 Brutal Production Pitfalls

- **Visual Assets (2× Retina PNG via `npm run bench:export-png`)**:
  - Chart 1: `bench/results/charts/bm-realtime-big3-pareto.svg` (`2080×1176` PNG — Quality × Cost × Continuity Cliff)
  - Chart 2: `bench/results/charts/bm-realtime-big3-pitfalls.svg` (`2040×1292` PNG — 6 Real-World Pitfalls Matrix)
- **Source Records**: `bench/results/models/realtime-big3-v1.json`, `docs/qa/experiments/bm-bench-realtime-big3-20261218/REPORT.md`, `models/soniox-stt-rt-v6.md`, `models/gemini-live-1.md`, `models/gemini-4-live-translate.md`, `models/openai-gpt-realtime-translate.md`, `models/openai-gpt-realtime-2.1-mini.md`
- **Target Channels**: X Thread (EN), X Thread (ZH), Hacker News (`Show HN` / Tech Deep-Dive), V2EX / 知乎
- **Honesty & Disclosure Mandate (DO NOT REMOVE WHEN POSTING)**:
  - Self-measured (`$5.92` BYOK actual / `$6.31` conservative `<= $8.00`, `$0.00` product free credit).
  - **`semanticHumanReview = 0`, `qualityPass = false`, `compositeScore = null`**: Beyond calibrated dual OpenRouter LLM judges (`gpt-4.1-mini` + `qwen3-235b`), the **36-item (191-candidate) shuffled blind audit was conducted by an isolated read-only AI reviewer** (zero visibility into vendor identities; `89.0%` exact agreement / `κ = 0.779` vs dual judges) — explicitly disclosed as AI blind review, NOT native human review.

---

## A. X / Twitter Thread (English — attach `bm-realtime-big3-pareto.png` on Tweet 1, `bm-realtime-big3-pitfalls.png` on Tweet 2)

**1/**
Everyone keeps telling us to replace our `$0.05/hr` on-device ASR + LLM live translation cascade with cloud Realtime APIs: **Soniox `stt-rt-v6`**, **Google `gemini-live-1` / `4-live-translate`**, or **OpenAI `gpt-realtime-translate` / `2.1-mini`**.

So we spent `$5.92` and ran ALL of them head-to-head on the exact same 91 frozen 16kHz audio clips (incl. 10m/15m continuous streams, 5dB noise, real HK Cantonese, prompt injections, & silence probes).

The real-world results broke almost every vendor claim. 🧵👇

**2/**
**Surprise #1: Dedicated simultaneous S2S models got crushed by general models — AND faked their TTFA.**
- OpenAI `gpt-realtime-translate` (`$2.04/hr`) ranked **dead last**: **30.0% (18/60)** strict dual-judge pass (**28.1%** on our isolated blind review), 3 silent empty drops, **0%** on code-switching.
- Worse: it streams **all-zero silent PCM frames starting at `556 ms` p50**! Gate by RMS > `-45 dBFS` and true voiced TTFA is **`3,044 ms` (5.5× slower)**.
- Google `gemini-4-live-translate` (`$2.21/hr`) scored **50.0%** on the 40-item gap slice (**10%** Cantonese, **4/8** alignment-corrected / `2/8` raw on 10m `zh→en`).

**3/**
**Surprise #2: `gemini-live-1` won short clips by a landslide — then collapsed completely on continuous lectures.**
- Short clips: **#1 by far** (**81.7%** dual-judge, **90.6%** isolated AI blind review `4.53/5`, **70%** on real Hong Kong Cantonese — the ONLY cloud model that actually understood Cantonese!).
- 10m & 15.3m continuous streams: **0/8** sampled pass on BOTH! Because it's turn-based with barge-in, every new sentence **chops off the tail of the previous translation** (`6/7` blind defects were `truncation_barge_in`, 2nd-half output ratio dropped to `0.596`).

**4/**
**Surprise #3: `gemini-live-1`'s "95% implicit cache" hit 67.3% in real 15m streaming — and spiked to `$7.48/hr`!**
- At 24.8K–27.0K tokens, it hit **4 full `0%` cache-miss spikes (`$0.066–$0.072` per 8s turn)**, pushing 15m cost to **`$5.41/hr`** and min 10–15 marginal cost to **`$7.48/hr`** (`134×` our on-device cascade).
- Also: `TEXT` modality is hard-rejected with WS `1007`, and pausing audio triggers a silent WS `1008` drop at **`120.36s`** with `goAwayFired = false`.

**5/**
**Surprise #4: OpenAI `gpt-realtime-2.1-mini` in TEXT-ONLY mode (`S2T`) was the cloud sleeper winner — with a hidden `inAudio` billing trap.**
- With `output_modalities: ["text"]` + `interrupt_response: false`: **63.3%** Core 60 (**72.0%** excl. Cantonese), **14/14 (100%)** Taiwan `zh-TW` terms, **0/6** chat drift, **95.8%** Prefix Cache on 10m streams (`83.3%` EN pass), and **`$0.45/hr`** on short clips (crushing its own S2S audio mode `42.3%` @ `$2.13/hr`!).
- **The catch**: GA `token_limits.post_instructions: 3000` fired **0 truncations** in 10m because `inText` peaked at `2,901` while `inAudio` grew to **`4,710`** — silently lifting 10m cost from `$0.45` → `$0.80/hr`, plus 2 pause hallucinations (`"Shh, keep quiet"`).

**6/**
**Surprise #5: Soniox `stt-rt-v6` (`$0.12–$0.18/hr`) is the cloud streaming STT stability king — with 3 sharp edges.**
- Pure STT across 68 clips: **6.75%** error (EN `2.46%`, ZH `2.08%`, 8-lang LID **100%**, SNR 5dB `5.14%`), **0 disconnects & 0.00% drift across 15.3m**.
- **3 pitfalls**:
  1. Real HK Cantonese: **0/10** (`yue-hk-02` mis-LID'd as **Vietnamese**, like OpenAI-Translate; Gemini-4-Tr mis-LID'd `yue-hk-01` as Vietnamese and `yue-hk-02` as Thai).
  2. `zh-TW`: API `400 Invalid language` → 100% Simplified leak.
  3. Idle 21.4s without keepalive → `408`; 5s keepalive recovers in `536ms` but **bills 100% of wall-clock silence**.

**7/**
**Methodological transparency & what we're shipping:**
- Our `$0.011–$0.087/hr` **on-device ASR + BYOK LLM + on-device AVSpeech** cascade stays our default: **0 bytes of audio leave your device**, `$0` silence, no 120s drops, no barge-in chopping, works identically globally & in China.
- **Full disclosure**: `semanticHumanReview = 0`, `qualityPass = false`. Our 36-item (191-candidate) shuffled blind audit was performed by an **isolated read-only AI reviewer** (zero vendor visibility; `89.0%` agreement / `κ = 0.779` vs dual OpenRouter judges), NOT native human reviewers.
- Full JSON ledger, model rejections & audio recipes (open-source GPL-3.0):
  https://github.com/belliedmonkey/belliedmonkey-translator/blob/main/docs/qa/experiments/bm-bench-realtime-big3-20261218/REPORT.md

---

## B. X / Twitter 推文串（中文 — 第 1 条配 `bm-realtime-big3-pareto.png`，第 2 条配 `bm-realtime-big3-pitfalls.png`）

**1/**
一直有人问我们做开源实时翻译器（大肚猴翻译），为什么不用现成的云端实时语音三巨头：**Soniox `stt-rt-v6`**、**Google `gemini-live-1` / `4-live-translate`**、**OpenAI `gpt-realtime-translate` / `2.1-mini`**？

我们干脆花了 `$5.92`（零免费额度），把 3 家 6 种模式拉到**同一套 91 条冻结音频**（含 10/15 分钟长流、5dB 强噪、香港真人粤语、提示词注入、静默/120s 空闲探针）上同场硬刚。

实测拆出了 **6 个厂商文档绝不会写、但上线必炸的硬坑** 🧵👇

**2/**
**反常识 #1：两款标榜「专用同传」的平价 S2S 模型，质量反而全场垫底，还藏着 556ms 首音假象**
- OpenAI `gpt-realtime-translate`（`$2.04/hr`）Core 60 双盲全通仅 **30.0%（18/60）**、隔离盲审 **28.1%** 垫底，出现 3 次静默空输出，代码混说 **0%**！
- 更离谱：连上 **556ms** 就开始持续推**全零静音 PCM 包**，按首包算 TTFA 会被骗成 0.56 秒；加 `-45 dBFS` 真有声门控后，真实首字发声是 **3,044ms（慢了 5.5 倍）**。
- Google `gemini-4-live-translate`（`$2.21/hr`）缺口 40 题仅 **50.0%**，粤语 **10%**，维持拒选。

**3/**
**反常识 #2：`gemini-live-1` 短句封神，一进连续播客就雪崩（还飙到 `$7.48/hr`）**
- 短句 Core 60 断层第一：**81.7%** 双盲全通、隔离盲审 **90.6%（4.53/5）**，更是**三巨头里唯一听懂香港真人粤语的（7/10 = 70%）**。
- 可一旦跑 10m/15m 连续演讲，回合制 **barge-in（插话打断）** 会每逢下句开口就拦腰砍断前句译文——10m 与 15m 抽样双盲全跌成 **0/8**，隔离盲审全部 7 处缺陷里 **6 处都是打断截尾**！
- 更炸裂：宣称 95% 的隐式缓存 15 分钟实测只有 **67.3%**，爆发 4 次 0% 全未命中尖峰，把 15m 均价拉爆到 **`$5.41/hr`（第 10–15 分钟边际 `$7.48/hr`！）**；外加 `TEXT` 纯文本模态建连 `1007` 硬拒、停发音频 **`120.36 秒` 零 `GoAway` 强断 `1008`**。

**4/**
**反常识 #3：OpenAI `gpt-realtime-2.1-mini` 纯文本 S2T 是云端最大黑马，但我们也抓出 GA 截断暗坑**
- 配 `output_modalities:["text"]` + `interrupt_response:false`：Core 60 **63.3%**（去粤语 **72.0%**）、**台湾繁中 `zh-TW` 术语 14/14（100%，0 简体泄漏）**、对抗提示词注入 **0/6** 漂移、10m 长流 **95.8%** Prefix Cache 命中且 EN 抽样 **83.3%**，短句仅 `$0.45/hr`（反而吊打自家 S2S 语音模式 `42.3%` @ `$2.13/hr`！）。
- **暗坑**：GA `post_instructions: 3000` 在 10 分钟内 **`0` 次截断**——因为 `inText` 只涨到 `2,901` 恰没超线，而 `inAudio` 已偷偷累到 **`4,710` token**，把 10m 单价从 `$0.45` 拉到 **`$0.80/hr`**；盲审还在长流停顿处抓出 2 次静音幻觉（「嘘——保持安静」/「音频输入」）。

**5/**
**反常识 #4：Soniox `stt-rt-v6`（`$0.12–$0.18/hr`）是云端纯 STT 与超长连接稳态之王，但三硬伤实锤**
- M3 68 项纯 STT 错误率 **6.75%**（EN `2.46%`、ZH `2.08%`、8 语 LID **100%**、5dB 强噪 `5.14%`），**15.3 分钟单连接 0 断线零漂移**，字幕几乎零闪烁。
- **三硬伤**：① 香港粤语 **0/10**（`yue-hk-02` 跟 OpenAI-Translate 一样误判成越南语，Gemini-4 则把粤语误判成越南语/泰语）；② `zh-TW` 接口 **`400` 硬拒**，回退 `zh` 100% 简体泄漏；③ 无 keepalive 静默 `21.4s` 必断 `408`，发 5s keepalive 虽能 `536ms` 恢复，但**按墙钟 100% 持续扣静音费**；15m 自带无前瞻 NMT 2 分钟整段抽样 `0/3`。

**6/**
**我们的工程结论 & 诚实口径声明：**
- 大肚猴默认路线继续死守 **「端侧免费 ASR + 按句 BYOK LLM + 端侧 AVSpeech」**：**`$0.011–$0.087/hr`**（比云端 S2S 便宜 **36–134 倍**）、**音频 0 字节离机**、静音 `$0`、无 120s 踢断、无打断腰斩、全球与国内双区一致。
- 若未来给国际版高阶 BYOK 开云端可选加速，唯一值得看的是 **「Soniox 纯 STT（`$0.12/hr`）+ 现有高质 LLM（客户端静音 >15s 主动断连）」** 或 **`2.1-mini` S2T（收紧截断阈值）**。
- **如实披露盲审口径**：本次 36 条（191 个候选）随机洗牌盲审由**完全隔离的只读 AI 审校代理**在零厂商身份可见下独立完成（与 OpenRouter 双盲裁判一致率 **`89.0%`、`κ=0.779`**），**非真人母语审校**，故全套台账严格保留 `semanticHumanReview=0`、`qualityPass=false`。

全部原始 JSON 台账、拒选档案与复现口径已开源在 GitHub：
https://github.com/belliedmonkey/belliedmonkey-translator/blob/main/docs/qa/experiments/bm-bench-realtime-big3-20261218/REPORT.md

---

## C. Hacker News Submission Draft (`<= 80` chars title)

**Title**: `We benchmarked Soniox, Gemini Live, and GPT Realtime on 91 identical audio clips` *(80 chars)*

**URL**: `https://github.com/belliedmonkey/belliedmonkey-translator/blob/main/docs/qa/experiments/bm-bench-realtime-big3-20261218/REPORT.md`

**Author First Comment (HN Style — Technical, Direct, Radical Honesty)**:
> Hi HN — I'm building an open-source (GPL-3.0) bilingual translator & live interpreter (iOS/macOS/Chrome/Firefox) that defaults to on-device ASR + BYOK text LLM + on-device TTS (`$0.011–$0.087/hr`, zero audio leaving the device).
>
> After users asked why we hadn't switched to cloud realtime APIs (Soniox `stt-rt-v6`, Google `gemini-live-1` / `gemini-4-live-translate`, OpenAI `gpt-realtime-translate` / `gpt-realtime-2.1-mini`), we ran all 6 modes on the exact same frozen 91-clip 16 kHz PCM16 corpus (Core 60 multilingual/code-switching/5–10 dB noise/`-32 dBFS`/real HK Cantonese/prompt-injection/`zh-TW` + 10m & 15.3m continuous streams + 60s silence & 170s idle probes; total API spend `$5.92` BYOK).
>
> Six concrete engineering surprises we wouldn't have known from vendor docs:
>
> 1. **Silent-PCM TTFA mirage**: OpenAI `gpt-realtime-translate` (`$2.04/hr`) starts emitting all-zero PCM frames at `556 ms` p50 — long before any translation exists. Once gated at RMS > `-45 dBFS`, real voiced TTFA is `3,044 ms` (5.5× slower). It also ranked last on quality (`30.0%` Core 60, 3 silent empty drops, `0%` on code-switching).
> 2. **Short-clip king vs. continuous-stream barge-in cliff**: Google `gemini-live-1` crushed short clips (`81.7%` dual-judge, `90.6%` isolated blind review, and the *only* model that understood real HK Cantonese at `70%`). Yet on continuous 10m/15m lectures (~1s pauses), turn-based barge-in chopped off the tail of every previous translation (`0/8` on both 10m and 15m; 6 of 7 blind-review defects were `truncation_barge_in`).
> 3. **Implicit cache hit 67.3% (not 95%) → `$7.48/hr` marginal**: On a 15.3m `gemini-live-1` stream, we saw 4 full `0%` cache-miss spikes (`$0.066–$0.072` per single 8s turn) at 24.8K–27.0K tokens, pushing real 15m spend to `$5.41/hr` and minutes 10–15 marginal spend to `$7.48/hr`. Also `responseModalities: ["TEXT"]` failed immediately with WS `1007`, and stopping audio killed the WS at `120.36s` with `1008` and `goAwayFired = false`.
> 4. **Text-only `gpt-realtime-2.1-mini` (`S2T`) beat its own S2S & dedicated translator — with a subtle `inAudio` truncation trap**: With `output_modalities: ["text"]` + `interrupt_response: false`, it hit `63.3%` (`72.0%` excl. Cantonese), `14/14` Taiwan `zh-TW` terms, `0/6` prompt-injection drift, and `95.8%` Prefix Cache across 10m (`83.3%` EN pass). However, GA `token_limits.post_instructions: 3000` fired `0` truncations in 10 minutes because `inText` reached `2,901` while `inAudio` grew to `4,710`, silently pushing S2T 10m cost from `$0.45/hr` to `$0.80/hr` (and our blind reviewer caught 2 inter-sentence silence hallucinations).
> 5. **Soniox `stt-rt-v6` (`$0.12–$0.18/hr`) is rock-solid pure STT (`6.75%` M3 error, `0` disconnects / `0.00%` drift across 15.3m)** — but failed real HK Cantonese (`0/10`), hard-rejected `zh-TW` (`400`), timed out at `21.4s` idle without keepalive (`408`), and billed 100% of wall-clock silence when sending 5s keepalives.
> 6. **Three vendors mis-LID'd real HK Cantonese as Vietnamese or Thai** (Soniox & `gpt-realtime-translate` turned `yue-hk-02` into Vietnamese; `gemini-4-live-translate` turned `yue-hk-01` into Vietnamese and `yue-hk-02` into Thai).
>
> **Important methodological caveat**: Because I couldn't personally native-grade all 11 languages, our 36-item (191-candidate) shuffled blind audit was executed by an **isolated read-only AI reviewer** with zero access to vendor identities or sealed keys (`89.0%` agreement / `κ = 0.779` against the dual OpenRouter judges). We explicitly keep `semanticHumanReview = 0` and `qualityPass = false` in the public ledger rather than claiming human review. Happy to answer questions on the WebSocket traces, truncation math, or on-device cascade trade-offs!

---

## D. 中文长帖底稿（V2EX / 知乎）

**标题**：花了 `$5.92` 同场硬刚 Soniox、Gemini Live 与 OpenAI GPT Realtime（91 条音频 + 15 分钟耐久），拆出 6 个厂商文档不写的硬坑

*(正文直接引用 [`docs/qa/experiments/bm-bench-realtime-big3-20261218/REPORT.md`](../../qa/experiments/bm-bench-realtime-big3-20261218/REPORT.md) §1–§3 与上方中文推文要点，附 `bm-realtime-big3-pareto.png`、`bm-realtime-big3-pitfalls.png`，末尾显著保留「36 条随机洗牌盲审由隔离只读 AI 审校完成、非真人母语审校，`semanticHumanReview=0`、`qualityPass=false`」的诚实声明。注意：面向中国大陆渠道介绍大肚猴翻译产品时，仅强调端侧免费级联与国内合规可达能力，不将境外不可达云端模型宣传为国区内置能力。)*
