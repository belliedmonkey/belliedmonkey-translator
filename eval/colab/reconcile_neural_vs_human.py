#!/usr/bin/env python3
"""Reconcile Colab MetricX-24-QE neural scores against BM-Bench M2 40-item human audit & 1,100 frozen runs (BEL-411).

Pure Python stdlib (zero external deps). Computes:
  1. Human-anchor calibration (n=40 blind confirmed):
       - Point-biserial Pearson r & Spearman rho between MetricX-24-QE error score and human_fail
       - ROC-AUC for defect detection (higher MetricX error => human FAIL)
       - Best-agreement & high-recall threshold sweep (Agreement, Defect TPR, FPR)
       - Combined MetricX-24-QE OR `$0` entity-check.js Defect Recall vs Dual LLM Judges (90.0% / 87.5%)
  2. Full 9-model BM-Bench M2 (972 calls) & 4-model M2b Real-SA (128 calls) neural leaderboard
     with per-contract breakdown (P_PAGE / P_CORRECT / P_SEG_PROMPT) and model-level rank correlation
     against existing Dual LLM Judge pass rates.
"""

from __future__ import annotations

import argparse
import json
import math
import pathlib
from collections import defaultdict
from typing import Any


def mean_se(values: list[float]) -> tuple[float, float]:
    n = len(values)
    if n == 0:
        return 0.0, 0.0
    m = sum(values) / n
    if n == 1:
        return m, 0.0
    var = sum((x - m) ** 2 for x in values) / (n - 1)
    return m, math.sqrt(var / n)


def ranks(xs: list[float]) -> list[float]:
    order = sorted(range(len(xs)), key=lambda i: xs[i])
    out = [0.0] * len(xs)
    i = 0
    while i < len(order):
        j = i
        while j + 1 < len(order) and xs[order[j + 1]] == xs[order[i]]:
            j += 1
        avg_r = (i + j) / 2.0 + 1.0
        for k in range(i, j + 1):
            out[order[k]] = avg_r
        i = j + 1
    return out


def pearson(xs: list[float], ys: list[float]) -> float:
    n = len(xs)
    if n < 2:
        return 0.0
    mx, my = sum(xs) / n, sum(ys) / n
    num = sum((x - mx) * (y - my) for x, y in zip(xs, ys))
    dx = math.sqrt(sum((x - mx) ** 2 for x in xs))
    dy = math.sqrt(sum((y - my) ** 2 for y in ys))
    if dx == 0 or dy == 0:
        return 0.0
    return num / (dx * dy)


def spearman(xs: list[float], ys: list[float]) -> float:
    return pearson(ranks(xs), ranks(ys))


def roc_auc(scores: list[float], labels_pos: list[int]) -> float:
    """ROC-AUC where higher score predicts positive class (label=1 => human FAIL)."""
    pos = [s for s, y in zip(scores, labels_pos) if y == 1]
    neg = [s for s, y in zip(scores, labels_pos) if y == 0]
    if not pos or not neg:
        return 0.0
    wins = 0.0
    for p in pos:
        for n in neg:
            if p > n:
                wins += 1.0
            elif p == n:
                wins += 0.5
    return wins / (len(pos) * len(neg))


