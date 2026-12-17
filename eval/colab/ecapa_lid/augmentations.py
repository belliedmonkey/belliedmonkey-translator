#!/usr/bin/env python3
"""Domain-matched acoustic augmentation for BEL-412 (targeting BEL-379 vol-58 PiP & BM-Bench M3 noise ladder).

Simulates the real-world degradation modes that break VoxLingua107 on iPhone/Mac:
  1. Low-volume playback / distant pickup (-16 dBFS vol 58 down to -34 dBFS quiet pickup)
  2. Speaker-to-mic room reverberation (synthetic RIR RT60 0.15s..0.55s) + phone speaker bandpass
  3. Additive noise (pink/babble/road/HVAC) across SNR 0..20 dB
  4. Short-window random crops (0.5s / 0.75s / 1.0s / 2.0s / 4.0s) so 0.5s/1.0s LLR separates cleanly
"""

from __future__ import annotations

import math
import numpy as np

SR = 16000


def rms_dbfs(x: np.ndarray) -> float:
    rms = float(np.sqrt(np.mean(np.square(x, dtype=np.float64)) + 1e-12))
    return 20.0 * math.log10(max(rms, 1e-10))


def scale_to_dbfs(x: np.ndarray, target_dbfs: float) -> np.ndarray:
    cur = rms_dbfs(x)
    gain = 10.0 ** ((target_dbfs - cur) / 20.0)
    return np.clip(x * gain, -1.0, 1.0).astype(np.float32)


def apply_room_reverb(x: np.ndarray, rng: np.random.Generator, rt60: float) -> np.ndarray:
    """Fast FFT convolution with synthetic early reflections + exponential diffuse tail."""
    ir_len = max(64, int(SR * min(rt60 * 0.8, 0.5)))
    t = np.arange(ir_len, dtype=np.float32) / float(SR)
    decay = np.exp(-6.9078 * t / max(rt60, 0.05))
    ir = rng.standard_normal(ir_len).astype(np.float32) * decay * 0.12
    ir[0] = 1.0
    # Early reflections (10-70 ms)
    for ms, amp in [(14, 0.28), (29, 0.20), (47, 0.14), (71, 0.09)]:
        idx = int(SR * ms / 1000.0)
        if idx < ir_len:
            ir[idx] += amp * (0.7 + 0.6 * float(rng.random()))
    ir /= np.sqrt(np.sum(ir ** 2) + 1e-12)
    n_fft = 1 << (len(x) + ir_len - 1).bit_length()
    y = np.fft.irfft(np.fft.rfft(x, n_fft) * np.fft.rfft(ir, n_fft), n_fft)[: len(x)]
    return y.astype(np.float32)


def apply_speaker_bandpass(x: np.ndarray, low_hz: float = 220.0, high_hz: float = 6400.0) -> np.ndarray:
    """Simulates phone/laptop speaker frequency roll-off."""
    n = len(x)
    if n < 32:
        return x
    spec = np.fft.rfft(x)
    freqs = np.fft.rfftfreq(n, d=1.0 / SR)
    mask = np.ones_like(freqs, dtype=np.float32)
    # Soft rolloff below low_hz and above high_hz
    lo = freqs < low_hz
    hi = freqs > high_hz
    mask[lo] = (freqs[lo] / max(low_hz, 1.0)) ** 1.5
    mask[hi] = np.exp(-((freqs[hi] - high_hz) / 1200.0) ** 2)
    return np.fft.irfft(spec * mask, n=n).astype(np.float32)


