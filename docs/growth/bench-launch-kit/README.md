# BM-Bench Launch Kit · 10 篇可复现增长实测稿 + v2 多平台社媒即发包

> **使用前 4 项自查（守 `docs/growth-spec.md` 与 `SUP-13`）**：
> 1. **数据零篡改**：所有数字均来自本仓冻结台账（`bench/results/v1.23.6.json`、`bench/results/site/bm-bench-{global,china}.json`、`bench/results/models/*.json`、`bench/results/competitive/*.json`、`docs/qa/experiments/*/REPORT.md`、`formal/learn-sync/check.sh`、`models/`、`docs/model-recommendations.md` 与 `docs/baselines/app-rt-before-after.md`）；发布前勿删「自测口径 / 样本量 / 人审计数 / 局限性」注脚（保留 `compositeScore=null`、`$0.00` 免费额度、`m2HumanAuditCount=40`、`aiAudioMosReview=44 / mosHumanReview=0`、`learn humanAuditCount=0`、`realUserFailureSamples=0`）。
> 2. **一键导出全部 15 张 2× Retina PNG 配图**（上传 X / Reddit / V2EX / 即刻 / 小红书前先跑导出命令，生成图默认落在 `bench/results/charts/png/`，已 `.gitignore` 不进仓库）：
>    ```bash
>    npm run bench:export-png
>    # 可选指定输出目录：npm run bench:export-png -- --out /path/to/pngs
>    ```
> 3. **外链归因（`growth-spec §3` / `§4`）**：国际渠道优先挂实时交互榜单 `https://belliedmonkey.cc/benchmarks` 或自有域名 **307** 短链 `https://belliedmonkey.cc/bench*`（绝不写第三方短码，`BAN-27`）；中国大陆渠道优先挂合规过滤榜单 `https://belliedmonkey.com/benchmarks`。下方 `/bench-01..06` 短链在配套官网 PR 合入并部署上线后生效，**部署回读确认前发帖请暂用实时榜单或对应 GitHub 直链**。
> 4. **合规边界**：中文社区涉及中国大陆 App Store 下载与 `belliedmonkey.com` 链接时，仅介绍中国版合法能力与境内可达引擎，绝不把国区未支持的厂商写成国区内置能力；竞品全名绝不进入 App Store Keywords（`BAN-26`）。

---

## 1. 稿件清单与短链映射（`01`–`09` + v2 社媒即发包）

