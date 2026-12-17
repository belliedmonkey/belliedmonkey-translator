# BM-Bench v2 Ready-to-Post Social Pack (`DRAFT ONLY — Human Approval Required Before Posting`)

> **Strict Operational Guardrails**:
> - **Draft-only**: Nothing in this file has been posted anywhere. Copy-paste manually after human review.
> - **100% Frozen-Ledger Grounded**: Every metric comes verbatim from `bench/results/site/bm-bench-{global,china}.json`, `docs/qa/experiments/*/REPORT.md`, and `formal/learn-sync/check.sh`.
> - **Honesty Invariants Preserved**: `compositeScore = null`, `freeCreditSpendUsd = $0.00`, `m2HumanAuditCount = 40` (`draft-derived-human-approved`, `90.0%` dual agree, `87.5%` defect recall), `aiAudioMosReview = 44` / `36` pairs (**`mosHumanReview = 0`**), `learn humanAuditCount = 0`, `realUserFailureSamples = 0`, opt-out anonymous usage events (never page content/audio/keys).
> - **China Channel Compliance**: Drafts targeting mainland China channels (`即刻` / `小红书` / `V2EX` 中国版引导) point to `https://belliedmonkey.com/benchmarks` and strictly avoid forbidden China-store foreign brand claims (`ChinaGate` 0 hits).
> - **Generate 2× Retina PNGs before uploading**: run `npm run bench:export-png` (outputs all 15 PNGs to gitignored `bench/results/charts/png/`).

---

## 0. Ready-to-Attach 2× Retina Chart PNG Inventory

Run `npm run bench:export-png` once locally to populate all 15 crisp 2× PNGs (dark `#120F0E` canvas, verified exact `2×` SVG dimensions):

| # | Chart SVG (Committed) | 2× Retina PNG (Local `bench:export-png`) | 2× Size | Size (KB) | Best Channel Pairing & Snapshot Note |
|---:|---|---|---|---:|---|
| 1 | [`bm-bench-wins.svg`](../../../bench/results/charts/bm-bench-wins.svg) | [`bm-bench-wins.png`](../../../bench/results/charts/png/bm-bench-wins.png) | `1720×892` | `395.5` | X Tweet 1 · HN · `r/macapps` · V2EX · 小红书 Cover (Before-vs-After hero wins) |
| 2 | [`bm-bench-mt-pareto.svg`](../../../bench/results/charts/bm-bench-mt-pareto.svg) | [`bm-bench-mt-pareto.png`](../../../bench/results/charts/png/bm-bench-mt-pareto.png) | `1840×1028` | `285.4` | X Tweet 2 · `r/LocalLLaMA` · V2EX (M2 9-model MT Pareto, `$0.94` BYOK) |
| 3 | [`bm-bench-thinking-tax.svg`](../../../bench/results/charts/bm-bench-thinking-tax.svg) | [`bm-bench-thinking-tax.png`](../../../bench/results/charts/png/bm-bench-thinking-tax.png) | `1720×1032` | `190.0` | `r/LocalLLaMA` · X reply (79 probes / 16 hosts thinking-token tax) |
| 4 | [`bm-bench-rejected-vs-cascade.svg`](../../../bench/results/charts/bm-bench-rejected-vs-cascade.svg) | [`bm-bench-rejected-vs-cascade.png`](../../../bench/results/charts/png/bm-bench-rejected-vs-cascade.png) | `1720×896` | `180.5` | X reply · `r/LocalLLaMA` (Rejected flagship S2S & edge models vs cascade) |
| 5 | [`bm-model-m3-asr-noise.svg`](../../../bench/results/charts/bm-model-m3-asr-noise.svg) | [`bm-model-m3-asr-noise.png`](../../../bench/results/charts/png/bm-model-m3-asr-noise.png) | `2160×1136` | `320.8` | `r/LocalLLaMA` · V2EX (M3 68-clip ASR/VAD/LID noise ladder) |
| 6 | [`bm-model-m4-tts.svg`](../../../bench/results/charts/bm-model-m4-tts.svg) | [`bm-model-m4-tts.png`](../../../bench/results/charts/png/bm-model-m4-tts.png) | `2200×1104` | `293.0` | X Tweet 3 · `r/LocalLLaMA` · V2EX *(Note: frozen Wave 1 shows QwenCloud Global `13/24`; post-`BEL-406` is `24/24`)* |
| 7 | [`bm-model-m5-simul.svg`](../../../bench/results/charts/bm-model-m5-simul.svg) | [`bm-model-m5-simul.png`](../../../bench/results/charts/png/bm-model-m5-simul.png) | `2320×1220` | `466.7` | `r/LocalLLaMA` · V2EX (M5a dedicated MT & M5b SimulMT/S2S hourly cost) |
| 8 | [`bm-realtime-r1-listen.svg`](../../../bench/results/charts/bm-realtime-r1-listen.svg) | [`bm-realtime-r1-listen.png`](../../../bench/results/charts/png/bm-realtime-r1-listen.png) | `2240×1248` | `290.9` | `r/macapps` · 小红书 Slide 3 (R1 Listen stage attribution & latency) |
| 9 | [`bm-realtime-r2-subtitles.svg`](../../../bench/results/charts/bm-realtime-r2-subtitles.svg) | [`bm-realtime-r2-subtitles.png`](../../../bench/results/charts/png/bm-realtime-r2-subtitles.png) | `2280×1380` | `368.3` | X Tweet 4 · `r/macapps` · 即刻 *(Shows pre-`BEL-408` `10%` E2E + M2b Real-SA v2; note post-`BEL-408` jumped to `85%` / `0` flashes)* |
| 10 | [`bm-learn-l1.svg`](../../../bench/results/charts/bm-learn-l1.svg) | [`bm-learn-l1.png`](../../../bench/results/charts/png/bm-learn-l1.png) | `1960×1572` | `672.7` | `r/languagelearning` · X Tweet 5 · 小红书 Slide 4 (L1 learning, AI notes & FSRS) |
| 11 | [`bm-docs-d2-ocr-quick.svg`](../../../bench/results/charts/bm-docs-d2-ocr-quick.svg) | [`bm-docs-d2-ocr-quick.png`](../../../bench/results/charts/png/bm-docs-d2-ocr-quick.png) | `2400×1640` | `491.1` | `r/macapps` · V2EX (D2 7-engine OCR + Q1 Mac Quick Translate) |
| 12 | [`bm-web-w2-ux2.svg`](../../../bench/results/charts/bm-web-w2-ux2.svg) | [`bm-web-w2-ux2.png`](../../../bench/results/charts/png/bm-web-w2-ux2.png) | `1960×1220` | `372.2` | `r/macapps` · 小红书 Slide 2 (W2 webpage/media + UX2 Mac native RSS) |
| 13 | [`bm-comp-c1-web.svg`](../../../bench/results/charts/bm-comp-c1-web.svg) | [`bm-comp-c1-web.png`](../../../bench/results/charts/png/bm-comp-c1-web.png) | `1920×1220` | `335.7` | X reply · `r/macapps` *(Frozen Wave 1 shows `11/12`; post-`BEL-431` is `12/12`)* |
| 14 | [`bm-comp-c1-realtime.svg`](../../../bench/results/charts/bm-comp-c1-realtime.svg) | [`bm-comp-c1-realtime.png`](../../../bench/results/charts/png/bm-comp-c1-realtime.png) | `2240×1392` | `468.3` | Post #09 competitive thread (C1.2 Listen + C1.3 Subtitles) |
| 15 | [`bm-comp-c1-docs-learn.svg`](../../../bench/results/charts/bm-comp-c1-docs-learn.svg) | [`bm-comp-c1-docs-learn.png`](../../../bench/results/charts/png/bm-comp-c1-docs-learn.png) | `2280×1432` | `427.4` | `r/languagelearning` · Post #09 (C1.4 Docs + C1.5 Learning) |

