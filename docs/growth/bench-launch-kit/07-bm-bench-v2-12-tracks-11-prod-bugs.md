# Launch Post #07: We Benchmarked Every Feature of Our Translator (12 Orthogonal Tracks, Not Just LLMs) — and Caught 11 Production Bugs + Proved Our 50 MB Quota Sync in TLA+

- **Primary Visuals**: `bench/results/charts/bm-bench-wins.svg` + `bench/results/charts/bm-realtime-r2-subtitles.svg` + `bench/results/charts/bm-web-w2-ux2.svg` + `bench/results/charts/bm-docs-d2-ocr-quick.svg` (2× Retina PNGs via `npm run bench:export-png`)
- **Live Interactive Dashboards**: [`https://belliedmonkey.cc/benchmarks`](https://belliedmonkey.cc/benchmarks) (Global) · [`https://belliedmonkey.com/benchmarks`](https://belliedmonkey.com/benchmarks) (China edition)
- **Source Evidence**:
  - [`bench/results/site/bm-bench-global.json`](../../../bench/results/site/bm-bench-global.json) (`v2Rollup`, 12 tracks)
  - [`docs/qa/experiments/bm-bench-wave2-bugfix-rebench-20261217/REPORT.md`](../../qa/experiments/bm-bench-wave2-bugfix-rebench-20261217/REPORT.md)
  - [`docs/qa/experiments/bm-bench-wave3-bugfix-rebench-20261217/REPORT.md`](../../qa/experiments/bm-bench-wave3-bugfix-rebench-20261217/REPORT.md)
  - [`docs/qa/experiments/bel402-405-wave1-bugfixes-20261216/REPORT.md`](../../qa/experiments/bel402-405-wave1-bugfixes-20261216/REPORT.md)
  - [`docs/qa/experiments/bel403-404-learn-fixes-20261216/REPORT.md`](../../qa/experiments/bel403-404-learn-fixes-20261216/REPORT.md)
  - [`docs/qa/experiments/bel406-tts-investigation-20261217/REPORT.md`](../../qa/experiments/bel406-tts-investigation-20261217/REPORT.md)
  - [`formal/learn-sync/LearnSync.tla`](../../../formal/learn-sync/LearnSync.tla) & [`formal/learn-sync/check.sh`](../../../formal/learn-sync/check.sh)
- **Channels**: Hacker News (`Show HN`) · X (EN thread) · Reddit (`r/ExperiencedDevs`, `r/macapps`, `r/LocalLLaMA`) · V2EX · 知乎 · 掘金

---

## English Version (Hero Technical Post — HN / Blog / X / Reddit)

### Hook / Title
**We Benchmarked Every Feature of Our Open-Source Translator Across 12 Orthogonal Tracks (Not Just LLMs) — and Caught 11 Production Bugs + Proved Our 50 MB Quota Sync Across 537,751 TLA+ States**

### Why Benchmarking Only LLM Quality Misses 80% of Real Failure Modes

Most translation tools publish one of two things: a cherry-picked screenshot or a generic BLEU/COMET table on clean text. Neither catches what actually breaks in users' hands:

- A live subtitle pipeline whose hardcoded `rms > 0.012` VAD guillotines `100%` of sentences at 15 dB cafe noise — crashing real end-to-end accuracy from `85%` down to `10%`.
- A Chrome-generated Chinese tagged PDF silently dropping `38.52%` of its characters inside nested empty MCID `/Span` wrappers.
- A Mac clipboard snapshot helper wiping a user's `2.48 MiB` Retina screenshot to `0` items when it exceeds a `2 MiB` cap.
- A cloud TTS endpoint returning `HTTP 400 Invalid voice specified` on `45.8%` of completely valid requests because half of Singapore's `istio-envoy` replicas are misconfigured.
- An FSRS spaced-repetition scheduler trapping lapsed cards in ease-hell (`16` consecutive `Good` reviews to climb back to `1` day) until 180-day due queues explode to `6,401` cards.
- A 50 MB server quota trigger rejecting progress-only review pushes even though the architecture spec promises *"stop accepting new content, keep syncing progress"*.

All of those shipped past green unit tests because unit tests mock `fetch()`, `NSPasteboard`, Chrome layout, and Apple `SpeechAnalyzer`.

So for **BelliedMonkey Translator** (GPL-3.0 open source, Safari on iPhone/iPad/Mac + Chrome + Firefox, bring-your-own-key direct to your chosen provider, optional `$0.20` capped free credit), we expanded **BM-Bench** from 5 model/latency tracks to **12 orthogonal full-stack tracks (`BM-Bench v2`)**:

1. **Zero blended composite score (`compositeScore === null`)** — we never average Chrome DOM contrast with TTS MOS or 180-day FSRS backlogs.
2. **Hard `$0.00` free-credit spend (`freeCreditSpendUsd === 0`)** — every live benchmark runs strictly on our own BYOK keys; `bmg_` relay tokens are blocked in code.
3. **Explicit human-audit counters everywhere** — `m2HumanAuditCount = 40` (`draft-derived-human-approved`, `90.0%` dual-judge agreement, `87.5%` combined defect recall with `entity-check.js`), `aiAudioMosReview = 44` tracks / `36` pairs with **`mosHumanReview = 0`** clearly separated, `learn humanAuditCount = 0`, and `realUserFailureSamples = 0`.

---

### The 12 Orthogonal Tracks at a Glance (`BM-Bench v2`)

| Track | What It Measures (Real Production Modules) | Key `self-measured` Results |
|---|---|---|
| **`M1` / `M2` / `M2b`** | Live API params (`79` probes / `16` hosts), 9-model MT Pareto (`972` calls), & zero-FLEURS real Apple `SpeechAnalyzer` control (`16` items × `N=2`) | `glm-4.6` thinking tax `68.9s → 4.2s` (`16.6×`); M2 (`40`-item calibration `90.0%` agree / `87.5%` defect recall): `deepseek-v4-flash` ties #1 `P_PAGE` (`98.1%`, `979ms`, `$0.0045/10k`) & #1 `P_SEG` (`100%`); M2b Real-SA v2 shrinks Gemini's `+33.4pp` FLEURS lead to `+6.3pp` (`93.8%` vs `qwen3.8-max` `87.5%`) |
| **`M3`** | ASR / VAD / LID across `68` clips (`1,775s`, RMS-verified `Clean → 20/10/5 dB` `±0.00 dB`) × `8` engines | `$0` Apple SA `218ms` P50 (`38.8 MB` RSS, `>10m` `0` disconnects); `gpt-4o-mini-transcribe` leads EN noise (`2.41%` flat to `5 dB`), `qwen_asr` leads ZH (`0.00% → 2.29%`) |
| **`M4` + `AI-MOS`** | `24` Track-S TTS sentences × `6` channels + dual cross-vendor blind AI-Audio MOS (`44` tracks / `36` pairs, `0/6` vendor overlap, **`mosHumanReview=0`**) | Channel rank vs objective RT-ASR **`ρ = 1.0000`**; DashScope CN `qwen3-tts-flash` **`3.944`** > QwenCloud `3.790` > `$0` `macOS AVSpeech` **`3.594`** (`80.77%` A/B win, `412ms` TTFA) > `gpt-audio-mini` `3.500` (`3.821` ex-hallucination) |
| **`M5`** | Dedicated MT (`24` CC0 × `6` pairs × `8` live models) & streaming SimulMT/S2S (`M5a`/`M5b` strictly separated) | `deepseek-v4-flash` (`95.8%`, `362ms`, `4/4` `zh-TW`), `qwen-mt-flash` (`335ms`, `$0.0019/10k`); on-device SA cascade `$0.024–$0.056/hr` & `100%` 15m survival vs rejected `Gemini 4 Live` (`$1.51/hr`, `0%` >10m) & `doubao-seed-translation-250915` (`0/4` `zh-TW`, `4200 → 420`) |
| **`R1`** | Realtime Listen E2E (`Audio → VAD → LID → ASR → EmitGate → MT → TTS → EchoGate`) | Physical iPhone `DIAG_SYMS=0`: `dup 0.00%`, `drop 4.08% → 0.76%`, `badCut 5.26% → 0.00%`, `fallback 10.53% → 1.33%`; 4-layer echo gate `6/6` (`0/8` leaks), `15m` endurance `150/150` rows |
| **`R2`** | Realtime Subtitles E2E (kept strictly separate from `R1`) | Real Apple SA + `MTUtteranceFinalizer`: `15/8 dB` forced cuts `100% → 0.0%`, E2E dual-judge pass `10% → 85%` (`+75pp`), blank-bar flashes `79/284 → 0/0`, `15.26m` endurance `0` drops (`59.6 MB` RSS) |
| **`L1`** | Learning: alignment (`64` pairs), `144` live AI-notes cards, grading, 180d FSRS, driving podcast & 50 MB sync (`humanAuditCount=0`) | Alignment `95.31%` (`0/64` corrupt); AI notes `100%` JSON / `0/36` Safari `und` errors (`18/18` archived non-verbatim samples verified benign); FSRS ease-hell `16 → 2` `Good` reps; driving `100%` cache hit; **50 MB progress-only sync proved in TLA+ (`537,751` distinct states)** |
| **`D2`** | Documents, `20`-image × `7`-engine OCR arena & `BEL-338` long-doc terminology A/B | `$0` Apple Vision `.accurate` `166ms` (`2.25%` 2-col EN WER post-fix); `qwen3.5-ocr` `0.23%` EN WER / `0%` entity err / `$0.40/1k pp`; `BEL-338` glossary A/B `+77.8pp` Ofsted / `+21.4pp` ZH |
| **`Q1`** | Mac Quick Translate + isolated pasteboard + iPhone System Translation Extension | Mac Quick live first-char `296ms`; isolated pasteboard `10/10` (`16 MiB` + zero-wipe guard); iPhone `ExtEngine.js` `4/4` zero truncation up to `16,237` chars |
| **`W2`** | Webpage quality, `UX-13/14` skip rules & 5-source media subtitles | `45/45` headless Chrome layout fixtures (`0` per-site selectors); dark contrast `9.52:1` AAA; `UX-13/14` `30/30` (`100%`); 5-source 60s pre-translation `100%` steady hit, `0` silent drops |
| **`UX2`** | App UI RT (`12/16` Tier 0+1 cells) & Mac `9`-stage native memory/RTF + `1,800s` endurance | Tier 0 1× `74/74 OK` (`0` jank); Mac Settings `185ms → 34ms`; Keychain `1,270×` & `tts-probe` `1,400×` off main thread; Apple SA `19.6 MB` vs Kokoro `490 MB` (`RTF 0.74`); `0` leaked timers |
| **`C1`** | Competitive 5-workflow free/default comparison (`C1.1–C1.5`), 3-lane provenance | `C1.1` real Chrome **`12/12`**, `C1.2–C1.5` **`32/32`** self-checks; zero fabricated competitor scores; mandatory *"Where Competitors Beat Us Today"* on every workflow |

---

### The Payoff: 11 Flagship Production Bugs Caught & Fixed (Before vs. After)

Across BM-Bench v1 (`BEL-386`/`388`, 6 live API/TTS bugs detailed in Posts #05–#06) and BM-Bench v2 Waves 1–3 + post-wave fixes, our benchmarks surfaced **20+ discrete production bugs**, rolled up into **11 flagship engineering fixes** with exact Before-vs-After proof:

| # | Track & Bug | Root Cause Uncovered by Benchmark | Measured Before | Measured After | Commit / PR |
|---:|---|---|---|---|---|
| 1 | **`M4` · QwenCloud Global Singapore Ghost 400** (`BEL-406`) | Half of `ap-southeast-1` `istio-envoy` `qwen3-tts-flash` replicas reject valid voices with `HTTP 400 Invalid voice specified` (`69/148 = 46.6%`) | `13/24` (`54.17%`) OK | **`24/24` (`100.00%`)** valid WAV (`P50 2,800ms`, scoped same-voice retry) | PR `#842` (`20202e83`) |
| 2 | **`M4` · `gpt-audio-mini` Chat-Reply Escape** (`BEL-388` + `BEL-406`) | Audio-chat RLHF answers questions (`0.70×`–`4.86×` length) instead of reading verbatim; `tts-sc-en-01` slipped past upper-bound guard | `3/6` (v1) + `1/5` (`0.70×` v2) escaped | **`100%` blocked** as `spoken_mismatch`, **`0/24`** verbatim false positives | PR `#825` (`ea6af53d`), PR `#842` (`20202e83`) |
| 3 | **`R2` · Swift `MTUtteranceFinalizer` VAD & Noise Gating** (`BEL-408`) | Hardcoded `rms > 0.012` + 5s guillotine cut `100%` of noisy utterances mid-sentence | `15/8 dB` cuts `100%`; EN WER `18.1/26.8/29.3%`; E2E pass **`10%`** | Forced cuts **`0.0%`** (`80→0` in 15m); EN WER **`4.82/7.32/9.76%`**; E2E pass **`85%` (`+75pp`)** | PR `#836` (`a4f31bdd`) |
| 4 | **`R2`/`R1` · Subtitle Blank Flashes & Timer Leaks** (`BEL-407`) | Finalized rows cleared live bar before render; out-of-order updates regressed bar; `clockTimer`/`speakPump` leaked on stop | `79` (20-clip) / `284` (15m) blank flashes; `1` out-of-order; `5/4` leaked timers | **`0 / 0`** blank flashes; **`0`** out-of-order; **`0 / 0`** leaked timers | PR `#836` (`a4f31bdd`) |
| 5 | **`R1` · Thai No-Space Overlap Stripping** (`BEL-409` / `BEL-366`) | `normDupText` stripped Unicode combining marks (`\p{M}`) and required spaces, missing Thai overlapping boundaries | `0/2` Thai overlaps trimmed | **`2/2`** trimmed cleanly (`normStrippedThaiCombiningMarks: false`) | PR `#836` (`a4f31bdd`) |
| 6 | **`D2` · Chrome Chinese Tagged PDF Silent Text Loss** (`BEL-429`) | Nested empty MCID `/Span` wrappers in Chrome Skia PDFs dropped `38.52%` of Chinese characters | `61.48%` retained (Page 1 `36.54%`) | **`100.00%`** retained (**`257/257`** chars, `ColSpan`/`RowSpan` intact) | PR `#840` (`e6c5596c`) |
| 7 | **`Q1` · iPhone System Translation 16k-Char Truncation** (`BEL-429`) | `ExtEngine.js` sent `16,237` chars in one `max_tokens=2000` call and returned `ok:true` on `finish_reason="length"` | `75.0%` (`3/4`); `16k` truncated to `3,598` chars | **`100.0%` (`4/4`)** across `16` chunks (`anyLengthFinish=false`, uncached guard) | PR `#840` (`e6c5596c`) |
| 8 | **`Q1`/`D2` · Mac Pasteboard Wipe & 2-Column OCR/PDF** (`BEL-430`) | `>2 MiB` Retina PNG exceeded cap and restored `[]` wiping clipboard; non-transitive `HandoffCore` sort interleaved 2-column OCR & untagged PDF; CN `qwen` had `vision:false` | Pasteboard `7/10`; Vision 2-col EN WER `74.88%`; untagged PDF ZH `16.67%`; CN vision `0` | Pasteboard **`10/10`** (`16 MiB` + zero-wipe); Vision 2-col WER **`2.25%` (`-72.6pp`)**; untagged PDF ZH **`100%`**; CN `qwen` vision **`1`** (`0` ChinaGate hits) | PR `#840` (`e6c5596c`) |
| 9 | **`W2`/`C1.1` · Dark Contrast, `.katex-html` & `UX-13/14`** (`BEL-405` + `BEL-431`) | Inline `#56633f` broke `#121212` contrast; unmarked `.katex-html` leaked into prompts; `FLOOR=8` sent native tech sentences to MT | Dark **`2.90:1`** FAIL; `.katex-html` leaked; `UX-13/14` `86.67%` (`4/4` leaks); `C1.1` `10/12` | Dark **`9.52:1` AAA**; `.katex-html` `false`; `UX-13/14` **`100%` (`30/30`, `0/4` leaks)**; `C1.1` **`12/12`** | PR `#833` (`f04a7350`), PR `#840` (`e6c5596c`) |
| 10 | **`L1` · Straight-Quote Splits & FSRS Ease-Hell** (`BEL-403` + `BEL-404`) | Ambiguous ASCII `"` in `OPENERS` corrupted `4/4` pairs; `S_MIN=0.02d` + `DELTA_D[2]=0` + unthrottled `20%` fresh cards snowballed backlogs | `4/64` corrupt (`89.06%` exact); `16` `Good` reps to `s>=1d`; 180d peaks `1,425 / 6,401 / 1,307` (unrecovered) | **`0/64`** corrupt (**`95.31%`** exact); **`2`** `Good` reps; 180d peaks **`67 / 189 / 179`** (`-95.3% / -97.0% / -86.3%`, 7d-lapse recovers in **`7d`**) | PR `#833` (`f04a7350`) |
| 11 | **`L1`/`M3` · 50 MB Quota Progress-Only Sync (TLA+ Proved) + `gemini_transcribe`** (`BEL-406` + `BEL-402`) | `bt_enforce_quota()` rejected `kind='reviews'` past 50 MB and `r` rows didn't update `sched`/`state`; `gemini_transcribe` returned `""` on `41/41` HTTP 200 & hit `no_audio` | Progress sync blocked at 50 MB; `gemini_transcribe` `0` chars | Additive `t:'p'` + bounded `kind='reviews'` + split watermark **proved in TLA+ across `537,751` distinct states** (6 invariants); `gemini_transcribe` **`11,374`** chars | PR `#833` (`f04a7350`), PR `#843` (`3f4ea841`) |

*(And in BM-Bench v1 `BEL-386` PR `#822` + `BEL-388` PR `#825`, M2/M4 also caught and fixed `gemini-3.1-flash-lite` `-56%` prefix thinking burn, `kimi-k2.6`/`k3` HTTP 400 temperature drift, DashScope `qwen-mt-turbo` & `qwen-tts` HTTP 404 retirements, and `gpt-5-mini` `512→1536` `segCall` starvation.)*

---

### Deep Dive: Formally Proving 50 MB Quota Progress-Only Sync in TLA+ (`537,751` States)

`BM-Learn L1.6` exposed a subtle contract violation: our design spec (`docs/learning-design.md` §7.1 & `AGENTS.md` Rule 7) promises that when an account hits its **50 MB hard database quota**, new content stops uploading while **review progress keeps syncing and nothing is silently dropped**. In production, `bt_enforce_quota()` blocked *all* inserts past 50 MB — and worse, our JSONL `r` rows only recorded review history without updating `sched`, `state`, `starred`, or `skills` on receiving devices.

Fixing distributed multi-device sync with watermarks, tombstones, compaction, and partial quota failures is infamous for subtle race conditions (like advancing the main watermark while new cards are held back, or letting a progress patch resurrect an evicted/deleted card). So before shipping PR `#843` (`3f4ea841`), we modeled the exact protocol in [`formal/learn-sync/LearnSync.tla`](../../../formal/learn-sync/LearnSync.tla):

- **Wire format**: Additive JSONL row `t: 'p'` (`{ id, sched, state, starred, skills, lastSeenAt }` — zero text/anchors; merges onto existing local items only, never creates textless cards or resurrects deleted/evicted ones).
- **Database trigger (`supabase/schema.sql`)**: Keeps the `50 MB` hard cap on `kind <> 'reviews'`, while allowing bounded `kind = 'reviews'` chunks (`≤ 64 KB` each, `+5 MB` overflow headroom = `55 MB` hard ceiling) so progress cannot abuse storage.
- **Client dual watermarks (`extension/learn/sync.js`)**: Separate `syncProgressPushedAt` advances on `kind='reviews'` success while keeping `syncPushedAt` frozen whenever unsynced new cards are held back (zero silent drops; held cards upload automatically once space clears).
- **Exhaustive TLC Model Checking (`bash formal/learn-sync/check.sh`)**:
  - `LearnSync.cfg` (full protocol, all **6 invariants**: `NoCompactionDataLoss`, `NoPushWatermarkStranding`, `NoDeletedReviewResurrection`, `NoUnreadableSkip`, `NoEchoAfterSync`, **`ProgressSyncsWhenFull`**): **`2,689,105` states generated, `537,751` distinct states checked** (depth `27`, `0` errors).
  - `LearnSyncQuotaMixed.cfg` (2-card mixed synced + unsynced held at 50 MB quota): **`551,780` states generated, `111,760` distinct states checked** (depth `21`, `0` errors).
  - Real JS module replay (`formal/learn-sync/replay-findings.js`): **`6/6` real-code invariants PASS**.

---

### Verify & Reproduce Locally (`$0.00` Offline)

```bash
npm run bench:status                 # Summarize tracks & ledgers
npm run bench:validate               # Validate schemas, SVGs & global/china site bundles
npm run bench:export-png             # Render all 15 2x Retina PNG scorecards locally
bash formal/learn-sync/check.sh      # Re-run TLC (537,751 + 111,760 states) + JS replay
npm run boundary && npm test         # Public/private boundary & full unit regression suite
```

Explore live dashboards: [`https://belliedmonkey.cc/benchmarks`](https://belliedmonkey.cc/benchmarks) · Repo: [`https://github.com/belliedmonkey/belliedmonkey-translator`](https://github.com/belliedmonkey/belliedmonkey-translator)

> Provenance: Self-measured · Date: 2026-12-17 · Dataset Tracks: Track-P / Track-R / Track-S · `compositeScore=null` · `freeCreditSpendUsd=0` · `m2HumanAuditCount=40` (`draft-derived-human-approved`: `90.0%` dual agree, `87.5%` defect recall w/ `entity-check.js`) + `16` BEL-256 = `56` total human audit · `aiAudioMosReview=44` / `36` pairs (`mosHumanReview=0`) · `learn humanAuditCount=0` · `realUserFailureSamples=0` · Opt-out anonymous usage events (never page content, audio, or keys) documented in `docs/telemetry-design.md`.

---

## 中文版（长文深度工程帖 — V2EX / 知乎 / 掘金 / 公众号）

### 标题候选
1. **我们把一款开源翻译 App 的全部功能拆成 12 条基准赛道实测了一遍：顺手抓出 11 项线上真 Bug，还用 TLA+ 穷举 537,751 个状态证完了 50 MB 配额同步**
2. **只测大模型翻译质量会漏掉 80% 的真实故障：BM-Bench v2 12 赛道全栈实测、20+ 处线上缺陷前后对照与 TLA+ 形式化验证**

### 为什么「单测全绿 + 跑一份 BLEU」完全不够？

做开源双语翻译工具（**大肚猴翻译 / BelliedMonkey Translator**，GPL-3.0，覆盖 Safari iPhone/iPad/Mac、Chrome、Firefox，自带 API Key 直连模型商，另附封顶 `$0.20` 免费额度与可一键关闭的匿名用量统计），我们踩过最痛的现实是：**Mock `fetch()` 的单元测试全绿，和用户真实体验好不好之间，隔着一整条端到端链路。**

这次我们把公开工程基准 **BM-Bench** 从 5 赛道扩展到覆盖全功能的 **12 条正交赛道（BM-Bench v2）**，定死三条硬铁律：
1. **绝不混拼总分（`compositeScore === null`）** —— Chrome 网页暗色对比度、TTS 语音自然度、180 天遗忘曲线积压与 TLA+ 同步不变量各算各的账。
2. **免费额度消耗硬锁 `$0.00`（`freeCreditSpendUsd === 0`）** —— 全部实网调用走自有 BYOK Key，代码层直接拦截 `bmg_` 令牌。
3. **人审与 AI 评审边界绝不混淆** —— M2 完成 `40` 条盲审标定（`draft-derived-human-approved`：双评委一致率 `90.0%`、联合 `entity-check.js` 缺陷召回 `87.5%`）；M4 双盲 AI 音频 MOS（`44` 条音轨 / `36` 组配对）明确标注 **`mosHumanReview = 0`**，绝不冒充人类听众；学习模块 `humanAuditCount = 0`；真实用户生产失败样本 `realUserFailureSamples = 0`。

---

### 12 条正交赛道实测战绩一览（`BM-Bench v2`）

- **`M1 / M2 / M2b`（API 探针 × 9 模型帕累托 × 真实端侧 SA 非 FLEURS）**：16 家 Host × 79 组探针（`glm-4.6` 关思考 `68.9s → 4.2s`，`16.6×`）；M2 `972` 次调用（`$0.94` BYOK）证实没有任何一款模型通吃 3 套应用提示词——`deepseek-v4-flash` 网页 `98.1%` / `979ms` / `$0.0045/万字`、流式分句 `100%`，`qwen3.8-flash` 网页 `96.3%` 低至 `$0.0011/万字`；M2b Real-SA v2（16 条零 FLEURS 经真端侧 Apple `SpeechAnalyzer` 产生实错）把 Phase 1 的 `+33.4pp` 领先收敛到 `+6.3pp`（`gemini-3.7-flash` `93.8%` vs `qwen3.8-max` `87.5%` vs `qwen-plus` `81.3%` vs `deepseek-v4-flash` `75.0%` / `717ms`）。
- **`M3`（ASR / VAD / LID 噪声梯）**：68 条 `1,775s` 精确 RMS `Clean → 20/10/5 dB`（`±0.00 dB`）× 8 路引擎——`$0` Apple SA `218ms` P50（`38.8 MB` RSS、`>10m` `0` 断连），`qwen_asr` 领跑中文抗噪与混语（`0.00% → 2.29%`），`qwencloud_asr` `650/756ms` 最稳。
- **`M4 + AI-MOS`（6 路 TTS + 双独立跨厂商盲听 AI 音频 MOS）**：`google/gemini-3.7-flash` + `xiaomi/mimo-v2.6-pro`（`0/6` 厂商重叠）盲听 44 条 `-16 LUFS` 波形 + 36 组正反序 A/B，引擎排序与客观 RT-ASR **`Spearman ρ = 1.0000`**；DashScope 中国版 `qwen3-tts-flash` **`3.944`** 登顶，`$0` `macOS AVSpeech` **`3.594`** 且配对 A/B 拿下 `80.77%`（`412ms` TTFA），同时抓出 5 处 `0% WER` 漏掉的听感缺陷（吞 `$` 符号、多音字与连字符误读）。
- **`M5`（专用翻译 × 流式同传 / S2S）**：`M5a`（24 条 CC0 × 6 语对）`deepseek-v4-flash`（`95.8%` / `362ms` / 繁中 `4/4`）与 `qwen-mt-flash`（`335ms` / `$0.0019/万字` / 繁中 `4/4`）领跑，实测拒选 `doubao-seed-translation-250915`（繁中 `0/4` 混 14 个简体字、韩语 `4200 → 420`）；`M5b` 端侧级联 `$0.024–$0.056/hr` 且 15 分钟 `100%` 存活。
- **`R1`（实时听译）与 `R2`（实时字幕，严格分表）**：iPhone 纯非诊 4 轮 `dup 0.00%`、`drop 4.08% → 0.76%`、`badCut 5.26% → 0.00%`；`R2` 换上 `MTUtteranceFinalizer` 后，15/8 dB 强切 `100% → 0.0%`，端到端双盲通过率 **`10% → 85%`（`+75pp`）**，字幕闪空 `79/284 → 0/0`。
- **`L1`（外语学习 6 子模块）**：直引号对齐修复至 `95.31%`（`0/64` 损坏）；144 张 AI 句子解析卡 `100%` JSON 首通、`0/36` Safari `und` 错边，归档 `18/18` 非逐字样本全为良性搭配/词典原型；FSRS 摆脱 Ease-Hell（`16 → 2` 连 `Good`）；驾驶播客 `100%` 离线命中；50 MB 纯进度同步通过 TLA+ 穷举证明。
- **`D2 / Q1 / W2 / UX2 / C1`**：7 引擎 OCR（`$0` Apple Vision `166ms`，`qwen3.5-ocr` EN `0.23%` / `$0.40/千页`）、`BEL-338` 长文档术语 `+77.8pp / +21.4pp`、Mac 快译 `296ms` + 隔离剪贴板 `10/10`、iPhone 16k 字零截断、Chrome `45/45` 排版门 + `C1.1` 满分 `12/12`、Mac 设置 `185ms → 34ms`、Keychain 离主线程 `1,270×`，以及 5 大工作流三轨诚实竞品对照（逐项附「竞品强在哪」）。

---

### 最大实战收益：11 项代表性线上真 Bug 修复前后实测对照

（连同 v1 M2/M4 的 6 处 API/TTS 坑，两轮基准合计抓出并闭环 **20+ 处真实生产缺陷**）：

| # | 赛道与缺陷 | 基准暴露的根因 | 修复前实测 | 修复后实测 | 证据 PR / Commit |
|---:|---|---|---|---|---|
| 1 | **`M4` · QwenCloud 国际版新加坡幽灵 400**（`BEL-406`） | 新加坡 `istio-envoy` 约一半 `qwen3-tts-flash` 下游副本对合法音色返回 `HTTP 400 Invalid voice specified`（`69/148 = 46.6%`） | `13/24`（`54.17%`） | **`24/24`（`100.00%`）** 合法 WAV（P50 `2,800ms`，同音色有界短重试） | PR `#842`（`20202e83`） |
| 2 | **`M4` · `gpt-audio-mini` 聊天乱答逃逸**（`BEL-388` + `BEL-406`） | 对话音频模型把问句当客服问题回答（`0.70×–4.86×`），`tts-sc-en-01` 绕过旧长度守卫 | `3/6`（v1）+ `1/5`（`0.70×` v2）漏放 | **`100%` 显式拦截** `spoken_mismatch`，**`0/24`** 正常朗读误杀 | PR `#825`（`ea6af53d`）、PR `#842`（`20202e83`） |
| 3 | **`R2` · Swift `MTUtteranceFinalizer` 噪声强切**（`BEL-408`） | 写死 `rms > 0.012` + 5 秒硬斩在 15/8 dB 噪声下把 `100%` 句子腰斩 | 强切 `100%`；EN WER `18.1/26.8/29.3%`；E2E 通过率 **`10%`** | 强切 **`0.0%`**（15m `80→0`）；EN WER **`4.82/7.32/9.76%`**；E2E **`85%`（`+75pp`）** | PR `#836`（`a4f31bdd`） |
| 4 | **`R2/R1` · 字幕闪空、乱序与定时器泄漏**（`BEL-407`） | 终稿替换前清空实时栏、乱序回退、`clockTimer`/`speakPump` 停播未清 | 短测 `79` / 15m `284` 闪空；乱序 `1`；残余定时器 `5/4` | **`0 / 0`** 闪空；**`0`** 乱序；**`0 / 0`** 残余定时器 | PR `#836`（`a4f31bdd`） |
| 5 | **`R1` · 泰语无空格重叠剥离盲区**（`BEL-409` / `BEL-366`） | `normDupText` 剥掉泰文音调组合符 `\p{M}` 且依赖空格边界 | `0/2` 泰语重叠剥离 | **`2/2`** 精准剥离且零破坏 `\p{M}` | PR `#836`（`a4f31bdd`） |
| 6 | **`D2` · Chrome 中文标签 PDF 静默丢字 38.5%**（`BEL-429`） | Chrome Skia PDF 嵌套空 MCID `/Span` 压栈失配丢掉三分之一正文 | 字符保留 `61.48%`（首页仅 `36.54%`） | 字符保留 **`100.00%`**（**`257/257`**，`ColSpan`/`RowSpan` 完好） | PR `#840`（`e6c5596c`） |
| 7 | **`Q1` · iPhone 系统翻译 16k 字静默截断**（`BEL-429`） | `ExtEngine.js` 单次发 16k 字配 `max_tokens=2000`，`finish_reason="length"` 仍报 `ok:true` | 4 档零截断 `75.0%`（`3/4`），尾段丢失 | **`100.0%`（`4/4`）** 自动拆 `16` 块（`anyLengthFinish=false` + 截断拒缓存） | PR `#840`（`e6c5596c`） |
| 8 | **`Q1/D2` · Mac 剪贴板超限反清与双栏 OCR/PDF**（`BEL-430`） | `>2 MiB` Retina 图超限返回空数组把用户剪贴板清空；`HandoffCore` 非传递排序打乱双栏；中国内置 `vision` 全 `false` | 剪贴板 `7/10`；Vision 双栏 EN WER `74.88%`；无标签双栏中文 `16.67%`；中国识图 `0` | 剪贴板 **`10/10`**（`16 MiB` + 超限零清空）；Vision 双栏 WER **`2.25%`（`-72.6pp`）**；无标签中文 **`100%`**；中国 `qwen` 识图 **`1`**（`ChinaGate` `0` 命中） | PR `#840`（`e6c5596c`） |
| 9 | **`W2/C1.1` · 深色对比度、`.katex-html` 与 `UX-13/14`**（`BEL-405` + `BEL-431`） | 内联默认色 `#56633f` 在 `#121212` 仅 `2.90:1`；未标 `.katex-html` 进提示词；`FLOOR=8` 放漏中文技术句 | 深色 `2.90:1` 失败；`.katex-html` 泄露；`UX-13/14` `86.67%`（`4/4` 漏翻）；`C1.1` `10/12` | 深色 **`9.52:1` AAA**；`.katex-html` `false`；`UX-13/14` **`100%`（`30/30`、`0/4` 漏翻）**；`C1.1` **`12/12`** | PR `#833`（`f04a7350`）、PR `#840`（`e6c5596c`） |
| 10 | **`L1` · ASCII 直引号断句崩坏与 FSRS Ease-Hell**（`BEL-403` + `BEL-404`） | 直引号 `"` 进 `OPENERS` 撕裂 `4/4` 对齐；`S_MIN=0.02d` + `DELTA_D[2]=0` + 积压期仍硬塞 `20%` 新卡 | 损坏 `4/64`（精确 `89.06%`）；3 忘后需 `16` 连 `Good`；180d 峰值 `1,425 / 6,401 / 1,307` | 损坏 **`0/64`**（精确 **`95.31%`**）；仅需 **`2`** 连 `Good`；180d 峰值 **`67 / 189 / 179`**（`-95.3% / -97.0% / -86.3%`，7d 断签 **`7` 天恢复**） | PR `#833`（`f04a7350`） |
| 11 | **`L1/M3` · 50 MB 配额纯进度同步（TLA+ 证毕）+ `gemini_transcribe`**（`BEL-406` + `BEL-402`） | `bt_enforce_quota()` 50 MB 一刀切拒掉 `kind='reviews'` 且 `r` 行不更新排程；`gemini_transcribe` `41/41` 抽空且报 `no_audio` | 满额卡死进度同步；`gemini_transcribe` `0` 字 | 新增 `t:'p'` + 有界 `kind='reviews'` + 双水位 **TLA+ 穷举 `537,751` 状态证毕**（6 条不变量全绿）；`gemini_transcribe` **`11,374`** 字 | PR `#833`（`f04a7350`）、PR `#843`（`3f4ea841`） |

---

### 硬核彩蛋：为什么我们用 TLA+ 给一个 50 MB 配额同步写形式化证明？

`BM-Learn L1.6` 抓出 `AGENTS.md` 规则 7 的一处真实落差：满 50 MB 时本地虽然零静默丢数据，但服务器触发器连纯复习进度也一起拒了。可一旦允许在满额时拆分 `t:'p'` 进度补丁行（只含 `{id, sched, state, starred, skills, lastSeenAt}`，不含原文/译文）走 `kind='reviews'`（单块 `≤ 64 KB`、`+5 MB` 上限防滥用）并引入第二条推进水位 `syncProgressPushedAt`，多设备并发就立刻出现一整排肉眼看不出的死角：会不会把未同步的新卡水位错推过去导致丢卡？会不会把已删除/已淘汰的卡凭空复活？会不会在回拉后产生回声死循环？

在合并 PR `#843`（`3f4ea841`）前，我们在 [`formal/learn-sync/LearnSync.tla`](../../../formal/learn-sync/LearnSync.tla) 把全部 JS 状态机与 SQL 触发器一比一建模，直接用 TLC 模型检验器穷举检查全部 **6 条不变量**（含新增的 `ProgressSyncsWhenFull`）：
- 全协议 `LearnSync.cfg`：生成 **`2,689,105`** 个状态，穷举 **`537,751`** 个独立状态（图深 `27`），**`0` 反例**；
- 双卡混合 50 MB 配额 `LearnSyncQuotaMixed.cfg`：生成 **`551,780`** 个状态，穷举 **`111,760`** 个独立状态（图深 `21`），**`0` 反例**；
- 真实 JS 模块实跑回放（`formal/learn-sync/replay-findings.js`）：**`6/6` 全绿**。

---

### 本机零成本复现与实时榜单

```bash
npm run bench:status && npm run bench:validate
npm run bench:export-png             # 生成全部 15 张 2× Retina PNG 战报图
bash formal/learn-sync/check.sh      # 本机重跑 TLA+（537,751 + 111,760 状态）与实代码回放
```

交互式实时榜单：国际版 [`https://belliedmonkey.cc/benchmarks`](https://belliedmonkey.cc/benchmarks) · 中国版 [`https://belliedmonkey.com/benchmarks`](https://belliedmonkey.com/benchmarks) · 开源仓库：[`https://github.com/belliedmonkey/belliedmonkey-translator`](https://github.com/belliedmonkey/belliedmonkey-translator)

> 数据口径：Self-measured（自测）· Date: 2026-12-17 · Dataset Track: Track-P / Track-R / Track-S · `compositeScore=null`（绝不混拼总分）· `freeCreditSpendUsd=0` · `m2HumanAuditCount=40`（`draft-derived-human-approved`：双评委一致率 `90.0%`、联合 `entity-check.js` 缺陷召回 `87.5%`）+ `16` 条 BEL-256 = 共 `56` 条人审 · `aiAudioMosReview=44` 条 / `36` 对（`mosHumanReview=0`）· `learn humanAuditCount=0` · `realUserFailureSamples=0` · 默认发送可一键关闭的匿名用量事件（不含原文、音频与密钥，详见 `docs/telemetry-design.md`）。
