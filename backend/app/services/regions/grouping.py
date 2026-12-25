"""Translation-unit grouping for OCR regions."""

from __future__ import annotations

from typing import Any

from app.services.regions.region_normalization import normalize_region_type
from app.services.regions.region_policy import classify_region

_EXCLUDED = {"sound_effect", "sfx", "branding", "page_number", "unknown"}
_GROUPABLE = {"speech_bubble", "narration_box", "dialogue", "other", "floating_text"}
_STANDALONE_BLOCKS = {"narration_box", "floating_text"}


def _bbox(region: dict[str, Any]) -> list[int] | None:
    value = region.get("bbox")
    if not isinstance(value, (list, tuple)) or len(value) < 4:
        return None
    try:
        x, y, width, height = (int(round(float(item))) for item in value[:4])
    except (TypeError, ValueError):
        return None
    return [x, y, max(1, width), max(1, height)]


def _reading_key(region: dict[str, Any], source_code: str) -> tuple[float, float]:
    box = _bbox(region) or [0, 0, 0, 0]
    if str(region.get("orientation") or "").lower() == "vertical" and source_code in {"ja", "zh"}:
        return (-float(box[0]), float(box[1]))
    return (float(box[1]), float(box[0]))


def _join(lines: list[str], source_code: str) -> str:
    values = [line.strip() for line in lines if line and line.strip()]
    if not values:
        return ""
    language = str(source_code or "auto").lower().replace("_", "-").split("-", 1)[0]
    # Japanese and Chinese OCR line fragments are normally adjacent pieces of
    # one sentence; inserting spaces changes the text. Korean, Latin scripts,
    # and mixed-script text conventionally need a separator between lines.
    if language in {"ja", "zh"}:
        return "".join(values)
    if language == "ko":
        return " ".join(values)
    if language == "auto":
        compact = "".join(values)
        has_hangul = any("\uac00" <= char <= "\ud7af" for char in compact)
        has_latin = any(char.isascii() and char.isalpha() for char in compact)
        has_cjk = any(
            "\u3040" <= char <= "\u30ff"
            or "\u3400" <= char <= "\u4dbf"
            or "\u4e00" <= char <= "\u9fff"
            for char in compact
        )
        if not has_hangul and has_cjk and not has_latin:
            return "".join(values)
    if any(char.isascii() and char.isalpha() for line in values for char in line):
        return " ".join(values)
    # Unknown non-ASCII scripts are safer with a separator than silently
    # changing two OCR lines into one token.
    return " ".join(values)


def _union(boxes: list[list[int]]) -> list[int]:
    left = min(box[0] for box in boxes)
    top = min(box[1] for box in boxes)
    right = max(box[0] + box[2] for box in boxes)
    bottom = max(box[1] + box[3] for box in boxes)
    return [left, top, right - left, bottom - top]


def _same_narration_block(first: dict[str, Any], second: dict[str, Any]) -> bool:
    first_box = _bbox(first)
    second_box = _bbox(second)
    if first_box is None or second_box is None:
        return False
    fx, fy, fw, fh = first_box
    sx, sy, sw, sh = second_box
    x_overlap = max(0, min(fx + fw, sx + sw) - max(fx, sx))
    y_overlap = max(0, min(fy + fh, sy + sh) - max(fy, sy))
    if x_overlap >= 0.25 * min(fw, sw):
        gap = max(0, max(fy, sy) - min(fy + fh, sy + sh))
        return gap <= max(24, int(round(0.75 * min(fh, sh))))
    if y_overlap >= 0.25 * min(fh, sh):
        gap = max(0, max(fx, sx) - min(fx + fw, sx + sw))
        return gap <= max(24, int(round(0.75 * min(fw, sw))))
    return False


def group_text_regions(
    regions: list[dict[str, Any]],
    *,
    source_code: str = "auto",
) -> list[dict[str, Any]]:
    """Return one translation unit per speech/narration block."""
    groups: list[list[dict[str, Any]]] = []
    for region in regions:
        if not region.get("enabled", True):
            continue
        region_type = normalize_region_type(
            region.get("region_type") or region.get("bubble_type"),
            bubble_id=region.get("bubble_id"),
        )
        if region_type in _EXCLUDED or region_type not in _GROUPABLE:
            continue
        # Classification is the source of truth for floating text. A
        # confident readable standalone narration unit is eligible, while SFX,
        # logos, page numbers, and ambiguous floating fragments remain out.
        if region.get("translation_eligible") is False:
            continue
        if region.get("translation_eligible") is not True:
            classification = classify_region(region)
            if not classification.get("translation_eligible", False):
                continue
        bubble_id = region.get("bubble_id")
        if bubble_id:
            group = next(
                (candidate for candidate in groups if candidate[0].get("bubble_id") == bubble_id),
                None,
            )
            if group is None:
                groups.append([region])
            else:
                group.append(region)
            continue
        if region_type not in _STANDALONE_BLOCKS:
            groups.append([region])
            continue
        previous = groups[-1] if groups else None
        previous_type = normalize_region_type(
            (previous[-1].get("region_type") or previous[-1].get("bubble_type"))
            if previous else None,
            bubble_id=previous[-1].get("bubble_id") if previous else None,
        )
        if previous and previous_type in _STANDALONE_BLOCKS and _same_narration_block(previous[-1], region):
            previous.append(region)
        else:
            groups.append([region])

    units: list[dict[str, Any]] = []
    for index, group in enumerate(groups):
        ordered = sorted(group, key=lambda item: _reading_key(item, source_code))
        boxes = [box for box in (_bbox(item) for item in ordered) if box is not None]
        if not boxes:
            continue
        group_id = f"translation_group_{index + 1:03d}"
        text = _join(
            [str(item.get("text") or item.get("original_text") or "") for item in ordered],
            source_code,
        )
        region_ids = [str(item.get("region_id")) for item in ordered if item.get("region_id") is not None]
        region_type = normalize_region_type(
            ordered[0].get("region_type") or ordered[0].get("bubble_type"),
            bubble_id=ordered[0].get("bubble_id"),
        )
        confidence_values = [float(item.get("confidence")) for item in ordered if item.get("confidence") is not None]
        for item in ordered:
            item["translation_group_id"] = group_id
            item["grouped_text"] = text
            item["grouped_region_ids"] = region_ids
        units.append(
            {
                "group_id": group_id,
                "region_ids": region_ids,
                "region_type": region_type,
                "bubble_id": ordered[0].get("bubble_id"),
                "original_text": text,
                "bbox": _union(boxes),
                "confidence": min(confidence_values) if confidence_values else None,
                "orientation": ordered[0].get("orientation") or "horizontal",
            }
        )
    return units
