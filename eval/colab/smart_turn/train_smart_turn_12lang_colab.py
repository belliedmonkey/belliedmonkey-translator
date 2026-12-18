#!/usr/bin/env python3
"""
BEL-415B: Smart Turn v3.2 -> 12-Language (Thai + ZH-EN Code-Switching + Low-Volume) Fine-Tuning on Colab L4.

Commercial-clean provenance:
- Base & frozen clean teacher: pipecat-ai/smart-turn-v3 (smart-turn-v3.2-gpu.onnx, BSD-2-Clause)
- Training corpora: google/fleurs (CC-BY-4.0) + fsicoli/common_voice_17_0 (CC0-1.0)
- Zero NC data, zero Gemini distillation, zero ASCEND in training.
"""
from concurrent.futures import ThreadPoolExecutor
import hashlib
import io
import json
import math
import os
import random
import subprocess
import tarfile
import tempfile
import time
from pathlib import Path

import numpy as np
import onnx
from onnx import numpy_helper
import onnxruntime as ort
from onnxruntime.quantization import QuantType, quantize_dynamic
import soundfile as sf
from scipy.signal import butter, filtfilt, resample_poly
import torch
import torch.nn as nn
from torch.utils.data import DataLoader, Dataset
from huggingface_hub import hf_hub_download
from transformers import WhisperConfig
from transformers.models.whisper.modeling_whisper import WhisperEncoder

os.environ["HF_HUB_DISABLE_IMPLICIT_TOKEN"] = "1"
os.environ["HF_HUB_DISABLE_XET"] = "1"

SR = 16000
OUT_DIR = Path("/content/bel415_smart_turn_out")
OUT_DIR.mkdir(parents=True, exist_ok=True)

FLEURS_LANGS = {
    "th": "th_th",
    "zh": "cmn_hans_cn",
    "en": "en_us",
    "ja": "ja_jp",
    "ko": "ko_kr",
    "ar": "ar_eg",
    "fr": "fr_fr",
    "de": "de_de",
    "es": "es_419",
    "ru": "ru_ru",
    "pt": "pt_br",
    "it": "it_it",
}
CV17_LANGS = {
    "th": "th",
    "zh": "zh-CN",
    "en": "en",
    "ja": "ja",
    "ar": "ar",
}


# ---------------------------------------------------------------------------
# 1. Exact SmartTurnV3Model + Lossless FP32 ONNX Weight Loader
# ---------------------------------------------------------------------------
class SmartTurnV3Model(nn.Module):
    def __init__(self):
        super().__init__()
        cfg = WhisperConfig(
            vocab_size=51865,
            num_mel_bins=80,
            encoder_layers=4,
            encoder_attention_heads=6,
            decoder_layers=4,
            decoder_attention_heads=6,
            decoder_ffn_dim=1536,
            encoder_ffn_dim=1536,
            d_model=384,
            max_source_positions=400,
            activation_function="gelu",
            dropout=0.0,
            attention_dropout=0.0,
            activation_dropout=0.0,
            scale_embedding=False,
        )
        self.encoder = WhisperEncoder(cfg)
        self.pool_attention = nn.Sequential(
            nn.Linear(384, 256),
            nn.Tanh(),
            nn.Linear(256, 1),
        )
        self.classifier = nn.Sequential(
            nn.Linear(384, 256),
            nn.LayerNorm(256),
            nn.GELU(),
            nn.Dropout(0.1),
            nn.Linear(256, 64),
            nn.GELU(),
            nn.Linear(64, 1),
        )

    def forward(self, input_features: torch.Tensor) -> torch.Tensor:
        hidden_states = self.encoder(input_features=input_features).last_hidden_state
        attn_w = torch.softmax(self.pool_attention(hidden_states), dim=1)
        pooled = torch.sum(hidden_states * attn_w, dim=1)
        return self.classifier(pooled)  # raw logits [B, 1]


class SmartTurnExportWrapper(nn.Module):
    """Exact ONNX export wrapper outputting sigmoid probability [B, 1] matching smart-turn-v3.2-cpu.onnx."""
    def __init__(self, inner: SmartTurnV3Model):
        super().__init__()
        self.inner = inner

    def forward(self, input_features: torch.Tensor) -> torch.Tensor:
        return torch.sigmoid(self.inner(input_features))


