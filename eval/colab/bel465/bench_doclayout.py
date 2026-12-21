#!/usr/bin/env python3
"""BEL-465 Phase 1 Zero-Shot Document Layout & XY-Cut++ Benchmark.

Compares:
  - Baseline: Production 1D heuristic (`app/quick-core.js` `HandoffCore.assembleLines` / `detectTwoColumns`)
  - Candidate 1: `PaddlePaddle/PP-DocLayout-S` (Apache-2.0, 4.69 MB FP32, 480x480) + XY-Cut++
  - Candidate 2: `PaddlePaddle/PP-DocLayout-M` (Apache-2.0, 22.40 MB FP32 / 11.50 MB FP16, 640x640) + XY-Cut++
  - Candidate 3: `ds4sd/docling-layout-egret-medium` (Apache-2.0, 20.59 MB INT8 QInt8 / 20.60 MB QUInt8 / 74.87 MB FP32, 640x640) + XY-Cut++

Evaluates on real Apple Vision OCR (`VNRecognizeTextRequest.accurate`) across:
  1. BM-Docs D2a (20 standard PNGs across 5 buckets x 4)
  2. BM-Docs D2b (`en-zh-twocol-untagged.pdf`, 2 pages rendered at 150 DPI)
  3. 12 CC0-1.0 Layout Stress Pages with pixel-accurate Chrome CDP DOM GT boxes & reading order.
"""

from __future__ import annotations

import argparse
import json
import math
import pathlib
import re
import subprocess
import sys
from typing import Any

import numpy as np
import onnxruntime as ort
from PIL import Image

ROOT = pathlib.Path(__file__).resolve().parents[3]
WORK_DIR = ROOT / ".local" / "w3t5-work"
D2_DIR = WORK_DIR / "d2_images"
MODELS_DIR = WORK_DIR / "models"

UNIFIED_CLASSES = [
    "title",
    "text",
    "table",
    "formula",
    "figure",
    "header",
    "footer",
    "caption",
    "code",
]

# Official 23-class PP-DocLayout-S/M label_list (from PaddlePaddle inference.yml) -> 9 unified classes
PP_LABEL_LIST = [
    "paragraph_title",  # 0
    "image",            # 1
    "text",             # 2
    "number",           # 3  (page number)
    "abstract",         # 4
    "content",          # 5
    "figure_title",     # 6
    "formula",          # 7
    "table",            # 8
    "table_title",      # 9
    "reference",        # 10
    "doc_title",        # 11
    "footnote",         # 12
    "header",           # 13
    "algorithm",        # 14
    "footer",           # 15
    "seal",             # 16
    "chart_title",      # 17
    "chart",            # 18
    "formula_number",   # 19
    "header_image",     # 20
    "footer_image",     # 21
    "aside_text",       # 22
]

PP_ID_TO_UNIFIED: dict[int, str] = {
    0: "title",
    1: "figure",
    2: "text",
    3: "footer",
    4: "text",
    5: "text",
    6: "caption",
    7: "formula",
    8: "table",
    9: "caption",
    10: "text",
    11: "title",
    12: "text",
    13: "header",
    14: "code",
    15: "footer",
    16: "figure",
    17: "caption",
    18: "figure",
    19: "formula",
    20: "header",
    21: "footer",
    22: "text",
}

# Official 17-class ds4sd/docling-layout-egret-medium id2label -> 9 unified classes
EGRET_ID_TO_UNIFIED: dict[int, str] = {
    0: "caption",
    1: "text",        # footnote (kept as body text; never falsely dropped as page footer)
    2: "formula",
    3: "text",        # list_item
    4: "footer",      # page_footer
    5: "header",      # page_header
    6: "figure",      # picture
    7: "title",       # section_header
    8: "table",
    9: "text",
    10: "title",
    11: "text",       # document_index
    12: "code",       # native Code class!
    13: "text",
    14: "text",
    15: "text",
    16: "text",
}

IMAGENET_MEAN = np.array([0.485, 0.456, 0.406], dtype=np.float32)
IMAGENET_STD = np.array([0.229, 0.224, 0.225], dtype=np.float32)


# ─── Geometry, NMS, and Detection ───────────────────────────────────────────

def box_iou(a: list[float], b: list[float]) -> float:
    x1 = max(a[0], b[0])
    y1 = max(a[1], b[1])
    x2 = min(a[2], b[2])
    y2 = min(a[3], b[3])
    inter = max(0.0, x2 - x1) * max(0.0, y2 - y1)
    if inter <= 0.0:
        return 0.0
    area_a = max(0.0, a[2] - a[0]) * max(0.0, a[3] - a[1])
    area_b = max(0.0, b[2] - b[0]) * max(0.0, b[3] - b[1])
    return inter / max(area_a + area_b - inter, 1e-6)


def box_ioa(inner: list[float], outer: list[float]) -> float:
    """Intersection over area of `inner`."""
    x1 = max(inner[0], outer[0])
    y1 = max(inner[1], outer[1])
    x2 = min(inner[2], outer[2])
    y2 = min(inner[3], outer[3])
    inter = max(0.0, x2 - x1) * max(0.0, y2 - y1)
    area_in = max(0.0, inner[2] - inner[0]) * max(0.0, inner[3] - inner[1])
    return inter / max(area_in, 1e-6)


def class_nms(dets: list[dict[str, Any]], iou_thr: float = 0.50) -> list[dict[str, Any]]:
    by_cls: dict[str, list[dict[str, Any]]] = {}
    for d in dets:
        by_cls.setdefault(d["label"], []).append(d)
    kept: list[dict[str, Any]] = []
    for cls, items in by_cls.items():
        items.sort(key=lambda x: -x["score"])
        sel: list[dict[str, Any]] = []
        for it in items:
            if all(box_iou(it["bbox"], prev["bbox"]) < iou_thr for prev in sel):
                sel.append(it)
        kept.extend(sel)
    kept.sort(key=lambda x: -x["score"])
    return kept


