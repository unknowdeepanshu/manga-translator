"""Structural regression checks on real manga pages.

PaddleOCR is not needed: ``manga_text_proposer`` is a classical stand-in for the
text detector.  The assertions are about shape sanity, not exact balloons.
"""
from pathlib import Path

import cv2
import numpy as np
from PIL import Image

from app.services.bubble_detector import detect_bubbles
from tests.manga_text_proposer import propose_text_regions

SAMPLES = Path(__file__).resolve().parent.parent / "someMangaImages"


def _load(path):
    return cv2.cvtColor(np.array(Image.open(path).convert("RGB")), cv2.COLOR_RGB2BGR)


def test_no_page_sized_or_panel_sized_bubbles_on_sample_pages():
    paths = sorted(SAMPLES.glob("*")) if SAMPLES.exists() else []
    for path in paths:
        image = _load(path)
        regions = propose_text_regions(image)
        bubbles, _ = detect_bubbles(image, regions, speech_bubbles_only=True)
        page = image.shape[0] * image.shape[1]
        for bubble in bubbles:
            x, y, w, h = bubble["bbox"]
            assert w * h < 0.15 * page, (path.name, bubble["bbox"])
