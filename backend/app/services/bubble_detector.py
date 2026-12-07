from __future__ import annotations

from typing import Any

import cv2
import numpy as np

from app.utils.geometry import (
    polygon_area,
    polygon_centroid,
    polygon_intersection_area,
    polygon_to_bbox,
    point_in_polygon,
)

REGION_TYPES = {"speech_bubble", "narration_box", "sound_effect", "unknown"}


def _odd(value: float, minimum: int = 3, maximum: int = 15) -> int:
    number = max(minimum, min(maximum, int(round(value))))
    return number if number % 2 else number + 1


def _dark_stroke_mask(gray: np.ndarray) -> np.ndarray:
    height, width = gray.shape
    block_size = _odd(min(height, width) / 10.0, 15, 51)
    dark = cv2.adaptiveThreshold(
        cv2.GaussianBlur(gray, (3, 3), 0),
        255,
        cv2.ADAPTIVE_THRESH_GAUSSIAN_C,
        cv2.THRESH_BINARY_INV,
        block_size,
        7,
    )
    # Seal small gaps in hand-drawn balloon borders (including narrow tails)
    # so enclosed interiors can be found reliably.
    kernel_size = _odd(min(height, width) * 0.012, 3, 9)
    return cv2.morphologyEx(
        dark,
        cv2.MORPH_CLOSE,
        cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (kernel_size, kernel_size)),
        iterations=1,
    )


def _contour_polygon(component: np.ndarray, offset_x: int, offset_y: int) -> list[list[float]] | None:
    contours, _ = cv2.findContours(component, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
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


def _interior_polygon(
    component: np.ndarray, offset_x: int, offset_y: int, width: int, height: int
) -> list[list[float]] | None:
    inset = max(2, int(round(min(width, height) * 0.04)))
    kernel = cv2.getStructuringElement(
        cv2.MORPH_ELLIPSE, (inset * 2 + 1, inset * 2 + 1)
    )
    eroded = cv2.erode(component, kernel)
    if cv2.countNonZero(eroded) < 24:
        eroded = component
    return _contour_polygon(eroded, offset_x, offset_y)


def _is_rectangular_box(contour: np.ndarray, area: float, bbox: list[int]) -> bool:
    perimeter = cv2.arcLength(contour, True)
    approx = cv2.approxPolyDP(contour, 0.02 * perimeter, True).reshape(-1, 2)
    if len(approx) != 4:
        return False
    x, y, width, height = bbox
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


def _text_centers(text_regions: list[dict[str, Any]]) -> list[tuple[str, tuple[float, float]]]:
    centers: list[tuple[str, tuple[float, float]]] = []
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
        centers.append((str(region.get("region_id", "?")), polygon_centroid(points)))
    return centers


def _candidate_for_component(
    component: np.ndarray,
    x: int,
    y: int,
    width: int,
    height: int,
    area: int,
    dark: np.ndarray,
    gray: np.ndarray,
    centers: list[tuple[str, tuple[float, float]]],
    page_area: float,
) -> dict[str, Any] | None:
    if area <= 0:
        return None
    contour_polygon = _contour_polygon(component, x, y)
    if contour_polygon is None:
        return None
    local_polygon = np.asarray(contour_polygon, dtype=np.float64) - [x, y]
    filled = np.zeros((height, width), dtype=np.uint8)
    cv2.fillPoly(filled, [np.rint(local_polygon).astype(np.int32)], 255)
    interior_values = gray[y : y + height, x : x + width][component > 0]
    interior_brightness = (
        float(np.mean(interior_values)) / 255.0 if interior_values.size else 0.0
    )
    ring = cv2.bitwise_and(
        cv2.dilate(component, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5))),
        cv2.bitwise_not(component),
    )
    boundary_pixels = ring > 0
    boundary_coverage = (
        float(np.mean(dark[y : y + height, x : x + width][boundary_pixels] > 0))
        if np.any(boundary_pixels)
        else 0.0
    )
    dark_inside = float(
        np.mean(dark[y : y + height, x : x + width][component > 0] > 0)
    )
    matched_ids = [
        region_id
        for region_id, center in centers
        if point_in_polygon(center, contour_polygon)
    ]
    text_support = len(matched_ids)
    bbox = [int(x), int(y), int(width), int(height)]
    perimeter = float(cv2.arcLength(np.asarray(local_polygon, dtype=np.int32).reshape(-1, 1, 2), True))
    circularity = float(4 * np.pi * area / (perimeter * perimeter + 1e-9))
    rectilinear = _is_rectangular_box(
        np.asarray(local_polygon, dtype=np.int32).reshape(-1, 1, 2), float(area), bbox
    )
    brightness_score = min(1.0, max(0.0, (interior_brightness - 0.55) / 0.4))
    boundary_score = min(1.0, boundary_coverage / 0.75)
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
        kind = "narration_box" if rectilinear else "speech_bubble"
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
            return None
        kind = "unknown"

    interior_polygon = _interior_polygon(component, x, y, width, height) or contour_polygon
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
        "confidence": confidence,
        "confidence_basis": "closed_contour_geometry",
        "evidence": {
            "boundary_coverage": round(boundary_coverage, 4),
            "interior_brightness": round(interior_brightness, 4),
            "enclosure_ratio": 1.0,
            "interior_dark_fraction": round(dark_inside, 4),
            "text_support": text_support,
            "rectangularity": round(area / max(1.0, float(width * height)), 4),
        },
        "matched_region_ids": matched_ids,
        "source": "detected",
    }


