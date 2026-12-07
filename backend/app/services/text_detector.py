from __future__ import annotations

from typing import Any

import numpy as np

from app.services.image_tiling import iter_tiles
from app.services.ocr_engine import detect_image
from app.utils.geometry import nms_polygons, offset_polygon, polygon_to_bbox, text_orientation


def detect_text_regions(
    image_bgr: np.ndarray,
    use_tiling: bool = True,
    min_confidence: float = 0.3,
) -> tuple[list[dict[str, Any]], bool]:
    h, _w = image_bgr.shape[:2]
    tiled = bool(use_tiling and h > 1800)
    raw: list[dict[str, Any]] = []
    if tiled:
        for ox, oy, tile in iter_tiles(image_bgr):
            for region in detect_image(tile):
                poly = offset_polygon(region["polygon"], ox, oy)
                raw.append({**region, "polygon": poly, "confidence": float(region.get("confidence") or 0.85)})
    else:
        for region in detect_image(image_bgr):
            raw.append({**region, "confidence": float(region.get("confidence") or 0.85)})

    polygons = [r["polygon"] for r in raw]
    scores = [float(r.get("confidence") or 0.0) for r in raw]
    keep = nms_polygons(polygons, scores, iou_thresh=0.45) if polygons else []
    regions: list[dict[str, Any]] = []
    for idx, i in enumerate(keep):
        item = raw[i]
        conf = float(item.get("confidence") or 0.0)
        if conf and conf < min_confidence:
            continue
        poly = item["polygon"]
        regions.append(
            {
                "region_id": f"det_{idx:03d}",
                "polygon": poly,
                "bbox": polygon_to_bbox(poly),
                "confidence": conf if conf else 0.5,
                "orientation": text_orientation(poly),
                "enabled": True,
            }
        )
    return regions, tiled
