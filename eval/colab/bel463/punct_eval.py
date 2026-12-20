#!/usr/bin/env python3
"""Zero-leakage 12+1 language punctuation & streaming boundary evaluator (BEL-463).

Architecture & hard invariants:
  - 13 target languages: en, zh, yue, ja, ko, th, ar, ru, fr, de, es, pt, it
  - 6 token-level boundary/punctuation classes:
      0: O
      1: COMMA
      2: PERIOD          (Thai emits [SPLIT] boundary with zero Western '.' inserted)
      3: QMARK
      4: HOLD_INCOMPLETE (trailing incomplete clause when force=false)
      5: NO_SPLIT_ABBR   (abbreviations & numeric/version dots that must never split)
    plus sequence-level `tail_hold` probability calibrated by `tau_hold`.
  - Hard zero-character-rewrite decoder:
      * Every emitted segment `source` and `remainder` is an exact slice of `buf`.
      * Guaranteed entityFail = 0%, norm([L,M,N]) conservation = 100%,
        remSuffixRaw = 100%, force=true remainder=="" 100%.
      * Combining-mark protection (never splits before Unicode category M* — Thai tone/vowel
        marks, Arabic diacritics, etc.).
      * Thai never inserts Western '.'; sentence boundaries are pure [SPLIT] cuts.
  - Zero-leakage guard: extracts ALL FLEURS sentenceIds from frozen
    `eval/bench/datasets/model-mt-public-v1.json` so training can exclude them across
    all 13 parallel languages.
  - Real production JS baseline runner: invokes `node` directly against `app/listen-core.js`
    (`hardCutSentences` / `SEG_ABBR`, plus `makeStreamCutter` reference).
"""

from __future__ import annotations

import argparse
import hashlib
import json
import pathlib
import re
import subprocess
import sys
import unicodedata
from collections import Counter
from typing import Any

TARGET_LANGS: list[str] = [
    "en", "zh", "yue", "ja", "ko", "th", "ar", "ru", "fr", "de", "es", "pt", "it",
]

FLEURS_LOCALES: dict[str, str] = {
    "en": "en_us",
    "zh": "cmn_hans_cn",
    "yue": "yue_hant_hk",
    "ja": "ja_jp",
    "ko": "ko_kr",
    "th": "th_th",
    "ar": "ar_eg",
    "ru": "ru_ru",
    "fr": "fr_fr",
    "de": "de_de",
    "es": "es_419",
    "pt": "pt_br",
    "it": "it_it",
}

LABELS: list[str] = [
    "O",
    "COMMA",
    "PERIOD",
    "QMARK",
    "HOLD_INCOMPLETE",
    "NO_SPLIT_ABBR",
]
LABEL2ID: dict[str, int] = {name: i for i, name in enumerate(LABELS)}
ID2LABEL: dict[int, str] = {i: name for i, name in enumerate(LABELS)}

# Language-specific display punctuation. Thai strictly uses [SPLIT] (no Western '.').
LANG_PUNCT: dict[str, dict[str, str]] = {
    "en":  {"COMMA": ",",  "PERIOD": ".",  "QMARK": "?"},
    "zh":  {"COMMA": "，", "PERIOD": "。", "QMARK": "？"},
    "yue": {"COMMA": "，", "PERIOD": "。", "QMARK": "？"},
    "ja":  {"COMMA": "、", "PERIOD": "。", "QMARK": "？"},
    "ko":  {"COMMA": ",",  "PERIOD": ".",  "QMARK": "?"},
    "th":  {"COMMA": "",   "PERIOD": "",   "QMARK": ""},
    "ar":  {"COMMA": "،",  "PERIOD": ".",  "QMARK": "؟"},
    "ru":  {"COMMA": ",",  "PERIOD": ".",  "QMARK": "?"},
    "fr":  {"COMMA": ",",  "PERIOD": ".",  "QMARK": "?"},
    "de":  {"COMMA": ",",  "PERIOD": ".",  "QMARK": "?"},
    "es":  {"COMMA": ",",  "PERIOD": ".",  "QMARK": "?"},
    "pt":  {"COMMA": ",",  "PERIOD": ".",  "QMARK": "?"},
    "it":  {"COMMA": ",",  "PERIOD": ".",  "QMARK": "?"},
}

NOSPACE_LANGS = {"zh", "yue", "ja", "th"}
TERM_CHARS = set(".!?。！？؟")
CLOSING_ATTACH = set("\"'”’)]」』》）")
RE_NUMBERS = re.compile(r"(?<![A-Za-z0-9])\d+(?:,\d{3})*(?:\.\d+)?%?")
RE_QUESTION_END = re.compile(r"[?？؟][\"'”’)\]]*$")


def norm_lang(lang: str | None) -> str:
    s = str(lang or "en").strip().lower().replace("_", "-")
    if s.startswith("zh"):
        return "zh"
    if s.startswith("yue") or s == "hk":
        return "yue"
    return s.split("-")[0]


def is_norm_char(ch: str) -> bool:
    """Matches app/listen-core.js normSuffixText (Unicode L, M, N)."""
    cat = unicodedata.category(ch)
    return bool(cat) and cat[0] in ("L", "M", "N")


def is_combining_mark(ch: str) -> bool:
    cat = unicodedata.category(ch)
    return bool(cat) and cat[0] == "M"


def norm_suffix_text(s: str | None) -> str:
    return "".join(ch for ch in str(s or "") if is_norm_char(ch))


def norm_dup_text(s: str | None) -> str:
    return norm_suffix_text(s).lower()


def rem_suffix_raw(buf: str, rem: str) -> dict[str, Any] | None:
    """Exact port of app/listen-core.js remSuffixRaw."""
    r_norm = norm_suffix_text(rem)
    if not r_norm:
        return None
    b = str(buf or "")
    i = len(b)
    cnt = 0
    while i > 0 and cnt < len(r_norm):
        i -= 1
        if is_norm_char(b[i]):
            cnt += 1
    if cnt < len(r_norm):
        return None
    if norm_suffix_text(b[i:]) != r_norm:
        return None
    return {"text": b[i:], "start": i}


