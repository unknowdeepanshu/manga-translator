"""Integrity tests for the account job pipeline.

Covers the five regression areas:
A. normal image: complete OCR/bubble metadata reaches the extension;
B. tall images: overlapping tiles, original coordinates, removal + render;
C. non-speech text: kept by default, filtered only when explicitly requested;
D. 35-image batch: bounded concurrency, order, isolation, refund;
E. frontend compatibility: legacy region keys are still present.
"""

from __future__ import annotations

import threading
import time
from io import BytesIO

import numpy as np
import pytest
from fastapi.testclient import TestClient
from PIL import Image

from app import config
from app.api import accounts as accounts_api
from app.api import bubbles as bubbles_api
from app.api import processing as processing_api
from app.main import app
from app.services import account_store as store
from app.services import image_segments, segmented_inference
from app.services.image_segments import plan_vertical_segments
from app.services.region_normalization import normalized_region_metadata
from app.services.segmented_inference import detect_bubbles_segmented
from app.services.text_remover import build_text_mask, remove_text
from app.services.text_renderer import render_translations
from app.storage.local_storage import store as file_store


def _png_bytes(w: int = 120, h: int = 160) -> bytes:
    buf = BytesIO()
    Image.new("RGB", (w, h), (255, 255, 255)).save(buf, format="PNG")
    return buf.getvalue()


@pytest.fixture()
def client(tmp_path, monkeypatch):
    monkeypatch.setattr(config, "ACCOUNTS_DB_PATH", tmp_path / "accounts.db")
    monkeypatch.setattr(config, "SIGNUP_CREDITS", 1000)
    monkeypatch.setattr(config, "COST_PER_IMAGE", 10)
    store.reset_connection_for_tests()
    with TestClient(app) as test_client:
        yield test_client
    store.reset_connection_for_tests()


def _register(client: TestClient, email: str = "batch@example.com") -> dict:
    res = client.post(
        "/api/v1/auth/register", json={"email": email, "password": "password123"}
    )
    assert res.status_code == 200, res.text
    return res.json()


def _auth(token: str) -> dict:
    return {"Authorization": f"Bearer {token}"}


def _upload_image(client: TestClient) -> str:
    res = client.post(
        "/api/v1/image/upload",
        files={"file": ("page.png", _png_bytes(), "image/png")},
        data={"source_lang": "ja", "target_lang": "en"},
    )
    assert res.status_code == 200, res.text
    return res.json()["image_id"]


# --- A: complete metadata on a normal image -----------------------------------


def test_build_regions_preserves_complete_metadata(client):
    image_id = _upload_image(client)
    file_store.save_json(
        image_id,
        "ocr.json",
        {
            "image_width": 120,
            "image_height": 160,
            "coordinate_space": "original",
            "language": "ja",
            "regions": [
                {
                    "region_id": "ocr_000",
                    "text": "こんにちは",
                    "bbox": [10, 20, 100, 40],
                    "polygon": [[10, 20], [110, 20], [110, 60], [10, 60]],
                    "confidence": 0.91,
                    "orientation": "vertical",
                    "region_type": "speech_bubble",
                    "bubble_id": "bub_000",
                    "bubble_type": "speech_bubble",
                    "enabled": True,
                },
                {
                    "region_id": "ocr_001",
                    "text": "ドン",
                    "bbox": [10, 100, 40, 30],
                    "confidence": 0.4,
                    "region_type": "sound_effect",
                    "enabled": False,
                },
            ],
        },
    )
    file_store.save_json(
        image_id,
        "translation.json",
        {"lines": [{"region_id": "ocr_000", "translated_text": "Hello"}]},
    )

    regions = accounts_api._build_regions(image_id)
    assert len(regions) == 2  # disabled regions are preserved, not dropped

    first = regions[0]
    for legacy_key in (
        "id",
        "text",
        "original_text",
        "x",
        "y",
        "width",
        "height",
        "font_size",
    ):
        assert legacy_key in first
    assert first["id"] == "ocr_000"
    assert first["text"] == "Hello"
    assert first["original_text"] == "こんにちは"
    assert (first["x"], first["y"], first["width"], first["height"]) == (
        10,
        20,
        100,
        40,
    )
    assert first["polygon"] == [[10, 20], [110, 20], [110, 60], [10, 60]]
    assert first["bbox"] == [10, 20, 100, 40]
    assert first["confidence"] == pytest.approx(0.91)
    assert first["region_type"] == "speech_bubble"
    assert first["bubble_id"] == "bub_000"
    assert first["orientation"] == "vertical"
    assert first["reading_direction"] == "right-to-left"
    assert first["source_language_code"] == "ja"
    assert first["enabled"] is True

    second = regions[1]
    assert second["enabled"] is False
    assert second["region_type"] == "sound_effect"


