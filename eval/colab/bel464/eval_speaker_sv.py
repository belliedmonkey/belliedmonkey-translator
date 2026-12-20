#!/usr/bin/env python3
"""BEL-464 Phase 1 Evaluation Suite for Native SherpaOnnxC 1.13.8 Speaker Embeddings.

Subcommands:
  1. prepare-regimes: builds 4 deterministic acoustic regimes (clean, vol58_pip,
     vol38_quiet, noise5db_babble) via `eval/colab/sensevoice_asr/augmentations.py`
     and writes a JSONL manifest for native Swift `bench_speaker_sv extract`.
  2. score: evaluates native SherpaOnnxC-extracted embeddings on all 3 BEL-464 metrics:
     - Metric 1: Verification EER (EN + ZH, 4 regimes, 1.5s & 3.0s, All + Same-Gender)
     - Metric 2: 3s Clean Enrollment Self-Voice Suppression (TAR_self @ FRR_other <= 1.0%)
     - Metric 3: Same-Language 2-3 Speaker Online Clustering (20 EN + 20 ZH convs,
                 online cosine + EMA + hysteresis, Turn Speaker Acc & Over-Splitting Rate)
"""

from __future__ import annotations

import argparse
import hashlib
import json
import pathlib
import sys
import wave
from collections import defaultdict
from typing import Any

import numpy as np
from scipy.optimize import linear_sum_assignment

# Reuse canonical BEL-379 / BEL-413 acoustic degradation regimes
REPO_ROOT = pathlib.Path(__file__).resolve().parents[3]
sys.path.insert(0, str(REPO_ROOT / "eval" / "colab" / "sensevoice_asr"))
from augmentations import make_eval_regime_audio  # noqa: E402

REGIMES = ("clean", "vol58_pip", "vol38_quiet", "noise5db_babble")
WINDOWS = (1.5, 3.0)


def read_wav16k(path: pathlib.Path) -> np.ndarray:
    with wave.open(str(path), "rb") as wf:
        raw = wf.readframes(wf.getnframes())
    return np.frombuffer(raw, dtype="<i2").astype(np.float32) / 32768.0


