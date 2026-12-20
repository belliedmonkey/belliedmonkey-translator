#!/usr/bin/env python3
"""BEL-461 Wave 3 Track 1: Parakeet TDT 0.6B v3 Colab L4 Probe + NeMo ONNX Parity Check.

Runs on Colab L4 (or local CPU with --skip-nemo-parity):
  1. Downloads 7 European languages from `google/fleurs` test split
     (`en_us`, `fr_fr`, `de_de`, `es_419`, `it_it`, `pt_br`, `ru_ru`, CC-BY-4.0).
  2. Benchmarks off-the-shelf `sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8` across
     `clean / vol58_pip / vol38_quiet / noise5db_babble / ultraquiet_m30db`
     comparing Raw input vs Controlled Gated AGC
     (`-45 < activeRMS < -18 dBFS -> -18 dBFS`, proportional peak limit `0.95`)
     plus 5/5 silence_probe verification.
  3. Checks decision gate: if post-AGC `vol38_quiet - clean > 5.0pp` or
     `noise5db_babble - clean > 5.0pp`, flags `needs_encoder_lora = True`.
  4. Verifies `nemo_toolkit` loading of `nvidia/parakeet-tdt-0.6b-v3` (CC-BY-4.0),
     re-exports `encoder.onnx` -> `encoder.int8.onnx` preserving all 11 sherpa-onnx
     TDT metadata keys, and checks numerical cosine parity + end-to-end sherpa-onnx
     decode parity against shipped `encoder.int8.onnx`.
"""

from __future__ import annotations

import argparse
import hashlib
import io
import json
import math
import os
import pathlib
import re
import shutil
import sys
import tarfile
import time
import unicodedata
from typing import Any

os.environ.setdefault("HF_HUB_DISABLE_IMPLICIT_TOKEN", "1")
os.environ.setdefault("HF_HUB_DISABLE_XET", "1")

import numpy as np
import onnx
import onnxruntime as ort
import sherpa_onnx
import soundfile as sf
from huggingface_hub import hf_hub_download, snapshot_download
from onnxruntime.quantization import QuantType, quantize_dynamic
from scipy.signal import resample_poly

SV_COMMON_DIR = pathlib.Path(__file__).resolve().parent.parent / "sensevoice_asr"
sys.path.insert(0, str(SV_COMMON_DIR))
import augmentations as aug  # noqa: E402

SR = 16000
EU_FLEURS_CFG = {
    "en": "en_us",
    "fr": "fr_fr",
    "de": "de_de",
    "es": "es_419",
    "it": "it_it",
    "pt": "pt_br",
    "ru": "ru_ru",
}
REGIMES = ["clean", "vol58_pip", "vol38_quiet", "noise5db_babble", "ultraquiet_m30db"]


def norm_words_unicode(text: str) -> list[str]:
    """Unicode-aware word tokenizer preserving Latin accents & Cyrillic letters."""
    s = unicodedata.normalize("NFKC", text or "").strip()
    buf = []
    for ch in s:
        cat = unicodedata.category(ch)
        if cat[0] in ("L", "N", "M") or ch.isspace():
            buf.append(ch.lower())
        else:
            buf.append(" ")
    cleaned = re.sub(r"\s+", " ", "".join(buf)).strip()
    return cleaned.split() if cleaned else []


def edit_distance(a: list[str], b: list[str]) -> int:
    n, m = len(a), len(b)
    if n == 0:
        return m
    if m == 0:
        return n
    dp = list(range(m + 1))
    for i in range(1, n + 1):
        prev = dp[0]
        dp[0] = i
        ai = a[i - 1]
        for j in range(1, m + 1):
            tmp = dp[j]
            dp[j] = min(dp[j] + 1, dp[j - 1] + 1, prev + (0 if ai == b[j - 1] else 1))
            prev = tmp
    return dp[m]


def corpus_wer(refs: list[str], hyps: list[str]) -> dict[str, Any]:
    ed = ref_len = empty = 0
    for r, h in zip(refs, hyps):
        rt = norm_words_unicode(r)
        ht = norm_words_unicode(h)
        if not rt:
            continue
        if not ht:
            empty += 1
        ed += edit_distance(rt, ht)
        ref_len += len(rt)
    wer = ed / max(1, ref_len)
    return {
        "werPct": round(wer * 100.0, 2),
        "errors": ed,
        "refWords": ref_len,
        "emptyCount": empty,
        "emptyRatePct": round(empty / max(1, len(refs)) * 100.0, 2),
        "n": len(refs),
    }


