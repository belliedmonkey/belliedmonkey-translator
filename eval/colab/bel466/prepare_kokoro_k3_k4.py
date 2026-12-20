#!/usr/bin/env python3
"""Prepare Kokoro-zh-en K3 (2-speaker voices + mmap binary lexicon) and K4 (ALBERT INT8 + optional ConvTranspose weight-only INT8) assets.

Reads read-only from `.local/bel414-tts-work/kokoro/extracted/` (or `--src`)
and writes optimized artifacts to `.local/w3t6-work/kokoro_opt/` (or `--out`).
"""

from __future__ import annotations

import argparse
import pathlib
import struct
import sys
import numpy as np
import onnx
from onnx import TensorProto, helper, numpy_helper

REPO_ROOT = pathlib.Path(__file__).resolve().parents[3]
DEFAULT_SRC = REPO_ROOT / ".local/bel414-tts-work/kokoro/extracted"
DEFAULT_OUT = REPO_ROOT / ".local/w3t6-work/kokoro_opt"

ALBERT_FP32_INITS = [
    "onnx::MatMul_7448",
    "onnx::MatMul_7451",
    "onnx::MatMul_7454",
    "onnx::MatMul_7458",
    "onnx::MatMul_7459",
    "onnx::MatMul_7460",
]


def build_voices_2spk(src_dir: pathlib.Path, out_dir: pathlib.Path) -> pathlib.Path:
    """Slice voices.bin [103, 510, 256] float32 -> voices_2spk.bin [2, 510, 256] (slot 0=af_maple sid 0, slot 1=zf_001 sid 3)."""
    raw = np.fromfile(src_dir / "voices.bin", dtype=np.float32)
    stride = 510 * 256
    n_spk = raw.size // stride
    assert raw.size == n_spk * stride, f"Unexpected voices.bin size {raw.size}"
    voices = raw.reshape(n_spk, 510, 256)
    two = np.stack([voices[0], voices[3]], axis=0).astype(np.float32)
    out_path = out_dir / "voices_2spk.bin"
    two.tofile(out_path)
    print(
        f"[K3] voices_2spk.bin: {n_spk} -> 2 speakers, "
        f"{(src_dir / 'voices.bin').stat().st_size / 1048576:.2f} MiB -> "
        f"{out_path.stat().st_size / 1048576:.2f} MiB ({out_path.stat().st_size} B)"
    )
    return out_path


def load_tokens(tokens_path: pathlib.Path) -> dict[str, int]:
    toks: dict[str, int] = {}
    for line in tokens_path.read_text(encoding="utf-8").splitlines():
        if not line:
            continue
        if line.startswith("  "):
            toks[" "] = int(line[2:].strip())
        else:
            parts = line.split(" ", 1)
            if len(parts) == 2:
                toks[parts[0]] = int(parts[1].strip())
    assert toks and max(toks.values()) <= 255, "Token IDs must fit in UInt8"
    return toks


def map_syms_to_ids(syms: list[str], toks: dict[str, int]) -> bytes:
    ids: list[int] = []
    for sym in syms:
        if sym in toks:
            ids.append(toks[sym])
        else:
            for ch in sym:
                if ch in toks:
                    ids.append(toks[ch])
    return bytes(ids)