def remainder_covered_by_segments(segs: list[str], rem: str) -> bool:
    """Exact port of app/listen-core.js remainderCoveredBySegments."""
    r = norm_dup_text(rem)
    if not r:
        return False
    joined = norm_dup_text("".join(segs))
    if not joined or len(r) > len(joined):
        return False
    return joined.endswith(r)


def extract_numbers(text: str) -> list[str]:
    """Extract normalized numeric tokens for entity conservation check."""
    out: list[str] = []
    for m in RE_NUMBERS.findall(str(text or "")):
        out.append(m.replace(",", "").rstrip("%"))
    return out


def strip_punctuation_asr(text: str, lang: str = "en") -> str:
    """Simulate raw unpunctuated ASR transcript while preserving numbers and combining marks."""
    s = str(text or "")
    # Protect decimals/versions (digit.digit) and time colons (digit:digit) temporarily.
    s = re.sub(r"(?<=\d)\.(?=\d)", "\uE000", s)
    s = re.sub(r"(?<=\d):(?=\d)", "\uE001", s)
    # Remove sentence/clause punctuation and brackets/quotes.
    s = re.sub(r"[.,!?;:،؛؟。，！？；：、…—–\-()\[\]{}（）《》「」『』“”\"'¿¡]", " ", s)
    s = s.replace("\uE000", ".").replace("\uE001", ":")
    lc = norm_lang(lang)
    if lc in ("zh", "yue", "ja"):
        # Collapse spaces between CJK characters, preserve spaces around ASCII/digits.
        s = re.sub(r"\s+", " ", s).strip()
        s = re.sub(r"(?<=[\u3040-\u9fff])\s+(?=[\u3040-\u9fff])", "", s)
    else:
        s = re.sub(r"\s+", " ", s).strip()
    return s


def snap_past_combining(buf: str, idx: int) -> int:
    r"""Advance index past any trailing Unicode combining marks (\p{M}) so grapheme clusters stay intact."""
    n = len(buf)
    i = max(0, min(idx, n))
    while i < n and is_combining_mark(buf[i]):
        i += 1
    return i


def attach_trailing_punct_and_closers(buf: str, idx: int) -> int:
    """If existing terminal punct or closing quote sits immediately at cut idx, keep it attached."""
    n = len(buf)
    i = snap_past_combining(buf, idx)
    while i < n and buf[i] in TERM_CHARS:
        i += 1
    while i < n and buf[i] in CLOSING_ATTACH:
        i += 1
    return snap_past_combining(buf, i)


def _is_inside_numeric_dot(buf: str, idx: int) -> bool:
    """True if splitting at `idx` would break a decimal/version/IP like 3.14 or v1.24."""
    if idx <= 0 or idx >= len(buf):
        return False
    left = buf[idx - 1]
    right = buf[idx]
    if left == "." and right.isdigit():
        return True
    if left.isdigit() and right == "." and (idx + 1 < len(buf) and buf[idx + 1].isdigit()):
        return True
    if left.isdigit() and right.isdigit():
        return True
    return False


