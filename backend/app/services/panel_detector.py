from __future__ import annotations

from typing import Any

import cv2
import numpy as np

from app.utils.geometry import (
    bbox_center,
    bbox_to_polygon,
    polygon_area,
    polygon_centroid,
    polygon_intersection_area,
    polygon_to_bbox,
    point_in_polygon,
)


def _contour_polygon(contour: np.ndarray) -> list[list[float]]:
    perimeter = cv2.arcLength(contour, True)
    epsilon = max(2.0, perimeter * 0.01)
    approx = cv2.approxPolyDP(contour, epsilon, True).reshape(-1, 2)
    if len(approx) < 4:
        approx = contour.reshape(-1, 2)
    return [[float(x), float(y)] for x, y in approx]


def _bbox_iou(a: list[int], b: list[int]) -> float:
    ax, ay, aw, ah = a
    bx, by, bw, bh = b
    ax2, ay2 = ax + aw, ay + ah
    bx2, by2 = bx + bw, by + bh
    ix0, iy0 = max(ax, bx), max(ay, by)
    ix1, iy1 = min(ax2, bx2), min(ay2, by2)
    inter = max(0, ix1 - ix0) * max(0, iy1 - iy0)
    union = aw * ah + bw * bh - inter
    return inter / union if union else 0.0