class LayoutDetector:
    def __init__(self, name: str, model_path: pathlib.Path, kind: str, input_size: int):
        self.name = name
        self.model_path = model_path
        self.kind = kind  # "pp" or "egret"
        self.input_size = input_size
        opts = ort.SessionOptions()
        opts.intra_op_num_threads = 4
        opts.inter_op_num_threads = 1
        opts.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
        self.sess = ort.InferenceSession(str(model_path), sess_options=opts, providers=["CPUExecutionProvider"])

    def predict(self, img_path: pathlib.Path, score_thr: float = 0.05) -> tuple[list[dict[str, Any]], int, int]:
        img = Image.open(img_path).convert("RGB")
        ow, oh = img.size
        sz = self.input_size
        resized = img.resize((sz, sz), Image.BILINEAR)
        arr = np.asarray(resized, dtype=np.float32) / 255.0

        dets: list[dict[str, Any]] = []
        if self.kind == "pp":
            arr = (arr - IMAGENET_MEAN) / IMAGENET_STD
            chw = np.transpose(arr, (2, 0, 1))[None].astype(np.float32)
            sf = np.array([[sz / float(oh), sz / float(ow)]], dtype=np.float32)
            raw_dets, num_dets = self.sess.run(None, {"image": chw, "scale_factor": sf})
            n = int(num_dets[0]) if np.ndim(num_dets) > 0 else int(num_dets)
            raw_list = []
            for row in raw_dets[:n]:
                cid = int(row[0])
                sc = float(row[1])
                if sc < score_thr:
                    continue
                x1 = max(0.0, min(float(ow), float(row[2])))
                y1 = max(0.0, min(float(oh), float(row[3])))
                x2 = max(0.0, min(float(ow), float(row[4])))
                y2 = max(0.0, min(float(oh), float(row[5])))
                if (x2 - x1) < 2.0 or (y2 - y1) < 2.0:
                    continue
                raw_label = PP_LABEL_LIST[cid] if 0 <= cid < len(PP_LABEL_LIST) else f"cls_{cid}"
                raw_list.append({
                    "cid": cid,
                    "raw_label": raw_label,
                    "score": sc,
                    "bbox": [x1, y1, x2, y2],
                })
            # Merge adjacent PP-DocLayout `formula_number` tags (e.g. "(1)") into same-row `formula` boxes
            formula_nums = [r for r in raw_list if r["raw_label"] == "formula_number"]
            for r in raw_list:
                if r["raw_label"] == "formula_number":
                    continue
                box = list(r["bbox"])
                if r["raw_label"] == "formula":
                    fyc = 0.5 * (box[1] + box[3])
                    fh = max(10.0, box[3] - box[1])
                    for fn in formula_nums:
                        nyc = 0.5 * (fn["bbox"][1] + fn["bbox"][3])
                        if abs(nyc - fyc) <= fh * 0.75 and fn["bbox"][0] >= box[0] and (fn["bbox"][0] - box[2]) <= ow * 0.25:
                            box = [
                                min(box[0], fn["bbox"][0]),
                                min(box[1], fn["bbox"][1]),
                                max(box[2], fn["bbox"][2]),
                                max(box[3], fn["bbox"][3]),
                            ]
                unified = PP_ID_TO_UNIFIED.get(r["cid"], "text")
                dets.append({
                    "label": unified,
                    "raw_label": r["raw_label"],
                    "score": r["score"],
                    "bbox": box,
                })
        else:
            chw = np.transpose(arr, (2, 0, 1))[None].astype(np.float32)
            logits, pred_boxes = self.sess.run(None, {"pixel_values": chw})
            probs = 1.0 / (1.0 + np.exp(-np.clip(logits[0], -50.0, 50.0)))
            boxes = pred_boxes[0]  # normalized [cx, cy, w, h]
            for q in range(probs.shape[0]):
                cid = int(np.argmax(probs[q]))
                sc = float(probs[q, cid])
                if sc < score_thr:
                    continue
                cx, cy, bw, bh = boxes[q]
                x1 = max(0.0, min(float(ow), float((cx - bw / 2.0) * ow)))
                y1 = max(0.0, min(float(oh), float((cy - bh / 2.0) * oh)))
                x2 = max(0.0, min(float(ow), float((cx + bw / 2.0) * ow)))
                y2 = max(0.0, min(float(oh), float((cy + bh / 2.0) * oh)))
                if (x2 - x1) < 2.0 or (y2 - y1) < 2.0:
                    continue
                unified = EGRET_ID_TO_UNIFIED.get(cid, "text")
                dets.append({
                    "label": unified,
                    "raw_label": f"egret_{cid}",
                    "score": sc,
                    "bbox": [x1, y1, x2, y2],
                })
            dets = class_nms(dets, iou_thr=0.50)

        return dets, ow, oh


# ─── XY-Cut++ Region-Level Reading Order Engine ──────────────────────────────

def _dedupe_overlapping_regions(
    regions: list[dict[str, Any]], page_w: float = 0.0, page_h: float = 0.0
) -> list[dict[str, Any]]:
    """Remove redundant overlapping boxes and full-page decorative window frames."""
    page_area = max(1.0, page_w * page_h) if (page_w > 0 and page_h > 0) else 0.0
    # Filter out full-page container `figure` boxes (e.g. dark terminal window border covering >60% page)
    # whenever substantive text/code/table/title regions exist inside them.
    filtered: list[dict[str, Any]] = []
    for r in regions:
        if r["label"] == "figure" and page_area > 0:
            r_area = max(0.0, r["bbox"][2] - r["bbox"][0]) * max(0.0, r["bbox"][3] - r["bbox"][1])
            if r_area > 0.58 * page_area:
                has_inner = any(
                    o is not r and o["label"] in ("text", "title", "code", "table", "formula")
                    and box_ioa(o["bbox"], r["bbox"]) >= 0.70
                    for o in regions
                )
                if has_inner:
                    continue
        filtered.append(r)

    ordered = sorted(filtered, key=lambda r: -r["score"])
    kept: list[dict[str, Any]] = []
    for r in ordered:
        dup = False
        for k in kept:
            if box_iou(r["bbox"], k["bbox"]) >= 0.70:
                dup = True
                break
            if k["label"] in ("table", "figure", "code", "formula") and box_ioa(r["bbox"], k["bbox"]) >= 0.80:
                dup = True
                break
            if r["label"] == k["label"] and box_ioa(r["bbox"], k["bbox"]) >= 0.85:
                dup = True
                break
        if not dup:
            kept.append(r)
    return kept


def _interval_clusters(
    items: list[dict[str, Any]], axis: int, shrink_frac: float, min_gap: float
) -> list[list[dict[str, Any]]]:
    """Partition `items` along axis (0=X, 1=Y) using shrunk projection intervals."""
    if len(items) < 2:
        return [items]
    lo_idx, hi_idx = (0, 2) if axis == 0 else (1, 3)
    spans = []
    for it in items:
        a, b = it["bbox"][lo_idx], it["bbox"][hi_idx]
        ln = max(1.0, b - a)
        s = min(ln * shrink_frac, ln * 0.25)
        spans.append((a + s, b - s, it))
    spans.sort(key=lambda t: (t[0], t[1]))

    groups: list[list[dict[str, Any]]] = [[spans[0][2]]]
    cur_end = spans[0][1]
    for a, b, it in spans[1:]:
        if a - cur_end >= min_gap:
            groups.append([it])
            cur_end = b
        else:
            groups[-1].append(it)
            if b > cur_end:
                cur_end = b
    return groups


def _groups_overlap_y(groups: list[list[dict[str, Any]]], min_frac: float = 0.10) -> bool:
    if len(groups) < 2:
        return False
    y_ranges = [(min(r["bbox"][1] for r in g), max(r["bbox"][3] for r in g)) for g in groups]
    for i in range(len(y_ranges) - 1):
        ov = min(y_ranges[i][1], y_ranges[i + 1][1]) - max(y_ranges[i][0], y_ranges[i + 1][0])
        min_h = max(1.0, min(y_ranges[i][1] - y_ranges[i][0], y_ranges[i + 1][1] - y_ranges[i + 1][0]))
        if ov > min_frac * min_h:
            return True
    return False


