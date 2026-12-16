from __future__ import annotations

import json
from io import BytesIO

import cv2
import numpy as np
import pytest
from fastapi.testclient import TestClient
from PIL import Image

from app import config
from app.api import primary as primary_api
from app.core import concurrency
from app.main import app
from app.services import account_store as store


@pytest.fixture()
def client(tmp_path, monkeypatch):
    # Isolate the accounts DB: app startup now recovers pending jobs, which
    # must never run against (or be polluted by) the developer's real DB.
    monkeypatch.setattr(config, "ACCOUNTS_DB_PATH", tmp_path / "accounts.db")
    store.reset_connection_for_tests()
    with TestClient(app) as test_client:
        yield test_client
    store.reset_connection_for_tests()


def _png_bytes(w=120, h=160, color=(255, 255, 255)) -> bytes:
    buf = BytesIO()
    Image.new("RGB", (w, h), color).save(buf, format="PNG")
    return buf.getvalue()


def _text_page_bytes() -> bytes:
    image = np.full((160, 240, 3), 255, dtype=np.uint8)
    cv2.putText(
        image,
        "AB",
        (70, 95),
        cv2.FONT_HERSHEY_SIMPLEX,
        1.8,
        (0, 0, 0),
        4,
    )
    ok, encoded = cv2.imencode(".png", image)
    assert ok
    return encoded.tobytes()


def _upload(client: TestClient, data: bytes | None = None) -> str:
    files = {"file": ("page.png", data or _png_bytes(), "image/png")}
    response = client.post("/api/v1/image/upload", files=files)
    assert response.status_code == 200, response.text
    return response.json()["image_id"]


def test_primary_ocr_maps_regions_and_request_id(client, monkeypatch):
    def fake_run_ocr(options):
        return {
            "image_id": options.image_id,
            "image_width": 120,
            "image_height": 160,
            "language": "ja",
            "warnings": ["synthetic"],
            "regions": [
                {
                    "region_id": "ocr_000",
                    "text": "こんにちは",
                    "bbox": [10, 20, 60, 25],
                    "polygon": [[10, 20], [70, 20], [70, 45], [10, 45]],
                    "confidence": 0.93,
                    "orientation": "horizontal",
                    "region_type": "speech_bubble",
                    "enabled": True,
                }
            ],
        }

    monkeypatch.setattr(primary_api, "run_ocr", fake_run_ocr)

    files = {"file": ("page.png", _png_bytes(), "image/png")}
    response = client.post(
        "/api/v1/ocr/detect",
        files=files,
        data={"source_language": "ja", "target_language": "en"},
    )

    assert response.status_code == 200, response.text
    payload = response.json()
    assert response.headers["X-Request-ID"] == payload["request_id"]
    assert payload["success"] is True
    assert payload["image"] == {"width": 120, "height": 160, "url": payload["image_url"]}
    assert payload["source_language_code"] == "ja"
    region = payload["text_regions"][0]
    assert region["region_id"] == "ocr_000"
    assert region["original_text"] == "こんにちは"
    assert region["bbox"] == [10, 20, 60, 25]
    assert region["position"] == {"x": 10, "y": 20, "width": 60, "height": 25}
    assert region["region_type"] == "speech_bubble"
    assert region["reading_direction"] == "left-to-right"


def test_primary_text_removal_returns_cleaned_image(client, monkeypatch):
    monkeypatch.setattr(concurrency.config, "INPAINT_PROCESS_WORKERS", 0)
    image_id = _upload(client, _text_page_bytes())
    regions = [
        {
            "region_id": "ocr_000",
            "original_text": "AB",
            "bbox": [60, 65, 90, 40],
            "polygon": [[60, 65], [150, 65], [150, 105], [60, 105]],
        }
    ]

    response = client.post(
        "/api/v1/text-removal/apply",
        json={"image_id": image_id, "regions": regions, "method": "telea"},
    )

    assert response.status_code == 200, response.text
    payload = response.json()
    assert payload["success"] is True
    assert payload["status"] in {"completed", "completed_with_warnings", "preserved", "no_text_removed"}
    assert payload["cleaned_image_url"].endswith("primary_removed.png")
    assert payload["regions"][0]["region_id"] == "ocr_000"
    assert payload["image"]["width"] == 240
    assert payload["image"]["height"] == 160

    cleaned = client.get(payload["cleaned_image_url"])
    assert cleaned.status_code == 200
    assert cleaned.headers["content-type"].startswith("image/")


def test_primary_overlay_returns_css_without_rendering(client):
    response = client.post(
        "/api/v1/translation/overlay",
        json={
            "image_width": 800,
            "image_height": 1200,
            "source_language": "ja",
            "target_language": "en",
            "provider": "mock",
            "regions": [
                {
                    "region_id": "ocr_000",
                    "original_text": "こんにちは",
                    "bbox": [100, 120, 200, 80],
                    "region_type": "speech_bubble",
                    "orientation": "horizontal",
                },
                {
                    "region_id": "ocr_001",
                    "original_text": "さようなら",
                    "bbox": [400, 700, 220, 90],
                    "region_type": "floating_text",
                    "orientation": "vertical",
                },
            ],
        },
    )

    assert response.status_code == 200, response.text
    payload = response.json()
    assert payload["success"] is True
    assert payload["image"] == {"width": 800, "height": 1200, "url": None}
    assert payload["source_language"] == "Japanese"
    assert payload["target_language"] == "English"
    assert len(payload["text_regions"]) == 2

    for region in payload["text_regions"]:
        assert region["translated_text"].startswith("[EN]")
        assert region["position"]["width"] > 0
        assert region["style"]["position"] == "absolute"
        assert region["style"]["left"] == f"{region['position']['x']}px"
        assert region["style"]["top"] == f"{region['position']['y']}px"
        assert region["style"]["width"] == f"{region['position']['width']}px"
        assert region["style"]["height"] == f"{region['position']['height']}px"
        assert region["style"]["fontSize"].endswith("px")
        assert region["style"]["writingMode"] in {"horizontal-tb", "vertical-rl"}
        assert region["render"]["enabled"] is True
        assert region["render"]["minFontSize"] == 10
        assert region["render"]["maxFontSize"] == 22


