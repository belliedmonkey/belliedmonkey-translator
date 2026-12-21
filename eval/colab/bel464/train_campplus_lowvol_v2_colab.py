#!/usr/bin/env python3
"""BEL-474 (Tier 2C): Colab L4 Low-Volume & Multi-Crop CAM++ Speaker SV v2 Trainer.

Upgrades BEL-464 v1 (`train_campplus_lowvol_colab.py`) to close BOTH honest caveats
documented in `docs/qa/experiments/bel464-speaker-sv-20261220/REPORT.md`:

  1. Break EN `vol38` 3.0s EER <= 3.0% (v1 stalled at 5.00%):
     - Expands EN training speakers from ~250 (`train-clean-100`) to ~800-1,000 speakers
       by streaming commercial-clean `openslr/librispeech_asr` `all/train.clean.360`
       parquet shards directly from fast HuggingFace CDN (zero slow openslr.org tarballs!),
       strictly speaker-disjoint from `test-clean` AND `dev-clean`.
     - Enriches compound speakerphone augmentation with real 16 kHz MIT IR Survey RIRs
       (`davidscripka/MIT_environmental_impulse_responses`, CC-BY-4.0) blended with
       `pyroomacoustics` (MIT) shoebox RIRs + real on-the-fly dynamic 2-5 speaker
       multilingual babble (strictly from other training speakers) + speakerphone
       bandpass (`240-5800 Hz`) + low-volume scaling (`-40..-18 dBFS`).

  2. Eliminate `1.5s` short-window regression & over-splitting (v1 EN `1.5s` cluster
     dropped 82.9% -> 75.4%, over-split rose 50% -> 80%):
     - Explicit Multi-Crop Cross-View Distillation: for every training utterance, a
       frozen Clean-Teacher CAM++ encodes a clean `3.0s` active-speech view (`z_t3`),
       and supervises BOTH a `3.0s` degraded/clean student view (`z_s3`) AND a `1.5s`
       short active-speech degraded/clean crop (`z_s15`) to align with `z_t3`.
     - `P x K` balanced speaker batching (`P=32` speakers x `K=2` utterances) with
       strong Relational Pairwise Gram preservation (`G_3s`, `G_15s`, and cross-length
       `G_15s_3s` matched to `G_t3`) + Sub-Center AAM-Softmax (`K=3`, `s=32`, gentler
       margin `m=0.0->0.20` warmup, `label_smoothing=0.05`) + clean anchor replay on
       both `3.0s` (22%) and `1.5s` (30%) so cosine geometry never hyper-clusters.

  3. Turnkey Colab Validation & Safe SherpaOnnxC 1.13.8 Export:
     - Evaluates speaker-disjoint validation EER, 3s Self-Suppression TAR@1%FRR, and
       Online Clustering (Turn Acc & Over-Split Rate) across BOTH `1.5s` and `3.0s`
       windows and all 4 regimes (`clean`, `vol58_pip`, `vol38_quiet`, `noise5db_babble`).
     - Exports `campplus_zh_en_lowvol_v2.w16a32.onnx` (~14.59 MB), `.fp32.onnx`,
       `.int8_sel_w8a32.onnx`, and `SHA256SUMS` with exact SherpaOnnxC 1.13.8
       `metadata_props` and 10-length odd/prime frame `AveragePool` parity checks.

100% Commercial-Clean Guarantee:
  - Pre-flight license gate (`eval/colab/check_license.py` on
    `eval/colab/manifests/bel474-speaker-sv-v2-train.json`) runs before touching GPU.
  - Strictly excludes CN-Celeb, VoxBlink2, AISHELL-4, and openslr.org slow tarballs.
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
import subprocess
import sys
import tarfile
import time
import urllib.request
import wave
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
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
from train_checkpoint_template import ResumableRun, seed_everything, sha256_file  # noqa: E402
from augmentations import (  # noqa: E402
    SR,
    active_rms_dbfs,
    apply_room_reverb,
    apply_speaker_bandpass,
    make_eval_regime_audio,
    mix_snr,
    normalize_clean_anchor,
    scale_to_dbfs,
    synth_noise,
)
from eval_speaker_sv import (  # noqa: E402
    REGIMES,
    WINDOWS,
    compute_eer,
    compute_tar_at_max_frr_other,
    run_online_clustering_conv,
    trim_leading_trailing_silence,
)

DEFAULT_MANIFEST = COLAB_DIR / "manifests" / "bel474-speaker-sv-v2-train.json"
LONG_SEC = 3.0
SHORT_SEC = 1.5
LONG_SAMPLES = int(round(LONG_SEC * SR))    # 48,000 samples -> 298 fbank frames
SHORT_SAMPLES = int(round(SHORT_SEC * SR))  # 24,000 samples -> 148 fbank frames
ODD_PRIME_FRAME_LENGTHS = (50, 99, 100, 148, 149, 151, 251, 298, 301, 500)

MIT_IR_HF_REPO = "davidscripka/MIT_environmental_impulse_responses"
LIBRISPEECH_HF_REPO = "openslr/librispeech_asr"
CV17_HF_REPO = "fsicoli/common_voice_17_0"
CAMPPLUS_MS_URLS = (
    "https://modelscope.ai/models/iic/speech_campplus_sv_zh_en_16k-common_advanced/resolve/master/campplus_cn_en_common.pt",
    "https://www.modelscope.cn/models/iic/speech_campplus_sv_zh_en_16k-common_advanced/resolve/master/campplus_cn_en_common.pt",
)


@dataclass
class SpeakerClip:
    clip_id: str
    speaker_idx: int
    speaker_id: str
    lang: str
    wav_path: str
    duration_sec: float


# ---------------------------------------------------------------------------
# 1. Audio I/O, Decoding & Active-Speech Trimming Helpers
# ---------------------------------------------------------------------------

def write_wav_pcm16(path: pathlib.Path, wav: np.ndarray) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    pcm = np.clip(np.round(wav * 32767.0), -32768, 32767).astype("<i2")
    with wave.open(str(path), "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(SR)
        wf.writeframes(pcm.tobytes())


def load_wav_16k(path: str) -> np.ndarray:
    """Fast 16 kHz mono float32 loader (uses stdlib wave for PCM16, soundfile fallback)."""
    try:
        with wave.open(path, "rb") as wf:
            if wf.getframerate() == SR and wf.getnchannels() == 1 and wf.getsampwidth() == 2:
                raw = wf.readframes(wf.getnframes())
                return np.frombuffer(raw, dtype="<i2").astype(np.float32) / 32768.0
    except Exception:
        pass

    import soundfile as sf

    wav, sr = sf.read(path, dtype="float32")
    if wav.ndim > 1:
        wav = wav.mean(axis=1)
    if sr != SR:
        from scipy.signal import resample_poly

        g = math.gcd(int(sr), SR)
        wav = resample_poly(wav, SR // g, int(sr) // g).astype(np.float32)
    return np.clip(wav, -1.0, 1.0).astype(np.float32)


def decode_audio_bytes_16k(
    raw: bytes,
    min_sec: float = 1.8,
    max_sec: float = 12.0,
    trim_min_sec: float = 1.8,
) -> np.ndarray | None:
    """Decode FLAC/WAV/MP3 bytes to 16 kHz mono float32 and trim boundary silence."""
    wav: np.ndarray | None = None
    sr = SR
    try:
        import soundfile as sf

        data, sr = sf.read(io.BytesIO(raw), dtype="float32")
        if data.ndim > 1:
            data = data.mean(axis=1)
        wav = data.astype(np.float32)
    except Exception:
        # Fallback to ffmpeg pipe (guarantees MP3 decoding even on minimal libsndfile builds)
        try:
            proc = subprocess.run(
                [
                    "ffmpeg",
                    "-hide_banner",
                    "-loglevel",
                    "error",
                    "-i",
                    "pipe:0",
                    "-f",
                    "f32le",
                    "-ac",
                    "1",
                    "-ar",
                    str(SR),
                    "pipe:1",
                ],
                input=raw,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                check=True,
                timeout=15,
            )
            wav = np.frombuffer(proc.stdout, dtype=np.float32).copy()
            sr = SR
        except Exception:
            return None

    if wav is None or len(wav) == 0:
        return None

    if sr != SR:
        from scipy.signal import resample_poly

        g = math.gcd(int(sr), SR)
        wav = resample_poly(wav, SR // g, int(sr) // g).astype(np.float32)

    if float(np.sqrt(np.mean(wav.astype(np.float64) ** 2) + 1e-12)) < 2e-4:
        return None

    wav = trim_leading_trailing_silence(wav, min_sec=trim_min_sec)
    dur = len(wav) / float(SR)
    if dur < min_sec:
        return None
    if dur > max_sec:
        wav = wav[: int(round(max_sec * SR))]
    return np.clip(wav, -1.0, 1.0).astype(np.float32)


def crop_exact_length(wav: np.ndarray, target_len: int, rng: np.random.Generator) -> np.ndarray:
    """Strictly exact-length crop/tile (ZERO silence padding so BN statistics never shift)."""
    n = len(wav)
    if n == target_len:
        return wav.copy()
    if n > target_len:
        start = int(rng.integers(0, n - target_len + 1))
        return wav[start : start + target_len].copy()
    reps = (target_len + n - 1) // max(n, 1)
    return np.tile(wav, reps)[:target_len].astype(np.float32)


def crop_active_short_window(
    wav: np.ndarray,
    target_len: int,
    rng: np.random.Generator,
    n_trials: int = 4,
) -> np.ndarray:
    """Extract a `1.5s` active-speech sub-crop avoiding dead pauses inside longer clips."""
    n = len(wav)
    if n <= target_len:
        return crop_exact_length(wav, target_len, rng)

    utt_db = active_rms_dbfs(wav)
    best_crop: np.ndarray | None = None
    best_db = -120.0
    for _ in range(n_trials):
        start = int(rng.integers(0, n - target_len + 1))
        cand = wav[start : start + target_len]
        cand_db = active_rms_dbfs(cand)
        if cand_db >= utt_db - 8.0:
            return cand.copy()
        if cand_db > best_db:
            best_db = cand_db
            best_crop = cand
    assert best_crop is not None
    return best_crop.copy()


def stable_seed(key: str) -> int:
    return int.from_bytes(hashlib.sha256(key.encode("utf-8")).digest()[:4], "little")


# ---------------------------------------------------------------------------
# 2. Kaldi / Sherpa-ONNX Compatible 80-dim Fbank + Global-Mean CMVN Frontend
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
    """GPU-accelerated 80-dim Kaldi-like log-fbank + utterance global-mean CMVN.

    Matches `sherpa-onnx` metadata: `sample_rate=16000`, `normalize_samples=1`,
    `feature_normalize_type=global-mean`.
    """

    def __init__(self, sample_rate: int = SR, n_mels: int = 80):
        super().__init__()
        self.sample_rate = sample_rate
        self.frame_length = 400  # 25 ms
        self.frame_shift = 160   # 10 ms
        self.n_fft = 512
        n = torch.arange(self.frame_length, dtype=torch.float32)
        hann = 0.5 - 0.5 * torch.cos(2.0 * math.pi * n / (self.frame_length - 1))
        povey = torch.pow(torch.clamp(hann, min=0.0), 0.85)
        self.register_buffer("window", povey, persistent=False)
        self.register_buffer("mel_bank", build_kaldi_mel_bank(sample_rate, self.n_fft, n_mels), persistent=False)

    @torch.no_grad()
    def forward(self, wavs: torch.Tensor) -> torch.Tensor:
        """wavs: [B, L] float32 in [-1, 1] -> feats: [B, T, 80] float32 global-mean subtracted."""
        wavs_f = wavs.float()
        frames = wavs_f.unfold(dimension=1, size=self.frame_length, step=self.frame_shift)
        frames = frames - frames.mean(dim=-1, keepdim=True)
        pre = torch.empty_like(frames)
        pre[..., 0] = frames[..., 0] * (1.0 - 0.97)
        pre[..., 1:] = frames[..., 1:] - 0.97 * frames[..., :-1]
        pre = pre * self.window
        spec = torch.fft.rfft(pre, n=self.n_fft, dim=-1)
        power = spec.real.square() + spec.imag.square()
        mel = torch.matmul(power, self.mel_bank.t()).clamp_min(1.1920929e-7)
        log_mel = torch.log(mel)
        return log_mel - log_mel.mean(dim=1, keepdim=True)


# ---------------------------------------------------------------------------
# 3. Real MIT IR Survey HF RIRs + pyroomacoustics + Dynamic 2-5 Speaker Babble
# ---------------------------------------------------------------------------

def align_and_normalize_rir(ir: np.ndarray, max_sec: float = 0.65) -> np.ndarray | None:
    """Direct-path peak-aligned, zero-delay, unit-L2-normalized RIR."""
    if len(ir) < 64:
        return None
    peak_i = int(np.argmax(np.abs(ir)))
    w = ir[peak_i : peak_i + int(SR * max_sec)].astype(np.float32)
    norm = float(np.sqrt(np.sum(w.astype(np.float64) ** 2) + 1e-12))
    if len(w) < 64 or norm < 1e-5:
        return None
    return (w / norm).astype(np.float32)


def convolve_zero_delay(x: np.ndarray, ir: np.ndarray) -> np.ndarray:
    """Length-preserving zero-delay FFT convolution with a peak-aligned unit-L2 RIR."""
    n_fft = 1 << (len(x) + len(ir) - 1).bit_length()
    y = np.fft.irfft(np.fft.rfft(x.astype(np.float64), n_fft) * np.fft.rfft(ir.astype(np.float64), n_fft), n_fft)
    return y[: len(x)].astype(np.float32)


def synth_pyroomacoustics_rirs(n_rirs: int = 256, seed: int = 20260474) -> list[np.ndarray]:
    """Pre-generate diverse parametric shoebox RIRs via `pyroomacoustics` (MIT)."""
    rng = np.random.default_rng(seed)
    rirs: list[np.ndarray] = []
    pra = None
    try:
        import pyroomacoustics as _pra

        pra = _pra
    except Exception:
        pra = None

    for i in range(n_rirs):
        rt60 = float(rng.uniform(0.18, 0.62))
        ir: np.ndarray | None = None
        if pra is not None:
            try:
                dims = rng.uniform([2.8, 2.8, 2.3], [8.5, 7.2, 3.8])
                e_abs, max_ord = pra.inverse_sabine(rt60, dims.tolist())
                room = pra.ShoeBox(
                    dims.tolist(),
                    fs=SR,
                    materials=pra.Material(float(np.clip(e_abs, 0.05, 0.95))),
                    max_order=min(int(max_ord), 12),
                )
                src = rng.uniform([0.45, 0.45, 0.8], dims - np.array([0.45, 0.45, 0.5]))
                mic = rng.uniform([0.45, 0.45, 0.8], dims - np.array([0.45, 0.45, 0.5]))
                if float(np.linalg.norm(src - mic)) < 0.4:
                    mic[0] = min(float(dims[0]) - 0.45, float(src[0]) + 0.6)
                room.add_source(src.tolist())
                room.add_microphone(mic.tolist())
                room.compute_rir()
                ir = align_and_normalize_rir(np.asarray(room.rir[0][0], dtype=np.float32))
            except Exception:
                ir = None
        if ir is None:
            # Analytical exponential shoebox fallback
            ir_len = max(128, int(SR * min(rt60 * 0.9, 0.62)))
            t = np.arange(ir_len, dtype=np.float32) / float(SR)
            decay = np.exp(-6.9078 * t / max(rt60, 0.08))
            raw = rng.standard_normal(ir_len).astype(np.float32) * decay * 0.14
            raw[0] = 1.0
            for ms, amp in [(12, 0.30), (26, 0.22), (43, 0.15), (69, 0.09)]:
                idx = int(SR * ms / 1000.0)
                if idx < ir_len:
                    raw[idx] += amp * float(rng.uniform(0.65, 1.35))
            ir = align_and_normalize_rir(raw)
        if ir is not None:
            rirs.append(ir)
    return rirs


class RIRPool:
    """Blends real MIT IR Survey 16 kHz RIRs (CC-BY-4.0) with pyroomacoustics RIRs (MIT)."""

    def __init__(self, mit_rirs: list[np.ndarray], pra_rirs: list[np.ndarray]):
        self.mit_rirs = mit_rirs
        self.pra_rirs = pra_rirs

    @classmethod
    def build(
        cls,
        cache_dir: pathlib.Path,
        extra_rir_dir: pathlib.Path | None = None,
        n_pra_rirs: int = 256,
        skip_hf_download: bool = False,
        seed: int = 20260474,
    ) -> "RIRPool":
        mit_rirs: list[np.ndarray] = []

        if extra_rir_dir is not None and extra_rir_dir.exists():
            for p in sorted(extra_rir_dir.rglob("*.wav"))[:512]:
                try:
                    ir = align_and_normalize_rir(load_wav_16k(str(p)))
                    if ir is not None:
                        mit_rirs.append(ir)
                except Exception:
                    continue

        if not skip_hf_download:
            mit_dir = cache_dir / "mit_ir_survey"
            try:
                cached_wavs = sorted(mit_dir.rglob("*.wav")) if mit_dir.exists() else []
                if len(cached_wavs) < 200:
                    from huggingface_hub import snapshot_download

                    mit_dir.mkdir(parents=True, exist_ok=True)
                    local_root = snapshot_download(
                        repo_id=MIT_IR_HF_REPO,
                        repo_type="dataset",
                        allow_patterns=["16khz/*.wav", "*.wav"],
                        local_dir=str(mit_dir),
                    )
                    cached_wavs = sorted(pathlib.Path(local_root).rglob("*.wav"))
                for p in cached_wavs:
                    try:
                        ir = align_and_normalize_rir(load_wav_16k(str(p)), max_sec=0.65)
                        if ir is not None:
                            mit_rirs.append(ir)
                    except Exception:
                        continue
                print(f"[rir] Loaded {len(mit_rirs)} real MIT IR Survey 16 kHz RIRs from HF ({MIT_IR_HF_REPO})", flush=True)
            except Exception as exc:
                print(f"[rir] WARNING: MIT IR Survey HF download failed ({exc}); using pyroomacoustics fallback", flush=True)

        pra_rirs = synth_pyroomacoustics_rirs(n_rirs=n_pra_rirs, seed=seed)
        # Sort synthetic RIRs by reverberant tail energy so prefer_long=True samples harder rooms
        def _tail_energy(ir: np.ndarray) -> float:
            tail = ir[min(len(ir), int(0.05 * SR)) :]
            return float(np.sum(tail.astype(np.float64) ** 2))

        pra_rirs.sort(key=_tail_energy)
        mit_rirs.sort(key=_tail_energy)
        print(f"[rir] Pre-synthesized {len(pra_rirs)} pyroomacoustics shoebox RIRs (RT60 0.18-0.62s)", flush=True)
        return cls(mit_rirs=mit_rirs, pra_rirs=pra_rirs)

    def sample(self, rng: np.random.Generator, prefer_long: bool = False) -> np.ndarray | None:
        pool: list[np.ndarray] | None = None
        if self.mit_rirs and self.pra_rirs:
            mit_prob = 0.55 if prefer_long else 0.62
            pool = self.mit_rirs if float(rng.random()) < mit_prob else self.pra_rirs
        elif self.mit_rirs:
            pool = self.mit_rirs
        elif self.pra_rirs:
            pool = self.pra_rirs
        if not pool:
            return None
        lo = len(pool) // 2 if (prefer_long and len(pool) >= 4) else 0
        return pool[int(rng.integers(lo, len(pool)))]


class DynamicBabblePool:
    """In-RAM compact int16 pool of training speakers for real 2-5 speaker dynamic babble."""

    def __init__(self, entries: list[tuple[int, np.ndarray]]):
        self.entries = entries  # list of (speaker_idx, int16 waveform <= 4.0s)

    @classmethod
    def from_clips(
        cls,
        clips: list[SpeakerClip],
        max_clips: int = 1200,
        max_sec: float = 4.0,
        seed: int = 20260474,
    ) -> "DynamicBabblePool":
        rng = random.Random(seed)
        by_lang: dict[str, list[SpeakerClip]] = defaultdict(list)
        for c in clips:
            by_lang[c.lang].append(c)

        selected: list[SpeakerClip] = []
        langs = sorted(by_lang.keys())
        per_lang = max(1, max_clips // max(1, len(langs)))
        for lang in langs:
            pool = list(by_lang[lang])
            rng.shuffle(pool)
            selected.extend(pool[:per_lang])
        if len(selected) < max_clips:
            selected_ids = {c.clip_id for c in selected}
            leftover = [c for c in clips if c.clip_id not in selected_ids]
            rng.shuffle(leftover)
            selected.extend(leftover[: max_clips - len(selected)])

        max_len = int(round(max_sec * SR))
        entries: list[tuple[int, np.ndarray]] = []
        for c in selected[:max_clips]:
            try:
                w = load_wav_16k(c.wav_path)
                if len(w) < int(1.2 * SR):
                    continue
                if len(w) > max_len:
                    w = w[:max_len]
                w = scale_to_dbfs(w, -16.0, use_active=True)
                pcm16 = np.clip(np.round(w * 32767.0), -32768, 32767).astype(np.int16)
                entries.append((c.speaker_idx, pcm16))
            except Exception:
                continue
        print(f"[babble] Cached {len(entries)} multilingual training clips in RAM for dynamic 2-5 speaker babble", flush=True)
        return cls(entries)

    def sample(self, length: int, exclude_speaker_idx: int, rng: np.random.Generator) -> np.ndarray:
        if len(self.entries) < 2:
            return synth_noise(length, rng, "babble")
        n_talkers = int(rng.integers(2, 6))  # 2..5 interfering speakers
        bab = np.zeros(length, dtype=np.float32)
        used = 0
        attempts = 0
        while used < n_talkers and attempts < n_talkers * 6:
            attempts += 1
            spk_i, pcm = self.entries[int(rng.integers(0, len(self.entries)))]
            if spk_i == exclude_speaker_idx:
                continue
            w = pcm.astype(np.float32) / 32768.0
            seg = crop_exact_length(w, length, rng)
            bab += seg * float(rng.uniform(0.45, 1.0))
            used += 1
        if used == 0:
            return synth_noise(length, rng, "babble")
        return (bab / math.sqrt(float(used))).astype(np.float32)


def degrade_speakerphone_v2(
    x_clean: np.ndarray,
    speaker_idx: int,
    rir_pool: RIRPool,
    babble_pool: DynamicBabblePool,
    rng: np.random.Generator,
) -> np.ndarray:
    """Rich compound speakerphone degradation targeting vol38_quiet, vol58_pip & noise5db_babble."""
    p = float(rng.random())
    y = x_clean.copy()

    if p < 0.52:
        # Branch 1 (52%): Full Compound Low-Volume Speakerphone (MIT/PRA RIR + 240-5800 Hz BP + noise/babble + -40..-18 dBFS)
        ir = rir_pool.sample(rng, prefer_long=False)
        if ir is not None:
            y = convolve_zero_delay(y, ir)
        else:
            y = apply_room_reverb(y, rng, rt60=float(rng.uniform(0.22, 0.58)))
        y = apply_speaker_bandpass(
            y,
            low_hz=float(rng.uniform(200.0, 300.0)),
            high_hz=float(rng.uniform(5200.0, 6400.0)),
        )
        np_roll = float(rng.random())
        if np_roll < 0.40:
            noise = babble_pool.sample(len(y), exclude_speaker_idx=speaker_idx, rng=rng)
        elif np_roll < 0.85:
            prof = str(rng.choice(["hvac", "pink", "road"], p=[0.50, 0.30, 0.20]))
            noise = synth_noise(len(y), rng, prof)
        else:
            prof = str(rng.choice(["babble", "music"], p=[0.65, 0.35]))
            noise = synth_noise(len(y), rng, prof)
        snr_db = float(rng.uniform(3.0, 16.0))
        y = mix_snr(y, noise, snr_db)
        target_db = float(rng.uniform(-40.0, -18.0))
    elif p < 0.76:
        # Branch 2 (24%): Harsh Multi-Talker Babble + Reverb (fixes noise5db_babble regression)
        if float(rng.random()) < 0.75:
            ir = rir_pool.sample(rng, prefer_long=False)
            if ir is not None:
                y = convolve_zero_delay(y, ir)
            else:
                y = apply_room_reverb(y, rng, rt60=float(rng.uniform(0.18, 0.45)))
        if float(rng.random()) < 0.35:
            y = apply_speaker_bandpass(
                y,
                low_hz=float(rng.uniform(220.0, 280.0)),
                high_hz=float(rng.uniform(5400.0, 6200.0)),
            )
        if float(rng.random()) < 0.65:
            noise = babble_pool.sample(len(y), exclude_speaker_idx=speaker_idx, rng=rng)
        else:
            noise = synth_noise(len(y), rng, "babble")
        snr_db = float(rng.uniform(1.0, 11.0))
        y = mix_snr(y, noise, snr_db)
        target_db = float(rng.uniform(-36.0, -16.0))
    else:
        # Branch 3 (24%): Extra-Hard Low-Volume Quiet Far-Field Speakerphone (hammers EN vol38_quiet)
        ir = rir_pool.sample(rng, prefer_long=True)
        if ir is not None:
            y = convolve_zero_delay(y, ir)
        else:
            y = apply_room_reverb(y, rng, rt60=float(rng.uniform(0.35, 0.62)))
        y = apply_speaker_bandpass(
            y,
            low_hz=float(rng.uniform(230.0, 290.0)),
            high_hz=float(rng.uniform(5400.0, 6000.0)),
        )
        if float(rng.random()) < 0.35:
            noise = babble_pool.sample(len(y), exclude_speaker_idx=speaker_idx, rng=rng)
        else:
            prof = str(rng.choice(["hvac", "pink"], p=[0.65, 0.35]))
            noise = synth_noise(len(y), rng, prof)
        snr_db = float(rng.uniform(5.0, 13.0))
        y = mix_snr(y, noise, snr_db)
        target_db = float(rng.uniform(-40.0, -26.0))

    return scale_to_dbfs(y, target_db, use_active=True)


# ---------------------------------------------------------------------------
# 4. Fast HF Parquet & Common Voice 17 Data Prep (Strictly Speaker-Disjoint)
# ---------------------------------------------------------------------------

def _list_librispeech_split_shards(split_name: str, fallback_prefix: str, fallback_count: int) -> list[str]:
    """List parquet shards for a LibriSpeech split across HF `all/` or `clean/` layouts."""
    alt_prefixes = [f"all/{split_name}/"]
    short_map = {
        "train.clean.100": "clean/train.100/",
        "train.clean.360": "clean/train.360/",
        "dev.clean": "clean/validation/",
        "test.clean": "clean/test/",
    }
    if split_name in short_map:
        alt_prefixes.append(short_map[split_name])
    try:
        from huggingface_hub import HfApi

        all_files = HfApi().list_repo_files(LIBRISPEECH_HF_REPO, repo_type="dataset")
        for pref in alt_prefixes:
            matched = sorted(f for f in all_files if f.startswith(pref) and f.endswith(".parquet"))
            if matched:
                return matched
    except Exception as exc:
        print(f"  [LS] WARNING list_repo_files failed ({exc}); using deterministic fallback paths", flush=True)
    return [f"{fallback_prefix}{i:04d}.parquet" for i in range(fallback_count)]


def _download_librispeech_shard(repo_file: str, tmp_dir: pathlib.Path) -> pathlib.Path:
    from huggingface_hub import hf_hub_download

    p = hf_hub_download(
        repo_id=LIBRISPEECH_HF_REPO,
        filename=repo_file,
        repo_type="dataset",
        cache_dir=str(tmp_dir),
    )
    return pathlib.Path(p)


def _extract_librispeech_speakers_from_parquet(
    parquet_path: pathlib.Path,
) -> set[str]:
    import pyarrow.parquet as pq

    schema_names = set(pq.read_schema(str(parquet_path)).names)
    cols = [c for c in ("speaker_id", "id") if c in schema_names]
    tbl = pq.read_table(str(parquet_path), columns=cols)
    spks: set[str] = set()
    if "speaker_id" in tbl.column_names:
        for s in tbl["speaker_id"].to_pylist():
            if s is not None:
                spks.add(str(s).strip())
    if "id" in tbl.column_names:
        for uid in tbl["id"].to_pylist():
            if uid:
                spks.add(str(uid).split("-")[0].strip())
    return spks


def _harvest_librispeech_shards(
    shard_files: list[str],
    out_wav_dir: pathlib.Path,
    excluded_speakers: set[str],
    max_speakers: int,
    utts_per_spk: int,
    min_sec: float,
    max_sec: float,
    trim_min_sec: float,
    split_tag: str,
    cleanup_parquet: bool,
    tmp_root: pathlib.Path,
    seed: int = 20260474,
) -> dict[str, list[dict[str, Any]]]:
    """Stream HF parquet shards in parallel batches, decode ONLY selected speaker clips,
    write compact 16 kHz PCM16 WAVs, and clean temporary parquet shards immediately."""
    import pyarrow.parquet as pq

    spk_records: dict[str, list[dict[str, Any]]] = defaultdict(list)
    rng = random.Random(seed)
    batch_size = 4

    for b_start in range(0, len(shard_files), batch_size):
        # Stop early once we have hit target speaker count and >=95% of them have full quota
        if len(spk_records) >= max_speakers:
            full_cnt = sum(1 for v in spk_records.values() if len(v) >= utts_per_spk)
            if full_cnt >= int(max_speakers * 0.92):
                break

        batch_files = shard_files[b_start : b_start + batch_size]
        batch_tmp = tmp_root / f"pq_{split_tag}_{b_start:03d}"
        batch_tmp.mkdir(parents=True, exist_ok=True)

        downloaded: list[tuple[str, pathlib.Path]] = []
        with ThreadPoolExecutor(max_workers=len(batch_files)) as ex:
            futs = [(rf, ex.submit(_download_librispeech_shard, rf, batch_tmp)) for rf in batch_files]
            for rf, fut in futs:
                try:
                    downloaded.append((rf, fut.result()))
                except Exception as exc:
                    print(f"  [LS-{split_tag}] WARNING shard {rf} failed: {exc}", flush=True)

        for rf, pq_path in downloaded:
            try:
                schema_names = set(pq.read_schema(str(pq_path)).names)
                cols = ["id", "audio"]
                if "speaker_id" in schema_names:
                    cols.append("speaker_id")
                tbl = pq.read_table(str(pq_path), columns=cols)
                ids = tbl["id"].to_pylist()
                auds = tbl["audio"].to_pylist()
                spk_col = tbl["speaker_id"].to_pylist() if "speaker_id" in schema_names else [None] * len(ids)

                # Group row indices by speaker BEFORE decoding FLAC bytes!
                rows_by_spk: dict[str, list[int]] = defaultdict(list)
                for r_i, (uid, spk_v) in enumerate(zip(ids, spk_col)):
                    sid = str(spk_v).strip() if spk_v is not None else str(uid).split("-")[0].strip()
                    if not sid or sid in excluded_speakers:
                        continue
                    if sid not in spk_records and len(spk_records) >= max_speakers:
                        continue
                    if len(spk_records.get(sid, [])) >= utts_per_spk:
                        continue
                    rows_by_spk[sid].append(r_i)

                for sid, r_indices in rows_by_spk.items():
                    if sid not in spk_records and len(spk_records) >= max_speakers:
                        continue
                    need = utts_per_spk - len(spk_records[sid])
                    if need <= 0:
                        continue
                    rng.shuffle(r_indices)
                    for r_i in r_indices:
                        if len(spk_records[sid]) >= utts_per_spk:
                            break
                        aud = auds[r_i]
                        raw = aud.get("bytes") if isinstance(aud, dict) else aud
                        if not isinstance(raw, (bytes, bytearray)) or not raw:
                            continue
                        wav = decode_audio_bytes_16k(
                            bytes(raw),
                            min_sec=min_sec,
                            max_sec=max_sec,
                            trim_min_sec=trim_min_sec,
                        )
                        if wav is None:
                            continue
                        uid_s = str(ids[r_i]).replace("/", "_")
                        clip_id = f"en_{split_tag}_{uid_s}"
                        wav_path = out_wav_dir / f"en_{sid}" / f"{clip_id}.wav"
                        write_wav_pcm16(wav_path, wav)
                        spk_records[sid].append(
                            {
                                "id": clip_id,
                                "speaker_id": f"en_{sid}",
                                "raw_speaker_id": sid,
                                "lang": "en",
                                "wav_path": str(wav_path),
                                "duration_sec": round(len(wav) / float(SR), 3),
                            }
                        )
            except Exception as exc:
                print(f"  [LS-{split_tag}] WARNING parse {rf} failed: {exc}", flush=True)

        if cleanup_parquet:
            shutil.rmtree(batch_tmp, ignore_errors=True)

        total_utts = sum(len(v) for v in spk_records.values())
        print(
            f"  [LS-{split_tag}] shards {b_start + len(batch_files)}/{len(shard_files)} -> "
            f"{len(spk_records)} spks, {total_utts} utts",
            flush=True,
        )

    return spk_records


def _harvest_cv17_zh_split(
    split: str,
    out_wav_dir: pathlib.Path,
    excluded_clients: set[str],
    max_speakers: int,
    utts_per_spk: int,
    max_tar_shards: int,
    min_sec: float,
    max_sec: float,
    trim_min_sec: float,
    seed: int = 20260474,
) -> dict[str, list[dict[str, Any]]]:
    """Harvest `fsicoli/common_voice_17_0` `zh-CN` clips grouped by `client_id`."""
    from huggingface_hub import hf_hub_download

    tsv_path = hf_hub_download(CV17_HF_REPO, f"transcript/zh-CN/{split}.tsv", repo_type="dataset")
    fname_to_client: dict[str, str] = {}
    client_counts: dict[str, int] = defaultdict(int)
    with open(tsv_path, "r", encoding="utf-8") as f:
        for row in csv.DictReader(f, delimiter="\t"):
            p = (row.get("path") or "").strip()
            cid = (row.get("client_id") or "").strip()
            if p and cid and cid not in excluded_clients:
                bn = os.path.basename(p)
                fname_to_client[bn] = cid
                client_counts[cid] += 1

    # Prioritize speakers with enough utterances without dropping speakers present in early tar shards
    min_tsv_utts = utts_per_spk if split == "dev" else 3
    eligible_clients = {c for c, n in client_counts.items() if n >= min_tsv_utts}
    if not eligible_clients:
        eligible_clients = {c for c, n in client_counts.items() if n >= 2} or set(client_counts.keys())

    tar_files: list[str] = []
    try:
        from huggingface_hub import HfApi

        all_cv_files = HfApi().list_repo_files(CV17_HF_REPO, repo_type="dataset")
        tar_files = sorted(f for f in all_cv_files if f.startswith(f"audio/zh-CN/{split}/") and f.endswith(".tar"))
    except Exception:
        tar_files = []
    if not tar_files:
        tar_files = [f"audio/zh-CN/{split}/zh-CN_{split}_0.tar"]
    tar_files = tar_files[:max_tar_shards]

    spk_records: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for tf_name in tar_files:
        if len(spk_records) >= max_speakers:
            full_cnt = sum(1 for v in spk_records.values() if len(v) >= utts_per_spk)
            if full_cnt >= int(max_speakers * 0.90):
                break
        try:
            tar_path = hf_hub_download(CV17_HF_REPO, tf_name, repo_type="dataset")
        except Exception as exc:
            print(f"  [CV17-{split}] WARNING download {tf_name} failed: {exc}", flush=True)
            continue

        with tarfile.open(tar_path, "r") as tf:
            members = [m for m in tf.getmembers() if m.isfile()]
            wanted = []
            for m in members:
                bn = os.path.basename(m.name)
                cid = fname_to_client.get(bn)
                if cid and cid in eligible_clients:
                    wanted.append((cid, bn, m))
            wanted.sort(key=lambda x: x[2].offset)

            for cid, bn, m in wanted:
                if cid not in spk_records and len(spk_records) >= max_speakers:
                    continue
                if len(spk_records[cid]) >= utts_per_spk:
                    continue
                ef = tf.extractfile(m)
                if ef is None:
                    continue
                wav = decode_audio_bytes_16k(
                    ef.read(),
                    min_sec=min_sec,
                    max_sec=max_sec,
                    trim_min_sec=trim_min_sec,
                )
                if wav is None:
                    continue
                short_cid = hashlib.sha1(cid.encode("utf-8")).hexdigest()[:12]
                stem = os.path.splitext(bn)[0]
                clip_id = f"zh_{split}_{stem}"
                wav_path = out_wav_dir / f"zh_{short_cid}" / f"{clip_id}.wav"
                write_wav_pcm16(wav_path, wav)
                spk_records[cid].append(
                    {
                        "id": clip_id,
                        "speaker_id": f"zh_{short_cid}",
                        "raw_speaker_id": cid,
                        "lang": "zh",
                        "wav_path": str(wav_path),
                        "duration_sec": round(len(wav) / float(SR), 3),
                    }
                )
        total_utts = sum(len(v) for v in spk_records.values())
        print(f"  [CV17-{split}] {os.path.basename(tf_name)} -> {len(spk_records)} spks, {total_utts} utts", flush=True)

    return spk_records


def prepare_hf_corpora(args: argparse.Namespace) -> tuple[pathlib.Path, pathlib.Path, dict[str, Any]]:
    """Build strictly speaker-disjoint train + validation JSONLs from fast HF CDN."""
    cache_dir = args.cache_dir
    cache_dir.mkdir(parents=True, exist_ok=True)
    train_jsonl = cache_dir / "train_manifest_v2.jsonl"
    val_jsonl = cache_dir / "val_manifest_v2.jsonl"
    meta_path = cache_dir / "prep_meta_v2.json"

    if train_jsonl.exists() and val_jsonl.exists() and meta_path.exists() and not args.rebuild_cache:
        meta = json.loads(meta_path.read_text(encoding="utf-8"))
        print(
            f"[data] Reusing cached speaker-disjoint manifests from {cache_dir}: "
            f"train={meta['train_utts']} utts ({meta['train_en_speakers']} EN + {meta['train_zh_speakers']} ZH spks), "
            f"val={meta['val_utts']} utts ({meta['val_en_speakers']} EN + {meta['val_zh_speakers']} ZH spks)",
            flush=True,
        )
        return train_jsonl, val_jsonl, meta

    from huggingface_hub import hf_hub_download

    t0 = time.time()
    tmp_root = cache_dir / "tmp_parquet"
    tmp_root.mkdir(parents=True, exist_ok=True)
    wav_root = cache_dir / "wavs"

    # 1. Build STRICT test-set speaker exclusion sets (ZERO leakage allowed!)
    print("[data] Step 1/4: Reading LibriSpeech test-clean & CV17 zh-CN test speaker IDs for strict exclusion...", flush=True)
    test_ls_shards = _list_librispeech_split_shards("test.clean", "all/test.clean/", 1)
    excluded_en_test: set[str] = set()
    for rf in test_ls_shards:
        p = _download_librispeech_shard(rf, tmp_root / "test_ids")
        excluded_en_test |= _extract_librispeech_speakers_from_parquet(p)
    shutil.rmtree(tmp_root / "test_ids", ignore_errors=True)

    cv_test_tsv = hf_hub_download(CV17_HF_REPO, "transcript/zh-CN/test.tsv", repo_type="dataset")
    excluded_zh_test: set[str] = set()
    with open(cv_test_tsv, "r", encoding="utf-8") as f:
        for row in csv.DictReader(f, delimiter="\t"):
            cid = (row.get("client_id") or "").strip()
            if cid:
                excluded_zh_test.add(cid)
    print(
        f"[data] Strictly excluding {len(excluded_en_test)} LibriSpeech test-clean speakers "
        f"& {len(excluded_zh_test)} CV17 zh-CN test client_ids",
        flush=True,
    )

    # 2. Build Speaker-Disjoint Validation Set (dev-clean + CV17 zh-CN dev)
    print("[data] Step 2/4: Building speaker-disjoint Colab validation set (dev-clean + CV17 zh-CN dev)...", flush=True)
    dev_ls_shards = _list_librispeech_split_shards("dev.clean", "all/dev.clean/", 1)
    val_en_map = _harvest_librispeech_shards(
        shard_files=dev_ls_shards,
        out_wav_dir=wav_root / "val_en",
        excluded_speakers=excluded_en_test,
        max_speakers=args.val_en_speakers,
        utts_per_spk=args.val_utts_per_spk,
        min_sec=3.02,
        max_sec=10.0,
        trim_min_sec=3.02,
        split_tag="dev_clean",
        cleanup_parquet=args.cleanup_parquet,
        tmp_root=tmp_root,
        seed=args.seed + 11,
    )
    val_en_map = {k: v for k, v in val_en_map.items() if len(v) >= args.val_utts_per_spk}
    val_en_raw_spks = set(val_en_map.keys())

    val_zh_map = _harvest_cv17_zh_split(
        split="dev",
        out_wav_dir=wav_root / "val_zh",
        excluded_clients=excluded_zh_test,
        max_speakers=args.val_zh_speakers,
        utts_per_spk=args.val_utts_per_spk,
        max_tar_shards=2,
        min_sec=2.6,
        max_sec=10.0,
        trim_min_sec=3.02,
        seed=args.seed + 17,
    )
    val_zh_map = {k: v for k, v in val_zh_map.items() if len(v) >= args.val_utts_per_spk}
    val_zh_raw_spks = set(val_zh_map.keys())

    # 3. Build Expanded EN Training Set (train.clean.100 + train.clean.360 -> ~800-1,000 EN speakers)
    print(
        f"[data] Step 3/4: Streaming LibriSpeech train.clean.100 + train.clean.360 parquets "
        f"(target <= {args.en_max_speakers} EN speakers)...",
        flush=True,
    )
    excluded_en_all = excluded_en_test | val_en_raw_spks
    ls100_shards = _list_librispeech_split_shards("train.clean.100", "all/train.clean.100/", 14)
    ls360_shards = _list_librispeech_split_shards("train.clean.360", "all/train.clean.360/", 50)

    train_en_map = _harvest_librispeech_shards(
        shard_files=ls100_shards,
        out_wav_dir=wav_root / "train_en",
        excluded_speakers=excluded_en_all,
        max_speakers=args.en_max_speakers,
        utts_per_spk=args.en_utts_per_spk,
        min_sec=2.0,
        max_sec=12.0,
        trim_min_sec=2.2,
        split_tag="ls100",
        cleanup_parquet=args.cleanup_parquet,
        tmp_root=tmp_root,
        seed=args.seed + 23,
    )
    rem_en_budget = max(0, args.en_max_speakers - len(train_en_map))
    if rem_en_budget > 0 and args.max_ls360_shards > 0:
        ls360_map = _harvest_librispeech_shards(
            shard_files=ls360_shards[: args.max_ls360_shards],
            out_wav_dir=wav_root / "train_en",
            excluded_speakers=excluded_en_all | set(train_en_map.keys()),
            max_speakers=rem_en_budget,
            utts_per_spk=args.en_utts_per_spk,
            min_sec=2.0,
            max_sec=12.0,
            trim_min_sec=2.2,
            split_tag="ls360",
            cleanup_parquet=args.cleanup_parquet,
            tmp_root=tmp_root,
            seed=args.seed + 29,
        )
        for k, v in ls360_map.items():
            train_en_map[k].extend(v)
    train_en_map = {k: v for k, v in train_en_map.items() if len(v) >= 3}

    # 4. Build ZH Training Set (CV17 zh-CN train, strictly excluding test & val)
    print(f"[data] Step 4/4: Harvesting CV17 zh-CN train (target <= {args.zh_max_speakers} ZH speakers)...", flush=True)
    need_extra_zh_val = max(0, 16 - len(val_zh_map))
    zh_pool_map = _harvest_cv17_zh_split(
        split="train",
        out_wav_dir=wav_root / "train_zh",
        excluded_clients=excluded_zh_test | val_zh_raw_spks,
        max_speakers=args.zh_max_speakers + need_extra_zh_val,
        utts_per_spk=args.zh_utts_per_spk,
        max_tar_shards=args.cv_train_shards,
        min_sec=1.8,
        max_sec=12.0,
        trim_min_sec=2.0,
        seed=args.seed + 31,
    )

    # If CV17 dev yielded <16 speakers with >=6 clips, carve strictly disjoint val speakers from zh_pool_map first
    if need_extra_zh_val > 0:
        carve_cands = sorted([c for c, v in zh_pool_map.items() if len(v) >= args.val_utts_per_spk])
        rng_c = random.Random(args.seed + 37)
        rng_c.shuffle(carve_cands)
        for cid in carve_cands[:need_extra_zh_val]:
            val_zh_map[cid] = zh_pool_map.pop(cid)[: args.val_utts_per_spk]
            val_zh_raw_spks.add(cid)
        print(f"  [CV17-val] Supplemented ZH validation to {len(val_zh_map)} strictly speaker-disjoint speakers", flush=True)

    train_zh_map = {k: v for k, v in zh_pool_map.items() if len(v) >= 3}

    # HARD PROGRAMMATIC SPEAKER-DISJOINTNESS ASSERTIONS
    train_en_raw_spks = set(train_en_map.keys())
    train_zh_raw_spks = set(train_zh_map.keys())
    assert train_en_raw_spks.isdisjoint(excluded_en_test), "LEAKAGE: EN train overlaps LibriSpeech test-clean!"
    assert train_en_raw_spks.isdisjoint(val_en_raw_spks), "LEAKAGE: EN train overlaps EN validation!"
    assert val_en_raw_spks.isdisjoint(excluded_en_test), "LEAKAGE: EN val overlaps LibriSpeech test-clean!"
    assert train_zh_raw_spks.isdisjoint(excluded_zh_test), "LEAKAGE: ZH train overlaps CV17 zh-CN test!"
    assert train_zh_raw_spks.isdisjoint(val_zh_raw_spks), "LEAKAGE: ZH train overlaps ZH validation!"
    assert val_zh_raw_spks.isdisjoint(excluded_zh_test), "LEAKAGE: ZH val overlaps CV17 zh-CN test!"

    train_items = [rec for v in train_en_map.values() for rec in v] + [rec for v in train_zh_map.values() for rec in v]
    val_items = [rec for v in val_en_map.values() for rec in v] + [rec for v in val_zh_map.values() for rec in v]
    train_jsonl.write_text("\n".join(json.dumps(r, ensure_ascii=False) for r in train_items) + "\n", encoding="utf-8")
    val_jsonl.write_text("\n".join(json.dumps(r, ensure_ascii=False) for r in val_items) + "\n", encoding="utf-8")
    shutil.rmtree(tmp_root, ignore_errors=True)

    meta = {
        "prep_sec": round(time.time() - t0, 1),
        "excluded_en_test_speakers": len(excluded_en_test),
        "excluded_zh_test_speakers": len(excluded_zh_test),
        "train_en_speakers": len(train_en_raw_spks),
        "train_zh_speakers": len(train_zh_raw_spks),
        "train_total_speakers": len(train_en_raw_spks) + len(train_zh_raw_spks),
        "train_en_utts": sum(len(v) for v in train_en_map.values()),
        "train_zh_utts": sum(len(v) for v in train_zh_map.values()),
        "train_utts": len(train_items),
        "val_en_speakers": len(val_en_raw_spks),
        "val_zh_speakers": len(val_zh_raw_spks),
        "val_utts": len(val_items),
        "speaker_disjoint_verified": True,
    }
    meta_path.write_text(json.dumps(meta, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(f"[data] DONE in {meta['prep_sec']}s: {json.dumps(meta)}", flush=True)
    return train_jsonl, val_jsonl, meta


# ---------------------------------------------------------------------------
# 5. P x K Balanced Speaker Sampler & Multi-Crop Cross-View Dataset
# ---------------------------------------------------------------------------

class PKBalancedSpeakerBatchSampler(Sampler[list[int]]):
    """Emits `P x K` speaker-balanced batches (`P` distinct speakers x `K` utterances each).

    Crucial for relational pairwise Gram distillation (`Z_s Z_s^T` vs `Z_t Z_t^T`):
    every batch contains BOTH cross-utterance same-speaker positive pairs AND diverse
    different-speaker negative pairs across EN (~65%) and ZH (~35%).
    """

    def __init__(
        self,
        clips: list[SpeakerClip],
        p_speakers: int = 32,
        k_utts: int = 2,
        steps_per_epoch: int = 320,
        en_speaker_frac: float = 0.65,
        seed: int = 20260474,
    ):
        self.p_speakers = p_speakers
        self.k_utts = k_utts
        self.steps_per_epoch = steps_per_epoch
        self.en_speaker_frac = en_speaker_frac
        self.seed = seed
        self.epoch = 0

        self.spk_to_indices: dict[int, list[int]] = defaultdict(list)
        self.lang_to_spks: dict[str, list[int]] = defaultdict(list)
        seen_lang: dict[int, str] = {}
        for idx, c in enumerate(clips):
            self.spk_to_indices[c.speaker_idx].append(idx)
            seen_lang[c.speaker_idx] = c.lang
        for s_idx, lang in sorted(seen_lang.items()):
            self.lang_to_spks[lang].append(s_idx)
        self.all_spks = sorted(self.spk_to_indices.keys())

    def set_epoch(self, epoch: int) -> None:
        self.epoch = epoch

    def _next_from_cycle(self, pool: list[int], state: list[Any], count: int, rng: random.Random) -> list[int]:
        out: list[int] = []
        buf, pos = state[0], state[1]
        while len(out) < count:
            if pos >= len(buf):
                buf = list(pool)
                rng.shuffle(buf)
                pos = 0
            cand = buf[pos]
            pos += 1
            if cand not in out or len(pool) < count:
                out.append(cand)
        state[0], state[1] = buf, pos
        return out

    def __iter__(self) -> Iterator[list[int]]:
        rng = random.Random(self.seed + self.epoch * 7919)
        en_spks = self.lang_to_spks.get("en", [])
        zh_spks = self.lang_to_spks.get("zh", [])
        use_bilingual = bool(en_spks) and bool(zh_spks)

        p_en = int(round(self.p_speakers * self.en_speaker_frac)) if use_bilingual else 0
        p_zh = self.p_speakers - p_en if use_bilingual else 0
        if use_bilingual:
            p_en = min(p_en, len(en_spks))
            p_zh = min(p_zh, len(zh_spks))
            while p_en + p_zh < self.p_speakers and (p_en < len(en_spks) or p_zh < len(zh_spks)):
                if p_en < len(en_spks):
                    p_en += 1
                elif p_zh < len(zh_spks):
                    p_zh += 1

        en_state: list[Any] = [[], 0]
        zh_state: list[Any] = [[], 0]
        all_state: list[Any] = [[], 0]

        for _ in range(self.steps_per_epoch):
            if use_bilingual:
                chosen_spks = (
                    self._next_from_cycle(en_spks, en_state, p_en, rng)
                    + self._next_from_cycle(zh_spks, zh_state, p_zh, rng)
                )
            else:
                chosen_spks = self._next_from_cycle(self.all_spks, all_state, min(self.p_speakers, len(self.all_spks)), rng)
            rng.shuffle(chosen_spks)

            batch: list[int] = []
            for spk_idx in chosen_spks:
                idxs = self.spk_to_indices[spk_idx]
                if len(idxs) >= self.k_utts:
                    picked = rng.sample(idxs, self.k_utts)
                else:
                    picked = [rng.choice(idxs) for _ in range(self.k_utts)]
                batch.extend(picked)
            yield batch

    def __len__(self) -> int:
        return self.steps_per_epoch


class MultiCropCrossViewDataset(Dataset):
    """Emits `(x_clean_3s, x_stu_3s, x_stu_15s, speaker_idx)` with ZERO padding frames.

    - `x_clean_3s` [48000]: clean 3.0s anchor for the frozen Clean-Teacher (`z_t3`).
    - `x_stu_3s`   [48000]: 3.0s student view (22% clean anchor replay, 78% rich compound
                            MIT/PRA RIR + 240-5800 Hz bandpass + 2-5 spk babble + -40..-18 dBFS).
    - `x_stu_15s`  [24000]: 1.5s active-speech sub-crop (30% clean replay, 70% compound
                            degraded) supervised directly against `3.0s` clean teacher `z_t3`!
    """

    def __init__(
        self,
        clips: list[SpeakerClip],
        rir_pool: RIRPool,
        babble_pool: DynamicBabblePool,
        clean_anchor_prob: float = 0.22,
        short_clean_anchor_prob: float = 0.30,
        seed: int = 20260474,
    ):
        self.clips = clips
        self.rir_pool = rir_pool
        self.babble_pool = babble_pool
        self.clean_anchor_prob = clean_anchor_prob
        self.short_clean_anchor_prob = short_clean_anchor_prob
        self.seed = seed

    def __len__(self) -> int:
        return len(self.clips)

    def __getitem__(self, idx: int) -> tuple[torch.Tensor, torch.Tensor, torch.Tensor, int]:
        clip = self.clips[idx]
        mix_seed = (self.seed + idx * 131 + int(time.time_ns() & 0xFFFFFFFF)) ^ (os.getpid() * 2654435761)
        rng = np.random.default_rng(mix_seed & 0xFFFFFFFF)
        raw = load_wav_16k(clip.wav_path)

        # 1) Frozen Clean-Teacher 3.0s anchor view
        crop_3s = crop_exact_length(raw, LONG_SAMPLES, rng)
        x_clean_3s = normalize_clean_anchor(crop_3s, rng)

        # 2) Student 3.0s view (clean anchor replay OR rich compound degradation)
        if float(rng.random()) < self.clean_anchor_prob:
            x_stu_3s = scale_to_dbfs(x_clean_3s, float(rng.uniform(-24.0, -10.0)), use_active=True)
        else:
            x_stu_3s = degrade_speakerphone_v2(x_clean_3s, clip.speaker_idx, self.rir_pool, self.babble_pool, rng)

        # 3) Student 1.5s active-speech short crop (clean OR degraded, always supervised by 3.0s teacher!)
        crop_15s = crop_active_short_window(raw, SHORT_SAMPLES, rng, n_trials=4)
        x_clean_15s = normalize_clean_anchor(crop_15s, rng)
        if float(rng.random()) < self.short_clean_anchor_prob:
            x_stu_15s = scale_to_dbfs(x_clean_15s, float(rng.uniform(-26.0, -10.0)), use_active=True)
        else:
            x_stu_15s = degrade_speakerphone_v2(x_clean_15s, clip.speaker_idx, self.rir_pool, self.babble_pool, rng)

        return (
            torch.from_numpy(x_clean_3s),
            torch.from_numpy(x_stu_3s),
            torch.from_numpy(x_stu_15s),
            clip.speaker_idx,
        )


# ---------------------------------------------------------------------------
# 6. Sub-Center AAM-Softmax & Multi-Crop Relational Distillation Loss
# ---------------------------------------------------------------------------

class SubCenterAAMSoftmax(nn.Module):
    """Sub-Center AAM-Softmax (K=3, s=32, gentle m=0.20 + label smoothing).

    Preserves multi-modal far-field sub-centers while label smoothing + gentle margin
    keep clean embeddings from hyper-clustering and over-splitting short utterances.
    """

    def __init__(
        self,
        in_features: int,
        num_classes: int,
        sub_centers: int = 3,
        scale: float = 32.0,
        margin: float = 0.20,
        easy_margin: bool = False,
        label_smoothing: float = 0.05,
    ):
        super().__init__()
        self.in_features = in_features
        self.num_classes = num_classes
        self.sub_centers = sub_centers
        self.scale = scale
        self.margin = margin
        self.easy_margin = easy_margin
        self.label_smoothing = label_smoothing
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
        x = F.normalize(embeddings.float(), p=2, dim=1)
        w = F.normalize(self.weight.float(), p=2, dim=1)
        cosine_all = F.linear(x, w)
        cosine = cosine_all.view(-1, self.num_classes, self.sub_centers).max(dim=2).values
        cosine = cosine.clamp(-1.0 + 1e-6, 1.0 - 1e-6)

        if self.margin <= 1e-6:
            return F.cross_entropy(cosine * self.scale, labels, label_smoothing=self.label_smoothing)

        sine = torch.sqrt((1.0 - cosine.square()).clamp_min(1e-8))
        phi = cosine * self.cos_m - sine * self.sin_m
        if self.easy_margin:
            phi = torch.where(cosine > 0.0, phi, cosine)
        else:
            phi = torch.where(cosine > self.th, phi, cosine - self.mm)

        one_hot = F.one_hot(labels, num_classes=self.num_classes).to(dtype=cosine.dtype)
        logits = (one_hot * phi + (1.0 - one_hot) * cosine) * self.scale
        return F.cross_entropy(logits, labels, label_smoothing=self.label_smoothing)


def multi_crop_distillation_losses(
    z_s3: torch.Tensor,
    z_s15: torch.Tensor,
    z_t3: torch.Tensor,
) -> dict[str, torch.Tensor]:
    """FP32 multi-crop cosine alignment + 3-way relational Gram preservation + self-consistency."""
    zs3 = F.normalize(z_s3.float(), p=2, dim=1)
    zs15 = F.normalize(z_s15.float(), p=2, dim=1)
    zt3 = F.normalize(z_t3.float().detach(), p=2, dim=1)

    cos_3s = (1.0 - (zs3 * zt3).sum(dim=1)).mean()
    cos_15s = (1.0 - (zs15 * zt3).sum(dim=1)).mean()
    self_15_3 = (1.0 - (zs15 * zs3.detach()).sum(dim=1)).mean()

    # Preserve exact 3.0s clean teacher pairwise cosine matrix across long, short, AND cross-length views!
    gram_t3 = zt3 @ zt3.t()
    rel_3s = F.mse_loss(zs3 @ zs3.t(), gram_t3)
    rel_15s = F.mse_loss(zs15 @ zs15.t(), gram_t3)
    rel_cross = F.mse_loss(zs15 @ zs3.t(), gram_t3)
    rel_all = (rel_3s + rel_15s + rel_cross) / 3.0

    return {
        "cos_3s": cos_3s,
        "cos_15s": cos_15s,
        "self_15_3": self_15_3,
        "rel_all": rel_all,
    }


def l2sp_penalty(model: nn.Module, init_params: dict[str, torch.Tensor]) -> torch.Tensor:
    reg = torch.tensor(0.0, device=next(model.parameters()).device, dtype=torch.float32)
    for name, p in model.named_parameters():
        if p.requires_grad and name in init_params:
            reg = reg + (p.float() - init_params[name].float()).square().sum()
    return reg


# ---------------------------------------------------------------------------
# 7. 3D-Speaker CAM++ Auto-Bootstrap, Smoke Surrogate & Safe ONNX Export
# ---------------------------------------------------------------------------

class SmokeCAMPPlusSurrogate(nn.Module):
    """Tiny offline CAM++-shaped surrogate (with AvgPool1d ceil_mode=True) ONLY for `--smoke`."""

    def __init__(self, feat_dim: int = 80, embedding_size: int = 192):
        super().__init__()
        self.head = nn.Sequential(
            nn.Conv1d(feat_dim, 64, kernel_size=3, padding=1),
            nn.BatchNorm1d(64),
            nn.ReLU(),
        )
        self.seg_pool = nn.AvgPool1d(kernel_size=4, stride=4, ceil_mode=True)
        self.block = nn.Sequential(
            nn.Conv1d(64, 128, kernel_size=3, padding=1),
            nn.BatchNorm1d(128),
            nn.ReLU(),
        )
        self.dense = nn.Linear(256, embedding_size)

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        # x: [B, T, 80] -> [B, 192]
        h = self.head(x.transpose(1, 2))
        seg = self.seg_pool(h)
        h = h + seg.mean(dim=-1, keepdim=True)
        h = self.block(h)
        mean = h.mean(dim=-1)
        std = torch.sqrt(h.var(dim=-1, unbiased=False).clamp_min(1e-6))
        return self.dense(torch.cat([mean, std], dim=1))


def ensure_speakerlab(cache_dir: pathlib.Path) -> None:
    """Ensure ModelScope `3D-Speaker` (`speakerlab`, Apache-2.0) is importable."""
    try:
        from speakerlab.models.campplus.DTDNN import CAMPPlus  # noqa: F401
        return
    except ImportError:
        pass

    candidates = [
        pathlib.Path("/content/3D-Speaker"),
        cache_dir / "3D-Speaker",
    ]
    for cand in candidates:
        if (cand / "speakerlab" / "models" / "campplus" / "DTDNN.py").exists():
            sys.path.insert(0, str(cand))
            return

    clone_dir = cache_dir / "3D-Speaker"
    clone_dir.parent.mkdir(parents=True, exist_ok=True)
    print(f"[setup] Cloning Apache-2.0 3D-Speaker into {clone_dir} ...", flush=True)
    subprocess.run(
        ["git", "clone", "--depth", "1", "https://github.com/modelscope/3D-Speaker.git", str(clone_dir)],
        check=True,
    )
    sys.path.insert(0, str(clone_dir))


def resolve_pretrained_campplus(pretrained_pt: pathlib.Path | None, cache_dir: pathlib.Path) -> pathlib.Path:
    """Resolve `campplus_cn_en_common.pt` (Apache-2.0) locally or via fast HF/ModelScope download."""
    if pretrained_pt is not None and pretrained_pt.exists():
        return pretrained_pt

    cached = cache_dir / "campplus_cn_en_common.pt"
    if cached.exists() and cached.stat().st_size > 20_000_000:
        return cached
    cached.parent.mkdir(parents=True, exist_ok=True)

    # 1) Fast HF mirror (official FunAudioLLM repo)
    try:
        from huggingface_hub import hf_hub_download

        p = hf_hub_download(
            repo_id="FunAudioLLM/Fun-CineForge",
            filename="speech_campplus/campplus_cn_en_common.pt",
        )
        src = pathlib.Path(p)
        if src.exists() and src.stat().st_size > 20_000_000:
            shutil.copy2(src, cached)
            print(f"[model] Downloaded campplus_cn_en_common.pt via HF CDN -> {cached}", flush=True)
            return cached
    except Exception as exc:
        print(f"[model] HF mirror skipped ({exc}); trying official ModelScope URLs...", flush=True)

    # 2) Direct official ModelScope resolve URLs
    for url in CAMPPLUS_MS_URLS:
        try:
            tmp = cached.with_suffix(".pt.tmp")
            print(f"[model] Downloading {url} ...", flush=True)
            urllib.request.urlretrieve(url, str(tmp))
            if tmp.exists() and tmp.stat().st_size > 20_000_000:
                tmp.replace(cached)
                print(f"[model] Downloaded campplus_cn_en_common.pt ({cached.stat().st_size / 1e6:.2f} MB)", flush=True)
                return cached
        except Exception as exc:
            print(f"[model] Direct download failed ({exc})", flush=True)

    # 3) Optional modelscope SDK fallback
    try:
        from modelscope.hub.snapshot_download import snapshot_download as ms_download

        ms_dir = pathlib.Path(ms_download("iic/speech_campplus_sv_zh_en_16k-common_advanced", revision="v1.0.0"))
        cand = ms_dir / "campplus_cn_en_common.pt"
        if cand.exists():
            shutil.copy2(cand, cached)
            return cached
    except Exception as exc:
        print(f"[model] ModelScope SDK fallback failed ({exc})", flush=True)

    raise RuntimeError(
        "Could not resolve pretrained `campplus_cn_en_common.pt`. "
        "Pass `--pretrained-pt <path>` explicitly."
    )


def load_campplus_model(
    pretrained_pt: pathlib.Path,
    cache_dir: pathlib.Path,
    embedding_size: int = 192,
    feat_dim: int = 80,
) -> nn.Module:
    ensure_speakerlab(cache_dir)
    from speakerlab.models.campplus.DTDNN import CAMPPlus

    model = CAMPPlus(
        feat_dim=feat_dim,
        embedding_size=embedding_size,
        growth_rate=32,
        bn_size=4,
        init_channels=128,
        config_str="batchnorm-relu",
        memory_efficient=False,
    )
    try:
        state = torch.load(str(pretrained_pt), map_location="cpu", weights_only=True)
    except Exception:
        state = torch.load(str(pretrained_pt), map_location="cpu", weights_only=False)
    if isinstance(state, dict) and "state_dict" in state:
        state = state["state_dict"]
    missing, unexpected = model.load_state_dict(state, strict=False)
    if missing:
        raise RuntimeError(f"Missing keys when loading CAM++ checkpoint: {missing[:8]}")
    if unexpected:
        print(f"[model] Ignoring {len(unexpected)} unexpected keys (e.g. classifier head): {unexpected[:4]}", flush=True)
    return model


def audit_onnx_averagepool_ceil_mode(onnx_path: pathlib.Path) -> int:
    """Count `AveragePool` nodes with `ceil_mode=1` for parity diagnostics."""
    import onnx

    m = onnx.load(str(onnx_path), load_external_data=True)
    ceil_nodes = 0
    for node in m.graph.node:
        if node.op_type == "AveragePool":
            for attr in node.attribute:
                if attr.name == "ceil_mode" and attr.i == 1:
                    ceil_nodes += 1
    return ceil_nodes


def write_sha256sums(out_dir: pathlib.Path, files: list[pathlib.Path]) -> pathlib.Path:
    lines = []
    for p in files:
        if p.exists() and p.is_file():
            lines.append(f"{sha256_file(p)}  {p.name}")
    sums_path = out_dir / "SHA256SUMS"
    sums_path.write_text("\n".join(lines) + "\n", encoding="utf-8")
    return sums_path


def export_and_verify_campplus_v2_onnx(
    model: nn.Module,
    out_dir: pathlib.Path,
    stem: str,
    embedding_size: int = 192,
    language_tag: str = "Chinese-English",
    source_comment: str = "BEL-474 v2 fine-tuned 3D-Speaker CAM++ (low-volume + 1.5s/3.0s multi-crop)",
    require_sherpa: bool = True,
) -> dict[str, Any]:
    """Export FP32 ONNX (opset=13, dynamic [N, T, 80]), preserve exact SherpaOnnxC 1.13.8
    metadata_props, run 10-length odd/prime frame AveragePool ORT parity check, quantize
    W16A32 (~14.59 MB) + Selective W8A32 (<12 MB), verify sherpa-onnx 1.5s & 3.0s parity,
    and emit SHA256SUMS.
    """
    import onnx
    import onnxruntime as ort
    from quantize_speaker_onnx import make_selective_w8a32, make_w16a32

    out_dir.mkdir(parents=True, exist_ok=True)
    export_model = copy.deepcopy(model).cpu().eval()

    fp32_path = out_dir / f"{stem}.fp32.onnx"
    dummy = torch.randn(1, 200, 80, dtype=torch.float32)

    export_kwargs: dict[str, Any] = {
        "export_params": True,
        "opset_version": 13,
        "do_constant_folding": True,
        "input_names": ["x"],
        "output_names": ["embedding"],
        "dynamic_axes": {"x": {0: "N", 1: "T"}, "embedding": {0: "N"}},
    }
    with torch.no_grad():
        try:
            torch.onnx.export(export_model, dummy, str(fp32_path), dynamo=False, **export_kwargs)
        except TypeError:
            torch.onnx.export(export_model, dummy, str(fp32_path), **export_kwargs)

    # Audit AveragePool ceil_mode + write exact SherpaOnnxC 1.13.8 metadata_props
    ceil_count = audit_onnx_averagepool_ceil_mode(fp32_path)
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

    # Odd/prime dynamic-T ORT parity gate (catches any AveragePool ceil_mode / Expand shape mismatch)
    sess = ort.InferenceSession(str(fp32_path), providers=["CPUExecutionProvider"])
    max_pt_ort_diff = 0.0
    for t_frames in ODD_PRIME_FRAME_LENGTHS:
        x_np = np.random.default_rng(t_frames).standard_normal((1, t_frames, 80)).astype(np.float32)
        with torch.no_grad():
            y_pt = export_model(torch.from_numpy(x_np)).numpy()
        y_ort = sess.run(["embedding"], {"x": x_np})[0]
        if not np.all(np.isfinite(y_ort)):
            raise RuntimeError(f"Non-finite ORT output at T={t_frames}")
        diff = float(np.max(np.abs(y_pt - y_ort)))
        max_pt_ort_diff = max(max_pt_ort_diff, diff)
    if max_pt_ort_diff >= 1e-3:
        raise RuntimeError(f"PyTorch vs ORT parity drift too large: {max_pt_ort_diff:.6f} >= 1e-3")
    print(
        f"  [export] Odd/prime Dynamic-T ORT parity PASS across {len(ODD_PRIME_FRAME_LENGTHS)} lengths "
        f"(ceil_mode AveragePool nodes={ceil_count}, maxAbsDiff={max_pt_ort_diff:.6f})",
        flush=True,
    )

    # Build W16A32 (~14.59 MB) and Selective W8A32 (<12 MB) preserving exact metadata_props
    w16_path = out_dir / f"{stem}.w16a32.onnx"
    w8_path = out_dir / f"{stem}.int8_sel_w8a32.onnx"
    _, w16_info = make_w16a32(fp32_path, w16_path, min_elems=512)
    w8_info = make_selective_w8a32(fp32_path, w8_path, min_elems=1024)
    if w8_info["mb"] >= 12.0:
        raise RuntimeError(f"Selective INT8 size {w8_info['mb']} MB exceeds 12 MB budget!")

    # Verify sherpa-onnx loading & cosine parity on BOTH 1.5s and 3.0s audio
    rng = np.random.default_rng(474)
    t15 = np.arange(SHORT_SAMPLES, dtype=np.float32) / float(SR)
    t30 = np.arange(LONG_SAMPLES, dtype=np.float32) / float(SR)
    wav15 = (0.28 * np.sin(2 * np.pi * 165 * t15) + 0.14 * np.sin(2 * np.pi * 495 * t15) + 0.04 * rng.standard_normal(len(t15))).astype(np.float32)
    wav30 = (0.25 * np.sin(2 * np.pi * 210 * t30) + 0.12 * np.sin(2 * np.pi * 630 * t30) + 0.04 * rng.standard_normal(len(t30))).astype(np.float32)

    sherpa_verified = False
    cos_w16_15 = cos_w16_30 = cos_w8_15 = cos_w8_30 = float("nan")
    try:
        import sherpa_onnx

        def sherpa_emb(p: pathlib.Path, wav: np.ndarray) -> np.ndarray:
            cfg = sherpa_onnx.SpeakerEmbeddingExtractorConfig(model=str(p), num_threads=2, debug=False, provider="cpu")
            ex = sherpa_onnx.SpeakerEmbeddingExtractor(cfg)
            s = ex.create_stream()
            s.accept_waveform(sample_rate=SR, waveform=wav.tolist())
            s.input_finished()
            v = np.asarray(ex.compute(s), dtype=np.float64)
            return v / (np.linalg.norm(v) + 1e-12)

        e_fp_15, e_fp_30 = sherpa_emb(fp32_path, wav15), sherpa_emb(fp32_path, wav30)
        e_w16_15, e_w16_30 = sherpa_emb(w16_path, wav15), sherpa_emb(w16_path, wav30)
        e_w8_15, e_w8_30 = sherpa_emb(w8_path, wav15), sherpa_emb(w8_path, wav30)
        cos_w16_15 = float(np.dot(e_fp_15, e_w16_15))
        cos_w16_30 = float(np.dot(e_fp_30, e_w16_30))
        cos_w8_15 = float(np.dot(e_fp_15, e_w8_15))
        cos_w8_30 = float(np.dot(e_fp_30, e_w8_30))
        sherpa_verified = True
        if min(cos_w16_15, cos_w16_30) < 0.999:
            raise RuntimeError(
                f"W16A32 sherpa-onnx cosine parity failed: 1.5s={cos_w16_15:.6f}, 3.0s={cos_w16_30:.6f} < 0.999"
            )
        print(
            f"  [export] sherpa-onnx parity PASS: W16A32 ({w16_info['mb']:.2f} MB) "
            f"cos 1.5s={cos_w16_15:.6f} / 3.0s={cos_w16_30:.6f}; "
            f"W8A32 ({w8_info['mb']:.2f} MB) cos 1.5s={cos_w8_15:.6f} / 3.0s={cos_w8_30:.6f}",
            flush=True,
        )
    except ImportError:
        if require_sherpa:
            raise
        # ORT fallback for offline local --smoke
        sess_w16 = ort.InferenceSession(str(w16_path), providers=["CPUExecutionProvider"])
        x15 = np.random.default_rng(148).standard_normal((1, 148, 80)).astype(np.float32)
        x30 = np.random.default_rng(298).standard_normal((1, 298, 80)).astype(np.float32)

        def _cos(a: np.ndarray, b: np.ndarray) -> float:
            va, vb = a.reshape(-1).astype(np.float64), b.reshape(-1).astype(np.float64)
            return float(np.dot(va, vb) / ((np.linalg.norm(va) * np.linalg.norm(vb)) + 1e-12))

        cos_w16_15 = _cos(sess.run(["embedding"], {"x": x15})[0], sess_w16.run(["embedding"], {"x": x15})[0])
        cos_w16_30 = _cos(sess.run(["embedding"], {"x": x30})[0], sess_w16.run(["embedding"], {"x": x30})[0])
        print(f"  [export] ORT fallback parity (no sherpa_onnx installed): W16A32 cos 1.5s={cos_w16_15:.6f} / 3.0s={cos_w16_30:.6f}")

    sums_path = write_sha256sums(out_dir, [fp32_path, w16_path, w8_path])
    return {
        "fp32_path": str(fp32_path),
        "fp32_mb": round(fp32_path.stat().st_size / 1e6, 2),
        "fp32_sha256": sha256_file(fp32_path),
        "w16a32_path": str(w16_path),
        "w16a32_mb": w16_info["mb"],
        "w16a32_sha256": sha256_file(w16_path),
        "w16a32_cos_1.5s": round(cos_w16_15, 6),
        "w16a32_cos_3.0s": round(cos_w16_30, 6),
        "int8_w8a32_path": str(w8_path),
        "int8_w8a32_mb": w8_info["mb"],
        "int8_w8a32_sha256": sha256_file(w8_path),
        "int8_w8a32_cos_1.5s": round(cos_w8_15, 6) if not math.isnan(cos_w8_15) else None,
        "int8_w8a32_cos_3.0s": round(cos_w8_30, 6) if not math.isnan(cos_w8_30) else None,
        "sha256sums_path": str(sums_path),
        "ceil_mode_nodes": ceil_count,
        "odd_prime_lengths_tested": list(ODD_PRIME_FRAME_LENGTHS),
        "max_pt_ort_abs_diff": round(max_pt_ort_diff, 6),
        "sherpa_verified": sherpa_verified,
        "metadata_props": meta_dict,
    }


# ---------------------------------------------------------------------------
# 8. Speaker-Disjoint Colab Validation Suite (1.5s & 3.0s EER / Self-Suppress / Clustering)
# ---------------------------------------------------------------------------

class PreparedValRegimes:
    """Precomputed 4-regime deterministic validation tensors for fast per-epoch GPU eval."""

    def __init__(self, clips: list[SpeakerClip]):
        self.clips = clips
        self.wavs_by_regime: dict[tuple[str, float], list[np.ndarray]] = {}
        self.keys_by_regime: dict[tuple[str, float], list[str]] = {}
        self._build()

    def _build(self) -> None:
        raw_cache: dict[str, np.ndarray] = {}
        for c in self.clips:
            w = load_wav_16k(c.wav_path)
            raw_cache[c.clip_id] = trim_leading_trailing_silence(w, min_sec=3.02)

        for regime in REGIMES:
            deg_map: dict[str, np.ndarray] = {}
            for c in self.clips:
                deg_map[c.clip_id] = make_eval_regime_audio(
                    raw_cache[c.clip_id],
                    regime=regime,
                    seed=stable_seed(f"{c.clip_id}:{regime}"),
                )
            for win_sec in WINDOWS:
                n_samp = int(round(win_sec * SR))
                wavs: list[np.ndarray] = []
                keys: list[str] = []
                for c in self.clips:
                    d = deg_map[c.clip_id]
                    if len(d) >= n_samp:
                        seg = d[:n_samp].copy()
                    else:
                        reps = (n_samp + len(d) - 1) // max(len(d), 1)
                        seg = np.tile(d, reps)[:n_samp].astype(np.float32)
                    wavs.append(seg)
                    keys.append(f"{c.clip_id}|{regime}|{win_sec:.1f}s")
                self.wavs_by_regime[(regime, win_sec)] = wavs
                self.keys_by_regime[(regime, win_sec)] = keys


def _build_val_conversations(clips: list[SpeakerClip], lang: str, seed: int = 20260474) -> list[dict[str, Any]]:
    """Build 20 deterministic 2-3 speaker conversations (10 x 2-spk + 10 x 3-spk) without requiring gender labels."""
    rng = np.random.default_rng(seed + (0 if lang == "en" else 1000))
    by_spk: dict[str, list[SpeakerClip]] = defaultdict(list)
    for c in clips:
        if c.lang == lang:
            by_spk[c.speaker_id].append(c)
    for sid in by_spk:
        by_spk[sid].sort(key=lambda c: c.clip_id)

    spks = sorted(s for s, v in by_spk.items() if len(v) >= 4)
    if len(spks) < 3:
        return []

    convs: list[dict[str, Any]] = []
    for idx in range(10):
        picked = list(rng.choice(spks, size=2, replace=False))
        queues = {s: list(rng.permutation([u.clip_id for u in by_spk[s][:6]])) for s in picked}
        turns = []
        cur = int(rng.integers(0, 2))
        while any(queues.values()):
            s = picked[cur]
            if not queues[s]:
                cur = 1 - cur
                s = picked[cur]
            turns.append({"speaker_id": s, "utt_id": queues[s].pop(0)})
            if float(rng.random()) < 0.78:
                cur = 1 - cur
        convs.append({"conv_id": f"{lang}_2spk_{idx:02d}", "n_speakers": 2, "turns": turns})

    for idx in range(10):
        picked = list(rng.choice(spks, size=3, replace=False))
        queues = {s: list(rng.permutation([u.clip_id for u in by_spk[s][:5]])) for s in picked}
        turns = []
        cur = int(rng.integers(0, 3))
        while any(queues.values()):
            if not queues[picked[cur]]:
                avail = [i for i, s in enumerate(picked) if queues[s]]
                cur = int(rng.choice(avail))
            s = picked[cur]
            turns.append({"speaker_id": s, "utt_id": queues[s].pop(0)})
            avail = [i for i, sp in enumerate(picked) if queues[sp]]
            if not avail:
                break
            if float(rng.random()) < 0.80 and len(avail) > 1:
                others = [i for i in avail if i != cur]
                cur = int(rng.choice(others))
            elif cur not in avail:
                cur = int(rng.choice(avail))
        convs.append({"conv_id": f"{lang}_3spk_{idx:02d}", "n_speakers": 3, "turns": turns})

    return convs


def _score_val_embeddings(clips: list[SpeakerClip], embs: dict[str, np.ndarray]) -> dict[str, Any]:
    """Compute EER, 3s Self-Suppression (fixed single tau), Online Clustering (OS rate), & composite val_obj."""
    out: dict[str, Any] = {"eer": {}, "self_suppression": {}, "online_clustering": {}}
    present_langs = sorted({c.lang for c in clips})

    for lang in present_langs:
        lang_clips = [c for c in clips if c.lang == lang]
        by_spk: dict[str, list[SpeakerClip]] = defaultdict(list)
        for c in lang_clips:
            by_spk[c.speaker_id].append(c)
        for sid in by_spk:
            by_spk[sid].sort(key=lambda c: c.clip_id)

        # 1) Verification EER across 1.5s & 3.0s x 4 regimes
        out["eer"][lang] = {}
        for win_sec in WINDOWS:
            wkey = f"{win_sec:.1f}s"
            out["eer"][lang][wkey] = {}
            for regime in REGIMES:
                vecs, spks = [], []
                for c in lang_clips:
                    k = f"{c.clip_id}|{regime}|{wkey}"
                    if k in embs:
                        vecs.append(embs[k])
                        spks.append(c.speaker_id)
                if len(vecs) < 4:
                    continue
                mat = np.stack(vecs, axis=0)
                sim = mat @ mat.T
                iu, ju = np.triu_indices(len(vecs), k=1)
                scores = sim[iu, ju]
                spk_arr = np.array(spks)
                same = spk_arr[iu] == spk_arr[ju]
                eer, thr = compute_eer(scores[same], scores[~same])
                out["eer"][lang][wkey][regime] = {
                    "eer_pct": eer,
                    "eer_thr": thr,
                    "pos_mean_cos": round(float(np.mean(scores[same])), 4),
                    "neg_mean_cos": round(float(np.mean(scores[~same])), 4),
                }

        # 2) 3s Clean Enrollment Self-Voice Suppression (fixed threshold @ FRR_other <= 1%)
        out["self_suppression"][lang] = {}
        spks_ss = sorted(s for s, v in by_spk.items() if len(v) >= 2)
        if len(spks_ss) >= 2:
            for win_sec in WINDOWS:
                wkey = f"{win_sec:.1f}s"
                enroll = {s: embs[f"{by_spk[s][0].clip_id}|clean|3.0s"] for s in spks_ss}
                per_reg: dict[str, Any] = {}
                raw_sc: dict[str, tuple[np.ndarray, np.ndarray]] = {}
                for regime in REGIMES:
                    self_s, other_s = [], []
                    for u in spks_ss:
                        eu = enroll[u]
                        for v in spks_ss:
                            for utt in by_spk[v][1:]:
                                q = embs[f"{utt.clip_id}|{regime}|{wkey}"]
                                c_val = float(np.dot(eu, q))
                                if u == v:
                                    self_s.append(c_val)
                                else:
                                    other_s.append(c_val)
                    sa, oa = np.asarray(self_s, dtype=np.float64), np.asarray(other_s, dtype=np.float64)
                    raw_sc[regime] = (sa, oa)
                    per_reg[regime] = compute_tar_at_max_frr_other(sa, oa, max_frr_other=0.01)
                fixed_tau = max(per_reg["clean"]["threshold"], per_reg["vol58_pip"]["threshold"])
                fixed = {"fixed_threshold": round(fixed_tau, 4)}
                for regime in REGIMES:
                    sa, oa = raw_sc[regime]
                    fixed[regime] = {
                        "tar_self_pct": round(float(np.mean(sa >= fixed_tau)) * 100.0, 2),
                        "frr_other_pct": round(float(np.mean(oa >= fixed_tau)) * 100.0, 3),
                    }
                out["self_suppression"][lang][wkey] = {"per_regime": per_reg, "fixed_threshold_eval": fixed}

        # 3) Online Clustering (clean-calibrated tau_join frozen across 4 regimes)
        out["online_clustering"][lang] = {}
        convs = _build_val_conversations(clips, lang=lang)
        for win_sec in WINDOWS:
            wkey = f"{win_sec:.1f}s"
            if not convs:
                continue
            cand_taus = [0.30, 0.35, 0.40, 0.45, 0.50, 0.55, 0.60]
            best_tau, best_obj = 0.40, -1e9
            for tau in cand_taus:
                accs, oss = [], []
                for conv in convs:
                    t_embs = [embs[f"{t['utt_id']}|clean|{wkey}"] for t in conv["turns"]]
                    t_spks = [t["speaker_id"] for t in conv["turns"]]
                    r = run_online_clustering_conv(t_embs, t_spks, tau_join=tau)
                    accs.append(r["turn_acc"])
                    oss.append(1.0 if r["over_split"] else 0.0)
                obj = float(np.mean(accs)) - 0.15 * float(np.mean(oss))
                if obj > best_obj:
                    best_obj = obj
                    best_tau = tau
            per_reg_cl = {}
            for regime in REGIMES:
                res = [
                    run_online_clustering_conv(
                        [embs[f"{t['utt_id']}|{regime}|{wkey}"] for t in conv["turns"]],
                        [t["speaker_id"] for t in conv["turns"]],
                        tau_join=best_tau,
                    )
                    for conv in convs
                ]
                per_reg_cl[regime] = {
                    "turn_acc_pct": round(float(np.mean([r["turn_acc"] for r in res])) * 100.0, 2),
                    "over_split_rate_pct": round(float(np.mean([r["over_split"] for r in res])) * 100.0, 1),
                    "under_merge_rate_pct": round(float(np.mean([r["under_merge"] for r in res])) * 100.0, 1),
                }
            out["online_clustering"][lang][wkey] = {"calibrated_tau_join": best_tau, "per_regime": per_reg_cl}

    # Composite validation selection score (lower is better; jointly guards EN vol38 + 1.5s + OS rate)
    def _eer(lang: str, wkey: str, reg: str) -> float:
        return float(out["eer"].get(lang, {}).get(wkey, {}).get(reg, {}).get("eer_pct", 0.0))

    def _os(lang: str, wkey: str, reg: str) -> float:
        return float(out["online_clustering"].get(lang, {}).get(wkey, {}).get("per_regime", {}).get(reg, {}).get("over_split_rate_pct", 0.0))

    val_obj = (
        2.0 * _eer("en", "3.0s", "vol38_quiet")
        + 1.0 * _eer("en", "3.0s", "vol58_pip")
        + 1.0 * _eer("en", "3.0s", "noise5db_babble")
        + 1.0 * _eer("zh", "3.0s", "vol38_quiet")
        + 0.5 * (_eer("en", "3.0s", "clean") + _eer("zh", "3.0s", "clean"))
        + 1.2 * _eer("en", "1.5s", "vol38_quiet")
        + 0.8 * _eer("zh", "1.5s", "vol38_quiet")
        + 0.5 * (_eer("en", "1.5s", "clean") + _eer("zh", "1.5s", "clean"))
        + 0.08 * (_os("en", "1.5s", "vol38_quiet") + _os("zh", "1.5s", "vol38_quiet") + _os("en", "3.0s", "vol38_quiet"))
    )
    out["val_obj"] = round(float(val_obj), 4)
    return out


@torch.no_grad()
def evaluate_pytorch_validation(
    model: nn.Module,
    fbank: KaldiFbankGlobalMean,
    prepared: PreparedValRegimes,
    device: torch.device,
    batch_size: int = 128,
) -> dict[str, Any]:
    was_training = model.training
    model.eval()
    embs: dict[str, np.ndarray] = {}

    for regime in REGIMES:
        for win_sec in WINDOWS:
            wavs = prepared.wavs_by_regime[(regime, win_sec)]
            keys = prepared.keys_by_regime[(regime, win_sec)]
            for s in range(0, len(wavs), batch_size):
                batch_np = np.stack(wavs[s : s + batch_size], axis=0)
                t_wav = torch.from_numpy(batch_np).to(device, non_blocking=True)
                feats = fbank(t_wav)
                z = model(feats).float().cpu().numpy()
                norms = np.linalg.norm(z, axis=1, keepdims=True) + 1e-12
                z = z / norms
                for k, v in zip(keys[s : s + batch_size], z):
                    embs[k] = v.astype(np.float64)

    if was_training:
        model.train()
    return _score_val_embeddings(prepared.clips, embs)


def evaluate_exported_onnx_validation(
    onnx_path: pathlib.Path,
    prepared: PreparedValRegimes,
    fbank_cpu: KaldiFbankGlobalMean,
) -> dict[str, Any]:
    """Validate exported W16A32 ONNX directly via sherpa-onnx (or ORT CPU fallback in --smoke)."""
    embs: dict[str, np.ndarray] = {}
    backend = "sherpa_onnx"
    try:
        import sherpa_onnx

        cfg = sherpa_onnx.SpeakerEmbeddingExtractorConfig(model=str(onnx_path), num_threads=4, debug=False, provider="cpu")
        ex = sherpa_onnx.SpeakerEmbeddingExtractor(cfg)
        for regime in REGIMES:
            for win_sec in WINDOWS:
                for k, wav in zip(prepared.keys_by_regime[(regime, win_sec)], prepared.wavs_by_regime[(regime, win_sec)]):
                    s = ex.create_stream()
                    s.accept_waveform(sample_rate=SR, waveform=wav.tolist())
                    s.input_finished()
                    v = np.asarray(ex.compute(s), dtype=np.float64)
                    embs[k] = v / (np.linalg.norm(v) + 1e-12)
    except ImportError:
        import onnxruntime as ort

        backend = "onnxruntime"
        sess = ort.InferenceSession(str(onnx_path), providers=["CPUExecutionProvider"])
        for regime in REGIMES:
            for win_sec in WINDOWS:
                wavs = prepared.wavs_by_regime[(regime, win_sec)]
                keys = prepared.keys_by_regime[(regime, win_sec)]
                for s in range(0, len(wavs), 64):
                    feats = fbank_cpu(torch.from_numpy(np.stack(wavs[s : s + 64], axis=0))).numpy()
                    z = sess.run(["embedding"], {"x": feats})[0].astype(np.float64)
                    z /= np.linalg.norm(z, axis=1, keepdims=True) + 1e-12
                    for k, v in zip(keys[s : s + 64], z):
                        embs[k] = v

    res = _score_val_embeddings(prepared.clips, embs)
    res["eval_backend"] = backend
    return res


def print_val_summary(tag: str, metrics: dict[str, Any]) -> None:
    print(f"  [val:{tag}] val_obj={metrics['val_obj']:.3f}", flush=True)
    for lang in sorted(metrics["eer"].keys()):
        e30 = metrics["eer"][lang].get("3.0s", {})
        e15 = metrics["eer"][lang].get("1.5s", {})
        ss30 = metrics["self_suppression"][lang].get("3.0s", {}).get("fixed_threshold_eval", {})
        cl30 = metrics["online_clustering"][lang].get("3.0s", {})
        cl15 = metrics["online_clustering"][lang].get("1.5s", {})
        if e30:
            s30 = " / ".join(f"{e30[r]['eer_pct']:.2f}%" for r in REGIMES if r in e30)
            print(f"    {lang.upper()} EER 3.0s (clean/v58/v38/n5): {s30}", flush=True)
        if e15:
            s15 = " / ".join(f"{e15[r]['eer_pct']:.2f}%" for r in REGIMES if r in e15)
            print(f"    {lang.upper()} EER 1.5s (clean/v58/v38/n5): {s15}", flush=True)
        if ss30 and "vol38_quiet" in ss30:
            print(
                f"    {lang.upper()} 3s Self-Suppress fixed-tau={ss30['fixed_threshold']:.3f} "
                f"vol38 TAR={ss30['vol38_quiet']['tar_self_pct']:.1f}% (FRR={ss30['vol38_quiet']['frr_other_pct']:.2f}%)",
                flush=True,
            )
        if cl30 and cl15:
            c3 = cl30["per_regime"].get("vol38_quiet", {})
            c1 = cl15["per_regime"].get("vol38_quiet", {})
            if c3 and c1:
                print(
                    f"    {lang.upper()} Cluster vol38: 3.0s Acc={c3['turn_acc_pct']:.1f}% (OS={c3['over_split_rate_pct']:.0f}%) | "
                    f"1.5s Acc={c1['turn_acc_pct']:.1f}% (OS={c1['over_split_rate_pct']:.0f}%)",
                    flush=True,
                )


# ---------------------------------------------------------------------------
# 9. Manifest Loading & Zero-Download `--smoke` Corpus
# ---------------------------------------------------------------------------

def load_clips_jsonl(jsonl_path: pathlib.Path) -> tuple[list[SpeakerClip], int]:
    raw_items = [json.loads(l) for l in jsonl_path.read_text(encoding="utf-8").splitlines() if l.strip()]
    spks = sorted({it["speaker_id"] for it in raw_items})
    spk2idx = {s: i for i, s in enumerate(spks)}
    clips = [
        SpeakerClip(
            clip_id=it["id"],
            speaker_idx=spk2idx[it["speaker_id"]],
            speaker_id=it["speaker_id"],
            lang=it.get("lang", "en"),
            wav_path=it["wav_path"],
            duration_sec=float(it.get("duration_sec", 3.0)),
        )
        for it in raw_items
    ]
    return clips, len(spks)


def build_smoke_corpora(work_dir: pathlib.Path, seed: int = 20260474) -> tuple[pathlib.Path, pathlib.Path]:
    """Deterministic zero-download synthetic speaker corpus for fast local/CI `--smoke`."""
    rng = np.random.default_rng(seed)
    wav_dir = work_dir / "smoke_wavs"
    t = np.arange(int(3.4 * SR), dtype=np.float32) / float(SR)

    def _make_split(prefix: str, n_en: int, n_zh: int, utts_per: int) -> pathlib.Path:
        rows = []
        for lang, n_spks, f_base in (("en", n_en, 105.0), ("zh", n_zh, 145.0)):
            for s in range(n_spks):
                f0 = f_base + 14.0 * s + (3.5 if prefix == "val" else 0.0)
                sid = f"{prefix}_{lang}_spk{s:02d}"
                for u in range(utts_per):
                    mod = 0.55 + 0.45 * np.sin(2 * np.pi * (2.5 + 0.4 * u) * t + float(rng.uniform(0, 6.28)))
                    sig = (
                        0.45 * np.sin(2 * np.pi * f0 * t)
                        + 0.25 * np.sin(2 * np.pi * (2.0 * f0) * t + 0.3 * u)
                        + 0.15 * np.sin(2 * np.pi * (3.5 * f0) * t)
                        + 0.02 * rng.standard_normal(len(t))
                    ) * mod
                    sig = scale_to_dbfs(sig.astype(np.float32), -15.0, use_active=True)
                    cid = f"{sid}_u{u:02d}"
                    wp = wav_dir / sid / f"{cid}.wav"
                    write_wav_pcm16(wp, sig)
                    rows.append(
                        {
                            "id": cid,
                            "speaker_id": sid,
                            "lang": lang,
                            "wav_path": str(wp),
                            "duration_sec": 3.4,
                        }
                    )
        jp = work_dir / f"smoke_{prefix}.jsonl"
        jp.write_text("\n".join(json.dumps(r) for r in rows) + "\n", encoding="utf-8")
        return jp

    tr = _make_split("tr", n_en=8, n_zh=6, utts_per=4)
    va = _make_split("val", n_en=6, n_zh=6, utts_per=5)
    return tr, va


# ---------------------------------------------------------------------------
# 10. Main Training Pipeline (Resumable Colab L4 Run)
# ---------------------------------------------------------------------------

def train_campplus_lowvol_v2(args: argparse.Namespace) -> int:
    # Step 0: Mandatory pre-flight commercial license gate
    manifest_data = json.loads(args.license_manifest.read_text(encoding="utf-8"))
    errors = audit_manifest(manifest_data)
    if errors:
        print(f"LICENSE GATE FAILED: {errors}", file=sys.stderr)
        return 1
    print(f"[gate] PASS commercial license manifest: {args.license_manifest} ({manifest_data['id']})", flush=True)

    seed_everything(args.seed)
    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    run = ResumableRun(args.run_id, args.out_dir, args.persist_dir)
    state = run.load_state()

    # Step 1: Data & Acoustic Pools
    prep_meta: dict[str, Any] = {}
    if args.smoke:
        args.epochs = 2
        args.steps_per_epoch = 4
        args.p_speakers = 6
        args.k_utts = 2
        args.num_workers = 0
        train_jsonl, val_jsonl = build_smoke_corpora(run.work_dir, seed=args.seed)
        prep_meta = {"mode": "smoke", "speaker_disjoint_verified": True}
    elif args.train_jsonl is not None:
        train_jsonl = args.train_jsonl
        val_jsonl = args.val_jsonl
        prep_meta = {"mode": "external_jsonl"}
    else:
        train_jsonl, val_jsonl, prep_meta = prepare_hf_corpora(args)

    train_clips, num_speakers = load_clips_jsonl(train_jsonl)
    n_en_spks = len({c.speaker_id for c in train_clips if c.lang == "en"})
    n_zh_spks = len({c.speaker_id for c in train_clips if c.lang == "zh"})
    print(
        f"[data] Train: {len(train_clips)} clips across {num_speakers} speakers "
        f"(EN={n_en_spks}, ZH={n_zh_spks})",
        flush=True,
    )

    prepared_val: PreparedValRegimes | None = None
    if val_jsonl is not None and val_jsonl.exists():
        val_clips, n_val_spks = load_clips_jsonl(val_jsonl)
        print(f"[data] Val:   {len(val_clips)} clips across {n_val_spks} speakers; precomputing 4 regimes x 2 windows...", flush=True)
        prepared_val = PreparedValRegimes(val_clips)

    rir_pool = RIRPool.build(
        cache_dir=args.cache_dir,
        extra_rir_dir=args.rir_dir,
        n_pra_rirs=16 if args.smoke else args.num_pra_rirs,
        skip_hf_download=args.smoke or args.skip_mit_rir_download,
        seed=args.seed,
    )
    babble_pool = DynamicBabblePool.from_clips(
        train_clips,
        max_clips=32 if args.smoke else args.babble_pool_size,
        seed=args.seed,
    )

    dataset = MultiCropCrossViewDataset(
        clips=train_clips,
        rir_pool=rir_pool,
        babble_pool=babble_pool,
        clean_anchor_prob=args.clean_anchor_prob,
        short_clean_anchor_prob=args.short_clean_anchor_prob,
        seed=args.seed,
    )
    batch_sampler = PKBalancedSpeakerBatchSampler(
        clips=train_clips,
        p_speakers=args.p_speakers,
        k_utts=args.k_utts,
        steps_per_epoch=args.steps_per_epoch,
        en_speaker_frac=args.en_speaker_frac,
        seed=args.seed,
    )
    loader = DataLoader(
        dataset,
        batch_sampler=batch_sampler,
        num_workers=args.num_workers,
        pin_memory=torch.cuda.is_available(),
        persistent_workers=(args.num_workers > 0),
    )

    # Step 2: Load Pretrained 3D-Speaker CAM++ Student + Frozen Clean-Teacher
    fbank = KaldiFbankGlobalMean(sample_rate=SR, n_mels=80).to(device)
    if args.smoke:
        student: nn.Module = SmokeCAMPPlusSurrogate(feat_dim=80, embedding_size=args.embedding_size).to(device)
    else:
        pretrained_pt = resolve_pretrained_campplus(args.pretrained_pt, args.cache_dir)
        student = load_campplus_model(pretrained_pt, args.cache_dir, embedding_size=args.embedding_size).to(device)

    teacher = copy.deepcopy(student).eval()
    for p in teacher.parameters():
        p.requires_grad_(False)

    for m in student.modules():
        if isinstance(m, (nn.BatchNorm1d, nn.BatchNorm2d)):
            m.momentum = args.bn_momentum

    init_params = {n: p.detach().clone() for n, p in student.named_parameters() if p.requires_grad}

    aam_head = SubCenterAAMSoftmax(
        in_features=args.embedding_size,
        num_classes=num_speakers,
        sub_centers=args.sub_centers,
        scale=args.aam_scale,
        margin=0.0,
        label_smoothing=args.label_smoothing,
    ).to(device)

    optimizer = torch.optim.AdamW(
        [
            {"params": student.parameters(), "lr": args.lr_backbone, "weight_decay": 1e-4},
            {"params": aam_head.parameters(), "lr": args.lr_head, "weight_decay": 1e-4},
        ]
    )
    total_steps = max(1, len(loader) * args.epochs)
    warmup_steps = max(1, int(0.05 * total_steps))

    def _lr_lambda(step: int) -> float:
        if step < warmup_steps:
            return 0.10 + 0.90 * (float(step + 1) / float(warmup_steps))
        prog = float(step - warmup_steps) / float(max(1, total_steps - warmup_steps))
        return 0.05 + 0.95 * 0.5 * (1.0 + math.cos(math.pi * min(1.0, prog)))

    scheduler = torch.optim.lr_scheduler.LambdaLR(optimizer, lr_lambda=_lr_lambda)

    latest_ckpt = run.work_dir / "latest.pt"
    best_ckpt = run.work_dir / "best.pt"
    start_epoch = 0
    global_step = 0
    best_val_obj = float(state["bestMetric"]) if state.get("bestMetric") is not None else float("inf")
    val_history: list[dict[str, Any]] = []

    if latest_ckpt.exists():
        ck = torch.load(str(latest_ckpt), map_location=device, weights_only=False)
        student.load_state_dict(ck["student"])
        aam_head.load_state_dict(ck["aam_head"])
        optimizer.load_state_dict(ck["optimizer"])
        scheduler.load_state_dict(ck["scheduler"])
        start_epoch = int(ck.get("epoch", 0))
        global_step = int(ck.get("global_step", 0))
        best_val_obj = float(ck.get("best_val_obj", best_val_obj))
        val_history = list(ck.get("val_history", []))
        print(f"[resume] Restored epoch={start_epoch}, step={global_step}, best_val_obj={best_val_obj:.4f}", flush=True)

    # Epoch 0 zero-shot baseline validation (Before vs After reference on same split)
    baseline_val: dict[str, Any] | None = None
    if prepared_val is not None and start_epoch == 0:
        baseline_val = evaluate_pytorch_validation(student, fbank, prepared_val, device)
        print_val_summary("epoch_0_baseline", baseline_val)
        val_history.append({"epoch": 0, "metrics": baseline_val})

    use_bf16 = torch.cuda.is_available() and (torch.cuda.get_device_capability()[0] >= 8)
    amp_dtype = torch.bfloat16 if use_bf16 else torch.float32
    print(
        f"[train] Starting BEL-474 v2 on {device} (bf16={use_bf16}, epochs={args.epochs}, "
        f"steps/ep={len(loader)}, P={args.p_speakers}xK={args.k_utts}, total_steps={total_steps})",
        flush=True,
    )

    for epoch in range(start_epoch, args.epochs):
        t_ep = time.time()
        batch_sampler.set_epoch(epoch)
        student.train()
        if args.freeze_head_bn:
            for name, m in student.named_modules():
                if name.startswith("head") and isinstance(m, (nn.BatchNorm1d, nn.BatchNorm2d)):
                    m.eval()

        ep_totals = {"loss": 0.0, "aam": 0.0, "cos_3s": 0.0, "cos_15s": 0.0, "rel": 0.0, "self": 0.0}
        n_batches = 0

        for x_clean_3s, x_stu_3s, x_stu_15s, labels in loader:
            global_step += 1
            # Smooth angular margin warmup over first 25% of steps
            m_frac = min(1.0, global_step / max(1.0, 0.25 * total_steps))
            aam_head.set_margin(args.aam_margin * m_frac)

            x_clean_3s = x_clean_3s.to(device, non_blocking=True)
            x_stu_3s = x_stu_3s.to(device, non_blocking=True)
            x_stu_15s = x_stu_15s.to(device, non_blocking=True)
            labels = labels.to(device, non_blocking=True)

            with torch.no_grad():
                f_clean_3s = fbank(x_clean_3s)
                f_stu_3s = fbank(x_stu_3s)
                f_stu_15s = fbank(x_stu_15s)
                with torch.amp.autocast(device_type=device.type, dtype=amp_dtype, enabled=use_bf16):
                    z_t3 = teacher(f_clean_3s)

            optimizer.zero_grad(set_to_none=True)
            with torch.amp.autocast(device_type=device.type, dtype=amp_dtype, enabled=use_bf16):
                z_s3 = student(f_stu_3s)
                z_s15 = student(f_stu_15s)

            # Strict FP32 metric & distillation loss for zero bf16 precision drift
            with torch.amp.autocast(device_type=device.type, enabled=False):
                loss_aam = 0.65 * aam_head(z_s3, labels) + 0.35 * aam_head(z_s15, labels)
                kd = multi_crop_distillation_losses(z_s3, z_s15, z_t3)
                loss_sp = l2sp_penalty(student, init_params)
                loss = (
                    args.aam_weight * loss_aam
                    + args.kd_weight_3s * kd["cos_3s"]
                    + args.kd_weight_15s * kd["cos_15s"]
                    + args.rel_kd_weight * kd["rel_all"]
                    + args.self_consist_weight * kd["self_15_3"]
                    + args.l2sp_lambda * loss_sp
                )

            loss.backward()
            torch.nn.utils.clip_grad_norm_(list(student.parameters()) + list(aam_head.parameters()), max_norm=3.0)
            optimizer.step()
            scheduler.step()

            ep_totals["loss"] += float(loss.item())
            ep_totals["aam"] += float(loss_aam.item())
            ep_totals["cos_3s"] += float(kd["cos_3s"].item())
            ep_totals["cos_15s"] += float(kd["cos_15s"].item())
            ep_totals["rel"] += float(kd["rel_all"].item())
            ep_totals["self"] += float(kd["self_15_3"].item())
            n_batches += 1

        avgs = {k: v / max(1, n_batches) for k, v in ep_totals.items()}
        dt = time.time() - t_ep
        print(
            f"[epoch {epoch + 1:02d}/{args.epochs:02d}] {dt:.1f}s | loss={avgs['loss']:.4f} "
            f"aam={avgs['aam']:.4f} cos3s={avgs['cos_3s']:.4f} cos15s={avgs['cos_15s']:.4f} "
            f"rel={avgs['rel']:.5f} self={avgs['self']:.4f} m={aam_head.margin:.3f} "
            f"lr={scheduler.get_last_lr()[0]:.2e}",
            flush=True,
        )

        # Validation + best-checkpoint tracking
        sync_files = [latest_ckpt]
        ep_val_metrics: dict[str, Any] | None = None
        if prepared_val is not None:
            ep_val_metrics = evaluate_pytorch_validation(student, fbank, prepared_val, device)
            print_val_summary(f"epoch_{epoch + 1}", ep_val_metrics)
            val_history.append({"epoch": epoch + 1, "metrics": ep_val_metrics})
            if ep_val_metrics["val_obj"] < best_val_obj:
                best_val_obj = ep_val_metrics["val_obj"]
                torch.save({"epoch": epoch + 1, "val_obj": best_val_obj, "student": student.state_dict()}, str(best_ckpt))
                sync_files.append(best_ckpt)
                print(f"  [best] New best checkpoint saved (epoch={epoch + 1}, val_obj={best_val_obj:.4f})", flush=True)
        else:
            if avgs["loss"] < best_val_obj:
                best_val_obj = avgs["loss"]
                torch.save({"epoch": epoch + 1, "val_obj": best_val_obj, "student": student.state_dict()}, str(best_ckpt))
                sync_files.append(best_ckpt)

        torch.save(
            {
                "epoch": epoch + 1,
                "global_step": global_step,
                "best_val_obj": best_val_obj,
                "student": student.state_dict(),
                "aam_head": aam_head.state_dict(),
                "optimizer": optimizer.state_dict(),
                "scheduler": scheduler.state_dict(),
                "val_history": val_history,
            },
            str(latest_ckpt),
        )
        state["epoch"] = epoch + 1
        state["step"] = global_step
        state["bestMetric"] = round(best_val_obj, 4)
        state["history"].append(
            {
                "epoch": epoch + 1,
                **{k: round(v, 5) for k, v in avgs.items()},
                "val_obj": ep_val_metrics["val_obj"] if ep_val_metrics else None,
            }
        )
        run.save_state(state, sync_files=sync_files)

    # Step 3: Load best checkpoint & export ONNX (FP32 + W16A32 + Selective W8A32) + SHA256SUMS
    selected_epoch = state["epoch"]
    if best_ckpt.exists():
        bck = torch.load(str(best_ckpt), map_location=device, weights_only=True)
        student.load_state_dict(bck["student"])
        selected_epoch = int(bck.get("epoch", selected_epoch))
        print(f"[export] Loaded best checkpoint from epoch {selected_epoch} (val_obj={best_val_obj:.4f})", flush=True)

    exported_dir = run.work_dir / "exported"
    export_info = export_and_verify_campplus_v2_onnx(
        student,
        out_dir=exported_dir,
        stem=args.export_stem,
        embedding_size=args.embedding_size,
        language_tag=args.language_tag,
        require_sherpa=(not args.smoke),
    )

    # Post-export validation directly on the W16A32 ONNX artifact
    exported_w16_val: dict[str, Any] | None = None
    if prepared_val is not None:
        print("[export] Running post-export validation directly on campplus_zh_en_lowvol_v2.w16a32.onnx ...", flush=True)
        exported_w16_val = evaluate_exported_onnx_validation(
            pathlib.Path(export_info["w16a32_path"]),
            prepared_val,
            KaldiFbankGlobalMean(sample_rate=SR, n_mels=80),
        )
        print_val_summary("exported_w16a32", exported_w16_val)

    if baseline_val is None and val_history and val_history[0].get("epoch") == 0:
        baseline_val = val_history[0].get("metrics")

    val_report_path = exported_dir / "val_metrics.json"
    val_report = {
        "run_id": args.run_id,
        "selected_epoch": selected_epoch,
        "best_val_obj": round(best_val_obj, 4),
        "dataset_prep": prep_meta,
        "rir_counts": {"mit_ir_survey": len(rir_pool.mit_rirs), "pyroomacoustics": len(rir_pool.pra_rirs)},
        "babble_pool_size": len(babble_pool.entries),
        "baseline_epoch0": baseline_val,
        "exported_w16a32": exported_w16_val,
        "val_history": val_history,
    }
    val_report_path.write_text(json.dumps(val_report, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")

    # Refresh SHA256SUMS to include all ONNX files + val_metrics.json
    sums_path = write_sha256sums(
        exported_dir,
        [
            pathlib.Path(export_info["fp32_path"]),
            pathlib.Path(export_info["w16a32_path"]),
            pathlib.Path(export_info["int8_w8a32_path"]),
            val_report_path,
        ],
    )
    export_info["sha256sums_path"] = str(sums_path)

    ledger = run.emit_ledger(
        manifest_id=manifest_data["id"],
        artifacts=[
            pathlib.Path(export_info["fp32_path"]),
            pathlib.Path(export_info["w16a32_path"]),
            pathlib.Path(export_info["int8_w8a32_path"]),
            sums_path,
            val_report_path,
        ],
        metrics={
            "selected_epoch": selected_epoch,
            "best_val_obj": round(best_val_obj, 4),
            "dataset_prep": prep_meta,
            "export": export_info,
            "exported_w16a32_val": exported_w16_val,
        },
    )
    if run.persist_dir is not None:
        shutil.copytree(exported_dir, run.persist_dir / "exported", dirs_exist_ok=True)
    print(f"[done] Export verified, SHA256SUMS written, & ledger emitted: {ledger}", flush=True)
    return 0


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    p = argparse.ArgumentParser(description="BEL-474 (Tier 2C) Colab L4 CAM++ Low-Volume Speaker SV v2 Trainer")
    p.add_argument("--license-manifest", type=pathlib.Path, default=DEFAULT_MANIFEST)
    p.add_argument("--pretrained-pt", type=pathlib.Path, default=None, help="Optional local campplus_cn_en_common.pt")
    p.add_argument("--train-jsonl", type=pathlib.Path, default=None, help="Optional prebuilt train JSONL (auto-prepares from HF if omitted)")
    p.add_argument("--val-jsonl", type=pathlib.Path, default=None, help="Optional prebuilt val JSONL")
    p.add_argument("--rir-dir", type=pathlib.Path, default=None, help="Optional extra local RIR WAV directory")
    p.add_argument("--cache-dir", type=pathlib.Path, default=pathlib.Path("/content/bel474_cache"))
    p.add_argument("--out-dir", type=pathlib.Path, default=pathlib.Path("/content/bel474_campplus_v2_out"))
    p.add_argument("--persist-dir", type=pathlib.Path, default=None)
    p.add_argument("--run-id", type=str, default="bel474_campplus_lowvol_v2")
    p.add_argument("--export-stem", type=str, default="campplus_zh_en_lowvol_v2")
    p.add_argument("--language-tag", type=str, default="Chinese-English")
    p.add_argument("--embedding-size", type=int, default=192)

    # Corpus scaling (targets ~800-1,000 EN speakers + ~250-350 ZH speakers)
    p.add_argument("--en-max-speakers", type=int, default=950)
    p.add_argument("--en-utts-per-spk", type=int, default=16)
    p.add_argument("--max-ls360-shards", type=int, default=42)
    p.add_argument("--zh-max-speakers", type=int, default=350)
    p.add_argument("--zh-utts-per-spk", type=int, default=24)
    p.add_argument("--cv-train-shards", type=int, default=2)
    p.add_argument("--val-en-speakers", type=int, default=30)
    p.add_argument("--val-zh-speakers", type=int, default=24)
    p.add_argument("--val-utts-per-spk", type=int, default=6)
    p.add_argument("--num-pra-rirs", type=int, default=256)
    p.add_argument("--babble-pool-size", type=int, default=1200)
    p.add_argument("--skip-mit-rir-download", action="store_true", default=False)
    p.add_argument("--no-cleanup-parquet", dest="cleanup_parquet", action="store_false", default=True)
    p.add_argument("--rebuild-cache", action="store_true", default=False)

    # Training hyperparameters (targets ~15-18 min on Colab L4)
    p.add_argument("--epochs", type=int, default=12)
    p.add_argument("--steps-per-epoch", type=int, default=320)
    p.add_argument("--p-speakers", type=int, default=32)
    p.add_argument("--k-utts", type=int, default=2)
    p.add_argument("--en-speaker-frac", type=float, default=0.65)
    p.add_argument("--num-workers", type=int, default=8)
    p.add_argument("--lr-backbone", type=float, default=6.0e-5)
    p.add_argument("--lr-head", type=float, default=4.0e-4)
    p.add_argument("--sub-centers", type=int, default=3)
    p.add_argument("--aam-scale", type=float, default=32.0)
    p.add_argument("--aam-margin", type=float, default=0.20)
    p.add_argument("--label-smoothing", type=float, default=0.05)
    p.add_argument("--aam-weight", type=float, default=0.50)
    p.add_argument("--kd-weight-3s", type=float, default=5.0)
    p.add_argument("--kd-weight-15s", type=float, default=5.0)
    p.add_argument("--rel-kd-weight", type=float, default=24.0)
    p.add_argument("--self-consist-weight", type=float, default=1.0)
    p.add_argument("--l2sp-lambda", type=float, default=8.0e-5)
    p.add_argument("--clean-anchor-prob", type=float, default=0.22)
    p.add_argument("--short-clean-anchor-prob", type=float, default=0.30)
    p.add_argument("--bn-momentum", type=float, default=0.02)
    p.add_argument("--freeze-head-bn", action="store_true", default=True)
    p.add_argument("--seed", type=int, default=20260474)
    p.add_argument("--smoke", action="store_true", help="Fast offline zero-download end-to-end smoke test")
    return p.parse_args(argv)


if __name__ == "__main__":
    raise SystemExit(train_campplus_lowvol_v2(parse_args()))
