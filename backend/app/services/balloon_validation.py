"""Plausibility checks and text-seeded extraction for speech balloons.

The first-pass detector finds bright connected regions and accepts any region
that contains OCR text.  On real pages that is not enough: a gap in a balloon
outline lets the "white" leak into the gutter, a panel background or a face, and
the resulting blob (sometimes the whole page) is reported as a speech bubble.

This module adds two things:

* ``validate_balloon`` rejects shapes that cannot be a balloon (too big for the
  text inside, not convex enough, full of artwork, no outline, text half
  outside).
* ``seeded_balloon`` grows a balloon from a cluster of text lines and uses a
  morphological opening to cut thin leaks, so a balloon whose outline has a gap
  is still recovered as its own small shape.
"""

from __future__ import annotations

from typing import Any, Callable

import cv2
import numpy as np

# Thresholds were tuned on screentoned, screentone-free, furigana-heavy and
# SFX-heavy pages (see tests/test_balloon_validation.py and tests/test_manga_samples.py).
LIMITS = {
    # balloon area / area covered by its own text lines
    "min_text_fill": 0.03,
    "min_text_fill_normal": 0.15,
    "min_text_fill_caption": 0.45,
    "min_text_fill_ragged": 0.27,
    "max_text_fill": 0.90,
    # area / convex hull area (spiky shout balloons are allowed lower
    # solidity if they have a clean outline and are well filled)
    "min_solidity": 0.74,
    "min_solidity_spiky": 0.62,
    # dark pixels inside the balloon that are *not* text
    "max_residual_ink": 0.055,
    # share of the balloon edge that is covered by a drawn outline
    "min_boundary": 0.40,
    "min_brightness": 0.78,
    # share of the matched text clusters that must sit inside the balloon
    "min_cluster_inside": 0.75,
    # balloon centroid vs. centre of its own text, relative to sqrt(area)
    "max_center_offset": 0.42,
    # median paper level of the interior (0..1); toned balloons are rare,
    # grey sky/wall/skin regions are common
    "min_paper_level": 0.90,
    # a balloon whose bbox covers this much of the page is never a balloon
    # unless the text inside is also big (close-up panels)
    "max_page_fraction": 0.45,
}

_BORDERLESS_SOURCES = {"ocr_guided_borderless"}
_DARK_SOURCES = {"ocr_guided_dark"}


def _odd(value: float, minimum: int, maximum: int) -> int:
    number = max(minimum, min(maximum, int(round(value))))
    return number if number % 2 else number + 1


# --------------------------------------------------------------------------
# Text clustering
# --------------------------------------------------------------------------
def _glyph_size(region: dict[str, Any]) -> float:
    _x, _y, width, height = region["bbox"]
    return float(max(1, min(width, height)))


def _wall_between(
    first: list[int], second: list[int], dark: np.ndarray, cover: float = 0.85
) -> bool:
    """True when a continuous drawn line separates two text boxes.

    Neighbouring balloons share a gutter that is crossed by an outline; columns
    inside one balloon do not.  Only axis-aligned gaps are tested.
    """
    ax, ay, aw, ah = first
    bx, by, bw, bh = second
    height, width = dark.shape
    x_lo, x_hi = max(ax, bx), min(ax + aw, bx + bw)
    y_lo, y_hi = max(ay, by), min(ay + ah, by + bh)
    if y_hi - y_lo >= 4 and x_hi <= x_lo:  # side by side
        gx0, gx1 = min(ax + aw, bx + bw), max(ax, bx)
        if gx1 - gx0 < 2:
            return False
        strip = dark[max(0, y_lo) : min(height, y_hi), max(0, gx0) : min(width, gx1)]
        return bool(strip.size and (strip > 0).mean(axis=0).max() >= cover)
    if x_hi - x_lo >= 4 and y_hi <= y_lo:  # stacked
        gy0, gy1 = min(ay + ah, by + bh), max(ay, by)
        if gy1 - gy0 < 2:
            return False
        strip = dark[max(0, gy0) : min(height, gy1), max(0, x_lo) : min(width, x_hi)]
        return bool(strip.size and (strip > 0).mean(axis=1).max() >= cover)
    return False


