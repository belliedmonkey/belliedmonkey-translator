#!/usr/bin/env python3
"""BEL-416 Track A: Qwen3-0.6B (Apache-2.0) P_SEG_PROMPT SFT + GRPO (RLVR) Closed-Loop on Colab L4.

Commercial-clean & zero-leakage provenance:
  - Base: Qwen/Qwen3-0.6B (Apache-2.0, enable_thinking=False)
  - Neural reward (Arm B) & offline MT eval: google/metricx-24-hybrid-large-v2p6-bfloat16 (Apache-2.0)
  - Corpora: google/fleurs train+dev TSV (CC-BY-4.0, strictly excludes FLEURS test & all M2 IDs/texts)
             + CC0-1.0 deterministic streaming boundary / SEG_ABBR / number / context traps
  - Zero Gemini / closed-API training data; zero user private data.

Evaluates 4 checkpoints identically on:
  1. Frozen BM-Bench M2 P_SEG_PROMPT (6 items x N=3 = 18 calls)
  2. Held-out P_SEG-Stress-60 (60 items across 6 hard cases x EN/CN dual prod templates)
"""

from __future__ import annotations

import copy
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
from typing import Any

import sentencepiece as spm
import torch
import torch.nn.functional as F
from huggingface_hub import hf_hub_download
from peft import LoraConfig, get_peft_model
from transformers import (
    AutoModelForCausalLM,
    AutoTokenizer,
    MT5ForConditionalGeneration,
)

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
import pseg_reward as PR

BASE_MODEL = os.environ.get("BEL416_PSEG_MODEL", "Qwen/Qwen3-0.6B")
M2_PATH = pathlib.Path(os.environ.get("BEL416_M2_PATH", "/content/model-mt-public-v1.json"))
OUT_DIR = pathlib.Path(os.environ.get("BEL416_PSEG_OUT", "/content/bel416_pseg_out"))
OUT_DIR.mkdir(parents=True, exist_ok=True)

SFT_SAMPLES = int(os.environ.get("BEL416_PSEG_SFT_N", "2800"))
SFT_EPOCHS = int(os.environ.get("BEL416_PSEG_SFT_EPOCHS", "2"))
GRPO_STEPS = int(os.environ.get("BEL416_PSEG_GRPO_STEPS", "80"))
GRPO_G = int(os.environ.get("BEL416_PSEG_GRPO_G", "8"))

# Exact production prompt templates from app/listen-core.js:1882 & src/app/listen-model.js:1335
SEG_SYS_EN = (
    "You are the segmentation+translation stage of a live interpreter. Source language: {src}, target language: {dst}.\n"
    "Rules:\n"
    "1 Split only at semantically complete points; never inside a number; never between a title and a name; a.m./p.m./Mr./Dr. are not sentence ends.\n"
    "2 Do not split around a comma within one clause.\n"
    "3 Put a semantically incomplete tail in remainder, untranslated; when force=true, remainder MUST be empty.\n"
    "4 You may fix obvious recognition errors from context (homophones, proper nouns, numbers) without adding or dropping meaning.\n"
    "5 Output JSON only, nothing else: {\"segments\":[{\"source\":\"...\",\"translation\":\"...\"}],\"remainder\":\"\"}"
)
SEG_USER_EN = "Finalized context (reference only, do not repeat):\n{ctx}\n\nText to process:\n{buffer}\n\nForce finalize: {force}"

SEG_SYS_ZH = (
    "你是实时口译的断句+翻译器。输入是语音识别的流式文本，可能没有标点、可能有识别错误。源语言：{src}，目标语言：{dst}。规则：\n"
    "1 只在语义完整处断句；不在数字中间断（如\"三千八百五十\"），不在称谓与姓名之间断（\"Mr. Zhang\"），a.m./p.m./Mr./Dr. 不是句末。\n"
    "2 逗号前后同一句意不断。\n"
    "3 最后一段语义未完放进 remainder 不翻译；force=true 时 remainder 必须为空。\n"
    "4 可按上下文修正明显识别错误（同音字、专有名词、数字），不增删意思。\n"
    "5 只输出 JSON，不加任何其他文字。输出格式：{\"segments\":[{\"source\":\"<断出的句段原文（含修正）>\",\"translation\":\"<该段译文>\"}],\"remainder\":\"<语义未完、不翻译的尾巴；没有则为空字符串>\"}"
)
SEG_USER_ZH = "已定稿的上文（只作参考，不要重复输出）：\n{ctx}\n\n待处理文本：\n{buffer}\n\n是否强制收尾：{force}"

# Curated CC0-1.0 SEG_ABBR, number, comma-clause, and mild-typo sentence pairs for hard-case coverage
CC0_HARD_PAIRS_EN_ZH: list[tuple[str, str]] = [
    ("Mr. Zhang arrived at 5:30 p.m. yesterday for the budget review.", "张先生昨天下午5点30分到达参加预算评审。"),
    ("Dr. Elena Vance published Fig. 3 in the U.S. medical journal.", "埃琳娜·万斯博士在美国医学期刊上发表了图3。"),
    ("Prof. Miller and Mrs. Chen met at 9 a.m. outside St. Paul station.", "米勒教授和陈女士早上9点在圣保罗车站外见面。"),
    ("Acme Inc. reported a 14.75% revenue increase in Q3, vs. 8.2% last year.", "Acme公司报告第三季度营收增长14.75%，而去年为8.2%。"),
    ("Please review Nos. 4 and 5, e.g. the timeout threshold and retry cap.", "请查看第4条和第5条，例如超时阈值和重试上限。"),
    ("Our flight departs at 11:45 a.m. from Terminal 2, so we should leave early.", "我们的航班上午11点45分从2号航站楼起飞，所以我们应该早点出发。"),
    ("Mt. Fuji is visible on clear mornings, i.e. when humidity stays below 40%.", "晴朗的早晨可以看到富士山，也就是说湿度低于40%的时候。"),
    ("Dr. Smith Jr. checked the 3.14159 constant before signing off.", "小史密斯博士在签字前核对了3.14159这个常数。"),
    ("The server costs 3,850 dollars per month, including 24/7 support.", "这台服务器每月费用3850美元，包含全天候技术支持。"),
    ("Ms. Patel from BioTech Ltd. confirmed the 2.5 million dollar grant.", "来自BioTech有限公司的帕特尔女士确认了250万美元的拨款。"),
    ("If the network drops, wait three seconds before retrying the handshake.", "如果网络断开，等待三秒后再重试握手。"),
    ("Although the latency spiked to 1,250 ms, no packets were dropped.", "尽管延迟飙升至1250毫秒，但没有数据包丢失。"),
    ("In the U.K. and U.S., daylight saving time starts on different Sundays.", "在英国和美国，夏令时在不同的周日开始。"),
    ("Approx. 12,400 users upgraded to v1.24 within the first six hours.", "大约12400名用户在最初六小时内升级到了v1.24。"),
    ("Because the battery fell to 15%, the phone paused background indexing.", "因为电量降到了15%，手机暂停了后台索引。"),
    ("Mr. Brown called at 7 p.m. to postpone tomorrow's demo by two hours.", "布朗先生晚上7点打来电话，把明天的演示推迟两小时。"),
    ("Whenever the microphone captures echo, the gate mutes recognition for 300 ms.", "每当麦克风拾取到回声时，门控会静音识别300毫秒。"),
    ("Co. founders Dr. Lee and Prof. Wang co-authored the 2026 benchmark.", "公司创始人李博士和王教授合著了2026年基准测试报告。"),
    ("The total weight is 42.8 kg, which exceeds the 30 kg airline limit.", "总重量为42.8公斤，超过了航空公司30公斤的限制。"),
    ("Before you unplug the cable, make sure all buffered frames are flushed.", "拔掉数据线之前，请确保所有缓冲帧都已刷新完毕。"),
]

