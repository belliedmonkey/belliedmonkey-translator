#!/usr/bin/env python3
"""Length-preserving acoustic degradation & clean-spliced code-switching for BEL-413 SenseVoice-Small.

Key property for SenseVoice SAN-M + CTC cross-view distillation:
  - Every degradation in `degrade_for_speakerphone()` is STRICTLY length-preserving (`len(out) == len(x)`),
    so the frozen clean teacher `P_teacher(x_clean)` and the student `P_student(x_deg)` share 100%
    identical LFR frame timestamps for frame-by-frame CTC KL knowledge distillation!
  - Simulates the exact physical iPhone / Mac degradation regimes observed in BEL-379:
      * vol 58 speakerphone playback (~ -18 dBFS, RT60 0.35-0.45s, phone speaker bandpass, 12-16 dB SNR)
      * vol 38 quiet playback (~ -34 dBFS, RT60 0.40-0.55s, bandpass, 6-14 dB SNR — where fixed global
        CMVN in sherpa-onnx SenseVoice shifts input log-mel bins by -1.5..-2.5 std!)
      * 5 dB / 10 dB babble, road, HVAC, and pink noise
  - Also builds 100% commercially-clean synthetic ZH+EN code-switching utterances by splicing real
    Apache-2.0 / CC-BY-4.0 / CC0-1.0 Mandarin and English clips BEFORE applying shared room/noise/gain.
"""

from __future__ import annotations

import math
import numpy as np

SR = 16000


def rms_dbfs(x: np.ndarray) -> float:
    rms = float(np.sqrt(np.mean(np.square(x, dtype=np.float64)) + 1e-12))
    return 20.0 * math.log10(max(rms, 1e-10))


def active_rms_dbfs(x: np.ndarray) -> float:
    """RMS over frames above -45 dBFS so leading/trailing pauses don't skew speech level."""
    frame = 320  # 20 ms
    n = len(x) // frame
    if n < 2:
        return rms_dbfs(x)
    blocks = x[: n * frame].reshape(n, frame)
    pows = np.mean(blocks.astype(np.float64) ** 2, axis=1)
    thresh = max(float(np.max(pows)) * 0.01, 1e-9)
    active = pows[pows >= thresh]
    if len(active) == 0:
        return rms_dbfs(x)
    return 10.0 * math.log10(float(np.mean(active)) + 1e-12)


def scale_to_dbfs(x: np.ndarray, target_dbfs: float, use_active: bool = True) -> np.ndarray:
    cur = active_rms_dbfs(x) if use_active else rms_dbfs(x)
    gain = 10.0 ** ((target_dbfs - cur) / 20.0)
    return np.clip(x * gain, -1.0, 1.0).astype(np.float32)


def apply_room_reverb(x: np.ndarray, rng: np.random.Generator, rt60: float) -> np.ndarray:
    """Length-preserving FFT convolution with synthetic early reflections + diffuse tail."""
    ir_len = max(64, int(SR * min(rt60 * 0.8, 0.5)))
    t = np.arange(ir_len, dtype=np.float32) / float(SR)
    decay = np.exp(-6.9078 * t / max(rt60, 0.05))
    ir = rng.standard_normal(ir_len).astype(np.float32) * decay * 0.12
    ir[0] = 1.0
    for ms, amp in [(14, 0.28), (29, 0.20), (47, 0.14), (71, 0.09)]:
        idx = int(SR * ms / 1000.0)
        if idx < ir_len:
            ir[idx] += amp * (0.7 + 0.6 * float(rng.random()))
    ir /= np.sqrt(np.sum(ir ** 2) + 1e-12)
    n_fft = 1 << (len(x) + ir_len - 1).bit_length()
    y = np.fft.irfft(np.fft.rfft(x, n_fft) * np.fft.rfft(ir, n_fft), n_fft)[: len(x)]
    return y.astype(np.float32)


def apply_speaker_bandpass(x: np.ndarray, low_hz: float = 220.0, high_hz: float = 6400.0) -> np.ndarray:
    n = len(x)
    if n < 32:
        return x
    spec = np.fft.rfft(x)
    freqs = np.fft.rfftfreq(n, d=1.0 / SR)
    mask = np.ones_like(freqs, dtype=np.float32)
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
        weight = np.exp(-((freqs - 900.0) / 1100.0) ** 2)
        base = np.fft.irfft(spec * weight, n=length).astype(np.float32)
        t = np.arange(length, dtype=np.float32) / float(SR)
        env = 0.5 + 0.5 * np.sin(
            2 * np.pi * (3.2 + 2.5 * float(rng.random())) * t + float(rng.random()) * 6.28
        )
        return (base * env).astype(np.float32)
    elif profile == "music":
        t = np.arange(length, dtype=np.float32) / float(SR)
        pad = np.zeros(length, dtype=np.float32)
        for f0 in (261.63, 329.63, 392.0, 440.0):
            pad += 0.25 * np.sin(2 * np.pi * f0 * t + float(rng.random()) * 6.28)
        pulse = 0.7 + 0.3 * np.sin(2 * np.pi * (110.0 / 60.0) * t)
        return (pad * pulse + 0.05 * white).astype(np.float32)
    else:  # hvac
        weight = np.exp(-freqs / 600.0) + 0.15
    return np.fft.irfft(spec * weight, n=length).astype(np.float32)


def mix_snr(speech: np.ndarray, noise: np.ndarray, snr_db: float) -> np.ndarray:
    s_db = active_rms_dbfs(speech)
    s_pow = 10.0 ** (s_db / 10.0)
    n_pow = float(np.mean(np.square(noise, dtype=np.float64)) + 1e-12)
    scale = math.sqrt(s_pow / (n_pow * (10.0 ** (snr_db / 10.0))))
    return np.clip(speech + noise * scale, -1.0, 1.0).astype(np.float32)


