#!/usr/bin/env python3
"""BEL-416 Track B: Qwen3-0.6B & Qwen3-1.7B (Apache-2.0) BM-Learn L1.2 AI Sentence Notes SFT + GRPO (RLVR).

Commercial-clean & zero-leakage provenance:
  - Student bases: Qwen/Qwen3-0.6B & Qwen/Qwen3-1.7B (Apache-2.0, enable_thinking=False)
  - Open teacher: Qwen/Qwen3-8B (Apache-2.0, enable_thinking=False) filtered programmatically to
                  100% strict-verbatim, schema-complete cards (ZERO Gemini / closed-API output!)
  - Corpora: google/fleurs train+dev (en_us, ja_jp, cmn_hans_cn; CC-BY-4.0), strictly excluding
             every sentence in eval/bench/datasets/learn-public-v1.json (zero leakage)
  - Frozen Benchmark: exact 24 noteSentences of BM-Bench L1.2 (learn-public-v1.json, 8 EN->ZH,
                      8 JA->ZH, 8 ZH->EN including 6 Safari `lang="und"` traps) + 90-card dev set.
"""

from __future__ import annotations

import csv
import gc
import json
import math
import os
import pathlib
import random
import sys
import time
from typing import Any

import torch
import torch.nn.functional as F
from huggingface_hub import hf_hub_download
from peft import LoraConfig, get_peft_model
from transformers import AutoModelForCausalLM, AutoTokenizer

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
import l12_reward as LR

LEARN_DS_PATH = pathlib.Path(os.environ.get("BEL416_LEARN_DS", "/content/learn-public-v1.json"))
OUT_DIR = pathlib.Path(os.environ.get("BEL416_L12_OUT", "/content/bel416_l12_out"))
OUT_DIR.mkdir(parents=True, exist_ok=True)

TEACHER_MODEL = os.environ.get("BEL416_L12_TEACHER", "Qwen/Qwen3-8B")
STUDENTS = [x.strip() for x in os.environ.get("BEL416_L12_STUDENTS", "Qwen/Qwen3-0.6B,Qwen/Qwen3-1.7B").split(",") if x.strip()]
TEACHER_N_PER_LANG = int(os.environ.get("BEL416_L12_TEACHER_PER_LANG", "360"))
SFT_EPOCHS = int(os.environ.get("BEL416_L12_SFT_EPOCHS", "3"))
GRPO_STEPS = int(os.environ.get("BEL416_L12_GRPO_STEPS", "80"))
GRPO_G = int(os.environ.get("BEL416_L12_GRPO_G", "8"))


def seed_all(seed: int = 42) -> None:
    random.seed(seed)
    torch.manual_seed(seed)
    if torch.cuda.is_available():
        torch.cuda.manual_seed_all(seed)


def format_chat(tok: Any, messages: list[dict[str, str]], add_gen: bool = True) -> str:
    try:
        return tok.apply_chat_template(messages, tokenize=False, add_generation_prompt=add_gen, enable_thinking=False)
    except TypeError:
        return tok.apply_chat_template(messages, tokenize=False, add_generation_prompt=add_gen)


def render_l12_messages(item: dict[str, Any]) -> list[dict[str, str]]:
    lang_tag = "und" if item.get("simulateUnd") else (item.get("lang") or "und")
    return [
        {"role": "system", "content": LR.build_l12_system_prompt(item.get("explainLang") or "zh-CN")},
        {"role": "user", "content": LR.build_l12_user_prompt(item["text"], item["tr"], lang_tag)},
    ]