CC0_HARD_PAIRS_ZH_EN: list[tuple[str, str]] = [
    ("这批货物的总价是三千八百五十元，已经包含运费了。", "The total price of this batch is 3,850 yuan, including shipping."),
    ("王博士下午三点半在会议室等您，请准时到场。", "Dr. Wang is waiting for you in the conference room at 3:30 p.m., so please arrive on time."),
    ("如果网络信号不好，系统会自动切换回离线语音包。", "If the network signal is poor, the system automatically switches back to the offline speech pack."),
    ("这次测试覆盖了12种语言，延迟降低了约35.6%。", "This test covered 12 languages, reducing latency by about 35.6%."),
    ("张教授和李先生明天上午九点出发去机场。", "Prof. Zhang and Mr. Li are leaving for the airport tomorrow at 9 a.m."),
    ("虽然背景噪音达到5分贝，但识别准确率依然保持在92%以上。", "Although background noise reached 5 dB, recognition accuracy stayed above 92%."),
    ("请不要在下载完成前关闭应用，否则校验和会失败。", "Please do not close the app before the download finishes, otherwise the checksum will fail."),
    ("今年第三季度的营收达到两万四千六百美元，比去年增长了18%。", "Revenue in the third quarter reached 24,600 dollars, up 18% from last year."),
    ("换句话说，只有等说话人真正停顿下来，字幕才应该上屏。", "In other words, subtitles should only appear once the speaker genuinely pauses."),
    ("该模型体积为9.8兆字节，单次推理耗时不到42毫秒。", "The model size is 9.8 megabytes, and a single inference takes under 42 milliseconds."),
    ("因为会议室回声很重，我们把门控尾窗延长到了三秒。", "Because the meeting room had heavy echo, we extended the gate tail window to three seconds."),
    ("陈女士已经预订了周五晚上七点半的航班，座位号是14A。", "Ms. Chen has booked the 7:30 p.m. flight on Friday, seat 14A."),
    ("不管有没有联网，端侧语音活动检测都能正常启动。", "Whether online or offline, on-device voice activity detection starts normally."),
    ("这个方案把内存占用从460兆压到了30兆以内，效果非常明显。", "This approach cut memory usage from 460 MB to under 30 MB, with very clear results."),
    ("如果两边选了同一种语言，界面会自动把它们对调过来。", "If both sides select the same language, the interface automatically swaps them."),
]

# Common spoken homophone ASR noise pairs (noisy -> clean) for Rule 4 mild repair
ASR_TYPOS_ZH = [
    ("三千八百五十", "三千八百武十"),
    ("预算", "玉算"),
    ("延迟", "延池"),
    ("校验", "教验"),
    ("离线", "离现"),
    ("会议", "会意"),
    ("航班", "航板"),
    ("字幕", "字木"),
]
ASR_TYPOS_EN = [
    ("budget", "budjet"),
    ("latency", "latensy"),
    ("protocol", "protocall"),
    ("conference", "conferance"),
    ("threshold", "thresh hold"),
    ("revenue", "revenew"),
]


def seed_all(seed: int = 42) -> None:
    random.seed(seed)
    torch.manual_seed(seed)
    if torch.cuda.is_available():
        torch.cuda.manual_seed_all(seed)


def load_fleurs_parallel(split: str, exclude_ids: set[str], exclude_norms: set[str]) -> list[dict[str, str]]:
    """Load human-aligned EN <-> ZH-CN parallel spoken pairs from FLEURS train/dev TSV (CC-BY-4.0)."""
    en_path = hf_hub_download("google/fleurs", f"data/en_us/{split}.tsv", repo_type="dataset")
    zh_path = hf_hub_download("google/fleurs", f"data/cmn_hans_cn/{split}.tsv", repo_type="dataset")

    def read_tsv(p: str) -> dict[str, tuple[str, str]]:
        out: dict[str, tuple[str, str]] = {}
        with open(p, encoding="utf-8") as f:
            reader = csv.reader(f, delimiter="\t")
            for row in reader:
                if len(row) < 4:
                    continue
                sid = row[0].strip()
                raw_txt = row[2].strip()
                nopunct_txt = row[3].strip()
                if sid and raw_txt and sid not in out:
                    out[sid] = (raw_txt, nopunct_txt)
        return out

    en_map = read_tsv(en_path)
    zh_map = read_tsv(zh_path)
    pairs: list[dict[str, str]] = []
    for sid in sorted(en_map.keys()):
        if sid in exclude_ids or sid not in zh_map:
            continue
        en_raw, en_np = en_map[sid]
        zh_raw, zh_np = zh_map[sid]
        if PR.norm_dup_text(en_raw) in exclude_norms or PR.norm_dup_text(zh_raw) in exclude_norms:
            continue
        if len(en_raw.split()) < 5 or len(zh_raw) < 6 or len(en_raw) > 220 or len(zh_raw) > 160:
            continue
        pairs.append({
            "sid": sid,
            "en": en_raw,
            "en_np": en_np,
            "zh": zh_raw,
            "zh_np": zh_np,
        })
    print(f"[FLEURS {split}] loaded {len(pairs)} leak-free parallel EN<->ZH spoken pairs", flush=True)
    return pairs


