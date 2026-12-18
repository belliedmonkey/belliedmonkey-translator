#!/usr/bin/env python3
"""BEL-413 Wave 1.2B Step 2: 8-Language (+zh/en Replay) Low-Volume Speakerphone Whisper Distillation.

Supports BOTH architectures via `BEL413_DECODER_LAYERS`:
  - `12`: Full `openai/whisper-small` (12-enc + 12-dec, 244M, ~250 MB raw INT8)
  - `4`:  Distilled `whisper-small-turbo` (12-enc + 4-dec initialized from layers [0,4,8,11],
          ~165M, ~173 MB raw INT8, ~2.5-3x faster autoregressive decoding on iPhone CPU!)

Training recipe (100% commercial-shippable: MIT weights + CC-BY-4.0 / CC0-1.0 / Apache-2.0 data):
  - 8 SenseVoice-missing languages (80% sampling weight):
      th (14%), ar (14%), ru (8.7%), fr (8.7%), de (8.7%), es (8.7%), pt (8.7%), it (8.5%)
  - 2 lightweight bilingual-conversation replay languages (20% sampling weight):
      zh (10%), en (10%)  -- ensures single-model RAM footprint on iPhone for e.g. zh<->th / en<->ar!
  - Dual Supervision:
      1. 0.50 * Label-Smoothed Gold CE on degraded speakerphone audio (80% compound/noise, 20% clean)
      2. 0.50 * Clean-Audio Soft-Logit KL Distillation from frozen `openai/whisper-large-v3-turbo` (MIT, 809M)
         over the 100%-shared content+EOT BPE vocabulary `0..50257`!
      3. 2% pure ambient noise -> immediate `<|endoftext|>` to kill Whisper silence hallucinations!
"""

from __future__ import annotations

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
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from typing import Any

os.environ.setdefault("HF_HUB_DISABLE_IMPLICIT_TOKEN", "1")
os.environ.setdefault("HF_HUB_DISABLE_XET", "1")

import numpy as np
import pyarrow.parquet as pq
import soundfile as sf
import torch
import torch.nn as nn
import torch.nn.functional as F
from huggingface_hub import hf_hub_download
from scipy.signal import resample_poly
from torch.utils.data import DataLoader, Dataset
from transformers import WhisperForConditionalGeneration, WhisperProcessor
import sherpa_onnx

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
import augmentations as aug  # noqa: E402
import metrics_12lang as m12  # noqa: E402
from export_whisper_sherpa import export_hf_whisper_to_sherpa_int8  # noqa: E402

SR = 16000
DECODER_LAYERS = int(os.environ.get("BEL413_DECODER_LAYERS", "12"))
PREFIX = "small-turbo" if DECODER_LAYERS == 4 else "small"
OUT_DIR = pathlib.Path(os.environ.get("BEL413_WHISPER_TRAIN_OUT", f"/content/bel413_whisper_{PREFIX}_out"))
CACHED_BENCH = pathlib.Path(os.environ.get("BEL413_CACHED_WHISPER_BENCH", "/content/bel413_whisper_bench/bel413_whisper_zeroshot_bench.json"))

EPOCHS = int(os.environ.get("BEL413_WHISPER_EPOCHS", "3"))
EPOCH_SAMPLES = int(os.environ.get("BEL413_WHISPER_EPOCH_SAMPLES", "14000"))
BATCH_SIZE = int(os.environ.get("BEL413_WHISPER_BATCH_SIZE", "8"))
GRAD_ACCUM = int(os.environ.get("BEL413_WHISPER_GRAD_ACCUM", "4"))
LR_ENC = float(os.environ.get("BEL413_WHISPER_LR_ENC", "3e-5"))
LR_DEC = float(os.environ.get("BEL413_WHISPER_LR_DEC", "8e-5" if DECODER_LAYERS == 4 else "3e-5"))
KD_ALPHA = float(os.environ.get("BEL413_WHISPER_KD_ALPHA", "0.50"))
KD_TEMP = float(os.environ.get("BEL413_WHISPER_KD_TEMP", "2.0"))
NUM_WORKERS = int(os.environ.get("BEL413_NUM_WORKERS", "6"))
MAX_WAV_SEC = 15.0
MAX_TOKENS = 160
SHARED_VOCAB = 50258  # 0..50256 BPE content + 50257 <|endoftext|> — 100% identical between small & large-v3-turbo!

FLEURS_10 = {
    "th": "th_th",
    "ar": "ar_eg",
    "ru": "ru_ru",
    "fr": "fr_fr",
    "de": "de_de",
    "es": "es_419",
    "pt": "pt_br",
    "it": "it_it",
    "zh": "cmn_hans_cn",
    "en": "en_us",
}
CV17_10 = {
    "th": "th",
    "ar": "ar",
    "ru": "ru",
    "fr": "fr",
    "de": "de",
    "es": "es",
    "pt": "pt",
    "it": "it",
    "zh": "zh-CN",
    "en": "en",
}
MISSING_8 = ["th", "ar", "ru", "fr", "de", "es", "pt", "it"]
REPLAY_2 = ["zh", "en"]
ALL_10 = MISSING_8 + REPLAY_2

