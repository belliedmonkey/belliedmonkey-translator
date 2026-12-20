#!/usr/bin/env python3
"""Quantize 6(+1) lineage-verified commercial-clean EU Piper VITS models to INT8,
benchmark Peak RSS / Footprint / RTF with DisableMemPattern + DisableCpuMemArena on ORT 1.28,
and evaluate Round-Trip WER using local Whisper Pack B v3.
"""

from __future__ import annotations

import json
import pathlib
import re
import subprocess
import sys
import unicodedata
from onnxruntime.quantization import QuantType, quantize_dynamic

WORKTREE = pathlib.Path(__file__).resolve().parents[3]
WORK = WORKTREE / ".local/w3t6-work"
PIPER_DIR = WORK / "piper_eu"
ESPEAK_DATA = WORKTREE / ".local/bel414-tts-work/kokoro/extracted/espeak-ng-data"
WHISPER_DIR = WORKTREE / ".local/bel450-packb-work/v3"
PIPER_BIN = WORK / "bench_piper_ort"
ASR_BIN = WORK / "score_asr"

sys.path.insert(0, str(WORKTREE / "eval/colab/whisper_8lang"))
import metrics_12lang as M  # noqa: E402

RE_RSS = re.compile(r"^\s*(\d+)\s+maximum resident set size$", re.M)
RE_FOOT = re.compile(r"^\s*(\d+)\s+peak memory footprint$", re.M)
RE_SUM = re.compile(r"SUMMARY n=(\d+) totalGenMs=([\d.]+) totalDur=([\d.]+)s avgRTF=([\d.]+)")
RE_LOAD = re.compile(r"LOADED voice=\S+ mode=\S+ hasSid=\d+ loadMs=([\d.]+) startFoot=([\d.]+)MB loadFoot=([\d.]+)MB loadRss=([\d.]+)MB")

# 5 sentences per language (first item for de/fr/es is verbatim from frozen model-tts-public-v1.json; rest CC0 conversational/prose)
EU_SENTENCES: dict[str, list[tuple[str, str]]] = {
    "de": [
        ("de-01-tts", "Verteiltes Lernen plant jede Wiederholung kurz vor dem Vergessen ein und stärkt den Wortschatz wirksamer als konzentriertes Pauken am Abend."),
        ("de-02", "Entschuldigung, können Sie mir sagen, von welchem Gleis der Schnellzug nach München abfährt?"),
        ("de-03", "Wir treffen uns morgen früh um acht Uhr am Haupteingang neben dem kleinen Buchladen."),
        ("de-04", "Das Wetter bleibt heute trocken und mild, aber am späten Abend zieht kalter Wind aus Norden auf."),
        ("de-05", "Bitte senden Sie das Protokoll der heutigen Besprechung noch vor Freitag an das gesamte Team."),
    ],
    "fr": [
        ("fr-01-tts", "La répétition espacée ajuste chaque révision selon la facilité de rappel et améliore la mémoire durable sans allonger le temps d'étude."),
        ("fr-02", "Excusez-moi, pourriez-vous me dire de quel quai part le train rapide pour Lyon?"),
        ("fr-03", "Nous allons préparer le compte rendu de la réunion cet après-midi avant de partir."),
        ("fr-04", "Le temps restera doux et ensoleillé aujourd'hui, avec quelques nuages légers en fin de journée."),
        ("fr-05", "Merci de vérifier votre adresse électronique afin de recevoir la confirmation de votre réservation."),
    ],
    "es": [
        ("es-01-tts", "La repetición espaciada programa cada repaso antes de olvidar la frase y retiene vocabulario técnico con sesiones breves de diez minutos."),
        ("es-02", "Disculpe, ¿podría decirme de qué andén sale el tren expreso hacia el aeropuerto?"),
        ("es-03", "Nos vemos mañana por la mañana en la entrada principal justo después del desayuno."),
        ("es-04", "El informe financiero incluye los resultados del último trimestre y las previsiones para el próximo año."),
        ("es-05", "Por favor, revise todos los documentos adjuntos antes de enviar su respuesta definitiva."),
    ],
    "it": [
        ("it-01", "La ripetizione dilazionata programma ogni ripasso prima di dimenticare la frase e rafforza la memoria a lungo termine."),
        ("it-02", "Mi scusi, potrebbe dirmi da quale binario parte il treno diretto per Firenze?"),
        ("it-03", "Ci incontriamo domani mattina davanti all'ingresso principale della stazione centrale."),
        ("it-04", "Il tempo oggi sarà sereno e piacevole, ma domani sera potrebbe piovere in montagna."),
        ("it-05", "Per favore inviate il riepilogo della riunione a tutti i colleghi entro venerdì pomeriggio."),
    ],
    "pt": [
        ("pt-01", "A repetição espaçada agenda cada revisão antes que a memória desapareça e melhora o aprendizado de vocabulário técnico."),
        ("pt-02", "Com licença, você poderia me dizer de qual plataforma sai o trem expresso para o aeroporto?"),
        ("pt-03", "Vamos nos encontrar amanhã cedo na entrada principal logo depois da conferência."),
        ("pt-04", "O tempo continuará ensolarado durante a tarde, mas a temperatura deve cair à noite."),
        ("pt-05", "Por favor, envie o resumo da reunião de hoje para toda a equipe antes de sexta-feira."),
    ],
    "ru": [
        ("ru-01", "Интервальное повторение планирует каждый повтор прямо перед забыванием и помогает надолго запомнить новые слова."),
        ("ru-02", "Извините, не подскажете, с какой платформы отправляется скорый поезд в аэропорт?"),
        ("ru-03", "Давайте встретимся завтра утром у главного входа сразу после окончания лекции."),
        ("ru-04", "Сегодня погода будет ясной и тёплой, но к вечеру ожидается прохладный ветер."),
        ("ru-05", "Пожалуйста, отправьте краткий отчёт о сегодняшней встрече всей команде до пятницы."),
    ],
}

