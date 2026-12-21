#!/usr/bin/env python3
"""BEL-465 Native Apple CoreML (.mlpackage) Export & M2 Pro Benchmark for Egret-Medium.

Converts `ds4sd/docling-layout-egret-medium` (Apache-2.0, HF DFineForObjectDetection)
to native Apple CoreML MLProgram `.mlpackage` artifacts with static 2D sinusoidal
position embeddings (zero dynamic Cos/Sin ops):
  1. FP16 (`egret_medium_fp16.mlpackage`)
  2. W8A16 linear symmetric per-channel INT8 weights (`egret_medium_w8a16_linear.mlpackage`, ~20 MB)
  3. W8A16 8-bit k-means palettized weights (`egret_medium_w8a16_palettize.mlpackage`, ~20 MB)

Measures disk footprint (MB), cold load (ms), ComputeUnit.ALL (ANE+GPU+CPU) P50/P90
latency (ms/page), and numerical parity (max box/prob error) against PyTorch FP32.

Usage:
  uv run --python 3.12 --with coremltools --with torch --with transformers --with numpy --with pillow \
      python3 eval/colab/bel465/export_coreml_egret.py
"""

from __future__ import annotations

import argparse
import json
import pathlib
import shutil
import time
from typing import Any

import coremltools as ct
import coremltools.optimize.coreml as cto
import numpy as np
from PIL import Image
import torch
from transformers import DFineForObjectDetection, RTDetrImageProcessor

REPO_ROOT = pathlib.Path(__file__).resolve().parents[3]
DEFAULT_WORK = REPO_ROOT / ".local" / "w3t5-work"
DEFAULT_HF_DIR = DEFAULT_WORK / "models" / "egret_medium_hf"
DEFAULT_OUT_DIR = DEFAULT_WORK / "models" / "coreml"
DEFAULT_SAMPLE_IMG = DEFAULT_WORK / "d2_images" / "stress" / "stress-03-en-2col-span-table-formula.png"
DEFAULT_REPORT = DEFAULT_WORK / "coreml_egret_bench.json"


class StaticPosEmbed(torch.nn.Module):
    """Precomputed constant 2D sinusoidal embedding eliminating dynamic Cos/Sin ops."""

    def __init__(self, cached: torch.Tensor):
        super().__init__()
        self.register_buffer("pos", cached.detach().clone())

    def forward(self, width: Any, height: Any, device: Any, dtype: Any) -> torch.Tensor:
        return self.pos


def freeze_static_pos_embeddings(model: DFineForObjectDetection, sample_pv: torch.Tensor) -> int:
    """Replace every DFineSinePositionEmbedding with a constant buffer for fixed 640x640 input."""
    captured: list[tuple[str, torch.Tensor]] = []
    hooks = []
    for mod_name, mod in model.named_modules():
        if mod.__class__.__name__ == "DFineSinePositionEmbedding":
            def _make_hook(path_str: str):
                def _hook(_m: Any, _inp: Any, out: torch.Tensor) -> None:
                    captured.append((path_str, out.detach().clone()))
                return _hook
            hooks.append(mod.register_forward_hook(_make_hook(mod_name)))
    with torch.no_grad():
        _ = model(pixel_values=sample_pv)
    for h in hooks:
        h.remove()
    for path_str, tensor in captured:
        parts = path_str.split(".")
        parent: Any = model
        for p in parts[:-1]:
            parent = getattr(parent, p)
        setattr(parent, parts[-1], StaticPosEmbed(tensor))
    return len(captured)


class EgretCoreMLWrapper(torch.nn.Module):
    def __init__(self, model: DFineForObjectDetection):
        super().__init__()
        self.model = model

    def forward(self, pixel_values: torch.Tensor) -> tuple[torch.Tensor, torch.Tensor]:
        out = self.model(pixel_values=pixel_values)
        return out.logits, out.pred_boxes


def dir_size_bytes(path: pathlib.Path) -> int:
    if path.is_file():
        return path.stat().st_size
    return sum(p.stat().st_size for p in path.rglob("*") if p.is_file())