def test_normalized_metadata_keeps_original_coordinate_space():
    region = {
        "region_id": "r1",
        "text": "x",
        "bbox": [0, 5000, 100, 40],
        "polygon": [[0, 5000], [100, 5000], [100, 5040], [0, 5040]],
        "confidence": 0.8,
    }
    meta = normalized_region_metadata(region, source_language="ja")
    assert meta is not None
    assert meta["y"] == 5000
    assert meta["polygon"][0] == [0.0, 5000.0]


# --- B: tall images ------------------------------------------------------------


def test_minimum_overlap_is_in_the_requested_range():
    segments = plan_vertical_segments(900, 16000)
    assert len(segments) > 1
    for index in range(1, len(segments)):
        overlap = segments[index - 1].bottom - segments[index].y
        assert 200 <= overlap <= 300
    assert segments[0].y == 0 and segments[-1].bottom == 16000
    assert all(segment.width == 900 for segment in segments)


def test_twenty_thousand_pixel_page_is_tiled_without_resizing():
    width, height = 1200, 20000
    segments = plan_vertical_segments(width, height)

    assert len(segments) > 1
    assert segments[0].y == 0 and segments[-1].bottom == height
    assert all(segment.width == width for segment in segments)
    assert all(segment.height <= config.MAX_PROCESSING_SIDE for segment in segments)
    for index in range(1, len(segments)):
        overlap = segments[index - 1].bottom - segments[index].y
        assert 200 <= overlap <= 300
    # Original long dimension is never shrunk.
    assert max(segment.bottom for segment in segments) == height


def test_bubble_detection_is_tiled_and_returns_original_coordinates(monkeypatch):
    image = np.zeros((16000, 900, 3), dtype=np.uint8)
    calls: list[tuple[int, int]] = []

    def fake_detector(crop, regions):
        calls.append(crop.shape[:2])
        return (
            [
                {
                    "polygon": [[10, 10], [110, 10], [110, 60], [10, 60]],
                    "bbox": [10, 10, 100, 50],
                    "kind": "speech_bubble",
                    "bubble_type": "speech_bubble",
                    "confidence": 0.9,
                }
            ],
            [],
        )

    bubbles, warnings = detect_bubbles_segmented(
        image, [], detector=fake_detector
    )
    segments = plan_vertical_segments(900, 16000)

    assert len(calls) == len(segments) > 1
    assert all(height <= config.MAX_PROCESSING_SIDE for height, _ in calls)
    assert len(bubbles) == len(segments)
    for bubble, segment in zip(bubbles, segments):
        assert bubble["bbox"][1] == segment.y + 10
        assert bubble["bbox"][0] == 10
        assert bubble["bubble_id"].startswith("bub_")
    assert not any("No enclosed" in warning for warning in warnings)


def test_text_removal_supports_a_tall_page():
    height, width = 9000, 900
    image = np.full((height, width, 3), 255, dtype=np.uint8)
    image[4500:4530, 100:400] = 0
    regions = [
        {
            "region_id": "r1",
            "bbox": [100, 4500, 300, 30],
            "polygon": [[100, 4500], [400, 4500], [400, 4530], [100, 4530]],
            "enabled": True,
        }
    ]

    mask = build_text_mask(image, regions, expand_px=2)
    restored, warnings = remove_text(image, mask)
    assert restored.shape == image.shape
    assert mask.shape == (height, width)
    assert int(mask.sum()) > 0


def test_rendering_supports_a_tall_page():
    height, width = 9000, 900
    image = np.full((height, width, 3), 255, dtype=np.uint8)
    regions = [
        {
            "region_id": "r1",
            "bbox": [100, 4500, 300, 120],
            "polygon": [[100, 4500], [400, 4500], [400, 4620], [100, 4620]],
            "translated_text": "Hello",
            "original_text": "こんにちは",
            "enabled": True,
        }
    ]
    final, results, warnings = render_translations(
        image, regions, {"target_language": "en", "source_language": "ja"}
    )
    assert final.shape == image.shape
    assert len(results) == 1


# --- C: non-speech text is kept by default ------------------------------------


