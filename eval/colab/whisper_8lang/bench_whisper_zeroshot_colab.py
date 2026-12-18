#!/usr/bin/env python3
"""BEL-413 Wave 1.2B Step 1: Zero-Shot 10-Language Benchmark & 4-Dec vs 12-Dec ONNX Export Check.

Evaluates on FLEURS test (60 utts/lang x 10 langs = 600 utts) across 3 physical regimes
(clean, vol58_pip, vol38_quiet):
  1. openai/whisper-small exported to REAL sherpa-onnx QUInt8 (on-device baseline)
  2. openai/whisper-small PyTorch BF16 (checks INT8 quantization delta)
  3. openai/whisper-large-v3-turbo PyTorch BF16 (MIT teacher ceiling for distillation!)

Also exports a 4-decoder-layer pruned `small-turbo` (layers [0,4,8,11]) ONNX QUInt8 skeleton so we can
verify sherpa-onnx 4-dec compatibility & measure real Apple Silicon SherpaOnnxC RTF before full training.
"""

from __future__ import annotations

import copy
import io
import json
import math
import os
import pathlib
import sys
import tarfile
import time
from typing import Any

os.environ.setdefault("HF_HUB_DISABLE_IMPLICIT_TOKEN", "1")
os.environ.setdefault("HF_HUB_DISABLE_XET", "1")

import numpy as np
import soundfile as sf
import torch
from huggingface_hub import hf_hub_download
from scipy.signal import resample_poly
from transformers import WhisperForConditionalGeneration, WhisperProcessor
import sherpa_onnx

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
import augmentations as aug  # noqa: E402
import metrics_12lang as m12  # noqa: E402
from export_whisper_sherpa import export_hf_whisper_to_sherpa_int8  # noqa: E402

SR = 16000
OUT_DIR = pathlib.Path(os.environ.get("BEL413_WHISPER_OUT", "/content/bel413_whisper_bench"))
PER_LANG_UTTS = int(os.environ.get("BEL413_BENCH_UTTS", "60"))

# 8 SenseVoice-missing languages + 2 replay languages (zh, en)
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
MISSING_8 = ["th", "ar", "ru", "fr", "de", "es", "pt", "it"]
REPLAY_2 = ["zh", "en"]


def decode_wav_16k(raw: bytes, min_sec: float = 0.5, max_sec: float = 15.0) -> np.ndarray | None:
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


def load_fleurs_test_10(max_items: int) -> dict[str, list[tuple[str, str, np.ndarray]]]:
    data: dict[str, list[tuple[str, str, np.ndarray]]] = {}
    for lang, cfg in FLEURS_10.items():
        tsv_path = hf_hub_download("google/fleurs", f"data/{cfg}/test.tsv", repo_type="dataset")
        tar_path = hf_hub_download("google/fleurs", f"data/{cfg}/audio/test.tar.gz", repo_type="dataset")
        f2t: dict[str, str] = {}
        with open(tsv_path, "r", encoding="utf-8") as f:
            for line in f:
                parts = line.rstrip("\n").split("\t")
                if len(parts) >= 3 and parts[1].endswith(".wav") and parts[2].strip():
                    f2t[parts[1]] = parts[2].strip()
        with tarfile.open(tar_path, "r:gz") as tf:
            members = [m for m in tf.getmembers() if m.isfile() and os.path.basename(m.name) in f2t]
            members.sort(key=lambda m: m.name)
            want = min(len(members), int(max_items * 1.4) + 16)
            prefix = members[:want]
            rank = {m.name: i for i, m in enumerate(prefix)}
            chosen = sorted(prefix, key=lambda m: m.offset)
            extracted = []
            for m in chosen:
                ef = tf.extractfile(m)
                if ef is None:
                    continue
                wav = decode_wav_16k(ef.read())
                if wav is None:
                    continue
                bn = os.path.basename(m.name)
                extracted.append((rank[m.name], bn, f2t[bn], wav))
            extracted.sort(key=lambda x: x[0])
            data[lang] = [(bn, txt, wav) for _, bn, txt, wav in extracted[:max_items]]
        print(f"  [FLEURS test] {lang:2s} ({cfg}): {len(data[lang])} utts", flush=True)
    return data


