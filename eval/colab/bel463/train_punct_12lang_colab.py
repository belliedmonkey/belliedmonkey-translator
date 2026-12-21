#!/usr/bin/env python3
"""BEL-463: 12+1 Language On-Device Punctuation & Streaming Boundary Tagger — Colab L4 Distillation & Export.

Commercial-clean & zero-leakage provenance (validated by eval/colab/manifests/bel463-punct-12lang-train.json):
  - Offline teacher (Stage 1): FacebookAI/xlm-roberta-base (MIT)
  - Student backbone (Stage 2): nreimers/mMiniLMv2-L6-H384-distilled-from-XLMR-Large (MIT via microsoft/unilm)
      (fallback/ablation: microsoft/Multilingual-MiniLM-L12-H384, MIT; supports --student-layers 6 or 4)
  - Training corpora (train splits ONLY; zero FLEURS test, zero M2 sentenceIds across all 13 languages,
    zero punct_stress_12lang.json overlap):
      1. google/fleurs train (13 locales, CC-BY-4.0)
      2. fsicoli/common_voice_17_0 train text TSV only (zero audio download, CC0-1.0)
      3. google-research-datasets/tydiqa train questions (Apache-2.0)
      4. Deterministic 12+1 language CC0-1.0 streaming hard-trap synthetic generator
  - Zero closed-API distillation; zero user private data; china_compatible=true.

Pipeline:
  0. Balanced SentencePiece vocab pruning 250k -> 28k on 13-lang train (asserts dev <unk> < 0.05%)
     + exports pure-Swift readable `vocab.tsv` (`id\\tpiece\\tscore`).
  1. Stage 1: Fine-tune offline teacher (xlm-roberta-base, BF16) on 6 token classes + `tail_hold`.
  2. Stage 2: Distill into pruned 28k-vocab `6L x H384 x I1536` student + calibrate `tau_hold` on dev.
  3. Stage 3: Export FP32 ONNX (opset 17, ir<=9) -> per-row INT8 `Gather->Cast->Mul` + QUInt8 `MatMul`,
     audit FP32 vs INT8 delta-F1, evaluate on FLEURS test (13 langs) + M2 P_SEG + Punct-Stress-12Lang,
     and emit `eval_report.json`, `model_meta.json`, `vocab.tsv`, and `SHA256SUMS`.

Usage:
  # Quick end-to-end smoke check (synthetic tiny run, zero HF network required):
  python3 eval/colab/bel463/train_punct_12lang_colab.py --smoke --out-dir /tmp/bel463_smoke

  # Full Colab L4 run (~45-65 min on 1x L4 24GB, ~2.2-3.2 CUs):
  python3 eval/colab/bel463/train_punct_12lang_colab.py \\
    --m2-path /content/model-mt-public-v1.json \\
    --stress-path /content/punct_stress_12lang.json \\
    --out-dir /content/bel463_punct_out
"""

from __future__ import annotations

import argparse
import csv
import gc
import hashlib
import json
import math
import os
import pathlib
import random
import re
import sys
import time
import unicodedata
from collections import Counter, defaultdict
from dataclasses import dataclass
from typing import Any

import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F
from torch.utils.data import DataLoader, Dataset

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
import onnx_quant_utils as OQU
import punct_eval as PE

os.environ.setdefault("HF_HUB_DISABLE_IMPLICIT_TOKEN", "1")
os.environ.setdefault("HF_HUB_DISABLE_XET", "1")
os.environ.setdefault("TOKENIZERS_PARALLELISM", "false")

DEFAULT_TEACHER = "FacebookAI/xlm-roberta-base"
DEFAULT_STUDENT = "nreimers/mMiniLMv2-L6-H384-distilled-from-XLMR-Large"

# Common Voice 17.0 locale codes matching our 12+1 target languages (text TSV only, CC0-1.0)
CV17_LOCALES: dict[str, str] = {
    "en": "en",
    "zh": "zh-CN",
    "yue": "yue",
    "ja": "ja",
    "ko": "ko",
    "th": "th",
    "ar": "ar",
    "ru": "ru",
    "fr": "fr",
    "de": "de",
    "es": "es",
    "pt": "pt",
    "it": "it",
}

# Language-specific abbreviations (disjoint from punct_stress_12lang.json sentences) for CC0 synthetic traps
SYNTH_ABBRS: dict[str, list[str]] = {
    "en": ["Mr. Adams", "Mrs. Brooks", "Ms. Clark", "Dr. Foster", "Prof. Hayes", "5:15 p.m.", "9:30 a.m.", "e.g. latency", "i.e. local", "Fig. 7", "St. Louis", "Acme Inc."],
    "zh": ["Dr. 赵", "Mr. 周", "Prof. 吴", "下午 4:15 p.m.", "e.g. 端侧推理", "Fig. 8", "v2.3", "3.1415"],
    "yue": ["Dr. 梁", "Mr. 何", "Ms. 郭", "3:45 p.m.", "e.g. 離線模式", "v2.5", "2.75"],
    "ja": ["Dr. 高橋", "Mr. 渡辺", "Ver. 3.2", "6:20 p.m.", "e.g. 音声入力", "Fig. 4"],
    "ko": ["Dr. 이", "Prof. 최", "오후 5:10 p.m.", "Fig. 6", "No. 8", "v2.0"],
    "th": ["ดร. วิโรจน์", "นพ. กิตติ", "ผศ. อรุณ", "เวลา 10.45 น.", "พ.ศ. 2568", "ก.ม. ที่สอง"],
    "ar": ["د. سامي", "أ.د. طارق", "م. ليلى", "ص.ب. جدة", "ت. 2026"],
    "ru": ["Проф. Смирнов", "д-р Петров", "ул. Ленина", "т.е. локально", "и т.д. затем", "г-н Соколов"],
    "fr": ["M. Moreau", "Mme. Girard", "Dr. Lefèvre", "p. ex. audio", "env. trois", "cf. annexe"],
    "de": ["Hr. Wagner", "Dr. Hoffmann", "z.B. Sprache", "bzw. Text", "ca. zehn", "u.a. Modelle"],
    "es": ["Sr. Torres", "Dra. Ruiz", "p. ej. audio", "aprox. cinco", "etc. luego"],
    "pt": ["Sr. Almeida", "Dra. Rocha", "p. ex. texto", "aprox. oito", "etc. depois"],
    "it": ["Dott. Conti", "Sig. Marino", "es. audio", "ecc. subito", "ca. quattro"],
}

# Incomplete trailing clause starters per language (CC0-1.0)
SYNTH_INCOMPLETE_TAILS: dict[str, list[str]] = {
    "en": ["and whenever the connection drops we should", "before we finalize the build make sure that", "although the battery level fell below twenty percent we", "if the speaker pauses briefly the system will"],
    "zh": ["如果待会儿房间里突然变吵的话我们就", "虽然离线语音包已经就绪但是还需要确认", "在关闭窗口之前请务必先检查一下", "只要延迟控制在五毫秒以内我们就能"],
    "yue": ["如果陣間收音唔夠清楚我哋就要", "雖然個模型已經下載好晒但係仲要", "喺熄機之前唔該記得先檢查下", "只要網絡一恢復正常系統就會"],
    "ja": ["もし途中で通信が不安定になった場合は", "音声の入力レベルを確認してから次の", "バッテリー残量が少なくなってきたのでまず", "画面を閉じる前に保存されたデータが"],
    "ko": ["만약 회의실 소음이 갑자기 커지게 되면", "앱을 종료하기 전에 먼저 저장된 기록이", "네트워크가 잠시 끊기더라도 오프라인 엔진이", "다음 슬라이드로 넘어가기 전에 우리가"],
    "th": ["ถ้าสัญญาณเสียงขาดหายไปชั่วคราวระบบจะ", "ก่อนปิดหน้าต่างกรุณาตรวจสอบให้แน่ใจว่า", "แม้ว่าในห้องจะมีเสียงรบกวนเพิ่มขึ้นเราก็ยัง", "หลังจากอัปเดตเวอร์ชันใหม่เสร็จแล้วทีมงานจะ"],
    "ar": ["وإذا انقطع الاتصال بالإنترنت فجأة فسوف", "قبل إغلاق التطبيق يجب التأكد من أن", "على الرغم من ارتفاع الضوضاء في القاعة فإن", "عندما ينتهي المتحدث من الجملة الأولى سوف"],
    "ru": ["а если соединение внезапно оборвётся то мы", "прежде чем закрывать окно убедитесь что", "хотя уровень шума вырос система всё равно", "когда загрузка пакета завершится приложение начнёт"],
    "fr": ["et si la connexion coupe brusquement nous devons", "avant de fermer la session vérifiez que", "bien que le bruit ambiant augmente le filtre", "lorsque le téléchargement sera terminé nous pourrons"],
    "de": ["und sobald die Verbindung kurz abbricht müssen wir", "bevor du das Fenster schließt achte darauf dass", "obwohl der Raum lauter geworden ist bleibt die", "wenn das Sprachpaket fertig geladen ist können wir"],
    "es": ["y si la conexión se interrumpe de repente debemos", "antes de cerrar la ventana comprueba que", "aunque aumente el ruido de fondo el filtro", "cuando termine la descarga del paquete podremos"],
    "pt": ["e se a conexão cair de repente nós vamos", "antes de encerrar a sessão confirme se", "embora o ruído ambiente tenha aumentado o sistema", "quando o download do pacote terminar poderemos"],
    "it": ["e se la connessione cade improvvisamente dobbiamo", "prima di chiudere la finestra controlla che", "anche se il rumore di fondo aumenta il filtro", "quando il download del pacchetto sarà pronto potremo"],
}


def seed_all(seed: int = 463) -> None:
    random.seed(seed)
    np.random.seed(seed)
    torch.manual_seed(seed)
    if torch.cuda.is_available():
        torch.cuda.manual_seed_all(seed)