def test_speech_filter_keeps_non_speech_text_by_default(client):
    image_id = _upload_image(client)
    file_store.save_json(
        image_id,
        "ocr.json",
        {
            "regions": [
                {
                    "region_id": "r1",
                    "text": "ドン",
                    "bbox": [10, 10, 40, 30],
                    "enabled": True,
                }
            ]
        },
    )
    matched = [
        {
            "region_id": "r1",
            "bubble_id": None,
            "bubble_type": "sound_effect",
            "region_type": "sound_effect",
        }
    ]

    bubbles_api._sync_ocr_speech_filter(image_id, matched, speech_bubbles_only=False)
    kept = file_store.load_json(image_id, "ocr.json")["regions"][0]
    assert kept["enabled"] is True
    assert kept["region_type"] == "sound_effect"

    bubbles_api._sync_ocr_speech_filter(image_id, matched, speech_bubbles_only=True)
    filtered = file_store.load_json(image_id, "ocr.json")["regions"][0]
    assert filtered["enabled"] is False

    # Turning the explicit filter back off restores the default (keep all).
    bubbles_api._sync_ocr_speech_filter(image_id, matched, speech_bubbles_only=False)
    restored = file_store.load_json(image_id, "ocr.json")["regions"][0]
    assert restored["enabled"] is True


def test_bubbles_detect_defaults_to_keeping_every_region(client, monkeypatch):
    image_id = _upload_image(client)
    file_store.save_json(
        image_id,
        "ocr.json",
        {
            "regions": [
                {
                    "region_id": "r1",
                    "text": "ドン",
                    "bbox": [10, 10, 40, 30],
                    "enabled": True,
                }
            ]
        },
    )

    def fake_detect(*_args, **_kwargs):
        return [], []

    def fake_match(regions, bubbles, **_kwargs):
        for region in regions:
            region["region_type"] = "sound_effect"
            region["bubble_type"] = "sound_effect"
        return regions, []

    monkeypatch.setattr(bubbles_api, "detect_bubbles_segmented", fake_detect)
    monkeypatch.setattr(bubbles_api, "match_regions_to_bubbles", fake_match)
    monkeypatch.setattr(bubbles_api, "detect_panels", lambda _image: ([], []))

    res = client.post("/api/v1/bubbles/detect", json={"image_id": image_id})
    assert res.status_code == 200, res.text
    assert res.json()["speech_bubbles_only"] is False
    kept = file_store.load_json(image_id, "ocr.json")["regions"][0]
    assert kept["enabled"] is True


# --- D: 35-image batch ---------------------------------------------------------


def _fake_batch_process(active_lock, active, max_active, fail_filename):
    def process(payload):
        filename = file_store.load_meta(payload["image_id"]).get("filename")
        with active_lock:
            active["count"] += 1
            max_active["value"] = max(max_active["value"], active["count"])
        try:
            time.sleep(0.01)
            if filename == fail_filename:
                raise RuntimeError("engine unavailable")
            file_store.save_json(
                payload["image_id"],
                "ocr.json",
                {
                    "image_width": 120,
                    "image_height": 160,
                    "language": "ja",
                    "regions": [
                        {
                            "region_id": "r1",
                            "text": filename,
                            "bbox": [10, 20, 100, 40],
                            "confidence": 0.9,
                            "enabled": True,
                        }
                    ],
                },
            )
            file_store.save_json(
                payload["image_id"],
                "translation.json",
                {"lines": [{"region_id": "r1", "translated_text": filename}]},
            )
            Image.new("RGB", (120, 160), (240, 240, 240)).save(
                file_store.output_dir(payload["image_id"]) / "removed.png"
            )
            return {
                "stages": {
                    "ocr": {"status": "ok"},
                    "translation": {"status": "ok"},
                    "render": {"status": "ok"},
                    "language_detection": {"status": "ok", "data": {"language": "ja"}},
                }
            }
        finally:
            with active_lock:
                active["count"] -= 1

    return process