---

## 1. X / Twitter — English Thread (7 Tweets, Every Tweet ≤ 280 Chars)

### Tweet 1 (Hook + Hero Chart)
- **Attach**: [`bm-bench-wins.png`](../../../bench/results/charts/png/bm-bench-wins.png)

> We benchmarked every feature of our GPL-3.0 BYOK translator across 12 orthogonal tracks (not just LLM BLEU).
>
> Result: caught 11 flagship prod bugs past green unit tests + proved our 50 MB quota sync in TLA+ across 537,751 states.
>
> Zero composite score. Thread 🧵

### Tweet 2 (Killer Data Point 1 — M2 + M2b Real-SA)
- **Attach**: [`bm-bench-mt-pareto.png`](../../../bench/results/charts/png/bm-bench-mt-pareto.png)

> 1/ Translation Pareto (9 live models, 972 calls, $0.94 BYOK, 40-item blind calibration: 90.0% agree / 87.5% defect recall):
>
> • deepseek-v4-flash ties #1 webpage MT (98.1%, 979ms, $0.0045/10k)
> • Off FLEURS on real Apple SA (M2b v2), Gemini's +33.4pp lead shrank to +6.3pp.

### Tweet 3 (Killer Data Point 2 — Dual Blind AI-Audio MOS + Ghost 400)
- **Attach**: [`bm-model-m4-tts.png`](../../../bench/results/charts/png/bm-model-m4-tts.png)

> 2/ TTS + Dual Blind AI-Audio MOS (44 tracks, 36 A/B pairs, 0/6 vendor overlap, mosHumanReview=0):
>
> • Channel rank vs RT-ASR: Spearman ρ=1.00
> • Caught 5 defects missed by 0% WER (dropped "$", polyphones)
> • Fixed Singapore istio-envoy ghost 400: 54.2% → 100.0% (24/24).

### Tweet 4 (Killer Data Point 3 — Real-Time Subtitles & Native Fixes)
- **Attach**: [`bm-realtime-r2-subtitles.png`](../../../bench/results/charts/png/bm-realtime-r2-subtitles.png)

> 3/ Real-time subtitles & Mac/iOS fixes caught by benchmarking real audio/PDFs/clipboards:
>
> • Swift MTUtteranceFinalizer: 15/8 dB forced cuts 100% → 0%, E2E pass 10% → 85% (+75pp), blank flashes 284 → 0
> • Apple Vision 2-col EN WER: 74.9% → 2.25%
> • Chrome ZH PDF: 61.5% → 100%.

