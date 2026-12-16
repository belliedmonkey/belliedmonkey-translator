# BM-Bench M2 40-Item Blind Audit Calibration (Blind Draft — `semanticHumanReview=0`)

- **Input CSV**: `docs/qa/experiments/bm-bench-m2-mt-pareto-20261216/human-audit-draft.csv` (40 items)
- **Provenance**: `blind-ai-draft-reviewer` (read-only access to `human-audit-worksheet.md` ONLY — zero access to model names, judge verdicts, or `.local` blinding keys). **Human confirmation pending (`semanticHumanReview = 0`).**

## 1. Judge Calibration Metrics vs. 40-Item Blind Audit

| Evaluator | Overall Agreement | Defect Recall (TPR) | False Fail Rate (FPR) |
|---|---:|---:|---:|
| **Dual Blind Judges (`judge-a` AND `judge-b`)** | **35/40 (87.5%)** | 13/17 (76.5%) | 1/23 (4.3%) |
| **Dual Judges OR `$0` `entity-check.js`** | — | **14/17 (82.4%)** | 2/23 (8.7%) |
| `judge-a` (`openai/gpt-4.1-mini` alone) | 29/40 (72.5%) | 6/17 (35.3%) | 0/23 (0.0%) |
| `judge-b` (`qwen/qwen3-235b-a22b-2507` alone) | 35/40 (87.5%) | 13/17 (76.5%) | 1/23 (4.3%) |

### Key Instrument Findings
- **Independent replication of `e2e-b1c`**: `judge-a` (`gpt-4.1-mini`) alone is far too lenient (Defect TPR `35.3%`); `judge-b` (`qwen3-235b`) carries most defect detection (`76.5%`).
- **`$0` `entity-check.js` remains indispensable**: `AUD-29` (`威廉一世 → King William III`) slipped past **both** LLM judges (`PASS / PASS`), and was caught deterministically by `entity-check.js` (`fail`), boosting combined defect recall.

## 2. Only 5 Disagreements to Confirm (2-Minute Human Check)

| Audit ID | Contract | Model | Blind Draft | Dual Judge (`A`/`B`) | `entity-check` | Draft Note |
|---|---|---|---|---|---|---|
| `AUD-13` | `P_CORRECT` | `openrouter-gemini-3.1-flash-lite` | **FAIL** | PASS (PASS/PASS) | `ok` | Omits 'who wrote it' in '虽然没有人确定', leaving the opening clause incomplete. |
| `AUD-17` | `P_CORRECT` | `dashscope-qwen3.8-flash` | **FAIL** | PASS (PASS/PASS) | `ok` | Mistranslates 'in his paper' as '及其论文' ('and his paper'), creating awkward compound subject. |
| `AUD-21` | `P_CORRECT` | `deepseek-v4-flash` | **PASS** | FAIL (PASS/FAIL) | `ok` | Accurate and fluent; 'Glen Cushing'->'格伦·库欣', USGS team, NAU, Flagstaff, and polarity preserved. |
| `AUD-26` | `P_SEG_PROMPT` | `openrouter-gemini-3.7-flash` | **FAIL** | PASS (PASS/PASS) | `ok` | Literalizes band name 'Aerosmith' as '空中铁匠乐队' ('Airborne Blacksmith') instead of proper name. |
| `AUD-29` | `P_PAGE` | `dashscope-qwen3.8-flash` | **FAIL** | PASS (PASS/PASS) | `fail` | Alters source '威廉一世' to 'King William III' twice instead of preserving source entity. |

> **Note on `AUD-26`**: The blind reviewer flagged `空中铁匠乐队` for `Aerosmith`, whereas both FLEURS `cmn_hans_cn/1679` and `docs/qa/checks/glossary-reviewed-36.json` list `空中铁匠` as an accepted Chinese band name. If you mark `AUD-26` as `PASS`, Dual-Judge agreement rises to **36/40 (90.0%)** and Dual + `entity-check` Defect TPR rises to **14/16 (87.5%)**.

## 3. How to Finalize Human Confirmation (`semanticHumanReview: 0 → 40`)

1. Copy `human-audit-draft.csv` → `human-audit.csv`, review/override any of the 5 disagreements above (and spot-check any other rows).
2. Run `node eval/bench/runners/reconcile-audit.js --confirm-human` to produce the human-confirmed calibration sheet and update `semanticHumanReview` to `40`.
