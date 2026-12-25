from __future__ import annotations

import math
from typing import Any, Iterable

import cv2
import numpy as np

from app import config
from app.core import concurrency as _concurrency
from app.storage.local_storage import timed
from app.services.regions.region_normalization import (
    language_label,
    normalize_region_type,
    reading_direction,
)
from app.services.segmentation.segmented_inference import detect_bubbles_segmented, plan_image_segments
from app.services.segmentation.image_segments import (
    merge_segment_images,
    regions_intersecting_segment,
    segment_slice,
)
from app.services.removal.text_remover import (
    _mask_overlay,
    bubble_fill_hints,
    build_text_mask,
    remove_text,
)
from app.utils.geometry import bbox_center, bbox_to_polygon, polygon_to_bbox, text_orientation
from app.utils.language_utils import normalize_source_lang

_TARGET_FONT_STACKS = {
    "ja": '"Yu Gothic", "Hiragino Sans", "Microsoft YaHei", sans-serif',
    "zh": '"Microsoft YaHei", "PingFang SC", "Noto Sans CJK SC", sans-serif',
    "ko": '"Malgun Gothic", "Apple SD Gothic Neo", "Noto Sans KR", sans-serif',
}


def clamp_bbox(bbox: Iterable[float], width: int, height: int) -> list[int] | None:
    values = [float(value) for value in bbox]
    if len(values) < 4:
        return None
    x, y, w, h = values[:4]
    x = max(0, min(int(round(x)), max(0, width - 1)))
    y = max(0, min(int(round(y)), max(0, height - 1)))
    w = max(0, min(int(round(w)), width - x))
    h = max(0, min(int(round(h)), height - y))
    if w < 2 or h < 2:
        return None
    return [x, y, w, h]


def region_bbox(region: dict[str, Any], width: int, height: int) -> list[int] | None:
    position = region.get("position")
    if isinstance(position, dict):
        bbox = [
            position.get("x", 0),
            position.get("y", 0),
            position.get("width", 0),
            position.get("height", 0),
        ]
        return clamp_bbox(bbox, width, height)
    if region.get("bbox"):
        return clamp_bbox(region["bbox"], width, height)
    if region.get("polygon"):
        return clamp_bbox(polygon_to_bbox(region["polygon"]), width, height)
    return None


def region_polygon(region: dict[str, Any], width: int, height: int) -> list[list[float]] | None:
    polygon = region.get("polygon")
    if polygon and len(polygon) >= 3:
        return [[float(point[0]), float(point[1])] for point in polygon]
    bbox = region_bbox(region, width, height)
    if bbox:
        return bbox_to_polygon(bbox)
    return None


def _region_text(region: dict[str, Any]) -> str:
    return str(region.get("original_text") or region.get("text") or "").strip()


def map_ocr_payload(
    payload: dict[str, Any],
    *,
    image_id: str,
    target_language: str | None,
    request_id: str,
    job_id: str,
    processing_time_ms: float,
    include_polygon: bool = True,
    max_regions: int | None = None,
    image_url: str | None = None,
) -> dict[str, Any]:
    width = int(payload.get("image_width") or 0)
    height = int(payload.get("image_height") or 0)
    source_code = normalize_source_lang(payload.get("language") or "auto")
    source_label = language_label(source_code)
    target_code = normalize_source_lang(target_language or "en")

    text_regions: list[dict[str, Any]] = []
    for index, region in enumerate(payload.get("regions") or []):
        bbox = region_bbox(region, width or 1, height or 1)
        if bbox is None:
            continue
        polygon = (
            region_polygon(region, width or 1, height or 1)
            if include_polygon
            else None
        )
        orientation = region.get("orientation") or (
            text_orientation(polygon) if polygon else "horizontal"
        )
        region_type = normalize_region_type(
            region.get("region_type") or region.get("bubble_type"),
            bubble_id=region.get("bubble_id"),
        )
        text_regions.append(
            {
                "region_id": str(region.get("region_id") or f"region_{index + 1:03d}"),
                "original_text": str(region.get("text") or "").strip(),
                "bbox": bbox,
                "polygon": polygon,
                "position": {
                    "x": bbox[0],
                    "y": bbox[1],
                    "width": bbox[2],
                    "height": bbox[3],
                },
                "source_language": source_label,
                "region_type": region_type,
                "confidence": round(float(region.get("confidence") or 0.0), 4),
                "orientation": orientation,
                "reading_direction": reading_direction(orientation, source_code),
                "bubble_id": region.get("bubble_id"),
                "enabled": bool(region.get("enabled", True)),
            }
        )
        if max_regions and len(text_regions) >= max_regions:
            break

    return {
        "success": True,
        "request_id": request_id,
        "job_id": job_id,
        "image_id": image_id,
        "image": {"width": width, "height": height, "url": image_url},
        "image_url": image_url or "",
        "source_language": source_label,
        "source_language_code": source_code,
        "target_language": language_label(target_code),
        "text_regions": text_regions,
        "warnings": list(payload.get("warnings") or []),
        "processing_time_ms": processing_time_ms,
    }


