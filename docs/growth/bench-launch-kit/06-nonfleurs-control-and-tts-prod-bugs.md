# Launch Post #06: When a +33.4pp Model Lead Vanished Off FLEURS — Plus 2 Live TTS Production Bugs Caught for $0.016

- **Primary Visuals**: `bench/results/charts/bm-bench-mt-pareto.svg` + `bench/results/charts/bm-bench-wins.svg` (2× Retina PNGs via `npm run bench:export-png`)
- **Source Evidence**:
  - [`docs/qa/experiments/bm-bench-phase2-20261216/REPORT.md`](../../qa/experiments/bm-bench-phase2-20261216/REPORT.md)
  - [`docs/qa/experiments/bel388-tts-entity-fixes-20261216/REPORT.md`](../../qa/experiments/bel388-tts-entity-fixes-20261216/REPORT.md)
  - [`bench/results/models/model-mt-nonfleurs-v1.json`](../../../bench/results/models/model-mt-nonfleurs-v1.json)
  - [`bench/results/models/model-tts-v1.json`](../../../bench/results/models/model-tts-v1.json)
- **Shortlink (ready once website PR deploys)**: `https://belliedmonkey.cc/bench-06` (hub: `https://belliedmonkey.cc/bench`)
- **Channels**: Hacker News · X (EN thread) · Reddit (`r/LocalLLaMA`, `r/MachineLearning`, `r/ExperiencedDevs`) · V2EX · 掘金 · 知乎

---

## English Version (X Thread + HN / Reddit Post)

### Hook / Title
**In Phase 1 of our open translation benchmark, `google/gemini-3.7-flash` crushed every rival on noisy-ASR repair by `+33.4pp` (`80.6%` vs `47.2%`). Instead of declaring a winner, we suspected FLEURS benchmark overlap — and spent `$0.071` on a zero-FLEURS control set. The `+33.4pp` gap collapsed to `+0.0pp`. On the same day, a `$0.016` live TTS probe caught two silent production bugs (`HTTP 404` & chatbot TTS hallucinations).**

### Body / Thread

#### Part 1: Checking Our Own Leaderboard for FLEURS Contamination (`BM-Model M2b`)

In Phase 1 (`BM-Model M2`), we ran 9 live BYOK models across 36 frozen Track-P items (`N=3`, `$0.94`). On webpage translation (`P_PAGE`), `deepseek-v4-flash` tied for #1 at **`98.1%` (`979ms`, `$0.0045/10k chars`)**. Yet on noisy-ASR repair (`P_CORRECT`, built from real Apple SpeechAnalyzer transcripts of FLEURS sentences), `google/gemini-3.7-flash` scored **`80.6%`** while `qwen3.8-max` and `qwen-plus` hit `47.2%` and `deepseek-v4-flash` fell to `25.0%`.

Wait — `gemini-3.7-flash` was recovering mangled proper nouns that barely resembled the phonetic input. Could that `+33.4pp` lead come from **FLEURS pretraining overlap** rather than general phonetic ASR repair?

We built a **12-item zero-FLEURS / zero-ASCEND control set** (`eval/bench/datasets/p-correct-nonfleurs-v1.json`: 6 `en→zh-CN` incl. 3 UK OGL v3.0 government documents + 6 `zh-CN→en` CC BY-SA 4.0 Wikipedia paragraphs, `asrSource: "synthetic-sa-homophone-noise"`), and ran the 4 key models × `N=2` (`96` translation calls + `152` dual blind judge calls under the exact same `unified-v1` prompt SHA `2fa67bbe`, **`$0.0709` BYOK / `$0.00` free credit**):

| Model | Phase 1 FLEURS `P_CORRECT` (`12 × N=3`) | Phase 2 Zero-FLEURS Control (`12 × N=2`) | Delta | P50 Latency |
|---|---:|---:|---:|---:|
| **`deepseek-v4-flash`** | 25.0% ± 3.2pp | **100.0% ± 0.0pp** | **`+75.0pp`** | **692 ms** *(3.1× faster)* |
| **`google/gemini-3.7-flash`** | **80.6% ± 2.3pp** | **100.0% ± 0.0pp** | `+19.4pp` | 2,152 ms |
| **`dashscope-qwen3.8-max`** | 47.2% ± 3.9pp | **100.0% ± 0.0pp** | **`+52.8pp`** | 2,193 ms |
| **`dashscope-qwen-plus`** | 47.2% ± 3.9pp | **83.3% ± 0.0pp** *(33.3% UK OGL)* | `+36.1pp` | 2,652 ms |

