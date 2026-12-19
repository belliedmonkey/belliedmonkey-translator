# Launch Post 01: Why We Benchmarked & Rejected Gemini 4 Live Translate and Gemini Transcribe Live 1

- **Visual Asset**: `bench/results/charts/bm-bench-rejected-vs-cascade.svg`
- **Source Records**: `models/gemini-4-live-translate.md`, `models/gemini-transcribe-1-live.md`, `docs/benchmarks.md`
- **Target Channels**: X Thread (EN), Hacker News / Reddit (EN), V2EX / 知乎 (ZH)

---

## A. X / Twitter Thread (English — attach `bm-bench-rejected-vs-cascade.svg` on Tweet 1)

**1/**
We build an open-source bilingual translator & live interpreter (iOS / macOS / Chrome / Firefox).
When Google launched **Gemini 4 Live Translate** and **Gemini Transcribe Live 1**, we didn't read the blog post and swap them in.
We ran head-to-head benchmarks — and **rejected both**. Here's the data. 🧵

**2/**
First: **Gemini 4 Live Translate** vs. our research cascade (`BEL-340`, Shot 1 used cloud Qwen RT ASR + LLM; not on-device Apple Speech).
- **ACL en→zh** (`n=71` vs `n=72`): Cascade **chrF2 34.04 / BLEU 52.45** vs. Gemini **31.67 / 48.91**.
- **FLEURS zh→en** (`n=60`): Cascade **chrF2 54.85** vs. Gemini **47.05** — sentence-level wins **43 to 17**, with visible truncations and mistranslations in Gemini outputs.

**3/**
Even before quality, economics and architecture didn't clear our bar:
- Gemini 4 Live Translate lists at **$3.50/1M audio input · $21.00/1M output** — impossible for a free/BYOK tool with a $0.20 free starter credit.
- Unreachable in mainland China, which would fracture our global vs. China builds.
- Audio must leave the device continuously, whereas our on-device ASR sends **zero audio** to any server.

**4/**
Next: **Gemini Transcribe Live 1** (cloud streaming ASR) for Live Subtitles.
The headline leaderboard score looks great — until you test real long-form sessions:
- A single session **could not finish >10 min audio** (6 meetings required manual 16-segment stitching).
- Extended Chinese long audio still hit **WebSocket `1008`** errors.
- On AISHELL-4 Chinese meetings, deletion errors were noticeably higher than our alternatives.

**5/**
Meanwhile, on-device Apple SpeechAnalyzer + SenseVoice (for Chinese) costs **$0**, never drops a WebSocket after 10 minutes, works offline, and keeps audio on-device.
Bonus: we also ran an 80-pair eval + 16-source blind human review on local **Hy-MT2 1.8B** vs. `qwen3.7-plus` — human reviewers preferred Qwen **10 to 3**.

**6/**
We archive **every rejected model** publicly in our GitHub repo — including our own caveats (`qualityPass=false`, `semanticHumanReview` counts, exact API spend).
Full BM-Bench ledger & records:
https://github.com/belliedmonkey/belliedmonkey-translator/blob/main/docs/benchmarks.md

---

## B. 中文深度帖（V2EX / 知乎 / 掘金）

**标题**：做开源实时翻译器：我们实测了 Gemini 4 Live Translate 和 Transcribe Live 1，最后决定两个都不用

在做开源双语翻译器 **大肚猴翻译（BelliedMonkey Translator）** 的过程中，每当大厂发布新一代语音直译或流式 ASR 模型，我们都会第一时间做受控对比评测——而且不管最终用不用，**连同否决结论与费用账本一起公开到 GitHub**。

最近两周我们连续测了 Google 的 **Gemini 4 Live Translate** 和 **Gemini Transcribe Live 1**，最终都给出了 **`rejected`（不采用）** 的裁定，核心实测事实分享给大家参考：

### 1. Gemini 4 Live Translate：端到端 S2S 没跑赢「ASR + LLM 级联」（`BEL-340` 研究级联）
- **ACL `en→zh` 头对头（`n=71` vs `n=72`）**：级联 **chrF2 34.04 / BLEU 52.45**，高于 Gemini **31.67 / 48.91**。
- **FLEURS `zh→en` 朗读（`n=60`）**：级联 **chrF2 54.85 / BLEU 25.22**，明显高于 Gemini **47.05 / 20.14**；逐句 chrF 级联 **43 胜 17 负**，抽看发现 Gemini 存在截断和明显错译。
- **成本与隐私账**：输出单价高达 `$21 / 1M tokens`，且必须把麦克风原始音频持续上传云端；而我们现行的端侧识别 + 文本翻译级联路线音频不离设备、成本低一个量级。

### 2. Gemini Transcribe Live 1：榜单很好看，但长音频单会话撑不过 10 分钟
- **10 分钟墙**：实测单条 WebSocket 会话无法跑完超过 10 分钟的会议音频（6 场会议被迫拆成 16 段多会话人工拼接）。
- **连接稳定性与中文会议漏词**：中文长音频结尾仍出现 WebSocket `1008` 断开；AISHELL-4 中文会议上删除错误明显偏多。
- 对比之下，端侧识别（iOS/macOS `Apple SpeechAnalyzer` + 中文 `SenseVoice`）**`$0` 成本、无断连、录音不离开本机**。

### 3. 顺手附上另外两条同批否决的端侧文本翻译实测
- **Hy-MT2 1.8B（GGUF）**：80/80 同输入配对 + 16 源双语盲审，人工偏好 `qwen3.7-plus` **10:3**（平 2 / 不确定 1）；同 ASR 输入 GEMBA `65.19` vs `76.42`。
- **Apple `TranslationSession.lowLatency`**：Mac 与真机 iPhone 14 Pro 同集 `en→zh` COMET 落后 `qwen3.7-plus` **4.30 分**（`85.32` vs `89.62`），且无法顺带纠正 ASR 同音错字。

### 口径说明（不美化、不夸大）
以上均为我方受控研究自测（已明标 `qualityPass=false`、费用账本与未覆盖缺口，非全场景产品定论）。所有原始档案与复现说明都在 GitHub 公开仓库：
- 五赛道基准总览：`https://github.com/belliedmonkey/belliedmonkey-translator/blob/main/docs/benchmarks.md`
- 候选与拒选模型全表：`https://github.com/belliedmonkey/belliedmonkey-translator/blob/main/models/README.md`
