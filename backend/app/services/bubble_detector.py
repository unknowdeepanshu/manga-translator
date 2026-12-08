from __future__ import annotations

import re
from time import perf_counter
from typing import Any, Callable

import cv2
import numpy as np

from app.utils.geometry import (
    polygon_angle_deg,
    polygon_area,
    polygon_centroid,
    polygon_to_bbox,
    point_in_polygon,
    sort_regions_reading_order,
)

REGION_TYPES = {
    "speech_bubble",
    "narration_box",
    "sound_effect",
    "page_number",
    "unknown",
}
_BOUNDARY_KERNEL = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5))

_PAGE_NUMBER_RE = re.compile(
    r"^[\s\-–—·•\[\]()（）]*(?:[pP]\.?\s*)?\d{1,4}(?:\s*/\s*\d{1,4})?[\s\-–—·•\[\]()（）]*$"
)
_KATAKANA_ONLY_RE = re.compile(r"^[\u30a0-\u30ffー〜～・!！?？\s]+$")
_HIRAGANA_SFX_RE = re.compile(r"^[\u3040-\u309fー〜～・!！?？\s]+$")
_UPPER_SFX_RE = re.compile(r"^[A-Z0-9!?~\-.\s]{2,16}$")
_PUNCT_ONLY_RE = re.compile(r"^[\W_]+$")


def _odd(value: float, minimum: int = 3, maximum: int = 15) -> int:
    number = max(minimum, min(maximum, int(round(value))))
    return number if number % 2 else number + 1


def _dark_stroke_mask(gray: np.ndarray) -> np.ndarray:
    height, width = gray.shape
    block_size = _odd(min(height, width) / 10.0, 15, 51)
    # Mild median + Gaussian smoothing suppresses fine halftone/screentone dots
    # while keeping drawn speech-bubble outlines crisp.
    smoothed = cv2.GaussianBlur(cv2.medianBlur(gray, 3), (3, 3), 0)
    dark = cv2.adaptiveThreshold(
        smoothed,
        255,
        cv2.ADAPTIVE_THRESH_GAUSSIAN_C,
        cv2.THRESH_BINARY_INV,
        block_size,
        7,
    )
    # Seal small gaps in hand-drawn balloon borders (including narrow tails)
    # so enclosed interiors can be found reliably.
    kernel_size = _odd(min(height, width) * 0.008, 3, 7)
    return cv2.morphologyEx(
        dark,
        cv2.MORPH_CLOSE,
        cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (kernel_size, kernel_size)),
        iterations=1,
    )


def _contour_polygon(
    component: np.ndarray, offset_x: int, offset_y: int
) -> list[list[float]] | None:
    contours, _ = cv2.findContours(
        component, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE
    )
    if not contours:
        return None
    contour = max(contours, key=cv2.contourArea)
    perimeter = cv2.arcLength(contour, True)
    approx = cv2.approxPolyDP(contour, max(1.0, perimeter * 0.003), True).reshape(-1, 2)
    if len(approx) < 3:
        approx = contour.reshape(-1, 2)
    if len(approx) < 3:
        return None
    return [[float(px + offset_x), float(py + offset_y)] for px, py in approx]


def _is_rectangular_box(contour: np.ndarray, area: float, bbox: list[int]) -> bool:
    perimeter = cv2.arcLength(contour, True)
    approx = cv2.approxPolyDP(contour, 0.02 * perimeter, True).reshape(-1, 2)
    if len(approx) != 4:
        return False
    _x, _y, width, height = bbox
    rectangularity = area / max(1.0, float(width * height))
    if rectangularity < 0.82:
        return False
    for index in range(4):
        current = approx[index].astype(float)
        previous = approx[(index - 1) % 4].astype(float)
        following = approx[(index + 1) % 4].astype(float)
        first = previous - current
        second = following - current
        cosine = abs(float(np.dot(first, second))) / (
            float(np.linalg.norm(first) * np.linalg.norm(second)) + 1e-9
        )
        if cosine > 0.35:
            return False
    return True


def is_likely_page_number(
    region: dict[str, Any],
    page_width: int,
    page_height: int,
) -> bool:
    """Return True when an OCR region looks like a manga page number."""
    if page_width <= 0 or page_height <= 0:
        return False
    text = (region.get("text") or "").strip()
    if not text or not _PAGE_NUMBER_RE.match(text):
        return False
    bbox = region.get("bbox")
    if not bbox or len(bbox) != 4:
        poly = region.get("polygon")
        if not poly or len(poly) < 3:
            return False
        bbox = polygon_to_bbox(poly)
    rx, ry, rw, rh = [float(v) for v in bbox]
    page_area = float(page_width * page_height)
    area = max(1.0, rw * rh)
    if area > page_area * 0.012:
        return False
    cx = rx + rw * 0.5
    cy = ry + rh * 0.5
    in_vertical_margin = cy <= page_height * 0.11 or cy >= page_height * 0.89
    in_horizontal_corner = (
        (cx <= page_width * 0.12 or cx >= page_width * 0.88)
        and (cy <= page_height * 0.18 or cy >= page_height * 0.82)
    )
    return in_vertical_margin or in_horizontal_corner


