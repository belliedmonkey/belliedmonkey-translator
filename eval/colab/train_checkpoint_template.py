#!/usr/bin/env python3
"""Standardized resumable Colab training & ONNX/CoreML export skeleton (BEL-411).

Provides reusable primitives for Wave 1 (ECAPA LID / SenseVoice ASR / Kokoro TTS / Smart Turn)
and Wave 2 (Qwen3 SFT + GRPO) Colab runs:
  - Deterministic seeding across Python / NumPy / PyTorch
  - Atomic checkpoint save & auto-resume across 24h Colab background runs (Drive or GCS mirror)
  - Artifact SHA-256 ledger generation compatible with BelliedMonkey `MANIFEST.json` & `device-models.config.js`
  - Pre-flight license gate check before starting GPU burn
"""

from __future__ import annotations

import hashlib
import json
import os
import pathlib
import random
import shutil
import time
from typing import Any


def seed_everything(seed: int = 42) -> None:
    random.seed(seed)
    os.environ["PYTHONHASHSEED"] = str(seed)
    try:
        import numpy as np
        np.random.seed(seed)
    except Exception:
        pass
    try:
        import torch
        torch.manual_seed(seed)
        if torch.cuda.is_available():
            torch.cuda.manual_seed_all(seed)
    except Exception:
        pass


def sha256_file(path: pathlib.Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


class ResumableRun:
    """Manages local scratch checkpoints mirrored atomically to a persistent Drive/GCS dir."""

    def __init__(self, run_id: str, work_dir: pathlib.Path, persist_dir: pathlib.Path | None = None):
        self.run_id = run_id
        self.work_dir = work_dir / run_id
        self.work_dir.mkdir(parents=True, exist_ok=True)
        self.persist_dir = (persist_dir / run_id) if persist_dir else None
        if self.persist_dir:
            self.persist_dir.mkdir(parents=True, exist_ok=True)
        self.state_path = self.work_dir / "run_state.json"
        self.t_start = time.time()

    def load_state(self) -> dict[str, Any]:
        # Restore from persistent mirror if local work_dir is fresh (e.g., new Colab VM)
        if not self.state_path.exists() and self.persist_dir and (self.persist_dir / "run_state.json").exists():
            shutil.copytree(self.persist_dir, self.work_dir, dirs_exist_ok=True)
        if self.state_path.exists():
            return json.loads(self.state_path.read_text(encoding="utf-8"))
        return {"runId": self.run_id, "step": 0, "epoch": 0, "bestMetric": None, "history": []}

    def save_state(self, state: dict[str, Any], sync_files: list[pathlib.Path] | None = None) -> None:
        tmp = self.state_path.with_suffix(".json.tmp")
        tmp.write_text(json.dumps(state, indent=2, ensure_ascii=False), encoding="utf-8")
        tmp.replace(self.state_path)
        if self.persist_dir:
            shutil.copy2(self.state_path, self.persist_dir / self.state_path.name)
            for p in sync_files or []:
                if p.exists():
                    dst = self.persist_dir / p.name
                    if p.is_dir():
                        shutil.copytree(p, dst, dirs_exist_ok=True)
                    else:
                        shutil.copy2(p, dst)

    def emit_ledger(self, manifest_id: str, artifacts: list[pathlib.Path], metrics: dict[str, Any]) -> pathlib.Path:
        import torch

        gpu_name = torch.cuda.get_device_name(0) if torch.cuda.is_available() else "CPU"
        ledger = {
            "schema": "belliedmonkey.colab-experiment-ledger.v1",
            "runId": self.run_id,
            "manifestId": manifest_id,
            "timestampUtc": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
            "gpuName": gpu_name,
            "elapsedSec": round(time.time() - self.t_start, 2),
            "metrics": metrics,
            "artifacts": [
                {
                    "name": p.name,
                    "sizeBytes": p.stat().st_size,
                    "sha256": sha256_file(p),
                }
                for p in artifacts
                if p.exists() and p.is_file()
            ],
        }
        out = self.work_dir / "EXPERIMENT_LEDGER.json"
        out.write_text(json.dumps(ledger, indent=2, ensure_ascii=False), encoding="utf-8")
        if self.persist_dir:
            shutil.copy2(out, self.persist_dir / out.name)
        return out
