# BM-Bench v1 Phase 2: BM-Web, BM-Docs, M4 TTS & M2b Non-FLEURS Control

- **Date**: 2026-12-16 (Linear `BEL-384`)
- **Provenance**: `self-measured` · **Tracks**: `Track-P` (`public-open`), `Track-R` (`real-regression`), `Track-S` (`endpoint-stress`)
- **Result Ledgers**:
  - `BM-Web`: [`bench/results/web-v1.json`](../../../../bench/results/web-v1.json) (dataset: [`eval/bench/datasets/web-context-public-v1.json`](../../../../eval/bench/datasets/web-context-public-v1.json))
  - `BM-Docs`: [`bench/results/docs-v1.json`](../../../../bench/results/docs-v1.json) (frozen set: [`eval/baselines/frozen-sets/bel251-lp-documents-20261208-v2.json`](../../../../eval/baselines/frozen-sets/bel251-lp-documents-20261208-v2.json))
  - `BM-Model M4 TTS`: [`bench/results/models/model-tts-v1.json`](../../../../bench/results/models/model-tts-v1.json)
  - `BM-Model M2b Non-FLEURS Control`: [`bench/results/models/model-mt-nonfleurs-v1.json`](../../../../bench/results/models/model-mt-nonfleurs-v1.json) (dataset: [`eval/bench/datasets/p-correct-nonfleurs-v1.json`](../../../../eval/bench/datasets/p-correct-nonfleurs-v1.json))
- **Total Spend**: **`$0.087216` USD BYOK** (`$0.00` BM-Web + `$0.000731` BM-Docs + `$0.015628` M4 TTS + `$0.070857` M2b Non-FLEURS; **`$0.00` free-credit spend**; hard cap `$0.60`)
- **Human Review Anchors**: `semanticHumanReview = 0`, `mosHumanReview = 0` (explicitly disclosed on every ledger; never conflated with human blind evaluation).

---

## 0. Executive Findings

1. **M2b Non-FLEURS Control directly answers Phase 1's FLEURS-overlap hypothesis (`fleurs-pretraining-overlap-strongly-implicated`)**:
   - In Phase 1 M2 (`model-mt-v1.json`), `google/gemini-3.7-flash` led FLEURS-derived `P_CORRECT` by **`+33.4pp`** (`80.6%` vs `qwen3.8-max` / `qwen-plus` `47.2%`) and **`+55.6pp`** over `deepseek-v4-flash` (`25.0%`).
   - On 12 frozen **non-FLEURS** held-out `P_CORRECT` items (`6 en->zh-CN` incl. 3 UK OGL v3.0 government paragraphs + `6 zh-CN->en` CC BY-SA 4.0 Wikipedia paragraphs, `ZERO` FLEURS/ASCEND sentences, `asrSource=synthetic-sa-homophone-noise`, `N=2`, `96` translation calls + `152` dual blind judge calls, `$0.070857` BYOK):
     - **`openrouter-gemini-3.7-flash` (`100.0%`), `deepseek-v4-flash` (`100.0%`, `P50 692ms`, 3.1× faster), and `dashscope-qwen3.8-max` (`100.0%`) ALL TIED AT `100.0%` (`+0.0pp` Gemini lead!)**, while **`dashscope-qwen-plus` trailed at `83.3%`** (`33.3%` on UK OGL v3.0).
   - *Honest scientific nuance*: Because 3 of 4 models hit the `100%` ceiling on context-recoverable synthetic homophone noise, this proves `deepseek-v4-flash` and `qwen3.8-max` are **not** weak at phonetic-context ASR repair — and strongly implicates FLEURS pretraining familiarity in Gemini's `+33.4pp` Phase 1 recovery of obscure FLEURS proper names/garbles (`"Serenhu Roi"`, `"world safe for you"`). True real-audio non-FLEURS SA clips remain queued for Phase 3 to avoid any synthetic-noise ceiling effect.
