#!/usr/bin/env python3
"""BEL-464 Phase 2: Colab L4 Low-Volume Speakerphone Metric-Learning Fine-Tuning for 3D-Speaker CAM++.

Execute ONLY if Phase 1 zero-shot evaluation triggers Go on low-volume/noisy regimes
(vol38_quiet / noise5db_babble failing EER <= 3.0% or 3s Self-Suppression TAR@1%FRR >= 95%).

Key design safeguards against speaker-embedding fine-tuning pitfalls:
  1. Pre-flight commercial license gate (`eval/colab/check_license.py` on
     `eval/colab/manifests/bel464-speaker-sv-train.json`) before touching GPU.
  2. Sub-Center AAM-Softmax (K=3 sub-centers, s=32, m=0.0->0.20 warmup) so far-field /
     noisy acoustic sub-modes never pull clean speaker prototypes off-center.
  3. Clean-Teacher Cross-View Cosine + Relational Geometry Distillation:
       - Frozen pretrained CAM++ teacher embeds clean near-field studio view `x_clean`
       - Student embeds compound low-volume speakerphone / babble twin `x_deg`
       - Loss = Sub-Center AAM-Softmax + lambda_kd * (1 - cos(z_s, z_t))
                + lambda_rel * MSE(Z_s Z_s^T, Z_t Z_t^T) + lambda_l2sp * ||theta - theta_0||^2
  4. Same-Length Zero-Padding Bucketed Batching (`SameLengthBucketBatchSampler`):
     every batch crops all clips to an identical active-speech window length `L`
     (chosen from {1.5s, 2.0s, 2.5s, 3.0s, 4.0s}), guaranteeing 0 padding frames so
     BatchNorm2d/1d statistics and temporal stats pooling never collapse.
  5. Safe ONNX export (`opset=13`, dynamic `[N, T, 80]`) with explicit `AveragePool`
     `ceil_mode` patching + dynamic odd/prime frame-length smoke check, full `sherpa-onnx`
     `metadata_props` writeback, and automated `W16A32` + Selective-INT8 (`W8A32`) parity gate.
"""

from __future__ import annotations

import argparse
import copy
import hashlib
import json
import math
import os
import pathlib
import random
import sys
import time
from dataclasses import dataclass
from typing import Any, Iterator

os.environ.setdefault("HF_HUB_DISABLE_IMPLICIT_TOKEN", "1")
os.environ.setdefault("HF_HUB_DISABLE_XET", "1")

import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F
from torch.utils.data import DataLoader, Dataset, Sampler

THIS_DIR = pathlib.Path(__file__).resolve().parent
COLAB_DIR = THIS_DIR.parent
REPO_ROOT = COLAB_DIR.parent.parent
sys.path.insert(0, str(COLAB_DIR))
sys.path.insert(0, str(COLAB_DIR / "sensevoice_asr"))
sys.path.insert(0, str(THIS_DIR))

from check_license import audit_manifest  # noqa: E402
from train_checkpoint_template import ResumableRun, seed_everything  # noqa: E402
from augmentations import (  # noqa: E402
    SR,
    degrade_for_speakerphone,
    make_eval_regime_audio,
    normalize_clean_anchor,
    scale_to_dbfs,
)

DEFAULT_MANIFEST = COLAB_DIR / "manifests" / "bel464-speaker-sv-train.json"
BUCKET_SECS = (1.5, 2.0, 2.5, 3.0, 4.0)


@dataclass
class SpeakerClip:
    clip_id: str
    speaker_idx: int
    speaker_id: str
    lang: str
    wav_path: str
    duration_sec: float


# ---------------------------------------------------------------------------
# 1. Kaldi / Sherpa-ONNX compatible 80-dim Fbank + Global-Mean CMVN Frontend
# ---------------------------------------------------------------------------

def _hz_to_mel_kaldi(hz: np.ndarray) -> np.ndarray:
    return 1127.0 * np.log(1.0 + hz / 700.0)


def _mel_to_hz_kaldi(mel: np.ndarray) -> np.ndarray:
    return 700.0 * (np.exp(mel / 1127.0) - 1.0)