| # | 主题 | 建议主发渠道 | 核心钩子 | 榜单 / 307 入口 | 文件 |
|---|---|---|---|---|---|
| 01 | 实测拒选 `Gemini 4 Live Translate` + `Gemini Transcribe Live 1` | X (EN) · HN · Reddit · V2EX · 知乎 | `BEL-340` 研究级联在 ACL & FLEURS 上双双跑赢 Google 旗舰 S2S，且现行端侧级联成本低、不 10 分钟断链 | `https://belliedmonkey.cc/bench-01` | [`01-why-we-rejected-gemini-4-live.md`](01-why-we-rejected-gemini-4-live.md) |
| 02 | 16 家大模型 API 79 组实测踩坑录 + `seed=42` 不可控真相 | HN · Reddit `r/LocalLLaMA` · X · 掘金 · V2EX | 思考 Token 饿死（`68.9s→4.2s`）、OpenRouter 发 `reasoning:low` 反慢 3×、`seed=42` 静默失效 | `https://belliedmonkey.cc/bench-02` | [`02-74-live-llm-api-thinking-tax.md`](02-74-live-llm-api-thinking-tax.md) |
| 03 | Swift + WKWebView 去卡顿 1,270× & 真机听译丢字率 `4.08%→0.76%` | X · HN · `r/macapps` · 少数派 · 掘金 · 小红书 | 硬核性能工程实录：设置打开 `185ms→34ms`（`0` jank）、Keychain 离主线程降 `1,270×`、非诊真机降丢字 `81%` | `https://belliedmonkey.cc/bench-03` | [`03-eliminating-wkwebview-swift-jank-1270x.md`](03-eliminating-wkwebview-swift-jank-1270x.md) |
| 04 | `$0.94` 横评 9 款翻译模型（972 次真跑）：没有全能冠军，反而抓出自家 App 4 个 Bug | HN · X (EN) · Reddit `r/LocalLLaMA` · V2EX · 掘金 · 知乎 | `deepseek-v4-flash` 网页翻译 `98.1%/979ms` 打平 `gpt-5-mini` 且便宜 `8.7×`；`gpt-5-mini` 在 `512` tok 听译里 `41.7%` 饿死；`gemini-3.1-flash-lite` 误中前缀烧 `2.6` 万思考 token | `https://belliedmonkey.cc/bench-04` | [`04-byok-translation-model-pareto-bench.md`](04-byok-translation-model-pareto-bench.md) |
| 05 | `$0.94` 基准抓出的 4 个真实线上 Bug：花 `$0.10` 修完并逐项实测前后对照 | HN · X (EN) · Reddit `r/LocalLLaMA` / `r/ExperiencedDevs` · V2EX · 掘金 · 知乎 | 13 字符前缀让 `gemini-3.1-flash-lite` 多付 `2.27×`（收窄后降 `56%`）；`kimi-k2.6`/`k3` `400→200`；`qwen-mt-turbo` 404 切 `qwen-mt-flash`（避开 `lite` 繁中误译）；`segCall` `512→1536` 零饿死且非思考模型 `+0` tok | `https://belliedmonkey.cc/bench-05` | [`05-bm-bench-caught-4-prod-bugs.md`](05-bm-bench-caught-4-prod-bugs.md) |
| 06 | 离开 FLEURS 后 `+33.4pp` 领先瞬间归零 + `$0.016` 语音探针抓出 2 个真实线上 Bug | HN · X (EN) · Reddit `r/LocalLLaMA` / `r/MachineLearning` · V2EX · 掘金 · 知乎 | 零 FLEURS 对照集（M2b）：`deepseek-v4-flash`（`692ms`，快 `3.1×`）与 `qwen3.8-max` 打平 `gemini-3.7-flash`（`100%`）；M4 TTS 抓出 `qwen-tts` 404 → `qwen3-tts-flash`（`13/13` 音色 200）与 `gpt-audio-mini` `1.00×–4.86×` 乱接话（`$0.0086` 三道守卫修完复验） | `https://belliedmonkey.cc/bench-06` | [`06-nonfleurs-control-and-tts-prod-bugs.md`](06-nonfleurs-control-and-tts-prod-bugs.md) |
| **07** | **BM-Bench v2 旗舰长文：12 条正交赛道全栈实测 + 11 项线上真 Bug + TLA+ 50 MB 配额同步** | **HN (`Show HN`) · X (EN/CN) · Reddit · V2EX · 知乎 · 掘金** | 全功能 12 赛道（`compositeScore=null`），11 项前后实测修复（`R2` `10%→85%`、Chrome PDF `61.5%→100%`、Vision 2 栏 `74.9%→2.25%`、FSRS `16→2` `Good`），TLA+ 穷举 **`537,751`** 状态证毕 50 MB 纯进度同步 | `https://belliedmonkey.cc/benchmarks` · `https://belliedmonkey.com/benchmarks` | [`07-bm-bench-v2-12-tracks-11-prod-bugs.md`](07-bm-bench-v2-12-tracks-11-prod-bugs.md) |
| **08** | **双盲跨厂商 AI 音频 MOS + 新加坡 `istio-envoy` 50% 幽灵 400 破案 + 144 张 AI 解析卡审计** | **HN · X (EN/CN) · Reddit `r/LocalLLaMA` / `r/MachineLearning` · V2EX · 知乎** | 9 选 2 跨厂商盲听评委（`0/6` 重叠、引擎级 `ρ=1.00`、`mosHumanReview=0`）抓出 5 处 `0% WER` 盲区；148 探针破案新加坡 `46.6%` HTTP 400（`54.2%→100%`）；`18/18` 非逐字解析卡全为良性搭配/词典原型 + 独立解析推荐 | `https://belliedmonkey.cc/benchmarks` · `https://belliedmonkey.com/benchmarks` | [`08-dual-blind-ai-audio-mos-and-notes-bench.md`](08-dual-blind-ai-audio-mos-and-notes-bench.md) |
| **09** | **5 大工作流免费/默认档公平竞品对照（`C1.1–C1.5`）与强制公开「竞品强在哪」** | **HN · Reddit `r/macapps` / `r/languagelearning` · X · V2EX · 少数派** | 严格三轨隔离、零编造竞品运行分：网页 `12/12`、实时听译/字幕、PDF/OCR、外语复习闭环逐项对比 Immersive / DeepL / Chrome / Safari / Apple / Anki / LingQ / Trancy，明写各自优势边界 | `https://belliedmonkey.cc/benchmarks` · `https://belliedmonkey.com/benchmarks` | [`09-head-to-head-vs-immersive-deepl-google.md`](09-head-to-head-vs-immersive-deepl-google.md) |
| **10** | **实时语音三巨头同场硬刚（Soniox vs Gemini Live vs OpenAI GPT Realtime，91 条冻结音频）** | **HN · X (EN/CN) · V2EX · 知乎** | 实锤 6 大上线硬坑：556ms 静音帧假 TTFA（真声 3,044ms）、`gemini-live-1` 长流 barge-in 腰斩（0/8）与 67% 缓存飙 `$7.48/hr`、120.36s 无预警强断 `1008`、三家把粤语误判越/泰语、2.1-mini S2T 漏截 `inAudio`、Soniox 21.4s `408`/墙钟静音计费（36 条隔离 AI 盲审如实披露，`semanticHumanReview=0`） | `https://belliedmonkey.cc/benchmarks` · `https://belliedmonkey.com/benchmarks` | [`10-realtime-voice-big3-head-to-head.md`](10-realtime-voice-big3-head-to-head.md) |
| **Pack** | **BM-Bench v2 多平台直接可贴草稿包（纯草稿，严禁自动发帖）** | **X (EN 7 条 / CN 7 条) · Show HN · Reddit 3 板块 · V2EX · 即刻 · 小红书** | 含逐平台字数/文化适配文案、≤80 字 HN 标题、中国版合规即刻/小红书底稿，以及全部 15 张 2× Retina PNG 精确配图表 | `https://belliedmonkey.cc/benchmarks` · `https://belliedmonkey.com/benchmarks` | [`social-pack-v2-ready-to-post.md`](social-pack-v2-ready-to-post.md) |

