from __future__ import annotations

import functools
import json
import logging
import time
from typing import Any

import cv2
from fastapi import APIRouter, Request, UploadFile
from pydantic import BaseModel, ValidationError
from starlette.datastructures import UploadFile as StarletteUploadFile

from app.api.ocr import run_ocr
from app.core import concurrency
from app.core.errors import AppError
from app.core.logging import get_request_id
from app.schemas.ocr import OcrOptions
from app.schemas.primary import (
    OcrDetectRequest,
    PrimaryOcrResponse,
    PrimaryTextRemovalResponse,
    TextRemovalApplyRequest,
    TranslationOverlayRequest,
    TranslationOverlayResponse,
)
from app.services.image_intake import (
    persist_image,
    read_upload_limited,
    validate_image_bytes,
)
from app.services.primary_workflow import (
    build_translation_overlay,
    map_ocr_payload,
    map_text_removal_result,
    regions_from_models,
    regions_from_stored,
    run_text_removal_job,
)
from app.services.translation_service import (
    TranslationConfigurationError,
    TranslationProviderError,
    translate_lines,
)
from app.storage.local_storage import new_id, store
from app.utils.image_utils import read_image_bgr, write_image
from app.utils.language_utils import normalize_source_lang

logger = logging.getLogger(__name__)

router = APIRouter()

_JSON_FIELDS = {"regions", "glossary"}


async def _read_request_payload(request: Request) -> tuple[dict[str, Any], UploadFile | None]:
    content_type = (request.headers.get("content-type") or "").lower()
    if "multipart/form-data" in content_type or "application/x-www-form-urlencoded" in content_type:
        form = await request.form()
        payload: dict[str, Any] = {}
        upload: UploadFile | None = None
        for key, value in form.multi_items():
            if isinstance(value, StarletteUploadFile):
                if upload is None or value.filename:
                    upload = value
                continue
            if key in _JSON_FIELDS and isinstance(value, str) and value.strip():
                try:
                    payload[key] = json.loads(value)
                except json.JSONDecodeError as exc:
                    raise AppError(
                        422,
                        "validation_error",
                        f"{key} must contain valid JSON.",
                        details={"field": key, "error": str(exc)},
                    ) from exc
            else:
                payload[key] = value
        return payload, upload

    try:
        payload = await request.json()
    except Exception as exc:  # noqa: BLE001
        raise AppError(
            400,
            "invalid_json",
            "The request body must be valid JSON or multipart/form-data.",
        ) from exc
    if not isinstance(payload, dict):
        raise AppError(422, "validation_error", "The request body must be a JSON object.")
    return payload, None


def _validation_details(exc: ValidationError) -> list[dict[str, Any]]:
    details: list[dict[str, Any]] = []
    for error in exc.errors():
        details.append(
            {
                "loc": list(error.get("loc") or []),
                "message": error.get("msg"),
                "type": error.get("type"),
            }
        )
    return details


def _validate(model: type[BaseModel], payload: dict[str, Any]) -> Any:
    try:
        return model.model_validate(payload)
    except ValidationError as exc:
        raise AppError(
            422,
            "validation_error",
            "The request payload is invalid.",
            details=_validation_details(exc),
        ) from exc


def _meta_or_error(image_id: str) -> dict[str, Any]:
    try:
        return store.load_meta(image_id)
    except FileNotFoundError as exc:
        raise AppError(404, "unknown_image", f"Unknown image_id: {image_id}") from exc


async def _resolve_image(
    image_id: str | None,
    upload: UploadFile | None,
    *,
    source_lang: str = "auto",
    target_lang: str = "en",
) -> tuple[Any, dict[str, Any]]:
    if upload is not None:
        data = await read_upload_limited(upload)
        image, suffix = await concurrency.run_io(
            validate_image_bytes,
            data,
            upload.filename,
            upload.content_type,
        )
        meta = await concurrency.run_io(
            persist_image,
            image,
            data,
            filename=upload.filename or "upload.png",
            content_type=upload.content_type,
            suffix=suffix,
            source_lang=source_lang,
            target_lang=target_lang,
        )
        store.bump_stat("uploads")
        return image, meta
    if not image_id:
        raise AppError(
            422,
            "image_required",
            "Provide an image file or an image_id.",
            details={"fields": ["file", "image_id"]},
        )
    meta = await concurrency.run_io(_meta_or_error, image_id)
    image = await concurrency.run_io(read_image_bgr, meta["original_path"])
    return image, meta