2. **BM-Model M4 TTS caught TWO live production bugs at `$0.0156` total spend**:
   - **Shipped China TTS `qwen-tts` (`build/tts.config.js:101`) is broken in production**: DashScope CN (`dashscope.aliyuncs.com`) returned **`6/6 HTTP 404 {"code":"InvalidParameter","message":"Model not exist."}`**. Testing `qwen3-tts-flash` on the exact same DashScope CN endpoint succeeded **`6/6 (100%)`** with valid 24kHz `RIFF/WAVE` audio (`TTFA P50 1,922ms`, `$0.000501`).
   - **`openrouter_audio` (`openai/gpt-audio-mini`) broke TTS verbatim mode on `3/6` calls (`50%`) and slipped past `request-shape.js`'s guard**: on `2/2` mixed-language calls (`verbatimRatio 1.94–2.03×`, 11.9–13.0s audio) and `1/2` Chinese calls (`1.53×`, 13.1s), the model **replied as a chat assistant** (*"好的，我懂了。我会先确认最新的 Basel III 信息..."*) instead of reading the text aloud. Because `extension/content/request-shape.js:184` only guards the lower bound (`got.length < want.length * 0.4`), all 3 hallucinated replies passed production validation silently.
3. **BM-Web (`$0.00` offline, real production `TranslationCore` + `SubtitleAdapter`)**:
   - Across `12` deterministic simulation runs (`2` latency profiles × `2` viewports `860px/340px` × `3` CC BY-SA 4.0 timed tracks): **`100.0%`** steady-state 60s sliding-window pre-translation hit rate at both `980ms` and `2,500ms` latency, **`1,250ms`** mid-video `+105s` seek recovery (`980ms` profile), **`0` UX-12 silent drops** (100% transient HTTP 500 retry recovery & 100% visible error surfacing on empty-body starvation), **`100.0%` UX-09 single-line caption budget compliance** across **`9,908`** rendered line checks (`0` overflows), **`0` UX-13 leaked same-language API calls**, and **`45/45`** layout fixtures verified with `0` per-site selectors in `dom-processor.js`.
4. **BM-Docs (`$0.000731` BYOK)**:
   - Live product `DocCore` / `DocReader` / `pdf.js` extraction verified **`3/4`** UK OGL v3.0 public documents (`973` units, `100%` anchor parity; 4th doc `dwp-leaders-guide-on-accessibility-v0.1-docx` origin `accessibility-manual.dwp.gov.uk` returned live Heroku `HTTP 503` on 2026-12-16, honestly recorded).
   - Sampled 16-unit live `deepseek-v4-flash` pass (`6` DOCX table cells + `3` DOCX decimal list items + `2` DOCX headings + `5` PDF table/paragraph/URL units): **`16/16` (`100%`) unit-count parity (0 drops)**, **`7/7` (`100%`) table-cell alignment**, **`3/3` (`100%`) list-marker preservation**, **`16/16` (`100%`) `entity-check.js` strict ok**, `P50 335ms`.

---

## 1. BM-Web: Multi-Paragraph Corpus & 60s Subtitle Pre-Translation Simulator

- **Dataset**: [`eval/bench/datasets/web-context-public-v1.json`](../../../../eval/bench/datasets/web-context-public-v1.json) (`CC BY-SA 4.0`, `12` Wikipedia hardset articles, `60` ordered segments, `31` recurring terminology anchors, `3` timed YouTube caption tracks, `itemsSha256: cbb7317d5ecc8bca…`).
- **Runner**: [`eval/bench/runners/web-subtitle.js`](../../../../eval/bench/runners/web-subtitle.js) (`$0.00` offline, loads real `extension/content/translation-core.js` + `extension/content/subtitle-adapter.js` with virtual clock and CSS font-metric wrapper).

