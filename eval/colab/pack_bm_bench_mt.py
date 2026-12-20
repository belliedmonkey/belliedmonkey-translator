#!/usr/bin/env python3
"""Pack frozen BM-Bench M2 (972) + M2b Real-SA (128) translations for $0 Colab MetricX-24-QE scoring (BEL-411).

Reads:
  - eval/bench/datasets/model-mt-public-v1.json (36 frozen Track-P items)
  - .local/bm-bench-m2-cache/translations/<model>/<item>__r<rep>.json (972 records)
  - .local/bm-bench-m2-cache/human-audit-key.json + docs/qa/experiments/.../human-audit.csv (40 human-confirmed anchors)
  - eval/bench/datasets/p-correct-nonfleurs-v2.json + bench/results/models/model-mt-nonfleurs-v2.json (128 real-SA records)

Writes (under output dir, default <mainRepo>/.local/bel411-colab-work/):
  - metricx_unique_inputs.jsonl  (deduplicated {"pair_id", "source", "hypothesis", "reference": ""} for fast Colab GPU scoring)
  - manifest_records.json        (full 1,100 record index + 40 human audit mappings + judge/entity verdicts)
"""

from __future__ import annotations

import argparse
import csv
import hashlib
import json
import pathlib
from typing import Any


def resolve_repo_roots() -> tuple[pathlib.Path, pathlib.Path]:
    """Return (worktree_root, main_repo_root_with_local_cache)."""
    wt_root = pathlib.Path(__file__).resolve().parents[2]
    if (wt_root / ".local" / "bm-bench-m2-cache" / "human-audit-key.json").exists():
        return wt_root, wt_root
    parts = wt_root.parts
    for sub in (".local", ".agents"):
        if sub in parts and "worktrees" in parts:
            idx = parts.index(sub)
            main_root = pathlib.Path(*parts[:idx])
            if (main_root / ".local" / "bm-bench-m2-cache" / "human-audit-key.json").exists():
                return wt_root, main_root
    return wt_root, wt_root


def pair_key(source: str, hypothesis: str) -> str:
    h = hashlib.sha256(f"{source}\x00{hypothesis}".encode("utf-8")).hexdigest()
    return h[:20]


def load_human_audit(exp_dir: pathlib.Path, cache_dir: pathlib.Path) -> dict[tuple[str, str, int], dict[str, Any]]:
    csv_path = exp_dir / "human-audit.csv"
    key_path = cache_dir / "human-audit-key.json"
    if not csv_path.exists() or not key_path.exists():
        return {}
    keys = {k["auditId"]: k for k in json.loads(key_path.read_text(encoding="utf-8"))}
    by_tuple: dict[tuple[str, str, int], dict[str, Any]] = {}
    with csv_path.open("r", encoding="utf-8", newline="") as f:
        for row in csv.DictReader(f):
            aid = row["audit_id"]
            k = keys.get(aid)
            if not k:
                continue
            by_tuple[(k["modelId"], k["itemId"], int(k["rep"]))] = {
                "auditId": aid,
                "humanPass": int(row["human_pass"]) == 1,
                "defectDims": [d for d in row.get("defect_dims", "").split(";") if d],
            }
    return by_tuple


def load_judge_pass(cache_dir: pathlib.Path, judge_name: str, item_id: str, cand_sha: str) -> bool | None:
    if not cand_sha:
        return None
    p = cache_dir / "judges" / judge_name / f"{item_id}__{cand_sha[:16]}.json"
    if not p.exists():
        return None
    d = json.loads(p.read_text(encoding="utf-8"))
    dims = d.get("verdict", {}).get("dimensions", {})
    if not dims:
        return None
    return all(bool(v.get("pass")) for v in dims.values())


