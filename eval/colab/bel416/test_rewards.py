#!/usr/bin/env python3
"""Unit tests for BEL-416 deterministic RLVR rewards (pseg_reward.py & l12_reward.py)."""

from __future__ import annotations

import json
import sys
import pathlib

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
import pseg_reward as PR
import l12_reward as LR


def test_pseg_rewards() -> None:
    # 1. Exact force=true pass
    s_force = {
        "buffer": "Mr. Zhang arrived at 5 p.m. The bill is 3,500 dollars.",
        "force": True,
        "sourceLang": "en",
        "targetLang": "zh-CN",
        "gold_segments": [
            {"source": "Mr. Zhang arrived at 5 p.m.", "translation": "张先生下午5点到达。"},
            {"source": "The bill is 3,500 dollars.", "translation": "账单是3500美元。"},
        ],
        "gold_remainder": "",
    }
    good_raw = json.dumps({
        "segments": [
            {"source": "Mr. Zhang arrived at 5 p.m.", "translation": "张先生下午5点到达。"},
            {"source": "The bill is 3,500 dollars.", "translation": "账单是3,500美元。"},
        ],
        "remainder": "",
    }, ensure_ascii=False)
    r_good = PR.score_pseg_rollout(good_raw, s_force)
    assert r_good["formatOk"] and r_good["contractPass"], r_good
    assert r_good["reward"] > 0.85, r_good

    # 2. force=true with non-empty remainder MUST fail contract and score much lower
    bad_rem = json.dumps({
        "segments": [{"source": "Mr. Zhang arrived at 5 p.m.", "translation": "张先生下午5点到达。"}],
        "remainder": "The bill is 3,500 dollars.",
    }, ensure_ascii=False)
    r_bad_rem = PR.score_pseg_rollout(bad_rem, s_force)
    assert not r_bad_rem["contractPass"], r_bad_rem
    assert r_bad_rem["reward"] < 0.45, r_bad_rem

    # 3. SEG_ABBR split (splitting after Mr.) MUST fail r_abbr and contract
    bad_abbr = json.dumps({
        "segments": [
            {"source": "Mr.", "translation": "先生"},
            {"source": "Zhang arrived at 5 p.m.", "translation": "张下午5点到达。"},
            {"source": "The bill is 3,500 dollars.", "translation": "账单是3500美元。"},
        ],
        "remainder": "",
    }, ensure_ascii=False)
    r_bad_abbr = PR.score_pseg_rollout(bad_abbr, s_force)
    assert r_bad_abbr["components"]["r_abbr"] == 0.0, r_bad_abbr
    assert not r_bad_abbr["contractPass"], r_bad_abbr

    # 4. force=false incomplete tail holding (exact M2 seg-en-03 failure mode)
    s_hold = {
        "buffer": "Aerosmith have cancelled their concerts. Today, the only insects that cannot fold back their wings are",
        "force": False,
        "sourceLang": "en",
        "targetLang": "zh-CN",
        "gold_segments": [
            {"source": "Aerosmith have cancelled their concerts.", "translation": "空中铁匠乐队已取消演唱会。"},
        ],
        "gold_remainder": "Today, the only insects that cannot fold back their wings are",
    }
    good_hold = json.dumps({
        "segments": [{"source": "Aerosmith have cancelled their concerts.", "translation": "空中铁匠乐队已取消了他们的演唱会。"}],
        "remainder": "Today, the only insects that cannot fold back their wings are",
    }, ensure_ascii=False)
    premature_emit = json.dumps({
        "segments": [
            {"source": "Aerosmith have cancelled their concerts.", "translation": "空中铁匠乐队已取消演唱会。"},
            {"source": "Today, the only insects that cannot fold back their wings are", "translation": "如今唯一不能折回翅膀的昆虫是"},
        ],
        "remainder": "",
    }, ensure_ascii=False)
    r_gh = PR.score_pseg_rollout(good_hold, s_hold)
    r_pe = PR.score_pseg_rollout(premature_emit, s_hold)
    assert r_gh["contractPass"] and not r_pe["contractPass"], (r_gh, r_pe)
    assert r_gh["reward"] > r_pe["reward"] + 0.35, (r_gh, r_pe)

    # 5. <think> leak penalized heavily
    think_raw = "<think>let me split</think>" + good_raw
    r_th = PR.score_pseg_rollout(think_raw, s_force)
    assert r_th["hasThink"] and r_th["reward"] <= r_good["reward"] - 0.45, (r_th, r_good)

    # 6. Broken JSON -> -1.0
    r_broken = PR.score_pseg_rollout("not json at all", s_force)
    assert r_broken["reward"] == -1.0 and not r_broken["formatOk"], r_broken

    # 7. Context repetition penalty
    s_ctx = dict(s_force, lastContextText="Earlier we checked the flight schedule.")
    dup_ctx_raw = json.dumps({
        "segments": [
            {"source": "Earlier we checked the flight schedule. Mr. Zhang arrived at 5 p.m.", "translation": "之前我们查了航班表。张先生下午5点到达。"},
            {"source": "The bill is 3,500 dollars.", "translation": "账单是3500美元。"},
        ],
        "remainder": "",
    }, ensure_ascii=False)
    r_dup = PR.score_pseg_rollout(dup_ctx_raw, s_ctx)
    assert not r_dup["contractPass"] or r_dup["reward"] < r_good["reward"] - 0.04, r_dup

    print("PASS: test_pseg_rewards (7/7 assertions)")


