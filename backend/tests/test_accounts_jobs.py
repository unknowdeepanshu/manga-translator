"""Accounts/jobs integration tests: auth, credits, job lifecycle, isolation.

The pipeline seam (app.api.processing.process) is replaced with a
deterministic double — the same approach tests/test_primary_api.py uses for
OCR — so these tests verify the accounts contract, not OCR quality.
"""

from __future__ import annotations

import threading
import time
from concurrent.futures import ThreadPoolExecutor
from io import BytesIO

import pytest
from fastapi.testclient import TestClient
from PIL import Image

from app import config
from app.api import accounts as accounts_api
from app.api import processing as processing_api
from app.core import security
from app.main import app
from app.services import account_store as store
from app.storage.local_storage import store as file_store


def _png_bytes(w=120, h=160) -> bytes:
    buf = BytesIO()
    Image.new("RGB", (w, h), (255, 255, 255)).save(buf, format="PNG")
    return buf.getvalue()


def _fake_process_factory(fail_filenames=(), gate: threading.Event | None = None):
    def fake_process(payload):
        if gate is not None:
            gate.wait(timeout=10)
        image_id = payload["image_id"]
        meta = file_store.load_meta(image_id)
        if meta.get("filename") in fail_filenames:
            raise RuntimeError("engine unavailable (test double)")
        file_store.save_json(
            image_id,
            "ocr.json",
            {"regions": [{"region_id": "r1", "text": "こんにちは", "bbox": [10, 20, 100, 40], "enabled": True}]},
        )
        file_store.save_json(
            image_id,
            "translation.json",
            {"lines": [{"region_id": "r1", "translated_text": "Hello"}]},
        )
        out = file_store.output_dir(image_id) / "removed.png"
        Image.new("RGB", (120, 160), (240, 240, 240)).save(out)
        return {"stages": {"language_detection": {"data": {"language": "ja"}}}}

    return fake_process


@pytest.fixture()
def client(tmp_path, monkeypatch):
    monkeypatch.setattr(config, "ACCOUNTS_DB_PATH", tmp_path / "accounts.db")
    monkeypatch.setattr(config, "SIGNUP_CREDITS", 100)
    monkeypatch.setattr(config, "COST_PER_IMAGE", 10)
    store.reset_connection_for_tests()
    with TestClient(app) as test_client:
        yield test_client
    store.reset_connection_for_tests()


def _register(client: TestClient, email="a@example.com", password="password123"):
    res = client.post("/api/v1/auth/register", json={"email": email, "password": password})
    assert res.status_code == 200, res.text
    return res.json()


def _auth(token: str) -> dict:
    return {"Authorization": f"Bearer {token}"}


def _upload(client, token, filenames=("page.png",), target_lang="en", headers=None):
    files = [("images", (name, _png_bytes(), "image/png")) for name in filenames]
    return client.post(
        "/api/v1/jobs",
        files=files,
        data={"target_lang": target_lang},
        headers=_auth(token) | (headers or {}),
    )


def _poll_job(client, token, job_id, timeout=15):
    deadline = time.time() + timeout
    while time.time() < deadline:
        res = client.get(f"/api/v1/jobs/{job_id}", headers=_auth(token))
        assert res.status_code == 200, res.text
        data = res.json()
        if data["status"] in ("completed", "completed_with_errors", "failed", "cancelled"):
            return data
        time.sleep(0.05)
    raise AssertionError(f"job {job_id} did not finish")


# --- auth ----------------------------------------------------------------------


def test_register_login_me_estimate(client):
    data = _register(client)
    assert data["user"]["email"] == "a@example.com"
    assert data["credits"] == 100
    token = data["access_token"]

    me = client.get("/api/v1/me", headers=_auth(token))
    assert me.status_code == 200 and me.json()["credits"] == 100

    est = client.get("/api/v1/credits/estimate?image_count=3", headers=_auth(token))
    assert est.json() == {"balance": 100, "image_count": 3, "estimated_cost": 30, "cost_per_image": 10}

    dup = client.post("/api/v1/auth/register", json={"email": "a@example.com", "password": "password123"})
    assert dup.status_code == 409

    bad = client.post("/api/v1/auth/login", json={"email": "a@example.com", "password": "wrong-password"})
    assert bad.status_code == 401

    short = client.post("/api/v1/auth/register", json={"email": "b@example.com", "password": "short"})
    assert short.status_code == 422


