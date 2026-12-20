## BM-Bench Model Benchmark Submission

> Please read [`bench/CONTRIBUTING.md`](../../bench/CONTRIBUTING.md) before opening this PR. Both positive and negative results (rejections, thinking-token starvation, protocol drift) are welcome.

### 1. Candidate Model & Provenance
- **Candidate Model Slug**: `<e.g., deepseek-v4-flash or vendor/model-id>`
- **Provider / Endpoint Host**: `<e.g., api.deepseek.com / dashscope.aliyuncs.com / openrouter.ai>`
- **Wire Format**: `<chat-compat | responses-compat | translate-compat | speech-compat | speech-dashscope>`
- **Region Flavor Scope**: `[ ] global` · `[ ] china`
- **Provenance**: `<third-party | self-measured | vendor-reported>`
- **Measurement Date**: `YYYY-MM-DD`
- **Total BYOK Spend (USD)**: `$0.00` (must be own key; `freeCreditSpendUsd === 0`)

### 2. Run Scope & Statistical Summary
- **Tracks Covered**:
  - [ ] `M1` Thinking-tax / parameter probe (`870`-char Schwaben paragraph)
  - [ ] `M2` Frozen Track-P 3-contract MT (`36 items × N≥3`, `eval/bench/datasets/model-mt-public-v1.json`)
  - [ ] `M2b` Non-FLEURS `P_CORRECT` control (`12 items × N≥2`, `eval/bench/datasets/p-correct-nonfleurs-v1.json`)
  - [ ] `M4` Live TTS (`TTFA`, container decode, verbatim check)
- **Key Measured Results (`mean ± SE`)**:
  - Overall (`M2`): `__% ± __pp` (`N=3`, `unstableItems: __`)
  - `P_PAGE`: `__%` (`P50 __ ms`, `$__ / 10k chars`)
  - `P_CORRECT`: `__%` (M2 FLEURS) / `__%` (M2b Non-FLEURS)
  - `P_SEG_PROMPT`: `__%`
  - `entity-check.js` fail rate: `__%` (`williamIFidelity: __/3`)
- **Human Audit Anchor**: `semanticHumanReview = 0` *(or attach blinded calibration doc + provenance grade)*
- **Honest Limitations / Caveats**:
  - `<state single-region latency, synthetic noise ceiling, unavailable voices, or partial contract coverage>`

### 3. Mandatory Gate Checklist
- [ ] Ran `npm run bench:model -- --candidate <slug> --dry-run` first and verified resolved wire format + `build/model-params.config.js` rule.
- [ ] Archived `REPORT.md`, `result.json`, `MANIFEST.json`, and `SHA256SUMS` under `docs/qa/experiments/<run-id>/` and registered the folder in `docs/qa/experiments/README.md` & `docs/evaluations.md`.
- [ ] `N ≥ 3` repeats executed for formal `M2` runs with `±SE` and `unstableItems` reported (never single-shot `seed=42`).
- [ ] Deterministic `entity-check.js` ran on every translated sample.
- [ ] **Zero secrets / PII**: scrubbed all API keys, JWTs, personal/container paths (`/Users/...`), and private user text.
- [ ] **Zero free-credit spend**: verified `freeCreditSpendUsd === 0` (no `grant` / `bt-relay` / `bmg_`).
- [ ] Passed local verification gates:
  - [ ] `npm run bench:build`
  - [ ] `npm run bench:site-data` (confirms `bm-bench-china.json` compliance gate is green)
  - [ ] `npm run bench:validate`
  - [ ] `npm run boundary`
  - [ ] `npm test`
