from __future__ import annotations

import logging
import os
import re
from time import perf_counter
from typing import Any

import cv2
import numpy as np

from app.services.image_preprocessing import preprocess
from app.services.ocr_engine import recognize_image
from app.utils.geometry import (
    bbox_center,
    iou_bbox,
    point_in_polygon,
    polygon_centroid,
    polygon_intersection_area,
    polygon_to_bbox,
    text_orientation,
)

_CJK_RE = re.compile(
    r"[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af]"
)
_PUNCT_RE = re.compile(r"[。、！？!?.,:;…‥「」『』（）()\[\]【】・ー〜～\-—]")

def text_quality(text: str, language: str) -> float:
    return _text_quality(text, language)


def is_weak_text(text: str, language: str) -> bool:
    return _is_weak_text(text, language)


logger = logging.getLogger(__name__)

_MIN_CANDIDATE_CONFIDENCE = 0.25
_DEFAULT_MAX_BUBBLES = int(os.getenv("BUBBLE_OCR_MAX_BUBBLES", "24"))
_DEFAULT_BUDGET_SECONDS = float(os.getenv("BUBBLE_OCR_BUDGET_S", "45"))
_MAX_DETAILS = 40


def _as_points(polygon: Any) -> np.ndarray | None:
    try:
        points = np.asarray(polygon, dtype=np.float64)
    except (TypeError, ValueError):
        return None
    if (
        points.ndim != 2
        or points.shape[1] != 2
        or len(points) < 3
        or not np.isfinite(points).all()
    ):
        return None
    return points


def _bubble_points(bubble: dict[str, Any]) -> np.ndarray | None:
    return _as_points(bubble.get("interior_polygon") or bubble.get("polygon"))


def _is_dark_crop(crop: np.ndarray) -> bool:
    # ``build_bubble_crop`` already replaced everything outside the balloon
    # with the balloon's own background colour, so the whole crop is a fair
    # sample.  Do not drop zero pixels: a pure black balloon would otherwise
    # look bright because only its white lettering survives.
    gray = cv2.cvtColor(crop, cv2.COLOR_BGR2GRAY)
    if gray.size == 0:
        return False
    return float(np.median(gray)) < 120.0


def build_bubble_crop(
    image_bgr: np.ndarray,
    bubble: dict[str, Any],
    pad_ratio: float = 0.06,
    target_short: float = 512.0,
    max_side: float = 1600.0,
) -> dict[str, Any] | None:
    """Return a border-free, upscaled crop of a balloon interior.

    Everything outside the detected interior polygon is replaced with the
    balloon's own median background colour.  This stops panel artwork and the
    balloon outline from being fed to the recognizer while keeping text that
    sits close to the boundary.
    """
    points = _bubble_points(bubble)
    if points is None:
        return None
    height, width = image_bgr.shape[:2]
    x0 = max(0, int(np.floor(points[:, 0].min())))
    y0 = max(0, int(np.floor(points[:, 1].min())))
    x1 = min(width, int(np.ceil(points[:, 0].max())))
    y1 = min(height, int(np.ceil(points[:, 1].max())))
    if x1 - x0 < 6 or y1 - y0 < 6:
        return None
    pad = int(round(max(x1 - x0, y1 - y0) * max(0.0, pad_ratio)))
    x0, y0 = max(0, x0 - pad), max(0, y0 - pad)
    x1, y1 = min(width, x1 + pad), min(height, y1 + pad)
    crop = image_bgr[y0:y1, x0:x1].copy()
    local = points - [x0, y0]
    mask = np.zeros(crop.shape[:2], dtype=np.uint8)
    cv2.fillPoly(mask, [np.rint(local).astype(np.int32)], 255)
    # Peel one pixel so the anti-aliased outline does not become "text".
    mask = cv2.erode(mask, np.ones((3, 3), np.uint8))
    if not cv2.countNonZero(mask):
        return None
    inside = crop[mask > 0]
    background = (
        np.median(inside.reshape(-1, 3), axis=0)
        if inside.size
        else np.array([255.0, 255.0, 255.0])
    )
    crop[mask == 0] = background.astype(np.uint8)

    crop_width, crop_height = x1 - x0, y1 - y0
    short = max(1, min(crop_width, crop_height))
    scale = max(1.0, min(4.0, target_short / short))
    if max(crop_width, crop_height) * scale > max_side:
        scale = max_side / max(crop_width, crop_height)
    if abs(scale - 1.0) > 0.01 and scale > 0:
        crop = cv2.resize(
            crop, None, fx=scale, fy=scale, interpolation=cv2.INTER_CUBIC
        )
    return {
        "crop": crop,
        "origin": (x0, y0),
        "scale": scale,
        "dark": _is_dark_crop(crop),
        "bubble_polygon": points,
        "bubble_bbox": polygon_to_bbox(points.tolist()),
    }


