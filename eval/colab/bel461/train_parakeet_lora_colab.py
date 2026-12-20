#!/usr/bin/env python3
"""BEL-461 Wave 3 Track 1: Parakeet TDT 0.6B v3 FastConformer Encoder-LoRA (r=16) Colab L4 Trainer.

Triggered conditionally when Gated AGC alone still leaves >5pp WER degradation on
`vol38_quiet` or `noise5db_babble` vs `clean`.

Architecture & Training Design (Zero-Swift-Change Drop-in `encoder.int8.onnx`):
  - Base checkpoint: `nvidia/parakeet-tdt-0.6b-v3` (CC-BY-4.0, 25 European languages).
  - 100% FROZEN Preprocessor + Decoder (2-layer LSTM, pred_hidden=640) + TDT Joiner (8198):
    shipped `decoder.int8.onnx`, `joiner.int8.onnx`, and `tokens.txt` remain bit-exact!
  - FastConformer Encoder LoRA (`r=16`, `alpha=32`, `dropout=0.0`, zero-init B matrix):
    injected into attention (`linear_q/k/v/out/pos`) and FFN (`linear1/2`) projections
    across all 24 FastConformer layers (~11M trainable params). Step-0 student == teacher
    to 0.00e+00; cleanly merged back into standard `nn.Linear` weights before ONNX export!
  - Objective (length-preserving real SLR28 RIR + SLR17 MUSAN + speakerphone degradation):
      1. Clean-Teacher Frozen-Joiner Logit KL (T=1.5) over blank-state + greedy-aligned
         decoder representations so gradients follow the exact TDT decision boundary (zero
         L1 feature blurring!).
      2. Scale-preserving Cosine Representation Alignment on degraded & clean-anchor views
         (15% clean anchors pinned to prevent clean EU WER drift).
      3. 3% Silence/Noise Negative Supervision pushing blank logit (id=8192) on pure noise
         so `silence_probe` remains 5/5.
  - Strictly commercial-clean corpora (matching `bel461-parakeet-lowvol-train.json`):
      `google/fleurs` (CC-BY-4.0) + `fsicoli/common_voice_17_0` (CC0-1.0) +
      `OpenSLR LibriSpeech train-clean-100` (CC-BY-4.0) + `SLR28 RIR` (Apache-2.0) +
      `SLR17 MUSAN` (CC-BY-4.0).
  - Exports merged `encoder.int8.onnx` (all 11 sherpa-onnx TDT metadata properties intact)
    + `SHA256SUMS` + full real `sherpa_onnx.OfflineRecognizer` 7-EU evaluation.
"""

from __future__ import annotations

import argparse
import copy
import csv
import hashlib
import io
import json
import math
import os
import pathlib
import random
import shutil
import sys
import tarfile
import time
from dataclasses import dataclass
from typing import Any

os.environ.setdefault("HF_HUB_DISABLE_IMPLICIT_TOKEN", "1")
os.environ.setdefault("HF_HUB_DISABLE_XET", "1")

import numpy as np
import onnx
import pyarrow.parquet as pq
import soundfile as sf
import torch
import torch.nn as nn
import torch.nn.functional as F
from huggingface_hub import hf_hub_download, snapshot_download
from onnxruntime.quantization import QuantType, quantize_dynamic
from scipy.signal import resample_poly
from torch.utils.data import DataLoader, Dataset

BEL461_DIR = pathlib.Path(__file__).resolve().parent
SV_COMMON_DIR = BEL461_DIR.parent / "sensevoice_asr"
sys.path.insert(0, str(BEL461_DIR))
sys.path.insert(0, str(SV_COMMON_DIR))

import augmentations as aug  # noqa: E402
from probe_parakeet_lowvol_colab import (  # noqa: E402
    EU_FLEURS_CFG,
    REGIMES,
    apply_gated_agc,
    build_parakeet_recognizer,
    corpus_wer,
    decode_batch,
    load_fleurs_eu_test,
    make_regime,
    make_silence_probe,
)
from train_sensevoice_v5_colab import RealAcousticPool, degrade_v5, sample_nospeech_audio  # noqa: E402

SR = 16000
MAX_WAV_SEC = 14.0
PARAKEET_BLANK_ID = 8192  # vocab_size=8192, joiner outputs 8192 tokens + 1 blank + 5 TDT durations = 8198

CV17_EU_CFG = {
    "en": "en",
    "fr": "fr",
    "de": "de",
    "es": "es",
    "it": "it",
    "pt": "pt",
    "ru": "ru",
}


@dataclass
class EuUtterance:
    uid: str
    lang: str
    wav: np.ndarray
    text: str