def is_likely_sound_effect(
    region: dict[str, Any],
    page_width: int,
    page_height: int,
    *,
    has_bubble_enclosure: bool = False,
) -> bool:
    """Return True when an OCR region looks like a sound effect (SFX)."""
    explicit = str(region.get("region_type") or region.get("bubble_type") or "").lower()
    if explicit == "sound_effect":
        return True
    if page_width <= 0 or page_height <= 0:
        return False
    text = (region.get("text") or "").strip()
    bbox = region.get("bbox")
    poly = region.get("polygon")
    if (not bbox or len(bbox) != 4) and poly and len(poly) >= 3:
        bbox = polygon_to_bbox(poly)
    if not bbox or len(bbox) != 4:
        return False
    _rx, _ry, rw, rh = [float(v) for v in bbox]
    page_area = float(page_width * page_height)
    area = max(1.0, rw * rh)
    max_dim = max(rw, rh)
    min_page_dim = float(min(page_width, page_height))

    is_rotated = False
    if poly and len(poly) >= 3:
        angle = abs(polygon_angle_deg(poly)) % 180.0
        tilt = min(angle, 180.0 - angle)
        is_rotated = 15.0 < tilt < 75.0
    elif str(region.get("orientation") or "").lower() == "rotated":
        is_rotated = True

    if not has_bubble_enclosure:
        has_kanji = bool(re.search(r"[\u4e00-\u9fff]", text))
        has_hiragana = bool(re.search(r"[\u3040-\u309f]", text))
        is_mixed_dialogue = (has_kanji and has_hiragana) or (has_kanji and len(text) >= 4)
        compact = re.sub(r"\s+", "", text)
        is_sfx_script = bool(
            _KATAKANA_ONLY_RE.match(compact)
            or _UPPER_SFX_RE.match(compact)
            or _PUNCT_ONLY_RE.match(compact)
        )
        # Any large or rotated floating text outside a closed bubble is SFX/title art,
        # unless it is clearly dialogue (kanji+hiragana or normal lowercase prose).
        if is_rotated and max_dim >= min_page_dim * 0.05 and not is_mixed_dialogue:
            return True
        if area >= page_area * 0.015 and len(compact) <= 12 and (is_sfx_script or (len(compact) <= 2 and not is_mixed_dialogue)):
            return True
        if text:
            compact = re.sub(r"\s+", "", text)
            if _PUNCT_ONLY_RE.match(compact) and len(compact) >= 2:
                return True
            if _KATAKANA_ONLY_RE.match(compact) and (
                max_dim >= min_page_dim * 0.06 or len(compact) <= 8
            ):
                return True
            if _HIRAGANA_SFX_RE.match(compact) and max_dim >= min_page_dim * 0.09 and len(compact) <= 6:
                return True
            if _UPPER_SFX_RE.match(compact) and (
                max_dim >= min_page_dim * 0.08 or is_rotated
            ):
                return True
            # Repeated character bursts like ゴゴゴ, ドドド, あああ outside bubbles
            if len(compact) >= 3 and len(set(compact)) <= 2:
                return True
        return False

    # Even if an enclosure exists (e.g. a panel corner or spiky SFX frame),
    # giant short rotated katakana/uppercase bursts are SFX, not speech dialogue.
    if text:
        compact = re.sub(r"\s+", "", text)
        if (
            area > page_area * 0.12
            and len(compact) <= 6
            and (is_rotated or _KATAKANA_ONLY_RE.match(compact) or _UPPER_SFX_RE.match(compact))
        ):
            return True
    return False


def classify_non_speech_region(
    region: dict[str, Any],
    page_width: int,
    page_height: int,
) -> str:
    if is_likely_page_number(region, page_width, page_height):
        return "page_number"
    if is_likely_sound_effect(region, page_width, page_height, has_bubble_enclosure=False):
        return "sound_effect"
    return "unknown"


def _text_regions(
    text_regions: list[dict[str, Any]],
    page_width: int = 0,
    page_height: int = 0,
) -> list[dict[str, Any]]:
    parsed: list[dict[str, Any]] = []
    for region in text_regions:
        polygon = region.get("polygon")
        if not polygon and region.get("bbox"):
            rx, ry, rw, rh = region["bbox"]
            polygon = [[rx, ry], [rx + rw, ry], [rx + rw, ry + rh], [rx, ry + rh]]
        if not polygon or len(polygon) < 3:
            continue
        try:
            points = np.asarray(polygon, dtype=np.float64)
        except (TypeError, ValueError):
            continue
        if points.ndim != 2 or points.shape[1] != 2 or not np.isfinite(points).all():
            continue
        area = polygon_area(points)
        if area <= 0:
            continue
        bbox = polygon_to_bbox(points)
        enriched = {
            **region,
            "bbox": bbox,
            "polygon": points.tolist(),
        }
        is_page_num = (
            is_likely_page_number(enriched, page_width, page_height)
            if page_width > 0 and page_height > 0
            else False
        )
        text_val = (region.get("text") or "").strip()
        compact_val = re.sub(r"\s+", "", text_val)
        is_sfx = False
        if page_width > 0 and page_height > 0 and compact_val:
            if _KATAKANA_ONLY_RE.match(compact_val) or _PUNCT_ONLY_RE.match(compact_val):
                is_sfx = True
            elif len(compact_val) >= 3 and len(set(compact_val)) <= 2:
                is_sfx = True
        explicit_type = str(
            region.get("region_type") or region.get("bubble_type") or ""
        ).lower()
        parsed.append(
            {
                "region_id": str(region.get("region_id", "?")),
                "text": (region.get("text") or "").strip(),
                "polygon": points,
                "bbox": bbox,
                "area": area,
                "center": polygon_centroid(points),
                "is_page_number": is_page_num,
                "is_sfx": is_sfx,
                "explicit_non_speech": explicit_type in {"sound_effect", "page_number"},
            }
        )
    return parsed


def _polygon_intersection_area(
    first: np.ndarray,
    first_bbox: list[int],
    second: np.ndarray,
    second_bbox: list[int],
) -> float:
    ax, ay, aw, ah = first_bbox
    bx, by, bw, bh = second_bbox
    x0, y0 = max(ax, bx), max(ay, by)
    x1, y1 = min(ax + aw, bx + bw), min(ay + ah, by + bh)
    if x1 <= x0 or y1 <= y0:
        return 0.0
    shape = (y1 - y0 + 1, x1 - x0 + 1)
    first_mask = np.zeros(shape, dtype=np.uint8)
    second_mask = np.zeros(shape, dtype=np.uint8)
    first_local = np.rint(first - [x0, y0]).astype(np.int32)
    second_local = np.rint(second - [x0, y0]).astype(np.int32)
    cv2.fillPoly(first_mask, [first_local], 255)
    cv2.fillPoly(second_mask, [second_local], 255)
    cv2.bitwise_and(first_mask, second_mask, dst=second_mask)
    return float(cv2.countNonZero(second_mask))


def _match_text_to_contour(
    contour: np.ndarray,
    candidate_polygon: np.ndarray,
    candidate_bbox: list[int],
    candidate_area: float,
    x: int,
    y: int,
    width: int,
    height: int,
    text_regions: list[dict[str, Any]],
) -> tuple[list[str], list[dict[str, Any]]]:
    matched_ids: list[str] = []
    matched_regions: list[dict[str, Any]] = []
    for text_region in text_regions:
        if (
            text_region.get("is_page_number")
            or text_region.get("is_sfx")
            or text_region.get("explicit_non_speech")
        ):
            continue
        if candidate_area < text_region["area"] * 0.90:
            continue
        tx, ty, tw, th = text_region["bbox"]
        if tx + tw <= x or ty + th <= y or tx >= x + width or ty >= y + height:
            continue
        center = text_region["center"]
        center_inside = (
            cv2.pointPolygonTest(
                contour, (float(center[0] - x), float(center[1] - y)), False
            )
            >= 0
        )
        if center_inside:
            matched_ids.append(text_region["region_id"])
            matched_regions.append(text_region)
            continue
        intersection = _polygon_intersection_area(
            text_region["polygon"],
            text_region["bbox"],
            candidate_polygon,
            candidate_bbox,
        )
        if intersection / max(1.0, text_region["area"]) >= 0.30:
            matched_ids.append(text_region["region_id"])
            matched_regions.append(text_region)
    return matched_ids, matched_regions


