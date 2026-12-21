#!/usr/bin/env python3
"""BEL-466 Phase 2: Two-stage Paradee-Vocos-Lite TTS distillation & INT8 ONNX export for Colab L4/A100.

Supports `--lang zh_en|ja|ko` and `--smoke`:
  - `zh_en`: Frozen `hexgrad/Kokoro-82M-v1.1-zh` (Apache-2.0, 2 voices: 0=af_maple, 1=zf_001),
             using a 100% Swift-aligned Python replica of `MTKokoroTextNormalizer` + `MTKokoroFrontEnd`
             (`tokens.txt`, `lexicon-us-en.txt`, `lexicon-zh.txt`, `n_token=178`).
             Commercial-clean corpora (all whitelisted in `bel466-tts-lite-train.json`, zero benchmark leakage):
               * `google/fleurs` (`cmn_hans_cn` train + `en_us` train, CC-BY-4.0)
               * `fsicoli/common_voice_17_0` (`zh-CN` train + `en` train TSV text, CC0-1.0)
               * Deterministic CC0 zh-en code-switching / numeric / currency / dialogue prompts
             Student target: ~11.5M params, <15 MiB INT8 ONNX, <60 MiB peak RAM on iOS/macOS.
  - `ja`:    Frozen `hexgrad/Kokoro-82M` v1.0 (Apache-2.0, voice `jf_alpha`).
  - `ko`:    Frozen `Qwen/Qwen3-TTS-12Hz-0.6B` (Apache-2.0) + algorithmic Hangul->Jamo G2P.

Architecture (BEL-466 Phase 1 + Phase 2):
  Upstream Paradee-8M-v1.2's 64-harmonic full-rate SineGen head allocates 5x `[1, 64, N_samples]` FP32
  tensors (~380 MiB on a 13s clip). To guarantee <60 MiB peak RAM on iOS Jetsam without chunk artifacts:
    * Stage 1 (`TextSideStudent`): Sinusoidal PE + pre-ConvNeXt + Transformer encoder -> duration predictor
      (at 80 Hz = 12.5 ms/frame, matching `hop_length=300 @ 24 kHz`) -> monotonic length regulator ->
      F0/energy variance adaptor -> 80-bin 24 kHz log-mel spectrogram + lightweight PostNet.
    * Stage 2 (`LowRamVocosDecoder`): `80-bin log-mel + F0 + energy` -> `dec_dim=368` -> 8 ConvNeXt1D blocks
      strictly at 80 Hz frame rate -> analytical Hann-windowed iSTFT (`ConvTranspose1d` with exact
      `padding=(n_fft - hop)//2 = 362`, yielding exact `F * 300` sample alignment and ZERO `[1, C>=8, N_samples]`
      intermediate buffers!). Trained with Mel L1 + Multi-Resolution STFT + training-only lightweight
      Multi-Period & Multi-Resolution Discriminators (HiFi-GAN LiteMPD + Vocos LiteMRD, never exported).

ONNX contract (100% compatible with `app/native/ort-tts.swift` + `voice` int64 input):
  - Inputs:  `input_ids` int64 [1, T], `speed` float32 [1], `voice` int64 [1]
  - Output:  `waveform` float32 [1, samples] (24,000 Hz, clamped to [-1, 1])
"""

from __future__ import annotations

import argparse
import dataclasses
import inspect
import json
import math
import pathlib
import random
import re
import subprocess
import sys
import time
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


def _resolve_manifest_path() -> pathlib.Path:
    for cand in (
        _COLAB_DIR / "manifests" / "bel466-tts-lite-train.json",
        _THIS_DIR / "manifests" / "bel466-tts-lite-train.json",
        _THIS_DIR / "bel466-tts-lite-train.json",
    ):
        if cand.exists():
            return cand
    return _COLAB_DIR / "manifests" / "bel466-tts-lite-train.json"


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
        ]
    )
    for c in cands:
        if (c / "tokens.txt").exists() and (c / "lexicon-us-en.txt").exists() and (c / "lexicon-zh.txt").exists():
            return c
    return None


MANIFEST_PATH = _resolve_manifest_path()


# ---------------------------------------------------------------------------
# 1. Pure Algorithmic Korean Hangul -> Jamo G2P (for --lang ko, 0 external deps)
# ---------------------------------------------------------------------------

_CHO = [
    "ᄀ", "ᄁ", "ᄂ", "ᄃ", "ᄄ", "ᄅ", "ᄆ", "ᄇ", "ᄈ",
    "ᄉ", "ᄊ", "ᄋ", "ᄌ", "ᄍ", "ᄎ", "ᄏ", "ᄐ", "ᄑ", "ᄒ",
]
_JUNG = [
    "ᅡ", "ᅢ", "ᅣ", "ᅤ", "ᅥ", "ᅦ", "ᅧ", "ᅨ", "ᅩ", "ᅪ", "ᅫ",
    "ᅬ", "ᅭ", "ᅮ", "ᅯ", "ᅰ", "ᅱ", "ᅲ", "ᅳ", "ᅴ", "ᅵ",
]
_JONG = [
    "", "ᆨ", "ᆩ", "ᆪ", "ᆫ", "ᆬ", "ᆭ", "ᆮ", "ᆯ", "ᆰ", "ᆱ", "ᆲ", "ᆳ", "ᆴ",
    "ᆵ", "ᆶ", "ᆷ", "ᆸ", "ᆹ", "ᆺ", "ᆻ", "ᆼ", "ᆽ", "ᆾ", "ᆿ", "ᇀ", "ᇁ", "ᇂ",
]
_CODA_NEUTRAL = {
    "ᆨ": "ᆨ", "ᆩ": "ᆨ", "ᆿ": "ᆨ", "ᆪ": "ᆨ", "ᆰ": "ᆨ",
    "ᆫ": "ᆫ", "ᆬ": "ᆫ", "ᆭ": "ᆫ",
    "ᆮ": "ᆮ", "ᆺ": "ᆮ", "ᆻ": "ᆮ", "ᆽ": "ᆮ", "ᆾ": "ᆮ", "ᇀ": "ᆮ", "ᇂ": "ᆮ",
    "ᆯ": "ᆯ", "ᆲ": "ᆯ", "ᆳ": "ᆯ", "ᆴ": "ᆯ", "ᆶ": "ᆯ",
    "ᆷ": "ᆷ", "ᆱ": "ᆷ",
    "ᆸ": "ᆸ", "ᇁ": "ᆸ", "ᆹ": "ᆸ", "ᆵ": "ᆸ",
    "ᆼ": "ᆼ",
}
_LIAISON_TO_CHO = {
    "ᆨ": "ᄀ", "ᆩ": "ᄁ", "ᆫ": "ᄂ", "ᆮ": "ᄃ", "ᆯ": "ᄅ", "ᆷ": "ᄆ",
    "ᆸ": "ᄇ", "ᆺ": "ᄉ", "ᆻ": "ᄊ", "ᆽ": "ᄌ", "ᆾ": "ᄎ", "ᆿ": "ᄏ",
    "ᇀ": "ᄐ", "ᇁ": "ᄑ",
}
_NASALIZE = {"ᆨ": "ᆼ", "ᆮ": "ᆫ", "ᆸ": "ᆷ"}

KO_JAMO_VOCAB: dict[str, int] = {
    "<pad>": 0, " ": 1, ",": 2, ".": 3, "!": 4, "?": 5, "—": 6, "…": 7,
}
for _sym in _CHO + _JUNG + [j for j in _JONG if j]:
    if _sym not in KO_JAMO_VOCAB:
        KO_JAMO_VOCAB[_sym] = len(KO_JAMO_VOCAB)


