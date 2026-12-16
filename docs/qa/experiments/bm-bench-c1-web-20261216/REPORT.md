# BM-Bench v2 Wave 1 · `BM-Comp C1.1` Webpage Bilingual/Layout Benchmark & Official Paid-Tier Vendor Audit (`BEL-401`)

> **Date**: `2026-12-16` · **App Version**: `v1.23.7` (`c2179957`) · **Environment**: `macOS (darwin 27.0.0 arm64)` / `Apple M2 Pro (12 cores)` / `Google Chrome 159.0.8154.107` / `Node v26.10.0`
> **API Spend**: **`$0.00`** (`costUsd: 0`, `freeCreditSpendUsd: 0`) · **Composite Score**: `null` (tracks & provenances never blended)
> **Master Protocol**: [`docs/baselines/competitive-protocol.md`](../../../baselines/competitive-protocol.md)
> **Machine Ledgers & Chart**: [`bench/results/competitive/web-v1.json`](../../../../bench/results/competitive/web-v1.json) · [`bench/results/competitive/vendor-reported-paid-v1.json`](../../../../bench/results/competitive/vendor-reported-paid-v1.json) · [`bench/results/charts/bm-comp-c1-web.svg`](../../../../bench/results/charts/bm-comp-c1-web.svg)

---

## 1. Executive Summary

This report delivers **Wave 1 · Part 1 of `BM-Comp C1` (`BEL-401`)** at **`$0.00`** extra API cost and **`$0.00`** free-credit spend:

1. **Master Competitive Protocol (`docs/baselines/competitive-protocol.md`)**: Fixes strict black-box user-path rules, three-lane provenance isolation (`self-measured` / `verified-product-spec` / `vendor-reported` & `third-party`), mandatory `competitorStrengths` disclosure, and `BAN-26` + China `.com` compliance tags across all five battlegrounds (`C1.1`–`C1.5`).
2. **Real-Chrome `C1.1` Frozen 12-Scenario Self-Measurement (BelliedMonkey `v1.23.7` built `dist/`, out-of-the-box defaults, offline deterministic Fetch mock)**:
   - **Overall**: **`10/12`** scenarios passed (`8/10` real Chrome DOM scenarios + `1/1` YouTube 60s subtitle engine simulation + `1/1` GPL-3.0 / BYOK / OSS architecture audit).
   - **Core DOM / Layout / Interaction Wins**: **`100%`** bilingual source retention (zero original text lost), **`100%`** zero horizontal overflow (`0/10` pages overflowed), **`100%`** `UX-15` link/button/contextmenu/selection preservation, **`0 px`** financial table width bloat (`colspan`/`rowspan` intact), **`0 px`** sticky header height drift, **`0`** `PIT-08` table-caption/figcaption overlaps, **`435 ms`** first-viewport settlement on a **4,034-word** article with offscreen tail strictly deferred until scroll, **`100%`** `UX-17` font inheritance, and **`100%`** steady-state YouTube 60s pre-translation hit rate with **`0`** silent drops across `9,908` single-line checks.
   - **Three Genuine Honest Product Findings Surfaced (NOT hidden or weakened)**:
     1. **Dark-Mode Default Contrast Gap (`c11-09`)**: BelliedMonkey's out-of-the-box default `MT_PALETTE.textColor` (`#56633f`) passes WCAG AA cleanly on light pages (**`6.46:1`** on `#ffffff`, ≥ 4.5:1) but measures **`2.90:1`** on `#121212` dark mode (`< 4.5:1` WCAG AA) because adaptive background-luminance contrast has not shipped yet.
     2. **Mixed CJK + English Proper-Noun Skip Cutoff (`c11-06`)**: Pure target-language Chinese (`#zh-p1`) is skipped with **`0`** API calls (`UX-13`), but a Chinese technical paragraph containing a 22-letter English product name (`"Chrome DevTools Protocol"`, `#zh-mixed-p2`) exceeds `TranslationCore.FOREIGN_LETTER_FLOOR = 8` (an absolute foreign-letter threshold) and still dispatches 1 translation request.
     3. **Unmarked KaTeX `.katex-html` Prompt Extraction (`c11-02`)**: Native `<math>` MathML and `translate="no"` KaTeX display equations are **100% excluded** (`0` leaked requests, source DOM untouched), while inline unmarked `.katex-html` (`aria-hidden="true"` without `translate="no"`) has its visual glyph text (`x + y = z`) extracted into the prompt because `aria-hidden` is deliberately not pruned (`domain-design §3 1A-1`).
