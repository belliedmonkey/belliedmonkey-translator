#!/usr/bin/env python3
"""BEL-465 Phase 2 Colab L4 Fine-Tuning & INT8 ONNX Export Script.

Fine-tunes `ds4sd/docling-layout-egret-medium` (Apache-2.0, HF DFineForObjectDetection)
on 100% commercial-clean corpora:
  1. DocBank (CC-BY-4.0) — academic pages (title, text, equation, table, figure, caption, footer)
  2. Chrome CDP DOM-Box Synthetic Multi-Script Corpus (CC0-1.0) — targeted boosts for:
       - .katex / display math formulas
       - dark-mode IDE / terminal `code` blocks
       - CJK (zh/ja) multi-column, vertical-RL sidebars, and +-2.5 deg camera skew
       - adversarial margin-edge body retention (header/footer false-drop <= 0.5%)

Strictly forbids AGPL-3.0, OpenRAIL-M, CC-BY-NC-ND, and Unknown-license artifacts.
Runs `eval/colab/check_license.py` against `bel465-doclayout-train.json` as a hard preflight.

Usage (Colab L4, single GPU):
  python3 eval/colab/bel465/train_doclayout_colab.py \
      --manifest eval/colab/manifests/bel465-doclayout-train.json \
      --synth-gt /content/bel465_synth/synth_gt.json \
      --docbank-dir /content/docbank_coco \
      --out-dir /content/bel465_egret_ft \
      --epochs 8 --batch-size 8 --lr 5e-5
"""

from __future__ import annotations

import argparse
import copy
import json
import math
import os
import pathlib
import random
import subprocess
import sys
import time
from typing import Any

import numpy as np
from PIL import Image, ImageEnhance, ImageFilter
import torch
from torch.utils.data import DataLoader, Dataset

# Exact 17-class id2label of ds4sd/docling-layout-egret-medium (Apache-2.0)
EGRET_ID2LABEL: dict[int, str] = {
    0: "caption",
    1: "footnote",
    2: "formula",
    3: "list_item",
    4: "page_footer",
    5: "page_header",
    6: "picture",
    7: "section_header",
    8: "table",
    9: "text",
    10: "title",
    11: "document_index",
    12: "code",
    13: "checkbox_selected",
    14: "checkbox_unselected",
    15: "form",
    16: "key_value_region",
}

# Mapping from unified 9-class synthetic DOM labels -> Egret 17-class IDs
UNIFIED9_TO_EGRET_ID: dict[str, int] = {
    "caption": 0,
    "formula": 2,
    "footer": 4,
    "header": 5,
    "figure": 6,
    "table": 8,
    "text": 9,
    "title": 10,
    "code": 12,
}

# Mapping from DocBank (CC-BY-4.0) 13 categories -> Egret 17-class IDs
DOCBANK_TO_EGRET_ID: dict[str, int] = {
    "abstract": 9,
    "author": 9,
    "caption": 0,
    "date": 9,
    "equation": 2,
    "figure": 6,
    "footer": 4,
    "list": 3,
    "paragraph": 9,
    "reference": 9,
    "section": 7,
    "table": 8,
    "title": 10,
}

BODY_CLASS_IDS = {0, 1, 2, 3, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16}
MARGIN_CLASS_IDS = {4, 5}


def run_license_gate(manifest_path: pathlib.Path) -> None:
    repo_root = pathlib.Path(__file__).resolve().parents[3]
    checker = repo_root / "eval" / "colab" / "check_license.py"
    if not checker.exists():
        raise FileNotFoundError(f"Missing license gate script: {checker}")
    res = subprocess.run(
        [sys.executable, str(checker), str(manifest_path)],
        capture_output=True,
        text=True,
        check=False,
    )
    if res.returncode != 0:
        raise RuntimeError(
            f"License gate FAILED for {manifest_path}:\n{res.stdout}\n{res.stderr}"
        )
    print(res.stdout.strip())


def clamp_box(box: list[float], w: float, h: float) -> list[float] | None:
    x1 = max(0.0, min(w, float(box[0])))
    y1 = max(0.0, min(h, float(box[1])))
    x2 = max(0.0, min(w, float(box[2])))
    y2 = max(0.0, min(h, float(box[3])))
    if (x2 - x1) < 3.0 or (y2 - y1) < 3.0:
        return None
    return [x1, y1, x2, y2]


