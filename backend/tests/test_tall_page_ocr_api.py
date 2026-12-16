from __future__ import annotations

from io import BytesIO

import pytest
from fastapi.testclient import TestClient
from PIL import Image

from app import config
from app.api import ocr as ocr_api
from app.main import app
from app.services import account_store as store
from app.services.segmented_inference import SegmentationError


@pytest.fixture()
def client(tmp_path, monkeypatch):
    # Isolate the accounts DB: app startup recovers pending jobs, which must
    # never run against (or be polluted by) the developer's real DB.
    monkeypatch.setattr(config, "ACCOUNTS_DB_PATH", tmp_path / "accounts.db")
    store.reset_connection_for_tests()
    with TestClient(app) as test_client:
        yield test_client
    store.reset_connection_for_tests()


def _tall_png_bytes(width: int = 900, height: int = 16000) -> bytes:
    buffer = BytesIO()
    Image.new("RGB", (width, height), (255, 255, 255)).save(buffer, format="PNG")
    return buffer.getvalue()


def _upload(client: TestClient, data: bytes) -> str:
    response = client.post(
        "/api/v1/image/upload", files={"file": ("webtoon.png", data, "image/png")}
    )
    assert response.status_code == 200, response.text
    return response.json()["image_id"]


def test_ocr_endpoint_keeps_original_size_and_exposes_segmentation(
    client, monkeypatch
):
    def fake_segmented(_image, _language, **_kwargs):
        return (
            [
                {
                    "region_id": "ocr_000",
                    "text": "upper",
                    "bbox": [100, 100, 200, 60],
                    "polygon": [[100, 100], [300, 100], [300, 160], [100, 160]],
                    "confidence": 0.9,
                    "orientation": "horizontal",
                    "language": "ja",
                    "status": "ok",
                    "enabled": True,
                },
                {
                    "region_id": "ocr_001",
                    "text": "lower",
                    "bbox": [120, 15100, 220, 60],
                    "polygon": [
                        [120, 15100],
                        [340, 15100],
                        [340, 15160],
                        [120, 15160],
                    ],
                    "confidence": 0.9,
                    "orientation": "horizontal",
                    "language": "ja",
                    "status": "ok",
                    "enabled": True,
                },
            ],
            {
                "enabled": True,
                "applied": True,
                "max_side": 4000,
                "overlap": 400,
                "count": 5,
                "original": {"width": 900, "height": 16000},
                "segments": [],
                "merge": {
                    "segment_count": 5,
                    "source_region_count": 2,
                    "merged_region_count": 2,
                    "duplicates_removed": 0,
                    "stitched_regions": 0,
                },
                "warnings": ["synthetic segmentation warning"],
            },
        )

    monkeypatch.setattr(ocr_api, "recognize_image_segmented", fake_segmented)
    monkeypatch.setattr(ocr_api, "detect_bubbles", lambda *_args, **_kwargs: ([], []))

    image_id = _upload(client, _tall_png_bytes())
    response = client.post(
        "/api/v1/ocr", json={"image_id": image_id, "language": "ja"}
    )

    assert response.status_code == 200, response.text
    payload = response.json()
    assert payload["image_width"] == 900
    assert payload["image_height"] == 16000
    assert payload["coordinate_space"] == "original"
    assert [region["bbox"] for region in payload["regions"]] == [
        [100, 100, 200, 60],
        [120, 15100, 220, 60],
    ]
    assert payload["segmentation"]["applied"] is True
    assert payload["segmentation"]["count"] == 5
    assert "synthetic segmentation warning" in payload["warnings"]


def test_ocr_auto_tall_page_runs_one_full_segmented_pass(client, monkeypatch):
    detection = {
        "language": "en",
        "warnings": ["language probe warning"],
        "regions_complete": False,
        "regions": [],
        "segmentation": {
            "applied": True,
            "count": 3,
            "segments_probed": [0, 1, 2],
        },
    }
    calls: list[str] = []

    def fake_segmented(_image, language, **_kwargs):
        calls.append(language)
        return [], {
            "enabled": True,
            "applied": True,
            "count": 3,
            "original": {"width": 900, "height": 8000},
            "segments": [],
            "warnings": [],
        }

    monkeypatch.setattr(
        ocr_api, "detect_language_for_image", lambda *_args: detection
    )
    monkeypatch.setattr(ocr_api, "recognize_image_segmented", fake_segmented)
    monkeypatch.setattr(ocr_api, "detect_bubbles", lambda *_args, **_kwargs: ([], []))

    image_id = _upload(client, _tall_png_bytes(height=8000))
    response = client.post(
        "/api/v1/ocr", json={"image_id": image_id, "language": "auto"}
    )

    assert response.status_code == 200, response.text
    payload = response.json()
    assert calls == ["en"]
    assert payload["language"] == "en"
    assert payload["segmentation"]["count"] == 3
    assert "language probe warning" in payload["warnings"]


def test_ocr_endpoint_fails_instead_of_returning_a_partial_page(client, monkeypatch):
    def fake_segmented(_image, _language, **_kwargs):
        raise SegmentationError("OCR failed on segment 3")

    monkeypatch.setattr(ocr_api, "recognize_image_segmented", fake_segmented)

    image_id = _upload(client, _tall_png_bytes(height=5000))
    response = client.post(
        "/api/v1/ocr", json={"image_id": image_id, "language": "ja"}
    )

    assert response.status_code == 500
    assert "segment 3" in response.json()["detail"]
