"""Compatibility pipeline for detection/OCR and text removal only."""
from __future__ import annotations

from typing import Any

from fastapi import APIRouter, HTTPException

from app.api.image import preprocess_image
from app.api.ocr import run_ocr
from app.api.text_removal import text_removal
from app.schemas.ocr import OcrOptions
from app.schemas.text_removal import TextRemovalRequest
from app.storage.local_storage import store, timed

router = APIRouter()


@router.post("/process")
def process(payload: dict[str, Any]):
    """Run preprocess (optional), OCR/extraction, then text removal.

    Translation and text rendering are website/extension responsibilities.
    ``final_url`` is retained only as a compatibility alias for the cleaned
    original image; it is never a translated composite.
    """
    image_id = payload.get("image_id")
    if not image_id:
        raise HTTPException(400, "image_id is required")
    try:
        meta = store.load_meta(image_id)
    except FileNotFoundError as exc:
        raise HTTPException(404, str(exc)) from exc

    source_lang = payload.get("source_lang") or meta.get("source_lang") or "auto"
    stages: dict[str, Any] = {}
    started = timed()
    if payload.get("preprocess_options"):
        try:
            data = preprocess_image({"image_id": image_id, "options": payload["preprocess_options"]})
            stages["preprocess"] = {"status": "ok", "elapsed_ms": data.get("elapsed_ms"), "data": data}
        except Exception as exc:  # noqa: BLE001
            stages["preprocess"] = {"status": "error", "error": str(exc)}
    else:
        stages["preprocess"] = {"status": "skipped", "data": None}

    try:
        ocr = run_ocr(OcrOptions(image_id=image_id, language=source_lang))
        stages["ocr"] = {"status": "ok", "elapsed_ms": ocr.get("elapsed_ms"), "data": ocr}
    except Exception as exc:  # noqa: BLE001
        stages["ocr"] = {"status": "error", "error": str(exc)}

    regions = (stages.get("ocr", {}).get("data") or {}).get("regions") or []
    if stages["ocr"]["status"] == "ok" and any(region.get("enabled", True) for region in regions):
        try:
            removal = text_removal(TextRemovalRequest(
                image_id=image_id,
                expand_px=int(payload.get("expand_px") or 4),
                method=payload.get("inpaint_method") or "lama",
            ))
            stages["text_removal"] = {"status": "ok", "elapsed_ms": removal.get("processing_time_ms"), "data": removal}
        except Exception as exc:  # noqa: BLE001
            stages["text_removal"] = {"status": "error", "error": str(exc)}
    else:
        stages["text_removal"] = {"status": "skipped", "data": None}

    elapsed = round((timed() - started) * 1000, 1)
    failed = [name for name, stage in stages.items() if stage.get("status") == "error"]
    ocr_data = stages.get("ocr", {}).get("data") or {}
    removal_data = stages.get("text_removal", {}).get("data") or {}
    cleaned_url = removal_data.get("cleaned_image_url") or removal_data.get("final_url")
    result = {
        "image_id": image_id,
        "elapsed_ms": elapsed,
        "stages": stages,
        "failed_stages": failed,
        "source_language": ocr_data.get("language"),
        "text_regions": ocr_data.get("regions", []),
        "translation_units": ocr_data.get("translation_units", []),
        "cleaned_image_url": cleaned_url,
        "final_url": cleaned_url,
    }
    store.save_json(image_id, "pipeline.json", result)
    return result


@router.post("/process/stage")
def rerun_stage(payload: dict[str, Any]):
    if payload.get("stage") in {"translation", "render", "rendering"}:
        raise HTTPException(410, "Translation and text rendering moved to the website/extension flow.")
    return process(payload)


