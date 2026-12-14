"""Accounts API: authentication, credits and translation jobs.

This is the API the Chrome extension (services/translation-api.ts) and the
Next.js website (server-side proxy) already expect — previously served by the
extension's standalone dev backend (koma/backend). It now lives on the main
FastAPI service so there is exactly one backend, one user store and one
credit ledger. Job execution reuses the existing full pipeline
(app.api.processing.process); the legacy primary/workbench endpoints are
untouched.

Auth: short-lived HS256 access tokens (15 min) + rotating opaque refresh
tokens (hashed at rest), verified locally — no third-party auth service.
Credits are topped up locally for testing (POST /credits/topup); there is
no payment provider in this environment.
"""

from __future__ import annotations

import logging
import threading
from pathlib import Path
from typing import Any

from fastapi import (
    APIRouter,
    Depends,
    File,
    Form,
    Header,
    HTTPException,
    UploadFile,
)
from fastapi.responses import FileResponse
from pydantic import BaseModel

from app import config
from app.core import concurrency, security
from app.services import account_store as store
from app.services.image_intake import persist_image, read_upload_limited, validate_image_bytes
from app.storage.local_storage import store as file_store

logger = logging.getLogger(__name__)
router = APIRouter()

_cancelled: set[str] = set()


# --- auth ----------------------------------------------------------------------


async def current_user(authorization: str | None = Header(default=None)) -> dict:
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(401, "Sign in required")
    try:
        claims = security.verify_access_token(authorization[7:])
    except ValueError as exc:
        raise HTTPException(401, str(exc)) from exc
    user = store.get_user_by_id(claims["sub"])
    if not user:
        raise HTTPException(401, "User not found — sign in again")
    return user


class Credentials(BaseModel):
    email: str
    password: str


class RefreshBody(BaseModel):
    refresh_token: str


def _issue_tokens(user: dict) -> dict:
    refresh = security.new_refresh_token()
    store.create_refresh_token(user["id"], security.hash_refresh_token(refresh))
    return {
        "access_token": security.make_access_token(user["id"], user["email"]),
        "refresh_token": refresh,
        "token_type": "bearer",
        "expires_in": config.AUTH_ACCESS_TTL_MINUTES * 60,
        "user": {"id": user["id"], "email": user["email"]},
        "credits": user["credits"],
    }


def _validated_email(body: Credentials) -> str:
    email = body.email.strip().lower()
    if "@" not in email or "." not in email.rsplit("@", 1)[-1]:
        raise HTTPException(422, "Enter a valid email address")
    if len(body.password) < 8:
        raise HTTPException(422, "Password must be at least 8 characters")
    return email


@router.post("/auth/register")
def register(body: Credentials):
    email = _validated_email(body)
    if store.get_user_by_email(email):
        raise HTTPException(409, "An account with this email already exists")
    user = store.create_user(email, security.hash_password(body.password), config.SIGNUP_CREDITS)
    return _issue_tokens(user)


@router.post("/auth/login")
def login(body: Credentials):
    email = body.email.strip().lower()
    user = store.get_user_by_email(email)
    if not user or not security.check_password(body.password, user["password_hash"]):
        raise HTTPException(401, "Invalid email or password")
    return _issue_tokens(user)


@router.post("/auth/refresh")
def refresh(body: RefreshBody):
    new_refresh = security.new_refresh_token()
    user_id = store.rotate_refresh_token(
        security.hash_refresh_token(body.refresh_token),
        security.hash_refresh_token(new_refresh),
    )
    user = store.get_user_by_id(user_id) if user_id else None
    if not user:
        raise HTTPException(401, "Session expired — sign in again")
    return {
        "access_token": security.make_access_token(user["id"], user["email"]),
        "refresh_token": new_refresh,
        "token_type": "bearer",
        "expires_in": config.AUTH_ACCESS_TTL_MINUTES * 60,
        "user": {"id": user["id"], "email": user["email"]},
        "credits": user["credits"],
    }


@router.post("/auth/logout")
def logout(body: RefreshBody):
    # Stateless access tokens expire quickly; revoking the refresh token is
    # what actually ends the session.
    store.revoke_refresh_token(security.hash_refresh_token(body.refresh_token))
    return {"success": True}


@router.get("/me")
def me(user: dict = Depends(current_user)):
    return {"user": {"id": user["id"], "email": user["email"]}, "credits": user["credits"]}


@router.get("/credits/estimate")
def estimate(image_count: int, user: dict = Depends(current_user)):
    if image_count < 1:
        raise HTTPException(422, "image_count must be >= 1")
    return {
        "balance": user["credits"],
        "image_count": image_count,
        "estimated_cost": image_count * config.COST_PER_IMAGE,
        "cost_per_image": config.COST_PER_IMAGE,
    }


_LEDGER_TYPE = {
    "job_charge": "spent",
    "job_refund": "earned",
    "signup_bonus": "topup",
    "dev_topup": "topup",
}


class TopUpBody(BaseModel):
    amount: int


