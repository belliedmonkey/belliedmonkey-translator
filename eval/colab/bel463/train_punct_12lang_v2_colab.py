#!/usr/bin/env python3
"""BEL-472 (Tier 2A: Punct-Seg v2): 12+1 Language On-Device Punctuation & Streaming Boundary Tagger.

Upgrades BEL-463 v1 (`train_punct_12lang_colab.py`) to fix BOTH documented v1 weaknesses while
keeping 100% commercial-clean provenance, zero-leakage evaluation, and <= 30 MiB INT8 budget:

  1. Balanced 250k -> 42k Vocab Expansion + Complete CJK/Thai/13-Script Fallback:
       - Guarantees full Thai Unicode block (U+0E01..U+0E5B), complete Kana/Arabic/Cyrillic/Latin-Ext,
         generous CJK Hanzi bare character coverage (zh/yue/ja, including direct XLM-R bare chars,
         metaspace-derived bare fallbacks, and Cantonese colloquial characters), and generous Hangul
         syllables + script-aware per-language multi-char subword floors.
       - Cuts dev <unk> from v1's zh 5.61% / yue 5.28% / th 1.90% (macro 1.07%) to < 0.5% per lang
         while keeping per-row INT8 ONNX `punct_12lang_6l_v2_int8.onnx` at ~26.8 MiB (<= 30 MiB)
         with opset 17 / ir <= 9 (ir 8) zero-custom-op compatibility for onnxruntime 1.28.2.
  2. Multilingual QMARK Boost + Residual Abbreviation False-Split Reduction:
       - Full-file mining of ALL real questions (? / fullwidth ? / Arabic ?) and real abbreviation/
         decimal sentences from `fsicoli/common_voice_17_0` (CC0-1.0, `train.tsv` ONLY!) and
         `google/fleurs` (CC-BY-4.0, `train` ONLY, strictly excluding all 13 M2 FLEURS IDs across
         all 13 languages) + `google-research-datasets/tydiqa` (Apache-2.0, `train` ONLY).
       - Rich deterministic CC0-1.0 multilingual direct questions (both yes/no conversational and
         wh-questions) + indirect-question declarative hard negatives (teaching direct `?` vs
         embedded indirect `.`) + mid-sentence/initial/final abbreviation, decimal, version, time,
         and URL hard negatives across all 13 languages (strictly disjoint from Punct-Stress-130
         and frozen M2).
       - ASR lowercase augmentation for cased languages (including 2nd/3rd sentence starts) +
         double-lock NO_SPLIT_ABBR labeling (pre-dot + dot token) + targeted class weighting
         (QMARK 2.5x PERIOD, NO_SPLIT_ABBR 2.0x PERIOD) + boundary-weighted KD loss.
  3. All v1 Stability Fixes Retained:
       - Pure FP32 master weights on `mMiniLMv2` & `xlm-roberta-base` before AdamW (zero NaN) +
         explicit non-finite loss fast-fail guard + `.cpu().float()` before copying student weights.

Commercial-clean & zero-leakage provenance (validated by `eval/colab/manifests/bel472-punct-12lang-v2-train.json`):
  - Teacher: FacebookAI/xlm-roberta-base (MIT)
  - Student: nreimers/mMiniLMv2-L6-H384-distilled-from-XLMR-Large (MIT via microsoft/unilm)
  - Corpora: google/fleurs train (CC-BY-4.0), fsicoli/common_voice_17_0 train TSV (CC0-1.0),
             google-research-datasets/tydiqa train (Apache-2.0), deterministic CC0-1.0 templates.
  - Strictly ZERO CC-BY-SA datasets (no SQuAD/MLQA/XQuAD/Wikipedia dumps), zero closed-API
    distillation, zero user private data, china_compatible=true.

Usage:
  # Local synthetic smoke test (zero network):
  python3 eval/colab/bel463/train_punct_12lang_v2_colab.py --smoke --out-dir /tmp/bel472_smoke

  # Full Colab L4 run (~22-28 min on 1x L4 24GB):
  python3 eval/colab/bel463/train_punct_12lang_v2_colab.py \\
    --student-layers 6 --vocab-size 42000 \\
    --m2-path eval/bench/datasets/model-mt-public-v1.json \\
    --stress-path eval/colab/bel463/punct_stress_12lang.json \\
    --out-dir /content/bel472_punct_v2_out
"""

from __future__ import annotations

import argparse
import csv
import gc
import hashlib
import json
import math
import os
import pathlib
import random
import re
import sys
import time
from collections import Counter, defaultdict
from dataclasses import dataclass
from typing import Any

import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F
from torch.utils.data import DataLoader, Dataset

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
import onnx_quant_utils as OQU
import punct_eval as PE

os.environ.setdefault("HF_HUB_DISABLE_IMPLICIT_TOKEN", "1")
os.environ.setdefault("HF_HUB_DISABLE_XET", "1")
os.environ.setdefault("TOKENIZERS_PARALLELISM", "false")

DEFAULT_TEACHER = "FacebookAI/xlm-roberta-base"
DEFAULT_STUDENT = "nreimers/mMiniLMv2-L6-H384-distilled-from-XLMR-Large"

# Common Voice 17.0 locale codes (strictly `transcript/{code}/train.tsv` ONLY, CC0-1.0)
CV17_LOCALES: dict[str, str] = {
    "en": "en",
    "zh": "zh-CN",
    "yue": "yue",
    "ja": "ja",
    "ko": "ko",
    "th": "th",
    "ar": "ar",
    "ru": "ru",
    "fr": "fr",
    "de": "de",
    "es": "es",
    "pt": "pt",
    "it": "it",
}

# Script-aware guaranteed multi-char subword floors inside the 42k pruned vocabulary
SCRIPT_SUBWORD_FLOORS: dict[str, int] = {
    "th": 2_600,
    "zh": 2_200,
    "yue": 2_200,
    "ja": 2_000,
    "ko": 2_000,
    "ar": 2_000,
    "ru": 1_900,
    "en": 1_800,
    "fr": 1_800,
    "de": 1_800,
    "es": 1_800,
    "pt": 1_800,
    "it": 1_800,
}

# High-frequency Cantonese colloquial characters guaranteed in bare-char fallback
CORE_YUE_CHARS: str = (
    "嘅喺唔咗咁佢啲睇嚟咩冇嘢嗰啩啱諗搵俾返拎攞晒乜吖嘛囉喎噃嘞㗎啫"
    "哋邊度幾點樣解算該好係咪問講聽日琴尋朝晚陣頭仲未已緊完返去到過"
    "咗呢個啲嘢咁樣點解邊個幾時幾多點算唔該唔好唔係冇問題搞掂啱啱"
    "頭先陣間仲有仲未已經係咪邊處食飯返工放工搭車落雨出面屋企公司"
)

CASED_LANGS: set[str] = {"en", "ru", "fr", "de", "es", "pt", "it"}

CLOSING_QUOTES_PARENS = "\"'”’)]」』》）»› "

# ---------------------------------------------------------------------------
# Deterministic CC0-1.0 Multilingual Question Templates (ALL 13 Languages)
# Strictly everyday conversational topics disjoint from Punct-Stress-130 & M2.
# Covers BOTH yes/no conversational questions (incl. Russian without `ли`,
# Romance intonation questions, German V1, French `est-ce que`/inversion,
# CJK particles) AND wh-questions.
# ---------------------------------------------------------------------------
CC0_DIRECT_QUESTIONS: dict[str, list[str]] = {
    "en": [
        "Did you check the weather forecast for this weekend?",
        "Have you finished reading the book I lent you?",
        "Do you want coffee or green tea after lunch?",
        "Are we still meeting near the library at three?",
        "Is there a pharmacy open late on this street?",
        "Can you send me the notes from yesterday's workshop?",
        "Could we move our call to Thursday afternoon?",
        "Will the museum stay open during the holiday?",
        "Would you mind opening the window for fresh air?",
        "Does this bus go straight to the central station?",
        "Should we bring umbrellas before heading outside?",
        "Were they able to reserve a table by the river?",
        "Has the bakery across the park opened yet?",
        "Did everyone receive the updated seating chart?",
        "Are the tickets for the evening concert still available?",
        "Have you ever visited the botanical garden downtown?",
        "Can I borrow your charger for twenty minutes?",
        "Do we need to register online before arriving?",
        "Is this seat next to the aisle already taken?",
        "Did your package arrive before noon today?",
        "Where can I buy a transit card around here?",
        "When does the morning ferry leave the harbor?",
        "Why is the main avenue closed to traffic today?",
        "How long does it take to walk to the market?",
        "Who is leading the design review next Monday?",
        "Which platform does the express service depart from?",
        "What time does the grocery store close on Sundays?",
        "How many chairs should we arrange in the studio?",
        "What kind of music do you listen to while cooking?",
        "Where did you put the spare keys to the garage?",
        "How much does a monthly gym pass cost here?",
        "When will the autumn exhibition open to visitors?",
    ],
    "zh": [
        "你今天中午想吃面条还是米饭？",
        "周末去郊外爬山的装备都准备好了吗？",
        "附近有没有晚上十点以后还开着的药店？",
        "刚才快递员送来的包裹你签收了吗？",
        "我们明天上午九点在地铁站东口集合行不行？",
        "这本书你看完之后可以借我翻几天吗？",
        "这趟公交车能直接坐到科技馆门口吗？",
        "会议室的投影仪现在连接正常了吗？",
        "外面的雨停了没有需要带伞出门吗？",
        "你平时下班以后一般几点去跑步呢？",
        "新开的社区图书馆办借书证要带身份证吗？",
        "大家对下周团建的路线还有其他建议吗？",
        "你昨天买的那盒茶叶味道怎么样呀？",
        "这家餐厅周末中午需要提前排队预约吗？",
        "电脑上的旧文件都已经备份到移动硬盘了吗？",
        "空调温度调到二十六度会不会太冷呢？",
        "请问去植物园南门应该在哪一站下车？",
        "明天早上的大巴车几点从广场出发？",
        "为什么这条步行街今天突然这么热闹？",
        "从这里走路到海边大概需要多长时间？",
        "今年春季画展的门票在哪里可以买到？",
        "这次社区音乐会是谁负责统筹安排的？",
        "周末农贸市场的新鲜草莓卖多少钱一斤？",
        "你们最后决定把聚餐改在哪一天举行？",
        "厨房里的酱油用完了吗顺路买一瓶好不好？",
        "你有没有收到物业发的停水通知短信？",
        "这件外套洗完之后是不是不能直接烘干？",
        "下个月去成都出差的酒店订好了没有？",
    ],
    "yue": [
        "你今朝早餐食咗麵包定係公仔麵呀？",
        "週末去行山啲水同防曬都執齊未呀？",
        "附近有冇開到半夜嘅便利店呀？",
        "頭先順豐送嚟個件你收咗未？",
        "我哋聽日朝早十點喺地鐵站出口等好唔好呀？",
        "呢本書你睇完可唔可以借俾我睇幾日呀？",
        "呢架巴士係咪直接去到海濱長廊㗎？",
        "出面停咗雨未使唔使帶遮出街呀？",
        "你平時放工之後會唔會去公園緩步跑呀？",
        "新開嗰間茶餐廳嘅奶茶好唔好飲㗎？",
        "大家對下個禮拜聚會嘅時間仲有冇意見呀？",
        "你琴日買嗰盒餅乾好唔好味呀？",
        "呢間酒樓星期日飲茶使唔使提早訂位㗎？",
        "你部相機嘅電充飽晒未呀？",
        "冷氣開到廿五度會唔會太凍呀？",
        "唔該請問去科學館應該喺邊個站落車呀？",
        "聽朝頭班渡輪幾點鐘由碼頭開出呀？",
        "點解今日條街咁多市民排隊買嘢嘅？",
        "由呢度行去街市大概要行幾耐呀？",
        "今年書展嘅門票喺邊度有得賣呀？",
        "今次社區講座係邊位嘉賓主講㗎？",
        "街市新鮮士多啤梨今日賣幾多錢一磅呀？",
        "你哋最後決定邊日去離島玩呀？",
        "雪櫃入面啲牛奶飲晒未要唔要買多盒呀？",
        "你有冇收到管理處貼出嚟嘅通告呀？",
        "呢件衫洗完係咪唔可以放落乾衣機㗎？",
        "你今晚返唔返屋企一齊食晚飯呀？",
        "下個星期去郊野公園露營你去唔去呀？",
    ],
    "ja": [
        "今週末の天気予報はもう確認しましたか？",
        "先日貸した小説は最後まで読み終わりましたか？",
        "お昼ごはんのあとコーヒーと緑茶のどちらにしますか？",
        "明日の三時に図書館の前で待ち合わせで大丈夫ですか？",
        "この近くに夜遅くまで開いている薬局はありますか？",
        "昨日の勉強会のメモを後で送ってもらえますか？",
        "打ち合わせを木曜日の午後に変更できますか？",
        "祝日も美術館は通常通り開館していますか？",
        "少し暑いので窓を開けてもよろしいですか？",
        "このバスは中央駅前まで直通で行きますか？",
        "出かける前に折りたたみ傘を持って行ったほうがいいでしょうか？",
        "川沿いのレストランの席は予約できましたか？",
        "公園の向かいのパン屋さんはもう開店していますか？",
        "新しい座席表は全員に届いていますか？",
        "今夜のコンサートの当日券はまだ残っていますか？",
        "市内の植物園には以前行ったことがありますか？",
        "充電ケーブルを二十分ほど借りてもいいですか？",
        "入場する前にオンライン登録が必要でしょうか？",
        "この通路側の席はもうどなたか座っていますか？",
        "注文した荷物は午前中に届きましたか？",
        "交通系カードはどこで購入できますか？",
        "朝のフェリーは何時に港を出発しますか？",
        "どうして今日は大通りが通行止めになっているのですか？",
        "ここから市場まで歩いてどのくらいかかりますか？",
        "来週月曜日のレビューは誰が進行役ですか？",
        "急行電車は何番ホームから発車しますか？",
        "日曜日はスーパーが何時に閉まりますか？",
        "スタジオには椅子を何脚並べておけばいいですか？",
    ],
    "ko": [
        "이번 주말 일기 예보를 미리 확인하셨나요?",
        "지난주에 빌려준 소설책은 다 읽으셨나요?",
        "점심 식사 후에 커피랑 녹차 중에 어떤 걸 드실래요?",
        "내일 세 시에 도서관 앞에서 만나는 일정이 맞나요?",
        "이 근처에 밤늦게까지 여는 약국이 있나요?",
        "어제 워크숍에서 정리한 메모를 보내 주실 수 있나요?",
        "회의 시간을 목요일 오후로 옮겨도 괜찮을까요?",
        "공휴일에도 시립 미술관이 정상 운영하나요?",
        "실내가 조금 더운데 창문을 열어도 될까요?",
        "이 버스가 중앙역 앞까지 한 번에 가나요?",
        "외출하기 전에 우산을 챙겨 나가는 편이 좋을까요?",
        "강변 식당 창가 자리는 미리 예약하셨나요?",
        "공원 건너편 빵집이 벌써 문을 열었나요?",
        "수정된 좌석 배치표를 모두 받아 보셨나요?",
        "오늘 저녁 연주회 표가 아직 남아 있나요?",
        "시내 식물원에 전에 가 보신 적이 있나요?",
        "충전기를 이십 분만 빌려 써도 될까요?",
        "입장하기 전에 온라인 등록을 먼저 해야 하나요?",
        "이 통로 쪽 자리에 이미 다른 분이 계신가요?",
        "주문하신 택배가 오늘 오전 중에 도착했나요?",
        "교통 카드는 여기서 어디서 살 수 있나요?",
        "아침 첫 배가 항구에서 몇 시에 출발하나요?",
        "오늘 큰 도로가 왜 통제되어 있나요?",
        "여기서 시장까지 걸어서 얼마나 걸리나요?",
        "다음 주 월요일 발표는 누가 맡았나요?",
        "급행 열차가 몇 번 승강장에서 떠나나요?",
        "일요일에는 마트가 몇 시에 문을 닫나요?",
        "행사장에 의자를 몇 개나 준비해야 할까요?",
    ],
    "th": [
        "สุดสัปดาห์นี้คุณดูพยากรณ์อากาศแล้วหรือยัง",
        "หนังสือที่ยืมไปสัปดาห์ก่อนอ่านจบแล้วไหมครับ",
        "หลังอาหารกลางวันจะรับกาแฟหรือชาเขียวดีครับ",
        "พรุ่งนี้บ่ายสามโมงนัดเจอกันหน้าห้องสมุดใช่ไหม",
        "แถวนี้มีร้านขายยาที่เปิดถึงดึกไหมครับ",
        "ช่วยส่งบันทึกการอบรมเมื่อวานให้หน่อยได้ไหม",
        "เราเลื่อนเวลานัดไปเป็นบ่ายวันพฤหัสบดีได้ไหมครับ",
        "วันหยุดนักขัตฤกษ์พิพิธภัณฑ์เปิดให้เข้าชมตามปกติไหม",
        "ขอเปิดหน้าต่างรับลมหน่อยได้ไหมครับ",
        "รถเมล์สายนี้วิ่งตรงไปถึงสถานีกลางเลยหรือเปล่า",
        "ก่อนออกจากบ้านเราควรพกร่มไปด้วยไหม",
        "ร้านอาหารริมแม่น้ำจองโต๊ะไว้เรียบร้อยแล้วหรือยัง",
        "ร้านขนมปังตรงข้ามสวนสาธารณะเปิดแล้วหรือยังครับ",
        "ทุกคนได้รับแผนผังที่นั่งฉบับใหม่ครบแล้วใช่ไหม",
        "บัตรคอนเสิร์ตคืนนี้ยังเหลือให้ซื้ออีกไหมครับ",
        "คุณเคยไปเที่ยวสวนพฤกษศาสตร์กลางเมืองมาก่อนไหม",
        "ขอยืมสายชาร์จสักยี่สิบนาทีได้ไหมครับ",
        "ก่อนเข้างานต้องลงทะเบียนออนไลน์ล่วงหน้าหรือเปล่า",
        "บัตรโดยสารสามารถหาซื้อได้ที่จุดไหนครับ",
        "เรือเฟอร์รี่รอบเช้าออกจากท่าเรือกี่โมง",
        "ทำไมถนนสายหลักวันนี้ถึงปิดการจราจรครับ",
        "จากตรงนี้เดินไปตลาดใช้เวลาประมาณกี่นาที",
        "วันอาทิตย์ซูเปอร์มาร์เก็ตปิดกี่โมงครับ",
        "ในห้องประชุมต้องจัดเก้าอี้ไว้ทั้งหมดกี่ตัว",
    ],
    "ar": [
        "هل راجعت توقعات الطقس لعطلة نهاية الأسبوع؟",
        "هل انتهيت من قراءة الكتاب الذي استعرته؟",
        "هل تفضل القهوة أم الشاي الأخضر بعد الغداء؟",
        "هل ما زلنا نلتقي قرب المكتبة عند الثالثة؟",
        "هل توجد صيدلية مفتوحة ليلاً في هذا الشارع؟",
        "هل يمكنك إرسال ملاحظات ورشة العمل أمس؟",
        "هل نستطيع تأجيل المكالمة إلى عصر الخميس؟",
        "هل يفتح المتحف أبوابه خلال العطلة الرسمية؟",
        "هل تمانع لو فتحنا النافذة لتجديد الهواء؟",
        "هل تصل هذه الحافلة مباشرة إلى المحطة المركزية؟",
        "هل نحتاج إلى حمل المظلات قبل الخروج؟",
        "هل تمكنوا من حجز طاولة مطلة على النهر؟",
        "هل فتح المخبز المقابل للحديقة هذا الصباح؟",
        "هل استلم الجميع جدول المقاعد المحدث؟",
        "هل ما زالت تذاكر الحفل المسائي متوفرة؟",
        "هل زرت الحديقة النباتية وسط المدينة من قبل؟",
        "هل أستطيع استعارة شاحنك لعشرين دقيقة؟",
        "هل يتطلب الدخول تسجيلاً مسبقاً عبر الإنترنت؟",
        "هل هذا المقعد بجانب الممر محجوز بالفعل؟",
        "هل وصل الطرد البريدي قبل الظهر اليوم؟",
        "أين يمكنني شراء بطاقة النقل العام هنا؟",
        "متى تغادر العبارة الصباحية من الميناء؟",
        "لماذا أغلق الشارع الرئيسي أمام السيارات اليوم؟",
        "كم تستغرق المسافة مشياً إلى السوق القديم؟",
        "من سيقود جلسة المراجعة يوم الاثنين القادم؟",
        "من أي رصيف ينطلق القطار السريع؟",
        "في أي ساعة يغلق المتجر يوم الأحد؟",
        "كم كرسياً ينبغي أن نرتب داخل القاعة؟",
    ],
    "ru": [
        # Conversational yes/no WITHOUT `ли` (critical for spoken Russian ASR!)
        "Ты уже проверил прогноз погоды на выходные?",
        "Вы уже отправили приглашения всем участникам?",
        "Ты успел дочитать книгу которую я давал?",
        "Вы будете кофе или зелёный чай после обеда?",
        "Мы всё ещё встречаемся у библиотеки в три?",
        "На этой улице есть круглосуточная аптека?",
        "Можешь прислать конспект вчерашнего семинара?",
        "Мы сможем перенести звонок на четверг днём?",
        "Музей работает в праздничные дни?",
        "Можно открыть форточку чтобы проветрить комнату?",
        "Этот автобус идёт прямо до центрального вокзала?",
        "Нам стоит взять зонты перед выходом?",
        "Они смогли забронировать столик у реки?",
        "Пекарня напротив парка уже открылась?",
        "Все получили обновлённую схему рассадки?",
        "Билеты на вечерний концерт ещё остались?",
        "Ты когда-нибудь бывал в ботаническом саду?",
        "У тебя найдётся зарядка на двадцать минут?",
        "Нужно регистрироваться заранее на сайте?",
        "Это место у прохода уже занято?",
        "Твоя посылка пришла до обеда сегодня?",
        "Ты уже купил билеты на выставку?",
        "Вы уже видели расписание на новую неделю?",
        "Тебе удобно встретиться завтра утром?",
        "Разве магазин закрывается так рано?",
        "Неужели снег будет идти до вечера?",
        # Direct questions WITH `ли`
        "Хватит ли нам времени до закрытия галереи?",
        "Успеем ли мы дойти до пристани пешком?",
        # Wh-questions
        "Где здесь можно купить проездную карту?",
        "Когда утренний паром отходит от причала?",
        "Почему главную улицу перекрыли для машин?",
        "Сколько минут идти пешком до рынка?",
        "Кто проведёт обзор дизайна в понедельник?",
        "С какой платформы отправляется экспресс?",
        "Во сколько закрывается супермаркет в воскресенье?",
        "Сколько стульев нужно расставить в студии?",
    ],
    "fr": [
        "Est-ce que tu as regardé la météo pour ce week-end?",
        "Est-ce que vous avez fini de lire le roman que je vous ai prêté?",
        "Est-ce que le musée reste ouvert pendant les jours fériés?",
        "Est-ce que ce bus va directement jusqu'à la gare centrale?",
        "Est-ce qu'il y a une pharmacie ouverte tard dans cette rue?",
        "Est-ce qu'on doit s'inscrire en ligne avant d'arriver?",
        "Est-ce que tout le monde a reçu le nouveau plan de salle?",
        "Est-ce que ton colis est arrivé avant midi aujourd'hui?",
        "As-tu déjà acheté les billets pour le concert de ce soir?",
        "Avez-vous réservé une table près de la rivière?",
        "Peux-tu m'envoyer les notes de l'atelier d'hier?",
        "Pouvons-nous déplacer notre appel à jeudi après-midi?",
        "Voulez-vous un café ou un thé vert après le déjeuner?",
        "Devons-nous prendre des parapluies avant de sortir?",
        "La boulangerie en face du parc est-elle déjà ouverte?",
        "Ce siège côté couloir est-il déjà pris?",
        "Tu peux me prêter ton chargeur pendant vingt minutes?",
        "Vous avez déjà visité le jardin botanique du centre-ville?",
        "On se retrouve toujours devant la bibliothèque à quinze heures?",
        "Les billets pour l'exposition d'automne sont-ils encore disponibles?",
        "Où puis-je acheter une carte de transport dans le quartier?",
        "Quand le premier ferry quitte-t-il le port le matin?",
        "Pourquoi l'avenue principale est-elle fermée à la circulation?",
        "Combien de temps faut-il pour marcher jusqu'au marché?",
        "Qui anime la revue de projet lundi prochain?",
        "De quel quai part le train express ce matin?",
        "À quelle heure ferme l'épicerie le dimanche?",
        "Combien de chaises faut-il installer dans le studio?",
        "Quel genre de musique écoutes-tu en cuisinant?",
        "Comment fait-on pour rejoindre la nouvelle médiathèque?",
    ],
    "de": [
        "Hast du schon den Wetterbericht für dieses Wochenende geprüft?",
        "Hast du das Buch zu Ende gelesen das ich dir geliehen habe?",
        "Möchtest du nach dem Mittagessen lieber Kaffee oder grünen Tee?",
        "Treffen wir uns um drei Uhr immer noch vor der Bibliothek?",
        "Gibt es in dieser Straße eine Apotheke die spät geöffnet hat?",
        "Kannst du mir die Notizen vom gestrigen Workshop schicken?",
        "Können wir unser Gespräch auf Donnerstag Nachmittag verschieben?",
        "Bleibt das Museum auch während der Feiertage geöffnet?",
        "Darf ich kurz das Fenster für frische Luft öffnen?",
        "Fährt dieser Bus direkt bis zum Hauptbahnhof durch?",
        "Sollten wir vor dem Losgehen lieber Regenschirme mitnehmen?",
        "Haben sie noch einen Tisch am Fluss reservieren können?",
        "Hat die Bäckerei gegenüber vom Park schon aufgemacht?",
        "Haben alle den aktualisierten Sitzplan erhalten?",
        "Sind für das Abendkonzert noch Eintrittskarten verfügbar?",
        "Warst du schon einmal im botanischen Garten in der Innenstadt?",
        "Kann ich mir dein Ladegerät für zwanzig Minuten ausleihen?",
        "Müssen wir uns vor der Ankunft online anmelden?",
        "Ist dieser Platz am Gang schon besetzt?",
        "Kam dein Paket heute noch vor dem Mittag an?",
        "Wo kann ich hier in der Nähe eine Fahrkarte kaufen?",
        "Wann legt die erste Fähre morgens vom Hafen ab?",
        "Warum ist die Hauptstraße heute für Autos gesperrt?",
        "Wie lange braucht man zu Fuß bis zum Wochenmarkt?",
        "Wer leitet am kommenden Montag die Besprechung?",
        "Von welchem Gleis fährt der Schnellzug ab?",
        "Um wie viel Uhr schließt der Supermarkt am Samstag?",
        "Wie viele Stühle sollen wir im Studio aufstellen?",
        "Welche Musik hörst du am liebsten beim Kochen?",
        "Wann beginnt die neue Ausstellung im Kunsthaus?",
    ],
    "es": [
        "¿Ya revisaste el pronóstico del tiempo para este fin de semana?",
        "¿Terminaste de leer la novela que te presté?",
        "¿Prefieres café o té verde después del almuerzo?",
        "¿Seguimos quedando frente a la biblioteca a las tres?",
        "¿Hay alguna farmacia abierta hasta tarde en esta calle?",
        "¿Puedes enviarme los apuntes del taller de ayer?",
        "¿Podemos mover nuestra llamada para el jueves por la tarde?",
        "¿Abre el museo también durante los días festivos?",
        "¿Te importa si abro la ventana para que entre aire fresco?",
        "¿Este autobús llega directo hasta la estación central?",
        "¿Deberíamos llevar paraguas antes de salir de casa?",
        "¿Lograron reservar una mesa junto al río?",
        "¿Ya abrió la panadería que está frente al parque?",
        "¿Recibieron todos el plano actualizado de asientos?",
        "¿Todavía quedan entradas para el concierto de esta noche?",
        "¿Alguna vez visitaste el jardín botánico del centro?",
        "¿Me prestas tu cargador durante veinte minutos?",
        "¿Hace falta registrarse por internet antes de llegar?",
        "¿Está ocupado ya este asiento junto al pasillo?",
        "¿Llegó tu paquete antes del mediodía hoy?",
        "¿Dónde puedo comprar una tarjeta de transporte por aquí?",
        "¿A qué hora zarpa el primer ferry del puerto?",
        "¿Por qué cerraron la avenida principal al tráfico hoy?",
        "¿Cuánto tiempo se tarda caminando hasta el mercado?",
        "¿Quién dirige la revisión del proyecto el lunes?",
        "¿Desde qué andén sale el servicio expreso?",
        "¿A qué hora cierra el supermercado los domingos?",
        "¿Cuántas sillas debemos colocar en el estudio?",
        "¿Qué tipo de música escuchas mientras cocinas?",
        "¿Cuándo inauguran la exposición de otoño en la galería?",
    ],
    "pt": [
        "Você já conferiu a previsão do tempo para este fim de semana?",
        "Você terminou de ler o livro que eu te emprestei?",
        "Você prefere café ou chá verde depois do almoço?",
        "Ainda vamos nos encontrar perto da biblioteca às três?",
        "Tem alguma farmácia aberta até tarde nesta rua?",
        "Você pode me mandar as anotações da oficina de ontem?",
        "Podemos mudar nossa ligação para quinta-feira à tarde?",
        "O museu continua aberto durante o feriado?",
        "Você se importa se eu abrir a janela para ventilar?",
        "Este ônibus vai direto até a estação central?",
        "Será que devemos levar guarda-chuva antes de sair?",
        "Eles conseguiram reservar uma mesa perto do rio?",
        "A padaria em frente ao parque já abriu hoje?",
        "Todos receberam o mapa atualizado de lugares?",
        "Ainda há ingressos disponíveis para o concerto de hoje à noite?",
        "Você já visitou o jardim botânico do centro?",
        "Posso pegar seu carregador emprestado por vinte minutos?",
        "Precisamos fazer inscrição online antes de chegar?",
        "Este assento ao lado do corredor já está ocupado?",
        "Sua encomenda chegou antes do meio-dia hoje?",
        "Onde posso comprar um cartão de transporte por aqui?",
        "Que horas a primeira balsa sai do porto?",
        "Por que a avenida principal está fechada para carros hoje?",
        "Quanto tempo leva para caminhar até o mercado?",
        "Quem vai conduzir a revisão do projeto na segunda?",
        "De qual plataforma sai o trem expresso?",
        "A que horas o supermercado fecha aos domingos?",
        "Quantas cadeiras devemos organizar no estúdio?",
        "Que tipo de música você costuma ouvir cozinhando?",
        "Quando abre a exposição de outono na galeria?",
    ],
    "it": [
        "Hai già controllato le previsioni del tempo per questo fine settimana?",
        "Hai finito di leggere il romanzo che ti ho prestato?",
        "Preferisci un caffè o un tè verde dopo pranzo?",
        "Ci vediamo ancora davanti alla biblioteca alle tre?",
        "C'è una farmacia aperta fino a tardi in questa via?",
        "Puoi mandarmi gli appunti del seminario di ieri?",
        "Possiamo spostare la chiamata a giovedì pomeriggio?",
        "Il museo resta aperto anche durante i giorni festivi?",
        "Ti dispiace se apro la finestra per cambiare aria?",
        "Questo autobus arriva direttamente alla stazione centrale?",
        "Dovremmo portare gli ombrelli prima di uscire?",
        "Sono riusciti a prenotare un tavolo lungo il fiume?",
        "La panetteria di fronte al parco ha già aperto?",
        "Tutti hanno ricevuto la nuova mappa dei posti?",
        "Ci sono ancora biglietti per il concerto di stasera?",
        "Hai mai visitato l'orto botanico in centro?",
        "Posso prendere in prestito il tuo caricabatterie per venti minuti?",
        "Occorre registrarsi online prima dell'arrivo?",
        "Questo posto lato corridoio è già occupato?",
        "Il tuo pacco è arrivato prima di mezzogiorno oggi?",
        "Dove posso comprare un biglietto dei mezzi qui vicino?",
        "A che ora parte il primo traghetto dal porto?",
        "Perché il viale principale è chiuso al traffico oggi?",
        "Quanto tempo ci vuole a piedi per arrivare al mercato?",
        "Chi guida la revisione del progetto lunedì prossimo?",
        "Da quale binario parte il treno espresso?",
        "A che ora chiude il supermercato la domenica?",
        "Quante sedie dobbiamo sistemare nello studio?",
        "Che genere di musica ascolti mentre cucini?",
        "Quando apre la mostra autunnale in galleria?",
    ],
}