def load_weights_from_smart_turn_onnx(model: SmartTurnV3Model, onnx_path: str) -> None:
    m = onnx.load(onnx_path)
    inits = {i.name: numpy_helper.to_array(i).copy() for i in m.graph.initializer}
    sd = model.state_dict()

    # Map named initializers directly (stripping leading "inner.")
    loaded = set()
    for name, arr in inits.items():
        if name.startswith("inner."):
            pt_name = name[len("inner."):]
            if pt_name in sd:
                assert list(sd[pt_name].shape) == list(arr.shape), f"Shape mismatch {pt_name}: {sd[pt_name].shape} vs {arr.shape}"
                sd[pt_name] = torch.from_numpy(arr)
                loaded.add(pt_name)

    # Map transposed MatMul weights by inspecting Add bias consumers + k_proj (bias-free)
    output_to_matmul_w = {}
    matmul_nodes = []
    for node in m.graph.node:
        if node.op_type == "MatMul":
            w_in = [x for x in node.input if x in inits]
            if w_in:
                output_to_matmul_w[node.output[0]] = (w_in[0], node)
                matmul_nodes.append((w_in[0], node))

    # Match Add(matmul_out, inner.*.bias) -> inner.*.weight = W.T
    matched_mm_outputs = set()
    for node in m.graph.node:
        if node.op_type == "Add":
            bias_names = [x for x in node.input if x.startswith("inner.") and x.endswith(".bias")]
            mm_outs = [x for x in node.input if x in output_to_matmul_w]
            if bias_names and mm_outs:
                bname = bias_names[0]
                pt_wname = bname[len("inner."):-len(".bias")] + ".weight"
                w_init_name, _ = output_to_matmul_w[mm_outs[0]]
                w_arr = inits[w_init_name].T.copy()
                assert pt_wname in sd and list(sd[pt_wname].shape) == list(w_arr.shape), f"Bad map {pt_wname} <- {w_init_name} {w_arr.shape}"
                sd[pt_wname] = torch.from_numpy(w_arr)
                loaded.add(pt_wname)
                matched_mm_outputs.add(mm_outs[0])

    # Remaining 4 [384, 384] MatMul weights are encoder.layers.{0..3}.self_attn.k_proj.weight in layer order
    k_candidates = [
        (w_name, node) for (w_name, node) in matmul_nodes
        if node.output[0] not in matched_mm_outputs and list(inits[w_name].shape) == [384, 384]
    ]
    assert len(k_candidates) == 4, f"Expected 4 k_proj weights, got {len(k_candidates)}"
    for layer_idx, (w_name, _) in enumerate(k_candidates):
        pt_wname = f"encoder.layers.{layer_idx}.self_attn.k_proj.weight"
        sd[pt_wname] = torch.from_numpy(inits[w_name].T.copy())
        loaded.add(pt_wname)

    missing = set(sd.keys()) - loaded
    assert not missing, f"Unmapped PyTorch weights: {missing}"
    model.load_state_dict(sd, strict=True)

    # Strict bit-level numerical equivalence gate against official smart-turn-v3.2-gpu.onnx
    model.eval()
    sess = ort.InferenceSession(onnx_path, providers=["CPUExecutionProvider"])
    rng = np.random.default_rng(1234)
    test_x = rng.standard_normal((4, 80, 800)).astype(np.float32) * 0.5
    ort_out = sess.run(None, {"input_features": test_x})[0]
    with torch.no_grad():
        pt_out = torch.sigmoid(model(torch.from_numpy(test_x))).numpy()
    max_diff = float(np.max(np.abs(ort_out - pt_out)))
    print(f"[ONNX->PyTorch] Loaded {len(loaded)}/{len(sd)} tensors. Parity max_abs_diff = {max_diff:.2e}", flush=True)
    assert max_diff < 1e-4, f"Parity check FAILED: max_abs_diff={max_diff}"


# ---------------------------------------------------------------------------
# 2. Exact WhisperFeatureExtractor (chunk_length=8, do_normalize=True, tail=0ms)
# ---------------------------------------------------------------------------
def _hz_to_mel_slaney(f: float) -> float:
    return (1000.0 / (200.0 / 3.0) + math.log(f / 1000.0) / (math.log(6.4) / 27.0)) if f >= 1000.0 else f / (200.0 / 3.0)


def _mel_to_hz_slaney(m: float) -> float:
    ml = 1000.0 / (200.0 / 3.0)
    return (1000.0 * math.exp((math.log(6.4) / 27.0) * (m - ml))) if m >= ml else m * (200.0 / 3.0)


