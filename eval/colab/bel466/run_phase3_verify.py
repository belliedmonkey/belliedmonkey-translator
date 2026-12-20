#!/usr/bin/env python3
"""Phase 3 Native Apple M2 Pro verification for BEL-466 distilled paradee_zh_en_int8.onnx (Vocos-lite).

Measures in isolated processes via `/usr/bin/time -l`:
  - SHA-256 verification against EXPERIMENT_LEDGER.json
  - Disk footprint vs Kokoro K0 / K4b / Paradee-8M-v1.2
  - Native Swift ORT 1.28.2 cold load, TTFA, Avg RTF, Peak RSS, Peak Memory Footprint,
    isolated ~360/416-token long paragraph peak footprint, and 50-round creep deltaFoot
    across shrink vs noarena, maxTokens=450 vs 150, threads=2 vs 1
  - SenseVoice v4 Round-Trip ASR MER (ALL-19 / ZH-5 / EN-6 / MIXED-8 / TRAP-6) via metrics_12lang.py
  - Full 19-WAV signal audit (duration, RMS, peak, clipping, silence, clicks, per-item MER)
  - Writes structured `.local/w3t6-work/trained_out/before_vs_after.json`
"""

from __future__ import annotations

import hashlib
import json
import math
import pathlib
import re
import struct
import subprocess
import sys
import wave

WORKTREE = pathlib.Path(__file__).resolve().parents[3]
WORK = WORKTREE / ".local/w3t6-work"
TRAINED_ROOT = WORK / "trained_out"
MODEL_DIR = TRAINED_ROOT / "bel466-paradee-zh_en"
MODEL_PATH = MODEL_DIR / "paradee_zh_en_int8.onnx"
CONFIG_PATH = MODEL_DIR / "config_zh_en.json"
LEDGER_PATH = MODEL_DIR / "EXPERIMENT_LEDGER.json"
RUN_STATE_PATH = MODEL_DIR / "run_state.json"

LEX_PATH = WORK / "kokoro_opt/lexicon_zh_en.bin"
TOKENS_PATH = WORKTREE / ".local/bel414-tts-work/kokoro/extracted/tokens.txt"
SV_DIR = WORKTREE / ".local/bel413-sensevoice-work/v4"
DATASET = WORKTREE / "eval/bench/datasets/model-tts-public-v1.json"
PHASE0_JSON = WORK / "phase0_runs/phase0_kokoro_ablation.json"
K0_ASR_JSON = WORK / "phase0_runs/K0_sv4_asr.json"
K4B_ASR_JSON = WORK / "phase0_runs/K4b_shrink_sv4_asr.json"

BENCH_BIN = WORK / "bench_paradee_zh_en"
ASR_BIN = WORK / "score_asr"

sys.path.insert(0, str(WORKTREE / "eval/colab/whisper_8lang"))
import metrics_12lang as M  # noqa: E402

RE_RSS = re.compile(r"^\s*(\d+)\s+maximum resident set size$", re.M)
RE_FOOT = re.compile(r"^\s*(\d+)\s+peak memory footprint$", re.M)
RE_LOADED = re.compile(
    r"LOADED mode=(\S+) threads=(\d+) maxTok=(\d+) opt=(\S+) inputs=(\S+) outputs=(\S+) "
    r"loadMs=([\d.]+) startFoot=([\d.]+)MB lexFoot=([\d.]+)MB sessFoot=([\d.]+)MB sessRss=([\d.]+)MB"
)
RE_BENCH19 = re.compile(
    r"BENCH19 mode=(\S+) n=(\d+) totalGenMs=([\d.]+) totalDur=([\d.]+)s avgRTF=([\d.]+) "
    r"avgTTFA=([\d.]+)ms p50TTFA=([\d.]+)ms maxTTFA=([\d.]+)ms "
    r"post19Foot=([\d.]+)MB max19Foot=([\d.]+)MB max19Rss=([\d.]+)MB"
)
RE_LONG = re.compile(
    r"LONG_PROSE zh_chunks=(\d+) zh_maxTok=(\d+) zh_genMs=([\d.]+) zh_dur=([\d.]+)s zh_foot=([\d.]+)MB "
    r"en_chunks=(\d+) en_maxTok=(\d+) en_genMs=([\d.]+) en_dur=([\d.]+)s en_foot=([\d.]+)MB"
)
RE_CREEP = re.compile(
    r"CREEP mode=(\S+) rounds=(\d+) r1Foot=([\d.]+)MB rEndFoot=([\d.]+)MB deltaFoot=([+\-\d.]+)MB maxFoot=([\d.]+)MB "
    r"r1Rss=([\d.]+)MB rEndRss=([\d.]+)MB deltaRss=([+\-\d.]+)MB maxRss=([\d.]+)MB"
)
RE_ITEM = re.compile(
    r"ITEM (\S+)\s+voice=(\d+) chunks=(\d+) maxTok=\s*(\d+) phonMs=\s*([\d.]+) "
    r"ttfaMs=\s*([\d.]+) genMs=\s*([\d.]+) dur=([\d.]+)s rtf=([\d.]+) foot=([\d.]+)MB rss=([\d.]+)MB"
)


