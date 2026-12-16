#!/usr/bin/env python3
"""Optional local on-device ASR & Spoken-LID worker for BM-Model M3 (BEL-393).

Supports locally cached zero-cost models when invoked by eval/bench/runners/model-asr.js:
  - sherpa-zipformer: sherpa-onnx streaming multilingual Zipformer (ar/en/id/ja/ru/th/vi/zh)
  - sherpa-whisper-lid: sherpa-onnx Whisper-Tiny Spoken Language Identification (SLID)
  - mlx-qwen3-asr: Apple Silicon MLX Qwen3-ASR (0.6B-4bit / 1.7B-8bit)

All paths are supplied via CLI flags; no private host paths are hardcoded.
"""

import argparse
import json
import os
import resource
import sys
import time
import wave


def peak_rss_mb():
    ru = resource.getrusage(resource.RUSAGE_SELF)
    # macOS ru_maxrss is in bytes; Linux is in kilobytes
    divisor = 1024.0 * 1024.0 if sys.platform == "darwin" else 1024.0
    return round(ru.ru_maxrss / divisor, 2)


def read_wav_f32(path):
    import numpy as np

    with wave.open(path, "rb") as wf:
        sr = wf.getframerate()
        n = wf.getnframes()
        ch = wf.getnchannels()
        sw = wf.getsampwidth()
        raw = wf.readframes(n)
    if sw != 2:
        raise ValueError(f"Expected 16-bit PCM WAV, got {sw*8}-bit for {os.path.basename(path)}")
    arr = np.frombuffer(raw, dtype=np.int16).astype(np.float32) / 32768.0
    if ch > 1:
        arr = arr.reshape(-1, ch).mean(axis=1)
    return sr, arr


def run_sherpa_zipformer(manifest, corpus_dir, model_dir):
    import sherpa_onnx

    supported_langs = {"ar", "en", "id", "ja", "ru", "th", "vi", "zh", "mixed"}
    t_load = time.perf_counter()
    recognizer = sherpa_onnx.OnlineRecognizer.from_transducer(
        tokens=os.path.join(model_dir, "tokens.txt"),
        encoder=os.path.join(model_dir, "encoder-epoch-75-avg-11-chunk-16-left-128.int8.onnx"),
        decoder=os.path.join(model_dir, "decoder-epoch-75-avg-11-chunk-16-left-128.onnx"),
        joiner=os.path.join(model_dir, "joiner-epoch-75-avg-11-chunk-16-left-128.int8.onnx"),
        num_threads=2,
        decoding_method="greedy_search",
    )
    load_ms = round((time.perf_counter() - t_load) * 1000.0, 2)
    results = []
    for item in manifest["items"]:
        lang = item["lang"]
        if lang not in supported_langs:
            results.append({
                "id": item["id"],
                "bucket": item["bucket"],
                "status": "unsupported-locale",
                "hypothesis": None,
                "wallMs": 0,
                "audioDurationSec": item["durationSec"],
                "rtf": None,
                "error": f"zipformer multilingual pack does not include lang={lang}",
            })
            continue
        wav_path = os.path.join(corpus_dir, item["wavRel"])
        sr, samples = read_wav_f32(wav_path)
        t0 = time.perf_counter()
        if item["bucket"] == "B5_long_audio_stability" and item.get("segments"):
            # Feed in realistic 20s chunks with stream reset on long pauses so online transducer does not exhaust context
            seg_texts = []
            chunk_sec = 20.0
            chunk_n = int(sr * chunk_sec)
            for off in range(0, len(samples), chunk_n):
                piece = samples[off : off + chunk_n]
                stream = recognizer.create_stream()
                stream.accept_waveform(sr, piece)
                stream.input_finished()
                while recognizer.is_ready(stream):
                    recognizer.decode_stream(stream)
                txt = recognizer.get_result(stream).strip()
                if txt:
                    seg_texts.append({
                        "start": round(off / sr, 3),
                        "end": round((off + len(piece)) / sr, 3),
                        "text": txt,
                    })
            joiner = "" if lang == "zh" else " "
            hyp = joiner.join(s["text"] for s in seg_texts)
            wall_ms = round((time.perf_counter() - t0) * 1000.0, 2)
            rtf = round((wall_ms / 1000.0) / max(0.001, item["durationSec"]), 4)
            results.append({
                "id": item["id"],
                "bucket": item["bucket"],
                "status": "ok",
                "hypothesis": hyp,
                "wallMs": wall_ms,
                "audioDurationSec": item["durationSec"],
                "rtf": rtf,
                "rssMb": peak_rss_mb(),
                "segments": seg_texts,
            })
        else:
            stream = recognizer.create_stream()
            stream.accept_waveform(sr, samples)
            stream.input_finished()
            while recognizer.is_ready(stream):
                recognizer.decode_stream(stream)
            hyp = recognizer.get_result(stream).strip()
            wall_ms = round((time.perf_counter() - t0) * 1000.0, 2)
            rtf = round((wall_ms / 1000.0) / max(0.001, item["durationSec"]), 4)
            results.append({
                "id": item["id"],
                "bucket": item["bucket"],
                "status": "ok",
                "hypothesis": hyp,
                "wallMs": wall_ms,
                "audioDurationSec": item["durationSec"],
                "rtf": rtf,
                "rssMb": peak_rss_mb(),
            })
    return {
        "engine": "sherpa_zipformer_multilang",
        "ok": True,
        "loadMs": load_ms,
        "peakRssMb": peak_rss_mb(),
        "results": results,
    }