- **What this proves — and what it honestly doesn't**:
  - Gemini's `+33.4pp` lead vanished to **`+0.0pp`** off FLEURS, and **`deepseek-v4-flash` matched `100.0%` at `692ms` (`3.1×` faster than Gemini's `2,152ms`)**.
  - **Honest scientific caveat (`synthetic-sa-homophone-noise`)**: Because 3 of 4 models hit the `100%` ceiling on context-recoverable synthetic homophone errors (`semanticHumanReview = 0`), we do *not* claim all three models are identical on extreme real-microphone garbles. Recording fresh non-FLEURS spoken audio through on-device Apple SpeechAnalyzer is queued next to test extreme noise without FLEURS memorization.
  - Bonus catch: our own deterministic `entity-check.js` threw a false fail on `nf-zh-03` (`10⁻¹²`) when models wrote *"10 to the power of negative 12"* in prose instead of symbols — fixed and unit-tested in `BEL-388` so both symbolic and spoken negative exponents validate cleanly.

#### Part 2: `$0.016` Live TTS Probe Caught 2 Real Production Bugs — Fixed & Re-Verified for `$0.0086`

In the same Phase 2 pass (`BM-Model M4 TTS`, `model-tts-v1.json`, `$0.0156` BYOK, `$0.00` free credit, `mosHumanReview = 0`), we probed every shipped TTS channel across EN, ZH, and mixed-language sentences (TTFA, total latency, magic-byte container sniffing, WAV PCM duration, and verbatim checks). It immediately caught **two real production bugs**:

1. **Bug #1 — China default `qwen-tts` silently died with `HTTP 404 Model not exist.`**:
   - Our shipped `build/tts.config.js` pointed China BYOK users to `qwen-tts` on DashScope CN (`dashscope.aliyuncs.com`), which returned **`6/6 HTTP 404`**.
   - Probing **`qwen3-tts-flash`** on the exact same endpoint returned **`6/6 HTTP 200`** valid 24kHz `RIFF/WAVE` audio (`TTFA P50 1,922ms`, `$0.000501`).
   - In `BEL-388`, we migrated `qwen_tts.defaultModel` → **`qwen3-tts-flash`** and individually live-verified **all `13/13` voices HTTP 200** (preserving all 4 legacy voices `Cherry/Serena/Ethan/Chelsie` for zero config breakage + adding 9 multilingual voices `Jennifer`, `Ono Anna`, `Sohee`, etc., ZH `678ms` API / `1,473ms` total, EN `812ms` API / `1,019ms` total).

2. **Bug #2 — `openai/gpt-audio-mini` broke TTS mode on `3/6` calls (`50%`) and slipped past our guard as a chatty assistant**:
   - On `2/2` mixed-language inputs (`"请把 Basel III 和 2026 年的 CPI-U 数据发给我们的团队核对。"`) and `1/2` Chinese inputs, `gpt-audio-mini` stopped reading verbatim and **replied conversationally** (*"好的，我懂了。我会先确认最新的 Basel III 信息..."*), producing `1.53×–2.03×` length audio (`1.00×–4.86×` across follow-up live probes, including a `1.00×` same-length unrelated chat reply!).
   - Why production missed it: `extension/content/request-shape.js:parseAudioSse` only guarded the *lower* length bound (`got.length < want.length * 0.4`)!
   - **Fix (`BEL-388`, re-verified across 12 live OpenRouter calls + DashScope voice probes for `$0.0086` BYOK total)**:
     1. **Upper length bound** with spoken-number expansion allowance (`numGroups * 22` so `"2026"` → `"two thousand twenty-six"` or `"10⁻¹²"` never false-fails);
     2. **Character bigram overlap** (multiset recall + digit-adjusted precision) catching `1.00×` same-length conversational replies across EN/ZH/mixed scripts;
     3. **Leading preamble / trailing postscript guard** catching `"Sure! Here is..."` / `"好的，我明白了。..."` wrappers even when the original sentence is echoed afterward — paired with a tightened verbatim-only system prompt.
   - **Before → After**: `4/4` live chatbot hallucination probes (`1.00×`, `1.22×`, `2.79×`, `4.86×`) now fail visibly as `spoken_mismatch` instead of speaking fabricated assistant replies, while `3/3` verbatim EN/ZH/scientific (`10⁻¹²`) outputs pass cleanly.

