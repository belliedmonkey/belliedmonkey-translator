#!/usr/bin/env python3
"""Deterministic RLVR reward & verifier for P_SEG_PROMPT (BEL-416).

Strictly mirrors BelliedMonkey's production segmentation+translation contract:
  - app/listen-core.js: SEG_ABBR, SEG_RATIO_MIN/MAX (0.55..1.8), parseSegReply,
    remSuffixRaw, normSuffixText, remainderCoveredBySegments, trimDupSource
  - eval/bench/runners/model-mt.js: parseContractOutput (force / remainderHeld / non-empty)
  - docs/qa/checks/entity-check.js: deterministic numeric conservation

Total reward R in [-1.0, +1.0]:
  - Gate G_fmt: valid JSON matching parseSegReply, zero <think> / prose leakage
  - R_struct (weight 0.65):
      r_force           (0.18): force=true -> remainder=="", force=false -> exact incomplete tail hold
      r_suffix_conserve (0.15): remSuffixRaw + !remainderCoveredBySegments + SEG_RATIO + src conservation + no ctx repeat
      r_boundary_f1     (0.14): semantic segment boundary F1 vs gold segments
      r_abbr_comma_num  (0.10): zero splits on SEG_ABBR, inside numbers/decimals, or mid-clause commas
      r_entity_lang     (0.08): numeric entity conservation + target script check
  - R_mt (weight 0.35):
      Arm A: chrF-style char n-gram F1 vs gold_tr + length-ratio guard
      Arm B: 0.30 * chrF + 0.70 * clamp(1 - metricx_err / 10.0, 0, 1)
      Gated by anti-reward-hacking guard (scaled to 0.1x unless G_fmt & r_suffix_conserve>=0.7 & r_force>=0.5).
"""

from __future__ import annotations

import json
import math
import re
import unicodedata
from collections import Counter
from typing import Any

SEG_RATIO_MIN = 0.55
SEG_RATIO_MAX = 1.80

# Exact port of app/listen-core.js:1404 SEG_ABBR, split into always-non-terminal titles/prefixes
# vs context-dependent abbreviations (a.m./p.m./etc./Inc./Ltd./Co./U.S./U.K.) that CAN end a sentence.
SEG_ABBR_ALWAYS_RE = re.compile(
    r"(?:\b(?:Mr|Mrs|Ms|Dr|Prof|Sr|Jr|St|Mt|vs|e\.g|i\.e|Nos|Fig|Approx))\.$",
    re.I,
)
SEG_ABBR_CTX_RE = re.compile(
    r"(?:\b(?:etc|U\.S|U\.K|Inc|Ltd|Co)|(?:^|[^A-Za-z])(?:a\.m|p\.m))\.$",
    re.I,
)

RE_HAN = re.compile(r"[\u4e00-\u9fff]")
RE_KANA = re.compile(r"[\u3040-\u30ff]")
RE_THAI = re.compile(r"[\u0e00-\u0e7f]")
RE_LATIN = re.compile(r"[A-Za-z]")
RE_WORDS = re.compile(r"[A-Za-z0-9]+(?:['’-][A-Za-z0-9]+)*")
RE_NUMBERS = re.compile(r"(?<![A-Za-z0-9])\d+(?:,\d{3})*(?:\.\d+)?%?")
RE_THINK = re.compile(r"<think>.*?</think>", re.S)


def is_norm_char(ch: str) -> bool:
    cat = unicodedata.category(ch)
    return cat[0] in ("L", "M", "N")


def norm_suffix_text(s: str | None) -> str:
    return "".join(ch for ch in str(s or "") if is_norm_char(ch))


def norm_dup_text(s: str | None) -> str:
    return norm_suffix_text(s).lower()


def rem_suffix_raw(buf: str, rem: str) -> dict[str, Any] | None:
    """Exact port of app/listen-core.js:2417 remSuffixRaw."""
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


def seg_counts(s: str) -> dict[str, int]:
    t = str(s or "")
    return {
        "cjk": len(RE_HAN.findall(t)) + len(RE_KANA.findall(t)),
        "thai": len(RE_THAI.findall(t)),
        "words": len(RE_WORDS.findall(t)),
    }


def unit_count(s: str) -> int:
    c = seg_counts(s)
    return max(c["cjk"], c["thai"], c["words"], 1)


def remainder_covered_by_segments(segs: list[dict[str, str]], rem: str) -> bool:
    r = norm_dup_text(rem)
    if not r:
        return False
    joined = norm_dup_text("".join(x.get("source", "") for x in segs))
    if not joined or len(r) > len(joined):
        return False
    return joined.endswith(r)


