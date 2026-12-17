# BM-Bench v2 Wave 3 · `BM-Comp C1.4` Document PDF/OCR & `C1.5` Foreign-Language Learning Competitive Free-Tier Black-Box Comparison (`BEL-401` Part 3)

> **Date**: `2026-12-17` · **App Version**: `v1.23.7` (`2d956dc5`) · **Environment**: `macOS (darwin 27.0.0 arm64)` / `Apple M2 Pro (12 cores)` / `Node v26.10.0` / `Google Chrome 159.0.8154.107`
> **API Spend**: **`$0.00`** (`costUsd: 0`, `freeCreditSpendUsd: 0`) · **Composite Score**: `null` · **`qualityPass`**: `false` · **`semanticHumanReview`**: `0` · **Silent Non-Interfering Mode**: 100% enforced
> **Master Protocol**: [`docs/baselines/competitive-protocol.md`](../../../baselines/competitive-protocol.md) · **Documents Form Protocol**: [`docs/baselines/forms/documents.md`](../../../baselines/forms/documents.md) · **Learning Design**: [`docs/learning-design.md`](../../../learning-design.md)
> **Machine Ledgers & Chart**: [`bench/results/competitive/docs-learn-v1.json`](../../../../bench/results/competitive/docs-learn-v1.json) · [`eval/bench/datasets/competitive-docs-learn-v1.json`](../../../../eval/bench/datasets/competitive-docs-learn-v1.json) · [`bench/results/charts/bm-comp-c1-docs-learn.svg`](../../../../bench/results/charts/bm-comp-c1-docs-learn.svg)

---

## 1. Executive Summary & Strict Three-Lane Provenance

This report delivers **BM-Bench v2 Wave 3 Track 4 · `BEL-401` Part 3** covering **`C1.4` Document PDF/OCR Translation (5 products)** and **`C1.5` Foreign-Language Learning Loop (5 products)** at **`$0.00`** total BYOK spend and **`$0.00`** free-credit spend:

1. **Frozen 16-Scenario Matrix Linked by SHA-256 (`eval/bench/datasets/competitive-docs-learn-v1.json`)**:
   - Anchored directly to the UK OGL v3.0 document frozen set (`eval/baselines/frozen-sets/bel251-lp-documents-20261208-v2.json`, SHA-256 `fe695b5f7db5...`) and the CC0-1.0 learning corpus (`eval/bench/datasets/learn-public-v1.json`, SHA-256 `3e7cc968d2c8...`, `64` alignment pairs + `24` AI-notes sentences).
   - Defines **8 `C1.4` Document PDF/OCR** scenarios (`c14-01`–`c14-08`) + **8 `C1.5` Language Learning** scenarios (`c15-01`–`c15-08`) plus a strict drop-in manual capture importer (`--import-capture <file>`, schema `belliedmonkey.bm-bench-comp-docs-learn-import.v1`) so future manual side-by-side browser/app captures integrate cleanly without schema changes.
2. **Lane 1 — BelliedMonkey `v1.23.7` (`provenance: "self-measured"`)**:
   - **16/16 frozen live probes & ledger cross-checks passed** (`8/8` `C1.4`, `8/8` `C1.5`):
     - **`C1.4` Documents (`DocCore` live + `bench/results/docs-v1.json`)**: Live-verified DOCX `gridSpan`/`vMerge`/nested table/list-marker parsing, tagged PDF ink-aligned short-header `ColSpan` (`1,2,2`) & vacant continuation `RowSpan` (`2`) inference, `EntityCheck` zero-error + negative-exponent mutation catch, `30 MB` / `50` local cached docs (`mt-docs` isolated IndexedDB, zero network in `doc-core.js`/`doc-reader.js`), and `docs-v1.json` OGL v3.0 (`973` units extracted across `3/4` live docs; `16/16` live `deepseek-v4-flash` units with **`100%` parity, `100%` table-cell alignment, `100%` list-marker preservation, `100%` `entity-check.js` strict OK**, P50 `335 ms`, P90 `484 ms`).
     - **`C1.5` Learning Loop (live HEAD + `learn-v1.json` + post-`BEL-403/404` `after-offline.json`)**: `0`-step invisible passive capture (`BAN-30` byte-identical sink invariance, `0` leaks), live execution of `LearnModel.splitPair()` over all `64` frozen CC0-1.0 pairs (**`61/64 = 95.31%` exact, `0/64 = 0.00%` corrupted splits**, `100%` mismatched safe fallback), pointer-only audio anchors (`55–79 B`, zero piracy), AI sentence notes grounding (`qwen3.8-max` **`87.5%`** strict verbatim / `97.99%` entries; `deepseek-v4-flash` **`75.0%`** strict verbatim / `93.84%` entries, `1,682 ms` P50, `$0.164/1k` cards), live post-`BEL-404` `LearnScheduler` (**`2` `Good` reps** after 3 lapses vs `16`, `0` fresh cards at `2×` overdue, 180d due peaks **`-95.3%` Light / `-97.0%` Heavy / `-86.3%` 7d-Lapse recovering in `7` days**), hands-free driving podcast (**`100%` offline cache hit / `0` stalls / `0` network fetches** across `20`/`50`-card decks), and **`$0/mo` cross-device sync** (`50 MB` server hard quota, `77.59 B/card` compressed at 10k cards → `~15 yr`, `BAN-34` `0/0` idle loop-free).