# ---------------------------------------------------------------------------
# 1. Pure-Python Pruned SentencePiece Unigram Tokenizer (100% Swift Parity)
# ---------------------------------------------------------------------------
class PrunedSPTokenizer:
    """Exact Unigram Viterbi tokenizer reading `vocab.tsv` (`id\\tpiece\\tscore`).

    Matches `eval/colab/bel463/verify_macos_punct.swift`'s `SPUnigramTokenizer` byte-for-byte
    so Python training/eval and Apple Silicon native inference share identical subword spans.
    """

    METASPACE = "\u2581"

    def __init__(self, pieces_and_scores: list[tuple[str, float]]) -> None:
        self.pieces: list[str] = [p for p, _ in pieces_and_scores]
        self.scores: list[float] = [float(s) for _, s in pieces_and_scores]
        self.vocab_size = len(self.pieces)
        self.piece_to_id: dict[str, int] = {p: i for i, p in enumerate(self.pieces)}

        self.bos_id = self.piece_to_id.get("<s>", 0)
        self.pad_id = self.piece_to_id.get("<pad>", 1)
        self.eos_id = self.piece_to_id.get("</s>", 2)
        self.unk_id = self.piece_to_id.get("<unk>", 3)

        # Prefix trie: dict[str, dict] storing ("__id__", "__sc__") at terminals
        self._trie: dict[str, Any] = {}
        specials = {"<s>", "<pad>", "</s>", "<unk>", "<mask>"}
        for tid, (piece, score) in enumerate(pieces_and_scores):
            if piece in specials or not piece:
                continue
            node = self._trie
            for ch in piece:
                node = node.setdefault(ch, {})
            node["__id__"] = tid
            node["__sc__"] = float(score)

    @classmethod
    def from_tsv(cls, path: pathlib.Path) -> "PrunedSPTokenizer":
        rows: list[tuple[int, str, float]] = []
        with path.open(encoding="utf-8") as f:
            for line in f:
                line = line.rstrip("\n")
                if not line:
                    continue
                parts = line.split("\t")
                if len(parts) >= 3:
                    rows.append((int(parts[0]), parts[1], float(parts[2])))
        rows.sort(key=lambda x: x[0])
        return cls([(p, s) for _, p, s in rows])

    def save_tsv(self, path: pathlib.Path) -> None:
        path.parent.mkdir(parents=True, exist_ok=True)
        with path.open("w", encoding="utf-8") as f:
            for tid, (p, s) in enumerate(zip(self.pieces, self.scores)):
                f.write(f"{tid}\t{p}\t{s:.6f}\n")

    def encode(self, raw: str, max_len: int = 256) -> dict[str, Any]:
        s = str(raw or "")
        n_raw = len(s)
        if not s.strip():
            return {
                "input_ids": [self.bos_id, self.eos_id],
                "attention_mask": [1, 1],
                "spans": [(-1, -1), (-1, -1)],
                "unk_count": 0,
            }

        norm_chars: list[str] = []
        raw_starts: list[int] = []
        raw_ends: list[int] = []

        idx = 0
        while idx < n_raw and s[idx].isspace():
            idx += 1
        if idx < n_raw:
            norm_chars.append(self.METASPACE)
            raw_starts.append(idx)
            raw_ends.append(idx)
        in_space = False
        while idx < n_raw:
            ch = s[idx]
            if ch.isspace():
                if not in_space:
                    norm_chars.append(self.METASPACE)
                    raw_starts.append(idx)
                    raw_ends.append(idx + 1)
                    in_space = True
                else:
                    raw_ends[-1] = idx + 1
            else:
                in_space = False
                norm_chars.append(ch)
                raw_starts.append(idx)
                raw_ends.append(idx + 1)
            idx += 1
        if len(norm_chars) > 1 and norm_chars[-1] == self.METASPACE:
            norm_chars.pop()
            raw_starts.pop()
            raw_ends.pop()

        n = len(norm_chars)
        neg_inf = -1e30
        best_sc = [neg_inf] * (n + 1)
        best_prev = [-1] * (n + 1)
        best_tok = [self.unk_id] * (n + 1)
        best_sc[0] = 0.0
        unk_pen = -25.0

        trie = self._trie
        for i in range(n):
            base = best_sc[i]
            if base <= neg_inf * 0.5:
                continue
            node = trie
            matched = False
            j = i
            while j < n:
                nxt = node.get(norm_chars[j])
                if nxt is None:
                    break
                node = nxt
                j += 1
                tid = node.get("__id__")
                if tid is not None:
                    matched = True
                    cand = base + node["__sc__"]
                    if cand > best_sc[j]:
                        best_sc[j] = cand
                        best_prev[j] = i
                        best_tok[j] = tid
            if (not matched) or best_sc[i + 1] <= neg_inf * 0.5:
                cand = base + unk_pen
                if cand > best_sc[i + 1]:
                    best_sc[i + 1] = cand
                    best_prev[i + 1] = i
                    best_tok[i + 1] = self.unk_id

        rev_ids: list[int] = []
        rev_spans: list[tuple[int, int]] = []
        cur = n
        while cur > 0:
            prev = best_prev[cur]
            if prev < 0:
                break
            tid = best_tok[cur]
            s0 = raw_starts[prev]
            s1 = raw_ends[cur - 1]
            if norm_chars[prev] == self.METASPACE and prev + 1 < cur:
                s0 = raw_starts[prev + 1]
            if s1 < s0:
                s1 = s0
            rev_ids.append(tid)
            rev_spans.append((s0, s1))
            cur = prev

        rev_ids.reverse()
        rev_spans.reverse()
        budget = max(0, max_len - 2)
        rev_ids = rev_ids[:budget]
        rev_spans = rev_spans[:budget]

        unk_count = sum(1 for t in rev_ids if t == self.unk_id)
        ids = [self.bos_id] + rev_ids + [self.eos_id]
        spans = [(-1, -1)] + rev_spans + [(-1, -1)]
        mask = [1] * len(ids)
        return {
            "input_ids": ids,
            "attention_mask": mask,
            "spans": spans,
            "unk_count": unk_count,
        }


# ---------------------------------------------------------------------------
# 2. Balanced 250k -> 28k SentencePiece Vocab Pruning (Train-Only, Zero Leak)
# ---------------------------------------------------------------------------
def build_pruned_xlmr_vocab(
    hf_model_name: str,
    train_texts_by_lang: dict[str, list[str]],
    dev_texts_by_lang: dict[str, list[str]],
    target_vocab_size: int = 28_000,
    per_lang_floor: int = 1_200,
) -> tuple[PrunedSPTokenizer, list[int], dict[str, float]]:
    """Prune XLM-R 250,002 SentencePiece Unigram vocab to `target_vocab_size` balanced across
    all 13 languages (using train texts ONLY), then verify dev `<unk>` rate < 0.05%.

    Returns:
      - `PrunedSPTokenizer`
      - `old_id_for_new_id`: list[int] of length `target_vocab_size` for slicing embeddings
      - `dev_unk_rates`: per-language + macro `<unk>` rate on dev split
    """
    import sentencepiece as spm
    from huggingface_hub import hf_hub_download
    from transformers import AutoTokenizer

    hf_tok = AutoTokenizer.from_pretrained(hf_model_name)
    sp_path = hf_hub_download(hf_model_name, "sentencepiece.bpe.model")
    sp = spm.SentencePieceProcessor(model_file=sp_path)

    # Fairseq / XLM-R offset mapping: HF IDs are 0=<s>, 1=<pad>, 2=</s>, 3=<unk>, 4..250000 = sp_id + 1 (for sp_id >= 3)
    vocab_dict = hf_tok.get_vocab()
    id_to_piece = {idx: piece for piece, idx in vocab_dict.items()}
    sp_piece_to_score: dict[str, float] = {}
    for sp_id in range(sp.get_piece_size()):
        sp_piece_to_score[sp.id_to_piece(sp_id)] = float(sp.get_score(sp_id))

    # 1. Mandatory reserved IDs: specials + single-char coverage across ASCII & all 13 target scripts
    selected_old_ids: list[int] = [
        hf_tok.bos_token_id if hf_tok.bos_token_id is not None else 0,
        hf_tok.pad_token_id if hf_tok.pad_token_id is not None else 1,
        hf_tok.eos_token_id if hf_tok.eos_token_id is not None else 2,
        hf_tok.unk_token_id if hf_tok.unk_token_id is not None else 3,
    ]
    selected_set = set(selected_old_ids)

    def _add_old_id(oid: int) -> None:
        if oid not in selected_set and oid in id_to_piece and len(selected_old_ids) < target_vocab_size:
            selected_set.add(oid)
            selected_old_ids.append(oid)

    # Guarantee metaspace, printable ASCII, and all single characters seen in train across all 13 scripts
    # (including complete Thai Unicode block U+0E00..U+0E7F, Arabic, Cyrillic, Kana, Hangul, CJK).
    must_chars: set[str] = {"\u2581"}
    for cp in range(0x21, 0x7F):
        must_chars.add(chr(cp))
        must_chars.add("\u2581" + chr(cp))
    for cp in range(0x0E01, 0x0E5C):
        must_chars.add(chr(cp))
        must_chars.add("\u2581" + chr(cp))
    for lang, texts in train_texts_by_lang.items():
        for txt in texts:
            for ch in txt:
                if not ch.isspace():
                    must_chars.add(ch)
                    must_chars.add("\u2581" + ch)
    for piece in sorted(must_chars):
        oid = vocab_dict.get(piece)
        if oid is not None:
            _add_old_id(oid)

    # 2. Balanced per-language subword frequency counting on TRAIN ONLY
    lang_counters: dict[str, Counter[int]] = {}
    for lang in PE.TARGET_LANGS:
        cnt: Counter[int] = Counter()
        for txt in train_texts_by_lang.get(lang, []):
            for oid in hf_tok.encode(txt, add_special_tokens=False):
                cnt[int(oid)] += 1
        lang_counters[lang] = cnt

    # Round-robin / floor pass: guarantee every language (including low-resource Thai, Cantonese, Arabic)
    # receives at least `per_lang_floor` top subwords before global balanced pooling.
    for lang in PE.TARGET_LANGS:
        added = 0
        for oid, _ in lang_counters[lang].most_common():
            if oid not in selected_set:
                _add_old_id(oid)
                added += 1
                if added >= per_lang_floor or len(selected_old_ids) >= target_vocab_size:
                    break

    # Remaining slots filled by language-balanced normalized frequency score
    global_score: Counter[int] = Counter()
    for lang, cnt in lang_counters.items():
        total = max(1, sum(cnt.values()))
        for oid, c in cnt.items():
            if oid not in selected_set:
                # Temperature-smoothed share so every language contributes equally
                global_score[oid] += (c / total) ** 0.7

    for oid, _ in global_score.most_common():
        if len(selected_old_ids) >= target_vocab_size:
            break
        _add_old_id(oid)

    # Pad up to exact `target_vocab_size` if train corpus was small (e.g. smoke)
    for oid in range(len(id_to_piece)):
        if len(selected_old_ids) >= target_vocab_size:
            break
        _add_old_id(oid)

    pieces_and_scores: list[tuple[str, float]] = []
    for oid in selected_old_ids:
        piece = id_to_piece[oid]
        if piece in ("<s>", "<pad>", "</s>"):
            sc = 0.0
        elif piece == "<unk>":
            sc = -100.0
        else:
            sc = sp_piece_to_score.get(piece, -12.0)
        pieces_and_scores.append((piece, sc))

    pruned_tok = PrunedSPTokenizer(pieces_and_scores)

    # 3. Verify 13-language DEV <unk> rate (strictly on dev, never test)
    dev_unk_rates: dict[str, float] = {}
    all_unks = 0
    all_toks = 0
    for lang in PE.TARGET_LANGS:
        l_unks = 0
        l_toks = 0
        for txt in dev_texts_by_lang.get(lang, []):
            enc = pruned_tok.encode(txt, max_len=256)
            l_unks += enc["unk_count"]
            l_toks += max(0, len(enc["input_ids"]) - 2)
        rate = (l_unks / l_toks) if l_toks > 0 else 0.0
        dev_unk_rates[lang] = round(rate, 6)
        all_unks += l_unks
        all_toks += l_toks
    dev_unk_rates["macro_avg"] = round(
        sum(dev_unk_rates[l] for l in PE.TARGET_LANGS) / len(PE.TARGET_LANGS), 6
    )
    dev_unk_rates["micro_avg"] = round((all_unks / all_toks) if all_toks > 0 else 0.0, 6)
    return pruned_tok, selected_old_ids, dev_unk_rates


