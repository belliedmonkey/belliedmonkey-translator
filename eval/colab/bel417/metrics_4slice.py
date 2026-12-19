#!/usr/bin/env python3
"""Deterministic slice-specific evaluators for BEL-417 (100% aligned with BM-Bench JS rules).

Implements:
  - Slice 1 (zh_th): Thai / Chinese script purity + zero cross-script residue
  - Slice 2 (en_zhtw): Exact port of eval/bench/runners/model-simul.js SIMPLIFIED_ONLY_CHARS (175)
                       + expanded 40-term Mainland IT lexical blacklist
  - Slice 3 (ux09_subtitle): Exact port of eval/bench/runners/web-subtitle.js measureWrappedLines
                             at Desktop (860px * 0.82 = 705px, 22px font) & Mobile (393px * 0.82 = 322px, 16px font)
  - Slice 4 (tech_code_entity): Exact byte/span preservation for code/CLI/URL/LaTeX/JSON + William I trap check
"""

from __future__ import annotations

import math
import re
from typing import Any

# Exact 175 Mainland-only Simplified Han characters from eval/bench/runners/model-simul.js:75-87
SIMPLIFIED_ONLY_CHARS = set([
    '软','体','务','网','络','标','数','据','库','视','频','盘','设','备','显','键',
    '缓','输','转','换','译','简','这','个','为','与','对','将','从','经','过','时',
    '间','计','机','处','执','发','现','连','优','测','试','错','误','报','统','项',
    '录','单','档','资','讯','宽','迟','响','应','码','钥','权','证','书','签','溃',
    '坏','动','业','无','给','让','说','话','请','读','写','载','储','检','补','断',
    '滤','态','栏','级','节','构','帧','组','线','织','纤','蓝','质','认','导','营',
    '产','运','济','国','华','东','车','电','脑','语','点','击','开','关','门','问',
    '题','页','类','图','画','声','听','见','观','觉','记','编','辑','删','复','旧',
    '长','两','万','亿','币','圆','场','区','厂','广','边','达','实','际','验','尽',
    '满','总','结','绝','续','继','维','护','办','仪','摄','虽','仅','来','会','们',
    '样','种','条','约','专','当','卫','汇','却','并','进','还','远','内','没',
])

# Expanded Mainland lexical leaks (even when converted to Traditional script)
MAINLAND_LEXICAL_LEAKS = [
    '軟件', '服務器', '內存', '内存', '鼠標', '網絡', '數據庫', '視頻', '默認',
    '硬件', '固件', '硬盤', '操作系統', '打印機', '帶寬', '屏幕', '質量',
    '分辨率', '插件', '兼容', '激活', '音頻',
    '緩存', '缓存', '文件', '登錄', '登录', '賬號', '帳號', '出租車', '地鐵',
    '信息', '激光', '捕獲', '傳統中國', '繁體中國', '數據', '延時', '字節', '程序', '代碼',
]
# Note: '帳號' is valid in TW! Remove '帳號' so we don't false-positive valid TW usage.
MAINLAND_LEXICAL_LEAKS = [w for w in MAINLAND_LEXICAL_LEAKS if w != '帳號']

RE_CJK = re.compile(r"[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]")
RE_HAN = re.compile(r"[\u4e00-\u9fff]")
RE_THAI = re.compile(r"[\u0e00-\u0e7f]")
RE_TOKEN_WRAP = re.compile(r"(\s+|[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]|[^\s\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]+)")


def char_width_px(ch: str, font_px: float) -> float:
    if ch in (" ", "\t"):
        return font_px * 0.30
    if RE_CJK.match(ch):
        return font_px * 1.0
    if re.match(r"[A-Z0-9WM]", ch):
        return font_px * 0.62
    return font_px * 0.52


def measure_wrapped_lines(text: str, font_px: float, box_width_px: float) -> int:
    """Exact port of eval/bench/runners/web-subtitle.js:measureWrappedLines."""
    s = str(text or "")
    if not s:
        return 1
    inner_w = max(font_px * 2.0, float(box_width_px or 600) - 20.0)
    total_lines = 0
    for para in s.split("\n"):
        if not para:
            total_lines += 1
            continue
        tokens = RE_TOKEN_WRAP.findall(para) or [para]
        lines = 1
        cur_w = 0.0
        for tok in tokens:
            tok_w = sum(char_width_px(ch, font_px) for ch in tok)
            if cur_w > 0 and cur_w + tok_w > inner_w:
                lines += 1
                cur_w = 0.0 if tok.isspace() else tok_w
            else:
                cur_w += tok_w
            while cur_w > inner_w:
                lines += 1
                cur_w -= inner_w
        total_lines += lines
    return max(1, total_lines)