def test_refresh_rotation_and_logout(client):
    data = _register(client)
    old_refresh = data["refresh_token"]

    refreshed = client.post("/api/v1/auth/refresh", json={"refresh_token": old_refresh})
    assert refreshed.status_code == 200, refreshed.text
    new_refresh = refreshed.json()["refresh_token"]
    assert new_refresh != old_refresh

    reused = client.post("/api/v1/auth/refresh", json={"refresh_token": old_refresh})
    assert reused.status_code == 401

    out = client.post("/api/v1/auth/logout", json={"refresh_token": new_refresh})
    assert out.status_code == 200
    after = client.post("/api/v1/auth/refresh", json={"refresh_token": new_refresh})
    assert after.status_code == 401


def test_unauthenticated_and_expired_tokens_rejected(client, monkeypatch):
    assert client.get("/api/v1/me").status_code == 401
    assert client.get("/api/v1/me", headers=_auth("garbage")).status_code == 401

    data = _register(client)
    monkeypatch.setattr(config, "AUTH_ACCESS_TTL_MINUTES", -1)
    expired = security.make_access_token(data["user"]["id"], data["user"]["email"])
    monkeypatch.setattr(config, "AUTH_ACCESS_TTL_MINUTES", 15)
    res = client.get("/api/v1/me", headers=_auth(expired))
    assert res.status_code == 401
    assert "expired" in res.json()["detail"].lower()


# --- jobs + credits --------------------------------------------------------------


def test_job_lifecycle_deducts_and_returns_regions(client, monkeypatch):
    monkeypatch.setattr(processing_api, "process", _fake_process_factory())
    token = _register(client)["access_token"]

    created = _upload(client, token, filenames=("p1.png", "p2.png"))
    assert created.status_code == 200, created.text
    body = created.json()
    assert body["credits_remaining"] == 80
    job_id = body["job_id"]

    done = _poll_job(client, token, job_id)
    assert done["status"] == "completed"
    assert done["source_lang"] == "ja"
    assert done["credits_remaining"] == 80
    assert len(done["images"]) == 2
    first = done["images"][0]
    assert first["status"] == "done" and first["progress"] == 100
    assert first["regions"][0]["text"] == "Hello"
    assert first["regions"][0]["original_text"] == "こんにちは"
    assert first["regions"][0]["x"] == 10 and first["regions"][0]["width"] == 100

    result = client.get(f"/api/v1/jobs/{job_id}/results/{first['image_id']}", headers=_auth(token))
    assert result.status_code == 200
    assert result.headers["content-type"] == "image/png"

    history = client.get("/api/v1/jobs", headers=_auth(token)).json()["jobs"]
    assert [j["job_id"] for j in history] == [job_id]
    assert history[0]["image_count"] == 2

    ledger = client.get("/api/v1/credits/history", headers=_auth(token)).json()["history"]
    kinds = {(row["kind"], row["amount"]) for row in ledger}
    assert ("signup_bonus", 100) in kinds
    assert ("job_charge", -20) in kinds


def test_insufficient_credits_rejected_without_charge(client, monkeypatch):
    monkeypatch.setattr(processing_api, "process", _fake_process_factory())
    data = _register(client)
    token = data["access_token"]
    store.adjust_credits(data["user"]["id"], -95, kind="purchase", description="test drain")

    res = _upload(client, token)
    assert res.status_code == 402
    me = client.get("/api/v1/me", headers=_auth(token)).json()
    assert me["credits"] == 5


def test_failed_image_refunded_once(client, monkeypatch):
    monkeypatch.setattr(
        processing_api, "process", _fake_process_factory(fail_filenames={"bad.png"})
    )
    token = _register(client)["access_token"]

    created = _upload(client, token, filenames=("good.png", "bad.png"))
    assert created.status_code == 200, created.text
    done = _poll_job(client, token, created.json()["job_id"])
    assert done["status"] == "completed_with_errors"
    # 100 - 20 charged + 10 refunded for the failed image.
    assert done["credits_remaining"] == 90
    # Refund is idempotent at the store level.
    assert store.refund_unfinished(created.json()["job_id"]) == 0
    assert client.get("/api/v1/me", headers=_auth(token)).json()["credits"] == 90


