#!/usr/bin/env python3
"""Merge a PEFT LoRA adapter into its Apache-2.0 Qwen3 base model and quantize to MLX 4-bit / 8-bit (BEL-416).

Usage:
  .local/mlx-venv/bin/python eval/colab/bel416/merge_and_quantize_mlx.py \
      --base-model Qwen/Qwen3-0.6B \
      --adapter-dir .local/bel416-work/pseg/winner_grpo_arm_b_lora \
      --out-root .local/mlx-models/pseg-qwen3-0.6b-winner \
      --bits 4 8
"""

from __future__ import annotations

import argparse
import gc
import pathlib
import shutil
import subprocess
import sys

import torch
from peft import PeftModel
from transformers import AutoModelForCausalLM, AutoTokenizer


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--base-model", required=True)
    ap.add_argument("--adapter-dir", required=True)
    ap.add_argument("--out-root", required=True)
    ap.add_argument("--bits", nargs="+", type=int, default=[4])
    ap.add_argument("--keep-merged", action="store_true")
    args = ap.parse_args()

    out_root = pathlib.Path(args.out_root)
    merged_dir = out_root.parent / f"{out_root.name}_merged_bf16"
    if merged_dir.exists():
        shutil.rmtree(merged_dir)
    merged_dir.mkdir(parents=True, exist_ok=True)

    print(f"[merge] Loading base={args.base_model} + adapter={args.adapter_dir}", flush=True)
    tok = AutoTokenizer.from_pretrained(args.base_model, trust_remote_code=True)
    base = AutoModelForCausalLM.from_pretrained(
        args.base_model,
        torch_dtype=torch.bfloat16,
        trust_remote_code=True,
    )
    model = PeftModel.from_pretrained(base, args.adapter_dir)
    merged = model.merge_and_unload()
    merged.save_pretrained(merged_dir, safe_serialization=True)
    tok.save_pretrained(merged_dir)
    del merged, model, base
    gc.collect()
    print(f"[merge] Saved merged BF16 to {merged_dir}", flush=True)

    mlx_convert = pathlib.Path(sys.executable).parent / "mlx_lm.convert"
    for b in args.bits:
        q_dir = out_root.parent / f"{out_root.name}-{b}bit"
        if q_dir.exists():
            shutil.rmtree(q_dir)
        cmd = [
            str(mlx_convert),
            "--hf-path",
            str(merged_dir),
            "--mlx-path",
            str(q_dir),
            "-q",
            "--q-bits",
            str(b),
        ]
        print(f"[quant] Running: {' '.join(cmd)}", flush=True)
        subprocess.run(cmd, check=True)
        size_mb = sum(f.stat().st_size for f in q_dir.rglob("*") if f.is_file()) / (1024 * 1024)
        print(f"[quant] Done {b}-bit MLX -> {q_dir} ({size_mb:.2f} MB)", flush=True)

    if not args.keep_merged and merged_dir.exists():
        shutil.rmtree(merged_dir)
        print(f"[merge] Removed temporary merged BF16 dir {merged_dir}", flush=True)


if __name__ == "__main__":
    main()