def parse_seg_reply(raw: str, buffer: str = "", last_ctx: str = "") -> dict[str, Any]:
    """Exact port of app/listen-core.js:1906 parseSegReply + strict hygiene metadata."""
    orig = str(raw or "").strip()
    if not orig:
        return {"ok": False, "reason": "empty", "cleanJson": False, "hasThink": False}

    has_think = "<think>" in orig or "</think>" in orig
    s = RE_THINK.sub("", orig).strip()
    has_fence = s.startswith("```") or s.endswith("```")
    s_stripped = re.sub(r"^```[a-z]*\s*", "", s, flags=re.I)
    s_stripped = re.sub(r"```\s*$", "", s_stripped).strip()
    a = s_stripped.find("{")
    b = s_stripped.rfind("}")
    if a < 0 or b <= a:
        return {"ok": False, "reason": "json", "cleanJson": False, "hasThink": has_think}
    has_extra_prose = (a > 0) or (b < len(s_stripped) - 1) or has_fence
    try:
        j = json.loads(s_stripped[a : b + 1])
    except Exception:
        return {"ok": False, "reason": "json", "cleanJson": False, "hasThink": has_think}

    if not isinstance(j, dict) or not isinstance(j.get("segments"), list):
        return {"ok": False, "reason": "schema", "cleanJson": False, "hasThink": has_think}

    segs: list[dict[str, str]] = []
    for it in j["segments"]:
        if not isinstance(it, dict):
            return {"ok": False, "reason": "schema", "cleanJson": False, "hasThink": has_think}
        src = str(it.get("source") or "").strip()
        tr = str(it.get("translation") or "").strip()
        if not src or not tr:
            return {"ok": False, "reason": "schema", "cleanJson": False, "hasThink": has_think}
        segs.append({"source": src, "translation": tr})

    rem_val = j.get("remainder")
    if rem_val is not None and not isinstance(rem_val, str):
        return {"ok": False, "reason": "schema", "cleanJson": False, "hasThink": has_think}
    remainder = (rem_val or "").strip()

    ratio = 1.0
    rem_raw = None
    if buffer and segs:
        buf = str(buffer).strip()
        rem_raw = rem_suffix_raw(buf, remainder) if remainder else None
        target = buf[: rem_raw["start"]] if rem_raw else buf
        joined = "".join(x["source"] for x in segs)
        ratio = unit_count(joined) / unit_count(target)
        if ratio < SEG_RATIO_MIN or ratio > SEG_RATIO_MAX:
            return {
                "ok": False,
                "reason": "drift",
                "ratio": ratio,
                "cleanJson": not (has_think or has_extra_prose),
                "hasThink": has_think,
            }

    return {
        "ok": True,
        "reason": "ok",
        "segments": segs,
        "remainder": remainder,
        "remRaw": rem_raw,
        "ratio": ratio,
        "cleanJson": not (has_think or has_extra_prose),
        "hasThink": has_think,
        "hasExtraProse": has_extra_prose,
    }


def char_ngram_f1(pred: str, ref: str, max_n: int = 4) -> float:
    """Fast deterministic chrF-like score in [0, 1] across char 1..max_n grams."""
    p = re.sub(r"\s+", " ", str(pred or "").strip()).lower()
    r = re.sub(r"\s+", " ", str(ref or "").strip()).lower()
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


def extract_digits_set(s: str) -> set[str]:
    out = set()
    for m in RE_NUMBERS.findall(str(s or "")):
        out.add(m.replace(",", "").rstrip("%"))
    return out


def check_target_script(tr: str, tgt_lang: str) -> bool:
    t = str(tr or "").strip()
    if not t:
        return False
    if tgt_lang.startswith("zh"):
        return len(RE_HAN.findall(t)) >= 2
    if tgt_lang == "en":
        return len(RE_LATIN.findall(t)) >= 2 and (len(RE_HAN.findall(t)) == 0)
    if tgt_lang == "th":
        return len(RE_THAI.findall(t)) >= 3 and (len(RE_HAN.findall(t)) == 0)
    if tgt_lang == "ja":
        return (len(RE_KANA.findall(t)) + len(RE_HAN.findall(t))) >= 2
    return True


def _boundary_positions(seg_texts: list[str]) -> list[int]:
    """Cumulative normalized character lengths marking segment split boundaries."""
    pos = []
    acc = 0
    for s in seg_texts:
        acc += len(norm_dup_text(s))
        pos.append(acc)
    return pos