def _find_gutter_blockers(
    regions: list[dict[str, Any]], span_x: float
) -> list[dict[str, Any]] | None:
    """Detect whether a real vertical multi-column gutter exists behind 1+ spanning blockers.

    Handles BOTH full-width spanning tables/figures/code AND centered narrow-ish titles
    (e.g. a centered <h1> spanning 45% width right across the column gutter!).
    """
    n = len(regions)
    if n < 4:
        return None
    # Gather candidate X-cut coordinates from shrunk right edges of boxes
    cands: list[float] = []
    min_x = min(r["bbox"][0] for r in regions)
    max_x = max(r["bbox"][2] for r in regions)
    for r in regions:
        w = max(1.0, r["bbox"][2] - r["bbox"][0])
        sh = min(w * 0.08, 12.0)
        rx = r["bbox"][2] - sh + 2.0
        if min_x + 0.15 * span_x <= rx <= max_x - 0.15 * span_x:
            cands.append(rx)
    if not cands:
        return None

    best_blockers: list[dict[str, Any]] | None = None
    best_score = -1e9
    for xc in cands:
        left, right, cross = [], [], []
        for r in regions:
            w = max(1.0, r["bbox"][2] - r["bbox"][0])
            sh = min(w * 0.08, 12.0)
            if r["bbox"][2] - sh <= xc:
                left.append(r)
            elif r["bbox"][0] + sh >= xc:
                right.append(r)
            else:
                cross.append(r)
        if not cross or len(left) < 2 or len(right) < 2:
            continue
        if len(cross) >= n - 3:
            continue
        # Left and right sets must form genuine parallel columns (significant Y-overlap)
        ly1, ly2 = min(r["bbox"][1] for r in left), max(r["bbox"][3] for r in left)
        ry1, ry2 = min(r["bbox"][1] for r in right), max(r["bbox"][3] for r in right)
        ov_y = min(ly2, ry2) - max(ly1, ry1)
        min_col_h = max(1.0, min(ly2 - ly1, ry2 - ry1))
        if ov_y < 0.25 * min_col_h:
            continue
        # Score prefers maximum non-crossing column blocks and minimum blockers
        sc = (len(left) + len(right)) * 3.0 - len(cross) * 4.0 + min(len(left), len(right)) * 2.0
        if sc > best_score:
            best_score = sc
            best_blockers = cross
    return best_blockers


def xy_cut_plus_plus(
    regions: list[dict[str, Any]], page_w: float, page_h: float, depth: int = 0
) -> list[dict[str, Any]]:
    """Recursive XY-Cut++ region ordering:
      1. Clean full-height X-cut (sidebar + main, 2-col / 3-col bands without spanning blockers, ±2.5 deg skew).
      2. Gutter-blocker horizontal band split (isolates spanning titles/tables/figures/code that cross a column gutter
         WITHOUT slicing aligned multi-column section headings into a cross-column row!).
      3. Standard horizontal Y-cut (single-column vertical flow).
      4. Heavily skewed center-X column fallback.
    """
    n = len(regions)
    if n <= 1:
        return list(regions)
    if depth > 14:
        return sorted(regions, key=lambda r: (r["bbox"][1], r["bbox"][0]))

    min_x = min(r["bbox"][0] for r in regions)
    max_x = max(r["bbox"][2] for r in regions)
    min_y = min(r["bbox"][1] for r in regions)
    max_y = max(r["bbox"][3] for r in regions)
    span_x = max(1.0, max_x - min_x)
    span_y = max(1.0, max_y - min_y)

    # Step 1: Clean full-height X-cut (try tight shrink first, then ±2.5° skew-tolerant shrink)
    for shrink_x, gap_frac in ((0.05, 0.008), (0.11, 0.004)):
        x_groups = _interval_clusters(regions, axis=0, shrink_frac=shrink_x, min_gap=max(3.0, span_x * gap_frac))
        if len(x_groups) >= 2 and _groups_overlap_y(x_groups, min_frac=0.10):
            # Guard: don't X-split a single short horizontal line (like two cells on 1 thin row)
            if span_y > 0.06 * page_h or any(len(g) >= 2 for g in x_groups):
                out: list[dict[str, Any]] = []
                for g in x_groups:
                    out.extend(xy_cut_plus_plus(g, page_w, page_h, depth + 1))
                return out

    # Step 2: Detect spanning blockers crossing a true multi-column gutter (e.g. centered title, spanning table/figure/code)
    blockers = _find_gutter_blockers(regions, span_x)
    if blockers:
        blocker_ids = {id(b) for b in blockers}
        non_blockers = [r for r in regions if id(r) not in blocker_ids]
        blockers_sorted = sorted(blockers, key=lambda r: (r["bbox"][1], r["bbox"][0]))
        # Group vertically-adjacent blockers only when no non-blocker sits between them
        bands: list[list[dict[str, Any]]] = []
        used: set[int] = set()
        for blk in blockers_sorted:
            by1, by2 = blk["bbox"][1], blk["bbox"][3]
            byc = 0.5 * (by1 + by2)
            above = []
            for idx, nr in enumerate(non_blockers):
                if idx in used:
                    continue
                nyc = 0.5 * (nr["bbox"][1] + nr["bbox"][3])
                if nyc < byc and nr["bbox"][3] <= by2 + 8.0:
                    above.append(nr)
                    used.add(idx)
            if above:
                bands.append(above)
            bands.append([blk])
        below = [nr for idx, nr in enumerate(non_blockers) if idx not in used]
        if below:
            bands.append(below)
        if len(bands) >= 2:
            out = []
            for b in bands:
                out.extend(xy_cut_plus_plus(b, page_w, page_h, depth + 1))
            return out

    # Step 3: Standard horizontal Y-cut (single-column page or top-to-bottom within a single column)
    y_groups = _interval_clusters(regions, axis=1, shrink_frac=0.05, min_gap=max(2.0, span_y * 0.003))
    if len(y_groups) >= 2:
        out = []
        for g in y_groups:
            out.extend(xy_cut_plus_plus(g, page_w, page_h, depth + 1))
        return out

    # Step 4: Fallback — center-X column clustering for heavily overlapping skewed blocks
    if len(regions) >= 4 and all((r["bbox"][2] - r["bbox"][0]) < 0.56 * span_x for r in regions):
        xcs = sorted(0.5 * (r["bbox"][0] + r["bbox"][2]) for r in regions)
        gaps = [(xcs[i + 1] - xcs[i], 0.5 * (xcs[i] + xcs[i + 1])) for i in range(len(xcs) - 1)]
        big_cuts = [mid for gap, mid in gaps if gap >= span_x * 0.14]
        if big_cuts:
            cols: list[list[dict[str, Any]]] = [[] for _ in range(len(big_cuts) + 1)]
            for r in regions:
                xc = 0.5 * (r["bbox"][0] + r["bbox"][2])
                ci = sum(1 for cut in big_cuts if xc > cut)
                cols[ci].append(r)
            cols = [c for c in cols if c]
            if len(cols) >= 2 and _groups_overlap_y(cols, min_frac=0.10):
                out = []
                for c in cols:
                    out.extend(xy_cut_plus_plus(c, page_w, page_h, depth + 1))
                return out

    return sorted(regions, key=lambda r: (r["bbox"][1], r["bbox"][0]))


# ─── Safe Header/Footer Filtering & OCR Line Assembly ───────────────────────

