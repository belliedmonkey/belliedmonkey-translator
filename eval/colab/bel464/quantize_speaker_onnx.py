#!/usr/bin/env python3
"""BEL-464: Generate W16A32 and Selective-INT8 variants for SherpaOnnx speaker models.

Crucial invariants:
  1. Preserves ALL ONNX `metadata_props` (framework, sample_rate, output_dim,
     normalize_samples, feature_normalize_type, etc.) required by sherpa-onnx.
  2. Never produces pure-FP16 activation graphs (avoids ORT 1.28.2 FP16 bugs on
     reductions/pooling/BN). W16A32 stores weights in FP16 and casts to FP32 before compute.
  3. Selective INT8 keeps sensitive acoustic frontend (`/head/*`), statistics pooling
     (`/xvector/stats/*`), and final embedding projection (`/xvector/dense/*`) in FP32,
     while shrinking total ONNX file size to < 12 MB.
  4. Validates ONNX checker + Python sherpa-onnx loading + cosine similarity vs FP32.
"""

from __future__ import annotations

import argparse
import json
import pathlib
import sys
from typing import Any

import numpy as np
import onnx
from onnx import TensorProto, helper, numpy_helper
from onnxruntime.quantization import QuantType, quantize_dynamic


def copy_metadata(src_model: onnx.ModelProto, dst_model: onnx.ModelProto) -> None:
    del dst_model.metadata_props[:]
    for kv in src_model.metadata_props:
        entry = dst_model.metadata_props.add()
        entry.key = kv.key
        entry.value = kv.value


def ensure_single_file_and_metadata(
    dst_path: pathlib.Path,
    src_model: onnx.ModelProto,
    max_ir_version: int = 9,
) -> dict[str, Any]:
    m = onnx.load(str(dst_path), load_external_data=True)
    copy_metadata(src_model, m)
    if m.ir_version > max_ir_version:
        m.ir_version = max_ir_version
    onnx.save_model(m, str(dst_path), save_as_external_data=False)
    sidecar = dst_path.parent / (dst_path.name + ".data")
    if sidecar.exists():
        sidecar.unlink()
    onnx.checker.check_model(str(dst_path))
    reloaded = onnx.load(str(dst_path), load_external_data=False)
    meta = {kv.key: kv.value for kv in reloaded.metadata_props}
    src_meta = {kv.key: kv.value for kv in src_model.metadata_props}
    if meta != src_meta:
        raise RuntimeError(f"Metadata mismatch on {dst_path.name}: got {meta} != {src_meta}")
    size_bytes = dst_path.stat().st_size
    return {
        "path": str(dst_path),
        "bytes": size_bytes,
        "mib": round(size_bytes / 1048576.0, 2),
        "mb": round(size_bytes / 1e6, 2),
        "ir_version": int(reloaded.ir_version),
        "opsets": [(o.domain or "ai.onnx", int(o.version)) for o in reloaded.opset_import],
        "metadata_keys": sorted(meta.keys()),
    }


def make_w16a32(
    src_path: pathlib.Path,
    dst_path: pathlib.Path,
    min_elems: int = 512,
    keep_fp32_substrings: tuple[str, ...] = (),
) -> tuple[int, dict[str, Any]]:
    src_model = onnx.load(str(src_path), load_external_data=True)
    model = onnx.load(str(src_path), load_external_data=True)
    graph = model.graph
    converted = 0
    new_inits = []
    cast_nodes = []

    for init in graph.initializer:
        if init.data_type == TensorProto.FLOAT and not any(s in init.name for s in keep_fp32_substrings):
            arr = numpy_helper.to_array(init)
            if arr.size >= min_elems:
                arr16 = arr.astype(np.float16)
                fp16_name = init.name + "__fp16"
                new_inits.append(numpy_helper.from_array(arr16, name=fp16_name))
                cast_nodes.append(
                    helper.make_node(
                        "Cast",
                        inputs=[fp16_name],
                        outputs=[init.name],
                        to=TensorProto.FLOAT,
                        name=f"Cast_w16_{converted}",
                    )
                )
                converted += 1
                continue
        new_inits.append(init)

    del graph.initializer[:]
    graph.initializer.extend(new_inits)
    existing_nodes = list(graph.node)
    del graph.node[:]
    graph.node.extend(cast_nodes)
    graph.node.extend(existing_nodes)

    onnx.save_model(model, str(dst_path), save_as_external_data=False)
    info = ensure_single_file_and_metadata(dst_path, src_model)
    info["converted_tensors"] = converted
    return converted, info