def load_fleurs_triplets(split: str, exclude_texts: set[str]) -> dict[str, list[dict[str, Any]]]:
    """Load EN->ZH, JA->ZH, ZH->EN aligned pairs from FLEURS train/dev TSV (CC-BY-4.0)."""
    files = {
        "en": hf_hub_download("google/fleurs", f"data/en_us/{split}.tsv", repo_type="dataset"),
        "ja": hf_hub_download("google/fleurs", f"data/ja_jp/{split}.tsv", repo_type="dataset"),
        "zh": hf_hub_download("google/fleurs", f"data/cmn_hans_cn/{split}.tsv", repo_type="dataset"),
    }
    maps: dict[str, dict[str, str]] = {}
    for k, p in files.items():
        m: dict[str, str] = {}
        with open(p, encoding="utf-8") as f:
            for row in csv.reader(f, delimiter="\t"):
                if len(row) >= 3 and row[0].strip() and row[2].strip() and row[0].strip() not in m:
                    m[row[0].strip()] = row[2].strip()
        maps[k] = m

    rng = random.Random(f"l12-{split}-2026")
    out: dict[str, list[dict[str, Any]]] = {"en": [], "ja": [], "zh": []}

    for sid in sorted(maps["en"].keys()):
        en_t = maps["en"].get(sid, "")
        zh_t = maps["zh"].get(sid, "")
        ja_t = maps["ja"].get(sid, "")
        if en_t and zh_t and en_t.lower() not in exclude_texts and zh_t.lower() not in exclude_texts:
            if 45 <= len(en_t) <= 200 and 15 <= len(zh_t) <= 130:
                out["en"].append({
                    "id": f"fl-{split}-en-{sid}",
                    "lang": "en",
                    "simulateUnd": rng.random() < 0.25,
                    "targetLang": "zh-CN",
                    "explainLang": "zh-CN",
                    "text": en_t,
                    "tr": zh_t,
                })
                out["zh"].append({
                    "id": f"fl-{split}-zh-{sid}",
                    "lang": "zh-CN",
                    "simulateUnd": rng.random() < 0.25,
                    "targetLang": "en",
                    "explainLang": "en",
                    "text": zh_t,
                    "tr": en_t,
                })
        if ja_t and zh_t and ja_t.lower() not in exclude_texts and zh_t.lower() not in exclude_texts:
            if 18 <= len(ja_t) <= 120 and 15 <= len(zh_t) <= 130:
                out["ja"].append({
                    "id": f"fl-{split}-ja-{sid}",
                    "lang": "ja",
                    "simulateUnd": rng.random() < 0.25,
                    "targetLang": "zh-CN",
                    "explainLang": "zh-CN",
                    "text": ja_t,
                    "tr": zh_t,
                })

    for k in out:
        rng.shuffle(out[k])
        print(f"[FLEURS {split}] L1.2 {k}: {len(out[k])} leak-free items", flush=True)
    return out