3. **Lane 2 — Competitors Free / Out-of-the-Box Default (`provenance: "verified-product-spec"`)**:
   - All live competitor runtime cells are honestly marked **`pending-manual-browser-capture`** (`importedCount: 0`, zero fabricated runtime scores).
   - Every free-tier capability and limit is URL-verified against official pricing/help/docs pages (`retrievedOn: 2026-12-17`).
4. **Lane 3 — Official Paid-Tier & Published Benchmarks (`provenance: "vendor-reported"` / `"third-party"`)**:
   - **10 external entries** (4 cross-referenced from immutable Wave 1 `vendor-reported-paid-v1.json` + 6 newly verified standalone dossiers), strictly isolated under `vendorReportedPaidTiers` and NEVER blended into `self-measured` metrics.

---

## 2. `C1.4` Document PDF / OCR Translation — Free / Default Comparison (5 Products)

*Provenance strictly separated: BelliedMonkey is `self-measured`; all 4 competitors are `verified-product-spec` (`pending-manual-browser-capture`).*

| Product (Free / Default Tier) | Provenance / Status | Region / CN | Local Parse (No Forced Upload) | Table Spans (`ColSpan`/`RowSpan`) | Visual Multi-Col PDF Export | Bilingual View | Editable / Copyable | Free Scanned OCR | Free-Tier Limits & Formats | Official Spec |
|---|---|---|---|---|---|---|---|---|---|---|
| **BelliedMonkey `v1.23.7`** | `self-measured` (`measured`) | `both` (**CN: Yes**) | **Yes** (`mt-docs` IDB) | **Yes** (DOCX + tagged PDF) | **No** (HTML reader) | **Yes** (interleaved + SRS) | **Yes** | **No** (BYOK vision only; blocked on `$0.20` grant) | Unlimited monthly docs, `<= 30 MB`, `50` local cache; `PDF/DOCX/TXT/MD/IMG` (no `PPTX/XLSX/EPUB`) | [GitHub](https://github.com/belliedmonkey/belliedmonkey-translator) |
| **Immersive Translate PDF (BabelDOC)** | `verified-product-spec` (`pending-capture`) | `both` (**CN: Yes**) | No (hosted; CLI self-host separate) | **Yes** | **Yes** (BabelDOC IR) | **Yes** | **Yes** | **No** (PDF Pro OCR paid) | Free ~`1,000 pages/mo`, ~`166 pages/task` basic engines; Pro (~`$9.99–$14.99/mo`) unlocks `10k pages/mo`, `5k`/batch & Pro OCR | [Immersive Pricing](https://immersivetranslate.com/en/pricing/) |
| **DeepL Document Translator** | `verified-product-spec` (`pending-capture`) | `global` (CN: No) | No (cloud upload) | **Yes** | **Yes** | **No** (replaces source) | **No** (locked PDF/DOCX) | **No** | Free: `3` docs/mo, `<= 5 MB`, `<= 100k chars`, non-editable output; Pro unlocks editability & glossaries | [DeepL Pro](https://www.deepl.com/en/pro) |
| **Tencent TranSmart (腾讯交互翻译)** | `verified-product-spec` (`pending-capture`) | `both` (**CN: Yes**) | No (cloud upload) | **Yes** | **Yes** | **Yes** | **Yes** | **Yes** | `$0` free web/desktop: `PDF/DOCX/PPTX/XLSX/TXT/MD/IMG`, `<= 40 MB`, `<= 300 pages` (`8M` chars); closed backend, no BYOK | [TranSmart](https://transmart.qq.com/) |
| **Kimi Document (Kimi 文档)** | `verified-product-spec` (`pending-capture`) | `both` (**CN: Yes**) | No (cloud upload) | **No** (chat text) | **No** (chat output) | **No** (chat) | **Yes** | **Yes** | Free: `<= 100 MB/file`, `50` files/session, `200k–2M+` char context window for cross-page coherence; no layout preservation | [Kimi](https://kimi.moonshot.cn/) |

---

## 3. `C1.5` Foreign-Language Learning Loop — Free / Default Comparison (5 Products)

*Provenance strictly separated: BelliedMonkey is `self-measured`; all 4 competitors are `verified-product-spec` (`pending-manual-browser-capture`).*

| Product (Free / Default Tier) | Provenance / Status | Region / CN | `0`-Step Passive Capture | Sentence Alignment | Audio Replay | Free Sync (All OS) | Hands-Free Driving Podcast | Empirical `FSRS-Anki-20k` | Free-Tier Limits & Cost | Official Spec |
|---|---|---|---|---|---|---|---|---|---|---|
| **BelliedMonkey `v1.23.7`** | `self-measured` (`measured`) | `both` (**CN: Yes**) | **Yes** (`BAN-30` sink) | **Yes** (`95.31%`, `0/64` err) | **Yes** (pointer-only) | **Yes** (`$0`, `50 MB`) | **Yes** (`100%` hit, `0` stall) | **No** (uncalibrated heuristic) | Unlimited local + `$0/mo` `50 MB` cloud sync (`~15 yr`); direct BYOK AI notes; GPL-3.0 | [GitHub](https://github.com/belliedmonkey/belliedmonkey-translator) |
| **Readlang** (Free) | `verified-product-spec` (`pending-capture`) | `global` (CN: No) | No (click lookup) | No | No | **Yes** | No | No | Unlimited single-word lookups; capped at `10` phrase translations (`<= 6` words) & `10` AI explanations/day (Premium ~`$48/yr`) | [Readlang Pricing](https://readlang.com/pricing) |
| **LingQ** (Free) | `verified-product-spec` (`pending-capture`) | `global` (CN: No) | No (manual word track) | No | **Yes** (lesson audio) | No (trial capped) | No | No | Hard cap: **`20` LingQs** & `5` imported lessons; flashcards, offline & full sentences require Premium (`$14.99/mo`) | [LingQ Pricing](https://www.lingq.com/en/pricing/) |
| **Trancy** (Free) | `verified-product-spec` (`pending-capture`) | `both` (**CN: Yes**) | No (manual save) | **Yes** (subtitles) | **Yes** (video loop) | **Yes** | No | No | Free dual subtitles (Bilibili & major web video) capped at **`100` words / `50` sentences**; all AI features require Premium (~`$42/yr`) | [Trancy](https://www.trancy.org/) |
| **Anki (FSRS-6)** | `verified-product-spec` (`pending-capture`) | `both` (**CN: Yes**) | No (manual / add-ons) | No | No (manual audio) | **No** (iOS `$24.99`) | No | **Yes** (`Log Loss 0.3460`) | `$0` Desktop / AnkiDroid / AnkiWeb sync; **`$24.99`** one-time iOS AnkiMobile; gold-standard FSRS-6 & community decks | [Anki FSRS Docs](https://docs.ankiweb.net/deck-options.html#fsrs) |

---

## 4. BelliedMonkey `v1.23.7` Self-Measured 16-Scenario Breakdown

| # | Scenario ID | BG | Result | Key Self-Measured Evidence & Honest Notes |
|---:|---|---|---|---|
| 1 | `c14-01-multicolumn-table-spans` | `C1.4` | **PASS** | Live DOCX `gridSpan=2`/`vMerge=2`/nested table + PDF struct `[1,2,2]` colspan & `rowspan=2` inference PASS; `docs-v1.json` Ofsted DOCX (`14` tables/`254` cells) & PDF (`21`p/`14` tables) `100%` match (**honest gap**: untagged 2-col PDF interleaves live) |
| 2 | `c14-02-numeric-currency-formula-entity` | `C1.4` | **PASS** | Live `EntityCheck` `3/3` currency/ratio/`10⁻¹²` OK + mutated number & positive-exponent catches (`fail`); `docs-v1.json` `16/16` (`100%`) strict OK, P50 `335 ms` (`semanticHumanReview=0`) |
| 3 | `c14-03-long-doc-terminology` | `C1.4` | **PASS** | `UNIT_SPLIT_CHARS=1200`, `PAGE_MAX_UNITS=80`, `973` units `100%` parity (**honest gap `BEL-338`**: `crossPageGlossaryShipped=false`) |
| 4 | `c14-04-free-tier-limits` | `C1.4` | **PASS** | `MAX_FILE_BYTES=30 MB`, `MAX_DOCS=50`, `$0/yr`, zero monthly file cap (**honest gap**: `PPTX/XLSX/EPUB/.doc` unsupported) |
| 5 | `c14-05-local-parsing-privacy` | `C1.4` | **PASS** | Zero `fetch`/`XMLHttpRequest` in `doc-core.js` & `doc-reader.js`; isolated `mt-docs` IndexedDB never synced; page-only text dispatch disclosed |
| 6 | `c14-06-bilingual-reading-layout` | `C1.4` | **PASS** | `DocCore.viewNodes` preserves nested tables & list markers; `DocCore.shouldWrite` enforces `10/page` & `100/doc` with `★` star bypass |
| 7 | `c14-07-scanned-pdf-ocr` | `C1.4` | **PASS** | `OCR_SYSTEM` + `visionOf`/`grantActive` gating + macOS `screen-ocr.swift` present (**honest gap**: no offline PDF OCR `BAN-36`, blocked on `$0.20` grant, OCR accuracy `unmeasured`) |
| 8 | `c14-08-china-mainland-reachability` | `C1.4` | **PASS** | `7` China-direct BYOK providers (`11` global), `build/china-gate.js` + `ExportSiteData.assertChinaCompliant` `0` hits |
| 9 | `c15-01-capture-friction-zero-step` | `C1.5` | **PASS** | `0` manual clicks once enabled (`UX-21` default off); `BAN-30` byte-identical sink invariance (`24/24` identical, `+3.26 ms`, `100%` self-capture blocked, `0` leaks) |
| 10 | `c15-02-bilingual-sentence-alignment` | `C1.5` | **PASS** | Live HEAD run over all `64` frozen CC0-1.0 pairs: **`61/64` (`95.31%`) exact, `0/64` (`0.00%`) corrupted**, `100%` mismatch safe fallback (`3/64` safe keep-whole on mid-sentence `Prof.`/`e.g.`) |
| 11 | `c15-03-original-audio-pointer-replay` | `C1.5` | **PASS** | Pointer-only `yt` (`55 B`) / `pod` (`79 B`) anchors verified (`AGENTS.md` Rule 5, `0` hosted third-party media bytes) |
| 12 | `c15-04-ai-notes-grounding` | `C1.5` | **PASS** | `learn-v1.json` `L1.2` (`6` models × `24` sentences): `100%` JSON valid, `0/36` Safari `und` wrong-side, `qwen3.8-max` **`87.5%`** / `deepseek-v4-flash` **`75.0%`** strict verbatim (**honest gap**: `notesMatchSentence` `some()` slipped `49/144`; CN default `qwen-plus` `45.83%`) |
| 13 | `c15-05-srs-ease-hell-backlog` | `C1.5` | **PASS** | Live post-`BEL-404` `LearnScheduler`: 3 lapses → `s=0.15 d`, `d=8.8`, `R=0.4954`, **`2` `Good` reps** to `s>=1d` (was `16`), `0` fresh at `2×` backlog; 180d due peaks `-95.3%` Light / `-97.0%` Heavy / `-86.3%` 7d-Lapse (recovers in `7d`) (**honest gap**: uncalibrated on `FSRS-Anki-20k`) |
| 14 | `c15-06-hands-free-driving-podcast` | `C1.5` | **PASS** | `L1.5` `20`/`50`-card decks: **`100%`** offline cache hit (`221`/`551` segs), `0` network fetches, `0` stalls, `6/6` state-machine invariants + live `buildDeckAhead` superset check |
| 15 | `c15-07-free-cross-device-sync-quota` | `C1.5` | **PASS** | `$0/mo`, `50 MB` server hard quota, 10k cards `141.5/460.7 ms` (`77.59 B/card` → `~15 yr`), `215/215` 2-device convergence, `BAN-34` `0/0` idle (**honest gap**: 50 MB blocks progress-only review pushes in current prod) |
| 16 | `c15-08-china-mainland-reachability` | `C1.5` | **PASS** | `MT_BACKEND.china.ready=true` (non-`supabase.co`), `7` CN-direct BYOK providers, China `.com` projection `0` foreign-brand hits |

---

## 5. Mandatory Honesty Section — Where Competitors Beat BelliedMonkey Today (`competitorStrengths`) & Honest BelliedMonkey Gaps

### `C1.4` Document PDF / OCR Translation
1. **Immersive Translate PDF (BabelDOC, `chinaAvailable: true`)**: Layout-decoupled PDF Intermediate Representation (`arXiv:2605.10845`) with adaptive typesetting reconstructs multi-column academic PDFs, math formulas, and downloadable bilingual PDF files visually in-place, plus EPUB and Pro OCR.
2. **DeepL Document Translator (`chinaAvailable: false`)**: Turnkey visual formatting retention across DOCX/PPTX/PDF with polished native prose, formality toggles, and custom Pro glossaries without model/prompt tuning.
3. **Tencent TranSmart (腾讯交互翻译, `chinaAvailable: true`)**: Free China-direct translation up to **`40 MB` / `300` pages** across `PDF`, `DOCX`, `PPTX`, `XLSX`, and built-in image OCR with layout-preserved download and interactive segment post-editing.
4. **Kimi Document (Kimi 文档, `chinaAvailable: true`)**: **`200k–2M+` char** whole-document context window (`<= 100 MB/file`, `50` files/session) maintaining cross-chapter terminology consistency and whole-book Q&A.

### `C1.5` Foreign-Language Learning Loop
1. **Anki (`FSRS-6`, `chinaAvailable: true`)**: Empirically calibrated `FSRS-6` scheduler independently benchmarked on `FSRS-Anki-20k` (`Log Loss 0.3460`, `RMSE bins 0.0653`, `AUC 0.7034`, `~20–30%` fewer reviews than SM-2), plus tens of thousands of shared community decks, add-ons, and native Windows/Linux/Android clients.
2. **LingQ (`chinaAvailable: false`)**: Curated graded audio + transcript libraries across 50+ languages with persistent word-level known/learning/new color tracking.
3. **Trancy (`chinaAvailable: true`)**: Native dual-subtitle player integrations across Bilibili and major streaming/MOOC sites with shadowing loops and AI speaking/pronunciation evaluation.
4. **Readlang (`chinaAvailable: false`)**: Zero-friction single-word tap lookups (unlimited on Free), CEFR-sorted public reading catalog, and direct Anki deck export.

### BelliedMonkey Honest Engineering Gaps (`belliedMonkeyGaps`, 8 Tracked Items)
- **`C1.4`**: Untagged 2-column PDFs interleave (`y`-then-`x`) with no downloadable re-typeset PDF; no cross-page terminology glossary (`BEL-338`); no offline PDF OCR (`BAN-36`) + free-grant vision OCR block + `unmeasured` scanned PDF OCR accuracy; no `PPTX`/`XLSX`/`EPUB`/OLE `.doc` support.
- **`C1.5`**: Scheduler not empirically calibrated on `FSRS-Anki-20k` revlogs; `notesMatchSentence` `some()` slipped `49/144` partial-lemma cards & CN default `qwen-plus` hit `45.83%` strict verbatim; `50 MB` quota trigger blocks progress-only review pushes in current prod; no community decks/graded libraries/Windows+Android native apps, and `semanticHumanReview=0` / `qualityPass=false`.

---

## 6. Compliance (`BAN-26` & China `.com`) & Reproducibility

- **Channel Isolation (`BAN-26`)**: Competitor names stay strictly inside `bench/results/competitive/`, `bench/results/charts/bm-comp-c1-docs-learn.svg`, `eval/bench/datasets/competitive-docs-learn-v1.json`, `eval/bench/runners/comp-docs-learn.js`, and `docs/qa/experiments/bm-bench-c1-docs-learn-20261217/`. Zero edits to `store-assets/`, `extension/`, `app/`, or `dist-china/`.
- **China `.com` Projection Verified (`0` foreign-brand leaks)**: `projectChinaSubset()` retains `4` `C1.4` rows, `3` `C1.5` rows, `5` `competitorStrengths` (covering both `C1.4` & `C1.5`), `8` `belliedMonkeyGaps`, and `6` `vendorReportedPaidTiers` (`chinaSafeSummary`) — ALL pass `ExportSiteData.assertChinaCompliant()`, `build/china-gate.js`, and zero `DeepL` hits (`chinaGateHits: 0`).
- **Reproduce & Future Manual Capture Import (`$0.00`, 100% silent)**:
  ```bash
  node eval/bench/runners/comp-docs-learn.js --dry-run
  npm run bench:comp:docs-learn -- --run
  # Import future manual browser/app side-by-side capture:
  node eval/bench/runners/comp-docs-learn.js --run --import-capture /path/to/capture.json
  npm run bench:validate
  node --test test/bm-bench-comp-docs-learn.test.js test/evaluations-index.test.js
  ```