def pack(out_dir: pathlib.Path) -> dict[str, Any]:
    wt_root, main_root = resolve_repo_roots()
    cache_dir = main_root / ".local" / "bm-bench-m2-cache"
    exp_dir = wt_root / "docs" / "qa" / "experiments" / "bm-bench-m2-mt-pareto-20261216"

    m2_ds = json.loads((wt_root / "eval" / "bench" / "datasets" / "model-mt-public-v1.json").read_text(encoding="utf-8"))
    m2_items = {it["id"]: it for it in m2_ds["items"]}
    human_map = load_human_audit(exp_dir, cache_dir)

    unique_pairs: dict[str, dict[str, str]] = {}
    records: list[dict[str, Any]] = []

    # 1. Pack M2 (972 frozen translations across 9 models)
    tr_root = cache_dir / "translations"
    m2_count = 0
    if tr_root.exists():
        for model_dir in sorted(p for p in tr_root.iterdir() if p.is_dir()):
            for jf in sorted(model_dir.glob("*.json")):
                rec = json.loads(jf.read_text(encoding="utf-8"))
                item_id = rec["itemId"]
                item = m2_items.get(item_id)
                if not item:
                    continue
                src = item["authoritativeSource"]
                hyp = (rec.get("translation") or "").strip()
                rep = int(rec.get("rep", 1))
                model_id = rec["modelId"]
                cand_sha = rec.get("candidateSha256") or ""

                pk = pair_key(src, hyp) if hyp else None
                if pk and pk not in unique_pairs:
                    unique_pairs[pk] = {
                        "pair_id": pk,
                        "source": src,
                        "hypothesis": hyp,
                        "reference": "",
                    }

                ja = load_judge_pass(cache_dir, "judge-a", item_id, cand_sha)
                jb = load_judge_pass(cache_dir, "judge-b", item_id, cand_sha)
                dual_pass = (ja and jb) if (ja is not None and jb is not None) else None
                ent_status = (rec.get("entityCheck") or {}).get("status")
                human = human_map.get((model_id, item_id, rep))

                records.append({
                    "suite": "M2",
                    "modelId": model_id,
                    "itemId": item_id,
                    "rep": rep,
                    "contract": rec.get("contract") or item["contract"],
                    "direction": rec.get("direction") or item["direction"],
                    "formatOk": bool(rec.get("formatOk")),
                    "emptyTranslation": not bool(hyp),
                    "pairId": pk,
                    "judgeAPass": ja,
                    "judgeBPass": jb,
                    "dualJudgePass": dual_pass,
                    "entityFail": ent_status == "fail",
                    "humanAudit": human,
                })
                m2_count += 1

    # 2. Pack M2b Real-SA v2 (128 frozen translations across 4 models)
    nf_ds = json.loads((wt_root / "eval" / "bench" / "datasets" / "p-correct-nonfleurs-v2.json").read_text(encoding="utf-8"))
    nf_items = {it["id"]: it for it in nf_ds["items"]}
    nf_res = json.loads((wt_root / "bench" / "results" / "models" / "model-mt-nonfleurs-v2.json").read_text(encoding="utf-8"))
    m2b_count = 0
    for model_entry in nf_res.get("models", []):
        model_id = model_entry["id"]
        for it_entry in model_entry.get("items", []):
            item_id = it_entry["itemId"]
            ds_item = nf_items.get(item_id)
            if not ds_item:
                continue
            src = ds_item["authoritativeSource"]
            for rep_entry in it_entry.get("reps", []):
                hyp = (rep_entry.get("translation") or "").strip()
                pk = pair_key(src, hyp) if hyp else None
                if pk and pk not in unique_pairs:
                    unique_pairs[pk] = {
                        "pair_id": pk,
                        "source": src,
                        "hypothesis": hyp,
                        "reference": "",
                    }
                records.append({
                    "suite": "M2b_realSA_v2",
                    "modelId": model_id,
                    "itemId": item_id,
                    "rep": int(rep_entry.get("rep", 1)),
                    "contract": "P_CORRECT",
                    "direction": it_entry.get("direction") or ds_item["direction"],
                    "formatOk": bool(rep_entry.get("formatOk")),
                    "emptyTranslation": not bool(hyp),
                    "pairId": pk,
                    "judgeAPass": None,
                    "judgeBPass": None,
                    "dualJudgePass": bool(rep_entry.get("pass")),
                    "entityFail": rep_entry.get("entityStatus") == "fail",
                    "humanAudit": None,
                })
                m2b_count += 1

    out_dir.mkdir(parents=True, exist_ok=True)
    jsonl_path = out_dir / "metricx_unique_inputs.jsonl"
    with jsonl_path.open("w", encoding="utf-8") as f:
        for row in unique_pairs.values():
            f.write(json.dumps(row, ensure_ascii=False) + "\n")

    manifest = {
        "schema": "belliedmonkey.bel411-metricx-pack.v1",
        "counts": {
            "m2Records": m2_count,
            "m2bRecords": m2b_count,
            "totalRecords": len(records),
            "uniqueNonEmptyPairs": len(unique_pairs),
            "humanAnchoredRecords": sum(1 for r in records if r["humanAudit"] is not None),
        },
        "inputJsonlSha256": hashlib.sha256(jsonl_path.read_bytes()).hexdigest(),
        "records": records,
    }
    manifest_path = out_dir / "manifest_records.json"
    manifest_path.write_text(json.dumps(manifest, indent=2, ensure_ascii=False), encoding="utf-8")
    return manifest["counts"]


def main() -> None:
    _, main_root = resolve_repo_roots()
    default_out = main_root / ".local" / "bel411-colab-work"
    parser = argparse.ArgumentParser(description="Pack frozen BM-Bench M2 + M2b translations for Colab MetricX-24.")
    parser.add_argument("--out-dir", type=pathlib.Path, default=default_out)
    args = parser.parse_args()
    counts = pack(args.out_dir)
    print(json.dumps({"outDir": str(args.out_dir), "counts": counts}, indent=2))


if __name__ == "__main__":
    main()