def eval_sherpa_whisper_int8(
    enc_path: str,
    dec_path: str,
    tok_path: str,
    test_data: dict[str, list[tuple[str, str, np.ndarray]]],
    regimes: list[str],
    tag: str,
) -> dict[str, Any]:
    t0 = time.perf_counter()
    reco = sherpa_onnx.OfflineRecognizer.from_whisper(
        encoder=enc_path,
        decoder=dec_path,
        tokens=tok_path,
        language="",
        task="transcribe",
        tail_paddings=-1,
        num_threads=8,
        debug=False,
    )
    out: dict[str, Any] = {"tag": tag, "regimes": {}}
    # Check if Python sherpa_onnx OfflineStream supports set_option("language", ...)
    probe_s = reco.create_stream()
    has_set_opt = hasattr(probe_s, "set_option")
    del probe_s
    lang_recos: dict[str, Any] = {}
    if not has_set_opt:
        del reco
        for lang in test_data:
            lang_recos[lang] = sherpa_onnx.OfflineRecognizer.from_whisper(
                encoder=enc_path,
                decoder=dec_path,
                tokens=tok_path,
                language=lang,
                task="transcribe",
                tail_paddings=-1,
                num_threads=8,
                debug=False,
            )

    for reg in regimes:
        out["regimes"][reg] = {}
        r8, r2 = [], []
        for lang, items in test_data.items():
            r_use = reco if has_set_opt else lang_recos[lang]
            wavs = [aug.make_eval_regime_audio(w, reg, seed=400000 + i) for i, (_, _, w) in enumerate(items)]
            refs = [txt for _, txt, _ in items]
            hyps = []
            for b0 in range(0, len(wavs), 8):
                streams = []
                for w in wavs[b0 : b0 + 8]:
                    s = r_use.create_stream()
                    if has_set_opt:
                        s.set_option("language", lang)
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
            f"  [SHERPA {tag}] {reg:12s}: 8-lang={out['regimes'][reg]['missing8MacroPct']:5.2f}% | "
            f"zh/en={out['regimes'][reg]['replay2MacroPct']:5.2f}% | "
            + " ".join(f"{l}:{out['regimes'][reg][l]['ratePct']:.1f}" for l in MISSING_8 + REPLAY_2),
            flush=True,
        )
    out["evalSec"] = round(time.perf_counter() - t0, 1)
    return out


@torch.no_grad()
def eval_hf_whisper_gpu(
    model_id: str,
    test_data: dict[str, list[tuple[str, str, np.ndarray]]],
    regimes: list[str],
    device: torch.device,
    tag: str,
) -> tuple[dict[str, Any], WhisperForConditionalGeneration]:
    t0 = time.perf_counter()
    proc = WhisperProcessor.from_pretrained(model_id)
    model = WhisperForConditionalGeneration.from_pretrained(model_id, torch_dtype=torch.bfloat16).to(device).eval()
    out: dict[str, Any] = {"tag": tag, "modelId": model_id, "regimes": {}}
    for reg in regimes:
        out["regimes"][reg] = {}
        r8, r2 = [], []
        for lang, items in test_data.items():
            wavs = [aug.make_eval_regime_audio(w, reg, seed=400000 + i) for i, (_, _, w) in enumerate(items)]
            refs = [txt for _, txt, _ in items]
            hyps = []
            for b0 in range(0, len(wavs), 16):
                batch_w = wavs[b0 : b0 + 16]
                feats = proc.feature_extractor(batch_w, sampling_rate=SR, return_tensors="pt").input_features.to(
                    device, dtype=torch.bfloat16
                )
                gen = model.generate(
                    feats,
                    language=lang,
                    task="transcribe",
                    num_beams=1,
                    do_sample=False,
                    max_new_tokens=160,
                    condition_on_prev_tokens=False,
                )
                hyps.extend(proc.batch_decode(gen, skip_special_tokens=True))
            sc = m12.corpus_error_rate(lang, refs, hyps)
            out["regimes"][reg][lang] = sc
            (r8 if lang in MISSING_8 else r2).append(sc["ratePct"])
        out["regimes"][reg]["missing8MacroPct"] = round(float(np.mean(r8)), 2)
        out["regimes"][reg]["replay2MacroPct"] = round(float(np.mean(r2)), 2)
        out["regimes"][reg]["all10MacroPct"] = round(float(np.mean(r8 + r2)), 2)
        print(
            f"  [GPU {tag}]    {reg:12s}: 8-lang={out['regimes'][reg]['missing8MacroPct']:5.2f}% | "
            f"zh/en={out['regimes'][reg]['replay2MacroPct']:5.2f}% | "
            + " ".join(f"{l}:{out['regimes'][reg][l]['ratePct']:.1f}" for l in MISSING_8 + REPLAY_2),
            flush=True,
        )
    out["evalSec"] = round(time.perf_counter() - t0, 1)
    return out, model