# ---------------------------------------------------------------------------
# Deterministic CC0-1.0 Indirect-Question Declarative Hard Negatives (PERIOD!)
# Strictly prevents QMARK over-firing on embedded questions across all 13 langs.
# Disjoint from Punct-Stress-130 and M2.
# ---------------------------------------------------------------------------
CC0_INDIRECT_STATEMENTS: dict[str, list[str]] = {
    "en": [
        "I wonder whether the bakery around the corner is still open tonight.",
        "She asked if the library stays open during the winter break.",
        "I am not sure whether we have enough flour for the cake.",
        "Nobody knows why the streetlamp flickered earlier this evening.",
        "Let me check whether the ferry schedule changed for Sunday.",
        "He wanted to know how many guests confirmed for dinner.",
        "We should verify if the gallery requires advance booking.",
        "It is unclear when the road repairs will finally finish.",
        "I cannot remember where I left my sunglasses yesterday.",
        "They were asking whether the garden tour starts at ten.",
        "Please let us know if the package arrives while we are out.",
        "I doubt whether the rain will clear before sunset.",
        "Tell me when the oven timer finishes counting down.",
        "We need to find out which entrance is closest to the garage.",
        "I have no idea how long the queue usually takes on Saturdays.",
        "She checked whether the museum shop sells postcards.",
    ],
    "zh": [
        "我想知道街角那家面包店今晚是不是还开着。",
        "他不确定下周的社区讲座会不会改期。",
        "请帮忙确认一下周末植物园是否需要提前预约。",
        "大家都还不清楚这条路什么时候能修完。",
        "我记不太清昨天把备用钥匙放在哪个抽屉里了。",
        "先查一下明天早班渡轮几点从码头出发吧。",
        "她问我这次郊游能不能带家里的宠物一起去。",
        "目前很难说下午的雷阵雨会不会持续到晚上。",
        "我们需要核实新来的包裹是不是已经送到门卫处了。",
        "老师想知道大家对这个实验方案还有没有疑问。",
        "我有点好奇那家老茶馆周末排不排队。",
        "你回头告诉我厨房的酱油还够不够用。",
        "他们正在打听今年秋天画展的门票多少钱。",
        "谁也没说明白为什么楼下的门禁刚才突然响了。",
        "我打算明天问问物业停水维修大概要多久。",
        "最好提前看看附近有没有夜间营业的药房。",
    ],
    "yue": [
        "我唔清楚街角嗰間麵包舖今晚仲開唔開門。",
        "佢唔肯定下星期個社區講座會唔會改期。",
        "唔該幫手睇下週末去科學館使唔使提早預約。",
        "大家都唔知道條馬路幾時先會修好。",
        "我唔記得咗琴日把後備鎖匙擺喺邊個櫃桶。",
        "先上網查下聽朝頭班船幾點由碼頭開出啦。",
        "佢問我今次行山可唔可以帶埋隻狗一齊去。",
        "而家好難講下晝場雨會唔會落到夜晚。",
        "我哋要確認下份快遞係咪已經送到管理處。",
        "阿明想知大家對呢個聚餐地點有冇其他意見。",
        "我都有啲好奇嗰間老字號茶樓星期日要排幾耐。",
        "你陣間話我知雪櫃入面啲牛奶夠唔夠飲。",
        "佢哋正喺度打聽今年書展張飛賣幾多錢。",
        "冇人講得清點解樓下道門頭先突然響警報。",
        "我諗住聽日問下物業處整水喉大概要幾耐。",
        "最好睇定附近有冇通宵營業嘅便利店。",
    ],
    "ja": [
        "角のパン屋さんが今夜まだ開いているかどうか分かりません。",
        "来週の市民講座が延期になるか念のため確認します。",
        "週末の植物園に事前予約が必要か調べておきます。",
        "この道路工事がいつ終わるのか誰も知りません。",
        "予備の鍵をどの引き出しにしまったか思い出せません。",
        "明日の始発フェリーが何時に出るか後で確認しておきます。",
        "彼女は今度のハイキングにペットを連れて行けるか尋ねました。",
        "夕方の雨が夜まで続くかどうか今はまだ分かりません。",
        "注文した荷物が管理室に届いているか見てきます。",
        "みんながその日程で都合がつくかどうか気になっています。",
        "新しいカフェが日曜日に混むかどうか試してみます。",
        "冷蔵庫に牛乳がまだ残っているか後で教えてください。",
        "秋の展覧会の入場料がいくらかホームページで調べました。",
        "なぜ玄関のチャイムが鳴ったのか理由が分かりませんでした。",
        "水道工事にどのくらい時間がかかるか管理人に聞く予定です。",
        "近くに夜間営業の薬局があるか地図で探しておきます。",
    ],
    "ko": [
        "모퉁이 빵집이 오늘 밤까지 문을 여는지 잘 모르겠습니다.",
        "다음 주 주민 강좌 일정이 바뀔지 미리 확인해 보겠습니다.",
        "주말 식물원 방문에 사전 예약이 필요한지 알아두었습니다.",
        "이 도로 공사가 언제 끝날지 아직 아무도 모릅니다.",
        "예비 열쇠를 어느 서랍에 넣어 두었는지 기억나지 않습니다.",
        "내일 첫 배가 항구에서 몇 시에 뜨는지 확인해 놓겠습니다.",
        "그녀는 이번 소풍에 반려동물을 데려가도 되는지 물어보았습니다.",
        "오후에 내리는 비가 밤까지 이어질지 장담하기 어렵습니다.",
        "주문한 택배가 경비실에 도착했는지 확인해야 합니다.",
        "모두가 그 날짜에 참석할 수 있을지 궁금합니다.",
        "새로 생긴 카페가 일요일에 붐빌지 한번 가 보려 합니다.",
        "냉장고에 우유가 얼마나 남았는지 나중에 알려 주세요.",
        "가을 전시회 입장료가 얼마인지 누리집에서 찾아보았습니다.",
        "왜 현관 초인종이 울렸는지 이유를 알 수 없었습니다.",
        "수도 점검이 얼마나 걸릴지 관리실에 물어볼 예정입니다.",
        "근처에 밤늦게 여는 약국이 있는지 지도에서 찾아두겠습니다.",
    ],
    "th": [
        "ฉันไม่แน่ใจว่าร้านขนมปังหัวมุมยังเปิดอยู่ตอนค่ำหรือเปล่า",
        "ยังไม่ทราบว่างานบรรยายสัปดาห์หน้าจะเลื่อนวันไหม",
        "ต้องตรวจสอบก่อนว่าสวนพฤกษศาสตร์ต้องจองล่วงหน้าหรือไม่",
        "ไม่มีใครรู้ว่างานซ่อมถนนเส้นนี้จะเสร็จเมื่อไหร่",
        "จำไม่ได้ว่าวางกุญแจสำรองไว้ในลิ้นชักไหนเมื่อวาน",
        "เดี๋ยวจะลองเช็กดูว่าเรือรอบเช้าออกกี่โมงครับ",
        "เธอถามว่าทริปเดินป่าครั้งนี้พาสัตว์เลี้ยงไปด้วยได้ไหม",
        "ยังบอกไม่ได้ว่าฝนช่วงบ่ายจะตกยาวถึงกลางคืนหรือเปล่า",
        "เราต้องดูว่าพัสดุมาถึงป้อมยามแล้วหรือยัง",
        "อยากรู้เหมือนกันว่าทุกคนจะสะดวกวันเสาร์นี้ไหม",
    ],
    "ar": [
        "لا أعلم إن كان المخبز عند الزاوية ما زال مفتوحاً الليلة.",
        "أتساءل عما إذا كانت المحاضرة ستؤجل إلى الأسبوع القادم.",
        "يجب أن نتحقق إن كانت زيارة الحديقة تتطلب حجزاً مسبقاً.",
        "لا أحد يعرف متى ستنتهي أعمال صيانة الطريق.",
        "لست متأكداً أين وضعت المفاتيح الاحتياطية أمس.",
        "سأراجع لاحقاً متى تغادر العبارة الأولى من الميناء.",
        "سألتني إن كان مسموحاً باصطحاب الحيوانات الأليفة في الرحلة.",
        "من الصعب معرفة إن كان المطر سيتوقف قبل المساء.",
        "نحتاج إلى التأكد مما إذا وصل الطرد إلى الاستقبال.",
        "لا أدري كم عدد الضيوف الذين أكدوا حضور العشاء.",
        "أخبرني عندما ينتهي مؤقت الفرن من العد التنازلي.",
        "أريد أن أعرف أي بوابة هي الأقرب إلى موقف السيارات.",
        "لست واثقاً إن كان المتجر يبيع بطاقات بريدية.",
        "كنا نتساءل لماذا أغلقت المكتبة أبوابها مبكراً اليوم.",
    ],
    "ru": [
        "Я не знаю открыта ли ещё пекарня на углу вечером.",
        "Он сомневается состоится ли лекция в следующую субботу.",
        "Мы уточним нужна ли предварительная запись в ботанический сад.",
        "Никто не знает когда закончится ремонт на главной улице.",
        "Я забыл куда положил запасные ключи от гаража вчера.",
        "Нужно проверить во сколько отходит утренний паром.",
        "Она спросила можно ли взять собаку на прогулку в парк.",
        "Сложно сказать прекратится ли дождь до заката.",
        "Мы хотим убедиться пришла ли посылка на почту.",
        "Мне интересно сколько гостей подтвердило участие в ужине.",
        "Непонятно почему закрыли библиотеку раньше обычного.",
        "Хотелось бы узнать есть ли свободные места на парковке.",
        "Я не уверен хватит ли нам муки для вечернего пирога.",
        "Они проверяют работает ли музей по праздничным дням.",
        "Скажи мне когда таймер духовки закончит отсчёт.",
        "Он пытался понять какой вход ближе к остановке.",
        "Я сомневаюсь успеет ли курьер до закрытия офиса.",
        "Мы не уверены правильно ли записали номер дома.",
    ],
    "fr": [
        "Je me demande si la boulangerie du coin est encore ouverte ce soir.",
        "Elle a demandé si la bibliothèque reste ouverte pendant les vacances.",
        "Je ne sais pas si nous avons assez de farine pour le gâteau.",
        "Personne ne sait pourquoi le lampadaire a clignoté tout à l'heure.",
        "Je vais vérifier si l'horaire du ferry a changé pour dimanche.",
        "Il voulait savoir combien d'invités ont confirmé pour le dîner.",
        "Nous devons confirmer si la galerie exige une réservation.",
        "On ignore encore quand les travaux de la rue se termineront.",
        "Je ne me souviens plus où j'ai laissé mes lunettes hier.",
        "Ils demandaient si la visite du jardin commence à dix heures.",
        "Dis-moi si le colis arrive pendant notre absence.",
        "Je doute que la pluie s'arrête avant le coucher du soleil.",
        "Préviens-moi quand la minuterie du four aura sonné.",
        "Nous cherchons quelle entrée est la plus proche du parking.",
        "Je n'ai aucune idée du temps d'attente le samedi matin.",
        "Elle a vérifié si la boutique du musée vend des cartes postales.",
    ],
    "de": [
        "Ich frage mich ob die Bäckerei an der Ecke heute Abend noch offen hat.",
        "Sie wollte wissen ob die Bibliothek in den Ferien geöffnet bleibt.",
        "Ich weiß nicht ob wir noch genug Mehl für den Kuchen haben.",
        "Niemand weiß warum die Straßenlaterne vorhin geflackert hat.",
        "Ich prüfe kurz ob sich der Fahrplan der Fähre für Sonntag geändert hat.",
        "Er wollte erfahren wie viele Gäste zum Abendessen zugesagt haben.",
        "Wir sollten klären ob die Galerie eine Voranmeldung verlangt.",
        "Es ist noch unklar wann die Bauarbeiten endlich fertig sind.",
        "Ich kann mich nicht erinnern wo ich gestern meine Brille hingelegt habe.",
        "Sie fragten ob die Führung durch den Garten um zehn beginnt.",
        "Sag mir Bescheid falls das Paket während unserer Abwesenheit ankommt.",
        "Ich bin mir nicht sicher ob der Regen vor Sonnenuntergang aufhört.",
        "Gib mir kurz ein Zeichen wenn der Backofen fertig ist.",
        "Wir müssen herausfinden welcher Eingang am nächsten am Parkhaus liegt.",
        "Ich habe keine Ahnung wie lang die Schlange samstags normalerweise ist.",
        "Sie hat nachgeschaut ob der Museumsladen Postkarten verkauft.",
    ],
    "es": [
        "Me pregunto si la panadería de la esquina seguirá abierta esta noche.",
        "Ella preguntó si la biblioteca abre durante las vacaciones de invierno.",
        "No sé si tenemos suficiente harina para preparar el pastel.",
        "Nadie sabe por qué parpadeó la farola hace un rato.",
        "Voy a comprobar si cambió el horario del ferry para el domingo.",
        "Él quería saber cuántos invitados confirmaron para la cena.",
        "Debemos verificar si la galería requiere reserva previa.",
        "Aún no está claro cuándo terminarán las obras en la calle.",
        "No recuerdo dónde dejé mis gafas de sol ayer por la tarde.",
        "Preguntaban si la visita guiada del jardín empieza a las diez.",
        "Avísame si llega el paquete mientras estamos fuera.",
        "No estoy seguro de si dejará de llover antes del anochecer.",
        "Dime cuando termine de sonar el temporizador del horno.",
        "Necesitamos averiguar qué entrada queda más cerca del garaje.",
        "No tengo ni idea de cuánto dura la fila los sábados.",
        "Ella comprobó si la tienda del museo vende postales.",
    ],
    "pt": [
        "Fiquei pensando se a padaria da esquina ainda está aberta hoje à noite.",
        "Ela perguntou se a biblioteca funciona durante o recesso de inverno.",
        "Eu não sei se temos farinha suficiente para fazer o bolo.",
        "Ninguém sabe por que o poste da rua piscou mais cedo.",
        "Vou conferir se o horário da balsa mudou para domingo.",
        "Ele queria saber quantos convidados confirmaram para o jantar.",
        "Precisamos confirmar se a galeria exige reserva antecipada.",
        "Ainda não está claro quando a obra da rua vai terminar.",
        "Não lembro onde deixei meus óculos escuros ontem.",
        "Eles perguntaram se o passeio no jardim começa às dez.",
        "Me avise se a encomenda chegar enquanto estivermos fora.",
        "Não tenho certeza se a chuva vai passar antes do entardecer.",
        "Me diga quando o cronômetro do forno terminar.",
        "Precisamos descobrir qual entrada fica mais perto da garagem.",
        "Não faço ideia de quanto tempo dura a fila aos sábados.",
        "Ela verificou se a loja do museu vende cartões-postais.",
    ],
    "it": [
        "Mi chiedo se la panetteria all'angolo sia ancora aperta stasera.",
        "Lei ha chiesto se la biblioteca rimane aperta durante le vacanze.",
        "Non so se abbiamo abbastanza farina per preparare la torta.",
        "Nessuno sa perché il lampione abbia lampeggiato poco fa.",
        "Controllo subito se l'orario del traghetto è cambiato per domenica.",
        "Lui voleva sapere quanti ospiti hanno confermato per cena.",
        "Dobbiamo verificare se la galleria richiede la prenotazione.",
        "Non è ancora chiaro quando finiranno i lavori stradali.",
        "Non ricordo dove ho lasciato gli occhiali da sole ieri.",
        "Chiedevano se la visita guidata del giardino inizia alle dieci.",
        "Avvisami se il pacco arriva mentre siamo fuori casa.",
        "Non sono sicuro se smetterà di piovere prima del tramonto.",
        "Dimmi quando suona il timer del forno in cucina.",
        "Dobbiamo capire quale ingresso è più vicino al parcheggio.",
        "Non ho idea di quanto sia lunga la coda il sabato mattina.",
        "Lei ha controllato se il negozio del museo vende cartoline.",
    ],
}