def xyxy_to_coco_xywh(box: list[float]) -> list[float]:
    return [box[0], box[1], box[2] - box[0], box[3] - box[1]]


def rotate_image_and_boxes(
    img: Image.Image, boxes: list[list[float]], deg: float
) -> tuple[Image.Image, list[list[float]]]:
    """Rotate image by small angle `deg` (e.g. +-3 deg) and transform axis-aligned boxes."""
    if abs(deg) < 0.05:
        return img, boxes
    w, h = img.size
    cx, cy = w / 2.0, h / 2.0
    bg = img.getpixel((2, 2))
    rot = img.rotate(deg, resample=Image.BILINEAR, expand=False, fillcolor=bg)
    rad = math.radians(-deg)  # PIL rotates CCW for positive degrees
    cos_a, sin_a = math.cos(rad), math.sin(rad)
    new_boxes: list[list[float]] = []
    for x1, y1, x2, y2 in boxes:
        corners = [(x1, y1), (x2, y1), (x2, y2), (x1, y2)]
        xs, ys = [], []
        for px, py in corners:
            dx, dy = px - cx, py - cy
            rx = dx * cos_a - dy * sin_a + cx
            ry = dx * sin_a + dy * cos_a + cy
            xs.append(rx)
            ys.append(ry)
        nb = clamp_box([min(xs), min(ys), max(xs), max(ys)], float(w), float(h))
        new_boxes.append(nb if nb is not None else [x1, y1, x2, y2])
    return rot, new_boxes


def load_synth_records(gt_path: pathlib.Path, repeat: int = 1) -> list[dict[str, Any]]:
    """Load Chrome CDP DOM-Box JSON (`stress_gt.json` schema)."""
    data = json.loads(gt_path.read_text(encoding="utf-8"))
    pages = data.get("pages", [])
    records: list[dict[str, Any]] = []
    for p in pages:
        img_path = pathlib.Path(p["pngPath"])
        if not img_path.is_absolute():
            img_path = (gt_path.parent / img_path).resolve()
        boxes: list[list[float]] = []
        labels: list[int] = []
        for blk in p.get("blocks", []):
            cid = UNIFIED9_TO_EGRET_ID.get(blk.get("label", ""))
            if cid is None:
                continue
            b = clamp_box(blk["bbox"], float(p["width"]), float(p["height"]))
            if b is None:
                continue
            boxes.append(b)
            labels.append(cid)
        if boxes:
            rec = {
                "id": p["id"],
                "image_path": str(img_path),
                "boxes": boxes,
                "labels": labels,
                "source": "chrome_cdp_cc0",
            }
            for _ in range(max(1, repeat)):
                records.append(rec)
    return records


def load_docbank_coco_records(
    docbank_dir: pathlib.Path | None, split: str = "train", max_samples: int = 8000
) -> list[dict[str, Any]]:
    """Load DocBank (CC-BY-4.0) in COCO JSON format (`annotations_<split>.json`)."""
    if docbank_dir is None or not docbank_dir.exists():
        return []
    ann_file = docbank_dir / f"annotations_{split}.json"
    if not ann_file.exists():
        ann_file = docbank_dir / f"{split}.json"
    if not ann_file.exists():
        print(f"[WARN] DocBank annotation JSON not found under {docbank_dir} for split={split}")
        return []

    coco = json.loads(ann_file.read_text(encoding="utf-8"))
    cat_id_to_name = {c["id"]: c["name"].lower() for c in coco.get("categories", [])}
    imgs = {im["id"]: im for im in coco.get("images", [])}
    anns_by_img: dict[int, list[dict[str, Any]]] = {}
    for a in coco.get("annotations", []):
        anns_by_img.setdefault(a["image_id"], []).append(a)

    records: list[dict[str, Any]] = []
    for img_id, im in imgs.items():
        img_path = docbank_dir / "images" / im["file_name"]
        if not img_path.exists():
            img_path = docbank_dir / im["file_name"]
        if not img_path.exists():
            continue
        w, h = float(im["width"]), float(im["height"])
        boxes: list[list[float]] = []
        labels: list[int] = []
        for a in anns_by_img.get(img_id, []):
            cname = cat_id_to_name.get(a["category_id"], "")
            cid = DOCBANK_TO_EGRET_ID.get(cname)
            if cid is None:
                continue
            bx, by, bw, bh = a["bbox"]
            b = clamp_box([bx, by, bx + bw, by + bh], w, h)
            if b is None:
                continue
            boxes.append(b)
            labels.append(cid)
        if boxes:
            records.append(
                {
                    "id": f"docbank_{img_id}",
                    "image_path": str(img_path),
                    "boxes": boxes,
                    "labels": labels,
                    "source": "docbank_cc_by_4",
                }
            )
            if len(records) >= max_samples:
                break
    return records


