#!/usr/bin/env python3
"""Colab L4/A100 4-slice zero-shot baseline sweep + MetricX-24-Large-QE scoring (BEL-417).

Evaluates 4 open/reference small models (zero-shot, thinking OFF):
  1. Qwen/Qwen3-1.7B               (Apache-2.0)
  2. Qwen/Qwen3-4B                 (Apache-2.0)
  3. tencent/Hy-MT2-1.8B           (Apache-2.0; fallback tencent/HY-MT1.5-1.8B if repo unavailable)
  4. google/translategemma-4b-it   (Gemma-Terms, read-only research control; gracefully skipped if gated)

Then scores ALL generated translations AND optional uploaded cloud controls
(`/content/cloud_controls_outputs.json`) with `google/metricx-24-hybrid-large-v2p6-bfloat16`
(Apache-2.0, QE reference-free) on the same GPU, and computes deterministic slice metrics.

Compliance: read-only evaluation only; zero Gemini training/distillation; zero user data.
"""

from __future__ import annotations

import gc
import hashlib
import json
import os
import pathlib
import re
import sys
import time
from typing import Any

import sentencepiece as spm
import torch
from huggingface_hub import hf_hub_download
from transformers import (
    AutoModelForCausalLM,
    AutoTokenizer,
    MT5ForConditionalGeneration,
)

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
import metrics_4slice as M4

DATASET_PATH = pathlib.Path(os.environ.get("BEL417_DATASET", "/content/bel417-4slice-v1.json"))
CLOUD_PATH = pathlib.Path(os.environ.get("BEL417_CLOUD", "/content/cloud_controls_outputs.json"))
OUT_PATH = pathlib.Path(os.environ.get("BEL417_OUT", "/content/bel417_zeroshot_results.json"))

LANG_NAMES = {
    "zh-CN": "简体中文",
    "zh-TW": "繁體中文",
    "en": "English",
    "th": "ไทย",
}
EN_LANG_NAMES = {
    "zh-CN": "Simplified Chinese",
    "zh-TW": "Traditional Chinese",
    "en": "English",
    "th": "Thai",
}
TGEMMA_CODES = {
    "zh-CN": "zh-Hans",
    "zh-TW": "zh-Hant",
    "en": "en",
    "th": "th",
}

RE_THINK = re.compile(r"<think>.*?</think>", re.S)


def build_bm_system_prompt(item: dict) -> str:
    name = LANG_NAMES.get(item["targetLang"], item["targetLang"])
    prompt = (
        f"You are a professional translator. Translate the user's text into {name}.\n"
        "Rules:\n"
        "1. Output ONLY the translation — no explanations, notes, or extra content.\n"
        "2. Preserve the original formatting and line breaks.\n"
        "3. Keep code, URLs, and well-known brand / product / company names unchanged, but\n"
        "   DO translate ordinary words, place names, and loanwords (including katakana) —\n"
        "   never leave foreign-script text untranslated.\n"
        "4. Make the translation natural and fluent in the target language."
    )
    if item["slice"] == "ux09_subtitle":
        prompt += (
            "\n5. This is a single-line video subtitle: keep the Chinese translation natural, "
            "spoken, and concise enough to fit on one line without dropping any numbers, names, or core meaning."
        )
    return prompt


def strip_thinking(text: str) -> tuple[str, bool]:
    had_think = "<think>" in text
    cleaned = RE_THINK.sub("", text).strip()
    if "<think>" in cleaned:
        cleaned = cleaned.split("<think>")[0].strip()
    return cleaned, had_think


