#!/usr/bin/env python3
"""Export any HuggingFace WhisperForConditionalGeneration (12-dec small OR 4-dec small-turbo)
to sherpa-onnx compatible QUInt8 ONNX (`<prefix>-encoder.int8.onnx`, `<prefix>-decoder.int8.onnx`,
`<prefix>-tokens.txt`) with exact metadata_props and zero brand strings.

Uses exact k2-fsa/sherpa-onnx tensor names & KV-cache layout:
  Encoder:
    in:  mel (1, n_mels, 3000)
    out: n_layer_cross_k (n_text_layer, 1, n_audio_ctx, n_text_state),
         n_layer_cross_v (n_text_layer, 1, n_audio_ctx, n_text_state)
  Decoder:
    in:  tokens (1, T), in_n_layer_self_k_cache, in_n_layer_self_v_cache,
         n_layer_cross_k, n_layer_cross_v, offset (1,)
    out: logits (1, T, n_vocab), out_n_layer_self_k_cache, out_n_layer_self_v_cache
"""

from __future__ import annotations

import base64
import pathlib
from typing import Any, Iterable, Optional

import onnx
import torch
import torch.nn as nn
import torch.nn.functional as F
from onnxruntime.quantization import QuantType, quantize_dynamic
import whisper
from whisper.model import (
    AudioEncoder,
    ModelDimensions,
    MultiHeadAttention,
    ResidualAttentionBlock,
    TextDecoder,
    Whisper,
)