def build_mmap_lexicon(src_dir: pathlib.Path, out_dir: pathlib.Path) -> pathlib.Path:
    """Compile lexicon-us-en.txt + lexicon-zh.txt + tokens.txt into a single sorted mmap binary file (BML1).

    Format (little-endian):
      Header (32 bytes):
        magic[4]         = b"BML1"
        version          : u32 = 1
        enCount          : u32
        zhCount          : u32
        maxZhLen         : u32 (in Unicode scalars / Swift Character count, capped at 12)
        enIndexOffset    : u32 (byte offset to u32[enCount] offsets relative to blobOffset)
        zhIndexOffset    : u32 (byte offset to u32[zhCount] offsets relative to blobOffset)
        blobOffset       : u32 (byte offset to packed records)
      Record at blobOffset + offset:
        keyLen           : u8  (UTF-8 byte length)
        keyBytes         : keyLen bytes (UTF-8)
        idsLen           : u8  (number of token IDs)
        idsBytes         : idsLen bytes (UInt8 token IDs)
    Entries in enIndex and zhIndex are strictly sorted by UTF-8 lexicographic order of keyBytes,
    allowing zero-allocation O(log N) binary search directly on mmap'd bytes in Swift.
    """
    toks = load_tokens(src_dir / "tokens.txt")

    en_map: dict[bytes, bytes] = {}
    zh_map: dict[bytes, bytes] = {}

    for fname, is_zh in [("lexicon-us-en.txt", False), ("lexicon-zh.txt", True)]:
        for line in (src_dir / fname).read_text(encoding="utf-8").splitlines():
            parts = line.split()
            if len(parts) < 2:
                continue
            key_str = parts[0] if is_zh else parts[0].lower()
            key_b = key_str.encode("utf-8")
            ids_b = map_syms_to_ids(parts[1:], toks)
            if not key_b or not ids_b or len(key_b) > 255 or len(ids_b) > 255:
                continue
            if is_zh:
                zh_map[key_b] = ids_b
            else:
                en_map[key_b] = ids_b

    en_items = sorted(en_map.items(), key=lambda kv: kv[0])
    zh_items = sorted(zh_map.items(), key=lambda kv: kv[0])
    max_zh_len = min(12, max((len(k.decode("utf-8")) for k, _ in zh_items), default=1))

    blob = bytearray()
    en_offsets: list[int] = []
    for k, v in en_items:
        en_offsets.append(len(blob))
        blob.append(len(k))
        blob.extend(k)
        blob.append(len(v))
        blob.extend(v)

    zh_offsets: list[int] = []
    for k, v in zh_items:
        zh_offsets.append(len(blob))
        blob.append(len(k))
        blob.extend(k)
        blob.append(len(v))
        blob.extend(v)

    header_size = 32
    en_index_off = header_size
    zh_index_off = en_index_off + len(en_offsets) * 4
    blob_off = zh_index_off + len(zh_offsets) * 4

    out_path = out_dir / "lexicon_zh_en.bin"
    with out_path.open("wb") as f:
        f.write(
            struct.pack(
                "<4sIIIIIII",
                b"BML1",
                1,
                len(en_offsets),
                len(zh_offsets),
                max_zh_len,
                en_index_off,
                zh_index_off,
                blob_off,
            )
        )
        f.write(struct.pack(f"<{len(en_offsets)}I", *en_offsets))
        f.write(struct.pack(f"<{len(zh_offsets)}I", *zh_offsets))
        f.write(blob)

    orig_sz = (
        (src_dir / "lexicon-us-en.txt").stat().st_size
        + (src_dir / "lexicon-zh.txt").stat().st_size
    )
    print(
        f"[K3] lexicon_zh_en.bin: en={len(en_offsets)}, zh={len(zh_offsets)}, maxZhLen={max_zh_len}, "
        f"text {orig_sz / 1048576:.2f} MiB -> bin {out_path.stat().st_size / 1048576:.2f} MiB "
        f"({out_path.stat().st_size} B)"
    )
    return out_path