def format_prompt_for_model(kind: str, tok: Any, item: dict) -> str:
    if kind == "qwen3":
        msgs = [
            {"role": "system", "content": build_bm_system_prompt(item)},
            {"role": "user", "content": item["inputText"]},
        ]
        try:
            return tok.apply_chat_template(msgs, tokenize=False, add_generation_prompt=True, enable_thinking=False)
        except TypeError:
            return tok.apply_chat_template(msgs, tokenize=False, add_generation_prompt=True)

    if kind == "hymt":
        tgt_en = EN_LANG_NAMES.get(item["targetLang"], item["targetLang"])
        if item["slice"] == "ux09_subtitle":
            instr = (
                f"Translate the following spoken subtitle into concise, natural {tgt_en} "
                f"(short enough for one subtitle line, without dropping numbers or key meaning). "
                f"Output only the translation.\n\n{item['inputText']}"
            )
        elif item["targetLang"] == "zh-TW":
            instr = (
                "Translate the following text into Taiwan Traditional Chinese (繁體中文，使用台灣常用術語), "
                f"without additional explanation.\n\n{item['inputText']}"
            )
        else:
            instr = (
                f"Translate the following segment into {tgt_en}, without additional explanation.\n\n"
                f"{item['inputText']}"
            )
        msgs = [{"role": "user", "content": instr}]
        try:
            return tok.apply_chat_template(msgs, tokenize=False, add_generation_prompt=True)
        except Exception:
            return instr

    if kind == "translategemma":
        # Official TranslateGemma structured chat template when supported
        src_c = TGEMMA_CODES.get(item["sourceLang"], item["sourceLang"])
        tgt_c = TGEMMA_CODES.get(item["targetLang"], item["targetLang"])
        msgs = [
            {
                "role": "user",
                "content": [
                    {
                        "type": "text",
                        "source_lang_code": src_c,
                        "target_lang_code": tgt_c,
                        "text": item["inputText"],
                    }
                ],
            }
        ]
        try:
            return tok.apply_chat_template(msgs, tokenize=False, add_generation_prompt=True)
        except Exception:
            fallback = [{"role": "user", "content": f"{build_bm_system_prompt(item)}\n\n{item['inputText']}"}]
            return tok.apply_chat_template(fallback, tokenize=False, add_generation_prompt=True)

    raise ValueError(f"Unknown prompt kind: {kind}")


def run_hf_model(spec: dict, items: list[dict], device: torch.device) -> dict[str, Any]:
    repo_candidates = spec["repos"]
    hf_token = os.environ.get("HF_TOKEN") or None
    loaded_repo = None
    last_err = None
    tok = None
    model = None

    t_load0 = time.perf_counter()
    for repo in repo_candidates:
        try:
            print(f"[{spec['id']}] trying {repo} ...", flush=True)
            tok = AutoTokenizer.from_pretrained(repo, token=hf_token, trust_remote_code=True)
            if tok.pad_token_id is None:
                tok.pad_token = tok.eos_token
            tok.padding_side = "left"
            model = AutoModelForCausalLM.from_pretrained(
                repo,
                torch_dtype=torch.bfloat16,
                device_map="auto",
                token=hf_token,
                trust_remote_code=True,
            )
            model.eval()
            loaded_repo = repo
            break
        except Exception as exc:
            last_err = f"{type(exc).__name__}: {str(exc)[:240]}"
            print(f"[{spec['id']}] failed {repo}: {last_err}", flush=True)
            tok = None
            model = None
            gc.collect()
            if device.type == "cuda":
                torch.cuda.empty_cache()

    if model is None or tok is None or loaded_repo is None:
        return {
            "id": spec["id"],
            "label": spec["label"],
            "license": spec["license"],
            "status": "gated_or_unavailable",
            "error": last_err,
            "records": {},
        }

    load_sec = round(time.perf_counter() - t_load0, 2)
    prompts = [format_prompt_for_model(spec["kind"], tok, it) for it in items]
    bs = spec.get("batchSize", 8)
    records: dict[str, dict] = {}
    t_gen0 = time.perf_counter()
    total_out_toks = 0
    think_leaks = 0

    for start in range(0, len(items), bs):
        batch_items = items[start : start + bs]
        batch_prompts = prompts[start : start + bs]
        enc = tok(batch_prompts, return_tensors="pt", padding=True, truncation=True, max_length=1024).to(model.device)
        enc.pop("token_type_ids", None)
        in_len = enc["input_ids"].shape[1]
        t_b0 = time.perf_counter()
        with torch.inference_mode():
            gen = model.generate(
                **enc,
                max_new_tokens=256,
                do_sample=False,
                pad_token_id=tok.pad_token_id,
                eos_token_id=tok.eos_token_id,
            )
        dt_ms = (time.perf_counter() - t_b0) * 1000.0
        for i, it in enumerate(batch_items):
            out_ids = gen[i][in_len:]
            # Strip trailing pad/eos
            n_tok = int((out_ids != tok.pad_token_id).sum().item())
            total_out_toks += n_tok
            raw = tok.decode(out_ids, skip_special_tokens=True).strip()
            cleaned, had_think = strip_thinking(raw)
            if had_think:
                think_leaks += 1
            records[it["id"]] = {
                "ok": bool(cleaned),
                "translation": cleaned,
                "hadThinkLeak": had_think,
                "outTokens": n_tok,
                "batchLatencyMsPerItem": round(dt_ms / len(batch_items), 1),
            }
        print(f"  [{spec['id']}] {min(start + bs, len(items))}/{len(items)}", flush=True)

    elapsed_sec = round(time.perf_counter() - t_gen0, 2)
    del model, tok
    gc.collect()
    if device.type == "cuda":
        torch.cuda.empty_cache()

    return {
        "id": spec["id"],
        "label": spec["label"],
        "loadedRepo": loaded_repo,
        "license": spec["license"],
        "status": "ok",
        "loadSec": load_sec,
        "elapsedSec": elapsed_sec,
        "totalOutTokens": total_out_toks,
        "tokensPerSec": round(total_out_toks / max(elapsed_sec, 0.01), 1),
        "thinkLeaks": think_leaks,
        "records": records,
    }


