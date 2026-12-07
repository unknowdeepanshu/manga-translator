from __future__ import annotations

import math

import cv2
import numpy as np

from app.utils.geometry import clip_bbox, polygon_to_bbox


def crop_polygon(image_bgr: np.ndarray, polygon: list[list[float]], pad: int = 4) -> np.ndarray:
    h, w = image_bgr.shape[:2]
    bbox = clip_bbox(polygon_to_bbox(polygon), w, h)
    x, y, bw, bh = bbox
    x0, y0 = max(0, x - pad), max(0, y - pad)
    x1, y1 = min(w, x + bw + pad), min(h, y + bh + pad)
    crop = image_bgr[y0:y1, x0:x1].copy()
    mask = np.zeros(crop.shape[:2], dtype=np.uint8)
    pts = np.array([[p[0] - x0, p[1] - y0] for p in polygon], dtype=np.int32)
    cv2.fillPoly(mask, [pts], 255)
    kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (max(pad * 2 + 1, 3), max(pad * 2 + 1, 3)))
    mask = cv2.dilate(mask, kernel)
    masked = crop.copy()
    masked[mask == 0] = 255
    return masked


def letter_mask_from_region(image_bgr: np.ndarray, polygon: list[list[float]], expand_px: int) -> np.ndarray:
    mask, _ = letter_mask_and_expansion(
        image_bgr, polygon, expand_px=expand_px, adaptive=True
    )
    return mask


def _component_artwork(
    ink_candidates: np.ndarray,
    polygon_mask: np.ndarray,
    search_mask: np.ndarray,
    roi_shape: tuple[int, int],
) -> tuple[np.ndarray, int]:
    """Separate large illustration/outline components from text-sized strokes.

    The OCR polygon is authoritative: components that are substantially larger
    than the text area, or that only graze the search window, are treated as
    artwork and are not removed.  Small, detached components near the polygon
    *are* kept because tight OCR boxes frequently clip punctuation and stroke
    ends.
    """
    count, labels, stats, _ = cv2.connectedComponentsWithStats(
        ink_candidates, connectivity=8
    )
    kept = np.zeros(roi_shape, dtype=np.uint8)
    artwork = np.zeros(roi_shape, dtype=np.uint8)
    polygon_area = max(1, cv2.countNonZero(polygon_mask))
    px, py, pw, ph = cv2.boundingRect(polygon_mask)
    near_polygon = cv2.dilate(
        polygon_mask,
        cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5)),
    )
    for label in range(1, count):
        x, y, width, height, area = stats[label].tolist()
        component = (labels[y : y + height, x : x + width] == label).astype(np.uint8)
        component_mask = np.zeros_like(ink_candidates)
        component_mask[y : y + height, x : x + width] = component * 255
        touches_polygon = cv2.countNonZero(cv2.bitwise_and(component_mask, near_polygon)) > 0
        inside_polygon = cv2.countNonZero(
            cv2.bitwise_and(component_mask, polygon_mask)
        ) > 0
        component_area = int(area)
        oversized = (
            width > max(12, pw * 1.35)
            or height > max(12, ph * 1.35)
            or component_area > max(64, polygon_area * 0.45)
        )
        # Long thin components that run across the whole search window are
        # almost always bubble borders or character outlines.
        border_like = (
            not touches_polygon
            and (width > pw or height > ph)
            and min(width, height) <= max(3, int(round(min(pw, ph) * 0.08)))
        )
        if (inside_polygon or touches_polygon) and not oversized and not border_like:
            kept = cv2.bitwise_or(kept, component_mask)
        elif not oversized and not border_like and _near_bbox(
            [x, y, width, height], [px, py, pw, ph], pad=max(2, min(6, int(pw * 0.08)))
        ):
            # Detached punctuation/stroke fragments close to a tight OCR box.
            kept = cv2.bitwise_or(kept, component_mask)
        elif component_area >= max(20, int(polygon_area * 0.015)):
            artwork = cv2.bitwise_or(artwork, component_mask)
    kept = cv2.bitwise_and(kept, search_mask)
    return kept, int(cv2.countNonZero(artwork))


def _near_bbox(
    first: list[int], second: list[int], pad: int = 0
) -> bool:
    ax, ay, aw, ah = first
    bx, by, bw, bh = second
    return not (
        ax + aw < bx - pad
        or bx + bw < ax - pad
        or ay + ah < by - pad
        or by + bh < ay - pad
    )