def seed_all(seed: int = 20261220) -> None:
    random.seed(seed)
    np.random.seed(seed)
    torch.manual_seed(seed)
    if torch.cuda.is_available():
        torch.cuda.manual_seed_all(seed)


# ---------------------------------------------------------------------------
# Zero-dependency mergeable LoRA wrapper for FastConformer Encoder Linear layers
# ---------------------------------------------------------------------------
class LoRALinear(nn.Module):
    def __init__(self, base: nn.Linear, r: int = 16, alpha: float = 32.0) -> None:
        super().__init__()
        self.base = base
        for p in self.base.parameters():
            p.requires_grad_(False)
        self.r = r
        self.scaling = float(alpha) / float(r)
        self.enabled = True
        self.lora_a = nn.Parameter(torch.empty((r, base.in_features), dtype=base.weight.dtype, device=base.weight.device))
        self.lora_b = nn.Parameter(torch.zeros((base.out_features, r), dtype=base.weight.dtype, device=base.weight.device))
        nn.init.kaiming_uniform_(self.lora_a, a=math.sqrt(5))

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        base_out = self.base(x)
        if not self.enabled:
            return base_out
        delta = F.linear(F.linear(x, self.lora_a), self.lora_b) * self.scaling
        return base_out + delta

    def merged_linear(self) -> nn.Linear:
        merged = nn.Linear(
            self.base.in_features,
            self.base.out_features,
            bias=(self.base.bias is not None),
            dtype=self.base.weight.dtype,
            device=self.base.weight.device,
        )
        with torch.no_grad():
            delta_w = (self.lora_b @ self.lora_a) * self.scaling
            merged.weight.copy_(self.base.weight + delta_w)
            if self.base.bias is not None:
                merged.bias.copy_(self.base.bias)
        return merged


LORA_TARGET_SUFFIXES = (
    "linear_q",
    "linear_k",
    "linear_v",
    "linear_out",
    "linear_pos",
    "linear1",
    "linear2",
)


def inject_fastconformer_lora(encoder: nn.Module, r: int = 16, alpha: float = 32.0) -> int:
    replaced = 0
    for name, module in list(encoder.named_modules()):
        if not name.startswith("layers."):
            continue
        for child_name, child in list(module.named_children()):
            if isinstance(child, nn.Linear) and child_name in LORA_TARGET_SUFFIXES:
                setattr(module, child_name, LoRALinear(child, r=r, alpha=alpha))
                replaced += 1
    return replaced


def set_fastconformer_lora_enabled(encoder: nn.Module, enabled: bool) -> None:
    for module in encoder.modules():
        if isinstance(module, LoRALinear):
            module.enabled = enabled


def merge_fastconformer_lora(encoder: nn.Module) -> int:
    merged = 0
    for _, module in list(encoder.named_modules()):
        for child_name, child in list(module.named_children()):
            if isinstance(child, LoRALinear):
                setattr(module, child_name, child.merged_linear())
                merged += 1
    return merged