def inspect_mil_ops(mlmodel: ct.models.MLModel) -> dict[str, Any]:
    prog = getattr(mlmodel, "_mil_program", None)
    op_counts: dict[str, int] = {}
    if prog is not None and "main" in prog.functions:
        for op in prog.functions["main"].operations:
            op_counts[op.op_type] = op_counts.get(op.op_type, 0) + 1
    else:
        spec = mlmodel.get_spec()
        if spec.WhichOneof("Type") == "mlProgram":
            for fn in spec.mlProgram.functions.values():
                for blk in fn.block_specializations.values():
                    for op in blk.operations:
                        op_counts[op.type] = op_counts.get(op.type, 0) + 1
    cos_sin = {k: v for k, v in op_counts.items() if k.lower() in ("cos", "sin", "sincos")}
    top_ops = sorted(op_counts.items(), key=lambda kv: -kv[1])[:12]
    return {
        "total_ops": sum(op_counts.values()),
        "cos_sin_ops": cos_sin,
        "top_ops": dict(top_ops),
    }


def save_clean_package(mlmodel: ct.models.MLModel, dst: pathlib.Path) -> None:
    if dst.exists():
        shutil.rmtree(dst)
    mlmodel.save(str(dst))


def compute_reference(model_src: str, sample_imgs: list[pathlib.Path]) -> dict[str, Any]:
    proc = RTDetrImageProcessor.from_pretrained(model_src)
    pt_model = DFineForObjectDetection.from_pretrained(model_src).eval()
    refs = []
    for img_path in sample_imgs:
        img = Image.open(img_path).convert("RGB")
        inputs = proc(images=[img], return_tensors="pt")
        pv = inputs["pixel_values"]
        with torch.no_grad():
            out = pt_model(pixel_values=pv)
        refs.append({
            "image": str(img_path),
            "pv": pv.numpy().astype(np.float32),
            "logits": out.logits.numpy().astype(np.float32),
            "boxes": out.pred_boxes.numpy().astype(np.float32),
        })
    return {"model": pt_model, "processor": proc, "refs": refs}


