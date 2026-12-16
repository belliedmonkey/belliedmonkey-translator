# BM-Bench Launch Kit · 首批 6 篇可直接外发的增长实测稿

> **使用前 4 项自查（守 `docs/growth-spec.md` 与 `SUP-13`）**：
> 1. **数据零篡改**：所有数字均来自本仓 `bench/results/v1.23.6.json`、`bench/results/models/model-mt-v1.json`、`bench/results/models/model-mt-nonfleurs-v1.json`、`bench/results/models/model-tts-v1.json`、`models/`、`docs/model-recommendations.md` 与 `docs/baselines/app-rt-before-after.md`；发布前勿删「自测口径 / 样本量 / 局限性」注脚。
> 2. **一键导出 2× Retina PNG 配图**（上传 X / 小红书 / 知乎前先跑导出命令，生成图默认落在 `bench/results/charts/png/`，已 `.gitignore` 不进仓库）：
>    ```bash
>    npm run bench:export-png
>    # 可选指定输出目录：npm run bench:export-png -- --out /path/to/pngs
>    ```
>    - 稿 1 配图：`bench/results/charts/bm-bench-rejected-vs-cascade.svg`（2× PNG：`1720×896`）
>    - 稿 2 配图：`bench/results/charts/bm-bench-thinking-tax.svg`（2× PNG：`1720×1032`）
>    - 稿 3 配图：`bench/results/charts/bm-bench-wins.svg`（2× PNG：`1720×892`）
>    - 稿 4 配图：`bench/results/charts/bm-bench-mt-pareto.svg`（2× PNG：`1840×1028`）
>    - 稿 5 配图：`bench/results/charts/bm-bench-mt-pareto.svg` + `bench/results/charts/bm-bench-thinking-tax.svg`
>    - 稿 6 配图：`bench/results/charts/bm-bench-mt-pareto.svg` + `bench/results/charts/bm-bench-wins.svg`
> 3. **外链归因（`growth-spec §3` / `§4`）**：对外链接优先挂 `https://belliedmonkey.cc/bench*` 自有域名 **307** 短链（带 UTM）或 GitHub 仓直链，绝不写第三方短码（`BAN-27`）。下表短链在配套官网 PR 合入并部署上线后生效，**部署回读确认前发帖请暂用对应 GitHub 直链**。
> 4. **合规边界**：中文社区涉及中国大陆 App Store 下载时仅介绍中国版合法能力，不把国区未支持的厂商写成国区内置能力；竞品全名绝不进入 App Store Keywords（`BAN-26`）。

## 稿件清单与自有域名 307 短链映射

| # | 主题 | 建议主发渠道 | 核心钩子 | 307 短链 *(官网 PR 部署后生效)* | 文件 |
|---|---|---|---|---|---|
| 01 | 实测拒选 `Gemini 4 Live Translate` + `Gemini Transcribe Live 1` | X (EN) · HN · Reddit · V2EX · 知乎 | 端侧 ASR + LLM 级联在 ACL & FLEURS 上双双跑赢 Google 旗舰 S2S，且成本低、不 10 分钟断链 | `https://belliedmonkey.cc/bench-01` | [`01-why-we-rejected-gemini-4-live.md`](01-why-we-rejected-gemini-4-live.md) |
| 02 | 16 家大模型 API 79 组实测踩坑录 + `seed=42` 不可控真相 | HN · Reddit `r/LocalLLaMA` · X · 掘金 · V2EX | 思考 Token 饿死（68.9s→4.2s）、OpenRouter 发 `reasoning:low` 反慢 3×、`seed=42` 静默失效 | `https://belliedmonkey.cc/bench-02` | [`02-74-live-llm-api-thinking-tax.md`](02-74-live-llm-api-thinking-tax.md) |
| 03 | Swift + WKWebView 去卡顿 1,270× & 真机听译丢字率 4.08%→0.76% | X · HN · `r/macapps` · 少数派 · 掘金 · 小红书 | 硬核性能工程实录：设置打开 185ms→34ms（0 jank）、Keychain 离主线程降 1,270×、非诊真机降丢字 81% | `https://belliedmonkey.cc/bench-03` | [`03-eliminating-wkwebview-swift-jank-1270x.md`](03-eliminating-wkwebview-swift-jank-1270x.md) |
| 04 | `$0.94` 横评 9 款翻译模型（972 次真跑）：没有全能冠军，反而抓出自家 App 4 个 Bug | HN · X (EN) · Reddit `r/LocalLLaMA` · V2EX · 掘金 · 知乎 | `deepseek-v4-flash` 网页翻译 98.1%/979ms 打平 `gpt-5-mini` 且便宜 8.7×；`gpt-5-mini` 在 512 tok 听译里 41.7% 饿死；`gemini-3.1-flash-lite` 误中前缀烧 2.6 万思考 token | `https://belliedmonkey.cc/bench-04` | [`04-byok-translation-model-pareto-bench.md`](04-byok-translation-model-pareto-bench.md) |
| 05 | `$0.94` 基准抓出的 4 个真实线上 Bug：花 `$0.10` 修完并逐项实测前后对照 | HN · X (EN) · Reddit `r/LocalLLaMA` / `r/ExperiencedDevs` · V2EX · 掘金 · 知乎 | 13 字符前缀让 `gemini-3.1-flash-lite` 多付 2.27×（收窄后降 56%）；`kimi-k2.6`/`k3` 400→200；`qwen-mt-turbo` 404 切 `qwen-mt-flash`（避开 `lite` 繁中误译）；`segCall` 512→1536 零饿死且非思考模型 +0 tok | `https://belliedmonkey.cc/bench-05` | [`05-bm-bench-caught-4-prod-bugs.md`](05-bm-bench-caught-4-prod-bugs.md) |
| 06 | 离开 FLEURS 后 `+33.4pp` 领先瞬间归零 + `$0.016` 语音探针抓出 2 个真实线上 Bug | HN · X (EN) · Reddit `r/LocalLLaMA` / `r/MachineLearning` · V2EX · 掘金 · 知乎 | 零 FLEURS 对照集（M2b）：`deepseek-v4-flash`（692ms，快 3.1×）与 `qwen3.8-max` 打平 `gemini-3.7-flash`（100%）；M4 TTS 抓出 `qwen-tts` 404 → `qwen3-tts-flash`（13/13 音色 200）与 `gpt-audio-mini` `1.00×–4.86×` 乱接话（`$0.0086` 三道守卫修完复验） | `https://belliedmonkey.cc/bench-06` | [`06-nonfleurs-control-and-tts-prod-bugs.md`](06-nonfleurs-control-and-tts-prod-bugs.md) |

> **自动生成版本差分草稿**：每次新版本发版后，可用 `npm run bench:marketing -- --stdout`（或 `--out /tmp/bench-drafts`）基于 `bench/results/` 与 `bench/results/history/` 一键生成带 `growth-spec.md` 红线守卫与强制口径注脚的四渠道底稿。