def _bubble_variants(crop: np.ndarray, dark: bool) -> dict[str, np.ndarray]:
    gray = cv2.cvtColor(crop, cv2.COLOR_BGR2GRAY)
    clahe = cv2.createCLAHE(clipLimit=2.0, tileGridSize=(8, 8))
    contrast = cv2.cvtColor(clahe.apply(gray), cv2.COLOR_GRAY2BGR)
    if dark:
        return {
            "bubble_invert": cv2.bitwise_not(crop),
            "bubble_invert_contrast": cv2.bitwise_not(contrast),
            "bubble_invert_binary": cv2.bitwise_not(
                preprocess(crop, {"grayscale": True, "threshold": "otsu"})
            ),
        }
    binary = preprocess(crop, {"grayscale": True, "threshold": "otsu"})
    return {
        "bubble_upscale": crop,
        "bubble_contrast": contrast,
        "bubble_binary": binary,
    }


def _letter_count(text: str) -> int:
    cjk = len(_CJK_RE.findall(text))
    latin = sum(1 for char in text if char.isascii() and char.isalpha())
    digits = sum(1 for char in text if char.isdigit())
    return cjk + latin + digits


def _map_region(
    item: dict[str, Any],
    crop_info: dict[str, Any],
    variant: str,
    language: str,
) -> dict[str, Any] | None:
    polygon = item.get("polygon") or []
    points = _as_points(polygon)
    if points is None:
        return None
    text = (item.get("text") or "").strip()
    if not text:
        return None
    confidence = float(item.get("confidence") or 0.0)
    if confidence < _MIN_CANDIDATE_CONFIDENCE:
        return None
    # A streak of wave dashes or punctuation is usually a sound effect or the
    # balloon outline, not dialogue.  Keep only high-confidence punctuation.
    if _letter_count(text) == 0 and confidence < 0.80:
        return None
    x0, y0 = crop_info["origin"]
    scale = max(crop_info["scale"], 1e-6)
    mapped = [[x0 + float(px) / scale, y0 + float(py) / scale] for px, py in points]
    bbox = polygon_to_bbox(mapped)
    if bbox[2] < 3 or bbox[3] < 3:
        return None
    center = polygon_centroid(mapped)
    bubble_polygon = crop_info["bubble_polygon"]
    bubble_bbox = crop_info["bubble_bbox"]
    center_inside = point_in_polygon(center, bubble_polygon)
    bbox_overlap = iou_bbox(bbox, bubble_bbox)
    if not center_inside and bbox_overlap < 0.20:
        return None
    quality = _text_quality(text, language)
    if quality <= 0.0:
        return None
    return {
        "polygon": mapped,
        "bbox": bbox,
        "center": center,
        "text": text,
        "confidence": confidence,
        "variant": variant,
        "quality": quality,
        "rank": confidence * quality,
        "orientation": text_orientation(mapped),
    }