def _stored_regions(image_id: str) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    for filename in ("primary_ocr.json", "ocr.json", "detection.json"):
        payload = store.load_json(image_id, filename)
        if not payload:
            continue
        regions = payload.get("regions") or payload.get("text_regions")
        if regions:
            return list(regions), payload
    return [], {}


def _stored_bubbles(image_id: str) -> list[dict[str, Any]] | None:
    payload = store.load_json(image_id, "bubbles.json")
    if payload and isinstance(payload.get("bubbles"), list):
        return list(payload["bubbles"])
    return None


def _infer_dimensions(
    regions: list[dict[str, Any]],
    explicit_width: int | None,
    explicit_height: int | None,
) -> tuple[int, int]:
    if explicit_width and explicit_height:
        return explicit_width, explicit_height
    max_x = 0.0
    max_y = 0.0
    for region in regions:
        bbox = region.get("bbox") or []
        if len(bbox) == 4:
            max_x = max(max_x, float(bbox[0] + bbox[2]))
            max_y = max(max_y, float(bbox[1] + bbox[3]))
        position = region.get("position")
        if isinstance(position, dict):
            max_x = max(max_x, float(position.get("x", 0) + position.get("width", 0)))
            max_y = max(max_y, float(position.get("y", 0) + position.get("height", 0)))
    return int(explicit_width or max(1, round(max_x))), int(
        explicit_height or max(1, round(max_y))
    )


@router.post("/ocr/detect", response_model=PrimaryOcrResponse)
async def primary_ocr_detect(request: Request):
    """Primary OCR API: detect text, bubbles, language, and reading direction.

    Accepts JSON with an ``image_id`` or multipart form data with a ``file``.
    """

    async with concurrency.request_slot():
        payload, upload = await _read_request_payload(request)
        req: OcrDetectRequest = _validate(OcrDetectRequest, payload)
        image, meta = await _resolve_image(
            req.image_id,
            upload,
            source_lang=req.source_language or req.language or "auto",
            target_lang=req.target_language or "en",
        )
        image_id = str(meta["image_id"])
        request_id = get_request_id()
        job_id = new_id("job")
        requested_language = req.language or req.source_language or None
        options = OcrOptions(
            image_id=image_id,
            language=requested_language,
            use_preprocessed=req.use_preprocessed,
            retry_low_confidence=req.retry_low_confidence,
            bubble_refinement=req.bubble_refinement,
            region_type_detection=True,
            confidence_threshold=req.confidence_threshold,
        )
        started = time.perf_counter()
        result = await concurrency.run_ocr(run_ocr, options)
        response = map_ocr_payload(
            result,
            image_id=image_id,
            target_language=req.target_language or meta.get("target_lang") or "en",
            request_id=request_id,
            job_id=job_id,
            processing_time_ms=round((time.perf_counter() - started) * 1000, 2),
            include_polygon=req.include_polygon,
            max_regions=req.max_regions,
            image_url=meta.get("original_url"),
        )
        await concurrency.run_io(store.save_json, image_id, "primary_ocr.json", response)
        store.bump_stat("primary_ocr", response["processing_time_ms"])
        logger.info(
            "Primary OCR finished",
            extra={
                "request_id": request_id,
                "job_id": job_id,
                "image_id": image_id,
                "duration_ms": response["processing_time_ms"],
            },
        )
        return response


