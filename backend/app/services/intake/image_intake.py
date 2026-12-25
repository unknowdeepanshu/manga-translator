from __future__ import annotations

from io import BytesIO
from typing import Any

from fastapi import HTTPException, UploadFile
from PIL import Image

from app.config import (
    ALLOWED_CONTENT_TYPES,
    ALLOWED_EXTENSIONS,
    MAX_IMAGE_PIXELS,
    MAX_UPLOAD_BYTES,
)
from app.services.intake.processing_lifecycle import EPHEMERAL_SCOPE
from app.storage.local_storage import new_id, store
from app.utils.image_utils import decode_upload


async def read_upload_limited(file: UploadFile) -> bytes:
    data = await file.read(MAX_UPLOAD_BYTES + 1)
    if len(data) > MAX_UPLOAD_BYTES:
        raise HTTPException(
            413,
            f"File exceeds {MAX_UPLOAD_BYTES // (1024 * 1024)} MB limit.",
        )
    if not data:
        raise HTTPException(400, "Empty file.")
    return data


def validate_image_bytes(
    data: bytes,
    filename: str | None,
    content_type: str | None,
) -> tuple[Any, str]:
    """Validate upload metadata, decode the image, and return (image, suffix)."""

    filename = filename or "upload.png"
    ext = ("." + filename.rsplit(".", 1)[-1].lower()) if "." in filename else ""
    content_type = (content_type or "").lower()
    if ext not in ALLOWED_EXTENSIONS and content_type not in ALLOWED_CONTENT_TYPES:
        raise HTTPException(400, "Unsupported file type. Use JPG, JPEG, PNG or WebP.")
    if not data:
        raise HTTPException(400, "Empty file.")
    if len(data) > MAX_UPLOAD_BYTES:
        raise HTTPException(
            413,
            f"File exceeds {MAX_UPLOAD_BYTES // (1024 * 1024)} MB limit.",
        )

    # Read only the header first so a decompression bomb is rejected before a
    # huge pixel buffer is allocated by the decoder.
    try:
        with Image.open(BytesIO(data)) as probe:
            probe_width, probe_height = probe.size
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(400, f"Could not decode image: {exc}") from exc
    if probe_width * probe_height > MAX_IMAGE_PIXELS:
        raise HTTPException(
            413,
            f"Image dimensions exceed the {MAX_IMAGE_PIXELS:,} pixel limit.",
        )

    try:
        image = decode_upload(data)
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(400, f"Could not decode image: {exc}") from exc

    height, width = image.shape[:2]
    if height * width > MAX_IMAGE_PIXELS:
        raise HTTPException(
            413,
            f"Image dimensions exceed the {MAX_IMAGE_PIXELS:,} pixel limit.",
        )
    suffix = ALLOWED_CONTENT_TYPES.get(content_type) or (
        ext if ext != ".jpeg" else ".jpg"
    )
    return image, suffix


def persist_image(
    image: Any,
    data: bytes,
    *,
    filename: str,
    content_type: str | None,
    suffix: str,
    source_lang: str = "ja",
    target_lang: str = "en",
) -> dict[str, Any]:
    """Persist an already validated image and return its metadata."""

    image_id = new_id("img")
    original_name = f"original{suffix}"
    original_path = store.image_dir(image_id) / original_name
    original_path.write_bytes(data)
    height, width = image.shape[:2]
    return store.save_meta(
        image_id,
        {
            "image_id": image_id,
            "filename": filename or original_name,
            "content_type": content_type or "application/octet-stream",
            "size_bytes": len(data),
            "width": width,
            "height": height,
            "source_lang": source_lang,
            "target_lang": target_lang,
            "original_path": str(original_path),
            "original_url": store.upload_url(image_id, original_name),
            # Only newly-created processing scopes are eligible for automatic
            # cleanup. Existing files without this marker remain recoverable.
            "storage_scope": EPHEMERAL_SCOPE,
        },
    )
