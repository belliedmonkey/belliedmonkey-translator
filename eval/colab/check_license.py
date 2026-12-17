#!/usr/bin/env python3
"""Pre-flight license, ToS, and compliance gate for Colab training/eval manifests (BEL-411).

Validates a JSON manifest declaring base weights, datasets, reward models, and target usage:
  - target="commercial_shippable": blocks NC/Research-Only/Unknown weights & datasets,
    blocks closed-API distillation (Gemini/OpenAI/Claude ToS), blocks user private data,
    and checks China flavor brand/host hygiene when china_compatible=true.
  - target="research_eval_only": still blocks closed-API distillation for training and
    user private data, while allowing NC/SA corpora for read-only benchmarking.
"""

from __future__ import annotations

import argparse
import json
import pathlib
import sys
from typing import Any

POLICY_PATH = pathlib.Path(__file__).with_name("license-policy.json")


def load_policy(path: pathlib.Path = POLICY_PATH) -> dict[str, Any]:
    return json.loads(path.read_text(encoding="utf-8"))


def audit_manifest(manifest: dict[str, Any], policy: dict[str, Any] | None = None) -> list[str]:
    pol = policy or load_policy()
    errors: list[str] = []

    target = manifest.get("target")
    if target not in ("commercial_shippable", "research_eval_only"):
        errors.append(f"invalid target={target!r}; expected 'commercial_shippable' or 'research_eval_only'")

    if manifest.get("contains_user_data") is not False:
        errors.append("contains_user_data must be explicitly false (AGENTS.md Rule 4/5)")

    commercial_allowed = set(pol["commercialShippableLicenses"])
    research_allowed = commercial_allowed | set(pol["researchEvalOnlyLicenses"])
    forbidden_sources = set(pol["forbiddenForTrainingSources"])
    forbidden_commercial = set(pol["forbiddenLicensesForCommercialShippable"])

    mode = manifest.get("mode", "train")
    if mode not in ("train", "eval"):
        errors.append(f"invalid mode={mode!r}; expected 'train' or 'eval'")

    for section in ("base_models", "datasets", "reward_models", "teachers"):
        entries = manifest.get(section, [])
        if not isinstance(entries, list):
            errors.append(f"section {section} must be a list")
            continue
        for idx, item in enumerate(entries):
            name = item.get("name", f"{section}[{idx}]")
            lic = item.get("license", "Unknown")
            src_type = item.get("source_type", "open_public")

            if mode == "train" and src_type in forbidden_sources:
                errors.append(
                    f"[{section}] {name}: source_type={src_type!r} is forbidden for training "
                    f"(ToS / privacy hard redline)"
                )
            if src_type == "user_private_data":
                errors.append(f"[{section}] {name}: user_private_data is strictly forbidden")

            if target == "commercial_shippable":
                if lic in forbidden_commercial or lic not in commercial_allowed:
                    errors.append(
                        f"[{section}] {name}: license={lic!r} not approved for commercial_shippable "
                        f"(allowed: {sorted(commercial_allowed)})"
                    )
            else:
                if lic not in research_allowed:
                    errors.append(
                        f"[{section}] {name}: license={lic!r} not in recognized research_eval_only set"
                    )

    if manifest.get("china_compatible") is True:
        serialized = json.dumps(manifest, ensure_ascii=False)
        for bad in pol["chinaComplianceForbiddenSubstrings"]:
            if bad.lower() in serialized.lower():
                errors.append(f"china_compatible manifest contains forbidden string {bad!r}")

    return errors


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Validate Colab training/eval manifest compliance.")
    parser.add_argument("manifest", type=pathlib.Path, help="Path to manifest JSON file")
    args = parser.parse_args(argv)

    manifest = json.loads(args.manifest.read_text(encoding="utf-8"))
    errors = audit_manifest(manifest)
    if errors:
        print(f"FAIL ({len(errors)} violation(s)) in {args.manifest}:", file=sys.stderr)
        for err in errors:
            print(f"  - {err}", file=sys.stderr)
        return 1
    print(f"PASS: {args.manifest} ({manifest.get('id', 'unnamed')} · target={manifest.get('target')})")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