def score_metricx24_large(pairs: list[tuple[str, str, str]], device: torch.device) -> tuple[dict[str, float], dict[str, Any]]:
    """Score (pair_id, source, hypothesis) using Apache-2.0 MetricX-24-Hybrid-Large QE (0..25, lower is better).
    Uses DirectSpmTokenizer (exact BEL-411 pattern) to bypass transformers/protobuf issues on Python 3.13.
    """
    model_id = "google/metricx-24-hybrid-large-v2p6-bfloat16"
    tok_id = "google/mt5-xl"
    extra_id_10 = 250089

    t0 = time.perf_counter()
    sp_path = hf_hub_download(repo_id=tok_id, filename="spiece.model")
    sp = spm.SentencePieceProcessor()
    sp.Load(sp_path)
    pad_id = int(sp.pad_id()) if sp.pad_id() >= 0 else 0
    model = MT5ForConditionalGeneration.from_pretrained(model_id, torch_dtype=torch.bfloat16).to(device).eval()
    load_sec = round(time.perf_counter() - t0, 2)

    def encode_no_eos(text: str) -> list[int]:
        ids = sp.EncodeAsIds(text)[:1535]
        return ids or [0]

    def eval_batch(id_lists: list[list[int]]) -> list[float]:
        bs = len(id_lists)
        mx = max(len(x) for x in id_lists)
        inp = torch.full((bs, mx), pad_id, dtype=torch.long, device=device)
        mask = torch.zeros((bs, mx), dtype=torch.long, device=device)
        for i, seq in enumerate(id_lists):
            inp[i, : len(seq)] = torch.tensor(seq, dtype=torch.long)
            mask[i, : len(seq)] = 1
        dec = torch.zeros((bs, 1), dtype=torch.long, device=device)
        with torch.inference_mode():
            out = model(input_ids=inp, attention_mask=mask, decoder_input_ids=dec, use_cache=False)
            preds = torch.clamp(out.logits[:, 0, extra_id_10].float(), 0.0, 25.0)
        return preds.cpu().tolist()

    # Mandatory sanity check (good < bad)
    sanity = eval_batch([
        encode_no_eos("source: The server crashed at 3 p.m. candidate: 伺服器在下午三點當機了。"),
        encode_no_eos("source: The server crashed at 3 p.m. candidate: 香蕉蘋果今天下雨。"),
    ])
    print(f"[metricx24_large_qe] sanity good={sanity[0]:.3f} vs bad={sanity[1]:.3f}", flush=True)
    if sanity[0] >= sanity[1]:
        raise RuntimeError(f"MetricX sanity check failed: {sanity}")

    t_inf = time.perf_counter()
    tok_rows = [(pid, encode_no_eos(f"source: {src} candidate: {hyp}")) for pid, src, hyp in pairs]
    tok_rows.sort(key=lambda x: len(x[1]))

    scores: dict[str, float] = {}
    bs = 16
    for start in range(0, len(tok_rows), bs):
        chunk = tok_rows[start : start + bs]
        preds = eval_batch([c[1] for c in chunk])
        for (pid, _), sc in zip(chunk, preds):
            scores[pid] = round(float(sc), 4)
    elapsed = round(time.perf_counter() - t_inf, 2)

    del model, sp
    gc.collect()
    if device.type == "cuda":
        torch.cuda.empty_cache()

    return scores, {
        "modelId": model_id,
        "license": "Apache-2.0",
        "loadSec": load_sec,
        "elapsedSec": elapsed,
        "pairCount": len(pairs),
        "pairsPerSec": round(len(pairs) / max(elapsed, 0.01), 2),
        "sanityGoodVsBad": [round(sanity[0], 4), round(sanity[1], 4)],
    }


