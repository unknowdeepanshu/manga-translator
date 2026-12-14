import numpy as np
import pytest

from app.services.image_segments import plan_vertical_segments
from app.services.language_detection import detect_image_language


def test_detect_image_language_prefers_matching_script(monkeypatch):
    def fake_recognize(_image, language):
        if language == "ko":
            return [{"text": "안녕하세요", "confidence": 0.9}]
        return [{"text": "hello", "confidence": 0.9}]

    monkeypatch.setattr(
        "app.services.language_detection.recognize_image", fake_recognize
    )

    result = detect_image_language(object())

    assert result["language"] == "ko"
    assert result["regions"][0]["text"] == "안녕하세요"
    assert result["candidates"][0]["language"] == "ko"


def test_detect_image_language_requires_recognizable_text(monkeypatch):
    monkeypatch.setattr(
        "app.services.language_detection.recognize_image", lambda _image, _language: []
    )

    with pytest.raises(ValueError, match="No readable text"):
        detect_image_language(object())


def test_detect_image_language_merges_tall_page_segments(monkeypatch):
    height = 8000
    image = np.zeros((height, 900, 3), dtype=np.float32)
    image[:, :, 0] = np.arange(height, dtype=np.float32)[:, None]

    def fake_recognize(crop, _language):
        return [
            {
                "polygon": [[10, 5], [110, 5], [110, 25], [10, 25]],
                "text": "안녕하세요",
                "confidence": 0.9,
            }
        ]

    monkeypatch.setattr(
        "app.services.language_detection.recognize_image", fake_recognize
    )

    result = detect_image_language(image)
    segments = plan_vertical_segments(900, height)

    assert result["language"] == "ko"
    assert result["regions_complete"] is True
    assert result["segmentation"]["applied"] is True
    assert result["segmentation"]["count"] == len(segments)
    assert [region["bbox"][1] for region in result["regions"]] == [
        segment.y + 5 for segment in segments
    ]
