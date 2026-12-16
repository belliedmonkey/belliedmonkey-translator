# Launch Post #04: We Spent $0.94 Benchmarking 9 Live Translation Models Across 972 Real App Calls — No Model Won All 3 Prompts, and We Caught 4 Bugs in Our Own App

- **Primary Visual**: `bench/results/charts/bm-bench-mt-pareto.svg`
- **Source Ledger**: `bench/results/models/model-mt-v1.json` & `docs/qa/experiments/bm-bench-m2-mt-pareto-20261216/REPORT.md`
- **Channels**: Hacker News (Show HN / Blog) · X (EN thread) · Reddit (`r/LocalLLaMA`, `r/MachineLearning`) · V2EX · 掘金 · 知乎

---

## English Version (X Thread + HN / Reddit Post)

### Hook / Title
**We spent $0.94 benchmarking 9 live LLM APIs across our translator's 3 real prompts (972 calls, N=3, dual blind judges). No single model won all 3 prompts — and the benchmark immediately caught 4 real bugs in our own shipping app.**

### Thread / Body

Most translation benchmarks quote one blended BLEU/COMET number on clean news sentences. Real translation apps don't just translate clean news.

In BelliedMonkey Translator (an open-source BYOK bilingual browser extension + iOS/macOS interpreter), every model has to survive **3 totally different production prompts**:
1. **`P_PAGE`** — Dense webpage paragraphs (Wikipedia hardset, CC BY-SA 4.0: numbers, units, legal/scientific terms, negation, and a source-fidelity trap).
2. **`P_CORRECT`** — Noisy on-device Apple SpeechAnalyzer ASR output (`T:/X:` two-line homophone repair + translation, `512`-token budget).
3. **`P_SEG_PROMPT`** — Streaming live-caption JSON segmentation + translation (`force=true` empty remainder, `force=false` incomplete-tail holding).

Because we proved earlier that live LLM APIs silently ignore `seed=42` at `temperature=0` (`SE = ±3.4pp` at `N=1`), we ran **every model × 36 frozen open-licensed items × `N=3` repeats = `972` live calls** with our exact production parameter config, scored by **two blind judges** (`openai/gpt-4.1-mini` + `qwen/qwen3-235b-a22b-2507`, `1,568/1,568` verdicts) + `$0` deterministic number/entity checks (`entity-check.js`).

Total cost: **`$0.9408`**.

### Result 1: No model won all 3 contracts

*(Attach `bm-bench-mt-pareto.svg`)*

- **Webpage paragraphs (`P_PAGE`)**: `deepseek-v4-flash` (`98.1%`, `979 ms`, `$0.0045/10k chars`) and `openai/gpt-5-mini` (`98.1%`, `3,722 ms`, `$0.0391/10k`) **tied for #1**. DeepSeek matched `gpt-5-mini` at **3.8× faster speed and 8.7× lower cost**. `qwen3.8-flash` hit `96.3%` at **`$0.0011/10k`** (35× cheaper than `gpt-5-mini`!).
- **Streaming JSON segmentation (`P_SEG_PROMPT`)**: `deepseek-v4-flash` (`100%`) and `google/gemini-3.7-flash` (`100%`) tied for perfection; `qwen-plus` hit `94.4%`.
- **Noisy-ASR repair (`P_CORRECT`)**: Complete flip! `google/gemini-3.7-flash` scored **`80.6%`** (`+33.4pp` over 2nd place `47.2%`, and `+55.6pp` over DeepSeek `25.0%`), recovering gnarly homophones like `"world safe for you" → word "Sie" for you` and `"2005年才年" → 2005财年`.
  - *(Honesty caveat: since Google published FLEURS, we explicitly flag potential pretraining overlap alongside genuine phonetic-context repair — Phase 2 will add non-FLEURS held-out ASR clips to separate the two.)*

### Result 2: Benchmarking our own prompts caught 4 live production bugs in 60 seconds

1. **`openai/gpt-5-mini` starved `41.7%` (`15/36`) of Live Interpret calls**: Even with `reasoning: { effort: "low" }`, it burned `448–512` reasoning tokens on short spoken sentences, hitting `finish=length` inside our `512`-token Live Interpret budget and returning empty output or a truncated `T:` with zero translation (`16.7%` pass rate vs `98.1%` on webpages!).
2. **Our own prefix rule accidentally turned thinking ON for `google/gemini-3.1-flash-lite`**: Our `openrouter-thinking` rule matched prefix `'google/gemini'` and sent `reasoning: { effort: "low" }`, burning **`26,291` thinking tokens** across 108 calls, inflating our "ultra-cheap" pick to `$0.0253/10k` (nearly as pricey as `gemini-3.7-flash`!), and truncating a streaming JSON mid-word (`739/764` tokens spent thinking).
3. **`kimi-k2.6` live protocol drift**: Now returns `HTTP 400: only temperature 0.6 is allowed` against our `0.3` default.
4. **`qwen-mt-turbo` live catalog drift**: Returned `HTTP 404 model_not_found` on live DashScope.

### Honest caveats & full open reproduction

- All numbers are `self-measured` on 2026-12-16; `semanticHumanReview = 0` so far (we exported a 40-item strictly blinded human audit worksheet so human calibration can be tracked openly).
- Every dataset SHA256, prompt, runner, raw cost ledger, and SVG chart is open-source MIT in our repo:
  `https://github.com/belliedmonkey/belliedmonkey-translator/blob/main/docs/benchmarks.md`

---

## 中文版（V2EX / 掘金 / 知乎）