def summarize_model(items: list[dict], records: dict[str, dict], mx_scores: dict[str, float], model_id: str) -> dict[str, Any]:
    by_slice: dict[str, list[dict]] = {"zh_th": [], "en_zhtw": [], "ux09_subtitle": [], "tech_code_entity": []}
    for it in items:
        rec = records.get(it["id"], {})
        hyp = rec.get("translation", "")
        pid = f"{model_id}::{it['id']}"
        mx = mx_scores.get(pid)
        det = M4.evaluate_item(it, hyp)
        det["metricx"] = mx
        det["ok"] = bool(rec.get("ok"))
        det["id"] = it["id"]
        by_slice[it["slice"]].append(det)

    def mean(vals: list[float]) -> float | None:
        v = [x for x in vals if x is not None]
        return round(sum(v) / len(v), 4) if v else None

    def rate(flags: list[bool]) -> float:
        return round(100.0 * sum(1 for f in flags if f) / max(1, len(flags)), 2)

    zht = by_slice["zh_th"]
    tw = by_slice["en_zhtw"]
    ux = by_slice["ux09_subtitle"]
    tc = by_slice["tech_code_entity"]

    span_items = [x for x in tc if x["requiredSpanCount"] > 0]
    w_items = [x for x in tc if "williamITrapPass" in x]

    return {
        "overallMeanMetricX": mean([x["metricx"] for sl in by_slice.values() for x in sl]),
        "zh_th": {
            "n": len(zht),
            "meanMetricX": mean([x["metricx"] for x in zht]),
            "zhToThMetricX": mean([x["metricx"] for x in zht if x["id"].startswith("zh-th-")]),
            "thToZhMetricX": mean([x["metricx"] for x in zht if x["id"].startswith("th-zh-")]),
            "scriptPurityPct": rate([x["scriptOk"] for x in zht]),
        },
        "en_zhtw": {
            "n": len(tw),
            "meanMetricX": mean([x["metricx"] for x in tw]),
            "scriptPurePct": rate([x["scriptPure"] for x in tw]),
            "lexPurePct": rate([x["lexPure"] for x in tw]),
            "twStrictPassPct": rate([x["twStrictPass"] for x in tw]),
        },
        "ux09_subtitle": {
            "n": len(ux),
            "meanMetricX": mean([x["metricx"] for x in ux]),
            "desktopOneLinePct": rate([x["desktopOneLine"] for x in ux]),
            "mobileOneLinePct": rate([x["mobileOneLine"] for x in ux]),
            "meanDesktopLines": mean([float(x["desktopLines"]) for x in ux]),
            "meanMobileLines": mean([float(x["mobileLines"]) for x in ux]),
            "meanCharsPerSrcWord": mean([float(x["charsPerSrcWord"]) for x in ux]),
        },
        "tech_code_entity": {
            "n": len(tc),
            "meanMetricX": mean([x["metricx"] for x in tc]),
            "allSpansPreservedPct": rate([x["allSpansPreserved"] for x in span_items]),
            "williamITrapPass": bool(w_items and w_items[0]["williamITrapPass"]),
        },
    }


