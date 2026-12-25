from __future__ import annotations

from typing import Any

import numpy as np

from app.services.ocr.ocr_engine import detect_image
from app.services.segmentation.segmented_inference import detect_image_segmented
from app.utils.geometry import nms_polygons, polygon_to_bbox, text_orientation


def detect_text_regions(
    image_bgr: np.ndarray,
    use_tiling: bool = True,
    min_confidence: float = 0.3,
) -> tuple[list[dict[str, Any]], bool, dict[str, Any] | None]:
    """Detect text boxes, splitting tall pages before the model input cap.

    ``use_tiling`` keeps the previous API meaning: allow the image to be
    processed in pieces.  The pieces are now derived from the page height and
    the detector's real 4000 px limit instead of a fixed 1600 px tile, so a
    text block that crosses a cut is seen completely in at least one piece and
    partial copies are merged by geometry.
    """

    warnings: list[str] = []
    segmentation: dict[str, Any] | None = None
    if use_tiling:
        raw, segmentation = detect_image_segmented(image_bgr)
        tiled = bool(segmentation.get("applied"))
        warnings.extend(segmentation.get("warnings") or [])
    else:
        raw = [
            {**region, "confidence": float(region.get("confidence") or 0.85)}
            for region in detect_image(image_bgr)
        ]
        tiled = False

    candidates = [region for region in raw if region.get("polygon")]
    polygons = [region["polygon"] for region in candidates]
    scores = [float(region.get("confidence") or 0.0) for region in candidates]
    keep = nms_polygons(polygons, scores, iou_thresh=0.45) if polygons else []
    regions: list[dict[str, Any]] = []
    for idx, i in enumerate(keep):
        item = candidates[i]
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
    if segmentation is not None:
        segmentation["warnings"] = warnings
    return regions, tiled, segmentation
