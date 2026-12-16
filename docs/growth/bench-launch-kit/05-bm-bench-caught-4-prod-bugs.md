# Launch Post #05: How Our Own $0.94 Benchmark Caught 4 Silent Production Bugs — And How We Fixed & Re-Verified All 4 for $0.10

- **Primary Visual**: `bench/results/charts/bm-bench-mt-pareto.svg` + `bench/results/charts/bm-bench-thinking-tax.svg`
- **Source Evidence**: [`docs/qa/experiments/bel386-provider-fixes-20261216/REPORT.md`](../../qa/experiments/bel386-provider-fixes-20261216/REPORT.md) & [`docs/model-recommendations.md`](../../model-recommendations.md)
- **Channels**: Hacker News · X (EN thread) · Reddit (`r/LocalLLaMA`, `r/ExperiencedDevs`) · V2EX · 掘金 · 知乎

---

## English Version (X Thread + HN / Reddit Post)

### Hook / Title
**Every CI test in our repo was green. Then we spent $0.94 running our own app-contract benchmark against 9 live LLM APIs — and immediately caught 4 real production bugs. Here is the exact before-vs-after fix log (re-verified across 198 live calls for $0.10).**

### Body / Thread

Unit tests mock `fetch()`. They prove your code matches *last month's mental model* of an LLM API — not what the live endpoint actually does today.

