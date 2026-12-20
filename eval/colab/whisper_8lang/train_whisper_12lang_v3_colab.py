#!/usr/bin/env python3
"""BEL-450 Pack B v3: Full 12-Language (8-Lang + zh/en/ja/ko Replay) Low-Volume Whisper Distillation.

Upgrades BEL-413 Wave 1.2B v1/v2 for Apple-SA-free on-device ASR (`BEL-448`):
  1. Expands replay from 2 languages (`zh/en`) to ALL 4 Pack A languages (`zh/en/ja/ko`) so a single
     in-RAM Pack B instance handles EVERY cross-pack bilingual pair (including `ja↔th`, `ko↔fr`) with
     zero catastrophic forgetting and zero mid-conversation Pack A ↔ Pack B reload stalls.
  2. Per-language adaptive Clean-Teacher KL from frozen MIT `openai/whisper-large-v3-turbo` (809M):
       - High-resource EU + EN + JA + KO (`en, de, fr, es, pt, it, ru, ja, ko`): 0.85 teacher KL + 0.15 gold CE
       - Hard-script (`th, ar, zh`): 0.55 teacher KL + 0.45 gold CE (preserves v1's -16..-24pp low-vol wins)
  3. Clean-parity anchor raised to 35% clean + 63% compound speakerphone/noise + 2% pure ambient silence -> EOT.
  4. Evaluates all 12 languages across clean / vol58_pip / vol38_quiet / noise5db_babble in GPU BF16 and
     real `sherpa-onnx` QUInt8 (`max_tokens_per_second=24`) + 20-clip silence guard.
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
from dataclasses import dataclass
from typing import Any

os.environ.setdefault("HF_HUB_DISABLE_IMPLICIT_TOKEN", "1")
os.environ.setdefault("HF_HUB_DISABLE_XET", "1")

import numpy as np
import soundfile as sf
import torch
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
PREFIX = "small"
OUT_DIR = pathlib.Path(os.environ.get("BEL450_WHISPER_V3_OUT", "/content/bel450_whisper_v3_out"))

EPOCHS = int(os.environ.get("BEL450_WHISPER_EPOCHS", "3"))
EPOCH_SAMPLES = int(os.environ.get("BEL450_WHISPER_EPOCH_SAMPLES", "16000"))
BATCH_SIZE = int(os.environ.get("BEL450_WHISPER_BATCH_SIZE", "8"))
GRAD_ACCUM = int(os.environ.get("BEL450_WHISPER_GRAD_ACCUM", "4"))
LR_ENC = float(os.environ.get("BEL450_WHISPER_LR_ENC", "2.5e-5"))
LR_DEC = float(os.environ.get("BEL450_WHISPER_LR_DEC", "2.0e-5"))
L2SP_LAMBDA = float(os.environ.get("BEL450_WHISPER_L2SP", "5e-6"))
KD_TEMP = float(os.environ.get("BEL450_WHISPER_KD_TEMP", "2.0"))
NUM_WORKERS = int(os.environ.get("BEL450_NUM_WORKERS", "6"))
MAX_WAV_SEC = 15.0
MAX_TOKENS = 160
SHARED_VOCAB = 50258

FLEURS_12 = {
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
    "ja": "ja_jp",
    "ko": "ko_kr",
}
CV17_12 = {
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
    "ja": "ja",
    "ko": "ko",
}
MISSING_8 = ["th", "ar", "ru", "fr", "de", "es", "pt", "it"]
REPLAY_4 = ["zh", "en", "ja", "ko"]
ALL_12 = MISSING_8 + REPLAY_4
HIGH_RES_KL_LANGS = {"en", "de", "fr", "es", "pt", "it", "ru", "ja", "ko"}

# 76.5% focused on the 8 primary Pack B languages + 23.5% full 4-language Pack A replay (zh/en/ja/ko)
LANG_PROBS = np.array(
    [0.130, 0.130, 0.085, 0.085, 0.085, 0.085, 0.083, 0.082, 0.060, 0.060, 0.058, 0.057],
    dtype=np.float64,
)
LANG_PROBS /= LANG_PROBS.sum()


@dataclass
class Utterance:
    uid: str
    lang: str
    text: str
    wav: np.ndarray
    source: str


def seed_all(seed: int = 20261219) -> None:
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
    cfg = FLEURS_12[lang]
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
            rng = random.Random(f"bel450-v3-fleurs-{lang}-{split}")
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
    cv = CV17_12[lang]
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
        rng = random.Random(f"bel450-v3-cv17-{lang}-{split}")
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


def load_aishell1_replay(num_speakers: int = 8, max_items: int = 1200) -> list[Utterance]:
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
    random.Random("bel450-v3-aishell").shuffle(items)
    items = items[:max_items]
    print(f"  [AISHELL-1] zh replay: {len(items)} utts", flush=True)
    return items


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


class WhisperV3Dataset(Dataset):
    def __init__(self, by_lang, proc_s, proc_t, epoch_samples: int, epoch_seed: int):
        self.by_lang = by_lang
        self.proc_s = proc_s
        self.proc_t = proc_t
        self.epoch_samples = epoch_samples
        self.epoch_seed = epoch_seed
        self.lang_tok_s = {l: proc_s.tokenizer.convert_tokens_to_ids(f"<|{l}|>") for l in ALL_12}
        self.lang_tok_t = {l: proc_t.tokenizer.convert_tokens_to_ids(f"<|{l}|>") for l in ALL_12}
        for l in ALL_12:
            assert self.lang_tok_s[l] == self.lang_tok_t[l], f"lang token mismatch for {l}"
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
        lang = str(rng.choice(ALL_12, p=LANG_PROBS))
        is_noise = float(rng.random()) < 0.02

        if is_noise:
            dur_s = float(rng.uniform(1.5, 4.5))
            prof = str(rng.choice(["hvac", "pink", "babble", "road"]))
            w_in = aug.scale_to_dbfs(aug.synth_noise(int(SR * dur_s), rng, prof), float(rng.uniform(-40.0, -26.0)), use_active=False)
            w_clean = np.zeros_like(w_in)
            text_ids: list[int] = []
            kd_w = 0.0
        else:
            pool = self.by_lang[lang]
            u = pool[int(rng.integers(0, len(pool)))]
            w_clean = aug.normalize_clean_anchor(u.wav, rng)
            # 35% clean anchor guards Clean WER/CER across all 12 languages
            if float(rng.random()) < 0.35:
                w_in = aug.scale_to_dbfs(w_clean, float(rng.uniform(-22.0, -10.0)), use_active=True)
            else:
                w_in = degrade_speakerphone(w_clean, rng)
            text_ids = self.proc_s.tokenizer.encode(u.text, add_special_tokens=False)[: MAX_TOKENS - 6]
            kd_w = 0.85 if lang in HIGH_RES_KL_LANGS else 0.55

        mel_s = self.proc_s.feature_extractor(w_in, sampling_rate=SR, return_tensors="np").input_features[0]
        mel_t = self.proc_t.feature_extractor(w_clean, sampling_rate=SR, return_tensors="np").input_features[0]

        lt = self.lang_tok_s[lang]
        dec_in_s = [self.sot, lt, self.transcribe_s, self.notime_s] + text_ids
        dec_in_t = [self.sot, lt, self.transcribe_t, self.notime_t] + text_ids
        targets = [-100, -100, -100] + text_ids + [self.eot]
        return {
            "mel_s": mel_s,
            "mel_t": mel_t,
            "dec_in_s": dec_in_s,
            "dec_in_t": dec_in_t,
            "targets": targets,
            "kd_w": kd_w,
            "is_noise": is_noise,
        }


def collate_whisper_v3(batch: list[dict[str, Any]]) -> dict[str, Any]:
    bs = len(batch)
    mel_s = torch.from_numpy(np.stack([b["mel_s"] for b in batch], axis=0))
    mel_t = torch.from_numpy(np.stack([b["mel_t"] for b in batch], axis=0))
    max_l = max(len(b["dec_in_s"]) for b in batch)
    eot = 50257
    dec_in_s = torch.full((bs, max_l), eot, dtype=torch.long)
    dec_in_t = torch.full((bs, max_l), eot, dtype=torch.long)
    targets = torch.full((bs, max_l), -100, dtype=torch.long)
    kd_w = torch.tensor([b["kd_w"] for b in batch], dtype=torch.float32)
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
        "kd_w": kd_w,
        "is_noise": [b["is_noise"] for b in batch],
    }


@torch.no_grad()
def eval_gpu_bf16(model, proc, sets, regimes: list[str], seed_base: int, device: torch.device, tag: str) -> dict[str, Any]:
    model.eval()
    out: dict[str, Any] = {"tag": tag, "regimes": {}}
    for reg in regimes:
        out["regimes"][reg] = {}
        r8, r4 = [], []
        for lang, utts in sets.items():
            wavs = [aug.make_eval_regime_audio(u.wav, reg, seed=seed_base + i) for i, u in enumerate(utts)]
            refs = [u.text for u in utts]
            hyps = []
            for b0 in range(0, len(wavs), 16):
                feats = proc.feature_extractor(wavs[b0 : b0 + 16], sampling_rate=SR, return_tensors="pt").input_features.to(
                    device, dtype=torch.float32
                )
                with torch.amp.autocast("cuda", dtype=torch.bfloat16):
                    gen = model.generate(
                        feats, language=lang, task="transcribe", num_beams=1, do_sample=False,
                        max_new_tokens=160, condition_on_prev_tokens=False, use_cache=True,
                    )
                hyps.extend(proc.batch_decode(gen, skip_special_tokens=True))
            sc = m12.corpus_error_rate(lang, refs, hyps)
            out["regimes"][reg][lang] = sc
            (r8 if lang in MISSING_8 else r4).append(sc["ratePct"])
        out["regimes"][reg]["missing8MacroPct"] = round(float(np.mean(r8)), 2)
        out["regimes"][reg]["replay4MacroPct"] = round(float(np.mean(r4)), 2)
        out["regimes"][reg]["all12MacroPct"] = round(float(np.mean(r8 + r4)), 2)
        print(
            f"  [GPU {tag}] {reg:15s}: 8-lang={out['regimes'][reg]['missing8MacroPct']:5.2f}% | "
            f"replay4={out['regimes'][reg]['replay4MacroPct']:5.2f}% | all12={out['regimes'][reg]['all12MacroPct']:5.2f}% | "
            + " ".join(f"{l}:{out['regimes'][reg][l]['ratePct']:.1f}" for l in ALL_12),
            flush=True,
        )
    return out


def eval_sherpa_whisper_int8(enc_path: str, dec_path: str, tok_path: str, test_sets, tag: str, per_lang: int = 20) -> dict[str, Any]:
    t0 = time.perf_counter()
    reco = sherpa_onnx.OfflineRecognizer.from_whisper(
        encoder=enc_path, decoder=dec_path, tokens=tok_path,
        language="", task="transcribe", tail_paddings=-1, num_threads=8, debug=False,
    )
    out: dict[str, Any] = {"tag": tag, "perLang": per_lang, "regimes": {}}
    for reg in ["clean", "vol58_pip", "vol38_quiet"]:
        out["regimes"][reg] = {}
        r8, r4 = [], []
        for lang, utts in test_sets.items():
            sub_utts = utts[:per_lang]
            wavs = [aug.make_eval_regime_audio(u.wav, reg, seed=400000 + i) for i, u in enumerate(sub_utts)]
            refs = [u.text for u in sub_utts]
            hyps = []
            for b0 in range(0, len(wavs), 8):
                streams = []
                for w in wavs[b0 : b0 + 8]:
                    s = reco.create_stream()
                    s.set_option("language", lang)
                    s.set_option("max_tokens_per_second", "24")
                    s.accept_waveform(SR, w)
                    streams.append(s)
                reco.decode_streams(streams)
                hyps.extend(s.result.text.strip() for s in streams)
            sc = m12.corpus_error_rate(lang, refs, hyps)
            out["regimes"][reg][lang] = sc
            (r8 if lang in MISSING_8 else r4).append(sc["ratePct"])
        out["regimes"][reg]["missing8MacroPct"] = round(float(np.mean(r8)), 2)
        out["regimes"][reg]["replay4MacroPct"] = round(float(np.mean(r4)), 2)
        out["regimes"][reg]["all12MacroPct"] = round(float(np.mean(r8 + r4)), 2)
        print(
            f"  [INT8 {tag}] {reg:12s}: 8-lang={out['regimes'][reg]['missing8MacroPct']:5.2f}% | "
            f"replay4={out['regimes'][reg]['replay4MacroPct']:5.2f}% | "
            + " ".join(f"{l}:{out['regimes'][reg][l]['ratePct']:.1f}" for l in ALL_12),
            flush=True,
        )

    nwavs = []
    for i in range(20):
        rng_n = np.random.default_rng(910000 + i)
        prof = ["hvac", "pink", "babble", "road"][i % 4]
        nwavs.append(aug.scale_to_dbfs(aug.synth_noise(SR * 3, rng_n, prof), -32.0 + (i % 4) * 3.0, use_active=False))
    nhyps = []
    for w in nwavs:
        s = reco.create_stream()
        s.set_option("language", "en")
        s.set_option("max_tokens_per_second", "24")
        s.accept_waveform(SR, w)
        reco.decode_streams([s])
        nhyps.append(m12.strip_tags(s.result.text))
    out["silenceGuard"] = {"cleanBlankRate": round(sum(1 for h in nhyps if not h) / 20.0, 3), "hallucinations": [h for h in nhyps if h][:5]}
    out["evalSec"] = round(time.perf_counter() - t0, 1)
    return out


def main() -> None:
    seed_all(20261219)
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    t_all = time.perf_counter()

    print("=== BEL-450 Pack B v3: Full 12-Language (8+4 Replay) Clean-Parity Adaptive-KL Whisper Distillation ===", flush=True)
    proc_s = WhisperProcessor.from_pretrained("openai/whisper-small")
    proc_t = WhisperProcessor.from_pretrained("openai/whisper-large-v3-turbo")

    student = WhisperForConditionalGeneration.from_pretrained("openai/whisper-small").to(device)
    student.config.use_cache = False
    init_params = {n: p.detach().clone() for n, p in student.named_parameters() if p.requires_grad}

    teacher = WhisperForConditionalGeneration.from_pretrained("openai/whisper-large-v3-turbo", dtype=torch.bfloat16).to(device).eval()
    for p in teacher.parameters():
        p.requires_grad_(False)

    print("=== Loading 12-Language Commercial-Clean Datasets (FLEURS + CV17 + AISHELL-1) ===", flush=True)
    t_data = time.perf_counter()
    by_lang: dict[str, list[Utterance]] = {l: [] for l in ALL_12}
    dev_sets: dict[str, list[Utterance]] = {l: [] for l in ALL_12}
    test_sets: dict[str, list[Utterance]] = {}

    for lang in ALL_12:
        cap_tr = 2500 if lang in MISSING_8 else 2000
        by_lang[lang].extend(load_fleurs_split(lang, "train", cap_tr, shuffle=True))
        dev_sets[lang].extend(load_fleurs_split(lang, "dev", 30, shuffle=False))
        test_sets[lang] = load_fleurs_split(lang, "test", 60, shuffle=False)
        cv_cap = 2200 if lang in MISSING_8 else 1800
        by_lang[lang].extend(load_cv17_split(lang, "train", cv_cap))

    by_lang["zh"].extend(load_aishell1_replay(num_speakers=8, max_items=1200))
    print(f"Loaded in {time.perf_counter() - t_data:.1f}s | train counts:", {k: len(v) for k, v in by_lang.items()}, flush=True)

    dev_ep0 = eval_gpu_bf16(student, proc_s, dev_sets, ["clean", "vol38_quiet"], seed_base=600000, device=device, tag="ep0_dev")
    clean_8_guard = dev_ep0["regimes"]["clean"]["missing8MacroPct"] + 0.50
    clean_4_guard = dev_ep0["regimes"]["clean"]["replay4MacroPct"] + 1.00

    enc_params, dec_params = [], []
    for n, p in student.named_parameters():
        if not p.requires_grad:
            continue
        (enc_params if "model.encoder." in n else dec_params).append(p)
    opt = torch.optim.AdamW([{"params": enc_params, "lr": LR_ENC}, {"params": dec_params, "lr": LR_DEC}], weight_decay=1e-2)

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
    best_ckpt = OUT_DIR / "whisper_v3_best.pt"
    torch.save({"state_dict": {k: v.cpu() for k, v in student.state_dict().items()}, "epoch": 0, "dev": dev_ep0}, best_ckpt)
    history = [{"epoch": 0, "dev": dev_ep0}]
    global_step = 0

    print(f"\n=== Training Whisper v3 12-Lang ({EPOCHS} epochs x {EPOCH_SAMPLES} utts, {total_steps} steps, Adaptive KL 0.85/0.55) ===", flush=True)
    for ep in range(1, EPOCHS + 1):
        t_ep = time.perf_counter()
        ds = WhisperV3Dataset(by_lang, proc_s, proc_t, EPOCH_SAMPLES, epoch_seed=ep * 97)
        dl = DataLoader(ds, batch_size=BATCH_SIZE, shuffle=True, num_workers=NUM_WORKERS, pin_memory=True, collate_fn=collate_whisper_v3, drop_last=True)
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
            kd_w = batch["kd_w"].to(device, non_blocking=True)
            is_noise = batch["is_noise"]

            with torch.no_grad():
                with torch.amp.autocast("cuda", dtype=torch.bfloat16):
                    t_logits = teacher(input_features=mel_t, decoder_input_ids=dec_in_t).logits
                t_logits_shared = t_logits[:, :, :SHARED_VOCAB].float()

            with torch.amp.autocast("cuda", dtype=torch.bfloat16):
                s_logits = student(input_features=mel_s, decoder_input_ids=dec_in_s).logits
            s_logits_f = s_logits.float()

            valid = targets != -100
            ce_tok = F.cross_entropy(
                s_logits_f.reshape(-1, s_logits_f.size(-1)),
                targets.reshape(-1),
                ignore_index=-100,
                reduction="none",
                label_smoothing=0.03,
            ).view_as(targets)
            ce_w_mat = (1.0 - kd_w).unsqueeze(1) * valid.float()
            loss_ce = (ce_tok * ce_w_mat).sum() / (valid.float().sum() + 1e-6)

            non_noise = torch.tensor([not x for x in is_noise], dtype=torch.bool, device=device).unsqueeze(1)
            valid_kl = valid & (targets < SHARED_VOCAB) & non_noise
            if valid_kl.any():
                s_sub = s_logits_f[:, :, :SHARED_VOCAB][valid_kl] / KD_TEMP
                t_sub = t_logits_shared[valid_kl] / KD_TEMP
                kl_per_tok = F.kl_div(F.log_softmax(s_sub, dim=-1), F.softmax(t_sub, dim=-1), reduction="none").sum(dim=-1) * (KD_TEMP ** 2)
                w_sub = kd_w.unsqueeze(1).expand_as(targets)[valid_kl]
                loss_kl = (kl_per_tok * w_sub).sum() / (valid.float().sum() + 1e-6)
            else:
                loss_kl = torch.tensor(0.0, device=device)

            l2sp = torch.tensor(0.0, device=device)
            for n_p, p in student.named_parameters():
                if p.requires_grad:
                    l2sp = l2sp + ((p - init_params[n_p]) ** 2).sum()

            loss = (loss_ce + loss_kl + L2SP_LAMBDA * l2sp) / GRAD_ACCUM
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
                        f"  ep={ep} step={global_step}/{total_steps} lr={sched.get_last_lr()[0]:.2e} "
                        f"ce={run_ce/n_b:.3f} kl={run_kl/n_b:.3f}",
                        flush=True,
                    )

        dev_ep = eval_gpu_bf16(student, proc_s, dev_sets, ["clean", "vol38_quiet"], seed_base=600000, device=device, tag=f"ep{ep}_dev")
        c8 = dev_ep["regimes"]["clean"]["missing8MacroPct"]
        v8 = dev_ep["regimes"]["vol38_quiet"]["missing8MacroPct"]
        c4 = dev_ep["regimes"]["clean"]["replay4MacroPct"]
        v4 = dev_ep["regimes"]["vol38_quiet"]["replay4MacroPct"]
        sc_val = 0.50 * v8 + 0.35 * c8 + 0.15 * v4 + 0.15 * c4
        print(f"Epoch {ep} done in {time.perf_counter() - t_ep:.1f}s | score={sc_val:.2f} (guards: c8<={clean_8_guard:.2f}, c4<={clean_4_guard:.2f})", flush=True)
        if c8 <= clean_8_guard and c4 <= clean_4_guard and sc_val < best_score:
            best_score = sc_val
            torch.save({"state_dict": {k: v.cpu() for k, v in student.state_dict().items()}, "epoch": ep, "dev": dev_ep}, best_ckpt)
            print(f"  >>> NEW BEST ep={ep} clean8={c8}% vol38_8={v8}% clean4={c4}% vol38_4={v4}%", flush=True)
        elif best_score == 999.0:
            best_score = sc_val
            torch.save({"state_dict": {k: v.cpu() for k, v in student.state_dict().items()}, "epoch": ep, "dev": dev_ep}, best_ckpt)
        history.append({"epoch": ep, "dev": dev_ep})

    print("\n=== Full 12-Lang (60 utts/lang) GPU BF16 Eval & sherpa-onnx QUInt8 Export ===", flush=True)
    del teacher
    torch.cuda.empty_cache()
    best_blob = torch.load(best_ckpt, map_location="cpu", weights_only=False)
    student.load_state_dict(best_blob["state_dict"])
    student.to(device).eval()

    v3_gpu = eval_gpu_bf16(student, proc_s, test_sets, ["clean", "vol58_pip", "vol38_quiet", "noise5db_babble"], seed_base=400000, device=device, tag="v3_bf16")

    student.cpu()
    export_dir = OUT_DIR / "exported_v3"
    enc_p, dec_p, tok_p = export_hf_whisper_to_sherpa_int8(student, export_dir, prefix=PREFIX, verify_parity=True)
    v3_int8 = eval_sherpa_whisper_int8(str(enc_p), str(dec_p), str(tok_p), test_sets, tag="v3_int8", per_lang=20)

    summary = {
        "schema": "belliedmonkey.bel450-whisper-12lang-v3-eval.v1",
        "bestEpoch": best_blob.get("epoch"),
        "bestDev": best_blob.get("dev"),
        "encBytes": enc_p.stat().st_size,
        "decBytes": dec_p.stat().st_size,
        "encSha256": hashlib.sha256(enc_p.read_bytes()).hexdigest(),
        "decSha256": hashlib.sha256(dec_p.read_bytes()).hexdigest(),
        "totalWallSec": round(time.perf_counter() - t_all, 1),
        "history": history,
        "finetunedGpu": v3_gpu,
        "finetunedInt8Sherpa": v3_int8,
    }
    out_json = OUT_DIR / "bel450_whisper_v3_eval.json"
    out_json.write_text(json.dumps(summary, indent=2, ensure_ascii=False))
    print(f"SILENCE GUARD: {v3_int8['silenceGuard']}", flush=True)
    print("DONE! Saved to", out_json, flush=True)


if __name__ == "__main__":
    main()
