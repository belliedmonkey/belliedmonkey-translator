#!/usr/bin/env python3
"""Mac Apple Silicon MLX & llama.cpp/GGUF latency, RSS, and post-quantization parity bench (BEL-416).

Runs locally on Apple Silicon Mac (M2 Pro 16 GB) using:
  - MLX 4-bit & 8-bit (`mlx_lm.convert` + `mlx_lm.load` + `mlx_lm.generate`)
  - Optional GGUF Q4_K_M via `llama-cli` / `ollama` custom_chat parity check

Measures:
  - Model disk footprint (MB)
  - Cold load time (ms)
  - TTFT & full P_SEG / L1.2 JSON latency P50 / P90 (ms)
  - Generation throughput (tokens/s)
  - Peak resident memory RSS (MB) via `resource.getrusage` + `mlx.core.get_peak_memory()`
  - Post-quantization contract compliance on frozen M2 P_SEG (6 items) & L1.2 (24 items)
"""

from __future__ import annotations

import argparse
import gc
import json
import os
import pathlib
import platform
import resource
import subprocess
import sys
import time
from typing import Any

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
import pseg_reward as PR
import l12_reward as LR


def dir_size_mb(p: pathlib.Path) -> float:
    total = sum(f.stat().st_size for f in p.rglob("*") if f.is_file())
    return round(total / (1024 * 1024), 2)


def percentile(vals: list[float], q: float) -> float:
    if not vals:
        return 0.0
    s = sorted(vals)
    idx = min(len(s) - 1, max(0, int(round(q * (len(s) - 1)))))
    return round(s[idx], 2)


def peak_rss_mb() -> float:
    # macOS ru_maxrss is in bytes
    r = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
    if platform.system() == "Darwin":
        return round(r / (1024 * 1024), 2)
    return round(r / 1024.0, 2)


def bench_mlx_model(
    mlx_dir: pathlib.Path,
    task: str,
    prompts: list[dict[str, Any]],
    max_tokens: int = 384,
) -> dict[str, Any]:
    import mlx.core as mx
    from mlx_lm import generate, load, stream_generate
    from mlx_lm.sample_utils import make_sampler

    mx.reset_peak_memory()
    t0 = time.perf_counter()
    model, tok = load(str(mlx_dir))
    load_ms = round((time.perf_counter() - t0) * 1000.0, 2)

    sampler = make_sampler(temp=0.0)

    def build_prompt(item: dict[str, Any]) -> str:
        msgs = item["messages"]
        try:
            return tok.apply_chat_template(msgs, tokenize=False, add_generation_prompt=True, enable_thinking=False)
        except TypeError:
            return tok.apply_chat_template(msgs, tokenize=False, add_generation_prompt=True)

    # 1 warmup call (excluded from latency stats)
    _ = generate(model, tok, prompt=build_prompt(prompts[0]), max_tokens=32, sampler=sampler, verbose=False)
    mx.synchronize()

    ttfts: list[float] = []
    e2es: list[float] = []
    tps_list: list[float] = []
    outputs: list[dict[str, Any]] = []

    for it in prompts:
        p_str = build_prompt(it)
        t_start = time.perf_counter()
        t_first = None
        chunks: list[str] = []
        tok_cnt = 0
        for resp in stream_generate(model, tok, prompt=p_str, max_tokens=max_tokens, sampler=sampler):
            if t_first is None:
                t_first = time.perf_counter()
            chunks.append(resp.text)
            tok_cnt += 1
        t_end = time.perf_counter()
        raw = "".join(chunks).strip()
        ttft_ms = round(((t_first or t_end) - t_start) * 1000.0, 2)
        e2e_ms = round((t_end - t_start) * 1000.0, 2)
        gen_s = max(1e-4, t_end - (t_first or t_start))
        tps = round(max(1, tok_cnt) / gen_s, 1)
        ttfts.append(ttft_ms)
        e2es.append(e2e_ms)
        tps_list.append(tps)

        rec: dict[str, Any] = {
            "id": it["id"],
            "ttftMs": ttft_ms,
            "e2eMs": e2e_ms,
            "tokens": tok_cnt,
            "tps": tps,
            "raw": raw,
        }
        if task == "pseg":
            sc = PR.score_pseg_rollout(raw, it["sample"], use_metricx=False)
            rec["formatOk"] = sc["formatOk"]
            rec["contractPass"] = sc["contractPass"]
        elif task == "l12":
            sc = LR.score_l12_rollout(raw, it["sample"])
            rec["jsonOk"] = sc["jsonOk"]
            rec["schemaComplete"] = sc["schemaComplete"]
            rec["strictVerbatimCard"] = sc["strictVerbatimCard"]
            rec["wrongSide"] = sc["wrongSide"]
        outputs.append(rec)

    mlx_peak_mb = round(mx.get_peak_memory() / (1024 * 1024), 2)
    rss_mb = peak_rss_mb()

    del model, tok
    gc.collect()
    mx.clear_cache()

    summary: dict[str, Any] = {
        "mlxDir": str(mlx_dir.name),
        "diskSizeMb": dir_size_mb(mlx_dir),
        "loadMs": load_ms,
        "ttftP50Ms": percentile(ttfts, 0.50),
        "ttftP90Ms": percentile(ttfts, 0.90),
        "e2eP50Ms": percentile(e2es, 0.50),
        "e2eP90Ms": percentile(e2es, 0.90),
        "medianTps": percentile(tps_list, 0.50),
        "mlxPeakMemoryMb": mlx_peak_mb,
        "processPeakRssMb": rss_mb,
        "n": len(outputs),
    }
    if task == "pseg":
        summary["formatOkPct"] = round(100.0 * sum(1 for x in outputs if x["formatOk"]) / max(1, len(outputs)), 2)
        summary["contractPassPct"] = round(100.0 * sum(1 for x in outputs if x["contractPass"]) / max(1, len(outputs)), 2)
    elif task == "l12":
        summary["jsonOkPct"] = round(100.0 * sum(1 for x in outputs if x["jsonOk"]) / max(1, len(outputs)), 2)
        summary["schemaCompletePct"] = round(100.0 * sum(1 for x in outputs if x["schemaComplete"]) / max(1, len(outputs)), 2)
        summary["strictVerbatimCards"] = f"{sum(1 for x in outputs if x['strictVerbatimCard'])}/{len(outputs)}"
        summary["strictVerbatimCardPct"] = round(100.0 * sum(1 for x in outputs if x["strictVerbatimCard"]) / max(1, len(outputs)), 2)
    return {"summary": summary, "records": outputs}