def boundary_f1_score(pred_srcs: list[str], gold_srcs: list[str], tol: int = 3) -> float:
    if not gold_srcs and not pred_srcs:
        return 1.0
    if not gold_srcs or not pred_srcs:
        return 0.0
    p_pos = _boundary_positions(pred_srcs)
    g_pos = _boundary_positions(gold_srcs)
    matched_g: set[int] = set()
    hits = 0
    for pp in p_pos:
        for gi, gp in enumerate(g_pos):
            if gi not in matched_g and abs(pp - gp) <= tol:
                matched_g.add(gi)
                hits += 1
                break
    prec = hits / len(p_pos)
    rec = hits / len(g_pos)
    return (2 * prec * rec / (prec + rec)) if (prec + rec) > 0 else 0.0


def score_pseg_rollout(
    raw_output: str,
    sample: dict[str, Any],
    metricx_error: float | None = None,
    use_metricx: bool = False,
) -> dict[str, Any]:
    """Compute exact RLVR reward and detailed diagnostics for one rollout."""
    buf = sample["buffer"]
    force = bool(sample["force"])
    gold_segs = sample.get("gold_segments", [])  # list of {"source": ..., "translation": ...}
    gold_rem = str(sample.get("gold_remainder") or "").strip()
    tgt_lang = sample.get("targetLang", "zh-CN")
    src_lang = sample.get("sourceLang", "en")
    last_ctx = str(sample.get("lastContextText") or "").strip()

    parsed = parse_seg_reply(raw_output, buffer=buf, last_ctx=last_ctx)
    if not parsed["ok"]:
        return {
            "reward": -1.0,
            "formatOk": False,
            "reason": parsed["reason"],
            "contractPass": False,
            "components": {},
        }

    segs = parsed["segments"]
    rem = parsed["remainder"]

    # 1. r_force (0.18)
    if force:
        r_force = 1.0 if rem == "" else -0.5
        force_ok = rem == ""
        rem_hold_ok = True
    else:
        force_ok = True
        if gold_rem:
            if not rem:
                r_force = 0.0
                rem_hold_ok = False
            else:
                rem_hold_ok = True
                sim_rem = char_ngram_f1(norm_dup_text(rem), norm_dup_text(gold_rem), max_n=3)
                r_force = 0.30 + 0.70 * sim_rem
        else:
            rem_hold_ok = True
            if rem == "":
                r_force = 1.0
            elif not segs and norm_dup_text(rem) == norm_dup_text(buf):
                r_force = 0.0  # allRem mistake on complete sentence
            else:
                r_force = 0.2

    # 2. r_suffix_conserve (0.15)
    rem_suffix_ok = True
    if rem:
        rem_raw = rem_suffix_raw(buf, rem)
        rem_suffix_ok = (rem_raw is not None) and (not remainder_covered_by_segments(segs, rem))
    else:
        rem_raw = None

    target_src = buf[: rem_raw["start"]] if rem_raw else ("" if (not segs and rem) else buf)
    pred_joined_src = (" " if src_lang == "en" else "").join(x["source"] for x in segs).strip()
    gold_joined_src = (" " if src_lang == "en" else "").join(x["source"] for x in gold_segs).strip()

    if not gold_segs:
        # Expect all-incomplete (segments == [], remainder == buf)
        src_conserve = 1.0 if (not segs and rem_suffix_ok and norm_dup_text(rem) == norm_dup_text(buf)) else 0.0
    else:
        src_conserve = char_ngram_f1(norm_dup_text(pred_joined_src), norm_dup_text(target_src or gold_joined_src), max_n=3)
        if not rem_suffix_ok:
            src_conserve *= 0.25

    # Context non-duplication penalty (mirrors trimDupSource)
    ctx_dup_penalty = 0.0
    if last_ctx and segs:
        lc_norm = norm_dup_text(last_ctx)
        s0_norm = norm_dup_text(segs[0]["source"])
        buf_norm = norm_dup_text(buf)
        if len(lc_norm) >= 8 and s0_norm.startswith(lc_norm) and not buf_norm.startswith(lc_norm):
            ctx_dup_penalty = 0.30

    r_suffix_conserve = max(0.0, src_conserve - ctx_dup_penalty)

    # 3. r_boundary_f1 (0.14)
    r_boundary = boundary_f1_score([x["source"] for x in segs], [x["source"] for x in gold_segs])

    # 4. r_abbr_comma_num (0.10) — no split on SEG_ABBR, inside numbers, or mid-clause comma
    gold_bpos = _boundary_positions([x["source"] for x in gold_segs])
    pred_bpos = _boundary_positions([x["source"] for x in segs])
    abbr_bad = False
    for idx in range(len(segs) - 1):
        s_cur = segs[idx]["source"].strip()
        s_nxt = segs[idx + 1]["source"].strip()
        if SEG_ABBR_ALWAYS_RE.search(s_cur):
            abbr_bad = True
            break
        if SEG_ABBR_CTX_RE.search(s_cur):
            # Context-dependent abbr (a.m./p.m./etc./Inc.) is a bad split unless it aligns with
            # a true gold boundary OR next segment starts a new sentence (not lowercase continuation).
            near_gold = any(abs(pred_bpos[idx] - gp) <= 3 for gp in gold_bpos)
            starts_lower = bool(re.match(r"^[a-z]", s_nxt))
            if starts_lower or (gold_bpos and not near_gold):
                abbr_bad = True
                break
        if re.search(r"\d\.?$", s_cur) and re.match(r"^\d", s_nxt):
            abbr_bad = True
            break
        if s_cur.endswith(",") or s_cur.endswith("，"):
            if len(segs) > max(1, len(gold_segs)):
                abbr_bad = True
                break
    r_abbr = 0.0 if abbr_bad else 1.0

    # 5. r_entity_lang (0.08)
    pred_joined_tr = (" " if tgt_lang == "en" else "").join(x["translation"] for x in segs).strip()
    gold_joined_tr = (" " if tgt_lang == "en" else "").join(x["translation"] for x in gold_segs).strip()
    if not gold_segs:
        r_entity_lang = 1.0 if not segs else 0.0
    else:
        src_nums = extract_digits_set(gold_joined_src)
        tr_nums = extract_digits_set(pred_joined_tr)
        num_ok = (len(src_nums - tr_nums) == 0) if src_nums else True
        lang_ok = all(check_target_script(x["translation"], tgt_lang) for x in segs)
        r_entity_lang = (0.5 if num_ok else 0.0) + (0.5 if lang_ok else 0.0)

    r_struct = (
        0.18 * max(0.0, r_force)
        + 0.15 * r_suffix_conserve
        + 0.14 * r_boundary
        + 0.10 * r_abbr
        + 0.08 * r_entity_lang
    )
    if r_force < 0:
        r_struct += 0.18 * r_force  # carry negative force violation penalty

    # 6. R_mt (0.35) with anti-reward-hacking gate
    if not gold_segs:
        r_mt_raw = 1.0 if not segs else 0.0
    else:
        chrf = char_ngram_f1(pred_joined_tr, gold_joined_tr, max_n=4)
        len_ratio = len(pred_joined_tr) / max(1, len(gold_joined_tr))
        len_guard = 1.0 if (0.45 <= len_ratio <= 2.2) else 0.4
        chrf_guarded = chrf * len_guard
        if use_metricx and metricx_error is not None:
            r_mx = max(0.0, min(1.0, 1.0 - float(metricx_error) / 10.0))
            r_mt_raw = 0.30 * chrf_guarded + 0.70 * r_mx
        else:
            r_mt_raw = chrf_guarded

    anti_hack_pass = (r_suffix_conserve >= 0.70) and (r_force >= 0.50) and (not abbr_bad)
    r_mt = 0.35 * (r_mt_raw if anti_hack_pass else 0.10 * r_mt_raw)

    # Hygiene penalty for <think> or markdown fences/prose
    hygiene_pen = 0.0
    if parsed.get("hasThink"):
        hygiene_pen += 0.50
    elif parsed.get("hasExtraProse"):
        hygiene_pen += 0.15

    total = max(-1.0, min(1.0, r_struct + r_mt - hygiene_pen))

    # Exact BM-Bench M2 parseContractOutput pass definition
    if gold_segs:
        contract_pass = bool(
            parsed["ok"]
            and len(segs) > 0
            and force_ok
            and (True if force else (bool(rem) if gold_rem else True))
            and rem_suffix_ok
            and not abbr_bad
            and bool(pred_joined_tr)
            and ctx_dup_penalty == 0.0
        )
    else:
        contract_pass = bool(parsed["ok"] and len(segs) == 0 and rem_suffix_ok and bool(rem))

    return {
        "reward": round(total, 5),
        "formatOk": True,
        "reason": "ok",
        "contractPass": contract_pass,
        "joinedSource": pred_joined_src,
        "joinedTranslation": pred_joined_tr,
        "remainder": rem,
        "cleanJson": parsed.get("cleanJson", False),
        "hasThink": parsed.get("hasThink", False),
        "components": {
            "r_force": round(r_force, 4),
            "r_suffix_conserve": round(r_suffix_conserve, 4),
            "r_boundary": round(r_boundary, 4),
            "r_abbr": round(r_abbr, 4),
            "r_entity_lang": round(r_entity_lang, 4),
            "r_mt_raw": round(r_mt_raw, 4),
            "anti_hack_pass": anti_hack_pass,
            "hygiene_pen": hygiene_pen,
        },
    }
