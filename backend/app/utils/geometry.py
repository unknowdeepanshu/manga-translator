from __future__ import annotations

import math
from typing import Any, Iterable, Sequence

import cv2
import numpy as np


Point = Sequence[float]
Polygon = Sequence[Point]


def polygon_to_bbox(polygon: Polygon) -> list[int]:
    xs = [float(p[0]) for p in polygon]
    ys = [float(p[1]) for p in polygon]
    x0, y0, x1, y1 = min(xs), min(ys), max(xs), max(ys)
    return [int(round(x0)), int(round(y0)), int(round(x1 - x0)), int(round(y1 - y0))]


def bbox_to_polygon(bbox: Sequence[float]) -> list[list[float]]:
    x, y, w, h = (float(v) for v in bbox)
    return [[x, y], [x + w, y], [x + w, y + h], [x, y + h]]


def polygon_area(polygon: Polygon) -> float:
    pts = np.array(polygon, dtype=np.float64)
    if len(pts) < 3:
        return 0.0
    x, y = pts[:, 0], pts[:, 1]
    return 0.5 * abs(np.dot(x, np.roll(y, 1)) - np.dot(y, np.roll(x, 1)))


def polygon_centroid(polygon: Polygon) -> tuple[float, float]:
    pts = np.asarray(polygon, dtype=np.float64)
    if not len(pts):
        return 0.0, 0.0
    if len(pts) < 3:
        return bbox_center(polygon_to_bbox(polygon))
    x, y = pts[:, 0], pts[:, 1]
    cross = x * np.roll(y, -1) - np.roll(x, -1) * y
    twice_area = float(np.sum(cross))
    if abs(twice_area) < 1e-9:
        return bbox_center(polygon_to_bbox(polygon))
    cx = float(np.sum((x + np.roll(x, -1)) * cross) / (3 * twice_area))
    cy = float(np.sum((y + np.roll(y, -1)) * cross) / (3 * twice_area))
    return cx, cy


def polygon_intersection_area(first: Polygon, second: Polygon) -> float:
    if len(first) < 3 or len(second) < 3:
        return 0.0
    ax0, ay0, aw, ah = polygon_to_bbox(first)
    bx0, by0, bw, bh = polygon_to_bbox(second)
    x0 = max(ax0, bx0)
    y0 = max(ay0, by0)
    x1 = min(ax0 + aw, bx0 + bw)
    y1 = min(ay0 + ah, by0 + bh)
    if x1 <= x0 or y1 <= y0:
        return 0.0

    shape = (y1 - y0 + 1, x1 - x0 + 1)
    first_mask = np.zeros(shape, dtype=np.uint8)
    second_mask = np.zeros(shape, dtype=np.uint8)
    for polygon, mask in ((first, first_mask), (second, second_mask)):
        points = np.rint(np.asarray(polygon, dtype=np.float64) - [x0, y0]).astype(np.int32)
        cv2.fillPoly(mask, [points], 255)
    return float(cv2.countNonZero(cv2.bitwise_and(first_mask, second_mask)))


def polygon_angle_deg(polygon: Polygon) -> float:
    pts = np.array(polygon, dtype=np.float64)
    if len(pts) < 2:
        return 0.0
    width_vec = pts[1] - pts[0]
    return math.degrees(math.atan2(float(width_vec[1]), float(width_vec[0])))


def text_orientation(polygon: Polygon) -> str:
    bbox = polygon_to_bbox(polygon)
    _x, _y, w, h = bbox
    angle = abs(polygon_angle_deg(polygon)) % 180
    if min(angle, 180 - angle) > 15 and min(angle, 180 - angle) < 75:
        return "rotated"
    if h > w * 1.35:
        return "vertical"
    return "horizontal"


def iou_bbox(a: Sequence[float], b: Sequence[float]) -> float:
    ax, ay, aw, ah = a
    bx, by, bw, bh = b
    ax2, ay2, bx2, by2 = ax + aw, ay + ah, bx + bw, by + bh
    ix0, iy0 = max(ax, bx), max(ay, by)
    ix1, iy1 = min(ax2, bx2), min(ay2, by2)
    iw, ih = max(0.0, ix1 - ix0), max(0.0, iy1 - iy0)
    inter = iw * ih
    union = aw * ah + bw * bh - inter
    return inter / union if union else 0.0


def nms_polygons(polygons: list[Polygon], scores: list[float], iou_thresh: float = 0.5) -> list[int]:
    order = sorted(range(len(polygons)), key=lambda i: scores[i], reverse=True)
    keep: list[int] = []
    bboxes = [polygon_to_bbox(p) for p in polygons]
    while order:
        i = order.pop(0)
        keep.append(i)
        order = [j for j in order if iou_bbox(bboxes[i], bboxes[j]) < iou_thresh]
    return keep


def expand_polygon(polygon: Polygon, px: int) -> list[list[int]]:
    bbox = polygon_to_bbox(polygon)
    x, y, w, h = bbox
    return [
        [x - px, y - px],
        [x + w + px, y - px],
        [x + w + px, y + h + px],
        [x - px, y + h + px],
    ]


