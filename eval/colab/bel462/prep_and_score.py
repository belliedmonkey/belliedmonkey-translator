#!/usr/bin/env python3
"""BEL-462 Phase 1 helper:
  1. `prep`        — Build deterministic augmented 16kHz eval audio across 7 acoustic regimes
                     for SenseVoice v4 (conv12), ECAPA 12-Lang (42 clips >=1.0s across 12 langs),
                     and Smart Turn BM12 (42 complete + 42 mid-cut = 84 turns across 12 langs).
  2. `make-c32`    — Build a minimal valid streaming GTCRN-2x (C=32) ONNX model with SherpaOnnx
                     metadata to verify empirically whether SherpaOnnxC 1.13.8 supports C=32.
  3. `score`       — Aggregate `eval_results.json` from `bench_se_pipeline --eval-all` using
                     `eval/colab/sensevoice_asr/metrics.py` (BM-Bench M3 MER/CER/WER) and print
                     structured summary tables + save `summary.json`.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import os
import pathlib
import sys
import wave
from collections import defaultdict
from typing import Any

import numpy as np

WORKTREE = pathlib.Path(__file__).resolve().parents[3]
sys.path.insert(0, str(WORKTREE / "eval/colab/sensevoice_asr"))
import augmentations as aug  # noqa: E402
import metrics as asr_metrics  # noqa: E402

MAIN_LOCAL = pathlib.Path(
    os.environ.get(
        "BM_MAIN_LOCAL",
        str(
            WORKTREE.parents[2] / ".local"
            if WORKTREE.parent.name == "worktrees" and (WORKTREE.parents[2] / ".local").exists()
            else WORKTREE / ".local"
        ),
    )
)
WORK_DIR = WORKTREE / ".local/w3t2-work"
SR = 16000
PREFIX_SAMPLES = 8000   # 0.50 s ambient warmup before speech onset
TRAIL_SAMPLES = 1600    # 0.10 s trailing margin

REGIMES = [
    "clean",
    "vol58_pip",
    "vol38_quiet",
    "vol28_ultraquiet",
    "babble_10db",
    "babble_5db",
    "pink_5db",
]


def load_wav_16k(path: pathlib.Path) -> np.ndarray:
    with wave.open(str(path), "rb") as w:
        sr = w.getframerate()
        ch = w.getnchannels()
        n = w.getnframes()
        raw = np.frombuffer(w.readframes(n), dtype=np.int16).astype(np.float32) / 32768.0
    if ch > 1:
        raw = raw.reshape(-1, ch).mean(axis=1)
    if sr == SR:
        return raw.astype(np.float32)
    # Anti-aliased FFT resampling from sr -> 16000 Hz
    n_out = int(round(len(raw) * SR / sr))
    spec = np.fft.rfft(raw.astype(np.float64))
    out_bins = n_out // 2 + 1
    out_spec = np.zeros(out_bins, dtype=np.complex128)
    k = min(len(spec), out_bins)
    out_spec[:k] = spec[:k]
    y = np.fft.irfft(out_spec, n=n_out) * (n_out / float(len(raw)))
    return np.clip(y, -1.0, 1.0).astype(np.float32)


def save_wav_16k(path: pathlib.Path, x: np.ndarray) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    pcm = np.clip(np.round(x * 32767.0), -32768, 32767).astype(np.int16)
    with wave.open(str(path), "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(SR)
        w.writeframes(pcm.tobytes())


def trim_trailing_silence(x: np.ndarray, pad_samples: int = 320) -> np.ndarray:
    peak = float(np.max(np.abs(x))) if len(x) else 0.0
    if peak < 1e-6:
        return x
    thr = max(0.008, peak * 0.05)
    idx = len(x) - 1
    while idx > 0 and abs(float(x[idx])) <= thr:
        idx -= 1
    return x[: min(len(x), max(1600, idx + 1 + pad_samples))]


def find_active_bounds(x: np.ndarray) -> tuple[int, int]:
    """Return (first_active_sample, last_active_sample) on clean speech."""
    frame = 320
    n = len(x) // frame
    if n < 2:
        return 0, len(x)
    blocks = x[: n * frame].reshape(n, frame)
    pows = np.mean(blocks.astype(np.float64) ** 2, axis=1)
    thr = max(float(np.max(pows)) * 0.02, 1e-8)
    act = np.where(pows >= thr)[0]
    if len(act) == 0:
        return 0, len(x)
    return int(act[0] * frame), int(min(len(x), (act[-1] + 1) * frame))


def find_best_1s_window(x: np.ndarray) -> int:
    """Choose the highest-energy 1.0s (16000-sample) window on clean speech."""
    win = SR
    if len(x) <= win:
        return 0
    step = 1600  # 100 ms stride
    best_pos = 0
    best_e = -1.0
    for s in range(0, len(x) - win + 1, step):
        e = float(np.mean(x[s : s + win].astype(np.float64) ** 2))
        if e > best_e:
            best_e = e
            best_pos = s
    return best_pos


def make_regime_audio(x: np.ndarray, regime: str, seed: int) -> np.ndarray:
    """Apply deterministic BEL-379/BEL-413/BEL-415 acoustic regime (length-preserving)."""
    if regime in ("clean", "vol58_pip", "vol38_quiet"):
        return aug.make_eval_regime_audio(x, regime, seed)
    if regime == "babble_5db":
        return aug.make_eval_regime_audio(x, "noise5db_babble", seed)
    rng = np.random.default_rng(seed)
    if regime == "vol28_ultraquiet":
        y = aug.apply_room_reverb(x, rng, rt60=0.50)
        y = aug.apply_speaker_bandpass(y, 260.0, 5600.0)
        y = aug.mix_snr(y, aug.synth_noise(len(y), rng, "hvac"), 8.0)
        return aug.scale_to_dbfs(y, -44.0, use_active=True)
    if regime == "babble_10db":
        y = aug.apply_room_reverb(x, rng, rt60=0.30)
        y = aug.mix_snr(y, aug.synth_noise(len(y), rng, "babble"), 10.0)
        return aug.scale_to_dbfs(y, -20.0, use_active=True)
    if regime == "pink_5db":
        y = aug.mix_snr(x, aug.synth_noise(len(x), rng, "pink"), 5.0)
        return aug.scale_to_dbfs(y, -20.0, use_active=True)
    raise ValueError(f"Unknown regime: {regime}")


def collect_base_clips() -> list[dict[str, Any]]:
    clips: list[dict[str, Any]] = []

    # 1. conv12 (6 ZH + 6 EN) — SenseVoice v4 primary + ECAPA + Smart Turn
    conv_dir = MAIN_LOCAL / "bel450-packb-work/conv12"
    refs = (conv_dir / "ref.txt").read_text(encoding="utf-8").strip().splitlines()
    for i in range(1, 13):
        lang = "zh" if (i % 2 == 1) else "en"
        wav_path = conv_dir / f"s{i}.wav"
        clips.append({
            "id": f"conv12_s{i}",
            "lang": lang,
            "wav": wav_path,
            "ref": refs[i - 1].strip(),
            "in_conv12": True,
        })

    # 2. jako_probe (4 JA + 4 KO)
    for line in (MAIN_LOCAL / "bel450-packb-work/jako_probe/list.tsv").read_text().strip().splitlines():
        cid, lang, path_s = line.split("\t")
        clips.append({"id": cid, "lang": lang, "wav": pathlib.Path(path_s), "ref": None, "in_conv12": False})

    # 3. thar_probe (6 TH + 6 AR)
    for line in (MAIN_LOCAL / "bel450-packb-work/thar_probe/list.tsv").read_text().strip().splitlines():
        cid, lang, path_s = line.split("\t")
        clips.append({"id": cid, "lang": lang, "wav": pathlib.Path(path_s), "ref": None, "in_conv12": False})

    # 4. eu_probe (2 FR, 2 DE, 2 ES, 2 IT, 2 RU, 2 PT)
    eu_list = json.loads((MAIN_LOCAL / "bel452-bench/eu_probe/manifest.json").read_text(encoding="utf-8"))
    for row in eu_list:
        clips.append({
            "id": row["id"],
            "lang": row["lang"],
            "wav": pathlib.Path(row["wav"]),
            "ref": row.get("ref"),
            "in_conv12": False,
        })

    return clips


def cmd_prep(_args: argparse.Namespace) -> None:
    audio_root = WORK_DIR / "eval_audio"
    audio_root.mkdir(parents=True, exist_ok=True)
    clips = collect_base_clips()

    items: list[dict[str, Any]] = []
    for clip in clips:
        raw_clean = load_wav_16k(clip["wav"])
        # For non-conv12 clips (Smart Turn / ECAPA), trim excessive trailing silence to uphold tail=0ms
        clean_utt = raw_clean if clip["in_conv12"] else trim_trailing_silence(raw_clean, pad_samples=320)
        # For conv12 Smart Turn we also trim trailing silence if >1.2s; actually conv12 is already tight
        utt_len = len(clean_utt)
        in_ecapa = utt_len >= SR  # >= 1.0s (excludes 0.48s s5 & 0.56s s6; keeps 42 clips across all 12 langs!)
        in_smart_turn = utt_len >= int(1.5 * SR)  # >= 1.5s so 55% mid-cut is meaningful speech

        a0, a1 = find_active_bounds(clean_utt)
        win1s_start = find_best_1s_window(clean_utt)
        mid_cut_samples = int(a0 + 0.55 * max(SR // 2, a1 - a0)) if in_smart_turn else 0
        mid_cut_samples = min(utt_len - 1600, max(int(0.6 * SR), mid_cut_samples)) if in_smart_turn else 0

        # Pad with 0.5s leading silence + 0.1s trailing silence BEFORE applying noise so the
        # online denoiser warms up on realistic room noise prior to speech onset.
        padded_clean = np.concatenate([
            np.zeros(PREFIX_SAMPLES, dtype=np.float32),
            clean_utt,
            np.zeros(TRAIL_SAMPLES, dtype=np.float32),
        ])

        for regime in REGIMES:
            h = int(hashlib.sha256(f"{clip['id']}:{regime}".encode()).hexdigest()[:8], 16)
            deg = make_regime_audio(padded_clean, regime, seed=h)
            out_wav = audio_root / regime / f"{clip['id']}.wav"
            save_wav_16k(out_wav, deg)
            items.append({
                "id": clip["id"],
                "lang": clip["lang"],
                "regime": regime,
                "wav": str(out_wav),
                "prefix_samples": PREFIX_SAMPLES,
                "utt_samples": utt_len,
                "win1s_start": win1s_start,
                "mid_cut_samples": mid_cut_samples,
                "ref": clip["ref"],
                "in_conv12": clip["in_conv12"],
                "in_ecapa": in_ecapa,
                "in_smart_turn": in_smart_turn,
            })

    bundle = {
        "gtcrn_model": str(WORK_DIR / "models/gtcrn_simple.onnx"),
        "dpdfnet_model": str(WORK_DIR / "models/dpdfnet_baseline.onnx"),
        "silero_vad_model": str(MAIN_LOCAL / "bel415-vad-turn-work/models/silero_vad_v5.onnx"),
        "vad_manifest": str(MAIN_LOCAL / "bel415-vad-turn-work/vad_bench_wavs/manifest.json"),
        "sensevoice_dir": str(MAIN_LOCAL / "bel413-sensevoice-work/v4"),
        "ecapa_model": str(MAIN_LOCAL / "bel454-ecapa-onnx/ecapa_12lang_v3.int8_quint8.onnx"),
        "smart_turn_model": str(MAIN_LOCAL / "bel415-vad-turn-work/release_smart_turn_v1/smart-turn-v3.2-bm12.int8.onnx"),
        "items": items,
    }
    bundle_path = WORK_DIR / "eval_bundle.json"
    bundle_path.write_text(json.dumps(bundle, indent=2, ensure_ascii=False), encoding="utf-8")

    n_conv = sum(1 for x in items if x["regime"] == "clean" and x["in_conv12"])
    n_ecapa = sum(1 for x in items if x["regime"] == "clean" and x["in_ecapa"])
    n_st = sum(1 for x in items if x["regime"] == "clean" and x["in_smart_turn"])
    langs = sorted({x["lang"] for x in items if x["in_ecapa"]})
    print(f"Prepared {len(items)} audio items ({len(REGIMES)} regimes) -> {bundle_path}")
    print(f"  conv12={n_conv}, ecapa={n_ecapa} ({len(langs)} langs: {','.join(langs)}), smart_turn={n_st} pairs ({n_st*2} turns)")


def cmd_make_c32(args: argparse.Namespace) -> None:
    """Create a valid C=32 streaming GTCRN-2x ONNX probe model to test SherpaOnnxC 1.13.8 compatibility."""
    import onnx
    from onnx import TensorProto, helper

    out_path = pathlib.Path(args.out)
    out_path.parent.mkdir(parents=True, exist_ok=True)

    # Exact GTCRN I/O names, but with C=32 cache shapes:
    #   conv_cache:  [2, 1, 32, 16, 33]
    #   tra_cache:   [2, 3, 1, 1, 32]
    #   inter_cache: [2, 1, 33, 32]
    mix = helper.make_tensor_value_info("mix", TensorProto.FLOAT, [1, 257, 1, 2])
    c_in = helper.make_tensor_value_info("conv_cache", TensorProto.FLOAT, [2, 1, 32, 16, 33])
    t_in = helper.make_tensor_value_info("tra_cache", TensorProto.FLOAT, [2, 3, 1, 1, 32])
    i_in = helper.make_tensor_value_info("inter_cache", TensorProto.FLOAT, [2, 1, 33, 32])

    enh = helper.make_tensor_value_info("enh", TensorProto.FLOAT, [1, 257, 1, 2])
    c_out = helper.make_tensor_value_info("conv_cache_out", TensorProto.FLOAT, [2, 1, 32, 16, 33])
    t_out = helper.make_tensor_value_info("tra_cache_out", TensorProto.FLOAT, [2, 3, 1, 1, 32])
    i_out = helper.make_tensor_value_info("inter_cache_out", TensorProto.FLOAT, [2, 1, 33, 32])

    gain = helper.make_tensor("gain", TensorProto.FLOAT, [1], [0.95])
    decay = helper.make_tensor("decay", TensorProto.FLOAT, [1], [0.5])
    nodes = [
        helper.make_node("Mul", ["mix", "gain"], ["enh"]),
        helper.make_node("Mul", ["conv_cache", "decay"], ["conv_cache_out"]),
        helper.make_node("Mul", ["tra_cache", "decay"], ["tra_cache_out"]),
        helper.make_node("Mul", ["inter_cache", "decay"], ["inter_cache_out"]),
    ]
    graph = helper.make_graph(
        nodes,
        "gtcrn_c32_probe",
        [mix, c_in, t_in, i_in],
        [enh, c_out, t_out, i_out],
        initializer=[gain, decay],
    )
    model = helper.make_model(graph, opset_imports=[helper.make_opsetid("", 17)])
    model.ir_version = 8
    meta = {
        "model_type": "gtcrn",
        "comment": "bel462_gtcrn_c32_probe",
        "version": "1",
        "sample_rate": "16000",
        "conv_cache_shape": "2,1,32,16,33",
        "tra_cache_shape": "2,3,1,1,32",
        "inter_cache_shape": "2,1,33,32",
        "n_fft": "512",
        "hop_length": "256",
        "window_length": "512",
        "window_type": "hann_sqrt",
    }
    for k, v in meta.items():
        p = model.metadata_props.add()
        p.key = k
        p.value = v
    onnx.checker.check_model(model)
    onnx.save(model, str(out_path))
    print(f"Saved valid C=32 GTCRN probe model -> {out_path}")


def cmd_score(args: argparse.Namespace) -> None:
    raw = json.loads(pathlib.Path(args.results).read_text(encoding="utf-8"))
    frontends = ["raw", "gtcrn_1.00", "gtcrn_0.75", "gtcrn_0.55", "dpdfnet_1.00", "dpdfnet_0.75"]

    summary: dict[str, Any] = {
        "sherpa_version": raw.get("sherpa_version"),
        "alignment": raw.get("alignment"),
        "vad_thr0.5": {},
        "vad_thr0.3": {},
        "sensevoice_v4_mer": {},
        "ecapa_12lang_lid": {},
        "smart_turn_bm12": {},
    }

    # 1. VAD summary
    for key_in, key_out in [("vad_silero_v5_thr0.5", "vad_thr0.5"), ("vad_silero_v5_thr0.3", "vad_thr0.3")]:
        vdata = raw[key_in]
        pos_tracks = [
            "clean", "pink_20db", "pink_10db", "pink_5db",
            "babble_20db", "babble_10db", "babble_5db",
            "vol58_sim", "vol38_sim", "vol28_ultraquiet",
        ]
        neg_tracks = ["neg_room_silence", "neg_pink_noise_30dB", "neg_pink_noise_20dB", "neg_babble_25dB"]
        out_v = {}
        for fe in frontends:
            m = vdata[fe]
            pos_f1 = [m[t]["f1_pct"] for t in pos_tracks]
            neg_far = [m[t]["far_pct"] for t in neg_tracks]
            out_v[fe] = {
                "mean_pos_f1": round(sum(pos_f1) / len(pos_f1), 2),
                "mean_neg_far": round(sum(neg_far) / len(neg_far), 2),
                "tracks": {t: m[t] for t in pos_tracks + neg_tracks},
            }
        summary[key_out] = out_v

    # 2. SenseVoice v4 MER (conv12: overall mixed MER + zh CER + en WER)
    asr_by: dict[tuple[str, str], list[dict[str, Any]]] = defaultdict(list)
    for r in raw["asr_sensevoice_v4"]:
        asr_by[(r["frontend"], r["regime"])].append(r)

    sv_out: dict[str, dict[str, Any]] = {fe: {} for fe in frontends}
    for reg in REGIMES:
        raw_rows = asr_by[("raw", reg)]
        raw_mer = asr_metrics.corpus_error_rate("mixed", [x["ref"] for x in raw_rows], [x["hyp"] for x in raw_rows])
        for fe in frontends:
            rows = asr_by[(fe, reg)]
            mix = asr_metrics.corpus_error_rate("mixed", [x["ref"] for x in rows], [x["hyp"] for x in rows])
            zh_r = [x for x in rows if x["lang"] == "zh"]
            en_r = [x for x in rows if x["lang"] == "en"]
            zh_m = asr_metrics.corpus_error_rate("zh", [x["ref"] for x in zh_r], [x["hyp"] for x in zh_r])
            en_m = asr_metrics.corpus_error_rate("en", [x["ref"] for x in en_r], [x["hyp"] for x in en_r])
            sv_out[fe][reg] = {
                "mer_pct": mix["ratePct"],
                "delta_mer_pp": round(mix["ratePct"] - raw_mer["ratePct"], 2),
                "zh_cer_pct": zh_m["ratePct"],
                "en_wer_pct": en_m["ratePct"],
                "empty_hyps": mix["emptyHyps"],
                "errors": mix["errors"],
                "ref_units": mix["refUnits"],
            }
    summary["sensevoice_v4_mer"] = sv_out

    # 3. ECAPA 12-Lang LID (1.0s short window + full clip)
    ec_by: dict[tuple[str, str], list[dict[str, Any]]] = defaultdict(list)
    for r in raw["lid_ecapa_12lang"]:
        ec_by[(r["frontend"], r["regime"])].append(r)

    ec_out: dict[str, dict[str, Any]] = {fe: {} for fe in frontends}
    for reg in REGIMES:
        raw_rows = ec_by[("raw", reg)]
        raw_acc1s = 100.0 * sum(1 for x in raw_rows if x["ok_1s"]) / max(1, len(raw_rows))
        for fe in frontends:
            rows = ec_by[(fe, reg)]
            n = max(1, len(rows))
            acc1s = 100.0 * sum(1 for x in rows if x["ok_1s"]) / n
            accf = 100.0 * sum(1 for x in rows if x["ok_full"]) / n
            mprob = sum(x["true_prob_1s"] for x in rows) / n
            ec_out[fe][reg] = {
                "n": len(rows),
                "acc_1s_pct": round(acc1s, 2),
                "delta_1s_pp": round(acc1s - raw_acc1s, 2),
                "acc_full_pct": round(accf, 2),
                "mean_true_prob_1s": round(mprob, 4),
            }
    summary["ecapa_12lang_lid"] = ec_out

    # 4. Smart Turn BM12 (accuracy, F1, stability vs clean raw)
    st_by: dict[tuple[str, str], list[dict[str, Any]]] = defaultdict(list)
    for r in raw["turn_smart_turn_bm12"]:
        st_by[(r["frontend"], r["regime"])].append(r)

    clean_raw_ref = {(x["id"], x["kind"]): (x["prob"], x["pred"]) for x in st_by[("raw", "clean")]}
    st_out: dict[str, dict[str, Any]] = {fe: {} for fe in frontends}
    for reg in REGIMES:
        raw_rows = st_by[("raw", reg)]
        raw_acc = 100.0 * sum(1 for x in raw_rows if x["pred"] == x["label"]) / max(1, len(raw_rows))
        for fe in frontends:
            rows = st_by[(fe, reg)]
            n = max(1, len(rows))
            tp = sum(1 for x in rows if x["label"] == 1 and x["pred"] == 1)
            fp = sum(1 for x in rows if x["label"] == 0 and x["pred"] == 1)
            fn = sum(1 for x in rows if x["label"] == 1 and x["pred"] == 0)
            tn = sum(1 for x in rows if x["label"] == 0 and x["pred"] == 0)
            acc = 100.0 * (tp + tn) / n
            prec = tp / max(1, tp + fp)
            rec = tp / max(1, tp + fn)
            f1 = 100.0 * (2 * prec * rec / max(1e-9, prec + rec)) if (tp + fp) and (tp + fn) else 0.0
            comp_rec = 100.0 * tp / max(1, tp + fn)
            incomp_spec = 100.0 * tn / max(1, tn + fp)
            mad = sum(abs(x["prob"] - clean_raw_ref[(x["id"], x["kind"])][0]) for x in rows) / n
            flips = 100.0 * sum(1 for x in rows if x["pred"] != clean_raw_ref[(x["id"], x["kind"])][1]) / n
            st_out[fe][reg] = {
                "n": len(rows),
                "acc_pct": round(acc, 2),
                "delta_acc_pp": round(acc - raw_acc, 2),
                "f1_pct": round(f1, 2),
                "comp_rec_pct": round(comp_rec, 2),
                "incomp_spec_pct": round(incomp_spec, 2),
                "mad_vs_clean_raw": round(mad, 4),
                "flip_vs_clean_raw_pct": round(flips, 2),
            }
    summary["smart_turn_bm12"] = st_out

    out_path = pathlib.Path(args.out)
    out_path.write_text(json.dumps(summary, indent=2, ensure_ascii=False), encoding="utf-8")

    # Pretty console report
    print("\n================ SILERO VAD v5 (thr=0.50, 14 tracks) ================")
    vad_cols = ["clean", "vol58_sim", "vol38_sim", "vol28_ultraquiet", "pink_5db", "babble_10db", "babble_5db"]
    neg_cols = ["neg_room_silence", "neg_pink_noise_30dB", "neg_pink_noise_20dB", "neg_babble_25dB"]
    hdr = f"{'Frontend':14s} | " + " | ".join(f"{c[:9]:>9s}" for c in vad_cols) + " | MeanPosF1 | NegBabFAR | MeanNegFAR"
    print(hdr)
    print("-" * len(hdr))
    for fe in frontends:
        row = summary["vad_thr0.5"][fe]
        vals = " | ".join(f"{row['tracks'][c]['f1_pct']:8.2f}%" for c in vad_cols)
        print(
            f"{fe:14s} | {vals} | {row['mean_pos_f1']:8.2f}% | "
            f"{row['tracks']['neg_babble_25dB']['far_pct']:8.2f}% | {row['mean_neg_far']:9.2f}%"
        )

    print("\n================ SILERO VAD v5 (thr=0.30, 14 tracks) ================")
    print(hdr)
    print("-" * len(hdr))
    for fe in frontends:
        row = summary["vad_thr0.3"][fe]
        vals = " | ".join(f"{row['tracks'][c]['f1_pct']:8.2f}%" for c in vad_cols)
        print(
            f"{fe:14s} | {vals} | {row['mean_pos_f1']:8.2f}% | "
            f"{row['tracks']['neg_babble_25dB']['far_pct']:8.2f}% | {row['mean_neg_far']:9.2f}%"
        )

    print("\n================ SENSEVOICE v4 INT8 MER (conv12, lower=better) ================")
    hdr2 = f"{'Frontend':14s} | " + " | ".join(f"{r[:10]:>15s}" for r in REGIMES)
    print(hdr2)
    print("-" * len(hdr2))
    for fe in frontends:
        vals = " | ".join(
            f"{sv_out[fe][r]['mer_pct']:6.2f}({sv_out[fe][r]['delta_mer_pp']:+6.2f})" for r in REGIMES
        )
        print(f"{fe:14s} | {vals}")

    print("\n================ ECAPA 12-LANG INT8 1.0s SHORT-WIN ACC (42 clips, 12 langs) ================")
    print(hdr2)
    print("-" * len(hdr2))
    for fe in frontends:
        vals = " | ".join(
            f"{ec_out[fe][r]['acc_1s_pct']:6.2f}({ec_out[fe][r]['delta_1s_pp']:+6.2f})" for r in REGIMES
        )
        print(f"{fe:14s} | {vals}")

    print("\n================ SMART TURN BM12 INT8 ACC & MAD-vs-Clean (84 turns, 12 langs) ================")
    print(hdr2)
    print("-" * len(hdr2))
    for fe in frontends:
        vals = " | ".join(
            f"{st_out[fe][r]['acc_pct']:6.2f}({st_out[fe][r]['mad_vs_clean_raw']:.3f})" for r in REGIMES
        )
        print(f"{fe:14s} | {vals}")

    print(f"\nSaved structured summary -> {out_path}")


def main() -> None:
    p = argparse.ArgumentParser()
    sub = p.add_subparsers(dest="cmd", required=True)
    sub.add_parser("prep")
    p_c32 = sub.add_parser("make-c32")
    p_c32.add_argument("--out", required=True)
    p_sc = sub.add_parser("score")
    p_sc.add_argument("--results", required=True)
    p_sc.add_argument("--out", required=True)
    args = p.parse_args()
    if args.cmd == "prep":
        cmd_prep(args)
    elif args.cmd == "make-c32":
        cmd_make_c32(args)
    elif args.cmd == "score":
        cmd_score(args)


if __name__ == "__main__":
    main()
