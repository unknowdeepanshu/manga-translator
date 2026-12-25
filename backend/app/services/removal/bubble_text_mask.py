"""Bubble-level completion of the text removal mask.

The per-OCR-box mask (``text_segmentation.letter_mask_and_expansion``) only looks
a few pixels beyond each OCR polygon.  Anything the OCR boxes clip or miss --
furigana, punctuation, a thin last stroke, a column that was not detected -- is
therefore never masked and survives inpainting.

For every detected balloon that owns at least one OCR region this pass looks at
the balloon *interior* and adds lettering-like ink that lies close to the OCR
text.  It never masks the whole balloon:

* only ink pixels (dark ink in white balloons, white ink in black balloons);
* only components that are almost entirely within reach of the OCR text, so
  artwork, tails and outlines are not picked up;
* never the balloon outline (the interior is eroded first and anything that
  touches the outline band is dropped).
"""

from __future__ import annotations

import math
from typing import Any

import cv2
import numpy as np

BALLOON_KINDS = ("speech_bubble", "narration_box")


def _polygon(region: dict[str, Any]) -> np.ndarray | None:
    polygon = region.get("polygon")
    if not polygon or len(polygon) < 3:
        bbox = region.get("bbox")
        if not bbox or len(bbox) != 4:
            return None
        x, y, w, h = bbox
        polygon = [[x, y], [x + w, y], [x + w, y + h], [x, y + h]]
    points = np.asarray(polygon, dtype=np.float64)
    if points.ndim != 2 or points.shape[1] != 2 or not np.isfinite(points).all():
        return None
    return points


def _odd(value: float, low: int, high: int) -> int:
    number = int(max(low, min(high, round(value))))
    return number if number % 2 else number + 1


def _members(
    bubble: dict[str, Any], regions: list[dict[str, Any]], balloon: np.ndarray
) -> list[dict[str, Any]]:
    bubble_id = bubble.get("bubble_id")
    members = [
        region for region in regions if bubble_id and region.get("bubble_id") == bubble_id
    ]
    if members:
        return members
    found = []
    for region in regions:
        points = _polygon(region)
        if points is None:
            continue
        cx, cy = points.mean(axis=0)
        if cv2.pointPolygonTest(balloon.astype(np.float32), (float(cx), float(cy)), False) >= 0:
            found.append(region)
    return found


