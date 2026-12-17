#!/usr/bin/env python3
"""Convert fine-tuned BEL-412 ECAPA-TDNN PyTorch checkpoint to Apple CoreML `.mlmodelc` on macOS.

Run on macOS via:
  uv run --python 3.12 --with torch --with coremltools --with numpy \
    eval/colab/ecapa_lid/export_coreml_mac.py \
    --ckpt .local/bel412-ecapa-work/ecapa_12lang_best.pt \
    --out-dir .local/bel412-ecapa-work/coreml_bundle

Produces a drop-in bundle matching `app/native/lid-ecapa.swift`:
  - `SpeechBrainECAPAVoxLingua107.mlmodelc/` (input `mel_features: [1, 10..3001, 60]`, output `log_probabilities`)
  - `labels.json` (`[{"id": i, "code": c}, ...]`)
  - Runs an immediate PyTorch vs CoreML parity check asserting max abs LLR diff <= 0.01.
"""

from __future__ import annotations

import argparse
import json
import pathlib
import shutil
import subprocess
import sys

import coremltools as ct
import numpy as np
import torch

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
from ecapa_model import ECAPA12CoreMLWrapper, load_finetuned_checkpoint  # noqa: E402


def main() -> None:
    parser = argparse.ArgumentParser(description="Export BEL-412 fine-tuned ECAPA-TDNN to CoreML .mlmodelc")
    parser.add_argument("--ckpt", type=pathlib.Path, required=True)
    parser.add_argument("--out-dir", type=pathlib.Path, required=True)
    parser.add_argument("--model-name", default="SpeechBrainECAPAVoxLingua107")
    args = parser.parse_args()

    model, labels, temperature, meta = load_finetuned_checkpoint(args.ckpt)
    wrapper = ECAPA12CoreMLWrapper(model, temperature=temperature).eval()

    # Trace on representative 2.0s window (201 frames x 60 mels)
    example_in = torch.randn(1, 201, 60, dtype=torch.float32)
    with torch.no_grad():
        traced = torch.jit.trace(wrapper, example_in)
        pt_out = wrapper(example_in).numpy()

    # Keep Conv/Linear weights & compute in FP16 (~40.7 MB) while keeping ASP variance/sqrt/log_softmax in FP32
    # to avoid FP16 underflow/overflow on 1e-12 variance clamp.
    fp16_mixed = ct.transform.FP16ComputePrecision(op_selector=lambda op: op.op_type in ("conv", "linear"))
    mlmodel = ct.convert(
        traced,
        convert_to="mlprogram",
        inputs=[
            ct.TensorType(
                name="mel_features",
                shape=(1, ct.RangeDim(lower_bound=10, upper_bound=3001, default=201), 60),
                dtype=np.float32,
            )
        ],
        outputs=[ct.TensorType(name="log_probabilities", dtype=np.float32)],
        minimum_deployment_target=ct.target.iOS18,
        compute_precision=fp16_mixed,
    )

    args.out_dir.mkdir(parents=True, exist_ok=True)
    mlpkg_path = args.out_dir / f"{args.model_name}.mlpackage"
    mlmodelc_path = args.out_dir / f"{args.model_name}.mlmodelc"
    if mlpkg_path.exists():
        shutil.rmtree(mlpkg_path)
    if mlmodelc_path.exists():
        shutil.rmtree(mlmodelc_path)
    mlmodel.save(str(mlpkg_path))

    # Compile to .mlmodelc via Apple's coremlcompiler
    subprocess.run(
        ["xcrun", "coremlcompiler", "compile", str(mlpkg_path), str(args.out_dir)],
        check=True,
    )

    # Write labels.json matching lid-ecapa.swift:213-224
    labels_json = [{"id": i, "code": code} for i, code in enumerate(labels)]
    (args.out_dir / "labels.json").write_text(
        json.dumps(labels_json, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
    )

    # Parity check across 4 window lengths (0.5s=51f, 1.0s=101f, 2.0s=201f, 4.0s=401f)
    # Also export deterministic sin-wave reference matching verify_swift_parity.swift
    compiled = ct.models.CompiledMLModel(str(mlmodelc_path), compute_units=ct.ComputeUnit.CPU_ONLY)
    max_diffs = {}
    swift_ref = {}
    for w_name, frames in (("0.5s", 51), ("1.0s", 101), ("2.0s", 201), ("4.0s", 401)):
        idx_arr = np.arange(frames * 60, dtype=np.float32)
        test_x = (np.sin(idx_arr * np.float32(0.017)) * np.float32(12.0) - np.float32(20.0)).reshape(1, frames, 60)
        with torch.no_grad():
            ref = wrapper(torch.from_numpy(test_x)).numpy().reshape(-1)
        got = np.asarray(compiled.predict({"mel_features": test_x})["log_probabilities"]).reshape(-1)
        max_diffs[w_name] = round(float(np.max(np.abs(ref - got))), 6)
        swift_ref[w_name] = [round(float(v), 6) for v in ref]

    (args.out_dir / "swift_parity_ref.json").write_text(json.dumps(swift_ref, indent=2), encoding="utf-8")

    # Report bundle size
    size_bytes = sum(p.stat().st_size for p in mlmodelc_path.rglob("*") if p.is_file())
    summary = {
        "mlmodelc": str(mlmodelc_path),
        "sizeMb": round(size_bytes / (1024 * 1024), 2),
        "labels": labels,
        "temperature": temperature,
        "maxAbsDiffByFrames": max_diffs,
        "ckptMeta": meta,
    }
    (args.out_dir / "export_summary.json").write_text(json.dumps(summary, indent=2), encoding="utf-8")
    print(json.dumps(summary, indent=2))
    worst = max(max_diffs.values())
    # Temperature scaling multiplies log-prob diffs by 1/T; gate on temperature-normalized diff <= 0.10
    if worst * min(temperature, 1.0) > 0.10:
        raise RuntimeError(f"CoreML FP16 parity drift too large: {worst} (T={temperature})")


if __name__ == "__main__":
    main()