def calibrate_on_human(records: list[dict[str, Any]], score_map: dict[str, float]) -> dict[str, Any]:
    human_rows = []
    for r in records:
        ha = r.get("humanAudit")
        if not ha:
            continue
        # Empty translations are maximum error (25.0 on MetricX 0..25 scale)
        sc = 25.0 if r["emptyTranslation"] else score_map.get(r["pairId"])
        if sc is None:
            continue
        human_rows.append({
            "auditId": ha["auditId"],
            "modelId": r["modelId"],
            "contract": r["contract"],
            "humanFail": 0 if ha["humanPass"] else 1,
            "dualJudgeFail": 0 if r["dualJudgePass"] else 1,
            "entityFail": 1 if r["entityFail"] else 0,
            "score": float(sc),
        })

    scores = [x["score"] for x in human_rows]
    y_fail = [x["humanFail"] for x in human_rows]
    auc = roc_auc(scores, y_fail)
    r_val = pearson(scores, [float(y) for y in y_fail])
    rho_val = spearman(scores, [float(y) for y in y_fail])

    # Sweep thresholds on MetricX error score (pred_fail iff score >= thr)
    candidates = sorted(set(scores))
    best_agree = None
    best_or_entity = None
    n = len(human_rows)
    n_pos = sum(y_fail)
    n_neg = n - n_pos

    for thr in candidates + [max(candidates, default=0.0) + 0.01]:
        tp = sum(1 for x in human_rows if x["humanFail"] == 1 and x["score"] >= thr)
        fp = sum(1 for x in human_rows if x["humanFail"] == 0 and x["score"] >= thr)
        agree = (tp + (n_neg - fp)) / max(n, 1)
        tpr = tp / max(n_pos, 1)
        fpr = fp / max(n_neg, 1)
        cand_obj = {
            "threshold": round(thr, 4),
            "agreement": round(agree, 4),
            "agreementCount": f"{tp + (n_neg - fp)}/{n}",
            "defectTpr": round(tpr, 4),
            "defectTprCount": f"{tp}/{n_pos}",
            "fpr": round(fpr, 4),
            "fprCount": f"{fp}/{n_neg}",
        }
        if best_agree is None or (cand_obj["agreement"], cand_obj["defectTpr"]) > (
            best_agree["agreement"],
            best_agree["defectTpr"],
        ):
            best_agree = cand_obj

        tp_e = sum(1 for x in human_rows if x["humanFail"] == 1 and (x["score"] >= thr or x["entityFail"] == 1))
        fp_e = sum(1 for x in human_rows if x["humanFail"] == 0 and (x["score"] >= thr or x["entityFail"] == 1))
        agree_e = (tp_e + (n_neg - fp_e)) / max(n, 1)
        tpr_e = tp_e / max(n_pos, 1)
        fpr_e = fp_e / max(n_neg, 1)
        comb_obj = {
            "threshold": round(thr, 4),
            "agreement": round(agree_e, 4),
            "agreementCount": f"{tp_e + (n_neg - fp_e)}/{n}",
            "defectTpr": round(tpr_e, 4),
            "defectTprCount": f"{tp_e}/{n_pos}",
            "fpr": round(fpr_e, 4),
            "fprCount": f"{fp_e}/{n_neg}",
        }
        if best_or_entity is None or (comb_obj["agreement"], comb_obj["defectTpr"]) > (
            best_or_entity["agreement"],
            best_or_entity["defectTpr"],
        ):
            best_or_entity = comb_obj

    pass_scores = [x["score"] for x in human_rows if x["humanFail"] == 0]
    fail_scores = [x["score"] for x in human_rows if x["humanFail"] == 1]

    return {
        "n": n,
        "humanPassCount": n_neg,
        "humanFailCount": n_pos,
        "meanErrorOnHumanPass": round(mean_se(pass_scores)[0], 4),
        "meanErrorOnHumanFail": round(mean_se(fail_scores)[0], 4),
        "rocAuc": round(auc, 4),
        "pearsonR": round(r_val, 4),
        "spearmanRho": round(rho_val, 4),
        "bestThresholdOnly": best_agree,
        "bestThresholdOrEntityCheck": best_or_entity,
    }


