"""Regression tests for job-queue reliability fixes.

Covers: globally bounded job pool (no per-job daemon threads), duplicate
submission dedupe, sync OCR/inpaint slots shared by the /process pipeline,
and restart recovery of pending jobs (finished images skipped, credits and
refunds unchanged).
"""

from __future__ import annotations

import threading
import time

import pytest
from fastapi.testclient import TestClient
from PIL import Image

from app import config
from app.api import accounts as accounts_api
from app.api import processing as processing_api
from app.core import concurrency
from app.main import app
from app.services import account_store as store
from app.storage.local_storage import store as file_store


@pytest.fixture()
def account_db(tmp_path, monkeypatch):
    monkeypatch.setattr(config, "ACCOUNTS_DB_PATH", tmp_path / "accounts.db")
    store.reset_connection_for_tests()
    yield tmp_path
    store.reset_connection_for_tests()


def test_submit_job_is_bounded_and_dedupes(monkeypatch):
    concurrency.shutdown()
    monkeypatch.setattr(config, "JOB_MAX_CONCURRENT_JOBS", 2)
    gate = threading.Event()
    lock = threading.Lock()
    active = {"count": 0, "max": 0}
    done: list[str] = []

    def fake_run(job_id: str) -> None:
        with lock:
            active["count"] += 1
            active["max"] = max(active["max"], active["count"])
        try:
            gate.wait(timeout=10)
            with lock:
                done.append(job_id)
        finally:
            with lock:
                active["count"] -= 1

    try:
        results = [concurrency.submit_job(f"job-{i}", fake_run) for i in range(6)]
        assert results == [True] * 6
        # Duplicate submission of a queued/running job is refused, not re-run.
        assert concurrency.submit_job("job-0", fake_run) is False
        assert concurrency.job_queue_status()["inflight_jobs"] == 6

        deadline = time.time() + 5
        while time.time() < deadline and active["max"] < 2:
            time.sleep(0.01)
        assert active["max"] == 2  # bound reached, never exceeded (gate holds workers)
        gate.set()
        deadline = time.time() + 10
        while time.time() < deadline and len(done) < 6:
            time.sleep(0.02)
        assert sorted(done) == [f"job-{i}" for i in range(6)]
        assert active["max"] <= 2
    finally:
        gate.set()
        concurrency.shutdown()


def test_ocr_sync_slot_serializes(monkeypatch):
    monkeypatch.setattr(config, "OCR_MAX_CONCURRENCY", 1)
    first_in = threading.Event()
    release_first = threading.Event()
    second_in = threading.Event()

    def hold_first() -> None:
        with concurrency.ocr_sync_slot():
            first_in.set()
            release_first.wait(timeout=10)

    def try_second() -> None:
        with concurrency.ocr_sync_slot():
            second_in.set()

    t1 = threading.Thread(target=hold_first, daemon=True)
    t2 = threading.Thread(target=try_second, daemon=True)
    t1.start()
    try:
        assert first_in.wait(timeout=5)
        t2.start()
        assert not second_in.wait(timeout=0.4), "second OCR entered while slot was held"
    finally:
        release_first.set()
        t1.join(timeout=5)
    assert second_in.wait(timeout=5), "second OCR never acquired the freed slot"
    t2.join(timeout=5)


def test_inpaint_sync_slot_blocks_at_configured_limit(monkeypatch):
    monkeypatch.setattr(config, "INPAINT_MAX_CONCURRENCY", 1)
    entered = threading.Event()
    release = threading.Event()
    second_entered = threading.Event()

    def hold() -> None:
        with concurrency.inpaint_sync_slot():
            entered.set()
            release.wait(timeout=10)

    def second() -> None:
        with concurrency.inpaint_sync_slot():
            second_entered.set()

    t1 = threading.Thread(target=hold, daemon=True)
    t2 = threading.Thread(target=second, daemon=True)
    t1.start()
    try:
        assert entered.wait(timeout=5)
        t2.start()
        assert not second_entered.wait(timeout=0.4)
    finally:
        release.set()
        t1.join(timeout=5)
    assert second_entered.wait(timeout=5)
    t2.join(timeout=5)


def test_startup_recovers_pending_job_and_skips_finished_images(account_db, monkeypatch):
    tmp_path = account_db
    user = store.create_user("recover@example.com", "hash", 100)
    done_result = tmp_path / "done.png"
    Image.new("RGB", (10, 10)).save(done_result)

    job_id = store.create_job(
        user["id"], "en", 20, 10,
        [{"backend_image_id": "done-img"}, {"backend_image_id": "pending-img"}],
    )
    images = store.job_images(job_id)
    store.update_image(
        images[0]["id"], status="done", progress=100, result_path=str(done_result),
        diagnostics={"ocr": {"language": "ja"}, "partial": False},
    )
    store.update_job(job_id, status="processing")

    calls: list[str] = []

    def fake_process(payload):
        image_id = payload["image_id"]
        calls.append(image_id)
        file_store.save_json(image_id, "ocr.json", {
            "image_width": 120, "image_height": 160, "language": "ja",
            "regions": [{"region_id": "r1", "text": "x", "bbox": [0, 0, 10, 10], "enabled": True}],
        })
        file_store.save_json(image_id, "translation.json", {
            "lines": [{"region_id": "r1", "translated_text": "Hello"}],
        })
        Image.new("RGB", (120, 160)).save(file_store.output_dir(image_id) / "removed.png")
        return {"stages": {
            "ocr": {"status": "ok"}, "translation": {"status": "ok"}, "render": {"status": "ok"},
            "language_detection": {"status": "ok", "data": {"language": "ja"}},
        }}

    monkeypatch.setattr(processing_api, "process", fake_process)

    # Entering the app lifespan is what triggers recovery, as after a restart.
    with TestClient(app):
        deadline = time.time() + 10
        job = None
        while time.time() < deadline:
            job = store.get_job(job_id)
            if job and job["status"] in ("completed", "completed_with_errors", "failed"):
                break
            time.sleep(0.05)

    assert job is not None and job["status"] == "completed"
    # The finished image was NOT reprocessed; only the pending one ran.
    assert calls == ["pending-img"]
    final_images = store.job_images(job_id)
    assert [im["status"] for im in final_images] == ["done", "done"]
    assert final_images[0]["result_path"] == str(done_result)
    # Charged once (20), no refund for a fully recovered job.
    assert store.get_user_by_id(user["id"])["credits"] == 80
    ledger_kinds = [row["kind"] for row in store.list_ledger(user["id"])]
    assert "job_refund" not in ledger_kinds
    # Nothing left to recover afterwards.
    assert store.list_recoverable_jobs() == []
    assert accounts_api.recover_pending_jobs() == 0