def sha256_file(p: pathlib.Path) -> str:
    h = hashlib.sha256()
    with p.open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def parse_time_l(stderr: str) -> tuple[float, float]:
    m_rss = RE_RSS.search(stderr)
    m_foot = RE_FOOT.search(stderr)
    rss_mib = int(m_rss.group(1)) / 1048576.0 if m_rss else -1.0
    foot_mib = int(m_foot.group(1)) / 1048576.0 if m_foot else -1.0
    return round(rss_mib, 2), round(foot_mib, 2)


def run_config(cfg: dict, logs_dir: pathlib.Path) -> dict:
    name = cfg["name"]
    cmd = [
        "/usr/bin/time", "-l",
        str(BENCH_BIN),
        "--mode", cfg["mode"],
        "--max-tokens", str(cfg["maxTokens"]),
        "--threads", str(cfg["threads"]),
        "--stress-rounds", "50",
    ]
    if cfg.get("optBasic") and cfg["mode"] == "shrink":
        cmd.append("--opt-basic")
    if cfg.get("outDir"):
        cmd.extend(["--out-dir", str(cfg["outDir"])])

    proc = subprocess.run(cmd, capture_output=True, text=True, check=True)
    (logs_dir / f"log_{name}.txt").write_text(proc.stdout + "\n--- STDERR ---\n" + proc.stderr, encoding="utf-8")
    peak_rss, peak_foot = parse_time_l(proc.stderr)
    m_load = RE_LOADED.search(proc.stdout)
    m_b19 = RE_BENCH19.search(proc.stdout)
    m_crp = RE_CREEP.search(proc.stdout)

    per_item_perf = {}
    for m in RE_ITEM.finditer(proc.stdout):
        per_item_perf[m.group(1)] = {
            "voice": int(m.group(2)),
            "chunks": int(m.group(3)),
            "maxTok": int(m.group(4)),
            "phonMs": float(m.group(5)),
            "ttfaMs": float(m.group(6)),
            "genMs": float(m.group(7)),
            "durSec": float(m.group(8)),
            "rtf": float(m.group(9)),
            "footMiB": float(m.group(10)),
            "rssMiB": float(m.group(11)),
        }

    # Isolated long-paragraph stress test
    cmd_l = [
        "/usr/bin/time", "-l",
        str(BENCH_BIN),
        "--mode", cfg["mode"],
        "--max-tokens", str(cfg["maxTokens"]),
        "--threads", str(cfg["threads"]),
        "--stress-rounds", "0",
        "--long-only",
    ]
    if cfg.get("optBasic") and cfg["mode"] == "shrink":
        cmd_l.append("--opt-basic")
    proc_l = subprocess.run(cmd_l, capture_output=True, text=True, check=True)
    (logs_dir / f"log_long_{name}.txt").write_text(proc_l.stdout + "\n--- STDERR ---\n" + proc_l.stderr, encoding="utf-8")
    long_rss, long_foot = parse_time_l(proc_l.stderr)
    m_long = RE_LONG.search(proc_l.stdout)

    row = {
        "name": name,
        "mode": cfg["mode"],
        "maxTokens": cfg["maxTokens"],
        "threads": cfg["threads"],
        "optLevel": "basic" if (cfg.get("optBasic") or cfg["mode"] == "noarena") else "all",
        "loadMs": float(m_load.group(7)) if m_load else None,
        "startFootMiB": float(m_load.group(8)) if m_load else None,
        "lexFootMiB": float(m_load.group(9)) if m_load else None,
        "sessFootMiB": float(m_load.group(10)) if m_load else None,
        "sessRssMiB": float(m_load.group(11)) if m_load else None,
        "peakRssMiB": peak_rss,
        "peakFootprintMiB": peak_foot,
        "longProsePeakRssMiB": long_rss,
        "longProsePeakFootprintMiB": long_foot,
        "under80MiBRedline": (peak_foot < 80.0 and long_foot < 80.0),
        "avgRtf19": float(m_b19.group(5)) if m_b19 else None,
        "totalGenMs19": float(m_b19.group(3)) if m_b19 else None,
        "totalDurSec19": float(m_b19.group(4)) if m_b19 else None,
        "avgTtfaMs": float(m_b19.group(6)) if m_b19 else None,
        "p50TtfaMs": float(m_b19.group(7)) if m_b19 else None,
        "maxTtfaMs": float(m_b19.group(8)) if m_b19 else None,
        "post19FootMiB": float(m_b19.group(9)) if m_b19 else None,
        "max19FootMiB": float(m_b19.group(10)) if m_b19 else None,
        "creep50": {
            "rounds": int(m_crp.group(2)),
            "r1FootMiB": float(m_crp.group(3)),
            "r50FootMiB": float(m_crp.group(4)),
            "deltaFootMiB": float(m_crp.group(5)),
            "maxFootMiB": float(m_crp.group(6)),
            "r1RssMiB": float(m_crp.group(7)),
            "r50RssMiB": float(m_crp.group(8)),
            "deltaRssMiB": float(m_crp.group(9)),
            "maxRssMiB": float(m_crp.group(10)),
        } if m_crp else None,
        "longProse": {
            "zhChunks": int(m_long.group(1)),
            "zhMaxTok": int(m_long.group(2)),
            "zhGenMs": float(m_long.group(3)),
            "zhDurSec": float(m_long.group(4)),
            "zhFootMiB": float(m_long.group(5)),
            "enChunks": int(m_long.group(6)),
            "enMaxTok": int(m_long.group(7)),
            "enGenMs": float(m_long.group(8)),
            "enDurSec": float(m_long.group(9)),
            "enFootMiB": float(m_long.group(10)),
        } if m_long else None,
        "perItemPerf": per_item_perf,
    }
    print(
        f"[{name:24s}] load={row['loadMs']:5.1f}ms TTFA={row['avgTtfaMs']:4.1f}/{row['maxTtfaMs']:4.1f}ms "
        f"RTF={row['avgRtf19']:.4f} peakRSS={peak_rss:6.2f}MiB peakFoot={peak_foot:6.2f}MiB "
        f"longFoot={long_foot:6.2f}MiB creep50={row['creep50']['deltaFootMiB']:+6.2f}MiB "
        f"<80MB={'PASS' if row['under80MiBRedline'] else 'OVER'}",
        flush=True,
    )
    return row


