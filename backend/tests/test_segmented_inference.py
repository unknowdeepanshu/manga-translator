from __future__ import annotations

import cv2
import numpy as np
import pytest

from app.services import segmented_inference
from tests.manga_text_proposer import propose_text_regions
from app.services.image_segments import plan_vertical_segments
from app.services.segmented_inference import (
    SegmentationError,
    detect_image_segmented,
    recognize_image_segmented,
)


def _tall_image(width: int = 900, height: int = 16000) -> np.ndarray:
    # float32 keeps exact row numbers above 255 so the fake engine can tell
    # which segment crop it received.
    image = np.zeros((height, width, 3), dtype=np.float32)
    image[:, :, 0] = np.arange(height, dtype=np.float32)[:, None]
    return image


def test_segmented_recognize_runs_each_segment_once_and_remaps(monkeypatch):
    calls: list[int] = []

    def fake_recognize(crop, _language):
        offset = int(crop[0, 0, 0])
        calls.append(offset)
        return [
            {
                "polygon": [[10, 5], [110, 5], [110, 25], [10, 25]],
                "text": f"row-{offset}",
                "confidence": 0.9,
            }
        ]

    monkeypatch.setattr(segmented_inference, "recognize_image", fake_recognize)

    image = _tall_image()
    regions, metadata = recognize_image_segmented(image, "ja")
    segments = plan_vertical_segments(900, 16000)

    assert calls == [segment.y for segment in segments]
    assert metadata["applied"] is True
    assert metadata["count"] == 5
    assert [region["bbox"] for region in regions] == [
        [10, segment.y + 5, 100, 20] for segment in segments
    ]
    assert [region["text"] for region in regions] == [
        f"row-{segment.y}" for segment in segments
    ]
    assert metadata["merge"]["source_region_count"] == 5
    assert metadata["merge"]["merged_region_count"] == 5


def test_segmented_recognize_dedupes_regions_in_the_overlap(monkeypatch):
    def fake_recognize(crop, _language):
        offset = int(crop[0, 0, 0])
        # Both segment 0 and segment 1 are told they saw the same page region.
        global_y = 2600
        return [
            {
                "polygon": [
                    [100, global_y - offset],
                    [200, global_y - offset],
                    [200, global_y + 80 - offset],
                    [100, global_y + 80 - offset],
                ],
                "text": "hello",
                "confidence": 0.9,
            }
        ]

    monkeypatch.setattr(segmented_inference, "recognize_image", fake_recognize)

    regions, metadata = recognize_image_segmented(_tall_image(height=8000), "ja")

    # Every segment reports the same global box; overlaps must collapse it.
    assert len(regions) == 1
    assert regions[0]["bbox"] == [100, 2600, 100, 80]
    assert metadata["merge"]["duplicates_removed"] >= 1


def test_segmented_recognize_keeps_small_page_on_one_engine_call(monkeypatch):
    calls: list[tuple[int, int]] = []

    def fake_recognize(crop, _language):
        calls.append(crop.shape[:2])
        return [{"polygon": [[1, 1], [11, 1], [11, 11], [1, 11]], "text": "x", "confidence": 1.0}]

    monkeypatch.setattr(segmented_inference, "recognize_image", fake_recognize)

    regions, metadata = recognize_image_segmented(_tall_image(height=3000), "ja")

    assert calls == [(3000, 900)]
    assert metadata["applied"] is False
    assert metadata["count"] == 1
    assert len(regions) == 1


def test_segmented_recognize_keeps_segment_order_with_concurrency(monkeypatch):
    def fake_recognize(crop, _language):
        offset = int(crop[0, 0, 0])
        return [
            {
                "polygon": [[10, 5], [110, 5], [110, 25], [10, 25]],
                "text": f"row-{offset}",
                "confidence": 0.9,
            }
        ]

    monkeypatch.setattr(segmented_inference, "recognize_image", fake_recognize)

    regions, metadata = recognize_image_segmented(
        _tall_image(), "ja", concurrency=3
    )
    segments = plan_vertical_segments(900, 16000)

    assert metadata["merge"]["source_region_count"] == len(segments)
    assert [region["bbox"][1] for region in regions] == [
        segment.y + 5 for segment in segments
    ]
    assert [region["text"] for region in regions] == [
        f"row-{segment.y}" for segment in segments
    ]


def test_segmented_recognize_fails_explicitly_and_never_returns_partial(monkeypatch):
    def fake_recognize(crop, _language):
        offset = int(crop[0, 0, 0])
        if offset > 0:
            raise RuntimeError("engine crashed")
        return [{"polygon": [[1, 1], [11, 1], [11, 11], [1, 11]], "text": "x", "confidence": 1.0}]

    monkeypatch.setattr(segmented_inference, "recognize_image", fake_recognize)

    with pytest.raises(SegmentationError, match="segment 1"):
        recognize_image_segmented(_tall_image(), "ja")


def test_segmented_detection_merges_geometry_in_original_coordinates(monkeypatch):
    def fake_detect(crop):
        offset = int(crop[0, 0, 0])
        return [
            {
                "polygon": [
                    [20, 10],
                    [120, 10],
                    [120, 40],
                    [20, 40],
                ],
                "confidence": 0.8,
            }
        ]

    monkeypatch.setattr(segmented_inference, "detect_image", fake_detect)

    regions, metadata = detect_image_segmented(_tall_image(height=8000))
    segments = plan_vertical_segments(900, 8000)

    assert metadata["applied"] is True
    assert [region["bbox"] for region in regions] == [
        [20, segment.y + 10, 100, 30] for segment in segments
    ]


def test_detection_stitches_glyph_column_across_a_segment_cut():
    image = np.full((8000, 900, 3), 255, dtype=np.uint8)
    # A vertical text column crosses segment 0's bottom edge (2934 px).
    for y in range(2780, 3080, 24):
        cv2.rectangle(image, (400, y), (440, y + 18), (0, 0, 0), -1)
    # An independent column entirely inside segment 1.
    for y in range(4000, 4200, 24):
        cv2.rectangle(image, (200, y), (240, y + 18), (0, 0, 0), -1)

    regions, metadata = detect_image_segmented(
        image, detector=propose_text_regions
    )

    assert metadata["merge"]["merged_region_count"] == 2
    assert metadata["merge"]["duplicates_removed"] == 1
    boxes = [region["bbox"] for region in regions]
    # The crossing column is present exactly once, at its full height.
    assert [387, 2778, 68, 312] in boxes
    assert sum(1 for box in boxes if 2770 <= box[1] <= 2790) == 1
    assert boxes == sorted(boxes, key=lambda box: (box[1], box[0]))


def test_segmented_image_width_warning_does_not_resize_the_page(monkeypatch):
    monkeypatch.setattr(
        segmented_inference,
        "recognize_image",
        lambda _crop, _language: [],
    )

    _regions, metadata = recognize_image_segmented(
        _tall_image(width=5000, height=100), "ja", max_side=4000
    )

    assert metadata["original"] == {"width": 5000, "height": 100}
    assert any("width 5000px" in warning for warning in metadata["warnings"])
