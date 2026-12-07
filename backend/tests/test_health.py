from fastapi.testclient import TestClient

from app.main import app

client = TestClient(app)


def test_health_ok():
    res = client.get("/api/v1/health")
    assert res.status_code == 200
    body = res.json()
    assert body["status"] == "ok"
    assert body["backend"] == "fastapi"
    names = [m["id"] for m in body["modules"]]
    assert "ocr" in names
    assert "text_removal" in names