def run_sherpa_whisper_lid(manifest, corpus_dir, model_dir):
    import sherpa_onnx

    t_load = time.perf_counter()
    cfg = sherpa_onnx.SpokenLanguageIdentificationConfig(
        whisper=sherpa_onnx.SpokenLanguageIdentificationWhisperConfig(
            encoder=os.path.join(model_dir, "tiny-encoder.int8.onnx"),
            decoder=os.path.join(model_dir, "tiny-decoder.int8.onnx"),
            tail_paddings=1000,
        ),
        num_threads=2,
        provider="cpu",
    )
    slid = sherpa_onnx.SpokenLanguageIdentification(cfg)
    load_ms = round((time.perf_counter() - t_load) * 1000.0, 2)

    def predict(sr, samples):
        t0 = time.perf_counter()
        s = slid.create_stream()
        s.accept_waveform(sr, samples)
        lang = slid.compute(s)
        ms = round((time.perf_counter() - t0) * 1000.0, 2)
        return lang, ms

    rows = []
    turn_rows = []
    for item in manifest["items"]:
        if item["bucket"] not in ("B1_clean_multilingual", "B3_snr_noise_ladder", "B4_vol58_lowlevel_vad_lid"):
            continue
        wav_path = os.path.join(corpus_dir, item["wavRel"])
        sr, samples = read_wav_f32(wav_path)
        if item.get("kind") == "bilingual-turns" and item.get("speechIntervals"):
            for iv in item["speechIntervals"]:
                s0 = int(iv["startSec"] * sr)
                s1 = int(iv["endSec"] * sr)
                seg = samples[s0:s1]
                # Test 1.0s prefix (matches MTLidPolicy first window) and full turn
                p1_lang, p1_ms = predict(sr, seg[: min(len(seg), sr)])
                full_lang, full_ms = predict(sr, seg)
                turn_rows.append({
                    "id": item["id"],
                    "turnIndex": iv["turnIndex"],
                    "expectedLang": iv["lang"],
                    "pred1s": p1_lang,
                    "predFull": full_lang,
                    "correct1s": p1_lang == iv["lang"],
                    "correctFull": full_lang == iv["lang"],
                    "latency1sMs": p1_ms,
                    "latencyFullMs": full_ms,
                })
        else:
            # For padded Bucket 4 single-turn clips, run on full clip AND speech window
            pred_full, ms_full = predict(sr, samples)
            row = {
                "id": item["id"],
                "bucket": item["bucket"],
                "expectedLang": item["lang"],
                "targetSnrDb": item.get("targetSnrDb"),
                "targetActiveDbfs": item.get("targetActiveDbfs"),
                "predictedLang": pred_full,
                "correct": pred_full == item["lang"],
                "latencyMs": ms_full,
            }
            if item.get("speechIntervals"):
                iv = item["speechIntervals"][0]
                seg = samples[int(iv["startSec"] * sr) : int(iv["endSec"] * sr)]
                p_sp, ms_sp = predict(sr, seg[: min(len(seg), sr * 2)])
                row["predictedSpeech2s"] = p_sp
                row["correctSpeech2s"] = p_sp == item["lang"]
                row["latencySpeech2sMs"] = ms_sp
            rows.append(row)

    return {
        "engine": "sherpa_whisper_tiny_lid",
        "ok": True,
        "loadMs": load_ms,
        "peakRssMb": peak_rss_mb(),
        "clipResults": rows,
        "turnResults": turn_rows,
    }