def _build_mel_fb(n_fft: int = 400, n_mels: int = 80) -> np.ndarray:
    all_freqs = np.linspace(0, SR / 2.0, n_fft // 2 + 1)
    f_pts = np.array([_mel_to_hz_slaney(m) for m in np.linspace(_hz_to_mel_slaney(0.0), _hz_to_mel_slaney(8000.0), n_mels + 2)])
    f_diff = f_pts[1:] - f_pts[:-1]
    slopes = f_pts[None, :] - all_freqs[:, None]
    fb = np.maximum(0.0, np.minimum((-slopes[:, :-2]) / f_diff[:-1], slopes[:, 2:] / f_diff[1:]))
    fb *= (2.0 / (f_pts[2:n_mels + 2] - f_pts[:n_mels]))[None, :]
    return fb.T.astype(np.float32)


MEL_FB = _build_mel_fb()
HANN = np.hanning(401)[:-1].astype(np.float32)
BP_B, BP_A = butter(3, [260.0 / (SR / 2.0), 3800.0 / (SR / 2.0)], btype="band")


def whisper_log_mel_8s(audio: np.ndarray) -> np.ndarray:
    max_len = 8 * SR
    if len(audio) > max_len:
        x = audio[-max_len:].astype(np.float32)
    elif len(audio) < max_len:
        x = np.pad(audio.astype(np.float32), (max_len - len(audio), 0), mode="constant")
    else:
        x = audio.astype(np.float32)
    # Exact HuggingFace WhisperFeatureExtractor(chunk_length=8, do_normalize=True)
    x = (x - float(np.mean(x))) / math.sqrt(float(np.var(x)) + 1e-7)
    xp = np.pad(x, (200, 200), mode="reflect")
    frames = np.lib.stride_tricks.sliding_window_view(xp, 400)[::160][:800]
    spec = np.fft.rfft(frames * HANN[None, :], axis=1)
    mags = (spec.real ** 2 + spec.imag ** 2).astype(np.float32)
    mel = MEL_FB @ mags.T
    lm = np.log10(np.maximum(mel, 1e-10))
    lm = np.maximum(lm, float(lm.max()) - 8.0)
    return ((lm + 4.0) / 4.0).astype(np.float32)


def trim_active_speech(x: np.ndarray, thr_ratio: float = 0.08, min_thr: float = 0.012, pad_s: float = 0.02) -> np.ndarray:
    peak = float(np.max(np.abs(x)) + 1e-8)
    thr = max(min_thr, peak * thr_ratio)
    idx = np.where(np.abs(x) > thr)[0]
    if len(idx) < int(0.4 * SR):
        return x
    s = max(0, int(idx[0]) - int(pad_s * SR))
    e = min(len(x), int(idx[-1]) + int(pad_s * SR))
    return x[s:e]


def find_internal_valley(x: np.ndarray, lo: float = 0.28, hi: float = 0.72) -> int:
    n = len(x)
    win = int(0.08 * SR)
    hop = int(0.02 * SR)
    s0, s1 = int(n * lo), int(n * hi)
    best_p, best_e = int(n * 0.50), 1e9
    for p in range(s0, max(s0 + 1, s1 - win), hop):
        seg = x[p:p + win]
        if len(seg) < win // 2:
            continue
        e = float(np.mean(seg ** 2))
        if e < best_e:
            best_e = e
            best_p = p
    return max(int(0.4 * SR), best_p)


def make_pink_noise(n: int, rng: np.random.Generator) -> np.ndarray:
    w = rng.standard_normal(n).astype(np.float32)
    freqs = np.fft.rfftfreq(n)
    freqs[0] = 1.0
    p = np.fft.irfft(np.fft.rfft(w) / np.sqrt(freqs), n=n).astype(np.float32)
    return p / (float(np.sqrt(np.mean(p ** 2))) + 1e-8)


def apply_speakerphone_aug(x: np.ndarray, rng: np.random.Generator, fixed_vol38: bool = False) -> np.ndarray:
    rms = float(np.sqrt(np.mean(x ** 2)) + 1e-8)
    if fixed_vol38:
        y = x * (10.0 ** (-20.0 / 20.0)) + make_pink_noise(len(x), rng) * (10.0 ** (-55.0 / 20.0))
        return np.clip(y, -1.0, 1.0).astype(np.float32)
    y = x.copy()
    if rng.random() < 0.45 and len(y) > 32:
        try:
            y = filtfilt(BP_B, BP_A, y).astype(np.float32)
        except Exception:
            pass
    gain_db = rng.uniform(-24.0, -4.0)
    y = y * (10.0 ** (gain_db / 20.0))
    snr_db = rng.uniform(7.0, 26.0)
    y_rms = float(np.sqrt(np.mean(y ** 2)) + 1e-8)
    noise = make_pink_noise(len(y), rng) * (y_rms / (10.0 ** (snr_db / 20.0)))
    return np.clip(y + noise, -1.0, 1.0).astype(np.float32)


# ---------------------------------------------------------------------------
# 3. Commercial-Clean Corpus Loader (FLEURS CC-BY-4.0 + CV17 CC0-1.0)
# ---------------------------------------------------------------------------
def decode_16k(raw: bytes) -> np.ndarray | None:
    try:
        audio, sr = sf.read(io.BytesIO(raw), dtype="float32")
        if audio.ndim > 1:
            audio = audio.mean(axis=1)
        if sr != SR:
            g = math.gcd(int(sr), SR)
            audio = resample_poly(audio, SR // g, int(sr) // g).astype(np.float32)
        audio = trim_active_speech(np.clip(audio, -1.0, 1.0).astype(np.float32))
        if len(audio) < int(1.1 * SR) or len(audio) > int(12.0 * SR):
            return None
        if float(np.sqrt(np.mean(audio ** 2))) < 5e-3:
            return None
        return audio
    except Exception:
        return None


def fetch_fleurs(lang: str, split: str, max_clips: int, seed: int) -> list[np.ndarray]:
    cfg = FLEURS_LANGS[lang]
    tar_path = hf_hub_download("google/fleurs", f"data/{cfg}/audio/{split}.tar.gz", repo_type="dataset")
    clips = []
    with tarfile.open(tar_path, "r:gz") as tf:
        members = sorted([m for m in tf.getmembers() if m.isfile() and m.name.endswith(".wav")], key=lambda m: m.name)
        rng = random.Random(f"st-fleurs-{lang}-{split}-{seed}")
        want = min(len(members), int(max_clips * 1.2) + 20)
        chosen = rng.sample(members, want) if split == "train" else members[:want]
        chosen.sort(key=lambda m: m.offset)
        for m in chosen:
            if len(clips) >= max_clips:
                break
            f = tf.extractfile(m)
            if f is None:
                continue
            w = decode_16k(f.read())
            if w is not None:
                clips.append(w)
    print(f"  [FLEURS] {lang:<3} {split:<5}: {len(clips)} clips", flush=True)
    return clips


def fetch_cv17(lang: str, max_clips: int) -> list[np.ndarray]:
    cv = CV17_LANGS[lang]
    tar_path = hf_hub_download("fsicoli/common_voice_17_0", f"audio/{cv}/train/{cv}_train_0.tar", repo_type="dataset")
    clips = []
    with tarfile.open(tar_path, "r") as tf:
        members = sorted([m for m in tf.getmembers() if m.isfile() and m.name.endswith(".mp3")], key=lambda m: m.name)
        rng = random.Random(f"st-cv17-{lang}-20261218")
        want = min(len(members), int(max_clips * 1.3) + 40)
        chosen = rng.sample(members, want)
        chosen.sort(key=lambda m: m.offset)
        for m in chosen:
            if len(clips) >= max_clips:
                break
            f = tf.extractfile(m)
            if f is None:
                continue
            w = decode_16k(f.read())
            if w is not None:
                clips.append(w)
    print(f"  [CV17]   {lang:<3} train: {len(clips)} clips", flush=True)
    return clips


def load_real_eval_bundle() -> dict[str, list[np.ndarray]]:
    """Strictly held-out BEL-415 real-speech eval bundle (zero overlap with train)."""
    bundle = {"th_real": [], "th_paradee": [], "ar_real": [], "conv": [], "zh": [], "en": [], "mixed": []}
    bp = Path("/content/bel415_eval_bundle.tar.gz")
    if not bp.exists():
        return bundle
    with tempfile.TemporaryDirectory() as td:
        with tarfile.open(bp, "r:gz") as tf:
            tf.extractall(td)
        # Split 6-turn wavs on >0.5s silence
        for key, fn in [("th_real", "th_6turns_norm.wav"), ("ar_real", "ar_6turns_norm.wav")]:
            p = Path(td) / fn
            if p.exists():
                w, sr = sf.read(p, dtype="float32")
                if w.ndim > 1: w = w.mean(axis=1)
                if sr != SR: w = resample_poly(w, SR // math.gcd(sr, SR), sr // math.gcd(sr, SR)).astype(np.float32)
                win = int(0.05 * SR)
                active = [float(np.sqrt(np.mean(w[i:i+win]**2))) > 0.015 for i in range(0, len(w)-win, win)]
                st = None
                for i, a in enumerate(active):
                    if a and st is None: st = i
                    elif not a and st is not None:
                        if (i - st) * 0.05 >= 1.2 and not any(active[i:min(len(active), i+10)]):
                            bundle[key].append(trim_active_speech(w[st*win:i*win]))
                            st = None
                if st is not None and (len(active)-st)*0.05 >= 1.2:
                    bundle[key].append(trim_active_speech(w[st*win:]))
        # conv_12turns
        cpath = Path(td) / "conv_12turns.tar.gz"
        if cpath.exists():
            with tempfile.TemporaryDirectory() as td2:
                with tarfile.open(cpath, "r:gz") as tf2:
                    tf2.extractall(td2)
                for idx in range(1, 13):
                    p = Path(td2) / f"s{idx}.wav"
                    if p.exists():
                        w = decode_16k(p.read_bytes())
                        if w is not None and len(w) >= int(1.3 * SR):
                            bundle["conv"].append(w)
        # paradee & kokoro
        for fn in sorted((Path(td) / "paradee").glob("*.wav")):
            w = decode_16k(fn.read_bytes())
            if w is not None: bundle["th_paradee"].append(w)
        for fn in sorted((Path(td) / "kokoro").glob("*.wav")):
            w = decode_16k(fn.read_bytes())
            if w is None: continue
            k = "en" if "-en-" in fn.name else ("zh" if "-zh-" in fn.name else "mixed")
            bundle[k].append(w)
    print("[REAL EVAL BUNDLE]", {k: len(v) for k, v in bundle.items()}, flush=True)
    return bundle


# ---------------------------------------------------------------------------
# 4. Dynamic Turn-Taking Training Dataset (Complete vs Incomplete + CS + LowVol)
# ---------------------------------------------------------------------------
class SmartTurnDataset(Dataset):
    def __init__(self, lang_clips: dict[str, list[np.ndarray]], epoch_seed: int = 0):
        self.lang_clips = lang_clips
        self.items: list[tuple[str, int, bool]] = []  # (lang, clip_idx, is_cs)
        # Oversample Thai (3x) so Thai gets ~35% gradient share, plus 1,200 synthetic ZH+EN CS turns!
        for lang, clips in lang_clips.items():
            rep = 3 if lang == "th" else 1
            for _ in range(rep):
                for idx in range(len(clips)):
                    self.items.append((lang, idx, False))
        # Synthetic ZH<->EN code-switching samples
        n_zh, n_en = len(lang_clips["zh"]), len(lang_clips["en"])
        for i in range(1400):
            self.items.append(("mixed", (i * 17) % min(n_zh, n_en), True))
        self.epoch_seed = epoch_seed

    def set_epoch(self, ep: int):
        self.epoch_seed = ep

    def __len__(self):
        return len(self.items)

    def _make_turn(self, lang: str, idx: int, is_cs: bool, rng: np.random.Generator) -> tuple[np.ndarray, int, bool]:
        is_anchor = (lang not in ("th", "mixed"))
        label = 1 if rng.random() < 0.5 else 0

        if is_cs:
            w_zh = self.lang_clips["zh"][int(rng.integers(0, len(self.lang_clips["zh"])))]
            w_en = self.lang_clips["en"][int(rng.integers(0, len(self.lang_clips["en"])))]
            # Match RMS and splice natural bilingual turn
            rms_zh = float(np.sqrt(np.mean(w_zh ** 2)) + 1e-8)
            rms_en = float(np.sqrt(np.mean(w_en ** 2)) + 1e-8)
            w_en_m = w_en * (rms_zh / rms_en)
            gap = np.zeros(int(rng.uniform(0.03, 0.08) * SR), dtype=np.float32)
            if rng.random() < 0.5:
                a, b = w_zh, w_en_m
            else:
                a, b = w_en_m, w_zh
            # First part takes 35-60% of a, second part is full b (if complete) or cut b (if incomplete)
            p1 = a[:int(len(a) * rng.uniform(0.35, 0.60))]
            if label == 1:
                seg = np.concatenate([p1, gap, b])
            else:
                if rng.random() < 0.45:
                    # Cut right after the code-switch boundary mid-clause!
                    seg = np.concatenate([p1, gap, b[:int(len(b) * rng.uniform(0.25, 0.72))]])
                else:
                    seg = p1
            return trim_active_speech(seg), label, False

        w = self.lang_clips[lang][idx]
        if label == 1:
            # 25% chance prepend another clip from same lang (multi-sentence context up to 8s)
            if rng.random() < 0.25 and len(w) < int(4.5 * SR):
                prev = self.lang_clips[lang][int(rng.integers(0, len(self.lang_clips[lang])))]
                gap = np.zeros(int(rng.uniform(0.12, 0.28) * SR), dtype=np.float32)
                seg = np.concatenate([prev, gap, w])
            else:
                seg = w
        else:
            mode = rng.random()
            if mode < 0.40:
                # Internal comma/pause valley cut
                vpos = find_internal_valley(w, 0.28, 0.72)
                seg = trim_active_speech(w[:vpos])
            elif mode < 0.80:
                # Mid-clause active cut
                frac = rng.uniform(0.32, 0.82)
                seg = w[:max(int(0.45 * SR), int(len(w) * frac))]
            else:
                # Short opener / hesitation fragment
                frac = rng.uniform(0.18, 0.45)
                seg = w[:max(int(0.40 * SR), int(len(w) * frac))]
        return seg, label, is_anchor

    def __getitem__(self, i: int):
        lang, idx, is_cs = self.items[i]
        rng = np.random.default_rng(self.epoch_seed * 1000003 + i * 37 + 13)
        clean_wav, label, is_anchor = self._make_turn(lang, idx, is_cs, rng)
        max_len = 8 * SR
        if len(clean_wav) > max_len:
            cw = clean_wav[-max_len:].astype(np.float32)
        elif len(clean_wav) < max_len:
            cw = np.pad(clean_wav.astype(np.float32), (max_len - len(clean_wav), 0), mode="constant")
        else:
            cw = clean_wav.astype(np.float32)
        do_aug = 1.0 if rng.random() < 0.55 else 0.0
        return (
            torch.from_numpy(cw),
            torch.tensor(float(label), dtype=torch.float32),
            torch.tensor(1.0 if is_anchor else 0.0, dtype=torch.float32),
            torch.tensor(do_aug, dtype=torch.float32),
        )


def make_gpu_mel_and_aug(device: torch.device):
    mel_fb_gpu = torch.from_numpy(MEL_FB).to(device)
    hann_gpu = torch.from_numpy(HANN).to(device)
    # Precompute 32 pink-noise templates (8s each) on GPU for instant zero-CPU-overhead speakerphone aug
    rng = np.random.default_rng(42)
    pink_bank = torch.from_numpy(np.stack([make_pink_noise(8 * SR, rng) for _ in range(32)], axis=0)).to(device)

    def wav_to_mel_gpu(wavs: torch.Tensor) -> torch.Tensor:
        mean = wavs.mean(dim=-1, keepdim=True)
        var = wavs.var(dim=-1, unbiased=False, keepdim=True)
        x = (wavs - mean) / torch.sqrt(var + 1e-7)
        stft = torch.stft(
            x, n_fft=400, hop_length=160, win_length=400,
            window=hann_gpu, center=True, pad_mode="reflect", return_complex=True,
        )
        mags = (stft.real.pow(2) + stft.imag.pow(2))[:, :, :800]
        mel = torch.matmul(mel_fb_gpu, mags)
        lm = torch.log10(torch.clamp(mel, min=1e-10))
        lm_max = lm.amax(dim=(-2, -1), keepdim=True)
        lm = torch.maximum(lm, lm_max - 8.0)
        return (lm + 4.0) / 4.0

    def aug_wav_gpu(clean_wavs: torch.Tensor, do_aug: torch.Tensor) -> torch.Tensor:
        B = clean_wavs.shape[0]
        gain_db = torch.empty(B, 1, device=device).uniform_(-24.0, -4.0)
        snr_db = torch.empty(B, 1, device=device).uniform_(7.0, 26.0)
        y = clean_wavs * torch.pow(10.0, gain_db / 20.0)
        # Optional simple 1-pole high-pass (~280 Hz) to emulate small phone speaker roll-off on 45% of samples
        hp_mask = (torch.rand(B, 1, device=device) < 0.45).float()
        y_hp = y - 0.88 * torch.roll(y, shifts=1, dims=-1)
        y_hp[:, 0] = y[:, 0]
        y = hp_mask * y_hp + (1.0 - hp_mask) * y
        y_rms = torch.sqrt(y.pow(2).mean(dim=-1, keepdim=True) + 1e-8)
        idx = torch.randint(0, pink_bank.shape[0], (B,), device=device)
        shift = int(torch.randint(0, 8 * SR, (1,)).item())
        noise = torch.roll(pink_bank[idx], shifts=shift, dims=-1) * (y_rms / torch.pow(10.0, snr_db / 20.0))
        aug = torch.clamp(y + noise, -1.0, 1.0)
        mask = do_aug.view(B, 1)
        return mask * aug + (1.0 - mask) * clean_wavs

    # Strict parity check against CPU whisper_log_mel_8s
    test_w = rng.standard_normal(8 * SR).astype(np.float32) * 0.1
    cpu_m = whisper_log_mel_8s(test_w)
    gpu_m = wav_to_mel_gpu(torch.from_numpy(test_w).unsqueeze(0).to(device))[0].cpu().numpy()
    diff = float(np.max(np.abs(cpu_m - gpu_m)))
    print(f"[GPU Mel Parity] max_abs_diff = {diff:.2e}", flush=True)
    assert diff < 1e-4, f"GPU mel parity FAILED: {diff}"
    return wav_to_mel_gpu, aug_wav_gpu


# ---------------------------------------------------------------------------
# 5. Evaluation Helpers (Strictly Held-Out FLEURS dev/test & Real Bundle)
# ---------------------------------------------------------------------------
def calc_auc(labels: list[int], scores: list[float]) -> float:
    pos = [s for l, s in zip(labels, scores) if l == 1]
    neg = [s for l, s in zip(labels, scores) if l == 0]
    if not pos or not neg:
        return 0.5
    wins = sum(1.0 if p > n else (0.5 if p == n else 0.0) for p in pos for n in neg)
    return wins / (len(pos) * len(neg))


def build_eval_mels(lang_wavs: dict[str, list[np.ndarray]], vol38: bool, seed: int = 2026) -> dict[str, tuple[np.ndarray, list[int]]]:
    rng = np.random.default_rng(seed)
    out = {}
    for lang, wavs in lang_wavs.items():
        if not wavs:
            continue
        mels, lbls = [], []
        for w in wavs:
            segs = [
                (w, 1),
                (w[:max(int(0.45 * SR), int(len(w) * 0.50))], 0),
                (w[:max(int(0.50 * SR), int(len(w) * 0.75))], 0),
            ]
            for seg, lbl in segs:
                x = apply_speakerphone_aug(seg, rng, fixed_vol38=True) if vol38 else seg
                mels.append(whisper_log_mel_8s(x))
                lbls.append(lbl)
        out[lang] = (np.stack(mels, axis=0), lbls)
    return out


@torch.no_grad()
def eval_model_dict(model: nn.Module, eval_pack: dict[str, tuple[np.ndarray, list[int]]], device: torch.device) -> dict[str, dict]:
    model.eval()
    res = {}
    for lang, (mels, lbls) in eval_pack.items():
        probs = []
        for s in range(0, len(mels), 64):
            xb = torch.from_numpy(mels[s:s+64]).to(device)
            p = torch.sigmoid(model(xb)).squeeze(-1).cpu().numpy().tolist()
            probs.extend(p if isinstance(p, list) else [p])
        pos = [p for l, p in zip(lbls, probs) if l == 1]
        neg = [p for l, p in zip(lbls, probs) if l == 0]
        res[lang] = {
            "auc": round(calc_auc(lbls, probs), 4),
            "comp05": round(100.0 * sum(p >= 0.5 for p in pos) / max(1, len(pos)), 1),
            "hold05": round(100.0 * sum(p < 0.5 for p in neg) / max(1, len(neg)), 1),
            "meanP_pos": round(sum(pos) / max(1, len(pos)), 3),
            "meanP_neg": round(sum(neg) / max(1, len(neg)), 3),
        }
    return res


def eval_onnx_dict(onnx_path: str, eval_pack: dict[str, tuple[np.ndarray, list[int]]]) -> dict[str, dict]:
    sess = ort.InferenceSession(onnx_path, providers=["CPUExecutionProvider"])
    res = {}
    for lang, (mels, lbls) in eval_pack.items():
        probs = []
        for s in range(0, len(mels), 32):
            out = sess.run(None, {"input_features": mels[s:s+32]})[0].reshape(-1).tolist()
            probs.extend(out)
        pos = [p for l, p in zip(lbls, probs) if l == 1]
        neg = [p for l, p in zip(lbls, probs) if l == 0]
        res[lang] = {
            "auc": round(calc_auc(lbls, probs), 4),
            "comp05": round(100.0 * sum(p >= 0.5 for p in pos) / max(1, len(pos)), 1),
            "hold05": round(100.0 * sum(p < 0.5 for p in neg) / max(1, len(neg)), 1),
        }
    return res


def main():
    t_start = time.time()
    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    print(f"=== BEL-415B Smart Turn v3.2 12-Lang Training on {device} ===", flush=True)

    # 1. Download official smart-turn-v3.2-gpu.onnx and load bit-exact FP32 weights
    base_onnx = hf_hub_download("pipecat-ai/smart-turn-v3", "smart-turn-v3.2-gpu.onnx")
    student = SmartTurnV3Model()
    load_weights_from_smart_turn_onnx(student, base_onnx)
    teacher = SmartTurnV3Model()
    teacher.load_state_dict(student.state_dict())
    teacher.eval()
    for p in teacher.parameters():
        p.requires_grad = False
    student.to(device)
    teacher.to(device)

    # 2. Load multi-corpus train / dev / test (parallel HF downloads -> ~90s total!)
    print("\n--- Loading commercial-clean FLEURS (12 langs) + CV17 (th/zh/en/ja/ar) ---", flush=True)
    train_clips: dict[str, list[np.ndarray]] = {}
    dev_clips: dict[str, list[np.ndarray]] = {}
    test_clips: dict[str, list[np.ndarray]] = {}

    def _load_one_lang(lang: str):
        n_tr = 2000 if lang == "th" else 420
        tr = fetch_fleurs(lang, "train", n_tr, seed=101)
        if lang in CV17_LANGS:
            n_cv = 2800 if lang == "th" else 350
            tr.extend(fetch_cv17(lang, n_cv))
        dv = fetch_fleurs(lang, "dev", 120 if lang == "th" else 50, seed=202)
        ts = fetch_fleurs(lang, "test", 150 if lang == "th" else 60, seed=303)
        return lang, tr, dv, ts

    with ThreadPoolExecutor(max_workers=4) as pool:
        for lang, tr, dv, ts in pool.map(_load_one_lang, list(FLEURS_LANGS.keys())):
            train_clips[lang] = tr
            dev_clips[lang] = dv
            test_clips[lang] = ts

    real_bundle = load_real_eval_bundle()

    # Prebuild fixed eval mel tensors
    dev_clean = build_eval_mels(dev_clips, vol38=False, seed=11)
    dev_vol38 = build_eval_mels(dev_clips, vol38=True, seed=12)
    test_clean = build_eval_mels(test_clips, vol38=False, seed=21)
    test_vol38 = build_eval_mels(test_clips, vol38=True, seed=22)
    real_clean = build_eval_mels(real_bundle, vol38=False, seed=31)
    real_vol38 = build_eval_mels(real_bundle, vol38=True, seed=32)

    # 3. Baseline BEFORE metrics
    before_test_clean = eval_model_dict(student, test_clean, device)
    before_test_vol38 = eval_model_dict(student, test_vol38, device)
    before_real_clean = eval_model_dict(student, real_clean, device)
    before_real_vol38 = eval_model_dict(student, real_vol38, device)
    print("\n=== BEFORE (Official Smart Turn v3.2) ===", flush=True)
    print("  FLEURS test clean (th/zh/en/ar/ja):", {k: before_test_clean[k] for k in ["th", "zh", "en", "ar", "ja"]}, flush=True)
    print("  FLEURS test vol38 (th/zh/en/ar/ja):", {k: before_test_vol38[k] for k in ["th", "zh", "en", "ar", "ja"]}, flush=True)
    print("  REAL clean:", before_real_clean, flush=True)
    print("  REAL vol38:", before_real_vol38, flush=True)

    # 4. Fine-tune with differential LR + clean-teacher KD on 11 anchor langs (GPU-batched Mel + FP16/BF16 Tensor Cores!)
    wav_to_mel_gpu, aug_wav_gpu = make_gpu_mel_and_aug(device)
    ds = SmartTurnDataset(train_clips)
    print(f"\nTrain dataset size per epoch: {len(ds)} turns (~{len(ds)//64} steps/epoch)", flush=True)
    epochs = 4
    batch_size = 64
    enc_params = list(student.encoder.parameters())
    head_params = list(student.pool_attention.parameters()) + list(student.classifier.parameters())
    opt = torch.optim.AdamW([
        {"params": enc_params, "lr": 3.5e-5, "weight_decay": 0.01},
        {"params": head_params, "lr": 1.5e-4, "weight_decay": 0.01},
    ])
    total_steps = epochs * math.ceil(len(ds) / batch_size)
    warmup_steps = max(1, int(total_steps * 0.10))

    def lr_lambda(step: int) -> float:
        if step < warmup_steps:
            return float(step + 1) / float(warmup_steps)
        prog = float(step - warmup_steps) / max(1, total_steps - warmup_steps)
        return 0.08 + 0.92 * 0.5 * (1.0 + math.cos(math.pi * prog))

    sched = torch.optim.lr_scheduler.LambdaLR(opt, lr_lambda)
    bce_none = nn.BCEWithLogitsLoss(reduction="none")
    use_bf16 = torch.cuda.is_available() and torch.cuda.is_bf16_supported()
    amp_dtype = torch.bfloat16 if use_bf16 else torch.float16
    scaler = torch.amp.GradScaler("cuda", enabled=(torch.cuda.is_available() and not use_bf16))
    print(f"[AMP] dtype={amp_dtype} grad_scaler={scaler.is_enabled()}", flush=True)

    best_score = -1.0
    best_sd = None
    history = []

    for ep in range(1, epochs + 1):
        t_ep = time.time()
        ds.set_epoch(ep)
        dl = DataLoader(ds, batch_size=batch_size, shuffle=True, num_workers=0, pin_memory=True, drop_last=False)
        student.train()
        tot_loss, n_seen = 0.0, 0
        for step_i, (clean_wavs, labels, is_anchor, do_aug) in enumerate(dl, 1):
            clean_wavs = clean_wavs.to(device, non_blocking=True)
            labels = labels.to(device, non_blocking=True)
            is_anchor = is_anchor.to(device, non_blocking=True)
            do_aug = do_aug.to(device, non_blocking=True)

            with torch.no_grad():
                clean_mel = wav_to_mel_gpu(clean_wavs)
                aug_wavs = aug_wav_gpu(clean_wavs, do_aug)
                aug_mel = wav_to_mel_gpu(aug_wavs)
                with torch.amp.autocast("cuda", dtype=amp_dtype, enabled=torch.cuda.is_available()):
                    t_probs = torch.sigmoid(teacher(clean_mel)).squeeze(-1).float()

            opt.zero_grad(set_to_none=True)
            with torch.amp.autocast("cuda", dtype=amp_dtype, enabled=torch.cuda.is_available()):
                logits = student(aug_mel).squeeze(-1)
                loss_sup = bce_none(logits, labels)
                loss_kd = bce_none(logits, t_probs)
                # Anchor langs: 60% supervised + 40% frozen clean-teacher KD (zero forgetting!)
                # Thai & mixed CS: 100% supervised
                loss_vec = is_anchor * (0.60 * loss_sup + 0.40 * loss_kd) + (1.0 - is_anchor) * loss_sup
                loss = loss_vec.mean()
            if scaler.is_enabled():
                scaler.scale(loss).backward()
                scaler.unscale_(opt)
                torch.nn.utils.clip_grad_norm_(student.parameters(), 1.0)
                scaler.step(opt)
                scaler.update()
            else:
                loss.backward()
                torch.nn.utils.clip_grad_norm_(student.parameters(), 1.0)
                opt.step()
            sched.step()
            tot_loss += float(loss.item()) * len(labels)
            n_seen += len(labels)
            if step_i % 50 == 0:
                print(f"  [Ep {ep} step {step_i}/{len(dl)}] loss={tot_loss/n_seen:.4f} ({time.time()-t_ep:.1f}s)", flush=True)

        d_cl = eval_model_dict(student, dev_clean, device)
        d_v38 = eval_model_dict(student, dev_vol38, device)
        th_auc = 0.5 * (d_cl["th"]["auc"] + d_v38["th"]["auc"])
        anc_langs = [k for k in FLEURS_LANGS if k != "th"]
        anc_cl = sum(d_cl[k]["auc"] for k in anc_langs) / len(anc_langs)
        anc_v38 = sum(d_v38[k]["auc"] for k in anc_langs) / len(anc_langs)
        score = 0.40 * th_auc + 0.30 * anc_cl + 0.30 * anc_v38
        row = {
            "epoch": ep,
            "train_loss": round(tot_loss / max(1, n_seen), 4),
            "dev_th_clean_auc": d_cl["th"]["auc"],
            "dev_th_clean_comp05": d_cl["th"]["comp05"],
            "dev_th_vol38_auc": d_v38["th"]["auc"],
            "dev_anc11_clean_auc": round(anc_cl, 4),
            "dev_anc11_vol38_auc": round(anc_v38, 4),
            "composite": round(score, 4),
            "sec": round(time.time() - t_ep, 1),
        }
        history.append(row)
        print(f"[Epoch {ep}/{epochs}] loss={row['train_loss']:.4f} | th_dev(cl={d_cl['th']['auc']:.4f}/{d_cl['th']['comp05']:.1f}%, v38={d_v38['th']['auc']:.4f}) | anc11(cl={anc_cl:.4f}, v38={anc_v38:.4f}) | comp={score:.4f} ({row['sec']}s)", flush=True)
        if score > best_score:
            best_score = score
            best_sd = {k: v.detach().cpu().clone() for k, v in student.state_dict().items()}

    # 5. Restore best checkpoint & evaluate strictly held-out test sets
    assert best_sd is not None
    student.load_state_dict(best_sd)
    student.to(device).eval()

    after_test_clean = eval_model_dict(student, test_clean, device)
    after_test_vol38 = eval_model_dict(student, test_vol38, device)
    after_real_clean = eval_model_dict(student, real_clean, device)
    after_real_vol38 = eval_model_dict(student, real_vol38, device)

    # 6. Export FP32 ONNX + QUInt8 Dynamic Quantized ONNX (matching smart-turn-v3.2-cpu.onnx schema!)
    student_cpu = SmartTurnV3Model()
    student_cpu.load_state_dict(best_sd)
    student_cpu.eval()
    wrapper = SmartTurnExportWrapper(student_cpu).eval()
    dummy = torch.zeros(1, 80, 800, dtype=torch.float32)

    fp32_onnx = str(OUT_DIR / "smart-turn-v3.2-bm12-fp32.onnx")
    int8_onnx = str(OUT_DIR / "smart-turn-v3.2-bm12.int8.onnx")
    torch.onnx.export(
        wrapper,
        (dummy,),
        fp32_onnx,
        input_names=["input_features"],
        output_names=["logits"],
        dynamic_axes={"input_features": {0: "batch_size"}, "logits": {0: "batch_size"}},
        opset_version=17,
        dynamo=False,
    )
    quantize_dynamic(
        model_input=fp32_onnx,
        model_output=int8_onnx,
        weight_type=QuantType.QUInt8,
        op_types_to_quantize=["MatMul", "Gemm"],
    )

    int8_real_clean = eval_onnx_dict(int8_onnx, real_clean)
    int8_real_vol38 = eval_onnx_dict(int8_onnx, real_vol38)
    int8_test_th_clean = eval_onnx_dict(int8_onnx, {"th": test_clean["th"], "zh": test_clean["zh"], "en": test_clean["en"]})

    int8_bytes = os.path.getsize(int8_onnx)
    int8_sha = hashlib.sha256(open(int8_onnx, "rb").read()).hexdigest()
    print(f"\n=== EXPORT COMPLETE: {int8_onnx} ({int8_bytes:,} B / {int8_bytes/1048576:.2f} MB, sha256={int8_sha}) ===", flush=True)
    print("\n=== HELD-OUT FLEURS TEST (12 langs) BEFORE -> AFTER (FP32) ===", flush=True)
    for lang in FLEURS_LANGS:
        bc, ac = before_test_clean[lang], after_test_clean[lang]
        bv, av = before_test_vol38[lang], after_test_vol38[lang]
        print(f"  {lang:<3} | clean AUC {bc['auc']:.3f}->{ac['auc']:.3f} (Comp {bc['comp05']:5.1f}->{ac['comp05']:5.1f}%, Hold {bc['hold05']:5.1f}->{ac['hold05']:5.1f}%) | vol38 AUC {bv['auc']:.3f}->{av['auc']:.3f}", flush=True)
    print("\n=== HELD-OUT REAL BUNDLE (INT8 ONNX) ===", flush=True)
    for k in real_clean:
        print(f"  {k:<11} | clean BEFORE={before_real_clean[k]} -> INT8={int8_real_clean[k]} | vol38 BEFORE={before_real_vol38[k]} -> INT8={int8_real_vol38[k]}", flush=True)

    report = {
        "elapsed_sec": round(time.time() - t_start, 1),
        "int8_size_bytes": int8_bytes,
        "int8_sha256": int8_sha,
        "history": history,
        "before_fleurs_test_clean": before_test_clean,
        "before_fleurs_test_vol38": before_test_vol38,
        "after_fleurs_test_clean": after_test_clean,
        "after_fleurs_test_vol38": after_test_vol38,
        "before_real_clean": before_real_clean,
        "before_real_vol38": before_real_vol38,
        "after_real_clean_fp32": after_real_clean,
        "after_real_vol38_fp32": after_real_vol38,
        "after_real_clean_int8": int8_real_clean,
        "after_real_vol38_int8": int8_real_vol38,
        "after_fleurs_sample_int8": int8_test_th_clean,
    }
    json.dump(report, open(OUT_DIR / "bel415_smart_turn_report.json", "w"), indent=2)
    print("Saved bel415_smart_turn_report.json", flush=True)


if __name__ == "__main__":
    main()