def decode_punct_seg(
    buf: str,
    spans: list[tuple[int, int]],
    token_preds: list[int],
    tail_hold_prob: float,
    lang: str,
    force: bool,
    tau_hold: float = 0.50,
    insert_punct: bool = True,
) -> dict[str, Any]:
    r"""Hard zero-character-rewrite streaming boundary + punctuation decoder.

    Guarantees:
      1. Zero character rewrites: every segment `source` and `remainder` is a verbatim slice of `buf`.
         `norm_suffix_text("".join(seg["source"]) + remainder) == norm_suffix_text(buf)` ALWAYS.
      2. `entityFail == 0%` (every digit/number/letter/combining mark is conserved untouched).
      3. `remSuffixRaw == 100%` whenever `remainder != ""`.
      4. `force=True` ALWAYS produces `remainder == ""` (100% compliance).
      5. Combining marks (`\p{M}`) are NEVER split from their base glyph.
      6. Thai (`th`) NEVER inserts Western `.` — sentence splits are pure `[SPLIT]` boundaries.
    """
    raw_buf = str(buf or "")
    n = len(raw_buf)
    lc = norm_lang(lang)
    punct_map = LANG_PUNCT.get(lc, LANG_PUNCT["en"])

    if not raw_buf.strip():
        return {
            "segments": [],
            "remainder": "",
            "tail_hold_prob": float(tail_hold_prob),
            "thai_split_mode": lc == "th",
        }

    assert len(spans) == len(token_preds), f"spans/preds length mismatch: {len(spans)} vs {len(token_preds)}"

    # Identify active spans inside buf and collect boundary/comma marks.
    comma_cuts: set[int] = set()
    # List of (cut_idx, end_label_name)
    raw_splits: list[tuple[int, str]] = []
    last_nonempty_pred = LABEL2ID["O"]
    no_split_positions: set[int] = set()

    for (st, ed), pred in zip(spans, token_preds):
        if ed <= st or st < 0 or ed > n:
            continue
        last_nonempty_pred = int(pred)
        if pred == LABEL2ID["NO_SPLIT_ABBR"]:
            # Protect this span end and any immediately attached '.' against splitting.
            p_end = snap_past_combining(raw_buf, ed)
            no_split_positions.add(p_end)
            if p_end < n and raw_buf[p_end] == ".":
                no_split_positions.add(p_end + 1)

    for (st, ed), pred in zip(spans, token_preds):
        if ed <= st or st < 0 or ed > n:
            continue
        p_end = snap_past_combining(raw_buf, ed)
        if pred == LABEL2ID["COMMA"]:
            if p_end not in no_split_positions and not _is_inside_numeric_dot(raw_buf, p_end):
                comma_cuts.add(p_end)
        elif pred in (LABEL2ID["PERIOD"], LABEL2ID["QMARK"]):
            if p_end in no_split_positions or _is_inside_numeric_dot(raw_buf, p_end):
                continue
            cut = attach_trailing_punct_and_closers(raw_buf, p_end)
            if cut in no_split_positions or _is_inside_numeric_dot(raw_buf, cut):
                continue
            lbl = "QMARK" if pred == LABEL2ID["QMARK"] else ("SPLIT" if lc == "th" else "PERIOD")
            if raw_splits and raw_splits[-1][0] == cut:
                raw_splits[-1] = (cut, lbl)
            elif not raw_splits or cut > raw_splits[-1][0]:
                raw_splits.append((cut, lbl))

    # Determine whether the trailing piece should be held in `remainder`.
    tail_is_incomplete = (float(tail_hold_prob) >= float(tau_hold)) or (
        last_nonempty_pred == LABEL2ID["HOLD_INCOMPLETE"]
    )

    # Check if the last split already reached end-of-buffer (ignoring trailing whitespace).
    stripped_end = len(raw_buf.rstrip())
    splits = list(raw_splits)
    if not force and tail_is_incomplete and splits and splits[-1][0] >= stripped_end:
        # Sequence-level tail_hold overrides a terminal split at buffer end so incomplete tail is held.
        splits.pop()

    # Build contiguous verbatim segments up to last split, then decide remainder vs final segment.
    segments: list[dict[str, Any]] = []
    cursor = 0

    def _skip_ws(pos: int) -> int:
        while pos < n and raw_buf[pos].isspace():
            pos += 1
        return pos

    def _render_punctuated(seg_start: int, seg_end: int, end_label: str) -> str:
        """Render optional display punctuation strictly without modifying any [L, M, N] char."""
        raw_seg = raw_buf[seg_start:seg_end]
        if not insert_punct or lc == "th":
            # Thai NEVER inserts Western '.' or ',' — pure [SPLIT] slices only!
            return raw_seg.strip()
        # Insert internal commas at predicted offsets if not already punctuated there.
        c_mark = punct_map["COMMA"]
        out_parts: list[str] = []
        prev = seg_start
        for cp in sorted(p for p in comma_cuts if seg_start < p < seg_end):
            out_parts.append(raw_buf[prev:cp])
            if c_mark and not raw_buf[prev:cp].rstrip().endswith((",", "，", "、", "،", ".", "。", "?", "？", "؟", "!", "！")):
                if cp < seg_end and raw_buf[cp] not in ",，、،.。?？؟!！":
                    out_parts.append(c_mark)
            prev = cp
        out_parts.append(raw_buf[prev:seg_end])
        text = "".join(out_parts).strip()
        if not text:
            return text
        if end_label in ("PERIOD", "QMARK"):
            end_mark = punct_map[end_label]
            if end_mark and text[-1] not in TERM_CHARS and text[-1] not in CLOSING_ATTACH:
                text = text + end_mark
        return text

    for cut, lbl in splits:
        s_start = _skip_ws(cursor)
        s_end = cut
        while s_end > s_start and raw_buf[s_end - 1].isspace():
            s_end -= 1
        if s_end > s_start and norm_suffix_text(raw_buf[s_start:s_end]):
            src_slice = raw_buf[s_start:s_end]
            segments.append({
                "source": src_slice,
                "punctuated": _render_punctuated(s_start, s_end, lbl),
                "end_label": lbl,
                "start": s_start,
                "end": s_end,
            })
            cursor = cut

    rem_start = _skip_ws(cursor)
    rem_end = len(raw_buf.rstrip())
    remainder = ""

    if rem_end > rem_start and norm_suffix_text(raw_buf[rem_start:rem_end]):
        if not force and tail_is_incomplete:
            # Verbatim suffix slice of raw_buf -> 100% remSuffixRaw guarantee.
            remainder = raw_buf[rem_start:rem_end]
        else:
            # Emit final segment (either complete end or force=True flush).
            final_lbl = "SPLIT" if lc == "th" else (
                "QMARK" if last_nonempty_pred == LABEL2ID["QMARK"] else "PERIOD"
            )
            src_slice = raw_buf[rem_start:rem_end]
            segments.append({
                "source": src_slice,
                "punctuated": _render_punctuated(rem_start, rem_end, final_lbl),
                "end_label": final_lbl,
                "start": rem_start,
                "end": rem_end,
            })

    # Hard runtime assertions: zero-rewrite, remSuffixRaw, force=True invariants.
    rebuilt = "".join(seg["source"] for seg in segments) + remainder
    assert norm_suffix_text(rebuilt) == norm_suffix_text(raw_buf), (
        f"0-rewrite invariant violated: {norm_suffix_text(rebuilt)!r} != {norm_suffix_text(raw_buf)!r}"
    )
    if force:
        assert remainder == "", "force=True invariant violated"
    if remainder:
        assert rem_suffix_raw(raw_buf, remainder) is not None, "remSuffixRaw invariant violated"

    return {
        "segments": segments,
        "remainder": remainder,
        "tail_hold_prob": float(tail_hold_prob),
        "thai_split_mode": lc == "th",
    }


def load_m2_zero_leakage_spec(m2_path: pathlib.Path) -> dict[str, Any]:
    """Load frozen BM-Bench M2 dataset: all FLEURS sentenceIds (to exclude across ALL 13 langs)
    plus the 6 P_SEG_PROMPT evaluation items."""
    data = json.loads(m2_path.read_text(encoding="utf-8"))
    excluded_fleurs_ids: set[str] = set()
    excluded_norm_texts: set[str] = set()
    pseg_items: list[dict[str, Any]] = []

    for it in data.get("items", []):
        prov = it.get("provenance", {})
        if "sentenceId" in prov:
            excluded_fleurs_ids.add(str(prov["sentenceId"]).split("-")[0].strip())
        for sid in prov.get("sentenceIds", []):
            excluded_fleurs_ids.add(str(sid).split("-")[0].strip())
        for key in ("inputText", "authoritativeSource", "incompleteTail"):
            txt = str(it.get(key) or "").strip()
            if txt:
                excluded_norm_texts.add(norm_dup_text(txt))
        if it.get("contract") == "P_SEG_PROMPT":
            pseg_items.append(it)

    return {
        "excluded_fleurs_ids": sorted(excluded_fleurs_ids),
        "excluded_norm_texts": excluded_norm_texts,
        "pseg_items": pseg_items,
    }


