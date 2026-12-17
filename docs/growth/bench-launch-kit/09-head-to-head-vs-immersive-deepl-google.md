# Launch Post #09: Fair, Reproducible Head-to-Head Comparison Across 5 Workflows (BelliedMonkey vs. Immersive Translate, DeepL, Chrome/Safari Built-in, Apple/Google, Anki & More)

- **Primary Visuals**: `bench/results/charts/bm-comp-c1-web.svg` + `bench/results/charts/bm-comp-c1-realtime.svg` + `bench/results/charts/bm-comp-c1-docs-learn.svg` (2× Retina PNGs via `npm run bench:export-png`)
- **Live Interactive Dashboards**: [`https://belliedmonkey.cc/benchmarks`](https://belliedmonkey.cc/benchmarks) (Global) · [`https://belliedmonkey.com/benchmarks`](https://belliedmonkey.com/benchmarks) (China-compliant subset, `0` foreign-brand leaks)
- **Source Evidence**:
  - [`docs/baselines/competitive-protocol.md`](../../baselines/competitive-protocol.md) (Three-Lane Provenance Protocol)
  - [`docs/qa/experiments/bm-bench-c1-web-20261216/REPORT.md`](../../qa/experiments/bm-bench-c1-web-20261216/REPORT.md) (`C1.1`) + [`Wave 3 Fixes`](../../qa/experiments/bm-bench-wave3-bugfix-rebench-20261217/REPORT.md) (`BEL-431` `12/12`)
  - [`docs/qa/experiments/bm-bench-c1-realtime-20261216/REPORT.md`](../../qa/experiments/bm-bench-c1-realtime-20261216/REPORT.md) (`C1.2` / `C1.3`)
  - [`docs/qa/experiments/bm-bench-c1-docs-learn-20261217/REPORT.md`](../../qa/experiments/bm-bench-c1-docs-learn-20261217/REPORT.md) (`C1.4` / `C1.5`)
  - Frozen ledgers: [`bench/results/competitive/web-v1.json`](../../../bench/results/competitive/web-v1.json), [`realtime-v1.json`](../../../bench/results/competitive/realtime-v1.json), [`docs-learn-v1.json`](../../../bench/results/competitive/docs-learn-v1.json), [`vendor-reported-paid-v1.json`](../../../bench/results/competitive/vendor-reported-paid-v1.json)
- **Channels**: HN · Reddit (`r/macapps`, `r/languagelearning`, `r/LocalLLaMA`) · X (EN) · V2EX · 知乎 · 少数派 *(Note `BAN-26`: competitor names never enter App Store keywords; China `.com` links project only `chinaAvailable: true` entries)*

---

## English Version (Reproducible 5-Workflow Comparison)

### Hook / Title
**A Fair, Reproducible Comparison of 5 Translation Workflows (Webpages, Live Interpret, Live Subtitles, PDFs, & Language Learning) — Strictly Free/Default Tiers Only, Zero Fabricated Competitor Scores, and Everywhere Competitors Beat Us**

### Ground Rules & Three-Lane Provenance (Why This Isn't a Typical Vendor Chart)

Competitive comparison tables on product pages are usually marketing fiction: they compare a vendor's best paid mode against a rival's free tier, invent scores without showing raw runs, and never mention where rivals win.

Our `BM-Comp C1` suite (`C1.1`–`C1.5`) enforces **three strict provenance lanes** validated in CI (`test/bm-bench-comp*.test.js`):
1. **Lane 1 (`self-measured`)**: BelliedMonkey running real built artifacts (`dist/`, `dist-app/`, Swift/Chrome harnesses) on **frozen open-licensed scenarios** (`12` `C1.1` + `16` `C1.2/C1.3` + `16` `C1.4/C1.5` = `44` scenarios, `$0.00` spend, `$0.00` free credit).
2. **Lane 2 (`verified-product-spec`)**: Competitors' **free / out-of-the-box default tiers** verified directly against official pricing & support docs (`retrievedOn: 2026-12-16/17`). Where a rival extension/app wasn't installed for live DOM or room-acoustic capture yet, the cell is explicitly marked `pending-browser-install`, `pending-daytime-acoustic-capture`, or `pending-manual-browser-capture` — **zero fabricated runtime numbers**, with drop-in `--ext-dir` / `--import-room-run` / `--import-capture` importers so anyone can run side-by-side captures locally.
3. **Lane 3 (`vendor-reported` / `third-party`)**: Paid-tier claims and published benchmarks (DeepL Next-Gen LLM, BabelDOC `arXiv:2605.10845`, Gemini 4 Live, OpenAI Realtime, Seed LiveInterpret 2.0, Anki FSRS-6 `srs-benchmark`) are strictly isolated in `vendor-reported-paid-v1.json` and **never blended** into self-measured scores (`compositeScore === null`).

---

### Workflow 1 (`C1.1`): Bilingual Webpages & Video Subtitles

- **BelliedMonkey `self-measured` (real Chrome `dist/`, `$0.00`)**: **`12/12`** scenarios pass (`10/10` DOM post-`BEL-431` PR `#840`; note the frozen Wave 1 chart `bm-comp-c1-web.svg` shows `11/12` post-`BEL-405` before `BEL-431` closed the last two gaps):
  - `100%` bilingual source retention, `0/10` horizontal overflows, `0 px` financial table bloat (`colspan`/`rowspan` intact), `0 px` sticky-header drift, `100%` `UX-15` link/button/selection preservation, `435 ms` first-viewport settlement on a 4,034-word article, **`9.52:1` AAA** dark-mode adaptive contrast (`#121212`, fixed from `2.90:1` in `BEL-405`), `0` `.katex-html` prompt leaks & `30/30` `UX-13/14` target-language skipping (`BEL-431`), and `100%` steady YouTube 60s pre-translation hit rate (`9,908` single-line checks, `0` silent drops).
- **Free/Default Tier Matrix (`verified-product-spec`)**:
  - **BelliedMonkey**: Bilingual side-by-side (`Yes`), Free full-page (`Yes`), Free BYOK (`Yes`, 11 global / 7 CN providers), Open Source (`GPL-3.0`), Safari iOS ext (`Yes`), Adaptive Dark AA (`Yes`, `9.52:1`).
  - **Immersive Translate (Free)**: Bilingual (`Yes`), Free full-page (`Yes`), Free BYOK (`Yes`), Closed-source ext (BabelDOC OSS), Safari iOS ext (`Yes`), Dark presets (`Yes`).
  - **Chrome / Safari Built-in**: In-place replacement (`0%` source retention), Free full-page (`Yes`), No BYOK, Closed source, Zero-install native convenience.
  - **DeepL Extension (Free)**: Snippet UI (full-page requires Pro), No BYOK, No Safari iOS ext, Blocked in mainland China.
- **Where Competitors Win Today**:
  - **Immersive Translate**: 10+ dark-mode visual themes/presets and hand-written adapters covering Netflix, Disney+, Bilibili, Coursera, manga images, and EPUBs.
  - **Chrome & Safari Built-in**: Zero installation, zero API key setup, and native CSS color inheritance.

---

### Workflow 2 (`C1.2`): Face-to-Face Live Interpret

- **BelliedMonkey `self-measured` (`8/8` checks)**: Physical iPhone non-diag 4-round gate (`DIAG_SYMS=0`): `dup 0.00%`, `drop 0.76%`, `badCut 0.00%`, `fallback 1.33%`, `lat.pass P50 2,644 ms`, `abbr2 4/4`; `$0/hr` on-device Apple `SpeechAnalyzer` (`218 ms` P50, `>10m` `0` disconnects, `38.8 MB` RSS); `$0` `AVSpeech` TTFA `412 ms`; 4-layer echo gate (`3s` tail + Thai no-space overlap fixed in `BEL-409`); auto-feeds conversations into SRS review cards; BYOK direct to `11` global / `7` CN providers (`$0` sub).
- **Free/Default Competitors (`verified-product-spec`, room acoustic runs `pending-daytime-acoustic-capture`)**:
  - **Apple Translate**: Unlimited free built-in, **100% offline end-to-end** (ASR+MT+TTS), AirPods in-ear live translation; no BYOK, no SRS review loop.
  - **Google Translate / ChatGPT Voice / Gemini Live**: 100+ langs (Google) or ~0.39–0.47s fluid barge-in S2S (OpenAI/Gemini `vendor-reported`); cloud-only, rate-limited free tiers (ChatGPT/Gemini), unreachable in mainland China.
  - **豆包同传 (ByteDance Seed) / 讯飞同传 / 网易有道同传**: China-reachable cloud free trial minutes; paid/member caps for heavy use, cloud audio upload, no BYOK.
- **Where Competitors Win Today**:
  - **Apple Translate**: Pre-installed zero-setup UX, **100% offline E2E** (BelliedMonkey's LLM MT step requires internet), and native AirPods / Phone / FaceTime Live Translation.
  - **Seed LiveInterpret 2.0**: Full-duplex 2–3s S2S with 0-shot same-speaker voice cloning.
  - **iFlytek / Youdao**: 100k+ vertical medical/legal/finance glossaries, far-field hardware arrays, and native Windows/Android clients.
  - **Google / ChatGPT / Gemini**: Stronger casual intra-sentence code-switching than Apple `SpeechAnalyzer` (`59.52%` MER on human ASCEND) and Android coverage.

---

### Workflow 3 (`C1.3`): System-Wide Realtime Subtitles

- **BelliedMonkey `self-measured` (`8/8` checks + `BEL-407/408`)**: macOS 26 Core Audio Process Tap (`CATapDescription`) + fullscreen non-activating simultaneous bilingual bar (`orig + tr`), iOS 26 auto-PiP `640×800` 4:5 window (mic pickup), static noise gate for music beds, `$0/hr` on-device ASR with zero minute paywall; post-`BEL-408` `MTUtteranceFinalizer`: `85%` E2E pass (`100%` Clean / `80%` 15 dB / `60%` 8 dB), `0` blank flashes, `15.26m` endurance `0` drops.
- **Free/Default Competitors (`verified-product-spec`)**:
  - **Chrome Live Caption + Live Translate**: Free unlimited on Win/Mac/Linux/ChromeOS tabs (no macOS 26 OS floor), but Chrome-tabs-only, **monolingual replacement** (no simultaneous bilingual), and Live Translate blocked in China.
  - **Apple Live Captions**: Built-in OS-wide offline transcription including **iPhone internal app audio**, but **monolingual only** (no live translation for general system audio).
  - **Immersive Translate AI Subtitles**: Free translates existing web captions; AI ASR for captionless videos requires Pro (~`$9.99/mo`, `1,000 min/mo`).
  - **讯飞听见 / 有道同传字幕**: Native Win/Mac/Android/iOS system capture with bilingual bar, speaker diarization & meeting minutes; limited free minutes then time packs/subscriptions.
- **Where Competitors Win Today**:
  - **Chrome Live Caption**: Cross-platform desktop reach (Windows/Linux/macOS without macOS 26 floor).
  - **Apple Live Captions**: Internal iPhone app-audio capture (sandbox-forbidden to third-party iOS apps like BelliedMonkey).
  - **Immersive Translate AI Subtitles**: Timeline-locked DOM captions across 100+ web video platforms + SRT/ASS export.
  - **iFlytek / Youdao**: Multi-speaker diarization, Windows/Android apps, and cloud meeting summaries.

---

### Workflow 4 (`C1.4`): Document Translation (PDF / DOCX / OCR)

- **BelliedMonkey `self-measured` (`8/8` checks + `BEL-429/430`)**: 100% local parsing in isolated `mt-docs` IndexedDB (`<= 30 MB`, `50` cached docs, zero monthly file cap, zero forced cloud upload on open); DOCX `gridSpan`/`vMerge` + tagged PDF `ColSpan`/`RowSpan` + Chrome ZH tagged PDF `100.0%` retention (`257/257`) + untagged 2-col PDF `100%` EN/ZH order (`BEL-429/430`); `16/16` live `deepseek-v4-flash` UK OGL units `100%` parity & entity-check OK; `BEL-338` custom prompt lifts Ofsted terminology consistency `22.2% → 100%`; sentences feed directly into SRS review.
- **Free/Default Competitors (`verified-product-spec`)**:
  - **Immersive Translate PDF (BabelDOC)**: ~`1,000 pages/mo` free (~`166 pp/task`, basic engines), visual multi-column PDF export via IR; Pro OCR & `10k pp/mo` require Pro (`~$9.99–$14.99/mo`).
  - **DeepL Document Translator**: Free capped at `3 docs/mo`, `<= 5 MB`, `<= 100k chars`, non-editable output, replaces source (not bilingual); Pro unlocks editability & glossaries.
  - **Tencent TranSmart (腾讯交互翻译)**: `$0` free web/desktop up to `40 MB` / `300 pages` (`PDF/DOCX/PPTX/XLSX/IMG`) with built-in OCR and layout-preserved download; cloud upload, closed backend, no BYOK.
  - **Kimi Document**: Free `<= 100 MB/file` (`200k–2M+` char whole-book context + built-in OCR); chat output without PDF typesetting preservation.
- **Where Competitors Win Today**:
  - **BabelDOC / Immersive Translate**: Reconstructs downloadable visual multi-column academic PDFs & equations in-place, plus EPUB and Pro OCR.
  - **DeepL**: Turnkey visual formatting across DOCX/PPTX/PDF with formality & Pro glossaries.
  - **Tencent TranSmart**: Free `PPTX/XLSX` + built-in image OCR + `40 MB / 300 pp` layout-preserved downloads.
  - **Kimi**: Whole-book `200k–2M+` char cross-chapter coherence & Q&A.
  - **Honest BelliedMonkey gaps**: HTML bilingual reader only (no downloadable re-typeset PDF export), no `PPTX`/`XLSX`/`EPUB`, scanned OCR requires BYOK vision (blocked on `$0.20` free credit, no browser offline PDF OCR per `BAN-36`), and `BEL-338` automatic cross-page glossary is not yet shipped in UI.

---

### Workflow 5 (`C1.5`): Foreign-Language Learning Loop

- **BelliedMonkey `self-measured` (`8/8` checks + `BEL-403/404/406`)**: `0`-step invisible passive capture (`BAN-30` byte-identical sink, off by default); `95.31%` exact bilingual sentence alignment (`0/64` corrupt); pointer-only audio replay (`55–79 B`, zero pirated media); direct BYOK AI sentence notes (`100%` JSON, `$0.040–$0.164/1k` cards); post-`BEL-404` scheduler (`2` `Good` reps out of 3-lapse ease-hell, 180d due peaks `-86.3%` to `-97.0%`); hands-free driving podcast (`100%` offline cache hit, `0` stalls); **`$0/mo` cross-device sync across Safari iOS/macOS + Chrome + Firefox** (`50 MB` hard cap, `77.6 B/card` → `~15 yr`, progress-only sync at 50 MB **proved in TLA+ across `537,751` states**).
- **Free/Default Competitors (`verified-product-spec`)**:
  - **Anki (FSRS-6)**: `$0` Desktop/Android/AnkiWeb, **`$24.99`** one-time iOS AnkiMobile; gold-standard empirically calibrated FSRS-6 (`Log Loss 0.3460`, `RMSE 0.0653`, `AUC 0.7034` on `FSRS-Anki-20k` `third-party`); manual card creation / add-ons.
  - **Readlang (Free)**: Unlimited single-word lookups, free sync, CEFR catalog, Anki export; capped at `10` phrases & `10` AI explanations/day (`~$48/yr` Premium).
  - **LingQ (Free)**: Curated graded audio+text libraries across 50+ langs; hard cap of **`20` saved LingQs** & `5` imported lessons (`$14.99/mo` Premium).
  - **Trancy (Free)**: Native Bilibili/streaming dual subtitles + shadowing; free cap of **`100` words / `50` sentences**, AI features require Premium (`~$42/yr`).
- **Where Competitors Win Today**:
  - **Anki**: Empirically benchmarked FSRS-6 on `FSRS-Anki-20k` (BelliedMonkey's scheduler is simulation-verified, not yet calibrated on `FSRS-Anki-20k` revlogs), vast community decks, add-ons, and native Windows/Linux/Android apps.
  - **LingQ**: Curated graded audio/text reading libraries and persistent word-level color tracking.
  - **Trancy**: Bilibili & streaming dual-subtitle players with shadowing loops and pronunciation scoring.
  - **Readlang**: Unlimited free single-word tap lookups, CEFR library, and direct Anki export.

---

### Reproduce & Add Your Own Competitor Captures (`$0.00`)

```bash
npm run bench:comp:web -- --run          # Re-run C1.1 real Chrome suite ($0)
npm run bench:comp:realtime -- --run     # Re-run C1.2/C1.3 checks (or --import-room-run <json>)
npm run bench:comp:docs-learn -- --run   # Re-run C1.4/C1.5 checks (or --import-capture <json>)
```

> Provenance: Three-Lane Strict Separation · Date: 2026-12-17 · BelliedMonkey metrics: `self-measured` (`$0.00` spend, `$0.00` free credit, `semanticHumanReview=0`, `qualityPass=false`) · Competitor free/default specs: `verified-product-spec` (URL-verified 2026-12-16/17; live competitor DOM/acoustic cells explicitly marked pending, zero fabricated scores) · Paid-tier / published benchmarks: `vendor-reported` / `third-party` isolated in `vendor-reported-paid-v1.json` · `compositeScore=null`.

---

## 中文版（五大工作流免费/默认档公平对照 — V2EX / 知乎 / 少数派）

> **合规提示**：中国大陆访问 [`https://belliedmonkey.com/benchmarks`](https://belliedmonkey.com/benchmarks) 查看经 `ChinaGate` 过滤的中国版对照视图（仅含中国大陆合法可达产品与引擎，`0` 境外违禁品牌泄露）；下列全景版涵盖国际与中国两端事实。

### 标题候选
1. **不吹不黑：5 大真实翻译工作流免费/默认档横评（网页、实时听译、实时字幕、文档 PDF、外语复习）——写清我们赢在哪，更写清竞品今天比我们强在哪**
2. **用三轨隔离协议做竞品基准（`BM-Comp C1.1–C1.5`）：零编造竞品跑分、全部可复现命令，外加 5 份强制公开的「竞品优势清单」**

### 为什么敢做这份对照？三条铁律先立在前头
1. **只比「免费 / 开箱默认档」**，把各家付费 Pro 宣传和论文基准（如 BabelDOC、FSRS-6、豆包同传、讯飞同传等）严格放进独立档案 `vendor-reported-paid-v1.json`，绝不混算总分（`compositeScore === null`）。
2. **绝不编造竞品运行态分数**：本机实测的大肚猴翻译标 `self-measured`，竞品官方定价/帮助文档核验的免费限额标 `verified-product-spec`，未现场实录的竞品行老老实实标 `pending-*`，并开源导入器欢迎社区补测。
3. **每条工作流强制写清「竞品今天比我们强在哪」**：读者选工具看的是边界，不是广告。

### 五大工作流核心对照速览

1. **工作流 1 · 网页双语与视频字幕（`C1.1`）**
   - **大肚猴翻译（`self-measured` 真 Chrome `12/12`）**：GPL-3.0 开源、零订阅、自带 Key 直连服务商、`100%` 保留原文、`0` 水平溢出、`45/45` 排版回归门（零站点选择器）、深色 `#121212` 自适应对比度 **`9.52:1` AAA**（`BEL-405`）、`.katex-html` 零泄露且 `UX-13/14` `30/30` 满分（`BEL-431`）、YouTube 60s 预翻 `100%` 命中 / `0` 静默丢句。
   - **竞品今天强在哪**：**沉浸式翻译（免费档）** 自带 10+ 套深色视觉主题与手写站点适配器（覆盖 Netflix / Bilibili / Coursera / 漫画 / EPUB）；**Chrome / Safari 原生翻译** 零安装零配置且天然继承网页文字色。
2. **工作流 2 · 面对面实时听译（`C1.2`）**
   - **大肚猴翻译（`self-measured` `8/8` + 真机 `DIAG_SYMS=0`）**：`$0/hr` 端侧 Apple `SpeechAnalyzer`（`218ms` P50、`>10m` `0` 断连）+ 自带 Key LLM 纠错翻译 + 4 层回声门（含 `BEL-409` 泰语无空格重叠修复）+ 对话自动进复习卡；真机 4 轮重复 `0.00%`、丢字 `0.76%`、切坏 `0.00%`。
   - **竞品今天强在哪**：**Apple 翻译** 系统自带且 **100% 全程离线**（大肚猴的 LLM 翻译步仍需联网）+ AirPods 入耳翻译；**豆包同传** 全双工 2–3s 零样本音色克隆；**讯飞 / 有道同传** 拥有 10 万+ 医疗/法律/金融词库、远场硬件麦阵列与 Windows/Android 客户端。
3. **工作流 3 · 系统级实时字幕（`C1.3`）**
   - **大肚猴翻译（`self-measured` `8/8` + `BEL-408`）**：Mac 系统内录（Core Audio Tap）+ 全屏无焦点双语悬浮条，iPhone 4:5 画中画自动浮窗，`$0/hr` 端侧识别无分钟付费墙；换上 `MTUtteranceFinalizer` 后端到端通过率 `85%`（Clean `100%` / 15 dB `80%` / 8 dB `60%`）、`0` 闪空、`15.26m` 耐力 `0` 丢句。
   - **竞品今天强在哪**：**Apple 实时字幕** 可直接捕获 iPhone 内部 App 音频（第三方 iOS App 受沙盒限制只能收外放，但 Apple 原生仅单语转写不翻译）；**Chrome Live Caption** 跨 Win/Mac/Linux 无系统版本门槛（仅 Chrome 标签页且单语替换、国区 Live Translate 不可达）；**讯飞听见 / 有道同传字幕** 支持 Windows/Android、多说话人区分与 AI 会议纪要；**沉浸式翻译 AI 字幕** 覆盖 100+ 网页播放器且 Pro 支持 SRT/ASS 导出。
4. **工作流 4 · 文档 PDF / DOCX / OCR 翻译（`C1.4`）**
   - **大肚猴翻译（`self-measured` `8/8` + `BEL-429/430`）**：本地浏览器 IndexedDB 解析（`<= 30 MB`、50 份本地缓存、无月度份数限制、打开文件不强制上传），修复 Chrome 中文标签 PDF 保留 `100%`（`257/257`）、无标签双栏 PDF 中英序 `100%`、`qwen3.5-ocr` EN `0.23%` / `$0.40/千页`，读过句子直接进复习卡。
   - **竞品今天强在哪**：**沉浸式翻译 PDF（BabelDOC）** 可导出还原多栏排版与数学公式的双语 PDF；**腾讯交互翻译（TranSmart）** 免费支持 `40 MB / 300 页` 含 `PPTX/XLSX`、内置图片 OCR 与版式保留下载；**Kimi 文档** 免费 `100 MB` 与 `200k–2M+` 整书上下文问答；**DeepL** 免费限 3 份/月不可编辑但付费版排版开箱即用。大肚猴暂不支持导出重排 PDF、`PPTX/XLSX/EPUB`，且扫描 OCR 需自带识图 Key（免费额度不支持识图）。
5. **工作流 5 · 外语学习闭环（`C1.5`）**
   - **大肚猴翻译（`self-measured` `8/8` + `BEL-403/404/406`）**：开启后零步骤静默采集读过的真句子（`BAN-30` 对翻译逐字节零干扰）、`95.31%` 精确双语句对齐（`0/64` 损坏）、指针式原声回放（`55–79 B` 零盗版音频）、自带 Key AI 句子解析（低至 `$0.040–$0.164/千卡`）、FSRS 摆脱 Ease-Hell（`2` 连 `Good` 恢复）、开车离线播客 `100%` 命中，以及 **全平台 `$0/月` 50 MB 免费跨设备同步**（满额纯进度续传已获 TLA+ `537,751` 状态证毕）。
   - **竞品今天强在哪**：**Anki（FSRS-6）** 在 `FSRS-Anki-20k` 实证校准（`Log Loss 0.3460`）且有海量共享牌组与 Win/Linux/Android 原生端（仅 iOS 端一次性收费 `$24.99`）；**Trancy** 在 Bilibili / 流媒体双语字幕与跟读打分上更成熟（免费限 100 词 / 50 句）；**LingQ / Readlang** 提供分级阅读书库与免费单词速查（均对短语/条目设付费墙，且主要面向海外）。

> 数据口径：三轨严格隔离 · Date: 2026-12-17 · 大肚猴自测项：`self-measured`（`$0.00` 费用、`$0.00` 免费额度、`semanticHumanReview=0`、`qualityPass=false`）· 竞品免费档规格：`verified-product-spec`（官方页核验，未实跑项诚实标注 pending 零编造）· 付费档与论文基准：`vendor-reported` / `third-party` 隔离在 `vendor-reported-paid-v1.json` · `compositeScore=null`。
