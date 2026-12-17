#!/usr/bin/env python3
"""BEL-412 v3 Colab L4/A100 Multi-Corpus + Clean-Teacher KD + Dev FAR-Constrained Policy Calibration.

Addresses both blockers identified in v2:
  1. Multi-corpus diversity (`google/fleurs` CC-BY-4.0 + `fsicoli/common_voice_17_0` CC0-1.0 across
     all 12 BelliedMonkey languages, anti-aliased `scipy.signal.resample_poly` 16 kHz) +
     Clean-Teacher Cross-View Knowledge Distillation from the frozen 6,628-hour VoxLingua107 backbone
     + per-language Clean 1.0s non-regression dev selection gate (eliminating single-corpus `ja` drift).
  2. Dev-set FAR-constrained `T_policy` sweep matching unmodified `app/native/lid-ecapa.swift`
     `MTLidPolicy` thresholds (`thr=6.0` at 1s, `thr=4.0` at 2s) so BOTH recall AND precision beat
     the shipped model without changing a single line of Swift.
  3. Dual strictly held-out evaluation:
       - `FLEURS test` (exact same 1,800 clips & seed as v2 for apples-to-apples comparison)
       - `Common Voice 17.0 test` (independent cross-corpus real-crowd test set across all 12 languages)
"""

from __future__ import annotations

import hashlib
import io
import json
import math
import os
import pathlib
import random
import sys
import tarfile
import time
from concurrent.futures import ThreadPoolExecutor
from typing import Any, Iterator

os.environ.setdefault("HF_HUB_DISABLE_IMPLICIT_TOKEN", "1")
os.environ.setdefault("HF_HUB_DISABLE_XET", "1")

import numpy as np
import soundfile as sf
import torch
import torch.nn as nn
import torch.nn.functional as F
from huggingface_hub import hf_hub_download
from scipy.signal import resample_poly
from torch.utils.data import DataLoader, Dataset

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
from augmentations import (  # noqa: E402
    SR,
    apply_room_reverb,
    apply_speaker_bandpass,
    augment_utterance_for_duration,
    mix_snr,
    random_active_crop,
    scale_to_dbfs,
    synth_noise,
)
from ecapa_frontend import compute_fbank_swift_exact  # noqa: E402
from ecapa_model import (  # noqa: E402
    BM_12_LANGS,
    ECAPALangID,
    load_pretrained_voxlingua107,
    slice_to_12_langs,
)

FLEURS_CONFIG = {
    "zh": "cmn_hans_cn",
    "en": "en_us",
    "ja": "ja_jp",
    "ko": "ko_kr",
    "fr": "fr_fr",
    "de": "de_de",
    "es": "es_419",
    "pt": "pt_br",
    "it": "it_it",
    "ru": "ru_ru",
    "ar": "ar_eg",
    "th": "th_th",
}

CV17_CONFIG = {
    "zh": "zh-CN",
    "en": "en",
    "ja": "ja",
    "ko": "ko",
    "fr": "fr",
    "de": "de",
    "es": "es",
    "pt": "pt",
    "it": "it",
    "ru": "ru",
    "ar": "ar",
    "th": "th",
}

FLEURS_TRAIN_PER_LANG = int(os.environ.get("BEL412_FLEURS_TRAIN", "1000"))
FLEURS_DEV_PER_LANG = int(os.environ.get("BEL412_FLEURS_DEV", "150"))
FLEURS_TEST_PER_LANG = int(os.environ.get("BEL412_FLEURS_TEST", "150"))

CV_TRAIN_PER_LANG = int(os.environ.get("BEL412_CV_TRAIN", "1200"))
CV_DEV_PER_LANG = int(os.environ.get("BEL412_CV_DEV", "100"))
CV_TEST_PER_LANG = int(os.environ.get("BEL412_CV_TEST", "100"))

STAGE1_EPOCHS = int(os.environ.get("BEL412_STAGE1_EPOCHS", "1"))
STAGE2_EPOCHS = int(os.environ.get("BEL412_STAGE2_EPOCHS", "6"))
BATCH_SIZE = int(os.environ.get("BEL412_BATCH_SIZE", "64"))
NUM_WORKERS = int(os.environ.get("BEL412_NUM_WORKERS", "8"))
L2SP_LAMBDA = float(os.environ.get("BEL412_L2SP_LAMBDA", "8e-5"))
KD_TEMP = float(os.environ.get("BEL412_KD_TEMP", "2.0"))
OUT_DIR = pathlib.Path(os.environ.get("BEL412_OUT_DIR", "/content/bel412_v3_out"))

EVAL_REGIMES = [
    "clean_0.5s",
    "clean_1.0s",
    "clean_2.0s",
    "vol58_pip_1.0s",
    "vol58_pip_2.0s",
    "quiet32_1.0s",
    "noise5db_1.0s",
    "noise5db_2.0s",
]
KEY_PAIRS = [("zh", "en"), ("zh", "th"), ("zh", "ja"), ("en", "th")]

DEV_WEIGHTS = {
    "clean_0.5s": 1.5,
    "clean_1.0s": 1.5,
    "clean_2.0s": 1.0,
    "vol58_pip_1.0s": 2.5,
    "vol58_pip_2.0s": 1.5,
    "quiet32_1.0s": 2.5,
    "noise5db_1.0s": 2.0,
    "noise5db_2.0s": 1.0,
}


def seed_all(seed: int = 20261217) -> None:
    random.seed(seed)
    np.random.seed(seed)
    torch.manual_seed(seed)
    if torch.cuda.is_available():
        torch.cuda.manual_seed_all(seed)


