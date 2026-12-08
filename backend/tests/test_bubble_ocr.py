import cv2
import numpy as np

from app.services import bubble_ocr
from app.services.bubble_ocr import (
    build_bubble_crop,
    refine_ocr_with_bubbles,
    text_quality,
)


def _page(width=420, height=300):
    return np.full((height, width, 3), 255, dtype=np.uint8)


def _bubble(polygon, bubble_id="bub_000", kind="speech_bubble"):
    points = np.asarray(polygon, dtype=np.float64)
    x, y = points[:, 0].min(), points[:, 1].min()
    w = points[:, 0].max() - x
    h = points[:, 1].max() - y
    return {
        "bubble_id": bubble_id,
        "kind": kind,
        "bubble_type": kind,
        "polygon": points.tolist(),
        "bbox": [int(x), int(y), int(w), int(h)],
        "area": float(w * h),
        "source": "detected",
        "confidence": 0.9,
    }


def _region(region_id, polygon, text, confidence, orientation="horizontal"):
    points = np.asarray(polygon, dtype=np.float64)
    x, y = points[:, 0].min(), points[:, 1].min()
    w = points[:, 0].max() - x
    h = points[:, 1].max() - y
    return {
        "region_id": region_id,
        "text": text,
        "bbox": [int(x), int(y), int(w), int(h)],
        "polygon": points.tolist(),
        "confidence": confidence,
        "orientation": orientation,
        "language": "en",
        "status": "ok",
        "enabled": True,
        "preprocess_variant": "original",
    }


def _rect(x0, y0, x1, y1):
    return [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]


def test_build_bubble_crop_removes_outside_artwork_and_upscales():
    image = _page()
    # Artwork right outside the balloon must not leak into the crop.
    cv2.rectangle(image, (0, 0), (140, 300), (0, 0, 0), -1)
    cv2.ellipse(image, (280, 150), (90, 70), 0, 0, 360, (0, 0, 0), 3)
    bubble = _bubble(
        [
            [200, 90],
            [360, 90],
            [360, 210],
            [200, 210],
        ]
    )

    info = build_bubble_crop(image, bubble, target_short=256)

    assert info is not None
    crop = info["crop"]
    # 160x120 bubble is scaled up towards the target short side.
    assert min(crop.shape[:2]) >= 256
    assert info["scale"] > 1.0
    # The left edge is artwork in the page but balloon background in the crop.
    left = crop[:, :4]
    assert float(left.mean()) > 150.0


def test_bubble_crop_coordinate_mapping_round_trips_into_bubble():
    image = _page()
    cv2.ellipse(image, (210, 150), (100, 80), 0, 0, 360, (0, 0, 0), 3)
    bubble = _bubble(_rect(130, 80, 290, 220))

    info = build_bubble_crop(image, bubble)
    item = {
        "polygon": [[50, 50], [250, 50], [250, 120], [50, 120]],
        "text": "SHINGEN",
        "confidence": 0.99,
    }
    mapped = bubble_ocr._map_region(item, info, "bubble_upscale", "en")

    assert mapped is not None
    # Mapped coordinates must be back in original page space.
    assert mapped["bbox"][0] >= bubble["bbox"][0] - 2
    assert mapped["bbox"][1] >= bubble["bbox"][1] - 2
    assert mapped["bbox"][0] + mapped["bbox"][2] <= 292
    assert mapped["bbox"][1] + mapped["bbox"][3] <= 222


def test_dark_bubble_uses_inverted_variants():
    image = np.full((160, 160, 3), 20, dtype=np.uint8)
    cv2.ellipse(image, (80, 80), (60, 50), 0, 0, 360, (240, 240, 240), 3)
    bubble = _bubble(_rect(25, 35, 135, 125))

    info = build_bubble_crop(image, bubble)
    variants = bubble_ocr._bubble_variants(info["crop"], info["dark"])

    assert info["dark"] is True
    assert set(variants) == {
        "bubble_invert",
        "bubble_invert_contrast",
        "bubble_invert_binary",
    }
    # Inverted variant turns the dark background light for the recognizer.
    assert float(variants["bubble_invert"].mean()) > 150.0


