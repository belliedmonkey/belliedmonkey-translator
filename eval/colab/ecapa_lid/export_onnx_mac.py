#!/usr/bin/env python3
"""BEL-454: Export fine-tuned BEL-412 v3 ECAPA-TDNN (12-lang LID) to ONNX (opset 17)
and run strict numerical parity checks across FP32 / FP16 / W16A32 / INT8 / CoreML.

Usage (offline after uv cache warm):
  uv run --offline --python 3.12 \
    --with torch --with onnx --with onnxruntime --with onnxconverter-common \
    --with onnxscript --with numpy --with coremltools \
    .local/bel454-ecapa-onnx/export_onnx_mac.py
"""

from __future__ import annotations

import argparse
import hashlib
import json
import pathlib
import sys
import time
import wave
import zipfile
from typing import Any

import coremltools as ct
import numpy as np
import onnx
import onnxruntime as ort
import torch
from onnx import TensorProto, helper, numpy_helper
from onnxconverter_common import float16 as occ_float16
from onnxruntime.quantization import QuantType, quantize_dynamic

REPO_ROOT = pathlib.Path("/Users/belliedmonkey/mobiletranslator")
ECAPA_CODE_DIR = REPO_ROOT / ".claude/worktrees/bel449-no-sa-design/eval/colab/ecapa_lid"
sys.path.insert(0, str(ECAPA_CODE_DIR))

from ecapa_frontend import compute_fbank_swift_exact  # noqa: E402
from ecapa_model import ECAPA12CoreMLWrapper, load_finetuned_checkpoint  # noqa: E402

DEFAULT_CKPT = REPO_ROOT / ".local/bel412-ecapa-work/ecapa_12lang_v3_best.pt"
DEFAULT_COREML = REPO_ROOT / ".local/bel412-ecapa-work/coreml_bundle_v3/SpeechBrainECAPAVoxLingua107.mlmodelc"
DEFAULT_OUT = REPO_ROOT / ".local/bel454-ecapa-onnx"
PACKB_DIR = REPO_ROOT / ".local/bel450-packb-work"

SYNTH_WINDOWS = (("0.5s", 51), ("1.0s", 101), ("2.0s", 201), ("4.0s", 401))

REAL_AUDIO_CASES = [
    ("conv12/s1.wav", "zh", ("zh", "en")),
    ("conv12/s2.wav", "en", ("zh", "en")),
    ("conv12/s3.wav", "zh", ("zh", "en")),
    ("conv12/s4.wav", "en", ("zh", "en")),
    ("jako_probe/JA01.wav", "ja", ("ja", "ko")),
    ("jako_probe/KO01.wav", "ko", ("ja", "ko")),
    ("thar_probe/th_1.wav", "th", ("th", "ar")),
    ("thar_probe/ar_1.wav", "ar", ("th", "ar")),
]