When we ran **BM-Bench M2** (BelliedMonkey Translator's 3 real prompt contracts across 9 live models, `$0.94` total), the biggest payoff wasn't the leaderboard. It was **4 production bugs that slipped past 100% green unit tests**:

#### Bug 1: One 13-character prefix silently doubled a model's bill (`google/gemini-3.1-flash-lite`)
- **What broke**: Our OpenRouter parameter table had prefix `'google/gemini'` sending `reasoning: { effort: 'low' }` (needed to tame `google/gemini-3.7-flash` from `13.3s / 1,369 think tok` down to `3.2s / 0 tok`).
- **The trap**: `google/gemini-3.1-flash-lite` *already* defaults to `default_effort: 'minimal'` (`0` thinking tokens!). Matching `'google/gemini'` **escalated** it from `minimal → low`, silently burning `26,291` thinking tokens across 108 M2 calls.
- **Fix**: Narrowed the prefix from `'google/gemini'` to `'google/gemini-3.7'` (keeping `gemini-3.7-flash` protected at `0` thinking tokens / `3.8×` cheaper, while letting `flash-lite` fall through with no `reasoning` field).
- **Live Before → After (24 paired `P_PAGE` + `P_SEG` calls)**:
  - Thinking tokens: **`5,535 → 0` (`-100%`)**
  - P50 latency: **`1,529 ms → 1,036 ms` (`-32.2%`)**
  - Real OpenRouter billed cost: **`$0.0248 → $0.0109 / 10k chars` (`-56.0%`, `2.27×` cheaper)**; `P_PAGE` cost dropped **`-62.3%`** with identical entity accuracy!

#### Bug 2: Live provider protocol drift turned our `temperature: 0.3` default into HTTP 400 (`kimi-k2.6` & `kimi-k3`)
- **What broke**: `api.moonshot.ai` tightened temperature validation on K2/K3 models. Sending our default `temperature: 0.3` returned **`HTTP 400: invalid temperature: only 0.6 is allowed for this model`** on **both** `kimi-k2.6` and `kimi-k3`.
- **Fix**: Added an explicit `kimi-fixed-temp` prefix row (`models: ['kimi-k2', 'kimi-k3']`, `temperature: false`, preserving `thinking: { type: 'disabled' }`), leaving `moonshot-v1-8k` untouched (never silently drop a parameter without a real server 400 quote!).
- **Live Before → After**:
  - `kimi-k2.6`: **HTTP 400 → HTTP 200** (`5.0s`, `1` think tok vs `33.6s / 1,407` think tok without `thinking:disabled` = **`6.6×` faster**), passing **4/4** across `P_PAGE`, `P_CORRECT`, and `P_SEG` with `0` entity errors.
  - `kimi-k3`: **HTTP 400 → HTTP 200** (`1,871 ms`, `0` think tok).

#### Bug 3: Live catalog retirement left a shipped `defaultModel` returning HTTP 404 (`qwen-mt-turbo`) — and the fastest replacement failed our `zh-TW` check!
- **What broke**: DashScope removed `qwen-mt-turbo` from its live 197-model catalog (`HTTP 404: Model not exist`). Every user selecting the `Qwen MT` preset hit 404 out of the box.
- **Why we didn't just pick the fastest replacement**: We tested all 4 live `qwen-mt-*` models (`qwen-mt-lite`, `qwen-mt-flash`, `qwen-mt-plus`, `qwen-mt-uni`) on an 870-char paragraph, 6 `P_PAGE` items, and a Traditional Chinese (`zh-TW`) terminology probe:
  - `qwen-mt-lite` was fastest (`677 ms` P50) — **but translated `"Traditional Chinese terminology"` into `"傳統中國術語"` ("traditional China terminology")!**
  - `qwen-mt-plus` was slower (`1,588 ms` P50) and overrode our `威廉一世` source-fidelity trap to `William III`.
  - `qwen-mt-uni` returned HTTP 400 (different wire format).
  - **`qwen-mt-flash`** nailed everything: **`1,037–1,066 ms`** on 870 chars (`P50 1,124 ms` on `P_PAGE`), `0` thinking tokens, `William I` faithful, and accurate `zh-TW` (`"繁體中文術語"`).
- **Fix**: Retired `qwen-mt-turbo` to `unreachable` in our evidence ledger and switched `qwen_mt`'s `defaultModel` and DashScope fast pick to **`qwen-mt-flash`**.

#### Bug 4: A `512`-token output budget was silently starving mandatory-reasoning models in production Live Interpret (`openai/gpt-5-mini`)
- **What broke**: Auditing production `src/app/listen-model.js` revealed that our streaming JSON segmentation call (`segCall`, `P_SEG_PROMPT`) actually passed `budget: 512`. On `openai/gpt-5-mini` (even with `reasoning: { effort: 'low' }`), reasoning tokens share `max_tokens` and spiked to `384–960` tokens — starving **`2/6` (`33.3%`)** of `P_SEG_PROMPT` calls (`seg-zh-02` truncated mid-JSON, `seg-zh-03` returned `0` chars) and **`15/36` (`41.7%`)** of M2 `P_CORRECT` calls!
- **Why `1024` wasn't enough**: Our full 12-item `P_CORRECT` sweep caught two items (`corr-en-05` at `1,092` tokens / `960` think, `corr-zh-01` at `1,061` tokens / `896` think) that would *still* truncate at `1024`.
- **Fix**: Raised `segCall` budget `512 → 1536` (`passRow` already uses `2000`), and aligned our benchmark runner to production budgets.
- **Live Before → After**:
  - `openai/gpt-5-mini` `P_SEG_PROMPT`: **`4/6` → `6/6` `finish=stop` (`100%` valid JSON)**
  - `openai/gpt-5-mini` `P_CORRECT`: **`15/36` starved → `12/12` `finish=stop` (`100%` format OK)**
  - **Non-thinking controls** (`deepseek-v4-flash`, `qwen-plus`) across `512 → 1024 → 1536`: **`+0` completion tokens (`$0.00` extra cost)**!

### The takeaway
Live LLM APIs drift quietly: model IDs vanish, temperature rules tighten, prefix rules backfire on sibling SKUs, and reasoning tokens eat fixed output caps. Every one of these 4 fixes is now locked by unit regression gates + our public evidence ledger (`78` live measurements across `16` hosts).

Full before-vs-after report (`$0.1019` BYOK, `$0` free credit, `semanticHumanReview = 0`, all limitations disclosed):
`https://github.com/belliedmonkey/belliedmonkey-translator/blob/main/docs/qa/experiments/bel386-provider-fixes-20261216/REPORT.md`

---

## 中文版（V2EX / 掘金 / 知乎）

### 标题候选
1. **单测全绿不代表线上能用：一次 \$0.94 的实测抓出 4 个线上 LLM 暗坑，花 \$0.10 全修完并做完前后实测对照**
2. **大模型 API 现网漂移实录：一个 13 字符前缀多烧 2.27 倍费用、温度 0.3 突然 400、模型静默 404、512 预算饿死 JSON**

### 正文骨架

做多引擎 BYOK 翻译应用（大肚猴翻译 / BelliedMonkey Translator）最大的教训之一是：**Mock `fetch` 的单测全绿，只能证明代码符合你上个月的印象，不能证明今天现网的 API 还按你以为的方式工作。**

前一篇我们花了 `\$0.94` 跑完 **BM-Bench M2**（9 款现网模型 × 3 套真实应用提示词 × 972 次调用），除了 Pareto 排名，最大的实战收获是**当场抓出自家线上代码里的 4 个真实 Bug**。这篇把 4 个坑的根因、手术级修复，以及花了 **`\$0.1019`**（198 次真跑 + 3 次公开目录查询，`\$0` 免费额度）做出的**修复前后实测对照**完整公开：

#### 坑 1：一个过宽的 13 字符前缀，把最便宜的模型打贵了 2.27 倍（`google/gemini-3.1-flash-lite`）
- **根因**：能力表里 `openrouter-thinking` 写了宽前缀 `'google/gemini'` 用来给 `gemini-3.7-flash` 降档（`reasoning:{effort:'low'}`，把它从 `13.3s / 1369 tok` 压到 `3.2s / 0 tok`）。但同前缀的 `gemini-3.1-flash-lite` 在 OpenRouter 目录里默认就是 `default_effort:'minimal'`（基线思考 `0` tok）—— 发 `effort:'low'` 反而**把推理从关拧成了开**！
- **修复**：把前缀从 `'google/gemini'` 收窄为 `'google/gemini-3.7'`（保住 3.7 降档，且不误伤 3.1/3.5/2.5 等 `flash-lite` 型号）。
- **修复前后 24 组 `P_PAGE+P_SEG` 配对实测**：
  - 思考 Token：**`5,535 → 0`（`-100%`）**
  - P50 耗时：**`1,529 ms → 1,036 ms`（`-32.2%`）**
  - OpenRouter 实付费用：**`\$0.0248 → \$0.0109 / 万字`（直接便宜 `56.0%` / `2.27×`）**，其中网页段落成本降 **`62.3%`** 且数字/专名准确度完全不变。

#### 坑 2：现网温度校验收紧，默认 `temperature: 0.3` 整条线 400（`kimi-k2.6` 与 `kimi-k3`）
- **根因**：`api.moonshot.ai` 上 `kimi-k2.6` 与 `kimi-k3` 现在都拒收 `0.3`，原话一字不差：`invalid temperature: only 0.6 is allowed for this model`。
- **修复**：新增前缀行 `kimi-fixed-temp`（`models: ['kimi-k2', 'kimi-k3']`、`temperature: false`、保留 `thinking:{type:'disabled'}`）；未测到 `.cn` 的 `moonshot-v1-8k` 保持不动（守「写 `false` 必须有真实 400 原话」铁律）。
- **修复前后实测**：`kimi-k2.6` 从 **HTTP 400 → HTTP 200**（870 字正文 `5.0s` / 思考 `1` tok，对比不发 `thinking:disabled` 的 `33.6s / 1,407` tok 快 **6.6 倍**，且 `P_PAGE`/`P_CORRECT`/`P_SEG` 三契约 **4/4 全通、0 实体失误**）；`kimi-k3` 同步从 400 恢复 200（`1,871 ms` / 思考 `0`）。

#### 坑 3：`qwen-mt-turbo` 现网 404 下架 —— 还好没有只看速度盲选最快替代！
- **根因**：查百炼现网 `/compatible-mode/v1/models`（197 个模型），原默认 `qwen-mt-turbo` 已经下架（HTTP 404 `model_not_found`），现存 4 个 `qwen-mt-*`：`qwen-mt-lite`、`qwen-mt-flash`、`qwen-mt-plus`、`qwen-mt-uni`。
- **实测对比**（870 字正文 + 6 条 `P_PAGE` + 繁体中文 `zh-TW` 专项验）：
  - `qwen-mt-lite` 最快（`677 ms` P50），但把 `"Traditional Chinese terminology"` 翻成了 **「傳統中國術語」**（术语误译）！
  - `qwen-mt-plus` 较慢（`1,588 ms` P50），且在「威廉一世」陷阱里把原文改写成 `William III`。
  - `qwen-mt-uni` 不兼容 `translation_options`（HTTP 400）。
  - **`qwen-mt-flash`** 综合胜出：870 字正文 **`1,037–1,066 ms`**（思考 `0`）、`P_PAGE` P50 `1,124 ms`、`威廉一世` 忠实、`zh-TW` 精准译出 **「繁體中文術語」**，且兼容 `enable_thinking:false`。
- **修复**：台账将 `qwen-mt-turbo` 标为 `unreachable`，注册表 `qwen_mt` 默认模型与千问快档切换为 **`qwen-mt-flash`**。

#### 坑 4：512 Token 预算在生产实时断句路饿死强制推理模型（`openai/gpt-5-mini`）
- **根因**：翻开生产代码 `src/app/listen-model.js` 发现：单句纠错 `passRow` 本就沿用 `2000` 预算，真正传死 **`budget: 512`** 的是默认实时听译流式分句 `segCall`（`P_SEG_PROMPT`）！在 `openai/gpt-5-mini`（`effort:'low'`）上，思考 token 与输出共用 `max_tokens`，单句就会烧掉 `384–960` token，导致生产 `P_SEG@512` 直接饿死 **2/6**（`seg-zh-02` JSON 截断、`seg-zh-03` 吐 0 字），M2 `P_CORRECT@512` 更饿死 **15/36（41.7%）**。
- **为什么不能只抬到 `1024`**：全量 12 条 `P_CORRECT` 实测抓出 `corr-en-05` 需 **`1,092` tok**（思考 `960`）、`corr-zh-01` 需 **`1,061` tok**（思考 `896`）—— 抬到 `1024` 依然会被腰斩！
- **修复**：将生产 `segCall` 预算 `512 → 1536`（并把评测脚本与生产 `passRow=2000 / segCall=1536` 彻底对齐）。
- **修复前后实测**：
  - `openai/gpt-5-mini` `P_SEG_PROMPT`：**`4/6 → 6/6` `finish=stop`（100% 合法 JSON）**
  - `openai/gpt-5-mini` `P_CORRECT`：**15/36 饿死 → `12/12` `finish=stop`（100% 合规）**
  - **非思考模型对照组**（`deepseek-v4-flash` / `qwen-plus` 在 `512 → 1024 → 1536`）：**新增 `0` completion tokens、`\$0.00` 额外费用**！

#### 诚实边界与开源复现
- 本次对照聚焦协议/预算/参数修复（`semanticHumanReview = 0`，总计实测花费 `\$0.1019` BYOK、`\$0` 免费额度）；全部 4 项修复均已固化为单测回归门与公开台账（16 个端点共 78 条真实测量）。
- 完整实验归档与台账：
  - 修复前后实测报告：`https://github.com/belliedmonkey/belliedmonkey-translator/blob/main/docs/qa/experiments/bel386-provider-fixes-20261216/REPORT.md`
  - 自动生成的模型推荐与 78 条台账：`https://github.com/belliedmonkey/belliedmonkey-translator/blob/main/docs/model-recommendations.md`
