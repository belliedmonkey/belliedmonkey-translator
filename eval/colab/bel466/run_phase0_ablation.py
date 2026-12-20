#!/usr/bin/env python3
"""Run Phase 0 Kokoro-zh-en K0 -> K4b native Swift ORT 1.28 memory ablation + SenseVoice v4 RT-ASR scoring.

Executes each configuration in an isolated process wrapped by `/usr/bin/time -l` (optional parallel workers)
and collects ground-truth:
  - maximum resident set size (Peak RSS, MiB)
  - peak memory footprint (iOS/macOS Jetsam metric, MiB)
  - 50-round continuous inference memory creep (deltaFoot, MiB)
  - isolated long-paragraph peak footprint (maxTokens=450 vs maxTokens=150)
  - average RTF on the 19 zh/en/mixed frozen benchmark items
  - SenseVoice v4 Round-Trip MER (ALL-19 / ZH-5 / EN-6 / MIXED-8 / NUM-TRAP-6)
"""

from __future__ import annotations

import argparse
from concurrent.futures import ThreadPoolExecutor, as_completed
import json
import pathlib
import re
import subprocess
import sys

WORKTREE = pathlib.Path(__file__).resolve().parents[3]
WORK = WORKTREE / ".local/w3t6-work"
KOKORO_SRC = WORKTREE / ".local/bel414-tts-work/kokoro/extracted"
SV_DIR = WORKTREE / ".local/bel413-sensevoice-work/v4"
DATASET = WORKTREE / "eval/bench/datasets/model-tts-public-v1.json"

sys.path.insert(0, str(WORKTREE / "eval/colab/whisper_8lang"))
import metrics_12lang as M  # noqa: E402

BENCH_BIN = WORK / "bench_kokoro_mem"
ASR_BIN = WORK / "score_asr"

RE_RSS = re.compile(r"^\s*(\d+)\s+maximum resident set size$", re.M)
RE_FOOT = re.compile(r"^\s*(\d+)\s+peak memory footprint$", re.M)
RE_LOADED = re.compile(
    r"LOADED mode=\S+ loadMs=([\d.]+) startFoot=([\d.]+)MB lexFoot=([\d.]+)MB voicesFoot=([\d.]+)MB sessFoot=([\d.]+)MB sessRss=([\d.]+)MB"
)
RE_BENCH19 = re.compile(
    r"BENCH19 mode=\S+ totalGenMs=([\d.]+) totalDur=([\d.]+)s avgRTF=([\d.]+) post19Foot=([\d.]+)MB max19Foot=([\d.]+)MB max19Rss=([\d.]+)MB"
)
RE_LONG = re.compile(
    r"LONG_PROSE zh_chunks=(\d+) zh_maxTok=(\d+) zh_genMs=([\d.]+) zh_foot=([\d.]+)MB en_chunks=(\d+) en_maxTok=(\d+) en_genMs=([\d.]+) en_foot=([\d.]+)MB"
)
RE_CREEP = re.compile(
    r"CREEP mode=\S+ rounds=(\d+) r1Foot=([\d.]+)MB rEndFoot=([\d.]+)MB deltaFoot=([+\-\d.]+)MB maxFoot=([\d.]+)MB r1Rss=([\d.]+)MB rEndRss=([\d.]+)MB deltaRss=([+\-\d.]+)MB maxRss=([\d.]+)MB"
)


def parse_time_l(stderr: str) -> tuple[float, float]:
    m_rss = RE_RSS.search(stderr)
    m_foot = RE_FOOT.search(stderr)
    rss_mib = int(m_rss.group(1)) / 1048576.0 if m_rss else -1.0
    foot_mib = int(m_foot.group(1)) / 1048576.0 if m_foot else -1.0
    return round(rss_mib, 2), round(foot_mib, 2)


def resample_dir_16k(src_dir: pathlib.Path, dst_dir: pathlib.Path) -> list[tuple[str, pathlib.Path]]:
    dst_dir.mkdir(parents=True, exist_ok=True)
    pairs = []
    for wav in sorted(src_dir.glob("*.wav")):
        out = dst_dir / wav.name
        subprocess.run(
            ["ffmpeg", "-y", "-v", "error", "-i", str(wav), "-ar", "16000", "-ac", "1", str(out)],
            check=True,
        )
        pairs.append((wav.stem, out))
    return pairs