@router.post("/text-removal/apply", response_model=PrimaryTextRemovalResponse)
async def primary_text_removal(request: Request):
    """Primary text-removal API: independently clean text regions from an image."""

    async with concurrency.request_slot():
        payload, upload = await _read_request_payload(request)
        req: TextRemovalApplyRequest = _validate(TextRemovalApplyRequest, payload)
        image, meta = await _resolve_image(req.image_id, upload)
        image_id = str(meta["image_id"])
        request_id = get_request_id()
        job_id = new_id("job")

        if req.regions is not None:
            regions = regions_from_models(req.regions)
        else:
            stored, _payload = _stored_regions(image_id)
            regions = regions_from_stored(stored, region_ids=req.region_ids)
        if req.regions is not None and req.region_ids:
            allow = set(req.region_ids)
            regions = [region for region in regions if region.get("region_id") in allow]
        if not regions:
            raise AppError(
                422,
                "text_regions_required",
                "Provide text regions or run OCR first so stored regions exist.",
            )

        stored_bubbles = _stored_bubbles(image_id) if req.protect_bubble_boundaries else None
        options = {
            "expand_px": req.expand_px,
            "method": req.method,
            "inpaint_radius": req.inpaint_radius,
            "adaptive_expansion": req.adaptive_expansion,
            "protect_bubble_boundaries": req.protect_bubble_boundaries,
        }
        started = time.perf_counter()
        try:
            result = await concurrency.run_inpaint(
                run_text_removal_job, image, regions, options, stored_bubbles
            )
        except ValueError as exc:
            raise AppError(
                422,
                "text_regions_invalid",
                str(exc) or "The supplied text regions are not usable.",
            ) from exc
        output_dir = store.output_dir(image_id)
        cleaned_url = store.artifact_url(image_id, "primary_removed.png")
        mask_url = store.artifact_url(image_id, "primary_mask.png")
        overlay_url = store.artifact_url(image_id, "primary_mask_overlay.png")
        await concurrency.run_io(
            write_image, output_dir / "primary_removed.png", result["image"]
        )
        await concurrency.run_io(
            write_image,
            output_dir / "primary_mask.png",
            cv2.cvtColor(result["mask"], cv2.COLOR_GRAY2BGR),
        )
        await concurrency.run_io(
            write_image, output_dir / "primary_mask_overlay.png", result["mask_overlay"]
        )
        diagnostics = result.get("diagnostics") or []
        actual_method = next(
            (
                item.get("method")
                for item in reversed(diagnostics)
                if item.get("method")
            ),
            req.method,
        )
        response = map_text_removal_result(
            result=result,
            regions=regions,
            image_id=image_id,
            request_id=request_id,
            job_id=job_id,
            method=str(actual_method),
            processing_time_ms=round((time.perf_counter() - started) * 1000, 2),
            cleaned_url=cleaned_url,
            mask_url=mask_url,
            mask_overlay_url=overlay_url,
        )
        await concurrency.run_io(
            store.save_json, image_id, "primary_text_removal.json", response
        )
        store.bump_stat("primary_text_removal", response["processing_time_ms"])
        logger.info(
            "Primary text removal finished",
            extra={
                "request_id": request_id,
                "job_id": job_id,
                "image_id": image_id,
                "duration_ms": response["processing_time_ms"],
            },
        )
        return response


