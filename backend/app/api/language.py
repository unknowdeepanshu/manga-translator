from __future__ import annotations

from typing import Any

from fastapi import APIRouter, HTTPException

from app.schemas.language import LanguageDetectRequest
from app.services.ocr.language_detection import detect_image_language
from app.storage.local_storage import store
from app.utils.image_utils import read_image_bgr

router = APIRouter()


def detect_language_for_image(
    image_id: str, image: Any | None = None
) -> dict[str, Any]:
    try:
        meta = store.load_meta(image_id)
    except FileNotFoundError as exc:
        raise HTTPException(404, str(exc)) from exc

    try:
        source_image = image if image is not None else read_image_bgr(meta["original_path"])
        result = detect_image_language(source_image)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(500, f"Language detection failed: {exc}") from exc

    public_result = {key: value for key, value in result.items() if key != "regions"}
    meta["source_lang"] = result["language"]
    meta["language_detection"] = public_result
    store.save_meta(image_id, meta)
    store.save_json(image_id, "language.json", public_result)
    store.bump_stat("language_detection", result["elapsed_ms"])
    return result


@router.post("/language/detect")
def detect_language(request: LanguageDetectRequest):
    result = detect_language_for_image(request.image_id)
    return {key: value for key, value in result.items() if key != "regions"}