def normalize_clean_anchor(x: np.ndarray, rng: np.random.Generator) -> np.ndarray:
    """Clean teacher view normalized to nominal studio level (-16..-12 dBFS)."""
    return scale_to_dbfs(x, float(rng.uniform(-16.0, -12.0)), use_active=True)


def degrade_for_speakerphone(x_clean: np.ndarray, rng: np.random.Generator) -> np.ndarray:
    """Length-preserving low-volume compound speakerphone / noisy room twin of x_clean.

    Informed by our 8-factor macOS SherpaOnnxC ablation: pure gain scaling has ~0pp effect,
    while the COMPOUND distortion (Room RIR x Speaker Bandpass x Low SNR 2-15 dB) causes
    +11pp..+29pp WER/CER blow-up. Therefore 65% of training clips receive ALL THREE together!
    """
    p = float(rng.random())
    # 15% clean / near-clean anchor so clean CER/WER never regresses
    if p < 0.15:
        return scale_to_dbfs(x_clean, float(rng.uniform(-18.0, -10.0)), use_active=True)

    y = x_clean.copy()
    if p < 0.80:
        # 65% FULL COMPOUND SPEAKERPHONE (reverb + phone speaker bandpass + room/babble/HVAC noise)
        y = apply_room_reverb(y, rng, rt60=float(rng.uniform(0.20, 0.58)))
        y = apply_speaker_bandpass(
            y,
            low_hz=float(rng.uniform(180.0, 340.0)),
            high_hz=float(rng.uniform(4600.0, 6800.0)),
        )
        prof = str(rng.choice(["hvac", "pink", "babble", "road", "music"], p=[0.32, 0.24, 0.24, 0.10, 0.10]))
        snr = float(rng.uniform(2.0, 15.0))
        y = mix_snr(y, synth_noise(len(y), rng, prof), snr)
        target_db = float(rng.uniform(-38.0, -16.0))
    else:
        # 20% harsh low-SNR noise + optional reverb (targeting noise5db_babble & loud cafe)
        if float(rng.random()) < 0.55:
            y = apply_room_reverb(y, rng, rt60=float(rng.uniform(0.15, 0.45)))
        prof = str(rng.choice(["babble", "hvac", "pink", "road", "music"], p=[0.40, 0.20, 0.15, 0.15, 0.10]))
        snr = float(rng.uniform(0.0, 12.0))
        y = mix_snr(y, synth_noise(len(y), rng, prof), snr)
        target_db = float(rng.uniform(-34.0, -14.0))
    return scale_to_dbfs(y, target_db, use_active=True)


def make_eval_regime_audio(x: np.ndarray, regime: str, seed: int) -> np.ndarray:
    """Deterministic full-utterance evaluation regimes matching BEL-379 & BM-Bench M3."""
    rng = np.random.default_rng(seed)
    if regime == "clean":
        return scale_to_dbfs(x, -15.0, use_active=True)
    if regime == "vol58_pip":
        y = apply_room_reverb(x, rng, rt60=0.40)
        y = apply_speaker_bandpass(y, 240.0, 6200.0)
        y = mix_snr(y, synth_noise(len(y), rng, "hvac"), 14.0)
        return scale_to_dbfs(y, -19.0, use_active=True)
    if regime == "vol38_quiet":
        y = apply_room_reverb(x, rng, rt60=0.45)
        y = apply_speaker_bandpass(y, 260.0, 5800.0)
        y = mix_snr(y, synth_noise(len(y), rng, "hvac"), 10.0)
        return scale_to_dbfs(y, -34.0, use_active=True)
    if regime == "noise5db_babble":
        y = apply_room_reverb(x, rng, rt60=0.30)
        y = mix_snr(y, synth_noise(len(y), rng, "babble"), 5.0)
        return scale_to_dbfs(y, -20.0, use_active=True)
    raise ValueError(f"Unknown eval regime: {regime}")


def splice_zh_en_code_switch(
    zh_wav: np.ndarray,
    zh_text: str,
    en_wav: np.ndarray,
    en_text: str,
    rng: np.random.Generator,
    max_sec: float = 12.0,
) -> tuple[np.ndarray, str] | None:
    """Create a 100% commercially-clean ZH+EN utterance by splicing real human clips."""
    # Trim very long clips safely so total fits max_sec
    if (len(zh_wav) + len(en_wav)) / SR > max_sec:
        return None
    w1 = scale_to_dbfs(zh_wav, -15.0, use_active=True)
    w2 = scale_to_dbfs(en_wav, -15.0, use_active=True)

    # Short 10ms fade edges to avoid clicks
    fade = min(160, len(w1) // 4, len(w2) // 4)
    if fade > 8:
        ramp = np.linspace(0.0, 1.0, fade, dtype=np.float32)
        w1 = w1.copy()
        w2 = w2.copy()
        w1[-fade:] *= ramp[::-1]
        w2[:fade] *= ramp

    gap = np.zeros(int(SR * float(rng.uniform(0.06, 0.18))), dtype=np.float32)
    if float(rng.random()) < 0.55:
        wav = np.concatenate([w1, gap, w2])
        txt = f"{zh_text.strip()} {en_text.strip()}"
    else:
        wav = np.concatenate([w2, gap, w1])
        txt = f"{en_text.strip()} {zh_text.strip()}"
    return wav.astype(np.float32), txt