def summarize_suite(records: list[dict[str, Any]], suite: str, score_map: dict[str, float]) -> dict[str, Any]:
    by_model: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for r in records:
        if r["suite"] == suite:
            by_model[r["modelId"]].append(r)

    rows = []
    for model_id, recs in sorted(by_model.items()):
        all_scores: list[float] = []
        by_contract: dict[str, list[float]] = defaultdict(list)
        judge_passes: list[float] = []
        for r in recs:
            sc = 25.0 if r["emptyTranslation"] else score_map.get(r["pairId"])
            if sc is None:
                continue
            all_scores.append(float(sc))
            by_contract[r["contract"]].append(float(sc))
            if r["emptyTranslation"] or not r["formatOk"]:
                judge_passes.append(0.0)
            elif r["dualJudgePass"] is not None:
                judge_passes.append(1.0 if r["dualJudgePass"] else 0.0)
        m, se = mean_se(all_scores)
        j_rate = (sum(judge_passes) / len(judge_passes)) if judge_passes else None
        rows.append({
            "modelId": model_id,
            "n": len(all_scores),
            "meanMetricXError": round(m, 4),
            "se": round(se, 4),
            "dualJudgePassRate": round(j_rate, 4) if j_rate is not None else None,
            "byContractMean": {c: round(mean_se(vs)[0], 4) for c, vs in sorted(by_contract.items())},
        })

    rows.sort(key=lambda x: x["meanMetricXError"])
    # Rank correlation between -meanMetricXError (higher=better) and dualJudgePassRate
    valid = [x for x in rows if x["dualJudgePassRate"] is not None]
    model_spearman = (
        round(spearman([-x["meanMetricXError"] for x in valid], [x["dualJudgePassRate"] for x in valid]), 4)
        if len(valid) >= 3
        else None
    )
    return {"suite": suite, "modelLevelSpearmanVsDualJudge": model_spearman, "models": rows}


def render_markdown(report: dict[str, Any]) -> str:
    lines = [
        "# BEL-411 · BM-Bench `$0` Neural Evaluator Calibration Report (MetricX-24-QE)",
        "",
        f"- **GPU**: `{report['colabMeta']['gpuName']}` ({report['colabMeta']['gpuVramGb']} GB VRAM)",
        f"- **Scored Unique Pairs**: `{report['colabMeta']['pairCount']}` (expanded across `{report['packCounts']['totalRecords']}` frozen calls: `{report['packCounts']['m2Records']}` M2 + `{report['packCounts']['m2bRecords']}` M2b Real-SA)",
        f"- **Cash API Cost**: `$0.00` (Colab GPU + Apache-2.0 ungated weights; `$0.00` free-credit spend)",
        f"- **Human Anchor**: `n={report['packCounts']['humanAnchoredRecords']}` blind human-confirmed M2 verdicts (`human-audit.csv`)",
        "",
    ]
    for mkey, body in report["evaluators"].items():
        meta = report["colabMeta"]["models"].get(mkey, {})
        cal = body["humanCalibration"]
        lines.extend([
            f"## Evaluator: `{mkey}` (`{meta.get('modelId', '')}`)",
            "",
            f"- **License**: `{meta.get('license', 'Apache-2.0')}` · **Elapsed**: `{meta.get('elapsedSec')}s` (`{meta.get('pairsPerSec')} pairs/s`)",
            f"- **Scale**: MetricX-24 `0..25` error score (**lower is better**)",
            "",
            "### 1. Calibration vs. 40-Item Blind Human Audit (Compared to Dual LLM Judges `90.0%` Agree / `87.5%` w/ Entity TPR)",
            "",
            "| Metric | Value |",
            "|---|---:|",
            f"| Mean Error on Human PASS (`n={cal['humanPassCount']}`) | **{cal['meanErrorOnHumanPass']:.3f}** |",
            f"| Mean Error on Human FAIL (`n={cal['humanFailCount']}`) | **{cal['meanErrorOnHumanFail']:.3f}** |",
            f"| Defect Detection **ROC-AUC** | **{cal['rocAuc']:.4f}** |",
            f"| Spearman `rho` (Error vs Human Fail) | **{cal['spearmanRho']:.4f}** |",
            f"| Point-Biserial Pearson `r` | **{cal['pearsonR']:.4f}** |",
            f"| Best Single-Threshold Agreement (`thr={cal['bestThresholdOnly']['threshold']}`) | **{cal['bestThresholdOnly']['agreement']*100:.1f}%** ({cal['bestThresholdOnly']['agreementCount']}, TPR {cal['bestThresholdOnly']['defectTprCount']}, FPR {cal['bestThresholdOnly']['fprCount']}) |",
            f"| Best Combined (`MetricX >= {cal['bestThresholdOrEntityCheck']['threshold']}` OR `$0` `entity-check.js`) | **{cal['bestThresholdOrEntityCheck']['agreement']*100:.1f}%** ({cal['bestThresholdOrEntityCheck']['agreementCount']}, TPR {cal['bestThresholdOrEntityCheck']['defectTprCount']}, FPR {cal['bestThresholdOrEntityCheck']['fprCount']}) |",
            "",
        ])
        for skey, title in [("M2", "2. BM-Bench M2 9-Model Ranking (Lower Error = Better)"), ("M2b_realSA_v2", "3. BM-Bench M2b Real-SA 4-Model Ranking (Lower Error = Better)")]:
            s = body[skey]
            lines.extend([
                f"### {title}",
                "",
                f"- Model-level Spearman `rho` vs Dual LLM Judge: **`{s['modelLevelSpearmanVsDualJudge']}`**",
                "",
                "| Rank | Model | Mean MetricX Error (± SE) | Dual LLM Judge Pass | `P_PAGE` | `P_CORRECT` | `P_SEG_PROMPT` |",
                "|---:|---|---:|---:|---:|---:|---:|",
            ])
            for idx, r in enumerate(s["models"], 1):
                jp = f"{r['dualJudgePassRate']*100:.1f}%" if r["dualJudgePassRate"] is not None else "—"
                bc = r["byContractMean"]
                p_page = f"{bc['P_PAGE']:.3f}" if "P_PAGE" in bc else "—"
                p_corr = f"{bc['P_CORRECT']:.3f}" if "P_CORRECT" in bc else "—"
                p_seg = f"{bc['P_SEG_PROMPT']:.3f}" if "P_SEG_PROMPT" in bc else "—"
                lines.append(
                    f"| {idx} | `{r['modelId']}` | **{r['meanMetricXError']:.3f}** ± {r['se']:.3f} | {jp} | {p_page} | {p_corr} | {p_seg} |"
                )
            lines.append("")
    return "\n".join(lines)


