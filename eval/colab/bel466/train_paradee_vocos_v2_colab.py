#!/usr/bin/env python3
"""BEL-471 Tier 1C: Paradee-zh-en Vocos-lite v2 Distillation & INT8 ONNX Export for Colab L4/A100.

Upgrades BEL-466 (`train_paradee_distill_colab.py`) to close all three honest caveats while preserving
100% commercial cleanliness (`Apache-2.0` / `CC-BY-4.0` / `CC0-1.0`), exact Swift `MTKokoroTextNormalizer`
+ `MTKokoroFrontEnd` byte alignment, exact 3-input `paradee_zh_en` ONNX contract (`input_ids`, `speed`,
`voice` -> `waveform` 24 kHz), and zero-SineGen low-RAM Vocos-lite architecture (<= 15 MiB INT8 ONNX,
< 80 MiB Darwin phys_footprint, > 100x RT):

  1. MIXED Code-Switching MER (`18.52% -> <= 14.8%`, matching Kokoro K0/K4b):
     - Doubles teacher-synthesized distillation corpus (`3,000 -> 5,800` utterances, ~11.5-12.5 h audio)
       including `1,850+` brand-free deterministic CC0 high-density ZH+EN code-switching, CamelCase,
       26-letter acronym, scientific unit/exponent, numeric/currency, and bilingual clause-switch prompts
       plus `250` EN numeric/acronym prompts.
     - Strictly disjoint from all 24 items in `eval/bench/datasets/model-tts-public-v1.json` via
       multi-level anti-leakage gate (exact, substring, 10-char shingle, 4-unit mixed shingle, and
       3-word English trigram exclusion).
     - Stage 1 adds length-bucketed mega-batches, stratified ZH/EN/MIXED validation tracking, gentle
       upper-mel emphasis (3.2-12 kHz consonants), and temporal delta-mel L1 (zero architecture bloat).

  2. Smooth High-Frequency Vocos Texture (`4-11 kHz`, zero NaN under FP32 loss):
     - Eliminates every complex `.abs()` gradient-at-zero NaN hazard via `sqrt(real^2 + imag^2 + 1e-7)`
       with ALL acoustic/spectral/GAN losses computed strictly in FP32 (`autocast(enabled=False)`).
     - Adds a 4th crisp transient STFT scale `(256, 64, 256)` + smooth raised-cosine `4-11 kHz`
       high-frequency emphasis (log-mag + HF spectral convergence).
     - Extends Stage 2 (`22,000` steps) with a dedicated Stage 2b fine-tune (`>72%`, ~6,160 steps)
       using precomputed Stage-1 predicted mels (zero inner-loop GPU->CPU sync), adversarial weight
       taper (`1.0 -> 0.5`), boosted MR-STFT/HF weights, and smooth cosine LR decay.

  3. Loudness Calibration (`-28.96 dBFS -> -25.7 dBFS` matching Kokoro K0, 0 clipped samples):
     - Stage 0 removes DC bias and linearly normalizes teacher target waveforms to `-25.5 dBFS`
       with a `0.92` peak ceiling BEFORE extracting `(mel, f0, energy)`.
     - Stage 2 includes explicit FP32 clip-level + 100ms frame-level log-RMS loudness loss.
     - Stage 3 calibrates per-voice `voice_gain` on held-out `val_items` (never touching M4 eval!)
       and bakes `voice_gain` + C1-smooth peak-safety limiter (`knee=0.85`, `ceiling=0.95`) directly
       into `ParadeeUnifiedONNX` (`0` clipped samples mathematically guaranteed).

  4. Out-of-the-Box Colab L4 Python 3.13 Support (~60-75 min wall-clock on NVIDIA L4):
     - Built-in Python 3.13 Kokoro shim (`pip install --no-deps kokoro>=0.9.4` + `from .model import
       KModel` bypassing `misaki`/`KPipeline`).
     - TF32 enabled on L4, int16 slice-before-float, cached STFT buffers, detached D feature-map reuse,
       and atomic `ResumableRun` checkpointing.
"""

from __future__ import annotations

import argparse
import dataclasses
import importlib
import importlib.util
import inspect
import json
import math
import pathlib
import random
import re
import subprocess
import sys
import time
import types
import wave
from typing import Any

# Allow importing shared Colab helpers when run from repo root, script dir, or unpacked bundle
_THIS_DIR = pathlib.Path(__file__).resolve().parent
_COLAB_DIR = _THIS_DIR.parent
for _p in (str(_THIS_DIR), str(_COLAB_DIR)):
    if _p not in sys.path:
        sys.path.insert(0, _p)

from check_license import audit_manifest  # noqa: E402
from train_checkpoint_template import ResumableRun, seed_everything  # noqa: E402


def _resolve_manifest_path(override: pathlib.Path | None = None) -> pathlib.Path:
    cands: list[pathlib.Path] = []
    if override is not None:
        cands.append(override)
    cands.extend(
        [
            _COLAB_DIR / "manifests" / "bel471-vocos-lite-v2-train.json",
            _THIS_DIR / "manifests" / "bel471-vocos-lite-v2-train.json",
            _THIS_DIR / "bel471-vocos-lite-v2-train.json",
        ]
    )
    for cand in cands:
        if cand.exists():
            return cand
    return _COLAB_DIR / "manifests" / "bel471-vocos-lite-v2-train.json"


def _resolve_bench_json_path(override: pathlib.Path | None = None) -> pathlib.Path | None:
    cands: list[pathlib.Path] = []
    if override is not None:
        cands.append(override)
    cands.extend(
        [
            _COLAB_DIR.parent / "bench" / "datasets" / "model-tts-public-v1.json",
            _THIS_DIR / "model-tts-public-v1.json",
            _THIS_DIR / "assets" / "model-tts-public-v1.json",
            _COLAB_DIR / "model-tts-public-v1.json",
        ]
    )
    for c in cands:
        if c.exists():
            return c
    return None


def _resolve_kokoro_assets_dir(override: pathlib.Path | None = None) -> pathlib.Path | None:
    cands: list[pathlib.Path] = []
    if override is not None:
        cands.append(override)
    cands.extend(
        [
            _THIS_DIR / "assets",
            _THIS_DIR,
            _COLAB_DIR / "assets",
            _COLAB_DIR.parent.parent / ".local" / "bel414-tts-work" / "kokoro" / "extracted",
        ]
    )
    for c in cands:
        if (c / "tokens.txt").exists() and (c / "lexicon-us-en.txt").exists() and (c / "lexicon-zh.txt").exists():
            return c
    return None


MANIFEST_PATH = _resolve_manifest_path()


# ---------------------------------------------------------------------------
# 1. Exact Python Replica of Swift `MTKokoroTextNormalizer` & `MTKokoroFrontEnd`
#    (100% byte-aligned with `app/native/ort-tts.swift` lines 496-1097)
# ---------------------------------------------------------------------------

