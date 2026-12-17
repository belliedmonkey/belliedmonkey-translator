#!/usr/bin/env python3
"""Colab VM hardware, PyTorch/CUDA/bf16, and export-toolchain probe (BEL-411).

Designed to run via:
  colab run --gpu L4 eval/colab/probe_ultra_env.py
or inside an existing session:
  colab exec -s bel411-probe -f eval/colab/probe_ultra_env.py

Outputs a sanitized JSON report to /content/ultra_env_probe.json and prints a compact summary.
Never prints credentials, emails, or environment secrets.
"""

from __future__ import annotations

import json
import os
import platform
import shutil
import subprocess
import time


def pkg_version(name: str) -> str | None:
    try:
        import importlib.metadata as md
        return md.version(name)
    except Exception:
        return None


def main() -> None:
    t0 = time.time()
    report: dict = {
        "schema": "belliedmonkey.colab-env-probe.v1",
        "timestampUtc": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "python": platform.python_version(),
        "platform": platform.platform(),
        "cpuCount": os.cpu_count(),
    }

    # RAM & Disk
    try:
        with open("/proc/meminfo", encoding="utf-8") as f:
            for line in f:
                if line.startswith("MemTotal:"):
                    kb = int(line.split()[1])
                    report["ramGb"] = round(kb / (1024 * 1024), 2)
                    break
    except Exception:
        pass

    du = shutil.disk_usage("/content" if os.path.exists("/content") else ".")
    report["diskFreeGb"] = round(du.free / (1024 ** 3), 2)
    report["diskTotalGb"] = round(du.total / (1024 ** 3), 2)

    # GPU / CUDA / TPU
    try:
        import torch

        report["torch"] = torch.__version__
        report["cudaAvailable"] = torch.cuda.is_available()
        if torch.cuda.is_available():
            props = torch.cuda.get_device_properties(0)
            report["gpuName"] = props.name
            report["gpuVramGb"] = round(props.total_memory / (1024 ** 3), 2)
            report["gpuComputeCap"] = f"{props.major}.{props.minor}"
            report["bf16Supported"] = bool(torch.cuda.is_bf16_supported())
            # Quick matmul throughput sanity check (4096x4096 bf16/fp16)
            dtype = torch.bfloat16 if report["bf16Supported"] else torch.float16
            a = torch.randn((4096, 4096), device="cuda", dtype=dtype)
            b = torch.randn((4096, 4096), device="cuda", dtype=dtype)
            torch.cuda.synchronize()
            ts = time.perf_counter()
            for _ in range(10):
                c = a @ b
            torch.cuda.synchronize()
            dt = (time.perf_counter() - ts) / 10.0
            tflops = (2 * (4096 ** 3)) / dt / 1e12
            report["matmul4096Tflops"] = round(tflops, 2)
            del a, b, c
            torch.cuda.empty_cache()
    except Exception as exc:
        report["torchError"] = str(exc)

    # TPU check (non-fatal)
    report["tpuPresent"] = bool(os.environ.get("COLAB_TPU_ADDR") or os.environ.get("TPU_NAME"))

    # Key pre-installed ML packages
    pkgs = [
        "transformers",
        "datasets",
        "accelerate",
        "peft",
        "trl",
        "sentencepiece",
        "onnx",
        "onnxruntime",
        "torchaudio",
        "soundfile",
        "librosa",
        "coremltools",
        "sherpa-onnx",
    ]
    report["packages"] = {p: pkg_version(p) for p in pkgs}

    # Check nvidia-smi driver
    try:
        out = subprocess.check_output(
            ["nvidia-smi", "--query-gpu=name,driver_version,memory.total", "--format=csv,noheader"],
            text=True,
            timeout=5,
        ).strip()
        report["nvidiaSmi"] = out
    except Exception:
        report["nvidiaSmi"] = None

    report["probeDurationSec"] = round(time.time() - t0, 2)

    out_path = "/content/ultra_env_probe.json" if os.path.exists("/content") else "ultra_env_probe.json"
    with open(out_path, "w", encoding="utf-8") as f:
        json.dump(report, f, indent=2, ensure_ascii=False)

    print(json.dumps(report, indent=2, ensure_ascii=False))


if __name__ == "__main__":
    main()
