"""Shared region metadata normalization.

Both the independent primary/workbench API and the account-based job API expose
text regions.  They used to normalize region metadata separately, which let the
job API silently drop polygon, confidence, bubble and orientation data.  These
helpers are the single source of truth for the *metadata* shape; coordinate
handling stays with each caller because the two APIs receive regions from
different places (request body vs. stored OCR JSON).

Nothing here imposes a layout or changes the coordinate space: values are
copied through, and only missing/alias fields are derived.
"""

from __future__ import annotations

from typing import Any

from app.utils.geometry import polygon_to_bbox, text_orientation
from app.utils.language_utils import SOURCE_LABELS, normalize_source_lang

_REGION_TYPE_MAP = {
    "speech_bubble": "speech_bubble",
    "speech": "speech_bubble",
    "balloon": "speech_bubble",
    "narration_box": "narration_box",
    "narration": "narration_box",
    "caption": "narration_box",
    "caption_box": "narration_box",
    "sound_effect": "sound_effect",
    "sfx": "sound_effect",
    "effect": "sound_effect",
    "floating_text": "floating_text",
    "free_text": "floating_text",
    "text": "floating_text",
    "dialogue": "dialogue",
    "other": "other",
    "unknown": "unknown",
    "page_number": "unknown",
}


def language_label(code: str | None) -> str:
    if not code:
        return "Unknown"
    if str(code).strip().lower() in {"auto", "detect", "unknown", "und"}:
        return "Auto-detect"
    normalized = normalize_source_lang(code)
    return SOURCE_LABELS.get(normalized, str(code))


def normalize_region_type(
    region_type: str | None,
    *,
    bubble_id: str | None = None,
) -> str:
    raw = str(region_type or "").strip().lower()
    if raw in _REGION_TYPE_MAP:
        return _REGION_TYPE_MAP[raw]
    if bubble_id:
        return "speech_bubble"
    return "unknown"


def reading_direction(orientation: str | None, source_language: str | None) -> str:
    normalized = (orientation or "horizontal").lower()
    if normalized == "vertical":
        if normalize_source_lang(source_language or "") in {"ja", "zh"}:
            return "right-to-left"
        return "top-to-bottom"
    if normalized == "rotated":
        return "unknown"
    return "left-to-right"


def _float_or_none(value: Any) -> float | None:
    if value is None or value == "":
        return None
    try:
        return float(value)
    except (TypeError, ValueError):
        return None


def normalized_region_metadata(
    region: dict[str, Any],
    *,
    source_language: str | None = None,
    default_font_size: int = 14,
) -> dict[str, Any] | None:
    """Return the complete, compatible metadata for one OCR region.

    Returns ``None`` when the region has no usable geometry, so callers can
    skip it without inventing coordinates.  ``enabled`` is preserved rather
    than filtered: deciding what to hide belongs to the caller/client.
    """

    bbox = region.get("bbox")
    if not bbox or len(bbox) != 4:
        polygon = region.get("polygon")
        if polygon and len(polygon) >= 3:
            bbox = polygon_to_bbox(polygon)
    if not bbox or len(bbox) != 4:
        return None

    polygon = region.get("polygon")
    if polygon and len(polygon) >= 3:
        polygon = [[float(point[0]), float(point[1])] for point in polygon]
    else:
        x, y, width, height = [float(value) for value in bbox[:4]]
        polygon = [
            [x, y],
            [x + width, y],
            [x + width, y + height],
            [x, y + height],
        ]

    orientation = region.get("orientation") or text_orientation(polygon)
    bubble_id = region.get("bubble_id")
    region_type = normalize_region_type(
        region.get("region_type") or region.get("bubble_type"),
        bubble_id=bubble_id,
    )
    source_code = source_language or region.get("language") or "auto"
    original_text = str(region.get("text") or region.get("original_text") or "")
    translated = region.get("translated_text")
    font_size = region.get("font_size") or region.get("fontSize") or default_font_size

    return {
        # Jobs API keys (kept exactly as before for the Chrome extension).
        "id": str(region.get("region_id") or region.get("id") or "region"),
        "text": str(translated if translated is not None else original_text),
        "original_text": original_text,
        "x": int(round(float(bbox[0]))),
        "y": int(round(float(bbox[1]))),
        "width": int(round(float(bbox[2]))),
        "height": int(round(float(bbox[3]))),
        "font_size": int(font_size),
        # Preserved OCR/bubble metadata (additive, browser-safe).
        "bbox": [int(round(float(value))) for value in bbox[:4]],
        "polygon": polygon,
        "confidence": _float_or_none(region.get("confidence")),
        "source_language": language_label(source_code),
        "source_language_code": normalize_source_lang(source_code),
        "region_type": region_type,
        "bubble_id": bubble_id,
        "bubble_type": region.get("bubble_type") or region_type,
        "orientation": orientation,
        "reading_direction": reading_direction(orientation, source_code),
        "enabled": bool(region.get("enabled", True)),
        "status": region.get("status"),
        "translation_status": region.get("translation_status"),
        "translation_group_id": region.get("translation_group_id"),
        "grouped_text": region.get("grouped_text") or original_text,
        "grouped_region_ids": list(region.get("grouped_region_ids") or []),
        "warnings": list(region.get("warnings") or []),
        "translated_text": str(translated) if translated is not None else "",
    }