def analyze_wav(wav_path: pathlib.Path) -> dict:
    with wave.open(str(wav_path), "rb") as w:
        sr = w.getframerate()
        nch = w.getnchannels()
        sw = w.getsampwidth()
        nframes = w.getnframes()
        raw = w.readframes(nframes)
    assert sw == 2 and nch == 1
    samples = struct.unpack(f"<{nframes}h", raw)
    if nframes == 0:
        return {"durSec": 0.0, "rms": 0.0, "rmsDb": -120.0, "peak": 0.0, "clippedSamples": 0, "silent": True}
    floats = [s / 32768.0 for s in samples]
    sum_sq = sum(x * x for x in floats)
    rms = math.sqrt(sum_sq / nframes)
    rms_db = 20.0 * math.log10(max(rms, 1e-9))
    peak = max(abs(x) for x in floats)
    peak_db = 20.0 * math.log10(max(peak, 1e-9))
    clipped = sum(1 for s in samples if abs(s) >= 32766)
    dc = sum(floats) / nframes

    # Frame-level RMS (20 ms frames) to measure active speech ratio and max internal silence
    win = int(sr * 0.02)
    silent_frames = 0
    total_frames = 0
    max_silence_run = 0
    cur_silence_run = 0
    for off in range(0, nframes - win + 1, win):
        seg = floats[off : off + win]
        fr_rms = math.sqrt(sum(x * x for x in seg) / win)
        total_frames += 1
        if fr_rms < 0.005:  # -46 dBFS
            silent_frames += 1
            cur_silence_run += 1
            if cur_silence_run > max_silence_run:
                max_silence_run = cur_silence_run
        else:
            cur_silence_run = 0

    # Click/pop metric: max sample-to-sample jump & count of huge jumps > 0.6
    max_diff = 0.0
    big_jumps = 0
    for i in range(1, nframes):
        d = abs(floats[i] - floats[i - 1])
        if d > max_diff:
            max_diff = d
        if d > 0.6:
            big_jumps += 1

    return {
        "sampleRate": sr,
        "samples": nframes,
        "durSec": round(nframes / sr, 3),
        "rms": round(rms, 5),
        "rmsDb": round(rms_db, 2),
        "peak": round(peak, 5),
        "peakDb": round(peak_db, 2),
        "dcOffset": round(dc, 5),
        "clippedSamples": clipped,
        "clippedPct": round(100.0 * clipped / nframes, 4),
        "silentFramePct": round(100.0 * silent_frames / max(1, total_frames), 2),
        "maxSilenceRunSec": round(max_silence_run * 0.02, 2),
        "maxSampleJump": round(max_diff, 4),
        "bigJumpCount": big_jumps,
        "silent": rms_db < -40.0,
        "clippingFlag": clipped > 20 or peak >= 0.999,
    }