def _text_quality(text: str, language: str) -> float:
    cleaned = (text or "").strip()
    if not cleaned:
        return 0.0
    length = len(cleaned)
    cjk = len(_CJK_RE.findall(cleaned))
    punctuation = len(_PUNCT_RE.findall(cleaned))
    latin = sum(1 for char in cleaned if char.isascii() and char.isalpha())
    digits = sum(1 for char in cleaned if char.isdigit())
    other = max(0, length - cjk - punctuation - latin - digits)
    usable = cjk + punctuation + latin + digits
    fraction = usable / length
    quality = 0.35 + 0.65 * fraction
    if cjk + latin + digits == 0:
        quality *= 0.35
    if language in ("ja", "zh", "ko"):
        # A lone Latin fragment inside Japanese dialogue is usually a clipped
        # glyph or a bubble outline, not a word.
        if cjk == 0 and length <= 2:
            quality *= 0.55
    if other > length * 0.35:
        quality *= 0.4
    if digits >= max(1, int(length * 0.8)) and length <= 3:
        quality *= 0.45
    if length == 1:
        quality *= 0.60
    if length > 80:
        quality *= 0.75
    return round(max(0.0, min(1.0, quality)), 4)


def _is_weak_text(text: str, language: str) -> bool:
    cleaned = (text or "").strip()
    if not cleaned:
        return True
    if len(cleaned) <= 1:
        # A single kanji/kana at high confidence is a real line (「の」「目」),
        # not a fragment; a lone Latin letter, digit, or mark usually is.
        return not bool(_CJK_RE.match(cleaned))
    digits = sum(1 for char in cleaned if char.isdigit())
    if len(cleaned) <= 4 and digits >= max(1, int(len(cleaned) * 0.75)):
        return True
    cjk = len(_CJK_RE.findall(cleaned))
    latin = sum(1 for char in cleaned if char.isascii() and char.isalpha())
    if language in ("ja", "zh", "ko") and cjk == 0 and latin <= 2:
        return True
    return False


def _needs_refinement(region: dict[str, Any], threshold: float, language: str) -> bool:
    text = (region.get("text") or "").strip()
    confidence = float(region.get("confidence") or 0.0)
    if region.get("status") in ("failed", "low_confidence"):
        return True
    if confidence < max(0.80, threshold):
        return True
    return _is_weak_text(text, language)


def _reading_order(
    candidates: list[dict[str, Any]], orientation: str
) -> list[dict[str, Any]]:
    if orientation == "vertical":
        return sorted(candidates, key=lambda item: (-item["bbox"][0], item["bbox"][1]))
    return sorted(candidates, key=lambda item: (item["bbox"][1], item["bbox"][0]))


def _dedupe_candidates(candidates: list[dict[str, Any]]) -> list[dict[str, Any]]:
    kept: list[dict[str, Any]] = []
    for candidate in sorted(candidates, key=lambda item: item["rank"], reverse=True):
        duplicate = None
        for existing in kept:
            if iou_bbox(candidate["bbox"], existing["bbox"]) >= 0.60:
                duplicate = existing
                break
            if candidate["text"] == existing["text"]:
                overlap = polygon_intersection_area(
                    candidate["polygon"], existing["polygon"]
                )
                smaller = min(
                    candidate["bbox"][2] * candidate["bbox"][3],
                    existing["bbox"][2] * existing["bbox"][3],
                )
                if smaller > 0 and overlap / smaller >= 0.55:
                    duplicate = existing
                    break
        if duplicate is None:
            kept.append(candidate)
    return kept


def _join_candidate_text(candidates: list[dict[str, Any]], language: str) -> str:
    texts = [item["text"] for item in candidates]
    if not texts:
        return ""
    if language == "en" or any(
        char.isascii() and char.isalpha() for text in texts for char in text
    ):
        return " ".join(texts)
    return "".join(texts)