### Takeaways
1. Always question a `+33pp` outlier on a public benchmark like FLEURS — a `$0.07` held-out control saves you from routing users to a `3×` slower, `7×` pricier model for the wrong reason.
2. Live TTS endpoints drift just like chat APIs: retired model IDs (`404`) and audio-chat RLHF leakage (`1.00×–4.86×` chatbot replies) are invisible to mocked unit tests, yet cost less than two cents to catch live.

Reproduce locally (`$0.00` offline checks): `npm run bench:status && npm run bench:validate`
Full reports: `docs/qa/experiments/bm-bench-phase2-20261216/REPORT.md` · `docs/qa/experiments/bel388-tts-entity-fixes-20261216/REPORT.md`

> Provenance: Self-measured · Date: 2026-12-16 · Dataset Track: Track-P / Track-S · n: M2b 12×2 (96 calls, `synthetic-sa-homophone-noise`, `$0.0709` BYOK) + M4 TTS 30 calls (`$0.0156` BYOK) + BEL-388 verification (`$0.0086` BYOK, `$0.00` free credit) · `semanticHumanReview=0` (M2b) · `mosHumanReview=0` (M4 TTS) · `realUserFailureSamples=0` · `compositeScore=null`.

---

## 中文版（V2EX / 掘金 / 知乎）

### 标题候选
1. **我们怀疑自家榜单上的 +33.4pp 领先来自 FLEURS 数据重叠：花 \$0.07 跑完零 FLEURS 对照后，领先归零；同日 \$0.016 语音探针再抓出 2 个线上真 Bug**
2. **不要轻信公开基准的断层领先：BM-Bench Phase 2 非 FLEURS 证伪实验 + 2 处真实 TTS 线上缺陷（404 与模型乱接话）修复全记录**

### 正文骨架

做开源翻译基准（**BM-Bench**，大肚猴翻译 / BelliedMonkey Translator，GPL-3.0，支持自带 API Key）最容易掉进的两个坑：一是**迷信公开数据集上的断层第一**，二是**只测对话文本、不测语音合成现网漂移**。

这篇公开 Phase 2 + `BEL-388` 的两组实测对照（含完整局限性披露，总计实测 BYOK 成本不到 1 毛钱美元，`\$0.00` 免费额度）：

#### 一、当 `+33.4pp` 的断层领先离开 FLEURS 后瞬间归零（`BM-Model M2b`）
- **背景疑点**：Phase 1（`M2`，36 条 Track-P × `N=3`）里，`deepseek-v4-flash` 在网页翻译 `P_PAGE` 拿了 `98.1%`（`979ms`），但在基于 FLEURS 语音跑出来的噪声 ASR 纠错 `P_CORRECT` 上，某海外旗舰模型以 `80.6%` 领先第二名（`qwen3.8-max` / `qwen-plus` `47.2%`）足足 **`+33.4pp`**，领先 DeepSeek（`25.0%`）更达 `+55.6pp`——而且它甚至能把严重失真的冷门人名原样还原。我们当场在报告里写下了 **「疑似 FLEURS 预训练重叠」** 的公开假设。
- **对照实验**：单独构建 **12 条零 FLEURS / 零 ASCEND** 的非重叠 `P_CORRECT` 控制集（6 条 `en→zh-CN` 含 3 份英国政府 OGL v3.0 文档 + 6 条 `zh-CN→en` CC BY-SA 4.0 维基百科段落，注入合成同音噪声 `asrSource=synthetic-sa-homophone-noise`），用完全相同的双盲评委提示词（`unified-v1`，SHA `2fa67bbe`）跑 `4` 款核心模型 × `N=2`（96 次翻译 + 152 次双盲判分，总花费 **`\$0.0709`**）：
  - **`deepseek-v4-flash`**：**`100.0%`**（P50 **`692 ms`**，比海外对照 `2,152 ms` **快 `3.1×`**！）
  - **`dashscope-qwen3.8-max`**：**`100.0%`**（P50 `2,193 ms`）
  - **海外对照组（`gemini-3.7-flash`）**：**`100.0%`**（P50 `2,152 ms`）—— 曾经的 **`+33.4pp` 领先在离开 FLEURS 后变成 `+0.0pp`**！
  - **`dashscope-qwen-plus`**：`83.3%`（UK OGL 政策段落仅 `33.3%`，出现把 `guidance` 误修为「本视频」的幻觉）。
