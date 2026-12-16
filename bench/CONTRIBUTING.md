# Contributing a Model Benchmark to BM-Bench

> **Measure everything we ship — and publish everything we reject.**
> Both positive results and negative findings (broken params, 404 retirements, thinking-token starvation, regressions) are first-class contributions to BelliedMonkey Translator's public ledger.

---

## 1. 3-Minute Local Reproduction (`$0.00`, Offline)

Zero external dependencies beyond Node.js ≥ 20:

```bash
# 1. Inspect all 5 BM-Bench tracks, live probe counts & Phase 2/3 artifacts
npm run bench:status

# 2. Validate ledger schema, history baseline, SVG charts & dual-site JSON bundles
npm run bench:validate

# 3. Verify frozen Track-P datasets & offline BM-Web simulator ($0.00)
npm run bench:web -- --dry-run
npm run bench:docs -- --dry-run
npm run bench:tts -- --dry-run
npm run bench:nonfleurs -- --dry-run

# 4. Compare version ledgers with 2×SE statistical significance gating
npm run bench:diff -- --from v1.23.6 --to v1.23.6 --format md

# 5. Run BM-Bench regression & integrity unit tests
node test/bm-bench.test.js
node test/bm-bench-phase2.test.js
node test/bm-bench-phase3.test.js
```

---

## 2. 48-Hour Day-1 New Model Fast-Track (`npm run bench:model`)

When a new LLM launches, test it against BelliedMonkey's **exact production prompt contracts** (`P_PAGE`, `P_CORRECT`, `P_SEG_PROMPT`), **exact request shaping** (`build/model-params.config.js` + `extension/content/wire-format.js`), and **frozen Track-P corpora** in two steps:

### Step A — Offline Dry-Run Plan (`$0.00`, Required First)

```bash
# Built-in provider (inferred automatically or via --provider)
npm run bench:model -- --candidate deepseek-v4-flash --dry-run
npm run bench:model -- --candidate google/gemini-3.7-flash --provider openrouter --dry-run

# Custom OpenAI-compatible or Anthropic-compatible endpoint
npm run bench:model -- --candidate my-model-v1 \
  --provider custom_chat \
  --endpoint https://api.example.com/v1/chat/completions \
  --budget-usd 0.50 --dry-run
```

Verify the dry-run output prints:
- Resolved endpoint URL (zero URL concatenation) & wire format (`chat-compat` / `messages-compat` / `translate-compat`),
- Matched `build/model-params.config.js` rule (or `minimal-set` fallback for unknown hosts),
- Exact call counts (`M1` thinking-tax probe + `M2` 36 items × `N=3` + `M2b` 12 non-FLEURS items × `N=2` + `entity-check.js` + dual blind judges),
- Estimated token & USD spend within `--budget-usd`.

### Step B — Live BYOK Run (Explicit `--live` Opt-In Only)

```bash
# Export your OWN provider API key in the shell (never commit or pass via CLI flags)
export BM_CANDIDATE_API_KEY="your-own-provider-key"
export OPENROUTER_API_KEY="your-own-openrouter-key-for-dual-judges"   # optional for judge pass

npm run bench:model -- --candidate <model-slug> \
  --provider <provider-id> \
  --live \
  --api-key-env BM_CANDIDATE_API_KEY \
  --budget-usd 0.50 \
  --out docs/qa/experiments/candidate-<slug>-YYYYMMDD
```

For endpoint-parameter / thinking-token discovery (before adding a row to `build/model-params.config.js`), also run `node scripts/perf-probe.js` following `.claude/skills/perf-tune/SKILL.md`.

---

## 3. Hard Acceptance Rules (PR Gate Checklist)

Every community model benchmark PR **must** satisfy all seven non-negotiable rules before merge:

1. **Reproducible Archive (`MANIFEST.json` + `SHA256SUMS`)**:
   - Archive raw run summary (`result.json`), `REPORT.md`, `MANIFEST.json`, and `SHA256SUMS` (standard `sha256sum` format) under `docs/qa/experiments/<run-id>/` and register it in `docs/qa/experiments/README.md` + `docs/evaluations.md` (checked by `test/evaluations-index.test.js`).
2. **`N ≥ 3` Repeated Sampling with `±SE` (`repro-aggregate.js`)**:
   - Live LLM endpoints accept `seed=42` with HTTP 200 yet silently ignore it (`SE = ±3.4pp` at `N=1`, proven in `e2e-b2c-noise`). Formal `M2` comparisons **must** run `N ≥ 3` repeats per item and report `mean ± SE`, `95% CI`, and `unstableItems`.
3. **Deterministic `entity-check.js` on Every Sample**:
   - Dual LLM judges still miss proper nouns and numbers (`e2e-b1c`). Every translated output must pass through `docs/qa/checks/entity-check.js` (`$0`) with `entityFailRate` and `williamIFidelity` reported explicitly.