def build_pruned_4dec_whisper_small(hf_small: WhisperForConditionalGeneration) -> WhisperForConditionalGeneration:
    """Create 12-enc + 4-dec whisper-small-turbo skeleton (layers [0, 4, 8, 11]) for sherpa-onnx RTF test."""
    cfg4 = copy.deepcopy(hf_small.config)
    cfg4.decoder_layers = 4
    m4 = WhisperForConditionalGeneration(cfg4)
    sd_src = hf_small.state_dict()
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
    return m4.eval()


def main() -> None:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    t_all = time.perf_counter()

    print("=== BEL-413 Wave 1.2B Step 1: 10-Lang Whisper Zero-Shot Benchmark ===", flush=True)
    test_data = load_fleurs_test_10(PER_LANG_UTTS)
    regimes = ["clean", "vol58_pip", "vol38_quiet"]

    # 1. GPU whisper-small + export 12-dec & 4-dec sherpa-onnx INT8
    small_gpu, hf_small = eval_hf_whisper_gpu("openai/whisper-small", test_data, regimes, device, tag="small_bf16")

    export_12 = OUT_DIR / "onnx_small_12dec"
    enc12, dec12, tok12 = export_hf_whisper_to_sherpa_int8(hf_small, export_12, prefix="small", verify_parity=True)

    # Also build & export 4-dec small-turbo skeleton to verify sherpa-onnx loading + Apple Silicon RTF!
    hf_small_4 = build_pruned_4dec_whisper_small(hf_small.cpu().float())
    export_4 = OUT_DIR / "onnx_small_4dec_skeleton"
    enc4, dec4, tok4 = export_hf_whisper_to_sherpa_int8(hf_small_4, export_4, prefix="small-turbo", verify_parity=True)
    del hf_small, hf_small_4
    torch.cuda.empty_cache()

    # Smoke-test 4-dec loading inside Python sherpa-onnx right now!
    r4 = sherpa_onnx.OfflineRecognizer.from_whisper(
        encoder=str(enc4), decoder=str(dec4), tokens=str(tok4), language="en", task="transcribe", tail_paddings=-1, num_threads=4
    )
    s4 = r4.create_stream()
    s4.accept_waveform(SR, test_data["en"][0][2])
    r4.decode_streams([s4])
    print(f"[SMOKE 4-DEC SHERPA] loaded OK! sample out={s4.result.text!r}", flush=True)
    del r4

    # 2. Full REAL sherpa-onnx QUInt8 baseline of whisper-small (12-dec)
    small_int8 = eval_sherpa_whisper_int8(str(enc12), str(dec12), str(tok12), test_data, regimes, tag="small_int8")

    # 3. MIT Teacher ceiling: openai/whisper-large-v3-turbo (BF16 on L4)
    turbo_gpu, hf_turbo = eval_hf_whisper_gpu("openai/whisper-large-v3-turbo", test_data, regimes, device, tag="large_v3_turbo_bf16")
    del hf_turbo
    torch.cuda.empty_cache()

    summary = {
        "schema": "belliedmonkey.bel413-whisper-zeroshot-bench.v1",
        "perLangUtts": PER_LANG_UTTS,
        "totalWallSec": round(time.perf_counter() - t_all, 1),
        "onnxSizes": {
            "small_12dec": {"encBytes": enc12.stat().st_size, "decBytes": dec12.stat().st_size},
            "small_4dec": {"encBytes": enc4.stat().st_size, "decBytes": dec4.stat().st_size},
        },
        "small_int8_sherpa": small_int8,
        "small_bf16_gpu": small_gpu,
        "large_v3_turbo_bf16_teacher": turbo_gpu,
    }
    out_json = OUT_DIR / "bel413_whisper_zeroshot_bench.json"
    out_json.write_text(json.dumps(summary, indent=2, ensure_ascii=False))
    print("\n=== SUMMARY: whisper-small INT8 (sherpa) vs large-v3-turbo (teacher ceiling) ===", flush=True)
    for reg in regimes:
        s_r = small_int8["regimes"][reg]
        t_r = turbo_gpu["regimes"][reg]
        print(
            f"{reg:12s} | 8-lang: small_int8 {s_r['missing8MacroPct']:5.2f}% vs turbo {t_r['missing8MacroPct']:5.2f}% | "
            f"zh/en: small_int8 {s_r['replay2MacroPct']:5.2f}% vs turbo {t_r['replay2MacroPct']:5.2f}%",
            flush=True,
        )
        print(
            "   per-lang: " + " ".join(f"{l}:{s_r[l]['ratePct']:.1f}->{t_r[l]['ratePct']:.1f}" for l in MISSING_8 + REPLAY_2),
            flush=True,
        )
    print("DONE! Saved to", out_json, flush=True)


if __name__ == "__main__":
    main()
