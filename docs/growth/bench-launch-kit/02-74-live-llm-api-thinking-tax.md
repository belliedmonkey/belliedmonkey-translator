# Launch Post 02: 74 Live Probes Across 16 LLM API Hosts — Thinking-Token Starvation, Inverted OpenRouter Parameters, and Why `seed=42` Is a Lie

- **Visual Asset**: `bench/results/charts/bm-bench-thinking-tax.svg`
- **Source Records**: `docs/model-recommendations.md`, `build/perf-ledger.config.js`, `docs/qa/experiments/e2e-b2c-noise-20261118/REPORT.md`, `docs/qa/experiments/e2e-b1c-judge-gold-20261118/REPORT.md`
- **Target Channels**: Hacker News (EN), Reddit `r/LocalLLaMA` / `r/MachineLearning` (EN), X Thread (EN), 掘金 / 知乎 / V2EX (ZH)

---

## A. Hacker News / Technical Blog Post (English — attach `bm-bench-thinking-tax.svg`)

**Title**: *74 live probes across 16 LLM API hosts: thinking-token starvation, inverted OpenRouter flags, and why `seed=42` is a lie*

While building **BelliedMonkey Translator** (an open-source BYOK bilingual browser extension + iOS/macOS app supporting arbitrary OpenAI/Anthropic-compatible endpoints), users kept reporting mysterious `"Translation failed"` errors on models that returned **HTTP 200**.

Instead of trusting provider docs, we built a live probe harness (`scripts/perf-probe.js`) and ran **74 real-endpoint measurements across 16 API hosts**. Five findings broke almost every assumption we started with:

### 1. "HTTP 200, 0 characters": hidden thinking-token starvation
On reasoning-capable models, `max_completion_tokens: 2000` covers *both* hidden reasoning and visible output. On an 870-character translation paragraph, the model silently burns all 2,000 tokens thinking, returns `HTTP 200` + `finish_reason: "length"` + **0 characters of translation**:
- **OpenAI `gpt-5-mini`**: `27.8s` / `2,000` thinking tok / `0` chars → with `reasoning_effort: "minimal"`: **`5.6s`** / `0` thinking tok / `304` chars.
- **DashScope `glm-4.6`**: **`68.9s`** / `3,623` thinking tok → with `enable_thinking: false`: **`4.2s`** (**16.6× faster**).
- **Moonshot `kimi-k2.6`**: `27.3s` / `1,999` thinking tok (starved 1 of 2 baseline runs) → with `thinking: { type: "disabled" }`: **`3.3s`** (**8.1× faster**).
- **Ark `doubao-seed-2-1-turbo`**: `120.0s` timeout → with `thinking: { type: "disabled" }`: **`4.8s`**.
- **DeepSeek `deepseek-v4-flash`**: `3.5s` / `278` thinking tok (thinking on every single paragraph!) → **`1.1s`** (**3.2× faster**).

### 2. You cannot copy parameter syntax across hosts — and OpenRouter inverted it
Every host expects a different spelling (`reasoning_effort`, `thinking: { type: "disabled" }`, `enable_thinking: false`, `reasoning: { effort: "low" }`):
- `o3-mini` throws **HTTP 400** on `minimal` (only accepts `low`), while `gpt-5-mini` needs `minimal`.
- BigModel/GLM returns **HTTP 200** on `reasoning_effort` and **completely ignores it**.
- Worst surprise: across a **19-vendor sweep on OpenRouter**, sending `reasoning: { effort: "low" }` to models that didn't think by default (`deepseek-v4-flash`, `ernie-4.5-vl`, `mistral-small`) actually **turned reasoning ON**, making them 2–3× slower (`2.4s → 5.4s`, `4.6s → 16s`)! Same model, opposite default between first-party DeepSeek API and OpenRouter.

### 3. Silent HTTP 200 traps in audio & chat endpoints
- **Deepgram Nova-3 (OpenRouter)**: sending Chinese audio without `language=zh` returns **HTTP 200 with empty text**; sending `language=multi` on bilingual speech **drops the Chinese segments completely**.
- **MiniMax-M2**: leaks `<think>...</think>` into the response body on OpenAI-compat and puts the thinking block at `content[0]` on Anthropic Messages shape, breaking naive `content[0].text` extractors.