def _repair_interior_component(
    component: np.ndarray,
    x: int,
    y: int,
    text_regions: list[dict[str, Any]],
) -> np.ndarray:
    """Heal inward notches caused when text strokes touch a bubble border."""
    height, width = component.shape[:2]
    kernel_size = _odd(min(height, width) * 0.045, 5, 11)
    kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (kernel_size, kernel_size))
    closed = cv2.morphologyEx(component, cv2.MORPH_CLOSE, kernel)

    contours, _ = cv2.findContours(
        component, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE
    )
    if not contours:
        return component
    main_contour = max(contours, key=cv2.contourArea)
    hull = cv2.convexHull(main_contour)
    hull_mask = np.zeros_like(component)
    cv2.drawContours(hull_mask, [hull], -1, 255, -1)

    repaired = cv2.bitwise_or(component, cv2.bitwise_and(closed, hull_mask))
    for text_region in text_regions:
        tx, ty, tw, th = text_region["bbox"]
        if tx + tw <= x or ty + th <= y or tx >= x + width or ty >= y + height:
            continue
        cx, cy = text_region["center"]
        if cv2.pointPolygonTest(hull, (float(cx - x), float(cy - y)), False) < 0:
            continue
        local_poly = np.rint(text_region["polygon"] - [x, y]).astype(np.int32)
        text_mask = np.zeros_like(component)
        cv2.fillPoly(text_mask, [local_poly], 255)
        text_mask = cv2.dilate(text_mask, np.ones((3, 3), np.uint8))
        text_mask = cv2.bitwise_and(text_mask, hull_mask)
        if cv2.countNonZero(cv2.bitwise_and(text_mask, component)) > 0:
            repaired = cv2.bitwise_or(repaired, text_mask)
    return repaired


def _candidate_for_component(
    component: np.ndarray,
    x: int,
    y: int,
    width: int,
    height: int,
    area: int,
    dark: np.ndarray,
    gray: np.ndarray,
    text_regions: list[dict[str, Any]],
    page_area: float,
    *,
    polarity: str = "light",
) -> tuple[dict[str, Any] | None, str | None]:
    if area <= 0:
        return None, "empty_component"
    repaired = (
        _repair_interior_component(component, x, y, text_regions)
        if polarity == "light"
        else component
    )
    contour_polygon = _contour_polygon(component, x, y)
    if contour_polygon is None:
        return None, "missing_contour"
    interior_polygon = _contour_polygon(repaired, x, y) or contour_polygon
    local_polygon = np.asarray(contour_polygon, dtype=np.float64) - [x, y]
    gray_roi = gray[y : y + height, x : x + width]
    dark_roi = dark[y : y + height, x : x + width]
    interior_brightness = float(cv2.mean(gray_roi, mask=component)[0]) / 255.0

    # Expand ring slightly beyond component ROI using padded slice so ring
    # statistics reflect the actual exterior around the bubble.
    img_h, img_w = gray.shape
    pad = 4
    rx0, ry0 = max(0, x - pad), max(0, y - pad)
    rx1, ry1 = min(img_w, x + width + pad), min(img_h, y + height + pad)
    padded_comp = np.zeros((ry1 - ry0, rx1 - rx0), dtype=np.uint8)
    padded_comp[y - ry0 : y - ry0 + height, x - rx0 : x - rx0 + width] = component
    ring = cv2.dilate(padded_comp, _BOUNDARY_KERNEL)
    cv2.subtract(ring, padded_comp, dst=ring)
    dark_ring_roi = dark[ry0:ry1, rx0:rx1]
    gray_ring_roi = gray[ry0:ry1, rx0:rx1]
    has_ring = cv2.countNonZero(ring) > 0
    boundary_coverage = (
        float(cv2.mean(dark_ring_roi, mask=ring)[0]) / 255.0 if has_ring else 0.0
    )
    ring_brightness = (
        float(cv2.mean(gray_ring_roi, mask=ring)[0]) / 255.0 if has_ring else 1.0
    )
    dark_inside = float(cv2.mean(dark_roi, mask=component)[0]) / 255.0

    contour = np.rint(local_polygon).astype(np.int32).reshape(-1, 1, 2)
    candidate_bbox = polygon_to_bbox(interior_polygon)
    candidate_polygon = np.asarray(interior_polygon, dtype=np.float64)
    repaired_contour = np.rint(candidate_polygon - [x, y]).astype(np.int32).reshape(-1, 1, 2)
    matched_ids, matched_objs = _match_text_to_contour(
        repaired_contour,
        candidate_polygon,
        candidate_bbox,
        float(area),
        x,
        y,
        width,
        height,
        text_regions,
    )
    text_support = len(matched_ids)
    bbox = [int(x), int(y), int(width), int(height)]
    perimeter = float(cv2.arcLength(contour, True))
    circularity = float(4 * np.pi * area / (perimeter * perimeter + 1e-9))
    rectilinear = _is_rectangular_box(contour, float(area), bbox)

    if text_support:
        total_text_area = sum(item["area"] for item in matched_objs)
        text_fill_ratio = total_text_area / max(1.0, float(area))
        # Reject whole manga panels and page backgrounds that happen to enclose text.
        if area > page_area * 0.22:
            return None, "oversized_for_speech_bubble"
        rectangularity = area / max(1.0, float(width * height))
        if (rectilinear or rectangularity >= 0.85) and area > page_area * 0.06 and text_fill_ratio < 0.14:
            return None, "panel_frame_not_bubble"
        if (
            polarity == "light"
            and area > page_area * 0.05
            and not rectilinear
            and circularity < 0.24
            and text_fill_ratio < 0.25
        ):
            return None, "panel_carved_by_artwork"
        if (
            polarity == "light"
            and area < page_area * 0.015
            and circularity < 0.38
            and text_fill_ratio > 0.50
            and ring_brightness < 0.35
        ):
            return None, "white_text_halo_not_bubble"
        if polarity == "light":
            non_text_mask = component.copy()
            for item in matched_objs:
                tx, ty, tw, th = item["bbox"]
                lx0 = max(0, tx - x - 2)
                ly0 = max(0, ty - y - 2)
                lx1 = min(width, tx + tw - x + 2)
                ly1 = min(height, ty + th - y + 2)
                non_text_mask[ly0:ly1, lx0:lx1] = 0
            non_text_pixels = cv2.countNonZero(non_text_mask)
            if non_text_pixels > 0:
                dark_outside_text = float(cv2.mean(dark_roi, mask=non_text_mask)[0]) / 255.0
                if dark_outside_text > 0.14:
                    return None, "artwork_clutter_inside_component"
                bright_outside_text = float(cv2.mean(gray_roi, mask=non_text_mask)[0]) / 255.0
                if bright_outside_text < 0.72:
                    return None, "low_brightness_outside_text" 

    if polarity == "dark":
        if not text_support:
            return None, "unverified_dark_shape"
        if interior_brightness > 0.45:
            return None, "dark_bubble_too_bright"
        contrast_diff = ring_brightness - interior_brightness
        if contrast_diff < 0.14 and (1.0 - boundary_coverage) < 0.25:
            return None, "weak_dark_bubble_contrast"
        brightness_score = min(1.0, max(0.0, (0.45 - interior_brightness) / 0.40))
        boundary_score = min(1.0, max(contrast_diff / 0.45, (1.0 - boundary_coverage) / 0.75))
    else:
        if interior_brightness < 0.48:
            return None, "dark_interior_in_light_pass"
        brightness_score = min(1.0, max(0.0, (interior_brightness - 0.55) / 0.4))
        contrast_diff = max(0.0, interior_brightness - ring_brightness)
        boundary_score = min(1.0, max(boundary_coverage / 0.75, contrast_diff / 0.35))

    text_score = 1.0 if text_support else 0.0
    shape_score = max(0.0, min(1.0, circularity * 1.4)) if not rectilinear else 0.8
    confidence = round(
        0.32 * brightness_score
        + 0.24 * boundary_score
        + 0.30 * text_score
        + 0.14 * shape_score,
        4,
    )

    if text_support:
        kind = "speech_bubble"
    else:
        # A bright, text-free enclosed shape is kept as an explicit unknown
        # candidate only when it is clean enough that it might be a balloon
        # awaiting OCR.  Dense illustration interiors are discarded.
        if (
            interior_brightness < 0.82
            or boundary_coverage < 0.35
            or dark_inside > 0.08
            or area < page_area * 0.01
            or area > page_area * 0.15
            or (circularity < 0.55 and not rectilinear)
        ):
            return None, "weak_unverified_shape"
        kind = "unknown"

    interior_polygon = contour_polygon
    interior_bbox = polygon_to_bbox(interior_polygon)
    return {
        "polygon": contour_polygon,
        "interior_polygon": interior_polygon,
        "bbox": bbox,
        "interior_bbox": interior_bbox,
        "area": float(area),
        "circularity": round(circularity, 4),
        "rectangularity": round(area / max(1.0, float(width * height)), 4),
        "kind": kind,
        "bubble_type": kind,
        "polarity": polarity,
        "is_dark": polarity == "dark",
        "confidence": confidence,
        "confidence_basis": "closed_contour_geometry",
        "evidence": {
            "boundary_coverage": round(boundary_coverage, 4),
            "interior_brightness": round(interior_brightness, 4),
            "ring_brightness": round(ring_brightness, 4),
            "enclosure_ratio": 1.0,
            "interior_dark_fraction": round(dark_inside, 4),
            "text_support": text_support,
            "rectangularity": round(area / max(1.0, float(width * height)), 4),
        },
        "matched_region_ids": matched_ids,
        "source": "detected",
    }, None


