#!/usr/bin/env python3
"""Shared ONNX export & per-row INT8 embedding + QUInt8 MatMul quantization utilities (BEL-463).

Used identically by:
  1. Local Apple Silicon ORT 1.28.2 speed/memory/size probe (`proto_6l_28k_int8.onnx`, `proto_4l_28k_int8.onnx`)
  2. Colab L4 Stage 3 production export in `train_punct_12lang_colab.py`

Quantization contract:
  - `word_embeddings` (`[V, H]`): per-row symmetric INT8 (`int8[V, H]` + `fp32[V, 1]` scale)
    implemented as standard ONNX `Gather(W_int8, ids) -> Cast(FLOAT) -> Mul(Gather(scale, ids))`
    so vendored `onnxruntime.framework 1.28.2` runs with zero custom ops.
  - All encoder `MatMul` weights: `quantize_dynamic(op_types_to_quantize=["MatMul"], weight_type=QuantType.QUInt8)`.
  - LayerNorms, biases, position embeddings, and final 6-class / tail_hold linear projections stay FP32.
  - Pinned to `opset_version=17`, `ir_version=9` for strict ORT 1.28.2 compatibility.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import pathlib
import tempfile
from typing import Any

import numpy as np
import onnx
from onnx import TensorProto, helper, numpy_helper
from onnxruntime.quantization import QuantType, quantize_dynamic
import torch
import torch.nn as nn
import torch.nn.functional as F


class MiniLMPunctBackbone(nn.Module):
    """Exact architectural twin of `mMiniLMv2-L6-H384` (XLMRoberta 6L x H384 x I1536 x 12H)
    with dual token (6-class) + sequence tail_hold (1-logit) heads.

    When running local synthetic probes without HF downloads, initializes deterministic weights
    with exact shapes; in Colab Stage 2/3, weights can be loaded from HF `AutoModel` directly
    or the same `quantize_punct_onnx()` pipeline can be applied directly to the exported HF model.
    """

    def __init__(
        self,
        vocab_size: int = 28_000,
        hidden_size: int = 384,
        num_layers: int = 6,
        num_heads: int = 12,
        intermediate_size: int = 1536,
        max_position_embeddings: int = 514,
        num_labels: int = 6,
    ) -> None:
        super().__init__()
        self.vocab_size = vocab_size
        self.hidden_size = hidden_size
        self.num_layers = num_layers
        self.num_heads = num_heads
        self.head_dim = hidden_size // num_heads
        self.intermediate_size = intermediate_size

        self.word_embeddings = nn.Embedding(vocab_size, hidden_size, padding_idx=1)
        self.position_embeddings = nn.Embedding(max_position_embeddings, hidden_size)
        self.emb_ln = nn.LayerNorm(hidden_size, eps=1e-5)

        self.layers = nn.ModuleList(
            [
                _EncoderLayer(hidden_size, num_heads, intermediate_size)
                for _ in range(num_layers)
            ]
        )
        self.token_head = nn.Linear(hidden_size, num_labels)
        self.hold_proj = nn.Linear(hidden_size * 2, 192)
        self.hold_out = nn.Linear(192, 1)

    def forward(
        self,
        input_ids: torch.Tensor,
        attention_mask: torch.Tensor,
    ) -> tuple[torch.Tensor, torch.Tensor]:
        # input_ids: [B, L] int64, attention_mask: [B, L] int64
        seq_len = input_ids.shape[1]
        pos_ids = torch.arange(2, seq_len + 2, dtype=torch.long, device=input_ids.device).unsqueeze(0)
        x = self.word_embeddings(input_ids) + self.position_embeddings(pos_ids)
        x = self.emb_ln(x)

        # Additive attention mask: [B, 1, 1, L], 0 for keep, -10000 for mask
        ext_mask = (1.0 - attention_mask.to(torch.float32)).unsqueeze(1).unsqueeze(2) * -10000.0
        for layer in self.layers:
            x = layer(x, ext_mask)

        token_logits = self.token_head(x)  # [B, L, 6]

        # Sequence tail_hold pooling: concat(CLS, last_valid_token) -> MLP -> [B, 1]
        cls_vec = x[:, 0, :]  # [B, H]
        last_idx = torch.clamp(attention_mask.sum(dim=1) - 1, min=0)  # [B]
        gather_idx = last_idx.view(-1, 1, 1).expand(-1, 1, self.hidden_size)
        last_vec = torch.gather(x, dim=1, index=gather_idx).squeeze(1)  # [B, H]
        hold_feat = F.gelu(self.hold_proj(torch.cat([cls_vec, last_vec], dim=-1)))
        tail_hold_logit = self.hold_out(hold_feat)  # [B, 1]
        return token_logits, tail_hold_logit


class _EncoderLayer(nn.Module):
    def __init__(self, hidden_size: int, num_heads: int, intermediate_size: int) -> None:
        super().__init__()
        self.num_heads = num_heads
        self.head_dim = hidden_size // num_heads
        self.scale = 1.0 / math.sqrt(self.head_dim)

        self.q_proj = nn.Linear(hidden_size, hidden_size)
        self.k_proj = nn.Linear(hidden_size, hidden_size)
        self.v_proj = nn.Linear(hidden_size, hidden_size)
        self.o_proj = nn.Linear(hidden_size, hidden_size)
        self.attn_ln = nn.LayerNorm(hidden_size, eps=1e-5)

        self.ffn_up = nn.Linear(hidden_size, intermediate_size)
        self.ffn_down = nn.Linear(intermediate_size, hidden_size)
        self.ffn_ln = nn.LayerNorm(hidden_size, eps=1e-5)

    def forward(self, x: torch.Tensor, ext_mask: torch.Tensor) -> torch.Tensor:
        bsz, seq_len, hidden = x.shape
        q = self.q_proj(x).view(bsz, seq_len, self.num_heads, self.head_dim).transpose(1, 2)
        k = self.k_proj(x).view(bsz, seq_len, self.num_heads, self.head_dim).transpose(1, 2)
        v = self.v_proj(x).view(bsz, seq_len, self.num_heads, self.head_dim).transpose(1, 2)

        scores = torch.matmul(q, k.transpose(-2, -1)) * self.scale + ext_mask
        probs = torch.softmax(scores, dim=-1)
        ctx = torch.matmul(probs, v).transpose(1, 2).contiguous().view(bsz, seq_len, hidden)

        h = self.attn_ln(x + self.o_proj(ctx))
        ffn = self.ffn_down(F.gelu(self.ffn_up(h)))
        return self.ffn_ln(h + ffn)


def quantize_embeddings_per_row_int8(
    model: onnx.ModelProto,
    min_vocab_rows: int = 4096,
) -> tuple[onnx.ModelProto, list[dict[str, Any]]]:
    """Rewrite large FP32 embedding `Gather(W_fp32, ids)` nodes into per-row symmetric INT8:
       `Gather(W_int8, ids) -> Cast(FLOAT) -> Mul(Gather(scale_fp32, ids))`.

    Uses pure opset-17 ONNX ops with zero custom operators for ORT 1.28.2 CPU / Apple Silicon.
    """
    init_map = {init.name: init for init in model.graph.initializer}
    replaced: list[dict[str, Any]] = []
    new_nodes: list[onnx.NodeProto] = []
    removed_inits: set[str] = set()
    added_inits: list[onnx.TensorProto] = []

    for node in model.graph.node:
        if node.op_type == "Gather" and len(node.input) == 2 and node.input[0] in init_map:
            axis = 0
            for attr in node.attribute:
                if attr.name == "axis":
                    axis = attr.i
            w_init = init_map[node.input[0]]
            if axis == 0 and w_init.data_type == TensorProto.FLOAT and len(w_init.dims) == 2:
                rows, cols = w_init.dims[0], w_init.dims[1]
                if rows >= min_vocab_rows:
                    w = numpy_helper.to_array(w_init).astype(np.float32)
                    max_abs = np.max(np.abs(w), axis=1, keepdims=True)
                    scales = np.where(max_abs > 1e-8, max_abs / 127.0, 1.0 / 127.0).astype(np.float32)
                    w_q = np.clip(np.round(w / scales), -127, 127).astype(np.int8)

                    base = node.input[0]
                    q_name = f"{base}.int8_weight"
                    s_name = f"{base}.int8_row_scale"
                    g_q_out = f"{node.output[0]}_gather_int8"
                    cast_out = f"{node.output[0]}_cast_fp32"
                    g_s_out = f"{node.output[0]}_gather_scale"

                    added_inits.append(numpy_helper.from_array(w_q, name=q_name))
                    added_inits.append(numpy_helper.from_array(scales, name=s_name))
                    removed_inits.add(base)

                    ids_in = node.input[1]
                    new_nodes.append(
                        helper.make_node("Gather", [q_name, ids_in], [g_q_out], axis=0, name=f"{node.name}_gather_q")
                    )
                    new_nodes.append(
                        helper.make_node("Cast", [g_q_out], [cast_out], to=TensorProto.FLOAT, name=f"{node.name}_cast_f32")
                    )
                    new_nodes.append(
                        helper.make_node("Gather", [s_name, ids_in], [g_s_out], axis=0, name=f"{node.name}_gather_s")
                    )
                    new_nodes.append(
                        helper.make_node("Mul", [cast_out, g_s_out], [node.output[0]], name=f"{node.name}_dequant_mul")
                    )
                    max_err = float(np.max(np.abs(w - (w_q.astype(np.float32) * scales))))
                    replaced.append({
                        "initializer": base,
                        "shape": [int(rows), int(cols)],
                        "fp32_bytes": int(w.nbytes),
                        "int8_plus_scale_bytes": int(w_q.nbytes + scales.nbytes),
                        "max_abs_err": round(max_err, 6),
                    })
                    continue
        new_nodes.append(node)

    if replaced:
        kept_inits = [init for init in model.graph.initializer if init.name not in removed_inits]
        del model.graph.initializer[:]
        model.graph.initializer.extend(kept_inits)
        model.graph.initializer.extend(added_inits)
        del model.graph.node[:]
        model.graph.node.extend(new_nodes)

    return model, replaced


def export_fp32_and_quantize_int8(
    model: nn.Module,
    fp32_path: pathlib.Path,
    int8_path: pathlib.Path,
    vocab_size: int = 28_000,
    keep_head_fp32: bool = True,
) -> dict[str, Any]:
    """Export PyTorch punctuation/boundary model to FP32 ONNX (opset 17, ir 9) and quantize
    to per-row INT8 embeddings (`Gather->Cast->Mul`) + QUInt8 `MatMul`."""
    model.eval()
    fp32_path.parent.mkdir(parents=True, exist_ok=True)
    int8_path.parent.mkdir(parents=True, exist_ok=True)

    dummy_ids = torch.randint(0, vocab_size, (1, 32), dtype=torch.long)
    dummy_mask = torch.ones((1, 32), dtype=torch.long)

    with torch.no_grad():
        export_kwargs: dict[str, Any] = dict(
            input_names=["input_ids", "attention_mask"],
            output_names=["token_logits", "tail_hold_logit"],
            dynamic_axes={
                "input_ids": {0: "batch", 1: "seq_len"},
                "attention_mask": {0: "batch", 1: "seq_len"},
                "token_logits": {0: "batch", 1: "seq_len"},
                "tail_hold_logit": {0: "batch"},
            },
            opset_version=17,
            do_constant_folding=True,
        )
        # Force classic TorchScript ONNX exporter on PyTorch >=2.6 so opset=17 + clean Gather/MatMul hold.
        try:
            torch.onnx.export(model, (dummy_ids, dummy_mask), str(fp32_path), dynamo=False, **export_kwargs)
        except TypeError:
            torch.onnx.export(model, (dummy_ids, dummy_mask), str(fp32_path), **export_kwargs)

    # Pin IR version <= 9 for vendored onnxruntime.framework 1.28.2 compatibility.
    m_fp32 = onnx.load(str(fp32_path))
    m_fp32.ir_version = min(m_fp32.ir_version, 9)
    onnx.save(m_fp32, str(fp32_path))
    onnx.checker.check_model(str(fp32_path))

    # Step 1: Per-row INT8 embedding replacement (Gather -> Cast -> Mul)
    m_emb_q, emb_info = quantize_embeddings_per_row_int8(onnx.load(str(fp32_path)), min_vocab_rows=4096)
    m_emb_q.ir_version = min(m_emb_q.ir_version, 9)

    with tempfile.TemporaryDirectory() as td:
        mid_path = pathlib.Path(td) / "emb_int8_mid.onnx"
        onnx.save(m_emb_q, str(mid_path))

        # Optionally exclude final tiny classification heads from MatMul quantization for maximum F1 parity.
        nodes_to_exclude: list[str] = []
        if keep_head_fp32:
            for node in m_emb_q.graph.node:
                if node.op_type in ("MatMul", "Gemm"):
                    lname = node.name.lower()
                    if any(k in lname for k in ("token_head", "hold_out", "classifier")):
                        nodes_to_exclude.append(node.name)

        # Step 2: QUInt8 dynamic quantization on MatMul (encoder Q/K/V/O + FFN)
        quantize_dynamic(
            model_input=str(mid_path),
            model_output=str(int8_path),
            op_types_to_quantize=["MatMul"],
            weight_type=QuantType.QUInt8,
            nodes_to_exclude=nodes_to_exclude,
            extra_options={"EnableSubgraph": False},
        )

    m_int8 = onnx.load(str(int8_path))
    m_int8.ir_version = min(m_int8.ir_version, 9)
    onnx.save(m_int8, str(int8_path))
    onnx.checker.check_model(str(int8_path))

    # Count quantized op types for auditability
    op_counts: dict[str, int] = {}
    for node in m_int8.graph.node:
        op_counts[node.op_type] = op_counts.get(node.op_type, 0) + 1

    fp32_bytes = fp32_path.stat().st_size
    int8_bytes = int8_path.stat().st_size
    int8_sha256 = hashlib.sha256(int8_path.read_bytes()).hexdigest()

    return {
        "fp32_path": str(fp32_path),
        "int8_path": str(int8_path),
        "fp32_bytes": fp32_bytes,
        "fp32_mb": round(fp32_bytes / (1024 * 1024), 3),
        "int8_bytes": int8_bytes,
        "int8_mb": round(int8_bytes / (1024 * 1024), 3),
        "compression_ratio": round(fp32_bytes / max(1, int8_bytes), 2),
        "ir_version": int(m_int8.ir_version),
        "opset": int(m_int8.opset_import[0].version),
        "int8_sha256": int8_sha256,
        "embedding_quant": emb_info,
        "excluded_head_nodes": nodes_to_exclude,
        "key_ops": {
            k: op_counts.get(k, 0)
            for k in ("Gather", "Cast", "Mul", "DynamicQuantizeLinear", "MatMulInteger", "MatMul", "Gemm")
        },
    }


def write_demo_vocab_tsv(vocab_path: pathlib.Path, vocab_size: int = 28_000) -> None:
    """Write a realistic 28k-entry SentencePiece Unigram vocab.tsv for Swift tokenizer prototype tests."""
    vocab_path.parent.mkdir(parents=True, exist_ok=True)
    seed_pieces = [
        ("<s>", 0.0),
        ("<pad>", 0.0),
        ("</s>", 0.0),
        ("<unk>", -100.0),
        ("▁", -3.0),
        # English & punctuation & abbr pieces
        ("▁Mr", -5.2), (".", -2.1), (",", -2.2), ("?", -3.1), ("▁Zhang", -7.5),
        ("▁Dr", -5.4), ("▁Smith", -6.1), ("▁arrived", -6.4), ("▁at", -3.2),
        ("▁5", -4.5), (":", -3.8), ("30", -4.8), ("▁p", -4.1), ("m", -4.0),
        ("▁the", -2.0), ("▁budget", -6.5), ("▁v", -4.9), ("1", -3.5), ("24", -4.7),
        ("▁3", -4.3), ("14", -4.6), ("▁Today", -5.8), ("▁is", -2.9), ("▁ready", -6.0),
        # Chinese / Cantonese
        ("你", -4.1), ("好", -4.0), ("吗", -4.8), ("今", -4.5), ("天", -4.2),
        ("的", -2.3), ("离", -5.1), ("线", -5.0), ("模", -5.2), ("型", -5.1),
        ("已", -4.4), ("经", -4.3), ("完", -4.6), ("成", -4.5), ("了", -3.1),
        ("。", -2.0), ("，", -2.1), ("？", -3.0),
        # Thai (including combining vowel/tone marks U+0E31..U+0E4E!)
        ("▁ดร", -6.2), ("▁สมชาย", -7.1), ("วัน", -5.0), ("นี้", -4.8), ("ฝน", -5.5),
        ("ตก", -5.3), ("หนัก", -5.6), ("พรุ่งนี้", -5.8), ("อากาศ", -5.4), ("ดี", -4.7),
        # German / Russian / Arabic
        ("▁z", -4.8), ("B", -4.4), ("▁т", -4.6), ("е", -4.2), ("▁د", -5.1), ("▁أحمد", -6.8),
    ]
    # Include all single ASCII printable chars + Thai block U+0E00..U+0E5B so fallback coverage is complete.
    seen = {p for p, _ in seed_pieces}
    entries: list[tuple[str, float]] = list(seed_pieces)
    for cp in range(0x21, 0x7F):
        ch = chr(cp)
        if ch not in seen:
            entries.append((ch, -8.5))
            seen.add(ch)
        wch = "▁" + ch
        if wch not in seen:
            entries.append((wch, -8.8))
            seen.add(wch)
    for cp in range(0x0E01, 0x0E5C):
        ch = chr(cp)
        if ch not in seen:
            entries.append((ch, -7.8))
            seen.add(ch)
    idx = 0
    while len(entries) < vocab_size:
        tok = f"▁tok{idx:05d}"
        entries.append((tok, -11.5 - (idx % 100) * 0.01))
        idx += 1

    with vocab_path.open("w", encoding="utf-8") as f:
        for tid, (piece, score) in enumerate(entries[:vocab_size]):
            f.write(f"{tid}\t{piece}\t{score:.4f}\n")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Build isomorphic 6L/4L INT8 ONNX prototypes for Apple Silicon probe.")
    parser.add_argument("--out-dir", type=pathlib.Path, required=True)
    parser.add_argument("--vocab-size", type=int, default=28_000)
    args = parser.parse_args(argv)

    args.out_dir.mkdir(parents=True, exist_ok=True)
    torch.manual_seed(463)

    summary: dict[str, Any] = {}
    for n_layers, tag in [(6, "6l"), (4, "4l")]:
        model = MiniLMPunctBackbone(
            vocab_size=args.vocab_size,
            hidden_size=384,
            num_layers=n_layers,
            num_heads=12,
            intermediate_size=1536,
            max_position_embeddings=514,
            num_labels=6,
        )
        fp32_p = args.out_dir / f"proto_{tag}_28k_fp32.onnx"
        int8_p = args.out_dir / f"proto_{tag}_28k_int8.onnx"
        info = export_fp32_and_quantize_int8(model, fp32_p, int8_p, vocab_size=args.vocab_size)

        # Quick Python ORT numerical sanity check (FP32 vs INT8 finite outputs)
        import onnxruntime as ort
        sess_fp32 = ort.InferenceSession(str(fp32_p), providers=["CPUExecutionProvider"])
        sess_int8 = ort.InferenceSession(str(int8_p), providers=["CPUExecutionProvider"])
        ids = np.random.RandomState(463).randint(2, args.vocab_size, size=(1, 64), dtype=np.int64)
        mask = np.ones((1, 64), dtype=np.int64)
        t_fp32, h_fp32 = sess_fp32.run(None, {"input_ids": ids, "attention_mask": mask})
        t_int8, h_int8 = sess_int8.run(None, {"input_ids": ids, "attention_mask": mask})
        info["ort_py_check"] = {
            "token_logits_shape": list(t_int8.shape),
            "tail_hold_shape": list(h_int8.shape),
            "all_finite": bool(np.isfinite(t_int8).all() and np.isfinite(h_int8).all()),
            "token_max_abs_diff": round(float(np.max(np.abs(t_fp32 - t_int8))), 5),
            "hold_abs_diff": round(float(np.max(np.abs(h_fp32 - h_int8))), 5),
        }
        summary[tag] = info
        print(
            f"[{tag}] FP32={info['fp32_mb']:.2f} MB -> INT8={info['int8_mb']:.2f} MB "
            f"(ratio={info['compression_ratio']}x, ops={info['key_ops']}, "
            f"maxDiff={info['ort_py_check']['token_max_abs_diff']})"
        )

    vocab_path = args.out_dir / "proto_vocab_28k.tsv"
    write_demo_vocab_tsv(vocab_path, vocab_size=args.vocab_size)
    summary["vocab_tsv"] = str(vocab_path)
    summary["vocab_tsv_kb"] = round(vocab_path.stat().st_size / 1024.0, 1)

    meta_path = args.out_dir / "proto_onnx_meta.json"
    meta_path.write_text(json.dumps(summary, indent=2) + "\n", encoding="utf-8")
    print(f"Wrote metadata to {meta_path} (vocab.tsv={summary['vocab_tsv_kb']} KB)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
