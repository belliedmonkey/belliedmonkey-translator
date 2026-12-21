#!/usr/bin/env python3
"""BEL-473 (Tier 2B): SenseVoice-Small v5.1 Colab L4 Trainer.

Upgrades BEL-461 v5 (`eval/colab/bel461/train_sensevoice_v5_colab.py`) to beat BOTH
BEL-413 v4 (monolingual FLEURS 5-lang champion) AND BEL-461 v5 (silenceGuard 20/20 +
ASCEND(auto) champion) while keeping 100% commercial-clean HuggingFace CDN sources
(ZERO throttled `openslr.org` downloads, ZERO DEMAND CC-BY-SA, ZERO ASCEND in training):

  Upgrade 1 — Fast HF CDN Real Acoustic Pool (Zero `openslr.org`):
    - Real `MIT IR Survey` (`CC-BY-4.0`) loaded directly from fast HuggingFace CDN
      (`davidscripka/MIT_environmental_impulse_responses`, ~8.4 MB parquet / 271 16kHz WAVs,
      strictly zero-delay direct-path peak aligned), with graceful fallback to precomputed
      high-order `pyroomacoustics` (`MIT`) shoebox RIRs and `augmentations.py` RIRs.
    - Dynamic 2–6 speaker multilingual babble synthesized on-the-fly directly from the loaded
      commercial-clean `FLEURS` / `CV17` / `AISHELL-1` / `LibriSpeech` speech pool.
    - Real ambient spectral noise (`hvac` / `pink` / `brown` / `road` / `babble` / `music`,
      plus optional local `--noise-dir`) and speakerphone bandpass + gentle EQ matching `v4`'s
      exact 8-factor compound degradation.

  Upgrade 2 — Balanced 3-Epoch Curriculum + Batch-Fraction Normalized Losses:
    - `3 epochs x 18,000 samples/epoch` (`54,000` total; cosine LR + warmed EMA + mega-batch
      length-bucketed batching for ~2x faster L4 GPU throughput):
        * `80%` monolingual 5-lang (`zh/en/ja/ko/yue` with 20% clean-anchor preservation +
          frozen clean-teacher alignment-free Sequence CTC + 0.55 cosine pin)
        * `17%` dual-prefix `ZH+EN` code-switching (`50% <|auto|> + 50% <|zh|>`, 60% 3-seg
          intra-utterance + 40% 2-seg inter-utterance, gold CTC with clean ITN normalization)
        * `3%` `<|nospeech|>` silence/ambient-noise negative supervision (all-frame blank(0)
          CE + `<|nospeech|>` prefix-0 supervision; strictly non-speech / distant murmur)
    - Fixes `v5`'s unnormalized subset-mean gradient blowup by scaling `mono`, `cs_gold`, and
      `nospeech` losses by their exact batch fraction (`n_kind / batch_size`), preventing
      CS/nospeech batches from starving monolingual acoustic adaptation or hurting `vol38`.

  Upgrade 3 — Joint Multi-Objective Best-Checkpoint Gate:
    - Evaluates `raw` and `ema` after each epoch on pure `FLEURS dev` (raw + OpenCC `t2s`
      calibrated `yue`), zero-shot read-only `CAiRE/ASCEND` validation (`auto` hint), and
      BOTH `silenceGuardZh` & `silenceGuardAuto` (20 clips each).
    - Selects best checkpoint ONLY among candidates with `silenceGuardZh >= 0.95` and
      `silenceGuardAuto >= 0.95` (plus clean parity guard), minimizing:
          `0.65 * fleurs_calibrated_vol38 + 0.35 * ascend_auto_vol38`

  Upgrade 4 — Drop-in SherpaOnnxC Export + Full Eval + Zero Gitleaks Hygiene:
    - Exports zero-Swift-code-change `model.int8.onnx` (`QUInt8` dynamic quantization),
      `tokens.txt`, and `SHA256SUMS`.
    - Runs full parallelized CPU `sherpa_onnx` INT8 evaluation (`FLEURS 5-lang` + OpenCC
      `t2s` calibrated `yue` + `CV17 5-lang` + zero-shot `ASCEND zh/auto` + `BM-M3-6` +
      optional `CONV12` + `silenceGuard zh/auto`) and writes `bel473_sensevoice_v51_eval.json`
      with `vocabFileSha256`.
"""

from __future__ import annotations

import argparse
import collections
import copy
import csv
import hashlib
import io
import json
import math
import os
import pathlib
import random
import re
import sys
import tarfile
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from typing import Any, Iterator

os.environ.setdefault("HF_HUB_DISABLE_IMPLICIT_TOKEN", "1")
os.environ.setdefault("HF_HUB_DISABLE_XET", "1")

import numpy as np
import onnx
import pyarrow.parquet as pq
import soundfile as sf
import torch
import torch.nn as nn
import torch.nn.functional as F
from funasr.models.sense_voice.model import SenseVoiceSmall
from funasr.models.transformer.utils.nets_utils import make_pad_mask
from huggingface_hub import (
    HfApi,
    hf_hub_download,
    snapshot_download,
)
from onnxruntime.quantization import (
    QuantType,
    quantize_dynamic,
)
from scipy.signal import resample_poly
from torch.utils.data import (
    DataLoader,
    Dataset,
    Sampler,
)

COLAB_ROOT = pathlib.Path(__file__).resolve().parent.parent
SV_COMMON_DIR = COLAB_ROOT / "sensevoice_asr"
if str(COLAB_ROOT) not in sys.path:
    sys.path.insert(0, str(COLAB_ROOT))
if str(SV_COMMON_DIR) not in sys.path:
    sys.path.insert(0, str(SV_COMMON_DIR))

import augmentations as aug  # noqa: E402
import check_license  # noqa: E402
import metrics as met  # noqa: E402
from sensevoice_frontend import (  # noqa: E402
    extract_fbank_lfr_cmvn,
    load_cmvn,
)
import sherpa_onnx  # noqa: E402

SR = 16000
MAX_WAV_SEC = 13.0
DEFAULT_MANIFEST = COLAB_ROOT / "manifests" / "bel473-sensevoice-v51-train.json"

# SenseVoice embedding query IDs (model.embed)
LID_ID = {"auto": 0, "zh": 3, "en": 4, "yue": 7, "ja": 11, "ko": 12, "nospeech": 13}
TN_WITH_ITN = 14
TN_WITHOUT_ITN = 15

# SenseVoice vocabulary output IDs (tokens.txt, 25055 entries)
TOK_ZH = 24884
TOK_EN = 24885
TOK_YUE = 24888
TOK_JA = 24892
TOK_KO = 24896
TOK_NOSPEECH = 24992
TOK_SPEECH = 24993
TOK_NEUTRAL = 25004
TOK_EMO_UNK = 25009
TOK_WITH_ITN = 25016
TOK_WITHOUT_ITN = 25017
TOK_EVENT_UNK = 25019

LANG_TO_PREF0 = {
    "zh": TOK_ZH,
    "en": TOK_EN,
    "yue": TOK_YUE,
    "ja": TOK_JA,
    "ko": TOK_KO,
}

FLEURS_CFG = {
    "zh": "cmn_hans_cn",
    "en": "en_us",
    "ja": "ja_jp",
    "ko": "ko_kr",
    "yue": "yue_hant_hk",
}

# Commercial-clean Common Voice 17 (CC0-1.0); balanced yue + zh-HK so FLEURS yue stays ~40% of yue pool
CV17_TRAIN_SOURCES: list[tuple[str, str, int]] = [
    ("zh", "zh-CN", 2000),
    ("en", "en", 2000),
    ("ja", "ja", 1000),
    ("ko", "ko", 1000),
    ("yue", "yue", 1500),
    ("yue", "zh-HK", 1000),
]
CV17_TEST_CFG = {"zh": "zh-CN", "en": "en", "ja": "ja", "ko": "ko", "yue": "yue"}
BM_M3_ASCEND_IDS = {"00004", "00009", "00028", "00055", "00066", "00068"}

HF_MIT_RIR_REPO = "davidscripka/MIT_environmental_impulse_responses"
HF_SENSEVOICE_REPO = "FunAudioLLM/SenseVoiceSmall"
HF_SHIPPED_SHERPA_REPO = "csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17"
OPENCC_TS_URL = "https://raw.githubusercontent.com/BYVoid/OpenCC/master/data/dictionary/TSCharacters.txt"

_NO_ITN_PUNCT_RE = re.compile(r"[^\w\s\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff']")
_MULTI_SPACE_RE = re.compile(r"\s+")

# Reference targets (BEL-413 v4 + BEL-461 v5) for post-eval report
V4_FLEURS_TARGETS = {
    "clean": 15.06,
    "vol58_pip": 20.89,
    "vol38_quiet": 25.73,
    "noise5db_babble": 20.82,
}
V5_ASCEND_TARGETS = {
    "auto_clean": 16.52,
    "auto_vol58_pip": 29.85,
    "auto_vol38_quiet": 37.55,
    "zh_clean": 15.38,
    "zh_vol58_pip": 28.81,
    "zh_vol38_quiet": 35.81,
}


@dataclass
class Utterance:
    uid: str
    lang: str
    text: str
    wav: np.ndarray
    has_itn: bool
    source: str


def seed_all(seed: int = 20261221) -> None:
    random.seed(seed)
    np.random.seed(seed)
    torch.manual_seed(seed)
    if torch.cuda.is_available():
        torch.cuda.manual_seed_all(seed)


def _env_or(primary: str, fallback: str, default: str) -> str:
    return os.environ.get(primary) or os.environ.get(fallback) or default


# ---------------------------------------------------------------------------
# OpenCC t2s converter (opencc library or official Apache-2.0 TSCharacters.txt)
# ---------------------------------------------------------------------------
class OpenCCT2S:
    def __init__(self, cache_dir: pathlib.Path) -> None:
        self._converter = None
        self._table: dict[int, str] = {}
        try:
            import opencc  # type: ignore

            self._converter = opencc.OpenCC("t2s")
            print("[OpenCC] using opencc Python package (t2s)", flush=True)
            return
        except Exception:
            pass

        ts_path = pathlib.Path(
            _env_or("BEL473_OPENCC_TS", "BEL461_OPENCC_TS", str(cache_dir / "TSCharacters.txt"))
        )
        if not ts_path.exists():
            ts_path.parent.mkdir(parents=True, exist_ok=True)
            try:
                urllib.request.urlretrieve(OPENCC_TS_URL, str(ts_path))
            except Exception as exc:
                print(
                    f"[OpenCC] WARNING: failed to fetch TSCharacters.txt ({exc}); t2s fallback is identity",
                    flush=True,
                )
                return
        for line in ts_path.read_text(encoding="utf-8").splitlines():
            s = line.strip()
            if not s or s.startswith("#"):
                continue
            parts = s.split("\t")
            if len(parts) >= 2 and len(parts[0]) == 1:
                self._table[ord(parts[0])] = parts[1].split()[0]
        print(f"[OpenCC] loaded TSCharacters.txt ({len(self._table)} char mappings)", flush=True)

    def convert(self, text: str) -> str:
        if not text:
            return ""
        if self._converter is not None:
            return self._converter.convert(text)
        return text.translate(self._table) if self._table else text


def normalize_no_itn_text(text: str) -> str:
    """Strip punctuation and lowercase ASCII so WITHOUT_ITN gold targets stay format-consistent."""
    cleaned = _NO_ITN_PUNCT_RE.sub(" ", text).replace("_", " ")
    cleaned = _MULTI_SPACE_RE.sub(" ", cleaned).strip()
    return cleaned.lower()