def _search_crop_components(
    binary_interior: np.ndarray,
    x0: int,
    y0: int,
    crop_w: int,
    crop_h: int,
    text_region: dict[str, Any],
    text_regions: list[dict[str, Any]],
    dark: np.ndarray,
    gray: np.ndarray,
    page_area: float,
    min_side: int,
    *,
    polarity: str,
    source_name: str,
    allow_border_touch: bool = False,
) -> tuple[dict[str, Any] | None, str | None]:
    component_count, labels, stats, _ = cv2.connectedComponentsWithStats(
        binary_interior, connectivity=8
    )
    minimum_area = max(36.0, page_area * 0.00015)
    maximum_area = page_area * 0.30
    best: dict[str, Any] | None = None
    best_score = -1.0
    rejected_reason = "no_local_enclosure"

    for label in range(1, component_count):
        lx, ly, component_width, component_height, area = stats[label].tolist()
        if area < minimum_area or area > maximum_area:
            continue
        if min(component_width, component_height) < max(5, min_side // 2):
            continue
        touches = (
            int(lx == 0)
            + int(ly == 0)
            + int(lx + component_width >= crop_w)
            + int(ly + component_height >= crop_h)
        )
        if not allow_border_touch and touches > 0:
            continue
        if allow_border_touch and touches >= 3:
            continue

        component = (
            labels[ly : ly + component_height, lx : lx + component_width] == label
        ).astype(np.uint8)
        component *= 255
        candidate, reason = _candidate_for_component(
            component,
            x0 + lx,
            y0 + ly,
            component_width,
            component_height,
            area,
            dark,
            gray,
            text_regions,
            page_area,
            polarity=polarity,
        )
        if candidate is None:
            rejected_reason = reason or rejected_reason
            continue
        if text_region["region_id"] not in candidate["matched_region_ids"]:
            continue

        ev = candidate["evidence"]
        if polarity == "dark":
            if ev["interior_brightness"] > 0.45:
                rejected_reason = "dark_bubble_too_bright"
                continue
        else:
            contrast_diff = ev["interior_brightness"] - ev["ring_brightness"]
            if (
                ev["interior_brightness"] < 0.65
                or (ev["boundary_coverage"] < 0.18 and contrast_diff < 0.12)
            ):
                rejected_reason = "weak_ocr_guided_boundary"
                continue

        candidate_area_ratio = candidate["area"] / max(1.0, page_area)
        score = candidate["confidence"] - candidate_area_ratio * 0.1
        if score > best_score:
            candidate["source"] = source_name
            best = candidate
            best_score = score

    del labels, stats
    return best, None if best is not None else rejected_reason


def _ocr_guided_candidate(
    text_region: dict[str, Any],
    text_regions: list[dict[str, Any]],
    dark: np.ndarray,
    gray: np.ndarray,
    page_area: float,
    min_side: int,
) -> tuple[dict[str, Any] | None, str | None]:
    if text_region.get("is_page_number") or text_region.get("explicit_non_speech"):
        return None, "non_speech_text_region"

    height, width = gray.shape
    tx, ty, tw, th = text_region["bbox"]
    center_x, center_y = text_region["center"]
    text_extent = max(tw, th)
    half_width = min(
        max(tw * 2.5, text_extent * 1.5, min(height, width) * 0.08),
        width * 0.4,
    )
    half_height = min(
        max(th * 2.5, text_extent * 1.5, min(height, width) * 0.08),
        height * 0.4,
    )
    x0 = max(0, int(round(center_x - half_width)))
    y0 = max(0, int(round(center_y - half_height)))
    x1 = min(width, int(round(center_x + half_width)))
    y1 = min(height, int(round(center_y + half_height)))
    crop_w, crop_h = x1 - x0, y1 - y0
    if crop_w < min_side * 2 or crop_h < min_side * 2:
        return None, "ocr_crop_too_small"

    if text_region.get("is_sfx"):
        return None, "non_speech_text_region"
    crop_dark = dark[y0:y1, x0:x1]
    crop_gray = gray[y0:y1, x0:x1]
    # Clear dark text strokes inside the OCR box before morphological closing so
    # vertical/dense dialogue columns don't fuse into a wall that splits the bubble.
    crop_border_dark = crop_dark.copy()
    for tr in text_regions:
        rtx, rty, rtw, rth = tr["bbox"]
        ix0 = max(0, rtx - x0 + 2)
        iy0 = max(0, rty - y0 + 2)
        ix1 = min(crop_w, rtx + rtw - x0 - 2)
        iy1 = min(crop_h, rty + rth - y0 - 2)
        if ix1 > ix0 and iy1 > iy0:
            crop_border_dark[iy0:iy1, ix0:ix1] = 0

    # 1. Standard bright interior with multi-scale gap sealing (handles broken
    #    borders, tails, double-lines, and spiky shout bubbles).
    base_k = _odd(text_extent * 0.18, 3, 9)
    alt_k = _odd(text_extent * 0.30, 7, 17)
    wide_k = _odd(text_extent * 0.50, 17, 35)
    kernel_sizes = list(dict.fromkeys([base_k, alt_k, wide_k]))
    rejected_reason = "no_local_enclosure"
    for k_size in kernel_sizes:
        kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (k_size, k_size))
        locally_closed = cv2.morphologyEx(crop_border_dark, cv2.MORPH_CLOSE, kernel)
        local_light = cv2.bitwise_not(locally_closed)
        best, reason = _search_crop_components(
            local_light,
            x0,
            y0,
            crop_w,
            crop_h,
            text_region,
            text_regions,
            dark,
            gray,
            page_area,
            min_side,
            polarity="light",
            source_name="ocr_guided",
        )
        del local_light, locally_closed
        if best is not None:
            return best, None
        rejected_reason = reason or rejected_reason

    # 1b. Stroke-hull fallback for wide tail openings or sketchy/broken borders.
    border_only = crop_dark.copy()
    bx0 = max(0, tx - x0 - 2)
    by0 = max(0, ty - y0 - 2)
    bx1 = min(crop_w, tx + tw - x0 + 2)
    by1 = min(crop_h, ty + th - y0 + 2)
    border_only[by0:by1, bx0:bx1] = 0
    border_only = cv2.dilate(border_only, np.ones((3, 3), np.uint8), iterations=1)
    stroke_contours, _ = cv2.findContours(
        border_only, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE
    )
    if stroke_contours:
        local_center = (float(center_x - x0), float(center_y - y0))
        best_hull_candidate = None
        best_hull_score = -1.0
        for sc in stroke_contours:
            if cv2.arcLength(sc, False) < max(20.0, text_extent * 1.8):
                continue
            hull = cv2.convexHull(sc)
            hull_area = float(cv2.contourArea(hull))
            if hull_area < max(36.0, page_area * 0.00015) or hull_area > page_area * 0.30:
                continue
            if cv2.pointPolygonTest(hull, local_center, False) < 0:
                continue
            hx, hy, hw, hh = cv2.boundingRect(hull)
            if min(hw, hh) < max(5, min_side // 2):
                continue
            hull_mask = np.zeros((hh, hw), dtype=np.uint8)
            cv2.fillPoly(hull_mask, [hull - [hx, hy]], 255)
            hull_mask = cv2.erode(hull_mask, np.ones((7, 7), np.uint8))
            mask_area = cv2.countNonZero(hull_mask)
            if mask_area <= 0:
                continue
            cand, _ = _candidate_for_component(
                hull_mask,
                x0 + hx,
                y0 + hy,
                hw,
                hh,
                mask_area,
                dark,
                gray,
                text_regions,
                page_area,
                polarity="light",
            )
            if cand is None or text_region["region_id"] not in cand["matched_region_ids"]:
                continue
            ev = cand["evidence"]
            if ev["boundary_coverage"] < 0.35 or ev["interior_brightness"] < 0.70:
                continue
            score = cand["confidence"] - (cand["area"] / max(1.0, page_area)) * 0.1
            if score > best_hull_score:
                cand["source"] = "ocr_guided_hull"
                best_hull_candidate = cand
                best_hull_score = score
        if best_hull_candidate is not None:
            return best_hull_candidate, None

    # 2. Dark / inverted speech bubble (black/dark interior with white text).
    local_tx = max(0, tx - x0)
    local_ty = max(0, ty - y0)
    local_tx1 = min(crop_w, local_tx + max(1, tw))
    local_ty1 = min(crop_h, local_ty + max(1, th))
    text_patch = crop_gray[local_ty:local_ty1, local_tx:local_tx1]
    if text_patch.size > 0 and float(np.percentile(text_patch, 25)) < 95.0:
        dark_interior = (crop_gray < 95).astype(np.uint8) * 255
        close_k = _odd(text_extent * 0.20, 5, 13)
        dark_interior = cv2.morphologyEx(
            dark_interior,
            cv2.MORPH_CLOSE,
            cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (close_k, close_k)),
        )
        best_dark, dark_reason = _search_crop_components(
            dark_interior,
            x0,
            y0,
            crop_w,
            crop_h,
            text_region,
            text_regions,
            dark,
            gray,
            page_area,
            min_side,
            polarity="dark",
            source_name="ocr_guided_dark",
            allow_border_touch=True,
        )
        del dark_interior
        if best_dark is not None:
            return best_dark, None
        rejected_reason = dark_reason or rejected_reason

    # 3. Borderless bright bubble over grey/screentone/drawn panel background.
    blurred = cv2.GaussianBlur(crop_gray, (5, 5), 0)
    bright_island = (blurred >= 210).astype(np.uint8) * 255
    fill_k = _odd(text_extent * 0.24, 5, 15)
    bright_island = cv2.morphologyEx(
        bright_island,
        cv2.MORPH_CLOSE,
        cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (fill_k, fill_k)),
    )
    best_island, island_reason = _search_crop_components(
        bright_island,
        x0,
        y0,
        crop_w,
        crop_h,
        text_region,
        text_regions,
        dark,
        gray,
        page_area,
        min_side,
        polarity="light",
        source_name="ocr_guided_borderless",
    )
    del bright_island
    if best_island is not None:
        return best_island, None

    return None, island_reason or rejected_reason