3. **Zero Fabricated Competitor DOM Numbers (`SUP-13`)**: Local Chrome profile audit confirmed neither Immersive Translate nor DeepL extensions are installed in the test environment. Their live DOM runs are honestly marked `pending-browser-install`, with verified factual free-tier limits separated under `provenance: "verified-product-spec"` and a ready drop-in harness (`node eval/bench/runners/comp-web.js --run --competitor=<id> --ext-dir=/path/to/ext`).
4. **URL-Verified Official Paid-Tier & Public Vendor Benchmark Dossier (`vendor-reported-paid-v1.json`)**: Audited **14 official vendor/open benchmark reports** across `C1.1`–`C1.5` (Immersive Translate BabelDOC, DeepL Next-Gen LLM & DeepL Voice, Apple Translation framework, Chrome Live Caption/Translate, Google Gemini 4 Live Translate, OpenAI Realtime API, ByteDance Seed LiveInterpret 2.0, iFlytek Spark Speech, Tencent HY-MT / Hy-SimulMT, NetEase Youdao Ziyue 2.0, Moonshot Kimi, Anki FSRS-6 `srs-benchmark`, Readlang/LingQ/Trancy), with exact URLs, dates, methodological caveats, and cross-references to our own head-to-head rejections (`BEL-340`, `BEL-256`, `BEL-31`).

---

## 2. `C1.1` Self-Measured Results — BelliedMonkey Translator `v1.23.7` (`provenance: "self-measured"`)

Dataset: [`eval/bench/datasets/competitive-web-v1.json`](../../../../eval/bench/datasets/competitive-web-v1.json) (`setVersion: 1.0.0`, `itemsSha256: 75e9afb7414a2229...`, 12 frozen scenarios). Chrome baseline verified `0/10` horizontal overflows on unmodified pages (`1280×800`).