### Tweet 5 (FSRS Ease-Hell + AI Sentence Notes Audit)
- **Attach**: [`bm-learn-l1.png`](../../../bench/results/charts/png/bm-learn-l1.png)

> 4/ Learning track (BM-Learn L1, humanAuditCount=0):
>
> • Fixed FSRS ease-hell: 3-lapse recovery 16 → 2 Good reps, 180d due peaks down 86%–97%
> • Audited 144 live AI sentence-notes cards: 18/18 non-verbatim samples were benign idioms/lemmas (0 hallucinations).

### Tweet 6 (TLA+ Punchline)
- **Attach**: *(text-only or code screenshot of `bash formal/learn-sync/check.sh`)*

> 5/ Benchmark L1.6 caught our 50 MB quota trigger blocking progress-only review sync.
>
> We added compact `t:'p'` patches + bounded `kind='reviews'` + split watermarks — then checked all 6 invariants in TLA+ across 537,751 distinct states (0 errors) + 6/6 real JS replays.

### Tweet 7 (Honesty + CTA)
- **Attach**: [`bm-web-w2-ux2.png`](../../../bench/results/charts/png/bm-web-w2-ux2.png)

> 6/ Every rejected flagship (Gemini 4 Live, Hy-MT2 1.8B, Doubao Seed MT) & every gap where rivals beat us stays public. $0 free credit spent; opt-out anonymous usage only.
>
> Live: https://belliedmonkey.cc/benchmarks
> Code: https://github.com/belliedmonkey/belliedmonkey-translator

---

## 2. X / Twitter — 中文线程（7 条）

### 第 1 条（钩子 + 总战绩图）
- **配图**：[`bm-bench-wins.png`](../../../bench/results/charts/png/bm-bench-wins.png)

> 1/ 我们把开源翻译工具（大肚猴翻译，GPL-3.0，BYOK）的全部功能拆成 12 条正交基准赛道跑了一遍——不只测大模型 BLEU。
>
> 结果：当场抓出 11 项单测全绿却在线上坏掉的真 Bug，还用 TLA+ 穷举 537,751 个状态证完了 50 MB 配额同步。绝不混拼总分 🧵

### 第 2 条（M2 帕累托 + M2b 真端侧非 FLEURS）
- **配图**：[`bm-bench-mt-pareto.png`](../../../bench/results/charts/png/bm-bench-mt-pareto.png)

> 2/ 翻译帕累托（9 款模型、972 次调用、$0.94 BYOK；40 条盲审标定一致率 90.0% / 缺陷召回 87.5%）：
> • deepseek-v4-flash 网页翻译 98.1% / 979ms / $0.0045/万字
> • 离开 FLEURS 走真端侧 Apple SA（M2b v2），Gemini +33.4pp 领先收敛至 +6.3pp。

### 第 3 条（双盲 AI 音频 MOS + 新加坡 400 破案）
- **配图**：[`bm-model-m4-tts.png`](../../../bench/results/charts/png/bm-model-m4-tts.png)

> 3/ TTS 双独立跨厂商盲听 AI-MOS（44 条音轨 / 36 组 A/B、0/6 厂商重叠、诚实标 mosHumanReview=0）：
> • 引擎排序与客观 RT-ASR Spearman ρ=1.00
> • 抓出 5 处 0% WER 漏掉的听感坑（吞 "$"、多音字）
> • 破案新加坡 istio-envoy 幽灵 400：54.2% → 100.0%（24/24）。

### 第 4 条（实时字幕 + 文档 / OCR / 剪贴板）
- **配图**：[`bm-realtime-r2-subtitles.png`](../../../bench/results/charts/png/bm-realtime-r2-subtitles.png)

> 4/ 跑真实音频、PDF 与剪贴板抓出的硬核 Bug 前后对照：
> • Swift MTUtteranceFinalizer：15/8 dB 强切 100% → 0%，端到端通过率 10% → 85%（+75pp），字幕闪空 284 → 0
> • Apple Vision 双栏 EN WER：74.9% → 2.25%
> • Chrome 中文标签 PDF 留字：61.5% → 100%。

### 第 5 条（外语学习 FSRS + 144 张 AI 解析卡）
- **配图**：[`bm-learn-l1.png`](../../../bench/results/charts/png/bm-learn-l1.png)

> 5/ 外语学习赛道（BM-Learn L1，humanAuditCount=0）：
> • 根治 FSRS Ease-Hell：3 连忘恢复 16 → 2 连 Good，180 天峰值待复习直降 86.3%–97.0%
> • 审计 144 张 AI 句子解析卡：归档 18/18 非逐字样本全为良性搭配/词典原型（0 幻觉），并上线独立解析模型推荐。

### 第 6 条（TLA+ 50 MB 纯进度同步）
- **配图**：*（纯文字或 `bash formal/learn-sync/check.sh` 终端截图）*