def write_wav16k(path: pathlib.Path, wav: np.ndarray) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    pcm = np.clip(np.round(wav * 32767.0), -32768, 32767).astype("<i2")
    with wave.open(str(path), "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(16000)
        wf.writeframes(pcm.tobytes())


def trim_leading_trailing_silence(x: np.ndarray, min_sec: float = 3.02) -> np.ndarray:
    frame = 320  # 20ms
    n = len(x) // frame
    if n < 10:
        return x
    blocks = x[: n * frame].reshape(n, frame)
    rms = np.sqrt(np.mean(blocks * blocks, axis=1) + 1e-12)
    peak = float(np.max(rms))
    if peak < 1e-4:
        return x
    thr = max(peak * 0.06, 0.004)
    active = np.where(rms >= thr)[0]
    if len(active) < 10:
        return x
    s = max(0, int(active[0]) - 2) * frame
    e = min(len(x), (int(active[-1]) + 3) * frame)
    trimmed = x[s:e]
    if len(trimmed) < int(min_sec * 16000):
        # Expand symmetrically around active start so duration >= min_sec
        need = int(min_sec * 16000)
        e2 = min(len(x), s + need)
        s2 = max(0, e2 - need)
        trimmed = x[s2:e2]
    return trimmed.astype(np.float32)


def stable_seed(key: str) -> int:
    return int.from_bytes(hashlib.sha256(key.encode("utf-8")).digest()[:4], "little")


def cmd_prepare_regimes(args: argparse.Namespace) -> int:
    work = args.work_dir
    en_meta = json.loads((work / "eval_audio" / "en_meta.json").read_text(encoding="utf-8"))
    zh_meta = json.loads((work / "eval_audio" / "zh_meta.json").read_text(encoding="utf-8"))
    all_meta = en_meta + zh_meta

    regimes_root = work / "eval_audio" / "regimes"
    manifest_lines: list[str] = []
    corpus_out: list[dict[str, Any]] = []

    for rec in all_meta:
        raw_wav = read_wav16k(pathlib.Path(rec["wav_raw"]))
        active = trim_leading_trailing_silence(raw_wav, min_sec=3.02)
        entry = dict(rec)
        entry["active_dur_sec"] = round(len(active) / 16000.0, 3)
        entry["regime_wavs"] = {}

        for regime in REGIMES:
            seed = stable_seed(f"{rec['id']}:{regime}")
            deg = make_eval_regime_audio(active, regime=regime, seed=seed)
            out_wav = regimes_root / regime / f"{rec['id']}.wav"
            write_wav16k(out_wav, deg)
            entry["regime_wavs"][regime] = str(out_wav)
            for win_sec in WINDOWS:
                item_id = f"{rec['id']}|{regime}|{win_sec:.1f}s"
                manifest_lines.append(
                    json.dumps(
                        {
                            "id": item_id,
                            "wav_path": str(out_wav),
                            "start_sec": 0.0,
                            "max_sec": win_sec,
                        },
                        ensure_ascii=False,
                    )
                )
        corpus_out.append(entry)

    (work / "eval_audio" / "corpus_prepared.json").write_text(
        json.dumps(corpus_out, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
    )
    manifest_path = work / "eval_audio" / "extract_manifest.jsonl"
    manifest_path.write_text("\n".join(manifest_lines) + "\n", encoding="utf-8")

    en_spks = len({r["speaker_id"] for r in corpus_out if r["lang"] == "en"})
    zh_spks = len({r["speaker_id"] for r in corpus_out if r["lang"] == "zh"})
    print(
        f"Prepared {len(corpus_out)} utterances (EN={en_spks} spks, ZH={zh_spks} spks) "
        f"x {len(REGIMES)} regimes x {len(WINDOWS)} windows = {len(manifest_lines)} extract jobs -> {manifest_path}"
    )
    return 0


def compute_eer(pos_scores: np.ndarray, neg_scores: np.ndarray) -> tuple[float, float]:
    """Exact ROC EER (%) and threshold via sorted score sweep + linear interpolation."""
    pos = np.asarray(pos_scores, dtype=np.float64)
    neg = np.asarray(neg_scores, dtype=np.float64)
    if len(pos) == 0 or len(neg) == 0:
        return float("nan"), float("nan")

    scores = np.concatenate([pos, neg])
    labels = np.concatenate([np.ones(len(pos), dtype=np.int32), np.zeros(len(neg), dtype=np.int32)])
    # Sort descending by score
    order = np.argsort(-scores, kind="mergesort")
    scores_s = scores[order]
    labels_s = labels[order]

    # Cumulative TP and FP at each unique threshold
    tp = np.cumsum(labels_s)
    fp = np.cumsum(1 - labels_s)
    # Keep last index of each tied score group
    distinct = np.r_[np.where(np.diff(scores_s) != 0)[0], len(scores_s) - 1]
    tp = tp[distinct]
    fp = fp[distinct]
    thr = scores_s[distinct]

    tpr = np.r_[0.0, tp / float(len(pos))]
    fpr = np.r_[0.0, fp / float(len(neg))]
    fnr = 1.0 - tpr
    thr_ext = np.r_[thr[0] + 1e-6, thr]

    diff = fpr - fnr
    idx = int(np.searchsorted(diff, 0.0))
    if idx == 0:
        return float(fpr[0] * 100.0), float(thr_ext[0])
    if idx >= len(diff):
        return float(fnr[-1] * 100.0), float(thr_ext[-1])
    # Linear interpolation between idx-1 (diff < 0) and idx (diff >= 0)
    d0, d1 = diff[idx - 1], diff[idx]
    w = 0.0 if abs(d1 - d0) < 1e-12 else (-d0) / (d1 - d0)
    eer = (fpr[idx - 1] + w * (fpr[idx] - fpr[idx - 1])) * 100.0
    t_eer = thr_ext[idx - 1] + w * (thr_ext[idx] - thr_ext[idx - 1])
    return round(float(eer), 3), round(float(t_eer), 4)


def compute_tar_at_max_frr_other(
    self_scores: np.ndarray,
    other_scores: np.ndarray,
    max_frr_other: float = 0.01,
) -> dict[str, float]:
    """Find lowest threshold tau such that P(other >= tau) <= max_frr_other, return TAR_self & tau."""
    other_sorted = np.sort(np.asarray(other_scores, dtype=np.float64))
    n_other = len(other_sorted)
    max_fp = int(np.floor(max_frr_other * n_other))
    if max_fp == 0:
        tau = float(other_sorted[-1]) + 1e-6
    else:
        # Allowing at most max_fp elements >= tau -> tau just above other_sorted[n_other - max_fp - 1]
        tau = float(other_sorted[n_other - max_fp - 1]) + 1e-6
    actual_frr_other = float(np.mean(other_scores >= tau))
    tar_self = float(np.mean(self_scores >= tau))
    return {
        "tar_self_pct": round(tar_self * 100.0, 2),
        "frr_other_pct": round(actual_frr_other * 100.0, 3),
        "threshold": round(tau, 4),
        "self_mean_cos": round(float(np.mean(self_scores)), 4),
        "other_mean_cos": round(float(np.mean(other_scores)), 4),
    }


def eval_verification_eer(
    corpus: list[dict[str, Any]],
    embs: dict[str, np.ndarray],
    lang: str,
    regime: str,
    win_sec: float,
) -> dict[str, Any]:
    rows = [r for r in corpus if r["lang"] == lang]
    vecs = []
    spks = []
    genders = []
    for r in rows:
        k = f"{r['id']}|{regime}|{win_sec:.1f}s"
        if k in embs:
            vecs.append(embs[k])
            spks.append(r["speaker_id"])
            genders.append(r["gender"])
    mat = np.stack(vecs, axis=0)  # [N, D] unit-normalized
    sim = mat @ mat.T
    n = len(vecs)
    iu, ju = np.triu_indices(n, k=1)
    scores = sim[iu, ju]
    spk_arr = np.array(spks)
    gen_arr = np.array(genders)
    same_spk = spk_arr[iu] == spk_arr[ju]
    same_gen = gen_arr[iu] == gen_arr[ju]

    pos = scores[same_spk]
    neg_all = scores[~same_spk]
    neg_same_gen = scores[(~same_spk) & same_gen]

    eer_all, thr_all = compute_eer(pos, neg_all)
    eer_sg, thr_sg = compute_eer(pos, neg_same_gen)
    return {
        "eer_pct": eer_all,
        "eer_thr": thr_all,
        "eer_same_gender_pct": eer_sg,
        "eer_same_gender_thr": thr_sg,
        "n_pos": int(len(pos)),
        "n_neg": int(len(neg_all)),
        "n_neg_same_gender": int(len(neg_same_gen)),
        "pos_mean_cos": round(float(np.mean(pos)), 4),
        "neg_mean_cos": round(float(np.mean(neg_all)), 4),
    }


def eval_self_suppression(
    corpus: list[dict[str, Any]],
    embs: dict[str, np.ndarray],
    lang: str,
    query_win: float = 3.0,
) -> dict[str, Any]:
    """Enroll each speaker on utterance #0 (clean, 3.0s), test utterances #1..#5 across all 4 regimes."""
    by_spk: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for r in corpus:
        if r["lang"] == lang:
            by_spk[r["speaker_id"]].append(r)
    for sid in by_spk:
        by_spk[sid].sort(key=lambda r: r["id"])

    spks = sorted(by_spk.keys())
    enroll_vecs = {}
    for sid in spks:
        enr_id = by_spk[sid][0]["id"]
        enroll_vecs[sid] = embs[f"{enr_id}|clean|3.0s"]

    per_regime: dict[str, Any] = {}
    raw_scores: dict[str, tuple[np.ndarray, np.ndarray]] = {}
    for regime in REGIMES:
        self_s = []
        other_s = []
        for u in spks:
            eu = enroll_vecs[u]
            for v in spks:
                for utt in by_spk[v][1:]:
                    q = embs[f"{utt['id']}|{regime}|{query_win:.1f}s"]
                    c = float(np.dot(eu, q))
                    if u == v:
                        self_s.append(c)
                    else:
                        other_s.append(c)
        self_arr = np.asarray(self_s, dtype=np.float64)
        other_arr = np.asarray(other_s, dtype=np.float64)
        raw_scores[regime] = (self_arr, other_arr)
        per_regime[regime] = compute_tar_at_max_frr_other(self_arr, other_arr, max_frr_other=0.01)

    # Also test a SINGLE fixed threshold calibrated on clean (or max across clean & vol58 to guarantee <=1% FRR)
    fixed_tau = max(per_regime["clean"]["threshold"], per_regime["vol58_pip"]["threshold"])
    fixed_eval: dict[str, Any] = {"fixed_threshold": round(fixed_tau, 4)}
    for regime in REGIMES:
        sa, oa = raw_scores[regime]
        fixed_eval[regime] = {
            "tar_self_pct": round(float(np.mean(sa >= fixed_tau)) * 100.0, 2),
            "frr_other_pct": round(float(np.mean(oa >= fixed_tau)) * 100.0, 3),
        }
    return {"per_regime": per_regime, "fixed_threshold_eval": fixed_eval}


def build_conversations(corpus: list[dict[str, Any]], lang: str, seed: int = 20260464) -> list[dict[str, Any]]:
    """Deterministically build 20 multi-turn conversations (10 x 2-spk + 10 x 3-spk, heavy same-gender)."""
    rng = np.random.default_rng(seed + (0 if lang == "en" else 1000))
    by_spk: dict[str, list[dict[str, Any]]] = defaultdict(list)
    spk_gender: dict[str, str] = {}
    for r in corpus:
        if r["lang"] == lang:
            by_spk[r["speaker_id"]].append(r)
            spk_gender[r["speaker_id"]] = r["gender"]
    for sid in by_spk:
        by_spk[sid].sort(key=lambda r: r["id"])

    males = sorted(s for s, g in spk_gender.items() if g == "male")
    females = sorted(s for s, g in spk_gender.items() if g == "female")
    all_spks = sorted(by_spk.keys())

    convs: list[dict[str, Any]] = []
    # 10 two-speaker conversations: 4 FF, 3 MM, 3 MF
    two_plans = [("F", "F")] * 4 + [("M", "M")] * 3 + [("M", "F")] * 3
    for idx, (g1, g2) in enumerate(two_plans):
        if g1 == g2:
            pool = females if g1 == "F" else males
            picked = list(rng.choice(pool, size=2, replace=False))
            same_gender = True
        else:
            picked = [str(rng.choice(males)), str(rng.choice(females))]
            same_gender = False
        # 12 turns: 6 utterances per speaker in realistic turn-taking (mostly alternating, ~25% hold)
        utt_queues = {s: list(rng.permutation([u["id"] for u in by_spk[s]])) for s in picked}
        turns = []
        cur = int(rng.integers(0, 2))
        while any(utt_queues.values()):
            s = picked[cur]
            if not utt_queues[s]:
                cur = 1 - cur
                s = picked[cur]
            turns.append({"speaker_id": s, "utt_id": utt_queues[s].pop(0)})
            if float(rng.random()) < 0.78:
                cur = 1 - cur
        convs.append({
            "conv_id": f"{lang}_2spk_{idx:02d}",
            "n_speakers": 2,
            "same_gender": same_gender,
            "speakers": picked,
            "turns": turns,
        })

    # 10 three-speaker conversations: 3 FFF, 3 MMM, 4 mixed (2 same-gender + 1 other)
    three_plans = [("F", "F", "F")] * 3 + [("M", "M", "M")] * 3 + [("F", "F", "M")] * 2 + [("M", "M", "F")] * 2
    for idx, plan in enumerate(three_plans):
        if plan == ("F", "F", "F"):
            picked = list(rng.choice(females, size=3, replace=False))
            same_gender = True
        elif plan == ("M", "M", "M"):
            picked = list(rng.choice(males, size=3, replace=False))
            same_gender = True
        elif plan == ("F", "F", "M"):
            picked = list(rng.choice(females, size=2, replace=False)) + [str(rng.choice(males))]
            same_gender = False
        else:
            picked = list(rng.choice(males, size=2, replace=False)) + [str(rng.choice(females))]
            same_gender = False
        # 15 turns: 5 utterances per speaker
        utt_queues = {s: list(rng.permutation([u["id"] for u in by_spk[s]]))[:5] for s in picked}
        turns = []
        cur = int(rng.integers(0, 3))
        while any(utt_queues.values()):
            if not utt_queues[picked[cur]]:
                avail = [i for i, s in enumerate(picked) if utt_queues[s]]
                cur = int(rng.choice(avail))
            s = picked[cur]
            turns.append({"speaker_id": s, "utt_id": utt_queues[s].pop(0)})
            avail = [i for i, sp in enumerate(picked) if utt_queues[sp]]
            if not avail:
                break
            if float(rng.random()) < 0.80 and len(avail) > 1:
                others = [i for i in avail if i != cur]
                cur = int(rng.choice(others))
            elif cur not in avail:
                cur = int(rng.choice(avail))
        convs.append({
            "conv_id": f"{lang}_3spk_{idx:02d}",
            "n_speakers": 3,
            "same_gender": same_gender,
            "speakers": picked,
            "turns": turns,
        })

    return convs


def run_online_clustering_conv(
    turn_embs: list[np.ndarray],
    true_spks: list[str],
    tau_join: float,
    delta_hyst: float = 0.03,
    ema_alpha: float = 0.25,
) -> dict[str, Any]:
    """Online cosine clustering with EMA centroid update and hysteresis."""
    centroids: list[np.ndarray] = []
    counts: list[int] = []
    pred_clusters: list[int] = []
    last_cluster: int | None = None

    for e in turn_embs:
        if not centroids:
            centroids.append(e.copy())
            counts.append(1)
            pred_clusters.append(0)
            last_cluster = 0
            continue

        raw_scores = [float(np.dot(e, c)) for c in centroids]
        eff_scores = list(raw_scores)
        if last_cluster is not None:
            eff_scores[last_cluster] += delta_hyst

        best_k = int(np.argmax(eff_scores))
        if eff_scores[best_k] >= tau_join:
            pred_clusters.append(best_k)
            # Adaptive EMA centroid update (only when raw similarity is reasonably confident)
            if raw_scores[best_k] >= tau_join - 0.02:
                alpha = min(ema_alpha, 1.0 / float(counts[best_k] + 1))
                updated = (1.0 - alpha) * centroids[best_k] + alpha * e
                centroids[best_k] = updated / (np.linalg.norm(updated) + 1e-12)
                counts[best_k] += 1
            last_cluster = best_k
        else:
            new_k = len(centroids)
            centroids.append(e.copy())
            counts.append(1)
            pred_clusters.append(new_k)
            last_cluster = new_k

    # Optimal 1-to-1 assignment (Hungarian) between true speakers and predicted clusters
    uniq_true = sorted(set(true_spks))
    uniq_pred = sorted(set(pred_clusters))
    t_idx = {s: i for i, s in enumerate(uniq_true)}
    p_idx = {c: j for j, c in enumerate(uniq_pred)}
    cm = np.zeros((len(uniq_true), len(uniq_pred)), dtype=np.int64)
    for ts, pc in zip(true_spks, pred_clusters):
        cm[t_idx[ts], p_idx[pc]] += 1
    row_ind, col_ind = linear_sum_assignment(-cm)
    correct = int(cm[row_ind, col_ind].sum())
    n_true = len(uniq_true)
    n_pred = len(uniq_pred)
    return {
        "correct": correct,
        "total": len(true_spks),
        "turn_acc": correct / float(len(true_spks)),
        "n_true": n_true,
        "n_pred": n_pred,
        "over_split": n_pred > n_true,
        "under_merge": n_pred < n_true,
    }


def eval_online_clustering(
    corpus: list[dict[str, Any]],
    embs: dict[str, np.ndarray],
    lang: str,
    win_sec: float = 3.0,
) -> dict[str, Any]:
    convs = build_conversations(corpus, lang=lang)

    # Calibrate single tau_join on CLEAN only (then freeze across all 4 regimes!)
    cand_taus = [0.30, 0.35, 0.40, 0.45, 0.50, 0.55, 0.60]
    best_tau = 0.45
    best_obj = -1e9
    for tau in cand_taus:
        accs = []
        os_rates = []
        for conv in convs:
            t_embs = [embs[f"{t['utt_id']}|clean|{win_sec:.1f}s"] for t in conv["turns"]]
            t_spks = [t["speaker_id"] for t in conv["turns"]]
            r = run_online_clustering_conv(t_embs, t_spks, tau_join=tau)
            accs.append(r["turn_acc"])
            os_rates.append(1.0 if r["over_split"] else 0.0)
        obj = float(np.mean(accs)) - 0.15 * float(np.mean(os_rates))
        if obj > best_obj:
            best_obj = obj
            best_tau = tau

    per_regime: dict[str, Any] = {}
    for regime in REGIMES:
        res_all = []
        res_sg = []
        for conv in convs:
            t_embs = [embs[f"{t['utt_id']}|{regime}|{win_sec:.1f}s"] for t in conv["turns"]]
            t_spks = [t["speaker_id"] for t in conv["turns"]]
            r = run_online_clustering_conv(t_embs, t_spks, tau_join=best_tau)
            res_all.append(r)
            if conv["same_gender"]:
                res_sg.append(r)
        per_regime[regime] = {
            "turn_acc_pct": round(float(np.mean([r["turn_acc"] for r in res_all])) * 100.0, 2),
            "turn_acc_same_gender_pct": round(float(np.mean([r["turn_acc"] for r in res_sg])) * 100.0, 2),
            "over_split_rate_pct": round(float(np.mean([r["over_split"] for r in res_all])) * 100.0, 1),
            "under_merge_rate_pct": round(float(np.mean([r["under_merge"] for r in res_all])) * 100.0, 1),
            "mean_pred_clusters": round(float(np.mean([r["n_pred"] for r in res_all])), 2),
            "mean_true_speakers": round(float(np.mean([r["n_true"] for r in res_all])), 2),
        }

    return {"calibrated_tau_join": best_tau, "n_convs": len(convs), "per_regime": per_regime}


def load_embeddings_jsonl(path: pathlib.Path) -> dict[str, np.ndarray]:
    out: dict[str, np.ndarray] = {}
    with path.open("r", encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if not line:
                continue
            obj = json.loads(line)
            v = np.asarray(obj["embedding"], dtype=np.float64)
            v /= np.linalg.norm(v) + 1e-12
            out[obj["id"]] = v
    return out


def cmd_score(args: argparse.Namespace) -> int:
    work = args.work_dir
    corpus = json.loads((work / "eval_audio" / "corpus_prepared.json").read_text(encoding="utf-8"))
    emb_dir = work / "embeddings"
    models = sorted(emb_dir.glob("*.jsonl"))
    if not models:
        print(f"No embedding JSONL files found in {emb_dir}", file=sys.stderr)
        return 1

    full_report: dict[str, Any] = {
        "corpus_summary": {
            "en_speakers": len({r["speaker_id"] for r in corpus if r["lang"] == "en"}),
            "en_utterances": sum(1 for r in corpus if r["lang"] == "en"),
            "zh_speakers": len({r["speaker_id"] for r in corpus if r["lang"] == "zh"}),
            "zh_utterances": sum(1 for r in corpus if r["lang"] == "zh"),
            "regimes": list(REGIMES),
            "windows_sec": list(WINDOWS),
        },
        "models": {},
    }

    for emb_path in models:
        tag = emb_path.stem
        embs = load_embeddings_jsonl(emb_path)
        m_res: dict[str, Any] = {"n_embeddings": len(embs), "eer": {}, "self_suppression": {}, "online_clustering": {}}
        for lang in ("en", "zh"):
            m_res["eer"][lang] = {}
            for win_sec in WINDOWS:
                wkey = f"{win_sec:.1f}s"
                m_res["eer"][lang][wkey] = {
                    reg: eval_verification_eer(corpus, embs, lang, reg, win_sec) for reg in REGIMES
                }
            m_res["self_suppression"][lang] = {
                "3.0s": eval_self_suppression(corpus, embs, lang, query_win=3.0),
                "1.5s": eval_self_suppression(corpus, embs, lang, query_win=1.5),
            }
            m_res["online_clustering"][lang] = {
                "3.0s": eval_online_clustering(corpus, embs, lang, win_sec=3.0),
                "1.5s": eval_online_clustering(corpus, embs, lang, win_sec=1.5),
            }
        full_report["models"][tag] = m_res

        # Compact stdout summary per model
        print(f"\n==================== {tag} ====================")
        for lang in ("en", "zh"):
            e30 = m_res["eer"][lang]["3.0s"]
            e15 = m_res["eer"][lang]["1.5s"]
            ss30 = m_res["self_suppression"][lang]["3.0s"]["per_regime"]
            ss15 = m_res["self_suppression"][lang]["1.5s"]["per_regime"]
            cl30 = m_res["online_clustering"][lang]["3.0s"]
            print(f"[{lang.upper()}] EER 3.0s (clean/vol58/vol38/n5db): " +
                  " / ".join(f"{e30[r]['eer_pct']:.2f}%" for r in REGIMES))
            print(f"[{lang.upper()}] EER 1.5s (clean/vol58/vol38/n5db): " +
                  " / ".join(f"{e15[r]['eer_pct']:.2f}%" for r in REGIMES))
            print(f"[{lang.upper()}] 3s Self-Suppress TAR@1%FRR (3.0s q): " +
                  " / ".join(f"{ss30[r]['tar_self_pct']:.1f}%(τ={ss30[r]['threshold']:.2f})" for r in REGIMES))
            print(f"[{lang.upper()}] 3s Self-Suppress TAR@1%FRR (1.5s q): " +
                  " / ".join(f"{ss15[r]['tar_self_pct']:.1f}%(τ={ss15[r]['threshold']:.2f})" for r in REGIMES))
            print(f"[{lang.upper()}] Online Clust 3.0s (τ={cl30['calibrated_tau_join']:.2f}) TurnAcc / OverSplit: " +
                  " / ".join(f"{cl30['per_regime'][r]['turn_acc_pct']:.1f}%({cl30['per_regime'][r]['over_split_rate_pct']:.0f}%)" for r in REGIMES))

    out_path = args.report_out or (work / "eval_full_report.json")
    out_path.write_text(json.dumps(full_report, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(f"\nFull JSON report written to {out_path}")
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description="BEL-464 Speaker SV Evaluation Suite")
    sub = parser.add_subparsers(dest="cmd", required=True)
    p1 = sub.add_parser("prepare-regimes")
    p1.add_argument("--work-dir", type=pathlib.Path, required=True)
    p2 = sub.add_parser("score")
    p2.add_argument("--work-dir", type=pathlib.Path, required=True)
    p2.add_argument("--report-out", type=pathlib.Path, default=None)
    args = parser.parse_args()
    if args.cmd == "prepare-regimes":
        return cmd_prepare_regimes(args)
    return cmd_score(args)


if __name__ == "__main__":
    raise SystemExit(main())