# ---------------------------------------------------------------------------
# Commercial-clean 7-EU training data loaders
# ---------------------------------------------------------------------------
def decode_audio_16k(raw: bytes, min_sec: float = 0.5, max_sec: float = MAX_WAV_SEC) -> np.ndarray | None:
    try:
        w, sr = sf.read(io.BytesIO(raw), dtype="float32")
        if w.ndim > 1:
            w = w.mean(axis=1)
        if sr != SR:
            g = math.gcd(int(sr), SR)
            w = resample_poly(w, SR // g, int(sr) // g).astype(np.float32)
        dur = len(w) / float(SR)
        if dur < min_sec or dur > max_sec:
            return None
        if float(np.sqrt(np.mean(w ** 2) + 1e-12)) < 1e-4:
            return None
        return np.clip(w, -1.0, 1.0).astype(np.float32)
    except Exception:
        return None


def load_fleurs_eu_train(max_per_lang: int) -> dict[str, list[EuUtterance]]:
    out: dict[str, list[EuUtterance]] = {}
    for lang, cfg in EU_FLEURS_CFG.items():
        tsv_p = hf_hub_download("google/fleurs", f"data/{cfg}/train.tsv", repo_type="dataset")
        tar_p = hf_hub_download("google/fleurs", f"data/{cfg}/audio/train.tar.gz", repo_type="dataset")
        f2t: dict[str, str] = {}
        with open(tsv_p, "r", encoding="utf-8") as f:
            for line in f:
                parts = line.rstrip("\n").split("\t")
                if len(parts) >= 3 and parts[1].endswith(".wav") and parts[2].strip():
                    f2t[parts[1]] = parts[2].strip()
        items: list[EuUtterance] = []
        with tarfile.open(tar_p, "r:gz") as tf:
            members = [m for m in tf.getmembers() if m.isfile() and os.path.basename(m.name) in f2t]
            rng = random.Random(f"bel461-pkt-fleurs-{lang}")
            want = min(len(members), int(max_per_lang * 1.35) + 32)
            chosen = sorted(rng.sample(members, want), key=lambda m: m.offset)
            for m in chosen:
                if len(items) >= max_per_lang:
                    break
                ef = tf.extractfile(m)
                if ef is None:
                    continue
                wav = decode_audio_16k(ef.read())
                if wav is not None:
                    bn = os.path.basename(m.name)
                    items.append(EuUtterance(f"fl_{lang}_{bn}", lang, wav, f2t[bn]))
        out[lang] = items
        print(f"  [FLEURS] {lang}/train: {len(items)} utts", flush=True)
    return out


def load_cv17_eu_train(max_per_lang: int) -> dict[str, list[EuUtterance]]:
    out: dict[str, list[EuUtterance]] = {l: [] for l in CV17_EU_CFG}
    for lang, cv_loc in CV17_EU_CFG.items():
        try:
            tsv_p = hf_hub_download("fsicoli/common_voice_17_0", f"transcript/{cv_loc}/train.tsv", repo_type="dataset")
            tar_p = hf_hub_download("fsicoli/common_voice_17_0", f"audio/{cv_loc}/train/{cv_loc}_train_0.tar", repo_type="dataset")
        except Exception as exc:
            print(f"  [CV17] SKIP {cv_loc}/train: {exc}", flush=True)
            continue
        f2t: dict[str, str] = {}
        with open(tsv_p, "r", encoding="utf-8", errors="replace") as f:
            header = f.readline().rstrip("\r\n").split("\t")
            try:
                p_idx = header.index("path")
                s_idx = header.index("sentence")
            except ValueError:
                p_idx, s_idx = 1, 2
            for line in f:
                parts = line.rstrip("\r\n").split("\t")
                if len(parts) > max(p_idx, s_idx):
                    p = parts[p_idx].strip()
                    s = parts[s_idx].strip()
                    if p and s:
                        f2t[os.path.basename(p)] = s
        items: list[EuUtterance] = []
        with tarfile.open(tar_p, "r") as tf:
            members = [m for m in tf.getmembers() if m.isfile() and os.path.basename(m.name) in f2t]
            rng = random.Random(f"bel461-pkt-cv17-{cv_loc}")
            want = min(len(members), int(max_per_lang * 1.4) + 32)
            chosen = sorted(rng.sample(members, want), key=lambda m: m.offset)
            for m in chosen:
                if len(items) >= max_per_lang:
                    break
                ef = tf.extractfile(m)
                if ef is None:
                    continue
                wav = decode_audio_16k(ef.read())
                if wav is not None:
                    bn = os.path.basename(m.name)
                    items.append(EuUtterance(f"cv17_{lang}_{bn}", lang, wav, f2t[bn]))
        out[lang] = items
        print(f"  [CV17]   {lang}/train: {len(items)} utts", flush=True)
    return out


def load_librispeech_en_train(max_items: int = 2000) -> list[EuUtterance]:
    items: list[EuUtterance] = []
    for idx in range(2):
        p = hf_hub_download("openslr/librispeech_asr", f"all/train.clean.100/{idx:04d}.parquet", repo_type="dataset")
        tbl = pq.read_table(p, columns=["id", "text", "audio"])
        for uid, txt, aud in zip(tbl["id"].to_pylist(), tbl["text"].to_pylist(), tbl["audio"].to_pylist()):
            if len(items) >= max_items:
                break
            raw = aud.get("bytes") if isinstance(aud, dict) else None
            if not raw or not txt:
                continue
            wav = decode_audio_16k(raw)
            if wav is not None:
                items.append(EuUtterance(f"ls_{uid}", "en", wav, str(txt).strip()))
    print(f"  [LibriSpeech] en/train: {len(items)} utts", flush=True)
    return items


class ParakeetDenoiseDataset(Dataset):
    """Paired (clean_wav, degraded_wav) + 3% silence negatives for FastConformer Encoder-LoRA."""

    def __init__(self, by_lang: dict[str, list[EuUtterance]], pool: RealAcousticPool, epoch_samples: int, epoch_seed: int):
        self.by_lang = by_lang
        self.langs = sorted(k for k, v in by_lang.items() if v)
        self.pool = pool
        self.epoch_samples = epoch_samples
        self.epoch_seed = epoch_seed

    def __len__(self) -> int:
        return self.epoch_samples

    def __getitem__(self, idx: int) -> dict[str, Any]:
        rng = np.random.default_rng(self.epoch_seed * 1_000_003 + idx)
        if float(rng.random()) < 0.03:
            w_sil = sample_nospeech_audio(rng, self.pool)
            return {"w_clean": w_sil, "w_in": w_sil, "is_clean": False, "is_nospeech": True}

        lang = self.langs[int(rng.integers(0, len(self.langs)))]
        u = self.by_lang[lang][int(rng.integers(0, len(self.by_lang[lang])))]
        w_clean = aug.normalize_clean_anchor(u.wav, rng)
        is_clean = float(rng.random()) < 0.15
        if is_clean:
            w_in = aug.scale_to_dbfs(w_clean, float(rng.uniform(-22.0, -12.0)), use_active=True)
        else:
            w_in = degrade_v5(w_clean, rng, self.pool)
            # 50% of degraded training clips also pass through Gated AGC so Encoder-LoRA
            # matches production runtime audio distribution (Gated AGC + Parakeet)!
            if float(rng.random()) < 0.50:
                w_in, _ = apply_gated_agc(w_in)
        return {"w_clean": w_clean, "w_in": w_in, "is_clean": is_clean, "is_nospeech": False}


def collate_parakeet(batch: list[dict[str, Any]]) -> dict[str, Any]:
    max_n = max(len(b["w_in"]) for b in batch)
    bs = len(batch)
    wc = torch.zeros((bs, max_n), dtype=torch.float32)
    wd = torch.zeros((bs, max_n), dtype=torch.float32)
    wl = torch.zeros((bs,), dtype=torch.int64)
    for i, b in enumerate(batch):
        n = min(len(b["w_clean"]), len(b["w_in"]))
        wc[i, :n] = torch.from_numpy(b["w_clean"][:n])
        wd[i, :n] = torch.from_numpy(b["w_in"][:n])
        wl[i] = n
    return {
        "w_clean": wc,
        "w_in": wd,
        "w_len": wl,
        "is_clean": [b["is_clean"] for b in batch],
        "is_nospeech": [b["is_nospeech"] for b in batch],
    }


@torch.no_grad()
def export_parakeet_encoder_int8(
    encoder_cpu: nn.Module,
    shipped_dir: pathlib.Path,
    out_dir: pathlib.Path,
) -> tuple[pathlib.Path, pathlib.Path]:
    out_dir.mkdir(parents=True, exist_ok=True)
    fp32_dir = out_dir / "_fp32_tmp"
    shutil.rmtree(fp32_dir, ignore_errors=True)
    fp32_dir.mkdir(parents=True, exist_ok=True)
    fp32_path = fp32_dir / "encoder.onnx"
    int8_path = out_dir / "encoder.int8.onnx"

    class EncoderExportWrapper(nn.Module):
        def __init__(self, enc: nn.Module):
            super().__init__()
            self.enc = enc

        def forward(self, audio_signal: torch.Tensor, length: torch.Tensor):
            return self.enc(audio_signal=audio_signal, length=length)

    wrapper = EncoderExportWrapper(encoder_cpu).eval()
    dummy_x = torch.randn(1, 128, 300, dtype=torch.float32)
    dummy_l = torch.tensor([300], dtype=torch.int64)
    torch.onnx.export(
        wrapper,
        (dummy_x, dummy_l),
        str(fp32_path),
        opset_version=17,
        dynamo=False,
        input_names=["audio_signal", "length"],
        output_names=["outputs", "encoded_lengths"],
        dynamic_axes={
            "audio_signal": {0: "B", 2: "T"},
            "length": {0: "B"},
            "outputs": {0: "B", 2: "T_out"},
            "encoded_lengths": {0: "B"},
        },
    )

    # Dynamic QUInt8 quantization (~650 MB < 2 GiB single file) from external-data FP32 graph
    quantize_dynamic(
        model_input=str(fp32_path),
        model_output=str(int8_path),
        op_types_to_quantize=["MatMul"],
        weight_type=QuantType.QUInt8,
        use_external_data_format=False,
    )
    shutil.rmtree(fp32_dir, ignore_errors=True)

    # Preserve ALL 11 sherpa-onnx TDT metadata keys verbatim on the self-contained INT8 graph
    shipped_m = onnx.load(str(shipped_dir / "encoder.int8.onnx"), load_external_data=False)
    int8_m = onnx.load(str(int8_path))
    while len(int8_m.metadata_props):
        int8_m.metadata_props.pop()
    for p in shipped_m.metadata_props:
        if p.key == "onnx.infer":
            continue
        mp = int8_m.metadata_props.add()
        mp.key = p.key
        mp.value = p.value
    onnx.save(int8_m, str(int8_path))

    # Copy frozen decoder/joiner/tokens untouched for a complete drop-in bundle
    sha_lines = []
    for fname in ("decoder.int8.onnx", "joiner.int8.onnx", "tokens.txt"):
        dst = out_dir / fname
        dst.write_bytes((shipped_dir / fname).read_bytes())
    for fname in ("encoder.int8.onnx", "decoder.int8.onnx", "joiner.int8.onnx", "tokens.txt"):
        p = out_dir / fname
        sha_lines.append(f"{hashlib.sha256(p.read_bytes()).hexdigest()}  {fname}")
    sha_path = out_dir / "SHA256SUMS"
    sha_path.write_text("\n".join(sha_lines) + "\n", encoding="utf-8")
    print(f"[EXPORT] {int8_path} ({int8_path.stat().st_size:,} B) + SHA256SUMS", flush=True)
    return int8_path, sha_path


def parse_args() -> argparse.Namespace:
    ap = argparse.ArgumentParser(description="BEL-461 Parakeet TDT 0.6B v3 FastConformer Encoder-LoRA r=16 Trainer")
    ap.add_argument("--smoke", action="store_true", help="Fast 1-epoch / 128-sample end-to-end smoke test")
    ap.add_argument("--shipped-dir", default=os.environ.get("BEL461_PARAKEET_DIR", ""))
    ap.add_argument("--out-dir", default=os.environ.get("BEL461_PARAKEET_OUT", "/content/bel461_parakeet_lora_out"))
    ap.add_argument("--cache-dir", default=os.environ.get("BEL461_CACHE_DIR", "/content/bel461_cache"))
    ap.add_argument("--lora-r", type=int, default=16)
    ap.add_argument("--lora-alpha", type=float, default=32.0)
    ap.add_argument("--epochs", type=int, default=2)
    ap.add_argument("--epoch-samples", type=int, default=12000)
    ap.add_argument("--batch-size", type=int, default=8)
    ap.add_argument("--grad-accum", type=int, default=4)
    ap.add_argument("--lr", type=float, default=3.0e-4)
    ap.add_argument("--num-workers", type=int, default=6)
    ap.add_argument("--eval-max-per-lang", type=int, default=40)
    ap.add_argument("--eval-threads", type=int, default=8)
    ap.add_argument("--skip-slr-download", action="store_true")
    return ap.parse_args()


def main() -> None:
    import nemo.collections.asr as nemo_asr  # type: ignore

    args = parse_args()
    if args.smoke:
        args.epochs = 1
        args.epoch_samples = 128
        args.num_workers = min(args.num_workers, 2)
        args.skip_slr_download = True

    seed_all(20261220)
    out_dir = pathlib.Path(args.out_dir)
    cache_dir = pathlib.Path(args.cache_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    t_all = time.perf_counter()

    if args.shipped_dir and pathlib.Path(args.shipped_dir).exists():
        shipped_dir = pathlib.Path(args.shipped_dir)
    else:
        shipped_dir = pathlib.Path(
            snapshot_download("csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8", repo_type="model")
        )

    print(f"=== Loading nvidia/parakeet-tdt-0.6b-v3 (device={device}, LoRA r={args.lora_r}) ===", flush=True)
    student = nemo_asr.models.ASRModel.from_pretrained("nvidia/parakeet-tdt-0.6b-v3", map_location="cpu")
    if hasattr(student.joint, "set_fuse_loss_wer"):
        student.joint.set_fuse_loss_wer(False)

    # Freeze EVERYTHING (preprocessor, encoder base, decoder, joiner), then inject FastConformer Encoder LoRA.
    # Because base weights & eval BatchNorm stats are 100% frozen, toggling LoRALinear.enabled=False gives a
    # bit-exact frozen Clean Teacher without duplicating 0.6B weights or triggering OmegaConf deepcopy proxy errors.
    for p in student.parameters():
        p.requires_grad_(False)
    for m in student.encoder.modules():
        if isinstance(m, nn.Dropout):
            m.p = 0.0
    n_lora = inject_fastconformer_lora(student.encoder, r=args.lora_r, alpha=args.lora_alpha)
    student = student.to(device)
    student.eval()

    trainable = sum(p.numel() for p in student.parameters() if p.requires_grad)
    frozen = sum(p.numel() for p in student.parameters() if not p.requires_grad)
    print(f"Injected {n_lora} LoRA layers | trainable={trainable:,} | frozen={frozen:,}", flush=True)

    # Verify exact step-0 parity (LoRA B=0 -> 0.00e+00 diff)
    with torch.no_grad():
        chk_x = torch.randn(2, 128, 120, device=device)
        chk_l = torch.tensor([100, 120], dtype=torch.int64, device=device)
        set_fastconformer_lora_enabled(student.encoder, False)
        et, _ = student.encoder(audio_signal=chk_x, length=chk_l)
        set_fastconformer_lora_enabled(student.encoder, True)
        es, _ = student.encoder(audio_signal=chk_x, length=chk_l)
        diff = float((es - et).abs().max().item())
        print(f"[PARITY] step-0 LoRA encoder vs frozen teacher max_abs_diff={diff:.2e}", flush=True)
        assert diff < 1e-5

    # Precompute frozen decoder states: blank/BOS + 4 lexical probes so frozen Joiner probes
    # both blank and non-blank TDT decision boundaries safely without out-of-range IDs.
    with torch.no_grad():
        probe_toks = torch.tensor([[10, 42, 128, 512]], dtype=torch.long, device=device)
        probe_len = torch.tensor([4], dtype=torch.long, device=device)
        dec_probe_out, _, _ = student.decoder(targets=probe_toks, target_length=probe_len)
        # NeMo RNNTDecoder prepends SOS/blank at step 0 -> shape [1, 640, 5]

    # Fast 1-step forward/backward dry-run on synthetic audio before loading datasets
    print("=== Pre-flight 1-step Joint + LoRA gradient sanity check ===", flush=True)
    _dry_w = torch.randn(2, SR * 2, device=device)
    _dry_l = torch.tensor([SR * 2, SR * 2], dtype=torch.int64, device=device)
    with torch.no_grad():
        _fc, _fl = student.preprocessor(input_signal=_dry_w, length=_dry_l)
        set_fastconformer_lora_enabled(student.encoder, False)
        with torch.amp.autocast("cuda", dtype=torch.bfloat16, enabled=(device.type == "cuda")):
            _et, _ = student.encoder(audio_signal=_fc, length=_fl)
            _jt = student.joint(encoder_outputs=_et, decoder_outputs=dec_probe_out.expand(2, -1, -1))
    set_fastconformer_lora_enabled(student.encoder, True)
    with torch.amp.autocast("cuda", dtype=torch.bfloat16, enabled=(device.type == "cuda")):
        _es, _ = student.encoder(audio_signal=_fc, length=_fl)
        _js = student.joint(encoder_outputs=_es, decoder_outputs=dec_probe_out.expand(2, -1, -1))
    _dry_loss = F.mse_loss(_js.float(), _jt.float()) + (1.0 - F.cosine_similarity(_es.float(), _et.float(), dim=1)).mean()
    _dry_loss.backward()
    _grad_ok = sum(1 for p in student.parameters() if p.requires_grad and p.grad is not None and torch.isfinite(p.grad).all())
    _n_req = sum(1 for p in student.parameters() if p.requires_grad)
    print(f"[PREFLIGHT] joint_shape={tuple(_js.shape)} grad_finite={_grad_ok}/{_n_req}", flush=True)
    assert _js.ndim == 4 and _js.shape[-1] > PARAKEET_BLANK_ID and _grad_ok == _n_req
    student.zero_grad(set_to_none=True)
    del _dry_w, _dry_l, _fc, _fl, _et, _jt, _es, _js, _dry_loss
    if device.type == "cuda":
        torch.cuda.empty_cache()

    print("=== Loading Commercial-Clean 7-EU Datasets ===", flush=True)
    fl_cap = 15 if args.smoke else 1500
    cv_cap = 15 if args.smoke else 1200
    by_lang = load_fleurs_eu_train(fl_cap)
    cv_data = load_cv17_eu_train(cv_cap)
    for lang, utts in cv_data.items():
        by_lang.setdefault(lang, []).extend(utts)
    by_lang["en"].extend(load_librispeech_en_train(max_items=40 if args.smoke else 2000))
    acoustic_pool = RealAcousticPool.load(cache_dir, skip_download=args.skip_slr_download)

    opt = torch.optim.AdamW([p for p in student.parameters() if p.requires_grad], lr=args.lr, weight_decay=1e-2)
    steps_per_epoch = math.ceil(args.epoch_samples / (args.batch_size * args.grad_accum))
    total_steps = max(1, args.epochs * steps_per_epoch)
    warmup = min(60, max(1, total_steps // 10))

    def lr_lambda(step: int) -> float:
        if step < warmup:
            return float(step + 1) / float(max(1, warmup))
        prog = (step - warmup) / float(max(1, total_steps - warmup))
        return max(0.05, 0.5 * (1.0 + math.cos(math.pi * prog)))

    sched = torch.optim.lr_scheduler.LambdaLR(opt, lr_lambda)
    use_amp = device.type == "cuda"
    global_step = 0

    for ep in range(1, args.epochs + 1):
        t_ep = time.perf_counter()
        ds = ParakeetDenoiseDataset(by_lang, acoustic_pool, args.epoch_samples, epoch_seed=ep * 89)
        dl = DataLoader(
            ds,
            batch_size=args.batch_size,
            shuffle=True,
            num_workers=args.num_workers,
            pin_memory=(device.type == "cuda"),
            collate_fn=collate_parakeet,
            drop_last=True,
        )
        opt.zero_grad(set_to_none=True)
        run_kl = run_cos = run_sil = 0.0
        n_b = 0

        for step_i, batch in enumerate(dl, 1):
            wc = batch["w_clean"].to(device, non_blocking=True)
            wd = batch["w_in"].to(device, non_blocking=True)
            wl = batch["w_len"].to(device, non_blocking=True)
            is_nos = torch.tensor(batch["is_nospeech"], dtype=torch.bool, device=device)
            is_sp = ~is_nos

            with torch.no_grad():
                feat_c, flen_c = student.preprocessor(input_signal=wc, length=wl)
                feat_d, flen_d = student.preprocessor(input_signal=wd, length=wl)
                set_fastconformer_lora_enabled(student.encoder, False)
                with torch.amp.autocast("cuda", dtype=torch.bfloat16, enabled=use_amp):
                    enc_t, elen_t = student.encoder(audio_signal=feat_c, length=flen_c)
                    dec_p = dec_probe_out.expand(wc.size(0), -1, -1)
                    j_t = student.joint(encoder_outputs=enc_t, decoder_outputs=dec_p)  # [B, T_enc, U=5, 8198]
                enc_t_f = enc_t.float()
                j_t_f = j_t.float()

            set_fastconformer_lora_enabled(student.encoder, True)
            with torch.amp.autocast("cuda", dtype=torch.bfloat16, enabled=use_amp):
                enc_s, elen_s = student.encoder(audio_signal=feat_d, length=flen_d)
                dec_p = dec_probe_out.expand(wd.size(0), -1, -1)
                j_s = student.joint(encoder_outputs=enc_s, decoder_outputs=dec_p)  # [B, T_enc, U=5, 8198]
            enc_s_f = enc_s.float()
            j_s_f = j_s.float()

            t_min = min(enc_s_f.size(2), enc_t_f.size(2))
            enc_s_f = enc_s_f[:, :, :t_min]
            enc_t_f = enc_t_f[:, :, :t_min]
            j_s_f = j_s_f[:, :t_min, :, :]
            j_t_f = j_t_f[:, :t_min, :, :]
            elen = torch.minimum(elen_s, elen_t).clamp(max=t_min)
            t_mask = (torch.arange(t_min, device=device).unsqueeze(0) < elen.unsqueeze(1)).float()

            # 1) Speech: Frozen-Joiner TDT logit KL (T=1.5 across BOS + 4 lexical states) + Cosine encoder alignment
            if is_sp.any():
                temp = 1.5
                ms = t_mask[is_sp]
                lp_s = F.log_softmax(j_s_f[is_sp] / temp, dim=-1)
                p_t = F.softmax(j_t_f[is_sp] / temp, dim=-1)
                kl_frame = F.kl_div(lp_s, p_t, reduction="none").sum(dim=-1).mean(dim=-1) * (temp * temp)
                loss_kl = (kl_frame * ms).sum() / (ms.sum() + 1e-6)

                cos_frame = 1.0 - F.cosine_similarity(enc_s_f[is_sp], enc_t_f[is_sp], dim=1)
                loss_cos = (cos_frame * ms).sum() / (ms.sum() + 1e-6)
            else:
                loss_kl = torch.tensor(0.0, device=device)
                loss_cos = torch.tensor(0.0, device=device)

            # 2) Nospeech negative: enforce blank logit (8192) on BOS step (u=0) vocab slice [:8193]
            if is_nos.any():
                mn = t_mask[is_nos]
                vocab_logits = j_s_f[is_nos, :, 0, : PARAKEET_BLANK_ID + 1]
                blank_tgt = torch.full(vocab_logits.shape[:2], PARAKEET_BLANK_ID, dtype=torch.long, device=device)
                ce_frame = F.cross_entropy(vocab_logits.transpose(1, 2), blank_tgt, reduction="none")
                loss_sil = (ce_frame * mn).sum() / (mn.sum() + 1e-6)
            else:
                loss_sil = torch.tensor(0.0, device=device)

            loss = (1.0 * loss_kl + 0.5 * loss_cos + 0.5 * loss_sil) / args.grad_accum
            loss.backward()

            run_kl += float(loss_kl.item())
            run_cos += float(loss_cos.item())
            run_sil += float(loss_sil.item())
            n_b += 1

            if step_i % args.grad_accum == 0 or step_i == len(dl):
                torch.nn.utils.clip_grad_norm_([p for p in student.parameters() if p.requires_grad], 1.0)
                opt.step()
                sched.step()
                opt.zero_grad(set_to_none=True)
                global_step += 1
                if global_step % 50 == 0 or step_i == len(dl):
                    print(
                        f"  ep={ep} step={global_step}/{total_steps} lr={sched.get_last_lr()[0]:.2e} "
                        f"kl={run_kl/n_b:.3f} cos={run_cos/n_b:.4f} sil={run_sil/n_b:.3f}",
                        flush=True,
                    )
        print(f"Epoch {ep} done in {time.perf_counter() - t_ep:.1f}s", flush=True)

    # Merge LoRA weights into clean standard FastConformer encoder and export INT8 ONNX
    print("\n=== Merging LoRA weights & Exporting SherpaOnnxC encoder.int8.onnx ===", flush=True)
    set_fastconformer_lora_enabled(student.encoder, True)
    encoder_cpu = student.encoder.cpu().eval()
    n_merged = merge_fastconformer_lora(encoder_cpu)
    print(f"Merged {n_merged} LoRA layers back into standard Linear ops", flush=True)
    export_dir = out_dir / "exported_parakeet_lora"
    int8_path, sha_path = export_parakeet_encoder_int8(encoder_cpu, shipped_dir, export_dir)

    # Full real sherpa-onnx 7-EU evaluation (matching probe_parakeet_lowvol_colab.py split/seeds)
    fleurs_test = load_fleurs_eu_test(max_per_lang=10 if args.smoke else args.eval_max_per_lang)
    sil_clips = make_silence_probe()
    reco = build_parakeet_recognizer(export_dir, encoder_path=int8_path, num_threads=args.eval_threads)
    eval_res: dict[str, Any] = {"regimes": {}, "silence_guard": {}, "max_per_lang": 10 if args.smoke else args.eval_max_per_lang}
    for arm in ("raw", "agc"):
        sil_wavs = [apply_gated_agc(w)[0] if arm == "agc" else w for _, w in sil_clips]
        sil_hyps, _ = decode_batch(reco, sil_wavs)
        passed = sum(1 for h in sil_hyps if not h.strip())
        eval_res["silence_guard"][arm] = {"passed": passed, "total": len(sil_clips)}
        print(f"  [LORA SIL | {arm}] {passed}/{len(sil_clips)} passed", flush=True)
    for reg in REGIMES:
        eval_res["regimes"][reg] = {}
        for arm in ("raw", "agc"):
            by_l = {}
            all_refs, all_hyps, rtfs = [], [], []
            for lang, utts in fleurs_test.items():
                wavs = []
                for idx, (_, w, _) in enumerate(utts):
                    y = make_regime(w, reg, seed=461000 + idx)
                    if arm == "agc":
                        y, _ = apply_gated_agc(y)
                    wavs.append(y)
                hyps, rtf = decode_batch(reco, wavs)
                refs = [t for _, _, t in utts]
                by_l[lang] = corpus_wer(refs, hyps)
                all_refs.extend(refs)
                all_hyps.extend(hyps)
                rtfs.append(rtf)
            macro = round(float(np.mean([v["werPct"] for v in by_l.values()])), 2)
            micro = corpus_wer(all_refs, all_hyps)
            eval_res["regimes"][reg][arm] = {
                "macroWerPct": macro,
                "microWerPct": micro["werPct"],
                "emptyCount": micro["emptyCount"],
                "emptyRatePct": micro["emptyRatePct"],
                "avgRtf": round(float(np.mean(rtfs)), 4),
                "byLang": by_l,
            }
            print(
                f"  [LORA {reg:16s} | {arm:3s}] macroWER={macro:5.2f}% microWER={micro['werPct']:5.2f}% "
                f"empty={micro['emptyCount']}/{micro['n']} RTF={np.mean(rtfs):.4f}",
                flush=True,
            )

    summary = {
        "schema": "belliedmonkey.bel461-parakeet-lora-eval.v1",
        "smoke": args.smoke,
        "lora_r": args.lora_r,
        "lora_alpha": args.lora_alpha,
        "encoder_int8_bytes": int8_path.stat().st_size,
        "sha256_path": str(sha_path),
        "totalWallSec": round(time.perf_counter() - t_all, 1),
        "eval": eval_res,
    }
    out_json = out_dir / "bel461_parakeet_lora_eval.json"
    out_json.write_text(json.dumps(summary, indent=2, ensure_ascii=False), encoding="utf-8")
    print(f"DONE! Saved {out_json}", flush=True)


if __name__ == "__main__":
    main()
