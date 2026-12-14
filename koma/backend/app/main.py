"""Koma backend API (Python/FastAPI). Contract: backend/API.md.

Auth: email/password endpoints issuing HS256 JWTs signed with
KOMA_DEV_SECRET (local testing; never use the default secret in production).
Credits can be topped up locally via POST /credits/topup — no payment
provider in this testing environment.
"""
import base64
import hashlib
import hmac
import json
import os
import threading
import time
from pathlib import Path

from fastapi import Depends, FastAPI, File, Form, Header, HTTPException, Request, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from pydantic import BaseModel

from . import pipeline, store

COST_PER_IMAGE = int(os.environ.get("KOMA_COST_PER_IMAGE", "10"))
SIGNUP_CREDITS = int(os.environ.get("KOMA_SIGNUP_CREDITS", "100"))
DEV_SECRET = os.environ.get("KOMA_DEV_SECRET", "dev-only-change-me")
STORAGE_DIR = Path(os.environ.get("KOMA_STORAGE_DIR", "./data/files"))
MAX_BYTES = 25 * 1024 * 1024

app = FastAPI(title="Koma", description="Manga translator backend")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],  # chrome-extension:// origins; restrict for production deploys
    allow_methods=["*"],
    allow_headers=["*"],
)

_cancelled: set[str] = set()
_refunded: set[str] = set()


# --- small JWT (HS256) helpers for dev auth --------------------------------