> 6/ L1.6 实测发现 50 MB 硬配额会把纯进度同步一起挡死。
>
> 我们补了增量 `t:'p'` 进度补丁行 + 有界 `kind='reviews'` + 双推进水位，并用 TLA+ 穷举验证全部 6 条不变量：537,751 个独立状态 + 111,760 混合配额状态 0 反例，真实 JS 回放 6/6 全绿。

### 第 7 条（诚实边界 + 入口）
- **配图**：[`bm-web-w2-ux2.png`](../../../bench/results/charts/png/bm-web-w2-ux2.png)

> 7/ 拒选的大厂模型（Gemini 4 Live / Hy-MT2 1.8B / 豆包专用翻译）与 5 大工作流「竞品强在哪」全部公开。免费额度消耗 $0.00，匿名用量事件一键可关。
>
> 国际榜单：https://belliedmonkey.cc/benchmarks
> 中国榜单：https://belliedmonkey.com/benchmarks
> 仓库：https://github.com/belliedmonkey/belliedmonkey-translator

---

## 3. Hacker News (`Show HN`)

### Title Options (All Verified ≤ 80 Characters)
1. `Show HN: BM-Bench v2 – 12-track translator benchmark, 11 bugs caught, TLA+ sync` *(79 chars)*
2. `Show HN: Benchmarking a BYOK translator across 12 tracks (11 bugs + TLA+ proof)` *(79 chars)*
3. `Show HN: We benchmarked our translator's 12 tracks and proved sync in TLA+` *(74 chars)*

- **Submission URL**: `https://belliedmonkey.cc/benchmarks` (or `https://github.com/belliedmonkey/belliedmonkey-translator/blob/main/docs/growth/bench-launch-kit/07-bm-bench-v2-12-tracks-11-prod-bugs.md`)

### First Comment (Author Engineering Breakdown — Paste Immediately After Posting)

> Hi HN — author of BelliedMonkey Translator (GPL-3.0, Safari iOS/iPadOS/macOS + Chrome + Firefox, bring-your-own-key direct to your chosen provider, optional $0.20 capped free credit).
>
> We stopped quoting generic BLEU/COMET numbers because mocked unit tests were 100% green while real production edge cases were quietly failing. Over the last few weeks we built **BM-Bench v2**: 12 orthogonal tracks (`M1–M5`, `R1–R2`, `L1`, `D2`, `Q1`, `W2`, `UX2`, `C1`) with machine-checked JSON ledgers, deterministic SVGs, and `compositeScore === null` (we never blend unrelated metrics).
>
> The biggest engineering payoff was catching **11 flagship production bugs** (20+ discrete defects across v1+v2) and proving every fix Before vs. After:
>
> 1. **Swift `MTUtteranceFinalizer` (`R2`, PR `#836`)**: A hardcoded `rms > 0.012` + 5s cap was guillotining `100%` of noisy utterances at 15/8 dB SNR. Replacing it with Silero VAD + adaptive 12th-percentile noise floor dropped forced cuts `100% → 0.0%`, pulled Clean/15/8 dB EN WER down to batch parity (`18.1/26.8/29.3% → 4.82/7.32/9.76%`), lifted E2E dual-judge pass `10% → 85%` (`+75pp`), and eliminated `79` (short) / `284` (15m) blank-bar flashes.
> 2. **Singapore `istio-envoy` ghost HTTP 400 (`M4`, PR `#842`)**: Controlled experiments across 148 raw calls proved ~50% of `maas.qwencloudapi.com` (`ap-southeast-1`) `qwen3-tts-flash` replicas return `HTTP 400 Invalid voice specified` on identical valid payloads (Beijing control: `28/28` 200). A tightly scoped same-voice retry lifted 24-item live success from `54.17% → 100.00%` (`P50 2,800ms`).
> 3. **Dual cross-vendor blind AI-Audio MOS (`M4`, `BEL-394`)**: 7 of 9 multimodal audio models failed our 4-clip acoustic gate because seeing reference text in the same prompt made their language priors override what was actually in the waveform. Splitting into reference-blind waveform transcription first → text alignment second with two `0/6`-overlap judges (`gemini-3.7-flash` + `mimo-v2.6-pro`, 44 tracks / 36 A/B pairs, `$0.2306` BYOK) hit `Spearman ρ = 1.00` against channel RT-ASR and caught 5 perceptual bugs missed by `0% WER` (like `qwen3-tts-flash` silently dropping `$` in `$29.99`).
> 4. **Chrome ZH tagged PDF, iPhone 16k truncation, & Mac clipboard safety (`D2`/`Q1`, PR `#840`)**: Nested empty MCID `/Span` wrappers dropped `38.52%` of Chinese chars (`61.5% → 100.0%`); iPhone `ExtEngine.js` truncated 16k-char inputs while returning `ok:true` (`3/4 → 4/4` chunked); Mac clipboard snapshot exceeding `2 MiB` on Retina PNGs restored `[]` wiping the user's clipboard (fixed to atomic `16 MiB` + zero-wipe guard, `7/10 → 10/10`); Apple Vision 2-col EN WER dropped `74.9% → 2.25%`.
> 5. **FSRS ease-hell + TLA+ 50 MB quota sync (`L1`, PR `#833` & `#843`)**: Fixed 3-lapse recovery (`16 → 2` `Good` reps, 180d due peaks `-86.3%` to `-97.0%`). And when `L1.6` caught our 50 MB hard-quota trigger blocking progress-only sync, we added additive `t:'p'` patches + bounded `kind='reviews'` (`<= 64 KB` / `+5 MB` ceiling) + split watermarks and verified all 6 invariants in TLC across **537,751 distinct states** (`LearnSync.cfg`, 0 errors) + **111,760 states** (`LearnSyncQuotaMixed.cfg`) + 6/6 real JS replays (`bash formal/learn-sync/check.sh`).
>
> **Honest limitations & caveats**:
> - `mosHumanReview = 0` — AI-Audio MOS is strictly isolated under `aiAudioMos*` fields and never presented as human listening MOS.
> - `m2HumanAuditCount = 40` is `draft-derived-human-approved` (`90.0%` dual agree, `87.5%` combined defect recall); `M2b` / `R1` / `R2` / `L1` / `D2` / `W2` have `semanticHumanReview = 0` / `humanAuditCount = 0`.
> - 4 physical USB device UX cells and live competitor DOM/room-acoustic captures remain pending (zero fabricated competitor numbers; `C1.1–C1.5` includes a mandatory *"Where Competitors Beat Us Today"* section on every workflow).
> - Privacy: with your own key, translation requests go straight from browser/app to your provider; optional $0.20 free credit relays text without storing it; opt-out anonymous usage events (never page content, audio, or keys) are documented in `docs/telemetry-design.md`.
>
> Local reproduction (`$0.00`): `npm run bench:status && npm run bench:validate && bash formal/learn-sync/check.sh`
> Happy to answer questions on TLA+ modeling, Safari iOS MV3 workarounds, or multimodal audio judge failure modes.