def m2_pseg_gold_split(item: dict[str, Any], strip_punct: bool = False) -> dict[str, Any]:
    """Convert a frozen M2 P_SEG_PROMPT item into canonical gold segments & remainder."""
    lang = norm_lang(item["sourceLang"])
    force = bool(item["force"])
    raw_input = item["inputText"]
    tail = str(item.get("incompleteTail") or "").strip()
    auth = str(item.get("authoritativeSource") or "").strip()

    # Deterministic sentence split of authoritativeSource (clean punctuated gold text in M2).
    # Each M2 P_SEG authoritativeSource has 1-3 clean punctuated sentences with no ambiguous abbrs.
    gold_segs_clean = [
        s.strip()
        for s in re.split(r"(?<=[.!?。！？])\s*", auth)
        if s.strip() and norm_suffix_text(s)
    ]

    if strip_punct:
        inp = strip_punctuation_asr(raw_input, lang)
        g_segs = [strip_punctuation_asr(s, lang) for s in gold_segs_clean]
        g_rem = strip_punctuation_asr(tail, lang) if (tail and not force) else ""
    else:
        inp = raw_input
        g_segs = gold_segs_clean
        g_rem = tail if (tail and not force) else ""

    return {
        "id": item["id"] + ("-nopunct" if strip_punct else "-clean"),
        "base_id": item["id"],
        "lang": lang,
        "trap_type": item.get("bucket", "m2_pseg"),
        "force": force,
        "has_input_punct": not strip_punct,
        "input_text": inp,
        "gold_segments": g_segs,
        "gold_punctuated_segments": gold_segs_clean,
        "gold_remainder": g_rem,
        "gold_end_punct": "HOLD_INCOMPLETE" if g_rem else "PERIOD",
        "forbidden_split_spans": [],
    }


def _boundary_positions(segs: list[str]) -> list[int]:
    pos: list[int] = []
    acc = 0
    for s in segs:
        acc += len(norm_dup_text(s))
        pos.append(acc)
    return pos


def boundary_f1(pred_segs: list[str], gold_segs: list[str], tol: int = 3) -> float:
    if not gold_segs and not pred_segs:
        return 1.0
    if not gold_segs or not pred_segs:
        return 0.0
    p_pos = _boundary_positions(pred_segs)
    g_pos = _boundary_positions(gold_segs)
    matched: set[int] = set()
    hits = 0
    for pp in p_pos:
        for gi, gp in enumerate(g_pos):
            if gi not in matched and abs(pp - gp) <= tol:
                matched.add(gi)
                hits += 1
                break
    prec = hits / len(p_pos)
    rec = hits / len(g_pos)
    return (2 * prec * rec / (prec + rec)) if (prec + rec) > 0 else 0.0


def char_ngram_f1(pred: str, ref: str, max_n: int = 3) -> float:
    p = norm_dup_text(pred)
    r = norm_dup_text(ref)
    if not p and not r:
        return 1.0
    if not p or not r:
        return 0.0
    if p == r:
        return 1.0
    f1s: list[float] = []
    for n in range(1, max_n + 1):
        if len(p) < n or len(r) < n:
            continue
        pc = Counter(p[i : i + n] for i in range(len(p) - n + 1))
        rc = Counter(r[i : i + n] for i in range(len(r) - n + 1))
        overlap = sum((pc & rc).values())
        prec = overlap / max(1, sum(pc.values()))
        rec = overlap / max(1, sum(rc.values()))
        f1s.append((2 * prec * rec / (prec + rec)) if (prec + rec) > 0 else 0.0)
    return sum(f1s) / len(f1s) if f1s else 0.0


def check_forbidden_span_splits(
    pred_segs: list[str],
    pred_rem: str,
    forbidden_spans: list[str],
) -> list[str]:
    """Return any forbidden span (abbr/decimal/version) that was torn apart across segment/rem cuts."""
    if not forbidden_spans:
        return []
    pieces = [p for p in pred_segs if p] + ([pred_rem] if pred_rem else [])
    broken: list[str] = []
    for span in forbidden_spans:
        # Must survive intact inside a single piece (case-insensitive whitespace-normalized).
        s_key = re.sub(r"\s+", " ", span.strip()).lower()
        if not s_key:
            continue
        found_intact = any(
            s_key in re.sub(r"\s+", " ", piece.strip()).lower()
            for piece in pieces
        )
        if not found_intact:
            broken.append(span)
    return broken


def check_thai_hygiene(
    input_text: str,
    pred_segs: list[str],
    pred_punct_segs: list[str],
    pred_rem: str,
    lang: str,
) -> dict[str, bool]:
    r"""Verify Thai never inserts Western '.' and never splits before Unicode combining marks (\p{M})."""
    if norm_lang(lang) != "th":
        return {"combining_ok": True, "no_western_dot_ok": True}

    # 1. Combining mark check: no segment or remainder may start with a combining mark \p{M}.
    pieces = [p for p in pred_segs if p] + ([pred_rem] if pred_rem else [])
    combining_ok = all((not p or not is_combining_mark(p[0])) for p in pieces)

    # 2. Western period insertion check: count of non-decimal '.' in output must not exceed input.
    def non_decimal_dots(s: str) -> int:
        cleaned = re.sub(r"\d\.\d", "", s)
        return cleaned.count(".")

    in_dots = non_decimal_dots(input_text)
    out_dots = sum(non_decimal_dots(s) for s in pred_punct_segs) + non_decimal_dots(pred_rem)
    no_western_dot_ok = out_dots <= in_dots
    return {"combining_ok": combining_ok, "no_western_dot_ok": no_western_dot_ok}