def cluster_texts(
    text_regions: list[dict[str, Any]],
    dark: np.ndarray | None = None,
    gap_factor: float = 1.15,
) -> list[dict[str, Any]]:
    """Group neighbouring text lines/columns that plausibly share a balloon.

    Two lines are linked when they are close compared with their glyph size
    and have comparable glyph size.  Giant SFX lettering therefore never joins
    a cluster of ordinary dialogue.
    """
    items = [
        region
        for region in text_regions
        if not region.get("is_page_number") and not region.get("explicit_non_speech")
    ]
    parent = list(range(len(items)))

    def find(index: int) -> int:
        while parent[index] != index:
            parent[index] = parent[parent[index]]
            index = parent[index]
        return index

    for i in range(len(items)):
        ax, ay, aw, ah = items[i]["bbox"]
        ga = _glyph_size(items[i])
        for j in range(i + 1, len(items)):
            bx, by, bw, bh = items[j]["bbox"]
            gb = _glyph_size(items[j])
            ratio = max(ga, gb) / max(1.0, min(ga, gb))
            if ratio > 2.2:
                continue
            gap = gap_factor * max(ga, gb) + 2.0
            dx = max(0, max(ax, bx) - min(ax + aw, bx + bw))
            dy = max(0, max(ay, by) - min(ay + ah, by + bh))
            if dx <= gap and dy <= gap:
                if dark is not None and _wall_between(
                    items[i]["bbox"], items[j]["bbox"], dark
                ):
                    continue
                parent[find(i)] = find(j)

    groups: dict[int, list[dict[str, Any]]] = {}
    for index, region in enumerate(items):
        groups.setdefault(find(index), []).append(region)

    clusters: list[dict[str, Any]] = []
    for members in groups.values():
        x0 = min(m["bbox"][0] for m in members)
        y0 = min(m["bbox"][1] for m in members)
        x1 = max(m["bbox"][0] + m["bbox"][2] for m in members)
        y1 = max(m["bbox"][1] + m["bbox"][3] for m in members)
        clusters.append(
            {
                "members": members,
                "ids": [m["region_id"] for m in members],
                "bbox": [int(x0), int(y0), int(x1 - x0), int(y1 - y0)],
                "text_area": float(sum(m["area"] for m in members)),
                "glyph": float(np.median([_glyph_size(m) for m in members])),
            }
        )
    clusters.sort(key=lambda c: (c["bbox"][1], c["bbox"][0]))
    for index, cluster in enumerate(clusters):
        cluster["index"] = index
    return clusters


# --------------------------------------------------------------------------
# Metrics
# --------------------------------------------------------------------------
def _fill_regions(
    shape: tuple[int, int],
    regions: list[dict[str, Any]],
    x0: int,
    y0: int,
    grow: int = 0,
) -> np.ndarray:
    mask = np.zeros(shape, dtype=np.uint8)
    for region in regions:
        pts = np.rint(np.asarray(region["polygon"], dtype=np.float64) - [x0, y0])
        cv2.fillPoly(mask, [pts.astype(np.int32)], 255)
    if grow > 0:
        mask = cv2.dilate(mask, np.ones((2 * grow + 1, 2 * grow + 1), np.uint8))
    return mask