---

## 4. Reddit — Subreddit-Specific Drafts

### 4A. `r/macapps`
- **Title**: `I benchmarked every Mac/iOS subsystem of my open-source BYOK translator (Quick Translate, Core Audio live subtitles, Vision OCR, WKWebView RT) — and caught 11 real bugs`
- **Attach**: [`bm-docs-d2-ocr-quick.png`](../../../bench/results/charts/png/bm-docs-d2-ocr-quick.png) + [`bm-web-w2-ux2.png`](../../../bench/results/charts/png/bm-web-w2-ux2.png)
- **Body**:
  - Built **BelliedMonkey Translator** (GPL-3.0, Mac + iPhone/iPad app + Safari/Chrome/Firefox extensions, `$0` subscription, bring your own API key + optional `$0.20` free credit).
  - Instead of trusting mocked unit tests, ran a 12-track native & web benchmark (`BM-Bench v2`) on real macOS APIs:
    - **Mac Quick Translate & Clipboard Safety (`Q1`, PR `#840`)**: Live first-char P50 `296 ms`. Isolated `NSPasteboard` tests caught a nasty edge case: a `2.48 MiB` Retina screenshot exceeded our `2 MiB` snapshot cap and restored `[]`, wiping the clipboard! Fixed to atomic `16 MiB` + zero-wipe guard on `17/18 MiB` overflow (`7/10 → 10/10`, `NSPasteboard.general` untouched).
    - **On-Device Apple Vision `.accurate` OCR (`D2`, PR `#840`)**: `$0`, `166 ms` P50. Caught a non-transitive line-assembly bug interleaving two-column layouts — fixing vertical gutter detection dropped 2-column EN WER from **`74.88% → 2.25%`** (`-72.63pp`).
    - **System-Wide Core Audio Tap Live Subtitles (`R2`, PR `#836`)**: On macOS 26, floats a non-activating bilingual bar over fullscreen video at `$0/hr` on-device Apple `SpeechAnalyzer` (`19.6 MB` active RSS, `RTF 0.0237`). Replacing hardcoded RMS VAD with `MTUtteranceFinalizer` cut 15/8 dB forced cuts **`100% → 0%`**, lifted E2E pass **`10% → 85%`**, and eliminated `284` blank-bar flashes over 15 minutes.
    - **WKWebView / Swift UI Smoothness (`UX2`)**: Mac Settings open **`185ms → 34ms`** (`0` jank), Keychain off main thread **`1,270×`**, `tts-probe` **`1,400×`**.
  - Honest caveats: Live Subtitles / Live Interpret require macOS 26 / iOS 26; 4 physical USB device RT cells still pending; opt-out anonymous usage events (never page content, audio, or keys).
  - Interactive dashboard: `https://belliedmonkey.cc/benchmarks` · Repo: `https://github.com/belliedmonkey/belliedmonkey-translator`