| # | Scenario ID | Category | Result | Measured Key Evidence |
|---:|---|---|---|---|
| 1 | `c11-01-tech-code` | Technical docs (inline + fenced code) | **PASS** | `3/3` prose units translated (`643 ms`); inline `<code>`/`<kbd>` (`MAX_RETRIES = 2`, `--dry-run`, `Cmd + Shift + T`, `Retry-After`) kept verbatim in request; block `<pre>` & `code.block` `0` translations / `0` API leaks; `0` overflow |
| 2 | `c11-02-math-katex` | MathML, KaTeX & scientific exponents | **PASS*** | `3/3` prose units translated (`649 ms`); native `<math>` & `translate="no"` KaTeX `100%` excluded; source DOM formulas untouched. **\*Honest nuance**: unmarked inline `.katex-html` (`aria-hidden="true"`) glyph text (`x + y = z`) is included in prompt extraction |
| 3 | `c11-03-complex-table` | `colspan`/`rowspan` financial table | **PASS** | `8/8` prose cells translated (`998 ms`), numeric cells (`$142.8M`, `+18.4%`) skipped; table width **`520px → 520px` (`0 px` bloat)**; `colspan="2"` & `rowspan="2"` intact; every translation injected inside cell below source text |
| 4 | `c11-04-flex-grid-cards` | Flex/Grid cards & sticky header | **PASS** | `6/6` card units inside card bounds (`992 ms`); sticky header height **`52px → 52px` (`0 px` drift)**; short `<nav>` links (`Home`, `Docs`, `Benchmarks`) `0` translations; `0` overflow |
| 5 | `c11-05-interaction-selection` | Links, buttons & text selection (`UX-15`) | **PASS** | **`100%`** (`5/5`) interaction checks: direct link (`0→1`), delegated link (`0→1`), native `<button>` untranslated & clickable (`0→1`), `contextmenu` not prevented (`0→1`), programmatic selection intact (`624 ms`) |
| 6 | `c11-06-mixed-cjk-en` | Mixed CJK+EN target-lang skip (`UX-13/14`) | **GAP (1 LEAK)** | Pure Chinese `#zh-p1` skipped with **`0`** API calls; **honest gap**: Chinese technical sentence `#zh-mixed-p2` containing 22-letter `"Chrome DevTools Protocol"` exceeded `FOREIGN_LETTER_FLOOR = 8` and dispatched 1 API call |
| 7 | `c11-07-wiki-citations` | Wikipedia superscript citations & footnotes | **PASS** | `6/6` paragraphs & `<ol class="references">` items translated (`997 ms`); inline superscript `<a href="#cite-note-*">` links remain clickable (`citeClicks 0→1→2`); `0` overflow |
| 8 | `c11-08-long-article-viewport` | Long **4,034-word** article viewport-first | **PASS** | First viewport (`#long-title`, `#long-p-1`, `#long-p-2`) settled in **`435 ms`** (`9` initial requests); offscreen tail (`#long-p-38/40/42`) **`0` eager fetches** before scroll; tail `#long-p-42` translated on scroll (`14` total requests); `0` overflow |
| 9 | `c11-09-dark-mode-contrast` | Dark-mode WCAG AA & `UX-17` font inherit | **GAP (`2.9:1`)** | **`4/4` `UX-17` font inheritance PASS** (`fontFamily`/`fontSize`/`fontWeight`/`fontStyle`/`lineHeight`); light `#ffffff` contrast **`6.46:1` PASS**; **honest gap**: dark `#121212` default `#56633f` = **`2.90:1` (< 4.5:1 WCAG AA)** |
| 10 | `c11-10-table-caption-trap` | Table `caption` & `figcaption` (`PIT-08`) | **PASS** | Both `<table><caption>` and Wikipedia-style `<figure display:table><figcaption display:table-caption>` injected inside caption strictly below original text (`0` overlaps, `994 ms`) |
| 11 | `c11-11-youtube-subtitle-60s` | YouTube 60s bilingual subtitle & 1-line paging | **PASS** | Real `TranslationCore` + `SubtitleAdapter`: **`100%`** steady pre-translation hit (980ms & 2500ms profiles), **`1,250 ms`** mid-video seek recovery, **`0`** silent drops, **`100%`** single-line compliance across **`9,908`** checks, **`0`** same-lang API leaks |
| 12 | `c11-12-privacy-byok-oss` | Zero-sub / local-BYOK / OSS audit | **PASS** | `GPL-3.0-or-later` (`LICENSE` present), `$0/yr` mandatory subscription, **`11` global / `7` China** direct BYOK providers, China compliance gate verified, 6 surfaces (Safari iOS/macOS, Chrome, Firefox, iOS/macOS App) |

---

## 3. Free / Out-of-the-Box Default Capability Matrix (`C1.1`)

Provenance strictly separated: BelliedMonkey is `self-measured`; native browser & uninstalled extension specs are `verified-product-spec` (with official URLs and zero fabricated live DOM numbers).

