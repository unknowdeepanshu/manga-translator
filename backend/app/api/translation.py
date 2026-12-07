from __future__ import annotations

from fastapi import APIRouter, HTTPException

from app.schemas.translation import TranslateRequest
from app.services.translation_service import (
    TranslationConfigurationError,
    TranslationProviderError,
    translate_lines,
)
from app.storage.local_storage import store, timed

router = APIRouter()


@router.post("/translate")
def translate(req: TranslateRequest):
    ocr = store.load_json(req.image_id, "ocr.json")
    if not ocr or not ocr.get("regions"):
        raise HTTPException(400, "Run OCR first (translation is independent of re-running OCR, but needs stored text).")
    source_lang = req.source_lang
    if source_lang.strip().lower() == "auto":
        source_lang = ocr.get("language") or "auto"
        if source_lang == "auto":
            try:
                source_lang = store.load_meta(req.image_id).get("source_lang") or "auto"
            except FileNotFoundError as exc:
                raise HTTPException(404, str(exc)) from exc
        if source_lang.strip().lower() == "auto":
            raise HTTPException(422, "Detect the source language or select it manually before translation.")
    regions = ocr["regions"]
    if req.region_ids:
        allow = set(req.region_ids)
        regions = [r for r in regions if r["region_id"] in allow]
    regions = [r for r in regions if r.get("enabled", True)]
    if req.edits:
        for r in regions:
            if r["region_id"] in req.edits:
                r["text"] = req.edits[r["region_id"]]
    t0 = timed()
    glossary = [g.model_dump() for g in req.glossary]
    try:
        lines, provider, warnings = translate_lines(
            regions,
            source_lang,
            req.target_lang,
            provider=req.provider,
            glossary=glossary,
            context=req.context,
        )
    except TranslationConfigurationError as exc:
        raise HTTPException(503, str(exc)) from exc
    except TranslationProviderError as exc:
        raise HTTPException(502, str(exc)) from exc
    elapsed = round((timed() - t0) * 1000, 1)
    result = {
        "image_id": req.image_id,
        "source_lang": source_lang,
        "target_lang": req.target_lang,
        "provider": provider,
        "lines": lines,
        "elapsed_ms": elapsed,
        "warnings": warnings,
    }
    store.save_json(req.image_id, "translation.json", result)
    store.bump_stat("translation", elapsed)
    return result


@router.post("/translate/update")
def update_translation(payload: dict):
    image_id = payload.get("image_id")
    if not image_id:
        raise HTTPException(400, "image_id is required")
    existing = store.load_json(image_id, "translation.json")
    if not existing:
        raise HTTPException(404, "No translation to edit")
    edits = payload.get("edits") or {}
    for line in existing["lines"]:
        if line["region_id"] in edits:
            line["translated_text"] = edits[line["region_id"]]
            line["edited"] = True
    store.save_json(image_id, "translation.json", existing)
    return existing