### 4B. `r/LocalLLaMA`
- **Title**: `We tested 9 multimodal LLMs as blind TTS audio judges (7 failed due to reference-text prior leakage) + 9-model translation Pareto & zero-FLEURS real-ASR control`
- **Attach**: [`bm-model-m4-tts.png`](../../../bench/results/charts/png/bm-model-m4-tts.png) + [`bm-bench-mt-pareto.png`](../../../bench/results/charts/png/bm-bench-mt-pareto.png)
- **Body**:
  - Three methodology takeaways from **BM-Bench v2** (all ledgers & runners GPL-3.0, `$0.00` free credit, strict BYOK):
    1. **Reference-text prior contamination kills single-turn multimodal audio judges (`BEL-394`)**: When we fed a 4-clip known-defect gate to 9 multimodal audio models alongside reference text, 7 failed (`qwen3.8-omni-flash` & `voxtral-small-24b` hallucinated the reference text over garbled audio and scored `4.0–5.0`; `gpt-audio-mini` transcribed a chatbot reply verbatim and still scored `5.0`). Splitting into **Stage 1: pure waveform transcription/prosody with zero reference text → Stage 2: text-only alignment** with two `0/6`-vendor-overlap judges (`google/gemini-3.7-flash` + `xiaomi/mimo-v2.6-pro`, 44 tracks / 36 order-swapped A/B pairs, `$0.23` BYOK, `mosHumanReview = 0`) achieved **channel-level `Spearman ρ = 1.00`** vs RT-ASR and caught 5 defects missed by `0% WER` (`$` dropped in `$29.99`, `dropped → drubbed`, Mandarin polyphones).
    2. **Checking your own leaderboard for FLEURS overlap (`M2` vs `M2b v2`)**: On FLEURS-derived noisy ASR repair (`P_CORRECT`), `gemini-3.7-flash` led by `+33.4pp` (`80.6%` vs `47.2%`). On 16 zero-FLEURS items pushed through real on-device Apple `SpeechAnalyzer` (`EN WER 14.85% / ZH CER 18.19%`), the gap shrank to **`+6.3pp`** (`gemini-3.7-flash` `93.8%` vs `qwen3.8-max` `87.5%` vs `qwen-plus` `81.3%` vs `deepseek-v4-flash` `75.0%` at `717ms`). Meanwhile on webpage MT (`P_PAGE`), `deepseek-v4-flash` tied #1 (`98.1%`, `979ms`, `$0.0045/10k`), backed by a 40-item blind calibration (`90.0%` dual agree, `87.5%` defect recall w/ `entity-check.js`).
    3. **Live API drift & thinking-token tax (`M1` + `M5` + `BEL-406`)**: Across 79 live probes on 16 hosts, untuned reasoning defaults stall 20–120s (`glm-4.6` `68.9s → 4.2s`), `seed=42` returns HTTP 200 while being ignored (`SE = ±3.4pp` at `N=1`), and Singapore `istio-envoy` returned `HTTP 400 Invalid voice specified` on `46.6%` (`69/148`) of valid `qwen3-tts-flash` calls. Plus we keep every rejected model public (`Gemini 4 Live`, `Hy-MT2 1.8B`, `Doubao Seed MT`).
  - Full interactive data: `https://belliedmonkey.cc/benchmarks` · Reproduce locally: `npm run bench:validate`

### 4C. `r/languagelearning`
- **Title**: `I benchmarked an open-source reading-to-SRS workflow (passive sentence capture, 180-day FSRS ease-hell fix, 144 AI sentence-notes cards & $0 cross-device sync) — plus honest comparison vs Anki/LingQ/Readlang/Trancy`
- **Attach**: [`bm-learn-l1.png`](../../../bench/results/charts/png/bm-learn-l1.png) + [`bm-comp-c1-docs-learn.png`](../../../bench/results/charts/png/bm-comp-c1-docs-learn.png)
- **Body**:
  - Built **BelliedMonkey Translator** (GPL-3.0, Safari iPhone/iPad/Mac + Chrome/Firefox) so sentences you actually stop and read on webpages, YouTube, podcasts, or PDFs can become review cards without manual copy-pasting (off by default; `$0` subscription, BYOK for AI).
  - Running a 180-day stress benchmark (`BM-Learn L1`, `humanAuditCount = 0`) caught two problems learners actually hate — and let us fix both:
    - **FSRS Ease-Hell & Backlog Avalanche (`BEL-404`)**: Previously, 3 lapses trapped a hard sentence so it took **16 consecutive `Good` reviews** just to reach a 1-day interval, and injecting `20%` new cards during backlogs blew 180-day queues up to `1,425–6,401` due cards. Raising the stability floor (`0.02 → 0.15d`), letting `Good` gradually ease difficulty, and throttling new cards when overdue > `2×` deck size dropped 3-lapse recovery to **`2` `Good` reps**, slashed 180-day due peaks by **`86.3%–97.0%`**, and made a 7-day vacation backlog recover in **`7` days**.
    - **AI Sentence Notes Audit (`BEL-406`)**: Tested 6 live models across 24 EN/JA/ZH sentences (`144` cards, `100%` JSON, `$0.04–$0.16` per 1,000 cards). Audited `18/18` non-verbatim entries — every single one was a genuinely useful idiom frame (`"Not only ... but also ..."`, `"どれほど〜たところで"`) or dictionary-form verb lemma (`"信頼を懸ける"`), zero hallucinations.
    - **Hands-free driving podcast (`L1.5`) & `$0/mo` 50 MB sync (`L1.6`)**: `100%` offline audio cache hit (`0` stalls); progress-only sync when the 50 MB quota is full is now formally verified in TLA+ across `537,751` states.
  - **Where dedicated tools still beat us today (honest comparison)**: **Anki** has empirically calibrated `FSRS-6` (`FSRS-Anki-20k`), huge shared decks, and Android/Windows apps; **LingQ** has curated graded audio/text libraries; **Trancy** has Bilibili/streaming shadowing drills; **Readlang** has unlimited free single-word lookups and direct Anki export.
  - Live benchmark breakdown: `https://belliedmonkey.cc/benchmarks`