class DocLayoutDataset(Dataset):
    def __init__(self, records: list[dict[str, Any]], processor: Any, augment: bool = False):
        self.records = records
        self.processor = processor
        self.augment = augment

    def __len__(self) -> int:
        return len(self.records)

    def __getitem__(self, idx: int) -> dict[str, Any]:
        rec = self.records[idx]
        img = Image.open(rec["image_path"]).convert("RGB")
        boxes = [list(b) for b in rec["boxes"]]
        labels = list(rec["labels"])

        if self.augment:
            if random.random() < 0.45:
                deg = random.uniform(-3.0, 3.0)
                img, boxes = rotate_image_and_boxes(img, boxes, deg)
            if random.random() < 0.35:
                img = ImageEnhance.Brightness(img).enhance(random.uniform(0.85, 1.15))
                img = ImageEnhance.Contrast(img).enhance(random.uniform(0.85, 1.18))
            if random.random() < 0.20:
                img = img.filter(ImageFilter.GaussianBlur(radius=random.uniform(0.3, 0.8)))

        annotations = []
        for b, cid in zip(boxes, labels):
            xywh = xyxy_to_coco_xywh(b)
            annotations.append(
                {
                    "bbox": xywh,
                    "category_id": int(cid),
                    "area": float(xywh[2] * xywh[3]),
                    "iscrowd": 0,
                }
            )
        target = {"image_id": idx, "annotations": annotations}
        enc = self.processor(images=img, annotations=target, return_tensors="pt")
        return {
            "pixel_values": enc["pixel_values"].squeeze(0),
            "labels": enc["labels"][0],
        }


def collate_fn(batch: list[dict[str, Any]]) -> dict[str, Any]:
    return {
        "pixel_values": torch.stack([b["pixel_values"] for b in batch]),
        "labels": [b["labels"] for b in batch],
    }


def compute_l2sp_loss(
    model: torch.nn.Module, anchor_state: dict[str, torch.Tensor]
) -> torch.Tensor:
    reg = torch.tensor(0.0, device=next(model.parameters()).device)
    for name, p in model.named_parameters():
        if p.requires_grad and name in anchor_state:
            reg = reg + torch.sum((p - anchor_state[name]) ** 2)
    return reg


def box_iou_matrix(a: np.ndarray, b: np.ndarray) -> np.ndarray:
    if len(a) == 0 or len(b) == 0:
        return np.zeros((len(a), len(b)), dtype=np.float32)
    x1 = np.maximum(a[:, None, 0], b[None, :, 0])
    y1 = np.maximum(a[:, None, 1], b[None, :, 1])
    x2 = np.minimum(a[:, None, 2], b[None, :, 2])
    y2 = np.minimum(a[:, None, 3], b[None, :, 3])
    inter = np.maximum(0.0, x2 - x1) * np.maximum(0.0, y2 - y1)
    area_a = np.maximum(0.0, a[:, 2] - a[:, 0]) * np.maximum(0.0, a[:, 3] - a[:, 1])
    area_b = np.maximum(0.0, b[:, 2] - b[:, 0]) * np.maximum(0.0, b[:, 3] - b[:, 1])
    return inter / np.maximum(area_a[:, None] + area_b[None, :] - inter, 1e-6)