def make_incomplete_prefix(text: str, lang: str, rng: random.Random) -> str:
    """Cut a sentence cleanly mid-clause so it is unmistakably incomplete (never ending in terminal punct)."""
    if lang == "en":
        words = text.strip().split()
        if len(words) < 6:
            return " ".join(words[: max(2, len(words) // 2)]).rstrip(".!?,;:")
        lo = max(3, int(len(words) * 0.35))
        hi = min(len(words) - 2, int(len(words) * 0.72))
        cut = rng.randint(lo, max(lo, hi))
        prefix = " ".join(words[:cut]).rstrip(".!?;:")
        # Favor ending on function word / verb / comma if nearby
        return prefix
    else:
        t = text.strip().rstrip("。！？")
        if len(t) < 8:
            return t[: max(3, len(t) // 2)]
        lo = max(4, int(len(t) * 0.35))
        hi = min(len(t) - 3, int(len(t) * 0.72))
        cut = rng.randint(lo, max(lo, hi))
        return t[:cut].rstrip("。！？")


def render_pseg_messages(sample: dict[str, Any]) -> list[dict[str, str]]:
    src_name = sample["srcName"]
    dst_name = sample["dstName"]
    ctx = sample.get("context") or []
    ctx_text = "\n".join(
        f"- [{'me' if c['who'] == 'me' else 'them'}] {c['text']}" + (f"  => {c['tr']}" if c.get("tr") else "")
        for c in ctx
    )
    if sample.get("templateLang", "en") == "zh":
        sys_p = SEG_SYS_ZH.replace("{src}", src_name).replace("{dst}", dst_name)
        usr_p = (
            SEG_USER_ZH.replace("{ctx}", ctx_text)
            .replace("{buffer}", sample["buffer"])
            .replace("{force}", "true" if sample["force"] else "false")
        )
    else:
        sys_p = SEG_SYS_EN.replace("{src}", src_name).replace("{dst}", dst_name)
        usr_p = (
            SEG_USER_EN.replace("{ctx}", ctx_text)
            .replace("{buffer}", sample["buffer"])
            .replace("{force}", "true" if sample["force"] else "false")
        )
    return [{"role": "system", "content": sys_p}, {"role": "user", "content": usr_p}]


def synthesize_pseg_episodes(
    pairs: list[dict[str, str]],
    n_episodes: int,
    seed: int,
    include_cc0_hard: bool = True,
) -> list[dict[str, Any]]:
    """Synthesize 6 production streaming boundary cases across EN<->ZH and EN/ZH templates."""
    rng = random.Random(seed)
    pool_en_zh = [(p["en"], p["zh"], p.get("en_np", "")) for p in pairs]
    pool_zh_en = [(p["zh"], p["en"], p.get("zh_np", "")) for p in pairs]
    if include_cc0_hard:
        for e, z in CC0_HARD_PAIRS_EN_ZH:
            pool_en_zh.append((e, z, re.sub(r"[,.!?]", "", e).lower()))
        for z, e in CC0_HARD_PAIRS_ZH_EN:
            pool_zh_en.append((z, e, re.sub(r"[，。！？、]", "", z)))

    cases = [
        ("multi_force_true", 0.25),
        ("complete_plus_tail_false", 0.30),
        ("all_incomplete_false", 0.10),
        ("abbr_num_comma_trap", 0.15),
        ("ctx_non_repeat", 0.10),
        ("mild_asr_typo", 0.10),
    ]
    case_names = [c[0] for c in cases]
    case_weights = [c[1] for c in cases]

    out: list[dict[str, Any]] = []
    for idx in range(n_episodes):
        ctype = rng.choices(case_names, weights=case_weights, k=1)[0]
        is_en_src = rng.random() < 0.5
        tmpl_lang = "en" if rng.random() < 0.5 else "zh"
        pool = pool_en_zh if is_en_src else pool_zh_en
        src_lang = "en" if is_en_src else "zh-CN"
        tgt_lang = "zh-CN" if is_en_src else "en"
        src_name = "English" if is_en_src else ("中文" if tmpl_lang == "zh" else "Chinese")
        dst_name = "简体中文" if is_en_src else "English"
        sep = " " if is_en_src else ""

        ctx: list[dict[str, str]] = []
        last_ctx_text = ""

        if ctype == "abbr_num_comma_trap" and include_cc0_hard:
            hard_pool = CC0_HARD_PAIRS_EN_ZH if is_en_src else CC0_HARD_PAIRS_ZH_EN
            s1, t1 = rng.choice(hard_pool)
            s2, t2, _ = rng.choice(pool)
            force = rng.random() < 0.65
            if force:
                buf = f"{s1}{sep}{s2}"
                gold_segs = [{"source": s1, "translation": t1}, {"source": s2, "translation": t2}]
                gold_rem = ""
            else:
                tail = make_incomplete_prefix(s2, src_lang, rng)
                buf = f"{s1}{sep}{tail}"
                gold_segs = [{"source": s1, "translation": t1}]
                gold_rem = tail

        elif ctype == "multi_force_true":
            k = rng.choice([2, 2, 3])
            chosen = rng.sample(pool, k)
            # 25% chance strip internal periods to simulate unpunctuated ASR
            unpunct = rng.random() < 0.25
            if unpunct:
                buf = sep.join(c[2] if c[2] else c[0] for c in chosen)
            else:
                buf = sep.join(c[0] for c in chosen)
            gold_segs = [{"source": c[0], "translation": c[1]} for c in chosen]
            gold_rem = ""
            force = True

        elif ctype == "complete_plus_tail_false":
            k = rng.choice([1, 1, 2])
            chosen = rng.sample(pool, k + 1)
            done = chosen[:k]
            tail_src = make_incomplete_prefix(chosen[-1][0], src_lang, rng)
            buf = sep.join([c[0] for c in done] + [tail_src])
            gold_segs = [{"source": c[0], "translation": c[1]} for c in done]
            gold_rem = tail_src
            force = False

        elif ctype == "all_incomplete_false":
            c0 = rng.choice(pool)
            tail_src = make_incomplete_prefix(c0[0], src_lang, rng)
            buf = tail_src
            gold_segs = []
            gold_rem = tail_src
            force = False

        elif ctype == "ctx_non_repeat":
            chosen = rng.sample(pool, 3)
            ctx = [
                {"who": "them", "text": chosen[0][0], "tr": chosen[0][1]},
                {"who": "me", "text": chosen[1][0], "tr": chosen[1][1]},
            ]
            last_ctx_text = chosen[1][0]
            s_cur, t_cur, _ = chosen[2]
            force = rng.random() < 0.7
            if force:
                buf = s_cur
                gold_segs = [{"source": s_cur, "translation": t_cur}]
                gold_rem = ""
            else:
                c_next = rng.choice(pool)
                tail_src = make_incomplete_prefix(c_next[0], src_lang, rng)
                buf = f"{s_cur}{sep}{tail_src}"
                gold_segs = [{"source": s_cur, "translation": t_cur}]
                gold_rem = tail_src

        else:  # mild_asr_typo
            c0, c1 = rng.sample(pool, 2)
            s0, t0 = c0[0], c0[1]
            noisy_s0 = s0
            typos = ASR_TYPOS_EN if is_en_src else ASR_TYPOS_ZH
            for clean_w, bad_w in typos:
                if clean_w in noisy_s0:
                    noisy_s0 = noisy_s0.replace(clean_w, bad_w, 1)
                    break
            buf = f"{noisy_s0}{sep}{c1[0]}"
            gold_segs = [{"source": s0, "translation": t0}, {"source": c1[0], "translation": c1[1]}]
            gold_rem = ""
            force = True

        gold_json = json.dumps({"segments": gold_segs, "remainder": gold_rem}, ensure_ascii=False)
        out.append({
            "id": f"pseg-{seed}-{idx:05d}",
            "caseType": ctype,
            "sourceLang": src_lang,
            "targetLang": tgt_lang,
            "srcName": src_name,
            "dstName": dst_name,
            "templateLang": tmpl_lang,
            "buffer": buf,
            "force": force,
            "context": ctx,
            "lastContextText": last_ctx_text,
            "gold_segments": gold_segs,
            "gold_remainder": gold_rem,
            "gold_json": gold_json,
        })
    return out


class MetricXOracle:
    """In-GPU Apache-2.0 MetricX-24-Large-QE scorer (~2.4 GB VRAM, ~84 pairs/s on L4).
    Uses DirectSpmTokenizer (BEL-411 pattern) to avoid protobuf gencode issues on Colab Python 3.13.
    """

    def __init__(self, device: torch.device):
        self.device = device
        self.extra_id_10 = 250089
        sp_path = hf_hub_download(repo_id="google/mt5-xl", filename="spiece.model")
        self.sp = spm.SentencePieceProcessor()
        self.sp.Load(sp_path)
        self.pad_id = int(self.sp.pad_id()) if self.sp.pad_id() >= 0 else 0
        self.model = MT5ForConditionalGeneration.from_pretrained(
            "google/metricx-24-hybrid-large-v2p6-bfloat16",
            torch_dtype=torch.bfloat16,
        ).to(device).eval()
        for p in self.model.parameters():
            p.requires_grad = False

    def encode_no_eos(self, text: str) -> list[int]:
        ids = self.sp.EncodeAsIds(text)[:1023]
        return ids or [0]

    def score_batch(self, pairs: list[tuple[str, str]], batch_size: int = 16) -> list[float]:
        if not pairs:
            return []
        encoded = [self.encode_no_eos(f"source: {s} candidate: {h}") for s, h in pairs]
        scores = [25.0] * len(pairs)
        order = sorted(range(len(encoded)), key=lambda i: len(encoded[i]))
        for start in range(0, len(order), batch_size):
            idxs = order[start : start + batch_size]
            seqs = [encoded[i] for i in idxs]
            mx = max(len(x) for x in seqs)
            inp = torch.full((len(seqs), mx), self.pad_id, dtype=torch.long, device=self.device)
            mask = torch.zeros((len(seqs), mx), dtype=torch.long, device=self.device)
            for row_i, seq in enumerate(seqs):
                inp[row_i, : len(seq)] = torch.tensor(seq, dtype=torch.long)
                mask[row_i, : len(seq)] = 1
            dec = torch.zeros((len(seqs), 1), dtype=torch.long, device=self.device)
            with torch.inference_mode():
                out = self.model(input_ids=inp, attention_mask=mask, decoder_input_ids=dec, use_cache=False)
                preds = torch.clamp(out.logits[:, 0, self.extra_id_10].float(), 0.0, 25.0).cpu().tolist()
            for i, sc in zip(idxs, preds):
                scores[i] = float(sc)
        return scores


def format_chat(tok: Any, messages: list[dict[str, str]], add_gen: bool = True) -> str:
    try:
        return tok.apply_chat_template(messages, tokenize=False, add_generation_prompt=add_gen, enable_thinking=False)
    except TypeError:
        return tok.apply_chat_template(messages, tokenize=False, add_generation_prompt=add_gen)


def run_sft(
    model: Any,
    tok: Any,
    train_samples: list[dict[str, Any]],
    epochs: int,
    device: torch.device,
    lr: float = 2e-4,
    batch_size: int = 4,
    grad_accum: int = 8,
) -> list[dict[str, float]]:
    """Masked assistant-only SFT with cosine LR schedule in BF16."""
    model.train()
    model.gradient_checkpointing_enable()
    opt = torch.optim.AdamW([p for p in model.parameters() if p.requires_grad], lr=lr, weight_decay=0.01)

    encoded: list[tuple[list[int], list[int]]] = []
    for s in train_samples:
        msgs = render_pseg_messages(s)
        prompt_str = format_chat(tok, msgs, add_gen=True)
        full_str = prompt_str + s["gold_json"] + tok.eos_token
        p_ids = tok.encode(prompt_str, add_special_tokens=False)
        f_ids = tok.encode(full_str, add_special_tokens=False)
        if len(f_ids) > 768 or len(f_ids) <= len(p_ids) + 2:
            continue
        labels = [-100] * len(p_ids) + f_ids[len(p_ids) :]
        encoded.append((f_ids, labels))

    total_opt_steps = max(1, (len(encoded) * epochs) // (batch_size * grad_accum))
    sched = torch.optim.lr_scheduler.CosineAnnealingLR(opt, T_max=total_opt_steps, eta_min=lr * 0.05)
    print(f"[SFT] valid_samples={len(encoded)}, epochs={epochs}, opt_steps={total_opt_steps}", flush=True)

    history: list[dict[str, float]] = []
    rng = random.Random(123)
    opt_step = 0
    t0 = time.perf_counter()

    for ep in range(epochs):
        rng.shuffle(encoded)
        opt.zero_grad(set_to_none=True)
        running_loss = 0.0
        n_batches = 0
        for start in range(0, len(encoded), batch_size):
            batch = encoded[start : start + batch_size]
            mx = max(len(x[0]) for x in batch)
            inp = torch.full((len(batch), mx), tok.pad_token_id, dtype=torch.long, device=device)
            mask = torch.zeros((len(batch), mx), dtype=torch.long, device=device)
            lbl = torch.full((len(batch), mx), -100, dtype=torch.long, device=device)
            for i, (ids, lb) in enumerate(batch):
                inp[i, : len(ids)] = torch.tensor(ids, dtype=torch.long)
                mask[i, : len(ids)] = 1
                lbl[i, : len(lb)] = torch.tensor(lb, dtype=torch.long)
            with torch.amp.autocast("cuda", dtype=torch.bfloat16):
                out = model(input_ids=inp, attention_mask=mask, labels=lbl, use_cache=False)
                loss = out.loss / grad_accum
            loss.backward()
            running_loss += float(out.loss.item())
            n_batches += 1

            if n_batches % grad_accum == 0 or start + batch_size >= len(encoded):
                torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0)
                opt.step()
                sched.step()
                opt.zero_grad(set_to_none=True)
                opt_step += 1
                if opt_step % 40 == 0 or opt_step == total_opt_steps:
                    avg_l = running_loss / max(1, n_batches)
                    print(f"  [SFT] ep={ep+1} step={opt_step}/{total_opt_steps} loss={avg_l:.4f} ({time.perf_counter()-t0:.1f}s)", flush=True)
                    history.append({"epoch": ep + 1, "step": opt_step, "loss": round(avg_l, 4)})
                    running_loss = 0.0
                    n_batches = 0

    model.gradient_checkpointing_disable()
    return history


def sequence_token_logprobs(model: Any, full_ids: torch.Tensor, attn_mask: torch.Tensor, prompt_len: int) -> torch.Tensor:
    """Compute per-token log probabilities for completion tokens [prompt_len .. T-1] using memory-efficient CE."""
    out = model(input_ids=full_ids, attention_mask=attn_mask, use_cache=False)
    logits = out.logits[:, prompt_len - 1 : -1, :].float()
    targets = full_ids[:, prompt_len:]
    b, t, v = logits.shape
    return -F.cross_entropy(logits.reshape(b * t, v), targets.reshape(b * t), reduction="none").reshape(b, t)


def sequence_token_logprobs_batched(model: Any, full_ids: torch.Tensor, attn_mask: torch.Tensor, prompt_len: int, mb: int = 4) -> torch.Tensor:
    chunks = []
    for m0 in range(0, full_ids.shape[0], mb):
        m1 = min(full_ids.shape[0], m0 + mb)
        chunks.append(sequence_token_logprobs(model, full_ids[m0:m1], attn_mask[m0:m1], prompt_len))
    return torch.cat(chunks, dim=0)


def run_grpo(
    model: Any,
    tok: Any,
    prompts_pool: list[dict[str, Any]],
    steps: int,
    group_size: int,
    device: torch.device,
    oracle: MetricXOracle | None = None,
    use_metricx: bool = False,
    arm_name: str = "arm_a",
    lr: float = 1.5e-5,
    kl_beta: float = 0.04,
    clip_eps: float = 0.2,
) -> list[dict[str, Any]]:
    """Self-contained PyTorch + PEFT GRPO trainer (zero reference VRAM via disable_adapter())."""
    opt = torch.optim.AdamW([p for p in model.parameters() if p.requires_grad], lr=lr, weight_decay=0.01)
    sched = torch.optim.lr_scheduler.CosineAnnealingLR(opt, T_max=max(1, steps), eta_min=lr * 0.1)
    rng = random.Random(2026 if not use_metricx else 2027)
    history: list[dict[str, Any]] = []
    t0 = time.perf_counter()

    # Keep a frozen SFT snapshot of LoRA weights on CPU as KL anchor so GRPO doesn't drift off SFT
    sft_ref_state = {k: v.detach().cpu().clone() for k, v in model.state_dict().items() if "lora_" in k}

    def compute_sft_ref_logprobs(full_ids: torch.Tensor, attn_mask: torch.Tensor, p_len: int) -> torch.Tensor:
        cur = {k: v.detach().clone() for k, v in model.state_dict().items() if "lora_" in k}
        with torch.no_grad():
            model.load_state_dict(sft_ref_state, strict=False)
            ref_lp = sequence_token_logprobs_batched(model, full_ids, attn_mask, p_len, mb=4).detach()
            model.load_state_dict(cur, strict=False)
        return ref_lp

    prompts_per_step = 2
    for step in range(1, steps + 1):
        batch_samples = [rng.choice(prompts_pool) for _ in range(prompts_per_step)]
        prompt_strs = [format_chat(tok, render_pseg_messages(s), add_gen=True) for s in batch_samples]

        # Repeat each prompt G times for vectorized rollout generation
        rep_prompts: list[str] = []
        rep_samples: list[dict[str, Any]] = []
        for ps, s in zip(prompt_strs, batch_samples):
            rep_prompts.extend([ps] * group_size)
            rep_samples.extend([s] * group_size)

        model.eval()
        tok.padding_side = "left"
        enc = tok(rep_prompts, return_tensors="pt", padding=True, truncation=True, max_length=512).to(device)
        p_len = enc["input_ids"].shape[1]
        with torch.no_grad():
            gen = model.generate(
                **enc,
                max_new_tokens=280,
                do_sample=True,
                temperature=0.80,
                top_p=0.95,
                pad_token_id=tok.pad_token_id,
                eos_token_id=tok.eos_token_id,
            ).clone()

        comp_ids = gen[:, p_len:]
        raw_texts = [tok.decode(comp_ids[i], skip_special_tokens=True).strip() for i in range(len(rep_samples))]

        # Optional batched MetricX scoring for Arm B
        mx_errors: list[float | None] = [None] * len(rep_samples)
        if use_metricx and oracle is not None:
            mx_pairs: list[tuple[str, str]] = []
            mx_indices: list[int] = []
            for idx, (rt, s) in enumerate(zip(raw_texts, rep_samples)):
                parsed = PR.parse_seg_reply(rt, buffer=s["buffer"])
                if parsed["ok"] and parsed["segments"]:
                    sep = " " if s["targetLang"] == "en" else ""
                    tr = sep.join(x["translation"] for x in parsed["segments"]).strip()
                    src_g = (" " if s["sourceLang"] == "en" else "").join(x["source"] for x in s["gold_segments"]).strip()
                    if tr and src_g:
                        mx_pairs.append((src_g, tr))
                        mx_indices.append(idx)
            if mx_pairs:
                mx_vals = oracle.score_batch(mx_pairs, batch_size=16)
                for i, v in zip(mx_indices, mx_vals):
                    mx_errors[i] = v

        rewards: list[float] = []
        passes: list[bool] = []
        for idx, (rt, s) in enumerate(zip(raw_texts, rep_samples)):
            sc = PR.score_pseg_rollout(rt, s, metricx_error=mx_errors[idx], use_metricx=use_metricx)
            rewards.append(sc["reward"])
            passes.append(sc["contractPass"])

        # Group-relative advantages
        adv_list: list[float] = []
        nonzero_groups = 0
        for g_idx in range(prompts_per_step):
            grp = rewards[g_idx * group_size : (g_idx + 1) * group_size]
            mean_r = sum(grp) / len(grp)
            var_r = sum((x - mean_r) ** 2 for x in grp) / len(grp)
            std_r = math.sqrt(var_r)
            if std_r > 1e-4:
                nonzero_groups += 1
                adv_list.extend([(x - mean_r) / (std_r + 1e-4) for x in grp])
            else:
                adv_list.extend([0.0] * len(grp))

        if nonzero_groups == 0:
            sched.step()
            if step % 20 == 0:
                print(f"  [{arm_name}] step={step}/{steps} zero-var mean_r={sum(rewards)/len(rewards):.3f} pass={100*sum(passes)/len(passes):.1f}%", flush=True)
            continue

        # Build completion mask (include first EOS token, mask subsequent padding)
        comp_mask = torch.zeros_like(comp_ids, dtype=torch.float32)
        for i in range(comp_ids.shape[0]):
            eos_pos = (comp_ids[i] == tok.eos_token_id).nonzero(as_tuple=False)
            end_i = int(eos_pos[0].item()) + 1 if len(eos_pos) > 0 else comp_ids.shape[1]
            comp_mask[i, :end_i] = 1.0
        full_mask = torch.cat([enc["attention_mask"], (comp_mask > 0).long()], dim=1)

        with torch.no_grad():
            old_lp = sequence_token_logprobs_batched(model, gen, full_mask, p_len, mb=4).detach()
            ref_lp = compute_sft_ref_logprobs(gen, full_mask, p_len)

        adv_t = torch.tensor(adv_list, dtype=torch.float32, device=device).unsqueeze(1)
        model.train()
        model.gradient_checkpointing_enable()
        opt.zero_grad(set_to_none=True)

        # Micro-batch over 4 rollouts at a time to stay safely under 12 GB VRAM
        mb = 4
        total_loss_val = 0.0
        total_kl_val = 0.0
        n_mb = (gen.shape[0] + mb - 1) // mb
        for m0 in range(0, gen.shape[0], mb):
            m1 = min(gen.shape[0], m0 + mb)
            with torch.amp.autocast("cuda", dtype=torch.bfloat16):
                new_lp = sequence_token_logprobs(model, gen[m0:m1], full_mask[m0:m1], p_len)
            ratio = torch.exp(torch.clamp(new_lp - old_lp[m0:m1], -10.0, 10.0))
            a_mb = adv_t[m0:m1]
            pg1 = -ratio * a_mb
            pg2 = -torch.clamp(ratio, 1.0 - clip_eps, 1.0 + clip_eps) * a_mb
            pg_loss = torch.maximum(pg1, pg2)
            diff_ref = torch.clamp(ref_lp[m0:m1] - new_lp, -10.0, 10.0)
            kl = torch.exp(diff_ref) - diff_ref - 1.0
            msk = comp_mask[m0:m1]
            denom = msk.sum().clamp(min=1.0)
            loss = ((pg_loss + kl_beta * kl) * msk).sum() / denom / n_mb
            loss.backward()
            total_loss_val += float(loss.item()) * n_mb
            total_kl_val += float((kl * msk).sum().item() / denom.item()) / n_mb

        torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0)
        opt.step()
        sched.step()
        model.gradient_checkpointing_disable()

        mean_r = sum(rewards) / len(rewards)
        pass_pct = 100.0 * sum(passes) / len(passes)
        if step % 20 == 0 or step == 1 or step == steps:
            print(
                f"  [{arm_name}] step={step:3d}/{steps} mean_r={mean_r:.4f} pass={pass_pct:5.1f}% "
                f"kl={total_kl_val:.4f} loss={total_loss_val:.4f} ({time.perf_counter()-t0:.1f}s)",
                flush=True,
            )
            history.append({
                "step": step,
                "meanReward": round(mean_r, 4),
                "contractPassPct": round(pass_pct, 2),
                "kl": round(total_kl_val, 4),
            })

    return history


def eval_pseg_suite(
    model: Any,
    tok: Any,
    samples: list[dict[str, Any]],
    oracle: MetricXOracle,
    device: torch.device,
    repeats: int = 1,
    temperature: float = 0.0,
    tag: str = "eval",
) -> dict[str, Any]:
    model.eval()
    tok.padding_side = "left"
    expanded: list[tuple[int, dict[str, Any]]] = []
    for s in samples:
        for r in range(repeats):
            expanded.append((r + 1, s))

    prompts = [format_chat(tok, render_pseg_messages(s), add_gen=True) for _, s in expanded]
    raw_outs: list[str] = []
    bs = 12
    t0 = time.perf_counter()
    for start in range(0, len(prompts), bs):
        enc = tok(prompts[start : start + bs], return_tensors="pt", padding=True, truncation=True, max_length=640).to(device)
        p_len = enc["input_ids"].shape[1]
        with torch.inference_mode():
            gen = model.generate(
                **enc,
                max_new_tokens=384,
                do_sample=(temperature > 0.0),
                temperature=temperature if temperature > 0.0 else None,
                pad_token_id=tok.pad_token_id,
                eos_token_id=tok.eos_token_id,
            )
        for i in range(gen.shape[0]):
            raw_outs.append(tok.decode(gen[i][p_len:], skip_special_tokens=True).strip())
    elapsed = round(time.perf_counter() - t0, 2)

    records: list[dict[str, Any]] = []
    mx_pairs: list[tuple[str, str]] = []
    mx_idxs: list[int] = []
    for idx, ((rep, s), raw) in enumerate(zip(expanded, raw_outs)):
        sc = PR.score_pseg_rollout(raw, s, use_metricx=False)
        rec = {
            "id": s["id"],
            "rep": rep,
            "caseType": s.get("caseType", s.get("bucket", "")),
            "force": s["force"],
            "sourceLang": s["sourceLang"],
            "targetLang": s["targetLang"],
            "buffer": s["buffer"],
            "raw": raw,
            "formatOk": sc["formatOk"],
            "contractPass": sc["contractPass"],
            "reward": sc["reward"],
            "cleanJson": sc.get("cleanJson", False),
            "hasThink": sc.get("hasThink", False),
            "joinedTranslation": sc.get("joinedTranslation", ""),
            "remainder": sc.get("remainder", ""),
            "components": sc["components"],
        }
        records.append(rec)
        # Score translation quality against authoritative completed source
        auth_src = s.get("authoritativeSource") or (
            (" " if s["sourceLang"] == "en" else "").join(x["source"] for x in s.get("gold_segments", [])).strip()
        )
        if sc["formatOk"] and sc.get("joinedTranslation") and auth_src:
            mx_pairs.append((auth_src, sc["joinedTranslation"]))
            mx_idxs.append(idx)

    if mx_pairs:
        mx_vals = oracle.score_batch(mx_pairs, batch_size=16)
        for idx, v in zip(mx_idxs, mx_vals):
            records[idx]["metricx"] = round(v, 4)

    n = len(records)
    fmt_ok = sum(1 for r in records if r["formatOk"])
    c_pass = sum(1 for r in records if r["contractPass"])
    clean_j = sum(1 for r in records if r["cleanJson"])
    thinks = sum(1 for r in records if r["hasThink"])
    mxs = [r["metricx"] for r in records if "metricx" in r]
    mx_pass = sum(1 for r in records if r["contractPass"] and r.get("metricx", 25.0) < 3.55)
    # Also compute per-case breakdown
    by_case: dict[str, dict[str, Any]] = {}
    for r in records:
        ct = r["caseType"]
        by_case.setdefault(ct, {"n": 0, "pass": 0, "mxs": []})
        by_case[ct]["n"] += 1
        if r["contractPass"]:
            by_case[ct]["pass"] += 1
        if "metricx" in r:
            by_case[ct]["mxs"].append(r["metricx"])
    by_case_summary = {
        k: {
            "n": v["n"],
            "contractPassPct": round(100.0 * v["pass"] / max(1, v["n"]), 2),
            "meanMetricX": round(sum(v["mxs"]) / len(v["mxs"]), 3) if v["mxs"] else None,
        }
        for k, v in by_case.items()
    }

    summary = {
        "tag": tag,
        "calls": n,
        "elapsedSec": elapsed,
        "formatOkPct": round(100.0 * fmt_ok / max(1, n), 2),
        "contractPassPct": round(100.0 * c_pass / max(1, n), 2),
        "cleanJsonPct": round(100.0 * clean_j / max(1, n), 2),
        "thinkLeakCount": thinks,
        "meanMetricX": round(sum(mxs) / len(mxs), 4) if mxs else None,
        "jointContractAndMetricXPassPct": round(100.0 * mx_pass / max(1, n), 2),
        "byCase": by_case_summary,
    }
    print(
        f"[EVAL {tag}] fmt={summary['formatOkPct']}% contract={summary['contractPassPct']}% "
        f"cleanJson={summary['cleanJsonPct']}% MX={summary['meanMetricX']} joint(MX<3.55)={summary['jointContractAndMetricXPassPct']}%",
        flush=True,
    )
    return {"summary": summary, "records": records}


def load_m2_pseg_items() -> tuple[list[dict[str, Any]], set[str], set[str]]:
    ds = json.loads(M2_PATH.read_text(encoding="utf-8"))
    exclude_ids: set[str] = set()
    exclude_norms: set[str] = set()
    pseg_items: list[dict[str, Any]] = []
    for it in ds["items"]:
        exclude_norms.add(PR.norm_dup_text(it["authoritativeSource"]))
        exclude_norms.add(PR.norm_dup_text(it["inputText"]))
        prov = it.get("provenance") or {}
        for sid in prov.get("sentenceIds") or []:
            exclude_ids.add(str(sid).split("-")[0])
        if prov.get("sentenceId"):
            exclude_ids.add(str(prov["sentenceId"]))
        if it["contract"] == "P_SEG_PROMPT":
            pseg_items.append({
                "id": it["id"],
                "caseType": it["bucket"],
                "sourceLang": it["sourceLang"],
                "targetLang": it["targetLang"],
                "srcName": it["srcName"],
                "dstName": it["dstName"],
                "templateLang": "en",
                "buffer": it["inputText"],
                "force": bool(it["force"]),
                "context": [],
                "lastContextText": "",
                "authoritativeSource": it["authoritativeSource"],
                "gold_segments": [{"source": it["authoritativeSource"], "translation": ""}],
                "gold_remainder": it.get("incompleteTail", ""),
            })
    print(f"[M2] loaded {len(pseg_items)} frozen P_SEG_PROMPT items; excluded {len(exclude_ids)} FLEURS IDs", flush=True)
    return pseg_items, exclude_ids, exclude_norms


def main() -> None:
    seed_all(42)
    t_all = time.perf_counter()
    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    gpu_name = torch.cuda.get_device_name(0) if device.type == "cuda" else "CPU"
    vram_gb = round(torch.cuda.get_device_properties(0).total_memory / (1024 ** 3), 2) if device.type == "cuda" else 0.0
    print(f"=== BEL-416 P_SEG RLVR Closed-Loop ({BASE_MODEL}) on {gpu_name} ({vram_gb} GB) ===", flush=True)

    m2_pseg, excl_ids, excl_norms = load_m2_pseg_items()
    train_pairs = load_fleurs_parallel("train", excl_ids, excl_norms)
    dev_pairs = load_fleurs_parallel("dev", excl_ids, excl_norms)

    sft_data = synthesize_pseg_episodes(train_pairs, SFT_SAMPLES, seed=1001, include_cc0_hard=True)
    grpo_pool = synthesize_pseg_episodes(train_pairs, 1200, seed=2002, include_cc0_hard=True)
    stress60 = synthesize_pseg_episodes(dev_pairs, 60, seed=9009, include_cc0_hard=True)

    # Save frozen Stress-60 for local Node parity verification
    (OUT_DIR / "pseg_stress60.json").write_text(json.dumps(stress60, indent=2, ensure_ascii=False), encoding="utf-8")

    # Load MetricX-24-Large-QE oracle once (~2.4 GB VRAM)
    oracle = MetricXOracle(device)

    tok = AutoTokenizer.from_pretrained(BASE_MODEL, trust_remote_code=True)
    if tok.pad_token_id is None:
        tok.pad_token = tok.eos_token
    tok.padding_side = "left"

    base_model = AutoModelForCausalLM.from_pretrained(
        BASE_MODEL,
        torch_dtype=torch.bfloat16,
        trust_remote_code=True,
    ).to(device)

    results: dict[str, Any] = {
        "schema": "belliedmonkey.bel416-pseg-rlvr.v1",
        "timestampUtc": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "baseModel": BASE_MODEL,
        "license": "Apache-2.0",
        "gpuName": gpu_name,
        "gpuVramGb": vram_gb,
        "dataCounts": {"fleursTrainPairs": len(train_pairs), "fleursDevPairs": len(dev_pairs), "sft": len(sft_data), "grpoPool": len(grpo_pool), "stress60": len(stress60), "m2Pseg": len(m2_pseg)},
        "stages": {},
    }

    # 1. Zero-shot baseline
    print("\n--- Stage 0: Zero-Shot Baseline ---", flush=True)
    results["stages"]["zero_shot"] = {
        "m2_greedy": eval_pseg_suite(base_model, tok, m2_pseg, oracle, device, repeats=1, temperature=0.0, tag="zs-m2-greedy"),
        "m2_n3": eval_pseg_suite(base_model, tok, m2_pseg, oracle, device, repeats=3, temperature=0.3, tag="zs-m2-n3"),
        "stress60": eval_pseg_suite(base_model, tok, stress60, oracle, device, repeats=1, temperature=0.0, tag="zs-stress60"),
    }

    # 2. Stage 1: SFT (LoRA r=32, alpha=64 on all linear layers)
    print("\n--- Stage 1: LoRA SFT ---", flush=True)
    oracle.model.to("cpu")
    torch.cuda.empty_cache()
    lora_cfg = LoraConfig(
        r=32,
        lora_alpha=64,
        lora_dropout=0.05,
        bias="none",
        task_type="CAUSAL_LM",
        target_modules=["q_proj", "k_proj", "v_proj", "o_proj", "gate_proj", "up_proj", "down_proj"],
    )
    peft_model = get_peft_model(base_model, lora_cfg)
    peft_model.print_trainable_parameters()
    sft_hist = run_sft(peft_model, tok, sft_data, epochs=SFT_EPOCHS, device=device)

    sft_lora_state = {k: v.detach().cpu().clone() for k, v in peft_model.state_dict().items() if "lora_" in k}
    sft_ckpt_dir = OUT_DIR / "sft_lora_ckpt"
    peft_model.save_pretrained(sft_ckpt_dir)
    oracle.model.to(device)
    results["stages"]["sft"] = {
        "trainHistory": sft_hist,
        "m2_greedy": eval_pseg_suite(peft_model, tok, m2_pseg, oracle, device, repeats=1, temperature=0.0, tag="sft-m2-greedy"),
        "m2_n3": eval_pseg_suite(peft_model, tok, m2_pseg, oracle, device, repeats=3, temperature=0.3, tag="sft-m2-n3"),
        "stress60": eval_pseg_suite(peft_model, tok, stress60, oracle, device, repeats=1, temperature=0.0, tag="sft-stress60"),
    }
    (OUT_DIR / "pseg_results_partial.json").write_text(json.dumps(results, indent=2, ensure_ascii=False), encoding="utf-8")

    # 3. Stage 2 Arm A: Pure Deterministic RLVR (GRPO without MetricX)
    print("\n--- Stage 2 Arm A: GRPO Pure Deterministic RLVR ---", flush=True)
    oracle.model.to("cpu")
    torch.cuda.empty_cache()
    grpo_a_hist = run_grpo(
        peft_model, tok, grpo_pool, steps=GRPO_STEPS, group_size=GRPO_G, device=device,
        oracle=None, use_metricx=False, arm_name="grpo-arm-a",
    )
    arm_a_state = {k: v.detach().cpu().clone() for k, v in peft_model.state_dict().items() if "lora_" in k}
    oracle.model.to(device)
    results["stages"]["grpo_arm_a"] = {
        "trainHistory": grpo_a_hist,
        "m2_greedy": eval_pseg_suite(peft_model, tok, m2_pseg, oracle, device, repeats=1, temperature=0.0, tag="grpoA-m2-greedy"),
        "m2_n3": eval_pseg_suite(peft_model, tok, m2_pseg, oracle, device, repeats=3, temperature=0.3, tag="grpoA-m2-n3"),
        "stress60": eval_pseg_suite(peft_model, tok, stress60, oracle, device, repeats=1, temperature=0.0, tag="grpoA-stress60"),
    }
    (OUT_DIR / "pseg_results_partial.json").write_text(json.dumps(results, indent=2, ensure_ascii=False), encoding="utf-8")

    # 4. Stage 2 Arm B: Deterministic RLVR + In-GPU MetricX-24-Large-QE (from same SFT checkpoint!)
    print("\n--- Stage 2 Arm B: GRPO Deterministic RLVR + MetricX-24-Large-QE ---", flush=True)
    peft_model.load_state_dict(sft_lora_state, strict=False)
    grpo_b_hist = run_grpo(
        peft_model, tok, grpo_pool, steps=GRPO_STEPS, group_size=GRPO_G, device=device,
        oracle=oracle, use_metricx=True, arm_name="grpo-arm-b",
    )
    arm_b_state = {k: v.detach().cpu().clone() for k, v in peft_model.state_dict().items() if "lora_" in k}
    results["stages"]["grpo_arm_b"] = {
        "trainHistory": grpo_b_hist,
        "m2_greedy": eval_pseg_suite(peft_model, tok, m2_pseg, oracle, device, repeats=1, temperature=0.0, tag="grpoB-m2-greedy"),
        "m2_n3": eval_pseg_suite(peft_model, tok, m2_pseg, oracle, device, repeats=3, temperature=0.3, tag="grpoB-m2-n3"),
        "stress60": eval_pseg_suite(peft_model, tok, stress60, oracle, device, repeats=1, temperature=0.0, tag="grpoB-stress60"),
    }

    # Pick winner by Stress-60 jointContractAndMetricXPassPct (tie-break: contractPassPct, then lower MetricX)
    candidates = [
        ("sft", sft_lora_state),
        ("grpo_arm_a", arm_a_state),
        ("grpo_arm_b", arm_b_state),
    ]
    def rank_key(name: str) -> tuple[float, float, float]:
        s60 = results["stages"][name]["stress60"]["summary"]
        return (
            float(s60["jointContractAndMetricXPassPct"]),
            float(s60["contractPassPct"]),
            -float(s60["meanMetricX"] or 25.0),
        )
    winner_name, winner_state = max(candidates, key=lambda kv: rank_key(kv[0]))
    results["winner"] = winner_name
    results["totalElapsedSec"] = round(time.perf_counter() - t_all, 2)

    # Save compact LoRA adapter of winner (~40 MB) AND full results JSON
    peft_model.load_state_dict(winner_state, strict=False)
    adapter_dir = OUT_DIR / f"winner_{winner_name}_lora"
    peft_model.save_pretrained(adapter_dir)
    tok.save_pretrained(adapter_dir)
    print(f"Saved winning LoRA adapter ({winner_name}) to {adapter_dir}", flush=True)

    # Also save SFT / Arm A / Arm B summary table
    out_json = OUT_DIR / "pseg_results.json"
    out_json.write_text(json.dumps(results, indent=2, ensure_ascii=False), encoding="utf-8")
    print(f"\n=== BEL-416 P_SEG COMPLETE ({results['totalElapsedSec']}s) · WINNER={winner_name} ===", flush=True)
    for st in ["zero_shot", "sft", "grpo_arm_a", "grpo_arm_b"]:
        m2s = results["stages"][st]["m2_n3"]["summary"]
        s60 = results["stages"][st]["stress60"]["summary"]
        print(
            f"  {st:12s} | M2(N=3): fmt={m2s['formatOkPct']:5.1f}% contract={m2s['contractPassPct']:5.1f}% MX={m2s['meanMetricX']} | "
            f"Stress60: fmt={s60['formatOkPct']:5.1f}% contract={s60['contractPassPct']:5.1f}% MX={s60['meanMetricX']} joint={s60['jointContractAndMetricXPassPct']:5.1f}%"
        )


if __name__ == "__main__":
    main()