---

## 5. V2EX（`/go/share` 或 `/go/create` · 中文工程师向）

- **标题**：`给开源翻译工具写了套 12 赛道工程基准（BM-Bench v2）：顺手抓出 11 项线上真 Bug，还用 TLA+ 穷举 53.7 万状态证完了 50 MB 配额同步`
- **配图**：[`bm-bench-wins.png`](../../../bench/results/charts/png/bm-bench-wins.png) + [`bm-docs-d2-ocr-quick.png`](../../../bench/results/charts/png/bm-docs-d2-ocr-quick.png)
- **正文**：

  大肚猴翻译（BelliedMonkey Translator，GPL-3.0，Safari iOS/iPadOS/macOS + Chrome + Firefox，支持自带 API Key 直连模型商，另附封顶 `$0.20` 免费额度与可一键关闭的匿名用量事件）最近把公开评测台升级到了 **BM-Bench v2（12 条正交赛道，绝不混拼总分，`compositeScore = null`，免费额度消耗 `$0.00`）**。

  单测全绿不代表线上没事。把基准打向真实接口、真实 Chrome、真实端侧 Apple `SpeechAnalyzer` / Vision 和 TLA+ 之后，抓出一串非常真实的工程坑（全部修复并跑完前后对照）：

  1. **实时字幕噪声强切（`R2`，`BEL-408`）**：Swift 原生桥写死 `rms > 0.012` + 5 秒硬斩，15/8 dB 噪声下把 `100%` 句子腰斩。换成 `MTUtteranceFinalizer`（Silero VAD + 自适应底噪兜底）后，强切 **`100% → 0%`**，Clean/15/8 dB 英文 WER **`18.1/26.8/29.3% → 4.82/7.32/9.76%`**，端到端通过率 **`10% → 85%`（`+75pp`）**，15 分钟字幕闪空 **`284 → 0`**。
  2. **文档与快译三个暗坑（`D2/Q1`，`BEL-429/430`）**：
     - Chrome 生成的中文标签 PDF 在嵌套空 MCID `/Span` 里静默丢掉 `38.5%` 文字 → 修复后 **`61.5% → 100.0%`（`257/257`）**；
     - iPhone 系统翻译扩展 16k 字撞 `max_tokens=2000` 静默腰斩还返 `ok:true` → 自动分块 + `finish_reason="length"` 拒缓存 **`3/4 → 4/4`**；
     - Mac 剪贴板快照遇到 `2.48 MiB` Retina PNG 超 `2 MiB` 上限反清用户剪贴板 → 升级原子 `16 MiB` + 超限零清空守卫（`10/10`）；Apple Vision 双栏 EN WER **`74.9% → 2.25%`**。
  3. **外语学习 FSRS 与 TLA+ 50 MB 纯进度同步（`L1`，`BEL-404/406`）**：3 连忘恢复从 **`16 → 2` 连 `Good`**，180 天峰值待复习直降 `86.3%–97.0%`；50 MB 满额时拆分 `t:'p'` 进度补丁行 + 有界 `kind='reviews'` + 双推进水位，用 TLC 穷举 **`537,751`** 个独立状态（6 条不变量零反例）+ 真实 JS 回放 `6/6` 全绿。
  4. **国内直连模型实测数据（中国版榜单可直查）**：
     - 网页翻译：`deepseek-v4-flash` `98.1%` / `979ms` / `$0.0045/万字`，`qwen3.8-flash` `96.3%` 低至 `$0.0011/万字`；
     - AI 句子解析（144 张实测卡，`humanAuditCount=0`，独立 `notesProvider`/`notesModel` 推荐）：`deepseek-v4-flash` `1,682ms` / `$0.164/千卡` / `75.0%` 严格、`qwen3.8-max` `87.5%`、`qwen3.8-flash` `$0.040/千卡`；
     - 语音合成与识别：DashScope `qwen3-tts-flash` 在双盲 AI 音频 MOS（`44` 轨 / `36` 对，`mosHumanReview=0`）拿 **`3.944`**，`$0` 端侧 `macOS AVSpeech` `3.594`（A/B `80.77%`）；OCR `qwen3.5-ocr` EN WER `0.23%` / `$0.40/千页`。

  中国大陆访问实时榜单（已过合规过滤）：`https://belliedmonkey.com/benchmarks`
  国际版完整榜单：`https://belliedmonkey.cc/benchmarks`
  开源仓库（本机 `$0` 可跑 `npm run bench:validate` & `bash formal/learn-sync/check.sh`）：`https://github.com/belliedmonkey/belliedmonkey-translator`

  诚实边界：`mosHumanReview=0`（AI 音频评委不等同人类听众）、M2 盲审标定 `40` 条（`90.0%` 一致率）、学习模块 `humanAuditCount=0`、所有竞品对照均附「竞品今天强在哪」。欢迎拍砖或提模型 PR！

