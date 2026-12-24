from __future__ import annotations

from typing import Any

from fastapi import APIRouter, HTTPException

from app.api.bubbles import bubbles_detect
from app.api.panels import panels_detect
from app.api.detection import run_detection
from app.api.image import preprocess_image
from app.api.language import detect_language_for_image
from app.api.ocr import run_ocr
from app.api.rendering import render
from app.api.text_removal import text_removal
from app.api.translation import translate
from app.schemas.detection import DetectionOptions
from app.schemas.ocr import OcrOptions
from app.schemas.rendering import RenderRequest
from app.schemas.text_removal import TextRemovalRequest
from app.schemas.translation import TranslateRequest
from app.storage.local_storage import store, timed

router = APIRouter()


@router.post("/process")
def process(payload: dict[str, Any]):
    image_id = payload.get("image_id")
    if not image_id:
        raise HTTPException(400, "image_id is required")
    try:
        meta = store.load_meta(image_id)
    except FileNotFoundError as exc:
        raise HTTPException(404, str(exc)) from exc

    skip = set(payload.get("skip") or [])
    source_lang = payload.get("source_lang") or meta.get("source_lang") or "ja"
    target_lang = payload.get("target_lang") or meta.get("target_lang") or "en"
    # Keep all detected text by default.  Speech-bubble-only filtering is an
    # explicit request; otherwise non-speech lettering (SFX, captions) is kept.
    speech_bubbles_only = bool(payload.get("speech_bubbles_only", False))
    stages: dict[str, Any] = {}
    t0 = timed()

    if str(source_lang).strip().lower() == "auto":
        saved_detection = meta.get("language_detection")
        if meta.get("source_lang") != "auto" and saved_detection:
            source_lang = meta["source_lang"]
            detection_data = saved_detection
            detection_elapsed = 0
        else:
            detection = detect_language_for_image(image_id)
            source_lang = detection["language"]
            detection_data = {
                key: value for key, value in detection.items() if key != "regions"
            }
            detection_elapsed = detection["elapsed_ms"]
        stages["language_detection"] = {
            "status": "ok",
            "elapsed_ms": detection_elapsed,
            "data": detection_data,
        }

    def run_stage(name: str, fn):
        if name in skip and store.load_json(image_id, f"{name}.json"):
            stages[name] = {"status": "skipped", "data": store.load_json(image_id, f"{name}.json")}
            return
        try:
            data = fn()
            stages[name] = {"status": "ok", "elapsed_ms": data.get("elapsed_ms"), "data": data}
        except HTTPException as exc:
            stages[name] = {"status": "error", "error": exc.detail}
        except Exception as exc:  # noqa: BLE001
            stages[name] = {"status": "error", "error": str(exc)}

    if payload.get("preprocess_options"):
        run_stage("preprocess", lambda: preprocess_image({"image_id": image_id, "options": payload["preprocess_options"]}))
    else:
        stages["preprocess"] = {"status": "skipped", "data": None}

    run_stage("detection", lambda: run_detection(DetectionOptions(image_id=image_id, language=source_lang)))
    run_stage("ocr", lambda: run_ocr(OcrOptions(image_id=image_id, language=source_lang)))

    # SFX / branding / watermark regions were flagged and disabled inside run_ocr.
    run_stage("bubbles", lambda: bubbles_detect({"image_id": image_id, "speech_bubbles_only": speech_bubbles_only}))
    run_stage("panels", lambda: panels_detect({"image_id": image_id}))
    run_stage(
        "translation",
        lambda: translate(
            TranslateRequest(
                image_id=image_id,
                source_lang=source_lang,
                target_lang=target_lang,
                provider=payload.get("provider"),
                glossary=payload.get("glossary") or [],
                context=payload.get("context"),
            )
        ),
    )

    ocr_after_bubbles = store.load_json(image_id, "ocr.json") or {}
    has_enabled_regions = any(
        r.get("enabled", True) for r in ocr_after_bubbles.get("regions") or []
    )
    if has_enabled_regions:
        run_stage(
            "text_removal",
            lambda: text_removal(
                TextRemovalRequest(
                    image_id=image_id,
                    expand_px=int(payload.get("expand_px") or 4),
                    method=payload.get("inpaint_method") or "telea",
                )
            ),
        )
    else:
        stages["text_removal"] = {"status": "skipped", "data": None}

    run_stage("render", lambda: render(RenderRequest(image_id=image_id, **(payload.get("render") or {}))))

    elapsed = round((timed() - t0) * 1000, 1)
    failed = [k for k, v in stages.items() if v.get("status") == "error"]
    history = store.append_history(
        {
            "image_id": image_id,
            "filename": meta.get("filename"),
            "source_lang": source_lang,
            "target_lang": target_lang,
            "ocr_status": stages.get("ocr", {}).get("status"),
            "text_removal_status": stages.get("text_removal", {}).get("status"),
            "duration_ms": elapsed,
            "preview_url": (stages.get("render", {}).get("data") or {}).get("final_url"),
            "failed_stages": failed,
        }
    )
    result = {
        "image_id": image_id,
        "elapsed_ms": elapsed,
        "stages": stages,
        "failed_stages": failed,
        "history_id": history["id"],
        "final_url": (stages.get("render", {}).get("data") or {}).get("final_url"),
    }
    store.save_json(image_id, "pipeline.json", result)
    return result


@router.post("/process/stage")
def rerun_stage(payload: dict[str, Any]):
    image_id = payload.get("image_id")
    stage = payload.get("stage")
    if not image_id or not stage:
        raise HTTPException(400, "image_id and stage are required")
    return process({"image_id": image_id, "skip": [s for s in ["detection", "ocr", "bubbles", "panels", "translation", "text_removal", "render"] if s != stage], **payload})


@router.get("/history")
def history():
    return {"history": store.load_history()}