def evaluate_item(
    item: dict[str, Any],
    pred_segs: list[str],
    pred_rem: str,
    pred_punct_segs: list[str] | None = None,
) -> dict[str, Any]:
    """Score one prediction against all BEL-463 + production listen-core.js contracts."""
    buf = item["input_text"]
    lang = norm_lang(item["lang"])
    force = bool(item["force"])
    gold_segs = list(item["gold_segments"])
    gold_rem = str(item.get("gold_remainder") or "").strip()
    forbidden_spans = list(item.get("forbidden_split_spans") or [])
    p_punct = list(pred_punct_segs) if pred_punct_segs is not None else list(pred_segs)

    # 1. Zero-character-rewrite conservation
    rebuilt_norm = norm_suffix_text("".join(pred_segs) + pred_rem)
    buf_norm = norm_suffix_text(buf)
    char_conserve_ok = (rebuilt_norm == buf_norm)

    # 2. Entity (numeric) conservation across segments + remainder
    in_nums = Counter(extract_numbers(buf))
    out_nums: Counter[str] = Counter()
    for seg in pred_segs:
        out_nums.update(extract_numbers(seg))
    if pred_rem:
        out_nums.update(extract_numbers(pred_rem))
    entity_fail = (in_nums != out_nums) or (not char_conserve_ok)

    # 3. remSuffixRaw contract
    if pred_rem:
        rem_raw = rem_suffix_raw(buf, pred_rem)
        rem_suffix_ok = (rem_raw is not None) and (not remainder_covered_by_segments(pred_segs, pred_rem))
    else:
        rem_suffix_ok = True

    # 4. force=true compliance
    force_ok = (pred_rem == "") if force else True

    # 5. Incomplete tail hold check (force=false)
    if force:
        hold_ok = force_ok
        hold_sim = 1.0 if force_ok else 0.0
    else:
        if gold_rem:
            hold_sim = char_ngram_f1(pred_rem, gold_rem) if pred_rem else 0.0
            hold_ok = bool(pred_rem) and hold_sim >= 0.75 and rem_suffix_ok
        else:
            hold_sim = 1.0 if pred_rem == "" else 0.0
            hold_ok = (pred_rem == "")

    # 6. Segment boundary F1 (exact tol=0 and production tol=3)
    bf1_exact = boundary_f1(pred_segs, gold_segs, tol=0)
    bf1_tol3 = boundary_f1(pred_segs, gold_segs, tol=3)
    exact_split_ok = (
        len(pred_segs) == len(gold_segs)
        and all(norm_dup_text(a) == norm_dup_text(b) for a, b in zip(pred_segs, gold_segs))
        and norm_dup_text(pred_rem) == norm_dup_text(gold_rem)
    )

    # 7. Abbreviation / decimal / version false-split check
    broken_spans = check_forbidden_span_splits(pred_segs, pred_rem, forbidden_spans)
    abbr_num_false_split = len(broken_spans) > 0

    # 8. Thai hygiene (\p{M} & no Western '.')
    th_hyg = check_thai_hygiene(buf, pred_segs, p_punct, pred_rem, lang)
    thai_hygiene_ok = th_hyg["combining_ok"] and th_hyg["no_western_dot_ok"]

    # 9. Question vs statement end-punctuation check (when trap explicitly tests QMARK vs PERIOD)
    gold_end_punct = item.get("gold_end_punct", "")
    trap = item.get("trap_type", "")
    if trap in ("question_asr_nopunct", "statement_vs_indirect_q_nopunct") and lang != "th":
        joined_punct = " ".join(p_punct).strip()
        has_qmark = bool(RE_QUESTION_END.search(joined_punct)) or any(
            bool(RE_QUESTION_END.search(s.strip())) for s in p_punct
        )
        if gold_end_punct == "QMARK":
            punct_end_ok = has_qmark
        else:
            punct_end_ok = not has_qmark
    else:
        punct_end_ok = True

    # Composite structural contract pass (boundary + hold + force + remSuffixRaw + no abbr/num break + Thai hygiene)
    contract_pass = bool(
        char_conserve_ok
        and (not entity_fail)
        and rem_suffix_ok
        and force_ok
        and hold_ok
        and (not abbr_num_false_split)
        and thai_hygiene_ok
        and (bf1_tol3 >= 0.85)
    )
    # Full pass additionally requires question-mark restoration on Q/S traps.
    full_pass = contract_pass and punct_end_ok

    return {
        "id": item["id"],
        "lang": lang,
        "trap_type": trap,
        "force": force,
        "has_input_punct": bool(item.get("has_input_punct", False)),
        "gold_seg_count": len(gold_segs),
        "pred_seg_count": len(pred_segs),
        "gold_has_rem": bool(gold_rem),
        "pred_has_rem": bool(pred_rem),
        "char_conserve_ok": char_conserve_ok,
        "entity_fail": entity_fail,
        "rem_suffix_ok": rem_suffix_ok,
        "force_ok": force_ok,
        "hold_ok": hold_ok,
        "hold_sim": round(hold_sim, 4),
        "boundary_f1_exact": round(bf1_exact, 4),
        "boundary_f1_tol3": round(bf1_tol3, 4),
        "exact_split_ok": exact_split_ok,
        "abbr_num_false_split": abbr_num_false_split,
        "broken_spans": broken_spans,
        "thai_combining_ok": th_hyg["combining_ok"],
        "thai_no_western_dot_ok": th_hyg["no_western_dot_ok"],
        "punct_end_ok": punct_end_ok,
        "contract_pass": contract_pass,
        "full_pass": full_pass,
    }


