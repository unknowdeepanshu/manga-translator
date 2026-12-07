import cv2
import numpy as np

from app.services.text_remover import (
    build_text_mask,
    compare_inpainting_methods,
    remove_text,
    scale_regions_to_image,
)


def _region(region_id, polygon):
    return {
        "region_id": region_id,
        "polygon": polygon,
        "enabled": True,
    }


def test_mask_contains_ink_not_the_entire_ocr_polygon():
    image = np.full((100, 140, 3), 255, dtype=np.uint8)
    cv2.putText(image, "A", (50, 65), cv2.FONT_HERSHEY_SIMPLEX, 1.2, (0, 0, 0), 2)
    region = _region("text", [[35, 25], [100, 25], [100, 75], [35, 75]])

    mask = build_text_mask(image, [region], expand_px=4)

    assert set(np.unique(mask)).issubset({0, 255})
    assert 0 < cv2.countNonZero(mask) < 0.3 * 65 * 50
    assert mask[55, 55] == 255
    assert mask[10, 10] == 0


def test_adaptive_expansion_is_capped_between_nearby_regions_and_outline_is_protected():
    image = np.full((100, 180, 3), 255, dtype=np.uint8)
    cv2.putText(image, "A", (45, 55), cv2.FONT_HERSHEY_SIMPLEX, 0.9, (0, 0, 0), 2)
    cv2.putText(image, "B", (105, 55), cv2.FONT_HERSHEY_SIMPLEX, 0.9, (0, 0, 0), 2)
    regions = [
        _region("left", [[25, 20], [70, 20], [70, 65], [25, 65]]),
        _region("right", [[80, 20], [125, 20], [125, 65], [80, 65]]),
    ]
    diagnostics = []
    boundary = [[20, 15], [145, 15], [145, 72], [20, 72]]

    mask = build_text_mask(
        image,
        regions,
        expand_px=12,
        protected_polygons=[boundary],
        diagnostics=diagnostics,
    )

    region_diagnostics = diagnostics[:2]
    assert all(item["max_expansion_px"] <= 5 for item in region_diagnostics)
    assert all(item["effective_expansion_px"] <= item["max_expansion_px"] for item in region_diagnostics)
    assert mask[15, 60] == 0


def test_nearby_black_artwork_reduces_expansion_and_is_not_removed():
    image = np.full((90, 110, 3), 255, dtype=np.uint8)
    cv2.putText(image, "A", (38, 55), cv2.FONT_HERSHEY_SIMPLEX, 0.9, (0, 0, 0), 2)
    cv2.line(image, (68, 28), (68, 62), (0, 0, 0), 2)
    diagnostics = []
    mask = build_text_mask(
        image,
        [_region("text", [[25, 20], [62, 20], [62, 65], [25, 65]])],
        expand_px=12,
        diagnostics=diagnostics,
    )
    assert diagnostics[0]["effective_expansion_px"] < 4
    assert np.all(mask[28:63, 67:70] == 0)


def test_coordinates_scale_to_original_image_dimensions():
    region = _region("ocr", [[10, 5], [30, 5], [30, 15], [10, 15]])
    scaled = scale_regions_to_image([region], 100, 50, 200, 150)
    assert scaled[0]["polygon"] == [[20.0, 15.0], [60.0, 15.0], [60.0, 45.0], [20.0, 45.0]]
    assert scaled[0]["bbox"] == [20, 15, 40, 30]


def test_large_and_small_text_masks_stay_inside_their_ocr_regions():
    cases = [
        (0.45, 1, [[45, 20], [90, 20], [90, 55], [45, 55]]),
        (1.25, 3, [[25, 15], [125, 15], [125, 85], [25, 85]]),
    ]
    for font_scale, thickness, polygon in cases:
        image = np.full((100, 160, 3), 255, dtype=np.uint8)
        cv2.putText(
            image,
            "A",
            (50, 60),
            cv2.FONT_HERSHEY_SIMPLEX,
            font_scale,
            (0, 0, 0),
            thickness,
        )
        mask = build_text_mask(
            image,
            [_region("text", polygon)],
            expand_px=4,
        )
        x, y, width, height = cv2.boundingRect(
            np.asarray(polygon, dtype=np.int32).reshape(-1, 1, 2)
        )
        assert cv2.countNonZero(mask) > 0
        assert cv2.countNonZero(mask) < width * height * 0.35
        assert cv2.countNonZero(mask[:y, :]) == 0


