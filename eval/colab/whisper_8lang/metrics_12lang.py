#!/usr/bin/env python3
"""12-language ASR error-rate metrics aligned with BM-Bench M3 & FLEURS/Whisper conventions.

- zh / yue / ja / ko: CJK/Kana/Hangul CER (matching eval/colab/sensevoice_asr/metrics.py)
- th: Thai CER (Thai script has no word spaces; punctuation & whitespace stripped)
- ar: Arabic WER (tashkeel diacritics + tatweel stripped; exact Arabic word match)
- en / ru / fr / de / es / pt / it: Unicode-aware WER (preserves accents & Cyrillic, lowercased)
- mixed: Mixed Error Rate (MER) for ZH+EN code-switching
"""

from __future__ import annotations

import re
import unicodedata

_TAG_RE = re.compile(r"<\|[^|]+\|>")
_CJK_RE = re.compile(r"[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]")
_THAI_CHAR_RE = re.compile(r"[\u0e00-\u0e7f]")
_AR_DIACRITICS_RE = re.compile(r"[\u0610-\u061a\u064b-\u065f\u0670\u06d6-\u06ed\u0640]")
_EN_WORD_RE = re.compile(r"[a-z0-9]+(?:'[a-z0-9]+)?")
_MIXED_RE = re.compile(r"[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]|[a-z0-9]+(?:'[a-z0-9]+)?")
_UNI_WORD_RE = re.compile(r"[^\W_]+(?:'[^\W_]+)?", re.UNICODE)

CER_LANGS = {"zh", "yue", "ja", "ko", "th"}


def strip_tags(text: str) -> str:
    return _TAG_RE.sub("", text or "").strip()


def normalize_text(lang: str, text: str) -> str:
    s = unicodedata.normalize("NFKC", strip_tags(text)).lower()
    if lang == "ar":
        s = _AR_DIACRITICS_RE.sub("", s)
    return s


def tokenize_for_lang(lang: str, text: str) -> list[str]:
    s = normalize_text(lang, text)
    if lang == "en":
        return _EN_WORD_RE.findall(s)
    if lang == "mixed":
        return _MIXED_RE.findall(s)
    if lang in ("zh", "yue", "ja", "ko"):
        out: list[str] = []
        i, n = 0, len(s)
        while i < n:
            ch = s[i]
            if _CJK_RE.match(ch):
                out.append(ch)
                i += 1
            elif ch.isalnum():
                j = i + 1
                while j < n and not _CJK_RE.match(s[j]) and (s[j].isalnum() or s[j] == "'"):
                    j += 1
                out.append(s[i:j])
                i = j
            else:
                i += 1
        return out
    if lang == "th":
        out = []
        i, n = 0, len(s)
        while i < n:
            ch = s[i]
            if _THAI_CHAR_RE.match(ch):
                out.append(ch)
                i += 1
            elif ch.isalnum():
                j = i + 1
                while j < n and not _THAI_CHAR_RE.match(s[j]) and (s[j].isalnum() or s[j] == "'"):
                    j += 1
                out.append(s[i:j])
                i = j
            else:
                i += 1
        return out
    return _UNI_WORD_RE.findall(s)


def levenshtein_ops(ref: list[str], hyp: list[str]) -> tuple[int, int, int, int]:
    n, m = len(ref), len(hyp)
    if n == 0:
        return m, 0, 0, m
    if m == 0:
        return n, 0, n, 0
    dp = [[0] * (m + 1) for _ in range(n + 1)]
    op = [[0] * (m + 1) for _ in range(n + 1)]
    for i in range(1, n + 1):
        dp[i][0] = i
        op[i][0] = 2
    for j in range(1, m + 1):
        dp[0][j] = j
        op[0][j] = 3
    for i in range(1, n + 1):
        ri = ref[i - 1]
        dpi, dpp, opi = dp[i], dp[i - 1], op[i]
        for j in range(1, m + 1):
            cost = 0 if ri == hyp[j - 1] else 1
            sub_v = dpp[j - 1] + cost
            del_v = dpp[j] + 1
            ins_v = dpi[j - 1] + 1
            if sub_v <= del_v and sub_v <= ins_v:
                dpi[j] = sub_v
                opi[j] = 0 if cost == 0 else 1
            elif del_v <= ins_v:
                dpi[j] = del_v
                opi[j] = 2
            else:
                dpi[j] = ins_v
                opi[j] = 3
    sub = dele = ins = 0
    i, j = n, m
    while i > 0 or j > 0:
        code = op[i][j]
        if code == 0:
            i -= 1
            j -= 1
        elif code == 1:
            sub += 1
            i -= 1
            j -= 1
        elif code == 2:
            dele += 1
            i -= 1
        else:
            ins += 1
            j -= 1
    return dp[n][m], sub, dele, ins


def corpus_error_rate(lang: str, refs: list[str], hyps: list[str]) -> dict:
    tot_err = tot_ref = tot_sub = tot_del = tot_ins = empty_hyps = 0
    for r, h in zip(refs, hyps):
        rt = tokenize_for_lang(lang, r)
        ht = tokenize_for_lang(lang, h)
        if not rt:
            continue
        if not ht:
            empty_hyps += 1
        e, s, d, i = levenshtein_ops(rt, ht)
        tot_err += e
        tot_ref += len(rt)
        tot_sub += s
        tot_del += d
        tot_ins += i
    rate = (tot_err / tot_ref) if tot_ref > 0 else 0.0
    metric = "mer" if lang == "mixed" else ("cer" if lang in CER_LANGS else "wer")
    return {
        "metric": metric,
        "rate": round(rate, 4),
        "ratePct": round(rate * 100.0, 2),
        "errors": tot_err,
        "refUnits": tot_ref,
        "sub": tot_sub,
        "del": tot_del,
        "ins": tot_ins,
        "emptyHyps": empty_hyps,
        "n": len(refs),
    }