def score_sensevoice_19(wav_dir: pathlib.Path, items: list[dict], tag: str) -> dict:
    wav16_dir = wav_dir.parent / f"{wav_dir.name}_16k"
    pairs = resample_dir_16k(wav_dir, wav16_dir)
    manifest = wav_dir.parent / f"{tag}_manifest.tsv"
    with manifest.open("w", encoding="utf-8") as f:
        for uid, p in pairs:
            f.write(f"{uid}\tauto\t{p}\n")
    out_json = wav_dir.parent / f"{tag}_sv4_asr.json"
    subprocess.run([str(ASR_BIN), "sensevoice", str(SV_DIR), str(manifest), str(out_json)], check=True)
    hyps_map = json.loads(out_json.read_text(encoding="utf-8"))

    by_group = {"all": ([], []), "zh": ([], []), "en": ([], []), "mixed": ([], []), "trap": ([], [])}
    for it in items:
        ref = it["text"]
        hyp = hyps_map.get(it["id"], "")
        lang = it["lang"]
        by_group["all"][0].append(ref)
        by_group["all"][1].append(hyp)
        by_group[lang][0].append(ref)
        by_group[lang][1].append(hyp)
        if it["bucket"] == "trap_anti_hallucination_numeric":
            by_group["trap"][0].append(ref)
            by_group["trap"][1].append(hyp)

    summary = {}
    for grp, (refs, hyps) in by_group.items():
        eval_lang = "en" if grp == "en" else "mixed"
        summary[grp] = M.corpus_error_rate(eval_lang, refs, hyps)
    return {"summary": summary, "hyps": hyps_map}


def disk_mib_for_mode(mode: str) -> dict:
    opt = WORK / "kokoro_opt"
    base = mode.replace("_shrink", "")
    if base in ("K0", "K1a", "K1b", "K1b_basic", "K2"):
        model_b = (KOKORO_SRC / "model.int8.onnx").stat().st_size
        voices_b = (KOKORO_SRC / "voices.bin").stat().st_size
        lex_b = (KOKORO_SRC / "lexicon-us-en.txt").stat().st_size + (KOKORO_SRC / "lexicon-zh.txt").stat().st_size + (KOKORO_SRC / "tokens.txt").stat().st_size
    elif base == "K3":
        model_b = (KOKORO_SRC / "model.int8.onnx").stat().st_size
        voices_b = (opt / "voices_2spk.bin").stat().st_size
        lex_b = (opt / "lexicon_zh_en.bin").stat().st_size + (KOKORO_SRC / "tokens.txt").stat().st_size
    elif base == "K4a":
        model_b = (opt / "model_k4a_albert_int8.onnx").stat().st_size
        voices_b = (opt / "voices_2spk.bin").stat().st_size
        lex_b = (opt / "lexicon_zh_en.bin").stat().st_size + (KOKORO_SRC / "tokens.txt").stat().st_size
    elif base == "K4b":
        model_b = (opt / "model_k4b_albert_ct_int8.onnx").stat().st_size
        voices_b = (opt / "voices_2spk.bin").stat().st_size
        lex_b = (opt / "lexicon_zh_en.bin").stat().st_size + (KOKORO_SRC / "tokens.txt").stat().st_size
    else:
        return {}
    return {
        "modelMiB": round(model_b / 1048576.0, 2),
        "voicesMiB": round(voices_b / 1048576.0, 2),
        "lexMiB": round(lex_b / 1048576.0, 2),
        "totalAssetsMiB": round((model_b + voices_b + lex_b) / 1048576.0, 2),
    }