@router.post("/credits/topup")
def dev_topup(body: TopUpBody, user: dict = Depends(current_user)):
    """Local-testing credit top-up (no payment provider in this environment).

    Disabled by ALLOW_DEV_CREDIT_TOPUP=false. Every top-up is recorded in
    the credit ledger like any other balance change.
    """
    if not config.ALLOW_DEV_CREDIT_TOPUP:
        raise HTTPException(503, "Dev credit top-up is disabled on this server.")
    amount = body.amount
    if amount < 1 or amount > 10_000:
        raise HTTPException(422, "amount must be between 1 and 10000")
    balance = store.adjust_credits(
        user["id"], amount, kind="dev_topup", description=f"Development top-up of {amount} credits"
    )
    return {
        "success": True,
        "balance": balance,
        "credits": balance,
        "message": f"Added {amount} credits. New balance: {balance}.",
    }


@router.get("/credits/history")
def credit_history(user: dict = Depends(current_user)):
    history = [
        {
            "id": row["id"],
            "amount": row["delta"],
            "type": _LEDGER_TYPE.get(row["kind"], "topup"),
            "kind": row["kind"],
            "job_id": row["job_id"],
            "timestamp": row["created_at"],
            "description": row["description"],
        }
        for row in store.list_ledger(user["id"])
    ]
    return {"history": history, "balance": user["credits"]}


# --- translation jobs ------------------------------------------------------------


def _job_view(job_id: str) -> dict:
    job = store.get_job(job_id)
    images = []
    for im in store.job_images(job_id):
        entry: dict[str, Any] = {
            "image_id": im["id"],
            "status": im["status"],
            "progress": im["progress"],
        }
        if im.get("error"):
            entry["error"] = im["error"]
        if im.get("result_path"):
            entry["result_url"] = f"/jobs/{job_id}/results/{im['id']}"
        if im.get("regions"):
            entry["regions"] = im["regions"]
        images.append(entry)
    return {
        "job_id": job_id,
        "status": job["status"],
        "target_lang": job["target_lang"],
        "source_lang": job.get("source_lang"),
        "images": images,
        "error": job.get("error"),
    }


def _with_credits(view: dict, user_id: str) -> dict:
    fresh = store.get_user_by_id(user_id)
    return view | {"credits_remaining": fresh["credits"] if fresh else 0}


@router.post("/jobs")
async def create_job(
    images: list[UploadFile] = File(...),
    target_lang: str = Form(...),
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
    user: dict = Depends(current_user),
):
    if not images:
        raise HTTPException(422, "No images uploaded")
    if idempotency_key:
        existing = store.get_job_by_idempotency(user["id"], idempotency_key)
        if existing:
            return _with_credits(_job_view(existing["id"]), user["id"])

    # Validate + persist with the existing intake rules before charging.
    backend_image_ids: list[str] = []
    for upload in images:
        data = await read_upload_limited(upload)
        image, suffix = await concurrency.run_io(
            validate_image_bytes, data, upload.filename, upload.content_type
        )
        meta = await concurrency.run_io(
            persist_image,
            image,
            data,
            filename=upload.filename or "upload.png",
            content_type=upload.content_type,
            suffix=suffix,
            source_lang="auto",
            target_lang=target_lang,
        )
        backend_image_ids.append(str(meta["image_id"]))

    cost = len(backend_image_ids) * config.COST_PER_IMAGE
    try:
        job_id = store.create_job(
            user["id"],
            target_lang,
            cost,
            config.COST_PER_IMAGE,
            [{"backend_image_id": bid} for bid in backend_image_ids],
            idempotency_key=idempotency_key,
        )
    except ValueError:
        raise HTTPException(
            402, f"Insufficient credits: need {cost}, you have {user['credits']}"
        ) from None
    threading.Thread(target=_run_job, args=(job_id,), daemon=True).start()
    return _with_credits(_job_view(job_id), user["id"])


@router.get("/jobs/{job_id}")
def get_job(job_id: str, user: dict = Depends(current_user)):
    job = store.get_job(job_id)
    if not job or job["user_id"] != user["id"]:
        raise HTTPException(404, "Job not found")
    return _with_credits(_job_view(job_id), user["id"])


@router.post("/jobs/{job_id}/cancel")
def cancel_job(job_id: str, user: dict = Depends(current_user)):
    job = store.get_job(job_id)
    if not job or job["user_id"] != user["id"]:
        raise HTTPException(404, "Job not found")
    if job["status"] in ("completed", "completed_with_errors", "failed", "cancelled"):
        return _job_view(job_id)
    _cancelled.add(job_id)
    store.update_job(job_id, status="cancelled", finished_at=store.now())
    store.refund_unfinished(job_id)
    return _job_view(job_id)