def _same_candidate(first: dict[str, Any], second: dict[str, Any]) -> bool:
    ax, ay, aw, ah = first["bbox"]
    bx, by, bw, bh = second["bbox"]
    inter_w = max(0, min(ax + aw, bx + bw) - max(ax, bx))
    inter_h = max(0, min(ay + ah, by + bh) - max(ay, by))
    intersection = inter_w * inter_h
    union = aw * ah + bw * bh - intersection
    if union > 0 and intersection / union > 0.72:
        return True
    min_area = min(aw * ah, bw * bh)
    if (
        min_area > 0
        and intersection / min_area > 0.85
        and first.get("matched_region_ids")
        and set(first["matched_region_ids"]) == set(second.get("matched_region_ids") or [])
    ):
        return True
    return False


def detect_bubbles(
    image_bgr: np.ndarray,
    text_regions: list[dict[str, Any]] | None = None,
    diagnostics: dict[str, Any] | None = None,
    debug_callback: Callable[[str, np.ndarray], None] | None = None,
    *,
    speech_bubbles_only: bool = False,
) -> tuple[list[dict[str, Any]], list[str]]:
    if image_bgr.ndim != 3 or image_bgr.shape[2] != 3:
        raise ValueError("Expected a three-channel BGR image.")
    total_started = perf_counter()
    stage_ms: dict[str, float] = {}
    rejected_reasons: dict[str, int] = {}
    if image_bgr.shape[0] == 0 or image_bgr.shape[1] == 0:
        if diagnostics is not None:
            diagnostics.update(
                {
                    "connected_components": 0,
                    "candidate_regions": 0,
                    "rejected_candidates": 0,
                    "rejection_reasons": {},
                    "final_bubble_count": 0,
                    "stage_ms": {"total": 0.0},
                }
            )
        return [], ["The source image is empty."]
    gray = cv2.cvtColor(image_bgr, cv2.COLOR_BGR2GRAY)
    height, width = gray.shape
    page_area = float(height * width)

    stage_started = perf_counter()
    dark = _dark_stroke_mask(gray)
    stage_ms["threshold"] = round((perf_counter() - stage_started) * 1000, 2)
    if debug_callback is not None:
        debug_callback("threshold", dark)

    text = _text_regions(text_regions or [], page_width=width, page_height=height)
    stage_started = perf_counter()
    light = cv2.bitwise_not(dark)
    component_count, labels, stats, _ = cv2.connectedComponentsWithStats(
        light, connectivity=8
    )
    del light
    stage_ms["connected_components"] = round(
        (perf_counter() - stage_started) * 1000, 2
    )
    if debug_callback is not None:
        component_vis = np.empty((height, width), dtype=np.uint8)
        np.remainder(labels, 254, out=component_vis, casting="unsafe")
        component_vis[labels == 0] = 0
        debug_callback("components", component_vis)
        del component_vis

    stage_started = perf_counter()
    min_area = max(64.0, page_area * 0.00025)
    max_area = page_area * 0.35
    min_side = max(6, int(min(height, width) * 0.009))
    candidates: list[dict[str, Any]] = []
    unknown_candidates: list[dict[str, Any]] = []
    candidate_contours: list[np.ndarray] | None = (
        [] if debug_callback is not None else None
    )

    def reject(reason: str) -> None:
        rejected_reasons[reason] = rejected_reasons.get(reason, 0) + 1

    for label in range(1, component_count):
        x, y, component_width, component_height, area = stats[label].tolist()
        if area < min_area or area > max_area:
            reject(
                "too_small_connected_component"
                if area < min_area
                else "oversized_connected_component"
            )
            continue
        if min(component_width, component_height) < min_side:
            reject("narrow_connected_component")
            continue
        touches_border = (
            x <= 0
            or y <= 0
            or x + component_width >= width
            or y + component_height >= height
        )
        component = (
            labels[y : y + component_height, x : x + component_width] == label
        ).astype(np.uint8)
        component *= 255
        candidate, reason = _candidate_for_component(
            component,
            x,
            y,
            component_width,
            component_height,
            area,
            dark,
            gray,
            text,
            page_area,
        )
        if candidate is None:
            reject(reason or "candidate_rejected")
            continue
        # Components touching the page border are usually page background.
        # Keep only when OCR evidence places dialogue inside the shape and the
        # shape does not swallow most of the page.
        if touches_border:
            if not candidate["matched_region_ids"]:
                reject("page_border_component")
                continue
            if candidate["area"] > page_area * 0.55:
                reject("page_border_oversized")
                continue
            if candidate["evidence"]["interior_brightness"] < 0.70:
                reject("page_border_low_brightness")
                continue
            candidate["source"] = "border_connected"
        if candidate_contours is not None:
            candidate_contours.append(
                np.rint(np.asarray(candidate["polygon"]))
                .astype(np.int32)
                .reshape(-1, 1, 2)
            )
        if candidate["kind"] == "unknown":
            unknown_candidates.append(candidate)
        else:
            candidates.append(candidate)

    del labels, stats

    # A border gap can join several white interiors into one connected
    # component. Odd-depth contours in the dark stroke mask recover enclosed
    # interiors independently of that white-region connectivity.
    contours, hierarchy = cv2.findContours(
        dark, cv2.RETR_TREE, cv2.CHAIN_APPROX_SIMPLE
    )
    if hierarchy is not None:
        contour_tree = hierarchy[0]
        for index, contour in enumerate(contours):
            depth = 0
            parent = int(contour_tree[index][3])
            while parent >= 0:
                depth += 1
                parent = int(contour_tree[parent][3])
            if depth % 2 == 0:
                continue
            contour_area = float(cv2.contourArea(contour))
            x, y, component_width, component_height = cv2.boundingRect(contour)
            if contour_area < min_area:
                reject("too_small_enclosed_contour")
                continue
            if contour_area > max_area:
                reject("oversized_enclosed_contour")
                continue
            if min(component_width, component_height) < min_side:
                reject("narrow_enclosed_contour")
                continue
            if (
                x <= 0
                or y <= 0
                or x + component_width >= width
                or y + component_height >= height
            ):
                reject("page_border_contour")
                continue

            local_contour = contour - [x, y]
            component = np.zeros((component_height, component_width), dtype=np.uint8)
            cv2.fillPoly(component, [local_contour], 255)
            area = cv2.countNonZero(component)
            candidate, reason = _candidate_for_component(
                component,
                x,
                y,
                component_width,
                component_height,
                area,
                dark,
                gray,
                text,
                page_area,
            )
            if candidate is None:
                reject(reason or "candidate_rejected")
                continue
            candidate["source"] = "enclosed_contour"
            if candidate_contours is not None:
                candidate_contours.append(
                    np.rint(np.asarray(candidate["polygon"]))
                    .astype(np.int32)
                    .reshape(-1, 1, 2)
                )
            if candidate["kind"] == "unknown":
                unknown_candidates.append(candidate)
            else:
                candidates.append(candidate)

    # Dark speech bubble pass: catch black/dark speech bubbles even when
    # first-pass OCR missed the white text inside them.
    dark_fill = (gray < 75).astype(np.uint8) * 255
    dark_close_k = _odd(min(height, width) * 0.012, 5, 9)
    dark_fill_closed = cv2.morphologyEx(
        dark_fill,
        cv2.MORPH_CLOSE,
        cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (dark_close_k, dark_close_k)),
    )
    d_count, d_labels, d_stats, _ = cv2.connectedComponentsWithStats(
        dark_fill_closed, connectivity=8
    )
    for label in range(1, d_count):
        dx, dy, dw, dh, d_area = d_stats[label].tolist()
        if d_area < max(min_area, page_area * 0.001) or d_area > page_area * 0.15:
            continue
        if min(dw, dh) < max(min_side, 18):
            continue
        if max(dw, dh) / max(1, min(dw, dh)) > 5.0:
            continue
        if dx <= 0 or dy <= 0 or dx + dw >= width or dy + dh >= height:
            continue
        d_comp = (d_labels[dy : dy + dh, dx : dx + dw] == label).astype(np.uint8) * 255
        d_gray = gray[dy : dy + dh, dx : dx + dw]
        bright_inside = float(cv2.countNonZero(((d_gray > 165) & (d_comp > 0)).astype(np.uint8))) / max(1, d_area)
        if bright_inside < 0.02 or bright_inside > 0.45:
            continue
        candidate, _ = _candidate_for_component(
            d_comp,
            dx,
            dy,
            dw,
            dh,
            d_area,
            dark,
            gray,
            text,
            page_area,
            polarity="dark",
        )
        if candidate is not None:
            candidate["source"] = "dark_component"
            candidates.append(candidate)
    del d_labels, d_stats, dark_fill, dark_fill_closed

    matched_text_ids = {
        region_id
        for candidate in candidates + unknown_candidates
        for region_id in candidate["matched_region_ids"]
    }
    ocr_guided_attempts = 0
    ocr_guided_candidates = 0
    for text_region in text:
        if text_region["region_id"] in matched_text_ids:
            continue
        if (
            text_region.get("is_page_number")
            or text_region.get("is_sfx")
            or text_region.get("explicit_non_speech")
        ):
            reject("non_speech_text_region")
            continue
        ocr_guided_attempts += 1
        candidate, reason = _ocr_guided_candidate(
            text_region, text, dark, gray, page_area, min_side
        )
        if candidate is None:
            reject(reason or "ocr_guided_rejected")
            continue
        ocr_guided_candidates += 1
        matched_text_ids.update(candidate["matched_region_ids"])
        if candidate_contours is not None:
            candidate_contours.append(
                np.rint(np.asarray(candidate["polygon"]))
                .astype(np.int32)
                .reshape(-1, 1, 2)
            )
        candidates.append(candidate)

    stage_ms["candidate_analysis"] = round(
        (perf_counter() - stage_started) * 1000, 2
    )
    if debug_callback is not None:
        contour_image = np.zeros((height, width), dtype=np.uint8)
        if candidate_contours:
            cv2.drawContours(contour_image, candidate_contours, -1, 255, 1)
        debug_callback("candidate_contours", contour_image)
        del contour_image

    raw_candidate_count = len(candidates) + len(unknown_candidates)
    if not speech_bubbles_only:
        # Keep the strongest text-supported candidates. Text-free unknown
        # candidates are useful for manual review but should not flood the UI.
        unknown_candidates.sort(key=lambda item: item["area"], reverse=True)
        candidates.extend(unknown_candidates[:12])

    stage_started = perf_counter()
    bubbles: list[dict[str, Any]] = []
    for candidate in candidates:
        if speech_bubbles_only and candidate.get("kind") != "speech_bubble":
            continue
        existing = next(
            (bubble for bubble in bubbles if _same_candidate(candidate, bubble)), None
        )
        if existing is None:
            bubbles.append(candidate)
        elif candidate["confidence"] > existing["confidence"]:
            bubbles[bubbles.index(existing)] = candidate
        elif (
            candidate["confidence"] == existing["confidence"]
            and candidate["area"] > existing["area"]
        ):
            bubbles[bubbles.index(existing)] = candidate

    bubbles.sort(key=lambda bubble: (bubble["bbox"][1], bubble["bbox"][0]))
    for index, bubble in enumerate(bubbles):
        bubble["bubble_id"] = f"bub_{index:03d}"
    stage_ms["deduplication"] = round((perf_counter() - stage_started) * 1000, 2)
    stage_ms["total"] = round((perf_counter() - total_started) * 1000, 2)

    if diagnostics is not None:
        diagnostics.update(
            {
                "connected_components": component_count - 1,
                "candidate_regions": raw_candidate_count,
                "rejected_candidates": sum(rejected_reasons.values()),
                "rejection_reasons": rejected_reasons,
                "ocr_guided_attempts": ocr_guided_attempts,
                "ocr_guided_candidates": ocr_guided_candidates,
                "speech_bubbles_only": speech_bubbles_only,
                "final_bubble_count": len(bubbles),
                "stage_ms": stage_ms,
            }
        )
    if debug_callback is not None:
        final_image = np.zeros((height, width), dtype=np.uint8)
        final_contours = [
            np.rint(np.asarray(bubble["polygon"]))
            .astype(np.int32)
            .reshape(-1, 1, 2)
            for bubble in bubbles
        ]
        if final_contours:
            cv2.drawContours(final_image, final_contours, -1, 255, 2)
        debug_callback("final_polygons", final_image)
        del final_image

    warnings: list[str] = []
    if not bubbles:
        warnings.append(
            "No enclosed speech balloon interiors met the geometry checks. "
            "Sound effects, page numbers, and free-floating text were excluded."
            if speech_bubbles_only
            else "No enclosed bright balloon interiors met the geometry checks. "
            "Borderless containers and free-floating text remain unclassified."
        )
    elif not text_regions:
        warnings.append(
            "No OCR regions were available; detected shapes have not been verified against dialogue."
        )
    return bubbles, warnings