def decode_audio_16k(
    raw: bytes,
    min_sec: float = 0.35,
    max_sec: float = MAX_WAV_SEC,
) -> np.ndarray | None:
    try:
        audio, sr = sf.read(io.BytesIO(raw), dtype="float32")
        if audio.ndim > 1:
            audio = audio.mean(axis=1)
        if sr != SR:
            g = math.gcd(int(sr), SR)
            audio = resample_poly(audio, SR // g, int(sr) // g).astype(np.float32)
        dur = len(audio) / float(SR)
        if dur < min_sec or dur > max_sec:
            return None
        if float(np.sqrt(np.mean(audio ** 2) + 1e-12)) < 1e-4:
            return None
        return np.clip(audio, -1.0, 1.0).astype(np.float32)
    except Exception:
        return None


def ensure_base_artifacts(sv_dir: pathlib.Path, shipped_dir: pathlib.Path) -> None:
    """Auto-stage FunAudioLLM/SenseVoiceSmall & shipped sherpa-onnx metadata from HF CDN if missing."""
    if not (sv_dir / "model.pt").exists():
        print(f"[STAGE] Downloading {HF_SENSEVOICE_REPO} -> {sv_dir} ...", flush=True)
        sv_dir.mkdir(parents=True, exist_ok=True)
        snapshot_download(HF_SENSEVOICE_REPO, local_dir=str(sv_dir))

    if not (shipped_dir / "model.int8.onnx").exists() or not (shipped_dir / "tokens.txt").exists():
        print(f"[STAGE] Downloading shipped sherpa metadata from {HF_SHIPPED_SHERPA_REPO} -> {shipped_dir} ...", flush=True)
        shipped_dir.mkdir(parents=True, exist_ok=True)
        for fname in ("model.int8.onnx", "tokens.txt"):
            dst = shipped_dir / fname
            if not dst.exists():
                hf_hub_download(HF_SHIPPED_SHERPA_REPO, filename=fname, local_dir=str(shipped_dir))


# ---------------------------------------------------------------------------
# Commercial-clean corpus loaders (HF CDN only — ZERO openslr.org tarballs)
# ---------------------------------------------------------------------------
def load_fleurs_split(lang: str, split: str, max_items: int, shuffle: bool) -> list[Utterance]:
    cfg = FLEURS_CFG[lang]
    tsv_path = hf_hub_download("google/fleurs", f"data/{cfg}/{split}.tsv", repo_type="dataset")
    tar_path = hf_hub_download("google/fleurs", f"data/{cfg}/audio/{split}.tar.gz", repo_type="dataset")
    fname_to_text: dict[str, str] = {}
    with open(tsv_path, "r", encoding="utf-8") as f:
        for line in f:
            parts = line.rstrip("\n").split("\t")
            if len(parts) >= 3 and parts[1].endswith(".wav") and parts[2].strip():
                fname_to_text[parts[1]] = parts[2].strip()
    with tarfile.open(tar_path, "r:gz") as tf:
        members = [m for m in tf.getmembers() if m.isfile() and os.path.basename(m.name) in fname_to_text]
        members.sort(key=lambda m: m.name)
        want = min(len(members), int(max_items * 1.35) + 32)
        if shuffle:
            rng = random.Random(f"bel473-fleurs-{lang}-{split}")
            chosen = rng.sample(members, want)
            chosen.sort(key=lambda m: m.offset)
            rank_map = None
        else:
            prefix = members[:want]
            rank_map = {m.name: i for i, m in enumerate(prefix)}
            chosen = sorted(prefix, key=lambda m: m.offset)
        extracted: list[tuple[int, Utterance]] = []
        for idx_i, m in enumerate(chosen):
            ef = tf.extractfile(m)
            if ef is None:
                continue
            wav = decode_audio_16k(ef.read())
            if wav is None:
                continue
            bn = os.path.basename(m.name)
            utt = Utterance(f"fleurs_{lang}_{split}_{bn}", lang, fname_to_text[bn], wav, True, "fleurs")
            extracted.append((idx_i if rank_map is None else rank_map[m.name], utt))
            if rank_map is None and len(extracted) >= max_items:
                break
        if rank_map is not None:
            extracted.sort(key=lambda x: x[0])
        items = [u for _, u in extracted[:max_items]]
    print(f"  [FLEURS] {lang}/{split}: {len(items)} utts", flush=True)
    return items


def load_cv17_locale(target_lang: str, cv_locale: str, split: str, max_items: int) -> list[Utterance]:
    try:
        tsv_path = hf_hub_download("fsicoli/common_voice_17_0", f"transcript/{cv_locale}/{split}.tsv", repo_type="dataset")
        tar_path = hf_hub_download(
            "fsicoli/common_voice_17_0",
            f"audio/{cv_locale}/{split}/{cv_locale}_{split}_0.tar",
            repo_type="dataset",
        )
    except Exception as exc:
        print(f"  [CV17]   SKIP {cv_locale}/{split}: {exc}", flush=True)
        return []
    fname_to_text: dict[str, str] = {}
    with open(tsv_path, "r", encoding="utf-8") as f:
        for row in csv.DictReader(f, delimiter="\t"):
            p = (row.get("path") or "").strip()
            s = (row.get("sentence") or "").strip()
            if p and s:
                fname_to_text[os.path.basename(p)] = s
    items: list[Utterance] = []
    with tarfile.open(tar_path, "r") as tf:
        members = [m for m in tf.getmembers() if m.isfile() and os.path.basename(m.name) in fname_to_text]
        members.sort(key=lambda m: m.name)
        rng = random.Random(f"bel473-cv17-{cv_locale}-{split}")
        want = min(len(members), int(max_items * 1.4) + 32)
        chosen = rng.sample(members, want)
        chosen.sort(key=lambda m: m.offset)
        for m in chosen:
            if len(items) >= max_items:
                break
            ef = tf.extractfile(m)
            if ef is None:
                continue
            wav = decode_audio_16k(ef.read(), min_sec=0.35, max_sec=MAX_WAV_SEC)
            if wav is None:
                continue
            bn = os.path.basename(m.name)
            items.append(
                Utterance(f"cv17_{cv_locale}_{split}_{bn}", target_lang, fname_to_text[bn], wav, True, f"cv17_{cv_locale}")
            )
    print(f"  [CV17]   {cv_locale}->{target_lang}/{split}: {len(items)} utts", flush=True)
    return items


def load_aishell1_train(num_speakers: int = 24, max_items: int = 7500) -> list[Utterance]:
    tx_path = hf_hub_download("AISHELL/AISHELL-1", "data_aishell/transcript/aishell_transcript_v0.8.txt", repo_type="dataset")
    uid_to_text: dict[str, str] = {}
    with open(tx_path, "r", encoding="utf-8") as f:
        for line in f:
            parts = line.strip().split()
            if len(parts) >= 2:
                uid_to_text[parts[0]] = "".join(parts[1:])
    spk_ids = [f"S{i:04d}" for i in range(2, 2 + num_speakers)]

    def _load_spk(spk: str) -> list[Utterance]:
        out: list[Utterance] = []
        try:
            tp = hf_hub_download("AISHELL/AISHELL-1", f"data_aishell/wav/{spk}.tar.gz", repo_type="dataset")
        except Exception:
            return out
        with tarfile.open(tp, "r:gz") as tf:
            for m in tf.getmembers():
                if not m.isfile() or not m.name.endswith(".wav"):
                    continue
                uid = os.path.splitext(os.path.basename(m.name))[0]
                txt = uid_to_text.get(uid)
                if not txt:
                    continue
                ef = tf.extractfile(m)
                if ef is None:
                    continue
                wav = decode_audio_16k(ef.read(), min_sec=0.6, max_sec=11.0)
                if wav is not None:
                    out.append(Utterance(f"aishell_{uid}", "zh", txt, wav, False, "aishell1"))
        return out

    items: list[Utterance] = []
    with ThreadPoolExecutor(max_workers=6) as ex:
        for res in ex.map(_load_spk, spk_ids):
            items.extend(res)
    rng = random.Random("bel473-aishell1")
    rng.shuffle(items)
    items = items[:max_items]
    print(f"  [AISHELL-1] zh/train ({num_speakers} spks): {len(items)} utts", flush=True)
    return items


def load_librispeech_train(num_shards: int = 3, max_items: int = 3500) -> list[Utterance]:
    items: list[Utterance] = []
    for idx in range(num_shards):
        p = hf_hub_download("openslr/librispeech_asr", f"all/train.clean.100/{idx:04d}.parquet", repo_type="dataset")
        tbl = pq.read_table(p, columns=["id", "text", "audio"])
        for uid, txt, aud in zip(tbl["id"].to_pylist(), tbl["text"].to_pylist(), tbl["audio"].to_pylist()):
            if len(items) >= max_items:
                break
            raw = aud.get("bytes") if isinstance(aud, dict) else None
            if not raw or not txt:
                continue
            wav = decode_audio_16k(raw, min_sec=0.35, max_sec=11.0)
            if wav is not None:
                items.append(Utterance(f"ls_{uid}", "en", txt.lower().strip(), wav, False, "librispeech"))
    print(f"  [LibriSpeech] en/train: {len(items)} utts", flush=True)
    return items


def _load_ascend_parquet(parquet_path: str, source_tag: str) -> list[Utterance]:
    tbl = pq.read_table(parquet_path, columns=["id", "audio", "transcription", "language"])
    out: list[Utterance] = []
    for uid, aud, txt, lang in zip(
        tbl["id"].to_pylist(),
        tbl["audio"].to_pylist(),
        tbl["transcription"].to_pylist(),
        tbl["language"].to_pylist(),
    ):
        uid_s = str(uid)
        raw = aud.get("bytes") if isinstance(aud, dict) else None
        if not raw or not txt:
            continue
        wav = decode_audio_16k(raw, min_sec=0.25, max_sec=20.0)
        if wav is None:
            continue
        out.append(Utterance(uid_s, str(lang or "mixed"), str(txt).strip(), wav, True, source_tag))
    return out


def load_ascend_zero_shot(dev_cap: int = 100) -> tuple[list[Utterance], list[Utterance], list[Utterance]]:
    """STRICTLY READ-ONLY ZERO-SHOT EVAL/VALIDATION (CAiRE/ASCEND CC-BY-SA-4.0 — NEVER enters training)."""
    test_p = hf_hub_download("CAiRE/ASCEND", "main/test-00000-of-00001.parquet", repo_type="dataset")
    all_test = _load_ascend_parquet(test_p, "ascend_test")
    bm6 = [Utterance(u.uid, "mixed", u.text, u.wav, True, "ascend_test") for u in all_test if u.uid in BM_M3_ASCEND_IDS]
    bm6_ids = {u.uid for u in bm6}
    non_bm = [
        Utterance(u.uid, "mixed", u.text, u.wav, True, "ascend_test")
        for u in all_test
        if u.lang == "mixed" and u.uid not in bm6_ids
    ]
    rng_a = random.Random("bel461-ascend-mixed-200")
    rng_a.shuffle(non_bm)
    ascend_test_200 = list(bm6) + non_bm[: max(0, 200 - len(bm6))]

    # Prefer separate CAiRE/ASCEND validation split for checkpoint selection so test-200 stays 100% held-out
    ascend_dev: list[Utterance] = []
    try:
        val_p = None
        try:
            val_p = hf_hub_download("CAiRE/ASCEND", "main/validation-00000-of-00001.parquet", repo_type="dataset")
        except Exception:
            files = HfApi().list_repo_files("CAiRE/ASCEND", repo_type="dataset")
            cands = sorted(f for f in files if "validation" in f and f.endswith(".parquet"))
            if cands:
                val_p = hf_hub_download("CAiRE/ASCEND", cands[0], repo_type="dataset")
        if val_p:
            all_val = _load_ascend_parquet(val_p, "ascend_val")
            mixed_val = [Utterance(u.uid, "mixed", u.text, u.wav, True, "ascend_val") for u in all_val if u.lang == "mixed"]
            rng_v = random.Random("bel473-ascend-val-100")
            rng_v.shuffle(mixed_val)
            ascend_dev = mixed_val[:dev_cap]
            print(f"  [ASCEND-val]  zero-shot dev (read-only): {len(ascend_dev)} mixed utts", flush=True)
    except Exception as exc:
        print(f"  [ASCEND-val]  WARNING: could not load validation split ({exc}); falling back to test subset", flush=True)

    if not ascend_dev:
        ascend_dev = ascend_test_200[: min(dev_cap, len(ascend_test_200))]
    print(f"  [ASCEND-test] zero-shot test (read-only): {len(ascend_test_200)} mixed utts (bm6={len(bm6)})", flush=True)
    return ascend_dev, ascend_test_200, bm6


def load_conv12_zero_shot(conv_dir: str) -> list[Utterance]:
    refs = [line.strip() for line in open(os.path.join(conv_dir, "ref.txt"), encoding="utf-8") if line.strip()]
    out = []
    for i, ref in enumerate(refs, 1):
        wav, sr = sf.read(os.path.join(conv_dir, f"s{i}.wav"), dtype="float32")
        if wav.ndim > 1:
            wav = wav.mean(axis=1)
        if sr != SR:
            g = math.gcd(int(sr), SR)
            wav = resample_poly(wav, SR // g, int(sr) // g).astype(np.float32)
        out.append(Utterance(f"conv_T{i:02d}", "zh" if i % 2 == 1 else "en", ref, wav.astype(np.float32), True, "conv12"))
    return out


# ---------------------------------------------------------------------------
# Upgrade 1: Fast HF CDN Real Acoustic Pool (MIT IR Survey CC-BY-4.0 +
#            pyroomacoustics MIT + Dynamic 2-6 Spk Multilingual Babble +
#            Spectral Ambient Noise + 8-Factor Speakerphone Compound EQ)
# ---------------------------------------------------------------------------
def _align_and_normalize_rir(w: np.ndarray, sr: int, max_sec: float = 0.65) -> np.ndarray | None:
    """Strictly zero-delay direct-path peak aligned unit-energy 16kHz RIR."""
    if w.ndim > 1:
        w = w[:, 0]
    w = np.asarray(w, dtype=np.float32)
    if sr != SR and sr > 0:
        g = math.gcd(int(sr), SR)
        w = resample_poly(w, SR // g, int(sr) // g).astype(np.float32)
    if len(w) < 64:
        return None
    peak_i = int(np.argmax(np.abs(w)))
    w = w[peak_i : peak_i + int(SR * max_sec)]
    norm = float(np.sqrt(np.sum(w.astype(np.float64) ** 2) + 1e-12))
    if len(w) < 64 or norm <= 1e-5:
        return None
    w = (w / norm).astype(np.float32)
    # Require clear direct-path peak so corrupt/diffuse-only clips don't shift CTC alignment
    if abs(float(w[0])) < 0.05:
        return None
    return w


def _load_mit_rirs_hf(cache_dir: pathlib.Path, max_rirs: int = 271) -> list[np.ndarray]:
    """Download real MIT IR Survey (CC-BY-4.0) from fast HF CDN (~8.4 MB). Never crashes."""
    cache_dir.mkdir(parents=True, exist_ok=True)
    cache_npz = cache_dir / "mit_ir_16k_aligned.npz"
    if cache_npz.exists():
        try:
            blob = np.load(str(cache_npz), allow_pickle=False)
            rirs = [blob[k].astype(np.float32) for k in sorted(blob.files)][:max_rirs]
            if rirs:
                print(f"[MIT-IR] Loaded {len(rirs)} cached aligned real RIRs from {cache_npz}", flush=True)
                return rirs
        except Exception:
            pass

    rirs: list[np.ndarray] = []

    # Strategy A: single fast ~8.4 MB parquet file via HF Dataset Viewer `refs/convert/parquet`
    try:
        pq_path = None
        try:
            pq_path = hf_hub_download(
                HF_MIT_RIR_REPO,
                "default/train/0000.parquet",
                repo_type="dataset",
                revision="refs/convert/parquet",
            )
        except Exception:
            files = HfApi().list_repo_files(
                HF_MIT_RIR_REPO,
                repo_type="dataset",
                revision="refs/convert/parquet",
            )
            cands = sorted(f for f in files if f.endswith(".parquet"))
            if cands:
                pq_path = hf_hub_download(
                    HF_MIT_RIR_REPO,
                    cands[0],
                    repo_type="dataset",
                    revision="refs/convert/parquet",
                )
        if pq_path:
            tbl = pq.read_table(pq_path)
            if "audio" in tbl.column_names:
                for aud in tbl["audio"].to_pylist():
                    if len(rirs) >= max_rirs:
                        break
                    if not isinstance(aud, dict):
                        continue
                    try:
                        raw = aud.get("bytes")
                        if raw:
                            w, sr = sf.read(io.BytesIO(raw), dtype="float32")
                        elif aud.get("array") is not None:
                            w = np.asarray(aud["array"], dtype=np.float32)
                            sr = int(aud.get("sampling_rate") or SR)
                        else:
                            continue
                        ir = _align_and_normalize_rir(w, int(sr))
                        if ir is not None:
                            rirs.append(ir)
                    except Exception:
                        continue
            if rirs:
                print(f"[MIT-IR] Loaded {len(rirs)} aligned real RIRs via HF parquet ({HF_MIT_RIR_REPO})", flush=True)
    except Exception as exc:
        print(f"[MIT-IR] Parquet path unavailable ({exc}); trying HF WAV snapshot...", flush=True)

    # Strategy B: fast HF CDN WAV snapshot (`16khz/*.wav`, ~8.4 MB)
    if not rirs:
        try:
            snap_dir = pathlib.Path(
                snapshot_download(
                    HF_MIT_RIR_REPO,
                    repo_type="dataset",
                    allow_patterns=["16khz/*.wav", "*.wav", "**/*.wav"],
                    max_workers=4,
                )
            )
            wav_paths = sorted(snap_dir.rglob("*.wav"))
            for wp in wav_paths:
                if len(rirs) >= max_rirs:
                    break
                try:
                    w, sr = sf.read(str(wp), dtype="float32")
                    ir = _align_and_normalize_rir(w, int(sr))
                    if ir is not None:
                        rirs.append(ir)
                except Exception:
                    continue
            if rirs:
                print(f"[MIT-IR] Loaded {len(rirs)} aligned real RIRs via HF WAV snapshot", flush=True)
        except Exception as exc:
            print(f"[MIT-IR] WARNING: HF download unavailable ({exc}); using pyroomacoustics/synthetic fallback", flush=True)

    if rirs:
        try:
            np.savez_compressed(str(cache_npz), **{f"r{i:04d}": ir for i, ir in enumerate(rirs)})
        except Exception:
            pass
    return rirs


def _precompute_pyroomacoustics_rirs(count: int = 256, seed: int = 20261221) -> list[np.ndarray]:
    """Precompute high-order pyroomacoustics (MIT) indoor shoebox RIRs aligned to index 0."""
    try:
        import pyroomacoustics as pra  # type: ignore
    except Exception:
        print("[PRA-RIR] pyroomacoustics not installed; using MIT-IR + augmentations.py RIRs", flush=True)
        return []

    rng = np.random.default_rng(seed)
    out: list[np.ndarray] = []
    attempts = 0
    max_attempts = count * 4
    while len(out) < count and attempts < max_attempts:
        attempts += 1
        try:
            rt60 = float(rng.uniform(0.18, 0.58))
            dims = rng.uniform([2.8, 2.8, 2.4], [8.5, 7.0, 3.8])
            e_abs, max_ord = pra.inverse_sabine(rt60, dims.tolist())
            room = pra.ShoeBox(
                dims.tolist(),
                fs=SR,
                materials=pra.Material(e_abs),
                max_order=min(int(max_ord), 12),
            )
            src = rng.uniform([0.45, 0.45, 0.8], dims - np.array([0.45, 0.45, 0.45]))
            mic = rng.uniform([0.45, 0.45, 0.8], dims - np.array([0.45, 0.45, 0.45]))
            if float(np.linalg.norm(src - mic)) < 0.45:
                mic[0] = min(float(dims[0]) - 0.45, float(src[0]) + 0.65)
            room.add_source(src.tolist())
            room.add_microphone(mic.tolist())
            room.compute_rir()
            raw_ir = np.asarray(room.rir[0][0], dtype=np.float32)
            ir = _align_and_normalize_rir(raw_ir, SR, max_sec=0.65)
            if ir is not None:
                out.append(ir)
        except Exception:
            continue
    print(f"[PRA-RIR] Precomputed {len(out)} high-order pyroomacoustics shoebox RIRs (RT60 0.18-0.58s)", flush=True)
    return out


def _load_optional_wav_dir(folder: pathlib.Path | None, is_rir: bool, max_items: int = 800) -> list[np.ndarray]:
    if folder is None or not folder.exists():
        return []
    out: list[np.ndarray] = []
    paths = sorted(folder.rglob("*.wav"))
    rng = random.Random(f"bel473-local-{folder.name}")
    rng.shuffle(paths)
    for wp in paths:
        if len(out) >= max_items:
            break
        try:
            w, sr = sf.read(str(wp), dtype="float32")
            if is_rir:
                ir = _align_and_normalize_rir(w, int(sr))
                if ir is not None:
                    out.append(ir)
            else:
                if w.ndim > 1:
                    w = w.mean(axis=1)
                if int(sr) != SR:
                    g = math.gcd(int(sr), SR)
                    w = resample_poly(w, SR // g, int(sr) // g).astype(np.float32)
                if len(w) >= SR * 2:
                    out.append(np.clip(w[: SR * 15], -1.0, 1.0).astype(np.float32))
        except Exception:
            continue
    tag = "RIRs" if is_rir else "noises"
    print(f"[LOCAL-DIR] Loaded {len(out)} extra {tag} from {folder}", flush=True)
    return out


def synth_ambient_noise(length: int, rng: np.random.Generator, profile: str) -> np.ndarray:
    """Spectral ambient noise covering hvac, pink, brown (-6dB/oct rumble), road, babble, music."""
    if profile == "brown":
        white = rng.standard_normal(length).astype(np.float32)
        spec = np.fft.rfft(white)
        freqs = np.fft.rfftfreq(length, d=1.0 / SR)
        weight = 1.0 / np.maximum(freqs, 22.0)
        weight[0] = 0.0
        return np.fft.irfft(spec * weight, n=length).astype(np.float32)
    return aug.synth_noise(length, rng, profile)


def apply_speakerphone_eq(x: np.ndarray, rng: np.random.Generator) -> np.ndarray:
    """Zero-phase FFT phone-speaker presence EQ (+1.5..+4 dB mid resonance, mild high-end droop)."""
    n = len(x)
    if n < 64:
        return x
    spec = np.fft.rfft(x)
    freqs = np.fft.rfftfreq(n, d=1.0 / SR)
    f0 = float(rng.uniform(1200.0, 2800.0))
    bw = float(rng.uniform(550.0, 1100.0))
    peak_db = float(rng.uniform(1.5, 4.0))
    tilt_db = float(rng.uniform(-3.0, -0.5))
    gain_db = peak_db * np.exp(-0.5 * ((freqs - f0) / bw) ** 2) + tilt_db * np.clip((freqs - 3800.0) / 3500.0, 0.0, 1.0)
    gain = np.power(10.0, gain_db / 20.0).astype(np.float32)
    return np.fft.irfft(spec * gain, n=n).astype(np.float32)


class FastHFAcousticPool:
    """100% commercial-clean HF CDN acoustic pool (zero openslr.org tarballs)."""

    def __init__(
        self,
        mit_rirs: list[np.ndarray],
        pra_rirs: list[np.ndarray],
        extra_noises: list[np.ndarray],
        babble_speech_pool: list[np.ndarray],
    ) -> None:
        self.mit_rirs = mit_rirs
        self.pra_rirs = pra_rirs
        self.extra_noises = extra_noises
        self.babble_speech_pool = babble_speech_pool

    @classmethod
    def build(
        cls,
        cache_dir: pathlib.Path,
        by_lang: dict[str, list[Utterance]],
        skip_hf_rir: bool = False,
        rir_dir: pathlib.Path | None = None,
        noise_dir: pathlib.Path | None = None,
        pra_count: int = 256,
        smoke: bool = False,
    ) -> "FastHFAcousticPool":
        mit_rirs: list[np.ndarray] = []
        if not skip_hf_rir:
            mit_rirs = _load_mit_rirs_hf(cache_dir, max_rirs=32 if smoke else 271)
        mit_rirs.extend(_load_optional_wav_dir(rir_dir, is_rir=True, max_items=400))

        pra_rirs = _precompute_pyroomacoustics_rirs(count=16 if smoke else pra_count)
        extra_noises = _load_optional_wav_dir(noise_dir, is_rir=False, max_items=600)

        # Build compact balanced multilingual speech pool directly from loaded clean speech
        babble_pool: list[np.ndarray] = []
        rng = random.Random("bel473-babble-pool")
        per_lang_cap = 40 if smoke else 400
        for lang in ("zh", "en", "ja", "ko", "yue"):
            utts = by_lang.get(lang, [])
            if not utts:
                continue
            chosen = rng.sample(utts, min(len(utts), per_lang_cap))
            for u in chosen:
                if len(u.wav) >= int(SR * 0.8):
                    babble_pool.append(aug.scale_to_dbfs(u.wav, -18.0, use_active=True))
        print(
            f"[AcousticPool] Ready: mit_rirs={len(mit_rirs)} | pra_rirs={len(pra_rirs)} | "
            f"babble_pool={len(babble_pool)} (5-lang dynamic 2-6 spk) | extra_noises={len(extra_noises)}",
            flush=True,
        )
        return cls(mit_rirs, pra_rirs, extra_noises, babble_pool)

    @staticmethod
    def _fft_convolve_zero_delay(x: np.ndarray, ir: np.ndarray) -> np.ndarray:
        n_fft = 1 << (len(x) + len(ir) - 1).bit_length()
        y = np.fft.irfft(np.fft.rfft(x, n_fft) * np.fft.rfft(ir, n_fft), n_fft)[: len(x)]
        return y.astype(np.float32)

    def convolve_rir(self, x: np.ndarray, rng: np.random.Generator) -> np.ndarray:
        """Mix real MIT IR (45%), pyroomacoustics shoebox (25%), and v4 exponential RIR (30%)."""
        u = float(rng.random())
        if self.mit_rirs and u < 0.45:
            ir = self.mit_rirs[int(rng.integers(0, len(self.mit_rirs)))]
            return self._fft_convolve_zero_delay(x, ir)
        if self.pra_rirs and (u < 0.70 or (not self.mit_rirs and u < 0.65)):
            ir = self.pra_rirs[int(rng.integers(0, len(self.pra_rirs)))]
            return self._fft_convolve_zero_delay(x, ir)
        return aug.apply_room_reverb(x, rng, rt60=float(rng.uniform(0.18, 0.56)))

    def sample_multilingual_babble(
        self,
        length: int,
        rng: np.random.Generator,
        min_spk: int = 2,
        max_spk: int = 6,
        distant: bool = False,
    ) -> np.ndarray:
        """Dynamic 2–6 speaker multilingual babble from loaded commercial-clean speech."""
        if not self.babble_speech_pool:
            return synth_ambient_noise(length, rng, "babble")
        n_spk = int(rng.integers(min_spk, max_spk + 1))
        bab = np.zeros(length, dtype=np.float32)
        pool_n = len(self.babble_speech_pool)
        for _ in range(n_spk):
            clip = self.babble_speech_pool[int(rng.integers(0, pool_n))]
            if len(clip) >= length:
                start = int(rng.integers(0, len(clip) - length + 1))
                seg = clip[start : start + length]
            else:
                reps = (length // max(1, len(clip))) + 2
                tiled = np.tile(clip, reps)
                shift = int(rng.integers(0, len(clip)))
                seg = tiled[shift : shift + length]
            bab += seg * float(rng.uniform(0.45, 1.0))
        bab /= math.sqrt(float(n_spk))
        if distant or float(rng.random()) < 0.35:
            bab = aug.apply_speaker_bandpass(bab, low_hz=260.0, high_hz=3800.0)
        return bab.astype(np.float32)

    def _sample_extra_noise(self, length: int, rng: np.random.Generator) -> np.ndarray:
        clip = self.extra_noises[int(rng.integers(0, len(self.extra_noises)))]
        if len(clip) >= length:
            start = int(rng.integers(0, len(clip) - length + 1))
            return clip[start : start + length].astype(np.float32)
        reps = (length // max(1, len(clip))) + 1
        return np.tile(clip, reps)[:length].astype(np.float32)

    def sample_noise(self, length: int, rng: np.random.Generator, prefer_babble: bool = False) -> np.ndarray:
        p = float(rng.random())
        if prefer_babble:
            if self.babble_speech_pool and p < 0.38:
                return self.sample_multilingual_babble(length, rng, min_spk=2, max_spk=6)
            if self.extra_noises and p < 0.55:
                return self._sample_extra_noise(length, rng)
            prof = str(
                rng.choice(
                    ["babble", "hvac", "pink", "brown", "road", "music"],
                    p=[0.36, 0.18, 0.14, 0.12, 0.12, 0.08],
                )
            )
            return synth_ambient_noise(length, rng, prof)

        if self.babble_speech_pool and p < 0.24:
            return self.sample_multilingual_babble(length, rng, min_spk=2, max_spk=6)
        if self.extra_noises and p < 0.44:
            return self._sample_extra_noise(length, rng)
        prof = str(
            rng.choice(
                ["hvac", "pink", "brown", "babble", "road", "music"],
                p=[0.32, 0.20, 0.14, 0.16, 0.10, 0.08],
            )
        )
        return synth_ambient_noise(length, rng, prof)

    def sample_non_speech_ambient(self, length: int, rng: np.random.Generator) -> np.ndarray:
        """Ambient noise strictly for `<|nospeech|>` negative supervision (no intelligible speech)."""
        if self.extra_noises and float(rng.random()) < 0.25:
            return self._sample_extra_noise(length, rng)
        prof = str(
            rng.choice(
                ["hvac", "pink", "brown", "road", "babble", "music"],
                p=[0.28, 0.22, 0.16, 0.14, 0.14, 0.06],
            )
        )
        return synth_ambient_noise(length, rng, prof)


def degrade_v51(x_clean: np.ndarray, rng: np.random.Generator, pool: FastHFAcousticPool) -> np.ndarray:
    """Strictly length-preserving 8-factor compound speakerphone + HF MIT-IR/PRA/babble twin."""
    p = float(rng.random())
    y = x_clean.copy()
    if p < 0.72:
        # 72% Full Compound Speakerphone (Room RIR x Bandpass x Speakerphone EQ x Noise x Low Vol)
        y = pool.convolve_rir(y, rng)
        y = aug.apply_speaker_bandpass(
            y,
            low_hz=float(rng.uniform(180.0, 340.0)),
            high_hz=float(rng.uniform(4600.0, 6800.0)),
        )
        if float(rng.random()) < 0.45:
            y = apply_speakerphone_eq(y, rng)
        snr = float(rng.uniform(2.5, 16.0))
        y = aug.mix_snr(y, pool.sample_noise(len(y), rng, prefer_babble=False), snr)
        target_db = float(rng.uniform(-40.0, -15.0))
    else:
        # 28% Harsh Low-SNR / Cafe Multilingual Babble + Optional Reverb/Bandpass
        if float(rng.random()) < 0.60:
            y = pool.convolve_rir(y, rng)
        if float(rng.random()) < 0.25:
            y = aug.apply_speaker_bandpass(
                y,
                low_hz=float(rng.uniform(200.0, 320.0)),
                high_hz=float(rng.uniform(5000.0, 6800.0)),
            )
        snr = float(rng.uniform(1.0, 12.0))
        y = aug.mix_snr(y, pool.sample_noise(len(y), rng, prefer_babble=True), snr)
        target_db = float(rng.uniform(-34.0, -14.0))
    return aug.scale_to_dbfs(y, target_db, use_active=True)


# ---------------------------------------------------------------------------
# Dual-Prefix ZH+EN Code-Switching Splicers & Nospeech Negative Generator
# ---------------------------------------------------------------------------
def _fade_concat(clips: list[np.ndarray], rng: np.random.Generator, gap_lo: float, gap_hi: float) -> np.ndarray:
    parts: list[np.ndarray] = []
    for i, c in enumerate(clips):
        w = aug.scale_to_dbfs(c, -15.0, use_active=True).copy()
        fade = min(160, len(w) // 4)
        if fade > 8:
            ramp = np.linspace(0.0, 1.0, fade, dtype=np.float32)
            w[:fade] *= ramp
            w[-fade:] *= ramp[::-1]
        parts.append(w)
        if i + 1 < len(clips):
            parts.append(np.zeros(int(SR * float(rng.uniform(gap_lo, gap_hi))), dtype=np.float32))
    return np.concatenate(parts).astype(np.float32)


def splice_intra_3seg(
    u_left: Utterance,
    u_en: Utterance,
    u_right: Utterance,
    rng: np.random.Generator,
    t2s: OpenCCT2S,
    all_has_itn: bool,
    max_sec: float = MAX_WAV_SEC - 0.5,
) -> tuple[np.ndarray, str] | None:
    """Build [ZH] + [0.35-1.8s EN] + [ZH] intra-utterance code-switching with format-clean gold text."""
    tot_sec = (len(u_left.wav) + len(u_en.wav) + len(u_right.wav)) / float(SR) + 0.20
    if tot_sec > max_sec:
        return None
    wav = _fade_concat([u_left.wav, u_en.wav, u_right.wav], rng, gap_lo=0.03, gap_hi=0.10)
    t_l = t2s.convert(u_left.text.strip())
    t_m = u_en.text.strip()
    t_r = t2s.convert(u_right.text.strip())
    txt = f"{t_l} {t_m} {t_r}"
    if not all_has_itn:
        txt = normalize_no_itn_text(txt)
    return wav, txt


def splice_inter_2seg(
    u_zh: Utterance,
    u_en: Utterance,
    rng: np.random.Generator,
    t2s: OpenCCT2S,
    all_has_itn: bool,
    max_sec: float = MAX_WAV_SEC - 0.5,
) -> tuple[np.ndarray, str] | None:
    """Build inter-utterance ZH+EN or EN+ZH splice with format-clean gold text."""
    tot_sec = (len(u_zh.wav) + len(u_en.wav)) / float(SR) + 0.18
    if tot_sec > max_sec:
        return None
    zh_txt = t2s.convert(u_zh.text.strip())
    en_txt = u_en.text.strip()
    if float(rng.random()) < 0.55:
        wav = _fade_concat([u_zh.wav, u_en.wav], rng, gap_lo=0.05, gap_hi=0.16)
        txt = f"{zh_txt} {en_txt}"
    else:
        wav = _fade_concat([u_en.wav, u_zh.wav], rng, gap_lo=0.05, gap_hi=0.16)
        txt = f"{en_txt} {zh_txt}"
    if not all_has_itn:
        txt = normalize_no_itn_text(txt)
    return wav, txt


def sample_nospeech_audio(
    dur_sec: float,
    rng: np.random.Generator,
    pool: FastHFAcousticPool,
) -> np.ndarray:
    """Generate 1.0–6.0s silence / ambient noise negative clip (NEVER intelligible foreground speech)."""
    n = max(SR, int(SR * dur_sec))
    mode = float(rng.random())
    if mode < 0.12:
        return np.zeros(n, dtype=np.float32)
    if mode < 0.32:
        db = float(rng.uniform(-60.0, -42.0))
        sigma = 10.0 ** (db / 20.0)
        return np.clip(rng.standard_normal(n).astype(np.float32) * sigma, -1.0, 1.0)
    if mode < 0.85:
        noise = pool.sample_non_speech_ambient(n, rng)
        target_db = float(rng.uniform(-44.0, -20.0))
        return aug.scale_to_dbfs(noise, target_db, use_active=False)
    # 15% very distant 6-speaker diffuse room murmur (low-level unintelligible background only)
    murmur = pool.sample_multilingual_babble(n, rng, min_spk=5, max_spk=6, distant=True)
    murmur = pool.convolve_rir(murmur, rng)
    target_db = float(rng.uniform(-42.0, -28.0))
    return aug.scale_to_dbfs(murmur, target_db, use_active=False)


# ---------------------------------------------------------------------------
# SenseVoice Forward / Export / Length-Bucketed Dataset
# ---------------------------------------------------------------------------
def forward_sv_with_h50(
    model: SenseVoiceSmall,
    x: torch.Tensor,
    x_len: torch.Tensor,
    lang: torch.Tensor,
    tn: torch.Tensor,
) -> tuple[torch.Tensor, torch.Tensor]:
    dev = x.device
    lq = model.embed(lang.long()).unsqueeze(1)
    tnq = model.embed(tn.long()).unsqueeze(1)
    eeq = model.embed(torch.tensor([[1, 2]], dtype=torch.long, device=dev)).repeat(x.size(0), 1, 1)
    xs_pad = torch.cat((lq, eeq, tnq, x), dim=1)
    ilens = x_len + 4

    enc = model.encoder
    masks = (~make_pad_mask(ilens, maxlen=xs_pad.shape[1])[:, None, :]).to(xs_pad.device)
    xs_pad = enc.embed(xs_pad * (enc.output_size() ** 0.5))
    for layer in enc.encoders0:
        xs_pad, masks = layer(xs_pad, masks)[:2]
    for layer in enc.encoders:
        xs_pad, masks = layer(xs_pad, masks)[:2]
    h50 = enc.after_norm(xs_pad)

    xs_pad = h50
    for layer in enc.tp_encoders:
        xs_pad, masks = layer(xs_pad, masks)[:2]
    logits = model.ctc.ctc_lo(enc.tp_norm(xs_pad))
    return logits, h50


class SenseVoiceExportWrapper(nn.Module):
    def __init__(self, m: SenseVoiceSmall):
        super().__init__()
        self.embed = m.embed
        self.encoder = m.encoder
        self.ctc_lo = m.ctc.ctc_lo

    def forward(
        self,
        x: torch.Tensor,
        x_length: torch.Tensor,
        language: torch.Tensor,
        text_norm: torch.Tensor,
    ) -> torch.Tensor:
        language_query = self.embed(language).unsqueeze(1)
        text_norm_query = self.embed(text_norm).unsqueeze(1)
        event_emo_query = self.embed(torch.LongTensor([[1, 2]]).to(language.device)).repeat(x.size(0), 1, 1)
        x = torch.cat((language_query, event_emo_query, text_norm_query, x), dim=1)
        x_length = x_length + 4
        encoder_out, _ = self.encoder(x, x_length)
        if isinstance(encoder_out, tuple):
            encoder_out = encoder_out[0]
        return self.ctc_lo(encoder_out)


@torch.no_grad()
def export_sherpa_int8(
    model: SenseVoiceSmall,
    shipped_dir: str,
    out_dir: pathlib.Path,
) -> tuple[pathlib.Path, pathlib.Path, pathlib.Path]:
    out_dir.mkdir(parents=True, exist_ok=True)
    fp32_path = out_dir / "model.onnx"
    int8_path = out_dir / "model.int8.onnx"
    vocab_dst = out_dir / "tokens.txt"
    vocab_dst.write_bytes(pathlib.Path(shipped_dir, "tokens.txt").read_bytes())

    cpu_model = copy.deepcopy(model).cpu().eval()
    wrapper = SenseVoiceExportWrapper(cpu_model).eval()
    torch.onnx.export(
        wrapper,
        (
            torch.randn(2, 100, 560, dtype=torch.float32),
            torch.tensor([80, 100], dtype=torch.int32),
            torch.tensor([0, 3], dtype=torch.int32),
            torch.tensor([14, 15], dtype=torch.int32),
        ),
        str(fp32_path),
        opset_version=13,
        dynamo=False,
        input_names=["x", "x_length", "language", "text_norm"],
        output_names=["logits"],
        dynamic_axes={
            "x": {0: "N", 1: "T"},
            "x_length": {0: "N"},
            "language": {0: "N"},
            "text_norm": {0: "N"},
            "logits": {0: "N", 1: "T"},
        },
    )
    shipped_m = onnx.load(os.path.join(shipped_dir, "model.int8.onnx"))
    new_m = onnx.load(str(fp32_path))
    while len(new_m.metadata_props):
        new_m.metadata_props.pop()
    for p in shipped_m.metadata_props:
        if p.key == "onnx.infer":
            continue
        mp = new_m.metadata_props.add()
        mp.key = p.key
        mp.value = p.value
    onnx.save(new_m, str(fp32_path))
    quantize_dynamic(
        model_input=str(fp32_path),
        model_output=str(int8_path),
        op_types_to_quantize=["MatMul"],
        weight_type=QuantType.QUInt8,
    )
    fp32_path.unlink(missing_ok=True)

    sha_lines = []
    for p in (int8_path, vocab_dst):
        digest = hashlib.sha256(p.read_bytes()).hexdigest()
        sha_lines.append(f"{digest}  {p.name}")
    sha_path = out_dir / "SHA256SUMS"
    sha_path.write_text("\n".join(sha_lines) + "\n", encoding="utf-8")
    print(f"[EXPORT] {int8_path} ({int8_path.stat().st_size:,} B) + SHA256SUMS", flush=True)
    return int8_path, vocab_dst, sha_path


@dataclass
class PlannedSample:
    kind: str  # "mono", "cs_intra", "cs_inter", "nospeech"
    lang: str
    indices: tuple[int, ...]
    approx_dur_sec: float


class LengthBucketBatchSampler(Sampler[list[int]]):
    """Mega-batch length bucketing: sorts within 32*bs chunks so L4 wastes ~2x less padding."""

    def __init__(
        self,
        durations: list[float],
        batch_size: int,
        seed: int,
        mega_factor: int = 32,
        drop_last: bool = True,
    ) -> None:
        self.durations = durations
        self.batch_size = batch_size
        self.seed = seed
        self.mega_size = max(batch_size * 4, batch_size * mega_factor)
        self.drop_last = drop_last

    def __iter__(self) -> Iterator[list[int]]:
        rng = random.Random(self.seed)
        order = list(range(len(self.durations)))
        rng.shuffle(order)
        batches: list[list[int]] = []
        for start in range(0, len(order), self.mega_size):
            chunk = order[start : start + self.mega_size]
            chunk.sort(key=lambda idx: self.durations[idx])
            for b0 in range(0, len(chunk), self.batch_size):
                b = chunk[b0 : b0 + self.batch_size]
                if self.drop_last and len(b) < self.batch_size:
                    continue
                batches.append(b)
        rng.shuffle(batches)
        yield from batches

    def __len__(self) -> int:
        if self.drop_last:
            return len(self.durations) // self.batch_size
        return (len(self.durations) + self.batch_size - 1) // self.batch_size


class BalancedV51Dataset(Dataset):
    """Exact 80% mono / 17% dual-prefix ZH+EN CS / 3% nospeech curriculum with duration planning."""

    def __init__(
        self,
        by_lang: dict[str, list[Utterance]],
        pool: FastHFAcousticPool,
        t2s: OpenCCT2S,
        neg_mean: np.ndarray,
        inv_stddev: np.ndarray,
        epoch_samples: int,
        epoch_seed: int,
        clean_anchor_prob: float = 0.20,
    ) -> None:
        self.by_lang = by_lang
        self.pool = pool
        self.t2s = t2s
        self.langs = ["zh", "en", "ja", "ko", "yue"]
        self.probs = np.array([0.33, 0.23, 0.15, 0.15, 0.14], dtype=np.float64)
        self.neg_mean = neg_mean
        self.inv_stddev = inv_stddev
        self.epoch_seed = epoch_seed
        self.clean_anchor_prob = clean_anchor_prob

        self.short_en = [u for u in by_lang["en"] if 0.35 <= len(u.wav) / float(SR) <= 1.80]
        if len(self.short_en) < 20:
            self.short_en = [u for u in by_lang["en"] if len(u.wav) / float(SR) <= 2.60] or by_lang["en"]
        self.short_zh = [u for u in by_lang["zh"] if len(u.wav) / float(SR) <= 4.50] or by_lang["zh"]

        # Deterministically plan exact 80% mono / 17% ZH+EN CS / 3% nospeech counts
        rng = np.random.default_rng(epoch_seed * 9973 + 17)
        n_nos = max(1, int(round(epoch_samples * 0.03)))
        n_cs = max(1, int(round(epoch_samples * 0.17)))
        n_mono = max(1, epoch_samples - n_nos - n_cs)
        n_cs_intra = int(round(n_cs * 0.60))
        n_cs_inter = n_cs - n_cs_intra

        plan: list[PlannedSample] = []

        # 3% nospeech silence / ambient noise negatives
        for _ in range(n_nos):
            dur = float(rng.uniform(1.0, 6.0))
            plan.append(PlannedSample("nospeech", "nospeech", (), dur))

        # 17% dual-prefix ZH+EN code-switching (60% intra 3-seg + 40% inter 2-seg)
        for _ in range(n_cs_intra):
            chosen = None
            for _try in range(8):
                il = int(rng.integers(0, len(self.short_zh)))
                im = int(rng.integers(0, len(self.short_en)))
                ir = int(rng.integers(0, len(self.short_zh)))
                tot = (
                    len(self.short_zh[il].wav)
                    + len(self.short_en[im].wav)
                    + len(self.short_zh[ir].wav)
                ) / float(SR) + 0.20
                if tot <= MAX_WAV_SEC - 0.5:
                    chosen = PlannedSample("cs_intra", "zh", (il, im, ir), tot)
                    break
            if chosen is not None:
                plan.append(chosen)
            else:
                n_cs_inter += 1

        for _ in range(n_cs_inter):
            chosen = None
            for _try in range(8):
                iz = int(rng.integers(0, len(self.by_lang["zh"])))
                ie = int(rng.integers(0, len(self.by_lang["en"])))
                tot = (len(self.by_lang["zh"][iz].wav) + len(self.by_lang["en"][ie].wav)) / float(SR) + 0.18
                if tot <= MAX_WAV_SEC - 0.5:
                    chosen = PlannedSample("cs_inter", "zh", (iz, ie), tot)
                    break
            if chosen is not None:
                plan.append(chosen)
            else:
                iz = int(rng.integers(0, len(self.short_zh)))
                ie = int(rng.integers(0, len(self.short_en)))
                tot = (len(self.short_zh[iz].wav) + len(self.short_en[ie].wav)) / float(SR) + 0.18
                plan.append(PlannedSample("cs_inter", "zh", (iz, ie), min(tot, MAX_WAV_SEC - 0.5)))

        # 80% monolingual 5-lang balanced acoustic denoising
        while len(plan) < epoch_samples:
            lang = str(rng.choice(self.langs, p=self.probs))
            pool_l = self.by_lang[lang]
            ui = int(rng.integers(0, len(pool_l)))
            dur = len(pool_l[ui].wav) / float(SR)
            plan.append(PlannedSample("mono", lang, (ui,), dur))

        self.plan = plan[:epoch_samples]
        self.durations = [p.approx_dur_sec for p in self.plan]

    def __len__(self) -> int:
        return len(self.plan)

    def __getitem__(self, idx: int) -> dict[str, Any]:
        item = self.plan[idx]
        rng = np.random.default_rng(self.epoch_seed * 1_000_003 + idx)

        if item.kind == "nospeech":
            w_in = sample_nospeech_audio(item.approx_dur_sec, rng, self.pool)
            fd = extract_fbank_lfr_cmvn(w_in, self.neg_mean, self.inv_stddev)
            hint_lang = str(
                rng.choice(
                    ["auto", "zh", "en", "yue", "ja", "ko", "nospeech"],
                    p=[0.38, 0.26, 0.14, 0.08, 0.05, 0.05, 0.04],
                )
            )
            return {
                "x_clean": fd,
                "x_in": fd,
                "lang_id": LID_ID[hint_lang],
                "tn_id": TN_WITH_ITN,
                "is_clean": False,
                "sample_kind": "nospeech",
                "gold_text": "",
                "pref0_tok": TOK_NOSPEECH,
            }

        if item.kind in ("cs_intra", "cs_inter"):
            spliced: tuple[np.ndarray, str] | None = None
            all_has_itn = True
            if item.kind == "cs_intra":
                il, im, ir = item.indices
                u_l, u_m, u_r = self.short_zh[il], self.short_en[im], self.short_zh[ir]
                all_has_itn = bool(u_l.has_itn and u_m.has_itn and u_r.has_itn)
                spliced = splice_intra_3seg(u_l, u_m, u_r, rng, self.t2s, all_has_itn=all_has_itn)
            else:
                iz, ie = item.indices
                u_z = self.by_lang["zh"][iz] if iz < len(self.by_lang["zh"]) else self.short_zh[0]
                u_e = self.by_lang["en"][ie] if ie < len(self.by_lang["en"]) else self.short_en[0]
                all_has_itn = bool(u_z.has_itn and u_e.has_itn)
                spliced = splice_inter_2seg(u_z, u_e, rng, self.t2s, all_has_itn=all_has_itn)

            if spliced is not None:
                w_base, gold_txt = spliced
                lang_id = LID_ID["auto"] if float(rng.random()) < 0.50 else LID_ID["zh"]
                tn_id = TN_WITH_ITN if all_has_itn else TN_WITHOUT_ITN
                w_clean = aug.normalize_clean_anchor(w_base, rng)
                is_clean = float(rng.random()) < self.clean_anchor_prob
                if is_clean:
                    w_in = aug.scale_to_dbfs(w_clean, float(rng.uniform(-22.0, -10.0)), use_active=True)
                else:
                    w_in = degrade_v51(w_clean, rng, self.pool)
                fc = extract_fbank_lfr_cmvn(w_clean, self.neg_mean, self.inv_stddev)
                fd = extract_fbank_lfr_cmvn(w_in, self.neg_mean, self.inv_stddev)
                t_min = min(fc.shape[0], fd.shape[0])
                return {
                    "x_clean": fc[:t_min],
                    "x_in": fd[:t_min],
                    "lang_id": lang_id,
                    "tn_id": tn_id,
                    "is_clean": is_clean,
                    "sample_kind": "cs_gold",
                    "gold_text": gold_txt,
                    "pref0_tok": TOK_ZH,
                }

        # Monolingual 5-lang (80% curriculum)
        lang = item.lang if item.lang in self.by_lang else "zh"
        pool_l = self.by_lang[lang]
        u = pool_l[item.indices[0]] if item.indices else pool_l[int(rng.integers(0, len(pool_l)))]
        w_base = u.wav
        lang_id = LID_ID[lang] if float(rng.random()) < 0.70 else LID_ID["auto"]

        w_clean = aug.normalize_clean_anchor(w_base, rng)
        is_clean = float(rng.random()) < self.clean_anchor_prob
        if is_clean:
            w_in = aug.scale_to_dbfs(w_clean, float(rng.uniform(-22.0, -10.0)), use_active=True)
        else:
            w_in = degrade_v51(w_clean, rng, self.pool)

        fc = extract_fbank_lfr_cmvn(w_clean, self.neg_mean, self.inv_stddev)
        fd = extract_fbank_lfr_cmvn(w_in, self.neg_mean, self.inv_stddev)
        t_min = min(fc.shape[0], fd.shape[0])
        return {
            "x_clean": fc[:t_min],
            "x_in": fd[:t_min],
            "lang_id": lang_id,
            "tn_id": TN_WITH_ITN,
            "is_clean": is_clean,
            "sample_kind": "mono",
            "gold_text": "",
            "pref0_tok": LANG_TO_PREF0[lang],
        }


def collate_v51(batch: list[dict[str, Any]]) -> dict[str, Any]:
    max_t = max(b["x_in"].shape[0] for b in batch)
    bs = len(batch)
    xc = torch.zeros((bs, max_t, 560), dtype=torch.float32)
    xd = torch.zeros((bs, max_t, 560), dtype=torch.float32)
    xl = torch.zeros((bs,), dtype=torch.int32)
    lang = torch.zeros((bs,), dtype=torch.int32)
    tn = torch.full((bs,), TN_WITH_ITN, dtype=torch.int32)
    for i, b in enumerate(batch):
        t = b["x_in"].shape[0]
        xc[i, :t] = torch.from_numpy(b["x_clean"][:t])
        xd[i, :t] = torch.from_numpy(b["x_in"][:t])
        xl[i] = t
        lang[i] = b["lang_id"]
        tn[i] = b.get("tn_id", TN_WITH_ITN)
    return {
        "x_clean": xc,
        "x_in": xd,
        "x_len": xl,
        "lang": lang,
        "tn": tn,
        "is_clean": [b["is_clean"] for b in batch],
        "sample_kind": [b["sample_kind"] for b in batch],
        "gold_text": [b["gold_text"] for b in batch],
        "pref0_tok": [b["pref0_tok"] for b in batch],
    }


# ---------------------------------------------------------------------------
# Upgrade 3: Dual-Metric GPU Dev Eval (FLEURS calibrated + ASCEND auto +
#            BOTH silenceGuardZh & silenceGuardAuto) + Full Sherpa INT8 Eval
# ---------------------------------------------------------------------------
def score_yue_dual(refs: list[str], hyps: list[str], t2s: OpenCCT2S) -> dict[str, Any]:
    raw = met.corpus_error_rate("yue", refs, hyps)
    t2s_sc = met.corpus_error_rate("yue", [t2s.convert(r) for r in refs], [t2s.convert(h) for h in hyps])
    return {
        **raw,
        "yue_raw_pct": raw["ratePct"],
        "yue_t2s_pct": t2s_sc["ratePct"],
        "t2s": t2s_sc,
    }


def make_silence_guard_wavs() -> list[np.ndarray]:
    """Exact 20-clip deterministic ambient noise probe shared with v4/v5."""
    nwavs: list[np.ndarray] = []
    for i in range(20):
        rng_n = np.random.default_rng(900000 + i)
        prof = ["hvac", "pink", "babble", "road"][i % 4]
        nwavs.append(aug.scale_to_dbfs(aug.synth_noise(SR * 3, rng_n, prof), -32.0 + (i % 4) * 3.0, use_active=False))
    return nwavs


@torch.no_grad()
def fast_gpu_dev_eval(
    model: SenseVoiceSmall,
    fleurs_dev: dict[str, list[Utterance]],
    ascend_dev: list[Utterance],
    ascend_bm6: list[Utterance],
    conv12: list[Utterance],
    neg_mean: np.ndarray,
    inv_stddev: np.ndarray,
    sp: Any,
    t2s: OpenCCT2S,
    device: torch.device,
) -> dict[str, Any]:
    model.eval()
    out: dict[str, Any] = {}

    def _decode_gpu(wavs: list[np.ndarray], lang_id: int) -> tuple[list[str], list[int]]:
        feats = [extract_fbank_lfr_cmvn(w, neg_mean, inv_stddev) for w in wavs]
        hyps: list[str] = []
        pref0s: list[int] = []
        for b0 in range(0, len(feats), 16):
            bf = feats[b0 : b0 + 16]
            mt = max(f.shape[0] for f in bf)
            xb = torch.zeros((len(bf), mt, 560), dtype=torch.float32, device=device)
            xl = torch.zeros((len(bf),), dtype=torch.int32, device=device)
            for j, f in enumerate(bf):
                xb[j, : f.shape[0]] = torch.from_numpy(f)
                xl[j] = f.shape[0]
            lg = torch.full((len(bf),), lang_id, dtype=torch.int32, device=device)
            tn = torch.full((len(bf),), TN_WITH_ITN, dtype=torch.int32, device=device)
            use_amp = (device.type == "cuda") and (torch.cuda.get_device_capability()[0] >= 8)
            with torch.amp.autocast("cuda", dtype=torch.bfloat16, enabled=use_amp):
                logits, _ = forward_sv_with_h50(model, xb, xl, lg, tn)
            preds = logits.argmax(dim=-1).cpu().tolist()
            lens = (xl + 4).cpu().tolist()
            for seq, sl in zip(preds, lens):
                pref0s.append(int(seq[0]))
                dedup, prev = [], -1
                for tok in seq[4:sl]:
                    if tok != prev:
                        if tok != 0:
                            dedup.append(tok)
                        prev = tok
                hyps.append(sp.decode(dedup))
        return hyps, pref0s

    # 1) Pure FLEURS 5-lang dev across all 4 regimes (raw + OpenCC t2s calibrated yue)
    for reg in ["clean", "vol58_pip", "vol38_quiet", "noise5db_babble"]:
        out[reg] = {}
        rates_raw, rates_cal = [], []
        for lang, utts in fleurs_dev.items():
            wavs = [aug.make_eval_regime_audio(u.wav, reg, seed=500000 + i) for i, u in enumerate(utts)]
            hyps, _ = _decode_gpu(wavs, LID_ID[lang])
            refs = [u.text for u in utts]
            if lang == "yue":
                sc = score_yue_dual(refs, hyps, t2s)
                out[reg]["yue_raw"] = sc["yue_raw_pct"]
                out[reg]["yue_t2s"] = sc["yue_t2s_pct"]
                out[reg]["yue"] = sc["yue_raw_pct"]
                rates_raw.append(sc["yue_raw_pct"])
                rates_cal.append(sc["yue_t2s_pct"])
            else:
                sc = met.corpus_error_rate(lang, refs, hyps)
                out[reg][lang] = sc["ratePct"]
                rates_raw.append(sc["ratePct"])
                rates_cal.append(sc["ratePct"])
        out[reg]["macroAvgPct"] = round(float(np.mean(rates_raw)), 2)
        out[reg]["macroCalibratedPct"] = round(float(np.mean(rates_cal)), 2)

    # 2) Read-only zero-shot ASCEND(auto) dev tracker (feeds joint multi-objective gate)
    out["ascend_dev_auto"] = {}
    if ascend_dev:
        for reg in ["clean", "vol38_quiet"]:
            wavs = [aug.make_eval_regime_audio(u.wav, reg, seed=310000 + i) for i, u in enumerate(ascend_dev)]
            hyps, _ = _decode_gpu(wavs, LID_ID["auto"])
            out["ascend_dev_auto"][reg] = met.corpus_error_rate("mixed", [u.text for u in ascend_dev], hyps)["ratePct"]
    else:
        out["ascend_dev_auto"] = {"clean": 0.0, "vol38_quiet": 0.0}

    if ascend_bm6:
        out["ascend_bm6_auto"] = {}
        for reg in ["clean", "vol38_quiet"]:
            wavs = [aug.make_eval_regime_audio(u.wav, reg, seed=350000 + i) for i, u in enumerate(ascend_bm6)]
            hyps, _ = _decode_gpu(wavs, LID_ID["auto"])
            out["ascend_bm6_auto"][reg] = met.corpus_error_rate("mixed", [u.text for u in ascend_bm6], hyps)["ratePct"]

    # 3) BOTH silenceGuardZh AND silenceGuardAuto (20 clips each)
    nwavs = make_silence_guard_wavs()
    nhyps_zh, _ = _decode_gpu(nwavs, LID_ID["zh"])
    nhyps_zh_clean = [met.strip_sensevoice_tags(h) for h in nhyps_zh]
    out["silenceGuardZh"] = round(sum(1 for h in nhyps_zh_clean if not h) / 20.0, 3)

    nhyps_auto, npref_auto = _decode_gpu(nwavs, LID_ID["auto"])
    nhyps_auto_clean = [met.strip_sensevoice_tags(h) for h in nhyps_auto]
    out["silenceGuardAuto"] = round(sum(1 for h in nhyps_auto_clean if not h) / 20.0, 3)
    out["silenceGuardAutoNospeechRate"] = round(sum(1 for p0 in npref_auto if p0 == TOK_NOSPEECH) / 20.0, 3)

    # Joint multi-objective score: 0.65 * fleurs_calibrated_vol38 + 0.35 * ascend_auto_vol38
    out["jointScore"] = round(
        0.65 * float(out["vol38_quiet"]["macroCalibratedPct"])
        + 0.35 * float(out["ascend_dev_auto"]["vol38_quiet"]),
        3,
    )

    if conv12:
        out["conv12"] = {}
        for reg in ["clean", "vol58_pip", "vol38_quiet"]:
            zh_u = [(i, u) for i, u in enumerate(conv12, 1) if u.lang == "zh"]
            en_u = [(i, u) for i, u in enumerate(conv12, 1) if u.lang == "en"]
            zh_h, _ = _decode_gpu(
                [aug.make_eval_regime_audio(u.wav, reg, seed=20261217 + i) for i, u in zh_u],
                LID_ID["zh"],
            )
            en_h, _ = _decode_gpu(
                [aug.make_eval_regime_audio(u.wav, reg, seed=20261217 + i) for i, u in en_u],
                LID_ID["auto"],
            )
            out["conv12"][reg] = {
                "zh": met.corpus_error_rate("zh", [u.text for _, u in zh_u], zh_h)["ratePct"],
                "en": met.corpus_error_rate("en", [u.text for _, u in en_u], en_h)["ratePct"],
            }
    return out


def eval_with_sherpa_int8(
    model_path: str,
    vocab_path: str,
    fleurs_test: dict[str, list[Utterance]],
    cv17_test: dict[str, list[Utterance]],
    ascend_mixed: list[Utterance],
    ascend_bm6: list[Utterance],
    conv12: list[Utterance],
    t2s: OpenCCT2S,
    tag: str,
) -> dict[str, Any]:
    """Full CPU sherpa-onnx INT8 evaluation using disjoint per-language recognizers in parallel."""
    t0 = time.perf_counter()
    cpu_cnt = os.cpu_count() or 8
    eval_workers = min(3, max(1, cpu_cnt // 4))
    threads_per_reco = max(2, min(4, cpu_cnt // eval_workers))

    recos = {
        lh: sherpa_onnx.OfflineRecognizer.from_sense_voice(
            model=model_path,
            tokens=vocab_path,
            language=lh,
            use_itn=True,
            num_threads=threads_per_reco,
            debug=False,
        )
        for lh in ["zh", "en", "ja", "ko", "yue", "auto"]
    }

    def decode_batch(lang_hint: str, wavs: list[np.ndarray]) -> list[tuple[str, str]]:
        r = recos[lang_hint]
        out: list[tuple[str, str]] = []
        for b0 in range(0, len(wavs), 16):
            streams = []
            for w in wavs[b0 : b0 + 16]:
                s = r.create_stream()
                s.accept_waveform(SR, w)
                streams.append(s)
            r.decode_streams(streams)
            out.extend((s.result.text, getattr(s.result, "lang", "")) for s in streams)
        return out

    res: dict[str, Any] = {"tag": tag, "modelPath": model_path, "fleurs": {}, "cv17": {}, "ascend": {}, "conv12": {}}

    # 1) FLEURS 5-lang (parallel across distinct language recognizers — zero shared recognizer state)
    for reg in ["clean", "vol58_pip", "vol38_quiet", "noise5db_babble"]:
        def _eval_fleurs_lang(lang_item: tuple[str, list[Utterance]]) -> tuple[str, dict[str, Any], float, float]:
            lang, utts = lang_item
            wavs = [aug.make_eval_regime_audio(u.wav, reg, seed=100000 + idx) for idx, u in enumerate(utts)]
            hyps = [t for t, _ in decode_batch(lang, wavs)]
            refs = [u.text for u in utts]
            if lang == "yue":
                sc = score_yue_dual(refs, hyps, t2s)
                return lang, sc, sc["yue_raw_pct"], sc["yue_t2s_pct"]
            sc = met.corpus_error_rate(lang, refs, hyps)
            return lang, sc, sc["ratePct"], sc["ratePct"]

        res["fleurs"][reg] = {}
        rates_raw, rates_cal = [], []
        with ThreadPoolExecutor(max_workers=eval_workers) as ex:
            for lang, sc, r_raw, r_cal in ex.map(_eval_fleurs_lang, list(fleurs_test.items())):
                res["fleurs"][reg][lang] = sc
                rates_raw.append(r_raw)
                rates_cal.append(r_cal)
        res["fleurs"][reg]["macroAvgPct"] = round(float(np.mean(rates_raw)), 2)
        res["fleurs"][reg]["macroCalibratedPct"] = round(float(np.mean(rates_cal)), 2)
        print(
            f"  [EVAL {tag}] FLEURS {reg:15s}: macroRaw={res['fleurs'][reg]['macroAvgPct']}% "
            f"macroCal={res['fleurs'][reg]['macroCalibratedPct']}% "
            f"(yue raw={res['fleurs'][reg]['yue']['yue_raw_pct']}% t2s={res['fleurs'][reg]['yue']['yue_t2s_pct']}%)",
            flush=True,
        )

    # 2) CV17 5-lang
    for reg in ["clean", "vol38_quiet"]:
        active_cv = [(lang, utts) for lang, utts in cv17_test.items() if utts]

        def _eval_cv_lang(lang_item: tuple[str, list[Utterance]]) -> tuple[str, dict[str, Any], float, float]:
            lang, utts = lang_item
            wavs = [aug.make_eval_regime_audio(u.wav, reg, seed=200000 + idx) for idx, u in enumerate(utts)]
            hyps = [t for t, _ in decode_batch(lang, wavs)]
            refs = [u.text for u in utts]
            if lang == "yue":
                sc = score_yue_dual(refs, hyps, t2s)
                return lang, sc, sc["yue_raw_pct"], sc["yue_t2s_pct"]
            sc = met.corpus_error_rate(lang, refs, hyps)
            return lang, sc, sc["ratePct"], sc["ratePct"]

        res["cv17"][reg] = {}
        rates_raw, rates_cal = [], []
        with ThreadPoolExecutor(max_workers=eval_workers) as ex:
            for lang, sc, r_raw, r_cal in ex.map(_eval_cv_lang, active_cv):
                res["cv17"][reg][lang] = sc
                rates_raw.append(r_raw)
                rates_cal.append(r_cal)
        if rates_raw:
            res["cv17"][reg]["macroAvgPct"] = round(float(np.mean(rates_raw)), 2)
            res["cv17"][reg]["macroCalibratedPct"] = round(float(np.mean(rates_cal)), 2)

    # 3) Zero-shot CAiRE/ASCEND 200 mixed + BM-M3-6 (`zh` and `auto` in parallel on disjoint recognizers)
    def _eval_ascend_hint(hint: str) -> tuple[str, dict[str, Any]]:
        out_h: dict[str, Any] = {}
        for reg in ["clean", "vol58_pip", "vol38_quiet"]:
            wavs = [aug.make_eval_regime_audio(u.wav, reg, seed=300000 + idx) for idx, u in enumerate(ascend_mixed)]
            dec = decode_batch(hint, wavs)
            hyps = [t for t, _ in dec]
            out_h[reg] = {
                **met.corpus_error_rate("mixed", [u.text for u in ascend_mixed], hyps),
                "detectedLangs": dict(collections.Counter(l for _, l in dec)),
            }
        bm6_out = {}
        for reg in ["clean", "vol38_quiet"]:
            wavs = [aug.make_eval_regime_audio(u.wav, reg, seed=350000 + idx) for idx, u in enumerate(ascend_bm6)]
            dec = decode_batch(hint, wavs)
            hyps = [t for t, _ in dec]
            bm6_out[reg] = {
                **met.corpus_error_rate("mixed", [u.text for u in ascend_bm6], hyps),
                "details": [{"id": u.uid, "ref": u.text, "hyp": t, "lang": l} for u, (t, l) in zip(ascend_bm6, dec)],
            }
        out_h["bm_m3_6"] = bm6_out
        return hint, out_h

    with ThreadPoolExecutor(max_workers=min(2, eval_workers)) as ex:
        for hint, out_h in ex.map(_eval_ascend_hint, ["zh", "auto"]):
            res["ascend"][hint] = out_h
            print(
                f"  [EVAL {tag}] ASCEND({hint:4s}): clean={out_h['clean']['ratePct']}% "
                f"vol58={out_h['vol58_pip']['ratePct']}% vol38={out_h['vol38_quiet']['ratePct']}% "
                f"bm6_vol38={out_h['bm_m3_6']['vol38_quiet']['ratePct']}%",
                flush=True,
            )

    # 4) Optional CONV12 zero-shot
    if conv12:
        for reg in ["clean", "vol58_pip", "vol38_quiet", "noise5db_babble"]:
            zh_u = [(i, u) for i, u in enumerate(conv12, 1) if u.lang == "zh"]
            en_u = [(i, u) for i, u in enumerate(conv12, 1) if u.lang == "en"]
            with ThreadPoolExecutor(max_workers=min(2, eval_workers)) as ex:
                f_zh = ex.submit(
                    decode_batch,
                    "zh",
                    [aug.make_eval_regime_audio(u.wav, reg, seed=20261217 + i) for i, u in zh_u],
                )
                f_en = ex.submit(
                    decode_batch,
                    "auto",
                    [aug.make_eval_regime_audio(u.wav, reg, seed=20261217 + i) for i, u in en_u],
                )
                zh_h = [t for t, _ in f_zh.result()]
                en_h = [t for t, _ in f_en.result()]
            res["conv12"][reg] = {
                "zh": met.corpus_error_rate("zh", [u.text for _, u in zh_u], zh_h),
                "en": met.corpus_error_rate("en", [u.text for _, u in en_u], en_h),
            }

    # 5) SilenceGuard under BOTH `zh` and `auto`
    nwavs = make_silence_guard_wavs()
    sil_res = {}
    for hint in ["zh", "auto"]:
        dec = decode_batch(hint, nwavs)
        nhyps = [met.strip_sensevoice_tags(t) for t, _ in dec]
        sil_res[hint] = {
            "cleanBlankRate": round(sum(1 for h in nhyps if not h) / 20.0, 3),
            "blankCount": sum(1 for h in nhyps if not h),
            "total": 20,
            "detectedLangs": dict(collections.Counter(l for _, l in dec)),
            "hallucinations": [h for h in nhyps if h][:5],
        }
    res["silenceGuard"] = sil_res["zh"]
    res["silenceGuardAuto"] = sil_res["auto"]
    res["evalSec"] = round(time.perf_counter() - t0, 1)
    return res


def parse_args() -> argparse.Namespace:
    ap = argparse.ArgumentParser(description="BEL-473 SenseVoice-Small v5.1 Colab L4 Trainer")
    ap.add_argument("--manifest", type=pathlib.Path, default=DEFAULT_MANIFEST)
    ap.add_argument("--smoke", action="store_true", help="Fast 1-epoch / 256-sample end-to-end smoke run")
    ap.add_argument("--sv-dir", default=_env_or("BEL473_SV_DIR", "BEL461_SV_DIR", "/content/bel413_probe/SenseVoiceSmall"))
    ap.add_argument("--shipped-dir", default=_env_or("BEL473_SHIPPED_DIR", "BEL461_SHIPPED_DIR", "/content/bel413_probe/shipped"))
    ap.add_argument("--conv-dir", default=_env_or("BEL473_CONV_DIR", "BEL461_CONV_DIR", "/content/conv12"))
    ap.add_argument("--out-dir", default=_env_or("BEL473_OUT_DIR", "BEL461_OUT_DIR", "/content/bel473_sv_v51_out"))
    ap.add_argument("--cache-dir", default=_env_or("BEL473_CACHE_DIR", "BEL461_CACHE_DIR", "/content/bel473_cache"))
    ap.add_argument("--rir-dir", type=pathlib.Path, default=None, help="Optional extra local real RIR WAV directory")
    ap.add_argument("--noise-dir", type=pathlib.Path, default=None, help="Optional extra local commercial-clean noise WAV dir")
    ap.add_argument("--epochs", type=int, default=int(_env_or("BEL473_EPOCHS", "BEL461_EPOCHS", "3")))
    ap.add_argument("--epoch-samples", type=int, default=int(_env_or("BEL473_EPOCH_SAMPLES", "BEL461_EPOCH_SAMPLES", "18000")))
    ap.add_argument("--batch-size", type=int, default=int(_env_or("BEL473_BATCH_SIZE", "BEL461_BATCH_SIZE", "16")))
    ap.add_argument("--grad-accum", type=int, default=int(_env_or("BEL473_GRAD_ACCUM", "BEL461_GRAD_ACCUM", "2")))
    ap.add_argument("--lr", type=float, default=float(_env_or("BEL473_LR_ENC", "BEL461_LR_ENC", "1.3e-4")))
    ap.add_argument("--ema-decay", type=float, default=float(os.environ.get("BEL473_EMA_DECAY", "0.988")))
    ap.add_argument("--l2sp-lambda", type=float, default=float(_env_or("BEL473_L2SP_LAMBDA", "BEL461_L2SP_LAMBDA", "1e-5")))
    ap.add_argument("--cs-weight", type=float, default=float(os.environ.get("BEL473_CS_WEIGHT", "1.35")))
    ap.add_argument("--nospeech-weight", type=float, default=float(os.environ.get("BEL473_NOSPEECH_WEIGHT", "3.5")))
    ap.add_argument("--pin-weight", type=float, default=float(os.environ.get("BEL473_PIN_WEIGHT", "0.55")))
    ap.add_argument("--clean-anchor-prob", type=float, default=float(os.environ.get("BEL473_CLEAN_ANCHOR_PROB", "0.20")))
    ap.add_argument("--clean-guard-margin", type=float, default=float(os.environ.get("BEL473_CLEAN_GUARD_MARGIN", "0.45")))
    ap.add_argument("--pra-rirs", type=int, default=int(os.environ.get("BEL473_PRA_RIRS", "256")))
    ap.add_argument("--num-workers", type=int, default=int(_env_or("BEL473_NUM_WORKERS", "BEL461_NUM_WORKERS", "8")))
    ap.add_argument("--skip-hf-rir", action="store_true", help="Skip HF MIT-IR download (use pyroomacoustics/synthetic RIRs)")
    ap.add_argument("--seed", type=int, default=20261221)
    return ap.parse_args()


def main() -> None:
    args = parse_args()

    # Mandatory pre-flight commercial license gate (AGENTS.md / BEL-411)
    manifest_data = json.loads(args.manifest.read_text(encoding="utf-8"))
    lic_errors = check_license.audit_manifest(manifest_data)
    if lic_errors:
        raise SystemExit(f"LICENSE GATE FAILED ({args.manifest}): {lic_errors}")
    print(f"[LICENSE] PASS: {manifest_data['id']} (target={manifest_data['target']})", flush=True)

    if args.smoke:
        args.epochs = 1
        args.epoch_samples = 256
        args.num_workers = min(args.num_workers, 2)
        args.pra_rirs = 16

    seed_all(args.seed)
    out_dir = pathlib.Path(args.out_dir)
    cache_dir = pathlib.Path(args.cache_dir)
    sv_dir = pathlib.Path(args.sv_dir)
    shipped_dir = pathlib.Path(args.shipped_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    cache_dir.mkdir(parents=True, exist_ok=True)

    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    t_all = time.perf_counter()

    print(
        f"=== BEL-473 SenseVoice v5.1 ({'SMOKE' if args.smoke else 'FULL'} | device={device} | "
        f"epochs={args.epochs} x {args.epoch_samples} | curriculum=80% mono / 17% ZH+EN CS / 3% nospeech) ===",
        flush=True,
    )
    ensure_base_artifacts(sv_dir, shipped_dir)
    t2s = OpenCCT2S(cache_dir)

    student, kwargs = SenseVoiceSmall.from_pretrained(model=str(sv_dir), device="cpu")
    sp = kwargs["tokenizer"].sp
    neg_mean, inv_stddev = load_cmvn(kwargs["frontend_conf"]["cmvn_file"])

    teacher = copy.deepcopy(student).to(device).eval()
    for p in teacher.parameters():
        p.requires_grad_(False)

    # Winning v4 architecture freeze: 100% Frozen Stage-2, Dropout=0 Stage-1
    student = student.to(device)
    for p in student.parameters():
        p.requires_grad_(False)
    for mod in [student.encoder.encoders0, student.encoder.encoders, student.encoder.after_norm]:
        for p in mod.parameters():
            p.requires_grad_(True)
        for m in mod.modules():
            if isinstance(m, nn.Dropout):
                m.p = 0.0

    trainable = sum(p.numel() for p in student.parameters() if p.requires_grad)
    frozen = sum(p.numel() for p in student.parameters() if not p.requires_grad)
    print(f"Params: trainable Stage-1={trainable:,} (dropout=0.0) | FROZEN Stage-2={frozen:,}", flush=True)
    init_params = {n: p.detach().clone() for n, p in student.named_parameters() if p.requires_grad}

    # Step-0 parity guard (ensures zero variance shift into frozen Stage-2)
    student.eval()
    student.encoder.encoders0.train()
    student.encoder.encoders.train()
    student.encoder.after_norm.train()
    with torch.no_grad():
        x_chk = torch.randn(2, 50, 560, device=device)
        xl_chk = torch.tensor([40, 50], dtype=torch.int32, device=device)
        lg_chk = torch.tensor([3, 4], dtype=torch.int32, device=device)
        tn_chk = torch.tensor([14, 14], dtype=torch.int32, device=device)
        l_s, _ = forward_sv_with_h50(student, x_chk, xl_chk, lg_chk, tn_chk)
        l_t, _ = forward_sv_with_h50(teacher, x_chk, xl_chk, lg_chk, tn_chk)
        diff = float((l_s - l_t).abs().max().item())
        print(f"[PARITY] train-mode student vs eval teacher max_abs_diff={diff:.2e}", flush=True)
        assert diff < 1e-5, f"Step-0 parity mismatch: {diff}"

    print("=== Loading Commercial-Clean HF CDN Datasets (FLEURS + CV17 + AISHELL-1 + LibriSpeech) ===", flush=True)
    t_data = time.perf_counter()
    by_lang: dict[str, list[Utterance]] = {l: [] for l in ["zh", "en", "ja", "ko", "yue"]}
    fleurs_dev: dict[str, list[Utterance]] = {l: [] for l in ["zh", "en", "ja", "ko", "yue"]}
    fleurs_test: dict[str, list[Utterance]] = {}
    cv17_test: dict[str, list[Utterance]] = {}

    scale = 0.05 if args.smoke else 1.0
    for lang, cap in [("zh", 2500), ("en", 2500), ("ja", 1800), ("ko", 1800), ("yue", 1600)]:
        by_lang[lang].extend(load_fleurs_split(lang, "train", max(20, int(cap * scale)), shuffle=True))
        fleurs_dev[lang].extend(load_fleurs_split(lang, "dev", max(8, int(45 * scale)), shuffle=False))
        fleurs_test[lang] = load_fleurs_split(lang, "test", max(10, int(100 * scale)), shuffle=False)

    for target_lang, cv_loc, cap in CV17_TRAIN_SOURCES:
        by_lang[target_lang].extend(load_cv17_locale(target_lang, cv_loc, "train", max(15, int(cap * scale))))
    for lang, cv_loc in CV17_TEST_CFG.items():
        cv17_test[lang] = load_cv17_locale(lang, cv_loc, "test", max(8, int(80 * scale)))

    if not args.smoke:
        by_lang["zh"].extend(load_aishell1_train(num_speakers=24, max_items=7500))
        by_lang["en"].extend(load_librispeech_train(num_shards=3, max_items=3500))
    else:
        by_lang["zh"].extend(load_aishell1_train(num_speakers=2, max_items=60))
        by_lang["en"].extend(load_librispeech_train(num_shards=1, max_items=60))

    # Zero-shot read-only eval/val sets (CAiRE/ASCEND CC-BY-SA-4.0 strictly NEVER enters training!)
    ascend_dev, ascend_mixed, ascend_bm6 = load_ascend_zero_shot(dev_cap=16 if args.smoke else 100)
    if args.smoke:
        ascend_mixed = ascend_mixed[:20]
    conv12 = load_conv12_zero_shot(args.conv_dir) if os.path.exists(os.path.join(args.conv_dir, "ref.txt")) else []

    acoustic_pool = FastHFAcousticPool.build(
        cache_dir=cache_dir,
        by_lang=by_lang,
        skip_hf_rir=args.skip_hf_rir,
        rir_dir=args.rir_dir,
        noise_dir=args.noise_dir,
        pra_count=args.pra_rirs,
        smoke=args.smoke,
    )
    print(
        f"Loaded in {time.perf_counter() - t_data:.1f}s | per-lang train:",
        {k: len(v) for k, v in by_lang.items()},
        flush=True,
    )

    dev_ep0 = fast_gpu_dev_eval(
        student,
        fleurs_dev,
        ascend_dev,
        ascend_bm6,
        conv12,
        neg_mean,
        inv_stddev,
        sp,
        t2s,
        device,
    )
    print("Epoch 0 GPU dev baseline:", json.dumps(dev_ep0, ensure_ascii=False), flush=True)

    opt = torch.optim.AdamW([p for p in student.parameters() if p.requires_grad], lr=args.lr, weight_decay=1e-2)
    batches_per_epoch = max(1, args.epoch_samples // args.batch_size)
    steps_per_epoch = math.ceil(batches_per_epoch / args.grad_accum)
    total_steps = max(1, args.epochs * steps_per_epoch)
    warmup_steps = min(120, max(1, int(total_steps * 0.08)))

    def lr_lambda(step: int) -> float:
        if step < warmup_steps:
            return float(step + 1) / float(max(1, warmup_steps))
        prog = (step - warmup_steps) / float(max(1, total_steps - warmup_steps))
        return max(0.05, 0.5 * (1.0 + math.cos(math.pi * prog)))

    sched = torch.optim.lr_scheduler.LambdaLR(opt, lr_lambda)
    ctc_loss_fn = nn.CTCLoss(blank=0, reduction="mean", zero_infinity=True)

    ema_state = {k: v.detach().clone() for k, v in student.state_dict().items()}
    clean_guard = round(dev_ep0["clean"]["macroCalibratedPct"] + args.clean_guard_margin, 2)
    best_ckpt = out_dir / "sensevoice_v51_best.pt"
    soft_ckpt = out_dir / "sensevoice_v51_soft.pt"
    fallback_ckpt = out_dir / "sensevoice_v51_fallback.pt"

    best_strict_score = float("inf")
    best_soft_score = float("inf")
    best_fallback_key: tuple[float, float] = (-1.0, float("inf"))

    # Seed fallback ckpt with ep0 so export always has a valid blob even if interrupted
    torch.save(
        {
            "state_dict": {k: v.cpu() for k, v in student.state_dict().items()},
            "epoch": 0,
            "variant": "init",
            "dev": dev_ep0,
            "jointScore": dev_ep0["jointScore"],
        },
        fallback_ckpt,
    )

    history: list[dict[str, Any]] = [{"epoch": 0, "dev": dev_ep0}]
    global_step = 0
    # SenseVoiceSmall (50 SANM layers) overflows FP16 (>65504); use native BF16 on Ampere+ (SM>=8), pure FP32 on T4.
    use_amp = (device.type == "cuda") and (torch.cuda.get_device_capability()[0] >= 8)
    amp_dtype = torch.bfloat16
    print(f"[AMP] use_amp={use_amp} amp_dtype={'bfloat16' if use_amp else 'float32'}", flush=True)

    for ep in range(1, args.epochs + 1):
        t_ep = time.perf_counter()
        ds = BalancedV51Dataset(
            by_lang=by_lang,
            pool=acoustic_pool,
            t2s=t2s,
            neg_mean=neg_mean,
            inv_stddev=inv_stddev,
            epoch_samples=args.epoch_samples,
            epoch_seed=args.seed + ep * 79,
            clean_anchor_prob=args.clean_anchor_prob,
        )
        batch_sampler = LengthBucketBatchSampler(
            durations=ds.durations,
            batch_size=args.batch_size,
            seed=args.seed + ep * 313,
            mega_factor=32,
            drop_last=True,
        )
        dl_kwargs: dict[str, Any] = {
            "batch_sampler": batch_sampler,
            "num_workers": args.num_workers,
            "pin_memory": (device.type == "cuda"),
            "collate_fn": collate_v51,
        }
        if args.num_workers > 0:
            dl_kwargs["prefetch_factor"] = 3
        dl = DataLoader(ds, **dl_kwargs)

        student.eval()
        student.encoder.encoders0.train()
        student.encoder.encoders.train()
        student.encoder.after_norm.train()

        opt.zero_grad(set_to_none=True)
        run_mono = run_cs = run_nos = run_pin = run_pref = 0.0
        n_b = 0

        for step_i, batch in enumerate(dl, 1):
            xc = batch["x_clean"].to(device, non_blocking=True)
            xd = batch["x_in"].to(device, non_blocking=True)
            xl = batch["x_len"].to(device, non_blocking=True)
            lg = batch["lang"].to(device, non_blocking=True)
            tn = batch["tn"].to(device, non_blocking=True)
            kinds = batch["sample_kind"]
            gold_texts = batch["gold_text"]
            pref0_toks = batch["pref0_tok"]

            with torch.no_grad():
                with torch.amp.autocast("cuda", dtype=amp_dtype, enabled=use_amp):
                    z_t, h50_t = forward_sv_with_h50(teacher, xc, xl, lg, tn)
                t_preds = z_t.argmax(dim=-1).cpu().tolist()
                h50_t_f = h50_t.float()

            with torch.amp.autocast("cuda", dtype=amp_dtype, enabled=use_amp):
                z_s, h50_s = forward_sv_with_h50(student, xd, xl, lg, tn)
            z_s_f = z_s.float()
            h50_s_f = h50_s.float()

            bs, t_tot, _ = z_s_f.shape
            frame_idx = torch.arange(t_tot, device=device).unsqueeze(0)
            valid = (frame_idx < (xl + 4).unsqueeze(1)).unsqueeze(-1)
            xl_list = xl.cpu().tolist()

            mono_idx, mono_targs, mono_lens = [], [], []
            cs_idx, cs_targs, cs_lens = [], [], []
            nos_losses = []
            pref_targets = []

            for i in range(bs):
                kind = kinds[i]
                if kind == "nospeech":
                    L = int(xl_list[i])
                    if L > 0:
                        blank_tgt = torch.zeros((L,), dtype=torch.long, device=device)
                        nos_losses.append(F.cross_entropy(z_s_f[i, 4 : 4 + L, :], blank_tgt))
                    p0 = (
                        TOK_NOSPEECH
                        if int(batch["lang"][i].item()) in (LID_ID["auto"], LID_ID["nospeech"])
                        else t_preds[i][0]
                    )
                    pref_targets.append([p0, TOK_EMO_UNK, TOK_EVENT_UNK, TOK_WITH_ITN])
                elif kind == "cs_gold":
                    ids = [tid for tid in sp.encode_as_ids(gold_texts[i]) if tid != 0]
                    if ids and xl_list[i] > len(ids) + 2:
                        cs_idx.append(i)
                        cs_targs.extend(ids)
                        cs_lens.append(len(ids))
                    tn_tok = TOK_WITH_ITN if int(batch["tn"][i].item()) == TN_WITH_ITN else TOK_WITHOUT_ITN
                    pref_targets.append([int(pref0_toks[i]), TOK_NEUTRAL, TOK_SPEECH, tn_tok])
                else:
                    seq = t_preds[i][4 : xl_list[i] + 4]
                    dedup, prev = [], -1
                    for tok in seq:
                        if tok != prev:
                            if tok != 0:
                                dedup.append(tok)
                            prev = tok
                    if dedup and xl_list[i] > len(dedup) + 2:
                        mono_idx.append(i)
                        mono_targs.extend(dedup)
                        mono_lens.append(len(dedup))
                    pref_targets.append(t_preds[i][:4])

            if mono_idx:
                idx_m = torch.tensor(mono_idx, dtype=torch.long, device=device)
                lp_m = F.log_softmax(z_s_f[idx_m, 4:, :], dim=-1).transpose(0, 1)
                loss_mono = ctc_loss_fn(
                    lp_m,
                    torch.tensor(mono_targs, dtype=torch.long, device=device),
                    xl[idx_m].long(),
                    torch.tensor(mono_lens, dtype=torch.long, device=device),
                )
                if not torch.isfinite(loss_mono):
                    loss_mono = torch.tensor(0.0, device=device)
            else:
                loss_mono = torch.tensor(0.0, device=device)

            if cs_idx:
                idx_c = torch.tensor(cs_idx, dtype=torch.long, device=device)
                lp_c = F.log_softmax(z_s_f[idx_c, 4:, :], dim=-1).transpose(0, 1)
                loss_cs = ctc_loss_fn(
                    lp_c,
                    torch.tensor(cs_targs, dtype=torch.long, device=device),
                    xl[idx_c].long(),
                    torch.tensor(cs_lens, dtype=torch.long, device=device),
                )
                if not torch.isfinite(loss_cs):
                    loss_cs = torch.tensor(0.0, device=device)
            else:
                loss_cs = torch.tensor(0.0, device=device)

            loss_nos = torch.stack(nos_losses).mean() if nos_losses else torch.tensor(0.0, device=device)

            # Batch-fraction normalization (prevents CS / nospeech subsets from overpowering mono!)
            frac_m = len(mono_idx) / float(bs)
            frac_c = len(cs_idx) / float(bs)
            frac_n = len(nos_losses) / float(bs)

            # Clean-Anchor-ONLY cosine pin on mono samples (protects clean parity <= 15.1%)
            clean_mono = [batch["is_clean"][i] and kinds[i] == "mono" for i in range(bs)]
            clean_m = torch.tensor(clean_mono, dtype=torch.bool, device=device)
            if clean_m.any():
                vc = valid[clean_m].float()
                loss_pin = (
                    (1.0 - F.cosine_similarity(h50_s_f[clean_m], h50_t_f[clean_m], dim=-1).unsqueeze(-1)) * vc
                ).sum() / (vc.sum() + 1e-6)
            else:
                loss_pin = torch.tensor(0.0, device=device)

            pref_t = torch.tensor(pref_targets, dtype=torch.long, device=device)
            loss_pref = F.cross_entropy(z_s_f[:, :4, :].reshape(-1, z_s_f.size(-1)), pref_t.reshape(-1))

            l2sp = torch.tensor(0.0, device=device)
            for n_p, p in student.named_parameters():
                if p.requires_grad:
                    l2sp = l2sp + ((p - init_params[n_p]) ** 2).sum()

            loss = (
                1.0 * frac_m * loss_mono
                + args.cs_weight * frac_c * loss_cs
                + args.nospeech_weight * frac_n * loss_nos
                + args.pin_weight * loss_pin
                + 0.22 * loss_pref
                + args.l2sp_lambda * l2sp
            ) / args.grad_accum
            if torch.isfinite(loss):
                loss.backward()
                run_mono += float(loss_mono.item())
                run_cs += float(loss_cs.item())
                run_nos += float(loss_nos.item())
                run_pin += float(loss_pin.item())
                run_pref += float(loss_pref.item())
                n_b += 1

            if step_i % args.grad_accum == 0 or step_i == len(dl):
                torch.nn.utils.clip_grad_norm_(student.parameters(), 1.0)
                opt.step()
                sched.step()
                opt.zero_grad(set_to_none=True)
                global_step += 1
                ema_d = min(args.ema_decay, (1.0 + global_step) / (10.0 + global_step))
                with torch.no_grad():
                    for k, v in student.state_dict().items():
                        if v.is_floating_point():
                            ema_state[k].mul_(ema_d).add_(v.detach(), alpha=1.0 - ema_d)
                        else:
                            ema_state[k].copy_(v.detach())
                if (global_step % 120 == 0 or step_i == len(dl)) and n_b > 0:
                    print(
                        f"  ep={ep} step={global_step}/{total_steps} lr={sched.get_last_lr()[0]:.2e} "
                        f"mono={run_mono/n_b:.3f} cs={run_cs/n_b:.3f} nos={run_nos/n_b:.3f} "
                        f"pin={run_pin/n_b:.4f} pref={run_pref/n_b:.3f}",
                        flush=True,
                    )

        dev_raw = fast_gpu_dev_eval(
            student,
            fleurs_dev,
            ascend_dev,
            ascend_bm6,
            conv12,
            neg_mean,
            inv_stddev,
            sp,
            t2s,
            device,
        )
        saved_raw = copy.deepcopy(student.state_dict())
        student.load_state_dict(ema_state)
        dev_ema = fast_gpu_dev_eval(
            student,
            fleurs_dev,
            ascend_dev,
            ascend_bm6,
            conv12,
            neg_mean,
            inv_stddev,
            sp,
            t2s,
            device,
        )
        print(
            f"Epoch {ep} done in {time.perf_counter() - t_ep:.1f}s | "
            f"RAW clean={dev_raw['clean']['macroCalibratedPct']}% vol38={dev_raw['vol38_quiet']['macroCalibratedPct']}% "
            f"n5={dev_raw['noise5db_babble']['macroCalibratedPct']}% ascAuto38={dev_raw['ascend_dev_auto']['vol38_quiet']}% "
            f"sil={dev_raw['silenceGuardZh']}/{dev_raw['silenceGuardAuto']} joint={dev_raw['jointScore']:.2f} | "
            f"EMA clean={dev_ema['clean']['macroCalibratedPct']}% vol38={dev_ema['vol38_quiet']['macroCalibratedPct']}% "
            f"n5={dev_ema['noise5db_babble']['macroCalibratedPct']}% ascAuto38={dev_ema['ascend_dev_auto']['vol38_quiet']}% "
            f"sil={dev_ema['silenceGuardZh']}/{dev_ema['silenceGuardAuto']} joint={dev_ema['jointScore']:.2f}",
            flush=True,
        )

        # Joint Multi-Objective Best-Checkpoint Gate:
        #   MUST satisfy silenceGuardZh >= 0.95 AND silenceGuardAuto >= 0.95 (plus clean parity guard)
        #   Minimizing 0.65 * fleurs_calibrated_vol38 + 0.35 * ascend_auto_vol38
        for cname, cdev, cstate in [("ema", dev_ema, ema_state), ("raw", dev_raw, saved_raw)]:
            sil_zh = float(cdev["silenceGuardZh"])
            sil_auto = float(cdev["silenceGuardAuto"])
            cal_clean = float(cdev["clean"]["macroCalibratedPct"])
            joint = float(cdev["jointScore"])
            payload = {
                "state_dict": {k: v.cpu() for k, v in cstate.items()},
                "epoch": ep,
                "variant": cname,
                "dev": cdev,
                "jointScore": joint,
            }

            sil_pass = (sil_zh >= 0.95) and (sil_auto >= 0.95)
            if sil_pass and cal_clean <= clean_guard and joint < best_strict_score:
                best_strict_score = joint
                torch.save(payload, best_ckpt)
                print(
                    f"  >>> NEW STRICT BEST ({cname} ep={ep}): joint={joint:.2f} "
                    f"(fleursCal38={cdev['vol38_quiet']['macroCalibratedPct']}%, "
                    f"ascAuto38={cdev['ascend_dev_auto']['vol38_quiet']}%, "
                    f"calClean={cal_clean}% <= {clean_guard}%, sil={sil_zh}/{sil_auto})",
                    flush=True,
                )

            if sil_pass:
                soft_sc = joint + 2.0 * max(0.0, cal_clean - clean_guard)
                if soft_sc < best_soft_score:
                    best_soft_score = soft_sc
                    torch.save(payload, soft_ckpt)

            fb_key = (min(sil_zh, sil_auto), -joint)
            if fb_key > best_fallback_key:
                best_fallback_key = fb_key
                torch.save(payload, fallback_ckpt)

        student.load_state_dict(saved_raw)
        history.append({"epoch": ep, "raw": dev_raw, "ema": dev_ema})

    if best_ckpt.exists():
        chosen_ckpt = best_ckpt
        selection_tier = "strict_joint_gate"
    elif soft_ckpt.exists():
        chosen_ckpt = soft_ckpt
        selection_tier = "soft_clean_fallback"
        print("[SELECT] WARNING: no epoch met clean guard; using soft silenceGuard-passing checkpoint", flush=True)
    else:
        chosen_ckpt = fallback_ckpt
        selection_tier = "unmet_gate_fallback"
        print("[SELECT] WARNING: no epoch reached silenceGuard >= 0.95; using best fallback checkpoint", flush=True)

    print(f"\n=== Exporting Best v5.1 ({selection_tier}) to SherpaOnnxC QUInt8 + Full Evaluation ===", flush=True)
    best_blob = torch.load(chosen_ckpt, map_location="cpu", weights_only=False)
    student.cpu().load_state_dict(best_blob["state_dict"])
    export_dir = out_dir / "exported_v51"
    int8_path, vocab_path, sha_path = export_sherpa_int8(student, str(shipped_dir), export_dir)

    v51_eval = eval_with_sherpa_int8(
        str(int8_path),
        str(vocab_path),
        fleurs_test,
        cv17_test,
        ascend_mixed,
        ascend_bm6,
        conv12,
        t2s,
        tag="sensevoice_v51_int8",
    )

    int8_sha = hashlib.sha256(int8_path.read_bytes()).hexdigest()
    vocab_sha = hashlib.sha256(vocab_path.read_bytes()).hexdigest()

    summary = {
        "schema": "belliedmonkey.bel473-sensevoice-v51-eval.v1",
        "linear": "BEL-473",
        "smoke": args.smoke,
        "manifestId": manifest_data["id"],
        "selectionTier": selection_tier,
        "bestEpoch": best_blob.get("epoch"),
        "bestVariant": best_blob.get("variant"),
        "bestJointScore": best_blob.get("jointScore"),
        "bestDev": best_blob.get("dev"),
        "acousticPool": {
            "mitIrCount": len(acoustic_pool.mit_rirs),
            "pyroomacousticsCount": len(acoustic_pool.pra_rirs),
            "multilingualBabblePoolSize": len(acoustic_pool.babble_speech_pool),
            "extraNoiseCount": len(acoustic_pool.extra_noises),
        },
        "curriculum": {
            "epochs": args.epochs,
            "epochSamples": args.epoch_samples,
            "monoRatio": 0.80,
            "csRatio": 0.17,
            "nospeechRatio": 0.03,
            "cleanAnchorProb": args.clean_anchor_prob,
            "lr": args.lr,
            "emaDecay": args.ema_decay,
            "csWeight": args.cs_weight,
            "nospeechWeight": args.nospeech_weight,
            "pinWeight": args.pin_weight,
        },
        "int8Bytes": int8_path.stat().st_size,
        "int8Sha256": int8_sha,
        "vocabFileSha256": vocab_sha,
        "sha256SumsPath": str(sha_path),
        "totalWallSec": round(time.perf_counter() - t_all, 1),
        "history": history,
        "v51": v51_eval,
    }
    summary_path = out_dir / "bel473_sensevoice_v51_eval.json"
    summary_path.write_text(json.dumps(summary, indent=2, ensure_ascii=False), encoding="utf-8")

    # Compact side-by-side target scorecard vs v4 (mono FLEURS) and v5 (ASCEND + silenceGuard)
    print("\n=== BEL-473 SenseVoice v5.1 FINAL SCORECARD ===", flush=True)
    for reg, v4_ref in V4_FLEURS_TARGETS.items():
        cur_raw = v51_eval["fleurs"][reg]["macroAvgPct"]
        cur_cal = v51_eval["fleurs"][reg]["macroCalibratedPct"]
        yue_t2s = v51_eval["fleurs"][reg]["yue"]["yue_t2s_pct"]
        delta = round(cur_raw - v4_ref, 2)
        print(
            f"  FLEURS {reg:15s}: raw={cur_raw:5.2f}% (vs v4 {v4_ref:5.2f}%, delta={delta:+5.2f}pp) | "
            f"cal={cur_cal:5.2f}% | yue_t2s={yue_t2s:5.2f}%",
            flush=True,
        )
    for hint in ("auto", "zh"):
        for reg in ("clean", "vol58_pip", "vol38_quiet"):
            cur = v51_eval["ascend"][hint][reg]["ratePct"]
            v5_ref = V5_ASCEND_TARGETS[f"{hint}_{reg}"]
            print(
                f"  ASCEND({hint:4s}) {reg:11s}: {cur:5.2f}% (vs v5 {v5_ref:5.2f}%, delta={cur - v5_ref:+5.2f}pp)",
                flush=True,
            )
    print(
        f"  SILENCE GUARD: zh={v51_eval['silenceGuard']['blankCount']}/20 "
        f"({v51_eval['silenceGuard']['cleanBlankRate']}) | "
        f"auto={v51_eval['silenceGuardAuto']['blankCount']}/20 "
        f"({v51_eval['silenceGuardAuto']['cleanBlankRate']}, langs={v51_eval['silenceGuardAuto']['detectedLangs']})",
        flush=True,
    )
    print(f"DONE! Saved {summary_path} ({summary['totalWallSec']}s)", flush=True)


if __name__ == "__main__":
    main()