def hangul_to_jamo_ids(text: str) -> list[int]:
    """Deterministic Hangul syllable -> phonetic Jamo IDs with liaison & nasalization."""
    syllables: list[tuple[str, str, str] | str] = []
    for ch in text:
        code = ord(ch)
        if 0xAC00 <= code <= 0xD7A3:
            idx = code - 0xAC00
            syllables.append((_CHO[idx // 588], _JUNG[(idx % 588) // 28], _JONG[idx % 28]))
        else:
            syllables.append(ch)

    resolved: list[tuple[str, str, str] | str] = list(syllables)
    for i in range(len(resolved) - 1):
        cur, nxt = resolved[i], resolved[i + 1]
        if not (isinstance(cur, tuple) and isinstance(nxt, tuple)):
            continue
        c1, v1, f1 = cur
        c2, v2, f2 = nxt
        if not f1:
            continue
        if c2 == "ᄋ":
            if v2 == "ᅵ" and f1 in ("ᆮ", "ᇀ"):
                resolved[i] = (c1, v1, "")
                resolved[i + 1] = ("ᄌ" if f1 == "ᆮ" else "ᄎ", v2, f2)
                continue
            if f1 in _LIAISON_TO_CHO:
                resolved[i] = (c1, v1, "")
                resolved[i + 1] = (_LIAISON_TO_CHO[f1], v2, f2)
                continue
        else:
            nf = _CODA_NEUTRAL.get(f1, f1)
            if c2 in ("ᄂ", "ᄆ") and nf in _NASALIZE:
                nf = _NASALIZE[nf]
            elif nf == "ᆫ" and c2 == "ᄅ":
                nf = "ᆯ"
            elif nf == "ᆯ" and c2 == "ᄂ":
                c2 = "ᄅ"
            resolved[i] = (c1, v1, nf)
            resolved[i + 1] = (c2, v2, f2)

    ids = [0]
    for item in resolved:
        if isinstance(item, tuple):
            for sym in item:
                if sym and sym in KO_JAMO_VOCAB:
                    ids.append(KO_JAMO_VOCAB[sym])
        elif item in KO_JAMO_VOCAB:
            ids.append(KO_JAMO_VOCAB[item])
    ids.append(0)
    return ids


# ---------------------------------------------------------------------------
# 2. Exact Python Replica of Swift `MTKokoroTextNormalizer` & `MTKokoroFrontEnd`
#    (100% aligned with `app/native/ort-tts.swift` lines 496-1097)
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

        # 1. Superscript powers: 10⁻¹²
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

        # 8. Hyphenated uppercase acronyms: CPI-U -> C P I U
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
# 3. Language Recipe Specifications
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
    corpora: tuple[str, ...]
    est_a100_min: float
    est_l4_hours: float
    est_cus_l4: float
    notes: str


RECIPES: dict[str, LangRecipe] = {
    "zh_en": LangRecipe(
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
        hop_length=300,  # 24 kHz / 300 = 80 Hz acoustic frame rate (matches Kokoro 80 Hz)
        sample_rate=24000,
        corpora=(
            "FLEURS cmn_hans_cn + en_us train (CC-BY-4.0)",
            "Common Voice 17 zh-CN + en train text (CC0-1.0)",
            "Deterministic CC0 zh-en code-switching/numeric/dialogue prompts (CC0-1.0)",
        ),
        est_a100_min=28.0,
        est_l4_hours=1.2,
        est_cus_l4=7.0,
        notes="~11.6M params, <15 MiB INT8 ONNX, <45 MiB Peak RAM; replaces 140 MiB / 737 MiB-RAM Kokoro-zh-en",
    ),
    "ja": LangRecipe(
        lang="ja",
        teacher_repo="hexgrad/Kokoro-82M",
        teacher_license="Apache-2.0",
        voices=("jf_alpha",),
        vocab_size=178,
        n_mels=80,
        d_model=224,
        enc_layers=4,
        pre_conv_layers=2,
        frame_conv_layers=4,
        dec_dim=320,
        dec_layers=7,
        dec_mult=3,
        n_fft=1024,
        hop_length=300,
        sample_rate=24000,
        corpora=(
            "ReazonSpeech (Apache-2.0)",
            "CSS10-ja (Apache-2.0)",
            "Common Voice 17 ja (CC0-1.0)",
            "FLEURS ja train (CC-BY-4.0)",
        ),
        est_a100_min=24.0,
        est_l4_hours=1.0,
        est_cus_l4=6.0,
        notes="~8.8M params, <12 MiB INT8 ONNX, <40 MiB RAM; commercial-clean JA offline TTS",
    ),
    "ko": LangRecipe(
        lang="ko",
        teacher_repo="Qwen/Qwen3-TTS-12Hz-0.6B",
        teacher_license="Apache-2.0",
        voices=("ko_default",),
        vocab_size=len(KO_JAMO_VOCAB),
        n_mels=80,
        d_model=224,
        enc_layers=4,
        pre_conv_layers=2,
        frame_conv_layers=4,
        dec_dim=320,
        dec_layers=7,
        dec_mult=3,
        n_fft=1024,
        hop_length=300,
        sample_rate=24000,
        corpora=(
            "Zeroth-Korean (CC-BY-4.0)",
            "Common Voice 17 ko (CC0-1.0)",
            "FLEURS ko train (CC-BY-4.0)",
        ),
        est_a100_min=30.0,
        est_l4_hours=1.3,
        est_cus_l4=8.0,
        notes="~8.8M params, <12 MiB INT8 ONNX, <40 MiB RAM; algorithmic Hangul->Jamo G2P",
    ),
}


# ---------------------------------------------------------------------------
# 4. Deterministic Commercial-Clean CC0 Zh/En Code-Switching & Numeric Corpus
#    + Strict Leakage Filter Against `model-tts-public-v1.json`
# ---------------------------------------------------------------------------

CC0_ZH_EN_SEEDS: list[tuple[str, str]] = [
    ("zh", "请把 API 的超时时间设置为 15 秒，并检查 HTTPS 证书状态。"),
    ("zh", "我们在本地 CPU 上运行 INT8 量化模型，确保离线语音延迟低于 300 毫秒。"),
    ("zh", "如果蓝牙耳机断开连接，音频路由会自动切换回设备扬声器。"),
    ("zh", "请把这份 PDF 文档里的表格导出为 CSV，并在周五下午前发送给团队。"),
    ("zh", "新的离线语音包只有 12 MB，在移动网络下几秒钟就能完成下载。"),
    ("zh", "你好，请问从这里去地铁二号线怎么走，大概需要步行几分钟？"),
    ("zh", "今天的天气预报说傍晚会有小雨，出门记得带一把折叠伞。"),
    ("zh", "我们已经把数据库备份迁移到了新节点，所有读写接口运行正常。"),
    ("zh", "本次版本更新优化了低电量模式下的内存占用，朗读长段落更加流畅。"),
    ("zh", "请核对一下发票金额，一共是 ¥386.50，包含 6% 的税费。"),
    ("zh", "如果遇到网络连接不稳定，可以打开飞行模式再切换回本地离线引擎。"),
    ("zh", "早上九点半的产品评审会改在三楼玻璃会议室举行，请准时参加。"),
    ("zh", "这套算法在 2024 年发表后，迅速成为端侧语音合成的常用基线。"),
    ("zh", "请帮我把这份 JSON 配置文件里的默认端口从 8080 改成 9090。"),
    ("zh", "火车站西广场的出租车候车区在地下一层，顺着蓝色指示牌就能看到。"),
    ("zh", "为了避免录音产生回声，播放译文时请保持麦克风处于静音状态。"),
    ("en", "This offline speech engine runs entirely on device with zero cloud dependency."),
    ("en", "Please confirm your flight number and boarding gate twenty minutes before departure."),
    ("en", "The local cache automatically clears temporary buffers whenever memory pressure rises."),
    ("en", "Good morning! Could I get a medium oat milk latte and a plain croissant, please?"),
    ("en", "Our quarterly review starts at 10 a.m. in the main auditorium on the second floor."),
    ("en", "Turn left at the traffic light, walk two blocks, and the museum will be on your right."),
    ("en", "Make sure every unit test passes before opening a pull request against the release branch."),
    ("en", "The battery lasted nearly fourteen hours during continuous offline audio playback."),
    ("en", "We reduced peak memory usage by 62.5% while preserving crisp high-frequency consonants."),
    ("en", "Tickets for the evening concert cost $45.00 online or €42 at the box office."),
    ("en", "Since 2018, compact neural vocoders have dramatically improved on-device speech clarity."),
    ("en", "Please reboot the router, wait thirty seconds, and verify that the indicator turns green."),
]


def _build_synthetic_cc0_zh_en_corpus(n_target: int, seed: int = 42) -> list[tuple[str, str]]:
    """Generate deterministic CC0-1.0 zh-en code-switching, numeric, currency, and conversational prompts."""
    rng = random.Random(seed + 1337)
    out: list[tuple[str, str]] = list(CC0_ZH_EN_SEEDS)

    tech_terms = [
        "ONNX", "REST API", "GraphQL", "SQLite", "Docker", "Kubernetes", "Redis", "TLS",
        "JWT", "OAuth", "WebRTC", "GitHub", "TypeScript", "Python", "SwiftUI", "Metal",
        "Markdown", "YAML", "HTTP 200", "HTTP 502", "HTTP 401", "v1.4", "v2.8", "UTF-8",
        "PCM", "AAC", "Opus", "TTS", "ASR", "SDK", "CLI", "DNS", "CDN", "GPU", "NPU",
    ]
    actions_zh = [
        "检查一下", "重新配置", "升级并验证", "记录日志并排查", "压测一下",
        "导出并归档", "同步到测试环境", "优化一下", "确认今天的", "回滚这个版本的",
    ]
    contexts_zh = [
        "的平均响应延迟", "的内存峰值表现", "的离线缓存策略", "的错误重试机制",
        "的并发吞吐量", "的加密传输参数", "的音频采样率设置", "的自动降级逻辑",
    ]
    places_zh = [
        "上海虹桥站", "北京南站", "杭州东站", "深圳北站", "成都天府机场", "广州白云机场",
        "图书馆三楼", "科技园二期", "市民中心广场", "中山公园北门",
    ]
    currencies = ["$12.50", "$89.00", "$149.99", "¥68", "¥299.50", "¥1,280", "€18.50", "€75"]
    pcts = ["0.2%", "1.5%", "8.4%", "15%", "27.8%", "45.6%", "88.2%", "99.9%"]
    years_zh = ["1998年", "2008年", "2016年", "2021年", "2023年", "2025年"]
    times_zh = ["上午八点半", "十点十五分", "中午十二点", "下午两点四十", "晚上七点二十"]

    en_subjects = [
        "The regional shuttle", "Our backup service", "The mobile client", "The acoustic decoder",
        "That conference session", "The checkout terminal", "The navigation module", "This firmware update",
    ]
    en_verbs = [
        "completed calibration in", "reduced cold-start latency by", "processed over",
        "maintained stable output for", "saved approximately", "delivered clean audio across",
    ]
    en_tails = [
        "under normal network conditions.", "without waking the background worker.",
        "across both tablet and phone screens.", "even during peak commute hours.",
        "while keeping CPU temperature low.", "before the scheduled maintenance window.",
    ]

    while len(out) < n_target:
        kind = rng.randrange(6)
        if kind == 0:
            t1, t2 = rng.sample(tech_terms, 2)
            s = f"请先{rng.choice(actions_zh)} {t1} {rng.choice(contexts_zh)}，确认 {t2} 的指标变化不超过 {rng.choice(pcts)}。"
            out.append(("zh", s))
        elif kind == 1:
            s = (
                f"我们计划在{rng.choice(times_zh)}从{rng.choice(places_zh)}出发，"
                f"预算大约 {rng.choice(currencies)}，预计全程需要 {rng.randint(12, 95)} 分钟。"
            )
            out.append(("zh", s))
        elif kind == 2:
            t1 = rng.choice(tech_terms)
            s = (
                f"从{rng.choice(years_zh)}开始，{t1} 的部署成本下降了 {rng.choice(pcts)}，"
                f"目前单次调用平均耗时仅 {rng.randint(18, 420)} 毫秒。"
            )
            out.append(("zh", s))
        elif kind == 3:
            s = (
                f"如果 {rng.choice(tech_terms)} 返回超时，请把重试间隔调到 {rng.randint(2, 30)} 秒，"
                f"同时把告警发给值班工程师。"
            )
            out.append(("zh", s))
        elif kind == 4:
            s = (
                f"{rng.choice(en_subjects)} {rng.choice(en_verbs)} {rng.choice(pcts)} "
                f"{rng.choice(en_tails)}"
            )
            out.append(("en", s))
        else:
            yr = rng.choice([1995, 2004, 2012, 2019, 2022, 2024])
            hr = rng.randint(7, 11)
            s = (
                f"Since {yr}, the standard ticket dropped to {rng.choice(currencies)}, "
                f"and boarding opens promptly at {hr} a.m. at Gate {rng.randint(2, 48)}."
            )
            out.append(("en", s))

    return out[:n_target]


def _norm_for_leak_check(text: str) -> str:
    return re.sub(r"[\s\W_]+", "", text.lower(), flags=re.UNICODE)


def load_blocked_benchmark_texts(bench_json: pathlib.Path | None) -> tuple[set[str], list[str]]:
    """Load normalized benchmark sentences from `model-tts-public-v1.json` for strict anti-leakage filtering."""
    exact: set[str] = set()
    substrings: list[str] = []
    if bench_json is None or not bench_json.exists():
        return exact, substrings
    data = json.loads(bench_json.read_text(encoding="utf-8"))
    for item in data.get("items", []):
        txt = str(item.get("text", "")).strip()
        norm = _norm_for_leak_check(txt)
        if norm:
            exact.add(norm)
            if len(norm) >= 12:
                substrings.append(norm)
    return exact, substrings


def is_leaked_benchmark_text(text: str, exact: set[str], substrings: list[str]) -> bool:
    norm = _norm_for_leak_check(text)
    if not norm:
        return True
    if norm in exact:
        return True
    for sub in substrings:
        if sub in norm or (len(norm) >= 16 and norm in sub):
            return True
    return False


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
                if 6 <= len(txt) <= 180 and txt not in seen:
                    seen.add(txt)
                    texts.append(txt)
    rng = random.Random(f"bel466-fleurs-{cfg}-{seed}")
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
                if 6 <= len(txt) <= 180 and txt not in seen:
                    seen.add(txt)
                    texts.append(txt)
    rng = random.Random(f"bel466-cv17-{locale}-{seed}")
    rng.shuffle(texts)
    return texts[:max_items]


def collect_zh_en_texts(
    max_utterances: int,
    seed: int,
    bench_json: pathlib.Path | None,
    offline_prompts_only: bool = False,
) -> list[tuple[str, str]]:
    """Collect balanced, commercial-clean, zero-leakage (lang, text) pairs for zh_en distillation."""
    exact_blk, sub_blk = load_blocked_benchmark_texts(bench_json)
    print(f"[Corpus] Loaded {len(exact_blk)} anti-leakage benchmark sentences from {bench_json}")

    n_synth = max(32, min(640, int(max_utterances * 0.16))) if not offline_prompts_only else max_utterances
    n_zh_target = int((max_utterances - n_synth) * 0.52)
    n_en_target = max(0, max_utterances - n_synth - n_zh_target)

    pool_zh: list[str] = []
    pool_en: list[str] = []
    if not offline_prompts_only and (n_zh_target > 0 or n_en_target > 0):
        # Pull FLEURS train (CC-BY-4.0) first, then top up with Common Voice 17 train text (CC0-1.0)
        try:
            fl_zh = _load_fleurs_train_texts("cmn_hans_cn", int(n_zh_target * 0.75) + 128, seed)
            pool_zh.extend(fl_zh)
            print(f"  [FLEURS] cmn_hans_cn/train: {len(fl_zh)} sentences")
        except Exception as exc:
            print(f"  [FLEURS] cmn_hans_cn/train skipped ({exc})")

        try:
            fl_en = _load_fleurs_train_texts("en_us", int(n_en_target * 0.75) + 128, seed)
            pool_en.extend(fl_en)
            print(f"  [FLEURS] en_us/train: {len(fl_en)} sentences")
        except Exception as exc:
            print(f"  [FLEURS] en_us/train skipped ({exc})")

        need_cv_zh = max(200, n_zh_target - len(pool_zh) + 256)
        cv_zh = _load_cv17_train_texts("zh-CN", need_cv_zh, seed)
        if cv_zh:
            pool_zh.extend(cv_zh)
            print(f"  [CV17]   zh-CN/train: {len(cv_zh)} sentences")

        need_cv_en = max(200, n_en_target - len(pool_en) + 256)
        cv_en = _load_cv17_train_texts("en", need_cv_en, seed)
        if cv_en:
            pool_en.extend(cv_en)
            print(f"  [CV17]   en/train: {len(cv_en)} sentences")

    synth_pairs = _build_synthetic_cc0_zh_en_corpus(max(n_synth, max_utterances - len(pool_zh) - len(pool_en) + 64), seed)

    dedup: set[str] = set()
    blocked_hits = 0
    selected: list[tuple[str, str]] = []

    def _add_batch(pairs: list[tuple[str, str]], cap: int) -> int:
        nonlocal blocked_hits
        added = 0
        for lang_tag, txt in pairs:
            if added >= cap:
                break
            if is_leaked_benchmark_text(txt, exact_blk, sub_blk):
                blocked_hits += 1
                continue
            key = _norm_for_leak_check(txt)
            if key in dedup:
                continue
            dedup.add(key)
            selected.append((lang_tag, txt))
            added += 1
        return added

    rng = random.Random(seed)
    rng.shuffle(pool_zh)
    rng.shuffle(pool_en)

    c_zh = _add_batch([("zh", t) for t in pool_zh], n_zh_target)
    c_en = _add_batch([("en", t) for t in pool_en], n_en_target)
    c_syn = _add_batch(synth_pairs, max_utterances - len(selected))

    # Top up if either language pool fell short
    if len(selected) < max_utterances:
        _add_batch([("zh", t) for t in pool_zh[c_zh:]] + [("en", t) for t in pool_en[c_en:]], max_utterances - len(selected))

    rng.shuffle(selected)
    print(
        f"[Corpus] Selected {len(selected)} clean sentences "
        f"(zh_real={c_zh}, en_real={c_en}, cc0_cs_num={c_syn}, blocked_leaks={blocked_hits})"
    )
    return selected[:max_utterances]


# ---------------------------------------------------------------------------
# 5. Pure-PyTorch Acoustic Feature Extraction (80-bin Log-Mel, RMS Energy, MPM F0)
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


def build_acoustic_extractor(recipe: LangRecipe, device: str):
    """Build reusable GPU/CPU Mel + RMS Energy + MPM Autocorrelation F0 extractor."""
    import torch
    import torch.nn as nn
    import torch.nn.functional as F

    class AcousticFeatureExtractor(nn.Module):
        def __init__(self, r: LangRecipe):
            super().__init__()
            self.sr = r.sample_rate
            self.n_fft = r.n_fft
            self.hop = r.hop_length
            self.pad = (r.n_fft - r.hop_length) // 2  # 362 -> exact F == L // hop alignment!
            self.register_buffer("hann_win", torch.hann_window(r.n_fft, periodic=True))
            self.register_buffer("mel_fb", build_mel_filterbank(r.sample_rate, r.n_fft, r.n_mels))
            self.min_lag = max(16, int(r.sample_rate / 550.0))  # 550 Hz
            self.max_lag = min(r.n_fft // 2, int(r.sample_rate / 65.0))  # 65 Hz

        def log_mel(self, wav: torch.Tensor) -> torch.Tensor:
            """Extract [B, n_mels, F] log-mel spectrogram aligned 1-to-1 with hop=300 frames."""
            single = wav.ndim == 1
            if single:
                wav = wav.unsqueeze(0)
            wav_f32 = wav.float()
            pad_mode = "reflect" if wav_f32.shape[-1] > self.pad else "constant"
            wav_pad = F.pad(wav_f32, (self.pad, self.pad), mode=pad_mode)
            spec = torch.stft(
                wav_pad,
                n_fft=self.n_fft,
                hop_length=self.hop,
                win_length=self.n_fft,
                window=self.hann_win,
                center=False,
                return_complex=True,
            ).abs()  # [B, n_bins, F]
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

            # Windowed frame RMS energy (natural log space, matches log-mel scale)
            w_frames = frames * self.hann_win.unsqueeze(0)
            rms = torch.sqrt(torch.mean(w_frames ** 2, dim=-1) + 1e-8)  # [F]
            log_energy = torch.log(rms.clamp(min=1e-5)).unsqueeze(0)  # [1, F]

            # Fast McLeod Pitch Method (NSDF via FFT autocorrelation) — vectorized on GPU/CPU
            centered = frames - frames.mean(dim=-1, keepdim=True)
            fft_n = self.n_fft * 2
            spec_c = torch.fft.rfft(centered, n=fft_n, dim=-1)
            acf = torch.fft.irfft(spec_c * spec_c.conj(), n=fft_n, dim=-1)[:, : self.max_lag + 2]  # [F, max_lag+2]

            sq = centered ** 2
            cum_sq = torch.cumsum(sq, dim=-1)
            total_sq = cum_sq[:, -1:]
            lags = torch.arange(self.max_lag + 2, device=frames.device)
            # Energy of left slice [0 : W-tau] and right slice [tau : W]
            e_left = cum_sq[:, self.n_fft - 1 - lags]
            e_right = total_sq - F.pad(cum_sq[:, :-1], (1, 0))[:, lags]
            nsdf = (2.0 * acf) / (e_left + e_right + 1e-8)

            search = nsdf[:, self.min_lag : self.max_lag + 1]  # [F, L]
            best_val, best_idx = search.max(dim=-1)  # [F]
            best_lag = best_idx + self.min_lag

            # Parabolic peak refinement for sub-sample pitch accuracy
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
            # Smooth log-F0 representation: 0.0 for unvoiced, log(f0_hz / 50.0) in [0.26, 2.40] for voiced
            f0 = torch.where(voiced, torch.log((f0_hz / 50.0).clamp(min=1.05)), torch.zeros_like(f0_hz))

            # 3-frame median filter to eliminate single-frame octave glitches
            if n_frames >= 3:
                f0_pad = F.pad(f0.view(1, 1, -1), (1, 1), mode="replicate").view(-1)
                f0_med = f0_pad.unfold(0, 3, 1).median(dim=-1).values
                f0 = torch.where(voiced, f0_med, torch.zeros_like(f0))

            return mel, f0.unsqueeze(0), log_energy

    return AcousticFeatureExtractor(recipe).to(device).eval()


# ---------------------------------------------------------------------------
# 6. Compact Low-RAM Paradee-Vocos-Lite Student Modules (~11.6M params, <15 MiB INT8)
# ---------------------------------------------------------------------------

def build_student_models(recipe: LangRecipe):
    """Build Stage-1 TextSideStudent and Stage-2 LowRamVocosDecoder (80-bin Mel interface)."""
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
            # x: [B, C, T]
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
            # x: [B, T, C], padding_mask: [B, T] (True where padded)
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
        """Stage 1: Phoneme encoder (with sinusoidal PE + pre-ConvNeXt) -> Duration -> F0/Energy -> 80-bin Log-Mel."""

        def __init__(self, r: LangRecipe):
            super().__init__()
            self.n_mels = r.n_mels
            self.d_model = r.d_model
            self.token_emb = nn.Embedding(r.vocab_size, r.d_model)
            self.voice_emb = nn.Embedding(len(r.voices), r.d_model)

            # On-the-fly sinusoidal PE frequencies (512 bytes in ONNX vs 1 MiB table; unlimited length T!)
            div = torch.exp(torch.arange(0, r.d_model, 2, dtype=torch.float32) * (-math.log(10000.0) / r.d_model))
            self.register_buffer("pe_div", div)

            self.pre_blocks = nn.ModuleList(
                [ConvNeXtBlock1D(r.d_model, kernel_size=5, mult=2) for _ in range(r.pre_conv_layers)]
            )
            self.encoder_layers = nn.ModuleList(
                [PreNormTransformerBlock(r.d_model, nhead=4, ff_mult=3, dropout=0.05) for _ in range(r.enc_layers)]
            )
            self.enc_norm = nn.LayerNorm(r.d_model)

            # Local-context duration predictor (FastSpeech2-style depthwise conv + MLP)
            self.dur_conv = nn.Conv1d(r.d_model, r.d_model, kernel_size=3, padding=1, groups=r.d_model)
            self.dur_norm = nn.LayerNorm(r.d_model)
            self.dur_head = nn.Sequential(
                nn.Linear(r.d_model, r.d_model // 2),
                nn.GELU(),
                nn.Linear(r.d_model // 2, 1),
            )

            # Frame-rate prosody & mel decoder (variance adaptor feeds F0 + energy back into mel blocks!)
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

            # Lightweight residual Mel PostNet (quantizable Linear + depthwise ConvNeXt)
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
            # input_ids: [B, T], voice: [B], padding_mask: [B, T] (True where padded)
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
            log_dur = self.dur_head(dh).squeeze(-1)  # [B, T]
            return h, log_dur

        @staticmethod
        def length_regulate(h: torch.Tensor, durations: torch.Tensor) -> torch.Tensor:
            """ONNX opset-14+ loop-free monotonic alignment via CumSum + Range + Gather (B=1)."""
            d = durations.squeeze(0).clamp(min=1, max=64)
            cum = torch.cumsum(d, dim=0)  # [T]
            total = cum[-1]
            frame_idx = torch.arange(total, device=d.device, dtype=cum.dtype).unsqueeze(1)  # [F, 1]
            ge_count = (frame_idx >= cum.unsqueeze(0)).to(torch.int64).sum(dim=1)  # [F]
            gather_idx = ge_count.clamp(min=0, max=d.shape[0] - 1)
            expanded = torch.index_select(h.squeeze(0), 0, gather_idx)
            return expanded.unsqueeze(0)  # [1, F, C]

        @staticmethod
        def length_regulate_batch(
            h: torch.Tensor,
            durations: torch.Tensor,
            text_lengths: torch.Tensor,
            max_frames: int,
        ) -> torch.Tensor:
            """GPU-batched padded length regulator for Stage 1 training (exact gradients per utterance)."""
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
            # frame_h: [B, F, C]
            x = frame_h.transpose(1, 2)  # [B, C, F]
            for blk in self.prosody_blocks:
                x = blk(x)
            xt = x.transpose(1, 2)  # [B, F, C]
            pred_f0 = self.f0_head(xt).transpose(1, 2)          # [B, 1, F]
            pred_energy = self.energy_head(xt).transpose(1, 2)  # [B, 1, F]

            use_f0 = gt_f0 if gt_f0 is not None else pred_f0
            use_en = gt_energy if gt_energy is not None else pred_energy
            # Scale prosody features to O(1) before injecting into mel decoder
            p_in = torch.cat([use_f0, (use_en + 5.0) * 0.25], dim=1).transpose(1, 2)  # [B, F, 2]
            x = x + self.prosody_proj(p_in).transpose(1, 2)

            for blk in self.mel_blocks:
                x = blk(x)
            mel_coarse = self.mel_head(self.mel_norm(x.transpose(1, 2))).transpose(1, 2)  # [B, 80, F]

            # Lightweight residual PostNet
            px = self.post_in(mel_coarse.transpose(1, 2)).transpose(1, 2)
            for blk in self.post_blocks:
                px = blk(px)
            mel_refined = mel_coarse + self.post_out(px.transpose(1, 2)).transpose(1, 2)
            return mel_refined, mel_coarse, pred_f0, pred_energy

    class LowRamVocosDecoder(nn.Module):
        """Stage 2: 80-bin Log-Mel (+ F0/Energy) -> 8-layer ConvNeXt (dec_dim=368) -> fixed-basis iSTFT.

        All ConvNeXt blocks operate strictly at 80 Hz frame rate (`F = N_samples / 300`).
        The final `ConvTranspose1d` uses `padding=(n_fft - hop)//2 = 362`, producing exact length `F * 300`
        with zero frame shift and zero full-rate `[1, C>=8, N_samples]` intermediate tensors.
        """

        def __init__(self, r: LangRecipe):
            super().__init__()
            self.n_mels = r.n_mels
            self.n_fft = r.n_fft
            self.hop_length = r.hop_length
            self.istft_pad = (r.n_fft - r.hop_length) // 2  # 362 -> exact F * 300 output
            self.n_bins = r.n_fft // 2 + 1
            self.voice_emb = nn.Embedding(len(r.voices), r.dec_dim)

            # Separable input projection (Linear is QUInt8-quantized, depthwise k=7 gives local context)
            self.in_lin = nn.Linear(r.n_mels + 2, r.dec_dim)
            self.in_dw = nn.Conv1d(r.dec_dim, r.dec_dim, kernel_size=7, padding=3, groups=r.dec_dim)
            self.blocks = nn.ModuleList(
                [ConvNeXtBlock1D(r.dec_dim, kernel_size=7, mult=r.dec_mult) for _ in range(r.dec_layers)]
            )
            self.norm = nn.LayerNorm(r.dec_dim)
            self.spec_head = nn.Linear(r.dec_dim, self.n_bins * 2)  # log-mag + phase angle

            # Fixed Hann-windowed inverse DFT synthesis basis stored in scaled FP16 (2.0 MiB, >80 dB SNR)
            win = torch.hann_window(r.n_fft, periodic=True)
            k = torch.arange(self.n_bins, dtype=torch.float32)[:, None]
            n = torch.arange(r.n_fft, dtype=torch.float32)[None, :]
            angle = 2.0 * math.pi * k * n / r.n_fft
            scale = torch.full((self.n_bins, 1), 2.0 / r.n_fft)
            scale[0, 0] = 1.0 / r.n_fft
            scale[-1, 0] = 1.0 / r.n_fft
            cos_basis = torch.cos(angle) * scale * win[None, :]
            sin_basis = -torch.sin(angle) * scale * win[None, :]
            basis = torch.cat([cos_basis, sin_basis], dim=0).unsqueeze(1)  # [2*n_bins, 1, n_fft]
            self.register_buffer("istft_basis", basis)
            self.register_buffer("win_sq", (win ** 2).view(1, 1, r.n_fft))

        def forward(
            self,
            mel: torch.Tensor,
            f0: torch.Tensor,
            energy: torch.Tensor,
            voice: torch.Tensor,
        ) -> torch.Tensor:
            # Normalize acoustic inputs with fixed loudness-preserving affine constants
            mel_in = (mel + 5.0) * 0.25
            en_in = (energy + 5.0) * 0.25
            x_in = torch.cat([mel_in, f0, en_in], dim=1)  # [B, 82, F]
            x = self.in_lin(x_in.transpose(1, 2)).transpose(1, 2)
            x = self.in_dw(x) + self.voice_emb(voice).unsqueeze(-1)
            for blk in self.blocks:
                x = blk(x)
            h = self.norm(x.transpose(1, 2))
            spec = self.spec_head(h)  # [B, F, 2*n_bins]

            # Always execute phase trig + iSTFT overlap-add in FP32 for crisp phase accuracy & zero NaN
            with torch.amp.autocast(device_type=spec.device.type, enabled=False):
                spec_f32 = spec.float()
                log_mag, raw_phase = spec_f32.chunk(2, dim=-1)
                mag = torch.exp(log_mag.clamp(min=-10.0, max=5.0))
                real = (mag * torch.cos(raw_phase)).transpose(1, 2)  # [B, n_bins, F]
                imag = (mag * torch.sin(raw_phase)).transpose(1, 2)
                ri = torch.cat([real, imag], dim=1)  # [B, 2*n_bins, F]
                wav = F.conv_transpose1d(ri, self.istft_basis, stride=self.hop_length, padding=self.istft_pad)
                ones = torch.ones_like(ri[:1, :1, :])
                env = F.conv_transpose1d(ones, self.win_sq, stride=self.hop_length, padding=self.istft_pad)
                wav = wav / env.clamp(min=1e-4)
                return wav.squeeze(1)  # [B, F * hop_length]

    class ParadeeUnifiedONNX(nn.Module):
        """Joined single-graph ONNX inference module (`input_ids`, `speed`, `voice` -> `waveform`)."""

        def __init__(self, text_side: TextSideStudent, decoder: LowRamVocosDecoder):
            super().__init__()
            self.text_side = text_side
            self.decoder = decoder

        def forward(self, input_ids: torch.Tensor, speed: torch.Tensor, voice: torch.Tensor) -> torch.Tensor:
            h, log_dur = self.text_side.forward_encoded(input_ids, voice, padding_mask=None)
            dur = torch.round(
                torch.exp(log_dur).clamp(min=0.5, max=40.0) / speed.clamp(min=0.5, max=2.0)
            ).clamp(min=1.0, max=64.0).to(torch.int64)
            frame_h = self.text_side.length_regulate(h, dur)
            mel, _, f0, energy = self.text_side.forward_frames(frame_h)
            wav = self.decoder(mel, f0, energy, voice)
            return wav.clamp(min=-1.0, max=1.0)

    return TextSideStudent(recipe), LowRamVocosDecoder(recipe), ParadeeUnifiedONNX


# ---------------------------------------------------------------------------
# 7. Training-Only Vocoder Losses & Lightweight MPD + MRD Discriminators
#    (NEVER exported to ONNX!)
# ---------------------------------------------------------------------------

def multi_res_stft_loss(pred_wav, target_wav):
    """Multi-resolution log-STFT magnitude + spectral convergence loss (computed in FP32)."""
    import torch
    import torch.nn.functional as F

    p = pred_wav.float()
    t = target_wav.float()
    min_len = min(p.shape[-1], t.shape[-1])
    p = p[..., :min_len]
    t = t[..., :min_len]
    total = p.new_tensor(0.0)
    for n_fft, hop, win in ((512, 128, 512), (1024, 256, 1024), (2048, 512, 2048)):
        if min_len < n_fft:
            continue
        w = torch.hann_window(win, device=p.device, dtype=torch.float32)
        sp = torch.stft(p, n_fft, hop_length=hop, win_length=win, window=w, return_complex=True).abs()
        st = torch.stft(t, n_fft, hop_length=hop, win_length=win, window=w, return_complex=True).abs()
        sc = torch.norm(st - sp, p="fro") / (torch.norm(st, p="fro") + 1e-6)
        mag = F.l1_loss(torch.log(sp + 1e-5), torch.log(st + 1e-5))
        total = total + sc + mag
    return total


def build_vocoder_discriminators():
    """Training-only lightweight HiFi-GAN MPD + Vocos MRD discriminators (eliminates metallic/robotic vocoder tone)."""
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
            # x: [B, 1, T]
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
            # x: [B, 1, T] -> compute STFT mag in FP32
            with torch.amp.autocast(device_type=x.device.type, enabled=False):
                wav = x.squeeze(1).float()
                spec = torch.stft(
                    wav,
                    n_fft=self.n_fft,
                    hop_length=self.hop,
                    win_length=self.win,
                    window=self.window,
                    return_complex=True,
                ).abs()
                h = torch.log(spec + 1e-5).unsqueeze(1)  # [B, 1, F_bins, T_frames]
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
# 8. Frozen Teacher Backends (PyTorch `KModel` on GPU + ONNX Fallback)
# ---------------------------------------------------------------------------

def _ensure_import(import_name: str, pip_spec: str | None = None) -> None:
    try:
        __import__(import_name)
    except ImportError:
        pkg = pip_spec or import_name
        print(f"[deps] Installing `{pkg}`...", flush=True)
        subprocess.check_call([sys.executable, "-m", "pip", "install", "-q", pkg])


def _load_kokoro_pytorch_teacher(repo_id: str, voices: tuple[str, ...], device: str, assets_dir: pathlib.Path | None):
    """Load frozen `hexgrad/Kokoro-82M-v1.1-zh` (Apache-2.0) PyTorch `KModel` + voice style packs."""
    import torch

    _ensure_import("huggingface_hub", "huggingface_hub")
    from huggingface_hub import hf_hub_download

    try:
        from kokoro.model import KModel
    except ImportError:
        print("[Stage 0] Installing `kokoro>=0.9.4` (Apache-2.0) for GPU teacher synthesis...", flush=True)
        subprocess.check_call([sys.executable, "-m", "pip", "install", "-q", "kokoro>=0.9.4", "loguru", "munch"])
        from kokoro.model import KModel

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
        # Normalize shape to [N_styles, 256]
        if pack.ndim == 3:
            pack = pack.squeeze(1)
        voice_packs[vid] = pack

    @torch.no_grad()
    def synthesize(token_ids: list[int], voice_id: int) -> tuple[torch.Tensor, torch.Tensor]:
        ids_t = torch.tensor([token_ids], dtype=torch.long, device=device)
        pack = voice_packs[voice_id]
        s_idx = min(pack.shape[0] - 1, max(0, len(token_ids) - 2))
        ref_s = pack[s_idx : s_idx + 1]  # [1, 256]
        out = model.forward_with_tokens(ids_t, ref_s, speed=1.0)
        audio, pred_dur = out[0], out[1]
        return audio.detach().float().reshape(-1), pred_dur.detach().long().reshape(-1)

    print(f"[Stage 0] Loaded PyTorch KModel teacher ({repo_id}) on {device} with voices={voices}", flush=True)
    return synthesize


def _load_kokoro_onnx_teacher(assets_dir: pathlib.Path, device: str):
    """Load frozen Kokoro ONNX (`model.int8.onnx` or `model.onnx`) + `voices.bin` returning `(audio, pred_dur)`."""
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
    # Map student voice_id -> voices.bin sid (0=af_maple, 1=zf_001 -> sid 3 in 103-voice pack or sid 1 in 2spk pack)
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
# 9. Two-Stage Batched GPU Training + Smoke + ONNX INT8 Export Pipeline
# ---------------------------------------------------------------------------

def verify_license_gate() -> None:
    manifest = json.loads(MANIFEST_PATH.read_text(encoding="utf-8"))
    errors = audit_manifest(manifest)
    if errors:
        raise RuntimeError(f"License gate FAILED on {MANIFEST_PATH}: {errors}")
    print(f"[GATE] PASS {MANIFEST_PATH.name} (id={manifest['id']}, target={manifest['target']})")


def _load_cached_items(meta_path: pathlib.Path) -> list[dict[str, Any]]:
    """Load cached teacher feature items (supports both chunked shard lists and single-item .pt files)."""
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


def _unpack_wav(item: dict[str, Any]):
    import torch

    if "wav_i16" in item:
        return item["wav_i16"].float() / 32767.0
    return item["wav"].float()


def stage_cache_teacher_features(
    recipe: LangRecipe,
    work_dir: pathlib.Path,
    max_utterances: int,
    smoke: bool,
    device: str,
    seed: int,
    kokoro_assets_dir: pathlib.Path | None,
    teacher_backend: str,
    bench_json: pathlib.Path | None,
    offline_prompts_only: bool,
) -> pathlib.Path:
    """Stage 0: Extract/cache teacher durations (80 Hz), 80-bin log-mel, F0, energy, and 24 kHz audio shards."""
    import torch
    import torch.nn.functional as F

    cache_dir = work_dir / f"teacher_cache_{recipe.lang}"
    cache_dir.mkdir(parents=True, exist_ok=True)
    meta_path = cache_dir / "shards.json"

    if smoke:
        extractor = build_acoustic_extractor(recipe, device="cpu")
        items: list[dict[str, Any]] = []
        n_items = min(max_utterances, 12)
        for idx in range(n_items):
            t_len = 20 + (idx % 4) * 6
            voice_id = idx % len(recipe.voices)
            if recipe.lang == "ko":
                ids = hangul_to_jamo_ids("안녕하세요, 공항철도 승강장이 어디에 있나요?")[:t_len]
                input_ids = torch.tensor(ids, dtype=torch.long)
            else:
                input_ids = torch.randint(1, recipe.vocab_size, (t_len,), dtype=torch.long)
                input_ids[0] = 0
                input_ids[-1] = 0
            durs = torch.randint(3, 7, (input_ids.numel(),), dtype=torch.long)
            n_frames = int(durs.sum().item())
            t_axis = torch.arange(n_frames * recipe.hop_length, dtype=torch.float32) / recipe.sample_rate
            freq = 160.0 + 30.0 * (idx % 5)
            wav = (0.25 * torch.sin(2.0 * math.pi * freq * t_axis) + 0.08 * torch.sin(4.0 * math.pi * freq * t_axis))
            wav = wav + 0.01 * torch.randn_like(wav)
            mel, f0, energy = extractor.extract_all(wav)
            items.append(
                {
                    "input_ids": input_ids,
                    "voice": voice_id,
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
            json.dumps({"lang": recipe.lang, "smoke": True, "n_items": len(items), "shards": [str(shard_p)]}, indent=2)
        )
        print(f"[Stage 0 smoke] Wrote {len(items)} synthetic acoustic shards (mel=80, hop={recipe.hop_length}) -> {cache_dir}")
        return meta_path

    # Reuse existing non-smoke cache if already populated to >= 95% of requested max_utterances
    if meta_path.exists():
        old = json.loads(meta_path.read_text(encoding="utf-8"))
        if not old.get("smoke") and int(old.get("n_items", 0)) >= int(max_utterances * 0.95):
            if all(pathlib.Path(p).exists() for p in old.get("shards", [])):
                print(f"[Stage 0] Reusing existing cache ({old['n_items']} items) at {meta_path}")
                return meta_path

    if recipe.lang != "zh_en":
        raise NotImplementedError(
            f"Full GPU Stage 0 teacher extraction is currently implemented for --lang zh_en; "
            f"--lang {recipe.lang} supports --smoke validation."
        )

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

    # Choose teacher backend: prefer GPU PyTorch KModel on CUDA, or ONNX when explicitly requested / local CPU
    has_onnx = (assets_dir / "model.onnx").exists() or (assets_dir / "model.int8.onnx").exists()
    use_onnx = (teacher_backend == "onnx") or (teacher_backend == "auto" and device != "cuda" and has_onnx)
    if use_onnx:
        synthesize_fn = _load_kokoro_onnx_teacher(assets_dir, device)
    else:
        synthesize_fn = _load_kokoro_pytorch_teacher(recipe.teacher_repo, recipe.voices, device, assets_dir)

    extractor = build_acoustic_extractor(recipe, device=device)
    raw_pairs = collect_zh_en_texts(
        max_utterances=int(max_utterances * 1.15) + 64,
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
    t0 = time.time()

    for lang_tag, txt in raw_pairs:
        if kept >= max_utterances:
            break
        res = frontend.phonemize(txt, lang=lang_tag, max_tokens=260)
        # Drop high-OOV pure English sentences to keep teacher pronunciation clean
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
        rms_all = float(torch.sqrt(torch.mean(audio ** 2)).item())
        if rms_all < 0.004:
            skipped += 1
            continue

        # Convert Kokoro 40 Hz durations (600 samples/tick) -> exact 80 Hz frames (300 samples/frame)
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

        # Peak-safe normalization (only attenuate if clipping > 0.98)
        peak = float(audio.abs().max().item())
        if peak > 0.98:
            audio = audio * (0.98 / peak)

        mel, f0, energy = extractor.extract_all(audio)
        if mel.shape[-1] != n_frames:
            skipped += 1
            continue

        cur_chunk.append(
            {
                "input_ids": torch.tensor(token_ids, dtype=torch.long),
                "voice": voice_id,
                "durations": dur_80hz.cpu(),
                "mel": mel.to(torch.float16).cpu(),
                "f0": f0.to(torch.float16).cpu(),
                "energy": energy.to(torch.float16).cpu(),
                "wav_i16": (audio.clamp(-1.0, 1.0) * 32767.0).to(torch.int16).cpu(),
            }
        )
        kept += 1
        voice_counts[voice_id] += 1
        total_sec += target_samples / recipe.sample_rate

        if len(cur_chunk) >= chunk_size:
            sp = cache_dir / f"chunk_{len(shard_paths):04d}.pt"
            torch.save(cur_chunk, sp)
            shard_paths.append(str(sp))
            cur_chunk = []

        if kept % 250 == 0 or kept == max_utterances:
            el = max(time.time() - t0, 1e-3)
            print(
                f"  [Stage 0] cached {kept}/{max_utterances} (skipped={skipped}) | "
                f"audio={total_sec / 60.0:.1f}min | voices={voice_counts} | "
                f"rate={kept / el:.1f} utt/s (RTF={el / max(total_sec, 1e-3):.4f})",
                flush=True,
            )

    if cur_chunk:
        sp = cache_dir / f"chunk_{len(shard_paths):04d}.pt"
        torch.save(cur_chunk, sp)
        shard_paths.append(str(sp))

    if kept == 0:
        raise RuntimeError("Stage 0 failed to synthesize any valid teacher utterances!")

    meta_path.write_text(
        json.dumps(
            {
                "lang": recipe.lang,
                "smoke": False,
                "teacher": recipe.teacher_repo,
                "n_items": kept,
                "audio_hours": round(total_sec / 3600.0, 3),
                "voice_counts": voice_counts,
                "shards": shard_paths,
            },
            indent=2,
        ),
        encoding="utf-8",
    )
    print(
        f"[Stage 0] Done: {kept} utterances ({total_sec / 3600.0:.2f}h 24 kHz audio) "
        f"in {time.time() - t0:.1f}s -> {meta_path}",
        flush=True,
    )
    return meta_path


def _cosine_lr_lambda(step: int, total_steps: int, warmup_steps: int, min_ratio: float = 0.03) -> float:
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
    """Stage 1: GPU-batched padded distillation of TextSideStudent (durations, F0, energy, 80-bin log-mel)."""
    import torch
    import torch.nn.functional as F

    text_side, _, _ = build_student_models(recipe)
    text_side.to(device)
    n_params = sum(p.numel() for p in text_side.parameters())
    print(f"[Stage 1] TextSideStudent ({recipe.lang}): {n_params / 1e6:.2f}M params on {device}", flush=True)

    all_items = _load_cached_items(meta_path)
    n_val = 1 if len(all_items) < 32 else min(64, max(8, len(all_items) // 50))
    val_items = all_items[:n_val]
    train_items = all_items[n_val:] if len(all_items) > n_val else all_items
    bs = min(batch_size, len(train_items))

    opt = torch.optim.AdamW(text_side.parameters(), lr=lr, betas=(0.9, 0.98), weight_decay=1e-2)
    warmup = min(300, max(1, steps // 20))
    sched = torch.optim.lr_scheduler.LambdaLR(opt, lr_lambda=lambda s: _cosine_lr_lambda(s, steps, warmup))

    use_amp = (device == "cuda") and not smoke
    amp_dtype = torch.bfloat16 if (use_amp and torch.cuda.is_bf16_supported()) else torch.float16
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

    def masked_l1(pred: torch.Tensor, target: torch.Tensor, mask: torch.Tensor) -> torch.Tensor:
        diff = (pred - target).abs() * mask
        denom = mask.sum() * (pred.numel() / max(mask.numel(), 1))
        return diff.sum() / denom.clamp(min=1.0)

    @torch.no_grad()
    def evaluate() -> tuple[float, float]:
        text_side.eval()
        ids, durs, t_mask, t_lens, voices, mels, f0s, ens, f_mask, max_f = collate_batch(val_items)
        with torch.amp.autocast(device_type=device, dtype=amp_dtype, enabled=use_amp):
            h, pred_log_dur = text_side.forward_encoded(ids, voices, padding_mask=~t_mask)
            dur_l1 = masked_l1(pred_log_dur, torch.log(durs.float().clamp(min=1.0)), t_mask.float())
            frame_h = text_side.length_regulate_batch(h, durs, t_lens, max_f)
            mel_ref, _, _, _ = text_side.forward_frames(frame_h)  # free-running prosody!
            mel_l1 = masked_l1(mel_ref, mels, f_mask)
        text_side.train()
        return float(mel_l1.item()), float(dur_l1.item())

    rng = random.Random(42 + start_step)
    t0 = time.time()
    last_loss = 0.0
    text_side.train()

    for step in range(start_step + 1, steps + 1):
        batch = [train_items[rng.randrange(len(train_items))] for _ in range(bs)]
        ids, durs, t_mask, t_lens, voices, mels, f0s, ens, f_mask, max_f = collate_batch(batch)

        # Scheduled prosody teacher forcing: 100% first half, linear decay to 0% by 80% of steps
        tf_prob = max(0.0, min(1.0, (0.8 - step / max(1, steps)) / 0.35))
        use_gt_prosody = (not smoke) and (rng.random() < tf_prob)

        with torch.amp.autocast(device_type=device, dtype=amp_dtype, enabled=use_amp):
            h, pred_log_dur = text_side.forward_encoded(ids, voices, padding_mask=~t_mask)
            dur_loss = masked_l1(pred_log_dur, torch.log(durs.float().clamp(min=1.0)), t_mask.float())
            frame_h = text_side.length_regulate_batch(h, durs, t_lens, max_f)
            mel_ref, mel_coarse, pred_f0, pred_en = text_side.forward_frames(
                frame_h,
                gt_f0=f0s if use_gt_prosody else None,
                gt_energy=ens if use_gt_prosody else None,
            )
            f0_loss = masked_l1(pred_f0, f0s, f_mask)
            en_loss = masked_l1(pred_en, ens, f_mask)
            mel_c_loss = masked_l1(mel_coarse, mels, f_mask)
            mel_r_loss = masked_l1(mel_ref, mels, f_mask)
            loss = dur_loss + f0_loss + en_loss + mel_c_loss + 2.0 * mel_r_loss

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
            v_mel, v_dur = evaluate()
            el = time.time() - t0
            print(
                f"  [Stage 1 step {step:5d}/{steps}] loss={last_loss:.4f} "
                f"(dur={dur_loss.item():.3f} f0={f0_loss.item():.3f} mel={mel_r_loss.item():.3f}) "
                f"val_mel={v_mel:.4f} val_dur={v_dur:.4f} lr={sched.get_last_lr()[0]:.2e} t={el:.1f}s",
                flush=True,
            )
            if v_mel < best_val:
                best_val = v_mel
                torch.save(text_side.state_dict(), ckpt_path)
            if not smoke and (step % max(1000, log_every) == 0 or step == steps):
                torch.save(
                    {"model": text_side.state_dict(), "opt": opt.state_dict(), "sched": sched.state_dict(), "step": step, "best_val": best_val},
                    resume_path,
                )
                state["stage1Step"] = step
                state["stage1Loss"] = round(last_loss, 5)
                state["stage1ValMelL1"] = round(best_val, 5)
                run.save_state(state, sync_files=[ckpt_path])

    if not ckpt_path.exists():
        torch.save(text_side.state_dict(), ckpt_path)
    state["stage1Loss"] = round(last_loss, 5)
    state["stage1ValMelL1"] = round(best_val, 5)
    run.save_state(state, sync_files=[ckpt_path])
    return ckpt_path


def stage_train_decoder(
    recipe: LangRecipe,
    meta_path: pathlib.Path,
    text_ckpt: pathlib.Path | None,
    run: ResumableRun,
    steps: int,
    batch_size: int,
    seg_frames: int,
    gan_warmup_steps: int,
    lr: float,
    device: str,
    smoke: bool,
) -> pathlib.Path:
    """Stage 2: GPU-batched LowRamVocosDecoder training on random slices with Mel + MR-STFT + LiteMPD/LiteMRD GAN."""
    import torch
    import torch.nn.functional as F

    if device == "cuda":
        torch.backends.cudnn.benchmark = True

    _, decoder, _ = build_student_models(recipe)
    decoder.to(device)
    disc = build_vocoder_discriminators().to(device)
    extractor = build_acoustic_extractor(recipe, device=device)

    n_params = sum(p.numel() for p in decoder.parameters())
    d_params = sum(p.numel() for p in disc.parameters())
    print(
        f"[Stage 2] LowRamVocosDecoder ({recipe.lang}): {n_params / 1e6:.2f}M params "
        f"(+ {d_params / 1e6:.2f}M train-only MPD+MRD disc) on {device}, seg={seg_frames}f ({seg_frames * recipe.hop_length / recipe.sample_rate:.2f}s)",
        flush=True,
    )

    # Optional frozen Stage 1 text_side for last 15% predicted-mel adaptation (bridges train/inference gap!)
    frozen_text_side = None
    if text_ckpt is not None and text_ckpt.exists() and not smoke:
        ts, _, _ = build_student_models(recipe)
        ts.load_state_dict(torch.load(text_ckpt, map_location=device, weights_only=True))
        ts.to(device).eval()
        for p in ts.parameters():
            p.requires_grad_(False)
        frozen_text_side = ts
        print(f"  [Stage 2] Loaded frozen Stage 1 {text_ckpt.name} for late-stage predicted-mel adaptation", flush=True)

    all_items = _load_cached_items(meta_path)
    bs = min(batch_size, len(all_items))
    seg_samples = seg_frames * recipe.hop_length

    opt_g = torch.optim.AdamW(decoder.parameters(), lr=lr, betas=(0.8, 0.9), weight_decay=1e-2)
    opt_d = torch.optim.AdamW(disc.parameters(), lr=lr, betas=(0.8, 0.9), weight_decay=1e-2)
    warmup = min(500, max(1, steps // 25))
    gan_total = max(1, steps - gan_warmup_steps)
    sched_g = torch.optim.lr_scheduler.LambdaLR(opt_g, lr_lambda=lambda s: _cosine_lr_lambda(s, steps, warmup))
    sched_d = torch.optim.lr_scheduler.LambdaLR(opt_d, lr_lambda=lambda s: _cosine_lr_lambda(s, gan_total, min(200, max(1, gan_total // 20))))

    use_amp = (device == "cuda") and not smoke
    amp_dtype = torch.bfloat16 if (use_amp and torch.cuda.is_bf16_supported()) else torch.float16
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

    def sample_slice_batch(use_pred_mel: bool = False):
        mels = torch.zeros((bs, recipe.n_mels, seg_frames), dtype=torch.float32)
        f0s = torch.zeros((bs, 1, seg_frames), dtype=torch.float32)
        ens = torch.zeros((bs, 1, seg_frames), dtype=torch.float32)
        wavs = torch.zeros((bs, seg_samples), dtype=torch.float32)
        voices = torch.zeros((bs,), dtype=torch.long)

        chosen = [all_items[rng.randrange(len(all_items))] for _ in range(bs)]
        pred_override: list[tuple[torch.Tensor, torch.Tensor, torch.Tensor]] | None = None
        if use_pred_mel and frozen_text_side is not None:
            with torch.no_grad():
                t_lens = [int(it["input_ids"].numel()) for it in chosen]
                f_lens = [int(it["mel"].shape[-1]) for it in chosen]
                max_t, max_f = max(t_lens), max(f_lens)
                ids_b = torch.zeros((bs, max_t), dtype=torch.long, device=device)
                dur_b = torch.ones((bs, max_t), dtype=torch.long, device=device)
                t_mask_b = torch.zeros((bs, max_t), dtype=torch.bool, device=device)
                v_b = torch.tensor([int(it["voice"]) for it in chosen], dtype=torch.long, device=device)
                for b, it in enumerate(chosen):
                    tl = t_lens[b]
                    ids_b[b, :tl] = it["input_ids"].to(device)
                    dur_b[b, :tl] = it["durations"].to(device)
                    t_mask_b[b, :tl] = True
                with torch.amp.autocast(device_type=device, dtype=amp_dtype, enabled=use_amp):
                    h_b, _ = frozen_text_side.forward_encoded(ids_b, v_b, padding_mask=~t_mask_b)
                    fh_b = frozen_text_side.length_regulate_batch(h_b, dur_b, torch.tensor(t_lens, device=device), max_f)
                    pm_b, _, pf0_b, pen_b = frozen_text_side.forward_frames(fh_b)
                pred_override = [
                    (pm_b[b, :, : f_lens[b]].float().cpu(), pf0_b[b, :, : f_lens[b]].float().cpu(), pen_b[b, :, : f_lens[b]].float().cpu())
                    for b in range(bs)
                ]

        for b, it in enumerate(chosen):
            if pred_override is not None and (b % 2 == 0):
                m_src, f0_src, en_src = pred_override[b]
            else:
                m_src = it["mel"].float()
                f0_src = it["f0"].float()
                en_src = it["energy"].float()
            w_src = _unpack_wav(it)
            voices[b] = int(it["voice"])
            fl = m_src.shape[-1]
            if fl >= seg_frames:
                st = rng.randint(0, fl - seg_frames)
                mels[b] = m_src[:, st : st + seg_frames]
                f0s[b] = f0_src[:, st : st + seg_frames]
                ens[b] = en_src[:, st : st + seg_frames]
                ws = st * recipe.hop_length
                seg_w = w_src[ws : ws + seg_samples]
                wavs[b, : seg_w.numel()] = seg_w
            else:
                mels[b, :, :fl] = m_src
                f0s[b, :, :fl] = f0_src
                ens[b, :, :fl] = en_src
                wl = min(w_src.numel(), seg_samples)
                wavs[b, :wl] = w_src[:wl]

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
    last_g_loss = 0.0
    last_d_loss = 0.0
    adapt_start = int(steps * 0.85)

    for step in range(start_step + 1, steps + 1):
        use_gan = step > gan_warmup_steps
        use_pred_adapt = (frozen_text_side is not None) and (step > adapt_start)
        gt_mel, gt_f0, gt_en, voices, gt_wav = sample_slice_batch(use_pred_mel=use_pred_adapt)

        with torch.amp.autocast(device_type=device, dtype=amp_dtype, enabled=use_amp):
            pred_wav = decoder(gt_mel, gt_f0, gt_en, voices)

        # 1. Discriminator step (active after warmup)
        if use_gan:
            opt_d.zero_grad(set_to_none=True)
            with torch.amp.autocast(device_type=device, dtype=amp_dtype, enabled=use_amp):
                real_logits, _ = disc(gt_wav)
                fake_logits, _ = disc(pred_wav.detach())
                loss_d = sum(
                    torch.mean(F.relu(1.0 - rl)) + torch.mean(F.relu(1.0 + fl))
                    for rl, fl in zip(real_logits, fake_logits)
                ) / len(real_logits)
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

        # 2. Generator step: 45 * Mel_L1 + 2.0 * MR_STFT + (Hinge Adv + 2.0 * FM after warmup)
        opt_g.zero_grad(set_to_none=True)
        with torch.amp.autocast(device_type=device, dtype=amp_dtype, enabled=use_amp):
            pred_mel = extractor.log_mel(pred_wav)
            target_mel_from_wav = extractor.log_mel(gt_wav)
            loss_mel = F.l1_loss(pred_mel, target_mel_from_wav)
            loss_stft = multi_res_stft_loss(pred_wav, gt_wav)
            loss_g = 45.0 * loss_mel + 2.0 * loss_stft

            if use_gan:
                with torch.no_grad():
                    _, real_fmaps = disc(gt_wav)
                fake_logits, fake_fmaps = disc(pred_wav)
                loss_adv = sum(torch.mean(F.relu(1.0 - fl)) for fl in fake_logits) / len(fake_logits)
                loss_fm = pred_wav.new_tensor(0.0)
                n_fm = 0
                for r_sub, f_sub in zip(real_fmaps, fake_fmaps):
                    for rf, ff in zip(r_sub, f_sub):
                        loss_fm = loss_fm + F.l1_loss(ff, rf)
                        n_fm += 1
                loss_fm = loss_fm / max(1, n_fm)
                loss_g = loss_g + loss_adv + 2.0 * loss_fm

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

        sched_g.step()
        last_mel_l1 = float(loss_mel.item())
        last_g_loss = float(loss_g.item())

        log_every = max(1, steps // 16) if not smoke else max(1, steps // 2)
        if step == 1 or step % log_every == 0 or step == steps:
            el = time.time() - t0
            phase_tag = "adapt" if use_pred_adapt else ("gan" if use_gan else "warmup")
            print(
                f"  [Stage 2 step {step:5d}/{steps} {phase_tag:6s}] "
                f"mel_l1={last_mel_l1:.4f} stft={loss_stft.item():.3f} "
                f"g={last_g_loss:.3f} d={last_d_loss:.3f} lr={sched_g.get_last_lr()[0]:.2e} t={el:.1f}s",
                flush=True,
            )

        if not smoke and (step % 2500 == 0 or step == steps):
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
            state["stage2GLoss"] = round(last_g_loss, 5)
            run.save_state(state, sync_files=[ckpt_path])

    torch.save(decoder.state_dict(), ckpt_path)
    state["stage2MelL1"] = round(last_mel_l1, 5)
    state["stage2GLoss"] = round(last_g_loss, 5)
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


def _pack_large_convtranspose_fp16(onnx_path: pathlib.Path) -> int:
    """Store fixed iSTFT ConvTranspose basis (>=256K floats) in FP16 + Cast(FP32) to save ~2 MiB (>80 dB SNR)."""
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
    cast_nodes: dict[str, onnx.NodeProto] = {}
    for init in g.initializer:
        if init.name in ct_weight_names:
            arr_f32 = numpy_helper.to_array(init).astype(np.float32)
            # Scale so max abs is ~1.0 in FP16 for full 11-bit mantissa precision, then rescale in FP32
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
        # Only 1-channel waveform synthesis (or 1-channel window envelope) may operate at sample rate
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
    run: ResumableRun,
    kokoro_assets_dir: pathlib.Path | None = None,
    bench_json: pathlib.Path | None = None,
    smoke: bool = False,
) -> tuple[pathlib.Path, pathlib.Path, dict[str, Any]]:
    """Stage 3: Export single-graph ONNX (no discriminators!), QUInt8 quantize, verify ORT + 13s RAM guard."""
    _ensure_import("onnx", "onnx")
    _ensure_import("onnxruntime", "onnxruntime")
    import numpy as np
    import onnxruntime as ort
    from onnxruntime.quantization import QuantType, quantize_dynamic
    import torch

    text_side, decoder, unified_cls = build_student_models(recipe)
    text_side.load_state_dict(torch.load(text_ckpt, map_location="cpu", weights_only=True))
    decoder.load_state_dict(torch.load(dec_ckpt, map_location="cpu", weights_only=True))
    model = unified_cls(text_side, decoder).eval()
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

    # Short + mid + long (~13s) dynamic-length ORT verification across both voices & speeds
    wav_short = sess.run(
        ["waveform"],
        {
            "input_ids": np.array([[0, 5, 8, 12, 16, 22, 14, 9, 0]], dtype=np.int64),
            "speed": np.array([1.0], dtype=np.float32),
            "voice": np.array([0], dtype=np.int64),
        },
    )[0]
    assert np.isfinite(wav_short).all() and wav_short.size > 0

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
    long_dur_s = wav_long.size / recipe.sample_rate

    # In non-smoke zh_en runs, synthesize 4 audition WAVs from `model-tts-public-v1.json` (inference-only!)
    sample_wavs: list[pathlib.Path] = []
    if not smoke and recipe.lang == "zh_en":
        assets_dir = _resolve_kokoro_assets_dir(kokoro_assets_dir)
        b_path = _resolve_bench_json_path(bench_json)
        if assets_dir is not None and b_path is not None:
            fe = MTKokoroFrontEnd(assets_dir)
            b_items = {it["id"]: it["text"] for it in json.loads(b_path.read_text(encoding="utf-8")).get("items", [])}
            for bid in ("tts-sc-en-01", "tts-sc-zh-01", "tts-cs-mix-01", "tts-lp-zh-01"):
                txt = b_items.get(bid)
                if not txt:
                    continue
                pr = fe.phonemize(txt)
                if not pr["chunks"]:
                    continue
                w = sess.run(
                    ["waveform"],
                    {
                        "input_ids": np.array([pr["chunks"][0]], dtype=np.int64),
                        "speed": np.array([1.0], dtype=np.float32),
                        "voice": np.array([pr["voice_id"]], dtype=np.int64),
                    },
                )[0]
                wp = run.work_dir / f"sample_{bid}.wav"
                _write_wav_16bit(wp, w, recipe.sample_rate)
                sample_wavs.append(wp)

    fp32_mib = fp32_path.stat().st_size / 1048576.0
    int8_mib = int8_path.stat().st_size / 1048576.0
    cfg_path = run.work_dir / f"config_{recipe.lang}.json"
    cfg_path.write_text(
        json.dumps(
            {
                "model_type": "paradee_vocos_lite",
                "lang": recipe.lang,
                "teacher": recipe.teacher_repo,
                "license": "Apache-2.0",
                "sample_rate": recipe.sample_rate,
                "n_mels": recipe.n_mels,
                "n_fft": recipe.n_fft,
                "hop_length": recipe.hop_length,
                "n_token": recipe.vocab_size,
                "voices": list(recipe.voices),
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
    metrics = {
        "totalParams": total_params,
        "fp32MiB": round(fp32_mib, 2),
        "int8MiB": round(int8_mib, 2),
        "shortSamples": int(wav_short.size),
        "longSamples": int(wav_long.size),
        "longDurSec": round(long_dur_s, 2),
        "longInferMs": round(long_ms, 1),
        "zeroFullRateMultiChannel": ram_audit["zeroFullRateMultiChannel"],
        "sampleWavs": [p.name for p in sample_wavs],
    }
    print(
        f"[Stage 3] Exported {int8_path.name}: params={total_params / 1e6:.2f}M "
        f"fp32={fp32_mib:.2f}MiB -> int8={int8_mib:.2f}MiB | "
        f"ORT short={wav_short.size / recipe.sample_rate:.2f}s, long={long_dur_s:.2f}s ({long_ms:.0f}ms CPU-1T) | "
        f"zeroFullRateMultiChannel={ram_audit['zeroFullRateMultiChannel']} (ConvTranspose={ram_audit['convTransposeNodes']})",
        flush=True,
    )
    if sample_wavs:
        run.save_state(run.load_state(), sync_files=[int8_path, cfg_path, *sample_wavs])
    return fp32_path, int8_path, metrics


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="BEL-466 Phase 2 Paradee-Vocos-Lite two-stage distillation (Colab A100/L4)")
    parser.add_argument("--lang", choices=sorted(RECIPES.keys()), required=True)
    parser.add_argument("--stage", choices=("all", "cache", "text", "decoder", "export"), default="all")
    parser.add_argument("--work-dir", type=pathlib.Path, default=pathlib.Path("./paradee_distill_work"))
    parser.add_argument("--persist-dir", type=pathlib.Path, default=None)
    parser.add_argument("--kokoro-assets-dir", type=pathlib.Path, default=None)
    parser.add_argument("--teacher-backend", choices=("auto", "pytorch", "onnx"), default="auto")
    parser.add_argument("--exclude-bench-json", type=pathlib.Path, default=None)
    parser.add_argument("--max-utterances", type=int, default=4000)
    parser.add_argument("--steps-text", type=int, default=6000)
    parser.add_argument("--steps-decoder", type=int, default=20000)
    parser.add_argument("--batch-size-text", type=int, default=32)
    parser.add_argument("--batch-size-decoder", type=int, default=32)
    parser.add_argument("--seg-frames", type=int, default=80)
    parser.add_argument("--gan-warmup-steps", type=int, default=2000)
    parser.add_argument("--lr-text", type=float, default=5e-4)
    parser.add_argument("--lr-decoder", type=float, default=2e-4)
    parser.add_argument("--lr", type=float, default=None, help="Optional single LR override for both stages")
    parser.add_argument("--seed", type=int, default=42)
    parser.add_argument("--offline-prompts-only", action="store_true", help="Use only built-in CC0 prompts (no HF corpus download)")
    parser.add_argument("--smoke", action="store_true", help="Run fast synthetic end-to-end verification")
    args = parser.parse_args(argv)

    verify_license_gate()
    seed_everything(args.seed)
    recipe = RECIPES[args.lang]

    import torch

    device = "cuda" if torch.cuda.is_available() else "cpu"
    steps_t = 6 if args.smoke else args.steps_text
    steps_d = 6 if args.smoke else args.steps_decoder
    gan_warm = 2 if args.smoke else args.gan_warmup_steps
    seg_f = 32 if args.smoke else args.seg_frames
    lr_t = args.lr if args.lr is not None else args.lr_text
    lr_d = args.lr if args.lr is not None else args.lr_decoder
    run = ResumableRun(f"bel466-paradee-{args.lang}", args.work_dir, args.persist_dir)
    bench_json = _resolve_bench_json_path(args.exclude_bench_json)

    print(
        f"[BEL-466] lang={recipe.lang} teacher={recipe.teacher_repo} ({recipe.teacher_license}) "
        f"voices={recipe.voices} est_A100={recipe.est_a100_min:.0f}min smoke={args.smoke} device={device}",
        flush=True,
    )

    meta_path = run.work_dir / f"teacher_cache_{recipe.lang}" / "shards.json"
    text_ckpt = run.work_dir / f"text_side_{recipe.lang}.pt"
    dec_ckpt = run.work_dir / f"decoder_{recipe.lang}.pt"

    if args.stage in ("all", "cache"):
        meta_path = stage_cache_teacher_features(
            recipe=recipe,
            work_dir=run.work_dir,
            max_utterances=args.max_utterances,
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
            lr=lr_d,
            device=device,
            smoke=args.smoke,
        )
    if args.stage in ("all", "export"):
        fp32_p, int8_p, exp_metrics = stage_export_onnx_int8(
            recipe=recipe,
            text_ckpt=text_ckpt,
            dec_ckpt=dec_ckpt,
            run=run,
            kokoro_assets_dir=args.kokoro_assets_dir,
            bench_json=bench_json,
            smoke=args.smoke,
        )
        run.emit_ledger(
            manifest_id="bel466-tts-lite-train",
            artifacts=[fp32_p, int8_p, run.work_dir / f"config_{recipe.lang}.json"],
            metrics={"lang": recipe.lang, "smoke": args.smoke, **exp_metrics},
        )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
