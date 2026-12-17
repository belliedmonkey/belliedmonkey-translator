#!/usr/bin/env python3
"""Colab GPU $0 Neural MT Quality Estimator using Apache-2.0 MetricX-24 Hybrid QE (BEL-411).

Implements the exact Google `metricx24` regression forward pass directly on Colab's native
`torch` + `transformers` (`MT5ForConditionalGeneration`), avoiding pip downgrades:
  - QE input string: `"source: " + source + " candidate: " + hypothesis`
  - Strip trailing EOS token per sample (`input_ids[:-1]`, `attention_mask[:-1]`) per `metricx24/predict.py`
  - Single decoder start token `0` (`<pad>`), take `logits[:, 0, 250089]` (`<extra_id_10>`), clamp `[0, 25]`
  - Lower score = higher translation quality (`0` = no error, `25` = severe error)

Scores `/content/metricx_unique_inputs.jsonl` with:
  1. `google/metricx-24-hybrid-large-v2p6-bfloat16` (1.2B, Apache-2.0, ungated)
  2. `google/metricx-24-hybrid-xl-v2p6-bfloat16`    (3.7B, Apache-2.0, ungated, auto-enabled if VRAM >= 20 GB)

Writes `/content/metricx_scores.json` ready for `colab download`.
"""

from __future__ import annotations

import gc
import hashlib
import json
import os
os.environ.setdefault("HF_HUB_DISABLE_IMPLICIT_TOKEN", "1")
import pathlib
import sys
import time

import sentencepiece as spm
import torch
from huggingface_hub import hf_hub_download
from transformers import MT5ForConditionalGeneration

INPUT_PATH = pathlib.Path(os.environ.get("METRICX_INPUT", "/content/metricx_unique_inputs.jsonl"))
OUTPUT_JSON = pathlib.Path(os.environ.get("METRICX_OUTPUT", "/content/metricx_scores.json"))
MAX_INPUT_LEN = int(os.environ.get("METRICX_MAX_LEN", "1536"))
EXTRA_ID_10_TOKEN_ID = 250089


class DirectSpmTokenizer:
    """Bypasses transformers/protobuf gencode mismatch on Colab Python 3.13 via native C++ SentencePiece."""

    def __init__(self, repo_id: str):
        sp_path = hf_hub_download(repo_id=repo_id, filename="spiece.model")
        self.sp = spm.SentencePieceProcessor()
        self.sp.Load(sp_path)
        self.pad_token_id = int(self.sp.pad_id()) if self.sp.pad_id() >= 0 else 0
        self.eos_token_id = int(self.sp.eos_id()) if self.sp.eos_id() >= 0 else 1

    def encode_no_eos(self, text: str, max_length: int) -> list[int]:
        # Official metricx24/predict.py tokenizes with max_length=1536 (including EOS) then removes trailing EOS.
        # That is equivalent to taking sp.EncodeAsIds(text)[: max_length - 1].
        ids = self.sp.EncodeAsIds(text)
        return ids[: max_length - 1]


