#!/usr/bin/env python3
"""Deterministic RLVR reward & verifier for BM-Learn L1.2 AI Sentence Notes (BEL-416).

Strictly mirrors BelliedMonkey's production learning notes contract:
  - extension/learn/notes.js: buildPrompt(explainLang), parseNotes(raw), notesMatchSentence(notes, sentence)
  - eval/bench/runners/learn.js: checkStrictSourceGrounded, checkWrongSideFromTranslation

Exact target JSON shape:
  {"words":[{"w":"...","g":"..."}],"phrases":[{"p":"...","g":"..."}],"grammar":"..."}
  - 3..6 key words with glosses in explainLang
  - 1..3 phrases/collocations with glosses in explainLang
  - 1 concise grammar point in explainLang
  - EVERY w and p MUST appear verbatim (case-insensitive substring) in the Sentence — NEVER
    lemmatized, NEVER discontinuous with "...", NEVER pulled from the Translation (even when lang="und").
"""

from __future__ import annotations

import json
import re
from typing import Any

RE_THINK = re.compile(r"<think>.*?</think>", re.S)
RE_HAN = re.compile(r"[\u4e00-\u9fff]")
RE_KANA = re.compile(r"[\u3040-\u30ff]")
RE_LATIN = re.compile(r"[A-Za-z]")
RE_ALNUM_OR_CJK = re.compile(r"[A-Za-z0-9\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af\u0e00-\u0e7f]")
RE_DISCONTINUOUS = re.compile(r"\.{2,}|…+|⋯+|[~〜～]|_{2,}|—{2,}")

EN_TRIVIAL_STOP = {
    "a", "an", "the", "to", "of", "in", "on", "at", "is", "are", "was", "were",
    "it", "he", "she", "we", "they", "i", "and", "or", "but", "for", "by", "be",
}


def build_l12_system_prompt(explain_lang: str = "zh-CN") -> str:
    """Exact byte-for-byte match to extension/learn/notes.js:81-92."""
    return (
        "You are a language-learning assistant. The learner is studying the "
        "language the Sentence is written in; the Translation is in the learner's "
        "own language and is context only. Produce concise study notes: every word "
        "and phrase must be picked FROM THE SENTENCE ONLY, copied verbatim — never "
        "from the Translation. Write all glosses and explanations in "
        + (explain_lang or "zh-CN")
        + ". The grammar point must be about the Sentence's "
        "language. Respond with ONLY a JSON object, no markdown, in exactly this shape: "
        '{"words":[{"w":"...","g":"..."}],"phrases":[{"p":"...","g":"..."}],"grammar":"..."} '
        "— 3 to 6 key words with glosses, 1 to 3 phrases or collocations, and one "
        "grammar point worth knowing."
    )


def build_l12_user_prompt(sentence: str, translation: str, lang: str = "und") -> str:
    """Exact byte-for-byte match to extension/learn/notes.js:231-232."""
    return f"Sentence ({lang or 'und'}): {sentence}\nTranslation: {translation}"


def parse_notes(raw: str) -> tuple[dict[str, Any] | None, dict[str, bool]]:
    """Exact port of extension/learn/notes.js:98-119 plus hygiene flags."""
    orig = str(raw or "").strip()
    has_think = "<think>" in orig or "</think>" in orig
    s = RE_THINK.sub("", orig).strip()
    has_fence = s.startswith("```") or s.endswith("```")
    s_strip = re.sub(r"^```[a-z]*\s*", "", s, flags=re.I)
    s_strip = re.sub(r"```\s*$", "", s_strip).strip()
    a = s_strip.find("{")
    b = s_strip.rfind("}")
    meta = {
        "hasThink": has_think,
        "hasExtraProse": has_fence or (a > 0) or (b >= 0 and b < len(s_strip) - 1),
    }
    if a < 0 or b <= a:
        return None, meta
    try:
        j = json.loads(s_strip[a : b + 1])
    except Exception:
        return None, meta
    if not isinstance(j, dict):
        return None, meta

    def clean_pair(arr: Any, key: str, limit: int) -> list[dict[str, str]]:
        if not isinstance(arr, list):
            return []
        out = []
        for x in arr:
            if isinstance(x, dict) and isinstance(x.get(key), str) and isinstance(x.get("g"), str):
                kval = x[key].strip()
                gval = x["g"].strip()
                if kval and gval:
                    out.append({key: kval, "g": gval})
        return out[:limit]

    parsed = {
        "words": clean_pair(j.get("words"), "w", 8),
        "phrases": clean_pair(j.get("phrases"), "p", 4),
        "grammar": j.get("grammar", "").strip() if isinstance(j.get("grammar"), str) else "",
    }
    if not parsed["words"] and not parsed["phrases"] and not parsed["grammar"]:
        return None, meta
    return parsed, meta


def check_explain_lang(text: str, explain_lang: str) -> bool:
    t = str(text or "").strip()
    if not t:
        return False
    if explain_lang.startswith("zh"):
        return len(RE_HAN.findall(t)) >= 2
    if explain_lang.startswith("en"):
        return len(RE_LATIN.findall(t)) >= 4
    return True


def is_substantive_entry(entry: str, sentence_lang: str, is_phrase: bool) -> bool:
    e = entry.strip()
    if not e or not RE_ALNUM_OR_CJK.search(e):
        return False
    if RE_DISCONTINUOUS.search(e):
        return False
    low = e.lower()
    if sentence_lang == "en":
        toks = re.findall(r"[a-z0-9]+(?:['-][a-z0-9]+)*", low)
        if not toks:
            return False
        if is_phrase:
            return len(toks) >= 2 and len(e) >= 5
        return len(e) >= 3 and (low not in EN_TRIVIAL_STOP)
    # CJK / JA / ZH
    if is_phrase:
        return len(e) >= 3
    return len(e) >= 2