def regions_from_stored(
    payload: dict[str, Any] | list[dict[str, Any]],
    *,
    region_ids: list[str] | None = None,
) -> list[dict[str, Any]]:
    allow = set(region_ids) if region_ids else None
    regions: list[dict[str, Any]] = []
    if isinstance(payload, list):
        source = payload
    else:
        source = payload.get("regions") or payload.get("text_regions") or []
    for region in source:
        region_id = str(region.get("region_id") or "")
        if allow is not None and region_id not in allow:
            continue
        if not region.get("enabled", True):
            continue
        regions.append(
            {
                **region,
                "region_id": region_id or f"region_{len(regions) + 1:03d}",
                "original_text": region.get("original_text") or region.get("text") or "",
            }
        )
    return regions


def regions_from_models(regions: list[Any]) -> list[dict[str, Any]]:
    converted: list[dict[str, Any]] = []
    for index, region in enumerate(regions):
        data = region.model_dump() if hasattr(region, "model_dump") else dict(region)
        data["region_id"] = str(data.get("region_id") or f"region_{index + 1:03d}")
        data["original_text"] = (
            data.get("original_text") or data.get("text") or data.get("translated_text") or ""
        )
        converted.append(data)
    return converted


def run_text_removal_job(
    image_bgr: np.ndarray,
    regions: list[dict[str, Any]],
    options: dict[str, Any],
    stored_bubbles: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """Text removal under the global sync inpaint slot.

    Primary's async endpoint gates before calling this (asyncio semaphore +
    optional process pool); the threading slot here ensures sync-pipeline
    callers of this worker share the same INPAINT_MAX_CONCURRENCY ceiling.
    Note: when dispatched to a process pool the slot is acquired in the
    parent around dispatch in the async path, and in the child here — the
    binding constraint is the configured worker/slot count either way.
    """
    stage_t0 = timed()
    with _concurrency.inpaint_sync_slot():
        if config.IMAGE_SEGMENT_ENABLED and image_bgr.shape[0] > config.MAX_PROCESSING_SIDE:
            result = _run_segmented_text_removal_job_impl(
                image_bgr, regions, options, stored_bubbles
            )
        else:
            result = _run_text_removal_job_impl(image_bgr, regions, options, stored_bubbles)
    removal_elapsed = round((timed() - stage_t0) * 1000, 1)
    result["processing_time_ms"] = removal_elapsed
    return result


def _run_segmented_text_removal_job_impl(
    image_bgr: np.ndarray,
    regions: list[dict[str, Any]],
    options: dict[str, Any],
    stored_bubbles: list[dict[str, Any]] | None,
) -> dict[str, Any]:
    """Remove text per tall-page segment, then reconstruct page coordinates.

    OCR and bubble regions are already in original-page coordinates. Each
    segment receives local copies, and ownership in ``merge_segment_images``
    removes overlap rows exactly once. If no safe gutter exists, the planner's
    explicit warning is retained; overlap is a conservative fallback, not a
    guarantee that the cut avoids artwork.
    """
    segments, segmentation_warnings = plan_image_segments(image_bgr)
    if len(segments) <= 1:
        return _run_text_removal_job_impl(image_bgr, regions, options, stored_bubbles)

    cleaned_parts: list[np.ndarray] = []
    mask_parts: list[np.ndarray] = []
    overlay_parts: list[np.ndarray] = []
    diagnostics: list[dict[str, Any]] = []
    warnings = list(segmentation_warnings)
    bubble_by_segment = stored_bubbles or []
    for segment in segments:
        local_regions = regions_intersecting_segment(regions, segment)
        local_bubbles = regions_intersecting_segment(bubble_by_segment, segment)
        part = _run_text_removal_job_impl(
            segment_slice(image_bgr, segment),
            local_regions,
            options,
            local_bubbles,
        )
        cleaned_parts.append(part["image"])
        mask_parts.append(part["mask"])
        overlay_parts.append(part["mask_overlay"])
        warnings.extend(part.get("warnings") or [])
        for diagnostic in part.get("diagnostics") or []:
            diagnostics.append({**diagnostic, "segment_index": segment.index})

    height, width = image_bgr.shape[:2]
    return {
        "image": merge_segment_images(
            segments, cleaned_parts, expected_size=(height, width)
        ),
        "mask": merge_segment_images(
            segments, mask_parts, expected_size=(height, width)
        ),
        "mask_overlay": merge_segment_images(
            segments, overlay_parts, expected_size=(height, width)
        ),
        "diagnostics": diagnostics,
        "warnings": list(dict.fromkeys(warnings)),
        "bubble_count": len(stored_bubbles or []),
        "segmentation": {
            "applied": True,
            "count": len(segments),
            "segments": [segment.as_dict() for segment in segments],
            "warnings": list(dict.fromkeys(segmentation_warnings)),
        },
    }


def _run_text_removal_job_impl(
    image_bgr: np.ndarray,
    regions: list[dict[str, Any]],
    options: dict[str, Any],
    stored_bubbles: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """CPU-heavy text removal worker (safe to run in a process pool)."""

    height, width = image_bgr.shape[:2]
    warnings: list[str] = []
    normalized: list[dict[str, Any]] = []
    for region in regions:
        polygon = region_polygon(region, width, height)
        bbox = region_bbox(region, width, height)
        if polygon is None or bbox is None:
            continue
        normalized.append(
            {
                **region,
                "polygon": polygon,
                "bbox": bbox,
                "enabled": bool(region.get("enabled", True)),
            }
        )

    bubbles = list(stored_bubbles or [])
    if options.get("protect_bubble_boundaries") and not bubbles:
        try:
            detected, bubble_warnings = detect_bubbles_segmented(
                image_bgr, normalized, speech_bubbles_only=False
            )
            bubbles = detected
            warnings.extend(bubble_warnings)
        except Exception as exc:  # noqa: BLE001
            warnings.append(f"Bubble detection was skipped: {exc}")

    protected_polygons = [
        bubble["polygon"]
        for bubble in bubbles
        if bubble.get("kind", bubble.get("bubble_type"))
        in ("speech_bubble", "narration_box")
        and bubble.get("polygon")
    ]
    balloons = [
        bubble
        for bubble in bubbles
        if bubble.get("kind", bubble.get("bubble_type"))
        in ("speech_bubble", "narration_box")
        and bubble.get("polygon")
    ]
    fill_hints = bubble_fill_hints(image_bgr, balloons, normalized)
    diagnostics: list[dict[str, Any]] = []
    try:
        mask = build_text_mask(
            image_bgr,
            normalized,
            expand_px=int(options.get("expand_px", 4)),
            adaptive_expansion=bool(options.get("adaptive_expansion", True)),
            protected_polygons=protected_polygons,
            diagnostics=diagnostics,
            bubbles=balloons,
        )
        restored, removal_warnings = remove_text(
            image_bgr,
            mask,
            method=str(options.get("method", "telea")),
            radius=int(options.get("inpaint_radius", 3)),
            diagnostics=diagnostics,
            fill_hints=fill_hints,
        )
    except ValueError:
        raise
    warnings.extend(removal_warnings)
    return {
        "image": restored,
        "mask": mask,
        "mask_overlay": _mask_overlay(image_bgr, mask),
        "diagnostics": diagnostics,
        "warnings": warnings,
        "bubble_count": len(bubbles),
    }


def map_text_removal_result(
    *,
    result: dict[str, Any],
    regions: list[dict[str, Any]],
    image_id: str,
    request_id: str,
    job_id: str,
    method: str,
    processing_time_ms: float,
    cleaned_url: str,
    mask_url: str | None,
    mask_overlay_url: str | None,
) -> dict[str, Any]:
    diagnostics = result.get("diagnostics") or []
    by_region = {
        str(item.get("region_id")): item
        for item in diagnostics
        if item.get("region_id") is not None
    }
    region_statuses: list[dict[str, Any]] = []
    processed_ids: list[str] = []
    for region in regions:
        region_id = str(region.get("region_id") or "")
        diagnostic = by_region.get(region_id, {})
        pixels = int(diagnostic.get("mask_pixels") or 0)
        if diagnostic.get("status") == "no_ink_found":
            status = "no_text_found"
        elif pixels > 0:
            status = "removed"
        else:
            status = "preserved"
        if status in ("removed", "no_text_found"):
            processed_ids.append(region_id)
        region_statuses.append(
            {
                "region_id": region_id,
                "status": status,
                "removed": status == "removed",
                "mask_pixels": pixels,
                "mask_coverage": diagnostic.get("mask_coverage"),
            }
        )

    mask = result.get("mask")
    mask_pixels = int(cv2.countNonZero(mask)) if isinstance(mask, np.ndarray) else 0
    if mask_pixels == 0:
        status = "no_text_removed"
    elif any(item["removed"] for item in region_statuses):
        status = "completed"
    else:
        status = "preserved"
    if result.get("warnings") and status == "completed":
        status = "completed_with_warnings"
    return {
        "success": True,
        "request_id": request_id,
        "job_id": job_id,
        "image_id": image_id,
        "image": {
            "width": int(result["image"].shape[1]),
            "height": int(result["image"].shape[0]),
            "url": cleaned_url,
        },
        "status": status,
        "cleaned_image_url": cleaned_url,
        "method": method,
        "processed_region_ids": processed_ids,
        "regions": region_statuses,
        "mask_pixels": mask_pixels,
        "mask_url": mask_url,
        "mask_overlay_url": mask_overlay_url,
        "warnings": list(result.get("warnings") or []),
        "segmentation": result.get("segmentation"),
        "processing_time_ms": processing_time_ms,
    }


def _reading_key(region: dict[str, Any], source_code: str) -> tuple[float, float]:
    bbox = region.get("bbox") or [0, 0, 0, 0]
    orientation = (region.get("orientation") or "horizontal").lower()
    if orientation == "vertical" and source_code in {"ja", "zh"}:
        return (-float(bbox[0]), float(bbox[1]))
    return (float(bbox[1]), float(bbox[0]))


def _union_bbox(boxes: list[list[int]]) -> list[int]:
    x0 = min(box[0] for box in boxes)
    y0 = min(box[1] for box in boxes)
    x1 = max(box[0] + box[2] for box in boxes)
    y1 = max(box[1] + box[3] for box in boxes)
    return [x0, y0, x1 - x0, y1 - y0]


def _intersection(a: list[int], b: list[int]) -> int:
    x0 = max(a[0], b[0])
    y0 = max(a[1], b[1])
    x1 = min(a[0] + a[2], b[0] + b[2])
    y1 = min(a[1] + a[3], b[1] + b[3])
    if x1 <= x0 or y1 <= y0:
        return 0
    return (x1 - x0) * (y1 - y0)


def _font_family(target_code: str, requested: str | None) -> str:
    if requested:
        return f'"{requested}", sans-serif' if "," not in requested else requested
    return _TARGET_FONT_STACKS.get(target_code, "Arial, sans-serif")


def _estimate_font_size(
    text: str,
    width: int,
    height: int,
    *,
    min_size: int,
    max_size: int,
    forced_size: int | None,
    vertical: bool,
    cjk: bool,
    preserve_line_breaks: bool,
) -> int:
    if forced_size:
        return max(min_size, min(max_size, forced_size))
    if not text:
        return min_size
    size = max(min_size, min(max_size, int(round(height * 0.55))))
    lines = text.splitlines() if preserve_line_breaks else text.split()
    while size > min_size:
        if vertical:
            chars_per_column = max(1, int(height / (size * 1.05)))
            columns = max(1, math.ceil(len(text.replace("\n", "")) / chars_per_column))
            required_width = columns * size * 1.25 + 8
            if required_width <= width:
                break
        else:
            char_width = size * (1.0 if cjk else 0.58)
            line_count = 0
            for line in lines or [text]:
                line_count += max(1, math.ceil(max(1, len(line)) / max(1.0, width / char_width)))
            required_height = line_count * size * 1.3 + 8
            if required_height <= height:
                break
        size -= 1
    return max(min_size, min(max_size, size))


def _overlay_style(
    *,
    text: str,
    bbox: list[int],
    target_code: str,
    source_orientation: str,
    options: dict[str, Any],
) -> tuple[dict[str, Any], str]:
    cjk = target_code in {"ja", "zh", "ko"}
    requested_mode = str(options.get("writing_mode") or "auto").lower()
    if requested_mode == "vertical":
        vertical = True
    elif requested_mode == "horizontal":
        vertical = False
    else:
        # Automatic mode follows the source only when the target keeps CJK
        # glyphs; Latin text is unreadable in vertical-rl columns.
        vertical = cjk and (source_orientation or "").lower() == "vertical"
    size = _estimate_font_size(
        text,
        bbox[2],
        bbox[3],
        min_size=int(options.get("min_font_size", 10)),
        max_size=int(options.get("max_font_size", 22)),
        forced_size=options.get("font_size"),
        vertical=vertical,
        cjk=cjk,
        preserve_line_breaks=bool(options.get("preserve_line_breaks", True)),
    )
    style = {
        "position": "absolute",
        "left": f"{bbox[0]}px",
        "top": f"{bbox[1]}px",
        "width": f"{bbox[2]}px",
        "height": f"{bbox[3]}px",
        "fontFamily": _font_family(target_code, options.get("font_family")),
        "fontSize": f"{size}px",
        "fontWeight": "500",
        "color": "#222222",
        "textAlign": "center",
        "lineHeight": "1.3",
        "whiteSpace": "pre-wrap"
        if options.get("preserve_line_breaks", True)
        else "normal",
        "overflowWrap": "anywhere",
        "writingMode": "vertical-rl" if vertical else "horizontal-tb",
        "display": "flex",
        "alignItems": "center",
        "justifyContent": "center",
        "padding": "4px",
        "boxSizing": "border-box",
    }
    return style, "vertical" if vertical else "horizontal"


def _build_groups(
    regions: list[dict[str, Any]],
    lines_by_id: dict[str, dict[str, Any]],
    *,
    image_width: int,
    image_height: int,
    merge_bubble_regions: bool,
    source_code: str,
) -> list[dict[str, Any]]:
    groups: dict[tuple[str, str], dict[str, Any]] = {}
    for region in regions:
        if not region.get("enabled", True):
            continue
        bbox = region_bbox(region, image_width, image_height)
        if bbox is None:
            continue
        region["bbox"] = bbox
        bubble_id = region.get("bubble_id")
        key = (
            ("bubble", str(bubble_id))
            if merge_bubble_regions and bubble_id
            else ("region", str(region.get("region_id")))
        )
        group = groups.get(key)
        if group is None:
            group = {
                "key": key,
                "bubble_id": bubble_id,
                "regions": [],
                "region_type": normalize_region_type(
                    region.get("region_type"), bubble_id=bubble_id
                ),
                "orientation": region.get("orientation") or "horizontal",
                "translated_parts": [],
                "original_parts": [],
                "translation_statuses": [],
            }
            groups[key] = group
        group["regions"].append(region)

    result: list[dict[str, Any]] = []
    for group in groups.values():
        ordered = sorted(group["regions"], key=lambda r: _reading_key(r, source_code))
        translated_parts: list[str] = []
        original_parts: list[str] = []
        for region in ordered:
            line = lines_by_id.get(str(region.get("region_id")))
            translated = (
                str((line or {}).get("translated_text") or "").strip()
                or str(region.get("translated_text") or "").strip()
                or _region_text(region)
            )
            original = _region_text(region)
            if original:
                original_parts.append(original)
            if translated:
                translated_parts.append(translated)
            line_status = (line or {}).get("status")
            if line_status:
                group["translation_statuses"].append(str(line_status))
        if not translated_parts:
            continue
        result.append(
            {
                **group,
                "bbox": _union_bbox([region["bbox"] for region in ordered]),
                "original_text": " ".join(original_parts).strip(),
                "translated_text": " ".join(translated_parts).strip(),
                "source_region_ids": [
                    str(region.get("region_id")) for region in ordered if region.get("region_id")
                ],
                "confidence": min(
                    (
                        float(region.get("confidence") or 1.0)
                        for region in ordered
                        if region.get("confidence") is not None
                    ),
                    default=None,
                ),
                # Worst member status wins (e.g. one failed region in a bubble).
                "translation_status": (
                    "failed" if "failed" in group["translation_statuses"]
                    else "ok" if "ok" in group["translation_statuses"]
                    else "empty" if group["translation_statuses"]
                    else None
                ),
            }
        )
    return result


def _merge_overlaps(groups: list[dict[str, Any]]) -> list[dict[str, Any]]:
    merged = True
    while merged:
        merged = False
        for i in range(len(groups)):
            for j in range(i + 1, len(groups)):
                first, second = groups[i], groups[j]
                intersection = _intersection(first["bbox"], second["bbox"])
                if intersection <= 0:
                    continue
                smaller = min(
                    first["bbox"][2] * first["bbox"][3],
                    second["bbox"][2] * second["bbox"][3],
                )
                if smaller <= 0 or intersection / smaller < 0.15:
                    continue
                first["bbox"] = _union_bbox([first["bbox"], second["bbox"]])
                first["source_region_ids"] = list(
                    dict.fromkeys(
                        first["source_region_ids"] + second["source_region_ids"]
                    )
                )
                first["translated_text"] = " ".join(
                    text
                    for text in (first["translated_text"], second["translated_text"])
                    if text
                )
                first["original_text"] = " ".join(
                    text
                    for text in (first["original_text"], second["original_text"])
                    if text
                )
                if "failed" in (first.get("translation_status"), second.get("translation_status")):
                    first["translation_status"] = "failed"
                elif first.get("translation_status") is None:
                    first["translation_status"] = second.get("translation_status")
                first["confidence"] = min(
                    value
                    for value in (first.get("confidence"), second.get("confidence"))
                    if value is not None
                ) if any(
                    value is not None
                    for value in (first.get("confidence"), second.get("confidence"))
                ) else None
                groups.pop(j)
                merged = True
                break
            if merged:
                break
    return groups


_MIN_OVERLAY_SIZE = 8


def _fit_around_placed(
    bbox: list[int], placed: list[list[int]]
) -> list[int] | None:
    """Shrink a box just enough to stop overlapping already-placed boxes.

    Bubble interiors can overlap neighbouring text boxes even when the OCR
    text boxes themselves were merged.  Trimming the smallest possible edge
    keeps translations inside their bubble while guaranteeing that rendered
    CSS regions never overlap.  Returns ``None`` when no usable box remains.
    """
    x, y, width, height = bbox
    for _ in range(len(placed) + 1):
        collision: list[int] | None = None
        for other in placed:
            if _intersection([x, y, width, height], other) > 0:
                collision = other
                break
        if collision is None:
            return [x, y, width, height]

        other_x, other_y, other_w, other_h = collision
        options: list[list[int]] = []
        right_edge = other_x + other_w
        if right_edge - x >= _MIN_OVERLAY_SIZE:
            options.append([right_edge, y, x + width - right_edge, height])
        if other_x - x >= _MIN_OVERLAY_SIZE:
            options.append([x, y, other_x - x, height])
        bottom_edge = other_y + other_h
        if bottom_edge - y >= _MIN_OVERLAY_SIZE:
            options.append([x, bottom_edge, width, y + height - bottom_edge])
        if other_y - y >= _MIN_OVERLAY_SIZE:
            options.append([x, y, width, other_y - y])
        if not options:
            return None
        # Keep the largest remaining area so only a sliver is trimmed.
        x, y, width, height = max(options, key=lambda box: box[2] * box[3])
    return None


def build_translation_overlay(
    *,
    regions: list[dict[str, Any]],
    lines: list[dict[str, Any]],
    image_id: str | None,
    image_width: int,
    image_height: int,
    source_code: str,
    target_code: str,
    bubbles: list[dict[str, Any]] | None,
    options: dict[str, Any],
    request_id: str,
    job_id: str,
    processing_time_ms: float,
    warnings: list[str],
    cleaned_image_url: str | None = None,
    provider: str | None = None,
) -> dict[str, Any]:
    lines_by_id = {
        str(line.get("region_id")): line
        for line in lines
        if line.get("region_id") is not None
    }
    bubble_map = {
        str(bubble.get("bubble_id")): bubble
        for bubble in (bubbles or [])
        if bubble.get("bubble_id")
    }
    for region in regions:
        bubble_id = region.get("bubble_id")
        if not bubble_id:
            continue
        bubble = bubble_map.get(str(bubble_id))
        if bubble is not None:
            region["interior_bbox"] = bubble.get("interior_bbox")
            region["bubble_type"] = bubble.get("kind") or bubble.get("bubble_type")
            if not region.get("region_type"):
                region["region_type"] = region["bubble_type"]

    groups = _build_groups(
        regions,
        lines_by_id,
        image_width=image_width,
        image_height=image_height,
        merge_bubble_regions=bool(options.get("merge_overlapping_regions", True)),
        source_code=source_code,
    )
    if options.get("merge_overlapping_regions", True):
        groups = _merge_overlaps(groups)

    output: list[dict[str, Any]] = []
    placed: list[list[int]] = []
    for group in sorted(groups, key=lambda item: (item["bbox"][1], -item["bbox"][0])):
        position_bbox = group["bbox"]
        bubble_id = group.get("bubble_id")
        bubble = bubble_map.get(str(bubble_id)) if bubble_id else None
        if bubble and bubble.get("interior_bbox"):
            interior = clamp_bbox(bubble["interior_bbox"], image_width, image_height)
            if interior:
                fitted = _fit_around_placed(interior, placed)
                if fitted and fitted[2] * fitted[3] >= 0.35 * interior[2] * interior[3]:
                    position_bbox = fitted
        if position_bbox is group["bbox"]:
            fitted = _fit_around_placed(group["bbox"], placed)
            if fitted:
                position_bbox = fitted
            elif placed:
                warnings.append(
                    f"Could not fully separate overlay region {group['key'][1]} from "
                    "its neighbours; keeping the original text box."
                )
        placed.append(position_bbox)
        style, direction = _overlay_style(
            text=group["translated_text"],
            bbox=position_bbox,
            target_code=target_code,
            source_orientation=group.get("orientation") or "horizontal",
            options=options,
        )
        output.append(
            {
                "region_id": group["source_region_ids"][0]
                if group["source_region_ids"]
                else str(group["key"][1]),
                "source_region_ids": group["source_region_ids"],
                "original_text": group["original_text"],
                "translated_text": group["translated_text"],
                "region_type": group["region_type"],
                "position": {
                    "x": position_bbox[0],
                    "y": position_bbox[1],
                    "width": position_bbox[2],
                    "height": position_bbox[3],
                },
                "style": style,
                "render": {
                    "enabled": bool(options.get("render", True)) and bool(group["translated_text"]),
                    "fitText": bool(options.get("fit_text", True)),
                    "preserveLineBreaks": bool(
                        options.get("preserve_line_breaks", True)
                    ),
                    "maxFontSize": int(options.get("max_font_size", 22)),
                    "minFontSize": int(options.get("min_font_size", 10)),
                },
                "direction": direction,
                "confidence": group.get("confidence"),
                "translation_status": group.get("translation_status"),
            }
        )

    if not output and regions:
        warnings.append("No translated text regions were available for overlay rendering.")

    return {
        "success": True,
        "request_id": request_id,
        "job_id": job_id,
        "image_id": image_id,
        "image": {
            "width": image_width,
            "height": image_height,
            "url": cleaned_image_url,
        },
        "source_language": language_label(source_code),
        "target_language": language_label(target_code),
        "text_regions": output,
        "provider": provider,
        "warnings": warnings,
        "processing_time_ms": processing_time_ms,
    }