def score_sensevoice(wav_dir: pathlib.Path, items: list[dict], tag: str) -> dict:
    wav16_dir = wav_dir.parent / f"{wav_dir.name}_16k"
    wav16_dir.mkdir(parents=True, exist_ok=True)
    pairs = []
    for wav in sorted(wav_dir.glob("*.wav")):
        out = wav16_dir / wav.name
        subprocess.run(
            ["ffmpeg", "-y", "-v", "error", "-i", str(wav), "-ar", "16000", "-ac", "1", str(out)],
            check=True,
        )
        pairs.append((wav.stem, out))
    manifest = wav_dir.parent / f"{tag}_manifest.tsv"
    with manifest.open("w", encoding="utf-8") as f:
        for uid, p in pairs:
            f.write(f"{uid}\tauto\t{p}\n")
    out_json = wav_dir.parent / f"{tag}_sv4_asr.json"
    subprocess.run([str(ASR_BIN), "sensevoice", str(SV_DIR), str(manifest), str(out_json)], check=True)
    hyps_map = json.loads(out_json.read_text(encoding="utf-8"))

    by_group = {"all": ([], []), "zh": ([], []), "en": ([], []), "mixed": ([], []), "trap": ([], [])}
    per_item = []
    for it in items:
        uid = it["id"]
        ref = it["text"]
        hyp = hyps_map.get(uid, "")
        lang = it["lang"]
        by_group["all"][0].append(ref)
        by_group["all"][1].append(hyp)
        by_group[lang][0].append(ref)
        by_group[lang][1].append(hyp)
        if it["bucket"] == "trap_anti_hallucination_numeric":
            by_group["trap"][0].append(ref)
            by_group["trap"][1].append(hyp)
        eval_lang = "en" if lang == "en" else "mixed"
        it_err = M.corpus_error_rate(eval_lang, [ref], [hyp])
        wav_stats = analyze_wav(wav_dir / f"{uid}.wav")
        per_item.append({
            "id": uid,
            "lang": lang,
            "bucket": it["bucket"],
            "ref": ref,
            "hyp": hyp,
            "errorRate": it_err,
            "audio": wav_stats,
        })

    summary = {}
    for grp, (refs, hyps) in by_group.items():
        eval_lang = "en" if grp == "en" else "mixed"
        summary[grp] = M.corpus_error_rate(eval_lang, refs, hyps)
    return {"summary": summary, "hyps": hyps_map, "perItem": per_item}