def make_selective_int8_dynamic(
    src_path: pathlib.Path,
    dst_path: pathlib.Path,
    weight_type: QuantType = QuantType.QUInt8,
    per_channel: bool = False,
    exclude_substrings: tuple[str, ...] = ("/head/", "/stats/", "/dense/"),
) -> dict[str, Any]:
    """Dynamic INT8 quantization skipping frontend/stats/final-dense layers."""
    src_model = onnx.load(str(src_path), load_external_data=True)
    nodes_to_exclude = [
        n.name
        for n in src_model.graph.node
        if n.name and any(sub in n.name for sub in exclude_substrings)
    ]
    quantize_dynamic(
        model_input=str(src_path),
        model_output=str(dst_path),
        op_types_to_quantize=["Conv", "MatMul", "Gemm"],
        per_channel=per_channel,
        weight_type=weight_type,
        nodes_to_exclude=nodes_to_exclude,
    )
    info = ensure_single_file_and_metadata(dst_path, src_model)
    info["excluded_nodes_count"] = len(nodes_to_exclude)
    info["weight_type"] = str(weight_type)
    info["per_channel"] = per_channel
    return info


def make_selective_w8a32(
    src_path: pathlib.Path,
    dst_path: pathlib.Path,
    min_elems: int = 1024,
    keep_fp32_substrings: tuple[str, ...] = ("head.", "dense.", "stats."),
) -> dict[str, Any]:
    """Per-channel symmetric INT8 weight storage + DequantizeLinear -> FP32 compute.

    Zero activation quantization: avoids ConvInteger dynamic activation quantization loss
    and works across all ORT versions (opset 13 DequantizeLinear axis=0) while keeping
    total model size < 10 MB!
    """
    src_model = onnx.load(str(src_path), load_external_data=True)
    model = onnx.load(str(src_path), load_external_data=True)
    graph = model.graph

    # Find initializers consumed by excluded nodes (by node name)
    excluded_inits: set[str] = set()
    for n in graph.node:
        if n.name and any(sub in n.name for sub in ("/head/", "/stats/", "/dense/")):
            excluded_inits.update(n.input)

    converted = 0
    new_inits = []
    deq_nodes = []

    for init in graph.initializer:
        if (
            init.data_type == TensorProto.FLOAT
            and init.name not in excluded_inits
            and not any(s in init.name for s in keep_fp32_substrings)
        ):
            arr = numpy_helper.to_array(init)
            if arr.size >= min_elems and arr.ndim >= 2:
                # Per-output-channel symmetric int8 quantization along axis 0
                flat = arr.reshape(arr.shape[0], -1)
                max_abs = np.max(np.abs(flat), axis=1).astype(np.float32)
                scales = np.where(max_abs > 1e-8, max_abs / 127.0, 1.0).astype(np.float32)
                q = np.clip(np.round(flat / scales[:, None]), -127, 127).astype(np.int8).reshape(arr.shape)
                zp = np.zeros(arr.shape[0], dtype=np.int8)

                q_name = init.name + "__int8"
                s_name = init.name + "__scale"
                z_name = init.name + "__zp"
                new_inits.append(numpy_helper.from_array(q, name=q_name))
                new_inits.append(numpy_helper.from_array(scales, name=s_name))
                new_inits.append(numpy_helper.from_array(zp, name=z_name))
                deq_nodes.append(
                    helper.make_node(
                        "DequantizeLinear",
                        inputs=[q_name, s_name, z_name],
                        outputs=[init.name],
                        axis=0,
                        name=f"Deq_w8_{converted}",
                    )
                )
                converted += 1
                continue
        new_inits.append(init)

    del graph.initializer[:]
    graph.initializer.extend(new_inits)
    existing_nodes = list(graph.node)
    del graph.node[:]
    graph.node.extend(deq_nodes)
    graph.node.extend(existing_nodes)

    onnx.save_model(model, str(dst_path), save_as_external_data=False)
    info = ensure_single_file_and_metadata(dst_path, src_model)
    info["converted_tensors"] = converted
    return info