def export_packages(
    pt_model: DFineForObjectDetection,
    sample_pv: np.ndarray,
    out_dir: pathlib.Path,
    target_name: str,
    include_palettize: bool,
) -> dict[str, Any]:
    out_dir.mkdir(parents=True, exist_ok=True)
    pv_t = torch.from_numpy(sample_pv)

    # Verify PyTorch output before & after static pos-embedding patch
    with torch.no_grad():
        ref_out = pt_model(pixel_values=pv_t)
        ref_logits = ref_out.logits.numpy()
        ref_boxes = ref_out.pred_boxes.numpy()

    frozen_count = freeze_static_pos_embeddings(pt_model, pv_t)
    wrapper = EgretCoreMLWrapper(pt_model).eval()
    with torch.no_grad():
        if hasattr(torch.jit, "trace"):
            traced_or_ep = torch.jit.trace(wrapper, (pv_t,), check_trace=False)
            t_logits, t_boxes = traced_or_ep(pv_t)
            trace_mode = "torch.jit.trace"
        else:
            import torch.nn.functional as F
            import transformers.models.d_fine.modeling_d_fine as dfine_mod
            orig_check = getattr(dfine_mod, "torch_compilable_check", None)
            orig_linear = F.linear

            def _coreml_safe_linear(inp: torch.Tensor, weight: torch.Tensor, bias: torch.Tensor | None = None) -> torch.Tensor:
                if weight.ndim == 1:
                    out = (inp * weight).sum(dim=-1)
                    return out + bias if bias is not None else out
                return orig_linear(inp, weight, bias)

            if orig_check is not None:
                dfine_mod.torch_compilable_check = lambda *_a, **_kw: None
            F.linear = _coreml_safe_linear
            try:
                traced_or_ep = torch.export.export(wrapper, (pv_t,)).run_decompositions({})
            finally:
                F.linear = orig_linear
                if orig_check is not None:
                    dfine_mod.torch_compilable_check = orig_check
            t_logits, t_boxes = traced_or_ep.module()(pv_t)
            trace_mode = "torch.export.export"
        trace_box_diff = float(np.max(np.abs(t_boxes.numpy() - ref_boxes)))
        trace_logit_diff = float(np.max(np.abs(t_logits.numpy() - ref_logits)))
    print(
        f"[{trace_mode}] froze {frozen_count} DFineSinePositionEmbedding(s) | "
        f"max_box_diff={trace_box_diff:.7f} max_logit_diff={trace_logit_diff:.7f}",
        flush=True,
    )

    target_map = {
        "ios16": ct.target.iOS16,
        "ios17": ct.target.iOS17,
        "ios18": ct.target.iOS18,
    }
    deploy_target = target_map[target_name]

    t0 = time.perf_counter()
    fp16_model = ct.convert(
        traced_or_ep,
        convert_to="mlprogram",
        inputs=[ct.TensorType(name="pixel_values", shape=(1, 3, 640, 640), dtype=np.float32)],
        outputs=[ct.TensorType(name="logits"), ct.TensorType(name="pred_boxes")],
        compute_precision=ct.precision.FLOAT16,
        minimum_deployment_target=deploy_target,
        skip_model_load=True,
    )
    conv_s = round(time.perf_counter() - t0, 2)
    mil_info = inspect_mil_ops(fp16_model)
    if mil_info["cos_sin_ops"]:
        raise RuntimeError(f"Dynamic Cos/Sin ops remained in CoreML MIL graph: {mil_info['cos_sin_ops']}")
    print(
        f"[convert] MLProgram FP16 ({target_name}) in {conv_s}s | "
        f"total_ops={mil_info['total_ops']} | cos_sin={mil_info['cos_sin_ops']}",
        flush=True,
    )

    artifacts: dict[str, Any] = {}

    fp16_path = out_dir / "egret_medium_fp16.mlpackage"
    save_clean_package(fp16_model, fp16_path)
    fp16_mb = round(dir_size_bytes(fp16_path) / (1024 * 1024), 2)
    print(f"[saved] {fp16_path.name}: {fp16_mb} MB", flush=True)
    artifacts["fp16"] = {
        "path": str(fp16_path),
        "size_mb": fp16_mb,
        "convert_sec": conv_s,
        "mil": mil_info,
    }

    # W8A16: 8-bit linear symmetric per-channel weight quantization
    t1 = time.perf_counter()
    lin_cfg = cto.OptimizationConfig(
        global_config=cto.OpLinearQuantizerConfig(
            mode="linear_symmetric",
            dtype="int8",
            granularity="per_channel",
            weight_threshold=512,
        )
    )
    w8_lin_model = cto.linear_quantize_weights(fp16_model, config=lin_cfg)
    w8_lin_path = out_dir / "egret_medium_w8a16_linear.mlpackage"
    save_clean_package(w8_lin_model, w8_lin_path)
    w8_lin_mb = round(dir_size_bytes(w8_lin_path) / (1024 * 1024), 2)
    w8_lin_mil = inspect_mil_ops(w8_lin_model)
    print(
        f"[saved] {w8_lin_path.name}: {w8_lin_mb} MB (quantize {time.perf_counter() - t1:.2f}s)",
        flush=True,
    )
    artifacts["w8a16_linear"] = {
        "path": str(w8_lin_path),
        "size_mb": w8_lin_mb,
        "mil": w8_lin_mil,
    }

    # W8A16: 8-bit palettization (skip ops consuming non-finite mask consts to prevent NaN LUTs)
    if include_palettize:
        t2 = time.perf_counter()
        try:
            import sklearn  # noqa: F401
            pal_mode = "kmeans"
        except ImportError:
            pal_mode = "uniform"

        skip_op_configs: dict[str, Any] = {}
        prog = getattr(fp16_model, "_mil_program", None)
        if prog is not None and "main" in prog.functions:
            for op in prog.functions["main"].operations:
                if op.op_type == "const" and op.val is not None:
                    arr = np.asarray(op.val.val)
                    if np.issubdtype(arr.dtype, np.floating) and not np.all(np.isfinite(arr)):
                        skip_op_configs[op.name] = None
                        for child in op.outputs[0].child_ops:
                            skip_op_configs[child.name] = None

        pal_cfg = cto.OptimizationConfig(
            global_config=cto.OpPalettizerConfig(
                mode=pal_mode,
                nbits=8,
                granularity="per_tensor",
                weight_threshold=512,
            ),
            op_name_configs=skip_op_configs,
        )
        w8_pal_model = cto.palettize_weights(fp16_model, config=pal_cfg)
        w8_pal_path = out_dir / "egret_medium_w8a16_palettize.mlpackage"
        save_clean_package(w8_pal_model, w8_pal_path)
        w8_pal_mb = round(dir_size_bytes(w8_pal_path) / (1024 * 1024), 2)
        w8_pal_mil = inspect_mil_ops(w8_pal_model)
        print(
            f"[saved] {w8_pal_path.name}: {w8_pal_mb} MB (palettize/{pal_mode} skipped={len(skip_op_configs)} {time.perf_counter() - t2:.2f}s)",
            flush=True,
        )
        artifacts["w8a16_palettize"] = {
            "path": str(w8_pal_path),
            "size_mb": w8_pal_mb,
            "mode": pal_mode,
            "mil": w8_pal_mil,
        }

    return {
        "target": target_name,
        "frozen_pos_embeds": frozen_count,
        "trace_max_box_diff": round(trace_box_diff, 7),
        "trace_max_logit_diff": round(trace_logit_diff, 7),
        "artifacts": artifacts,
    }