# 80% weight on 8 SenseVoice-missing languages (extra weight on hardest th & ar!) + 20% zh/en replay
LANG_PROBS = np.array([0.14, 0.14, 0.087, 0.087, 0.087, 0.087, 0.087, 0.085, 0.10, 0.10], dtype=np.float64)
LANG_PROBS /= LANG_PROBS.sum()


@dataclass
class Utterance:
    uid: str
    lang: str
    text: str
    wav: np.ndarray
    source: str


def seed_all(seed: int = 20261217) -> None:
    random.seed(seed)
    np.random.seed(seed)
    torch.manual_seed(seed)
    if torch.cuda.is_available():
        torch.cuda.manual_seed_all(seed)


def decode_wav_16k(raw: bytes, min_sec: float = 0.5, max_sec: float = MAX_WAV_SEC) -> np.ndarray | None:
    try:
        w, sr = sf.read(io.BytesIO(raw), dtype="float32")
        if w.ndim > 1:
            w = w.mean(axis=1)
        if sr != SR:
            g = math.gcd(int(sr), SR)
            w = resample_poly(w, SR // g, int(sr) // g).astype(np.float32)
        dur = len(w) / float(SR)
        if dur < min_sec or dur > max_sec:
            return None
        if float(np.sqrt(np.mean(w ** 2) + 1e-12)) < 1e-4:
            return None
        return np.clip(w, -1.0, 1.0).astype(np.float32)
    except Exception:
        return None


def load_fleurs_split(lang: str, split: str, max_items: int, shuffle: bool) -> list[Utterance]:
    cfg = FLEURS_10[lang]
    tsv_path = hf_hub_download("google/fleurs", f"data/{cfg}/{split}.tsv", repo_type="dataset")
    tar_path = hf_hub_download("google/fleurs", f"data/{cfg}/audio/{split}.tar.gz", repo_type="dataset")
    f2t: dict[str, str] = {}
    with open(tsv_path, "r", encoding="utf-8") as f:
        for line in f:
            parts = line.rstrip("\n").split("\t")
            if len(parts) >= 3 and parts[1].endswith(".wav") and parts[2].strip():
                f2t[parts[1]] = parts[2].strip()
    with tarfile.open(tar_path, "r:gz") as tf:
        members = [m for m in tf.getmembers() if m.isfile() and os.path.basename(m.name) in f2t]
        members.sort(key=lambda m: m.name)
        want = min(len(members), int(max_items * 1.4) + 24)
        if shuffle:
            rng = random.Random(f"bel413-w-fleurs-{lang}-{split}")
            chosen = rng.sample(members, want)
            chosen.sort(key=lambda m: m.offset)
            rank = None
        else:
            prefix = members[:want]
            rank = {m.name: i for i, m in enumerate(prefix)}
            chosen = sorted(prefix, key=lambda m: m.offset)
        extracted = []
        for i_m, m in enumerate(chosen):
            ef = tf.extractfile(m)
            if ef is None:
                continue
            wav = decode_wav_16k(ef.read())
            if wav is None:
                continue
            bn = os.path.basename(m.name)
            utt = Utterance(f"fleurs_{lang}_{split}_{bn}", lang, f2t[bn], wav, "fleurs")
            extracted.append((i_m if rank is None else rank[m.name], utt))
            if rank is None and len(extracted) >= max_items:
                break
        if rank is not None:
            extracted.sort(key=lambda x: x[0])
        items = [u for _, u in extracted[:max_items]]
    print(f"  [FLEURS] {lang:2s}/{split:5s}: {len(items)} utts", flush=True)
    return items


def load_cv17_split(lang: str, split: str, max_items: int) -> list[Utterance]:
    cv = CV17_10[lang]
    try:
        tsv_path = hf_hub_download("fsicoli/common_voice_17_0", f"transcript/{cv}/{split}.tsv", repo_type="dataset")
        tar_path = hf_hub_download("fsicoli/common_voice_17_0", f"audio/{cv}/{split}/{cv}_{split}_0.tar", repo_type="dataset")
    except Exception as e:
        print(f"  [CV17]   {lang:2s}/{split:5s}: skipped ({e})", flush=True)
        return []
    f2t: dict[str, str] = {}
    with open(tsv_path, "r", encoding="utf-8", errors="replace") as f:
        header = f.readline().rstrip("\r\n").split("\t")
        try:
            i_path = header.index("path")
            i_sent = header.index("sentence")
        except ValueError:
            i_path, i_sent = 1, 2
        for line in f:
            parts = line.rstrip("\r\n").split("\t")
            if len(parts) > max(i_path, i_sent):
                p = parts[i_path].strip()
                s = parts[i_sent].strip()
                if p and s:
                    f2t[os.path.basename(p)] = s
    items: list[Utterance] = []
    with tarfile.open(tar_path, "r") as tf:
        members = [m for m in tf.getmembers() if m.isfile() and os.path.basename(m.name) in f2t]
        members.sort(key=lambda m: m.name)
        rng = random.Random(f"bel413-w-cv17-{lang}-{split}")
        want = min(len(members), int(max_items * 1.45) + 32)
        chosen = rng.sample(members, want) if want < len(members) else members
        chosen.sort(key=lambda m: m.offset)
        for m in chosen:
            if len(items) >= max_items:
                break
            ef = tf.extractfile(m)
            if ef is None:
                continue
            wav = decode_wav_16k(ef.read())
            if wav is None:
                continue
            bn = os.path.basename(m.name)
            items.append(Utterance(f"cv17_{lang}_{split}_{bn}", lang, f2t[bn], wav, "cv17"))
    print(f"  [CV17]   {lang:2s}/{split:5s}: {len(items)} utts", flush=True)
    return items


def load_aishell1_replay(num_speakers: int = 8, max_items: int = 1500) -> list[Utterance]:
    tx_path = hf_hub_download("AISHELL/AISHELL-1", "data_aishell/transcript/aishell_transcript_v0.8.txt", repo_type="dataset")
    u2t: dict[str, str] = {}
    with open(tx_path, "r", encoding="utf-8") as f:
        for line in f:
            p = line.strip().split()
            if len(p) >= 2:
                u2t[p[0]] = "".join(p[1:])
    items: list[Utterance] = []
    for spk in [f"S{i:04d}" for i in range(2, 2 + num_speakers)]:
        tp = hf_hub_download("AISHELL/AISHELL-1", f"data_aishell/wav/{spk}.tar.gz", repo_type="dataset")
        with tarfile.open(tp, "r:gz") as tf:
            for m in tf.getmembers():
                if not m.isfile() or not m.name.endswith(".wav"):
                    continue
                uid = os.path.splitext(os.path.basename(m.name))[0]
                txt = u2t.get(uid)
                if not txt:
                    continue
                ef = tf.extractfile(m)
                if ef is None:
                    continue
                w = decode_wav_16k(ef.read(), min_sec=0.8, max_sec=11.0)
                if w is not None:
                    items.append(Utterance(f"aishell_{uid}", "zh", txt, w, "aishell1"))
    random.Random("bel413-w-aishell").shuffle(items)
    items = items[:max_items]
    print(f"  [AISHELL-1] zh replay: {len(items)} utts", flush=True)
    return items


def load_librispeech_replay(num_shards: int = 1, max_items: int = 1200) -> list[Utterance]:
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
            w = decode_wav_16k(raw, min_sec=0.8, max_sec=11.0)
            if w is not None:
                items.append(Utterance(f"ls_{uid}", "en", txt.strip().capitalize(), w, "librispeech"))
    print(f"  [LibriSpeech] en replay: {len(items)} utts", flush=True)
    return items


def build_student_model(decoder_layers: int) -> WhisperForConditionalGeneration:
    src = WhisperForConditionalGeneration.from_pretrained("openai/whisper-small")
    if decoder_layers == 12:
        return src
    if decoder_layers == 4:
        cfg4 = copy.deepcopy(src.config)
        cfg4.decoder_layers = 4
        m4 = WhisperForConditionalGeneration(cfg4)
        sd_src = src.state_dict()
        sd_dst = m4.state_dict()
        layer_map = {0: 0, 1: 4, 2: 8, 3: 11}
        for k in sd_dst:
            if k.startswith("model.decoder.layers."):
                parts = k.split(".")
                dst_i = int(parts[3])
                src_k = ".".join(parts[:3] + [str(layer_map[dst_i])] + parts[4:])
                sd_dst[k] = sd_src[src_k].clone()
            else:
                sd_dst[k] = sd_src[k].clone()
        m4.load_state_dict(sd_dst, strict=True)
        return m4
    raise ValueError(f"Unsupported DECODER_LAYERS={decoder_layers}")


def degrade_speakerphone(x_clean: np.ndarray, rng: np.random.Generator) -> np.ndarray:
    p = float(rng.random())
    y = x_clean.copy()
    if p < 0.72:
        y = aug.apply_room_reverb(y, rng, rt60=float(rng.uniform(0.18, 0.56)))
        y = aug.apply_speaker_bandpass(y, float(rng.uniform(180.0, 340.0)), float(rng.uniform(4600.0, 6800.0)))
        prof = str(rng.choice(["hvac", "pink", "babble", "road", "music"], p=[0.38, 0.22, 0.22, 0.10, 0.08]))
        y = aug.mix_snr(y, aug.synth_noise(len(y), rng, prof), float(rng.uniform(3.0, 16.0)))
        return aug.scale_to_dbfs(y, float(rng.uniform(-38.0, -16.0)), use_active=True)
    if float(rng.random()) < 0.55:
        y = aug.apply_room_reverb(y, rng, rt60=float(rng.uniform(0.15, 0.42)))
    prof = str(rng.choice(["babble", "hvac", "pink", "road", "music"], p=[0.42, 0.20, 0.14, 0.14, 0.10]))
    y = aug.mix_snr(y, aug.synth_noise(len(y), rng, prof), float(rng.uniform(1.0, 12.0)))
    return aug.scale_to_dbfs(y, float(rng.uniform(-34.0, -14.0)), use_active=True)


class WhisperDistillDataset(Dataset):
    def __init__(
        self,
        by_lang: dict[str, list[Utterance]],
        proc_s: WhisperProcessor,
        proc_t: WhisperProcessor,
        epoch_samples: int,
        epoch_seed: int,
    ):
        self.by_lang = by_lang
        self.proc_s = proc_s
        self.proc_t = proc_t
        self.epoch_samples = epoch_samples
        self.epoch_seed = epoch_seed
        # Cache language token IDs (identical between small & large-v3-turbo for all 10 languages!)
        self.lang_tok_s = {l: proc_s.tokenizer.convert_tokens_to_ids(f"<|{l}|>") for l in ALL_10}
        self.lang_tok_t = {l: proc_t.tokenizer.convert_tokens_to_ids(f"<|{l}|>") for l in ALL_10}
        for l in ALL_10:
            assert self.lang_tok_s[l] == self.lang_tok_t[l], f"Lang tok mismatch for {l}"
        self.sot = proc_s.tokenizer.convert_tokens_to_ids("<|startoftranscript|>")
        self.eot = proc_s.tokenizer.convert_tokens_to_ids("<|endoftext|>")
        self.transcribe_s = proc_s.tokenizer.convert_tokens_to_ids("<|transcribe|>")
        self.notime_s = proc_s.tokenizer.convert_tokens_to_ids("<|notimestamps|>")
        self.transcribe_t = proc_t.tokenizer.convert_tokens_to_ids("<|transcribe|>")
        self.notime_t = proc_t.tokenizer.convert_tokens_to_ids("<|notimestamps|>")

    def __len__(self) -> int:
        return self.epoch_samples

    def __getitem__(self, idx: int) -> dict[str, Any]:
        rng = np.random.default_rng(self.epoch_seed * 1_000_003 + idx)
        lang = str(rng.choice(ALL_10, p=LANG_PROBS))
        is_noise = float(rng.random()) < 0.02

        if is_noise:
            dur_s = float(rng.uniform(1.5, 4.5))
            prof = str(rng.choice(["hvac", "pink", "babble", "road"]))
            w_in = aug.scale_to_dbfs(aug.synth_noise(int(SR * dur_s), rng, prof), float(rng.uniform(-40.0, -26.0)), use_active=False)
            w_clean = np.zeros_like(w_in)
            text_ids: list[int] = []
        else:
            pool = self.by_lang[lang]
            u = pool[int(rng.integers(0, len(pool)))]
            w_clean = aug.normalize_clean_anchor(u.wav, rng)
            if float(rng.random()) < 0.22:
                w_in = aug.scale_to_dbfs(w_clean, float(rng.uniform(-22.0, -10.0)), use_active=True)
            else:
                w_in = degrade_speakerphone(w_clean, rng)
            # Encode raw text without special tokens -> 100% shared 0..50256 BPE IDs!
            text_ids = self.proc_s.tokenizer.encode(u.text, add_special_tokens=False)[: MAX_TOKENS - 6]

        mel_s = self.proc_s.feature_extractor(w_in, sampling_rate=SR, return_tensors="np").input_features[0]
        mel_t = self.proc_t.feature_extractor(w_clean, sampling_rate=SR, return_tensors="np").input_features[0]

        lt = self.lang_tok_s[lang]
        dec_in_s = [self.sot, lt, self.transcribe_s, self.notime_s] + text_ids
        dec_in_t = [self.sot, lt, self.transcribe_t, self.notime_t] + text_ids
        # Predict text_ids + eot starting at position 3 (right after <|notimestamps|>)
        targets = [-100, -100, -100] + text_ids + [self.eot]
        return {
            "mel_s": mel_s,
            "mel_t": mel_t,
            "dec_in_s": dec_in_s,
            "dec_in_t": dec_in_t,
            "targets": targets,
            "is_noise": is_noise,
        }


def collate_whisper(batch: list[dict[str, Any]]) -> dict[str, Any]:
    bs = len(batch)
    mel_s = torch.from_numpy(np.stack([b["mel_s"] for b in batch], axis=0))
    mel_t = torch.from_numpy(np.stack([b["mel_t"] for b in batch], axis=0))
    max_l = max(len(b["dec_in_s"]) for b in batch)
    eot = 50257
    dec_in_s = torch.full((bs, max_l), eot, dtype=torch.long)
    dec_in_t = torch.full((bs, max_l), eot, dtype=torch.long)
    targets = torch.full((bs, max_l), -100, dtype=torch.long)
    for i, b in enumerate(batch):
        L = len(b["dec_in_s"])
        dec_in_s[i, :L] = torch.tensor(b["dec_in_s"], dtype=torch.long)
        dec_in_t[i, :L] = torch.tensor(b["dec_in_t"], dtype=torch.long)
        targets[i, :L] = torch.tensor(b["targets"], dtype=torch.long)
    return {
        "mel_s": mel_s,
        "mel_t": mel_t,
        "dec_in_s": dec_in_s,
        "dec_in_t": dec_in_t,
        "targets": targets,
        "is_noise": [b["is_noise"] for b in batch],
    }


@torch.no_grad()
def fast_gpu_dev_eval(
    model: WhisperForConditionalGeneration,
    proc: WhisperProcessor,
    dev_sets: dict[str, list[Utterance]],
    device: torch.device,
) -> dict[str, Any]:
    model.eval()
    out: dict[str, Any] = {}
    for reg in ["clean", "vol38_quiet"]:
        out[reg] = {}
        r8, r2 = [], []
        for lang, utts in dev_sets.items():
            wavs = [aug.make_eval_regime_audio(u.wav, reg, seed=600000 + i) for i, u in enumerate(utts)]
            refs = [u.text for u in utts]
            hyps = []
            for b0 in range(0, len(wavs), 16):
                feats = proc.feature_extractor(wavs[b0 : b0 + 16], sampling_rate=SR, return_tensors="pt").input_features.to(
                    device, dtype=torch.float32
                )
                with torch.amp.autocast("cuda", dtype=torch.bfloat16):
                    gen = model.generate(
                        feats, language=lang, task="transcribe", num_beams=1, do_sample=False,
                        max_new_tokens=140, condition_on_prev_tokens=False, use_cache=True,
                    )
                hyps.extend(proc.batch_decode(gen, skip_special_tokens=True))
            sc = m12.corpus_error_rate(lang, refs, hyps)
            out[reg][lang] = sc["ratePct"]
            (r8 if lang in MISSING_8 else r2).append(sc["ratePct"])
        out[reg]["missing8MacroPct"] = round(float(np.mean(r8)), 2)
        out[reg]["replay2MacroPct"] = round(float(np.mean(r2)), 2)
        out[reg]["all10MacroPct"] = round(float(np.mean(r8 + r2)), 2)
    return out


def eval_sherpa_whisper_int8(
    enc_path: str,
    dec_path: str,
    tok_path: str,
    test_sets: dict[str, list[Utterance]],
    tag: str,
) -> dict[str, Any]:
    t0 = time.perf_counter()
    reco = sherpa_onnx.OfflineRecognizer.from_whisper(
        encoder=enc_path, decoder=dec_path, tokens=tok_path,
        language="", task="transcribe", tail_paddings=-1, num_threads=8, debug=False,
    )
    probe_s = reco.create_stream()
    has_set_opt = hasattr(probe_s, "set_option")
    del probe_s
    lang_recos = {}
    if not has_set_opt:
        del reco
        for lang in ALL_10:
            lang_recos[lang] = sherpa_onnx.OfflineRecognizer.from_whisper(
                encoder=enc_path, decoder=dec_path, tokens=tok_path,
                language=lang, task="transcribe", tail_paddings=-1, num_threads=8, debug=False,
            )

    out: dict[str, Any] = {"tag": tag, "regimes": {}}
    for reg in ["clean", "vol58_pip", "vol38_quiet"]:
        out["regimes"][reg] = {}
        r8, r2 = [], []
        for lang, utts in test_sets.items():
            sub_utts = utts[:25]  # 25 utts/lang x 10 langs = 250 utts/regime for fast exact INT8 verification
            r_use = reco if has_set_opt else lang_recos[lang]
            wavs = [aug.make_eval_regime_audio(u.wav, reg, seed=400000 + i) for i, u in enumerate(sub_utts)]
            refs = [u.text for u in sub_utts]
            hyps = []
            for b0 in range(0, len(wavs), 8):
                streams = []
                for w in wavs[b0 : b0 + 8]:
                    s = r_use.create_stream()
                    if has_set_opt:
                        s.set_option("language", lang)
                        # Critical for Thai/Arabic/CJK UTF-8 BPE: default 6 tok/s truncates Thai/Arabic!
                        s.set_option("max_tokens_per_second", "24")
                    s.accept_waveform(SR, w)
                    streams.append(s)
                r_use.decode_streams(streams)
                hyps.extend(s.result.text.strip() for s in streams)
            sc = m12.corpus_error_rate(lang, refs, hyps)
            out["regimes"][reg][lang] = sc
            (r8 if lang in MISSING_8 else r2).append(sc["ratePct"])
        out["regimes"][reg]["missing8MacroPct"] = round(float(np.mean(r8)), 2)
        out["regimes"][reg]["replay2MacroPct"] = round(float(np.mean(r2)), 2)
        out["regimes"][reg]["all10MacroPct"] = round(float(np.mean(r8 + r2)), 2)
        print(
            f"  [EVAL {tag}] {reg:12s}: 8-lang={out['regimes'][reg]['missing8MacroPct']:5.2f}% | "
            f"zh/en={out['regimes'][reg]['replay2MacroPct']:5.2f}% | "
            + " ".join(f"{l}:{out['regimes'][reg][l]['ratePct']:.1f}" for l in ALL_10),
            flush=True,
        )

    # Silence guard (20 pure ambient noise clips)
    r_sil = reco if has_set_opt else lang_recos["en"]
    nwavs = []
    for i in range(20):
        rng_n = np.random.default_rng(910000 + i)
        prof = ["hvac", "pink", "babble", "road"][i % 4]
        nwavs.append(aug.scale_to_dbfs(aug.synth_noise(SR * 3, rng_n, prof), -32.0 + (i % 4) * 3.0, use_active=False))
    nhyps = []
    for w in nwavs:
        s = r_sil.create_stream()
        if has_set_opt:
            s.set_option("language", "en")
        s.accept_waveform(SR, w)
        r_sil.decode_streams([s])
        nhyps.append(m12.strip_tags(s.result.text))
    out["silenceGuard"] = {"cleanBlankRate": round(sum(1 for h in nhyps if not h) / 20.0, 3), "hallucinations": [h for h in nhyps if h][:5]}
    out["evalSec"] = round(time.perf_counter() - t0, 1)
    return out


def main() -> None:
    seed_all(20261217)
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    t_all = time.perf_counter()

    print(f"=== BEL-413 Wave 1.2B: Whisper {PREFIX} ({DECODER_LAYERS}-dec) 8+2 Lang Low-Vol Distillation ===", flush=True)
    proc_s = WhisperProcessor.from_pretrained("openai/whisper-small")
    proc_t = WhisperProcessor.from_pretrained("openai/whisper-large-v3-turbo")

    student = build_student_model(DECODER_LAYERS).to(device)
    student.config.use_cache = False
    teacher = WhisperForConditionalGeneration.from_pretrained("openai/whisper-large-v3-turbo", torch_dtype=torch.bfloat16).to(device).eval()
    for p in teacher.parameters():
        p.requires_grad_(False)

    n_params = sum(p.numel() for p in student.parameters())
    print(f"Student params: {n_params:,} ({DECODER_LAYERS}-dec) | Teacher: whisper-large-v3-turbo (BF16 frozen)", flush=True)

    print("=== Loading 10-Language Commercial-Clean Datasets ===", flush=True)
    t_data = time.perf_counter()
    by_lang: dict[str, list[Utterance]] = {l: [] for l in ALL_10}
    dev_sets: dict[str, list[Utterance]] = {l: [] for l in ALL_10}
    test_sets: dict[str, list[Utterance]] = {}

    for lang in ALL_10:
        cap_tr = 2500 if lang in MISSING_8 else 1800
        by_lang[lang].extend(load_fleurs_split(lang, "train", cap_tr, shuffle=True))
        dev_sets[lang].extend(load_fleurs_split(lang, "dev", 30, shuffle=False))
        test_sets[lang] = load_fleurs_split(lang, "test", 60, shuffle=False)
        cv_cap = 2200 if lang in MISSING_8 else 1200
        by_lang[lang].extend(load_cv17_split(lang, "train", cv_cap))

    by_lang["zh"].extend(load_aishell1_replay(num_speakers=8, max_items=1500))
    by_lang["en"].extend(load_librispeech_replay(num_shards=1, max_items=1200))
    print(f"Loaded 10-lang corpora in {time.perf_counter() - t_data:.1f}s | train counts:", {k: len(v) for k, v in by_lang.items()}, flush=True)

    dev_ep0 = fast_gpu_dev_eval(student, proc_s, dev_sets, device)
    print("Epoch 0 GPU dev:", json.dumps(dev_ep0), flush=True)

    enc_params, dec_params = [], []
    for n, p in student.named_parameters():
        if not p.requires_grad:
            continue
        if "model.encoder." in n:
            enc_params.append(p)
        else:
            dec_params.append(p)
    opt = torch.optim.AdamW(
        [{"params": enc_params, "lr": LR_ENC}, {"params": dec_params, "lr": LR_DEC}],
        weight_decay=1e-2,
    )
    steps_per_epoch = math.ceil(EPOCH_SAMPLES / (BATCH_SIZE * GRAD_ACCUM))
    total_steps = EPOCHS * steps_per_epoch
    warmup_steps = min(100, total_steps // 10)

    def lr_lambda(step: int) -> float:
        if step < warmup_steps:
            return float(step + 1) / float(max(1, warmup_steps))
        prog = (step - warmup_steps) / float(max(1, total_steps - warmup_steps))
        return max(0.05, 0.5 * (1.0 + math.cos(math.pi * prog)))

    sched = torch.optim.lr_scheduler.LambdaLR(opt, lr_lambda)
    best_score = 999.0
    best_ckpt = OUT_DIR / f"whisper_{PREFIX}_best.pt"
    history = [{"epoch": 0, "dev": dev_ep0}]
    global_step = 0

    print(f"\n=== Training Whisper {PREFIX} ({EPOCHS} epochs x {EPOCH_SAMPLES} utts, {total_steps} steps) ===", flush=True)
    for ep in range(1, EPOCHS + 1):
        t_ep = time.perf_counter()
        ds = WhisperDistillDataset(by_lang, proc_s, proc_t, EPOCH_SAMPLES, epoch_seed=ep * 73)
        dl = DataLoader(ds, batch_size=BATCH_SIZE, shuffle=True, num_workers=NUM_WORKERS, pin_memory=True, collate_fn=collate_whisper, drop_last=True)
        student.train()
        opt.zero_grad(set_to_none=True)
        run_ce = run_kl = 0.0
        n_b = 0

        for step_i, batch in enumerate(dl, 1):
            mel_s = batch["mel_s"].to(device, non_blocking=True)
            mel_t = batch["mel_t"].to(device, non_blocking=True)
            dec_in_s = batch["dec_in_s"].to(device, non_blocking=True)
            dec_in_t = batch["dec_in_t"].to(device, non_blocking=True)
            targets = batch["targets"].to(device, non_blocking=True)
            is_noise = batch["is_noise"]

            with torch.no_grad():
                with torch.amp.autocast("cuda", dtype=torch.bfloat16):
                    t_logits = teacher(input_features=mel_t, decoder_input_ids=dec_in_t).logits
                t_logits_shared = t_logits[:, :, :SHARED_VOCAB].float()

            with torch.amp.autocast("cuda", dtype=torch.bfloat16):
                s_logits = student(input_features=mel_s, decoder_input_ids=dec_in_s).logits
            s_logits_f = s_logits.float()

            # 1) Label-smoothed gold cross-entropy
            loss_ce = F.cross_entropy(
                s_logits_f.reshape(-1, s_logits_f.size(-1)),
                targets.reshape(-1),
                ignore_index=-100,
                label_smoothing=0.05,
            )

            # 2) Clean-teacher soft-logit KL over shared 0..50257 BPE+EOT vocab (speech items only!)
            non_noise = torch.tensor([not x for x in is_noise], dtype=torch.bool, device=device).unsqueeze(1)
            valid_kl = (targets != -100) & (targets < SHARED_VOCAB) & non_noise
            if valid_kl.any():
                s_sub = s_logits_f[:, :, :SHARED_VOCAB][valid_kl] / KD_TEMP
                t_sub = t_logits_shared[valid_kl] / KD_TEMP
                loss_kl = F.kl_div(F.log_softmax(s_sub, dim=-1), F.softmax(t_sub, dim=-1), reduction="batchmean") * (KD_TEMP ** 2)
            else:
                loss_kl = torch.tensor(0.0, device=device)

            loss = ((1.0 - KD_ALPHA) * loss_ce + KD_ALPHA * loss_kl) / GRAD_ACCUM
            loss.backward()

            run_ce += float(loss_ce.item())
            run_kl += float(loss_kl.item())
            n_b += 1

            if step_i % GRAD_ACCUM == 0 or step_i == len(dl):
                torch.nn.utils.clip_grad_norm_(student.parameters(), 1.0)
                opt.step()
                sched.step()
                opt.zero_grad(set_to_none=True)
                global_step += 1
                if global_step % 125 == 0 or step_i == len(dl):
                    print(
                        f"  ep={ep} step={global_step}/{total_steps} lr_dec={sched.get_last_lr()[1]:.2e} "
                        f"ce={run_ce/n_b:.3f} kl={run_kl/n_b:.3f}",
                        flush=True,
                    )

        dev_ep = fast_gpu_dev_eval(student, proc_s, dev_sets, device)
        sc_val = 0.65 * dev_ep["vol38_quiet"]["missing8MacroPct"] + 0.35 * dev_ep["clean"]["missing8MacroPct"] + 0.20 * dev_ep["vol38_quiet"]["replay2MacroPct"]
        print(
            f"Epoch {ep} done in {time.perf_counter() - t_ep:.1f}s | "
            f"clean 8-lang={dev_ep['clean']['missing8MacroPct']}% (zh/en={dev_ep['clean']['replay2MacroPct']}%) | "
            f"vol38 8-lang={dev_ep['vol38_quiet']['missing8MacroPct']}% (zh/en={dev_ep['vol38_quiet']['replay2MacroPct']}%)",
            flush=True,
        )
        print("  per-lang dev:", json.dumps(dev_ep), flush=True)
        if sc_val < best_score:
            best_score = sc_val
            torch.save({"state_dict": {k: v.cpu() for k, v in student.state_dict().items()}, "epoch": ep, "dev": dev_ep}, best_ckpt)
            print(f"  >>> NEW BEST ep={ep} score={sc_val:.2f}", flush=True)
        history.append({"epoch": ep, "dev": dev_ep})

    print(f"\n=== Exporting Best Whisper {PREFIX} to sherpa-onnx QUInt8 & Full 10-Lang Eval ===", flush=True)
    del teacher
    torch.cuda.empty_cache()
    best_blob = torch.load(best_ckpt, map_location="cpu", weights_only=False)
    student.load_state_dict(best_blob["state_dict"])
    student.to(device).eval()

    # 1) Full 60 utts/lang x 10 langs GPU eval across all 4 regimes (apples-to-apples vs small_bf16 & large-v3-turbo!)
    ft_gpu_eval: dict[str, Any] = {"tag": f"whisper_{PREFIX}_ft_bf16", "regimes": {}}
    for reg in ["clean", "vol58_pip", "vol38_quiet", "noise5db_babble"]:
        ft_gpu_eval["regimes"][reg] = {}
        r8, r2 = [], []
        for lang, utts in test_sets.items():
            wavs = [aug.make_eval_regime_audio(u.wav, reg, seed=400000 + i) for i, u in enumerate(utts)]
            refs = [u.text for u in utts]
            hyps = []
            for b0 in range(0, len(wavs), 16):
                feats = proc_s.feature_extractor(wavs[b0 : b0 + 16], sampling_rate=SR, return_tensors="pt").input_features.to(
                    device, dtype=torch.float32
                )
                with torch.no_grad(), torch.amp.autocast("cuda", dtype=torch.bfloat16):
                    gen = student.generate(
                        feats, language=lang, task="transcribe", num_beams=1, do_sample=False,
                        max_new_tokens=160, condition_on_prev_tokens=False, use_cache=True,
                    )
                hyps.extend(proc_s.batch_decode(gen, skip_special_tokens=True))
            sc = m12.corpus_error_rate(lang, refs, hyps)
            ft_gpu_eval["regimes"][reg][lang] = sc
            (r8 if lang in MISSING_8 else r2).append(sc["ratePct"])
        ft_gpu_eval["regimes"][reg]["missing8MacroPct"] = round(float(np.mean(r8)), 2)
        ft_gpu_eval["regimes"][reg]["replay2MacroPct"] = round(float(np.mean(r2)), 2)
        ft_gpu_eval["regimes"][reg]["all10MacroPct"] = round(float(np.mean(r8 + r2)), 2)
        print(
            f"  [GPU {PREFIX}_ft] {reg:15s}: 8-lang={ft_gpu_eval['regimes'][reg]['missing8MacroPct']:5.2f}% | "
            f"zh/en={ft_gpu_eval['regimes'][reg]['replay2MacroPct']:5.2f}% | "
            + " ".join(f"{l}:{ft_gpu_eval['regimes'][reg][l]['ratePct']:.1f}" for l in ALL_10),
            flush=True,
        )

    # 2) Export to sherpa-onnx QUInt8 & run matched side-by-side REAL sherpa-onnx INT8 eval (stock vs finetuned, max_tokens_per_second=24)
    student.cpu()
    export_dir = OUT_DIR / f"exported_{PREFIX}"
    enc_p, dec_p, tok_p = export_hf_whisper_to_sherpa_int8(student, export_dir, prefix=PREFIX, verify_parity=True)

    ft_eval = eval_sherpa_whisper_int8(str(enc_p), str(dec_p), str(tok_p), test_sets, tag=f"whisper_{PREFIX}_ft_int8")
    stock_dir = pathlib.Path("/content/bel413_whisper_bench/onnx_small_12dec")
    stock_int8_eval = None
    if (stock_dir / "small-encoder.int8.onnx").exists():
        stock_int8_eval = eval_sherpa_whisper_int8(
            str(stock_dir / "small-encoder.int8.onnx"),
            str(stock_dir / "small-decoder.int8.onnx"),
            str(stock_dir / "small-tokens.txt"),
            test_sets,
            tag="whisper_small_stock_int8",
        )
    bench = json.loads(CACHED_BENCH.read_text()) if CACHED_BENCH.exists() else None

    summary = {
        "schema": "belliedmonkey.bel413-whisper-8lang-eval.v1",
        "prefix": PREFIX,
        "decoderLayers": DECODER_LAYERS,
        "bestEpoch": best_blob.get("epoch"),
        "bestDev": best_blob.get("dev"),
        "encBytes": enc_p.stat().st_size,
        "decBytes": dec_p.stat().st_size,
        "encSha256": hashlib.sha256(enc_p.read_bytes()).hexdigest(),
        "decSha256": hashlib.sha256(dec_p.read_bytes()).hexdigest(),
        "totalWallSec": round(time.perf_counter() - t_all, 1),
        "history": history,
        "baselineGpu": bench["small_bf16_gpu"] if bench else None,
        "teacherCeiling": bench["large_v3_turbo_bf16_teacher"] if bench else None,
        "finetunedGpu": ft_gpu_eval,
        "baselineInt8Sherpa": stock_int8_eval,
        "finetunedInt8Sherpa": ft_eval,
    }
    out_json = OUT_DIR / f"bel413_whisper_{PREFIX}_eval.json"
    out_json.write_text(json.dumps(summary, indent=2, ensure_ascii=False))
    if bench:
        print(f"\n=== FINAL SUMMARY (60 utts/lang GPU BF16): Stock small -> Distilled {PREFIX} (vs large-v3-turbo teacher) ===", flush=True)
        for reg in ["clean", "vol58_pip", "vol38_quiet"]:
            b_r = bench["small_bf16_gpu"]["regimes"][reg]
            f_r = ft_gpu_eval["regimes"][reg]
            t_r = bench["large_v3_turbo_bf16_teacher"]["regimes"][reg]
            print(
                f"{reg:12s} | 8-lang: {b_r['missing8MacroPct']:5.2f}% -> {f_r['missing8MacroPct']:5.2f}% (teacher {t_r['missing8MacroPct']:5.2f}%) | "
                f"zh/en: {b_r['replay2MacroPct']:5.2f}% -> {f_r['replay2MacroPct']:5.2f}%",
                flush=True,
            )
            print("  per-lang: " + " ".join(f"{l}:{b_r[l]['ratePct']:.1f}->{f_r[l]['ratePct']:.1f}" for l in ALL_10), flush=True)
    if stock_int8_eval:
        print(f"\n=== REAL SHERPA-ONNX QUInt8 (25 utts/lang, max_tok/s=24): Stock small INT8 -> Distilled {PREFIX} INT8 ===", flush=True)
        for reg in ["clean", "vol58_pip", "vol38_quiet"]:
            b_r = stock_int8_eval["regimes"][reg]
            f_r = ft_eval["regimes"][reg]
            print(
                f"{reg:12s} | 8-lang: {b_r['missing8MacroPct']:5.2f}% -> {f_r['missing8MacroPct']:5.2f}% | "
                f"zh/en: {b_r['replay2MacroPct']:5.2f}% -> {f_r['replay2MacroPct']:5.2f}%",
                flush=True,
            )
            print("  per-lang: " + " ".join(f"{l}:{b_r[l]['ratePct']:.1f}->{f_r[l]['ratePct']:.1f}" for l in ALL_10), flush=True)
    print(f"SILENCE GUARD: {ft_eval['silenceGuard']}", flush=True)
    print("DONE! Saved to", out_json, flush=True)


if __name__ == "__main__":
    main()
