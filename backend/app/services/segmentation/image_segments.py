"""Vertical segmentation for very tall manga / manhwa images.

PaddleOCR's detector resizes any input whose longest side exceeds 4000 px
(``max_side_limit`` in PaddleX).  A 900x16000 webtoon would therefore reach the
recogniser as a 225x4000 thumbnail and small lettering would disappear.

This module provides the geometry-only pieces used by the existing pipeline:

* plan full-width vertical segments that respect the model limit and overlap;
* offset segment-local coordinates back into the original page;
* merge and de-duplicate OCR regions, text and detected bubbles that were seen
  by two neighbouring segments;
* join processed segment images back into one original-sized canvas.

It intentionally does not run OCR or translation itself.  The existing OCR,
bubble, translation, removal and rendering services remain the only pipeline.
"""

from __future__ import annotations

import math
import heapq
from dataclasses import dataclass, replace
from typing import Any, Iterable, Sequence

import cv2
import numpy as np

from app import config
from app.utils.geometry import polygon_area, polygon_to_bbox


@dataclass(frozen=True)
class ImageSegment:
    """A full-width crop of the original image in original coordinates."""

    index: int
    x: int
    y: int
    width: int
    height: int
    overlap_top: int = 0
    overlap_bottom: int = 0

    @property
    def bottom(self) -> int:
        return self.y + self.height

    @property
    def right(self) -> int:
        return self.x + self.width

    def as_dict(self) -> dict[str, int]:
        return {
            "index": self.index,
            "x": self.x,
            "y": self.y,
            "width": self.width,
            "height": self.height,
            "overlap_top": self.overlap_top,
            "overlap_bottom": self.overlap_bottom,
        }


def _int_setting(value: Any, fallback: int) -> int:
    try:
        return int(value)
    except (TypeError, ValueError):
        return fallback


def find_horizontal_gaps(
    image_bgr: np.ndarray,
    *,
    min_height: int | None = None,
) -> list[tuple[int, int]]:
    """Return conservative horizontal runs that are safe cut candidates.

    This is deliberately stricter than panel detection: the run must be nearly
    uniform across the page and have very little edge density. It is only a
    hint for a cut planner; callers must retain the overlap fallback when no
    candidate is found.
    """
    if not isinstance(image_bgr, np.ndarray) or image_bgr.ndim not in (2, 3):
        raise ValueError("Expected a grayscale or BGR image.")
    height, width = image_bgr.shape[:2]
    if height <= 0 or width <= 0:
        return []
    minimum = max(4, _int_setting(
        config.IMAGE_SEGMENT_GAP_MIN_HEIGHT if min_height is None else min_height,
        16,
    ))
    analysis_width = min(width, 1024)
    scale = analysis_width / float(width)
    analysis_height = max(1, int(round(height * scale)))
    gray = cv2.cvtColor(image_bgr, cv2.COLOR_BGR2GRAY) if image_bgr.ndim == 3 else image_bgr
    small = cv2.resize(gray, (analysis_width, analysis_height), interpolation=cv2.INTER_AREA)
    row_std = small.astype(np.float32).std(axis=1)
    edge_fraction = (cv2.Canny(small, 50, 150) > 0).mean(axis=1)
    row_mean = small.astype(np.float32).mean(axis=1)
    safe = (row_std <= 12.0) & (edge_fraction <= 0.025)
    min_rows = max(1, int(round(minimum * scale)))
    runs: list[tuple[int, int]] = []
    start: int | None = None
    for index, value in enumerate(safe):
        if value and start is None:
            start = index
        elif not value and start is not None:
            if index - start >= min_rows:
                runs.append((start, index))
            start = None
    if start is not None and len(safe) - start >= min_rows:
        runs.append((start, len(safe)))
    candidates: list[tuple[int, int]] = []
    for begin, end in runs:
        boundary_contrast = 0.0
        if begin > 0:
            boundary_contrast = max(boundary_contrast, abs(float(row_mean[begin]) - float(row_mean[begin - 1])))
        if end < len(row_mean):
            boundary_contrast = max(boundary_contrast, abs(float(row_mean[end - 1]) - float(row_mean[end])))
        boundary_edges = 0.0
        if begin > 0:
            boundary_edges = max(boundary_edges, float(edge_fraction[max(0, begin - 2):begin + 2].max()))
        if end < len(edge_fraction):
            boundary_edges = max(boundary_edges, float(edge_fraction[max(0, end - 2):min(len(edge_fraction), end + 2)].max()))
        # Reject a perfectly flat run with no visible transition on either
        # side. It is more likely a flat artwork/background area than a panel
        # gutter. Remaining candidates are still heuristic, not guarantees.
        if boundary_contrast < 8.0 and boundary_edges < 0.01:
            continue
        candidates.append(
            (max(0, int(round(begin / scale))), min(height, int(round(end / scale))))
        )
    return candidates


def _move_starts_to_gaps(
    starts: list[int],
    *,
    segment_height: int,
    height: int,
    gaps: Sequence[tuple[int, int]],
    max_search: int,
) -> tuple[list[int], int]:
    if len(starts) <= 2 or not gaps or max_search <= 0:
        return starts, 0
    output = list(starts)
    used = 0
    for index in range(1, len(output) - 1):
        target = output[index]
        candidates = [
            (max(begin, target - max_search), min(end, target + max_search))
            for begin, end in gaps
        ]
        candidates = [candidate for candidate in candidates if candidate[1] >= candidate[0]]
        if not candidates:
            continue
        begin, end = min(candidates, key=lambda pair: min(abs(target - pair[0]), abs(target - pair[1])))
        gap = max(begin, min(end, target))
        lower = max(output[index - 1] + 1, output[index - 1] + segment_height - height)
        upper = min(output[index + 1] - 1, output[index - 1] + segment_height)
        if lower <= upper and lower <= gap <= upper:
            output[index] = gap
            if any(begin <= gap <= end for begin, end in gaps):
                used += 1
    return output, used