def test_bubble_refinement_accepts_clear_improvement_and_keeps_region_id(monkeypatch):
    image = _page()
    cv2.ellipse(image, (210, 150), (100, 80), 0, 0, 360, (0, 0, 0), 3)
    bubble = _bubble(_rect(130, 80, 290, 220))
    region = _region("ocr_003", _rect(150, 110, 270, 150), "SAMAZANI", 0.42)

    info = build_bubble_crop(image, bubble)
    scale = info["scale"]
    x0, y0 = info["origin"]

    def page_to_crop(x, y):
        return [(x - x0) * scale, (y - y0) * scale]

    def fake_recognize(_image, _language):
        return [
            {
                "polygon": [
                    page_to_crop(150, 110),
                    page_to_crop(270, 110),
                    page_to_crop(270, 150),
                    page_to_crop(150, 150),
                ],
                "text": "SHINGEN",
                "confidence": 0.99,
            }
        ]

    monkeypatch.setattr(bubble_ocr, "recognize_image", fake_recognize)

    regions, warnings, diagnostics = refine_ocr_with_bubbles(
        image, [region], [bubble], "en"
    )

    assert regions[0]["region_id"] == "ocr_003"
    assert regions[0]["text"] == "SHINGEN"
    assert regions[0]["confidence"] > 0.42
    assert diagnostics["regions_updated"] == 1
    assert any("ocr_003" in warning for warning in warnings)


def test_bubble_refinement_rejects_noisy_short_result(monkeypatch):
    image = _page()
    cv2.ellipse(image, (210, 150), (100, 80), 0, 0, 360, (0, 0, 0), 3)
    bubble = _bubble(_rect(130, 80, 290, 220))
    region = _region("ocr_000", _rect(150, 110, 270, 150), "美味しい", 0.95)

    def fake_recognize(_image, _language):
        return [{"polygon": [[20, 20], [60, 20], [60, 60], [20, 60]], "text": "x", "confidence": 0.4}]

    monkeypatch.setattr(bubble_ocr, "recognize_image", fake_recognize)
    regions, _, diagnostics = refine_ocr_with_bubbles(
        image, [region], [bubble], "ja"
    )

    assert regions[0]["text"] == "美味しい"
    assert diagnostics["regions_updated"] == 0


def test_multi_line_bubble_keeps_one_region_per_line(monkeypatch):
    image = _page(800, 640)
    cv2.ellipse(image, (200, 160), (150, 110), 0, 0, 360, (0, 0, 0), 3)
    bubble = _bubble(_rect(50, 50, 350, 270))
    upper = _region("ocr_000", _rect(80, 90, 320, 150), "upper-old", 0.4)
    lower = _region("ocr_001", _rect(80, 170, 320, 230), "lower-old", 0.4)

    info = build_bubble_crop(image, bubble)
    scale = info["scale"]
    x0, y0 = info["origin"]

    def page_to_crop(x, y):
        return [(x - x0) * scale, (y - y0) * scale]

    def fake_recognize(_image, _language):
        upper_poly = [
            page_to_crop(90, 95),
            page_to_crop(310, 95),
            page_to_crop(310, 145),
            page_to_crop(90, 145),
        ]
        lower_poly = [
            page_to_crop(90, 175),
            page_to_crop(310, 175),
            page_to_crop(310, 225),
            page_to_crop(90, 225),
        ]
        return [
            {"polygon": upper_poly, "text": "upper-new", "confidence": 0.98},
            {"polygon": lower_poly, "text": "lower-new", "confidence": 0.98},
        ]

    monkeypatch.setattr(bubble_ocr, "recognize_image", fake_recognize)
    regions, _, _ = refine_ocr_with_bubbles(image, [upper, lower], [bubble], "en")

    by_id = {region["region_id"]: region for region in regions}
    assert by_id["ocr_000"]["text"] == "upper-new"
    assert by_id["ocr_001"]["text"] == "lower-new"


def test_overlapping_bubbles_do_not_duplicate_shared_regions(monkeypatch):
    image = _page(800, 640)
    outer = _bubble(_rect(60, 60, 460, 340), bubble_id="bub_outer")
    inner = _bubble(_rect(140, 120, 380, 280), bubble_id="bub_inner")
    region = _region("ocr_000", _rect(160, 140, 360, 200), "he", 0.5)

    def fake_recognize(_image, _language):
        return []

    monkeypatch.setattr(bubble_ocr, "recognize_image", fake_recognize)
    regions, warnings, diagnostics = refine_ocr_with_bubbles(
        image, [region], [outer, inner], "en"
    )

    assert len(regions) == 1
    assert diagnostics["bubbles_considered"] == 1
    assert diagnostics["regions_added"] == 0
    assert warnings == []


def test_refine_is_noop_without_speech_bubbles():
    image = _page()
    region = _region("ocr_000", _rect(50, 50, 150, 90), "hello", 0.9)
    bubble = _bubble(_rect(40, 40, 160, 100), kind="unknown")

    regions, warnings, diagnostics = refine_ocr_with_bubbles(
        image, [region], [bubble], "en"
    )

    assert regions == [region]
    assert warnings == []
    assert diagnostics["bubbles_considered"] == 0
    assert diagnostics["regions_updated"] == 0


def test_text_quality_penalises_punctuation_noise():
    assert text_quality("SHINGEN", "en") > text_quality("~~~~~", "ja")
    assert text_quality("食べさせて", "ja") > text_quality("---", "ja")
