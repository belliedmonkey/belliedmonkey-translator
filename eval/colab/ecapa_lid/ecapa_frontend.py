#!/usr/bin/env python3
"""Bit-exact Python twin of `app/native/lid-ecapa.swift` & `scripts/lid-eval-coreml.swift` (BEL-412).

Matches Swift's SpeechBrain VoxLingua107 frontend:
  - 16 kHz mono float32 PCM
  - Pad 200 zeros left and 200 zeros right (N_FFT // 2)
  - N_FFT = 400, HOP = 160, periodic Hamming window: 0.54 - 0.46 * cos(2*pi*n / 400)
  - Power spectrum |rfft|^2 (201 bins)
  - SpeechBrain symmetric lower-sideband triangular mel filterbank (60 mels, 0..8000 Hz)
  - 10 * log10(max(mel, 1e-10)) with utterance-global max - 80.0 dB floor
  - Utterance-level mean normalization happens INSIDE the exported CoreML graph (so Swift passes
    un-normalized log-mel features `[1, frames, 60]` directly into `mel_features`).
"""

from __future__ import annotations

import numpy as np

SR = 16000
N_FFT = 400
HOP = 160
N_MELS = 60
N_BINS = N_FFT // 2 + 1


def _hz_to_mel(v: np.ndarray | float) -> np.ndarray | float:
    return 2595.0 * np.log10(1.0 + np.asarray(v, dtype=np.float64) / 700.0)


def _mel_to_hz(v: np.ndarray | float) -> np.ndarray | float:
    return 700.0 * (10.0 ** (np.asarray(v, dtype=np.float64) / 2595.0) - 1.0)


def build_periodic_hamming(n_fft: int = N_FFT) -> np.ndarray:
    n = np.arange(n_fft, dtype=np.float64)
    return (0.54 - 0.46 * np.cos(2.0 * np.pi * n / float(n_fft))).astype(np.float32)


def build_speechbrain_filterbank(n_mels: int = N_MELS, sr: int = SR, n_fft: int = N_FFT) -> np.ndarray:
    """Returns [n_bins, n_mels] float32 matching lid-ecapa.swift:156-172."""
    n_bins = n_fft // 2 + 1
    lo = float(_hz_to_mel(0.0))
    hi = float(_hz_to_mel(sr / 2.0))
    mp = np.linspace(lo, hi, n_mels + 2, dtype=np.float64)
    hz = _mel_to_hz(mp)
    centers = hz[1 : n_mels + 1]
    bands = hz[1 : n_mels + 1] - hz[0:n_mels]
    freqs = np.linspace(0.0, sr / 2.0, n_bins, dtype=np.float64)[:, None]  # [n_bins, 1]
    slope = (freqs - centers[None, :]) / bands[None, :]
    fb = np.maximum(0.0, np.minimum(slope + 1.0, -slope + 1.0))
    return fb.astype(np.float32)


_HAMMING = build_periodic_hamming()
_FB = build_speechbrain_filterbank()


def compute_fbank_swift_exact(pcm_16k: np.ndarray) -> np.ndarray:
    """Return [frames, 60] float32 log-mel features matching `lid-ecapa.swift` before in-graph mean norm."""
    audio = np.asarray(pcm_16k, dtype=np.float32).reshape(-1)
    pad = N_FFT // 2
    padded = np.pad(audio, (pad, pad), mode="constant", constant_values=0.0)
    if padded.shape[0] < N_FFT:
        return np.zeros((0, N_MELS), dtype=np.float32)
    n_frames = (padded.shape[0] - N_FFT) // HOP + 1
    stride = padded.strides[0]
    frames = np.lib.stride_tricks.as_strided(
        padded,
        shape=(n_frames, N_FFT),
        strides=(HOP * stride, stride),
    )
    windowed = frames * _HAMMING[None, :]
    spec = np.fft.rfft(windowed, n=N_FFT, axis=1)
    power = (spec.real ** 2 + spec.imag ** 2).astype(np.float32)
    mel = np.matmul(power, _FB)
    db = 10.0 * np.log10(np.maximum(mel, 1e-10))
    if db.size > 0:
        floor_db = float(np.max(db)) - 80.0
        db = np.maximum(db, floor_db)
    return db.astype(np.float32)