def run_one_mode(mode: str, items: list[dict], out_root: pathlib.Path, reuse: bool) -> dict:
    wav_dir = out_root / f"wav_{mode}"
    log_path = out_root / f"log_{mode}.txt"

    if reuse and log_path.exists() and len(list(wav_dir.glob("*.wav"))) == 19:
        raw = log_path.read_text(encoding="utf-8")
        stdout, stderr = raw.split("\n--- STDERR ---\n", 1)
    else:
        cmd = [
            "/usr/bin/time", "-l",
            str(BENCH_BIN),
            "--mode", mode,
            "--out-dir", str(wav_dir),
            "--stress-rounds", "50",
        ]
        proc = subprocess.run(cmd, capture_output=True, text=True, check=True)
        stdout, stderr = proc.stdout, proc.stderr
        log_path.write_text(stdout + "\n--- STDERR ---\n" + stderr, encoding="utf-8")

    rss_mib, foot_mib = parse_time_l(stderr)
    m_load = RE_LOADED.search(stdout)
    m_b19 = RE_BENCH19.search(stdout)
    m_crp = RE_CREEP.search(stdout)

    # Isolated long-paragraph peak check (--long-only takes ~10-15s)
    long_log = out_root / f"log_long_{mode}.txt"
    if reuse and long_log.exists():
        l_raw = long_log.read_text(encoding="utf-8")
        l_out, l_err = l_raw.split("\n--- STDERR ---\n", 1)
    else:
        proc_l = subprocess.run(
            ["/usr/bin/time", "-l", str(BENCH_BIN), "--mode", mode, "--stress-rounds", "0", "--long-only"],
            capture_output=True, text=True, check=True,
        )
        l_out, l_err = proc_l.stdout, proc_l.stderr
        long_log.write_text(l_out + "\n--- STDERR ---\n" + l_err, encoding="utf-8")

    long_rss, long_foot = parse_time_l(l_err)
    m_long = RE_LONG.search(l_out)

    asr = score_sensevoice_19(wav_dir, items, mode)
    row = {
        "mode": mode,
        "disk": disk_mib_for_mode(mode),
        "peakRssMiB": rss_mib,
        "peakFootprintMiB": foot_mib,
        "longProsePeakRssMiB": long_rss,
        "longProsePeakFootprintMiB": long_foot,
        "loadMs": float(m_load.group(1)) if m_load else None,
        "lexFootMiB": float(m_load.group(3)) if m_load else None,
        "voicesFootMiB": float(m_load.group(4)) if m_load else None,
        "sessFootMiB": float(m_load.group(5)) if m_load else None,
        "avgRtf19": float(m_b19.group(3)) if m_b19 else None,
        "totalGenMs19": float(m_b19.group(1)) if m_b19 else None,
        "totalDurSec19": float(m_b19.group(2)) if m_b19 else None,
        "creep50": {
            "r1FootMiB": float(m_crp.group(2)),
            "r50FootMiB": float(m_crp.group(3)),
            "deltaFootMiB": float(m_crp.group(4)),
            "maxFootMiB": float(m_crp.group(5)),
            "r1RssMiB": float(m_crp.group(6)),
            "r50RssMiB": float(m_crp.group(7)),
            "deltaRssMiB": float(m_crp.group(8)),
        } if m_crp else None,
        "longProse": {
            "zhChunks": int(m_long.group(1)),
            "zhMaxTok": int(m_long.group(2)),
            "enChunks": int(m_long.group(5)),
            "enMaxTok": int(m_long.group(6)),
        } if m_long else None,
        "asr": asr["summary"],
    }
    print(
        f"DONE {mode:10s} disk={row['disk']['modelMiB']:.1f}/{row['disk']['totalAssetsMiB']:.1f}MiB "
        f"peakRSS={rss_mib:.1f}MiB peakFoot={foot_mib:.1f}MiB "
        f"longFoot={long_foot:.1f}MiB creep50={row['creep50']['deltaFootMiB']:+.2f}MiB "
        f"RTF={row['avgRtf19']:.3f} MER19={asr['summary']['all']['ratePct']:.2f}% "
        f"(zh={asr['summary']['zh']['ratePct']:.2f}% en={asr['summary']['en']['ratePct']:.2f}% mix={asr['summary']['mixed']['ratePct']:.2f}%)",
        flush=True,
    )
    return row


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "--modes",
        default="K0,K1a,K1b,K1b_basic,K2,K3,K4a,K4b",
        help="Comma-separated modes to run",
    )
    parser.add_argument("--workers", type=int, default=3)
    parser.add_argument("--no-reuse", action="store_true")
    parser.add_argument("--with-paradee-ref", action="store_true")
    args = parser.parse_args()

    ds = json.loads(DATASET.read_text(encoding="utf-8"))
    items = [it for it in ds["items"] if it["lang"] in ("zh", "en", "mixed")]
    assert len(items) == 19

    out_root = WORK / "phase0_runs"
    out_root.mkdir(parents=True, exist_ok=True)
    summary_path = out_root / "phase0_kokoro_ablation.json"
    results = json.loads(summary_path.read_text(encoding="utf-8")) if summary_path.exists() else {}

    modes = [m.strip() for m in args.modes.split(",") if m.strip()]
    with ThreadPoolExecutor(max_workers=args.workers) as pool:
        futs = {pool.submit(run_one_mode, m, items, out_root, not args.no_reuse): m for m in modes}
        for fut in as_completed(futs):
            m = futs[fut]
            results[m] = fut.result()

    if args.with_paradee_ref:
        proc_p = subprocess.run(
            ["/usr/bin/time", "-l", str(BENCH_BIN), "--mode", "paradee_thai", "--stress-rounds", "50"],
            capture_output=True, text=True, check=True,
        )
        p_rss, p_foot = parse_time_l(proc_p.stderr)
        results["paradee_thai_ref"] = {
            "diskMiB": round((WORKTREE / ".local/bel414-tts-work/makham/paradee_thai_int8.onnx").stat().st_size / 1048576.0, 2),
            "peakRssMiB": p_rss,
            "peakFootprintMiB": p_foot,
            "stdout": proc_p.stdout.strip(),
        }
        print(f"[REF] paradee_thai_int8: peakRSS={p_rss:.1f}MiB peakFoot={p_foot:.1f}MiB", flush=True)

    summary_path.write_text(json.dumps(results, indent=2, ensure_ascii=False), encoding="utf-8")
    print(f"Wrote {summary_path}", flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