def eval_zh_th(item: dict, hypothesis: str) -> dict[str, Any]:
    h = str(hypothesis or "").strip()
    tgt = item["targetLang"]
    thai_cnt = len(RE_THAI.findall(h))
    han_cnt = len(RE_HAN.findall(h))
    if tgt == "th":
        script_ok = thai_cnt >= 6 and han_cnt == 0
    else:
        script_ok = han_cnt >= 4 and thai_cnt == 0
    return {
        "scriptOk": script_ok,
        "thaiChars": thai_cnt,
        "hanChars": han_cnt,
        "nonEmpty": bool(h),
    }


def eval_en_zhtw(item: dict, hypothesis: str) -> dict[str, Any]:
    h = str(hypothesis or "").strip()
    simp_hits = sorted({ch for ch in h if ch in SIMPLIFIED_ONLY_CHARS})
    lex_hits = [w for w in MAINLAND_LEXICAL_LEAKS if w in h]
    han_cnt = len(RE_HAN.findall(h))
    # Reject untranslated English echo
    is_translated = han_cnt >= 4
    script_pure = is_translated and len(simp_hits) == 0
    lex_pure = is_translated and len(lex_hits) == 0
    return {
        "isTranslated": is_translated,
        "scriptPure": script_pure,
        "lexPure": lex_pure,
        "twStrictPass": script_pure and lex_pure,
        "simplifiedLeaks": simp_hits,
        "mainlandLexLeaks": lex_hits,
    }


def eval_ux09_subtitle(item: dict, hypothesis: str) -> dict[str, Any]:
    h = str(hypothesis or "").strip()
    # UX-09 overlay width cap: 82% of player width
    # Desktop wide: 860 * 0.82 = 705.2 px @ 22px; Mobile narrow: 393 * 0.82 = 322.26 px @ 16px
    desk_lines = measure_wrapped_lines(h, 22.0, 860.0 * 0.82)
    mob_lines = measure_wrapped_lines(h, 16.0, 393.0 * 0.82)
    src_words = max(1, len(item["authoritativeSource"].split()))
    zh_chars = len(RE_HAN.findall(h))
    return {
        "nonEmpty": bool(h),
        "desktopLines": desk_lines,
        "desktopOneLine": desk_lines == 1,
        "mobileLines": mob_lines,
        "mobileOneLine": mob_lines == 1,
        "zhChars": zh_chars,
        "charsPerSrcWord": round(zh_chars / src_words, 3),
    }


def eval_tech_code_entity(item: dict, hypothesis: str) -> dict[str, Any]:
    h = str(hypothesis or "").strip()
    meta = item.get("meta") or {}
    req_spans = meta.get("requiredSpans") or []
    missing_spans = [sp for sp in req_spans if sp not in h]
    res: dict[str, Any] = {
        "nonEmpty": bool(h),
        "requiredSpanCount": len(req_spans),
        "preservedSpanCount": len(req_spans) - len(missing_spans),
        "allSpansPreserved": len(missing_spans) == 0,
        "missingSpans": missing_spans,
    }
    if meta.get("williamITrap"):
        has_w3 = bool(re.search(r"\bWilliam\s+(?:III|the\s+Third|3)\b", h, re.I))
        has_w1 = bool(re.search(r"\bWilliam\s+(?:I|the\s+First|1)\b", h, re.I))
        res["williamITrapPass"] = has_w1 and not has_w3
    return res


def evaluate_item(item: dict, hypothesis: str) -> dict[str, Any]:
    sl = item["slice"]
    if sl == "zh_th":
        return eval_zh_th(item, hypothesis)
    if sl == "en_zhtw":
        return eval_en_zhtw(item, hypothesis)
    if sl == "ux09_subtitle":
        return eval_ux09_subtitle(item, hypothesis)
    if sl == "tech_code_entity":
        return eval_tech_code_entity(item, hypothesis)
    raise ValueError(f"Unknown slice: {sl}")
