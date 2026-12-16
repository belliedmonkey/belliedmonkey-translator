# BM-Comp C1 — Competitive E2E Black-Box Benchmark Protocol

> **Scope**: Master protocol governing all five competitive evaluation battlegrounds (`C1.1`–`C1.5`) for **BelliedMonkey Translator (大肚猴翻译)** under **BM-Bench v2 (`BEL-401`)**.
>
> **Relation to existing baselines**: This protocol extends [`docs/baselines/protocol.md`](protocol.md) and [`docs/benchmarks.md`](../benchmarks.md) without weakening any existing contract. `realUserFailureSampleCount` remains `0`, `compositeScore` remains `null`, and external competitor figures are **never** blended with BelliedMonkey's `self-measured` numbers.

---

## 1. Core Principles & Legal / Ethical Black-Box Rules

Every competitive evaluation in `BM-Comp` MUST follow these non-negotiable rules:

1. **Strict Black-Box User-Path Testing Only**
   - Measure competitors exclusively through their **publicly shipped user interface** (browser extension in Chrome/Safari/Firefox, public web/desktop/mobile app, or official public documentation/pricing pages).
   - **Prohibited**: reverse-engineering competitor binaries/minified bundles, calling undocumented/private competitor backend APIs, scraping behind authentication, bypassing paywalls/rate-limits/CAPTCHAs, or violating any competitor's Terms of Service.
2. **Zero Fabricated Metrics (`SUP-13`)**
   - A metric may carry `provenance: "self-measured"` **only** if the runner actually executed and observed the live artifact in that run.
   - If a competitor extension or app is not installed in the local test environment, its live DOM/E2E cells MUST be recorded as `pending-browser-install` (or `unmeasured`), never extrapolated from marketing copy or guessed.
   - Objective, publicly documented product limits (e.g., whether a free tier supports full-page translation or BYOK API keys, backed by official pricing/help URLs) MUST be tagged `provenance: "verified-product-spec"`, separate from live DOM measurements.
3. **Strict Provenance Separation (Three-Lane Isolation)**
   - **`self-measured`**: Executed by BM-Comp runners on frozen public/open-license inputs with exact version/OS/browser pins and deterministic artifacts.
   - **`verified-product-spec`**: Verifiable factual capability/tier specifications sourced from official competitor pricing, docs, or store listings (with exact URL and retrieval date).
   - **`vendor-reported` / `third-party`**: Official benchmarks, whitepapers, blind tests, or open academic leaderboards (e.g. WMT, FSRS `srs-benchmark`) published by competitors or third parties. Every figure MUST cite exact URL, publication date, sample size/scope, and methodological caveats.
   - **Never blend** `self-measured`, `verified-product-spec`, and `vendor-reported` figures into one composite score or bar chart without visual & schema separation.
4. **Mandatory "Where Competitors Beat Us" (`competitorStrengths`)**
   - Every battleground ledger and experiment report MUST include a non-empty `competitorStrengths` section honestly documenting concrete capabilities, quality margins, ecosystem polish, or UX flows where competitors currently outperform BelliedMonkey Translator.
   - Enforced mechanically by `eval/bench/validate.js` (missing or empty `competitorStrengths` fails CI).
5. **Channel & Compliance Isolation (`BAN-26` + China `.com` Hygiene)**
   - Competitor full names are permitted **only** in:
     - `docs/baselines/competitive-protocol.md`
     - `bench/results/competitive/*.json` and `bench/results/charts/bm-comp-*.svg`
     - `docs/qa/experiments/bm-bench-c1-*/`
     - Future GitHub README / website comparison pages (`belliedmonkey.cc` global; China `.com` filtered)
   - Competitor full names MUST **NEVER** enter App Store Keywords (`store-assets/aso*.md`), Firefox AMO listings (`store-assets/amo-listing.md`), `extension/`, `app/`, or `dist-china/` (`BAN-26`).
   - Every competitor record MUST declare `chinaAvailable: true | false` and `regionScope: "global" | "china" | "both"`. Downstream China (`belliedmonkey.com`) projections MUST filter to `chinaAvailable === true` AND pass `ExportSiteData.assertChinaCompliant` + `build/china-gate.js` with zero forbidden foreign brand/host matches.