def bubble_text_additions(
    image_bgr: np.ndarray,
    bubbles: list[dict[str, Any]],
    regions: list[dict[str, Any]],
    expand_px: int = 4,
) -> tuple[np.ndarray, list[dict[str, Any]]]:
    """Return ``(additions_mask, per_bubble_report)`` in full-image coordinates."""
    height, width = image_bgr.shape[:2]
    gray = cv2.cvtColor(image_bgr, cv2.COLOR_BGR2GRAY)
    additions = np.zeros((height, width), dtype=np.uint8)
    report: list[dict[str, Any]] = []

    for bubble in bubbles:
        kind = bubble.get("kind", bubble.get("bubble_type"))
        polygon = bubble.get("polygon")
        if kind not in BALLOON_KINDS or not polygon or len(polygon) < 3:
            continue
        balloon = np.asarray(polygon, dtype=np.float64)
        if balloon.ndim != 2 or balloon.shape[1] != 2 or not np.isfinite(balloon).all():
            continue
        entry: dict[str, Any] = {"bubble_id": bubble.get("bubble_id")}
        members = _members(bubble, regions, balloon)
        entry["ocr_regions"] = len(members)
        if not members:
            entry["status"] = "skipped_no_ocr_regions"
            report.append(entry)
            continue

        pts = np.rint(balloon).astype(np.int32)
        pts[:, 0] = np.clip(pts[:, 0], 0, width - 1)
        pts[:, 1] = np.clip(pts[:, 1], 0, height - 1)
        x, y, w, h = cv2.boundingRect(pts)
        pad = 3
        x0, y0 = max(0, x - pad), max(0, y - pad)
        x1, y1 = min(width, x + w + pad), min(height, y + h + pad)
        roi = gray[y0:y1, x0:x1]
        shape = roi.shape

        interior = np.zeros(shape, dtype=np.uint8)
        cv2.fillPoly(interior, [pts - [x0, y0]], 255)
        area = float(cv2.countNonZero(interior))
        if area < 100:
            entry["status"] = "skipped_tiny"
            report.append(entry)
            continue
        margin = int(np.clip(round(0.04 * math.sqrt(area)), 3, 7))
        inner = cv2.erode(
            interior, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * margin + 1,) * 2)
        )
        edge_band = cv2.bitwise_and(
            inner, cv2.bitwise_not(cv2.erode(inner, np.ones((5, 5), np.uint8)))
        )

        member_mask = np.zeros(shape, dtype=np.uint8)
        glyphs = []
        for region in members:
            points = _polygon(region)
            if points is None:
                continue
            cv2.fillPoly(
                member_mask,
                [np.rint(points - [x0, y0]).astype(np.int32)],
                255,
            )
            rx, ry, rw, rh = cv2.boundingRect(np.rint(points).astype(np.int32))
            glyphs.append(max(1, min(rw, rh)))
        if not glyphs or not cv2.countNonZero(member_mask):
            entry["status"] = "skipped_invalid_regions"
            report.append(entry)
            continue
        glyph = float(np.median(glyphs))
        reach_px = int(max(6, round(1.5 * glyph)))
        reach = cv2.dilate(
            member_mask,
            cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * reach_px + 1,) * 2),
        )
        reach = cv2.bitwise_and(reach, inner)

        values = roi[inner > 0]
        if values.size < 50:
            entry["status"] = "skipped_tiny"
            report.append(entry)
            continue
        polarity = bubble.get("polarity") or ("dark" if np.median(values) < 110 else "light")
        if polarity == "dark":
            paper = float(np.percentile(values, 15))
            ink = (roi.astype(np.int16) - paper) > 45
        else:
            paper = float(np.percentile(values, 85))
            ink = (paper - roi.astype(np.int16)) > max(40.0, 0.2 * paper)
        ink = np.where(ink & (inner > 0), 255, 0).astype(np.uint8)
        # Join hairline gaps inside a glyph, but do not bridge characters.
        ink = cv2.morphologyEx(ink, cv2.MORPH_CLOSE, np.ones((2, 2), np.uint8))

        count, labels, stats, _ = cv2.connectedComponentsWithStats(ink, connectivity=8)
        keep = np.zeros(shape, dtype=np.uint8)
        rejected = {"touches_outline": 0, "out_of_reach": 0}
        accepted = 0
        edge_labels = set(np.unique(labels[edge_band > 0]).tolist()) - {0}
        outline_rejects = {label for label in edge_labels}
        decided: set[int] = set()
        grow_kernel = cv2.getStructuringElement(
            cv2.MORPH_ELLIPSE, (2 * reach_px + 1,) * 2
        )
        # A clipped OCR box usually means "the column continues": let the reach
        # follow accepted lettering for a few steps so the rest of the column is
        # found, while artwork (big, or mostly outside reach) is still refused.
        for _step in range(4):
            reach_bool = reach > 0
            progressed = False
            for label in range(1, count):
                if label in decided or label in outline_rejects:
                    continue
                cx, cy, cw, ch, comp_area = stats[label].tolist()
                if comp_area < 2:
                    decided.add(label)
                    continue
                sub = labels[cy : cy + ch, cx : cx + cw] == label
                inside = float(
                    np.count_nonzero(sub & reach_bool[cy : cy + ch, cx : cx + cw])
                )
                if inside / comp_area < 0.85:
                    continue
                keep[cy : cy + ch, cx : cx + cw][sub] = 255
                decided.add(label)
                accepted += 1
                progressed = True
            if not progressed:
                break
            reach = cv2.bitwise_and(
                cv2.bitwise_or(reach, cv2.dilate(keep, grow_kernel)), inner
            )
        rejected["touches_outline"] = len(outline_rejects)
        rejected["out_of_reach"] = sum(
            1
            for label in range(1, count)
            if label not in decided and label not in outline_rejects and stats[label][4] >= 2
        )
        if not cv2.countNonZero(keep):
            entry.update(status="no_extra_ink", components_kept=0, rejected=rejected)
            report.append(entry)
            continue

        # Adaptive dilation from the measured stroke width (not one fixed value).
        distances = cv2.distanceTransform(keep, cv2.DIST_L2, 5)
        stroke = 2.0 * float(np.median(distances[keep > 0]))
        expansion = int(min(max(1, expand_px), max(1, math.ceil(stroke * 0.6))))
        grown = cv2.dilate(
            keep, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * expansion + 1,) * 2)
        )
        # Bridge small gaps between neighbouring characters of the same column.
        k = _odd(0.3 * glyph, 3, 9)
        closed = cv2.morphologyEx(
            grown, cv2.MORPH_CLOSE, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (k, k))
        )
        closed = cv2.bitwise_and(closed, reach)
        # Fill holes inside characters (enclosed counters of kana/kanji).
        contours, _ = cv2.findContours(closed, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
        filled = np.zeros_like(closed)
        cv2.drawContours(filled, contours, -1, 255, thickness=cv2.FILLED)
        hole_limit = max(6.0, 0.35 * glyph * glyph)
        holes = cv2.bitwise_and(filled, cv2.bitwise_not(closed))
        h_count, h_labels, h_stats, _ = cv2.connectedComponentsWithStats(holes, connectivity=4)
        for label in range(1, h_count):
            if h_stats[label, cv2.CC_STAT_AREA] <= hole_limit:
                closed[h_labels == label] = 255
        # Never the balloon outline, never outside the balloon.
        closed = cv2.bitwise_and(closed, inner)

        additions[y0:y1, x0:x1] = cv2.bitwise_or(additions[y0:y1, x0:x1], closed)
        entry.update(
            status="completed",
            polarity=polarity,
            glyph_px=round(glyph, 1),
            components_kept=accepted,
            rejected=rejected,
            expansion_px=expansion,
            mask_pixels=int(cv2.countNonZero(closed)),
        )
        report.append(entry)
    return additions, report


def solid_artwork_mask(
    image_bgr: np.ndarray,
    bubbles: list[dict[str, Any]],
    regions: list[dict[str, Any]],
) -> np.ndarray:
    """Artwork that pokes into a balloon (a character, fur, a hand).

    Lettering strokes are thin; drawn figures contain solid parts much thicker
    than any stroke.  Opening the ink with a kernel about half a character wide
    removes every stroke and keeps only those solid parts.  Ink attached to a
    solid part and close to it (spikes, fur, outlines) is artwork too.  The
    returned mask is subtracted from the removal mask.
    """
    height, width = image_bgr.shape[:2]
    gray = cv2.cvtColor(image_bgr, cv2.COLOR_BGR2GRAY)
    artwork = np.zeros((height, width), dtype=np.uint8)
    for bubble in bubbles:
        kind = bubble.get("kind", bubble.get("bubble_type"))
        polygon = bubble.get("polygon")
        if kind not in BALLOON_KINDS or not polygon or len(polygon) < 3:
            continue
        if (bubble.get("polarity") or "light") == "dark":
            continue  # white lettering on black: ink polarity is reversed
        balloon = np.asarray(polygon, dtype=np.float64)
        if not np.isfinite(balloon).all():
            continue
        members = _members(bubble, regions, balloon)
        if not members:
            continue
        pts = np.rint(balloon).astype(np.int32)
        pts[:, 0] = np.clip(pts[:, 0], 0, width - 1)
        pts[:, 1] = np.clip(pts[:, 1], 0, height - 1)
        x, y, w, h = cv2.boundingRect(pts)
        pad = 12
        x0, y0 = max(0, x - pad), max(0, y - pad)
        x1, y1 = min(width, x + w + pad), min(height, y + h + pad)
        roi = gray[y0:y1, x0:x1]
        shape = roi.shape
        interior = np.zeros(shape, dtype=np.uint8)
        cv2.fillPoly(interior, [pts - [x0, y0]], 255)
        # Look a little beyond the outline so artwork crossing it is seen whole.
        interior = cv2.dilate(interior, np.ones((7, 7), np.uint8))
        glyphs = []
        for region in members:
            points = _polygon(region)
            if points is not None:
                rx, ry, rw, rh = cv2.boundingRect(np.rint(points).astype(np.int32))
                glyphs.append(max(1, min(rw, rh)))
        if not glyphs:
            continue
        glyph = float(np.median(glyphs))
        values = roi[interior > 0]
        paper = float(np.percentile(values, 85))
        ink = np.where(
            ((paper - roi.astype(np.int16)) > max(40.0, 0.2 * paper)) & (interior > 0),
            255,
            0,
        ).astype(np.uint8)
        k = _odd(0.5 * glyph, 5, 41)
        solid = cv2.morphologyEx(
            ink, cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (k, k))
        )
        count, labels, stats, _ = cv2.connectedComponentsWithStats(solid, connectivity=8)
        core = np.zeros(shape, dtype=np.uint8)
        for label in range(1, count):
            if stats[label, cv2.CC_STAT_AREA] >= 1.5 * glyph * glyph:
                core[labels == label] = 255
        if not cv2.countNonZero(core):
            continue
        # Ink attached to the solid part and close to it belongs to the figure.
        reach = int(max(3, round(0.35 * glyph)))
        near = cv2.dilate(
            core, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * reach + 1,) * 2)
        )
        c2, l2, _s2, _ = cv2.connectedComponentsWithStats(ink, connectivity=8)
        touching = set(np.unique(l2[core > 0]).tolist()) - {0}
        attached = np.zeros(shape, dtype=np.uint8)
        for label in touching:
            attached[l2 == label] = 255
        figure = cv2.bitwise_or(core, cv2.bitwise_and(attached, near))
        figure = cv2.dilate(figure, np.ones((3, 3), np.uint8))
        artwork[y0:y1, x0:x1] = cv2.bitwise_or(artwork[y0:y1, x0:x1], figure)
    return artwork
