# 实验记录

这里只收研究记录和计划，不是产品入口，也不发布。

| 目录 | 是什么 |
|---|---|
| [`sa-sv-36-llm-judge-20261113/`](sa-sv-36-llm-judge-20261113/INDEX.md) | 2026-11-13/14 的 36 条 SpeechAnalyzer 与 SenseVoice 组件实验，以及 partial LLM 评委、两次入口 FAIL、未执行的 15 条补评 |
| [`e2e-b1-text-mt-20261114/`](e2e-b1-text-mt-20261114/REPORT.md) | 端到端文本基线 B1：同 36 条，A 金标输入 vs B 产品 ASR 输入。**其 B 条件数字已被 B1b 取代**，A 条件不受影响 |
| [`e2e-b1b-unified-judge-20261118/`](e2e-b1b-unified-judge-20261118/REPORT.md) | A/B 两条件用同一份提示词重判：B 条件意义 58.3% → 66.2%，条目 14/36 → 22/36，A 仍 36/36 |
| [`e2e-b2-chain-20261118/`](e2e-b2-chain-20261118/REPORT.md) | 端到端链路第一次真跑：音频 → SpeechAnalyzer → 翻译 → 判审 + 机械检查。ASR 36/36 复现，译文 22/36 复现；聚合仍 22/36，噪声底约 ±2 条。附 `docs/qa/checks/` 的专名/数字检查器 |
| [`e2e-b2c-noise-20261118/`](e2e-b2c-noise-20261118/REPORT.md) | 翻译阶段可复现性：`seed` 被接受但不被遵守（6 次重复 2–5 种输出），评委条目级 12/12 稳定；边界 item 一次采样等于掷硬币。给出重复采样协议与成本（N=3 → ±2 点，N=12 → ±1 点），聚合器 `docs/qa/checks/repro-aggregate.js` 已进测试 |
| [`e2e-b1c-judge-gold-20261118/`](e2e-b1c-judge-gold-20261118/REPORT.md) | 50 条评委金标与校准结果。金标是**草案派生**（用户接受草案、0 格修改）：条目级 TPR judge-a 62.5% / judge-b 82.3%，双评委任一判错覆盖 14/17，漏掉的 3 条全是专名/品牌/职衔 |
| [`bel20-nondiag-effect-gate-20261212/`](bel20-nondiag-effect-gate-20261212/REPORT.md) | BEL-20 / BEL-350 实时听译纯非诊 4 轮 iPhone 效果门对照（PR #800/#801）：5 项工程不回归指标全持平或优于基线（`dup 0.00%` / `drop 0.76%` / `badCut 0.00%` / `fallback 1.33%` / `lat.pass p50 2644 ms`、`abbr2 4/4`），`PASS-WITH-ACCEPT`（限于 iPhone 国际版 `zh/en` 模型路，含 `E0/R0/B15/2A` 残余、`semanticHumanReview=0`） |
| [`bm-bench-m2-mt-pareto-20261216/`](bm-bench-m2-mt-pareto-20261216/REPORT.md) | BM-Bench M2 多模型应用契约翻译 Pareto 评测（BEL-383，9 款现网模型 × 36 条冻结 `Track-P` 样本 × `N=3` = 972 次调用 + 1,568 次双盲评委，`$0.94` BYOK、`$0` 免费额度）：`deepseek-v4-flash` 领跑 `P_PAGE`（`98.1%` / `979ms` / `$0.0045/10k`）与 `P_SEG`（`100%`），`google/gemini-3.7-flash` 领跑噪声 ASR `P_CORRECT`（`80.6%`）与综合（`89.8% ± 1.3pp`），并抓出 4 处真实线上配置/预算缺陷；附 40 条盲审表（`semanticHumanReview=0`） |
| [`bel386-provider-fixes-20261216/`](bel386-provider-fixes-20261216/REPORT.md) | BEL-386 针对 BM-Bench M2 抓出的 4 处现网参数/目录/预算缺陷的修复与修复前后实测对照（198 次真跑 + 3 次公开目录查询，`$0.1019` BYOK、`$0` 免费额度）：`gemini-3.1-flash-lite` 收窄前缀后思考 `5,535→0`、实付 `$0.0248→$0.0109/10k`（`-56%`）；`kimi-k2.6`/`kimi-k3` 省去 `temperature` 从 HTTP 400 恢复 200（三契约 4/4 通过）；`qwen-mt-turbo` 404 下架切至实测通过 `zh-TW` 的 `qwen-mt-flash`（`1,052ms`）；`segCall` 预算 `512→1536` 使 `gpt-5-mini` `P_SEG` `4/6→6/6`、`P_CORRECT` `12/12` 零饿死且非思考模型 `+0` token（`semanticHumanReview=0`） |
| [`bm-bench-phase2-20261216/`](bm-bench-phase2-20261216/REPORT.md) | BM-Bench v1 Phase 2 全栈扩展评测（BEL-384，`$0.0872` BYOK、`$0` 免费额度）：① `BM-Web` 离线 60s 字幕预翻与单行预算仿真（稳态 `100%` 命中 / `0` 静默丢句 / `9,908` 渲染检查 `100%` 合规 / `45/45` 排版门）；② `BM-Docs` 英国 OGL v3.0 抽取 + 16 单元实测（`100%` 单元/格对齐/列表标号/数字实体通过，诚实记录 DWP 源站 HTTP 503）；③ `BM-Model M4 TTS` 抓出 **2 处真实线上缺陷**（DashScope `qwen-tts` 返回 `6/6` HTTP 404、`gpt-audio-mini` `3/6` 忽略复述改聊天回答绕过 `<0.4` 护栏，证实 `qwen3-tts-flash` 境内可用）；④ `BM-Model M2b` 非 FLEURS 对照集（12 条零 FLEURS × 4 模型 × `N=2` = 96 次调用 + 152 次双盲评委）：`gemini-3.7-flash`、`deepseek-v4-flash`（`692ms`）与 `qwen3.8-max` 三方打平 **`100.0%`**（`qwen-plus` `83.3%`），强指向 Phase 1 FLEURS `+33.4pp` 领先含语料重叠因素（`semanticHumanReview=0`、`mosHumanReview=0`） |
| [`bel388-tts-entity-fixes-20261216/`](bel388-tts-entity-fixes-20261216/REPORT.md) | BEL-388 现网 TTS 生产缺陷与实体校验修复实测（`$0.0086` BYOK、`$0` 免费额度）：① DashScope 中国版 `qwen-tts` 404 `Model not exist.` → `qwen3-tts-flash` 200（`678–812ms` API / `1019–1473ms` 含 WAV 下载，13 音色全 200）；② `parseAudioSse` 加固拦截 `openai/gpt-audio-mini` 的 `1.00×–4.86×` 聊天回复/前导废话（`spoken_mismatch`）并放行逐字/数字朗读；③ `entity-check.js` 补齐英/中负指数口语表达 |

全链路阶段和业务形态的计划索引在 [`docs/baselines/README.md`](../../baselines/README.md)。那份索引从仍开放的 PR #663 抄出计划正文，不含其未复验实现。