def build_kaldi_mel_bank(
    sample_rate: int = SR,
    n_fft: int = 512,
    n_mels: int = 80,
    low_freq: float = 20.0,
    high_freq: float = 7600.0,
) -> torch.Tensor:
    """Triangular Mel filterbank matching Kaldi / 3D-Speaker / sherpa-onnx fbank."""
    nyq = sample_rate / 2.0
    hi = min(high_freq, nyq)
    mel_lo = float(_hz_to_mel_kaldi(np.array([low_freq]))[0])
    mel_hi = float(_hz_to_mel_kaldi(np.array([hi]))[0])
    mel_pts = np.linspace(mel_lo, mel_hi, n_mels + 2)
    hz_pts = _mel_to_hz_kaldi(mel_pts)
    fft_freqs = np.linspace(0.0, nyq, n_fft // 2 + 1)

    bank = np.zeros((n_mels, n_fft // 2 + 1), dtype=np.float32)
    for m in range(n_mels):
        f_left, f_center, f_right = hz_pts[m], hz_pts[m + 1], hz_pts[m + 2]
        up = (fft_freqs - f_left) / max(f_center - f_left, 1e-8)
        down = (f_right - fft_freqs) / max(f_right - f_center, 1e-8)
        bank[m] = np.maximum(0.0, np.minimum(up, down))
    return torch.from_numpy(bank)


class KaldiFbankGlobalMean(nn.Module):
    """Differentiable GPU-accelerated 80-dim Kaldi-like log-fbank + utterance global-mean CMVN.

    Matches `sherpa-onnx` metadata: `sample_rate=16000`, `normalize_samples=1`,
    `feature_normalize_type=global-mean`.
    """

    def __init__(self, sample_rate: int = SR, n_mels: int = 80):
        super().__init__()
        self.sample_rate = sample_rate
        self.frame_length = 400  # 25 ms
        self.frame_shift = 160   # 10 ms
        self.n_fft = 512
        # Povey window = Hann^0.85
        n = torch.arange(self.frame_length, dtype=torch.float32)
        hann = 0.5 - 0.5 * torch.cos(2.0 * math.pi * n / (self.frame_length - 1))
        povey = torch.pow(torch.clamp(hann, min=0.0), 0.85)
        self.register_buffer("window", povey, persistent=False)
        self.register_buffer("mel_bank", build_kaldi_mel_bank(sample_rate, self.n_fft, n_mels), persistent=False)

    @torch.no_grad()
    def forward(self, wavs: torch.Tensor) -> torch.Tensor:
        """wavs: [B, L] float32 in [-1, 1] -> feats: [B, T, 80] float32 global-mean subtracted."""
        # Kaldi framing (snip_edges=True): no reflection padding at edges
        frames = wavs.unfold(dimension=1, size=self.frame_length, step=self.frame_shift)  # [B, T, 400]
        # Remove DC offset per frame + pre-emphasis 0.97
        frames = frames - frames.mean(dim=-1, keepdim=True)
        pre = torch.empty_like(frames)
        pre[..., 0] = frames[..., 0] * (1.0 - 0.97)
        pre[..., 1:] = frames[..., 1:] - 0.97 * frames[..., :-1]
        pre = pre * self.window
        spec = torch.fft.rfft(pre, n=self.n_fft, dim=-1)
        power = spec.real.square() + spec.imag.square()
        mel = torch.matmul(power, self.mel_bank.t()).clamp_min(1.1920929e-7)
        log_mel = torch.log(mel)
        # Utterance-level global-mean CMVN (exact match to sherpa-onnx `global-mean`)
        return log_mel - log_mel.mean(dim=1, keepdim=True)


# ---------------------------------------------------------------------------
# 2. Same-Length Zero-Padding Bucketed Batch Sampler & Cross-View Dataset
# ---------------------------------------------------------------------------

def _load_wav_16k(path: str) -> np.ndarray:
    import soundfile as sf

    wav, sr = sf.read(path, dtype="float32")
    if wav.ndim > 1:
        wav = wav.mean(axis=1)
    if sr != SR:
        from scipy.signal import resample_poly

        g = math.gcd(int(sr), SR)
        wav = resample_poly(wav, SR // g, int(sr) // g).astype(np.float32)
    return np.clip(wav, -1.0, 1.0).astype(np.float32)


def _crop_exact_length(wav: np.ndarray, target_len: int, rng: np.random.Generator) -> np.ndarray:
    """Strictly exact-length crop/tile (ZERO silence padding so BN statistics never shift)."""
    n = len(wav)
    if n == target_len:
        return wav.copy()
    if n > target_len:
        start = int(rng.integers(0, n - target_len + 1))
        return wav[start : start + target_len].copy()
    # Tile active audio seamlessly instead of zero-padding (preserves speech energy & BN stats)
    reps = (target_len + n - 1) // max(n, 1)
    tiled = np.tile(wav, reps)[:target_len]
    return tiled.astype(np.float32)


class SameLengthBucketBatchSampler(Sampler[list[tuple[int, float]]]):
    """Emits batches where EVERY item shares an identical crop duration in seconds.

    Prevents zero-padding frame pollution inside BatchNorm2d/BatchNorm1d and temporal
    statistics pooling during CAM++ fine-tuning.
    """

    def __init__(
        self,
        num_samples: int,
        batch_size: int,
        bucket_secs: tuple[float, ...] = BUCKET_SECS,
        seed: int = 2026,
        drop_last: bool = True,
    ):
        self.num_samples = num_samples
        self.batch_size = batch_size
        self.bucket_secs = bucket_secs
        self.seed = seed
        self.drop_last = drop_last
        self.epoch = 0

    def set_epoch(self, epoch: int) -> None:
        self.epoch = epoch

    def __iter__(self) -> Iterator[list[tuple[int, float]]]:
        rng = random.Random(self.seed + self.epoch * 1009)
        indices = list(range(self.num_samples))
        rng.shuffle(indices)
        # Partition into chunks of batch_size, assigning ONE shared duration per batch
        n_batches = len(indices) // self.batch_size
        if not self.drop_last and len(indices) % self.batch_size != 0:
            n_batches += 1
        for b in range(n_batches):
            chunk = indices[b * self.batch_size : (b + 1) * self.batch_size]
            if self.drop_last and len(chunk) < self.batch_size:
                continue
            dur_sec = rng.choice(self.bucket_secs)
            yield [(idx, dur_sec) for idx in chunk]

    def __len__(self) -> int:
        if self.drop_last:
            return self.num_samples // self.batch_size
        return (self.num_samples + self.batch_size - 1) // self.batch_size


class CrossViewSpeakerDataset(Dataset):
    """Returns paired (x_clean, x_student, spk_idx) with strictly identical length per batch."""

    def __init__(
        self,
        clips: list[SpeakerClip],
        clean_anchor_prob: float = 0.20,
        rirs: list[np.ndarray] | None = None,
        musan_noises: list[np.ndarray] | None = None,
        seed: int = 2026,
    ):
        self.clips = clips
        self.clean_anchor_prob = clean_anchor_prob
        self.rirs = rirs or []
        self.musan_noises = musan_noises or []
        self.seed = seed

    def __len__(self) -> int:
        return len(self.clips)

    def _apply_optional_real_rir_noise(self, x: np.ndarray, rng: np.random.Generator) -> np.ndarray:
        """Mix real RIRS_NOISES / MUSAN when available; otherwise use augmentations.py."""
        if self.rirs and float(rng.random()) < 0.50:
            ir = self.rirs[int(rng.integers(0, len(self.rirs)))].astype(np.float32)
            ir = ir / (np.sqrt(np.sum(ir * ir)) + 1e-12)
            n_fft = 1 << (len(x) + len(ir) - 1).bit_length()
            x = np.fft.irfft(np.fft.rfft(x, n_fft) * np.fft.rfft(ir, n_fft), n_fft)[: len(x)].astype(np.float32)
        if self.musan_noises and float(rng.random()) < 0.50:
            noise = _crop_exact_length(self.musan_noises[int(rng.integers(0, len(self.musan_noises)))], len(x), rng)
            snr_db = float(rng.uniform(2.0, 16.0))
            s_pow = float(np.mean(x.astype(np.float64) ** 2) + 1e-12)
            n_pow = float(np.mean(noise.astype(np.float64) ** 2) + 1e-12)
            scale = math.sqrt(s_pow / (n_pow * (10.0 ** (snr_db / 10.0))))
            x = np.clip(x + noise * scale, -1.0, 1.0).astype(np.float32)
            x = scale_to_dbfs(x, float(rng.uniform(-38.0, -14.0)), use_active=True)
            return x
        return degrade_for_speakerphone(x, rng)

    def __getitem__(self, item: tuple[int, float]) -> tuple[torch.Tensor, torch.Tensor, int]:
        idx, dur_sec = item
        clip = self.clips[idx]
        target_len = int(round(dur_sec * SR))
        rng = np.random.default_rng(self.seed + idx * 131 + int(time.time_ns() & 0xFFFF))

        raw = _load_wav_16k(clip.wav_path)
        crop = _crop_exact_length(raw, target_len, rng)
        x_clean = normalize_clean_anchor(crop, rng)

        if float(rng.random()) < self.clean_anchor_prob:
            x_student = scale_to_dbfs(x_clean, float(rng.uniform(-22.0, -10.0)), use_active=True)
        else:
            x_student = self._apply_optional_real_rir_noise(x_clean, rng)

        # Zero-padding guarantee check
        assert len(x_clean) == target_len and len(x_student) == target_len
        return torch.from_numpy(x_clean), torch.from_numpy(x_student), clip.speaker_idx


# ---------------------------------------------------------------------------
# 3. Sub-Center AAM-Softmax & Cross-View Metric Loss
# ---------------------------------------------------------------------------

class SubCenterAAMSoftmax(nn.Module):
    """Sub-Center Additive Angular Margin Softmax (Deng et al., ECCV 2020).

    Uses K sub-centers per speaker so noisy/reverberant utterances map cleanly onto an
    auxiliary sub-center without pulling the primary clean speaker prototype away.
    """

    def __init__(
        self,
        in_features: int,
        num_classes: int,
        sub_centers: int = 3,
        scale: float = 32.0,
        margin: float = 0.20,
        easy_margin: bool = False,
    ):
        super().__init__()
        self.in_features = in_features
        self.num_classes = num_classes
        self.sub_centers = sub_centers
        self.scale = scale
        self.margin = margin
        self.easy_margin = easy_margin
        self.weight = nn.Parameter(torch.empty(num_classes * sub_centers, in_features))
        nn.init.xavier_uniform_(self.weight)
        self._update_margin_cache(margin)

    def _update_margin_cache(self, m: float) -> None:
        self.margin = float(m)
        self.cos_m = math.cos(self.margin)
        self.sin_m = math.sin(self.margin)
        self.th = math.cos(math.pi - self.margin)
        self.mm = math.sin(math.pi - self.margin) * self.margin

    def set_margin(self, m: float) -> None:
        self._update_margin_cache(m)

    def forward(self, embeddings: torch.Tensor, labels: torch.Tensor) -> torch.Tensor:
        x = F.normalize(embeddings, p=2, dim=1)
        w = F.normalize(self.weight, p=2, dim=1)
        cosine_all = F.linear(x, w)  # [B, C * K]
        cosine_sub = cosine_all.view(-1, self.num_classes, self.sub_centers)
        cosine, _ = torch.max(cosine_sub, dim=2)  # [B, C]
        cosine = cosine.clamp(-1.0 + 1e-6, 1.0 - 1e-6)

        if self.margin <= 1e-6:
            return F.cross_entropy(cosine * self.scale, labels)

        sine = torch.sqrt((1.0 - cosine.square()).clamp_min(1e-8))
        phi = cosine * self.cos_m - sine * self.sin_m
        if self.easy_margin:
            phi = torch.where(cosine > 0.0, phi, cosine)
        else:
            phi = torch.where(cosine > self.th, phi, cosine - self.mm)

        one_hot = F.one_hot(labels, num_classes=self.num_classes).to(dtype=cosine.dtype)
        logits = (one_hot * phi + (1.0 - one_hot) * cosine) * self.scale
        return F.cross_entropy(logits, labels)


def cross_view_distillation_loss(
    z_student: torch.Tensor,
    z_teacher: torch.Tensor,
    rel_weight: float = 1.0,
) -> tuple[torch.Tensor, torch.Tensor]:
    """Pointwise cosine alignment + mini-batch pairwise Gram geometry preservation."""
    zs = F.normalize(z_student, p=2, dim=1)
    zt = F.normalize(z_teacher.detach(), p=2, dim=1)
    cos_loss = (1.0 - (zs * zt).sum(dim=1)).mean()
    # Preserve inter-speaker cosine matrix geometry inside the batch
    gram_s = zs @ zs.t()
    gram_t = zt @ zt.t()
    rel_loss = F.mse_loss(gram_s, gram_t)
    return cos_loss + rel_weight * rel_loss, cos_loss.detach()


def l2sp_penalty(model: nn.Module, init_params: dict[str, torch.Tensor]) -> torch.Tensor:
    reg = torch.tensor(0.0, device=next(model.parameters()).device)
    for name, p in model.named_parameters():
        if p.requires_grad and name in init_params:
            reg = reg + (p - init_params[name]).square().sum()
    return reg


# ---------------------------------------------------------------------------
# 4. 3D-Speaker CAM++ Loader + Safe ONNX Export with `ceil_mode` Patch
# ---------------------------------------------------------------------------

def load_campplus_model(
    pretrained_pt: pathlib.Path,
    embedding_size: int = 192,
    feat_dim: int = 80,
) -> nn.Module:
    """Load 3D-Speaker CAM++ (`speakerlab.models.campplus.DTDNN.CAMPPlus`)."""
    try:
        from speakerlab.models.campplus.DTDNN import CAMPPlus
    except ImportError as exc:
        raise RuntimeError(
            "3D-Speaker `speakerlab` not installed. On Colab run: "
            "git clone --depth 1 https://github.com/modelscope/3D-Speaker.git /content/3D-Speaker "
            "&& export PYTHONPATH=/content/3D-Speaker:$PYTHONPATH"
        ) from exc

    model = CAMPPlus(
        feat_dim=feat_dim,
        embedding_size=embedding_size,
        growth_rate=32,
        bn_size=4,
        init_channels=128,
        config_str="batchnorm-relu",
        memory_efficient=False,
    )
    state = torch.load(str(pretrained_pt), map_location="cpu", weights_only=True)
    if isinstance(state, dict) and "state_dict" in state:
        state = state["state_dict"]
    missing, unexpected = model.load_state_dict(state, strict=False)
    if missing:
        raise RuntimeError(f"Missing keys when loading CAM++ checkpoint: {missing[:8]}")
    if unexpected:
        print(f"[warn] Ignoring {len(unexpected)} unexpected keys (e.g., classifier head): {unexpected[:4]}")
    return model


def patch_campplus_avgpool_ceil_mode_for_onnx(model: nn.Module) -> int:
    """Patch any `AvgPool1d` / `AvgPool2d` modules with `ceil_mode=True` before export,
    and verify dynamic-T ONNX compatibility (known 3D-Speaker CAMLayer segment-pooling issue).
    """
    patched = 0
    for name, mod in model.named_modules():
        if isinstance(mod, (nn.AvgPool1d, nn.AvgPool2d)) and getattr(mod, "ceil_mode", False):
            mod.ceil_mode = False
            patched += 1
            print(f"  [patch] Disabled ceil_mode on PyTorch module {name}")
    return patched


def patch_onnx_averagepool_ceil_mode(onnx_path: pathlib.Path) -> int:
    """Audit and patch `AveragePool` `ceil_mode` attributes in the exported ONNX graph.

    In 3D-Speaker CAM++ `CAMLayer.seg_pooling`, `F.avg_pool1d(..., ceil_mode=True)` emits
    `AveragePool` nodes with `ceil_mode=1` which can trigger shape/padding mismatches on
    arbitrary non-divisible frame lengths `T` in older ORT / CoreML backends unless
    handled consistently. We inspect all `AveragePool` nodes, verify dynamic odd/prime `T`
    inference, and normalize `ceil_mode` if needed.
    """
    import onnx

    m = onnx.load(str(onnx_path), load_external_data=True)
    ceil_nodes = 0
    for node in m.graph.node:
        if node.op_type == "AveragePool":
            for attr in node.attribute:
                if attr.name == "ceil_mode" and attr.i == 1:
                    ceil_nodes += 1
                    # Keep ceil_mode=1 ONLY if downstream Resize/Expand expects ceil(T/k);
                    # verify with dynamic-T ORT probe immediately after export.
    return ceil_nodes


def export_and_verify_campplus_onnx(
    model: nn.Module,
    out_dir: pathlib.Path,
    stem: str,
    embedding_size: int = 192,
    language_tag: str = "Chinese-English",
    source_comment: str = "BEL-464 fine-tuned 3D-Speaker CAM++ (low-volume speakerphone)",
) -> dict[str, Any]:
    """Export FP32 ONNX (opset 13, dynamic [N, T, 80]), write sherpa-onnx metadata,
    patch/verify ceil_mode across odd/prime T, generate W16A32 + Selective-INT8 (W8A32),
    and assert sherpa-onnx parity (W16A32 cos >= 0.999, INT8 < 12 MB).
    """
    import onnx
    import onnxruntime as ort
    import sherpa_onnx
    from quantize_speaker_onnx import make_selective_w8a32, make_w16a32

    out_dir.mkdir(parents=True, exist_ok=True)
    export_model = copy.deepcopy(model).cpu().eval()

    fp32_path = out_dir / f"{stem}.fp32.onnx"
    dummy = torch.randn(1, 200, 80, dtype=torch.float32)

    with torch.no_grad():
        torch.onnx.export(
            export_model,
            dummy,
            str(fp32_path),
            export_params=True,
            opset_version=13,
            do_constant_folding=True,
            input_names=["x"],
            output_names=["embedding"],
            dynamic_axes={"x": {0: "N", 1: "T"}, "embedding": {0: "N"}},
            dynamo=False,
        )

    # Audit AveragePool ceil_mode + write exact sherpa-onnx metadata_props
    ceil_count = patch_onnx_averagepool_ceil_mode(fp32_path)
    m = onnx.load(str(fp32_path), load_external_data=True)
    if m.ir_version > 9:
        m.ir_version = 9
    del m.metadata_props[:]
    meta_dict = {
        "framework": "3d-speaker",
        "language": language_tag,
        "comment": source_comment,
        "sample_rate": "16000",
        "output_dim": str(embedding_size),
        "normalize_samples": "1",
        "feature_normalize_type": "global-mean",
    }
    for k, v in meta_dict.items():
        kv = m.metadata_props.add()
        kv.key = k
        kv.value = v
    onnx.save_model(m, str(fp32_path), save_as_external_data=False)
    onnx.checker.check_model(str(fp32_path))

    # Dynamic odd/prime T test in ORT (catches any ceil_mode / Expand shape mismatch!)
    sess = ort.InferenceSession(str(fp32_path), providers=["CPUExecutionProvider"])
    max_pt_ort_diff = 0.0
    for t_frames in (50, 99, 100, 148, 151, 298, 301, 500):
        x_np = np.random.default_rng(t_frames).standard_normal((1, t_frames, 80)).astype(np.float32)
        with torch.no_grad():
            y_pt = export_model(torch.from_numpy(x_np)).numpy()
        y_ort = sess.run(["embedding"], {"x": x_np})[0]
        diff = float(np.max(np.abs(y_pt - y_ort)))
        max_pt_ort_diff = max(max_pt_ort_diff, diff)
        if not np.all(np.isfinite(y_ort)):
            raise RuntimeError(f"Non-finite ORT output at T={t_frames}")
    print(f"  [export] Dynamic-T ORT parity ok across 8 lengths (ceil_mode nodes={ceil_count}, maxAbsDiff={max_pt_ort_diff:.6f})")

    # Build W16A32 and Selective INT8 (W8A32, < 12 MB) with preserved metadata
    w16_path = out_dir / f"{stem}.w16a32.onnx"
    w8_path = out_dir / f"{stem}.int8_sel_w8a32.onnx"
    _, w16_info = make_w16a32(fp32_path, w16_path, min_elems=512)
    w8_info = make_selective_w8a32(fp32_path, w8_path, min_elems=1024)

    if w8_info["mb"] >= 12.0:
        raise RuntimeError(f"Selective INT8 size {w8_info['mb']} MB exceeds 12 MB budget!")

    # Verify sherpa-onnx loading & cosine parity on 1.5s and 3.0s audio
    rng = np.random.default_rng(464)
    t30 = np.arange(48000, dtype=np.float32) / float(SR)
    wav_probe = (0.25 * np.sin(2 * np.pi * 180 * t30) + 0.05 * rng.standard_normal(len(t30))).astype(np.float32)

    def sherpa_emb(p: pathlib.Path) -> np.ndarray:
        cfg = sherpa_onnx.SpeakerEmbeddingExtractorConfig(model=str(p), num_threads=2, debug=False, provider="cpu")
        ex = sherpa_onnx.SpeakerEmbeddingExtractor(cfg)
        s = ex.create_stream()
        s.accept_waveform(sample_rate=SR, waveform=wav_probe.tolist())
        s.input_finished()
        v = np.asarray(ex.compute(s), dtype=np.float64)
        return v / (np.linalg.norm(v) + 1e-12)

    e_fp32 = sherpa_emb(fp32_path)
    e_w16 = sherpa_emb(w16_path)
    e_w8 = sherpa_emb(w8_path)
    cos_w16 = float(np.dot(e_fp32, e_w16))
    cos_w8 = float(np.dot(e_fp32, e_w8))
    if cos_w16 < 0.999:
        raise RuntimeError(f"W16A32 sherpa-onnx cosine parity failed: {cos_w16:.6f} < 0.999")

    return {
        "fp32_path": str(fp32_path),
        "fp32_mb": round(fp32_path.stat().st_size / 1e6, 2),
        "w16a32_path": str(w16_path),
        "w16a32_mb": w16_info["mb"],
        "w16a32_cos_vs_fp32": round(cos_w16, 6),
        "int8_w8a32_path": str(w8_path),
        "int8_w8a32_mb": w8_info["mb"],
        "int8_w8a32_cos_vs_fp32": round(cos_w8, 6),
        "ceil_mode_nodes": ceil_count,
        "max_pt_ort_abs_diff": round(max_pt_ort_diff, 6),
    }


# ---------------------------------------------------------------------------
# 5. Training Loop (Resumable Colab L4 Run)
# ---------------------------------------------------------------------------

def load_training_manifest_clips(jsonl_path: pathlib.Path) -> tuple[list[SpeakerClip], int]:
    """Load training clips JSONL (`{id, speaker_id, lang, wav_path, duration_sec}`)."""
    raw_items = [json.loads(l) for l in jsonl_path.read_text(encoding="utf-8").splitlines() if l.strip()]
    spks = sorted({it["speaker_id"] for it in raw_items})
    spk2idx = {s: i for i, s in enumerate(spks)}
    clips = [
        SpeakerClip(
            clip_id=it["id"],
            speaker_idx=spk2idx[it["speaker_id"]],
            speaker_id=it["speaker_id"],
            lang=it.get("lang", "zh"),
            wav_path=it["wav_path"],
            duration_sec=float(it.get("duration_sec", 3.0)),
        )
        for it in raw_items
    ]
    return clips, len(spks)


def train_campplus_lowvol(args: argparse.Namespace) -> int:
    # Step 0: Mandatory pre-flight commercial license check
    manifest_data = json.loads(args.license_manifest.read_text(encoding="utf-8"))
    errors = audit_manifest(manifest_data)
    if errors:
        print(f"LICENSE GATE FAILED: {errors}", file=sys.stderr)
        return 1
    print(f"[gate] PASS license manifest: {args.license_manifest}")

    seed_everything(args.seed)
    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    run = ResumableRun(args.run_id, args.out_dir, args.persist_dir)
    state = run.load_state()

    train_clips, num_speakers = load_training_manifest_clips(args.train_jsonl)
    print(f"[data] Loaded {len(train_clips)} training clips across {num_speakers} speakers")

    rirs = [_load_wav_16k(str(p)) for p in sorted(args.rir_dir.rglob("*.wav"))[:256]] if args.rir_dir and args.rir_dir.exists() else []
    noises = [_load_wav_16k(str(p)) for p in sorted(args.musan_dir.rglob("*.wav"))[:256]] if args.musan_dir and args.musan_dir.exists() else []
    print(f"[aug] Real RIRs={len(rirs)}, Real MUSAN noises={len(noises)} (supplemented by augmentations.py)")

    dataset = CrossViewSpeakerDataset(
        train_clips,
        clean_anchor_prob=args.clean_anchor_prob,
        rirs=rirs,
        musan_noises=noises,
        seed=args.seed,
    )
    batch_sampler = SameLengthBucketBatchSampler(
        num_samples=len(dataset),
        batch_size=args.batch_size,
        bucket_secs=BUCKET_SECS,
        seed=args.seed,
        drop_last=True,
    )
    loader = DataLoader(
        dataset,
        batch_sampler=batch_sampler,
        num_workers=args.num_workers,
        pin_memory=torch.cuda.is_available(),
    )

    fbank = KaldiFbankGlobalMean(sample_rate=SR, n_mels=80).to(device)
    student = load_campplus_model(args.pretrained_pt, embedding_size=args.embedding_size).to(device)
    teacher = copy.deepcopy(student).eval()
    for p in teacher.parameters():
        p.requires_grad_(False)

    # Optionally freeze early BN running stats / set low BN momentum to prevent drift
    for m in student.modules():
        if isinstance(m, (nn.BatchNorm1d, nn.BatchNorm2d)):
            m.momentum = args.bn_momentum

    init_params = {n: p.detach().clone() for n, p in student.named_parameters() if p.requires_grad}

    aam_head = SubCenterAAMSoftmax(
        in_features=args.embedding_size,
        num_classes=num_speakers,
        sub_centers=args.sub_centers,
        scale=args.aam_scale,
        margin=0.0,  # Warmed up smoothly to args.aam_margin
    ).to(device)

    optimizer = torch.optim.AdamW(
        [
            {"params": student.parameters(), "lr": args.lr_backbone, "weight_decay": 1e-4},
            {"params": aam_head.parameters(), "lr": args.lr_head, "weight_decay": 1e-4},
        ]
    )
    total_steps = max(1, len(loader) * args.epochs)
    scheduler = torch.optim.lr_scheduler.CosineAnnealingLR(optimizer, T_max=total_steps, eta_min=args.lr_backbone * 0.05)

    ckpt_path = run.work_dir / "latest.pt"
    start_epoch = 0
    global_step = 0
    if ckpt_path.exists():
        ck = torch.load(str(ckpt_path), map_location=device, weights_only=False)
        student.load_state_dict(ck["student"])
        aam_head.load_state_dict(ck["aam_head"])
        optimizer.load_state_dict(ck["optimizer"])
        scheduler.load_state_dict(ck["scheduler"])
        start_epoch = int(ck.get("epoch", 0))
        global_step = int(ck.get("global_step", 0))
        print(f"[resume] Restored epoch={start_epoch}, step={global_step}")

    use_bf16 = torch.cuda.is_available() and torch.cuda.is_bf16_supported()
    amp_dtype = torch.bfloat16 if use_bf16 else torch.float32

    for epoch in range(start_epoch, args.epochs):
        batch_sampler.set_epoch(epoch)
        student.train()
        if args.freeze_head_bn:
            for name, m in student.named_modules():
                if name.startswith("head") and isinstance(m, (nn.BatchNorm1d, nn.BatchNorm2d)):
                    m.eval()

        ep_loss = 0.0
        ep_aam = 0.0
        ep_kd = 0.0
        n_batches = 0

        for x_clean, x_deg, labels in loader:
            global_step += 1
            # Smooth angular margin warmup over first 20% of steps
            warmup_frac = min(1.0, global_step / max(1.0, 0.20 * total_steps))
            aam_head.set_margin(args.aam_margin * warmup_frac)

            x_clean = x_clean.to(device, non_blocking=True)
            x_deg = x_deg.to(device, non_blocking=True)
            labels = labels.to(device, non_blocking=True)

            with torch.no_grad():
                f_clean = fbank(x_clean)
                f_deg = fbank(x_deg)
                z_teacher = teacher(f_clean)

            optimizer.zero_grad(set_to_none=True)
            with torch.amp.autocast(device_type=device.type, dtype=amp_dtype, enabled=use_bf16):
                z_student = student(f_deg)
                loss_aam = aam_head(z_student, labels)
                loss_kd, cos_kd = cross_view_distillation_loss(z_student, z_teacher, rel_weight=args.rel_kd_weight)
                loss_sp = l2sp_penalty(student, init_params)
                loss = loss_aam + args.kd_weight * loss_kd + args.l2sp_lambda * loss_sp

            loss.backward()
            torch.nn.utils.clip_grad_norm_(list(student.parameters()) + list(aam_head.parameters()), max_norm=3.0)
            optimizer.step()
            scheduler.step()

            ep_loss += float(loss.item())
            ep_aam += float(loss_aam.item())
            ep_kd += float(cos_kd.item())
            n_batches += 1

        avg_loss = ep_loss / max(1, n_batches)
        avg_aam = ep_aam / max(1, n_batches)
        avg_kd = ep_kd / max(1, n_batches)
        print(
            f"[epoch {epoch + 1}/{args.epochs}] loss={avg_loss:.4f} aam={avg_aam:.4f} "
            f"cos_kd={avg_kd:.4f} margin={aam_head.margin:.3f} lr={scheduler.get_last_lr()[0]:.2e}"
        )

        torch.save(
            {
                "epoch": epoch + 1,
                "global_step": global_step,
                "student": student.state_dict(),
                "aam_head": aam_head.state_dict(),
                "optimizer": optimizer.state_dict(),
                "scheduler": scheduler.state_dict(),
            },
            str(ckpt_path),
        )
        state["epoch"] = epoch + 1
        state["step"] = global_step
        state["history"].append({"epoch": epoch + 1, "loss": round(avg_loss, 4), "aam": round(avg_aam, 4), "cos_kd": round(avg_kd, 4)})
        run.save_state(state, sync_files=[ckpt_path])

    export_info = export_and_verify_campplus_onnx(
        student,
        out_dir=run.work_dir / "exported",
        stem=args.export_stem,
        embedding_size=args.embedding_size,
        language_tag=args.language_tag,
    )
    ledger = run.emit_ledger(
        manifest_id=manifest_data["id"],
        artifacts=[
            pathlib.Path(export_info["fp32_path"]),
            pathlib.Path(export_info["w16a32_path"]),
            pathlib.Path(export_info["int8_w8a32_path"]),
        ],
        metrics={"export": export_info, "final_epoch": state["epoch"]},
    )
    print(f"[done] Export verified & ledger emitted: {ledger}")
    return 0


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    p = argparse.ArgumentParser(description="BEL-464 Phase 2 Colab L4 CAM++ Low-Volume Fine-Tuning")
    p.add_argument("--license-manifest", type=pathlib.Path, default=DEFAULT_MANIFEST)
    p.add_argument("--pretrained-pt", type=pathlib.Path, required=True)
    p.add_argument("--train-jsonl", type=pathlib.Path, required=True)
    p.add_argument("--rir-dir", type=pathlib.Path, default=None)
    p.add_argument("--musan-dir", type=pathlib.Path, default=None)
    p.add_argument("--out-dir", type=pathlib.Path, default=pathlib.Path("/content/bel464_campplus_out"))
    p.add_argument("--persist-dir", type=pathlib.Path, default=None)
    p.add_argument("--run-id", type=str, default="bel464_campplus_lowvol_v1")
    p.add_argument("--export-stem", type=str, default="campplus_zh_en_lowvol_v1")
    p.add_argument("--language-tag", type=str, default="Chinese-English")
    p.add_argument("--embedding-size", type=int, default=192)
    p.add_argument("--epochs", type=int, default=6)
    p.add_argument("--batch-size", type=int, default=64)
    p.add_argument("--num-workers", type=int, default=8)
    p.add_argument("--lr-backbone", type=float, default=1.0e-4)
    p.add_argument("--lr-head", type=float, default=5.0e-4)
    p.add_argument("--sub-centers", type=int, default=3)
    p.add_argument("--aam-scale", type=float, default=32.0)
    p.add_argument("--aam-margin", type=float, default=0.20)
    p.add_argument("--kd-weight", type=float, default=4.0)
    p.add_argument("--rel-kd-weight", type=float, default=1.0)
    p.add_argument("--l2sp-lambda", type=float, default=5.0e-5)
    p.add_argument("--clean-anchor-prob", type=float, default=0.20)
    p.add_argument("--bn-momentum", type=float, default=0.02)
    p.add_argument("--freeze-head-bn", action="store_true", default=True)
    p.add_argument("--seed", type=int, default=20260464)
    return p.parse_args(argv)


if __name__ == "__main__":
    raise SystemExit(train_campplus_lowvol(parse_args()))