@torch.no_grad()
def evaluate_validation(
    model: Any, processor: Any, val_records: list[dict[str, Any]], device: torch.device, conf_thr: float = 0.35
) -> dict[str, float]:
    model.eval()
    formula_gt = formula_hit = 0
    code_gt = code_hit = 0
    table_gt = table_hit = 0
    body_gt = body_false_dropped = 0
    hf_pred = hf_tp = 0

    for rec in val_records:
        img = Image.open(rec["image_path"]).convert("RGB")
        w, h = img.size
        inputs = processor(images=[img], return_tensors="pt").to(device)
        outputs = model(**inputs)
        res = processor.post_process_object_detection(
            outputs, target_sizes=torch.tensor([[h, w]], device=device), threshold=conf_thr
        )[0]
        p_boxes = res["boxes"].cpu().numpy()
        p_labels = res["labels"].cpu().numpy()

        g_boxes = np.asarray(rec["boxes"], dtype=np.float32)
        g_labels = np.asarray(rec["labels"], dtype=np.int64)
        ious = box_iou_matrix(g_boxes, p_boxes)

        for gi, gl in enumerate(g_labels):
            if gl == 2:
                formula_gt += 1
                if len(p_labels) and np.any((p_labels == 2) & (ious[gi] >= 0.5)):
                    formula_hit += 1
            elif gl == 12:
                code_gt += 1
                if len(p_labels) and np.any((p_labels == 12) & (ious[gi] >= 0.5)):
                    code_hit += 1
            elif gl == 8:
                table_gt += 1
                if len(p_labels) and np.any((p_labels == 8) & (ious[gi] >= 0.5)):
                    table_hit += 1

            if int(gl) in BODY_CLASS_IDS:
                body_gt += 1
                margin_mask = np.isin(p_labels, list(MARGIN_CLASS_IDS))
                if len(p_labels) and np.any(margin_mask & (ious[gi] >= 0.5)):
                    body_false_dropped += 1

        for pi, pl in enumerate(p_labels):
            if int(pl) in MARGIN_CLASS_IDS:
                hf_pred += 1
                if len(g_labels) and np.any(np.isin(g_labels, list(MARGIN_CLASS_IDS)) & (ious[:, pi] >= 0.3)):
                    hf_tp += 1

    return {
        "formula_recall": round(formula_hit / max(formula_gt, 1), 4),
        "code_recall": round(code_hit / max(code_gt, 1), 4),
        "table_recall": round(table_hit / max(table_gt, 1), 4),
        "hf_precision": round(hf_tp / max(hf_pred, 1), 4),
        "body_false_drop_rate": round(body_false_dropped / max(body_gt, 1), 5),
    }


class StaticPosEmbed(torch.nn.Module):
    """Precomputed constant 2D sinusoidal embedding to eliminate Cos/Sin/Einsum for mobile ORT 1.28.2."""

    def __init__(self, cached: torch.Tensor):
        super().__init__()
        self.register_buffer("pos", cached.detach().clone())

    def forward(self, width: Any, height: Any, device: Any, dtype: Any) -> torch.Tensor:
        return self.pos


def freeze_static_pos_embeddings(model: Any, sample_pv: torch.Tensor) -> None:
    captured: list[tuple[str, torch.Tensor]] = []
    hooks = []
    for mod_name, mod in model.named_modules():
        if mod.__class__.__name__ == "DFineSinePositionEmbedding":
            def _make_hook(path_s: str):
                def _hook(_m: Any, _inp: Any, out: torch.Tensor) -> None:
                    captured.append((path_s, out.detach().clone()))
                return _hook
            hooks.append(mod.register_forward_hook(_make_hook(mod_name)))
    with torch.no_grad():
        _ = model(pixel_values=sample_pv)
    for h in hooks:
        h.remove()
    for path_s, tensor in captured:
        parts = path_s.split(".")
        parent = model
        for p in parts[:-1]:
            parent = getattr(parent, p)
        setattr(parent, parts[-1], StaticPosEmbed(tensor))


class EgretExportWrapper(torch.nn.Module):
    def __init__(self, model: Any):
        super().__init__()
        self.model = model

    def forward(self, pixel_values: torch.Tensor) -> tuple[torch.Tensor, torch.Tensor]:
        out = self.model(pixel_values=pixel_values)
        return out.logits, out.pred_boxes