def _line_masks(gray: np.ndarray) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Return (dark, horizontal_lines, vertical_lines) masks.

    Frame lines are long, thin dark runs.  Opening with a long kernel keeps
    them while discarding most artwork strokes.
    """
    height, width = gray.shape
    dark = cv2.adaptiveThreshold(
        cv2.GaussianBlur(gray, (5, 5), 0),
        255,
        cv2.ADAPTIVE_THRESH_GAUSSIAN_C,
        cv2.THRESH_BINARY_INV,
        35,
        12,
    )
    h_kernel = cv2.getStructuringElement(
        cv2.MORPH_RECT, (max(15, int(width * 0.12)), 1)
    )
    v_kernel = cv2.getStructuringElement(
        cv2.MORPH_RECT, (1, max(15, int(height * 0.12)))
    )
    horizontal = cv2.morphologyEx(dark, cv2.MORPH_OPEN, h_kernel)
    vertical = cv2.morphologyEx(dark, cv2.MORPH_OPEN, v_kernel)
    return dark, horizontal, vertical


def _runs(indices: list[int]) -> list[tuple[int, int]]:
    runs: list[tuple[int, int]] = []
    start = prev = None
    for index in indices:
        if start is None:
            start = prev = index
        elif index == prev + 1:
            prev = index
        else:
            runs.append((start, prev))
            start = prev = index
    if start is not None:
        runs.append((start, prev))
    return runs


def _separators(
    mask: np.ndarray,
    region: list[int],
    axis: str,
    threshold: float,
    max_thickness: int,
) -> list[tuple[int, int]]:
    x, y, w, h = region
    sub = mask[y : y + h, x : x + w]
    if sub.size == 0:
        return []
    if axis == "horizontal":
        coverage = (sub > 0).sum(axis=1)
        span = w
        offset = y
        limit = h
    else:
        coverage = (sub > 0).sum(axis=0)
        span = h
        offset = x
        limit = w
    indices = [i for i, value in enumerate(coverage) if value >= span * threshold]
    found: list[tuple[int, int]] = []
    for start, end in _runs(indices):
        thickness = end - start + 1
        if thickness > max_thickness:
            continue
        # Ignore lines that sit on the region edge; those are page/panel borders.
        if start <= limit * 0.05 or end >= limit * 0.95:
            continue
        found.append((start + offset, end + offset))
    return found


def _xy_cut(
    horizontal: np.ndarray,
    vertical: np.ndarray,
    region: list[int],
    page_width: int,
    page_height: int,
    min_panel_w: int,
    min_panel_h: int,
    depth: int = 0,
) -> list[list[int]]:
    x, y, w, h = region
    if w < min_panel_w or h < min_panel_h or depth > 8:
        return []

    h_seps = _separators(
        horizontal,
        region,
        "horizontal",
        threshold=0.60,
        max_thickness=max(4, int(h * 0.05)),
    )
    if h_seps:
        bands: list[list[int]] = []
        top = y
        for start, end in h_seps:
            if start - top >= min_panel_h:
                bands.append([x, top, w, start - top])
            top = end + 1
        if y + h - top >= min_panel_h:
            bands.append([x, top, w, y + h - top])
        if len(bands) > 1:
            collected: list[list[int]] = []
            for band in bands:
                collected.extend(
                    _xy_cut(
                        horizontal,
                        vertical,
                        band,
                        page_width,
                        page_height,
                        min_panel_w,
                        min_panel_h,
                        depth + 1,
                    )
                )
            return collected

    v_seps = _separators(
        vertical,
        region,
        "vertical",
        threshold=0.60,
        max_thickness=max(4, int(w * 0.05)),
    )
    if v_seps:
        bands = []
        left = x
        for start, end in v_seps:
            if start - left >= min_panel_w:
                bands.append([left, y, start - left, h])
            left = end + 1
        if x + w - left >= min_panel_w:
            bands.append([left, y, x + w - left, h])
        if len(bands) > 1:
            collected = []
            for band in bands:
                collected.extend(
                    _xy_cut(
                        horizontal,
                        vertical,
                        band,
                        page_width,
                        page_height,
                        min_panel_w,
                        min_panel_h,
                        depth + 1,
                    )
                )
            return collected

    return [region]


def _separator_support(
    region: list[int],
    h_seps: list[tuple[int, int]],
    v_seps: list[tuple[int, int]],
    page_width: int,
    page_height: int,
) -> float:
    x, y, w, h = region
    edges = [
        y <= 3 or any(abs(y - start) <= 6 or abs(y - end) <= 6 for start, end in h_seps),
        y + h >= page_height - 3
        or any(abs(y + h - start) <= 6 or abs(y + h - end) <= 6 for start, end in h_seps),
        x <= 3 or any(abs(x - start) <= 6 or abs(x - end) <= 6 for start, end in v_seps),
        x + w >= page_width - 3
        or any(abs(x + w - start) <= 6 or abs(x + w - end) <= 6 for start, end in v_seps),
    ]
    return sum(1 for edge in edges if edge) / 4.0


def _find_border(
    mask: np.ndarray,
    region: list[int],
    axis: str,
    side: str,
) -> tuple[int, int] | None:
    x, y, w, h = region
    if axis == "horizontal":
        depth = max(3, int(h * 0.12))
        if side == "top":
            start = y
            stop = min(y + h, y + depth)
        else:
            start = max(y, y + h - depth)
            stop = y + h
        sub = mask[start:stop, x : x + w]
        if sub.size == 0:
            return None
        coverage = (sub > 0).sum(axis=1)
        indices = [i for i, value in enumerate(coverage) if value >= w * 0.55]
        runs = _runs(indices)
        if not runs:
            return None
        run = runs[0] if side == "top" else runs[-1]
        return start + run[0], start + run[1]
    depth = max(3, int(w * 0.12))
    if side == "left":
        start = x
        stop = min(x + w, x + depth)
    else:
        start = max(x, x + w - depth)
        stop = x + w
    sub = mask[y : y + h, start:stop]
    if sub.size == 0:
        return None
    coverage = (sub > 0).sum(axis=0)
    indices = [i for i, value in enumerate(coverage) if value >= h * 0.55]
    runs = _runs(indices)
    if not runs:
        return None
    run = runs[0] if side == "left" else runs[-1]
    return start + run[0], start + run[1]


def _tighten_leaf(
    horizontal: np.ndarray,
    vertical: np.ndarray,
    region: list[int],
) -> list[int]:
    x, y, w, h = region
    x0, y0, x1, y1 = x, y, x + w, y + h
    top = _find_border(horizontal, region, "horizontal", "top")
    if top:
        y0 = max(y0, top[1] + 1)
    bottom = _find_border(horizontal, region, "horizontal", "bottom")
    if bottom:
        y1 = min(y1, bottom[0])
    left = _find_border(vertical, region, "vertical", "left")
    if left:
        x0 = max(x0, left[1] + 1)
    right = _find_border(vertical, region, "vertical", "right")
    if right:
        x1 = min(x1, right[0])
    return [int(x0), int(y0), int(x1 - x0), int(y1 - y0)]


def detect_panels(image_bgr: np.ndarray) -> tuple[list[dict[str, Any]], list[str]]:
    """Detect manga panels by recursively cutting on long frame lines.

    The page is split on horizontal frame lines first, then vertical lines,
    recursively.  This handles full-width bands, irregular grids and pages with
    only horizontal gutters.  Page margins and detached slivers are discarded so
    the whole page is never reported as a single panel.
    """
    if image_bgr.ndim != 3 or image_bgr.shape[2] != 3:
        raise ValueError("Expected a three-channel BGR image.")
    gray = cv2.cvtColor(image_bgr, cv2.COLOR_BGR2GRAY)
    height, width = gray.shape
    page_area = float(height * width)
    if page_area <= 0:
        return [], ["The source image is empty."]

    _dark, horizontal, vertical = _line_masks(gray)
    ink_fraction = float(np.mean(_dark > 0))
    if ink_fraction < 0.002:
        return [], ["The page has no detectable panel boundaries."]

    # Slivers smaller than these are page margins / thin decorative strips, not
    # readable panels.  They are still editable manually from the dashboard.
    min_panel_w = max(40, int(width * 0.12))
    min_panel_h = max(40, int(height * 0.10))
    leaves = _xy_cut(
        horizontal,
        vertical,
        [0, 0, width, height],
        width,
        height,
        min_panel_w,
        min_panel_h,
    )
    tightened: list[list[int]] = []
    for leaf in leaves:
        candidate = _tighten_leaf(horizontal, vertical, leaf)
        if candidate[2] >= min_panel_w and candidate[3] >= min_panel_h:
            tightened.append(candidate)
    leaves = tightened

    # Global separator coordinates are used only to score boundary support.
    all_h = _separators(horizontal, [0, 0, width, height], "horizontal", 0.55, max(4, height // 20))
    all_v = _separators(vertical, [0, 0, width, height], "vertical", 0.55, max(4, width // 20))

    panels: list[dict[str, Any]] = []
    for x, y, w, h in leaves:
        if w * h < page_area * 0.01:
            continue
        support = _separator_support([x, y, w, h], all_h, all_v, width, height)
        area_ratio = (w * h) / page_area
        confidence = 0.45 + 0.45 * support + 0.10 * min(1.0, area_ratio / 0.30)
        confidence = round(max(0.20, min(0.98, confidence)), 4)
        polygon = [
            [float(x), float(y)],
            [float(x + w), float(y)],
            [float(x + w), float(y + h)],
            [float(x), float(y + h)],
        ]
        panels.append(
            {
                "polygon": polygon,
                "bbox": [int(x), int(y), int(w), int(h)],
                "bounding_box": [int(x), int(y), int(w), int(h)],
                "area": float(w * h),
                "confidence": confidence,
                "source": "detected",
            }
        )

    panels = _sort_panels_reading_order(panels)
    for index, panel in enumerate(panels):
        panel["panel_id"] = f"panel_{index:03d}"
        panel["ocr_region_ids"] = []

    warnings: list[str] = []
    if not panels:
        warnings.append(
            "No panel boundaries were confidently detected. Floating text can still be placed using original-region fallback."
        )
    elif len(panels) == 1 and len(leaves) > 1:
        warnings.append("Panel detection produced a single readable panel after discarding page margins.")
    return panels, warnings


def _sort_panels_reading_order(panels: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Approximate manga reading order: right-to-left, top-to-bottom.

    Panels are grouped into rough rows by vertical overlap/centers, then rows are
    ordered top-to-bottom and panels within a row right-to-left.
    """
    if not panels:
        return []
    items = []
    for panel in panels:
        x, y, w, h = panel["bbox"]
        items.append({"panel": panel, "x": x, "y": y, "w": w, "h": h, "cy": y + h / 2, "cx": x + w / 2})

    items.sort(key=lambda item: (item["y"], -item["x"]))
    rows: list[list[dict[str, Any]]] = []
    for item in items:
        placed = False
        for row in rows:
            row_top = min(r["y"] for r in row)
            row_bottom = max(r["y"] + r["h"] for r in row)
            row_h = max(1.0, row_bottom - row_top)
            overlap = min(item["y"] + item["h"], row_bottom) - max(item["y"], row_top)
            min_h = min(item["h"], row_h)
            if overlap >= min_h * 0.35 or abs(item["cy"] - (row_top + row_h / 2)) <= row_h * 0.35:
                row.append(item)
                placed = True
                break
        if not placed:
            rows.append([item])

    rows.sort(key=lambda row: min(r["y"] for r in row))
    ordered: list[dict[str, Any]] = []
    for row in rows:
        row.sort(key=lambda item: (-item["x"], item["y"]))
        ordered.extend(item["panel"] for item in row)
    return ordered


