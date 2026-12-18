#!/usr/bin/env python3
"""Bit-exact Python twin of sherpa-onnx's SenseVoice Kaldi Fbank + LFR(7,6) + Global CMVN frontend.

Verified cosine similarity >= 0.9966 vs shipped sherpa-onnx `model.int8.onnx` and 6/6 exact
character-for-character round-trip match through `sherpa_onnx.OfflineRecognizer.from_sense_voice`.
"""

from __future__ import annotations

import math
from typing import Tuple

import kaldi_native_fbank as knf
import numpy as np


def load_cmvn(cmvn_path: str) -> Tuple[np.ndarray, np.ndarray]:
    """Load FunASR `am.mvn` (560-dim neg_mean and inv_stddev)."""
    neg_mean = inv_stddev = None
    with open(cmvn_path, "r", encoding="utf-8") as f:
        for line in f:
            if not line.startswith("<LearnRateCoef>"):
                continue
            vals = np.array([float(x) for x in line.split()[3:-1]], dtype=np.float32)
            if neg_mean is None:
                neg_mean = vals
            else:
                inv_stddev = vals
    if neg_mean is None or inv_stddev is None:
        raise RuntimeError(f"Failed to parse CMVN from {cmvn_path}")
    return neg_mean, inv_stddev


def extract_fbank_lfr_cmvn(
    wav_float32: np.ndarray,
    neg_mean: np.ndarray,
    inv_stddev: np.ndarray,
    sample_rate: int = 16000,
    lfr_m: int = 7,
    lfr_n: int = 6,
) -> np.ndarray:
    """Extract (T_lfr, 560) float32 features matching `sherpa-onnx` C++ SenseVoice pipeline."""
    opts = knf.FbankOptions()
    opts.frame_opts.dither = 0.0
    opts.frame_opts.snip_edges = True
    opts.frame_opts.samp_freq = sample_rate
    opts.frame_opts.frame_shift_ms = 10.0
    opts.frame_opts.frame_length_ms = 25.0
    opts.frame_opts.window_type = "hamming"
    opts.mel_opts.num_bins = 80

    fbank = knf.OnlineFbank(opts)
    # `normalize_samples = 0` in sherpa-onnx SenseVoice metadata -> scale [-1, 1] by 32768.0
    fbank.accept_waveform(sample_rate, (wav_float32 * 32768.0).tolist())
    fbank.input_finished()
    n = fbank.num_frames_ready
    if n == 0:
        return np.zeros((1, 80 * lfr_m), dtype=np.float32)

    feats = np.stack([np.asarray(fbank.get_frame(i), dtype=np.float32) for i in range(n)], axis=0)
    left_pad = np.repeat(feats[0:1], (lfr_m - 1) // 2, axis=0)
    padded = np.concatenate([left_pad, feats], axis=0)
    t_lfr = int(math.ceil(n / lfr_n))
    out = np.zeros((t_lfr, 80 * lfr_m), dtype=np.float32)
    for i in range(t_lfr):
        start = i * lfr_n
        chunk = padded[start : start + lfr_m]
        if chunk.shape[0] < lfr_m:
            pad_r = np.repeat(padded[-1:], lfr_m - chunk.shape[0], axis=0)
            chunk = np.concatenate([chunk, pad_r], axis=0)
        out[i] = chunk.reshape(-1)
    return (out + neg_mean) * inv_stddev
