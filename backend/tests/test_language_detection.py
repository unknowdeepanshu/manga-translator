import pytest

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