def benchmark_package(
    pkg_path: pathlib.Path,
    refs: list[dict[str, Any]],
    compute_units_name: str,
    warmup: int,
    runs: int,
) -> dict[str, Any]:
    cu_map = {
        "ALL": ct.ComputeUnit.ALL,
        "CPU_AND_NE": ct.ComputeUnit.CPU_AND_NE,
        "CPU_AND_GPU": ct.ComputeUnit.CPU_AND_GPU,
        "CPU_ONLY": ct.ComputeUnit.CPU_ONLY,
    }
    cu = cu_map[compute_units_name]

    t_load0 = time.perf_counter()
    mlmodel = ct.models.MLModel(str(pkg_path), compute_units=cu)
    cold_load_ms = (time.perf_counter() - t_load0) * 1000.0

    # First call (often includes first-run graph specialization)
    inp0 = {"pixel_values": refs[0]["pv"]}
    t_first0 = time.perf_counter()
    _ = mlmodel.predict(inp0)
    first_predict_ms = (time.perf_counter() - t_first0) * 1000.0

    # Warmup
    for _ in range(max(0, warmup - 1)):
        _ = mlmodel.predict(inp0)

    # Timed runs
    latencies_ms: list[float] = []
    for _ in range(runs):
        t0 = time.perf_counter()
        _ = mlmodel.predict(inp0)
        latencies_ms.append((time.perf_counter() - t0) * 1000.0)

    lat_arr = np.asarray(latencies_ms, dtype=np.float64)

    # Numerical parity across all reference pages (DETR set-matched, permutation-invariant)
    def iou_cxcywh(a: np.ndarray, b: np.ndarray) -> float:
        ax1, ay1, ax2, ay2 = a[0] - a[2] / 2.0, a[1] - a[3] / 2.0, a[0] + a[2] / 2.0, a[1] + a[3] / 2.0
        bx1, by1, bx2, by2 = b[0] - b[2] / 2.0, b[1] - b[3] / 2.0, b[0] + b[2] / 2.0, b[1] + b[3] / 2.0
        ix = max(0.0, min(ax2, bx2) - max(ax1, bx1))
        iy = max(0.0, min(ay2, by2) - max(ay1, by1))
        inter = ix * iy
        union = max((ax2 - ax1) * (ay2 - ay1) + (bx2 - bx1) * (by2 - by1) - inter, 1e-9)
        return float(inter / union)

    parity_pages = []
    worst_matched_box_diff = 0.0
    worst_matched_score_diff = 0.0
    min_matched_iou = 1.0
    total_pt_dets = 0
    total_matched_dets = 0
    total_nan_count = 0

    for ref in refs:
        out = mlmodel.predict({"pixel_values": ref["pv"]})
        cm_logits = np.asarray(out["logits"], dtype=np.float32)
        cm_boxes = np.asarray(out["pred_boxes"], dtype=np.float32)
        pt_logits = ref["logits"]
        pt_boxes = ref["boxes"]

        nan_cnt = int(np.isnan(cm_logits).sum() + np.isnan(cm_boxes).sum())
        total_nan_count += nan_cnt

        pt_probs = 1.0 / (1.0 + np.exp(-np.clip(pt_logits[0], -50.0, 50.0)))
        cm_probs = 1.0 / (1.0 + np.exp(-np.clip(cm_logits[0], -50.0, 50.0)))
        pt_scores = pt_probs.max(axis=-1)
        pt_cls = pt_probs.argmax(axis=-1)
        cm_scores = cm_probs.max(axis=-1)
        cm_cls = cm_probs.argmax(axis=-1)

        pt_keep = np.where(pt_scores >= 0.35)[0]
        cm_keep = np.where(cm_scores >= 0.35)[0]
        total_pt_dets += len(pt_keep)

        page_max_bdiff = 0.0
        page_max_sdiff = 0.0
        page_min_iou = 1.0
        matched = 0
        if nan_cnt == 0 and len(cm_keep) > 0:
            for gi in pt_keep:
                best_j = -1
                best_iou = -1.0
                for cj in cm_keep:
                    if cm_cls[cj] == pt_cls[gi]:
                        v = iou_cxcywh(pt_boxes[0, gi], cm_boxes[0, cj])
                        if v > best_iou:
                            best_iou = v
                            best_j = int(cj)
                if best_j >= 0 and best_iou >= 0.5:
                    matched += 1
                    bdiff = float(np.max(np.abs(pt_boxes[0, gi] - cm_boxes[0, best_j])))
                    sdiff = float(abs(pt_scores[gi] - cm_scores[best_j]))
                    page_max_bdiff = max(page_max_bdiff, bdiff)
                    page_max_sdiff = max(page_max_sdiff, sdiff)
                    page_min_iou = min(page_min_iou, best_iou)
        else:
            page_min_iou = 0.0

        total_matched_dets += matched
        worst_matched_box_diff = max(worst_matched_box_diff, page_max_bdiff)
        worst_matched_score_diff = max(worst_matched_score_diff, page_max_sdiff)
        min_matched_iou = min(min_matched_iou, page_min_iou)

        parity_pages.append({
            "image": pathlib.Path(ref["image"]).name,
            "nan_count": nan_cnt,
            "matched": f"{matched}/{len(pt_keep)}",
            "cm_dets_ge_035": int(len(cm_keep)),
            "pt_dets_ge_035": int(len(pt_keep)),
            "matched_box_max_diff": round(page_max_bdiff, 6),
            "matched_score_max_diff": round(page_max_sdiff, 5),
            "min_matched_iou": round(page_min_iou, 5),
            "cm_top5_scores": [round(float(x), 4) for x in np.sort(np.nan_to_num(cm_scores, nan=-1.0))[::-1][:5]],
            "pt_top5_scores": [round(float(x), 4) for x in np.sort(pt_scores)[::-1][:5]],
        })

    size_mb = round(dir_size_bytes(pkg_path) / (1024 * 1024), 2)
    weight_bin = pkg_path / "Data" / "com.apple.CoreML" / "weights" / "weight.bin"
    weight_mb = round(weight_bin.stat().st_size / (1024 * 1024), 2) if weight_bin.exists() else None

    return {
        "package": pkg_path.name,
        "path": str(pkg_path),
        "compute_units": compute_units_name,
        "size_mb": size_mb,
        "weight_bin_mb": weight_mb,
        "cold_load_ms": round(cold_load_ms, 2),
        "first_predict_ms": round(first_predict_ms, 2),
        "runs": runs,
        "p50_ms": round(float(np.percentile(lat_arr, 50)), 2),
        "p90_ms": round(float(np.percentile(lat_arr, 90)), 2),
        "mean_ms": round(float(np.mean(lat_arr)), 2),
        "min_ms": round(float(np.min(lat_arr)), 2),
        "max_ms": round(float(np.max(lat_arr)), 2),
        "nan_count": total_nan_count,
        "matched_dets": f"{total_matched_dets}/{total_pt_dets}",
        "worst_matched_box_max_diff": round(worst_matched_box_diff, 6),
        "worst_matched_score_max_diff": round(worst_matched_score_diff, 5),
        "min_matched_iou": round(min_matched_iou, 5),
        "parity_pages": parity_pages,
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Export & benchmark Egret-Medium native CoreML .mlpackage")
    parser.add_argument("--model", type=str, default=str(DEFAULT_HF_DIR if DEFAULT_HF_DIR.exists() else "ds4sd/docling-layout-egret-medium"))
    parser.add_argument("--out-dir", type=pathlib.Path, default=DEFAULT_OUT_DIR)
    parser.add_argument("--report", type=pathlib.Path, default=DEFAULT_REPORT)
    parser.add_argument("--target", choices=["ios16", "ios17", "ios18"], default="ios18")
    parser.add_argument("--compute-units", nargs="+", default=["ALL", "CPU_AND_GPU", "CPU_AND_NE"])
    parser.add_argument("--warmup", type=int, default=5)
    parser.add_argument("--runs", type=int, default=30)
    parser.add_argument("--export-only", action="store_true")
    parser.add_argument("--bench-only", action="store_true")
    parser.add_argument("--no-palettize", action="store_true")
    args = parser.parse_args(argv)

    stress_dir = DEFAULT_WORK / "d2_images" / "stress"
    sample_imgs = [
        stress_dir / "stress-03-en-2col-span-table-formula.png",
        stress_dir / "stress-06-ja-vertical-sidebar-horiz.png",
        stress_dir / "stress-07-dark-ide-split.png",
    ]
    sample_imgs = [p for p in sample_imgs if p.exists()]
    if not sample_imgs:
        sample_imgs = [DEFAULT_SAMPLE_IMG]

    ref_bundle = compute_reference(args.model, sample_imgs)
    report: dict[str, Any] = {}
    if args.bench_only and args.report.exists():
        report = json.loads(args.report.read_text(encoding="utf-8"))

    if not args.bench_only:
        exp_info = export_packages(
            ref_bundle["model"],
            ref_bundle["refs"][0]["pv"],
            args.out_dir,
            target_name=args.target,
            include_palettize=(not args.no_palettize),
        )
        report["export"] = exp_info

    if not args.export_only:
        pkg_names = [
            "egret_medium_fp16.mlpackage",
            "egret_medium_w8a16_linear.mlpackage",
            "egret_medium_w8a16_palettize.mlpackage",
        ]
        bench_results = []
        for fn in pkg_names:
            pkg = args.out_dir / fn
            if not pkg.exists():
                continue
            for cu_name in args.compute_units:
                try:
                    res = benchmark_package(
                        pkg,
                        ref_bundle["refs"],
                        compute_units_name=cu_name,
                        warmup=args.warmup,
                        runs=args.runs,
                    )
                    bench_results.append(res)
                    print(
                        f"[bench] {fn:36s} {cu_name:11s} | {res['size_mb']:5.2f} MB | "
                        f"load={res['cold_load_ms']:6.1f}ms | P50={res['p50_ms']:5.2f}ms P90={res['p90_ms']:5.2f}ms | "
                        f"matched={res['matched_dets']} box_err={res['worst_matched_box_max_diff']:.5f} "
                        f"min_iou={res['min_matched_iou']:.4f} nan={res['nan_count']}",
                        flush=True,
                    )
                except Exception as exc:
                    err_rec = {"package": fn, "compute_units": cu_name, "error": f"{type(exc).__name__}: {exc}"}
                    bench_results.append(err_rec)
                    print(f"[bench] {fn:36s} {cu_name:11s} FAIL: {err_rec['error']}", flush=True)
        report["bench"] = bench_results

    args.report.parent.mkdir(parents=True, exist_ok=True)
    args.report.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    print(f"REPORT_WRITTEN: {args.report}", flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
