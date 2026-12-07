from __future__ import annotations

from typing import Any

import numpy as np

from app.services.text_renderer import render_translations
from app.utils.image_utils import overlay_polygons


def compose_final(
    restored_bgr: np.ndarray,
    regions: list[dict[str, Any]],
    render_options: dict[str, Any],
) -> tuple[np.ndarray, list[dict[str, Any]], list[str]]:
    return render_translations(restored_bgr, regions, render_options)


def debug_overlay(image_bgr: np.ndarray, regions: list[dict[str, Any]], label_key: str = "region_id") -> np.ndarray:
    polys = [r["polygon"] for r in regions if r.get("polygon")]
    labels = [str(r.get(label_key, i)) for i, r in enumerate(regions) if r.get("polygon")]
    enabled = [bool(r.get("enabled", True)) for r in regions if r.get("polygon")]
    return overlay_polygons(image_bgr, polys, labels, enabled=enabled)
