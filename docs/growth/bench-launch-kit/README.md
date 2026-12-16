# BM-Bench Launch Kit · 首批 3 篇可直接外发的增长实测稿

> **使用前 4 项自查（守 `docs/growth-spec.md` 与 `SUP-13`）**：
> 1. **数据零篡改**：所有数字均来自本仓 `bench/results/v1.23.6.json`、`models/`、`docs/model-recommendations.md` 与 `docs/baselines/app-rt-before-after.md`；发布前勿删「自测口径 / 样本量 / 局限性」注脚。
> 2. **配图直取自动生成 SVG**（转 PNG 2× 后上传 X / 小红书 / 知乎效果最佳）：
>    - 稿 1 配图：`bench/results/charts/bm-bench-rejected-vs-cascade.svg`
>    - 稿 2 配图：`bench/results/charts/bm-bench-thinking-tax.svg`
>    - 稿 3 配图：`bench/results/charts/bm-bench-wins.svg`
> 3. **外链归因**：对外链接优先挂 `https://belliedmonkey.cc/...` 自有域名 **307** 短链（带 UTM）或 GitHub 仓直链，绝不写第三方短码（`growth-spec §3`）。
> 4. **合规边界**：中文社区涉及中国大陆 App Store 下载时仅介绍中国版合法能力，不把国区未支持的厂商写成国区内置能力；竞品全名绝不进入 App Store Keywords（`BAN-26`）。

| # | 主题 | 建议主发渠道 | 核心钩子 | 文件 |
|---|---|---|---|---|
| 01 | 实测拒选 `Gemini 4 Live Translate` + `Gemini Transcribe Live 1` | X (EN) · HN · Reddit · V2EX · 知乎 | 端侧 ASR + LLM 级联在 ACL & FLEURS 上双双跑赢 Google 旗舰 S2S，且成本低、不 10 分钟断链 | [`01-why-we-rejected-gemini-4-live.md`](01-why-we-rejected-gemini-4-live.md) |
| 02 | 16 家大模型 API 74 组实测踩坑录 + `seed=42` 不可控真相 | HN · Reddit `r/LocalLLaMA` · X · 掘金 · V2EX | 思考 Token 饿死（68.9s→4.2s）、OpenRouter 发 `reasoning:low` 反慢 3×、`seed=42` 静默失效 | [`02-74-live-llm-api-thinking-tax.md`](02-74-live-llm-api-thinking-tax.md) |
| 03 | Swift + WKWebView 去卡顿 1,270× & 真机听译丢字率 4.08%→0.76% | X · HN · `r/macapps` · 少数派 · 掘金 · 小红书 | 硬核性能工程实录：设置打开 185ms→34ms（0 jank）、Keychain 离主线程降 1,270×、非诊真机降丢字 81% | [`03-eliminating-wkwebview-swift-jank-1270x.md`](03-eliminating-wkwebview-swift-jank-1270x.md) |