def generate_filtered_sft_seed(raw_pool: list[dict[str, Any]], device: torch.device) -> list[dict[str, Any]]:
    """Use Apache-2.0 Qwen3-8B teacher and keep ONLY 100% strict-verbatim, schema-complete gold cards."""
    cache_path = OUT_DIR / "teacher_sft_seed.json"
    if cache_path.exists():
        cached = json.loads(cache_path.read_text(encoding="utf-8"))
        print(f"[Teacher] Loaded cached {len(cached)} strict-verbatim gold SFT cards from {cache_path}", flush=True)
        return cached

    print(f"[Teacher] Loading Apache-2.0 {TEACHER_MODEL} to generate strict-filtered SFT seed ({len(raw_pool)} candidates)...", flush=True)
    t0 = time.perf_counter()
    tok = AutoTokenizer.from_pretrained(TEACHER_MODEL, trust_remote_code=True)
    if tok.pad_token_id is None:
        tok.pad_token = tok.eos_token
    tok.padding_side = "left"
    model = AutoModelForCausalLM.from_pretrained(
        TEACHER_MODEL,
        torch_dtype=torch.bfloat16,
        device_map="auto",
        trust_remote_code=True,
    ).eval()

    prompts = [format_chat(tok, render_l12_messages(it), add_gen=True) for it in raw_pool]
    gold_cards: list[dict[str, Any]] = []
    bs = 12
    for start in range(0, len(raw_pool), bs):
        batch_it = raw_pool[start : start + bs]
        enc = tok(prompts[start : start + bs], return_tensors="pt", padding=True, truncation=True, max_length=640).to(model.device)
        p_len = enc["input_ids"].shape[1]
        with torch.inference_mode():
            gen = model.generate(
                **enc,
                max_new_tokens=320,
                do_sample=False,
                pad_token_id=tok.pad_token_id,
                eos_token_id=tok.eos_token_id,
            )
        for i, it in enumerate(batch_it):
            raw = tok.decode(gen[i][p_len:], skip_special_tokens=True).strip()
            sc = LR.score_l12_rollout(raw, it)
            if sc["jsonOk"] and sc["schemaComplete"] and sc["strictVerbatimCard"] and not sc["wrongSide"] and sc["reward"] >= 0.85:
                clean_json = json.dumps(sc["parsed"], ensure_ascii=False)
                rec = dict(it)
                rec["gold_json"] = clean_json
                rec["teacherReward"] = sc["reward"]
                gold_cards.append(rec)
        if (start // bs) % 10 == 0 or start + bs >= len(raw_pool):
            print(f"  [Teacher] {min(start+bs, len(raw_pool))}/{len(raw_pool)} -> kept {len(gold_cards)} strict gold cards ({time.perf_counter()-t0:.1f}s)", flush=True)

    del model, tok
    gc.collect()
    if device.type == "cuda":
        torch.cuda.empty_cache()

    cache_path.write_text(json.dumps(gold_cards, indent=2, ensure_ascii=False), encoding="utf-8")
    print(f"[Teacher] DONE: {len(gold_cards)}/{len(raw_pool)} strict-verbatim gold cards ({100*len(gold_cards)/max(1,len(raw_pool)):.1f}% yield)", flush=True)
    return gold_cards


def run_sft_l12(model: Any, tok: Any, gold_cards: list[dict[str, Any]], epochs: int, device: torch.device, lr: float = 2e-4) -> list[dict[str, float]]:
    model.train()
    model.gradient_checkpointing_enable()
    opt = torch.optim.AdamW([p for p in model.parameters() if p.requires_grad], lr=lr, weight_decay=0.01)

    encoded: list[tuple[list[int], list[int]]] = []
    for it in gold_cards:
        p_str = format_chat(tok, render_l12_messages(it), add_gen=True)
        f_str = p_str + it["gold_json"] + tok.eos_token
        p_ids = tok.encode(p_str, add_special_tokens=False)
        f_ids = tok.encode(f_str, add_special_tokens=False)
        if len(f_ids) > 896 or len(f_ids) <= len(p_ids) + 2:
            continue
        encoded.append((f_ids, [-100] * len(p_ids) + f_ids[len(p_ids) :]))

    bs = 2
    ga = 8
    total_steps = max(1, (len(encoded) * epochs) // (bs * ga))
    sched = torch.optim.lr_scheduler.CosineAnnealingLR(opt, T_max=total_steps, eta_min=lr * 0.05)
    rng = random.Random(77)
    hist: list[dict[str, float]] = []
    opt_step = 0
    t0 = time.perf_counter()

    for ep in range(epochs):
        rng.shuffle(encoded)
        opt.zero_grad(set_to_none=True)
        run_loss = 0.0
        nb = 0
        for start in range(0, len(encoded), bs):
            batch = encoded[start : start + bs]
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
                loss = out.loss / ga
            loss.backward()
            run_loss += float(out.loss.item())
            nb += 1
            if nb % ga == 0 or start + bs >= len(encoded):
                torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0)
                opt.step()
                sched.step()
                opt.zero_grad(set_to_none=True)
                opt_step += 1
                if opt_step % 25 == 0 or opt_step == total_steps:
                    avg = run_loss / max(1, nb)
                    print(f"  [L1.2 SFT] ep={ep+1} step={opt_step}/{total_steps} loss={avg:.4f} ({time.perf_counter()-t0:.1f}s)", flush=True)
                    hist.append({"epoch": ep + 1, "step": opt_step, "loss": round(avg, 4)})
                    run_loss = 0.0
                    nb = 0

    model.gradient_checkpointing_disable()
    return hist


def seq_logprobs(model: Any, full_ids: torch.Tensor, attn_mask: torch.Tensor, p_len: int) -> torch.Tensor:
    out = model(input_ids=full_ids, attention_mask=attn_mask, use_cache=False)
    logits = out.logits[:, p_len - 1 : -1, :].float()
    targets = full_ids[:, p_len:]
    b, t, v = logits.shape
    return -F.cross_entropy(logits.reshape(b * t, v), targets.reshape(b * t), reduction="none").reshape(b, t)


def seq_logprobs_batched(model: Any, full_ids: torch.Tensor, attn_mask: torch.Tensor, p_len: int, mb: int = 4) -> torch.Tensor:
    chunks = []
    for m0 in range(0, full_ids.shape[0], mb):
        m1 = min(full_ids.shape[0], m0 + mb)
        chunks.append(seq_logprobs(model, full_ids[m0:m1], attn_mask[m0:m1], p_len))
    return torch.cat(chunks, dim=0)


def run_grpo_l12(
    model: Any,
    tok: Any,
    pool: list[dict[str, Any]],
    steps: int,
    group_size: int,
    device: torch.device,
    tag: str,
    lr: float = 1.2e-5,
    kl_beta: float = 0.04,
    clip_eps: float = 0.2,
) -> list[dict[str, Any]]:
    opt = torch.optim.AdamW([p for p in model.parameters() if p.requires_grad], lr=lr, weight_decay=0.01)
    sched = torch.optim.lr_scheduler.CosineAnnealingLR(opt, T_max=max(1, steps), eta_min=lr * 0.1)
    rng = random.Random(20261219)
    hist: list[dict[str, Any]] = []
    t0 = time.perf_counter()

    sft_ref_state = {k: v.detach().cpu().clone() for k, v in model.state_dict().items() if "lora_" in k}

    def compute_ref_lp(full_ids: torch.Tensor, attn_mask: torch.Tensor, p_len: int) -> torch.Tensor:
        cur = {k: v.detach().clone() for k, v in model.state_dict().items() if "lora_" in k}
        with torch.no_grad():
            model.load_state_dict(sft_ref_state, strict=False)
            ref_lp = seq_logprobs_batched(model, full_ids, attn_mask, p_len, mb=4).detach()
            model.load_state_dict(cur, strict=False)
        return ref_lp

    prompts_per_step = 2
    for step in range(1, steps + 1):
        batch_items = [rng.choice(pool) for _ in range(prompts_per_step)]
        rep_prompts: list[str] = []
        rep_items: list[dict[str, Any]] = []
        for it in batch_items:
            ps = format_chat(tok, render_l12_messages(it), add_gen=True)
            rep_prompts.extend([ps] * group_size)
            rep_items.extend([it] * group_size)

        model.eval()
        tok.padding_side = "left"
        enc = tok(rep_prompts, return_tensors="pt", padding=True, truncation=True, max_length=512).to(device)
        p_len = enc["input_ids"].shape[1]
        with torch.no_grad():
            gen = model.generate(
                **enc,
                max_new_tokens=300,
                do_sample=True,
                temperature=0.80,
                top_p=0.95,
                pad_token_id=tok.pad_token_id,
                eos_token_id=tok.eos_token_id,
            ).clone()

        comp_ids = gen[:, p_len:]
        raws = [tok.decode(comp_ids[i], skip_special_tokens=True).strip() for i in range(len(rep_items))]
        scored = [LR.score_l12_rollout(r, it) for r, it in zip(raws, rep_items)]
        rewards = [x["reward"] for x in scored]
        stricts = [x["strictVerbatimCard"] and x["schemaComplete"] for x in scored]

        adv_list: list[float] = []
        nonzero_groups = 0
        for g in range(prompts_per_step):
            grp = rewards[g * group_size : (g + 1) * group_size]
            mean_r = sum(grp) / len(grp)
            std_r = math.sqrt(sum((x - mean_r) ** 2 for x in grp) / len(grp))
            if std_r > 1e-4:
                nonzero_groups += 1
                adv_list.extend([(x - mean_r) / (std_r + 1e-4) for x in grp])
            else:
                adv_list.extend([0.0] * len(grp))

        if nonzero_groups == 0:
            sched.step()
            if step % 20 == 0:
                print(f"  [{tag}] step={step}/{steps} zero-var mean_r={sum(rewards)/len(rewards):.3f} strict={100*sum(stricts)/len(stricts):.1f}%", flush=True)
            continue

        comp_mask = torch.zeros_like(comp_ids, dtype=torch.float32)
        for i in range(comp_ids.shape[0]):
            eos_pos = (comp_ids[i] == tok.eos_token_id).nonzero(as_tuple=False)
            end_i = int(eos_pos[0].item()) + 1 if len(eos_pos) > 0 else comp_ids.shape[1]
            comp_mask[i, :end_i] = 1.0
        full_mask = torch.cat([enc["attention_mask"], (comp_mask > 0).long()], dim=1)

        with torch.no_grad():
            old_lp = seq_logprobs_batched(model, gen, full_mask, p_len, mb=4).detach()
            ref_lp = compute_ref_lp(gen, full_mask, p_len)

        adv_t = torch.tensor(adv_list, dtype=torch.float32, device=device).unsqueeze(1)
        model.train()
        model.gradient_checkpointing_enable()
        opt.zero_grad(set_to_none=True)

        mb = 2
        n_mb = (gen.shape[0] + mb - 1) // mb
        tot_kl = 0.0
        for m0 in range(0, gen.shape[0], mb):
            m1 = min(gen.shape[0], m0 + mb)
            with torch.amp.autocast("cuda", dtype=torch.bfloat16):
                new_lp = seq_logprobs(model, gen[m0:m1], full_mask[m0:m1], p_len)
            ratio = torch.exp(torch.clamp(new_lp - old_lp[m0:m1], -10.0, 10.0))
            a_mb = adv_t[m0:m1]
            pg = torch.maximum(-ratio * a_mb, -torch.clamp(ratio, 1.0 - clip_eps, 1.0 + clip_eps) * a_mb)
            diff_ref = torch.clamp(ref_lp[m0:m1] - new_lp, -10.0, 10.0)
            kl = torch.exp(diff_ref) - diff_ref - 1.0
            msk = comp_mask[m0:m1]
            denom = msk.sum().clamp(min=1.0)
            loss = ((pg + kl_beta * kl) * msk).sum() / denom / n_mb
            loss.backward()
            tot_kl += float((kl * msk).sum().item() / denom.item()) / n_mb

        torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0)
        opt.step()
        sched.step()
        model.gradient_checkpointing_disable()

        mean_r = sum(rewards) / len(rewards)
        strict_pct = 100.0 * sum(stricts) / len(stricts)
        if step % 20 == 0 or step == 1 or step == steps:
            print(f"  [{tag}] step={step:3d}/{steps} mean_r={mean_r:.4f} strict={strict_pct:5.1f}% kl={tot_kl:.4f} ({time.perf_counter()-t0:.1f}s)", flush=True)
            hist.append({"step": step, "meanReward": round(mean_r, 4), "strictPct": round(strict_pct, 2), "kl": round(tot_kl, 4)})

    return hist