def _same_candidate(first: dict[str, Any], second: dict[str, Any]) -> bool:
    ax, ay, aw, ah = first["bbox"]
    bx, by, bw, bh = second["bbox"]
    inter_w = max(0, min(ax + aw, bx + bw) - max(ax, bx))
    inter_h = max(0, min(ay + ah, by + bh) - max(ay, by))
    intersection = inter_w * inter_h
    union = aw * ah + bw * bh - intersection
    return union > 0 and intersection / union > 0.82


def detect_bubbles(
    image_bgr: np.ndarray,
    text_regions: list[dict[str, Any]] | None = None,
) -> tuple[list[dict[str, Any]], list[str]]:
    if image_bgr.ndim != 3 or image_bgr.shape[2] != 3:
        raise ValueError("Expected a three-channel BGR image.")
    gray = cv2.cvtColor(image_bgr, cv2.COLOR_BGR2GRAY)
    height, width = gray.shape
    page_area = float(height * width)
    if page_area <= 0:
        return [], ["The source image is empty."]

    dark = _dark_stroke_mask(gray)
    light = cv2.bitwise_not(dark)
    component_count, labels, stats, _ = cv2.connectedComponentsWithStats(
        light, connectivity=8
    )
    centers = _text_centers(text_regions or [])
    min_area = max(120.0, page_area * 0.0007)
    max_area = page_area * 0.35
    min_side = max(10, int(min(height, width) * 0.018))
    candidates: list[dict[str, Any]] = []
    unknown_candidates: list[dict[str, Any]] = []
    for label in range(1, component_count):
        x, y, component_width, component_height, area = stats[label].tolist()
        if area < min_area or area > max_area:
            continue
        if min(component_width, component_height) < min_side:
            continue
        # Components touching the page border are the page background, not a
        # sealed balloon interior.
        if x <= 0 or y <= 0 or x + component_width >= width or y + component_height >= height:
            continue
        component = (labels[y : y + component_height, x : x + component_width] == label)
        component_u8 = component.astype(np.uint8) * 255
        candidate = _candidate_for_component(
            component_u8,
            x,
            y,
            component_width,
            component_height,
            area,
            dark,
            gray,
            centers,
            page_area,
        )
        if candidate is None:
            continue
        if candidate["kind"] == "unknown":
            unknown_candidates.append(candidate)
        else:
            candidates.append(candidate)

    # Keep the strongest text-supported candidates.  Text-free unknown
    # candidates are useful for manual review but should not flood the UI.
    unknown_candidates.sort(key=lambda item: item["area"], reverse=True)
    candidates.extend(unknown_candidates[:12])

    bubbles: list[dict[str, Any]] = []
    for candidate in candidates:
        existing = next((bubble for bubble in bubbles if _same_candidate(candidate, bubble)), None)
        if existing is None:
            bubbles.append(candidate)
        elif candidate["confidence"] > existing["confidence"]:
            bubbles[bubbles.index(existing)] = candidate
        elif candidate["confidence"] == existing["confidence"] and candidate["area"] > existing["area"]:
            bubbles[bubbles.index(existing)] = candidate

    bubbles.sort(key=lambda bubble: (bubble["bbox"][1], bubble["bbox"][0]))
    for index, bubble in enumerate(bubbles):
        bubble["bubble_id"] = f"bub_{index:03d}"
    warnings: list[str] = []
    if not bubbles:
        warnings.append(
            "No enclosed bright balloon interiors met the geometry checks. "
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
) -> tuple[list[dict[str, Any]], list[str]]:
    warnings: list[str] = []
    unmatched: list[str] = []
    for bubble in bubbles:
        bubble["matched_region_ids"] = []

    for region in regions:
        polygon = region.get("polygon")
        if not polygon and region.get("bbox"):
            x, y, width, height = region["bbox"]
            polygon = [
                [x, y],
                [x + width, y],
                [x + width, y + height],
                [x, y + height],
            ]
        if not polygon or len(polygon) < 3:
            polygon_points = np.empty((0, 2), dtype=np.float64)
        else:
            try:
                polygon_points = np.asarray(polygon, dtype=np.float64)
            except (TypeError, ValueError):
                polygon_points = np.empty((0, 2), dtype=np.float64)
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

        polygon = polygon_points.tolist()
        center = polygon_centroid(polygon)
        text_area = polygon_area(polygon)
        best: tuple[float, dict[str, Any], float, float, bool] | None = None
        for bubble in bubbles:
            bubble_polygon = bubble.get("polygon") or []
            if len(bubble_polygon) < 3:
                continue
            try:
                bubble_polygon = np.asarray(bubble_polygon, dtype=np.float64)
            except (TypeError, ValueError):
                continue
            if (
                bubble_polygon.ndim != 2
                or bubble_polygon.shape[1] != 2
                or not np.isfinite(bubble_polygon).all()
            ):
                continue
            intersection = polygon_intersection_area(polygon, bubble_polygon)
            coverage = min(1.0, intersection / max(1.0, text_area))
            bubble_area = max(1.0, polygon_area(bubble_polygon))
            containment = min(1.0, intersection / bubble_area)
            center_inside = point_in_polygon(center, bubble_polygon)
            score = 0.50 * coverage + 0.30 * float(center_inside) + 0.20 * containment
            reliable = (
                (center_inside and coverage >= 0.12)
                or coverage >= 0.60
                or (containment >= 0.35 and center_inside)
            )
            if reliable and (best is None or score > best[0]):
                best = (score, bubble, coverage, containment, center_inside)

        if best is None:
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

        score, bubble, coverage, containment, center_inside = best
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

    if unmatched:
        warnings.append(
            f"{len(unmatched)} OCR region(s) have no reliable bubble match and remain unknown: "
            f"{', '.join(unmatched[:12])}"
        )
    return regions, warnings