def main() -> None:
    parser = argparse.ArgumentParser(description="Reconcile Colab MetricX-24 scores against BM-Bench human audit.")
    parser.add_argument("--manifest", type=pathlib.Path, required=True)
    parser.add_argument("--scores", type=pathlib.Path, required=True)
    parser.add_argument("--out-json", type=pathlib.Path, required=True)
    parser.add_argument("--out-md", type=pathlib.Path, required=True)
    args = parser.parse_args()

    manifest = json.loads(args.manifest.read_text(encoding="utf-8"))
    scores_payload = json.loads(args.scores.read_text(encoding="utf-8"))
    if manifest["inputJsonlSha256"] != scores_payload["inputSha256"]:
        raise ValueError("SHA256 mismatch between manifest inputJsonlSha256 and Colab scores inputSha256!")

    evaluators: dict[str, Any] = {}
    for mkey, score_map in scores_payload.get("scores", {}).items():
        evaluators[mkey] = {
            "humanCalibration": calibrate_on_human(manifest["records"], score_map),
            "M2": summarize_suite(manifest["records"], "M2", score_map),
            "M2b_realSA_v2": summarize_suite(manifest["records"], "M2b_realSA_v2", score_map),
        }

    report = {
        "schema": "belliedmonkey.bel411-neural-calibration.v1",
        "packCounts": manifest["counts"],
        "colabMeta": {
            "timestampUtc": scores_payload.get("timestampUtc"),
            "gpuName": scores_payload.get("gpuName"),
            "gpuVramGb": scores_payload.get("gpuVramGb"),
            "pairCount": scores_payload.get("pairCount"),
            "models": scores_payload.get("models", {}),
        },
        "evaluators": evaluators,
    }
    args.out_json.parent.mkdir(parents=True, exist_ok=True)
    args.out_json.write_text(json.dumps(report, indent=2, ensure_ascii=False), encoding="utf-8")
    args.out_md.parent.mkdir(parents=True, exist_ok=True)
    args.out_md.write_text(render_markdown(report), encoding="utf-8")
    print(f"Wrote {args.out_json} and {args.out_md}")


if __name__ == "__main__":
    main()
