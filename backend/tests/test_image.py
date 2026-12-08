from io import BytesIO

from fastapi.testclient import TestClient
from PIL import Image

from app.main import app

client = TestClient(app)


def _png_bytes(w=80, h=120, color=(255, 255, 255)) -> bytes:
    buf = BytesIO()
    Image.new("RGB", (w, h), color).save(buf, format="PNG")
    return buf.getvalue()


def test_upload_and_preprocess():
    files = {"file": ("page.png", _png_bytes(), "image/png")}
    res = client.post("/api/v1/image/upload", files=files, data={"source_lang": "ja", "target_lang": "en"})
    assert res.status_code == 200, res.text
    image_id = res.json()["image_id"]
    assert res.json()["width"] == 80
    pre = client.post(
        "/api/v1/image/preprocess",
        json={"image_id": image_id, "options": {"grayscale": True, "contrast": 1.2}},
    )
    assert pre.status_code == 200, pre.text
    assert pre.json()["processed_url"].endswith("preprocessed.png")


def test_reject_bad_type():
    files = {"file": ("notes.txt", b"hello", "text/plain")}
    res = client.post("/api/v1/image/upload", files=files)
    assert res.status_code == 400


def test_auto_language_detection_updates_image_metadata(monkeypatch):
    def fake_recognize(_image, language):
        if language == "ko":
            return [{"text": "안녕하세요", "confidence": 0.9}]
        return []

    monkeypatch.setattr(
        "app.services.language_detection.recognize_image", fake_recognize
    )
    files = {"file": ("page.png", _png_bytes(), "image/png")}
    upload = client.post(
        "/api/v1/image/upload",
        files=files,
        data={"source_lang": "auto", "target_lang": "en"},
    )
    assert upload.status_code == 200, upload.text
    image_id = upload.json()["image_id"]

    try:
        response = client.post(
            "/api/v1/language/detect", json={"image_id": image_id}
        )
        assert response.status_code == 200, response.text
        assert response.json()["language"] == "ko"

        metadata = client.get(f"/api/v1/images/{image_id}")
        assert metadata.json()["source_lang"] == "ko"
    finally:
        client.delete(f"/api/v1/images/{image_id}")


def test_ocr_auto_uses_detected_language_and_regions(monkeypatch):
    detection = {
        "language": "ko",
        "confidence": 0.9,
        "candidates": [],
        "warnings": [],
        "elapsed_ms": 12.0,
        "regions": [
            {
                "polygon": [[10, 10], [30, 10], [30, 20], [10, 20]],
                "text": "안녕하세요",
                "confidence": 0.9,
            }
        ],
    }
    monkeypatch.setattr(
        "app.api.ocr.detect_language_for_image", lambda _image_id, _image: detection
    )
    files = {"file": ("page.png", _png_bytes(), "image/png")}
    upload = client.post(
        "/api/v1/image/upload",
        files=files,
        data={"source_lang": "auto", "target_lang": "en"},
    )
    assert upload.status_code == 200, upload.text
    image_id = upload.json()["image_id"]

    try:
        response = client.post(
            "/api/v1/ocr",
            json={
                "image_id": image_id,
                "language": "auto",
                "retry_low_confidence": False,
            },
        )
        assert response.status_code == 200, response.text
        assert response.json()["language"] == "ko"
        assert response.json()["regions"][0]["text"] == "안녕하세요"
    finally:
        client.delete(f"/api/v1/images/{image_id}")


def test_ocr_bubble_refinement_is_wired_and_reported(monkeypatch):
    def fake_recognize(_image, _language):
        return [
            {
                "polygon": [[10, 10], [70, 10], [70, 40], [10, 40]],
                "text": "OLD",
                "confidence": 0.4,
            }
        ]

    diagnostics = {
        "enabled": True,
        "language": "en",
        "bubbles_considered": 1,
        "bubbles_refined": 1,
        "regions_updated": 1,
        "regions_added": 0,
        "elapsed_ms": 1.0,
        "skipped_for_budget": False,
        "handled_region_ids": ["ocr_000"],
        "details": [],
    }

    def fake_refine(_image, regions, _bubbles, _language, _threshold):
        regions[0]["text"] = "NEW"
        regions[0]["confidence"] = 0.99
        return regions, [], diagnostics

    monkeypatch.setattr("app.api.ocr.recognize_image", fake_recognize)
    monkeypatch.setattr(
        "app.api.ocr.detect_bubbles", lambda _image, _regions: ([{"bubble_id": "bub_000"}], [])
    )
    monkeypatch.setattr("app.api.ocr.refine_ocr_with_bubbles", fake_refine)

    files = {"file": ("page.png", _png_bytes(), "image/png")}
    upload = client.post(
        "/api/v1/image/upload",
        files=files,
        data={"source_lang": "en", "target_lang": "en"},
    )
    assert upload.status_code == 200, upload.text
    image_id = upload.json()["image_id"]

    try:
        response = client.post(
            "/api/v1/ocr",
            json={"image_id": image_id, "language": "en"},
        )
        assert response.status_code == 200, response.text
        payload = response.json()
        assert payload["regions"][0]["text"] == "NEW"
        assert payload["bubble_refinement"] == diagnostics
    finally:
        client.delete(f"/api/v1/images/{image_id}")