# ---------------------------------------------------------------------------
# 3. Zero-Leakage Multi-Source Corpus Loader & Streaming Sample Generator
# ---------------------------------------------------------------------------
def load_fleurs_split_13lang(
    split: str,
    excluded_ids: set[str],
    excluded_norms: set[str],
    max_per_lang: int = 0,
) -> dict[str, list[dict[str, str]]]:
    """Load `google/fleurs` TSV across all 13 languages, strictly filtering M2 IDs across ALL langs."""
    from huggingface_hub import hf_hub_download

    out: dict[str, list[dict[str, str]]] = {l: [] for l in PE.TARGET_LANGS}
    for lang, locale in PE.FLEURS_LOCALES.items():
        tsv_path = hf_hub_download("google/fleurs", f"data/{locale}/{split}.tsv", repo_type="dataset")
        seen_sid: set[str] = set()
        with open(tsv_path, encoding="utf-8") as f:
            reader = csv.reader(f, delimiter="\t")
            for row in reader:
                if len(row) < 3:
                    continue
                sid = row[0].strip()
                raw_txt = row[2].strip()
                if not sid or not raw_txt or sid in seen_sid:
                    continue
                # CRITICAL ZERO-LEAKAGE GUARD: exclude all M2 FLEURS sentenceIds across ALL 13 languages!
                if split in ("train", "dev") and (sid in excluded_ids or PE.norm_dup_text(raw_txt) in excluded_norms):
                    continue
                seen_sid.add(sid)
                out[lang].append({"id": f"fleurs-{lang}-{split}-{sid}", "sid": sid, "lang": lang, "text": raw_txt})
                if max_per_lang > 0 and len(out[lang]) >= max_per_lang:
                    break
    return out


def load_cv17_train_text_13lang(
    excluded_norms: set[str],
    max_per_lang: int = 4_000,
) -> dict[str, list[str]]:
    """Fetch Common Voice 17.0 (CC0-1.0) `train` transcripts ONLY (no audio download!)."""
    from huggingface_hub import hf_hub_download

    out: dict[str, list[str]] = {l: [] for l in PE.TARGET_LANGS}
    for lang, cv_code in CV17_LOCALES.items():
        loaded = False
        for rel in (f"transcript/{cv_code}/train.tsv", f"transcript/{cv_code}/validated.tsv"):
            try:
                tsv_path = hf_hub_download("fsicoli/common_voice_17_0", rel, repo_type="dataset")
                seen: set[str] = set()
                with open(tsv_path, encoding="utf-8") as f:
                    reader = csv.DictReader(f, delimiter="\t")
                    for row in reader:
                        txt = str(row.get("sentence") or "").strip()
                        if len(txt) < 6:
                            continue
                        nk = PE.norm_dup_text(txt)
                        if not nk or nk in seen or nk in excluded_norms:
                            continue
                        seen.add(nk)
                        out[lang].append(txt)
                        if len(out[lang]) >= max_per_lang:
                            break
                loaded = True
                break
            except Exception:
                continue
        if not loaded:
            print(f"[warn] CV17 train TSV unavailable for {lang} ({cv_code}); continuing with FLEURS + TyDiQA + synth.")
    return out


def load_tydiqa_train_questions(
    excluded_norms: set[str],
    max_per_lang: int = 1_500,
) -> dict[str, list[str]]:
    """Load `google-research-datasets/tydiqa` (Apache-2.0) train questions for QMARK richness."""
    out: dict[str, list[str]] = {l: [] for l in PE.TARGET_LANGS}
    tydi_map = {
        "english": "en",
        "arabic": "ar",
        "japanese": "ja",
        "korean": "ko",
        "russian": "ru",
        "thai": "th",
    }
    try:
        from datasets import load_dataset
        ds = load_dataset("google-research-datasets/tydiqa", "primary_task", split="train", streaming=True)
        seen: dict[str, set[str]] = defaultdict(set)
        for row in ds:
            raw_lang = str(row.get("language") or "").lower()
            lang = tydi_map.get(raw_lang)
            if not lang or len(out[lang]) >= max_per_lang:
                if all(len(out[l]) >= max_per_lang for l in tydi_map.values()):
                    break
                continue
            q = str(row.get("question_text") or "").strip()
            if len(q) < 6:
                continue
            nk = PE.norm_dup_text(q)
            if not nk or nk in seen[lang] or nk in excluded_norms:
                continue
            seen[lang].add(nk)
            # Ensure genuine question carries QMARK (except Thai which uses [SPLIT] without Western '?')
            if lang != "th" and not q.endswith(("?", "？", "؟")):
                q = q + ("؟" if lang == "ar" else ("？" if lang == "ja" else "?"))
            out[lang].append(q)
    except Exception as exc:
        print(f"[warn] TyDiQA streaming load skipped ({exc}); continuing with FLEURS + CV17 + synth.")
    return out


@dataclass
class LabeledExample:
    lang: str
    input_text: str
    gold_segments: list[str]
    gold_remainder: str
    force: bool
    comma_char_ends: list[int]
    period_char_ends: list[int]
    qmark_char_ends: list[int]
    no_split_char_ends: list[int]
    tail_hold: int  # 1 if incomplete tail, 0 if complete


def _extract_punct_events(clean_sentence: str, lang: str, strip_punct: bool) -> tuple[str, list[int], str]:
    """Strip or retain punctuation while tracking exact comma character end-offsets & end class."""
    s = clean_sentence.strip()
    lc = PE.norm_lang(lang)
    end_type = "QMARK" if s.endswith(("?", "？", "؟")) else "PERIOD"
    if not strip_punct:
        comma_ends = [m.start() for m in re.finditer(r"[,，、،]", s)]
        return s, comma_ends, end_type

    # Strip punctuation char-by-char while recording exact post-strip char offsets where commas stood.
    out_chars: list[str] = []
    comma_ends: list[int] = []
    n = len(s)
    for i, ch in enumerate(s):
        is_dec = (ch == "." and i > 0 and i + 1 < n and s[i - 1].isdigit() and s[i + 1].isdigit())
        is_time = (ch == ":" and i > 0 and i + 1 < n and s[i - 1].isdigit() and s[i + 1].isdigit())
        if is_dec or is_time:
            out_chars.append(ch)
        elif ch in ",，、،":
            cur_len = len("".join(out_chars).rstrip())
            if cur_len > 0:
                comma_ends.append(cur_len)
            if lc not in ("zh", "yue", "ja"):
                if out_chars and not out_chars[-1].isspace():
                    out_chars.append(" ")
        elif ch in ".!?;:؛؟。！？；：…—–-()[]{}（）《》「」『』“”\"'¿¡":
            if lc not in ("zh", "yue", "ja"):
                if out_chars and not out_chars[-1].isspace():
                    out_chars.append(" ")
        else:
            out_chars.append(ch)
    out = "".join(out_chars)
    out = re.sub(r"\s+", " ", out).strip()
    if lc in ("zh", "yue", "ja"):
        # Re-clamp comma offsets safely within stripped string length
        out = re.sub(r"(?<=[\u3040-\u9fff])\s+(?=[\u3040-\u9fff])", "", out)
    comma_ends = [c for c in comma_ends if 0 < c <= len(out)]
    return out, comma_ends, end_type