@router.post("/jobs/{job_id}/retry")
def retry_job(job_id: str, user: dict = Depends(current_user)):
    job = store.get_job(job_id)
    if not job or job["user_id"] != user["id"]:
        raise HTTPException(404, "Job not found")
    failed = [
        im for im in store.job_images(job_id)
        if im["status"] == "failed" and im.get("backend_image_id")
    ]
    if not failed:
        raise HTTPException(422, "No failed images to retry in this job")
    cost = len(failed) * job["cost_per_image"]
    try:
        new_job_id = store.create_job(
            user["id"],
            job["target_lang"],
            cost,
            job["cost_per_image"],
            [{"backend_image_id": im["backend_image_id"]} for im in failed],
        )
    except ValueError:
        fresh = store.get_user_by_id(user["id"])
        raise HTTPException(
            402, f"Insufficient credits: need {cost}, you have {fresh['credits'] if fresh else 0}"
        ) from None
    threading.Thread(target=_run_job, args=(new_job_id,), daemon=True).start()
    return _with_credits(_job_view(new_job_id), user["id"])


@router.get("/jobs")
def history(user: dict = Depends(current_user)):
    jobs = [
        {
            "job_id": j["id"],
            "status": j["status"],
            "target_lang": j["target_lang"],
            "source_lang": j.get("source_lang"),
            "image_count": j["image_count"],
            "created_at": j["created_at"],
            "finished_at": j.get("finished_at"),
        }
        for j in store.list_jobs(user["id"])
    ]
    return {"jobs": jobs}


@router.get("/jobs/{job_id}/results/{image_id}")
def result_file(job_id: str, image_id: str, user: dict = Depends(current_user)):
    job = store.get_job(job_id)
    if not job or job["user_id"] != user["id"]:
        raise HTTPException(404, "Result not found")
    im = next((i for i in store.job_images(job_id) if i["id"] == image_id), None)
    if not im or not im.get("result_path") or not Path(im["result_path"]).exists():
        raise HTTPException(404, "Result not ready")
    return FileResponse(im["result_path"], media_type="image/png")


def _build_regions(backend_image_id: str) -> list[dict[str, Any]]:
    ocr = file_store.load_json(backend_image_id, "ocr.json") or {}
    translation = file_store.load_json(backend_image_id, "translation.json") or {}
    translated = {
        line.get("region_id"): line.get("translated_text") or ""
        for line in translation.get("lines") or []
    }
    regions: list[dict[str, Any]] = []
    for region in ocr.get("regions") or []:
        if not region.get("enabled", True):
            continue
        bbox = region.get("bbox") or [0, 0, 0, 0]
        if len(bbox) != 4:
            continue
        regions.append(
            {
                "id": str(region.get("region_id") or f"region-{len(regions)}"),
                "text": translated.get(region.get("region_id"), region.get("text") or ""),
                "original_text": region.get("text") or "",
                "x": bbox[0],
                "y": bbox[1],
                "width": bbox[2],
                "height": bbox[3],
                "font_size": 14,
            }
        )
    return regions


def _result_path_for(backend_image_id: str) -> Path | None:
    """Cleaned image (extension draws editable overlay regions on top of it),
    falling back to the rendered composite, then the original upload."""
    out = file_store.output_dir(backend_image_id)
    for name in ("removed.png", "final.png"):
        candidate = out / name
        if candidate.exists():
            return candidate
    try:
        meta = file_store.load_meta(backend_image_id)
        original = Path(meta["original_path"])
        return original if original.exists() else None
    except Exception:  # noqa: BLE001
        return None


def _run_job(job_id: str) -> None:
    # Import here to keep the pipeline import graph identical to /process.
    from app.api.processing import process

    job = store.get_job(job_id)
    if not job:
        return
    store.update_job(job_id, status="processing")
    any_failed = False
    source_lang = None
    for im in store.job_images(job_id):
        if job_id in _cancelled:
            store.update_image(im["id"], status="failed", error="Cancelled")
            any_failed = True
            continue
        backend_image_id = im.get("backend_image_id")
        store.update_image(im["id"], status="preprocessing", progress=5)
        try:
            if not backend_image_id:
                raise RuntimeError("Image was not persisted")
            store.update_image(im["id"], status="ocr", progress=25)
            result = process(
                {"image_id": backend_image_id, "target_lang": job["target_lang"], "source_lang": "auto"}
            )
            store.update_image(im["id"], status="rendering", progress=85)
            detection = (result.get("stages", {}).get("language_detection", {}) or {}).get("data") or {}
            source_lang = detection.get("language") or source_lang
            result_path = _result_path_for(backend_image_id)
            if result_path is None:
                raise RuntimeError("Pipeline produced no output image")
            store.update_image(
                im["id"],
                status="done",
                progress=100,
                result_path=str(result_path),
                regions=_build_regions(backend_image_id),
            )
        except Exception as exc:  # noqa: BLE001 - per-image failure; others continue
            any_failed = True
            logger.exception("Job image failed", extra={"job_id": job_id, "image_id": im["id"]})
            store.update_image(im["id"], status="failed", progress=0, error=str(exc))
    if job_id in _cancelled:
        store.update_job(job_id, status="cancelled", finished_at=store.now())
        store.refund_unfinished(job_id)
        return
    store.update_job(
        job_id,
        status="completed_with_errors" if any_failed else "completed",
        source_lang=source_lang,
        finished_at=store.now(),
    )
    if any_failed:
        store.refund_unfinished(job_id)