def apply_gated_agc(
    x: np.ndarray,
    low_gate_db: float = -45.0,
    high_gate_db: float = -18.0,
    target_db: float = -18.0,
    peak_limit: float = 0.95,
) -> tuple[np.ndarray, bool]:
    cur_db = aug.active_rms_dbfs(x)
    if low_gate_db < cur_db < high_gate_db:
        gain = 10.0 ** ((target_db - cur_db) / 20.0)
        y = x.astype(np.float64) * gain
        peak = float(np.max(np.abs(y))) if len(y) else 0.0
        if peak > peak_limit:
            y = y * (peak_limit / peak)
        return np.clip(y, -peak_limit, peak_limit).astype(np.float32), True
    return x.astype(np.float32), False


def make_regime(x: np.ndarray, regime: str, seed: int) -> np.ndarray:
    if regime == "ultraquiet_m30db":
        return aug.scale_to_dbfs(x, -44.0, use_active=True)
    return aug.make_eval_regime_audio(x, regime, seed=seed)


def decode_audio_16k(raw: bytes, max_sec: float = 15.0) -> np.ndarray | None:
    try:
        w, sr = sf.read(io.BytesIO(raw), dtype="float32")
        if w.ndim > 1:
            w = w.mean(axis=1)
        if sr != SR:
            g = math.gcd(int(sr), SR)
            w = resample_poly(w, SR // g, int(sr) // g).astype(np.float32)
        dur = len(w) / float(SR)
        if dur < 0.35 or dur > max_sec:
            return None
        return np.clip(w, -1.0, 1.0).astype(np.float32)
    except Exception:
        return None


def load_fleurs_eu_test(max_per_lang: int) -> dict[str, list[tuple[str, np.ndarray, str]]]:
    data: dict[str, list[tuple[str, np.ndarray, str]]] = {}
    for lang, cfg in EU_FLEURS_CFG.items():
        tsv_p = hf_hub_download("google/fleurs", f"data/{cfg}/test.tsv", repo_type="dataset")
        tar_p = hf_hub_download("google/fleurs", f"data/{cfg}/audio/test.tar.gz", repo_type="dataset")
        f2t: dict[str, str] = {}
        with open(tsv_p, "r", encoding="utf-8") as f:
            for line in f:
                parts = line.rstrip("\n").split("\t")
                if len(parts) >= 3 and parts[1].endswith(".wav") and parts[2].strip():
                    f2t[parts[1]] = parts[2].strip()
        items: list[tuple[str, np.ndarray, str]] = []
        with tarfile.open(tar_p, "r:gz") as tf:
            members = sorted(
                [m for m in tf.getmembers() if m.isfile() and os.path.basename(m.name) in f2t],
                key=lambda m: m.name,
            )
            prefix = members[: int(max_per_lang * 1.4) + 16]
            rank = {m.name: i for i, m in enumerate(prefix)}
            extracted = []
            for m in sorted(prefix, key=lambda x: x.offset):
                ef = tf.extractfile(m)
                if ef is None:
                    continue
                wav = decode_audio_16k(ef.read())
                if wav is not None:
                    bn = os.path.basename(m.name)
                    extracted.append((rank[m.name], (f"{lang}_{bn}", wav, f2t[bn])))
            extracted.sort(key=lambda z: z[0])
            items = [u for _, u in extracted[:max_per_lang]]
        data[lang] = items
        print(f"  [FLEURS] {lang}/test: {len(items)} utts", flush=True)
    return data


def make_silence_probe() -> list[tuple[str, np.ndarray]]:
    rng = np.random.default_rng(42)
    specs = [
        ("SIL_6S_ZERO", 6.0, None),
        ("SIL_6S_M55DB", 6.0, -55.0),
        ("SIL_6S_M45DB", 6.0, -45.0),
        ("SIL_2S_M55DB", 2.0, -55.0),
        ("SIL_10S_M55DB", 10.0, -55.0),
    ]
    out = []
    for uid, dur, db in specs:
        n = int(SR * dur)
        if db is None:
            w = np.zeros(n, dtype=np.float32)
        else:
            w = np.clip(rng.standard_normal(n) * (10.0 ** (db / 20.0)), -1.0, 1.0).astype(np.float32)
        out.append((uid, w))
    return out


def build_parakeet_recognizer(model_dir: pathlib.Path, encoder_path: pathlib.Path | None = None, num_threads: int = 4):
    enc = str(encoder_path or (model_dir / "encoder.int8.onnx"))
    return sherpa_onnx.OfflineRecognizer.from_transducer(
        encoder=enc,
        decoder=str(model_dir / "decoder.int8.onnx"),
        joiner=str(model_dir / "joiner.int8.onnx"),
        tokens=str(model_dir / "tokens.txt"),
        model_type="nemo_transducer",
        num_threads=num_threads,
        decoding_method="greedy_search",
        debug=False,
    )


def decode_batch(reco: sherpa_onnx.OfflineRecognizer, wavs: list[np.ndarray]) -> tuple[list[str], float]:
    t0 = time.perf_counter()
    hyps: list[str] = []
    tot_audio = sum(len(w) / float(SR) for w in wavs)
    for b0 in range(0, len(wavs), 8):
        streams = []
        for w in wavs[b0 : b0 + 8]:
            s = reco.create_stream()
            s.accept_waveform(SR, w)
            streams.append(s)
        reco.decode_streams(streams)
        hyps.extend(s.result.text.strip() for s in streams)
    rtf = (time.perf_counter() - t0) / max(1e-6, tot_audio)
    return hyps, round(rtf, 4)


def verify_nemo_encoder_reexport(
    shipped_dir: pathlib.Path,
    out_dir: pathlib.Path,
    sample_wavs: list[tuple[str, np.ndarray, str]],
) -> dict[str, Any]:
    """Verify loading `nvidia/parakeet-tdt-0.6b-v3` in NeMo and re-exporting `encoder.int8.onnx`."""
    import torch
    import torch.nn as nn
    import nemo.collections.asr as nemo_asr  # type: ignore

    print("\n=== Verifying NeMo `nvidia/parakeet-tdt-0.6b-v3` load & encoder.onnx parity ===", flush=True)
    t0 = time.perf_counter()
    asr_model = nemo_asr.models.ASRModel.from_pretrained("nvidia/parakeet-tdt-0.6b-v3", map_location="cpu")
    asr_model.eval()

    class EncoderExportWrapper(nn.Module):
        def __init__(self, enc: nn.Module):
            super().__init__()
            self.enc = enc

        def forward(self, audio_signal: torch.Tensor, length: torch.Tensor):
            return self.enc(audio_signal=audio_signal, length=length)

    wrapper = EncoderExportWrapper(asr_model.encoder).eval()
    export_dir = out_dir / "nemo_reexport_check"
    export_dir.mkdir(parents=True, exist_ok=True)
    fp32_dir = export_dir / "_fp32_tmp"
    shutil.rmtree(fp32_dir, ignore_errors=True)
    fp32_dir.mkdir(parents=True, exist_ok=True)
    fp32_onnx = fp32_dir / "encoder.onnx"
    int8_onnx = export_dir / "encoder.int8.onnx"

    dummy_x = torch.randn(1, 128, 300, dtype=torch.float32)
    dummy_l = torch.tensor([300], dtype=torch.int64)
    with torch.no_grad():
        pt_out, pt_len = wrapper(dummy_x, dummy_l)

    torch.onnx.export(
        wrapper,
        (dummy_x, dummy_l),
        str(fp32_onnx),
        opset_version=17,
        dynamo=False,
        input_names=["audio_signal", "length"],
        output_names=["outputs", "encoded_lengths"],
        dynamic_axes={
            "audio_signal": {0: "B", 2: "T"},
            "length": {0: "B"},
            "outputs": {0: "B", 2: "T_out"},
            "encoded_lengths": {0: "B"},
        },
    )

    # 1) PyTorch vs re-exported FP32 ONNX numerical parity (FP32 >2GB uses external data files in fp32_dir)
    sess_fp32 = ort.InferenceSession(str(fp32_onnx), providers=["CPUExecutionProvider"])
    ort_out, ort_len = sess_fp32.run(
        None, {"audio_signal": dummy_x.numpy(), "length": dummy_l.numpy()}
    )
    del sess_fp32
    fp32_max_abs = float(np.max(np.abs(pt_out.numpy() - ort_out)))
    fp32_cos = float(
        np.dot(pt_out.numpy().ravel(), ort_out.ravel())
        / (np.linalg.norm(pt_out.numpy().ravel()) * np.linalg.norm(ort_out.ravel()) + 1e-12)
    )

    # 2) Dynamic QUInt8 quantization (~650 MB < 2 GiB single file) + preserve all 11 sherpa-onnx TDT metadata keys
    quantize_dynamic(
        model_input=str(fp32_onnx),
        model_output=str(int8_onnx),
        op_types_to_quantize=["MatMul"],
        weight_type=QuantType.QUInt8,
        use_external_data_format=False,
    )
    shutil.rmtree(fp32_dir, ignore_errors=True)

    shipped_m = onnx.load(str(shipped_dir / "encoder.int8.onnx"), load_external_data=False)
    int8_m = onnx.load(str(int8_onnx))
    while len(int8_m.metadata_props):
        int8_m.metadata_props.pop()
    for prop in shipped_m.metadata_props:
        if prop.key == "onnx.infer":
            continue
        mp = int8_m.metadata_props.add()
        mp.key = prop.key
        mp.value = prop.value
    onnx.save(int8_m, str(int8_onnx))

    sess_int8_new = ort.InferenceSession(str(int8_onnx), providers=["CPUExecutionProvider"])
    sess_int8_ship = ort.InferenceSession(str(shipped_dir / "encoder.int8.onnx"), providers=["CPUExecutionProvider"])
    o_new, _ = sess_int8_new.run(None, {"audio_signal": dummy_x.numpy(), "length": dummy_l.numpy()})
    o_ship, _ = sess_int8_ship.run(None, {"audio_signal": dummy_x.numpy(), "length": dummy_l.numpy()})
    int8_cos = float(
        np.dot(o_new.ravel(), o_ship.ravel())
        / (np.linalg.norm(o_new.ravel()) * np.linalg.norm(o_ship.ravel()) + 1e-12)
    )

    # 3) End-to-end sherpa-onnx decode parity with frozen shipped decoder + joiner
    reco_ship = build_parakeet_recognizer(shipped_dir)
    reco_reexp = build_parakeet_recognizer(shipped_dir, encoder_path=int8_onnx)
    wavs = [aug.scale_to_dbfs(w, -15.0, use_active=True) for _, w, _ in sample_wavs]
    refs = [t for _, _, t in sample_wavs]
    h_ship, _ = decode_batch(reco_ship, wavs)
    h_reexp, _ = decode_batch(reco_reexp, wavs)
    wer_ship = corpus_wer(refs, h_ship)["werPct"]
    wer_reexp = corpus_wer(refs, h_reexp)["werPct"]
    exact_matches = sum(1 for a, b in zip(h_ship, h_reexp) if a == b)

    res = {
        "nemo_fp32_vs_onnx_max_abs_diff": round(fp32_max_abs, 6),
        "nemo_fp32_vs_onnx_cosine": round(fp32_cos, 6),
        "reexported_int8_vs_shipped_int8_cosine": round(int8_cos, 6),
        "sherpa_e2e_shipped_wer_pct": wer_ship,
        "sherpa_e2e_reexported_wer_pct": wer_reexp,
        "sherpa_e2e_exact_match": f"{exact_matches}/{len(sample_wavs)}",
        "reexported_int8_bytes": int8_onnx.stat().st_size,
        "reexported_int8_sha256": hashlib.sha256(int8_onnx.read_bytes()).hexdigest(),
        "parity_pass": (fp32_cos > 0.9999 and int8_cos > 0.99 and abs(wer_reexp - wer_ship) <= 1.0),
        "wall_sec": round(time.perf_counter() - t0, 1),
    }
    print("[PARITY]", json.dumps(res, indent=2), flush=True)
    return res


def parse_args() -> argparse.Namespace:
    ap = argparse.ArgumentParser(description="BEL-461 Parakeet TDT 0.6B v3 Low-Volume Probe + NeMo Parity")
    ap.add_argument("--smoke", action="store_true", help="Fast smoke run (10 utts/lang)")
    ap.add_argument("--max-per-lang", type=int, default=100)
    ap.add_argument("--model-dir", default=os.environ.get("BEL461_PARAKEET_DIR", ""))
    ap.add_argument("--out-dir", default=os.environ.get("BEL461_PARAKEET_PROBE_OUT", "/content/bel461_parakeet_probe"))
    ap.add_argument("--threads", type=int, default=4)
    ap.add_argument("--skip-nemo-parity", action="store_true", help="Skip NeMo checkpoint load & encoder re-export check")
    ap.add_argument("--only-nemo-parity", action="store_true", help="Run only NeMo load & encoder.int8.onnx parity check")
    return ap.parse_args()


def main() -> None:
    args = parse_args()
    if args.smoke:
        args.max_per_lang = 10
    out_dir = pathlib.Path(args.out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    t_all = time.perf_counter()

    if args.model_dir and pathlib.Path(args.model_dir).exists():
        model_dir = pathlib.Path(args.model_dir)
    else:
        print("Downloading sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8 from HF...", flush=True)
        model_dir = pathlib.Path(
            snapshot_download("csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8", repo_type="model")
        )

    print(f"=== Loading FLEURS 7-EU test ({args.max_per_lang} utts/lang) ===", flush=True)
    fleurs = load_fleurs_eu_test(2 if args.only_nemo_parity else args.max_per_lang)
    sil_clips = make_silence_probe()
    report: dict[str, Any] = {
        "schema": "belliedmonkey.bel461-parakeet-probe.v1",
        "model_dir": str(model_dir),
        "max_per_lang": args.max_per_lang,
        "regimes": {},
        "silence_guard": {},
    }

    if not args.only_nemo_parity:
        reco = build_parakeet_recognizer(model_dir, num_threads=args.threads)

        for arm in ("raw", "agc"):
            sil_wavs = [apply_gated_agc(w)[0] if arm == "agc" else w for _, w in sil_clips]
            sil_hyps, _ = decode_batch(reco, sil_wavs)
            passed = sum(1 for h in sil_hyps if not h.strip())
            report["silence_guard"][arm] = {
                "passed": passed,
                "total": len(sil_clips),
                "details": [{"id": uid, "hyp": h} for (uid, _), h in zip(sil_clips, sil_hyps)],
            }
            print(f"  [SIL | {arm}] {passed}/{len(sil_clips)} passed", flush=True)

        for reg in REGIMES:
            report["regimes"][reg] = {}
            for arm in ("raw", "agc"):
                by_lang = {}
                all_refs, all_hyps = [], []
                rtfs = []
                for lang, utts in fleurs.items():
                    wavs = []
                    for idx, (_, w, _) in enumerate(utts):
                        y = make_regime(w, reg, seed=461000 + idx)
                        if arm == "agc":
                            y, _ = apply_gated_agc(y)
                        wavs.append(y)
                    hyps, rtf = decode_batch(reco, wavs)
                    refs = [t for _, _, t in utts]
                    by_lang[lang] = corpus_wer(refs, hyps)
                    all_refs.extend(refs)
                    all_hyps.extend(hyps)
                    rtfs.append(rtf)
                macro = round(float(np.mean([v["werPct"] for v in by_lang.values()])), 2)
                micro = corpus_wer(all_refs, all_hyps)
                report["regimes"][reg][arm] = {
                    "macroWerPct": macro,
                    "microWerPct": micro["werPct"],
                    "emptyCount": micro["emptyCount"],
                    "emptyRatePct": micro["emptyRatePct"],
                    "avgRtf": round(float(np.mean(rtfs)), 4),
                    "byLang": by_lang,
                }
                print(
                    f"  [{reg:16s} | {arm:3s}] macroWER={macro:5.2f}% microWER={micro['werPct']:5.2f}% "
                    f"empty={micro['emptyCount']}/{micro['n']} RTF={np.mean(rtfs):.4f}",
                    flush=True,
                )

        clean_agc = report["regimes"]["clean"]["agc"]["macroWerPct"]
        vol38_agc = report["regimes"]["vol38_quiet"]["agc"]["macroWerPct"]
        noise5_agc = report["regimes"]["noise5db_babble"]["agc"]["macroWerPct"]
        vol38_delta = round(vol38_agc - clean_agc, 2)
        noise5_delta = round(noise5_agc - clean_agc, 2)
        needs_lora = (vol38_delta > 5.0) or (noise5_delta > 5.0)
        report["decision_gate"] = {
            "clean_agc_macro_wer_pct": clean_agc,
            "vol38_agc_macro_wer_pct": vol38_agc,
            "noise5_agc_macro_wer_pct": noise5_agc,
            "vol38_delta_pp": vol38_delta,
            "noise5_delta_pp": noise5_delta,
            "threshold_pp": 5.0,
            "needs_encoder_lora": needs_lora,
        }
        print("\n[DECISION GATE]", json.dumps(report["decision_gate"], indent=2), flush=True)

    if not args.skip_nemo_parity:
        sample_14 = [u for lang in EU_FLEURS_CFG for u in fleurs[lang][:2]]
        report["nemo_parity"] = verify_nemo_encoder_reexport(model_dir, out_dir, sample_14)

    report["totalWallSec"] = round(time.perf_counter() - t_all, 1)
    out_name = "bel461_parakeet_parity.json" if args.only_nemo_parity else "bel461_parakeet_probe.json"
    out_json = out_dir / out_name
    out_json.write_text(json.dumps(report, indent=2, ensure_ascii=False), encoding="utf-8")
    print(f"DONE! Saved {out_json}", flush=True)


if __name__ == "__main__":
    main()