def hf_to_openai_whisper(hf_model: Any) -> Whisper:
    """Convert HuggingFace WhisperForConditionalGeneration to openai-whisper Whisper(dims)
    with strict=True verification (works for 12-dec small AND 4-dec distilled small-turbo!)."""
    cfg = hf_model.config
    dims = ModelDimensions(
        n_mels=int(cfg.num_mel_bins),
        n_audio_ctx=int(cfg.max_source_positions),
        n_audio_state=int(cfg.d_model),
        n_audio_head=int(cfg.encoder_attention_heads),
        n_audio_layer=int(cfg.encoder_layers),
        n_vocab=int(cfg.vocab_size),
        n_text_ctx=int(cfg.max_target_positions),
        n_text_state=int(cfg.d_model),
        n_text_head=int(cfg.decoder_attention_heads),
        n_text_layer=int(cfg.decoder_layers),
    )
    oa = Whisper(dims)
    hf_sd = {k: v.detach().cpu().float() for k, v in hf_model.state_dict().items()}
    oa_sd: dict[str, torch.Tensor] = {}

    # Encoder
    oa_sd["encoder.conv1.weight"] = hf_sd["model.encoder.conv1.weight"]
    oa_sd["encoder.conv1.bias"] = hf_sd["model.encoder.conv1.bias"]
    oa_sd["encoder.conv2.weight"] = hf_sd["model.encoder.conv2.weight"]
    oa_sd["encoder.conv2.bias"] = hf_sd["model.encoder.conv2.bias"]
    oa_sd["encoder.positional_embedding"] = hf_sd["model.encoder.embed_positions.weight"]
    oa_sd["encoder.ln_post.weight"] = hf_sd["model.encoder.layer_norm.weight"]
    oa_sd["encoder.ln_post.bias"] = hf_sd["model.encoder.layer_norm.bias"]
    for i in range(dims.n_audio_layer):
        hp = f"model.encoder.layers.{i}"
        op = f"encoder.blocks.{i}"
        oa_sd[f"{op}.attn.query.weight"] = hf_sd[f"{hp}.self_attn.q_proj.weight"]
        oa_sd[f"{op}.attn.query.bias"] = hf_sd[f"{hp}.self_attn.q_proj.bias"]
        oa_sd[f"{op}.attn.key.weight"] = hf_sd[f"{hp}.self_attn.k_proj.weight"]
        oa_sd[f"{op}.attn.value.weight"] = hf_sd[f"{hp}.self_attn.v_proj.weight"]
        oa_sd[f"{op}.attn.value.bias"] = hf_sd[f"{hp}.self_attn.v_proj.bias"]
        oa_sd[f"{op}.attn.out.weight"] = hf_sd[f"{hp}.self_attn.out_proj.weight"]
        oa_sd[f"{op}.attn.out.bias"] = hf_sd[f"{hp}.self_attn.out_proj.bias"]
        oa_sd[f"{op}.attn_ln.weight"] = hf_sd[f"{hp}.self_attn_layer_norm.weight"]
        oa_sd[f"{op}.attn_ln.bias"] = hf_sd[f"{hp}.self_attn_layer_norm.bias"]
        oa_sd[f"{op}.mlp.0.weight"] = hf_sd[f"{hp}.fc1.weight"]
        oa_sd[f"{op}.mlp.0.bias"] = hf_sd[f"{hp}.fc1.bias"]
        oa_sd[f"{op}.mlp.2.weight"] = hf_sd[f"{hp}.fc2.weight"]
        oa_sd[f"{op}.mlp.2.bias"] = hf_sd[f"{hp}.fc2.bias"]
        oa_sd[f"{op}.mlp_ln.weight"] = hf_sd[f"{hp}.final_layer_norm.weight"]
        oa_sd[f"{op}.mlp_ln.bias"] = hf_sd[f"{hp}.final_layer_norm.bias"]

    # Decoder
    oa_sd["decoder.token_embedding.weight"] = hf_sd["model.decoder.embed_tokens.weight"]
    oa_sd["decoder.positional_embedding"] = hf_sd["model.decoder.embed_positions.weight"]
    oa_sd["decoder.ln.weight"] = hf_sd["model.decoder.layer_norm.weight"]
    oa_sd["decoder.ln.bias"] = hf_sd["model.decoder.layer_norm.bias"]
    for i in range(dims.n_text_layer):
        hp = f"model.decoder.layers.{i}"
        op = f"decoder.blocks.{i}"
        oa_sd[f"{op}.attn.query.weight"] = hf_sd[f"{hp}.self_attn.q_proj.weight"]
        oa_sd[f"{op}.attn.query.bias"] = hf_sd[f"{hp}.self_attn.q_proj.bias"]
        oa_sd[f"{op}.attn.key.weight"] = hf_sd[f"{hp}.self_attn.k_proj.weight"]
        oa_sd[f"{op}.attn.value.weight"] = hf_sd[f"{hp}.self_attn.v_proj.weight"]
        oa_sd[f"{op}.attn.value.bias"] = hf_sd[f"{hp}.self_attn.v_proj.bias"]
        oa_sd[f"{op}.attn.out.weight"] = hf_sd[f"{hp}.self_attn.out_proj.weight"]
        oa_sd[f"{op}.attn.out.bias"] = hf_sd[f"{hp}.self_attn.out_proj.bias"]
        oa_sd[f"{op}.attn_ln.weight"] = hf_sd[f"{hp}.self_attn_layer_norm.weight"]
        oa_sd[f"{op}.attn_ln.bias"] = hf_sd[f"{hp}.self_attn_layer_norm.bias"]

        oa_sd[f"{op}.cross_attn.query.weight"] = hf_sd[f"{hp}.encoder_attn.q_proj.weight"]
        oa_sd[f"{op}.cross_attn.query.bias"] = hf_sd[f"{hp}.encoder_attn.q_proj.bias"]
        oa_sd[f"{op}.cross_attn.key.weight"] = hf_sd[f"{hp}.encoder_attn.k_proj.weight"]
        oa_sd[f"{op}.cross_attn.value.weight"] = hf_sd[f"{hp}.encoder_attn.v_proj.weight"]
        oa_sd[f"{op}.cross_attn.value.bias"] = hf_sd[f"{hp}.encoder_attn.v_proj.bias"]
        oa_sd[f"{op}.cross_attn.out.weight"] = hf_sd[f"{hp}.encoder_attn.out_proj.weight"]
        oa_sd[f"{op}.cross_attn.out.bias"] = hf_sd[f"{hp}.encoder_attn.out_proj.bias"]
        oa_sd[f"{op}.cross_attn_ln.weight"] = hf_sd[f"{hp}.encoder_attn_layer_norm.weight"]
        oa_sd[f"{op}.cross_attn_ln.bias"] = hf_sd[f"{hp}.encoder_attn_layer_norm.bias"]

        oa_sd[f"{op}.mlp.0.weight"] = hf_sd[f"{hp}.fc1.weight"]
        oa_sd[f"{op}.mlp.0.bias"] = hf_sd[f"{hp}.fc1.bias"]
        oa_sd[f"{op}.mlp.2.weight"] = hf_sd[f"{hp}.fc2.weight"]
        oa_sd[f"{op}.mlp.2.bias"] = hf_sd[f"{hp}.fc2.bias"]
        oa_sd[f"{op}.mlp_ln.weight"] = hf_sd[f"{hp}.final_layer_norm.weight"]
        oa_sd[f"{op}.mlp_ln.bias"] = hf_sd[f"{hp}.final_layer_norm.bias"]

    oa.load_state_dict(oa_sd, strict=True)
    return oa.cpu().float().eval()