# ---------------------------------------------------------------------------
# Rich CC0-1.0 Abbreviation / Decimal / Version / Time / URL Traps (ALL 13 Langs)
# Separated by role (title, inline mid-sentence, sentence-final) so Mode A breaks
# v1's position-0 shortcut and covers every language's non-splitting dot patterns.
# Strictly disjoint from Punct-Stress-130.
# ---------------------------------------------------------------------------
CC0_ABBR_TITLES: dict[str, list[str]] = {
    "en": ["Mr. Adams", "Mrs. Brooks", "Ms. Clark", "Dr. Foster", "Prof. Hayes", "St. Louis", "Lt. Alvarez"],
    "zh": ["Dr. 赵", "Mr. 周", "Mrs. 孙", "Prof. 吴", "Ms. 郑"],
    "yue": ["Dr. 梁", "Mr. 何", "Ms. 郭", "Mrs. 譚", "Prof. 鄧"],
    "ja": ["Dr. 高橋", "Mr. 渡辺", "Prof. 中村", "Ms. 小林"],
    "ko": ["Dr. 이", "Prof. 최", "Mr. 정", "Ms. 강"],
    "th": ["ดร. วิโรจน์", "นพ. กิตติ", "ผศ. อรุณ", "รศ. สุดา", "ศ. มานพ", "น.ส. พิมพ์"],
    "ar": ["د. سامي", "أ.د. طارق", "م. ليلى", "أ. نادية", "د. كريم"],
    "ru": ["Проф. Смирнов", "д-р Петров", "г-н Соколов", "г-жа Орлова", "акад. Волков"],
    "fr": ["M. Moreau", "Mme. Girard", "Mlle. Perrin", "Dr. Lefèvre", "Prof. Chevalier", "St. Denis"],
    "de": ["Hr. Wagner", "Fr. Keller", "Dr. Hoffmann", "Prof. Richter", "St. Pauli"],
    "es": ["Sr. Torres", "Sra. Medina", "Dra. Ruiz", "Prof. Navarro", "Sta. Cruz"],
    "pt": ["Sr. Almeida", "Sra. Mendes", "Dra. Rocha", "Prof. Ribeiro", "Sta. Catarina"],
    "it": ["Dott. Conti", "Dott.ssa Gallo", "Sig. Marino", "Sig.ra Greco", "Prof. Ricci", "Ing. Fontana"],
}

CC0_ABBR_INLINE: dict[str, list[str]] = {
    "en": ["e.g. latency", "i.e. local mode", "Fig. 7", "No. 14", "approx. five", "vs. baseline", "5:15 p.m. before", "9:30 a.m. to", "Vol. 3", "Eq. 2", "Acme Inc. announced", "etc. during"],
    "zh": ["e.g. 端侧推理", "i.e. 本地缓存", "Fig. 8", "No. 6", "下午 4:15 p.m. 之前", "上午 9 a.m. 到", "Ver. 2.3", "docs.example.org"],
    "yue": ["e.g. 離線模式", "i.e. 本機處理", "Fig. 3", "下午 4 p.m. 之前", "上午 10:15 a.m. 開始", "Ver. 2.5", "No. 9", "docs.example.org"],
    "ja": ["e.g. 音声入力", "i.e. 端末処理", "Ver. 3.2", "Fig. 9", "No. 7", "6:20 p.m. までに", "8:45 a.m. から"],
    "ko": ["e.g. 오프라인 모드", "Fig. 6", "No. 8", "오후 5:10 p.m. 전에", "오전 9 a.m. 부터", "Ver. 2.4"],
    "th": ["เวลา 10.45 น. ที่", "เวลา 15.20 น. ณ", "พ.ศ. 2568 โดย", "ก.ม. ที่สอง", "จ. เชียงใหม่", "อ. เมือง", "ต. สุเทพ", "รพ. ศิริราช"],
    "ar": ["ص.ب. جدة قبل", "ص.ب. الدوحة في", "أ.د. نبيل مع", "ت. 2026 خلال", "إلخ. قبل", "م.ب. داخل", "الساعة 4.30 مساءً"],
    "ru": ["т.е. локально", "и т.д. перед", "и т.п. после", "ул. Ленина дом", "стр. 12 в", "рис. 4 на", "кв. 18 по", "г. Казань"],
    "fr": ["p. ex. le japonais", "env. trois minutes", "cf. annexe B", "etc. avant", "c.-à-d. en local", "bd. Haussmann", "av. Victor", "vol. 4 du"],
    "de": ["z.B. Sprache", "bzw. Text", "ca. zehn Minuten", "u.a. Modelle", "d.h. lokal", "usw. vor", "vgl. Kapitel", "Nr. 15 der"],
    "es": ["p. ej. audio", "aprox. cinco minutos", "etc. antes", "núm. 9 del", "pág. 24 en", "6 p.m. antes", "8:30 a.m. hasta"],
    "pt": ["p. ex. texto", "aprox. oito minutos", "etc. antes", "n. 11 do", "pág. 19 na", "5 p.m. antes", "9 a.m. até"],
    "it": ["es. audio", "ad es. numeri", "ecc. durante", "ca. quattro minuti", "cfr. tabella", "n. 7 del", "art. 12 della", "pagg. 8-12"],
}

CC0_ABBR_ENDINGS: dict[str, list[str]] = {
    "en": ["at 5:15 p.m.", "by 8:45 a.m.", "in build v2.4.", "at 98.6%.", "on api.example.org."],
    "zh": ["在 4:45 p.m.。", "到 v2.3。", "为 99.2%。", "见 docs.example.net。"],
    "yue": ["喺 5:15 p.m.。", "去到 v2.5。", "低咗 2.75%。", "睇 docs.example.net。"],
    "ja": ["4:15 p.m. です。", "v2.6 です。", "3.75 です。", "docs.example.net です。"],
    "ko": ["오후 4:20 p.m. 입니다.", "v2.3 입니다.", "98.5% 입니다."],
    "th": ["เวลา 16.30 น.", "เวอร์ชัน v2.3", "ค่า 98.5%"],
    "ar": ["في النسخة v2.3.", "بقيمة 98.5%.", "الساعة 4:30 p.m."],
    "ru": ["в версии v2.3.", "до 98.5%.", "на ул. Мира."],
    "fr": ["vers 18 h 30.", "en version v2.3.", "à 98.5%."],
    "de": ["in Version v2.3.", "bei 98.5%.", "gegen 17 Uhr."],
    "es": ["a las 5:30 p.m.", "en la versión v2.3.", "al 98.5%."],
    "pt": ["às 5:30 p.m.", "na versão v2.3.", "em 98.5%."],
    "it": ["nella versione v2.3.", "al 98.5%.", "alle 5:30 p.m."],
}

CC0_TECH_TOKENS: list[str] = [
    "2.718", "0.95", "12.5%", "98.6%", "42.7", "v2.0", "v2.4.1", "1.18.2",
    "api.example.org", "docs.example.net", "10.0.0.1", "report_v2.pdf",
]

# Expanded CC0-1.0 incomplete trailing clauses (including trailing particles/conjunctions)
SYNTH_INCOMPLETE_TAILS_V2: dict[str, list[str]] = {
    "en": [
        "and whenever the connection drops we should",
        "before we finalize the build make sure that",
        "although the battery level fell below twenty percent we",
        "if the speaker pauses briefly the system will",
        "while the archive is uploading please verify whether",
        "because the room got louder in the afternoon we had to",
    ],
    "zh": [
        "如果待会儿房间里突然变吵的话我们就",
        "虽然离线语音包已经就绪但是还需要确认",
        "在关闭窗口之前请务必先检查一下",
        "只要延迟控制在五毫秒以内我们就能",
        "而在其他情况下，只要稍微调整一下则",
        "根据刚才记录的数据来看，接下来我们还需要把",
    ],
    "yue": [
        "如果陣間收音唔夠清楚我哋就要",
        "雖然個模型已經下載好晒但係仲要",
        "喺熄機之前唔該記得先檢查下",
        "只要網絡一恢復正常系統就會",
        "至於另外嗰邊嘅設定，我哋陣間仲要",
    ],
    "ja": [
        "もし途中で通信が不安定になった場合は",
        "音声の入力レベルを確認してから次の",
        "バッテリー残量が少なくなってきたのでまず",
        "画面を閉じる前に保存されたデータが",
        "一方で別の設定を使う場合には",
    ],
    "ko": [
        "만약 회의실 소음이 갑자기 커지게 되면",
        "앱을 종료하기 전에 먼저 저장된 기록이",
        "네트워크가 잠시 끊기더라도 오프라인 엔진이",
        "다음 슬라이드로 넘어가기 전에 우리가",
        "반면에 다른 환경에서는 먼저",
    ],
    "th": [
        "ถ้าสัญญาณเสียงขาดหายไปชั่วคราวระบบจะ",
        "ก่อนปิดหน้าต่างกรุณาตรวจสอบให้แน่ใจว่า",
        "แม้ว่าในห้องจะมีเสียงรบกวนเพิ่มขึ้นเราก็ยัง",
        "หลังจากอัปเดตเวอร์ชันใหม่เสร็จแล้วทีมงานจะ",
        "ในขณะที่อีกส่วนหนึ่งของไฟล์กำลัง",
    ],
    "ar": [
        "وإذا انقطع الاتصال بالإنترنت فجأة فسوف",
        "قبل إغلاق التطبيق يجب التأكد من أن",
        "على الرغم من ارتفاع الضوضاء في القاعة فإن",
        "عندما ينتهي المتحدث من الجملة الأولى سوف",
        "بينما في بعض الحالات الأخرى فإن",
    ],
    "ru": [
        "а если соединение внезапно оборвётся то мы",
        "прежде чем закрывать окно убедитесь что",
        "хотя уровень шума вырос система всё равно",
        "когда загрузка пакета завершится приложение начнёт",
        "в то время как в других случаях нам придётся",
    ],
    "fr": [
        "et si la connexion coupe brusquement nous devons",
        "avant de fermer la session vérifiez que",
        "bien que le bruit ambiant augmente le filtre",
        "lorsque le téléchargement sera terminé nous pourrons",
        "alors que dans d'autres régions il faut encore",
    ],
    "de": [
        "und sobald die Verbindung kurz abbricht müssen wir",
        "bevor du das Fenster schließt achte darauf dass",
        "obwohl der Raum lauter geworden ist bleibt die",
        "wenn das Sprachpaket fertig geladen ist können wir",
        "während in anderen Fällen zunächst geprüft werden",
    ],
    "es": [
        "y si la conexión se interrumpe de repente debemos",
        "antes de cerrar la ventana comprueba que",
        "aunque aumente el ruido de fondo el filtro",
        "cuando termine la descarga del paquete podremos",
        "mientras que en otros casos conviene primero",
    ],
    "pt": [
        "e se a conexão cair de repente nós vamos",
        "antes de encerrar a sessão confirme se",
        "embora o ruído ambiente tenha aumentado o sistema",
        "quando o download do pacote terminar poderemos",
        "enquanto em outros casos ainda precisamos",
    ],
    "it": [
        "e se la connessione cade improvvisamente dobbiamo",
        "prima di chiudere la finestra controlla che",
        "anche se il rumore di fondo aumenta il filtro",
        "quando il download del pacchetto sarà pronto potremo",
        "mentre in altri casi è necessario prima",
    ],
}

RE_INTERNAL_DOT_SIGNAL = re.compile(
    r"(?:\d+\.\d+|v\d+\.\d+|[A-Za-z0-9-]+\.(?:com|org|net|io|edu|gov|pdf|txt|json)|"
    r"\b(?:Mr|Mrs|Ms|Dr|Prof|St|Sr|Sra|Dra|Mme|Mlle|Hr|Fr|Dott|Sig|Ing|Avv|Fig|No|Vol|Ver|Eq|Inc|Ltd|approx|aprox|env|etc|ecc|ca|cf|cfr|vs|pág|núm|art|ul|стр|рис|ул|кв|Проф|д-р|г-н|г-жа)\.|"
    r"\b(?:e\.g|i\.e|p\.m|a\.m|z\.B|d\.h|u\.a|bzw|usw|т\.е|т\.д|т\.п|p\.\s*ex|p\.\s*ej|ad\s+es)\.|"
    r"(?:ดร|นพ|ผศ|รศ|ศ|น\.ส|พ\.ศ|ก\.ม|น)\.|"
    r"(?:أ\.د|ص\.ب|د|م|ت|هـ|إلخ)\.)",
    re.UNICODE,
)


def seed_all(seed: int = 472) -> None:
    random.seed(seed)
    np.random.seed(seed)
    torch.manual_seed(seed)
    if torch.cuda.is_available():
        torch.cuda.manual_seed_all(seed)


def load_automodel_fp32(model_name: str) -> nn.Module:
    """Load HF AutoModel with guaranteed pure FP32 master weights before AdamW (prevents FP16 NaN)."""
    from transformers import (
        AutoModel,
    )

    try:
        enc = AutoModel.from_pretrained(model_name, dtype=torch.float32)
    except TypeError:
        enc = AutoModel.from_pretrained(model_name, torch_dtype=torch.float32)
    return enc.float()


def is_cjk_ideograph(ch: str) -> bool:
    cp = ord(ch)
    return (0x4E00 <= cp <= 0x9FFF) or (0x3400 <= cp <= 0x4DBF) or (0xF900 <= cp <= 0xFAFF)


def is_hangul_syllable(ch: str) -> bool:
    cp = ord(ch)
    return 0xAC00 <= cp <= 0xD7AF


def is_kana(ch: str) -> bool:
    cp = ord(ch)
    return (0x3040 <= cp <= 0x30FF) or (0x31F0 <= cp <= 0x31FF)


def is_thai_char(ch: str) -> bool:
    cp = ord(ch)
    return 0x0E00 <= cp <= 0x0E7F


def is_arabic_char(ch: str) -> bool:
    cp = ord(ch)
    return (0x0600 <= cp <= 0x06FF) or (0x0750 <= cp <= 0x077F)


def is_cyrillic_char(ch: str) -> bool:
    cp = ord(ch)
    return 0x0400 <= cp <= 0x04FF


def is_latin_char(ch: str) -> bool:
    cp = ord(ch)
    return (0x0041 <= cp <= 0x007A) or (0x00A0 <= cp <= 0x024F) or (0x1E00 <= cp <= 0x1EFF)


def classify_char_script(ch: str) -> str:
    if is_cjk_ideograph(ch):
        return "cjk"
    if is_thai_char(ch):
        return "th"
    if is_hangul_syllable(ch):
        return "hangul"
    if is_kana(ch):
        return "kana"
    if is_arabic_char(ch):
        return "ar"
    if is_cyrillic_char(ch):
        return "ru"
    if is_latin_char(ch):
        return "latn"
    return "generic"


def piece_belongs_to_target_scripts(piece: str) -> bool:
    core = piece.lstrip("\u2581")
    if not core or len(piece) > 32:
        return False
    for ch in core:
        cp = ord(ch)
        if 0x20 <= cp <= 0x7E:
            continue
        if (
            is_cjk_ideograph(ch)
            or is_hangul_syllable(ch)
            or is_kana(ch)
            or is_thai_char(ch)
            or is_arabic_char(ch)
            or is_cyrillic_char(ch)
            or is_latin_char(ch)
            or (0x3000 <= cp <= 0x303F)
            or (0xFF00 <= cp <= 0xFFEF)
        ):
            continue
        return False
    return True


def is_question_sentence(text: str, lang: str) -> bool:
    lc = PE.norm_lang(lang)
    if lc == "th":
        return False
    s = str(text or "").strip().rstrip(CLOSING_QUOTES_PARENS)
    return s.endswith(("?", "？", "؟"))


def has_internal_abbr_or_decimal(text: str) -> bool:
    s = str(text or "").strip()
    if "." not in s:
        return False
    trimmed = s.rstrip(CLOSING_QUOTES_PARENS)
    # Ignore pure ellipsis and pure final period
    body = trimmed[:-1] if trimmed.endswith(".") else trimmed
    if "." not in body:
        return False
    if "..." in s:
        body_no_ell = body.replace("...", "")
        if "." not in body_no_ell:
            return False
    return bool(RE_INTERNAL_DOT_SIGNAL.search(s))


def find_non_terminal_dot_offsets(text: str) -> list[int]:
    """Return both pre-dot (m.start) and post-dot (m.end) char offsets for every non-terminal '.'."""
    s = str(text or "")
    trimmed_end = len(s.rstrip(CLOSING_QUOTES_PARENS))
    offsets: list[int] = []
    n = len(s)
    for m in re.finditer(r"\.", s):
        # Skip sentence-final period at very end of string
        if m.end() >= trimmed_end:
            continue
        # Skip ellipsis runs ('...')
        if (m.start() > 0 and s[m.start() - 1] == ".") or (m.end() < n and s[m.end()] == "."):
            continue
        if m.start() > 0:
            offsets.append(m.start())
        offsets.append(m.end())
    return offsets


def verify_templates_zero_leak(
    excluded_norms: set[str],
    stress_items: list[dict[str, Any]],
) -> None:
    """Hard runtime guard: assert zero overlap between CC0 templates and M2 / Punct-Stress-130."""
    stress_norms = set(excluded_norms)
    for it in stress_items:
        stress_norms.add(PE.norm_dup_text(it.get("input_text", "")))
        for seg in it.get("gold_segments", []):
            stress_norms.add(PE.norm_dup_text(seg))
        if it.get("gold_remainder"):
            stress_norms.add(PE.norm_dup_text(it["gold_remainder"]))

    checked = 0
    for bank_name, bank in (
        ("CC0_DIRECT_QUESTIONS", CC0_DIRECT_QUESTIONS),
        ("CC0_INDIRECT_STATEMENTS", CC0_INDIRECT_STATEMENTS),
        ("SYNTH_INCOMPLETE_TAILS_V2", SYNTH_INCOMPLETE_TAILS_V2),
    ):
        for lang, items in bank.items():
            for txt in items:
                nk = PE.norm_dup_text(txt)
                assert nk and nk not in stress_norms, (
                    f"Zero-leak violation in {bank_name}[{lang}]: {txt!r}"
                )
                checked += 1
    print(f"[zero-leak] verified {checked} CC0 template strings have 0 overlap with M2 & Stress-130.")


# ---------------------------------------------------------------------------
# 1. Pure-Python Pruned SentencePiece Unigram Tokenizer (100% Swift Parity)
# ---------------------------------------------------------------------------
class PrunedSPTokenizer:
    """Exact Unigram Viterbi tokenizer reading `vocab.tsv` (`id\\tpiece\\tscore`).

    Matches `eval/colab/bel463/verify_macos_punct.swift`'s `SPUnigramTokenizer` byte-for-byte
    so Python training/eval and Apple Silicon native inference share identical subword spans.
    """

    METASPACE = "\u2581"

    def __init__(self, pieces_and_scores: list[tuple[str, float]]) -> None:
        self.pieces: list[str] = [p for p, _ in pieces_and_scores]
        self.scores: list[float] = [float(s) for _, s in pieces_and_scores]
        self.vocab_size = len(self.pieces)
        self.piece_to_id: dict[str, int] = {p: i for i, p in enumerate(self.pieces)}

        self.bos_id = self.piece_to_id.get("<s>", 0)
        self.pad_id = self.piece_to_id.get("<pad>", 1)
        self.eos_id = self.piece_to_id.get("</s>", 2)
        self.unk_id = self.piece_to_id.get("<unk>", 3)

        self._trie: dict[str, Any] = {}
        specials = {"<s>", "<pad>", "</s>", "<unk>", "<mask>"}
        for tid, (piece, score) in enumerate(pieces_and_scores):
            if piece in specials or not piece:
                continue
            node = self._trie
            for ch in piece:
                node = node.setdefault(ch, {})
            node["__id__"] = tid
            node["__sc__"] = float(score)

    @classmethod
    def from_tsv(cls, path: pathlib.Path) -> "PrunedSPTokenizer":
        rows: list[tuple[int, str, float]] = []
        with path.open(encoding="utf-8") as f:
            for line in f:
                line = line.rstrip("\n")
                if not line:
                    continue
                parts = line.split("\t")
                if len(parts) >= 3:
                    rows.append((int(parts[0]), parts[1], float(parts[2])))
        rows.sort(key=lambda x: x[0])
        return cls([(p, s) for _, p, s in rows])

    def save_tsv(self, path: pathlib.Path) -> None:
        path.parent.mkdir(parents=True, exist_ok=True)
        with path.open("w", encoding="utf-8") as f:
            for tid, (p, s) in enumerate(zip(self.pieces, self.scores)):
                if any(bad in p for bad in ("\t", "\n", "\r")):
                    raise ValueError(f"Illegal whitespace in vocab piece {tid}: {p!r}")
                f.write(f"{tid}\t{p}\t{s:.6f}\n")

    def encode(self, raw: str, max_len: int = 256) -> dict[str, Any]:
        s = str(raw or "")
        n_raw = len(s)
        if not s.strip():
            return {
                "input_ids": [self.bos_id, self.eos_id],
                "attention_mask": [1, 1],
                "spans": [(-1, -1), (-1, -1)],
                "unk_count": 0,
            }

        norm_chars: list[str] = []
        raw_starts: list[int] = []
        raw_ends: list[int] = []

        idx = 0
        while idx < n_raw and s[idx].isspace():
            idx += 1
        if idx < n_raw:
            norm_chars.append(self.METASPACE)
            raw_starts.append(idx)
            raw_ends.append(idx)
        in_space = False
        while idx < n_raw:
            ch = s[idx]
            if ch.isspace():
                if not in_space:
                    norm_chars.append(self.METASPACE)
                    raw_starts.append(idx)
                    raw_ends.append(idx + 1)
                    in_space = True
                else:
                    raw_ends[-1] = idx + 1
            else:
                in_space = False
                norm_chars.append(ch)
                raw_starts.append(idx)
                raw_ends.append(idx + 1)
            idx += 1
        if len(norm_chars) > 1 and norm_chars[-1] == self.METASPACE:
            norm_chars.pop()
            raw_starts.pop()
            raw_ends.pop()

        n = len(norm_chars)
        neg_inf = -1e30
        best_sc = [neg_inf] * (n + 1)
        best_prev = [-1] * (n + 1)
        best_tok = [self.unk_id] * (n + 1)
        best_sc[0] = 0.0
        unk_pen = -25.0

        trie = self._trie
        for i in range(n):
            base = best_sc[i]
            if base <= neg_inf * 0.5:
                continue
            node = trie
            matched = False
            j = i
            while j < n:
                nxt = node.get(norm_chars[j])
                if nxt is None:
                    break
                node = nxt
                j += 1
                tid = node.get("__id__")
                if tid is not None:
                    matched = True
                    cand = base + node["__sc__"]
                    if cand > best_sc[j]:
                        best_sc[j] = cand
                        best_prev[j] = i
                        best_tok[j] = tid
            if (not matched) or best_sc[i + 1] <= neg_inf * 0.5:
                cand = base + unk_pen
                if cand > best_sc[i + 1]:
                    best_sc[i + 1] = cand
                    best_prev[i + 1] = i
                    best_tok[i + 1] = self.unk_id

        rev_ids: list[int] = []
        rev_spans: list[tuple[int, int]] = []
        cur = n
        while cur > 0:
            prev = best_prev[cur]
            if prev < 0:
                break
            tid = best_tok[cur]
            s0 = raw_starts[prev]
            s1 = raw_ends[cur - 1]
            if norm_chars[prev] == self.METASPACE and prev + 1 < cur:
                s0 = raw_starts[prev + 1]
            if s1 < s0:
                s1 = s0
            rev_ids.append(tid)
            rev_spans.append((s0, s1))
            cur = prev

        rev_ids.reverse()
        rev_spans.reverse()
        budget = max(0, max_len - 2)
        rev_ids = rev_ids[:budget]
        rev_spans = rev_spans[:budget]

        unk_count = sum(1 for t in rev_ids if t == self.unk_id)
        ids = [self.bos_id] + rev_ids + [self.eos_id]
        spans = [(-1, -1)] + rev_spans + [(-1, -1)]
        mask = [1] * len(ids)
        return {
            "input_ids": ids,
            "attention_mask": mask,
            "spans": spans,
            "unk_count": unk_count,
        }


