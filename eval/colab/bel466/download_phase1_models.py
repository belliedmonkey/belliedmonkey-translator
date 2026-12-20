#!/usr/bin/env python3
"""Download Paradee-8M-v1.2 (EN, Apache-2.0) and the 6 lineage-verified commercial-clean EU Piper models."""

from __future__ import annotations

import pathlib
from huggingface_hub import hf_hub_download

REPO_ROOT = pathlib.Path(__file__).resolve().parents[3]
WORK = REPO_ROOT / ".local/w3t6-work"

PARADEE_FILES = [
    "LICENSE",
    "README.md",
    "config.json",
    "tokenizer.json",
    "onnx/paradee_int8.onnx",
]

CLEAN_PIPER_VOICES = [
    ("de", "de_DE-thorsten-medium", "de/de_DE/thorsten/medium"),
    ("fr", "fr_FR-mls-medium", "fr/fr_FR/mls/medium"),
    ("fr_siwis", "fr_FR-siwis-medium", "fr/fr_FR/siwis/medium"),
    ("es", "es_ES-davefx-medium", "es/es_ES/davefx/medium"),
    ("it", "it_IT-paola-medium", "it/it_IT/paola/medium"),
    ("pt", "pt_BR-faber-medium", "pt/pt_BR/faber/medium"),
    ("ru", "ru_RU-dmitri-medium", "ru/ru_RU/dmitri/medium"),
]


def main() -> int:
    paradee_dir = WORK / "paradee_en"
    paradee_dir.mkdir(parents=True, exist_ok=True)
    print("=== Downloading sahilmahendrakar/Paradee-8M-v1.2 ===")
    for fn in PARADEE_FILES:
        p = hf_hub_download("sahilmahendrakar/Paradee-8M-v1.2", filename=fn, local_dir=str(paradee_dir))
        print(f"  {fn:30s} {pathlib.Path(p).stat().st_size / 1048576:.2f} MiB")

    piper_dir = WORK / "piper_eu"
    piper_dir.mkdir(parents=True, exist_ok=True)
    print("\n=== Downloading 6 verified clean Piper EU models ===")
    for lang, name, prefix in CLEAN_PIPER_VOICES:
        out_sub = piper_dir / name
        out_sub.mkdir(parents=True, exist_ok=True)
        for ext in [".onnx", ".onnx.json", ""]:
            if ext == "":
                rel = f"{prefix}/MODEL_CARD"
            else:
                rel = f"{prefix}/{name}{ext}"
            p = hf_hub_download("rhasspy/piper-voices", filename=rel, local_dir=str(piper_dir / "hf_cache"))
            # Copy or symlink into flat out_sub
            src_p = pathlib.Path(p)
            dst_p = out_sub / src_p.name
            if not dst_p.exists():
                dst_p.symlink_to(src_p)
            if ext == ".onnx":
                print(f"  [{lang}] {name:24s} FP32={src_p.stat().st_size / 1048576:.2f} MiB")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
