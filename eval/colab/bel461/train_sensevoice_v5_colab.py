#!/usr/bin/env python3
"""BEL-461 Wave 3 Track 1: SenseVoice-Small v5 Colab L4 Trainer (4 Root-Cause Fixes).

Evolves BEL-413 v4 (`eval/colab/sensevoice_asr/train_sensevoice_colab.py`) while preserving
its winning Frozen Stage-2 + Pure Discriminative Sequence CTC + Zero-Dropout Stage-1 recipe:

  Fix 1 (Cantonese Coverage):
    - Adds commercial-clean `fsicoli/common_voice_17_0` `yue` AND `zh-HK` (CC0-1.0) into
      the `yue` training/dev/test pools alongside `google/fleurs yue_hant_hk`.
  Fix 2 (Code-Switching Gold CTC + 50/50 auto/lang):
    - Replaces self-teacher pseudo-labels on spliced code-switching with GOLD concatenated
      text CTC (`sp.encode(t2s(cjk) + " " + en)`):
        * Intra-utterance 3-segment `[ZH]+[0.35-1.8s EN]+[ZH]` & `[YUE]+[0.35-1.8s EN]+[YUE]`
        * Inter-utterance 2-segment `ZH+EN` & `YUE+EN`
    - Balances language hint strictly 50% `auto` + 50% `zh`/`yue`, supervising Prefix-0
      toward `<|zh|>`/`<|yue|>` so `auto` stops collapsing to Korean/gibberish under noise.
  Fix 3 (SilenceGuard 0/20 -> >=19/20):
    - Injects 3% `nospeech` silence/ambient-noise negative samples (zero, white/pink/HVAC/
      road/MUSAN noise at -60..-20 dBFS across `auto/zh/en/yue/ja/ko/nospeech` hints) with
      all-frame CTC blank(0) cross-entropy + `<|nospeech|>` prefix-0 supervision.
  Fix 4 (Real Acoustic Augmentation + Dual-Metric yue Calibration):
    - Integrates real `OpenSLR SLR28 RIRS_NOISES` (zero-delay direct-path aligned RIRs,
      Apache-2.0) + real `OpenSLR SLR17 MUSAN` noise/babble/music (CC-BY-4.0), falling back
      cleanly to `augmentations.py` synthetic RIR/noise in `--smoke` or offline runs.
    - Reports dual Cantonese CER (`yue_raw` vs OpenCC `yue_t2s`) alongside `ASCEND(auto)`
      & `ASCEND(zh)` zero-shot MER (`CAiRE/ASCEND` CC-BY-SA-4.0 strictly eval-only!).

Exports a zero-Swift-code-change `SherpaOnnxC`-compatible `model.int8.onnx`, `tokens.txt`,
and `SHA256SUMS`.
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
import sys
import tarfile
import time
import urllib.request
import zipfile
from concurrent.futures import ThreadPoolExecutor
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
from funasr.models.sense_voice.model import SenseVoiceSmall
from funasr.models.transformer.utils.nets_utils import make_pad_mask
from huggingface_hub import hf_hub_download
from onnxruntime.quantization import QuantType, quantize_dynamic
from scipy.signal import resample_poly
from torch.utils.data import DataLoader, Dataset

SV_COMMON_DIR = pathlib.Path(__file__).resolve().parent.parent / "sensevoice_asr"
sys.path.insert(0, str(SV_COMMON_DIR))
import augmentations as aug  # noqa: E402
import metrics as met  # noqa: E402
from sensevoice_frontend import extract_fbank_lfr_cmvn, load_cmvn  # noqa: E402
import sherpa_onnx  # noqa: E402

SR = 16000
MAX_WAV_SEC = 13.0

# SenseVoice embedding query IDs (model.embed)
LID_ID = {"auto": 0, "zh": 3, "en": 4, "yue": 7, "ja": 11, "ko": 12, "nospeech": 13}
TN_WITH_ITN = 14
TN_WITHOUT_ITN = 15

# SenseVoice vocabulary output token IDs (tokens.txt, 25055 vocab)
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

FLEURS_CFG = {
    "zh": "cmn_hans_cn",
    "en": "en_us",
    "ja": "ja_jp",
    "ko": "ko_kr",
    "yue": "yue_hant_hk",
}
# Fix 1: load BOTH `yue` and `zh-HK` from Common Voice 17 (CC0-1.0) into `yue`
CV17_TRAIN_SOURCES: list[tuple[str, str, int]] = [
    ("zh", "zh-CN", 2000),
    ("en", "en", 2000),
    ("ja", "ja", 1000),
    ("ko", "ko", 1000),
    ("yue", "yue", 2000),
    ("yue", "zh-HK", 2000),
]
CV17_TEST_CFG = {"zh": "zh-CN", "en": "en", "ja": "ja", "ko": "ko", "yue": "yue"}
BM_M3_ASCEND_IDS = {"00004", "00009", "00028", "00055", "00066", "00068"}

SLR28_URL = "https://www.openslr.org/resources/28/rirs_noises.zip"
SLR17_URL = "https://www.openslr.org/resources/17/musan.tar.gz"
OPENCC_TS_URL = "https://raw.githubusercontent.com/BYVoid/OpenCC/master/data/dictionary/TSCharacters.txt"


@dataclass
class Utterance:
    uid: str
    lang: str
    text: str
    wav: np.ndarray
    has_itn: bool
    source: str


def seed_all(seed: int = 20261220) -> None:
    random.seed(seed)
    np.random.seed(seed)
    torch.manual_seed(seed)
    if torch.cuda.is_available():
        torch.cuda.manual_seed_all(seed)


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

        ts_path = pathlib.Path(os.environ.get("BEL461_OPENCC_TS", str(cache_dir / "TSCharacters.txt")))
        if not ts_path.exists():
            ts_path.parent.mkdir(parents=True, exist_ok=True)
            try:
                urllib.request.urlretrieve(OPENCC_TS_URL, str(ts_path))
            except Exception as exc:
                print(f"[OpenCC] WARNING: failed to fetch TSCharacters.txt ({exc}); t2s fallback is identity", flush=True)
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


def decode_audio_16k(raw: bytes, min_sec: float = 0.35, max_sec: float = MAX_WAV_SEC) -> np.ndarray | None:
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


# ---------------------------------------------------------------------------
# Commercial-clean corpus loaders (FLEURS, CV17 incl. yue + zh-HK, AISHELL-1, LibriSpeech)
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
            rng = random.Random(f"bel461-fleurs-{lang}-{split}")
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
        rng = random.Random(f"bel461-cv17-{cv_locale}-{split}")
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
            items.append(Utterance(f"cv17_{cv_locale}_{split}_{bn}", target_lang, fname_to_text[bn], wav, True, f"cv17_{cv_locale}"))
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
    rng = random.Random("bel461-aishell1")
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


def load_ascend_test_zero_shot() -> tuple[list[Utterance], list[Utterance]]:
    """STRICTLY READ-ONLY ZERO-SHOT EVAL (CAiRE/ASCEND CC-BY-SA-4.0 — never enters training)."""
    p = hf_hub_download("CAiRE/ASCEND", "main/test-00000-of-00001.parquet", repo_type="dataset")
    tbl = pq.read_table(p, columns=["id", "audio", "transcription", "language"])
    mixed_all, bm6 = [], []
    for uid, aud, txt, lang in zip(
        tbl["id"].to_pylist(), tbl["audio"].to_pylist(), tbl["transcription"].to_pylist(), tbl["language"].to_pylist()
    ):
        uid_s = str(uid)
        raw = aud.get("bytes") if isinstance(aud, dict) else None
        if not raw or not txt:
            continue
        wav = decode_audio_16k(raw, min_sec=0.25, max_sec=20.0)
        if wav is None:
            continue
        utt = Utterance(uid_s, "mixed", str(txt).strip(), wav, True, "ascend_test")
        if uid_s in BM_M3_ASCEND_IDS:
            bm6.append(utt)
        if lang == "mixed":
            mixed_all.append(utt)
    bm6_ids = {u.uid for u in bm6}
    non_bm = [u for u in mixed_all if u.uid not in bm6_ids]
    rng_a = random.Random("bel461-ascend-mixed-200")
    rng_a.shuffle(non_bm)
    return list(bm6) + non_bm[: max(0, 200 - len(bm6))], bm6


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
# Fix 4: Real SLR28 RIRS_NOISES (Apache-2.0) + SLR17 MUSAN (CC-BY-4.0) Pool
# ---------------------------------------------------------------------------
class RealAcousticPool:
    """Zero-delay direct-path-aligned SLR28 RIRs + SLR17 MUSAN noise/babble/music clips."""

    def __init__(self, rirs: list[np.ndarray], noises: list[np.ndarray]) -> None:
        self.rirs = rirs
        self.noises = noises

    @classmethod
    def load(cls, cache_dir: pathlib.Path, skip_download: bool = False, max_rirs: int = 800, max_noises: int = 800) -> "RealAcousticPool":
        if skip_download:
            print("[AcousticPool] --skip-slr-download set; using synthetic RIR + noise only", flush=True)
            return cls([], [])

        cache_dir.mkdir(parents=True, exist_ok=True)
        rirs: list[np.ndarray] = []
        noises: list[np.ndarray] = []

        # 1) OpenSLR SLR28 RIRS_NOISES (Apache-2.0)
        rir_zip = cache_dir / "rirs_noises.zip"
        try:
            if not rir_zip.exists():
                print(f"[SLR28] Downloading {SLR28_URL} ...", flush=True)
                urllib.request.urlretrieve(SLR28_URL, str(rir_zip))
            with zipfile.ZipFile(rir_zip, "r") as zf:
                cand = [
                    n for n in zf.namelist()
                    if n.endswith(".wav") and ("real_rirs" in n or "simulated_rirs" in n)
                ]
                rng = random.Random("bel461-slr28")
                rng.shuffle(cand)
                for name in cand:
                    if len(rirs) >= max_rirs:
                        break
                    try:
                        w, sr = sf.read(io.BytesIO(zf.read(name)), dtype="float32")
                        if w.ndim > 1:
                            w = w[:, 0]
                        if sr != SR:
                            g = math.gcd(int(sr), SR)
                            w = resample_poly(w, SR // g, int(sr) // g).astype(np.float32)
                        # Align direct-path peak to index 0 so convolution is strictly zero-delay!
                        peak_i = int(np.argmax(np.abs(w)))
                        w = w[peak_i : peak_i + int(SR * 0.65)]
                        norm = float(np.sqrt(np.sum(w ** 2) + 1e-12))
                        if len(w) >= 64 and norm > 1e-5:
                            rirs.append((w / norm).astype(np.float32))
                    except Exception:
                        continue
            print(f"[SLR28] Loaded {len(rirs)} zero-delay aligned real/sim RIRs", flush=True)
        except Exception as exc:
            print(f"[SLR28] WARNING: could not load SLR28 ({exc}); falling back to synthetic RIRs", flush=True)

        # 2) OpenSLR SLR17 MUSAN (CC-BY-4.0) — noise + music + babble(speech)
        musan_tgz = cache_dir / "musan.tar.gz"
        musan_dir = cache_dir / "musan_extracted"
        try:
            if not musan_dir.exists():
                if not musan_tgz.exists():
                    print(f"[SLR17] Downloading {SLR17_URL} ...", flush=True)
                    urllib.request.urlretrieve(SLR17_URL, str(musan_tgz))
                musan_dir.mkdir(parents=True, exist_ok=True)
                # Extract noise/ and music/ plus a subset of speech/ for babble mixing
                with tarfile.open(musan_tgz, "r:gz") as tf:
                    members = [
                        m for m in tf.getmembers()
                        if m.isfile() and m.name.endswith(".wav")
                        and any(k in m.name for k in ("/noise/", "/music/", "/speech/"))
                    ]
                    rng = random.Random("bel461-slr17")
                    rng.shuffle(members)
                    for m in members[: max_noises * 2]:
                        if len(noises) >= max_noises:
                            break
                        ef = tf.extractfile(m)
                        if ef is None:
                            continue
                        try:
                            w, sr = sf.read(io.BytesIO(ef.read()), dtype="float32")
                            if w.ndim > 1:
                                w = w.mean(axis=1)
                            if sr != SR:
                                g = math.gcd(int(sr), SR)
                                w = resample_poly(w, SR // g, int(sr) // g).astype(np.float32)
                            if len(w) >= SR * 2:
                                # Keep up to 15s chunk to bound RAM
                                clip = w[: SR * 15].astype(np.float32)
                                out_p = musan_dir / f"musan_{len(noises):04d}.wav"
                                sf.write(str(out_p), clip, SR, subtype="PCM_16")
                                noises.append(clip)
                        except Exception:
                            continue
            else:
                for wp in sorted(musan_dir.glob("*.wav"))[:max_noises]:
                    w, _ = sf.read(str(wp), dtype="float32")
                    if len(w) >= SR * 2:
                        noises.append(w.astype(np.float32))
            print(f"[SLR17] Loaded {len(noises)} MUSAN ambient/music/babble clips", flush=True)
        except Exception as exc:
            print(f"[SLR17] WARNING: could not load SLR17 MUSAN ({exc}); falling back to synthetic noise", flush=True)

        return cls(rirs, noises)

    def convolve_rir(self, x: np.ndarray, rng: np.random.Generator) -> np.ndarray:
        if self.rirs and float(rng.random()) < 0.72:
            ir = self.rirs[int(rng.integers(0, len(self.rirs)))]
            n_fft = 1 << (len(x) + len(ir) - 1).bit_length()
            y = np.fft.irfft(np.fft.rfft(x, n_fft) * np.fft.rfft(ir, n_fft), n_fft)[: len(x)]
            return y.astype(np.float32)
        return aug.apply_room_reverb(x, rng, rt60=float(rng.uniform(0.18, 0.58)))

    def sample_noise(self, length: int, rng: np.random.Generator, prefer_babble: bool = False) -> np.ndarray:
        if self.noises and float(rng.random()) < 0.70:
            clip = self.noises[int(rng.integers(0, len(self.noises)))]
            if len(clip) >= length:
                start = int(rng.integers(0, len(clip) - length + 1))
                return clip[start : start + length].astype(np.float32)
            reps = (length // len(clip)) + 1
            tiled = np.tile(clip, reps)[:length]
            return tiled.astype(np.float32)
        if prefer_babble:
            prof = str(rng.choice(["babble", "hvac", "pink", "road", "music"], p=[0.42, 0.20, 0.14, 0.14, 0.10]))
        else:
            prof = str(rng.choice(["hvac", "pink", "babble", "road", "music"], p=[0.36, 0.22, 0.24, 0.10, 0.08]))
        return aug.synth_noise(length, rng, prof)


def degrade_v5(x_clean: np.ndarray, rng: np.random.Generator, pool: RealAcousticPool) -> np.ndarray:
    """Always-degraded length-preserving compound speakerphone + real SLR28/MUSAN twin."""
    p = float(rng.random())
    y = x_clean.copy()
    if p < 0.72:
        y = pool.convolve_rir(y, rng)
        y = aug.apply_speaker_bandpass(
            y,
            low_hz=float(rng.uniform(180.0, 340.0)),
            high_hz=float(rng.uniform(4600.0, 6800.0)),
        )
        snr = float(rng.uniform(2.0, 16.0))
        y = aug.mix_snr(y, pool.sample_noise(len(y), rng, prefer_babble=False), snr)
        target_db = float(rng.uniform(-38.0, -16.0))
    else:
        if float(rng.random()) < 0.55:
            y = pool.convolve_rir(y, rng)
        snr = float(rng.uniform(1.0, 12.0))
        y = aug.mix_snr(y, pool.sample_noise(len(y), rng, prefer_babble=True), snr)
        target_db = float(rng.uniform(-34.0, -14.0))
    return aug.scale_to_dbfs(y, target_db, use_active=True)


# ---------------------------------------------------------------------------
# Fix 2: Commercial-clean Intra-utterance 3-seg & Inter-utterance 2-seg CS Splicers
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
    max_sec: float = MAX_WAV_SEC - 0.5,
) -> tuple[np.ndarray, str] | None:
    """Build [ZH/YUE] + [0.35-1.8s EN] + [ZH/YUE] intra-utterance code-switching with exact gold text."""
    tot_sec = (len(u_left.wav) + len(u_en.wav) + len(u_right.wav)) / float(SR) + 0.20
    if tot_sec > max_sec:
        return None
    wav = _fade_concat([u_left.wav, u_en.wav, u_right.wav], rng, gap_lo=0.03, gap_hi=0.10)
    t_l = t2s.convert(u_left.text.strip())
    t_m = u_en.text.strip()
    t_r = t2s.convert(u_right.text.strip())
    return wav, f"{t_l} {t_m} {t_r}"


def splice_inter_2seg(
    u_cjk: Utterance,
    u_en: Utterance,
    rng: np.random.Generator,
    t2s: OpenCCT2S,
    max_sec: float = MAX_WAV_SEC - 0.5,
) -> tuple[np.ndarray, str] | None:
    """Build inter-utterance ZH+EN or YUE+EN splice with exact gold text."""
    tot_sec = (len(u_cjk.wav) + len(u_en.wav)) / float(SR) + 0.18
    if tot_sec > max_sec:
        return None
    cjk_txt = t2s.convert(u_cjk.text.strip())
    en_txt = u_en.text.strip()
    if float(rng.random()) < 0.55:
        wav = _fade_concat([u_cjk.wav, u_en.wav], rng, gap_lo=0.05, gap_hi=0.16)
        return wav, f"{cjk_txt} {en_txt}"
    wav = _fade_concat([u_en.wav, u_cjk.wav], rng, gap_lo=0.05, gap_hi=0.16)
    return wav, f"{en_txt} {cjk_txt}"


def sample_nospeech_audio(rng: np.random.Generator, pool: RealAcousticPool) -> np.ndarray:
    """Generate 1.0-6.0s silence / ambient noise negative clip for Fix 3 (`silenceGuard`)."""
    dur = float(rng.uniform(1.0, 6.0))
    n = int(SR * dur)
    mode = float(rng.random())
    if mode < 0.12:
        return np.zeros(n, dtype=np.float32)
    if mode < 0.30:
        # Quiet Gaussian room tone (-60..-42 dBFS)
        db = float(rng.uniform(-60.0, -42.0))
        sigma = 10.0 ** (db / 20.0)
        return np.clip(rng.standard_normal(n).astype(np.float32) * sigma, -1.0, 1.0)
    # Real MUSAN noise/music or synthetic hvac/pink/babble/road at -42..-20 dBFS
    noise = pool.sample_noise(n, rng, prefer_babble=False)
    target_db = float(rng.uniform(-42.0, -20.0))
    return aug.scale_to_dbfs(noise, target_db, use_active=False)


# ---------------------------------------------------------------------------
# SenseVoice Forward / Export / Dataset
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

    def forward(self, x: torch.Tensor, x_length: torch.Tensor, language: torch.Tensor, text_norm: torch.Tensor) -> torch.Tensor:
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
def export_sherpa_int8(model: SenseVoiceSmall, shipped_dir: str, out_dir: pathlib.Path) -> tuple[pathlib.Path, pathlib.Path, pathlib.Path]:
    out_dir.mkdir(parents=True, exist_ok=True)
    fp32_path = out_dir / "model.onnx"
    int8_path = out_dir / "model.int8.onnx"
    tokens_dst = out_dir / "tokens.txt"
    tokens_dst.write_bytes(pathlib.Path(shipped_dir, "tokens.txt").read_bytes())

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
    for p in (int8_path, tokens_dst):
        digest = hashlib.sha256(p.read_bytes()).hexdigest()
        sha_lines.append(f"{digest}  {p.name}")
    sha_path = out_dir / "SHA256SUMS"
    sha_path.write_text("\n".join(sha_lines) + "\n", encoding="utf-8")
    print(f"[EXPORT] {int8_path} ({int8_path.stat().st_size:,} B) + SHA256SUMS", flush=True)
    return int8_path, tokens_dst, sha_path


class BalancedV5Dataset(Dataset):
    """Balanced multi-lingual + gold-CTC code-switching + 3% nospeech negative dataset."""

    def __init__(
        self,
        by_lang: dict[str, list[Utterance]],
        pool: RealAcousticPool,
        t2s: OpenCCT2S,
        neg_mean: np.ndarray,
        inv_stddev: np.ndarray,
        epoch_samples: int,
        epoch_seed: int,
    ):
        self.by_lang = by_lang
        self.pool = pool
        self.t2s = t2s
        self.langs = ["zh", "en", "ja", "ko", "yue"]
        # Elevated Cantonese weight (15%) now backed by FLEURS + CV17 yue + CV17 zh-HK
        self.probs = np.array([0.32, 0.23, 0.15, 0.15, 0.15], dtype=np.float64)
        self.neg_mean = neg_mean
        self.inv_stddev = inv_stddev
        self.epoch_samples = epoch_samples
        self.epoch_seed = epoch_seed

        # Short pools for intra-utterance 3-segment [ZH/YUE]+[0.35-1.8s EN]+[ZH/YUE]
        self.short_en = [u for u in by_lang["en"] if 0.35 <= len(u.wav) / float(SR) <= 1.80]
        if len(self.short_en) < 20:
            self.short_en = [u for u in by_lang["en"] if len(u.wav) / float(SR) <= 2.60] or by_lang["en"]
        self.short_zh = [u for u in by_lang["zh"] if len(u.wav) / float(SR) <= 4.50] or by_lang["zh"]
        self.short_yue = [u for u in by_lang["yue"] if len(u.wav) / float(SR) <= 4.50] or by_lang["yue"]

    def __len__(self) -> int:
        return self.epoch_samples

    def __getitem__(self, idx: int) -> dict[str, Any]:
        rng = np.random.default_rng(self.epoch_seed * 1_000_003 + idx)
        u_draw = float(rng.random())

        # 3% Fix 3: nospeech silence/noise negative samples (fixes silenceGuard 0/20)
        if u_draw < 0.03:
            w_in = sample_nospeech_audio(rng, self.pool)
            fd = extract_fbank_lfr_cmvn(w_in, self.neg_mean, self.inv_stddev)
            hint_lang = str(
                rng.choice(
                    ["auto", "zh", "en", "yue", "ja", "ko", "nospeech"],
                    p=[0.35, 0.25, 0.15, 0.10, 0.05, 0.05, 0.05],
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

        # 16% Fix 2: code-switching (10% 3-seg intra-utterance + 6% 2-seg inter-utterance)
        # Uses GOLD concatenated text CTC, strictly 50% `auto` + 50% `zh`/`yue`!
        if u_draw < 0.19:
            is_yue_cs = float(rng.random()) < 0.30
            base_lang = "yue" if is_yue_cs else "zh"
            pref0_tok = TOK_YUE if is_yue_cs else TOK_ZH
            spliced: tuple[np.ndarray, str] | None = None
            all_has_itn = True

            if u_draw < 0.13:
                # 10% intra-utterance 3-segment: [ZH/YUE] + [0.35-1.8s EN] + [ZH/YUE]
                cjk_short = self.short_yue if is_yue_cs else self.short_zh
                u_l = cjk_short[int(rng.integers(0, len(cjk_short)))]
                u_m = self.short_en[int(rng.integers(0, len(self.short_en)))]
                u_r = cjk_short[int(rng.integers(0, len(cjk_short)))]
                all_has_itn = bool(u_l.has_itn and u_m.has_itn and u_r.has_itn)
                spliced = splice_intra_3seg(u_l, u_m, u_r, rng, self.t2s)
            else:
                # 6% inter-utterance 2-segment: ZH+EN or YUE+EN
                cjk_pool = self.by_lang[base_lang]
                u_cjk = cjk_pool[int(rng.integers(0, len(cjk_pool)))]
                u_en = self.by_lang["en"][int(rng.integers(0, len(self.by_lang["en"])))]
                all_has_itn = bool(u_cjk.has_itn and u_en.has_itn)
                spliced = splice_inter_2seg(u_cjk, u_en, rng, self.t2s)

            if spliced is not None:
                w_base, gold_txt = spliced
                lang_id = LID_ID["auto"] if float(rng.random()) < 0.50 else LID_ID[base_lang]
                tn_id = TN_WITH_ITN if all_has_itn else TN_WITHOUT_ITN
                w_clean = aug.normalize_clean_anchor(w_base, rng)
                is_clean = float(rng.random()) < 0.20
                if is_clean:
                    w_in = aug.scale_to_dbfs(w_clean, float(rng.uniform(-22.0, -10.0)), use_active=True)
                else:
                    w_in = degrade_v5(w_clean, rng, self.pool)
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
                    "pref0_tok": pref0_tok,
                }

        # 81% Mono-lingual balanced acoustic denoising (frozen clean teacher Sequence CTC)
        lang = str(rng.choice(self.langs, p=self.probs))
        pool_l = self.by_lang[lang]
        u = pool_l[int(rng.integers(0, len(pool_l)))]
        w_base = u.wav
        lang_id = LID_ID[lang] if float(rng.random()) < 0.65 else LID_ID["auto"]

        w_clean = aug.normalize_clean_anchor(w_base, rng)
        is_clean = float(rng.random()) < 0.18
        if is_clean:
            w_in = aug.scale_to_dbfs(w_clean, float(rng.uniform(-22.0, -10.0)), use_active=True)
        else:
            w_in = degrade_v5(w_clean, rng, self.pool)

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
            "pref0_tok": {"zh": TOK_ZH, "en": TOK_EN, "yue": TOK_YUE, "ja": TOK_JA, "ko": TOK_KO}[lang],
        }


def collate_v5(batch: list[dict[str, Any]]) -> dict[str, Any]:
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
# Dual-metric GPU dev eval + Full real sherpa_onnx INT8 evaluation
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


@torch.no_grad()
def fast_gpu_dev_eval(
    model: SenseVoiceSmall,
    dev_sets: dict[str, list[Utterance]],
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

    def _decode_gpu(wavs: list[np.ndarray], lang_id: int) -> list[str]:
        feats = [extract_fbank_lfr_cmvn(w, neg_mean, inv_stddev) for w in wavs]
        hyps: list[str] = []
        for b0 in range(0, len(feats), 24):
            bf = feats[b0 : b0 + 24]
            mt = max(f.shape[0] for f in bf)
            xb = torch.zeros((len(bf), mt, 560), dtype=torch.float32, device=device)
            xl = torch.zeros((len(bf),), dtype=torch.int32, device=device)
            for j, f in enumerate(bf):
                xb[j, : f.shape[0]] = torch.from_numpy(f)
                xl[j] = f.shape[0]
            lg = torch.full((len(bf),), lang_id, dtype=torch.int32, device=device)
            tn = torch.full((len(bf),), TN_WITH_ITN, dtype=torch.int32, device=device)
            use_amp = device.type == "cuda"
            with torch.amp.autocast("cuda", dtype=torch.bfloat16, enabled=use_amp):
                logits, _ = forward_sv_with_h50(model, xb, xl, lg, tn)
            preds = logits.argmax(dim=-1).cpu().tolist()
            lens = (xl + 4).cpu().tolist()
            for seq, sl in zip(preds, lens):
                dedup, prev = [], -1
                for tok in seq[4:sl]:
                    if tok != prev:
                        if tok != 0:
                            dedup.append(tok)
                        prev = tok
                hyps.append(sp.decode(dedup))
        return hyps

    for reg in ["clean", "vol58_pip", "vol38_quiet", "noise5db_babble"]:
        out[reg] = {}
        rates_raw, rates_cal = [], []
        for lang, utts in dev_sets.items():
            wavs = [aug.make_eval_regime_audio(u.wav, reg, seed=500000 + i) for i, u in enumerate(utts)]
            hyps = _decode_gpu(wavs, LID_ID[lang])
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

    # Quick ASCEND(auto) BM-M3-6 dev tracker
    if ascend_bm6:
        out["ascend_bm6_auto"] = {}
        for reg in ["clean", "vol38_quiet"]:
            wavs = [aug.make_eval_regime_audio(u.wav, reg, seed=350000 + i) for i, u in enumerate(ascend_bm6)]
            hyps = _decode_gpu(wavs, LID_ID["auto"])
            out["ascend_bm6_auto"][reg] = met.corpus_error_rate("mixed", [u.text for u in ascend_bm6], hyps)["ratePct"]

    # Quick SilenceGuard dev tracker (20 clips, hint=zh)
    nwavs = []
    for i in range(20):
        rng_n = np.random.default_rng(900000 + i)
        prof = ["hvac", "pink", "babble", "road"][i % 4]
        nwavs.append(aug.scale_to_dbfs(aug.synth_noise(SR * 3, rng_n, prof), -32.0 + (i % 4) * 3.0, use_active=False))
    nhyps = [met.strip_sensevoice_tags(h) for h in _decode_gpu(nwavs, LID_ID["zh"])]
    out["silenceGuardZh"] = round(sum(1 for h in nhyps if not h) / 20.0, 3)

    if conv12:
        out["conv12"] = {}
        for reg in ["clean", "vol58_pip", "vol38_quiet"]:
            zh_u = [(i, u) for i, u in enumerate(conv12, 1) if u.lang == "zh"]
            en_u = [(i, u) for i, u in enumerate(conv12, 1) if u.lang == "en"]
            zh_h = _decode_gpu([aug.make_eval_regime_audio(u.wav, reg, seed=20261217 + i) for i, u in zh_u], LID_ID["zh"])
            en_h = _decode_gpu([aug.make_eval_regime_audio(u.wav, reg, seed=20261217 + i) for i, u in en_u], LID_ID["auto"])
            out["conv12"][reg] = {
                "zh": met.corpus_error_rate("zh", [u.text for _, u in zh_u], zh_h)["ratePct"],
                "en": met.corpus_error_rate("en", [u.text for _, u in en_u], en_h)["ratePct"],
            }
    return out


def eval_with_sherpa_int8(
    model_path: str,
    tokens_path: str,
    fleurs_test: dict[str, list[Utterance]],
    cv17_test: dict[str, list[Utterance]],
    ascend_mixed: list[Utterance],
    ascend_bm6: list[Utterance],
    conv12: list[Utterance],
    t2s: OpenCCT2S,
    tag: str,
) -> dict[str, Any]:
    t0 = time.perf_counter()
    recos = {
        lh: sherpa_onnx.OfflineRecognizer.from_sense_voice(
            model=model_path, tokens=tokens_path, language=lh, use_itn=True, num_threads=8, debug=False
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
    for reg in ["clean", "vol58_pip", "vol38_quiet", "noise5db_babble"]:
        res["fleurs"][reg] = {}
        rates_raw, rates_cal = [], []
        for lang, utts in fleurs_test.items():
            wavs = [aug.make_eval_regime_audio(u.wav, reg, seed=100000 + idx) for idx, u in enumerate(utts)]
            hyps = [t for t, _ in decode_batch(lang, wavs)]
            refs = [u.text for u in utts]
            if lang == "yue":
                sc = score_yue_dual(refs, hyps, t2s)
                res["fleurs"][reg]["yue"] = sc
                rates_raw.append(sc["yue_raw_pct"])
                rates_cal.append(sc["yue_t2s_pct"])
            else:
                sc = met.corpus_error_rate(lang, refs, hyps)
                res["fleurs"][reg][lang] = sc
                rates_raw.append(sc["ratePct"])
                rates_cal.append(sc["ratePct"])
        res["fleurs"][reg]["macroAvgPct"] = round(float(np.mean(rates_raw)), 2)
        res["fleurs"][reg]["macroCalibratedPct"] = round(float(np.mean(rates_cal)), 2)
        print(
            f"  [EVAL {tag}] FLEURS {reg:15s}: macroRaw={res['fleurs'][reg]['macroAvgPct']}% "
            f"macroCal={res['fleurs'][reg]['macroCalibratedPct']}% "
            f"(yue raw={res['fleurs'][reg]['yue']['yue_raw_pct']}% t2s={res['fleurs'][reg]['yue']['yue_t2s_pct']}%)",
            flush=True,
        )

    for reg in ["clean", "vol38_quiet"]:
        res["cv17"][reg] = {}
        rates_raw, rates_cal = [], []
        for lang, utts in cv17_test.items():
            if not utts:
                continue
            wavs = [aug.make_eval_regime_audio(u.wav, reg, seed=200000 + idx) for idx, u in enumerate(utts)]
            hyps = [t for t, _ in decode_batch(lang, wavs)]
            refs = [u.text for u in utts]
            if lang == "yue":
                sc = score_yue_dual(refs, hyps, t2s)
                res["cv17"][reg]["yue"] = sc
                rates_raw.append(sc["yue_raw_pct"])
                rates_cal.append(sc["yue_t2s_pct"])
            else:
                sc = met.corpus_error_rate(lang, refs, hyps)
                res["cv17"][reg][lang] = sc
                rates_raw.append(sc["ratePct"])
                rates_cal.append(sc["ratePct"])
        res["cv17"][reg]["macroAvgPct"] = round(float(np.mean(rates_raw)), 2)
        res["cv17"][reg]["macroCalibratedPct"] = round(float(np.mean(rates_cal)), 2)

    for hint in ["zh", "auto"]:
        res["ascend"][hint] = {}
        for reg in ["clean", "vol58_pip", "vol38_quiet"]:
            wavs = [aug.make_eval_regime_audio(u.wav, reg, seed=300000 + idx) for idx, u in enumerate(ascend_mixed)]
            dec = decode_batch(hint, wavs)
            hyps = [t for t, _ in dec]
            res["ascend"][hint][reg] = {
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
        res["ascend"][hint]["bm_m3_6"] = bm6_out
        print(
            f"  [EVAL {tag}] ASCEND({hint:4s}): clean={res['ascend'][hint]['clean']['ratePct']}% "
            f"vol38={res['ascend'][hint]['vol38_quiet']['ratePct']}%",
            flush=True,
        )

    if conv12:
        for reg in ["clean", "vol58_pip", "vol38_quiet", "noise5db_babble"]:
            zh_u = [(i, u) for i, u in enumerate(conv12, 1) if u.lang == "zh"]
            en_u = [(i, u) for i, u in enumerate(conv12, 1) if u.lang == "en"]
            zh_h = [t for t, _ in decode_batch("zh", [aug.make_eval_regime_audio(u.wav, reg, seed=20261217 + i) for i, u in zh_u])]
            en_h = [t for t, _ in decode_batch("auto", [aug.make_eval_regime_audio(u.wav, reg, seed=20261217 + i) for i, u in en_u])]
            res["conv12"][reg] = {
                "zh": met.corpus_error_rate("zh", [u.text for _, u in zh_u], zh_h),
                "en": met.corpus_error_rate("en", [u.text for _, u in en_u], en_h),
            }

    # SilenceGuard under both `zh` and `auto`
    nwavs = []
    for i in range(20):
        rng_n = np.random.default_rng(900000 + i)
        prof = ["hvac", "pink", "babble", "road"][i % 4]
        nwavs.append(aug.scale_to_dbfs(aug.synth_noise(SR * 3, rng_n, prof), -32.0 + (i % 4) * 3.0, use_active=False))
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
    ap = argparse.ArgumentParser(description="BEL-461 SenseVoice-Small v5 Colab L4 Trainer")
    ap.add_argument("--smoke", action="store_true", help="Fast 1-epoch / 256-sample smoke run to validate end-to-end pipeline")
    ap.add_argument("--sv-dir", default=os.environ.get("BEL461_SV_DIR", "/content/bel413_probe/SenseVoiceSmall"))
    ap.add_argument("--shipped-dir", default=os.environ.get("BEL461_SHIPPED_DIR", "/content/bel413_probe/shipped"))
    ap.add_argument("--conv-dir", default=os.environ.get("BEL461_CONV_DIR", "/content/conv12"))
    ap.add_argument("--out-dir", default=os.environ.get("BEL461_OUT_DIR", "/content/bel461_sv_v5_out"))
    ap.add_argument("--cache-dir", default=os.environ.get("BEL461_CACHE_DIR", "/content/bel461_cache"))
    ap.add_argument("--epochs", type=int, default=int(os.environ.get("BEL461_EPOCHS", "2")))
    ap.add_argument("--epoch-samples", type=int, default=int(os.environ.get("BEL461_EPOCH_SAMPLES", "18000")))
    ap.add_argument("--batch-size", type=int, default=int(os.environ.get("BEL461_BATCH_SIZE", "16")))
    ap.add_argument("--grad-accum", type=int, default=int(os.environ.get("BEL461_GRAD_ACCUM", "2")))
    ap.add_argument("--lr", type=float, default=float(os.environ.get("BEL461_LR_ENC", "1.2e-4")))
    ap.add_argument("--l2sp-lambda", type=float, default=float(os.environ.get("BEL461_L2SP_LAMBDA", "1e-5")))
    ap.add_argument("--num-workers", type=int, default=int(os.environ.get("BEL461_NUM_WORKERS", "8")))
    ap.add_argument("--skip-slr-download", action="store_true", help="Skip SLR28/SLR17 downloads (use synthetic fallback)")
    return ap.parse_args()


def main() -> None:
    args = parse_args()
    if args.smoke:
        args.epochs = 1
        args.epoch_samples = 256
        args.num_workers = min(args.num_workers, 2)
        args.skip_slr_download = True

    seed_all(20261220)
    out_dir = pathlib.Path(args.out_dir)
    cache_dir = pathlib.Path(args.cache_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    t_all = time.perf_counter()

    print(
        f"=== BEL-461 SenseVoice v5 ({'SMOKE' if args.smoke else 'FULL'} | device={device} | "
        f"epochs={args.epochs} x {args.epoch_samples}) ===",
        flush=True,
    )
    t2s = OpenCCT2S(cache_dir)

    student, kwargs = SenseVoiceSmall.from_pretrained(model=args.sv_dir, device="cpu")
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

    # Step-0 parity guard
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

    print("=== Loading Commercial-Clean Datasets (FLEURS + CV17[incl. yue+zh-HK] + AISHELL-1 + LibriSpeech) ===", flush=True)
    t_data = time.perf_counter()
    by_lang: dict[str, list[Utterance]] = {l: [] for l in ["zh", "en", "ja", "ko", "yue"]}
    dev_sets: dict[str, list[Utterance]] = {l: [] for l in ["zh", "en", "ja", "ko", "yue"]}
    fleurs_test: dict[str, list[Utterance]] = {}
    cv17_test: dict[str, list[Utterance]] = {}

    scale = 0.05 if args.smoke else 1.0
    for lang, cap in [("zh", 2500), ("en", 2500), ("ja", 1800), ("ko", 1800), ("yue", 1600)]:
        by_lang[lang].extend(load_fleurs_split(lang, "train", max(20, int(cap * scale)), shuffle=True))
        dev_sets[lang].extend(load_fleurs_split(lang, "dev", max(8, int(45 * scale)), shuffle=False))
        fleurs_test[lang] = load_fleurs_split(lang, "test", max(10, int(100 * scale)), shuffle=False)

    for target_lang, cv_loc, cap in CV17_TRAIN_SOURCES:
        by_lang[target_lang].extend(load_cv17_locale(target_lang, cv_loc, "train", max(15, int(cap * scale))))
        if cv_loc in ("zh-CN", "en", "yue"):
            dev_sets[target_lang].extend(load_cv17_locale(target_lang, cv_loc, "dev", max(5, int(30 * scale))))
    for lang, cv_loc in CV17_TEST_CFG.items():
        cv17_test[lang] = load_cv17_locale(lang, cv_loc, "test", max(8, int(80 * scale)))

    if not args.smoke:
        by_lang["zh"].extend(load_aishell1_train(num_speakers=24, max_items=7500))
        by_lang["en"].extend(load_librispeech_train(num_shards=3, max_items=3500))
    else:
        by_lang["zh"].extend(load_aishell1_train(num_speakers=2, max_items=60))
        by_lang["en"].extend(load_librispeech_train(num_shards=1, max_items=60))

    # Zero-shot read-only eval sets (ASCEND CC-BY-SA-4.0 never touches training!)
    ascend_mixed, ascend_bm6 = load_ascend_test_zero_shot()
    if args.smoke:
        ascend_mixed = ascend_mixed[:20]
    conv12 = load_conv12_zero_shot(args.conv_dir) if os.path.exists(os.path.join(args.conv_dir, "ref.txt")) else []
    acoustic_pool = RealAcousticPool.load(cache_dir, skip_download=args.skip_slr_download)
    print(f"Loaded in {time.perf_counter() - t_data:.1f}s | per-lang train:", {k: len(v) for k, v in by_lang.items()}, flush=True)

    dev_ep0 = fast_gpu_dev_eval(student, dev_sets, ascend_bm6, conv12, neg_mean, inv_stddev, sp, t2s, device)
    print("Epoch 0 GPU dev baseline:", json.dumps(dev_ep0, ensure_ascii=False), flush=True)

    opt = torch.optim.AdamW([p for p in student.parameters() if p.requires_grad], lr=args.lr, weight_decay=1e-2)
    steps_per_epoch = math.ceil(args.epoch_samples / (args.batch_size * args.grad_accum))
    total_steps = max(1, args.epochs * steps_per_epoch)
    warmup_steps = min(80, max(1, total_steps // 10))

    def lr_lambda(step: int) -> float:
        if step < warmup_steps:
            return float(step + 1) / float(max(1, warmup_steps))
        prog = (step - warmup_steps) / float(max(1, total_steps - warmup_steps))
        return max(0.05, 0.5 * (1.0 + math.cos(math.pi * prog)))

    sched = torch.optim.lr_scheduler.LambdaLR(opt, lr_lambda)
    ctc_loss_fn = nn.CTCLoss(blank=0, reduction="mean", zero_infinity=True)

    ema_state = {k: v.detach().clone() for k, v in student.state_dict().items()}
    best_score = (
        dev_ep0["vol38_quiet"]["macroCalibratedPct"]
        + 0.7 * dev_ep0["vol58_pip"]["macroCalibratedPct"]
        + 0.5 * dev_ep0["noise5db_babble"]["macroCalibratedPct"]
    )
    clean_guard = dev_ep0["clean"]["macroCalibratedPct"] + 0.50
    best_ckpt = out_dir / "sensevoice_v5_best.pt"
    torch.save({"state_dict": {k: v.cpu() for k, v in student.state_dict().items()}, "epoch": 0, "dev": dev_ep0}, best_ckpt)

    history: list[dict[str, Any]] = [{"epoch": 0, "dev": dev_ep0}]
    global_step = 0
    use_amp = device.type == "cuda"

    for ep in range(1, args.epochs + 1):
        t_ep = time.perf_counter()
        ds = BalancedV5Dataset(by_lang, acoustic_pool, t2s, neg_mean, inv_stddev, args.epoch_samples, epoch_seed=ep * 73)
        dl = DataLoader(
            ds,
            batch_size=args.batch_size,
            shuffle=True,
            num_workers=args.num_workers,
            pin_memory=(device.type == "cuda"),
            collate_fn=collate_v5,
            drop_last=True,
        )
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
                with torch.amp.autocast("cuda", dtype=torch.bfloat16, enabled=use_amp):
                    z_t, h50_t = forward_sv_with_h50(teacher, xc, xl, lg, tn)
                t_preds = z_t.argmax(dim=-1).cpu().tolist()
                h50_t_f = h50_t.float()

            with torch.amp.autocast("cuda", dtype=torch.bfloat16, enabled=use_amp):
                z_s, h50_s = forward_sv_with_h50(student, xd, xl, lg, tn)
            z_s_f = z_s.float()
            h50_s_f = h50_s.float()

            bs, t_tot, _ = z_s_f.shape
            frame_idx = torch.arange(t_tot, device=device).unsqueeze(0)
            valid = (frame_idx < (xl + 4).unsqueeze(1)).unsqueeze(-1)
            xl_list = xl.cpu().tolist()

            # 1a) Mono-lingual: Alignment-free Clean-Teacher Sequence CTC
            mono_idx, mono_targs, mono_lens = [], [], []
            # 1b) Code-switching (Fix 2): GOLD concatenated text CTC
            cs_idx, cs_targs, cs_lens = [], [], []
            # 1c) Nospeech silence/noise negative (Fix 3): All-frame blank(0) CE
            nos_losses = []
            # Prefix-4 targets
            pref_targets = []

            for i in range(bs):
                kind = kinds[i]
                if kind == "nospeech":
                    L = int(xl_list[i])
                    if L > 0:
                        blank_tgt = torch.zeros((L,), dtype=torch.long, device=device)
                        nos_losses.append(F.cross_entropy(z_s_f[i, 4 : 4 + L, :], blank_tgt))
                    # Predict <|nospeech|> on pos 0 for auto/nospeech; keep existing pos 0 for pinned lang
                    p0 = TOK_NOSPEECH if int(batch["lang"][i].item()) in (LID_ID["auto"], LID_ID["nospeech"]) else t_preds[i][0]
                    pref_targets.append([p0, TOK_EMO_UNK, TOK_EVENT_UNK, TOK_WITH_ITN])
                elif kind == "cs_gold":
                    ids = [tid for tid in sp.encode_as_ids(gold_texts[i]) if tid != 0]
                    if ids and xl_list[i] > len(ids) + 2:
                        cs_idx.append(i)
                        cs_targs.extend(ids)
                        cs_lens.append(len(ids))
                    # Supervise pos 0 to <|zh|> or <|yue|> even when hint=auto (prevents ko/gibberish collapse)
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

            # 2) Clean-Anchor-ONLY cosine pin on mono samples (preserves clean parity!)
            clean_mono = [batch["is_clean"][i] and kinds[i] == "mono" for i in range(bs)]
            clean_m = torch.tensor(clean_mono, dtype=torch.bool, device=device)
            if clean_m.any():
                vc = valid[clean_m].float()
                loss_pin = (
                    (1.0 - F.cosine_similarity(h50_s_f[clean_m], h50_t_f[clean_m], dim=-1).unsqueeze(-1)) * vc
                ).sum() / (vc.sum() + 1e-6)
            else:
                loss_pin = torch.tensor(0.0, device=device)

            # 3) Prefix-4 CE
            pref_t = torch.tensor(pref_targets, dtype=torch.long, device=device)
            loss_pref = F.cross_entropy(z_s_f[:, :4, :].reshape(-1, z_s_f.size(-1)), pref_t.reshape(-1))

            # 4) Gentle L2-SP
            l2sp = torch.tensor(0.0, device=device)
            for n_p, p in student.named_parameters():
                if p.requires_grad:
                    l2sp = l2sp + ((p - init_params[n_p]) ** 2).sum()

            loss = (
                1.0 * loss_mono
                + 1.2 * loss_cs
                + 0.8 * loss_nos
                + 0.50 * loss_pin
                + 0.25 * loss_pref
                + args.l2sp_lambda * l2sp
            ) / args.grad_accum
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
                with torch.no_grad():
                    for k, v in student.state_dict().items():
                        if v.is_floating_point():
                            ema_state[k].mul_(0.985).add_(v.detach(), alpha=0.015)
                        else:
                            ema_state[k].copy_(v.detach())
                if global_step % 100 == 0 or step_i == len(dl):
                    print(
                        f"  ep={ep} step={global_step}/{total_steps} lr={sched.get_last_lr()[0]:.2e} "
                        f"mono={run_mono/n_b:.3f} cs={run_cs/n_b:.3f} nos={run_nos/n_b:.3f} "
                        f"pin={run_pin/n_b:.4f} pref={run_pref/n_b:.3f}",
                        flush=True,
                    )

        dev_raw = fast_gpu_dev_eval(student, dev_sets, ascend_bm6, conv12, neg_mean, inv_stddev, sp, t2s, device)
        saved_raw = copy.deepcopy(student.state_dict())
        student.load_state_dict(ema_state)
        dev_ema = fast_gpu_dev_eval(student, dev_sets, ascend_bm6, conv12, neg_mean, inv_stddev, sp, t2s, device)
        print(
            f"Epoch {ep} done in {time.perf_counter() - t_ep:.1f}s | "
            f"RAW calClean={dev_raw['clean']['macroCalibratedPct']}% calVol38={dev_raw['vol38_quiet']['macroCalibratedPct']}% "
            f"yueT2S={dev_raw['clean']['yue_t2s']}% silZh={dev_raw['silenceGuardZh']} | "
            f"EMA calClean={dev_ema['clean']['macroCalibratedPct']}% calVol38={dev_ema['vol38_quiet']['macroCalibratedPct']}% "
            f"yueT2S={dev_ema['clean']['yue_t2s']}% silZh={dev_ema['silenceGuardZh']}",
            flush=True,
        )

        for cname, cdev, cstate in [("ema", dev_ema, ema_state), ("raw", dev_raw, saved_raw)]:
            sc_val = (
                cdev["vol38_quiet"]["macroCalibratedPct"]
                + 0.7 * cdev["vol58_pip"]["macroCalibratedPct"]
                + 0.5 * cdev["noise5db_babble"]["macroCalibratedPct"]
            )
            if cdev["clean"]["macroCalibratedPct"] <= clean_guard and sc_val < best_score:
                best_score = sc_val
                torch.save(
                    {"state_dict": {k: v.cpu() for k, v in cstate.items()}, "epoch": ep, "variant": cname, "dev": cdev},
                    best_ckpt,
                )
                print(f"  >>> NEW BEST ({cname} ep={ep}): score={sc_val:.2f} silZh={cdev['silenceGuardZh']}", flush=True)

        student.load_state_dict(saved_raw)
        history.append({"epoch": ep, "raw": dev_raw, "ema": dev_ema})

    print("\n=== Exporting Best v5 to SherpaOnnxC QUInt8 + Full Evaluation ===", flush=True)
    best_blob = torch.load(best_ckpt, map_location="cpu", weights_only=False)
    student.cpu().load_state_dict(best_blob["state_dict"])
    export_dir = out_dir / "exported_v5"
    int8_path, tokens_path, sha_path = export_sherpa_int8(student, args.shipped_dir, export_dir)

    v5_eval = eval_with_sherpa_int8(
        str(int8_path),
        str(tokens_path),
        fleurs_test,
        cv17_test,
        ascend_mixed,
        ascend_bm6,
        conv12,
        t2s,
        tag="sensevoice_v5_int8",
    )
    summary = {
        "schema": "belliedmonkey.bel461-sensevoice-v5-eval.v1",
        "smoke": args.smoke,
        "bestEpoch": best_blob.get("epoch"),
        "bestVariant": best_blob.get("variant"),
        "bestDev": best_blob.get("dev"),
        "int8Bytes": int8_path.stat().st_size,
        "int8Sha256": hashlib.sha256(int8_path.read_bytes()).hexdigest(),
        "sha256SumsPath": str(sha_path),
        "totalWallSec": round(time.perf_counter() - t_all, 1),
        "history": history,
        "v5": v5_eval,
    }
    summary_path = out_dir / "bel461_sensevoice_v5_eval.json"
    summary_path.write_text(json.dumps(summary, indent=2, ensure_ascii=False), encoding="utf-8")
    print(f"DONE! Saved {summary_path} ({summary['totalWallSec']}s)", flush=True)


if __name__ == "__main__":
    main()
