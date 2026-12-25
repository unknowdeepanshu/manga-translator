from __future__ import annotations

from typing import Any

from fastapi import APIRouter, File, Form, HTTPException, UploadFile

from app.services.intake.image_intake import (
    persist_image,
    read_upload_limited,
    validate_image_bytes,
)
from app.services.intake.image_preprocessing import preprocess
from app.storage.local_storage import store, timed
from app.utils.image_utils import read_image_bgr, write_image

router = APIRouter()


@router.post("/image/upload")
async def upload_image(
    file: UploadFile = File(...),
    source_lang: str = Form("ja"),
    target_lang: str = Form("en"),
):
    data = await read_upload_limited(file)
    image, suffix = validate_image_bytes(data, file.filename, file.content_type)
    meta = persist_image(
        image,
        data,
        filename=file.filename or "upload.png",
        content_type=file.content_type,
        suffix=suffix,
        source_lang=source_lang,
        target_lang=target_lang,
    )
    store.bump_stat("uploads")
    return meta


@router.get("/images")
def list_images():
    return {"images": store.list_images()}


@router.get("/images/{image_id}")
def get_image(image_id: str):
    try:
        return store.load_meta(image_id)
    except FileNotFoundError as exc:
        raise HTTPException(404, str(exc)) from exc


@router.delete("/images/{image_id}")
def delete_image(image_id: str):
    store.delete_image(image_id)
    return {"deleted": image_id}


@router.post("/image/preprocess")
def preprocess_image(payload: dict[str, Any]):
    image_id = payload.get("image_id")
    if not image_id:
        raise HTTPException(400, "image_id is required")
    try:
        meta = store.load_meta(image_id)
    except FileNotFoundError as exc:
        raise HTTPException(404, str(exc)) from exc
    options = payload.get("options") or {}
    t0 = timed()
    image = read_image_bgr(meta["original_path"])
    processed = preprocess(image, options)
    out_name = "preprocessed.png"
    out_path = store.output_dir(image_id) / out_name
    write_image(out_path, processed)
    elapsed = round((timed() - t0) * 1000, 1)
    ph, pw = processed.shape[:2]
    result = {
        "image_id": image_id,
        "options": options,
        "width": pw,
        "height": ph,
        "elapsed_ms": elapsed,
        "original_url": meta["original_url"],
        "processed_url": store.artifact_url(image_id, out_name),
    }
    store.save_json(image_id, "preprocess.json", result)
    store.bump_stat("preprocess", elapsed)
    return result