def main() -> None:
    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    gpu_name = torch.cuda.get_device_name(0) if device.type == "cuda" else "CPU"
    vram_gb = round(torch.cuda.get_device_properties(0).total_memory / (1024 ** 3), 2) if device.type == "cuda" else 0.0
    print(f"BEL-417 Zero-Shot Sweep on GPU={gpu_name} ({vram_gb} GB VRAM)", flush=True)

    ds = json.loads(DATASET_PATH.read_text(encoding="utf-8"))
    items = ds["items"]
    print(f"Loaded dataset {ds['id']} ({len(items)} items, sha={ds['itemsSha256'][:12]})", flush=True)

    specs = [
        {
            "id": "qwen3-1.7b",
            "label": "Qwen3-1.7B (Apache-2.0, no-think)",
            "kind": "qwen3",
            "license": "Apache-2.0",
            "repos": ["Qwen/Qwen3-1.7B"],
            "batchSize": 10,
        },
        {
            "id": "qwen3-4b",
            "label": "Qwen3-4B (Apache-2.0, no-think)",
            "kind": "qwen3",
            "license": "Apache-2.0",
            "repos": ["Qwen/Qwen3-4B"],
            "batchSize": 6,
        },
        {
            "id": "hy-mt-1.8b",
            "label": "Tencent HY-MT 1.8B (Apache-2.0)",
            "kind": "hymt",
            "license": "Apache-2.0",
            "repos": ["tencent/Hy-MT2-1.8B", "tencent/HY-MT1.5-1.8B"],
            "batchSize": 10,
        },
        {
            "id": "translategemma-4b",
            "label": "TranslateGemma-4B-IT (Gemma-Terms, eval-only)",
            "kind": "translategemma",
            "license": "Gemma-Terms",
            "repos": ["google/translategemma-4b-it"],
            "batchSize": 6,
        },
    ]

    models_out: dict[str, dict] = {}
    for spec in specs:
        try:
            models_out[spec["id"]] = run_hf_model(spec, items, device)
        except Exception as exc:
            print(f"[{spec['id']}] UNEXPECTED ERROR: {exc}", flush=True)
            models_out[spec["id"]] = {
                "id": spec["id"],
                "label": spec["label"],
                "license": spec["license"],
                "status": "runtime_error",
                "error": f"{type(exc).__name__}: {str(exc)[:240]}",
                "records": {},
            }
            gc.collect()
            if device.type == "cuda":
                torch.cuda.empty_cache()

    # Load optional cloud controls uploaded from local BYOK sweep
    if CLOUD_PATH.exists():
        cloud_data = json.loads(CLOUD_PATH.read_text(encoding="utf-8"))
        for cid, cval in (cloud_data.get("models") or {}).items():
            models_out[f"cloud::{cid}"] = {
                "id": f"cloud::{cid}",
                "label": cval.get("label", cid),
                "license": "cloud-byok-control",
                "status": "ok",
                "totalCostUsd": cval.get("totalCostUsd", 0),
                "records": cval.get("records", {}),
            }

    # Build deduplicated MetricX-24-Large-QE pairs for all completed models
    pairs: list[tuple[str, str, str]] = []
    for mid, mdata in models_out.items():
        if mdata.get("status") != "ok":
            continue
        recs = mdata.get("records") or {}
        for it in items:
            hyp = (recs.get(it["id"]) or {}).get("translation", "")
            if hyp:
                pairs.append((f"{mid}::{it['id']}", it["authoritativeSource"], hyp))

    mx_scores, mx_meta = score_metricx24_large(pairs, device)

    summaries: dict[str, dict] = {}
    for mid, mdata in models_out.items():
        if mdata.get("status") == "ok":
            summaries[mid] = summarize_model(items, mdata["records"], mx_scores, mid)
            # Attach per-item metricx + deterministic breakdown
            for it in items:
                rec = mdata["records"].get(it["id"])
                if rec is not None:
                    rec["metricx"] = mx_scores.get(f"{mid}::{it['id']}")
                    rec["det"] = M4.evaluate_item(it, rec.get("translation", ""))
        else:
            summaries[mid] = {"status": mdata.get("status"), "error": mdata.get("error")}

    payload = {
        "schema": "belliedmonkey.bel417-zeroshot-results.v1",
        "timestampUtc": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "gpuName": gpu_name,
        "gpuVramGb": vram_gb,
        "datasetId": ds["id"],
        "datasetSha256": ds["itemsSha256"],
        "metricxMeta": mx_meta,
        "summaries": summaries,
        "models": models_out,
    }
    OUT_PATH.write_text(json.dumps(payload, indent=2, ensure_ascii=False), encoding="utf-8")
    print(f"\n=== SUMMARY ({OUT_PATH}) ===", flush=True)
    for mid, s in summaries.items():
        if "overallMeanMetricX" not in s:
            print(f"  {mid:28s}  STATUS={s.get('status')} ({str(s.get('error',''))[:80]})")
            continue
        print(
            f"  {mid:28s}  MX={s['overallMeanMetricX']:.3f} | "
            f"zh_th={s['zh_th']['meanMetricX']:.2f}(scr={s['zh_th']['scriptPurityPct']}%) | "
            f"tw={s['en_zhtw']['meanMetricX']:.2f}(strict={s['en_zhtw']['twStrictPassPct']}%) | "
            f"ux09={s['ux09_subtitle']['meanMetricX']:.2f}(1L={s['ux09_subtitle']['desktopOneLinePct']}%/{s['ux09_subtitle']['mobileOneLinePct']}%) | "
            f"tech={s['tech_code_entity']['meanMetricX']:.2f}(span={s['tech_code_entity']['allSpansPreservedPct']}%,W1={s['tech_code_entity']['williamITrapPass']})"
        )


if __name__ == "__main__":
    main()
