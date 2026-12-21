#!/usr/bin/env python3
"""Fetch MODEL_CARD verbatim for 6 EU Piper candidates + inspect Paradee-8M-v1.2 HF repo.

Strictly inspects MODEL_CARD and dataset lineage BEFORE downloading any Piper ONNX weights.
Rejects any voice referencing lessac, Blizzard, NC, RUSLAN, or non-commercial/unknown corpora.
"""

from __future__ import annotations

import json
import pathlib
import re
from huggingface_hub import HfApi, hf_hub_download

REPO_ROOT = pathlib.Path(__file__).resolve().parents[3]
OUT_DIR = REPO_ROOT / ".local/w3t6-work/piper_audit"

CANDIDATES = [
    ("de", "de_DE-thorsten-medium", "de/de_DE/thorsten/medium"),
    ("fr", "fr_FR-mls-medium", "fr/fr_FR/mls/medium"),
    ("es", "es_ES-davefx-medium", "es/es_ES/davefx/medium"),
    ("it", "it_IT-paola-medium", "it/it_IT/paola/medium"),
    ("pt", "pt_BR-faber-medium", "pt/pt_BR/faber/medium"),
    ("ru", "ru_RU-dmitri-medium", "ru/ru_RU/dmitri/medium"),
]

# Also check clean alternatives in rhasspy/piper-voices just in case any of the 6 fails audit
BACKUP_CANDIDATES = [
    ("de", "de_DE-eva_k-x_low", "de/de_DE/eva_k/x_low"),
    ("fr", "fr_FR-siwis-medium", "fr/fr_FR/siwis/medium"),
    ("fr", "fr_FR-upmc-medium", "fr/fr_FR/upmc/medium"),
    ("es", "es_ES-mls_10246-low", "es/es_ES/mls_10246/low"),
    ("es", "es_ES-mls_9972-low", "es/es_ES/mls_9972/low"),
    ("it", "it_IT-riccardo-x_low", "it/it_IT/riccardo/x_low"),
    ("pt", "pt_BR-cadu-medium", "pt/pt_BR/cadu/medium"),
    ("ru", "ru_RU-irina-medium", "ru/ru_RU/irina/medium"),
    ("ru", "ru_RU-denis-medium", "ru/ru_RU/denis/medium"),
]

REJECT_PATTERNS = [
    (re.compile(r"\blessac\b", re.I), "lessac (Blizzard 2013 NC / research-only lineage)"),
    (re.compile(r"\bblizzard\b", re.I), "Blizzard Challenge NC license"),
    (re.compile(r"\bcc[- ]?by[- ]?nc\b|non[- ]?commercial", re.I), "Non-Commercial (NC) license"),
    (re.compile(r"\bruslan\b", re.I), "RUSLAN corpus (unclear / NC / restricted lineage)"),
    (re.compile(r"\bm[- ]?ailabs\b", re.I), "M-AILABS (contains mixed/ambiguous LibriVox/external readings; verify)"),
]


def main() -> int:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    api = HfApi()

    print("=== 1. Inspecting sahilmahendrakar/Paradee-8M-v1.2 ===")
    try:
        info = api.model_info("sahilmahendrakar/Paradee-8M-v1.2")
        print("Paradee-8M-v1.2 cardData:", info.card_data)
        files = api.list_repo_files("sahilmahendrakar/Paradee-8M-v1.2")
        print("Paradee-8M-v1.2 files:", files)
        (OUT_DIR / "paradee_repo_info.json").write_text(
            json.dumps({"files": files, "tags": info.tags}, indent=2), encoding="utf-8"
        )
    except Exception as exc:
        print("ERROR inspecting Paradee-8M-v1.2:", exc)

    print("\n=== 2. Auditing 6 Required Piper EU Candidates (MODEL_CARD verbatim) ===")
    report = {"primary": [], "backups": []}
    for group_name, lst in [("primary", CANDIDATES), ("backups", BACKUP_CANDIDATES)]:
        for lang, name, prefix in lst:
            card_path = f"{prefix}/MODEL_CARD"
            rec = {"lang": lang, "name": name, "prefix": prefix, "card_path": card_path}
            try:
                local_card = hf_hub_download(
                    repo_id="rhasspy/piper-voices",
                    filename=card_path,
                    local_dir=str(OUT_DIR / "cards"),
                )
                txt = pathlib.Path(local_card).read_text(encoding="utf-8", errors="replace")
                rec["model_card"] = txt
                hits = []
                for pat, reason in REJECT_PATTERNS:
                    if pat.search(txt):
                        hits.append(reason)
                rec["flags"] = hits
                if group_name == "primary":
                    print(f"\n--- [{lang}] {name} ---")
                    print(txt.strip())
                    print("FLAGS:", hits if hits else "NONE (manual review still required)")
            except Exception as exc:
                rec["error"] = str(exc)
                if group_name == "primary":
                    print(f"\n--- [{lang}] {name} ERROR: {exc} ---")
            report[group_name].append(rec)

    out_json = OUT_DIR / "piper_model_cards.json"
    out_json.write_text(json.dumps(report, indent=2, ensure_ascii=False), encoding="utf-8")
    print(f"\nSaved full audit to {out_json}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