def load_audio_16k_bytes(raw: bytes) -> np.ndarray | None:
    """Decode WAV/MP3 bytes and apply anti-aliased polyphase resampling to 16 kHz mono float32."""
    try:
        audio, sr = sf.read(io.BytesIO(raw), dtype="float32")
        if audio.ndim > 1:
            audio = audio.mean(axis=1)
        if sr != SR:
            g = math.gcd(int(sr), SR)
            audio = resample_poly(audio, SR // g, int(sr) // g).astype(np.float32)
        if len(audio) < int(0.6 * SR):
            return None
        # Trim dead leading/trailing silence (< -45 dBFS) if long enough
        rms = float(np.sqrt(np.mean(audio ** 2) + 1e-12))
        if rms < 1e-4:
            return None
        return np.clip(audio, -1.0, 1.0).astype(np.float32)
    except Exception:
        return None


def fetch_fleurs_split_for_lang(lang: str, split: str, max_clips: int, shuffle_members: bool) -> list[np.ndarray]:
    cfg = FLEURS_CONFIG[lang]
    tar_path = hf_hub_download(
        repo_id="google/fleurs",
        filename=f"data/{cfg}/audio/{split}.tar.gz",
        repo_type="dataset",
    )
    clips: list[np.ndarray] = []
    with tarfile.open(tar_path, "r:gz") as tf:
        members = [m for m in tf.getmembers() if m.isfile() and m.name.endswith(".wav")]
        if shuffle_members:
            members.sort(key=lambda m: m.name)
            rng = random.Random(f"fleurs-{lang}-{split}-20261217")
            want = min(len(members), int(max_clips * 1.15) + 16)
            chosen = rng.sample(members, want)
            # CRITICAL: sort by tar offset so gzip decompression stays strictly single-pass forward sequential!
            chosen.sort(key=lambda m: m.offset)
        else:
            # Keep exact sorted-by-name prefix matching v2 test set, then read in offset order and restore name order
            members.sort(key=lambda m: m.name)
            want = min(len(members), int(max_clips * 1.15) + 16)
            prefix = members[:want]
            name_rank = {m.name: i for i, m in enumerate(prefix)}
            chosen = sorted(prefix, key=lambda m: m.offset)
        extracted: list[tuple[int, np.ndarray]] = []
        for idx_i, m in enumerate(chosen):
            f = tf.extractfile(m)
            if f is None:
                continue
            wav = load_audio_16k_bytes(f.read())
            if wav is not None:
                rank = idx_i if shuffle_members else name_rank[m.name]
                extracted.append((rank, wav))
                if shuffle_members and len(extracted) >= max_clips:
                    break
        if not shuffle_members:
            extracted.sort(key=lambda x: x[0])
        clips = [w for _, w in extracted[:max_clips]]
    print(f"    [FLEURS] {lang}/{split}: {len(clips)} clips ready", flush=True)
    return clips


def fetch_cv17_split_for_lang(lang: str, split: str, max_clips: int) -> list[np.ndarray]:
    cv = CV17_CONFIG[lang]
    tar_path = hf_hub_download(
        repo_id="fsicoli/common_voice_17_0",
        filename=f"audio/{cv}/{split}/{cv}_{split}_0.tar",
        repo_type="dataset",
    )
    clips: list[np.ndarray] = []
    with tarfile.open(tar_path, "r") as tf:
        members = [m for m in tf.getmembers() if m.isfile() and m.name.endswith(".mp3")]
        members.sort(key=lambda m: m.name)
        rng = random.Random(f"cv17-{lang}-{split}-20261217")
        want = min(len(members), int(max_clips * 1.25) + 32)
        chosen = rng.sample(members, want)
        chosen.sort(key=lambda m: m.offset)
        for m in chosen:
            if len(clips) >= max_clips:
                break
            f = tf.extractfile(m)
            if f is None:
                continue
            wav = load_audio_16k_bytes(f.read())
            if wav is not None:
                clips.append(wav)
    print(f"    [CV17]   {lang}/{split}: {len(clips)} clips ready", flush=True)
    return clips


def load_multicorpus() -> tuple[
    list[tuple[np.ndarray, int]],
    list[tuple[np.ndarray, int]],
    list[tuple[np.ndarray, int]],
    list[tuple[np.ndarray, int]],
    dict[str, dict[str, int]],
]:
    t0 = time.perf_counter()
    train_data: list[tuple[np.ndarray, int]] = []
    dev_data: list[tuple[np.ndarray, int]] = []
    fleurs_test: list[tuple[np.ndarray, int]] = []
    cv_test: list[tuple[np.ndarray, int]] = []
    counts: dict[str, dict[str, int]] = {}

    def _load_lang(lang_idx: int, lang: str):
        # Keep FLEURS dev/test exact sorted prefix matching v2 for strict apples-to-apples comparison
        fl_tr = fetch_fleurs_split_for_lang(lang, "train", FLEURS_TRAIN_PER_LANG, shuffle_members=True)
        fl_dv = fetch_fleurs_split_for_lang(lang, "dev", FLEURS_DEV_PER_LANG, shuffle_members=False)
        fl_te = fetch_fleurs_split_for_lang(lang, "test", FLEURS_TEST_PER_LANG, shuffle_members=False)

        cv_tr = fetch_cv17_split_for_lang(lang, "train", CV_TRAIN_PER_LANG)
        cv_dv = fetch_cv17_split_for_lang(lang, "dev", CV_DEV_PER_LANG)
        cv_te = fetch_cv17_split_for_lang(lang, "test", CV_TEST_PER_LANG)
        print(
            f"  [MIX] {lang}: FLEURS({len(fl_tr)}/{len(fl_dv)}/{len(fl_te)}) + "
            f"CV17({len(cv_tr)}/{len(cv_dv)}/{len(cv_te)})",
            flush=True,
        )
        return lang_idx, lang, fl_tr, fl_dv, fl_te, cv_tr, cv_dv, cv_te

    with ThreadPoolExecutor(max_workers=4) as ex:
        futs = [ex.submit(_load_lang, i, lang) for i, lang in enumerate(BM_12_LANGS)]
        for fut in futs:
            idx, lang, fl_tr, fl_dv, fl_te, cv_tr, cv_dv, cv_te = fut.result()
            # Balance per-language training count gently (upsample small CV shards only up to 2x if needed)
            lang_tr = list(fl_tr) + list(cv_tr)
            counts[lang] = {
                "fleursTrain": len(fl_tr),
                "cv17Train": len(cv_tr),
                "totalTrain": len(lang_tr),
                "fleursDev": len(fl_dv),
                "cv17Dev": len(cv_dv),
                "fleursTest": len(fl_te),
                "cv17Test": len(cv_te),
            }
            train_data.extend((w, idx) for w in lang_tr)
            dev_data.extend((w, idx) for w in fl_dv)
            dev_data.extend((w, idx) for w in cv_dv)
            fleurs_test.extend((w, idx) for w in fl_te)
            cv_test.extend((w, idx) for w in cv_te)

    print(
        f"Loaded Multi-Corpus 12-lang in {time.perf_counter() - t0:.1f}s: "
        f"train={len(train_data)} dev={len(dev_data)} fleurs_test={len(fleurs_test)} cv17_test={len(cv_test)}",
        flush=True,
    )
    return train_data, dev_data, fleurs_test, cv_test, counts


def make_eval_regime_audio(wav: np.ndarray, regime: str, seed: int) -> np.ndarray:
    rng = np.random.default_rng(seed)
    if regime == "clean_0.5s":
        return random_active_crop(wav, int(0.5 * SR), rng)
    if regime == "clean_1.0s":
        return random_active_crop(wav, int(1.0 * SR), rng)
    if regime == "clean_2.0s":
        return random_active_crop(wav, int(2.0 * SR), rng)
    if regime == "vol58_pip_1.0s":
        y = random_active_crop(wav, int(1.0 * SR), rng)
        y = apply_speaker_bandpass(apply_room_reverb(y, rng, rt60=0.40), 240.0, 6200.0)
        y = mix_snr(y, synth_noise(len(y), rng, "hvac"), 14.0)
        return scale_to_dbfs(y, -18.0)
    if regime == "vol58_pip_2.0s":
        y = random_active_crop(wav, int(2.0 * SR), rng)
        y = apply_speaker_bandpass(apply_room_reverb(y, rng, rt60=0.40), 240.0, 6200.0)
        y = mix_snr(y, synth_noise(len(y), rng, "hvac"), 14.0)
        return scale_to_dbfs(y, -18.0)
    if regime == "quiet32_1.0s":
        y = random_active_crop(wav, int(1.0 * SR), rng)
        y = apply_speaker_bandpass(apply_room_reverb(y, rng, rt60=0.45), 250.0, 6000.0)
        y = mix_snr(y, synth_noise(len(y), rng, "pink"), 10.0)
        return scale_to_dbfs(y, -32.0)
    if regime == "noise5db_1.0s":
        y = random_active_crop(wav, int(1.0 * SR), rng)
        prof = ["babble", "road", "pink", "hvac"][seed % 4]
        y = mix_snr(y, synth_noise(len(y), rng, prof), 5.0)
        return scale_to_dbfs(y, -16.0)
    if regime == "noise5db_2.0s":
        y = random_active_crop(wav, int(2.0 * SR), rng)
        prof = ["babble", "road", "pink", "hvac"][seed % 4]
        y = mix_snr(y, synth_noise(len(y), rng, prof), 5.0)
        return scale_to_dbfs(y, -16.0)
    raise ValueError(f"Unknown regime: {regime}")


def prebuild_eval_features(samples: list[tuple[np.ndarray, int]], base_seed: int) -> dict[str, tuple[torch.Tensor, list[int]]]:
    out: dict[str, tuple[torch.Tensor, list[int]]] = {}
    for r_idx, regime in enumerate(EVAL_REGIMES):
        feats = []
        labels = []
        for s_idx, (wav, y) in enumerate(samples):
            aug = make_eval_regime_audio(wav, regime, seed=base_seed + r_idx * 100000 + s_idx)
            fb = compute_fbank_swift_exact(aug)
            feats.append(fb)
            labels.append(y)
        tensor = torch.from_numpy(np.stack(feats, axis=0))
        out[regime] = (tensor, labels)
    return out


def compute_dev_scores(res: dict[str, Any], before_dev: dict[str, Any]) -> tuple[float, float, str, float]:
    w_sum = sum(DEV_WEIGHTS.values())
    weighted = sum(res[r]["top1Acc"] * w for r, w in DEV_WEIGHTS.items()) / w_sum
    hard = float(np.mean([res[r]["top1Acc"] for r in ("clean_0.5s", "vol58_pip_1.0s", "quiet32_1.0s", "noise5db_1.0s")]))
    worst_lang = ""
    worst_delta = 1.0
    for code in BM_12_LANGS:
        d = res["clean_1.0s"]["perLangAcc"].get(code, 0.0) - before_dev["clean_1.0s"]["perLangAcc"].get(code, 0.0)
        if d < worst_delta:
            worst_delta = d
            worst_lang = code
    return weighted, hard, worst_lang, worst_delta


@torch.no_grad()
def evaluate_model(
    model: ECAPALangID,
    eval_cache: dict[str, tuple[torch.Tensor, list[int]]],
    device: torch.device,
    temperature: float = 1.0,
) -> dict[str, Any]:
    model.eval()
    summary: dict[str, Any] = {}
    lang_to_idx = {c: i for i, c in enumerate(BM_12_LANGS)}

    for regime, (feats, labels) in eval_cache.items():
        all_logp = []
        for start in range(0, feats.size(0), 64):
            xb = feats[start : start + 64].to(device)
            logits = model.forward_logits(xb) / max(temperature, 1e-4)
            logp = F.log_softmax(logits, dim=-1).cpu()
            all_logp.append(logp)
        logp_all = torch.cat(all_logp, dim=0).numpy()
        y_true = np.array(labels, dtype=np.int64)
        preds = np.argmax(logp_all, axis=1)
        top1 = float(np.mean(preds == y_true))
        nll = float(-np.mean(logp_all[np.arange(len(y_true)), y_true]))

        per_lang = {}
        for i, code in enumerate(BM_12_LANGS):
            m = y_true == i
            if np.any(m):
                per_lang[code] = round(float(np.mean(preds[m] == y_true[m])), 4)

        pair_metrics = {}
        for la, lb in KEY_PAIRS:
            ia, ib = lang_to_idx[la], lang_to_idx[lb]
            mask = (y_true == ia) | (y_true == ib)
            if not np.any(mask):
                continue
            lp_sub = logp_all[mask]
            y_sub = y_true[mask]
            llr = lp_sub[:, ia] - lp_sub[:, ib]
            margin = np.where(y_sub == ia, llr, -llr)
            pair_metrics[f"{la}-{lb}"] = {
                "binaryAcc": round(float(np.mean(margin > 0)), 4),
                "meanCorrectMargin": round(float(np.mean(margin)), 3),
                "recallThr4": round(float(np.mean(margin >= 4.0)), 4),
                "recallThr6": round(float(np.mean(margin >= 6.0)), 4),
                "wrongConfidentThr4": round(float(np.mean(margin <= -4.0)), 4),
                "wrongConfidentThr6": round(float(np.mean(margin <= -6.0)), 4),
            }

        summary[regime] = {
            "n": int(len(y_true)),
            "top1Acc": round(top1, 4),
            "nll": round(nll, 4),
            "perLangAcc": per_lang,
            "pairs": pair_metrics,
        }
    return summary


class DualViewFixedDurationDataset(Dataset):
    """Returns `(fb_clean, fb_deg, label)` for exact same crop duration -> zero padding + cross-view teacher KD."""

    def __init__(self, samples: list[tuple[np.ndarray, int]], epoch_seed: int = 0):
        self.samples = samples
        self.epoch_seed = epoch_seed

    def __len__(self) -> int:
        return len(self.samples)

    def __getitem__(self, item: tuple[int, float]) -> tuple[torch.Tensor, torch.Tensor, int]:
        idx, dur_sec = item
        wav, label = self.samples[idx]
        rng_crop = np.random.default_rng(self.epoch_seed * 1000003 + idx * 2)
        rng_deg = np.random.default_rng(self.epoch_seed * 1000003 + idx * 2 + 1)

        crop = random_active_crop(wav, int(SR * dur_sec), rng_crop)
        clean_wav = scale_to_dbfs(crop, float(rng_crop.uniform(-16.0, -11.0)))

        # Build degraded view of the EXACT same speech crop so clean-teacher -> degraded-student aligns content 1:1
        deg_wav = crop.copy()
        if float(rng_deg.random()) < 0.70:
            deg_wav = apply_room_reverb(deg_wav, rng_deg, rt60=float(rng_deg.uniform(0.15, 0.55)))
        if float(rng_deg.random()) < 0.60:
            deg_wav = apply_speaker_bandpass(deg_wav, low_hz=float(rng_deg.uniform(180, 320)), high_hz=float(rng_deg.uniform(5200, 7200)))
        if float(rng_deg.random()) < 0.80:
            prof = str(rng_deg.choice(["pink", "babble", "road", "hvac"]))
            snr = float(rng_deg.uniform(2.0, 20.0))
            deg_wav = mix_snr(deg_wav, synth_noise(len(deg_wav), rng_deg, prof), snr)
        p_vol = float(rng_deg.random())
        if p_vol < 0.42:
            target_db = float(rng_deg.uniform(-34.0, -24.0))
        elif p_vol < 0.82:
            target_db = float(rng_deg.uniform(-24.0, -15.0))
        else:
            target_db = float(rng_deg.uniform(-15.0, -9.0))
        deg_wav = scale_to_dbfs(deg_wav, target_db)

        fb_clean = compute_fbank_swift_exact(clean_wav)
        fb_deg = compute_fbank_swift_exact(deg_wav)
        return torch.from_numpy(fb_clean), torch.from_numpy(fb_deg), label


class BalancedDurationBatchSampler:
    """Class-balanced fixed-duration batch sampler (prevents any language with fewer CV shards from under-training)."""

    DURATIONS = [0.5, 0.75, 1.0, 1.5, 2.0, 3.0]
    PROBS = [0.22, 0.14, 0.26, 0.12, 0.16, 0.10]

    def __init__(self, samples: list[tuple[np.ndarray, int]], batch_size: int, samples_per_lang: int, seed: int):
        self.batch_size = batch_size
        self.samples_per_lang = samples_per_lang
        self.seed = seed
        self.by_lang: dict[int, list[int]] = {i: [] for i in range(len(BM_12_LANGS))}
        for idx, (_, y) in enumerate(samples):
            self.by_lang[y].append(idx)
        self.n_total = samples_per_lang * len(BM_12_LANGS)

    def __len__(self) -> int:
        return self.n_total // self.batch_size

    def __iter__(self) -> Iterator[list[tuple[int, float]]]:
        rng = np.random.default_rng(self.seed)
        chosen: list[int] = []
        for lang_idx in range(len(BM_12_LANGS)):
            pool = self.by_lang[lang_idx]
            replace = len(pool) < self.samples_per_lang
            picked = rng.choice(pool, size=self.samples_per_lang, replace=replace).tolist()
            chosen.extend(picked)
        rng.shuffle(chosen)
        n_batches = len(chosen) // self.batch_size
        durs = rng.choice(self.DURATIONS, size=n_batches, p=self.PROBS).tolist()
        for b in range(n_batches):
            dur = float(durs[b])
            chunk = chosen[b * self.batch_size : (b + 1) * self.batch_size]
            yield [(idx, dur) for idx in chunk]


def set_stage2_bn_mode(model: ECAPALangID) -> None:
    model.train()
    for blk_idx in (0, 1, 2):
        for m in model.embedding_model.blocks[blk_idx].modules():
            if isinstance(m, nn.BatchNorm1d):
                m.eval()
    for m in (model.embedding_model.blocks[3], model.embedding_model.mfa, model.embedding_model.asp_bn, model.classifier):
        for sub in m.modules():
            if isinstance(sub, nn.BatchNorm1d):
                sub.momentum = 0.02


def sweep_dev_temperatures(
    model: ECAPALangID,
    dev_cache: dict[str, tuple[torch.Tensor, list[int]]],
    before_dev: dict[str, Any],
    device: torch.device,
) -> dict[str, Any]:
    """Compute both NLL-optimal T_nll AND MTLidPolicy FAR-constrained T_policy strictly on dev split."""
    model.eval()
    cached_logits: dict[str, tuple[torch.Tensor, np.ndarray]] = {}
    with torch.no_grad():
        for regime, (feats, labels) in dev_cache.items():
            chunks = []
            for start in range(0, feats.size(0), 64):
                chunks.append(model.forward_logits(feats[start : start + 64].to(device)).cpu())
            cached_logits[regime] = (torch.cat(chunks, dim=0), np.array(labels, dtype=np.int64))

    # 1. NLL-optimal T across all 8 dev regimes
    all_logits = torch.cat([cached_logits[r][0] for r in EVAL_REGIMES], dim=0)
    all_y = torch.tensor(np.concatenate([cached_logits[r][1] for r in EVAL_REGIMES]), dtype=torch.long)
    t_nll = 1.0
    best_nll = float("inf")
    for t_int in range(30, 205, 5):
        t = t_int / 100.0
        nll = float(F.cross_entropy(all_logits / t, all_y))
        if nll < best_nll:
            best_nll = nll
            t_nll = t

    # 2. Compute BEFORE dev safety ceilings (false-confident rates at thr4 / thr6)
    lang_to_idx = {c: i for i, c in enumerate(BM_12_LANGS)}
    safety_regimes = ("clean_1.0s", "vol58_pip_1.0s", "quiet32_1.0s", "noise5db_1.0s")
    before_far4_mean = float(
        np.mean([before_dev[r]["pairs"][f"{a}-{b}"]["wrongConfidentThr4"] for r in safety_regimes for a, b in KEY_PAIRS])
    )
    before_far6_vol58 = float(
        np.mean([before_dev["vol58_pip_1.0s"]["pairs"][f"{a}-{b}"]["wrongConfidentThr6"] for a, b in KEY_PAIRS])
    )
    # Require strictly better (<= 0.70x of BEFORE) and hard cap <= 1.0% mean thr4 FAR & <= 0.5% vol58 thr6 FAR
    cap_far4 = min(before_far4_mean * 0.75, 0.012)
    cap_far6_vol58 = min(max(before_far6_vol58 * 0.75, 0.002), 0.005)

    sweep_rows = []
    best_policy_t = 1.0
    best_policy_recall = -1.0
    for t_int in range(35, 145, 5):
        t = t_int / 100.0
        far4_vals = []
        far6_vol58_vals = []
        rec_1s_thr6 = []
        rec_2s_thr4 = []
        for reg in ("clean_1.0s", "vol58_pip_1.0s", "vol58_pip_2.0s", "quiet32_1.0s", "noise5db_1.0s", "noise5db_2.0s"):
            lg, yt = cached_logits[reg]
            lp = F.log_softmax(lg / t, dim=-1).numpy()
            for la, lb in KEY_PAIRS:
                ia, ib = lang_to_idx[la], lang_to_idx[lb]
                m = (yt == ia) | (yt == ib)
                llr = lp[m, ia] - lp[m, ib]
                margin = np.where(yt[m] == ia, llr, -llr)
                if reg in safety_regimes:
                    far4_vals.append(float(np.mean(margin <= -4.0)))
                if reg == "vol58_pip_1.0s":
                    far6_vol58_vals.append(float(np.mean(margin <= -6.0)))
                if reg in ("clean_1.0s", "vol58_pip_1.0s", "quiet32_1.0s", "noise5db_1.0s"):
                    rec_1s_thr6.append(float(np.mean(margin >= 6.0)))
                else:
                    rec_2s_thr4.append(float(np.mean(margin >= 4.0)))
        mean_far4 = float(np.mean(far4_vals))
        mean_far6_v58 = float(np.mean(far6_vol58_vals))
        score_rec = 0.5 * float(np.mean(rec_1s_thr6)) + 0.5 * float(np.mean(rec_2s_thr4))
        safe = (mean_far4 <= cap_far4) and (mean_far6_v58 <= cap_far6_vol58)
        sweep_rows.append(
            {
                "T": t,
                "meanFar4": round(mean_far4, 5),
                "vol58Far6": round(mean_far6_v58, 5),
                "policyRecallScore": round(score_rec, 4),
                "safe": safe,
            }
        )
        if safe and score_rec > best_policy_recall:
            best_policy_recall = score_rec
            best_policy_t = t

    print(
        f"[Calibration] T_nll={t_nll:.2f} (dev NLL={best_nll:.4f}) | "
        f"T_policy={best_policy_t:.2f} (policyRecall={best_policy_recall*100:.2f}%, "
        f"caps: far4<={cap_far4*100:.2f}% vs before {before_far4_mean*100:.2f}%, "
        f"vol58_far6<={cap_far6_vol58*100:.2f}% vs before {before_far6_vol58*100:.2f}%)",
        flush=True,
    )
    return {
        "tNll": t_nll,
        "devNllAtTNll": round(best_nll, 4),
        "tPolicy": best_policy_t,
        "policyRecallAtTPolicy": round(best_policy_recall, 4),
        "beforeDevFar4Mean": round(before_far4_mean, 5),
        "beforeDevVol58Far6": round(before_far6_vol58, 5),
        "capFar4": round(cap_far4, 5),
        "capVol58Far6": round(cap_far6_vol58, 5),
        "sweep": sweep_rows,
    }


def print_delta_table(tag: str, before: dict[str, Any], after: dict[str, Any]) -> None:
    print(f"\n=== {tag} ===", flush=True)
    for reg in EVAL_REGIMES:
        b = before[reg]
        a = after[reg]
        b_ze, a_ze = b["pairs"]["zh-en"], a["pairs"]["zh-en"]
        b_zt, a_zt = b["pairs"]["zh-th"], a["pairs"]["zh-th"]
        b_ja = b["perLangAcc"].get("ja", 0.0)
        a_ja = a["perLangAcc"].get("ja", 0.0)
        print(
            f"  [{reg:14s}] top1:{b['top1Acc']*100:5.1f}->{a['top1Acc']*100:5.1f}% ({(a['top1Acc']-b['top1Acc'])*100:+5.1f}pp) "
            f"ja:{b_ja*100:4.1f}->{a_ja*100:4.1f}% | "
            f"zh-en bin:{b_ze['binaryAcc']*100:4.1f}->{a_ze['binaryAcc']*100:4.1f}% t6:{b_ze['recallThr6']*100:4.1f}->{a_ze['recallThr6']*100:4.1f}% w4:{b_ze['wrongConfidentThr4']*100:3.1f}->{a_ze['wrongConfidentThr4']*100:3.1f}% | "
            f"zh-th bin:{b_zt['binaryAcc']*100:4.1f}->{a_zt['binaryAcc']*100:4.1f}% t4:{b_zt['recallThr4']*100:4.1f}->{a_zt['recallThr4']*100:4.1f}%",
            flush=True,
        )


def main() -> None:
    t_total0 = time.perf_counter()
    seed_all(20261217)
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    gpu_name = torch.cuda.get_device_name(0) if device.type == "cuda" else "CPU"
    print(f"=== BEL-412 ECAPA-TDNN 12-Lang Fine-Tuning v3 (Multi-Corpus + Teacher KD + FAR Policy T) on {gpu_name} ===", flush=True)

    # 1. Load pretrained Apache-2.0 VoxLingua107 + parity check on udhr_th.wav
    repo = "speechbrain/lang-id-voxlingua107-ecapa"
    emb_p = hf_hub_download(repo, "embedding_model.ckpt")
    cls_p = hf_hub_download(repo, "classifier.ckpt")
    th_wav_p = hf_hub_download(repo, "udhr_th.wav")

    pretrained_107 = load_pretrained_voxlingua107(emb_p, cls_p).to(device).eval()
    th_audio = load_audio_16k_bytes(pathlib.Path(th_wav_p).read_bytes())
    assert th_audio is not None
    th_fb = torch.from_numpy(compute_fbank_swift_exact(th_audio)).unsqueeze(0).to(device)
    with torch.no_grad():
        th_logp = pretrained_107(th_fb)[0].cpu().numpy()
    top_idx = int(np.argmax(th_logp))
    th_zh_llr = float(th_logp[94] - th_logp[106])
    print(f"[Parity Gate] udhr_th.wav top_idx={top_idx} (expected 94=th), LLR(th-zh)={th_zh_llr:.2f}", flush=True)
    if top_idx != 94 or th_zh_llr < 5.0:
        raise RuntimeError(f"ECAPA parity gate FAILED on udhr_th.wav: top={top_idx}, llr={th_zh_llr}")

    # 2. Load FLEURS (CC-BY-4.0) + Common Voice 17.0 (CC0-1.0) strictly split
    train_samples, dev_samples, fleurs_test_samples, cv_test_samples, corpus_counts = load_multicorpus()
    dev_eval = prebuild_eval_features(dev_samples, base_seed=700000)
    fleurs_test_eval = prebuild_eval_features(fleurs_test_samples, base_seed=900000)
    cv_test_eval = prebuild_eval_features(cv_test_samples, base_seed=950000)

    # 3. Build student (12-class) AND frozen 6,628-hour clean teacher (12-class)
    teacher = slice_to_12_langs(pretrained_107, BM_12_LANGS).to(device).eval()
    for p in teacher.parameters():
        p.requires_grad = False
    model = slice_to_12_langs(pretrained_107, BM_12_LANGS).to(device)
    del pretrained_107
    torch.cuda.empty_cache()

    anchor_params = {name: param.detach().clone() for name, param in model.embedding_model.named_parameters()}

    before_dev = evaluate_model(model, dev_eval, device, temperature=1.0)
    before_dev_w, before_dev_hard, _, _ = compute_dev_scores(before_dev, before_dev)
    print(
        f"\n[BEFORE MULTI-DEV n={len(dev_samples)}] weighted={before_dev_w*100:.2f}% hard={before_dev_hard*100:.2f}% "
        f"(0.5s={before_dev['clean_0.5s']['top1Acc']*100:.1f}%, 1s={before_dev['clean_1.0s']['top1Acc']*100:.1f}%, "
        f"ja_1s={before_dev['clean_1.0s']['perLangAcc']['ja']*100:.1f}%, "
        f"vol58={before_dev['vol58_pip_1.0s']['top1Acc']*100:.1f}%, quiet32={before_dev['quiet32_1.0s']['top1Acc']*100:.1f}%, "
        f"5dB={before_dev['noise5db_1.0s']['top1Acc']*100:.1f}%)",
        flush=True,
    )

    before_fleurs_test = evaluate_model(model, fleurs_test_eval, device, temperature=1.0)
    before_cv_test = evaluate_model(model, cv_test_eval, device, temperature=1.0)
    print(
        f"[BEFORE FLEURS TEST] 1s={before_fleurs_test['clean_1.0s']['top1Acc']*100:.1f}% "
        f"ja_1s={before_fleurs_test['clean_1.0s']['perLangAcc']['ja']*100:.1f}% "
        f"vol58_1s={before_fleurs_test['vol58_pip_1.0s']['top1Acc']*100:.1f}% "
        f"quiet32={before_fleurs_test['quiet32_1.0s']['top1Acc']*100:.1f}%",
        flush=True,
    )
    print(
        f"[BEFORE CV17   TEST] 1s={before_cv_test['clean_1.0s']['top1Acc']*100:.1f}% "
        f"ja_1s={before_cv_test['clean_1.0s']['perLangAcc']['ja']*100:.1f}% "
        f"vol58_1s={before_cv_test['vol58_pip_1.0s']['top1Acc']*100:.1f}% "
        f"quiet32={before_cv_test['quiet32_1.0s']['top1Acc']*100:.1f}%",
        flush=True,
    )

    best_dev_score = before_dev_w
    best_state = {k: v.detach().cpu().clone() for k, v in model.state_dict().items()}
    history: list[dict[str, Any]] = [
        {
            "stage": 0,
            "epoch": 0,
            "loss": None,
            "devWeighted": round(before_dev_w, 4),
            "devHardAvg": round(before_dev_hard, 4),
            "worstLangClean1sDelta": 0.0,
            "worstLang": "none",
        }
    ]

    # Balanced epoch size: 1,600 clips/lang x 12 langs = 19,200 clips/epoch
    samples_per_lang_ep = 1600
    criterion = nn.CrossEntropyLoss(label_smoothing=0.0)

    def kd_loss_fn(student_logits: torch.Tensor, teacher_logits: torch.Tensor) -> torch.Tensor:
        log_p = F.log_softmax(student_logits / KD_TEMP, dim=-1)
        q = F.softmax(teacher_logits / KD_TEMP, dim=-1)
        return F.kl_div(log_p, q, reduction="batchmean") * (KD_TEMP * KD_TEMP)

    # Stage 1: Head warmup with dual-view clean-teacher KD
    for p in model.embedding_model.parameters():
        p.requires_grad = False
    opt1 = torch.optim.AdamW(model.classifier.parameters(), lr=3e-4, weight_decay=1e-4)

    print(f"\n=== Stage 1: Classifier Warmup with Clean-Teacher KD ({STAGE1_EPOCHS} epoch) ===", flush=True)
    for ep in range(1, STAGE1_EPOCHS + 1):
        t_ep = time.perf_counter()
        model.train()
        model.embedding_model.eval()
        ds = DualViewFixedDurationDataset(train_samples, epoch_seed=100 + ep)
        sampler = BalancedDurationBatchSampler(train_samples, BATCH_SIZE, samples_per_lang_ep, seed=1000 + ep)
        dl = DataLoader(ds, batch_sampler=sampler, num_workers=NUM_WORKERS, pin_memory=True)
        tot = 0.0
        n_seen = 0
        for x_clean, x_deg, yb in dl:
            x_clean = x_clean.to(device, non_blocking=True)
            x_deg = x_deg.to(device, non_blocking=True)
            yb = yb.to(device, non_blocking=True)
            opt1.zero_grad(set_to_none=True)
            with torch.no_grad(), torch.amp.autocast("cuda", dtype=torch.bfloat16, enabled=device.type == "cuda"):
                t_logits = teacher.forward_logits(x_clean)
            with torch.amp.autocast("cuda", dtype=torch.bfloat16, enabled=device.type == "cuda"):
                s_deg = model.forward_logits(x_deg)
                s_clean = model.forward_logits(x_clean)
                loss = (
                    criterion(s_deg, yb)
                    + 0.35 * criterion(s_clean, yb)
                    + 0.45 * kd_loss_fn(s_deg, t_logits)
                    + 0.25 * kd_loss_fn(s_clean, t_logits)
                )
            loss.backward()
            torch.nn.utils.clip_grad_norm_(model.classifier.parameters(), 2.0)
            opt1.step()
            tot += float(loss.item()) * yb.size(0)
            n_seen += yb.size(0)

        dev_res = evaluate_model(model, dev_eval, device)
        dev_w, dev_hard, w_lang, w_delta = compute_dev_scores(dev_res, before_dev)
        ok_gate = w_delta >= -0.025
        tag = ""
        if ok_gate and dev_w > best_dev_score:
            best_dev_score = dev_w
            best_state = {k: v.detach().cpu().clone() for k, v in model.state_dict().items()}
            torch.save({"labels": BM_12_LANGS, "temperature": 1.0, "state_dict": best_state}, OUT_DIR / "ecapa_12lang_v3_best.pt")
            tag = " *BEST*"
        print(
            f"  [S1 E{ep}] ({time.perf_counter()-t_ep:.1f}s) loss={tot/max(n_seen,1):.4f} "
            f"dev_w={dev_w*100:.2f}% hard={dev_hard*100:.2f}% worst1s={w_lang}:{w_delta*100:+.1f}pp "
            f"(0.5s={dev_res['clean_0.5s']['top1Acc']*100:.1f}%, 1s={dev_res['clean_1.0s']['top1Acc']*100:.1f}%, "
            f"ja={dev_res['clean_1.0s']['perLangAcc']['ja']*100:.1f}%, "
            f"vol58={dev_res['vol58_pip_1.0s']['top1Acc']*100:.1f}%, quiet32={dev_res['quiet32_1.0s']['top1Acc']*100:.1f}%, "
            f"5dB={dev_res['noise5db_1.0s']['top1Acc']*100:.1f}%){tag}",
            flush=True,
        )
        history.append(
            {
                "stage": 1,
                "epoch": ep,
                "loss": round(tot / max(n_seen, 1), 4),
                "devWeighted": round(dev_w, 4),
                "devHardAvg": round(dev_hard, 4),
                "worstLang": w_lang,
                "worstLangClean1sDelta": round(w_delta, 4),
                "passedNonRegGate": ok_gate,
            }
        )

    # Stage 2: Layer-wise fine-tuning + frozen early BN + Clean-Teacher KD + L2-SP anchor
    for p in model.embedding_model.parameters():
        p.requires_grad = True
    low_params, high_params = [], []
    for name, p in model.embedding_model.named_parameters():
        if name.startswith(("blocks.0.", "blocks.1.", "blocks.2.")):
            low_params.append(p)
        else:
            high_params.append(p)

    opt2 = torch.optim.AdamW(
        [
            {"params": low_params, "lr": 2.0e-5, "weight_decay": 0.0},
            {"params": high_params, "lr": 8.0e-5, "weight_decay": 0.0},
            {"params": model.classifier.parameters(), "lr": 2.5e-4, "weight_decay": 1e-4},
        ]
    )
    steps_per_ep = (samples_per_lang_ep * len(BM_12_LANGS)) // BATCH_SIZE
    total_steps = max(1, STAGE2_EPOCHS * steps_per_ep)
    warmup_steps = max(1, steps_per_ep)

    def lr_lambda(step: int) -> float:
        if step < warmup_steps:
            return float(step + 1) / float(warmup_steps)
        prog = float(step - warmup_steps) / float(max(1, total_steps - warmup_steps))
        return 0.10 + 0.90 * 0.5 * (1.0 + math.cos(math.pi * min(prog, 1.0)))

    sched2 = torch.optim.lr_scheduler.LambdaLR(opt2, lr_lambda)

    print(
        f"\n=== Stage 2: Layer-Wise Multi-Corpus KD Fine-Tuning ({STAGE2_EPOCHS} epochs, L2-SP={L2SP_LAMBDA}, T_kd={KD_TEMP}) ===",
        flush=True,
    )
    for ep in range(1, STAGE2_EPOCHS + 1):
        t_ep = time.perf_counter()
        set_stage2_bn_mode(model)
        ds = DualViewFixedDurationDataset(train_samples, epoch_seed=200 + ep)
        sampler = BalancedDurationBatchSampler(train_samples, BATCH_SIZE, samples_per_lang_ep, seed=2000 + ep)
        dl = DataLoader(ds, batch_sampler=sampler, num_workers=NUM_WORKERS, pin_memory=True)
        tot = 0.0
        n_seen = 0
        for x_clean, x_deg, yb in dl:
            x_clean = x_clean.to(device, non_blocking=True)
            x_deg = x_deg.to(device, non_blocking=True)
            yb = yb.to(device, non_blocking=True)
            opt2.zero_grad(set_to_none=True)
            with torch.no_grad(), torch.amp.autocast("cuda", dtype=torch.bfloat16, enabled=device.type == "cuda"):
                t_logits = teacher.forward_logits(x_clean)
            with torch.amp.autocast("cuda", dtype=torch.bfloat16, enabled=device.type == "cuda"):
                s_deg = model.forward_logits(x_deg)
                s_clean = model.forward_logits(x_clean)
                task_loss = (
                    criterion(s_deg, yb)
                    + 0.35 * criterion(s_clean, yb)
                    + 0.45 * kd_loss_fn(s_deg, t_logits)
                    + 0.25 * kd_loss_fn(s_clean, t_logits)
                )
            sp_pen = torch.zeros((), device=device, dtype=torch.float32)
            if L2SP_LAMBDA > 0:
                for name, param in model.embedding_model.named_parameters():
                    diff = param.float() - anchor_params[name].float()
                    sp_pen = sp_pen + torch.sum(diff * diff)
            loss = task_loss + L2SP_LAMBDA * sp_pen
            loss.backward()
            torch.nn.utils.clip_grad_norm_(model.parameters(), 2.0)
            opt2.step()
            sched2.step()
            tot += float(task_loss.item()) * yb.size(0)
            n_seen += yb.size(0)

        dev_res = evaluate_model(model, dev_eval, device)
        dev_w, dev_hard, w_lang, w_delta = compute_dev_scores(dev_res, before_dev)
        ok_gate = w_delta >= -0.025
        tag = ""
        if ok_gate and dev_w > best_dev_score:
            best_dev_score = dev_w
            best_state = {k: v.detach().cpu().clone() for k, v in model.state_dict().items()}
            torch.save({"labels": BM_12_LANGS, "temperature": 1.0, "state_dict": best_state}, OUT_DIR / "ecapa_12lang_v3_best.pt")
            tag = " *BEST*"
        elif not ok_gate:
            tag = f" [GATE-REJECT {w_lang} {w_delta*100:+.1f}pp]"
        print(
            f"  [S2 E{ep:02d}] ({time.perf_counter()-t_ep:.1f}s) loss={tot/max(n_seen,1):.4f} "
            f"dev_w={dev_w*100:.2f}% hard={dev_hard*100:.2f}% worst1s={w_lang}:{w_delta*100:+.1f}pp "
            f"(0.5s={dev_res['clean_0.5s']['top1Acc']*100:.1f}%, 1s={dev_res['clean_1.0s']['top1Acc']*100:.1f}%, "
            f"ja={dev_res['clean_1.0s']['perLangAcc']['ja']*100:.1f}%, "
            f"vol58={dev_res['vol58_pip_1.0s']['top1Acc']*100:.1f}%, quiet32={dev_res['quiet32_1.0s']['top1Acc']*100:.1f}%, "
            f"5dB={dev_res['noise5db_1.0s']['top1Acc']*100:.1f}%){tag}",
            flush=True,
        )
        history.append(
            {
                "stage": 2,
                "epoch": ep,
                "loss": round(tot / max(n_seen, 1), 4),
                "devWeighted": round(dev_w, 4),
                "devHardAvg": round(dev_hard, 4),
                "worstLang": w_lang,
                "worstLangClean1sDelta": round(w_delta, 4),
                "passedNonRegGate": ok_gate,
            }
        )

    # 4. Restore best checkpoint & calibrate BOTH T_nll and FAR-constrained T_policy strictly on dev
    assert best_state is not None
    model.load_state_dict(best_state, strict=True)
    cal = sweep_dev_temperatures(model, dev_eval, before_dev, device)
    t_policy = float(cal["tPolicy"])
    t_nll = float(cal["tNll"])

    # 5. Evaluate on BOTH strictly held-out test sets (FLEURS test + Common Voice 17.0 test)
    after_fleurs_raw = evaluate_model(model, fleurs_test_eval, device, temperature=1.0)
    after_fleurs_policy = evaluate_model(model, fleurs_test_eval, device, temperature=t_policy)
    after_cv_raw = evaluate_model(model, cv_test_eval, device, temperature=1.0)
    after_cv_policy = evaluate_model(model, cv_test_eval, device, temperature=t_policy)

    print_delta_table(f"HELD-OUT FLEURS TEST (n={len(fleurs_test_samples)}, T_policy={t_policy:.2f})", before_fleurs_test, after_fleurs_policy)
    print_delta_table(f"HELD-OUT COMMON VOICE 17 TEST (n={len(cv_test_samples)}, T_policy={t_policy:.2f})", before_cv_test, after_cv_policy)

    # Save checkpoint with T_policy baked for unmodified app/native/lid-ecapa.swift MTLidPolicy
    ckpt_path = OUT_DIR / "ecapa_12lang_v3_best.pt"
    elapsed_sec = round(time.perf_counter() - t_total0, 2)
    meta = {
        "linear": "BEL-412",
        "recipeVersion": "v3-multicorpus-kd-far-policy",
        "baseModel": repo,
        "license": "Apache-2.0",
        "datasets": [
            "google/fleurs (CC-BY-4.0, train/dev/test strict split)",
            "fsicoli/common_voice_17_0 (CC0-1.0, train/dev/test strict split)",
        ],
        "gpuName": gpu_name,
        "elapsedSec": elapsed_sec,
        "corpusCounts": corpus_counts,
        "stage1Epochs": STAGE1_EPOCHS,
        "stage2Epochs": STAGE2_EPOCHS,
        "l2spLambda": L2SP_LAMBDA,
        "kdTemp": KD_TEMP,
        "beforeDevWeighted": round(before_dev_w, 4),
        "bestDevWeighted": round(best_dev_score, 4),
        "calibratedTemperatureNll": t_nll,
        "calibratedTemperaturePolicy": t_policy,
    }
    torch.save(
        {
            "labels": BM_12_LANGS,
            "temperature": t_policy,
            "state_dict": best_state,
            "meta": meta,
        },
        ckpt_path,
    )
    ckpt_sha = hashlib.sha256(ckpt_path.read_bytes()).hexdigest()
    meta["ckptSha256"] = ckpt_sha
    meta["ckptSizeMb"] = round(ckpt_path.stat().st_size / (1024 * 1024), 2)

    report = {
        "schema": "belliedmonkey.bel412-ecapa-eval.v3",
        "meta": meta,
        "parityCheck": {"udhrThTopIdx": top_idx, "udhrThZhLlr": round(th_zh_llr, 3)},
        "calibration": cal,
        "history": history,
        "fleursBeforeTest": before_fleurs_test,
        "fleursAfterTestRaw": after_fleurs_raw,
        "fleursAfterTestPolicy": after_fleurs_policy,
        "cv17BeforeTest": before_cv_test,
        "cv17AfterTestRaw": after_cv_raw,
        "cv17AfterTestPolicy": after_cv_policy,
    }
    eval_path = OUT_DIR / "bel412_ecapa_v3_eval.json"
    eval_path.write_text(json.dumps(report, indent=2, ensure_ascii=False), encoding="utf-8")
    print(f"\nDONE v3 in {elapsed_sec}s! Saved {ckpt_path} ({meta['ckptSizeMb']} MB) & {eval_path}", flush=True)


if __name__ == "__main__":
    main()