def measure_unk_rates(
    tok: PrunedSPTokenizer,
    texts_by_lang: dict[str, list[str]],
) -> dict[str, Any]:
    """Compute exact per-language, macro, micro, and worst-language `<unk>` rates."""
    rates: dict[str, Any] = {}
    all_unks = 0
    all_toks = 0
    max_lang = ""
    max_rate = -1.0
    for lang in PE.TARGET_LANGS:
        l_unks = 0
        l_toks = 0
        for txt in texts_by_lang.get(lang, []):
            enc = tok.encode(txt, max_len=256)
            l_unks += enc["unk_count"]
            l_toks += max(0, len(enc["input_ids"]) - 2)
        rate = (l_unks / l_toks) if l_toks > 0 else 0.0
        rates[lang] = round(rate, 6)
        if rate > max_rate:
            max_rate = rate
            max_lang = lang
        all_unks += l_unks
        all_toks += l_toks
    rates["macro_avg"] = round(
        sum(float(rates[l]) for l in PE.TARGET_LANGS) / len(PE.TARGET_LANGS), 6
    )
    rates["micro_avg"] = round((all_unks / all_toks) if all_toks > 0 else 0.0, 6)
    rates["max_lang"] = max_lang
    rates["max_lang_rate"] = round(max_rate, 6)
    return rates


# ---------------------------------------------------------------------------
# 2. Balanced 250k -> 42k SentencePiece Vocab Pruning (Complete CJK/Thai Fallback)
# ---------------------------------------------------------------------------
def build_pruned_xlmr_vocab_v2(
    hf_model_name: str,
    train_texts_by_lang: dict[str, list[str]],
    dev_texts_by_lang: dict[str, list[str]],
    target_vocab_size: int = 42_000,
    cjk_char_budget: int = 6_800,
    hangul_char_budget: int = 1_800,
) -> tuple[PrunedSPTokenizer, list[dict[str, Any]], dict[str, Any], dict[str, Any]]:
    """Prune XLM-R 250,002 SentencePiece Unigram vocab to `target_vocab_size` (42k) on TRAIN ONLY.

    Fixes v1's high zh/yue/th `<unk>` rates via:
      1. Guaranteed bare single-char coverage for ALL Thai U+0E01..U+0E5B, ALL Kana,
         Arabic, Cyrillic, Latin-Ext, printable ASCII, and up to `cjk_char_budget` (6,800)
         CJK Hanzi (train-observed + Cantonese core + all XLM-R bare & metaspace-derived Hanzi)
         + `hangul_char_budget` (1,800) Hangul syllables.
      2. When a target character only exists in XLM-R as `▁ch` or inside multi-char tokens,
         synthesizes a bare single-char fallback entry initialized from `▁ch`'s pretrained
         embedding (or mean of containing XLM-R piece embeddings) with lower Viterbi score so
         multi-char subwords always take priority and `<unk>` is avoided.
      3. Script-aware multi-char subword floors (Thai 2,600 / zh 2,200 / yue 2,200 / ja 2,000 /
         ko 2,000 / ar 2,000 / ru 1,900 / EU 1,800) + temperature-smoothed balanced pooling.
      4. Enforces `len(piece) <= 32` for exact byte-for-byte parity with Swift `SPUnigramTokenizer`.
    """
    import sentencepiece as spm
    from huggingface_hub import hf_hub_download
    from transformers import (
        AutoTokenizer,
    )

    hf_tok = AutoTokenizer.from_pretrained(hf_model_name)
    sp_path = hf_hub_download(hf_model_name, "sentencepiece.bpe.model")
    sp = spm.SentencePieceProcessor(model_file=sp_path)

    vocab_dict: dict[str, int] = hf_tok.get_vocab()
    id_to_piece: dict[int, str] = {idx: piece for piece, idx in vocab_dict.items()}
    sp_piece_to_score: dict[str, float] = {}
    for sp_id in range(sp.get_piece_size()):
        sp_piece_to_score[sp.id_to_piece(sp_id)] = float(sp.get_score(sp_id))

    # Build inverted index from char -> highest-scoring XLM-R pieces containing that char
    char_to_xlmr_scored: dict[str, list[tuple[float, int]]] = defaultdict(list)
    for piece, oid in vocab_dict.items():
        if piece in ("<s>", "<pad>", "</s>", "<unk>", "<mask>") or len(piece) > 32:
            continue
        sc = sp_piece_to_score.get(piece, -13.0)
        core = piece.lstrip("\u2581")
        if len(core) >= 2:
            for ch in set(core):
                if ord(ch) >= 0x80:
                    char_to_xlmr_scored[ch].append((sc, oid))
    char_to_xlmr_oids: dict[str, list[int]] = {}
    for ch, pairs in char_to_xlmr_scored.items():
        pairs.sort(key=lambda x: x[0], reverse=True)
        char_to_xlmr_oids[ch] = [oid for _, oid in pairs[:8]]
    del char_to_xlmr_scored

    selected_entries: list[dict[str, Any]] = []
    selected_pieces: set[str] = set()
    selected_old_ids: set[int] = set()

    def _add_entry(piece: str, score: float, init_mode: str, old_ids: list[int]) -> bool:
        if len(selected_entries) >= target_vocab_size:
            return False
        if not piece or len(piece) > 32 or any(c in "\t\n\r" for c in piece):
            return False
        if piece in selected_pieces:
            return False
        selected_pieces.add(piece)
        if init_mode == "direct" and old_ids:
            selected_old_ids.add(old_ids[0])
        selected_entries.append({
            "piece": piece,
            "score": float(score),
            "init_mode": init_mode,
            "old_ids": [int(x) for x in old_ids],
        })
        return True

    def _try_add_direct_oid(oid: int) -> bool:
        if oid in selected_old_ids or oid not in id_to_piece:
            return False
        piece = id_to_piece[oid]
        if piece in ("<s>", "<pad>", "</s>"):
            sc = 0.0
        elif piece == "<unk>":
            sc = -100.0
        else:
            sc = sp_piece_to_score.get(piece, -12.0)
        return _add_entry(piece, sc, "direct", [oid])

    def _ensure_bare_char(ch: str, script_tag: str | None = None) -> bool:
        if not ch or ch.isspace() or ch in "\t\n\r" or ch in selected_pieces:
            return False
        if len(selected_entries) >= target_vocab_size:
            return False
        # Priority 1: genuine bare single-char piece directly in XLM-R
        oid = vocab_dict.get(ch)
        if oid is not None:
            return _try_add_direct_oid(oid)
        # Priority 2: metaspace-prefixed `▁ch` exists in XLM-R -> copy its pretrained embedding
        meta_piece = "\u2581" + ch
        moid = vocab_dict.get(meta_piece)
        if moid is not None:
            base_sc = sp_piece_to_score.get(meta_piece, -13.0)
            return _add_entry(ch, min(base_sc - 0.5, -12.5), "from_metaspace", [moid])
        # Priority 3: character appears inside multi-char XLM-R pieces -> mean of containing embeddings
        c_oids = char_to_xlmr_oids.get(ch)
        if c_oids:
            return _add_entry(ch, -14.0, "from_containing", c_oids)
        # Priority 4: unseen in XLM-R -> initialize from same-script single-char embedding mean
        tag = script_tag or classify_char_script(ch)
        return _add_entry(ch, -14.5, f"from_script_mean:{tag}", [])

    # Pass 1: Mandatory special tokens pinned at exact IDs 0..3 + metaspace + ASCII + punct
    for sp_oid in (
        hf_tok.bos_token_id if hf_tok.bos_token_id is not None else 0,
        hf_tok.pad_token_id if hf_tok.pad_token_id is not None else 1,
        hf_tok.eos_token_id if hf_tok.eos_token_id is not None else 2,
        hf_tok.unk_token_id if hf_tok.unk_token_id is not None else 3,
    ):
        _try_add_direct_oid(int(sp_oid))

    meta_oid = vocab_dict.get("\u2581")
    if meta_oid is not None:
        _try_add_direct_oid(meta_oid)

    for cp in range(0x21, 0x7F):
        ch = chr(cp)
        _ensure_bare_char(ch, "latn")
        m_oid = vocab_dict.get("\u2581" + ch)
        if m_oid is not None:
            _try_add_direct_oid(m_oid)

    for ch in "，。？！、；：（）《》「」『』“”‘’—…·،؛؟¿¡«»„–€£¥฿₽°%":
        _ensure_bare_char(ch, "generic")

    # Pass 2: Complete non-CJK script single-char coverage (Thai, Arabic, Cyrillic, Latin-Ext, Kana)
    for cp in range(0x0E01, 0x0E5C):
        ch = chr(cp)
        _ensure_bare_char(ch, "th")
        m_oid = vocab_dict.get("\u2581" + ch)
        if m_oid is not None:
            _try_add_direct_oid(m_oid)

    for cp in range(0x3041, 0x3097):
        _ensure_bare_char(chr(cp), "kana")
    for cp in range(0x30A1, 0x30FB):
        _ensure_bare_char(chr(cp), "kana")
    for ch in "ー・ゝゞヽヾ":
        _ensure_bare_char(ch, "kana")

    for piece, oid in sorted(vocab_dict.items(), key=lambda kv: sp_piece_to_score.get(kv[0], -20.0), reverse=True):
        if len(piece) == 1 and (is_arabic_char(piece) or is_cyrillic_char(piece) or (0x00A0 <= ord(piece) <= 0x024F)):
            _try_add_direct_oid(oid)

    # Pass 3: Generous CJK Hanzi (zh/yue/ja) & Hangul (ko) single-char coverage
    cjk_train_freq: Counter[str] = Counter()
    hangul_train_freq: Counter[str] = Counter()
    other_train_chars: Counter[str] = Counter()
    for lang, texts in train_texts_by_lang.items():
        for txt in texts:
            for ch in txt:
                if ch.isspace() or ch in "\t\n\r":
                    continue
                if is_cjk_ideograph(ch):
                    cjk_train_freq[ch] += 1
                elif is_hangul_syllable(ch):
                    hangul_train_freq[ch] += 1
                else:
                    other_train_chars[ch] += 1

    # Pass 3a: All train-observed Hanzi + core Cantonese colloquial Hanzi
    cjk_added = 0
    for ch in CORE_YUE_CHARS:
        if is_cjk_ideograph(ch) and cjk_added < cjk_char_budget:
            if _ensure_bare_char(ch, "cjk"):
                cjk_added += 1
    for ch, _ in cjk_train_freq.most_common():
        if cjk_added >= cjk_char_budget:
            break
        if _ensure_bare_char(ch, "cjk"):
            cjk_added += 1

    # Pass 3b: Remaining XLM-R Hanzi (bare `ch` OR metaspace `▁ch`), ranked by XLM-R SP score
    xlmr_cjk_candidates: dict[str, float] = {}
    for piece, oid in vocab_dict.items():
        core = piece.lstrip("\u2581")
        if len(core) == 1 and is_cjk_ideograph(core):
            sc = sp_piece_to_score.get(piece, -14.0)
            if core not in xlmr_cjk_candidates or sc > xlmr_cjk_candidates[core]:
                xlmr_cjk_candidates[core] = sc
    for ch, _ in sorted(xlmr_cjk_candidates.items(), key=lambda kv: kv[1], reverse=True):
        if cjk_added >= cjk_char_budget:
            break
        if _ensure_bare_char(ch, "cjk"):
            cjk_added += 1

    # Also promote Hanzi that only appeared inside XLM-R multi-char tokens up to `cjk_char_budget`
    if cjk_added < cjk_char_budget:
        multi_cjk_cands: list[tuple[float, str]] = []
        for ch, oids in char_to_xlmr_oids.items():
            if is_cjk_ideograph(ch) and ch not in selected_pieces and oids:
                best_sc = sp_piece_to_score.get(id_to_piece[oids[0]], -15.0)
                multi_cjk_cands.append((best_sc, ch))
        multi_cjk_cands.sort(key=lambda x: x[0], reverse=True)
        for _, ch in multi_cjk_cands:
            if cjk_added >= cjk_char_budget:
                break
            if _ensure_bare_char(ch, "cjk"):
                cjk_added += 1

    # Pass 3c: Hangul syllables (train-observed first, then XLM-R single-char Hangul by SP score)
    hangul_added = 0
    for ch, _ in hangul_train_freq.most_common():
        if hangul_added >= hangul_char_budget:
            break
        if _ensure_bare_char(ch, "hangul"):
            hangul_added += 1

    xlmr_hangul_cands: dict[str, float] = {}
    for piece, oid in vocab_dict.items():
        core = piece.lstrip("\u2581")
        if len(core) == 1 and is_hangul_syllable(core):
            sc = sp_piece_to_score.get(piece, -14.0)
            if core not in xlmr_hangul_cands or sc > xlmr_hangul_cands[core]:
                xlmr_hangul_cands[core] = sc
    for ch, _ in sorted(xlmr_hangul_cands.items(), key=lambda kv: kv[1], reverse=True):
        if hangul_added >= hangul_char_budget:
            break
        if _ensure_bare_char(ch, "hangul"):
            hangul_added += 1

    # Pass 3d: Any remaining train-observed non-CJK/non-Hangul single characters (accents, currency, etc.)
    for ch, _ in other_train_chars.most_common():
        if ch not in selected_pieces and classify_char_script(ch) != "generic":
            _ensure_bare_char(ch)
        elif ch not in selected_pieces and other_train_chars[ch] >= 3:
            _ensure_bare_char(ch)

    char_pass_count = len(selected_entries)

    # Pass 4: Fast batched per-language subword frequency counting on TRAIN ONLY
    lang_counters: dict[str, Counter[int]] = {}
    for lang in PE.TARGET_LANGS:
        cnt: Counter[int] = Counter()
        texts = train_texts_by_lang.get(lang, [])
        for start in range(0, len(texts), 2048):
            chunk = texts[start : start + 2048]
            enc = hf_tok(chunk, add_special_tokens=False, truncation=True, max_length=256)
            for seq in enc["input_ids"]:
                cnt.update(seq)
        lang_counters[lang] = cnt

    # Script-aware guaranteed floors per language (priority order: Thai, CJK, Arabic, Russian, EU)
    floor_order = ["th", "zh", "yue", "ja", "ko", "ar", "ru", "en", "fr", "de", "es", "pt", "it"]
    per_lang_added: dict[str, int] = {}
    for lang in floor_order:
        floor_n = SCRIPT_SUBWORD_FLOORS.get(lang, 1_800)
        added = 0
        for oid, _ in lang_counters[lang].most_common():
            if len(selected_entries) >= target_vocab_size:
                break
            if _try_add_direct_oid(int(oid)):
                added += 1
                if added >= floor_n:
                    break
        per_lang_added[lang] = added

    # Pass 5: Temperature-smoothed cross-lingual balanced pooling up to exact `target_vocab_size`
    global_score: Counter[int] = Counter()
    for lang, cnt in lang_counters.items():
        total = max(1, sum(cnt.values()))
        # Slight extra boost for Thai/zh/yue multi-char subwords
        boost = 1.25 if lang in ("th", "zh", "yue") else 1.0
        for oid, c in cnt.items():
            if oid not in selected_old_ids:
                global_score[oid] += boost * ((c / total) ** 0.7)

    for oid, _ in global_score.most_common():
        if len(selected_entries) >= target_vocab_size:
            break
        _try_add_direct_oid(int(oid))

    # Pass 6: If still under `target_vocab_size`, pad with highest-scoring XLM-R pieces from our 13 scripts
    if len(selected_entries) < target_vocab_size:
        script_cands = [
            (sp_piece_to_score.get(piece, -20.0), oid)
            for piece, oid in vocab_dict.items()
            if oid not in selected_old_ids and piece_belongs_to_target_scripts(piece)
        ]
        script_cands.sort(key=lambda x: x[0], reverse=True)
        for _, oid in script_cands:
            if len(selected_entries) >= target_vocab_size:
                break
            _try_add_direct_oid(int(oid))

    # Final fallback pad (only relevant in tiny synthetic tests)
    for oid in range(len(id_to_piece)):
        if len(selected_entries) >= target_vocab_size:
            break
        _try_add_direct_oid(oid)

    pieces_and_scores = [(e["piece"], e["score"]) for e in selected_entries]
    pruned_tok = PrunedSPTokenizer(pieces_and_scores)
    dev_unk_rates = measure_unk_rates(pruned_tok, dev_texts_by_lang)

    mode_counts = Counter(e["init_mode"].split(":")[0] for e in selected_entries)
    vocab_stats = {
        "target_vocab_size": target_vocab_size,
        "actual_vocab_size": len(selected_entries),
        "char_pass_slots": char_pass_count,
        "cjk_bare_chars": cjk_added,
        "hangul_bare_chars": hangul_added,
        "init_mode_counts": dict(mode_counts),
        "per_lang_floor_added": per_lang_added,
    }
    return pruned_tok, selected_entries, dev_unk_rates, vocab_stats


def initialize_pruned_embeddings(
    old_w: torch.Tensor,
    selected_entries: list[dict[str, Any]],
    pad_id: int = 1,
    unk_id: int = 3,
) -> nn.Embedding:
    """Initialize `[V_pruned, H]` FP32 embeddings cleanly from pretrained XLM-R / mMiniLMv2 table."""
    old_w_f32 = old_w.detach().float().cpu()
    vocab_size = len(selected_entries)
    hidden = old_w_f32.shape[1]
    new_emb = nn.Embedding(vocab_size, hidden, padding_idx=pad_id)

    # Precompute same-script single-char embedding means for unseen char fallback
    script_vecs: dict[str, list[torch.Tensor]] = defaultdict(list)
    for entry in selected_entries:
        if entry["init_mode"] == "direct" and len(entry["piece"]) == 1 and entry["old_ids"]:
            tag = classify_char_script(entry["piece"])
            script_vecs[tag].append(old_w_f32[entry["old_ids"][0]])
    script_means: dict[str, torch.Tensor] = {}
    for tag, vecs in script_vecs.items():
        if vecs:
            script_means[tag] = torch.stack(vecs, dim=0).mean(dim=0)
    unk_vec = old_w_f32[unk_id]

    with torch.no_grad():
        for new_id, entry in enumerate(selected_entries):
            mode = entry["init_mode"]
            oids = entry["old_ids"]
            if mode in ("direct", "from_metaspace") and oids:
                new_emb.weight[new_id].copy_(old_w_f32[oids[0]])
            elif mode == "from_containing" and oids:
                new_emb.weight[new_id].copy_(old_w_f32[oids].mean(dim=0))
            elif mode.startswith("from_script_mean:"):
                tag = mode.split(":", 1)[1]
                new_emb.weight[new_id].copy_(script_means.get(tag, unk_vec))
            else:
                new_emb.weight[new_id].copy_(unk_vec)
        assert torch.isfinite(new_emb.weight).all(), "Non-finite value in initialized pruned embeddings!"
    return new_emb


# ---------------------------------------------------------------------------
# 3. Zero-Leakage Multi-Source Corpus Mining (FLEURS + CV17 Train + TyDiQA)
# ---------------------------------------------------------------------------
def load_fleurs_split_13lang(
    split: str,
    excluded_ids: set[str],
    excluded_norms: set[str],
    max_per_lang: int = 0,
) -> dict[str, list[dict[str, str]]]:
    """Load `google/fleurs` TSV across all 13 languages, strictly filtering M2 IDs on train/dev."""
    from huggingface_hub import hf_hub_download

    out: dict[str, list[dict[str, str]]] = {l: [] for l in PE.TARGET_LANGS}
    for lang, locale in PE.FLEURS_LOCALES.items():
        tsv_path = hf_hub_download("google/fleurs", f"data/{locale}/{split}.tsv", repo_type="dataset")
        seen_sid: set[str] = set()
        with open(tsv_path, encoding="utf-8") as f:
            reader = csv.reader(f, delimiter="\t")
            for row in reader:
                if len(row) < 3:
                    continue
                sid = row[0].strip()
                raw_txt = row[2].strip()
                if not sid or not raw_txt or sid in seen_sid:
                    continue
                if split in ("train", "dev") and (
                    sid in excluded_ids or PE.norm_dup_text(raw_txt) in excluded_norms
                ):
                    continue
                seen_sid.add(sid)
                out[lang].append({
                    "id": f"fleurs-{lang}-{split}-{sid}",
                    "sid": sid,
                    "lang": lang,
                    "text": raw_txt,
                })
                if max_per_lang > 0 and len(out[lang]) >= max_per_lang:
                    break
    return out


def _reservoir_push(
    buf: list[str],
    item: str,
    seen_count: int,
    cap: int,
    rng: random.Random,
) -> None:
    if cap <= 0:
        buf.append(item)
        return
    if len(buf) < cap:
        buf.append(item)
    else:
        j = rng.randint(0, seen_count - 1)
        if j < cap:
            buf[j] = item


def load_cv17_train_mined_13lang(
    excluded_norms: set[str],
    max_general_per_lang: int = 5_000,
    max_questions_per_lang: int = 5_000,
    max_abbr_per_lang: int = 1_500,
    seed: int = 472,
) -> dict[str, dict[str, Any]]:
    """Scan FULL `fsicoli/common_voice_17_0` `train.tsv` ONLY (CC0-1.0, zero audio download!).

    Mines ALL real questions ending in `?`/`？`/`؟`, real abbreviation/decimal sentences,
    and diverse general transcripts across all 13 target languages via deterministic reservoir
    sampling so huge TSVs are covered uniformly. Never touches `dev.tsv`/`test.tsv`/`validated.tsv`.
    """
    from huggingface_hub import hf_hub_download

    result: dict[str, dict[str, Any]] = {}
    for l_idx, (lang, cv_code) in enumerate(CV17_LOCALES.items()):
        rng = random.Random(seed + 1000 + l_idx)
        general: list[str] = []
        questions: list[str] = []
        abbrs: list[str] = []
        seen_norm: set[str] = set()
        n_scanned = 0
        n_gen_seen = 0
        n_q_seen = 0
        n_abbr_seen = 0

        rel = f"transcript/{cv_code}/train.tsv"
        try:
            tsv_path = hf_hub_download("fsicoli/common_voice_17_0", rel, repo_type="dataset")
            with open(tsv_path, encoding="utf-8", errors="replace") as f:
                reader = csv.DictReader(f, delimiter="\t")
                for row in reader:
                    n_scanned += 1
                    txt = str(row.get("sentence") or "").strip()
                    if len(txt) < 6 or len(txt) > 320:
                        continue
                    nk = PE.norm_dup_text(txt)
                    if not nk or nk in seen_norm or nk in excluded_norms:
                        continue
                    seen_norm.add(nk)

                    if is_question_sentence(txt, lang):
                        n_q_seen += 1
                        _reservoir_push(questions, txt, n_q_seen, max_questions_per_lang, rng)
                    else:
                        n_gen_seen += 1
                        _reservoir_push(general, txt, n_gen_seen, max_general_per_lang, rng)

                    if has_internal_abbr_or_decimal(txt):
                        n_abbr_seen += 1
                        _reservoir_push(abbrs, txt, n_abbr_seen, max_abbr_per_lang, rng)
        except Exception as exc:
            print(f"[warn] CV17 train.tsv unavailable for {lang} ({cv_code}): {exc}")

        result[lang] = {
            "general": general,
            "questions": questions,
            "abbrs": abbrs,
            "scanned_rows": n_scanned,
            "unique_questions_found": n_q_seen,
            "unique_abbrs_found": n_abbr_seen,
        }
    return result


