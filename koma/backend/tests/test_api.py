import time

from conftest import png_bytes


def _register(client, email):
    r = client.post("/api/v1/auth/register", json={"email": email, "password": "password123"})
    assert r.status_code == 200, r.text
    return r.json()


def test_health(client):
    r = client.get("/health")
    assert r.status_code == 200
    assert r.json()["status"] == "ok"


def test_register_login_me_and_estimate(client):
    data = _register(client, "u1@example.com")
    assert data["user"]["email"] == "u1@example.com"
    client.headers.update({"Authorization": f"Bearer {data['access_token']}"})

    me = client.get("/api/v1/me")
    assert me.status_code == 200
    assert me.json()["credits"] == 100  # KOMA_SIGNUP_CREDITS default

    est = client.get("/api/v1/credits/estimate?image_count=3")
    assert est.json() == {"balance": 100, "image_count": 3, "estimated_cost": 30, "cost_per_image": 10}

    login = client.post("/api/v1/auth/login", json={"email": "u1@example.com", "password": "password123"})
    assert login.status_code == 200
    bad = client.post("/api/v1/auth/login", json={"email": "u1@example.com", "password": "wrong"})
    assert bad.status_code == 401


def test_job_lifecycle_and_credit_deduction(auth_client):
    r = auth_client.post(
        "/api/v1/jobs",
        data={"target_lang": "en"},
        files=[("images", ("p1.png", png_bytes(), "image/png")),
               ("images", ("p2.png", png_bytes(), "image/png"))],
    )
    assert r.status_code == 200, r.text
    job = r.json()
    assert job["credits_remaining"] == 80
    assert len(job["images"]) == 2

    for _ in range(150):
        current = auth_client.get(f"/api/v1/jobs/{job['job_id']}").json()
        if current["status"] in ("completed", "completed_with_errors", "failed"):
            break
        time.sleep(0.1)
    assert current["status"] == "completed"
    assert current["source_lang"] == "ja"
    assert all(i["status"] == "done" for i in current["images"])
    assert current["images"][0]["regions"][0]["text"] == "translated text"

    result = auth_client.get("/api/v1" + current["images"][0]["result_url"])
    assert result.status_code == 200
    assert result.headers["content-type"].startswith("image/")

    history = auth_client.get("/api/v1/jobs").json()
    assert history["jobs"][0]["job_id"] == job["job_id"]


def test_insufficient_credits_rejected(auth_client):
    files = [("images", (f"p{i}.png", png_bytes(), "image/png")) for i in range(11)]  # 110 > 100
    r = auth_client.post("/api/v1/jobs", data={"target_lang": "en"}, files=files)
    assert r.status_code == 402


def test_unauthenticated_rejected(client):
    r = client.get("/api/v1/me")
    assert r.status_code == 401


def test_dev_topup_adds_credits(auth_client):
    r = auth_client.post("/api/v1/credits/topup", json={"amount": 50})
    assert r.status_code == 200, r.text
    assert r.json()["balance"] == 150
    assert auth_client.get("/api/v1/me").json()["credits"] == 150