def letter_mask_and_expansion(
    image_bgr: np.ndarray,
    polygon: list[list[float]],
    expand_px: int,
    adaptive: bool = True,
) -> tuple[np.ndarray, int]:
    """Build a binary removal mask for one OCR polygon.

    The mask is white where original lettering should be removed and black
    elsewhere.  It intentionally returns a full-image single-channel array so
    callers can combine region masks without re-scaling coordinates.
    """
    h, w = image_bgr.shape[:2]
    empty = np.zeros((h, w), dtype=np.uint8)
    if len(polygon) < 3 or expand_px < 0:
        return empty, 0
    points = np.asarray(polygon, dtype=np.float64)
    if points.ndim != 2 or points.shape[1] != 2 or not np.isfinite(points).all():
        return empty, 0

    # Search slightly beyond a tight OCR polygon so antialiasing, punctuation
    # and clipped stroke ends are included.
    search_pad = max(3, int(expand_px) + 2)
    x0 = max(0, int(np.floor(points[:, 0].min())) - search_pad)
    y0 = max(0, int(np.floor(points[:, 1].min())) - search_pad)
    x1 = min(w, int(np.ceil(points[:, 0].max())) + search_pad + 1)
    y1 = min(h, int(np.ceil(points[:, 1].max())) + search_pad + 1)
    if x1 <= x0 or y1 <= y0:
        return empty, 0

    gray = cv2.cvtColor(image_bgr, cv2.COLOR_BGR2GRAY)
    roi = gray[y0:y1, x0:x1]
    points[:, 0] = np.clip(points[:, 0] - x0, 0, roi.shape[1] - 1)
    points[:, 1] = np.clip(points[:, 1] - y0, 0, roi.shape[0] - 1)
    polygon_mask = np.zeros(roi.shape, dtype=np.uint8)
    cv2.fillPoly(polygon_mask, [np.rint(points).astype(np.int32)], 255)
    if not cv2.countNonZero(polygon_mask):
        return empty, 0

    inside = roi[polygon_mask > 0]
    background_level = float(np.median(inside))
    ring_kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5))
    ring = cv2.bitwise_and(
        cv2.dilate(polygon_mask, ring_kernel), cv2.bitwise_not(polygon_mask)
    )
    ring_values = roi[ring > 0]
    if ring_values.size:
        ring_level = float(np.median(ring_values))
        # A ring median is a better background estimate for text that fills
        # most of a very tight OCR box.
        if abs(ring_level - background_level) < 48:
            background_level = ring_level
    local_spread = float(np.median(np.abs(inside - background_level))) if inside.size else 0.0

    search_mask = cv2.dilate(
        polygon_mask,
        cv2.getStructuringElement(
            cv2.MORPH_ELLIPSE,
            (max(5, search_pad * 2 + 1), max(5, search_pad * 2 + 1)),
        ),
    )
    threshold_input = roi.copy()
    threshold_input[polygon_mask == 0] = int(round(background_level))
    polarity = cv2.THRESH_BINARY_INV if background_level >= 127 else cv2.THRESH_BINARY
    _threshold_value, otsu_ink = cv2.threshold(
        threshold_input, 0, 255, polarity | cv2.THRESH_OTSU
    )
    delta = max(16.0, min(64.0, local_spread * 2.2 + 12.0))
    difference = cv2.absdiff(roi, np.full_like(roi, int(round(background_level))))
    contrast_ink = np.where(difference > delta, 255, 0).astype(np.uint8)
    ink_candidates = cv2.bitwise_or(otsu_ink, contrast_ink)
    ink_candidates = cv2.bitwise_and(ink_candidates, search_mask)
    ink_candidates = cv2.morphologyEx(
        ink_candidates, cv2.MORPH_CLOSE, np.ones((2, 2), np.uint8)
    )
    if not cv2.countNonZero(ink_candidates):
        return empty, 0

    ink, artwork_pixels = _component_artwork(
        ink_candidates, polygon_mask, search_mask, roi.shape
    )
    if not cv2.countNonZero(ink):
        # Very tight boxes and low-contrast scans can lose component structure.
        ink = ink_candidates
    # Remove any artwork that was pre-classified before expansion.  Bubble
    # outlines are protected again by the caller when requested.
    if artwork_pixels:
        artwork = cv2.bitwise_and(ink_candidates, cv2.bitwise_not(ink))
        ink[artwork > 0] = 0

    expansion = int(expand_px)
    if adaptive and ink.any():
        distances = cv2.distanceTransform(ink, cv2.DIST_L2, 5)
        stroke_width = 2 * float(np.median(distances[ink > 0]))
        # Always allow at least one pixel so antialiased edges are covered.
        expansion = min(
            int(expand_px),
            max(1, int(math.ceil(stroke_width * 0.9))),
        ) if expand_px > 0 else 0
    if expansion > 0:
        kernel = cv2.getStructuringElement(
            cv2.MORPH_ELLIPSE, (expansion * 2 + 1, expansion * 2 + 1)
        )
        ink = cv2.dilate(ink, kernel)
    ink = cv2.bitwise_and(ink, search_mask)

    result = np.zeros((h, w), dtype=np.uint8)
    result[y0:y1, x0:x1] = np.where(ink > 0, 255, 0).astype(np.uint8)
    return result, expansion