def test_35_image_batch_preserves_order_and_isolates_failures(client, monkeypatch):
    monkeypatch.setattr(config, "JOB_IMAGE_CONCURRENCY", 4)
    active_lock = threading.Lock()
    active = {"count": 0}
    max_active = {"value": 0}
    monkeypatch.setattr(
        processing_api,
        "process",
        _fake_batch_process(active_lock, active, max_active, "p17.png"),
    )

    token = _register(client)["access_token"]
    filenames = [f"p{index:02d}.png" for index in range(35)]
    files = [("images", (name, _png_bytes(), "image/png")) for name in filenames]
    created = client.post(
        "/api/v1/jobs",
        files=files,
        data={"target_lang": "en"},
        headers=_auth(token),
    )
    assert created.status_code == 200, created.text
    job_id = created.json()["job_id"]

    deadline = time.time() + 30
    job = None
    while time.time() < deadline:
        job = client.get(f"/api/v1/jobs/{job_id}", headers=_auth(token)).json()
        if job["status"] in ("completed", "completed_with_errors", "failed", "cancelled"):
            break
        time.sleep(0.05)
    assert job is not None
    assert job["status"] == "completed_with_errors"
    assert len(job["images"]) == 35
    assert 1 <= max_active["value"] <= 4

    # Upload order is preserved for the extension's positional polling.
    for index, (filename, image) in enumerate(zip(filenames, job["images"])):
        if filename == "p17.png":
            assert image["status"] == "failed"
        else:
            assert image["status"] == "done", image
            assert image["regions"][0]["text"] == filename
            assert image["diagnostics"]["statuses"]["ocr"] == "detected"
            assert image["diagnostics"]["coordinate_space"] == "original"

    # 35 * 10 charged, 1 * 10 refunded.
    assert client.get("/api/v1/me", headers=_auth(token)).json()["credits"] == 660
    assert store.refund_unfinished(job_id) == 0


# --- stage diagnostics ---------------------------------------------------------


def test_diagnostics_distinguish_zero_detection_not_run_and_failed():
    assert accounts_api._detection_status(None, 0) == "not_run"
    assert accounts_api._detection_status({"status": "skipped"}, 0) == "not_run"
    assert accounts_api._detection_status({"status": "ok"}, 0) == "zero_detections"
    assert accounts_api._detection_status({"status": "ok"}, 2) == "detected"
    assert accounts_api._detection_status({"status": "error"}, 0) == "failed"


def test_partial_stage_error_keeps_image_and_reports_diagnostics(client, monkeypatch):
    base = _fake_batch_process(
        threading.Lock(), {"count": 0}, {"value": 0}, "never.png"
    )

    def process(payload):
        result = base(payload)
        result["stages"]["bubbles"] = {
            "status": "error",
            "error": "detector crashed",
        }
        return result

    monkeypatch.setattr(processing_api, "process", process)
    token = _register(client)["access_token"]
    created = client.post(
        "/api/v1/jobs",
        files=[("images", ("page.png", _png_bytes(), "image/png"))],
        data={"target_lang": "en"},
        headers=_auth(token),
    )
    assert created.status_code == 200, created.text
    job_id = created.json()["job_id"]

    deadline = time.time() + 10
    job = None
    while time.time() < deadline:
        job = client.get(f"/api/v1/jobs/{job_id}", headers=_auth(token)).json()
        if job["status"] in ("completed", "completed_with_errors", "failed", "cancelled"):
            break
        time.sleep(0.05)
    assert job is not None
    assert job["status"] == "completed_with_errors"
    image = job["images"][0]
    assert image["status"] == "done"
    diagnostics = image["diagnostics"]
    assert diagnostics["partial"] is True
    assert diagnostics["statuses"]["bubbles"] == "failed"
    assert any(error["stage"] == "bubbles" for error in diagnostics["errors"])
    # Only the non-critical stage failed, so nothing is refunded.
    assert client.get("/api/v1/me", headers=_auth(token)).json()["credits"] == 990


# --- E: frontend compatibility -------------------------------------------------


def test_job_view_is_compatible_with_extension_region_shape(client, monkeypatch):
    monkeypatch.setattr(
        processing_api,
        "process",
        _fake_batch_process(
            threading.Lock(), {"count": 0}, {"value": 0}, "never.png"
        ),
    )
    token = _register(client)["access_token"]
    created = client.post(
        "/api/v1/jobs",
        files=[("images", ("page.png", _png_bytes(), "image/png"))],
        data={"target_lang": "en"},
        headers=_auth(token),
    )
    assert created.status_code == 200, created.text
    job_id = created.json()["job_id"]

    deadline = time.time() + 10
    job = None
    while time.time() < deadline:
        job = client.get(f"/api/v1/jobs/{job_id}", headers=_auth(token)).json()
        if job["status"] in ("completed", "completed_with_errors", "failed", "cancelled"):
            break
        time.sleep(0.05)
    assert job is not None and job["status"] == "completed"

    # Top-level contract used by Koma's mapJob().
    for key in ("job_id", "status", "target_lang", "source_lang", "images"):
        assert key in job
    assert "credits_remaining" in job
    image = job["images"][0]
    for key in ("image_id", "status", "progress", "result_url", "regions"):
        assert key in image

    region = image["regions"][0]
    for key in (
        "id",
        "text",
        "original_text",
        "x",
        "y",
        "width",
        "height",
        "font_size",
    ):
        assert key in region
    assert isinstance(region["enabled"], bool)
    assert region["text"] == "page.png"