def balloon_metrics(
    polygon: list[list[float]],
    dark: np.ndarray,
    gray: np.ndarray,
    text_regions: list[dict[str, Any]],
    clusters: list[dict[str, Any]],
) -> dict[str, Any]:
    """Shape/content statistics used by ``check_metrics``."""
    height, width = gray.shape
    pts = np.asarray(polygon, dtype=np.float64)
    x0 = max(0, int(np.floor(pts[:, 0].min())))
    y0 = max(0, int(np.floor(pts[:, 1].min())))
    x1 = min(width, int(np.ceil(pts[:, 0].max())) + 1)
    y1 = min(height, int(np.ceil(pts[:, 1].max())) + 1)
    if x1 - x0 < 3 or y1 - y0 < 3:
        return {"area": 0.0}
    shape = (y1 - y0, x1 - x0)
    mask = np.zeros(shape, dtype=np.uint8)
    cv2.fillPoly(mask, [np.rint(pts - [x0, y0]).astype(np.int32)], 255)
    area = float(cv2.countNonZero(mask))
    if area <= 0:
        return {"area": 0.0}

    contours, _ = cv2.findContours(mask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    hull_area = max(
        1.0,
        max(float(cv2.contourArea(cv2.convexHull(c))) for c in contours),
    )
    solidity = area / hull_area

    # Text that really sits inside this balloon.
    inside_regions = []
    for region in text_regions:
        if region.get("is_page_number") or region.get("explicit_non_speech"):
            continue
        cx, cy = region["center"]
        if x0 <= cx < x1 and y0 <= cy < y1 and mask[int(cy) - y0, int(cx) - x0] > 0:
            inside_regions.append(region)
    text_mask = _fill_regions(shape, inside_regions, x0, y0, grow=2)
    text_pixels = float(cv2.countNonZero(cv2.bitwise_and(text_mask, mask)))
    text_fill = text_pixels / area

    # Ink that is not lettering: artwork, hatching, a second balloon outline.
    non_text = cv2.bitwise_and(mask, cv2.bitwise_not(text_mask))
    eroded = cv2.erode(non_text, np.ones((5, 5), np.uint8))  # ignore own outline
    dark_roi = dark[y0:y1, x0:x1]
    residual_ink = float(cv2.countNonZero(cv2.bitwise_and(dark_roi, eroded))) / area

    # A balloon may not cut through a line of text.  Lines that are mostly
    # inside are fine, lines that are fully outside belong to another balloon,
    # but lines split by the shape edge mean the shape is wrong.
    inside_ids = {region["region_id"] for region in inside_regions}
    straddle_area = 0.0
    related_area = 0.0
    for region in text_regions:
        if region.get("is_page_number") or region.get("explicit_non_speech"):
            continue
        rx, ry, rw, rh = region["bbox"]
        ix0, iy0 = max(x0, rx), max(y0, ry)
        ix1, iy1 = min(x1, rx + rw), min(y1, ry + rh)
        if ix1 <= ix0 or iy1 <= iy0:
            continue
        box = np.zeros(shape, dtype=np.uint8)
        box[iy0 - y0 : iy1 - y0, ix0 - x0 : ix1 - x0] = 255
        share = cv2.countNonZero(cv2.bitwise_and(box, mask)) / max(1.0, float(rw * rh))
        if share < 0.15 and region["region_id"] not in inside_ids:
            continue
        related_area += region["area"]
        if 0.15 <= share < 0.75:
            straddle_area += region["area"]
    cluster_inside = 1.0 - straddle_area / max(1.0, related_area)
    other_cluster_hits = len(inside_regions)

    gray_roi = gray[y0:y1, x0:x1]
    brightness = float(cv2.mean(gray_roi, mask=mask)[0]) / 255.0

    # How "clean paper" is the interior outside the lettering?  Faces, hair,
    # shading and screentone are never clean; a balloon is.
    clean_interior = cv2.erode(
        cv2.bitwise_and(mask, cv2.bitwise_not(cv2.dilate(text_mask, np.ones((5, 5), np.uint8)))),
        np.ones((5, 5), np.uint8),
    )
    values = gray_roi[clean_interior > 0]
    if values.size >= 20:
        reference = float(np.median(values))
        nonwhite = float(np.mean(values < reference - 38.0))
        reference_level = reference / 255.0
    else:
        nonwhite, reference_level = 0.0, brightness

    # Text should sit roughly in the middle of its balloon.
    moments = cv2.moments(mask, binaryImage=True)
    if inside_regions and moments["m00"] > 0:
        cx_b = moments["m10"] / moments["m00"] + x0
        cy_b = moments["m01"] / moments["m00"] + y0
        tx0 = min(r["bbox"][0] for r in inside_regions)
        ty0 = min(r["bbox"][1] for r in inside_regions)
        tx1 = max(r["bbox"][0] + r["bbox"][2] for r in inside_regions)
        ty1 = max(r["bbox"][1] + r["bbox"][3] for r in inside_regions)
        offset = float(
            np.hypot(cx_b - (tx0 + tx1) / 2.0, cy_b - (ty0 + ty1) / 2.0)
            / max(1.0, np.sqrt(area))
        )
    else:
        offset = 0.0
    bx, by, bw, bh = cv2.boundingRect(max(contours, key=cv2.contourArea))
    rectangularity = area / max(1.0, float(bw * bh))
    return {
        "area": area,
        "rectangularity": round(rectangularity, 4),
        "solidity": round(solidity, 4),
        "text_fill": round(text_fill, 4),
        "residual_ink": round(residual_ink, 4),
        "cluster_inside": round(cluster_inside, 4),
        "clusters_inside": other_cluster_hits,
        "brightness": round(brightness, 4),
        "nonwhite": round(nonwhite, 4),
        "paper_level": round(reference_level, 4),
        "center_offset": round(offset, 4),
        "text_lines": len(inside_regions),
    }


def check_metrics(
    metrics: dict[str, Any],
    *,
    boundary_coverage: float,
    page_area: float,
    polarity: str = "light",
    require_outline: bool = True,
) -> str | None:
    """Return a rejection reason, or ``None`` when the shape is plausible."""
    if metrics.get("area", 0.0) <= 0:
        return "implausible_empty"
    if metrics["text_lines"] == 0:
        return "implausible_no_text_inside"
    if metrics["area"] > page_area * LIMITS["max_page_fraction"]:
        return "implausible_page_sized"
    if metrics["cluster_inside"] < LIMITS["min_cluster_inside"]:
        return "implausible_text_half_outside"
    fill = metrics["text_fill"]
    # Small text in a big balloon ("え?" in a roomy oval) is legitimate only
    # when the shape is clearly a balloon: outlined, evenly white and centred
    # on its text.  Round or spiky, such a shape is not artwork or a leak.
    clean = (
        boundary_coverage >= 0.85
        and metrics["center_offset"] <= 0.12
        and metrics["nonwhite"] <= 0.03
        and metrics["residual_ink"] <= 0.01
    )
    if polarity == "dark":
        floor = LIMITS["min_text_fill_normal"]
    elif clean and metrics["solidity"] >= LIMITS["min_solidity_spiky"]:
        floor = LIMITS["min_text_fill"]
    elif metrics["solidity"] < 0.88:
        floor = LIMITS["min_text_fill_ragged"]
    else:
        floor = LIMITS["min_text_fill_normal"]
    if fill < floor:
        return "implausible_much_bigger_than_text"
    if fill > LIMITS["max_text_fill"]:
        return "implausible_no_margin_around_text"
    if polarity == "light" and metrics["residual_ink"] > LIMITS["max_residual_ink"]:
        return "implausible_contains_artwork"
    solidity = metrics["solidity"]
    if solidity < LIMITS["min_solidity"]:
        # Spiky shout/impact balloons are legitimately jagged, but they are
        # still outlined, evenly white and centred on their lettering.
        spiky_ok = (
            solidity >= LIMITS["min_solidity_spiky"]
            and boundary_coverage >= 0.85
            and fill >= 0.20
            and metrics["residual_ink"] <= 0.01
            and metrics["center_offset"] <= 0.15
            and metrics["nonwhite"] <= 0.03
        )
        if not spiky_ok:
            return "implausible_ragged_shape"
    if polarity == "light":
        if metrics["center_offset"] > LIMITS["max_center_offset"]:
            return "implausible_text_off_center"
        # A grey interior is fine when it is *uniform* (a toned/scanned balloon);
        # grey sky, wall, skin and screentone are textured.
        if metrics["paper_level"] < LIMITS["min_paper_level"] and (
            metrics["nonwhite"] > 0.06 or metrics["paper_level"] < 0.60
        ):
            return "implausible_grey_interior"
        if metrics["brightness"] < LIMITS["min_brightness"]:
            return "implausible_dark_interior"
        if require_outline and boundary_coverage < LIMITS["min_boundary"]:
            return "implausible_no_outline"
    return None


def validate_balloon(
    candidate: dict[str, Any],
    dark: np.ndarray,
    gray: np.ndarray,
    text_regions: list[dict[str, Any]],
    clusters: list[dict[str, Any]],
    page_area: float,
    panels: list[list[int]] | None = None,
) -> tuple[bool, str | None]:
    """Validate one detector candidate and attach its metrics."""
    metrics = balloon_metrics(candidate["polygon"], dark, gray, text_regions, clusters)
    # A shape that coincides with a whole comic panel is the panel frame, not
    # a balloon, unless it is a snug caption box around its text.
    if panels and (candidate.get("polarity") or "light") == "light":
        cx, cy, cw, ch = candidate["bbox"]
        for px, py, pw, ph in panels:
            ix = max(0, min(cx + cw, px + pw) - max(cx, px))
            iy = max(0, min(cy + ch, py + ph) - max(cy, py))
            union = cw * ch + pw * ph - ix * iy
            if union > 0 and ix * iy / union >= 0.75 and metrics.get(
                "text_fill", 0.0
            ) < LIMITS["min_text_fill_caption"]:
                candidate["metrics"] = metrics
                return False, "implausible_is_panel"
    source = str(candidate.get("source") or "")
    polarity = candidate.get("polarity") or "light"
    boundary = float((candidate.get("evidence") or {}).get("boundary_coverage") or 0.0)
    if polarity == "dark":
        boundary = 1.0
    reason = check_metrics(
        metrics,
        boundary_coverage=boundary,
        page_area=page_area,
        polarity=polarity,
        require_outline=source not in _BORDERLESS_SOURCES,
    )
    if reason is None and polarity == "dark":
        # Dark balloons hold white lettering, so "residual ink" is not meaningful.
        pass
    candidate["metrics"] = metrics
    return reason is None, reason


def balloon_quality(candidate: dict[str, Any]) -> float:
    """Higher is cleaner: compact, convex, snug around its text.

    A leak (white spilling into a gutter, face or sky) lowers solidity and the
    share of the shape that is lettering, so the leak-free alternative wins.
    """
    metrics = candidate.get("metrics") or {}
    return (
        float(metrics.get("solidity", 0.0))
        + 0.5 * min(0.6, float(metrics.get("text_fill", 0.0)))
        - 0.6 * float(metrics.get("center_offset", 0.0))
        - 0.5 * float(metrics.get("residual_ink", 0.0))
    )


# --------------------------------------------------------------------------
# Text-seeded extraction
# --------------------------------------------------------------------------
def seeded_balloon(
    gray: np.ndarray,
    dark: np.ndarray,
    cluster: dict[str, Any],
    text_regions: list[dict[str, Any]],
    clusters: list[dict[str, Any]],
    page_area: float,
    build_candidate: Callable[..., dict[str, Any] | None],
    panels: list[list[int]] | None = None,
) -> tuple[dict[str, Any] | None, str]:
    """Grow a balloon around one text cluster, cutting thin leaks by opening.

    ``build_candidate(mask, x, y, w, h, area)`` must return a standard detector
    candidate for a binary ``mask`` (cropped to its bounding box).
    """
    height, width = gray.shape
    bx, by, bw, bh = cluster["bbox"]
    extent = float(max(bw, bh))
    glyph = float(cluster["glyph"])
    margin = int(
        np.clip(1.1 * extent + 3.0 * glyph, 28, 0.5 * min(height, width))
    )
    wx0, wy0 = max(0, bx - margin), max(0, by - margin)
    wx1, wy1 = min(width, bx + bw + margin), min(height, by + bh + margin)
    win_w, win_h = wx1 - wx0, wy1 - wy0
    if win_w < 12 or win_h < 12:
        return None, "seeded_window_too_small"

    gray_win = gray[wy0:wy1, wx0:wx1]
    dark_win = dark[wy0:wy1, wx0:wx1]
    light = ((dark_win == 0) & (gray_win >= 150)).astype(np.uint8) * 255
    text_mask = _fill_regions((win_h, win_w), cluster["members"], wx0, wy0, grow=2)
    light = cv2.bitwise_or(light, text_mask)
    light = cv2.morphologyEx(light, cv2.MORPH_CLOSE, np.ones((3, 3), np.uint8))
    text_total = float(cv2.countNonZero(text_mask))
    if text_total <= 0:
        return None, "seeded_no_text"

    edge_left, edge_top = wx0 > 0, wy0 > 0
    edge_right, edge_bottom = wx1 < width, wy1 < height

    sizes = sorted({_odd(glyph * f, 3, 61) for f in (0.0, 0.2, 0.35, 0.55, 0.85, 1.2, 1.7, 2.4)})
    best: dict[str, Any] | None = None
    last_reason = "seeded_no_enclosure"
    for k in sizes:
        if k <= 3:
            opened = light
        else:
            kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (k, k))
            opened = cv2.morphologyEx(light, cv2.MORPH_OPEN, kernel)
        count, labels, stats, _ = cv2.connectedComponentsWithStats(
            opened, connectivity=4
        )
        if count <= 1:
            last_reason = "seeded_opening_removed_everything"
            continue
        overlap = np.bincount(labels[text_mask > 0].ravel(), minlength=count)
        overlap[0] = 0
        label = int(overlap.argmax())
        if overlap[label] < 0.6 * text_total:
            last_reason = "seeded_text_not_enclosed"
            continue
        lx, ly, lw, lh, _a = stats[label].tolist()
        leaks = (
            (edge_left and lx <= 0)
            or (edge_top and ly <= 0)
            or (edge_right and lx + lw >= win_w)
            or (edge_bottom and ly + lh >= win_h)
        )
        if leaks:
            last_reason = "seeded_leaks_past_window"
            continue
        component = (labels == label).astype(np.uint8) * 255
        if k > 3:
            # Geodesic restore: give back rounded corners removed by opening.
            grown = cv2.dilate(
                component,
                cv2.getStructuringElement(
                    cv2.MORPH_ELLIPSE, (k // 2 * 2 + 1, k // 2 * 2 + 1)
                ),
            )
            component = cv2.bitwise_and(grown, light)
            # Re-select the connected part that holds the text.
            c2, l2, s2, _ = cv2.connectedComponentsWithStats(component, connectivity=4)
            ov2 = np.bincount(l2[text_mask > 0].ravel(), minlength=c2)
            ov2[0] = 0
            component = (l2 == int(ov2.argmax())).astype(np.uint8) * 255
        contours, _ = cv2.findContours(
            component, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE
        )
        if not contours:
            continue
        filled = np.zeros_like(component)
        cv2.drawContours(filled, contours, -1, 255, thickness=cv2.FILLED)
        x, y, w, h = cv2.boundingRect(filled)
        crop = filled[y : y + h, x : x + w]
        area = int(cv2.countNonZero(crop))
        if area <= 0:
            continue
        candidate = build_candidate(crop, wx0 + x, wy0 + y, w, h, area)
        if candidate is None:
            last_reason = "seeded_candidate_rejected"
            continue
        candidate["source"] = "seeded"
        candidate["seed_kernel"] = int(k)
        ok, reason = validate_balloon(
            candidate, dark, gray, text_regions, clusters, page_area, panels
        )
        if ok:
            if best is None or balloon_quality(candidate) > balloon_quality(best):
                best = candidate
            continue
        last_reason = reason or last_reason
    if best is None:
        return None, last_reason
    return best, "ok"