def eval_l12_suite(model: Any, tok: Any, items: list[dict[str, Any]], device: torch.device, tag: str) -> dict[str, Any]:
    model.eval()
    tok.padding_side = "left"
    prompts = [format_chat(tok, render_l12_messages(it), add_gen=True) for it in items]
    bs = 8
    raws: list[str] = []
    t0 = time.perf_counter()
    for start in range(0, len(prompts), bs):
        enc = tok(prompts[start : start + bs], return_tensors="pt", padding=True, truncation=True, max_length=640).to(device)
        p_len = enc["input_ids"].shape[1]
        with torch.inference_mode():
            gen = model.generate(
                **enc,
                max_new_tokens=320,
                do_sample=False,
                pad_token_id=tok.pad_token_id,
                eos_token_id=tok.eos_token_id,
            )
        for i in range(gen.shape[0]):
            raws.append(tok.decode(gen[i][p_len:], skip_special_tokens=True).strip())
    elapsed = round(time.perf_counter() - t0, 2)

    recs = []
    tot_ent = 0
    ex_ent = 0
    for it, raw in zip(items, raws):
        sc = LR.score_l12_rollout(raw, it)
        tot_ent += sc.get("totalEntries", 0)
        ex_ent += sc.get("exactEntries", 0)
        recs.append({
            "id": it["id"],
            "lang": it["lang"],
            "simulateUnd": bool(it.get("simulateUnd")),
            "explainLang": it.get("explainLang", "zh-CN"),
            "text": it["text"],
            "tr": it["tr"],
            "raw": raw,
            "jsonOk": sc["jsonOk"],
            "schemaComplete": sc["schemaComplete"],
            "strictVerbatimCard": sc["strictVerbatimCard"],
            "wrongSide": sc["wrongSide"],
            "verbatimRatio": sc["verbatimRatio"],
            "reward": sc["reward"],
            "hasThink": sc.get("hasThink", False),
        })

    n = len(recs)
    und_recs = [r for r in recs if r["simulateUnd"]]
    summary = {
        "tag": tag,
        "n": n,
        "elapsedSec": elapsed,
        "jsonOkPct": round(100.0 * sum(1 for r in recs if r["jsonOk"]) / max(1, n), 2),
        "schemaCompletePct": round(100.0 * sum(1 for r in recs if r["schemaComplete"]) / max(1, n), 2),
        "strictVerbatimCards": f"{sum(1 for r in recs if r['strictVerbatimCard'])}/{n}",
        "strictVerbatimCardPct": round(100.0 * sum(1 for r in recs if r["strictVerbatimCard"]) / max(1, n), 2),
        "verbatimEntriesPct": round(100.0 * ex_ent / max(1, tot_ent), 2),
        "safariUndWrongSide": f"{sum(1 for r in und_recs if r['wrongSide'])}/{len(und_recs)}",
        "meanReward": round(sum(r["reward"] for r in recs) / max(1, n), 4),
    }
    print(
        f"[EVAL {tag}] json={summary['jsonOkPct']}% schema={summary['schemaCompletePct']}% "
        f"strictCards={summary['strictVerbatimCards']} ({summary['strictVerbatimCardPct']}%) "
        f"entries={summary['verbatimEntriesPct']}% undWrong={summary['safariUndWrongSide']}",
        flush=True,
    )
    return {"summary": summary, "records": recs}