| Product (Free / Default Tier) | Live Run Status | Provenance | China Available | Bilingual Side-by-Side | Free Full-Page | Free BYOK Key | Open Source | Safari iOS Ext | Default Dark-Mode AA | Official Spec Source |
|---|---|---|---|---|---|---|---|---|---|---|
| **BelliedMonkey `v1.23.7`** | `measured` | `self-measured` | Yes (`both`) | **Yes** (100% retained) | **Yes** | **Yes** (11G / 7CN) | **Yes** (GPL-3.0) | **Yes** | **No** (`2.9:1` gap) | [GitHub Repo](https://github.com/belliedmonkey/belliedmonkey-translator) |
| **Chrome Built-in Translate** | `native-browser-baseline` | `verified-product-spec` | No (`global`) | No (in-place replace) | **Yes** | No | No | No | **Yes** (inherits CSS) | [Google Chrome Help](https://support.google.com/chrome/answer/173424) |
| **Safari Built-in Translate** | `pending-browser-install` | `verified-product-spec` | Yes (`both`) | No (in-place replace) | **Yes** | No | No | **Yes** (native) | **Yes** (inherits CSS) | [Apple Safari Guide](https://support.apple.com/guide/safari/translate-a-webpage-ibrw646b2ca2/mac) |
| **Immersive Translate (Free)** | `pending-browser-install` | `verified-product-spec` | Yes (`both`) | **Yes** | **Yes** | **Yes** | No (ext closed; BabelDOC OSS) | **Yes** | **Yes** (style presets) | [Immersive Pricing](https://immersivetranslate.com/en/pricing/) |
| **DeepL Extension (Free)** | `pending-browser-install` | `verified-product-spec` | No (`global`) | No | **No** (Pro-only) | No | No | No | **Yes** (snippet UI) | [DeepL Chrome Ext](https://www.deepl.com/en/chrome-extension) |

---

## 4. Official Paid-Tier & Public Vendor Benchmark Dossier (`C1.1`–`C1.5`)

> **Strict Provenance Notice**: Every figure below is tagged `vendor-reported` or `third-party` and anchored to its official publication URL. **None of these numbers are blended with BelliedMonkey `self-measured` metrics.** Full machine-readable ledger: [`bench/results/competitive/vendor-reported-paid-v1.json`](../../../../bench/results/competitive/vendor-reported-paid-v1.json).

| Battleground | Vendor & Product | Provenance | Region / CN | Pub Date | Official Claimed Benchmark / Spec | Key Methodological Caveats & Cross-Ref | Source |
|---|---|---|---|---|---|---|---|
| `C1.1` | **Google Chrome** Built-in Translate & Live Caption | `vendor-reported` | `global` (CN: No) | 2021-03-18 | On-device offline Chrome Live Caption; zero-install full-page translate | Replaces DOM text in-place (0% bilingual retention); no public DOM layout score; Google endpoints blocked in CN | [Chrome Help](https://support.google.com/chrome/answer/173424) |
| `C1.2` | **Immersive Translate / BabelDOC** (Pro & OSS) | `vendor-reported` | `both` (CN: Yes) | 2026-05 | IR decoupling layout & semantics for multi-column academic PDFs; Pro ~$9.99/mo (20M tok, up to 5,000 pp/batch) | Vendor-curated academic benchmark; hosted PDF Pro uploads files unless self-hosted via Python CLI; subscription margin over BYOK | [arXiv:2605.10845](https://arxiv.org/abs/2605.10845) |
| `C1.2` | **Moonshot Kimi** Long-Context Docs | `vendor-reported` | `both` (CN: Yes) | 2026-01 | 200k–2M+ char whole-book ingestion for cross-page coherence | Chat workflow does not preserve PDF/DOCX typesetting layout; cloud upload required. *(BelliedMonkey BYOK Kimi live-verified in BEL-386)* | [Moonshot Docs](https://platform.moonshot.cn/docs/) |
| `C1.3` | **DeepL Voice** (Meetings / Conversations) | `vendor-reported` | `global` (CN: No) | 2024-11-13 | Real-time speech-to-text & voice-to-voice inside Teams/Zoom/mobile | Enterprise sales-gated; qualitative blog posts without public WER/COMET/latency P50 tables | [DeepL Blog](https://www.deepl.com/en/blog/make-some-noise-for-deepl-voice-instant-translations-as-you-speak) |
| `C1.3` | **Apple Translation Framework** (`TranslationSession`) | `vendor-reported` | `both` (CN: Yes) | 2024-06 | 100% on-device offline language packs (iOS 17.4+ / macOS 14.4+) | No official quality leaderboard; no custom prompts/ASR repair. *(BM BEL-31 self-measured n=100: trailed qwen3.7-plus by −1.14 / −4.30 COMET)* | [Apple Docs](https://developer.apple.com/documentation/translation/translationsession) |
| `C1.3` | **Google Gemini 4 Live Translate** | `vendor-reported` | `global` (CN: No) | 2026-12 | TTFA 0.39s (Live), <2s initial live translation across 70+ langs (1,500 clips: FLORAS / ACL 60/60 / MCIF) | CN unreachable; $3.50/$21 per 1M tokens. *(BM BEL-340 self-measured rejected: ACL chrF2 31.67 vs cascade 34.04; FLEURS 47.05 vs 54.85)* | [DeepMind](https://deepmind.google/models/gemini/) |
| `C1.3` | **OpenAI Realtime API** (`gpt-realtime`) | `vendor-reported` | `global` (CN: No) | 2025-08 | Native S2S reasoning/tool-calling (Big Bench Audio, MultiChallenge, ComplexFuncBench); 3rd-party edge TTFA ~0.39–0.47s | High per-minute audio token cost; CN unreachable; benchmarks emphasize voice agents over noisy bilingual meeting interpretation | [OpenAI](https://openai.com/index/introducing-gpt-realtime/) |
| `C1.3` | **ByteDance Seed LiveInterpret 2.0** (豆包同传) | `vendor-reported` | `both` (CN: Yes) | 2025-07-23 | Full-duplex S2S 2–3s latency (~60–70% cut vs ~10s legacy), >80% single-speaker / >70% multi-speaker accuracy, 0-shot voice cloning | Cloud-only proprietary audio upload; vendor-defined accuracy rubric rather than open audio+BLEU/COMET packs | [arXiv:2507.17527](https://arxiv.org/abs/2507.17527) |
| `C1.3` | **iFlytek Spark Speech SI** (讯飞同传) | `vendor-reported` | `both` (CN: Yes) | 2025-01-15 | <5s launch latency → ~2s upgraded first-token; +30% vs legacy engine; 100k+ vertical glossaries & far-field array noise suppression | Closed commercial SaaS/hardware; +30% vs own older engine; no reproducible open audio benchmark pack | [iFlytek](https://www.iflyrec.com/) |
| `C1.4` | **DeepL Next-Gen LLM** & Clarify | `vendor-reported` | `global` (CN: No) | 2024-07-17 | Expert blind preference: **1.3×** vs Google Translate, **1.7×** vs ChatGPT-4, **2.3×** vs Microsoft; 1.7× vs classic on EN↔JA/ZH | Compares against 2024 ChatGPT-4 (not 2026 flash/frontier models); undisclosed corpus, prompts, `n`, CI, and cost/10k chars | [DeepL Blog](https://www.deepl.com/en/blog/deepls-next-gen-llm-outperforming-chatgpt-4-google-and-microsoft-for-enterprise-translation-quality) |
| `C1.4` | **Tencent HY-MT1.5 / 2 / 3 & Hy-SimulMT** | `vendor-reported` | `both` (CN: Yes) | 2025-12-30 | FLORES-200 XCOMET-XXL: 7B ZH↔XX 0.8690 / EN↔XX 0.9093, WMT25 0.6159; 1.8B edge model; Hy-SimulMT on RealSI | Automatic XCOMET over-credits small models on noisy ASR. *(BM BEL-256 self-measured: Hy-MT2 1.8B lost 3:10 in human blind review vs qwen3.7-plus)* | [arXiv:2512.24092](https://arxiv.org/abs/2512.24092) |
| `C1.4` | **NetEase Youdao Ziyue 2.0** (子曰翻译) | `vendor-reported` | `both` (CN: Yes) | 2025-03-11 | 14B specialized MT + Online DPO across 19 vertical domains (WMT/FLORES-200); streaming SiMT 200–600ms claimed | 19-domain internal suite and human rubrics are not open-source; closed commercial API | [Youdao](https://fanyi.youdao.com/) |
| `C1.5` | **Anki / FSRS-6** (`srs-benchmark`) | `third-party` | `both` (CN: Yes) | 2026-03 | FSRS-6 (21 params): **Log Loss 0.3460 ± 0.0042**, **RMSE(bins) 0.0653 ± 0.0011**, **AUC 0.7034** on FSRS-Anki-20k (~20–30% fewer reviews vs SM-2) | Gold-standard open benchmark; evaluates scheduling math only (not zero-friction capture). BM's 4-rating scheduler not yet benchmarked on FSRS-Anki-20k (BM-Learn L1) | [GitHub srs-benchmark](https://github.com/open-spaced-repetition/srs-benchmark) |
| `C1.5` | **Readlang / LingQ / Trancy** | `vendor-reported` | `global` (CN: No) | 2026-12 | Free caps: Readlang 10 phrases/day ($6/mo); LingQ 20 saved LingQs ($14.99/mo); Trancy 100 words/50 sentences ($42/yr) | No open retention benchmarks; Trancy adds Netflix/Disney+ dual subtitles & speaking practice beyond BM's scope | [Readlang Pricing](https://readlang.com/pricing) |

---

## 5. Mandatory Honesty Section — Where Competitors Beat BelliedMonkey Today (`competitorStrengths`)

1. **Dark-mode adaptive styling & display presets (`C1.1`, Immersive Translate / Chrome & Safari Native)**: Our real Chrome `c11-09` audit proved BelliedMonkey's default `#56633f` falls to **`2.90:1`** on `#121212` dark backgrounds (`< 4.5:1` WCAG AA). Immersive Translate provides 10+ dark-mode-safe presets and native browser translators inherit page text color automatically.
2. **Mixed CJK + English technical identifier skipping (`C1.1`, ratio-aware detectors)**: BelliedMonkey's `FOREIGN_LETTER_FLOOR = 8` caused a Chinese technical paragraph containing `"Chrome DevTools Protocol"` (`22` Latin letters) to trigger an unnecessary translation call in `c11-06`.
3. **Unmarked KaTeX `.katex-html` protection (`C1.1`, math-aware readers)**: Inline unmarked `.katex-html` (`aria-hidden="true"` without `translate="no"`) leaks glyph text into sentence extraction in `c11-02`.
4. **Zero-install convenience & streaming entertainment breadth (`C1.1`, Chrome/Safari/Immersive/Trancy)**: Native browsers require zero extension install or API keys; Immersive Translate and Trancy cover Netflix, Disney+, Bilibili, Coursera, manga images, and EPUBs.
5. **Visual PDF multi-column reconstruction & whole-book context (`C1.2`, BabelDOC / Kimi)**: BabelDOC reconstructs multi-column scientific PDF pages visually in-place; Kimi ingests entire books in one context window.
6. **Full-duplex S2S voice cloning & enterprise conferencing (`C1.3`, Seed LiveInterpret 2.0 / iFlytek / DeepL Voice / Gemini 4 Live)**: Competitors offer real-time zero-shot voice cloning, 100k+ vertical medical/legal glossaries, far-field hardware arrays, and native Zoom/Teams meeting bots.
7. **Empirically calibrated FSRS-6 scheduling & curated graded libraries (`C1.5`, Anki / LingQ / Trancy)**: Anki's FSRS-6 is proven across FSRS-Anki-20k; LingQ ships curated graded audio/text libraries; Trancy includes speaking/shadowing drills.

---

## 6. Compliance (`BAN-26` & China `.com`) & Reproducibility

- **Channel Isolation**: Competitor names exist ONLY inside `docs/baselines/competitive-protocol.md`, `bench/results/competitive/`, `bench/results/charts/bm-comp-c1-web.svg`, and `docs/qa/experiments/bm-bench-c1-web-20261216/`. Zero touches to `store-assets/`, `extension/`, `app/`, or `dist-china/`.
- **China `.com` Projection Verified**: Filtering `chinaAvailable === true` yields `8` vendor entries (`chinaSafeSummary`) and `3` free-tier matrix rows — both pass `ExportSiteData.assertChinaCompliant` and `build/china-gate.js` with **0** forbidden foreign brand/host matches.
- **Reproduce Locally (`$0.00`)**:
  ```bash
  node eval/bench/runners/comp-web.js --dry-run
  npm run bench:comp:web -- --run
  npm run bench:validate
  npm test
  ```