def main() -> int:
    logs_dir = TRAINED_ROOT / "logs"
    logs_dir.mkdir(parents=True, exist_ok=True)
    wav_m4_19 = TRAINED_ROOT / "wav_m4_19"
    wav_m4_19_t150 = TRAINED_ROOT / "wav_m4_19_t150"
    wav_m4_19.mkdir(parents=True, exist_ok=True)
    wav_m4_19_t150.mkdir(parents=True, exist_ok=True)

    # 1. Verify SHA-256 against EXPERIMENT_LEDGER.json
    ledger = json.loads(LEDGER_PATH.read_text(encoding="utf-8"))
    run_state = json.loads(RUN_STATE_PATH.read_text(encoding="utf-8"))
    model_cfg = json.loads(CONFIG_PATH.read_text(encoding="utf-8"))
    sha_checks = {}
    for art in ledger["artifacts"]:
        p = MODEL_DIR / art["name"]
        if p.exists():
            actual_sha = sha256_file(p)
            actual_sz = p.stat().st_size
            sha_checks[art["name"]] = {
                "present": True,
                "expectedBytes": art["sizeBytes"],
                "actualBytes": actual_sz,
                "expectedSha256": art["sha256"],
                "actualSha256": actual_sha,
                "verified": (actual_sha == art["sha256"] and actual_sz == art["sizeBytes"]),
            }
            assert sha_checks[art["name"]]["verified"], f"SHA mismatch on {art['name']}"
        else:
            sha_checks[art["name"]] = {"present": False, "note": "not bundled in archive (fp32 omitted)"}
    print("SHA-256 VERIFIED:", json.dumps(sha_checks, indent=2), flush=True)

    # 2. Disk asset calculation
    model_b = MODEL_PATH.stat().st_size
    lex_b = LEX_PATH.stat().st_size
    tok_b = TOKENS_PATH.stat().st_size
    cfg_b = CONFIG_PATH.stat().st_size
    disk = {
        "modelBytes": model_b,
        "modelMiB": round(model_b / 1048576.0, 2),
        "modelMB": round(model_b / 1_000_000.0, 2),
        "lexiconBytes": lex_b,
        "lexiconMiB": round(lex_b / 1048576.0, 2),
        "tokensBytes": tok_b,
        "configBytes": cfg_b,
        "totalAssetsBytes": model_b + lex_b + tok_b + cfg_b,
        "totalAssetsMiB": round((model_b + lex_b + tok_b + cfg_b) / 1048576.0, 2),
        "totalAssetsMB": round((model_b + lex_b + tok_b + cfg_b) / 1_000_000.0, 2),
    }

    # 3. Run all isolated Swift ORT 1.28.2 memory & speed benchmarks
    configs = [
        {"name": "shrink_t450_th2_all",    "mode": "shrink",  "maxTokens": 450, "threads": 2, "optBasic": False, "outDir": wav_m4_19},
        {"name": "shrink_t150_th2_all",    "mode": "shrink",  "maxTokens": 150, "threads": 2, "optBasic": False, "outDir": wav_m4_19_t150},
        {"name": "noarena_t450_th2_basic", "mode": "noarena", "maxTokens": 450, "threads": 2, "optBasic": True},
        {"name": "noarena_t150_th2_basic", "mode": "noarena", "maxTokens": 150, "threads": 2, "optBasic": True},
        {"name": "shrink_t450_th2_basic",  "mode": "shrink",  "maxTokens": 450, "threads": 2, "optBasic": True},
        {"name": "shrink_t150_th2_basic",  "mode": "shrink",  "maxTokens": 150, "threads": 2, "optBasic": True},
        {"name": "shrink_t450_th1_basic",  "mode": "shrink",  "maxTokens": 450, "threads": 1, "optBasic": True},
        {"name": "shrink_t150_th1_basic",  "mode": "shrink",  "maxTokens": 150, "threads": 1, "optBasic": True},
        {"name": "noarena_t450_th1_basic", "mode": "noarena", "maxTokens": 450, "threads": 1, "optBasic": True},
        {"name": "noarena_t150_th1_basic", "mode": "noarena", "maxTokens": 150, "threads": 1, "optBasic": True},
    ]
    bench_results = {}
    for cfg in configs:
        bench_results[cfg["name"]] = run_config(cfg, logs_dir)

    # 4. Run SenseVoice v4 RT-ASR on wav_m4_19 (maxTokens=450) and wav_m4_19_t150 (maxTokens=150)
    ds = json.loads(DATASET.read_text(encoding="utf-8"))
    items = [it for it in ds["items"] if it["lang"] in ("zh", "en", "mixed")]
    assert len(items) == 19

    asr_450 = score_sensevoice(wav_m4_19, items, "paradee_m4_t450")
    asr_150 = score_sensevoice(wav_m4_19_t150, items, "paradee_m4_t150")

    # Also score the 4 Colab sample WAVs to verify Python-vs-Swift parity!
    colab_samples_dir = TRAINED_ROOT / "colab_samples_check"
    colab_samples_dir.mkdir(exist_ok=True)
    colab_sample_ids = []
    for wav in sorted(MODEL_DIR.glob("sample_*.wav")):
        uid = wav.stem.replace("sample_", "")
        colab_sample_ids.append(uid)
        out16 = colab_samples_dir / f"{uid}.wav"
        subprocess.run(["ffmpeg", "-y", "-v", "error", "-i", str(wav), "-ar", "16000", "-ac", "1", str(out16)], check=True)
    c_man = colab_samples_dir / "colab_manifest.tsv"
    with c_man.open("w", encoding="utf-8") as f:
        for uid in colab_sample_ids:
            f.write(f"{uid}\tauto\t{colab_samples_dir / (uid + '.wav')}\n")
    c_out = colab_samples_dir / "colab_sv4.json"
    subprocess.run([str(ASR_BIN), "sensevoice", str(SV_DIR), str(c_man), str(c_out)], check=True)
    colab_hyps = json.loads(c_out.read_text(encoding="utf-8"))
    colab_audio_stats = {
        wav.stem.replace("sample_", ""): analyze_wav(wav)
        for wav in sorted(MODEL_DIR.glob("sample_*.wav"))
    }

    # Attach K0 / K4b per-item reference transcriptions for easy diff
    k0_hyps = json.loads(K0_ASR_JSON.read_text(encoding="utf-8"))
    k4b_hyps = json.loads(K4B_ASR_JSON.read_text(encoding="utf-8"))
    for row in asr_450["perItem"]:
        row["k0Hyp"] = k0_hyps.get(row["id"], "")
        row["k4bHyp"] = k4b_hyps.get(row["id"], "")
        if row["id"] in colab_hyps:
            row["colabSampleHyp"] = colab_hyps[row["id"]]
            row["colabSampleAudio"] = colab_audio_stats[row["id"]]

    # Print ASR summary
    for tag, res in [("maxTok=450", asr_450), ("maxTok=150", asr_150)]:
        s = res["summary"]
        print(
            f"ASR [{tag}] ALL={s['all']['ratePct']:.2f}% ({s['all']['errors']}/{s['all']['refUnits']}) "
            f"ZH={s['zh']['ratePct']:.2f}% EN={s['en']['ratePct']:.2f}% "
            f"MIXED={s['mixed']['ratePct']:.2f}% TRAP={s['trap']['ratePct']:.2f}%",
            flush=True,
        )

    # 5. Assemble before_vs_after.json with Phase 0/1 baselines
    p0 = json.loads(PHASE0_JSON.read_text(encoding="utf-8"))
    before_vs_after = {
        "schema": "belliedmonkey.bel466-phase3-verify.v1",
        "model": {
            "path": str(MODEL_PATH),
            "ledger": ledger,
            "runState": run_state,
            "config": model_cfg,
            "sha256Checks": sha_checks,
            "disk": disk,
        },
        "baselines": {
            "kokoro_K0": p0["K0"],
            "kokoro_K4b_shrink": p0["K4b_shrink"],
            "paradee_thai_ref": p0.get("paradee_thai_ref"),
            "paradee_en_v12_upstream_ref": {
                "note": "Phase 1 sahilmahendrakar/Paradee-8M-v1.2 (EN-only, SineGen vocoder)",
                "modelMiB": round((WORK / "paradee_en/onnx/paradee_int8.onnx").stat().st_size / 1048576.0, 2),
                "peakFootprintRangeMiB": [344.7, 690.8],
            },
        },
        "phase3Benchmarks": bench_results,
        "asr_maxTok450": {
            "wavDir": str(wav_m4_19),
            "summary": asr_450["summary"],
            "perItem": asr_450["perItem"],
        },
        "asr_maxTok150": {
            "wavDir": str(wav_m4_19_t150),
            "summary": asr_150["summary"],
            "perItem": asr_150["perItem"],
        },
    }

    out_path = TRAINED_ROOT / "before_vs_after.json"
    out_path.write_text(json.dumps(before_vs_after, indent=2, ensure_ascii=False), encoding="utf-8")
    print(f"Wrote {out_path}", flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