VOICES = [
    ("de", "de_DE-thorsten-medium", "de"),
    ("fr", "fr_FR-mls-medium", "fr"),
    ("fr_siwis", "fr_FR-siwis-medium", "fr"),
    ("es", "es_ES-davefx-medium", "es"),
    ("it", "it_IT-paola-medium", "it"),
    ("pt", "pt_BR-faber-medium", "pt"),
    ("ru", "ru_RU-dmitri-medium", "ru"),
]


def parse_time_l(stderr: str) -> tuple[float, float]:
    m_rss = RE_RSS.search(stderr)
    m_foot = RE_FOOT.search(stderr)
    return (
        round(int(m_rss.group(1)) / 1048576.0, 2) if m_rss else -1.0,
        round(int(m_foot.group(1)) / 1048576.0, 2) if m_foot else -1.0,
    )


def write_phoneme_map(cfg: dict, out_path: pathlib.Path) -> None:
    pmap = cfg["phoneme_id_map"]
    with out_path.open("w", encoding="utf-8") as f:
        for k, ids in pmap.items():
            if not ids:
                continue
            f.write(f"{k.encode('utf-8').hex()}\t{ids[0]}\n")


def run_voice(tag: str, name: str, whisper_lang: str, ort_mode: str = "noarena", use_int8: bool = True) -> dict:
    vdir = PIPER_DIR / name
    fp32_onnx = vdir / f"{name}.onnx"
    int8_onnx = vdir / f"{name}.int8.onnx"
    cfg_path = vdir / f"{name}.onnx.json"
    cfg = json.loads(cfg_path.read_text(encoding="utf-8"))

    if use_int8 and not int8_onnx.exists():
        quantize_dynamic(str(fp32_onnx), str(int8_onnx), weight_type=QuantType.QUInt8)

    model_path = int8_onnx if use_int8 else fp32_onnx
    pmap_path = vdir / "phoneme_map.tsv"
    write_phoneme_map(cfg, pmap_path)

    jobs_path = vdir / f"jobs_{whisper_lang}.tsv"
    sents = EU_SENTENCES[whisper_lang]
    with jobs_path.open("w", encoding="utf-8") as f:
        for uid, txt in sents:
            f.write(f"{uid}\t{txt}\n")

    wav_dir = vdir / f"wav_{'int8' if use_int8 else 'fp32'}_{ort_mode}"
    wav_dir.mkdir(parents=True, exist_ok=True)

    inf = cfg.get("inference", {})
    noise_scale = str(inf.get("noise_scale", 0.5))
    length_scale = str(inf.get("length_scale", 1.0))
    noise_w = str(inf.get("noise_w", 0.333))
    sr = str(cfg["audio"]["sample_rate"])
    espeak_voice = cfg["espeak"]["voice"]
    sid = str(cfg.get("default_speaker_id", 0) if cfg.get("num_speakers", 1) > 1 else -1)

    cmd = [
        "/usr/bin/time", "-l",
        str(PIPER_BIN),
        str(model_path),
        str(ESPEAK_DATA),
        espeak_voice,
        str(pmap_path),
        sr,
        noise_scale,
        length_scale,
        noise_w,
        sid,
        ort_mode,
        str(jobs_path),
        str(wav_dir),
    ]
    proc = subprocess.run(cmd, capture_output=True, text=True, check=True)
    rss_mib, foot_mib = parse_time_l(proc.stderr)
    m_load = RE_LOAD.search(proc.stdout)
    m_sum = RE_SUM.search(proc.stdout)

    # Resample to 16k and score with Whisper Pack B v3
    w16 = vdir / f"wav16_{'int8' if use_int8 else 'fp32'}_{ort_mode}"
    w16.mkdir(parents=True, exist_ok=True)
    man = vdir / f"asr_manifest_{'int8' if use_int8 else 'fp32'}_{ort_mode}.tsv"
    with man.open("w", encoding="utf-8") as f:
        for uid, _ in sents:
            src_w = wav_dir / f"{uid}.wav"
            dst_w = w16 / f"{uid}.wav"
            subprocess.run(
                [
                    "ffmpeg", "-y", "-v", "error", "-i", str(src_w),
                    "-af", "apad=pad_dur=0.5", "-ar", "16000", "-ac", "1", str(dst_w),
                ],
                check=True,
            )
            f.write(f"{uid}\t{whisper_lang}\t{dst_w}\n")

    out_asr = vdir / f"whisper_v3_{'int8' if use_int8 else 'fp32'}_{ort_mode}.json"
    subprocess.run([str(ASR_BIN), "whisper", str(WHISPER_DIR), str(man), str(out_asr)], check=True)
    hyps_map = json.loads(out_asr.read_text(encoding="utf-8"))

    refs = [txt for _, txt in sents]
    hyps = [hyps_map.get(uid, "") for uid, _ in sents]
    wer_res = M.corpus_error_rate(whisper_lang, refs, hyps)

    row = {
        "tag": tag,
        "voice": name,
        "lang": whisper_lang,
        "precision": "int8" if use_int8 else "fp32",
        "ortMode": ort_mode,
        "fp32MiB": round(fp32_onnx.stat().st_size / 1048576.0, 2),
        "diskMiB": round(model_path.stat().st_size / 1048576.0, 2),
        "diskMB": round(model_path.stat().st_size / 1e6, 2),
        "loadMs": round(float(m_load.group(1)), 1) if m_load else None,
        "loadFootMiB": round(float(m_load.group(3)), 2) if m_load else None,
        "peakRssMiB": rss_mib,
        "peakFootprintMiB": foot_mib,
        "avgRTF": round(float(m_sum.group(4)), 4) if m_sum else None,
        "totalGenMs": round(float(m_sum.group(2)), 1) if m_sum else None,
        "totalDurSec": round(float(m_sum.group(3)), 2) if m_sum else None,
        "whisperV3": wer_res,
        "hyps": hyps_map,
    }
    print(
        f"[{tag:8s}] {name:24s} ({row['precision']}/{ort_mode:7s}) "
        f"disk={row['diskMiB']:5.2f}MiB ({row['diskMB']:5.2f}MB) "
        f"peakRSS={rss_mib:5.1f}MiB peakFoot={foot_mib:5.1f}MiB "
        f"RTF={row['avgRTF']:.4f} WER={wer_res['ratePct']:5.2f}% ({wer_res['errors']}/{wer_res['refUnits']})",
        flush=True,
    )
    return row


def main() -> int:
    results = []
    # 1. FP32 vs INT8 sanity check on de_DE-thorsten-medium (shrink) + noarena comparison
    results.append(run_voice("de_fp32", "de_DE-thorsten-medium", "de", ort_mode="shrink", use_int8=False))
    results.append(run_voice("de_noar", "de_DE-thorsten-medium", "de", ort_mode="noarena", use_int8=True))
    # 2. All 7 clean EU voices in INT8 with DisableMemPattern + arena_shrinkage="cpu:0" + ORT_ENABLE_BASIC
    for tag, name, wlang in VOICES:
        results.append(run_voice(tag, name, wlang, ort_mode="shrink", use_int8=True))

    out_path = WORK / "phase1_piper_eu_results.json"
    out_path.write_text(json.dumps(results, indent=2, ensure_ascii=False), encoding="utf-8")
    print(f"\nWrote {out_path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