def export_onnx_int8(model: Any, out_dir: pathlib.Path) -> dict[str, Any]:
    import onnx
    from onnxruntime.quantization import QuantType, quantize_dynamic

    model_cpu = copy.deepcopy(model).cpu().eval()
    dummy = torch.zeros((1, 3, 640, 640), dtype=torch.float32)
    freeze_static_pos_embeddings(model_cpu, dummy)
    wrapper = EgretExportWrapper(model_cpu).eval()

    fp32_path = out_dir / "egret_medium_ft_fp32.onnx"
    int8_path = out_dir / "egret_medium_ft_int8.onnx"
    torch.onnx.export(
        wrapper,
        (dummy,),
        str(fp32_path),
        input_names=["pixel_values"],
        output_names=["logits", "pred_boxes"],
        opset_version=17,
        do_constant_folding=True,
        dynamo=False,
    )
    proto = onnx.load(str(fp32_path), load_external_data=True)
    if proto.ir_version > 9:
        proto.ir_version = 9
    onnx.save(proto, str(fp32_path))

    quantize_dynamic(
        model_input=str(fp32_path),
        model_output=str(int8_path),
        weight_type=QuantType.QUInt8,
        per_channel=True,
        reduce_range=False,
    )
    qproto = onnx.load(str(int8_path))
    if qproto.ir_version > 9:
        qproto.ir_version = 9
        onnx.save(qproto, str(int8_path))

    return {
        "fp32_path": str(fp32_path),
        "fp32_mb": round(fp32_path.stat().st_size / (1024 * 1024), 2),
        "int8_path": str(int8_path),
        "int8_mb": round(int8_path.stat().st_size / (1024 * 1024), 2),
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="BEL-465 Phase 2 Egret-Medium Colab L4 fine-tuning")
    parser.add_argument(
        "--manifest",
        type=pathlib.Path,
        default=pathlib.Path("eval/colab/manifests/bel465-doclayout-train.json"),
    )
    parser.add_argument("--base-model", type=str, default="ds4sd/docling-layout-egret-medium")
    parser.add_argument("--synth-gt", type=pathlib.Path, required=True)
    parser.add_argument("--val-gt", type=pathlib.Path, default=None)
    parser.add_argument("--docbank-dir", type=pathlib.Path, default=None)
    parser.add_argument("--docbank-max", type=int, default=6000)
    parser.add_argument("--synth-repeat", type=int, default=8)
    parser.add_argument("--out-dir", type=pathlib.Path, default=pathlib.Path("/content/bel465_egret_ft"))
    parser.add_argument("--epochs", type=int, default=8)
    parser.add_argument("--batch-size", type=int, default=8)
    parser.add_argument("--lr", type=float, default=5e-5)
    parser.add_argument("--backbone-lr-mult", type=float, default=0.2)
    parser.add_argument("--l2sp-lambda", type=float, default=1e-4)
    parser.add_argument("--seed", type=int, default=42)
    parser.add_argument("--dry-run", action="store_true", help="Validate manifest and dataset wiring only")
    args = parser.parse_args(argv)

    run_license_gate(args.manifest)

    random.seed(args.seed)
    np.random.seed(args.seed)
    torch.manual_seed(args.seed)
    args.out_dir.mkdir(parents=True, exist_ok=True)

    synth_recs = load_synth_records(args.synth_gt, repeat=args.synth_repeat)
    docbank_recs = load_docbank_coco_records(args.docbank_dir, split="train", max_samples=args.docbank_max)
    train_recs = synth_recs + docbank_recs
    val_recs = (
        load_synth_records(args.val_gt, repeat=1)
        if args.val_gt is not None
        else load_synth_records(args.synth_gt, repeat=1)
    )
    print(f"Loaded train={len(train_recs)} (synth={len(synth_recs)}, docbank={len(docbank_recs)}), val={len(val_recs)}")
    if not train_recs:
        raise RuntimeError("No training records loaded.")

    if args.dry_run:
        print("DRY_RUN_OK")
        return 0

    from transformers import DFineForObjectDetection, RTDetrImageProcessor

    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    processor = RTDetrImageProcessor.from_pretrained(args.base_model)
    model = DFineForObjectDetection.from_pretrained(args.base_model).to(device)
    anchor_state = {k: v.detach().clone() for k, v in model.named_parameters() if v.requires_grad}

    train_ds = DocLayoutDataset(train_recs, processor, augment=True)
    train_loader = DataLoader(
        train_ds,
        batch_size=args.batch_size,
        shuffle=True,
        num_workers=min(4, os.cpu_count() or 2),
        collate_fn=collate_fn,
        pin_memory=(device.type == "cuda"),
    )

    backbone_params, head_params = [], []
    for name, p in model.named_parameters():
        if not p.requires_grad:
            continue
        if "backbone" in name:
            backbone_params.append(p)
        else:
            head_params.append(p)

    optimizer = torch.optim.AdamW(
        [
            {"params": backbone_params, "lr": args.lr * args.backbone_lr_mult},
            {"params": head_params, "lr": args.lr},
        ],
        weight_decay=1e-4,
    )
    scheduler = torch.optim.lr_scheduler.CosineAnnealingLR(optimizer, T_max=max(1, args.epochs))

    start_epoch = 0
    best_score = -1.0
    ckpt_latest = args.out_dir / "latest.pt"
    ckpt_best = args.out_dir / "best_hf"
    if ckpt_latest.exists():
        state = torch.load(ckpt_latest, map_location=device)
        model.load_state_dict(state["model"])
        optimizer.load_state_dict(state["optimizer"])
        scheduler.load_state_dict(state["scheduler"])
        start_epoch = int(state["epoch"]) + 1
        best_score = float(state.get("best_score", -1.0))
        print(f"Resumed from epoch {start_epoch}, best_score={best_score:.4f}")

    scaler = torch.amp.GradScaler("cuda", enabled=(device.type == "cuda"))
    history: list[dict[str, Any]] = []

    for epoch in range(start_epoch, args.epochs):
        t0 = time.time()
        model.train()
        total_loss = 0.0
        for step, batch in enumerate(train_loader):
            pv = batch["pixel_values"].to(device)
            lbls = [{k: v.to(device) for k, v in t.items()} for t in batch["labels"]]
            optimizer.zero_grad(set_to_none=True)
            with torch.amp.autocast("cuda", enabled=(device.type == "cuda"), dtype=torch.bfloat16):
                out = model(pixel_values=pv, labels=lbls)
                loss = out.loss
                if args.l2sp_lambda > 0:
                    loss = loss + args.l2sp_lambda * compute_l2sp_loss(model, anchor_state)
            scaler.scale(loss).backward()
            scaler.unscale_(optimizer)
            torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0)
            scaler.step(optimizer)
            scaler.update()
            total_loss += float(loss.item())

        scheduler.step()
        avg_loss = total_loss / max(1, len(train_loader))
        val_metrics = evaluate_validation(model, processor, val_recs, device)
        # Composite selection score heavily penalizing body false-drops > 0.5%
        drop_penalty = max(0.0, val_metrics["body_false_drop_rate"] - 0.005) * 10.0
        score = (
            0.35 * val_metrics["formula_recall"]
            + 0.30 * val_metrics["code_recall"]
            + 0.20 * val_metrics["table_recall"]
            + 0.15 * val_metrics["hf_precision"]
            - drop_penalty
        )
        rec = {
            "epoch": epoch,
            "train_loss": round(avg_loss, 4),
            "val": val_metrics,
            "score": round(score, 4),
            "sec": round(time.time() - t0, 1),
        }
        history.append(rec)
        print(json.dumps(rec))

        torch.save(
            {
                "epoch": epoch,
                "model": model.state_dict(),
                "optimizer": optimizer.state_dict(),
                "scheduler": scheduler.state_dict(),
                "best_score": max(best_score, score),
            },
            ckpt_latest,
        )
        if score > best_score:
            best_score = score
            model.save_pretrained(ckpt_best)
            processor.save_pretrained(ckpt_best)

    # Export best checkpoint to INT8 ONNX
    best_model = DFineForObjectDetection.from_pretrained(ckpt_best if ckpt_best.exists() else model)
    onnx_info = export_onnx_int8(best_model, args.out_dir)
    summary = {"best_score": round(best_score, 4), "history": history, "onnx": onnx_info}
    (args.out_dir / "train_summary.json").write_text(json.dumps(summary, indent=2) + "\n", encoding="utf-8")
    print("EXPORT_DONE:", json.dumps(onnx_info))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
