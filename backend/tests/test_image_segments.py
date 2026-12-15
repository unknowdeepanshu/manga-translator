from __future__ import annotations

import numpy as np
import pytest

from app.services.image_segments import (
    merge_segment_bubbles,
    merge_segment_images,
    merge_segment_regions,
    plan_vertical_segments,
    segment_slice,
)


def _polygon(x: int, y: int, width: int, height: int) -> list[list[float]]:
    return [
        [x, y],
        [x + width, y],
        [x + width, y + height],
        [x, y + height],
    ]


def _region(
    x: int,
    y: int,
    width: int,
    height: int,
    text: str,
    *,
    confidence: float = 0.9,
    region_id: str | None = None,
) -> dict:
    return {
        "polygon": _polygon(x, y, width, height),
        "text": text,
        "confidence": confidence,
        "region_id": region_id,
    }


def test_plan_splits_tall_pages_and_preserves_original_width():
    for height, expected_count in ((16000, 5), (8000, 3), (3000, 1)):
        segments = plan_vertical_segments(900, height)

        assert len(segments) == expected_count
        assert segments[0].y == 0
        assert segments[-1].bottom == height
        assert all(segment.x == 0 and segment.width == 900 for segment in segments)
        assert all(segment.height <= 4000 for segment in segments)
        for index, segment in enumerate(segments):
            assert segment.index == index
            if index:
                assert segment.y <= segments[index - 1].bottom
                assert segments[index - 1].bottom - segment.y >= 1


def test_plan_keeps_small_pages_whole_and_can_be_disabled():
    assert len(plan_vertical_segments(900, 4000)) == 1
    assert len(plan_vertical_segments(900, 4000, enabled=False)) == 1
    assert len(plan_vertical_segments(900, 16000, enabled=False)) == 1
    assert plan_vertical_segments(900, 16000, enabled=False)[0].height == 16000


def test_segment_slice_matches_plan_coordinates():
    image = np.zeros((8000, 900, 3), dtype=np.uint8)
    segments = plan_vertical_segments(900, 8000)
    image[segments[1].y : segments[1].y + 27] = 255

    crop = segment_slice(image, segments[1])
    assert crop.shape[:2] == (segments[1].height, 900)
    assert int(crop[0, 0, 0]) == 255


def test_merge_dedupes_same_region_seen_by_two_overlapping_segments():
    segments = plan_vertical_segments(900, 8000)
    per_segment = [
        [_region(100, 2600, 100, 100, "hello", region_id="upper")],
        [_region(100, 67, 100, 100, "hello", region_id="lower")],
        [],
    ]

    merged, report = merge_segment_regions(
        per_segment, segments, image_width=900, image_height=8000
    )

    assert len(merged) == 1
    assert merged[0]["bbox"] == [100, 2600, 100, 100]
    assert merged[0]["text"] == "hello"
    assert report["duplicates_removed"] == 1
    assert report["stitched_regions"] == 0
    assert merged[0]["source_segments"] == [0, 1]


def test_merge_stitches_text_block_clipped_by_both_segments():
    segments = plan_vertical_segments(900, 8000)
    per_segment = [
        [_region(300, 2400, 200, 534, "first", region_id="upper")],
        [_region(300, 0, 200, 667, "second", confidence=0.85, region_id="lower")],
        [],
    ]

    merged, report = merge_segment_regions(
        per_segment, segments, image_width=900, image_height=8000
    )

    assert len(merged) == 1
    assert report["stitched_regions"] == 1
    assert merged[0]["segmentation_stitched"] is True
    assert merged[0]["bbox"] == [300, 2400, 200, (segments[1].y + 667) - 2400]
    assert merged[0]["text"] == "first second"


def test_merge_prefers_complete_geometry_over_a_clipped_copy():
    segments = plan_vertical_segments(900, 8000)
    per_segment = [
        [
            _region(
                120,
                2834,
                160,
                100,
                "partial",
                confidence=0.99,
                region_id="a",
            )
        ],
        [_region(120, 167, 160, 234, "complete", confidence=0.7, region_id="b")],
        [],
    ]

    merged, _report = merge_segment_regions(
        per_segment, segments, image_width=900, image_height=8000
    )

    assert len(merged) == 1
    assert merged[0]["bbox"] == [120, segments[1].y + 167, 160, 234]
    assert merged[0]["text"] == "complete"


def test_merge_does_not_treat_a_small_line_inside_a_wide_box_as_a_duplicate():
    segments = plan_vertical_segments(900, 8000)
    per_segment = [
        [_region(100, 2500, 400, 300, "wide", region_id="wide")],
        [_region(150, 67, 80, 40, "small", region_id="small")],
        [],
    ]

    merged, _report = merge_segment_regions(
        per_segment, segments, image_width=900, image_height=8000
    )

    assert len(merged) == 2
    assert {region["text"] for region in merged} == {"wide", "small"}


def test_merge_bubbles_dedupes_overlap_and_renumbers():
    segments = plan_vertical_segments(900, 8000)
    bubble = {
        "polygon": _polygon(200, 2600, 300, 260),
        "bbox": [200, 2600, 300, 260],
        "kind": "speech_bubble",
        "bubble_type": "speech_bubble",
        "confidence": 0.8,
        "area": 300 * 260,
    }
    per_segment = [
        [{**bubble, "bubble_id": "bub_upper"}],
        [
            {
                **bubble,
                "polygon": _polygon(200, 67, 300, 260),
                "bbox": [200, 67, 300, 260],
                "bubble_id": "bub_lower",
                "confidence": 0.9,
            }
        ],
        [],
    ]

    merged, report = merge_segment_bubbles(
        per_segment, segments, image_width=900, image_height=8000
    )

    assert len(merged) == 1
    assert merged[0]["bubble_id"] == "bub_000"
    assert merged[0]["bbox"] == [200, 2600, 300, (segments[1].y + 67 + 260) - 2600]
    assert report["duplicates_removed"] == 1


def test_merge_segment_images_returns_one_original_size_image():
    segments = plan_vertical_segments(900, 8000)
    images = []
    for index, segment in enumerate(segments):
        image = np.full((segment.height, segment.width, 3), index + 1, dtype=np.uint8)
        images.append(image)

    merged = merge_segment_images(segments, images)

    assert merged.shape == (8000, 900, 3)
    boundary = (segments[0].bottom + segments[1].y) // 2
    assert int(merged[0, 0, 0]) == 1
    assert int(merged[boundary - 1, 0, 0]) == 1
    assert int(merged[boundary, 0, 0]) == 2
    assert int(merged[-1, 0, 0]) == len(segments)


def test_merge_segment_images_rejects_wrong_sizes():
    segments = plan_vertical_segments(900, 8000)
    with pytest.raises(ValueError, match="expected"):
        merge_segment_images(
            segments,
            [np.zeros((10, 10, 3), dtype=np.uint8) for _ in segments],
            expected_size=(8000, 900),
        )