def _combine_candidates(
    candidates: list[dict[str, Any]], orientation: str, language: str
) -> dict[str, Any]:
    ordered = _reading_order(_dedupe_candidates(candidates), orientation)
    # If one result contains another, it is the same line detected twice.
    if len(ordered) > 1:
        filtered: list[dict[str, Any]] = []
        for candidate in sorted(ordered, key=lambda item: len(item["text"]), reverse=True):
            if any(
                candidate is not other
                and candidate["text"] in other["text"]
                and candidate["text"] != other["text"]
                for other in ordered
            ):
                continue
            filtered.append(candidate)
        if filtered:
            ordered = _reading_order(filtered, orientation)
    weights = [max(1, len(item["text"])) for item in ordered]
    confidence = sum(
        item["confidence"] * weight for item, weight in zip(ordered, weights)
    ) / max(1, sum(weights))
    best = max(ordered, key=lambda item: item["rank"])
    return {
        "text": _join_candidate_text(ordered, language),
        "confidence": confidence,
        "variant": best["variant"],
        "candidates": ordered,
    }


def _should_replace(
    old_text: str,
    old_confidence: float,
    new_text: str,
    new_confidence: float,
    language: str,
    threshold: float,
) -> bool:
    old_text = (old_text or "").strip()
    new_text = (new_text or "").strip()
    if not new_text:
        return False
    if old_text == new_text:
        return new_confidence > old_confidence + 0.001
    if not old_text:
        return new_confidence >= max(0.60, threshold)
    old_quality = _text_quality(old_text, language)
    new_quality = _text_quality(new_text, language)
    old_score = old_confidence * old_quality
    new_score = new_confidence * new_quality
    unreliable_old = (
        old_confidence < max(0.80, threshold)
        or old_quality < 0.50
        or _is_weak_text(old_text, language)
    )
    if unreliable_old:
        return (
            new_confidence >= old_confidence - 0.08
            and new_score >= old_score * 0.90
            and len(new_text) >= min(len(old_text), 1)
        )
    if (
        new_confidence >= old_confidence + 0.06
        and new_score >= old_score * 1.10
    ):
        return True
    if (
        len(new_text) >= len(old_text) + 2
        and new_confidence >= old_confidence - 0.03
        and new_quality > old_quality
    ):
        return True
    return False


def _overlaps_old_region(
    candidate: dict[str, Any], old_bbox: list[int], old_polygon: np.ndarray
) -> bool:
    ox, oy, ow, oh = old_bbox
    cx, cy, cw, ch = candidate["bbox"]
    inter_w = max(0, min(ox + ow, cx + cw) - max(ox, cx))
    inter_h = max(0, min(oy + oh, cy + ch) - max(oy, cy))
    intersection = inter_w * inter_h
    if intersection <= 0:
        return False
    if intersection / max(1, ow * oh) >= 0.20:
        return True
    if point_in_polygon(candidate["center"], old_polygon):
        return True
    old_center = bbox_center(old_bbox)
    return point_in_polygon(old_center, candidate["polygon"]) and intersection > 0


def _overlaps_any_region(
    candidate: dict[str, Any], regions: list[dict[str, Any]]
) -> bool:
    cx, cy, cw, ch = candidate["bbox"]
    for region in regions:
        bbox = region.get("bbox") or []
        if len(bbox) != 4:
            continue
        ox, oy, ow, oh = bbox
        inter_w = max(0, min(ox + ow, cx + cw) - max(ox, cx))
        inter_h = max(0, min(oy + oh, cy + ch) - max(oy, cy))
        intersection = inter_w * inter_h
        if intersection <= 0:
            continue
        if intersection / max(1, min(cw * ch, ow * oh)) >= 0.30:
            return True
        polygon = _as_points(region.get("polygon"))
        if polygon is not None and point_in_polygon(
            (cx + cw / 2.0, cy + ch / 2.0), polygon
        ):
            return True
    return False