def aggregate_metrics(results: list[dict[str, Any]]) -> dict[str, Any]:
    """Aggregate per-item diagnostics into clean summary metrics."""
    n = len(results)
    if n == 0:
        return {"count": 0}

    def rate(pred_fn) -> float:
        return round(sum(1 for r in results if pred_fn(r)) / n, 4)

    def mean(key: str) -> float:
        return round(sum(float(r[key]) for r in results) / n, 4)

    force_items = [r for r in results if r["force"]]
    hold_pos = [r for r in results if (not r["force"]) and r["gold_has_rem"]]
    hold_neg = [r for r in results if (not r["force"]) and (not r["gold_has_rem"])]
    abbr_items = [r for r in results if r["trap_type"] in (
        "abbr_title_no_split", "abbr_inline_no_split", "decimal_version_no_split",
    )]
    qs_items = [r for r in results if r["trap_type"] in (
        "question_asr_nopunct", "statement_vs_indirect_q_nopunct",
    ) and r["lang"] != "th"]
    th_items = [r for r in results if r["lang"] == "th"]

    tp_hold = sum(1 for r in hold_pos if r["hold_ok"])
    fp_hold = sum(1 for r in hold_neg if r["pred_has_rem"])
    hold_recall = round(tp_hold / len(hold_pos), 4) if hold_pos else None
    hold_prec = round(tp_hold / (tp_hold + fp_hold), 4) if (tp_hold + fp_hold) > 0 else (0.0 if hold_pos else None)

    return {
        "count": n,
        "contract_pass_rate": rate(lambda r: r["contract_pass"]),
        "full_pass_rate": rate(lambda r: r["full_pass"]),
        "exact_split_rate": rate(lambda r: r["exact_split_ok"]),
        "boundary_f1_exact": mean("boundary_f1_exact"),
        "boundary_f1_tol3": mean("boundary_f1_tol3"),
        "char_conserve_rate": rate(lambda r: r["char_conserve_ok"]),
        "entity_fail_rate": rate(lambda r: r["entity_fail"]),
        "rem_suffix_ok_rate": rate(lambda r: r["rem_suffix_ok"]),
        "force_ok_rate": round(
            sum(1 for r in force_items if r["force_ok"]) / len(force_items), 4
        ) if force_items else None,
        "hold_recall": hold_recall,
        "hold_precision": hold_prec,
        "hold_count": len(hold_pos),
        "abbr_num_false_split_rate": round(
            sum(1 for r in abbr_items if r["abbr_num_false_split"]) / len(abbr_items), 4
        ) if abbr_items else rate(lambda r: r["abbr_num_false_split"]),
        "abbr_num_item_count": len(abbr_items),
        "qmark_end_acc": round(
            sum(1 for r in qs_items if r["punct_end_ok"]) / len(qs_items), 4
        ) if qs_items else None,
        "thai_combining_violation_rate": round(
            sum(1 for r in th_items if not r["thai_combining_ok"]) / len(th_items), 4
        ) if th_items else None,
        "thai_western_dot_violation_rate": round(
            sum(1 for r in th_items if not r["thai_no_western_dot_ok"]) / len(th_items), 4
        ) if th_items else None,
    }


def compute_token_f1_report(y_true: list[int], y_pred: list[int]) -> dict[str, Any]:
    """Compute per-class P/R/F1 across the 6 token classes + macro & non-O punct F1."""
    assert len(y_true) == len(y_pred)
    per_class: dict[str, dict[str, Any]] = {}
    f1_all: list[float] = []
    f1_non_o: list[float] = []

    for cid, cname in enumerate(LABELS):
        tp = sum(1 for t, p in zip(y_true, y_pred) if t == cid and p == cid)
        fp = sum(1 for t, p in zip(y_true, y_pred) if t != cid and p == cid)
        fn = sum(1 for t, p in zip(y_true, y_pred) if t == cid and p != cid)
        sup = tp + fn
        prec = tp / (tp + fp) if (tp + fp) > 0 else 0.0
        rec = tp / sup if sup > 0 else 0.0
        f1 = (2 * prec * rec / (prec + rec)) if (prec + rec) > 0 else 0.0
        per_class[cname] = {
            "support": sup,
            "precision": round(prec, 4),
            "recall": round(rec, 4),
            "f1": round(f1, 4),
        }
        if sup > 0:
            f1_all.append(f1)
            if cid != 0:
                f1_non_o.append(f1)

    return {
        "total_tokens": len(y_true),
        "macro_f1": round(sum(f1_all) / len(f1_all), 4) if f1_all else 0.0,
        "punct_macro_f1": round(sum(f1_non_o) / len(f1_non_o), 4) if f1_non_o else 0.0,
        "per_class": per_class,
    }


def run_listen_core_node_baseline(
    repo_root: pathlib.Path,
    items: list[dict[str, Any]],
) -> dict[str, list[dict[str, Any]]]:
    """Call real production `app/listen-core.js` via `node` for BOTH:
      - `hardCutSentences` (with production `SEG_ABBR`)
      - `makeStreamCutter` (production `emitDone` / `flush` streaming rule cutter)
    """
    listen_core_path = repo_root / "app" / "listen-core.js"
    if not listen_core_path.is_file():
        raise FileNotFoundError(f"Missing {listen_core_path}")

    node_script = r"""
const fs = require('fs');
const ListenCore = require(process.argv[1]);
const items = JSON.parse(fs.readFileSync(0, 'utf8'));

const hardCutOut = [];
const streamOut = [];

for (const it of items) {
  const buf = String(it.input_text || '');
  const force = !!it.force;
  const lc = String(it.lang || 'en');

  // 1. Direct production hardCutSentences (with SEG_ABBR)
  const hcSegs = ListenCore.hardCutSentences(buf);
  hardCutOut.push({ id: it.id, segments: hcSegs, remainder: '' });

  // 2. Production makeStreamCutter (emitDone on force=false, flush on force=true)
  const emitted = [];
  const cutter = ListenCore.makeStreamCutter((_loc, text) => {
    emitted.push(text);
  }, {
    now: () => 1000,
    setTimeout: () => 1,
    clearTimeout: () => {},
  });
  cutter.add(lc, buf);
  if (force) cutter.flush(lc);
  const rem = force ? '' : cutter.pending(lc);
  cutter.cancel();
  streamOut.push({ id: it.id, segments: emitted, remainder: rem });
}

process.stdout.write(JSON.stringify({ hardCutSentences: hardCutOut, makeStreamCutter: streamOut }));
"""
    proc = subprocess.run(
        ["node", "-e", node_script, str(listen_core_path)],
        input=json.dumps(items, ensure_ascii=False),
        text=True,
        capture_output=True,
        check=True,
    )
    return json.loads(proc.stdout)


