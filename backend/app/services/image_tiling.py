from __future__ import annotations

import numpy as np

from app.config import TILE_HEIGHT, TILE_OVERLAP


def iter_tiles(
    image_bgr: np.ndarray,
    tile_height: int = TILE_HEIGHT,
    overlap: int = TILE_OVERLAP,
) -> list[tuple[int, int, np.ndarray]]:
    h, w = image_bgr.shape[:2]
    if h <= tile_height:
        return [(0, 0, image_bgr)]
    tiles: list[tuple[int, int, np.ndarray]] = []
    y = 0
    while y < h:
        y2 = min(y + tile_height, h)
        tiles.append((0, y, image_bgr[y:y2, 0:w]))
        if y2 >= h:
            break
        y += max(tile_height - overlap, tile_height // 2)
    return tiles