---

## 6. 即刻（中文短平快 · 中国合规版）

- **配图**：[`bm-bench-wins.png`](../../../bench/results/charts/png/bm-bench-wins.png) + [`bm-realtime-r2-subtitles.png`](../../../bench/results/charts/png/bm-realtime-r2-subtitles.png)
- **文案（严格中国版口径，指向 `belliedmonkey.com/benchmarks`）**：

> 给大肚猴翻译（GPL-3.0 开源、自带 Key、零订阅）做了套 12 赛道全栈工程基准 BM-Bench v2，本来想给模型排个序，结果一口气抓出 11 项单测全绿却在线上坏掉的真 Bug：
>
> • 实时字幕噪声强切：15/8 dB 强斩断 100% → 0%，端到端通过率 10% → 85%，字幕闪空 284 → 0
> • Chrome 中文标签 PDF 留字：61.5% → 100%（以前静默丢 38.5%）
> • Apple Vision 双栏 OCR 英文错词率：74.9% → 2.25%
> • Mac 剪贴板超限反清：升级原子 16 MiB + 超限零破坏守卫
> • FSRS 遗忘曲线摆脱 Ease-Hell：3 连忘 16 → 2 连 Good，180 天积压降 86%–97%
> • 50 MB 满额纯进度同步：用 TLA+ 穷举 537,751 个独立状态 0 反例
>
> 绝不混拼总分、人审计数如实标明（M2 40 条盲审标定 / AI 语音盲评 mosHumanReview=0），连「竞品今天强在哪」也一并公开。
>
> 实时榜单（国内直达）：https://belliedmonkey.com/benchmarks

---

## 7. 小红书（4 图轮播卡片 + 精炼图文 · 中国合规版）

- **4 张 2× Retina PNG 轮播配图建议**：
  1. 封面图：[`bm-bench-wins.png`](../../../bench/results/charts/png/bm-bench-wins.png)（Before vs After 硬核优化总战报）
  2. 图 2：[`bm-web-w2-ux2.png`](../../../bench/results/charts/png/bm-web-w2-ux2.png)（网页双语 10/10、深色 9.52:1 AAA、端侧内存占用）
  3. 图 3：[`bm-realtime-r1-listen.png`](../../../bench/results/charts/png/bm-realtime-r1-listen.png)（实时听译与端侧 `$0` 语音识别链路）
  4. 图 4：[`bm-learn-l1.png`](../../../bench/results/charts/png/bm-learn-l1.png)（读过的句子变复习卡、FSRS 180 天积压直降 95%+）
- **标题（≤ 20 字）**：`开源翻译器实测 12 条赛道，抓出 11 个真 Bug`
- **正文（严格中国版合规：零境外被禁厂商、仅介绍国区合法能力与国内站 `belliedmonkey.com/benchmarks`）**：

> 做大肚猴翻译（开源、零订阅、自带 API Key、中国大陆 App Store 可直接下）最怕一件事：自己觉得没问题，用户一用全是坑。
>
> 所以我们把网页双语、实时字幕、面对面听译、PDF 文档、Mac 快速翻译、外语复习卡拆成 **12 条独立实测赛道（BM-Bench v2）**，用真实网页、真实音频、真实 PDF 逐项过筛，绝不糊弄一个虚高总分：
>
> ✅ **实时字幕抗噪升级**：把 15/8 dB 噪声下的强行截断从 100% 压到 0%，端到端通过率从 10% 拉到 85%，字幕再也不闪空
> ✅ **文档 PDF & 双栏 OCR 修复**：修好 Chrome 中文 PDF 静默丢字 38.5% 的坑，Apple Vision 本机 `$0` 双栏识别错词率从 74.9% 降到 2.25%
> ✅ **Mac 剪贴板零破坏**：高分辨率截图不再触发剪贴板清空（原子 16 MiB 守卫）
> ✅ **外语复习不爆仓**：修复遗忘曲线死循环，180 天积压直降 86%–97%，50 MB 免费同步满额也能继续同步复习进度（TLA+ 穷举 53.7 万状态验证）
> ✅ **国内直连模型实测**：网页翻选 `deepseek-v4-flash`（98.1% / 979ms）或 `qwen3.8-flash`（低至 $0.0011/万字），AI 句子解析也可在设置里单独指定模型，朗读默认走 `qwen3-tts-flash` 或 `$0` 系统语音
>
> 所有实测数据、拒选模型以及「其他同类产品今天比我们强在哪」全部公开透明（注：语音 AI 盲评 `mosHumanReview=0`，学习卡 `humanAuditCount=0`，匿名用量事件设置里一键可关）。
>
> 完整中文实测榜单看 👉 belliedmonkey.com/benchmarks
>
> `#效率工具 #开源软件 #双语阅读 #外语学习 #Mac效率神器 #iPhone效率 #独立开发`