def synth_noise(length: int, rng: np.random.Generator, profile: str) -> np.ndarray:
    white = rng.standard_normal(length).astype(np.float32)
    spec = np.fft.rfft(white)
    freqs = np.fft.rfftfreq(length, d=1.0 / SR)
    if profile == "pink":
        weight = 1.0 / np.sqrt(np.maximum(freqs, 20.0))
    elif profile == "road":
        weight = np.exp(-freqs / 320.0) + 0.08 * np.exp(-((freqs - 170.0) / 35.0) ** 2)
    elif profile == "babble":
        # Vocal formant band + syllabic amplitude modulation
        weight = np.exp(-((freqs - 900.0) / 1100.0) ** 2)
        base = np.fft.irfft(spec * weight, n=length).astype(np.float32)
        t = np.arange(length, dtype=np.float32) / float(SR)
        env = 0.5 + 0.5 * np.sin(2 * np.pi * (3.2 + 2.5 * float(rng.random())) * t + float(rng.random()) * 6.28)
        return (base * env).astype(np.float32)
    else:  # hvac
        weight = np.exp(-freqs / 600.0) + 0.15
    return np.fft.irfft(spec * weight, n=length).astype(np.float32)


def mix_snr(speech: np.ndarray, noise: np.ndarray, snr_db: float) -> np.ndarray:
    s_pow = float(np.mean(np.square(speech, dtype=np.float64)) + 1e-12)
    n_pow = float(np.mean(np.square(noise, dtype=np.float64)) + 1e-12)
    scale = math.sqrt(s_pow / (n_pow * (10.0 ** (snr_db / 10.0))))
    return np.clip(speech + noise * scale, -1.0, 1.0).astype(np.float32)


def random_active_crop(x: np.ndarray, crop_samples: int, rng: np.random.Generator) -> np.ndarray:
    """Crop a segment biased toward active speech frames (avoiding dead silence crops)."""
    n = len(x)
    if n <= crop_samples:
        out = np.zeros(crop_samples, dtype=np.float32)
        out[:n] = x
        return out
    # Sample 4 candidate windows and pick one with above-median energy (80% of the time)
    starts = rng.integers(0, n - crop_samples + 1, size=4)
    if float(rng.random()) < 0.85:
        energies = [float(np.mean(x[s : s + crop_samples] ** 2)) for s in starts]
        best = int(starts[int(np.argmax(energies))])
        return x[best : best + crop_samples].copy()
    s0 = int(starts[0])
    return x[s0 : s0 + crop_samples].copy()


def augment_utterance_for_duration(x: np.ndarray, dur_sec: float, rng: np.random.Generator) -> np.ndarray:
    """Fixed-duration domain augmentation (zero padding needed in batch)."""
    y = random_active_crop(x, int(SR * dur_sec), rng)

    # 20% clean anchor branch so clean short/medium accuracy never regresses
    if float(rng.random()) < 0.20:
        return scale_to_dbfs(y, float(rng.uniform(-18.0, -10.0)))

    # 80% degraded branch targeting BEL-379 vol-58 PiP, quiet pickup (-32 dBFS), and 5 dB noise
    if float(rng.random()) < 0.65:
        y = apply_room_reverb(y, rng, rt60=float(rng.uniform(0.15, 0.55)))
    if float(rng.random()) < 0.55:
        y = apply_speaker_bandpass(y, low_hz=float(rng.uniform(180, 320)), high_hz=float(rng.uniform(5200, 7200)))
    if float(rng.random()) < 0.75:
        prof = str(rng.choice(["pink", "babble", "road", "hvac"]))
        snr = float(rng.uniform(2.0, 20.0))
        y = mix_snr(y, synth_noise(len(y), rng, prof), snr)

    p_vol = float(rng.random())
    if p_vol < 0.40:
        target_db = float(rng.uniform(-34.0, -24.0))  # quiet / distant pickup
    elif p_vol < 0.80:
        target_db = float(rng.uniform(-24.0, -15.0))  # vol 58 PiP range
    else:
        target_db = float(rng.uniform(-15.0, -9.0))   # normal mic
    return scale_to_dbfs(y, target_db)


def augment_utterance(x: np.ndarray, rng: np.random.Generator) -> np.ndarray:
    """Stochastic domain augmentation for training ECAPA-TDNN on BEL-379 / M3 target regimes."""
    dur_sec = float(rng.choice([0.5, 0.75, 1.0, 1.5, 2.0, 3.0, 4.0], p=[0.20, 0.15, 0.22, 0.13, 0.15, 0.08, 0.07]))
    return augment_utterance_for_duration(x, dur_sec, rng)
