import io
import os
import sys
import tempfile
from pathlib import Path

import pytest
from PIL import Image

# Point the store/storage at temp dirs BEFORE importing the app.
_TMP = tempfile.mkdtemp(prefix="koma-test-")
os.environ["KOMA_DB_PATH"] = str(Path(_TMP) / "test.db")
os.environ["KOMA_STORAGE_DIR"] = str(Path(_TMP) / "files")
os.environ["KOMA_DEV_SECRET"] = "test-secret"
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from fastapi.testclient import TestClient  # noqa: E402
from app import main, pipeline  # noqa: E402


def _fake_process(input_path, output_path, target_lang, progress=lambda s, p: None):
    """Test double for the OCR pipeline (in tests only)."""
    img = Image.open(input_path).convert("RGB")
    img.save(output_path, format="PNG")
    progress("rendering", 100)
    return {
        "source_lang": "ja",
        "regions": [{
            "id": "region-0", "text": "translated text",
            "x": 10, "y": 10, "width": 120, "height": 30, "font_size": 18,
        }],
    }


@pytest.fixture()
def client(monkeypatch):
    monkeypatch.setattr(pipeline, "process_image", _fake_process)
    return TestClient(main.app)


@pytest.fixture()
def auth_client(client):
    import uuid
    email = f"user-{uuid.uuid4().hex[:8]}@example.com"
    r = client.post("/api/v1/auth/register", json={"email": email, "password": "password123"})
    assert r.status_code == 200, r.text
    token = r.json()["access_token"]
    client.headers.update({"Authorization": f"Bearer {token}"})
    return client


def png_bytes() -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", (400, 600), (240, 235, 225)).save(buf, format="PNG")
    return buf.getvalue()