def test_empty_mask_preserves_original_and_inpainting_supports_both_opencv_methods():
    image = np.full((40, 40, 3), 220, dtype=np.uint8)
    original = image.copy()
    empty, warnings = remove_text(image, np.zeros((40, 40), np.uint8))
    assert np.array_equal(empty, original)
    assert warnings
    assert np.array_equal(image, original)

    cv2.putText(image, "X", (10, 28), cv2.FONT_HERSHEY_SIMPLEX, 0.7, (0, 0, 0), 2)
    mask = np.zeros((40, 40), dtype=np.uint8)
    cv2.rectangle(mask, (8, 12), (24, 31), 255, -1)
    for method in ("telea", "ns"):
        restored, _ = remove_text(image, mask, method=method, radius=3)
        assert restored.shape == image.shape
        assert np.array_equal(restored[0, 0], image[0, 0])
        assert np.array_equal(image[0, 0], np.array([220, 220, 220], dtype=np.uint8))


def test_mask_is_single_channel_same_size_and_white_removes():
    image = np.full((80, 120, 3), 255, dtype=np.uint8)
    cv2.putText(image, "AB", (30, 55), cv2.FONT_HERSHEY_SIMPLEX, 1.0, (0, 0, 0), 2)
    region = _region("text", [[20, 20], [100, 20], [100, 65], [20, 65]])
    diagnostics = []

    mask = build_text_mask(image, [region], diagnostics=diagnostics)

    assert mask.shape == image.shape[:2]
    assert mask.dtype == np.uint8
    assert set(np.unique(mask)).issubset({0, 255})
    assert diagnostics[0]["status"] == "processed"
    assert diagnostics[0]["mask_coverage"] < 0.35


def test_lama_unavailable_reports_actual_method_without_claiming_lama(monkeypatch):
    import app.services.text_remover as remover

    def _unavailable(_image, _mask):
        raise RuntimeError("model weights are not installed")

    monkeypatch.setattr(remover, "_lama_inpaint", _unavailable)
    image = np.full((60, 80, 3), 255, dtype=np.uint8)
    cv2.putText(image, "X", (30, 38), cv2.FONT_HERSHEY_SIMPLEX, 0.9, (0, 0, 0), 2)
    mask = np.zeros((60, 80), dtype=np.uint8)
    cv2.rectangle(mask, (25, 20), (48, 44), 255, -1)
    diagnostics = []

    restored, warnings = remove_text(
        image, mask, method="lama", diagnostics=diagnostics
    )

    method_entry = next(item for item in diagnostics if item.get("method"))
    assert restored.shape == image.shape
    assert method_entry["method"] == "telea"
    assert method_entry["requested_method"] == "lama"
    assert method_entry["method_status"] == "unavailable"
    assert method_entry["fallback_reason"]
    assert any("actual method used was OpenCV Telea" in warning for warning in warnings)


def test_inpainting_comparison_reports_lama_unavailable_and_scores_opencv(monkeypatch):
    import app.services.text_remover as remover

    def _unavailable(_image, _mask):
        raise RuntimeError("simple-lama-inpainting is not installed")

    monkeypatch.setattr(remover, "_lama_inpaint", _unavailable)
    image = np.full((60, 80, 3), 255, dtype=np.uint8)
    cv2.putText(image, "X", (30, 38), cv2.FONT_HERSHEY_SIMPLEX, 0.9, (0, 0, 0), 2)
    mask = np.zeros((60, 80), dtype=np.uint8)
    cv2.rectangle(mask, (25, 20), (48, 44), 255, -1)

    comparison, images = compare_inpainting_methods(image, mask, radius=3)

    by_method = {item["method"]: item for item in comparison}
    assert set(by_method) == {"telea", "ns", "lama"}
    assert by_method["telea"]["available"] is True
    assert by_method["ns"]["available"] is True
    assert by_method["telea"]["score"] is not None
    assert by_method["ns"]["score"] is not None
    assert by_method["lama"]["available"] is False
    assert by_method["lama"]["actual_method"] == "telea"
    assert by_method["lama"]["score"] is None
    assert by_method["lama"]["fallback_reason"]
    assert set(images) == {"telea", "ns"}


def test_inpainting_comparison_uses_real_lama_when_available(monkeypatch):
    import app.services.text_remover as remover

    def _fake_lama(image, _mask):
        restored = image.copy()
        restored[_mask > 0] = (180, 180, 180)
        return restored

    monkeypatch.setattr(remover, "_lama_inpaint", _fake_lama)
    image = np.full((40, 40, 3), 255, dtype=np.uint8)
    image[10:20, 10:20] = 0
    mask = np.zeros((40, 40), np.uint8)
    mask[10:20, 10:20] = 255

    comparison, images = compare_inpainting_methods(image, mask, radius=2)

    lama = next(item for item in comparison if item["method"] == "lama")
    assert lama["available"] is True
    assert lama["actual_method"] == "lama"
    assert lama["score"] is not None
    assert "lama" in images