def _pool_overlaps_old(
    pool: list[dict[str, Any]], old_regions: list[dict[str, Any]]
) -> bool:
    for old in old_regions:
        old_polygon = _as_points(old.get("polygon"))
        old_bbox = old.get("bbox") or []
        if old_polygon is None or len(old_bbox) != 4:
            continue
        if any(_overlaps_old_region(item, old_bbox, old_polygon) for item in pool):
            return True
    return False


def _refine_bubble(
    bubble: dict[str, Any],
    regions: list[dict[str, Any]],
    regions_by_id: dict[str, dict[str, Any]],
    old_regions: list[dict[str, Any]],
    crop_info: dict[str, Any],
    language: str,
    threshold: float,
    budget_deadline: float,
) -> dict[str, Any]:
    variants = _bubble_variants(crop_info["crop"], crop_info["dark"])
    pool: list[dict[str, Any]] = []
    variants_used: list[str] = []
    for index, (name, variant_image) in enumerate(variants.items()):
        if perf_counter() >= budget_deadline:
            break
        # The third variant is a fallback for empty balloons and for balloons
        # where the first two passes found no line overlapping existing text.
        if index >= 2 and old_regions and _pool_overlaps_old(pool, old_regions):
            break
        try:
            raw = recognize_image(variant_image, language)
        except Exception:  # noqa: BLE001
            continue
        variants_used.append(name)
        for item in raw:
            mapped = _map_region(item, crop_info, name, language)
            if mapped is not None:
                pool.append(mapped)
        if old_regions and _pool_overlaps_old(pool, old_regions):
            break

    pool = _dedupe_candidates(pool)
    updated = 0
    added = 0
    changes: list[dict[str, Any]] = []

    # Assign every candidate line to the single best-overlapping old region.
    # A free-for-all overlap test would let the first line of a multi-line
    # balloon swallow the whole balloon and duplicate its text.
    parsed_old: list[tuple[int, np.ndarray, list[int]]] = []
    for index, old in enumerate(old_regions):
        old_polygon = _as_points(old.get("polygon"))
        old_bbox = old.get("bbox") or []
        if old_polygon is None or len(old_bbox) != 4:
            continue
        parsed_old.append((index, old_polygon, old_bbox))

    assignments: dict[int, list[dict[str, Any]]] = {
        index: [] for index, _polygon, _bbox in parsed_old
    }
    for candidate in pool:
        best_index: int | None = None
        best_score = 0.0
        cx, cy, cw, ch = candidate["bbox"]
        for index, old_polygon, old_bbox in parsed_old:
            ox, oy, ow, oh = old_bbox
            inter_w = max(0, min(ox + ow, cx + cw) - max(ox, cx))
            inter_h = max(0, min(oy + oh, cy + ch) - max(oy, cy))
            intersection = inter_w * inter_h
            center_inside = point_in_polygon(candidate["center"], old_polygon)
            if intersection <= 0 and not center_inside:
                continue
            fraction = intersection / max(1, min(cw * ch, ow * oh))
            if not center_inside and fraction < 0.20:
                continue
            score = fraction + (0.5 if center_inside else 0.0)
            if score > best_score:
                best_score = score
                best_index = index
        if best_index is not None:
            assignments[best_index].append(candidate)

    for index, old in enumerate(old_regions):
        old_polygon = _as_points(old.get("polygon"))
        old_bbox = old.get("bbox") or []
        if old_polygon is None or len(old_bbox) != 4:
            continue
        matches = assignments.get(index, [])
        if not matches:
            continue
        combined = _combine_candidates(
            matches, old.get("orientation") or "horizontal", language
        )
        if not _should_replace(
            old.get("text") or "",
            float(old.get("confidence") or 0.0),
            combined["text"],
            combined["confidence"],
            language,
            threshold,
        ):
            continue
        change = {
            "region_id": old.get("region_id"),
            "from": old.get("text"),
            "to": combined["text"],
            "confidence_from": round(float(old.get("confidence") or 0.0), 4),
            "confidence_to": round(combined["confidence"], 4),
            "variant": combined["variant"],
        }
        old["text"] = combined["text"]
        old["confidence"] = round(float(combined["confidence"]), 6)
        old["preprocess_variant"] = combined["variant"]
        updated += 1
        changes.append(change)

    # Empty balloons are the one case where new regions are safe to add: there
    # is no existing segmentation to duplicate.
    if not old_regions:
        next_index = 0
        for region_id in regions_by_id:
            prefix, _, number = region_id.rpartition("_")
            if prefix == "ocr" and number.isdigit():
                next_index = max(next_index, int(number) + 1)
        added_texts: set[str] = set()
        for candidate in sorted(pool, key=lambda item: item["rank"], reverse=True):
            if candidate["confidence"] < 0.80 or candidate["quality"] < 0.50:
                continue
            if candidate["text"] in added_texts:
                continue
            if _overlaps_any_region(candidate, regions):
                # The first pass already caught this line somewhere else; do
                # not create a duplicate region for it.
                continue
            region_id = f"ocr_{next_index:03d}"
            next_index += 1
            region = {
                "region_id": region_id,
                "text": candidate["text"],
                "bbox": candidate["bbox"],
                "polygon": candidate["polygon"],
                "confidence": round(float(candidate["confidence"]), 6),
                "orientation": candidate["orientation"],
                "language": language,
                "status": "ok",
                "enabled": True,
                "preprocess_variant": candidate["variant"],
            }
            old_regions.append(region)
            regions.append(region)
            regions_by_id[region_id] = region
            added_texts.add(candidate["text"])
            added += 1
            changes.append(
                {
                    "region_id": region_id,
                    "from": None,
                    "to": candidate["text"],
                    "confidence_from": None,
                    "confidence_to": round(float(candidate["confidence"]), 4),
                    "variant": candidate["variant"],
                }
            )

    return {
        "bubble_id": bubble.get("bubble_id"),
        "variants": variants_used,
        "regions_updated": updated,
        "regions_added": added,
        "changes": changes,
    }