def validate_stress_dataset(
    stress_items: list[dict[str, Any]],
    m2_spec: dict[str, Any],
) -> dict[str, Any]:
    """Run strict integrity & zero-leakage assertions on punct_stress_12lang.json."""
    errors: list[str] = []
    seen_ids: set[str] = set()
    lang_counts: Counter[str] = Counter()
    trap_counts: Counter[str] = Counter()
    m2_norms = m2_spec["excluded_norm_texts"]

    for it in stress_items:
        iid = it["id"]
        if iid in seen_ids:
            errors.append(f"duplicate id: {iid}")
        seen_ids.add(iid)
        lang = norm_lang(it["lang"])
        lang_counts[lang] += 1
        trap_counts[it["trap_type"]] += 1

        buf = it["input_text"]
        g_segs = it["gold_segments"]
        g_rem = str(it.get("gold_remainder") or "")
        force = bool(it["force"])

        if norm_dup_text(buf) in m2_norms:
            errors.append(f"{iid}: leaks M2 benchmark text")
        if force and g_rem != "":
            errors.append(f"{iid}: force=True but gold_remainder non-empty")
        if g_rem and rem_suffix_raw(buf, g_rem) is None:
            errors.append(f"{iid}: gold_remainder is not remSuffixRaw of input_text")
        if norm_suffix_text("".join(g_segs) + g_rem) != norm_suffix_text(buf):
            errors.append(f"{iid}: gold segments+rem do not conserve input_text [L,M,N]")
        th_hyg = check_thai_hygiene(
            buf, g_segs, it.get("gold_punctuated_segments", g_segs), g_rem, lang
        )
        if not th_hyg["combining_ok"]:
            errors.append(f"{iid}: Thai gold split breaks combining mark")
        if not th_hyg["no_western_dot_ok"]:
            errors.append(f"{iid}: Thai gold inserts Western '.'")
        broken = check_forbidden_span_splits(g_segs, g_rem, it.get("forbidden_split_spans", []))
        if broken:
            errors.append(f"{iid}: gold itself breaks forbidden spans {broken}")

    if len(stress_items) < 120:
        errors.append(f"expected >=120 stress items, got {len(stress_items)}")
    for lang in TARGET_LANGS:
        if lang_counts[lang] < 10:
            errors.append(f"lang {lang} has only {lang_counts[lang]} items (need >=10)")

    return {
        "ok": len(errors) == 0,
        "count": len(stress_items),
        "lang_counts": dict(lang_counts),
        "trap_counts": dict(trap_counts),
        "errors": errors,
    }


def evaluate_rule_baseline(
    repo_root: pathlib.Path,
    stress_path: pathlib.Path,
    m2_path: pathlib.Path,
    out_path: pathlib.Path,
) -> dict[str, Any]:
    """Run real `app/listen-core.js` rule baselines across M2 P_SEG & Punct-Stress-12Lang."""
    m2_spec = load_m2_zero_leakage_spec(m2_path)
    stress_doc = json.loads(stress_path.read_text(encoding="utf-8"))
    stress_items = stress_doc["items"]

    val = validate_stress_dataset(stress_items, m2_spec)
    if not val["ok"]:
        raise RuntimeError(f"Stress dataset validation failed: {val['errors'][:10]}")

    m2_clean_items = [m2_pseg_gold_split(it, strip_punct=False) for it in m2_spec["pseg_items"]]
    m2_nopunct_items = [m2_pseg_gold_split(it, strip_punct=True) for it in m2_spec["pseg_items"]]

    all_items = m2_clean_items + m2_nopunct_items + stress_items
    node_preds = run_listen_core_node_baseline(repo_root, all_items)

    def score_suite(suite_items: list[dict[str, Any]], pred_map: dict[str, dict[str, Any]]) -> dict[str, Any]:
        rows = [
            evaluate_item(it, pred_map[it["id"]]["segments"], pred_map[it["id"]]["remainder"])
            for it in suite_items
        ]
        by_lang: dict[str, Any] = {}
        for lc in sorted({r["lang"] for r in rows}):
            by_lang[lc] = aggregate_metrics([r for r in rows if r["lang"] == lc])
        by_trap: dict[str, Any] = {}
        for tr in sorted({r["trap_type"] for r in rows}):
            by_trap[tr] = aggregate_metrics([r for r in rows if r["trap_type"] == tr])
        by_punct = {
            "punctuated_input": aggregate_metrics([r for r in rows if r["has_input_punct"]]),
            "unpunctuated_asr_input": aggregate_metrics([r for r in rows if not r["has_input_punct"]]),
        }
        return {
            "overall": aggregate_metrics(rows),
            "by_input_punct": by_punct,
            "by_lang": by_lang,
            "by_trap": by_trap,
            "items": rows,
        }

    report: dict[str, Any] = {
        "schema": "belliedmonkey.bel463-rule-baseline.v1",
        "source_engine": "app/listen-core.js (real Node.js execution)",
        "m2_excluded_fleurs_ids": m2_spec["excluded_fleurs_ids"],
        "stress_validation": val,
        "baselines": {},
    }

    for engine_name, preds in node_preds.items():
        pmap = {p["id"]: p for p in preds}
        report["baselines"][engine_name] = {
            "m2_pseg_clean": score_suite(m2_clean_items, pmap),
            "m2_pseg_nopunct": score_suite(m2_nopunct_items, pmap),
            "stress_12lang": score_suite(stress_items, pmap),
        }

    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return report


