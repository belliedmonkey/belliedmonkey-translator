#!/usr/bin/env python3
"""BEL-413 Wave 1.2A (v4): Frozen Stage-2 + Pure Discriminative Sequence CTC (Zero L1 Feature Blur).

Synthesizes the exact findings of v2.0, v2.1, and v3:
  - v2.0: Frame-level CTC KL blurred ±1 LFR frame reverb-shifted spikes (vol38 flat).
  - v2.1: Alignment-free sequence CTC gave strong noise/vol38 gains, but unfreezing Stage 2
    (tp_encoders + ctc_lo) drifted Alibaba's 400k-hr lexical/ITN brain on CONV12.
  - v3:   Freezing Stage 2 (76M params) achieved bit-exact clean parity (CONV12 8.33/6.35 -> 8.33/6.35,
    FLEURS clean 15.42 -> 15.45) and crushed noise5db (-2.65pp FLEURS, -6.35pp CONV12 EN),
    BUT SmoothL1 hidden loss (10.84) overwhelmed sequence CTC (0.42) by 26:1, causing
    conditional-mean consonant blurring under reverb+bandpass (vol58/vol38 sub +51).

v4 Fix (clean controlled ablation over v3):
  1. Stage 2 (`embed`, `tp_encoders[0..19]`, `tp_norm`, `ctc.ctc_lo`, 76.0M): 100% FROZEN in eval().
  2. Stage 1 (`encoders0` + `encoders[0..48]` + `after_norm`, 158.0M): trainable with dropout=0.0
     (so step-0 student(x_clean) == teacher(x_clean) with 0.00e+00 variance shift into frozen Stage 2!).
  3. Degraded samples (85%): PURE alignment-free Clean-Teacher Sequence CTC (1.0) + Prefix-4 CE (0.20)
     through frozen Stage 2 — ZERO L1/MSE hidden-state blurring!
  4. Clean anchor samples (15%): Sequence CTC + 0.50 cosine pin at after_norm + L2-SP (1e-5).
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

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
import augmentations as aug  # noqa: E402
import metrics as met  # noqa: E402
from sensevoice_frontend import extract_fbank_lfr_cmvn, load_cmvn  # noqa: E402
import sherpa_onnx  # noqa: E402

SR = 16000
SV_DIR = os.environ.get("BEL413_SV_DIR", "/content/bel413_probe/SenseVoiceSmall")
SHIPPED_DIR = os.environ.get("BEL413_SHIPPED_DIR", "/content/bel413_probe/shipped")
CONV_DIR = os.environ.get("BEL413_CONV_DIR", "/content/conv12")
OUT_DIR = pathlib.Path(os.environ.get("BEL413_OUT_DIR", "/content/bel413_sv_v4_out"))
CACHED_BASELINE = pathlib.Path(os.environ.get("BEL413_CACHED_BASELINE", "/content/bel413_sv_out/baseline_eval.json"))

EPOCHS = int(os.environ.get("BEL413_EPOCHS", "2"))
EPOCH_SAMPLES = int(os.environ.get("BEL413_EPOCH_SAMPLES", "16000"))
BATCH_SIZE = int(os.environ.get("BEL413_BATCH_SIZE", "16"))
GRAD_ACCUM = int(os.environ.get("BEL413_GRAD_ACCUM", "2"))
LR_ENC = float(os.environ.get("BEL413_LR_ENC", "1.5e-4"))
L2SP_LAMBDA = float(os.environ.get("BEL413_L2SP_LAMBDA", "1e-5"))
NUM_WORKERS = int(os.environ.get("BEL413_NUM_WORKERS", "8"))
MAX_WAV_SEC = 13.0

LID_ID = {"auto": 0, "zh": 3, "en": 4, "yue": 7, "ja": 11, "ko": 12, "nospeech": 13}
TN_WITH_ITN = 14
FLEURS_CFG = {"zh": "cmn_hans_cn", "en": "en_us", "ja": "ja_jp", "ko": "ko_kr", "yue": "yue_hant_hk"}
CV17_CFG = {"zh": "zh-CN", "en": "en", "ja": "ja", "ko": "ko"}
BM_M3_ASCEND_IDS = {"00004", "00009", "00028", "00055", "00066", "00068"}


@dataclass
class Utterance:
    uid: str
    lang: str
    text: str
    wav: np.ndarray
    has_itn: bool
    source: str


def seed_all(seed: int = 20261217) -> None:
    random.seed(seed)
    np.random.seed(seed)
    torch.manual_seed(seed)
    if torch.cuda.is_available():
        torch.cuda.manual_seed_all(seed)


def decode_audio_16k(raw: bytes, min_sec: float = 0.4, max_sec: float = MAX_WAV_SEC) -> np.ndarray | None:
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
            rng = random.Random(f"bel413-fleurs-{lang}-{split}")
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


def load_cv17_split(lang: str, split: str, max_items: int) -> list[Utterance]:
    cv = CV17_CFG[lang]
    tsv_path = hf_hub_download("fsicoli/common_voice_17_0", f"transcript/{cv}/{split}.tsv", repo_type="dataset")
    tar_path = hf_hub_download("fsicoli/common_voice_17_0", f"audio/{cv}/{split}/{cv}_{split}_0.tar", repo_type="dataset")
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
        rng = random.Random(f"bel413-cv17-{lang}-{split}")
        want = min(len(members), int(max_items * 1.4) + 32)
        chosen = rng.sample(members, want)
        chosen.sort(key=lambda m: m.offset)
        for m in chosen:
            if len(items) >= max_items:
                break
            ef = tf.extractfile(m)
            if ef is None:
                continue
            wav = decode_audio_16k(ef.read())
            if wav is None:
                continue
            bn = os.path.basename(m.name)
            items.append(Utterance(f"cv17_{lang}_{split}_{bn}", lang, fname_to_text[bn], wav, True, "cv17"))
    print(f"  [CV17]   {lang}/{split}: {len(items)} utts", flush=True)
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
                wav = decode_audio_16k(ef.read(), min_sec=0.8, max_sec=11.0)
                if wav is not None:
                    out.append(Utterance(f"aishell_{uid}", "zh", txt, wav, False, "aishell1"))
        return out

    items: list[Utterance] = []
    with ThreadPoolExecutor(max_workers=6) as ex:
        for res in ex.map(_load_spk, spk_ids):
            items.extend(res)
    rng = random.Random("bel413-aishell1")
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
            wav = decode_audio_16k(raw, min_sec=0.8, max_sec=11.0)
            if wav is not None:
                items.append(Utterance(f"ls_{uid}", "en", txt.lower().strip(), wav, False, "librispeech"))
    print(f"  [LibriSpeech] en/train: {len(items)} utts", flush=True)
    return items


def load_ascend_test_zero_shot() -> tuple[list[Utterance], list[Utterance]]:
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
    rng_a = random.Random("bel413-ascend-mixed-200")
    rng_a.shuffle(non_bm)
    return list(bm6) + non_bm[: max(0, 200 - len(bm6))], bm6


def load_conv12_zero_shot() -> list[Utterance]:
    refs = [line.strip() for line in open(os.path.join(CONV_DIR, "ref.txt"), encoding="utf-8") if line.strip()]
    out = []
    for i, ref in enumerate(refs, 1):
        wav, _ = sf.read(os.path.join(CONV_DIR, f"s{i}.wav"), dtype="float32")
        if wav.ndim > 1:
            wav = wav.mean(axis=1)
        out.append(Utterance(f"conv_T{i:02d}", "zh" if i % 2 == 1 else "en", ref, wav.astype(np.float32), True, "conv12"))
    return out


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
def export_sherpa_int8(model: SenseVoiceSmall, out_dir: pathlib.Path) -> tuple[pathlib.Path, pathlib.Path]:
    out_dir.mkdir(parents=True, exist_ok=True)
    fp32_path = out_dir / "model.onnx"
    int8_path = out_dir / "model.int8.onnx"
    tokens_dst = out_dir / "tokens.txt"
    tokens_dst.write_bytes(pathlib.Path(SHIPPED_DIR, "tokens.txt").read_bytes())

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
        dynamic_axes={"x": {0: "N", 1: "T"}, "x_length": {0: "N"}, "language": {0: "N"}, "text_norm": {0: "N"}, "logits": {0: "N", 1: "T"}},
    )
    shipped_m = onnx.load(os.path.join(SHIPPED_DIR, "model.int8.onnx"))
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
    quantize_dynamic(model_input=str(fp32_path), model_output=str(int8_path), op_types_to_quantize=["MatMul"], weight_type=QuantType.QUInt8)
    fp32_path.unlink(missing_ok=True)
    print(f"[EXPORT] {int8_path} ({int8_path.stat().st_size:,} B)", flush=True)
    return int8_path, tokens_dst


def eval_with_sherpa_int8(
    model_path: str, tokens_path: str,
    fleurs_test, cv17_test, ascend_mixed, ascend_bm6, conv12, tag: str,
) -> dict[str, Any]:
    t0 = time.perf_counter()
    recos = {
        lh: sherpa_onnx.OfflineRecognizer.from_sense_voice(
            model=model_path, tokens=tokens_path, language=lh, use_itn=True, num_threads=8, debug=False
        )
        for lh in ["zh", "en", "ja", "ko", "yue", "auto"]
    }

    def decode_batch(lang_hint: str, wavs: list[np.ndarray]) -> list[str]:
        r = recos[lang_hint]
        out: list[str] = []
        for b0 in range(0, len(wavs), 16):
            streams = []
            for w in wavs[b0 : b0 + 16]:
                s = r.create_stream()
                s.accept_waveform(SR, w)
                streams.append(s)
            r.decode_streams(streams)
            out.extend(s.result.text for s in streams)
        return out

    res: dict[str, Any] = {"tag": tag, "modelPath": model_path, "fleurs": {}, "cv17": {}, "ascend": {}, "conv12": {}}
    for reg in ["clean", "vol58_pip", "vol38_quiet", "noise5db_babble"]:
        res["fleurs"][reg] = {}
        rates = []
        for lang, utts in fleurs_test.items():
            wavs = [aug.make_eval_regime_audio(u.wav, reg, seed=100000 + idx) for idx, u in enumerate(utts)]
            hyps = decode_batch(lang, wavs)
            sc = met.corpus_error_rate(lang, [u.text for u in utts], hyps)
            res["fleurs"][reg][lang] = sc
            rates.append(sc["ratePct"])
        res["fleurs"][reg]["macroAvgPct"] = round(float(np.mean(rates)), 2)
        print(f"  [EVAL {tag}] FLEURS {reg:15s}: macro={res['fleurs'][reg]['macroAvgPct']}%", flush=True)

    for reg in ["clean", "vol38_quiet"]:
        res["cv17"][reg] = {}
        rates = []
        for lang, utts in cv17_test.items():
            wavs = [aug.make_eval_regime_audio(u.wav, reg, seed=200000 + idx) for idx, u in enumerate(utts)]
            hyps = decode_batch(lang, wavs)
            sc = met.corpus_error_rate(lang, [u.text for u in utts], hyps)
            res["cv17"][reg][lang] = sc
            rates.append(sc["ratePct"])
        res["cv17"][reg]["macroAvgPct"] = round(float(np.mean(rates)), 2)
        print(f"  [EVAL {tag}] CV17   {reg:15s}: macro={res['cv17'][reg]['macroAvgPct']}%", flush=True)

    for hint in ["zh", "auto"]:
        res["ascend"][hint] = {}
        for reg in ["clean", "vol58_pip", "vol38_quiet"]:
            wavs = [aug.make_eval_regime_audio(u.wav, reg, seed=300000 + idx) for idx, u in enumerate(ascend_mixed)]
            hyps = decode_batch(hint, wavs)
            res["ascend"][hint][reg] = met.corpus_error_rate("mixed", [u.text for u in ascend_mixed], hyps)
        bm6_out = {}
        for reg in ["clean", "vol38_quiet"]:
            wavs = [aug.make_eval_regime_audio(u.wav, reg, seed=350000 + idx) for idx, u in enumerate(ascend_bm6)]
            hyps = decode_batch(hint, wavs)
            bm6_out[reg] = {
                **met.corpus_error_rate("mixed", [u.text for u in ascend_bm6], hyps),
                "details": [{"id": u.uid, "ref": u.text, "hyp": h} for u, h in zip(ascend_bm6, hyps)],
            }
        res["ascend"][hint]["bm_m3_6"] = bm6_out
        print(f"  [EVAL {tag}] ASCEND({hint}): clean={res['ascend'][hint]['clean']['ratePct']}% vol38={res['ascend'][hint]['vol38_quiet']['ratePct']}%", flush=True)

    for reg in ["clean", "vol58_pip", "vol38_quiet", "noise5db_babble"]:
        zh_u = [(i, u) for i, u in enumerate(conv12, 1) if u.lang == "zh"]
        en_u = [(i, u) for i, u in enumerate(conv12, 1) if u.lang == "en"]
        zh_h = decode_batch("zh", [aug.make_eval_regime_audio(u.wav, reg, seed=20261217 + i) for i, u in zh_u])
        en_h = decode_batch("auto", [aug.make_eval_regime_audio(u.wav, reg, seed=20261217 + i) for i, u in en_u])
        turns_out = []
        zi = ei = 0
        for u in conv12:
            if u.lang == "zh":
                turns_out.append({"turn": u.uid, "lang": "zh", "ref": u.text, "hyp": zh_h[zi]})
                zi += 1
            else:
                turns_out.append({"turn": u.uid, "lang": "en", "ref": u.text, "hyp": en_h[ei]})
                ei += 1
        res["conv12"][reg] = {
            "zh": met.corpus_error_rate("zh", [u.text for _, u in zh_u], zh_h),
            "en": met.corpus_error_rate("en", [u.text for _, u in en_u], en_h),
            "turns": turns_out,
        }

    nwavs = []
    for i in range(20):
        rng_n = np.random.default_rng(900000 + i)
        prof = ["hvac", "pink", "babble", "road"][i % 4]
        nwavs.append(aug.scale_to_dbfs(aug.synth_noise(SR * 3, rng_n, prof), -32.0 + (i % 4) * 3.0, use_active=False))
    nhyps = [met.strip_sensevoice_tags(h) for h in decode_batch("zh", nwavs)]
    res["silenceGuard"] = {"cleanBlankRate": round(sum(1 for h in nhyps if not h) / 20.0, 3), "hallucinations": [h for h in nhyps if h][:5]}
    res["evalSec"] = round(time.perf_counter() - t0, 1)
    return res


def degrade_always(x_clean: np.ndarray, rng: np.random.Generator) -> np.ndarray:
    """Always-degraded compound speakerphone / noisy room view (clean anchor handled explicitly)."""
    p = float(rng.random())
    y = x_clean.copy()
    if p < 0.72:
        # Full compound speakerphone: room RIR + phone speaker bandpass + ambient noise + quiet level
        y = aug.apply_room_reverb(y, rng, rt60=float(rng.uniform(0.18, 0.56)))
        y = aug.apply_speaker_bandpass(
            y,
            low_hz=float(rng.uniform(180.0, 340.0)),
            high_hz=float(rng.uniform(4600.0, 6800.0)),
        )
        prof = str(rng.choice(["hvac", "pink", "babble", "road", "music"], p=[0.38, 0.22, 0.22, 0.10, 0.08]))
        snr = float(rng.uniform(3.0, 16.0))
        y = aug.mix_snr(y, aug.synth_noise(len(y), rng, prof), snr)
        target_db = float(rng.uniform(-38.0, -16.0))
    else:
        # Harsh low-SNR noise + optional reverb (babble / cafe / road)
        if float(rng.random()) < 0.55:
            y = aug.apply_room_reverb(y, rng, rt60=float(rng.uniform(0.15, 0.42)))
        prof = str(rng.choice(["babble", "hvac", "pink", "road", "music"], p=[0.42, 0.20, 0.14, 0.14, 0.10]))
        snr = float(rng.uniform(1.0, 12.0))
        y = aug.mix_snr(y, aug.synth_noise(len(y), rng, prof), snr)
        target_db = float(rng.uniform(-34.0, -14.0))
    return aug.scale_to_dbfs(y, target_db, use_active=True)


class BalancedV4Dataset(Dataset):
    def __init__(self, by_lang: dict[str, list[Utterance]], neg_mean: np.ndarray, inv_stddev: np.ndarray, epoch_samples: int, epoch_seed: int):
        self.by_lang = by_lang
        self.langs = ["zh", "en", "ja", "ko", "yue"]
        self.probs = np.array([0.35, 0.25, 0.15, 0.15, 0.10], dtype=np.float64)
        self.neg_mean = neg_mean
        self.inv_stddev = inv_stddev
        self.epoch_samples = epoch_samples
        self.epoch_seed = epoch_seed

    def __len__(self) -> int:
        return self.epoch_samples

    def __getitem__(self, idx: int) -> dict[str, Any]:
        rng = np.random.default_rng(self.epoch_seed * 1_000_003 + idx)
        if float(rng.random()) < 0.08:
            u_zh = self.by_lang["zh"][int(rng.integers(0, len(self.by_lang["zh"])))]
            u_en = self.by_lang["en"][int(rng.integers(0, len(self.by_lang["en"])))]
            spliced = aug.splice_zh_en_code_switch(u_zh.wav, u_zh.text, u_en.wav, u_en.text, rng, max_sec=MAX_WAV_SEC - 0.5)
            if spliced is not None:
                w_base = spliced[0]
                lang_id = LID_ID["zh"] if float(rng.random()) < 0.55 else LID_ID["auto"]
            else:
                w_base = u_zh.wav
                lang_id = LID_ID["zh"]
        else:
            lang = str(rng.choice(self.langs, p=self.probs))
            pool = self.by_lang[lang]
            u = pool[int(rng.integers(0, len(pool)))]
            w_base = u.wav
            lang_id = LID_ID[lang] if float(rng.random()) < 0.70 else LID_ID["auto"]

        w_clean = aug.normalize_clean_anchor(w_base, rng)
        is_clean = float(rng.random()) < 0.18
        if is_clean:
            w_in = aug.scale_to_dbfs(w_clean, float(rng.uniform(-22.0, -10.0)), use_active=True)
        else:
            w_in = degrade_always(w_clean, rng)

        fc = extract_fbank_lfr_cmvn(w_clean, self.neg_mean, self.inv_stddev)
        fd = extract_fbank_lfr_cmvn(w_in, self.neg_mean, self.inv_stddev)
        t_min = min(fc.shape[0], fd.shape[0])
        return {"x_clean": fc[:t_min], "x_in": fd[:t_min], "lang_id": lang_id, "is_clean": is_clean}


def collate_v4(batch: list[dict[str, Any]]) -> dict[str, Any]:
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
    return {"x_clean": xc, "x_in": xd, "x_len": xl, "lang": lang, "tn": tn, "is_clean": [b["is_clean"] for b in batch]}


@torch.no_grad()
def fast_gpu_dev_eval(model, dev_sets, conv12, neg_mean, inv_stddev, sp, device) -> dict[str, Any]:
    model.eval()
    out: dict[str, Any] = {}
    for reg in ["clean", "vol58_pip", "vol38_quiet", "noise5db_babble"]:
        out[reg] = {}
        rates = []
        for lang, utts in dev_sets.items():
            refs, hyps = [], []
            feats = [extract_fbank_lfr_cmvn(aug.make_eval_regime_audio(u.wav, reg, seed=500000 + i), neg_mean, inv_stddev)
                     for i, u in enumerate(utts)]
            for b0 in range(0, len(feats), 24):
                bf, bu = feats[b0 : b0 + 24], utts[b0 : b0 + 24]
                mt = max(f.shape[0] for f in bf)
                xb = torch.zeros((len(bf), mt, 560), dtype=torch.float32, device=device)
                xl = torch.zeros((len(bf),), dtype=torch.int32, device=device)
                for j, f in enumerate(bf):
                    xb[j, : f.shape[0]] = torch.from_numpy(f)
                    xl[j] = f.shape[0]
                lg = torch.full((len(bf),), LID_ID[lang], dtype=torch.int32, device=device)
                tn = torch.full((len(bf),), TN_WITH_ITN, dtype=torch.int32, device=device)
                with torch.amp.autocast("cuda", dtype=torch.bfloat16):
                    logits, _ = forward_sv_with_h50(model, xb, xl, lg, tn)
                preds = logits.argmax(dim=-1).cpu().tolist()
                lens = (xl + 4).cpu().tolist()
                for seq, sl, u in zip(preds, lens, bu):
                    dedup, prev = [], -1
                    for tok in seq[4:sl]:
                        if tok != prev:
                            if tok != 0:
                                dedup.append(tok)
                            prev = tok
                    hyps.append(sp.decode(dedup))
                    refs.append(u.text)
            sc = met.corpus_error_rate(lang, refs, hyps)
            out[reg][lang] = sc["ratePct"]
            rates.append(sc["ratePct"])
        out[reg]["macroAvgPct"] = round(float(np.mean(rates)), 2)

    out["conv12"] = {}
    for reg in ["clean", "vol58_pip", "vol38_quiet"]:
        zh_r, zh_h, en_r, en_h = [], [], [], []
        for idx, u in enumerate(conv12, 1):
            f = extract_fbank_lfr_cmvn(aug.make_eval_regime_audio(u.wav, reg, seed=20261217 + idx), neg_mean, inv_stddev)
            xb = torch.from_numpy(f).unsqueeze(0).to(device)
            xl = torch.tensor([f.shape[0]], dtype=torch.int32, device=device)
            lg = torch.tensor([LID_ID["zh"] if u.lang == "zh" else LID_ID["auto"]], dtype=torch.int32, device=device)
            tn = torch.tensor([TN_WITH_ITN], dtype=torch.int32, device=device)
            with torch.amp.autocast("cuda", dtype=torch.bfloat16):
                logits, _ = forward_sv_with_h50(model, xb, xl, lg, tn)
            seq = logits[0, 4 : f.shape[0] + 4].argmax(dim=-1).cpu().tolist()
            dedup, prev = [], -1
            for tok in seq:
                if tok != prev:
                    if tok != 0:
                        dedup.append(tok)
                    prev = tok
            hyp = sp.decode(dedup)
            if u.lang == "zh":
                zh_r.append(u.text); zh_h.append(hyp)
            else:
                en_r.append(u.text); en_h.append(hyp)
        out["conv12"][reg] = {
            "zh": met.corpus_error_rate("zh", zh_r, zh_h)["ratePct"],
            "en": met.corpus_error_rate("en", en_r, en_h)["ratePct"],
        }
    return out


def main() -> None:
    seed_all(20261217)
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    t_all = time.perf_counter()

    print("=== BEL-413 v4: Frozen Stage-2 + Pure Discriminative Sequence CTC (Zero L1 Blur, Dropout=0) ===", flush=True)
    student, kwargs = SenseVoiceSmall.from_pretrained(model=SV_DIR, device="cpu")
    sp = kwargs["tokenizer"].sp
    neg_mean, inv_stddev = load_cmvn(kwargs["frontend_conf"]["cmvn_file"])

    teacher = copy.deepcopy(student).to(device).eval()
    for p in teacher.parameters():
        p.requires_grad_(False)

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

    # Verify exact step-0 parity EVEN in train mode!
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
        assert diff < 1e-5, f"Step-0 train/eval parity mismatch: {diff}"

    print("=== Loading Multi-Corpus Datasets (from cache) ===", flush=True)
    t_data = time.perf_counter()
    by_lang: dict[str, list[Utterance]] = {l: [] for l in ["zh", "en", "ja", "ko", "yue"]}
    dev_sets: dict[str, list[Utterance]] = {l: [] for l in ["zh", "en", "ja", "ko", "yue"]}
    fleurs_test, cv17_test = {}, {}

    for lang, cap in [("zh", 2500), ("en", 2500), ("ja", 1800), ("ko", 1800), ("yue", 1400)]:
        by_lang[lang].extend(load_fleurs_split(lang, "train", cap, shuffle=True))
        dev_sets[lang].extend(load_fleurs_split(lang, "dev", 45, shuffle=False))
        fleurs_test[lang] = load_fleurs_split(lang, "test", 100, shuffle=False)
    for lang, cap in [("zh", 2000), ("en", 2000), ("ja", 1000), ("ko", 1000)]:
        by_lang[lang].extend(load_cv17_split(lang, "train", cap))
        if lang in ("zh", "en"):
            dev_sets[lang].extend(load_cv17_split(lang, "dev", 35))
        cv17_test[lang] = load_cv17_split(lang, "test", 80)
    by_lang["zh"].extend(load_aishell1_train(num_speakers=24, max_items=7500))
    by_lang["en"].extend(load_librispeech_train(num_shards=3, max_items=3500))
    ascend_mixed, ascend_bm6 = load_ascend_test_zero_shot()
    conv12 = load_conv12_zero_shot()
    print(f"Loaded in {time.perf_counter() - t_data:.1f}s | per-lang train:", {k: len(v) for k, v in by_lang.items()}, flush=True)

    baseline_eval = json.loads(CACHED_BASELINE.read_text())
    dev_ep0 = fast_gpu_dev_eval(student, dev_sets, conv12, neg_mean, inv_stddev, sp, device)
    print("Epoch 0 GPU dev baseline:", json.dumps(dev_ep0), flush=True)

    opt = torch.optim.AdamW([p for p in student.parameters() if p.requires_grad], lr=LR_ENC, weight_decay=1e-2)
    steps_per_epoch = math.ceil(EPOCH_SAMPLES / (BATCH_SIZE * GRAD_ACCUM))
    total_steps = EPOCHS * steps_per_epoch
    warmup_steps = min(80, total_steps // 10)

    def lr_lambda(step: int) -> float:
        if step < warmup_steps:
            return float(step + 1) / float(max(1, warmup_steps))
        prog = (step - warmup_steps) / float(max(1, total_steps - warmup_steps))
        return max(0.05, 0.5 * (1.0 + math.cos(math.pi * prog)))

    sched = torch.optim.lr_scheduler.LambdaLR(opt, lr_lambda)
    ctc_loss_fn = nn.CTCLoss(blank=0, reduction="mean", zero_infinity=True)

    ema_state = {k: v.detach().clone() for k, v in student.state_dict().items()}
    best_score = (
        dev_ep0["vol38_quiet"]["macroAvgPct"]
        + 0.7 * dev_ep0["vol58_pip"]["macroAvgPct"]
        + 0.5 * dev_ep0["noise5db_babble"]["macroAvgPct"]
    )
    clean_guard = dev_ep0["clean"]["macroAvgPct"] + 0.45
    best_ckpt = OUT_DIR / "sensevoice_v4_best.pt"
    torch.save({"state_dict": student.state_dict(), "epoch": 0, "dev": dev_ep0}, best_ckpt)

    history = [{"epoch": 0, "dev": dev_ep0}]
    global_step = 0

    print(f"\n=== Training v4 ({EPOCHS} epochs x {EPOCH_SAMPLES} balanced utts, {total_steps} steps, Pure CTC) ===", flush=True)
    for ep in range(1, EPOCHS + 1):
        t_ep = time.perf_counter()
        ds = BalancedV4Dataset(by_lang, neg_mean, inv_stddev, EPOCH_SAMPLES, epoch_seed=ep * 61)
        dl = DataLoader(ds, batch_size=BATCH_SIZE, shuffle=True, num_workers=NUM_WORKERS, pin_memory=True, collate_fn=collate_v4, drop_last=True)
        student.eval()
        student.encoder.encoders0.train()
        student.encoder.encoders.train()
        student.encoder.after_norm.train()

        opt.zero_grad(set_to_none=True)
        run_ctc = run_pin = run_pref = 0.0
        n_b = 0

        for step_i, batch in enumerate(dl, 1):
            xc = batch["x_clean"].to(device, non_blocking=True)
            xd = batch["x_in"].to(device, non_blocking=True)
            xl = batch["x_len"].to(device, non_blocking=True)
            lg = batch["lang"].to(device, non_blocking=True)
            tn = batch["tn"].to(device, non_blocking=True)

            with torch.no_grad():
                with torch.amp.autocast("cuda", dtype=torch.bfloat16):
                    z_t, h50_t = forward_sv_with_h50(teacher, xc, xl, lg, tn)
                t_preds = z_t.argmax(dim=-1).cpu().tolist()
                h50_t_f = h50_t.float()

            with torch.amp.autocast("cuda", dtype=torch.bfloat16):
                z_s, h50_s = forward_sv_with_h50(student, xd, xl, lg, tn)
            z_s_f = z_s.float()
            h50_s_f = h50_s.float()

            bs, t_tot, _ = z_s_f.shape
            frame_idx = torch.arange(t_tot, device=device).unsqueeze(0)
            valid = (frame_idx < (xl + 4).unsqueeze(1)).unsqueeze(-1)

            # 1) PRIMARY: Alignment-Free Clean-Teacher Sequence CTC through FROZEN Stage-2
            xl_list = xl.cpu().tolist()
            tctc_idx, tctc_targs, tctc_lens = [], [], []
            for i in range(bs):
                seq = t_preds[i][4 : xl_list[i] + 4]
                dedup, prev = [], -1
                for tok in seq:
                    if tok != prev:
                        if tok != 0:
                            dedup.append(tok)
                        prev = tok
                if dedup and xl_list[i] > len(dedup) + 2:
                    tctc_idx.append(i)
                    tctc_targs.extend(dedup)
                    tctc_lens.append(len(dedup))

            if tctc_idx:
                idx_t = torch.tensor(tctc_idx, dtype=torch.long, device=device)
                lp = F.log_softmax(z_s_f[idx_t, 4:, :], dim=-1).transpose(0, 1)
                loss_ctc = ctc_loss_fn(
                    lp,
                    torch.tensor(tctc_targs, dtype=torch.long, device=device),
                    xl[idx_t].long(),
                    torch.tensor(tctc_lens, dtype=torch.long, device=device),
                )
                if not torch.isfinite(loss_ctc):
                    loss_ctc = torch.tensor(0.0, device=device)
            else:
                loss_ctc = torch.tensor(0.0, device=device)

            # 2) Clean-Anchor-ONLY cosine pin (ZERO L1/MSE blur on degraded speech!)
            is_clean_m = torch.tensor(batch["is_clean"], dtype=torch.bool, device=device)
            if is_clean_m.any():
                vc = valid[is_clean_m].float()
                loss_pin = ((1.0 - F.cosine_similarity(h50_s_f[is_clean_m], h50_t_f[is_clean_m], dim=-1).unsqueeze(-1)) * vc).sum() / (vc.sum() + 1e-6)
            else:
                loss_pin = torch.tensor(0.0, device=device)

            # 3) Prefix-4 CE
            pref_targets = torch.tensor([t_preds[i][:4] for i in range(bs)], dtype=torch.long, device=device)
            loss_pref = F.cross_entropy(z_s_f[:, :4, :].reshape(-1, z_s_f.size(-1)), pref_targets.reshape(-1))

            # 4) Gentle L2-SP
            l2sp = torch.tensor(0.0, device=device)
            for n_p, p in student.named_parameters():
                if p.requires_grad:
                    l2sp = l2sp + ((p - init_params[n_p]) ** 2).sum()

            loss = (1.0 * loss_ctc + 0.50 * loss_pin + 0.20 * loss_pref + L2SP_LAMBDA * l2sp) / GRAD_ACCUM
            loss.backward()

            run_ctc += float(loss_ctc.item())
            run_pin += float(loss_pin.item())
            run_pref += float(loss_pref.item())
            n_b += 1

            if step_i % GRAD_ACCUM == 0 or step_i == len(dl):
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
                if global_step % 125 == 0 or step_i == len(dl):
                    print(
                        f"  ep={ep} step={global_step}/{total_steps} lr={sched.get_last_lr()[0]:.2e} "
                        f"ctc={run_ctc/n_b:.3f} pin={run_pin/n_b:.4f} pref={run_pref/n_b:.3f}",
                        flush=True,
                    )

        dev_raw = fast_gpu_dev_eval(student, dev_sets, conv12, neg_mean, inv_stddev, sp, device)
        saved_raw = copy.deepcopy(student.state_dict())
        student.load_state_dict(ema_state)
        dev_ema = fast_gpu_dev_eval(student, dev_sets, conv12, neg_mean, inv_stddev, sp, device)
        print(
            f"Epoch {ep} done in {time.perf_counter() - t_ep:.1f}s | "
            f"RAW clean={dev_raw['clean']['macroAvgPct']}% vol58={dev_raw['vol58_pip']['macroAvgPct']}% vol38={dev_raw['vol38_quiet']['macroAvgPct']}% n5={dev_raw['noise5db_babble']['macroAvgPct']}% conv={dev_raw['conv12']} | "
            f"EMA clean={dev_ema['clean']['macroAvgPct']}% vol58={dev_ema['vol58_pip']['macroAvgPct']}% vol38={dev_ema['vol38_quiet']['macroAvgPct']}% n5={dev_ema['noise5db_babble']['macroAvgPct']}% conv={dev_ema['conv12']}",
            flush=True,
        )
        print("  RAW per-lang dev:", json.dumps(dev_raw), flush=True)
        print("  EMA per-lang dev:", json.dumps(dev_ema), flush=True)

        for cname, cdev, cstate in [("ema", dev_ema, ema_state), ("raw", dev_raw, saved_raw)]:
            sc_val = cdev["vol38_quiet"]["macroAvgPct"] + 0.7 * cdev["vol58_pip"]["macroAvgPct"] + 0.5 * cdev["noise5db_babble"]["macroAvgPct"]
            if cdev["clean"]["macroAvgPct"] <= clean_guard and sc_val < best_score:
                best_score = sc_val
                torch.save({"state_dict": {k: v.cpu() for k, v in cstate.items()}, "epoch": ep, "variant": cname, "dev": cdev}, best_ckpt)
                print(
                    f"  >>> NEW BEST ({cname} ep={ep}): clean={cdev['clean']['macroAvgPct']}% "
                    f"vol58={cdev['vol58_pip']['macroAvgPct']}% vol38={cdev['vol38_quiet']['macroAvgPct']}% n5={cdev['noise5db_babble']['macroAvgPct']}%",
                    flush=True,
                )

        student.load_state_dict(saved_raw)
        history.append({"epoch": ep, "raw": dev_raw, "ema": dev_ema})

    print("\n=== Step C: Exporting Best v4 to sherpa-onnx QUInt8 & Full Evaluation ===", flush=True)
    best_blob = torch.load(best_ckpt, map_location="cpu", weights_only=False)
    student.cpu().load_state_dict(best_blob["state_dict"])
    export_dir = OUT_DIR / "exported_v4"
    int8_path, tokens_path = export_sherpa_int8(student, export_dir)

    v4_eval = eval_with_sherpa_int8(
        str(int8_path), str(tokens_path), fleurs_test, cv17_test, ascend_mixed, ascend_bm6, conv12, tag="sensevoice_v4_int8"
    )
    summary = {
        "schema": "belliedmonkey.bel413-sensevoice-v4-eval.v1",
        "bestEpoch": best_blob.get("epoch"),
        "bestVariant": best_blob.get("variant"),
        "bestDev": best_blob.get("dev"),
        "int8Bytes": int8_path.stat().st_size,
        "int8Sha256": hashlib.sha256(int8_path.read_bytes()).hexdigest(),
        "totalWallSec": round(time.perf_counter() - t_all, 1),
        "history": history,
        "baseline": baseline_eval,
        "v4": v4_eval,
    }
    (OUT_DIR / "bel413_sensevoice_v4_eval.json").write_text(json.dumps(summary, indent=2, ensure_ascii=False))
    print("\n=== FINAL SUMMARY (Shipped INT8 vs Frozen-Top Pure-CTC v4 INT8) ===", flush=True)
    for reg in ["clean", "vol58_pip", "vol38_quiet", "noise5db_babble"]:
        b, v = baseline_eval["fleurs"][reg], v4_eval["fleurs"][reg]
        print(f"FLEURS {reg:15s}: macro {b['macroAvgPct']:5.2f}% -> {v['macroAvgPct']:5.2f}% | "
              + " ".join(f"{l}:{b[l]['ratePct']:.1f}->{v[l]['ratePct']:.1f}" for l in ["zh", "en", "ja", "ko", "yue"]), flush=True)
    for reg in ["clean", "vol38_quiet"]:
        b, v = baseline_eval["cv17"][reg], v4_eval["cv17"][reg]
        print(f"CV17   {reg:15s}: macro {b['macroAvgPct']:5.2f}% -> {v['macroAvgPct']:5.2f}% | "
              + " ".join(f"{l}:{b[l]['ratePct']:.1f}->{v[l]['ratePct']:.1f}" for l in ["zh", "en", "ja", "ko"]), flush=True)
    for hint in ["zh", "auto"]:
        for reg in ["clean", "vol58_pip", "vol38_quiet"]:
            b, v = baseline_eval["ascend"][hint][reg]["ratePct"], v4_eval["ascend"][hint][reg]["ratePct"]
            print(f"ASCEND({hint:4s}) {reg:11s}: MER {b:5.2f}% -> {v:5.2f}%", flush=True)
        print(f"BM-M3-6({hint:4s}) clean: {baseline_eval['ascend'][hint]['bm_m3_6']['clean']['ratePct']:.2f}% -> {v4_eval['ascend'][hint]['bm_m3_6']['clean']['ratePct']:.2f}% | "
              f"vol38: {baseline_eval['ascend'][hint]['bm_m3_6']['vol38_quiet']['ratePct']:.2f}% -> {v4_eval['ascend'][hint]['bm_m3_6']['vol38_quiet']['ratePct']:.2f}%", flush=True)
    for reg in ["clean", "vol58_pip", "vol38_quiet", "noise5db_babble"]:
        bz, vz = baseline_eval["conv12"][reg]["zh"]["ratePct"], v4_eval["conv12"][reg]["zh"]["ratePct"]
        be, ve = baseline_eval["conv12"][reg]["en"]["ratePct"], v4_eval["conv12"][reg]["en"]["ratePct"]
        print(f"CONV12 {reg:15s}: ZH CER {bz:5.2f}% -> {vz:5.2f}% | EN WER {be:5.2f}% -> {ve:5.2f}%", flush=True)
    print(f"SILENCE BLANK: {baseline_eval['silenceGuard']['cleanBlankRate']} -> {v4_eval['silenceGuard']['cleanBlankRate']}", flush=True)
    print("DONE! Saved to", OUT_DIR / "bel413_sensevoice_v4_eval.json", flush=True)


if __name__ == "__main__":
    main()