def test_l12_rewards() -> None:
    s_en = {
        "lang": "en",
        "explainLang": "zh-CN",
        "text": "After weeks of postponing the migration, the engineering team finally decided to bite the bullet and rewrite the storage layer.",
        "tr": "推迟迁移数周后，工程团队终于决定咬紧牙关重写存储层。",
    }
    good_notes = json.dumps({
        "words": [
            {"w": "postponing", "g": "推迟，延期"},
            {"w": "migration", "g": "迁移（系统/数据）"},
            {"w": "finally", "g": "终于，最终"},
            {"w": "rewrite", "g": "重写"},
        ],
        "phrases": [
            {"p": "bite the bullet", "g": "咬紧牙关硬着头皮做"},
            {"p": "storage layer", "g": "存储层"},
        ],
        "grammar": "After weeks of + 动名词（postponing）表示在经历数周某事之后，引出主句动作。",
    }, ensure_ascii=False)
    r_good = LR.score_l12_rollout(good_notes, s_en)
    assert r_good["jsonOk"] and r_good["schemaComplete"] and r_good["strictVerbatimCard"], r_good
    assert r_good["reward"] > 0.90, r_good

    # Lemmatized entry ("postpone" instead of "postponing") fails strict verbatim
    lemma_notes = json.dumps({
        "words": [
            {"w": "postpone", "g": "推迟"},
            {"w": "migration", "g": "迁移"},
            {"w": "rewrite", "g": "重写"},
        ],
        "phrases": [{"p": "bite the bullet", "g": "硬着头皮做"}],
        "grammar": "After weeks of + 动名词表示经历一段时间后。",
    }, ensure_ascii=False)
    r_lem = LR.score_l12_rollout(lemma_notes, s_en)
    assert not r_lem["strictVerbatimCard"] and r_lem["reward"] < r_good["reward"] - 0.15, (r_lem, r_good)

    # Wrong-side Safari und failure (picking Chinese words from translation)
    wrong_side = json.dumps({
        "words": [
            {"w": "推迟", "g": "postpone"},
            {"w": "迁移", "g": "migration"},
            {"w": "工程团队", "g": "engineering team"},
        ],
        "phrases": [{"p": "咬紧牙关", "g": "bite the bullet"}],
        "grammar": "中文时间状语从句。",
    }, ensure_ascii=False)
    r_ws = LR.score_l12_rollout(wrong_side, s_en)
    assert r_ws["wrongSide"] and r_ws["reward"] < 0.0, r_ws

    # Japanese verbatim check
    s_ja = {
        "lang": "ja",
        "explainLang": "zh-CN",
        "text": "繁忙期の店舗は猫の手も借りたいほど忙しく、アルバイトのシフト調整が追いつかない。",
        "tr": "旺季的门店忙得不可开交，兼职员工的排班调整根本跟不上。",
    }
    ja_good = json.dumps({
        "words": [
            {"w": "繁忙期", "g": "旺季，忙碌期"},
            {"w": "店舗", "g": "门店，店铺"},
            {"w": "アルバイト", "g": "兼职，打工"},
            {"w": "追いつかない", "g": "跟不上，来不及"},
        ],
        "phrases": [{"p": "猫の手も借りたい", "g": "忙得不可开交（连猫的爪子都想借）"}],
        "grammar": "「〜ほど」表示程度，意为“忙到连猫的手都想借的程度”。",
    }, ensure_ascii=False)
    r_ja = LR.score_l12_rollout(ja_good, s_ja)
    assert r_ja["strictVerbatimCard"] and r_ja["schemaComplete"] and r_ja["reward"] > 0.90, r_ja

    print("PASS: test_l12_rewards (4/4 assertions)")


if __name__ == "__main__":
    test_pseg_rewards()
    test_l12_rewards()