def is_safe_margin_strip(det: dict[str, Any], page_w: float, page_h: float, guarded: bool = True) -> bool:
    """Decide whether a detected header/footer region is stripped.

    When `guarded=True`, enforces a UX-12 spatial safety envelope so a misclassified
    mid-page or full-paragraph body block is never silently deleted:
      - `header` must sit in the top 13% band and be thin (height < 9% of page)
      - `footer` must sit in the bottom 13% band and be thin (height < 9% of page)
    """
    if det["label"] not in ("header", "footer"):
        return False
    if not guarded:
        return True
    x1, y1, x2, y2 = det["bbox"]
    yc = 0.5 * (y1 + y2)
    bh = y2 - y1
    if det["label"] == "header":
        return yc <= 0.115 * page_h and bh <= 0.085 * page_h
    else:
        return yc >= 0.885 * page_h and bh <= 0.085 * page_h


def _is_cjk_end(s: str) -> bool:
    return bool(re.search(r"[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af，。、！？：；）」』]$", s))


def _is_cjk_start(s: str) -> bool:
    return bool(re.match(r"^[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af（「『]", s))


def _sort_lines_in_region(lines: list[dict[str, Any]], region: dict[str, Any]) -> str:
    if not lines:
        return ""
    rw = region["bbox"][2] - region["bbox"][0]
    rh = region["bbox"][3] - region["bbox"][1]
    # Vertical Japanese/CJK sidebar detection: tall narrow region with vertical lines
    is_vertical = rh > 2.0 * rw and sum(1 for l in lines if l["h"] > l["w"] * 1.4) >= max(1, len(lines) // 2)
    if is_vertical:
        ordered = sorted(lines, key=lambda l: (-l["xc"], l["y1"]))
        return "\n".join(l["text"] for l in ordered)

    # Row-grouped horizontal assembly
    sorted_l = sorted(lines, key=lambda l: (l["y1"], l["x1"]))
    rows: list[dict[str, Any]] = []
    for l in sorted_l:
        if rows and abs(rows[-1]["yc"] - l["yc"]) < min(rows[-1]["h"], l["h"]) * 0.55:
            rows[-1]["items"].append(l)
            rows[-1]["h"] = max(rows[-1]["h"], l["h"])
            rows[-1]["yc"] = sum(o["yc"] for o in rows[-1]["items"]) / len(rows[-1]["items"])
        else:
            rows.append({"yc": l["yc"], "h": l["h"], "items": [l]})
    ordered = []
    for r in rows:
        r["items"].sort(key=lambda o: o["x1"])
        ordered.extend(r["items"])

    out = ordered[0]["text"]
    for i in range(1, len(ordered)):
        prev, cur = ordered[i - 1], ordered[i]
        same_row = abs(prev["yc"] - cur["yc"]) < min(prev["h"], cur["h"]) * 0.55
        gap = cur["y1"] - prev["y2"]
        if not same_row and gap > 0.85 * max(prev["h"], cur["h"]):
            out += "\n\n" + cur["text"]
        else:
            sep = "" if (_is_cjk_end(out) and _is_cjk_start(cur["text"])) else " "
            out += sep + cur["text"]
    return out


def assemble_with_layout(
    vision_lines: list[dict[str, Any]],
    dets: list[dict[str, Any]],
    page_w: float,
    page_h: float,
    conf_thr: float = 0.35,
    guarded_strip: bool = True,
) -> dict[str, Any]:
    """Run Header/Footer stripping + XY-Cut++ + Vision OCR line binding."""
    active = [d for d in dets if d["score"] >= conf_thr]
    stripped_regions = [d for d in active if is_safe_margin_strip(d, page_w, page_h, guarded=guarded_strip)]
    body_candidates = [d for d in active if d not in stripped_regions]
    # Also keep non-stripped header/footer boxes as body text (safety fallback when guard saved a body block)
    body_regions = _dedupe_overlapping_regions(body_candidates, page_w, page_h)

    # Convert normalized Vision lines to pixel coordinates
    pix_lines = []
    for idx, l in enumerate(vision_lines):
        txt = str(l.get("text", "")).strip()
        if not txt:
            continue
        b = l["box"]
        x1 = float(b["x"]) * page_w
        y1 = float(b["y"]) * page_h
        x2 = (float(b["x"]) + float(b["w"])) * page_w
        y2 = (float(b["y"]) + float(b["h"])) * page_h
        pix_lines.append({
            "idx": idx,
            "text": txt,
            "bbox": [x1, y1, x2, y2],
            "x1": x1, "y1": y1, "x2": x2, "y2": y2,
            "w": max(1.0, x2 - x1), "h": max(1.0, y2 - y1),
            "xc": 0.5 * (x1 + x2), "yc": 0.5 * (y1 + y2),
        })

    # 1. Strip OCR lines falling cleanly inside stripped header/footer regions (and NOT overlapping body)
    dropped_lines = []
    kept_lines = []
    for ln in pix_lines:
        in_strip = max((box_ioa(ln["bbox"], sr["bbox"]) for sr in stripped_regions), default=0.0)
        in_body = max((box_ioa(ln["bbox"], br["bbox"]) for br in body_regions if br["label"] not in ("header", "footer")), default=0.0)
        # Guardrail on text length: never strip a multi-sentence body paragraph line even if near margin
        if in_strip >= 0.45 and in_body < 0.35:
            # Extra UX-12 guard when guarded_strip=True: body-like long sentences ending with period
            if guarded_strip and len(ln["text"]) > 75 and re.search(r"[.。!?！？]$", ln["text"]):
                kept_lines.append(ln)
            else:
                dropped_lines.append(ln)
        else:
            kept_lines.append(ln)

    # 2. Assign each kept OCR line to its best-matching body region; unassigned lines become synthetic blocks
    #    so ZERO body OCR lines are ever silently dropped!
    region_lines: list[list[dict[str, Any]]] = [[] for _ in body_regions]
    unassigned: list[dict[str, Any]] = []
    for ln in kept_lines:
        best_i = -1
        best_ov = 0.0
        for ri, reg in enumerate(body_regions):
            ov = box_ioa(ln["bbox"], reg["bbox"])
            if ov > best_ov:
                best_ov = ov
                best_i = ri
        if best_i >= 0 and best_ov >= 0.25:
            region_lines[best_i].append(ln)
        else:
            unassigned.append(ln)

    # Build combined region list for XY-Cut++ (detected regions carrying lines + synthetic fallback regions)
    work_nodes: list[dict[str, Any]] = []
    for ri, reg in enumerate(body_regions):
        if region_lines[ri]:
            work_nodes.append({
                "label": reg["label"],
                "score": reg["score"],
                "bbox": list(reg["bbox"]),
                "lines": region_lines[ri],
                "synthetic": False,
            })

    # Group unassigned OCR lines into lightweight local fallback blocks (never drop!)
    if unassigned:
        unassigned.sort(key=lambda l: (l["y1"], l["x1"]))
        for ln in unassigned:
            placed = False
            for nd in work_nodes:
                if not nd["synthetic"]:
                    continue
                nb = nd["bbox"]
                x_ov = min(nb[2], ln["x2"]) - max(nb[0], ln["x1"])
                v_gap = ln["y1"] - nb[3]
                if x_ov > 0 and -ln["h"] <= v_gap <= ln["h"] * 1.3:
                    nd["lines"].append(ln)
                    nd["bbox"] = [min(nb[0], ln["x1"]), min(nb[1], ln["y1"]), max(nb[2], ln["x2"]), max(nb[3], ln["y2"])]
                    placed = True
                    break
            if not placed:
                work_nodes.append({
                    "label": "text",
                    "score": 0.5,
                    "bbox": list(ln["bbox"]),
                    "lines": [ln],
                    "synthetic": True,
                })

    ordered_nodes = xy_cut_plus_plus(work_nodes, page_w, page_h)
    parts = [_sort_lines_in_region(nd["lines"], nd) for nd in ordered_nodes]
    assembled = "\n\n".join(p for p in parts if p)
    return {
        "text": assembled,
        "ordered_regions": ordered_nodes,
        "dropped_lines": [l["text"] for l in dropped_lines],
        "kept_line_count": len(kept_lines),
        "total_line_count": len(pix_lines),
        "region_count": len(ordered_nodes),
        "stripped_region_count": len(stripped_regions),
    }


def compute_region_reading_order_accuracy(
    gt_body_blocks: list[dict[str, Any]],
    ordered_regions: list[dict[str, Any]],
) -> dict[str, Any]:
    """OCR-free region-level reading order accuracy over ALL GT body blocks (including formulas,
    figures, and Japanese vertical-RL sidebars). Maps each GT body block to the first ordered
    predicted region maximizing IoA (or nearest center fallback) and computes pairwise accuracy."""
    ordered_gt = sorted(
        [b for b in gt_body_blocks if b.get("is_body") and b.get("reading_order", -1) >= 0],
        key=lambda b: b["reading_order"],
    )
    if len(ordered_gt) < 2 or not ordered_regions:
        return {"accuracyPct": 100.0 if len(ordered_gt) < 2 else 0.0, "strictPass": len(ordered_gt) < 2, "inOrderPairs": 0, "totalPairs": 0}

    # Assign each GT block a continuous order rank (region_idx + within_region_y_frac)
    ranks: list[float] = []
    for gb in ordered_gt:
        best_ri = -1
        best_ov = 0.0
        for ri, reg in enumerate(ordered_regions):
            ov = max(box_ioa(gb["bbox"], reg["bbox"]), box_iou(gb["bbox"], reg["bbox"]))
            if ov > best_ov:
                best_ov = ov
                best_ri = ri
        if best_ri < 0 or best_ov < 0.15:
            # Nearest center fallback
            gxc = 0.5 * (gb["bbox"][0] + gb["bbox"][2])
            gyc = 0.5 * (gb["bbox"][1] + gb["bbox"][3])
            best_ri = min(
                range(len(ordered_regions)),
                key=lambda ri: (0.5 * (ordered_regions[ri]["bbox"][0] + ordered_regions[ri]["bbox"][2]) - gxc) ** 2
                + (0.5 * (ordered_regions[ri]["bbox"][1] + ordered_regions[ri]["bbox"][3]) - gyc) ** 2,
            )
        # Tie-breaker within the same region: top-to-bottom (or right-to-left if vertical sidebar)
        reg = ordered_regions[best_ri]
        rw = max(1.0, reg["bbox"][2] - reg["bbox"][0])
        rh = max(1.0, reg["bbox"][3] - reg["bbox"][1])
        if rh > 2.0 * rw:
            sub = (reg["bbox"][2] - 0.5 * (gb["bbox"][0] + gb["bbox"][2])) / rw * 0.01
        else:
            sub = (gb["bbox"][1] - reg["bbox"][1]) / rh * 0.01
        ranks.append(float(best_ri) + max(0.0, min(0.99, sub)))

    in_order = 0
    total = 0
    for i in range(len(ranks)):
        for j in range(i + 1, len(ranks)):
            total += 1
            if ranks[i] < ranks[j]:
                in_order += 1
    return {
        "accuracyPct": round((in_order / total) * 100.0, 2),
        "strictPass": in_order == total,
        "inOrderPairs": in_order,
        "totalPairs": total,
    }


# ─── Reading-Order & Object-Detection Metrics ───────────────────────────────

def normalize_for_anchor(text: str) -> str:
    s = str(text or "")
    for a, b in [("’", "'"), ("‘", "'"), ("“", '"'), ("”", '"'), ("—", "-"), ("–", "-"), ("−", "-"),
                 ("：", ":"), ("，", ","), ("（", "("), ("）", ")"), ("；", ";"), ("￥", "¥")]:
        s = s.replace(a, b)
    return re.sub(r"\s+", "", s).lower()


def bigram_recall(ref: str, hyp: str) -> float:
    r = normalize_for_anchor(ref)
    h = normalize_for_anchor(hyp)
    if not r:
        return 1.0
    if len(r) < 3:
        return 1.0 if r in h else 0.0
    if r in h:
        return 1.0
    counts: dict[str, int] = {}
    for i in range(len(h) - 1):
        g = h[i:i + 2]
        counts[g] = counts.get(g, 0) + 1
    hits = 0
    total = len(r) - 1
    for i in range(total):
        g = r[i:i + 2]
        c = counts.get(g, 0)
        if c > 0:
            hits += 1
            counts[g] = c - 1
    return hits / total


def find_anchor_offset(hay_norm: str, anchor: str) -> int:
    needle = normalize_for_anchor(anchor)
    if not needle:
        return -1
    idx = hay_norm.find(needle)
    if idx >= 0:
        return idx
    k = max(4, int(len(needle) * 0.6))
    p = hay_norm.find(needle[:k])
    if p >= 0:
        return p
    p = hay_norm.find(needle[-k:])
    if p >= 0:
        return p
    if len(needle) >= 8 and len(hay_norm) >= len(needle):
        best_p, best_s = -1, 0.65
        step = max(1, len(needle) // 4)
        for pos in range(0, len(hay_norm) - len(needle) + 1, step):
            sc = bigram_recall(needle, hay_norm[pos:pos + len(needle) + 4])
            if sc > best_s:
                best_s = sc
                best_p = pos
        return best_p
    return -1


def compute_reading_order_accuracy(anchors: list[str], ocr_text: str) -> dict[str, Any]:
    anchors = [a for a in anchors if a]
    if len(anchors) < 2:
        return {"accuracyPct": 100.0, "strictPass": True, "inOrderPairs": 0, "totalPairs": 0, "missingAnchors": 0}
    hay = normalize_for_anchor(ocr_text)
    positions = [find_anchor_offset(hay, a) for a in anchors]
    in_order = 0
    total = 0
    for i in range(len(positions)):
        for j in range(i + 1, len(positions)):
            total += 1
            if positions[i] >= 0 and positions[j] >= 0 and positions[i] < positions[j]:
                in_order += 1
    return {
        "accuracyPct": round((in_order / total) * 100.0, 2),
        "strictPass": in_order == total,
        "inOrderPairs": in_order,
        "totalPairs": total,
        "missingAnchors": sum(1 for p in positions if p < 0),
    }


def compute_ap_for_class(
    gt_by_page: dict[str, list[list[float]]],
    pred_by_page: dict[str, list[tuple[float, list[float]]]],
    iou_thr: float = 0.50,
    eval_conf_thr: float = 0.35,
) -> dict[str, Any]:
    """Compute COCO all-point AP@iou_thr + Recall/Precision at eval_conf_thr."""
    total_gt = sum(len(v) for v in gt_by_page.values())
    all_preds = []
    for pid, items in pred_by_page.items():
        for sc, box in items:
            all_preds.append((sc, pid, box))
    all_preds.sort(key=lambda x: -x[0])

    matched_flags = {pid: [False] * len(boxes) for pid, boxes in gt_by_page.items()}
    tp = np.zeros(len(all_preds), dtype=np.float32)
    fp = np.zeros(len(all_preds), dtype=np.float32)

    for idx, (sc, pid, pbox) in enumerate(all_preds):
        gts = gt_by_page.get(pid, [])
        best_iou = 0.0
        best_j = -1
        for j, gbox in enumerate(gts):
            if matched_flags[pid][j]:
                continue
            ov = box_iou(pbox, gbox)
            if ov > best_iou:
                best_iou = ov
                best_j = j
        if best_j >= 0 and best_iou >= iou_thr:
            matched_flags[pid][best_j] = True
            tp[idx] = 1.0
        else:
            fp[idx] = 1.0

    if total_gt == 0:
        return {"gt": 0, "ap50": None, "recall": None, "precision": None}

    cum_tp = np.cumsum(tp)
    cum_fp = np.cumsum(fp)
    rec = cum_tp / float(total_gt)
    prec = cum_tp / np.maximum(cum_tp + cum_fp, 1e-6)

    # All-point interpolated AP
    mrec = np.concatenate(([0.0], rec, [1.0]))
    mpre = np.concatenate(([0.0], prec, [0.0]))
    for i in range(len(mpre) - 2, -1, -1):
        mpre[i] = max(mpre[i], mpre[i + 1])
    change = np.where(mrec[1:] != mrec[:-1])[0]
    ap = float(np.sum((mrec[change + 1] - mrec[change]) * mpre[change + 1]))

    # Fixed-threshold Precision & Recall at eval_conf_thr
    thr_mask = [i for i, (sc, _, _) in enumerate(all_preds) if sc >= eval_conf_thr]
    tp_thr = float(tp[thr_mask].sum()) if thr_mask else 0.0
    fp_thr = float(fp[thr_mask].sum()) if thr_mask else 0.0
    rec_thr = tp_thr / float(total_gt)
    prec_thr = tp_thr / max(tp_thr + fp_thr, 1e-6) if (tp_thr + fp_thr) > 0 else 1.0

    return {
        "gt": total_gt,
        "preds_at_thr": int(tp_thr + fp_thr),
        "tp_at_thr": int(tp_thr),
        "ap50": round(ap * 100.0, 2),
        "recall": round(rec_thr * 100.0, 2),
        "precision": round(prec_thr * 100.0, 2),
    }


def run_production_js_heuristic(vision_results: list[dict[str, Any]]) -> dict[str, str]:
    """Invoke REAL production `app/quick-core.js` `HandoffCore.assembleLines` via Node."""
    tmp_in = WORK_DIR / "_tmp_vision_lines_for_js.json"
    tmp_in.write_text(json.dumps({r["id"]: r["lines"] for r in vision_results}), encoding="utf-8")
    js_code = f"""
const fs = require('fs');
const HandoffCore = require({json.dumps(str(ROOT / 'app' / 'quick-core.js'))});
const data = JSON.parse(fs.readFileSync({json.dumps(str(tmp_in))}, 'utf8'));
const out = {{}};
for (const [k, lines] of Object.entries(data)) {{
  out[k] = HandoffCore.assembleLines(lines || []);
}}
process.stdout.write(JSON.stringify(out));
"""
    r = subprocess.run(["node", "-e", js_code], capture_output=True, text=True, check=True)
    tmp_in.unlink(missing_ok=True)
    return json.loads(r.stdout)


def evaluate_model(
    model_key: str,
    detector: LayoutDetector | None,
    d2a_items: list[dict[str, Any]],
    d2b_pages: list[dict[str, Any]],
    stress_pages: list[dict[str, Any]],
    vision_by_id: dict[str, dict[str, Any]],
    js_assembled: dict[str, str],
    conf_thr: float = 0.35,
) -> dict[str, Any]:
    """Evaluate either 1D JS heuristic (`detector=None`) or a DocLayout ONNX model + XY-Cut++."""
    is_baseline = detector is None

    # ── 1. BM-Docs D2a (20 PNGs, 5 buckets x 4) ──
    d2a_by_bucket: dict[str, list[float]] = {}
    d2a_strict_2col = 0
    d2a_missing_anchors = 0
    d2a_total_anchors = 0
    d2a_dropped_lines = 0
    d2a_total_lines = 0
    d2a_details = []

    for item in d2a_items:
        vid = f"d2a::{item['id']}"
        vrec = vision_by_id[vid]
        if is_baseline:
            text = js_assembled[vid]
            dropped = []
            tot_ln = len(vrec["lines"])
        else:
            dets, ow, oh = detector.predict(pathlib.Path(item["pngPath"]), score_thr=0.05)
            asm = assemble_with_layout(vrec["lines"], dets, ow, oh, conf_thr=conf_thr, guarded_strip=True)
            text = asm["text"]
            dropped = asm["dropped_lines"]
            tot_ln = asm["total_line_count"]

        ro = compute_reading_order_accuracy(item["readingOrderBlocks"], text)
        d2a_by_bucket.setdefault(item["bucket"], []).append(ro["accuracyPct"])
        if item["bucket"] == "en_two_col" and ro["strictPass"]:
            d2a_strict_2col += 1
        d2a_missing_anchors += ro["missingAnchors"]
        d2a_total_anchors += len(item["readingOrderBlocks"])
        d2a_dropped_lines += len(dropped)
        d2a_total_lines += tot_ln
        d2a_details.append({"id": item["id"], "bucket": item["bucket"], "roPct": ro["accuracyPct"], "dropped": dropped})

    d2a_all = [x["roPct"] for x in d2a_details]
    d2a_summary = {
        "readingOrderMeanPct": round(sum(d2a_all) / len(d2a_all), 2),
        "byBucket": {b: round(sum(vs) / len(vs), 2) for b, vs in d2a_by_bucket.items()},
        "enTwoColStrictPass": f"{d2a_strict_2col}/4",
        "bodyFalseDropLineRatePct": round((d2a_dropped_lines / max(d2a_total_lines, 1)) * 100.0, 3),
        "droppedLinesCount": d2a_dropped_lines,
        "totalLinesCount": d2a_total_lines,
    }

    # ── 2. BM-Docs D2b (en-zh-twocol-untagged.pdf, 2 pages) ──
    d2b_ro_scores = []
    d2b_hf_total = 0
    d2b_hf_stripped = 0
    d2b_body_total = 0
    d2b_body_kept = 0
    d2b_page_details = []

    for pg in d2b_pages:
        vid = f"d2b::p{pg['page']}"
        vrec = vision_by_id[vid]
        if is_baseline:
            text = js_assembled[vid]
            dropped = []
        else:
            dets, ow, oh = detector.predict(pathlib.Path(pg["pngPath"]), score_thr=0.05)
            asm = assemble_with_layout(vrec["lines"], dets, ow, oh, conf_thr=conf_thr, guarded_strip=True)
            text = asm["text"]
            dropped = asm["dropped_lines"]

        ro = compute_reading_order_accuracy(pg["readingOrderBlocks"], text)
        d2b_ro_scores.append(ro["accuracyPct"])

        # Check header/footer stripping
        hay = normalize_for_anchor(text)
        for htxt in pg["headerTexts"] + pg["footerTexts"]:
            d2b_hf_total += 1
            hn = normalize_for_anchor(htxt)
            # For single-digit page number "1"/"2", check if any standalone line == htxt survived
            if len(hn) <= 2:
                survived = any(ln.strip() == htxt.strip() for ln in text.splitlines())
            else:
                survived = hn in hay
            if not survived:
                d2b_hf_stripped += 1

        # Check body sentinel retention
        for sent in pg["bodySentinels"]:
            d2b_body_total += 1
            if find_anchor_offset(hay, sent) >= 0:
                d2b_body_kept += 1

        d2b_page_details.append({
            "page": pg["page"],
            "lang": pg["lang"],
            "roPct": ro["accuracyPct"],
            "strictPass": ro["strictPass"],
            "droppedLines": dropped,
        })

    d2b_summary = {
        "readingOrderMeanPct": round(sum(d2b_ro_scores) / len(d2b_ro_scores), 2),
        "p1EnRoPct": d2b_page_details[0]["roPct"],
        "p2ZhRoPct": d2b_page_details[1]["roPct"],
        "headerFooterStripped": f"{d2b_hf_stripped}/{d2b_hf_total}",
        "bodySentinelKept": f"{d2b_body_kept}/{d2b_body_total}",
        "bodyFalseDropRatePct": round(((d2b_body_total - d2b_body_kept) / max(d2b_body_total, 1)) * 100.0, 3),
        "pages": d2b_page_details,
    }

    # ── 3. 12 CC0-1.0 Layout Stress Pages ──
    gt_by_cls: dict[str, dict[str, list[list[float]]]] = {c: {} for c in UNIFIED_CLASSES}
    pred_by_cls: dict[str, dict[str, list[tuple[float, list[float]]]]] = {c: {} for c in UNIFIED_CLASSES}

    stress_ro_scores = []
    stress_ocr_readable_ro_scores = []
    stress_region_ro_scores = []
    stress_page_details = []
    raw_body_gt = 0
    raw_body_dropped = 0
    pipe_body_anchors_total = 0
    pipe_body_anchors_dropped = 0
    pipe_body_lines_total = 0
    pipe_body_lines_dropped = 0
    hf_det_total = 0
    hf_det_tp = 0
    hf_strip_gt_total = 0
    hf_strip_gt_hit = 0

    for sp in stress_pages:
        pid = sp["id"]
        vid = f"stress::{pid}"
        vrec = vision_by_id[vid]
        ow, oh = float(sp["width"]), float(sp["height"])

        for blk in sp["blocks"]:
            gt_by_cls[blk["label"]].setdefault(pid, []).append(blk["bbox"])

        if is_baseline:
            text = js_assembled[vid]
            dets = []
            dropped_lines = []
            reg_ro = None
        else:
            dets, _, _ = detector.predict(pathlib.Path(sp["pngPath"]), score_thr=0.05)
            for d in dets:
                if d["label"] in pred_by_cls:
                    pred_by_cls[d["label"]].setdefault(pid, []).append((d["score"], d["bbox"]))

            # Raw detector header/footer precision & raw block-level body false-drop
            active_dets = [d for d in dets if d["score"] >= conf_thr]
            gt_hf = [b["bbox"] for b in sp["blocks"] if b["label"] in ("header", "footer")]
            gt_body = [b for b in sp["blocks"] if b["is_body"]]

            for d in active_dets:
                if d["label"] in ("header", "footer"):
                    hf_det_total += 1
                    if any(box_iou(d["bbox"], gb) >= 0.30 or box_ioa(d["bbox"], gb) >= 0.50 or box_ioa(gb, d["bbox"]) >= 0.50 for gb in gt_hf):
                        hf_det_tp += 1

            for gb in gt_body:
                raw_body_gt += 1
                hf_cov = max((box_ioa(gb["bbox"], d["bbox"]) for d in active_dets if d["label"] in ("header", "footer")), default=0.0)
                body_cov = max((box_ioa(gb["bbox"], d["bbox"]) for d in active_dets if d["label"] not in ("header", "footer")), default=0.0)
                if hf_cov >= 0.50 and body_cov < 0.35:
                    raw_body_dropped += 1

            # Guarded XY-Cut++ pipeline assembly
            asm = assemble_with_layout(vrec["lines"], dets, ow, oh, conf_thr=conf_thr, guarded_strip=True)
            text = asm["text"]
            dropped_lines = asm["dropped_lines"]

            # OCR-free region-level reading order over ALL detected body regions (including figures/formulas/ja-vertical)
            kept_body_dets = _dedupe_overlapping_regions(
                [d for d in active_dets if not is_safe_margin_strip(d, ow, oh, guarded=True)],
                ow,
                oh,
            )
            ordered_pure_dets = xy_cut_plus_plus(kept_body_dets, ow, oh)
            reg_ro = compute_region_reading_order_accuracy(gt_body, ordered_pure_dets)
            stress_region_ro_scores.append(reg_ro["accuracyPct"])

            # Measure OCR-line-level body false-drop rate using DOM GT boxes
            for ln in vrec["lines"]:
                b = ln["box"]
                lb = [b["x"] * ow, b["y"] * oh, (b["x"] + b["w"]) * ow, (b["y"] + b["h"]) * oh]
                in_gt_body = any(box_ioa(lb, gb["bbox"]) >= 0.50 for gb in gt_body)
                in_gt_hf = any(box_ioa(lb, hb) >= 0.50 for hb in gt_hf)
                if in_gt_body and not in_gt_hf:
                    pipe_body_lines_total += 1
                    if ln["text"].strip() in dropped_lines:
                        pipe_body_lines_dropped += 1

            # Measure how many GT header/footer blocks were stripped
            hay = normalize_for_anchor(text)
            for hb in [b for b in sp["blocks"] if not b["is_body"]]:
                hf_strip_gt_total += 1
                anc = hb.get("anchor", "")
                if anc:
                    an = normalize_for_anchor(anc)
                    if len(an) <= 4:
                        survived = any(ln.strip() == anc.strip() for ln in text.splitlines())
                    else:
                        survived = an in hay
                    if not survived:
                        hf_strip_gt_hit += 1

        # Reading order accuracy over ALL GT body anchors AND over Vision-OCR-readable body anchors
        anchors = sp["reading_order_anchors"]
        base_hay = normalize_for_anchor(js_assembled[vid])
        readable_anchors = [a for a in anchors if find_anchor_offset(base_hay, a) >= 0]

        ro_all = compute_reading_order_accuracy(anchors, text)
        ro_readable = compute_reading_order_accuracy(readable_anchors, text)
        stress_ro_scores.append(ro_all["accuracyPct"])
        stress_ocr_readable_ro_scores.append(ro_readable["accuracyPct"])

        cur_hay = normalize_for_anchor(text)
        for anc in readable_anchors:
            pipe_body_anchors_total += 1
            if find_anchor_offset(cur_hay, anc) < 0:
                pipe_body_anchors_dropped += 1

        stress_page_details.append({
            "id": pid,
            "category": sp["category"],
            "roReadablePct": ro_readable["accuracyPct"],
            "roReadableStrict": ro_readable["strictPass"],
            "roAllAnchorsPct": ro_all["accuracyPct"],
            "roRegionPct": None if reg_ro is None else reg_ro["accuracyPct"],
            "roRegionStrict": None if reg_ro is None else reg_ro["strictPass"],
            "ocrUnreadableAnchors": len(anchors) - len(readable_anchors),
            "droppedLines": dropped_lines,
        })

    per_class = {}
    if not is_baseline:
        for c in UNIFIED_CLASSES:
            per_class[c] = compute_ap_for_class(gt_by_cls[c], pred_by_cls[c], iou_thr=0.50, eval_conf_thr=conf_thr)
        ap_vals = [v["ap50"] for v in per_class.values() if v["ap50"] is not None]
        map50 = round(sum(ap_vals) / max(len(ap_vals), 1), 2)
    else:
        map50 = None

    stress_summary = {
        "readingOrderMeanPct": round(sum(stress_ocr_readable_ro_scores) / len(stress_ocr_readable_ro_scores), 2),
        "strictPassPages": f"{sum(1 for p in stress_page_details if p['roReadableStrict'])}/{len(stress_page_details)}",
        "readingOrderAllAnchorsPct": round(sum(stress_ro_scores) / len(stress_ro_scores), 2),
        "regionReadingOrderMeanPct": None if is_baseline else round(sum(stress_region_ro_scores) / len(stress_region_ro_scores), 2),
        "regionStrictPassPages": None if is_baseline else f"{sum(1 for p in stress_page_details if p['roRegionStrict'])}/{len(stress_page_details)}",
        "mAP50": map50,
        "formulaRecall50": None if is_baseline else per_class["formula"]["recall"],
        "formulaAP50": None if is_baseline else per_class["formula"]["ap50"],
        "tableAP50": None if is_baseline else per_class["table"]["ap50"],
        "tableRecall50": None if is_baseline else per_class["table"]["recall"],
        "codeAP50": None if is_baseline else per_class["code"]["ap50"],
        "codeRecall50": None if is_baseline else per_class["code"]["recall"],
        "headerFooterPrecisionPct": None if is_baseline else round((hf_det_tp / max(hf_det_total, 1)) * 100.0, 2),
        "headerFooterStripped": None if is_baseline else f"{hf_strip_gt_hit}/{hf_strip_gt_total}",
        "rawDetectorBodyFalseDropPct": None if is_baseline else round((raw_body_dropped / max(raw_body_gt, 1)) * 100.0, 3),
        "pipelineBodyLineFalseDropPct": 0.0 if is_baseline else round((pipe_body_lines_dropped / max(pipe_body_lines_total, 1)) * 100.0, 3),
        "pipelineBodyAnchorFalseDropPct": 0.0 if is_baseline else round((pipe_body_anchors_dropped / max(pipe_body_anchors_total, 1)) * 100.0, 3),
        "perClass": per_class,
        "pages": stress_page_details,
    }

    return {
        "model": model_key,
        "confThreshold": conf_thr,
        "d2a": d2a_summary,
        "d2b": d2b_summary,
        "stress": stress_summary,
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="BEL-465 DocLayout zero-shot benchmark")
    parser.add_argument("--conf", type=float, default=0.35, help="Detection confidence threshold")
    parser.add_argument("--out", type=pathlib.Path, default=WORK_DIR / "bench_doclayout_report.json")
    args = parser.parse_args(argv)

    d2a_items = json.loads((D2_DIR / "d2a_manifest.json").read_text(encoding="utf-8"))["items"]
    d2b_pages = json.loads((D2_DIR / "d2b_gt.json").read_text(encoding="utf-8"))["pages"]
    stress_pages = json.loads((D2_DIR / "stress_gt.json").read_text(encoding="utf-8"))["pages"]
    vision_data = json.loads((D2_DIR / "vision_ocr_accurate.json").read_text(encoding="utf-8"))
    vision_by_id = {r["id"]: r for r in vision_data["results"]}

    print("Running production JS baseline (app/quick-core.js HandoffCore.assembleLines)...", flush=True)
    js_assembled = run_production_js_heuristic(vision_data["results"])

    candidates = [
        ("baseline_1d_heuristic", None),
        ("pp_doclayout_s_fp32", LayoutDetector("PP-DocLayout-S FP32", MODELS_DIR / "pp_doclayout_s_fp32.onnx", "pp", 480)),
        ("pp_doclayout_m_fp32", LayoutDetector("PP-DocLayout-M FP32", MODELS_DIR / "pp_doclayout_m_fp32.onnx", "pp", 640)),
        ("pp_doclayout_m_fp16", LayoutDetector("PP-DocLayout-M FP16", MODELS_DIR / "pp_doclayout_m_fp16.onnx", "pp", 640)),
        ("egret_medium_int8_qint8", LayoutDetector("Egret-Medium INT8(QInt8)", MODELS_DIR / "egret_medium_int8_qint8.onnx", "egret", 640)),
        ("egret_medium_int8_quint8", LayoutDetector("Egret-Medium INT8(QUInt8)", MODELS_DIR / "egret_medium_int8.onnx", "egret", 640)),
        ("egret_medium_fp32", LayoutDetector("Egret-Medium FP32", MODELS_DIR / "egret_medium_fp32.onnx", "egret", 640)),
    ]

    reports = {}
    for key, det in candidates:
        print(f"Evaluating {key}...", flush=True)
        rep = evaluate_model(key, det, d2a_items, d2b_pages, stress_pages, vision_by_id, js_assembled, conf_thr=args.conf)
        reports[key] = rep
        st = rep["stress"]
        print(
            f"  [{key:24s}] D2a RO={rep['d2a']['readingOrderMeanPct']:6.2f}% (2col={rep['d2a']['byBucket']['en_two_col']:5.1f}%) | "
            f"D2b RO={rep['d2b']['readingOrderMeanPct']:6.2f}% (HF={rep['d2b']['headerFooterStripped']}) | "
            f"Stress OCR-RO={st['readingOrderMeanPct']:6.2f}% ({st['strictPassPages']}) RegRO={str(st['regionReadingOrderMeanPct']):>6s} | "
            f"mAP50={str(st['mAP50']):>6s} FormRec={str(st['formulaRecall50']):>6s} TblAP={str(st['tableAP50']):>6s} "
            f"CodeAP={str(st['codeAP50']):>6s} HF-P={str(st['headerFooterPrecisionPct']):>6s} Drop={st['pipelineBodyLineFalseDropPct']:.3f}%",
            flush=True,
        )

    args.out.write_text(json.dumps(reports, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(f"\nSaved full benchmark report -> {args.out}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