---

## 2. 稿件与 15 张 2× Retina 图表配对表

运行 `npm run bench:export-png` 后，以下 15 张 2× PNG 均生成于 `bench/results/charts/png/`：

| 图表文件（`bench/results/charts/`） | 2× PNG 尺寸 | 推荐搭配稿件 / 渠道 |
|---|---|---|
| `bm-bench-wins.svg` | `1720×892` | 稿 03 · 稿 06 · 稿 07 · X 首条 · HN · V2EX · 即刻 · 小红书封面 |
| `bm-bench-mt-pareto.svg` | `1840×1028` | 稿 04 · 稿 05 · 稿 06 · X 第 2 条 · `r/LocalLLaMA` |
| `bm-bench-thinking-tax.svg` | `1720×1032` | 稿 02 · 稿 05 · `r/LocalLLaMA` 补充图 |
| `bm-bench-rejected-vs-cascade.svg` | `1720×896` | 稿 01 · X 评论区 · `r/LocalLLaMA` |
| `bm-model-m3-asr-noise.svg` | `2160×1136` | 稿 07 · `r/LocalLLaMA` · V2EX（68 条加噪 ASR/VAD/LID） |
| `bm-model-m4-tts.svg` | `2200×1104` | 稿 08 · X 第 3 条 · `r/LocalLLaMA`（双盲 AI-MOS，注 `BEL-406` 后 QwenCloud `24/24`） |
| `bm-model-m5-simul.svg` | `2320×1220` | 稿 07 · `r/LocalLLaMA`（专用 MT 与同传每小时成本） |
| `bm-realtime-r1-listen.svg` | `2240×1248` | 稿 07 · `r/macapps` · 小红书图 3（R1 实时听译阶段归因） |
| `bm-realtime-r2-subtitles.svg` | `2280×1380` | 稿 07 · X 第 4 条 · 即刻（R2 字幕基线 + M2b Real-SA v2，注 `BEL-408` 后 `85%`） |
| `bm-learn-l1.svg` | `1960×1572` | 稿 07 · 稿 08 · X 第 5 条 · `r/languagelearning` · 小红书图 4 |
| `bm-docs-d2-ocr-quick.svg` | `2400×1640` | 稿 07 · `r/macapps` · V2EX（7 引擎 OCR + Mac 快译） |
| `bm-web-w2-ux2.svg` | `1960×1220` | 稿 07 · X 第 7 条 · `r/macapps` · 小红书图 2 |
| `bm-comp-c1-web.svg` | `1920×1220` | 稿 09 · `r/macapps`（注 `BEL-431` 后 `C1.1` 为 `12/12`） |
| `bm-comp-c1-realtime.svg` | `2240×1392` | 稿 09（C1.2 实时听译 + C1.3 实时字幕竞品矩阵） |
| `bm-comp-c1-docs-learn.svg` | `2280×1432` | 稿 09 · `r/languagelearning`（C1.4 文档 + C1.5 学习竞品矩阵） |
| `bm-realtime-big3-pareto.svg` | `2080×1176` | 稿 10 · X (EN/CN) 首条 · HN · V2EX（三巨头质量 × 真实小时成本 × 长流断崖） |
| `bm-realtime-big3-pitfalls.svg` | `2040×1292` | 稿 10 · X (EN/CN) 第 2 条 · HN · 知乎（6 大实测硬坑总览卡） |

> **自动生成版本差分草稿**：每次新版本发版后，可用 `npm run bench:marketing -- --stdout`（或 `--out /tmp/bench-drafts`）基于 `bench/results/` 与 `bench/results/history/` 一键生成带 `growth-spec.md` 红线守卫与强制口径注脚的四渠道底稿。