def build_k4_models(src_dir: pathlib.Path, out_dir: pathlib.Path) -> tuple[pathlib.Path, pathlib.Path]:
    """Strip ALBERT Identity_1580..1645 and dynamically quantize all 66 escaped FP32 ALBERT MatMuls
    by sharing the existing layer-0 UINT8 quantized initializers (_quantized / _scale / _zero_point).
    Also produce K4b which additionally applies weight-only INT8 DequantizeLinear to the two large
    ConvTranspose weights (10.0 MiB + 1.5 MiB) to test disk vs RAM trade-off.
    """
    src_model_path = src_dir / "model.int8.onnx"
    orig_bytes = src_model_path.stat().st_size
    m = onnx.load(str(src_model_path))
    g = m.graph

    inits_by_name = {init.name: init for init in g.initializer}
    albert_set = set(ALBERT_FP32_INITS)
    for base in ALBERT_FP32_INITS:
        for suf in ("_quantized", "_scale", "_zero_point"):
            assert (base + suf) in inits_by_name, f"Missing existing quantized init {base + suf}"

    # 1. Identify all Identity nodes whose input is one of the 6 ALBERT FP32 initializers
    id_out_to_base: dict[str, str] = {}
    removed_identities = 0
    kept_nodes = []
    for node in g.node:
        if node.op_type == "Identity" and len(node.input) == 1 and node.input[0] in albert_set:
            id_out_to_base[node.output[0]] = node.input[0]
            removed_identities += 1
        else:
            kept_nodes.append(node)

    assert removed_identities == 66, f"Expected 66 ALBERT Identity nodes, got {removed_identities}"

    # 2. Rewrite all 66 MatMul(A, id_out) -> DynamicQuantizeLinear(A) + MatMulInteger + Cast + Mul
    #    Share one DynamicQuantizeLinear per unique activation tensor A (so Q/K/V share one DQL!).
    dql_emitted: dict[str, tuple[str, str, str]] = {}
    new_nodes = []
    rewritten_matmuls = 0

    for node in kept_nodes:
        if node.op_type == "MatMul" and len(node.input) == 2 and node.input[1] in id_out_to_base:
            act_name = node.input[0]
            w_base = id_out_to_base[node.input[1]]
            out_name = node.output[0]
            base_nm = node.name or f"albert_mm_{rewritten_matmuls}"

            if act_name not in dql_emitted:
                act_q = f"{act_name}_bel466_q"
                act_s = f"{act_name}_bel466_s"
                act_zp = f"{act_name}_bel466_zp"
                new_nodes.append(
                    helper.make_node(
                        "DynamicQuantizeLinear",
                        inputs=[act_name],
                        outputs=[act_q, act_s, act_zp],
                        name=f"{base_nm}_dql",
                    )
                )
                dql_emitted[act_name] = (act_q, act_s, act_zp)
            else:
                act_q, act_s, act_zp = dql_emitted[act_name]

            comb_scale = f"{base_nm}_comb_scale"
            mm_int_out = f"{base_nm}_int32"
            mm_f32_out = f"{base_nm}_f32"

            new_nodes.append(
                helper.make_node(
                    "Mul",
                    inputs=[act_s, f"{w_base}_scale"],
                    outputs=[comb_scale],
                    name=f"{base_nm}_scales_mul",
                )
            )
            new_nodes.append(
                helper.make_node(
                    "MatMulInteger",
                    inputs=[act_q, f"{w_base}_quantized", act_zp, f"{w_base}_zero_point"],
                    outputs=[mm_int_out],
                    name=f"{base_nm}_quant",
                )
            )
            new_nodes.append(
                helper.make_node(
                    "Cast",
                    inputs=[mm_int_out],
                    outputs=[mm_f32_out],
                    name=f"{base_nm}_cast",
                    to=TensorProto.FLOAT,
                )
            )
            new_nodes.append(
                helper.make_node(
                    "Mul",
                    inputs=[mm_f32_out, comb_scale],
                    outputs=[out_name],
                    name=f"{base_nm}_out_scale_mul",
                )
            )
            rewritten_matmuls += 1
        else:
            new_nodes.append(node)

    assert rewritten_matmuls == 66, f"Expected 66 ALBERT MatMul rewrites, got {rewritten_matmuls}"

    del g.node[:]
    g.node.extend(new_nodes)

    # 3. Drop the 6 now-unreferenced FP32 ALBERT initializers (21.00 MiB)
    still_used = {inp for n in g.node for inp in n.input}
    for base in ALBERT_FP32_INITS:
        assert base not in still_used, f"{base} is still referenced!"

    kept_inits = [init for init in g.initializer if init.name not in albert_set]
    del g.initializer[:]
    g.initializer.extend(kept_inits)

    k4a_path = out_dir / "model_k4a_albert_int8.onnx"
    onnx.save(m, str(k4a_path))
    k4a_bytes = k4a_path.stat().st_size
    print(
        f"[K4a] model_k4a_albert_int8.onnx: stripped {removed_identities} Identity + quantized "
        f"{rewritten_matmuls} MatMul (shared {len(dql_emitted)} DQL), "
        f"{orig_bytes / 1048576:.2f} MiB -> {k4a_bytes / 1048576:.2f} MiB "
        f"({(orig_bytes - k4a_bytes) / 1048576:+.2f} MiB saved)"
    )

    # 4. Also build K4b: K4a + per-channel symmetric INT8 DequantizeLinear on ConvTranspose_8186 (10 MiB) & 8357 (1.5 MiB)
    m_b = onnx.load(str(k4a_path))
    gb = m_b.graph
    ct_targets = ["onnx::ConvTranspose_8186", "onnx::ConvTranspose_8357"]
    ct_inits = {init.name: init for init in gb.initializer if init.name in ct_targets}
    assert len(ct_inits) == 2

    new_inits_b = [init for init in gb.initializer if init.name not in ct_targets]
    dq_nodes = []
    for name in ct_targets:
        w = numpy_helper.to_array(ct_inits[name]).astype(np.float32)  # shape [C_in, C_out, K]
        # Per-axis-0 symmetric int8 quantization (axis=0 is supported in opset 13+ DequantizeLinear)
        max_abs = np.max(np.abs(w), axis=(1, 2))
        scale = np.where(max_abs > 1e-8, max_abs / 127.0, 1.0).astype(np.float32)
        q = np.clip(np.round(w / scale[:, None, None]), -127, 127).astype(np.int8)
        zp = np.zeros_like(scale, dtype=np.int8)

        q_name = f"{name}_woq_int8"
        s_name = f"{name}_woq_scale"
        z_name = f"{name}_woq_zp"
        new_inits_b.append(numpy_helper.from_array(q, name=q_name))
        new_inits_b.append(numpy_helper.from_array(scale, name=s_name))
        new_inits_b.append(numpy_helper.from_array(zp, name=z_name))
        dq_nodes.append(
            helper.make_node(
                "DequantizeLinear",
                inputs=[q_name, s_name, z_name],
                outputs=[name],
                name=f"{name}_woq_dq",
                axis=0,
            )
        )

    del gb.initializer[:]
    gb.initializer.extend(new_inits_b)
    # Place DequantizeLinear right before the consuming ConvTranspose node
    final_nodes_b = []
    dq_by_out = {n.output[0]: n for n in dq_nodes}
    emitted_dq = set()
    for node in gb.node:
        for inp in node.input:
            if inp in dq_by_out and inp not in emitted_dq:
                final_nodes_b.append(dq_by_out[inp])
                emitted_dq.add(inp)
        final_nodes_b.append(node)
    del gb.node[:]
    gb.node.extend(final_nodes_b)

    k4b_path = out_dir / "model_k4b_albert_ct_int8.onnx"
    onnx.save(m_b, str(k4b_path))
    k4b_bytes = k4b_path.stat().st_size
    print(
        f"[K4b] model_k4b_albert_ct_int8.onnx: K4a + ConvTranspose WOQ INT8, "
        f"{orig_bytes / 1048576:.2f} MiB -> {k4b_bytes / 1048576:.2f} MiB "
        f"({(orig_bytes - k4b_bytes) / 1048576:+.2f} MiB saved)"
    )
    # Smoke-test both models in ONNX Runtime (exact load + forward pass)
    import onnxruntime as ort
    voices = np.fromfile(out_dir / "voices_2spk.bin", dtype=np.float32).reshape(2, 510, 256)
    dummy_toks = np.array([[0, 50, 83, 54, 156, 57, 135, 3, 16, 65, 156, 87, 158, 54, 46, 0]], dtype=np.int64)
    dummy_style = voices[0, len(dummy_toks[0]) - 2 : len(dummy_toks[0]) - 1].astype(np.float32)
    dummy_speed = np.array([1.0], dtype=np.float32)
    for label, p in [("orig", src_model_path), ("K4a", k4a_path), ("K4b", k4b_path)]:
        so = ort.SessionOptions()
        so.intra_op_num_threads = 2
        so.enable_mem_pattern = False
        so.enable_cpu_mem_arena = False
        so.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_BASIC
        sess = ort.InferenceSession(str(p), sess_options=so, providers=["CPUExecutionProvider"])
        out = sess.run(["audio"], {"tokens": dummy_toks, "style": dummy_style, "speed": dummy_speed})[0]
        rms = float(np.sqrt(np.mean(out ** 2)))
        print(f"  [ORT smoke {label}] samples={out.size} dur={out.size/24000:.2f}s rms={rms:.4f}")
    return k4a_path, k4b_path


def main() -> int:
    parser = argparse.ArgumentParser(description="Prepare Kokoro K3/K4 slimming artifacts")
    parser.add_argument("--src", type=pathlib.Path, default=DEFAULT_SRC)
    parser.add_argument("--out", type=pathlib.Path, default=DEFAULT_OUT)
    args = parser.parse_args()
    args.out.mkdir(parents=True, exist_ok=True)
    build_voices_2spk(args.src, args.out)
    build_mmap_lexicon(args.src, args.out)
    build_k4_models(args.src, args.out)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