@router.post("/translation/overlay", response_model=TranslationOverlayResponse)
async def primary_translation_overlay(request: Request):
    """Primary translation API: translate regions and return frontend CSS data.

    This endpoint never draws translated text onto the image.
    """

    async with concurrency.request_slot():
        payload, upload = await _read_request_payload(request)
        if upload is not None:
            raise AppError(
                422,
                "unexpected_file",
                "This API accepts text regions, not image files. Use /ocr/detect or /text-removal/apply first.",
            )
        req: TranslationOverlayRequest = _validate(TranslationOverlayRequest, payload)
        request_id = get_request_id()
        job_id = new_id("job")

        meta: dict[str, Any] | None = None
        stored_payload: dict[str, Any] = {}
        if req.image_id:
            meta = await concurrency.run_io(_meta_or_error, req.image_id)
            stored, stored_payload = _stored_regions(req.image_id)

        if req.regions is not None:
            regions = regions_from_models(req.regions)
        elif meta is not None:
            regions = regions_from_stored(stored)
        else:
            raise AppError(
                422,
                "text_regions_required",
                "Provide text regions or an image_id with stored OCR results.",
            )
        if not regions:
            raise AppError(
                422,
                "text_regions_required",
                "No text regions were provided or found.",
            )

        source_value = (req.source_language or "").strip()
        if not source_value or source_value.lower() == "auto":
            source_value = str(
                stored_payload.get("language")
                or stored_payload.get("source_language_code")
                or (meta or {}).get("source_lang")
                or "auto"
            )
        source_code = (
            normalize_source_lang(source_value)
            if source_value.lower() != "auto"
            else "auto"
        )
        target_code = normalize_source_lang(req.target_language or "en")

        image_id = req.image_id or (meta or {}).get("image_id")
        image_width, image_height = _infer_dimensions(
            regions,
            req.image_width or (meta or {}).get("width"),
            req.image_height or (meta or {}).get("height"),
        )
        if meta is not None and req.image_width is None and req.image_height is None:
            image_width = int(meta["width"])
            image_height = int(meta["height"])

        translate_input = [
            {
                "region_id": region["region_id"],
                "text": region.get("original_text") or region.get("text") or "",
            }
            for region in regions
        ]
        glossary = [entry.model_dump() for entry in req.glossary]
        started = time.perf_counter()
        warnings: list[str] = []
        try:
            lines, provider, provider_warnings = await concurrency.run_translation(
                functools.partial(
                    translate_lines,
                    translate_input,
                    source_code,
                    target_code,
                    provider=req.provider,
                    glossary=glossary,
                    context=req.context,
                )
            )
            warnings.extend(provider_warnings)
        except TranslationConfigurationError as exc:
            raise AppError(503, "translation_not_configured", str(exc)) from exc
        except TranslationProviderError as exc:
            raise AppError(502, "translation_provider_error", str(exc)) from exc

        bubbles = _stored_bubbles(image_id) if image_id else None
        cleaned_path = store.output_dir(image_id) / "primary_removed.png" if image_id else None
        cleaned_url = None
        if image_id and cleaned_path and cleaned_path.exists():
            cleaned_url = store.artifact_url(image_id, "primary_removed.png")
        elif image_id:
            fallback = store.output_dir(image_id) / "removed.png"
            if fallback.exists():
                cleaned_url = store.artifact_url(image_id, "removed.png")
            else:
                cleaned_url = (meta or {}).get("original_url")

        options = {
            "font_family": req.font_family,
            "font_size": req.font_size,
            "min_font_size": req.min_font_size,
            "max_font_size": req.max_font_size,
            "fit_text": req.fit_text,
            "preserve_line_breaks": req.preserve_line_breaks,
            "writing_mode": req.writing_mode,
            "merge_overlapping_regions": req.merge_overlapping_regions,
            "render": req.render,
        }
        response = build_translation_overlay(
            regions=regions,
            lines=lines,
            image_id=image_id,
            image_width=image_width,
            image_height=image_height,
            source_code=source_code,
            target_code=target_code,
            bubbles=bubbles,
            options=options,
            request_id=request_id,
            job_id=job_id,
            processing_time_ms=round((time.perf_counter() - started) * 1000, 2),
            warnings=warnings,
            cleaned_image_url=cleaned_url,
            provider=provider,
        )
        if image_id:
            await concurrency.run_io(
                store.save_json, image_id, "primary_overlay.json", response
            )
        store.bump_stat("primary_translation_overlay", response["processing_time_ms"])
        logger.info(
            "Primary translation overlay finished",
            extra={
                "request_id": request_id,
                "job_id": job_id,
                "image_id": image_id,
                "duration_ms": response["processing_time_ms"],
            },
        )
        return response