def refine_ocr_with_bubbles(
    image_bgr: np.ndarray,
    regions: list[dict[str, Any]],
    bubbles: list[dict[str, Any]],
    language: str,
    confidence_threshold: float = 0.5,
    max_bubbles: int = _DEFAULT_MAX_BUBBLES,
    budget_seconds: float = _DEFAULT_BUDGET_SECONDS,
) -> tuple[list[dict[str, Any]], list[str], dict[str, Any]]:
    """Re-recognize dialogue inside detected balloons and reconcile results.

    Existing OCR polygons and IDs stay authoritative.  A balloon crop is only
    allowed to replace text when the new result is more reliable, and it may
    only add regions when the balloon had no associated text at all.
    """
    started = perf_counter()
    deadline = started + max(1.0, budget_seconds)
    warnings: list[str] = []
    details: list[dict[str, Any]] = []
    page_area = float(image_bgr.shape[0] * image_bgr.shape[1])
    regions_by_id = {
        region["region_id"]: region
        for region in regions
        if region.get("region_id")
    }
    updated = 0
    added = 0
    refined_bubbles = 0
    considered = 0
    skipped_for_budget = False
    processed_regions: set[str] = set()
    handled_region_ids: set[str] = set()

    priority: list[tuple[int, dict[str, Any], list[dict[str, Any]]]] = []
    for bubble in bubbles:
        if bubble.get("kind", bubble.get("bubble_type")) != "speech_bubble":
            continue
        bbox = bubble.get("bbox") or []
        if len(bbox) != 4:
            continue
        area = float(bubble.get("area") or (bbox[2] * bbox[3]))
        if area <= 0 or area > page_area * 0.20:
            continue
        matched_ids = list(bubble.get("matched_region_ids") or [])
        interior = bubble.get("interior_polygon") or bubble.get("polygon") or []
        matched_ids.extend(
            region["region_id"]
            for region in regions
            if region.get("region_id")
            and region["region_id"] not in matched_ids
            and region.get("bbox")
            and len(region["bbox"]) == 4
            and point_in_polygon(bbox_center(region["bbox"]), interior)
        )
        unique_ids = list(dict.fromkeys(matched_ids))
        had_known_regions = any(region_id in regions_by_id for region_id in unique_ids)
        old_regions = [
            regions_by_id[region_id]
            for region_id in unique_ids
            if region_id in regions_by_id
            and region_id not in processed_regions
        ]
        if had_known_regions and not old_regions:
            # Nested/overlapping detection whose text was already handled by
            # another balloon.  Skip it instead of treating it as empty.
            continue
        score = 0
        for region in old_regions:
            if _needs_refinement(region, confidence_threshold, language):
                score += 2
        if not old_regions:
            # A genuinely empty balloon may recover text, but only after the
            # existing regions on the page have been accounted for.
            score += 1
        if score > 0:
            priority.append((score, bubble, old_regions))
        # Do not let a second balloon re-run OCR on regions already handled.
        processed_regions.update(
            region_id for region_id in unique_ids if region_id in regions_by_id
        )

    priority.sort(key=lambda item: item[0], reverse=True)
    for _score, bubble, old_regions in priority:
        if considered >= max_bubbles or perf_counter() >= deadline:
            skipped_for_budget = True
            break
        crop_info = build_bubble_crop(image_bgr, bubble)
        if crop_info is None:
            continue
        considered += 1
        handled_region_ids.update(
            region["region_id"]
            for region in old_regions
            if region.get("region_id")
        )
        result = _refine_bubble(
            bubble,
            regions,
            regions_by_id,
            old_regions,
            crop_info,
            language,
            confidence_threshold,
            deadline,
        )
        if result["regions_updated"] or result["regions_added"]:
            refined_bubbles += 1
            updated += result["regions_updated"]
            added += result["regions_added"]
            if len(details) < _MAX_DETAILS:
                details.append(result)
            for change in result["changes"]:
                if change["from"] is None:
                    warnings.append(
                        f"Bubble OCR recovered {change['region_id']} in "
                        f"{result['bubble_id']}: {change['to']!r} "
                        f"({change['confidence_to']:.2f})."
                    )
                else:
                    warnings.append(
                        f"Bubble OCR refined {change['region_id']} in "
                        f"{result['bubble_id']}: {change['from']!r} -> "
                        f"{change['to']!r} "
                        f"({change['confidence_from']:.2f} -> "
                        f"{change['confidence_to']:.2f})."
                    )
        elif len(details) < _MAX_DETAILS:
            details.append(result)

    if skipped_for_budget:
        warnings.append(
            "Speech-bubble OCR stopped at its time/bubble budget; "
            "remaining balloons kept their first-pass text."
        )
    elapsed_ms = round((perf_counter() - started) * 1000, 1)
    diagnostics = {
        "enabled": True,
        "language": language,
        "bubbles_considered": considered,
        "bubbles_refined": refined_bubbles,
        "regions_updated": updated,
        "regions_added": added,
        "elapsed_ms": elapsed_ms,
        "skipped_for_budget": skipped_for_budget,
        "handled_region_ids": sorted(handled_region_ids),
        "details": details,
    }
    logger.info(
        "bubble OCR: language=%s considered=%d refined=%d updated=%d added=%d "
        "elapsed_ms=%.1f budget_stop=%s",
        language,
        considered,
        refined_bubbles,
        updated,
        added,
        elapsed_ms,
        skipped_for_budget,
    )
    if updated or added:
        for detail in details:
            for change in detail["changes"]:
                logger.debug(
                    "bubble OCR change %s in %s: %r -> %r (%s -> %s) via %s",
                    change["region_id"],
                    detail.get("bubble_id"),
                    change["from"],
                    change["to"],
                    change["confidence_from"],
                    change["confidence_to"],
                    change["variant"],
                )
    return regions, warnings, diagnostics