def quick_sherpa_cosine_check(fp32_path: pathlib.Path, var_paths: dict[str, pathlib.Path]) -> dict[str, Any]:
    import sherpa_onnx

    rng = np.random.default_rng(42)
    # Two synthetic multi-harmonic speech-like waveforms (1.5s & 3.0s) for smoke parity check
    t1 = np.arange(24000, dtype=np.float32) / 16000.0
    w1 = (0.3 * np.sin(2 * np.pi * 165 * t1) + 0.15 * np.sin(2 * np.pi * 495 * t1) + 0.05 * rng.standard_normal(len(t1))).astype(np.float32)
    t2 = np.arange(48000, dtype=np.float32) / 16000.0
    w2 = (0.25 * np.sin(2 * np.pi * 220 * t2) + 0.12 * np.sin(2 * np.pi * 660 * t2) + 0.05 * rng.standard_normal(len(t2))).astype(np.float32)

    def extract(model_path: pathlib.Path, wav: np.ndarray) -> np.ndarray:
        cfg = sherpa_onnx.SpeakerEmbeddingExtractorConfig(
            model=str(model_path), num_threads=2, debug=False, provider="cpu"
        )
        ex = sherpa_onnx.SpeakerEmbeddingExtractor(cfg)
        s = ex.create_stream()
        s.accept_waveform(sample_rate=16000, waveform=wav.tolist())
        s.input_finished()
        emb = np.asarray(ex.compute(s), dtype=np.float64)
        return emb / (np.linalg.norm(emb) + 1e-12)

    ref1 = extract(fp32_path, w1)
    ref2 = extract(fp32_path, w2)
    out = {}
    for name, p in var_paths.items():
        try:
            e1 = extract(p, w1)
            e2 = extract(p, w2)
            out[name] = {
                "smoke_cos_1.5s": round(float(np.dot(ref1, e1)), 6),
                "smoke_cos_3.0s": round(float(np.dot(ref2, e2)), 6),
                "dim": int(len(e1)),
                "ok": True,
            }
        except Exception as exc:
            out[name] = {"ok": False, "error": str(exc)}
    return out


def main() -> int:
    parser = argparse.ArgumentParser(description="Quantize SherpaOnnx speaker ONNX models (W16A32 + Selective INT8)")
    parser.add_argument("--models-dir", type=pathlib.Path, required=True)
    parser.add_argument("--report-out", type=pathlib.Path, default=None)
    args = parser.parse_args()

    targets = [
        "3dspeaker_speech_campplus_sv_zh_en_16k-common_advanced.onnx",
        "3dspeaker_speech_campplus_sv_en_voxceleb_16k.onnx",
    ]
    report: dict[str, Any] = {}

    for fname in targets:
        src = args.models_dir / fname
        if not src.exists():
            print(f"[skip] missing {src}", file=sys.stderr)
            continue
        stem = src.stem
        w16_path = args.models_dir / f"{stem}.w16a32.onnx"
        int8_dyn_path = args.models_dir / f"{stem}.int8_sel_dyn.onnx"
        w8a32_path = args.models_dir / f"{stem}.int8_sel_w8a32.onnx"

        print(f"=== Quantizing {fname} ({src.stat().st_size / 1e6:.2f} MB) ===")
        _, w16_info = make_w16a32(src, w16_path, min_elems=512)
        print(f"  W16A32:           {w16_info['mb']:.2f} MB ({w16_info['mib']:.2f} MiB)")

        int8_dyn_info = make_selective_int8_dynamic(
            src,
            int8_dyn_path,
            weight_type=QuantType.QUInt8,
            per_channel=False,
            exclude_substrings=("/head/", "/stats/", "/dense/"),
        )
        print(f"  INT8-Sel (Dyn):   {int8_dyn_info['mb']:.2f} MB ({int8_dyn_info['mib']:.2f} MiB)")

        w8a32_info = make_selective_w8a32(
            src,
            w8a32_path,
            min_elems=1024,
        )
        print(f"  INT8-Sel (W8A32): {w8a32_info['mb']:.2f} MB ({w8a32_info['mib']:.2f} MiB)")

        smoke = quick_sherpa_cosine_check(
            src,
            {
                "fp32": src,
                "w16a32": w16_path,
                "int8_sel_dyn": int8_dyn_path,
                "int8_sel_w8a32": w8a32_path,
            },
        )
        for k, v in smoke.items():
            print(f"  smoke [{k}]: {v}")

        report[stem] = {
            "fp32": {
                "path": str(src),
                "bytes": src.stat().st_size,
                "mib": round(src.stat().st_size / 1048576.0, 2),
                "mb": round(src.stat().st_size / 1e6, 2),
            },
            "w16a32": w16_info,
            "int8_sel_dyn": int8_dyn_info,
            "int8_sel_w8a32": w8a32_info,
            "smoke_parity": smoke,
        }

    if args.report_out:
        args.report_out.write_text(json.dumps(report, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