def run_mlx_qwen3_asr(manifest, corpus_dir, model_dir):
    import mlx.core as mx
    from mlx_audio.stt import load

    t_load = time.perf_counter()
    model = load(model_dir)
    load_ms = round((time.perf_counter() - t_load) * 1000.0, 2)

    results = []
    for item in manifest["items"]:
        wav_path = os.path.join(corpus_dir, item["wavRel"])
        t0 = time.perf_counter()
        try:
            if item["bucket"] == "B5_long_audio_stability":
                # Chunk >10m stream in 30s windows via temporary slice arrays to avoid OOM/context drift
                import tempfile
                sr, samples = read_wav_f32(wav_path)
                import numpy as np
                chunk_sec = 30.0
                chunk_n = int(sr * chunk_sec)
                seg_texts = []
                with tempfile.TemporaryDirectory() as td:
                    for idx, off in enumerate(range(0, len(samples), chunk_n)):
                        piece = samples[off : off + chunk_n]
                        tmp_wav = os.path.join(td, f"c{idx}.wav")
                        pcm16 = np.clip(piece * 32767.0, -32768, 32767).astype(np.int16)
                        with wave.open(tmp_wav, "wb") as wf:
                            wf.setnchannels(1)
                            wf.setsampwidth(2)
                            wf.setframerate(sr)
                            wf.writeframes(pcm16.tobytes())
                        out = model.generate(tmp_wav)
                        mx.synchronize()
                        txt = (getattr(out, "text", None) or str(out)).strip()
                        if txt:
                            seg_texts.append({
                                "start": round(off / sr, 3),
                                "end": round((off + len(piece)) / sr, 3),
                                "text": txt,
                            })
                joiner = "" if item["lang"] == "zh" else " "
                hyp = joiner.join(s["text"] for s in seg_texts)
                wall_ms = round((time.perf_counter() - t0) * 1000.0, 2)
                rtf = round((wall_ms / 1000.0) / max(0.001, item["durationSec"]), 4)
                results.append({
                    "id": item["id"],
                    "bucket": item["bucket"],
                    "status": "ok",
                    "hypothesis": hyp,
                    "wallMs": wall_ms,
                    "audioDurationSec": item["durationSec"],
                    "rtf": rtf,
                    "rssMb": peak_rss_mb(),
                    "segments": seg_texts,
                })
            else:
                out = model.generate(wav_path)
                mx.synchronize()
                hyp = (getattr(out, "text", None) or str(out)).strip()
                wall_ms = round((time.perf_counter() - t0) * 1000.0, 2)
                rtf = round((wall_ms / 1000.0) / max(0.001, item["durationSec"]), 4)
                results.append({
                    "id": item["id"],
                    "bucket": item["bucket"],
                    "status": "ok",
                    "hypothesis": hyp,
                    "wallMs": wall_ms,
                    "audioDurationSec": item["durationSec"],
                    "rtf": rtf,
                    "rssMb": peak_rss_mb(),
                })
        except Exception as exc:
            wall_ms = round((time.perf_counter() - t0) * 1000.0, 2)
            results.append({
                "id": item["id"],
                "bucket": item["bucket"],
                "status": "error",
                "hypothesis": None,
                "wallMs": wall_ms,
                "audioDurationSec": item["durationSec"],
                "rtf": None,
                "error": str(exc)[:240],
            })

    return {
        "engine": "qwen3_asr_06b_mlx",
        "ok": True,
        "loadMs": load_ms,
        "peakRssMb": peak_rss_mb(),
        "results": results,
    }


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--mode", required=True, choices=["sherpa-zipformer", "sherpa-whisper-lid", "mlx-qwen3-asr"])
    ap.add_argument("--manifest", required=True)
    ap.add_argument("--corpus-dir", required=True)
    ap.add_argument("--model-dir", required=True)
    ap.add_argument("--out", required=True)
    args = ap.parse_args()

    with open(args.manifest, "r", encoding="utf8") as f:
        manifest = json.load(f)

    if args.mode == "sherpa-zipformer":
        payload = run_sherpa_zipformer(manifest, args.corpus_dir, args.model_dir)
    elif args.mode == "sherpa-whisper-lid":
        payload = run_sherpa_whisper_lid(manifest, args.corpus_dir, args.model_dir)
    elif args.mode == "mlx-qwen3-asr":
        payload = run_mlx_qwen3_asr(manifest, args.corpus_dir, args.model_dir)
    else:
        raise ValueError(args.mode)

    with open(args.out, "w", encoding="utf8") as f:
        json.dump(payload, f, ensure_ascii=False, indent=2)
        f.write("\n")


if __name__ == "__main__":
    main()