def _b64(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


def _unb64(s: str) -> bytes:
    return base64.urlsafe_b64decode(s + "=" * (-len(s) % 4))


def make_token(user_id: str, email: str) -> str:
    header = _b64(json.dumps({"alg": "HS256", "typ": "JWT"}).encode())
    payload = _b64(json.dumps({"sub": user_id, "email": email, "exp": int(time.time()) + 7 * 86400}).encode())
    sig = _b64(hmac.new(DEV_SECRET.encode(), f"{header}.{payload}".encode(), hashlib.sha256).digest())
    return f"{header}.{payload}.{sig}"


def verify_dev_token(token: str) -> dict:
    parts = token.split(".")
    if len(parts) != 3:
        raise HTTPException(401, "Invalid token")
    header, payload, sig = parts
    expected = _b64(hmac.new(DEV_SECRET.encode(), f"{header}.{payload}".encode(), hashlib.sha256).digest())
    if not hmac.compare_digest(expected, sig):
        raise HTTPException(401, "Invalid token")
    data = json.loads(_unb64(payload))
    if data.get("exp", 0) < time.time():
        raise HTTPException(401, "Token expired — sign in again")
    return data


def hash_password(password: str) -> str:
    salt = os.urandom(16)
    dk = hashlib.pbkdf2_hmac("sha256", password.encode(), salt, 200_000)
    return base64.b64encode(salt).decode() + "$" + base64.b64encode(dk).decode()


def check_password(password: str, stored: str) -> bool:
    try:
        salt_b64, dk_b64 = stored.split("$")
        salt = base64.b64decode(salt_b64)
        expected = base64.b64decode(dk_b64)
    except Exception:
        return False
    actual = hashlib.pbkdf2_hmac("sha256", password.encode(), salt, 200_000)
    return hmac.compare_digest(actual, expected)


# --- auth -------------------------------------------------------------------

async def current_user(authorization: str | None = Header(default=None)) -> dict:
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(401, "Sign in required")
    claims = verify_dev_token(authorization[7:])
    user = store.get_user_by_id(claims["sub"])
    if not user:
        raise HTTPException(401, "User not found — sign in again")
    return user


class Credentials(BaseModel):
    email: str
    password: str


@app.get("/health")
def health():
    return {"status": "ok"}


@app.post("/api/v1/auth/register")
def register(body: Credentials):
    email = body.email.strip().lower()
    if store.get_user_by_email(email):
        raise HTTPException(409, "An account with this email already exists")
    user = store.create_user(email, hash_password(body.password), SIGNUP_CREDITS)
    return {"access_token": make_token(user["id"], email), "token_type": "bearer",
            "user": {"id": user["id"], "email": email}}


@app.post("/api/v1/auth/login")
def login(body: Credentials):
    email = body.email.strip().lower()
    user = store.get_user_by_email(email)
    if not user or not check_password(body.password, user["password_hash"]):
        raise HTTPException(401, "Invalid email or password")
    return {"access_token": make_token(user["id"], email), "token_type": "bearer",
            "user": {"id": user["id"], "email": email}}


@app.get("/api/v1/me")
def me(user: dict = Depends(current_user)):
    return {"user": {"id": user["id"], "email": user["email"]}, "credits": user["credits"]}


@app.get("/api/v1/credits/estimate")
def estimate(image_count: int, user: dict = Depends(current_user)):
    if image_count < 1:
        raise HTTPException(422, "image_count must be >= 1")
    return {"balance": user["credits"], "image_count": image_count,
            "estimated_cost": image_count * COST_PER_IMAGE, "cost_per_image": COST_PER_IMAGE}


class TopUpBody(BaseModel):
    amount: int


@app.post("/api/v1/credits/topup")
def dev_topup(body: TopUpBody, user: dict = Depends(current_user)):
    """Local-testing top-up (no payment provider). Disable with
    ALLOW_DEV_CREDIT_TOPUP=false."""
    if os.environ.get("ALLOW_DEV_CREDIT_TOPUP", "true").strip().lower() in ("0", "false", "no"):
        raise HTTPException(503, "Dev credit top-up is disabled on this server.")
    if body.amount < 1 or body.amount > 10_000:
        raise HTTPException(422, "amount must be between 1 and 10000")
    balance = store.adjust_credits(user["id"], body.amount)
    return {"success": True, "balance": balance, "credits": balance,
            "message": f"Added {body.amount} credits. New balance: {balance}."}


# --- translation jobs ---------------------------------------------------------

def _storage_path(*parts: str) -> Path:
    p = STORAGE_DIR.joinpath(*parts)
    p.parent.mkdir(parents=True, exist_ok=True)
    return p


@app.post("/api/v1/jobs")
async def create_job(images: list[UploadFile] = File(...), target_lang: str = Form(...),
                     user: dict = Depends(current_user)):
    if not images:
        raise HTTPException(422, "No images uploaded")
    cost = len(images) * COST_PER_IMAGE
    if user["credits"] < cost:
        raise HTTPException(402, f"Insufficient credits: need {cost}, you have {user['credits']}")
    job_id = store.new_id()
    metas = []
    for i, upload in enumerate(images):
        data = await upload.read(MAX_BYTES + 1)
        if len(data) > MAX_BYTES:
            raise HTTPException(413, "Image exceeds the 25 MB limit")
        if not data:
            raise HTTPException(422, "Uploaded image is empty")
        path = _storage_path(job_id, "inputs", f"{i}-{upload.filename or 'image'}")
        path.write_bytes(data)
        metas.append({"input_path": str(path)})
    try:
        store.create_job(user["id"], target_lang, cost, COST_PER_IMAGE, metas, job_id=job_id)
    except ValueError:
        raise HTTPException(402, f"Insufficient credits: need {cost}") from None
    threading.Thread(target=_run_job, args=(job_id,), daemon=True).start()
    fresh = store.get_user_by_id(user["id"])
    return _job_view(job_id) | {"credits_remaining": fresh["credits"]}


def _job_view(job_id: str) -> dict:
    job = store.get_job(job_id)
    images = []
    for im in store.job_images(job_id):
        entry = {"image_id": im["id"], "status": im["status"], "progress": im["progress"]}
        if im.get("error"):
            entry["error"] = im["error"]
        if im.get("result_path"):
            entry["result_url"] = f"/jobs/{job_id}/results/{im['id']}"
        if im.get("regions"):
            entry["regions"] = im["regions"]
            for r in entry["regions"]:
                r.setdefault("font_size", r.get("fontSize", 14))
        images.append(entry)
    return {"job_id": job_id, "status": job["status"], "target_lang": job["target_lang"],
            "source_lang": job.get("source_lang"), "images": images, "error": job.get("error")}


@app.get("/api/v1/jobs/{job_id}")
def get_job(job_id: str, user: dict = Depends(current_user)):
    job = store.get_job(job_id)
    if not job or job["user_id"] != user["id"]:
        raise HTTPException(404, "Job not found")
    view = _job_view(job_id)
    fresh = store.get_user_by_id(user["id"])
    return view | {"credits_remaining": fresh["credits"]}


@app.post("/api/v1/jobs/{job_id}/cancel")
def cancel_job(job_id: str, user: dict = Depends(current_user)):
    job = store.get_job(job_id)
    if not job or job["user_id"] != user["id"]:
        raise HTTPException(404, "Job not found")
    if job["status"] in ("completed", "completed_with_errors", "failed", "cancelled"):
        return _job_view(job_id)
    _cancelled.add(job_id)
    store.update_job(job_id, status="cancelled")
    _refund_unfinished(job_id)
    return _job_view(job_id)


@app.post("/api/v1/jobs/{job_id}/retry")
def retry_job(job_id: str, user: dict = Depends(current_user)):
    job = store.get_job(job_id)
    if not job or job["user_id"] != user["id"]:
        raise HTTPException(404, "Job not found")
    failed = [im for im in store.job_images(job_id) if im["status"] == "failed" and im.get("input_path")]
    if not failed:
        raise HTTPException(422, "No failed images to retry in this job")
    cost = len(failed) * job["cost_per_image"]
    fresh = store.get_user_by_id(user["id"])
    if fresh["credits"] < cost:
        raise HTTPException(402, f"Insufficient credits: need {cost}, you have {fresh['credits']}")
    new_id = store.create_job(user["id"], job["target_lang"], cost, job["cost_per_image"],
                              [{"input_path": im["input_path"]} for im in failed])
    threading.Thread(target=_run_job, args=(new_id,), daemon=True).start()
    return _job_view(new_id) | {"credits_remaining": store.get_user_by_id(user["id"])["credits"]}


@app.get("/api/v1/jobs")
def history(user: dict = Depends(current_user)):
    jobs = [{"job_id": j["id"], "status": j["status"], "target_lang": j["target_lang"],
             "source_lang": j.get("source_lang"), "image_count": j["image_count"],
             "created_at": j["created_at"]} for j in store.list_jobs(user["id"])]
    return {"jobs": jobs}


@app.get("/api/v1/jobs/{job_id}/results/{image_id}")
def result_file(job_id: str, image_id: str, user: dict = Depends(current_user)):
    job = store.get_job(job_id)
    if not job or job["user_id"] != user["id"]:
        raise HTTPException(404, "Result not found")
    im = next((i for i in store.job_images(job_id) if i["id"] == image_id), None)
    if not im or not im.get("result_path") or not Path(im["result_path"]).exists():
        raise HTTPException(404, "Result not ready")
    return FileResponse(im["result_path"], media_type="image/png")


def _refund_unfinished(job_id: str) -> None:
    """Refund credits for images that never completed. Runs at most once per job."""
    if job_id in _refunded:
        return
    job = store.get_job(job_id)
    if not job:
        return
    _refunded.add(job_id)
    done = sum(1 for im in store.job_images(job_id) if im["status"] == "done")
    total = len(store.job_images(job_id))
    refund = (total - done) * job["cost_per_image"]
    if refund > 0:
        store.adjust_credits(job["user_id"], refund)


def _run_job(job_id: str) -> None:
    job = store.get_job(job_id)
    store.update_job(job_id, status="processing")
    any_failed = False
    source_lang = None
    for im in store.job_images(job_id):
        if job_id in _cancelled:
            store.update_image(im["id"], status="failed", error="Cancelled")
            continue

        def progress(stage: str, pct: int, _id=im["id"]):
            store.update_image(_id, status=stage, progress=pct)

        store.update_image(im["id"], status="preprocessing", progress=5)
        out_path = _storage_path(job_id, "results", f"{im['id']}.png")
        try:
            result = pipeline.process_image(im["input_path"], str(out_path), job["target_lang"], progress)
            source_lang = result.get("source_lang") or source_lang
            store.update_image(im["id"], status="done", progress=100, result_path=str(out_path),
                               regions=result.get("regions") or [])
        except Exception as e:  # per-image failure; others continue
            any_failed = True
            store.update_image(im["id"], status="failed", progress=0, error=str(e))
    if job_id in _cancelled:
        store.update_job(job_id, status="cancelled")
        _refund_unfinished(job_id)
        return
    status = "completed_with_errors" if any_failed else "completed"
    store.update_job(job_id, status=status, source_lang=source_lang)
    if any_failed:
        _refund_unfinished(job_id)