4. **Zero API Keys, Tokens, Private Paths, or PII**:
   - Never commit API keys (`sk-…`, `AIza…`, JWTs), local machine or private container paths (`/Users/…`, home directories), personal emails, or raw private user data. Verify with `npm run bench:validate` and `npm run boundary`.
5. **Zero Free-Credit Relay (`$0.00` Free-Credit Rule)**:
   - Never run benchmarks through BelliedMonkey's hosted `grant` / `bt-relay` / `bmg_` tokens. All runners hard-block `bmg_` and `grant` credentials; `freeCreditSpendUsd` must equal `0`.
6. **Honest Provenance & No Blended Composite Score**:
   - Label `provenance` accurately (`third-party` for external community submissions, `self-measured` for maintainer runs, `vendor-reported` for vendor-submitted runs).
   - Keep `compositeScore === null` — never collapse latency, webpage accuracy, noisy-ASR repair, and streaming JSON compliance into one number.
   - Explicitly declare `semanticHumanReview` (`0` unless human-audited) and `mosHumanReview` (`0` for TTS unless MOS-audited) plus concrete limitations.
7. **Region & Compliance Separation**:
   - Never leak global-only providers (`ChatGPT` / `OpenAI` / `Claude` / `Anthropic` / `Google` / `Gemini` / `OpenRouter`) into China-flavor bundles or `bench/results/site/bm-bench-china.json`. Run `npm run bench:site-data && npm run bench:validate` after any ledger update.

---

## 4. Quarterly Human Audit Protocol

Automated dual judges (`openai/gpt-4.1-mini` + `qwen/qwen3-235b-a22b-2507`, `unified-v1` prompt SHA `2fa67bbe`) are calibrated against human review, not treated as ground truth:

- **Cadence**: Once per quarter (or whenever a new model shifts a shipped default recommendation), maintainers export a blinded 40-item stratified sample (`human-audit-worksheet.md` + `human-audit.csv`, with model identities scrubbed — verified by `test/bm-bench.test.js`).
- **Provenance Grades**:
  - `human-independent`: human reviewers grade blind before seeing any model/judge labels.
  - `draft-derived-human-approved`: blinded draft adjudicated and signed off by the human owner with documented overrides (e.g., `AUD-26` glossary override on M2 v1, `36/40 = 90.0%` dual-judge agreement, `14/16 = 87.5%` combined defect recall with `entity-check.js`).
- **Reconciliation**: Use `eval/bench/runners/reconcile-audit.js` to compute exact agreement, defect TPR, and false-fail rate, and update `semanticHumanReview` and `humanCalibration` in the corresponding ledger.

---

## 中文简要指南（社区模型实测 PR 规范）

无论你测出的新模型「更快更准」还是「存在思考 token 饿死 / 400 参数拒收 / 404 下架」，都欢迎提交到 BM-Bench 公开台账。

### 3 分钟本机零费用复现
```bash
npm run bench:status          # 查看五赛道状态、探针数与 Phase 2/3 产物
npm run bench:validate        # 校验 Schema、历史基线、SVG 图表与双站数据（含中国合规门）
npm run bench:diff            # 版本间对比（带 |delta| > 2×SE 显著性门控）
npm run bench:model -- --candidate deepseek-v4-flash --dry-run   # 新模型 0 费用排期预演
```

### 提交新模型实测 PR 的 7 条硬门槛
1. **完整可复现归档**：`docs/qa/experiments/<run-id>/` 下须含 `REPORT.md`、`result.json`、`MANIFEST.json` 与 `SHA256SUMS`，并在 `docs/qa/experiments/README.md` 与 `docs/evaluations.md` 登记。
2. **`N ≥ 3` 重复采样与 `±SE`**：现网 API 静默无视 `seed=42`（单次噪声 `±3.4pp`），正式 `M2` 跑分须 `N ≥ 3` 并汇报 `mean ± SE` 与 `unstableItems`。
3. **逐条运行确定性 `entity-check.js`**：零成本兜底双盲评委的专名/数字盲区，必须如实汇报 `entityFailRate`。
4. **零密钥 / 零隐私路径**：严禁出现任何 API Key、JWT、本机私有路径（`/Users/...` 或私有容器目录）或个人邮箱，提交前必跑 `npm run bench:validate && npm run boundary`。
5. **严禁使用免费额度中继**：`freeCreditSpendUsd` 必须严格为 `0`（脚本已硬拦截 `grant` / `bt-relay` / `bmg_`）。
6. **诚实口径、绝不混拼总分**：如实标注 `provenance`（社区提交写 `third-party`）、`costUsd`、`semanticHumanReview`（未人工盲审写 `0`）、`limitations`，保持 `compositeScore === null`。
7. **双站合规隔离**：涉及更新结果台账或推荐表后，运行 `npm run bench:build && npm run bench:site-data && npm run bench:validate`，确保中国站数据包 `bench/results/site/bm-bench-china.json` 零海外禁词泄漏。

提交 PR 时请使用模板 [`.github/PULL_REQUEST_TEMPLATE/model-benchmark.md`](../.github/PULL_REQUEST_TEMPLATE/model-benchmark.md)。