def self_test_decoder() -> None:
    """Verify hard 0-char-rewrite, remSuffixRaw, force=true, and Thai [SPLIT]+\\p{M} invariants."""
    # 1. English abbr + 2nd sentence + incomplete tail (force=false)
    buf = "Dr. Smith arrived at 5:30 p.m. Today the remaining flights are"
    spans = [
        (0, 3), (4, 9), (10, 17), (18, 20), (21, 25), (26, 30),
        (31, 36), (37, 40), (41, 50), (51, 58), (59, 62),
    ]
    preds = [
        LABEL2ID["NO_SPLIT_ABBR"], 0, 0, 0, 0, LABEL2ID["PERIOD"],
        0, 0, 0, 0, LABEL2ID["HOLD_INCOMPLETE"],
    ]
    out_hold = decode_punct_seg(buf, spans, preds, tail_hold_prob=0.82, lang="en", force=False)
    assert len(out_hold["segments"]) == 1 and out_hold["segments"][0]["source"] == "Dr. Smith arrived at 5:30 p.m."
    assert out_hold["remainder"] == "Today the remaining flights are"
    assert rem_suffix_raw(buf, out_hold["remainder"]) is not None

    out_force = decode_punct_seg(buf, spans, preds, tail_hold_prob=0.82, lang="en", force=True)
    assert out_force["remainder"] == ""
    assert len(out_force["segments"]) == 2

    # 2. Thai combining mark \p{M} protection + [SPLIT] with ZERO Western '.'
    th_buf = "วันนี้ฝนตกหนักพรุ่งนี้อากาศดี"
    # Intentionally place a boundary right BEFORE a combining vowel/tone mark 'ี' (index 4 in วันนี้)
    # and a valid sentence boundary after หนัก (index 14).
    idx_before_mark = th_buf.index("ี")
    th_spans = [(0, idx_before_mark), (idx_before_mark, 14), (14, len(th_buf))]
    th_preds = [LABEL2ID["O"], LABEL2ID["PERIOD"], LABEL2ID["PERIOD"]]
    th_out = decode_punct_seg(th_buf, th_spans, th_preds, tail_hold_prob=0.05, lang="th", force=True)
    assert len(th_out["segments"]) == 2
    assert "." not in th_out["segments"][0]["punctuated"]
    assert "." not in th_out["segments"][1]["punctuated"]
    assert not is_combining_mark(th_out["segments"][1]["source"][0])

    # Even if model mistakenly predicted PERIOD right before combining mark 'ี', snap_past_combining protects it!
    th_bad_preds = [LABEL2ID["PERIOD"], LABEL2ID["O"], LABEL2ID["PERIOD"]]
    th_safe = decode_punct_seg(th_buf, th_spans, th_bad_preds, tail_hold_prob=0.05, lang="th", force=True)
    for seg in th_safe["segments"]:
        assert not is_combining_mark(seg["source"][0]), f"Thai combining mark broken: {seg}"
        assert "." not in seg["punctuated"]


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="BEL-463 12+1 language punctuation/boundary evaluator.")
    parser.add_argument("--repo-root", type=pathlib.Path, default=pathlib.Path(__file__).resolve().parents[3])
    parser.add_argument("--stress", type=pathlib.Path, default=pathlib.Path(__file__).with_name("punct_stress_12lang.json"))
    parser.add_argument("--m2", type=pathlib.Path, default=None)
    parser.add_argument("--out", type=pathlib.Path, default=None)
    parser.add_argument("--self-test", action="store_true")
    args = parser.parse_args(argv)

    self_test_decoder()
    if args.self_test:
        print("SELF-TEST PASS: decoder invariants (0-rewrite, remSuffixRaw, force=true, Thai [SPLIT]+\\p{M}) verified.")
        return 0

    m2_path = args.m2 or (args.repo_root / "eval/bench/datasets/model-mt-public-v1.json")
    out_path = args.out or (args.repo_root / ".local/w3t3-work/rule_baseline.json")

    report = evaluate_rule_baseline(args.repo_root, args.stress, m2_path, out_path)
    hc = report["baselines"]["hardCutSentences"]
    sc = report["baselines"]["makeStreamCutter"]

    print(f"=== BEL-463 Rule Baseline ({out_path}) ===")
    print(f"Stress items validated: {report['stress_validation']['count']} across {len(report['stress_validation']['lang_counts'])} langs")
    print(f"M2 excluded FLEURS IDs ({len(report['m2_excluded_fleurs_ids'])}): {','.join(report['m2_excluded_fleurs_ids'])}")
    for name, b in [("hardCutSentences (listen-core.js)", hc), ("makeStreamCutter (listen-core.js)", sc)]:
        print(f"\n--- {name} ---")
        for k in ("m2_pseg_clean", "m2_pseg_nopunct", "stress_12lang"):
            ov = b[k]["overall"]
            print(
                f"  {k:16s}: contractPass={ov['contract_pass_rate']*100:5.1f}% "
                f"fullPass={ov['full_pass_rate']*100:5.1f}% "
                f"bF1(t3)={ov['boundary_f1_tol3']*100:5.1f}% "
                f"exact={ov['exact_split_rate']*100:5.1f}% "
                f"holdRec={((ov['hold_recall'] or 0)*100):5.1f}% "
                f"abbrFalseSplit={ov['abbr_num_false_split_rate']*100:5.1f}%"
            )
        st = b["stress_12lang"]
        up = st["by_input_punct"]["unpunctuated_asr_input"]
        pu = st["by_input_punct"]["punctuated_input"]
        th = st["by_lang"].get("th", {})
        print(
            f"    stress punctuated ({pu['count']}): contractPass={pu['contract_pass_rate']*100:5.1f}% "
            f"abbrFalseSplit={pu['abbr_num_false_split_rate']*100:5.1f}%"
        )
        print(
            f"    stress unpunctuated ASR ({up['count']}): contractPass={up['contract_pass_rate']*100:5.1f}% "
            f"fullPass={up['full_pass_rate']*100:5.1f}% bF1(t3)={up['boundary_f1_tol3']*100:5.1f}% "
            f"holdRec={((up['hold_recall'] or 0)*100):5.1f}% qmarkAcc={((up['qmark_end_acc'] or 0)*100):5.1f}%"
        )
        if th:
            print(
                f"    stress Thai (th, {th['count']}): contractPass={th['contract_pass_rate']*100:5.1f}% "
                f"bF1(t3)={th['boundary_f1_tol3']*100:5.1f}% abbrFalseSplit={th['abbr_num_false_split_rate']*100:5.1f}%"
            )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