- **必须写清的诚实边界（反天花板声明）**：
  - 本次对照用的是 **合成同音噪声（`synthetic-sa-homophone-noise`）** 且 `semanticHumanReview = 0`，4 款里有 3 款撞上 `100%` 天花板——它证明 DeepSeek 与 Qwen3.8-Max 并非不会做上下文同音纠错，高度指向 Phase 1 的 `+33.4pp` 来自 FLEURS 语料熟悉度；但真正无天花板的极限对抗仍需后续用端侧 Apple SpeechAnalyzer 录真实非 FLEURS 音频来验。
  - 顺带抓出自家确定性校验器 `entity-check.js` 的 1 处误报：英文把 `10⁻¹²` 译成自然语言 *"10 to the power of negative 12"* 时误判缺数字，`BEL-388` 已补全中英文口语负指数解析并加满单测。

#### 二、花 `\$0.0156` 跑一轮现网 TTS 探针，当场抓出 2 个线上真 Bug（花 `\$0.0086` 修完复验）
Phase 2 `M4 TTS`（`model-tts-v1.json`，`mosHumanReview = 0`）把出货的语音通道全量打了一遍真接口（测首字延迟 TTFA、魔数容器嗅探、24kHz WAV 时长与逐字核对），立刻撞出 2 个静默坏掉的真缺陷：

1. **Bug 1：中国版百炼默认朗读 `qwen-tts` 现网已 404 下架**
   - `build/tts.config.js` 原出货默认值 `qwen-tts` 在 `dashscope.aliyuncs.com` 上 **`6/6` 全部返回 `HTTP 404 Model not exist.`**；
   - 同端点切换到 **`qwen3-tts-flash`** 后 **`6/6`（100%）返回合法 24kHz `RIFF/WAVE`**（TTFA P50 `1,922 ms`）；
   - `BEL-388` 已把中国版 `qwen_tts` 正式切换为 **`qwen3-tts-flash`**，并逐个实测验证 **全部 `13/13` 个音色返回 HTTP 200**（原 4 个旧音色 `Cherry/Serena/Ethan/Chelsie` 零破坏保留 + 新增 `Jennifer` / `Ono Anna` / `Sohee` 等 9 个多语种原生音色，中文 API `678 ms` / 含下载 `1,473 ms`，英文 `812 ms` / 含下载 `1,019 ms`）。
2. **Bug 2：音频对话模型朗读路（`openai/gpt-audio-mini`，国际版）有 `50%` 概率「不照着念、直接当客服回话」，且绕过了旧校验**
   - 遇到中英混排或带请求语气的句子时，模型直接回复 *「好的，我懂了。我会先确认最新的 Basel III 信息……」*，输出长度飙到 **`1.00×–4.86×`**（甚至出现 **`1.00×` 等长却完全答非所问** 的情况！）；
   - 旧版 `extension/content/request-shape.js:parseAudioSse` 只拦了下界（`got.length < want.length * 0.4`），导致所有超长或等长回话全部静默放行播放；
   - **`BEL-388` 三道确定性守卫修复（花 `\$0.0086` BYOK 实测前后对照）**：① 含数字口语展开余量（`numGroups * 22`）的上界检查；② 跨中英混排字符 2-gram 重合率（召回率 + 数字校准精确率），直接抓出 `1.00×` 等长乱答；③ 句首寒暄/句尾追问前后缀守卫（拦住「好的，我明白了：+ 原文」），并同步收紧系统提示词。实测 4 组回话陷阱（`1.00× / 1.22× / 2.79× / 4.86×`）全部显式拒绝为 `spoken_mismatch`，3 组正常中英及科学公式（`10⁻¹²`）朗读全部绿灯放行。

#### 三、本机零成本复现与参与贡献
- 一键跑全量离线门禁：`npm run bench:status && npm run bench:validate`
- 提交新模型实测 PR：见 [`bench/CONTRIBUTING.md`](../../../bench/CONTRIBUTING.md)（先用 `npm run bench:model -- --candidate <slug> --dry-run` 零费用预演）
- 完整实验归档：
  - Phase 2 总报告：`docs/qa/experiments/bm-bench-phase2-20261216/REPORT.md`
  - BEL-388 修复前后实测：`docs/qa/experiments/bel388-tts-entity-fixes-20261216/REPORT.md`

> 数据口径：Self-measured（自测）· Date: 2026-12-16 · Dataset Track: Track-P / Track-S · n: M2b 12×2（96 次，`synthetic-sa-homophone-noise`，\$0.0709 BYOK）+ M4 TTS 30 次（\$0.0156 BYOK）+ BEL-388 复验（\$0.0086 BYOK，\$0.00 免费额度）· `semanticHumanReview=0`（M2b）· `mosHumanReview=0`（M4 TTS）· `realUserFailureSamples=0` · `compositeScore=null`（绝不混拼总分）。