def sha256_file(path: pathlib.Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def zip_size_bytes(path: pathlib.Path, zip_path: pathlib.Path) -> int:
    with zipfile.ZipFile(zip_path, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=6) as zf:
        zf.write(path, arcname=path.name)
    return zip_path.stat().st_size


def load_wav_16k_mono(path: pathlib.Path) -> np.ndarray:
    with wave.open(str(path), "rb") as wf:
        ch = wf.getnchannels()
        sw = wf.getsampwidth()
        sr = wf.getframerate()
        n_frames = wf.getnframes()
        raw = wf.readframes(n_frames)
    if sw != 2:
        raise ValueError(f"Unsupported sample width {sw} in {path}")
    arr = np.frombuffer(raw, dtype=np.int16).astype(np.float32) / 32768.0
    if ch > 1:
        arr = arr.reshape(-1, ch)[:, 0]
    if sr != 16000:
        n_out = int(round(len(arr) * 16000.0 / sr))
        x_old = np.linspace(0.0, 1.0, len(arr), dtype=np.float64)
        x_new = np.linspace(0.0, 1.0, n_out, dtype=np.float64)
        arr = np.interp(x_new, x_old, arr).astype(np.float32)
    return arr


def make_synth_input(frames: int) -> np.ndarray:
    idx_arr = np.arange(frames * 60, dtype=np.float32)
    return (np.sin(idx_arr * np.float32(0.017)) * np.float32(12.0) - np.float32(20.0)).reshape(1, frames, 60)


def ensure_single_file_onnx(path: pathlib.Path, target_ir_version: int = 9, fix_output_batch1: bool = True) -> dict[str, Any]:
    """Ensure self-contained single-file ONNX with compatible IR version and check validity."""
    model = onnx.load(str(path), load_external_data=True)
    if model.ir_version > target_ir_version:
        model.ir_version = target_ir_version
    if fix_output_batch1 and model.graph.output:
        out0_shape = model.graph.output[0].type.tensor_type.shape
        if len(out0_shape.dim) == 2 and out0_shape.dim[1].dim_value == 12:
            out0_shape.dim[0].ClearField("dim_param")
            out0_shape.dim[0].dim_value = 1
    onnx.save_model(model, str(path), save_as_external_data=False)
    # Remove any external .data sidecar if one was emitted
    sidecar = path.parent / (path.name + ".data")
    if sidecar.exists():
        sidecar.unlink()
    onnx.checker.check_model(str(path))
    reloaded = onnx.load(str(path), load_external_data=False)
    external_inits = [t.name for t in reloaded.graph.initializer if t.data_location == TensorProto.EXTERNAL]
    if external_inits:
        raise RuntimeError(f"{path.name} still has external initializers: {external_inits[:5]}")
    op_counts: dict[str, int] = {}
    for node in reloaded.graph.node:
        op_counts[node.op_type] = op_counts.get(node.op_type, 0) + 1
    return {
        "irVersion": int(reloaded.ir_version),
        "opsets": [(o.domain or "ai.onnx", int(o.version)) for o in reloaded.opset_import],
        "numNodes": len(reloaded.graph.node),
        "numInitializers": len(reloaded.graph.initializer),
        "opTypes": dict(sorted(op_counts.items())),
        "inputs": [
            {
                "name": inp.name,
                "elemType": int(inp.type.tensor_type.elem_type),
                "shape": [
                    (d.dim_param if d.dim_param else int(d.dim_value))
                    for d in inp.type.tensor_type.shape.dim
                ],
            }
            for inp in reloaded.graph.input
        ],
        "outputs": [
            {
                "name": out.name,
                "elemType": int(out.type.tensor_type.elem_type),
                "shape": [
                    (d.dim_param if d.dim_param else int(d.dim_value))
                    for d in out.type.tensor_type.shape.dim
                ],
            }
            for out in reloaded.graph.output
        ],
    }


def make_fp16_weight_only_fp32_compute(
    src_path: pathlib.Path,
    dst_path: pathlib.Path,
    min_elems: int = 1024,
    keep_fp32_substrings: tuple[str, ...] = (),
) -> int:
    """Store large FP32 initializers (>= min_elems) as FP16 with Cast(FP16->FP32) into FP32 compute.

    Cuts on-disk/download size ~50% while preserving full FP32 compute (especially ASP var/sqrt/softmax)
    and full FP32 Apple Silicon NEON/MLAS speed (ORT constant-folds Cast on load).
    """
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
    if model.ir_version > 9:
        model.ir_version = 9
    onnx.save_model(model, str(dst_path), save_as_external_data=False)
    ensure_single_file_onnx(dst_path, target_ir_version=9)
    return converted


def compute_metrics(ref: np.ndarray, got: np.ndarray) -> dict[str, float]:
    ref = np.asarray(ref, dtype=np.float64).reshape(-1)
    got = np.asarray(got, dtype=np.float64).reshape(-1)
    if not np.all(np.isfinite(got)):
        return {
            "maxAbsDiff": float("nan"),
            "maxAbsDeltaLLR": float("nan"),
            "maxDeltaAbsLLR": float("nan"),
            "top1Match": False,
        }
    max_abs = float(np.max(np.abs(got - ref)))
    # All pairwise LLRs: LLR(i,j) = logp[i] - logp[j]
    ref_llr = ref[:, None] - ref[None, :]
    got_llr = got[:, None] - got[None, :]
    max_abs_delta_llr = float(np.max(np.abs(got_llr - ref_llr)))
    max_delta_abs_llr = float(np.max(np.abs(np.abs(got_llr) - np.abs(ref_llr))))
    return {
        "maxAbsDiff": round(max_abs, 6),
        "maxAbsDeltaLLR": round(max_abs_delta_llr, 6),
        "maxDeltaAbsLLR": round(max_delta_abs_llr, 6),
        "top1Match": bool(int(np.argmax(ref)) == int(np.argmax(got))),
    }


def run_ort_session(onnx_path: pathlib.Path, inputs_dict: dict[str, np.ndarray], intra_threads: int = 2) -> tuple[float, dict[str, np.ndarray]]:
    so = ort.SessionOptions()
    so.intra_op_num_threads = intra_threads
    so.inter_op_num_threads = 1
    so.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
    t0 = time.perf_counter()
    sess = ort.InferenceSession(str(onnx_path), sess_options=so, providers=["CPUExecutionProvider"])
    load_ms = (time.perf_counter() - t0) * 1000.0
    outs: dict[str, np.ndarray] = {}
    for k, x in inputs_dict.items():
        y = sess.run(["log_probabilities"], {"mel_features": x.astype(np.float32, copy=False)})[0]
        outs[k] = np.asarray(y, dtype=np.float32).reshape(-1)
    return round(load_ms, 2), outs


def main() -> None:
    parser = argparse.ArgumentParser(description="Export BEL-412 v3 ECAPA-TDNN to ONNX + parity benchmarks")
    parser.add_argument("--ckpt", type=pathlib.Path, default=DEFAULT_CKPT)
    parser.add_argument("--coreml", type=pathlib.Path, default=DEFAULT_COREML)
    parser.add_argument("--out-dir", type=pathlib.Path, default=DEFAULT_OUT)
    args = parser.parse_args()

    args.out_dir.mkdir(parents=True, exist_ok=True)
    print(f"[1/6] Loading checkpoint: {args.ckpt}")
    model, labels, temperature, meta = load_finetuned_checkpoint(args.ckpt)
    wrapper = ECAPA12CoreMLWrapper(model, temperature=temperature).eval()
    print(f"      labels={labels}, temperature={temperature}")

    # Write labels.json matching lid-ecapa.swift
    labels_json = [{"id": i, "code": code} for i, code in enumerate(labels)]
    labels_path = args.out_dir / "labels.json"
    labels_path.write_text(json.dumps(labels_json, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")

    # 2. Export FP32 ONNX (opset 17, dynamic T, single self-contained file)
    fp32_path = args.out_dir / "ecapa_12lang_v3.onnx"
    print(f"[2/6] Exporting FP32 ONNX (opset 17, dynamic T) -> {fp32_path}")
    example_in = torch.randn(1, 201, 60, dtype=torch.float32)
    with torch.no_grad():
        torch.onnx.export(
            wrapper,
            example_in,
            str(fp32_path),
            export_params=True,
            opset_version=17,
            do_constant_folding=True,
            input_names=["mel_features"],
            output_names=["log_probabilities"],
            dynamic_axes={"mel_features": {1: "T"}},
            dynamo=False,
        )
    fp32_info = ensure_single_file_onnx(fp32_path, target_ir_version=9)
    print(f"      FP32 exported: IR={fp32_info['irVersion']}, opsets={fp32_info['opsets']}, nodes={fp32_info['numNodes']}, in={fp32_info['inputs']}, out={fp32_info['outputs']}")

    # 3. Build optional variants: FP16 full, FP16 safe (ASP/norm FP32), FP16 weight-only (W16A32), INT8 dynamic (QUInt8 & QInt8)
    print("[3/6] Building FP16 / W16A32 / INT8 variants...")
    variants: dict[str, pathlib.Path] = {"onnx_fp32": fp32_path}

    # 3a. Naive FP16 (default op_block_list)
    fp16_full_path = args.out_dir / "ecapa_12lang_v3.fp16_full.onnx"
    m_fp32 = onnx.load(str(fp32_path), load_external_data=True)
    m_fp16_full = occ_float16.convert_float_to_float16(m_fp32, keep_io_types=True, disable_shape_infer=False)
    onnx.save_model(m_fp16_full, str(fp16_full_path), save_as_external_data=False)
    ensure_single_file_onnx(fp16_full_path, target_ir_version=9)
    variants["onnx_fp16_full"] = fp16_full_path

    # 3b. Safe Mixed FP16 (keep ASP variance/sqrt/softmax/logsoftmax/BN/reductions in FP32)
    fp16_safe_path = args.out_dir / "ecapa_12lang_v3.fp16_safe.onnx"
    safe_block_ops = list(
        set(occ_float16.DEFAULT_OP_BLOCK_LIST)
        | {
            "ReduceMean",
            "ReduceSum",
            "ReduceMax",
            "Sqrt",
            "Pow",
            "Clip",
            "Div",
            "Sub",
            "Softmax",
            "LogSoftmax",
            "BatchNormalization",
            "Tanh",
            "Sigmoid",
            "Pad",
            "GlobalAveragePool",
        }
    )
    m_fp32_b = onnx.load(str(fp32_path), load_external_data=True)
    m_fp16_safe = occ_float16.convert_float_to_float16(
        m_fp32_b,
        keep_io_types=True,
        op_block_list=safe_block_ops,
        disable_shape_infer=False,
    )
    onnx.save_model(m_fp16_safe, str(fp16_safe_path), save_as_external_data=False)
    ensure_single_file_onnx(fp16_safe_path, target_ir_version=9)
    variants["onnx_fp16_safe"] = fp16_safe_path

    # 3c. W16A32: FP16 weight storage + Cast(FP16->FP32) + full FP32 compute
    w16a32_path = args.out_dir / "ecapa_12lang_v3.w16a32.onnx"
    n_w16 = make_fp16_weight_only_fp32_compute(fp32_path, w16a32_path, min_elems=1024)
    print(f"      W16A32 converted {n_w16} large FP32 weight tensors to FP16+Cast")
    variants["onnx_w16a32"] = w16a32_path

    # 3c2. W16A32 keeping ASP + FC + Classifier weights in FP32
    w16a32_head_path = args.out_dir / "ecapa_12lang_v3.w16a32_fp32head.onnx"
    n_w16h = make_fp16_weight_only_fp32_compute(
        fp32_path,
        w16a32_head_path,
        min_elems=1024,
        keep_fp32_substrings=("asp", "fc", "classifier"),
    )
    print(f"      W16A32(fp32head) converted {n_w16h} backbone weight tensors to FP16+Cast")
    variants["onnx_w16a32_fp32head"] = w16a32_head_path

    # 3d. Dynamic INT8 (QUInt8 — ORT default for quantize_dynamic)
    int8_u8_path = args.out_dir / "ecapa_12lang_v3.int8_quint8.onnx"
    quantize_dynamic(
        model_input=str(fp32_path),
        model_output=str(int8_u8_path),
        weight_type=QuantType.QUInt8,
        per_channel=False,
    )
    ensure_single_file_onnx(int8_u8_path, target_ir_version=9)
    variants["onnx_int8_quint8"] = int8_u8_path

    # 3e. Dynamic INT8 (QInt8 per-channel — higher accuracy on Conv/MatMul)
    int8_s8_path = args.out_dir / "ecapa_12lang_v3.int8_qint8_pc.onnx"
    try:
        quantize_dynamic(
            model_input=str(fp32_path),
            model_output=str(int8_s8_path),
            weight_type=QuantType.QInt8,
            per_channel=True,
        )
        ensure_single_file_onnx(int8_s8_path, target_ir_version=9)
        variants["onnx_int8_qint8_pc"] = int8_s8_path
    except Exception as exc:
        print(f"      [warn] int8_qint8_pc failed: {exc}")

    # 4. Prepare all test inputs (4 deterministic sin-wave windows + dynamic edge bounds + real audio)
    print("[4/6] Preparing deterministic sin-wave & real-audio test inputs...")
    synth_inputs: dict[str, np.ndarray] = {w: make_synth_input(f) for w, f in SYNTH_WINDOWS}
    edge_inputs: dict[str, np.ndarray] = {"edge_10f": make_synth_input(10), "edge_600f": make_synth_input(600)}
    real_inputs: dict[str, np.ndarray] = {}
    real_meta: dict[str, dict[str, Any]] = {}
    for rel, expected_lang, pair in REAL_AUDIO_CASES:
        wav_path = PACKB_DIR / rel
        if not wav_path.exists():
            print(f"      [skip] missing {wav_path}")
            continue
        pcm = load_wav_16k_mono(wav_path)
        fbank = compute_fbank_swift_exact(pcm)  # [T, 60]
        key = f"real:{rel}"
        real_inputs[key] = fbank[None, :, :].astype(np.float32)
        real_meta[key] = {
            "rel": rel,
            "expected": expected_lang,
            "pair": list(pair),
            "samples": int(len(pcm)),
            "sec": round(len(pcm) / 16000.0, 2),
            "frames": int(fbank.shape[0]),
        }
        # Also test standard 1.0s (101f) and 2.0s (201f) prefix windows when audio is long enough
        for w_lbl, wf in (("1.0s", 101), ("2.0s", 201)):
            if fbank.shape[0] >= wf:
                wkey = f"real:{rel}@{w_lbl}"
                real_inputs[wkey] = fbank[None, :wf, :].astype(np.float32)
                real_meta[wkey] = {
                    "rel": rel,
                    "window": w_lbl,
                    "expected": expected_lang,
                    "pair": list(pair),
                    "frames": wf,
                }

    all_inputs = {**synth_inputs, **edge_inputs, **real_inputs}

    # 5. Run PyTorch reference, CoreML v3, and all ONNX variants
    print("[5/6] Running PyTorch FP32 reference...")
    pt_outs: dict[str, np.ndarray] = {}
    with torch.no_grad():
        for k, x in all_inputs.items():
            pt_outs[k] = wrapper(torch.from_numpy(x)).numpy().reshape(-1).astype(np.float32)

    # Save exact PyTorch reference JSON for Swift verifier
    swift_ref = {
        "labels": labels,
        "temperature": temperature,
        "synth": {w: [float(v) for v in pt_outs[w]] for w, _ in SYNTH_WINDOWS},
        "edge": {ek: [float(v) for v in pt_outs[ek]] for ek in edge_inputs},
        "realFull": {
            real_meta[k]["rel"]: {
                "frames": real_meta[k]["frames"],
                "expected": real_meta[k]["expected"],
                "pair": real_meta[k]["pair"],
                "logProbs": [float(v) for v in pt_outs[k]],
            }
            for k in real_inputs
            if "window" not in real_meta[k]
        },
    }
    (args.out_dir / "pytorch_parity_ref.json").write_text(
        json.dumps(swift_ref, indent=2) + "\n", encoding="utf-8"
    )

    # CoreML v3 CPU_ONLY reference
    engine_outputs: dict[str, dict[str, np.ndarray]] = {}
    engine_load_ms: dict[str, float] = {}
    if args.coreml.exists():
        print(f"      Running CoreML v3 (CPU_ONLY): {args.coreml}")
        t0 = time.perf_counter()
        compiled = ct.models.CompiledMLModel(str(args.coreml), compute_units=ct.ComputeUnit.CPU_ONLY)
        engine_load_ms["coreml_v3_cpu"] = round((time.perf_counter() - t0) * 1000.0, 2)
        cm_outs: dict[str, np.ndarray] = {}
        for k, x in all_inputs.items():
            y = np.asarray(compiled.predict({"mel_features": x})["log_probabilities"], dtype=np.float32).reshape(-1)
            cm_outs[k] = y
        engine_outputs["coreml_v3_cpu"] = cm_outs

    # All ONNX variants
    variant_files_info: dict[str, dict[str, Any]] = {}
    for vname, vpath in variants.items():
        print(f"      Running ORT CPU on {vname} ({vpath.name})...")
        raw_bytes = vpath.stat().st_size
        zip_path = args.out_dir / f"{vpath.name}.zip"
        z_bytes = zip_size_bytes(vpath, zip_path)
        digest = sha256_file(vpath)
        try:
            l_ms, outs = run_ort_session(vpath, all_inputs, intra_threads=2)
            engine_load_ms[vname] = l_ms
            engine_outputs[vname] = outs
            run_err = None
        except Exception as exc:
            run_err = str(exc)
            print(f"      [ERROR] {vname} failed in ORT: {run_err}")
        variant_files_info[vname] = {
            "path": str(vpath),
            "rawBytes": raw_bytes,
            "rawMB": round(raw_bytes / (1024 * 1024), 2),
            "zipBytes": z_bytes,
            "zipMB": round(z_bytes / (1024 * 1024), 2),
            "sha256": digest,
            "pyOrtLoadMs": engine_load_ms.get(vname),
            "error": run_err,
        }

    # 6. Compute parity summary across synthetic 4 windows + real audio
    print("[6/6] Computing parity tables...")
    code_to_id = {c: i for i, c in enumerate(labels)}
    parity_summary: dict[str, Any] = {}
    for ename, outs in engine_outputs.items():
        synth_tbl: dict[str, Any] = {}
        for w, _ in SYNTH_WINDOWS:
            synth_tbl[w] = compute_metrics(pt_outs[w], outs[w])
        edge_tbl: dict[str, Any] = {}
        for ek in edge_inputs:
            edge_tbl[ek] = compute_metrics(pt_outs[ek], outs[ek])
        real_full_tbl: dict[str, Any] = {}
        real_win_tbl: dict[str, Any] = {}
        for k, meta_r in real_meta.items():
            m = compute_metrics(pt_outs[k], outs[k])
            a, b = meta_r["pair"]
            ia, ib = code_to_id[a], code_to_id[b]
            ref_pair_llr = float(pt_outs[k][ia] - pt_outs[k][ib])
            got_pair_llr = float(outs[k][ia] - outs[k][ib])
            m["pair"] = f"{a}-{b}"
            m["refPairLLR"] = round(ref_pair_llr, 4)
            m["gotPairLLR"] = round(got_pair_llr, 4)
            m["deltaPairLLR"] = round(abs(got_pair_llr - ref_pair_llr), 6)
            m["refTop1"] = labels[int(np.argmax(pt_outs[k]))]
            m["gotTop1"] = labels[int(np.argmax(outs[k]))] if np.all(np.isfinite(outs[k])) else "NaN"
            m["expected"] = meta_r["expected"]
            if "window" in meta_r:
                real_win_tbl[k] = m
            else:
                real_full_tbl[k] = m

        def worst_metric(tbl: dict[str, Any], field: str) -> float:
            vals = [v[field] for v in tbl.values()]
            if any(np.isnan(x) for x in vals):
                return float("nan")
            return round(max(vals), 6) if vals else 0.0

        all_tbl = {**synth_tbl, **edge_tbl, **real_full_tbl, **real_win_tbl}
        worst_logp = worst_metric(all_tbl, "maxAbsDiff")
        worst_llr = worst_metric(all_tbl, "maxAbsDeltaLLR")
        worst_abs_llr = worst_metric(all_tbl, "maxDeltaAbsLLR")
        gate_pass = (
            not np.isnan(worst_logp)
            and not np.isnan(worst_abs_llr)
            and worst_logp <= 0.01
            and worst_abs_llr <= 0.01
        )
        strict_llr_pass = (
            not np.isnan(worst_logp)
            and not np.isnan(worst_llr)
            and worst_logp <= 0.01
            and worst_llr <= 0.01
        )
        parity_summary[ename] = {
            "gatePass_0.01": gate_pass,
            "strictPairwiseLLRPass_0.01": strict_llr_pass,
            "worstSynthMaxAbsDiff": worst_metric(synth_tbl, "maxAbsDiff"),
            "worstSynthMaxAbsDeltaLLR": worst_metric(synth_tbl, "maxAbsDeltaLLR"),
            "worstRealFullMaxAbsDiff": worst_metric(real_full_tbl, "maxAbsDiff"),
            "worstRealFullMaxAbsDeltaLLR": worst_metric(real_full_tbl, "maxAbsDeltaLLR"),
            "worstAllMaxAbsDiff": worst_logp,
            "worstAllMaxAbsDeltaLLR": worst_llr,
            "worstAllMaxDeltaAbsLLR": worst_abs_llr,
            "synth": synth_tbl,
            "edge": edge_tbl,
            "realFull": real_full_tbl,
            "realWindows": real_win_tbl,
        }

    report = {
        "ckpt": str(args.ckpt),
        "temperature": temperature,
        "labels": labels,
        "labelsSha256": sha256_file(labels_path),
        "fp32GraphInfo": fp32_info,
        "variants": variant_files_info,
        "coremlLoadMs": engine_load_ms.get("coreml_v3_cpu"),
        "parity": parity_summary,
    }
    report_path = args.out_dir / "parity_report.json"
    report_path.write_text(json.dumps(report, indent=2, allow_nan=True) + "\n", encoding="utf-8")

    # Print concise human-readable summary
    print("\n=== SUMMARY ===")
    for ename, p in parity_summary.items():
        vf = variant_files_info.get(ename, {})
        sz = f"{vf.get('rawMB', '-')}MB raw / {vf.get('zipMB', '-')}MB zip" if vf else "CoreML 40.84MB"
        print(
            f"{ename:20s} | {sz:24s} | "
            f"synth_maxDiff={p['worstSynthMaxAbsDiff']} | real_maxDiff={p['worstRealFullMaxAbsDiff']} | "
            f"all_maxDiff={p['worstAllMaxAbsDiff']} | all_maxΔLLR={p['worstAllMaxAbsDeltaLLR']} | "
            f"gate<=0.01={'PASS' if p['gatePass_0.01'] else 'FAIL'}"
        )
    print(f"\nWrote report -> {report_path}")


if __name__ == "__main__":
    main()