def score_l12_rollout(raw_output: str, sample: dict[str, Any]) -> dict[str, Any]:
    """Compute exact RLVR reward & BM-Learn L1.2 compliance diagnostics."""
    sentence = str(sample["text"])
    translation = str(sample["tr"])
    explain_lang = str(sample.get("explainLang") or "zh-CN")
    src_lang = str(sample.get("lang") or "en")

    parsed, meta = parse_notes(raw_output)
    if parsed is None:
        return {
            "reward": -1.0,
            "jsonOk": False,
            "schemaComplete": False,
            "strictVerbatimCard": False,
            "wrongSide": False,
            "verbatimRatio": 0.0,
            "components": {},
        }

    s_low = sentence.lower()
    t_low = translation.lower()
    words = parsed["words"]
    phrases = parsed["phrases"]
    grammar = parsed["grammar"]
    entries = [("word", x["w"], x["g"]) for x in words] + [("phrase", x["p"], x["g"]) for x in phrases]

    # 1. Exact verbatim check (mirroring eval/bench/runners/learn.js:898)
    total_entries = len(entries)
    exact_hits = 0
    tr_only_hits = 0
    substantive_hits = 0
    seen_entries: set[str] = set()
    dup_count = 0

    for kind, txt, gloss in entries:
        low = txt.lower()
        if low in seen_entries:
            dup_count += 1
        seen_entries.add(low)
        in_s = low in s_low
        in_t = (low in t_low) and not in_s
        if in_s:
            exact_hits += 1
        if in_t:
            tr_only_hits += 1
        if is_substantive_entry(txt, src_lang, is_phrase=(kind == "phrase")):
            substantive_hits += 1

    verbatim_ratio = (exact_hits / total_entries) if total_entries > 0 else 0.0
    strict_verbatim_card = (total_entries > 0) and (exact_hits == total_entries)
    wrong_side = (tr_only_hits > 0) and (exact_hits == 0)

    # 2. Schema completeness: words 3..6, phrases 1..3, grammar >= 15 chars
    words_ok = 3 <= len(words) <= 6
    phrases_ok = 1 <= len(phrases) <= 3
    grammar_ok = 15 <= len(grammar) <= 320
    schema_complete = words_ok and phrases_ok and bool(grammar)

    r_schema = (
        (0.40 if words_ok else (0.15 if len(words) >= 2 else 0.0))
        + (0.35 if phrases_ok else 0.0)
        + (0.25 if grammar_ok else (0.10 if grammar else 0.0))
    )

    # 3. Verbatim reward (heaviest weight: 0.45)
    # Give crisp bonus for 100% strict card so GRPO strongly pushes 90% -> 100%
    if wrong_side:
        r_verbatim = -1.0
    else:
        r_verbatim = 0.65 * verbatim_ratio + (0.35 if strict_verbatim_card else 0.0)
        if tr_only_hits > 0:
            r_verbatim = max(-0.5, r_verbatim - 0.35 * tr_only_hits)

    # 4. Anti-hack substantive & non-duplicate quality (0.18)
    subst_ratio = (substantive_hits / total_entries) if total_entries > 0 else 0.0
    dup_pen = min(0.5, 0.25 * dup_count)
    # Reject copying the entire sentence as a word/phrase
    full_copy_pen = 0.35 if any(len(txt) >= 0.75 * len(sentence) for _, txt, _ in entries) else 0.0
    r_substantive = max(0.0, subst_ratio - dup_pen - full_copy_pen)

    # 5. Explanation language & conciseness (0.17)
    gloss_lang_ok = (
        sum(1 for _, _, g in entries if check_explain_lang(g, explain_lang)) / max(1, total_entries)
    )
    gram_lang_ok = 1.0 if check_explain_lang(grammar, explain_lang) else 0.0
    non_taut = sum(1 for _, txt, g in entries if txt.lower() != g.lower()) / max(1, total_entries)
    r_explain = 0.45 * gloss_lang_ok + 0.35 * gram_lang_ok + 0.20 * non_taut

    # 6. Hygiene penalty for <think> or markdown fences
    hygiene_pen = 0.0
    if meta["hasThink"]:
        hygiene_pen += 0.50
    elif meta["hasExtraProse"]:
        hygiene_pen += 0.15

    total = 0.45 * r_verbatim + 0.20 * r_schema + 0.18 * r_substantive + 0.17 * r_explain - hygiene_pen
    total = max(-1.0, min(1.0, total))

    return {
        "reward": round(total, 5),
        "jsonOk": True,
        "schemaComplete": schema_complete,
        "strictVerbatimCard": strict_verbatim_card,
        "wrongSide": wrong_side,
        "verbatimRatio": round(verbatim_ratio, 4),
        "totalEntries": total_entries,
        "exactEntries": exact_hits,
        "wordsCount": len(words),
        "phrasesCount": len(phrases),
        "hasThink": meta["hasThink"],
        "parsed": parsed,
        "components": {
            "r_verbatim": round(r_verbatim, 4),
            "r_schema": round(r_schema, 4),
            "r_substantive": round(r_substantive, 4),
            "r_explain": round(r_explain, 4),
            "hygiene_pen": hygiene_pen,
        },
    }