def load_tydiqa_train_questions(
    excluded_norms: set[str],
    max_per_lang: int = 2_500,
) -> dict[str, list[str]]:
    """Load `google-research-datasets/tydiqa` (Apache-2.0) `train` questions ONLY."""
    out: dict[str, list[str]] = {l: [] for l in PE.TARGET_LANGS}
    tydi_map = {
        "english": "en",
        "arabic": "ar",
        "japanese": "ja",
        "korean": "ko",
        "russian": "ru",
        "thai": "th",
    }
    try:
        from datasets import (
            load_dataset,
        )

        ds = load_dataset("google-research-datasets/tydiqa", "primary_task", split="train", streaming=True)
        seen: dict[str, set[str]] = defaultdict(set)
        for row in ds:
            raw_lang = str(row.get("language") or "").lower()
            lang = tydi_map.get(raw_lang)
            if not lang or len(out[lang]) >= max_per_lang:
                if all(len(out[l]) >= max_per_lang for l in tydi_map.values()):
                    break
                continue
            q = str(row.get("question_text") or "").strip()
            if len(q) < 6:
                continue
            nk = PE.norm_dup_text(q)
            if not nk or nk in seen[lang] or nk in excluded_norms:
                continue
            seen[lang].add(nk)
            if lang != "th" and not is_question_sentence(q, lang):
                q = q + ("؟" if lang == "ar" else ("？" if lang == "ja" else "?"))
            out[lang].append(q)
    except Exception as exc:
        print(f"[warn] TyDiQA streaming load skipped ({exc}); continuing with FLEURS + CV17 + CC0 templates.")
    return out


# ---------------------------------------------------------------------------
# 4. Sentinel-Exact Punctuation Extraction, ASR Case Aug & Streaming Builder
# ---------------------------------------------------------------------------
@dataclass
class LabeledExample:
    lang: str
    input_text: str
    gold_segments: list[str]
    gold_remainder: str
    force: bool
    comma_char_ends: list[int]
    period_char_ends: list[int]
    qmark_char_ends: list[int]
    no_split_char_ends: list[int]
    tail_hold: int  # 1 if incomplete tail, 0 if complete


def _safe_lowercase_char(ch: str) -> str:
    low = ch.lower()
    return low if len(low) == len(ch) else ch


def _apply_asr_case_aug(
    text: str,
    lang: str,
    rng: random.Random,
    is_first_sent: bool = True,
) -> str:
    """Length-preserving ASR case augmentation for cased scripts so boundary/QMARK detection
    never relies on capitalization crutches."""
    lc = PE.norm_lang(lang)
    if lc not in CASED_LANGS or not text:
        return text

    r = rng.random()
    if lc == "de":
        # German ASR usually keeps noun caps, while sentence-initial word is often lowercase
        if r < 0.50:
            return _safe_lowercase_char(text[0]) + text[1:]
        if r < 0.62:
            return "".join(_safe_lowercase_char(c) for c in text)
        return text

    if is_first_sent:
        if r < 0.35:
            return _safe_lowercase_char(text[0]) + text[1:]
        if r < 0.60:
            return "".join(_safe_lowercase_char(c) for c in text)
        return text
    else:
        # 2nd/3rd sentence in unpunctuated multi-sentence ASR very often starts lowercase!
        if r < 0.48:
            return _safe_lowercase_char(text[0]) + text[1:]
        if r < 0.72:
            return "".join(_safe_lowercase_char(c) for c in text)
        return text


def _extract_punct_events(
    clean_sentence: str,
    lang: str,
    strip_punct: bool,
    rng: random.Random | None = None,
    apply_case_aug: bool = False,
    is_first_sent: bool = True,
) -> tuple[str, list[int], str]:
    """Strip or retain punctuation with zero-drift sentinel-based comma char offsets."""
    s = clean_sentence.strip()
    lc = PE.norm_lang(lang)
    end_type = "QMARK" if is_question_sentence(s, lc) else "PERIOD"
    if not strip_punct:
        comma_ends = [m.start() for m in re.finditer(r"[,，、،]", s) if m.start() > 0]
        return s, comma_ends, end_type

    comma_sentinel = "\uE002"
    out_chars: list[str] = []
    n = len(s)
    for i, ch in enumerate(s):
        is_dec = (ch == "." and i > 0 and i + 1 < n and s[i - 1].isdigit() and s[i + 1].isdigit())
        is_time = (ch == ":" and i > 0 and i + 1 < n and s[i - 1].isdigit() and s[i + 1].isdigit())
        if is_dec or is_time:
            out_chars.append(ch)
        elif ch in ",，、،":
            out_chars.append(comma_sentinel)
            if lc not in ("zh", "yue", "ja"):
                out_chars.append(" ")
        elif ch in ".!?;:؛؟。！？；：…—–-()[]{}（）《》「」『』“”\"'¿¡«»›‹":
            if lc not in ("zh", "yue", "ja"):
                out_chars.append(" ")
        else:
            out_chars.append(ch)

    raw_marked = "".join(out_chars)
    raw_marked = re.sub(r"\s+", " ", raw_marked).strip()
    if lc in ("zh", "yue", "ja"):
        raw_marked = re.sub(
            r"(?<=[\u3040-\u9fff\uE002])\s+(?=[\u3040-\u9fff\uE002])",
            "",
            raw_marked,
        )

    final_chars: list[str] = []
    comma_ends: list[int] = []
    for ch in raw_marked:
        if ch == comma_sentinel:
            # Anchor comma at last non-space char emitted so far
            pos = len(final_chars)
            while pos > 0 and final_chars[pos - 1].isspace():
                pos -= 1
            if pos > 0 and (not comma_ends or comma_ends[-1] != pos):
                comma_ends.append(pos)
        else:
            final_chars.append(ch)

    out = "".join(final_chars).strip()
    comma_ends = [c for c in comma_ends if 0 < c < len(out)]
    if apply_case_aug and rng is not None and out:
        out = _apply_asr_case_aug(out, lc, rng, is_first_sent=is_first_sent)
    return out, comma_ends, end_type