def point_in_polygon(point: Sequence[float], polygon: Polygon) -> bool:
    x, y = float(point[0]), float(point[1])
    pts = list(polygon)
    inside = False
    j = len(pts) - 1
    for i, pi in enumerate(pts):
        xi, yi = float(pi[0]), float(pi[1])
        xj, yj = float(pts[j][0]), float(pts[j][1])
        if ((yi > y) != (yj > y)) and (x < (xj - xi) * (y - yi) / ((yj - yi) or 1e-9) + xi):
            inside = not inside
        j = i
    return inside


def bbox_center(bbox: Sequence[float]) -> tuple[float, float]:
    return float(bbox[0]) + float(bbox[2]) / 2, float(bbox[1]) + float(bbox[3]) / 2


def clip_bbox(bbox: Sequence[int], width: int, height: int) -> list[int]:
    x, y, w, h = (int(v) for v in bbox)
    x = max(0, min(x, width - 1))
    y = max(0, min(y, height - 1))
    w = max(1, min(w, width - x))
    h = max(1, min(h, height - y))
    return [x, y, w, h]


def offset_polygon(polygon: Polygon, dx: float, dy: float) -> list[list[float]]:
    return [[float(p[0]) + dx, float(p[1]) + dy] for p in polygon]


def flatten_points(polygons: Iterable[Polygon]) -> list[list[float]]:
    return [[float(p[0]), float(p[1])] for poly in polygons for p in poly]


def sort_regions_reading_order(
    items: Sequence[Any],
    orientation: str = "horizontal",
    bbox_getter=None,
) -> list[Any]:
    """Order text regions by reading order with column/line grouping.

    Vertical manga columns are grouped by overlapping/nearby X centers and
    ordered right-to-left, then top-to-bottom within each column. Horizontal
    lines are grouped by Y centers and ordered top-to-bottom, then left-to-right.
    """
    if len(items) <= 1:
        return list(items)
    getter = bbox_getter or (lambda item: item["bbox"])
    entries: list[tuple[Any, list[float]]] = []
    for item in items:
        bbox = getter(item)
        if not bbox or len(bbox) < 4:
            entries.append((item, [0.0, 0.0, 0.0, 0.0]))
        else:
            entries.append((item, [float(v) for v in bbox[:4]]))

    if orientation == "vertical":
        widths = sorted(max(1.0, b[2]) for _, b in entries)
        median_w = widths[len(widths) // 2] if widths else 16.0
        # Sort right-to-left first so column clustering starts from the rightmost column.
        entries.sort(key=lambda pair: (-(pair[1][0] + pair[1][2] / 2.0), pair[1][1]))
        columns: list[list[tuple[Any, list[float]]]] = []
        for entry in entries:
            bx, _by, bw, _bh = entry[1]
            cx = bx + bw / 2.0
            placed = False
            for col in columns:
                col_x0 = min(b[0] for _, b in col)
                col_x1 = max(b[0] + b[2] for _, b in col)
                col_cx = (col_x0 + col_x1) / 2.0
                x_overlap = min(bx + bw, col_x1) - max(bx, col_x0)
                min_w = max(1.0, min(bw, col_x1 - col_x0))
                if x_overlap >= min_w * 0.35 or abs(cx - col_cx) <= max(4.0, median_w * 0.55):
                    col.append(entry)
                    placed = True
                    break
            if not placed:
                columns.append([entry])
        columns.sort(key=lambda col: -sum(b[0] + b[2] / 2.0 for _, b in col) / len(col))
        ordered: list[Any] = []
        for col in columns:
            col.sort(key=lambda pair: (pair[1][1], -pair[1][0]))
            ordered.extend(item for item, _ in col)
        return ordered

    heights = sorted(max(1.0, b[3]) for _, b in entries)
    median_h = heights[len(heights) // 2] if heights else 16.0
    entries.sort(key=lambda pair: (pair[1][1] + pair[1][3] / 2.0, pair[1][0]))
    rows: list[list[tuple[Any, list[float]]]] = []
    for entry in entries:
        _bx, by, _bw, bh = entry[1]
        cy = by + bh / 2.0
        placed = False
        for row in rows:
            row_y0 = min(b[1] for _, b in row)
            row_y1 = max(b[1] + b[3] for _, b in row)
            row_cy = (row_y0 + row_y1) / 2.0
            y_overlap = min(by + bh, row_y1) - max(by, row_y0)
            min_h = max(1.0, min(bh, row_y1 - row_y0))
            if y_overlap >= min_h * 0.35 or abs(cy - row_cy) <= max(4.0, median_h * 0.55):
                row.append(entry)
                placed = True
                break
        if not placed:
            rows.append([entry])
    rows.sort(key=lambda row: sum(b[1] + b[3] / 2.0 for _, b in row) / len(row))
    ordered = []
    for row in rows:
        row.sort(key=lambda pair: (pair[1][0], pair[1][1]))
        ordered.extend(item for item, _ in row)
    return ordered