def test_primary_overlay_honors_explicit_vertical_writing(client):
    response = client.post(
        "/api/v1/translation/overlay",
        json={
            "image_width": 400,
            "image_height": 400,
            "source_language": "ja",
            "target_language": "en",
            "provider": "mock",
            "writing_mode": "vertical",
            "regions": [
                {"region_id": "v1", "original_text": "こんにちは", "bbox": [20, 20, 80, 200]},
            ],
        },
    )

    assert response.status_code == 200, response.text
    region = response.json()["text_regions"][0]
    assert region["direction"] == "vertical"
    assert region["style"]["writingMode"] == "vertical-rl"


def test_primary_overlay_merges_overlapping_regions(client):
    response = client.post(
        "/api/v1/translation/overlay",
        json={
            "image_width": 600,
            "image_height": 600,
            "source_language": "ja",
            "target_language": "en",
            "provider": "mock",
            "regions": [
                {"region_id": "a", "original_text": "one", "bbox": [10, 10, 100, 50]},
                {"region_id": "b", "original_text": "two", "bbox": [12, 12, 100, 50]},
            ],
        },
    )

    assert response.status_code == 200, response.text
    payload = response.json()
    assert len(payload["text_regions"]) == 1
    merged = payload["text_regions"][0]
    assert merged["source_region_ids"] == ["a", "b"]


def test_primary_overlay_positions_never_overlap(client):
    response = client.post(
        "/api/v1/translation/overlay",
        json={
            "image_width": 600,
            "image_height": 600,
            "source_language": "ja",
            "target_language": "en",
            "provider": "mock",
            "regions": [
                {"region_id": "a", "original_text": "one", "bbox": [10, 10, 100, 50]},
                {"region_id": "b", "original_text": "two", "bbox": [105, 10, 100, 50]},
            ],
        },
    )

    assert response.status_code == 200, response.text
    positions = [region["position"] for region in response.json()["text_regions"]]
    assert len(positions) == 2
    for i, first in enumerate(positions):
        for second in positions[i + 1:]:
            assert not (
                first["x"] < second["x"] + second["width"]
                and second["x"] < first["x"] + first["width"]
                and first["y"] < second["y"] + second["height"]
                and second["y"] < first["y"] + first["height"]
            )


def test_primary_errors_keep_detail_and_request_id(client):
    response = client.post(
        "/api/v1/translation/overlay",
        json={"regions": []},
        headers={"X-Request-ID": "client-request-123"},
    )
    assert response.status_code == 422
    payload = response.json()
    assert payload["success"] is False
    assert payload["request_id"] == "client-request-123"
    assert payload["request_id"] == response.headers["X-Request-ID"]
    assert payload["error"]["code"]
    assert "detail" in payload


def test_primary_endpoints_share_stored_ocr_results(client, monkeypatch):
    monkeypatch.setattr(concurrency.config, "INPAINT_PROCESS_WORKERS", 0)

    def fake_run_ocr(options):
        return {
            "image_id": options.image_id,
            "image_width": 240,
            "image_height": 160,
            "language": "ja",
            "warnings": [],
            "regions": [
                {
                    "region_id": "ocr_000",
                    "text": "AB",
                    "bbox": [60, 65, 90, 40],
                    "polygon": [[60, 65], [150, 65], [150, 105], [60, 105]],
                    "confidence": 0.9,
                    "orientation": "horizontal",
                    "region_type": "floating_text",
                    "enabled": True,
                }
            ],
        }

    monkeypatch.setattr(primary_api, "run_ocr", fake_run_ocr)

    upload = client.post(
        "/api/v1/image/upload",
        files={"file": ("page.png", _text_page_bytes(), "image/png")},
    )
    image_id = upload.json()["image_id"]

    ocr = client.post("/api/v1/ocr/detect", json={"image_id": image_id})
    assert ocr.status_code == 200, ocr.text
    assert ocr.json()["text_regions"][0]["region_type"] == "floating_text"

    removal = client.post("/api/v1/text-removal/apply", json={"image_id": image_id})
    assert removal.status_code == 200, removal.text
    assert removal.json()["regions"][0]["region_id"] == "ocr_000"

    overlay = client.post(
        "/api/v1/translation/overlay",
        json={"image_id": image_id, "target_language": "en", "provider": "mock"},
    )
    assert overlay.status_code == 200, overlay.text
    payload = overlay.json()
    assert payload["source_language"] == "Japanese"
    assert payload["text_regions"][0]["original_text"] == "AB"
    assert payload["text_regions"][0]["translated_text"].startswith("[EN]")


def test_primary_multipart_region_json_is_accepted(client, monkeypatch):
    monkeypatch.setattr(concurrency.config, "INPAINT_PROCESS_WORKERS", 0)
    regions = [
        {
            "region_id": "r1",
            "original_text": "AB",
            "bbox": [10, 10, 40, 30],
        }
    ]
    files = {"file": ("page.png", _png_bytes(), "image/png")}
    response = client.post(
        "/api/v1/text-removal/apply",
        files=files,
        data={"regions": json.dumps(regions)},
    )
    assert response.status_code == 200, response.text
    assert response.json()["regions"][0]["region_id"] == "r1"