class MTKokoroTextNormalizer:
    _ZH_DIGITS = {
        "0": "零", "1": "一", "2": "二", "3": "三", "4": "四",
        "5": "五", "6": "六", "7": "七", "8": "八", "9": "九",
    }
    _SUPER_MAP = {
        "⁰": "0", "¹": "1", "²": "2", "³": "3", "⁴": "4",
        "⁵": "5", "⁶": "6", "⁷": "7", "⁸": "8", "⁹": "9",
        "⁺": "+", "⁻": "-",
    }
    _EN_ONES = [
        "zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine",
        "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen",
    ]
    _EN_TENS = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"]
    _ROMAN_VALUES = {
        "II": 2, "III": 3, "IV": 4, "VI": 6, "VII": 7, "VIII": 8, "IX": 9, "XI": 11, "XII": 12,
    }
    _KEEP_UPPER_WORDS = {"OK", "APP", "RAM", "SIM", "PIN", "ROM", "MAC", "IOS", "IPAD", "AI"}

    @staticmethod
    def has_cjk(text: str) -> bool:
        for ch in text:
            v = ord(ch)
            if (0x4E00 <= v <= 0x9FFF) or (0x3400 <= v <= 0x4DBF):
                return True
        return False

    @classmethod
    def zh_digits_string(cls, s: str) -> str:
        return "".join(cls._ZH_DIGITS[c] for c in s if c in cls._ZH_DIGITS)

    @classmethod
    def int_to_zh(cls, value: int) -> str:
        if value == 0:
            return "零"
        if value < 0:
            return "负" + cls.int_to_zh(-value)
        if value >= 100_000_000:
            yi, rem = divmod(value, 100_000_000)
            if rem == 0:
                return cls.int_to_zh(yi) + "亿"
            return cls.int_to_zh(yi) + "亿" + ("零" if rem < 10_000_000 else "") + cls.int_to_zh(rem)
        if value >= 10_000:
            wan, rem = divmod(value, 10_000)
            if rem == 0:
                return cls.int_to_zh(wan) + "万"
            return cls.int_to_zh(wan) + "万" + ("零" if rem < 1_000 else "") + cls.int_to_zh(rem)
        units = ["", "十", "百", "千"]
        digits = [value % 10, (value // 10) % 10, (value // 100) % 10, (value // 1000) % 10]
        out = ""
        need_zero = False
        for i in range(3, -1, -1):
            d = digits[i]
            if d == 0:
                if out:
                    need_zero = True
            else:
                if need_zero:
                    out += "零"
                    need_zero = False
                if i == 1 and d == 1 and not out:
                    out += "十"
                else:
                    out += cls._ZH_DIGITS.get(str(d), "") + units[i]
        return out

    @classmethod
    def decimal_to_zh(cls, raw: str) -> str:
        neg = raw.startswith("-")
        body = raw[1:] if neg else raw
        prefix = "负" if neg else ""
        if "." in body:
            ip, dp = body.split(".", 1)
            int_val = int(ip) if ip.isdigit() else 0
            return prefix + cls.int_to_zh(int_val) + "点" + cls.zh_digits_string(dp)
        if len(body) >= 6 and body.startswith("0"):
            return prefix + cls.zh_digits_string(body)
        try:
            return prefix + cls.int_to_zh(int(body))
        except ValueError:
            return raw

    @classmethod
    def int_to_en(cls, value: int) -> str:
        if value < 0:
            return "minus " + cls.int_to_en(-value)
        if value < 20:
            return cls._EN_ONES[value]
        if value < 100:
            t, r = divmod(value, 10)
            return cls._EN_TENS[t] if r == 0 else f"{cls._EN_TENS[t]} {cls._EN_ONES[r]}"
        if value < 1_000:
            h, r = divmod(value, 100)
            return f"{cls._EN_ONES[h]} hundred" if r == 0 else f"{cls._EN_ONES[h]} hundred {cls.int_to_en(r)}"
        if value < 1_000_000:
            k, r = divmod(value, 1_000)
            return f"{cls.int_to_en(k)} thousand" if r == 0 else f"{cls.int_to_en(k)} thousand {cls.int_to_en(r)}"
        if value < 1_000_000_000:
            m, r = divmod(value, 1_000_000)
            return f"{cls.int_to_en(m)} million" if r == 0 else f"{cls.int_to_en(m)} million {cls.int_to_en(r)}"
        return " ".join(cls._EN_ONES[int(c)] for c in str(value) if c.isdigit())

    @classmethod
    def year_to_en(cls, year: int) -> str:
        if 2000 <= year <= 2009:
            return "two thousand" + ("" if year == 2000 else " " + cls._EN_ONES[year - 2000])
        if 2010 <= year <= 2099:
            return "twenty " + cls.int_to_en(year - 2000)
        if 1100 <= year <= 1999:
            hi, lo = divmod(year, 100)
            if lo == 0:
                return cls.int_to_en(hi) + " hundred"
            if lo < 10:
                return cls.int_to_en(hi) + " oh " + cls._EN_ONES[lo]
            return cls.int_to_en(hi) + " " + cls.int_to_en(lo)
        return cls.int_to_en(year)

    @classmethod
    def decimal_to_en(cls, raw: str) -> str:
        neg = raw.startswith("-")
        body = raw[1:] if neg else raw
        prefix = "minus " if neg else ""
        if "." in body:
            ip, dp = body.split(".", 1)
            int_val = int(ip) if ip.isdigit() else 0
            dec_str = " ".join(cls._EN_ONES[int(c)] for c in dp if c.isdigit())
            return f"{prefix}{cls.int_to_en(int_val)} point {dec_str}"
        try:
            return prefix + cls.int_to_en(int(body))
        except ValueError:
            return raw

    @classmethod
    def normalize(cls, text: str, is_chinese: bool) -> str:
        s = text

        # 1. Superscript powers: 10⁻⁶ -> 十的负六次方 / ten to the power of minus six
        def _sub_sup(m: re.Match[str]) -> str:
            base = int(m.group(1))
            sup_ascii = "".join(cls._SUPER_MAP[c] for c in m.group(2) if c in cls._SUPER_MAP)
            exp = int(sup_ascii) if sup_ascii.lstrip("+-").isdigit() else 0
            if is_chinese:
                return f"{cls.int_to_zh(base)}的{cls.int_to_zh(exp)}次方"
            return f"{cls.int_to_en(base)} to the power of {cls.int_to_en(exp)}"

        s = re.sub(r"(\d+)([⁺⁻]?[⁰¹²³⁴⁵⁶⁷⁸⁹]+)", _sub_sup, s)

        # 2. Currencies: $, ¥, €
        def _sub_usd(m: re.Match[str]) -> str:
            num = m.group(1).replace(",", "")
            if is_chinese:
                return cls.decimal_to_zh(num) + "美元"
            if "." in num:
                ip, cp = num.split(".", 1)
                d_val = int(ip) if ip else 0
                c_val = int(cp + "0" if len(cp) == 1 else cp)
                d_word = "dollar" if d_val == 1 else "dollars"
                if c_val == 0:
                    return f"{cls.int_to_en(d_val)} {d_word}"
                c_word = "cent" if c_val == 1 else "cents"
                return f"{cls.int_to_en(d_val)} {d_word} and {cls.int_to_en(c_val)} {c_word}"
            d_val = int(num)
            return f"{cls.int_to_en(d_val)} {'dollar' if d_val == 1 else 'dollars'}"

        s = re.sub(r"\$\s*(\d{1,3}(?:,\d{3})*(?:\.\d{1,2})?|\d+(?:\.\d{1,2})?)", _sub_usd, s)
        s = re.sub(
            r"¥\s*(\d{1,3}(?:,\d{3})*(?:\.\d+)?|\d+(?:\.\d+)?)",
            lambda m: (cls.decimal_to_zh(m.group(1).replace(",", "")) + "元")
            if is_chinese
            else (cls.decimal_to_en(m.group(1).replace(",", "")) + " yuan"),
            s,
        )
        s = re.sub(
            r"€\s*(\d{1,3}(?:,\d{3})*(?:\.\d+)?|\d+(?:\.\d+)?)",
            lambda m: (cls.decimal_to_zh(m.group(1).replace(",", "")) + "欧元")
            if is_chinese
            else (cls.decimal_to_en(m.group(1).replace(",", "")) + " euros"),
            s,
        )

        # 3. Percentages
        s = re.sub(
            r"(-?\d{1,3}(?:,\d{3})*(?:\.\d+)?|-?\d+(?:\.\d+)?)\s*%",
            lambda m: ("百分之" + cls.decimal_to_zh(m.group(1).replace(",", "")))
            if is_chinese
            else (cls.decimal_to_en(m.group(1).replace(",", "")) + " percent"),
            s,
        )

        # 4. Chinese years
        s = re.sub(r"(\d{4})\s*年", lambda m: cls.zh_digits_string(m.group(1)) + "年", s)

        # 5. Roman numerals after capitalized word
        def _sub_roman(m: re.Match[str]) -> str:
            v = cls._ROMAN_VALUES.get(m.group(2))
            if v is None:
                return m.group(0)
            return f"{m.group(1)} {cls.int_to_zh(v) if is_chinese else cls.int_to_en(v)}"

        s = re.sub(r"\b([A-Z][a-z]+)\s+(II|III|IV|VI|VII|VIII|IX|XI|XII)\b", _sub_roman, s)

        # 6. HTTP status codes
        def _sub_http(m: re.Match[str]) -> str:
            code = m.group(1)
            if is_chinese:
                return "H T T P " + cls.zh_digits_string(code)
            spoken = " ".join("oh" if c == "0" else cls._EN_ONES[int(c)] for c in code)
            return "H T T P " + spoken

        s = re.sub(r"\bHTTP\s+(\d{3})\b", _sub_http, s)
        if is_chinese and "H T T P" in s:
            s = re.sub(r"(?<=和\s)(\d{3})\b", lambda m: cls.zh_digits_string(m.group(1)), s)

        # 7. Version tags: v3 / v1.2
        s = re.sub(
            r"\bv(\d+(?:\.\d+)?)\b",
            lambda m: "V " + (cls.decimal_to_zh(m.group(1)) if is_chinese else cls.decimal_to_en(m.group(1))),
            s,
        )

        # 8. Hyphenated uppercase acronyms: UTF-8 -> U T F 8
        s = re.sub(
            r"\b([A-Z]{2,5})-([A-Z0-9]{1,3})\b",
            lambda m: f"{' '.join(m.group(1))} {' '.join(m.group(2))}",
            s,
        )

        # 9. CamelCase splitting
        s = re.sub(r"([a-z])([A-Z])", r"\1 \2", s)
        s = re.sub(r"([A-Z]+)([A-Z][a-z])", r"\1 \2", s)

        # 10. Short uppercase acronyms (2..5 letters)
        s = re.sub(
            r"\b([A-Z]{2,5})\b",
            lambda m: m.group(1) if m.group(1) in cls._KEEP_UPPER_WORDS else " ".join(m.group(1)),
            s,
        )

        # 11. English years & clock meridiem
        if not is_chinese:
            s = re.sub(
                r"\b(in|since|from|until|by|before|after)\s+(1[5-9]\d{2}|20\d{2})\b",
                lambda m: f"{m.group(1)} {cls.year_to_en(int(m.group(2)))}",
                s,
                flags=re.IGNORECASE,
            )
            s = re.sub(
                r"\b([aApP])\.([mM])\.",
                lambda m: f"{m.group(1).upper()} {m.group(2).upper()}",
                s,
            )

        # 12. Remaining numbers
        s = re.sub(
            r"-?\d{1,3}(?:,\d{3})+(?:\.\d+)?",
            lambda m: cls.decimal_to_zh(m.group(0).replace(",", ""))
            if is_chinese
            else cls.decimal_to_en(m.group(0).replace(",", "")),
            s,
        )
        s = re.sub(
            r"-?\d+(?:\.\d+)?",
            lambda m: cls.decimal_to_zh(m.group(0)) if is_chinese else cls.decimal_to_en(m.group(0)),
            s,
        )

        # 13. Hyphenated English words -> space
        s = re.sub(r"(?<=[A-Za-z])-(?=[A-Za-z])", " ", s)
        return s


class MTKokoroFrontEnd:
    """Exact Python replica of Swift `MTKokoroFrontEnd` (zero phoneme-ID drift vs production iOS/macOS)."""

    _LETTER_PRON: dict[str, list[str]] = {
        "a": ["A"], "b": ["b", "ˈ", "i"], "c": ["s", "ˈ", "i"], "d": ["d", "ˈ", "i"],
        "e": ["ˈ", "i"], "f": ["ˈ", "ɛ", "f"], "g": ["ʤ", "ˈ", "i"], "h": ["ˈ", "A", "ʧ"],
        "i": ["ˈ", "I"], "j": ["ʤ", "ˈ", "A"], "k": ["k", "ˈ", "A"], "l": ["ˈ", "ɛ", "l"],
        "m": ["ˈ", "ɛ", "m"], "n": ["ˈ", "ɛ", "n"], "o": ["ˈ", "O"], "p": ["p", "ˈ", "i"],
        "q": ["k", "j", "ˈ", "u"], "r": ["ˈ", "ɑ", "ɹ"], "s": ["ˈ", "ɛ", "s"], "t": ["t", "ˈ", "i"],
        "u": ["j", "ˈ", "u"], "v": ["v", "ˈ", "i"], "w": ["d", "ˈ", "ʌ", "b", "ᵊ", "l", "j", "u"],
        "x": ["ˈ", "ɛ", "k", "s"], "y": ["w", "ˈ", "I"], "z": ["z", "ˈ", "i"],
    }

    def __init__(self, assets_dir: pathlib.Path):
        tok_path = assets_dir / "tokens.txt"
        en_path = assets_dir / "lexicon-us-en.txt"
        zh_path = assets_dir / "lexicon-zh.txt"
        for p in (tok_path, en_path, zh_path):
            if not p.exists():
                raise FileNotFoundError(f"Missing Kokoro frontend asset: {p}")

        self.tokens: dict[str, int] = {}
        for line in tok_path.read_text(encoding="utf-8").splitlines():
            if not line:
                continue
            if line.startswith("  "):
                self.tokens[" "] = int(line[2:].strip())
            else:
                parts = line.split(" ", 1)
                if len(parts) == 2:
                    self.tokens[parts[0]] = int(parts[1].strip())

        self.en_lex: dict[str, list[str]] = {}
        for line in en_path.read_text(encoding="utf-8").splitlines():
            parts = line.split()
            if len(parts) >= 2:
                self.en_lex[parts[0].lower()] = parts[1:]

        self.zh_lex: dict[str, list[str]] = {}
        max_zh = 1
        for line in zh_path.read_text(encoding="utf-8").splitlines():
            parts = line.split()
            if len(parts) >= 2:
                k = parts[0]
                self.zh_lex[k] = parts[1:]
                if len(k) > max_zh:
                    max_zh = len(k)
        self.max_zh_len = min(max_zh, 12)
        self.space_id = self.tokens.get(" ", 16)

    @staticmethod
    def _append_s(base: list[str]) -> list[str]:
        last = base[-1] if base else ""
        if last in ("s", "z", "ʃ", "ʒ", "ʧ", "ʤ"):
            return base + ["ᵻ", "z"]
        if last in ("p", "t", "k", "f", "θ"):
            return base + ["s"]
        return base + ["z"]

    @staticmethod
    def _append_ed(base: list[str]) -> list[str]:
        last = base[-1] if base else ""
        if last in ("t", "d"):
            return base + ["ᵻ", "d"]
        if last in ("p", "k", "f", "s", "ʃ", "ʧ", "θ"):
            return base + ["t"]
        return base + ["d"]

    def _lookup_english_word(self, raw: str) -> tuple[list[str], bool]:
        lower = raw.lower()
        if raw == "a":
            return ["ə"], False
        if len(raw) == 1 and lower in self._LETTER_PRON:
            return self._LETTER_PRON[lower], False
        hit = self.en_lex.get(lower)
        if hit is not None:
            return hit, False

        if lower.endswith("'s") or lower.endswith("’s"):
            stem = lower[:-2]
            if stem in self.en_lex:
                return self._append_s(self.en_lex[stem]), False

        if len(lower) > 4 and lower.endswith("ies"):
            stem = lower[:-3] + "y"
            if stem in self.en_lex:
                return self.en_lex[stem] + ["z"], False
        if len(lower) > 3 and lower.endswith("es"):
            for cut in (1, 2):
                stem = lower[:-cut]
                if stem in self.en_lex:
                    return self._append_s(self.en_lex[stem]), False
        if len(lower) > 2 and lower.endswith("s"):
            stem = lower[:-1]
            if stem in self.en_lex:
                return self._append_s(self.en_lex[stem]), False
        if len(lower) > 4 and lower.endswith("ied"):
            stem = lower[:-3] + "y"
            if stem in self.en_lex:
                return self.en_lex[stem] + ["d"], False
        if len(lower) > 3 and lower.endswith("ed"):
            for cut in (1, 2):
                stem = lower[:-cut]
                if stem in self.en_lex:
                    return self._append_ed(self.en_lex[stem]), False
            stem2 = lower[:-2]
            if len(stem2) >= 3 and stem2[-1] == stem2[-2] and stem2[:-1] in self.en_lex:
                return self._append_ed(self.en_lex[stem2[:-1]]), False
        if len(lower) > 4 and lower.endswith("ing"):
            stem = lower[:-3]
            if stem in self.en_lex:
                return self.en_lex[stem] + ["ɪ", "ŋ"], False
            if (stem + "e") in self.en_lex:
                return self.en_lex[stem + "e"] + ["ɪ", "ŋ"], False
            if len(stem) >= 3 and stem[-1] == stem[-2] and stem[:-1] in self.en_lex:
                return self.en_lex[stem[:-1]] + ["ɪ", "ŋ"], False
        if len(lower) > 4 and lower.endswith("ly"):
            stem = lower[:-2]
            if stem in self.en_lex:
                return self.en_lex[stem] + ["l", "i"], False

        if len(lower) >= 5:
            for split in range(len(lower) - 2, 1, -1):
                l_hit = self.en_lex.get(lower[:split])
                r_hit = self.en_lex.get(lower[split:])
                if l_hit is not None and r_hit is not None:
                    return l_hit + r_hit, False

        if lower == "ffmpeg":
            mpeg = self.en_lex.get("mpeg", ["ˈ", "ɛ", "m", "p", "ɛ", "ɡ"])
            return ["ˈ", "ɛ", "f", "ˈ", "ɛ", "f"] + mpeg, False

        spelled: list[str] = []
        for ch in lower:
            lp = self._LETTER_PRON.get(ch)
            if lp is not None:
                if spelled:
                    spelled.append(" ")
                spelled.extend(lp)
        return spelled, len(lower) > 4

    @staticmethod
    def _is_cjk(ch: str) -> bool:
        v = ord(ch)
        return (0x4E00 <= v <= 0x9FFF) or (0x3400 <= v <= 0x4DBF)

    @staticmethod
    def _is_ascii_letter_or_apos(ch: str) -> bool:
        v = ord(ch)
        return (0x41 <= v <= 0x5A) or (0x61 <= v <= 0x7A) or ch in ("'", "’")

    def _map_syms(self, syms: list[str]) -> list[int]:
        out: list[int] = []
        for sym in syms:
            tid = self.tokens.get(sym)
            if tid is not None:
                out.append(tid)
            else:
                for ch in sym:
                    cid = self.tokens.get(ch)
                    if cid is not None:
                        out.append(cid)
        return out

    def phonemize(self, text: str, lang: str = "", max_tokens: int = 450) -> dict[str, Any]:
        is_zh = (lang == "zh") or MTKokoroTextNormalizer.has_cjk(text)
        voice_id = 1 if is_zh else 0  # Student voice: 0=af_maple (en), 1=zf_001 (zh/mixed)
        kokoro_sid = 3 if is_zh else 0  # Teacher voices.bin slot: 0=af_maple, 3=zf_001
        norm = MTKokoroTextNormalizer.normalize(text, is_chinese=is_zh)
        n = len(norm)

        pieces: list[tuple[list[int], bool, bool]] = []
        i = 0
        oov_latin = 0
        total_latin = 0

        punct_map: dict[str, tuple[str, bool, bool]] = {
            "。": (".", True, False), ".": (".", True, False),
            "！": ("!", True, False), "!": ("!", True, False),
            "？": ("?", True, False), "?": ("?", True, False),
            "，": (",", False, True), "、": (",", False, True), ",": (",", False, True),
            "；": (";", False, True), ";": (";", False, True),
            "：": (":", False, True), ":": (":", False, True),
            "—": ("—", False, True),
            "…": ("…", True, False),
        }

        while i < n:
            ch = norm[i]
            if self._is_cjk(ch):
                j = i
                while j < n and self._is_cjk(norm[j]):
                    j += 1
                p = i
                while p < j:
                    matched_len = 0
                    matched_syms: list[str] | None = None
                    lim = min(self.max_zh_len, j - p)
                    for l in range(lim, 0, -1):
                        sub = norm[p : p + l]
                        if sub in self.zh_lex:
                            matched_len = l
                            matched_syms = self.zh_lex[sub]
                            break
                    if matched_syms is not None:
                        ids = self._map_syms(matched_syms)
                        if ids:
                            pieces.append((ids, False, False))
                        p += matched_len
                    else:
                        p += 1
                i = j
            elif self._is_ascii_letter_or_apos(ch) and ch not in ("'", "’"):
                j = i
                while j < n and self._is_ascii_letter_or_apos(norm[j]):
                    j += 1
                word = norm[i:j].rstrip("'’")
                if word:
                    total_latin += 1
                    syms, is_oov = self._lookup_english_word(word)
                    if is_oov:
                        oov_latin += 1
                    ids = self._map_syms(syms)
                    if ids:
                        pieces.append((ids, False, False))
                i = j
            else:
                pm = punct_map.get(ch)
                if pm is not None:
                    mp, sent_end, clause_end = pm
                    pid = self.tokens.get(mp)
                    if pid is not None:
                        pieces.append(([pid], sent_end, clause_end))
                i += 1

        chunks: list[list[int]] = []
        cur: list[int] = []
        last_break_idx: int | None = None

        def flush_cur() -> None:
            nonlocal cur, last_break_idx
            if cur:
                chunks.append([0] + cur + [0])
                cur = []
                last_break_idx = None

        for ids, sent_end, clause_end in pieces:
            is_punct = sent_end or clause_end
            add_space = bool(cur) and not is_punct
            needed = (1 if add_space else 0) + len(ids)
            if cur and len(cur) + needed > max_tokens:
                if last_break_idx is not None and last_break_idx >= 40:
                    head = cur[:last_break_idx]
                    tail = cur[last_break_idx:]
                    while tail and tail[0] == self.space_id:
                        tail = tail[1:]
                    chunks.append([0] + head + [0])
                    cur = tail
                    last_break_idx = None
                else:
                    flush_cur()
            if cur and not is_punct:
                cur.append(self.space_id)
            cur.extend(ids)
            if (sent_end or clause_end) and len(cur) >= 40:
                last_break_idx = len(cur)
        flush_cur()

        return {
            "chunks": chunks,
            "voice_id": voice_id,
            "kokoro_sid": kokoro_sid,
            "is_zh": is_zh,
            "oov_latin": oov_latin,
            "total_latin": total_latin,
        }


# ---------------------------------------------------------------------------
# 2. Recipe Specification (Exact BEL-466 Zero-SineGen Paradee-Vocos-Lite Architecture)
# ---------------------------------------------------------------------------

@dataclasses.dataclass(frozen=True)
class LangRecipe:
    lang: str
    teacher_repo: str
    teacher_license: str
    voices: tuple[str, ...]
    vocab_size: int
    n_mels: int
    d_model: int
    enc_layers: int
    pre_conv_layers: int
    frame_conv_layers: int
    dec_dim: int
    dec_layers: int
    dec_mult: int
    n_fft: int
    hop_length: int
    sample_rate: int
    est_l4_min: float
    notes: str


RECIPE_ZH_EN_V2 = LangRecipe(
    lang="zh_en",
    teacher_repo="hexgrad/Kokoro-82M-v1.1-zh",
    teacher_license="Apache-2.0",
    voices=("af_maple", "zf_001"),
    vocab_size=178,  # Exact match to MTKokoroFrontEnd tokens.txt
    n_mels=80,
    d_model=256,
    enc_layers=4,
    pre_conv_layers=2,
    frame_conv_layers=4,
    dec_dim=368,
    dec_layers=8,
    dec_mult=3,
    n_fft=1024,
    hop_length=300,  # 24 kHz / 300 = 80 Hz acoustic frame rate
    sample_rate=24000,
    est_l4_min=68.0,
    notes="BEL-471 v2: ~11.71M params, <=15 MiB INT8 ONNX, <80 MiB Peak RAM, >100x RT, -25.7 dBFS calibrated",
)


# ---------------------------------------------------------------------------
# 3. Strict Multi-Level Anti-Leakage Gate (Exact + Substring + Shingles)
# ---------------------------------------------------------------------------

def _norm_for_leak_check(text: str) -> str:
    return re.sub(r"[\s\W_]+", "", text.lower(), flags=re.UNICODE)


def _tokenize_mixed_units(text: str) -> list[str]:
    return [m.group(0) for m in re.finditer(r"[\u4e00-\u9fff\u3400-\u4dbf]|[a-z0-9]+", text.lower())]


def _char_shingles(norm: str, k: int = 10) -> set[str]:
    if len(norm) < k:
        return {norm} if norm else set()
    return {norm[i : i + k] for i in range(len(norm) - k + 1)}


def _unit_shingles(units: list[str], k: int = 4) -> set[tuple[str, ...]]:
    if len(units) < k:
        return set()
    return {tuple(units[i : i + k]) for i in range(len(units) - k + 1)}


def _en_word_trigrams(text: str) -> set[tuple[str, ...]]:
    words = re.findall(r"[a-z]+", text.lower())
    if len(words) < 3:
        return set()
    return {tuple(words[i : i + 3]) for i in range(len(words) - 2)}


@dataclasses.dataclass
class BlockedBenchmarkIndex:
    n_items: int
    exact: set[str]
    substrings: list[str]
    char_shingles_10: set[str]
    unit_shingles_4: set[tuple[str, ...]]
    en_trigrams: set[tuple[str, ...]]


def load_blocked_benchmark_index(bench_json: pathlib.Path | None) -> BlockedBenchmarkIndex:
    """Build exact + substring + 10-char / 4-unit / 3-word shingle exclusion index from `model-tts-public-v1.json`."""
    exact: set[str] = set()
    substrings: list[str] = []
    char_shingles_10: set[str] = set()
    unit_shingles_4: set[tuple[str, ...]] = set()
    en_trigrams: set[tuple[str, ...]] = set()
    n_items = 0

    if bench_json is None or not bench_json.exists():
        return BlockedBenchmarkIndex(0, exact, substrings, char_shingles_10, unit_shingles_4, en_trigrams)

    data = json.loads(bench_json.read_text(encoding="utf-8"))
    for item in data.get("items", []):
        txt = str(item.get("text", "")).strip()
        if not txt:
            continue
        n_items += 1
        norm = _norm_for_leak_check(txt)
        if norm:
            exact.add(norm)
            if len(norm) >= 12:
                substrings.append(norm)
            char_shingles_10.update(_char_shingles(norm, k=10))
        unit_shingles_4.update(_unit_shingles(_tokenize_mixed_units(txt), k=4))
        en_trigrams.update(_en_word_trigrams(txt))

    return BlockedBenchmarkIndex(
        n_items=n_items,
        exact=exact,
        substrings=substrings,
        char_shingles_10=char_shingles_10,
        unit_shingles_4=unit_shingles_4,
        en_trigrams=en_trigrams,
    )


def check_benchmark_leakage(text: str, blk: BlockedBenchmarkIndex) -> str | None:
    """Return leakage reason string if `text` collides with benchmark exact/substring/shingle index, else None."""
    norm = _norm_for_leak_check(text)
    if not norm:
        return "empty"
    if norm in blk.exact:
        return "exact"
    for sub in blk.substrings:
        if sub in norm or (len(norm) >= 14 and norm in sub):
            return "substring"
    if blk.char_shingles_10 and (_char_shingles(norm, k=10) & blk.char_shingles_10):
        return "char_shingle_10"
    if blk.unit_shingles_4 and (_unit_shingles(_tokenize_mixed_units(text), k=4) & blk.unit_shingles_4):
        return "unit_shingle_4"
    if blk.en_trigrams and (_en_word_trigrams(text) & blk.en_trigrams):
        return "en_trigram_3"
    return None


# ---------------------------------------------------------------------------
# 4. Brand-Free Deterministic CC0 High-Density ZH+EN Code-Switching & Numeric Corpus
#    (Strictly disjoint from `model-tts-public-v1.json`; covers all 26 letters,
#     CamelCase, lowercase tech terms, units, exponents, currencies, clause switches)
# ---------------------------------------------------------------------------

_CC0_CAMELCASE_TERMS: tuple[str, ...] = (
    "AudioBuffer", "StreamReader", "EventLoop", "MemoryPool", "CacheManager",
    "TaskQueue", "ThreadPool", "FileSystem", "SocketPair", "FrameBuffer",
    "PitchTracker", "SignalFilter", "SampleRate", "NoiseGate", "WaveHeader",
    "PacketLoss", "BitRate", "BufferSize", "CheckSum", "HashTable",
    "KeyStore", "IndexScan", "QueryPlan", "PageCache", "WriteAhead",
    "SnapShot", "RollBack", "WorkTree", "PullRequest", "MergeCheck",
    "ReleaseNote", "BuildScript", "LintRunner", "TestSuite", "BenchMark",
    "CodeReview", "ErrorBound", "RetryPolicy", "BackOff", "HealthCheck",
    "LoadBalancer", "ProxyNode", "EdgeWorker", "ColdStart", "WarmPool",
    "LiveStream", "RealTime", "LowLatency", "HighPass", "BandWidth",
    "GainControl", "PeakLimiter", "SoftClip", "DynamicRange", "PhaseVocoder",
    "DataFrame", "TokenStream", "FeatureMap", "BatchNorm", "LayerNorm",
    "WeightDecay", "StateDict", "CheckPoint", "GraphPass", "ShapeInfer",
    "MemArena", "ArenaShrink", "FlatBuffer", "MmapIndex", "BinarySearch",
    "PrefixTree", "RingBuffer", "LockFree", "AtomicFlag", "WaitGroup",
    "ChannelMux", "RateLimiter", "CircuitBreaker", "DeadLetter", "TimeSeries",
    "LogParser", "TraceSpan", "MetricGauge", "AlertRule", "CronJob",
    "SyncToken", "AuthHeader", "CertChain", "CipherSuite", "VoicePack",
    "ModelCard", "AudioTrack", "MediaClock", "RenderPass", "LayoutGrid",
)

_CC0_LOWER_TECH_WORDS: tuple[str, ...] = (
    "runtime", "pipeline", "fallback", "payload", "endpoint", "callback",
    "middleware", "threshold", "latency", "footprint", "overhead", "throughput",
    "bandwidth", "quantize", "calibrate", "normalize", "phoneme", "lexicon",
    "vocoder", "spectrogram", "waveform", "resampler", "downsample", "upsample",
    "crossfade", "loudness", "clipping", "sibilant", "harmonic", "transient",
    "filterbank", "windowing", "overlap", "streaming", "buffering", "chunking",
    "padding", "masking", "packing", "caching", "indexing", "sharding",
    "pruning", "merging", "branching", "staging", "rolling", "draining",
    "flushing", "purging", "evicting", "compacting", "archiving", "verifying",
    "auditing", "profiling", "debugging", "tracing", "logging", "alerting",
    "retrying", "resuming", "pausing", "stopping", "starting", "reloading",
    "switching", "routing", "binding", "mapping", "parsing", "rendering",
    "decoding", "encoding", "compressing", "extracting", "exporting", "importing",
    "uploading", "downloading", "syncing", "polling", "watching", "listening",
    "speaking", "reading", "writing", "seeking", "slicing", "clamping",
    "scaling", "shifting", "blending", "smoothing", "sharpening", "baseline",
    "benchmark", "budget", "ceiling", "margin", "redline", "contract",
    "manifest", "artifact", "metadata", "snapshot", "checkpoint", "watermark",
    "timestamp", "checksum", "watchdog", "deadlock", "backpressure", "framebuffer",
    "bitrate", "placeholder", "worktree", "hotfix", "rollback", "handbook",
    "runbook", "playbook", "changelog", "roadmap", "milestone", "sprint",
    "ticket", "patch", "commit", "branch", "release", "deploy",
    "monitor", "dashboard", "widget", "dialog", "button", "toggle",
    "slider", "banner", "tooltip", "sidebar", "footer", "header",
    "layout", "viewport", "breakpoint", "scrolling", "gesture", "offline",
    "background", "foreground", "sandbox", "container", "cluster", "replica",
    "gateway", "proxy", "router", "socket", "packet", "cookie",
    "session", "token", "refresh", "encrypt", "decrypt", "digest",
    "signature", "certificate", "matrix", "vector", "scalar", "kernel",
    "stride", "padding", "dropout", "softmax", "gradient", "optimize",
    "scheduler", "inference", "compile", "linker", "profiler", "debugger",
)

# Spelled-out acronyms (2-5 uppercase letters, covering ALL 26 ASCII letters A-Z cleanly)
_CC0_ACRONYMS: tuple[str, ...] = (
    "API", "SDK", "CLI", "GUI", "URL", "URI", "DNS", "TLS", "SSL", "SSH",
    "TCP", "UDP", "RTP", "MTU", "TTL", "CDN", "SQL", "ORM", "JWT", "XML",
    "CSV", "TSV", "PDF", "PNG", "SVG", "OGG", "PCM", "AAC", "DSP", "FFT",
    "VAD", "ASR", "TTS", "LID", "OCR", "NMT", "LLM", "NLP", "GPU", "NPU",
    "SSD", "USB", "HDMI", "NVME", "RAID", "UTF", "CRC", "HMAC", "AES", "RSA",
    "KMS", "HSM", "PKI", "OIDC", "CORS", "MIME", "WASM", "SIMD", "AVX", "NEON",
    "UUID", "YAML", "TOML", "JSON", "HTML", "CSS", "DOM", "GRPC", "MQTT", "SMTP",
    "IMAP", "CIDR", "BGP", "ASN", "ISO", "UTC", "GMT", "QPS", "TPS", "FPS",
    "RPM", "SLA", "SLO", "SNR", "THD", "WER", "CER", "MER", "MOS", "RTF",
    "LUFS", "DBFS", "SPL", "EQ", "AGC", "DRC", "AEC", "ANS", "DOA", "BPE",
    "CTC", "RNN", "CNN", "GRU", "LSTM", "MLP", "GLU", "GELU", "RELU", "MSE",
    "MAE", "SGD", "LORA", "QAT", "PTQ", "WOQ", "KV", "MQA", "GQA", "MHA",
    "FFN", "STFT", "MFCC", "LPC", "PESQ", "STOI", "UI", "UX", "QA", "CD",
    "MR", "VM", "VPN", "NAT", "VPC", "IPC", "RPC", "ABI", "ISA", "MCU",
    "PCB", "LED", "OLED", "PWM", "ADC", "DAC", "SPI", "UART", "BLE", "NFC",
    "GPS", "IMU", "CMOS", "DRAM", "SRAM", "ZFS", "NTFS", "RAW", "DAW", "CWD",
    "PWD", "SWR", "BWT", "WMT", "WMA", "WMV", "WBF", "WSD", "WFQ", "VQ",
    "JQ", "XQ", "ZQ", "YV", "WV", "QV", "JW", "XW", "ZW", "KW", "VW",
    "HW", "SW", "FW", "BW", "RW", "TW", "MW", "GW", "OK", "APP", "RAM",
    "ROM", "SIM", "PIN", "AI",
)

# Hyphenated uppercase codes matching MTKokoroTextNormalizer rule 8 ([A-Z]{2,5}-[A-Z0-9]{1,3})
_CC0_HYPHEN_CODES: tuple[str, ...] = (
    "UTF-8", "UTF-16", "TLS-13", "AES-128", "AES-256", "SHA-256", "SHA-512",
    "PCM-16", "PCM-24", "ARM-64", "PCI-E", "USB-C", "HDMI-2", "BCP-47",
    "MPEG-4", "AV-1", "RGB-A", "YUV-420", "FP-16", "INT-8", "BF-16",
    "API-V2", "HTTP-3", "DNS-SEC", "SSH-2", "FIPS-140", "SOC-2", "JWT-V2",
    "TCP-IP", "UDP-V6", "JSON-LD", "HTML-5", "CSS-3", "SQL-99", "RFC-911",
    "ISO-900", "WMA-9", "VQ-16", "KV-8", "QA-12", "MR-42", "UX-7",
)

_CC0_ROMAN_ENTITIES: tuple[str, ...] = (
    "Phase II", "Phase III", "Phase IV", "Tier II", "Tier III", "Tier IV",
    "Stage II", "Stage III", "Stage IV", "Level VI", "Level VII", "Level VIII",
    "Grade VI", "Grade VII", "Grade VIII", "Annex IX", "Part IX", "Chapter XI",
    "Section XII", "Model VI", "Edition II", "Revision III", "Protocol IV",
    "Series VII", "Profile VIII", "Module IX", "Branch XI", "Track XII",
)

_CC0_HTTP_CODES: tuple[str, ...] = (
    "200", "201", "204", "301", "302", "304", "400", "401", "403", "405",
    "408", "409", "413", "415", "422", "499", "500", "502", "504",
)

_CC0_VERSIONS: tuple[str, ...] = (
    "v0.8", "v0.9", "v1.0", "v1.2", "v1.5", "v1.8", "v2.0", "v2.1",
    "v2.4", "v2.7", "v3.1", "v3.5", "v4.2", "v4.8", "v5.0", "v5.3",
)

_CC0_EXPONENTS: tuple[str, ...] = (
    "10⁻³", "10⁻⁴", "10⁻⁵", "10⁻⁶", "10⁻⁷", "10⁻⁸", "10⁻⁹", "10⁻¹⁰",
    "10⁻¹¹", "10⁻¹⁴", "10⁻¹⁵", "10³", "10⁵", "10⁶", "10⁹", "2⁸", "2¹⁰", "2¹⁶",
)

_CC0_SCI_UNITS_ZH: tuple[tuple[str, str, str], ...] = (
    ("采样率", "24", "kHz"),
    ("采样率", "48", "kHz"),
    ("时钟主频", "3.2", "GHz"),
    ("音频带宽", "16", "MHz"),
    ("带宽上限", "128", "kbps"),
    ("音频码率", "64", "kbps"),
    ("平均响度", "-25.5", "dBFS"),
    ("信噪比增益", "14.2", "dB"),
    ("首包延迟", "42.5", "ms"),
    ("帧移步长", "12.5", "ms"),
    ("单帧抖动", "350", "微秒"),
    ("模型体积", "13.8", "MB"),
    ("内存预算", "76.5", "MB"),
    ("磁盘容量", "128", "GB"),
    ("芯片功耗", "650", "mW"),
    ("电池电压", "3.85", "V"),
    ("峰值电流", "480", "mA"),
    ("环境温度", "23.5", "摄氏度"),
    ("激光波长", "532", "nm"),
    ("刷新帧率", "60", "fps"),
)

_CC0_CURRENCIES: tuple[str, ...] = (
    "$8.50", "$12.75", "$16.40", "$24.90", "$39.00", "$54.25", "$89.50",
    "$148.00", "$320.50", "$1,250.00", "¥28", "¥49.50", "¥86.80", "¥168",
    "¥399.50", "¥850", "¥1,680", "¥4,290.50", "€14.50", "€27.90", "€64.00",
    "€135.50", "€490",
)

_CC0_PCTS: tuple[str, ...] = (
    "0.02%", "0.14%", "0.35%", "0.85%", "1.25%", "2.40%", "3.65%", "5.80%",
    "7.25%", "9.60%", "12.5%", "16.8%", "21.4%", "28.6%", "36.5%", "44.2%",
    "58.9%", "67.4%", "78.3%", "86.5%", "94.2%", "99.92%", "99.98%",
)

_CC0_YEARS_ZH: tuple[str, ...] = (
    "1789年", "1842年", "1896年", "1928年", "1954年", "1976年", "1988年",
    "1997年", "2003年", "2009年", "2014年", "2019年", "2022年", "2025年", "2027年",
)

_CC0_ZH_ACTIONS: tuple[str, ...] = (
    "请先排查一下", "麻烦重新配置", "我们需要升级并验证", "值班同学请核对",
    "发布前务必压测", "请帮我导出并归档", "先把本地分支同步到", "这次迭代重点优化",
    "请在控制台检查", "如果异常就立刻回滚", "测试团队正在复核", "先把生产配置切回",
    "请你用脚本扫描", "今晚窗口期要重构", "请顺手清理一下", "先在灰度节点观察",
)

_CC0_ZH_ASPECTS: tuple[str, ...] = (
    "的平均响应耗时", "的内存峰值曲线", "的离线缓存命中率", "的自动重试策略",
    "的并发吞吐表现", "的加密握手参数", "的采样率与帧对齐", "的异常降级路径",
    "的冷启动加载速度", "的端侧量化精度", "的磁盘读写开销", "的后台唤醒频率",
    "的音频动态范围", "的超时熔断阈值", "的队列背压控制", "的日志轮转周期",
)

_CC0_ZH_LEADINS: tuple[str, ...] = (
    "请把这份性能基线发给研发组，",
    "刚才监控告警触发了两次，",
    "新版离线语音包的校验已经通过，",
    "今天的迭代评审提前到三点开始，",
    "如果低电量模式下帧率掉得太快，",
    "我们刚刚完成了多语种词典压缩，",
    "这份接口变更记录还没合并到主干，",
    "现场演示前请再测试一次离线切换，",
    "这批音频样本的平均响度有点偏低，",
    "数据库迁移脚本已经在预发跑通了，",
    "客户反馈弱网环境下字幕同步略慢，",
    "我把最新的压测日志上传到了共享目录，",
    "请确认编译产物里没有任何硬编码地址，",
    "这一轮回归发现了两个边界并发问题，",
    "下午的架构复盘需要准备三页摘要，",
    "本地缓存清理完成后请重新采集一次读数，",
    "如果远程服务连续超时三次以上，",
    "我们打算在本周四前完成这轮音频精修，",
    "请核对一下两个版本的哈希值是否一致，",
    "新版声码器在高频齿音上的表现更平滑，",
)

_CC0_EN_CLAUSES_END: tuple[str, ...] = (
    "would you share a brief status update before noon?",
    "please verify the retry budget right away.",
    "let me know if any test case looks unstable.",
    "we should keep the progress indicator visible on screen.",
    "make sure every checksum matches the release manifest.",
    "can you double check the memory profile on cold start?",
    "please export the diagnostic report in plain text.",
    "we need a clean fallback whenever the network stalls.",
    "remember to flush all pending frames before closing.",
    "would you run the latency benchmark one more time?",
    "please trim the trailing silence from every sample.",
    "we can review the diff together after the standup.",
    "make sure peak amplitude stays safely below clipping.",
    "can you confirm the thread pool drains without leaks?",
    "please attach the waveform plot to the tracking issue.",
    "we should lock the input shape before running inference.",
    "would you compare both builds across narrow and wide layouts?",
    "please archive the baseline metrics before starting the next run.",
    "let me know when the background worker finishes syncing.",
    "make sure the voice selector switches cleanly between speakers.",
    "can you check whether the cache eviction threshold triggered?",
    "please keep the audio pipeline running at twenty four kilohertz.",
    "we should verify zero regressions across every language pack.",
    "would you prepare a concise summary for the release notes?",
    "please inspect the frequency spectrum above four kilohertz.",
    "let us keep the binary footprint strictly under fifteen megabytes.",
    "make sure the local storage migration preserves existing entries.",
    "can you confirm the timeout handler recovers within two seconds?",
    "please run the license audit before launching GPU training.",
    "we should validate both short queries and long paragraphs.",
)

_CC0_EN_LEADINS: tuple[str, ...] = (
    "Before we merge this feature branch，",
    "Whenever memory pressure climbs above eighty percent，",
    "After running the offline calibration pass，",
    "If the upstream gateway returns a transient error，",
    "During continuous playback on battery power，",
    "Once the binary lexicon is mapped into memory，",
    "Without changing the three input model signature，",
    "While holding peak output strictly below zero point nine five，",
    "Soon after the cold start session finishes loading，",
    "Before cutting the next release candidate，",
    "When switching rapidly between English and Mandarin phrases，",
    "Even under heavy background audio decoding，",
)

_CC0_ZH_TAILS: tuple[str, ...] = (
    "请先确认全部自动化门禁都已经变绿。",
    "系统会自动收缩内存池并释放闲置缓冲区。",
    "端侧推理延迟仍然稳定在五十毫秒以内。",
    "客户端会立即切回本地离线引擎继续朗读。",
    "所有长段落切块都能保持自然顺畅的语调。",
    "双音色的平均响度误差不会超过半个分贝。",
    "高频清辅音的清晰度有了肉眼可见的提升。",
    "连续运行五十轮之后内存占用也没有任何爬坡。",
    "请把完整的实测数据与校验摘要写进实验台账。",
    "用户依然可以随时点击暂停或切换目标语种。",
    "整个语音包在移动网络下几秒钟就能下载完毕。",
    "请务必核对所有开源许可清单并确保零合规隐患。",
)

_CC0_EVERYDAY_BILINGUAL: tuple[str, ...] = (
    "把今天的 agenda 和 slide 整理好，下午三点之前发到项目群里。",
    "帮我把这份 invoice 导出成 PDF，再把税率按 6% 核对一遍。",
    "下午的产品 demo 改到三楼玻璃会议室，记得提前接好 HDMI 线。",
    "这个 sprint 的 milestone 提前了两天，请大家尽快更新任务状态。",
    "请确认一下航班的 terminal 入口和 boarding 时间，别错过了登机口。",
    "把录音里的背景 noise 过滤干净后再 export 成十六位立体声文件。",
    "这份调研 report 的摘要写得很清楚，麻烦补充两组 benchmark 对比图。",
    "如果蓝牙耳机的 codec 切换失败，请把音频路由回退到默认 speaker。",
    "我在文档末尾加了一个 glossary 表格，方便新人快速查懂核心缩写。",
    "明早九点的 standup 会议控制在十五分钟以内，只同步阻塞和风险项。",
    "请帮我把这段 podcast 的字幕转成纯文本，并标出所有专有名词。",
    "新的 dark mode 配色对比度已经通过检查，开关按钮在弱光下也很清晰。",
    "这个版本的 changelog 写得非常克制，每一条改动都附了实测证据。",
    "请把用户反馈最多的三个 bug 按优先级排进下周的 backlog 清单。",
    "离线下载页面的 progress bar 卡在百分之九十九时，记得给重试按钮。",
    "我们在本地沙盒里把整套 workflow 跑了三遍，确认没有任何残留进程。",
    "请把这份 onboarding 手册里的截图换成最新界面，免得误导新同事。",
    "这一组 AB test 的点击率提升了 14.5%，但留存曲线还需要再观察一周。",
    "麻烦把表头的 filter 和 sort 逻辑抽成公共组件，减少两边重复代码。",
    "今晚发布窗口结束后，请盯一下 dashboard 上的错误率和响应分布。",
)


def _build_v2_cc0_mixed_and_numeric_corpus(
    n_mixed: int = 1900,
    n_en_num: int = 250,
    seed: int = 42,
    blk: BlockedBenchmarkIndex | None = None,
) -> tuple[list[tuple[str, str, str]], int]:
    """Generate 1,850+ high-density brand-free CC0 ZH+EN code-switching & 250 EN numeric prompts.

    Returns `(items, leak_skips)` where each item is `(lang_tag, bucket_tag, text)`.
    """
    rng = random.Random(seed + 47101)
    dedup: set[str] = set()
    mixed_out: list[tuple[str, str, str]] = []
    en_out: list[tuple[str, str, str]] = []
    leak_skips = 0

    def _try_add(target_list: list[tuple[str, str, str]], lang_tag: str, bucket: str, text: str) -> bool:
        nonlocal leak_skips
        if blk is not None and check_benchmark_leakage(text, blk) is not None:
            leak_skips += 1
            return False
        key = _norm_for_leak_check(text)
        if not key or key in dedup:
            return False
        dedup.add(key)
        target_list.append((lang_tag, bucket, text))
        return True

    # Seed everyday bilingual utterances first
    for s in _CC0_EVERYDAY_BILINGUAL:
        _try_add(mixed_out, "zh", "mixed_cs", s)

    # Guarantee every single acronym (all 26 letters A-Z), CamelCase, hyphenated code,
    # Roman numeral, scientific exponent, and unit appears multiple times in varied ZH frames.
    for ac in _CC0_ACRONYMS:
        if len(mixed_out) >= n_mixed:
            break
        w = rng.choice(_CC0_LOWER_TECH_WORDS)
        c = rng.choice(_CC0_CAMELCASE_TERMS)
        pct = rng.choice(_CC0_PCTS)
        s = f"请先检查 {ac} 模块里的 {w} 参数，确认 {c} 的波动幅度控制在 {pct} 以内。"
        _try_add(mixed_out, "zh", "mixed_cs", s)

    for cc in _CC0_CAMELCASE_TERMS:
        if len(mixed_out) >= n_mixed:
            break
        w = rng.choice(_CC0_LOWER_TECH_WORDS)
        ver = rng.choice(_CC0_VERSIONS)
        s = f"升级到 {ver} 后，{cc} 的 {w} 表现明显更稳，单次调用耗时缩短到 {rng.randint(8, 280)} 毫秒。"
        _try_add(mixed_out, "zh", "mixed_cs", s)

    for hc in _CC0_HYPHEN_CODES:
        if len(mixed_out) >= n_mixed:
            break
        ac = rng.choice(_CC0_ACRONYMS)
        s = f"新节点默认启用了 {hc} 编码规范，并与旧版 {ac} 接口保持完全向后兼容。"
        _try_add(mixed_out, "zh", "mixed_cs", s)

    # Generate balanced high-diversity ZH+EN mixed sentences across 9 distinct template families
    attempts = 0
    max_attempts = n_mixed * 8
    while len(mixed_out) < n_mixed and attempts < max_attempts:
        attempts += 1
        kind = rng.randrange(9)

        if kind == 0:
            # CamelCase + lowercase tech word + metric
            c1, c2 = rng.sample(_CC0_CAMELCASE_TERMS, 2)
            w1 = rng.choice(_CC0_LOWER_TECH_WORDS)
            s = (
                f"{rng.choice(_CC0_ZH_ACTIONS)} {c1} {rng.choice(_CC0_ZH_ASPECTS)}，"
                f"防止 {c2} 在高负载下触发 {w1} 异常。"
            )
            _try_add(mixed_out, "zh", "mixed_cs", s)

        elif kind == 1:
            # Dense 3-span technical code-switching (acronym + CamelCase + lowercase word + version)
            ac = rng.choice(_CC0_ACRONYMS)
            cc = rng.choice(_CC0_CAMELCASE_TERMS)
            w1, w2 = rng.sample(_CC0_LOWER_TECH_WORDS, 2)
            ver = rng.choice(_CC0_VERSIONS)
            s = (
                f"我们在 {ver} 中重写了 {cc} 的 {w1} 流程，让 {ac} 通道的 {w2} "
                f"开销直接下降了 {rng.choice(_CC0_PCTS)}。"
            )
            _try_add(mixed_out, "zh", "mixed_cs", s)

        elif kind == 2:
            # Acronym spelling + hyphenated standard + HTTP / numeric
            a1, a2 = rng.sample(_CC0_ACRONYMS, 2)
            hc = rng.choice(_CC0_HYPHEN_CODES)
            s = (
                f"请用 {hc} 校验 {a1} 导出的数据包，并核对 {a2} 的吞吐读数是否超过 "
                f"{rng.randint(15, 950)} 条每秒。"
            )
            _try_add(mixed_out, "zh", "mixed_cs", s)

        elif kind == 3:
            # Bilingual clause switch: ZH lead-in -> complete natural EN clause (fixes end truncation!)
            zh_lead = rng.choice(_CC0_ZH_LEADINS)
            en_tail = rng.choice(_CC0_EN_CLAUSES_END)
            if rng.random() < 0.35:
                # Inject an acronym or version into the ZH clause too
                zh_lead = f"关于 {rng.choice(_CC0_VERSIONS)} 的 {rng.choice(_CC0_ACRONYMS)} 回归结果，"
            s = f"{zh_lead}{en_tail}"
            _try_add(mixed_out, "zh", "mixed_cs", s)

        elif kind == 4:
            # Bilingual clause switch: EN lead-in -> complete natural ZH clause
            s = f"{rng.choice(_CC0_EN_LEADINS)}{rng.choice(_CC0_ZH_TAILS)}"
            _try_add(mixed_out, "zh", "mixed_cs", s)

        elif kind == 5:
            # Scientific units, exponents, negative decimals & percentages in ZH+EN
            label, val, unit = rng.choice(_CC0_SCI_UNITS_ZH)
            exp = rng.choice(_CC0_EXPONENTS)
            w = rng.choice(_CC0_LOWER_TECH_WORDS)
            s = (
                f"本次实测把 {label} 锁定在 {val} {unit}，并把 {w} 误差收敛到 "
                f"{exp} 量级，相对漂移低于 {rng.choice(_CC0_PCTS)}。"
            )
            _try_add(mixed_out, "zh", "mixed_cs", s)

        elif kind == 6:
            # HTTP status codes (single & paired) + version + CamelCase
            c1, c2 = rng.sample(_CC0_HTTP_CODES, 2)
            cc = rng.choice(_CC0_CAMELCASE_TERMS)
            w = rng.choice(_CC0_LOWER_TECH_WORDS)
            if rng.random() < 0.5:
                s = (
                    f"如果网关连续返回 HTTP {c1} 和 {c2}，请先查看 {cc} 的 {w} 日志，"
                    f"并把超时上限调到 {rng.randint(5, 45)} 秒。"
                )
            else:
                s = (
                    f"请帮我区分一下 HTTP {c1} 和 {c2} 的重试条件，"
                    f"确认 {rng.choice(_CC0_ACRONYMS)} 代理不会静默吞掉错误码。"
                )
            _try_add(mixed_out, "zh", "mixed_cs", s)

        elif kind == 7:
            # Roman numerals + hyphenated codes + currencies + Chinese years
            rom = rng.choice(_CC0_ROMAN_ENTITIES)
            hc = rng.choice(_CC0_HYPHEN_CODES)
            cur = rng.choice(_CC0_CURRENCIES)
            yr = rng.choice(_CC0_YEARS_ZH)
            pct = rng.choice(_CC0_PCTS)
            if rng.random() < 0.5:
                s = f"请把 {rom} 的合规指标 {pct} 和 {yr} 的 {hc} 审计报告在周四前发给大家复核。"
            else:
                s = f"从 {yr} 起，{rom} 的单月预算从 {cur} 降至 {rng.choice(_CC0_CURRENCIES)}，累计节省 {pct}。"
            _try_add(mixed_out, "zh", "mixed_cs", s)

        else:
            # Natural multi-word lowercase English phrase inside ZH dialogue
            w1, w2, w3 = rng.sample(_CC0_LOWER_TECH_WORDS, 3)
            ac = rng.choice(_CC0_ACRONYMS)
            s = (
                f"做 {w1} 验证时别只看 {ac} 均值，还要盯着 {w2} 和 {w3} 的长尾抖动，"
                f"确保 {rng.randint(20, 99)} 轮压测全程稳定。"
            )
            _try_add(mixed_out, "zh", "mixed_cs", s)

    # Pure English numeric / currency / percentage / year / HTTP / scientific / acronym prompts (voice_id=0)
    en_subjects = [
        "The offline voice engine", "Our local audio decoder", "The regional shuttle service",
        "This quantized speech build", "The compact acoustic model", "Our scheduled backup job",
        "The edge routing worker", "This desktop client update", "The telemetry verifier",
        "Our hardware test bench", "The nightly regression suite", "That portable recorder",
    ]
    en_verbs = [
        "reduced cold start latency by", "lowered peak memory usage by", "trimmed binary size by",
        "improved batch throughput by", "cut total energy draw by", "kept output variance within",
    ]
    en_tails = [
        "while preserving smooth high frequency clarity.",
        "with zero clipped samples across every utterance.",
        "without spawning any background network threads.",
        "across both narrow mobile and wide desktop windows.",
        "during fifty continuous rounds of local inference.",
        "before the scheduled Friday release freeze.",
    ]

    en_attempts = 0
    while len(en_out) < n_en_num and en_attempts < n_en_num * 8:
        en_attempts += 1
        ek = rng.randrange(5)
        if ek == 0:
            c1, c2 = rng.sample([c for c in _CC0_CURRENCIES if c.startswith("$")], 2)
            yr = rng.choice([2014, 2018, 2021, 2023, 2025, 2027])
            p1, p2 = rng.sample(_CC0_PCTS, 2)
            s = f"The standard subscription fell from {c1} to {c2} in {yr}, saving {p1} while maintaining {p2} reliability."
            _try_add(en_out, "en", "en_num", s)
        elif ek == 1:
            s = f"{rng.choice(en_subjects)} {rng.choice(en_verbs)} {rng.choice(_CC0_PCTS)} {rng.choice(en_tails)}"
            _try_add(en_out, "en", "en_num", s)
        elif ek == 2:
            code = rng.choice(_CC0_HTTP_CODES)
            ac = rng.choice(_CC0_ACRONYMS)
            ver = rng.choice(_CC0_VERSIONS)
            s = f"When the {ac} proxy returns HTTP {code} on {ver}, wait {rng.randint(3, 25)} seconds and inspect the {rng.choice(_CC0_CAMELCASE_TERMS)} trace."
            _try_add(en_out, "en", "en_num", s)
        elif ek == 3:
            yr = rng.choice([1984, 1996, 2005, 2011, 2017, 2022, 2024])
            hr = rng.randint(6, 11)
            mn = rng.choice(["15", "30", "45"])
            cur = rng.choice(_CC0_CURRENCIES)
            s = f"Since {yr}, the express ticket has cost {cur}, and check in opens daily at {hr} {mn} a.m. in {rng.choice(_CC0_ROMAN_ENTITIES)}."
            _try_add(en_out, "en", "en_num", s)
        else:
            exp = rng.choice(_CC0_EXPONENTS)
            hc = rng.choice(_CC0_HYPHEN_CODES)
            s = f"Laboratory tests confirmed {hc} precision down to {exp} with relative drift below {rng.choice(_CC0_PCTS)} at 24 kHz."
            _try_add(en_out, "en", "en_num", s)

    return mixed_out + en_out, leak_skips


def _load_fleurs_train_texts(cfg: str, max_items: int, seed: int) -> list[str]:
    from huggingface_hub import hf_hub_download

    tsv_path = hf_hub_download("google/fleurs", f"data/{cfg}/train.tsv", repo_type="dataset")
    texts: list[str] = []
    seen: set[str] = set()
    with open(tsv_path, "r", encoding="utf-8", errors="replace") as f:
        for line in f:
            parts = line.rstrip("\r\n").split("\t")
            if len(parts) >= 3:
                txt = parts[2].strip()
                if 6 <= len(txt) <= 185 and txt not in seen:
                    seen.add(txt)
                    texts.append(txt)
    rng = random.Random(f"bel471-fleurs-{cfg}-{seed}")
    rng.shuffle(texts)
    return texts[:max_items]


def _load_cv17_train_texts(locale: str, max_items: int, seed: int) -> list[str]:
    from huggingface_hub import hf_hub_download

    try:
        tsv_path = hf_hub_download("fsicoli/common_voice_17_0", f"transcript/{locale}/train.tsv", repo_type="dataset")
    except Exception as exc:
        print(f"  [CV17] {locale}/train.tsv skipped ({exc})", flush=True)
        return []
    texts: list[str] = []
    seen: set[str] = set()
    with open(tsv_path, "r", encoding="utf-8", errors="replace") as f:
        header = f.readline().rstrip("\r\n").split("\t")
        try:
            i_sent = header.index("sentence")
        except ValueError:
            i_sent = 2
        for line in f:
            parts = line.rstrip("\r\n").split("\t")
            if len(parts) > i_sent:
                txt = parts[i_sent].strip()
                if 6 <= len(txt) <= 185 and txt not in seen:
                    seen.add(txt)
                    texts.append(txt)
    rng = random.Random(f"bel471-cv17-{locale}-{seed}")
    rng.shuffle(texts)
    return texts[:max_items]


def collect_zh_en_v2_texts(
    max_utterances: int,
    min_mixed_cc0: int,
    seed: int,
    bench_json: pathlib.Path | None,
    offline_prompts_only: bool = False,
) -> tuple[list[tuple[str, str, str]], dict[str, Any]]:
    """Collect balanced 5,500-6,000 commercial-clean, zero-leakage `(lang, bucket, text)` tuples."""
    blk = load_blocked_benchmark_index(bench_json)
    print(
        f"[Corpus] Loaded anti-leakage index from {bench_json}: "
        f"{blk.n_items} items, {len(blk.char_shingles_10)} 10-char shingles, "
        f"{len(blk.unit_shingles_4)} 4-unit shingles, {len(blk.en_trigrams)} EN trigrams",
        flush=True,
    )

    if offline_prompts_only:
        n_mixed_target = max(1, int(max_utterances * 0.85))
        n_en_num_target = max(1, max_utterances - n_mixed_target)
        n_zh_real_target = 0
        n_en_real_target = 0
    else:
        n_mixed_target = max(min_mixed_cc0, int(max_utterances * 0.33))
        n_en_num_target = max(150, min(320, int(max_utterances * 0.045)))
        rem = max(0, max_utterances - n_mixed_target - n_en_num_target)
        n_zh_real_target = int(rem * 0.535)
        n_en_real_target = max(0, rem - n_zh_real_target)

    pool_zh: list[str] = []
    pool_en: list[str] = []
    if not offline_prompts_only and (n_zh_real_target > 0 or n_en_real_target > 0):
        try:
            fl_zh = _load_fleurs_train_texts("cmn_hans_cn", int(n_zh_real_target * 0.72) + 256, seed)
            pool_zh.extend(fl_zh)
            print(f"  [FLEURS] cmn_hans_cn/train: {len(fl_zh)} sentences", flush=True)
        except Exception as exc:
            print(f"  [FLEURS] cmn_hans_cn/train skipped ({exc})", flush=True)

        try:
            fl_en = _load_fleurs_train_texts("en_us", int(n_en_real_target * 0.72) + 256, seed)
            pool_en.extend(fl_en)
            print(f"  [FLEURS] en_us/train: {len(fl_en)} sentences", flush=True)
        except Exception as exc:
            print(f"  [FLEURS] en_us/train skipped ({exc})", flush=True)

        need_cv_zh = max(350, n_zh_real_target - len(pool_zh) + 400)
        cv_zh = _load_cv17_train_texts("zh-CN", need_cv_zh, seed)
        if cv_zh:
            pool_zh.extend(cv_zh)
            print(f"  [CV17]   zh-CN/train: {len(cv_zh)} sentences", flush=True)

        need_cv_en = max(350, n_en_real_target - len(pool_en) + 400)
        cv_en = _load_cv17_train_texts("en", need_cv_en, seed)
        if cv_en:
            pool_en.extend(cv_en)
            print(f"  [CV17]   en/train: {len(cv_en)} sentences", flush=True)

    # Oversample CC0 synthetic slightly so filtering / teacher skips never drop below target
    synth_all, synth_leak_skips = _build_v2_cc0_mixed_and_numeric_corpus(
        n_mixed=n_mixed_target + 220,
        n_en_num=n_en_num_target + 80,
        seed=seed,
        blk=blk,
    )
    synth_mixed = [x for x in synth_all if x[1] == "mixed_cs"]
    synth_en_num = [x for x in synth_all if x[1] == "en_num"]

    dedup: set[str] = set()
    leak_reasons: dict[str, int] = {}
    if synth_leak_skips > 0:
        leak_reasons["cc0_prefilter_skipped"] = synth_leak_skips
    selected: list[tuple[str, str, str]] = []

    def _add_batch(rows: list[tuple[str, str, str]], cap: int) -> int:
        added = 0
        for lang_tag, bucket, txt in rows:
            if added >= cap:
                break
            reason = check_benchmark_leakage(txt, blk)
            if reason is not None:
                leak_reasons[reason] = leak_reasons.get(reason, 0) + 1
                continue
            key = _norm_for_leak_check(txt)
            if key in dedup:
                continue
            dedup.add(key)
            selected.append((lang_tag, bucket, txt))
            added += 1
        return added

    rng = random.Random(seed)
    rng.shuffle(pool_zh)
    rng.shuffle(pool_en)
    rng.shuffle(synth_mixed)
    rng.shuffle(synth_en_num)

    c_mix = _add_batch(synth_mixed, n_mixed_target)
    c_en_num = _add_batch(synth_en_num, n_en_num_target)
    c_zh = _add_batch([("zh", "zh_real", t) for t in pool_zh], n_zh_real_target)
    c_en = _add_batch([("en", "en_real", t) for t in pool_en], n_en_real_target)

    # Top up if any real corpus pool fell short
    if len(selected) < max_utterances:
        extra_real = [("zh", "zh_real", t) for t in pool_zh[c_zh:]] + [("en", "en_real", t) for t in pool_en[c_en:]]
        _add_batch(extra_real, max_utterances - len(selected))
    if len(selected) < max_utterances:
        _add_batch(synth_mixed[c_mix:] + synth_en_num[c_en_num:], max_utterances - len(selected))

    # Final hard zero-leakage verification pass over the selected set
    final_leaks = sum(1 for _, _, t in selected if check_benchmark_leakage(t, blk) is not None)
    assert final_leaks == 0, f"Anti-leakage invariant violated: {final_leaks} leaked items!"

    rng.shuffle(selected)
    bucket_counts: dict[str, int] = {}
    for _, b, _ in selected:
        bucket_counts[b] = bucket_counts.get(b, 0) + 1

    audit = {
        "totalSelected": len(selected),
        "bucketCounts": bucket_counts,
        "blockedBenchmarkItems": blk.n_items,
        "blockedLeakHits": leak_reasons,
        "zeroLeakageVerified": (final_leaks == 0),
    }
    print(
        f"[Corpus] Selected {len(selected)} zero-leakage sentences "
        f"(buckets={bucket_counts}, blocked_leaks={leak_reasons})",
        flush=True,
    )
    return selected[:max_utterances], audit


# ---------------------------------------------------------------------------
# 5. Pure-PyTorch Acoustic Feature Extraction (NaN-Safe FP32 Mel, Energy, F0)
# ---------------------------------------------------------------------------

def _hz_to_mel_slaney(freq_hz: float) -> float:
    f_min, f_sp = 0.0, 200.0 / 3.0
    min_log_hz = 1000.0
    min_log_mel = (min_log_hz - f_min) / f_sp
    logstep = math.log(6.4) / 27.0
    if freq_hz >= min_log_hz:
        return min_log_mel + math.log(freq_hz / min_log_hz) / logstep
    return (freq_hz - f_min) / f_sp


def _mel_to_hz_slaney(mel: float) -> float:
    f_min, f_sp = 0.0, 200.0 / 3.0
    min_log_hz = 1000.0
    min_log_mel = (min_log_hz - f_min) / f_sp
    logstep = math.log(6.4) / 27.0
    if mel >= min_log_mel:
        return min_log_hz * math.exp(logstep * (mel - min_log_mel))
    return f_min + f_sp * mel


def build_mel_filterbank(
    sample_rate: int = 24000,
    n_fft: int = 1024,
    n_mels: int = 80,
    fmin: float = 0.0,
    fmax: float | None = None,
):
    """Build Slaney-normalized triangular Mel filterbank [n_mels, n_fft // 2 + 1] in pure PyTorch."""
    import torch

    if fmax is None:
        fmax = sample_rate / 2.0
    n_bins = n_fft // 2 + 1
    fft_freqs = torch.linspace(0.0, sample_rate / 2.0, n_bins, dtype=torch.float32)
    mel_min = _hz_to_mel_slaney(fmin)
    mel_max = _hz_to_mel_slaney(fmax)
    mel_pts = torch.linspace(mel_min, mel_max, n_mels + 2, dtype=torch.float32)
    hz_pts = torch.tensor([_mel_to_hz_slaney(float(m)) for m in mel_pts], dtype=torch.float32)

    fb = torch.zeros((n_mels, n_bins), dtype=torch.float32)
    for m in range(n_mels):
        f_l, f_c, f_r = hz_pts[m], hz_pts[m + 1], hz_pts[m + 2]
        up = (fft_freqs - f_l) / (f_c - f_l + 1e-8)
        dn = (f_r - fft_freqs) / (f_r - f_c + 1e-8)
        tri = torch.clamp(torch.minimum(up, dn), min=0.0)
        enorm = 2.0 / (f_r - f_l + 1e-8)
        fb[m] = tri * enorm
    return fb


def normalize_teacher_waveform(
    audio,
    target_rms_dbfs: float = -25.5,
    peak_ceiling: float = 0.92,
    max_gain: float = 3.5,
    min_gain: float = 0.5,
):
    """DC-remove and linearly normalize teacher waveform RMS to target_rms_dbfs (-25.5 dBFS) with peak safety."""
    import torch

    wav = audio.float()
    wav = wav - wav.mean()
    rms = float(torch.sqrt(torch.mean(wav * wav) + 1e-12).item())
    peak = float(wav.abs().max().item())
    if rms < 1e-5 or peak < 1e-5:
        return wav, 1.0, -120.0, -120.0
    in_rms_db = 20.0 * math.log10(max(rms, 1e-9))
    target_rms = 10.0 ** (target_rms_dbfs / 20.0)
    gain = max(min_gain, min(max_gain, target_rms / rms))
    if peak * gain > peak_ceiling:
        gain = peak_ceiling / peak
    wav = (wav * gain).clamp(-peak_ceiling, peak_ceiling)
    out_rms_db = 20.0 * math.log10(max(float(torch.sqrt(torch.mean(wav * wav)).item()), 1e-9))
    return wav, gain, in_rms_db, out_rms_db


def build_acoustic_extractor(recipe: LangRecipe, device: str):
    """Build reusable GPU/CPU Mel + RMS Energy + MPM Autocorrelation F0 extractor (100% NaN-safe FP32)."""
    import torch
    import torch.nn as nn
    import torch.nn.functional as F

    class AcousticFeatureExtractor(nn.Module):
        def __init__(self, r: LangRecipe):
            super().__init__()
            self.sr = r.sample_rate
            self.n_fft = r.n_fft
            self.hop = r.hop_length
            self.pad = (r.n_fft - r.hop_length) // 2  # 362 -> exact F == L // hop alignment
            self.register_buffer("hann_win", torch.hann_window(r.n_fft, periodic=True))
            self.register_buffer("mel_fb", build_mel_filterbank(r.sample_rate, r.n_fft, r.n_mels))
            self.min_lag = max(16, int(r.sample_rate / 550.0))  # 550 Hz
            self.max_lag = min(r.n_fft // 2, int(r.sample_rate / 65.0))  # 65 Hz

        def log_mel(self, wav: torch.Tensor) -> torch.Tensor:
            """Extract [B, n_mels, F] log-mel spectrogram in FP32 with NaN-safe gradient at zero."""
            single = wav.ndim == 1
            if single:
                wav = wav.unsqueeze(0)
            with torch.amp.autocast(device_type=wav.device.type, enabled=False):
                wav_f32 = wav.float()
                pad_mode = "reflect" if wav_f32.shape[-1] > self.pad else "constant"
                wav_pad = F.pad(wav_f32, (self.pad, self.pad), mode=pad_mode)
                spec_c = torch.stft(
                    wav_pad,
                    n_fft=self.n_fft,
                    hop_length=self.hop,
                    win_length=self.n_fft,
                    window=self.hann_win,
                    center=False,
                    return_complex=True,
                )
                spec = torch.sqrt(spec_c.real.square() + spec_c.imag.square() + 1e-7)  # [B, n_bins, F]
                mel = torch.matmul(self.mel_fb, spec)  # [B, n_mels, F]
                out = torch.log(mel.clamp(min=1e-5))
                return out.squeeze(0) if single else out

        @torch.no_grad()
        def extract_all(self, wav: torch.Tensor) -> tuple[torch.Tensor, torch.Tensor, torch.Tensor]:
            """Extract (log_mel [n_mels, F], f0 [1, F], log_energy [1, F]) from 1D 24 kHz waveform."""
            wav_f32 = wav.float().reshape(-1)
            n_frames = wav_f32.numel() // self.hop
            wav_f32 = wav_f32[: n_frames * self.hop]
            mel = self.log_mel(wav_f32)  # [80, F]

            pad_mode = "reflect" if wav_f32.numel() > self.pad else "constant"
            wav_pad = F.pad(wav_f32.unsqueeze(0), (self.pad, self.pad), mode=pad_mode).squeeze(0)
            frames = wav_pad.unfold(0, self.n_fft, self.hop)[:n_frames]  # [F, n_fft]

            w_frames = frames * self.hann_win.unsqueeze(0)
            rms = torch.sqrt(torch.mean(w_frames ** 2, dim=-1) + 1e-8)  # [F]
            log_energy = torch.log(rms.clamp(min=1e-5)).unsqueeze(0)  # [1, F]

            centered = frames - frames.mean(dim=-1, keepdim=True)
            fft_n = self.n_fft * 2
            spec_c = torch.fft.rfft(centered, n=fft_n, dim=-1)
            acf = torch.fft.irfft(spec_c * spec_c.conj(), n=fft_n, dim=-1)[:, : self.max_lag + 2]

            sq = centered ** 2
            cum_sq = torch.cumsum(sq, dim=-1)
            total_sq = cum_sq[:, -1:]
            lags = torch.arange(self.max_lag + 2, device=frames.device)
            e_left = cum_sq[:, self.n_fft - 1 - lags]
            e_right = total_sq - F.pad(cum_sq[:, :-1], (1, 0))[:, lags]
            nsdf = (2.0 * acf) / (e_left + e_right + 1e-8)

            search = nsdf[:, self.min_lag : self.max_lag + 1]
            best_val, best_idx = search.max(dim=-1)
            best_lag = best_idx + self.min_lag

            f_idx = torch.arange(n_frames, device=frames.device)
            y_m1 = nsdf[f_idx, best_lag - 1]
            y_0 = nsdf[f_idx, best_lag]
            y_p1 = nsdf[f_idx, best_lag + 1]
            denom = y_m1 - 2.0 * y_0 + y_p1
            delta = torch.where(denom.abs() > 1e-6, 0.5 * (y_m1 - y_p1) / denom, torch.zeros_like(denom))
            delta = delta.clamp(-0.5, 0.5)
            refined_lag = best_lag.float() + delta

            f0_hz = self.sr / refined_lag.clamp(min=float(self.min_lag))
            voiced = (rms > 0.008) & (best_val > 0.45)
            f0 = torch.where(voiced, torch.log((f0_hz / 50.0).clamp(min=1.05)), torch.zeros_like(f0_hz))

            if n_frames >= 3:
                f0_pad = F.pad(f0.view(1, 1, -1), (1, 1), mode="replicate").view(-1)
                f0_med = f0_pad.unfold(0, 3, 1).median(dim=-1).values
                f0 = torch.where(voiced, f0_med, torch.zeros_like(f0))

            return mel, f0.unsqueeze(0), log_energy

    return AcousticFeatureExtractor(recipe).to(device).eval()


# ---------------------------------------------------------------------------
# 6. Compact Zero-SineGen Paradee-Vocos-Lite Student (~11.71M params, <=15 MiB INT8)
#    with Baked Per-Voice Loudness Calibration & C1 Smooth Peak-Safety Limiter (0.95)
# ---------------------------------------------------------------------------

def build_student_models(recipe: LangRecipe):
    """Build Stage-1 TextSideStudent, Stage-2 LowRamVocosDecoder, and ParadeeUnifiedONNX."""
    import torch
    import torch.nn as nn
    import torch.nn.functional as F

    class ConvNeXtBlock1D(nn.Module):
        def __init__(self, dim: int, kernel_size: int = 7, mult: int = 3):
            super().__init__()
            self.dw = nn.Conv1d(dim, dim, kernel_size, padding=kernel_size // 2, groups=dim)
            self.norm = nn.LayerNorm(dim)
            self.pw1 = nn.Linear(dim, dim * mult)
            self.pw2 = nn.Linear(dim * mult, dim)
            self.gamma = nn.Parameter(torch.full((dim,), 1e-2))

        def forward(self, x: torch.Tensor) -> torch.Tensor:
            residual = x
            h = self.dw(x).transpose(1, 2)
            h = self.norm(h)
            h = F.gelu(self.pw1(h))
            h = self.pw2(h) * self.gamma
            return residual + h.transpose(1, 2)

    class PreNormTransformerBlock(nn.Module):
        """Explicit ONNX-safe Pre-Norm Transformer block (zero baked sequence-length Reshape ops)."""

        def __init__(self, dim: int, nhead: int = 4, ff_mult: int = 3, dropout: float = 0.05):
            super().__init__()
            assert dim % nhead == 0
            self.nhead = nhead
            self.head_dim = dim // nhead
            self.scale = self.head_dim ** -0.5
            self.norm1 = nn.LayerNorm(dim)
            self.q_proj = nn.Linear(dim, dim)
            self.k_proj = nn.Linear(dim, dim)
            self.v_proj = nn.Linear(dim, dim)
            self.out_proj = nn.Linear(dim, dim)
            self.attn_drop = nn.Dropout(dropout)
            self.norm2 = nn.LayerNorm(dim)
            self.ff1 = nn.Linear(dim, dim * ff_mult)
            self.ff2 = nn.Linear(dim * ff_mult, dim)
            self.ff_drop = nn.Dropout(dropout)

        def forward(self, x: torch.Tensor, padding_mask: torch.Tensor | None = None) -> torch.Tensor:
            bsz = x.shape[0]
            h = self.norm1(x)
            q = self.q_proj(h).reshape(bsz, -1, self.nhead, self.head_dim).transpose(1, 2)
            k = self.k_proj(h).reshape(bsz, -1, self.nhead, self.head_dim).transpose(1, 2)
            v = self.v_proj(h).reshape(bsz, -1, self.nhead, self.head_dim).transpose(1, 2)
            scores = torch.matmul(q, k.transpose(-2, -1)) * self.scale
            if padding_mask is not None:
                scores = scores.masked_fill(padding_mask.unsqueeze(1).unsqueeze(2), -1e4)
            attn = self.attn_drop(torch.softmax(scores, dim=-1))
            ctx = torch.matmul(attn, v).transpose(1, 2).reshape(bsz, -1, self.nhead * self.head_dim)
            x = x + self.out_proj(ctx)
            h2 = self.norm2(x)
            x = x + self.ff_drop(self.ff2(F.gelu(self.ff1(h2))))
            return x

    class TextSideStudent(nn.Module):
        """Stage 1: Phoneme encoder (sinusoidal PE + pre-ConvNeXt + Transformer) -> Duration -> F0/Energy -> 80-bin Log-Mel."""

        def __init__(self, r: LangRecipe):
            super().__init__()
            self.n_mels = r.n_mels
            self.d_model = r.d_model
            self.token_emb = nn.Embedding(r.vocab_size, r.d_model)
            self.voice_emb = nn.Embedding(len(r.voices), r.d_model)

            div = torch.exp(torch.arange(0, r.d_model, 2, dtype=torch.float32) * (-math.log(10000.0) / r.d_model))
            self.register_buffer("pe_div", div)

            self.pre_blocks = nn.ModuleList(
                [ConvNeXtBlock1D(r.d_model, kernel_size=5, mult=2) for _ in range(r.pre_conv_layers)]
            )
            self.encoder_layers = nn.ModuleList(
                [PreNormTransformerBlock(r.d_model, nhead=4, ff_mult=3, dropout=0.05) for _ in range(r.enc_layers)]
            )
            self.enc_norm = nn.LayerNorm(r.d_model)

            self.dur_conv = nn.Conv1d(r.d_model, r.d_model, kernel_size=3, padding=1, groups=r.d_model)
            self.dur_norm = nn.LayerNorm(r.d_model)
            self.dur_head = nn.Sequential(
                nn.Linear(r.d_model, r.d_model // 2),
                nn.GELU(),
                nn.Linear(r.d_model // 2, 1),
            )

            n_prosody = max(1, r.frame_conv_layers // 2)
            n_mel_blk = max(2, r.frame_conv_layers - n_prosody + 1)
            self.prosody_blocks = nn.ModuleList(
                [ConvNeXtBlock1D(r.d_model, kernel_size=7, mult=2) for _ in range(n_prosody)]
            )
            self.f0_head = nn.Linear(r.d_model, 1)
            self.energy_head = nn.Linear(r.d_model, 1)
            self.prosody_proj = nn.Linear(2, r.d_model)

            self.mel_blocks = nn.ModuleList(
                [ConvNeXtBlock1D(r.d_model, kernel_size=7, mult=2) for _ in range(n_mel_blk)]
            )
            self.mel_norm = nn.LayerNorm(r.d_model)
            self.mel_head = nn.Linear(r.d_model, r.n_mels)

            post_dim = 128
            self.post_in = nn.Linear(r.n_mels, post_dim)
            self.post_blocks = nn.ModuleList([ConvNeXtBlock1D(post_dim, kernel_size=5, mult=2) for _ in range(2)])
            self.post_out = nn.Linear(post_dim, r.n_mels)

        def forward_encoded(
            self,
            input_ids: torch.Tensor,
            voice: torch.Tensor,
            padding_mask: torch.Tensor | None = None,
        ) -> tuple[torch.Tensor, torch.Tensor]:
            pos = torch.arange(input_ids.shape[1], device=input_ids.device, dtype=torch.float32).unsqueeze(1)
            ang = pos * self.pe_div.unsqueeze(0)
            pe = torch.cat([torch.sin(ang), torch.cos(ang)], dim=-1).unsqueeze(0)
            h = self.token_emb(input_ids) + self.voice_emb(voice).unsqueeze(1) + pe
            hx = h.transpose(1, 2)
            for blk in self.pre_blocks:
                hx = blk(hx)
            h = hx.transpose(1, 2)
            for layer in self.encoder_layers:
                h = layer(h, padding_mask=padding_mask)
            h = self.enc_norm(h)
            dh = self.dur_norm(self.dur_conv(h.transpose(1, 2)).transpose(1, 2))
            log_dur = self.dur_head(dh).squeeze(-1)
            return h, log_dur

        @staticmethod
        def length_regulate(h: torch.Tensor, durations: torch.Tensor) -> torch.Tensor:
            """ONNX opset-14+ loop-free monotonic alignment via CumSum + Range + Gather (B=1)."""
            d = durations.squeeze(0).clamp(min=1, max=64)
            cum = torch.cumsum(d, dim=0)
            total = cum[-1]
            frame_idx = torch.arange(total, device=d.device, dtype=cum.dtype).unsqueeze(1)
            ge_count = (frame_idx >= cum.unsqueeze(0)).to(torch.int64).sum(dim=1)
            gather_idx = ge_count.clamp(min=0, max=d.shape[0] - 1)
            expanded = torch.index_select(h.squeeze(0), 0, gather_idx)
            return expanded.unsqueeze(0)

        @staticmethod
        def length_regulate_batch(
            h: torch.Tensor,
            durations: torch.Tensor,
            text_lengths: torch.Tensor,
            max_frames: int,
        ) -> torch.Tensor:
            bsz, _, dim = h.shape
            out = h.new_zeros((bsz, max_frames, dim))
            for b in range(bsz):
                tl = int(text_lengths[b].item())
                dur_b = durations[b, :tl].clamp(min=1)
                exp_b = torch.repeat_interleave(h[b, :tl], dur_b, dim=0)
                flen = min(exp_b.shape[0], max_frames)
                out[b, :flen] = exp_b[:flen]
            return out

        def forward_frames(
            self,
            frame_h: torch.Tensor,
            gt_f0: torch.Tensor | None = None,
            gt_energy: torch.Tensor | None = None,
        ) -> tuple[torch.Tensor, torch.Tensor, torch.Tensor, torch.Tensor]:
            x = frame_h.transpose(1, 2)
            for blk in self.prosody_blocks:
                x = blk(x)
            xt = x.transpose(1, 2)
            pred_f0 = self.f0_head(xt).transpose(1, 2)
            pred_energy = self.energy_head(xt).transpose(1, 2)

            use_f0 = gt_f0 if gt_f0 is not None else pred_f0
            use_en = gt_energy if gt_energy is not None else pred_energy
            p_in = torch.cat([use_f0, (use_en + 5.0) * 0.25], dim=1).transpose(1, 2)
            x = x + self.prosody_proj(p_in).transpose(1, 2)

            for blk in self.mel_blocks:
                x = blk(x)
            mel_coarse = self.mel_head(self.mel_norm(x.transpose(1, 2))).transpose(1, 2)

            px = self.post_in(mel_coarse.transpose(1, 2)).transpose(1, 2)
            for blk in self.post_blocks:
                px = blk(px)
            mel_refined = mel_coarse + self.post_out(px.transpose(1, 2)).transpose(1, 2)
            return mel_refined, mel_coarse, pred_f0, pred_energy

    class LowRamVocosDecoder(nn.Module):
        """Stage 2: 80-bin Log-Mel (+ F0/Energy) -> 8-layer ConvNeXt (dec_dim=368) -> fixed-basis iSTFT."""

        def __init__(self, r: LangRecipe):
            super().__init__()
            self.n_mels = r.n_mels
            self.n_fft = r.n_fft
            self.hop_length = r.hop_length
            self.istft_pad = (r.n_fft - r.hop_length) // 2  # 362 -> exact F * 300 output
            self.n_bins = r.n_fft // 2 + 1
            self.voice_emb = nn.Embedding(len(r.voices), r.dec_dim)

            self.in_lin = nn.Linear(r.n_mels + 2, r.dec_dim)
            self.in_dw = nn.Conv1d(r.dec_dim, r.dec_dim, kernel_size=7, padding=3, groups=r.dec_dim)
            self.blocks = nn.ModuleList(
                [ConvNeXtBlock1D(r.dec_dim, kernel_size=7, mult=r.dec_mult) for _ in range(r.dec_layers)]
            )
            self.norm = nn.LayerNorm(r.dec_dim)
            self.spec_head = nn.Linear(r.dec_dim, self.n_bins * 2)

            win = torch.hann_window(r.n_fft, periodic=True)
            k = torch.arange(self.n_bins, dtype=torch.float32)[:, None]
            n = torch.arange(r.n_fft, dtype=torch.float32)[None, :]
            angle = 2.0 * math.pi * k * n / r.n_fft
            scale = torch.full((self.n_bins, 1), 2.0 / r.n_fft)
            scale[0, 0] = 1.0 / r.n_fft
            scale[-1, 0] = 1.0 / r.n_fft
            cos_basis = torch.cos(angle) * scale * win[None, :]
            sin_basis = -torch.sin(angle) * scale * win[None, :]
            basis = torch.cat([cos_basis, sin_basis], dim=0).unsqueeze(1)
            self.register_buffer("istft_basis", basis)
            self.register_buffer("win_sq", (win ** 2).view(1, 1, r.n_fft))

        def forward(
            self,
            mel: torch.Tensor,
            f0: torch.Tensor,
            energy: torch.Tensor,
            voice: torch.Tensor,
        ) -> torch.Tensor:
            mel_in = (mel + 5.0) * 0.25
            en_in = (energy + 5.0) * 0.25
            x_in = torch.cat([mel_in, f0, en_in], dim=1)
            x = self.in_lin(x_in.transpose(1, 2)).transpose(1, 2)
            x = self.in_dw(x) + self.voice_emb(voice).unsqueeze(-1)
            for blk in self.blocks:
                x = blk(x)
            h = self.norm(x.transpose(1, 2))
            spec = self.spec_head(h)

            with torch.amp.autocast(device_type=spec.device.type, enabled=False):
                spec_f32 = spec.float()
                log_mag, raw_phase = spec_f32.chunk(2, dim=-1)
                # Slightly wider upper clamp (5.5 vs 5.0) preserves -25.5 dBFS calibrated harmonic peaks cleanly
                mag = torch.exp(log_mag.clamp(min=-10.0, max=5.5))
                real = (mag * torch.cos(raw_phase)).transpose(1, 2)
                imag = (mag * torch.sin(raw_phase)).transpose(1, 2)
                ri = torch.cat([real, imag], dim=1)
                wav = F.conv_transpose1d(ri, self.istft_basis, stride=self.hop_length, padding=self.istft_pad)
                ones = torch.ones_like(ri[:1, :1, :])
                env = F.conv_transpose1d(ones, self.win_sq, stride=self.hop_length, padding=self.istft_pad)
                wav = wav / env.clamp(min=1e-4)
                return wav.squeeze(1)

    class ParadeeUnifiedONNX(nn.Module):
        """Single-graph ONNX export module (`input_ids`, `speed`, `voice` -> `waveform` 24 kHz).

        Includes baked per-voice loudness calibration (`voice_gain`, 8 bytes) and a C1-smooth
        peak-safety limiter (`knee=0.85`, `ceiling=0.95`, identity for |x| <= 0.85) guaranteeing
        zero clipped samples while keeping zero full-rate multi-channel activations.
        """

        def __init__(
            self,
            text_side: TextSideStudent,
            decoder: LowRamVocosDecoder,
            voice_gain: list[float] | None = None,
            peak_ceiling: float = 0.95,
            limiter_knee: float = 0.85,
        ):
            super().__init__()
            self.text_side = text_side
            self.decoder = decoder
            n_v = decoder.voice_emb.num_embeddings
            gains = voice_gain if (voice_gain is not None and len(voice_gain) == n_v) else [1.0] * n_v
            self.register_buffer("voice_gain", torch.tensor(gains, dtype=torch.float32))
            self.peak_ceiling = float(peak_ceiling)
            self.limiter_knee = float(limiter_knee)
            self.limiter_headroom = max(0.02, self.peak_ceiling - self.limiter_knee)

        def forward(self, input_ids: torch.Tensor, speed: torch.Tensor, voice: torch.Tensor) -> torch.Tensor:
            h, log_dur = self.text_side.forward_encoded(input_ids, voice, padding_mask=None)
            dur = torch.round(
                torch.exp(log_dur).clamp(min=0.5, max=40.0) / speed.clamp(min=0.5, max=2.0)
            ).clamp(min=1.0, max=64.0).to(torch.int64)
            frame_h = self.text_side.length_regulate(h, dur)
            mel, _, f0, energy = self.text_side.forward_frames(frame_h)
            wav = self.decoder(mel, f0, energy, voice)

            # Baked per-voice loudness calibration (exact ONNX Gather + Mul)
            g = torch.index_select(self.voice_gain, 0, voice).unsqueeze(-1)  # [1, 1]
            wav = wav * g

            # Smooth C1 peak-safety limiter: bit-exact identity for |x| <= 0.85, tanh asymptote at 0.95
            abs_w = wav.abs()
            over = F.relu(abs_w - self.limiter_knee)
            limited = self.limiter_knee + self.limiter_headroom * torch.tanh(over / self.limiter_headroom)
            wav = torch.where(abs_w > self.limiter_knee, torch.sign(wav) * limited, wav)
            return wav.clamp(min=-self.peak_ceiling, max=self.peak_ceiling)

    return TextSideStudent(recipe), LowRamVocosDecoder(recipe), ParadeeUnifiedONNX


# ---------------------------------------------------------------------------
# 7. Training-Only Zero-NaN FP32 Multi-Resolution STFT + 4-11 kHz HF Emphasis
#    + RMS Loudness Loss + Lightweight MPD/MRD Discriminators (NEVER exported!)
# ---------------------------------------------------------------------------

def build_mr_stft_hf_loss(sample_rate: int = 24000, hf_low_hz: float = 4000.0, hf_high_hz: float = 11000.0):
    """Build FP32-only, zero-NaN 4-scale Multi-Resolution STFT + gentle 4-11 kHz high-frequency emphasis loss."""
    import torch
    import torch.nn as nn

    class MultiResSTFTWithHFLoss(nn.Module):
        def __init__(self):
            super().__init__()
            self.fft_configs: tuple[tuple[int, int, int], ...] = (
                (256, 64, 256),    # 10.7 ms crisp transient & sibilant window
                (512, 128, 512),
                (1024, 256, 1024),
                (2048, 512, 2048),
            )
            self.eps = 1e-7
            lo_edge = max(0.0, hf_low_hz - 500.0)
            lo_full = hf_low_hz + 500.0
            hi_full = max(lo_full + 500.0, hf_high_hz - 500.0)
            hi_edge = min(sample_rate / 2.0, hf_high_hz + 500.0)

            for idx, (n_fft, _hop, win) in enumerate(self.fft_configs):
                self.register_buffer(f"win_{idx}", torch.hann_window(win, periodic=True, dtype=torch.float32))
                freqs = torch.linspace(0.0, sample_rate / 2.0, n_fft // 2 + 1, dtype=torch.float32)
                w_up = torch.clamp((freqs - lo_edge) / max(lo_full - lo_edge, 1.0), 0.0, 1.0)
                w_up = 0.5 - 0.5 * torch.cos(math.pi * w_up)
                w_dn = torch.clamp((hi_edge - freqs) / max(hi_edge - hi_full, 1.0), 0.0, 1.0)
                w_dn = 0.5 - 0.5 * torch.cos(math.pi * w_dn)
                hf_w = (w_up * w_dn).clamp(min=0.0, max=1.0)
                self.register_buffer(f"hf_w_{idx}", hf_w.view(1, -1, 1))
                self.register_buffer(f"hf_denom_{idx}", hf_w.mean().clamp(min=1e-4))

        def forward(self, pred_wav: torch.Tensor, target_wav: torch.Tensor) -> tuple[torch.Tensor, torch.Tensor]:
            with torch.amp.autocast(device_type=pred_wav.device.type, enabled=False):
                p = pred_wav.float()
                t = target_wav.float()
                min_len = min(p.shape[-1], t.shape[-1])
                p = p[..., :min_len]
                t = t[..., :min_len]

                total_full = p.new_tensor(0.0)
                total_hf = p.new_tensor(0.0)
                n_used = 0
                for idx, (n_fft, hop, win) in enumerate(self.fft_configs):
                    if min_len < n_fft:
                        continue
                    w = getattr(self, f"win_{idx}")
                    hf_w = getattr(self, f"hf_w_{idx}")
                    hf_denom = getattr(self, f"hf_denom_{idx}")

                    cp = torch.stft(p, n_fft, hop_length=hop, win_length=win, window=w, return_complex=True)
                    ct = torch.stft(t, n_fft, hop_length=hop, win_length=win, window=w, return_complex=True)
                    sp = torch.sqrt(cp.real.square() + cp.imag.square() + self.eps)
                    st = torch.sqrt(ct.real.square() + ct.imag.square() + self.eps)

                    diff = st - sp
                    sc_num = torch.sqrt(diff.square().sum(dim=(-2, -1)) + self.eps)
                    sc_den = torch.sqrt(st.square().sum(dim=(-2, -1)) + self.eps) + 1e-5
                    sc = (sc_num / sc_den).mean()

                    log_diff = (torch.log(sp.clamp(min=1e-5)) - torch.log(st.clamp(min=1e-5))).abs()
                    mag = log_diff.mean()
                    total_full = total_full + sc + mag

                    hf_mag = (log_diff * hf_w).mean() / hf_denom
                    hf_sc_num = torch.sqrt((diff * hf_w).square().sum(dim=(-2, -1)) + self.eps)
                    hf_sc_den = torch.sqrt((st * hf_w).square().sum(dim=(-2, -1)) + self.eps) + 1e-4
                    hf_sc = (hf_sc_num / hf_sc_den).mean()
                    total_hf = total_hf + hf_mag + 0.5 * hf_sc
                    n_used += 1

                inv = 1.0 / max(1, n_used)
                return total_full * inv, total_hf * inv

    return MultiResSTFTWithHFLoss()


def compute_rms_loudness_loss(pred_wav, target_wav):
    """FP32 clip-level + 100ms frame-level log-RMS L1 loss (locks -25.5 dBFS loudness & dynamics)."""
    import torch
    import torch.nn.functional as F

    with torch.amp.autocast(device_type=pred_wav.device.type, enabled=False):
        p = pred_wav.float()
        t = target_wav.float()
        min_len = min(p.shape[-1], t.shape[-1])
        p = p[..., :min_len]
        t = t[..., :min_len]
        p_rms = torch.sqrt(p.square().mean(dim=-1) + 1e-7)
        t_rms = torch.sqrt(t.square().mean(dim=-1) + 1e-7)
        loss_clip = F.l1_loss(torch.log(p_rms), torch.log(t_rms))

        chunk = 2400  # 100 ms @ 24 kHz
        n_chunks = min_len // chunk
        if n_chunks >= 2:
            pf = p[..., : n_chunks * chunk].reshape(p.shape[0], n_chunks, chunk)
            tf = t[..., : n_chunks * chunk].reshape(t.shape[0], n_chunks, chunk)
            pf_rms = torch.sqrt(pf.square().mean(dim=-1) + 1e-7)
            tf_rms = torch.sqrt(tf.square().mean(dim=-1) + 1e-7)
            loss_frame = F.l1_loss(torch.log(pf_rms), torch.log(tf_rms))
        else:
            loss_frame = loss_clip
        return 0.5 * loss_clip + 0.5 * loss_frame


def build_vocoder_discriminators():
    """Training-only lightweight HiFi-GAN MPD + Vocos MRD discriminators (NaN-safe FP32 STFT, never exported)."""
    import torch
    import torch.nn as nn
    import torch.nn.functional as F
    from torch.nn.utils.parametrizations import weight_norm

    class SubPeriodDiscriminator(nn.Module):
        def __init__(self, period: int):
            super().__init__()
            self.period = period
            ch = [1, 16, 64, 128, 256, 256]
            self.convs = nn.ModuleList(
                [
                    weight_norm(nn.Conv2d(ch[i], ch[i + 1], (5, 1), stride=(3 if i < 4 else 1, 1), padding=(2, 0)))
                    for i in range(len(ch) - 1)
                ]
            )
            self.conv_post = weight_norm(nn.Conv2d(ch[-1], 1, (3, 1), stride=1, padding=(1, 0)))

        def forward(self, x: torch.Tensor) -> tuple[torch.Tensor, list[torch.Tensor]]:
            bsz, ch, t_len = x.shape
            if t_len % self.period != 0:
                n_pad = self.period - (t_len % self.period)
                x = F.pad(x, (0, n_pad), mode="reflect" if t_len > n_pad else "constant")
                t_len = t_len + n_pad
            x = x.view(bsz, ch, t_len // self.period, self.period)
            fmaps: list[torch.Tensor] = []
            for conv in self.convs:
                x = F.leaky_relu(conv(x), 0.1)
                fmaps.append(x)
            x = self.conv_post(x)
            fmaps.append(x)
            return x.flatten(1, -1), fmaps

    class SubResolutionDiscriminator(nn.Module):
        def __init__(self, n_fft: int, hop: int, win: int):
            super().__init__()
            self.n_fft = n_fft
            self.hop = hop
            self.win = win
            self.register_buffer("window", torch.hann_window(win, periodic=True))
            self.convs = nn.ModuleList(
                [
                    weight_norm(nn.Conv2d(1, 32, (3, 9), padding=(1, 4))),
                    weight_norm(nn.Conv2d(32, 32, (3, 9), stride=(1, 2), padding=(1, 4))),
                    weight_norm(nn.Conv2d(32, 32, (3, 9), stride=(1, 2), padding=(1, 4))),
                    weight_norm(nn.Conv2d(32, 32, (3, 9), stride=(1, 2), padding=(1, 4))),
                    weight_norm(nn.Conv2d(32, 32, (3, 3), padding=(1, 1))),
                ]
            )
            self.conv_post = weight_norm(nn.Conv2d(32, 1, (3, 3), padding=(1, 1)))

        def forward(self, x: torch.Tensor) -> tuple[torch.Tensor, list[torch.Tensor]]:
            with torch.amp.autocast(device_type=x.device.type, enabled=False):
                wav = x.squeeze(1).float()
                spec_c = torch.stft(
                    wav,
                    n_fft=self.n_fft,
                    hop_length=self.hop,
                    win_length=self.win,
                    window=self.window,
                    return_complex=True,
                )
                spec = torch.sqrt(spec_c.real.square() + spec_c.imag.square() + 1e-7)
                h = torch.log(spec.clamp(min=1e-5)).unsqueeze(1)
            fmaps: list[torch.Tensor] = []
            for conv in self.convs:
                h = F.leaky_relu(conv(h), 0.1)
                fmaps.append(h)
            h = self.conv_post(h)
            fmaps.append(h)
            return h.flatten(1, -1), fmaps

    class CombinedVocoderDiscriminator(nn.Module):
        def __init__(self):
            super().__init__()
            self.mpds = nn.ModuleList([SubPeriodDiscriminator(p) for p in (2, 3, 5, 7)])
            self.mrds = nn.ModuleList(
                [
                    SubResolutionDiscriminator(512, 128, 512),
                    SubResolutionDiscriminator(1024, 256, 1024),
                    SubResolutionDiscriminator(2048, 512, 2048),
                ]
            )

        def forward(self, wav: torch.Tensor) -> tuple[list[torch.Tensor], list[list[torch.Tensor]]]:
            x = wav.unsqueeze(1) if wav.ndim == 2 else wav
            logits: list[torch.Tensor] = []
            fmaps: list[list[torch.Tensor]] = []
            for sub in list(self.mpds) + list(self.mrds):
                lg, fm = sub(x)
                logits.append(lg)
                fmaps.append(fm)
            return logits, fmaps

    return CombinedVocoderDiscriminator()


# ---------------------------------------------------------------------------
# 8. Frozen Teacher Backend with Built-in Python 3.13 Kokoro Shim (Bypasses `misaki`)
# ---------------------------------------------------------------------------

def _ensure_import(import_name: str, pip_spec: str | None = None) -> None:
    try:
        __import__(import_name)
    except ImportError:
        pkg = pip_spec or import_name
        print(f"[deps] Installing `{pkg}`...", flush=True)
        subprocess.check_call([sys.executable, "-m", "pip", "install", "-q", pkg])


def _import_kokoro_kmodel():
    """Import `kokoro.model.KModel` cleanly on Python 3.13+ (Colab L4) bypassing `misaki`/`KPipeline`.

    Upstream `kokoro/__init__.py` executes `from .pipeline import KPipeline` -> `import misaki`,
    which breaks on Python 3.13 (`spacy`/`thinc` build failures). We install `kokoro>=0.9.4` with
    `--no-deps`, install only model-side deps (`huggingface_hub`, `loguru`, `munch`, `scipy`,
    `transformers`), and shim `kokoro/__init__.py` (or in-memory `sys.modules["kokoro"]` if read-only)
    to `from .model import KModel`.
    """
    for mod_name, pip_spec in (
        ("huggingface_hub", "huggingface_hub"),
        ("loguru", "loguru"),
        ("munch", "munch"),
        ("scipy", "scipy"),
        ("transformers", "transformers"),
    ):
        _ensure_import(mod_name, pip_spec)

    spec = importlib.util.find_spec("kokoro")
    if spec is None or not spec.origin:
        print("[Stage 0] Installing `kokoro==0.9.4` with --no-deps --ignore-requires-python (Python 3.13 misaki-free shim)...", flush=True)
        subprocess.check_call([sys.executable, "-m", "pip", "install", "-q", "--no-deps", "--ignore-requires-python", "kokoro==0.9.4"])
        importlib.invalidate_caches()
        spec = importlib.util.find_spec("kokoro")
    if spec is None or not spec.origin:
        raise RuntimeError("Failed to locate installed `kokoro` package after `--no-deps` install.")

    init_path = pathlib.Path(spec.origin)
    pkg_dir = init_path.parent
    shim_src = (
        "# BEL-471 Python 3.13 Kokoro shim: expose KModel directly, bypassing misaki/KPipeline\n"
        "__version__ = '0.9.4'\n"
        "from .model import KModel\n"
        "__all__ = ['KModel']\n"
    )
    use_mem_shim = False
    try:
        existing = init_path.read_text(encoding="utf-8") if init_path.exists() else ""
        if "pipeline" in existing or "misaki" in existing or "KModel" not in existing:
            init_path.write_text(shim_src, encoding="utf-8")
            print(f"[Stage 0] Applied Python 3.13 misaki-free Kokoro shim -> {init_path}", flush=True)
    except OSError:
        use_mem_shim = True

    for key in [k for k in list(sys.modules.keys()) if k == "kokoro" or k.startswith("kokoro.")]:
        sys.modules.pop(key, None)

    if use_mem_shim:
        pkg = types.ModuleType("kokoro")
        pkg.__path__ = [str(pkg_dir)]
        pkg.__package__ = "kokoro"
        pkg.__version__ = "0.9.4"
        sys.modules["kokoro"] = pkg
        print(f"[Stage 0] Applied in-memory Python 3.13 Kokoro shim for {pkg_dir}", flush=True)

    from kokoro.model import KModel

    return KModel


def _load_kokoro_pytorch_teacher(repo_id: str, voices: tuple[str, ...], device: str, assets_dir: pathlib.Path | None):
    """Load frozen `hexgrad/Kokoro-82M-v1.1-zh` (Apache-2.0) PyTorch `KModel` + voice style packs."""
    import torch

    KModel = _import_kokoro_kmodel()
    from huggingface_hub import hf_hub_download

    weight_file = "kokoro-v1_1-zh.pth" if "v1.1-zh" in repo_id else "kokoro-v1_0.pth"
    local_cfg = (assets_dir / "config.json") if (assets_dir and (assets_dir / "config.json").exists()) else None
    local_pth = (assets_dir / weight_file) if (assets_dir and (assets_dir / weight_file).exists()) else None

    cfg_path = str(local_cfg) if local_cfg else hf_hub_download(repo_id, "config.json")
    pth_path = str(local_pth) if local_pth else hf_hub_download(repo_id, weight_file)
    try:
        model = KModel(repo_id=repo_id, config=cfg_path, model=pth_path).to(device).eval()
    except TypeError:
        cfg_dict = json.loads(pathlib.Path(cfg_path).read_text(encoding="utf-8"))
        model = KModel(repo_id=repo_id, config=cfg_dict, model=pth_path).to(device).eval()

    voice_packs: dict[int, torch.Tensor] = {}
    for vid, vname in enumerate(voices):
        local_vp = (assets_dir / "voices" / f"{vname}.pt") if assets_dir else None
        vp_path = (
            str(local_vp)
            if (local_vp and local_vp.exists())
            else hf_hub_download(repo_id, f"voices/{vname}.pt")
        )
        pack = torch.load(vp_path, map_location=device, weights_only=True).float()
        if pack.ndim == 3:
            pack = pack.squeeze(1)
        voice_packs[vid] = pack

    @torch.inference_mode()
    def synthesize(token_ids: list[int], voice_id: int) -> tuple[torch.Tensor, torch.Tensor]:
        ids_t = torch.tensor([token_ids], dtype=torch.long, device=device)
        pack = voice_packs[voice_id]
        s_idx = min(pack.shape[0] - 1, max(0, len(token_ids) - 2))
        ref_s = pack[s_idx : s_idx + 1]
        out = model.forward_with_tokens(ids_t, ref_s, speed=1.0)
        audio, pred_dur = out[0], out[1]
        return audio.detach().float().reshape(-1), pred_dur.detach().long().reshape(-1)

    print(f"[Stage 0] Loaded PyTorch KModel teacher ({repo_id}) on {device} with voices={voices}", flush=True)
    return synthesize


def _load_kokoro_onnx_teacher(assets_dir: pathlib.Path, device: str):
    """Load frozen Kokoro ONNX (`model.onnx` or `model.int8.onnx`) + `voices.bin` returning `(audio, pred_dur)`."""
    import numpy as np
    import onnxruntime as ort
    import torch

    onnx_path = assets_dir / "model.onnx"
    if not onnx_path.exists():
        onnx_path = assets_dir / "model.int8.onnx"
    voices_path = assets_dir / "voices.bin"
    if not onnx_path.exists() or not voices_path.exists():
        raise FileNotFoundError(f"Expected {onnx_path.name} and voices.bin in {assets_dir}")

    providers = ["CUDAExecutionProvider", "CPUExecutionProvider"] if device == "cuda" else ["CPUExecutionProvider"]
    avail = set(ort.get_available_providers())
    providers = [p for p in providers if p in avail] or ["CPUExecutionProvider"]
    so = ort.SessionOptions()
    so.intra_op_num_threads = 4
    sess = ort.InferenceSession(str(onnx_path), sess_options=so, providers=providers)
    out_names = [o.name for o in sess.get_outputs()]
    if len(out_names) < 2:
        raise RuntimeError(f"ONNX teacher {onnx_path} must expose (audio, pred_dur) outputs; got {out_names}")

    voices = np.fromfile(voices_path, dtype=np.float32).reshape(-1, 510, 256)
    sid_map = {0: 0, 1: (3 if voices.shape[0] > 3 else 1)}

    def synthesize(token_ids: list[int], voice_id: int) -> tuple[torch.Tensor, torch.Tensor]:
        toks = np.array([token_ids], dtype=np.int64)
        s_idx = min(voices.shape[1] - 1, max(0, len(token_ids) - 2))
        style = voices[sid_map[voice_id], s_idx : s_idx + 1].astype(np.float32)
        speed = np.array([1.0], dtype=np.float32)
        audio_np, dur_np = sess.run(out_names[:2], {"tokens": toks, "style": style, "speed": speed})
        return (
            torch.from_numpy(np.asarray(audio_np, dtype=np.float32).reshape(-1)).to(device),
            torch.from_numpy(np.asarray(dur_np, dtype=np.int64).reshape(-1)).to(device),
        )

    print(f"[Stage 0] Loaded ONNX teacher ({onnx_path.name}) via {providers[0]}", flush=True)
    return synthesize


# ---------------------------------------------------------------------------
# 9. Four-Stage Training, Loudness Calibration, ONNX INT8 Export & Self-Audit
# ---------------------------------------------------------------------------

def verify_license_gate(manifest_path: pathlib.Path) -> dict[str, Any]:
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    errors = audit_manifest(manifest)
    if errors:
        raise RuntimeError(f"License gate FAILED on {manifest_path}: {errors}")
    print(f"[GATE] PASS {manifest_path.name} (id={manifest['id']}, target={manifest['target']})", flush=True)
    return manifest


def _load_cached_items(meta_path: pathlib.Path) -> list[dict[str, Any]]:
    import torch

    meta = json.loads(meta_path.read_text(encoding="utf-8"))
    items: list[dict[str, Any]] = []
    for p in meta["shards"]:
        loaded = torch.load(p, map_location="cpu", weights_only=True)
        if isinstance(loaded, list):
            items.extend(loaded)
        else:
            items.append(loaded)
    return items


def _unpack_wav_slice(item: dict[str, Any], start_sample: int, length: int):
    """Fast slice-before-cast waveform loader (avoids casting full 15s int16 utterances to float32)."""
    if "wav_i16" in item:
        raw = item["wav_i16"][start_sample : start_sample + length]
        return raw.float() * (1.0 / 32767.0)
    return item["wav"][start_sample : start_sample + length].float()


def _split_train_val_stratified(
    all_items: list[dict[str, Any]],
    smoke: bool,
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """Stratified train/val split guaranteeing balanced EN, ZH, and MIXED validation items."""
    if smoke or len(all_items) < 48:
        n_val = max(2, min(4, len(all_items) // 4))
        return all_items[n_val:], all_items[:n_val]

    by_bucket: dict[str, list[int]] = {}
    for idx, it in enumerate(all_items):
        b = str(it.get("bucket", "zh_real" if int(it["voice"]) == 1 else "en_real"))
        by_bucket.setdefault(b, []).append(idx)

    val_indices: set[int] = set()
    # Reserve up to 32 items per main bucket (total ~96-112 val items, <2% of 5,800 corpus)
    for b_name, quota in (("zh_real", 32), ("en_real", 32), ("mixed_cs", 36), ("en_num", 12)):
        idxs = by_bucket.get(b_name, [])
        take = min(quota, max(1, len(idxs) // 25)) if idxs else 0
        for idx in idxs[:take]:
            val_indices.add(idx)

    if not val_indices:
        val_indices = set(range(min(64, max(8, len(all_items) // 50))))

    val_items = [all_items[i] for i in sorted(val_indices)]
    train_items = [all_items[i] for i in range(len(all_items)) if i not in val_indices]
    return train_items, val_items


def stage_cache_teacher_features(
    recipe: LangRecipe,
    work_dir: pathlib.Path,
    max_utterances: int,
    min_mixed_cc0: int,
    target_rms_dbfs: float,
    smoke: bool,
    device: str,
    seed: int,
    kokoro_assets_dir: pathlib.Path | None,
    teacher_backend: str,
    bench_json: pathlib.Path | None,
    offline_prompts_only: bool,
) -> pathlib.Path:
    """Stage 0: Extract & cache loudness-calibrated (-25.5 dBFS) teacher durations, log-mel, F0, energy, and 24 kHz audio."""
    import torch
    import torch.nn.functional as F

    cache_dir = work_dir / f"teacher_cache_v2_{recipe.lang}"
    cache_dir.mkdir(parents=True, exist_ok=True)
    meta_path = cache_dir / "shards.json"

    if smoke:
        extractor = build_acoustic_extractor(recipe, device="cpu")
        items: list[dict[str, Any]] = []
        n_items = min(max_utterances, 12)
        buckets = ("en_real", "zh_real", "mixed_cs", "en_num")
        for idx in range(n_items):
            t_len = 20 + (idx % 4) * 6
            bucket = buckets[idx % len(buckets)]
            voice_id = 1 if bucket in ("zh_real", "mixed_cs") else 0
            input_ids = torch.randint(1, recipe.vocab_size, (t_len,), dtype=torch.long)
            input_ids[0] = 0
            input_ids[-1] = 0
            durs = torch.randint(3, 7, (input_ids.numel(),), dtype=torch.long)
            n_frames = int(durs.sum().item())
            t_axis = torch.arange(n_frames * recipe.hop_length, dtype=torch.float32) / recipe.sample_rate
            freq = 160.0 + 30.0 * (idx % 5)
            wav = 0.08 * torch.sin(2.0 * math.pi * freq * t_axis) + 0.03 * torch.sin(6.0 * math.pi * freq * t_axis)
            wav = wav + 0.005 * torch.randn_like(wav)
            wav, _, _, _ = normalize_teacher_waveform(wav, target_rms_dbfs=target_rms_dbfs, peak_ceiling=0.92)
            mel, f0, energy = extractor.extract_all(wav)
            items.append(
                {
                    "input_ids": input_ids,
                    "voice": voice_id,
                    "bucket": bucket,
                    "durations": durs,
                    "mel": mel.to(torch.float16),
                    "f0": f0.to(torch.float16),
                    "energy": energy.to(torch.float16),
                    "wav_i16": (wav.clamp(-1.0, 1.0) * 32767.0).to(torch.int16),
                }
            )
        shard_p = cache_dir / "chunk_0000.pt"
        torch.save(items, shard_p)
        meta_path.write_text(
            json.dumps(
                {
                    "lang": recipe.lang,
                    "smoke": True,
                    "target_rms_dbfs": target_rms_dbfs,
                    "n_items": len(items),
                    "shards": [str(shard_p)],
                },
                indent=2,
            ),
            encoding="utf-8",
        )
        print(f"[Stage 0 smoke] Wrote {len(items)} synthetic loudness-calibrated shards -> {cache_dir}", flush=True)
        return meta_path

    # Reuse existing v2 non-smoke cache if already populated to >= 95% of requested max_utterances
    if meta_path.exists():
        old = json.loads(meta_path.read_text(encoding="utf-8"))
        if (
            not old.get("smoke")
            and int(old.get("n_items", 0)) >= int(max_utterances * 0.95)
            and abs(float(old.get("target_rms_dbfs", -99.0)) - target_rms_dbfs) < 0.3
        ):
            if all(pathlib.Path(p).exists() for p in old.get("shards", [])):
                print(
                    f"[Stage 0] Reusing existing v2 cache ({old['n_items']} items, "
                    f"target={old.get('target_rms_dbfs')} dBFS) at {meta_path}",
                    flush=True,
                )
                return meta_path

    assets_dir = _resolve_kokoro_assets_dir(kokoro_assets_dir)
    if assets_dir is None:
        raise FileNotFoundError(
            "Could not locate Kokoro frontend files (`tokens.txt`, `lexicon-us-en.txt`, `lexicon-zh.txt`). "
            "Pass `--kokoro-assets-dir <dir>` or place them in `eval/colab/bel466/assets/`."
        )
    frontend = MTKokoroFrontEnd(assets_dir)
    print(
        f"[Stage 0] MTKokoroFrontEnd ready from {assets_dir} "
        f"(tokens={len(frontend.tokens)}, en={len(frontend.en_lex)}, zh={len(frontend.zh_lex)})",
        flush=True,
    )

    has_onnx = (assets_dir / "model.onnx").exists() or (assets_dir / "model.int8.onnx").exists()
    use_onnx = (teacher_backend == "onnx") or (teacher_backend == "auto" and device != "cuda" and has_onnx)
    if use_onnx:
        synthesize_fn = _load_kokoro_onnx_teacher(assets_dir, device)
    else:
        synthesize_fn = _load_kokoro_pytorch_teacher(recipe.teacher_repo, recipe.voices, device, assets_dir)

    extractor = build_acoustic_extractor(recipe, device=device)
    raw_rows, corpus_audit = collect_zh_en_v2_texts(
        max_utterances=int(max_utterances * 1.12) + 128,
        min_mixed_cc0=int(min_mixed_cc0 * 1.08),
        seed=seed,
        bench_json=bench_json,
        offline_prompts_only=offline_prompts_only,
    )

    chunk_size = 250
    shard_paths: list[str] = []
    cur_chunk: list[dict[str, Any]] = []
    kept = 0
    skipped = 0
    total_sec = 0.0
    voice_counts = [0 for _ in recipe.voices]
    bucket_kept: dict[str, int] = {}
    rms_in_sum = [0.0 for _ in recipe.voices]
    rms_out_sum = [0.0 for _ in recipe.voices]
    max_peak_seen = 0.0
    t0 = time.time()

    for lang_tag, bucket, txt in raw_rows:
        if kept >= max_utterances:
            break
        res = frontend.phonemize(txt, lang=lang_tag, max_tokens=260)
        if res["voice_id"] == 0 and res["oov_latin"] >= 2 and res["oov_latin"] * 4 >= max(res["total_latin"], 1):
            skipped += 1
            continue
        if not res["chunks"]:
            skipped += 1
            continue
        token_ids = res["chunks"][0]
        if len(token_ids) < 6 or len(token_ids) > 260:
            skipped += 1
            continue
        voice_id = int(res["voice_id"])

        try:
            audio, pred_dur = synthesize_fn(token_ids, voice_id)
        except Exception as exc:
            skipped += 1
            if skipped <= 5:
                print(f"  [Stage 0 warn] teacher synthesis failed on item: {exc}", flush=True)
            continue

        if pred_dur.numel() != len(token_ids) or audio.numel() < recipe.hop_length * 16:
            skipped += 1
            continue
        if not torch.isfinite(audio).all():
            skipped += 1
            continue
        rms_raw = float(torch.sqrt(torch.mean(audio ** 2)).item())
        if rms_raw < 0.004:
            skipped += 1
            continue

        raw_dur = pred_dur.clamp(min=1)
        tick_ratio = round(float(audio.numel()) / max(1.0, float(raw_dur.sum().item() * recipe.hop_length)))
        tick_ratio = max(1, min(4, tick_ratio))
        dur_80hz = (raw_dur * tick_ratio).clamp(min=1, max=64)
        n_frames = int(dur_80hz.sum().item())
        if n_frames < 20 or n_frames > 1400:  # 0.25s .. 17.5s
            skipped += 1
            continue

        target_samples = n_frames * recipe.hop_length
        if audio.numel() < target_samples:
            audio = F.pad(audio, (0, target_samples - audio.numel()))
        elif audio.numel() > target_samples:
            audio = audio[:target_samples]

        # Calibrate teacher target waveform loudness to target_rms_dbfs (-25.5 dBFS) with peak safety 0.92
        audio, _gain, in_db, out_db = normalize_teacher_waveform(
            audio,
            target_rms_dbfs=target_rms_dbfs,
            peak_ceiling=0.92,
            max_gain=3.5,
            min_gain=0.5,
        )
        pk = float(audio.abs().max().item())
        if pk > max_peak_seen:
            max_peak_seen = pk

        mel, f0, energy = extractor.extract_all(audio)
        if mel.shape[-1] != n_frames:
            skipped += 1
            continue

        cur_chunk.append(
            {
                "input_ids": torch.tensor(token_ids, dtype=torch.long),
                "voice": voice_id,
                "bucket": bucket,
                "durations": dur_80hz.cpu(),
                "mel": mel.to(torch.float16).cpu(),
                "f0": f0.to(torch.float16).cpu(),
                "energy": energy.to(torch.float16).cpu(),
                "wav_i16": (audio.clamp(-1.0, 1.0) * 32767.0).to(torch.int16).cpu(),
            }
        )
        kept += 1
        voice_counts[voice_id] += 1
        bucket_kept[bucket] = bucket_kept.get(bucket, 0) + 1
        rms_in_sum[voice_id] += in_db
        rms_out_sum[voice_id] += out_db
        total_sec += target_samples / recipe.sample_rate

        if len(cur_chunk) >= chunk_size:
            sp = cache_dir / f"chunk_{len(shard_paths):04d}.pt"
            torch.save(cur_chunk, sp)
            shard_paths.append(str(sp))
            cur_chunk = []

        if kept % 500 == 0 or kept == max_utterances:
            el = max(time.time() - t0, 1e-3)
            print(
                f"  [Stage 0] cached {kept}/{max_utterances} (skipped={skipped}) | "
                f"audio={total_sec / 60.0:.1f}min | voices={voice_counts} | buckets={bucket_kept} | "
                f"rate={kept / el:.1f} utt/s (RTF={el / max(total_sec, 1e-3):.4f})",
                flush=True,
            )

    if cur_chunk:
        sp = cache_dir / f"chunk_{len(shard_paths):04d}.pt"
        torch.save(cur_chunk, sp)
        shard_paths.append(str(sp))

    if kept == 0:
        raise RuntimeError("Stage 0 failed to synthesize any valid teacher utterances!")

    rms_stats = {
        recipe.voices[v]: {
            "count": voice_counts[v],
            "meanInputRmsDb": round(rms_in_sum[v] / max(1, voice_counts[v]), 2),
            "meanCalibratedRmsDb": round(rms_out_sum[v] / max(1, voice_counts[v]), 2),
        }
        for v in range(len(recipe.voices))
    }

    meta_path.write_text(
        json.dumps(
            {
                "lang": recipe.lang,
                "smoke": False,
                "teacher": recipe.teacher_repo,
                "target_rms_dbfs": target_rms_dbfs,
                "max_peak_calibrated": round(max_peak_seen, 4),
                "n_items": kept,
                "audio_hours": round(total_sec / 3600.0, 3),
                "voice_counts": voice_counts,
                "bucket_counts": bucket_kept,
                "teacher_rms_calibration": rms_stats,
                "corpus_audit": corpus_audit,
                "shards": shard_paths,
            },
            indent=2,
            ensure_ascii=False,
        ),
        encoding="utf-8",
    )
    print(
        f"[Stage 0] Done: {kept} utterances ({total_sec / 3600.0:.2f}h 24 kHz audio, "
        f"rms={rms_stats}, peakMax={max_peak_seen:.3f}) in {time.time() - t0:.1f}s -> {meta_path}",
        flush=True,
    )
    return meta_path


def _cosine_lr_lambda(step: int, total_steps: int, warmup_steps: int, min_ratio: float = 0.02) -> float:
    if step < warmup_steps:
        return float(step + 1) / float(max(1, warmup_steps))
    prog = float(step - warmup_steps) / float(max(1, total_steps - warmup_steps))
    prog = min(1.0, max(0.0, prog))
    return min_ratio + 0.5 * (1.0 - min_ratio) * (1.0 + math.cos(math.pi * prog))


def stage_train_text_side(
    recipe: LangRecipe,
    meta_path: pathlib.Path,
    run: ResumableRun,
    steps: int,
    batch_size: int,
    lr: float,
    device: str,
    smoke: bool,
) -> pathlib.Path:
    """Stage 1: Length-bucketed GPU-batched distillation of TextSideStudent with HF-weighted & delta Mel L1."""
    import torch
    import torch.nn.functional as F

    if device == "cuda":
        torch.backends.cuda.matmul.allow_tf32 = True
        torch.backends.cudnn.allow_tf32 = True

    text_side, _, _ = build_student_models(recipe)
    text_side.to(device)
    n_params = sum(p.numel() for p in text_side.parameters())
    print(f"[Stage 1] TextSideStudent ({recipe.lang}): {n_params / 1e6:.2f}M params on {device}", flush=True)

    all_items = _load_cached_items(meta_path)
    train_items, val_items = _split_train_val_stratified(all_items, smoke=smoke)
    bs = min(batch_size, len(train_items))

    # Gentle upper-mel emphasis (bins 45..79 ~= 3.2-12 kHz) for crisp EN consonants inside ZH+EN code-switching
    mel_bin_w = torch.ones((1, recipe.n_mels, 1), dtype=torch.float32, device=device)
    hi_start = 44
    mel_bin_w[0, hi_start:, 0] = torch.linspace(1.0, 1.35, recipe.n_mels - hi_start, device=device)
    mel_bin_w = mel_bin_w / mel_bin_w.mean()

    opt = torch.optim.AdamW(text_side.parameters(), lr=lr, betas=(0.9, 0.98), weight_decay=1e-2)
    warmup = min(400, max(1, steps // 20))
    sched = torch.optim.lr_scheduler.LambdaLR(opt, lr_lambda=lambda s: _cosine_lr_lambda(s, steps, warmup, min_ratio=0.02))

    use_amp = (device == "cuda") and not smoke
    amp_dtype = torch.bfloat16 if (use_amp and torch.cuda.get_device_capability()[0] >= 8) else torch.float16
    scaler = torch.amp.GradScaler("cuda", enabled=(use_amp and amp_dtype == torch.float16))

    ckpt_path = run.work_dir / f"text_side_{recipe.lang}.pt"
    resume_path = run.work_dir / f"text_side_resume_{recipe.lang}.pt"
    state = run.load_state()
    start_step = 0
    best_val = float("inf")
    if resume_path.exists() and not smoke:
        ck = torch.load(resume_path, map_location=device, weights_only=True)
        text_side.load_state_dict(ck["model"])
        opt.load_state_dict(ck["opt"])
        sched.load_state_dict(ck["sched"])
        start_step = int(ck.get("step", 0))
        best_val = float(ck.get("best_val", float("inf")))
        print(f"  [Stage 1] Resumed from step {start_step}/{steps} (best_val={best_val:.4f})", flush=True)
    elif ckpt_path.exists() and not smoke:
        text_side.load_state_dict(torch.load(ckpt_path, map_location=device, weights_only=True))

    def collate_batch(batch: list[dict[str, Any]]):
        t_lens = [int(it["input_ids"].numel()) for it in batch]
        f_lens = [int(it["mel"].shape[-1]) for it in batch]
        max_t = max(t_lens)
        max_f = max(f_lens)
        bsz = len(batch)

        ids = torch.zeros((bsz, max_t), dtype=torch.long)
        durs = torch.ones((bsz, max_t), dtype=torch.long)
        t_mask = torch.zeros((bsz, max_t), dtype=torch.bool)
        voices = torch.zeros((bsz,), dtype=torch.long)
        mels = torch.zeros((bsz, recipe.n_mels, max_f), dtype=torch.float32)
        f0s = torch.zeros((bsz, 1, max_f), dtype=torch.float32)
        ens = torch.zeros((bsz, 1, max_f), dtype=torch.float32)
        f_mask = torch.zeros((bsz, 1, max_f), dtype=torch.float32)

        for b, it in enumerate(batch):
            tl, fl = t_lens[b], f_lens[b]
            ids[b, :tl] = it["input_ids"]
            durs[b, :tl] = it["durations"]
            t_mask[b, :tl] = True
            voices[b] = int(it["voice"])
            mels[b, :, :fl] = it["mel"].float()
            f0s[b, :, :fl] = it["f0"].float()
            ens[b, :, :fl] = it["energy"].float()
            f_mask[b, :, :fl] = 1.0

        return (
            ids.to(device, non_blocking=True),
            durs.to(device, non_blocking=True),
            t_mask.to(device, non_blocking=True),
            torch.tensor(t_lens, dtype=torch.long, device=device),
            voices.to(device, non_blocking=True),
            mels.to(device, non_blocking=True),
            f0s.to(device, non_blocking=True),
            ens.to(device, non_blocking=True),
            f_mask.to(device, non_blocking=True),
            max_f,
        )

    def masked_l1(pred: torch.Tensor, target: torch.Tensor, mask: torch.Tensor, weight: torch.Tensor | None = None) -> torch.Tensor:
        diff = (pred.float() - target.float()).abs()
        if weight is not None:
            diff = diff * weight
        diff = diff * mask.float()
        denom = mask.float().sum() * (pred.numel() / max(mask.numel(), 1))
        return diff.sum() / denom.clamp(min=1.0)

    val_by_group: dict[str, list[dict[str, Any]]] = {
        "all": val_items,
        "zh": [it for it in val_items if it.get("bucket") == "zh_real"],
        "en": [it for it in val_items if it.get("bucket") in ("en_real", "en_num")],
        "mix": [it for it in val_items if it.get("bucket") == "mixed_cs"],
    }

    @torch.no_grad()
    def evaluate_subset(sub: list[dict[str, Any]]) -> tuple[float, float]:
        if not sub:
            return 0.0, 0.0
        ids, durs, t_mask, t_lens, voices, mels, _f0s, _ens, f_mask, max_f = collate_batch(sub)
        with torch.amp.autocast(device_type=device, dtype=amp_dtype, enabled=use_amp):
            h, pred_log_dur = text_side.forward_encoded(ids, voices, padding_mask=~t_mask)
            frame_h = text_side.length_regulate_batch(h, durs, t_lens, max_f)
            mel_ref, _, _, _ = text_side.forward_frames(frame_h)
        with torch.amp.autocast(device_type=device, enabled=False):
            dur_l1 = masked_l1(pred_log_dur, torch.log(durs.float().clamp(min=1.0)), t_mask.float())
            mel_l1 = masked_l1(mel_ref, mels, f_mask)
        return float(mel_l1.item()), float(dur_l1.item())

    @torch.no_grad()
    def evaluate() -> dict[str, float]:
        text_side.eval()
        v_all, v_dur = evaluate_subset(val_by_group["all"])
        v_zh, _ = evaluate_subset(val_by_group["zh"])
        v_en, _ = evaluate_subset(val_by_group["en"])
        v_mix, _ = evaluate_subset(val_by_group["mix"])
        text_side.train()
        return {"all": v_all, "dur": v_dur, "zh": v_zh, "en": v_en, "mix": v_mix}

    # Length-bucketed mega-batch generator (~40% less padding waste on Stage 1!)
    rng = random.Random(42 + start_step)
    batch_queue: list[list[dict[str, Any]]] = []

    def next_bucketed_batch() -> list[dict[str, Any]]:
        if not batch_queue:
            mega_mult = 8 if len(train_items) >= bs * 8 else 1
            pool = [train_items[rng.randrange(len(train_items))] for _ in range(bs * mega_mult)]
            if mega_mult > 1:
                pool.sort(key=lambda it: int(it["mel"].shape[-1]))
                chunks = [pool[i : i + bs] for i in range(0, len(pool), bs)]
                rng.shuffle(chunks)
                batch_queue.extend(chunks)
            else:
                batch_queue.append(pool)
        return batch_queue.pop()

    t0 = time.time()
    last_loss = 0.0
    last_val_metrics: dict[str, float] = {}
    nan_skips = 0
    text_side.train()

    for step in range(start_step + 1, steps + 1):
        batch = next_bucketed_batch()
        ids, durs, t_mask, t_lens, voices, mels, f0s, ens, f_mask, max_f = collate_batch(batch)

        # Scheduled prosody teacher forcing: 100% first 45%, linear decay to 0% by 78% of steps
        tf_prob = max(0.0, min(1.0, (0.78 - step / max(1, steps)) / 0.33))
        use_gt_prosody = (not smoke) and (rng.random() < tf_prob)

        with torch.amp.autocast(device_type=device, dtype=amp_dtype, enabled=use_amp):
            h, pred_log_dur = text_side.forward_encoded(ids, voices, padding_mask=~t_mask)
            frame_h = text_side.length_regulate_batch(h, durs, t_lens, max_f)
            mel_ref, mel_coarse, pred_f0, pred_en = text_side.forward_frames(
                frame_h,
                gt_f0=f0s if use_gt_prosody else None,
                gt_energy=ens if use_gt_prosody else None,
            )

        # Compute all Stage 1 losses strictly in FP32
        with torch.amp.autocast(device_type=device, enabled=False):
            t_mask_f = t_mask.float()
            dur_loss = masked_l1(pred_log_dur, torch.log(durs.float().clamp(min=1.0)), t_mask_f)
            pred_tot = (torch.exp(pred_log_dur.float().clamp(min=-2.0, max=4.2)) * t_mask_f).sum(dim=-1)
            gt_tot = (durs.float() * t_mask_f).sum(dim=-1)
            tot_dur_loss = F.l1_loss(torch.log(pred_tot.clamp(min=1.0)), torch.log(gt_tot.clamp(min=1.0)))

            f0_loss = masked_l1(pred_f0, f0s, f_mask)
            en_loss = masked_l1(pred_en, ens, f_mask)
            mel_c_loss = masked_l1(mel_coarse, mels, f_mask, weight=mel_bin_w)
            mel_r_loss = masked_l1(mel_ref, mels, f_mask, weight=mel_bin_w)

            # Temporal delta-mel L1 sharpens rapid ZH<->EN consonant transitions
            if max_f >= 2:
                d_mask = f_mask[:, :, 1:] * f_mask[:, :, :-1]
                delta_mel_loss = masked_l1(
                    mel_ref[:, :, 1:] - mel_ref[:, :, :-1],
                    mels[:, :, 1:] - mels[:, :, :-1],
                    d_mask,
                    weight=mel_bin_w,
                )
            else:
                delta_mel_loss = mel_r_loss.new_tensor(0.0)

            loss = dur_loss + 0.1 * tot_dur_loss + f0_loss + en_loss + mel_c_loss + 2.0 * mel_r_loss + 0.35 * delta_mel_loss

        if not torch.isfinite(loss):
            nan_skips += 1
            opt.zero_grad(set_to_none=True)
            print(f"  [Stage 1 warn] Non-finite loss at step {step}; skipped (total nan_skips={nan_skips})", flush=True)
            continue

        opt.zero_grad(set_to_none=True)
        if scaler.is_enabled():
            scaler.scale(loss).backward()
            scaler.unscale_(opt)
            torch.nn.utils.clip_grad_norm_(text_side.parameters(), 1.0)
            scaler.step(opt)
            scaler.update()
        else:
            loss.backward()
            torch.nn.utils.clip_grad_norm_(text_side.parameters(), 1.0)
            opt.step()
        sched.step()
        last_loss = float(loss.item())

        log_every = max(1, steps // 12) if not smoke else max(1, steps // 2)
        if step == 1 or step % log_every == 0 or step == steps:
            vm = evaluate()
            last_val_metrics = vm
            el = time.time() - t0
            print(
                f"  [Stage 1 step {step:5d}/{steps}] loss={last_loss:.4f} "
                f"(dur={dur_loss.item():.3f} mel={mel_r_loss.item():.3f} dmel={delta_mel_loss.item():.3f}) "
                f"val[all={vm['all']:.4f} zh={vm['zh']:.4f} en={vm['en']:.4f} mix={vm['mix']:.4f} dur={vm['dur']:.4f}] "
                f"lr={sched.get_last_lr()[0]:.2e} t={el:.1f}s",
                flush=True,
            )
            # Track best checkpoint by balanced overall + MIXED validation Mel L1
            score = 0.5 * vm["all"] + 0.5 * (vm["mix"] if vm["mix"] > 0 else vm["all"])
            if score < best_val:
                best_val = score
                torch.save(text_side.state_dict(), ckpt_path)
            if not smoke and (step % max(1000, log_every) == 0 or step == steps):
                torch.save(
                    {
                        "model": text_side.state_dict(),
                        "opt": opt.state_dict(),
                        "sched": sched.state_dict(),
                        "step": step,
                        "best_val": best_val,
                    },
                    resume_path,
                )
                state["stage1Step"] = step
                state["stage1Loss"] = round(last_loss, 5)
                state["stage1ValMelL1"] = round(vm["all"], 5)
                state["stage1ValMixMelL1"] = round(vm["mix"], 5)
                state["stage1NanSkips"] = nan_skips
                run.save_state(state, sync_files=[ckpt_path])

    if not ckpt_path.exists():
        torch.save(text_side.state_dict(), ckpt_path)
    state["stage1Loss"] = round(last_loss, 5)
    state["stage1ValMelL1"] = round(last_val_metrics.get("all", best_val), 5)
    state["stage1ValMixMelL1"] = round(last_val_metrics.get("mix", 0.0), 5)
    state["stage1NanSkips"] = nan_skips
    run.save_state(state, sync_files=[ckpt_path])
    return ckpt_path


def _precompute_stage1_predicted_acoustics(
    recipe: LangRecipe,
    text_ckpt: pathlib.Path,
    items: list[dict[str, Any]],
    device: str,
    amp_dtype,
    use_amp: bool,
    batch_size: int = 64,
) -> list[tuple[Any, Any, Any]]:
    """Precompute frozen Stage-1 predicted (mel, f0, energy) in fp16 CPU once (~8-12s on L4).

    Eliminates per-step Stage-1 forward passes & GPU->CPU sync stalls during Stage 2b fine-tuning!
    """
    import torch

    t0 = time.time()
    ts, _, _ = build_student_models(recipe)
    ts.load_state_dict(torch.load(text_ckpt, map_location=device, weights_only=True))
    ts.to(device).eval()

    preds: list[tuple[torch.Tensor, torch.Tensor, torch.Tensor] | None] = [None] * len(items)
    order = sorted(range(len(items)), key=lambda i: int(items[i]["mel"].shape[-1]))

    with torch.inference_mode():
        for start in range(0, len(order), batch_size):
            idxs = order[start : start + batch_size]
            bsz = len(idxs)
            t_lens = [int(items[i]["input_ids"].numel()) for i in idxs]
            f_lens = [int(items[i]["mel"].shape[-1]) for i in idxs]
            max_t, max_f = max(t_lens), max(f_lens)

            ids_b = torch.zeros((bsz, max_t), dtype=torch.long, device=device)
            dur_b = torch.ones((bsz, max_t), dtype=torch.long, device=device)
            t_mask_b = torch.zeros((bsz, max_t), dtype=torch.bool, device=device)
            v_b = torch.tensor([int(items[i]["voice"]) for i in idxs], dtype=torch.long, device=device)

            for b, idx in enumerate(idxs):
                tl = t_lens[b]
                ids_b[b, :tl] = items[idx]["input_ids"].to(device, non_blocking=True)
                dur_b[b, :tl] = items[idx]["durations"].to(device, non_blocking=True)
                t_mask_b[b, :tl] = True

            with torch.amp.autocast(device_type=device, dtype=amp_dtype, enabled=use_amp):
                h_b, _ = ts.forward_encoded(ids_b, v_b, padding_mask=~t_mask_b)
                fh_b = ts.length_regulate_batch(h_b, dur_b, torch.tensor(t_lens, device=device), max_f)
                pm_b, _, pf0_b, pen_b = ts.forward_frames(fh_b)

            pm_cpu = pm_b.to(torch.float16).cpu()
            pf0_cpu = pf0_b.to(torch.float16).cpu()
            pen_cpu = pen_b.to(torch.float16).cpu()
            for b, idx in enumerate(idxs):
                fl = f_lens[b]
                preds[idx] = (
                    pm_cpu[b, :, :fl].clone(),
                    pf0_cpu[b, :, :fl].clone(),
                    pen_cpu[b, :, :fl].clone(),
                )

    del ts
    if device == "cuda":
        torch.cuda.empty_cache()
    print(f"  [Stage 2] Precomputed Stage-1 predicted acoustics for {len(items)} items in {time.time() - t0:.1f}s", flush=True)
    return preds  # type: ignore[return-value]


def stage_train_decoder(
    recipe: LangRecipe,
    meta_path: pathlib.Path,
    text_ckpt: pathlib.Path | None,
    run: ResumableRun,
    steps: int,
    batch_size: int,
    seg_frames: int,
    gan_warmup_steps: int,
    finetune_start_frac: float,
    hf_weight: float,
    lr: float,
    device: str,
    smoke: bool,
) -> pathlib.Path:
    """Stage 2 + Extended Stage 2b Fine-Tune: Zero-NaN FP32 Mel + 4-scale MR-STFT + 4-11 kHz HF + RMS + GAN."""
    import torch
    import torch.nn.functional as F

    if device == "cuda":
        torch.backends.cuda.matmul.allow_tf32 = True
        torch.backends.cudnn.allow_tf32 = True
        torch.backends.cudnn.benchmark = True

    _, decoder, _ = build_student_models(recipe)
    decoder.to(device)
    disc = build_vocoder_discriminators().to(device)
    extractor = build_acoustic_extractor(recipe, device=device)
    stft_hf_criterion = build_mr_stft_hf_loss(sample_rate=recipe.sample_rate, hf_low_hz=4000.0, hf_high_hz=11000.0).to(device)

    n_params = sum(p.numel() for p in decoder.parameters())
    d_params = sum(p.numel() for p in disc.parameters())
    print(
        f"[Stage 2] LowRamVocosDecoder ({recipe.lang}): {n_params / 1e6:.2f}M params "
        f"(+ {d_params / 1e6:.2f}M train-only MPD+MRD disc) on {device}, "
        f"seg={seg_frames}f ({seg_frames * recipe.hop_length / recipe.sample_rate:.2f}s), "
        f"steps={steps} (warmup={gan_warmup_steps}, finetune_start={int(steps * finetune_start_frac)})",
        flush=True,
    )

    all_items = _load_cached_items(meta_path)
    train_items, _ = _split_train_val_stratified(all_items, smoke=smoke)
    if len(train_items) < batch_size:
        train_items = all_items
    bs = min(batch_size, len(train_items))
    seg_samples = seg_frames * recipe.hop_length

    use_amp = (device == "cuda") and not smoke
    amp_dtype = torch.bfloat16 if (use_amp and torch.cuda.get_device_capability()[0] >= 8) else torch.float16

    pred_cache: list[tuple[Any, Any, Any]] | None = None
    if text_ckpt is not None and text_ckpt.exists() and not smoke:
        pred_cache = _precompute_stage1_predicted_acoustics(
            recipe=recipe,
            text_ckpt=text_ckpt,
            items=train_items,
            device=device,
            amp_dtype=amp_dtype,
            use_amp=use_amp,
        )

    opt_g = torch.optim.AdamW(decoder.parameters(), lr=lr, betas=(0.8, 0.9), weight_decay=1e-2)
    opt_d = torch.optim.AdamW(disc.parameters(), lr=lr, betas=(0.8, 0.9), weight_decay=1e-2)
    warmup = min(500, max(1, steps // 25))
    gan_total = max(1, steps - gan_warmup_steps)
    sched_g = torch.optim.lr_scheduler.LambdaLR(opt_g, lr_lambda=lambda s: _cosine_lr_lambda(s, steps, warmup, min_ratio=0.02))
    sched_d = torch.optim.lr_scheduler.LambdaLR(
        opt_d, lr_lambda=lambda s: _cosine_lr_lambda(s, gan_total, min(200, max(1, gan_total // 20)), min_ratio=0.02)
    )

    scaler_g = torch.amp.GradScaler("cuda", enabled=(use_amp and amp_dtype == torch.float16))
    scaler_d = torch.amp.GradScaler("cuda", enabled=(use_amp and amp_dtype == torch.float16))

    ckpt_path = run.work_dir / f"decoder_{recipe.lang}.pt"
    resume_path = run.work_dir / f"decoder_resume_{recipe.lang}.pt"
    state = run.load_state()
    start_step = 0
    if resume_path.exists() and not smoke:
        ck = torch.load(resume_path, map_location=device, weights_only=True)
        decoder.load_state_dict(ck["decoder"])
        disc.load_state_dict(ck["disc"])
        opt_g.load_state_dict(ck["opt_g"])
        opt_d.load_state_dict(ck["opt_d"])
        sched_g.load_state_dict(ck["sched_g"])
        sched_d.load_state_dict(ck["sched_d"])
        start_step = int(ck.get("step", 0))
        print(f"  [Stage 2] Resumed from step {start_step}/{steps}", flush=True)
    elif ckpt_path.exists() and not smoke:
        decoder.load_state_dict(torch.load(ckpt_path, map_location=device, weights_only=True))

    rng = random.Random(100 + start_step)
    silence_log = math.log(1e-5)

    def sample_slice_batch(use_pred_mel: bool = False):
        # Initialize short-clip padding to true silence log(1e-5), never 0.0!
        mels = torch.full((bs, recipe.n_mels, seg_frames), silence_log, dtype=torch.float32)
        f0s = torch.zeros((bs, 1, seg_frames), dtype=torch.float32)
        ens = torch.full((bs, 1, seg_frames), silence_log, dtype=torch.float32)
        wavs = torch.zeros((bs, seg_samples), dtype=torch.float32)
        voices = torch.zeros((bs,), dtype=torch.long)

        for b in range(bs):
            idx = rng.randrange(len(train_items))
            it = train_items[idx]
            if use_pred_mel and pred_cache is not None and (b % 2 == 0):
                m_src, f0_src, en_src = pred_cache[idx]
            else:
                m_src, f0_src, en_src = it["mel"], it["f0"], it["energy"]

            voices[b] = int(it["voice"])
            fl = int(m_src.shape[-1])
            if fl >= seg_frames:
                st = rng.randint(0, fl - seg_frames)
                mels[b] = m_src[:, st : st + seg_frames].float()
                f0s[b] = f0_src[:, st : st + seg_frames].float()
                ens[b] = en_src[:, st : st + seg_frames].float()
                ws = st * recipe.hop_length
                seg_w = _unpack_wav_slice(it, ws, seg_samples)
                wavs[b, : seg_w.numel()] = seg_w
            else:
                mels[b, :, :fl] = m_src.float()
                f0s[b, :, :fl] = f0_src.float()
                ens[b, :, :fl] = en_src.float()
                seg_w = _unpack_wav_slice(it, 0, seg_samples)
                wavs[b, : seg_w.numel()] = seg_w

        return (
            mels.to(device, non_blocking=True),
            f0s.to(device, non_blocking=True),
            ens.to(device, non_blocking=True),
            voices.to(device, non_blocking=True),
            wavs.to(device, non_blocking=True),
        )

    decoder.train()
    disc.train()
    t0 = time.time()
    last_mel_l1 = 0.0
    last_stft = 0.0
    last_hf = 0.0
    last_rms = 0.0
    last_g_loss = 0.0
    last_d_loss = 0.0
    nan_skips = 0
    finetune_start = int(steps * finetune_start_frac)

    for step in range(start_step + 1, steps + 1):
        use_gan = step > gan_warmup_steps
        in_finetune = step > finetune_start
        gt_mel, gt_f0, gt_en, voices, gt_wav = sample_slice_batch(use_pred_mel=(in_finetune and pred_cache is not None))

        with torch.amp.autocast(device_type=device, dtype=amp_dtype, enabled=use_amp):
            pred_wav = decoder(gt_mel, gt_f0, gt_en, voices)

        real_fmaps_detached: list[list[torch.Tensor]] | None = None

        # 1. Discriminator step (active after warmup; save detached FP32 real_fmaps to avoid redundant D pass)
        if use_gan:
            opt_d.zero_grad(set_to_none=True)
            with torch.amp.autocast(device_type=device, dtype=amp_dtype, enabled=use_amp):
                real_logits, real_fmaps_raw = disc(gt_wav)
                fake_logits_d, _ = disc(pred_wav.detach())
            real_fmaps_detached = [[rf.detach().float() for rf in sub] for sub in real_fmaps_raw]
            with torch.amp.autocast(device_type=device, enabled=False):
                loss_d = sum(
                    torch.mean(F.relu(1.0 - rl.float())) + torch.mean(F.relu(1.0 + fl.float()))
                    for rl, fl in zip(real_logits, fake_logits_d)
                ) / len(real_logits)
            if torch.isfinite(loss_d):
                if scaler_d.is_enabled():
                    scaler_d.scale(loss_d).backward()
                    scaler_d.unscale_(opt_d)
                    torch.nn.utils.clip_grad_norm_(disc.parameters(), 5.0)
                    scaler_d.step(opt_d)
                    scaler_d.update()
                else:
                    loss_d.backward()
                    torch.nn.utils.clip_grad_norm_(disc.parameters(), 5.0)
                    opt_d.step()
                sched_d.step()
                last_d_loss = float(loss_d.item())
            else:
                nan_skips += 1
                opt_d.zero_grad(set_to_none=True)

        # 2. Generator step: strictly FP32 acoustic/spectral/HF/RMS/GAN losses (zero NaN!)
        opt_g.zero_grad(set_to_none=True)

        # Gentle ramp for 4-11 kHz HF emphasis (0 -> hf_weight over steps 500..1500; 1.25x during Stage 2b polish)
        if smoke:
            cur_hf_w = hf_weight
        elif step < 500:
            cur_hf_w = 0.0
        elif step < 1500:
            cur_hf_w = hf_weight * ((step - 500) / 1000.0)
        elif in_finetune:
            cur_hf_w = hf_weight * 1.25
        else:
            cur_hf_w = hf_weight

        cur_stft_w = 7.5 if in_finetune else 6.0
        # Gently taper adversarial noise during Stage 2b fine-tune (1.0 -> 0.5) while keeping FM + spectral strong
        if in_finetune and steps > finetune_start:
            ft_prog = min(1.0, (step - finetune_start) / float(max(1, steps - finetune_start)))
            cur_adv_w = 1.0 - 0.5 * ft_prog
        else:
            cur_adv_w = 1.0

        fake_logits_g = None
        fake_fmaps_g = None
        if use_gan:
            for p in disc.parameters():
                p.requires_grad_(False)
            with torch.amp.autocast(device_type=device, dtype=amp_dtype, enabled=use_amp):
                fake_logits_g, fake_fmaps_g = disc(pred_wav)

        with torch.amp.autocast(device_type=device, enabled=False):
            pred_f32 = pred_wav.float()
            gt_f32 = gt_wav.float()
            pred_mel = extractor.log_mel(pred_f32)
            target_mel_from_wav = extractor.log_mel(gt_f32)
            loss_mel = F.l1_loss(pred_mel, target_mel_from_wav)
            loss_stft, loss_hf = stft_hf_criterion(pred_f32, gt_f32)
            loss_rms = compute_rms_loudness_loss(pred_f32, gt_f32)

            loss_g = 45.0 * loss_mel + cur_stft_w * loss_stft + cur_hf_w * loss_hf + 1.5 * loss_rms

            if use_gan and fake_logits_g is not None and fake_fmaps_g is not None and real_fmaps_detached is not None:
                loss_adv = sum(torch.mean(F.relu(1.0 - fl.float())) for fl in fake_logits_g) / len(fake_logits_g)
                loss_fm = pred_f32.new_tensor(0.0)
                n_fm = 0
                for r_sub, f_sub in zip(real_fmaps_detached, fake_fmaps_g):
                    for rf, ff in zip(r_sub, f_sub):
                        loss_fm = loss_fm + F.l1_loss(ff.float(), rf)
                        n_fm += 1
                loss_fm = loss_fm / max(1, n_fm)
                loss_g = loss_g + cur_adv_w * loss_adv + 2.0 * loss_fm

        if not torch.isfinite(loss_g):
            nan_skips += 1
            opt_g.zero_grad(set_to_none=True)
            if use_gan:
                for p in disc.parameters():
                    p.requires_grad_(True)
            print(f"  [Stage 2 warn] Non-finite G loss at step {step}; skipped (total nan_skips={nan_skips})", flush=True)
            continue

        if scaler_g.is_enabled():
            scaler_g.scale(loss_g).backward()
            scaler_g.unscale_(opt_g)
            torch.nn.utils.clip_grad_norm_(decoder.parameters(), 5.0)
            scaler_g.step(opt_g)
            scaler_g.update()
        else:
            loss_g.backward()
            torch.nn.utils.clip_grad_norm_(decoder.parameters(), 5.0)
            opt_g.step()

        if use_gan:
            for p in disc.parameters():
                p.requires_grad_(True)

        sched_g.step()
        last_mel_l1 = float(loss_mel.item())
        last_stft = float(loss_stft.item())
        last_hf = float(loss_hf.item())
        last_rms = float(loss_rms.item())
        last_g_loss = float(loss_g.item())

        log_every = max(1, steps // 16) if not smoke else max(1, steps // 2)
        if step == 1 or step % log_every == 0 or step == steps:
            el = time.time() - t0
            rate = (step - start_step) / max(el, 1e-3)
            eta_min = (steps - step) / max(rate, 1e-3) / 60.0
            phase_tag = "ft2b" if in_finetune else ("gan" if use_gan else "warmup")
            print(
                f"  [Stage 2 step {step:5d}/{steps} {phase_tag:6s}] "
                f"mel={last_mel_l1:.4f} stft={last_stft:.3f} hf={last_hf:.3f} rms={last_rms:.3f} "
                f"g={last_g_loss:.3f} d={last_d_loss:.3f} lr={sched_g.get_last_lr()[0]:.2e} "
                f"({rate:.1f} it/s, eta={eta_min:.1f}m)",
                flush=True,
            )

        if not smoke and (step % 2000 == 0 or step == steps):
            torch.save(decoder.state_dict(), ckpt_path)
            torch.save(
                {
                    "decoder": decoder.state_dict(),
                    "disc": disc.state_dict(),
                    "opt_g": opt_g.state_dict(),
                    "opt_d": opt_d.state_dict(),
                    "sched_g": sched_g.state_dict(),
                    "sched_d": sched_d.state_dict(),
                    "step": step,
                },
                resume_path,
            )
            state["stage2Step"] = step
            state["stage2MelL1"] = round(last_mel_l1, 5)
            state["stage2Stft"] = round(last_stft, 5)
            state["stage2HfLoss"] = round(last_hf, 5)
            state["stage2RmsLoss"] = round(last_rms, 5)
            state["stage2GLoss"] = round(last_g_loss, 5)
            state["stage2NanSkips"] = nan_skips
            run.save_state(state, sync_files=[ckpt_path])

    torch.save(decoder.state_dict(), ckpt_path)
    state["stage2MelL1"] = round(last_mel_l1, 5)
    state["stage2Stft"] = round(last_stft, 5)
    state["stage2HfLoss"] = round(last_hf, 5)
    state["stage2RmsLoss"] = round(last_rms, 5)
    state["stage2GLoss"] = round(last_g_loss, 5)
    state["stage2NanSkips"] = nan_skips
    run.save_state(state, sync_files=[ckpt_path])
    return ckpt_path


def _write_wav_16bit(path: pathlib.Path, samples_f32, sample_rate: int = 24000) -> None:
    import numpy as np

    pcm = np.clip(np.asarray(samples_f32, dtype=np.float32).reshape(-1), -1.0, 1.0)
    pcm_i16 = (pcm * 32767.0).astype("<i2")
    with wave.open(str(path), "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sample_rate)
        wf.writeframes(pcm_i16.tobytes())


def _measure_wav_array_stats(samples_f32, sample_rate: int = 24000) -> dict[str, Any]:
    """Compute exact RMS dBFS, peak, and 16-bit clipped sample count (aligned with `run_phase3_verify.py`)."""
    import numpy as np

    arr = np.asarray(samples_f32, dtype=np.float32).reshape(-1)
    if arr.size == 0:
        return {"samples": 0, "durSec": 0.0, "rmsDb": -120.0, "peak": 0.0, "clippedSamples": 0}
    pcm_i16 = (np.clip(arr, -1.0, 1.0) * 32767.0).astype(np.int16)
    floats = pcm_i16.astype(np.float64) / 32768.0
    rms = float(np.sqrt(np.mean(floats * floats)))
    rms_db = 20.0 * math.log10(max(rms, 1e-9))
    peak = float(np.max(np.abs(floats)))
    clipped = int(np.sum(np.abs(pcm_i16) >= 32766))
    return {
        "samples": int(arr.size),
        "durSec": round(float(arr.size) / sample_rate, 3),
        "rmsDb": round(rms_db, 2),
        "peak": round(peak, 4),
        "clippedSamples": clipped,
    }


def _calibrate_per_voice_gain(
    text_side,
    decoder,
    unified_cls,
    recipe: LangRecipe,
    meta_path: pathlib.Path | None,
    target_rms_dbfs: float,
    smoke: bool,
) -> tuple[list[float], dict[str, Any]]:
    """Measure uncalibrated end-to-end RMS per voice on held-out `val_items` (never M4 eval!) and compute safe gain."""
    import torch

    n_voices = len(recipe.voices)
    if meta_path is None or not meta_path.exists():
        return [1.0] * n_voices, {"calibrated": False, "reason": "no_meta_path"}

    all_items = _load_cached_items(meta_path)
    _, val_items = _split_train_val_stratified(all_items, smoke=smoke)
    probe_model = unified_cls(text_side, decoder, voice_gain=[1.0] * n_voices).eval()

    rms_dbs: list[list[float]] = [[] for _ in range(n_voices)]
    peaks: list[float] = [0.0 for _ in range(n_voices)]

    with torch.inference_mode():
        for it in val_items:
            vid = int(it["voice"])
            if len(rms_dbs[vid]) >= 32:
                continue
            ids = it["input_ids"].unsqueeze(0).long()
            sp = torch.tensor([1.0], dtype=torch.float32)
            v = torch.tensor([vid], dtype=torch.long)
            wav = probe_model(ids, sp, v).reshape(-1)
            rms = float(torch.sqrt(torch.mean(wav.float() ** 2) + 1e-12).item())
            pk = float(wav.abs().max().item())
            if rms > 1e-4:
                rms_dbs[vid].append(20.0 * math.log10(rms))
                peaks[vid] = max(peaks[vid], pk)

    gains: list[float] = []
    report: dict[str, Any] = {"calibrated": True, "targetRmsDbfs": target_rms_dbfs, "voices": {}}
    for vid, vname in enumerate(recipe.voices):
        vals = rms_dbs[vid]
        if vals:
            mean_db = sum(vals) / len(vals)
            raw_gain = 10.0 ** ((target_rms_dbfs - mean_db) / 20.0)
            gain = max(0.75, min(1.85, raw_gain))
            gains.append(round(gain, 4))
            report["voices"][vname] = {
                "nValItems": len(vals),
                "preGainMeanRmsDb": round(mean_db, 2),
                "preGainMaxPeak": round(peaks[vid], 4),
                "bakedGain": round(gain, 4),
                "bakedGainDb": round(20.0 * math.log10(gain), 2),
            }
        else:
            gains.append(1.0)
            report["voices"][vname] = {"nValItems": 0, "bakedGain": 1.0, "bakedGainDb": 0.0}

    print(f"[Stage 3] Per-voice loudness calibration (val_items only): {json.dumps(report)}", flush=True)
    return gains, report


def _pack_large_convtranspose_fp16(onnx_path: pathlib.Path) -> int:
    """Store fixed iSTFT ConvTranspose basis (>=256K floats) in scaled FP16 + Cast(FP32) to save ~2 MiB (>80 dB SNR)."""
    import numpy as np
    import onnx
    from onnx import TensorProto, helper, numpy_helper

    m = onnx.load(str(onnx_path))
    g = m.graph
    inits = {init.name: init for init in g.initializer}
    ct_weight_names: set[str] = set()
    for node in g.node:
        if node.op_type == "ConvTranspose" and len(node.input) >= 2:
            w_name = node.input[1]
            if w_name in inits and inits[w_name].data_type == TensorProto.FLOAT:
                arr = numpy_helper.to_array(inits[w_name])
                if arr.size >= 262144:
                    ct_weight_names.add(w_name)

    if not ct_weight_names:
        return 0

    new_inits = []
    cast_nodes: dict[str, list[onnx.NodeProto]] = {}
    for init in g.initializer:
        if init.name in ct_weight_names:
            arr_f32 = numpy_helper.to_array(init).astype(np.float32)
            scale = float(np.max(np.abs(arr_f32)))
            if scale <= 0.0:
                scale = 1.0
            arr_f16 = (arr_f32 / scale).astype(np.float16)
            f16_name = f"{init.name}_fp16"
            sc_name = f"{init.name}_fp16_scale"
            cast_out = f"{init.name}_f32_unscaled"
            new_inits.append(numpy_helper.from_array(arr_f16, name=f16_name))
            new_inits.append(numpy_helper.from_array(np.array(scale, dtype=np.float32), name=sc_name))
            cast_nodes[init.name] = [
                helper.make_node("Cast", inputs=[f16_name], outputs=[cast_out], name=f"{init.name}_cast_f32", to=TensorProto.FLOAT),
                helper.make_node("Mul", inputs=[cast_out, sc_name], outputs=[init.name], name=f"{init.name}_rescale_f32"),
            ]
        else:
            new_inits.append(init)

    del g.initializer[:]
    g.initializer.extend(new_inits)

    new_nodes = []
    emitted: set[str] = set()
    for node in g.node:
        for inp in node.input:
            if inp in cast_nodes and inp not in emitted:
                new_nodes.extend(cast_nodes[inp])
                emitted.add(inp)
        new_nodes.append(node)
    del g.node[:]
    g.node.extend(new_nodes)
    onnx.save(m, str(onnx_path))
    return len(ct_weight_names)


def _audit_onnx_no_fullrate_multichannel(fp32_path: pathlib.Path, hop_length: int) -> dict[str, Any]:
    """Verify via ONNX graph inspection that NO full-rate `[1, C>=8, N_samples]` activation exists."""
    import onnx

    model = onnx.load(str(fp32_path))
    inferred = onnx.shape_inference.infer_shapes(model)
    vi_shapes: dict[str, list[Any]] = {}
    for vi in list(inferred.graph.value_info) + list(inferred.graph.output):
        dims = [d.dim_value if d.dim_value > 0 else d.dim_param for d in vi.type.tensor_type.shape.dim]
        vi_shapes[vi.name] = dims

    conv_transposes = [n for n in inferred.graph.node if n.op_type == "ConvTranspose"]
    fullrate_violations: list[str] = []
    for n in conv_transposes:
        out_name = n.output[0]
        dims = vi_shapes.get(out_name, [])
        if len(dims) >= 2 and isinstance(dims[1], int) and dims[1] > 1:
            fullrate_violations.append(f"{n.name or out_name}: shape={dims}")

    if fullrate_violations:
        raise RuntimeError(f"ONNX full-rate multi-channel RAM violation detected: {fullrate_violations}")

    return {
        "convTransposeNodes": len(conv_transposes),
        "hopLength": hop_length,
        "zeroFullRateMultiChannel": True,
    }


def stage_export_onnx_int8(
    recipe: LangRecipe,
    text_ckpt: pathlib.Path,
    dec_ckpt: pathlib.Path,
    meta_path: pathlib.Path | None,
    run: ResumableRun,
    target_rms_dbfs: float = -25.5,
    peak_ceiling: float = 0.95,
    skip_voice_gain_calib: bool = False,
    kokoro_assets_dir: pathlib.Path | None = None,
    bench_json: pathlib.Path | None = None,
    smoke: bool = False,
) -> tuple[pathlib.Path, pathlib.Path, dict[str, Any]]:
    """Stage 3: Calibrate per-voice loudness, export single-graph ONNX (3 inputs -> waveform), QUInt8 quantize, audit."""
    _ensure_import("onnx", "onnx")
    _ensure_import("onnxruntime", "onnxruntime")
    import numpy as np
    import onnxruntime as ort
    from onnxruntime.quantization import QuantType, quantize_dynamic
    import torch

    text_side, decoder, unified_cls = build_student_models(recipe)
    text_side.load_state_dict(torch.load(text_ckpt, map_location="cpu", weights_only=True))
    decoder.load_state_dict(torch.load(dec_ckpt, map_location="cpu", weights_only=True))
    text_side.eval()
    decoder.eval()

    if skip_voice_gain_calib or smoke:
        voice_gains = [1.0] * len(recipe.voices)
        calib_report: dict[str, Any] = {"calibrated": False, "bakedGains": voice_gains}
    else:
        voice_gains, calib_report = _calibrate_per_voice_gain(
            text_side=text_side,
            decoder=decoder,
            unified_cls=unified_cls,
            recipe=recipe,
            meta_path=meta_path,
            target_rms_dbfs=target_rms_dbfs,
            smoke=smoke,
        )

    model = unified_cls(
        text_side,
        decoder,
        voice_gain=voice_gains,
        peak_ceiling=peak_ceiling,
        limiter_knee=min(0.85, peak_ceiling - 0.10),
    ).eval()
    total_params = sum(p.numel() for p in model.parameters())

    fp32_path = run.work_dir / f"paradee_{recipe.lang}_fp32.onnx"
    int8_path = run.work_dir / f"paradee_{recipe.lang}_int8.onnx"

    dummy_ids = torch.tensor([[0, 10, 12, 16, 18, 20, 24, 30, 0]], dtype=torch.long)
    dummy_speed = torch.tensor([1.0], dtype=torch.float32)
    dummy_voice = torch.tensor([0], dtype=torch.long)

    export_kwargs: dict[str, Any] = {
        "input_names": ["input_ids", "speed", "voice"],
        "output_names": ["waveform"],
        "dynamic_axes": {"input_ids": {1: "tokens"}, "waveform": {1: "samples"}},
        "opset_version": 17,
    }
    if "dynamo" in inspect.signature(torch.onnx.export).parameters:
        export_kwargs["dynamo"] = False

    torch.onnx.export(model, (dummy_ids, dummy_speed, dummy_voice), str(fp32_path), **export_kwargs)
    ram_audit = _audit_onnx_no_fullrate_multichannel(fp32_path, recipe.hop_length)

    quantize_dynamic(
        str(fp32_path),
        str(int8_path),
        weight_type=QuantType.QUInt8,
        op_types_to_quantize=["MatMul", "Gemm"],
    )
    _pack_large_convtranspose_fp16(int8_path)

    so = ort.SessionOptions()
    so.intra_op_num_threads = 1
    so.enable_mem_pattern = False
    so.enable_cpu_mem_arena = False
    so.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_BASIC
    sess = ort.InferenceSession(str(int8_path), sess_options=so, providers=["CPUExecutionProvider"])

    in_names = [i.name for i in sess.get_inputs()]
    out_names = [o.name for o in sess.get_outputs()]
    assert in_names == ["input_ids", "speed", "voice"], f"Unexpected ONNX inputs: {in_names}"
    assert out_names == ["waveform"], f"Unexpected ONNX outputs: {out_names}"

    # Dynamic-length ORT verification across both voices & speeds
    wav_short = sess.run(
        ["waveform"],
        {
            "input_ids": np.array([[0, 5, 8, 12, 16, 22, 14, 9, 0]], dtype=np.int64),
            "speed": np.array([1.0], dtype=np.float32),
            "voice": np.array([0], dtype=np.int64),
        },
    )[0]
    assert np.isfinite(wav_short).all() and wav_short.size > 0
    assert float(np.max(np.abs(wav_short))) <= peak_ceiling + 1e-3

    wav_mid = sess.run(
        ["waveform"],
        {
            "input_ids": np.array([[0] + [12 + (i % 40) for i in range(39)] + [0]], dtype=np.int64),
            "speed": np.array([1.15], dtype=np.float32),
            "voice": np.array([0], dtype=np.int64),
        },
    )[0]
    assert np.isfinite(wav_mid).all() and wav_mid.size > 0

    long_ids = np.array([[0] + [10 + (i % 60) for i in range(180)] + [0]], dtype=np.int64)
    long_speed = np.array([0.55 if smoke else 1.0], dtype=np.float32)
    t_long = time.time()
    wav_long = sess.run(
        ["waveform"],
        {
            "input_ids": long_ids,
            "speed": long_speed,
            "voice": np.array([len(recipe.voices) - 1], dtype=np.int64),
        },
    )[0]
    long_ms = (time.time() - t_long) * 1000.0
    assert np.isfinite(wav_long).all() and wav_long.size > 0
    assert float(np.max(np.abs(wav_long))) <= peak_ceiling + 1e-3
    long_dur_s = wav_long.size / recipe.sample_rate

    # Inference-only audition WAVs + 19-item loudness/clipping self-audit on `model-tts-public-v1.json`
    sample_wavs: list[pathlib.Path] = []
    eval19_summary: dict[str, Any] | None = None
    if not smoke and recipe.lang == "zh_en":
        assets_dir = _resolve_kokoro_assets_dir(kokoro_assets_dir)
        b_path = _resolve_bench_json_path(bench_json)
        if assets_dir is not None and b_path is not None:
            fe = MTKokoroFrontEnd(assets_dir)
            b_data = json.loads(b_path.read_text(encoding="utf-8"))
            eval_items = [it for it in b_data.get("items", []) if it.get("lang") in ("zh", "en", "mixed")]
            audition_ids = {"tts-sc-en-01", "tts-sc-zh-01", "tts-cs-mix-01", "tts-lp-zh-01"}

            rms_all: list[float] = []
            rms_en: list[float] = []
            rms_zh_mix: list[float] = []
            peak_max = 0.0
            total_clipped = 0
            silent_count = 0

            for it in eval_items:
                bid = it["id"]
                pr = fe.phonemize(it["text"], lang=it["lang"], max_tokens=450)
                if not pr["chunks"]:
                    continue
                parts = []
                for ch_ids in pr["chunks"]:
                    w = sess.run(
                        ["waveform"],
                        {
                            "input_ids": np.array([ch_ids], dtype=np.int64),
                            "speed": np.array([1.0], dtype=np.float32),
                            "voice": np.array([pr["voice_id"]], dtype=np.int64),
                        },
                    )[0].reshape(-1)
                    parts.append(w)
                full_w = np.concatenate(parts, axis=0)
                st = _measure_wav_array_stats(full_w, recipe.sample_rate)
                rms_all.append(st["rmsDb"])
                if pr["voice_id"] == 0:
                    rms_en.append(st["rmsDb"])
                else:
                    rms_zh_mix.append(st["rmsDb"])
                peak_max = max(peak_max, st["peak"])
                total_clipped += st["clippedSamples"]
                if st["rmsDb"] < -40.0:
                    silent_count += 1

                if bid in audition_ids:
                    wp = run.work_dir / f"sample_{bid}.wav"
                    _write_wav_16bit(wp, full_w, recipe.sample_rate)
                    sample_wavs.append(wp)

            if rms_all:
                eval19_summary = {
                    "count": len(rms_all),
                    "rmsDbMean": round(sum(rms_all) / len(rms_all), 2),
                    "rmsDbMin": round(min(rms_all), 2),
                    "rmsDbMax": round(max(rms_all), 2),
                    "rmsDbEnMean": round(sum(rms_en) / max(1, len(rms_en)), 2),
                    "rmsDbZhMixMean": round(sum(rms_zh_mix) / max(1, len(rms_zh_mix)), 2),
                    "peakMax": round(peak_max, 4),
                    "totalClippedSamples": total_clipped,
                    "silentItems": silent_count,
                }
                print(f"[Stage 3] M4 19-item inference-only loudness audit: {json.dumps(eval19_summary)}", flush=True)
                assert total_clipped == 0, f"Peak-safety ceiling failed: {total_clipped} clipped samples!"

    fp32_mib = fp32_path.stat().st_size / 1048576.0
    int8_mib = int8_path.stat().st_size / 1048576.0
    assert int8_mib <= 15.0, f"INT8 ONNX exceeded 15 MiB budget: {int8_mib:.2f} MiB"

    cfg_path = run.work_dir / f"config_{recipe.lang}.json"
    cfg_path.write_text(
        json.dumps(
            {
                "model_type": "paradee_vocos_lite_v2",
                "linear": "BEL-471",
                "lang": recipe.lang,
                "teacher": recipe.teacher_repo,
                "license": "Apache-2.0",
                "sample_rate": recipe.sample_rate,
                "n_mels": recipe.n_mels,
                "n_fft": recipe.n_fft,
                "hop_length": recipe.hop_length,
                "n_token": recipe.vocab_size,
                "voices": list(recipe.voices),
                "voice_gain_calibrated": voice_gains,
                "target_rms_dbfs": target_rms_dbfs,
                "peak_safety_ceiling": peak_ceiling,
                "total_params": total_params,
                "fp32_bytes": fp32_path.stat().st_size,
                "int8_bytes": int8_path.stat().st_size,
                "ram_audit": ram_audit,
            },
            indent=2,
            ensure_ascii=False,
        ),
        encoding="utf-8",
    )
    metrics: dict[str, Any] = {
        "totalParams": total_params,
        "fp32MiB": round(fp32_mib, 2),
        "int8MiB": round(int8_mib, 2),
        "shortSamples": int(wav_short.size),
        "longSamples": int(wav_long.size),
        "longDurSec": round(long_dur_s, 2),
        "longInferMs": round(long_ms, 1),
        "zeroFullRateMultiChannel": ram_audit["zeroFullRateMultiChannel"],
        "voiceGainCalibration": calib_report,
        "eval19LoudnessAudit": eval19_summary,
        "sampleWavs": [p.name for p in sample_wavs],
    }
    print(
        f"[Stage 3] Exported {int8_path.name}: params={total_params / 1e6:.2f}M "
        f"fp32={fp32_mib:.2f}MiB -> int8={int8_mib:.2f}MiB (<=15 MiB PASS) | "
        f"ORT short={wav_short.size / recipe.sample_rate:.2f}s, long={long_dur_s:.2f}s ({long_ms:.0f}ms CPU-1T) | "
        f"zeroFullRateMultiChannel={ram_audit['zeroFullRateMultiChannel']} (ConvTranspose={ram_audit['convTransposeNodes']})",
        flush=True,
    )
    run.save_state(run.load_state(), sync_files=[int8_path, cfg_path, *sample_wavs])
    return fp32_path, int8_path, metrics


def run_corpus_audit_only(
    min_mixed_cc0: int,
    seed: int,
    bench_json: pathlib.Path | None,
    kokoro_assets_dir: pathlib.Path | None,
) -> int:
    """Fast local CPU audit (no PyTorch required) verifying CC0 corpus diversity, zero leakage, and frontend OOV."""
    blk = load_blocked_benchmark_index(bench_json)
    rows, leak_skips = _build_v2_cc0_mixed_and_numeric_corpus(
        n_mixed=max(min_mixed_cc0, 1900),
        n_en_num=250,
        seed=seed,
        blk=blk,
    )
    mixed = [t for _, b, t in rows if b == "mixed_cs"]
    en_num = [t for _, b, t in rows if b == "en_num"]

    # Verify zero leakage
    leaks = [(t, check_benchmark_leakage(t, blk)) for _, _, t in rows if check_benchmark_leakage(t, blk) is not None]
    assert len(leaks) == 0, f"Leakage detected: {leaks[:5]}"

    # Verify all 26 ASCII letters appear in normalized mixed corpus
    norm_mixed = [MTKokoroTextNormalizer.normalize(t, is_chinese=True) for t in mixed]
    letters_seen = set("".join(re.findall(r"[a-z]", " ".join(norm_mixed).lower())))
    missing_letters = sorted(set("abcdefghijklmnopqrstuvwxyz") - letters_seen)
    assert not missing_letters, f"Missing ASCII letters in mixed corpus: {missing_letters}"

    # Verify zero China-forbidden brand substrings
    policy_path = _COLAB_DIR / "license-policy.json"
    if policy_path.exists():
        bad_subs = json.loads(policy_path.read_text(encoding="utf-8")).get("chinaComplianceForbiddenSubstrings", [])
        joined = "\n".join(t for _, _, t in rows).lower()
        for bad in bad_subs:
            assert bad.lower() not in joined, f"Forbidden brand substring {bad!r} found in CC0 corpus!"

    fe_stats = None
    assets = _resolve_kokoro_assets_dir(kokoro_assets_dir)
    if assets is not None:
        fe = MTKokoroFrontEnd(assets)
        total_lat = 0
        oov_lat = 0
        max_tok = 0
        zero_chunks = 0
        for lang_tag, _b, t in rows:
            pr = fe.phonemize(t, lang=lang_tag, max_tokens=260)
            total_lat += pr["total_latin"]
            oov_lat += pr["oov_latin"]
            if not pr["chunks"]:
                zero_chunks += 1
            else:
                max_tok = max(max_tok, len(pr["chunks"][0]))
        fe_stats = {
            "assetsDirName": assets.name,
            "totalLatinTokens": total_lat,
            "oovLatinTokens": oov_lat,
            "oovRatePct": round(100.0 * oov_lat / max(1, total_lat), 3),
            "maxChunkTokens": max_tok,
            "zeroChunkCount": zero_chunks,
        }

    print(
        json.dumps(
            {
                "status": "PASS",
                "mixedCc0Count": len(mixed),
                "enNumCc0Count": len(en_num),
                "prefilterLeakSkips": leak_skips,
                "postfilterLeakCount": len(leaks),
                "asciiLettersCovered": len(letters_seen),
                "frontendAudit": fe_stats,
            },
            indent=2,
            ensure_ascii=False,
        ),
        flush=True,
    )
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="BEL-471 Tier 1C: Paradee-zh-en Vocos-lite v2 Distillation & INT8 ONNX Export (Colab L4/A100)"
    )
    parser.add_argument("--lang", choices=("zh_en",), default="zh_en")
    parser.add_argument("--stage", choices=("all", "cache", "text", "decoder", "export"), default="all")
    parser.add_argument("--run-id", type=str, default="bel471-paradee-vocos-v2-zh_en")
    parser.add_argument("--manifest", type=pathlib.Path, default=None)
    parser.add_argument("--work-dir", type=pathlib.Path, default=pathlib.Path("./paradee_vocos_v2_work"))
    parser.add_argument("--persist-dir", type=pathlib.Path, default=None)
    parser.add_argument("--kokoro-assets-dir", type=pathlib.Path, default=None)
    parser.add_argument("--teacher-backend", choices=("auto", "pytorch", "onnx"), default="auto")
    parser.add_argument("--exclude-bench-json", type=pathlib.Path, default=None)
    parser.add_argument("--max-utterances", type=int, default=5800)
    parser.add_argument("--min-mixed-cc0", type=int, default=1850)
    parser.add_argument("--target-rms-dbfs", type=float, default=-25.5)
    parser.add_argument("--peak-ceiling", type=float, default=0.95)
    parser.add_argument("--skip-voice-gain-calib", action="store_true")
    parser.add_argument("--steps-text", type=int, default=8000)
    parser.add_argument("--steps-decoder", type=int, default=22000)
    parser.add_argument("--batch-size-text", type=int, default=48)
    parser.add_argument("--batch-size-decoder", type=int, default=24)
    parser.add_argument("--seg-frames", type=int, default=80)
    parser.add_argument("--gan-warmup-steps", type=int, default=2000)
    parser.add_argument("--finetune-start-frac", type=float, default=0.72)
    parser.add_argument("--hf-weight", type=float, default=2.0)
    parser.add_argument("--lr-text", type=float, default=5e-4)
    parser.add_argument("--lr-decoder", type=float, default=2e-4)
    parser.add_argument("--lr", type=float, default=None, help="Optional single LR override for both stages")
    parser.add_argument("--seed", type=int, default=42)
    parser.add_argument("--offline-prompts-only", action="store_true", help="Use only built-in CC0 prompts (no HF corpus download)")
    parser.add_argument("--audit-corpus-only", action="store_true", help="Verify CC0 corpus, anti-leakage, and frontend OOV without PyTorch")
    parser.add_argument("--smoke", action="store_true", help="Run fast synthetic end-to-end verification")
    args = parser.parse_args(argv)

    manifest_path = _resolve_manifest_path(args.manifest)
    manifest = verify_license_gate(manifest_path)
    bench_json = _resolve_bench_json_path(args.exclude_bench_json)

    if args.audit_corpus_only:
        return run_corpus_audit_only(
            min_mixed_cc0=args.min_mixed_cc0,
            seed=args.seed,
            bench_json=bench_json,
            kokoro_assets_dir=args.kokoro_assets_dir,
        )

    seed_everything(args.seed)
    recipe = RECIPE_ZH_EN_V2

    import torch

    device = "cuda" if torch.cuda.is_available() else "cpu"
    steps_t = 6 if args.smoke else args.steps_text
    steps_d = 6 if args.smoke else args.steps_decoder
    gan_warm = 2 if args.smoke else args.gan_warmup_steps
    seg_f = 32 if args.smoke else args.seg_frames
    lr_t = args.lr if args.lr is not None else args.lr_text
    lr_d = args.lr if args.lr is not None else args.lr_decoder
    run = ResumableRun(args.run_id, args.work_dir, args.persist_dir)

    print(
        f"[BEL-471 v2] run_id={args.run_id} teacher={recipe.teacher_repo} ({recipe.teacher_license}) "
        f"voices={recipe.voices} utts={args.max_utterances} (min_mixed={args.min_mixed_cc0}) "
        f"steps=({steps_t}/{steps_d}) target_rms={args.target_rms_dbfs}dBFS ceiling={args.peak_ceiling} "
        f"est_L4={recipe.est_l4_min:.0f}min smoke={args.smoke} device={device}",
        flush=True,
    )

    meta_path = run.work_dir / f"teacher_cache_v2_{recipe.lang}" / "shards.json"
    text_ckpt = run.work_dir / f"text_side_{recipe.lang}.pt"
    dec_ckpt = run.work_dir / f"decoder_{recipe.lang}.pt"

    if args.stage in ("all", "cache"):
        meta_path = stage_cache_teacher_features(
            recipe=recipe,
            work_dir=run.work_dir,
            max_utterances=args.max_utterances,
            min_mixed_cc0=args.min_mixed_cc0,
            target_rms_dbfs=args.target_rms_dbfs,
            smoke=args.smoke,
            device=device,
            seed=args.seed,
            kokoro_assets_dir=args.kokoro_assets_dir,
            teacher_backend=args.teacher_backend,
            bench_json=bench_json,
            offline_prompts_only=args.offline_prompts_only,
        )
    if args.stage in ("all", "text"):
        text_ckpt = stage_train_text_side(
            recipe=recipe,
            meta_path=meta_path,
            run=run,
            steps=steps_t,
            batch_size=args.batch_size_text,
            lr=lr_t,
            device=device,
            smoke=args.smoke,
        )
    if args.stage in ("all", "decoder"):
        dec_ckpt = stage_train_decoder(
            recipe=recipe,
            meta_path=meta_path,
            text_ckpt=text_ckpt if text_ckpt.exists() else None,
            run=run,
            steps=steps_d,
            batch_size=args.batch_size_decoder,
            seg_frames=seg_f,
            gan_warmup_steps=gan_warm,
            finetune_start_frac=args.finetune_start_frac,
            hf_weight=args.hf_weight,
            lr=lr_d,
            device=device,
            smoke=args.smoke,
        )
    if args.stage in ("all", "export"):
        fp32_p, int8_p, exp_metrics = stage_export_onnx_int8(
            recipe=recipe,
            text_ckpt=text_ckpt,
            dec_ckpt=dec_ckpt,
            meta_path=meta_path if meta_path.exists() else None,
            run=run,
            target_rms_dbfs=args.target_rms_dbfs,
            peak_ceiling=args.peak_ceiling,
            skip_voice_gain_calib=args.skip_voice_gain_calib,
            kokoro_assets_dir=args.kokoro_assets_dir,
            bench_json=bench_json,
            smoke=args.smoke,
        )
        run.emit_ledger(
            manifest_id=manifest["id"],
            artifacts=[fp32_p, int8_p, run.work_dir / f"config_{recipe.lang}.json"],
            metrics={"lang": recipe.lang, "smoke": args.smoke, **exp_metrics},
        )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