def match_regions_to_bubbles(
    regions: list[dict[str, Any]],
    bubbles: list[dict[str, Any]],
    diagnostics: dict[str, Any] | None = None,
    image_shape: tuple[int, int] | None = None,
) -> tuple[list[dict[str, Any]], list[str]]:
    matching_started = perf_counter()
    warnings: list[str] = []
    unmatched: list[str] = []
    for bubble in bubbles:
        bubble["matched_region_ids"] = []

    page_height = int(image_shape[0]) if image_shape and len(image_shape) >= 2 else 0
    page_width = int(image_shape[1]) if image_shape and len(image_shape) >= 2 else 0

    parsed_bubbles: list[dict[str, Any]] = []
    for bubble in bubbles:
        polygon = bubble.get("polygon") or []
        try:
            points = np.asarray(polygon, dtype=np.float64)
        except (TypeError, ValueError):
            continue
        if (
            points.ndim != 2
            or points.shape[1] != 2
            or len(points) < 3
            or not np.isfinite(points).all()
        ):
            continue
        parsed_bubbles.append(
            {
                "bubble": bubble,
                "polygon": points,
                "bbox": polygon_to_bbox(points),
                "area": polygon_area(points),
            }
        )

    for region in regions:
        normalized = _text_regions(
            [region], page_width=page_width, page_height=page_height
        )
        polygon_points = (
            normalized[0]["polygon"]
            if normalized
            else np.empty((0, 2), dtype=np.float64)
        )
        if (
            polygon_points.ndim != 2
            or polygon_points.shape[1] != 2
            or len(polygon_points) < 3
            or not np.isfinite(polygon_points).all()
            or polygon_area(polygon_points) <= 0
        ):
            region.update(
                {
                    "bubble_id": None,
                    "bubble_type": "unknown",
                    "region_type": "unknown",
                    "matching_confidence": None,
                    "intersection_over_text": None,
                    "intersection_over_bubble": None,
                    "center_inside": False,
                }
            )
            unmatched.append(region.get("region_id", "?"))
            continue

        text_region = normalized[0]
        if text_region.get("is_page_number"):
            region.update(
                {
                    "bubble_id": None,
                    "bubble_type": "page_number",
                    "region_type": "page_number",
                    "matching_confidence": None,
                    "intersection_over_text": None,
                    "intersection_over_bubble": None,
                    "center_inside": False,
                }
            )
            unmatched.append(region.get("region_id", "?"))
            continue

        center = text_region["center"]
        text_area = text_region["area"]
        best: tuple[float, dict[str, Any], float, float, bool] | None = None
        for cached in parsed_bubbles:
            bubble = cached["bubble"]
            bx, by, bw, bh = cached["bbox"]
            tx, ty, tw, th = text_region["bbox"]
            if tx + tw <= bx or ty + th <= by or tx >= bx + bw or ty >= by + bh:
                continue
            bubble_polygon = cached["polygon"]
            intersection = _polygon_intersection_area(
                polygon_points,
                text_region["bbox"],
                bubble_polygon,
                cached["bbox"],
            )
            coverage = min(1.0, intersection / max(1.0, text_area))
            bubble_area = max(1.0, cached["area"])
            containment = min(1.0, intersection / bubble_area)
            center_inside = point_in_polygon(center, bubble_polygon)
            score = 0.50 * coverage + 0.30 * float(center_inside) + 0.20 * containment
            reliable = (
                (center_inside and coverage >= 0.08)
                or coverage >= 0.30
                or (containment >= 0.20 and center_inside)
            )
            if reliable and (best is None or score > best[0]):
                best = (score, bubble, coverage, containment, center_inside)

        if best is None:
            non_speech_type = (
                classify_non_speech_region(region, page_width, page_height)
                if page_width > 0 and page_height > 0
                else "unknown"
            )
            region.update(
                {
                    "bubble_id": None,
                    "bubble_type": non_speech_type,
                    "region_type": non_speech_type,
                    "matching_confidence": None,
                    "intersection_over_text": None,
                    "intersection_over_bubble": None,
                    "center_inside": False,
                }
            )
            unmatched.append(region.get("region_id", "?"))
            continue

        score, bubble, coverage, containment, center_inside = best
        if (
            page_width > 0
            and page_height > 0
            and is_likely_sound_effect(
                region, page_width, page_height, has_bubble_enclosure=True
            )
        ):
            region.update(
                {
                    "bubble_id": None,
                    "bubble_type": "sound_effect",
                    "region_type": "sound_effect",
                    "matching_confidence": None,
                    "intersection_over_text": None,
                    "intersection_over_bubble": None,
                    "center_inside": False,
                }
            )
            unmatched.append(region.get("region_id", "?"))
            continue

        region.update(
            {
                "bubble_id": bubble["bubble_id"],
                "bubble_type": bubble.get(
                    "bubble_type", bubble.get("kind", "unknown")
                ),
                "region_type": bubble.get(
                    "bubble_type", bubble.get("kind", "unknown")
                ),
                "matching_confidence": round(score, 4),
                "intersection_over_text": round(coverage, 4),
                "intersection_over_bubble": round(containment, 4),
                "center_inside": center_inside,
            }
        )
        bubble.setdefault("matched_region_ids", []).append(
            region.get("region_id", "?")
        )

    # Sort each bubble's matched_region_ids in reading order (vertical RTL or horizontal LTR).
    region_by_id = {str(r.get("region_id", "?")): r for r in regions}
    for bubble in bubbles:
        mids = bubble.get("matched_region_ids") or []
        if len(mids) > 1:
            matched_objs = [region_by_id[mid] for mid in mids if mid in region_by_id]
            vertical_votes = sum(
                1
                for obj in matched_objs
                if str(obj.get("orientation") or "").lower() == "vertical"
                or (
                    not obj.get("orientation")
                    and obj.get("bbox")
                    and len(obj["bbox"]) == 4
                    and obj["bbox"][3] > obj["bbox"][2] * 1.35
                )
            )
            orient = "vertical" if vertical_votes > len(matched_objs) / 2 else "horizontal"
            ordered = sort_regions_reading_order(
                matched_objs,
                orient,
                bbox_getter=lambda item: item.get("bbox") or polygon_to_bbox(item["polygon"]),
            )
            bubble["matched_region_ids"] = [
                str(obj.get("region_id", "?")) for obj in ordered
            ]

    if unmatched:
        warnings.append(
            f"{len(unmatched)} OCR region(s) have no reliable bubble match and remain excluded/unclassified: "
            f"{', '.join(unmatched[:12])}"
        )
    if diagnostics is not None:
        diagnostics["matching_ms"] = round(
            (perf_counter() - matching_started) * 1000, 2
        )
        diagnostics["unmatched_ocr_regions"] = len(unmatched)
    return regions, warnings