def test_cancel_refunds_and_is_idempotent_key_safe(client, monkeypatch):
    gate = threading.Event()
    monkeypatch.setattr(processing_api, "process", _fake_process_factory(gate=gate))
    token = _register(client)["access_token"]

    created = _upload(client, token)
    assert created.status_code == 200, created.text
    job_id = created.json()["job_id"]

    cancelled = client.post(f"/api/v1/jobs/{job_id}/cancel", headers=_auth(token))
    assert cancelled.status_code == 200
    assert cancelled.json()["status"] == "cancelled"
    gate.set()

    done = _poll_job(client, token, job_id)
    assert done["status"] == "cancelled"
    assert done["credits_remaining"] == 100


def test_idempotency_key_prevents_double_charge(client, monkeypatch):
    monkeypatch.setattr(processing_api, "process", _fake_process_factory())
    token = _register(client)["access_token"]
    headers = {"Idempotency-Key": "fixed-key-1"}

    first = _upload(client, token, headers=headers)
    second = _upload(client, token, headers=headers)
    assert first.status_code == 200 and second.status_code == 200
    assert first.json()["job_id"] == second.json()["job_id"]
    _poll_job(client, token, first.json()["job_id"])
    assert client.get("/api/v1/me", headers=_auth(token)).json()["credits"] == 90


def test_user_isolation(client, monkeypatch):
    monkeypatch.setattr(processing_api, "process", _fake_process_factory())
    token_a = _register(client, "a@example.com")["access_token"]
    token_b = _register(client, "b@example.com")["access_token"]

    created = _upload(client, token_a)
    job_id = created.json()["job_id"]
    done = _poll_job(client, token_a, job_id)
    image_id = done["images"][0]["image_id"]

    assert client.get(f"/api/v1/jobs/{job_id}", headers=_auth(token_b)).status_code == 404
    assert client.get(f"/api/v1/jobs/{job_id}/results/{image_id}", headers=_auth(token_b)).status_code == 404
    assert client.post(f"/api/v1/jobs/{job_id}/cancel", headers=_auth(token_b)).status_code == 404
    assert client.get("/api/v1/jobs", headers=_auth(token_b)).json()["jobs"] == []


def test_dev_topup_credits_and_records_ledger(client, monkeypatch):
    monkeypatch.setattr(config, "ALLOW_DEV_CREDIT_TOPUP", True)
    token = _register(client)["access_token"]

    res = client.post("/api/v1/credits/topup", json={"amount": 50}, headers=_auth(token))
    assert res.status_code == 200, res.text
    assert res.json()["balance"] == 150

    ledger = client.get("/api/v1/credits/history", headers=_auth(token)).json()["history"]
    assert ("dev_topup", 50) in {(row["kind"], row["amount"]) for row in ledger}

    assert client.post("/api/v1/credits/topup", json={"amount": 0}, headers=_auth(token)).status_code == 422
    assert client.post("/api/v1/credits/topup", json={"amount": 5}).status_code == 401


def test_dev_topup_can_be_disabled(client, monkeypatch):
    monkeypatch.setattr(config, "ALLOW_DEV_CREDIT_TOPUP", False)
    token = _register(client)["access_token"]
    res = client.post("/api/v1/credits/topup", json={"amount": 50}, headers=_auth(token))
    assert res.status_code == 503
    assert client.get("/api/v1/me", headers=_auth(token)).json()["credits"] == 100


def test_concurrent_job_creation_never_overspends(client):
    # Store-level race: 30 credits, 10 racing charges of 10 -> exactly 3 succeed.
    data = _register(client)
    user_id = data["user"]["id"]
    store.adjust_credits(user_id, -70, kind="purchase", description="test drain")

    def attempt(i):
        try:
            return store.create_job(user_id, "en", 10, 10, [{"backend_image_id": f"img-{i}"}])
        except ValueError:
            return None

    with ThreadPoolExecutor(max_workers=10) as pool:
        results = list(pool.map(attempt, range(10)))
    assert sum(1 for r in results if r) == 3
    assert store.get_user_by_id(user_id)["credits"] == 0


def test_invalid_image_rejected_before_charge(client):
    token = _register(client)["access_token"]
    res = client.post(
        "/api/v1/jobs",
        files=[("images", ("notes.txt", b"not an image", "text/plain"))],
        data={"target_lang": "en"},
        headers=_auth(token),
    )
    assert res.status_code == 400
    assert client.get("/api/v1/me", headers=_auth(token)).json()["credits"] == 100
