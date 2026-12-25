from __future__ import annotations

from typing import Any

import numpy as np

from app.utils.image_utils import overlay_polygons


def debug_overlay(image_bgr: np.ndarray, regions: list[dict[str, Any]], label_key: str = "region_id") -> np.ndarray:
    """Create an OCR diagnostic overlay; this never renders translated text."""
    polygons = [region["polygon"] for region in regions if region.get("polygon")]
    labels = [str(region.get(label_key, index)) for index, region in enumerate(regions) if region.get("polygon")]
    enabled = [bool(region.get("enabled", True)) for region in regions if region.get("polygon")]
    return overlay_polygons(image_bgr, polygons, labels, enabled=enabled)