def build_pseg_m2_prompts(root: pathlib.Path) -> list[dict[str, Any]]:
    ds = json.loads((root / "eval" / "bench" / "datasets" / "model-mt-public-v1.json").read_text(encoding="utf-8"))
    sys_en = (
        "You are the segmentation+translation stage of a live interpreter. Source language: {src}, target language: {dst}.\n"
        "Rules:\n"
        "1 Split only at semantically complete points; never inside a number; never between a title and a name; a.m./p.m./Mr./Dr. are not sentence ends.\n"
        "2 Do not split around a comma within one clause.\n"
        "3 Put a semantically incomplete tail in remainder, untranslated; when force=true, remainder MUST be empty.\n"
        "4 You may fix obvious recognition errors from context (homophones, proper nouns, numbers) without adding or dropping meaning.\n"
        "5 Output JSON only, nothing else: {\"segments\":[{\"source\":\"...\",\"translation\":\"...\"}],\"remainder\":\"\"}"
    )
    usr_en = "Finalized context (reference only, do not repeat):\n\n\nText to process:\n{buffer}\n\nForce finalize: {force}"
    out = []
    for it in ds["items"]:
        if it["contract"] != "P_SEG_PROMPT":
            continue
        msgs = [
            {"role": "system", "content": sys_en.replace("{src}", it["srcName"]).replace("{dst}", it["dstName"])},
            {"role": "user", "content": usr_en.replace("{buffer}", it["inputText"]).replace("{force}", "true" if it["force"] else "false")},
        ]
        sample = {
            "id": it["id"],
            "sourceLang": it["sourceLang"],
            "targetLang": it["targetLang"],
            "buffer": it["inputText"],
            "force": bool(it["force"]),
            "gold_segments": [{"source": it["authoritativeSource"], "translation": ""}],
            "gold_remainder": it.get("incompleteTail", ""),
        }
        out.append({"id": it["id"], "messages": msgs, "sample": sample})
    return out


def build_l12_prompts(root: pathlib.Path) -> list[dict[str, Any]]:
    ds = json.loads((root / "eval" / "bench" / "datasets" / "learn-public-v1.json").read_text(encoding="utf-8"))
    out = []
    for it in ds["noteSentences"]:
        lang_tag = "und" if it.get("simulateUnd") else (it.get("lang") or "und")
        msgs = [
            {"role": "system", "content": LR.build_l12_system_prompt(it.get("explainLang") or "zh-CN")},
            {"role": "user", "content": LR.build_l12_user_prompt(it["text"], it["tr"], lang_tag)},
        ]
        out.append({"id": it["id"], "messages": msgs, "sample": it})
    return out