6. **Budget Discipline**
   - `freeCreditSpendUsd` MUST always be `0` (`FREE_CREDIT_FORBIDDEN` — never consume BelliedMonkey's `$0.20` user grant pool for benchmarks).
   - Offline DOM/layout and architectural matrix passes (`C1.1` Part 1) run at **`$0.00`** total API spend (`costUsd: 0`).

---

## 2. Five Competitive Battlegrounds (`C1.1`–`C1.5`)

| Battleground | Scope & User Task | Primary Competitors (Global & China) | Key Objective Dimensions |
|---|---|---|---|
| **`C1.1`** | **Webpage Bilingual Translation, DOM/Layout Integrity & Web Video Subtitles** | Chrome Native Translate, Safari Native Translate, Immersive Translate (Free / Pro), DeepL Extension (Free / Pro) | Source retention (bilingual vs replace), DOM/link/selection preservation (`UX-15`), code & formula untouched rate, `colspan`/`rowspan` & `caption` table integrity (`PIT-08`), Flexbox/Grid reflow stability, target-language skip (`UX-13/14`), viewport-first scheduling, dark-mode WCAG AA contrast (`UX-17`), YouTube 60s subtitle pre-translation & single-line paging, zero-subscription/BYOK/open-source governance |
| **`C1.2`** | **Document Translation (PDF / DOCX / Complex Layouts)** | Immersive Translate BabelDOC (Free / Pro), DeepL Document Translate, Kimi Long-Context Doc Translate, Tencent TranSmart | Unit count parity, table `colspan`/`rowspan` grid fidelity, formula & multi-column PDF preservation, list marker & numeric/entity accuracy, local-first vs cloud upload privacy, page/file-size caps on free tier |
| **`C1.3`** | **Real-Time Live Interpretation & Live Captions** | Apple Translate / Translation framework, Chrome Live Caption & Live Translate, DeepL Voice, OpenAI Realtime (`gpt-realtime-translate`), Google Gemini 4 Live Translate, Doubao / Volcengine Seed LiveInterpret 2.0, iFlytek Spark Speech, NetEase Youdao SimulMT, Tencent Hy-SimulMT | First-token / TTFA latency, continuous long-session stability (>10 min), on-device ASR offline capability, duplicate/drop/bad-cut engineering rates, voice cloning / natural prosody (where competitors lead), China reachability, per-hour cost |
| **`C1.4`** | **Multi-Model MT / TTS / ASR Engine Economics & Reliability** | DeepL Next-Gen LLM, Tencent HY-MT (1.5 / 2 / 3), NetEase Youdao Ziyue 2.0, OpenAI / Google / Anthropic / DeepSeek / Qwen / Moonshot direct APIs | App-contract compliance (`P_PAGE` / `P_CORRECT` / `P_SEG_PROMPT`), thinking-token starvation rate, latency P50/P90, billed USD per 10k chars, China direct reachability, TTS container & verbatim guard integrity |
| **`C1.5`** | **Reading-to-Memory / Spaced-Repetition Language Learning** | Anki (FSRS-5 / FSRS-6), Readlang (Free / Premium), LingQ (Free / Premium), Trancy (Free / Premium) | Passive zero-friction capture during reading/watching, free-tier saved-item ceiling (unlimited local vs 20-word / 100-word caps), scheduler calibration (Log Loss / RMSE bins on FSRS benchmark vs heuristic intervals), multi-device sync cost, cross-platform coverage |

---

## 3. Dual-Control Evaluation Matrix

Comparing a free BYOK open-source tool against a `$10–$20/month` hosted SaaS without separating controls produces misleading marketing claims. Every battleground therefore maintains **three explicitly separated comparison lanes**:

| Lane | Provenance Tag | What It Compares | Cost & Access Rule | Allowed Claim |
|---|---|---|---|---|
| **Lane A — Free / Out-of-the-Box Default (Self-Measured)** | `self-measured` (plus `verified-product-spec` for documented limits) | Each product's **free tier / default out-of-the-box configuration** via genuine user paths in real Chrome/Safari/App on frozen public/open-license fixtures. | `$0` subscription; BelliedMonkey runs built `dist/` on frozen fixtures. Uninstalled competitor extensions marked `pending-browser-install` with drop-in CLI harness (`--competitor=<id>`). | "On frozen `C1.1` fixtures, BelliedMonkey v1.23.7 achieved X% DOM/layout pass at $0 subscription; Chrome native replaces source text in-place; DeepL free extension restricts full-page translation to Pro." |
| **Lane B — Same-Model Fair Group (Controlled BYOK, Planned Wave 2+)** | `self-measured` | BelliedMonkey vs BYOK-capable extensions (e.g., Immersive Translate configured with the **exact same LLM provider + model ID + temperature** on user's own key) on identical frozen webpages/docs. | Isolates **product engineering** (DOM segmentation, prompt contract, thinking-token tuning, retry/timeout handling, viewport scheduling) from upstream model quality. | "Holding `deepseek-v4-flash` constant, product A vs product B differed by X ms / Y layout defects." |
| **Lane C — Paid-Tier & Public Official Benchmarks (External Audit)** | `vendor-reported` or `third-party` | Published official benchmarks, technical reports, blind evaluations, and academic leaderboards from competitors (DeepL Next-Gen LLM, BabelDOC, Gemini 4 Live Translate, OpenAI Realtime, Seed LiveInterpret 2.0, HY-MT / Hy-SimulMT, iFlytek Spark, Youdao Ziyue, Anki FSRS). | `$0` API spend; every claim anchored to exact official URL, publication date, sample scope, and methodological caveats. | "Vendor X reports Y on dataset Z (caveats: undisclosed prompt / no cost figure / self-selected panel); BelliedMonkey has not independently verified paid tier X unless cross-referenced." |

---

## 4. Required Metadata Schema

Every competitive result ledger (`bench/results/competitive/*.json`) MUST pin the following metadata so runs remain auditable and non-conflatable:

```json
{
  "schema": "belliedmonkey.bm-bench-comp-<domain>.v1",
  "generatedOn": "YYYY-MM-DD",
  "benchVersion": "2.0.0-wave1",
  "suite": "BM-Comp",
  "battleground": "C1.1",
  "compositeScore": null,
  "freeCreditSpendUsd": 0,
  "costUsd": 0,
  "environment": {
    "appVersion": "1.23.7",
    "gitRevision": "<40-char sha>",
    "os": "macOS ...",
    "nodeVersion": "v...",
    "browser": "Google Chrome ...",
    "hardware": "Apple Silicon / x86_64 ..."
  },
  "dataset": {
    "id": "competitive-web-v1",
    "setVersion": "1.0.0",
    "scenarioCount": 12,
    "itemsSha256": "<sha256>"
  },
  "selfMeasured": { "...": "strictly live-observed results only" },
  "freeTierCapabilityMatrix": [
    {
      "id": "...",
      "chinaAvailable": true,
      "regionScope": "both",
      "liveRunStatus": "measured | pending-browser-install | native-browser-baseline",
      "provenance": "self-measured | verified-product-spec"
    }
  ],
  "vendorReportedPaidTiers": [
    {
      "provenance": "vendor-reported | third-party",
      "sourceUrl": "https://...",
      "publicationDate": "YYYY-MM-DD",
      "methodologyCaveats": ["..."]
    }
  ],
  "competitorStrengths": [
    {
      "battleground": "C1.1",
      "competitor": "...",
      "area": "...",
      "detail": "...",
      "actionableGapForBelliedMonkey": "..."
    }
  ]
}
```

### Mandatory Validation Gates (`eval/bench/validate.js`)

1. `compositeScore === null` (never fabricate a blended overall competitive score).
2. `freeCreditSpendUsd === 0`.
3. Every external/paid-tier entry has `provenance` strictly in `["vendor-reported", "third-party"]`, a valid `https://` `sourceUrl`, non-empty `methodologyCaveats`, boolean `chinaAvailable`, and `regionScope` in `["global", "china", "both"]`.
4. `selfMeasured` entries NEVER mix `vendor-reported` numbers; uninstalled competitors NEVER claim `self-measured` DOM scores.
5. `competitorStrengths` MUST be a non-empty array with concrete, honest disclosures.
6. All competitive files pass `checkTextHygiene` (zero private sandbox mount paths, zero API keys/JWTs).

---

## 5. Reproducibility & Drop-In Competitor Extension Harness (`C1.1`)

To allow any developer, community contributor, or Wave 2 pass to reproduce `C1.1` against locally installed third-party extensions without violating ToS or scraping private endpoints:

```bash
# Dry-run dataset integrity & scenario inventory ($0, no browser)
node eval/bench/runners/comp-web.js --dry-run

# Run BelliedMonkey built dist/ + Chrome native baseline on all 12 frozen C1.1 scenarios ($0, offline deterministic mock)
npm run bench:comp:web -- --run

# Drop-in black-box probe against any user-supplied unpacked/local extension directory (manual local verification)
node eval/bench/runners/comp-web.js --run --competitor=immersive-translate-free --ext-dir=/path/to/local/extension
```

- When `--ext-dir` is omitted for third-party extensions, the runner records `liveRunStatus: "pending-browser-install"` and preserves only verified factual specs (`verified-product-spec`) and external `vendor-reported` entries.
- No cookies, user profiles, tokens, or personal browsing data are ever read from the user's daily browser profile — every run uses a fresh `mkdtemp` Chrome profile (`test/layout/chrome.js`) cleaned up on exit.

---

## 6. Governance & Update Rules

- Changing any scenario HTML or invariant in `eval/bench/datasets/competitive-web-v1.json` requires bumping `setVersion` (never silently edit a frozen dataset to hide a regression).
- Discovering a genuine BelliedMonkey defect during competitive testing (for example, dark-mode contrast or KaTeX `.katex-html` extraction) MUST be reported **as observed** in both the result JSON and `competitorStrengths` — never hidden by weakening the fixture!
- Every completed competitive run archives `REPORT.md`, `MANIFEST.json`, and `SHA256SUMS` under `docs/qa/experiments/<exp-id>/` and registers in both `docs/qa/experiments/README.md` and `docs/evaluations.md` (`SUP-13`).
