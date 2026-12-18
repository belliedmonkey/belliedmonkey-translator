#!/usr/bin/env python3
"""ASR error-rate metrics aligned with BM-Bench M3 (`eval/bench/runners/model-asr.js`).

- ZH / JA / KO / YUE: Character Error Rate (CER), punctuation & whitespace stripped
- EN: Word Error Rate (WER), lowercased, apostrophes preserved, punctuation stripped
- Mixed ZH+EN (ASCEND & clean-spliced code-switching): Mixed Error Rate (MER) —
  each CJK character is 1 unit, each contiguous Latin/digit word is 1 unit.
"""

from __future__ import annotations

import re
import unicodedata

_SV_TAG_RE = re.compile(r"<\|[^|]+\|>")
_CJK_RE = re.compile(r"[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]")
_EN_WORD_RE = re.compile(r"[a-z0-9]+(?:'[a-z0-9]+)?")
_MIXED_RE = re.compile(r"[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]|[a-z0-9]+(?:'[a-z0-9]+)?")


def strip_sensevoice_tags(text: str) -> str:
    return _SV_TAG_RE.sub("", text or "").strip()


def normalize_nfkc(text: str) -> str:
    return unicodedata.normalize("NFKC", strip_sensevoice_tags(text)).lower()


def tokenize_for_lang(lang: str, text: str) -> list[str]:
    s = normalize_nfkc(text)
    if lang == "en":
        return _EN_WORD_RE.findall(s)
    if lang == "mixed":
        return _MIXED_RE.findall(s)
    if lang in ("zh", "yue", "ja", "ko"):
        # Keep CJK/Kana/Hangul chars plus alphanumeric units so numbers/English inside ZH aren't dropped
        out: list[str] = []
        i = 0
        n = len(s)
        while i < n:
            ch = s[i]
            if _CJK_RE.match(ch):
                out.append(ch)
                i += 1
            elif ch.isalnum():
                j = i + 1
                while j < n and (s[j].isalnum() or s[j] == "'"):
                    j += 1
                out.append(s[i:j])
                i = j
            else:
                i += 1
        return out
    return _EN_WORD_RE.findall(s)


def levenshtein_ops(ref: list[str], hyp: list[str]) -> tuple[int, int, int, int]:
    """Returns (total_errors, sub, del, ins)."""
    n, m = len(ref), len(hyp)
    if n == 0:
        return m, 0, 0, m
    if m == 0:
        return n, 0, n, 0
    dp = [[0] * (m + 1) for _ in range(n + 1)]
    op = [[0] * (m + 1) for _ in range(n + 1)]  # 0=eq, 1=sub, 2=del, 3=ins
    for i in range(1, n + 1):
        dp[i][0] = i
        op[i][0] = 2
    for j in range(1, m + 1):
        dp[0][j] = j
        op[0][j] = 3
    for i in range(1, n + 1):
        ri = ref[i - 1]
        dpi = dp[i]
        dpp = dp[i - 1]
        opi = op[i]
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
    metric = "wer" if lang == "en" else ("mer" if lang == "mixed" else "cer")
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