def build_pseg_stress60_prompts(stress_path: pathlib.Path) -> list[dict[str, Any]]:
    items = json.loads(stress_path.read_text(encoding="utf-8"))
    sys_en = (
        "You are the segmentation+translation stage of a live interpreter. Source language: {src}, target language: {dst}.\n"
        "Rules:\n"
        "1 Split only at semantically complete points; never inside a number; never between a title and a name; a.m./p.m./Mr./Dr. are not sentence ends.\n"
        "2 Do not split around a comma within one clause.\n"
        "3 Put a semantically incomplete tail in remainder, untranslated; when force=true, remainder MUST be empty.\n"
        "4 You may fix obvious recognition errors from context (homophones, proper nouns, numbers) without adding or dropping meaning.\n"
        "5 Output JSON only, nothing else: {\"segments\":[{\"source\":\"...\",\"translation\":\"...\"}],\"remainder\":\"\"}"
    )
    usr_en = "Finalized context (reference only, do not repeat):\n{ctx}\n\nText to process:\n{buffer}\n\nForce finalize: {force}"
    sys_zh = (
        "你是实时听译系统的语义分句与翻译阶段。源语言：{src}，目标语言：{dst}。\n"
        "规则：\n"
        "1 只在语义完整的句子边界切分；严禁在数字中间切分；严禁在称谓与人名之间切分；a.m./p.m./Mr./Dr. 不是句末。\n"
        "2 同一从句内的逗号处不要切分。\n"
        "3 语义尚未说完的尾部原样放进 remainder，不要翻译；当 force=true 时 remainder 必须为空字符串。\n"
        "4 可结合上下文修正明显的语音识别同音错字、专名或数字，但不得增删原意。\n"
        "5 仅输出合法 JSON，不要其他任何文字：{\"segments\":[{\"source\":\"...\",\"translation\":\"...\"}],\"remainder\":\"\"}"
    )
    usr_zh = "已确认上下文（仅供参考，禁止复述）：\n{ctx}\n\n待处理文本：\n{buffer}\n\n强制收尾（force）：{force}"
    out = []
    for s in items:
        ctx_text = "\n".join(
            f"- [{'me' if c['who'] == 'me' else 'them'}] {c['text']}" + (f"  => {c['tr']}" if c.get("tr") else "")
            for c in (s.get("context") or [])
        )
        if s.get("templateLang") == "zh":
            sp = sys_zh.replace("{src}", s["srcName"]).replace("{dst}", s["dstName"])
            up = usr_zh.replace("{ctx}", ctx_text).replace("{buffer}", s["buffer"]).replace("{force}", "true" if s["force"] else "false")
        else:
            sp = sys_en.replace("{src}", s["srcName"]).replace("{dst}", s["dstName"])
            up = usr_en.replace("{ctx}", ctx_text).replace("{buffer}", s["buffer"]).replace("{force}", "true" if s["force"] else "false")
        out.append({"id": s["id"], "messages": [{"role": "system", "content": sp}, {"role": "user", "content": up}], "sample": s})
    return out


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--mlx-dir", required=True, help="Path to converted MLX quantized model dir")
    ap.add_argument("--task", required=True, choices=["pseg", "pseg_stress60", "l12"])
    ap.add_argument("--stress60", default="", help="Path to pseg_stress60.json when --task=pseg_stress60")
    ap.add_argument("--out", required=True, help="Output JSON path")
    args = ap.parse_args()

    root = pathlib.Path(__file__).resolve().parents[3]
    if args.task == "pseg":
        prompts = build_pseg_m2_prompts(root)
        score_task = "pseg"
    elif args.task == "pseg_stress60":
        prompts = build_pseg_stress60_prompts(pathlib.Path(args.stress60))
        score_task = "pseg"
    else:
        prompts = build_l12_prompts(root)
        score_task = "l12"
    res = bench_mlx_model(pathlib.Path(args.mlx_dir), score_task, prompts)
    payload = {
        "schema": "belliedmonkey.bel416-mac-mlx-bench.v1",
        "timestampUtc": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "machine": subprocess.getoutput("sysctl -n machdep.cpu.brand_string").strip(),
        "ramGb": round(int(subprocess.getoutput("sysctl -n hw.memsize").strip()) / (1024 ** 3), 1),
        "task": args.task,
        "summary": res["summary"],
        "records": res["records"],
    }
    pathlib.Path(args.out).write_text(json.dumps(payload, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(json.dumps(payload["summary"], indent=2, ensure_ascii=False))


if __name__ == "__main__":
    main()