# ==================== sherpa-onnx Whisper ONNX Wrappers ====================

class AudioEncoderTensorCache(nn.Module):
    def __init__(self, in_encoder: AudioEncoder, in_decoder: TextDecoder):
        super().__init__()
        self.audioEncoder = in_encoder
        self.audioDecoder = in_decoder

    def forward(self, x: torch.Tensor):
        # Support variable-length sherpa-onnx mel inputs (T <= 3000 -> T_out <= 1500)
        x = F.gelu(self.audioEncoder.conv1(x))
        x = F.gelu(self.audioEncoder.conv2(x))
        x = x.permute(0, 2, 1)
        x = (x + self.audioEncoder.positional_embedding[: x.shape[1]]).to(x.dtype)
        for block in self.audioEncoder.blocks:
            x = block(x)
        audio_features = self.audioEncoder.ln_post(x)
        n_layer_cross_k_list = []
        n_layer_cross_v_list = []
        for block in self.audioDecoder.blocks:
            n_layer_cross_k_list.append(block.cross_attn.key(audio_features))
            n_layer_cross_v_list.append(block.cross_attn.value(audio_features))
        return torch.stack(n_layer_cross_k_list), torch.stack(n_layer_cross_v_list)


class MultiHeadAttentionCross(nn.Module):
    def __init__(self, mha: MultiHeadAttention):
        super().__init__()
        self.mha = mha

    def forward(self, x: torch.Tensor, k: torch.Tensor, v: torch.Tensor, mask: Optional[torch.Tensor] = None):
        q = self.mha.query(x)
        wv, qk = self.mha.qkv_attention(q, k, v, mask)
        return self.mha.out(wv), qk


class MultiHeadAttentionSelf(nn.Module):
    def __init__(self, mha: MultiHeadAttention):
        super().__init__()
        self.mha = mha

    def forward(self, x: torch.Tensor, k_cache: torch.Tensor, v_cache: torch.Tensor, mask: torch.Tensor):
        q = self.mha.query(x)
        k = self.mha.key(x)
        v = self.mha.value(x)
        k_cache[:, -k.shape[1] :, :] = k
        v_cache[:, -v.shape[1] :, :] = v
        wv, qk = self.mha.qkv_attention(q, k_cache, v_cache, mask)
        return self.mha.out(wv), qk, k_cache, v_cache


class ResidualAttentionBlockTensorCache(nn.Module):
    def __init__(self, block: ResidualAttentionBlock):
        super().__init__()
        self.originalBlock = block
        self.attn = MultiHeadAttentionSelf(block.attn)
        self.crossAttn = MultiHeadAttentionCross(block.cross_attn)

    def forward(
        self,
        x: torch.Tensor,
        self_k_cache: torch.Tensor,
        self_v_cache: torch.Tensor,
        cross_k: torch.Tensor,
        cross_v: torch.Tensor,
        mask: torch.Tensor,
    ):
        self_attn_x, _, self_k_cache_out, self_v_cache_out = self.attn(
            self.originalBlock.attn_ln(x), self_k_cache, self_v_cache, mask=mask
        )
        x = x + self_attn_x
        cross_attn_x, _ = self.crossAttn(self.originalBlock.cross_attn_ln(x), cross_k, cross_v)
        x = x + cross_attn_x
        x = x + self.originalBlock.mlp(self.originalBlock.mlp_ln(x))
        return x, self_k_cache_out, self_v_cache_out