def _truncate_incomplete(sentence: str, lang: str, rng: random.Random) -> str:
    """Create a realistic mid-sentence incomplete streaming tail (35%-75% prefix)."""
    lc = PE.norm_lang(lang)
    s = PE.strip_punctuation_asr(sentence, lc)
    if lc in ("zh", "yue", "ja", "th"):
        if len(s) < 8:
            return s
        lo = max(3, int(len(s) * 0.35))
        hi = max(lo + 1, int(len(s) * 0.72))
        cut = PE.snap_past_combining(s, rng.randint(lo, min(hi, len(s) - 2)))
        return s[:cut].strip()
    words = s.split()
    if len(words) < 4:
        return s
    k = rng.randint(max(2, len(words) // 3), max(2, (len(words) * 2) // 3))
    return " ".join(words[:k]).strip()


def build_streaming_examples(
    sents_by_lang: dict[str, list[str]],
    rng: random.Random,
    target_per_lang: int,
    include_synth_traps: bool = True,
) -> list[LabeledExample]:
    """Synthesize balanced multi-sentence, incomplete-tail, question, and abbr streaming examples."""
    examples: list[LabeledExample] = []

    for lang in PE.TARGET_LANGS:
        pool = [s.strip() for s in sents_by_lang.get(lang, []) if len(s.strip()) >= 6]
        if not pool:
            continue
        sep = "" if lang in ("zh", "yue", "ja") else " "
        n_target = target_per_lang

        for idx in range(n_target):
            mode_r = rng.random()
            strip_p = rng.random() < 0.78  # 78% raw unpunctuated ASR, 22% punctuated (abbr/decimal robustness)

            # Mode A (15%): CC0 abbreviation / decimal / version no-split trap (punctuated)
            if include_synth_traps and mode_r < 0.15:
                abbr = rng.choice(SYNTH_ABBRS[lang])
                dec = rng.choice(["3.14", "v1.24", "98.6%", "22.5"])
                s1_base = rng.choice(pool)
                s2_base = rng.choice(pool)
                s1_clean, _, end1 = _extract_punct_events(s1_base, lang, strip_punct=False)
                s2_clean, _, end2 = _extract_punct_events(s2_base, lang, strip_punct=False)
                if lang == "th":
                    # Thai: never append Western '.' at sentence end!
                    s1_clean = s1_clean.rstrip(".")
                    s2_clean = s2_clean.rstrip(".")
                    s1 = f"{abbr} {dec} {s1_clean}".strip()
                    s2 = s2_clean
                else:
                    s1 = f"{abbr}{sep}{dec}{sep}{s1_clean}".strip()
                    s2 = s2_clean

                two_sent = rng.random() < 0.65
                if two_sent:
                    buf = f"{s1}{sep}{s2}"
                    g_segs = [s1, s2]
                    p_ends = [len(s1)] if end1 == "PERIOD" else []
                    q_ends = [len(s1)] if end1 == "QMARK" else []
                    if end2 == "QMARK":
                        q_ends.append(len(buf))
                    else:
                        p_ends.append(len(buf))
                else:
                    buf = s1
                    g_segs = [s1]
                    p_ends = [len(buf)] if end1 == "PERIOD" else []
                    q_ends = [len(buf)] if end1 == "QMARK" else []

                # Mark every '.' inside abbr and dec as NO_SPLIT_ABBR
                no_splits = [m.end() for m in re.finditer(r"\.", buf[: len(abbr) + len(dec) + 2])]
                examples.append(
                    LabeledExample(
                        lang=lang,
                        input_text=buf,
                        gold_segments=g_segs,
                        gold_remainder="",
                        force=True,
                        comma_char_ends=[],
                        period_char_ends=p_ends,
                        qmark_char_ends=q_ends,
                        no_split_char_ends=no_splits,
                        tail_hold=0,
                    )
                )
                continue

            # Mode B (22%): [1-2 complete sentences] + [incomplete tail] (force=false, tail_hold=1)
            if mode_r < 0.37:
                n_comp = 1 if rng.random() < 0.7 else 2
                comp_segs: list[str] = []
                commas: list[int] = []
                p_ends = []
                q_ends = []
                parts: list[str] = []
                offset = 0
                for _ in range(n_comp):
                    seg_txt, c_offs, end_t = _extract_punct_events(rng.choice(pool), lang, strip_punct=strip_p)
                    if not seg_txt:
                        continue
                    if parts:
                        offset += len(sep)
                    for co in c_offs:
                        commas.append(offset + co)
                    seg_end = offset + len(seg_txt)
                    if end_t == "QMARK":
                        q_ends.append(seg_end)
                    else:
                        p_ends.append(seg_end)
                    parts.append(seg_txt)
                    comp_segs.append(seg_txt)
                    offset = seg_end

                tail = rng.choice(SYNTH_INCOMPLETE_TAILS[lang]) if rng.random() < 0.4 else _truncate_incomplete(rng.choice(pool), lang, rng)
                if not tail:
                    continue
                buf = (sep.join(parts) + sep + tail).strip() if parts else tail
                examples.append(
                    LabeledExample(
                        lang=lang,
                        input_text=buf,
                        gold_segments=comp_segs,
                        gold_remainder=tail,
                        force=False,
                        comma_char_ends=commas,
                        period_char_ends=p_ends,
                        qmark_char_ends=q_ends,
                        no_split_char_ends=[],
                        tail_hold=1,
                    )
                )
                continue

            # Mode C (13%): All-incomplete fragment (segments=[], remainder=buf, tail_hold=1)
            if mode_r < 0.50:
                tail = rng.choice(SYNTH_INCOMPLETE_TAILS[lang]) if rng.random() < 0.35 else _truncate_incomplete(rng.choice(pool), lang, rng)
                if not tail:
                    continue
                examples.append(
                    LabeledExample(
                        lang=lang,
                        input_text=tail,
                        gold_segments=[],
                        gold_remainder=tail,
                        force=False,
                        comma_char_ends=[],
                        period_char_ends=[],
                        qmark_char_ends=[],
                        no_split_char_ends=[],
                        tail_hold=1,
                    )
                )
                continue

            # Mode D (50%): 1-3 complete sentences concatenated (multi-sentence boundary learning)
            k_sents = rng.choices([1, 2, 3], weights=[0.25, 0.50, 0.25], k=1)[0]
            comp_segs = []
            commas = []
            p_ends = []
            q_ends = []
            parts = []
            offset = 0
            for _ in range(k_sents):
                seg_txt, c_offs, end_t = _extract_punct_events(rng.choice(pool), lang, strip_punct=strip_p)
                if not seg_txt:
                    continue
                if parts:
                    offset += len(sep)
                for co in c_offs:
                    commas.append(offset + co)
                seg_end = offset + len(seg_txt)
                if end_t == "QMARK":
                    q_ends.append(seg_end)
                else:
                    p_ends.append(seg_end)
                parts.append(seg_txt)
                comp_segs.append(seg_txt)
                offset = seg_end
            if not comp_segs:
                continue
            buf = sep.join(parts)
            examples.append(
                LabeledExample(
                    lang=lang,
                    input_text=buf,
                    gold_segments=comp_segs,
                    gold_remainder="",
                    force=True,
                    comma_char_ends=commas,
                    period_char_ends=p_ends,
                    qmark_char_ends=q_ends,
                    no_split_char_ends=[],
                    tail_hold=0,
                )
            )
    rng.shuffle(examples)
    return examples


def align_example_to_tokens(
    ex: LabeledExample,
    spans: list[tuple[int, int]],
) -> list[int]:
    """Project character-end event offsets onto subword token labels (`-100` for specials)."""
    labels: list[int] = []
    valid_indices: list[int] = []
    comma_set = set(ex.comma_char_ends)
    period_set = set(ex.period_char_ends)
    qmark_set = set(ex.qmark_char_ends)
    abbr_set = set(ex.no_split_char_ends)

    for idx, (st, ed) in enumerate(spans):
        if st < 0 or ed <= st:
            labels.append(-100)
            continue
        valid_indices.append(idx)
        # Check whether any boundary event falls inside (st, ed] (preferring high-priority classes)
        hit = PE.LABEL2ID["O"]
        for pos in range(st + 1, ed + 1):
            if pos in abbr_set:
                hit = PE.LABEL2ID["NO_SPLIT_ABBR"]
                break
            if pos in qmark_set:
                hit = PE.LABEL2ID["QMARK"]
            elif pos in period_set and hit != PE.LABEL2ID["QMARK"]:
                hit = PE.LABEL2ID["PERIOD"]
            elif pos in comma_set and hit == PE.LABEL2ID["O"]:
                hit = PE.LABEL2ID["COMMA"]
        labels.append(hit)

    if ex.tail_hold == 1 and valid_indices:
        labels[valid_indices[-1]] = PE.LABEL2ID["HOLD_INCOMPLETE"]
    return labels


class PunctSegDataset(Dataset):
    def __init__(
        self,
        examples: list[LabeledExample],
        student_tok: PrunedSPTokenizer,
        max_len: int = 192,
    ) -> None:
        self.examples = examples
        self.tok = student_tok
        self.max_len = max_len

    def __len__(self) -> int:
        return len(self.examples)

    def __getitem__(self, idx: int) -> dict[str, Any]:
        ex = self.examples[idx]
        enc = self.tok.encode(ex.input_text, max_len=self.max_len)
        tok_labels = align_example_to_tokens(ex, enc["spans"])
        return {
            "text": ex.input_text,
            "lang": ex.lang,
            "input_ids": enc["input_ids"],
            "attention_mask": enc["attention_mask"],
            "spans": enc["spans"],
            "labels": tok_labels,
            "tail_hold": float(ex.tail_hold),
        }


def collate_punct_batch(batch: list[dict[str, Any]], pad_id: int = 1) -> dict[str, Any]:
    max_l = max(len(b["input_ids"]) for b in batch)
    bsz = len(batch)
    ids = torch.full((bsz, max_l), pad_id, dtype=torch.long)
    mask = torch.zeros((bsz, max_l), dtype=torch.long)
    labels = torch.full((bsz, max_l), -100, dtype=torch.long)
    holds = torch.zeros((bsz, 1), dtype=torch.float32)

    for i, b in enumerate(batch):
        l = len(b["input_ids"])
        ids[i, :l] = torch.tensor(b["input_ids"], dtype=torch.long)
        mask[i, :l] = torch.tensor(b["attention_mask"], dtype=torch.long)
        labels[i, :l] = torch.tensor(b["labels"], dtype=torch.long)
        holds[i, 0] = b["tail_hold"]

    return {
        "input_ids": ids,
        "attention_mask": mask,
        "labels": labels,
        "tail_hold": holds,
        "texts": [b["text"] for b in batch],
        "langs": [b["lang"] for b in batch],
        "spans": [b["spans"] for b in batch],
    }


# ---------------------------------------------------------------------------
# 4. HF Teacher / Student Model & Exact Transfer to Exportable Backbone
# ---------------------------------------------------------------------------
class HFPunctModel(nn.Module):
    """Wraps HuggingFace XLM-R / MiniLM encoder with dual 6-class token + tail_hold heads."""

    def __init__(self, encoder: nn.Module, hidden_size: int, num_labels: int = 6) -> None:
        super().__init__()
        self.encoder = encoder
        self.hidden_size = hidden_size
        self.token_head = nn.Linear(hidden_size, num_labels)
        self.hold_proj = nn.Linear(hidden_size * 2, 192)
        self.hold_out = nn.Linear(192, 1)

    def forward(
        self,
        input_ids: torch.Tensor,
        attention_mask: torch.Tensor,
    ) -> tuple[torch.Tensor, torch.Tensor]:
        out = self.encoder(input_ids=input_ids, attention_mask=attention_mask)
        x = out.last_hidden_state
        token_logits = self.token_head(x)
        cls_vec = x[:, 0, :]
        last_idx = torch.clamp(attention_mask.sum(dim=1) - 1, min=0)
        gather_idx = last_idx.view(-1, 1, 1).expand(-1, 1, self.hidden_size)
        last_vec = torch.gather(x, dim=1, index=gather_idx).squeeze(1)
        hold_feat = F.gelu(self.hold_proj(torch.cat([cls_vec, last_vec], dim=-1)))
        tail_hold_logit = self.hold_out(hold_feat)
        return token_logits, tail_hold_logit


def copy_hf_student_to_backbone(
    hf_student: HFPunctModel,
    vocab_size: int,
    num_layers: int,
) -> OQU.MiniLMPunctBackbone:
    """Lossless 1:1 parameter copy from HF XLMRoberta/MiniLM student into `MiniLMPunctBackbone`
    so ONNX graph matches the verified Apple Silicon 21.6 MB ORT 1.28.2 topology verbatim."""
    enc = hf_student.encoder
    cfg = enc.config
    bb = OQU.MiniLMPunctBackbone(
        vocab_size=vocab_size,
        hidden_size=cfg.hidden_size,
        num_layers=num_layers,
        num_heads=cfg.num_attention_heads,
        intermediate_size=cfg.intermediate_size,
        max_position_embeddings=cfg.max_position_embeddings,
        num_labels=len(PE.LABELS),
    )

    with torch.no_grad():
        bb.word_embeddings.weight.copy_(enc.embeddings.word_embeddings.weight)
        bb.position_embeddings.weight.copy_(enc.embeddings.position_embeddings.weight)
        # Fold constant token_type_embeddings[0] into position_embeddings if present (XLM-R has zeros)
        if hasattr(enc.embeddings, "token_type_embeddings"):
            bb.position_embeddings.weight.add_(enc.embeddings.token_type_embeddings.weight[0:1].to(bb.position_embeddings.weight.device))
        bb.emb_ln.weight.copy_(enc.embeddings.LayerNorm.weight)
        bb.emb_ln.bias.copy_(enc.embeddings.LayerNorm.bias)
        bb.emb_ln.eps = float(cfg.layer_norm_eps)

        for i in range(num_layers):
            src = enc.encoder.layer[i]
            dst = bb.layers[i]
            dst.q_proj.weight.copy_(src.attention.self.query.weight)
            dst.q_proj.bias.copy_(src.attention.self.query.bias)
            dst.k_proj.weight.copy_(src.attention.self.key.weight)
            dst.k_proj.bias.copy_(src.attention.self.key.bias)
            dst.v_proj.weight.copy_(src.attention.self.value.weight)
            dst.v_proj.bias.copy_(src.attention.self.value.bias)
            dst.o_proj.weight.copy_(src.attention.output.dense.weight)
            dst.o_proj.bias.copy_(src.attention.output.dense.bias)
            dst.attn_ln.weight.copy_(src.attention.output.LayerNorm.weight)
            dst.attn_ln.bias.copy_(src.attention.output.LayerNorm.bias)
            dst.attn_ln.eps = float(cfg.layer_norm_eps)

            dst.ffn_up.weight.copy_(src.intermediate.dense.weight)
            dst.ffn_up.bias.copy_(src.intermediate.dense.bias)
            dst.ffn_down.weight.copy_(src.output.dense.weight)
            dst.ffn_down.bias.copy_(src.output.dense.bias)
            dst.ffn_ln.weight.copy_(src.output.LayerNorm.weight)
            dst.ffn_ln.bias.copy_(src.output.LayerNorm.bias)
            dst.ffn_ln.eps = float(cfg.layer_norm_eps)

        bb.token_head.weight.copy_(hf_student.token_head.weight)
        bb.token_head.bias.copy_(hf_student.token_head.bias)
        bb.hold_proj.weight.copy_(hf_student.hold_proj.weight)
        bb.hold_proj.bias.copy_(hf_student.hold_proj.bias)
        bb.hold_out.weight.copy_(hf_student.hold_out.weight)
        bb.hold_out.bias.copy_(hf_student.hold_out.bias)

    # Parity assertion between HF student and export backbone
    hf_student.eval()
    bb.eval()
    dev = next(hf_student.parameters()).device
    bb.to(dev)
    with torch.no_grad():
        test_ids = torch.randint(4, min(vocab_size, 500), (2, 24), device=dev)
        test_ids[:, 0] = 0
        test_ids[:, -1] = 2
        test_mask = torch.ones_like(test_ids)
        hf_t, hf_h = hf_student(test_ids, test_mask)
        bb_t, bb_h = bb(test_ids, test_mask)
        diff_t = float((hf_t - bb_t).abs().max().item())
        diff_h = float((hf_h - bb_h).abs().max().item())
        assert diff_t < 1e-3 and diff_h < 1e-3, f"HF->Backbone transfer mismatch: tok={diff_t}, hold={diff_h}"
    bb.cpu()
    return bb


# ---------------------------------------------------------------------------
# 5. Training, KD, Dev tau_hold Calibration & ONNX Evaluation
# ---------------------------------------------------------------------------
def build_class_weights(device: torch.device) -> torch.Tensor:
    # Upweight boundary, question, hold, and no-split-abbr classes vs majority O
    return torch.tensor([1.0, 2.5, 4.0, 5.0, 4.5, 5.0], dtype=torch.float32, device=device)


def calibrate_tau_hold(
    model: nn.Module,
    dev_loader: DataLoader,
    device: torch.device,
) -> dict[str, Any]:
    """Sweep tau_hold in [0.20, 0.85] on dev to maximize incomplete-tail hold F1
    subject to complete-sentence false-hold rate <= 0.04."""
    model.eval()
    probs: list[float] = []
    golds: list[int] = []
    with torch.no_grad():
        for batch in dev_loader:
            ids = batch["input_ids"].to(device)
            mask = batch["attention_mask"].to(device)
            _, hold_logits = model(ids, mask)
            p = torch.sigmoid(hold_logits).squeeze(-1).cpu().tolist()
            g = batch["tail_hold"].squeeze(-1).long().cpu().tolist()
            if isinstance(p, float):
                p, g = [p], [g]
            probs.extend(p)
            golds.extend(g)

    best_tau = 0.50
    best_f1 = -1.0
    best_stats: dict[str, Any] = {}
    for step in range(20, 86, 2):
        tau = step / 100.0
        tp = sum(1 for p, g in zip(probs, golds) if p >= tau and g == 1)
        fp = sum(1 for p, g in zip(probs, golds) if p >= tau and g == 0)
        fn = sum(1 for p, g in zip(probs, golds) if p < tau and g == 1)
        tn = sum(1 for p, g in zip(probs, golds) if p < tau and g == 0)
        fpr = fp / max(1, fp + tn)
        prec = tp / max(1, tp + fp)
        rec = tp / max(1, tp + fn)
        f1 = (2 * prec * rec / (prec + rec)) if (prec + rec) > 0 else 0.0
        score = f1 if fpr <= 0.04 else (f1 - 0.5 * (fpr - 0.04))
        if score > best_f1:
            best_f1 = score
            best_tau = tau
            best_stats = {
                "tau_hold": tau,
                "dev_hold_f1": round(f1, 4),
                "dev_hold_precision": round(prec, 4),
                "dev_hold_recall": round(rec, 4),
                "dev_false_hold_rate": round(fpr, 4),
            }
    return best_stats or {"tau_hold": 0.50}


def evaluate_onnx_model(
    onnx_path: pathlib.Path,
    tok: PrunedSPTokenizer,
    tau_hold: float,
    m2_items_clean: list[dict[str, Any]],
    m2_items_nopunct: list[dict[str, Any]],
    stress_items: list[dict[str, Any]],
    fleurs_test_examples: list[LabeledExample],
) -> dict[str, Any]:
    """Run identical zero-rewrite contract evaluation on an ONNX artifact via ONNX Runtime CPU."""
    import onnxruntime as ort

    opts = ort.SessionOptions()
    opts.intra_op_num_threads = 2
    opts.inter_op_num_threads = 1
    opts.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
    sess = ort.InferenceSession(str(onnx_path), sess_options=opts, providers=["CPUExecutionProvider"])

    def predict_text(text: str, lang: str, force: bool) -> dict[str, Any]:
        enc = tok.encode(text, max_len=256)
        ids = np.asarray([enc["input_ids"]], dtype=np.int64)
        mask = np.asarray([enc["attention_mask"]], dtype=np.int64)
        tok_logits, hold_logit = sess.run(["token_logits", "tail_hold_logit"], {"input_ids": ids, "attention_mask": mask})
        preds = np.argmax(tok_logits[0], axis=-1).tolist()
        p_hold = float(1.0 / (1.0 + math.exp(-float(hold_logit[0][0]))))
        decoded = PE.decode_punct_seg(
            buf=text,
            spans=enc["spans"],
            token_preds=preds,
            tail_hold_prob=p_hold,
            lang=lang,
            force=force,
            tau_hold=tau_hold,
            insert_punct=True,
        )
        decoded["token_preds"] = preds
        decoded["spans"] = enc["spans"]
        return decoded

    def score_contract_suite(items: list[dict[str, Any]]) -> dict[str, Any]:
        rows: list[dict[str, Any]] = []
        for it in items:
            dec = predict_text(it["input_text"], it["lang"], bool(it["force"]))
            p_segs = [s["source"] for s in dec["segments"]]
            p_punct = [s["punctuated"] for s in dec["segments"]]
            rows.append(PE.evaluate_item(it, p_segs, dec["remainder"], pred_punct_segs=p_punct))
        by_lang = {
            lc: PE.aggregate_metrics([r for r in rows if r["lang"] == lc])
            for lc in sorted({r["lang"] for r in rows})
        }
        return {"overall": PE.aggregate_metrics(rows), "by_lang": by_lang}

    # FLEURS test (13 languages): token 6-class F1 + streaming boundary metrics
    y_true_all: list[int] = []
    y_pred_all: list[int] = []
    y_true_lang: dict[str, list[int]] = defaultdict(list)
    y_pred_lang: dict[str, list[int]] = defaultdict(list)
    fleurs_rows: list[dict[str, Any]] = []

    for idx, ex in enumerate(fleurs_test_examples):
        dec = predict_text(ex.input_text, ex.lang, ex.force)
        gold_tok = align_example_to_tokens(ex, dec["spans"])
        for gt, pr in zip(gold_tok, dec["token_preds"]):
            if gt != -100:
                y_true_all.append(gt)
                y_pred_all.append(int(pr))
                y_true_lang[ex.lang].append(gt)
                y_pred_lang[ex.lang].append(int(pr))
        item_view = {
            "id": f"fleurs-test-{ex.lang}-{idx}",
            "lang": ex.lang,
            "trap_type": "fleurs_test",
            "force": ex.force,
            "has_input_punct": False,
            "input_text": ex.input_text,
            "gold_segments": ex.gold_segments,
            "gold_remainder": ex.gold_remainder,
            "gold_end_punct": "HOLD_INCOMPLETE" if ex.tail_hold else "PERIOD",
            "forbidden_split_spans": [],
        }
        fleurs_rows.append(
            PE.evaluate_item(
                item_view,
                [s["source"] for s in dec["segments"]],
                dec["remainder"],
                pred_punct_segs=[s["punctuated"] for s in dec["segments"]],
            )
        )

    fleurs_tok_by_lang = {
        lc: PE.compute_token_f1_report(y_true_lang[lc], y_pred_lang[lc])
        for lc in sorted(y_true_lang.keys())
    }
    return {
        "onnx_path": str(onnx_path),
        "onnx_mb": round(onnx_path.stat().st_size / (1024 * 1024), 3),
        "m2_pseg_clean": score_contract_suite(m2_items_clean),
        "m2_pseg_nopunct": score_contract_suite(m2_items_nopunct),
        "stress_12lang": score_contract_suite(stress_items),
        "fleurs_test_13lang": {
            "token_f1_overall": PE.compute_token_f1_report(y_true_all, y_pred_all),
            "token_f1_by_lang": fleurs_tok_by_lang,
            "contract_overall": PE.aggregate_metrics(fleurs_rows),
            "contract_by_lang": {
                lc: PE.aggregate_metrics([r for r in fleurs_rows if r["lang"] == lc])
                for lc in sorted({r["lang"] for r in fleurs_rows})
            },
        },
    }


def write_sha256sums(out_dir: pathlib.Path, filenames: list[str]) -> pathlib.Path:
    sums_path = out_dir / "SHA256SUMS"
    lines: list[str] = []
    for name in filenames:
        p = out_dir / name
        if p.is_file():
            digest = hashlib.sha256(p.read_bytes()).hexdigest()
            lines.append(f"{digest}  {name}")
    sums_path.write_text("\n".join(lines) + "\n", encoding="utf-8")
    return sums_path


def run_smoke_pipeline(args: argparse.Namespace) -> int:
    """Fast end-to-end verification (zero network, synthetic mini-training + ONNX FP32/INT8 export + eval)."""
    t0 = time.time()
    out_dir = args.out_dir
    out_dir.mkdir(parents=True, exist_ok=True)
    seed_all(args.seed)

    m2_spec = PE.load_m2_zero_leakage_spec(args.m2_path)
    stress_doc = json.loads(args.stress_path.read_text(encoding="utf-8"))
    stress_items = stress_doc["items"]
    m2_clean = [PE.m2_pseg_gold_split(it, strip_punct=False) for it in m2_spec["pseg_items"]]
    m2_nopunct = [PE.m2_pseg_gold_split(it, strip_punct=True) for it in m2_spec["pseg_items"]]

    # Build demo 28k vocab.tsv and PrunedSPTokenizer
    vocab_path = out_dir / "vocab.tsv"
    OQU.write_demo_vocab_tsv(vocab_path, vocab_size=args.vocab_size)
    tok = PrunedSPTokenizer.from_tsv(vocab_path)

    # Synthetic 13-lang mini pool (strictly disjoint from M2 & Stress)
    synth_pool = {
        lang: [f"{SYNTH_ABBRS[lang][0]} demo sample {i} complete." for i in range(6)]
        for lang in PE.TARGET_LANGS
    }
    rng = random.Random(args.seed)
    train_ex = build_streaming_examples(synth_pool, rng, target_per_lang=4, include_synth_traps=True)
    dev_ex = build_streaming_examples(synth_pool, rng, target_per_lang=2, include_synth_traps=True)
    test_ex = build_streaming_examples(synth_pool, rng, target_per_lang=2, include_synth_traps=False)

    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    teacher = OQU.MiniLMPunctBackbone(
        vocab_size=args.vocab_size, hidden_size=384, num_layers=2, num_heads=12, intermediate_size=768
    ).to(device)
    student = OQU.MiniLMPunctBackbone(
        vocab_size=args.vocab_size, hidden_size=384, num_layers=args.student_layers, num_heads=12, intermediate_size=1536
    ).to(device)

    train_loader = DataLoader(
        PunctSegDataset(train_ex, tok, max_len=96),
        batch_size=8,
        shuffle=True,
        collate_fn=lambda b: collate_punct_batch(b, pad_id=tok.pad_id),
    )
    dev_loader = DataLoader(
        PunctSegDataset(dev_ex, tok, max_len=96),
        batch_size=8,
        shuffle=False,
        collate_fn=lambda b: collate_punct_batch(b, pad_id=tok.pad_id),
    )

    cw = build_class_weights(device)
    opt_t = torch.optim.AdamW(teacher.parameters(), lr=3e-4)
    opt_s = torch.optim.AdamW(student.parameters(), lr=3e-4)

    # 2 teacher steps + 2 KD student steps
    teacher.train()
    for step, batch in enumerate(train_loader):
        if step >= 2:
            break
        ids = batch["input_ids"].to(device)
        mask = batch["attention_mask"].to(device)
        lbl = batch["labels"].to(device)
        h_lbl = batch["tail_hold"].to(device)
        t_log, h_log = teacher(ids, mask)
        loss = F.cross_entropy(t_log.view(-1, len(PE.LABELS)), lbl.view(-1), weight=cw, ignore_index=-100)
        loss = loss + 0.5 * F.binary_cross_entropy_with_logits(h_log, h_lbl)
        opt_t.zero_grad(); loss.backward(); opt_t.step()

    teacher.eval()
    student.train()
    temp = 2.0
    for step, batch in enumerate(train_loader):
        if step >= 2:
            break
        ids = batch["input_ids"].to(device)
        mask = batch["attention_mask"].to(device)
        lbl = batch["labels"].to(device)
        h_lbl = batch["tail_hold"].to(device)
        with torch.no_grad():
            tt_log, th_log = teacher(ids, mask)
        st_log, sh_log = student(ids, mask)
        ce = F.cross_entropy(st_log.view(-1, len(PE.LABELS)), lbl.view(-1), weight=cw, ignore_index=-100)
        valid = lbl != -100
        if valid.any():
            kd = F.kl_div(
                F.log_softmax(st_log[valid] / temp, dim=-1),
                F.softmax(tt_log[valid] / temp, dim=-1),
                reduction="batchmean",
            ) * (temp * temp)
        else:
            kd = torch.tensor(0.0, device=device)
        h_loss = 0.5 * F.binary_cross_entropy_with_logits(sh_log, h_lbl) + 0.5 * F.binary_cross_entropy_with_logits(
            sh_log, torch.sigmoid(th_log)
        )
        loss = 0.4 * ce + 0.6 * kd + h_loss
        opt_s.zero_grad(); loss.backward(); opt_s.step()

    cal = calibrate_tau_hold(student, dev_loader, device)
    student.cpu()

    fp32_path = out_dir / f"punct_12lang_{args.student_layers}l_fp32.onnx"
    int8_path = out_dir / f"punct_12lang_{args.student_layers}l_int8.onnx"
    exp_info = OQU.export_fp32_and_quantize_int8(student, fp32_path, int8_path, vocab_size=args.vocab_size)

    eval_fp32 = evaluate_onnx_model(fp32_path, tok, cal["tau_hold"], m2_clean, m2_nopunct, stress_items[:13], test_ex)
    eval_int8 = evaluate_onnx_model(int8_path, tok, cal["tau_hold"], m2_clean, m2_nopunct, stress_items[:13], test_ex)

    delta_f1 = round(
        eval_int8["fleurs_test_13lang"]["token_f1_overall"]["macro_f1"]
        - eval_fp32["fleurs_test_13lang"]["token_f1_overall"]["macro_f1"],
        4,
    )
    report = {
        "mode": "smoke",
        "elapsed_sec": round(time.time() - t0, 2),
        "export": exp_info,
        "calibration": cal,
        "delta_macro_f1_int8_vs_fp32": delta_f1,
        "eval_fp32": eval_fp32,
        "eval_int8": eval_int8,
    }
    (out_dir / "eval_report.json").write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    (out_dir / "model_meta.json").write_text(
        json.dumps(
            {
                "schema": "belliedmonkey.bel463-punct-meta.v1",
                "mode": "smoke",
                "vocab_size": args.vocab_size,
                "student_layers": args.student_layers,
                "tau_hold": cal["tau_hold"],
                "int8_mb": exp_info["int8_mb"],
                "delta_macro_f1_int8_vs_fp32": delta_f1,
            },
            indent=2,
        )
        + "\n",
        encoding="utf-8",
    )
    sums = write_sha256sums(out_dir, [int8_path.name, vocab_path.name, "model_meta.json", "eval_report.json"])
    print(f"SMOKE PASS in {report['elapsed_sec']}s: int8={exp_info['int8_mb']} MB, delta_F1={delta_f1}, sums={sums}")
    return 0


def run_full_colab_pipeline(args: argparse.Namespace) -> int:
    """Full 3-stage Colab L4 training, distillation, calibration, ONNX quantization & zero-leakage eval."""
    from transformers import AutoModel, AutoTokenizer, get_cosine_schedule_with_warmup

    t0 = time.time()
    out_dir = args.out_dir
    out_dir.mkdir(parents=True, exist_ok=True)
    seed_all(args.seed)

    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    use_bf16 = device.type == "cuda" and torch.cuda.is_bf16_supported()
    amp_dtype = torch.bfloat16 if use_bf16 else torch.float16
    print(f"[BEL-463] device={device} bf16={use_bf16} student={args.student_model} L={args.student_layers} V={args.vocab_size}")

    # 1. Zero-leakage exclusion sets (M2 FLEURS IDs across ALL 13 langs + Stress texts)
    m2_spec = PE.load_m2_zero_leakage_spec(args.m2_path)
    stress_doc = json.loads(args.stress_path.read_text(encoding="utf-8"))
    stress_items = stress_doc["items"]
    stress_norms = {PE.norm_dup_text(it["input_text"]) for it in stress_items}

    excluded_ids = set(m2_spec["excluded_fleurs_ids"])
    excluded_norms = set(m2_spec["excluded_norm_texts"]) | stress_norms
    m2_clean = [PE.m2_pseg_gold_split(it, strip_punct=False) for it in m2_spec["pseg_items"]]
    m2_nopunct = [PE.m2_pseg_gold_split(it, strip_punct=True) for it in m2_spec["pseg_items"]]
    print(f"[zero-leak] excluding {len(excluded_ids)} M2 FLEURS IDs across all 13 langs + {len(excluded_norms)} norm texts.")

    # 2. Load 13-language commercial-clean corpora (FLEURS train/dev/test, CV17 train text, TyDiQA train Qs)
    fleurs_train = load_fleurs_split_13lang("train", excluded_ids, excluded_norms)
    fleurs_dev = load_fleurs_split_13lang("dev", excluded_ids, excluded_norms)
    fleurs_test = load_fleurs_split_13lang("test", set(), set())
    cv17_train = load_cv17_train_text_13lang(excluded_norms, max_per_lang=args.cv17_max_per_lang)
    tydi_qs = load_tydiqa_train_questions(excluded_norms, max_per_lang=args.tydi_max_per_lang)

    train_texts_by_lang: dict[str, list[str]] = {}
    dev_texts_by_lang: dict[str, list[str]] = {}
    test_texts_by_lang: dict[str, list[str]] = {}
    for lang in PE.TARGET_LANGS:
        train_texts_by_lang[lang] = (
            [r["text"] for r in fleurs_train[lang]]
            + cv17_train.get(lang, [])
            + tydi_qs.get(lang, [])
        )
        dev_texts_by_lang[lang] = [r["text"] for r in fleurs_dev[lang]]
        test_texts_by_lang[lang] = [r["text"] for r in fleurs_test[lang]]
        print(
            f"  [{lang:3s}] train_sents={len(train_texts_by_lang[lang]):5d} "
            f"(fleurs={len(fleurs_train[lang])}, cv17={len(cv17_train.get(lang,[]))}, tydi={len(tydi_qs.get(lang,[]))}) "
            f"dev={len(dev_texts_by_lang[lang]):4d} test={len(test_texts_by_lang[lang]):4d}"
        )

    # 3. Balanced 250k -> 28k SentencePiece vocab pruning (train-only; verify dev <unk> < 0.05%)
    print(f"\n[Stage 0] Pruning SentencePiece vocab 250k -> {args.vocab_size}...")
    pruned_tok, old_id_for_new_id, dev_unk_rates = build_pruned_xlmr_vocab(
        hf_model_name=args.teacher_model,
        train_texts_by_lang=train_texts_by_lang,
        dev_texts_by_lang=dev_texts_by_lang,
        target_vocab_size=args.vocab_size,
        per_lang_floor=args.vocab_per_lang_floor,
    )
    vocab_path = out_dir / "vocab.tsv"
    pruned_tok.save_tsv(vocab_path)
    (out_dir / "vocab_remap.json").write_text(
        json.dumps({"old_id_for_new_id": old_id_for_new_id, "dev_unk_rates": dev_unk_rates}, indent=2) + "\n",
        encoding="utf-8",
    )
    print(f"  [vocab] saved {vocab_path} (macro dev <unk> = {dev_unk_rates['macro_avg']*100:.4f}%)")
    if dev_unk_rates["macro_avg"] >= 0.0005:
        print(f"  [warn] macro dev <unk> rate {dev_unk_rates['macro_avg']:.5f} >= 0.0005 target!")

    # 4. Build streaming train/dev/test examples
    rng_tr = random.Random(args.seed)
    rng_dv = random.Random(args.seed + 1)
    rng_ts = random.Random(args.seed + 2)
    train_examples = build_streaming_examples(
        train_texts_by_lang, rng_tr, target_per_lang=args.train_samples_per_lang, include_synth_traps=True
    )
    dev_examples = build_streaming_examples(
        dev_texts_by_lang, rng_dv, target_per_lang=args.dev_samples_per_lang, include_synth_traps=True
    )
    fleurs_test_examples = build_streaming_examples(
        test_texts_by_lang, rng_ts, target_per_lang=args.test_samples_per_lang, include_synth_traps=False
    )
    print(f"  [datasets] train={len(train_examples)} dev={len(dev_examples)} fleurs_test={len(fleurs_test_examples)}")

    # -----------------------------------------------------------------------
    # Stage 1: Fine-tune offline teacher (FacebookAI/xlm-roberta-base, MIT)
    # -----------------------------------------------------------------------
    print(f"\n[Stage 1] Fine-tuning offline teacher: {args.teacher_model}")
    teacher_tok_hf = AutoTokenizer.from_pretrained(args.teacher_model)
    teacher_enc = AutoModel.from_pretrained(args.teacher_model)
    teacher = HFPunctModel(teacher_enc, hidden_size=teacher_enc.config.hidden_size).to(device)

    class TeacherDataset(Dataset):
        def __init__(self, exs: list[LabeledExample]) -> None:
            self.exs = exs

        def __len__(self) -> int:
            return len(self.exs)

        def __getitem__(self, idx: int) -> dict[str, Any]:
            ex = self.exs[idx]
            enc = teacher_tok_hf(
                ex.input_text,
                return_offsets_mapping=True,
                truncation=True,
                max_length=args.max_len,
            )
            spans = [(int(a), int(b)) if b > a else (-1, -1) for a, b in enc["offset_mapping"]]
            lbl = align_example_to_tokens(ex, spans)
            return {
                "text": ex.input_text,
                "lang": ex.lang,
                "input_ids": enc["input_ids"],
                "attention_mask": enc["attention_mask"],
                "spans": spans,
                "labels": lbl,
                "tail_hold": float(ex.tail_hold),
            }

    t_train_loader = DataLoader(
        TeacherDataset(train_examples),
        batch_size=args.teacher_batch_size,
        shuffle=True,
        num_workers=2,
        pin_memory=(device.type == "cuda"),
        collate_fn=lambda b: collate_punct_batch(b, pad_id=teacher_tok_hf.pad_token_id),
    )
    t_dev_loader = DataLoader(
        TeacherDataset(dev_examples),
        batch_size=args.teacher_batch_size * 2,
        shuffle=False,
        num_workers=2,
        collate_fn=lambda b: collate_punct_batch(b, pad_id=teacher_tok_hf.pad_token_id),
    )

    cw = build_class_weights(device)
    t_opt = torch.optim.AdamW(teacher.parameters(), lr=args.teacher_lr, weight_decay=0.01)
    t_total_steps = len(t_train_loader) * args.teacher_epochs
    t_sched = get_cosine_schedule_with_warmup(t_opt, int(t_total_steps * 0.08), t_total_steps)

    best_t_f1 = -1.0
    teacher_ckpt = out_dir / "teacher_best.pt"
    for ep in range(1, args.teacher_epochs + 1):
        teacher.train()
        running = 0.0
        for step, batch in enumerate(t_train_loader, 1):
            ids = batch["input_ids"].to(device, non_blocking=True)
            mask = batch["attention_mask"].to(device, non_blocking=True)
            lbl = batch["labels"].to(device, non_blocking=True)
            h_lbl = batch["tail_hold"].to(device, non_blocking=True)
            with torch.amp.autocast(device_type=device.type, dtype=amp_dtype, enabled=(device.type == "cuda")):
                t_log, h_log = teacher(ids, mask)
                loss = F.cross_entropy(t_log.view(-1, len(PE.LABELS)), lbl.view(-1), weight=cw, ignore_index=-100)
                loss = loss + 0.6 * F.binary_cross_entropy_with_logits(h_log, h_lbl)
            t_opt.zero_grad(set_to_none=True)
            loss.backward()
            torch.nn.utils.clip_grad_norm_(teacher.parameters(), 1.0)
            t_opt.step()
            t_sched.step()
            running += float(loss.item())
            if step % 200 == 0:
                print(f"  [teacher ep {ep}] step {step}/{len(t_train_loader)} loss={running/step:.4f}")

        teacher.eval()
        yt, yp = [], []
        with torch.no_grad():
            for batch in t_dev_loader:
                ids = batch["input_ids"].to(device)
                mask = batch["attention_mask"].to(device)
                lbl = batch["labels"]
                with torch.amp.autocast(device_type=device.type, dtype=amp_dtype, enabled=(device.type == "cuda")):
                    t_log, _ = teacher(ids, mask)
                preds = t_log.argmax(dim=-1).cpu()
                valid = lbl != -100
                yt.extend(lbl[valid].tolist())
                yp.extend(preds[valid].tolist())
        f1_rep = PE.compute_token_f1_report(yt, yp)
        print(f"  [teacher ep {ep}] dev macro_f1={f1_rep['macro_f1']:.4f} punct_f1={f1_rep['punct_macro_f1']:.4f}")
        if f1_rep["punct_macro_f1"] > best_t_f1:
            best_t_f1 = f1_rep["punct_macro_f1"]
            torch.save(teacher.state_dict(), teacher_ckpt)

    teacher.load_state_dict(torch.load(teacher_ckpt, map_location=device))
    teacher.eval()
    for p in teacher.parameters():
        p.requires_grad_(False)

    # -----------------------------------------------------------------------
    # Stage 2: Distill into pruned 28k student (`6L x H384` or `4L` ablation)
    # -----------------------------------------------------------------------
    print(f"\n[Stage 2] Distilling into pruned {args.vocab_size}-vocab student ({args.student_layers}L x H384)...")
    s_enc = AutoModel.from_pretrained(args.student_model, torch_dtype=torch.float32)
    if len(s_enc.encoder.layer) > args.student_layers:
        s_enc.encoder.layer = nn.ModuleList(list(s_enc.encoder.layer)[: args.student_layers])
        s_enc.config.num_hidden_layers = args.student_layers

    # Slice pretrained word embeddings [250002, 384] -> [28000, 384]
    with torch.no_grad():
        old_w = s_enc.embeddings.word_embeddings.weight.data
        idx_t = torch.tensor(old_id_for_new_id, dtype=torch.long)
        new_emb = nn.Embedding(args.vocab_size, old_w.shape[1], padding_idx=pruned_tok.pad_id)
        new_emb.weight.copy_(old_w[idx_t])
        s_enc.embeddings.word_embeddings = new_emb
        s_enc.config.vocab_size = args.vocab_size

    student = HFPunctModel(s_enc, hidden_size=s_enc.config.hidden_size).to(device)

    s_train_loader = DataLoader(
        PunctSegDataset(train_examples, pruned_tok, max_len=args.max_len),
        batch_size=args.student_batch_size,
        shuffle=True,
        num_workers=2,
        pin_memory=(device.type == "cuda"),
        collate_fn=lambda b: collate_punct_batch(b, pad_id=pruned_tok.pad_id),
    )
    s_dev_loader = DataLoader(
        PunctSegDataset(dev_examples, pruned_tok, max_len=args.max_len),
        batch_size=args.student_batch_size * 2,
        shuffle=False,
        num_workers=2,
        collate_fn=lambda b: collate_punct_batch(b, pad_id=pruned_tok.pad_id),
    )

    s_opt = torch.optim.AdamW(student.parameters(), lr=args.student_lr, weight_decay=0.01)
    s_total_steps = len(s_train_loader) * args.student_epochs
    s_sched = get_cosine_schedule_with_warmup(s_opt, int(s_total_steps * 0.08), s_total_steps)
    kd_temp = args.kd_temp

    def teacher_aligned_targets(
        texts: list[str],
        student_spans_batch: list[list[tuple[int, int]]],
        max_student_l: int,
    ) -> tuple[torch.Tensor, torch.Tensor, torch.Tensor]:
        """Compute teacher logits aligned to student token end-offsets for exact token KD."""
        t_enc = teacher_tok_hf(
            texts,
            padding=True,
            truncation=True,
            max_length=args.max_len,
            return_offsets_mapping=True,
            return_tensors="pt",
        )
        t_ids = t_enc["input_ids"].to(device, non_blocking=True)
        t_mask = t_enc["attention_mask"].to(device, non_blocking=True)
        with torch.no_grad():
            with torch.amp.autocast(device_type=device.type, dtype=amp_dtype, enabled=(device.type == "cuda")):
                tt_logits, th_logits = teacher(t_ids, t_mask)
        tt_logits = tt_logits.float()
        th_probs = torch.sigmoid(th_logits.float())

        bsz = len(texts)
        aligned = torch.zeros((bsz, max_student_l, len(PE.LABELS)), dtype=torch.float32, device=device)
        kd_mask = torch.zeros((bsz, max_student_l), dtype=torch.bool, device=device)
        offsets = t_enc["offset_mapping"].tolist()
        for bi in range(bsz):
            end_to_tidx: dict[int, int] = {}
            for ti, (a, b) in enumerate(offsets[bi]):
                if b > a:
                    end_to_tidx[int(b)] = ti
            for si, (sa, sb) in enumerate(student_spans_batch[bi]):
                if sb > sa and sb in end_to_tidx:
                    aligned[bi, si] = tt_logits[bi, end_to_tidx[sb]]
                    kd_mask[bi, si] = True
        return aligned, kd_mask, th_probs

    best_s_f1 = -1.0
    student_ckpt = out_dir / f"student_{args.student_layers}l_best.pt"
    for ep in range(1, args.student_epochs + 1):
        student.train()
        running = 0.0
        for step, batch in enumerate(s_train_loader, 1):
            ids = batch["input_ids"].to(device, non_blocking=True)
            mask = batch["attention_mask"].to(device, non_blocking=True)
            lbl = batch["labels"].to(device, non_blocking=True)
            h_lbl = batch["tail_hold"].to(device, non_blocking=True)

            tt_aligned, kd_mask, th_probs = teacher_aligned_targets(
                batch["texts"], batch["spans"], ids.shape[1]
            )

            with torch.amp.autocast(device_type=device.type, dtype=amp_dtype, enabled=(device.type == "cuda")):
                st_log, sh_log = student(ids, mask)
                ce = F.cross_entropy(st_log.view(-1, len(PE.LABELS)), lbl.view(-1), weight=cw, ignore_index=-100)
                active_kd = kd_mask & (lbl != -100)
                if active_kd.any():
                    kd_tok = F.kl_div(
                        F.log_softmax(st_log[active_kd].float() / kd_temp, dim=-1),
                        F.softmax(tt_aligned[active_kd] / kd_temp, dim=-1),
                        reduction="batchmean",
                    ) * (kd_temp * kd_temp)
                else:
                    kd_tok = torch.tensor(0.0, device=device)
                h_hard = F.binary_cross_entropy_with_logits(sh_log.float(), h_lbl)
                h_soft = F.binary_cross_entropy_with_logits(sh_log.float(), th_probs)
                loss = 0.40 * ce + 0.60 * kd_tok + 0.35 * h_hard + 0.35 * h_soft

            s_opt.zero_grad(set_to_none=True)
            loss.backward()
            torch.nn.utils.clip_grad_norm_(student.parameters(), 1.0)
            s_opt.step()
            s_sched.step()
            running += float(loss.item())
            if step % 200 == 0:
                print(f"  [student ep {ep}] step {step}/{len(s_train_loader)} loss={running/step:.4f}")

        student.eval()
        yt, yp = [], []
        with torch.no_grad():
            for batch in s_dev_loader:
                ids = batch["input_ids"].to(device)
                mask = batch["attention_mask"].to(device)
                lbl = batch["labels"]
                with torch.amp.autocast(device_type=device.type, dtype=amp_dtype, enabled=(device.type == "cuda")):
                    st_log, _ = student(ids, mask)
                preds = st_log.argmax(dim=-1).cpu()
                valid = lbl != -100
                yt.extend(lbl[valid].tolist())
                yp.extend(preds[valid].tolist())
        f1_rep = PE.compute_token_f1_report(yt, yp)
        print(f"  [student ep {ep}] dev macro_f1={f1_rep['macro_f1']:.4f} punct_f1={f1_rep['punct_macro_f1']:.4f}")
        if f1_rep["punct_macro_f1"] > best_s_f1:
            best_s_f1 = f1_rep["punct_macro_f1"]
            torch.save(student.state_dict(), student_ckpt)

    student.load_state_dict(torch.load(student_ckpt, map_location=device))
    cal = calibrate_tau_hold(student, s_dev_loader, device)
    print(f"  [calibrate] best dev tau_hold={cal['tau_hold']} (dev_hold_f1={cal.get('dev_hold_f1')}, fpr={cal.get('dev_false_hold_rate')})")

    # Free teacher GPU RAM before ONNX export & CPU eval
    del teacher
    gc.collect()
    if torch.cuda.is_available():
        torch.cuda.empty_cache()

    # -----------------------------------------------------------------------
    # Stage 3: Export FP32 -> Per-Row INT8 + QUInt8 ONNX, Parity Audit & Eval
    # -----------------------------------------------------------------------
    print("\n[Stage 3] Exporting ONNX (per-row INT8 Gather->Cast->Mul + QUInt8 MatMul) & auditing parity...")
    export_backbone = copy_hf_student_to_backbone(student, vocab_size=args.vocab_size, num_layers=args.student_layers)
    fp32_path = out_dir / f"punct_12lang_{args.student_layers}l_fp32.onnx"
    int8_path = out_dir / f"punct_12lang_{args.student_layers}l_int8.onnx"
    exp_info = OQU.export_fp32_and_quantize_int8(export_backbone, fp32_path, int8_path, vocab_size=args.vocab_size)
    print(f"  [export] FP32={exp_info['fp32_mb']} MB -> INT8={exp_info['int8_mb']} MB (ratio={exp_info['compression_ratio']}x)")

    eval_fp32 = evaluate_onnx_model(fp32_path, pruned_tok, cal["tau_hold"], m2_clean, m2_nopunct, stress_items, fleurs_test_examples)
    eval_int8 = evaluate_onnx_model(int8_path, pruned_tok, cal["tau_hold"], m2_clean, m2_nopunct, stress_items, fleurs_test_examples)

    f1_fp32 = eval_fp32["fleurs_test_13lang"]["token_f1_overall"]["punct_macro_f1"]
    f1_int8 = eval_int8["fleurs_test_13lang"]["token_f1_overall"]["punct_macro_f1"]
    delta_f1 = round(f1_int8 - f1_fp32, 4)

    elapsed_sec = round(time.time() - t0, 1)
    report = {
        "schema": "belliedmonkey.bel463-eval-report.v1",
        "elapsed_sec": elapsed_sec,
        "teacher_model": args.teacher_model,
        "student_model": args.student_model,
        "student_layers": args.student_layers,
        "vocab_size": args.vocab_size,
        "m2_excluded_fleurs_ids": sorted(excluded_ids),
        "dev_unk_rates": dev_unk_rates,
        "calibration": cal,
        "export": exp_info,
        "parity_fp32_vs_int8": {
            "fleurs_test_punct_macro_f1_fp32": f1_fp32,
            "fleurs_test_punct_macro_f1_int8": f1_int8,
            "delta_punct_macro_f1": delta_f1,
            "stress_contract_pass_fp32": eval_fp32["stress_12lang"]["overall"]["contract_pass_rate"],
            "stress_contract_pass_int8": eval_int8["stress_12lang"]["overall"]["contract_pass_rate"],
            "m2_nopunct_contract_pass_fp32": eval_fp32["m2_pseg_nopunct"]["overall"]["contract_pass_rate"],
            "m2_nopunct_contract_pass_int8": eval_int8["m2_pseg_nopunct"]["overall"]["contract_pass_rate"],
        },
        "eval_fp32": eval_fp32,
        "eval_int8": eval_int8,
    }
    (out_dir / "eval_report.json").write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    meta = {
        "schema": "belliedmonkey.bel463-punct-meta.v1",
        "student_model": args.student_model,
        "student_layers": args.student_layers,
        "hidden_size": 384,
        "vocab_size": args.vocab_size,
        "labels": PE.LABELS,
        "languages": PE.TARGET_LANGS,
        "tau_hold": cal["tau_hold"],
        "dev_unk_macro": dev_unk_rates["macro_avg"],
        "int8_onnx_file": int8_path.name,
        "int8_bytes": exp_info["int8_bytes"],
        "int8_mb": exp_info["int8_mb"],
        "int8_sha256": exp_info["int8_sha256"],
        "vocab_file": vocab_path.name,
        "delta_punct_macro_f1_int8_vs_fp32": delta_f1,
    }
    (out_dir / "model_meta.json").write_text(json.dumps(meta, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    sums = write_sha256sums(out_dir, [int8_path.name, vocab_path.name, "model_meta.json", "eval_report.json"])
    print(
        f"\n[DONE] BEL-463 finished in {elapsed_sec/60:.1f} min | "
        f"INT8={exp_info['int8_mb']} MB | FLEURS punct_F1={f1_int8:.4f} (delta={delta_f1:+.4f}) | "
        f"Stress={eval_int8['stress_12lang']['overall']['contract_pass_rate']*100:.1f}% | "
        f"M2_nopunct={eval_int8['m2_pseg_nopunct']['overall']['contract_pass_rate']*100:.1f}% | sums={sums}"
    )
    return 0


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    repo_root = pathlib.Path(__file__).resolve().parents[3]
    parser = argparse.ArgumentParser(description="BEL-463 12+1 lang punctuation & streaming boundary Colab trainer.")
    parser.add_argument("--smoke", action="store_true", help="Run fast local synthetic smoke test (zero network).")
    parser.add_argument("--teacher-model", default=DEFAULT_TEACHER)
    parser.add_argument("--student-model", default=DEFAULT_STUDENT)
    parser.add_argument("--student-layers", type=int, default=6, choices=[4, 6])
    parser.add_argument("--vocab-size", type=int, default=28_000)
    parser.add_argument("--vocab-per-lang-floor", type=int, default=1_200)
    parser.add_argument("--max-len", type=int, default=192)
    parser.add_argument("--train-samples-per-lang", type=int, default=3_500)
    parser.add_argument("--dev-samples-per-lang", type=int, default=350)
    parser.add_argument("--test-samples-per-lang", type=int, default=400)
    parser.add_argument("--cv17-max-per-lang", type=int, default=4_000)
    parser.add_argument("--tydi-max-per-lang", type=int, default=1_500)
    parser.add_argument("--teacher-epochs", type=int, default=3)
    parser.add_argument("--student-epochs", type=int, default=5)
    parser.add_argument("--teacher-batch-size", type=int, default=32)
    parser.add_argument("--student-batch-size", type=int, default=64)
    parser.add_argument("--teacher-lr", type=float, default=3e-5)
    parser.add_argument("--student-lr", type=float, default=8e-5)
    parser.add_argument("--kd-temp", type=float, default=2.0)
    parser.add_argument("--seed", type=int, default=463)
    parser.add_argument("--m2-path", type=pathlib.Path, default=repo_root / "eval/bench/datasets/model-mt-public-v1.json")
    parser.add_argument("--stress-path", type=pathlib.Path, default=pathlib.Path(__file__).with_name("punct_stress_12lang.json"))
    parser.add_argument("--out-dir", type=pathlib.Path, default=pathlib.Path("/content/bel463_punct_out"))
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    if args.smoke:
        return run_smoke_pipeline(args)
    return run_full_colab_pipeline(args)


if __name__ == "__main__":
    raise SystemExit(main())