def _segments_from_complete_gaps(
    width: int,
    height: int,
    max_side: int,
    gaps: Sequence[tuple[int, int]],
    max_search: int,
) -> list[ImageSegment] | None:
    """Build a no-overlap plan from any feasible chain of safe gaps.

    Gap spacing is intentionally not assumed to be uniform. Dynamic
    programming selects the shortest chain whose adjacent boundaries are all
    within the model limit; this can use more segments than ceil(height /
    max_side) when the page's panel gutters are irregular.
    """
    if height <= max_side:
        return [ImageSegment(0, 0, 0, width, height)]
    centers = sorted({
        max(1, min(height - 1, (int(begin) + int(end)) // 2))
        for begin, end in gaps
        if int(end) > int(begin)
    })
    nodes = [0, *centers, height]
    best: list[int | None] = [None] * len(nodes)
    best[0] = 0
    predecessor: list[int | None] = [None] * len(nodes)
    # The valid predecessor range is a moving window because ``nodes`` is
    # sorted. A heap keeps the minimum segment count in that window without
    # scanning every earlier center for every node. Stale heap entries are
    # discarded lazily; each entry is pushed and popped at most once, giving
    # O(k log k) worst-case work and preserving the exact DP objective.
    predecessor_heap: list[tuple[int, int]] = []
    left = 0
    for index in range(1, len(nodes)):
        previous = index - 1
        if best[previous] is not None:
            heapq.heappush(predecessor_heap, (int(best[previous]), previous))
        minimum_previous_node = nodes[index] - max_side
        while left < index and nodes[left] < minimum_previous_node:
            left += 1
        while predecessor_heap and predecessor_heap[0][1] < left:
            heapq.heappop(predecessor_heap)
        if predecessor_heap:
            best_previous, previous = predecessor_heap[0]
            best[index] = best_previous + 1
            predecessor[index] = previous
    if best[-1] is None:
        return None
    boundaries_reverse = [height]
    cursor = len(nodes) - 1
    while predecessor[cursor] is not None:
        cursor = int(predecessor[cursor])
        boundaries_reverse.append(nodes[cursor])
    boundaries = list(reversed(boundaries_reverse))
    if any(boundaries[index + 1] - boundaries[index] > max_side for index in range(len(boundaries) - 1)):
        return None
    segments = [
        ImageSegment(index, 0, boundaries[index], width, boundaries[index + 1] - boundaries[index])
        for index in range(len(boundaries) - 1)
    ]
    validate_segments(segments, width=width, height=height, max_side=max_side)
    return segments


def plan_vertical_segments(
    width: int,
    height: int,
    *,
    max_side: int | None = None,
    overlap: int | None = None,
    enabled: bool | None = None,
    preferred_gaps: Sequence[tuple[int, int]] | None = None,
    gap_search: int | None = None,
) -> list[ImageSegment]:
    """Return deterministic, full-width vertical segment crops.

    The original width is always preserved.  Adjacent segments overlap by
    approximately ``overlap`` pixels so a bubble or text block that crosses a
    cut is completely visible in at least one segment, and partially visible in
    both.  Segment heights are balanced to avoid a tiny final strip.
    """

    width = _int_setting(width, 0)
    height = _int_setting(height, 0)
    if width <= 0 or height <= 0:
        raise ValueError("Image dimensions must be positive.")

    max_side = _int_setting(
        config.MAX_PROCESSING_SIDE if max_side is None else max_side, 4000
    )
    if max_side < 32:
        raise ValueError("max_side must be at least 32 pixels.")
    overlap = _int_setting(
        config.IMAGE_SEGMENT_OVERLAP if overlap is None else overlap, 0
    )
    if overlap < 0:
        raise ValueError("overlap must be non-negative.")
    if enabled is None:
        enabled = bool(config.IMAGE_SEGMENT_ENABLED)

    if not enabled or height <= max_side:
        return [ImageSegment(0, 0, 0, width, height)]

    # A segment must be taller than the overlap, otherwise the stride is zero.
    overlap = min(overlap, max_side // 2)
    stride = max_side - overlap
    count = max(1, int(math.ceil((height - overlap) / float(stride))))

    # Balance heights and guarantee that every segment stays within the limit.
    segment_height = max_side
    while count < height:
        candidate_height = int(
            math.ceil((height + (count - 1) * overlap) / float(count))
        )
        candidate_height = max(1, min(max_side, candidate_height))
        if candidate_height <= max_side and (
            count * candidate_height >= height + (count - 1) * overlap
        ):
            segment_height = candidate_height
            break
        count += 1
    if count <= 1:
        return [ImageSegment(0, 0, 0, width, height)]

    # Evenly distribute starts.  The last segment is pinned to the bottom so
    # the page is covered exactly, with no missing or duplicated tail rows.
    step = (height - segment_height) / float(count - 1)
    starts = [int(round(index * step)) for index in range(count)]
    starts[0] = 0
    starts[-1] = height - segment_height
    if preferred_gaps:
        gap_plan = _segments_from_complete_gaps(
            width,
            height,
            max_side,
            preferred_gaps,
            _int_setting(
                config.IMAGE_SEGMENT_GAP_MAX_SEARCH if gap_search is None else gap_search,
                512,
            ),
        )
        if gap_plan is not None:
            return gap_plan
        starts, _ = _move_starts_to_gaps(
            starts,
            segment_height=segment_height,
            height=height,
            gaps=preferred_gaps,
            max_search=_int_setting(
                config.IMAGE_SEGMENT_GAP_MAX_SEARCH if gap_search is None else gap_search,
                512,
            ),
        )
    for index in range(1, len(starts)):
        starts[index] = max(starts[index], starts[index - 1])

    segments: list[ImageSegment] = []
    for index, start in enumerate(starts):
        end = min(height, start + segment_height)
        segments.append(
            ImageSegment(
                index=index,
                x=0,
                y=start,
                width=width,
                height=end - start,
            )
        )

    # Record the actual overlap after integer rounding.
    fixed: list[ImageSegment] = []
    for index, segment in enumerate(segments):
        overlap_top = (
            fixed[index - 1].bottom - segment.y if index > 0 else 0
        )
        overlap_bottom = (
            segment.bottom - segments[index + 1].y
            if index + 1 < len(segments)
            else 0
        )
        fixed.append(
            replace(
                segment,
                overlap_top=max(0, overlap_top),
                overlap_bottom=max(0, overlap_bottom),
            )
        )
    validate_segments(fixed, width=width, height=height, max_side=max_side)
    return fixed


def validate_segments(
    segments: Sequence[ImageSegment],
    *,
    width: int,
    height: int,
    max_side: int | None = None,
) -> None:
    """Raise a descriptive error for a malformed or unsafe segment plan."""

    if not segments:
        raise ValueError("A segment plan must contain at least one segment.")
    if segments[0].y != 0:
        raise ValueError("The first segment must start at the top of the image.")
    if segments[-1].bottom != height:
        raise ValueError("The last segment must end at the bottom of the image.")
    limit = max_side or config.MAX_PROCESSING_SIDE
    previous_bottom = 0
    for index, segment in enumerate(segments):
        if segment.index != index:
            raise ValueError("Segments must be numbered consecutively from zero.")
        if segment.x != 0 or segment.width != width:
            raise ValueError("Segments must preserve the original image width.")
        if segment.y < 0 or segment.height <= 0 or segment.bottom > height:
            raise ValueError(f"Segment {index} has invalid vertical bounds.")
        if segment.y > previous_bottom:
            raise ValueError(f"Segment {index} leaves an uncovered gap.")
        if segment.height > limit:
            raise ValueError(
                f"Segment {index} is {segment.height}px tall, above the {limit}px limit."
            )
        previous_bottom = max(previous_bottom, segment.bottom)


def segmentation_metadata(
    segments: Sequence[ImageSegment],
    *,
    width: int,
    height: int,
) -> dict[str, Any]:
    internal_overlaps = [
        max(0, previous.bottom - current.y)
        for previous, current in zip(segments, segments[1:])
    ]
    has_overlap = any(value > 0 for value in internal_overlaps)
    if len(segments) <= 1:
        boundary_mode = "single_segment"
    elif has_overlap:
        boundary_mode = "overlapping_fallback"
    else:
        boundary_mode = "non_overlapping"
    return {
        "enabled": bool(config.IMAGE_SEGMENT_ENABLED),
        "applied": len(segments) > 1,
        "max_side": int(config.MAX_PROCESSING_SIDE),
        # Keep the historical field for clients; use actual_* fields for the
        # realized geometry rather than treating this configured value as a
        # guarantee.
        "overlap": int(config.IMAGE_SEGMENT_OVERLAP),
        "configured_overlap": int(config.IMAGE_SEGMENT_OVERLAP),
        "actual_internal_overlaps": internal_overlaps,
        "actual_overlap_max": max(internal_overlaps, default=0),
        "boundary_mode": boundary_mode,
        "reconstruction": "midpoint_row_ownership",
        "count": len(segments),
        "original": {"width": width, "height": height},
        "segments": [segment.as_dict() for segment in segments],
    }


def language_probe_segments(
    segments: Sequence[ImageSegment],
    max_probes: int = 3,
) -> list[ImageSegment]:
    """Pick representative segments for language detection.

    Running four language models on every segment of a long webtoon is too
    expensive.  The first, middle and last segments normally contain enough
    dialogue to identify the script.
    """

    if len(segments) <= max_probes:
        return list(segments)
    if max_probes <= 1:
        return [segments[0]]
    indices = {
        int(round(index * (len(segments) - 1) / float(max_probes - 1)))
        for index in range(max_probes)
    }
    return [segments[index] for index in sorted(indices)]


def segment_slice(image_bgr: np.ndarray, segment: ImageSegment) -> np.ndarray:
    """Return a zero-copy view of a segment crop."""

    height, width = image_bgr.shape[:2]
    if segment.x < 0 or segment.y < 0:
        raise ValueError("Segment coordinates must be non-negative.")
    if segment.right > width or segment.bottom > height:
        raise ValueError("Segment lies outside the source image.")
    return image_bgr[segment.y : segment.bottom, segment.x : segment.right]


def offset_entity(entity: dict[str, Any], dx: float, dy: float) -> dict[str, Any]:
    """Copy an OCR region or bubble into another coordinate space."""

    output = dict(entity)
    polygon = entity.get("polygon")
    if isinstance(polygon, list) and len(polygon) >= 3:
        output["polygon"] = [
            [float(point[0]) + float(dx), float(point[1]) + float(dy)]
            for point in polygon
            if isinstance(point, (list, tuple)) and len(point) >= 2
        ]
    interior = entity.get("interior_polygon")
    if isinstance(interior, list) and len(interior) >= 3:
        output["interior_polygon"] = [
            [float(point[0]) + float(dx), float(point[1]) + float(dy)]
            for point in interior
            if isinstance(point, (list, tuple)) and len(point) >= 2
        ]
    bbox = entity.get("bbox")
    if isinstance(bbox, (list, tuple)) and len(bbox) >= 4:
        output["bbox"] = [
            int(round(float(bbox[0]) + dx)),
            int(round(float(bbox[1]) + dy)),
            int(round(float(bbox[2]))),
            int(round(float(bbox[3]))),
        ]
    interior_bbox = entity.get("interior_bbox")
    if isinstance(interior_bbox, (list, tuple)) and len(interior_bbox) >= 4:
        output["interior_bbox"] = [
            int(round(float(interior_bbox[0]) + dx)),
            int(round(float(interior_bbox[1]) + dy)),
            int(round(float(interior_bbox[2]))),
            int(round(float(interior_bbox[3]))),
        ]
    position = entity.get("position")
    if isinstance(position, dict):
        output["position"] = {
            **position,
            "x": int(round(float(position.get("x", 0)) + dx)),
            "y": int(round(float(position.get("y", 0)) + dy)),
        }
    return output


def regions_intersecting_segment(
    regions: Iterable[dict[str, Any]],
    segment: ImageSegment,
    *,
    padding: int = 0,
) -> list[dict[str, Any]]:
    """Return regions near a segment, translated into segment-local space."""

    selected: list[dict[str, Any]] = []
    for region in regions:
        bbox = entity_bbox(region)
        if bbox is None:
            continue
        x, y, width, height = bbox
        if (
            x + width < segment.x - padding
            or x > segment.right + padding
            or y + height < segment.y - padding
            or y > segment.bottom + padding
        ):
            continue
        selected.append(offset_entity(region, -segment.x, -segment.y))
    return selected


def entity_bbox(entity: dict[str, Any]) -> list[int] | None:
    bbox = entity.get("bbox")
    if isinstance(bbox, (list, tuple)) and len(bbox) >= 4:
        try:
            x, y, width, height = (float(value) for value in bbox[:4])
        except (TypeError, ValueError):
            x = y = width = height = 0.0
        if width > 0 and height > 0:
            return [
                int(round(x)),
                int(round(y)),
                max(1, int(round(width))),
                max(1, int(round(height))),
            ]
    points = entity.get("polygon")
    if isinstance(points, list) and len(points) >= 3:
        try:
            return polygon_to_bbox(points)
        except (TypeError, ValueError):
            return None
    return None


def _bbox_intersection(first: Sequence[float], second: Sequence[float]) -> float:
    ax, ay, aw, ah = (float(value) for value in first[:4])
    bx, by, bw, bh = (float(value) for value in second[:4])
    width = max(0.0, min(ax + aw, bx + bw) - max(ax, bx))
    height = max(0.0, min(ay + ah, by + bh) - max(ay, by))
    return width * height


def _bbox_iou(first: Sequence[float], second: Sequence[float]) -> float:
    intersection = _bbox_intersection(first, second)
    if intersection <= 0:
        return 0.0
    first_area = max(0.0, float(first[2])) * max(0.0, float(first[3]))
    second_area = max(0.0, float(second[2])) * max(0.0, float(second[3]))
    union = first_area + second_area - intersection
    return intersection / union if union > 0 else 0.0


def _overlap_over_smaller(first: Sequence[float], second: Sequence[float]) -> float:
    intersection = _bbox_intersection(first, second)
    if intersection <= 0:
        return 0.0
    smaller = min(
        max(0.0, float(first[2])) * max(0.0, float(first[3])),
        max(0.0, float(second[2])) * max(0.0, float(second[3])),
    )
    return intersection / smaller if smaller > 0 else 0.0


def _region_text(region: dict[str, Any]) -> str:
    return str(region.get("text") or region.get("original_text") or "")


def _text_contains(first: str, second: str) -> bool:
    return bool(first and second and (first in second or second in first))


def _join_texts(texts: Iterable[str]) -> str:
    values = [str(text).strip() for text in texts if str(text or "").strip()]
    if not values:
        return ""
    # Latin fragments need a word break; CJK vertical lines do not.
    if any(
        char.isascii() and char.isalpha()
        for value in values
        for char in value
    ):
        return " ".join(values)
    return "".join(values)


def _polygon_hull(entities: Iterable[dict[str, Any]]) -> list[list[float]] | None:
    points: list[list[float]] = []
    for entity in entities:
        polygon = entity.get("polygon")
        if isinstance(polygon, list):
            points.extend(
                [float(point[0]), float(point[1])]
                for point in polygon
                if isinstance(point, (list, tuple)) and len(point) >= 2
            )
    if len(points) < 3:
        return None
    hull = cv2.convexHull(np.asarray(points, dtype=np.float32)).reshape(-1, 2)
    return [[float(x), float(y)] for x, y in hull]


def _merge_interior_hull(
    first: dict[str, Any], second: dict[str, Any]
) -> list[list[float]] | None:
    synthetic = []
    for entity in (first, second):
        polygon = entity.get("interior_polygon") or entity.get("polygon")
        if polygon:
            synthetic.append({"polygon": polygon})
    return _polygon_hull(synthetic)


def _sync_bbox(entity: dict[str, Any]) -> None:
    polygon = entity.get("polygon")
    if isinstance(polygon, list) and len(polygon) >= 3:
        entity["bbox"] = polygon_to_bbox(polygon)
    bbox = entity.get("bbox")
    position = entity.get("position")
    if isinstance(position, dict) and isinstance(bbox, (list, tuple)) and len(bbox) >= 4:
        entity["position"] = {
            **position,
            "x": int(bbox[0]),
            "y": int(bbox[1]),
            "width": int(bbox[2]),
            "height": int(bbox[3]),
        }


def _is_clipped(region: dict[str, Any]) -> bool:
    bbox = entity_bbox(region)
    segment_top = region.get("_segment_top")
    segment_bottom = region.get("_segment_bottom")
    if bbox is None or segment_top is None or segment_bottom is None:
        return False
    tolerance = 3
    return (
        bbox[1] <= int(segment_top) + tolerance
        or bbox[1] + bbox[3] >= int(segment_bottom) - tolerance
    )


def _region_score(region: dict[str, Any]) -> tuple[int, float, int, int]:
    bbox = entity_bbox(region) or [0, 0, 1, 1]
    confidence = float(region.get("confidence") or 0.0)
    text_length = len(_region_text(region))
    return (0 if _is_clipped(region) else 1, confidence, text_length, bbox[2] * bbox[3])


def _can_stitch_regions(
    upper: dict[str, Any],
    lower: dict[str, Any],
    segments_by_index: dict[int, ImageSegment],
    *,
    overlap: int,
) -> bool:
    upper_index = upper.get("_source_segment")
    lower_index = lower.get("_source_segment")
    if upper_index is None or lower_index is None:
        return False
    if int(lower_index) != int(upper_index) + 1:
        return False
    upper_segment = segments_by_index.get(int(upper_index))
    lower_segment = segments_by_index.get(int(lower_index))
    if upper_segment is None or lower_segment is None:
        return False
    upper_bbox = entity_bbox(upper)
    lower_bbox = entity_bbox(lower)
    if upper_bbox is None or lower_bbox is None:
        return False

    tolerance = 3
    # Both detections must be clipped at the facing cut.  If either segment
    # saw the complete block, normal duplicate merging is the correct choice.
    if upper_bbox[1] + upper_bbox[3] < upper_segment.bottom - tolerance:
        return False
    if lower_bbox[1] > lower_segment.y + tolerance:
        return False

    x_start = max(upper_bbox[0], lower_bbox[0])
    x_end = min(
        upper_bbox[0] + upper_bbox[2], lower_bbox[0] + lower_bbox[2]
    )
    x_overlap = max(0, x_end - x_start)
    if x_overlap < 0.6 * max(1, min(upper_bbox[2], lower_bbox[2])):
        return False

    gap = lower_bbox[1] - (upper_bbox[1] + upper_bbox[3])
    max_gap = max(8, int(round(overlap * 0.1)))
    if gap > max_gap:
        return False

    upper_orientation = str(upper.get("orientation") or "horizontal").lower()
    lower_orientation = str(lower.get("orientation") or "horizontal").lower()
    if upper_orientation != lower_orientation and "unknown" not in (
        upper_orientation,
        lower_orientation,
    ):
        return False
    return True


def _merge_region_fields(
    first: dict[str, Any],
    second: dict[str, Any],
    *,
    stitched: bool,
) -> dict[str, Any]:
    first_bbox = entity_bbox(first) or [0, 0, 1, 1]
    second_bbox = entity_bbox(second) or [0, 0, 1, 1]
    if stitched:
        winner = dict(first)
        polygon = _polygon_hull([first, second])
        if polygon is not None:
            winner["polygon"] = polygon
            winner["bbox"] = polygon_to_bbox(polygon)
        else:
            judge = _region_score(first) >= _region_score(second)
            source = first if judge else second
            winner["bbox"] = list(source["bbox"])  # type: ignore[index]
        first_text = _region_text(first)
        second_text = _region_text(second)
        winner_text = _join_texts([first_text, second_text])
        winner["text"] = winner_text
        if "original_text" in first or "original_text" in second:
            winner["original_text"] = winner_text
        weights = [max(1, len(first_text)), max(1, len(second_text))]
        winner["confidence"] = round(
            (
                float(first.get("confidence") or 0.0) * weights[0]
                + float(second.get("confidence") or 0.0) * weights[1]
            )
            / (weights[0] + weights[1]),
            6,
        )
        winner["segment_stitched"] = True
    else:
        judge = _region_score(first) >= _region_score(second)
        winner = dict(first if judge else second)
        other = second if judge else first
        if not _region_text(winner) and _region_text(other):
            winner["text"] = _region_text(other)
        elif _text_contains(_region_text(winner), _region_text(other)):
            if len(_region_text(other)) > len(_region_text(winner)):
                winner["text"] = _region_text(other)
                if "original_text" in other:
                    winner["original_text"] = other["original_text"]
        winner["confidence"] = max(
            float(first.get("confidence") or 0.0),
            float(second.get("confidence") or 0.0),
        )
        # The score prefers a detection that was fully visible inside its
        # segment; keep that geometry instead of blindly taking the larger box.
        winner["bbox"] = entity_bbox(winner) or winner.get("bbox")
        if not winner.get("polygon"):
            source = other if other.get("polygon") else None
            if source is not None:
                winner["polygon"] = [list(point) for point in source["polygon"]]
    if not winner.get("bubble_id") and (first.get("bubble_id") or second.get("bubble_id")):
        winner["bubble_id"] = first.get("bubble_id") or second.get("bubble_id")
    if not winner.get("region_type") or winner.get("region_type") == "unknown":
        winner["region_type"] = (
            first.get("region_type")
            or second.get("region_type")
            or winner.get("region_type")
        )
    winner["source_segments"] = sorted(
        set(first.get("source_segments") or [])
        | set(second.get("source_segments") or [])
    )
    winner["source_region_ids"] = list(
        dict.fromkeys(
            list(first.get("source_region_ids") or [])
            + list(second.get("source_region_ids") or [])
        )
    )
    _sync_bbox(winner)
    return winner


def merge_segment_regions(
    per_segment_regions: Sequence[Sequence[dict[str, Any]]],
    segments: Sequence[ImageSegment],
    *,
    image_width: int,
    image_height: int,
    id_prefix: str = "ocr",
    iou_threshold: float = 0.35,
    containment_threshold: float = 0.60,
    overlap: int | None = None,
) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    """Merge OCR/detection regions from overlapping segments.

    Regions remain in original-page coordinates.  A region seen by two
    segments is de-duplicated by geometry (never by text similarity alone).
    Two *partial* detections clipped at a shared cut are stitched into one
    complete region in reading order.
    """

    if len(per_segment_regions) != len(segments):
        raise ValueError("Every segment must provide one list of regions.")
    overlap = _int_setting(
        config.IMAGE_SEGMENT_OVERLAP if overlap is None else overlap, 0
    )
    segments_by_index = {segment.index: segment for segment in segments}
    items: list[dict[str, Any]] = []
    for segment, regions in zip(segments, per_segment_regions):
        for index, region in enumerate(regions):
            local_id = str(
                region.get("region_id") or f"{id_prefix}_{segment.index}_{index}"
            )
            candidate = offset_entity(region, segment.x, segment.y)
            bbox = entity_bbox(candidate)
            if bbox is None:
                continue
            candidate["bbox"] = bbox
            candidate["_source_segment"] = segment.index
            candidate["_segment_top"] = segment.y
            candidate["_segment_bottom"] = segment.bottom
            candidate["source_segments"] = [segment.index]
            candidate["source_region_ids"] = [local_id]
            items.append(candidate)

    items.sort(
        key=lambda item: (
            int(item.get("_source_segment") or 0),
            int(item["bbox"][1]),
            int(item["bbox"][0]),
        )
    )

    merged: list[dict[str, Any]] = []
    duplicate_count = 0
    stitched_count = 0
    for candidate in items:
        merged_index: int | None = None
        stitched = False
        for index, existing in enumerate(merged):
            if existing.get("_source_segment") == candidate.get("_source_segment"):
                # Preserve the existing per-segment behaviour.  This pass only
                # resolves duplicates caused by overlapping crops.
                continue
            if _can_stitch_regions(
                existing, candidate, segments_by_index, overlap=overlap
            ) or _can_stitch_regions(
                candidate, existing, segments_by_index, overlap=overlap
            ):
                upper_existing = int(existing.get("_source_segment") or 0) < int(
                    candidate.get("_source_segment") or 0
                )
                first, second = (
                    (existing, candidate) if upper_existing else (candidate, existing)
                )
                merged[index] = _merge_region_fields(
                    first, second, stitched=True
                )
                merged[index]["_source_segment"] = min(
                    int(first.get("_source_segment") or 0),
                    int(second.get("_source_segment") or 0),
                )
                merged[index]["_segment_top"] = first.get("_segment_top")
                merged[index]["_segment_bottom"] = second.get("_segment_bottom")
                merged_index = index
                stitched = True
                stitched_count += 1
                break
            existing_bbox = entity_bbox(existing)
            candidate_bbox = entity_bbox(candidate)
            if existing_bbox is None or candidate_bbox is None:
                continue
            smaller_overlap = _overlap_over_smaller(
                existing_bbox, candidate_bbox
            )
            same_width = min(existing_bbox[2], candidate_bbox[2]) / max(
                1, max(existing_bbox[2], candidate_bbox[2])
            )
            if (
                _bbox_iou(existing_bbox, candidate_bbox) >= iou_threshold
                or (
                    smaller_overlap >= containment_threshold
                    # Vertical cuts never change width, so a contained box with
                    # a very different width is a separate line, not a partial
                    # copy of the same one.
                    and same_width >= 0.5
                )
            ):
                merged[index] = _merge_region_fields(
                    existing, candidate, stitched=False
                )
                merged[index]["_source_segment"] = min(
                    int(existing.get("_source_segment") or 0),
                    int(candidate.get("_source_segment") or 0),
                )
                merged_index = index
                duplicate_count += 1
                break
        if merged_index is None:
            merged.append(candidate)

    # Deterministic reading order, then fresh page-wide IDs.  Bubble matching
    # is re-run globally after this function, so segment-local bubble IDs are
    # discarded here.
    for region in merged:
        region.pop("bubble_id", None)
        region.pop("bubble_type", None)
        region.pop("matching_confidence", None)
        region.pop("intersection_over_text", None)
        region.pop("intersection_over_bubble", None)
        region.pop("center_inside", None)
    merged.sort(
        key=lambda item: (
            int(item["bbox"][1]),
            -int(item["bbox"][0]),
            int(item["bbox"][0]),
            int(item["bbox"][3]),
        )
    )
    width = max(1, int(image_width))
    height = max(1, int(image_height))
    for index, region in enumerate(merged):
        region["region_id"] = f"{id_prefix}_{index:03d}"
        region.setdefault("enabled", True)
        region.setdefault("orientation", "horizontal")
        region.setdefault("status", "ok")
        region.setdefault("language", "")
        region["bbox"] = entity_bbox(region) or [
            0,
            0,
            max(1, width),
            max(1, height),
        ]
        if "position" in region:
            region["position"] = {
                **region["position"],
                "x": int(region["bbox"][0]),
                "y": int(region["bbox"][1]),
                "width": int(region["bbox"][2]),
                "height": int(region["bbox"][3]),
            }
        for private_key in (
            "_source_segment",
            "_segment_top",
            "_segment_bottom",
        ):
            region.pop(private_key, None)
        region["segmentation_stitched"] = bool(region.get("segment_stitched", False))
        region.pop("segment_stitched", None)

    report = {
        "segment_count": len(segments),
        "source_region_count": len(items),
        "merged_region_count": len(merged),
        "duplicates_removed": duplicate_count,
        "stitched_regions": stitched_count,
    }
    return merged, report


def _bubble_kind(bubble: dict[str, Any]) -> str:
    return str(bubble.get("kind") or bubble.get("bubble_type") or "unknown")


def _bubble_area(bubble: dict[str, Any]) -> float:
    try:
        area = float(bubble.get("area") or 0.0)
    except (TypeError, ValueError):
        area = 0.0
    if area > 0:
        return area
    polygon = bubble.get("polygon")
    if isinstance(polygon, list) and len(polygon) >= 3:
        return float(polygon_area(polygon))
    return 0.0


def _bubble_score(bubble: dict[str, Any]) -> tuple[float, float, int]:
    return (
        _bubble_area(bubble),
        float(bubble.get("confidence") or 0.0),
        0 if _is_clipped(bubble) else 1,
    )


def _can_stitch_bubbles(
    upper: dict[str, Any],
    lower: dict[str, Any],
    segments_by_index: dict[int, ImageSegment],
    *,
    overlap: int,
) -> bool:
    upper_index = upper.get("_source_segment")
    lower_index = lower.get("_source_segment")
    if upper_index is None or lower_index is None:
        return False
    if int(lower_index) != int(upper_index) + 1:
        return False
    upper_segment = segments_by_index.get(int(upper_index))
    lower_segment = segments_by_index.get(int(lower_index))
    if upper_segment is None or lower_segment is None:
        return False
    upper_bbox = entity_bbox(upper)
    lower_bbox = entity_bbox(lower)
    if upper_bbox is None or lower_bbox is None:
        return False
    tolerance = 4
    if upper_bbox[1] + upper_bbox[3] < upper_segment.bottom - tolerance:
        return False
    if lower_bbox[1] > lower_segment.y + tolerance:
        return False
    x_start = max(upper_bbox[0], lower_bbox[0])
    x_end = min(
        upper_bbox[0] + upper_bbox[2], lower_bbox[0] + lower_bbox[2]
    )
    x_overlap = max(0, x_end - x_start)
    if x_overlap < 0.6 * max(1, min(upper_bbox[2], lower_bbox[2])):
        return False
    gap = lower_bbox[1] - (upper_bbox[1] + upper_bbox[3])
    if gap > max(12, int(round(overlap * 0.15))):
        return False
    return True


def _merge_bubble_fields(
    first: dict[str, Any],
    second: dict[str, Any],
    *,
    stitched: bool,
) -> dict[str, Any]:
    judge = _bubble_score(first) >= _bubble_score(second)
    winner = dict(first if judge else second)
    other = second if judge else first
    polygon = _polygon_hull([first, second])
    if polygon is not None:
        winner["polygon"] = polygon
        winner["bbox"] = polygon_to_bbox(polygon)
    interior = _merge_interior_hull(first, second)
    if interior is not None:
        winner["interior_polygon"] = interior
        winner["interior_bbox"] = polygon_to_bbox(interior)
    winner["area"] = _bubble_area(winner)
    winner["confidence"] = max(
        float(first.get("confidence") or 0.0),
        float(second.get("confidence") or 0.0),
    )
    kind = _bubble_kind(first if judge else second)
    if kind == "unknown":
        kind = _bubble_kind(other)
    winner["kind"] = kind
    winner["bubble_type"] = kind
    winner["matched_region_ids"] = list(
        dict.fromkeys(
            list(first.get("matched_region_ids") or [])
            + list(second.get("matched_region_ids") or [])
        )
    )
    winner["source_segments"] = sorted(
        set(first.get("source_segments") or [])
        | set(second.get("source_segments") or [])
    )
    if stitched:
        winner["segment_stitched"] = True
    _sync_bbox(winner)
    return winner


def merge_segment_bubbles(
    per_segment_bubbles: Sequence[Sequence[dict[str, Any]]],
    segments: Sequence[ImageSegment],
    *,
    image_width: int,
    image_height: int,
    iou_threshold: float = 0.40,
    containment_threshold: float = 0.70,
    overlap: int | None = None,
) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    """Merge bubble detections from overlapping segments in page coordinates."""

    if len(per_segment_bubbles) != len(segments):
        raise ValueError("Every segment must provide one list of bubbles.")
    overlap = _int_setting(
        config.IMAGE_SEGMENT_OVERLAP if overlap is None else overlap, 0
    )
    segments_by_index = {segment.index: segment for segment in segments}
    items: list[dict[str, Any]] = []
    for segment, bubbles in zip(segments, per_segment_bubbles):
        for bubble in bubbles:
            candidate = offset_entity(bubble, segment.x, segment.y)
            bbox = entity_bbox(candidate)
            if bbox is None:
                continue
            candidate["bbox"] = bbox
            candidate["_source_segment"] = segment.index
            candidate["_segment_top"] = segment.y
            candidate["_segment_bottom"] = segment.bottom
            candidate["source_segments"] = [segment.index]
            items.append(candidate)

    items.sort(
        key=lambda item: (
            int(item.get("_source_segment") or 0),
            int(item["bbox"][1]),
            int(item["bbox"][0]),
        )
    )

    merged: list[dict[str, Any]] = []
    duplicate_count = 0
    stitched_count = 0
    for candidate in items:
        merged_index: int | None = None
        for index, existing in enumerate(merged):
            if existing.get("_source_segment") == candidate.get("_source_segment"):
                continue
            if _can_stitch_bubbles(
                existing, candidate, segments_by_index, overlap=overlap
            ) or _can_stitch_bubbles(
                candidate, existing, segments_by_index, overlap=overlap
            ):
                first, second = (
                    (existing, candidate)
                    if int(existing.get("_source_segment") or 0)
                    < int(candidate.get("_source_segment") or 0)
                    else (candidate, existing)
                )
                if int(candidate.get("_source_segment") or 0) < int(
                    existing.get("_source_segment") or 0
                ):
                    first, second = candidate, existing
                merged[index] = _merge_bubble_fields(
                    first, second, stitched=True
                )
                merged[index]["_source_segment"] = min(
                    int(first.get("_source_segment") or 0),
                    int(second.get("_source_segment") or 0),
                )
                merged_index = index
                stitched_count += 1
                break
            existing_bbox = entity_bbox(existing)
            candidate_bbox = entity_bbox(candidate)
            if existing_bbox is None or candidate_bbox is None:
                continue
            smaller_overlap = _overlap_over_smaller(
                existing_bbox, candidate_bbox
            )
            same_width = min(existing_bbox[2], candidate_bbox[2]) / max(
                1, max(existing_bbox[2], candidate_bbox[2])
            )
            if (
                _bbox_iou(existing_bbox, candidate_bbox) >= iou_threshold
                or (
                    smaller_overlap >= containment_threshold
                    and same_width >= 0.5
                )
            ):
                merged[index] = _merge_bubble_fields(
                    existing, candidate, stitched=False
                )
                merged[index]["_source_segment"] = min(
                    int(existing.get("_source_segment") or 0),
                    int(candidate.get("_source_segment") or 0),
                )
                merged_index = index
                duplicate_count += 1
                break
        if merged_index is None:
            merged.append(candidate)

    merged.sort(
        key=lambda item: (
            int(item["bbox"][1]),
            int(item["bbox"][0]),
            int(item["bbox"][3]),
        )
    )
    for index, bubble in enumerate(merged):
        bubble["bubble_id"] = f"bub_{index:03d}"
        kind = _bubble_kind(bubble)
        bubble["kind"] = kind
        bubble["bubble_type"] = kind
        bubble["area"] = _bubble_area(bubble)
        bubble["bbox"] = entity_bbox(bubble) or [0, 0, 1, 1]
        if "interior_polygon" in bubble and "interior_bbox" not in bubble:
            bubble["interior_bbox"] = polygon_to_bbox(bubble["interior_polygon"])
        for private_key in (
            "_source_segment",
            "_segment_top",
            "_segment_bottom",
        ):
            bubble.pop(private_key, None)
        bubble["segmentation_stitched"] = bool(
            bubble.get("segment_stitched", False)
        )
        bubble.pop("segment_stitched", None)

    report = {
        "segment_count": len(segments),
        "source_bubble_count": len(items),
        "merged_bubble_count": len(merged),
        "duplicates_removed": duplicate_count,
        "stitched_bubbles": stitched_count,
    }
    return merged, report


def merge_segment_images(
    segments: Sequence[ImageSegment],
    images: Sequence[np.ndarray],
    *,
    expected_size: tuple[int, int] | None = None,
    feather_px: int = 0,
) -> np.ndarray:
    """Merge processed segment images into one original-sized image.

    Each segment owns the rows between the midpoints of its overlaps.  That
    removes duplicated overlap rows deterministically.  ``feather_px`` can
    blend a small band around each ownership boundary for processed pixels
    whose content is identical apart from a minor inpainting difference.
    """

    if not segments:
        raise ValueError("A segment plan must contain at least one segment.")
    if len(images) != len(segments):
        raise ValueError("Every segment must provide exactly one processed image.")
    channels = int(images[0].shape[2]) if images[0].ndim == 3 else 1
    if expected_size is not None:
        height, width = int(expected_size[0]), int(expected_size[1])
    else:
        height = segments[-1].bottom
        width = segments[0].right
    if height <= 0 or width <= 0:
        raise ValueError("Expected output dimensions must be positive.")

    full_shape_ok = all(
        image.shape[:2] == (height, width) for image in images
    )
    canvas_shape = (height, width, channels) if channels > 1 else (height, width)
    canvas = np.zeros(canvas_shape, dtype=images[0].dtype)

    owners: list[tuple[int, int]] = []
    for index, segment in enumerate(segments):
        start = (
            0
            if index == 0
            else (segment.y + segments[index - 1].bottom) // 2
        )
        end = (
            height
            if index == len(segments) - 1
            else (segment.bottom + segments[index + 1].y) // 2
        )
        start = max(segment.y, min(start, segment.bottom))
        end = max(start, min(end, segment.bottom))
        owners.append((start, end))

        image = images[index]
        if full_shape_ok:
            canvas[start:end] = image[start:end]
            continue
        expected_segment_shape = (segment.height, segment.width)
        if image.shape[:2] != expected_segment_shape:
            raise ValueError(
                f"Segment {index} image is {image.shape[:2]}, expected "
                f"{expected_segment_shape} or the full page {(height, width)}."
            )
        local_start = start - segment.y
        local_end = end - segment.y
        if local_start < 0 or local_end > segment.height or local_end <= local_start:
            raise ValueError(f"Segment {index} does not cover its owned rows.")
        canvas[start:end] = image[local_start:local_end]

    if feather_px > 0 and len(segments) > 1:
        feather = max(0, int(feather_px))
        for index in range(len(segments) - 1):
            boundary = owners[index][1]
            start = max(
                segments[index].y,
                segments[index + 1].y,
                boundary - feather,
            )
            end = min(
                segments[index].bottom,
                segments[index + 1].bottom,
                boundary + feather,
            )
            if end <= start:
                continue
            left = _segment_rows(images[index], segments[index], start, end, full_shape_ok, height, width)
            right = _segment_rows(images[index + 1], segments[index + 1], start, end, full_shape_ok, height, width)
            count = end - start
            alpha = np.linspace(0.0, 1.0, count, dtype=np.float32)
            if channels > 1:
                alpha = alpha[:, None, None]
            else:
                alpha = alpha[:, None]
            blended = left.astype(np.float32) * (1.0 - alpha) + right.astype(
                np.float32
            ) * alpha
            canvas[start:end] = np.clip(blended, 0, 255).astype(canvas.dtype)
    return canvas


def _segment_rows(
    image: np.ndarray,
    segment: ImageSegment,
    start: int,
    end: int,
    full_shape_ok: bool,
    page_height: int,
    page_width: int,
) -> np.ndarray:
    if full_shape_ok:
        if image.shape[:2] != (page_height, page_width):
            raise ValueError("Full-page segment images must all share one size.")
        return image[start:end]
    if image.shape[:2] != (segment.height, segment.width):
        raise ValueError(f"Segment {segment.index} image has an unexpected size.")
    local_start = start - segment.y
    local_end = end - segment.y
    return image[local_start:local_end]