def main() -> None:
    seed_all(42)
    t_all = time.perf_counter()
    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    gpu_name = torch.cuda.get_device_name(0) if device.type == "cuda" else "CPU"
    vram_gb = round(torch.cuda.get_device_properties(0).total_memory / (1024 ** 3), 2) if device.type == "cuda" else 0.0
    print(f"=== BEL-416 L1.2 AI Notes SFT + GRPO on {gpu_name} ({vram_gb} GB) ===", flush=True)

    learn_ds = json.loads(LEARN_DS_PATH.read_text(encoding="utf-8"))
    frozen_24 = learn_ds["noteSentences"]
    excl_texts = {it["text"].strip().lower() for it in frozen_24} | {it["tr"].strip().lower() for it in frozen_24}
    print(f"[L1.2] Loaded {len(frozen_24)} frozen benchmark noteSentences (strictly excluded from train)", flush=True)

    tr_trips = load_fleurs_triplets("train", excl_texts)
    dv_trips = load_fleurs_triplets("dev", excl_texts)

    raw_teacher_pool = (
        tr_trips["en"][:TEACHER_N_PER_LANG]
        + tr_trips["ja"][:TEACHER_N_PER_LANG]
        + tr_trips["zh"][:TEACHER_N_PER_LANG]
    )
    random.Random(99).shuffle(raw_teacher_pool)

    # Extra unseen GRPO prompt pool (different slice of FLEURS train)
    grpo_pool = (
        tr_trips["en"][TEACHER_N_PER_LANG : TEACHER_N_PER_LANG + 240]
        + tr_trips["ja"][TEACHER_N_PER_LANG : TEACHER_N_PER_LANG + 240]
        + tr_trips["zh"][TEACHER_N_PER_LANG : TEACHER_N_PER_LANG + 240]
    )
    dev90 = dv_trips["en"][:30] + dv_trips["ja"][:30] + dv_trips["zh"][:30]

    gold_sft = generate_filtered_sft_seed(raw_teacher_pool, device)
    # Mix teacher-prompted & fresh prompts for GRPO
    grpo_prompts = grpo_pool + raw_teacher_pool[:300]

    results: dict[str, Any] = {
        "schema": "belliedmonkey.bel416-l12-rlvr.v1",
        "timestampUtc": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "teacherModel": TEACHER_MODEL,
        "gpuName": gpu_name,
        "gpuVramGb": vram_gb,
        "dataCounts": {
            "frozenL12": len(frozen_24),
            "dev90": len(dev90),
            "teacherRaw": len(raw_teacher_pool),
            "goldSftStrict": len(gold_sft),
            "grpoPool": len(grpo_prompts),
        },
        "models": {},
    }

    for student_repo in STUDENTS:
        slug = student_repo.split("/")[-1].lower().replace(".", "_")
        print(f"\n==================== STUDENT: {student_repo} ====================", flush=True)
        tok = AutoTokenizer.from_pretrained(student_repo, trust_remote_code=True)
        if tok.pad_token_id is None:
            tok.pad_token = tok.eos_token
        tok.padding_side = "left"

        model = AutoModelForCausalLM.from_pretrained(
            student_repo,
            torch_dtype=torch.bfloat16,
            trust_remote_code=True,
        ).to(device)

        m_res: dict[str, Any] = {"repo": student_repo, "license": "Apache-2.0", "stages": {}}
        m_res["stages"]["zero_shot"] = {
            "frozen24": eval_l12_suite(model, tok, frozen_24, device, f"{slug}-zs-24"),
            "dev90": eval_l12_suite(model, tok, dev90, device, f"{slug}-zs-dev90"),
        }

        lora_cfg = LoraConfig(
            r=32,
            lora_alpha=64,
            lora_dropout=0.05,
            bias="none",
            task_type="CAUSAL_LM",
            target_modules=["q_proj", "k_proj", "v_proj", "o_proj", "gate_proj", "up_proj", "down_proj"],
        )
        peft_model = get_peft_model(model, lora_cfg)
        sft_hist = run_sft_l12(peft_model, tok, gold_sft, epochs=SFT_EPOCHS, device=device)
        sft_state = {k: v.detach().cpu().clone() for k, v in peft_model.state_dict().items() if "lora_" in k}
        m_res["stages"]["sft"] = {
            "trainHistory": sft_hist,
            "frozen24": eval_l12_suite(peft_model, tok, frozen_24, device, f"{slug}-sft-24"),
            "dev90": eval_l12_suite(peft_model, tok, dev90, device, f"{slug}-sft-dev90"),
        }

        grpo_hist = run_grpo_l12(peft_model, tok, grpo_prompts, steps=GRPO_STEPS, group_size=GRPO_G, device=device, tag=f"{slug}-grpo")
        grpo_state = {k: v.detach().cpu().clone() for k, v in peft_model.state_dict().items() if "lora_" in k}
        m_res["stages"]["grpo"] = {
            "trainHistory": grpo_hist,
            "frozen24": eval_l12_suite(peft_model, tok, frozen_24, device, f"{slug}-grpo-24"),
            "dev90": eval_l12_suite(peft_model, tok, dev90, device, f"{slug}-grpo-dev90"),
        }

        # Select better stage on dev90 strictVerbatimCardPct (never tune on frozen24!)
        sft_dev = m_res["stages"]["sft"]["dev90"]["summary"]
        grpo_dev = m_res["stages"]["grpo"]["dev90"]["summary"]
        win_stage = "grpo" if (grpo_dev["strictVerbatimCardPct"], grpo_dev["meanReward"]) >= (sft_dev["strictVerbatimCardPct"], sft_dev["meanReward"]) else "sft"
        m_res["selectedByDev90"] = win_stage

        peft_model.load_state_dict(grpo_state if win_stage == "grpo" else sft_state, strict=False)
        save_dir = OUT_DIR / f"{slug}_{win_stage}_lora"
        peft_model.save_pretrained(save_dir)
        tok.save_pretrained(save_dir)
        print(f"Saved {student_repo} winner ({win_stage}) LoRA adapter to {save_dir}", flush=True)

        results["models"][student_repo] = m_res
        del peft_model, model, tok
        gc.collect()
        if device.type == "cuda":
            torch.cuda.empty_cache()

    results["totalElapsedSec"] = round(time.perf_counter() - t_all, 2)
    out_json = OUT_DIR / "l12_results.json"
    out_json.write_text(json.dumps(results, indent=2, ensure_ascii=False), encoding="utf-8")
    print(f"\n=== BEL-416 L1.2 COMPLETE ({results['totalElapsedSec']}s) ===", flush=True)
    for repo, mr in results["models"].items():
        for st in ["zero_shot", "sft", "grpo"]:
            f24 = mr["stages"][st]["frozen24"]["summary"]
            d90 = mr["stages"][st]["dev90"]["summary"]
            print(
                f"  {repo:18s} {st:9s} | L1.2-24: strict={f24['strictVerbatimCards']} ({f24['strictVerbatimCardPct']:5.1f}%) "
                f"entries={f24['verbatimEntriesPct']:5.1f}% schema={f24['schemaCompletePct']:5.1f}% undWrong={f24['safariUndWrongSide']} | "
                f"Dev90: strict={d90['strictVerbatimCardPct']:5.1f}%"
            )


if __name__ == "__main__":
    main()