### 4. `seed=42` at `temperature=0` is silently ignored (eval noise floor = ±3.4pp)
When building our E2E translation benchmark (`e2e-b2c`), we tested 120 live calls at `temperature=0` with `seed=42` and `seed=7`. Every call returned HTTP 200, yet **6 identical calls still produced 2 to 5 distinct translations** (up to 42.9% edit distance).
- By contrast, our LLM judges had **12/12 zero flips** on frozen translations. The noise wasn't the judge — it was non-deterministic translation sampling crossing boundary cases.
- Implication: single-run benchmark diffs under ~3.4pp are pure coin-flip noise. Our aggregator (`docs/qa/checks/repro-aggregate.js`) now requires `N≥3` repeats and reports `mean ± SE` + `unstableItems`.

### 5. Two blind LLM judges still missed proper nouns — a 50-line deterministic check caught them
On 50 calibrated items (`e2e-b1c`), two blind LLM judges caught 14/17 defects together, and **all 3 missed errors were proper nouns / brands / titles**. Adding a `$0` deterministic entity/number checker (`docs/qa/checks/entity-check.js`) immediately caught `Glen Cushing → 格伦·卡辛`, which both judges had marked 100% pass even on gold-transcript input.

Every probe (including all 34 rejected attempts and our own script bugs) is open-sourced in our ledger — and all 19 verified parameter fixes ship automatically in BelliedMonkey Translator:
- Benchmark hub: https://github.com/belliedmonkey/belliedmonkey-translator/blob/main/docs/benchmarks.md
- Full 74-probe ledger: https://github.com/belliedmonkey/belliedmonkey-translator/blob/main/docs/model-recommendations.md

---

## B. 中文深度复盘（掘金 / 知乎 / V2EX）

**标题**：实测 16 家大模型 API 共 74 组参数：翻译卡 68 秒、HTTP 200 吐空串、`seed=42` 静默失效的真相

给开源 BYOK 翻译器 **大肚猴翻译（BelliedMonkey Translator）** 适配全球十几家大模型 API 后，我们发现**光看厂商文档写代码必踩大坑**。于是写了一套真端点探测台账（`build/perf-ledger.config.js`），实打实跑了 **16 家 API Host × 74 组实测**，分享 5 个最反直觉的一手发现：

1. **HTTP 200 却返回 0 字（思考 Token 饿死）**：固定 2000 输出预算在推理模型上同时盖思考和正文。实测 OpenAI `gpt-5-mini` 27.8 秒烧光 2000 思考 token、正文 0 字；千问 `glm-4.6` 一段 870 字正文跑了 **68.9 秒**（思考 3623 tok），加 `enable_thinking:false` 降到 **4.2 秒（快 16.6 倍）**；`kimi-k2.6` 从 27.3 秒降到 **3.3 秒（快 8.1 倍）**；豆包直接从 **120 秒超时**变成 **4.8 秒成功**。
2. **OpenRouter 反向开启思考（19 厂商横扫实锤）**：同一个 `deepseek-v4-flash`，第一方官方 API 默认在思考（必须关），而 OpenRouter 网关默认不思考——如果你按“降档”往 OpenRouter 发 `reasoning:{effort:"low"}`，反而会把 DeepSeek / 文心 / Mistral 的思考**强行打开**，直接慢 2–3 倍！
3. **静默 200 陷阱**：`deepgram/nova-3` 不传 `language` 给中文音频返回 HTTP 200 空串，传 `multi` 在中英混说里直接把整段中文吞掉；`MiniMax-M2` 把 `<think>` 塞进正文或占掉 `content[0]` 导致解析出空译文。
4. **`temperature=0` + `seed=42` 根本锁不住输出**：120 次实测中接口全部 200 接受 `seed`，但同一输入跑 6 遍仍吐出 **2–5 种不同译文**；单次评测跑分噪声底高达 **±3.4 个点**。所以我们把评测聚合器改成了强制 `N≥3` 重复采样并报标准误 `SE`。
5. **双盲 LLM 裁判同样有系统性盲区**：50 条校准集上双裁判漏掉的 3 条真错**全部是专名/品牌/职衔**；加了一个 `$0` 成本的确定性专名/数字检查器（`entity-check.js`），当场抓出两个裁判全给满分的人名错译（`Glen Cushing → 格伦·卡辛`）。

这 74 组实测（包含 34 条否定结果与我们自己翻车的记录）全部公开在 GitHub 仓库里，且经过验证的 19 组防坑参数已全部内置到大肚猴翻译中：
- 完整基准展示台：`https://github.com/belliedmonkey/belliedmonkey-translator/blob/main/docs/benchmarks.md`
- 74 组真实端点台账：`https://github.com/belliedmonkey/belliedmonkey-translator/blob/main/docs/model-recommendations.md`