def _truncate_incomplete(
    sentence: str,
    lang: str,
    rng: random.Random,
    strip_punct: bool = True,
    apply_case_aug: bool = False,
) -> str:
    """Create a realistic mid-sentence incomplete streaming tail (35%-72% prefix).

    When `strip_punct=False`, preserves internal commas/brackets (matching punctuated
    incomplete tails like M2 `seg-zh-03`) while ensuring no terminal `.!?。！？` ends the tail.
    """
    lc = PE.norm_lang(lang)
    if strip_punct:
        s = PE.strip_punctuation_asr(sentence, lc)
    else:
        s = sentence.strip().rstrip(".!?。！？؟ ")
        # If a single corpus row contains multiple punctuated sentences, take only the final clause
        # so an incomplete remainder never embeds an unmarked sentence boundary.
        clauses = [c.strip() for c in re.split(r"(?<=[!?。！？؟])\s+|(?<!\d)\.(?!\d)\s+", s) if c.strip()]
        if clauses:
            s = clauses[-1]

    if lc in ("zh", "yue", "ja", "th"):
        if len(s) < 8:
            return s
        lo = max(3, int(len(s) * 0.35))
        hi = max(lo + 1, int(len(s) * 0.72))
        cut = PE.snap_past_combining(s, rng.randint(lo, min(hi, len(s) - 2)))
        out = s[:cut].strip().rstrip(".!?。！？؟,，、، ")
        return out

    words = s.split()
    if len(words) < 4:
        return s
    k = rng.randint(max(2, len(words) // 3), max(2, (len(words) * 2) // 3))
    out = " ".join(words[:k]).strip().rstrip(".!?。！？؟,，、، ")
    if strip_punct and apply_case_aug and out:
        out = _apply_asr_case_aug(out, lc, rng, is_first_sent=False)
    return out


def _insert_mid_sentence(base: str, insert_str: str, lang: str, rng: random.Random) -> str:
    """Insert an inline abbreviation / version / URL cleanly at an internal word/char boundary."""
    lc = PE.norm_lang(lang)
    s = base.strip()
    if lc in ("zh", "yue", "ja"):
        if len(s) < 6:
            return f"{insert_str} {s}"
        pos = rng.randint(max(2, len(s) // 4), max(3, (len(s) * 3) // 4))
        return f"{s[:pos]} {insert_str} {s[pos:]}"
    if lc == "th":
        if len(s) < 10:
            return f"{insert_str} {s}"
        pos = PE.snap_past_combining(s, rng.randint(len(s) // 4, (len(s) * 3) // 4))
        return f"{s[:pos]} {insert_str} {s[pos:]}"
    words = s.split()
    if len(words) < 4:
        return f"{insert_str} {s}"
    idx = rng.randint(1, len(words) - 2)
    return " ".join(words[:idx] + [insert_str] + words[idx:])


def _strip_terminal_punct(s: str) -> str:
    return s.strip().rstrip(".!?。！？؟ ")


def build_streaming_examples_v2(
    stmt_by_lang: dict[str, list[str]],
    q_real_by_lang: dict[str, list[str]],
    abbr_real_by_lang: dict[str, list[str]],
    rng: random.Random,
    target_per_lang: int,
    include_cc0_templates: bool = True,
    q_tpl_by_lang: dict[str, list[str]] | None = None,
    ind_tpl_by_lang: dict[str, list[str]] | None = None,
) -> list[LabeledExample]:
    """Build balanced v2 multi-sentence, QMARK, direct-vs-indirect, abbr-trap, and hold examples."""
    examples: list[LabeledExample] = []

    q_tpl_src = q_tpl_by_lang if q_tpl_by_lang is not None else CC0_DIRECT_QUESTIONS
    ind_tpl_src = ind_tpl_by_lang if ind_tpl_by_lang is not None else CC0_INDIRECT_STATEMENTS

    for lang in PE.TARGET_LANGS:
        stmts = [s.strip() for s in stmt_by_lang.get(lang, []) if len(s.strip()) >= 6]
        q_real = [s.strip() for s in q_real_by_lang.get(lang, []) if len(s.strip()) >= 6]
        abbr_real = [s.strip() for s in abbr_real_by_lang.get(lang, []) if len(s.strip()) >= 8]
        q_tpl = list(q_tpl_src.get(lang, [])) if include_cc0_templates else []
        ind_tpl = list(ind_tpl_src.get(lang, [])) if include_cc0_templates else []

        if not stmts:
            stmts = list(ind_tpl) or list(q_tpl)
        if not stmts:
            continue

        sep = "" if lang in ("zh", "yue", "ja") else " "

        def pick_question() -> str:
            if q_real and q_tpl:
                # 60% real mined (CV17+FLEURS+TyDiQA), 40% CC0 conversational/yes-no templates
                return rng.choice(q_real) if rng.random() < 0.60 else rng.choice(q_tpl)
            if q_real:
                return rng.choice(q_real)
            if q_tpl:
                return rng.choice(q_tpl)
            return rng.choice(stmts)

        for _ in range(target_per_lang):
            mode_r = rng.random()

            # -----------------------------------------------------------------
            # Mode A (18%): Rich Abbreviation / Decimal / Version / URL / Time
            #               NO_SPLIT_ABBR hard negatives (mid/init/final + real)
            # -----------------------------------------------------------------
            if include_cc0_templates and mode_r < 0.18:
                sub_r = rng.random()
                s1_base = rng.choice(stmts)
                s2_base = rng.choice(stmts)
                s1_clean, c1, end1 = _extract_punct_events(s1_base, lang, strip_punct=False)
                s2_clean, c2, end2 = _extract_punct_events(s2_base, lang, strip_punct=False)
                if lang == "th":
                    s1_clean = s1_clean.rstrip(".")
                    s2_clean = s2_clean.rstrip(".")

                if sub_r < 0.35 and abbr_real:
                    # A1: Authentic real sentence with internal abbr/decimal from CV17/FLEURS
                    s1 = rng.choice(abbr_real)
                    if lang == "th":
                        s1 = s1.rstrip(".")
                    end1 = "QMARK" if is_question_sentence(s1, lang) else "PERIOD"
                    two_sent = rng.random() < 0.55
                elif sub_r < 0.65:
                    # A2: Mid-sentence inline abbreviation + tech/decimal/version/URL
                    inl = rng.choice(CC0_ABBR_INLINE[lang])
                    s1 = _insert_mid_sentence(s1_clean, inl, lang, rng)
                    if rng.random() < 0.60:
                        tech = rng.choice(CC0_TECH_TOKENS)
                        s1 = _insert_mid_sentence(s1, tech, lang, rng)
                    two_sent = rng.random() < 0.50
                elif sub_r < 0.85:
                    # A3: Sentence-initial title + optional mid-sentence inline abbr
                    title = rng.choice(CC0_ABBR_TITLES[lang])
                    s1 = f"{title} {s1_clean}".strip()
                    if rng.random() < 0.55:
                        inl = rng.choice(CC0_ABBR_INLINE[lang])
                        s1 = _insert_mid_sentence(s1, inl, lang, rng)
                    two_sent = rng.random() < 0.65
                else:
                    # A4: Sentence-final abbreviation/time/version followed by a real 2nd sentence
                    end_abbr = rng.choice(CC0_ABBR_ENDINGS[lang])
                    stem = _strip_terminal_punct(s1_clean)
                    s1 = f"{stem} {end_abbr}".strip()
                    end1 = "PERIOD"
                    two_sent = True

                s1_no_splits = find_non_terminal_dot_offsets(s1)
                c1_final = [m.start() for m in re.finditer(r"[,，、،]", s1) if m.start() > 0]
                if two_sent:
                    buf = f"{s1}{sep}{s2_clean}"
                    s2_offset = len(s1) + len(sep)
                    s2_no_splits = [s2_offset + o for o in find_non_terminal_dot_offsets(s2_clean)]
                    commas = c1_final + [s2_offset + c for c in c2]
                    g_segs = [s1, s2_clean]
                    p_ends = [len(s1)] if end1 == "PERIOD" else []
                    q_ends = [len(s1)] if end1 == "QMARK" else []
                    if end2 == "QMARK":
                        q_ends.append(len(buf))
                    else:
                        p_ends.append(len(buf))
                    no_splits = s1_no_splits + s2_no_splits
                else:
                    buf = s1
                    commas = c1_final
                    g_segs = [s1]
                    p_ends = [len(buf)] if end1 == "PERIOD" else []
                    q_ends = [len(buf)] if end1 == "QMARK" else []
                    no_splits = s1_no_splits

                examples.append(
                    LabeledExample(
                        lang=lang,
                        input_text=buf,
                        gold_segments=g_segs,
                        gold_remainder="",
                        force=True,
                        comma_char_ends=commas,
                        period_char_ends=p_ends,
                        qmark_char_ends=q_ends,
                        no_split_char_ends=no_splits,
                        tail_hold=0,
                    )
                )
                continue

            # -----------------------------------------------------------------
            # Mode Q (22%): Dedicated Multilingual QMARK + Direct-vs-Indirect
            # -----------------------------------------------------------------
            if mode_r < 0.40:
                sub_q = rng.random()
                strip_p = rng.random() < 0.85

                if sub_q < 0.42:
                    # Q1: Single direct question (mostly unpunctuated ASR + case aug)
                    raw_q = pick_question()
                    q_txt, c_offs, end_t = _extract_punct_events(
                        raw_q, lang, strip_punct=strip_p, rng=rng, apply_case_aug=True, is_first_sent=True
                    )
                    if not q_txt:
                        continue
                    # For non-Thai direct questions from Q bank, guarantee QMARK label
                    if lang != "th":
                        end_t = "QMARK"
                    else:
                        end_t = "PERIOD"
                    examples.append(
                        LabeledExample(
                            lang=lang,
                            input_text=q_txt,
                            gold_segments=[q_txt],
                            gold_remainder="",
                            force=True,
                            comma_char_ends=c_offs,
                            period_char_ends=[len(q_txt)] if end_t == "PERIOD" else [],
                            qmark_char_ends=[len(q_txt)] if end_t == "QMARK" else [],
                            no_split_char_ends=find_non_terminal_dot_offsets(q_txt),
                            tail_hold=0,
                        )
                    )
                    continue

                if sub_q < 0.75:
                    # Q2: Multi-sentence dialogue (Q+S, S+Q, Q+S+S, or Q+Q)
                    pat = rng.choice(["QS", "SQ", "QSS", "QQ"])
                    comp_segs: list[str] = []
                    commas = []
                    p_ends = []
                    q_ends = []
                    no_splits = []
                    parts: list[str] = []
                    offset = 0
                    for pi, ch_kind in enumerate(pat):
                        raw_s = pick_question() if ch_kind == "Q" else rng.choice(stmts)
                        seg_txt, c_offs, end_t = _extract_punct_events(
                            raw_s,
                            lang,
                            strip_punct=strip_p,
                            rng=rng,
                            apply_case_aug=True,
                            is_first_sent=(pi == 0),
                        )
                        if not seg_txt:
                            continue
                        if ch_kind == "Q" and lang != "th":
                            end_t = "QMARK"
                        elif lang == "th":
                            end_t = "PERIOD"
                        if parts:
                            offset += len(sep)
                        for co in c_offs:
                            commas.append(offset + co)
                        for ns in find_non_terminal_dot_offsets(seg_txt):
                            no_splits.append(offset + ns)
                        seg_end = offset + len(seg_txt)
                        if end_t == "QMARK":
                            q_ends.append(seg_end)
                        else:
                            p_ends.append(seg_end)
                        parts.append(seg_txt)
                        comp_segs.append(seg_txt)
                        offset = seg_end
                    if not comp_segs:
                        continue
                    buf = sep.join(parts)
                    examples.append(
                        LabeledExample(
                            lang=lang,
                            input_text=buf,
                            gold_segments=comp_segs,
                            gold_remainder="",
                            force=True,
                            comma_char_ends=commas,
                            period_char_ends=p_ends,
                            qmark_char_ends=q_ends,
                            no_split_char_ends=no_splits,
                            tail_hold=0,
                        )
                    )
                    continue

                # Q3: Indirect-question declarative hard negative (MUST end in PERIOD, NOT QMARK!)
                raw_ind = rng.choice(ind_tpl) if ind_tpl else rng.choice(stmts)
                ind_txt, c_offs, _ = _extract_punct_events(
                    raw_ind, lang, strip_punct=strip_p, rng=rng, apply_case_aug=True, is_first_sent=True
                )
                if not ind_txt:
                    continue
                if rng.random() < 0.30:
                    # Pair indirect statement with a normal follow-up statement
                    s2_txt, c2_offs, end2 = _extract_punct_events(
                        rng.choice(stmts), lang, strip_punct=strip_p, rng=rng, apply_case_aug=True, is_first_sent=False
                    )
                    if s2_txt:
                        buf = f"{ind_txt}{sep}{s2_txt}"
                        off2 = len(ind_txt) + len(sep)
                        p_ends = [len(ind_txt)]
                        q_ends = []
                        if end2 == "QMARK" and lang != "th":
                            q_ends.append(len(buf))
                        else:
                            p_ends.append(len(buf))
                        examples.append(
                            LabeledExample(
                                lang=lang,
                                input_text=buf,
                                gold_segments=[ind_txt, s2_txt],
                                gold_remainder="",
                                force=True,
                                comma_char_ends=c_offs + [off2 + c for c in c2_offs],
                                period_char_ends=p_ends,
                                qmark_char_ends=q_ends,
                                no_split_char_ends=[],
                                tail_hold=0,
                            )
                        )
                        continue
                examples.append(
                    LabeledExample(
                        lang=lang,
                        input_text=ind_txt,
                        gold_segments=[ind_txt],
                        gold_remainder="",
                        force=True,
                        comma_char_ends=c_offs,
                        period_char_ends=[len(ind_txt)],
                        qmark_char_ends=[],
                        no_split_char_ends=[],
                        tail_hold=0,
                    )
                )
                continue

            # -----------------------------------------------------------------
            # Mode B (20%): [1-2 complete sentences] + [incomplete tail] (tail_hold=1)
            # -----------------------------------------------------------------
            strip_p = rng.random() < 0.75
            if mode_r < 0.60:
                n_comp = 1 if rng.random() < 0.70 else 2
                comp_segs = []
                commas = []
                p_ends = []
                q_ends = []
                no_splits = []
                parts = []
                offset = 0
                for ci in range(n_comp):
                    use_q = (lang != "th") and (rng.random() < 0.20)
                    raw_s = pick_question() if use_q else rng.choice(stmts)
                    seg_txt, c_offs, end_t = _extract_punct_events(
                        raw_s,
                        lang,
                        strip_punct=strip_p,
                        rng=rng,
                        apply_case_aug=True,
                        is_first_sent=(ci == 0),
                    )
                    if not seg_txt:
                        continue
                    if use_q:
                        end_t = "QMARK"
                    if parts:
                        offset += len(sep)
                    for co in c_offs:
                        commas.append(offset + co)
                    for ns in find_non_terminal_dot_offsets(seg_txt):
                        no_splits.append(offset + ns)
                    seg_end = offset + len(seg_txt)
                    if end_t == "QMARK" and lang != "th":
                        q_ends.append(seg_end)
                    else:
                        p_ends.append(seg_end)
                    parts.append(seg_txt)
                    comp_segs.append(seg_txt)
                    offset = seg_end

                if include_cc0_templates and rng.random() < 0.38:
                    tail = rng.choice(SYNTH_INCOMPLETE_TAILS_V2[lang])
                    if strip_p:
                        tail = PE.strip_punctuation_asr(tail, lang)
                else:
                    tail = _truncate_incomplete(
                        rng.choice(stmts), lang, rng, strip_punct=strip_p, apply_case_aug=True
                    )
                if not tail:
                    continue
                if parts:
                    tail_offset = len(sep.join(parts)) + len(sep)
                    buf = sep.join(parts) + sep + tail
                else:
                    tail_offset = 0
                    buf = tail
                if not strip_p:
                    for m_c in re.finditer(r"[,，、،]", tail):
                        if m_c.start() > 0:
                            commas.append(tail_offset + m_c.start())
                for ns in find_non_terminal_dot_offsets(tail):
                    no_splits.append(tail_offset + ns)
                examples.append(
                    LabeledExample(
                        lang=lang,
                        input_text=buf,
                        gold_segments=comp_segs,
                        gold_remainder=tail,
                        force=False,
                        comma_char_ends=commas,
                        period_char_ends=p_ends,
                        qmark_char_ends=q_ends,
                        no_split_char_ends=no_splits,
                        tail_hold=1,
                    )
                )
                continue

            # -----------------------------------------------------------------
            # Mode C (10%): All-incomplete fragment (segments=[], tail_hold=1)
            # -----------------------------------------------------------------
            if mode_r < 0.70:
                if include_cc0_templates and rng.random() < 0.35:
                    tail = rng.choice(SYNTH_INCOMPLETE_TAILS_V2[lang])
                    if strip_p:
                        tail = PE.strip_punctuation_asr(tail, lang)
                else:
                    tail = _truncate_incomplete(
                        rng.choice(stmts), lang, rng, strip_punct=strip_p, apply_case_aug=True
                    )
                if not tail:
                    continue
                tail_commas = (
                    [m_c.start() for m_c in re.finditer(r"[,，、،]", tail) if m_c.start() > 0]
                    if not strip_p
                    else []
                )
                examples.append(
                    LabeledExample(
                        lang=lang,
                        input_text=tail,
                        gold_segments=[],
                        gold_remainder=tail,
                        force=False,
                        comma_char_ends=tail_commas,
                        period_char_ends=[],
                        qmark_char_ends=[],
                        no_split_char_ends=find_non_terminal_dot_offsets(tail),
                        tail_hold=1,
                    )
                )
                continue

            # -----------------------------------------------------------------
            # Mode D (30%): 1-3 complete sentences concatenated (multi-sent ASR)
            # -----------------------------------------------------------------
            k_sents = rng.choices([1, 2, 3], weights=[0.20, 0.50, 0.30], k=1)[0]
            comp_segs = []
            commas = []
            p_ends = []
            q_ends = []
            no_splits = []
            parts = []
            offset = 0
            for si in range(k_sents):
                use_q = (lang != "th") and (rng.random() < 0.15)
                raw_s = pick_question() if use_q else rng.choice(stmts)
                seg_txt, c_offs, end_t = _extract_punct_events(
                    raw_s,
                    lang,
                    strip_punct=strip_p,
                    rng=rng,
                    apply_case_aug=True,
                    is_first_sent=(si == 0),
                )
                if not seg_txt:
                    continue
                if use_q:
                    end_t = "QMARK"
                if parts:
                    offset += len(sep)
                for co in c_offs:
                    commas.append(offset + co)
                if not strip_p:
                    for ns in find_non_terminal_dot_offsets(seg_txt):
                        no_splits.append(offset + ns)
                seg_end = offset + len(seg_txt)
                if end_t == "QMARK" and lang != "th":
                    q_ends.append(seg_end)
                else:
                    p_ends.append(seg_end)
                parts.append(seg_txt)
                comp_segs.append(seg_txt)
                offset = seg_end
            if not comp_segs:
                continue
            buf = sep.join(parts)
            examples.append(
                LabeledExample(
                    lang=lang,
                    input_text=buf,
                    gold_segments=comp_segs,
                    gold_remainder="",
                    force=True,
                    comma_char_ends=commas,
                    period_char_ends=p_ends,
                    qmark_char_ends=q_ends,
                    no_split_char_ends=no_splits,
                    tail_hold=0,
                )
            )

    rng.shuffle(examples)
    return examples


def build_fleurs_test_examples(
    test_texts_by_lang: dict[str, list[str]],
    rng: random.Random,
    target_per_lang: int = 400,
) -> list[LabeledExample]:
    """Build pure zero-leak FLEURS test streaming examples (identical protocol to BEL-463 v1,
    zero synthetic traps or templates, for apples-to-apples comparison)."""
    examples: list[LabeledExample] = []
    for lang in PE.TARGET_LANGS:
        pool = [s.strip() for s in test_texts_by_lang.get(lang, []) if len(s.strip()) >= 6]
        if not pool:
            continue
        sep = "" if lang in ("zh", "yue", "ja") else " "
        for _ in range(target_per_lang):
            mode_r = rng.random()
            strip_p = rng.random() < 0.78

            # 22% complete + incomplete tail
            if mode_r < 0.22:
                n_comp = 1 if rng.random() < 0.7 else 2
                comp_segs, commas, p_ends, q_ends, parts = [], [], [], [], []
                offset = 0
                for _ in range(n_comp):
                    seg_txt, c_offs, end_t = _extract_punct_events(rng.choice(pool), lang, strip_punct=strip_p)
                    if not seg_txt:
                        continue
                    if parts:
                        offset += len(sep)
                    for co in c_offs:
                        commas.append(offset + co)
                    seg_end = offset + len(seg_txt)
                    if end_t == "QMARK" and lang != "th":
                        q_ends.append(seg_end)
                    else:
                        p_ends.append(seg_end)
                    parts.append(seg_txt)
                    comp_segs.append(seg_txt)
                    offset = seg_end
                tail = _truncate_incomplete(rng.choice(pool), lang, rng, strip_punct=True)
                if not tail:
                    continue
                buf = (sep.join(parts) + sep + tail).strip() if parts else tail
                examples.append(
                    LabeledExample(
                        lang=lang,
                        input_text=buf,
                        gold_segments=comp_segs,
                        gold_remainder=tail,
                        force=False,
                        comma_char_ends=commas,
                        period_char_ends=p_ends,
                        qmark_char_ends=q_ends,
                        no_split_char_ends=[],
                        tail_hold=1,
                    )
                )
                continue

            # 13% all-incomplete fragment
            if mode_r < 0.35:
                tail = _truncate_incomplete(rng.choice(pool), lang, rng, strip_punct=True)
                if not tail:
                    continue
                tail_commas = (
                    [m_c.start() for m_c in re.finditer(r"[,，、،]", tail) if m_c.start() > 0]
                    if not strip_p
                    else []
                )
                examples.append(
                    LabeledExample(
                        lang=lang,
                        input_text=tail,
                        gold_segments=[],
                        gold_remainder=tail,
                        force=False,
                        comma_char_ends=tail_commas,
                        period_char_ends=[],
                        qmark_char_ends=[],
                        no_split_char_ends=find_non_terminal_dot_offsets(tail),
                        tail_hold=1,
                    )
                )
                continue

            # 65% 1-3 complete sentences
            k_sents = rng.choices([1, 2, 3], weights=[0.25, 0.50, 0.25], k=1)[0]
            comp_segs, commas, p_ends, q_ends, parts = [], [], [], [], []
            offset = 0
            for _ in range(k_sents):
                seg_txt, c_offs, end_t = _extract_punct_events(rng.choice(pool), lang, strip_punct=strip_p)
                if not seg_txt:
                    continue
                if parts:
                    offset += len(sep)
                for co in c_offs:
                    commas.append(offset + co)
                seg_end = offset + len(seg_txt)
                if end_t == "QMARK" and lang != "th":
                    q_ends.append(seg_end)
                else:
                    p_ends.append(seg_end)
                parts.append(seg_txt)
                comp_segs.append(seg_txt)
                offset = seg_end
            if not comp_segs:
                continue
            buf = sep.join(parts)
            examples.append(
                LabeledExample(
                    lang=lang,
                    input_text=buf,
                    gold_segments=comp_segs,
                    gold_remainder="",
                    force=True,
                    comma_char_ends=commas,
                    period_char_ends=p_ends,
                    qmark_char_ends=q_ends,
                    no_split_char_ends=[],
                    tail_hold=0,
                )
            )
    rng.shuffle(examples)
    return examples


def build_fleurs_test_questions_suite(
    test_texts_by_lang: dict[str, list[str]],
) -> list[dict[str, Any]]:
    """Extract EVERY real `?`/`？`/`؟` sentence from FLEURS test (stripped of `?`) as an
    additional held-out QMARK recall diagnostic across all non-Thai languages."""
    items: list[dict[str, Any]] = []
    for lang in PE.TARGET_LANGS:
        if lang == "th":
            continue
        for idx, raw in enumerate(test_texts_by_lang.get(lang, [])):
            if not is_question_sentence(raw, lang):
                continue
            stripped, _, _ = _extract_punct_events(raw, lang, strip_punct=True)
            if not stripped:
                continue
            items.append({
                "id": f"fleurs-test-q-{lang}-{idx}",
                "lang": lang,
                "trap_type": "question_asr_nopunct",
                "force": True,
                "has_input_punct": False,
                "input_text": stripped,
                "gold_segments": [stripped],
                "gold_punctuated_segments": [raw.strip()],
                "gold_remainder": "",
                "gold_end_punct": "QMARK",
                "forbidden_split_spans": [],
            })
    return items


def align_example_to_tokens(
    ex: LabeledExample,
    spans: list[tuple[int, int]],
) -> list[int]:
    """Project character-end event offsets onto subword token labels (`-100` for specials)."""
    labels: list[int] = []
    valid_indices: list[int] = []
    comma_set = set(ex.comma_char_ends)
    period_set = set(ex.period_char_ends)
    qmark_set = set(ex.qmark_char_ends)
    abbr_set = set(ex.no_split_char_ends)

    for idx, (st, ed) in enumerate(spans):
        if st < 0 or ed <= st:
            labels.append(-100)
            continue
        valid_indices.append(idx)
        hit = PE.LABEL2ID["O"]
        # Priority: QMARK/PERIOD sentence boundary > NO_SPLIT_ABBR > COMMA > O
        # (protects sentence-final `p.m.` boundary while locking internal dots as NO_SPLIT_ABBR)
        for pos in range(st + 1, ed + 1):
            if pos in qmark_set:
                hit = PE.LABEL2ID["QMARK"]
                break
            if pos in period_set:
                hit = PE.LABEL2ID["PERIOD"]
                break
            if pos in abbr_set:
                hit = PE.LABEL2ID["NO_SPLIT_ABBR"]
            elif pos in comma_set and hit == PE.LABEL2ID["O"]:
                hit = PE.LABEL2ID["COMMA"]
        labels.append(hit)

    if ex.tail_hold == 1 and valid_indices:
        labels[valid_indices[-1]] = PE.LABEL2ID["HOLD_INCOMPLETE"]
    return labels


class PunctSegDataset(Dataset):
    def __init__(
        self,
        examples: list[LabeledExample],
        student_tok: PrunedSPTokenizer,
        max_len: int = 192,
    ) -> None:
        self.examples = examples
        self.tok = student_tok
        self.max_len = max_len

    def __len__(self) -> int:
        return len(self.examples)

    def __getitem__(self, idx: int) -> dict[str, Any]:
        ex = self.examples[idx]
        enc = self.tok.encode(ex.input_text, max_len=self.max_len)
        tok_labels = align_example_to_tokens(ex, enc["spans"])
        return {
            "text": ex.input_text,
            "lang": ex.lang,
            "input_ids": enc["input_ids"],
            "attention_mask": enc["attention_mask"],
            "spans": enc["spans"],
            "labels": tok_labels,
            "tail_hold": float(ex.tail_hold),
        }


def collate_punct_batch(batch: list[dict[str, Any]], pad_id: int = 1) -> dict[str, Any]:
    max_l = max(len(b["input_ids"]) for b in batch)
    bsz = len(batch)
    ids = torch.full((bsz, max_l), pad_id, dtype=torch.long)
    mask = torch.zeros((bsz, max_l), dtype=torch.long)
    labels = torch.full((bsz, max_l), -100, dtype=torch.long)
    holds = torch.zeros((bsz, 1), dtype=torch.float32)

    for i, b in enumerate(batch):
        l = len(b["input_ids"])
        ids[i, :l] = torch.tensor(b["input_ids"], dtype=torch.long)
        mask[i, :l] = torch.tensor(b["attention_mask"], dtype=torch.long)
        labels[i, :l] = torch.tensor(b["labels"], dtype=torch.long)
        holds[i, 0] = b["tail_hold"]

    return {
        "input_ids": ids,
        "attention_mask": mask,
        "labels": labels,
        "tail_hold": holds,
        "texts": [b["text"] for b in batch],
        "langs": [b["lang"] for b in batch],
        "spans": [b["spans"] for b in batch],
    }


# ---------------------------------------------------------------------------
# 5. HF Teacher / Student Model & Lossless CPU Transfer to Export Backbone
# ---------------------------------------------------------------------------
class HFPunctModel(nn.Module):
    """Wraps HuggingFace XLM-R / MiniLM encoder with dual 6-class token + tail_hold heads."""

    def __init__(self, encoder: nn.Module, hidden_size: int, num_labels: int = 6) -> None:
        super().__init__()
        self.encoder = encoder
        self.hidden_size = hidden_size
        self.token_head = nn.Linear(hidden_size, num_labels)
        self.hold_proj = nn.Linear(hidden_size * 2, 192)
        self.hold_out = nn.Linear(192, 1)

    def forward(
        self,
        input_ids: torch.Tensor,
        attention_mask: torch.Tensor,
    ) -> tuple[torch.Tensor, torch.Tensor]:
        out = self.encoder(input_ids=input_ids, attention_mask=attention_mask)
        x = out.last_hidden_state
        token_logits = self.token_head(x)
        cls_vec = x[:, 0, :]
        last_idx = torch.clamp(attention_mask.sum(dim=1) - 1, min=0)
        gather_idx = last_idx.view(-1, 1, 1).expand(-1, 1, self.hidden_size)
        last_vec = torch.gather(x, dim=1, index=gather_idx).squeeze(1)
        hold_feat = F.gelu(self.hold_proj(torch.cat([cls_vec, last_vec], dim=-1)))
        tail_hold_logit = self.hold_out(hold_feat)
        return token_logits, tail_hold_logit


def copy_hf_student_to_backbone(
    hf_student: HFPunctModel,
    vocab_size: int,
    num_layers: int,
) -> OQU.MiniLMPunctBackbone:
    """Lossless 1:1 CPU FP32 parameter copy from HF XLMRoberta/MiniLM student into `MiniLMPunctBackbone`.

    Explicitly moves `hf_student` to `.cpu().float()` before copying weights (v1 stability fix)
    so ONNX export runs cleanly on CPU in FP32 with zero device/dtype mismatches.
    """
    hf_student.cpu().float().eval()
    enc = hf_student.encoder
    cfg = enc.config
    bb = OQU.MiniLMPunctBackbone(
        vocab_size=vocab_size,
        hidden_size=cfg.hidden_size,
        num_layers=num_layers,
        num_heads=cfg.num_attention_heads,
        intermediate_size=cfg.intermediate_size,
        max_position_embeddings=cfg.max_position_embeddings,
        num_labels=len(PE.LABELS),
    ).cpu().float().eval()

    with torch.no_grad():
        bb.word_embeddings.weight.copy_(enc.embeddings.word_embeddings.weight)
        bb.position_embeddings.weight.copy_(enc.embeddings.position_embeddings.weight)
        if hasattr(enc.embeddings, "token_type_embeddings"):
            bb.position_embeddings.weight.add_(enc.embeddings.token_type_embeddings.weight[0:1])
        bb.emb_ln.weight.copy_(enc.embeddings.LayerNorm.weight)
        bb.emb_ln.bias.copy_(enc.embeddings.LayerNorm.bias)
        bb.emb_ln.eps = float(cfg.layer_norm_eps)

        for i in range(num_layers):
            src = enc.encoder.layer[i]
            dst = bb.layers[i]
            dst.q_proj.weight.copy_(src.attention.self.query.weight)
            dst.q_proj.bias.copy_(src.attention.self.query.bias)
            dst.k_proj.weight.copy_(src.attention.self.key.weight)
            dst.k_proj.bias.copy_(src.attention.self.key.bias)
            dst.v_proj.weight.copy_(src.attention.self.value.weight)
            dst.v_proj.bias.copy_(src.attention.self.value.bias)
            dst.o_proj.weight.copy_(src.attention.output.dense.weight)
            dst.o_proj.bias.copy_(src.attention.output.dense.bias)
            dst.attn_ln.weight.copy_(src.attention.output.LayerNorm.weight)
            dst.attn_ln.bias.copy_(src.attention.output.LayerNorm.bias)
            dst.attn_ln.eps = float(cfg.layer_norm_eps)

            dst.ffn_up.weight.copy_(src.intermediate.dense.weight)
            dst.ffn_up.bias.copy_(src.intermediate.dense.bias)
            dst.ffn_down.weight.copy_(src.output.dense.weight)
            dst.ffn_down.bias.copy_(src.output.dense.bias)
            dst.ffn_ln.weight.copy_(src.output.LayerNorm.weight)
            dst.ffn_ln.bias.copy_(src.output.LayerNorm.bias)
            dst.ffn_ln.eps = float(cfg.layer_norm_eps)

        bb.token_head.weight.copy_(hf_student.token_head.weight)
        bb.token_head.bias.copy_(hf_student.token_head.bias)
        bb.hold_proj.weight.copy_(hf_student.hold_proj.weight)
        bb.hold_proj.bias.copy_(hf_student.hold_proj.bias)
        bb.hold_out.weight.copy_(hf_student.hold_out.weight)
        bb.hold_out.bias.copy_(hf_student.hold_out.bias)

    with torch.no_grad():
        test_ids = torch.randint(4, min(vocab_size, 500), (2, 24), dtype=torch.long)
        test_ids[:, 0] = 0
        test_ids[:, -1] = 2
        test_mask = torch.ones_like(test_ids)
        hf_t, hf_h = hf_student(test_ids, test_mask)
        bb_t, bb_h = bb(test_ids, test_mask)
        diff_t = float((hf_t - bb_t).abs().max().item())
        diff_h = float((hf_h - bb_h).abs().max().item())
        assert diff_t < 1e-3 and diff_h < 1e-3, f"HF->Backbone transfer mismatch: tok={diff_t}, hold={diff_h}"
    return bb


# ---------------------------------------------------------------------------
# 6. Class Weights, Calibration, ONNX Evaluation & SHA256SUMS
# ---------------------------------------------------------------------------
def build_class_weights_v2(
    device: torch.device,
    qmark_weight: float = 10.0,
    abbr_weight: float = 8.0,
) -> torch.Tensor:
    """Targeted v2 token class weights:
      [O=1.0, COMMA=2.5, PERIOD=4.0, QMARK=10.0 (2.5x PERIOD), HOLD=4.5, NO_SPLIT_ABBR=8.0 (2.0x PERIOD)].
    """
    return torch.tensor(
        [1.0, 2.5, 4.0, float(qmark_weight), 4.5, float(abbr_weight)],
        dtype=torch.float32,
        device=device,
    )


def build_kd_token_weights_v2(device: torch.device) -> torch.Tensor:
    """Per-token KL weights focusing student KD capacity on boundary/QMARK/ABBR tokens."""
    return torch.tensor([1.0, 2.0, 2.5, 4.0, 2.5, 3.5], dtype=torch.float32, device=device)


def calibrate_tau_hold(
    model: nn.Module,
    dev_loader: DataLoader,
    device: torch.device,
) -> dict[str, Any]:
    """Sweep tau_hold in [0.20, 0.85] on dev to maximize incomplete-tail hold F1
    subject to complete-sentence false-hold rate <= 0.04."""
    model.eval()
    probs: list[float] = []
    golds: list[int] = []
    with torch.no_grad():
        for batch in dev_loader:
            ids = batch["input_ids"].to(device)
            mask = batch["attention_mask"].to(device)
            _, hold_logits = model(ids, mask)
            p = torch.sigmoid(hold_logits.float()).squeeze(-1).cpu().tolist()
            g = batch["tail_hold"].squeeze(-1).long().cpu().tolist()
            if isinstance(p, float):
                p, g = [p], [g]
            probs.extend(p)
            golds.extend(g)

    best_score = -1.0
    best_stats: dict[str, Any] = {}
    for step in range(20, 86, 2):
        tau = step / 100.0
        tp = sum(1 for p, g in zip(probs, golds) if p >= tau and g == 1)
        fp = sum(1 for p, g in zip(probs, golds) if p >= tau and g == 0)
        fn = sum(1 for p, g in zip(probs, golds) if p < tau and g == 1)
        tn = sum(1 for p, g in zip(probs, golds) if p < tau and g == 0)
        fpr = fp / max(1, fp + tn)
        prec = tp / max(1, tp + fp)
        rec = tp / max(1, tp + fn)
        f1 = (2 * prec * rec / (prec + rec)) if (prec + rec) > 0 else 0.0
        score = f1 if fpr <= 0.04 else (f1 - 0.5 * (fpr - 0.04))
        if score > best_score:
            best_score = score
            best_stats = {
                "tau_hold": tau,
                "dev_hold_f1": round(f1, 4),
                "dev_hold_precision": round(prec, 4),
                "dev_hold_recall": round(rec, 4),
                "dev_false_hold_rate": round(fpr, 4),
            }
    return best_stats or {"tau_hold": 0.50}


def evaluate_onnx_model(
    onnx_path: pathlib.Path,
    tok: PrunedSPTokenizer,
    tau_hold: float,
    m2_items_clean: list[dict[str, Any]],
    m2_items_nopunct: list[dict[str, Any]],
    stress_items: list[dict[str, Any]],
    fleurs_test_examples: list[LabeledExample],
    fleurs_test_q_items: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """Run identical zero-rewrite contract evaluation on an ONNX artifact via ONNX Runtime CPU."""
    import onnxruntime as ort

    opts = ort.SessionOptions()
    opts.intra_op_num_threads = 2
    opts.inter_op_num_threads = 1
    opts.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
    sess = ort.InferenceSession(str(onnx_path), sess_options=opts, providers=["CPUExecutionProvider"])

    def predict_text(text: str, lang: str, force: bool) -> dict[str, Any]:
        enc = tok.encode(text, max_len=256)
        ids = np.asarray([enc["input_ids"]], dtype=np.int64)
        mask = np.asarray([enc["attention_mask"]], dtype=np.int64)
        tok_logits, hold_logit = sess.run(
            ["token_logits", "tail_hold_logit"], {"input_ids": ids, "attention_mask": mask}
        )
        preds = np.argmax(tok_logits[0], axis=-1).tolist()
        p_hold = float(1.0 / (1.0 + math.exp(-float(hold_logit[0][0]))))
        decoded = PE.decode_punct_seg(
            buf=text,
            spans=enc["spans"],
            token_preds=preds,
            tail_hold_prob=p_hold,
            lang=lang,
            force=force,
            tau_hold=tau_hold,
            insert_punct=True,
        )
        decoded["token_preds"] = preds
        decoded["spans"] = enc["spans"]
        return decoded

    def score_contract_suite(items: list[dict[str, Any]], include_failures: bool = False) -> dict[str, Any]:
        rows: list[dict[str, Any]] = []
        failed_items: list[dict[str, Any]] = []
        for it in items:
            dec = predict_text(it["input_text"], it["lang"], bool(it["force"]))
            p_segs = [s["source"] for s in dec["segments"]]
            p_punct = [s["punctuated"] for s in dec["segments"]]
            ev = PE.evaluate_item(it, p_segs, dec["remainder"], pred_punct_segs=p_punct)
            rows.append(ev)
            if include_failures and not ev["full_pass"]:
                failed_items.append({
                    "id": it["id"],
                    "lang": it["lang"],
                    "trap_type": it.get("trap_type", ""),
                    "contract_pass": ev["contract_pass"],
                    "punct_end_ok": ev["punct_end_ok"],
                    "abbr_num_false_split": ev["abbr_num_false_split"],
                    "broken_spans": ev["broken_spans"],
                    "pred_punct_segs": p_punct,
                    "pred_rem": dec["remainder"],
                    "tail_hold_prob": round(dec["tail_hold_prob"], 4),
                })
        by_lang = {
            lc: PE.aggregate_metrics([r for r in rows if r["lang"] == lc])
            for lc in sorted({r["lang"] for r in rows})
        }
        by_trap = {
            tr: PE.aggregate_metrics([r for r in rows if r["trap_type"] == tr])
            for tr in sorted({r["trap_type"] for r in rows})
        }
        out: dict[str, Any] = {
            "overall": PE.aggregate_metrics(rows),
            "by_lang": by_lang,
            "by_trap": by_trap,
        }
        if include_failures:
            out["failed_items"] = failed_items
        return out

    # FLEURS test (13 languages): token 6-class F1 + streaming boundary metrics
    y_true_all: list[int] = []
    y_pred_all: list[int] = []
    y_true_lang: dict[str, list[int]] = defaultdict(list)
    y_pred_lang: dict[str, list[int]] = defaultdict(list)
    fleurs_rows: list[dict[str, Any]] = []

    for idx, ex in enumerate(fleurs_test_examples):
        dec = predict_text(ex.input_text, ex.lang, ex.force)
        gold_tok = align_example_to_tokens(ex, dec["spans"])
        for gt, pr in zip(gold_tok, dec["token_preds"]):
            if gt != -100:
                y_true_all.append(gt)
                y_pred_all.append(int(pr))
                y_true_lang[ex.lang].append(gt)
                y_pred_lang[ex.lang].append(int(pr))
        item_view = {
            "id": f"fleurs-test-{ex.lang}-{idx}",
            "lang": ex.lang,
            "trap_type": "fleurs_test",
            "force": ex.force,
            "has_input_punct": False,
            "input_text": ex.input_text,
            "gold_segments": ex.gold_segments,
            "gold_remainder": ex.gold_remainder,
            "gold_end_punct": "HOLD_INCOMPLETE" if ex.tail_hold else "PERIOD",
            "forbidden_split_spans": [],
        }
        fleurs_rows.append(
            PE.evaluate_item(
                item_view,
                [s["source"] for s in dec["segments"]],
                dec["remainder"],
                pred_punct_segs=[s["punctuated"] for s in dec["segments"]],
            )
        )

    fleurs_tok_by_lang = {
        lc: PE.compute_token_f1_report(y_true_lang[lc], y_pred_lang[lc])
        for lc in sorted(y_true_lang.keys())
    }
    res: dict[str, Any] = {
        "onnx_path": str(onnx_path),
        "onnx_mb": round(onnx_path.stat().st_size / (1024 * 1024), 3),
        "m2_pseg_clean": score_contract_suite(m2_items_clean, include_failures=True),
        "m2_pseg_nopunct": score_contract_suite(m2_items_nopunct, include_failures=True),
        "stress_12lang": score_contract_suite(stress_items, include_failures=True),
        "fleurs_test_13lang": {
            "token_f1_overall": PE.compute_token_f1_report(y_true_all, y_pred_all),
            "token_f1_by_lang": fleurs_tok_by_lang,
            "contract_overall": PE.aggregate_metrics(fleurs_rows),
            "contract_by_lang": {
                lc: PE.aggregate_metrics([r for r in fleurs_rows if r["lang"] == lc])
                for lc in sorted({r["lang"] for r in fleurs_rows})
            },
        },
    }
    if fleurs_test_q_items:
        res["fleurs_test_questions_only"] = score_contract_suite(fleurs_test_q_items, include_failures=False)
    return res


def write_sha256sums(out_dir: pathlib.Path, filenames: list[str]) -> pathlib.Path:
    sums_path = out_dir / "SHA256SUMS"
    lines: list[str] = []
    for name in filenames:
        p = out_dir / name
        if p.is_file():
            digest = hashlib.sha256(p.read_bytes()).hexdigest()
            lines.append(f"{digest}  {name}")
    sums_path.write_text("\n".join(lines) + "\n", encoding="utf-8")
    return sums_path


# ---------------------------------------------------------------------------
# 7. Smoke Pipeline & Full Colab L4 Pipeline
# ---------------------------------------------------------------------------
def run_smoke_pipeline(args: argparse.Namespace) -> int:
    """Fast end-to-end verification (zero network, 42k synthetic run + ONNX FP32/INT8 export + eval)."""
    t0 = time.time()
    out_dir = args.out_dir
    out_dir.mkdir(parents=True, exist_ok=True)
    seed_all(args.seed)

    m2_spec = PE.load_m2_zero_leakage_spec(args.m2_path)
    stress_doc = json.loads(args.stress_path.read_text(encoding="utf-8"))
    stress_items = stress_doc["items"]
    stress_norms = {PE.norm_dup_text(it["input_text"]) for it in stress_items}
    excluded_norms = set(m2_spec["excluded_norm_texts"]) | stress_norms
    verify_templates_zero_leak(excluded_norms, stress_items)

    m2_clean = [PE.m2_pseg_gold_split(it, strip_punct=False) for it in m2_spec["pseg_items"]]
    m2_nopunct = [PE.m2_pseg_gold_split(it, strip_punct=True) for it in m2_spec["pseg_items"]]

    vocab_path = out_dir / "vocab.tsv"
    OQU.write_demo_vocab_tsv(vocab_path, vocab_size=args.vocab_size)
    tok = PrunedSPTokenizer.from_tsv(vocab_path)

    synth_stmts = {lang: list(CC0_INDIRECT_STATEMENTS[lang][:6]) for lang in PE.TARGET_LANGS}
    synth_qs = {lang: list(CC0_DIRECT_QUESTIONS[lang][:6]) for lang in PE.TARGET_LANGS}
    synth_abbrs = {lang: [] for lang in PE.TARGET_LANGS}

    rng = random.Random(args.seed)
    train_ex = build_streaming_examples_v2(synth_stmts, synth_qs, synth_abbrs, rng, target_per_lang=6)
    dev_ex = build_streaming_examples_v2(synth_stmts, synth_qs, synth_abbrs, rng, target_per_lang=3)
    test_ex = build_fleurs_test_examples(synth_stmts, rng, target_per_lang=2)

    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    teacher = OQU.MiniLMPunctBackbone(
        vocab_size=args.vocab_size, hidden_size=384, num_layers=2, num_heads=12, intermediate_size=768
    ).to(device)
    student = OQU.MiniLMPunctBackbone(
        vocab_size=args.vocab_size, hidden_size=384, num_layers=args.student_layers, num_heads=12, intermediate_size=1536
    ).to(device)

    train_loader = DataLoader(
        PunctSegDataset(train_ex, tok, max_len=96),
        batch_size=8,
        shuffle=True,
        collate_fn=lambda b: collate_punct_batch(b, pad_id=tok.pad_id),
    )
    dev_loader = DataLoader(
        PunctSegDataset(dev_ex, tok, max_len=96),
        batch_size=8,
        shuffle=False,
        collate_fn=lambda b: collate_punct_batch(b, pad_id=tok.pad_id),
    )

    cw = build_class_weights_v2(device, qmark_weight=args.qmark_weight, abbr_weight=args.abbr_weight)
    kd_w = build_kd_token_weights_v2(device)
    opt_t = torch.optim.AdamW(teacher.parameters(), lr=3e-4)
    opt_s = torch.optim.AdamW(student.parameters(), lr=3e-4)

    teacher.train()
    for step, batch in enumerate(train_loader):
        if step >= 2:
            break
        ids = batch["input_ids"].to(device)
        mask = batch["attention_mask"].to(device)
        lbl = batch["labels"].to(device)
        h_lbl = batch["tail_hold"].to(device)
        t_log, h_log = teacher(ids, mask)
        loss = F.cross_entropy(t_log.view(-1, len(PE.LABELS)), lbl.view(-1), weight=cw, ignore_index=-100)
        loss = loss + 0.6 * F.binary_cross_entropy_with_logits(h_log, h_lbl)
        if not torch.isfinite(loss):
            raise RuntimeError(f"Non-finite teacher smoke loss: {loss.item()}")
        opt_t.zero_grad()
        loss.backward()
        opt_t.step()

    teacher.eval()
    student.train()
    temp = args.kd_temp
    for step, batch in enumerate(train_loader):
        if step >= 2:
            break
        ids = batch["input_ids"].to(device)
        mask = batch["attention_mask"].to(device)
        lbl = batch["labels"].to(device)
        h_lbl = batch["tail_hold"].to(device)
        with torch.no_grad():
            tt_log, th_log = teacher(ids, mask)
        st_log, sh_log = student(ids, mask)
        ce = F.cross_entropy(st_log.view(-1, len(PE.LABELS)), lbl.view(-1), weight=cw, ignore_index=-100)
        valid = lbl != -100
        if valid.any():
            kl_per_tok = F.kl_div(
                F.log_softmax(st_log[valid] / temp, dim=-1),
                F.softmax(tt_log[valid] / temp, dim=-1),
                reduction="none",
            ).sum(dim=-1) * (temp * temp)
            tw = kd_w[lbl[valid]]
            kd = (kl_per_tok * tw).sum() / tw.sum().clamp_min(1.0)
        else:
            kd = torch.tensor(0.0, device=device)
        h_loss = 0.35 * F.binary_cross_entropy_with_logits(sh_log, h_lbl) + 0.35 * F.binary_cross_entropy_with_logits(
            sh_log, torch.sigmoid(th_log)
        )
        loss = 0.50 * ce + 0.50 * kd + h_loss
        if not torch.isfinite(loss):
            raise RuntimeError(f"Non-finite student smoke loss: {loss.item()}")
        opt_s.zero_grad()
        loss.backward()
        opt_s.step()

    cal = calibrate_tau_hold(student, dev_loader, device)
    student.cpu().float()

    fp32_path = out_dir / f"punct_12lang_{args.student_layers}l_v2_fp32.onnx"
    int8_path = out_dir / f"punct_12lang_{args.student_layers}l_v2_int8.onnx"
    exp_info = OQU.export_fp32_and_quantize_int8(student, fp32_path, int8_path, vocab_size=args.vocab_size)
    assert exp_info["int8_mb"] <= 30.0, f"INT8 size {exp_info['int8_mb']} MiB exceeds 30 MiB budget!"

    eval_fp32 = evaluate_onnx_model(fp32_path, tok, cal["tau_hold"], m2_clean, m2_nopunct, stress_items[:13], test_ex)
    eval_int8 = evaluate_onnx_model(int8_path, tok, cal["tau_hold"], m2_clean, m2_nopunct, stress_items[:13], test_ex)

    delta_f1 = round(
        eval_int8["fleurs_test_13lang"]["token_f1_overall"]["macro_f1"]
        - eval_fp32["fleurs_test_13lang"]["token_f1_overall"]["macro_f1"],
        4,
    )
    report = {
        "schema": "belliedmonkey.bel472-eval-report.v2",
        "mode": "smoke",
        "elapsed_sec": round(time.time() - t0, 2),
        "vocab_size": args.vocab_size,
        "export": exp_info,
        "calibration": cal,
        "delta_macro_f1_int8_vs_fp32": delta_f1,
        "eval_fp32": eval_fp32,
        "eval_int8": eval_int8,
    }
    (out_dir / "eval_report.json").write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    (out_dir / "model_meta.json").write_text(
        json.dumps(
            {
                "schema": "belliedmonkey.bel472-punct-v2-meta.v1",
                "mode": "smoke",
                "vocab_size": args.vocab_size,
                "student_layers": args.student_layers,
                "tau_hold": cal["tau_hold"],
                "int8_onnx_file": int8_path.name,
                "int8_mb": exp_info["int8_mb"],
                "delta_macro_f1_int8_vs_fp32": delta_f1,
            },
            indent=2,
        )
        + "\n",
        encoding="utf-8",
    )
    sums = write_sha256sums(out_dir, [int8_path.name, vocab_path.name, "model_meta.json", "eval_report.json"])
    print(f"SMOKE PASS in {report['elapsed_sec']}s: int8={exp_info['int8_mb']} MiB (<=30 MiB), delta_F1={delta_f1}, sums={sums}")
    return 0


def run_full_colab_pipeline(args: argparse.Namespace) -> int:
    """Full 3-stage BEL-472 v2 Colab L4 training, distillation, calibration, ONNX quantization & zero-leak eval."""
    from transformers import (
        AutoTokenizer,
        get_cosine_schedule_with_warmup,
    )

    t0 = time.time()
    out_dir = args.out_dir
    out_dir.mkdir(parents=True, exist_ok=True)
    seed_all(args.seed)

    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    use_bf16 = device.type == "cuda" and (torch.cuda.get_device_capability()[0] >= 8)
    amp_dtype = torch.bfloat16 if use_bf16 else torch.float16
    use_fp16_scaler = device.type == "cuda" and amp_dtype == torch.float16
    print(
        f"[BEL-472 v2] device={device} bf16={use_bf16} amp_dtype={amp_dtype} fp16_scaler={use_fp16_scaler} "
        f"student={args.student_model} L={args.student_layers} V={args.vocab_size} "
        f"qmark_w={args.qmark_weight} abbr_w={args.abbr_weight}"
    )

    # 1. Zero-leakage exclusion sets (M2 FLEURS IDs across ALL 13 langs + Stress texts)
    m2_spec = PE.load_m2_zero_leakage_spec(args.m2_path)
    stress_doc = json.loads(args.stress_path.read_text(encoding="utf-8"))
    stress_items = stress_doc["items"]
    stress_norms = {PE.norm_dup_text(it["input_text"]) for it in stress_items}

    excluded_ids = set(m2_spec["excluded_fleurs_ids"])
    excluded_norms = set(m2_spec["excluded_norm_texts"]) | stress_norms
    verify_templates_zero_leak(excluded_norms, stress_items)

    m2_clean = [PE.m2_pseg_gold_split(it, strip_punct=False) for it in m2_spec["pseg_items"]]
    m2_nopunct = [PE.m2_pseg_gold_split(it, strip_punct=True) for it in m2_spec["pseg_items"]]
    print(
        f"[zero-leak] excluding {len(excluded_ids)} M2 FLEURS IDs across all 13 langs "
        f"+ {len(excluded_norms)} norm texts."
    )

    # 2. Load & mine 13-language commercial-clean corpora (strictly train splits for training!)
    fleurs_train = load_fleurs_split_13lang("train", excluded_ids, excluded_norms)
    fleurs_dev = load_fleurs_split_13lang("dev", excluded_ids, excluded_norms)
    fleurs_test = load_fleurs_split_13lang("test", set(), set())
    cv17_mined = load_cv17_train_mined_13lang(
        excluded_norms,
        max_general_per_lang=args.cv17_max_per_lang,
        max_questions_per_lang=args.cv17_max_questions_per_lang,
        max_abbr_per_lang=args.cv17_max_abbr_per_lang,
        seed=args.seed,
    )
    tydi_qs = load_tydiqa_train_questions(excluded_norms, max_per_lang=args.tydi_max_per_lang)

    train_stmts_by_lang: dict[str, list[str]] = {}
    train_q_real_by_lang: dict[str, list[str]] = {}
    train_abbr_real_by_lang: dict[str, list[str]] = {}
    vocab_train_texts_by_lang: dict[str, list[str]] = {}
    dev_stmts_by_lang: dict[str, list[str]] = {}
    dev_q_real_by_lang: dict[str, list[str]] = {}
    dev_abbr_real_by_lang: dict[str, list[str]] = {}
    test_texts_by_lang: dict[str, list[str]] = {}
    stress_texts_by_lang: dict[str, list[str]] = defaultdict(list)
    for it in stress_items:
        stress_texts_by_lang[PE.norm_lang(it["lang"])].append(it["input_text"])

    # Deterministic disjoint split of CC0 templates (~85% train / ~15% dev) so dev QMARK F1 measures true generalization
    train_q_tpl: dict[str, list[str]] = {}
    dev_q_tpl: dict[str, list[str]] = {}
    train_ind_tpl: dict[str, list[str]] = {}
    dev_ind_tpl: dict[str, list[str]] = {}
    for lang in PE.TARGET_LANGS:
        qs_all = CC0_DIRECT_QUESTIONS.get(lang, [])
        n_dq = max(3, len(qs_all) // 7)
        train_q_tpl[lang] = qs_all[:-n_dq]
        dev_q_tpl[lang] = qs_all[-n_dq:]
        inds_all = CC0_INDIRECT_STATEMENTS.get(lang, [])
        n_di = max(2, len(inds_all) // 6)
        train_ind_tpl[lang] = inds_all[:-n_di]
        dev_ind_tpl[lang] = inds_all[-n_di:]

    corpus_stats: dict[str, Any] = {}
    for lang in PE.TARGET_LANGS:
        f_tr_texts = [r["text"] for r in fleurs_train[lang]]
        f_tr_qs = [t for t in f_tr_texts if is_question_sentence(t, lang)]
        f_tr_stmts = [t for t in f_tr_texts if not is_question_sentence(t, lang)]
        f_tr_abbrs = [t for t in f_tr_texts if has_internal_abbr_or_decimal(t)]

        cv = cv17_mined[lang]
        t_qs = tydi_qs.get(lang, [])

        # Deduplicate real questions & statements per language
        if lang == "th":
            train_stmts_by_lang[lang] = f_tr_texts + cv["general"] + cv["questions"] + t_qs
            train_q_real_by_lang[lang] = []
        else:
            train_stmts_by_lang[lang] = f_tr_stmts + cv["general"]
            train_q_real_by_lang[lang] = f_tr_qs + cv["questions"] + t_qs
        train_abbr_real_by_lang[lang] = f_tr_abbrs + cv["abbrs"]

        vocab_train_texts_by_lang[lang] = (
            train_stmts_by_lang[lang]
            + train_q_real_by_lang[lang]
            + train_q_tpl[lang]
            + train_ind_tpl[lang]
        )

        f_dv_texts = [r["text"] for r in fleurs_dev[lang]]
        dev_stmts_by_lang[lang] = f_dv_texts
        dev_q_real_by_lang[lang] = [t for t in f_dv_texts if is_question_sentence(t, lang)]
        dev_abbr_real_by_lang[lang] = [t for t in f_dv_texts if has_internal_abbr_or_decimal(t)]
        test_texts_by_lang[lang] = [r["text"] for r in fleurs_test[lang]]

        corpus_stats[lang] = {
            "fleurs_train": len(f_tr_texts),
            "fleurs_train_q": len(f_tr_qs),
            "cv17_train_scanned": cv["scanned_rows"],
            "cv17_train_general": len(cv["general"]),
            "cv17_train_q": len(cv["questions"]),
            "cv17_train_abbr": len(cv["abbrs"]),
            "tydi_train_q": len(t_qs),
            "total_real_q": len(train_q_real_by_lang[lang]),
            "cc0_q_templates": len(CC0_DIRECT_QUESTIONS.get(lang, [])),
            "cc0_indirect_templates": len(CC0_INDIRECT_STATEMENTS.get(lang, [])),
            "total_real_abbr": len(train_abbr_real_by_lang[lang]),
            "dev": len(f_dv_texts),
            "test": len(test_texts_by_lang[lang]),
        }
        print(
            f"  [{lang:3s}] stmts={len(train_stmts_by_lang[lang]):5d} "
            f"real_q={len(train_q_real_by_lang[lang]):4d} "
            f"(fleurs={len(f_tr_qs)}, cv17={len(cv['questions'])}, tydi={len(t_qs)}) "
            f"real_abbr={len(train_abbr_real_by_lang[lang]):4d} "
            f"dev={len(f_dv_texts):4d} test={len(test_texts_by_lang[lang]):4d}"
        )

    # 3. Stage 0: Balanced 250k -> 42k SentencePiece vocab pruning (TRAIN ONLY; verify dev <unk> < 0.5%)
    print(f"\n[Stage 0] Pruning SentencePiece vocab 250k -> {args.vocab_size} (balanced + CJK/Thai fallback)...")
    pruned_tok, selected_entries, dev_unk_rates, vocab_stats = build_pruned_xlmr_vocab_v2(
        hf_model_name=args.teacher_model,
        train_texts_by_lang=vocab_train_texts_by_lang,
        dev_texts_by_lang=dev_stmts_by_lang,
        target_vocab_size=args.vocab_size,
        cjk_char_budget=args.cjk_char_budget,
        hangul_char_budget=args.hangul_char_budget,
    )
    fleurs_test_unk_rates = measure_unk_rates(pruned_tok, test_texts_by_lang)
    stress_unk_rates = measure_unk_rates(pruned_tok, stress_texts_by_lang)

    vocab_path = out_dir / "vocab.tsv"
    pruned_tok.save_tsv(vocab_path)
    (out_dir / "vocab_remap.json").write_text(
        json.dumps(
            {
                "vocab_stats": vocab_stats,
                "dev_unk_rates": dev_unk_rates,
                "fleurs_test_unk_rates": fleurs_test_unk_rates,
                "stress_unk_rates": stress_unk_rates,
                "entries": [
                    {"id": idx, "init_mode": e["init_mode"], "old_ids": e["old_ids"]}
                    for idx, e in enumerate(selected_entries)
                ],
            },
            indent=2,
        )
        + "\n",
        encoding="utf-8",
    )
    print(
        f"  [vocab] saved {vocab_path} (V={vocab_stats['actual_vocab_size']}, "
        f"cjk_chars={vocab_stats['cjk_bare_chars']}, hangul={vocab_stats['hangul_bare_chars']}, "
        f"modes={vocab_stats['init_mode_counts']})"
    )
    print(
        f"  [vocab <unk>] dev macro={dev_unk_rates['macro_avg']*100:.4f}% "
        f"max={dev_unk_rates['max_lang']}:{dev_unk_rates['max_lang_rate']*100:.4f}% | "
        f"zh={dev_unk_rates['zh']*100:.4f}% yue={dev_unk_rates['yue']*100:.4f}% "
        f"th={dev_unk_rates['th']*100:.4f}% ja={dev_unk_rates['ja']*100:.4f}% ko={dev_unk_rates['ko']*100:.4f}%"
    )
    print(
        f"  [vocab <unk>] test macro={fleurs_test_unk_rates['macro_avg']*100:.4f}% "
        f"max={fleurs_test_unk_rates['max_lang']}:{fleurs_test_unk_rates['max_lang_rate']*100:.4f}% | "
        f"stress macro={stress_unk_rates['macro_avg']*100:.4f}%"
    )

    # 4. Build streaming train / dev / held-out FLEURS test examples
    rng_tr = random.Random(args.seed)
    rng_dv = random.Random(args.seed + 1)
    rng_ts = random.Random(args.seed + 2)
    train_examples = build_streaming_examples_v2(
        train_stmts_by_lang,
        train_q_real_by_lang,
        train_abbr_real_by_lang,
        rng_tr,
        target_per_lang=args.train_samples_per_lang,
        include_cc0_templates=True,
        q_tpl_by_lang=train_q_tpl,
        ind_tpl_by_lang=train_ind_tpl,
    )
    dev_examples = build_streaming_examples_v2(
        dev_stmts_by_lang,
        dev_q_real_by_lang,
        dev_abbr_real_by_lang,
        rng_dv,
        target_per_lang=args.dev_samples_per_lang,
        include_cc0_templates=True,
        q_tpl_by_lang=dev_q_tpl,
        ind_tpl_by_lang=dev_ind_tpl,
    )
    fleurs_test_examples = build_fleurs_test_examples(
        test_texts_by_lang, rng_ts, target_per_lang=args.test_samples_per_lang
    )
    fleurs_test_q_items = build_fleurs_test_questions_suite(test_texts_by_lang)
    print(
        f"  [datasets] train={len(train_examples)} dev={len(dev_examples)} "
        f"fleurs_test={len(fleurs_test_examples)} fleurs_test_q_only={len(fleurs_test_q_items)}"
    )

    # -----------------------------------------------------------------------
    # Stage 1: Fine-tune offline teacher (FacebookAI/xlm-roberta-base, MIT)
    # -----------------------------------------------------------------------
    print(f"\n[Stage 1] Offline teacher: {args.teacher_model}")
    teacher_tok_hf = AutoTokenizer.from_pretrained(args.teacher_model)
    teacher_enc = load_automodel_fp32(args.teacher_model)
    teacher = HFPunctModel(teacher_enc, hidden_size=teacher_enc.config.hidden_size).to(device)

    cw = build_class_weights_v2(device, qmark_weight=args.qmark_weight, abbr_weight=args.abbr_weight)
    kd_w = build_kd_token_weights_v2(device)
    teacher_ckpt = out_dir / "teacher_v2_best.pt"

    if args.reuse_teacher is not None and args.reuse_teacher.is_file():
        print(f"  [Stage 1] Reusing existing teacher checkpoint: {args.reuse_teacher}")
        teacher.load_state_dict(torch.load(args.reuse_teacher, map_location=device))
    else:
        class TeacherDataset(Dataset):
            def __init__(self, exs: list[LabeledExample]) -> None:
                self.exs = exs

            def __len__(self) -> int:
                return len(self.exs)

            def __getitem__(self, idx: int) -> dict[str, Any]:
                ex = self.exs[idx]
                enc = teacher_tok_hf(
                    ex.input_text,
                    return_offsets_mapping=True,
                    truncation=True,
                    max_length=args.max_len,
                )
                spans = [(int(a), int(b)) if b > a else (-1, -1) for a, b in enc["offset_mapping"]]
                lbl = align_example_to_tokens(ex, spans)
                return {
                    "text": ex.input_text,
                    "lang": ex.lang,
                    "input_ids": enc["input_ids"],
                    "attention_mask": enc["attention_mask"],
                    "spans": spans,
                    "labels": lbl,
                    "tail_hold": float(ex.tail_hold),
                }

        t_train_loader = DataLoader(
            TeacherDataset(train_examples),
            batch_size=args.teacher_batch_size,
            shuffle=True,
            num_workers=2,
            pin_memory=(device.type == "cuda"),
            collate_fn=lambda b: collate_punct_batch(b, pad_id=teacher_tok_hf.pad_token_id),
        )
        t_dev_loader = DataLoader(
            TeacherDataset(dev_examples),
            batch_size=args.teacher_batch_size * 2,
            shuffle=False,
            num_workers=2,
            collate_fn=lambda b: collate_punct_batch(b, pad_id=teacher_tok_hf.pad_token_id),
        )

        t_opt = torch.optim.AdamW(teacher.parameters(), lr=args.teacher_lr, weight_decay=0.01)
        t_total_steps = len(t_train_loader) * args.teacher_epochs
        t_sched = get_cosine_schedule_with_warmup(t_opt, int(t_total_steps * 0.08), t_total_steps)
        t_scaler = torch.amp.GradScaler("cuda", enabled=use_fp16_scaler)

        best_t_f1 = -1.0
        for ep in range(1, args.teacher_epochs + 1):
            teacher.train()
            running = 0.0
            for step, batch in enumerate(t_train_loader, 1):
                ids = batch["input_ids"].to(device, non_blocking=True)
                mask = batch["attention_mask"].to(device, non_blocking=True)
                lbl = batch["labels"].to(device, non_blocking=True)
                h_lbl = batch["tail_hold"].to(device, non_blocking=True)
                with torch.amp.autocast(device_type=device.type, dtype=amp_dtype, enabled=(device.type == "cuda")):
                    t_log, h_log = teacher(ids, mask)
                    loss = F.cross_entropy(
                        t_log.float().view(-1, len(PE.LABELS)), lbl.view(-1), weight=cw, ignore_index=-100
                    )
                    loss = loss + 0.6 * F.binary_cross_entropy_with_logits(h_log.float(), h_lbl)
                if not torch.isfinite(loss):
                    print(f"  [teacher ep {ep} warn] Non-finite loss at step={step}; skipping")
                    t_opt.zero_grad(set_to_none=True)
                    continue
                t_opt.zero_grad(set_to_none=True)
                if t_scaler.is_enabled():
                    prev_scale = t_scaler.get_scale()
                    t_scaler.scale(loss).backward()
                    t_scaler.unscale_(t_opt)
                    torch.nn.utils.clip_grad_norm_(teacher.parameters(), 1.0)
                    t_scaler.step(t_opt)
                    t_scaler.update()
                    if t_scaler.get_scale() >= prev_scale:
                        t_sched.step()
                else:
                    loss.backward()
                    torch.nn.utils.clip_grad_norm_(teacher.parameters(), 1.0)
                    t_opt.step()
                    t_sched.step()
                running += float(loss.item())
                if step % 250 == 0:
                    print(f"  [teacher ep {ep}] step {step}/{len(t_train_loader)} loss={running/step:.4f}")

            teacher.eval()
            yt, yp = [], []
            with torch.no_grad():
                for batch in t_dev_loader:
                    ids = batch["input_ids"].to(device)
                    mask = batch["attention_mask"].to(device)
                    lbl = batch["labels"]
                    with torch.amp.autocast(device_type=device.type, dtype=amp_dtype, enabled=(device.type == "cuda")):
                        t_log, _ = teacher(ids, mask)
                    preds = t_log.argmax(dim=-1).cpu()
                    valid = lbl != -100
                    yt.extend(lbl[valid].tolist())
                    yp.extend(preds[valid].tolist())
            f1_rep = PE.compute_token_f1_report(yt, yp)
            pc = f1_rep["per_class"]
            print(
                f"  [teacher ep {ep}] dev punct_f1={f1_rep['punct_macro_f1']:.4f} | "
                f"P={pc['PERIOD']['f1']:.3f} C={pc['COMMA']['f1']:.3f} Q={pc['QMARK']['f1']:.3f} "
                f"H={pc['HOLD_INCOMPLETE']['f1']:.3f} A={pc['NO_SPLIT_ABBR']['f1']:.3f}"
            )
            if f1_rep["punct_macro_f1"] > best_t_f1:
                best_t_f1 = f1_rep["punct_macro_f1"]
                torch.save(teacher.state_dict(), teacher_ckpt)

        teacher.load_state_dict(torch.load(teacher_ckpt, map_location=device))

    teacher.eval()
    for p in teacher.parameters():
        p.requires_grad_(False)

    # -----------------------------------------------------------------------
    # Stage 2: Distill into pruned 42k student (`6L x H384`, pure FP32 master weights)
    # -----------------------------------------------------------------------
    print(f"\n[Stage 2] Distilling into pruned {args.vocab_size}-vocab student ({args.student_layers}L x H384)...")
    s_enc = load_automodel_fp32(args.student_model)
    if len(s_enc.encoder.layer) > args.student_layers:
        s_enc.encoder.layer = nn.ModuleList(list(s_enc.encoder.layer)[: args.student_layers])
        s_enc.config.num_hidden_layers = args.student_layers

    # Initialize pruned [42000, 384] FP32 embeddings with complete CJK/Thai fallback mapping
    max_old_id = max((max(e["old_ids"], default=0) for e in selected_entries), default=0)
    assert s_enc.embeddings.word_embeddings.weight.shape[0] > max_old_id, (
        f"Student embedding vocab {s_enc.embeddings.word_embeddings.weight.shape[0]} <= max_old_id {max_old_id}"
    )
    s_enc.embeddings.word_embeddings = initialize_pruned_embeddings(
        s_enc.embeddings.word_embeddings.weight.data,
        selected_entries,
        pad_id=pruned_tok.pad_id,
        unk_id=pruned_tok.unk_id,
    )
    s_enc.config.vocab_size = args.vocab_size

    student = HFPunctModel(s_enc, hidden_size=s_enc.config.hidden_size).float().to(device)
    assert all(p.dtype == torch.float32 for p in student.parameters()), (
        "All student master weights must be pure FP32 before AdamW!"
    )

    s_train_loader = DataLoader(
        PunctSegDataset(train_examples, pruned_tok, max_len=args.max_len),
        batch_size=args.student_batch_size,
        shuffle=True,
        num_workers=2,
        pin_memory=(device.type == "cuda"),
        collate_fn=lambda b: collate_punct_batch(b, pad_id=pruned_tok.pad_id),
    )
    s_dev_loader = DataLoader(
        PunctSegDataset(dev_examples, pruned_tok, max_len=args.max_len),
        batch_size=args.student_batch_size * 2,
        shuffle=False,
        num_workers=2,
        collate_fn=lambda b: collate_punct_batch(b, pad_id=pruned_tok.pad_id),
    )

    s_opt = torch.optim.AdamW(student.parameters(), lr=args.student_lr, weight_decay=0.01)
    s_total_steps = len(s_train_loader) * args.student_epochs
    s_sched = get_cosine_schedule_with_warmup(s_opt, int(s_total_steps * 0.08), s_total_steps)
    s_scaler = torch.amp.GradScaler("cuda", enabled=use_fp16_scaler)
    kd_temp = args.kd_temp

    def teacher_aligned_targets(
        texts: list[str],
        student_spans_batch: list[list[tuple[int, int]]],
        max_student_l: int,
    ) -> tuple[torch.Tensor, torch.Tensor, torch.Tensor]:
        t_enc = teacher_tok_hf(
            texts,
            padding=True,
            truncation=True,
            max_length=args.max_len,
            return_offsets_mapping=True,
            return_tensors="pt",
        )
        t_ids = t_enc["input_ids"].to(device, non_blocking=True)
        t_mask = t_enc["attention_mask"].to(device, non_blocking=True)
        with torch.no_grad():
            with torch.amp.autocast(device_type=device.type, dtype=amp_dtype, enabled=(device.type == "cuda")):
                tt_logits, th_logits = teacher(t_ids, t_mask)
        tt_logits = tt_logits.float()
        th_probs = torch.sigmoid(th_logits.float())

        bsz = len(texts)
        aligned = torch.zeros((bsz, max_student_l, len(PE.LABELS)), dtype=torch.float32, device=device)
        kd_mask = torch.zeros((bsz, max_student_l), dtype=torch.bool, device=device)
        offsets = t_enc["offset_mapping"].tolist()
        for bi in range(bsz):
            end_to_tidx: dict[int, int] = {}
            for ti, (a, b) in enumerate(offsets[bi]):
                if b > a:
                    end_to_tidx[int(b)] = ti
            for si, (sa, sb) in enumerate(student_spans_batch[bi]):
                if sb > sa and sb in end_to_tidx:
                    aligned[bi, si] = tt_logits[bi, end_to_tidx[sb]]
                    kd_mask[bi, si] = True
        return aligned, kd_mask, th_probs

    best_s_f1 = -1.0
    student_ckpt = out_dir / f"student_{args.student_layers}l_v2_best.pt"
    for ep in range(1, args.student_epochs + 1):
        student.train()
        running = 0.0
        for step, batch in enumerate(s_train_loader, 1):
            ids = batch["input_ids"].to(device, non_blocking=True)
            mask = batch["attention_mask"].to(device, non_blocking=True)
            lbl = batch["labels"].to(device, non_blocking=True)
            h_lbl = batch["tail_hold"].to(device, non_blocking=True)

            tt_aligned, kd_mask, th_probs = teacher_aligned_targets(
                batch["texts"], batch["spans"], ids.shape[1]
            )

            with torch.amp.autocast(device_type=device.type, dtype=amp_dtype, enabled=(device.type == "cuda")):
                st_log, sh_log = student(ids, mask)
                ce = F.cross_entropy(
                    st_log.float().view(-1, len(PE.LABELS)), lbl.view(-1), weight=cw, ignore_index=-100
                )
                active_kd = kd_mask & (lbl != -100)
                if active_kd.any():
                    kl_per_tok = F.kl_div(
                        F.log_softmax(st_log[active_kd].float() / kd_temp, dim=-1),
                        F.softmax(tt_aligned[active_kd] / kd_temp, dim=-1),
                        reduction="none",
                    ).sum(dim=-1) * (kd_temp * kd_temp)
                    tw = kd_w[lbl[active_kd]]
                    kd_tok = (kl_per_tok * tw).sum() / tw.sum().clamp_min(1.0)
                else:
                    kd_tok = torch.tensor(0.0, device=device)
                h_hard = F.binary_cross_entropy_with_logits(sh_log.float(), h_lbl)
                h_soft = F.binary_cross_entropy_with_logits(sh_log.float(), th_probs)
                loss = 0.50 * ce + 0.50 * kd_tok + 0.35 * h_hard + 0.35 * h_soft

            if not torch.isfinite(loss):
                print(f"  [student ep {ep} warn] Non-finite loss at step={step}; skipping")
                s_opt.zero_grad(set_to_none=True)
                continue
            s_opt.zero_grad(set_to_none=True)
            if s_scaler.is_enabled():
                prev_scale = s_scaler.get_scale()
                s_scaler.scale(loss).backward()
                s_scaler.unscale_(s_opt)
                torch.nn.utils.clip_grad_norm_(student.parameters(), 1.0)
                s_scaler.step(s_opt)
                s_scaler.update()
                if s_scaler.get_scale() >= prev_scale:
                    s_sched.step()
            else:
                loss.backward()
                torch.nn.utils.clip_grad_norm_(student.parameters(), 1.0)
                s_opt.step()
                s_sched.step()
            running += float(loss.item())
            if step % 250 == 0:
                print(f"  [student ep {ep}] step {step}/{len(s_train_loader)} loss={running/step:.4f}")

        student.eval()
        yt, yp = [], []
        with torch.no_grad():
            for batch in s_dev_loader:
                ids = batch["input_ids"].to(device)
                mask = batch["attention_mask"].to(device)
                lbl = batch["labels"]
                with torch.amp.autocast(device_type=device.type, dtype=amp_dtype, enabled=(device.type == "cuda")):
                    st_log, _ = student(ids, mask)
                preds = st_log.argmax(dim=-1).cpu()
                valid = lbl != -100
                yt.extend(lbl[valid].tolist())
                yp.extend(preds[valid].tolist())
        f1_rep = PE.compute_token_f1_report(yt, yp)
        pc = f1_rep["per_class"]
        print(
            f"  [student ep {ep}] dev punct_f1={f1_rep['punct_macro_f1']:.4f} | "
            f"P={pc['PERIOD']['f1']:.3f} C={pc['COMMA']['f1']:.3f} Q={pc['QMARK']['f1']:.3f} "
            f"H={pc['HOLD_INCOMPLETE']['f1']:.3f} A={pc['NO_SPLIT_ABBR']['f1']:.3f}"
        )
        if f1_rep["punct_macro_f1"] > best_s_f1:
            best_s_f1 = f1_rep["punct_macro_f1"]
            torch.save(student.state_dict(), student_ckpt)

    student.load_state_dict(torch.load(student_ckpt, map_location=device))
    cal = calibrate_tau_hold(student, s_dev_loader, device)
    print(
        f"  [calibrate] best dev tau_hold={cal['tau_hold']} "
        f"(dev_hold_f1={cal.get('dev_hold_f1')}, fpr={cal.get('dev_false_hold_rate')})"
    )

    # Free teacher GPU RAM and move student cleanly to CPU FP32 before copying & export
    del teacher
    student.cpu().float().eval()
    gc.collect()
    if torch.cuda.is_available():
        torch.cuda.empty_cache()

    # -----------------------------------------------------------------------
    # Stage 3: Export FP32 -> Per-Row INT8 + QUInt8 ONNX, Parity Audit & Eval
    # -----------------------------------------------------------------------
    print("\n[Stage 3] Exporting ONNX (opset 17, ir <= 9, per-row INT8 + QUInt8) & running full zero-leak eval...")
    export_backbone = copy_hf_student_to_backbone(
        student, vocab_size=args.vocab_size, num_layers=args.student_layers
    )
    fp32_path = out_dir / f"punct_12lang_{args.student_layers}l_v2_fp32.onnx"
    int8_path = out_dir / f"punct_12lang_{args.student_layers}l_v2_int8.onnx"
    exp_info = OQU.export_fp32_and_quantize_int8(
        export_backbone, fp32_path, int8_path, vocab_size=args.vocab_size
    )
    print(
        f"  [export] FP32={exp_info['fp32_mb']} MiB -> INT8={exp_info['int8_mb']} MiB "
        f"(ratio={exp_info['compression_ratio']}x, opset={exp_info['opset']}, ir={exp_info['ir_version']})"
    )
    assert exp_info["int8_mb"] <= 30.0, (
        f"Exported INT8 size {exp_info['int8_mb']} MiB exceeds 30 MiB budget!"
    )

    eval_fp32 = evaluate_onnx_model(
        fp32_path, pruned_tok, cal["tau_hold"], m2_clean, m2_nopunct, stress_items,
        fleurs_test_examples, fleurs_test_q_items=fleurs_test_q_items,
    )
    eval_int8 = evaluate_onnx_model(
        int8_path, pruned_tok, cal["tau_hold"], m2_clean, m2_nopunct, stress_items,
        fleurs_test_examples, fleurs_test_q_items=fleurs_test_q_items,
    )

    f1_fp32 = eval_fp32["fleurs_test_13lang"]["token_f1_overall"]["punct_macro_f1"]
    f1_int8 = eval_int8["fleurs_test_13lang"]["token_f1_overall"]["punct_macro_f1"]
    delta_f1 = round(f1_int8 - f1_fp32, 4)

    st_ov = eval_int8["stress_12lang"]["overall"]
    fl_pc = eval_int8["fleurs_test_13lang"]["token_f1_overall"]["per_class"]

    elapsed_sec = round(time.time() - t0, 1)
    report = {
        "schema": "belliedmonkey.bel472-eval-report.v2",
        "linear": "BEL-472",
        "elapsed_sec": elapsed_sec,
        "teacher_model": args.teacher_model,
        "student_model": args.student_model,
        "student_layers": args.student_layers,
        "vocab_size": args.vocab_size,
        "class_weights": {
            "O": 1.0,
            "COMMA": 2.5,
            "PERIOD": 4.0,
            "QMARK": args.qmark_weight,
            "HOLD_INCOMPLETE": 4.5,
            "NO_SPLIT_ABBR": args.abbr_weight,
        },
        "m2_excluded_fleurs_ids": sorted(excluded_ids),
        "corpus_stats": corpus_stats,
        "vocab_stats": vocab_stats,
        "dev_unk_rates": dev_unk_rates,
        "fleurs_test_unk_rates": fleurs_test_unk_rates,
        "stress_unk_rates": stress_unk_rates,
        "calibration": cal,
        "export": exp_info,
        "parity_fp32_vs_int8": {
            "fleurs_test_punct_macro_f1_fp32": f1_fp32,
            "fleurs_test_punct_macro_f1_int8": f1_int8,
            "delta_punct_macro_f1": delta_f1,
            "fleurs_test_qmark_f1_fp32": eval_fp32["fleurs_test_13lang"]["token_f1_overall"]["per_class"]["QMARK"]["f1"],
            "fleurs_test_qmark_f1_int8": fl_pc["QMARK"]["f1"],
            "stress_contract_pass_fp32": eval_fp32["stress_12lang"]["overall"]["contract_pass_rate"],
            "stress_contract_pass_int8": st_ov["contract_pass_rate"],
            "stress_full_pass_int8": st_ov["full_pass_rate"],
            "stress_qmark_end_acc_int8": st_ov["qmark_end_acc"],
            "stress_abbr_false_split_int8": st_ov["abbr_num_false_split_rate"],
            "m2_clean_contract_pass_int8": eval_int8["m2_pseg_clean"]["overall"]["contract_pass_rate"],
            "m2_nopunct_contract_pass_fp32": eval_fp32["m2_pseg_nopunct"]["overall"]["contract_pass_rate"],
            "m2_nopunct_contract_pass_int8": eval_int8["m2_pseg_nopunct"]["overall"]["contract_pass_rate"],
        },
        "eval_fp32": eval_fp32,
        "eval_int8": eval_int8,
    }
    (out_dir / "eval_report.json").write_text(
        json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )

    meta = {
        "schema": "belliedmonkey.bel472-punct-v2-meta.v1",
        "linear": "BEL-472",
        "student_model": args.student_model,
        "student_layers": args.student_layers,
        "hidden_size": 384,
        "vocab_size": args.vocab_size,
        "labels": PE.LABELS,
        "languages": PE.TARGET_LANGS,
        "tau_hold": cal["tau_hold"],
        "dev_unk_macro": dev_unk_rates["macro_avg"],
        "dev_unk_max_lang": dev_unk_rates["max_lang"],
        "dev_unk_max_rate": dev_unk_rates["max_lang_rate"],
        "int8_onnx_file": int8_path.name,
        "int8_bytes": exp_info["int8_bytes"],
        "int8_mb": exp_info["int8_mb"],
        "int8_sha256": exp_info["int8_sha256"],
        "opset": exp_info["opset"],
        "ir_version": exp_info["ir_version"],
        "vocab_file": vocab_path.name,
        "delta_punct_macro_f1_int8_vs_fp32": delta_f1,
        "stress_contract_pass_int8": st_ov["contract_pass_rate"],
        "stress_full_pass_int8": st_ov["full_pass_rate"],
        "stress_qmark_end_acc_int8": st_ov["qmark_end_acc"],
        "stress_abbr_false_split_int8": st_ov["abbr_num_false_split_rate"],
        "fleurs_qmark_f1_int8": fl_pc["QMARK"]["f1"],
        "m2_nopunct_contract_pass_int8": eval_int8["m2_pseg_nopunct"]["overall"]["contract_pass_rate"],
    }
    (out_dir / "model_meta.json").write_text(
        json.dumps(meta, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    sums = write_sha256sums(out_dir, [int8_path.name, vocab_path.name, "model_meta.json", "eval_report.json"])
    print(
        f"\n[DONE] BEL-472 v2 finished in {elapsed_sec/60:.1f} min | "
        f"INT8={exp_info['int8_mb']} MiB (opset {exp_info['opset']}/ir {exp_info['ir_version']}) | "
        f"dev <unk> max={dev_unk_rates['max_lang']}:{dev_unk_rates['max_lang_rate']*100:.3f}% | "
        f"FLEURS punct_F1={f1_int8:.4f} (QMARK F1={fl_pc['QMARK']['f1']:.4f}, delta={delta_f1:+.4f}) | "
        f"Stress contract={st_ov['contract_pass_rate']*100:.1f}% full={st_ov['full_pass_rate']*100:.1f}% "
        f"qmark={((st_ov['qmark_end_acc'] or 0)*100):.1f}% abbrFalseSplit={st_ov['abbr_num_false_split_rate']*100:.1f}% | "
        f"M2 clean={eval_int8['m2_pseg_clean']['overall']['contract_pass_rate']*100:.1f}% "
        f"nopunct={eval_int8['m2_pseg_nopunct']['overall']['contract_pass_rate']*100:.1f}% | sums={sums}"
    )
    return 0


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    repo_root = pathlib.Path(__file__).resolve().parents[3]
    parser = argparse.ArgumentParser(
        description="BEL-472 (Tier 2A) Punct-Seg v2 12+1 language Colab L4 trainer & evaluator."
    )
    parser.add_argument("--smoke", action="store_true", help="Run fast local synthetic smoke test (zero network).")
    parser.add_argument("--teacher-model", default=DEFAULT_TEACHER)
    parser.add_argument("--student-model", default=DEFAULT_STUDENT)
    parser.add_argument("--student-layers", type=int, default=6, choices=[4, 6])
    parser.add_argument("--vocab-size", type=int, default=42_000)
    parser.add_argument("--cjk-char-budget", type=int, default=6_800)
    parser.add_argument("--hangul-char-budget", type=int, default=1_800)
    parser.add_argument("--max-len", type=int, default=192)
    parser.add_argument("--train-samples-per-lang", type=int, default=4_200)
    parser.add_argument("--dev-samples-per-lang", type=int, default=400)
    parser.add_argument("--test-samples-per-lang", type=int, default=400)
    parser.add_argument("--cv17-max-per-lang", type=int, default=5_000)
    parser.add_argument("--cv17-max-questions-per-lang", type=int, default=5_000)
    parser.add_argument("--cv17-max-abbr-per-lang", type=int, default=1_500)
    parser.add_argument("--tydi-max-per-lang", type=int, default=2_500)
    parser.add_argument("--qmark-weight", type=float, default=10.0)
    parser.add_argument("--abbr-weight", type=float, default=8.0)
    parser.add_argument("--teacher-epochs", type=int, default=3)
    parser.add_argument("--student-epochs", type=int, default=5)
    parser.add_argument("--teacher-batch-size", type=int, default=48)
    parser.add_argument("--student-batch-size", type=int, default=64)
    parser.add_argument("--teacher-lr", type=float, default=3e-5)
    parser.add_argument("--student-lr", type=float, default=8e-5)
    parser.add_argument("--kd-temp", type=float, default=2.0)
    parser.add_argument("--reuse-teacher", type=pathlib.Path, default=None)
    parser.add_argument("--seed", type=int, default=472)
    parser.add_argument(
        "--m2-path", type=pathlib.Path, default=repo_root / "eval/bench/datasets/model-mt-public-v1.json"
    )
    parser.add_argument(
        "--stress-path", type=pathlib.Path, default=pathlib.Path(__file__).with_name("punct_stress_12lang.json")
    )
    parser.add_argument(
        "--out-dir", type=pathlib.Path, default=pathlib.Path("/content/bel472_punct_v2_out")
    )
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    if args.smoke:
        return run_smoke_pipeline(args)
    return run_full_colab_pipeline(args)


if __name__ == "__main__":
    raise SystemExit(main())