### 标题候选
1. **花了 \$0.94、真跑 972 次 API 横评 9 款翻译模型：没有全能冠军，顺手抓出了自家 App 的 4 个线上 Bug**
2. **别再信单一 BLEU 榜了：用 3 套真实应用提示词实测 9 款大模型（含 DeepSeek / Qwen / Gemini / GPT-5-mini / Claude）**

### 正文骨架

做开源 BYOK 翻译应用（大肚猴翻译 / BelliedMonkey Translator）时，大家最常问我：**「到底选哪个模型最划算？」**

以前我们在推荐文档里很老实地写着「没有做过翻译质量评测，质量榜只是猜的」。因为通用机器翻译榜只测干净新闻句，而一个真实翻译 App 要同时跑 **3 套完全不同的提示词契约**：
1. **`P_PAGE`（网页正文段落）**：18 段 CC BY-SA 4.0 维基硬核段落（含密集数字、化学/法律术语、否定句，以及「威廉一世」原文忠实度陷阱）。
2. **`P_CORRECT`（真实端侧 ASR 错字纠偏 + 翻译）**：12 条真实 Apple SpeechAnalyzer 语音识别出来的错词原句（如把「2005 财年 / 10 名探员」听成「2005 年才年 / 10 名太员」），要求按 `T:/X:` 两行格式在 512 token 预算内一步纠错并翻译。
3. **`P_SEG_PROMPT`（实时流式字幕 JSON 分句）**：6 段多句口语（含 `force=true` 必须清空 `remainder`、`force=false` 必须扣住半截残句不乱翻）。

更关键的是，我们之前实测证实：**现网大模型 API 会接受 `seed=42` 返回 200，但静默无视它**（单次抽样误差高达 `±3.4` 个百分点）。所以这次每条样本固定跑 **`N=3` 遍**，9 款现网模型 × 36 条 × 3 遍 = **972 次真实调用（0 报错）**，全部采用双盲评委（`gpt-4.1-mini` + `qwen3-235b`，1,568 次判决）+ 零成本确定性数字/专名脚本（`entity-check.js`）。

**总花费：\$0.9408 美元（约 6.8 元人民币）。**

#### 发现一：没有任何一款模型通吃 3 套契约（附 `bm-bench-mt-pareto.svg`）

- **网页段落翻译（`P_PAGE`）**：`deepseek-v4-flash`（`98.1%`，P50 `979ms`，约 `\$0.0045/万字`）与 `gpt-5-mini`（`98.1%`，`3,722ms`，`\$0.0391/万字`）**并列第一** —— DeepSeek 速度快 **3.8 倍**、便宜 **8.7 倍**，数字/专名失误率仅 `2.8%`，连「威廉一世」陷阱都 3/3 忠实原文。中国区百炼的 `qwen3.8-flash` 更是打到 **`96.3%` 且仅 `\$0.0011/万字`**（比 `gpt-5-mini` 便宜 35 倍），`qwen3.8-max` 同样 `96.3%` 且数字失误仅 `2.8%`。
- **流式 JSON 分句（`P_SEG_PROMPT`）**：`deepseek-v4-flash`（`100%`）与 `gemini-3.7-flash`（`100%`）双双满分，百炼 `qwen-plus` 拿到 `94.4%`（格式 100% 合规）。
- **噪声 ASR 纠错翻译（`P_CORRECT`）**：排名直接反转！`gemini-3.7-flash` 拿到 **`80.6%`**，甩开第二名（`47.2%`）足足 33.4 个百分点，DeepSeek 这里反而掉到 `25.0%`（不敢大改错字）。*诚实注脚：因为语料来自 Google 公开的 FLEURS，我们主动注明这 33 分优势里可能混合了强语境纠错能力与预训练重合，下一阶段会用非 FLEURS 真录音频复核。*

#### 发现二：顺手抓出自家线上 App 的 4 个真实 Bug

跑应用级 Benchmark 最大的回报往往不是发排行榜，而是**抓出平时根本看不见的生产暗坑**：
1. **`gpt-5-mini` 在实时听译里 41.7% 饿死**：哪怕开了 `reasoning:{effort:'low'}`，在 512 token 预算下它仍会烧掉 448–512 个思考 token，导致 15/36 次请求直接返回空串或截断在 `T:`，质量分从网页端的 `98.1%` 暴跌到 `16.7%`。
2. **`gemini-3.1-flash-lite` 误中前缀规则狂烧 26,291 思考 token**：我们的 `google/gemini` 前缀匹配意外给这个「便宜挡」打开了推理，实付飙到 `\$0.0253/万字`（差点比大哥 `gemini-3.7-flash` 还贵），还截断了一条 JSON 分句。
3. **`kimi-k2.6` 现网协议变更**：现在拒收 `temperature=0.3`（400 只允许 `0.6`）。
4. **`qwen-mt-turbo` 现网 404**：百炼端点返回 `model_not_found`。

#### 诚实边界与开源复现
- 目前 `semanticHumanReview = 0`（已同步导出 40 条完全去模型名/去评委痕迹的盲审表待人工复核）。
- 全量冻结开源语料、跑分脚本、每条成本台账与自动生成的 SVG 战绩图全部开源在 GitHub 仓库：
  - 总基准页：`https://github.com/belliedmonkey/belliedmonkey-translator/blob/main/docs/benchmarks.md`
  - 完整 M2 实验报告：`https://github.com/belliedmonkey/belliedmonkey-translator/blob/main/docs/qa/experiments/bm-bench-m2-mt-pareto-20261216/REPORT.md`