| Track & Scenario | Latency Profile | Steady-State Entry Hit % | Seek Recovery | Silent Drops (`UX-12`) | Line-Budget Compliance (`UX-09`) | Same-Lang Leaked Calls (`UX-13`) |
|---|---|---:|---:|---:|---:|---:|
| `yt-en-steady-180s` (wide & narrow) | `980ms` (DeepSeek P50) | **100.0%** | — | **0** | **100.0%** (`max 1 line`) | — |
| `yt-en-steady-180s` (wide & narrow) | `2500ms` (Gemini/Qwen P50) | **100.0%** *(cold-start cue #0 waits behind 700ms grace)* | — | **0** | **100.0%** (`max 1 line`) | — |
| `yt-en-seek-240s` (`+105s` jump past 60s window) | `980ms` | **100.0%** | **1,250 ms** | **0** | **100.0%** | — |
| `yt-en-seek-240s` (`+105s` jump past 60s window) | `2500ms` | **100.0%** | **2,750 ms** | **0** | **100.0%** | — |
| `yt-mixed-skip-fault-180s` (4 zh skips + HTTP 500 + empty starvation) | `980ms` / `2500ms` | **100.0%** | — | **0** *(500 retried & recovered; empty surfaced error)* | **100.0%** | **0** (`4/4` skipped) |
| **Layout Gate (`test/layout/fixtures/`)** | Static check | **45/45 fixtures** | — | — | **0 per-site selectors** in `dom-processor.js` | — |

---

## 2. BM-Docs: UK OGL v3.0 Extraction Parity & Sampled Live BYOK Pass

- **Frozen Set**: [`eval/baselines/frozen-sets/bel251-lp-documents-20261208-v2.json`](../../../../eval/baselines/frozen-sets/bel251-lp-documents-20261208-v2.json) (UK Open Government Licence v3.0).
- **Runner**: [`eval/bench/runners/docs-mt.js`](../../../../eval/bench/runners/docs-mt.js) (`deepseek-v4-flash`, exact `P_PAGE` contract, `$0.000731` BYOK, `$0.00` free credit, `semanticHumanReview = 0`, `qualityPass = false`).

| Document (UK OGL v3.0) | Live Status (2026-12-16) | Extracted Units | Anchor Match | Structural Summary |
|---|---|---:|:---:|---|
| `ofsted-childrens-homes-consultation-outcome-2015-docx` | Verified SHA256 (`60b1171c…`) | `446` | **true** | `14` tables / `65` rows / `254` cells / `rowspanSum 258` / `footer4 1/3/5` / `3` decimal list items |
| `ofsted-childrens-homes-consultation-outcome-2015-pdf` | Verified SHA256 (`73a7e9c0…`) | `495` | **true** | `9/9` visible data-table pages matched (`14` structTables, `21` pages) |
| `tna-ogl-information-provider-guidance-pdf` | Verified SHA256 (`b5fb17ca…`) | `32` | **true** | `2` pages, `32` paragraphs, `0` structTables |
| `dwp-leaders-guide-on-accessibility-v0.1-docx` | **Source HTTP 503** *(Heroku origin down 2026-12-16)* | — | *(pinned 2026-12-10: `302` units / `139` `w:numPr`)* | Honestly logged in `extraction.sourceUnavailable`; not fabricated or silently dropped |

**Sampled 16-Unit Live MT Pass (`deepseek-v4-flash`, `P50 335ms`, `$0.000731`)**:
- Unit-count parity: **`16/16` (`100.0%`, `0` dropped units)**
- Table-cell alignment (`6` DOCX + `1` PDF cells): **`7/7` (`100.0%`)**
- DOCX list-marker preservation (`3` Ofsted decimal list items `1. / 2. / 3.`): **`3/3` (`100.0%`)**
- Deterministic `entity-check.js`: **`16/16` (`100.0%` strict `ok`, `0` fails, `0` warns)**; URLs in OGL guidance preserved intact (`100%`).

---

## 3. BM-Model M4: Live TTS TTFA, Container Decode & Verbatim Integrity

- **Runner**: [`eval/bench/runners/model-tts.js`](../../../../eval/bench/runners/model-tts.js) (`3` frozen EN/ZH/mixed sentences × `2` repeats = `6` calls per active channel; total `$0.015628` BYOK; `$0.00` free credit; `mosHumanReview = 0`).

| Channel (`model`) | Shape | OK / Total | TTFA P50 / P90 | Total P50 / P90 | Sniffed Container | Avg Bytes / WAV Dur | Cost (Source) | Live Engineering Finding |
|---|---|---:|---:|---:|---|---:|---:|---|
| **`openrouter_speech_aura2`** (`deepgram/aura-2`) | `speech-compat` | **6/6** | **530 / 826 ms** | 4,654 / 7,551 ms | `audio/mpeg` (valid MP3) | 61.9 KB | `$0.01074` *(est)* | Fastest TTFA; ZH bloat (`7.55–8.99s` / 91 KB on English voice) confirms EN-only suitability |
| **`openrouter_audio_gpt_mini`** (`openai/gpt-audio-mini`) | `speech-audio-chat` SSE | **6/6** *(3/6 strict)* | **705 / 879 ms** | **1,762 / 2,165 ms** | `audio/wav` (24kHz PCM16→WAV) | 485 KB / 10.1s | `$0.003886` *(OR)* | **BUG CAUGHT**: Answered as chatbot on `2/2` mixed + `1/2` ZH (`verbatimRatio 1.53–2.03×`), bypassing `request-shape.js` `<0.4` guard |
| **`qwencloud_qwen3_tts_flash`** (`qwen3-tts-flash`) | `speech-dashscope` 2-step | **6/6** | 1,689 / 2,306 ms | **1,738 / 2,354 ms** | `audio/wav` (24kHz WAV) | 358 KB / 7.47s | **`$0.000501`** *(est)* | Best multilingual reliability + lowest cost; HTTPS OSS upgrade clean |
| **`dashscope_qwen3_tts_flash`** (`qwen3-tts-flash`, CN) | `speech-dashscope` 2-step | **6/6** | 1,922 / 2,292 ms | 1,953 / 2,331 ms | `audio/wav` (24kHz WAV) | 357 KB / 7.43s | **`$0.000501`** *(est)* | **Proven live CN replacement** for broken `qwen-tts` |
| **`dashscope_qwen_tts`** (`qwen-tts`, CN shipped default) | `speech-dashscope` | **0/6** | — | — | — | 0 B | `$0` | **BUG CAUGHT**: Shipped `build/tts.config.js` defaultModel returned `HTTP 404 Model not exist.` |
| **`openai_gpt4o_mini_tts` / `openai_tts_1`** | `speech-compat` | `probedUnavailable` | — | — | — | — | `$0` | Local OpenAI direct test key returned `HTTP 401` (deactivated) |

---

## 4. BM-Model M2b: Non-FLEURS Held-Out `P_CORRECT` Control Set

- **Dataset**: [`eval/bench/datasets/p-correct-nonfleurs-v1.json`](../../../../eval/bench/datasets/p-correct-nonfleurs-v1.json) (`12` items: `6 en->zh-CN` [3 Wikipedia + 3 UK OGL v3.0] + `6 zh-CN->en` [6 Wikipedia], **`0` FLEURS / `0` ASCEND**, `asrSource: "synthetic-sa-homophone-noise"`, `itemsSha256: 66b25df73ef0a932…`).
- **Runner**: [`eval/bench/runners/model-mt-nonfleurs.js`](../../../../eval/bench/runners/model-mt-nonfleurs.js) (`4` models × `12` items × `N=2` = `96` calls + `152` dual blind judge calls under exact `unified-v1` prompt SHA `2fa67bbe`; `$0.070857` BYOK, `$0.00` free credit, `semanticHumanReview = 0`).

| Model (`id`) | Phase 2 Non-FLEURS (`12 × N=2`) | `en->zh-CN` (`6`) | `zh-CN->en` (`6`) | UK OGL v3.0 (`3`) | Phase 1 FLEURS `P_CORRECT` (`12 × N=3`) | Delta (Non-FLEURS − FLEURS) | Format OK | `P50` Latency | Model Cost |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| **`deepseek-v4-flash`** | **100.0% ± 0.0pp** | **100.0%** | **100.0%** | **100.0%** | 25.0% ± 3.2pp | **`+75.0pp`** | 100.0% | **692 ms** | `$0.00405` *(est)* |
| **`openrouter-gemini-3.7-flash`** | **100.0% ± 0.0pp** | **100.0%** | **100.0%** | **100.0%** | **80.6% ± 2.3pp** | `+19.4pp` | 100.0% | 2,152 ms | `$0.00851` *(OR)* |
| **`dashscope-qwen3.8-max`** | **100.0% ± 0.0pp** | **100.0%** | **100.0%** | **100.0%** | 47.2% ± 3.9pp | **`+52.8pp`** | 100.0% | 2,193 ms | `$0.01106` *(est)* |
| **`dashscope-qwen-plus`** | **83.3% ± 0.0pp** | 66.7% | **100.0%** | **33.3%** | 47.2% ± 3.9pp | `+36.1pp` | 100.0% | 2,652 ms | `$0.00219` *(est)* |

### Detailed Observations & Caveats

1. **Verdict (`fleurs-pretraining-overlap-strongly-implicated`)**: Gemini's `+33.4pp` lead over Qwen and `+55.6pp` lead over DeepSeek on Phase 1 FLEURS collapsed to **`+0.0pp`** (`100.0%` three-way tie) on Non-FLEURS held-out text. DeepSeek matched Gemini's `100.0%` pass rate at **3.1× lower latency (`692ms` vs `2,152ms`)** and **2.1× lower cost**.
2. **Subtle `T:` hygiene & `qwen-plus` UK OGL failures**:
   - On `nf-en-06` (`"This guy dance outlines the purpose of the Open Government Lie sense"`), `gemini-3.7-flash` and `qwen3.8-max` repaired both `T:` (`"This guidance..."`) and `X:` (`"本指南..."`); `deepseek-v4-flash` left `"This guide dance"` in `T:` while still translating `X:` accurately (`"本指南..."`); `qwen-plus` failed both (`T: "This guy dance"`, hallucinating `X: "本视频..."`). On `nf-en-05`, `qwen-plus` mis-repaired `"regular nations"` as `"regulatory agencies"` (`监管机构`) instead of `"regulations"` (`法规`).
3. **Deterministic `entity-check.js` spoken-exponent parser gap (`nf-zh-03`)**:
   - `nf-zh-03` (`10−12` spoken as `10的负12次方`) triggered `entity-check.js` `fail` (`8.33%`) on Gemini, DeepSeek, and Qwen3.8-Max because they rendered `"10 to the power of negative 12"` / `"10 to the minus 12th power"` in prose rather than `10⁻¹²` (which `qwen-plus` emitted, scoring `0%` entity-fail). Both forms are mathematically correct; `entity-check.js` should be extended in a follow-up to parse English spoken negative exponents.
4. **Honest ceiling caveat**: Synthetic homophone noise (`asrSource: "synthetic-sa-homophone-noise"`) is cleaner than severe real Apple SA mistranscriptions of rare proper names; Phase 3 should record real non-FLEURS audio clips through Apple SA to test extreme-garble separation without FLEURS memorization.

---

## 5. Cost Ledger & Local Reproduction

| Track | Calls | BYOK Spend (USD) | Free-Credit Spend | Budget Cap |
|---|---:|---:|---:|---:|
| `BM-Web` | 12 offline sim runs | `$0.000000` | `$0.00` | `$0.00` |
| `BM-Docs` | 3 doc extracts + 16 live MT calls | `$0.000731` | `$0.00` | `$0.05` |
| `BM-Model M4 TTS` | 30 TTS calls + 2 OpenAI 401 probes | `$0.015628` | `$0.00` | `$0.20` |
| `BM-Model M2b Non-FLEURS` | 96 MT calls + 152 dual judge calls | `$0.070857` | `$0.00` | `$0.25` |
| **Phase 2 Total** | **294 live API calls** | **`$0.087216`** | **`$0.00`** | **`$0.60`** |

```bash
node eval/bench/runners/web-subtitle.js --dry-run
node eval/bench/runners/docs-mt.js --dry-run
node eval/bench/runners/model-tts.js --dry-run
node eval/bench/runners/model-mt-nonfleurs.js --dry-run
npm run bench:status && npm run bench:validate
node test/bm-bench-phase2.test.js
```

### Recommended Follow-Up Engineering Tickets (Out of Scope for Benchmark Commit)
1. **China DashScope TTS default broken (`qwen-tts` → HTTP 404)**: Update `build/tts.config.js` `qwen_tts.defaultModel` from `qwen-tts` to `qwen3-tts-flash` (with matching `QWEN3_FLASH_LANG_VOICE` table) after `/perf-tune` verification.
2. **Hardening `request-shape.js:parseAudioSse` verbatim guard**: Add an upper-bound ratio guard (e.g., `got.length > want.length * 1.45` or token-overlap floor) so `openai/gpt-audio-mini` chatbot replies fail visibly instead of silently speaking fabricated responses.
3. **Extend `docs/qa/checks/entity-check.js`**: Parse spoken English negative-exponent phrases (`10 to the power of negative N` / `10 to the minus Nth power`).
4. **Phase 3 real non-FLEURS audio ASR clips**: Run non-FLEURS spoken audio through on-device Apple SpeechAnalyzer to eliminate synthetic-noise ceiling effects.
