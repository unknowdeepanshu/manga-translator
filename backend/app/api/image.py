from __future__ import annotations

from typing import Any

from fastapi import APIRouter, File, Form, HTTPException, UploadFile

from app.config import ALLOWED_CONTENT_TYPES, ALLOWED_EXTENSIONS, MAX_UPLOAD_BYTES
from app.services.image_preprocessing import preprocess
from app.storage.local_storage import new_id, store, timed
from app.utils.image_utils import decode_upload, read_image_bgr, write_image

router = APIRouter()


@router.post("/image/upload")
async def upload_image(
    file: UploadFile = File(...),
    source_lang: str = Form("ja"),
    target_lang: str = Form("en"),
):
    filename = file.filename or "upload.png"
    ext = ("." + filename.rsplit(".", 1)[-1].lower()) if "." in filename else ""
    content_type = (file.content_type or "").lower()
    if ext not in ALLOWED_EXTENSIONS and content_type not in ALLOWED_CONTENT_TYPES:
        raise HTTPException(400, "Unsupported file type. Use JPG, JPEG, PNG or WebP.")
    data = await file.read()
    if len(data) > MAX_UPLOAD_BYTES:
        raise HTTPException(413, f"File exceeds {MAX_UPLOAD_BYTES // (1024 * 1024)} MB limit.")
    if not data:
        raise HTTPException(400, "Empty file.")

    try:
        image = decode_upload(data)
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(400, f"Could not decode image: {exc}") from exc

    image_id = new_id("img")
    suffix = ALLOWED_CONTENT_TYPES.get(content_type) or (ext if ext != ".jpeg" else ".jpg")
    original_name = f"original{suffix}"
    original_path = store.image_dir(image_id) / original_name
    original_path.write_bytes(data)
    h, w = image.shape[:2]
    meta = store.save_meta(
        image_id,
        {
            "image_id": image_id,
            "filename": filename,
            "content_type": content_type or "application/octet-stream",
            "size_bytes": len(data),
            "width": w,
            "height": h,
            "source_lang": source_lang,
            "target_lang": target_lang,
            "original_path": str(original_path),
            "original_url": store.upload_url(image_id, original_name),
        },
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