class TextDecoderTensorCache(nn.Module):
    def __init__(self, in_decoder: TextDecoder, n_text_ctx: int):
        super().__init__()
        self.textDecoder = in_decoder
        self.n_text_ctx = n_text_ctx
        self.blocks = nn.ModuleList([ResidualAttentionBlockTensorCache(b) for b in in_decoder.blocks])

    def forward(
        self,
        tokens: torch.Tensor,
        n_layer_self_k_cache: torch.Tensor,
        n_layer_self_v_cache: torch.Tensor,
        n_layer_cross_k: torch.Tensor,
        n_layer_cross_v: torch.Tensor,
        offset: torch.Tensor,
    ):
        x = self.textDecoder.token_embedding(tokens) + self.textDecoder.positional_embedding[offset[0] : offset[0] + tokens.shape[-1]]
        x = x.to(n_layer_cross_k[0].dtype)
        i = 0
        for block in self.blocks:
            self_k_cache = n_layer_self_k_cache[i, :, : offset[0] + tokens.shape[-1], :]
            self_v_cache = n_layer_self_v_cache[i, :, : offset[0] + tokens.shape[-1], :]
            x, self_k_cache, self_v_cache = block(
                x,
                self_k_cache=self_k_cache,
                self_v_cache=self_v_cache,
                cross_k=n_layer_cross_k[i],
                cross_v=n_layer_cross_v[i],
                mask=self.textDecoder.mask,
            )
            n_layer_self_k_cache[i, :, : offset[0] + tokens.shape[-1], :] = self_k_cache
            n_layer_self_v_cache[i, :, : offset[0] + tokens.shape[-1], :] = self_v_cache
            i += 1
        x = self.textDecoder.ln(x)
        logits = (x @ torch.transpose(self.textDecoder.token_embedding.weight.to(x.dtype), 0, 1)).float()
        return logits, n_layer_self_k_cache, n_layer_self_v_cache


def _add_meta(onnx_path: pathlib.Path, meta: dict[str, Any]) -> None:
    m = onnx.load(str(onnx_path))
    while len(m.metadata_props):
        m.metadata_props.pop()
    for k, v in meta.items():
        mp = m.metadata_props.add()
        mp.key = str(k)
        mp.value = str(v)
    onnx.save(m, str(onnx_path))


def _write_tokens_txt(out_path: pathlib.Path, num_languages: int) -> None:
    tok = whisper.tokenizer.get_tokenizer(multilingual=True, num_languages=num_languages)
    lines = []
    for i in range(tok.encoding.n_vocab):
        try:
            raw = tok.encoding.decode_single_token_bytes(i)
        except KeyError:
            raw = b""
        lines.append(f"{base64.b64encode(raw).decode('ascii')} {i}\n")
    out_path.write_text("".join(lines), encoding="utf-8")