def match_regions_to_panels(
    regions: list[dict[str, Any]],
    panels: list[dict[str, Any]],
) -> tuple[list[dict[str, Any]], list[str]]:
    warnings: list[str] = []
    for panel in panels:
        panel["ocr_region_ids"] = []

    unmatched: list[str] = []
    for region in regions:
        polygon = region.get("polygon")
        if not polygon and region.get("bbox"):
            polygon = bbox_to_polygon(region["bbox"])
        if not polygon or len(polygon) < 3:
            region["panel_id"] = None
            unmatched.append(str(region.get("region_id", "?")))
            continue
        try:
            points = np.asarray(polygon, dtype=np.float64)
        except (TypeError, ValueError):
            points = np.empty((0, 2))
        if points.ndim != 2 or points.shape[1] != 2 or len(points) < 3 or not np.isfinite(points).all():
            region["panel_id"] = None
            unmatched.append(str(region.get("region_id", "?")))
            continue

        center = polygon_centroid(points)
        text_area = max(1.0, polygon_area(points))
        best: tuple[float, dict[str, Any]] | None = None
        for panel in panels:
            panel_polygon = panel.get("polygon") or []
            if len(panel_polygon) < 3:
                continue
            inter = polygon_intersection_area(points, panel_polygon)
            coverage = inter / text_area
            center_inside = point_in_polygon(center, panel_polygon)
            score = 0.65 * coverage + 0.35 * (1.0 if center_inside else 0.0)
            if (center_inside and coverage >= 0.1) or coverage >= 0.5:
                if best is None or score > best[0]:
                    best = (score, panel)
        if best is None:
            region["panel_id"] = None
            unmatched.append(str(region.get("region_id", "?")))
        else:
            panel = best[1]
            region["panel_id"] = panel["panel_id"]
            panel.setdefault("ocr_region_ids", []).append(str(region.get("region_id", "?")))

    if unmatched:
        warnings.append(
            f"{len(unmatched)} OCR region(s) could not be reliably associated with a panel: {', '.join(unmatched[:12])}"
        )
    return regions, warnings


def classify_region_layout(region: dict[str, Any]) -> tuple[str, str]:
    """Return (layout_type, semantic_type).

    Semantic type is intentionally conservative; uncertain cases return unknown.
    """
    bubble_type = str(region.get("bubble_type") or region.get("region_type") or "unknown")
    has_bubble = bool(region.get("bubble_id"))
    if has_bubble and bubble_type == "speech_bubble":
        return "speech_bubble", "unknown"
    if has_bubble and bubble_type == "narration_box":
        return "narration_box", "narration"
    if has_bubble and bubble_type == "sound_effect":
        return "sound_effect", "sound_effect"
    if bubble_type == "sound_effect":
        return "sound_effect", "sound_effect"
    if has_bubble:
        return bubble_type if bubble_type in {"speech_bubble", "narration_box", "sound_effect"} else "unknown", "unknown"
    # No bubble: floating text directly in panel/background.
    if region.get("panel_id"):
        return "floating_text", "unknown"
    return "unknown", "unknown"
