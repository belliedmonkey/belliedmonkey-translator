#!/usr/bin/env python3
"""Regression tests for metrics_12lang.py CJK/Thai adjacent ASCII-digit/Latin tokenization."""
import unittest

from metrics_12lang import corpus_error_rate, tokenize_for_lang


class TestMetrics12Lang(unittest.TestCase):
    def test_zh_digit_adjacent_to_han_does_not_swallow_sentence(self):
        # Regression: Python str.isalnum() is True for CJK chars, which previously caused
        # "15米" / "2011年8月完工" to merge into single Latin-alnum tokens and inflate FL_ZH_03 CER to 60%.
        ref = "桥下垂直净空 15 米。该项目于 2011 年 8 月完工，但直到 2017 年 3 月才开始通车。"
        hyp = "桥下垂直近空15米,该项目于2011年8月完工,但直到2017年3月才开始通车。"
        self.assertEqual(
            tokenize_for_lang("zh", "15米2011年"),
            ["15", "米", "2011", "年"],
        )
        sc = corpus_error_rate("zh", [ref], [hyp])
        self.assertEqual(sc["errors"], 1)  # Only 净 -> 近
        self.assertLess(sc["ratePct"], 4.0)

    def test_ja_digit_adjacent_to_kanji(self):
        self.assertEqual(tokenize_for_lang("ja", "遅延を1秒以内に"), ["遅", "延", "を", "1", "秒", "以", "内", "に"])

    def test_th_digit_adjacent_to_thai(self):
        self.assertEqual(tokenize_for_lang("th", "15บาท"), ["15", "บ", "า", "ท"])


if __name__ == "__main__":
    unittest.main()