@torch.no_grad()
def export_hf_whisper_to_sherpa_int8(
    hf_model: Any,
    out_dir: pathlib.Path,
    prefix: str = "small",
    verify_parity: bool = True,
) -> tuple[pathlib.Path, pathlib.Path, pathlib.Path]:
    """Convert HF WhisperForConditionalGeneration -> sherpa-onnx QUInt8 encoder + decoder + tokens."""
    out_dir.mkdir(parents=True, exist_ok=True)
    oa = hf_to_openai_whisper(hf_model)
    dims = oa.dims
    # Disable PyTorch SDPA fastpath inside openai-whisper so opset 13 export succeeds cleanly!
    MultiHeadAttention.use_sdpa = False

    if verify_parity:
        hf_cpu = hf_model.cpu().float().eval()
        mel_chk = torch.randn(1, dims.n_mels, 3000, dtype=torch.float32)
        tok_chk = torch.tensor([[50258, 50259, 50359, 50363]], dtype=torch.long)
        logits_hf = hf_cpu(input_features=mel_chk, decoder_input_ids=tok_chk).logits
        logits_oa = oa(mel_chk, tok_chk)
        diff = float((logits_hf - logits_oa).abs().max().item())
        print(f"[WHISPER PARITY] HF vs openai-whisper max_abs_diff={diff:.2e}", flush=True)
        assert diff < 2e-4, f"HF->Whisper weight mapping mismatch: {diff}"

    num_languages = dims.n_vocab - 51765 - int(oa.is_multilingual)
    tok = whisper.tokenizer.get_tokenizer(multilingual=oa.is_multilingual, num_languages=num_languages)

    enc_fp32 = out_dir / f"{prefix}-encoder.onnx"
    dec_fp32 = out_dir / f"{prefix}-decoder.onnx"
    enc_int8 = out_dir / f"{prefix}-encoder.int8.onnx"
    dec_int8 = out_dir / f"{prefix}-decoder.int8.onnx"
    tok_path = out_dir / f"{prefix}-tokens.txt"

    _write_tokens_txt(tok_path, num_languages=num_languages)

    # 1. Export Encoder
    enc_wrap = AudioEncoderTensorCache(oa.encoder, oa.decoder).eval()
    dummy_mel = torch.randn(1, dims.n_mels, 3000, dtype=torch.float32)
    n_layer_cross_k, n_layer_cross_v = enc_wrap(dummy_mel)
    torch.onnx.export(
        enc_wrap,
        (dummy_mel,),
        str(enc_fp32),
        opset_version=13,
        dynamo=False,
        input_names=["mel"],
        output_names=["n_layer_cross_k", "n_layer_cross_v"],
        dynamic_axes={
            "mel": {0: "n_audio", 2: "T"},
            "n_layer_cross_k": {1: "n_audio", 2: "T_out"},
            "n_layer_cross_v": {1: "n_audio", 2: "T_out"},
        },
    )

    meta_data = {
        "model_type": f"whisper-{prefix}",
        "version": "1",
        "maintainer": "belliedmonkey",
        "n_mels": dims.n_mels,
        "n_audio_ctx": dims.n_audio_ctx,
        "n_audio_state": dims.n_audio_state,
        "n_audio_head": dims.n_audio_head,
        "n_audio_layer": dims.n_audio_layer,
        "n_vocab": dims.n_vocab,
        "n_text_ctx": dims.n_text_ctx,
        "n_text_state": dims.n_text_state,
        "n_text_head": dims.n_text_head,
        "n_text_layer": dims.n_text_layer,
        "blank_id": tok.encoding.encode(" ")[0],
        "sot_sequence": ",".join(map(str, tok.sot_sequence)),
        "all_language_tokens": ",".join(map(str, tok.all_language_tokens)),
        "all_language_codes": ",".join(tok.all_language_codes),
        "sot": tok.sot,
        "sot_index": tok.sot_sequence.index(tok.sot),
        "transcribe": tok.transcribe,
        "translate": tok.translate,
        "non_speech_tokens": ",".join(map(str, tok.non_speech_tokens)),
        "beg_timestamps": tok.timestamp_begin,
        "is_multilingual": int(oa.is_multilingual),
        "no_speech": tok.no_speech,
        "no_timestamps": tok.no_timestamps,
        "eot": tok.eot,
        "sot_lm": tok.sot_lm,
        "sot_prev": tok.sot_prev,
    }
    _add_meta(enc_fp32, meta_data)

    # 2. Export Decoder
    dec_wrap = TextDecoderTensorCache(oa.decoder, dims.n_text_ctx).eval()
    dummy_tokens = torch.tensor([[tok.sot, tok.sot + 1, tok.transcribe, tok.no_timestamps]], dtype=torch.int64)
    k_cache = torch.zeros((dims.n_text_layer, 1, dims.n_text_ctx, dims.n_text_state), dtype=torch.float32)
    v_cache = torch.zeros((dims.n_text_layer, 1, dims.n_text_ctx, dims.n_text_state), dtype=torch.float32)
    offset = torch.zeros((1,), dtype=torch.int64)
    torch.onnx.export(
        dec_wrap,
        (dummy_tokens, k_cache, v_cache, n_layer_cross_k, n_layer_cross_v, offset),
        str(dec_fp32),
        opset_version=13,
        dynamo=False,
        input_names=[
            "tokens",
            "in_n_layer_self_k_cache",
            "in_n_layer_self_v_cache",
            "n_layer_cross_k",
            "n_layer_cross_v",
            "offset",
        ],
        output_names=["logits", "out_n_layer_self_k_cache", "out_n_layer_self_v_cache"],
        dynamic_axes={
            "tokens": {0: "n_audio", 1: "n_tokens"},
            "in_n_layer_self_k_cache": {1: "n_audio"},
            "in_n_layer_self_v_cache": {1: "n_audio"},
            "n_layer_cross_k": {1: "n_audio", 2: "T_out"},
            "n_layer_cross_v": {1: "n_audio", 2: "T_out"},
        },
    )

    # 3. Dynamic QUInt8 MatMul quantization (matches k2-fsa/sherpa-onnx official release builds!)
    quantize_dynamic(
        model_input=str(enc_fp32),
        model_output=str(enc_int8),
        op_types_to_quantize=["MatMul"],
        weight_type=QuantType.QUInt8,
    )
    quantize_dynamic(
        model_input=str(dec_fp32),
        model_output=str(dec_int8),
        op_types_to_quantize=["MatMul", "Gather"],
        weight_type=QuantType.QUInt8,
    )
    enc_fp32.unlink(missing_ok=True)
    dec_fp32.unlink(missing_ok=True)
    print(
        f"[WHISPER EXPORT] {prefix}: enc={enc_int8.stat().st_size:,} B | "
        f"dec={dec_int8.stat().st_size:,} B | total={(enc_int8.stat().st_size + dec_int8.stat().st_size)/1e6:.1f} MB",
        flush=True,
    )
    return enc_int8, dec_int8, tok_path