def score_model(
    model_id: str,
    tokenizer_id: str,
    rows: list[dict],
    batch_size: int,
    device: torch.device,
) -> tuple[dict[str, float], dict]:
    t_load0 = time.perf_counter()
    tokenizer = DirectSpmTokenizer(tokenizer_id)
    dtype = torch.bfloat16 if (device.type == "cuda" and torch.cuda.is_bf16_supported()) else torch.float32
    model = MT5ForConditionalGeneration.from_pretrained(model_id, torch_dtype=dtype)
    model.eval()
    model.to(device)
    load_sec = round(time.perf_counter() - t_load0, 2)
    print(f"[{model_id}] loaded in {load_sec}s (dtype={dtype}, tie_word_embeddings={model.config.tie_word_embeddings})", flush=True)

    # Sanity check: good translation vs gibberish must separate clearly (good << bad)
    sanity_texts = [
        "source: Hello, how are you today? candidate: 你好，你今天怎么样？",
        "source: Hello, how are you today? candidate: 香蕉宇宙火箭方程式999999",
    ]
    sanity_ids = [tokenizer.encode_no_eos(t, MAX_INPUT_LEN) for t in sanity_texts]
    pad_id = tokenizer.pad_token_id

    def eval_batch(token_id_lists: list[list[int]]) -> list[float]:
        max_len = max(len(x) for x in token_id_lists)
        bs = len(token_id_lists)
        inp = torch.full((bs, max_len), pad_id, dtype=torch.long, device=device)
        mask = torch.zeros((bs, max_len), dtype=torch.long, device=device)
        for i, seq in enumerate(token_id_lists):
            inp[i, : len(seq)] = torch.tensor(seq, dtype=torch.long)
            mask[i, : len(seq)] = 1
        dec = torch.zeros((bs, 1), dtype=torch.long, device=device)
        with torch.inference_mode():
            out = model(input_ids=inp, attention_mask=mask, decoder_input_ids=dec, use_cache=False)
            preds = torch.clamp(out.logits[:, 0, EXTRA_ID_10_TOKEN_ID].float(), 0.0, 25.0)
        return preds.cpu().tolist()

    sanity_scores = eval_batch(sanity_ids)
    print(f"[{model_id}] sanity check: good={sanity_scores[0]:.3f} vs bad={sanity_scores[1]:.3f}", flush=True)
    if sanity_scores[0] >= sanity_scores[1]:
        raise RuntimeError(f"Sanity check failed for {model_id}: good={sanity_scores[0]} >= bad={sanity_scores[1]}")

    # Tokenize all rows, strip EOS token per official metricx24/predict.py, and length-sort for minimal padding
    t_inf0 = time.perf_counter()
    tokenized: list[tuple[int, str, list[int]]] = []
    for idx, r in enumerate(rows):
        text = f"source: {r['source']} candidate: {r['hypothesis']}"
        ids = tokenizer.encode_no_eos(text, MAX_INPUT_LEN)
        tokenized.append((idx, r["pair_id"], ids))

    tokenized.sort(key=lambda x: len(x[2]))
    scores_by_pid: dict[str, float] = {}
    total = len(tokenized)
    for start in range(0, total, batch_size):
        chunk = tokenized[start : start + batch_size]
        preds = eval_batch([c[2] for c in chunk])
        for (_, pid, _), sc in zip(chunk, preds):
            scores_by_pid[pid] = round(float(sc), 5)
        if (start // batch_size) % 20 == 0 or start + batch_size >= total:
            print(f"  progress: {min(start + batch_size, total)}/{total}", flush=True)

    elapsed = round(time.perf_counter() - t_inf0, 2)
    meta = {
        "modelId": model_id,
        "tokenizer": tokenizer_id,
        "license": "Apache-2.0",
        "mode": "qe_reference_free",
        "scale": "0_to_25_lower_is_better",
        "dtype": str(dtype),
        "batchSize": batch_size,
        "maxInputLength": MAX_INPUT_LEN,
        "loadSec": load_sec,
        "elapsedSec": elapsed,
        "pairsPerSec": round(total / max(elapsed, 0.01), 2),
        "sanityGoodVsBad": [round(sanity_scores[0], 4), round(sanity_scores[1], 4)],
    }

    del model
    gc.collect()
    if device.type == "cuda":
        torch.cuda.empty_cache()

    return scores_by_pid, meta


def main() -> None:
    if not INPUT_PATH.exists():
        raise FileNotFoundError(f"Missing input JSONL at {INPUT_PATH}")

    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    gpu_name = torch.cuda.get_device_name(0) if device.type == "cuda" else "CPU"
    vram_gb = (
        round(torch.cuda.get_device_properties(0).total_memory / (1024 ** 3), 2)
        if device.type == "cuda"
        else 0.0
    )
    print(f"Runtime GPU={gpu_name} VRAM={vram_gb} GB", flush=True)

    rows = [json.loads(line) for line in INPUT_PATH.read_text(encoding="utf-8").splitlines() if line.strip()]
    input_sha256 = hashlib.sha256(INPUT_PATH.read_bytes()).hexdigest()

    models_to_run: list[tuple[str, str, str, int]] = [
        (
            "metricx24_large_qe",
            "google/metricx-24-hybrid-large-v2p6-bfloat16",
            "google/mt5-xl",
            16 if vram_gb >= 20 else 4,
        )
    ]
    if vram_gb >= 20 and os.environ.get("METRICX_SKIP_XL", "0") != "1":
        models_to_run.append(
            (
                "metricx24_xl_qe",
                "google/metricx-24-hybrid-xl-v2p6-bfloat16",
                "google/mt5-xl",
                8 if vram_gb >= 20 else 2,
            )
        )

    all_scores: dict[str, dict[str, float]] = {}
    all_meta: dict[str, dict] = {}
    for key, model_id, tok_id, bs in models_to_run:
        try:
            sc_map, meta = score_model(model_id, tok_id, rows, bs, device)
            all_scores[key] = sc_map
            all_meta[key] = meta
            print(f"[{key}] DONE {len(sc_map)} pairs in {meta['elapsedSec']}s ({meta['pairsPerSec']} pairs/s)", flush=True)
        except Exception as exc:
            all_meta[key] = {"modelId": model_id, "error": str(exc)}
            print(f"[{key}] ERROR: {exc}", file=sys.stderr, flush=True)

    payload = {
        "schema": "belliedmonkey.bel411-metricx-scores.v1",
        "timestampUtc": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "gpuName": gpu_name,
        "gpuVramGb": vram_gb,
        "inputSha256": input_sha256,
        "pairCount": len(rows),
        "models": all_meta,
        "scores": all_scores,
    }
    OUTPUT_JSON.write_text(json.dumps(payload, indent=2, ensure_ascii=False), encoding="utf-8")
    print(f"Saved {OUTPUT_JSON} ({OUTPUT_JSON.stat().st_size} bytes)", flush=True)


if __name__ == "__main__":
    main()
